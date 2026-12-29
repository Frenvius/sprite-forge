import type { AssetData, ThingType } from './types';
import type { ServerItem, ServerItemData } from './otb';

import { test, expect } from 'bun:test';

import { ByteWriter } from './compiler';
import { decodeOtb, encodeOtb } from './otbCodec';
import { createThingType, TIBIA_FORMAT_CONFIG } from './types';
import { profileFitsOtb, deduceProfileId, otbClientVersion } from './otbVersion';
import { createServerItem, serverIdAllocator, reconcileServerItems } from './otb';
import {
	relinkServerItem,
	linkNewServerItem,
	removeServerItemsForClients,
	duplicateServerItemsForClient
} from './serverItemUtils';

const PATH = 'items.otb';
const HEADER = Uint8Array.from([0, 0, 0, 0, 0, 1, 2, 3]);

const serverItemsOf = (...items: ServerItem[]): ServerItemData => {
	const byClientId = new Map<number, number[]>();
	for (const { serverId, clientId } of items) byClientId.set(clientId, [...(byClientId.get(clientId) ?? []), serverId]);
	return { byClientId, otbPath: PATH, items: new Map(items.map((item) => [item.serverId, item])) } as ServerItemData;
};

const thingOf = (id: number, changes: Partial<ThingType> = {}): ThingType => ({
	...createThingType(id, 'item', TIBIA_FORMAT_CONFIG),
	spriteIndex: [1],
	...changes
});

const readBack = (written: Uint8Array) => {
	const body = written.subarray(2 + PATH.length);
	const versions = new ByteWriter(16);
	versions.u32(3);
	versions.u32(65);
	versions.u32(1);
	return decodeOtb(Uint8Array.from([...versions.finish(), ...body]));
};

test('otb items survive an encode and decode round trip', () => {
	const item: ServerItem = {
		...createServerItem(2400, 3264),
		tradeAs: 7,
		stackOrder: 2,
		lightLevel: 5,
		movable: true,
		pickupable: true,
		hasStackOrder: true,
		name: 'Espada mágica',
		spriteHash: [1, 2, 3],
		extraFlags: 0xe8000000,
		extraAttributes: [0x2f, 1, 0, 9]
	};

	const { meta, items } = readBack(encodeOtb(PATH, HEADER, [item]));

	expect(items).toHaveLength(1);
	expect(items[0]).toMatchObject(item);
	expect(meta).toMatchObject({ buildNumber: 1, majorVersion: 3, minorVersion: 65 });
	expect([...meta.header]).toEqual([...HEADER]);
});

test('server profile follows the client version of the otb', () => {
	expect(otbClientVersion(57)).toBe(1098);
	expect(otbClientVersion(65)).toBe(1310);
	expect(otbClientVersion(1098)).toBe(1098);
	expect(otbClientVersion(500)).toBe(1310);
	expect(deduceProfileId(65)).toBe('tfs1.6');
	expect(deduceProfileId(57)).toBe('tfs1.2');
	expect(profileFitsOtb('tfs0.3.6', 57)).toBe(false);
	expect(profileFitsOtb('tfs0.3.6', 20)).toBe(true);
});

test('server ids start at 100 and stop at the 16 bit limit', () => {
	expect(serverIdAllocator(serverItemsOf())()).toBe(100);
	const full = serverItemsOf(createServerItem(65534, 100));
	const next = serverIdAllocator(full);
	expect([next(), next()]).toEqual([65535, null]);

	full.items.set(65535, createServerItem(65535, 101));
	expect(linkNewServerItem(full, thingOf(200), 1098)).toBe(false);
	expect(full.items.size).toBe(2);
});

test('relinking moves only the chosen server item', () => {
	const serverItems = serverItemsOf(createServerItem(100, 500), createServerItem(101, 500));
	relinkServerItem(serverItems, serverItems.items.get(100)!, 600);
	expect(serverItems.items.get(100)!.clientId).toBe(600);
	expect([...serverItems.byClientId]).toEqual([
		[500, [101]],
		[600, [100]]
	]);
	relinkServerItem(serverItems, serverItems.items.get(101)!, 600);
	expect([...serverItems.byClientId]).toEqual([[600, [100, 101]]]);
});

test('removing an item in the middle keeps its server id reserved', () => {
	const serverItems = serverItemsOf(createServerItem(100, 500), createServerItem(101, 501));
	removeServerItemsForClients(serverItems, [500]);
	expect([...serverItems.items.keys()]).toEqual([100, 101]);
	expect(serverItems.items.get(100)!.clientId).toBe(0);
	removeServerItemsForClients(serverItems, [501]);
	expect([...serverItems.items.keys()]).toEqual([100]);
});

test('saving syncs only the edited items and creates the missing ones', () => {
	const serverItems = serverItemsOf(createServerItem(100, 500), createServerItem(101, 501));
	const things = [500, 501, 502].map((id) => thingOf(id, { stackable: true }));
	const data = { version: { value: 1098 }, items: new Map(things.map((thing) => [thing.id, thing])) };

	const result = reconcileServerItems(data as unknown as AssetData, serverItems, new Set([500]));

	expect(result).toEqual({ synced: 1, created: 1, skipped: 0 });
	expect(serverItems.items.get(100)!.stackable).toBe(true);
	expect(serverItems.items.get(101)!.stackable).toBe(false);
	expect(serverItems.byClientId.get(502)).toEqual([102]);
});

test('without an otb the server id is the client id and known xml entries are picked up', () => {
	const serverItems = serverItemsOf({ ...createServerItem(500, 500), nameXml: 'sword' });
	delete serverItems.otbPath;
	serverItems.xmlOrphans = new Map([[700, { nameXml: 'waiting', attributes: [{ value: '10', key: 'weight' }] }]]);

	linkNewServerItem(serverItems, thingOf(700), 1310);
	expect(serverItems.items.get(700)).toMatchObject({ clientId: 700, nameXml: 'waiting' });

	duplicateServerItemsForClient(serverItems, 500, 600);
	expect(serverItems.items.get(600)).toMatchObject({ clientId: 600, nameXml: 'sword' });

	removeServerItemsForClients(serverItems, [500]);
	expect([...serverItems.items.keys()]).toEqual([700, 600]);
});
