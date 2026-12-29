use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use rayon::prelude::*;
use serde_json::{json, Value as Json};
use sha1::{Digest, Sha1};
use tauri::ipc::{InvokeBody, Request};
use tauri::Emitter;

use super::appearance_writer::{neutral_bytes, rebuilt_tiles, AppearancePlan, RestrictionFields};
use super::appearances::{parse_appearances, Appearances};
use super::protobuf::{push_bytes, push_number, push_value, Message, Value};
use super::sheets::{cache_key, decode_sheet, paint_tile, SpriteLayout};
use super::sprite_allocator::{write_sheet, SheetEntry, SpriteAllocator};
use super::tiles::{inspect_tiles, TileSource};
use super::{Catalog, ConversionProgress};
use crate::dat_writer::{read_things, Reader, ThingType};
use crate::file_store::replace_file;
use crate::logger;
use crate::spr_writer::SpriteWrite;

const ITEMS: u64 = 1;
const MISSILES: u64 = 4;
const SPECIAL_IDS: u64 = 5;
const SPECIAL_ITEMS: [u32; 8] = [3031, 3035, 3043, 22118, 3506, 28750, 19250, 51442];

pub struct SaveRequest {
    pub catalog_path: String,
    pub create: bool,
    pub spr_path: String,
    pub extended: bool,
    pub transparent: bool,
    pub things: [Vec<ThingType>; 4],
    pub sprites: Vec<SpriteWrite>,
}

enum PlannedThing<'a> {
    Untouched(&'a [u8]),
    Changed(AppearancePlan<'a>),
}

impl SaveRequest {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        let mut payload = Reader::new(bytes);
        Ok(Self {
            catalog_path: payload.string()?,
            create: payload.bool()?,
            spr_path: payload.string()?,
            extended: payload.bool()?,
            transparent: payload.bool()?,
            things: [
                read_things(&mut payload, "item")?,
                read_things(&mut payload, "outfit")?,
                read_things(&mut payload, "effect")?,
                read_things(&mut payload, "missile")?,
            ],
            sprites: crate::parse_sprites_buffer(payload.rest())?,
        })
    }
}

fn originals<'a>(
    data: &'a [u8],
    parsed: &'a Appearances,
) -> Result<HashMap<(u64, u32), (Message<'a>, &'a ThingType)>, String> {
    let mut remaining = [&parsed.items, &parsed.outfits, &parsed.effects, &parsed.missiles].map(|things| things.iter());
    let mut originals = HashMap::new();
    for (field, value) in Message(data).fields()? {
        if let ITEMS..=MISSILES = field {
            let thing = remaining[field as usize - 1].next().ok_or("the appearances file changed while saving")?;
            originals.insert((field, thing.id), (value.message(), thing));
        }
    }
    Ok(originals)
}

fn special_ids(items: &[ThingType]) -> Vec<u8> {
    let known: HashSet<u32> = items.iter().map(|item| item.id).collect();
    let mut out = Vec::new();
    for (index, &id) in SPECIAL_ITEMS.iter().enumerate().filter(|(_, id)| known.contains(id)) {
        push_number(&mut out, index as u64 + 1, id as u64);
    }
    out
}

fn repaint_sheets(
    dir: &Path,
    layout: &SpriteLayout,
    source: &TileSource,
    tiles: &[u32],
) -> Result<HashMap<String, String>, String> {
    let sheets: Vec<_> = layout.sheets_with_tiles(tiles).collect();
    sheets
        .par_iter()
        .map(|(sheet, cells)| {
            let file = fs::read(dir.join(&sheet.file)).map_err(|e| format!("Failed to read {}: {}", sheet.file, e))?;
            let mut rgba = decode_sheet(&file).map_err(|e| format!("Failed to decode {}: {}", sheet.file, e))?;
            for &(id, cell) in cells {
                paint_tile(&mut rgba, cell, source.rgba(id)?.as_deref());
            }
            Ok((sheet.file.clone(), write_sheet(dir, &rgba)?))
        })
        .collect()
}

fn updated_entries(
    existing: Vec<Json>,
    create: bool,
    appearances_file: &str,
    repainted: &HashMap<String, String>,
    added: Vec<SheetEntry>,
) -> Vec<Json> {
    let mut entries = Vec::with_capacity(existing.len() + added.len() + 1);
    let mut has_appearances = false;
    for mut entry in existing {
        match entry["type"].as_str() {
            Some("appearances") => {
                entry["file"] = json!(appearances_file);
                has_appearances = true;
            }
            Some("sprite") if create => continue,
            Some("sprite") => {
                if let Some(file) = entry["file"].as_str().and_then(|file| repainted.get(file)) {
                    entry["file"] = json!(file);
                }
            }
            _ => {}
        }
        entries.push(entry);
    }
    if !has_appearances {
        entries.insert(0, json!({ "type": "appearances", "file": appearances_file }));
    }
    entries.extend(added.into_iter().map(|sheet| {
        json!({
            "type": "sprite",
            "file": sheet.file,
            "spritetype": sheet.sprite_type,
            "firstspriteid": sheet.first_id,
            "lastspriteid": sheet.last_id,
            "area": 0
        })
    }));
    entries
}

fn verify(content: &[u8], dir: PathBuf, appearances: &[u8], things: &[Vec<ThingType>; 4]) -> Result<(), String> {
    let catalog = Catalog::parse(content, dir)?;
    let written = parse_appearances(appearances, &catalog.layout)?;
    let counts = [&written.items, &written.outfits, &written.effects, &written.missiles].map(Vec::len);
    let expected = [&things[0], &things[1], &things[2], &things[3]].map(|things| things.len());
    if counts != expected {
        return Err(format!("the written appearances do not match the project ({:?} instead of {:?})", counts, expected));
    }
    Ok(())
}

fn is_converted_from(spr_path: &str, dir: &Path, layout: &SpriteLayout) -> Result<bool, String> {
    let key = cache_key(dir, layout)?;
    Ok(Path::new(spr_path).file_stem().is_some_and(|stem| stem == key.as_str()))
}

pub fn save(request: &SaveRequest, on_progress: impl Fn(usize, usize) + Sync) -> Result<(), String> {
    let path = Path::new(&request.catalog_path);
    let dir = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create {}: {}", dir.display(), e))?;

    let existing: Vec<Json> = match fs::read(path) {
        Ok(content) => {
            serde_json::from_slice(&content).map_err(|e| format!("Invalid asset catalog {}: {}", request.catalog_path, e))?
        }
        Err(e) if request.create && e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
        Err(e) => return Err(format!("Failed to read {}: {}", request.catalog_path, e)),
    };
    let base = if request.create { None } else { Some(Catalog::open(&request.catalog_path)?) };
    let base_data = base.as_ref().map(Catalog::read_appearances).transpose()?.unwrap_or_default();
    let base_things = match &base {
        Some(catalog) => parse_appearances(&base_data, &catalog.layout)?,
        None => Appearances::default(),
    };
    let blank_layout = SpriteLayout::default();
    let layout = base.as_ref().map_or(&blank_layout, |catalog| &catalog.layout);

    if !request.create && !is_converted_from(&request.spr_path, dir, layout)? {
        return Err("The client files changed on disk since this project was opened. Open it again before saving.".into());
    }
    let source = TileSource::open(&request.spr_path, request.extended, request.transparent, &request.sprites)?;
    let edited_tiles = source.edited_tiles()?;
    let repainted_tiles: Vec<u32> = edited_tiles.iter().copied().filter(|&id| id <= layout.tile_count()).collect();
    let edited_tiles: HashSet<u32> = edited_tiles.into_iter().collect();

    let originals = originals(&base_data, &base_things)?;
    let sections = || (ITEMS..=MISSILES).zip(&request.things);
    let changed: HashSet<(u64, u32)> = sections()
        .flat_map(|(field, things)| things.iter().map(move |thing| (field, thing)))
        .par_bridge()
        .filter(|(field, thing)| {
            originals.get(&(*field, thing.id)).is_none_or(|(_, old)| {
                neutral_bytes(old) != neutral_bytes(thing) || !rebuilt_tiles(Some(old), thing, &edited_tiles).is_empty()
            })
        })
        .map(|(field, thing)| (field, thing.id))
        .collect();

    let mut tiles: Vec<u32> = sections()
        .flat_map(|(field, things)| things.iter().map(move |thing| (field, thing)))
        .filter(|(field, thing)| changed.contains(&(*field, thing.id)))
        .flat_map(|(field, thing)| rebuilt_tiles(originals.get(&(field, thing.id)).map(|(_, old)| *old), thing, &edited_tiles))
        .filter(|&id| id != 0)
        .collect();
    tiles.par_sort_unstable();
    tiles.dedup();
    let facts = inspect_tiles(&source, &tiles)?;

    let mut allocator = SpriteAllocator::new(layout, &facts);
    if request.create {
        allocator.allocate(&[0], (1, 1))?;
    }
    let mut planned: Vec<(u64, PlannedThing)> = Vec::new();
    for (field, things) in sections() {
        let mut things: Vec<&ThingType> = things.iter().collect();
        things.sort_by_key(|thing| thing.id);
        for thing in things {
            let original = originals.get(&(field, thing.id)).copied();
            planned.push((
                field,
                match original.filter(|_| !changed.contains(&(field, thing.id))) {
                    Some((message, _)) => PlannedThing::Untouched(message.0),
                    None => PlannedThing::Changed(AppearancePlan::new(original, thing, &edited_tiles, &mut allocator)?),
                },
            ));
        }
    }

    let repainted = repaint_sheets(dir, layout, &source, &repainted_tiles)?;
    let added = allocator.write_sheets(dir, &source, on_progress)?;

    let first_ids = allocator.first_ids();
    let base_items = originals.iter().filter(|((field, _), _)| *field == ITEMS).map(|(_, (message, _))| *message);
    let restrictions = RestrictionFields::used_by(base_items)?;
    let encoded = planned
        .par_iter()
        .map(|(field, thing)| {
            Ok((
                *field,
                match thing {
                    PlannedThing::Untouched(content) => content.to_vec(),
                    PlannedThing::Changed(plan) => plan.encode(&first_ids, &facts, restrictions)?,
                },
            ))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let mut appearances = Vec::new();
    for (field, content) in &encoded {
        push_bytes(&mut appearances, *field, content);
    }
    if request.create {
        push_value(&mut appearances, SPECIAL_IDS, Value::Bytes(&special_ids(&request.things[0])));
    }
    for (field, value) in Message(&base_data).fields()? {
        if !(ITEMS..=MISSILES).contains(&field) {
            push_value(&mut appearances, field, value);
        }
    }

    if !request.create && repainted.is_empty() && added.is_empty() && appearances == base_data {
        return Ok(());
    }

    let hash: String = Sha1::digest(&appearances).iter().map(|b| format!("{:02x}", b)).collect();
    let appearances_file = format!("appearances-{}.dat", hash);
    let entries = updated_entries(existing, request.create, &appearances_file, &repainted, added);
    let content = serde_json::to_vec_pretty(&entries).map_err(|e| format!("Failed to build the asset catalog: {}", e))?;
    verify(&content, dir.to_path_buf(), &appearances, &request.things)?;

    let appearances_path = dir.join(&appearances_file);
    replace_file(&appearances_path.to_string_lossy(), |file| {
        file.write_all(&appearances).map_err(|e| format!("Failed to write {}: {}", appearances_file, e))
    })?;
    replace_file(&request.catalog_path, |file| {
        file.write_all(&content).map_err(|e| format!("Failed to write {}: {}", request.catalog_path, e))
    })
}

#[tauri::command(async)]
pub fn write_client_assets(app: tauri::AppHandle, request: Request<'_>) -> Result<(), String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("write_client_assets expects a raw binary payload".into());
    };
    let request = SaveRequest::parse(bytes)?;
    save(&request, |current, total| {
        let _ = app.emit("client-assets-progress", ConversionProgress { current, total });
    })
    .inspect_err(|e| logger::log("ERROR", &format!("Failed to save client assets {}: {}", request.catalog_path, e)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client_assets::sheets::ensure_converted_spr;
    use crate::dat_reader::empty_thing;
    use crate::dat_writer::{FrameDuration, FrameGroup};
    use crate::spr_manager::{compress_to_rle, SprFileReader};
    use crate::spr_writer::{write_spr_file, SprFormat};

    fn tile(id: u32, color: u8) -> SpriteWrite {
        let mut pixels = vec![0u8; 4096];
        pixels[(5 * 32 + 3) * 4..][..4].copy_from_slice(&[color, 1, 2, 255]);
        SpriteWrite { id, is_empty: false, compressed_pixels: compress_to_rle(&pixels, true) }
    }

    fn item(id: u32, (width, height): (u8, u8), tiles: &[u32]) -> ThingType {
        ThingType { width, height, exact_size: 32 * width.max(height), sprite_index: tiles.to_vec(), ..empty_thing(id, "item") }
    }

    struct Project {
        root: tempfile::TempDir,
    }

    impl Project {
        fn catalog(&self) -> String {
            self.root.path().join("assets").join("catalog-content.json").to_string_lossy().to_string()
        }

        fn load(&self) -> (Appearances, String) {
            let catalog = Catalog::open(&self.catalog()).unwrap();
            let parsed = parse_appearances(&catalog.read_appearances().unwrap(), &catalog.layout).unwrap();
            let spr = ensure_converted_spr(&catalog.dir, &catalog.layout, &self.root.path().join("cache"), |_, _| {}).unwrap();
            (parsed, spr.to_string_lossy().to_string())
        }

        fn save(&self, things: [Vec<ThingType>; 4], spr_path: String, create: bool, sprites: Vec<SpriteWrite>) {
            self.try_save(things, spr_path, create, sprites).unwrap();
        }

        fn try_save(
            &self,
            things: [Vec<ThingType>; 4],
            spr_path: String,
            create: bool,
            sprites: Vec<SpriteWrite>,
        ) -> Result<(), String> {
            let request = SaveRequest {
                catalog_path: self.catalog(),
                create,
                spr_path,
                extended: true,
                transparent: true,
                things,
                sprites,
            };
            save(&request, |_, _| {})
        }
    }

    fn colors(spr: &str, tiles: &[u32]) -> Vec<Option<u8>> {
        let reader = SprFileReader::open(spr, true).unwrap();
        let color = |id: u32| {
            let sprite = reader.read_sprite(id).unwrap();
            (!sprite.is_empty).then(|| crate::spr_manager::decompress_to_rgba(&sprite.compressed_pixels, true)[(5 * 32 + 3) * 4])
        };
        tiles.iter().map(|&id| color(id)).collect()
    }

    fn created_project() -> Project {
        let project = Project { root: tempfile::tempdir().unwrap() };
        let spr = project.root.path().join("classic.spr").to_string_lossy().to_string();
        write_spr_file(&spr, SprFormat { signature: 0, extended: true, skip_colorkey: true }, (1..=5).map(|id| tile(id, id as u8 * 10)).collect()).unwrap();

        let mut coin = item(3031, (1, 1), &[1]);
        coin.stackable = true;
        coin.is_market_item = true;
        coin.market_name = "gold coin".into();
        coin.market_category = 9;
        coin.market_restrict_level = 80;
        coin.market_restrict_profession = 0b10010;
        coin.offset_x = -4;
        coin.has_offset = true;
        let big = item(3032, (2, 2), &[2, 0, 3, 4]);

        let group = |r#type: u8, frames: u8, sprite_index: Vec<u32>| FrameGroup {
            r#type,
            width: 1,
            height: 1,
            exact_size: 32,
            layers: 1,
            pattern_x: 1,
            pattern_y: 1,
            pattern_z: 1,
            frames,
            sprite_index,
            is_animation: frames > 1,
            animation_mode: Some(1),
            loop_count: Some(-1),
            start_frame: Some(-1),
            frame_durations: Some(vec![FrameDuration { minimum: 70, maximum: 90 }; frames as usize]),
        };
        let mut outfit = ThingType { sprite_index: vec![1], ..empty_thing(1, "outfit") };
        outfit.frame_groups_data = Some(vec![group(0, 1, vec![1]), group(1, 2, vec![5, 1])]);
        project.save([vec![coin, big], vec![outfit], vec![], vec![]], spr, true, vec![]);
        project
    }

    #[test]
    fn classic_project_becomes_a_readable_catalog() {
        let project = created_project();
        let (parsed, spr) = project.load();

        let (coin, big) = (&parsed.items[0], &parsed.items[1]);
        assert_eq!((coin.id, coin.stackable, coin.market_name.as_str(), coin.market_category), (3031, true, "gold coin", 9));
        assert_eq!((coin.market_restrict_level, coin.market_restrict_profession, coin.offset_x), (80, 0b10010, -4));
        assert_eq!(colors(&spr, &coin.sprite_index), [Some(10)]);
        assert_eq!((big.width, big.height), (2, 2));
        assert_eq!(colors(&spr, &big.sprite_index), [Some(20), None, Some(30), Some(40)]);

        let groups = parsed.outfits[0].frame_groups_data.as_ref().unwrap();
        assert_eq!(groups[0].sprite_index, coin.sprite_index);
        assert_eq!(colors(&spr, &groups[1].sprite_index), [Some(50), Some(10)]);
        assert_eq!((groups[1].animation_mode, groups[1].loop_count, groups[1].start_frame), (Some(1), Some(-1), Some(-1)));
        assert_eq!(groups[1].frame_durations.as_ref().unwrap()[1].maximum, 90);
    }

    #[test]
    fn saving_changes_only_what_was_edited() {
        let project = created_project();
        let (mut parsed, spr) = project.load();
        let before = Catalog::open(&project.catalog()).unwrap();
        let data = before.read_appearances().unwrap();
        let outfit = parsed.outfits[0].clone();

        let coin_tile = parsed.items[0].sprite_index[0];
        parsed.items[0].stackable = false;
        parsed.items[1].sprite_index[1] = before.layout.tile_count() + 1;
        let added = item(3040, (1, 1), &[before.layout.tile_count() + 1]);
        parsed.items.push(added);
        let edits = vec![tile(coin_tile, 99), tile(before.layout.tile_count() + 1, 77)];
        project.save([parsed.items, parsed.outfits, vec![], vec![]], spr, false, edits);

        let (saved, spr) = project.load();
        assert!(!saved.items[0].stackable);
        assert_eq!(saved.items[0].market_restrict_level, 80);
        assert_eq!(saved.items[0].sprite_index, [coin_tile]);
        assert_eq!(colors(&spr, &[coin_tile]), [Some(99)]);
        assert_eq!(colors(&spr, &saved.items[1].sprite_index), [Some(20), Some(77), Some(30), Some(40)]);
        assert_eq!(colors(&spr, &saved.items[2].sprite_index), [Some(77)]);
        assert_eq!(neutral_bytes(&saved.outfits[0]), neutral_bytes(&outfit));
        assert!(before.dir.join(&before.appearances_file).is_file());
        assert_ne!(data, Catalog::open(&project.catalog()).unwrap().read_appearances().unwrap());
    }

    #[test]
    fn saving_without_changes_keeps_the_same_files() {
        let project = created_project();
        let files = || fs::read_dir(project.root.path().join("assets")).unwrap().count();
        let (before, content) = (files(), fs::read(project.catalog()).unwrap());
        let (parsed, spr) = project.load();
        let unedited = vec![tile(parsed.items[0].sprite_index[0], 10)];
        project.save([parsed.items, parsed.outfits, vec![], vec![]], spr, false, unedited);
        assert_eq!((files(), fs::read(project.catalog()).unwrap()), (before, content));
    }

    #[test]
    fn restrictions_of_items_outside_the_market_survive() {
        let project = created_project();
        let catalog = Catalog::open(&project.catalog()).unwrap();
        let mut data = catalog.read_appearances().unwrap();
        let (mut item, mut flags) = (Vec::new(), Vec::new());
        push_number(&mut flags, 18, 1);
        push_number(&mut flags, 63, 50);
        push_number(&mut item, 1, 3050);
        push_bytes(&mut item, 3, &flags);
        push_bytes(&mut data, ITEMS, &item);
        fs::write(catalog.dir.join(&catalog.appearances_file), &data).unwrap();

        let (mut parsed, spr) = project.load();
        assert_eq!(parsed.items[2].market_restrict_level, 0);
        parsed.items[2].stackable = true;
        project.save([parsed.items, parsed.outfits, vec![], vec![]], spr, false, vec![]);
        let saved = Catalog::open(&project.catalog()).unwrap().read_appearances().unwrap();
        let mut expected = Vec::new();
        push_number(&mut expected, 6, 1);
        push_number(&mut expected, 18, 1);
        push_number(&mut expected, 63, 50);
        assert!(saved.windows(expected.len()).any(|bytes| bytes == expected));
    }

    #[test]
    fn saving_over_files_changed_outside_is_refused() {
        let project = created_project();
        let (parsed, spr) = project.load();
        let layout = Catalog::open(&project.catalog()).unwrap().layout;
        let sheet = project.root.path().join("assets").join(&layout.sheets_with_tiles(&[1]).next().unwrap().0.file);
        let mut content = fs::read(&sheet).unwrap();
        content.push(0);
        fs::write(&sheet, content).unwrap();
        let before = fs::read(project.catalog()).unwrap();
        let result = project.try_save([parsed.items, parsed.outfits, vec![], vec![]], spr, false, vec![]);
        assert!(result.unwrap_err().contains("changed on disk"));
        assert_eq!(fs::read(project.catalog()).unwrap(), before);
    }

    #[test]
    fn unrelated_catalog_entries_and_unknown_fields_survive() {
        let project = created_project();
        let mut entries: Vec<Json> = serde_json::from_slice(&fs::read(project.catalog()).unwrap()).unwrap();
        entries.push(json!({ "type": "staticdata", "file": "staticdata-x.dat" }));
        fs::write(project.catalog(), serde_json::to_vec(&entries).unwrap()).unwrap();
        let catalog = Catalog::open(&project.catalog()).unwrap();
        let mut data = catalog.read_appearances().unwrap();
        push_number(&mut data, 90, 7);
        fs::write(catalog.dir.join(&catalog.appearances_file), &data).unwrap();

        let (mut parsed, spr) = project.load();
        parsed.items[0].stackable = false;
        project.save([parsed.items, parsed.outfits, vec![], vec![]], spr, false, vec![]);
        assert!(fs::read_to_string(project.catalog()).unwrap().contains("staticdata-x.dat"));
        let saved = Catalog::open(&project.catalog()).unwrap().read_appearances().unwrap();
        assert_eq!(Message(&saved).number(90).unwrap(), 7);
    }
}
