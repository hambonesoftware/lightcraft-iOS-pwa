/** Production image-worker unit tests; requires static apps/lightcraft-web at port 8766.
 * These procedural fixtures exercise mask safety, not AI inference or a simulated editor. */
import { chromium, webkit } from "playwright";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
const base = process.env.LIGHTCRAFT_WORKER_TEST_URL || "http://127.0.0.1:8766";
const engine = process.env.LIGHTCRAFT_TEST_BROWSER || "chromium";
const browser = await ({ chromium, webkit }[engine]).launch({ headless: true });
try {
  const page = await browser.newPage(); await page.goto(base + "/manifest.webmanifest");
  const pack = (width, height, channels, bytes) => ({ width, height, channels, data: deflateSync(Buffer.from(bytes)).toString("base64") });
  const fixture = { overlay: pack(3, 1, 3, [255, 0, 0, 0, 255, 0, 0, 0, 255]),
    allowed: pack(3, 1, 1, [0, 255, 255]), protected: pack(3, 1, 1, [0, 255, 0]), alpha: pack(3, 1, 1, [255, 255, 128]) };
  const result = await page.evaluate(async ({ fixture, base, bomb }) => {
    const { reconstructionCanvasTask } = await import(base + "/reconstruction-canvas.mjs");
    const makeCanvas = (w, h) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return c; };
    const worker = new Worker(base + "/reconstruction-worker.mjs", { type: "module" }); let sequence = 0; const pending = new Map();
    worker.onmessage = ({ data }) => {
      if (data.canvasRequest) {
        const r = data.canvasRequest;
        reconstructionCanvasTask(r.action, r.value).then(result => worker.postMessage({ canvasResponse: { id: r.id, result } }))
          .catch(e => worker.postMessage({ canvasResponse: { id: r.id, error: e.message } })); return;
      }
      const p = pending.get(data.id); pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
    };
    const call = (action, value) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); worker.postMessage({ id, action, value }); });
    try {
      const blob = await call("overlay", fixture); const bitmap = await createImageBitmap(blob);
      const c = makeCanvas(3, 1), ctx = c.getContext("2d"); ctx.drawImage(bitmap, 0, 0); bitmap.close();
      const rgba = Array.from(ctx.getImageData(0, 0, 3, 1).data);
      let bombError = ""; try { await call("source", bomb); } catch (e) { bombError = e.message; }
      const masks = await call("saveMasks", { source: fixture.overlay, allowed: new Uint8Array(3), protected: new Uint8Array(3).fill(255) });
      let emptySelection = ""; try { await call("prepare", { source: fixture.overlay, allowed: new Uint8Array(3), protected: new Uint8Array(3) }); } catch (e) { emptySelection = e.message; }
      const square = makeCanvas(1024, 1024), squareCtx = square.getContext("2d");
      squareCtx.fillStyle = "rgba(255,0,0,0.5)"; squareCtx.fillRect(0, 0, 1024, 1024);
      const png = new Uint8Array(await (await new Promise(r => square.toBlob(r, "image/png"))).arrayBuffer()); let text = ""; for (const b of png) text += String.fromCharCode(b);
      const generated = await call("candidate", { image: btoa(text), width: 3, height: 1 });
      const alpha = await call("masks", { allowed: generated.alpha, protected: fixture.protected });
      const reference = await call("reference", new File([png], "fixture.png", { type: "image/png" }));
      const referenceSize = async (w, h) => {
        const c = makeCanvas(w, h), blob = await new Promise(r => c.toBlob(r, "image/png"));
        const text = await call("reference", new File([blob], "small-reference.png", { type: "image/png" }));
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))], { type: "image/png" }));
        try { return [bitmap.width, bitmap.height]; } finally { bitmap.close(); }
      };
      const smallReference = await referenceSize(12, 12), tallReference = await referenceSize(12, 2000);
      const prepared = await call("prepare", { source: fixture.overlay, allowed: new Uint8Array([0,255,255]), protected: new Uint8Array([0,255,0]) });
      const maskBitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(prepared.mask), c => c.charCodeAt(0))], { type: "image/png" }));
      const maskCanvas = makeCanvas(1024, 1024), maskContext = maskCanvas.getContext("2d"); maskContext.drawImage(maskBitmap, 0, 0); maskBitmap.close();
      const maskPixels = maskContext.getImageData(0, 0, 1024, 1).data;
      const providerMaskAlpha = [0,1,2,900].map(x => maskPixels[x * 4 + 3]);
      let badSelection = ""; try { await call("prepare", { source: fixture.overlay, allowed: new Uint8Array(1), protected: new Uint8Array(3) }); } catch(e) { badSelection=e.message; }
      const oversized = new Uint8Array(24); oversized[0] = 137; oversized[1] = 80; const view = new DataView(oversized.buffer); view.setUint32(16, 100000); view.setUint32(20, 100000);
      let referenceError = ""; try { await call("reference", new File([oversized], "oversized.png", { type: "image/png" })); } catch (e) { referenceError = e.message; }
      return { rgba, bombError, emptySelection, masks, alpha: Array.from(alpha.allowed), referenceLength: reference.length, referenceError, smallReference, tallReference, providerMaskAlpha, badSelection };
    } finally { worker.terminate(); }
  }, { fixture, base, bomb: pack(1, 1, 3, new Uint8Array(1024 * 1024)) });
  assert.equal(result.rgba[3], 0, "outside allowed mask"); assert.equal(result.rgba[7], 0, "protected architecture"); assert.equal(result.rgba[11], 128, "provider alpha preserved");
  assert.match(result.bombError, /Oversized/); assert.match(result.emptySelection, /Paint a reconstruction region/);
  assert.equal(result.masks.allowed.channels, 1); assert.ok(result.alpha.every(a => a >= 127 && a <= 128));
  assert.ok(result.referenceLength > 16); assert.match(result.referenceError, /at most 16 megapixels/);
  assert.deepEqual(result.smallReference, [12,12]); assert.deepEqual(result.tallReference, [5,768]);
  assert.deepEqual(result.providerMaskAlpha, [255,255,0,255]); assert.match(result.badSelection, /dimensions/);
  console.log("Production image worker (" + engine + "): preservation, protection, provider alpha, empty-mask save, generation guard and decompression bounds passed.");
} finally { await browser.close(); }
