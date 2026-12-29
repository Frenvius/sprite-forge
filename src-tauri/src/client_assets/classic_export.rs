use std::collections::{BTreeMap, HashMap};

use rayon::prelude::*;
use sha1::{Digest, Sha1};
use tauri::ipc::{InvokeBody, Request, Response};

use crate::dat_writer::Reader;
use crate::optimizer::{plan_optimization, PixelHash};
use crate::spr_manager::{compress_to_rle, decompress_to_rgba, SprFileReader, SprManagerState};
use crate::spr_writer::{write_spr_file, SprFormat, SpriteWrite};

const OPAQUE_THRESHOLD: u8 = 128;
const MAX_COMPACT_SPRITES: usize = 0xFFFE;

pub struct ClassicSprites {
    pub sprites: Vec<SpriteWrite>,
    pub remap: BTreeMap<u32, u32>,
}

#[derive(Clone, Copy)]
pub struct Transparency {
    pub source: bool,
    pub dest: bool,
}

fn recompress(rle: &[u8], transparency: Transparency) -> Option<Vec<u8>> {
    let mut pixels = decompress_to_rgba(rle, transparency.source);
    if transparency.source && !transparency.dest {
        for pixel in pixels.chunks_exact_mut(4) {
            if pixel[3] < OPAQUE_THRESHOLD {
                pixel.fill(0);
            } else {
                pixel[3] = u8::MAX;
            }
        }
    }
    pixels.iter().any(|&b| b != 0).then(|| compress_to_rle(&pixels, transparency.dest))
}

pub fn convert_sprites(
    source: &SprFileReader,
    used_ids: &[u32],
    modifications: &[SpriteWrite],
    transparency: Transparency,
) -> Result<ClassicSprites, String> {
    let modified: HashMap<u32, &SpriteWrite> = modifications.iter().map(|sprite| (sprite.id, sprite)).collect();
    let read_converted = |id: u32| -> Result<Option<Vec<u8>>, String> {
        if let Some(sprite) = modified.get(&id) {
            return Ok(if sprite.is_empty { None } else { recompress(&sprite.compressed_pixels, transparency) });
        }
        if id == 0 || id > source.get_header().sprite_count {
            return Ok(None);
        }
        let sprite = source.read_sprite(id)?;
        Ok(if sprite.is_empty { None } else { recompress(&sprite.compressed_pixels, transparency) })
    };

    let highest_id = used_ids.iter().copied().max().unwrap_or(0);
    let used_hashes = used_ids
        .par_iter()
        .filter(|&&id| id != 0)
        .map(|&id| Ok((id, read_converted(id)?.map(|pixels| PixelHash::from(Sha1::digest(&pixels))))))
        .collect::<Result<Vec<_>, String>>()?;
    let mut hashes = vec![None; highest_id as usize];
    for (id, hash) in used_hashes {
        hashes[id as usize - 1] = hash;
    }

    let plan = plan_optimization(&hashes, used_ids);
    let sprites = plan
        .kept
        .par_iter()
        .enumerate()
        .map(|(index, &old_id)| {
            let pixels = read_converted(old_id)?.ok_or_else(|| format!("Sprite {} changed during the conversion", old_id))?;
            Ok(SpriteWrite { id: index as u32 + 1, is_empty: false, compressed_pixels: pixels })
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(ClassicSprites { sprites, remap: plan.remap })
}

fn encode_remap(remap: &BTreeMap<u32, u32>) -> Vec<u8> {
    remap.iter().flat_map(|(old_id, new_id)| [old_id.to_le_bytes(), new_id.to_le_bytes()].concat()).collect()
}

#[tauri::command(async)]
pub fn export_classic_spr(request: Request<'_>, spr_state: tauri::State<SprManagerState>) -> Result<Response, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("export_classic_spr expects a raw binary payload".into());
    };
    let mut payload = Reader::new(bytes);
    let source_path = payload.string()?;
    let source_extended = payload.bool()?;
    let dest_path = payload.string()?;
    let dest_extended = payload.bool()?;
    let transparency = Transparency { source: payload.bool()?, dest: payload.bool()? };
    let signature = payload.u32()?;
    let used_count = payload.u32()? as usize;
    let used_ids: Vec<u32> = payload
        .take(used_count * 4)?
        .chunks_exact(4)
        .map(|id| u32::from_le_bytes([id[0], id[1], id[2], id[3]]))
        .collect();
    let modifications = crate::parse_sprites_buffer(payload.rest())?;

    let source = SprFileReader::open(&source_path, source_extended)?;
    let converted = convert_sprites(&source, &used_ids, &modifications, transparency)?;
    if !dest_extended && converted.sprites.len() > MAX_COMPACT_SPRITES {
        return Err(format!(
            "The project uses {} sprites, but a file without extended sprite ids holds at most {}. Turn on extended sprites or choose version 9.60 or newer.",
            converted.sprites.len(),
            MAX_COMPACT_SPRITES
        ));
    }
    let remap = encode_remap(&converted.remap);
    let format = SprFormat { signature, extended: dest_extended, skip_colorkey: source.get_header().skip_colorkey };
    spr_state
        .lock()
        .map_err(|e| format!("Lock error: {}", e))?
        .rewrite_file(&dest_path, || write_spr_file(&dest_path, format, converted.sprites))?;
    Ok(Response::new(remap))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rgba_sprite(id: u32, color: [u8; 4]) -> SpriteWrite {
        let mut pixels = vec![0u8; 4096];
        pixels[..4].copy_from_slice(&color);
        SpriteWrite { id, is_empty: false, compressed_pixels: compress_to_rle(&pixels, true) }
    }

    #[test]
    fn sprites_become_opaque_deduplicated_and_renumbered() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("source.spr").to_string_lossy().to_string();
        let source_sprites = vec![
            rgba_sprite(1, [1, 1, 1, 255]),
            rgba_sprite(2, [9, 8, 7, 240]),
            rgba_sprite(3, [9, 8, 7, 255]),
            rgba_sprite(4, [5, 5, 5, 20]),
            rgba_sprite(5, [6, 6, 6, 255]),
        ];
        write_spr_file(&path, SprFormat { signature: 0, extended: true, skip_colorkey: true }, source_sprites).unwrap();

        let source = SprFileReader::open(&path, true).unwrap();
        let added = [rgba_sprite(5, [7, 7, 7, 255]), rgba_sprite(6, [4, 4, 4, 255])];
        let converted = convert_sprites(&source, &[0, 2, 3, 4, 5, 6], &added, Transparency { source: true, dest: false }).unwrap();

        assert_eq!(converted.remap, BTreeMap::from([(2, 1), (3, 1), (4, 0), (5, 2), (6, 3)]));
        let first_pixels: Vec<Vec<u8>> =
            converted.sprites.iter().map(|s| decompress_to_rgba(&s.compressed_pixels, false)[..4].to_vec()).collect();
        assert_eq!(first_pixels, [[9, 8, 7, 255], [7, 7, 7, 255], [4, 4, 4, 255]]);

        let kept = convert_sprites(&source, &[2, 4], &[], Transparency { source: true, dest: true }).unwrap();
        let alphas: Vec<u8> = kept.sprites.iter().map(|s| decompress_to_rgba(&s.compressed_pixels, true)[3]).collect();
        assert_eq!(alphas, [240, 20]);
    }
}
