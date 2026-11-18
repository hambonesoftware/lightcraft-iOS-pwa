/** Bounded asynchronous browser-codec bridge for engines without worker canvas support.
 * Mask math, compression, inference and final LightCraft compositing stay outside this bridge.
 */
function dimensions(width, height, max = 1024) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > max || height > max) {
    throw new Error("Invalid reconstruction canvas dimensions");
  }
}
async function withCanvas(width, height, draw) {
  dimensions(width, height);
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  try {
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not allocate a bounded image buffer. Free device memory and retry.");
    return await draw(canvas, context);
  } finally { canvas.width = canvas.height = 1; }
}
const png = canvas => new Promise((resolve, reject) => canvas.toBlob(blob =>
  blob ? resolve(blob) : reject(new Error("Could not encode reconstruction PNG. Free device memory and retry.")), "image/png"));

export async function reconstructionCanvasTask(action, value) {
  if (action === "encode") {
    if (!(value instanceof ImageData)) throw new Error("Invalid reconstruction pixel buffer");
    return withCanvas(value.width, value.height, async (canvas, context) => {
      context.putImageData(value, 0, 0); return png(canvas);
    });
  }
  if (action === "decode") {
    dimensions(value.width, value.height);
    if (!(value.blob instanceof Blob) || value.blob.size > 8 * 1024 * 1024) throw new Error("Invalid or oversized provider PNG");
    const header = new Uint8Array(await value.blob.slice(0, 24).arrayBuffer());
    const view = new DataView(header.buffer);
    if (header.length < 24 || header[0] !== 137 || header[1] !== 80 || view.getUint32(16) !== 1024 || view.getUint32(20) !== 1024) {
      throw new Error("Provider changed the image dimensions");
    }
    const bitmap = await createImageBitmap(value.blob);
    try {
      return await withCanvas(value.width, value.height, (_, context) => {
        context.drawImage(bitmap, 0, 0); return context.getImageData(0, 0, value.width, value.height);
      });
    } finally { bitmap.close(); }
  }
  if (action === "reference") {
    // The worker verifies file headers before requesting a decode. Never force resizeWidth:
    // that can upscale a narrow illustration into an enormous temporary bitmap.
    if (!(value instanceof Blob) || value.size > 8 * 1024 * 1024) throw new Error("Reference exceeds its size limit");
    const bitmap = await createImageBitmap(value);
    try {
      if (bitmap.width > 8192 || bitmap.height > 8192 || bitmap.width * bitmap.height > 16 * 1024 * 1024) throw new Error("Reference exceeds its pixel limit");
      const scale = Math.min(1, 768 / Math.max(bitmap.width, bitmap.height));
      const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
      return await withCanvas(width, height, async (canvas, context) => {
        context.drawImage(bitmap, 0, 0, width, height); return png(canvas);
      });
    } finally { bitmap.close(); }
  }
  throw new Error("Unknown reconstruction canvas operation");
}
