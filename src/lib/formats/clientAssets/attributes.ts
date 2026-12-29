import type { ClientAttribute } from '../tibia/types';

const VOCATIONS: Record<number, string> = {
	0: 'None',
	5: 'Monk',
	4: 'Druid',
	'-1': 'Any',
	1: 'Knight',
	2: 'Paladin',
	3: 'Sorcerer',
	10: 'Promoted'
};

const WEAPON_TYPES: Record<number, string> = {
	2: 'Axe',
	5: 'Bow',
	3: 'Club',
	4: 'Fist',
	1: 'Sword',
	6: 'Crossbow',
	8: 'Throwing',
	7: 'Wand / Rod'
};

const GEM_QUALITIES = ['Lesser', 'Regular', 'Greater'];
const GEM_VOCATIONS = ['Knight', 'Paladin', 'Sorcerer', 'Druid', 'Monk'];

interface AttributeDefinition {
	label: string;
	refersToItem?: boolean;
	format?: (values: number[]) => string;
}

const formatNumber = ([value]: number[]): string => String(value);

const nameOf = (names: string[] | Record<number, string>, value: number): string =>
	(names as Record<number, string>)[value] ?? `Unknown (${value})`;

const ATTRIBUTES: Record<number, AttributeDefinition> = {
	42: { label: 'Corpse' },
	55: { label: 'Expires' },
	53: { label: 'Wears Out' },
	71: { label: 'Hook East' },
	45: { label: 'Ammunition' },
	47: { label: 'Reportable' },
	70: { label: 'Hook South' },
	54: { label: 'Clock Expire' },
	56: { label: 'Expire Stops' },
	43: { label: 'Player Corpse' },
	59: { label: 'Dual Wielding' },
	57: { label: 'Decoration Kit' },
	46: { label: 'Show Off Socket' },
	49: { label: 'Reverse Addons East' },
	50: { label: 'Reverse Addons West' },
	51: { label: 'Reverse Addons South' },
	52: { label: 'Reverse Addons North' },
	63: { format: formatNumber, label: 'Minimum Level' },
	61: { format: formatNumber, label: 'Proficiency ID' },
	60: { format: formatNumber, label: 'Imbuement Slots' },
	72: { format: formatNumber, label: 'Transparency Level' },
	48: { format: formatNumber, label: 'Upgrade Classification' },
	41: { refersToItem: true, format: formatNumber, label: 'Expires From' },
	44: { refersToItem: true, format: formatNumber, label: 'Cyclopedia Item' },
	64: { label: 'Weapon Type', format: ([value]) => nameOf(WEAPON_TYPES, value) },
	62: { label: 'Vocations', format: (values) => values.map((value) => nameOf(VOCATIONS, value)).join(', ') },
	58: {
		label: 'Skill Wheel Gem',
		format: ([quality, vocation]) => `${nameOf(GEM_QUALITIES, quality)}, ${nameOf(GEM_VOCATIONS, vocation)}`
	}
};

const NPC_OFFERS_FLAG = 40;

export const CLIENT_FLAG_FILTERS = [
	{ display: 'NPC Offers', property: `client:${NPC_OFFERS_FLAG}` },
	...Object.entries(ATTRIBUTES).map(([id, { label }]) => ({ display: label, property: `client:${id}` }))
].sort((a, b) => a.display.localeCompare(b.display));

export interface AttributeDescription {
	label: string;
	value: string;
	itemId?: number;
}

export const describeAttribute = ({ id, values }: ClientAttribute): AttributeDescription => {
	const definition = ATTRIBUTES[id];
	if (!definition) return { label: `Flag ${id}`, value: values.join(', ') };
	return {
		label: definition.label,
		value: definition.format?.(values) ?? 'Yes',
		itemId: definition.refersToItem ? values[0] : undefined
	};
};
