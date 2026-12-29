import type { OptimizeReport, OptimizeResult, OptimizeProgress } from './registry';

import { getFormat } from './registry';
import { type AssetData } from './tibia/types';

const existing = (data: AssetData, ids: number[]) => ids.filter((id) => id <= data.spritesCount);

const handlerOf = (data: AssetData) => getFormat(data.formatId ?? 'tibia');

export async function loadSprites(data: AssetData, ids: number[]): Promise<void> {
	const h = handlerOf(data);
	if (!h?.loadSprites) return;
	await h.loadSprites(data, existing(data, ids));
}

export async function loadSpritesLz4(data: AssetData, ids: number[]): Promise<void> {
	const h = handlerOf(data);
	if (!h) return;
	if (h.loadSpritesLz4) return h.loadSpritesLz4(data, existing(data, ids));
	if (h.loadSprites) return h.loadSprites(data, existing(data, ids));
}

export async function previewOptimizeSprites(data: AssetData, onProgress?: OptimizeProgress): Promise<OptimizeReport> {
	const h = handlerOf(data);
	if (!h?.previewOptimize) throw new Error(`format '${data.formatId ?? 'tibia'}' has no optimizer preview`);
	return h.previewOptimize(data, onProgress);
}

export async function optimizeSprites(data: AssetData, onProgress?: OptimizeProgress): Promise<OptimizeResult> {
	const h = handlerOf(data);
	if (!h?.optimize) throw new Error(`format '${data.formatId ?? 'tibia'}' has no optimizer`);
	return h.optimize(data, onProgress);
}
