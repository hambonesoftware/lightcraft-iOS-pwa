# Reconstruction validation record

Tests that use a synthetic provider are labeled fixtures. They validate the
software contract, never historical plausibility or model quality.

## Results from this implementation session (2026-11-17 to 2026-11-18)

| Check | Observed result |
|---|---|
| JavaScript unit/regression suite | 42 passed |
| Reconstruction Rust tests | 12 passed: develop assets/compatibility (2), compositing/geometry/cache (4), engine persistence/history/export (4), actual library ZIP restore (1), v9 catalog migration (1) |
| Dedicated production image-worker browser tests | Passed in Chromium and WebKit: mask coverage, provider alpha, decompression bounds, padding, reference size limits and no reference upscaling |
| Existing Mobile Studio browser suite | Passed, including the existing bounded Save/Share workflow |
| Reconstruction browser flow, OPFS | Passed: real WASM import, source decoder, brushes, pinch/zoom, failure/retry, cancellation, two candidates, independent masks, accept, undo/redo and reopen |
| Reconstruction browser flow, IndexedDB | Passed independently with `?store=idb` |
| WebKit 26 full reconstruction flow | Passed: real WASM source, brushes, failure/retry, cancellation, independent candidates, save locking, reopen and lossless export; real local HTTP fixture server, no AI inference |
| Licensed archaeological photo selection | Two Temple of Saturn JPEGs imported: 7 MP portrait to 576 x 768 and 18.8 MP landscape to 768 x 512; allowed/protected brush coverage verified; zero generation requests |
| Real WASM lossless PNG export | Accepted reconstruction changes pixels inside its mask; zero forbidden/protected pixel differences from the neutral baseline export in Chromium OPFS/IndexedDB runs and the WebKit OPFS run |
| WASM development bundle | Built successfully (55.4 MB uncompressed debug WASM; this is not the optimized production artifact) |
| Separate service | Unit tests, Clippy with warnings denied, binary build and real HTTP auth/CORS/validation integration passed; inert credentials used, no inference request sent |
| Workspace CI | `cargo xtask ci` passed all 8 stages: fmt, Clippy, HEIF, native tests, parity, layers, assets and WASM; 175 optional-environment checks skipped (137 corpus, 28 fonts, 8 models, 1 GPU loss, 1 system ICC) |

Actual running-app screenshots (procedural fixtures, not AI archaeology examples)
are generated under `target/mobile-lab-screenshots/reconstruction/` for iPhone
portrait, small iPhone, compact/standard iPhone landscape, iPad portrait/landscape
and desktop. WebKit captures are in its `webkit/` subdirectory. These are deliberately not committed as media assets.

The additional `licensed-photo-selection.png` screenshot shows an actual Temple
of Saturn photograph with selection/protection masks only, **no generated
reconstruction**. Photo: Wknight94, [source](https://commons.wikimedia.org/wiki/File:Temple_of_Saturn_(Rome).jpg),
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
Screenshot modifications: app display scaling and visible selection masks; the
photo portion remains under CC BY-SA 3.0. Original SHA-256:
`88fa677cff1e9de89fa9db28ec69fd75d8bd7bca2337329ad32b3081c6b1bb97`.
The unmodified JPEG and attribution manifest are in ignored
`corpus/reconstruction/temple-of-saturn.*`.

The landscape input and `temple-wide-selection.png` screenshot use Nicholas
Hartmann's [Roman Forum Temple of Saturn](https://commons.wikimedia.org/wiki/File:Roman_Forum_Temple_of_Saturn.jpg),
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The image portion
of that screenshot remains CC BY-SA 4.0; modifications are display scaling and
visible selection/protection masks, with no generated reconstruction.
Original SHA-256: `57ff75dedd1015c0da2860f98133a7c9dcc1676a5283cf4f60856711621584f0`.
It is a larger source-decoding check; the tightly framed columns still are not a
complete-footprint whole-temple evaluation. For the final reveal choose a source
with enough framing for all intended additions, and paint the entire intended
volume rather than the test brush strokes shown here.

## Temple of Saturn whole-structure evaluation

The intended result is missing architecture completed within the photograph, not
colored selection strokes. Use a wide source that contains the intended temple
volume; the current portrait/column crops cannot establish a whole-temple result.
Paint a broad allowed region for the missing roof, pediment, walls and stairs
where supported by the chosen reference, and protect surviving stonework.
Choose Realistic and hide mask editing to judge the generated proposal; changing
visibility must reveal the original without another request.

Choose a historical phase before inference. [Digital Augustan Rome](https://www.digitalaugustanrome.org/records/saturnus-aedes/)
distinguishes the Plancus podium from the later restored superstructure and notes
uncertainty over the stairs. The [Stanford Forma Urbis project](https://formaurbis.stanford.edu/fragment_19.html)
records scholarly disagreement over the fragment used for some reconstructions.
These are contextual reference links, not bundled image assets or a verified 3D
model. Record them as user-supplied sources; label proposed missing details as
interpretation. No completed Temple of Saturn candidate has been generated or
historically evaluated in this session.

## Existing validation blockers corrected

The current toolchain flagged a redundant renderer boolean; it is now expressed
as the equivalent predicate. The compact CLI export-dialog screenshot check now
measures the unobscured backdrop rather than the brighter dialog surface.
The existing noisy 16-bit TIFF test reproduced ZIP expansion with the encoder's
Fast setting; using its documented Balanced setting passes all five existing
noise cases (the failing 0.01 case changed from +2.9% to -20.6% versus raw TIFF).
Balanced trades some encoding time for compression. The GPU exhaustion stress
check now distinguishes recoverable allocation failure from genuine driver
device loss, verifying that a lost device stays retired and CPU rendering works.
The dialog-role accessibility harness uses the existing missing-font fallback
when optional craft-fonts are absent, retaining its role assertions. A stale
attribution row for already-removed brand assets was removed; all present assets
remain attributed. These changes are recorded separately from reconstruction
and retain the regression assertions.

## Implementation limits to carry into release review

* No live provider credential or inference endpoint was configured in this
  session. The adapter makes real documented API requests when configured, but
  live inference and the six archaeological-photo quality cases remain unverified.
* No physical iOS/iPadOS or Apple Pencil device was available. Chromium touch
  emulation cannot establish Safari memory behavior or actual Photos handoff.
* Reconstruction rendering uses the CPU pipeline. Normal photos retain their
  existing GPU behavior. Generation input is limited to a 768-pixel source proxy;
  the full-resolution original is preserved. Transparent overlays export in that
  uncropped source frame, while flattened exports use normal LightCraft geometry.
* Packed overlay assets are embedded in catalog recipes for atomic persistence
  and compatibility with existing backups. In-memory recipes share assets using
  `Arc`; serialized history/backups can still grow substantially with edits.
  Content-addressed external asset storage remains a future migration.
* Reference image files must be reselected for later generations; source names
  and citations are recorded. Automatic historical research, browser inference,
  segmentation assistance and direct ComfyUI/ControlNet adapters are future work.

The image worker uses OffscreenCanvas when supported. WebKit ports without it
use a bounded asynchronous DOM canvas codec broker for PNG encoding/decoding and
reference resizing. Mask math and compression remain in the worker; final photo
compositing remains in Rust. Codec canvases are limited to 1024 pixels per side,
released after use, and small references are never upscaled. Worker requests are
serialized to bound simultaneous image buffers.

The final CI report is available locally at `target/ci/report.json` and
`target/ci/summary.md`. Its native test stage took 38 minutes on this 4-CPU
Windows machine. Optional-environment skips are not evidence that those checks
passed. Workspace doctests were also run separately and passed.

## Automated checks

* `node --test tests/*.test.mjs`: existing mobile, offline shell, backup handoff,
  Save/Share plus provider-neutral candidate failure/cancellation/limits tests.
* `cargo test -p lightcraft-develop reconstruction`: bounded lossless raster
  storage, old recipe compatibility.
* `cargo test -p lightcraft-pipeline reconstruction`: original float bit
  preservation, protected pixels, opacity/alpha, source immutability, geometry
  and flattened rendering.
* `cargo test -p lightcraft-engine reconstruction`: validated commands, undo/redo,
  save/reopen from the actual library journal, malformed asset rejection and PNG export.
* `cargo test -p lightcraft-web reconstruction`: ZIP backup/restore of the actual
  catalog including separate reconstruction assets.
* `cargo test --manifest-path services/reconstruction/Cargo.toml --locked`:
  endpoint input/authentication validation.
* `cargo build --manifest-path services/reconstruction/Cargo.toml --locked`, then
  `node tests/reconstruction-service.integration.mjs`: real service startup,
  auth, CORS and malformed request checks using inert fixture credentials.
* `cargo xtask web --dev`; serve `target/web-site` on port 8765, then
  `node tests/reconstruction.browser.mjs`: real WASM import, source-frame brush,
  protection, undo/redo, consent, fixture failure/retry, candidate acceptance,
  recipe persistence and responsive screenshots.
  Set `LIGHTCRAFT_TEST_BROWSER=webkit` to exercise the candidate/save/export
  flow in Playwright WebKit (install its browser first). CDP multi-touch pinch
  assertions run only under Chromium; this is not a physical iOS/Pencil test.
  Repeat with `LIGHTCRAFT_TEST_URL=http://127.0.0.1:8765/?store=idb` to exercise
  the IndexedDB fallback independently of OPFS.
* `node tests/reconstruction-photo.browser.mjs`: optional real-photo import and
  brush selection check using the licensed JPEG above, with no provider call.
  For another locally licensed input set `LIGHTCRAFT_ARCHAEOLOGY_PHOTO` and
  `LIGHTCRAFT_ARCHAEOLOGY_SITE`; keep the source/license manifest beside it.
  Set `LIGHTCRAFT_ARCHAEOLOGY_SCREENSHOT` to a distinct PNG filename when using
  another photo so its screenshot cannot inherit the first photo's attribution.
* `node tests/mobile-lab.browser.mjs`: existing mobile Save/Share and rendering
  regression suite against the same build.
* `python -m http.server 8766 --directory apps/lightcraft-web`, then
  `node tests/reconstruction-worker.browser.mjs`: production worker mask
  protection, provider alpha, empty-selection guard and bounded decompression.
* `cargo xtask ci`: repository quality gate, including WASM checks. Record its
  actual result; passing the smaller suites is not a substitute.

## Archaeological image evaluation gate

Before release, exercise all six cases below with real inference, preserving the
input photo's license and recording model/request IDs and source citations.
Use procedural inputs only for deterministic tests. Never substitute them for
this evaluation. Keep downloaded media in gitignored `corpus/` and screenshots in
`target/mobile-lab-screenshots/reconstruction/`.

| Case | What to inspect |
|---|---|
| Partially collapsed Roman temple | columns/pediment align; sky selection can extend above ruin |
| Medieval castle | tower extension follows surviving masonry and camera perspective |
| Ruined stone church | protected arches/windows remain unchanged |
| Broken arch | spring points and curve continuation meet surviving stones |
| Missing roof | eaves/ridge/lighting follow documented or clearly speculative basis |
| Partially surviving wall | material scale and wall plane continue without moving foreground |

Useful source pages identified for evaluation, **not yet a completed evaluation**:

* [Temple of Saturn (Rome), Wknight94](https://commons.wikimedia.org/wiki/File:Temple_of_Saturn_(Rome).jpg)
  — source page offers CC BY-SA 3.0. Credit the author, source and modifications;
  distribute derived images under the required compatible license.
* [Castle ruins with a church in the background, Percy Benzie Abery](https://commons.wikimedia.org/wiki/File:Castle_ruins_with_a_church_in_the_background_(1294014).jpg)
  — National Library of Wales collection, file-specific CC0 1.0 dedication;
  the site identification is tentative and must not be presented as verified.
* [Ruined wall at Castelnaud, Jebulon](https://commons.wikimedia.org/wiki/File:Mur_ruin%C3%A9_ciel.jpg)
  — file-specific CC0 1.0 dedication; suitable for the partially surviving wall case.
* [Ruined Church, Rajesh Misra](https://www.publicdomainpictures.net/en/view-image.php?image=297690&picture=ruined-church)
  — source identifies a public-domain release; confirm the downloaded asset.

For every sample record: original URL/hash, author, file-specific license, any
reference documents and their evidence status, chosen site/period/mode, masks,
provider/model/request ID, expected architectural continuation, observed outcome,
and decoded-pixel preservation result. Do not claim museum or archaeological
verification of AI output. Store actual reference documents separately from model
interpretation; the first release does not automatically research or verify sites.

## Device and service limitations

Physical iPhone/iPad Safari and Apple Pencil tests require access to those devices.
Chromium phone/tablet emulation checks layout and pointer behavior, not WebKit
memory pressure, OS Photos integration or real Pencil performance. Live generation
requires a separately configured service and credentials; these are intentionally
not committed or bundled. Live inference and archaeological quality validation
remain required before claiming the acceptance criteria are met; physical-device
coverage remains explicitly unverified.
