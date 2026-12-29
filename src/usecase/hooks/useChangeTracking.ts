import type { EditSnapshot } from '~/usecase/util/editHistory';
import type { Sprite, AssetData, ThingType, ServerItem, ThingCategory } from '~/lib/formats/tibia';

import React from 'react';

import { sameState, sameSprite } from '~/usecase/util/editHistory';
import { getCategoryMap, createThingType, TIBIA_FORMAT_CONFIG } from '~/lib/formats/tibia';

export type ModifiedThings = Map<string, { id: number; data: ThingType; category: ThingCategory }>;

interface Changes {
	datDirty: boolean;
	serverIds: Set<number>;
	things: ModifiedThings;
	sprites: Map<number, Sprite>;
}

interface Baselines {
	sprites: Map<number, null | Sprite>;
	serverItems: Map<number, null | ServerItem>;
	things: Map<string, { id: number; data: null | ThingType; category: ThingCategory }>;
}

const noChanges = (): Changes => ({ datDirty: false, things: new Map(), sprites: new Map(), serverIds: new Set() });

const noBaselines = (): Baselines => ({ things: new Map(), sprites: new Map(), serverItems: new Map() });

const blankSprite = (data: AssetData, id: number): Sprite => ({
	id,
	isEmpty: true,
	transparent: data.transparency,
	rgbaPixels: new Uint8Array(4096),
	compressedPixels: new Uint8Array(0)
});

export const useChangeTracking = () => {
	const [changes, setChanges] = React.useState<Changes>(noChanges);
	const changesRef = React.useRef(changes);
	const baselinesRef = React.useRef<Baselines>(noBaselines());

	const publish = React.useCallback((next: Changes) => {
		changesRef.current = next;
		setChanges(next);
	}, []);

	const trackEdit = React.useCallback(
		(data: AssetData, before: EditSnapshot, after: EditSnapshot) => {
			const baselines = baselinesRef.current;
			const things = new Map(changesRef.current.things);
			const sprites = new Map(changesRef.current.sprites);
			const serverIds = new Set(changesRef.current.serverIds);

			for (const [key, { id, category }] of after.things) {
				const previous = before.things.get(key)?.thing ?? null;
				if (!things.has(key)) baselines.things.set(key, { id, category, data: previous });
				const thing = getCategoryMap(data, category).get(id) ?? null;
				const baseline = baselines.things.get(key);
				if (baseline && sameState(thing, baseline.data)) {
					things.delete(key);
					baselines.things.delete(key);
				} else {
					things.set(key, { id, category, data: { ...(thing ?? createThingType(id, category, TIBIA_FORMAT_CONFIG)) } });
				}
			}

			for (const id of after.sprites.keys()) {
				if (!sprites.has(id)) baselines.sprites.set(id, before.sprites.get(id) ?? null);
				const sprite = data.sprites.get(id) ?? null;
				if (baselines.sprites.has(id) && sameSprite(sprite, baselines.sprites.get(id)!)) {
					sprites.delete(id);
					baselines.sprites.delete(id);
				} else {
					sprites.set(id, sprite ?? blankSprite(data, id));
				}
			}

			for (const id of after.serverItems.keys()) {
				if (!serverIds.has(id)) baselines.serverItems.set(id, before.serverItems.get(id) ?? null);
				const item = data.serverItems?.items.get(id) ?? null;
				if (baselines.serverItems.has(id) && sameState(item, baselines.serverItems.get(id))) {
					serverIds.delete(id);
					baselines.serverItems.delete(id);
				} else {
					serverIds.add(id);
				}
			}

			publish({ ...changesRef.current, things, sprites, serverIds });
		},
		[publish]
	);

	const markServerItemsModified = React.useCallback(
		(ids: Iterable<number>) => {
			const serverIds = new Set(changesRef.current.serverIds);
			for (const id of ids) {
				serverIds.add(id);
				baselinesRef.current.serverItems.delete(id);
			}
			publish({ ...changesRef.current, serverIds });
		},
		[publish]
	);

	const forgetServerChanges = React.useCallback(() => {
		baselinesRef.current.serverItems.clear();
		publish({ ...changesRef.current, serverIds: new Set() });
	}, [publish]);

	const markDatDirty = React.useCallback(() => publish({ ...changesRef.current, datDirty: true }), [publish]);

	const clearChanges = React.useCallback(() => {
		baselinesRef.current = noBaselines();
		publish(noChanges());
	}, [publish]);

	const hasChanges = React.useCallback(() => {
		const { things, sprites, datDirty, serverIds } = changesRef.current;
		return datDirty || things.size > 0 || sprites.size > 0 || serverIds.size > 0;
	}, []);

	const pendingChanges = React.useCallback(() => {
		const originalItems: ModifiedThings = new Map();
		for (const [key, { id, data, category }] of baselinesRef.current.things) {
			if (data) originalItems.set(key, { id, data, category });
		}
		return { ...changesRef.current, originalItems };
	}, []);

	return {
		changes,
		trackEdit,
		hasChanges,
		markDatDirty,
		clearChanges,
		pendingChanges,
		forgetServerChanges,
		markServerItemsModified
	};
};
