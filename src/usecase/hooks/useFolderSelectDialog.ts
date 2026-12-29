import React from 'react';
import { invoke } from '@tauri-apps/api/core';
import { join, dirname } from '@tauri-apps/api/path';

import { getFormat, formatByFileName } from '~/lib/formats/registry';
import {
	readOtfiFile,
	readDatHeader,
	readSprHeader,
	type OtfiData,
	type DatHeader,
	type SprHeader,
	type ClientVersion
} from '~/lib/formats/tibia';
import {
	pathString,
	pathsEqual,
	hasExtension,
	pathSegments,
	getFolderName,
	type DirEntry,
	type DriveInfo,
	type FavoriteFolder,
	type SystemDirectory
} from '~/usecase/util/fileBrowserUtils';

export interface LoadOptions {
	otbPath?: string;
	xmlPath?: string;
	datPath?: string;
	sprPath?: string;
	formatId?: string;
	filePath?: string;
	extended: boolean;
	folderPath: string;
	itemdbPath?: string;
	frameGroups: boolean;
	transparency: boolean;
	improvedAnimations: boolean;
}

const stripAssetExt = (name: string): string => name.replace(/\.dat\.otfi$/i, '').replace(/\.(dat|spr|otfi)$/i, '');

const assetExtOf = (name: string): null | 'dat' | 'spr' | 'otfi' => {
	const lower = name.toLowerCase();
	if (lower.endsWith('.otfi')) return 'otfi';
	if (lower.endsWith('.dat')) return 'dat';
	if (lower.endsWith('.spr')) return 'spr';
	return null;
};

const singleFormatOf = (name: string): null | string => formatByFileName(name)?.id ?? null;

interface PickedSingle {
	name: string;
	formatId: string;
}

const detectSingle = (entries: DirEntry[]): null | PickedSingle => {
	for (const entry of entries) {
		const handler = entry.is_dir ? undefined : formatByFileName(entry.name);
		if (handler?.fileName) return { name: entry.name, formatId: handler.id };
	}
	return null;
};

interface ResolvedAssets {
	base: null | string;
	datName: null | string;
	sprName: null | string;
}

const resolveAssets = (entries: DirEntry[], assetBase: null | string): ResolvedAssets => {
	const datNames = entries.filter((e) => !e.is_dir && assetExtOf(e.name) === 'dat').map((e) => e.name);
	const sprNames = entries.filter((e) => !e.is_dir && assetExtOf(e.name) === 'spr').map((e) => e.name);
	const findByBase = (names: string[], base: string): null | string =>
		names.find((n) => stripAssetExt(n).toLowerCase() === base.toLowerCase()) ?? null;

	if (assetBase) {
		return { base: assetBase, datName: findByBase(datNames, assetBase), sprName: findByBase(sprNames, assetBase) };
	}

	const tibiaDat = datNames.find((n) => n.toLowerCase() === 'tibia.dat');
	const tibiaSpr = sprNames.find((n) => n.toLowerCase() === 'tibia.spr');
	if (tibiaDat && tibiaSpr) return { base: 'Tibia', datName: tibiaDat, sprName: tibiaSpr };

	for (const datName of datNames) {
		const base = stripAssetExt(datName);
		const sprName = findByBase(sprNames, base);
		if (sprName) return { base, datName, sprName };
	}

	if (datNames.length === 1 && sprNames.length === 1) {
		return { datName: datNames[0], sprName: sprNames[0], base: stripAssetExt(datNames[0]) };
	}

	return { base: null, datName: null, sprName: null };
};

interface OtbLink {
	otbPath?: string;
	xmlPath?: string;
	xmlFound: boolean;
}

const otbLinkKey = (datPath: string): string => `sprite-forge-otb-link:${datPath}`;
const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p;

const loadOtbLink = (datPath: string): null | OtbLink => {
	try {
		if (typeof window === 'undefined') return null;
		const raw = localStorage.getItem(otbLinkKey(datPath));
		return raw ? (JSON.parse(raw) as OtbLink) : null;
	} catch {
		return null;
	}
};

const saveOtbLink = (datPath: string, link: OtbLink): void => {
	try {
		if (typeof window !== 'undefined') localStorage.setItem(otbLinkKey(datPath), JSON.stringify(link));
	} catch {
		void 0;
	}
};

const companionLinkKey = (primaryPath: string): string => `sprite-forge-companion-link:${primaryPath}`;

const loadCompanionLink = (primaryPath: string): null | string => {
	try {
		if (typeof window === 'undefined') return null;
		return localStorage.getItem(companionLinkKey(primaryPath));
	} catch {
		return null;
	}
};

const saveCompanionLink = (primaryPath: string, companionPath: string): void => {
	try {
		if (typeof window !== 'undefined') localStorage.setItem(companionLinkKey(primaryPath), companionPath);
	} catch {
		void 0;
	}
};

const removeOtbLink = (datPath: string): void => {
	try {
		if (typeof window !== 'undefined') localStorage.removeItem(otbLinkKey(datPath));
	} catch {
		void 0;
	}
};

export interface AssetInfo {
	error: null | string;
	otfi: null | OtfiData;
	datHeader: null | DatHeader;
	sprHeader: null | SprHeader;
	version: null | ClientVersion;
}

export interface FolderSelectDialogProps {
	open: boolean;
	title?: string;
	pickExts?: string[];
	onPickFile?: (path: string) => void;
	onOpenChange: (open: boolean) => void;
	onLoad?: (options: LoadOptions) => void;
	onFolderSelected?: (path: string) => void;
	onSelect?: (path: string, transparency: boolean) => void;
}

const EXIT_MS = 160;

export const useFolderSelectDialog = ({
	open,
	onLoad,
	pickExts,
	onSelect,
	onPickFile,
	onOpenChange,
	onFolderSelected
}: FolderSelectDialogProps) => {
	const assetMode = !!onLoad;
	const pickFileMode = !!onPickFile;
	const pathOnlyMode = !assetMode && !pickFileMode && !!onFolderSelected && !onSelect;

	const [mounted, setMounted] = React.useState(open);
	const [drives, setDrives] = React.useState<DriveInfo[]>([]);
	const [systemDirs, setSystemDirs] = React.useState<SystemDirectory[]>([]);
	const [favorites, setFavorites] = React.useState<FavoriteFolder[]>([]);
	const [history, setHistory] = React.useState<string[][]>([[]]);
	const [historyIndex, setHistoryIndex] = React.useState(0);
	const [entries, setEntries] = React.useState<DirEntry[]>([]);
	const [loading, setLoading] = React.useState(false);
	const [error, setError] = React.useState<null | string>(null);
	const [selected, setSelected] = React.useState<null | string>(null);
	const [nameInput, setNameInput] = React.useState('');
	const [refreshTick, setRefreshTick] = React.useState(0);
	const [computerExpanded, setComputerExpanded] = React.useState(true);

	const [assetBase, setAssetBase] = React.useState<null | string>(null);
	const [serverFiles, setServerFiles] = React.useState<{ otb: boolean; xml: boolean }>({ otb: false, xml: false });
	const [includeServer, setIncludeServer] = React.useState(true);
	const [pickedFile, setPickedFile] = React.useState<null | string>(null);
	const [clickedSingle, setClickedSingle] = React.useState<null | PickedSingle>(null);
	const [companionPath, setCompanionPath] = React.useState<null | string>(null);
	const [customOtb, setCustomOtb] = React.useState<null | ({ label: string } & OtbLink)>(null);
	const [assetLoading, setAssetLoading] = React.useState(false);
	const [assetInfo, setAssetInfo] = React.useState<AssetInfo>({
		otfi: null,
		error: null,
		version: null,
		datHeader: null,
		sprHeader: null
	});
	const [extended, setExtended] = React.useState(false);
	const [transparency, setTransparency] = React.useState(false);
	const [improvedAnimations, setImprovedAnimations] = React.useState(false);
	const [frameGroups, setFrameGroups] = React.useState(false);

	const path = history[historyIndex];
	const currentPathString = pathString(path);
	const isCurrentFavorited = favorites.some((f) => pathsEqual(f.path, currentPathString));

	const resolved = React.useMemo(() => resolveAssets(entries, assetBase), [entries, assetBase]);
	const hasTibiaFiles = !!(resolved.datName && resolved.sprName);
	const detectedSingle = React.useMemo(() => (hasTibiaFiles ? null : detectSingle(entries)), [entries, hasTibiaFiles]);
	const pickedSingle = clickedSingle ?? detectedSingle;
	const activeHandler = pickedSingle ? (getFormat(pickedSingle.formatId) ?? null) : null;
	const projectFile = activeHandler ? (activeHandler.acceptsServerItems ? pickedSingle?.name : null) : resolved.datName;

	const activeNames = React.useMemo(() => {
		const set = new Set<string>();
		if (resolved.datName) set.add(resolved.datName);
		if (resolved.sprName) set.add(resolved.sprName);
		if (resolved.base) {
			const base = resolved.base.toLowerCase();
			const otfi = entries.find(
				(e) => !e.is_dir && assetExtOf(e.name) === 'otfi' && stripAssetExt(e.name).toLowerCase() === base
			);
			if (otfi) set.add(otfi.name);
		}
		return set;
	}, [entries, resolved.datName, resolved.sprName, resolved.base]);

	const pathSep = currentPathString.includes('\\') ? '\\' : '/';
	const allowsXmlOnly = !!activeHandler?.acceptsServerItems;
	const hasServerFiles = serverFiles.otb || (allowsXmlOnly && serverFiles.xml);
	const serverOtb = customOtb
		? { label: customOtb.label, xmlFound: customOtb.xmlFound, otbFound: !!customOtb.otbPath }
		: hasServerFiles
			? {
					xmlFound: serverFiles.xml,
					otbFound: serverFiles.otb,
					label: `${currentPathString}${pathSep}${serverFiles.otb ? 'items.otb' : 'items.xml'}`
				}
			: null;

	React.useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		if (!mounted) return;
		const t = window.setTimeout(() => setMounted(false), EXIT_MS);
		return () => window.clearTimeout(t);
	}, [open, mounted]);

	React.useEffect(() => {
		if (!mounted) return;
		let cancelled = false;

		const init = async () => {
			try {
				const [d, favs, sysDirs] = await Promise.all([
					invoke<DriveInfo[]>('list_drives').catch(() => [] as DriveInfo[]),
					invoke<FavoriteFolder[]>('get_favorite_folders').catch(() => [] as FavoriteFolder[]),
					invoke<SystemDirectory[]>('get_system_directories').catch(() => [] as SystemDirectory[])
				]);
				if (cancelled) return;
				setDrives(d);
				setFavorites(favs);
				setSystemDirs(sysDirs);

				let startPath = '';
				try {
					const last = await invoke<null | string>('get_last_folder');
					if (last) startPath = last;
				} catch {
					/* ignore */
				}
				if (!startPath) {
					try {
						startPath = await invoke<string>('get_home_dir');
					} catch {
						startPath = '';
					}
				}
				if (cancelled) return;
				if (startPath) {
					setHistory([pathSegments(startPath)]);
					setHistoryIndex(0);
				} else {
					setHistory([[]]);
					setHistoryIndex(0);
				}
			} catch (e) {
				if (!cancelled) setError(String(e));
			}
		};

		void init();
		return () => {
			cancelled = true;
		};
	}, [mounted]);

	React.useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') onOpenChange(false);
		};
		document.addEventListener('keydown', onKey);
		return () => document.removeEventListener('keydown', onKey);
	}, [open, onOpenChange]);

	React.useEffect(() => {
		if (path.length === 0) {
			setEntries(
				drives.map((d) => ({
					size: null,
					is_dir: true,
					name: d.label,
					path: d.letter,
					modified_ms: null
				}))
			);
			setLoading(false);
			setError(null);
			return;
		}

		let cancelled = false;
		setLoading(true);
		setError(null);
		const target = pathString(path);

		invoke<DirEntry[]>('list_directory', { path: target })
			.then((es) => {
				if (cancelled) return;
				setEntries(es);
				setLoading(false);
			})
			.catch((e) => {
				if (cancelled) return;
				setError(String(e));
				setEntries([]);
				setLoading(false);
			});

		invoke<boolean[]>('check_files_exist', { path: target, filenames: ['items.otb', 'items.xml'] })
			.then((res) => {
				if (cancelled) return;
				setServerFiles({ otb: res[0] ?? false, xml: res[1] ?? false });
			})
			.catch(() => {
				if (!cancelled) setServerFiles({ otb: false, xml: false });
			});

		return () => {
			cancelled = true;
		};
	}, [path, drives, refreshTick]);

	React.useEffect(() => {
		if (!assetMode || !resolved.datName || !resolved.sprName || !currentPathString) {
			setAssetInfo({ otfi: null, error: null, version: null, datHeader: null, sprHeader: null });
			setAssetLoading(false);
			return;
		}

		let cancelled = false;
		setAssetLoading(true);
		setAssetInfo({ otfi: null, error: null, version: null, datHeader: null, sprHeader: null });

		const datName = resolved.datName;
		const sprName = resolved.sprName;
		const base = resolved.base ?? 'Tibia';

		(async () => {
			try {
				const datPath = await join(currentPathString, datName);
				const sprPath = await join(currentPathString, sprName);
				const [datHeader, sprHeaderRaw, otfi] = await Promise.all([
					readDatHeader(datPath),
					readSprHeader(sprPath),
					readOtfiFile(currentPathString, base)
				]);
				if (cancelled) return;
				const sprHeader: SprHeader = {
					extended: sprHeaderRaw.extended,
					signature: sprHeaderRaw.signature,
					spriteCount: sprHeaderRaw.spriteCount ?? (sprHeaderRaw as any).sprite_count
				};
				const version = datHeader.version;
				setAssetInfo({ otfi, version, datHeader, sprHeader, error: null });
				if (otfi) {
					setExtended(otfi.extended);
					setTransparency(otfi.transparency);
					setImprovedAnimations(otfi.frameDurations);
					setFrameGroups(otfi.frameGroups);
				} else if (version) {
					setExtended(version.supportsExtended);
					setTransparency(version.supportsAlphaChannel);
					setImprovedAnimations(version.supportsFrameDurations);
					setFrameGroups(version.supportsFrameDurations);
				}
			} catch (err) {
				if (!cancelled) {
					setAssetInfo({
						otfi: null,
						version: null,
						datHeader: null,
						sprHeader: null,
						error: err instanceof Error ? err.message : 'Failed to read file headers'
					});
				}
			} finally {
				if (!cancelled) setAssetLoading(false);
			}
		})();

		return () => {
			cancelled = true;
		};
	}, [assetMode, currentPathString, resolved.datName, resolved.sprName, resolved.base]);

	React.useEffect(() => {
		setPickedFile(null);
		setClickedSingle(null);
		setAssetBase(null);
		setIncludeServer(true);
	}, [currentPathString]);

	React.useEffect(() => {
		if (!assetMode) return;
		if (!projectFile) {
			setCustomOtb(null);
			return;
		}
		let cancelled = false;
		setCustomOtb(null);
		(async () => {
			const projectPath = await join(currentPathString, projectFile);
			const saved = loadOtbLink(projectPath);
			if (!saved) return;
			const linkedPath = saved.otbPath ?? saved.xmlPath;
			if (!linkedPath) return;
			let exists = false;
			try {
				const dir = await dirname(linkedPath);
				const res = await invoke<boolean[]>('check_files_exist', { path: dir, filenames: [baseName(linkedPath)] });
				exists = res[0] ?? false;
			} catch {
				exists = false;
			}
			if (cancelled) return;
			if (exists) {
				setCustomOtb({ ...saved, label: linkedPath });
			} else {
				removeOtbLink(projectPath);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [assetMode, currentPathString, projectFile]);

	const applyPickedServerFile = async (pickedPath: string) => {
		const pickedXml = pickedPath.toLowerCase().endsWith('.xml');
		const dir = await dirname(pickedPath);
		const sibling = pickedXml ? 'items.otb' : 'items.xml';
		const [siblingFound] = await invoke<boolean[]>('check_files_exist', { path: dir, filenames: [sibling] }).catch(() => [false]);
		const siblingPath = siblingFound ? await join(dir, sibling) : undefined;
		const link: OtbLink = pickedXml
			? { xmlFound: true, xmlPath: pickedPath, otbPath: siblingPath }
			: { otbPath: pickedPath, xmlPath: siblingPath, xmlFound: !!siblingFound };
		setCustomOtb({ ...link, label: pickedPath });
		setIncludeServer(true);
		if (projectFile) saveOtbLink(await join(currentPathString, projectFile), link);
	};

	const navigateTo = (next: string[]) => {
		const trimmed = history.slice(0, historyIndex + 1);
		trimmed.push(next);
		setHistory(trimmed);
		setHistoryIndex(trimmed.length - 1);
		setSelected(null);
		setNameInput('');
	};

	const navigatePath = (raw: string) => {
		const trimmed = raw.trim();
		if (!trimmed) return;
		navigateTo(pathSegments(trimmed));
	};

	const goBack = () => {
		if (historyIndex > 0) {
			setHistoryIndex(historyIndex - 1);
			setSelected(null);
			setNameInput('');
		}
	};

	const goForward = () => {
		if (historyIndex < history.length - 1) {
			setHistoryIndex(historyIndex + 1);
			setSelected(null);
			setNameInput('');
		}
	};

	const goUp = () => {
		if (path.length > 0) navigateTo(path.slice(0, -1));
	};

	const activeCompanion = activeHandler?.companion ?? null;
	const companionExt = activeCompanion?.ext ?? null;
	const dialogTitle = activeHandler?.loadDialogTitle ?? null;

	React.useEffect(() => {
		if (!companionExt || !pickedSingle) {
			setCompanionPath(null);
			return;
		}
		let cancelled = false;
		const ext = '.' + companionExt.toLowerCase();
		const hit = entries.find((e) => !e.is_dir && e.name.toLowerCase().endsWith(ext));
		void (async () => {
			const primary = await join(currentPathString, pickedSingle.name);
			const saved = loadCompanionLink(primary);
			const next = saved ?? (hit ? await join(currentPathString, hit.name) : null);
			if (!cancelled) setCompanionPath(next);
		})();
		return () => {
			cancelled = true;
		};
	}, [companionExt, entries, currentPathString, pickedSingle]);

	const matchesPick = (name: string): boolean => !!pickExts && hasExtension(name, pickExts);

	const onRowClick = (entry: DirEntry) => {
		setSelected(entry.path);
		setNameInput(entry.name);
		if (pickFileMode) {
			if (!entry.is_dir && matchesPick(entry.name)) setPickedFile(entry.name);
			return;
		}
		if (!entry.is_dir) {
			const formatId = singleFormatOf(entry.name);
			setClickedSingle(formatId ? { formatId, name: entry.name } : null);
			if (assetExtOf(entry.name)) setAssetBase(stripAssetExt(entry.name));
		}
	};

	const onRowDoubleClick = (entry: DirEntry) => {
		if (pickFileMode && !entry.is_dir) {
			if (matchesPick(entry.name)) void confirmCurrent(entry.name);
			return;
		}
		if (assetMode && !entry.is_dir && singleFormatOf(entry.name)) {
			void confirmCurrent(entry.name);
			return;
		}
		if (!pickFileMode && !entry.is_dir) return;
		if (path.length === 0) {
			navigateTo([entry.path]);
		} else {
			navigateTo([...path, entry.name]);
		}
	};

	const linkedServerFiles = async (folder: string): Promise<{ otbPath?: string; xmlPath?: string }> => {
		if (!includeServer || !projectFile) return {};
		if (customOtb) return { otbPath: customOtb.otbPath, xmlPath: customOtb.xmlPath };
		if (!hasServerFiles) return {};
		return {
			otbPath: serverFiles.otb ? await join(folder, 'items.otb') : undefined,
			xmlPath: serverFiles.xml ? await join(folder, 'items.xml') : undefined
		};
	};

	const confirmCurrent = async (pickName?: string) => {
		const target = currentPathString;
		if (!target) return;

		if (pickFileMode && onPickFile) {
			const name = pickName ?? pickedFile;
			if (!name) return;
			onPickFile(await join(target, name));
			onOpenChange(false);
			return;
		}

		const singleName = pickName && singleFormatOf(pickName) ? pickName : pickedSingle?.name;
		if (assetMode && onLoad && singleName) {
			const formatId = singleFormatOf(singleName);
			if (formatId) {
				try {
					await invoke('set_last_folder', { path: target });
				} catch {
					/* */
				}
				const primaryPath = await join(target, singleName);
				if (companionPath) saveCompanionLink(primaryPath, companionPath);
				onLoad({
					formatId,
					extended,
					frameGroups,
					transparency,
					folderPath: target,
					improvedAnimations,
					filePath: primaryPath,
					itemdbPath: companionPath ?? undefined,
					...(singleName === projectFile ? await linkedServerFiles(target) : {})
				});
				onOpenChange(false);
				return;
			}
		}

		try {
			await invoke('set_last_folder', { path: target });
		} catch {
			/* */
		}
		if (assetMode && onLoad) {
			const datPath = resolved.datName ? await join(target, resolved.datName) : undefined;
			const sprPath = resolved.sprName ? await join(target, resolved.sprName) : undefined;
			onLoad({
				datPath,
				sprPath,
				extended,
				frameGroups,
				transparency,
				improvedAnimations,
				folderPath: target,
				...(await linkedServerFiles(target))
			});
		} else if (pathOnlyMode && onFolderSelected) {
			onFolderSelected(target);
		} else if (onSelect) {
			onSelect(target, transparency);
		}
		onOpenChange(false);
	};

	const canLoad =
		(assetMode && !!pickedSingle) ||
		(assetMode && hasTibiaFiles && !!assetInfo.datHeader && !!assetInfo.sprHeader && !assetLoading);

	const saveFavorites = async (next: FavoriteFolder[]) => {
		setFavorites(next);
		try {
			await invoke('set_favorite_folders', { folders: next });
		} catch {
			/* */
		}
	};

	const toggleFavorite = async (targetPath: string) => {
		const exists = favorites.some((f) => pathsEqual(f.path, targetPath));
		if (exists) {
			await saveFavorites(favorites.filter((f) => !pathsEqual(f.path, targetPath)));
		} else {
			await saveFavorites([...favorites, { path: targetPath, name: getFolderName(targetPath) }]);
		}
	};

	const reorderFavorites = (from: number, to: number) => {
		if (from === to) return;
		const next = [...favorites];
		const [item] = next.splice(from, 1);
		next.splice(from < to ? to - 1 : to, 0, item);
		void saveFavorites(next);
	};

	return {
		path,
		goUp,
		error,
		drives,
		goBack,
		mounted,
		loading,
		entries,
		canLoad,
		selected,
		extended,
		favorites,
		nameInput,
		assetMode,
		assetInfo,
		goForward,
		serverOtb,
		pickedFile,
		systemDirs,
		onRowClick,
		navigateTo,
		activeNames,
		frameGroups,
		setExtended,
		serverFiles,
		dialogTitle,
		pickedSingle,
		navigatePath,
		assetLoading,
		pathOnlyMode,
		transparency,
		pickFileMode,
		setNameInput,
		onOpenChange,
		historyIndex,
		companionPath,
		includeServer,
		hasTibiaFiles,
		activeHandler,
		allowsXmlOnly,
		closing: !open,
		toggleFavorite,
		setFrameGroups,
		confirmCurrent,
		activeCompanion,
		setTransparency,
		setCompanionPath,
		setIncludeServer,
		computerExpanded,
		onRowDoubleClick,
		reorderFavorites,
		currentPathString,
		isCurrentFavorited,
		improvedAnimations,
		setComputerExpanded,
		applyPickedServerFile,
		setImprovedAnimations,
		historyLength: history.length,
		onRefresh: () => setRefreshTick((t) => t + 1)
	};
};
