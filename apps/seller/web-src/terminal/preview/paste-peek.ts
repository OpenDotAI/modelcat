import {
    basenameOf,
    formatFileSize,
    type TerminalClipboardImageResponse,
    type TerminalPreviewHost,
} from './paths';
import type { ImageLightboxController } from './lightbox';
import { isDarkThemeActive } from '../utils';

const PASTE_PEEK_AUTO_DISMISS_MS = 7000;
const PASTE_PEEK_LEAVE_GRACE_MS = 2500;
const NATIVE_PEEK_DIM_PROBE_TIMEOUT_MS = 160;

interface NativePeekState {
    peekId: number;
    saved: TerminalClipboardImageResponse;
    blob: Blob;
    displayName: string;
    sessionId: string | null;
    width: number;
    height: number;
}

function blobToBase64(blob: Blob): Promise<string> {
    if (typeof FileReader !== 'undefined') {
        return new Promise<string>(resolve => {
            try {
                const reader = new FileReader();
                reader.onload = () => {
                    const result = typeof reader.result === 'string' ? reader.result : '';
                    const commaIdx = result.indexOf(',');
                    resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
                };
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
            } catch {
                resolve('');
            }
        });
    }
    if (typeof blob.arrayBuffer === 'function') {
        return blob.arrayBuffer().then(buf => {
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunkSize = 0x8000;
            for (let i = 0; i < bytes.length; i += chunkSize) {
                binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
            }
            return btoa(binary);
        }).catch(() => '');
    }
    return Promise.resolve('');
}

function probeImageDimensions(blob: Blob): Promise<{ width: number; height: number }> {
    if (typeof Image === 'undefined' || typeof URL?.createObjectURL !== 'function') {
        return Promise.resolve({ width: 0, height: 0 });
    }
    return new Promise(resolve => {
        let settled = false;
        let objUrl = '';
        try {
            objUrl = URL.createObjectURL(blob);
        } catch {
            resolve({ width: 0, height: 0 });
            return;
        }
        const img = new Image();
        const finish = (width: number, height: number): void => {
            if (settled) return;
            settled = true;
            window.clearTimeout(timer);
            try {
                URL.revokeObjectURL(objUrl);
            } catch {
                // Ignore revoke errors
            }
            resolve({ width, height });
        };
        const timer = window.setTimeout(() => finish(0, 0), NATIVE_PEEK_DIM_PROBE_TIMEOUT_MS);
        img.onload = () => finish(img.naturalWidth || 0, img.naturalHeight || 0);
        img.onerror = () => finish(0, 0);
        img.src = objUrl;
    });
}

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
    handleNativePastePeekAction: (action: string, sessionId?: string | null, peekId?: number) => void;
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
    let nativePeekActive = false;
    let nativePeekSeq = 0;
    let nativePeekState: NativePeekState | null = null;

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
        const prevSessionId = nativePeekState?.sessionId ?? peekSessionId;
        peekSessionId = null;
        nativePeekSeq += 1;
        if (nativePeekActive) {
            nativePeekActive = false;
            nativePeekState = null;
            host.dismissNativePastePeek?.(prevSessionId);
        }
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

    function handleNativePastePeekAction(
        action: string,
        actionSessionId?: string | null,
        actionPeekId?: number
    ): void {
        const current = nativePeekState;
        if (!current) return;
        if (typeof actionPeekId === 'number' && actionPeekId > 0 && actionPeekId !== current.peekId) {
            return;
        }
        if (actionSessionId && current.sessionId && actionSessionId !== current.sessionId) {
            return;
        }
        const normalized = action.trim().toLowerCase();
        if (normalized !== 'fullscreen' && normalized !== 'drawer' && normalized !== 'dismiss') {
            return;
        }
        nativePeekSeq += 1;
        nativePeekActive = false;
        nativePeekState = null;
        peekSessionId = null;

        if (normalized === 'fullscreen') {
            revokeStandaloneLightboxUrl();
            const lbUrl = URL.createObjectURL(current.blob);
            standaloneLightboxUrl = lbUrl;
            standaloneLightboxPath = current.saved.path;
            standaloneLightboxSessionId = current.sessionId;
            lightbox.open(lbUrl, current.displayName, current.width, current.height);
            if (!lightbox.isOpen()) {
                revokeStandaloneLightboxUrl();
            }
            return;
        }
        if (normalized === 'drawer') {
            showLocalImagePreview(current.saved, current.blob, {
                sessionId: current.sessionId,
                pinBottom: true,
            });
            refocusTerminalIfAppropriate();
            return;
        }
        refocusTerminalIfAppropriate();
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

        if (host.isNativeRendererActive?.() && host.showNativePastePeek) {
            const seq = ++nativePeekSeq;
            const nextState: NativePeekState = {
                peekId: seq,
                saved,
                blob,
                displayName,
                sessionId,
                width: 0,
                height: 0,
            };
            nativePeekActive = true;
            nativePeekState = nextState;
            peekSessionId = sessionId;

            void Promise.all([blobToBase64(blob), probeImageDimensions(blob)]).then(([imageBase64, dims]) => {
                if (
                    seq !== nativePeekSeq
                    || !nativePeekActive
                    || nativePeekState !== nextState
                    || !host.isPageVisible()
                    || host.isRemoteMode()
                    || !host.hasSessions()
                    || !host.isNativeRendererActive?.()
                ) {
                    return;
                }
                if (!imageBase64) {
                    nativePeekActive = false;
                    nativePeekState = null;
                    peekSessionId = null;
                    return;
                }
                if (dims.width > 0 && dims.height > 0) {
                    nextState.width = dims.width;
                    nextState.height = dims.height;
                    updateArtifactDimensions(sessionId, saved.path, dims.width, dims.height);
                }
                const metaParts: string[] = [];
                if (dims.width > 0 && dims.height > 0) {
                    metaParts.push(`${dims.width} × ${dims.height}`);
                }
                if (finalSize > 0) {
                    metaParts.push(formatFileSize(finalSize));
                }
                const meta = metaParts.length > 0 ? metaParts.join('  ') : '剪贴板图片';
                const sent = host.showNativePastePeek?.({
                    peekId: seq,
                    sessionId,
                    imageBase64,
                    title: displayName,
                    meta,
                    isDark: isDarkThemeActive(),
                });
                if (!sent) {
                    nativePeekActive = false;
                    nativePeekState = null;
                    peekSessionId = null;
                }
            });
            return;
        }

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
        handleNativePastePeekAction,
        getPeekSessionId: () => peekSessionId,
        getStandaloneLightboxPath: () => standaloneLightboxPath,
        getStandaloneLightboxSessionId: () => standaloneLightboxSessionId,
        revokeStandaloneLightboxUrl,
    };
}
