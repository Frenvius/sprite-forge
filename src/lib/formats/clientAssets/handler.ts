import type { SchemaEntry } from '../tibia/propertySchema';
import type { FormatConfig, ClientVersion } from '../tibia/types';
import type { LoadResult, LoadRequest, FormatHandler } from '../registry';

import { invoke } from '@tauri-apps/api/core';

import { CATALOG_FILE } from './constants';
import { decodeAppearances } from './details';
import { openServerItems } from '../tibia/otb';
import { withSheetProgress } from './progress';
import { compileClientAssets } from './compile';
import { TIBIA_FORMAT_CONFIG } from '../tibia/types';
import { TIBIA_PROPERTY_SCHEMA } from '../tibia/propertySchema';
import { loadSpriteIds, loadSpriteIdsLz4 } from '../tibia/loader';

const FALLBACK_VERSION = 1200;

const CLIENT_DETAILS_SECTION: SchemaEntry = { column: 3, show: true, kind: 'custom', id: 'client-details' };

const CLIENT_ASSETS_CONFIG: FormatConfig = {
	...TIBIA_FORMAT_CONFIG,
	name: 'Tibia 11+',
	properties: [CLIENT_DETAILS_SECTION, ...TIBIA_PROPERTY_SCHEMA]
};

interface ClientAssets {
	sprPath: string;
	spriteCount: number;
	version: null | number;
	versionLabel: null | string;
}

const prepareClientAssets = (catalogPath: string, onProgress: LoadRequest['onProgress']): Promise<ClientAssets> =>
	withSheetProgress('Converting sprite sheets (first open after a change)...', onProgress, () =>
		invoke<ClientAssets>('prepare_client_assets', { catalogPath })
	);

const toClientVersion = ({ version, versionLabel }: ClientAssets): ClientVersion => ({
	datSignature: 0,
	sprSignature: 0,
	supportsExtended: true,
	supportsAlphaChannel: true,
	supportsFrameDurations: true,
	value: version ?? FALLBACK_VERSION,
	label: versionLabel ?? CLIENT_ASSETS_CONFIG.name
});

const loadClientAssets = async ({ otbPath, xmlPath, filePath, onProgress }: LoadRequest): Promise<LoadResult> => {
	if (!filePath) throw new Error('No asset catalog selected');

	onProgress?.('Reading asset catalog...', 0, 100);
	const assets = await prepareClientAssets(filePath, onProgress);

	onProgress?.('Parsing appearances...', 90, 100);
	const response = await invoke<ArrayBuffer>('parse_appearances_bin', { catalogPath: filePath });
	const appearances = decodeAppearances(new Uint8Array(response));

	const serverItems = await openServerItems({ otbPath, xmlPath }, appearances.items.keys());

	return {
		formatConfig: CLIENT_ASSETS_CONFIG,
		data: {
			otbPath,
			serverItems,
			extended: true,
			datPath: filePath,
			frameGroups: true,
			transparency: true,
			sprites: new Map(),
			frameDurations: true,
			sprPath: assets.sprPath,
			items: appearances.items,
			outfits: appearances.outfits,
			effects: appearances.effects,
			missiles: appearances.missiles,
			formatId: clientAssetsHandler.id,
			spritesCount: assets.spriteCount,
			version: toClientVersion(assets),
			itemsCount: appearances.itemsCount,
			outfitsCount: appearances.outfitsCount,
			effectsCount: appearances.effectsCount,
			xmlPath: serverItems?.xmlPath ?? xmlPath,
			missilesCount: appearances.missilesCount
		}
	};
};

export const clientAssetsHandler: FormatHandler = {
	exts: [],
	kind: 'file',
	convertible: true,
	alphaChannel: true,
	id: 'client-assets',
	load: loadClientAssets,
	fileName: CATALOG_FILE,
	acceptsServerItems: true,
	reloadsAfterCompile: true,
	config: CLIENT_ASSETS_CONFIG,
	compile: compileClientAssets,
	loadDialogTitle: 'Open Tibia 11+ client assets',
	loadSprites: (data, ids) => loadSpriteIds(data.sprPath!, ids, data.transparency, data.sprites),
	loadSpritesLz4: (data, ids) => loadSpriteIdsLz4(data.sprPath!, ids, data.transparency, data.sprites)
};
