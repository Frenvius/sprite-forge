import { join } from '@tauri-apps/api/path';

import { TIBIA_FORMAT_CONFIG } from './types';
import { type FormatHandler } from '../registry';
import { TIBIA_PROPERTY_SCHEMA } from './propertySchema';
import { optimizeSprites, previewOptimizeSprites } from './optimizer';
import { loadTibiaData, loadSpriteIds, loadSpriteIdsLz4 } from './loader';

TIBIA_FORMAT_CONFIG.properties = TIBIA_PROPERTY_SCHEMA;

export const tibiaHandler: FormatHandler = {
	id: 'tibia',
	kind: 'folder',
	convertible: true,
	alphaChannel: false,
	optimizerReadsDisk: true,
	optimize: optimizeSprites,
	config: TIBIA_FORMAT_CONFIG,
	exts: ['dat', 'spr', 'otfi'],
	previewOptimize: previewOptimizeSprites,

	loadDialogTitle: 'Select folder containing Tibia.dat and Tibia.spr',

	loadSprites: (data, ids) => loadSpriteIds(data.sprPath!, ids, data.transparency, data.sprites),
	loadSpritesLz4: (data, ids) => loadSpriteIdsLz4(data.sprPath!, ids, data.transparency, data.sprites),
	async load(req) {
		const datPath = req.datPath ?? (await join(req.folderPath, 'Tibia.dat'));
		const sprPath = req.sprPath ?? (await join(req.folderPath, 'Tibia.spr'));
		const data = await loadTibiaData(
			datPath,
			sprPath,
			undefined,
			req.transparency ? true : undefined,
			req.onProgress,
			{ extended: req.extended, frameGroups: req.frameGroups, frameDurations: req.improvedAnimations },
			{ otbPath: req.otbPath, xmlPath: req.xmlPath }
		);
		data.formatId = 'tibia';
		return { data, formatConfig: TIBIA_FORMAT_CONFIG };
	},

	async compile(req) {
		const { data, onProgress, modifiedItems, originalItems, forceDatWrite, modifiedSprites } = req;
		if (!data.datPath || !data.sprPath) {
			throw new Error('No data or file paths available for compilation');
		}

		const datChanged = modifiedItems.size > 0 || modifiedSprites.size > 0 || !!forceDatWrite || !!data.isNew;
		if (datChanged) {
			const { compileFiles } = await import('./compiler');
			await compileFiles({
				data,
				onProgress,
				forceDatWrite,
				modifiedItems,
				originalItems,
				datPath: data.datPath,
				sprPath: data.sprPath,
				directlyModifiedSprites: modifiedSprites
			});
		}

		const { saveServerItems } = await import('./otb');
		return saveServerItems(req, datChanged);
	}
};
