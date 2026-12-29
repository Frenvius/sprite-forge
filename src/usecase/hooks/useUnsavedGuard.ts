import React from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';

import { useConfirm } from '~/usecase/context/ConfirmContext';
import { useAssetData } from '~/usecase/context/AssetDataContext';

export const useUnsavedGuard = (save: () => Promise<boolean>) => {
	const { data, isLoading, hasPendingDraft, hasModifiedItems } = useAssetData();
	const confirm = useConfirm();
	const hasModified = !!data && hasModifiedItems();
	const hasUnsavedWork = hasModified || (!!data && hasPendingDraft);

	const confirmLeaving = async (): Promise<boolean> => {
		if (isLoading) {
			const leave = await confirm({
				variant: 'warning',
				confirmLabel: 'Leave anyway',
				title: 'An operation is still running',
				description: 'Leaving now interrupts it, and changes that were not saved yet are lost.'
			});
			return leave === true;
		}
		if (!hasUnsavedWork) return true;
		if (!hasModified) {
			const discard = await confirm({
				variant: 'warning',
				confirmLabel: 'Discard edits',
				title: 'Discard the edits in the properties panel?',
				description: 'They were not applied yet. Use Save in the panel to keep them.'
			});
			return discard === true;
		}

		const choice = await confirm({
			variant: 'warning',
			confirmLabel: 'Save',
			alternateLabel: 'Discard',
			title: 'Save your changes first?',
			description: 'This project has changes that were not compiled to disk.'
		});
		if (choice === 'alternate') return true;
		return choice && (await save());
	};

	const confirmLeavingRef = React.useRef(confirmLeaving);
	confirmLeavingRef.current = confirmLeaving;

	React.useEffect(() => {
		const appWindow = getCurrentWindow();
		const unlisten = appWindow.onCloseRequested(async (event) => {
			event.preventDefault();
			if (await confirmLeavingRef.current()) await appWindow.destroy();
		});
		return () => {
			void unlisten.then((stop) => stop());
		};
	}, []);

	React.useEffect(() => {
		if (!hasUnsavedWork) return;
		const warnBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
		window.addEventListener('beforeunload', warnBeforeUnload);
		return () => window.removeEventListener('beforeunload', warnBeforeUnload);
	}, [hasUnsavedWork]);

	return { confirmLeaving };
};
