import {
    basenameOf,
    formatFileSize,
    type TerminalClipboardImageResponse,
    type TerminalPreviewHost,
} from './paths';
import type { ImageLightboxController } from './lightbox';

const PASTE_PEEK_AUTO_DISMISS_MS = 7000;
const PASTE_PEEK_LEAVE_GRACE_MS = 2500;

export interface PastePeekDeps {
    host: TerminalPreviewHost;
    lightbox: ImageLightboxController;
    lightboxDomEl: HTMLDivElement | null;
    updateArtifactDimensions: (sessionId: string | null, filePath: string, width: number, height: number) => void;
    showLocalImagePreview: (
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        opts?: { sessionId?: string | null; pinBottom?: boolean }
    ) => void;
    refocusTerminalIfAppropriate: () => void;
}

export interface PastePeekController {
    showPastePeek: (saved: TerminalClipboardImageResponse, blob: Blob, sessionId: string | null) => void;
    dismissPastePeek: (opts?: { keepObjectUrl?: boolean }) => void;
    getPeekSessionId: () => string | null;
    getStandaloneLightboxPath: () => string;
    getStandaloneLightboxSessionId: () => string | null;
    revokeStandaloneLightboxUrl: () => void;
}

export function createPastePeekController(deps: PastePeekDeps): PastePeekController {
    const {
        host,
        lightbox,
        lightboxDomEl,
        updateArtifactDimensions,
        showLocalImagePreview,
        refocusTerminalIfAppropriate,
    } = deps;

    let peekEl: HTMLDivElement | null = null;
    let peekObjectUrl: string | null = null;
    let peekSessionId: string | null = null;
    let peekTimer = 0;
    let peekHovered = false;
    let peekFocused = false;

    let standaloneLightboxUrl: string | null = null;
    let standaloneLightboxPath = '';
    let standaloneLightboxSessionId: string | null = null;

    function revokeStandaloneLightboxUrl(): void {
        if (standaloneLightboxUrl) {
            try {
                URL.revokeObjectURL(standaloneLightboxUrl);
            } catch {
                // Ignore revoke errors
            }
            standaloneLightboxUrl = null;
        }
        standaloneLightboxPath = '';
        standaloneLightboxSessionId = null;
    }

    if (lightboxDomEl && typeof MutationObserver === 'function') {
        const lightboxObserver = new MutationObserver(() => {
            if (lightboxDomEl.hidden && standaloneLightboxUrl) {
                revokeStandaloneLightboxUrl();
            }
        });
        lightboxObserver.observe(lightboxDomEl, {
            attributes: true,
            attributeFilter: ['hidden'],
        });
    }

    function clearPeekTimer(): void {
        if (peekTimer) {
            window.clearTimeout(peekTimer);
            peekTimer = 0;
        }
    }

    function dismissPastePeek(opts?: { keepObjectUrl?: boolean }): void {
        clearPeekTimer();
        peekHovered = false;
        peekFocused = false;
        peekSessionId = null;
        if (peekEl) {
            peekEl.remove();
            peekEl = null;
        }
        if (!opts?.keepObjectUrl && peekObjectUrl) {
            try {
                URL.revokeObjectURL(peekObjectUrl);
            } catch {
                // Ignore revoke errors
            }
        }
        peekObjectUrl = null;
    }

    function schedulePeekDismiss(delayMs: number): void {
        clearPeekTimer();
        if (!peekEl) return;
        peekTimer = window.setTimeout(() => {
            peekTimer = 0;
            dismissPastePeek();
        }, delayMs);
    }

    function setPeekMetaItems(metaContainer: HTMLElement, items: string[]): void {
        metaContainer.replaceChildren();
        for (const text of items) {
            if (!text) continue;
            const span = document.createElement('span');
            span.textContent = text;
            metaContainer.append(span);
        }
    }

    function showPastePeek(
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        sessionId: string | null
    ): void {
        if (!host.isPageVisible() || host.isRemoteMode() || !host.hasSessions()) return;
        dismissPastePeek();

        const displayName = saved.name || basenameOf(saved.path);
        const finalSize = Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size;
        const objUrl = URL.createObjectURL(blob);
        peekObjectUrl = objUrl;
        peekSessionId = sessionId;

        const card = document.createElement('div');
        card.id = 'term-paste-peek';
        card.className = 'term-paste-peek';
        card.setAttribute('role', 'region');
        card.setAttribute('aria-label', '已粘贴截图预览');

        const head = document.createElement('div');
        head.className = 'term-paste-peek-head';

        const info = document.createElement('div');
        info.className = 'term-paste-peek-info';

        const nameEl = document.createElement('span');
        nameEl.className = 'term-paste-peek-name';
        nameEl.textContent = displayName;
        nameEl.title = displayName;

        const peekMetaEl = document.createElement('div');
        peekMetaEl.className = 'term-paste-peek-meta';
        setPeekMetaItems(peekMetaEl, finalSize > 0 ? [formatFileSize(finalSize)] : ['剪贴板图片']);

        info.append(nameEl, peekMetaEl);

        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'quiet-button term-paste-peek-close';
        closeBtn.textContent = '×';
        closeBtn.title = '关闭预览卡片';
        closeBtn.setAttribute('aria-label', '关闭预览卡片');

        head.append(info, closeBtn);

        const thumbBtn = document.createElement('button');
        thumbBtn.type = 'button';
        thumbBtn.className = 'term-paste-peek-thumb-btn';
        thumbBtn.title = '点击全屏预览';
        thumbBtn.setAttribute('aria-label', `全屏预览 ${displayName}`);

        const thumbImg = document.createElement('img');
        thumbImg.className = 'term-paste-peek-thumb';
        thumbImg.alt = displayName;
        thumbImg.decoding = 'async';
        thumbImg.draggable = false;
        thumbImg.src = objUrl;
        thumbBtn.append(thumbImg);

        const actions = document.createElement('div');
        actions.className = 'term-paste-peek-actions';

        const fullscreenBtn = document.createElement('button');
        fullscreenBtn.type = 'button';
        fullscreenBtn.className = 'term-paste-peek-action term-paste-peek-action-primary';
        fullscreenBtn.textContent = '全屏';
        fullscreenBtn.title = '全屏预览图片';

        const drawerBtn = document.createElement('button');
        drawerBtn.type = 'button';
        drawerBtn.className = 'term-paste-peek-action';
        drawerBtn.textContent = '产物栏';
        drawerBtn.title = '在右侧产物栏中查看';

        actions.append(fullscreenBtn, drawerBtn);
        card.append(head, thumbBtn, actions);

        const openInLightboxDirectly = (): void => {
            const natW = thumbImg.naturalWidth;
            const natH = thumbImg.naturalHeight;
            const transferUrl = peekObjectUrl;
            revokeStandaloneLightboxUrl();
            dismissPastePeek({ keepObjectUrl: Boolean(transferUrl) });
            const lbUrl = transferUrl || URL.createObjectURL(blob);
            standaloneLightboxUrl = lbUrl;
            standaloneLightboxPath = saved.path;
            standaloneLightboxSessionId = sessionId;
            lightbox.open(lbUrl, displayName, natW, natH);
            if (!lightbox.isOpen()) {
                revokeStandaloneLightboxUrl();
            }
        };

        thumbImg.addEventListener('load', () => {
            const w = thumbImg.naturalWidth;
            const h = thumbImg.naturalHeight;
            const metaItems: string[] = [];
            if (w > 0 && h > 0) {
                metaItems.push(`${w} × ${h}`);
                updateArtifactDimensions(sessionId, saved.path, w, h);
            }
            if (finalSize > 0) metaItems.push(formatFileSize(finalSize));
            if (metaItems.length > 0) {
                setPeekMetaItems(peekMetaEl, metaItems);
            }
        });

        thumbBtn.addEventListener('click', openInLightboxDirectly);
        fullscreenBtn.addEventListener('click', openInLightboxDirectly);
        drawerBtn.addEventListener('click', () => {
            dismissPastePeek();
            showLocalImagePreview(saved, blob, { sessionId, pinBottom: true });
            refocusTerminalIfAppropriate();
        });
        closeBtn.addEventListener('click', () => {
            dismissPastePeek();
            refocusTerminalIfAppropriate();
        });

        card.addEventListener('pointerenter', () => {
            peekHovered = true;
            clearPeekTimer();
        });
        card.addEventListener('pointerleave', () => {
            peekHovered = false;
            if (!peekFocused) {
                schedulePeekDismiss(PASTE_PEEK_LEAVE_GRACE_MS);
            }
        });
        card.addEventListener('focusin', () => {
            peekFocused = true;
            clearPeekTimer();
        });
        card.addEventListener('focusout', (ev: FocusEvent) => {
            const next = ev.relatedTarget instanceof Node ? ev.relatedTarget : null;
            if (next && card.contains(next)) return;
            peekFocused = false;
            if (!peekHovered) {
                schedulePeekDismiss(PASTE_PEEK_LEAVE_GRACE_MS);
            }
        });
        card.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                dismissPastePeek();
                refocusTerminalIfAppropriate();
            }
        });

        peekEl = card;
        host.workspaceBodyEl.append(card);
        schedulePeekDismiss(PASTE_PEEK_AUTO_DISMISS_MS);
    }

    window.addEventListener('pagehide', () => {
        dismissPastePeek();
        revokeStandaloneLightboxUrl();
    });

    return {
        showPastePeek,
        dismissPastePeek,
        getPeekSessionId: () => peekSessionId,
        getStandaloneLightboxPath: () => standaloneLightboxPath,
        getStandaloneLightboxSessionId: () => standaloneLightboxSessionId,
        revokeStandaloneLightboxUrl,
    };
}
