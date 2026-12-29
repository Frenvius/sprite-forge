import type { ConversionTarget } from '~/lib/formats/conversion';

import { join } from '@tauri-apps/api/path';
import { invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';

import { getFormat } from '~/lib/formats/registry';
import { useToast } from '~/usecase/hooks/useToast';
import { useConfirm } from '~/usecase/context/ConfirmContext';
import { useAssetData } from '~/usecase/context/AssetDataContext';
import { CATALOG_FILE } from '~/lib/formats/clientAssets/constants';
import { useErrorDialog } from '~/usecase/context/ErrorDialogContext';
import { classicPaths, convertProject } from '~/lib/formats/conversion';

const fileExists = (path: string): Promise<boolean> =>
	invoke('read_file_header', { path, bytes: 1 }).then(
		() => true,
		() => false
	);

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path;

const samePath = (a: string, b: string): boolean => a.replace(/\\/g, '/').toLowerCase() === b.replace(/\\/g, '/').toLowerCase();

const choosePath = async (target: ConversionTarget): Promise<null | string> => {
	if (target.kind === 'client-assets') {
		const folder = await open({ directory: true, title: 'Choose the assets folder to write' });
		return typeof folder === 'string' ? join(folder, CATALOG_FILE) : null;
	}
	return save({
		defaultPath: 'Tibia.dat',
		filters: [{ name: 'Tibia DAT', extensions: ['dat'] }],
		title: `Convert to ${target.version.label}: choose where to save the DAT and SPR`
	});
};

export const useProjectConversion = () => {
	const { data, setLoading, modifiedSprites, modifiedSinceCompile } = useAssetData();
	const { showError } = useErrorDialog();
	const confirm = useConfirm();
	const { toast } = useToast();
	const canConvert = !!data?.sprPath && !!getFormat(data.formatId ?? 'tibia')?.convertible;

	const confirmOverwrite = async (path: string, target: ConversionTarget): Promise<boolean> => {
		if (target.kind === 'client-assets') {
			if (!(await fileExists(path))) return true;
			const replace = await confirm({
				variant: 'warning',
				confirmLabel: 'Replace',
				title: 'This folder already has client assets',
				description:
					'Its objects and sprites are replaced by the ones in this project. Maps and other data in the catalog are kept, and so are the old files.'
			});
			return replace === true;
		}

		const { datPath, sprPath, otfiPath } = classicPaths(path);
		const found = await Promise.all([datPath, sprPath, otfiPath].map(fileExists));
		const existing = [datPath, sprPath, otfiPath].filter((_, index) => found[index]).map(fileName);
		if (existing.length === 0) return true;
		const replace = await confirm({
			variant: 'warning',
			confirmLabel: 'Replace',
			title: 'Replace the existing files?',
			description: `${existing.join(', ')} in this folder will be overwritten. A .bak copy is made first when backups are on in Preferences.`
		});
		return replace === true;
	};

	const convert = async (target: ConversionTarget): Promise<void> => {
		if (!data) return;
		const path = await choosePath(target);
		if (!path) return;

		const { datPath, sprPath } = classicPaths(path);
		const outputs = target.kind === 'classic' ? [datPath, sprPath] : [path];
		const openFiles = [data.datPath, data.sprPath].filter((file): file is string => !!file);
		if (outputs.some((output) => openFiles.some((file) => samePath(output, file)))) {
			toast({
				variant: 'destructive',
				title: 'Choose another location',
				description: 'The conversion cannot overwrite the project that is open.'
			});
			return;
		}
		if (!(await confirmOverwrite(path, target))) return;

		try {
			setLoading(true);
			const written = await convertProject({
				data,
				path,
				target,
				modifiedSprites,
				modifiedItems: modifiedSinceCompile,
				onProgress: (stage, current, total) => setLoading(true, { stage, total, current })
			});
			toast({ duration: 8000, title: 'Conversion complete', description: `Saved ${written}. The open project did not change.` });
		} catch (error) {
			showError('Conversion failed', error);
		} finally {
			setLoading(false);
		}
	};

	return { convert, canConvert };
};
