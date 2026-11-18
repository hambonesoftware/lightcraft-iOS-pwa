// Use the existing WASM decoder and original store in a short-lived worker.
import init, { reconstruction_source } from "./lightcraft_web.js";
self.onmessage = async ({ data }) => {
  try {
    await init({ module_or_path: data.module });
    self.postMessage({ raster: JSON.parse(await reconstruction_source(JSON.stringify(data.origin), data.store)) });
  } catch (error) { self.postMessage({ error: String(error.message || error) }); }
  finally { self.close(); }
};
