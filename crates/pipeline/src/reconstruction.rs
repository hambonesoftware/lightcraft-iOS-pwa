//! Deterministic compositing before geometry and unrelated develop operations.
use lightcraft_develop::reconstruction::Reconstruction;
use lightcraft_raster::Rgb32f;

/// Returns a new source only when a valid, visible effect exists. The input stays immutable.
pub fn composite(src: &Rgb32f, effect: &Reconstruction) -> Option<Rgb32f> {
    let c = effect.active()?;
    if effect.validate().is_err() || src.width == 0 || src.height == 0 {
        return None;
    }
    let rgb = c.overlay.unpack(3).ok()?;
    let allowed = c.allowed.unpack(1).ok()?;
    let protected = c.protected.unpack(1).ok()?;
    let alpha = c.alpha.unpack(1).ok()?;
    let (w, h) = (c.overlay.width, c.overlay.height);
    let distance = inward_distance(w, h, &allowed, &protected);
    let feather = effect.feather * w.max(h) as f32;
    let opacity = effect.opacity.clamp(0.0, 1.0) * if effect.view == "ghost" { 0.4 } else { 1.0 };
    let matrix = lightcraft_color::SRGB.to_space(&lightcraft_color::REC2020);
    let linear_overlay = Rgb32f::from_fn(w, h, |x, y| {
        let start = (y * w + x) * 3;
        let bytes = rgb.get(start..start + 3).unwrap_or(&[0, 0, 0]);
        matrix.apply([bytes[0], bytes[1], bytes[2]].map(lightcraft_color::transfer::decode_srgb8).map(f64::from)).map(|v| v as f32)
    });
    let mut out = src.clone();
    for (i, pixel) in out.data.iter_mut().enumerate() {
        let u = ((i % src.width) as f32 + 0.5) * w as f32 / src.width as f32;
        let v = ((i / src.width) as f32 + 0.5) * h as f32 / src.height as f32;
        let x = (u as usize).min(w - 1);
        let y = (v as usize).min(h - 1);
        let j = y * w + x;
        // Protection is a hard veto, even at partial mask coverage.
        if protected.get(j).copied().unwrap_or(255) > 0 {
            continue;
        }
        let a = f32::from(*allowed.get(j)?) / 255.0 * f32::from(*alpha.get(j)?) / 255.0 * opacity;
        let a = a * if feather > 0.0 { (f32::from(*distance.get(j)?) / feather).min(1.0) } else { 1.0 };
        if a <= 0.0 {
            continue;
        } // Bit-exact original decoded pixels outside the effective mask.
        let bytes = rgb.get(j * 3..j * 3 + 3)?;
        let mut linear = linear_overlay.sample_bilinear(u, v);
        if effect.view == "outline" {
            // Explicitly illustrative: image-gradient outline, not measured architectural geometry.
            let neighbor = rgb.get(((y * w + (x + 1).min(w - 1)) * 3)..((y * w + (x + 1).min(w - 1)) * 3 + 3))?;
            let bottom = rgb.get((((y + 1).min(h - 1) * w + x) * 3)..(((y + 1).min(h - 1) * w + x) * 3 + 3))?;
            let edge = bytes.iter().zip(neighbor).map(|(a, b)| (f32::from(*a) - f32::from(*b)).abs()).sum::<f32>()
                + bytes.iter().zip(bottom).map(|(a, b)| (f32::from(*a) - f32::from(*b)).abs()).sum::<f32>();
            if edge < 35.0 {
                continue;
            }
            linear = matrix.apply([0.15, 0.65, 0.85]).map(|v| v as f32);
        }
        for (p, g) in pixel.iter_mut().zip(linear) {
            *p = if a >= 1.0 { g } else { *p * (1.0 - a) + g * a };
        }
    }
    Some(out)
}

fn inward_distance(w: usize, h: usize, allowed: &[u8], protected: &[u8]) -> Vec<u16> {
    // Conservative distance to any forbidden/protected pixel, including the image boundary.
    // Two Manhattan passes: linear cost and no allocation sized from full-resolution source.
    let mut distance = vec![0u16; w * h];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if allowed.get(i).copied().unwrap_or(0) == 0 || protected.get(i).copied().unwrap_or(255) > 0 {
                continue;
            }
            let left = if x > 0 { distance.get(i - 1).copied().unwrap_or(0) } else { 0 };
            let top = if y > 0 { distance.get(i - w).copied().unwrap_or(0) } else { 0 };
            if let Some(d) = distance.get_mut(i) {
                *d = left.min(top).saturating_add(1);
            }
        }
    }
    for y in (0..h).rev() {
        for x in (0..w).rev() {
            let i = y * w + x;
            let right = if x + 1 < w { distance.get(i + 1).copied().unwrap_or(0) } else { 0 };
            let bottom = if y + 1 < h { distance.get(i + w).copied().unwrap_or(0) } else { 0 };
            if let Some(d) = distance.get_mut(i) {
                *d = (*d).min(right.min(bottom).saturating_add(1));
            }
        }
    }
    distance
}

#[cfg(test)]
mod tests {
    use super::*;
    use lightcraft_develop::reconstruction::{Candidate, Raster, Site};
    fn effect() -> Reconstruction {
        let mask = |b: &[u8]| Raster::pack(3, 1, 1, b).unwrap();
        Reconstruction {
            id: "effect".into(),
            enabled: true,
            selected: "candidate".into(),
            opacity: 1.0,
            feather: 0.0,
            view: "realistic".into(),
            mode: "structural".into(),
            site: Site::default(),
            candidates: vec![std::sync::Arc::new(Candidate {
                id: "candidate".into(),
                overlay: Raster::pack(3, 1, 3, &[255; 9]).unwrap(),
                allowed: mask(&[0, 255, 255]),
                protected: mask(&[0, 255, 0]),
                alpha: mask(&[255; 3]),
                provider: "test fixture".into(),
                model: "fixture".into(),
                request_id: String::new(),
                created: String::new(),
                prompt: String::new(),
                provenance: vec![],
            })],
        }
    }
    #[test]
    fn preserves_forbidden_and_protected_pixels_exactly() {
        let src = Rgb32f::filled(3, 1, [0.1234567, -0.0, 2.5]);
        let out = composite(&src, &effect()).unwrap();
        for i in [0, 1] {
            assert_eq!(out.data[i].map(f32::to_bits), src.data[i].map(f32::to_bits));
        }
        assert!(out.data[2].iter().all(|v| (*v - 1.0).abs() < 0.001));
        assert_eq!(src.data[2], [0.1234567, -0.0, 2.5]);
    }
    #[test]
    fn zero_visibility_bypasses_and_half_alpha_blends() {
        let src = Rgb32f::filled(3, 1, [0.0; 3]);
        let mut e = effect();
        e.opacity = 0.0;
        assert!(composite(&src, &e).is_none());
        e.opacity = 0.5;
        assert!(composite(&src, &e).unwrap().data[2].iter().all(|v| (*v - 0.5).abs() < 0.001));
        e.feather = 0.1;
        let out = composite(&src, &e).unwrap();
        assert_eq!(out.data[0], src.data[0]);
        assert_eq!(out.data[1], src.data[1]);
        let json = serde_json::to_string(&e).unwrap();
        assert_eq!(serde_json::from_str::<Reconstruction>(&json).unwrap(), e);
    }

    #[test]
    fn reconstruction_follows_crop_rotation_and_export_pipeline() {
        let src = Rgb32f::from_fn(30, 10, |x, y| [x as f32 / 30.0, y as f32 / 10.0, 0.1]);
        let e = effect();
        let combined = composite(&src, &e).unwrap();
        for orientation in [lightcraft_geom::Orientation::Normal, lightcraft_geom::Orientation::Rotate90] {
            let mut s = lightcraft_develop::DevelopSettings { orientation, ..Default::default() };
            s.crop.geometry.rect = lightcraft_geom::Rect::new(0.1, 0.1, 0.9, 0.9);
            s.light.exposure = 0.3;
            let req = crate::RenderRequest::fit(20, 20);
            let expected = crate::render(&combined, &crate::SourceInfo::default(), &s, &req);
            s.reconstruction = Some(std::sync::Arc::new(e.clone()));
            let actual = crate::render(&src, &crate::SourceInfo::default(), &s, &req);
            assert_eq!(actual.image.data, expected.image.data);
            std::sync::Arc::make_mut(s.reconstruction.as_mut().unwrap()).opacity = 0.0;
            let zero = crate::render(&src, &crate::SourceInfo::default(), &s, &req);
            s.reconstruction = None;
            assert_eq!(zero.image.data, crate::render(&src, &crate::SourceInfo::default(), &s, &req).image.data);
        }
    }

    #[test]
    fn feather_is_inward_and_cache_keeps_effects_isolated() {
        let mut e = effect();
        let c = std::sync::Arc::make_mut(&mut e.candidates[0]);
        let allowed: Vec<u8> = (0..10000).map(|i| if (10..90).contains(&(i % 100)) && (10..90).contains(&(i / 100)) { 255 } else { 0 }).collect();
        let protected: Vec<u8> = (0..10000).map(|i| if (40..60).contains(&(i % 100)) && (40..60).contains(&(i / 100)) { 255 } else { 0 }).collect();
        c.overlay = Raster::pack(100, 100, 3, &[255; 30000]).unwrap();
        c.allowed = Raster::pack(100, 100, 1, &allowed).unwrap();
        c.protected = Raster::pack(100, 100, 1, &protected).unwrap();
        c.alpha = Raster::pack(100, 100, 1, &[255; 10000]).unwrap();
        e.feather = 0.1;
        let src = std::sync::Arc::new(Rgb32f::filled(100, 100, [0.0; 3]));
        let combined = composite(&src, &e).unwrap();
        assert!((combined.get(10, 10)[0] - 0.1).abs() < 0.001);
        assert!((combined.get(25, 25)[0] - 1.0).abs() < 0.001);
        for i in 0..10000 {
            if allowed[i] == 0 || protected[i] > 0 {
                assert_eq!(combined.data[i].map(f32::to_bits), src.data[i].map(f32::to_bits));
            }
        }
        let mut settings = lightcraft_develop::DevelopSettings { reconstruction: Some(std::sync::Arc::new(e)), ..Default::default() };
        let cache = crate::StageCache::default();
        let req = crate::RenderRequest::fit(80, 80);
        let info = crate::SourceInfo::default();
        for exposure in [0.0, 0.5, -0.5] {
            settings.light.exposure = exposure;
            assert_eq!(crate::render_cached(&src, &info, &settings, &req, &cache).image.data, crate::render(&src, &info, &settings, &req).image.data);
        }
        settings.reconstruction = None;
        assert_eq!(crate::render_cached(&src, &info, &settings, &req, &cache).image.data, crate::render(&src, &info, &settings, &req).image.data);
        cache.clear();
        assert_eq!(cache.bytes(), 0);
    }
}
