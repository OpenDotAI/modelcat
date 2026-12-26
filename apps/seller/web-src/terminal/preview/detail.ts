import {
    basenameOf,
    copyTextFallback,
    dirnameOf,
    errorMessageOf,
    extensionOf,
    formatFileSize,
    isAbortError,
    isClipboardImagePath,
    MAX_CLIPBOARD_IMAGE_BYTES,
    sanitizePreviewFilePath,
    shellEscapePath,
    type LoadedPreviewPayload,
    type OpenFilePreviewOptions,
    type PreviewBrowserTab,
    type SessionArtifactSource,
    type TerminalClipboardImageResponse,
    type TerminalFileJsonResponse,
    type TerminalPreviewHost,
} from './paths';
import { renderSafeMarkdown } from './markdown';
import { renderHighlightedCodeView } from './highlight';
import {
    detectRichPreviewKind,
    renderHtmlRichPreview,
    renderJsonRichPreview,
} from './rich';
import type { ImageLightboxController } from './lightbox';
import type { PreviewFindController } from './find';
import type { PreviewFullscreenController, PreviewFullscreenHeaderState } from './fullscreen';

export interface PreviewDetailDom {
    backBtn: HTMLButtonElement | null;
    filenameEl: HTMLSpanElement | null;
    openExternalBtn: HTMLButtonElement | null;
    downloadBtn: HTMLButtonElement | null;
    copyBtn: HTMLButtonElement | null;
    subbarEl: HTMLDivElement | null;
    metaEl: HTMLSpanElement | null;
    modeActionsEl: HTMLDivElement | null;
    downloadStatusEl: HTMLDivElement | null;
    contentEl: HTMLDivElement | null;
}

export interface PreviewDetailDeps {
    host: TerminalPreviewHost;
    dom: PreviewDetailDom;
    lightbox: ImageLightboxController;
    find: PreviewFindController;
    fullscreen: PreviewFullscreenController;
    getDrawerOpen: () => boolean;
    openDrawerForDetail: (pinBottom?: boolean) => void;
    setViewMode: (next: 'browser' | 'detail') => void;
    getCurrentDir: () => string;
    setBrowserTab: (next: PreviewBrowserTab) => void;
    upsertSessionArtifact: (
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
    ) => void;
    updateArtifactDimensions: (sessionId: string | null, filePath: string, width: number, height: number) => void;
    insertPathToFocusedTerminal: (filePath: string) => void;
    refocusTerminalIfAppropriate: () => void;
    showPastePeek: (
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        sessionId: string | null
    ) => void;
}

export interface PreviewDetailController {
    getCurrentFilePath: () => string;
    getCurrentDetailSessionId: () => string | null;
    setDetailReturnTab: (tab: PreviewBrowserTab) => void;
    setContentMode: (mode: string | null) => void;
    revokeActiveImageUrl: () => void;
    revokeSessionObjectUrls: (sessionId: string) => void;
    resetDetailState: (nextHostId?: string) => void;
    abortDetailLoad: () => void;
    loadFilePreview: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) => Promise<void>;
    showLocalImagePreview: (
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        opts?: { sessionId?: string | null; pinBottom?: boolean }
    ) => void;
    handleClipboardImageFile: (file: File, opts?: { sessionId?: string | null }) => Promise<void>;
    returnToBrowser: () => void;
    openCurrentFileExternal: () => Promise<void>;
    downloadCurrentFile: () => Promise<void>;
    insertCurrentPath: () => void;
    copyCurrentPath: () => Promise<void>;
}

interface DesktopDownloadResultMessage {
    ok: boolean;
    savedPath?: string;
    fileName?: string;
    bytesWritten?: number;
    error?: string;
}

interface DesktopOpenExternalResultMessage {
    ok: boolean;
    mode?: string;
    editorLabel?: string;
    targetDisplay?: string;
    error?: string;
}

const ALLOWED_DOWNLOAD_HOST_ORIGINS = new Set([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'null',
]);

const DESKTOP_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000;
const DESKTOP_EXTERNAL_OPEN_TIMEOUT_MS = 60 * 1000;

function isDesktopGuestContext(): boolean {
    if (!window.parent || window.parent === window) return false;
    try {
        const params = new URLSearchParams(window.location.search);
        if (params.get('desktop') === '1' || params.get('embedded') === '1') return true;
    } catch {
        // Ignore URL parsing errors
    }
    return document.body.classList.contains('embedded');
}

export function createPreviewDetailController(deps: PreviewDetailDeps): PreviewDetailController {
    const { host, dom, lightbox, find, fullscreen } = deps;
    const {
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
    } = dom;

    const sessionObjectUrls = new Map<string, Set<string>>();
    const pendingDesktopDownloads = new Map<
        string,
        {
            resolve: (result: DesktopDownloadResultMessage) => void;
            reject: (error: Error) => void;
            timer: number;
        }
    >();
    const pendingDesktopExternalOpens = new Map<
        string,
        {
            resolve: (result: DesktopOpenExternalResultMessage) => void;
            reject: (error: Error) => void;
            timer: number;
        }
    >();

    let detailReturnTab: PreviewBrowserTab = 'artifacts';
    let currentFilePath = '';
    let currentFileName = '';
    let currentFileCwd: string | null = null;
    let currentDetailSessionId: string | null = null;
    let currentDetailHostId = 'local';
    let currentMetaItems: string[] = [];
    let activeImageObjectUrl: string | null = null;

    function resolveApiPath(hostId: string, path: string): string {
        return host.apiPathForHost ? host.apiPathForHost(hostId, path) : path;
    }

    function resolveHostIdForSession(sessionId: string | null): string {
        return host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? 'local';
    }
    let activeImageSessionId: string | null = null;
    let markdownRawMode = false;
    let textWrapMode = true;
    let detailSeq = 0;
    let detailAbort: AbortController | null = null;
    let copyResetTimer = 0;
    let copyBtnLabel = '复制路径';
    let uploadingImage = false;
    let downloadingPath: string | null = null;
    let downloadAllowed = false;
    let downloadReqSeq = 0;
    let openingExternalPath: string | null = null;
    let externalOpenReqSeq = 0;
    let externalEditorLabel = '系统默认应用';
    let binaryDownloadBtn: HTMLButtonElement | null = null;

    function buildFullscreenHeaderState(): PreviewFullscreenHeaderState {
        const isAnyDownloading = downloadingPath !== null;
        const isCurrentDownloading = isAnyDownloading && downloadingPath === currentFilePath;
        const canDownload = Boolean(currentFilePath) && downloadAllowed && !isAnyDownloading;
        const downloadTitle = isAnyDownloading && !isCurrentDownloading ? '已有文件正在下载，请稍候' : '下载文件到本地';
        const showExternalOpen = isDesktopGuestContext() && !host.isRemoteMode();
        const isExternalBusy = openingExternalPath !== null;
        const externalOpenDisabled = !currentFilePath || !downloadAllowed || isExternalBusy;
        const externalOpenTitle = isExternalBusy
            ? '正在外部编辑器中打开…'
            : `使用 ${externalEditorLabel} 打开`;
        return {
            fileName: currentFileName,
            filePath: isClipboardImagePath(currentFilePath) ? currentFileName : currentFilePath,
            metaItems: currentMetaItems,
            canDownload,
            downloading: isCurrentDownloading,
            downloadTitle,
            showExternalOpen,
            externalOpenDisabled,
            externalOpenBusy: isExternalBusy,
            externalOpenTitle,
            copyLabel: copyBtnLabel,
        };
    }

    function syncFullscreenHeaderIfOpen(): void {
        if (fullscreen.isOpen()) {
            fullscreen.syncHeader(buildFullscreenHeaderState());
        }
    }

    function syncExternalOpenButtons(): void {
        const showExternal = isDesktopGuestContext() && !host.isRemoteMode();
        const isBusy = openingExternalPath !== null;
        const disabled = !currentFilePath || !downloadAllowed || isBusy;
        const title = isBusy ? '正在外部编辑器中打开…' : `使用 ${externalEditorLabel} 打开`;
        if (openExternalBtn) {
            openExternalBtn.hidden = !showExternal;
            openExternalBtn.disabled = disabled;
            openExternalBtn.textContent = isBusy ? '打开中…' : '打开';
            openExternalBtn.title = title;
            openExternalBtn.setAttribute('aria-label', title);
            openExternalBtn.setAttribute('aria-busy', String(isBusy));
        }
        syncFullscreenHeaderIfOpen();
    }

    window.addEventListener('message', event => {
        const isEmbeddedFrame = window.self !== window.top;
        if (isEmbeddedFrame) {
            if (event.source !== window.parent) return;
        } else if (event.source !== window && event.source !== window.parent) {
            return;
        }
        const originAllowed = ALLOWED_DOWNLOAD_HOST_ORIGINS.has(event.origin)
            || event.origin === window.location.origin;
        if (!originAllowed) return;
        const msg = event.data as Record<string, unknown> | null | undefined;
        if (!msg || typeof msg !== 'object') return;

        if (msg.type === 'modelcat:external-editor-info') {
            if (typeof msg.editorLabel === 'string' && msg.editorLabel.trim()) {
                externalEditorLabel = msg.editorLabel.trim();
                syncExternalOpenButtons();
            }
            return;
        }

        if (msg.type === 'modelcat:open-terminal-file-external-result') {
            const reqId = msg.requestId !== undefined && msg.requestId !== null ? String(msg.requestId) : '';
            if (!reqId) return;
            const pending = pendingDesktopExternalOpens.get(reqId);
            if (!pending) return;
            pendingDesktopExternalOpens.delete(reqId);
            window.clearTimeout(pending.timer);
            if (msg.ok) {
                pending.resolve({
                    ok: true,
                    mode: typeof msg.mode === 'string' ? msg.mode : 'local',
                    editorLabel: typeof msg.editorLabel === 'string' ? msg.editorLabel : externalEditorLabel,
                    targetDisplay: typeof msg.targetDisplay === 'string' ? msg.targetDisplay : '',
                });
            } else {
                pending.reject(new Error(typeof msg.error === 'string' && msg.error ? msg.error : '外部打开失败'));
            }
            return;
        }

        if (msg.type !== 'download-terminal-file-result' || pendingDesktopDownloads.size === 0) return;
        const reqId = msg.requestId !== undefined && msg.requestId !== null ? String(msg.requestId) : '';
        if (!reqId) return;
        const pending = pendingDesktopDownloads.get(reqId);
        if (!pending) return;
        pendingDesktopDownloads.delete(reqId);
        window.clearTimeout(pending.timer);
        if (msg.ok) {
            pending.resolve({
                ok: true,
                savedPath: typeof msg.savedPath === 'string' ? msg.savedPath : '',
                fileName: typeof msg.fileName === 'string' ? msg.fileName : '',
                bytesWritten: typeof msg.bytesWritten === 'number' ? msg.bytesWritten : 0,
            });
        } else {
            pending.reject(new Error(typeof msg.error === 'string' && msg.error ? msg.error : '下载文件失败'));
        }
    });

    function syncDownloadButtons(): void {
        const isAnyDownloading = downloadingPath !== null;
        const isCurrentDownloading = isAnyDownloading && downloadingPath === currentFilePath;
        const disabled = !currentFilePath || !downloadAllowed || isAnyDownloading;
        const busyOtherTitle = isAnyDownloading && !isCurrentDownloading ? '已有文件正在下载，请稍候' : '下载文件到本地';
        if (downloadBtn) {
            downloadBtn.disabled = disabled;
            downloadBtn.textContent = isCurrentDownloading ? '下载中…' : '下载';
            downloadBtn.title = busyOtherTitle;
            downloadBtn.setAttribute('aria-busy', String(isCurrentDownloading));
        }
        if (binaryDownloadBtn && binaryDownloadBtn.isConnected) {
            binaryDownloadBtn.disabled = disabled;
            binaryDownloadBtn.textContent = isCurrentDownloading ? '下载中…' : '下载到本地';
            binaryDownloadBtn.title = busyOtherTitle;
            binaryDownloadBtn.setAttribute('aria-busy', String(isCurrentDownloading));
        }
        syncExternalOpenButtons();
    }

    function clearDownloadStatus(): void {
        if (!downloadStatusEl) return;
        downloadStatusEl.hidden = true;
        delete downloadStatusEl.dataset.tone;
        downloadStatusEl.replaceChildren();
    }

    function showDownloadStatus(opts: {
        tone: 'ok' | 'error';
        text: string;
        title?: string;
        revealPath?: string;
    }): void {
        if (!downloadStatusEl) return;
        downloadStatusEl.replaceChildren();
        downloadStatusEl.dataset.tone = opts.tone;

        const textSpan = document.createElement('span');
        textSpan.className = 'term-preview-download-status-text';
        textSpan.textContent = opts.text;
        if (opts.title) textSpan.title = opts.title;

        const controls = document.createElement('div');
        controls.className = 'term-preview-download-status-actions';

        if (opts.revealPath) {
            const revealBtn = document.createElement('button');
            revealBtn.type = 'button';
            revealBtn.className = 'quiet-button term-preview-reveal-btn';
            revealBtn.dataset.previewAction = 'reveal-in-finder';
            revealBtn.textContent = '在访达中显示';
            const targetPath = opts.revealPath;
            revealBtn.addEventListener('click', () => {
                if (window.parent && window.parent !== window) {
                    window.parent.postMessage({ type: 'reveal-local-file', path: targetPath }, '*');
                }
            });
            controls.append(revealBtn);
        }

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'quiet-button term-preview-status-dismiss';
        dismissBtn.setAttribute('aria-label', '关闭下载提示');
        dismissBtn.title = '关闭提示';
        dismissBtn.textContent = '×';
        dismissBtn.addEventListener('click', () => clearDownloadStatus());
        controls.append(dismissBtn);

        downloadStatusEl.append(textSpan, controls);
        downloadStatusEl.hidden = false;
    }

    function registerSessionObjectUrl(sessionId: string | null, url: string): void {
        if (!sessionId) return;
        let urls = sessionObjectUrls.get(sessionId);
        if (!urls) {
            urls = new Set<string>();
            sessionObjectUrls.set(sessionId, urls);
        }
        urls.add(url);
    }

    function revokeActiveImageUrl(): void {
        if (activeImageObjectUrl) {
            if (activeImageSessionId) {
                sessionObjectUrls.get(activeImageSessionId)?.delete(activeImageObjectUrl);
            }
            try {
                URL.revokeObjectURL(activeImageObjectUrl);
            } catch {
                // Ignore revoke errors
            }
            activeImageObjectUrl = null;
            activeImageSessionId = null;
        }
    }

    function revokeSessionObjectUrls(sessionId: string): void {
        const urls = sessionObjectUrls.get(sessionId);
        if (urls) {
            for (const url of urls) {
                try {
                    URL.revokeObjectURL(url);
                } catch {
                    // Ignore revoke errors
                }
                if (activeImageObjectUrl === url) {
                    activeImageObjectUrl = null;
                    activeImageSessionId = null;
                }
            }
            sessionObjectUrls.delete(sessionId);
        }
        if (activeImageSessionId === sessionId) {
            revokeActiveImageUrl();
        }
    }

    function setContentMode(mode: string | null): void {
        if (!contentEl) return;
        if (mode) {
            contentEl.dataset.contentMode = mode;
        } else {
            delete contentEl.dataset.contentMode;
        }
        delete contentEl.dataset.pannable;
        delete contentEl.dataset.panning;
    }

    function setDetailHeader(filePath: string, fileName: string, allowDownload = Boolean(filePath)): void {
        currentFilePath = filePath;
        currentFileName = fileName || basenameOf(filePath);
        downloadAllowed = Boolean(filePath) && allowDownload;
        if (filenameEl) {
            filenameEl.textContent = currentFileName;
            filenameEl.title = isClipboardImagePath(filePath) ? currentFileName : filePath;
        }
        if (backBtn) {
            backBtn.title = detailReturnTab === 'artifacts' ? '返回会话产物' : '返回工作目录';
        }
        if (copyBtn) copyBtn.disabled = !filePath;
        syncDownloadButtons();
    }

    function setMetaItems(items: string[]): void {
        currentMetaItems = items.filter(Boolean);
        if (!metaEl || !subbarEl) return;
        metaEl.replaceChildren();
        for (const text of currentMetaItems) {
            const span = document.createElement('span');
            span.className = 'term-preview-meta-item';
            span.textContent = text;
            metaEl.append(span);
        }
        subbarEl.hidden = currentMetaItems.length === 0 && (!modeActionsEl || modeActionsEl.childElementCount === 0);
        syncFullscreenHeaderIfOpen();
    }

    function appendStandardPreviewTools(opts: {
        findSupported: boolean;
        fullscreenSupported: boolean;
    }): void {
        find.setSupported(opts.findSupported);
        if (!modeActionsEl) return;

        if (opts.findSupported) {
            const findBtn = document.createElement('button');
            findBtn.type = 'button';
            findBtn.className = 'quiet-button term-preview-mode-btn';
            findBtn.dataset.previewAction = 'find';
            findBtn.textContent = '查找';
            findBtn.title = '在文件中查找 (⌘F)';
            findBtn.setAttribute('aria-pressed', String(find.isOpen()));
            findBtn.addEventListener('click', () => {
                if (find.isOpen()) {
                    find.close(true);
                } else {
                    find.open();
                }
                findBtn.setAttribute('aria-pressed', String(find.isOpen()));
            });
            modeActionsEl.append(findBtn);
        }

        if (opts.fullscreenSupported) {
            const fsBtn = document.createElement('button');
            fsBtn.type = 'button';
            fsBtn.className = 'quiet-button term-preview-mode-btn';
            fsBtn.dataset.previewAction = 'file-fullscreen';
            fsBtn.textContent = '全屏';
            fsBtn.title = '全屏查看文件';
            fsBtn.addEventListener('click', () => {
                fullscreen.open(buildFullscreenHeaderState());
            });
            modeActionsEl.append(fsBtn);
        }

        find.refresh();
    }

    function resetDetailState(nextHostId?: string): void {
        fullscreen.close(false);
        find.reset();
        find.setSupported(false);
        lightbox.close(false);
        detailAbort?.abort();
        detailSeq += 1;
        revokeActiveImageUrl();
        currentDetailSessionId = null;
        currentDetailHostId = nextHostId || host.getFocusedSessionHostId?.() || 'local';
        currentFileCwd = null;
        binaryDownloadBtn = null;
        clearDownloadStatus();
        setDetailHeader('', '', false);
        setContentMode(null);
        if (contentEl) contentEl.replaceChildren();
        if (modeActionsEl) modeActionsEl.replaceChildren();
        setMetaItems([]);
        deps.setViewMode('browser');
    }

    function renderImagePreview(
        filePath: string,
        fileName: string,
        size: number,
        blob: Blob,
        sessionId: string | null = currentDetailSessionId
    ): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        fullscreen.close(false);
        find.reset();
        find.setSupported(false);
        revokeActiveImageUrl();
        const objUrl = URL.createObjectURL(blob);
        activeImageObjectUrl = objUrl;
        activeImageSessionId = sessionId;
        registerSessionObjectUrl(sessionId, objUrl);

        setDetailHeader(filePath, fileName);
        modeActionsEl.replaceChildren();
        setContentMode('image-fit');

        const fullscreenBtn = document.createElement('button');
        fullscreenBtn.type = 'button';
        fullscreenBtn.className = 'quiet-button term-preview-mode-btn';
        fullscreenBtn.dataset.previewAction = 'fullscreen';
        fullscreenBtn.textContent = '全屏预览';
        fullscreenBtn.title = '全屏预览图片（也可双击图片）';
        modeActionsEl.append(fullscreenBtn);

        const canvas = document.createElement('div');
        canvas.className = 'term-preview-image-canvas';
        canvas.dataset.zoom = 'fit';

        const img = document.createElement('img');
        img.className = 'term-preview-img';
        img.alt = fileName;
        img.title = '双击全屏预览';
        img.decoding = 'async';
        img.draggable = false;
        img.src = objUrl;

        const openCurrentInLightbox = (): void => {
            lightbox.open(objUrl, fileName, img.naturalWidth, img.naturalHeight);
        };

        const markLoaded = (): void => {
            requestAnimationFrame(() => {
                img.classList.add('is-loaded');
            });
        };

        fullscreenBtn.addEventListener('click', openCurrentInLightbox);
        img.addEventListener('dblclick', (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            openCurrentInLightbox();
        });
        img.addEventListener('load', () => {
            markLoaded();
            const w = img.naturalWidth;
            const h = img.naturalHeight;
            const metaItems: string[] = [];
            if (w > 0 && h > 0) {
                metaItems.push(`${w} × ${h}`);
                deps.updateArtifactDimensions(sessionId, filePath, w, h);
            }
            if (size > 0) metaItems.push(formatFileSize(size));
            setMetaItems(metaItems);
        });
        img.addEventListener('error', () => {
            img.classList.add('is-loaded');
            setMetaItems(size > 0 ? [formatFileSize(size)] : []);
        });

        setMetaItems(size > 0 ? [formatFileSize(size)] : []);
        subbarEl.hidden = false;
        canvas.append(img);
        contentEl.replaceChildren(canvas);
        if (img.complete && img.naturalWidth > 0) {
            markLoaded();
        }
    }

    function renderMarkdownPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        markdownRawMode = false;
        setContentMode(null);
        setDetailHeader(data.path, data.name);

        const metaItems = ['Markdown', formatFileSize(data.size)];
        if (data.truncated) metaItems.push('已截断');
        setMetaItems(metaItems);
        subbarEl.hidden = false;

        const baseDir = dirnameOf(data.path);
        const renderBody = (): void => {
            modeActionsEl.replaceChildren();
            contentEl.replaceChildren();
            if (data.truncated) {
                const notice = document.createElement('div');
                notice.className = 'term-preview-truncated';
                notice.textContent = '文件超过 512 KiB，仅展示前 512 KiB 内容';
                contentEl.append(notice);
            }

            const toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'quiet-button term-preview-mode-btn';
            toggleBtn.textContent = markdownRawMode ? '预览' : '原文';
            toggleBtn.setAttribute('aria-pressed', String(markdownRawMode));
            toggleBtn.addEventListener('click', () => {
                markdownRawMode = !markdownRawMode;
                renderBody();
            });

            if (markdownRawMode) {
                const highlighted = renderHighlightedCodeView(data.content ?? '', {
                    filename: data.name || data.path,
                    langHint: 'markdown',
                    wrap: textWrapMode,
                });
                const wrapBtn = document.createElement('button');
                wrapBtn.type = 'button';
                wrapBtn.className = 'quiet-button term-preview-mode-btn';
                const syncWrap = (): void => {
                    highlighted.el.dataset.wrap = String(textWrapMode);
                    wrapBtn.textContent = textWrapMode ? '取消换行' : '自动换行';
                    wrapBtn.setAttribute('aria-pressed', String(textWrapMode));
                };
                wrapBtn.addEventListener('click', () => {
                    textWrapMode = !textWrapMode;
                    syncWrap();
                });
                syncWrap();
                modeActionsEl.append(wrapBtn, toggleBtn);
                contentEl.append(highlighted.el);
            } else {
                modeActionsEl.append(toggleBtn);
                const article = document.createElement('article');
                article.className = 'term-preview-markdown';
                article.append(
                    renderSafeMarkdown(data.content ?? '', relPath => {
                        void loadFilePreview(relPath, baseDir, {
                            sessionId: currentDetailSessionId ?? host.getFocusedSessionId(),
                            returnTab: detailReturnTab,
                            recordArtifact: false,
                        });
                    })
                );
                contentEl.append(article);
            }
            appendStandardPreviewTools({ findSupported: true, fullscreenSupported: true });
        };

        renderBody();
    }

    function renderTextPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        setContentMode(null);
        setDetailHeader(data.path, data.name);
        modeActionsEl.replaceChildren();

        const highlighted = renderHighlightedCodeView(data.content ?? '', {
            filename: data.name || data.path,
            langHint: data.lang ?? null,
            wrap: textWrapMode,
        });

        const wrapBtn = document.createElement('button');
        wrapBtn.type = 'button';
        wrapBtn.className = 'quiet-button term-preview-mode-btn';
        modeActionsEl.append(wrapBtn);

        const ext = extensionOf(data.name).toUpperCase();
        const metaItems: string[] = [];
        if (highlighted.language) {
            metaItems.push(highlighted.language.label);
        } else if (ext) {
            metaItems.push(ext);
        }
        metaItems.push(`${highlighted.lineCount} 行`);
        metaItems.push(formatFileSize(data.size));
        if (data.truncated) metaItems.push('已截断');
        setMetaItems(metaItems);
        subbarEl.hidden = false;

        contentEl.replaceChildren();
        if (data.truncated) {
            const notice = document.createElement('div');
            notice.className = 'term-preview-truncated';
            notice.textContent = '文件超过 512 KiB，仅展示前 512 KiB 内容';
            contentEl.append(notice);
        }

        contentEl.append(highlighted.el);

        const syncWrap = (): void => {
            highlighted.el.dataset.wrap = String(textWrapMode);
            wrapBtn.textContent = textWrapMode ? '取消换行' : '自动换行';
            wrapBtn.setAttribute('aria-pressed', String(textWrapMode));
        };
        wrapBtn.addEventListener('click', () => {
            textWrapMode = !textWrapMode;
            syncWrap();
        });
        syncWrap();
        appendStandardPreviewTools({ findSupported: true, fullscreenSupported: true });
    }

    function renderBinaryPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        fullscreen.close(false);
        find.reset();
        find.setSupported(false);
        setContentMode(null);
        setDetailHeader(data.path, data.name, true);
        modeActionsEl.replaceChildren();
        setMetaItems(['二进制文件', formatFileSize(data.size)]);
        subbarEl.hidden = false;

        const card = document.createElement('div');
        card.className = 'term-preview-binary-card';

        const iconWrap = document.createElement('div');
        iconWrap.className = 'term-preview-binary-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        window.modelcatVisuals?.setIcon?.(iconWrap, 'file');

        const title = document.createElement('p');
        title.className = 'term-preview-binary-title';
        title.textContent = data.name;

        const desc = document.createElement('p');
        desc.className = 'term-preview-binary-desc';
        desc.textContent = '暂不支持直接预览此二进制文件';

        const actions = document.createElement('div');
        actions.className = 'term-preview-binary-actions';

        const downloadAction = document.createElement('button');
        downloadAction.type = 'button';
        downloadAction.className = 'quiet-button term-preview-action-btn term-preview-download-primary-btn';
        downloadAction.dataset.previewAction = 'download';
        downloadAction.textContent = downloadingPath === data.path ? '下载中…' : '下载到本地';
        downloadAction.disabled = downloadingPath !== null;
        downloadAction.addEventListener('click', () => void downloadCurrentFile());
        binaryDownloadBtn = downloadAction;

        const insertAction = document.createElement('button');
        insertAction.type = 'button';
        insertAction.className = 'quiet-button term-preview-action-btn';
        insertAction.textContent = '插入路径';
        insertAction.addEventListener('click', () => insertCurrentPath());

        const copyAction = document.createElement('button');
        copyAction.type = 'button';
        copyAction.className = 'quiet-button term-preview-action-btn';
        copyAction.textContent = '复制路径';
        copyAction.addEventListener('click', () => void copyCurrentPath());

        actions.append(downloadAction, insertAction, copyAction);
        card.append(iconWrap, title, desc, actions);
        contentEl.replaceChildren(card);
        syncDownloadButtons();
    }

    async function loadFilePreview(
        rawPath: string,
        baseCwd?: string | null,
        opts?: OpenFilePreviewOptions
    ): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode()) return;

        const cleanPath = sanitizePreviewFilePath(rawPath);
        if (!cleanPath) return;

        const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
        const targetHostId = resolveHostIdForSession(sessionId);
        const isClip = isClipboardImagePath(cleanPath);
        detailReturnTab = isClip ? 'artifacts' : (opts?.returnTab ?? 'artifacts');
        currentDetailSessionId = sessionId;
        currentDetailHostId = targetHostId;

        if (opts?.recordArtifact !== false && sessionId && detailReturnTab === 'artifacts') {
            deps.upsertSessionArtifact(sessionId, {
                path: cleanPath,
                baseCwd: baseCwd ?? host.getFocusedSessionCwd(),
                source: isClip ? 'pasted' : 'output',
            });
        }

        if (!deps.getDrawerOpen()) {
            deps.openDrawerForDetail(false);
        }
        deps.setViewMode('detail');
        find.reset();
        find.setSupported(false);
        revokeActiveImageUrl();
        detailAbort?.abort();
        const controller = new AbortController();
        detailAbort = controller;
        const seq = ++detailSeq;

        setContentMode(null);
        binaryDownloadBtn = null;
        clearDownloadStatus();
        const cwd = baseCwd ?? host.getFocusedSessionCwd() ?? deps.getCurrentDir();
        currentFileCwd = cwd || null;
        setDetailHeader(cleanPath, basenameOf(cleanPath), false);
        if (modeActionsEl) modeActionsEl.replaceChildren();
        setMetaItems([]);
        if (subbarEl) subbarEl.hidden = true;
        if (contentEl) {
            const loading = document.createElement('div');
            loading.className = 'term-preview-state';
            loading.textContent = '正在加载预览…';
            contentEl.replaceChildren(loading);
        }

        const qs = new URLSearchParams();
        qs.set('path', cleanPath);
        if (cwd) qs.set('cwd', cwd);

        try {
            const payload = await api<LoadedPreviewPayload>(
                resolveApiPath(targetHostId, `/api/terminal/file-content?${qs.toString()}`),
                undefined,
                controller.signal,
                async (response: Response): Promise<LoadedPreviewPayload> => {
                    const contentType = (response.headers.get('content-type') || '').toLowerCase();
                    if (contentType.startsWith('image/')) {
                        const blob = await response.blob();
                        const rawHeaderPath = response.headers.get('x-modelcat-file-path') || '';
                        let resolvedPath = cleanPath;
                        if (rawHeaderPath) {
                            try {
                                resolvedPath = decodeURIComponent(rawHeaderPath);
                            } catch {
                                resolvedPath = rawHeaderPath;
                            }
                        }
                        const headerSize = Number(response.headers.get('x-modelcat-file-size') || '');
                        const size = Number.isFinite(headerSize) && headerSize >= 0 ? headerSize : blob.size;
                        return {
                            mode: 'image',
                            path: resolvedPath,
                            name: basenameOf(resolvedPath),
                            size,
                            mime: contentType,
                            blob,
                        };
                    }
                    const jsonData = (await response.json()) as TerminalFileJsonResponse;
                    return { mode: 'json', data: jsonData };
                }
            );

            if (seq !== detailSeq) return;

            if (payload.mode === 'image') {
                if (isClipboardImagePath(payload.path)) {
                    detailReturnTab = 'artifacts';
                }
                renderImagePreview(payload.path, payload.name, payload.size, payload.blob, sessionId);
            } else if (payload.data.kind === 'markdown') {
                renderMarkdownPreview(payload.data);
            } else if (payload.data.kind === 'text') {
                const richKind = detectRichPreviewKind(payload.data.name || payload.data.path);
                if (richKind && contentEl && modeActionsEl && subbarEl) {
                    setDetailHeader(payload.data.path, payload.data.name);
                    const richCtx = {
                        contentEl,
                        modeActionsEl,
                        subbarEl,
                        setContentMode,
                        setMetaItems,
                        formatFileSize,
                        copyText: copyTextFallback,
                        notify: host.notify,
                        getTextWrapMode: () => textWrapMode,
                        setTextWrapMode: (next: boolean) => {
                            textWrapMode = next;
                        },
                        onBodyRendered: (renderOpts: { findSupported: boolean; fullscreenSupported: boolean }) => {
                            appendStandardPreviewTools(renderOpts);
                        },
                    };
                    if (richKind === 'html') {
                        renderHtmlRichPreview(payload.data, richCtx);
                    } else {
                        renderJsonRichPreview(payload.data, richKind, richCtx);
                    }
                } else {
                    renderTextPreview(payload.data);
                }
            } else {
                renderBinaryPreview(payload.data);
            }
        } catch (err: unknown) {
            if (seq !== detailSeq || isAbortError(err)) return;
            const errStatus = typeof err === 'object' && err !== null && 'status' in err
                ? Number((err as { status?: unknown }).status)
                : 0;
            // If preview failed only because an image exceeded the 20 MiB preview limit (413),
            // keep Download enabled so the user can still download the file directly.
            downloadAllowed = errStatus === 413;
            syncDownloadButtons();
            if (contentEl) {
                const errBox = document.createElement('div');
                errBox.className = 'term-preview-state term-preview-state-error';
                const msg = document.createElement('p');
                msg.textContent = errorMessageOf(err);
                const back = document.createElement('button');
                back.type = 'button';
                back.className = 'quiet-button term-preview-retry-btn';
                back.textContent = '返回列表';
                back.addEventListener('click', () => returnToBrowser());
                errBox.append(msg, back);
                contentEl.replaceChildren(errBox);
            }
        }
    }

    function returnToBrowser(): void {
        fullscreen.close(false);
        find.reset();
        find.setSupported(false);
        detailAbort?.abort();
        clearDownloadStatus();
        deps.setViewMode('browser');
        deps.setBrowserTab(detailReturnTab);
    }

    async function openCurrentFileExternal(): Promise<void> {
        if (
            !isDesktopGuestContext()
            || !currentFilePath
            || !downloadAllowed
            || openingExternalPath !== null
            || host.isRemoteMode()
        ) {
            return;
        }
        const targetPath = currentFilePath;
        const targetName = currentFileName || basenameOf(targetPath);
        const targetCwd = currentFileCwd;
        const targetHostId = currentDetailHostId || resolveHostIdForSession(currentDetailSessionId);
        openingExternalPath = targetPath;
        syncExternalOpenButtons();

        try {
            const requestId = `ext-${++externalOpenReqSeq}-${Date.now()}`;
            const result = await new Promise<DesktopOpenExternalResultMessage>((resolve, reject) => {
                const timer = window.setTimeout(() => {
                    pendingDesktopExternalOpens.delete(requestId);
                    reject(new Error('打开外部编辑器超时，请稍后重试'));
                }, DESKTOP_EXTERNAL_OPEN_TIMEOUT_MS);
                pendingDesktopExternalOpens.set(requestId, { resolve, reject, timer });
                window.parent.postMessage(
                    {
                        type: 'modelcat:open-terminal-file-external',
                        requestId,
                        path: targetPath,
                        cwd: targetCwd,
                        hostId: targetHostId,
                    },
                    '*'
                );
            });
            const label = result.editorLabel || externalEditorLabel;
            if (result.mode === 'remote_ssh') {
                host.notify(`已通过 ${label} (Remote-SSH) 打开 ${targetName}`);
            } else if (result.mode === 'local_copy') {
                host.notify(`已下载临时副本并通过 ${label} 打开 ${targetName}`);
            } else {
                host.notify(`已通过 ${label} 打开 ${targetName}`);
            }
        } catch (err: unknown) {
            host.notify(`外部打开失败：${errorMessageOf(err)}`, 'error');
        } finally {
            openingExternalPath = null;
            syncExternalOpenButtons();
        }
    }

    async function downloadCurrentFile(): Promise<void> {
        if (!currentFilePath || !downloadAllowed || downloadingPath !== null || host.isRemoteMode()) return;
        const targetPath = currentFilePath;
        const targetName = currentFileName || basenameOf(targetPath) || 'download';
        const targetCwd = currentFileCwd;
        const targetHostId = currentDetailHostId || resolveHostIdForSession(currentDetailSessionId);
        downloadingPath = targetPath;
        clearDownloadStatus();
        syncDownloadButtons();

        try {
            if (isDesktopGuestContext()) {
                const requestId = `dl-${++downloadReqSeq}-${Date.now()}`;
                const result = await new Promise<DesktopDownloadResultMessage>((resolve, reject) => {
                    const timer = window.setTimeout(() => {
                        pendingDesktopDownloads.delete(requestId);
                        reject(new Error('下载超时，请稍后重试'));
                    }, DESKTOP_DOWNLOAD_TIMEOUT_MS);
                    pendingDesktopDownloads.set(requestId, { resolve, reject, timer });
                    window.parent.postMessage(
                        {
                            type: 'download-terminal-file',
                            requestId,
                            hostId: targetHostId,
                            path: targetPath,
                            cwd: targetCwd,
                            suggestedName: targetName,
                        },
                        '*'
                    );
                });
                const actualName = result.fileName || basenameOf(result.savedPath || '') || targetName;
                if (currentFilePath === targetPath) {
                    showDownloadStatus({
                        tone: 'ok',
                        text: `已下载到 ${actualName}`,
                        title: result.savedPath || actualName,
                        revealPath: result.savedPath || undefined,
                    });
                } else {
                    host.notify(`已下载到 ${actualName}`);
                }
                return;
            }

            const api = host.getApi();
            if (!api) {
                throw new Error('当前无法连接工作区下载服务');
            }
            const qs = new URLSearchParams();
            qs.set('path', targetPath);
            if (targetCwd) qs.set('cwd', targetCwd);
            const blob = await api<Blob>(
                resolveApiPath(targetHostId, `/api/terminal/files/download?${qs.toString()}`),
                undefined,
                undefined,
                async (response: Response) => response.blob()
            );
            const objUrl = URL.createObjectURL(blob);
            try {
                const anchor = document.createElement('a');
                anchor.href = objUrl;
                anchor.download = targetName;
                anchor.rel = 'noopener';
                anchor.style.display = 'none';
                document.body.append(anchor);
                anchor.click();
                anchor.remove();
            } finally {
                window.setTimeout(() => {
                    try {
                        URL.revokeObjectURL(objUrl);
                    } catch {
                        // Ignore revoke errors
                    }
                }, 30_000);
            }
            if (currentFilePath === targetPath) {
                showDownloadStatus({
                    tone: 'ok',
                    text: `已下载到 ${targetName}`,
                    title: targetName,
                });
            } else {
                host.notify(`已下载到 ${targetName}`);
            }
        } catch (err: unknown) {
            const msg = errorMessageOf(err);
            if (currentFilePath === targetPath) {
                showDownloadStatus({
                    tone: 'error',
                    text: `下载失败：${msg}`,
                });
            } else {
                host.notify(`下载失败：${msg}`, 'error');
            }
        } finally {
            downloadingPath = null;
            syncDownloadButtons();
        }
    }

    function insertCurrentPath(): void {
        if (!currentFilePath) return;
        deps.insertPathToFocusedTerminal(currentFilePath);
    }

    async function copyCurrentPath(): Promise<void> {
        if (!currentFilePath) return;
        try {
            await copyTextFallback(currentFilePath);
            window.clearTimeout(copyResetTimer);
            copyBtnLabel = '已复制';
            if (copyBtn) copyBtn.textContent = '已复制';
            syncFullscreenHeaderIfOpen();
            copyResetTimer = window.setTimeout(() => {
                copyBtnLabel = '复制路径';
                if (copyBtn) copyBtn.textContent = '复制';
                syncFullscreenHeaderIfOpen();
            }, 1600);
            host.notify('已复制文件路径');
        } catch {
            host.notify('复制文件路径失败', 'error');
        }
    }

    function showLocalImagePreview(
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        opts?: { sessionId?: string | null; pinBottom?: boolean }
    ): void {
        detailAbort?.abort();
        detailSeq += 1;
        detailReturnTab = 'artifacts';
        const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
        currentDetailSessionId = sessionId;
        currentDetailHostId = resolveHostIdForSession(sessionId);
        const pinBottom = Boolean(opts?.pinBottom);

        if (!deps.getDrawerOpen()) {
            deps.openDrawerForDetail(pinBottom);
        } else if (pinBottom) {
            host.scrollFocusedToBottom();
            requestAnimationFrame(() => {
                host.scrollFocusedToBottom();
            });
        }
        deps.setViewMode('detail');
        binaryDownloadBtn = null;
        currentFileCwd = null;
        clearDownloadStatus();
        renderImagePreview(
            saved.path,
            saved.name || basenameOf(saved.path),
            Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size,
            blob,
            sessionId
        );
    }

    const MAX_CLIPBOARD_UPLOAD_QUEUE = 8;
    const clipboardUploadQueue: Array<{
        file: File;
        sessionId: string | null;
        sessionCwd: string | null;
        resolve: () => void;
    }> = [];

    async function processClipboardImageUpload(
        file: File,
        targetSessionId: string | null,
        targetSessionCwd: string | null
    ): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode() || !host.hasSessions()) return;
        const nativeNoDrawerAtStart = Boolean(host.isNativeRendererActive?.() && !deps.getDrawerOpen());
        if (!nativeNoDrawerAtStart) {
            deps.refocusTerminalIfAppropriate();
        }
        try {
            const rawMime = (file.type || '').trim().toLowerCase();
            const uploadBody: Blob = (rawMime.startsWith('image/') || rawMime === 'application/octet-stream')
                ? file
                : file.slice(0, file.size, 'application/octet-stream');
            const targetHostId = resolveHostIdForSession(targetSessionId);
            const saved = await api<TerminalClipboardImageResponse>(
                resolveApiPath(targetHostId, '/api/terminal/clipboard-image'),
                uploadBody
            );
            if (saved.path) {
                const escaped = shellEscapePath(saved.path);
                const finalSize = Number.isFinite(saved.size) && saved.size > 0 ? saved.size : file.size;
                if (targetSessionId) {
                    deps.upsertSessionArtifact(targetSessionId, {
                        path: saved.path,
                        baseCwd: targetSessionCwd,
                        name: saved.name || basenameOf(saved.path),
                        source: 'pasted',
                        size: finalSize,
                        previewBlob: file,
                    });
                }
                const stillFocusedOnTarget = !targetSessionId || host.getFocusedSessionId() === targetSessionId;
                if (!stillFocusedOnTarget) {
                    // User switched to another session while upload was in flight: keep the saved
                    // artifact on the originating session without injecting into the wrong tab or
                    // showing a ghost paste-peek for a hidden session.
                    host.notify('截图已保存至原会话产物栏');
                    return;
                }
                const pastedText = `${escaped} `;
                if (host.pasteTextToFocused) {
                    host.pasteTextToFocused(pastedText);
                } else {
                    host.insertInputToFocused(pastedText);
                }
                const drawerOpenNow = deps.getDrawerOpen();
                const nativeNoDrawerNow = Boolean(host.isNativeRendererActive?.() && !drawerOpenNow);
                if (!nativeNoDrawerNow) {
                    host.scrollFocusedToBottom();
                    deps.refocusTerminalIfAppropriate();
                }
                host.notify('已保存截图并填入路径');
                if (drawerOpenNow) {
                    showLocalImagePreview(saved, file, { sessionId: targetSessionId, pinBottom: true });
                } else {
                    deps.showPastePeek(saved, file, targetSessionId);
                }
                if (!nativeNoDrawerNow) {
                    host.scrollFocusedToBottom();
                    deps.refocusTerminalIfAppropriate();
                    requestAnimationFrame(() => {
                        host.scrollFocusedToBottom();
                        deps.refocusTerminalIfAppropriate();
                        requestAnimationFrame(() => {
                            host.scrollFocusedToBottom();
                            deps.refocusTerminalIfAppropriate();
                        });
                    });
                }
            }
        } catch (err: unknown) {
            host.notify(`保存截图失败：${errorMessageOf(err)}`, 'error');
        }
    }

    async function handleClipboardImageFile(
        file: File,
        opts?: { sessionId?: string | null }
    ): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode() || !host.hasSessions()) return;
        if (file.size <= 0) {
            host.notify('剪贴板图片内容为空', 'error');
            deps.refocusTerminalIfAppropriate();
            return;
        }
        if (file.size > MAX_CLIPBOARD_IMAGE_BYTES) {
            host.notify('图片超过 15 MiB 限制，无法粘贴保存', 'error');
            deps.refocusTerminalIfAppropriate();
            return;
        }
        const originSessionId = opts?.sessionId ?? host.getFocusedSessionId();
        const originSessionCwd = host.getFocusedSessionCwd();
        if (uploadingImage) {
            if (clipboardUploadQueue.length >= MAX_CLIPBOARD_UPLOAD_QUEUE) {
                host.notify('待上传图片队列已满，请稍后再粘贴', 'error');
                deps.refocusTerminalIfAppropriate();
                return;
            }
            return new Promise<void>(resolve => {
                clipboardUploadQueue.push({
                    file,
                    sessionId: originSessionId,
                    sessionCwd: originSessionCwd,
                    resolve,
                });
            });
        }
        uploadingImage = true;
        try {
            await processClipboardImageUpload(file, originSessionId, originSessionCwd);
            while (clipboardUploadQueue.length > 0) {
                const next = clipboardUploadQueue.shift()!;
                try {
                    await processClipboardImageUpload(next.file, next.sessionId, next.sessionCwd);
                } finally {
                    next.resolve();
                }
            }
        } finally {
            uploadingImage = false;
            if (!(host.isNativeRendererActive?.() && !deps.getDrawerOpen())) {
                deps.refocusTerminalIfAppropriate();
            }
        }
    }

    return {
        getCurrentFilePath: () => currentFilePath,
        getCurrentDetailSessionId: () => currentDetailSessionId,
        setDetailReturnTab: (tab: PreviewBrowserTab) => {
            detailReturnTab = tab;
        },
        setContentMode,
        revokeActiveImageUrl,
        revokeSessionObjectUrls,
        resetDetailState,
        abortDetailLoad: () => {
            detailAbort?.abort();
        },
        loadFilePreview,
        showLocalImagePreview,
        handleClipboardImageFile,
        returnToBrowser,
        openCurrentFileExternal,
        downloadCurrentFile,
        insertCurrentPath,
        copyCurrentPath,
    };
}
