/** Real WASM/PWA integration; synthetic PNG/provider output is explicitly a TEST FIXTURE.
 * Run against cargo xtask web --dev --serve 8765, never a replacement HTML mock. */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { chromium, webkit } from "playwright";

const base = process.env.LIGHTCRAFT_TEST_URL || "http://127.0.0.1:8765";
const engine = process.env.LIGHTCRAFT_TEST_BROWSER || "chromium";
const driver = { chromium, webkit }[engine];
const reportDir = "target/mobile-lab-screenshots/reconstruction" + (engine === "webkit" ? "/webkit" : "");
if (!driver) throw new Error("Use chromium or webkit for LIGHTCRAFT_TEST_BROWSER");
const browser = await driver.launch({ headless: true });
let fixtureServer;
const context = await browser.newContext({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });
const page = await context.newPage(); const errors = []; page.on("pageerror", e => errors.push(String(e)));
const call = (command, params = {}) => page.evaluate(async ({ command, params }) => JSON.parse(await lightcraft.command(command, JSON.stringify(params))), { command, params });
async function exportPixels(photo, baseline, candidate = null) {
  return page.evaluate(async ({ photo, baseline, candidate }) => {
    const previous = globalThis.lightcraftReceivePhotoExport; let timer;
    let receive; const ready = new Promise(resolve => { receive = resolve; });
    globalThis.lightcraftReceivePhotoExport = blob => { receive(blob); return true; };
    try {
      await lightcraft.command("app.export", JSON.stringify({ ids: [photo], path: "reconstruction-browser-fixture.png", format: "png", longEdge: 512, dontEnlarge: true }));
      const blob = await Promise.race([ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Rust PNG export timed out")), 60000); })]);
      const bitmap = await createImageBitmap(blob), canvas = document.createElement("canvas");
      canvas.width = bitmap.width; canvas.height = bitmap.height; const ctx = canvas.getContext("2d");
      ctx.drawImage(bitmap, 0, 0); bitmap.close(); const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      if (baseline) { globalThis.reconstructionBaselinePixels = pixels; return { width: canvas.width, height: canvas.height }; }
      const unpack = async raster => {
        const bytes = Uint8Array.from(atob(raster.data), c => c.charCodeAt(0));
        return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
      };
      const allowed = await unpack(candidate.allowed), protectedMask = await unpack(candidate.protected), alpha = await unpack(candidate.alpha);
      if (canvas.width !== candidate.overlay.width || canvas.height !== candidate.overlay.height) throw new Error("Unexpected export frame");
      let changed = 0, forbiddenChanged = 0;
      for (let i = 0; i < allowed.length; i++) {
        const different = [0, 1, 2, 3].some(k => pixels[i * 4 + k] !== globalThis.reconstructionBaselinePixels[i * 4 + k]);
        if (different) { changed++; if (!allowed[i] || protectedMask[i] || !alpha[i]) forbiddenChanged++; }
      }
      return { changed, forbiddenChanged };
    } finally { clearTimeout(timer); globalThis.lightcraftReceivePhotoExport = previous; }
  }, { photo, baseline, candidate });
}
async function poll(fn, timeout = 90000) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch (e) { last = e; } await page.waitForTimeout(300); }
  throw new Error("Timed out: " + String(last));
}
try {
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.locator(".studio-header").waitFor({ timeout: 180000 });
  const fixture = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = 512; c.height = 320; const ctx = c.getContext("2d");
    ctx.fillStyle = "#92b9c6"; ctx.fillRect(0, 0, 512, 320); ctx.fillStyle = "#73684b"; ctx.fillRect(0, 250, 512, 70);
    ctx.fillStyle = "#d5bca0"; for (const x of [100, 220, 340]) ctx.fillRect(x, 155, 34, 100);
    ctx.fillStyle = "#111"; ctx.font = "16px sans-serif"; ctx.fillText("SYNTHETIC TEST FIXTURE — not AI reconstruction", 15, 24);
    return Array.from(new Uint8Array(await (await new Promise(r => c.toBlob(r))).arrayBuffer()));
  });
  await page.locator("#files_picker").setInputFiles({ name: "reconstruction-test-fixture.png", mimeType: "image/png", buffer: Buffer.from(fixture) });
  const photo = await poll(async () => (await call("catalog.query", { limit: 200 })).photos.find(p => p.fileName === "reconstruction-test-fixture.png")?.id);
  await call("library.select", { ids: [photo] });
  if (await page.locator("#library_dialog").evaluate(d => d.open)) await page.locator("#library_dialog").evaluate(d => d.close());
  await call("view.zoomFit");
  await poll(() => call("reconstruction.input"));
  await exportPixels(photo, true);
  await page.getByRole("tab", { name: "Effects", exact: true }).click();
  await page.locator(".reconstruct-launch").click();
  const workspace = page.locator(".reconstruct-workspace"); await workspace.waitFor();
  assert.match(await workspace.locator("[data-phase]").textContent(), /Selection only/);
  const canvas = workspace.locator("canvas").first(); const box = await canvas.boundingBox(); assert.ok(box.width > 200 && box.height > 100);
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.35); await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.35, { steps: 12 }); await page.mouse.up();
  await workspace.locator('[data-tool="protect"]').click(); await canvas.click({ position: { x: box.width * 0.45, y: box.height * 0.35 } });
  await workspace.locator("[data-undo]").click(); await workspace.locator("[data-redo]").click();
  await workspace.locator("[data-generate]").click(); assert.match(await workspace.locator("[data-status]").textContent(), /agree to transmit/);
  await workspace.locator("details").nth(1).locator("summary").click();
  await workspace.locator("[data-token]").fill("fixture-service-token-not-a-provider-key");
  const output = await page.evaluate(async () => {
    const c = document.createElement("canvas"); c.width = c.height = 1024; const ctx = c.getContext("2d");
    ctx.fillStyle = "#e2c99d"; ctx.fillRect(0, 0, 1024, 1024); return c.toDataURL("image/png").split(",")[1];
  });
  let requests = 0, cancelledResponse;
  fixtureServer = createServer(async (request, response) => {
    const headers = { "Access-Control-Allow-Origin": new URL(base).origin, "Access-Control-Allow-Headers": "authorization,content-type",
      "Access-Control-Allow-Methods": "POST,OPTIONS", "Content-Type": "application/json", "Cache-Control": "no-store" };
    if (request.method === "OPTIONS") { response.writeHead(204, headers); response.end(); return; }
    const reply = (status, value) => { response.writeHead(status, headers); response.end(JSON.stringify(value)); };
    try {
      if (request.method !== "POST" || request.url !== "/v1/reconstruct") { reply(404, { error: "Fixture route not found" }); return; }
      if (request.headers.authorization !== "Bearer fixture-service-token-not-a-provider-key") { reply(401, { error: "Fixture token missing" }); return; }
      let length = 0; const chunks = [];
      for await (const chunk of request) { length += chunk.length; if (length > 24 * 1024 * 1024) throw new Error("Fixture body limit"); chunks.push(chunk); }
      const input = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (typeof input.image !== "string" || typeof input.mask !== "string" || !Array.isArray(input.references)) throw new Error("Fixture input contract");
      requests++;
      if (requests === 1) { reply(502, { error: "Fixture provider failure" }); return; }
      if (requests === 3) { cancelledResponse = response; return; }
      reply(200, { image: output, provider: "SYNTHETIC TEST FIXTURE", model: "fixture-only", request_id: "fixture-request" });
    } catch (error) { if (!response.headersSent) reply(400, { error: String(error.message || error) }); else response.destroy(); }
  });
  await new Promise((resolve, reject) => { fixtureServer.once("error", reject); fixtureServer.listen(0, "127.0.0.1", resolve); });
  await workspace.locator("[data-endpoint]").fill(`http://127.0.0.1:${fixtureServer.address().port}/v1/reconstruct`);
  await workspace.locator("[data-consent]").check(); await workspace.locator("[data-generate]").click();
  await poll(async () => !(await workspace.locator("[data-generate]").isDisabled()));
  assert.match(await workspace.locator("[data-status]").textContent(), /Fixture provider failure/);
  await workspace.locator("[data-consent]").check(); await workspace.locator("[data-generate]").click();
  await poll(async () => !(await workspace.locator("[data-accept]").isDisabled()));
  assert.equal(requests, 2);
  assert.match(await workspace.locator("[data-phase]").textContent(), /AI proposal/);
  // CDP multi-touch is Chromium-specific; candidate/storage/export checks run on both engines.
  if (engine === "chromium") {
    const pinchBox = await canvas.boundingBox(), cx = pinchBox.x + pinchBox.width / 2, cy = pinchBox.y + pinchBox.height / 2;
    const cdp = await context.newCDPSession(page);
    const contacts = spread => [{ x: cx - spread, y: cy, id: 1 }, { x: cx + spread, y: cy, id: 2 }];
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: contacts(45) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: contacts(85) });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    assert.ok((await canvas.boundingBox()).width > pinchBox.width * 1.2, "two fingers zoom the source selection surface");
    assert.ok(await workspace.locator(".reconstruct-proposal").isVisible(), "pinch must not hide a proposal or leave a stray brush stroke");
    await workspace.locator("[data-fit]").click();
  }
  // A cancelled third request keeps the successful alternative intact.
  await workspace.locator("details").nth(1).locator("summary").click();
  await workspace.locator("[data-consent]").check(); await workspace.locator("[data-generate]").click();
  await poll(() => requests === 3); await workspace.locator("[data-cancel]").click();
  cancelledResponse.destroy();
  await poll(async () => !(await workspace.locator("[data-generate]").isDisabled()));
  assert.match(await workspace.locator("[data-status]").textContent(), /cancelled/);
  assert.equal(await workspace.locator("[data-count]").textContent(), "1 / 1");
  // Generate another alternative, refine its protection, then return to the first.
  await workspace.locator("[data-consent]").check(); await workspace.locator("[data-generate]").click();
  await poll(async () => !(await workspace.locator("[data-accept]").isDisabled()));
  assert.equal(await workspace.locator("[data-count]").textContent(), "2 / 2");
  await workspace.locator('[data-tool="protect"]').click();
  await canvas.click({ position: { x: box.width * 0.65, y: box.height * 0.35 } });
  await workspace.locator("[data-prev]").click(); await workspace.locator("[data-next]").click(); await workspace.locator("[data-prev]").click();
  await workspace.locator("[data-opacity]").evaluate(el => { el.value = "50"; el.dispatchEvent(new Event("input", { bubbles: true })); });
  await workspace.locator("[data-view]").selectOption("ghost"); assert.equal(requests, 4);
  await mkdir(reportDir, { recursive: true });
  for (const [name, width, height] of [["iphone-portrait", 393, 852], ["iphone-small", 375, 667], ["iphone-compact-landscape", 568, 320], ["iphone-landscape", 852, 393], ["ipad-portrait", 820, 1180], ["ipad-landscape", 1180, 820], ["desktop", 1440, 900]]) {
    await page.setViewportSize({ width, height }); await page.waitForTimeout(200);
    const bounds = await workspace.boundingBox(); assert.ok(bounds.width <= width + 1 && bounds.height <= height + 1);
    await page.screenshot({ path: `${reportDir}/${name}.png` });
  }
  // Hold asynchronous mask packing so a save cannot associate one candidate's mask
  // with another candidate selected while the worker is still running.
  await page.evaluate(() => {
    const original = Worker.prototype.postMessage; globalThis.reconstructionOriginalPost = original;
    Worker.prototype.postMessage = function(message, ...rest) {
      const send = () => original.call(this, message, ...rest);
      if (message?.action === "saveMasks") setTimeout(send, 1200); else send();
    };
  });
  await workspace.locator("[data-accept]").click();
  for (const name of ["next", "generate", "opacity", "accept"]) assert.ok(await workspace.locator(`[data-${name}]`).isDisabled(), `${name} is locked while saving`);
  await workspace.waitFor({ state: "detached" });
  await page.evaluate(() => { Worker.prototype.postMessage = globalThis.reconstructionOriginalPost; delete globalThis.reconstructionOriginalPost; });
  const accepted = (await call("develop.get")).reconstruction;
  assert.equal(accepted.candidates.length, 2); assert.equal(accepted.opacity, 0.5); assert.equal(accepted.view, "ghost");
  assert.equal(accepted.candidates[0].provider, "SYNTHETIC TEST FIXTURE");
  const flattened = await exportPixels(photo, false, accepted.candidates.find(c => c.id === accepted.selected));
  assert.ok(flattened.changed > 100, "the genuine Rust/WASM PNG export must include the accepted reconstruction");
  assert.equal(flattened.forbiddenChanged, 0, "lossless neutral PNG export must preserve forbidden/protected original pixels");
  const protectedCounts = await page.evaluate(async candidates => {
    const counts = [];
    for (const c of candidates) {
      const packed = Uint8Array.from(atob(c.protected.data), v => v.charCodeAt(0));
      const bytes = new Uint8Array(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
      counts.push(bytes.filter(b => b > 0).length);
    }
    return counts;
  }, accepted.candidates);
  assert.ok(protectedCounts[1] > protectedCounts[0], "mask refinements stay with their candidate and survive switching/acceptance");
  await call("edit.undo"); assert.equal((await call("develop.get")).reconstruction, undefined);
  await call("edit.redo"); assert.deepEqual((await call("develop.get")).reconstruction, accepted);
  await poll(async () => { const state = await call("web.stats"); return !state.dirty && !state.flushing; });
  await page.reload(); await page.locator(".studio-header").waitFor({ timeout: 180000 });
  await call("library.select", { ids: [photo] }); assert.deepEqual((await call("develop.get")).reconstruction, accepted);
  assert.deepEqual(errors, []); console.log(`Real WASM reconstruction workflow passed (${engine}); provider output explicitly synthetic. No live AI quality claim.`);
} catch (error) {
  await mkdir(reportDir, { recursive: true });
  await page.screenshot({ path: `${reportDir}/failure.png`, fullPage: true }).catch(() => {});
  console.error("Reconstruction browser failure", error, errors, await page.locator("[data-status]").textContent().catch(() => "no workspace")); throw error;
} finally {
  await browser.close();
  if (fixtureServer) { fixtureServer.closeAllConnections(); await new Promise(resolve => fixtureServer.close(resolve)); }
}
