//! Bounded, lossless source-frame reconstruction assets. No network or inference at render time.
use serde::{Deserialize, Serialize};

pub const MAX_SIDE: usize = 1024;
pub const MAX_CANDIDATES: usize = 4;

/// Optional develop controls: exposed when a photo has a reconstruction, and to its workspace.
pub const CONTROLS: &[crate::ControlSpec] = &[
    crate::ControlSpec {
        id: "reconstruction.opacity",
        label: "Reconstruction visibility",
        section: crate::Section::Effects,
        min: 0.0,
        max: 100.0,
        default: 100.0,
        step: 1.0,
        decimals: 0,
        track: crate::Track::Plain,
    },
    crate::ControlSpec {
        id: "reconstruction.feather",
        label: "Reconstruction edge refinement",
        section: crate::Section::Effects,
        min: 0.0,
        max: 10.0,
        default: 0.0,
        step: 0.1,
        decimals: 1,
        track: crate::Track::Plain,
    },
];

pub fn control_get(s: &crate::DevelopSettings, id: &str) -> Option<f64> {
    let e = s.reconstruction.as_ref()?;
    match id {
        "reconstruction.opacity" => Some(f64::from(e.opacity) * 100.0),
        "reconstruction.feather" => Some(f64::from(e.feather) * 100.0),
        _ => None,
    }
}
pub fn control_set(s: &mut crate::DevelopSettings, id: &str, value: f64) -> bool {
    if !CONTROLS.iter().any(|c| c.id == id) {
        return false;
    }
    let Some(e) = &mut s.reconstruction else {
        return false;
    };
    let e = std::sync::Arc::make_mut(e);
    match id {
        "reconstruction.opacity" => e.opacity = (value / 100.0) as f32,
        "reconstruction.feather" => e.feather = (value / 100.0) as f32,
        _ => return false,
    }
    true
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Raster {
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    /// zlib-compressed bytes, base64 encoded. RGB is display sRGB; masks are coverage bytes.
    pub data: String,
}

impl Raster {
    pub fn unpack(&self, channels: usize) -> Result<Vec<u8>, String> {
        if self.width == 0
            || self.height == 0
            || self.width > MAX_SIDE
            || self.height > MAX_SIDE
            || self.channels != channels
            || !(1..=3).contains(&channels)
        {
            return Err("Invalid reconstruction raster dimensions or channels".into());
        }
        let len = self.width * self.height * channels;
        if self.data.len() > (MAX_SIDE * MAX_SIDE * 3 + 65536) * 2 {
            return Err("Reconstruction asset exceeds encoded size limit".into());
        }
        let packed = crate::segmask::base64_decode(&self.data).ok_or("Invalid reconstruction base64")?;
        let bytes = miniz_oxide::inflate::decompress_to_vec_zlib_with_limit(&packed, len).map_err(|_| "Invalid or oversized reconstruction asset")?;
        if bytes.len() != len {
            return Err("Truncated reconstruction asset".into());
        }
        Ok(bytes)
    }

    pub fn pack(width: usize, height: usize, channels: usize, bytes: &[u8]) -> Result<Self, String> {
        if width == 0
            || height == 0
            || width > MAX_SIDE
            || height > MAX_SIDE
            || !(1..=3).contains(&channels)
            || bytes.len() != width * height * channels
        {
            return Err("Invalid reconstruction raster".into());
        }
        Ok(Self { width, height, channels, data: crate::segmask::base64_encode(&miniz_oxide::deflate::compress_to_vec_zlib(bytes, 6)) })
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Site {
    /// Empty means explicitly unidentified, never inferred by the provider.
    pub name: String,
    pub location: String,
    pub period: String,
    pub style: String,
    pub instructions: String,
    /// User supplied documentary citations; never automatically labeled verified.
    pub references: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Candidate {
    pub id: String,
    pub overlay: Raster,
    pub allowed: Raster,
    pub protected: Raster,
    pub alpha: Raster,
    pub provider: String,
    pub model: String,
    pub request_id: String,
    pub created: String,
    pub prompt: String,
    pub provenance: Vec<String>,
}

impl Candidate {
    pub fn validate(&self) -> Result<(), String> {
        self.overlay.unpack(3)?;
        for m in [&self.allowed, &self.protected, &self.alpha] {
            if (m.width, m.height) != (self.overlay.width, self.overlay.height) {
                return Err("Reconstruction masks do not match overlay dimensions".into());
            }
            m.unpack(1)?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Reconstruction {
    pub id: String,
    pub enabled: bool,
    /// References the independently stored candidate/overlay by ID.
    pub selected: String,
    pub opacity: f32,
    /// Inward feather distance as a fraction of the overlay long edge.
    pub feather: f32,
    /// realistic, ghost, outline (illustrative approximation), original.
    pub view: String,
    /// historical, structural, interpretive.
    pub mode: String,
    pub site: Site,
    #[serde(deserialize_with = "bounded_candidates")]
    pub candidates: Vec<std::sync::Arc<Candidate>>,
}

fn bounded_candidates<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Vec<std::sync::Arc<Candidate>>, D::Error> {
    struct Bounded;
    impl<'de> serde::de::Visitor<'de> for Bounded {
        type Value = Vec<std::sync::Arc<Candidate>>;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("at most four reconstruction candidates")
        }
        fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
            let mut out = Vec::new();
            while let Some(c) = seq.next_element::<std::sync::Arc<Candidate>>()? {
                if out.len() == MAX_CANDIDATES {
                    return Err(serde::de::Error::custom("Too many reconstruction candidates"));
                }
                out.push(c);
            }
            Ok(out)
        }
    }
    d.deserialize_seq(Bounded)
}

impl Reconstruction {
    pub fn active(&self) -> Option<&Candidate> {
        if !self.enabled || !self.opacity.is_finite() || self.opacity <= 0.0 || self.view == "original" || self.candidates.len() > MAX_CANDIDATES {
            return None;
        }
        self.candidates.iter().find(|c| c.id == self.selected).map(std::sync::Arc::as_ref)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.candidates.is_empty()
            || self.candidates.len() > MAX_CANDIDATES
            || !self.opacity.is_finite()
            || !(0.0..=1.0).contains(&self.opacity)
            || !self.feather.is_finite()
            || !(0.0..=0.1).contains(&self.feather)
            || !["realistic", "ghost", "outline", "original"].contains(&self.view.as_str())
            || !["historical", "structural", "interpretive"].contains(&self.mode.as_str())
        {
            return Err("Invalid reconstruction settings".into());
        }
        let mut ids = std::collections::BTreeSet::new();
        for c in &self.candidates {
            if c.id.is_empty() || !ids.insert(&c.id) {
                return Err("Duplicate or empty reconstruction candidate ID".into());
            }
            c.validate()?;
        }
        if !ids.contains(&self.selected) {
            return Err("Unknown reconstruction candidate".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn lossless_and_bounded() {
        let a = Raster::pack(2, 1, 3, &[1, 2, 3, 4, 5, 6]).unwrap();
        assert_eq!(a.unpack(3).unwrap(), [1, 2, 3, 4, 5, 6]);
        assert!(a.unpack(1).is_err());
        assert!(Raster { width: usize::MAX, ..a.clone() }.unpack(3).is_err());
        assert!(Raster { data: "invalid".into(), ..a }.unpack(3).is_err());
        assert!(Raster::pack(1025, 1, 1, &[0]).is_err());
        let bomb = Raster {
            width: 1,
            height: 1,
            channels: 1,
            data: crate::segmask::base64_encode(&miniz_oxide::deflate::compress_to_vec_zlib(&[0; 65536], 6)),
        };
        assert!(bomb.unpack(1).is_err());
    }
    #[test]
    fn old_recipes_keep_their_serialization() {
        let s = crate::DevelopSettings::default();
        assert!(!s.to_json().as_object().unwrap().contains_key("reconstruction"));
        assert_eq!(crate::DevelopSettings::from_json(&s.to_json()).unwrap(), s);
    }
}
