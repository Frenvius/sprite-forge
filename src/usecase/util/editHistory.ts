import type { Sprite, AssetData, ThingType, ServerItem, FormatConfig, ThingCategory } from '~/lib/formats/tibia';

import { usesClientIds, getCategoryMap, setCategoryCount, getCategoryStartId, resolveBaseCategory } from '~/lib/formats/tibia';

export interface ThingRef {
	id: number;
	category: ThingCategory;
}

export interface EditScope {
	things?: ThingRef[];
	serverIds?: number[];
	spriteIds?: Iterable<number>;
}

interface ThingState extends ThingRef {
	thing: null | ThingType;
}

export interface EditSnapshot {
	maxServerId: number;
	spritesCount: number;
	things: Map<string, ThingState>;
	sprites: Map<number, null | Sprite>;
	clientLinks: Map<number, null | number[]>;
	serverItems: Map<number, null | ServerItem>;
}

export interface HistoryEntry {
	label: string;
	mergeKey?: string;
	recordedAt: number;
	after: EditSnapshot;
	before: EditSnapshot;
}

const HISTORY_LIMIT = 100;
const MERGE_WINDOW_MS = 1500;

export const thingKey = (id: number, category: ThingCategory): string => `${category}-${id}`;

const isItem = (category: ThingCategory): boolean => resolveBaseCategory(category) === 'item';

const highestServerId = (data: AssetData): number => {
	let max = 0;
	for (const id of data.serverItems?.items.keys() ?? []) if (id > max) max = id;
	return max;
};

const captureThing = (data: AssetData, snapshot: EditSnapshot, { id, category }: ThingRef): void => {
	const key = thingKey(id, category);
	if (snapshot.things.has(key)) return;
	const thing = getCategoryMap(data, category).get(id);
	snapshot.things.set(key, { id, category, thing: thing ? structuredClone(thing) : null });
	if (!isItem(category) || !data.serverItems) return;

	const linked = data.serverItems.byClientId.get(id);
	snapshot.clientLinks.set(id, linked ? [...linked] : null);
	for (const serverId of linked ?? []) captureServerItem(data, snapshot, serverId);
};

const captureServerItem = (data: AssetData, snapshot: EditSnapshot, serverId: number): void => {
	if (snapshot.serverItems.has(serverId)) return;
	const item = data.serverItems?.items.get(serverId);
	snapshot.serverItems.set(serverId, item ? structuredClone(item) : null);
};

const captureSprite = (data: AssetData, snapshot: EditSnapshot, id: number): void => {
	if (id <= 0 || snapshot.sprites.has(id)) return;
	const sprite = data.sprites.get(id);
	snapshot.sprites.set(id, sprite ? { ...sprite } : null);
};

export const captureEdit = (data: AssetData, scope: EditScope): EditSnapshot => {
	const snapshot: EditSnapshot = {
		things: new Map(),
		sprites: new Map(),
		serverItems: new Map(),
		clientLinks: new Map(),
		spritesCount: data.spritesCount,
		maxServerId: highestServerId(data)
	};
	for (const ref of scope.things ?? []) captureThing(data, snapshot, ref);
	for (const id of scope.serverIds ?? []) captureServerItem(data, snapshot, id);
	for (const id of scope.spriteIds ?? []) captureSprite(data, snapshot, id);
	return snapshot;
};

type WasCreated = (serverId: number) => boolean;

const createdServerItems = (data: AssetData, before: EditSnapshot, after: EditSnapshot): WasCreated => {
	if (!data.serverItems || !usesClientIds(data.serverItems)) return (serverId) => serverId > before.maxServerId;
	const unlinkedBefore = Array.from(after.things.values()).filter(
		({ id, category }) => isItem(category) && !before.clientLinks.get(id)?.includes(id)
	);
	const createdIds = new Set(unlinkedBefore.map(({ id }) => id));
	return (serverId) => createdIds.has(serverId);
};

const addCreatedThings = (before: EditSnapshot, after: EditSnapshot, wasCreated: WasCreated): void => {
	for (const [key, { id, category }] of after.things) {
		if (before.things.has(key)) continue;
		before.things.set(key, { id, category, thing: null });
		if (!isItem(category) || !after.clientLinks.has(id)) continue;
		const linked = after.clientLinks.get(id)?.filter((serverId) => !wasCreated(serverId)) ?? [];
		before.clientLinks.set(id, linked.length > 0 ? linked : null);
	}
};

const addCreatedServerItems = (before: EditSnapshot, after: EditSnapshot, wasCreated: WasCreated): void => {
	for (const [id, item] of after.serverItems) {
		if (!before.serverItems.has(id)) before.serverItems.set(id, wasCreated(id) ? null : item);
	}
};

export const completeEdit = (data: AssetData, before: EditSnapshot, created: EditScope = {}): EditSnapshot => {
	const after = captureEdit(data, {
		things: [...before.things.values(), ...(created.things ?? [])],
		spriteIds: [...before.sprites.keys(), ...(created.spriteIds ?? [])],
		serverIds: [...before.serverItems.keys(), ...(created.serverIds ?? [])]
	});
	const wasCreated = createdServerItems(data, before, after);
	addCreatedThings(before, after, wasCreated);
	addCreatedServerItems(before, after, wasCreated);
	for (const id of after.sprites.keys()) if (!before.sprites.has(id)) before.sprites.set(id, null);
	return after;
};

const setOrDelete = <K, V>(map: Map<K, V>, key: K, value: V | null): void => {
	if (value === null) map.delete(key);
	else map.set(key, value);
};

export const refreshCategoryCount = (data: AssetData, category: ThingCategory, config: FormatConfig): void => {
	const base = resolveBaseCategory(category);
	const startId = getCategoryStartId(config, base);
	let highest = startId - 1;
	for (const id of getCategoryMap(data, base).keys()) if (id > highest) highest = id;
	setCategoryCount(data, base, highest - startId + 1);
};

export const applyEdit = (data: AssetData, snapshot: EditSnapshot, config: FormatConfig): void => {
	const categories = new Set<ThingCategory>();
	for (const { id, thing, category } of snapshot.things.values()) {
		setOrDelete(getCategoryMap(data, category), id, thing ? structuredClone(thing) : null);
		categories.add(category);
	}
	for (const category of categories) refreshCategoryCount(data, category, config);

	for (const [id, sprite] of snapshot.sprites) setOrDelete(data.sprites, id, sprite ? { ...sprite } : null);
	data.spritesCount = snapshot.spritesCount;

	if (!data.serverItems) return;
	for (const [id, item] of snapshot.serverItems) setOrDelete(data.serverItems.items, id, item ? structuredClone(item) : null);
	for (const [id, linked] of snapshot.clientLinks) {
		const linkedElsewhere = (data.serverItems.byClientId.get(id) ?? []).filter((serverId) => !snapshot.serverItems.has(serverId));
		const links = [...(linked ?? []), ...linkedElsewhere];
		setOrDelete(data.serverItems.byClientId, id, links.length > 0 ? links : null);
	}
};

const sameBytes = (a?: Uint8Array, b?: Uint8Array): boolean => {
	if (a === b) return true;
	if ((a?.length ?? 0) !== (b?.length ?? 0)) return false;
	return (a ?? new Uint8Array(0)).every((byte, index) => byte === b![index]);
};

export const sameSprite = (a: null | Sprite, b: null | Sprite): boolean => {
	if (!a || !b) return a === b;
	return a.isEmpty === b.isEmpty && (a.isEmpty || sameBytes(a.compressedPixels, b.compressedPixels));
};

export const sameState = (a: unknown, b: unknown): boolean => {
	if (Object.is(a, b)) return true;
	if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
	if (Array.isArray(a) !== Array.isArray(b)) return false;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	for (const key of keys) if (!sameState(left[key], right[key])) return false;
	return true;
};

const sameEntries = <K, V>(a: Map<K, V>, b: Map<K, V>, same: (left: V, right: V) => boolean): boolean => {
	if (a.size !== b.size) return false;
	for (const [key, value] of a) if (!b.has(key) || !same(value, b.get(key)!)) return false;
	return true;
};

export const isSameEdit = (a: EditSnapshot, b: EditSnapshot): boolean =>
	a.spritesCount === b.spritesCount &&
	sameEntries(a.sprites, b.sprites, sameSprite) &&
	sameEntries(a.things, b.things, sameState) &&
	sameEntries(a.serverItems, b.serverItems, sameState) &&
	sameEntries(a.clientLinks, b.clientLinks, sameState);

export class EditHistory {
	private undone: HistoryEntry[] = [];
	private done: HistoryEntry[] = [];

	get canUndo(): boolean {
		return this.done.length > 0;
	}

	get canRedo(): boolean {
		return this.undone.length > 0;
	}

	record(entry: HistoryEntry): void {
		const previous = this.done[this.done.length - 1];
		const continues =
			!!previous &&
			!!entry.mergeKey &&
			this.undone.length === 0 &&
			previous.mergeKey === entry.mergeKey &&
			entry.recordedAt - previous.recordedAt < MERGE_WINDOW_MS;
		this.undone = [];
		if (continues) {
			previous.after = entry.after;
			previous.recordedAt = entry.recordedAt;
			return;
		}
		this.done.push(entry);
		if (this.done.length > HISTORY_LIMIT) this.done.shift();
	}

	takeUndo(): null | HistoryEntry {
		const entry = this.done.pop();
		if (!entry) return null;
		this.undone.push(entry);
		return entry;
	}

	takeRedo(): null | HistoryEntry {
		const entry = this.undone.pop();
		if (!entry) return null;
		delete entry.mergeKey;
		this.done.push(entry);
		return entry;
	}

	clear(): void {
		this.done = [];
		this.undone = [];
	}
}
