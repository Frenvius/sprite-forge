use std::collections::HashMap;

use rayon::prelude::*;
use sha1::{Digest, Sha1};

use crate::optimizer::PixelHash;
use crate::spr_manager::{decompress_to_rgba, SprFileReader};
use crate::spr_writer::SpriteWrite;

const TILE_SIDE: usize = 32;

pub struct TileSource<'a> {
    reader: SprFileReader,
    transparent: bool,
    modified: HashMap<u32, &'a SpriteWrite>,
}

impl<'a> TileSource<'a> {
    pub fn open(path: &str, extended: bool, transparent: bool, modified: &'a [SpriteWrite]) -> Result<Self, String> {
        Ok(Self {
            reader: SprFileReader::open(path, extended)?,
            transparent,
            modified: modified.iter().map(|sprite| (sprite.id, sprite)).collect(),
        })
    }

    pub fn edited_tiles(&self) -> Result<Vec<u32>, String> {
        let mut edited = self
            .modified
            .par_iter()
            .filter(|(&id, _)| id != 0)
            .map(|(&id, _)| Ok((id, self.rgba(id)? != self.stored_rgba(id)?)))
            .collect::<Result<Vec<_>, String>>()?;
        edited.retain(|(_, changed)| *changed);
        Ok(edited.into_iter().map(|(id, _)| id).collect())
    }

    fn stored_rgba(&self, id: u32) -> Result<Option<Vec<u8>>, String> {
        if id == 0 || id > self.reader.get_header().sprite_count {
            return Ok(None);
        }
        let sprite = self.reader.read_sprite(id)?;
        Ok((!sprite.is_empty).then(|| decompress_to_rgba(&sprite.compressed_pixels, self.transparent)))
    }

    pub fn rgba(&self, id: u32) -> Result<Option<Vec<u8>>, String> {
        match self.modified.get(&id) {
            Some(sprite) => Ok((!sprite.is_empty).then(|| decompress_to_rgba(&sprite.compressed_pixels, self.transparent))),
            None => self.stored_rgba(id),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bounds {
    pub left: u32,
    pub top: u32,
    pub right: u32,
    pub bottom: u32,
}

impl Bounds {
    pub fn union(self, other: Self) -> Self {
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    pub fn moved(self, x: u32, y: u32) -> Self {
        Self { left: self.left + x, top: self.top + y, right: self.right + x, bottom: self.bottom + y }
    }
}

#[derive(Clone, Copy)]
pub struct TileFacts {
    pub canonical: u32,
    pub opaque: bool,
    pub bounds: Bounds,
}

fn visible_bounds(rgba: &[u8]) -> Option<Bounds> {
    rgba.chunks_exact(4)
        .enumerate()
        .filter(|(_, pixel)| pixel[3] != 0)
        .map(|(index, _)| {
            let (x, y) = ((index % TILE_SIDE) as u32, (index / TILE_SIDE) as u32);
            Bounds { left: x, top: y, right: x + 1, bottom: y + 1 }
        })
        .reduce(Bounds::union)
}

pub fn inspect_tiles(source: &TileSource, ids: &[u32]) -> Result<HashMap<u32, TileFacts>, String> {
    let inspected = ids
        .par_iter()
        .map(|&id| {
            let Some(rgba) = source.rgba(id)? else { return Ok(None) };
            let Some(bounds) = visible_bounds(&rgba) else { return Ok(None) };
            let opaque = rgba.chunks_exact(4).all(|pixel| pixel[3] != 0);
            Ok(Some((id, PixelHash::from(Sha1::digest(&rgba)), bounds, opaque)))
        })
        .collect::<Result<Vec<_>, String>>()?;

    let mut first_by_hash: HashMap<PixelHash, u32> = HashMap::with_capacity(ids.len());
    Ok(inspected
        .into_iter()
        .flatten()
        .map(|(id, hash, bounds, opaque)| {
            let canonical = *first_by_hash.entry(hash).or_insert(id);
            (id, TileFacts { canonical, opaque, bounds })
        })
        .collect())
}
