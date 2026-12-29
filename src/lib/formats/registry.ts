import type { Sprite, AssetData, ThingType, FormatConfig, ThingCategory } from './tibia/types';

type ModifiedItemMap = Map<string, { id: number; data: ThingType; category: ThingCategory }>;

export type RemovedReason = 'empty' | 'unused' | 'duplicate';

export interface RemovedSprite {
	id: number;
	duplicateOf?: number;
	reason: RemovedReason;
}

export interface OptimizeReport {
	oldTotal: number;
	newTotal: number;
	removedCount: number;
	previewPath?: string;
	removed: RemovedSprite[];
	removedByReason: Record<RemovedReason, number>;
}

export interface OptimizeResult extends OptimizeReport {
	tempPath: string;
}

export type SpriteLoader = (data: AssetData, ids: number[]) => Promise<void>;
export type OptimizeProgress = (message: string, current: number, total: number) => void;
export type SpriteOptimizer = (data: AssetData, onProgress?: OptimizeProgress) => Promise<OptimizeResult>;
export type OptimizePreviewer = (data: AssetData, onProgress?: OptimizeProgress) => Promise<OptimizeReport>;

export interface LoadRequest {
	datPath?: string;
	sprPath?: string;
	otbPath?: string;
	xmlPath?: string;
	filePath?: string;
	folderPath: string;
	extended?: boolean;
	itemdbPath?: string;
	transparency: boolean;
	frameGroups?: boolean;
	improvedAnimations?: boolean;
	onProgress?: (stage: string, current: number, total: number) => void;
}

export interface LoadResult {
	data: AssetData;
	formatConfig: FormatConfig;
}

export interface CompileRequest {
	data: AssetData;
	autoSyncServer: boolean;
	forceDatWrite?: boolean;
	modifiedItems: ModifiedItemMap;
	modifiedServerIds: Set<number>;
	originalItems: ModifiedItemMap;
	modifiedSprites: Map<number, Sprite>;
	confirmXmlRewrite?: () => Promise<boolean>;
	confirmServerAppearances?: () => Promise<boolean>;
	onProgress: (stage: string, current: number, total: number) => void;
}

export interface ServerSaveResult {
	synced: number;
	created: number;
	skipped: number;
	warning?: string;
	savedFiles: string[];
}

export type CompileResult = null | ServerSaveResult;

export interface FormatTool {
	id: string;
	label: string;
	description?: string;
}

export interface FormatHandler {
	id: string;
	exts: string[];
	fileName?: string;
	config: FormatConfig;
	tools?: FormatTool[];
	convertible?: boolean;
	alphaChannel?: boolean;
	kind: 'file' | 'folder';
	loadDialogTitle?: string;
	loadSprites?: SpriteLoader;
	optimize?: SpriteOptimizer;
	optimizerReadsDisk?: boolean;
	acceptsServerItems?: boolean;
	reloadsAfterCompile?: boolean;
	loadSpritesLz4?: SpriteLoader;
	previewOptimize?: OptimizePreviewer;
	companion?: { ext: string; label: string };
	load(req: LoadRequest): Promise<LoadResult>;
	compile(req: CompileRequest): Promise<CompileResult>;
}

const handlers = new Map<string, FormatHandler>();

export const registerFormat = (handler: FormatHandler): void => {
	handlers.set(handler.id, handler);
};

export const getFormat = (id: string): undefined | FormatHandler => handlers.get(id);

export const allFormats = (): FormatHandler[] => [...handlers.values()];

export const formatByConfigName = (name: string): undefined | FormatHandler => allFormats().find((h) => h.config.name === name);

export const formatByFileName = (name: string): undefined | FormatHandler => {
	const lower = name.toLowerCase();
	return allFormats().find(
		(h) => h.kind === 'file' && (h.fileName === lower || h.exts.some((ext) => lower.endsWith('.' + ext.toLowerCase())))
	);
};

export const formatExts = (): Set<string> => new Set(allFormats().flatMap((h) => h.exts));
