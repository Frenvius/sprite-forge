use std::collections::HashMap;
use std::fs::File;
use std::sync::{Arc, Mutex};
use serde::Serialize;
use rayon::prelude::*;
use memmap2::Mmap;

const SPRITE_SIZE: usize = 32;
const SPRITE_PIXELS: usize = SPRITE_SIZE * SPRITE_SIZE;
const SPRITE_DATA_SIZE: usize = SPRITE_PIXELS * 4;

#[derive(Debug, Clone, Serialize)]
pub struct SprHeader {
    pub signature: u32,
    pub sprite_count: u32,
    pub extended: bool,
    pub skip_colorkey: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpriteData {
    pub id: u32,
    pub is_empty: bool,
    #[serde(with = "serde_bytes")]
    pub compressed_pixels: Vec<u8>,
}

pub struct SprFileReader {
    mmap: Mmap,
    header: SprHeader,
    header_size: u64,
    sprite_prefix_size: u64,
}

impl SprFileReader {
    pub fn open(path: &str, extended: bool) -> Result<Self, String> {
        let file = File::open(path)
            .map_err(|e| format!("Failed to open SPR file: {}", e))?;

        let mmap = unsafe { Mmap::map(&file) }
            .map_err(|e| format!("Failed to mmap SPR file: {}", e))?;

        let bytes: &[u8] = &mmap;
        if bytes.len() < 4 {
            return Err("SPR file too small for signature".into());
        }
        let signature = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);

        let (sprite_count, header_size) = if extended {
            if bytes.len() < 8 {
                return Err("SPR file too small for extended sprite count".into());
            }
            (u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]), 8u64)
        } else {
            if bytes.len() < 6 {
                return Err("SPR file too small for sprite count".into());
            }
            (u16::from_le_bytes([bytes[4], bytes[5]]) as u32, 6u64)
        };

        let skip_colorkey = detect_skip_colorkey(bytes, header_size, sprite_count);
        let sprite_prefix_size: u64 = if skip_colorkey { 3 } else { 0 };

        let header = SprHeader {
            signature,
            sprite_count,
            extended,
            skip_colorkey,
        };

        Ok(Self {
            mmap,
            header,
            header_size,
            sprite_prefix_size,
        })
    }

    pub fn read_sprite(&self, id: u32) -> Result<SpriteData, String> {
        if id == 0 || id > self.header.sprite_count {
            return Err(format!(
                "Invalid sprite ID: {} (valid range: 1-{})",
                id, self.header.sprite_count
            ));
        }

        let bytes: &[u8] = &self.mmap;
        let address_pos = (self.header_size + ((id - 1) * 4) as u64) as usize;

        if address_pos + 4 > bytes.len() {
            return Err("Address table out of bounds".into());
        }

        let address = u32::from_le_bytes([
            bytes[address_pos],
            bytes[address_pos + 1],
            bytes[address_pos + 2],
            bytes[address_pos + 3],
        ]);

        if address == 0 {
            return Ok(SpriteData {
                id,
                is_empty: true,
                compressed_pixels: Vec::new(),
            });
        }

        let len_pos = (address as u64 + self.sprite_prefix_size) as usize;
        if len_pos + 2 > bytes.len() {
            return Err("Sprite length out of bounds".into());
        }
        let length = u16::from_le_bytes([bytes[len_pos], bytes[len_pos + 1]]) as usize;

        if length == 0 {
            return Ok(SpriteData {
                id,
                is_empty: true,
                compressed_pixels: Vec::new(),
            });
        }

        let data_start = len_pos + 2;
        let data_end = data_start + length;
        if data_end > bytes.len() {
            return Err("Sprite data out of bounds".into());
        }

        Ok(SpriteData {
            id,
            is_empty: false,
            compressed_pixels: bytes[data_start..data_end].to_vec(),
        })
    }

    pub fn get_header(&self) -> &SprHeader {
        &self.header
    }
}

pub(crate) fn detect_color_prefix(path: &str, extended: bool) -> Result<bool, String> {
    Ok(SprFileReader::open(path, extended)?.header.skip_colorkey)
}

fn detect_skip_colorkey(bytes: &[u8], header_size: u64, sprite_count: u32) -> bool {
    if sprite_count == 0 {
        return true;
    }

    let table_start = header_size as usize;
    let table_size = (sprite_count as usize) * 4;
    if table_start + table_size > bytes.len() {
        return true;
    }
    let table = &bytes[table_start..table_start + table_size];

    let mut addrs: Vec<u64> = (0..sprite_count as usize)
        .map(|i| u32::from_le_bytes([
            table[i * 4],
            table[i * 4 + 1],
            table[i * 4 + 2],
            table[i * 4 + 3],
        ]) as u64)
        .filter(|&a| a != 0)
        .collect();
    addrs.push(bytes.len() as u64);
    addrs.sort_unstable();

    let mut votes_std = 0i32;
    let mut votes_no = 0i32;

    for pair in addrs.windows(2) {
        if votes_std + votes_no >= 16 {
            break;
        }
        let (a, b) = (pair[0], pair[1]);
        if b <= a + 2 {
            continue;
        }
        let ai = a as usize;
        if ai + 5 > bytes.len() {
            continue;
        }
        let len_no = u16::from_le_bytes([bytes[ai], bytes[ai + 1]]) as u64;
        let len_std = u16::from_le_bytes([bytes[ai + 3], bytes[ai + 4]]) as u64;
        let match_no = len_no > 0 && a + 2 + len_no == b;
        let match_std = len_std > 0 && a + 5 + len_std == b;
        match (match_no, match_std) {
            (true, false) => votes_no += 1,
            (false, true) => votes_std += 1,
            _ => {}
        }
    }

    votes_no <= votes_std
}

pub struct SprManager {
    readers: HashMap<String, SprFileReader>,
    overrides: HashMap<String, HashMap<u32, SpriteData>>,
}

impl SprManager {
    pub fn new() -> Self {
        Self {
            readers: HashMap::new(),
            overrides: HashMap::new(),
        }
    }

    pub fn open_file(&mut self, path: String, extended: bool) -> Result<SprHeader, String> {
        let reader = SprFileReader::open(&path, extended)?;
        let header = reader.get_header().clone();
        self.readers.insert(path.clone(), reader);
        self.overrides.entry(path).or_insert_with(HashMap::new);
        Ok(header)
    }

    pub fn close_file(&mut self, path: &str) -> Result<(), String> {
        self.readers.remove(path);
        Ok(())
    }

    pub fn rewrite_file(&mut self, path: &str, write: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
        let open_as_extended = self.readers.remove(path).map(|reader| reader.header.extended);
        let written = write();
        let reopened = match open_as_extended {
            Some(extended) => self.open_file(path.to_string(), extended).map(|_| ()),
            None => Ok(()),
        };

        written?;
        self.overrides.remove(path);
        reopened
    }

    pub fn read_sprites_batch(&mut self, path: &str, start_id: u32, count: u32) -> Result<Vec<SpriteData>, String> {
        let ids: Vec<u32> = (start_id..=(start_id + count - 1)).collect();
        self.read_sprites_list(path, ids)
    }

    pub fn read_sprites_list(&mut self, path: &str, ids: Vec<u32>) -> Result<Vec<SpriteData>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }

        let mut sorted_ids = ids;
        sorted_ids.sort_unstable();
        sorted_ids.dedup();

        let reader = self.readers.get(path)
            .ok_or_else(|| format!("SPR file not open: {}", path))?;
        let max_id = reader.header.sprite_count;
        let header_size = reader.header_size as usize;
        let prefix = reader.sprite_prefix_size as usize;
        let bytes: &[u8] = &reader.mmap;

        let path_overrides = self.overrides.get(path);

        let (overridden, file_ids): (Vec<SpriteData>, Vec<u32>) = {
            let mut over = Vec::new();
            let mut file = Vec::with_capacity(sorted_ids.len());
            for id in sorted_ids {
                if let Some(ov) = path_overrides.and_then(|m| m.get(&id)) {
                    over.push(ov.clone());
                } else if id > 0 && id <= max_id {
                    file.push(id);
                }
            }
            (over, file)
        };

        let from_file: Vec<SpriteData> = file_ids
            .into_par_iter()
            .map(|id| read_sprite_from_bytes(bytes, header_size, prefix, id))
            .collect();

        let mut result = overridden;
        result.extend(from_file);
        Ok(result)
    }

    pub fn update_sprite(&mut self, path: &str, id: u32, sprite: SpriteData) -> Result<(), String> {
        if id == 0 { return Err("Invalid sprite ID 0".to_string()); }

        self.overrides.entry(path.to_string())
            .or_insert_with(HashMap::new)
            .insert(id, sprite);
        Ok(())
    }

    pub fn read_sprites_rgba(&mut self, path: &str, ids: Vec<u32>, transparent: bool) -> Result<Vec<u8>, String> {
        let sprites = self.read_sprites_list(path, ids)?;
        Ok(Self::pack_sprites_rgba(sprites, transparent))
    }

    pub fn read_sprites_batch_rgba(&mut self, path: &str, start_id: u32, count: u32, transparent: bool) -> Result<Vec<u8>, String> {
        let sprites = self.read_sprites_batch(path, start_id, count)?;
        Ok(Self::pack_sprites_rgba(sprites, transparent))
    }

    pub fn read_sprites_rgba_lz4(&mut self, path: &str, ids: Vec<u32>, transparent: bool) -> Result<Vec<u8>, String> {
        let sprites = self.read_sprites_list(path, ids)?;
        Ok(Self::pack_sprites_rgba_lz4(sprites, transparent))
    }

    pub fn compose_atlas_png(
        &mut self,
        path: &str,
        start_id: u32,
        count: u32,
        cols: u32,
        transparent: bool,
    ) -> Result<Vec<u8>, String> {
        use std::io::Cursor;

        let cols = cols.max(1);
        let rows = (count + cols - 1) / cols;
        let atlas_w = cols * SPRITE_SIZE as u32;
        let atlas_h = rows.max(1) * SPRITE_SIZE as u32;

        let sprites = self.read_sprites_batch(path, start_id, count)?;

        let row_bytes = SPRITE_SIZE * 4;
        let mut atlas = vec![0u8; (atlas_w * atlas_h * 4) as usize];

        for sprite in sprites {
            if sprite.is_empty || sprite.id < start_id {
                continue;
            }
            let idx = sprite.id - start_id;
            if idx >= count {
                continue;
            }
            let dst_x = (idx % cols) * SPRITE_SIZE as u32;
            let dst_y = (idx / cols) * SPRITE_SIZE as u32;
            let rgba = decompress_to_rgba(&sprite.compressed_pixels, transparent);

            for y in 0..SPRITE_SIZE as u32 {
                let src_off = (y as usize) * row_bytes;
                let dst_off = (((dst_y + y) * atlas_w + dst_x) as usize) * 4;
                atlas[dst_off..dst_off + row_bytes].copy_from_slice(&rgba[src_off..src_off + row_bytes]);
            }
        }

        let img = image::RgbaImage::from_raw(atlas_w, atlas_h, atlas)
            .ok_or_else(|| "Failed to build atlas image".to_string())?;
        let mut out = Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut out, image::ImageOutputFormat::Png)
            .map_err(|e| format!("PNG encode failed: {}", e))?;
        Ok(out.into_inner())
    }

    pub fn pack_sprites_rgba_lz4(sprites: Vec<SpriteData>, transparent: bool) -> Vec<u8> {
        let uncompressed = Self::pack_sprites_rgba(sprites, transparent);

        use lz4_flex::frame::FrameEncoder;
        use std::io::Write;

        let mut encoder = FrameEncoder::new(Vec::new());
        encoder.write_all(&uncompressed).expect("LZ4 encoding failed");
        encoder.finish().expect("LZ4 finish failed")
    }

    fn pack_sprites_rgba(sprites: Vec<SpriteData>, transparent: bool) -> Vec<u8> {
        let decompressed: Vec<(SpriteData, Vec<u8>)> = sprites
            .into_par_iter()
            .map(|sprite| {
                let rgba = decompress_to_rgba(&sprite.compressed_pixels, transparent);
                (sprite, rgba)
            })
            .collect();

        let header_bytes = 4;
        let total_compressed: usize = decompressed.iter()
            .map(|(s, _)| s.compressed_pixels.len())
            .sum();
        let total_size = header_bytes
            + decompressed.len() * (4 + 1 + 4 + SPRITE_DATA_SIZE)
            + total_compressed;

        let mut buffer = Vec::with_capacity(total_size);

        buffer.extend_from_slice(&(decompressed.len() as u32).to_le_bytes());

        for (sprite, rgba) in decompressed {
            buffer.extend_from_slice(&sprite.id.to_le_bytes());
            buffer.push(if sprite.is_empty { 1 } else { 0 });
            buffer.extend_from_slice(&(sprite.compressed_pixels.len() as u32).to_le_bytes());
            buffer.extend_from_slice(&sprite.compressed_pixels);
            buffer.extend_from_slice(&rgba);
        }
        buffer
    }
}

fn read_sprite_from_bytes(bytes: &[u8], header_size: usize, prefix: usize, id: u32) -> SpriteData {
    let address_pos = header_size + ((id - 1) as usize) * 4;
    if address_pos + 4 > bytes.len() {
        return SpriteData { id, is_empty: true, compressed_pixels: Vec::new() };
    }
    let address = u32::from_le_bytes([
        bytes[address_pos],
        bytes[address_pos + 1],
        bytes[address_pos + 2],
        bytes[address_pos + 3],
    ]) as usize;
    if address == 0 {
        return SpriteData { id, is_empty: true, compressed_pixels: Vec::new() };
    }
    let len_pos = address + prefix;
    if len_pos + 2 > bytes.len() {
        return SpriteData { id, is_empty: true, compressed_pixels: Vec::new() };
    }
    let length = u16::from_le_bytes([bytes[len_pos], bytes[len_pos + 1]]) as usize;
    if length == 0 {
        return SpriteData { id, is_empty: true, compressed_pixels: Vec::new() };
    }
    let data_start = len_pos + 2;
    let data_end = data_start + length;
    if data_end > bytes.len() {
        return SpriteData { id, is_empty: true, compressed_pixels: Vec::new() };
    }
    SpriteData {
        id,
        is_empty: false,
        compressed_pixels: bytes[data_start..data_end].to_vec(),
    }
}

pub fn decompress_to_rgba(compressed: &[u8], transparent: bool) -> Vec<u8> {
    let mut pixels = vec![0u8; SPRITE_DATA_SIZE];
    let mut write_pos = 0;
    let mut read_pos = 0;
    let channels = if transparent { 4 } else { 3 };

    while read_pos + 4 <= compressed.len() && write_pos < SPRITE_DATA_SIZE {
        let transparent_count = u16::from_le_bytes([
            compressed[read_pos],
            compressed[read_pos + 1]
        ]) as usize;
        read_pos += 2;

        let colored_count = u16::from_le_bytes([
            compressed[read_pos],
            compressed[read_pos + 1]
        ]) as usize;
        read_pos += 2;

        let mut current_channels = channels;
        let bytes_needed = colored_count * current_channels;

        if read_pos + bytes_needed > compressed.len() {
            if transparent && read_pos + colored_count * 3 <= compressed.len() {
                current_channels = 3;
            } else {
                break;
            }
        }

        for _ in 0..transparent_count {
            if write_pos >= SPRITE_DATA_SIZE {
                break;
            }
            pixels[write_pos] = 0;
            pixels[write_pos + 1] = 0;
            pixels[write_pos + 2] = 0;
            pixels[write_pos + 3] = 0;
            write_pos += 4;
        }

        for _ in 0..colored_count {
            if write_pos >= SPRITE_DATA_SIZE {
                break;
            }

            let red = compressed[read_pos];
            let green = compressed[read_pos + 1];
            let blue = compressed[read_pos + 2];
            read_pos += 3;

            let alpha = if current_channels == 4 {
                let a = compressed[read_pos];
                read_pos += 1;
                a
            } else {
                0xFF
            };

            pixels[write_pos] = red;
            pixels[write_pos + 1] = green;
            pixels[write_pos + 2] = blue;
            pixels[write_pos + 3] = alpha;
            write_pos += 4;
        }
    }

    pixels
}

pub fn compress_to_rle(pixels: &[u8], transparent: bool) -> Vec<u8> {
    if pixels.len() != SPRITE_DATA_SIZE {
        return Vec::new();
    }

    let mut compressed = Vec::new();
    let mut index = 0;
    let pixel_count = SPRITE_DATA_SIZE / 4;

    while index < pixel_count {
        let mut transparent_count = 0u16;
        while index < pixel_count {
            let offset = index * 4;
            let r = pixels[offset];
            let g = pixels[offset + 1];
            let b = pixels[offset + 2];
            let a = pixels[offset + 3];

            let is_transparent = r == 0 && g == 0 && b == 0 && a == 0;
            if !is_transparent {
                break;
            }

            transparent_count += 1;
            index += 1;
        }

        compressed.extend_from_slice(&transparent_count.to_le_bytes());

        let colored_count_pos = compressed.len();
        compressed.push(0);
        compressed.push(0);

        let mut colored_count = 0u16;
        while index < pixel_count {
            let offset = index * 4;
            let r = pixels[offset];
            let g = pixels[offset + 1];
            let b = pixels[offset + 2];
            let a = pixels[offset + 3];

            let is_transparent = r == 0 && g == 0 && b == 0 && a == 0;
            if is_transparent {
                break;
            }

            compressed.push(r);
            compressed.push(g);
            compressed.push(b);
            if transparent {
                compressed.push(a);
            }

            colored_count += 1;
            index += 1;
        }

        let count_bytes = colored_count.to_le_bytes();
        compressed[colored_count_pos] = count_bytes[0];
        compressed[colored_count_pos + 1] = count_bytes[1];
    }

    compressed
}

pub type SprManagerState = Arc<Mutex<SprManager>>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rle_roundtrip_preserves_alpha_when_transparent() {
        let mut px = vec![0u8; SPRITE_DATA_SIZE];
        px[0..4].copy_from_slice(&[10, 20, 30, 128]);
        px[4..8].copy_from_slice(&[200, 50, 50, 1]);
        px[8..12].copy_from_slice(&[70, 80, 90, 255]);

        let back = decompress_to_rgba(&compress_to_rle(&px, true), true);
        assert_eq!(back, px);
    }

    fn sprite(id: u32, seed: u8) -> crate::spr_writer::SpriteWrite {
        let mut px = vec![0u8; SPRITE_DATA_SIZE];
        px[0..4].copy_from_slice(&[seed, 1, 2, 255]);
        crate::spr_writer::SpriteWrite { id, is_empty: false, compressed_pixels: compress_to_rle(&px, false) }
    }

    fn open_manager_with_two_sprites(dir: &tempfile::TempDir) -> (SprManager, String) {
        let path = dir.path().join("t.spr").to_string_lossy().to_string();
        let format = crate::spr_writer::SprFormat { signature: 7, extended: true, skip_colorkey: true };
        crate::spr_writer::write_spr_file(&path, format, vec![sprite(1, 10), sprite(2, 20)]).unwrap();
        let mut manager = SprManager::new();
        manager.open_file(path.clone(), true).unwrap();
        (manager, path)
    }

    #[test]
    fn sprite_saved_in_place_is_readable_afterwards() {
        let dir = tempfile::tempdir().unwrap();
        let (mut manager, path) = open_manager_with_two_sprites(&dir);

        manager
            .rewrite_file(&path, || crate::spr_writer::update_sprites_in_spr(&path, true, vec![sprite(2, 99)], 2))
            .unwrap();

        let read = manager.read_sprites_list(&path, vec![2]).unwrap();
        assert_eq!(read[0].compressed_pixels, sprite(2, 99).compressed_pixels);
    }

    #[test]
    fn full_rewrite_replaces_open_file() {
        let dir = tempfile::tempdir().unwrap();
        let (mut manager, path) = open_manager_with_two_sprites(&dir);

        manager
            .rewrite_file(&path, || {
                crate::spr_writer::copy_spr_with_modifications(&path, &path, true, 7, 3, vec![sprite(3, 30)])
            })
            .unwrap();

        let read = manager.read_sprites_list(&path, vec![3]).unwrap();
        assert_eq!(read[0].compressed_pixels, sprite(3, 30).compressed_pixels);
    }

    #[test]
    fn refused_in_place_update_leaves_the_file_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let (mut manager, path) = open_manager_with_two_sprites(&dir);
        let before = std::fs::read(&path).unwrap();

        let refused = manager
            .rewrite_file(&path, || crate::spr_writer::update_sprites_in_spr(&path, true, vec![sprite(3, 30)], 3))
            .unwrap_err();

        assert!(refused.contains("FULL_REWRITE_REQUIRED"));
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn rewrite_drops_overrides_only_when_the_write_succeeds() {
        let dir = tempfile::tempdir().unwrap();
        let (mut manager, path) = open_manager_with_two_sprites(&dir);
        let edited = SpriteData { id: 1, is_empty: false, compressed_pixels: sprite(1, 77).compressed_pixels };
        manager.update_sprite(&path, 1, edited.clone()).unwrap();

        assert!(manager.rewrite_file(&path, || Err("disk full".to_string())).is_err());
        let after_failure = manager.read_sprites_list(&path, vec![1]).unwrap();
        assert_eq!(after_failure[0].compressed_pixels, edited.compressed_pixels);

        manager.rewrite_file(&path, || Ok(())).unwrap();
        let after_success = manager.read_sprites_list(&path, vec![1]).unwrap();
        assert_eq!(after_success[0].compressed_pixels, sprite(1, 10).compressed_pixels);
    }
}
