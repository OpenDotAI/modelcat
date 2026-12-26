import {
    extractClipboardImageFile,
    isImageFileCandidate,
    shellEscapePath,
    type OpenFilePreviewOptions,
    type PreviewBrowserTab,
    type SessionArtifactItem,
    type TerminalPreviewController,
    type TerminalPreviewHost,
} from './paths';
import { createImageLightboxController } from './lightbox';
import { createPreviewFindController } from './find';
import { createPreviewFullscreenController } from './fullscreen';
import { createPreviewDetailController } from './detail';
import { createPastePeekController } from './paste-peek';
import { createPreviewResizerController } from './resizer';
import { createPreviewArtifactsController } from './artifacts';

export {
    createTerminalFileLinkProvider,
    decodeLocalFileUri,
    detectTerminalFilePaths,
    sanitizePreviewFilePath,
    stripAnsiForPathScan,
    stripFileLocationSuffix,
    type TerminalPreviewController,
    type TerminalPreviewHost,
} from './paths';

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
    const previewHostBadgeEl = byId<HTMLSpanElement>('term-preview-host-badge');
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
    const openExternalBtn = byId<HTMLButtonElement>('term-preview-open-external');
    const downloadBtn = byId<HTMLButtonElement>('term-preview-download');
    const copyBtn = byId<HTMLButtonElement>('term-preview-copy');
    const closeDetailBtn = byId<HTMLButtonElement>('term-preview-detail-close');
    const subbarEl = byId<HTMLDivElement>('term-preview-subbar');
    const metaEl = byId<HTMLSpanElement>('term-preview-meta');
    const modeActionsEl = byId<HTMLDivElement>('term-preview-mode-actions');
    const downloadStatusEl = byId<HTMLDivElement>('term-preview-download-status');
    const contentEl = byId<HTMLDivElement>('term-preview-content');

    let drawerOpen = false;
    let viewMode: 'browser' | 'detail' = 'browser';
    let lastFocusedHostId = host.getFocusedSessionHostId?.() || 'local';
    let geometryRaf = 0;
    let geometryGen = 0;
    let pendingGeometryPinBottom = false;
    let pendingCloseReset = false;

    function syncPreviewHostBadge(): void {
        if (!previewHostBadgeEl) return;
        const hostId = host.getFocusedSessionHostId?.() || 'local';
        const show = Boolean(host.isMultiHost?.()) || hostId !== 'local';
        if (show) {
            const label = host.getCompactHostLabel?.(hostId)
                || host.getHostLabel?.(hostId)
                || (hostId === 'local' ? '本机' : hostId);
            const badgeTitle = host.getHostBadgeTitle?.(hostId)
                || host.getHostLabel?.(hostId)
                || label;
            previewHostBadgeEl.hidden = false;
            previewHostBadgeEl.dataset.hostKind = hostId === 'local' ? 'local' : 'ssh';
            previewHostBadgeEl.dataset.hostId = hostId;
            if (previewHostBadgeEl.textContent !== label) {
                previewHostBadgeEl.textContent = label;
            }
            if (previewHostBadgeEl.title !== badgeTitle) {
                previewHostBadgeEl.title = badgeTitle;
            }
        } else {
            previewHostBadgeEl.hidden = true;
            previewHostBadgeEl.title = '';
            delete previewHostBadgeEl.dataset.hostKind;
            delete previewHostBadgeEl.dataset.hostId;
        }
    }

    const lightbox = createImageLightboxController({
        getCurrentFilePath: () => pastePeek.getStandaloneLightboxPath() || detail.getCurrentFilePath(),
        isPageVisible: () => host.isPageVisible(),
        focusActiveTerminal: () => host.focusActiveTerminal(),
    });

    const fullscreenEl = byId<HTMLDivElement>('term-file-fullscreen');

    const find = createPreviewFindController({
        getSearchRoot: () => contentEl,
        onOpenChange: open => {
            const btn = modeActionsEl?.querySelector<HTMLButtonElement>('button[data-preview-action="find"]');
            if (btn) btn.setAttribute('aria-pressed', String(open));
        },
        onCloseFocus: () => {
            if (fullscreen.isOpen()) {
                byId<HTMLButtonElement>('term-fs-close')?.focus({ preventScroll: true });
            } else if (contentEl && drawerOpen && viewMode === 'detail') {
                contentEl.focus({ preventScroll: true });
            } else {
                refocusTerminalIfAppropriate();
            }
        },
    });

    if (contentEl) {
        contentEl.tabIndex = -1;
    }
    if (detailViewEl && downloadStatusEl && downloadStatusEl.parentNode === detailViewEl) {
        detailViewEl.insertBefore(find.barEl, downloadStatusEl);
    } else if (detailViewEl && contentEl && contentEl.parentNode === detailViewEl) {
        detailViewEl.insertBefore(find.barEl, contentEl);
    }

    const fullscreen = createPreviewFullscreenController({
        getModeActionsEl: () => modeActionsEl,
        getFindBarEl: () => find.barEl,
        getDownloadStatusEl: () => downloadStatusEl,
        getContentEl: () => contentEl,
        onOpenExternal: () => void detail.openCurrentFileExternal(),
        onDownload: () => void detail.downloadCurrentFile(),
        onCopyPath: () => void detail.copyCurrentPath(),
        onCloseFocus: () => {
            if (drawerOpen && viewMode === 'detail' && contentEl) {
                contentEl.focus({ preventScroll: true });
            } else {
                refocusTerminalIfAppropriate();
            }
        },
    });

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

    function cancelPendingGeometrySync(): void {
        if (geometryRaf) {
            cancelAnimationFrame(geometryRaf);
            geometryRaf = 0;
        }
        geometryGen += 1;
        pendingGeometryPinBottom = false;
        delete host.workspaceBodyEl.dataset.previewAnimating;
    }

    const resizer = createPreviewResizerController({
        host,
        resizerEl,
        drawerEl,
        isDrawerOpen: () => drawerOpen,
        cancelPendingGeometrySync,
    });

    const pastePeek = createPastePeekController({
        host,
        lightbox,
        lightboxDomEl: byId<HTMLDivElement>('term-image-lightbox'),
        updateArtifactDimensions: (sessionId, filePath, width, height) =>
            artifacts.updateArtifactDimensions(sessionId, filePath, width, height),
        showLocalImagePreview: (saved, blob, opts) =>
            detail.showLocalImagePreview(saved, blob, opts),
        refocusTerminalIfAppropriate,
    });

    const artifacts = createPreviewArtifactsController({
        host,
        dom: {
            browserViewEl,
            artifactsTabBtn,
            artifactsCountEl,
            workspaceTabBtn,
            workspaceBarEl,
            upBtn,
            homeBtn,
            refreshBtn,
            dirEl,
            filterAllBtn,
            filterImagesBtn,
            searchInput,
            listEl,
        },
        isDrawerOpen: () => drawerOpen,
        getViewMode: () => viewMode,
        insertPathToFocusedTerminal,
        openArtifactDetail: (item: SessionArtifactItem, focusedSessionId: string | null) => {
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
        },
        openWorkspaceFileDetail: (filePath: string, currentDir: string) => {
            void detail.loadFilePreview(filePath, currentDir, {
                sessionId: host.getFocusedSessionId(),
                returnTab: 'workspace',
                recordArtifact: false,
            });
        },
    });

    function syncToggleButton(): void {
        if (!host.toggleBtn) return;
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        host.toggleBtn.setAttribute('aria-pressed', String(visible));
        host.toggleBtn.dataset.active = String(visible);
        host.toggleBtn.disabled = host.isRemoteMode();
    }

    function syncDrawerVisibility(
        forceResize: boolean,
        opts?: { pinBottom?: boolean; immediateCleanup?: boolean }
    ): boolean {
        const wasVisible = host.workspaceBodyEl.dataset.previewOpen === 'true';
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        const visibilityChanged = visible !== wasVisible;
        const pinBottom = Boolean(opts?.pinBottom);
        const nativeActive = Boolean(host.isNativeRendererActive?.());
        const shouldSyncNativeImmediately = nativeActive && visibilityChanged && !opts?.immediateCleanup;
        const shouldReflowOnNextFrame = !nativeActive && visibilityChanged && !opts?.immediateCleanup;

        const prevStageWidth = shouldSyncNativeImmediately
            ? host.stageEl.getBoundingClientRect().width
            : 0;
        if (shouldSyncNativeImmediately) {
            cancelPendingGeometrySync();
        } else if (shouldReflowOnNextFrame) {
            host.onDrawerGeometryStart(pinBottom);
            host.workspaceBodyEl.dataset.previewAnimating = 'true';
        }
        if (visible) {
            pendingCloseReset = false;
            pastePeek.dismissPastePeek();
            resizer.applyDrawerWidth();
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
        if (shouldSyncNativeImmediately) {
            const nextStageWidth = host.stageEl.getBoundingClientRect().width;
            host.onDrawerGeometryChange(true, pinBottom);
            return (
                Math.abs(nextStageWidth - prevStageWidth) >= 1
                && host.isPageVisible()
                && host.hasSessions()
                && !host.isRemoteMode()
            );
        }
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
        return false;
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

    const detail = createPreviewDetailController({
        host,
        dom: {
            backBtn,
            filenameEl,
            openExternalBtn,
            downloadBtn,
            copyBtn,
            subbarEl,
            metaEl,
            modeActionsEl,
            downloadStatusEl,
            contentEl,
        },
        lightbox,
        find,
        fullscreen,
        getDrawerOpen: () => drawerOpen,
        openDrawerForDetail: (pinBottom = false) => {
            pastePeek.dismissPastePeek();
            drawerOpen = true;
            syncDrawerVisibility(true, { pinBottom });
        },
        setViewMode,
        getCurrentDir: () => artifacts.getCurrentDir(),
        setBrowserTab: (next: PreviewBrowserTab) => artifacts.setBrowserTab(next),
        upsertSessionArtifact: (sessionId, entry) => artifacts.upsertSessionArtifact(sessionId, entry),
        updateArtifactDimensions: (sessionId, filePath, width, height) =>
            artifacts.updateArtifactDimensions(sessionId, filePath, width, height),
        insertPathToFocusedTerminal,
        refocusTerminalIfAppropriate,
        showPastePeek: (saved, blob, sessionId) => pastePeek.showPastePeek(saved, blob, sessionId),
    });

    function openDrawer(opts?: { forceRefresh?: boolean }): void {
        if (host.isRemoteMode() || !host.hasSessions()) return;
        pastePeek.dismissPastePeek();
        syncPreviewHostBadge();
        const wasOpen = drawerOpen;
        drawerOpen = true;
        if (!wasOpen) {
            syncDrawerVisibility(true);
        }
        if (viewMode === 'browser') {
            artifacts.refreshForDrawerOpen(wasOpen, opts?.forceRefresh);
        }
    }

    function closeDrawer(restoreFocus = false): void {
        pastePeek.dismissPastePeek();
        resizer.cancelActiveResize();
        fullscreen.close(false);
        find.reset();
        lightbox.close(false);
        pastePeek.revokeStandaloneLightboxUrl();
        if (!drawerOpen) return;
        drawerOpen = false;
        artifacts.abortBrowserLoad();
        detail.abortDetailLoad();
        pendingCloseReset = true;
        const flushedNativeSync = syncDrawerVisibility(true);
        if (restoreFocus && !flushedNativeSync) {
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
    openExternalBtn?.addEventListener('click', () => void detail.openCurrentFileExternal());
    downloadBtn?.addEventListener('click', () => void detail.downloadCurrentFile());
    copyBtn?.addEventListener('click', () => void detail.copyCurrentPath());

    document.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!host.isPageVisible() || ev.isComposing || ev.keyCode === 229) return;
        const isFindShortcut = (ev.metaKey || ev.ctrlKey)
            && !ev.altKey
            && !ev.shiftKey
            && (ev.code === 'KeyF' || ev.key.toLowerCase() === 'f');
        if (!isFindShortcut) return;

        const fsOpen = fullscreen.isOpen();
        const active = document.activeElement;
        const targetEl = ev.target instanceof Element ? ev.target : null;
        const focusInPreview = Boolean(
            (active instanceof Node && (drawerEl?.contains(active) || fullscreenEl?.contains(active)))
            || (targetEl && (drawerEl?.contains(targetEl) || fullscreenEl?.contains(targetEl)))
        );
        if (!fsOpen && !(drawerOpen && viewMode === 'detail' && focusInPreview)) {
            return;
        }
        if (find.isSupported()) {
            ev.preventDefault();
            ev.stopPropagation();
            find.open();
        } else if (fsOpen) {
            ev.preventDefault();
            ev.stopPropagation();
        }
    }, true);

    window.addEventListener('resize', () => {
        if (drawerOpen) {
            resizer.applyDrawerWidth();
        }
        lightbox.onWindowResize();
    });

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

    return {
        isOpen: () => drawerOpen && host.hasSessions() && !host.isRemoteMode(),
        isLightboxOpen: () => lightbox.isOpen(),
        closeLightbox: (restoreFocus?: boolean) => {
            const closed = lightbox.close(restoreFocus);
            pastePeek.revokeStandaloneLightboxUrl();
            return closed;
        },
        zoomLightbox: (mode: 'in' | 'out' | 'reset') => lightbox.zoom(mode),
        isFullscreenOpen: () => fullscreen.isOpen(),
        closeFullscreen: (restoreFocus?: boolean) => fullscreen.close(restoreFocus),
        isFindOpen: () => find.isOpen(),
        closeFind: (restoreFocus?: boolean) => find.close(restoreFocus),
        openFind: () => find.open(),
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        openFilePath: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) =>
            detail.loadFilePreview(rawPath, baseCwd, opts),
        onFocusedSessionChanged(sessionId: string | null, cwd: string | null): void {
            const peekSid = pastePeek.getPeekSessionId();
            if (peekSid && sessionId !== peekSid) {
                pastePeek.dismissPastePeek();
            }
            const nextHostId = host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? 'local';
            const hostChanged = nextHostId !== lastFocusedHostId;
            lastFocusedHostId = nextHostId;
            syncPreviewHostBadge();
            if (hostChanged) {
                fullscreen.close(false);
                find.reset();
                lightbox.close(false);
                pastePeek.revokeStandaloneLightboxUrl();
                artifacts.resetDirectoryForHostChange();
                if (viewMode === 'detail') {
                    detail.resetDetailState(nextHostId);
                }
            }
            artifacts.onFocusedSessionChanged(cwd, hostChanged);
        },
        onHostsUpdated(): void {
            syncPreviewHostBadge();
        },
        onSessionClosed(sessionId: string): void {
            if (pastePeek.getPeekSessionId() === sessionId) {
                pastePeek.dismissPastePeek();
            }
            if (pastePeek.getStandaloneLightboxSessionId() === sessionId) {
                lightbox.close(false);
                pastePeek.revokeStandaloneLightboxUrl();
            }
            const viewingClosedSession = detail.getCurrentDetailSessionId() === sessionId && viewMode === 'detail';
            detail.revokeSessionObjectUrls(sessionId);
            if (viewingClosedSession) {
                detail.resetDetailState();
            }
            artifacts.onSessionClosed(sessionId);
        },
        recordTerminalOutputLine: (sessionId: string, strippedLine: string, cwd: string | null) =>
            artifacts.recordTerminalOutputLine(sessionId, strippedLine, cwd),
        onNativeSessionActivity: (sessionId?: string | null) =>
            artifacts.onNativeSessionActivity(sessionId),
        syncRemoteMode(isRemote: boolean): void {
            if (isRemote) {
                pastePeek.dismissPastePeek();
                fullscreen.close(false);
                find.reset();
                lightbox.close(false);
                pastePeek.revokeStandaloneLightboxUrl();
            }
            if (isRemote && drawerOpen) {
                drawerOpen = false;
                artifacts.abortBrowserLoad();
                detail.resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: true });
        },
        syncHasSessions(hasSessions: boolean): void {
            if (!hasSessions) {
                pastePeek.dismissPastePeek();
                fullscreen.close(false);
                find.reset();
                lightbox.close(false);
                pastePeek.revokeStandaloneLightboxUrl();
                artifacts.abortBrowserLoad();
                detail.resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: !hasSessions });
            if (hasSessions && drawerOpen && !host.isRemoteMode() && viewMode === 'browser') {
                artifacts.refreshOnHasSessions();
            }
        },
        onWorkspaceHide(): void {
            cancelPendingGeometrySync();
            pastePeek.dismissPastePeek();
            resizer.cancelActiveResize();
            fullscreen.close(false);
            find.reset();
            lightbox.close(false);
            pastePeek.revokeStandaloneLightboxUrl();
            clearStageDropHighlight();
            artifacts.abortBrowserLoad();
            detail.abortDetailLoad();
        },
        handleClipboardImageFile: (file: File, opts?: { sessionId?: string | null }) =>
            detail.handleClipboardImageFile(file, opts),
        handleNativePastePeekAction: (action: string, sessionId?: string | null, peekId?: number) =>
            pastePeek.handleNativePastePeekAction(action, sessionId, peekId),
    };
}
