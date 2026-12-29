import type { DatParseResult } from '../tibia/datDecoder';
import type { NpcOffer, ClientAttribute } from '../tibia/types';

import { decodeDatResponse } from '../tibia/datDecoder';

class DetailsReader {
	private offset = 0;
	private readonly view: DataView;
	private readonly decoder = new TextDecoder();

	constructor(private readonly bytes: Uint8Array) {
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	u8(): number {
		return this.view.getUint8(this.advance(1));
	}

	u16(): number {
		return this.view.getUint16(this.advance(2), true);
	}

	u32(): number {
		return this.view.getUint32(this.advance(4), true);
	}

	i32(): number {
		return this.view.getInt32(this.advance(4), true);
	}

	text(): string {
		const length = this.u32();
		const start = this.advance(length);
		return this.decoder.decode(this.bytes.subarray(start, start + length));
	}

	list<T>(count: number, read: () => T): T[] {
		return Array.from({ length: count }, read);
	}

	private advance(size: number): number {
		const start = this.offset;
		this.offset += size;
		return start;
	}
}

const readAttribute = (reader: DetailsReader): ClientAttribute => {
	const id = reader.u16();
	return { id, values: reader.list(reader.u16(), () => reader.i32()) };
};

const readNpcOffer = (reader: DetailsReader): NpcOffer => {
	const npc = reader.text();
	const location = reader.text();
	const sellPrice = reader.u32();
	const buyPrice = reader.u32();
	const currencyItem = reader.u32();
	const currencyName = reader.text();
	return { npc, location, buyPrice, sellPrice, currencyItem, currencyName };
};

const applyDetails = (bytes: Uint8Array, { items, outfits, effects, missiles }: DatParseResult): void => {
	const reader = new DetailsReader(bytes);
	const categories = [items, outfits, effects, missiles];

	for (let remaining = reader.u32(); remaining > 0; remaining--) {
		const thing = categories[reader.u8()]?.get(reader.u32());
		const name = reader.text();
		const description = reader.text();
		const attributes = reader.list(reader.u16(), () => readAttribute(reader));
		const npcOffers = reader.list(reader.u16(), () => readNpcOffer(reader));
		if (!thing) continue;

		thing.marketName = name;
		if (description || attributes.length > 0 || npcOffers.length > 0) {
			thing.clientDetails = { npcOffers, attributes, description };
		}
	}
};

export const decodeAppearances = (response: Uint8Array): DatParseResult => {
	const datLength = new DataView(response.buffer, response.byteOffset).getUint32(0, true);
	const detailsStart = 4 + datLength;
	const appearances = decodeDatResponse(response.subarray(4, detailsStart));
	applyDetails(response.subarray(detailsStart), appearances);
	return appearances;
};
