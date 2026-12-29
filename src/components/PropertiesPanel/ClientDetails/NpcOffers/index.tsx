import type { NpcOffer } from '~/lib/formats/tibia';

interface NpcOffersProps {
	offers: NpcOffer[];
	itemName: (id: number) => string;
}

export const NpcOffers = ({ offers, itemName }: NpcOffersProps) => {
	const formatPrice = (price: number, { currencyItem, currencyName }: NpcOffer): string => {
		const currency = currencyName || (currencyItem ? itemName(currencyItem) || `item ${currencyItem}` : 'gp');
		return `${price.toLocaleString('en-US')} ${currency}`;
	};

	return (
		<div>
			<h5 className="text-xs text-muted-foreground mb-1">NPC Trades ({offers.length})</h5>
			<ul className="max-h-48 overflow-y-auto space-y-1.5 pl-2 pr-1 border-l-2 border-border/30">
				{offers.map((offer, index) => (
					<li key={index} className="flex flex-wrap items-start justify-between gap-x-3 text-[11px]">
						<div>
							<div className="text-foreground break-words">{offer.npc}</div>
							<div className="text-[10px] text-muted-foreground break-words">{offer.location}</div>
						</div>
						<div className="text-right text-foreground ml-auto">
							{offer.sellPrice > 0 && <div>Sells for {formatPrice(offer.sellPrice, offer)}</div>}
							{offer.buyPrice > 0 && <div>Buys for {formatPrice(offer.buyPrice, offer)}</div>}
						</div>
					</li>
				))}
			</ul>
		</div>
	);
};
