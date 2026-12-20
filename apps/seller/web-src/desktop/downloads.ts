import { byId, invoke } from './dom';
import type { HostDownloadDirInfo } from './types';

const pathEl = byId('download-dir-path');
const chooseBtn = byId<HTMLButtonElement>('download-dir-choose');
const resetBtn = byId<HTMLButtonElement>('download-dir-reset');
const errorEl = byId('download-dir-error');

let downloadDirBusy = false;
let currentInfo: HostDownloadDirInfo | null = null;

function setError(message: string): void {
    if (!errorEl) return;
    if (message) {
        errorEl.textContent = message;
        errorEl.hidden = false;
    } else {
        errorEl.textContent = '';
        errorEl.hidden = true;
    }
}

function renderDownloadDir(info: HostDownloadDirInfo | null): void {
    currentInfo = info;
    if (pathEl) {
        if (info) {
            pathEl.textContent = info.displayPath || info.path;
            pathEl.title = info.path;
        } else {
            pathEl.textContent = '~/Downloads';
            pathEl.title = '';
        }
    }
    if (chooseBtn) {
        chooseBtn.disabled = downloadDirBusy;
    }
    if (resetBtn) {
        const isDefault = info ? Boolean(info.isDefault) : true;
        resetBtn.hidden = isDefault;
        resetBtn.disabled = downloadDirBusy || isDefault;
    }
}

export async function loadHostDownloadDir(): Promise<void> {
    if (!pathEl && !chooseBtn) return;
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError('');
    try {
        const info = await invoke<HostDownloadDirInfo>('host_download_dir_get');
        downloadDirBusy = false;
        renderDownloadDir(info);
    } catch (failure) {
        downloadDirBusy = false;
        renderDownloadDir(currentInfo);
        setError(String(failure));
    }
}

async function chooseDownloadDir(): Promise<void> {
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError('');
    try {
        const updated = await invoke<HostDownloadDirInfo | null>('host_download_dir_choose');
        downloadDirBusy = false;
        if (updated) {
            renderDownloadDir(updated);
        } else {
            renderDownloadDir(currentInfo);
        }
    } catch (failure) {
        downloadDirBusy = false;
        renderDownloadDir(currentInfo);
        setError(String(failure));
    }
}

async function resetDownloadDir(): Promise<void> {
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError('');
    try {
        const updated = await invoke<HostDownloadDirInfo>('host_download_dir_reset');
        downloadDirBusy = false;
        renderDownloadDir(updated);
    } catch (failure) {
        downloadDirBusy = false;
        renderDownloadDir(currentInfo);
        setError(String(failure));
    }
}

export function initHostDownloadDir(): void {
    chooseBtn?.addEventListener('click', () => {
        void chooseDownloadDir();
    });
    resetBtn?.addEventListener('click', () => {
        void resetDownloadDir();
    });
}
