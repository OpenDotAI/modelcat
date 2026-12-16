import type { LauncherContext, RemoteFilesListResponse } from './types';
import {
    STORAGE_DIR_KEY,
    errorMessage,
    normalizeDirForStorage,
    writeStorage,
} from './utils';

export function registerRemoteDir(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function createRemoteFolderIcon(): SVGSVGElement {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', 'remote-dir-item-icon');
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.85c.35 0 .68.15.92.41l.76.84c.24.26.57.41.92.41h3.55a1.25 1.25 0 0 1 1.25 1.25v5.84A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '1.3');
        path.setAttribute('stroke-linejoin', 'round');
        svg.append(path);
        return svg;
    }

    function setRemoteDirError(message: string): void {
        if (!dom.remoteDirErrorEl) return;
        const clean = message.trim();
        dom.remoteDirErrorEl.textContent = clean;
        dom.remoteDirErrorEl.hidden = !clean;
    }

    function updateRemoteDirChrome(): void {
        if (dom.remoteDirCurrentEl) {
            const label = state.remotePickerCurrentDir || '—';
            dom.remoteDirCurrentEl.textContent = label;
            dom.remoteDirCurrentEl.title = state.remotePickerCurrentDir || '';
        }
        if (dom.remoteDirUpBtn) {
            dom.remoteDirUpBtn.disabled = state.remotePickerLoading || !state.remotePickerParentDir;
        }
        if (dom.remoteDirConfirmBtn) {
            dom.remoteDirConfirmBtn.disabled = state.remotePickerLoading || !state.remotePickerCurrentDir;
        }
        if (dom.remoteDirHomeChip) {
            const atHome = Boolean(state.remoteHomeDir) && state.remotePickerCurrentDir === state.remoteHomeDir;
            dom.remoteDirHomeChip.setAttribute('aria-pressed', String(atHome));
            dom.remoteDirHomeChip.disabled = state.remotePickerLoading;
        }
        if (dom.remoteDirVolumesChip) {
            dom.remoteDirVolumesChip.hidden = !state.remoteVolumesAvailable;
            const atVolumes = state.remotePickerCurrentDir === '/Volumes';
            dom.remoteDirVolumesChip.setAttribute('aria-pressed', String(atVolumes));
            dom.remoteDirVolumesChip.disabled = state.remotePickerLoading;
        }
    }

    function renderRemoteDirList(): void {
        updateRemoteDirChrome();
        if (!dom.remoteDirListEl) return;
        dom.remoteDirListEl.replaceChildren();
        if (state.remotePickerLoading) {
            const empty = document.createElement('div');
            empty.className = 'remote-dir-empty';
            empty.textContent = '正在读取远端目录…';
            dom.remoteDirListEl.append(empty);
            if (dom.remoteDirCountEl) dom.remoteDirCountEl.textContent = '';
            return;
        }
        const query = (dom.remoteDirFilterInput?.value || '').trim().toLowerCase();
        const filtered = query
            ? state.remotePickerEntries.filter(entry => entry.name.toLowerCase().includes(query))
            : state.remotePickerEntries;
        if (dom.remoteDirCountEl) {
            if (!state.remotePickerEntries.length) {
                dom.remoteDirCountEl.textContent = '0 个子目录';
            } else if (query) {
                dom.remoteDirCountEl.textContent = `匹配 ${filtered.length} / ${state.remotePickerEntries.length} 个子目录`;
            } else {
                dom.remoteDirCountEl.textContent = `${state.remotePickerEntries.length} 个子目录`;
            }
        }
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'remote-dir-empty';
            empty.textContent = query ? '没有匹配的文件夹' : '当前目录下没有子文件夹';
            dom.remoteDirListEl.append(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        for (const entry of filtered) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'remote-dir-item';
            item.setAttribute('role', 'option');
            item.dataset.path = entry.path;
            item.title = entry.path;

            const main = document.createElement('span');
            main.className = 'remote-dir-item-main';
            const nameEl = document.createElement('span');
            nameEl.className = 'remote-dir-item-name';
            nameEl.textContent = entry.name;
            main.append(createRemoteFolderIcon(), nameEl);

            const chevron = document.createElement('span');
            chevron.className = 'remote-dir-item-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            chevron.textContent = '›';

            item.append(main, chevron);
            item.addEventListener('click', () => {
                void loadRemoteDir(entry.path, { fallbackHome: false });
            });
            frag.append(item);
        }
        dom.remoteDirListEl.append(frag);
    }

    async function probeRemoteVolumesOnce(): Promise<void> {
        if (!state.api || state.remoteVolumesProbed) return;
        state.remoteVolumesProbed = true;
        try {
            const qs = new URLSearchParams({ dir: '/Volumes', limit: '1' });
            const res = await state.api<RemoteFilesListResponse>(`/api/terminal/files?${qs.toString()}`);
            if (res && typeof res.dir === 'string' && res.dir.trim()) {
                state.remoteVolumesAvailable = true;
                updateRemoteDirChrome();
            }
        } catch {
            state.remoteVolumesAvailable = false;
        }
    }

    async function maybePrefillSshHomeDir(): Promise<void> {
        if (!actions.isSshHost() || state.sshHomePrefillAttempted || !state.api || dom.projectDirInput.value.trim()) return;
        state.sshHomePrefillAttempted = true;
        try {
            const res = await state.api<RemoteFilesListResponse>('/api/terminal/files?limit=1');
            const home = typeof res?.dir === 'string' ? normalizeDirForStorage(res.dir) : '';
            if (!home) return;
            state.remoteHomeDir = home;
            if (!dom.projectDirInput.value.trim()) {
                dom.projectDirInput.value = home;
                writeStorage(STORAGE_DIR_KEY, home);
                actions.renderRecentDirs();
                actions.emitQuickLaunchChange();
                void actions.refreshPreview();
            }
        } catch {
            // Leave empty if remote home probe fails; user can still click 选择目录 or type path.
        }
    }

    async function loadRemoteDir(dirPath: string, opts: { fallbackHome?: boolean } = {}): Promise<void> {
        if (!state.api) return;
        if (state.remotePickerAbort) {
            state.remotePickerAbort.abort();
            state.remotePickerAbort = null;
        }
        const controller = new AbortController();
        state.remotePickerAbort = controller;
        state.remotePickerLoading = true;
        setRemoteDirError('');
        renderRemoteDirList();

        try {
            const qs = new URLSearchParams({ limit: '500' });
            const trimmed = dirPath.trim();
            if (trimmed) qs.set('dir', trimmed);
            const data = await state.api<RemoteFilesListResponse>(
                `/api/terminal/files?${qs.toString()}`,
                undefined,
                controller.signal
            );
            if (controller.signal.aborted || state.remotePickerAbort !== controller) return;
            const resolvedDir = typeof data?.dir === 'string' ? normalizeDirForStorage(data.dir) : normalizeDirForStorage(trimmed);
            state.remotePickerCurrentDir = resolvedDir;
            if (!trimmed && resolvedDir) {
                state.remoteHomeDir = resolvedDir;
            }
            state.remotePickerParentDir = typeof data?.parent === 'string' && data.parent.trim()
                ? normalizeDirForStorage(data.parent)
                : null;
            const rawEntries = Array.isArray(data?.entries) ? data.entries : [];
            state.remotePickerEntries = rawEntries
                .filter((e): e is { name: string; path: string; kind: string } =>
                    e != null
                    && e.kind === 'dir'
                    && typeof e.name === 'string'
                    && e.name.trim().length > 0
                    && typeof e.path === 'string'
                    && e.path.trim().length > 0
                )
                .map(e => ({ name: e.name, path: normalizeDirForStorage(e.path) }))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            if (dom.remoteDirFilterInput) dom.remoteDirFilterInput.value = '';
            state.remotePickerLoading = false;
            renderRemoteDirList();
        } catch (error: unknown) {
            if (controller.signal.aborted || state.remotePickerAbort !== controller) return;
            if (opts.fallbackHome && dirPath.trim()) {
                state.remotePickerAbort = null;
                state.remotePickerLoading = false;
                await loadRemoteDir('', { fallbackHome: false });
                return;
            }
            state.remotePickerLoading = false;
            setRemoteDirError('无法读取远端目录：' + errorMessage(error));
            renderRemoteDirList();
        } finally {
            if (state.remotePickerAbort === controller) {
                state.remotePickerAbort = null;
            }
        }
    }

    function finishRemoteDirPicker(result: string | null): void {
        if (state.remotePickerAbort) {
            state.remotePickerAbort.abort();
            state.remotePickerAbort = null;
        }
        state.remotePickerLoading = false;
        const resolve = state.remotePickerResolve;
        state.remotePickerResolve = null;
        if (dom.remoteDirDialog?.open) {
            dom.remoteDirDialog.close();
        }
        resolve?.(result);
    }

    function openRemoteDirPicker(initialDir?: string): Promise<string | null> {
        if (!dom.remoteDirDialog || !state.api) {
            return Promise.resolve(null);
        }
        if (state.remotePickerResolve) {
            finishRemoteDirPicker(null);
        }
        state.remotePickerCurrentDir = '';
        state.remotePickerParentDir = null;
        state.remotePickerEntries = [];
        if (dom.remoteDirFilterInput) dom.remoteDirFilterInput.value = '';
        setRemoteDirError('');
        if (!dom.remoteDirDialog.open) {
            if (typeof dom.remoteDirDialog.showModal === 'function') {
                dom.remoteDirDialog.showModal();
            } else {
                dom.remoteDirDialog.setAttribute('open', '');
            }
        }
        void probeRemoteVolumesOnce();
        void loadRemoteDir(initialDir || '', { fallbackHome: true });
        return new Promise<string | null>(resolve => {
            state.remotePickerResolve = resolve;
        });
    }

    dom.remoteDirCloseBtn?.addEventListener('click', () => finishRemoteDirPicker(null));
    dom.remoteDirCancelBtn?.addEventListener('click', () => finishRemoteDirPicker(null));
    dom.remoteDirConfirmBtn?.addEventListener('click', () => {
        if (!state.remotePickerCurrentDir || state.remotePickerLoading) return;
        finishRemoteDirPicker(state.remotePickerCurrentDir);
    });
    dom.remoteDirUpBtn?.addEventListener('click', () => {
        if (!state.remotePickerParentDir || state.remotePickerLoading) return;
        void loadRemoteDir(state.remotePickerParentDir, { fallbackHome: false });
    });
    dom.remoteDirHomeChip?.addEventListener('click', () => {
        if (state.remotePickerLoading) return;
        void loadRemoteDir('', { fallbackHome: false });
    });
    dom.remoteDirVolumesChip?.addEventListener('click', () => {
        if (state.remotePickerLoading) return;
        void loadRemoteDir('/Volumes', { fallbackHome: false });
    });
    dom.remoteDirFilterInput?.addEventListener('input', () => {
        renderRemoteDirList();
    });
    dom.remoteDirDialog?.addEventListener('click', (event: MouseEvent) => {
        if (event.target === dom.remoteDirDialog) {
            finishRemoteDirPicker(null);
        }
    });
    dom.remoteDirDialog?.addEventListener('cancel', (event: Event) => {
        event.preventDefault();
        finishRemoteDirPicker(null);
    });
    dom.remoteDirDialog?.addEventListener('close', () => {
        if (state.remotePickerResolve) {
            finishRemoteDirPicker(null);
        }
    });

    actions.maybePrefillSshHomeDir = maybePrefillSshHomeDir;
    actions.openRemoteDirPicker = openRemoteDirPicker;
}
