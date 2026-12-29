import type { ServerItem, OtbFileContents } from './otb';

import { ByteWriter } from './compiler';

const FLAG_BITS = {
	movable: 6,
	multiUse: 4,
	stackable: 7,
	readable: 14,
	hangable: 16,
	hookEast: 18,
	forceUse: 26,
	unpassable: 0,
	pickupable: 5,
	rotatable: 15,
	hookSouth: 17,
	ignoreLook: 23,
	fullGround: 25,
	hasElevation: 3,
	canNotDecay: 19,
	isAnimation: 24,
	blockMissiles: 1,
	hasStackOrder: 13,
	clientCharges: 22,
	blockPathfinder: 2,
	floorChangeDown: 8,
	floorChangeNorth: 9,
	floorChangeEast: 10,
	floorChangeWest: 12,
	floorChangeSouth: 11,
	allowDistanceRead: 20
} as const;

type FlagName = keyof typeof FLAG_BITS;

const FLAGS = Object.entries(FLAG_BITS) as Array<[FlagName, number]>;
const KNOWN_FLAGS = FLAGS.reduce((mask, [, bit]) => mask | (1 << bit), 0);

const unpackFlags = (flags: number): { extraFlags: number } & Record<FlagName, boolean> => ({
	...(Object.fromEntries(FLAGS.map(([name, bit]) => [name, (flags & (1 << bit)) !== 0])) as Record<FlagName, boolean>),
	extraFlags: (flags & ~KNOWN_FLAGS) >>> 0
});

const packFlags = (item: ServerItem): number =>
	FLAGS.reduce((flags, [name, bit]) => (item[name] ? flags | (1 << bit) : flags), item.extraFlags) >>> 0;

export const decodeOtb = (buffer: Uint8Array): OtbFileContents => {
	const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
	const text = new TextDecoder();
	let offset = 0;

	const u8 = () => view.getUint8(offset++);
	const u16 = () => {
		offset += 2;
		return view.getUint16(offset - 2, true);
	};
	const u32 = () => {
		offset += 4;
		return view.getUint32(offset - 4, true);
	};
	const sized = () => {
		const length = u32();
		offset += length;
		return buffer.subarray(offset - length, offset);
	};

	const majorVersion = u32();
	const minorVersion = u32();
	const buildNumber = u32();
	const header = sized().slice();
	const items = Array.from({ length: u32() }, (): ServerItem => {
		const serverId = u16();
		const clientId = u16();
		const type = u8();
		const flags = unpackFlags(u32());
		const groundSpeed = u16();
		const lightLevel = u16();
		const lightColor = u16();
		const minimapColor = u16();
		const maxReadChars = u16();
		const maxReadWriteChars = u16();
		const tradeAs = u16();
		const stackOrder = u8();
		const spriteHash = Array.from(sized());
		const name = text.decode(sized());
		const extraAttributes = Array.from(sized());
		return {
			...flags,
			name,
			type,
			tradeAs,
			serverId,
			clientId,
			stackOrder,
			lightLevel,
			lightColor,
			spriteHash,
			groundSpeed,
			minimapColor,
			maxReadChars,
			extraAttributes,
			maxReadWriteChars
		};
	});

	return { items, meta: { header, buildNumber, majorVersion, minorVersion } };
};

export const encodeOtb = (path: string, header: Uint8Array, items: ServerItem[]): Uint8Array => {
	const writer = new ByteWriter(4 << 20);
	const text = new TextEncoder();
	const sized = (bytes: ArrayLike<number>) => {
		writer.u32(bytes.length);
		writer.bytes(Uint8Array.from(bytes));
	};

	writer.str(path);
	sized(header);
	writer.u32(items.length);
	for (const item of items) {
		writer.u16(item.serverId);
		writer.u16(item.clientId);
		writer.u8(item.type);
		writer.u32(packFlags(item));
		writer.u16(item.groundSpeed);
		writer.u16(item.lightLevel);
		writer.u16(item.lightColor);
		writer.u16(item.minimapColor);
		writer.u16(item.maxReadChars);
		writer.u16(item.maxReadWriteChars);
		writer.u16(item.tradeAs);
		writer.u8(item.stackOrder);
		sized(item.spriteHash);
		sized(text.encode(item.name));
		sized(item.extraAttributes);
	}
	return writer.finish();
};
