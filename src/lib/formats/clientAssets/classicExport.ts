import type { AssetData, ThingType } from '../tibia/types';
import type { ClassicExportResult, ClassicExportRequest } from '../registry';

import { invoke } from '@tauri-apps/api/core';

import { writeOtfiFile } from '../tibia/loader';
import { collectReferencedSpriteIds } from '../tibia/transfer';
import { MarketCategory, CLIENT_VERSIONS } from '../tibia/types';
import { ByteWriter, compileDatFile, collectModifiedSprites, writeSpriteModifications } from '../tibia/compiler';

const CLASSIC_VERSION = 1098;
const LAST_CLASSIC_MARKET_CATEGORY = MarketCategory.Creature_Products;
const STEPS = 3;

const decodeRemap = (response: ArrayBuffer): Map<number, number> => {
	const view = new DataView(response);
	const remap = new Map<number, number>();
	for (let offset = 0; offset < view.byteLength; offset += 8) {
		remap.set(view.getUint32(offset, true), view.getUint32(offset + 4, true));
	}
	return remap;
};

const toClassicThing = (thing: ThingType, remap: Map<number, number>): ThingType => {
	const remapIndex = (spriteIndex: number[]): number[] => spriteIndex.map((id) => remap.get(id) ?? 0);
	return {
		...thing,
		spriteIndex: remapIndex(thing.spriteIndex ?? []),
		marketCategory: thing.marketCategory > LAST_CLASSIC_MARKET_CATEGORY ? MarketCategory.Others : thing.marketCategory,
		frameGroupsData: thing.frameGroupsData?.map((group) => ({ ...group, spriteIndex: remapIndex(group.spriteIndex ?? []) }))
	};
};

const toClassicThings = (things: Map<number, ThingType>, remap: Map<number, number>): Map<number, ThingType> =>
	new Map(Array.from(things, ([id, thing]) => [id, toClassicThing(thing, remap)]));

const exportSprites = async (
	{ data, modifiedItems, modifiedSprites }: ClassicExportRequest,
	sprPath: string,
	signature: number
): Promise<Map<number, number>> => {
	const usedIds = collectReferencedSpriteIds([
		...data.items.values(),
		...data.outfits.values(),
		...data.effects.values(),
		...data.missiles.values()
	]);
	const changedIds = new Set([...collectModifiedSprites(data, modifiedItems).keys(), ...modifiedSprites.keys()]);

	const payload = new ByteWriter(4 << 20);
	payload.str(data.sprPath!);
	payload.str(sprPath);
	payload.u32(signature);
	payload.u32Array(usedIds);
	writeSpriteModifications(payload, data, changedIds);
	return decodeRemap(await invoke<ArrayBuffer>('export_classic_spr', payload.finish()));
};

export const exportClassic = async (request: ClassicExportRequest): Promise<ClassicExportResult> => {
	const { data, onProgress } = request;
	const version = CLIENT_VERSIONS.find((v) => v.value === CLASSIC_VERSION)!;
	const basePath = request.datPath.replace(/\.dat$/i, '');
	const datPath = `${basePath}.dat`;
	const sprPath = `${basePath}.spr`;

	onProgress('Backing up existing files...', 0, STEPS);
	await Promise.all([datPath, sprPath].map((path) => invoke('backup_file', { path })));

	onProgress('Converting sprites...', 1, STEPS);
	const remap = await exportSprites(request, sprPath, version.sprSignature);

	onProgress('Writing DAT file...', 2, STEPS);
	const spritesCount = Array.from(remap.values()).reduce((highest, id) => Math.max(highest, id), 0);
	const classic: AssetData = {
		...data,
		datPath,
		sprPath,
		version,
		spritesCount,
		extended: true,
		frameGroups: true,
		transparency: false,
		frameDurations: true,
		items: toClassicThings(data.items, remap),
		outfits: toClassicThings(data.outfits, remap),
		effects: toClassicThings(data.effects, remap),
		missiles: toClassicThings(data.missiles, remap)
	};
	await compileDatFile(datPath, classic);
	await writeOtfiFile(datPath, classic);

	onProgress('Conversion complete', STEPS, STEPS);
	return { datPath, sprPath, spritesCount };
};
