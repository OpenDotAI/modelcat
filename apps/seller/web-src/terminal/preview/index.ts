import {
    ARTIFACT_STAT_DEBOUNCE_MS,
    ARTIFACT_STAT_MAX_BATCH,
    basenameOf,
    detectTerminalFilePaths,
    errorMessageOf,
    extractClipboardImageFile,
    formatArtifactLocation,
    formatFileSize,
    iconNameForKind,
    isAbortError,
    isClipboardImagePath,
    isImageFileCandidate,
    isNoisyOutputArtifactPath,
    kindForPath,
    MAX_ARTIFACTS_PER_SESSION,
    MAX_PREVIEW_WIDTH_PX,
    MIN_PREVIEW_WIDTH_PX,
    MIN_STAGE_WIDTH_PX,
    normalizePosixPath,
    resolveArtifactPath,
    shellEscapePath,
    shortenHomeForDisplay,
    STORAGE_PREVIEW_WIDTH_KEY,
    type OpenFilePreviewOptions,
    type PreviewBrowserTab,
    type SessionArtifactItem,
    type SessionArtifactSource,
    type TerminalClipboardImageResponse,
    type TerminalFileEntry,
    type TerminalFilesListResponse,
    type TerminalFilesStatResponse,
    type TerminalPreviewController,
    type TerminalPreviewHost,
} from './paths';
import { createImageLightboxController } from './lightbox';
import { createPreviewDetailController } from './detail';

export {
    createTerminalFileLinkProvider,
    detectTerminalFilePaths,
    formatFileSize,
    shellEscapePath,
    stripAnsiForPathScan,
    type OpenFilePreviewOptions,
    type PreviewBrowserTab,
    type PreviewFileKind,
    type SessionArtifactItem,
    type SessionArtifactSource,
    type TerminalFileEntry,
    type TerminalPreviewController,
    type TerminalPreviewHost,
} from './paths';
export { renderSafeMarkdown } from './markdown';

export function createTerminalPreviewController(host: TerminalPreviewHost): TerminalPreviewController {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const resizerEl = byId<HTMLDivElement>('term-preview-resizer');
    const drawerEl = byId<HTMLElement>('term-preview-drawer');
    const browserViewEl = byId<HTMLDivElement>('term-preview-browser');
    const detailViewEl = byId<HTMLDivElement>('term-preview-detail');

    const artifactsTabBtn = byId<HTMLButtonElement>('term-preview-tab-artifacts');
    const artifactsCountEl = byId<HTMLSpanElement>('term-preview-artifacts-count');
    const workspaceTabBtn = byId<HTMLButtonElement>('term-preview-tab-workspace');
    const workspaceBarEl = byId<HTMLDivElement>('term-preview-workspace-bar');

    const upBtn = byId<HTMLButtonElement>('term-preview-up');
    const homeBtn = byId<HTMLButtonElement>('term-preview-home');
    const refreshBtn = byId<HTMLButtonElement>('term-preview-refresh');
    const dirEl = byId<HTMLElement>('term-preview-dir');
    const closeBrowserBtn = byId<HTMLButtonElement>('term-preview-close');
    const filterAllBtn = byId<HTMLButtonElement>('term-preview-filter-all');
    const filterImagesBtn = byId<HTMLButtonElement>('term-preview-filter-images');
    const searchInput = byId<HTMLInputElement>('term-preview-search');
    const listEl = byId<HTMLDivElement>('term-preview-list');

    const backBtn = byId<HTMLButtonElement>('term-preview-back');
    const filenameEl = byId<HTMLSpanElement>('term-preview-filename');
    const insertBtn = byId<HTMLButtonElement>('term-preview-insert');
    const copyBtn = byId<HTMLButtonElement>('term-preview-copy');
    const closeDetailBtn = byId<HTMLButtonElement>('term-preview-detail-close');
    const subbarEl = byId<HTMLDivElement>('term-preview-subbar');
    const metaEl = byId<HTMLSpanElement>('term-preview-meta');
    const modeActionsEl = byId<HTMLDivElement>('term-preview-mode-actions');
    const contentEl = byId<HTMLDivElement>('term-preview-content');

    let cancelActiveResize: (() => void) | null = null;

    let drawerOpen = false;
    let viewMode: 'browser' | 'detail' = 'browser';
    let browserTab: PreviewBrowserTab = 'artifacts';
    let filterMode: 'all' | 'images' = 'all';
    let followSessionCwd = true;
    let currentDir = '';
    let parentDir: string | null = null;
    let dirEntries: TerminalFileEntry[] = [];
    let browserLoading = false;
    let browserError = '';
    let browserSeq = 0;
    let browserAbort: AbortController | null = null;

    const sessionArtifacts = new Map<string, SessionArtifactItem[]>();

    const PASTE_PEEK_AUTO_DISMISS_MS = 7000;
    const PASTE_PEEK_LEAVE_GRACE_MS = 2500;

    let persistedWidthPx: number | null = null;
    let geometryRaf = 0;
    let geometryGen = 0;
    let pendingGeometryPinBottom = false;
    let pendingCloseReset = false;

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

    const lightbox = createImageLightboxController({
        getCurrentFilePath: () => standaloneLightboxPath || detail.getCurrentFilePath(),
        isPageVisible: () => host.isPageVisible(),
        focusActiveTerminal: () => host.focusActiveTerminal(),
    });

    const lightboxDomEl = byId<HTMLDivElement>('term-image-lightbox');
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
            detail.showLocalImagePreview(saved, blob, { sessionId, pinBottom: true });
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

    function syncToggleButton(): void {
        if (!host.toggleBtn) return;
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        host.toggleBtn.setAttribute('aria-pressed', String(visible));
        host.toggleBtn.dataset.active = String(visible);
        host.toggleBtn.disabled = host.isRemoteMode();
    }

    function cancelPendingGeometrySync(): void {
        if (geometryRaf) {
            cancelAnimationFrame(geometryRaf);
            geometryRaf = 0;
        }
        geometryGen += 1;
        pendingGeometryPinBottom = false;
        delete host.workspaceBodyEl.dataset.previewAnimating;
    }

    function syncDrawerVisibility(
        forceResize: boolean,
        opts?: { pinBottom?: boolean; immediateCleanup?: boolean }
    ): void {
        const wasVisible = host.workspaceBodyEl.dataset.previewOpen === 'true';
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        const visibilityChanged = visible !== wasVisible;
        const pinBottom = Boolean(opts?.pinBottom);
        const shouldReflowOnNextFrame = visibilityChanged && !opts?.immediateCleanup;

        if (shouldReflowOnNextFrame) {
            host.onDrawerGeometryStart(pinBottom);
            host.workspaceBodyEl.dataset.previewAnimating = 'true';
        }
        if (visible) {
            pendingCloseReset = false;
            dismissPastePeek();
            applyDrawerWidth();
        } else if (pendingCloseReset) {
            pendingCloseReset = false;
            detail.resetDetailState();
        } else if (opts?.immediateCleanup) {
            detail.revokeActiveImageUrl();
        }
        if (drawerEl) {
            drawerEl.dataset.open = String(visible);
            if (visible) {
                drawerEl.removeAttribute('aria-hidden');
                drawerEl.removeAttribute('inert');
            } else {
                drawerEl.setAttribute('aria-hidden', 'true');
                drawerEl.setAttribute('inert', '');
            }
        }
        if (resizerEl) {
            resizerEl.dataset.open = String(visible);
            resizerEl.tabIndex = visible ? 0 : -1;
            if (visible) {
                resizerEl.removeAttribute('aria-hidden');
            } else {
                resizerEl.setAttribute('aria-hidden', 'true');
            }
        }
        host.workspaceBodyEl.dataset.previewOpen = String(visible);
        syncToggleButton();
        if (shouldReflowOnNextFrame) {
            if (geometryRaf) {
                cancelAnimationFrame(geometryRaf);
                geometryRaf = 0;
            }
            const gen = ++geometryGen;
            pendingGeometryPinBottom = pendingGeometryPinBottom || pinBottom;
            geometryRaf = requestAnimationFrame(() => {
                if (gen !== geometryGen) return;
                geometryRaf = 0;
                const pin = pendingGeometryPinBottom;
                pendingGeometryPinBottom = false;
                delete host.workspaceBodyEl.dataset.previewAnimating;
                host.onDrawerGeometryChange(true, pin);
            });
        } else {
            if (opts?.immediateCleanup) {
                cancelPendingGeometrySync();
            }
            if (visibilityChanged && forceResize) {
                host.onDrawerGeometryChange(forceResize, pinBottom);
            } else if (pinBottom) {
                host.scrollFocusedToBottom();
            }
        }
    }

    function setViewMode(next: 'browser' | 'detail'): void {
        viewMode = next;
        if (browserViewEl) browserViewEl.hidden = next !== 'browser';
        if (detailViewEl) detailViewEl.hidden = next !== 'detail';
        if (next === 'browser') {
            detail.revokeActiveImageUrl();
            detail.setContentMode(null);
        }
    }

    function getFocusedArtifacts(): SessionArtifactItem[] {
        const sid = host.getFocusedSessionId();
        if (!sid) return [];
        return sessionArtifacts.get(sid) ?? [];
    }

    function syncArtifactsCountBadge(): void {
        if (!artifactsCountEl) return;
        const count = getFocusedArtifacts().length;
        if (count > 0) {
            artifactsCountEl.textContent = count > 99 ? '99+' : String(count);
            artifactsCountEl.hidden = false;
        } else {
            artifactsCountEl.textContent = '';
            artifactsCountEl.hidden = true;
        }
    }

    function updateArtifactDimensions(sessionId: string | null, filePath: string, width: number, height: number): void {
        if (!sessionId || width <= 0 || height <= 0) return;
        const list = sessionArtifacts.get(sessionId);
        if (!list || list.length === 0) return;
        const normalized = normalizePosixPath(filePath);
        let changed = false;
        for (const item of list) {
            if (item.path === filePath || item.id === normalized) {
                if (item.width !== width || item.height !== height) {
                    item.width = width;
                    item.height = height;
                    changed = true;
                }
                break;
            }
        }
        if (changed && viewMode === 'browser' && browserTab === 'artifacts' && host.getFocusedSessionId() === sessionId) {
            renderArtifactsList();
        }
    }

    function upsertSessionArtifact(
        sessionId: string,
        entry: {
            path: string;
            baseCwd: string | null;
            name?: string;
            source: SessionArtifactSource;
            size?: number;
            width?: number;
            height?: number;
            previewBlob?: Blob;
        }
    ): void {
        if (!sessionId || !entry.path.trim()) return;
        const resolvedPath = resolveArtifactPath(entry.path, entry.baseCwd);
        if (!resolvedPath) return;

        const isClip = isClipboardImagePath(resolvedPath);
        const effectiveSource: SessionArtifactSource = isClip ? 'pasted' : entry.source;
        const id = resolvedPath;
        const name = entry.name?.trim() || basenameOf(resolvedPath);
        const kind = kindForPath(resolvedPath);

        let list = sessionArtifacts.get(sessionId);
        if (!list) {
            list = [];
            sessionArtifacts.set(sessionId, list);
        }

        const existingIdx = list.findIndex(item =>
            item.id === id
            || (item.source === 'pasted' && entry.source === 'output' && item.name === name)
            || (isClip && isClipboardImagePath(item.path) && item.name === name)
        );
        if (existingIdx >= 0) {
            const existing = list[existingIdx];
            if (existing.source === 'pasted' && entry.source === 'output') {
                // Keep pasted artifact intact when PTY echoes its path back to terminal output.
                return;
            }
            const merged: SessionArtifactItem = {
                ...existing,
                path: existing.source === 'pasted' ? existing.path : resolvedPath,
                baseCwd: entry.baseCwd ?? existing.baseCwd,
                name: name || existing.name,
                kind,
                source: existing.source === 'pasted' || effectiveSource === 'pasted' ? 'pasted' : 'output',
                size: entry.size ?? existing.size,
                width: entry.width ?? existing.width,
                height: entry.height ?? existing.height,
                previewBlob: entry.previewBlob ?? existing.previewBlob,
                createdAt: Date.now(),
            };
            list.splice(existingIdx, 1);
            list.unshift(merged);
        } else {
            list.unshift({
                id,
                path: resolvedPath,
                baseCwd: entry.baseCwd,
                name,
                kind,
                source: effectiveSource,
                size: entry.size,
                width: entry.width,
                height: entry.height,
                previewBlob: entry.previewBlob,
                createdAt: Date.now(),
            });
            while (list.length > MAX_ARTIFACTS_PER_SESSION) {
                const evicted = list.pop();
                if (evicted) {
                    evicted.previewBlob = undefined;
                }
            }
        }

        if (host.getFocusedSessionId() === sessionId) {
            syncArtifactsCountBadge();
            if (drawerOpen && viewMode === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        }
    }

    function insertPathToFocusedTerminal(filePath: string): void {
        if (!filePath) return;
        const escaped = shellEscapePath(filePath);
        if (host.insertInputToFocused(`${escaped} `)) {
            host.focusActiveTerminal();
            host.scrollFocusedToBottom();
            host.notify('已将路径插入终端');
        } else {
            host.notify('当前没有可输入的运行中终端会话', 'error');
        }
    }

    function isFocusInsidePreviewInteractive(): boolean {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !drawerEl || !drawerEl.contains(active)) {
            return false;
        }
        return (
            active.tagName === 'INPUT'
            || active.tagName === 'TEXTAREA'
            || active.tagName === 'SELECT'
            || active.isContentEditable
        );
    }

    function refocusTerminalIfAppropriate(): void {
        if (!host.isPageVisible() || host.isQuickLaunchOpen()) return;
        if (isFocusInsidePreviewInteractive()) return;
        host.focusActiveTerminal();
    }

    const detail = createPreviewDetailController({
        host,
        dom: {
            backBtn,
            filenameEl,
            insertBtn,
            copyBtn,
            subbarEl,
            metaEl,
            modeActionsEl,
            contentEl,
        },
        lightbox,
        getDrawerOpen: () => drawerOpen,
        openDrawerForDetail: (pinBottom = false) => {
            dismissPastePeek();
            drawerOpen = true;
            syncDrawerVisibility(true, { pinBottom });
        },
        setViewMode,
        getCurrentDir: () => currentDir,
        setBrowserTab: (next: PreviewBrowserTab) => setBrowserTab(next),
        upsertSessionArtifact,
        updateArtifactDimensions,
        insertPathToFocusedTerminal,
        refocusTerminalIfAppropriate,
        showPastePeek,
    });

    function syncBrowserModeUi(): void {
        if (browserViewEl) {
            browserViewEl.dataset.browserTab = browserTab;
        }
        if (artifactsTabBtn) {
            artifactsTabBtn.setAttribute('aria-pressed', String(browserTab === 'artifacts'));
        }
        if (workspaceTabBtn) {
            workspaceTabBtn.setAttribute('aria-pressed', String(browserTab === 'workspace'));
        }
        if (workspaceBarEl) {
            workspaceBarEl.hidden = browserTab !== 'workspace';
        }
        if (listEl) {
            listEl.setAttribute('aria-label', browserTab === 'artifacts' ? '会话产物列表' : '目录文件列表');
        }
        syncArtifactsCountBadge();
    }

    function setBrowserTab(next: PreviewBrowserTab, opts?: { forceLoadWorkspace?: boolean }): void {
        browserTab = next;
        syncBrowserModeUi();
        if (next === 'artifacts') {
            renderArtifactsList();
        } else {
            const target = followSessionCwd
                ? (host.getFocusedSessionCwd() || currentDir)
                : (currentDir || host.getFocusedSessionCwd() || '');
            if (opts?.forceLoadWorkspace || !dirEntries.length || !currentDir || (followSessionCwd && target && target !== currentDir)) {
                void loadDirectory(target);
            } else {
                renderWorkspaceList();
            }
        }
    }

    function renderArtifactsList(): void {
        if (!listEl) return;
        syncBrowserModeUi();
        listEl.replaceChildren();

        const focusedSessionId = host.getFocusedSessionId();
        const focusedCwd = host.getFocusedSessionCwd();
        const items = focusedSessionId ? (sessionArtifacts.get(focusedSessionId) ?? []) : [];

        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'term-preview-state term-preview-artifacts-empty';

            const iconWrap = document.createElement('div');
            iconWrap.className = 'term-preview-artifacts-empty-icon';
            iconWrap.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconWrap, 'image');

            const hint = document.createElement('p');
            hint.textContent = '粘贴截图（⌘V）或终端输出文件后，会显示在这里';

            const browseBtn = document.createElement('button');
            browseBtn.type = 'button';
            browseBtn.className = 'quiet-button term-preview-switch-workspace-btn';
            browseBtn.textContent = '浏览工作目录';
            browseBtn.addEventListener('click', () => {
                setBrowserTab('workspace', { forceLoadWorkspace: !dirEntries.length });
            });

            empty.append(iconWrap, hint, browseBtn);
            listEl.append(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'term-preview-artifact-row';
            row.setAttribute('role', 'listitem');
            row.dataset.kind = item.kind;
            row.dataset.source = item.source;
            row.dataset.path = item.path;

            const mainBtn = document.createElement('button');
            mainBtn.type = 'button';
            mainBtn.className = 'term-preview-artifact-main';
            mainBtn.title = item.source === 'pasted' ? item.name : shortenHomeForDisplay(item.path);

            const iconSpan = document.createElement('span');
            iconSpan.className = 'term-preview-row-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(item.kind));

            const bodySpan = document.createElement('span');
            bodySpan.className = 'term-preview-artifact-body';

            const topSpan = document.createElement('span');
            topSpan.className = 'term-preview-artifact-top';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'term-preview-row-name';
            nameSpan.textContent = item.name;

            const sourceTag = document.createElement('span');
            sourceTag.className = 'term-preview-source-tag';
            sourceTag.dataset.source = item.source;
            sourceTag.textContent = item.source === 'pasted' ? '粘贴截图' : '终端输出';

            topSpan.append(nameSpan, sourceTag);

            const subSpan = document.createElement('span');
            subSpan.className = 'term-preview-artifact-sub';
            if (item.source === 'pasted') {
                if (item.width && item.height) {
                    const dimSpan = document.createElement('span');
                    dimSpan.textContent = `${item.width} × ${item.height}`;
                    subSpan.append(dimSpan);
                }
                if (item.size && item.size > 0) {
                    const sizeSpan = document.createElement('span');
                    sizeSpan.textContent = formatFileSize(item.size);
                    subSpan.append(sizeSpan);
                }
                if (subSpan.childElementCount === 0) {
                    const fallbackSpan = document.createElement('span');
                    fallbackSpan.textContent = '剪贴板图片';
                    subSpan.append(fallbackSpan);
                }
            } else {
                const locText = formatArtifactLocation(item, focusedCwd);
                if (locText) {
                    const locSpan = document.createElement('span');
                    locSpan.className = 'term-preview-artifact-sub-text';
                    locSpan.textContent = locText;
                    subSpan.append(locSpan);
                }
                if (item.size && item.size > 0) {
                    const sizeSpan = document.createElement('span');
                    sizeSpan.textContent = formatFileSize(item.size);
                    subSpan.append(sizeSpan);
                }
            }

            bodySpan.append(topSpan, subSpan);
            mainBtn.append(iconSpan, bodySpan);
            mainBtn.addEventListener('click', () => {
                detail.setDetailReturnTab('artifacts');
                if (item.source === 'pasted' && item.previewBlob) {
                    detail.showLocalImagePreview(
                        {
                            path: item.path,
                            name: item.name,
                            size: item.size ?? item.previewBlob.size,
                            mime: item.previewBlob.type || 'image/png',
                        },
                        item.previewBlob,
                        { sessionId: focusedSessionId, pinBottom: false }
                    );
                } else {
                    void detail.loadFilePreview(item.path, item.baseCwd, {
                        sessionId: focusedSessionId,
                        returnTab: 'artifacts',
                        recordArtifact: false,
                    });
                }
            });

            const quickInsertBtn = document.createElement('button');
            quickInsertBtn.type = 'button';
            quickInsertBtn.className = 'quiet-button term-preview-row-insert';
            quickInsertBtn.textContent = '插入路径';
            quickInsertBtn.title = '将路径插入当前终端';
            quickInsertBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                insertPathToFocusedTerminal(item.path);
            });

            row.append(mainBtn, quickInsertBtn);
            frag.append(row);
        }
        listEl.append(frag);
    }

    function renderWorkspaceList(): void {
        if (!listEl) return;
        syncBrowserModeUi();
        if (browserTab !== 'workspace') return;
        if (dirEl) {
            dirEl.textContent = currentDir || '—';
            dirEl.title = currentDir || '';
        }
        if (upBtn) {
            upBtn.disabled = !parentDir || browserLoading;
        }
        if (homeBtn) {
            const focusedCwd = host.getFocusedSessionCwd();
            homeBtn.disabled = !focusedCwd || browserLoading;
            homeBtn.dataset.active = String(followSessionCwd);
        }
        if (filterAllBtn) {
            filterAllBtn.setAttribute('aria-pressed', String(filterMode === 'all'));
        }
        if (filterImagesBtn) {
            filterImagesBtn.setAttribute('aria-pressed', String(filterMode === 'images'));
        }

        listEl.replaceChildren();

        if (browserLoading && dirEntries.length === 0) {
            const loading = document.createElement('div');
            loading.className = 'term-preview-state';
            loading.textContent = '正在加载目录…';
            listEl.append(loading);
            return;
        }

        if (browserError) {
            const errBox = document.createElement('div');
            errBox.className = 'term-preview-state term-preview-state-error';
            const msg = document.createElement('p');
            msg.textContent = browserError;
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'quiet-button term-preview-retry-btn';
            retry.textContent = '重试';
            retry.addEventListener('click', () => void loadDirectory(currentDir || host.getFocusedSessionCwd() || ''));
            errBox.append(msg, retry);
            listEl.append(errBox);
            return;
        }

        const query = (searchInput?.value || '').trim().toLowerCase();
        const filtered = dirEntries.filter(entry => {
            if (filterMode === 'images' && entry.kind !== 'image' && entry.kind !== 'dir') {
                return false;
            }
            if (query && !entry.name.toLowerCase().includes(query)) {
                return false;
            }
            return true;
        });

        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'term-preview-state';
            empty.textContent = query
                ? '没有匹配的文件'
                : (filterMode === 'images' ? '当前目录暂无图片' : '当前目录为空');
            listEl.append(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const entry of filtered) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'term-preview-row';
            item.setAttribute('role', 'listitem');
            item.dataset.kind = entry.kind;
            item.dataset.path = entry.path;
            item.title = entry.path;

            const iconSpan = document.createElement('span');
            iconSpan.className = 'term-preview-row-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(entry.kind));

            const nameSpan = document.createElement('span');
            nameSpan.className = 'term-preview-row-name';
            nameSpan.textContent = entry.name;

            const sizeSpan = document.createElement('span');
            sizeSpan.className = 'term-preview-row-size';
            sizeSpan.textContent = entry.kind === 'dir' ? '目录' : formatFileSize(entry.size);

            item.append(iconSpan, nameSpan, sizeSpan);
            item.addEventListener('click', () => {
                if (entry.kind === 'dir') {
                    followSessionCwd = false;
                    void loadDirectory(entry.path);
                } else {
                    void detail.loadFilePreview(entry.path, currentDir, {
                        sessionId: host.getFocusedSessionId(),
                        returnTab: 'workspace',
                        recordArtifact: false,
                    });
                }
            });
            frag.append(item);
        }
        listEl.append(frag);
    }

    async function loadDirectory(targetDir: string): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode()) return;

        browserAbort?.abort();
        const controller = new AbortController();
        browserAbort = controller;
        const seq = ++browserSeq;
        browserLoading = true;
        browserError = '';
        if (browserTab === 'workspace') renderWorkspaceList();

        const qs = new URLSearchParams();
        if (targetDir.trim()) qs.set('dir', targetDir.trim());
        qs.set('limit', '250');

        try {
            const res = await api<TerminalFilesListResponse>(
                `/api/terminal/files?${qs.toString()}`,
                undefined,
                controller.signal
            );
            if (seq !== browserSeq) return;
            currentDir = res.dir || targetDir;
            parentDir = res.parent ?? null;
            dirEntries = Array.isArray(res.entries) ? res.entries : [];
            browserLoading = false;
            browserError = '';
            if (browserTab === 'workspace') renderWorkspaceList();
        } catch (err: unknown) {
            if (seq !== browserSeq || isAbortError(err)) return;
            browserLoading = false;
            browserError = errorMessageOf(err);
            if (browserTab === 'workspace') renderWorkspaceList();
        }
    }

    function openDrawer(opts?: { forceRefresh?: boolean }): void {
        if (host.isRemoteMode() || !host.hasSessions()) return;
        dismissPastePeek();
        const wasOpen = drawerOpen;
        drawerOpen = true;
        if (!wasOpen) {
            syncDrawerVisibility(true);
        }
        if (viewMode === 'browser') {
            syncBrowserModeUi();
            if (browserTab === 'artifacts') {
                renderArtifactsList();
            } else {
                const target = followSessionCwd
                    ? (host.getFocusedSessionCwd() || currentDir)
                    : (currentDir || host.getFocusedSessionCwd() || '');
                if (!wasOpen || opts?.forceRefresh || target !== currentDir || !dirEntries.length) {
                    void loadDirectory(target);
                } else {
                    renderWorkspaceList();
                }
            }
        }
    }

    function closeDrawer(restoreFocus = false): void {
        dismissPastePeek();
        cancelActiveResize?.();
        lightbox.close(false);
        revokeStandaloneLightboxUrl();
        if (!drawerOpen) return;
        drawerOpen = false;
        browserAbort?.abort();
        detail.abortDetailLoad();
        pendingCloseReset = true;
        syncDrawerVisibility(true);
        if (restoreFocus) {
            host.focusActiveTerminal();
        }
    }

    function toggleDrawer(): void {
        if (drawerOpen) {
            closeDrawer(true);
        } else {
            setViewMode('browser');
            openDrawer({ forceRefresh: true });
        }
    }

    // --- Event Wiring ---
    host.toggleBtn?.addEventListener('click', () => toggleDrawer());
    closeBrowserBtn?.addEventListener('click', () => closeDrawer(true));
    closeDetailBtn?.addEventListener('click', () => closeDrawer(true));
    backBtn?.addEventListener('click', () => detail.returnToBrowser());
    insertBtn?.addEventListener('click', () => detail.insertCurrentPath());
    copyBtn?.addEventListener('click', () => void detail.copyCurrentPath());

    artifactsTabBtn?.addEventListener('click', () => {
        setBrowserTab('artifacts');
    });
    workspaceTabBtn?.addEventListener('click', () => {
        setBrowserTab('workspace');
    });

    upBtn?.addEventListener('click', () => {
        if (!parentDir) return;
        followSessionCwd = false;
        void loadDirectory(parentDir);
    });
    homeBtn?.addEventListener('click', () => {
        const focusedCwd = host.getFocusedSessionCwd();
        if (!focusedCwd) return;
        followSessionCwd = true;
        void loadDirectory(focusedCwd);
    });
    refreshBtn?.addEventListener('click', () => {
        const target = currentDir || host.getFocusedSessionCwd() || '';
        void loadDirectory(target);
    });
    filterAllBtn?.addEventListener('click', () => {
        filterMode = 'all';
        renderWorkspaceList();
    });
    filterImagesBtn?.addEventListener('click', () => {
        filterMode = 'images';
        renderWorkspaceList();
    });
    searchInput?.addEventListener('input', () => {
        renderWorkspaceList();
    });

    window.addEventListener('resize', () => {
        if (drawerOpen) {
            applyDrawerWidth();
        }
        lightbox.onWindowResize();
    });

    syncBrowserModeUi();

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

        cancelActiveResize = () => {
            finishDrag();
        };

        resizerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
            if (ev.button !== 0 || !drawerOpen) return;
            ev.preventDefault();
            cancelPendingGeometrySync();
            if (activeDragPointerId !== null) {
                finishDrag();
            }
            host.onDrawerGeometryStart(false);
            activeDragPointerId = ev.pointerId;
            dragStartX = ev.clientX;
            dragStartWidth = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            dragCurrentWidth = dragStartWidth;
            resizerEl.dataset.dragging = 'true';
            host.workspaceBodyEl.dataset.previewResizing = 'true';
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
            if (!drawerOpen) return;
            host.onDrawerGeometryStart(false);
            savePersistedWidth(null);
            applyDrawerWidth();
            host.onDrawerGeometryChange(true);
        });

        resizerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (!drawerOpen) return;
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

    // --- Capture-Phase Cmd+V Clipboard Image Paste ---
    host.root.addEventListener('paste', (ev: ClipboardEvent) => {
        if (!host.isPageVisible() || host.isRemoteMode() || host.isQuickLaunchOpen() || !host.hasSessions()) {
            return;
        }
        const target = ev.target;
        if (target instanceof HTMLElement) {
            // Allow normal paste in search/form inputs outside xterm's hidden textarea.
            if (
                (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
                && !target.classList.contains('xterm-helper-textarea')
                && !target.closest('.xterm')
            ) {
                return;
            }
        }
        const imageFile = extractClipboardImageFile(ev.clipboardData);
        if (!imageFile) {
            if (
                target instanceof HTMLTextAreaElement
                && target.classList.contains('xterm-helper-textarea')
            ) {
                window.setTimeout(() => {
                    if (target.isConnected) {
                        target.value = '';
                    }
                }, 0);
            }
            return;
        }

        ev.preventDefault();
        ev.stopPropagation();
        void detail.handleClipboardImageFile(imageFile);
    }, true);

    // --- Drag-and-Drop Image onto Terminal Stage ---
    let fileDragDepth = 0;

    function hasExternalFileTransfer(ev: DragEvent): boolean {
        if (host.isSlotDragging()) return false;
        const dt = ev.dataTransfer;
        if (!dt) return false;
        const types = Array.from(dt.types || []);
        if (types.includes('application/x-modelcat-term-slot')) return false;
        return types.includes('Files');
    }

    function clearStageDropHighlight(): void {
        fileDragDepth = 0;
        delete host.stageEl.dataset.imageDrop;
    }

    host.stageEl.addEventListener('dragenter', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        ev.preventDefault();
        fileDragDepth += 1;
        host.stageEl.dataset.imageDrop = 'true';
    });

    host.stageEl.addEventListener('dragover', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
        host.stageEl.dataset.imageDrop = 'true';
    });

    host.stageEl.addEventListener('dragleave', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev)) return;
        fileDragDepth = Math.max(0, fileDragDepth - 1);
        if (fileDragDepth === 0) {
            delete host.stageEl.dataset.imageDrop;
        }
    });

    host.stageEl.addEventListener('drop', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        clearStageDropHighlight();
        const files = ev.dataTransfer?.files;
        if (!files || files.length === 0) return;
        let imageFile: File | null = null;
        for (let i = 0; i < files.length; i++) {
            const candidate = files[i];
            if (candidate && isImageFileCandidate(candidate)) {
                imageFile = candidate;
                break;
            }
        }
        if (!imageFile) return;
        ev.preventDefault();
        ev.stopPropagation();
        host.focusSlotElement(ev.target);
        void detail.handleClipboardImageFile(imageFile);
    });

    interface PendingArtifactBatch {
        cwd: string | null;
        paths: Set<string>;
        timer: number;
    }

    const pendingArtifactBatches = new Map<string, PendingArtifactBatch>();
    const closedSessionIds = new Set<string>();

    function hasMatchingPastedArtifact(sessionId: string, candidatePath: string): boolean {
        const list = sessionArtifacts.get(sessionId);
        if (!list || list.length === 0) return false;
        const base = basenameOf(candidatePath);
        if (!base) return false;
        const isBare = !candidatePath.includes('/');
        const isClip = isClipboardImagePath(candidatePath);
        return list.some(item =>
            item.source === 'pasted'
            && item.name === base
            && (isBare || isClip || item.path === candidatePath)
        );
    }

    function hasExistingArtifact(sessionId: string, candidatePath: string, cwd: string | null): boolean {
        const list = sessionArtifacts.get(sessionId);
        if (!list || list.length === 0) return false;
        const resolved = resolveArtifactPath(candidatePath, cwd);
        return list.some(item => item.id === resolved || item.path === resolved);
    }

    async function flushArtifactStatBatch(sessionId: string): Promise<void> {
        const batch = pendingArtifactBatches.get(sessionId);
        if (!batch) return;
        batch.timer = 0;
        const paths = Array.from(batch.paths).slice(0, ARTIFACT_STAT_MAX_BATCH);
        const cwd = batch.cwd;
        for (const p of paths) {
            batch.paths.delete(p);
        }
        if (batch.paths.size === 0) {
            pendingArtifactBatches.delete(sessionId);
        } else {
            batch.timer = window.setTimeout(() => {
                void flushArtifactStatBatch(sessionId);
            }, ARTIFACT_STAT_DEBOUNCE_MS);
        }

        if (paths.length === 0 || closedSessionIds.has(sessionId) || host.isRemoteMode()) return;
        const api = host.getApi();
        if (!api) return;

        try {
            const resp = await api<TerminalFilesStatResponse>('/api/terminal/files-stat', {
                paths,
                cwd,
            });
            if (closedSessionIds.has(sessionId)) return;
            const existing = Array.isArray(resp?.existing) ? resp.existing : [];
            for (const item of existing) {
                if (!item?.path) continue;
                if (hasMatchingPastedArtifact(sessionId, item.path)) continue;
                upsertSessionArtifact(sessionId, {
                    path: item.path,
                    baseCwd: cwd,
                    name: item.name || basenameOf(item.path),
                    source: 'output',
                    size: typeof item.size === 'number' ? item.size : undefined,
                });
            }
        } catch {
            // Silently ignore transient stat errors; never insert unverified ghost artifacts.
        }
    }

    return {
        isOpen: () => drawerOpen && host.hasSessions() && !host.isRemoteMode(),
        isLightboxOpen: () => lightbox.isOpen(),
        closeLightbox: (restoreFocus?: boolean) => {
            const closed = lightbox.close(restoreFocus);
            revokeStandaloneLightboxUrl();
            return closed;
        },
        zoomLightbox: (mode: 'in' | 'out' | 'reset') => lightbox.zoom(mode),
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        openFilePath: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) =>
            detail.loadFilePreview(rawPath, baseCwd, opts),
        onFocusedSessionChanged(sessionId: string | null, cwd: string | null): void {
            if (peekSessionId && sessionId !== peekSessionId) {
                dismissPastePeek();
            }
            syncArtifactsCountBadge();
            if (!drawerOpen || viewMode !== 'browser') return;
            if (browserTab === 'artifacts') {
                renderArtifactsList();
                return;
            }
            if (followSessionCwd && cwd && cwd !== currentDir) {
                void loadDirectory(cwd);
            }
        },
        onSessionClosed(sessionId: string): void {
            closedSessionIds.add(sessionId);
            if (peekSessionId === sessionId) {
                dismissPastePeek();
            }
            if (standaloneLightboxSessionId === sessionId) {
                lightbox.close(false);
                revokeStandaloneLightboxUrl();
            }
            const batch = pendingArtifactBatches.get(sessionId);
            if (batch) {
                window.clearTimeout(batch.timer);
                pendingArtifactBatches.delete(sessionId);
            }
            const viewingClosedSession = detail.getCurrentDetailSessionId() === sessionId && viewMode === 'detail';
            detail.revokeSessionObjectUrls(sessionId);
            const list = sessionArtifacts.get(sessionId);
            if (list) {
                for (const item of list) {
                    item.previewBlob = undefined;
                }
                sessionArtifacts.delete(sessionId);
            }
            if (viewingClosedSession) {
                detail.resetDetailState();
            }
            syncArtifactsCountBadge();
            if (drawerOpen && viewMode === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        },
        recordTerminalOutputLine(sessionId: string, strippedLine: string, cwd: string | null): void {
            if (!sessionId || !strippedLine || host.isRemoteMode()) return;
            closedSessionIds.delete(sessionId);
            const found = detectTerminalFilePaths(strippedLine);
            if (!found.length) return;
            let batch = pendingArtifactBatches.get(sessionId);
            for (const match of found) {
                if (isNoisyOutputArtifactPath(match.path)) continue;
                if (hasMatchingPastedArtifact(sessionId, match.path)) continue;
                if (hasExistingArtifact(sessionId, match.path, cwd)) continue;
                if (!batch) {
                    batch = { cwd, paths: new Set<string>(), timer: 0 };
                    pendingArtifactBatches.set(sessionId, batch);
                }
                batch.cwd = cwd ?? batch.cwd;
                if (batch.paths.size < ARTIFACT_STAT_MAX_BATCH * 2) {
                    batch.paths.add(match.path);
                }
            }
            if (batch && batch.paths.size > 0 && !batch.timer) {
                batch.timer = window.setTimeout(() => {
                    void flushArtifactStatBatch(sessionId);
                }, ARTIFACT_STAT_DEBOUNCE_MS);
            }
        },
        syncRemoteMode(isRemote: boolean): void {
            if (isRemote) {
                dismissPastePeek();
                lightbox.close(false);
                revokeStandaloneLightboxUrl();
            }
            if (isRemote && drawerOpen) {
                drawerOpen = false;
                browserAbort?.abort();
                detail.resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: true });
        },
        syncHasSessions(hasSessions: boolean): void {
            if (!hasSessions) {
                dismissPastePeek();
                lightbox.close(false);
                revokeStandaloneLightboxUrl();
                browserAbort?.abort();
                detail.resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: !hasSessions });
            if (hasSessions && drawerOpen && !host.isRemoteMode() && viewMode === 'browser') {
                if (browserTab === 'artifacts') {
                    renderArtifactsList();
                } else if (!dirEntries.length) {
                    const target = followSessionCwd
                        ? (host.getFocusedSessionCwd() || currentDir)
                        : (currentDir || host.getFocusedSessionCwd() || '');
                    void loadDirectory(target);
                }
            }
        },
        onWorkspaceHide(): void {
            cancelPendingGeometrySync();
            dismissPastePeek();
            cancelActiveResize?.();
            lightbox.close(false);
            revokeStandaloneLightboxUrl();
            clearStageDropHighlight();
            browserAbort?.abort();
            detail.abortDetailLoad();
        },
        handleClipboardImageFile: (file: File) => detail.handleClipboardImageFile(file),
    };
}
