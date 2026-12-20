import {
    MAX_PREVIEW_WIDTH_PX,
    MIN_PREVIEW_WIDTH_PX,
    MIN_STAGE_WIDTH_PX,
    STORAGE_PREVIEW_WIDTH_KEY,
    type TerminalPreviewHost,
} from './paths';

export interface PreviewResizerDeps {
    host: TerminalPreviewHost;
    resizerEl: HTMLDivElement | null;
    drawerEl: HTMLElement | null;
    isDrawerOpen: () => boolean;
    cancelPendingGeometrySync: () => void;
}

export interface PreviewResizerController {
    applyDrawerWidth: () => void;
    cancelActiveResize: () => void;
}

export function createPreviewResizerController(deps: PreviewResizerDeps): PreviewResizerController {
    const { host, resizerEl, drawerEl, isDrawerOpen, cancelPendingGeometrySync } = deps;

    let persistedWidthPx: number | null = null;
    let cancelResizeImpl: (() => void) | null = null;

    function loadPersistedWidth(): void {
        try {
            const raw = localStorage.getItem(STORAGE_PREVIEW_WIDTH_KEY);
            if (!raw) return;
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= MIN_PREVIEW_WIDTH_PX && parsed <= MAX_PREVIEW_WIDTH_PX) {
                persistedWidthPx = Math.round(parsed);
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function savePersistedWidth(widthPx: number | null): void {
        persistedWidthPx = widthPx;
        try {
            if (widthPx === null) {
                localStorage.removeItem(STORAGE_PREVIEW_WIDTH_KEY);
            } else {
                localStorage.setItem(STORAGE_PREVIEW_WIDTH_KEY, String(Math.round(widthPx)));
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function clampPreviewWidth(rawWidth: number): number {
        const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1000;
        const maxAllowed = Math.max(
            MIN_PREVIEW_WIDTH_PX,
            Math.min(
                MAX_PREVIEW_WIDTH_PX,
                Math.floor(bodyWidth * 0.72),
                Math.floor(bodyWidth - MIN_STAGE_WIDTH_PX)
            )
        );
        return Math.max(MIN_PREVIEW_WIDTH_PX, Math.min(maxAllowed, Math.round(rawWidth)));
    }

    function computeDrawerWidthPx(): number {
        if (persistedWidthPx !== null) {
            return clampPreviewWidth(persistedWidthPx);
        }
        const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1000;
        return clampPreviewWidth(Math.round(bodyWidth * 0.34));
    }

    function applyDrawerWidth(): void {
        if (!drawerEl) return;
        const widthPx = computeDrawerWidthPx();
        drawerEl.style.setProperty('--term-preview-width', `${widthPx}px`);
    }

    loadPersistedWidth();
    applyDrawerWidth();

    // --- Drawer Resizer Drag + Keyboard ---
    if (resizerEl && drawerEl) {
        let activeDragPointerId: number | null = null;
        let dragStartX = 0;
        let dragStartWidth = 0;
        let dragCurrentWidth: number | null = null;

        const onWindowPointerMove = (ev: PointerEvent): void => {
            if (activeDragPointerId === null || ev.pointerId !== activeDragPointerId) return;
            ev.preventDefault();
            const deltaX = dragStartX - ev.clientX;
            const nextWidth = clampPreviewWidth(dragStartWidth + deltaX);
            dragCurrentWidth = nextWidth;
            drawerEl.style.setProperty('--term-preview-width', `${nextWidth}px`);
        };

        const finishDrag = (ev?: PointerEvent): void => {
            if (activeDragPointerId === null) return;
            if (ev && ev.pointerId !== activeDragPointerId) return;
            const releasedPointerId = activeDragPointerId;
            activeDragPointerId = null;
            if (dragCurrentWidth !== null) {
                savePersistedWidth(dragCurrentWidth);
                dragCurrentWidth = null;
            }
            resizerEl.dataset.dragging = 'false';
            host.workspaceBodyEl.dataset.previewResizing = 'false';
            window.removeEventListener('pointermove', onWindowPointerMove);
            window.removeEventListener('pointerup', finishDrag);
            window.removeEventListener('pointercancel', finishDrag);
            window.removeEventListener('blur', onWindowBlur);
            try {
                if (resizerEl.hasPointerCapture?.(releasedPointerId)) {
                    resizerEl.releasePointerCapture(releasedPointerId);
                }
            } catch {
                // Ignore release error
            }
            host.onDrawerGeometryChange(true);
        };

        const onWindowBlur = (): void => {
            finishDrag();
        };

        cancelResizeImpl = () => {
            finishDrag();
        };

        resizerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
            if (ev.button !== 0 || !isDrawerOpen()) return;
            ev.preventDefault();
            cancelPendingGeometrySync();
            if (activeDragPointerId !== null) {
                finishDrag();
            }
            activeDragPointerId = ev.pointerId;
            dragStartX = ev.clientX;
            dragStartWidth = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            dragCurrentWidth = dragStartWidth;
            resizerEl.dataset.dragging = 'true';
            host.workspaceBodyEl.dataset.previewResizing = 'true';
            host.onDrawerGeometryStart(false);
            window.addEventListener('pointermove', onWindowPointerMove);
            window.addEventListener('pointerup', finishDrag);
            window.addEventListener('pointercancel', finishDrag);
            window.addEventListener('blur', onWindowBlur);
            try {
                resizerEl.setPointerCapture(ev.pointerId);
            } catch {
                // Ignore capture error; window fallback listeners handle drag lifecycle
            }
        });

        resizerEl.addEventListener('lostpointercapture', finishDrag);

        resizerEl.addEventListener('dblclick', () => {
            if (!isDrawerOpen()) return;
            host.onDrawerGeometryStart(false);
            savePersistedWidth(null);
            applyDrawerWidth();
            host.onDrawerGeometryChange(true);
        });

        resizerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (!isDrawerOpen()) return;
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
            ev.preventDefault();
            host.onDrawerGeometryStart(false);
            const current = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            const delta = ev.key === 'ArrowLeft' ? 24 : -24;
            const nextWidth = clampPreviewWidth(current + delta);
            savePersistedWidth(nextWidth);
            drawerEl.style.setProperty('--term-preview-width', `${nextWidth}px`);
            host.onDrawerGeometryChange(true);
        });
    }

    return {
        applyDrawerWidth,
        cancelActiveResize: () => cancelResizeImpl?.(),
    };
}
