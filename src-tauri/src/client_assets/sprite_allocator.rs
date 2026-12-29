use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::Path;

use rayon::prelude::*;
use sha1::{Digest, Sha1};

use super::sheets::{blank_sheet, encode_sheet, paint_tile, sheet_cell, sprite_type_for, sprites_per_sheet, SpriteLayout};
use super::tiles::{TileFacts, TileSource};

#[derive(Clone, Copy)]
pub enum SpriteRef {
    Existing(u32),
    New { sprite_type: u32, index: u32 },
}

struct NewSprites {
    size: (u8, u8),
    tiles: Vec<Vec<u32>>,
}

pub struct SpriteAllocator<'a> {
    layout: &'a SpriteLayout,
    facts: &'a HashMap<u32, TileFacts>,
    new_sprites: BTreeMap<u32, NewSprites>,
    known: HashMap<(u32, Vec<u32>), u32>,
}

pub struct SheetEntry {
    pub file: String,
    pub sprite_type: u32,
    pub first_id: u32,
    pub last_id: u32,
}

pub fn write_sheet(dir: &Path, rgba: &[u8]) -> Result<String, String> {
    let content = encode_sheet(rgba)?;
    let hash: String = Sha1::digest(&content).iter().map(|b| format!("{:02x}", b)).collect();
    let file = format!("sprites-{}.bmp.lzma", hash);
    fs::write(dir.join(&file), content).map_err(|e| format!("Failed to write {}: {}", file, e))?;
    Ok(file)
}

impl<'a> SpriteAllocator<'a> {
    pub fn new(layout: &'a SpriteLayout, facts: &'a HashMap<u32, TileFacts>) -> Self {
        Self { layout, facts, new_sprites: BTreeMap::new(), known: HashMap::new() }
    }

    pub fn allocate(&mut self, tiles: &[u32], (width, height): (u8, u8)) -> Result<SpriteRef, String> {
        if let Some(id) = self.layout.sprite_with_tiles(tiles, (width, height)) {
            return Ok(SpriteRef::Existing(id));
        }

        let (sprite_type, size) = sprite_type_for(width, height)
            .ok_or_else(|| format!("sprites of {}x{} tiles do not fit in a sheet (maximum 12x12)", width, height))?;
        let mut cell = vec![0u32; size.0 as usize * size.1 as usize];
        for (index, id) in tiles.iter().enumerate() {
            let (w, h) = (index % width as usize, index / width as usize);
            cell[h * size.0 as usize + w] = self.facts.get(id).map_or(0, |facts| facts.canonical);
        }

        let sprites = self.new_sprites.entry(sprite_type).or_insert_with(|| NewSprites { size, tiles: Vec::new() });
        let next = sprites.tiles.len() as u32;
        let index = *self.known.entry((sprite_type, cell)).or_insert_with_key(|(_, cell)| {
            sprites.tiles.push(cell.clone());
            next
        });
        Ok(SpriteRef::New { sprite_type, index })
    }

    pub fn first_ids(&self) -> HashMap<u32, u32> {
        let mut next_id = self.layout.next_sprite_id();
        let mut first_ids = HashMap::new();
        for (&sprite_type, sprites) in &self.new_sprites {
            first_ids.insert(sprite_type, next_id);
            next_id += sprites.tiles.len() as u32;
        }
        first_ids
    }

    pub fn write_sheets(
        &self,
        dir: &Path,
        source: &TileSource,
        on_progress: impl Fn(usize, usize) + Sync,
    ) -> Result<Vec<SheetEntry>, String> {
        let first_ids = self.first_ids();
        let sheets: Vec<(u32, (u8, u8), u32, &[Vec<u32>])> = self
            .new_sprites
            .iter()
            .flat_map(|(&sprite_type, sprites)| {
                let capacity = sprites_per_sheet(sprites.size);
                let first_id = first_ids[&sprite_type];
                sprites.tiles.chunks(capacity).enumerate().map(move |(index, sprites_in_sheet)| {
                    (sprite_type, sprites.size, first_id + (index * capacity) as u32, sprites_in_sheet)
                })
            })
            .collect();

        let written = std::sync::atomic::AtomicUsize::new(0);
        sheets
            .par_iter()
            .map(|&(sprite_type, size, first_id, sprites)| {
                let mut rgba = blank_sheet();
                for (sprite, tiles) in sprites.iter().enumerate() {
                    for (tile, &id) in tiles.iter().enumerate().filter(|(_, &id)| id != 0) {
                        let pixels = source.rgba(id)?;
                        paint_tile(&mut rgba, sheet_cell(size, sprite as u32, tile as u32), pixels.as_deref());
                    }
                }
                let file = write_sheet(dir, &rgba)?;
                on_progress(written.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, sheets.len());
                Ok(SheetEntry { file, sprite_type, first_id, last_id: first_id + sprites.len() as u32 - 1 })
            })
            .collect()
    }
}

pub fn resolve(sprite: SpriteRef, first_ids: &HashMap<u32, u32>) -> u32 {
    match sprite {
        SpriteRef::Existing(id) => id,
        SpriteRef::New { sprite_type, index } => first_ids[&sprite_type] + index,
    }
}
