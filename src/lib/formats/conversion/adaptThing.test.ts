import type { ThingType, FrameGroup } from '../tibia/types';

import { test, expect } from 'bun:test';

import { adaptThing } from './adaptThing';
import { ThingCategory, MarketCategory, createThingType, TIBIA_FORMAT_CONFIG } from '../tibia/types';

const CLIENT_ASSETS = { frameGroups: true, version: Infinity };

const thing = (category: ThingCategory, values: Partial<ThingType>): ThingType => ({
	...createThingType(1, category, TIBIA_FORMAT_CONFIG),
	width: 1,
	height: 1,
	layers: 1,
	patternX: 1,
	patternY: 1,
	patternZ: 1,
	...values
});

const group = (type: number, spriteIndex: number[], values: Partial<FrameGroup> = {}): FrameGroup => ({
	type,
	width: 1,
	height: 1,
	layers: 1,
	patternX: 1,
	patternY: 1,
	patternZ: 1,
	spriteIndex,
	exactSize: 32,
	frames: spriteIndex.length,
	isAnimation: spriteIndex.length > 1,
	...values
});

test('a classic outfit is split into idle and walking groups', () => {
	const outfit = thing(ThingCategory.OUTFIT, { frames: 3, patternX: 2, spriteIndex: [1, 2, 3, 4, 5, 6] });
	const [idle, walking] = adaptThing(outfit, CLIENT_ASSETS).frameGroupsData!;
	expect([idle.frames, idle.spriteIndex, walking.frames, walking.spriteIndex]).toEqual([1, [1, 2], 2, [3, 4, 5, 6]]);
	expect(walking.frameDurations).toEqual([
		{ minimum: 300, maximum: 300 },
		{ minimum: 300, maximum: 300 }
	]);
});

test('an outfit that is always animated keeps a single group', () => {
	const outfit = thing(ThingCategory.OUTFIT, { frames: 3, animateAlways: true, spriteIndex: [1, 2, 3] });
	expect(adaptThing(outfit, CLIENT_ASSETS).frameGroupsData!.map((g) => g.spriteIndex)).toEqual([[1, 2, 3]]);
});

test('frame groups become the three classic frames', () => {
	const outfit = thing(ThingCategory.OUTFIT, { frameGroupsData: [group(0, [1]), group(1, [10, 11, 12, 13, 14, 15, 16, 17])] });
	const classic = adaptThing(outfit, { version: 860, frameGroups: false });
	expect([classic.frames, classic.spriteIndex, classic.frameGroupsData]).toEqual([3, [1, 10, 14], undefined]);
});

test('groups of different sizes only use the walking sprites', () => {
	const walking = group(1, [10, 11, 12, 13], { width: 2, frames: 2 });
	const outfit = thing(ThingCategory.OUTFIT, { frameGroupsData: [group(0, [1]), walking] });
	expect(adaptThing(outfit, { version: 1000, frameGroups: false }).spriteIndex).toEqual([10, 11, 10, 11, 12, 13]);
});

test('mounted sprites are removed before 8.70 and kept after it', () => {
	const outfit = thing(ThingCategory.OUTFIT, { frames: 2, patternZ: 2, spriteIndex: [1, 2, 3, 4] });
	const old = adaptThing(outfit, { version: 860, frameGroups: false });
	expect([old.patternZ, old.spriteIndex]).toEqual([1, [1, 3]]);
	expect(adaptThing(outfit, { version: 870, frameGroups: false }).spriteIndex).toEqual([1, 2, 3, 4]);
});

test('flags unknown to the target version are dropped', () => {
	const item = thing(ThingCategory.ITEM, {
		wrappable: true,
		spriteIndex: [1],
		isMarketItem: true,
		marketCategory: MarketCategory.Soul_Cores
	});
	const old = adaptThing(item, { version: 860, frameGroups: false });
	expect([old.isMarketItem, old.wrappable]).toEqual([false, false]);
	const recent = adaptThing(item, { version: 1098, frameGroups: true });
	expect([recent.isMarketItem, recent.wrappable, recent.marketCategory]).toEqual([true, true, MarketCategory.Others]);
	expect(adaptThing(item, CLIENT_ASSETS).marketCategory).toBe(MarketCategory.Soul_Cores);
});
