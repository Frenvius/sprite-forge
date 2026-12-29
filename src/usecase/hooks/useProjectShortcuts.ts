import React from 'react';

interface ProjectShortcuts {
	open: () => void;
	save: () => void;
}

export const useProjectShortcuts = (shortcuts: ProjectShortcuts): void => {
	const shortcutsRef = React.useRef(shortcuts);
	shortcutsRef.current = shortcuts;

	React.useEffect(() => {
		const runShortcut = (event: KeyboardEvent) => {
			if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
			const key = event.key.toLowerCase();
			if (key !== 's' && key !== 'o') return;
			event.preventDefault();
			const isDialogOpen = !!document.querySelector('[role="dialog"], [role="alertdialog"]');
			if (event.repeat || isDialogOpen) return;
			if (key === 's') shortcutsRef.current.save();
			else shortcutsRef.current.open();
		};
		window.addEventListener('keydown', runShortcut);
		return () => window.removeEventListener('keydown', runShortcut);
	}, []);
};
