use crate::{Session, library::LibraryStores};
use lightcraft_catalog::MemStore;
use lightcraft_develop::reconstruction::{Candidate, Raster, Reconstruction, Site};
use serde_json::json;

fn fixture() -> Reconstruction {
    let mask = Raster::pack(2, 2, 1, &[255, 0, 255, 0]).unwrap();
    Reconstruction {
        id: "effect".into(),
        enabled: true,
        selected: "fixture".into(),
        opacity: 1.0,
        feather: 0.0,
        view: "realistic".into(),
        mode: "structural".into(),
        site: Site::default(),
        candidates: vec![std::sync::Arc::new(Candidate {
            id: "fixture".into(),
            overlay: Raster::pack(2, 2, 3, &[255; 12]).unwrap(),
            allowed: mask.clone(),
            protected: Raster::pack(2, 2, 1, &[0; 4]).unwrap(),
            alpha: mask,
            provider: "synthetic test fixture".into(),
            model: "fixture".into(),
            request_id: String::new(),
            created: String::new(),
            prompt: String::new(),
            provenance: vec![],
        })],
    }
}
fn open(store: MemStore, seed: bool) -> Session {
    let mut s = Session::new();
    s.open_library_in(
        LibraryStores { dir: "reconstruction-test".into(), catalog: Box::new(store), files: Box::new(MemStore::new()), on_disk: false },
        seed,
    )
    .unwrap();
    s
}
#[test]
fn reconstruction_is_undoable_and_reopens_from_real_library_journal() {
    let store = MemStore::new();
    let mut s = open(store.clone(), true);
    let id = s.active().unwrap();
    let effect = fixture();
    s.execute("reconstruction.set", &json!({"photo": id.0, "effect": effect})).unwrap();
    assert_eq!(s.develop_of(id).unwrap().reconstruction.as_deref(), Some(&effect));
    s.execute("edit.undo", &json!({})).unwrap();
    assert!(s.develop_of(id).unwrap().reconstruction.is_none());
    s.execute("edit.redo", &json!({})).unwrap();
    s.close_library().unwrap();
    let s = open(store, false);
    assert_eq!(s.develop_of(id).unwrap().reconstruction.as_deref(), Some(&effect));
    let snapshot = s.catalog.to_snapshot();
    let restored = lightcraft_catalog::Catalog::from_snapshot(&snapshot).unwrap();
    assert_eq!(restored.photo(id).unwrap().develop.reconstruction.as_deref(), Some(&effect));
}
#[test]
fn invalid_candidate_and_changed_photo_are_rejected_without_losing_saved_effect() {
    let mut s = Session::with_demo();
    let id = s.active().unwrap();
    let e = fixture();
    s.execute("reconstruction.set", &json!({"photo": id.0, "effect": e})).unwrap();
    let mut bad = e.clone();
    std::sync::Arc::make_mut(&mut bad.candidates[0]).overlay.data = "not base64".into();
    assert!(s.execute("reconstruction.set", &json!({"photo": id.0, "effect": bad})).is_err());
    assert!(s.execute("reconstruction.set", &json!({"photo": u64::MAX, "effect": null})).is_err());
    assert_eq!(s.develop_of(id).unwrap().reconstruction.as_deref(), Some(&e));
}
#[test]
fn reconstruction_flattens_through_existing_png_export_and_original_export_stays_available() {
    let mut s = Session::with_demo();
    let id = s.active().unwrap();
    let options = crate::export::ExportOptions::from_json(&json!({"width": 64, "height": 64, "format": "png"}));
    let original = crate::export::export_photo(&mut s, id, &options, 1).unwrap();
    s.execute("reconstruction.set", &json!({"photo": id.0, "effect": fixture()})).unwrap();
    let reconstructed = crate::export::export_photo(&mut s, id, &options, 1).unwrap();
    assert_ne!(original.bytes, reconstructed.bytes);
    s.execute("reconstruction.set", &json!({"photo": id.0, "effect": null})).unwrap();
    assert_eq!(crate::export::export_photo(&mut s, id, &options, 1).unwrap().bytes, original.bytes);
}

#[test]
fn reconstruction_controls_use_the_existing_develop_registry_and_effects_reset() {
    let mut s = Session::with_demo();
    let id = s.active().unwrap();
    s.execute("reconstruction.set", &json!({"photo": id.0, "effect": fixture()})).unwrap();
    let controls = s.execute("develop.controls", &json!({"section":"effects"})).unwrap();
    assert!(controls.as_array().unwrap().iter().any(|c| c["id"] == "reconstruction.opacity"));
    s.execute("develop.set", &json!({"control":"reconstruction.opacity", "value":50})).unwrap();
    assert_eq!(s.develop_of(id).unwrap().reconstruction.as_ref().unwrap().opacity, 0.5);
    s.execute("develop.resetSection", &json!({"section":"effects"})).unwrap();
    assert!(s.develop_of(id).unwrap().reconstruction.is_none());
    s.execute("edit.undo", &json!({})).unwrap();
    assert_eq!(s.develop_of(id).unwrap().reconstruction.as_ref().unwrap().opacity, 0.5);
}
