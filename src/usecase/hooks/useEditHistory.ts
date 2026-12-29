import type { AssetData, FormatConfig } from '~/lib/formats/tibia';
import type { EditScope, EditSnapshot, HistoryEntry } from '~/usecase/util/editHistory';

import React from 'react';

import { applyEdit, isSameEdit, captureEdit, EditHistory, completeEdit } from '~/usecase/util/editHistory';

interface EditHistoryOptions {
	data: null | AssetData;
	formatConfig: FormatConfig;
	isLoadingRef: React.RefObject<boolean>;
	onEdit: (before: EditSnapshot, after: EditSnapshot) => void;
}

const EMPTY_PROJECT = { spritesCount: 0 } as AssetData;

export const useEditHistory = ({ data, onEdit, formatConfig, isLoadingRef }: EditHistoryOptions) => {
	const historyRef = React.useRef(new EditHistory());
	const [available, setAvailable] = React.useState({ canUndo: false, canRedo: false });

	const refreshAvailable = React.useCallback(() => {
		const { canUndo, canRedo } = historyRef.current;
		setAvailable({ canUndo, canRedo });
	}, []);

	const clearHistory = React.useCallback(() => {
		historyRef.current.clear();
		refreshAvailable();
	}, [refreshAvailable]);

	const beginEdit = React.useCallback((scope: EditScope = {}) => captureEdit(data ?? EMPTY_PROJECT, scope), [data]);

	const commitEdit = React.useCallback(
		(label: string, before: EditSnapshot, created?: EditScope, mergeKey?: string) => {
			if (!data) return;
			const after = completeEdit(data, before, created);
			if (isSameEdit(before, after)) return;
			historyRef.current.record({ label, after, before, mergeKey, recordedAt: Date.now() });
			refreshAvailable();
			onEdit(before, after);
		},
		[data, onEdit, refreshAvailable]
	);

	const runEdit = React.useCallback(
		(label: string, scope: EditScope, mutate: () => void, mergeKey?: string) => {
			const before = beginEdit(scope);
			mutate();
			commitEdit(label, before, undefined, mergeKey);
		},
		[beginEdit, commitEdit]
	);

	const restore = React.useCallback(
		(entry: null | HistoryEntry, target: 'after' | 'before'): null | string => {
			if (!data || !entry) return null;
			const snapshot = entry[target];
			const current = completeEdit(data, snapshot);
			applyEdit(data, snapshot, formatConfig);
			refreshAvailable();
			onEdit(current, snapshot);
			return entry.label;
		},
		[data, onEdit, formatConfig, refreshAvailable]
	);

	const undo = React.useCallback(
		() => (isLoadingRef.current ? null : restore(historyRef.current.takeUndo(), 'before')),
		[restore, isLoadingRef]
	);

	const redo = React.useCallback(
		() => (isLoadingRef.current ? null : restore(historyRef.current.takeRedo(), 'after')),
		[restore, isLoadingRef]
	);

	return { undo, redo, runEdit, beginEdit, commitEdit, clearHistory, ...available };
};
