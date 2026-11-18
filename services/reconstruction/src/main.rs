//! Optional server-side adapter. No files, image logs, third-party URLs or client provider keys.
#![forbid(unsafe_code)]
#![deny(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::unimplemented, clippy::todo, clippy::unreachable)]
use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode},
    routing::{get, post},
};
use axum::{
    middleware::{self, Next},
    response::{IntoResponse, Response as HttpResponse},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tower_http::cors::CorsLayer;

const MAX_IMAGE: usize = 8 << 20;
const MAX_RESPONSE: usize = 20 << 20;
type Failure = (StatusCode, Json<serde_json::Value>);
fn fail(status: StatusCode, message: &str) -> Failure {
    (status, Json(serde_json::json!({"error": message})))
}

struct Config {
    key: String,
    token: String,
    model: String,
    client: reqwest::Client,
    slots: tokio::sync::Semaphore,
    requests: Mutex<Vec<Instant>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    image: String,
    mask: String,
    references: Vec<String>,
    prompt: String,
}
#[derive(Serialize)]
struct Response {
    image: String,
    provider: &'static str,
    model: String,
    request_id: String,
}

fn png(text: &str) -> Result<Vec<u8>, Failure> {
    if text.len() > MAX_IMAGE * 4 / 3 + 4 {
        return Err(fail(StatusCode::PAYLOAD_TOO_LARGE, "PNG exceeds 8 MiB"));
    }
    let bytes = STANDARD.decode(text).map_err(|_| fail(StatusCode::BAD_REQUEST, "Invalid base64 image"))?;
    if bytes.get(..8) != Some(b"\x89PNG\r\n\x1a\n") {
        return Err(fail(StatusCode::BAD_REQUEST, "Invalid PNG signature"));
    }
    let header = |range| bytes.get(range).and_then(|b| <[u8; 4]>::try_from(b).ok()).map(u32::from_be_bytes);
    let (w, h) = match (header(16..20), header(20..24)) {
        (Some(w), Some(h)) => (w, h),
        _ => return Err(fail(StatusCode::BAD_REQUEST, "Truncated PNG header")),
    };
    if w == 0 || h == 0 || w > 1024 || h > 1024 {
        return Err(fail(StatusCode::BAD_REQUEST, "PNG must be at most 1024 per side"));
    }
    let mut decoder = image::ImageReader::with_format(std::io::Cursor::new(&bytes), image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(16 << 20);
    decoder.limits(limits);
    decoder.decode().map_err(|_| fail(StatusCode::BAD_REQUEST, "Malformed PNG or PNG decoding memory limit exceeded"))?;
    Ok(bytes)
}

async fn reconstruct(State(c): State<Arc<Config>>, headers: HeaderMap, Json(r): Json<Request>) -> Result<Json<Response>, Failure> {
    let auth = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !constant_eq(auth.as_bytes(), format!("Bearer {}", c.token).as_bytes()) {
        return Err(fail(StatusCode::UNAUTHORIZED, "A valid service access token is required"));
    }
    if r.prompt.is_empty() || r.prompt.len() > 16000 || r.references.len() > 2 {
        return Err(fail(StatusCode::BAD_REQUEST, "Prompt or reference limit exceeded"));
    }
    let _slot = c.slots.try_acquire().map_err(|_| fail(StatusCode::TOO_MANY_REQUESTS, "Service busy; retry after current generation"))?;
    {
        let mut times = c.requests.lock().map_err(|_| fail(StatusCode::SERVICE_UNAVAILABLE, "Rate limiter unavailable"))?;
        times.retain(|t| t.elapsed() < Duration::from_secs(3600));
        if times.len() >= 20 {
            return Err(fail(StatusCode::TOO_MANY_REQUESTS, "Service hourly limit reached (20 requests)"));
        }
        times.push(Instant::now());
    }
    let image = png(&r.image)?;
    let mask = png(&r.mask)?;
    let dimensions = |b: &[u8]| image::ImageReader::with_format(std::io::Cursor::new(b), image::ImageFormat::Png).into_dimensions().ok();
    if dimensions(&image) != Some((1024, 1024)) || dimensions(&mask) != Some((1024, 1024)) {
        return Err(fail(StatusCode::BAD_REQUEST, "Image and mask must use the 1024 square provider canvas"));
    }
    let part = |b: Vec<u8>, name: &str| {
        reqwest::multipart::Part::bytes(b)
            .file_name(name.to_string())
            .mime_str("image/png")
            .map_err(|_| fail(StatusCode::INTERNAL_SERVER_ERROR, "Could not construct PNG request"))
    };
    let mut form = reqwest::multipart::Form::new()
        .text("model", c.model.clone())
        .text("prompt", r.prompt)
        .text("size", "1024x1024")
        .text("quality", "medium")
        .text("output_format", "png")
        .text("n", "1")
        .part("image[]", part(image, "source.png")?)
        .part("mask", part(mask, "mask.png")?);
    for (i, reference) in r.references.iter().enumerate() {
        form = form.part("image[]", part(png(reference)?, &format!("reference-{i}.png"))?);
    }
    let mut upstream = c
        .client
        .post("https://api.openai.com/v1/images/edits")
        .bearer_auth(&c.key)
        .multipart(form)
        .send()
        .await
        .map_err(|_| fail(StatusCode::BAD_GATEWAY, "Image provider unavailable or timed out; retry"))?;
    let request_id = upstream.headers().get("x-request-id").and_then(|v| v.to_str().ok()).unwrap_or("").to_owned();
    if !upstream.status().is_success() {
        let status = if upstream.status().as_u16() == 429 { StatusCode::TOO_MANY_REQUESTS } else { StatusCode::BAD_GATEWAY };
        return Err(fail(status, "Provider refused generation. Operator: check credentials, model access, quota and content policy."));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = upstream.chunk().await.map_err(|_| fail(StatusCode::BAD_GATEWAY, "Interrupted provider response"))? {
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE {
            return Err(fail(StatusCode::BAD_GATEWAY, "Provider response exceeds limit"));
        }
        bytes.extend_from_slice(&chunk);
    }
    let v: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| fail(StatusCode::BAD_GATEWAY, "Malformed provider JSON"))?;
    let text = v.pointer("/data/0/b64_json").and_then(|v| v.as_str()).ok_or_else(|| fail(StatusCode::BAD_GATEWAY, "Provider returned no image"))?;
    let generated = png(text).map_err(|_| fail(StatusCode::BAD_GATEWAY, "Provider returned a malformed or oversized PNG"))?;
    if dimensions(&generated) != Some((1024, 1024)) {
        return Err(fail(StatusCode::BAD_GATEWAY, "Provider changed image dimensions"));
    }
    Ok(Json(Response { image: text.into(), provider: "OpenAI", model: c.model.clone(), request_id }))
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    let mut d = a.len() ^ b.len();
    for i in 0..a.len().max(b.len()) {
        d |= usize::from(a.get(i).copied().unwrap_or(0) ^ b.get(i).copied().unwrap_or(0));
    }
    d == 0
}

async fn authorize(State(c): State<Arc<Config>>, request: axum::extract::Request, next: Next) -> HttpResponse {
    let auth = request.headers().get("authorization").and_then(|v| v.to_str().ok()).unwrap_or("");
    if !constant_eq(auth.as_bytes(), format!("Bearer {}", c.token).as_bytes()) {
        return fail(StatusCode::UNAUTHORIZED, "A valid service access token is required").into_response();
    }
    next.run(request).await
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let key = std::env::var("OPENAI_API_KEY")?;
    let token = std::env::var("RECONSTRUCTION_TOKEN")?;
    if token.len() < 32 || key.is_empty() {
        return Err("Set a private access token of at least 32 characters and a provider key".into());
    }
    let origin: HeaderValue = std::env::var("RECONSTRUCTION_ORIGIN")?.parse()?;
    let tls = rustls::ClientConfig::builder_with_provider(Arc::new(rustls_rustcrypto::provider()))
        .with_safe_default_protocol_versions()?
        .with_root_certificates(rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() })
        .with_no_client_auth();
    let config = Arc::new(Config {
        key,
        token,
        model: std::env::var("OPENAI_IMAGE_MODEL").unwrap_or("gpt-image-1.5".into()),
        client: reqwest::Client::builder()
            .use_preconfigured_tls(tls)
            .timeout(Duration::from_secs(180))
            .redirect(reqwest::redirect::Policy::none())
            .build()?,
        slots: tokio::sync::Semaphore::new(2),
        requests: Mutex::new(vec![]),
    });
    let app = Router::new()
        .route("/health", get(|| async { "ready" }))
        .route("/v1/reconstruct", post(reconstruct).layer(middleware::from_fn_with_state(config.clone(), authorize)))
        .layer(DefaultBodyLimit::max(24 << 20))
        .layer(
            CorsLayer::new()
                .allow_origin(origin)
                .allow_methods([Method::POST, Method::GET])
                .allow_headers([axum::http::header::AUTHORIZATION, axum::http::header::CONTENT_TYPE]),
        )
        .with_state(config);
    let address = std::env::var("RECONSTRUCTION_BIND").unwrap_or("127.0.0.1:8787".into());
    let listener = tokio::net::TcpListener::bind(&address).await?;
    eprintln!("Reconstruction service listening on {address}; images are processed in memory");
    axum::serve(listener, app)
        .with_graceful_shutdown(async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_auth_and_malformed_payloads() {
        assert!(constant_eq(b"secret", b"secret"));
        assert!(!constant_eq(b"secret", b"secre"));
        assert!(!constant_eq(b"secret", b"secrex"));
        assert!(png("invalid").is_err());
        assert!(png(&"a".repeat(MAX_IMAGE * 2)).is_err());
        let mut output = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgba8(1, 1).write_to(&mut output, image::ImageFormat::Png).unwrap();
        assert!(png(&STANDARD.encode(output.into_inner())).is_ok());
    }
}
