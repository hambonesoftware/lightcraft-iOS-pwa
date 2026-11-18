/** Provider-neutral orchestration. No credentials or images are persisted here. */
export const MAX_CANDIDATES = 4;
export function buildPrompt(site, mode) {
  if (!["historical", "structural", "interpretive"].includes(mode)) throw new Error("Unknown reconstruction mode");
  return [
    "Edit the FIRST photograph: complete only the missing architectural elements inside its transparent mask.",
    "Extend the surviving structure naturally. Preserve perspective, materials, light, landscape, people and surviving masonry.",
    "Do not replace the photograph, reframe, crop, move or resize any structure. Keep the exact 1024 square canvas; unused padding is not part of the site.",
    { historical: "Use supplied historical context and documentary references for a plausible reconstruction; avoid inventing claims of accuracy.",
      structural: "Prioritize continuation of existing geometry, symmetry, columns, walls, arches and rooflines.",
      interpretive: "An imaginative reconstruction is permitted, grounded in surviving architectural foundations." }[mode],
    site.name ? `User-identified structure (not independently verified): ${site.name}` : "Unknown structure. Do not invent a historical identification.",
    ...["location", "period", "style", "instructions"].map(k => `${k}: ${String(site[k] || "").slice(0, 2000)}`),
    "User-supplied references (not independently verified): " + (site.references || []).join("; ").slice(0, 4000),
    "Reference images after the first photo are documentary guidance, not replacement photographs."
  ].join("\n");
}

export function validateEndpoint(endpoint) {
  const u = new URL(endpoint);
  if (u.username || u.password || u.search || u.hash) throw new Error("Endpoint must not contain credentials, queries or fragments");
  if (u.protocol !== "https:" && !(u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))) {
    throw new Error("Use HTTPS, or HTTP on localhost for a local service");
  }
  return u.href;
}

export class HttpReconstructionProvider {
  constructor(endpoint, token, fetcher = fetch) { this.endpoint = validateEndpoint(endpoint); this.token = token; this.fetcher = fetcher; }
  async generate(input, signal) {
    const response = await this.fetcher.call(globalThis, this.endpoint, { method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.token}` }, body: JSON.stringify(input) });
    if (Number(response.headers.get("content-length")) > 20 * 1024 * 1024) throw new Error("Provider response is too large");
    if (!response.body) throw new Error("Reconstruction service returned an empty response");
    const reader = response.body.getReader(); let length = 0; const chunks = [];
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; length += value.length;
        if (length > 20 * 1024 * 1024) throw new Error("Provider response is too large"); chunks.push(value); }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    let value;
    try { value = JSON.parse(await new Blob(chunks).text()); }
    catch { throw new Error("Reconstruction service returned invalid JSON. Check the endpoint and retry."); }
    if (!response.ok) throw new Error(value.error || `Reconstruction failed (${response.status})`);
    if (typeof value.image !== "string" || value.image.length < 16 || value.image.length > 12 * 1024 * 1024 ||
        typeof value.provider !== "string" || typeof value.model !== "string" || typeof value.request_id !== "string") {
      throw new Error("Malformed reconstruction provider response");
    }
    return value;
  }
}

export class CandidateSession {
  constructor(candidates = []) { this.candidates = [...candidates]; this.index = Math.max(0, candidates.length - 1); this.controller = null; this.epoch = 0; }
  get current() { return this.candidates[this.index] || null; }
  move(delta) { if (this.candidates.length) this.index = (this.index + delta + this.candidates.length) % this.candidates.length; return this.current; }
  cancel() { this.epoch++; this.controller?.abort(); this.controller = null; }
  async generate(provider, input, convert) {
    if (this.controller) throw new Error("A reconstruction is already generating");
    if (this.candidates.length >= MAX_CANDIDATES) throw new Error("Four alternatives retained. Discard an alternative before generating another.");
    const epoch = ++this.epoch; const controller = new AbortController(); this.controller = controller;
    try {
      const result = await provider.generate(input, controller.signal);
      if (epoch !== this.epoch) return null;
      const candidate = await convert(result);
      if (epoch !== this.epoch) return null;
      this.candidates.push(candidate); this.index = this.candidates.length - 1; return candidate;
    } finally { if (epoch === this.epoch) this.controller = null; }
  }
  discard() { if (this.controller) throw new Error("Cancel generation first"); this.candidates.splice(this.index, 1); this.index = Math.max(0, this.index - 1); }
}
