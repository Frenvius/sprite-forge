export const isEditableTarget = (target: null | EventTarget): boolean =>
	target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName));

export const isDialogOpen = (): boolean =>
	!!document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])');
