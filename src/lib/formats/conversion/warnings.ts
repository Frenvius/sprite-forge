import type { ConversionTarget } from './index';
import type { AssetData, ThingType } from '../tibia/types';

const OFFICIAL_TILE_LIMIT = 2;

interface Loss {
	message: string;
	affects: (thing: ThingType) => boolean;
}

const groupCount = (thing: ThingType): number => thing.frameGroupsData?.length ?? 0;

const textureDepth = (thing: ThingType): number =>
	Math.max(thing.patternZ, ...(thing.frameGroupsData ?? []).map((group) => group.patternZ));

const exceedsOfficialSize = (thing: ThingType): boolean =>
	[thing, ...(thing.frameGroupsData ?? [])].some(({ width, height }) => Math.max(width, height) > OFFICIAL_TILE_LIMIT);

const CLIENT_ASSETS_LOSSES: Loss[] = [
	{
		affects: exceedsOfficialSize,
		message: 'Larger than 64x64 pixels, which the official 12+ clients cannot show'
	},
	{
		affects: (thing) => thing.hasBones || thing.floorChange || thing.hasCharges,
		message: 'Bones, floor change and charges flags are dropped, 12+ does not have them'
	}
];

const classicLosses = (version: number, frameDurations: boolean): Loss[] => [
	{
		affects: (thing) => !!thing.clientDetails,
		message: '12+ client attributes are dropped, classic files cannot store them'
	},
	{
		message: 'Market data is dropped, it starts at 9.40',
		affects: (thing) => version < 940 && thing.isMarketItem
	},
	{
		affects: (thing) => version < 1057 && groupCount(thing) > 1,
		message: 'Idle and walking groups become the three classic walking frames'
	},
	{
		affects: (thing) => version >= 860 && thing.floorChange,
		message: 'Floor change flags are dropped, they end at 8.54'
	},
	{
		message: 'Bones are dropped, they start at 7.80',
		affects: (thing) => version < 780 && thing.hasBones
	},
	{
		message: 'Charges flags are dropped, only 7.80 to 8.54 have them',
		affects: (thing) => (version < 780 || version >= 860) && thing.hasCharges
	},
	{
		affects: (thing) => !thing.isMarketItem && !!thing.marketName,
		message: 'Names of objects outside the market are dropped, classic files only keep market names'
	},
	{
		message: 'Mounted sprites are dropped, they start at 8.70',
		affects: (thing) => version < 870 && thing.category === 'outfit' && textureDepth(thing) > 1
	},
	{
		message: 'Custom frame durations are dropped, they start at 10.50',
		affects: (thing) =>
			!frameDurations && thing.category !== 'outfit' && thing.frames > 1 && (thing.frameDurations ?? []).length > 0
	},
	{
		message: 'Wrap and top effect flags are dropped, they start at 10.90',
		affects: (thing) => version < 1090 && (thing.wrappable || thing.unwrappable || thing.topEffect)
	}
];

export const conversionWarnings = (data: AssetData, target: ConversionTarget): string[] => {
	const things = [data.items, data.outfits, data.effects, data.missiles].flatMap((category) => Array.from(category.values()));
	const losses =
		target.kind === 'classic' ? classicLosses(target.version.value, target.version.supportsFrameDurations) : CLIENT_ASSETS_LOSSES;
	const warnings = losses.flatMap(({ affects, message }) => {
		const count = things.filter(affects).length;
		return count > 0 ? [`${message}: ${count.toLocaleString()} object${count === 1 ? '' : 's'}.`] : [];
	});
	const becomesOpaque = target.kind === 'classic' && data.transparency && !target.transparency;
	return becomesOpaque ? [...warnings, 'Semi-transparent pixels become fully opaque or fully invisible.'] : warnings;
};
