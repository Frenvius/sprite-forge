use serde::Deserialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufReader, Write, Read, Seek, SeekFrom};

use crate::file_store::replace_file;
use crate::spr_manager::detect_color_prefix;

const COLOR_PREFIX: [u8; 3] = [0xFF, 0x00, 0xFF];

#[derive(Clone, Copy)]
pub struct SprFormat {
    pub signature: u32,
    pub extended: bool,
    pub skip_colorkey: bool,
}

fn color_prefix(present: bool) -> &'static [u8] {
    if present {
        &COLOR_PREFIX
    } else {
        &[]
    }
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SpriteWrite {
    pub id: u32,
    pub is_empty: bool,
    #[serde(with = "serde_bytes")]
    pub compressed_pixels: Vec<u8>,
}

fn sprite_address(position: u64) -> Result<u32, String> {
    u32::try_from(position).map_err(|_| "The SPR file would exceed the 4 GB limit of the format".to_string())
}

pub fn write_spr_file(path: &str, format: SprFormat, sprites: Vec<SpriteWrite>) -> Result<(), String> {
    replace_file(path, |file| write_sprites(file, format, sprites))
}

fn write_sprites(file: &mut (impl Write + Seek), format: SprFormat, sprites: Vec<SpriteWrite>) -> Result<(), String> {
    let SprFormat { signature, extended, skip_colorkey } = format;
    let prefix = color_prefix(skip_colorkey);
    let sprite_count = sprites.len() as u32;
    let header_size = if extended { 8 } else { 6 };

    file.write_all(&signature.to_le_bytes())
        .map_err(|e| format!("Failed to write signature: {}", e))?;

    if extended {
        file.write_all(&sprite_count.to_le_bytes())
            .map_err(|e| format!("Failed to write sprite count: {}", e))?;
    } else {
        if sprite_count > 0xFFFE {
            return Err("Sprite count exceeds non-extended format limit (65534); 0xFFFF is reserved".to_string());
        }
        file.write_all(&(sprite_count as u16).to_le_bytes())
            .map_err(|e| format!("Failed to write sprite count: {}", e))?;
    }

    let address_table_size = sprite_count * 4;
    let data_start = header_size + address_table_size as u64;

    let zero_addresses = vec![0u8; address_table_size as usize];
    file.write_all(&zero_addresses)
        .map_err(|e| format!("Failed to write address table placeholder: {}", e))?;

    let mut addresses = Vec::with_capacity(sprite_count as usize);
    let mut current_position = data_start;

    for sprite in sprites {
        if sprite.is_empty {
            addresses.push(0u32);
        } else {
            addresses.push(sprite_address(current_position)?);

            file.write_all(prefix)
                .map_err(|e| format!("Failed to write sprite RGB header: {}", e))?;

            let length = sprite.compressed_pixels.len();
            if length > 0xFFFF {
                return Err(format!("Sprite {} data too large ({})", sprite.id, length));
            }
            file.write_all(&(length as u16).to_le_bytes())
                .map_err(|e| format!("Failed to write sprite length: {}", e))?;

            file.write_all(&sprite.compressed_pixels)
                .map_err(|e| format!("Failed to write sprite data: {}", e))?;

            current_position += (prefix.len() + 2 + length) as u64;
        }
    }

    file.seek(SeekFrom::Start(header_size))
        .map_err(|e| format!("Failed to seek to address table: {}", e))?;

    for address in addresses {
        file.write_all(&address.to_le_bytes())
            .map_err(|e| format!("Failed to write sprite address: {}", e))?;
    }

    Ok(())
}

pub fn update_sprites_in_spr(
    path: &str,
    extended: bool,
    sprites: Vec<SpriteWrite>,
    sprites_count: u32,
) -> Result<(), String> {
    let prefix = color_prefix(detect_color_prefix(path, extended)?);
    let mut file = File::options()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|e| format!("Failed to open SPR file: {}", e))?;

    let header_size = if extended { 8 } else { 6 };

    file.seek(SeekFrom::Start(0))
        .map_err(|e| format!("Failed to seek to header: {}", e))?;

    let mut sig_buf = [0u8; 4];
    file.read_exact(&mut sig_buf)
        .map_err(|e| format!("Failed to read signature: {}", e))?;
    let _signature = u32::from_le_bytes(sig_buf);

    let existing_sprite_count = if extended {
        let mut count_buf = [0u8; 4];
        file.read_exact(&mut count_buf)
            .map_err(|e| format!("Failed to read sprite count: {}", e))?;
        u32::from_le_bytes(count_buf)
    } else {
        let mut count_buf = [0u8; 2];
        file.read_exact(&mut count_buf)
            .map_err(|e| format!("Failed to read sprite count: {}", e))?;
        u16::from_le_bytes(count_buf) as u32
    };

    if sprites_count != existing_sprite_count {
        return Err(format!(
            "FULL_REWRITE_REQUIRED: Sprite count changed from {} to {}. In-place update not safe.",
            existing_sprite_count,
            sprites_count
        ));
    }

    file.seek(SeekFrom::Start(header_size))
        .map_err(|e| format!("Failed to seek to address table: {}", e))?;

    let mut address_table = vec![0u8; (existing_sprite_count * 4) as usize];
    file.read_exact(&mut address_table)
        .map_err(|e| format!("Failed to read address table: {}", e))?;

    let file_end = file.seek(SeekFrom::End(0))
        .map_err(|e| format!("Failed to seek to end: {}", e))?;

    let mut sprites_to_update: HashMap<u32, &SpriteWrite> = HashMap::new();

    for sprite in &sprites {
        if sprite.id == 0 {
            return Err("Sprite ID cannot be 0".to_string());
        }
        sprites_to_update.insert(sprite.id, sprite);
    }

    let mut updated_addresses: HashMap<u32, u32> = HashMap::new();
    let mut current_write_position = file_end;

    for (&sprite_id, sprite_data) in &sprites_to_update {
        if sprite_id > sprites_count {
            continue;
        }

        if sprite_data.is_empty {
            updated_addresses.insert(sprite_id, 0);
        } else {
            file.seek(SeekFrom::Start(current_write_position))
                .map_err(|e| format!("Failed to seek to write position: {}", e))?;

            file.write_all(prefix)
                .map_err(|e| format!("Failed to write sprite RGB header: {}", e))?;

            let length = sprite_data.compressed_pixels.len();
            if length > 0xFFFF {
                return Err(format!("Sprite {} data too large", sprite_id));
            }
            file.write_all(&(length as u16).to_le_bytes())
                .map_err(|e| format!("Failed to write sprite length: {}", e))?;

            file.write_all(&sprite_data.compressed_pixels)
                .map_err(|e| format!("Failed to write sprite data: {}", e))?;

            updated_addresses.insert(sprite_id, sprite_address(current_write_position)?);
            current_write_position += (prefix.len() + 2 + length) as u64;
        }
    }

    file.sync_data()
        .map_err(|e| format!("Failed to save sprite data: {}", e))?;

    for (sprite_id, new_address) in updated_addresses {
        let address_offset = header_size + ((sprite_id - 1) * 4) as u64;

        file.seek(SeekFrom::Start(address_offset))
            .map_err(|e| format!("Failed to seek to address entry: {}", e))?;

        file.write_all(&new_address.to_le_bytes())
            .map_err(|e| format!("Failed to write sprite address: {}", e))?;
    }

    file.sync_data()
        .map_err(|e| format!("Failed to flush SPR file: {}", e))?;

    Ok(())
}

struct CopySource {
    file: BufReader<File>,
    addresses: Vec<u32>,
    len: u64,
    skip_colorkey: bool,
}

fn open_copy_source(path: &str, extended: bool) -> Result<CopySource, String> {
    let mut file = BufReader::new(File::open(path).map_err(|e| format!("Failed to open source SPR file: {}", e))?);
    let skip_colorkey = detect_color_prefix(path, extended)?;

    let mut sig_buf = [0u8; 4];
    file.read_exact(&mut sig_buf)
        .map_err(|e| format!("Failed to read source signature: {}", e))?;

    let sprite_count = if extended {
        let mut count_buf = [0u8; 4];
        file.read_exact(&mut count_buf)
            .map_err(|e| format!("Failed to read sprite count: {}", e))?;
        u32::from_le_bytes(count_buf)
    } else {
        let mut count_buf = [0u8; 2];
        file.read_exact(&mut count_buf)
            .map_err(|e| format!("Failed to read sprite count: {}", e))?;
        u16::from_le_bytes(count_buf) as u32
    };

    let mut addresses = Vec::new();
    for _ in 0..sprite_count {
        let mut addr_buf = [0u8; 4];
        file.read_exact(&mut addr_buf)
            .map_err(|e| format!("Failed to read address: {}", e))?;
        addresses.push(u32::from_le_bytes(addr_buf));
    }

    let len = file
        .get_ref()
        .metadata()
        .map_err(|e| format!("Failed to stat source SPR file: {}", e))?
        .len();

    Ok(CopySource { file, addresses, len, skip_colorkey })
}

pub fn copy_spr_with_modifications(
    source_path: &str,
    dest_path: &str,
    extended: bool,
    signature: u32,
    target_count: u32,
    modifications: Vec<SpriteWrite>,
) -> Result<(), String> {
    let header_size = if extended { 8 } else { 6 };
    let mut source = if source_path.is_empty() { None } else { Some(open_copy_source(source_path, extended)?) };
    let sprite_count = source.as_ref().map_or(0, |source| source.addresses.len() as u32);
    let source_len = source.as_ref().map_or(0, |source| source.len);
    let prefix = color_prefix(source.as_ref().map_or(true, |source| source.skip_colorkey));

    let mut mods_map: std::collections::HashMap<u32, &SpriteWrite> = std::collections::HashMap::new();
    for sprite in &modifications {
        mods_map.insert(sprite.id, sprite);
    }

    replace_file(dest_path, move |dest| {
        dest.write_all(&signature.to_le_bytes())
            .map_err(|e| format!("Failed to write signature: {}", e))?;

        if extended {
            dest.write_all(&target_count.to_le_bytes())
                .map_err(|e| format!("Failed to write sprite count: {}", e))?;
        } else {
            if target_count > 0xFFFE {
                return Err("Sprite count exceeds non-extended format limit (65534); 0xFFFF is reserved".to_string());
            }
            dest.write_all(&(target_count as u16).to_le_bytes())
                .map_err(|e| format!("Failed to write sprite count: {}", e))?;
        }

        let address_table_size = target_count * 4;
        let data_start = header_size + address_table_size as u64;
        let zero_addresses = vec![0u8; address_table_size as usize];
        dest.write_all(&zero_addresses)
            .map_err(|e| format!("Failed to write address table placeholder: {}", e))?;

        let mut new_addresses = Vec::with_capacity(target_count as usize);
        let mut current_position = data_start;
        let mut bad_addresses = 0u32;

        for sprite_id in 1..=target_count {
            let source_address = source.as_ref().and_then(|source| source.addresses.get((sprite_id - 1) as usize).copied()).unwrap_or(0);

            if let Some(mod_sprite) = mods_map.get(&sprite_id) {
                if mod_sprite.is_empty {
                    new_addresses.push(0u32);
                } else {
                    new_addresses.push(sprite_address(current_position)?);

                    dest.write_all(prefix)
                        .map_err(|e| format!("Failed to write RGB header: {}", e))?;

                    let length = mod_sprite.compressed_pixels.len();
                    dest.write_all(&(length as u16).to_le_bytes())
                        .map_err(|e| format!("Failed to write sprite length: {}", e))?;

                    dest.write_all(&mod_sprite.compressed_pixels)
                        .map_err(|e| format!("Failed to write sprite data: {}", e))?;

                    current_position += (prefix.len() + 2 + length) as u64;
                }
            } else if let Some(source) = source.as_mut().filter(|_| source_address != 0) {
                if source_address as u64 + prefix.len() as u64 + 2 > source_len {
                    bad_addresses += 1;
                    new_addresses.push(0u32);
                    continue;
                }

                source.file.seek(SeekFrom::Start(source_address as u64))
                    .map_err(|e| format!("Failed to seek to source sprite {}: {}", sprite_id, e))?;

                let mut rgb = vec![0u8; prefix.len()];
                source.file.read_exact(&mut rgb)
                    .map_err(|e| format!("Failed to read RGB header for sprite {} at {}: {}", sprite_id, source_address, e))?;

                let mut len_buf = [0u8; 2];
                source.file.read_exact(&mut len_buf)
                    .map_err(|e| format!("Failed to read length for sprite {} at {}: {}", sprite_id, source_address, e))?;
                let length = u16::from_le_bytes(len_buf) as usize;

                if source_address as u64 + (prefix.len() + 2 + length) as u64 > source_len {
                    bad_addresses += 1;
                    new_addresses.push(0u32);
                    continue;
                }

                let mut data = vec![0u8; length];
                if length > 0 {
                    source.file.read_exact(&mut data)
                        .map_err(|e| format!("Failed to read data for sprite {} at {}: {}", sprite_id, source_address, e))?;
                }

                new_addresses.push(sprite_address(current_position)?);
                dest.write_all(&rgb)
                    .map_err(|e| format!("Failed to write RGB header: {}", e))?;
                dest.write_all(&len_buf)
                    .map_err(|e| format!("Failed to write sprite length: {}", e))?;
                dest.write_all(&data)
                    .map_err(|e| format!("Failed to write sprite data: {}", e))?;

                current_position += (prefix.len() + 2 + length) as u64;
            } else {
                new_addresses.push(0u32);
            }
        }

        if bad_addresses > 0 {
            eprintln!(
                "WARNING: {} source sprite(s) in '{}' had out-of-range/corrupt addresses and were written empty (header claims {} sprites, file is {} bytes)",
                bad_addresses, source_path, sprite_count, source_len
            );
        }

        dest.seek(SeekFrom::Start(header_size))
            .map_err(|e| format!("Failed to seek to address table: {}", e))?;

        for address in new_addresses {
            dest.write_all(&address.to_le_bytes())
                .map_err(|e| format!("Failed to write sprite address: {}", e))?;
        }

        Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::spr_manager::SprFileReader;

    fn sprite(id: u32, seed: u8) -> SpriteWrite {
        SpriteWrite { id, is_empty: false, compressed_pixels: vec![0, 0, 1, 0, seed, 1, 2] }
    }

    fn assert_reads_back(path: &str, skip_colorkey: bool, expected: &[(u32, u8)]) {
        let reader = SprFileReader::open(path, true).unwrap();
        assert_eq!(reader.get_header().skip_colorkey, skip_colorkey);
        for &(id, seed) in expected {
            assert_eq!(reader.read_sprite(id).unwrap().compressed_pixels, sprite(id, seed).compressed_pixels, "sprite {}", id);
        }
    }

    #[test]
    fn both_variants_survive_in_place_updates_and_copies() {
        for skip_colorkey in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("t.spr").to_string_lossy().to_string();
            let copy = dir.path().join("copy.spr").to_string_lossy().to_string();
            let format = SprFormat { signature: 7, extended: true, skip_colorkey };
            write_spr_file(&path, format, (1..=50).map(|id| sprite(id, id as u8)).collect()).unwrap();
            let mut expected: Vec<(u32, u8)> = (1..=50).map(|id| (id, id as u8)).collect();

            update_sprites_in_spr(&path, true, vec![sprite(5, 200)], 50).unwrap();
            expected[4] = (5, 200);
            assert_reads_back(&path, skip_colorkey, &expected);

            copy_spr_with_modifications(&path, &copy, true, 7, 52, vec![sprite(52, 201)]).unwrap();
            expected.push((52, 201));
            assert_reads_back(&copy, skip_colorkey, &expected);
        }
    }

    #[test]
    fn an_empty_source_path_creates_the_file_from_the_modifications() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.spr").to_string_lossy().to_string();

        copy_spr_with_modifications("", &path, true, 7, 3, vec![sprite(1, 1), sprite(3, 3)]).unwrap();

        assert_reads_back(&path, true, &[(1, 1), (3, 3)]);
        assert!(SprFileReader::open(&path, true).unwrap().read_sprite(2).unwrap().is_empty);
    }

    #[test]
    fn a_missing_source_file_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing.spr").to_string_lossy().to_string();
        let path = dir.path().join("new.spr").to_string_lossy().to_string();

        assert!(copy_spr_with_modifications(&missing, &path, true, 7, 1, vec![sprite(1, 1)]).is_err());
        assert!(!std::path::Path::new(&path).exists());
    }
}
