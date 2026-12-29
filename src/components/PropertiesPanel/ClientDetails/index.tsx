import type { ClientDetails as Details } from '~/lib/formats/tibia';

import { NpcOffers } from './NpcOffers';
import { ThingCategory } from '~/lib/formats/tibia';
import { useAssetData } from '~/usecase/context/AssetDataContext';
import { describeAttribute } from '~/lib/formats/clientAssets/attributes';

interface ClientDetailsProps {
	details: Details;
}

export const ClientDetails = ({ details }: ClientDetailsProps) => {
	const { getThing } = useAssetData();
	const itemName = (id: number): string => getThing(id, ThingCategory.ITEM)?.marketName ?? '';

	return (
		<div>
			<div className="flex items-center justify-between gap-2 pb-1 mb-3 border-b border-border/30">
				<h4 className="text-[11px] font-bold text-primary/80 uppercase tracking-wider">Client Attributes</h4>
				<span className="text-[10px] text-muted-foreground whitespace-nowrap">Read only</span>
			</div>
			<div className="space-y-2 pl-1">
				{details.description && <p className="text-xs text-foreground break-words">{details.description}</p>}
				{details.attributes.length > 0 && (
					<dl className="space-y-2">
						{details.attributes.map((attribute) => {
							const { label, value, itemId } = describeAttribute(attribute);
							const name = itemId === undefined ? '' : itemName(itemId);
							return (
								<div key={attribute.id} className="flex flex-wrap items-start justify-between gap-x-3">
									<dt className="text-xs text-muted-foreground">{label}</dt>
									<dd className="text-xs text-foreground text-right break-words ml-auto">
										{name ? `${value} - ${name}` : value}
									</dd>
								</div>
							);
						})}
					</dl>
				)}
				{details.npcOffers.length > 0 && <NpcOffers itemName={itemName} offers={details.npcOffers} />}
			</div>
		</div>
	);
};
