import type { AssetData } from './types';

import { mock, test, expect } from 'bun:test';

import { createThingType, TIBIA_FORMAT_CONFIG } from './types';

const u32 = (...values: number[]) => [...new Uint8Array(new Uint32Array(values).buffer)];

const REPORT = [...u32(5, 2, 3, 1, 1, 1), ...u32(2, 0), 0, ...u32(3, 0), 2, ...u32(4, 1), 1];
const TEMP_PATH = [...new TextEncoder().encode('opt.spr')];
const REMAP = u32(1, 1, 2, 0, 4, 1, 5, 2);
const RESPONSES: Record<string, number[]> = {
	read_sprites_rgba: u32(0),
	preview_optimization: REPORT,
	optimize_sprites_rust: [TEMP_PATH.length, 0, ...TEMP_PATH, ...u32(REMAP.length), ...REMAP, ...REPORT]
};

const calls: string[] = [];
mock.module('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));
mock.module('@tauri-apps/api/core', () => ({
	invoke: async (command: string) => {
		calls.push(command);
		return new Uint8Array(RESPONSES[command] ?? []);
	}
}));

const { optimizeSprites, previewOptimizeSprites } = await import('./optimizer');

const project = () => {
	const thing = createThingType(100, 'item', TIBIA_FORMAT_CONFIG);
	thing.spriteIndex = [5, 4, 2, 1];
	const data = {
		extended: true,
		outfits: new Map(),
		effects: new Map(),
		missiles: new Map(),
		sprPath: 'Tibia.spr',
		items: new Map([[100, thing]]),
		sprites: new Map([[5, { id: 5 }]])
	} as unknown as AssetData;
	return { data, thing };
};

test('preview reports what would be removed without touching the project', async () => {
	const { data, thing } = project();
	calls.length = 0;

	const report = await previewOptimizeSprites(data);

	expect(calls).toEqual(['preview_optimization']);
	expect(thing.spriteIndex).toEqual([5, 4, 2, 1]);
	expect(data.sprites.size).toBe(1);
	expect(report).toEqual({
		oldTotal: 5,
		newTotal: 2,
		removedCount: 3,
		previewPath: 'Tibia.spr',
		removedByReason: { empty: 1, unused: 1, duplicate: 1 },
		removed: [
			{ id: 2, reason: 'empty' },
			{ id: 3, reason: 'unused' },
			{ id: 4, duplicateOf: 1, reason: 'duplicate' }
		]
	});
});

test('optimize remaps references and returns the same report', async () => {
	const { data, thing } = project();
	const preview = await previewOptimizeSprites(data);

	const { tempPath, ...report } = await optimizeSprites(data);

	expect(tempPath).toBe('opt.spr');
	expect(report).toEqual(preview);
	expect(thing.spriteIndex).toEqual([2, 1, 0, 1]);
});
