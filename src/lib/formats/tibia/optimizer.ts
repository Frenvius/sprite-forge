import type { AssetData } from './types';
import type { RemovedReason, OptimizeReport, OptimizeResult, OptimizeProgress } from '~/lib/formats/registry';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import { iterAllThings } from './types';
import { loadSpriteIds } from './loader';

const REASONS: RemovedReason[] = ['empty', 'duplicate', 'unused'];

const REPORT_HEADER_SIZE = 24;
const REMOVED_ENTRY_SIZE = 9;

const collectUsedSpriteIds = (data: AssetData): Set<number> => {
	const usedIds = new Set<number>();
	for (const thing of iterAllThings(data)) {
		for (const id of thing.spriteIndex ?? []) usedIds.add(id);
		for (const group of thing.frameGroupsData ?? []) {
			for (const id of group.spriteIndex ?? []) usedIds.add(id);
		}
	}
	return usedIds;
};

const encodeRequest = (sprPath: string, extended: boolean, usedIds: Set<number>): Uint8Array => {
	const pathBytes = new TextEncoder().encode(sprPath);
	const request = new Uint8Array(3 + pathBytes.length + usedIds.size * 4);
	const view = new DataView(request.buffer);
	view.setUint8(0, extended ? 1 : 0);
	view.setUint16(1, pathBytes.length, true);
	request.set(pathBytes, 3);

	let offset = 3 + pathBytes.length;
	for (const id of usedIds) {
		view.setUint32(offset, id, true);
		offset += 4;
	}
	return request;
};

const parseReport = (bytes: Uint8Array, previewPath: string): OptimizeReport => {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const report: OptimizeReport = {
		removed: [],
		previewPath,
		oldTotal: view.getUint32(0, true),
		newTotal: view.getUint32(4, true),
		removedCount: view.getUint32(8, true),
		removedByReason: {
			empty: view.getUint32(20, true),
			unused: view.getUint32(16, true),
			duplicate: view.getUint32(12, true)
		}
	};

	for (let i = REPORT_HEADER_SIZE; i + REMOVED_ENTRY_SIZE <= bytes.length; i += REMOVED_ENTRY_SIZE) {
		const id = view.getUint32(i, true);
		const duplicateOf = view.getUint32(i + 4, true);
		const reason = REASONS[view.getUint8(i + 8)] ?? 'unused';
		report.removed.push(duplicateOf > 0 ? { id, reason, duplicateOf } : { id, reason });
	}
	return report;
};

const invokeOptimizer = async (command: string, data: AssetData, onMessage: (message: string) => void): Promise<Uint8Array> => {
	if (!data.sprPath) {
		throw new Error('No SPR file path available');
	}

	const request = encodeRequest(data.sprPath, data.extended, collectUsedSpriteIds(data));
	const unlisten = await listen<string>('optimizer-progress', (event) => onMessage(event.payload));
	try {
		const response = await invoke<ArrayBuffer>(command, request);
		return response instanceof Uint8Array ? response : new Uint8Array(response);
	} finally {
		unlisten();
	}
};

export async function previewOptimizeSprites(data: AssetData, onProgress?: OptimizeProgress): Promise<OptimizeReport> {
	onProgress?.('Scanning for used sprites...', 0, 2);
	const bytes = await invokeOptimizer('preview_optimization', data, (message) => onProgress?.(message, 1, 2));
	const report = parseReport(bytes, data.sprPath!);
	onProgress?.('Preview ready, nothing was changed', 2, 2);
	return report;
}

export async function optimizeSprites(data: AssetData, onProgress?: OptimizeProgress): Promise<OptimizeResult> {
	const steps = 4;

	onProgress?.('Scanning for used sprites...', 0, steps);
	const bytes = await invokeOptimizer('optimize_sprites_rust', data, (message) => onProgress?.(message, 1, steps));
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

	const pathLen = view.getUint16(0, true);
	const remapStart = 2 + pathLen + 4;
	const remapLen = view.getUint32(2 + pathLen, true);
	const tempPath = new TextDecoder().decode(bytes.subarray(2, 2 + pathLen));
	const report = parseReport(bytes.subarray(remapStart + remapLen), data.sprPath!);

	onProgress?.('Updating object references...', 2, steps);

	await invoke('open_spr_file', { path: tempPath, extended: data.extended });

	const remap = new Map<number, number>();
	for (let i = remapStart; i < remapStart + remapLen; i += 8) {
		remap.set(view.getUint32(i, true), view.getUint32(i + 4, true));
	}

	const remapSpriteIndex = (spriteIndex?: number[]) => {
		if (!spriteIndex) return;
		for (let i = 0; i < spriteIndex.length; i++) {
			spriteIndex[i] = remap.get(spriteIndex[i]) ?? spriteIndex[i];
		}
	};

	for (const thing of iterAllThings(data)) {
		remapSpriteIndex(thing.spriteIndex);
		for (const group of thing.frameGroupsData ?? []) remapSpriteIndex(group.spriteIndex);
	}

	onProgress?.('Reloading sprites...', 3, steps);

	data.sprites.clear();
	await loadSpriteIds(
		tempPath,
		Array.from({ length: Math.min(100, report.newTotal) }, (_, i) => i + 1),
		data.transparency,
		data.sprites
	);

	onProgress?.('Optimization complete', steps, steps);
	return { ...report, tempPath };
}
