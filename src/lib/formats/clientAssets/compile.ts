import type { CompileResult, CompileRequest } from '../registry';

import { invoke } from '@tauri-apps/api/core';

import { writeClientAssets } from './writer';
import { planServerCopy } from './serverCopy';
import { saveServerItems } from '../tibia/otb';
import { recordVersion, captureBeforeSprites, collectModifiedSprites } from '../tibia/compiler';

const savedSpriteCount = async (sprPath: string): Promise<number> => {
	const header = await invoke<{ sprite_count: number }>('open_spr_file', { path: sprPath, extended: true });
	return header.sprite_count;
};

export const compileClientAssets = async (request: CompileRequest): Promise<CompileResult> => {
	const { data, onProgress, forceDatWrite, modifiedItems, originalItems, modifiedSprites: editedSprites } = request;
	if (!data.datPath || !data.sprPath) throw new Error('No client assets are open');

	const clientChanged = modifiedItems.size > 0 || editedSprites.size > 0 || !!forceDatWrite;
	const copyToServer = clientChanged ? await planServerCopy(request) : null;
	const serverResult = await saveServerItems(request, clientChanged);
	if (!clientChanged) return serverResult;

	const modifiedSprites = new Map([...collectModifiedSprites(data, modifiedItems), ...editedSprites]);
	const savedCount = await savedSpriteCount(data.sprPath);
	const savedSprites = new Map(Array.from(modifiedSprites).filter(([id]) => id <= savedCount));
	const beforeSprites = await captureBeforeSprites(data, data.sprPath, savedSprites);

	await writeClientAssets({
		data,
		onProgress,
		create: false,
		catalogPath: data.datPath,
		changedSpriteIds: new Set(modifiedSprites.keys())
	});
	await recordVersion({
		data,
		beforeSprites,
		modifiedItems,
		originalItems,
		datPath: data.datPath,
		modifiedSprites: savedSprites
	});
	return serverResult && copyToServer ? copyToServer(serverResult) : serverResult;
};
