use std::collections::{BTreeMap, HashMap, HashSet};

use rayon::prelude::*;
use sha1::{Digest, Sha1};
use tauri::Emitter;

use crate::spr_manager::{SprFileReader, SprManagerState};
use crate::spr_writer::{write_spr_file, SprFormat, SpriteWrite};

pub(crate) type PixelHash = [u8; 20];

struct OptimizeRequest {
    path: String,
    extended: bool,
    used_ids: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
#[repr(u8)]
enum RemovalReason {
    Empty = 0,
    Duplicate = 1,
    Unused = 2,
}

#[derive(Debug, PartialEq)]
struct RemovedSprite {
    id: u32,
    duplicate_of: u32,
    reason: RemovalReason,
}

pub(crate) struct OptimizationPlan {
    old_total: u32,
    pub(crate) kept: Vec<u32>,
    pub(crate) remap: BTreeMap<u32, u32>,
    removed: Vec<RemovedSprite>,
}

fn parse_request(body: &tauri::ipc::InvokeBody) -> Result<OptimizeRequest, String> {
    let bytes = match body {
        tauri::ipc::InvokeBody::Raw(b) => b.as_slice(),
        _ => return Err("Sprite optimizer expects a raw binary payload".to_string()),
    };
    if bytes.len() < 3 {
        return Err("Sprite optimizer payload too small".to_string());
    }
    let path_len = u16::from_le_bytes([bytes[1], bytes[2]]) as usize;
    if bytes.len() < 3 + path_len {
        return Err("Sprite optimizer payload truncated at path".to_string());
    }

    Ok(OptimizeRequest {
        extended: bytes[0] != 0,
        path: String::from_utf8_lossy(&bytes[3..3 + path_len]).into_owned(),
        used_ids: bytes[3 + path_len..]
            .chunks_exact(4)
            .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect(),
    })
}

fn emit_progress(app: &tauri::AppHandle, message: &str) {
    let _ = app.emit("optimizer-progress", message);
}

fn hash_sprites(reader: &SprFileReader) -> Result<Vec<Option<PixelHash>>, String> {
    (1..=reader.get_header().sprite_count)
        .into_par_iter()
        .map(|id| {
            let sprite = reader.read_sprite(id)
                .map_err(|e| format!("Failed to read sprite {}: {}", id, e))?;
            Ok((!sprite.is_empty).then(|| Sha1::digest(&sprite.compressed_pixels).into()))
        })
        .collect()
}

pub(crate) fn plan_optimization(hashes: &[Option<PixelHash>], used_ids: &[u32]) -> OptimizationPlan {
    let old_total = hashes.len() as u32;

    let mut first_by_hash: HashMap<PixelHash, u32> = HashMap::with_capacity(hashes.len());
    let canonical_ids: Vec<Option<u32>> = hashes
        .iter()
        .zip(1u32..)
        .map(|(hash, id)| hash.map(|hash| *first_by_hash.entry(hash).or_insert(id)))
        .collect();

    let mut remap = BTreeMap::new();
    let mut used_canonical_ids = HashSet::new();
    for &id in used_ids.iter().filter(|&&id| id != 0 && id <= old_total) {
        match canonical_ids[(id - 1) as usize] {
            Some(canonical) => {
                used_canonical_ids.insert(canonical);
            }
            None => {
                remap.insert(id, 0);
            }
        }
    }

    let mut kept: Vec<u32> = used_canonical_ids.into_iter().collect();
    kept.sort_unstable();
    let new_ids: HashMap<u32, u32> = kept.iter().copied().zip(1u32..).collect();

    let mut removed = Vec::new();
    for (canonical, id) in canonical_ids.into_iter().zip(1u32..) {
        let Some(canonical) = canonical else {
            removed.push(RemovedSprite { id, duplicate_of: 0, reason: RemovalReason::Empty });
            continue;
        };

        let new_id = new_ids.get(&canonical).copied();
        if let Some(new_id) = new_id {
            remap.insert(id, new_id);
        }

        if canonical != id {
            removed.push(RemovedSprite { id, duplicate_of: canonical, reason: RemovalReason::Duplicate });
        } else if new_id.is_none() {
            removed.push(RemovedSprite { id, duplicate_of: 0, reason: RemovalReason::Unused });
        }
    }

    OptimizationPlan { old_total, kept, remap, removed }
}

fn analyze(app: &tauri::AppHandle, request: &OptimizeRequest) -> Result<(SprFileReader, OptimizationPlan), String> {
    let reader = SprFileReader::open(&request.path, request.extended)?;
    emit_progress(app, &format!("Hashing {} sprites...", reader.get_header().sprite_count));
    let hashes = hash_sprites(&reader)?;
    emit_progress(app, "Finding duplicate, unused and blank sprites...");
    let plan = plan_optimization(&hashes, &request.used_ids);
    Ok((reader, plan))
}

fn write_optimized_file(reader: &SprFileReader, kept: &[u32]) -> Result<String, String> {
    let sprites = kept
        .iter()
        .zip(1u32..)
        .map(|(&old_id, new_id)| {
            let sprite = reader.read_sprite(old_id)?;
            Ok(SpriteWrite { id: new_id, is_empty: sprite.is_empty, compressed_pixels: sprite.compressed_pixels })
        })
        .collect::<Result<Vec<_>, String>>()?;

    let temp_file = tempfile::Builder::new()
        .prefix("tibia_opt_")
        .suffix(".spr")
        .tempfile()
        .map_err(|e| format!("Failed to create temp file: {}", e))?;
    let (_, temp_path) = temp_file.keep().map_err(|e| format!("Failed to persist temp file: {}", e))?;
    let temp_path = temp_path.to_string_lossy().to_string();

    let header = reader.get_header();
    let format = SprFormat { signature: header.signature, extended: header.extended, skip_colorkey: header.skip_colorkey };
    write_spr_file(&temp_path, format, sprites)
        .map_err(|e| format!("Failed to write temp file: {}", e))?;
    Ok(temp_path)
}

fn encode_report(plan: &OptimizationPlan) -> Vec<u8> {
    let count = |reason: RemovalReason| plan.removed.iter().filter(|r| r.reason == reason).count() as u32;
    let new_total = plan.kept.len() as u32;

    let mut report = Vec::with_capacity(6 * 4 + plan.removed.len() * 9);
    for value in [
        plan.old_total,
        new_total,
        plan.old_total - new_total,
        count(RemovalReason::Duplicate),
        count(RemovalReason::Unused),
        count(RemovalReason::Empty),
    ] {
        report.extend_from_slice(&value.to_le_bytes());
    }
    for sprite in &plan.removed {
        report.extend_from_slice(&sprite.id.to_le_bytes());
        report.extend_from_slice(&sprite.duplicate_of.to_le_bytes());
        report.push(sprite.reason as u8);
    }
    report
}

fn encode_result(temp_path: &str, plan: &OptimizationPlan) -> Vec<u8> {
    let mut result = Vec::new();
    result.extend_from_slice(&(temp_path.len() as u16).to_le_bytes());
    result.extend_from_slice(temp_path.as_bytes());
    result.extend_from_slice(&((plan.remap.len() * 8) as u32).to_le_bytes());
    for (old_id, new_id) in &plan.remap {
        result.extend_from_slice(&old_id.to_le_bytes());
        result.extend_from_slice(&new_id.to_le_bytes());
    }
    result.extend_from_slice(&encode_report(plan));
    result
}

#[tauri::command]
pub async fn preview_optimization(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let request = parse_request(request.body())?;
    let report = tauri::async_runtime::spawn_blocking(move || {
        analyze(&app, &request).map(|(_, plan)| encode_report(&plan))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;
    Ok(tauri::ipc::Response::new(report))
}

#[tauri::command]
pub async fn optimize_sprites_rust(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let request = parse_request(request.body())?;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (reader, plan) = analyze(&app, &request)?;
        emit_progress(&app, "Writing optimized file...");
        let temp_path = write_optimized_file(&reader, &plan.kept)?;
        Ok::<_, String>(encode_result(&temp_path, &plan))
    })
    .await
    .map_err(|e| format!("Task join error: {}", e))??;
    Ok(tauri::ipc::Response::new(result))
}

#[tauri::command]
pub fn apply_optimization(
    temp_path: String,
    original_path: String,
    spr_state: tauri::State<SprManagerState>,
) -> Result<(), String> {
    if temp_path == original_path {
        return Err("apply_optimization called with identical temp and original paths".to_string());
    }

    let mut manager = spr_state.lock().map_err(|e| format!("Lock error: {}", e))?;
    manager.close_file(&temp_path).ok();
    manager.rewrite_file(&original_path, || {
        let staging_path = format!("{}.new", original_path);
        let _ = std::fs::remove_file(&staging_path);

        std::fs::copy(&temp_path, &staging_path)
            .map_err(|e| format!("Failed to stage optimized file: {}", e))?;

        std::fs::rename(&staging_path, &original_path).map_err(|e| {
            let _ = std::fs::remove_file(&staging_path);
            format!("Failed to replace original file: {}", e)
        })
    })?;

    let _ = std::fs::remove_file(&temp_path);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: Option<PixelHash> = Some([1; 20]);
    const B: Option<PixelHash> = Some([2; 20]);
    const C: Option<PixelHash> = Some([3; 20]);

    #[test]
    fn optimized_file_keeps_the_variant_of_its_source() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.spr").to_string_lossy().to_string();
        let sprites = (1..=3).map(|id| SpriteWrite { id, is_empty: false, compressed_pixels: vec![0, 0, 1, 0, id as u8, 1, 2] });
        let format = SprFormat { signature: 7, extended: true, skip_colorkey: false };
        write_spr_file(&path, format, sprites.collect()).unwrap();

        let temp_path = write_optimized_file(&SprFileReader::open(&path, true).unwrap(), &[1, 3]).unwrap();
        let optimized = SprFileReader::open(&temp_path, true).unwrap();

        assert!(!optimized.get_header().skip_colorkey);
        assert_eq!(optimized.read_sprite(2).unwrap().compressed_pixels, vec![0, 0, 1, 0, 3, 1, 2]);
        drop(optimized);
        std::fs::remove_file(temp_path).unwrap();
    }

    #[test]
    fn plan_classifies_and_renumbers_sprites() {
        let plan = plan_optimization(&[A, None, B, A, C], &[0, 2, 4, 5, 99]);

        assert_eq!(plan.kept, vec![1, 5]);
        assert_eq!(plan.remap, BTreeMap::from([(1, 1), (2, 0), (4, 1), (5, 2)]));
        assert_eq!(
            plan.removed,
            vec![
                RemovedSprite { id: 2, duplicate_of: 0, reason: RemovalReason::Empty },
                RemovedSprite { id: 3, duplicate_of: 0, reason: RemovalReason::Unused },
                RemovedSprite { id: 4, duplicate_of: 1, reason: RemovalReason::Duplicate },
            ]
        );
    }

    #[test]
    fn report_counts_match_removed_entries() {
        let plan = plan_optimization(&[A, None, B, A, C], &[2, 4, 5]);
        let report = encode_report(&plan);
        let counts: Vec<u32> = report[..24]
            .chunks_exact(4)
            .map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]]))
            .collect();

        assert_eq!(counts, vec![5, 2, 3, 1, 1, 1]);
        assert_eq!(report.len(), 24 + 3 * 9);
    }
}
