import { byId, invoke } from './dom';
import { sendToGuest } from './guest-bridge';
import type {
    GuestMessage,
    HostExternalEditorInfo,
    HostOpenExternalFileResult,
} from './types';

const selectEl = byId<HTMLSelectElement>('external-editor-select');
const customRowEl = byId<HTMLDivElement>('external-editor-custom-row');
const customInputEl = byId<HTMLInputElement>('external-editor-custom-input');
const customSaveBtn = byId<HTMLButtonElement>('external-editor-custom-save');
const statusEl = byId<HTMLParagraphElement>('external-editor-status');

let busy = false;
let currentInfo: HostExternalEditorInfo | null = null;
let statusResetTimer = 0;

function setStatus(message: string, tone: 'ok' | 'error' = 'error'): void {
    if (!statusEl) return;
    window.clearTimeout(statusResetTimer);
    statusResetTimer = 0;
    if (!message) {
        statusEl.textContent = '';
        statusEl.hidden = true;
        delete statusEl.dataset.tone;
        return;
    }
    statusEl.textContent = message;
    statusEl.dataset.tone = tone;
    statusEl.hidden = false;
    if (tone === 'ok') {
        statusResetTimer = window.setTimeout(() => {
            if (statusEl.dataset.tone === 'ok') {
                statusEl.hidden = true;
                statusEl.textContent = '';
            }
        }, 2600);
    }
}

export function sendExternalEditorInfoToGuest(): void {
    const editorId = currentInfo?.editorId || 'system';
    const editorLabel = currentInfo?.editorLabel || '系统默认应用';
    sendToGuest({
        type: 'modelcat:external-editor-info',
        editorId,
        editorLabel,
    });
}

function syncCustomRowVisibility(selectedId: string): void {
    const isCustom = selectedId === 'custom';
    if (customRowEl) {
        customRowEl.hidden = !isCustom;
    }
    if (customInputEl) {
        customInputEl.disabled = busy || !isCustom;
    }
    if (customSaveBtn) {
        customSaveBtn.disabled = busy || !isCustom;
    }
}

function renderExternalEditor(info: HostExternalEditorInfo | null): void {
    currentInfo = info;
    if (selectEl) {
        selectEl.replaceChildren();
        const options = info?.availableEditors ?? [
            { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
        ];
        for (const item of options) {
            const option = document.createElement('option');
            option.value = item.id;
            const showInstalledTag = item.id !== 'system' && item.id !== 'custom' && item.installed;
            option.textContent = showInstalledTag ? `${item.label}（已安装）` : item.label;
            selectEl.append(option);
        }
        selectEl.value = info?.editorId || 'system';
        selectEl.disabled = busy || !info;
    }
    if (customInputEl && info?.customApp !== undefined && info.customApp !== null) {
        if (document.activeElement !== customInputEl) {
            customInputEl.value = info.customApp;
        }
    }
    syncCustomRowVisibility(selectEl?.value || info?.editorId || 'system');
}

export async function loadHostExternalEditor(): Promise<void> {
    if (!window.__TAURI__?.core?.invoke) return;
    if (busy) return;
    busy = true;
    if (selectEl) selectEl.disabled = true;
    syncCustomRowVisibility(selectEl?.value || currentInfo?.editorId || 'system');
    setStatus('');
    try {
        const info = await invoke<HostExternalEditorInfo>('host_external_editor_get');
        busy = false;
        renderExternalEditor(info);
        sendExternalEditorInfoToGuest();
    } catch (failure) {
        busy = false;
        renderExternalEditor(currentInfo);
        setStatus(String(failure), 'error');
    }
}

async function saveExternalEditor(editorId: string, customApp: string | null): Promise<void> {
    if (!window.__TAURI__?.core?.invoke || busy) return;
    busy = true;
    if (selectEl) selectEl.disabled = true;
    syncCustomRowVisibility(editorId);
    setStatus('');
    try {
        const updated = await invoke<HostExternalEditorInfo>('host_external_editor_set', {
            editorId,
            customApp,
        });
        busy = false;
        renderExternalEditor(updated);
        sendExternalEditorInfoToGuest();
        setStatus(`已切换为「${updated.editorLabel}」`, 'ok');
    } catch (failure) {
        busy = false;
        renderExternalEditor(currentInfo);
        setStatus(String(failure), 'error');
    }
}

export function handleGuestOpenExternalFile(
    message: GuestMessage,
    replyToSameGuest: (payload: Record<string, unknown>) => void
): void {
    const requestId = message.requestId ?? null;
    const rawPath = typeof message.path === 'string' ? message.path.trim() : '';
    const rawCwd = typeof message.cwd === 'string' && message.cwd.trim() ? message.cwd.trim() : null;
    const rawHostId = typeof message.hostId === 'string' && message.hostId.trim()
        ? message.hostId.trim()
        : null;

    if (!rawPath) {
        replyToSameGuest({
            type: 'modelcat:open-terminal-file-external-result',
            requestId,
            ok: false,
            error: '文件路径为空',
        });
        return;
    }

    invoke<HostOpenExternalFileResult>('host_open_terminal_file_external', {
        path: rawPath,
        cwd: rawCwd,
        hostId: rawHostId,
    }).then(
        result => {
            replyToSameGuest({
                type: 'modelcat:open-terminal-file-external-result',
                requestId,
                ok: true,
                mode: result?.mode ?? 'local',
                editorLabel: result?.editorLabel ?? currentInfo?.editorLabel ?? '系统默认应用',
                targetDisplay: result?.targetDisplay ?? rawPath,
            });
        },
        error => {
            replyToSameGuest({
                type: 'modelcat:open-terminal-file-external-result',
                requestId,
                ok: false,
                error: String(error),
            });
        }
    );
}

export function initHostExternalEditor(): void {
    selectEl?.addEventListener('change', () => {
        const nextId = selectEl.value;
        setStatus('');
        syncCustomRowVisibility(nextId);
        if (nextId === 'custom') {
            if (customInputEl) {
                if (!customInputEl.value.trim() && currentInfo?.customApp) {
                    customInputEl.value = currentInfo.customApp;
                }
                customInputEl.focus({ preventScroll: true });
            }
            return;
        }
        const preservedCustom = customInputEl?.value.trim() || currentInfo?.customApp || null;
        void saveExternalEditor(nextId, preservedCustom);
    });

    const submitCustom = (): void => {
        const raw = customInputEl?.value.trim() || '';
        if (!raw) {
            setStatus('请输入应用名称，例如 Windsurf 或 Nova', 'error');
            customInputEl?.focus({ preventScroll: true });
            return;
        }
        void saveExternalEditor('custom', raw);
    };

    customSaveBtn?.addEventListener('click', submitCustom);
    customInputEl?.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') {
            ev.preventDefault();
            submitCustom();
        }
    });
}
