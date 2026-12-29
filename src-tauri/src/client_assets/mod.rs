pub mod appearance_writer;
pub mod appearances;
pub mod classic_export;
pub mod details;
mod protobuf;
pub mod save;
pub mod server_copy;
pub mod sheets;
pub mod sprite_allocator;
pub mod tiles;

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::ipc::Response;
use tauri::Emitter;

use crate::dat_manager::DatManagerState;
use crate::dat_reader::encode_dat_to_binary;
use crate::logger;
use crate::spr_manager::SprManagerState;
use appearances::{parse_appearances, Appearances};
use details::encode_details;
use sheets::{ensure_converted_spr, SpriteLayout};

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum CatalogEntry {
    Appearances {
        file: String,
    },
    Sprite {
        file: String,
        #[serde(rename = "spritetype")]
        sprite_type: u32,
        #[serde(rename = "firstspriteid")]
        first_id: u32,
        #[serde(rename = "lastspriteid")]
        last_id: u32,
    },
    #[serde(other)]
    Unsupported,
}

pub struct Catalog {
    pub dir: PathBuf,
    pub appearances_file: String,
    pub layout: SpriteLayout,
}

impl Catalog {
    pub fn open(catalog_path: &str) -> Result<Self, String> {
        let path = Path::new(catalog_path);
        let content = fs::read(path).map_err(|e| format!("Failed to read {}: {}", catalog_path, e))?;
        Self::parse(&content, path.parent().unwrap_or(Path::new(".")).to_path_buf())
            .map_err(|e| format!("{}: {}", catalog_path, e))
    }

    pub fn parse(content: &[u8], dir: PathBuf) -> Result<Self, String> {
        let entries: Vec<CatalogEntry> =
            serde_json::from_slice(content).map_err(|e| format!("Invalid asset catalog: {}", e))?;

        let mut appearances_file = None;
        let mut layout = SpriteLayout::default();
        for entry in entries {
            match entry {
                CatalogEntry::Appearances { file } => appearances_file = Some(file),
                CatalogEntry::Sprite { file, sprite_type, first_id, last_id } => {
                    layout.add_sheet(file, sprite_type, first_id, last_id)?
                }
                CatalogEntry::Unsupported => {}
            }
        }
        layout.assign_tile_ids()?;

        Ok(Self {
            dir,
            appearances_file: appearances_file.ok_or("The asset catalog has no appearances entry")?,
            layout,
        })
    }

    pub fn read_appearances(&self) -> Result<Vec<u8>, String> {
        let path = self.dir.join(&self.appearances_file);
        fs::read(&path).map_err(|e| format!("Failed to read {}: {}", path.display(), e))
    }
}

#[derive(Deserialize)]
struct PackageManifest {
    version: String,
}

fn detect_version_label(assets_dir: &Path) -> Option<String> {
    let from_manifest = [Some(assets_dir), assets_dir.parent()].into_iter().flatten().find_map(|dir| {
        let content = fs::read(dir.join("package.json")).ok()?;
        serde_json::from_slice::<PackageManifest>(&content).ok().map(|manifest| manifest.version)
    });
    from_manifest.or_else(|| {
        let folder: u32 = assets_dir.file_name()?.to_str()?.parse().ok()?;
        (1100..10000).contains(&folder).then(|| format!("{}.{:02}", folder / 100, folder % 100))
    })
}

fn version_number(label: &str) -> Option<u32> {
    let mut parts = label.split('.');
    let major: u32 = parts.next()?.parse().ok()?;
    let minor: u32 = parts.next()?.parse().ok()?;
    ((11..100).contains(&major) && minor < 100).then_some(major * 100 + minor)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientAssets {
    spr_path: String,
    sprite_count: u32,
    version: Option<u32>,
    version_label: Option<String>,
}

#[derive(Clone, Serialize)]
struct ConversionProgress {
    current: usize,
    total: usize,
}

#[tauri::command(async)]
pub fn prepare_client_assets(
    app: tauri::AppHandle,
    catalog_path: String,
    spr_state: tauri::State<SprManagerState>,
) -> Result<ClientAssets, String> {
    let catalog = Catalog::open(&catalog_path)?;
    let cache_dir = dirs::cache_dir().ok_or("Cache directory not found")?.join("sprite-forge").join("sheets");

    let spr_path = ensure_converted_spr(&catalog.dir, &catalog.layout, &cache_dir, |current, total| {
        let _ = app.emit("client-assets-progress", ConversionProgress { current, total });
    })
    .inspect_err(|e| logger::log("ERROR", &format!("Failed to convert sprite sheets of {}: {}", catalog_path, e)))?
    .to_string_lossy()
    .to_string();

    let header = spr_state
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?
        .open_file(spr_path.clone(), true)?;

    let label = detect_version_label(&catalog.dir);
    Ok(ClientAssets {
        spr_path,
        sprite_count: header.sprite_count,
        version: label.as_deref().and_then(version_number),
        version_label: label,
    })
}

pub fn encode_appearances(parsed: &Appearances) -> Vec<u8> {
    let things = encode_dat_to_binary(0, &parsed.items, &parsed.outfits, &parsed.effects, &parsed.missiles);
    let mut buffer = Vec::with_capacity(4 + things.len());
    buffer.extend_from_slice(&(things.len() as u32).to_le_bytes());
    buffer.extend_from_slice(&things);
    encode_details(&mut buffer, &parsed.details);
    buffer
}

#[tauri::command(async)]
pub fn parse_appearances_bin(catalog_path: String, dat_state: tauri::State<DatManagerState>) -> Result<Response, String> {
    let catalog = Catalog::open(&catalog_path)?;
    let parsed = parse_appearances(&catalog.read_appearances()?, &catalog.layout)
        .inspect_err(|e| logger::log("ERROR", &format!("Failed to parse appearances of {}: {}", catalog_path, e)))?;

    logger::log(
        "INFO",
        &format!(
            "Loaded appearances {}: {} items, {} outfits, {} effects, {} missiles",
            catalog_path,
            parsed.items.len(),
            parsed.outfits.len(),
            parsed.effects.len(),
            parsed.missiles.len()
        ),
    );

    let buffer = encode_appearances(&parsed);
    let client_flags = parsed.details.iter().map(|entry| ((entry.category, entry.thing_id), entry.flags())).collect();
    let mut manager = dat_state.lock().map_err(|e| format!("Lock error: {}", e))?;
    manager.store_data(
        catalog_path.clone(),
        parsed.items,
        parsed.outfits,
        parsed.effects,
        parsed.missiles,
    )?;
    manager.store_client_flags(&catalog_path, client_flags);
    Ok(Response::new(buffer))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_comes_from_the_client_manifest_next_to_the_assets_folder() {
        let root = tempfile::tempdir().unwrap();
        let assets = root.path().join("assets");
        fs::create_dir(&assets).unwrap();
        fs::write(root.path().join("package.json"), r#"{"version":"15.32.fc9100","files":[]}"#).unwrap();

        let label = detect_version_label(&assets).unwrap();
        assert_eq!(label, "15.32.fc9100");
        assert_eq!(version_number(&label), Some(1532));
    }

    #[test]
    fn version_falls_back_to_a_numeric_folder_name() {
        let root = tempfile::tempdir().unwrap();
        let assets = root.path().join("1310");
        fs::create_dir(&assets).unwrap();
        assert_eq!(detect_version_label(&assets).as_deref(), Some("13.10"));
        assert_eq!(detect_version_label(root.path()), None);
    }

    #[test]
    fn catalog_ignores_unknown_entries_and_requires_appearances() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("catalog-content.json");
        let sheet = r#"{"type":"sprite","file":"a.lzma","spritetype":0,"firstspriteid":0,"lastspriteid":143,"area":0}"#;

        fs::write(&path, format!(r#"[{{"type":"map","file":"m"}},{{"type":"appearances","file":"x.dat","version":1}},{}]"#, sheet)).unwrap();
        let catalog = Catalog::open(path.to_str().unwrap()).unwrap();
        assert_eq!(catalog.appearances_file, "x.dat");
        assert_eq!(catalog.layout.tile_count(), 144);

        fs::write(&path, format!("[{}]", sheet)).unwrap();
        assert!(Catalog::open(path.to_str().unwrap()).is_err());
    }
}
