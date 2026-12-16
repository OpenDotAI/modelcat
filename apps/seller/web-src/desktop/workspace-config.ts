import { byId, invoke } from './dom';
import { desktopState } from './state';
import { getCurrentPage } from './navigation';
import { sendToGuest } from './guest-bridge';
import {
    isHostCatRelayOnline,
    loadHostCatRelaySettings,
    setHostCatRelayDirty,
    setHostCatRelayLoaded,
} from './cat-relay';
import { clearHostEgressCheckState, resetHostEgressPrewarmCache } from './egress';
import type { ConcurrencyValidationResult, HostProxyMode, HostWorkspaceConfig } from './types';

let hostWorkspaceConfigLoading = false;
let hostWorkspaceConfigLoaded = false;
let hostWorkspaceConfigLoadSeq = 0;
let hostWorkspaceConfigWasOnline = false;
let hostProxyDirty = false;
let hostProxyBusy = false;
let hostProxyMode: HostProxyMode = 'auto';
let hostProxySaveDone = false;
let hostProxySaveFeedbackTimer = 0;
let hostConcurrencyDirty = false;
let hostConcurrencyBusy = false;
let hostConfigJsonBase: string | null = null;
let hostConfigJsonBasePretty = '';
let hostConfigJsonLatestRaw: string | null = null;
let hostConfigJsonLatestPretty: string | null = null;
let hostConfigConflict = false;
let hostConfigJsonBusy = false;
let hostConfigJsonLoading = false;

let hostConfigEditorSeq = 0;

export function setInlineSettingsStatus(id: string, text: string, tone = ''): void {
    const el = byId(id);
    if (!el) return;
    el.textContent = text || '';
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
}

function normalizedHostProxyValue(raw: unknown): string {
    const trimmed = String(raw || '').trim();
    return trimmed || 'auto';
}

function hostProxyModeFromValue(val: unknown): HostProxyMode {
    const norm = normalizedHostProxyValue(val).toLowerCase();
    if (norm === 'auto') return 'auto';
    if (norm === 'off') return 'off';
    return 'custom';
}

function currentHostProxyValue(): string {
    if (hostProxyMode === 'auto') return 'auto';
    if (hostProxyMode === 'off') return 'off';
    return (byId<HTMLInputElement>('host-upstream-proxy')?.value || '').trim();
}

function isHostProxyDirty(): boolean {
    if (!desktopState.hostWorkspaceConfig) return false;
    const current = currentHostProxyValue();
    const saved = normalizedHostProxyValue(desktopState.hostWorkspaceConfig.upstream_proxy);
    return current !== saved;
}

function localizeHostProxyError(raw: unknown): string {
    const maybeMessage = raw && typeof raw === 'object' && 'message' in raw
        ? (raw as { message?: unknown }).message
        : raw;
    const msg = String(maybeMessage ?? '').trim();
    const lower = msg.toLowerCase();
    if (lower.includes('proxy address must start with http://, https:// or socks5://')) {
        return '代理地址必须以 http://、https:// 或 socks5:// 开头';
    }
    if (lower.includes('proxy address is empty')) {
        return '代理地址不能为空';
    }
    if (lower.includes('workspace-wide proxy mode requires an explicit proxy address')) {
        return '全局代理模式需要填写明确的代理地址';
    }
    if (lower.includes('invalid proxy url') || lower.includes('builder error') || lower.includes('empty host') || lower.includes('invalid port') || lower.includes('relative url without a base')) {
        return '代理地址格式无效，请检查协议、主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
    }
    return msg || '代理地址无效';
}

function validateHostProxyInput(normalized: string): string {
    if (!normalized || normalized === 'auto' || normalized === 'off') return '';
    if (!/^(https?|socks5h?):\/\//i.test(normalized)) {
        return '代理地址必须以 http://、https:// 或 socks5:// 开头';
    }
    try {
        const parsed = new URL(normalized);
        if (!parsed.hostname) {
            return '代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
        }
    } catch {
        return '代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
    }
    return '';
}

function validateHostConcurrencyInput(): ConcurrencyValidationResult {
    const input = byId<HTMLInputElement>('host-max-concurrent');
    if (!input) return { ok: false, dirty: false, value: NaN, error: '' };
    const raw = input.value.trim();
    if (input.validity?.badInput || raw === '') {
        return { ok: false, dirty: false, value: NaN, error: '请输入 1–32 之间的整数' };
    }
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1 || num > 32) {
        return { ok: false, dirty: false, value: num, error: '请输入 1–32 之间的整数' };
    }
    const saved = Number(desktopState.hostWorkspaceConfig?.concurrency ?? 2);
    return { ok: true, dirty: num !== saved, value: num, error: '' };
}

function isHostConcurrencyDirty(): boolean {
    if (!desktopState.hostWorkspaceConfig) return false;
    const check = validateHostConcurrencyInput();
    return check.ok && check.dirty;
}

export function setHostProxySaveButtonDone(done: boolean): void {
    clearTimeout(hostProxySaveFeedbackTimer);
    hostProxySaveFeedbackTimer = 0;
    hostProxySaveDone = Boolean(done);
    const btn = byId<HTMLButtonElement>('host-upstream-proxy-save');
    if (btn) {
        btn.classList.toggle('is-done', hostProxySaveDone);
        const labelEl = btn.querySelector('.btn-label');
        const text = hostProxySaveDone ? '✓ 已保存' : '保存';
        if (labelEl) labelEl.textContent = text;
        else btn.textContent = text;
    }
    if (hostProxySaveDone) {
        hostProxySaveFeedbackTimer = setTimeout(() => {
            setHostProxySaveButtonDone(false);
        }, 1600);
    }
    updateHostProxyButtons();
}

function updateHostProxyButtons(): void {
    const online = isHostCatRelayOnline();
    const modeGroup = byId('host-upstream-proxy-mode');
    const customRow = byId('host-upstream-proxy-custom-row');
    const input = byId<HTMLInputElement>('host-upstream-proxy');
    const saveBtn = byId<HTMLButtonElement>('host-upstream-proxy-save');
    const form = byId('host-upstream-proxy-form');
    if (form) form.dataset.offline = String(!online);
    const readyToEdit = online && Boolean(desktopState.hostWorkspaceConfig);
    if (modeGroup) {
        for (const btn of modeGroup.querySelectorAll<HTMLButtonElement>('button[data-proxy-mode]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.proxyMode === hostProxyMode));
            btn.disabled = !readyToEdit || hostProxyBusy;
        }
    }
    if (customRow) customRow.hidden = hostProxyMode !== 'custom';
    if (input) input.disabled = !readyToEdit || hostProxyBusy || hostProxyMode !== 'custom';
    hostProxyDirty = readyToEdit && isHostProxyDirty();
    if (saveBtn) saveBtn.disabled = !readyToEdit || hostProxyBusy || !hostProxyDirty;
}

function setHostProxyMode(mode: string | undefined, focusInput = false): void {
    hostProxyMode = mode === 'auto' || mode === 'off' || mode === 'custom' ? mode : 'auto';
    updateHostProxyButtons();
    if (focusInput && hostProxyMode === 'custom') {
        byId<HTMLInputElement>('host-upstream-proxy')?.focus();
    }
}

function updateHostConcurrencyButtons(): void {
    const online = isHostCatRelayOnline();
    const input = byId<HTMLInputElement>('host-max-concurrent');
    const saveBtn = byId<HTMLButtonElement>('host-max-concurrent-save');
    const form = byId('host-concurrency-form');
    if (form) form.dataset.offline = String(!online);
    if (input) input.disabled = !online || hostConcurrencyBusy;
    hostConcurrencyDirty = online && isHostConcurrencyDirty();
    if (saveBtn) saveBtn.disabled = !online || hostConcurrencyBusy || !hostConcurrencyDirty;
}

export function renderHostWorkspaceConfig(cfg: HostWorkspaceConfig | null | undefined, forceReset = false): void {
    if (!cfg || typeof cfg !== 'object') return;
    desktopState.hostWorkspaceConfig = cfg;
    const proxyInput = byId<HTMLInputElement>('host-upstream-proxy');
    if (forceReset || !hostProxyDirty) {
        const saved = normalizedHostProxyValue(cfg.upstream_proxy);
        hostProxyMode = hostProxyModeFromValue(saved);
        if (proxyInput) {
            proxyInput.value = hostProxyMode === 'custom' ? saved : '';
        }
    }
    const concInput = byId<HTMLInputElement>('host-max-concurrent');
    if (concInput && (forceReset || (!hostConcurrencyDirty && document.activeElement !== concInput && validateHostConcurrencyInput().ok))) {
        concInput.value = String(cfg.concurrency ?? 2);
        if (forceReset) setInlineSettingsStatus('host-max-concurrent-status', '');
    }
    updateHostProxyButtons();
    updateHostConcurrencyButtons();
}

export async function loadHostWorkspaceConfig(force = false): Promise<HostWorkspaceConfig | null> {
    if (!isHostCatRelayOnline()) return null;
    if (hostWorkspaceConfigLoading && !force) return null;
    const seq = ++hostWorkspaceConfigLoadSeq;
    hostWorkspaceConfigLoading = true;
    try {
        const isInitialOnlineLoad = !hostWorkspaceConfigLoaded;
        const cfg = await invoke<HostWorkspaceConfig>('host_workspace_config_get');
        if (seq !== hostWorkspaceConfigLoadSeq || !isHostCatRelayOnline()) return null;
        hostWorkspaceConfigLoaded = true;
        renderHostWorkspaceConfig(cfg, isInitialOnlineLoad);
        return cfg;
    } catch (error) {
        if (seq !== hostWorkspaceConfigLoadSeq) return null;
        setInlineSettingsStatus('host-upstream-proxy-status', '读取配置失败：' + String(error), 'error');
        return null;
    } finally {
        if (seq === hostWorkspaceConfigLoadSeq) hostWorkspaceConfigLoading = false;
    }
}

export function syncHostWorkspaceConfigPanel(forceLoad = false): void {
    const online = isHostCatRelayOnline();
    const jsonOpenBtn = byId<HTMLButtonElement>('host-open-config-json');
    if (jsonOpenBtn) jsonOpenBtn.disabled = !online;
    if (!online) {
        hostWorkspaceConfigLoadSeq++;
        hostWorkspaceConfigLoading = false;
        hostWorkspaceConfigWasOnline = false;
        hostWorkspaceConfigLoaded = false;
        desktopState.hostWorkspaceConfig = null;
        hostProxyDirty = false;
        setHostProxySaveButtonDone(false);
        hostConcurrencyDirty = false;
        updateHostProxyButtons();
        updateHostConcurrencyButtons();
        setInlineSettingsStatus('host-upstream-proxy-status', '');
        setInlineSettingsStatus('host-max-concurrent-status', '');
        const dialog = byId<HTMLDialogElement>('host-config-editor');
        if (dialog?.open) {
            const saveBtn = byId<HTMLButtonElement>('host-config-save');
            if (saveBtn) saveBtn.disabled = true;
            setInlineSettingsStatus('host-config-status', '工作区未启动，暂无法保存配置', 'warn');
        }
        return;
    }
    updateHostProxyButtons();
    updateHostConcurrencyButtons();
    if (!hostWorkspaceConfigWasOnline) {
        hostWorkspaceConfigWasOnline = true;
        hostWorkspaceConfigLoaded = false;
    }
    if (getCurrentPage() === 'settings' && (forceLoad || !hostWorkspaceConfigLoaded) && !hostWorkspaceConfigLoading) {
        void loadHostWorkspaceConfig(forceLoad);
    }
}


export function validateHostConfigJson(): HostWorkspaceConfig | null {
    const field = byId<HTMLTextAreaElement>('host-config-json');
    const saveBtn = byId<HTMLButtonElement>('host-config-save');
    const discardBtn = byId<HTMLButtonElement>('host-config-discard');
    if (!field || !saveBtn) return null;
    if (hostConfigJsonLoading || hostConfigJsonBusy) {
        saveBtn.disabled = true;
        if (discardBtn) discardBtn.disabled = true;
        return null;
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(field.value);
    } catch (err) {
        field.setAttribute('aria-invalid', 'true');
        const msg = err instanceof Error ? err.message : '';
        const detail = msg ? '（' + msg + '）' : '';
        setInlineSettingsStatus('host-config-status', 'JSON 格式有误，请检查引号、逗号和括号' + detail, 'error');
        saveBtn.disabled = true;
        if (discardBtn) {
            discardBtn.hidden = false;
            discardBtn.disabled = false;
        }
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        field.setAttribute('aria-invalid', 'true');
        setInlineSettingsStatus('host-config-status', '根节点必须为 JSON 对象（{ ... }）', 'error');
        saveBtn.disabled = true;
        if (discardBtn) {
            discardBtn.hidden = false;
            discardBtn.disabled = false;
        }
        return null;
    }
    const configObj = parsed as HostWorkspaceConfig;
    field.removeAttribute('aria-invalid');
    const serialized = JSON.stringify(configObj);
    const dirty = hostConfigJsonBase !== null && serialized !== hostConfigJsonBase;
    if (discardBtn) {
        discardBtn.hidden = !dirty && !hostConfigConflict;
        discardBtn.disabled = false;
    }
    if (!isHostCatRelayOnline()) {
        saveBtn.disabled = true;
        setInlineSettingsStatus('host-config-status', '工作区未启动，暂无法保存配置', 'warn');
        return configObj;
    }
    if (hostConfigConflict) {
        saveBtn.disabled = true;
        setInlineSettingsStatus(
            'host-config-status',
            '配置已发生变化。请先复制要保留的修改，再点击「撤销修改」载入当前配置。',
            'warn'
        );
        return configObj;
    }
    saveBtn.disabled = !dirty;
    setInlineSettingsStatus(
        'host-config-status',
        dirty ? 'JSON 格式正确，尚未保存' : '当前无未保存更改',
        dirty ? 'warn' : ''
    );
    return configObj;
}

export function resetWorkspaceConfigCache(): void {
    hostWorkspaceConfigLoadSeq++;
    hostWorkspaceConfigLoaded = false;
    desktopState.hostWorkspaceConfig = null;
    hostProxyDirty = false;
    setHostProxySaveButtonDone(false);
    hostConcurrencyDirty = false;
}

export function initWorkspaceConfig(): void {
    byId('host-upstream-proxy-mode')?.addEventListener('click', event => {
        const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-proxy-mode]') : null;
        if (!btn || btn.disabled) return;
        if (hostProxySaveDone) setHostProxySaveButtonDone(false);
        setHostProxyMode(btn.dataset.proxyMode, btn.dataset.proxyMode === 'custom');
        setInlineSettingsStatus('host-upstream-proxy-status', hostProxyDirty ? '有未保存的更改' : '');
    });

    byId('host-upstream-proxy')?.addEventListener('input', () => {
        if (hostProxySaveDone) setHostProxySaveButtonDone(false);
        updateHostProxyButtons();
        setInlineSettingsStatus('host-upstream-proxy-status', hostProxyDirty ? '有未保存的更改' : '');
    });

    byId('host-upstream-proxy-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (hostProxyBusy || !isHostCatRelayOnline() || !isHostProxyDirty()) return;
        const input = byId<HTMLInputElement>('host-upstream-proxy');
        const normalized = currentHostProxyValue();
        if (hostProxyMode === 'custom' && !normalized) {
            setInlineSettingsStatus('host-upstream-proxy-status', '请填写代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）', 'error');
            input?.focus();
            return;
        }
        const validationErr = validateHostProxyInput(normalized);
        if (validationErr) {
            setInlineSettingsStatus('host-upstream-proxy-status', validationErr, 'error');
            input?.focus();
            return;
        }
        hostProxyBusy = true;
        updateHostProxyButtons();
        setInlineSettingsStatus('host-upstream-proxy-status', '正在保存…');
        try {
            const latest = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => desktopState.hostWorkspaceConfig);
            const next: HostWorkspaceConfig = structuredClone(latest || {});
            delete next.cat_relay;
            next.upstream_proxy = normalized;
            if ((normalized === 'auto' || normalized === 'off') && next.proxy_mode === 'global') {
                next.proxy_mode = 'rules';
            }
            await invoke<void>('host_workspace_config_put', { payload: next });
            const fresh = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => next);
            hostProxyDirty = false;
            hostWorkspaceConfigLoaded = true;
            renderHostWorkspaceConfig(fresh);
            setInlineSettingsStatus('host-upstream-proxy-status', '');
            setHostProxySaveButtonDone(true);
        } catch (error) {
            setInlineSettingsStatus('host-upstream-proxy-status', '保存失败：' + localizeHostProxyError(error), 'error');
        } finally {
            hostProxyBusy = false;
            updateHostProxyButtons();
        }
    });

    byId('host-max-concurrent')?.addEventListener('input', () => {
        updateHostConcurrencyButtons();
        const check = validateHostConcurrencyInput();
        if (!check.ok) {
            setInlineSettingsStatus('host-max-concurrent-status', check.error, 'error');
        } else if (hostConcurrencyDirty) {
            setInlineSettingsStatus('host-max-concurrent-status', '有未保存的更改');
        } else {
            setInlineSettingsStatus('host-max-concurrent-status', '');
        }
    });

    byId('host-concurrency-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (hostConcurrencyBusy || !isHostCatRelayOnline()) return;
        const input = byId<HTMLInputElement>('host-max-concurrent');
        const check = validateHostConcurrencyInput();
        if (!check.ok) {
            setInlineSettingsStatus('host-max-concurrent-status', check.error || '请输入 1–32 之间的整数', 'error');
            input?.focus();
            return;
        }
        if (!check.dirty) return;
        const val = check.value;
        hostConcurrencyBusy = true;
        updateHostConcurrencyButtons();
        setInlineSettingsStatus('host-max-concurrent-status', '正在保存…');
        try {
            const latest = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => desktopState.hostWorkspaceConfig);
            const next: HostWorkspaceConfig = structuredClone(latest || {});
            delete next.cat_relay;
            next.concurrency = val;
            await invoke<void>('host_workspace_config_put', { payload: next });
            const fresh = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => next);
            hostConcurrencyDirty = false;
            hostWorkspaceConfigLoaded = true;
            renderHostWorkspaceConfig(fresh);
            setInlineSettingsStatus('host-max-concurrent-status', '✓ 已保存并发上限（' + val + '）', 'ok');
        } catch (error) {
            setInlineSettingsStatus('host-max-concurrent-status', '保存失败：' + String(error), 'error');
        } finally {
            hostConcurrencyBusy = false;
            updateHostConcurrencyButtons();
        }
    });

    byId<HTMLDialogElement>('host-config-editor')?.addEventListener('close', () => {
        hostConfigEditorSeq++;
        hostConfigJsonLoading = false;
    });

    byId('host-open-config-json')?.addEventListener('click', async () => {
        if (!isHostCatRelayOnline()) return;
        const dialog = byId<HTMLDialogElement>('host-config-editor');
        const field = byId<HTMLTextAreaElement>('host-config-json');
        const saveBtn = byId<HTMLButtonElement>('host-config-save');
        const discardBtn = byId<HTMLButtonElement>('host-config-discard');
        if (!dialog || !field) return;
        const seq = ++hostConfigEditorSeq;
        hostConfigJsonLoading = true;
        hostConfigConflict = false;
        hostConfigJsonLatestRaw = null;
        hostConfigJsonLatestPretty = null;
        field.readOnly = true;
        field.removeAttribute('aria-invalid');
        field.value = '';
        if (saveBtn) saveBtn.disabled = true;
        if (discardBtn) discardBtn.hidden = true;
        setInlineSettingsStatus('host-config-status', '正在读取完整配置…');
        if (!dialog.open) dialog.showModal();
        try {
            const cfg = await invoke<HostWorkspaceConfig>('host_workspace_config_get');
            if (seq !== hostConfigEditorSeq || !dialog.open) return;
            desktopState.hostWorkspaceConfig = cfg;
            hostWorkspaceConfigLoaded = true;
            hostConfigJsonBase = JSON.stringify(cfg);
            hostConfigJsonBasePretty = JSON.stringify(cfg, null, 2);
            field.value = hostConfigJsonBasePretty;
            field.readOnly = false;
            setInlineSettingsStatus('host-config-status', '已加载当前配置');
            field.focus();
        } catch (error) {
            if (seq !== hostConfigEditorSeq || !dialog.open) return;
            setInlineSettingsStatus('host-config-status', '读取失败：' + String(error), 'error');
        } finally {
            if (seq === hostConfigEditorSeq) {
                hostConfigJsonLoading = false;
                if (hostConfigJsonBase !== null && saveBtn) saveBtn.disabled = true;
            }
        }
    });

    byId('host-config-json')?.addEventListener('input', () => {
        validateHostConfigJson();
    });

    byId('host-config-discard')?.addEventListener('click', () => {
        const field = byId<HTMLTextAreaElement>('host-config-json');
        if (!field || hostConfigJsonBusy) return;
        const wasConflict = hostConfigConflict;
        const targetPretty = hostConfigJsonLatestPretty ?? hostConfigJsonBasePretty;
        hostConfigJsonBase = hostConfigJsonLatestRaw ?? hostConfigJsonBase;
        hostConfigJsonBasePretty = targetPretty;
        hostConfigConflict = false;
        hostConfigJsonLatestRaw = null;
        hostConfigJsonLatestPretty = null;
        field.value = targetPretty;
        field.removeAttribute('aria-invalid');
        validateHostConfigJson();
        setInlineSettingsStatus('host-config-status', wasConflict ? '已载入最新配置' : '已恢复当前配置');
        field.focus();
    });

    byId('host-config-save')?.addEventListener('click', async () => {
        if (hostConfigJsonBusy || hostConfigJsonLoading || hostConfigConflict || !isHostCatRelayOnline()) return;
        const parsed = validateHostConfigJson();
        if (!parsed) {
            byId<HTMLTextAreaElement>('host-config-json')?.focus();
            return;
        }
        const field = byId<HTMLTextAreaElement>('host-config-json');
        const saveBtn = byId<HTMLButtonElement>('host-config-save');
        const discardBtn = byId<HTMLButtonElement>('host-config-discard');
        hostConfigJsonBusy = true;
        if (field) field.readOnly = true;
        if (saveBtn) saveBtn.disabled = true;
        if (discardBtn) discardBtn.disabled = true;
        setInlineSettingsStatus('host-config-status', '正在保存完整配置…');
        try {
            const current = await invoke<HostWorkspaceConfig>('host_workspace_config_get');
            if (hostConfigJsonBase !== null && JSON.stringify(current) !== hostConfigJsonBase) {
                desktopState.hostWorkspaceConfig = current;
                hostWorkspaceConfigLoaded = true;
                hostConfigConflict = true;
                hostConfigJsonLatestRaw = JSON.stringify(current);
                hostConfigJsonLatestPretty = JSON.stringify(current, null, 2);
                renderHostWorkspaceConfig(current, false);
                if (discardBtn) discardBtn.hidden = false;
                setInlineSettingsStatus(
                    'host-config-status',
                    '配置已发生变化。请先复制要保留的修改，再点击「撤销修改」载入当前配置。',
                    'warn'
                );
                return;
            }
            await invoke<void>('host_workspace_config_put', { payload: parsed });
            const fresh = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => parsed);
            desktopState.hostWorkspaceConfig = fresh;
            hostWorkspaceConfigLoaded = true;
            hostProxyDirty = false;
            setHostProxySaveButtonDone(false);
            hostConcurrencyDirty = false;
            setHostCatRelayDirty(false);
            setHostCatRelayLoaded(false);
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            renderHostWorkspaceConfig(fresh, true);
            void loadHostCatRelaySettings(true);
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
            hostConfigConflict = false;
            hostConfigJsonLatestRaw = null;
            hostConfigJsonLatestPretty = null;
            hostConfigJsonBase = JSON.stringify(fresh);
            hostConfigJsonBasePretty = JSON.stringify(fresh, null, 2);
            if (field) field.value = hostConfigJsonBasePretty;
            if (discardBtn) discardBtn.hidden = true;
            setInlineSettingsStatus('host-config-status', '配置已保存', 'ok');
        } catch (error) {
            setInlineSettingsStatus('host-config-status', '保存失败：' + localizeHostProxyError(error), 'error');
        } finally {
            hostConfigJsonBusy = false;
            if (field) field.readOnly = false;
            if (discardBtn) discardBtn.disabled = false;
            if (hostConfigConflict) {
                if (saveBtn) saveBtn.disabled = true;
                if (discardBtn) discardBtn.hidden = false;
            } else if (hostConfigJsonBase !== null) {
                const currentValid = ((): boolean => {
                    try {
                        const obj: unknown = JSON.parse(field?.value || '');
                        return Boolean(obj) && typeof obj === 'object' && !Array.isArray(obj) && JSON.stringify(obj) !== hostConfigJsonBase;
                    } catch {
                        return false;
                    }
                })();
                if (saveBtn) saveBtn.disabled = !currentValid || !isHostCatRelayOnline();
            }
        }
    });

}
