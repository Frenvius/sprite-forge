import type { CompileRequest, ServerSaveResult } from '../registry';

import { invoke } from '@tauri-apps/api/core';
import { join, dirname } from '@tauri-apps/api/path';

import { usesClientIds } from '../tibia/otb';

const SERVER_FILE = 'appearances.dat';

type ServerCopy = (result: ServerSaveResult) => Promise<ServerSaveResult>;

export const planServerCopy = async ({ data, confirmServerAppearances }: CompileRequest): Promise<null | ServerCopy> => {
	const { serverItems, datPath: catalogPath } = data;
	if (!serverItems?.xmlPath || !usesClientIds(serverItems)) return null;

	const serverPath = await join(await dirname(serverItems.xmlPath), SERVER_FILE);
	const matches = await invoke<null | boolean>('server_appearances_match', { serverPath, catalogPath });
	if (matches === null || (!matches && !(await confirmServerAppearances?.()))) return null;

	return async (result) => {
		try {
			await invoke('backup_file', { path: serverPath });
			await invoke('copy_server_appearances', { serverPath, catalogPath });
			return { ...result, savedFiles: [...result.savedFiles, SERVER_FILE] };
		} catch (err) {
			return { ...result, warning: `The client was saved, but ${serverPath} was not updated: ${String(err)}` };
		}
	};
};
