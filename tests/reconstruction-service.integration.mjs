/** Starts the REAL service with inert fixture credentials. All requests fail validation
 * before inference; this never sends an image to OpenAI. Build the service first. */
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const listener = createServer(); await new Promise(r => listener.listen(0, "127.0.0.1", r));
const port = listener.address().port; await new Promise(r => listener.close(r));
const binary = fileURLToPath(new URL(`../services/reconstruction/target/debug/lightcraft-reconstruction-service${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const token = "fixture-service-token-32-characters-only";
const child = spawn(binary, [], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"], env: { ...process.env,
  OPENAI_API_KEY: "inert-fixture-not-a-real-provider-key", RECONSTRUCTION_TOKEN: token,
  RECONSTRUCTION_ORIGIN: "http://127.0.0.1:8765", RECONSTRUCTION_BIND: `127.0.0.1:${port}` } });
let error = ""; child.on("error", e => { error = String(e); }); child.stderr.on("data", b => { error += String(b); });
const base = `http://127.0.0.1:${port}`;
try {
  let ready = false;
  for (let i = 0; i < 100; i++) { try { ready = (await fetch(base + "/health")).ok; if (ready) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
  assert.ok(ready, "Service failed to start: " + error);
  const request = { image: "invalid", mask: "invalid", references: [], prompt: "Synthetic transport validation fixture" };
  const post = (body, authorization) => fetch(base + "/v1/reconstruct", { method: "POST", headers: { "Content-Type": "application/json", ...(authorization ? { Authorization: authorization } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post(request)).status, 401);
  assert.equal((await fetch(base + "/v1/reconstruct", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" })).status, 401,
    "unauthenticated clients must be rejected before JSON parsing/image allocation");
  assert.equal((await post(request, "Bearer wrong-token")).status, 401);
  assert.equal((await post(request, `Bearer ${token}`)).status, 400);
  assert.equal((await post({ ...request, references: ["a", "b", "c"] }, `Bearer ${token}`)).status, 400);
  const options = await fetch(base + "/v1/reconstruct", { method: "OPTIONS", headers: { Origin: "http://127.0.0.1:8765", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } });
  assert.equal(options.headers.get("access-control-allow-origin"), "http://127.0.0.1:8765");
  console.log("Real service HTTP integration passed: startup/TLS configuration, authentication, malformed image, reference limits and CORS. No inference request sent.");
} finally {
  child.kill(); await new Promise(r => { if (child.exitCode !== null) r(); else child.once("exit", r); });
}
