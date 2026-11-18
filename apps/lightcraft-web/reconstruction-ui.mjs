import { CandidateSession, HttpReconstructionProvider, buildPrompt } from "./reconstruction-core.mjs";
import { reconstructionCanvasTask } from "./reconstruction-canvas.mjs";

// Page-session configuration only. Never put access tokens in localStorage or recipes.
const connection = { endpoint: "", token: "" };

/** Dedicated source-frame selection; accepted pixels always render through Rust. */
export async function openReconstruction({ call, photo, notify, onSaved = async () => {} }) {
  let worker, dialog, resize, closed = false;
  try {
    const input = await call("reconstruction.input");
    if (input.photo !== photo) throw new Error("Photograph changed; reopen Reconstruct");
    const settings = await call("develop.get", { id: photo });
    const prior = settings.reconstruction;
    const storage = await call("web.stats");
    const source = await new Promise((resolve, reject) => {
      const decoder = new Worker(new URL("./reconstruction-source-worker.mjs", import.meta.url), { type: "module" });
      const timer = setTimeout(() => { decoder.terminate(); reject(new Error("Source decoding timed out. Try a smaller photograph.")); }, 90000);
      decoder.onmessage = ({ data }) => { clearTimeout(timer); decoder.terminate(); data.error ? reject(new Error(data.error)) : resolve(data.raster); };
      decoder.onerror = () => { clearTimeout(timer); decoder.terminate(); reject(new Error("Source decoder failed. Retry after freeing device memory.")); };
      decoder.postMessage({ module: globalThis.lightcraftModule, origin: input.origin, store: storage.storage });
    });
    const w = source.width, h = source.height;
    worker = new Worker(new URL("./reconstruction-worker.mjs", import.meta.url), { type: "module" });
    let sequence = 0; const pending = new Map();
    worker.onmessage = ({ data }) => {
      if (data.canvasRequest) {
        const request = data.canvasRequest;
        reconstructionCanvasTask(request.action, request.value)
          .then(result => { if (!closed) worker.postMessage({ canvasResponse: { id: request.id, result } }); })
          .catch(error => { if (!closed) worker.postMessage({ canvasResponse: { id: request.id, error: String(error.message || error) } }); });
        return;
      }
      const p = pending.get(data.id); if (!p) return; pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
    };
    worker.onerror = () => { for (const p of pending.values()) p.reject(new Error("Image worker failed. Close and retry.")); pending.clear(); };
    const work = (action, value) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); worker.postMessage({ id, action, value }); });
    const session = new CandidateSession(prior?.candidates || []);
    if (prior) session.index = Math.max(0, session.candidates.findIndex(c => c.id === prior.selected));
    let allowed = new Uint8Array(w * h), protectedMask = new Uint8Array(w * h), undo = [], redo = [];
    let tool = "allow", painting = false, previous = null, zoom = 1, panX = 0, panY = 0, overlayURL = null, busy = false, generationEpoch = 0, viewEpoch = 0;
    let loadingCandidate = false, displayedCandidate = null;
    const maskDrafts = new Map();
    const pointers = new Map(); let gesture = null, strokeDisplay = null;
    const site = { name: "", location: "", period: "", style: "", instructions: "", references: [], ...prior?.site };
    dialog = document.createElement("dialog"); dialog.className = "reconstruct-workspace";
    dialog.innerHTML = `<header><strong>Reconstruct</strong><span data-phase>Selection only · no AI result yet</span><button type="button" data-close aria-label="Close reconstruction">Done</button></header>
      <div class="reconstruct-photo"><div class="reconstruct-stage"><canvas aria-label="Paint missing architecture or protect surviving masonry"></canvas><img class="reconstruct-proposal" alt="Reconstruction proposal" hidden><canvas class="reconstruct-mask" aria-hidden="true"></canvas></div></div>
      <div class="reconstruct-controls">
        <div class="reconstruct-tools" role="group" aria-label="Selection tool"><button data-tool="allow" aria-pressed="true">Paint missing region</button><button data-tool="protect" aria-pressed="false">Protect masonry</button><button data-tool="erase" aria-pressed="false">Erase</button><button data-tool="pan" aria-pressed="false">Pan / zoom</button></div>
        <div class="reconstruct-tools"><label>Brush <input data-brush type="range" min="3" max="150" value="36"></label><button data-undo>Undo</button><button data-redo>Redo</button><button data-clear>Clear selection</button><button data-fit>Fit photo</button></div>
        <label>Structure <input data-name maxlength="200" placeholder="Unknown structure — or enter a site name"></label>
        <label>Approach <select data-mode><option value="historical">Historical</option><option value="structural">Structural</option><option value="interpretive">Interpretive</option></select></label>
        <details><summary>Site details and references</summary><label>Location <input data-location maxlength="500"></label><label>Historical period <input data-period maxlength="500"></label><label>Architectural style <input data-style maxlength="500"></label><label>Instructions <textarea data-instructions maxlength="2000" placeholder="For example, restore the missing roof and continue the surviving columns"></textarea></label><label>Documentary sources <textarea data-sources maxlength="4000" placeholder="One citation or source URL per line; supplied information is not independently verified"></textarea></label><label>Reference images (up to 2) <input data-references type="file" accept="image/png,image/jpeg,image/webp" multiple></label></details>
        <details><summary>Reconstruction service</summary><label>Service endpoint <input data-endpoint type="url" placeholder="https://your-service.example/v1/reconstruct" autocomplete="off"></label><label>Service access token <input data-token type="password" autocomplete="off" placeholder="Session only; never saved"></label><p>Generate sends a bounded photograph preview, selection mask, site details and selected references to this service and its AI provider. Provider retention policies apply. Originals stay on this device. No transmission occurs until you check consent and tap Generate.</p><label><input data-consent type="checkbox"> I agree to transmit these inputs for this generation</label></details>
        <div class="reconstruct-tools"><button data-generate>Generate reconstruction</button><button data-cancel hidden>Cancel generation</button><button data-prev aria-label="Previous candidate">←</button><output data-count>No candidates</output><button data-next aria-label="Next candidate">→</button></div>
        <label>Visibility <input data-opacity type="range" min="0" max="100" value="100"><output data-percent>100%</output></label>
        <label>View <select data-view><option value="realistic">Realistic</option><option value="ghost">Ghost reconstruction</option><option value="outline">Illustrative outline approximation</option><option value="original">Original (hide reconstruction)</option></select></label>
        <label>Edge refinement <input data-feather type="range" min="0" max="50" value="0"><small>Feathers inward within the permitted region</small></label>
        <p data-status role="status" aria-live="polite">Selection only: cyan permits additions; amber protects original pixels. Paint broadly over all missing architecture, including surrounding sky. Generate to see a reconstruction. Use two fingers to pan and zoom.</p>
        <div class="reconstruct-tools"><button data-preview>Preview refinement</button><button data-accept>Accept reconstruction</button><button data-discard>Discard candidate</button><button data-overlay>Export overlay PNG</button><button data-original-export>Export original file</button><button data-remove>Remove saved effect</button></div>
        <p>Proposals are speculative AI interpretations. Supplied site information and references are recorded separately from the generated result. Accept to see the full LightCraft rendering and use the existing Save / Share workflow.</p>
      </div>`;
    document.body.append(dialog);
    const el = name => dialog.querySelector(`[data-${name}]`);
    const base = dialog.querySelector("canvas"), maskCanvas = dialog.querySelector(".reconstruct-mask"), stage = dialog.querySelector(".reconstruct-stage"), proposal = dialog.querySelector(".reconstruct-proposal");
    base.width = maskCanvas.width = w; base.height = maskCanvas.height = h;
    base.getContext("2d").putImageData(await work("source", source), 0, 0);
    for (const k of ["name", "location", "period", "style", "instructions"]) el(k).value = site[k];
    el("sources").value = site.references.join("\n"); el("mode").value = prior?.mode || "historical";
    el("endpoint").value = connection.endpoint; el("token").value = connection.token;
    for (const [name, id, scale] of [["opacity", "reconstruction.opacity", 1], ["feather", "reconstruction.feather", 10]]) {
      const spec = input.controls.find(c => c.id === id);
      if (!spec) throw new Error("Reconstruction control specification is unavailable");
      el(name).min = spec.min * scale; el(name).max = spec.max * scale; el(name).step = spec.step * scale;
    }
    el("opacity").value = Math.round((prior?.opacity ?? 1) * 100); el("view").value = prior?.view || "realistic"; el("feather").value = Math.round((prior?.feather || 0) * 1000);
    const status = text => { el("status").textContent = text; el("status").scrollIntoView({ block: "nearest" }); };
    function updateTransform() { stage.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`; }
    resize = new ResizeObserver(() => {
      const surface = dialog.querySelector(".reconstruct-photo");
      const scale = Math.min(surface.clientWidth / w, surface.clientHeight / h);
      stage.style.width = `${w * scale}px`; stage.style.height = `${h * scale}px`;
    });
    resize.observe(dialog.querySelector(".reconstruct-photo"));
    function updatePhase() {
      el("phase").textContent = !session.current ? "Selection only · no AI result yet"
        : !maskCanvas.hidden || proposal.hidden ? "Mask editing · preview the result"
        : el("view").value === "original" || Number(el("opacity").value) === 0 ? "Original · reconstruction hidden"
        : "AI proposal · originals preserved";
    }
    function drawMask() {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < allowed.length; i++) {
        if (protectedMask[i]) { rgba.set([255, 180, 45, 130], i * 4); }
        else if (allowed[i]) { rgba.set([65, 210, 230, 110], i * 4); }
      }
      maskCanvas.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0); updatePhase();
    }
    function checkpoint() { undo.push([allowed.slice(), protectedMask.slice()]); if (undo.length > 20) undo.shift(); redo = []; }
    function visibility() {
      const value = Number(el("opacity").value); el("percent").textContent = value + "%";
      proposal.style.opacity = el("view").value === "original" ? 0 : value / 100 * (el("view").value === "ghost" ? 0.4 : 1); updatePhase();
    }
    async function showCandidate() {
      const epoch = ++viewEpoch;
      const candidate = session.current;
      if (displayedCandidate && session.candidates.some(c => c.id === displayedCandidate)) {
        maskDrafts.set(displayedCandidate, { allowed: allowed.slice(), protected: protectedMask.slice() });
      }
      loadingCandidate = true;
      for (const node of dialog.querySelectorAll("[data-tool],[data-undo],[data-redo],[data-clear],[data-brush],[data-view],[data-feather]")) node.disabled = true;
      el("count").textContent = candidate ? `${session.index + 1} / ${session.candidates.length}` : "No candidates";
      for (const k of ["accept", "discard", "overlay", "prev", "next", "generate"]) el(k).disabled = true;
      el("generate").textContent = candidate ? "Generate another alternative" : "Generate reconstruction";
      proposal.hidden = !candidate;
      if (overlayURL) { URL.revokeObjectURL(overlayURL); overlayURL = null; }
      try {
        if (candidate) {
          const masks = maskDrafts.get(candidate.id) || await work("masks", candidate);
          if (epoch !== viewEpoch || closed) return;
          allowed = masks.allowed.slice(); protectedMask = masks.protected.slice();
          const blob = await work("overlay", { ...candidate, allowedBytes: allowed, protectedBytes: protectedMask, view: el("view").value, feather: Number(el("feather").value) / 1000 });
          if (epoch !== viewEpoch || closed) return;
          overlayURL = URL.createObjectURL(blob); proposal.src = overlayURL; maskCanvas.hidden = true;
          dialog.querySelectorAll("details")[1].open = false;
          status(`Candidate from ${candidate.provider} (${candidate.model}). This is a proposal, not verified historical evidence.`);
        } else maskCanvas.hidden = false;
        displayedCandidate = candidate?.id || null; undo = []; redo = [];
        drawMask(); visibility();
      } finally {
        if (epoch === viewEpoch && !closed) {
          loadingCandidate = false; el("generate").disabled = busy;
          for (const node of dialog.querySelectorAll("[data-tool],[data-undo],[data-redo],[data-clear],[data-brush],[data-view],[data-feather]")) node.disabled = busy;
          for (const k of ["accept", "discard", "overlay", "prev", "next"]) el(k).disabled = !candidate || busy;
        }
      }
    }
    function point(event) { const rect = base.getBoundingClientRect(); return { x: (event.clientX - rect.left) * w / rect.width, y: (event.clientY - rect.top) * h / rect.height }; }
    function dab(p, pressure) {
      const radius = Number(el("brush").value) * Math.max(0.25, pressure || 0.5);
      const loX = Math.max(0, Math.floor(p.x - radius)), hiX = Math.min(w - 1, Math.ceil(p.x + radius));
      const loY = Math.max(0, Math.floor(p.y - radius)), hiY = Math.min(h - 1, Math.ceil(p.y + radius));
      for (let y = loY; y <= hiY; y++) for (let x = loX; x <= hiX; x++) if ((x - p.x) ** 2 + (y - p.y) ** 2 <= radius ** 2) {
        const i = y * w + x; if (tool === "allow") allowed[i] = 255; else if (tool === "protect") protectedMask[i] = 255; else { allowed[i] = 0; protectedMask[i] = 0; }
      }
    }
    const surface = dialog.querySelector(".reconstruct-photo");
    surface.addEventListener("pointerdown", event => {
      if (busy || loadingCandidate) return; surface.setPointerCapture(event.pointerId); pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) {
        if (painting && undo.length) {
          [allowed, protectedMask] = undo.pop(); drawMask();
          if (strokeDisplay) { proposal.hidden = strokeDisplay.proposalHidden; maskCanvas.hidden = strokeDisplay.maskHidden; undo = strokeDisplay.undo; redo = strokeDisplay.redo; }
          strokeDisplay = null; updatePhase();
        }
        painting = false; const [a, b] = [...pointers.values()]; gesture = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, panX, panY }; return;
      }
      previous = point(event);
      if (tool !== "pan") { strokeDisplay = { proposalHidden: proposal.hidden, maskHidden: maskCanvas.hidden, undo: undo.slice(), redo: redo.slice() }; checkpoint(); painting = true; maskCanvas.hidden = false; proposal.hidden = true; dab(previous, event.pointerType === "pen" ? event.pressure : 0.5); drawMask(); }
      else gesture = { x: event.clientX, y: event.clientY, panX, panY };
    });
    surface.addEventListener("pointermove", event => {
      if (busy || loadingCandidate || !pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2 && gesture?.distance) { const [a, b] = [...pointers.values()]; zoom = Math.min(6, Math.max(1, gesture.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, gesture.distance))); panX = gesture.panX + (a.x + b.x) / 2 - gesture.x; panY = gesture.panY + (a.y + b.y) / 2 - gesture.y; updateTransform(); return; }
      if (tool === "pan" && gesture) { panX = gesture.panX + event.clientX - gesture.x; panY = gesture.panY + event.clientY - gesture.y; updateTransform(); return; }
      if (!painting) return; const p = point(event), distance = Math.hypot(p.x - previous.x, p.y - previous.y), steps = Math.min(2048, Math.max(1, Math.ceil(distance / 3)));
      for (let i = 1; i <= steps; i++) dab({ x: previous.x + (p.x - previous.x) * i / steps, y: previous.y + (p.y - previous.y) * i / steps }, event.pointerType === "pen" ? event.pressure : 0.5);
      previous = p; drawMask();
    });
    for (const name of ["pointerup", "pointercancel"]) surface.addEventListener(name, event => { pointers.delete(event.pointerId); painting = false; gesture = null; strokeDisplay = null; });
    surface.addEventListener("wheel", event => { event.preventDefault(); zoom = Math.min(6, Math.max(1, zoom * (event.deltaY < 0 ? 1.1 : 0.9))); updateTransform(); }, { passive: false });
    dialog.querySelectorAll("[data-tool]").forEach(button => button.onclick = () => { tool = button.dataset.tool; dialog.querySelectorAll("[data-tool]").forEach(b => b.setAttribute("aria-pressed", String(b === button))); maskCanvas.hidden = false; updatePhase(); });
    el("undo").onclick = () => { if (undo.length) { redo.push([allowed, protectedMask]); [allowed, protectedMask] = undo.pop(); maskCanvas.hidden = false; drawMask(); } };
    el("redo").onclick = () => { if (redo.length) { undo.push([allowed, protectedMask]); [allowed, protectedMask] = redo.pop(); maskCanvas.hidden = false; drawMask(); } };
    el("clear").onclick = () => { checkpoint(); allowed.fill(0); protectedMask.fill(0); maskCanvas.hidden = false; drawMask(); };
    el("fit").onclick = () => { zoom = 1; panX = panY = 0; updateTransform(); };
    const attempt = fn => async () => { try { await fn(); } catch (e) { status(e.message || String(e)); } };
    const refreshOverlay = async () => {
      if (!session.current || loadingCandidate) return; const epoch = ++viewEpoch;
      const blob = await work("overlay", { ...session.current, allowedBytes: allowed, protectedBytes: protectedMask, view: el("view").value, feather: Number(el("feather").value) / 1000 });
      if (closed || epoch !== viewEpoch) return;
      if (overlayURL) URL.revokeObjectURL(overlayURL); overlayURL = URL.createObjectURL(blob); proposal.src = overlayURL; proposal.hidden = false; maskCanvas.hidden = true; visibility();
    };
    el("opacity").oninput = visibility; el("view").onchange = attempt(refreshOverlay);
    el("feather").onchange = attempt(refreshOverlay); el("preview").onclick = attempt(refreshOverlay);
    el("prev").onclick = attempt(async () => { session.move(-1); await showCandidate(); }); el("next").onclick = attempt(async () => { session.move(1); await showCandidate(); });
    el("discard").onclick = attempt(async () => { const id = session.current?.id; session.discard(); maskDrafts.delete(id); await showCandidate(); });
    el("cancel").onclick = () => { generationEpoch++; session.cancel(); status("Generation cancelled. Accepted reconstruction is unchanged. Upstream processing or charges may continue."); };
    el("generate").onclick = attempt(async () => {
      if (!el("consent").checked) { status("Open Reconstruction service, configure the endpoint and agree to transmit the selected inputs first."); return; }
      const provider = new HttpReconstructionProvider(el("endpoint").value, el("token").value);
      connection.endpoint = el("endpoint").value; connection.token = el("token").value;
      const references = [...el("references").files]; if (references.length > 2) throw new Error("Select at most two reference images");
      for (const k of ["name", "location", "period", "style", "instructions"]) site[k] = el(k).value.trim();
      site.references = el("sources").value.split("\n").map(s => s.trim()).filter(Boolean);
      const mode = el("mode").value, prompt = buildPrompt(site, mode);
      const epoch = ++generationEpoch;
      busy = true; el("generate").disabled = true; el("cancel").hidden = false; el("consent").checked = false;
      for (const node of dialog.querySelectorAll(".reconstruct-controls button, .reconstruct-controls input, .reconstruct-controls select, .reconstruct-controls textarea")) if (node !== el("cancel")) node.disabled = true;
      status("Preparing bounded preview, then generating. This may take several minutes…");
      try {
        const prepared = await work("prepare", { source, allowed: allowed.slice(), protected: protectedMask.slice() });
        const refs = []; for (const file of references) refs.push(await work("reference", file));
        if (epoch !== generationEpoch || closed) return;
        const c = await session.generate(provider, { image: prepared.image, mask: prepared.mask, prompt, references: refs }, async result => {
          const assets = await work("candidate", { image: result.image, width: w, height: h });
          return { id: crypto.randomUUID(), overlay: assets.overlay,
            allowed: prepared.allowed, protected: prepared.protected, alpha: assets.alpha, provider: result.provider, model: result.model,
            request_id: result.request_id, created: new Date().toISOString(), prompt, provenance: [...site.references, ...references.map(f => `User reference image: ${f.name}`)] };
        });
        if (c && !closed) { status("Proposal ready"); await showCandidate(); }
      } catch (e) { if (e.name !== "AbortError") throw e; }
      finally { busy = false; if (!closed) { for (const node of dialog.querySelectorAll(".reconstruct-controls button, .reconstruct-controls input, .reconstruct-controls select, .reconstruct-controls textarea")) node.disabled = false; el("cancel").hidden = true; for (const k of ["accept", "discard", "overlay", "prev", "next"]) el(k).disabled = !session.current; } }
    });
    el("accept").onclick = attempt(async () => {
      if (!session.current || busy || loadingCandidate) return;
      busy = true;
      for (const node of dialog.querySelectorAll(".reconstruct-controls button, .reconstruct-controls input, .reconstruct-controls select, .reconstruct-controls textarea")) node.disabled = true;
      status("Saving editable reconstruction locally…");
      try {
        for (const k of ["name", "location", "period", "style", "instructions"]) site[k] = el(k).value.trim();
        site.references = el("sources").value.split("\n").map(s => s.trim()).filter(Boolean);
        // Refinement changes only this candidate's mask, without another paid request.
        const prepared = await work("saveMasks", { source, allowed, protected: protectedMask });
        const current = { ...session.current, allowed: prepared.allowed, protected: prepared.protected };
        const candidates = [];
        for (const candidate of session.candidates) {
          if (candidate.id === current.id) candidates.push(current);
          else if (maskDrafts.has(candidate.id)) candidates.push({ ...candidate, ...await work("saveMasks", { source, ...maskDrafts.get(candidate.id) }) });
          else candidates.push(candidate);
        }
        const effect = { id: prior?.id || crypto.randomUUID(), enabled: true, selected: current.id, opacity: Number(el("opacity").value) / 100,
          feather: Number(el("feather").value) / 1000, view: el("view").value, mode: el("mode").value, site,
          candidates };
        await call("reconstruction.set", { photo, effect }); await onSaved(); notify("Editable reconstruction saved locally. Use Save Photo to export or share."); dialog.close();
      } finally {
        busy = false;
        if (!closed) {
          for (const node of dialog.querySelectorAll(".reconstruct-controls button, .reconstruct-controls input, .reconstruct-controls select, .reconstruct-controls textarea")) node.disabled = false;
          for (const k of ["accept", "discard", "overlay", "prev", "next"]) el(k).disabled = !session.current;
        }
      }
    });
    el("overlay").onclick = attempt(async () => {
      if (!session.current) return; const blob = await work("overlay", { ...session.current, allowedBytes: allowed, protectedBytes: protectedMask, view: el("view").value, feather: Number(el("feather").value) / 1000,
        opacity: el("view").value === "original" ? 0 : Number(el("opacity").value) / 100 * (el("view").value === "ghost" ? 0.4 : 1) }); const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = "lightcraft-reconstruction-overlay.png"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
    el("original-export").onclick = attempt(async () => { await call("app.export", { ids: [photo], path: input.fileName || "LightCraft-original", format: "original" }); status("Original file exported using LightCraft. Your reconstruction remains editable."); });
    el("remove").onclick = attempt(async () => { await call("reconstruction.set", { photo, effect: null }); await onSaved(); notify("Reconstruction removed. Your original and other edits are preserved."); dialog.close(); });
    const cleanup = () => { closed = true; generationEpoch++; session.cancel(); resize.disconnect(); for (const p of pending.values()) p.reject(new Error("Workspace closed")); pending.clear(); worker.terminate(); if (overlayURL) URL.revokeObjectURL(overlayURL); dialog.remove(); };
    dialog.addEventListener("close", cleanup, { once: true }); el("close").onclick = () => dialog.close();
    dialog.showModal(); await showCandidate();
  } catch (error) { closed = true; resize?.disconnect(); worker?.terminate(); dialog?.remove(); notify("Could not open reconstruction: " + String(error.message || error)); }
}
