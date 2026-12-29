import { Package, XCircle, FolderOpen, CheckCircle2 } from 'lucide-react';

import { Label } from '~/components/ui/label';
import { Switch } from '~/components/ui/switch';

interface ServerItemsFieldProps {
	included: boolean;
	onBrowse: () => void;
	allowsXmlOnly: boolean;
	onIncludedChange: (included: boolean) => void;
	serverOtb: null | { label: string; otbFound: boolean; xmlFound: boolean };
}

export const ServerItemsField = ({ included, onBrowse, serverOtb, allowsXmlOnly, onIncludedChange }: ServerItemsFieldProps) => (
	<div className="fb-asset-field">
		<Label className="fb-asset-label">
			<Package size={13} className="fb-asset-label-icon" />
			Server Items
			<span className="fb-asset-otfi-badge">optional</span>
		</Label>
		<div className="fb-server-box">
			{serverOtb ? (
				<>
					<label title={serverOtb.label} className="fb-asset-toggle">
						<span>Include {serverOtb.otbFound ? 'items.otb' : 'items.xml'}</span>
						<Switch checked={included} className="scale-75" onCheckedChange={onIncludedChange} />
					</label>
					<div className="fb-server-files">
						<div className="fb-asset-toggle">
							<span>items.otb</span>
							<span className={serverOtb.otbFound ? 'fb-asset-value-ok' : 'fb-asset-value-muted'}>
								{serverOtb.otbFound ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
							</span>
						</div>
						<div className="fb-asset-toggle">
							<span>items.xml</span>
							<span className={serverOtb.xmlFound ? 'fb-asset-value-ok' : 'fb-asset-value-muted'}>
								{serverOtb.xmlFound ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
							</span>
						</div>
					</div>
					<button type="button" onClick={onBrowse} className="fb-asset-otb-browse">
						<FolderOpen size={13} />
						Choose a different file…
					</button>
				</>
			) : (
				<>
					<span className="fb-server-empty">No {allowsXmlOnly ? 'items.otb or items.xml' : 'items.otb'} linked.</span>
					<button type="button" onClick={onBrowse} className="fb-asset-otb-browse">
						<FolderOpen size={13} />
						Browse for {allowsXmlOnly ? 'server items' : 'items.otb'}…
					</button>
				</>
			)}
		</div>
	</div>
);
