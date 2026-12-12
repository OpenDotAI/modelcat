import type { DrawerController, DrawerHooks } from './types';

interface NamedAnimation extends Animation {
    readonly animationName: string;
}

function isNamedAnimation(animation: Animation): animation is NamedAnimation {
    return 'animationName' in animation && typeof animation.animationName === 'string';
}

window.modelcatDrawer = function (
    dialog: HTMLDialogElement,
    closeButton: HTMLButtonElement,
    { beforeClose, afterClose }: DrawerHooks = {}
): DrawerController {
    function onBackdrop(event: MouseEvent): boolean {
        if (event.target !== dialog) return false;
        const { left, right, top, bottom } = dialog.getBoundingClientRect();
        return event.clientX < left || event.clientX >= right || event.clientY < top || event.clientY >= bottom;
    }

    let pendingClose: Animation | null | undefined;
    async function close(restoreFocus = true): Promise<void> {
        if (!dialog.open || dialog.inert) return;
        dialog.inert = true;
        beforeClose?.();
        const computed = getComputedStyle(dialog);
        dialog.style.setProperty('--drawer-from', computed.transform === 'none' ? 'translateX(0)' : computed.transform);
        dialog.style.setProperty('--drawer-from-opacity', computed.opacity || '1');
        dialog.dataset.closing = '';
        const exit = dialog.getAnimations().find(
            animation => isNamedAnimation(animation) && animation.animationName === 'drawer-leave'
        );
        pendingClose = exit;
        if (exit) await exit.finished.catch(() => {});
        if (dialog.open && dialog.inert && pendingClose === exit) finish(restoreFocus);
    }

    function finish(restoreFocus: boolean): void {
        pendingClose = null;
        dialog.close();
        delete dialog.dataset.closing;
        dialog.style.removeProperty('--drawer-from');
        dialog.style.removeProperty('--drawer-from-opacity');
        dialog.inert = false;
        afterClose?.(restoreFocus);
    }

    let pressedBackdrop = false;
    dialog.onpointerdown = (event: PointerEvent) => {
        pressedBackdrop = event.button === 0 && onBackdrop(event);
    };
    dialog.onclick = (event: MouseEvent) => {
        if (pressedBackdrop && onBackdrop(event) && !closeButton.disabled) void close();
        pressedBackdrop = false;
    };
    dialog.oncancel = (event: Event) => {
        event.preventDefault();
        if (!closeButton.disabled) void close();
    };
    closeButton.onclick = () => {
        void close();
    };
    return {
        open() {
            if (dialog.inert || pendingClose) {
                const closing = pendingClose;
                pendingClose = null;
                closing?.cancel();
                finish(false);
            }
            if (!dialog.open) dialog.showModal();
        },
        close,
        dismiss() {
            if (!dialog.open) return;
            if (!dialog.inert) beforeClose?.();
            finish(false);
        }
    };
};
