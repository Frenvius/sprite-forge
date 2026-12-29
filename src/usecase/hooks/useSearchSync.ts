import type { AssetData } from '~/lib/formats/tibia';
import type { ThingRef } from '~/usecase/util/editHistory';

import React from 'react';

import { log } from '~/lib/log';
import { thingKey } from '~/usecase/util/editHistory';
import { sendThingChanges } from '~/lib/formats/tibia';

const SYNC_DELAY_MS = 300;

export const useSearchSync = (data: null | AssetData) => {
	const pendingRef = React.useRef<Map<string, ThingRef>>(new Map());
	const timerRef = React.useRef<ReturnType<typeof setTimeout>>();

	React.useEffect(() => {
		pendingRef.current.clear();
		return () => clearTimeout(timerRef.current);
	}, [data]);

	return React.useCallback(
		(refs: Iterable<ThingRef>) => {
			if (!data?.datPath) return;
			for (const { id, category } of refs) pendingRef.current.set(thingKey(id, category), { id, category });
			if (pendingRef.current.size === 0) return;

			clearTimeout(timerRef.current);
			timerRef.current = setTimeout(() => {
				const changed = [...pendingRef.current.values()];
				pendingRef.current.clear();
				sendThingChanges(data, changed).catch((error) => log.error('Failed to update the search index', error));
			}, SYNC_DELAY_MS);
		},
		[data]
	);
};
