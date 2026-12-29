use std::collections::{HashMap, HashSet};

use super::protobuf::{append_numbers, push_bytes, push_number, push_value, Message, Value};
use super::sheets::sprite_type_for;
use super::sprite_allocator::{resolve, SpriteAllocator, SpriteRef};
use super::tiles::{Bounds, TileFacts};
use crate::dat_writer::{write_thing_neutral, FrameGroup, ThingType};

const TILE_SIDE: u32 = 32;
const OBJECT_GROUP: u64 = 2;

const FRAME_GROUP: u64 = 2;
const SPRITE_INFO: u64 = 3;
const FLAGS: u64 = 3;
const NAME: u64 = 4;

const MARKET: u64 = 36;
const VOCATIONS: u64 = 62;
const MINIMUM_LEVEL: u64 = 63;
const EDITABLE_FLAGS: std::ops::RangeInclusive<u64> = 1..=39;

#[derive(Clone, Copy)]
pub struct RestrictionFields {
    market: bool,
    flags: bool,
}

pub struct GroupPlan {
    group: FrameGroup,
    kind: u64,
    sprites: Vec<SpriteRef>,
}

pub enum PlannedGroup<'a> {
    Untouched(&'a [u8]),
    Rebuilt(GroupPlan),
}

pub struct AppearancePlan<'a> {
    original: Option<(Message<'a>, &'a ThingType)>,
    thing: &'a ThingType,
    groups: Vec<PlannedGroup<'a>>,
}

impl RestrictionFields {
    pub fn used_by<'a>(items: impl Iterator<Item = Message<'a>>) -> Result<Self, String> {
        let mut used = Self { market: false, flags: false };
        for item in items {
            for (_, flags) in item.fields()?.into_iter().filter(|(field, _)| *field == FLAGS) {
                for (field, value) in flags.message().fields()? {
                    match field {
                        MARKET => used.market |= value.message().fields()?.iter().any(|(field, _)| matches!(field, 5 | 6)),
                        VOCATIONS | MINIMUM_LEVEL => used.flags = true,
                        _ => {}
                    }
                }
            }
        }
        if !used.market && !used.flags {
            return Ok(Self { market: true, flags: true });
        }
        Ok(used)
    }
}

pub fn neutral_bytes(thing: &ThingType) -> Vec<u8> {
    let mut bytes = Vec::new();
    write_thing_neutral(&mut bytes, thing);
    bytes
}

pub fn thing_groups(thing: &ThingType) -> Vec<FrameGroup> {
    let groups = thing.frame_groups_data.as_deref().filter(|groups| thing.category == "outfit" && !groups.is_empty());
    groups.map(<[_]>::to_vec).unwrap_or_else(|| {
        vec![FrameGroup {
            r#type: 0,
            width: thing.width,
            height: thing.height,
            exact_size: thing.exact_size,
            layers: thing.layers,
            pattern_x: thing.pattern_x,
            pattern_y: thing.pattern_y,
            pattern_z: thing.pattern_z,
            frames: thing.frames,
            sprite_index: thing.sprite_index.clone(),
            is_animation: thing.frames > 1,
            animation_mode: Some(thing.animation_mode),
            loop_count: Some(thing.loop_count),
            start_frame: Some(thing.start_frame),
            frame_durations: Some(thing.frame_durations.clone()),
        }]
    })
}

fn same_group(a: &FrameGroup, b: &FrameGroup) -> bool {
    let shape = |g: &FrameGroup| {
        (g.width, g.height, g.exact_size, g.layers, g.pattern_x, g.pattern_y, g.pattern_z, g.frames)
    };
    let animation = |g: &FrameGroup| {
        let phases = g.frame_durations.iter().flatten().map(|d| (d.minimum, d.maximum)).collect::<Vec<_>>();
        (g.animation_mode, g.loop_count, g.start_frame, phases)
    };
    shape(a) == shape(b) && a.sprite_index == b.sprite_index && (a.frames <= 1 || animation(a) == animation(b))
}

fn keeps_group(old: &FrameGroup, group: &FrameGroup, edited_tiles: &HashSet<u32>) -> bool {
    same_group(old, group) && (edited_tiles.is_empty() || !group.sprite_index.iter().any(|id| edited_tiles.contains(id)))
}

pub fn rebuilt_tiles(old: Option<&ThingType>, thing: &ThingType, edited_tiles: &HashSet<u32>) -> Vec<u32> {
    let old_groups = old.map(thing_groups).unwrap_or_default();
    let groups = thing_groups(thing).into_iter().enumerate();
    groups
        .filter(|(index, group)| !old_groups.get(*index).is_some_and(|old| keeps_group(old, group, edited_tiles)))
        .flat_map(|(_, group)| group.sprite_index)
        .collect()
}

fn slot_count(group: &FrameGroup) -> usize {
    [group.pattern_x, group.pattern_y, group.pattern_z, group.layers, group.frames].iter().map(|&n| n.max(1) as usize).product()
}

fn original_groups(message: Message<'_>) -> Result<Vec<(u64, &[u8])>, String> {
    let mut groups = Vec::new();
    for (field, value) in message.fields()? {
        if let (FRAME_GROUP, Value::Bytes(content)) = (field, value) {
            let group = Message(content);
            if group.fields()?.iter().any(|(field, _)| *field == SPRITE_INFO) {
                groups.push((group.number(1)?, content));
            }
        }
    }
    groups.sort_by_key(|(kind, _)| *kind);
    Ok(groups)
}

fn original_sprites<'t>(content: &[u8], group: &'t FrameGroup) -> Result<HashMap<&'t [u32], u32>, String> {
    let mut ids = Vec::new();
    for (_, info) in Message(content).fields()?.into_iter().filter(|(field, _)| *field == SPRITE_INFO) {
        for (_, value) in info.message().fields()?.into_iter().filter(|(field, _)| *field == 5) {
            append_numbers(value, &mut ids)?;
        }
    }
    let tiles_per_slot = group.width.max(1) as usize * group.height.max(1) as usize;
    Ok(group.sprite_index.chunks(tiles_per_slot).zip(ids).collect())
}

impl<'a> AppearancePlan<'a> {
    pub fn new(
        original: Option<(Message<'a>, &'a ThingType)>,
        thing: &'a ThingType,
        edited_tiles: &HashSet<u32>,
        sprites: &mut SpriteAllocator,
    ) -> Result<Self, String> {
        let raw_groups = original.map(|(message, _)| original_groups(message)).transpose()?.unwrap_or_default();
        let old_groups = original.map(|(_, old)| thing_groups(old)).unwrap_or_default();
        let is_outfit = thing.category == "outfit";

        let mut groups = Vec::new();
        for (index, group) in thing_groups(thing).into_iter().enumerate() {
            let source = raw_groups.get(index).zip(old_groups.get(index));
            if let Some((&(_, content), _)) = source.filter(|(_, old)| keeps_group(old, &group, edited_tiles)) {
                groups.push(PlannedGroup::Untouched(content));
                continue;
            }

            let size = (group.width.max(1), group.height.max(1));
            let known = source.map(|(&(_, content), old)| original_sprites(content, old)).transpose()?.unwrap_or_default();
            let same_size = source.is_some_and(|(_, old)| (old.width, old.height) == size);
            let tiles_per_slot = size.0 as usize * size.1 as usize;
            let mut tiles = group.sprite_index.clone();
            tiles.resize(slot_count(&group) * tiles_per_slot, 0);
            let sprites = tiles
                .chunks(tiles_per_slot)
                .map(|slot| match known.get(slot).filter(|_| same_size) {
                    Some(&id) => Ok(SpriteRef::Existing(id)),
                    None => sprites.allocate(slot, size),
                })
                .collect::<Result<Vec<_>, String>>()
                .map_err(|e| format!("{} {}: {}", thing.category, thing.id, e))?;
            let kind = source.map_or(if is_outfit { group.r#type as u64 } else { OBJECT_GROUP }, |(&(kind, _), _)| kind);
            groups.push(PlannedGroup::Rebuilt(GroupPlan { group, kind, sprites }));
        }
        Ok(Self { original, thing, groups })
    }

    pub fn encode(
        &self,
        first_ids: &HashMap<u32, u32>,
        facts: &HashMap<u32, TileFacts>,
        restrictions: RestrictionFields,
    ) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        push_number(&mut out, 1, self.thing.id as u64);
        for group in &self.groups {
            match group {
                PlannedGroup::Untouched(content) => push_bytes(&mut out, FRAME_GROUP, content),
                PlannedGroup::Rebuilt(plan) => {
                    let unmounted_only = self.thing.category == "outfit";
                    push_bytes(&mut out, FRAME_GROUP, &encode_group(plan, unmounted_only, first_ids, facts))
                }
            }
        }

        let original_fields = self.original.map(|(message, _)| message.fields()).transpose()?.unwrap_or_default();
        let flags = original_fields.iter().find(|(field, _)| *field == FLAGS).map_or(Message(&[]), |(_, value)| value.message());
        push_bytes(&mut out, FLAGS, &encode_flags(flags, self.original.map(|(_, old)| old), self.thing, restrictions)?);

        if !self.thing.market_name.is_empty() {
            push_bytes(&mut out, NAME, self.thing.market_name.as_bytes());
        }
        for (field, value) in original_fields.into_iter().filter(|(field, _)| *field > NAME) {
            push_value(&mut out, field, value);
        }
        Ok(out)
    }
}

fn direction_bounds(group: &FrameGroup, unmounted_only: bool, facts: &HashMap<u32, TileFacts>) -> Vec<Option<Bounds>> {
    let (width, height) = (group.width.max(1) as usize, group.height.max(1) as usize);
    let (sprite_width, sprite_height) =
        sprite_type_for(group.width.max(1), group.height.max(1)).map_or((width, height), |(_, (w, h))| (w as usize, h as usize));
    let directions = group.pattern_x.max(1) as usize;
    let layers = group.layers.max(1) as usize;
    let slots_per_mount = layers * directions * group.pattern_y.max(1) as usize;
    let mounts = group.pattern_z.max(1) as usize;
    let mut bounds = vec![None; directions];
    for (slot, tiles) in group.sprite_index.chunks(width * height).enumerate() {
        if unmounted_only && slot / slots_per_mount % mounts != 0 {
            continue;
        }
        let direction = slot / layers % directions;
        for (index, facts) in tiles.iter().enumerate().filter_map(|(index, id)| Some((index, facts.get(id)?))) {
            let x = (sprite_width - 1 - index % width) as u32 * TILE_SIDE;
            let y = (sprite_height - 1 - index / width) as u32 * TILE_SIDE;
            let tile = facts.bounds.moved(x, y);
            bounds[direction] = Some(bounds[direction].map_or(tile, |all: Bounds| all.union(tile)));
        }
    }
    bounds
}

fn encode_animation(group: &FrameGroup) -> Vec<u8> {
    let mut out = Vec::new();
    match group.start_frame.unwrap_or(0) {
        0 => {}
        start @ 1.. => push_number(&mut out, 1, start as u64),
        _ => push_number(&mut out, 3, 1),
    }
    push_number(&mut out, 2, (group.animation_mode.unwrap_or(0) != 0) as u64);
    let loop_count = group.loop_count.unwrap_or(0);
    push_number(&mut out, 4, loop_count.clamp(-1, 1) as i64 as u64);
    if loop_count > 0 {
        push_number(&mut out, 5, loop_count as u64);
    }
    let durations = group.frame_durations.as_deref().unwrap_or_default();
    for frame in 0..group.frames as usize {
        let (minimum, maximum) = durations.get(frame).map_or((100, 100), |d| (d.minimum, d.maximum));
        let mut phase = Vec::new();
        push_number(&mut phase, 1, minimum as u64);
        push_number(&mut phase, 2, maximum as u64);
        push_bytes(&mut out, 6, &phase);
    }
    out
}

fn encode_group(
    plan: &GroupPlan,
    unmounted_only: bool,
    first_ids: &HashMap<u32, u32>,
    facts: &HashMap<u32, TileFacts>,
) -> Vec<u8> {
    let group = &plan.group;
    let mut info = Vec::new();
    for (field, value) in [(1, group.pattern_x), (2, group.pattern_y), (3, group.pattern_z), (4, group.layers)] {
        push_number(&mut info, field, value.max(1) as u64);
    }
    for &sprite in &plan.sprites {
        push_number(&mut info, 5, resolve(sprite, first_ids) as u64);
    }
    if group.frames > 1 {
        push_bytes(&mut info, 6, &encode_animation(group));
    }
    if group.width > 1 || group.height > 1 {
        push_number(&mut info, 7, group.exact_size as u64);
    }
    let opaque = !group.sprite_index.is_empty()
        && group.sprite_index.iter().all(|id| facts.get(id).is_some_and(|tile| tile.opaque));
    push_number(&mut info, 8, opaque as u64);
    for bounds in direction_bounds(group, unmounted_only, facts) {
        let bounds = bounds.unwrap_or(Bounds { left: 0, top: 0, right: 0, bottom: 0 });
        let mut area = Vec::new();
        push_number(&mut area, 1, bounds.left as u64);
        push_number(&mut area, 2, bounds.top as u64);
        push_number(&mut area, 3, (bounds.right - bounds.left) as u64);
        push_number(&mut area, 4, (bounds.bottom - bounds.top) as u64);
        push_bytes(&mut info, 9, &area);
    }

    let mut out = Vec::new();
    push_number(&mut out, 1, plan.kind);
    push_number(&mut out, 2, plan.kind);
    push_bytes(&mut out, 3, &info);
    out
}

fn vocations(thing: &ThingType) -> impl Iterator<Item = u64> {
    let mask = thing.market_restrict_profession;
    (0..16).filter(move |bit| mask & (1 << bit) != 0)
}

fn encode_market(thing: &ThingType, with_restrictions: bool) -> Vec<u8> {
    let mut out = Vec::new();
    push_number(&mut out, 1, thing.market_category as u64);
    push_number(&mut out, 2, thing.market_trade_as as u64);
    push_number(&mut out, 3, thing.market_show_as as u64);
    if with_restrictions {
        vocations(thing).for_each(|vocation| push_number(&mut out, 5, vocation));
        if thing.market_restrict_level > 0 {
            push_number(&mut out, 6, thing.market_restrict_level as u64);
        }
    }
    out
}

fn encode_flag(field: u64, thing: &ThingType, restrictions: RestrictionFields) -> Vec<u8> {
    let mut out = Vec::new();
    let mut flag = |enabled: bool| {
        if enabled {
            push_number(&mut out, field, 1);
        }
    };
    match field {
        2 => flag(thing.is_ground_border),
        3 => flag(thing.is_on_bottom),
        4 => flag(thing.is_on_top),
        5 => flag(thing.is_container),
        6 => flag(thing.stackable),
        7 => flag(thing.usable),
        8 => flag(thing.force_use),
        9 => flag(thing.multi_use),
        12 => flag(thing.is_fluid),
        13 => flag(thing.is_unpassable),
        14 => flag(thing.is_unmoveable),
        15 => flag(thing.block_missile),
        16 => flag(thing.block_pathfind),
        17 => flag(thing.no_move_animation),
        18 => flag(thing.pickupable),
        19 => flag(thing.is_fluid_container),
        20 => flag(thing.hangable),
        22 => flag(thing.rotatable),
        24 => flag(thing.dont_hide),
        25 => flag(thing.is_translucent),
        28 => flag(thing.is_lying_object),
        29 => flag(thing.animate_always),
        32 => flag(thing.is_full_ground),
        33 => flag(thing.ignore_look),
        37 => flag(thing.wrappable),
        38 => flag(thing.unwrappable),
        39 => flag(thing.top_effect),
        VOCATIONS | MINIMUM_LEVEL if !thing.is_market_item => {}
        VOCATIONS => vocations(thing).for_each(|vocation| push_number(&mut out, field, vocation)),
        MINIMUM_LEVEL if thing.market_restrict_level > 0 => push_number(&mut out, field, thing.market_restrict_level as u64),
        MARKET if thing.is_market_item => push_bytes(&mut out, field, &encode_market(thing, restrictions.market)),
        21 => {
            for (enabled, direction) in [(thing.is_vertical, 1), (thing.is_horizontal, 2)] {
                if enabled {
                    push_message(&mut out, field, &[direction]);
                }
            }
        }
        1 if thing.is_ground => push_message(&mut out, field, &[thing.ground_speed as u64]),
        10 if thing.writable => push_message(&mut out, field, &[thing.max_text_length as u64]),
        11 if thing.writable_once => push_message(&mut out, field, &[thing.max_text_length as u64]),
        23 if thing.has_light => push_message(&mut out, field, &[thing.light_level as u64, thing.light_color as u64]),
        26 if thing.has_offset => {
            push_message(&mut out, field, &[thing.offset_x as i64 as u64, thing.offset_y as i64 as u64])
        }
        27 if thing.has_elevation => push_message(&mut out, field, &[thing.elevation as u64]),
        30 if thing.mini_map => push_message(&mut out, field, &[thing.mini_map_color as u64]),
        31 if thing.is_lens_help => push_message(&mut out, field, &[thing.lens_help as u64]),
        34 if thing.cloth => push_message(&mut out, field, &[thing.cloth_slot as u64]),
        35 if thing.has_default_action => push_message(&mut out, field, &[thing.default_action as u64]),
        _ => {}
    }
    out
}

fn push_message(out: &mut Vec<u8>, field: u64, values: &[u64]) {
    let mut content = Vec::new();
    for (index, &value) in values.iter().enumerate() {
        push_number(&mut content, index as u64 + 1, value);
    }
    push_bytes(out, field, &content);
}

fn encode_flags(
    original: Message,
    old: Option<&ThingType>,
    new: &ThingType,
    restrictions: RestrictionFields,
) -> Result<Vec<u8>, String> {
    let fields = original.fields()?;
    let mut encoded: Vec<(u64, Vec<u8>)> = Vec::new();

    let restriction_flags: &[u64] = if restrictions.flags { &[VOCATIONS, MINIMUM_LEVEL] } else { &[] };
    for field in EDITABLE_FLAGS.chain(restriction_flags.iter().copied()) {
        let updated = encode_flag(field, new, restrictions);
        let unchanged = old.is_some_and(|old| encode_flag(field, old, restrictions) == updated);
        if !unchanged {
            encoded.push((field, updated));
        }
    }
    let rewritten: Vec<u64> = encoded.iter().map(|(field, _)| *field).collect();
    for (field, value) in fields.into_iter().filter(|(field, _)| !rewritten.contains(field)) {
        let mut raw = Vec::new();
        push_value(&mut raw, field, value);
        encoded.push((field, raw));
    }
    encoded.sort_by_key(|(field, _)| *field);
    Ok(encoded.into_iter().flat_map(|(_, content)| content).collect())
}
