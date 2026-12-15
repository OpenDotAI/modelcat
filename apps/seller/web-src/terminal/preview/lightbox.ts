const LIGHTBOX_MIN_SCALE = 0.1;
const LIGHTBOX_MAX_SCALE = 4.0;
const LIGHTBOX_ZOOM_STOPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const;

export interface ImageLightboxHost {
    getCurrentFilePath: () => string;
    isPageVisible: () => boolean;
    focusActiveTerminal: () => void;
}

export interface ImageLightboxController {
    isOpen: () => boolean;
    open: (srcUrl: string, fileName: string, natW: number, natH: number) => void;
    close: (restoreFocus?: boolean) => boolean;
    zoom: (mode: 'in' | 'out' | 'reset') => boolean;
    onWindowResize: () => void;
}

export function attachGrabToPan(
    scrollerEl: HTMLElement | null,
    isEnabled: () => boolean,
    onPanEnd: (ts: number) => void
): void {
    if (!scrollerEl) return;
    let pointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;
    let moved = false;

    const finishPan = (ev?: PointerEvent): void => {
        if (pointerId === null) return;
        if (ev && ev.pointerId !== pointerId) return;
        const activeId = pointerId;
        pointerId = null;
        delete scrollerEl.dataset.panning;
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishPan);
        window.removeEventListener('pointercancel', finishPan);
        try {
            if (scrollerEl.hasPointerCapture?.(activeId)) {
                scrollerEl.releasePointerCapture(activeId);
            }
        } catch {
            // Ignore capture release error
        }
        if (moved) {
            onPanEnd(performance.now());
        }
        moved = false;
    };

    const onPointerMove = (moveEv: PointerEvent): void => {
        if (pointerId === null || moveEv.pointerId !== pointerId) return;
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;
        if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
            moved = true;
            scrollerEl.dataset.panning = 'true';
            try {
                scrollerEl.setPointerCapture(pointerId);
            } catch {
                // Synthetic pointer events may not support capture
            }
        }
        if (moved) {
            scrollerEl.scrollLeft = startScrollLeft - dx;
            scrollerEl.scrollTop = startScrollTop - dy;
        }
    };

    scrollerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
        if (ev.button !== 0 || !isEnabled()) return;
        const target = ev.target instanceof Element ? ev.target : null;
        if (target?.closest('button, a, input, select, textarea')) return;
        pointerId = ev.pointerId;
        startX = ev.clientX;
        startY = ev.clientY;
        startScrollLeft = scrollerEl.scrollLeft;
        startScrollTop = scrollerEl.scrollTop;
        moved = false;
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', finishPan);
        window.addEventListener('pointercancel', finishPan);
    });
}

export function createImageLightboxController(host: ImageLightboxHost): ImageLightboxController {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const lightboxEl = byId<HTMLDivElement>('term-image-lightbox');
    const lightboxFilenameEl = byId<HTMLSpanElement>('term-lightbox-filename');
    const lightboxDimsEl = byId<HTMLSpanElement>('term-lightbox-dims');
    const lightboxZoomOutBtn = byId<HTMLButtonElement>('term-lightbox-zoom-out');
    const lightboxZoomPctBtn = byId<HTMLButtonElement>('term-lightbox-zoom-pct');
    const lightboxZoomInBtn = byId<HTMLButtonElement>('term-lightbox-zoom-in');
    const lightboxFitBtn = byId<HTMLButtonElement>('term-lightbox-fit');
    const lightboxCloseBtn = byId<HTMLButtonElement>('term-lightbox-close');
    const lightboxViewportEl = byId<HTMLDivElement>('term-lightbox-viewport');
    const lightboxImgEl = byId<HTMLImageElement>('term-lightbox-img');

    let lightboxOpen = false;
    let lightboxZoomMode: 'fit' | 'scale' = 'fit';
    let lightboxScale = 1;
    let lightboxNaturalWidth = 0;
    let lightboxNaturalHeight = 0;
    let lightboxLastPanEndAt = 0;

    if (lightboxFitBtn) {
        lightboxFitBtn.textContent = '适应屏幕';
        lightboxFitBtn.title = '适应屏幕 (⌘0)';
        lightboxFitBtn.setAttribute('aria-label', '适应屏幕');
    }
    if (lightboxZoomPctBtn) {
        lightboxZoomPctBtn.title = '点击适应屏幕 (⌘0)';
        lightboxZoomPctBtn.setAttribute('aria-label', '当前缩放比例，点击适应屏幕');
    }

    function computeLightboxFitScale(): number {
        if (!lightboxViewportEl || lightboxNaturalWidth <= 0 || lightboxNaturalHeight <= 0) {
            return 1;
        }
        const availW = Math.max(1, lightboxViewportEl.clientWidth - 48);
        const availH = Math.max(1, lightboxViewportEl.clientHeight - 48);
        const ratio = Math.min(availW / lightboxNaturalWidth, availH / lightboxNaturalHeight, 1);
        return Math.max(LIGHTBOX_MIN_SCALE, Math.min(1, ratio));
    }

    function computeLightboxMinScale(): number {
        return Math.max(LIGHTBOX_MIN_SCALE, Math.min(0.25, computeLightboxFitScale()));
    }

    function isLightboxPannable(): boolean {
        if (!lightboxOpen || lightboxZoomMode !== 'scale' || !lightboxViewportEl) {
            return false;
        }
        const fitScale = computeLightboxFitScale();
        if (lightboxScale <= fitScale + 0.005) {
            return false;
        }
        return (
            lightboxViewportEl.scrollWidth > lightboxViewportEl.clientWidth + 2
            || lightboxViewportEl.scrollHeight > lightboxViewportEl.clientHeight + 2
        );
    }

    function applyLightboxZoom(resetScroll = false): void {
        if (!lightboxViewportEl || !lightboxImgEl) return;
        lightboxViewportEl.dataset.zoomMode = lightboxZoomMode;
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();

        if (lightboxZoomMode === 'fit') {
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
            if (lightboxFitBtn) lightboxFitBtn.setAttribute('aria-pressed', 'true');
            const fitPct = Math.round(fitScale * 100);
            if (lightboxZoomPctBtn) {
                lightboxZoomPctBtn.textContent = `${fitPct}%`;
                lightboxZoomPctBtn.title = '适应屏幕 (⌘0)';
            }
            if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = fitScale <= minScale + 0.001;
            if (lightboxZoomInBtn) lightboxZoomInBtn.disabled = false;
            if (resetScroll) {
                lightboxViewportEl.scrollLeft = 0;
                lightboxViewportEl.scrollTop = 0;
            }
            return;
        }

        const clamped = Math.max(minScale, Math.min(LIGHTBOX_MAX_SCALE, lightboxScale));
        lightboxScale = clamped;
        const availW = Math.max(1, lightboxViewportEl.clientWidth - 48);
        const availH = Math.max(1, lightboxViewportEl.clientHeight - 48);
        let overflowsViewport = false;
        if (lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0) {
            const scaledW = Math.round(lightboxNaturalWidth * clamped);
            const scaledH = Math.round(lightboxNaturalHeight * clamped);
            lightboxImgEl.style.width = `${scaledW}px`;
            lightboxImgEl.style.height = `${scaledH}px`;
            overflowsViewport = scaledW > availW + 2 || scaledH > availH + 2;
        } else {
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
        }
        const canPan = clamped > fitScale + 0.005 && overflowsViewport;
        if (canPan) {
            lightboxViewportEl.dataset.pannable = 'true';
        } else {
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
        }
        if (lightboxFitBtn) lightboxFitBtn.setAttribute('aria-pressed', 'false');
        if (lightboxZoomPctBtn) {
            lightboxZoomPctBtn.textContent = `${Math.round(clamped * 100)}%`;
            lightboxZoomPctBtn.title = '点击适应屏幕 (⌘0)';
        }
        if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = clamped <= minScale + 0.001;
        if (lightboxZoomInBtn) lightboxZoomInBtn.disabled = clamped >= LIGHTBOX_MAX_SCALE - 0.001;
        if (resetScroll) {
            lightboxViewportEl.scrollLeft = 0;
            lightboxViewportEl.scrollTop = 0;
        }
    }

    function stepLightboxZoom(direction: 1 | -1): void {
        if (!lightboxOpen) return;
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();
        const current = lightboxZoomMode === 'fit' ? fitScale : lightboxScale;
        let nextScale: number;
        if (direction > 0) {
            const found = LIGHTBOX_ZOOM_STOPS.find(stop => stop > current + 0.02);
            nextScale = found ?? LIGHTBOX_MAX_SCALE;
        } else {
            const reversed = [...LIGHTBOX_ZOOM_STOPS].reverse();
            const found = reversed.find(stop => stop < current - 0.02);
            nextScale = Math.max(minScale, found ?? minScale);
        }
        lightboxZoomMode = 'scale';
        lightboxScale = nextScale;
        applyLightboxZoom(false);
    }

    function zoom(mode: 'in' | 'out' | 'reset'): boolean {
        if (!lightboxOpen) return false;
        if (mode === 'in') {
            stepLightboxZoom(1);
            return true;
        }
        if (mode === 'out') {
            stepLightboxZoom(-1);
            return true;
        }
        lightboxZoomMode = 'fit';
        lightboxScale = 1;
        applyLightboxZoom(true);
        return true;
    }

    function open(srcUrl: string, fileName: string, natW: number, natH: number): void {
        if (!lightboxEl || !lightboxImgEl || !lightboxViewportEl) return;
        lightboxNaturalWidth = natW > 0 ? natW : 0;
        lightboxNaturalHeight = natH > 0 ? natH : 0;
        lightboxImgEl.src = srcUrl;
        lightboxImgEl.alt = fileName;
        if (lightboxFilenameEl) {
            lightboxFilenameEl.textContent = fileName;
            lightboxFilenameEl.title = host.getCurrentFilePath() || fileName;
        }
        if (lightboxDimsEl) {
            lightboxDimsEl.textContent =
                lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0
                    ? `${lightboxNaturalWidth} × ${lightboxNaturalHeight}`
                    : '';
            lightboxDimsEl.hidden = !(lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0);
        }
        lightboxZoomMode = 'fit';
        lightboxScale = 1;
        lightboxOpen = true;
        lightboxEl.hidden = false;
        applyLightboxZoom(true);
        lightboxCloseBtn?.focus({ preventScroll: true });
    }

    function close(restoreFocus = false): boolean {
        if (!lightboxOpen) return false;
        lightboxOpen = false;
        if (lightboxEl) lightboxEl.hidden = true;
        if (lightboxViewportEl) {
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
        }
        if (lightboxImgEl) {
            lightboxImgEl.removeAttribute('src');
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
        }
        if (restoreFocus && host.isPageVisible()) {
            host.focusActiveTerminal();
        }
        return true;
    }

    attachGrabToPan(
        lightboxViewportEl,
        () => isLightboxPannable(),
        ts => {
            lightboxLastPanEndAt = ts;
        }
    );

    lightboxImgEl?.addEventListener('load', () => {
        if (!lightboxOpen || !lightboxImgEl) return;
        const w = lightboxImgEl.naturalWidth;
        const h = lightboxImgEl.naturalHeight;
        if (w > 0 && h > 0) {
            lightboxNaturalWidth = w;
            lightboxNaturalHeight = h;
            if (lightboxDimsEl) {
                lightboxDimsEl.textContent = `${w} × ${h}`;
                lightboxDimsEl.hidden = false;
            }
            applyLightboxZoom(false);
        }
    });

    lightboxZoomOutBtn?.addEventListener('click', () => stepLightboxZoom(-1));
    lightboxZoomInBtn?.addEventListener('click', () => stepLightboxZoom(1));
    lightboxZoomPctBtn?.addEventListener('click', () => {
        zoom('reset');
    });
    lightboxFitBtn?.addEventListener('click', () => {
        zoom('reset');
    });
    lightboxCloseBtn?.addEventListener('click', () => {
        close(true);
    });
    lightboxViewportEl?.addEventListener('click', (ev: MouseEvent) => {
        if (!lightboxOpen) return;
        if (performance.now() - lightboxLastPanEndAt < 200) return;
        if (ev.target === lightboxImgEl) return;
        close(true);
    });
    lightboxEl?.addEventListener('wheel', (ev: WheelEvent) => {
        if (!lightboxOpen) return;
        const isModifierZoom = ev.ctrlKey || ev.metaKey;
        const isUnpannedWheelZoom = !isLightboxPannable()
            && Math.abs(ev.deltaY) >= 4
            && Math.abs(ev.deltaY) >= Math.abs(ev.deltaX);
        if (!isModifierZoom && !isUnpannedWheelZoom) return;
        ev.preventDefault();
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();
        const current = lightboxZoomMode === 'fit' ? fitScale : lightboxScale;
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        lightboxZoomMode = 'scale';
        lightboxScale = Math.max(minScale, Math.min(LIGHTBOX_MAX_SCALE, current * factor));
        applyLightboxZoom(false);
    }, { passive: false });

    return {
        isOpen: () => lightboxOpen,
        open,
        close,
        zoom,
        onWindowResize: () => {
            if (lightboxOpen) {
                applyLightboxZoom(false);
            }
        },
    };
}
