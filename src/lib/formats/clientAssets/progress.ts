import type { LoadRequest } from '../registry';

import { listen } from '@tauri-apps/api/event';

interface SheetProgress {
	total: number;
	current: number;
}

export const withSheetProgress = async <T>(
	stage: string,
	onProgress: LoadRequest['onProgress'],
	run: () => Promise<T>
): Promise<T> => {
	const unlisten = await listen<SheetProgress>('client-assets-progress', ({ payload }) =>
		onProgress?.(stage, payload.current, payload.total)
	);
	try {
		return await run();
	} finally {
		unlisten();
	}
};
