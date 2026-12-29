use std::fs;
use std::io::{BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use lzma_rust2::{LzmaOptions, LzmaReader, LzmaWriter};
use rayon::prelude::*;
use sha1::{Digest, Sha1};

use crate::spr_manager::compress_to_rle;

const SHEET_SIZE: usize = 384;
const TILE_SIZE: usize = 32;
const TILES_PER_SIDE: usize = SHEET_SIZE / TILE_SIZE;
const SHEET_MAGIC: [u8; 5] = [0x70, 0x0A, 0xFA, 0x80, 0x24];
const TRANSPARENT_BGR: [u8; 3] = [0xFF, 0x00, 0xFF];
const NEAREST_VISIBLE_BGR: [u8; 3] = [0xFF, 0x00, 0xFE];
const CONVERSION_REVISION: u32 = 1;
const SHEETS_PER_BATCH: usize = 128;
const MAX_CACHED_CLIENTS: usize = 3;

const SPRITE_TYPES: u32 = 36;

const SHEET_HEADER_SIZE: usize = 32;
const LZMA_HEADER_SIZE: usize = 13;
const LZMA_PROPERTIES: u8 = 0x5D;
const LZMA_CLIENT_DICTIONARY: u32 = 1 << 25;
const LZMA_DICTIONARY: u32 = 1 << 20;
const LZMA_PRESET: u32 = 6;

const BITMAP_HEADER_SIZE: usize = 122;
const BITMAP_SIZE: usize = BITMAP_HEADER_SIZE + SHEET_SIZE * SHEET_SIZE * 4;
const BITMAP_SIZE_LIMIT: u64 = BITMAP_SIZE as u64 * 2;

const SPR_HEADER_SIZE: u64 = 8;
const SPR_COLOR_KEY: [u8; 3] = [0xFF, 0x00, 0xFF];

pub struct Sheet {
    pub file: String,
    first_id: u32,
    last_id: u32,
    width: u8,
    height: u8,
    first_tile: u32,
}

impl Sheet {
    fn sprite_count(&self) -> u32 {
        self.last_id - self.first_id + 1
    }

    fn tiles_per_sprite(&self) -> u32 {
        self.width as u32 * self.height as u32
    }

    fn end_tile(&self) -> u32 {
        self.first_tile + self.sprite_count() * self.tiles_per_sprite()
    }

    fn tile_cell(&self, tile_id: u32) -> (usize, usize) {
        let index = tile_id - self.first_tile;
        sheet_cell((self.width, self.height), index / self.tiles_per_sprite(), index % self.tiles_per_sprite())
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SpriteTiles {
    pub first_tile: u32,
    pub width: u8,
    pub height: u8,
}

#[derive(Default)]
pub struct SpriteLayout {
    sheets: Vec<Sheet>,
    tile_count: u32,
}

fn sprite_type_tiles(sprite_type: u32) -> Option<(u8, u8)> {
    const SIDES: [u8; 6] = [1, 2, 3, 4, 6, 12];
    let (width, height) = match sprite_type {
        0..=3 => (sprite_type / 2, sprite_type % 2),
        4..=7 => (0, sprite_type - 2),
        8..=11 => (1, sprite_type - 6),
        12..=35 => ((sprite_type - 12) / 6 + 2, (sprite_type - 12) % 6),
        _ => return None,
    };
    Some((SIDES[width as usize], SIDES[height as usize]))
}

pub fn sprite_type_for(width: u8, height: u8) -> Option<(u32, (u8, u8))> {
    (0..SPRITE_TYPES)
        .filter_map(|sprite_type| Some((sprite_type, sprite_type_tiles(sprite_type)?)))
        .filter(|(_, (w, h))| *w >= width && *h >= height)
        .min_by_key(|(sprite_type, (w, h))| (*w as u32 * *h as u32, *sprite_type))
}

pub fn sprites_per_sheet((width, height): (u8, u8)) -> usize {
    TILES_PER_SIDE * TILES_PER_SIDE / (width as usize * height as usize)
}

pub fn sheet_cell((width, height): (u8, u8), sprite: u32, tile: u32) -> (usize, usize) {
    let (width, height, sprite, tile) = (width as usize, height as usize, sprite as usize, tile as usize);
    let sprites_per_row = TILES_PER_SIDE / width;
    let column = sprite % sprites_per_row * width + width - 1 - tile % width;
    let row = sprite / sprites_per_row * height + height - 1 - tile / width;
    (column, row)
}

impl SpriteLayout {
    pub fn add_sheet(&mut self, file: String, sprite_type: u32, first_id: u32, last_id: u32) -> Result<(), String> {
        let (width, height) =
            sprite_type_tiles(sprite_type).ok_or_else(|| format!("Unknown sprite type {} in {}", sprite_type, file))?;
        let capacity = (TILES_PER_SIDE * TILES_PER_SIDE) as u32 / (width as u32 * height as u32);
        if last_id < first_id || last_id - first_id >= capacity {
            return Err(format!("Invalid sprite range {}-{} in {}", first_id, last_id, file));
        }
        self.sheets.push(Sheet { file, first_id, last_id, width, height, first_tile: 0 });
        Ok(())
    }

    pub fn assign_tile_ids(&mut self) -> Result<(), String> {
        self.sheets.sort_by_key(|sheet| sheet.first_id);
        if let Some(pair) = self.sheets.windows(2).find(|pair| pair[1].first_id <= pair[0].last_id) {
            return Err(format!("Overlapping sprite ranges in {} and {}", pair[0].file, pair[1].file));
        }

        let mut next_tile = 1u32;
        for sheet in &mut self.sheets {
            sheet.first_tile = next_tile;
            next_tile += sheet.sprite_count() * sheet.tiles_per_sprite();
        }
        self.tile_count = next_tile - 1;
        Ok(())
    }

    pub fn tile_count(&self) -> u32 {
        self.tile_count
    }

    pub fn next_sprite_id(&self) -> u32 {
        self.sheets.last().map_or(0, |sheet| sheet.last_id + 1)
    }

    pub fn sprite_with_tiles(&self, tiles: &[u32], size: (u8, u8)) -> Option<u32> {
        let &first = tiles.first()?;
        let after = self.sheets.partition_point(|sheet| sheet.first_tile <= first);
        let sheet = &self.sheets[after.checked_sub(1)?];
        let sequential = tiles.iter().enumerate().all(|(offset, &tile)| tile == first + offset as u32);
        let aligned = first != 0 && first < sheet.end_tile() && (first - sheet.first_tile) % sheet.tiles_per_sprite() == 0;
        (sequential && aligned && (sheet.width, sheet.height) == size)
            .then(|| sheet.first_id + (first - sheet.first_tile) / sheet.tiles_per_sprite())
    }

    pub fn sheets_with_tiles<'a>(&'a self, tile_ids: &'a [u32]) -> impl Iterator<Item = (&'a Sheet, Vec<(u32, (usize, usize))>)> {
        self.sheets.iter().filter_map(move |sheet| {
            let cells: Vec<_> = tile_ids
                .iter()
                .filter(|&&id| id >= sheet.first_tile && id < sheet.end_tile())
                .map(|&id| (id, sheet.tile_cell(id)))
                .collect();
            (!cells.is_empty()).then_some((sheet, cells))
        })
    }

    pub fn locate(&self, sprite_id: u32) -> Option<SpriteTiles> {
        let after = self.sheets.partition_point(|sheet| sheet.first_id <= sprite_id);
        let sheet = &self.sheets[after.checked_sub(1)?];
        (sprite_id <= sheet.last_id).then(|| SpriteTiles {
            first_tile: sheet.first_tile + (sprite_id - sheet.first_id) * sheet.tiles_per_sprite(),
            width: sheet.width,
            height: sheet.height,
        })
    }
}

fn lzma_stream(file: &[u8]) -> Result<&[u8], String> {
    let start = file.iter().position(|&b| b != 0).ok_or("empty sprite sheet")?;
    let after_magic = file[start..].strip_prefix(&SHEET_MAGIC).ok_or("not a client sprite sheet")?;
    let size_end = after_magic.iter().position(|&b| b & 0x80 == 0).ok_or("truncated sprite sheet")?;
    Ok(&after_magic[size_end + 1..])
}

pub fn decode_sheet(file: &[u8]) -> Result<Vec<u8>, String> {
    let stream = lzma_stream(file)?;
    let (&properties, _) = stream.split_first().ok_or("truncated sprite sheet")?;
    let data = stream.get(LZMA_HEADER_SIZE..).ok_or("truncated sprite sheet")?;
    let mut bitmap = Vec::with_capacity(BITMAP_SIZE + 1);
    LzmaReader::new_with_props(data, u64::MAX, properties, LZMA_DICTIONARY, None)
        .and_then(|reader| reader.take(BITMAP_SIZE_LIMIT).read_to_end(&mut bitmap))
        .map_err(|e| format!("LZMA error: {}", e))?;
    bitmap_to_rgba(&bitmap)
}

fn bitmap_header() -> [u8; BITMAP_HEADER_SIZE] {
    let mut header = [0u8; BITMAP_HEADER_SIZE];
    header[..2].copy_from_slice(b"BM");
    header[26] = 1;
    header[28] = 32;
    header[30] = 3;
    let fields = [
        (2, BITMAP_SIZE as u32),
        (10, BITMAP_HEADER_SIZE as u32),
        (14, BITMAP_HEADER_SIZE as u32 - 14),
        (18, SHEET_SIZE as u32),
        (22, SHEET_SIZE as u32),
        (54, 0x00FF_0000),
        (58, 0x0000_FF00),
        (62, 0x0000_00FF),
        (66, 0xFF00_0000),
    ];
    for (at, value) in fields {
        header[at..at + 4].copy_from_slice(&value.to_le_bytes());
    }
    header
}

fn rgba_to_bitmap(rgba: &[u8]) -> Vec<u8> {
    let mut bitmap = Vec::with_capacity(BITMAP_SIZE);
    bitmap.extend_from_slice(&bitmap_header());
    for row in rgba.chunks_exact(SHEET_SIZE * 4).rev() {
        for pixel in row.chunks_exact(4) {
            let [b, g, r] = match [pixel[2], pixel[1], pixel[0]] {
                _ if pixel[3] == 0 => TRANSPARENT_BGR,
                TRANSPARENT_BGR => NEAREST_VISIBLE_BGR,
                color => color,
            };
            bitmap.extend_from_slice(&[b, g, r, pixel[3]]);
        }
    }
    bitmap
}

pub fn encode_sheet(rgba: &[u8]) -> Result<Vec<u8>, String> {
    let compress_error = |e: std::io::Error| format!("Failed to compress a sprite sheet: {}", e);
    let options = LzmaOptions { dict_size: LZMA_DICTIONARY, ..LzmaOptions::with_preset(LZMA_PRESET) };
    let mut writer = LzmaWriter::new_no_header(Vec::new(), &options, true).map_err(compress_error)?;
    writer.write_all(&rgba_to_bitmap(rgba)).map_err(compress_error)?;
    let data = writer.finish().map_err(compress_error)?;

    let mut size = Vec::new();
    let mut remaining = data.len() + LZMA_HEADER_SIZE;
    while remaining >= 0x80 {
        size.push(remaining as u8 | 0x80);
        remaining >>= 7;
    }
    size.push(remaining as u8);

    let mut file = vec![0u8; SHEET_HEADER_SIZE - SHEET_MAGIC.len() - size.len()];
    file.extend_from_slice(&SHEET_MAGIC);
    file.extend_from_slice(&size);
    file.push(LZMA_PROPERTIES);
    file.extend_from_slice(&LZMA_CLIENT_DICTIONARY.to_le_bytes());
    file.extend_from_slice(&(data.len() as u64).to_le_bytes());
    file.extend_from_slice(&data);
    Ok(file)
}

pub fn blank_sheet() -> Vec<u8> {
    vec![0u8; SHEET_SIZE * SHEET_SIZE * 4]
}

pub fn paint_tile(sheet: &mut [u8], (column, row): (usize, usize), tile: Option<&[u8]>) {
    for y in 0..TILE_SIZE {
        let start = ((row * TILE_SIZE + y) * SHEET_SIZE + column * TILE_SIZE) * 4;
        let target = &mut sheet[start..start + TILE_SIZE * 4];
        match tile {
            Some(pixels) => target.copy_from_slice(&pixels[y * TILE_SIZE * 4..(y + 1) * TILE_SIZE * 4]),
            None => target.fill(0),
        }
    }
}

fn bitmap_to_rgba(bitmap: &[u8]) -> Result<Vec<u8>, String> {
    let read_i32 = |at: usize| -> Result<i32, String> {
        let bytes = bitmap.get(at..at + 4).ok_or("truncated bitmap header")?;
        Ok(i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    };
    let pixels_at = read_i32(10)? as usize;
    let (width, height) = (read_i32(18)?, read_i32(22)?);
    let bits_per_pixel = read_i32(26)? >> 16;
    let side = SHEET_SIZE as i32;
    if !bitmap.starts_with(b"BM") || width != side || height.abs() != side || bits_per_pixel != 32 {
        return Err(format!("unsupported bitmap ({}x{}, {} bpp)", width, height, bits_per_pixel));
    }

    let row_bytes = SHEET_SIZE * 4;
    let pixels = bitmap.get(pixels_at..).and_then(|p| p.get(..row_bytes * SHEET_SIZE)).ok_or("truncated bitmap")?;
    let mut rgba = vec![0u8; pixels.len()];
    for (y, source) in pixels.chunks_exact(row_bytes).enumerate() {
        let row = if height > 0 { SHEET_SIZE - 1 - y } else { y };
        let target = &mut rgba[row * row_bytes..(row + 1) * row_bytes];
        for (out, bgra) in target.chunks_exact_mut(4).zip(source.chunks_exact(4)) {
            if bgra[3] != 0 && bgra[..3] != TRANSPARENT_BGR {
                out.copy_from_slice(&[bgra[2], bgra[1], bgra[0], bgra[3]]);
            }
        }
    }
    Ok(rgba)
}

fn extract_tile(rgba: &[u8], column: usize, row: usize) -> Vec<u8> {
    let mut tile = Vec::with_capacity(TILE_SIZE * TILE_SIZE * 4);
    for y in 0..TILE_SIZE {
        let start = ((row * TILE_SIZE + y) * SHEET_SIZE + column * TILE_SIZE) * 4;
        tile.extend_from_slice(&rgba[start..start + TILE_SIZE * 4]);
    }
    tile
}

fn compress_sheet_tiles(rgba: &[u8], sheet: &Sheet) -> Vec<Vec<u8>> {
    (sheet.first_tile..sheet.end_tile())
        .map(|tile_id| {
            let (column, row) = sheet.tile_cell(tile_id);
            let tile = extract_tile(rgba, column, row);
            let is_empty = tile.iter().all(|&b| b == 0);
            if is_empty { Vec::new() } else { compress_to_rle(&tile, true) }
        })
        .collect()
}

pub fn cache_key(dir: &Path, layout: &SpriteLayout) -> Result<String, String> {
    let mut hasher = Sha1::new();
    hasher.update(CONVERSION_REVISION.to_le_bytes());
    for sheet in &layout.sheets {
        let path = dir.join(&sheet.file);
        let metadata = fs::metadata(&path).map_err(|e| format!("Missing sprite sheet {}: {}", path.display(), e))?;
        let modified = metadata.modified().ok().and_then(|m| m.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
        hasher.update(sheet.file.as_bytes());
        hasher.update([sheet.width, sheet.height]);
        hasher.update(sheet.first_id.to_le_bytes());
        hasher.update(sheet.last_id.to_le_bytes());
        hasher.update(metadata.len().to_le_bytes());
        hasher.update(modified.as_nanos().to_le_bytes());
    }
    Ok(hasher.finalize().iter().map(|b| format!("{:02x}", b)).collect())
}

fn write_converted_spr(
    dir: &Path,
    layout: &SpriteLayout,
    output: &mut (impl Write + Seek),
    on_progress: &impl Fn(usize, usize),
) -> Result<(), String> {
    let write_error = |e: std::io::Error| format!("Failed to write the sprite cache: {}", e);
    let mut addresses: Vec<u8> = Vec::with_capacity(layout.tile_count as usize * 4);
    let mut position = SPR_HEADER_SIZE + layout.tile_count as u64 * 4;

    output.write_all(&0u32.to_le_bytes()).map_err(write_error)?;
    output.write_all(&layout.tile_count.to_le_bytes()).map_err(write_error)?;
    output.write_all(&vec![0u8; layout.tile_count as usize * 4]).map_err(write_error)?;

    let mut converted = 0;
    for batch in layout.sheets.chunks(SHEETS_PER_BATCH) {
        let batch_tiles = batch
            .par_iter()
            .map(|sheet| {
                let file = fs::read(dir.join(&sheet.file)).map_err(|e| format!("Failed to read {}: {}", sheet.file, e))?;
                let rgba = decode_sheet(&file).map_err(|e| format!("Failed to decode {}: {}", sheet.file, e))?;
                Ok(compress_sheet_tiles(&rgba, sheet))
            })
            .collect::<Result<Vec<_>, String>>()?;

        for tile in batch_tiles.iter().flatten() {
            if tile.is_empty() {
                addresses.extend_from_slice(&0u32.to_le_bytes());
                continue;
            }
            let address = u32::try_from(position).map_err(|_| "The converted sprites exceed 4 GB".to_string())?;
            addresses.extend_from_slice(&address.to_le_bytes());
            output.write_all(&SPR_COLOR_KEY).map_err(write_error)?;
            output.write_all(&(tile.len() as u16).to_le_bytes()).map_err(write_error)?;
            output.write_all(tile).map_err(write_error)?;
            position += (SPR_COLOR_KEY.len() + 2 + tile.len()) as u64;
        }
        converted += batch.len();
        on_progress(converted, layout.sheets.len());
    }

    output.seek(SeekFrom::Start(SPR_HEADER_SIZE)).map_err(write_error)?;
    output.write_all(&addresses).map_err(write_error)?;
    output.flush().map_err(write_error)
}

fn prune_cache(cache_dir: &Path, current: &Path) {
    let Ok(entries) = fs::read_dir(cache_dir) else { return };
    let mut others: Vec<_> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path != current && path.extension().is_some_and(|ext| ext == "spr"))
        .filter_map(|path| Some((fs::metadata(&path).ok()?.modified().ok()?, path)))
        .collect();
    others.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in others.into_iter().skip(MAX_CACHED_CLIENTS - 1) {
        let _ = fs::remove_file(path);
    }
}

pub fn ensure_converted_spr(
    dir: &Path,
    layout: &SpriteLayout,
    cache_dir: &Path,
    on_progress: impl Fn(usize, usize),
) -> Result<PathBuf, String> {
    let cached = cache_dir.join(format!("{}.spr", cache_key(dir, layout)?));
    if cached.is_file() {
        return Ok(cached);
    }

    fs::create_dir_all(cache_dir).map_err(|e| format!("Failed to create the sprite cache folder: {}", e))?;
    let mut temp =
        tempfile::NamedTempFile::new_in(cache_dir).map_err(|e| format!("Failed to create the sprite cache: {}", e))?;
    write_converted_spr(dir, layout, &mut BufWriter::with_capacity(1 << 20, temp.as_file_mut()), &on_progress)?;
    if let Err(e) = temp.persist(&cached) {
        if !cached.is_file() {
            return Err(format!("Failed to save the sprite cache: {}", e));
        }
    }
    prune_cache(cache_dir, &cached);
    Ok(cached)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spr_manager::{decompress_to_rgba, SprManager};

    fn sheet_file(paint: impl Fn(usize, usize) -> [u8; 4]) -> Vec<u8> {
        let mut rgba = blank_sheet();
        for (index, pixel) in rgba.chunks_exact_mut(4).enumerate() {
            pixel.copy_from_slice(&paint(index % SHEET_SIZE, index / SHEET_SIZE));
        }
        encode_sheet(&rgba).unwrap()
    }

    #[test]
    fn encoded_sheet_has_the_client_header_and_survives_decoding() {
        let paint = |x: usize, y: usize| match x {
            0..100 => [x as u8, y as u8, 7, 255],
            100 => [255, 0, 255, 255],
            _ => [0; 4],
        };
        let file = sheet_file(paint);
        assert_eq!(file[SHEET_HEADER_SIZE..SHEET_HEADER_SIZE + 5], [0x5D, 0, 0, 0, 2]);
        assert_eq!(file[SHEET_HEADER_SIZE + 5..][..8], ((file.len() - 45) as u64).to_le_bytes());

        let rgba = decode_sheet(&file).unwrap();
        let at = |x: usize, y: usize| rgba[(y * SHEET_SIZE + x) * 4..][..4].to_vec();
        assert_eq!((at(3, 5), at(99, 383), at(200, 5)), (vec![3, 5, 7, 255], vec![99, 127, 7, 255], vec![0; 4]));
        assert_eq!(at(100, 5), [254, 0, 255, 255]);
    }

    #[test]
    fn color_key_pixels_of_a_sheet_are_transparent() {
        let mut bitmap = rgba_to_bitmap(&blank_sheet());
        let last_row = BITMAP_SIZE - SHEET_SIZE * 4;
        bitmap[last_row..last_row + 8].copy_from_slice(&[255, 0, 255, 255, 1, 2, 3, 255]);
        assert_eq!(bitmap_to_rgba(&bitmap).unwrap()[..8], [0, 0, 0, 0, 3, 2, 1, 255]);
    }

    #[test]
    fn sprites_are_found_by_their_tiles_and_sizes_fall_back_to_the_next_type() {
        let mut layout = SpriteLayout::default();
        layout.add_sheet("a".into(), 0, 0, 143).unwrap();
        layout.add_sheet("b".into(), 3, 144, 179).unwrap();
        layout.assign_tile_ids().unwrap();
        assert_eq!(layout.sprite_with_tiles(&[149, 150, 151, 152], (2, 2)), Some(145));
        assert_eq!(layout.sprite_with_tiles(&[150, 151, 152, 153], (2, 2)), None);
        assert_eq!(layout.sprite_with_tiles(&[1], (1, 1)), Some(0));
        assert_eq!(layout.next_sprite_id(), 180);

        assert_eq!(sprite_type_for(2, 1), Some((2, (2, 1))));
        assert_eq!(sprite_type_for(5, 1).map(|(_, size)| size), Some((6, 1)));
        assert_eq!(sprite_type_for(13, 1), None);
    }

    #[test]
    fn sprite_types_map_to_tile_sizes() {
        let expected = [(0, (1, 1)), (1, (1, 2)), (2, (2, 1)), (3, (2, 2)), (7, (1, 12)), (8, (2, 3)), (12, (3, 1)), (28, (6, 6)), (35, (12, 12))];
        for (sprite_type, tiles) in expected {
            assert_eq!(sprite_type_tiles(sprite_type), Some(tiles), "type {}", sprite_type);
        }
        assert_eq!(sprite_type_tiles(36), None);
    }

    #[test]
    fn sprite_ids_resolve_to_contiguous_tiles() {
        let mut layout = SpriteLayout::default();
        layout.add_sheet("b".into(), 3, 144, 179).unwrap();
        layout.add_sheet("a".into(), 0, 0, 143).unwrap();
        layout.assign_tile_ids().unwrap();

        assert_eq!(layout.locate(0), Some(SpriteTiles { first_tile: 1, width: 1, height: 1 }));
        assert_eq!(layout.locate(145), Some(SpriteTiles { first_tile: 149, width: 2, height: 2 }));
        assert_eq!(layout.locate(180), None);
        assert_eq!(layout.tile_count(), 144 + 36 * 4);
        assert!(SpriteLayout::default().add_sheet("c".into(), 3, 0, 36).is_err());
    }

    #[test]
    fn converted_sheet_keeps_pixels_and_tile_order() {
        let dir = tempfile::tempdir().unwrap();
        let paint = |x: usize, y: usize| match (x / 32, y / 32) {
            (2, 0) => [10, 0, 0, 255],
            (3, 0) => [20, 0, 0, 255],
            (2, 1) => [30, 0, 0, 128],
            _ => [255, 0, 255, 0],
        };
        fs::write(dir.path().join("s.lzma"), sheet_file(paint)).unwrap();
        let mut layout = SpriteLayout::default();
        layout.add_sheet("s.lzma".into(), 3, 0, 35).unwrap();
        layout.assign_tile_ids().unwrap();

        let cache = dir.path().join("cache");
        let spr = ensure_converted_spr(dir.path(), &layout, &cache, |_, _| {}).unwrap();
        assert_eq!(ensure_converted_spr(dir.path(), &layout, &cache, |_, _| panic!("cache miss")).unwrap(), spr);

        let path = spr.to_str().unwrap().to_string();
        let mut manager = SprManager::new();
        assert_eq!(manager.open_file(path.clone(), true).unwrap().sprite_count, 144);

        let first_tile = layout.locate(1).unwrap().first_tile;
        let tiles = manager.read_sprites_list(&path, (first_tile..first_tile + 4).collect()).unwrap();
        let first_pixel = |i: usize| decompress_to_rgba(&tiles[i].compressed_pixels, true)[..4].to_vec();
        assert!(tiles[0].is_empty);
        assert_eq!(first_pixel(1), [30, 0, 0, 128]);
        assert_eq!(first_pixel(2), [20, 0, 0, 255]);
        assert_eq!(first_pixel(3), [10, 0, 0, 255]);
    }
}
