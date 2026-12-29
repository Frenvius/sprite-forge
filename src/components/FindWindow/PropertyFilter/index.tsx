import { Switch } from '~/components/ui/switch';

interface PropertyFilterProps {
	label: string;
	checked: boolean;
	onToggle: () => void;
}

export const PropertyFilter = ({ label, checked, onToggle }: PropertyFilterProps) => (
	<label className="flex items-center justify-between">
		<span className="text-xs">{label}</span>
		<Switch checked={checked} onCheckedChange={onToggle} />
	</label>
);
