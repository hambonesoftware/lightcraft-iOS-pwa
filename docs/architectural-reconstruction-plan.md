# Architectural reconstruction

## Inspection and integration decisions

This extends hambonesoftware/lightcraft-iOS-pwa on
`feature/architectural-reconstruction`; it does not create another editor.
The local-only upstream `plan/` directory is absent in a fresh clone.

* `develop::DevelopSettings` is the recipe serialized by the catalog journal,
  history, versions, worker wire format, IndexedDB/OPFS and library ZIP backups.
* `pipeline::render_impl` is the shared CPU preview/export implementation.
  Composite in the EXIF-oriented source frame **before** user geometry, lens
  corrections and all adjustments. Disable the GPU path for these recipes until
  it implements the same operation. The source Arc is never mutated.
* `engine::cmd` owns commands; use the existing develop.merge/history and undo
  infrastructure. Add reconstruction-specific input and validation commands.
* `mobile-lab.mjs` is the existing responsive PWA shell; add Effects → Reconstruct
  there. Its normal photo surface remains the egui/WASM loupe. A dedicated source
  selection surface is necessary to paint beyond the ruin silhouette and to avoid
  ambiguity from cropped/rotated preview coordinates.
  Browser render workers own decoded sources, so `reconstruction.input` returns an
  original descriptor. A transient WASM source worker reads that original from the
  existing OPFS/IndexedDB backend and decodes a 768-pixel preview off the UI thread.
  It terminates after transfer; a separate small worker owns mask math and
  compression. PNG codecs use worker OffscreenCanvas when available, with a
  bounded asynchronous DOM canvas codec broker for WebKit ports without it.
  Final compositing always remains in the Rust rendering pipeline.
* `files.rs`, `store.rs`, `backup.rs` already serialize complete recipes. Initially
  embed bounded, losslessly compressed overlay assets in the recipe, addressed by
  candidate IDs. This guarantees atomic save/restore without a second database or
  missing asset races. It increases catalog/history size; moving assets to a
  content-addressed store is a later migration, not a reason to omit backups.
* Save/Share uses the existing Rust export implementation and staged iOS sharing.
  Reconstruction-only PNG export is a separate source-frame operation.
* `xtask/src/web.rs` enumerates shipped static modules; service-worker shell cache
  must also include new modules. Existing Pages workflows need no secret or job.

## Upstream review

Inspected LightCraft's existing rendering, masks, retouching and command systems
and PhotoCraft at c337d6e4e831584e7f9ad11481c683a9b45ea134. PhotoCraft's
`algo::content_aware` uses PatchMatch-style image completion; its crop task bar
explicitly awaits a generative AI layer. Those algorithms cannot reconstruct
historical architecture. Reuse LightCraft's recipe, geometry and exports rather
than copying a second layer editor. Preserve both projects' MIT/Apache attribution.

Also compared upstream LightCraft at 27b755a93c8091a6f0c71151184a88f0b90144ce.
Its inpainting crate still supplies PatchMatch/membrane completion, not semantic
architectural generation. New upstream source-host and mask-space/tone pipeline
changes span thousands of lines; importing those is a separate upgrade and would
replace fork-specific mobile files. This feature deliberately targets the fork's
current pipeline and coordinate contract, with tests, rather than merging that
unrelated upgrade into the stable mobile editor.

## Catalog compatibility

Catalog format advances from 9 to 10 for the optional reconstruction recipe and
its packed assets. The existing journal upgrade path reads older libraries,
replays their edits and atomically snapshots the current format. Older builds
refuse the newer catalog instead of opening and silently dropping these fields.
Existing backup ZIPs remain readable by this build. Keep an older backup when
using an older LightCraft build; upgraded catalogs require the newer build.

## Data and invariant

An optional Reconstruction holds enabled/id, selected candidate, opacity, edge
feather, view, site/mode/instructions/references, and at most four candidates.
Each candidate contains independent RGB overlay, allowed, protected and alpha
rasters, dimensions, provider/model/request metadata and provenance. Assets are
zlib + base64, limited to 1024 per side and bounded decoded lengths. Coordinates
cover the whole uncropped EXIF-oriented source. Provider dimensions must match.

Effective alpha is allowed × (1 − protected) × generated alpha × opacity.
Protection is a hard veto. Feathering erodes inward, never expands support.
At alpha zero do not execute pixel arithmetic: preserve each source float bit.
Nearest mask sampling preserves hard exclusion at preview/export resolutions.
All geometry then processes the same combined source. Zero visibility bypasses
the operation entirely. Test preservation before tone processing/JPEG encoding.

## Provider feasibility (primary documentation reviewed)

* [OpenAI edits](https://developers.openai.com/api/reference/resources/images/methods/edit):
  multipart image, alpha mask and optional reference images, prompt-following;
  secrets must remain on a separately deployed service. First adapter.
* [FLUX Fill](https://docs.bfl.ml/flux_tools/flux_1_fill): specialist inpainting,
  asynchronous API; viable additional adapter. Fill-dev weights carry a separate
  non-commercial license; don't bundle them.
* [Diffusers inpainting](https://huggingface.co/docs/diffusers/using-diffusers/inpaint):
  self-hostable, requires model/license/GPU management.
* [ControlNet](https://arxiv.org/abs/2302.05543): depth, edges and line-art can
  constrain geometry; requires carefully chosen conditioning and inpaint workflow.
* [ComfyUI routes](https://github.com/Comfy-Org/docs/blob/main/development/comfyui-server/comms_routes.mdx):
  upload, prompt, history and interrupt enable a future local adapter. Do not expose
  unauthenticated ComfyUI on the public internet.
* Browser SAM/depth models are optional selection aids, not reconstruction engines;
  defer model downloads and iOS memory cost. Existing segmentation is not a
  historical identification service.

## Mobile and privacy

Bound generation input to 768 long edge; preserve full originals. Paint allow or
protect with pointer capture/pressure; use a pan/zoom mode for navigation.
Keep an accepted candidate unchanged during generation. Cancel discards late
responses; it cannot guarantee that an upstream provider stops billing.
Require explicit disclosure/consent for each transmission to the configured
endpoint, including references. Never persist credentials in the catalog or bundle.
No external request is needed for normal editor operations or visibility changes.

## Validation and release gate

Unit tests cover preservation/protection/alpha/limits/recipe round-trip and geometry.
Browser tests must cover selection, errors/cancel, candidate accept/reopen and mobile
layout. Live provider testing requires configured credentials; fixtures must be
clearly labeled and cannot substantiate AI quality. Historical photo evaluation
must record reusable image licenses and references. Physical iOS testing must be
reported as unverified when no device is available; emulation does not establish
WebKit memory behavior, Pencil performance or Photos handoff. Live inference,
archaeological quality checks, the WASM build and existing CI gates must pass
before claiming the acceptance criteria are met.
