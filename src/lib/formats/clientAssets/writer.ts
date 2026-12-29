import type { AssetData, ThingType } from '../tibia/types';

import { invoke } from '@tauri-apps/api/core';

import { withSheetProgress } from './progress';
import { ByteWriter, encodeThing, writeSpriteModifications } from '../tibia/compiler';

export interface ClientAssetsWrite {
	data: AssetData;
	create: boolean;
	catalogPath: string;
	changedSpriteIds: ReadonlySet<number>;
	onProgress: (stage: string, current: number, total: number) => void;
}

const encodeCategory = (writer: ByteWriter, things: Map<number, ThingType>): void => {
	writer.u32(things.size);
	for (const thing of things.values()) encodeThing(writer, thing);
};

export const encodeClientAssets = ({ data, create, catalogPath, changedSpriteIds }: ClientAssetsWrite): Uint8Array => {
	const writer = new ByteWriter(8 << 20);
	writer.str(catalogPath);
	writer.bool(create);
	writer.str(data.sprPath!);
	writer.bool(data.extended);
	writer.bool(data.transparency);
	for (const things of [data.items, data.outfits, data.effects, data.missiles]) encodeCategory(writer, things);
	writeSpriteModifications(writer, data, changedSpriteIds);
	return writer.finish();
};

export const writeClientAssets = async (write: ClientAssetsWrite): Promise<void> => {
	await invoke('backup_file', { path: write.catalogPath });
	await withSheetProgress('Writing sprite sheets...', write.onProgress, () =>
		invoke('write_client_assets', encodeClientAssets(write))
	);
};
