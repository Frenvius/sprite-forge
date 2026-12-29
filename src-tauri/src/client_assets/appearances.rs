use super::details::ClientDetails;
use super::protobuf::{append_numbers, Message};
use super::sheets::SpriteLayout;
use crate::dat_reader::empty_thing;
use crate::dat_writer::{FrameDuration, FrameGroup, ThingType};

#[derive(Default)]
pub struct Appearances {
    pub items: Vec<ThingType>,
    pub outfits: Vec<ThingType>,
    pub effects: Vec<ThingType>,
    pub missiles: Vec<ThingType>,
    pub details: Vec<ClientDetails>,
}

const LOOP_PINGPONG: i32 = -1;
const LOOP_INFINITE: i32 = 0;
const RANDOM_START_FRAME: i8 = -1;

struct Animation {
    mode: u8,
    loop_count: i32,
    start_frame: i8,
    durations: Vec<FrameDuration>,
}

fn parse_animation(message: Message) -> Result<Animation, String> {
    let (mut start_phase, mut synchronized, mut random_start, mut loop_type, mut loop_count) = (0, false, false, 0, 0);
    let mut durations = Vec::new();
    for (field, value) in message.fields()? {
        match field {
            1 => start_phase = value.number() as i8,
            2 => synchronized = value.number() != 0,
            3 => random_start = value.number() != 0,
            4 => loop_type = value.number() as i32,
            5 => loop_count = value.number() as i32,
            6 => {
                let phase = value.message();
                durations.push(FrameDuration { minimum: phase.number(1)? as u32, maximum: phase.number(2)? as u32 });
            }
            _ => {}
        }
    }
    Ok(Animation {
        mode: synchronized as u8,
        loop_count: match loop_type {
            LOOP_PINGPONG => LOOP_PINGPONG,
            LOOP_INFINITE => LOOP_INFINITE,
            _ => loop_count,
        },
        start_frame: if random_start { RANDOM_START_FRAME } else { start_phase },
        durations,
    })
}

fn expand_tiles(sprite_ids: &[u32], layout: &SpriteLayout) -> (u8, u8, Vec<u32>) {
    let sprites: Vec<_> = sprite_ids.iter().map(|&id| layout.locate(id)).collect();
    let width = sprites.iter().flatten().map(|s| s.width).max().unwrap_or(1);
    let height = sprites.iter().flatten().map(|s| s.height).max().unwrap_or(1);

    let mut tiles = Vec::with_capacity(sprites.len() * width as usize * height as usize);
    for sprite in sprites {
        for h in 0..height {
            for w in 0..width {
                tiles.push(match sprite {
                    Some(s) if w < s.width && h < s.height => s.first_tile + h as u32 * s.width as u32 + w as u32,
                    _ => 0,
                });
            }
        }
    }
    (width, height, tiles)
}

fn parse_sprite_info(message: Message, layout: &SpriteLayout) -> Result<FrameGroup, String> {
    let (mut pattern_x, mut pattern_y, mut pattern_z, mut layers, mut bounding_square) = (1, 1, 1, 1, 0);
    let mut sprite_ids = Vec::new();
    let mut animation = None;
    for (field, value) in message.fields()? {
        match field {
            1 => pattern_x = value.number(),
            2 => pattern_y = value.number(),
            3 => pattern_z = value.number(),
            4 => layers = value.number(),
            5 => append_numbers(value, &mut sprite_ids)?,
            6 => animation = Some(parse_animation(value.message())?),
            7 => bounding_square = value.number(),
            _ => {}
        }
    }

    let frames = animation.as_ref().map_or(1, |a| a.durations.len().max(1)) as u64;
    let dimension = |name: &str, value: u64| {
        u8::try_from(value.max(1)).map_err(|_| format!("{} {} is not supported (maximum 255)", name, value))
    };
    let (pattern_x, pattern_y, pattern_z) =
        (dimension("pattern width", pattern_x)?, dimension("pattern height", pattern_y)?, dimension("pattern depth", pattern_z)?);
    let (layers, frames) = (dimension("layer count", layers)?, dimension("frame count", frames)?);

    let sprite_count =
        [pattern_x, pattern_y, pattern_z, layers, frames].iter().try_fold(1usize, |total, &n| total.checked_mul(n as usize));
    let sprite_count = sprite_count.filter(|&n| n <= u16::MAX as usize).ok_or("too many sprites in one object")?;
    let (width, height, mut sprite_index) = expand_tiles(&sprite_ids, layout);
    let tile_count = sprite_count * width as usize * height as usize;
    if tile_count > u16::MAX as usize {
        return Err(format!("too many sprites in one object ({})", tile_count));
    }
    sprite_index.resize(tile_count, 0);

    let default_size = width.max(height) as u64 * 32;
    let is_animation = frames > 1;
    let animation = animation.filter(|_| is_animation);
    Ok(FrameGroup {
        r#type: 0,
        width,
        height,
        exact_size: if bounding_square > 0 { bounding_square } else { default_size }.min(u8::MAX as u64) as u8,
        layers,
        pattern_x,
        pattern_y,
        pattern_z,
        frames,
        sprite_index,
        is_animation,
        animation_mode: animation.as_ref().map(|a| a.mode),
        loop_count: animation.as_ref().map(|a| a.loop_count),
        start_frame: animation.as_ref().map(|a| a.start_frame),
        frame_durations: animation.map(|a| a.durations),
    })
}

fn apply_market(message: Message, thing: &mut ThingType, vocations: &mut Vec<u32>) -> Result<(), String> {
    thing.is_market_item = true;
    for (field, value) in message.fields()? {
        match field {
            1 => thing.market_category = value.number() as u16,
            2 => thing.market_trade_as = value.number() as u16,
            3 => thing.market_show_as = value.number() as u16,
            5 => append_numbers(value, vocations)?,
            6 => thing.market_restrict_level = value.number() as u16,
            _ => {}
        }
    }
    Ok(())
}

fn apply_flags(message: Message, thing: &mut ThingType) -> Result<(), String> {
    const HOOK_SOUTH: u64 = 1;
    const HOOK_EAST: u64 = 2;

    let mut vocations = Vec::new();
    for (field, value) in message.fields()? {
        let enabled = value.number() != 0;
        let details = value.message();
        match field {
            1 => {
                thing.is_ground = true;
                thing.ground_speed = details.number(1)? as u16;
            }
            2 => thing.is_ground_border = enabled,
            3 => thing.is_on_bottom = enabled,
            4 => thing.is_on_top = enabled,
            5 => thing.is_container = enabled,
            6 => thing.stackable = enabled,
            7 => thing.usable = enabled,
            8 => thing.force_use = enabled,
            9 => thing.multi_use = enabled,
            10 => {
                thing.writable = true;
                thing.max_text_length = details.number(1)? as u16;
            }
            11 => {
                thing.writable_once = true;
                thing.max_text_length = details.number(1)? as u16;
            }
            12 => thing.is_fluid = enabled,
            13 => thing.is_unpassable = enabled,
            14 => thing.is_unmoveable = enabled,
            15 => thing.block_missile = enabled,
            16 => thing.block_pathfind = enabled,
            17 => thing.no_move_animation = enabled,
            18 => thing.pickupable = enabled,
            19 => thing.is_fluid_container = enabled,
            20 => thing.hangable = enabled,
            21 => match details.number(1)? {
                HOOK_SOUTH => thing.is_vertical = true,
                HOOK_EAST => thing.is_horizontal = true,
                _ => {}
            },
            22 => thing.rotatable = enabled,
            23 => {
                thing.has_light = true;
                thing.light_level = details.number(1)? as u16;
                thing.light_color = details.number(2)? as u16;
            }
            24 => thing.dont_hide = enabled,
            25 => thing.is_translucent = enabled,
            26 => {
                thing.has_offset = true;
                thing.offset_x = details.number(1)? as i16;
                thing.offset_y = details.number(2)? as i16;
            }
            27 => {
                thing.has_elevation = true;
                thing.elevation = details.number(1)? as u16;
            }
            28 => thing.is_lying_object = enabled,
            29 => thing.animate_always = enabled,
            30 => {
                thing.mini_map = true;
                thing.mini_map_color = details.number(1)? as u16;
            }
            31 => {
                thing.is_lens_help = true;
                thing.lens_help = details.number(1)? as u16;
            }
            32 => thing.is_full_ground = enabled,
            33 => thing.ignore_look = enabled,
            34 => {
                thing.cloth = true;
                thing.cloth_slot = details.number(1)? as u16;
            }
            35 => {
                thing.has_default_action = true;
                thing.default_action = details.number(1)? as u16;
            }
            36 => apply_market(details, thing, &mut vocations)?,
            37 => thing.wrappable = enabled,
            38 => thing.unwrappable = enabled,
            39 => thing.top_effect = enabled,
            62 => append_numbers(value, &mut vocations)?,
            63 => thing.market_restrict_level = value.number() as u16,
            _ => {}
        }
    }
    if !thing.is_market_item {
        thing.market_restrict_level = 0;
        return Ok(());
    }
    thing.market_restrict_profession = vocations.iter().filter(|&&v| v < 16).fold(0, |mask, v| mask | 1 << v);
    Ok(())
}

fn apply_frame_groups(thing: &mut ThingType, mut groups: Vec<(u64, FrameGroup)>) {
    groups.sort_by_key(|(kind, _)| *kind);
    let groups: Vec<FrameGroup> = groups
        .into_iter()
        .enumerate()
        .map(|(index, (_, group))| FrameGroup { r#type: index as u8, ..group })
        .collect();

    let Some(first) = groups.first().cloned() else {
        thing.sprite_index = vec![0];
        return;
    };
    thing.width = first.width;
    thing.height = first.height;
    thing.exact_size = first.exact_size;
    thing.layers = first.layers;
    thing.pattern_x = first.pattern_x;
    thing.pattern_y = first.pattern_y;
    thing.pattern_z = first.pattern_z;
    thing.frames = first.frames;
    thing.sprite_index = first.sprite_index;
    thing.is_animation = first.is_animation;
    thing.animation_mode = first.animation_mode.unwrap_or(0);
    thing.loop_count = first.loop_count.unwrap_or(0);
    thing.start_frame = first.start_frame.unwrap_or(0);
    thing.frame_durations = first.frame_durations.unwrap_or_default();
    if thing.category == "outfit" {
        thing.frame_groups_data = Some(groups);
    }
}

fn parse_appearance(message: Message, category: &str, layout: &SpriteLayout) -> Result<(ThingType, ClientDetails), String> {
    let id = message.number(1)? as u32;
    let mut thing = empty_thing(id, category);
    let mut details = ClientDetails::new(id, category);
    let mut groups = Vec::new();
    for (field, value) in message.fields()? {
        match field {
            2 => {
                let group = value.message();
                let sprite_info = group.fields()?.into_iter().find(|(id, _)| *id == 3);
                if let Some((_, info)) = sprite_info {
                    let info = parse_sprite_info(info.message(), layout).map_err(|e| format!("{} {}: {}", category, id, e))?;
                    groups.push((group.number(1)?, info));
                }
            }
            3 => {
                apply_flags(value.message(), &mut thing)?;
                details.read_flags(value.message())?;
            }
            4 => {
                thing.market_name = value.text();
                details.name = value.text();
            }
            5 => details.description = value.text(),
            _ => {}
        }
    }
    apply_frame_groups(&mut thing, groups);
    Ok((thing, details))
}

pub fn parse_appearances(data: &[u8], layout: &SpriteLayout) -> Result<Appearances, String> {
    let mut parsed = Appearances::default();
    for (field, value) in Message(data).fields()? {
        let (list, category) = match field {
            1 => (&mut parsed.items, "item"),
            2 => (&mut parsed.outfits, "outfit"),
            3 => (&mut parsed.effects, "effect"),
            4 => (&mut parsed.missiles, "missile"),
            _ => continue,
        };
        let (thing, details) = parse_appearance(value.message(), category, layout)?;
        list.push(thing);
        if !details.is_empty() {
            parsed.details.push(details);
        }
    }
    if parsed.items.is_empty() {
        return Err("The appearances file has no items".into());
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client_assets::protobuf::encoding::{bytes, number};

    fn layout() -> SpriteLayout {
        let mut layout = SpriteLayout::default();
        layout.add_sheet("small".into(), 0, 0, 143).unwrap();
        layout.add_sheet("large".into(), 3, 144, 179).unwrap();
        layout.assign_tile_ids().unwrap();
        layout
    }

    fn group(kind: u64, info: &[u8]) -> Vec<u8> {
        bytes(2, &[number(1, kind), bytes(3, info)].concat())
    }

    #[test]
    fn item_reads_flags_market_and_large_sprite() {
        let market = [number(1, 25), number(2, 7), number(5, 1), number(5, 4), number(6, 80)].concat();
        let flags = [bytes(1, &number(1, 150)), number(6, 1), bytes(21, &number(1, 2)), bytes(36, &market), number(200, 9)].concat();
        let item = [number(1, 3031), group(2, &number(5, 145)), bytes(3, &flags), bytes(4, b"gold coin")].concat();

        let parsed = parse_appearances(&bytes(1, &item), &layout()).unwrap();
        let thing = &parsed.items[0];
        assert_eq!((thing.id, thing.width, thing.height, thing.exact_size), (3031, 2, 2, 64));
        assert_eq!(thing.sprite_index, vec![149, 150, 151, 152]);
        assert_eq!((thing.is_ground, thing.ground_speed, thing.stackable, thing.is_horizontal), (true, 150, true, true));
        assert_eq!((thing.market_category, thing.market_trade_as, thing.market_restrict_level), (25, 7, 80));
        assert_eq!(thing.market_restrict_profession, 0b10010);
        assert_eq!(thing.market_name, "gold coin");
        assert!(thing.frame_groups_data.is_none());
    }

    #[test]
    fn outfit_orders_groups_and_reads_animation() {
        let phase = bytes(6, &[number(1, 100), number(2, 120)].concat());
        let animation = [number(3, 1), number(4, u64::MAX), phase.clone(), phase].concat();
        let walking = [number(1, 1), bytes(5, &[3, 4]), bytes(6, &animation)].concat();
        let idle = number(5, 2);
        let outfit = [number(1, 1), group(1, &walking), group(0, &idle)].concat();
        let item = [number(1, 100), group(2, &number(5, 0))].concat();

        let parsed = parse_appearances(&[bytes(1, &item), bytes(2, &outfit)].concat(), &layout()).unwrap();
        let groups = parsed.outfits[0].frame_groups_data.as_ref().unwrap();
        assert_eq!(parsed.outfits[0].sprite_index, vec![3]);
        assert_eq!((groups[0].r#type, groups[0].frames, groups[1].r#type, groups[1].frames), (0, 1, 1, 2));
        assert_eq!(groups[1].sprite_index, vec![4, 5]);
        assert_eq!((groups[1].loop_count, groups[1].start_frame), (Some(-1), Some(-1)));
        assert_eq!(groups[1].frame_durations.as_ref().unwrap()[1].maximum, 120);
    }

    #[test]
    fn truncated_data_is_an_error() {
        let item = [number(1, 100), group(2, &number(5, 0))].concat();
        let data = bytes(1, &item);
        assert!(parse_appearances(&data[..data.len() - 1], &layout()).is_err());
        assert!(parse_appearances(&[], &layout()).is_err());
    }
}
