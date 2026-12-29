import { createRoot } from 'react-dom/client';

import FindApp from './FindApp';
import './index.css';
import { registerFormat } from './lib/formats/registry';
import { tibiaHandler } from './lib/formats/tibia/handler';

registerFormat(tibiaHandler);

if (typeof window !== 'undefined') {
	document.addEventListener('contextmenu', (e) => {
		e.preventDefault();
	});
}

createRoot(document.getElementById('root')!).render(<FindApp />);
