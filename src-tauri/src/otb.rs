use std::fs;
use std::io::Write;

use crate::dat_writer::{decode_legacy_string, encode_legacy_string};
use crate::file_store::replace_file;

const NODE_START: u8 = 0xFE;
const NODE_END: u8 = 0xFF;
const ESCAPE: u8 = 0xFD;
const MAX_NODE_DEPTH: usize = 16;

const MAGIC_LEN: usize = 4;
const ROOT_FLAGS_LEN: usize = 4;
const ROOT_ATTR_VERSION: u8 = 0x01;

const ATTR_SERVER_ID: u8 = 0x10;
const ATTR_CLIENT_ID: u8 = 0x11;
const ATTR_NAME: u8 = 0x12;
const ATTR_GROUND_SPEED: u8 = 0x14;
const ATTR_SPRITE_HASH: u8 = 0x20;
const ATTR_MINIMAP_COLOR: u8 = 0x21;
const ATTR_MAX_READ_WRITE_CHARS: u8 = 0x22;
const ATTR_MAX_READ_CHARS: u8 = 0x23;
const ATTR_LIGHT: u8 = 0x2A;
const ATTR_STACK_ORDER: u8 = 0x2B;
const ATTR_TRADE_AS: u8 = 0x2D;

const GROUP_DEPRECATED: u8 = 14;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct OtbItem {
    pub server_id: u16,
    pub client_id: u16,
    pub group: u8,
    pub flags: u32,
    pub ground_speed: u16,
    pub light_level: u16,
    pub light_color: u16,
    pub minimap_color: u16,
    pub max_read_chars: u16,
    pub max_read_write_chars: u16,
    pub trade_as: u16,
    pub stack_order: u8,
    pub sprite_hash: Vec<u8>,
    pub name: String,
    pub extra_attributes: Vec<u8>,
}

#[derive(Default)]
pub struct OtbVersion {
    pub major: u32,
    pub minor: u32,
    pub build: u32,
}

pub struct OtbFile {
    pub header: Vec<u8>,
    pub items: Vec<OtbItem>,
}

struct Node {
    type_byte: u8,
    data: Vec<u8>,
    children: Vec<Node>,
}

fn parse_node(b: &[u8], pos: &mut usize, depth: usize) -> Result<Node, String> {
    if depth > MAX_NODE_DEPTH {
        return Err(format!("OTB nodes are nested too deep at offset {}", *pos));
    }
    if *pos >= b.len() || b[*pos] != NODE_START {
        return Err(format!("Expected node start at offset {}", *pos));
    }
    *pos += 1;
    if *pos >= b.len() {
        return Err("Unexpected end of OTB after node start".to_string());
    }
    let type_byte = b[*pos];
    *pos += 1;

    let mut data = Vec::new();
    let mut children = Vec::new();

    loop {
        if *pos >= b.len() {
            return Err("Unexpected end of OTB inside node".to_string());
        }
        match b[*pos] {
            ESCAPE => {
                *pos += 1;
                if *pos >= b.len() {
                    return Err("Unexpected end of OTB after escape".to_string());
                }
                data.push(b[*pos]);
                *pos += 1;
            }
            NODE_START => children.push(parse_node(b, pos, depth + 1)?),
            NODE_END => {
                *pos += 1;
                break;
            }
            other => {
                data.push(other);
                *pos += 1;
            }
        }
    }

    Ok(Node { type_byte, data, children })
}

struct ByteReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn is_done(&self) -> bool {
        self.pos >= self.data.len()
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], String> {
        let end = self.pos.checked_add(len).filter(|&end| end <= self.data.len());
        let end = end.ok_or_else(|| format!("OTB data ends early at offset {}", self.pos))?;
        let bytes = &self.data[self.pos..end];
        self.pos = end;
        Ok(bytes)
    }

    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, String> {
        self.take(2).map(u16_at)
    }

    fn u32(&mut self) -> Result<u32, String> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }
}

fn u16_at(b: &[u8]) -> u16 {
    u16::from_le_bytes([b[0], b[1]])
}

fn parse_item(node: &Node) -> Result<OtbItem, String> {
    let mut r = ByteReader::new(&node.data);
    let mut item = OtbItem { group: node.type_byte, flags: r.u32()?, ..OtbItem::default() };

    while !r.is_done() {
        let start = r.pos;
        let attr = r.u8()?;
        let len = r.u16()? as usize;
        let value = r.take(len)?;
        let required = match attr {
            ATTR_SERVER_ID | ATTR_CLIENT_ID | ATTR_GROUND_SPEED | ATTR_MINIMAP_COLOR => 2,
            ATTR_MAX_READ_WRITE_CHARS | ATTR_MAX_READ_CHARS | ATTR_TRADE_AS => 2,
            ATTR_LIGHT => 4,
            ATTR_STACK_ORDER => 1,
            _ => 0,
        };
        if len < required {
            return Err(format!("Attribute 0x{:02X} needs {} bytes, has {}", attr, required, len));
        }
        match attr {
            ATTR_SERVER_ID => item.server_id = u16_at(value),
            ATTR_CLIENT_ID => item.client_id = u16_at(value),
            ATTR_GROUND_SPEED => item.ground_speed = u16_at(value),
            ATTR_NAME => item.name = decode_legacy_string(value),
            ATTR_SPRITE_HASH => item.sprite_hash = value.to_vec(),
            ATTR_MINIMAP_COLOR => item.minimap_color = u16_at(value),
            ATTR_MAX_READ_WRITE_CHARS => item.max_read_write_chars = u16_at(value),
            ATTR_MAX_READ_CHARS => item.max_read_chars = u16_at(value),
            ATTR_LIGHT => {
                item.light_level = u16_at(value);
                item.light_color = u16_at(&value[2..]);
            }
            ATTR_STACK_ORDER => item.stack_order = value[0],
            ATTR_TRADE_AS => item.trade_as = u16_at(value),
            _ => item.extra_attributes.extend_from_slice(&node.data[start..r.pos]),
        }
    }

    Ok(item)
}

pub fn decode_otb(bytes: &[u8]) -> Result<OtbFile, String> {
    if bytes.len() <= MAGIC_LEN {
        return Err("OTB file too small".to_string());
    }

    let mut pos = MAGIC_LEN;
    let root = parse_node(bytes, &mut pos, 0)?;
    let mut header = bytes[..MAGIC_LEN].to_vec();
    header.push(root.type_byte);
    header.extend_from_slice(&root.data);

    let items = root.children.iter().map(parse_item).collect::<Result<_, _>>()?;
    Ok(OtbFile { header, items })
}

fn read_version(header: &[u8]) -> OtbVersion {
    let mut r = ByteReader::new(header);
    let mut read = || {
        r.take(MAGIC_LEN + 1 + ROOT_FLAGS_LEN)?;
        if r.u8()? != ROOT_ATTR_VERSION || r.u16()? < 12 {
            return Err("No OTB version".to_string());
        }
        Ok(OtbVersion { major: r.u32()?, minor: r.u32()?, build: r.u32()? })
    };
    read().unwrap_or_default()
}

fn push_sized(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(bytes);
}

pub fn pack_otb(file: &OtbFile) -> Vec<u8> {
    let version = read_version(&file.header);
    let mut o = Vec::with_capacity(256 + file.items.len() * 64);
    for value in [version.major, version.minor, version.build] {
        o.extend_from_slice(&value.to_le_bytes());
    }
    push_sized(&mut o, &file.header);
    o.extend_from_slice(&(file.items.len() as u32).to_le_bytes());
    for it in &file.items {
        o.extend_from_slice(&it.server_id.to_le_bytes());
        o.extend_from_slice(&it.client_id.to_le_bytes());
        o.push(it.group);
        o.extend_from_slice(&it.flags.to_le_bytes());
        o.extend_from_slice(&it.ground_speed.to_le_bytes());
        o.extend_from_slice(&it.light_level.to_le_bytes());
        o.extend_from_slice(&it.light_color.to_le_bytes());
        o.extend_from_slice(&it.minimap_color.to_le_bytes());
        o.extend_from_slice(&it.max_read_chars.to_le_bytes());
        o.extend_from_slice(&it.max_read_write_chars.to_le_bytes());
        o.extend_from_slice(&it.trade_as.to_le_bytes());
        o.push(it.stack_order);
        push_sized(&mut o, &it.sprite_hash);
        push_sized(&mut o, it.name.as_bytes());
        push_sized(&mut o, &it.extra_attributes);
    }
    o
}

fn unpack_otb(r: &mut ByteReader) -> Result<OtbFile, String> {
    let header_len = r.u32()? as usize;
    let header = r.take(header_len)?.to_vec();
    if header.len() <= MAGIC_LEN {
        return Err("OTB header is missing".to_string());
    }
    let count = r.u32()? as usize;
    let mut items = Vec::new();
    for _ in 0..count {
        let mut item = OtbItem {
            server_id: r.u16()?,
            client_id: r.u16()?,
            group: r.u8()?,
            flags: r.u32()?,
            ground_speed: r.u16()?,
            light_level: r.u16()?,
            light_color: r.u16()?,
            minimap_color: r.u16()?,
            max_read_chars: r.u16()?,
            max_read_write_chars: r.u16()?,
            trade_as: r.u16()?,
            stack_order: r.u8()?,
            ..OtbItem::default()
        };
        let hash_len = r.u32()? as usize;
        item.sprite_hash = r.take(hash_len)?.to_vec();
        let name_len = r.u32()? as usize;
        item.name = String::from_utf8_lossy(r.take(name_len)?).into_owned();
        let extra_len = r.u32()? as usize;
        item.extra_attributes = r.take(extra_len)?.to_vec();
        items.push(item);
    }
    Ok(OtbFile { header, items })
}

fn push_escaped(out: &mut Vec<u8>, bytes: &[u8]) {
    for &b in bytes {
        if matches!(b, NODE_START | NODE_END | ESCAPE) {
            out.push(ESCAPE);
        }
        out.push(b);
    }
}

fn write_prop(out: &mut Vec<u8>, attr: u8, value: &[u8]) -> Result<(), String> {
    let len = u16::try_from(value.len()).map_err(|_| format!("Attribute 0x{:02X} is too long", attr))?;
    push_escaped(out, &[attr]);
    push_escaped(out, &len.to_le_bytes());
    push_escaped(out, value);
    Ok(())
}

fn write_item_node(out: &mut Vec<u8>, item: &OtbItem) -> Result<(), String> {
    out.push(NODE_START);
    push_escaped(out, &[item.group]);
    push_escaped(out, &item.flags.to_le_bytes());
    write_prop(out, ATTR_SERVER_ID, &item.server_id.to_le_bytes())?;

    if item.group != GROUP_DEPRECATED {
        write_prop(out, ATTR_CLIENT_ID, &item.client_id.to_le_bytes())?;
        if !item.sprite_hash.is_empty() {
            write_prop(out, ATTR_SPRITE_HASH, &item.sprite_hash)?;
        }
        for (attr, value) in [
            (ATTR_MINIMAP_COLOR, item.minimap_color),
            (ATTR_MAX_READ_WRITE_CHARS, item.max_read_write_chars),
            (ATTR_MAX_READ_CHARS, item.max_read_chars),
            (ATTR_GROUND_SPEED, item.ground_speed),
            (ATTR_TRADE_AS, item.trade_as),
        ] {
            if value != 0 {
                write_prop(out, attr, &value.to_le_bytes())?;
            }
        }
        if item.light_level != 0 || item.light_color != 0 {
            let light = [item.light_level.to_le_bytes(), item.light_color.to_le_bytes()].concat();
            write_prop(out, ATTR_LIGHT, &light)?;
        }
        if item.stack_order != 0 {
            write_prop(out, ATTR_STACK_ORDER, &[item.stack_order])?;
        }
        if !item.name.is_empty() {
            write_prop(out, ATTR_NAME, &encode_legacy_string(&item.name))?;
        }
    }

    push_escaped(out, &item.extra_attributes);
    out.push(NODE_END);
    Ok(())
}

pub fn encode_otb(file: &OtbFile) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(file.items.len() * 48 + 256);
    let (magic, root) = file.header.split_at(MAGIC_LEN);
    out.extend_from_slice(magic);
    out.push(NODE_START);
    push_escaped(&mut out, root);
    for item in &file.items {
        write_item_node(&mut out, item)?;
    }
    out.push(NODE_END);
    Ok(out)
}

#[tauri::command]
pub fn read_otb_bin(path: String) -> Result<tauri::ipc::Response, String> {
    let bytes = fs::read(&path).map_err(|e| format!("Failed to read OTB {}: {}", path, e))?;
    Ok(tauri::ipc::Response::new(pack_otb(&decode_otb(&bytes)?)))
}

#[tauri::command]
pub fn write_otb_bin(request: tauri::ipc::Request) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(payload) = request.body() else {
        return Err("write_otb_bin expects a raw binary payload".to_string());
    };
    let mut r = ByteReader::new(payload);
    let path_len = r.u16()? as usize;
    let path = String::from_utf8_lossy(r.take(path_len)?).into_owned();
    let encoded = encode_otb(&unpack_otb(&mut r)?)?;
    replace_file(&path, |file| file.write_all(&encoded).map_err(|e| format!("Failed to write OTB {}: {}", path, e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn header() -> Vec<u8> {
        let mut header = b"OTBI".to_vec();
        header.push(0);
        header.extend_from_slice(&[0, 0, 0, 0, ROOT_ATTR_VERSION, 24, 0]);
        for value in [3u32, 65, 62] {
            header.extend_from_slice(&value.to_le_bytes());
        }
        header.extend_from_slice(b"OTB 13.10 \xFE\xFF");
        header
    }

    fn full_item() -> OtbItem {
        OtbItem {
            server_id: 0xFEFE,
            client_id: 0xFFFD,
            group: 1,
            flags: 0xFFFF_FFFF,
            ground_speed: 0xFDFE,
            light_level: 5,
            light_color: 215,
            minimap_color: 42,
            max_read_chars: 7,
            max_read_write_chars: 8,
            trade_as: 9,
            stack_order: 3,
            sprite_hash: (0..16u8).collect(),
            name: "jalape\u{F1}o".to_string(),
            extra_attributes: vec![0x2E, 1, 0, 0xFE, 0x13, 2, 0, b'h', 0xFF],
        }
    }

    fn round_trip(items: Vec<OtbItem>) -> OtbFile {
        decode_otb(&encode_otb(&OtbFile { header: header(), items }).unwrap()).unwrap()
    }

    #[test]
    fn known_and_unknown_data_survive_a_write_and_a_read() {
        let decoded = round_trip(vec![full_item()]);
        assert_eq!(decoded.header, header());
        assert_eq!(decoded.items, vec![full_item()]);
    }

    #[test]
    fn the_webview_payload_carries_every_field() {
        let file = OtbFile { header: header(), items: vec![full_item(), OtbItem::default()] };
        let packed = pack_otb(&file);
        assert_eq!(packed[..12], [3, 0, 0, 0, 65, 0, 0, 0, 62, 0, 0, 0]);

        let unpacked = unpack_otb(&mut ByteReader::new(&packed[12..])).unwrap();
        assert_eq!(unpacked.header, file.header);
        assert_eq!(unpacked.items, file.items);
        assert!(unpack_otb(&mut ByteReader::new(&packed[12..packed.len() - 1])).is_err());
    }

    #[test]
    fn names_keep_their_bytes() {
        let encoded = encode_otb(&OtbFile { header: header(), items: vec![full_item()] }).unwrap();
        assert!(encoded.windows(9).any(|w| w == b"jalape\xF1o\x2E"));
    }

    #[test]
    fn deprecated_items_keep_only_their_server_id() {
        let decoded = round_trip(vec![OtbItem { server_id: 2, client_id: 999, group: GROUP_DEPRECATED, ..OtbItem::default() }]);
        assert_eq!((decoded.items[0].server_id, decoded.items[0].client_id), (2, 0));
    }

    #[test]
    fn short_attribute_values_are_errors() {
        for attr in [ATTR_SERVER_ID, ATTR_LIGHT, ATTR_STACK_ORDER, ATTR_TRADE_AS] {
            let mut data = 0u32.to_le_bytes().to_vec();
            data.extend_from_slice(&[attr, 0, 0]);
            let node = Node { type_byte: 0, data, children: Vec::new() };

            assert!(parse_item(&node).is_err(), "attribute {:#X}", attr);
        }
    }

    #[test]
    fn endless_nesting_is_an_error() {
        let mut bytes = vec![0; MAGIC_LEN];
        bytes.extend(std::iter::repeat([NODE_START, 0]).take(200_000).flatten());
        assert!(decode_otb(&bytes).is_err());
    }
}
