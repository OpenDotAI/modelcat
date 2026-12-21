import {
    ARTIFACT_STAT_DEBOUNCE_MS,
    ARTIFACT_STAT_MAX_BATCH,
    basenameOf,
    detectTerminalFilePaths,
    errorMessageOf,
    formatArtifactLocation,
    formatFileSize,
    iconNameForKind,
    isAbortError,
    isClipboardImagePath,
    isNoisyOutputArtifactPath,
    kindForPath,
    MAX_ARTIFACTS_PER_SESSION,
    normalizePosixPath,
    resolveArtifactPath,
    sanitizePreviewFilePath,
    shortenHomeForDisplay,
    type PreviewBrowserTab,
    type PreviewFileKind,
    type ServerSessionArtifactRecord,
    type SessionArtifactItem,
    type SessionArtifactSource,
    type TerminalFileEntry,
    type TerminalFilesListResponse,
    type TerminalFilesStatResponse,
    type TerminalPreviewHost,
    type TerminalSessionArtifactsResponse,
} from './paths';

export interface PreviewArtifactsDom {
    browserViewEl: HTMLDivElement | null;
    artifactsTabBtn: HTMLButtonElement | null;
    artifactsCountEl: HTMLSpanElement | null;
    workspaceTabBtn: HTMLButtonElement | null;
    workspaceBarEl: HTMLDivElement | null;
    upBtn: HTMLButtonElement | null;
    homeBtn: HTMLButtonElement | null;
    refreshBtn: HTMLButtonElement | null;
    dirEl: HTMLElement | null;
    filterAllBtn: HTMLButtonElement | null;
    filterImagesBtn: HTMLButtonElement | null;
    searchInput: HTMLInputElement | null;
    listEl: HTMLDivElement | null;
}

export interface PreviewArtifactsDeps {
    host: TerminalPreviewHost;
    dom: PreviewArtifactsDom;
    isDrawerOpen: () => boolean;
    getViewMode: () => 'browser' | 'detail';
    insertPathToFocusedTerminal: (filePath: string) => void;
    openArtifactDetail: (item: SessionArtifactItem, focusedSessionId: string | null) => void;
    openWorkspaceFileDetail: (filePath: string, currentDir: string) => void;
}

export interface PreviewArtifactsController {
    getCurrentDir: () => string;
    syncBrowserModeUi: () => void;
    syncArtifactsCountBadge: () => void;
    setBrowserTab: (next: PreviewBrowserTab, opts?: { forceLoadWorkspace?: boolean }) => void;
    renderArtifactsList: () => void;
    renderWorkspaceList: () => void;
    loadDirectory: (targetDir: string) => Promise<void>;
    abortBrowserLoad: () => void;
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
    recordTerminalOutputLine: (sessionId: string, strippedLine: string, cwd: string | null) => void;
    syncServerArtifacts: (sessionId?: string | null) => Promise<void>;
    onNativeSessionActivity: (sessionId?: string | null) => void;
    onFocusedSessionChanged: (cwd: string | null, hostChanged?: boolean) => void;
    resetDirectoryForHostChange: () => void;
    onSessionClosed: (sessionId: string) => void;
    refreshForDrawerOpen: (wasOpen: boolean, forceRefresh?: boolean) => void;
    refreshOnHasSessions: () => void;
}

interface PendingArtifactBatch {
    cwd: string | null;
    paths: Set<string>;
    timer: number;
}

function formatDirectoryPathTail(fullPath: string, maxChars = 40): string {
    const display = shortenHomeForDisplay(fullPath.trim());
    if (!display || display.length <= maxChars) return display;
    const parts = display.split('/').filter(Boolean);
    if (parts.length <= 1) {
        return `…${display.slice(-(maxChars - 1))}`;
    }
    const kept: string[] = [];
    let length = 2; // leading "…/"
    for (let idx = parts.length - 1; idx >= 0; idx--) {
        const seg = parts[idx];
        const nextLen = length + seg.length + (kept.length > 0 ? 1 : 0);
        if (kept.length >= 2 && nextLen > maxChars) {
            break;
        }
        kept.unshift(seg);
        length = nextLen;
        if (kept.length >= 2 && length >= maxChars - 6) {
            break;
        }
    }
    if (kept.length === parts.length) return display;
    const tail = `…/${kept.join('/')}`;
    if (tail.length > maxChars && kept.length > 1) {
        const last = kept[kept.length - 1];
        const oneSeg = `…/${last}`;
        return oneSeg.length <= maxChars ? oneSeg : `…/${last.slice(-(maxChars - 3))}`;
    }
    return tail;
}

export function createPreviewArtifactsController(deps: PreviewArtifactsDeps): PreviewArtifactsController {
    const {
        host,
        dom,
        isDrawerOpen,
        getViewMode,
        insertPathToFocusedTerminal,
        openArtifactDetail,
        openWorkspaceFileDetail,
    } = deps;
    const {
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
    } = dom;

    let browserTab: PreviewBrowserTab = 'artifacts';
    let filterMode: 'all' | 'images' = 'all';
    let followSessionCwd = true;
    let currentDir = '';
    let currentDirHostId = host.getFocusedSessionHostId?.() || 'local';
    let parentDir: string | null = null;
    let dirEntries: TerminalFileEntry[] = [];
    let browserLoading = false;
    let browserError = '';
    let browserSeq = 0;
    let browserAbort: AbortController | null = null;
    let artifactsSeq = 0;
    let artifactsAbort: AbortController | null = null;
    let nativeActivityRefreshTimer = 0;

    function resolveApiPath(hostId: string, path: string): string {
        return host.apiPathForHost ? host.apiPathForHost(hostId, path) : path;
    }

    function hostIdForSession(sessionId: string | null): string {
        return host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? 'local';
    }

    function remoteSessionIdFor(sessionId: string): string {
        return host.getRemoteSessionId?.(sessionId) || sessionId;
    }

    const sessionArtifacts = new Map<string, SessionArtifactItem[]>();
    const pendingArtifactBatches = new Map<string, PendingArtifactBatch>();
    const closedSessionIds = new Set<string>();

    function clearNativeActivityRefreshTimer(): void {
        if (nativeActivityRefreshTimer) {
            window.clearTimeout(nativeActivityRefreshTimer);
            nativeActivityRefreshTimer = 0;
        }
    }

    function abortArtifactsSync(): void {
        clearNativeActivityRefreshTimer();
        artifactsAbort?.abort();
        artifactsAbort = null;
        artifactsSeq += 1;
    }

    function normalizeServerArtifactKind(rawKind: unknown, resolvedPath: string): PreviewFileKind {
        if (rawKind === 'image' || rawKind === 'markdown' || rawKind === 'text' || rawKind === 'binary') {
            return rawKind;
        }
        return kindForPath(resolvedPath);
    }

    function mergeServerArtifacts(
        sessionId: string,
        records: readonly ServerSessionArtifactRecord[],
        serverCwd: string | null
    ): void {
        if (!sessionId || closedSessionIds.has(sessionId)) return;
        const existing = sessionArtifacts.get(sessionId) ?? [];
        const pastedItems: SessionArtifactItem[] = [];
        const existingOutputById = new Map<string, SessionArtifactItem>();
        const pastedIds = new Set<string>();
        const pastedNames = new Set<string>();

        for (const item of existing) {
            if (item.source === 'pasted') {
                pastedItems.push(item);
                pastedIds.add(item.id);
                pastedNames.add(item.name);
            } else {
                existingOutputById.set(item.id, item);
            }
        }

        const now = Date.now();
        const serverOutputItems: SessionArtifactItem[] = [];
        const seenOutputIds = new Set<string>();

        for (let idx = 0; idx < records.length; idx++) {
            const rec = records[idx];
            if (!rec || typeof rec.path !== 'string') continue;
            const cleanRaw = sanitizePreviewFilePath(rec.path);
            if (!cleanRaw) continue;
            const baseCwd = (typeof rec.base_cwd === 'string' && rec.base_cwd.trim())
                ? rec.base_cwd.trim()
                : (serverCwd || host.getFocusedSessionCwd() || null);
            const resolvedPath = resolveArtifactPath(cleanRaw, baseCwd);
            if (!resolvedPath || isNoisyOutputArtifactPath(resolvedPath)) continue;

            const name = (typeof rec.name === 'string' && rec.name.trim())
                ? rec.name.trim()
                : basenameOf(resolvedPath);
            const isClip = isClipboardImagePath(resolvedPath);
            const isBare = !cleanRaw.includes('/');

            // Keep existing pasted artifacts (with previewBlob & dimensions) intact and never duplicate them.
            if (
                pastedIds.has(resolvedPath)
                || (isClip && pastedNames.has(name))
                || (isBare && pastedNames.has(name))
            ) {
                continue;
            }
            if (seenOutputIds.has(resolvedPath)) continue;
            seenOutputIds.add(resolvedPath);

            const prev = existingOutputById.get(resolvedPath);
            serverOutputItems.push({
                id: resolvedPath,
                path: resolvedPath,
                baseCwd: baseCwd ?? prev?.baseCwd ?? null,
                name: name || prev?.name || basenameOf(resolvedPath),
                kind: normalizeServerArtifactKind(rec.kind, resolvedPath),
                source: isClip ? 'pasted' : 'output',
                size: prev?.size,
                width: prev?.width,
                height: prev?.height,
                previewBlob: prev?.previewBlob,
                createdAt: prev?.createdAt ?? Math.max(1, now - idx),
            });
        }

        const remainingLocalOutputs: SessionArtifactItem[] = [];
        for (const item of existing) {
            if (item.source === 'pasted') continue;
            if (seenOutputIds.has(item.id)) continue;
            remainingLocalOutputs.push(item);
        }

        const merged = [...pastedItems, ...serverOutputItems, ...remainingLocalOutputs];
        while (merged.length > MAX_ARTIFACTS_PER_SESSION) {
            const evicted = merged.pop();
            if (evicted) {
                evicted.previewBlob = undefined;
            }
        }
        sessionArtifacts.set(sessionId, merged);

        if (host.getFocusedSessionId() === sessionId) {
            syncArtifactsCountBadge();
            if (isDrawerOpen() && getViewMode() === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        }
    }

    async function syncServerArtifacts(targetSessionId?: string | null): Promise<void> {
        const sessionId = targetSessionId ?? host.getFocusedSessionId();
        if (!sessionId || closedSessionIds.has(sessionId) || host.isRemoteMode()) return;
        const api = host.getApi();
        if (!api) return;

        artifactsAbort?.abort();
        const controller = new AbortController();
        artifactsAbort = controller;
        const seq = ++artifactsSeq;

        try {
            const targetHostId = hostIdForSession(sessionId);
            const remoteSid = remoteSessionIdFor(sessionId);
            const resp = await api<TerminalSessionArtifactsResponse>(
                resolveApiPath(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteSid)}/artifacts`),
                undefined,
                controller.signal
            );
            if (seq !== artifactsSeq || closedSessionIds.has(sessionId)) return;
            const list = Array.isArray(resp?.artifacts) ? resp.artifacts : [];
            const serverCwd = typeof resp?.cwd === 'string' && resp.cwd.trim() ? resp.cwd.trim() : null;
            mergeServerArtifacts(sessionId, list, serverCwd);
        } catch {
            // Silently fall back to local artifacts on 404 (older SSH servers), aborts, or transient errors.
        } finally {
            if (artifactsAbort === controller) {
                artifactsAbort = null;
            }
        }
    }

    function onNativeSessionActivity(sessionId?: string | null): void {
        if (host.isRemoteMode() || !isDrawerOpen() || getViewMode() !== 'browser' || browserTab !== 'artifacts') {
            return;
        }
        const focusedId = host.getFocusedSessionId();
        if (!focusedId) return;
        if (sessionId && sessionId !== focusedId) return;
        // Throttle (instead of trailing-debounce) so continuous streaming (250ms ticks)
        // still refreshes the artifacts list roughly every 500ms without starvation.
        if (nativeActivityRefreshTimer) return;
        nativeActivityRefreshTimer = window.setTimeout(() => {
            nativeActivityRefreshTimer = 0;
            if (!isDrawerOpen() || getViewMode() !== 'browser' || browserTab !== 'artifacts') return;
            const currentFocused = host.getFocusedSessionId();
            if (!currentFocused) return;
            void syncServerArtifacts(currentFocused);
        }, 500);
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
        if (changed && getViewMode() === 'browser' && browserTab === 'artifacts' && host.getFocusedSessionId() === sessionId) {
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
            if (isDrawerOpen() && getViewMode() === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        }
    }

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
            if (isDrawerOpen()) {
                void syncServerArtifacts();
            }
        } else {
            abortArtifactsSync();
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
                openArtifactDetail(item, focusedSessionId);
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
            dirEl.textContent = currentDir ? formatDirectoryPathTail(currentDir) : '—';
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
                    openWorkspaceFileDetail(entry.path, currentDir);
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

        const targetHostId = host.getFocusedSessionHostId?.() || 'local';
        const qs = new URLSearchParams();
        if (targetDir.trim()) qs.set('dir', targetDir.trim());
        qs.set('limit', '250');

        try {
            const res = await api<TerminalFilesListResponse>(
                resolveApiPath(targetHostId, `/api/terminal/files?${qs.toString()}`),
                undefined,
                controller.signal
            );
            if (seq !== browserSeq) return;
            currentDir = res.dir || targetDir;
            currentDirHostId = targetHostId;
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
            const targetHostId = hostIdForSession(sessionId);
            const resp = await api<TerminalFilesStatResponse>(
                resolveApiPath(targetHostId, '/api/terminal/files-stat'),
                {
                    paths,
                    cwd,
                }
            );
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

    function recordTerminalOutputLine(sessionId: string, strippedLine: string, cwd: string | null): void {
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
    }

    // Wire browser tab and directory toolbar controls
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

    syncBrowserModeUi();

    return {
        getCurrentDir: () => currentDir,
        syncBrowserModeUi,
        syncArtifactsCountBadge,
        setBrowserTab,
        renderArtifactsList,
        renderWorkspaceList,
        loadDirectory,
        abortBrowserLoad: () => {
            browserAbort?.abort();
            abortArtifactsSync();
        },
        upsertSessionArtifact,
        updateArtifactDimensions,
        recordTerminalOutputLine,
        syncServerArtifacts,
        onNativeSessionActivity,
        resetDirectoryForHostChange(): void {
            browserAbort?.abort();
            abortArtifactsSync();
            browserSeq += 1;
            followSessionCwd = true;
            currentDir = '';
            currentDirHostId = host.getFocusedSessionHostId?.() || 'local';
            parentDir = null;
            dirEntries = [];
            browserLoading = false;
            browserError = '';
        },
        onFocusedSessionChanged(cwd: string | null, hostChanged = false): void {
            abortArtifactsSync();
            syncArtifactsCountBadge();
            if (!isDrawerOpen() || getViewMode() !== 'browser') return;
            if (browserTab === 'artifacts') {
                renderArtifactsList();
                void syncServerArtifacts();
                return;
            }
            const focusedHostId = host.getFocusedSessionHostId?.() || 'local';
            if (hostChanged || currentDirHostId !== focusedHostId) {
                void loadDirectory(cwd || '');
                return;
            }
            if (followSessionCwd && cwd && cwd !== currentDir) {
                void loadDirectory(cwd);
            }
        },
        onSessionClosed(sessionId: string): void {
            closedSessionIds.add(sessionId);
            if (host.getFocusedSessionId() === sessionId) {
                abortArtifactsSync();
            }
            const batch = pendingArtifactBatches.get(sessionId);
            if (batch) {
                window.clearTimeout(batch.timer);
                pendingArtifactBatches.delete(sessionId);
            }
            const list = sessionArtifacts.get(sessionId);
            if (list) {
                for (const item of list) {
                    item.previewBlob = undefined;
                }
                sessionArtifacts.delete(sessionId);
            }
            syncArtifactsCountBadge();
            if (isDrawerOpen() && getViewMode() === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        },
        refreshForDrawerOpen(wasOpen: boolean, forceRefresh?: boolean): void {
            syncBrowserModeUi();
            if (browserTab === 'artifacts') {
                renderArtifactsList();
                void syncServerArtifacts();
            } else {
                const target = followSessionCwd
                    ? (host.getFocusedSessionCwd() || currentDir)
                    : (currentDir || host.getFocusedSessionCwd() || '');
                if (!wasOpen || forceRefresh || target !== currentDir || !dirEntries.length) {
                    void loadDirectory(target);
                } else {
                    renderWorkspaceList();
                }
            }
        },
        refreshOnHasSessions(): void {
            if (browserTab === 'artifacts') {
                renderArtifactsList();
                void syncServerArtifacts();
            } else if (!dirEntries.length) {
                const target = followSessionCwd
                    ? (host.getFocusedSessionCwd() || currentDir)
                    : (currentDir || host.getFocusedSessionCwd() || '');
                void loadDirectory(target);
            }
        },
    };
}
