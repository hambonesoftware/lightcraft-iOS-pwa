import test from "node:test";
import assert from "node:assert/strict";
import { CandidateSession, HttpReconstructionProvider, buildPrompt, validateEndpoint } from "../apps/lightcraft-web/reconstruction-core.mjs";

test("unknown sites remain unknown and modes supply distinct constraints", () => {
  assert.match(buildPrompt({}, "historical"), /Unknown structure/);
  assert.match(buildPrompt({ name: "Pantheon", references: ["Museum plan"] }, "structural"), /not independently verified/);
  assert.match(buildPrompt({}, "interpretive"), /imaginative/);
  assert.throws(() => buildPrompt({}, "fake"));
});
test("endpoint validation excludes insecure remote and credential-bearing URLs", () => {
  assert.equal(validateEndpoint("http://localhost:8787/v1/reconstruct"), "http://localhost:8787/v1/reconstruct");
  for (const url of ["http://remote.test/", "https://secret@example.com", "https://example.com?key=secret", "file:///tmp/a"]) assert.throws(() => validateEndpoint(url));
});
test("candidate failure preserves accepted alternatives and supports retry", async () => {
  const accepted = { id: "accepted" }; const s = new CandidateSession([accepted]);
  await assert.rejects(s.generate({ generate: async () => { throw new Error("quota"); } }, {}, x => x), /quota/);
  assert.equal(s.current, accepted); assert.equal(s.controller, null);
  await s.generate({ generate: async () => ({ id: "second" }) }, {}, x => x);
  assert.equal(s.current.id, "second"); assert.equal(s.move(-1), accepted);
  s.discard(); assert.equal(s.current.id, "second");
});
test("cancelled provider and conversion completions cannot overwrite accepted candidate", async () => {
  const s = new CandidateSession([{ id: "accepted" }]); let finish;
  const operation = s.generate({ generate: () => new Promise(r => { finish = r; }) }, {}, x => x);
  s.cancel(); finish({ id: "late" }); assert.equal(await operation, null); assert.equal(s.current.id, "accepted");
  let finishConversion;
  const second = s.generate({ generate: async () => ({}) }, {}, () => new Promise(r => { finishConversion = r; }));
  await new Promise(r => setImmediate(r)); s.cancel(); finishConversion({ id: "late-conversion" });
  assert.equal(await second, null); assert.equal(s.candidates.length, 1);
});
test("candidate count and concurrent generation are bounded", async () => {
  const s = new CandidateSession([{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]);
  await assert.rejects(s.generate({}, {}, x => x), /Four alternatives/);
});
test("HTTP adapter uses explicit authorization, omits cookies and rejects malformed responses", async () => {
  let request;
  const provider = new HttpReconstructionProvider("https://service.test/v1/reconstruct", "session-token", async function(url, options) {
    assert.equal(this, globalThis, "browser fetch requires its global receiver");
    request = options; return new Response(JSON.stringify({ image: "invalid" }), { status: 200 });
  });
  await assert.rejects(provider.generate({ image: "fixture" }, new AbortController().signal), /Malformed/);
  assert.equal(request.credentials, "omit"); assert.equal(request.redirect, "error"); assert.equal(request.headers.Authorization, "Bearer session-token");
  const bad = new HttpReconstructionProvider("https://service.test", "", async () => new Response(JSON.stringify({ error: "Quota exceeded" }), { status: 429 }));
  await assert.rejects(bad.generate({}), /Quota exceeded/);
  const html = new HttpReconstructionProvider("https://service.test", "", async () => new Response("<html>error</html>", { status: 500 }));
  await assert.rejects(html.generate({}), /invalid JSON/);
  const huge = new HttpReconstructionProvider("https://service.test", "", async () => new Response("{}", { headers: { "content-length": String(21 * 1024 * 1024) } }));
  await assert.rejects(huge.generate({}), /too large/);
});
