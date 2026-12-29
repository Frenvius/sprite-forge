import { test, expect } from 'bun:test';

import { decodeAppearances } from './details';
import { ByteWriter } from '../tibia/compiler';
import { describeAttribute } from './attributes';

const EMPTY_DAT_LENGTH = 20;

test('details after the things are consumed even when the thing is unknown', () => {
	const writer = new ByteWriter(256);
	writer.u32(EMPTY_DAT_LENGTH);
	for (let i = 0; i < 5; i++) writer.u32(0);
	writer.u32(1);
	writer.u8(0);
	writer.u32(3003);
	writer.u32(0);
	writer.u32(0);
	writer.u16(0);
	writer.u16(0);

	expect(decodeAppearances(writer.finish()).items.size).toBe(0);
});

test('attributes are described with their client meaning', () => {
	expect(describeAttribute({ id: 42, values: [1] })).toMatchObject({ value: 'Yes', label: 'Corpse' });
	expect(describeAttribute({ id: 62, values: [1, 5] }).value).toBe('Knight, Monk');
	expect(describeAttribute({ id: 62, values: [-1] }).value).toBe('Any');
	expect(describeAttribute({ id: 58, values: [0, 1] }).value).toBe('Lesser, Paladin');
	expect(describeAttribute({ id: 41, values: [907] })).toMatchObject({ itemId: 907, value: '907' });
	expect(describeAttribute({ id: 64, values: [99] }).value).toBe('Unknown (99)');
	expect(describeAttribute({ id: 91, values: [1] }).label).toBe('Flag 91');
});
