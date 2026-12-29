import type { Sprite, AssetData } from '~/lib/formats/tibia';

import { test, expect, describe } from 'bun:test';

import { createThingType, createServerItem, TIBIA_FORMAT_CONFIG } from '~/lib/formats/tibia';
import { applyEdit, isSameEdit, captureEdit, EditHistory, completeEdit } from './editHistory';
import { linkNewServerItem, removeServerItemsForClients } from '~/lib/formats/tibia/serverItemUtils';

const sprite = (id: number, byte = 1): Sprite => ({
	id,
	isEmpty: false,
	transparent: false,
	rgbaPixels: new Uint8Array(4096),
	compressedPixels: new Uint8Array([byte])
});

const project = (): AssetData =>
	({
		itemsCount: 3,
		spritesCount: 2,
		outfits: new Map(),
		effects: new Map(),
		missiles: new Map(),
		sprites: new Map([1, 2].map((id) => [id, sprite(id)])),
		items: new Map([100, 101, 102].map((id) => [id, createThingType(id, 'item', TIBIA_FORMAT_CONFIG)])),
		serverItems: {
			otbPath: 'items.otb',
			byClientId: new Map([
				[100, [1]],
				[101, [2]]
			]),
			items: new Map([
				[1, createServerItem(1, 100)],
				[2, createServerItem(2, 101)]
			])
		}
	}) as unknown as AssetData;

const item = (id: number) => ({ id, category: 'item' });

describe('edit snapshots', () => {
	test('restores a changed object, sprite and server item together', () => {
		const data = project();
		const before = captureEdit(data, { spriteIds: [1], things: [item(100)] });

		data.items.get(100)!.stackable = true;
		data.sprites.get(1)!.compressedPixels = new Uint8Array([9]);
		data.serverItems!.items.get(1)!.name = 'changed';
		const after = completeEdit(data, before);

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect(data.items.get(100)!.stackable).toBe(false);
		expect(data.sprites.get(1)!.compressedPixels).toEqual(new Uint8Array([1]));
		expect(data.serverItems!.items.get(1)!.name).toBe('');

		applyEdit(data, after, TIBIA_FORMAT_CONFIG);
		expect(data.items.get(100)!.stackable).toBe(true);
		expect(data.serverItems!.items.get(1)!.name).toBe('changed');
	});

	test('undoing a creation keeps objects that were added after it reachable', () => {
		const data = project();
		const before = captureEdit(data, { things: [item(103)] });
		data.items.set(103, createThingType(103, 'item', TIBIA_FORMAT_CONFIG));
		completeEdit(data, before);
		data.items.set(104, createThingType(104, 'item', TIBIA_FORMAT_CONFIG));

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect(data.items.has(103)).toBe(false);
		expect(data.itemsCount).toBe(5);
	});

	test('undoing an edit keeps the server item linked after it', () => {
		const data = project();
		const before = captureEdit(data, { things: [item(102)] });
		data.items.get(102)!.stackable = true;
		completeEdit(data, before);
		data.serverItems!.items.set(3, createServerItem(3, 102));
		data.serverItems!.byClientId.set(102, [3]);

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect(data.items.get(102)!.stackable).toBe(false);
		expect(data.serverItems!.byClientId.get(102)).toEqual([3]);
	});

	test('undo covers server items that share the client ids', () => {
		const data = project();
		data.items.delete(101);
		data.serverItems = {
			byClientId: new Map([[102, [102]]]),
			items: new Map([[102, createServerItem(102, 102)]])
		} as unknown as AssetData['serverItems'];

		const before = captureEdit(data, {});
		const thing = createThingType(101, 'item', TIBIA_FORMAT_CONFIG);
		data.items.set(101, thing);
		linkNewServerItem(data.serverItems!, thing, 1310);
		const after = completeEdit(data, before, { things: [item(101)] });
		expect(data.serverItems!.byClientId.get(101)).toEqual([101]);

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect([data.serverItems!.items.has(101), data.serverItems!.byClientId.has(101)]).toEqual([false, false]);
		applyEdit(data, after, TIBIA_FORMAT_CONFIG);
		expect(data.serverItems!.items.get(101)!.clientId).toBe(101);

		const beforeRemoval = captureEdit(data, { things: [item(102)] });
		removeServerItemsForClients(data.serverItems!, [102]);
		completeEdit(data, beforeRemoval);
		expect(data.serverItems!.items.has(102)).toBe(false);
		applyEdit(data, beforeRemoval, TIBIA_FORMAT_CONFIG);
		expect(data.serverItems!.byClientId.get(102)).toEqual([102]);
	});

	test('undoing an import removes its objects, sprites and server items', () => {
		const data = project();
		const before = captureEdit(data, {});
		data.items.set(103, createThingType(103, 'item', TIBIA_FORMAT_CONFIG));
		data.serverItems!.items.set(3, createServerItem(3, 103));
		data.serverItems!.byClientId.set(103, [3]);
		data.sprites.set(3, sprite(3));
		data.spritesCount = 3;
		const after = completeEdit(data, before, { spriteIds: [3], things: [item(103)] });

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect(
			isSameEdit(
				captureEdit(data, { things: [100, 101, 102].map(item) }),
				captureEdit(project(), { things: [100, 101, 102].map(item) })
			)
		).toBe(true);
		expect([data.items.size, data.sprites.size, data.spritesCount, data.itemsCount]).toEqual([3, 2, 2, 3]);
		expect([data.serverItems!.items.size, data.serverItems!.byClientId.size]).toEqual([2, 2]);

		applyEdit(data, after, TIBIA_FORMAT_CONFIG);
		expect([data.items.size, data.sprites.size, data.spritesCount, data.serverItems!.items.size]).toEqual([4, 3, 3, 3]);
	});

	test('undoing a removal restores the server items it deprecated', () => {
		const data = project();
		const before = captureEdit(data, { things: [item(100)] });
		data.serverItems!.byClientId.delete(100);
		data.serverItems!.items.set(1, { ...createServerItem(1, 0), type: 99 });
		completeEdit(data, before);

		applyEdit(data, before, TIBIA_FORMAT_CONFIG);
		expect(data.serverItems!.byClientId.get(100)).toEqual([1]);
		expect(data.serverItems!.items.get(1)!.clientId).toBe(100);
	});
});

describe('edit history', () => {
	const snapshot = captureEdit(project(), {});
	const entry = (label: string, recordedAt: number, mergeKey?: string) => ({
		label,
		mergeKey,
		recordedAt,
		after: snapshot,
		before: snapshot
	});

	test('merges a burst of the same edit and separates distant ones', () => {
		const history = new EditHistory();
		history.record(entry('a', 0, 'timeline'));
		history.record(entry('a', 500, 'timeline'));
		history.record(entry('a', 5000, 'timeline'));
		expect([history.takeUndo(), history.takeUndo(), history.takeUndo()].filter(Boolean)).toHaveLength(2);
	});

	test('a new edit clears what could be redone', () => {
		const history = new EditHistory();
		history.record(entry('a', 0));
		history.takeUndo();
		history.record(entry('b', 1));
		expect(history.canRedo).toBe(false);
		expect(history.takeUndo()?.label).toBe('b');
	});
});
