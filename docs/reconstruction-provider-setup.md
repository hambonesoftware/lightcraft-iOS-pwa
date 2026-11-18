# Optional reconstruction service

Normal LightCraft editing works without a service. The browser never contains an
OpenAI API key. `services/reconstruction` is a separate Rust executable, not a
GitHub Pages function. It makes real requests to OpenAI's documented
[`POST /v1/images/edits`](https://developers.openai.com/api/reference/resources/images/methods/edit).
No fixture or healing filter is used by that adapter.

## Run

Install Rust, then build independently:

```powershell
cargo build --release --manifest-path services/reconstruction/Cargo.toml --locked
# Supply these through your hosting secret manager or your shell environment:
# OPENAI_API_KEY       your provider credential, never a browser setting
# RECONSTRUCTION_TOKEN a random private service token, at least 32 characters
# RECONSTRUCTION_ORIGIN https://hambonesoftware.github.io (origin, no path)
# Optional OPENAI_IMAGE_MODEL (default gpt-image-1.5)
# Optional RECONSTRUCTION_BIND (default 127.0.0.1:8787)
cargo run --release --manifest-path services/reconstruction/Cargo.toml --locked
```

Do not commit `.env` files, tokens or credentials. The service refuses an empty
provider key, a short service token, or a missing allowed origin. It uses the same
pure-Rust RustCrypto TLS provider as LightCraft's model downloader.

For a hosted deployment, put the executable behind an HTTPS reverse proxy, keep
the default loopback bind, set proxy body limit to 24 MiB, timeout to at least
200 seconds, disable request/response body logging, and disable disk buffering of
image bodies. Terminate TLS and configure host access controls there. Issue a
different private service token per private deployment; this small service is not
a multi-tenant identity/billing system. Use a secret manager and process supervisor.
Never expose the provider credential through a static Pages environment variable.

Open Effects → Reconstruct → Reconstruction service. Enter the HTTPS endpoint
ending in `/v1/reconstruct` and the **service** token. Both remain in the workspace's
memory for that session. Check the disclosure checkbox before every generation.
For localhost development use an HTTP localhost endpoint and set the allowed
origin to the development web origin. A phone's localhost is the phone, not your
desktop: use a reachable HTTPS host for iPhone/iPad. Browser mixed-content and
private-network restrictions still apply.

## Contract and limits

`POST /v1/reconstruct`, bearer service token, JSON:

```json
{"image":"base64 PNG", "mask":"base64 PNG", "references":[], "prompt":"architectural instructions"}
```

Input photo and mask use a 1024×1024 provider canvas. The browser places its
uncropped source preview (at most 768 long edge) at the top-left and protects all
padding; it crops the returned overlay back to that source rectangle. Transparent
mask pixels request editing, opaque pixels protect. LightCraft independently
enforces both allowed and protected masks after generation.

The server accepts at most two reference PNGs, 8 MiB per image, 24 MiB JSON body,
16,000 prompt bytes, two concurrent generations and 20 attempts per hour across
the service process. Limits reset on process restart; use reverse-proxy quotas or
a persistent gateway for public/multi-instance hosting. Upstream timeout is 180
seconds; provider response is bounded to 20 MiB and must contain a valid
1024×1024 PNG. The UI retains at most four alternatives per effect. Generation
resolution is bounded; full-resolution originals are retained for rendering/export.
Browser reference files are limited before decoding to 16 megapixels, 8192 pixels
per side and 8 MiB compressed, then reduced to 768 pixels for transmission.
The dedicated source decoder reads the existing persistent browser library in a
worker. Imported photos in the explicit development-only `?store=memory` mode
cannot use reconstruction; normal persistent libraries and generated demo sources
are supported. Source decoding never relies on a screenshot of the edited loupe.

Response contains `image` (PNG base64), `provider`, `model`, `request_id`. The
browser validates dimensions and stores a losslessly compressed RGB overlay plus
separate masks and provenance. Alternative providers implement this contract, or
the frontend `generate(input, signal)` interface, without changing the editor.
Reference image files are used for that generation only; citations and reference
file names are saved with the candidate. Reselect the files when regenerating
after reopening a workspace. They are not silently copied into another store.

## Errors, privacy and cancellation

401: invalid service token. 413: body/image limit. 429: busy, hourly quota, or
provider rate limit. 502: provider refusal, timeout or malformed output. Detailed
provider bodies are not returned or logged, to avoid exposing credentials or
photo metadata. Check provider account access, billing, selected model availability
and policy when 502 is returned. Retry is another explicit Generate action.

The service processes images in memory and writes no photos, references or
responses. The cloud provider receives them and its own retention and billing
policies apply; consult your provider account settings before deployment. The UI
requires explicit consent. Cancel aborts browser fetch and discards late output;
it cannot promise upstream cancellation or a billing refund. Accepted local
candidates are unchanged by failure or cancellation. Visibility/view changes are
local and never generate another network request.

Masks and overlays are embedded in the normal catalog recipe so existing backups
include them atomically and restore them with the photograph. This initial
storage format can increase history/backup size. Reference citations and file
names are recorded as user supplied, not independently verified; the service does
not browse historical sources or establish historical accuracy.

## Library format

This feature writes catalog format 10. Existing libraries and backups are read
and upgraded through the existing atomic journal path. Pre-reconstruction builds
refuse an upgraded catalog so they cannot silently drop the overlay assets.
Keep a pre-upgrade backup if you need to reopen a library in an older build.

## Validation

```powershell
cargo test --manifest-path services/reconstruction/Cargo.toml --locked
node --test tests/reconstruction.test.mjs
node tests/reconstruction.browser.mjs
```

The browser suite uses explicit synthetic fixture provider results for transport
and persistence testing. It is not evidence of live AI reconstruction quality.
Live validation requires operator credentials and reusable archaeological source
photographs; record provider/model/request IDs, licensing and historical references
alongside results. Do not label the release validated until this has been done.
