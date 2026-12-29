import type { ConversionTarget } from '~/lib/formats/conversion';

import React from 'react';
import { AlertTriangle } from 'lucide-react';

import { Label } from '~/components/ui/label';
import { Button } from '~/components/ui/button';
import { Switch } from '~/components/ui/switch';
import { CLIENT_VERSIONS } from '~/lib/formats/tibia/types';
import { useAssetData } from '~/usecase/context/AssetDataContext';
import { conversionWarnings } from '~/lib/formats/conversion/warnings';
import { useProjectConversion } from '~/usecase/hooks/useProjectConversion';
import { Select, SelectItem, SelectValue, SelectContent, SelectTrigger } from '~/components/ui/select';
import { Dialog, DialogTitle, DialogFooter, DialogHeader, DialogContent, DialogDescription } from '~/components/ui/dialog';

interface ConvertDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

const CLIENT_ASSETS = 'client-assets';
const DEFAULT_LABEL = '10.98';
const VERSIONS = [...CLIENT_VERSIONS].reverse();

const findVersion = (label: string) => VERSIONS.find((version) => version.label === label) ?? VERSIONS[0];

export const ConvertDialog = ({ open, onOpenChange }: ConvertDialogProps) => {
	const { data } = useAssetData();
	const { convert } = useProjectConversion();
	const [targetLabel, setTargetLabel] = React.useState(DEFAULT_LABEL);
	const [extended, setExtended] = React.useState(true);
	const [transparency, setTransparency] = React.useState(false);
	const isFromClientAssets = data?.formatId === CLIENT_ASSETS;

	const target = React.useMemo<ConversionTarget>(
		() =>
			targetLabel === CLIENT_ASSETS
				? { kind: 'client-assets' }
				: { extended, transparency, kind: 'classic', version: findVersion(targetLabel) },
		[extended, targetLabel, transparency]
	);
	const warnings = React.useMemo(() => (open && data ? conversionWarnings(data, target) : []), [open, data, target]);

	const selectTarget = (label: string) => {
		setTargetLabel(label);
		if (label !== CLIENT_ASSETS) setExtended(findVersion(label).supportsExtended);
	};

	React.useEffect(() => {
		if (!open) return;
		selectTarget(DEFAULT_LABEL);
		setTransparency(!isFromClientAssets && !!data?.transparency);
	}, [open, isFromClientAssets, data?.transparency]);

	const startConversion = () => {
		onOpenChange(false);
		void convert(target);
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-[460px]">
				<DialogHeader>
					<DialogTitle>Convert to another version</DialogTitle>
					<DialogDescription>
						Writes a converted copy, including changes you have not compiled. The open project stays as it is.
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-4 py-2">
					<div className="space-y-1.5">
						<Label className="text-xs" htmlFor="convert-target">
							Target version
						</Label>
						<Select value={targetLabel} onValueChange={selectTarget}>
							<SelectTrigger id="convert-target" className="h-8 text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent className="max-h-72">
								{!isFromClientAssets && (
									<SelectItem value={CLIENT_ASSETS}>12+ client assets (catalog and sprite sheets)</SelectItem>
								)}
								{VERSIONS.map(({ label }) => (
									<SelectItem key={label} value={label}>
										{label} (.dat and .spr)
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>

					{target.kind === 'classic' && (
						<div className="space-y-3 rounded-md border border-border/50 bg-secondary/30 p-3">
							<label className="flex items-center justify-between gap-3 text-xs">
								<span>
									Extended sprite ids
									<span className="block text-muted-foreground">Standard from 9.60. Older clients need support for it.</span>
								</span>
								<Switch checked={extended} onCheckedChange={setExtended} disabled={target.version.supportsExtended} />
							</label>
							<label className="flex items-center justify-between gap-3 text-xs">
								<span>
									Transparency
									<span className="block text-muted-foreground">Keeps semi-transparent pixels. The client must support it.</span>
								</span>
								<Switch checked={transparency} onCheckedChange={setTransparency} />
							</label>
						</div>
					)}

					{warnings.length > 0 && (
						<div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
							<div className="flex items-center gap-2 font-medium text-amber-500">
								<AlertTriangle className="h-3.5 w-3.5" />
								What does not fit in this version
							</div>
							<ul className="list-disc space-y-1 pl-5">
								{warnings.map((warning) => (
									<li key={warning}>{warning}</li>
								))}
							</ul>
						</div>
					)}
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						Cancel
					</Button>
					<Button onClick={startConversion}>Choose location…</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
};
