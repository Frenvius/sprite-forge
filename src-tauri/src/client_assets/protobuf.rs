#[derive(Clone, Copy)]
pub enum Value<'a> {
    Varint(u64),
    Bytes(&'a [u8]),
    Fixed,
}

impl<'a> Value<'a> {
    pub fn message(self) -> Message<'a> {
        Message(if let Value::Bytes(bytes) = self { bytes } else { &[] })
    }

    pub fn number(self) -> u64 {
        if let Value::Varint(value) = self { value } else { 0 }
    }

    pub fn text(self) -> String {
        String::from_utf8_lossy(self.message().0).to_string()
    }
}

fn read_varint(data: &mut &[u8]) -> Result<u64, String> {
    let mut value = 0u64;
    for shift in (0..64).step_by(7) {
        let (&byte, rest) = data.split_first().ok_or("truncated appearances data")?;
        *data = rest;
        value |= ((byte & 0x7F) as u64) << shift;
        if byte & 0x80 == 0 {
            return Ok(value);
        }
    }
    Err("invalid number in appearances data".into())
}

fn take<'a>(data: &mut &'a [u8], len: u64) -> Result<&'a [u8], String> {
    if len > data.len() as u64 {
        return Err("truncated appearances data".into());
    }
    let (head, rest) = data.split_at(len as usize);
    *data = rest;
    Ok(head)
}

#[derive(Clone, Copy)]
pub struct Message<'a>(pub &'a [u8]);

impl<'a> Message<'a> {
    pub fn fields(self) -> Result<Vec<(u64, Value<'a>)>, String> {
        let mut data = self.0;
        let mut fields = Vec::new();
        while !data.is_empty() {
            let key = read_varint(&mut data)?;
            let value = match key & 7 {
                0 => Value::Varint(read_varint(&mut data)?),
                1 => take(&mut data, 8).map(|_| Value::Fixed)?,
                2 => {
                    let len = read_varint(&mut data)?;
                    Value::Bytes(take(&mut data, len)?)
                }
                5 => take(&mut data, 4).map(|_| Value::Fixed)?,
                wire_type => return Err(format!("unsupported wire type {} in appearances data", wire_type)),
            };
            fields.push((key >> 3, value));
        }
        Ok(fields)
    }

    pub fn number(self, field: u64) -> Result<u64, String> {
        Ok(self.fields()?.iter().rev().find(|(id, _)| *id == field).map_or(0, |(_, value)| value.number()))
    }
}

pub fn append_numbers(value: Value, out: &mut Vec<u32>) -> Result<(), String> {
    match value {
        Value::Varint(number) => out.push(number as u32),
        Value::Bytes(mut packed) => {
            while !packed.is_empty() {
                out.push(read_varint(&mut packed)? as u32);
            }
        }
        Value::Fixed => {}
    }
    Ok(())
}

#[cfg(test)]
pub mod encoding {
    fn varint(mut value: u64) -> Vec<u8> {
        let mut out = Vec::new();
        while value >= 0x80 {
            out.push(value as u8 | 0x80);
            value >>= 7;
        }
        out.push(value as u8);
        out
    }

    pub fn number(field: u64, value: u64) -> Vec<u8> {
        [varint(field << 3), varint(value)].concat()
    }

    pub fn bytes(field: u64, content: &[u8]) -> Vec<u8> {
        [varint(field << 3 | 2), varint(content.len() as u64), content.to_vec()].concat()
    }
}
