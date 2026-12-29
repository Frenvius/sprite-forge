import type { ThingCategory } from '~/lib/formats/tibia';
import type { ThingDraft } from '~/usecase/util/thingDraft';

import React from 'react';

import { thingKey } from '~/usecase/util/editHistory';

export const useThingDrafts = () => {
	const draftsRef = React.useRef<Map<string, ThingDraft>>(new Map());
	const [draftKeys, setDraftKeys] = React.useState<ReadonlySet<string>>(new Set());

	const publish = React.useCallback(() => {
		setDraftKeys((keys) => {
			const drafts = draftsRef.current;
			const unchanged = keys.size === drafts.size && [...keys].every((key) => drafts.has(key));
			return unchanged ? keys : new Set(drafts.keys());
		});
	}, []);

	const getDraft = React.useCallback(
		(id: number, category: ThingCategory): null | ThingDraft => draftsRef.current.get(thingKey(id, category)) ?? null,
		[]
	);

	const setDraft = React.useCallback(
		(id: number, category: ThingCategory, draft: null | ThingDraft) => {
			if (draft) draftsRef.current.set(thingKey(id, category), draft);
			else draftsRef.current.delete(thingKey(id, category));
			publish();
		},
		[publish]
	);

	const clearDrafts = React.useCallback(() => {
		draftsRef.current.clear();
		publish();
	}, [publish]);

	const draftedThings = React.useCallback(() => Array.from(draftsRef.current.values(), ({ base }) => base), []);

	return { getDraft, setDraft, draftKeys, clearDrafts, draftedThings };
};
