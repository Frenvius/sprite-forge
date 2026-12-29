import type { ThingType, FrameGroup } from '~/lib/formats/tibia';

import { test, expect, describe } from 'bun:test';

import { createThingType, TIBIA_FORMAT_CONFIG } from '~/lib/formats/tibia';
import { viewGroup, updateDraft, rebaseDraft, draftUpdates, isDraftDirty, resizeSpriteIndex } from './thingDraft';

const thing = (updates: Partial<ThingType> = {}): ThingType => ({
	...createThingType(100, 'item', TIBIA_FORMAT_CONFIG),
	spriteIndex: [7],
	...updates
});

const group = (type: number, frames: number): FrameGroup => ({
	type,
	frames,
	width: 1,
	height: 1,
	layers: 1,
	patternX: 1,
	patternY: 1,
	patternZ: 1,
	exactSize: 32,
	isAnimation: frames > 1,
	spriteIndex: Array.from({ length: frames }, (_, index) => type * 10 + index),
	frameDurations: Array.from({ length: frames }, () => ({ minimum: 300, maximum: 300 }))
});

const outfit = () => {
	const frameGroupsData = [group(0, 1), group(1, 3)];
	return viewGroup(thing({ frameGroupsData, category: 'outfit' }), 0);
};

const SINGLE = { width: 1, height: 1, layers: 1, frames: 1, patternX: 1, patternY: 1, patternZ: 1 };

describe('resizeSpriteIndex', () => {
	test('keeps every sprite at its own tile when the width grows', () => {
		const source = { ...SINGLE, frames: 2, spriteIndex: [5, 6] };
		expect(resizeSpriteIndex(source, { ...SINGLE, width: 2, frames: 2 })).toEqual([5, 0, 6, 0]);
	});

	test('drops only the tiles outside the new size', () => {
		const source = { ...SINGLE, width: 2, height: 2, spriteIndex: [193, 195, 196, 194] };
		expect(resizeSpriteIndex(source, { ...SINGLE, height: 2 })).toEqual([193, 196]);
	});
});

describe('drafts', () => {
	test('an outfit draft that was only viewed through another group is clean', () => {
		const base = outfit();
		expect(isDraftDirty({ base, draft: viewGroup(base, 1) })).toBe(false);
	});

	test('saving the walking group leaves the top level fields on the idle one', () => {
		const base = outfit();
		const durations = [1, 2, 3].map((value) => ({ minimum: value, maximum: value }));
		const draft = updateDraft(viewGroup(base, 1), 1, { frameDurations: durations });
		const updates = draftUpdates({ base, draft });
		expect(Object.keys(updates)).toEqual(['frameGroupsData']);
		expect(updates.frameGroupsData![1].frameDurations).toEqual(durations);
	});

	test('rebasing keeps the pending edit and takes the change made elsewhere', () => {
		const base = thing();
		const draft = { ...base, stackable: true };
		const rebased = rebaseDraft({ base, draft, selectedGroup: 0 }, thing({ spriteIndex: [9], marketName: 'new' }));
		expect([rebased.draft.stackable, rebased.draft.marketName, rebased.draft.spriteIndex]).toEqual([true, 'new', [9]]);
	});

	test('rebasing merges frame groups field by field', () => {
		const base = outfit();
		const draft = updateDraft(viewGroup(base, 1), 1, { exactSize: 64 });
		const current = outfit();
		current.frameGroupsData![1].loopCount = 4;
		const rebased = rebaseDraft({ base, draft, selectedGroup: 1 }, current);
		expect([rebased.draft.exactSize, rebased.draft.loopCount]).toEqual([64, 4]);
		expect(rebased.draft.frameGroupsData![1]).toMatchObject({ loopCount: 4, exactSize: 64 });
	});
});
