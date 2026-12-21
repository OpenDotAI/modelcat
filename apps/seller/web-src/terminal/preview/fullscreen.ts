export interface PreviewFullscreenHeaderState {
    fileName: string;
    filePath: string;
    metaItems: string[];
    canDownload: boolean;
    downloading: boolean;
    downloadTitle: string;
    showExternalOpen: boolean;
    externalOpenDisabled: boolean;
    externalOpenBusy: boolean;
    externalOpenTitle: string;
    copyLabel: string;
}

export interface PreviewFullscreenOptions {
    getModeActionsEl: () => HTMLElement | null;
    getFindBarEl: () => HTMLElement | null;
    getDownloadStatusEl: () => HTMLElement | null;
    getContentEl: () => HTMLElement | null;
    onOpenExternal: () => void;
    onDownload: () => void;
    onCopyPath: () => void;
    onCloseFocus?: () => void;
}

export interface PreviewFullscreenController {
    isOpen: () => boolean;
    open: (header: PreviewFullscreenHeaderState) => boolean;
    close: (restoreFocus?: boolean) => boolean;
    syncHeader: (header: PreviewFullscreenHeaderState) => void;
}

interface ReparentSlot {
    el: HTMLElement;
    anchor: Comment;
}

function captureScrollPositions(root: HTMLElement | null): Array<{ el: HTMLElement; top: number; left: number }> {
    if (!root) return [];
    const saved: Array<{ el: HTMLElement; top: number; left: number }> = [];
    saved.push({ el: root, top: root.scrollTop, left: root.scrollLeft });
    const inner = root.querySelector<HTMLElement>('.term-code-viewer, .term-json-tree, .term-preview-code');
    if (inner) {
        saved.push({ el: inner, top: inner.scrollTop, left: inner.scrollLeft });
    }
    return saved;
}

function restoreScrollPositions(saved: Array<{ el: HTMLElement; top: number; left: number }>): void {
    for (const item of saved) {
        if (!item.el.isConnected) continue;
        item.el.scrollTop = item.top;
        item.el.scrollLeft = item.left;
    }
}

export function createPreviewFullscreenController(
    opts: PreviewFullscreenOptions
): PreviewFullscreenController {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const overlayEl = byId<HTMLDivElement>('term-file-fullscreen');
    const sheetEl = byId<HTMLDivElement>('term-fs-sheet');
    const filenameEl = byId<HTMLSpanElement>('term-fs-filename');
    const metaEl = byId<HTMLSpanElement>('term-fs-meta');
    const modeActionsHostEl = byId<HTMLDivElement>('term-fs-mode-actions');
    const openExternalBtn = byId<HTMLButtonElement>('term-fs-open-external');
    const downloadBtn = byId<HTMLButtonElement>('term-fs-download');
    const copyBtn = byId<HTMLButtonElement>('term-fs-copy');
    const closeBtn = byId<HTMLButtonElement>('term-fs-close');
    const findHostEl = byId<HTMLDivElement>('term-fs-find-host');
    const statusHostEl = byId<HTMLDivElement>('term-fs-status-host');
    const bodyHostEl = byId<HTMLDivElement>('term-fs-body-host');

    let isOpenState = false;
    let reparentedSlots: ReparentSlot[] = [];

    function syncHeader(header: PreviewFullscreenHeaderState): void {
        if (filenameEl) {
            filenameEl.textContent = header.fileName;
            filenameEl.title = header.filePath || header.fileName;
        }
        if (metaEl) {
            metaEl.replaceChildren();
            for (const text of header.metaItems) {
                if (!text) continue;
                const item = document.createElement('span');
                item.className = 'term-fs-meta-item';
                item.textContent = text;
                metaEl.append(item);
            }
            metaEl.hidden = header.metaItems.length === 0;
        }
        if (openExternalBtn) {
            openExternalBtn.hidden = !header.showExternalOpen;
            openExternalBtn.disabled = header.externalOpenDisabled;
            openExternalBtn.textContent = header.externalOpenBusy ? '打开中…' : '外部打开';
            openExternalBtn.title = header.externalOpenTitle;
            openExternalBtn.setAttribute('aria-busy', String(header.externalOpenBusy));
        }
        if (downloadBtn) {
            downloadBtn.disabled = !header.canDownload;
            downloadBtn.textContent = header.downloading ? '下载中…' : '下载';
            downloadBtn.title = header.downloadTitle;
            downloadBtn.setAttribute('aria-busy', String(header.downloading));
        }
        if (copyBtn) {
            copyBtn.disabled = !header.filePath;
            copyBtn.textContent = header.copyLabel;
        }
    }

    function moveIntoHost(el: HTMLElement | null, host: HTMLElement | null): void {
        if (!el || !host || !el.parentNode) return;
        const anchor = document.createComment('term-fs-anchor');
        el.parentNode.insertBefore(anchor, el);
        host.append(el);
        reparentedSlots.push({ el, anchor });
    }

    function restoreReparentedNodes(): void {
        for (let i = reparentedSlots.length - 1; i >= 0; i--) {
            const { el, anchor } = reparentedSlots[i];
            if (anchor.parentNode) {
                anchor.parentNode.insertBefore(el, anchor);
                anchor.remove();
            }
        }
        reparentedSlots = [];
    }

    function open(header: PreviewFullscreenHeaderState): boolean {
        if (!overlayEl || !bodyHostEl) return false;
        if (isOpenState) {
            syncHeader(header);
            return true;
        }
        const contentEl = opts.getContentEl();
        const savedScroll = captureScrollPositions(contentEl);

        syncHeader(header);
        moveIntoHost(opts.getModeActionsEl(), modeActionsHostEl);
        moveIntoHost(opts.getFindBarEl(), findHostEl);
        moveIntoHost(opts.getDownloadStatusEl(), statusHostEl);
        moveIntoHost(contentEl, bodyHostEl);

        isOpenState = true;
        overlayEl.hidden = false;

        restoreScrollPositions(savedScroll);
        requestAnimationFrame(() => {
            if (isOpenState) {
                restoreScrollPositions(savedScroll);
            }
        });

        const active = document.activeElement;
        if (!(active instanceof HTMLElement && overlayEl.contains(active))) {
            closeBtn?.focus({ preventScroll: true });
        }
        return true;
    }

    function close(restoreFocus = false): boolean {
        if (!isOpenState) return false;
        const contentEl = opts.getContentEl();
        const savedScroll = captureScrollPositions(contentEl);

        isOpenState = false;
        restoreReparentedNodes();
        if (overlayEl) {
            overlayEl.hidden = true;
        }

        restoreScrollPositions(savedScroll);
        requestAnimationFrame(() => {
            restoreScrollPositions(savedScroll);
        });

        if (restoreFocus) {
            opts.onCloseFocus?.();
        }
        return true;
    }

    openExternalBtn?.addEventListener('click', () => opts.onOpenExternal());
    downloadBtn?.addEventListener('click', () => opts.onDownload());
    copyBtn?.addEventListener('click', () => opts.onCopyPath());
    closeBtn?.addEventListener('click', () => close(true));

    overlayEl?.addEventListener('click', (ev: MouseEvent) => {
        if (!isOpenState) return;
        if (ev.target === overlayEl || (sheetEl && !sheetEl.contains(ev.target as Node))) {
            close(true);
        }
    });

    return {
        isOpen: () => isOpenState,
        open,
        close,
        syncHeader,
    };
}
