import type { ThingType } from '~/lib/formats/tibia';
import type { ImportResult } from '~/lib/formats/tibia/import';

import React from 'react';

import { loadSprites } from '~/lib/formats/sprites';
import { storedForm } from '~/usecase/util/thingDraft';
import { useAssetData } from '~/usecase/context/AssetDataContext';
import { getCategoryMap, importObjectSheet } from '~/lib/formats/tibia';

export const useSheetImport = () => {
	const { data, setDraft, beginEdit, commitEdit } = useAssetData();

	return React.useCallback(
		async (thing: ThingType, imagePath: string, allocateNewSprites: boolean): Promise<ImportResult> => {
			if (!data) return { success: false };
			const { id, category } = thing;
			const spriteIds = [thing, ...(thing.frameGroupsData ?? [])].flatMap((texture) => texture.spriteIndex);
			await loadSprites(data, spriteIds);

			const before = beginEdit({ spriteIds, things: [{ id, category }] });
			const result = await importObjectSheet(thing, data, imagePath, { isNew: allocateNewSprites });
			if (!result.success || !result.updatedThing) return result;

			getCategoryMap(data, category).set(id, storedForm(result.updatedThing));
			setDraft(id, category, null);
			commitEdit('Import image', before, { spriteIds: result.spriteIds });
			return result;
		},
		[data, setDraft, beginEdit, commitEdit]
	);
};
