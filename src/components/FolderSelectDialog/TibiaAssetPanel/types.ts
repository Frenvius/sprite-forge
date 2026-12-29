import type { AssetInfo } from '~/usecase/hooks/useFolderSelectDialog';

import type React from 'react';

export interface TibiaAssetPanelProps {
	info: AssetInfo;
	loading: boolean;
	extended: boolean;
	frameGroups: boolean;
	transparency: boolean;
	children: React.ReactNode;
	improvedAnimations: boolean;
	onExtendedChange: (v: boolean) => void;
	onFrameGroupsChange: (v: boolean) => void;
	onTransparencyChange: (v: boolean) => void;
	onImprovedAnimationsChange: (v: boolean) => void;
}
