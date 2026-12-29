import type { ThingType, FrameGroup } from '~/lib/formats/tibia';

import { sameState } from '~/usecase/util/editHistory';

type Texture = Omit<FrameGroup, 'type'>;
type Dimensions = Pick<ThingType, 'width' | 'height' | 'layers' | 'frames' | 'patternX' | 'patternY' | 'patternZ'>;

export interface ThingDraft {
	base: ThingType;
	draft: ThingType;
	selectedGroup: number;
}

export const MAX_THING_SPRITES = 4096;

const DIMENSIONS = ['width', 'height', 'layers', 'patternX', 'patternY', 'patternZ', 'frames'] as const;

const TEXTURE_KEYS = [
	...DIMENSIONS,
	'exactSize',
	'loopCount',
	'startFrame',
	'spriteIndex',
	'isAnimation',
	'animationMode',
	'frameDurations'
] as const;

const DIMENSION_KEYS = new Set<string>(DIMENSIONS);
const GROUP_KEYS = new Set<string>(TEXTURE_KEYS);

export const isDimension = (property: string): property is keyof Dimensions => DIMENSION_KEYS.has(property);

export const isGroupProperty = (property: string): boolean => GROUP_KEYS.has(property);

export const spriteTotal = (size: Dimensions): number => DIMENSIONS.reduce((total, key) => total * size[key], 1);

export const textureOf = (source: Texture): Texture => ({
	width: source.width,
	height: source.height,
	layers: source.layers,
	frames: source.frames,
	patternX: source.patternX,
	patternY: source.patternY,
	patternZ: source.patternZ,
	exactSize: source.exactSize,
	isAnimation: source.isAnimation,
	loopCount: source.loopCount ?? 0,
	startFrame: source.startFrame ?? 0,
	spriteIndex: source.spriteIndex ?? [],
	animationMode: source.animationMode ?? 0,
	frameDurations: source.frameDurations ?? []
});

export const viewGroup = (thing: ThingType, index: number): ThingType => {
	const group = thing.frameGroupsData?.[index];
	return group ? ({ ...thing, ...textureOf(group) } as ThingType) : { ...thing };
};

export const initialGroupIndex = (thing: ThingType): number => ((thing.frameGroupsData?.length ?? 0) > 1 ? 1 : 0);

export const withFrameGroups = (thing: ThingType): ThingType => {
	if (thing.frameGroupsData && thing.frameGroupsData.length > 0) return thing;
	return { ...thing, frameGroupsData: [{ ...textureOf(thing), type: 0 }] };
};

const updateGroup = (thing: ThingType, index: number, updates: Partial<FrameGroup>): ThingType => {
	if (!thing.frameGroupsData?.[index]) return thing;
	const frameGroupsData = thing.frameGroupsData.map((group, position) => (position === index ? { ...group, ...updates } : group));
	return { ...thing, frameGroupsData };
};

export const updateDraft = (thing: ThingType, groupIndex: number, updates: Partial<ThingType>): ThingType => {
	const next = { ...thing, ...updates };
	const groupUpdates = Object.fromEntries(Object.entries(updates).filter(([key]) => isGroupProperty(key)));
	return Object.keys(groupUpdates).length > 0 ? updateGroup(next, groupIndex, groupUpdates) : next;
};

export const resizeSpriteIndex = (source: Dimensions & { spriteIndex: number[] }, target: Dimensions): number[] => {
	const resized = new Array<number>(spriteTotal(target)).fill(0);
	const position = new Array<number>(DIMENSIONS.length).fill(0);

	for (let index = 0; index < resized.length; index++) {
		let origin = 0;
		let stride = 1;
		let inside = true;
		for (let axis = 0; axis < DIMENSIONS.length; axis++) {
			const size = source[DIMENSIONS[axis]];
			if (position[axis] >= size) inside = false;
			origin += position[axis] * stride;
			stride *= size;
		}
		if (inside) resized[index] = source.spriteIndex[origin] ?? 0;

		for (let axis = 0; axis < DIMENSIONS.length; axis++) {
			position[axis]++;
			if (position[axis] < target[DIMENSIONS[axis]]) break;
			position[axis] = 0;
		}
	}
	return resized;
};

export const storedForm = (thing: ThingType): ThingType => (thing.frameGroupsData?.length ? viewGroup(thing, 0) : thing);

export const draftUpdates = ({ base, draft }: Pick<ThingDraft, 'base' | 'draft'>): Partial<ThingType> => {
	const before = storedForm(base) as unknown as Record<string, unknown>;
	const after = storedForm(draft) as unknown as Record<string, unknown>;
	const updates: Record<string, unknown> = {};
	for (const key of Object.keys(after)) if (!sameState(before[key], after[key])) updates[key] = after[key];
	return updates as Partial<ThingType>;
};

export const isDraftDirty = (draft: Pick<ThingDraft, 'base' | 'draft'>): boolean => Object.keys(draftUpdates(draft)).length > 0;

const rebaseRecord = <T extends object>(base: T, draft: T, current: T): T => {
	const merged = { ...current };
	for (const key of Object.keys(draft) as Array<keyof T>) {
		if (!sameState(base[key], draft[key])) merged[key] = draft[key];
	}
	return merged;
};

const fitSpriteIndex = <T extends Dimensions & { spriteIndex: number[] }>(texture: T, source: T): T =>
	texture.spriteIndex.length === spriteTotal(texture) ? texture : { ...texture, spriteIndex: resizeSpriteIndex(source, texture) };

export const rebaseDraft = ({ base, draft, selectedGroup }: ThingDraft, current: ThingType): ThingDraft => {
	const baseGroups = base.frameGroupsData ?? [];
	const draftGroups = draft.frameGroupsData ?? [];
	const currentGroups = current.frameGroupsData ?? [];
	const groupsAlign = baseGroups.length === draftGroups.length && draftGroups.length === currentGroups.length;

	if (draftGroups.length === 0) {
		return { selectedGroup, base: current, draft: fitSpriteIndex(rebaseRecord(base, draft, current), draft) };
	}
	const frameGroupsData = groupsAlign
		? draftGroups.map((group, index) => fitSpriteIndex(rebaseRecord(baseGroups[index], group, currentGroups[index]), group))
		: draftGroups;
	const merged = { ...rebaseRecord(storedForm(base), storedForm(draft), current), frameGroupsData };
	return { selectedGroup, base: current, draft: viewGroup(merged, selectedGroup) };
};

const VALUE_LIMITS: Record<string, [number, number]> = {
	exactSize: [1, 255],
	startFrame: [-1, 127],
	offsetX: [-32768, 32767],
	offsetY: [-32768, 32767],
	loopCount: [0, 2147483647]
};

export const parsePropertyNumber = (property: string, value: number | string): null | number => {
	const parsed = typeof value === 'string' && value.trim() === '' ? NaN : Math.trunc(Number(value));
	if (!Number.isFinite(parsed)) return null;
	const [min, max] = isDimension(property) ? [1, 255] : (VALUE_LIMITS[property] ?? [0, 65535]);
	return Math.min(max, Math.max(min, parsed));
};

const PLACEMENT_KEYS = new Set(['id', 'category', 'frameGroups', 'clientDetails', 'texturePatterns', 'frameGroupsData']);

export const withoutTexture = (thing: ThingType): Partial<ThingType> =>
	Object.fromEntries(Object.entries(thing).filter(([key]) => !isGroupProperty(key) && !PLACEMENT_KEYS.has(key)));
