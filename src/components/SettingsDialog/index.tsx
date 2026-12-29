import React from 'react';

import { Label } from '~/components/ui/label';
import { Slider } from '~/components/ui/slider';
import { Switch } from '~/components/ui/switch';
import { Button } from '~/components/ui/button';
import { ZOOM_LEVELS } from '~/usecase/util/constants';
import { useGeneralSettings } from '~/usecase/context/GeneralSettingsContext';
import { Select, SelectItem, SelectValue, SelectContent, SelectTrigger } from '~/components/ui/select';
import { Dialog, DialogTitle, DialogHeader, DialogContent, DialogDescription } from '~/components/ui/dialog';

interface SettingsDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

const MIN = 25;
const MAX = 500;
const STEP = 25;
const BACKUP_CHOICES = [1, 3, 5, 10, 20, 0];

export const SettingsDialog = ({ open, onOpenChange }: SettingsDialogProps) => {
	const { settings, setSettings } = useGeneralSettings();
	const [objects, setObjects] = React.useState(settings.listAmountObjects);
	const [sprites, setSprites] = React.useState(settings.listAmountSprites);
	const [thumbScale, setThumbScale] = React.useState(settings.listThumbScale);

	React.useEffect(() => {
		if (open) {
			setObjects(settings.listAmountObjects);
			setSprites(settings.listAmountSprites);
			setThumbScale(settings.listThumbScale);
		}
	}, [open, settings.listAmountObjects, settings.listAmountSprites, settings.listThumbScale]);

	const backupChoices = BACKUP_CHOICES.includes(settings.backupsKept)
		? BACKUP_CHOICES
		: [settings.backupsKept, ...BACKUP_CHOICES];

	const commit = (next: { objects: number; sprites: number }) => {
		setSettings({
			...settings,
			listAmountObjects: next.objects,
			listAmountSprites: next.sprites
		});
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[90vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[480px]">
				<DialogHeader className="space-y-1 px-6 pt-6 pb-4 border-b-0">
					<DialogTitle className="text-lg font-semibold tracking-tight">Settings</DialogTitle>
					<DialogDescription className="text-xs">Tweak how Sprite Forge loads and lists things.</DialogDescription>
				</DialogHeader>

				<div className="border-b border-border px-6">
					<div className="inline-flex h-9 items-center border-b-2 border-primary px-1 text-sm font-medium">General</div>
				</div>

				<div className="min-h-0 space-y-5 overflow-y-auto px-6 py-5">
					<section className="space-y-3">
						<h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">List Amount</h3>
						<div className="space-y-3 rounded-lg border border-border bg-muted/40 p-3">
							<div className="flex items-center gap-3">
								<Slider
									min={MIN}
									max={MAX}
									step={STEP}
									value={[objects]}
									className="flex-1"
									onValueChange={(v) => setObjects(v[0])}
									onValueCommit={(v) => commit({ sprites, objects: v[0] })}
								/>
								<span className="w-10 text-right text-sm font-mono text-foreground">{objects}</span>
								<span className="w-14 text-xs text-primary">Objects</span>
							</div>
							<div className="flex items-center gap-3">
								<Slider
									min={MIN}
									max={MAX}
									step={STEP}
									value={[sprites]}
									className="flex-1"
									onValueChange={(v) => setSprites(v[0])}
									onValueCommit={(v) => commit({ objects, sprites: v[0] })}
								/>
								<span className="w-10 text-right text-sm font-mono text-foreground">{sprites}</span>
								<span className="w-14 text-xs text-primary">Sprites</span>
							</div>
						</div>
						<p className="text-[10px] text-muted-foreground">
							Items per page in the object and sprite lists. Affects pagination, prefetch, and scroll behavior.
						</p>
					</section>

					<section className="space-y-3">
						<h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Thumbnail Size</h3>
						<div className="flex items-center gap-3 rounded-lg border border-border bg-muted/40 p-3">
							<Slider
								min={100}
								max={300}
								step={10}
								className="flex-1"
								value={[Math.round(thumbScale * 100)]}
								onValueChange={(v) => setThumbScale(v[0] / 100)}
								onValueCommit={(v) => setSettings({ ...settings, listThumbScale: v[0] / 100 })}
							/>
							<span className="w-12 text-right text-sm font-mono text-foreground">{Math.round(thumbScale * 100)}%</span>
						</div>
						<p className="text-[10px] text-muted-foreground">Size of the sprite thumbnails in the object list.</p>
					</section>

					<section className="space-y-3">
						<h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Preview</h3>
						<label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3 cursor-pointer">
							<div className="space-y-0.5">
								<div className="text-sm text-foreground">Auto-play animation</div>
								<div className="text-[10px] text-muted-foreground">Start animating when opening an animated object.</div>
							</div>
							<Switch
								checked={settings.autoPlayAnimation}
								onCheckedChange={(checked) => setSettings({ ...settings, autoPlayAnimation: checked })}
							/>
						</label>
						<div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3">
							<div className="space-y-0.5">
								<div className="text-sm text-foreground">Default zoom</div>
								<div className="text-[10px] text-muted-foreground">Zoom level applied when opening an object.</div>
							</div>
							<div className="flex gap-1">
								{ZOOM_LEVELS.map((level) => (
									<Button
										size="sm"
										key={level}
										className="h-7 w-9 font-mono text-xs"
										variant={settings.defaultZoom === level ? 'default' : 'outline'}
										onClick={() => setSettings({ ...settings, defaultZoom: level })}
									>
										{level}x
									</Button>
								))}
							</div>
						</div>
					</section>

					<section className="space-y-3">
						<h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Saving</h3>
						<label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3 cursor-pointer">
							<div className="space-y-0.5">
								<div className="text-sm text-foreground">Back up files on save</div>
								<div className="text-[10px] text-muted-foreground">
									Copy the existing files to a timestamped .bak before overwriting.
								</div>
							</div>
							<Switch
								checked={settings.backupOnSave}
								onCheckedChange={(checked) => setSettings({ ...settings, backupOnSave: checked })}
							/>
						</label>
						<div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-3">
							<div>
								<Label htmlFor="backups-kept" className="text-sm font-normal text-foreground">
									Backups to keep
								</Label>
								<div className="text-[10px] text-muted-foreground">Per file, oldest removed first.</div>
							</div>
							<Select
								disabled={!settings.backupOnSave}
								value={String(settings.backupsKept)}
								onValueChange={(value) => setSettings({ ...settings, backupsKept: Number(value) })}
							>
								<SelectTrigger id="backups-kept" className="h-8 w-28 text-xs">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{backupChoices.map((count) => (
										<SelectItem key={count} value={String(count)}>
											{count === 0 ? 'Keep all' : count}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>
					</section>
				</div>
			</DialogContent>
		</Dialog>
	);
};
