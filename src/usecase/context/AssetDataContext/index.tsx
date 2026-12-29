import type { ThingDraft } from '~/usecase/util/thingDraft';
import type { CompileResult } from '~/lib/formats/registry';
import type { ModifiedThings } from '~/usecase/hooks/useChangeTracking';
import type { ThingRef, EditScope, EditSnapshot } from '~/usecase/util/editHistory';
import type { Sprite, AssetData, ThingType, ServerItem, FormatConfig, ServerItemData } from '~/lib/formats/tibia';

import React from 'react';
import { invoke } from '@tauri-apps/api/core';

import { thingKey } from '~/usecase/util/editHistory';
import { useConfirm } from '~/usecase/context/ConfirmContext';
import { useSearchSync } from '~/usecase/hooks/useSearchSync';
import { useThingDrafts } from '~/usecase/hooks/useThingDrafts';
import { useEditHistory } from '~/usecase/hooks/useEditHistory';
import { useChangeTracking } from '~/usecase/hooks/useChangeTracking';
import { rebaseDraft, draftUpdates } from '~/usecase/util/thingDraft';
import { getFormat, formatByConfigName } from '~/lib/formats/registry';
import { isDialogOpen, isEditableTarget } from '~/usecase/util/keyboardTarget';
import { relinkServerItem, linkNewServerItem } from '~/lib/formats/tibia/serverItemUtils';
import {
	SpriteReader,
	ThingCategory,
	getCategoryMap,
	thingHasSprites,
	decompressPixels,
	saveCachedProfile,
	serverIdAllocator,
	syncFromThingType,
	TIBIA_FORMAT_CONFIG
} from '~/lib/formats/tibia';

const closeReplacedSpr = async (previous: null | AssetData, next: AssetData): Promise<void> => {
	if (!previous?.sprPath || previous.sprPath === next.sprPath) return;
	try {
		await invoke('close_spr_file', { path: previous.sprPath });
	} catch (e) {
		console.warn('Failed to close previous SPR file:', e);
	}
};

interface EditOptions {
	label?: string;
	mergeKey?: string;
}

interface AssetDataContextType {
	canUndo: boolean;
	canRedo: boolean;
	spriteSize: number;
	isLoading: boolean;
	error: null | string;
	clearData: () => void;
	updateCounter: number;
	data: null | AssetData;
	autoSyncServer: boolean;
	hasPendingDraft: boolean;
	openedItems: ThingType[];
	markDatDirty: () => void;
	spriteLoadVersion: number;
	undo: () => null | string;
	redo: () => null | string;
	formatConfig: FormatConfig;
	openedItemId: null | number;
	spriteImportVersion: number;
	notifyDataChanged: () => void;
	openedSpriteId: null | number;
	notifySpriteImport: () => void;
	selectedCategory: ThingCategory;
	notifySpritesLoaded: () => void;
	hasModifiedItems: () => boolean;
	highlightedItemId: null | number;
	spriteReader: null | SpriteReader;
	clearModifiedTracking: () => void;
	highlightedSpriteId: null | number;
	modifiedSinceCompile: ModifiedThings;
	modifiedSprites: Map<number, Sprite>;
	setError: (error: null | string) => void;
	getSprite: (id: number) => null | Sprite;
	openedItemCategory: null | ThingCategory;
	applyDrafts: (refs?: ThingRef[]) => number;
	markAsNewItems: (refs: ThingRef[]) => void;
	compileFiles: () => Promise<CompileResult>;
	setAutoSyncServer: (value: boolean) => void;
	createServerItem: (clientId: number) => void;
	setServerProfile: (profileId: string) => void;
	beginEdit: (scope?: EditScope) => EditSnapshot;
	setOpenedSpriteId: (id: null | number) => void;
	setFormatConfig: (config: FormatConfig) => void;
	reloadServerAttributes: () => { synced: number };
	setHighlightedItemId: (id: null | number) => void;
	setHighlightedSpriteId: (id: null | number) => void;
	createMissingServerItems: () => { created: number };
	replaceData: (reloaded: AssetData) => Promise<void>;
	getServerItem: (serverId: number) => null | ServerItem;
	setSelectedCategory: (category: ThingCategory) => void;
	attachServerItems: (serverItems: ServerItemData) => void;
	getServerItemsForClient: (clientId: number) => ServerItem[];
	isNewItem: (id: number, category: ThingCategory) => boolean;
	clearNewItem: (id: number, category: ThingCategory) => void;
	linkServerItem: (serverId: number, clientId: number) => boolean;
	removeOpenedItem: (id: number, category: ThingCategory) => void;
	getThing: (id: number, category: ThingCategory) => null | ThingType;
	hasUnsavedChanges: (id: number, category: ThingCategory) => boolean;
	getDraft: (id: number, category: ThingCategory) => null | ThingDraft;
	setOpenedItemId: (id: null | number, category?: ThingCategory) => void;
	loadingProgress: null | { stage: string; total: number; current: number };
	updateServerItem: (serverId: number, updates: Partial<ServerItem>) => void;
	setSelectedCategoryAndItem: (category: ThingCategory, itemId: number) => void;
	setDraft: (id: number, category: ThingCategory, draft: null | ThingDraft) => void;
	setData: (data: AssetData, reader: SpriteReader, skipBackendSync?: boolean) => void;
	runEdit: (label: string, scope: EditScope, mutate: () => void, mergeKey?: string) => void;
	commitEdit: (label: string, before: EditSnapshot, created?: EditScope, mergeKey?: string) => void;
	setLoading: (loading: boolean, progress?: { stage: string; total: number; current: number }) => void;
	updateThing: (id: number, category: ThingCategory, updates: Partial<ThingType>, options?: EditOptions) => void;
	restoreCommit: (
		hash: string
	) => Promise<{ itemsSkipped: number; itemsRestored: number; spritesSkipped: number; spritesRestored: number }>;
}

const AssetDataContext = React.createContext<undefined | AssetDataContextType>(undefined);

export const AssetDataProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const confirm = useConfirm();
	const [data, setDataState] = React.useState<null | AssetData>(null);
	const [spriteReader, setSpriteReader] = React.useState<null | SpriteReader>(null);
	const [isLoading, setIsLoading] = React.useState(false);
	const [loadingProgress, setLoadingProgress] = React.useState<null | { stage: string; total: number; current: number }>(null);
	const [error, setError] = React.useState<null | string>(null);
	const [updateCounter, setUpdateCounter] = React.useState(0);
	const [spriteImportVersion, setSpriteImportVersion] = React.useState(0);
	const loadOpenedItemsState = (): {
		openedId: null | number;
		openedCategory: null | ThingCategory;
		items: Array<{ id: number; category: ThingCategory }>;
	} => {
		try {
			if (typeof window !== 'undefined') {
				const saved = localStorage.getItem('sprite-forge-opened-items');
				if (saved) {
					return JSON.parse(saved);
				}
			}
		} catch (e) {
			console.error('Failed to load opened items from localStorage:', e);
		}
		return { items: [], openedId: null, openedCategory: null };
	};

	const initialState = loadOpenedItemsState();
	const [openedItemId, setOpenedItemIdState] = React.useState<null | number>(initialState.openedId);
	const [openedItemCategory, setOpenedItemCategoryState] = React.useState<null | ThingCategory>(initialState.openedCategory);
	const [openedRefs, setOpenedRefs] = React.useState<ThingRef[]>([]);
	const [highlightedItemId, setHighlightedItemId] = React.useState<null | number>(null);
	const [selectedCategory, setSelectedCategoryState] = React.useState<ThingCategory>(ThingCategory.ITEM);
	const settingItemRef = React.useRef(false);
	const hasRestoredRef = React.useRef(false);
	const hasPreloadedRef = React.useRef(false);
	const [openedSpriteId, setOpenedSpriteId] = React.useState<null | number>(null);
	const [highlightedSpriteId, setHighlightedSpriteId] = React.useState<null | number>(null);
	const [formatConfig, setFormatConfig] = React.useState<FormatConfig>(TIBIA_FORMAT_CONFIG);
	const spriteSize = formatConfig.spriteSize;
	const [spriteLoadVersion, setSpriteLoadVersion] = React.useState(0);
	const [newItemKeys, setNewItemKeys] = React.useState<Set<string>>(new Set());
	const { changes, trackEdit, hasChanges, markDatDirty, clearChanges, pendingChanges, forgetServerChanges } = useChangeTracking();
	const { getDraft, setDraft, draftKeys, clearDrafts, draftedThings } = useThingDrafts();
	const isLoadingRef = React.useRef(false);

	const notifyDataChanged = React.useCallback(() => setUpdateCounter((c) => c + 1), []);
	const notifySpritesLoaded = React.useCallback(() => setSpriteLoadVersion((v) => v + 1), []);
	const queueSearchSync = useSearchSync(data);

	const forgetNewItems = React.useCallback((refs: ThingRef[]) => {
		const forgotten = new Set(refs.map(({ id, category }) => thingKey(id, category)));
		setNewItemKeys((keys) => {
			const remaining = [...keys].filter((key) => !forgotten.has(key));
			return remaining.length === keys.size ? keys : new Set(remaining);
		});
	}, []);

	const handleEdit = React.useCallback(
		(before: EditSnapshot, after: EditSnapshot) => {
			if (!data) return;
			trackEdit(data, before, after);
			const removed = Array.from(after.things.values()).filter(({ thing }) => !thing);
			for (const { id, category } of removed) setDraft(id, category, null);
			if (removed.length > 0) forgetNewItems(removed);
			queueSearchSync(after.things.values());
			if (after.sprites.size > 0) notifySpritesLoaded();
			notifyDataChanged();
		},
		[data, setDraft, trackEdit, forgetNewItems, queueSearchSync, notifyDataChanged, notifySpritesLoaded]
	);

	const { undo, redo, canUndo, canRedo, runEdit, beginEdit, commitEdit, clearHistory } = useEditHistory({
		data,
		formatConfig,
		isLoadingRef,
		onEdit: handleEdit
	});

	const [autoSyncServer, setAutoSyncServerState] = React.useState<boolean>(() => {
		try {
			return typeof window === 'undefined' ? true : localStorage.getItem('sprite-forge-otb-autosync') !== 'false';
		} catch {
			return true;
		}
	});

	const setAutoSyncServer = React.useCallback((value: boolean) => {
		setAutoSyncServerState(value);
		try {
			if (typeof window !== 'undefined') localStorage.setItem('sprite-forge-otb-autosync', String(value));
		} catch {
			void 0;
		}
	}, []);

	const saveOpenedItemsState = React.useCallback(
		(items: ThingRef[], openedId: null | number, openedCategory: null | ThingCategory) => {
			try {
				if (typeof window !== 'undefined') {
					const itemsToSave = items.map((item) => ({ id: item.id, category: item.category }));
					localStorage.setItem(
						'sprite-forge-opened-items',
						JSON.stringify({
							openedId,
							openedCategory,
							items: itemsToSave
						})
					);
				}
			} catch (e) {
				console.error('Failed to save opened items to localStorage:', e);
			}
		},
		[]
	);

	const removeOpenedItem = React.useCallback(
		(id: number, category: ThingCategory) => {
			setOpenedRefs((prev) => prev.filter((item) => !(item.id === id && item.category === category)));
			if (openedItemId === id && openedItemCategory === category) {
				setOpenedItemIdState(null);
				setOpenedItemCategoryState(null);
			}
		},
		[openedItemId, openedItemCategory]
	);

	const replaceData = React.useCallback(
		async (reloaded: AssetData) => {
			await closeReplacedSpr(data, reloaded);
			clearHistory();
			setDataState(reloaded);
			setUpdateCounter((c) => c + 1);
			localStorage.setItem('sprite-forge-spr-path', reloaded.sprPath ?? '');
			localStorage.setItem('sprite-forge-sprites-count', String(reloaded.spritesCount));
		},
		[data]
	);

	const setData = React.useCallback(
		async (newData: AssetData, reader: SpriteReader, skipBackendSync = false) => {
			await closeReplacedSpr(data, newData);
			if (data?.datPath && data.datPath !== newData.datPath) {
				try {
					const { invoke } = await import('@tauri-apps/api/core');
					await invoke('clear_dat_data', { path: data.datPath });
					console.log('Cleared previous DAT data:', data.datPath);
				} catch (e) {
					console.warn('Failed to clear previous DAT data:', e);
				}
			}

			try {
				if (typeof window !== 'undefined') {
					localStorage.removeItem('sprite-forge-opened-items');
					const keysToRemove: string[] = [];
					for (let i = 0; i < localStorage.length; i++) {
						const key = localStorage.key(i);
						if (key && key.startsWith('sprite-forge-item-state-')) {
							keysToRemove.push(key);
						}
					}
					keysToRemove.forEach((key) => localStorage.removeItem(key));
				}
			} catch (e) {
				console.error('Failed to clear localStorage:', e);
			}

			setOpenedItemIdState(null);
			setOpenedItemCategoryState(null);
			setOpenedRefs([]);
			setHighlightedItemId(null);
			setNewItemKeys(new Set());
			setSelectedCategoryState(ThingCategory.ITEM);
			clearHistory();
			clearDrafts();

			hasRestoredRef.current = false;
			hasPreloadedRef.current = false;

			setDataState(newData);
			setSpriteReader(reader);
			setError(null);

			if (newData.datPath && !skipBackendSync) {
				try {
					if (typeof window !== 'undefined') {
						localStorage.setItem('sprite-forge-dat-path', newData.datPath);
						if (newData.sprPath) {
							localStorage.setItem('sprite-forge-spr-path', newData.sprPath);
						}
						localStorage.setItem('sprite-forge-transparency', String(newData.transparency));
						localStorage.setItem('sprite-forge-sprites-count', String(newData.spritesCount));
					}
					console.log('DAT paths stored in localStorage for cross-window access');
				} catch (e) {
					console.error('Failed to store paths in localStorage:', e);
				}
			}
		},
		[data]
	);

	const setLoading = React.useCallback((loading: boolean, progress?: { stage: string; total: number; current: number }) => {
		isLoadingRef.current = loading;
		setIsLoading(loading);
		setLoadingProgress(progress || null);
	}, []);

	const clearData = React.useCallback(async () => {
		const currentDatPath = data?.datPath;

		setDataState(null);
		setSpriteReader(null);
		setError(null);
		setOpenedItemIdState(null);
		setOpenedItemCategoryState(null);
		setOpenedRefs([]);
		setHighlightedItemId(null);
		setSelectedCategory(ThingCategory.ITEM);
		setOpenedSpriteId(null);
		setNewItemKeys(new Set());
		clearHistory();
		clearDrafts();
		clearChanges();
		try {
			if (typeof window !== 'undefined') {
				localStorage.removeItem('sprite-forge-opened-items');
				localStorage.removeItem('sprite-forge-dat-path');
				const keysToRemove: string[] = [];
				for (let i = 0; i < localStorage.length; i++) {
					const key = localStorage.key(i);
					if (key && key.startsWith('sprite-forge-item-state-')) {
						keysToRemove.push(key);
					}
				}
				keysToRemove.forEach((key) => localStorage.removeItem(key));
			}
		} catch (e) {
			console.error('Failed to clear localStorage:', e);
		}

		if (currentDatPath) {
			try {
				const { invoke } = await import('@tauri-apps/api/core');
				const { emit } = await import('@tauri-apps/api/event');

				await invoke('clear_dat_data', { path: currentDatPath });
				await emit('data_cleared');
				console.log('DAT data cleared from Rust backend and event emitted');
			} catch (e) {
				console.error('Failed to clear DAT data from Rust backend:', e);
			}
		}
	}, [data]);

	const getThing = React.useCallback(
		(id: number, category: ThingCategory): null | ThingType => {
			if (!data) return null;
			return getCategoryMap(data, category).get(id) ?? null;
		},
		[data, updateCounter]
	);

	const getServerItem = React.useCallback(
		(serverId: number): null | ServerItem => {
			return data?.serverItems?.items.get(serverId) ?? null;
		},
		[data, updateCounter]
	);

	const attachServerItems = React.useCallback(
		(serverItems: ServerItemData) => {
			if (!data) return;
			data.serverItems = serverItems;
			data.otbPath = serverItems.otbPath;
			data.xmlPath = serverItems.xmlPath;
			forgetServerChanges();
			setUpdateCounter((c) => c + 1);
		},
		[data]
	);

	const setServerProfile = React.useCallback(
		(profileId: string) => {
			const sd = data?.serverItems;
			if (!sd) return;
			sd.profileId = profileId;
			const profileKey = sd.otbPath ?? sd.xmlPath;
			if (profileKey) saveCachedProfile(profileKey, profileId);
			setUpdateCounter((c) => c + 1);
		},
		[data]
	);

	const getServerItemsForClient = React.useCallback(
		(clientId: number): ServerItem[] => {
			const sd = data?.serverItems;
			if (!sd) return [];
			const ids = sd.byClientId.get(clientId) ?? [];
			const result: ServerItem[] = [];
			for (const id of ids) {
				const item = sd.items.get(id);
				if (item) result.push(item);
			}
			return result;
		},
		[data, updateCounter]
	);

	const updateServerItem = React.useCallback(
		(serverId: number, updates: Partial<ServerItem>) => {
			const item = data?.serverItems?.items.get(serverId);
			if (!item) return;
			const mergeKey = `server-${serverId}-${Object.keys(updates).join()}`;
			runEdit('Edit server item', { serverIds: [serverId] }, () => Object.assign(item, updates), mergeKey);
		},
		[data, runEdit]
	);

	const linkServerItem = React.useCallback(
		(serverId: number, clientId: number): boolean => {
			const serverItems = data?.serverItems;
			const item = serverItems?.items.get(serverId);
			if (!serverItems || !item || !data.items.has(clientId)) return false;
			if (item.clientId === clientId) return true;
			const things = [item.clientId, clientId].map((id) => ({ id, category: ThingCategory.ITEM }));
			runEdit('Link server item', { things, serverIds: [serverId] }, () => relinkServerItem(serverItems, item, clientId));
			return true;
		},
		[data, runEdit]
	);

	const createMissingServerItems = React.useCallback((): { created: number } => {
		const sd = data?.serverItems;
		if (!data || !sd) return { created: 0 };

		const missing = [...data.items.values()].filter((thing) => !sd.byClientId.get(thing.id)?.length && thingHasSprites(thing));
		let created = 0;
		runEdit('Create server items', { things: missing.map(({ id, category }) => ({ id, category })) }, () => {
			const nextServerId = serverIdAllocator(sd);
			for (const thing of missing) if (linkNewServerItem(sd, thing, data.version.value, nextServerId)) created++;
		});
		return { created };
	}, [data, runEdit]);

	const createServerItem = React.useCallback(
		(clientId: number) => {
			const thing = data?.items.get(clientId);
			if (!data?.serverItems || !thing) return;
			const serverItems = data.serverItems;
			runEdit('Create server item', { things: [{ id: clientId, category: ThingCategory.ITEM }] }, () =>
				linkNewServerItem(serverItems, thing, data.version.value)
			);
		},
		[data, runEdit]
	);

	const reloadServerAttributes = React.useCallback((): { synced: number } => {
		const sd = data?.serverItems;
		if (!data || !sd) return { synced: 0 };

		const linked = [...sd.items.values()].flatMap((server) => {
			const thing = data.items.get(server.clientId);
			return thing ? [{ thing, server }] : [];
		});
		runEdit('Reload attributes', { serverIds: linked.map(({ server }) => server.serverId) }, () => {
			for (const { thing, server } of linked) syncFromThingType(server, thing, false, data.version.value);
		});
		return { synced: linked.length };
	}, [data, runEdit]);

	const setOpenedItemId = React.useCallback(
		(id: null | number, category?: ThingCategory) => {
			settingItemRef.current = true;
			setOpenedItemIdState(id);
			if (id && data) {
				const itemCategory = category || selectedCategory;
				const thing = getThing(id, itemCategory);
				if (thing) {
					setOpenedItemCategoryState(thing.category);
					setOpenedRefs((prev) => {
						const exists = prev.some((item) => item.id === thing.id && item.category === thing.category);
						return exists ? prev : [...prev, { id: thing.id, category: thing.category }];
					});
				}
			} else {
				setOpenedItemCategoryState(null);
			}
			setTimeout(() => {
				settingItemRef.current = false;
			}, 0);
		},
		[data, selectedCategory, getThing]
	);

	const setSelectedCategory = React.useCallback((category: ThingCategory) => {
		setSelectedCategoryState(category);
	}, []);

	const setSelectedCategoryAndItem = React.useCallback(
		(category: ThingCategory, itemId: number) => {
			setOpenedItemId(itemId, category);
		},
		[setOpenedItemId]
	);

	const openedItems = React.useMemo(
		() => openedRefs.flatMap(({ id, category }) => getThing(id, category) ?? []),
		[openedRefs, getThing]
	);

	React.useEffect(() => {
		if (!data || !openedItemId || !openedItemCategory || getThing(openedItemId, openedItemCategory)) return;
		setOpenedItemIdState(null);
		setOpenedItemCategoryState(null);
	}, [data, getThing, openedItemId, openedItemCategory]);

	React.useEffect(() => {
		saveOpenedItemsState(openedRefs, openedItemId, openedItemCategory);
	}, [openedRefs, openedItemId, openedItemCategory, saveOpenedItemsState]);

	React.useEffect(() => {
		if (data && !hasRestoredRef.current) {
			try {
				if (typeof window !== 'undefined') {
					const saved = localStorage.getItem('sprite-forge-opened-items');
					if (saved) {
						const savedState = JSON.parse(saved);
						if (savedState.items && savedState.items.length > 0) {
							hasRestoredRef.current = true;
							const restoredItems: ThingRef[] = [];
							for (const { id, category } of savedState.items) {
								const thing = getThing(id, category);
								if (thing) {
									restoredItems.push({ id, category });
								}
							}
							if (restoredItems.length > 0) {
								setOpenedRefs(restoredItems);
							}
							if (savedState.openedId !== null && savedState.openedCategory) {
								const thing = getThing(savedState.openedId, savedState.openedCategory);
								if (thing) {
									setOpenedItemIdState(savedState.openedId);
									setOpenedItemCategoryState(savedState.openedCategory);
								}
							}
						} else {
							hasRestoredRef.current = true;
						}
					} else {
						hasRestoredRef.current = true;
					}
				}
			} catch (e) {
				console.error('Failed to restore opened items:', e);
				hasRestoredRef.current = true;
			}
		}
	}, [data, getThing]);

	const updateThing = React.useCallback(
		(id: number, category: ThingCategory, updates: Partial<ThingType>, { mergeKey, label = 'Edit' }: EditOptions = {}) => {
			if (!data) return;
			const things = getCategoryMap(data, category);
			const thing = things.get(id);
			if (thing) runEdit(label, { things: [{ id, category }] }, () => things.set(id, { ...thing, ...updates }), mergeKey);
		},
		[data, runEdit]
	);

	const hasUnsavedChanges = React.useCallback(
		(id: number, category: ThingCategory): boolean => {
			const key = thingKey(id, category);
			return draftKeys.has(key) || newItemKeys.has(key);
		},
		[draftKeys, newItemKeys]
	);

	const applyDrafts = React.useCallback(
		(refs: ThingRef[] = draftedThings()): number => {
			if (!data) return 0;
			const pending = refs.flatMap(({ id, category }) => {
				const draft = getDraft(id, category);
				const thing = getCategoryMap(data, category).get(id);
				return draft && thing ? [{ id, thing, category, updates: draftUpdates(rebaseDraft(draft, { ...thing })) }] : [];
			});
			for (const { id, category } of refs) setDraft(id, category, null);
			runEdit('Edit', { things: pending }, () => {
				for (const { id, thing, updates, category } of pending) {
					getCategoryMap(data, category).set(id, { ...thing, ...updates });
				}
			});
			return pending.length;
		},
		[data, runEdit, getDraft, setDraft, draftedThings]
	);

	const isNewItem = React.useCallback(
		(id: number, category: ThingCategory): boolean => {
			return newItemKeys.has(thingKey(id, category));
		},
		[newItemKeys]
	);

	const markAsNewItems = React.useCallback((refs: ThingRef[]) => {
		setNewItemKeys((prev) => new Set([...prev, ...refs.map(({ id, category }) => thingKey(id, category))]));
	}, []);

	const clearNewItem = React.useCallback(
		(id: number, category: ThingCategory) => forgetNewItems([{ id, category }]),
		[forgetNewItems]
	);

	const notifySpriteImport = React.useCallback(() => {
		setSpriteImportVersion((v) => v + 1);
	}, []);

	React.useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (!(e.ctrlKey || e.metaKey)) return;
			const key = e.key.toLowerCase();
			if (key !== 'z' && key !== 'y') return;
			if (isEditableTarget(document.activeElement) || isDialogOpen()) return;
			if (key === 'y' || (key === 'z' && e.shiftKey)) {
				e.preventDefault();
				redo();
			} else {
				e.preventDefault();
				undo();
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	}, [undo, redo]);

	const getSprite = React.useCallback(
		(id: number): null | Sprite => {
			if (!data || !data.sprPath) return null;

			if (data.sprites.has(id)) {
				return data.sprites.get(id)!;
			}

			return null;
		},
		[data]
	);

	const hasModifiedItems = React.useCallback(() => hasChanges(), [changes, hasChanges]);

	const clearModifiedTracking = React.useCallback(() => {
		clearChanges();
		setNewItemKeys(new Set());
	}, [clearChanges]);

	const compileFiles = React.useCallback(async (): Promise<CompileResult> => {
		if (!data) {
			throw new Error('No data available for compilation');
		}

		const handler = formatByConfigName(formatConfig.name) ?? getFormat('tibia');
		if (!handler) {
			throw new Error(`No format handler registered for '${formatConfig.name}'`);
		}

		let compileSucceeded = false;
		try {
			const pending = pendingChanges();
			const result = await handler.compile({
				data,
				autoSyncServer,
				modifiedItems: pending.things,
				forceDatWrite: pending.datDirty,
				modifiedSprites: pending.sprites,
				originalItems: pending.originalItems,
				modifiedServerIds: pending.serverIds,
				onProgress: (stage, current, total) => {
					setLoading(true, { stage, total, current });
				},
				confirmXmlRewrite: async () =>
					(await confirm({
						variant: 'warning',
						confirmLabel: 'Rewrite',
						title: 'Rewrite items.xml?',
						cancelLabel: 'Keep file untouched',
						description:
							'items.xml could not be updated in place. Saving it requires rewriting the whole file, which may change its formatting and drop comments. Your other files are saved either way.'
					})) === true,
				confirmServerAppearances: async () =>
					(await confirm({
						variant: 'warning',
						confirmLabel: 'Replace',
						cancelLabel: 'Keep the server file',
						title: "Replace the server's appearances.dat?",
						description:
							'The appearances.dat next to items.xml is not the one this client had. Replace it with the version being saved only if the server uses this same client.'
					})) === true
			});
			compileSucceeded = true;
			return result;
		} finally {
			if (compileSucceeded) {
				clearModifiedTracking();
			}
			setLoading(false);
		}
	}, [data, confirm, setLoading, formatConfig, pendingChanges, autoSyncServer, clearModifiedTracking]);

	const restoreCommit = React.useCallback(
		async (hash: string) => {
			if (!data) {
				throw new Error('No project open');
			}

			const { loadSprites } = await import('~/lib/formats/sprites');
			const { getCommitState, belongsToProject, decodeCommitSpritePayload } = await import('~/lib/versionControl');
			const commit = await getCommitState(hash);
			if (!commit) {
				throw new Error('Commit not found or unreadable');
			}
			if (commit.project && !belongsToProject(commit, data.datPath ?? '')) {
				throw new Error('This version belongs to another project');
			}

			const items = commit.items.filter((entry) => entry.before);
			const sprites = commit.sprites.filter((entry) => entry.before || entry.id <= data.spritesCount);
			await loadSprites(
				data,
				sprites.map(({ id }) => id)
			);

			const scope = { spriteIds: sprites.map(({ id }) => id), things: items.map(({ id, category }) => ({ id, category })) };
			runEdit('Restore version', scope, () => {
				for (const { id, before, category } of items) getCategoryMap(data, category).set(id, structuredClone(before!));
				for (const { id, before } of sprites) {
					const payload = before ? decodeCommitSpritePayload(before) : null;
					const compressedPixels = payload?.compressedPixels ?? new Uint8Array(0);
					const transparent = payload?.transparent ?? data.transparency;
					data.sprites.set(id, {
						id,
						transparent,
						compressedPixels,
						isEmpty: compressedPixels.length === 0,
						rgbaPixels: decompressPixels(compressedPixels, transparent)
					});
					data.spritesCount = Math.max(data.spritesCount, id);
				}
			});

			return {
				itemsRestored: items.length,
				spritesRestored: sprites.length,
				itemsSkipped: commit.items.length - items.length,
				spritesSkipped: commit.sprites.length - sprites.length
			};
		},
		[data, runEdit]
	);

	return (
		<AssetDataContext.Provider
			value={{
				data,
				undo,
				redo,
				error,
				setData,
				canUndo,
				canRedo,
				runEdit,
				setError,
				getThing,
				getDraft,
				setDraft,
				beginEdit,
				isLoading,
				clearData,
				getSprite,
				isNewItem,
				commitEdit,
				spriteSize,
				setLoading,
				applyDrafts,
				updateThing,
				openedItems,
				replaceData,
				spriteReader,
				openedItemId,
				compileFiles,
				clearNewItem,
				formatConfig,
				markDatDirty,
				restoreCommit,
				updateCounter,
				getServerItem,
				markAsNewItems,
				openedSpriteId,
				autoSyncServer,
				linkServerItem,
				loadingProgress,
				setOpenedItemId,
				setFormatConfig,
				createServerItem,
				removeOpenedItem,
				selectedCategory,
				hasModifiedItems,
				updateServerItem,
				setServerProfile,
				attachServerItems,
				highlightedItemId,
				setOpenedSpriteId,
				spriteLoadVersion,
				hasUnsavedChanges,
				notifyDataChanged,
				setAutoSyncServer,
				openedItemCategory,
				notifySpriteImport,
				setSelectedCategory,
				notifySpritesLoaded,
				highlightedSpriteId,
				spriteImportVersion,
				setHighlightedItemId,
				clearModifiedTracking,
				reloadServerAttributes,
				setHighlightedSpriteId,
				getServerItemsForClient,
				createMissingServerItems,
				setSelectedCategoryAndItem,
				modifiedSprites: changes.sprites,
				hasPendingDraft: draftKeys.size > 0,
				modifiedSinceCompile: changes.things
			}}
		>
			{children}
		</AssetDataContext.Provider>
	);
};

export const useAssetData = () => {
	const context = React.useContext(AssetDataContext);
	if (context === undefined) {
		throw new Error('useAssetData must be used within a AssetDataProvider');
	}
	return context;
};
