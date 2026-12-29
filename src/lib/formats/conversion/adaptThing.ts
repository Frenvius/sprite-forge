import type { FrameGroup, FrameDuration, ThingType as Thing } from '../tibia/types';

import { ThingCategory, MarketCategory } from '../tibia/types';

const DEPTH_VERSION = 755;
const MOUNTS_VERSION = 870;
const MARKET_VERSION = 940;
const WRAPPING_VERSION = 1090;
const CLASSIC_OUTFIT_FRAMES = 3;
const LAST_CLASSIC_MARKET_CATEGORY = MarketCategory.Creature_Products;

const DEFAULT_DURATIONS: Record<string, number> = {
	[ThingCategory.ITEM]: 500,
	[ThingCategory.OUTFIT]: 300,
	[ThingCategory.EFFECT]: 100,
	[ThingCategory.MISSILE]: 100
};

export interface ThingTarget {
	version: number;
	frameGroups: boolean;
}

type Texture = Omit<FrameGroup, 'type'>;

const frameTiles = (texture: Texture): number =>
	texture.width * texture.height * texture.layers * texture.patternX * texture.patternY * texture.patternZ;

const framesOf = (texture: Texture, frames: number[]): number[] => {
	const size = frameTiles(texture);
	return frames.flatMap((frame) => texture.spriteIndex.slice(frame * size, (frame + 1) * size));
};

const range = (start: number, end: number): number[] => Array.from({ length: end - start }, (_, index) => start + index);

const textureOf = (thing: Texture): Texture => ({
	width: thing.width,
	height: thing.height,
	layers: thing.layers,
	frames: thing.frames,
	patternX: thing.patternX,
	patternY: thing.patternY,
	patternZ: thing.patternZ,
	exactSize: thing.exactSize,
	loopCount: thing.loopCount,
	startFrame: thing.startFrame,
	isAnimation: thing.frames > 1,
	animationMode: thing.animationMode,
	spriteIndex: thing.spriteIndex ?? [],
	frameDurations: thing.frameDurations
});

const withDurations = <T extends Texture>(texture: T, duration: number): T => {
	const isAnimation = texture.frames > 1;
	const known = texture.frameDurations ?? [];
	const frameDurations: FrameDuration[] = isAnimation
		? range(0, texture.frames).map((frame) => known[frame] ?? { minimum: duration, maximum: duration })
		: [];
	return { ...texture, isAnimation, frameDurations };
};

const selectFrames = (texture: Texture, frames: number[]): Texture => ({
	...texture,
	loopCount: 0,
	startFrame: 0,
	animationMode: 0,
	frames: frames.length,
	spriteIndex: framesOf(texture, frames),
	frameDurations: (texture.frameDurations ?? []).length > 0 ? frames.map((frame) => texture.frameDurations![frame]) : []
});

const withoutDepth = <T extends Texture>(texture: T): T => {
	if (texture.patternZ <= 1) return texture;
	const size = frameTiles(texture);
	const kept = size / texture.patternZ;
	const spriteIndex = range(0, texture.frames).flatMap((frame) => texture.spriteIndex.slice(frame * size, frame * size + kept));
	return { ...texture, spriteIndex, patternZ: 1 };
};

const sameShape = (a: Texture, b: Texture): boolean =>
	a.width === b.width &&
	a.height === b.height &&
	a.layers === b.layers &&
	a.patternX === b.patternX &&
	a.patternY === b.patternY &&
	a.patternZ === b.patternZ;

const splitFrames = (outfit: Thing): FrameGroup[] => {
	const texture = textureOf(outfit);
	if (outfit.animateAlways || texture.frames < CLASSIC_OUTFIT_FRAMES) return [{ ...texture, type: 0 }];
	return [
		{ ...selectFrames(texture, [0]), type: 0 },
		{ ...selectFrames(texture, range(1, texture.frames)), type: 1 }
	];
};

const mergeGroups = ([idle, walking]: Texture[]): Texture => {
	if (!walking) return idle;
	const opposite = walking.frames > 4 ? 4 : Math.min(1, walking.frames - 1);
	const standing = sameShape(idle, walking) ? framesOf(idle, [0]) : framesOf(walking, [0]);
	const merged = selectFrames(walking, [0, 0, opposite]);
	const size = frameTiles(walking);
	return { ...merged, frameDurations: [], spriteIndex: [...standing, ...merged.spriteIndex.slice(size)] };
};

const applyTexture = (
	thing: Thing,
	{ loopCount = 0, startFrame = 0, animationMode = 0, frameDurations = [], ...texture }: Texture
) => ({
	...thing,
	...texture,
	loopCount,
	startFrame,
	animationMode,
	frameDurations
});

const adaptOutfit = (thing: Thing, target: ThingTarget): Thing => {
	const duration = DEFAULT_DURATIONS[ThingCategory.OUTFIT];
	const adapt = <T extends Texture>(texture: T): T =>
		withDurations(target.version < MOUNTS_VERSION ? withoutDepth(texture) : texture, duration);
	const groups = thing.frameGroupsData ?? [];

	if (!target.frameGroups) {
		const texture = adapt(groups.length > 0 ? mergeGroups(groups.map(textureOf)) : textureOf(thing));
		return { ...applyTexture(thing, texture), frameGroupsData: undefined };
	}
	const frameGroupsData = (groups.length > 0 ? groups : splitFrames(thing)).map(adapt);
	return { ...applyTexture(thing, textureOf(frameGroupsData[0])), frameGroupsData };
};

const adaptFlags = (thing: Thing, version: number): Thing => {
	const wraps = version >= WRAPPING_VERSION;
	const isClassicTarget = Number.isFinite(version);
	return {
		...thing,
		topEffect: thing.topEffect && wraps,
		wrappable: thing.wrappable && wraps,
		unwrappable: thing.unwrappable && wraps,
		isMarketItem: thing.isMarketItem && version >= MARKET_VERSION,
		marketCategory:
			isClassicTarget && thing.marketCategory > LAST_CLASSIC_MARKET_CATEGORY ? MarketCategory.Others : thing.marketCategory
	};
};

export const adaptThing = (thing: Thing, target: ThingTarget): Thing => {
	const adapted = adaptFlags(thing, target.version);
	if (thing.category === ThingCategory.OUTFIT) return adaptOutfit(adapted, target);
	const texture = textureOf(adapted);
	const supported = target.version < DEPTH_VERSION ? withoutDepth(texture) : texture;
	return applyTexture(adapted, withDurations(supported, DEFAULT_DURATIONS[thing.category] ?? 100));
};
