use std::collections::HashSet;

use super::protobuf::{append_numbers, Message, Value};

const NPC_OFFER: u64 = 40;
const SKILL_WHEEL_GEM: u64 = 58;
const VOCATIONS: u64 = 62;

#[derive(Debug, Default, PartialEq)]
pub struct NpcOffer {
    pub npc: String,
    pub location: String,
    pub sell_price: u32,
    pub buy_price: u32,
    pub currency_item: u32,
    pub currency_name: String,
}

#[derive(Debug, PartialEq)]
pub struct ClientAttribute {
    pub id: u16,
    pub values: Vec<u32>,
}

#[derive(Debug)]
pub struct ClientDetails {
    pub thing_id: u32,
    pub category: u8,
    pub name: String,
    pub description: String,
    pub attributes: Vec<ClientAttribute>,
    pub npc_offers: Vec<NpcOffer>,
}

fn parse_npc_offer(message: Message) -> Result<NpcOffer, String> {
    let mut offer = NpcOffer::default();
    for (field, value) in message.fields()? {
        match field {
            1 => offer.npc = value.text(),
            2 => offer.location = value.text(),
            3 => offer.sell_price = value.number() as u32,
            4 => offer.buy_price = value.number() as u32,
            5 => offer.currency_item = value.number() as u32,
            6 => offer.currency_name = value.text(),
            _ => {}
        }
    }
    Ok(offer)
}

impl ClientDetails {
    pub fn new(thing_id: u32, category: &str) -> Self {
        let category = match category {
            "outfit" => 1,
            "effect" => 2,
            "missile" => 3,
            _ => 0,
        };
        Self {
            thing_id,
            category,
            name: String::new(),
            description: String::new(),
            attributes: Vec::new(),
            npc_offers: Vec::new(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.name.is_empty() && self.description.is_empty() && self.attributes.is_empty() && self.npc_offers.is_empty()
    }

    pub fn flags(&self) -> HashSet<u16> {
        let offers = (!self.npc_offers.is_empty()).then_some(NPC_OFFER as u16);
        self.attributes.iter().map(|attribute| attribute.id).chain(offers).collect()
    }

    pub fn read_flags(&mut self, message: Message) -> Result<(), String> {
        let mut vocations = Vec::new();
        for (field, value) in message.fields()? {
            let values = match (field, value) {
                (0..NPC_OFFER, _) => continue,
                (NPC_OFFER, _) => {
                    self.npc_offers.push(parse_npc_offer(value.message())?);
                    continue;
                }
                (VOCATIONS, _) => {
                    append_numbers(value, &mut vocations)?;
                    continue;
                }
                (SKILL_WHEEL_GEM, _) => vec![value.message().number(1)? as u32, value.message().number(2)? as u32],
                (41 | 44 | 48 | 60 | 61 | 72, _) => vec![value.message().number(1)? as u32],
                (_, Value::Varint(number)) if number != 0 => vec![number as u32],
                _ => continue,
            };
            self.attributes.push(ClientAttribute { id: field as u16, values });
        }
        if !vocations.is_empty() {
            self.attributes.push(ClientAttribute { id: VOCATIONS as u16, values: vocations });
        }
        self.attributes.sort_by_key(|attribute| attribute.id);
        Ok(())
    }
}

fn push_text(buffer: &mut Vec<u8>, text: &str) {
    buffer.extend_from_slice(&(text.len() as u32).to_le_bytes());
    buffer.extend_from_slice(text.as_bytes());
}

pub fn encode_details(buffer: &mut Vec<u8>, details: &[ClientDetails]) {
    buffer.extend_from_slice(&(details.len() as u32).to_le_bytes());
    for entry in details {
        buffer.push(entry.category);
        buffer.extend_from_slice(&entry.thing_id.to_le_bytes());
        push_text(buffer, &entry.name);
        push_text(buffer, &entry.description);

        buffer.extend_from_slice(&(entry.attributes.len() as u16).to_le_bytes());
        for attribute in &entry.attributes {
            buffer.extend_from_slice(&attribute.id.to_le_bytes());
            buffer.extend_from_slice(&(attribute.values.len() as u16).to_le_bytes());
            for value in &attribute.values {
                buffer.extend_from_slice(&value.to_le_bytes());
            }
        }

        buffer.extend_from_slice(&(entry.npc_offers.len() as u16).to_le_bytes());
        for offer in &entry.npc_offers {
            push_text(buffer, &offer.npc);
            push_text(buffer, &offer.location);
            buffer.extend_from_slice(&offer.sell_price.to_le_bytes());
            buffer.extend_from_slice(&offer.buy_price.to_le_bytes());
            buffer.extend_from_slice(&offer.currency_item.to_le_bytes());
            push_text(buffer, &offer.currency_name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::client_assets::protobuf::encoding::{bytes, number};

    #[test]
    fn flags_keep_values_vocations_and_offers() {
        let offer = [bytes(1, b"Al Dee"), bytes(2, b"Rookgaard"), number(3, 50), number(4, 8)].concat();
        let gem = [number(1, 2), number(2, 4)].concat();
        let flags = [
            number(6, 1),
            number(64, 5),
            number(62, 1),
            number(62, 5),
            bytes(40, &offer),
            bytes(41, &number(1, 907)),
            number(42, 1),
            number(43, 0),
            bytes(58, &gem),
            bytes(90, b"future"),
            number(91, 1),
        ]
        .concat();

        let mut details = ClientDetails::new(3003, "item");
        details.read_flags(Message(&flags)).unwrap();

        let attributes: Vec<_> = details.attributes.iter().map(|a| (a.id, a.values.as_slice())).collect();
        let expected: Vec<(u16, &[u32])> =
            vec![(41, &[907]), (42, &[1]), (58, &[2, 4]), (62, &[1, 5]), (64, &[5]), (91, &[1])];
        assert_eq!(attributes, expected);
        assert_eq!(details.flags(), HashSet::from([40, 41, 42, 58, 62, 64, 91]));
        assert_eq!((details.npc_offers[0].npc.as_str(), details.npc_offers[0].sell_price), ("Al Dee", 50));
        assert_eq!(details.npc_offers[0].buy_price, 8);
    }

    #[test]
    fn classic_flags_alone_leave_details_empty() {
        let mut details = ClientDetails::new(100, "item");
        details.read_flags(Message(&number(6, 1))).unwrap();
        assert!(details.is_empty());
    }
}
