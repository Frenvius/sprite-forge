import type { ServerItem } from '~/lib/formats/tibia/otb';

import React from 'react';
import { open } from '@tauri-apps/plugin-dialog';

import { useToast } from './useToast';
import { useConfirm } from '~/usecase/context/ConfirmContext';
import { useSheetImport } from '~/usecase/hooks/useSheetImport';
import { useTransfer } from '~/usecase/context/TransferContext';
import { refreshCategoryCount } from '~/usecase/util/editHistory';
import { useListViewMode } from '~/usecase/hooks/useListViewMode';
import { useAssetData } from '~/usecase/context/AssetDataContext';
import { getThumbnailSpriteIds } from '~/usecase/util/thumbnailUtils';
import { storedForm, withoutTexture } from '~/usecase/util/thingDraft';
import { confirmSpriteReplace } from '~/usecase/util/spriteImportUtils';
import { useGeneralSettings } from '~/usecase/context/GeneralSettingsContext';
import {
	linkNewServerItem,
	removeServerItemsForClients,
	duplicateServerItemsForClient
} from '~/lib/formats/tibia/serverItemUtils';
import {
	toDisplayId,
	ThingCategory,
	fromDisplayId,
	type ThingType,
	isValidSpriteId,
	createThingType,
	getCategoryCount,
	getCategoryRange,
	importObjectSheet,
	getCategoryStartId,
	getCategoryMap as getCategoryMapUtil
} from '~/lib/formats/tibia';

type CopiedProperties = {
	server?: Partial<ServerItem>;
	properties: Partial<ThingType>;
};

const camelToSnake = (k: string) => k.replace(/[A-Z]/g, (m) => '_' + m.toLowerCase());

const isDescriptionAttr = (key: string) => key === 'description';

export const useItemList = () => {
	const {
		data,
		runEdit,
		setDraft,
		beginEdit,
		commitEdit,
		spriteSize,
		applyDrafts,
		clearNewItem,
		formatConfig,
		updateCounter,
		markAsNewItems,
		setOpenedItemId,
		selectedCategory,
		removeOpenedItem,
		highlightedItemId,
		hasUnsavedChanges,
		setSelectedCategory,
		notifySpritesLoaded,
		setHighlightedItemId,
		getServerItemsForClient
	} = useAssetData();
	const { toast } = useToast();
	const confirmDialog = useConfirm();
	const importSheet = useSheetImport();
	const { openExport, openImport } = useTransfer();
	const { viewMode, setViewMode } = useListViewMode('get_item_list_view_mode', 'set_item_list_view_mode');
	const [currentPage, setCurrentPage] = React.useState<number>(1);
	const [copiedProperties, setCopiedProperties] = React.useState<null | CopiedProperties>(null);
	const [inputValue, setInputValue] = React.useState<string>('');
	const [selectedItemIds, setSelectedItemIds] = React.useState<Set<number>>(new Set());

	const scrollViewportRef = React.useRef<HTMLDivElement>(null);
	const shouldScrollToHighlightedRef = React.useRef(false);
	const pendingNewItemId = React.useRef<null | number>(null);
	const prevCategoryRef = React.useRef<null | ThingCategory>(null);
	const prevDataRef = React.useRef<null | typeof data>(null);
	const { settings: generalSettings } = useGeneralSettings();
	const itemsPerPage = generalSettings.listAmountObjects;

	const getCategoryMap = React.useMemo(() => {
		return (category: ThingCategory) => {
			if (!data) return undefined;
			return getCategoryMapUtil(data, category);
		};
	}, [data]);

	const getThing = React.useCallback(
		(id: number, category: ThingCategory) => {
			const map = getCategoryMap(category);
			return map?.get(id) || null;
		},
		[getCategoryMap]
	);

	const allItemIds = React.useMemo(() => {
		if (!data) return [];
		const map = getCategoryMapUtil(data, selectedCategory);
		const [minId, rangeEnd] = getCategoryRange(formatConfig, selectedCategory);
		const baseCount = getCategoryCount(data, selectedCategory);
		const baseStart = getCategoryStartId(
			formatConfig,
			formatConfig.categories.find((c) => c.id === selectedCategory)?.base ?? selectedCategory
		);
		const maxId = Math.min(rangeEnd, baseStart + baseCount - 1);
		const ids: number[] = [];
		for (let id = minId; id <= maxId; id++) {
			if (map.has(id)) {
				ids.push(id);
			}
		}
		return ids;
	}, [data, selectedCategory, updateCounter, formatConfig]);

	const totalPages = Math.max(1, Math.ceil(allItemIds.length / itemsPerPage));
	const paginatedItemIds = React.useMemo(() => {
		const start = (currentPage - 1) * itemsPerPage;
		const end = start + itemsPerPage;
		return allItemIds.slice(start, end);
	}, [currentPage, allItemIds, itemsPerPage]);

	React.useEffect(() => {
		if (currentPage > totalPages) setCurrentPage(totalPages);
	}, [currentPage, totalPages]);

	React.useEffect(() => {
		if (data) {
			const categoryChanged = prevCategoryRef.current !== selectedCategory;
			const dataChanged = prevDataRef.current !== data;
			if (categoryChanged || dataChanged) {
				prevCategoryRef.current = selectedCategory;
				prevDataRef.current = data;
				setCurrentPage(1);
				const viewport = scrollViewportRef.current?.querySelector('[data-radix-scroll-area-viewport]');
				if (viewport) viewport.scrollTo({ top: 0, behavior: 'instant' });
				const firstItemId = allItemIds[0];
				if (firstItemId !== undefined) {
					setHighlightedItemId(firstItemId);
					setSelectedItemIds(new Set([firstItemId]));
				} else {
					setHighlightedItemId(null);
					setSelectedItemIds(new Set());
				}
			}
		}
	}, [data, selectedCategory, setHighlightedItemId, allItemIds]);

	React.useEffect(() => {
		setInputValue(highlightedItemId ? String(toDisplayId(formatConfig, selectedCategory, highlightedItemId)) : '');
	}, [highlightedItemId, formatConfig, selectedCategory]);

	const [pendingSelection, setPendingSelection] = React.useState<null | { id: number; category: ThingCategory }>(null);

	React.useEffect(() => {
		let unlisten: undefined | (() => void);

		const setupListener = async () => {
			const { listen } = await import('@tauri-apps/api/event');
			unlisten = await listen('select_thing', (event: any) => {
				const { id, category } = event.payload;
				setPendingSelection({ id, category });
				setSelectedCategory(category);
			});
		};

		setupListener();

		return () => {
			if (unlisten) unlisten();
		};
	}, [setSelectedCategory]);

	React.useEffect(() => {
		if (pendingSelection && pendingSelection.category === selectedCategory) {
			const { id } = pendingSelection;
			const itemIndex = allItemIds.indexOf(id);

			if (itemIndex !== -1) {
				const targetPage = Math.floor(itemIndex / itemsPerPage) + 1;
				setCurrentPage(targetPage);
				shouldScrollToHighlightedRef.current = true;
				setHighlightedItemId(id);
				setSelectedItemIds(new Set([id]));
				setPendingSelection(null);
			}
		}
	}, [pendingSelection, selectedCategory, allItemIds, itemsPerPage, setHighlightedItemId]);

	React.useEffect(() => {
		if (!data || !data.sprPath) return;

		let cancelled = false;

		const loadSpritesProgressively = async () => {
			const { loadSprites, loadSpritesLz4 } = await import('~/lib/formats/sprites');
			if (cancelled) return;

			const thumbIds: number[] = [];
			const seenThumb = new Set<number>();
			for (const id of paginatedItemIds) {
				const item = getThing(id, selectedCategory);
				if (!item) continue;
				for (const spriteId of getThumbnailSpriteIds(item)) {
					if (!seenThumb.has(spriteId)) {
						seenThumb.add(spriteId);
						thumbIds.push(spriteId);
					}
				}
			}

			if (thumbIds.length > 0 && !cancelled) {
				if (thumbIds.length > 100) {
					await loadSpritesLz4(data, thumbIds);
				} else {
					await loadSprites(data, thumbIds);
				}
				if (!cancelled) notifySpritesLoaded();
			}

			if (cancelled || totalPages <= currentPage) return;

			const PREFETCH_PAGES = 3;
			const pagesToPrefetch = Math.min(PREFETCH_PAGES, totalPages - currentPage);
			const prefetchIds: number[] = [];
			const seenPrefetch = new Set<number>();

			for (let i = 1; i <= pagesToPrefetch; i++) {
				const pageNum = currentPage + i;
				const start = (pageNum - 1) * itemsPerPage;
				const end = start + itemsPerPage;
				for (const id of allItemIds.slice(start, end)) {
					const item = getThing(id, selectedCategory);
					if (!item) continue;
					for (const spriteId of getThumbnailSpriteIds(item)) {
						if (!seenPrefetch.has(spriteId) && !data.sprites.has(spriteId)) {
							seenPrefetch.add(spriteId);
							prefetchIds.push(spriteId);
						}
					}
				}
			}

			if (prefetchIds.length > 0 && !cancelled) {
				try {
					if (prefetchIds.length > 100) {
						await loadSpritesLz4(data, prefetchIds);
					} else {
						await loadSprites(data, prefetchIds);
					}
				} catch {
					/* noop */
				}
			}
		};

		loadSpritesProgressively();

		return () => {
			cancelled = true;
		};
	}, [
		currentPage,
		data,
		paginatedItemIds,
		selectedCategory,
		getThing,
		notifySpritesLoaded,
		allItemIds,
		totalPages,
		itemsPerPage,
		updateCounter
	]);

	const handlePageChange = (page: number) => {
		if (page >= 1 && page <= totalPages) {
			setCurrentPage(page);

			const viewport = scrollViewportRef.current?.querySelector('[data-radix-scroll-area-viewport]');
			if (viewport) {
				viewport.scrollTop = 0;
			}

			const start = (page - 1) * itemsPerPage;
			const firstItemId = allItemIds[start];
			if (firstItemId !== undefined) {
				setHighlightedItemId(firstItemId);
				setSelectedItemIds(new Set([firstItemId]));
			}
		}
	};

	const handleFindSimilar = React.useCallback(
		async (seeds: Array<{ id: number; category: ThingCategory }>) => {
			if (seeds.length === 0) return;
			const refs = seeds.filter(({ id, category }) => {
				const thing = getThing(id, category);
				return !!thing && (thing.spriteIndex || []).some((sid) => isValidSpriteId(sid));
			});

			if (refs.length === 0) {
				toast({ description: 'No valid sprites to compare against' });
				return;
			}

			try {
				const { WebviewWindow } = await import('@tauri-apps/api/webviewWindow');
				const { emit } = await import('@tauri-apps/api/event');
				localStorage.setItem('sprite-forge-pending-find-similar', JSON.stringify({ refs, ts: Date.now() }));
				const existing = await WebviewWindow.getByLabel('find');
				if (existing) {
					await existing.show();
					await existing.setFocus();
				} else {
					const win = new WebviewWindow('find', {
						width: 900,
						height: 600,
						center: true,
						minWidth: 700,
						shadow: false,
						minHeight: 500,
						resizable: true,
						url: 'find.html',
						transparent: true,
						decorations: false,
						title: 'Find - Sprite Forge',
						backgroundColor: [0, 0, 0, 0]
					});
					await new Promise<void>((resolve) => {
						win.once('tauri://created', () => resolve());
						win.once('tauri://error', () => resolve());
					});
					await new Promise((r) => setTimeout(r, 300));
				}
				await emit('find_similar', { refs });
			} catch (err) {
				console.error('Failed to open find window:', err);
				toast({ title: 'Error', variant: 'destructive', description: 'Failed to open Find window' });
			}
		},
		[getThing, toast]
	);

	const goToLastItem = () => {
		const lastId = allItemIds[allItemIds.length - 1];
		if (lastId === undefined) return;
		setCurrentPage(totalPages);
		shouldScrollToHighlightedRef.current = true;
		setHighlightedItemId(lastId);
		setSelectedItemIds(new Set([lastId]));
	};

	const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === 'Enter') {
			const typed = parseInt(inputValue);
			const itemId = isNaN(typed) ? typed : fromDisplayId(formatConfig, selectedCategory, typed);
			if (!isNaN(itemId) && data) {
				const item = getThing(itemId, selectedCategory);
				if (item) {
					const itemIndex = allItemIds.indexOf(itemId);
					if (itemIndex !== -1) {
						const targetPage = Math.floor(itemIndex / itemsPerPage) + 1;
						setCurrentPage(targetPage);
						shouldScrollToHighlightedRef.current = true;
						setHighlightedItemId(itemId);
						setSelectedItemIds(new Set([itemId]));
					}
				}
			}
		}
	};

	React.useEffect(() => {
		if (pendingNewItemId.current !== null && currentPage > 0) {
			setTimeout(() => {
				if (pendingNewItemId.current !== null) {
					shouldScrollToHighlightedRef.current = true;
					setHighlightedItemId(pendingNewItemId.current);
					setOpenedItemId(pendingNewItemId.current);
					pendingNewItemId.current = null;
				}
			}, 50);
		}
	}, [currentPage, setHighlightedItemId, setOpenedItemId]);

	React.useEffect(() => {
		if (shouldScrollToHighlightedRef.current && highlightedItemId) {
			setTimeout(() => {
				const viewport = scrollViewportRef.current?.querySelector('[data-radix-scroll-area-viewport]');
				if (viewport) {
					const highlightedButton = viewport.querySelector(`[data-item-id="${highlightedItemId}"]`) as HTMLElement;
					if (highlightedButton) {
						const viewportHeight = viewport.clientHeight;
						const itemTop = highlightedButton.offsetTop;
						const itemHeight = highlightedButton.offsetHeight;
						const scrollTop = itemTop - viewportHeight / 2 + itemHeight / 2;

						viewport.scrollTo({
							behavior: 'instant',
							top: Math.max(0, scrollTop)
						});
					}
				}
				shouldScrollToHighlightedRef.current = false;
			}, 0);
		}
	}, [highlightedItemId, currentPage]);

	const firstFreeId = (startAt: number): null | number => {
		if (!data) return null;
		const map = getCategoryMapUtil(data, selectedCategory);
		const [, rangeEnd] = getCategoryRange(formatConfig, selectedCategory);
		let id = startAt;
		while (id <= rangeEnd && map.has(id)) id++;
		return id <= rangeEnd ? id : null;
	};

	const insertThing = (thing: ThingType) => {
		if (!data) return;
		getCategoryMapUtil(data, selectedCategory).set(thing.id, thing);
		refreshCategoryCount(data, selectedCategory, formatConfig);
		if (selectedCategory === ThingCategory.ITEM && data.serverItems) {
			linkNewServerItem(data.serverItems, thing, data.version.value);
		}
	};

	const showNewItems = (ids: number[]) => {
		if (!data) return;
		const map = getCategoryMapUtil(data, selectedCategory);
		const [minId, rangeEnd] = getCategoryRange(formatConfig, selectedCategory);
		const lastId = ids[ids.length - 1];
		let position = 0;
		for (const id of map.keys()) if (id >= minId && id <= rangeEnd && id < lastId) position++;

		markAsNewItems(ids.map((id) => ({ id, category: selectedCategory })));
		pendingNewItemId.current = lastId;
		setCurrentPage(Math.floor(position / itemsPerPage) + 1);
	};

	const createNewItem = () => {
		const newId = firstFreeId(getCategoryRange(formatConfig, selectedCategory)[0]);
		if (!data || newId === null) return;
		runEdit('Create', { things: [{ id: newId, category: selectedCategory }] }, () =>
			insertThing(createThingType(newId, selectedCategory, formatConfig))
		);
		showNewItems([newId]);
	};

	const editItem = (id: number) => {
		setOpenedItemId(id);
		setHighlightedItemId(id);
		setSelectedItemIds(new Set([id]));
	};

	const selectItem = (id: number, e: React.MouseEvent) => {
		const newSelection = new Set(e.ctrlKey ? selectedItemIds : []);

		if (e.shiftKey && highlightedItemId) {
			const startIdx = allItemIds.indexOf(highlightedItemId);
			const endIdx = allItemIds.indexOf(id);
			if (startIdx !== -1 && endIdx !== -1) {
				const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
				for (let i = lo; i <= hi; i++) newSelection.add(allItemIds[i]);
			} else {
				newSelection.add(id);
			}
		} else if (e.ctrlKey) {
			if (newSelection.has(id)) newSelection.delete(id);
			else newSelection.add(id);
			setHighlightedItemId(id);
		} else {
			newSelection.add(id);
			setHighlightedItemId(id);
		}

		setSelectedItemIds(newSelection);
	};

	const handleContextMenuTarget = (id: number) => {
		if (!selectedItemIds.has(id)) {
			setSelectedItemIds(new Set([id]));
			setHighlightedItemId(id);
		}
	};

	const duplicateItem = (ids: number | number[], itemArg?: ThingType) => {
		if (!data) return;
		const map = getCategoryMapUtil(data, selectedCategory);
		const idList = Array.isArray(ids) ? ids : [ids];
		const [minId] = getCategoryRange(formatConfig, selectedCategory);
		const before = beginEdit();
		const newIds: number[] = [];

		for (const sourceId of idList) {
			const source = itemArg && idList.length === 1 ? itemArg : map.get(sourceId);
			const newId = firstFreeId(Math.max(sourceId + 1, minId));
			if (!source || newId === null) continue;

			if (selectedCategory === ThingCategory.ITEM && data.serverItems) {
				duplicateServerItemsForClient(data.serverItems, sourceId, newId);
			}
			insertThing({ ...structuredClone(source), id: newId });
			newIds.push(newId);
		}

		if (newIds.length === 0) return;
		commitEdit('Duplicate', before, { things: newIds.map((id) => ({ id, category: selectedCategory })) });
		showNewItems(newIds);
	};

	const copyProperties = (item: ThingType) => {
		const properties = withoutTexture(item);
		let server: undefined | Partial<ServerItem>;
		if (selectedCategory === ThingCategory.ITEM) {
			const [source] = getServerItemsForClient(item.id);
			if (source) {
				const { clientId: _c, serverId: _s, xmlAttributes, spriteHash: _h, ...rest } = source;
				void _s;
				void _c;
				void _h;
				server = { ...rest };
				if (xmlAttributes) {
					const mirrored = new Set<string>();
					for (const k of Object.keys(source)) mirrored.add(camelToSnake(k));
					const filtered = xmlAttributes.filter((a) => isDescriptionAttr(a.key) || !mirrored.has(a.key));
					if (filtered.length > 0) server.xmlAttributes = filtered.map((a) => ({ ...a }));
				}
			}
		}
		setCopiedProperties({ server, properties });
		toast({ description: server ? 'Properties + server data copied' : 'Properties copied' });
	};

	const pasteProperties = (ids: number | number[]) => {
		if (!copiedProperties) return;
		const idList = Array.isArray(ids) ? ids : [ids];
		const { server, properties } = copiedProperties;
		const targets = server && selectedCategory === ThingCategory.ITEM ? idList.flatMap(getServerItemsForClient) : [];

		runEdit('Paste properties', { things: idList.map((id) => ({ id, category: selectedCategory })) }, () => {
			const map = getCategoryMapUtil(data!, selectedCategory);
			for (const id of idList) if (map.has(id)) map.set(id, { ...map.get(id)!, ...structuredClone(properties) });
			for (const target of targets) Object.assign(target, structuredClone(server));
		});
		const suffix = targets.length > 0 ? ` (+${targets.length} server)` : '';
		toast({
			description: idList.length > 1 ? `Properties pasted to ${idList.length} items${suffix}` : `Properties pasted${suffix}`
		});
	};

	const saveItemChanges = (ids: number | number[]) => {
		const idList = Array.isArray(ids) ? ids : [ids];
		const unsaved = idList.filter((id) => hasUnsavedChanges(id, selectedCategory));
		if (unsaved.length === 0) return;
		applyDrafts(unsaved.map((id) => ({ id, category: selectedCategory })));
		for (const id of unsaved) clearNewItem(id, selectedCategory);
		const saved = unsaved.length;
		toast({ description: saved > 1 ? `Saved ${saved} items` : 'Changes saved' });
	};

	const exportSheet = (item: ThingType) => {
		if (data) openExport([item.id]);
	};

	const exportSheets = (ids: number | number[]) => {
		if (!data) return;
		const idList = Array.isArray(ids) ? ids : [ids];
		const things = idList.filter((id) => !!getThing(id, selectedCategory));
		if (things.length === 0) return;
		openExport(things);
	};

	const importInto = async (item: ThingType) => {
		if (!data) return;

		const selected = await open({
			multiple: true,
			filters: [{ name: 'Importable', extensions: ['sfp', 'obd', 'png', 'bmp', 'jpg', 'jpeg'] }]
		});
		if (!selected) return;
		const paths = Array.isArray(selected) ? selected : [selected];

		const sfp = paths.find((p) => /\.sfp$/i.test(p));
		if (sfp) {
			openImport({ paths: [sfp], source: 'sfp', replaceId: item.id, replaceCategory: selectedCategory });
			return;
		}

		const obds = paths.filter((p) => /\.obd$/i.test(p));
		if (obds.length > 0) {
			openImport({ paths: obds, source: 'obd', replaceId: item.id, replaceCategory: selectedCategory });
			return;
		}

		const image = paths.find((p) => /\.(png|bmp|jpe?g)$/i.test(p));
		if (!image) return;

		const mode = await confirmSpriteReplace(item, data, confirmDialog, { confirmWhenUnshared: true });
		if (!mode) return;

		const result = await importSheet(item, image, mode.allocateNewSprites);
		if (result.success) {
			clearNewItem(item.id, selectedCategory);
		} else if (result.error) {
			toast({ variant: 'destructive', description: `Import rejected: ${result.error}` });
		}
	};

	const importGeneral = async () => {
		if (!data) return;

		const selected = await open({
			multiple: true,
			filters: [{ name: 'Importable', extensions: ['sfp', 'obd', 'png', 'bmp', 'jpg', 'jpeg'] }]
		});
		if (!selected) return;
		const paths = Array.isArray(selected) ? selected : [selected];

		const sfp = paths.find((p) => /\.sfp$/i.test(p));
		if (sfp) {
			openImport({ paths: [sfp], source: 'sfp' });
			return;
		}

		const obds = paths.filter((p) => /\.obd$/i.test(p));
		if (obds.length > 0) {
			openImport({ paths: obds, source: 'obd' });
			return;
		}

		const image = paths.find((p) => /\.(png|bmp|jpe?g)$/i.test(p));
		if (!image) return;

		const newId = firstFreeId(getCategoryRange(formatConfig, selectedCategory)[0]);
		if (newId === null) return;
		const item = createThingType(newId, selectedCategory, formatConfig);
		const before = beginEdit({ things: [{ id: newId, category: selectedCategory }] });
		const result = await importObjectSheet(item, data, image, { isNew: true });
		if (result.success && result.updatedThing) {
			insertThing(storedForm(result.updatedThing));
			commitEdit('Import image', before, { spriteIds: result.spriteIds });
			showNewItems([newId]);
		} else if (result.error) {
			toast({ variant: 'destructive', description: `Import rejected: ${result.error}` });
		}
	};

	const removeItem = (ids: number | number[]) => {
		if (!data) return;
		const map = getCategoryMap(selectedCategory);
		if (!map) return;

		const idList = Array.isArray(ids) ? ids : [ids];
		const toRemove = idList.filter((id) => map.has(id));
		if (toRemove.length === 0) return;

		const [minId, rangeEnd] = getCategoryRange(formatConfig, selectedCategory);
		const firstRemoved = toRemove[0];
		const firstIndex = allItemIds.indexOf(firstRemoved);

		let maxId = minId - 1;
		for (const id of map.keys()) if (id >= minId && id <= rangeEnd && id > maxId) maxId = id;

		runEdit('Remove', { things: toRemove.map((id) => ({ id, category: selectedCategory })) }, () => {
			for (const id of [...toRemove].sort((a, b) => b - a)) {
				if (id === maxId && id !== minId) {
					map.delete(id);
					while (maxId >= minId && !map.has(maxId)) maxId--;
				} else {
					map.set(id, createThingType(id, selectedCategory, formatConfig));
				}
			}
			refreshCategoryCount(data, selectedCategory, formatConfig);
			if (selectedCategory === ThingCategory.ITEM && data.serverItems) removeServerItemsForClients(data.serverItems, toRemove);
		});
		for (const id of toRemove) {
			setDraft(id, selectedCategory, null);
			clearNewItem(id, selectedCategory);
			removeOpenedItem(id, selectedCategory);
		}

		setHighlightedItemId(null);
		setSelectedItemIds(new Set());

		const presentIds: number[] = [];
		let newMax = minId - 1;
		for (const id of map.keys()) if (id >= minId && id <= rangeEnd && id > newMax) newMax = id;
		for (let id = minId; id <= newMax; id++) if (map.has(id)) presentIds.push(id);

		if (presentIds.length === 0) {
			setCurrentPage(1);
		} else {
			const nextId = presentIds[firstIndex] || presentIds[firstIndex - 1] || presentIds[presentIds.length - 1];
			if (nextId) {
				setHighlightedItemId(nextId);
				setSelectedItemIds(new Set([nextId]));
				const targetPage = Math.floor(presentIds.indexOf(nextId) / itemsPerPage) + 1;
				setCurrentPage(targetPage);
			}
		}
	};

	const canFindSimilar = (item: ThingType) => !!item.spriteIndex?.some((sid) => isValidSpriteId(sid));

	const [pendingFindActions, setPendingFindActions] = React.useState<
		Array<{ ids: number[]; action: string; category: ThingCategory }>
	>([]);

	React.useEffect(() => {
		let unlisten: undefined | (() => void);

		const setupListener = async () => {
			const { listen } = await import('@tauri-apps/api/event');
			unlisten = await listen('find_action', (event: any) => {
				const payload = event.payload as { id?: number; ids?: number[]; action: string; category: ThingCategory };
				const ids = Array.isArray(payload.ids) ? payload.ids : payload.id !== undefined ? [payload.id] : [];
				if (ids.length === 0) return;
				setPendingFindActions((prev) => [...prev, { ids, action: payload.action, category: payload.category }]);
			});
		};

		setupListener();

		return () => {
			if (unlisten) unlisten();
		};
	}, []);

	React.useEffect(() => {
		if (pendingFindActions.length === 0) return;
		const next = pendingFindActions[0];
		if (next.category !== selectedCategory) {
			setSelectedCategory(next.category);
			return;
		}

		const { ids, action } = next;
		const validItems = ids.map((id) => ({ id, item: getThing(id, selectedCategory) })).filter((x) => !!x.item);
		setPendingFindActions((prev) => prev.slice(1));
		if (validItems.length === 0) return;

		const isMulti = validItems.length > 1;
		const idList = validItems.map((x) => x.id);

		switch (action) {
			case 'duplicate':
				duplicateItem(isMulti ? idList : validItems[0].id, isMulti ? undefined : validItems[0].item!);
				break;
			case 'copy_properties':
				if (!isMulti) copyProperties(validItems[0].item!);
				break;
			case 'paste_properties':
				if (!copiedProperties) {
					toast({ description: 'No properties copied' });
				} else {
					pasteProperties(isMulti ? idList : validItems[0].id);
				}
				break;
			case 'export_sheet':
				exportSheets(idList);
				break;
			case 'import_sheet':
				if (!isMulti) importInto(validItems[0].item!);
				break;
		}
	}, [pendingFindActions, selectedCategory, copiedProperties, setSelectedCategory, getThing]);

	return {
		data,
		getThing,
		viewMode,
		editItem,
		selectItem,
		inputValue,
		removeItem,
		totalPages,
		spriteSize,
		importInto,
		currentPage,
		setViewMode,
		exportSheet,
		formatConfig,
		exportSheets,
		goToLastItem,
		importGeneral,
		createNewItem,
		setInputValue,
		updateCounter,
		duplicateItem,
		canFindSimilar,
		copyProperties,
		saveItemChanges,
		selectedItemIds,
		pasteProperties,
		handlePageChange,
		copiedProperties,
		selectedCategory,
		paginatedItemIds,
		scrollViewportRef,
		hasUnsavedChanges,
		highlightedItemId,
		handleInputKeyDown,
		setSelectedCategory,
		setHighlightedItemId,
		handleContextMenuTarget,
		findSimilar: handleFindSimilar
	};
};
