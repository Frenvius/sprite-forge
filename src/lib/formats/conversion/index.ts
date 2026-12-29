import type { CompileRequest } from '../registry';
import type { AssetData, ThingType, ClientVersion } from '../tibia/types';

import { invoke } from '@tauri-apps/api/core';

import { adaptThing } from './adaptThing';
import { writeOtfiFile } from '../tibia/loader';
import { writeClientAssets } from '../clientAssets/writer';
import { collectReferencedSpriteIds } from '../tibia/transfer';
import { ByteWriter, compileDatFile, collectModifiedSprites, writeSpriteModifications } from '../tibia/compiler';

const FRAME_GROUPS_VERSION = 1057;
const STEPS = 3;

export interface ClassicTarget {
	kind: 'classic';
	extended: boolean;
	transparency: boolean;
	version: ClientVersion;
}

export interface ClientAssetsTarget {
	kind: 'client-assets';
}

export type ConversionTarget = ClassicTarget | ClientAssetsTarget;

export interface ConversionRequest extends Pick<CompileRequest, 'data' | 'onProgress' | 'modifiedItems' | 'modifiedSprites'> {
	path: string;
	target: ConversionTarget;
}

const usesFrameGroups = ({ value }: ClientVersion): boolean => value >= FRAME_GROUPS_VERSION;

const mapThings = (data: AssetData, convert: (thing: ThingType) => ThingType) => {
	const convertAll = (things: Map<number, ThingType>) => new Map(Array.from(things, ([id, thing]) => [id, convert(thing)]));
	return {
		items: convertAll(data.items),
		outfits: convertAll(data.outfits),
		effects: convertAll(data.effects),
		missiles: convertAll(data.missiles)
	};
};

const allThings = ({ items, outfits, effects, missiles }: AssetData): ThingType[] => [
	...items.values(),
	...outfits.values(),
	...effects.values(),
	...missiles.values()
];

const changedSpriteIds = ({ data, modifiedItems, modifiedSprites }: ConversionRequest): Set<number> =>
	new Set([...collectModifiedSprites(data, modifiedItems).keys(), ...modifiedSprites.keys()]);

const decodeRemap = (response: ArrayBuffer): Map<number, number> => {
	const view = new DataView(response);
	const remap = new Map<number, number>();
	for (let offset = 0; offset < view.byteLength; offset += 8) {
		remap.set(view.getUint32(offset, true), view.getUint32(offset + 4, true));
	}
	return remap;
};

const remapSprites = (thing: ThingType, remap: Map<number, number>): ThingType => {
	const remapIndex = (spriteIndex: number[]): number[] => spriteIndex.map((id) => remap.get(id) ?? 0);
	return {
		...thing,
		spriteIndex: remapIndex(thing.spriteIndex ?? []),
		frameGroupsData: thing.frameGroupsData?.map((group) => ({ ...group, spriteIndex: remapIndex(group.spriteIndex ?? []) }))
	};
};

const exportSprites = async (request: ConversionRequest, adapted: AssetData, target: ClassicTarget, sprPath: string) => {
	const { data } = request;
	const payload = new ByteWriter(4 << 20);
	payload.str(data.sprPath!);
	payload.bool(data.extended);
	payload.str(sprPath);
	payload.bool(target.extended);
	payload.bool(data.transparency);
	payload.bool(target.transparency);
	payload.u32(target.version.sprSignature);
	payload.u32Array(collectReferencedSpriteIds(allThings(adapted)));
	writeSpriteModifications(payload, data, changedSpriteIds(request));
	return decodeRemap(await invoke<ArrayBuffer>('export_classic_spr', payload.finish()));
};

export const classicPaths = (path: string) => {
	const base = path.replace(/\.dat$/i, '');
	return { datPath: `${base}.dat`, sprPath: `${base}.spr`, otfiPath: `${base}.otfi` };
};

const convertToClassic = async (request: ConversionRequest, target: ClassicTarget): Promise<string> => {
	const { data, onProgress } = request;
	const { version, extended, transparency } = target;
	const { datPath, sprPath } = classicPaths(request.path);
	const frameGroups = usesFrameGroups(version);

	onProgress('Backing up existing files...', 0, STEPS);
	await Promise.all([datPath, sprPath].map((path) => invoke('backup_file', { path })));

	onProgress('Converting sprites...', 1, STEPS);
	const adapted: AssetData = {
		...data,
		...mapThings(data, (thing) => adaptThing(thing, { frameGroups, version: version.value }))
	};
	const remap = await exportSprites(request, adapted, target, sprPath);

	onProgress('Writing DAT file...', 2, STEPS);
	const converted: AssetData = {
		...adapted,
		...mapThings(adapted, (thing) => remapSprites(thing, remap)),
		datPath,
		sprPath,
		version,
		extended,
		frameGroups,
		transparency,
		frameDurations: version.supportsFrameDurations,
		spritesCount: Array.from(remap.values()).reduce((highest, id) => Math.max(highest, id), 0)
	};
	await compileDatFile(datPath, converted);
	await writeOtfiFile(datPath, converted);
	return datPath;
};

const convertToClientAssets = async (request: ConversionRequest): Promise<string> => {
	const { data, path, onProgress } = request;
	const target = { frameGroups: true, version: Infinity };
	await writeClientAssets({
		onProgress,
		create: true,
		catalogPath: path,
		changedSpriteIds: changedSpriteIds(request),
		data: { ...data, ...mapThings(data, (thing) => adaptThing(thing, target)) }
	});
	return path;
};

export const convertProject = (request: ConversionRequest): Promise<string> =>
	request.target.kind === 'classic' ? convertToClassic(request, request.target) : convertToClientAssets(request);
