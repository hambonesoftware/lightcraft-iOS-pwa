/** Bounded PNG conversion, compression and proposal rendering off the main UI thread. */
const b64 = bytes => { let text = ""; for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192)); return btoa(text); };
const unb64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
async function transform(bytes, Constructor) { const stream = new Blob([bytes]).stream().pipeThrough(new Constructor("deflate")); return new Uint8Array(await new Response(stream).arrayBuffer()); }
async function unpack(r) {
  if (!Number.isInteger(r.width) || !Number.isInteger(r.height) || r.width < 1 || r.height < 1 || r.width > 1024 || r.height > 1024 || ![1, 3].includes(r.channels) || r.data.length > 8 * 1024 * 1024) throw new Error("Invalid raster");
  const expected = r.width * r.height * r.channels;
  const bytes = new Uint8Array(expected); let length = 0;
  const reader = new Blob([unb64(r.data)]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  try {
    for (;;) { const { value, done } = await reader.read(); if (done) break;
      if (length + value.length > expected) throw new Error("Oversized reconstruction raster"); bytes.set(value, length); length += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (length !== expected) throw new Error("Invalid raster length"); return bytes;
}
async function pack(width, height, channels, bytes) { return { width, height, channels, data: b64(await transform(bytes, CompressionStream)) }; }
const hasCanvas = (() => {
  if (typeof OffscreenCanvas !== "function") return false;
  try { const probe = new OffscreenCanvas(1, 1); return Boolean(probe.getContext("2d")); } catch { return false; }
})();
const canvasPending = new Map(); let canvasSequence = 0;
const canvasCall = (action, value) => new Promise((resolve, reject) => {
  const id = ++canvasSequence; canvasPending.set(id, { resolve, reject }); self.postMessage({ canvasRequest: { id, action, value } });
});
function dimensions(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 1 || h < 1 || w > 1024 || h > 1024) throw new Error("Invalid reconstruction canvas dimensions");
}
function canvas(w, h) {
  dimensions(w, h);
  const c = new OffscreenCanvas(w, h), ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not allocate a reconstruction image buffer. Free device memory and retry.");
  return [c, ctx];
}
function imageData(rgb, w, h) { const rgba = new Uint8ClampedArray(w * h * 4); for (let i = 0; i < w * h; i++) { rgba.set(rgb.subarray(i * 3, i * 3 + 3), i * 4); rgba[i * 4 + 3] = 255; } return new ImageData(rgba, w, h); }
async function encodePng(image) {
  if (!hasCanvas) return canvasCall("encode", image);
  const [c, ctx] = canvas(image.width, image.height);
  try { ctx.putImageData(image, 0, 0); return await c.convertToBlob({ type: "image/png" }); }
  finally { c.width = c.height = 1; }
}
async function png64(image) { return b64(new Uint8Array(await (await encodePng(image)).arrayBuffer())); }
function providerPng(text) {
  if (typeof text !== "string" || text.length > 12 * 1024 * 1024) throw new Error("Invalid or oversized provider PNG");
  const bytes = unb64(text);
  // Reject unexpected dimensions before asking the browser to allocate a decoded bitmap.
  if (bytes.length < 24 || bytes.length > 8 * 1024 * 1024 || bytes[0] !== 137 || bytes[1] !== 80) throw new Error("Provider returned a non-PNG or oversized image");
  const header = new DataView(bytes.buffer); if (header.getUint32(16) !== 1024 || header.getUint32(20) !== 1024) throw new Error("Provider changed the image dimensions");
  return new Blob([bytes], { type: "image/png" });
}
async function checkReferenceDimensions(file) {
  const b = new Uint8Array(await file.arrayBuffer()), d = new DataView(b.buffer); let size = null;
  if (file.type === "image/png" && b.length >= 24 && b[0] === 137 && b[1] === 80) size = [d.getUint32(16), d.getUint32(20)];
  if (file.type === "image/jpeg" && b[0] === 255 && b[1] === 216) {
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 255) break;
      while (i < b.length && b[i] === 255) i++;
      const marker = b[i++]; if (marker === 217 || marker === 218) break;
      if ((marker >= 208 && marker <= 215) || marker === 1) continue;
      if (i + 2 > b.length) break;
      const length = d.getUint16(i); if (length < 2 || i + length > b.length) break;
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker) && length >= 7) { size = [d.getUint16(i + 5), d.getUint16(i + 3)]; break; }
      i += length;
    }
  }
  if (file.type === "image/webp" && b.length >= 30 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") {
    let i = 12;
    while (i + 8 <= b.length) {
      const chunk = String.fromCharCode(...b.subarray(i, i + 4)), length = d.getUint32(i + 4, true), p = i + 8;
      if (p + length > b.length) break;
      if (chunk === "VP8X" && length >= 10) { size = [1 + b[p + 4] + (b[p + 5] << 8) + (b[p + 6] << 16), 1 + b[p + 7] + (b[p + 8] << 8) + (b[p + 9] << 16)]; break; }
      if (chunk === "VP8 " && length >= 10 && b[p + 3] === 157 && b[p + 4] === 1 && b[p + 5] === 42) { size = [d.getUint16(p + 6, true) & 16383, d.getUint16(p + 8, true) & 16383]; break; }
      if (chunk === "VP8L" && length >= 5 && b[p] === 47) { size = [1 + b[p + 1] + ((b[p + 2] & 63) << 8), 1 + (b[p + 2] >> 6) + (b[p + 3] << 2) + ((b[p + 4] & 15) << 10)]; break; }
      i = p + length + (length % 2);
    }
  }
  if (!size || size[0] < 1 || size[1] < 1 || size[0] > 8192 || size[1] > 8192 || size[0] * size[1] > 16 * 1024 * 1024) {
    throw new Error("Reference must be a valid PNG, JPEG or WebP of at most 16 megapixels and 8192 pixels per side. Resize the reference and retry.");
  }
}
async function run(action, v) {
  if (action === "source") return imageData(await unpack(v), v.width, v.height);
  if (action === "saveMasks") {
    const { source, allowed, protected: protectedMask } = v, w = source.width, h = source.height;
    if (allowed.length !== w * h || protectedMask.length !== w * h) throw new Error("Selection dimensions do not match photograph");
    return { allowed: await pack(w, h, 1, allowed), protected: await pack(w, h, 1, protectedMask) };
  }
  if (action === "prepare") {
    const { source, allowed, protected: protectedMask } = v; const w = source.width, h = source.height;
    const rgb = await unpack(source);
    if (allowed.length !== w * h || protectedMask.length !== w * h) throw new Error("Selection dimensions do not match photograph");
    const rgba = new Uint8ClampedArray(1024 * 1024 * 4); let selected = 0;
    // OpenAI mask: transparent edits; opaque protects. Padding is always protected.
    for (let y = 0; y < 1024; y++) for (let x = 0; x < 1024; x++) {
      const i = y * 1024 + x; let a = 255;
      if (x < w && y < h && allowed[y * w + x] && !protectedMask[y * w + x]) { a = 255 - allowed[y * w + x]; selected++; }
      rgba[i * 4 + 3] = a;
    }
    if (!selected) throw new Error("Paint a reconstruction region first. Protected pixels cannot be reconstructed.");
    const photo = new Uint8ClampedArray(1024 * 1024 * 4).fill(128);
    for (let i = 0; i < 1024 * 1024; i++) photo[i * 4 + 3] = 255;
    const sourcePixels = imageData(rgb, w, h).data;
    for (let y = 0; y < h; y++) photo.set(sourcePixels.subarray(y * w * 4, (y + 1) * w * 4), y * 1024 * 4);
    return { image: await png64(new ImageData(photo, 1024, 1024)), mask: await png64(new ImageData(rgba, 1024, 1024)),
      allowed: await pack(w, h, 1, allowed), protected: await pack(w, h, 1, protectedMask), alpha: await pack(w, h, 1, new Uint8Array(w * h).fill(255)) };
  }
  if (action === "candidate") {
    const w = v.width, h = v.height; dimensions(w, h);
    const blob = providerPng(v.image); let pixels;
    if (!hasCanvas) pixels = await canvasCall("decode", { blob, width: w, height: h });
    else {
      const bitmap = await createImageBitmap(blob); let c;
      try { const pair = canvas(w, h); c = pair[0]; const ctx = pair[1]; ctx.drawImage(bitmap, 0, 0); pixels = ctx.getImageData(0, 0, w, h); }
      finally { bitmap.close(); if (c) c.width = c.height = 1; }
    }
    const rgba = pixels.data; const rgb = new Uint8Array(w * h * 3), alpha = new Uint8Array(w * h);
    for (let i = 0; i < rgb.length / 3; i++) { rgb.set(rgba.subarray(i * 4, i * 4 + 3), i * 3); alpha[i] = rgba[i * 4 + 3]; }
    return { overlay: await pack(w, h, 3, rgb), alpha: await pack(w, h, 1, alpha) };
  }
  if (action === "masks") return { allowed: await unpack(v.allowed), protected: await unpack(v.protected) };
  if (action === "overlay") {
    const rgb = await unpack(v.overlay), allowed = v.allowedBytes || await unpack(v.allowed), protectedMask = v.protectedBytes || await unpack(v.protected), alpha = await unpack(v.alpha);
    const image = imageData(rgb, v.overlay.width, v.overlay.height);
    const w = image.width, h = image.height, distance = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (allowed[i] && !protectedMask[i]) distance[i] = 1 + Math.min(x ? distance[i - 1] : 0, y ? distance[i - w] : 0);
    }
    for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x; distance[i] = Math.min(distance[i], 1 + Math.min(x + 1 < w ? distance[i + 1] : 0, y + 1 < h ? distance[i + w] : 0));
    }
    const feather = (v.feather || 0) * Math.max(w, h);
    for (let i = 0; i < allowed.length; i++) {
      let a = protectedMask[i] ? 0 : allowed[i] * alpha[i] / 255 * (feather ? Math.min(1, distance[i] / feather) : 1);
      if (v.view === "outline") {
        const x = i % w, y = Math.floor(i / w), right = (y * w + Math.min(w - 1, x + 1)) * 3, bottom = (Math.min(h - 1, y + 1) * w + x) * 3;
        let edge = 0; for (let k = 0; k < 3; k++) edge += Math.abs(rgb[i * 3 + k] - rgb[right + k]) + Math.abs(rgb[i * 3 + k] - rgb[bottom + k]);
        if (edge < 35) a = 0; image.data.set([108, 211, 237], i * 4);
      }
      image.data[i * 4 + 3] = Math.round(a * (v.opacity ?? 1));
    }
    return encodePng(image);
  }
  if (action === "reference") {
    if (v.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(v.type)) throw new Error("Reference must be a PNG, JPEG or WebP under 8 MiB");
    await checkReferenceDimensions(v);
    if (!hasCanvas) return b64(new Uint8Array(await (await canvasCall("reference", v)).arrayBuffer()));
    const bitmap = await createImageBitmap(v); let c;
    try {
      if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 16 * 1024 * 1024) throw new Error("Reference exceeds its pixel limit");
      const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height));
      const pair = canvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale))); c = pair[0];
      pair[1].drawImage(bitmap, 0, 0, c.width, c.height); return b64(new Uint8Array(await (await c.convertToBlob({ type: "image/png" })).arrayBuffer()));
    } finally { bitmap.close(); if (c) c.width = c.height = 1; }
  }
  throw new Error("Unknown reconstruction operation");
}
let tasks = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data.canvasResponse) {
    const { id, result, error } = data.canvasResponse, pending = canvasPending.get(id);
    if (pending) { canvasPending.delete(id); error ? pending.reject(new Error(error)) : pending.resolve(result); }
    return;
  }
  const { id, action, value } = data;
  // One image operation at a time bounds live buffers, even during rapid preview changes.
  tasks = tasks.then(async () => {
    try { self.postMessage({ id, result: await run(action, value) }); } catch (error) { self.postMessage({ id, error: String(error.message || error) }); }
  });
};
