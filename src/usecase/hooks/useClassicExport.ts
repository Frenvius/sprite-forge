import { save } from '@tauri-apps/plugin-dialog';

import { getFormat } from '~/lib/formats/registry';
import { errorToString } from '~/lib/errorMessage';
import { useToast } from '~/usecase/hooks/useToast';
import { useAssetData } from '~/usecase/context/AssetDataContext';

export const useClassicExport = () => {
	const { data, setLoading, modifiedSprites, modifiedSinceCompile } = useAssetData();
	const { toast } = useToast();
	const exporter = data?.formatId ? getFormat(data.formatId)?.exportClassic : undefined;

	const exportClassic = async () => {
		if (!data || !exporter) return;

		const datPath = await save({
			defaultPath: 'Tibia.dat',
			filters: [{ name: 'Tibia DAT', extensions: ['dat'] }],
			title: 'Convert to 10.98: choose where to save the DAT and SPR'
		});
		if (!datPath) return;

		try {
			setLoading(true);
			const result = await exporter({
				data,
				datPath,
				modifiedSprites,
				modifiedItems: modifiedSinceCompile,
				onProgress: (stage, current, total) => setLoading(true, { stage, total, current })
			});
			toast({
				title: 'Converted to 10.98',
				description: `Saved ${result.datPath} and its .spr with ${result.spritesCount.toLocaleString()} unique sprites.`
			});
		} catch (err) {
			toast({ variant: 'destructive', title: 'Conversion failed', description: errorToString(err) });
		} finally {
			setLoading(false);
		}
	};

	return { exportClassic, canExportClassic: !!exporter };
};
