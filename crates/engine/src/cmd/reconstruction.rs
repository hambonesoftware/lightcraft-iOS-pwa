//! Reconstruction commands share catalog history, local persistence and normal exports.
use super::{CommandSpec, bad, cmd, has_active};
use lightcraft_develop::reconstruction::Reconstruction;
use serde_json::json;

pub fn specs() -> Vec<CommandSpec> {
    vec![
        cmd!(query "reconstruction.input", "Get Reconstruction Source", [], None, "{} → original descriptor for bounded, off-thread, uncropped source decoding", has_active, |s, _| {
            let id = s.active().ok_or_else(|| bad("reconstruction.input", "No photo selected"))?;
            // Render workers own decoded sources; return a descriptor for off-thread decoding.
            let photo = s.catalog.photo(id).ok_or_else(|| bad("reconstruction.input", "Photo no longer exists"))?;
            Ok(json!({"photo": id, "fileName": photo.file_name, "origin": photo.source, "controls": lightcraft_develop::reconstruction::CONTROLS}))
        }),
        cmd!(
            "reconstruction.set",
            "Save Reconstruction",
            [],
            None,
            "{effect: Reconstruction|null, photo: id} — validates all assets, records an undoable edit",
            has_active,
            |s, p| {
                let id = s.active().ok_or_else(|| bad("reconstruction.set", "No photo selected"))?;
                if p.get("photo").and_then(serde_json::Value::as_u64) != Some(id.0) {
                    return Err(bad("reconstruction.set", "The active photograph changed. Reopen Reconstruct."));
                }
                let v = p.get("effect").ok_or_else(|| bad("reconstruction.set", "Missing effect"))?;
                let effect = if v.is_null() {
                    None
                } else {
                    let e: Reconstruction = serde_json::from_value(v.clone()).map_err(|e| bad("reconstruction.set", e.to_string()))?;
                    e.validate().map_err(|e| bad("reconstruction.set", e))?;
                    Some(std::sync::Arc::new(e))
                };
                let mut settings = s.develop_of(id).ok_or_else(|| bad("reconstruction.set", "No settings"))?.as_ref().clone();
                settings.reconstruction = effect;
                s.set_develop(id, settings, "Reconstruct architecture")?;
                Ok(json!({"saved": true}))
            }
        ),
    ]
}
