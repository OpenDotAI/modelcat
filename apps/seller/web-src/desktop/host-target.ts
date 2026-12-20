import { byId, guest, invoke } from './dom';
import { desktopState, isLegacyVm } from './state';
import { beginDocking } from './docking';
import { loadGuest } from './guest-bridge';
import { render } from './lifecycle';
import { detachAllNativeTerminals } from './native-terminal';
import { savePage, setCurrentPage } from './navigation';
import { cancelSshAutoReconnect, stopSshHealthPoll } from './ssh-hosts';
import { resetHostNodeCaches } from './index';
import type { ActiveSshHostState, HostTargetSetMode, HostTargetView } from './types';

export function buildTargetGuestUrl(view: HostTargetView | null | undefined): string {
    if (!view?.active_url) return '';
    const url = new URL(view.active_url);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    if (view.token) url.hash = 'token=' + encodeURIComponent(view.token);
    return url.href;
}

export function buildSshGuestUrl(host: ActiveSshHostState): string {
    const url = new URL(host.origin);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    if (host.token) url.hash = 'token=' + encodeURIComponent(host.token);
    return url.href;
}

export function selectedTargetRadio(): 'local_host' | 'remote_vps' {
    const val = byId('target-mode-selector')?.querySelector<HTMLInputElement>('input[name="target-mode"]:checked')?.value;
    return val === 'remote_vps' ? 'remote_vps' : 'local_host';
}

export function syncTargetRemoteTokenToggle(): void {
    const input = byId<HTMLInputElement>('target-remote-token');
    const toggleBtn = byId<HTMLButtonElement>('target-remote-token-toggle');
    if (!input || !toggleBtn) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== 'password') {
        setTargetRemoteTokenVisible(false);
    }
    toggleBtn.hidden = !hasValue;
    toggleBtn.disabled = input.disabled || !hasValue;
}

export function setTargetRemoteTokenVisible(visible: boolean): void {
    const input = byId<HTMLInputElement>('target-remote-token');
    const toggleBtn = byId<HTMLButtonElement>('target-remote-token-toggle');
    if (!input || !toggleBtn) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏远程管理令牌' : '显示远程管理令牌';
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggleBtn, effective ? 'eyeOff' : 'eye');
}

export function isTargetModeDirty(): boolean {
    const selected = selectedTargetRadio();
    if (!desktopState.targetInfo) return true;
    const currentMode = desktopState.targetInfo.mode === 'remote_vps' ? 'remote_vps' : 'local_host';
    if (selected !== currentMode) return true;
    if (selected === 'local_host') {
        const bind = (byId<HTMLInputElement>('target-local-bind')?.value || '').trim() || '127.0.0.1:19701';
        const savedBind = (desktopState.targetInfo.bind || '127.0.0.1:19701').trim();
        return bind !== savedBind;
    }
    const url = (byId<HTMLInputElement>('target-remote-url')?.value || '').trim().replace(/\/+$/, '');
    const savedUrl = (desktopState.targetInfo.remote_url || '').trim().replace(/\/+$/, '');
    const label = (byId<HTMLInputElement>('target-remote-label')?.value || '').trim();
    const savedLabel = (desktopState.targetInfo.remote_label || '').trim();
    const tokenVal = (byId<HTMLInputElement>('target-remote-token')?.value || '').trim();
    if (url !== savedUrl || label !== savedLabel || Boolean(tokenVal)) return true;
    return desktopState.targetInfo.healthy === false;
}

export function updateTargetApplyButton(): void {
    const applyBtn = byId<HTMLButtonElement>('target-mode-apply');
    if (applyBtn) applyBtn.disabled = desktopState.switchingTarget || !isTargetModeDirty();
}

export function updateTargetFormFields(selected: 'local_host' | 'remote_vps'): void {
    const localFields = byId('target-local-fields');
    const remoteFields = byId('target-remote-fields');
    if (!localFields || !remoteFields) return;
    const isLocal = selected === 'local_host';
    const isRemote = selected === 'remote_vps';
    localFields.hidden = !isLocal;
    remoteFields.hidden = !isRemote;
    const localBind = byId<HTMLInputElement>('target-local-bind');
    if (localBind) {
        localBind.disabled = !isLocal;
        localBind.required = isLocal;
    }
    const remoteUrl = byId<HTMLInputElement>('target-remote-url');
    if (remoteUrl) {
        remoteUrl.disabled = !isRemote;
        remoteUrl.required = isRemote;
    }
    for (const id of ['target-remote-token', 'target-remote-label']) {
        const el = byId<HTMLInputElement>(id);
        if (el) el.disabled = !isRemote;
    }
    if (!isRemote) setTargetRemoteTokenVisible(false);
    syncTargetRemoteTokenToggle();
    updateTargetApplyButton();
}

export function setTargetModeEditorOpen(open: boolean): void {
    const editor = byId('target-mode-editor');
    const toggleBtn = byId<HTMLButtonElement>('target-mode-toggle');
    if (!editor || !toggleBtn) return;
    const expanded = Boolean(open);
    editor.hidden = !expanded;
    toggleBtn.setAttribute('aria-expanded', String(expanded));
    if (!expanded) setTargetRemoteTokenVisible(false);
}

export function syncTargetUi(view: HostTargetView | null | undefined): void {
    if (!view) return;
    const uiMode: 'local_host' | 'remote_vps' = view.mode === 'remote_vps' ? 'remote_vps' : 'local_host';
    const selector = byId('target-mode-selector');
    if (selector) {
        const radio = selector.querySelector<HTMLInputElement>('input[value="' + uiMode + '"]');
        if (radio) radio.checked = true;
    }
    const localBind = byId<HTMLInputElement>('target-local-bind');
    if (localBind && view.bind) localBind.value = view.bind;
    const remoteUrl = byId<HTMLInputElement>('target-remote-url');
    if (remoteUrl && view.remote_url != null) remoteUrl.value = view.remote_url;
    const remoteLabel = byId<HTMLInputElement>('target-remote-label');
    if (remoteLabel) remoteLabel.value = view.remote_label || '';
    const remoteToken = byId<HTMLInputElement>('target-remote-token');
    if (remoteToken) {
        remoteToken.placeholder = view.has_remote_token
            ? '已保存管理令牌（留空保持不变）'
            : '输入远程节点的 control.token';
    }
    updateTargetFormFields(uiMode);
    const badge = byId('target-mode-badge');
    const endpoint = byId('target-mode-endpoint');
    const caption = byId('target-mode-caption');
    if (badge && window.modelcatVisuals) {
        if (view.mode === 'local_host') {
            window.modelcatVisuals.stateBadge(
                badge,
                view.healthy ? 'online' : 'idle',
                view.healthy ? '本机模式' : '本机模式（未启动）'
            );
            if (endpoint) {
                const bind = view.healthy ? (view.bind || '127.0.0.1:19701') : '';
                endpoint.textContent = bind;
                endpoint.hidden = !bind;
            }
            if (caption) {
                caption.textContent = view.healthy
                    ? '本地模型网关运行在此 Mac 上'
                    : '本地节点尚未启动，启动工作区后即可使用';
            }
        } else if (view.mode === 'remote_vps') {
            window.modelcatVisuals.stateBadge(
                badge,
                view.healthy ? 'online' : 'pending',
                view.healthy ? '远程节点' : '远程节点（待连接）'
            );
            if (endpoint) {
                const label = (view.remote_label || '').trim();
                endpoint.textContent = label;
                endpoint.hidden = !label;
            }
            if (caption) {
                caption.textContent = view.remote_url
                    ? '当前通过远程管理令牌连接到云端节点（' + view.remote_url + '）'
                    : '当前通过远程管理令牌连接到云端节点';
            }
        } else {
            window.modelcatVisuals.stateBadge(
                badge,
                desktopState.running ? 'online' : 'idle',
                desktopState.running ? '工作区运行中' : '工作区'
            );
            if (endpoint) {
                endpoint.textContent = '';
                endpoint.hidden = true;
            }
            if (caption) caption.textContent = '独立工作区运行环境';
        }
    }
    for (const el of document.querySelectorAll<HTMLElement>('[data-legacy-vm-only]')) {
        el.hidden = view.mode !== 'legacy_vm';
    }
    if (view.mode !== 'legacy_vm') {
        const exitStatus = byId('exit-save-status');
        const settingsError = byId('settings-error');
        const exitRetry = byId('exit-retry');
        if (exitStatus) exitStatus.textContent = '';
        if (settingsError) {
            settingsError.textContent = '';
            settingsError.hidden = true;
        }
        if (exitRetry) exitRetry.hidden = true;
    }
}

export function updateConnectivity(): void {
    const offline = navigator.onLine === false;
    const internetStatus = byId('internet-status');
    if (internetStatus) internetStatus.hidden = !isLegacyVm() || !desktopState.verified || !offline;
    if (isLegacyVm() && !desktopState.verified && !desktopState.verifying) {
        const feedback = byId('platform-status');
        if (feedback) {
            if (offline) {
                feedback.textContent = '当前离线。首次验证需要联网，请连接网络后重试。';
                desktopState.verificationInterrupted = true;
            } else if (desktopState.verificationInterrupted) {
                feedback.textContent = '网络已恢复，可以继续验证。';
            } else if (!desktopState.verificationFailed) {
                feedback.textContent = '';
            }
        }
    }
}

export function initHostTarget(): void {
    byId('target-remote-token-toggle')?.addEventListener('click', () => {
        const input = byId<HTMLInputElement>('target-remote-token');
        if (input && !input.disabled && input.value.length > 0) setTargetRemoteTokenVisible(input.type === 'password');
    });
    syncTargetRemoteTokenToggle();

    byId('target-mode-toggle')?.addEventListener('click', () => {
        const editor = byId('target-mode-editor');
        if (!editor) return;
        setTargetModeEditorOpen(editor.hidden);
    });

    byId('target-mode-cancel')?.addEventListener('click', () => {
        setTargetModeEditorOpen(false);
        byId('target-mode-toggle')?.focus({ preventScroll: true });
    });

    byId('target-mode-selector')?.addEventListener('change', () => {
        updateTargetFormFields(selectedTargetRadio());
        const feedback = byId('target-mode-status');
        if (feedback) feedback.textContent = '';
    });

    for (const id of ['target-local-bind', 'target-remote-url', 'target-remote-token', 'target-remote-label']) {
        byId(id)?.addEventListener('input', () => {
            if (id === 'target-remote-token') syncTargetRemoteTokenToggle();
            updateTargetApplyButton();
            const feedback = byId('target-mode-status');
            if (feedback) feedback.textContent = '';
        });
    }

    byId('target-mode-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (desktopState.switchingTarget || !isTargetModeDirty()) return;
        const feedback = byId('target-mode-status');
        const selected = selectedTargetRadio();
        let mode: HostTargetSetMode;
        let remoteToken: string | null = null;
        if (selected === 'local_host') {
            const bind = (byId<HTMLInputElement>('target-local-bind')?.value || '').trim() || '127.0.0.1:19701';
            mode = { mode: 'local_host', bind };
        } else {
            const remoteUrlInput = byId<HTMLInputElement>('target-remote-url');
            const baseUrl = (remoteUrlInput?.value || '').trim();
            const label = (byId<HTMLInputElement>('target-remote-label')?.value || '').trim();
            const tokenInput = (byId<HTMLInputElement>('target-remote-token')?.value || '').trim();
            if (!baseUrl) {
                if (feedback) feedback.textContent = '请输入远程 VPS 地址（https://...）';
                remoteUrlInput?.focus();
                return;
            }
            mode = { mode: 'remote_vps', base_url: baseUrl, label: label || null };
            remoteToken = tokenInput || null;
        }

        desktopState.switchingTarget = true;
        if (feedback) feedback.textContent = selected === 'remote_vps' ? '正在验证并连接远程节点…' : '正在切换连接目标…';
        render();
        try {
            const view = await invoke<HostTargetView>('host_target_set', { mode, remoteToken });
            const tokenField = byId<HTMLInputElement>('target-remote-token');
            if (tokenField) tokenField.value = '';
            setTargetRemoteTokenVisible(false);
            syncTargetRemoteTokenToggle();
            desktopState.guestReady = false;
            desktopState.guestOrigin = '';
            detachAllNativeTerminals();
            guest?.removeAttribute('src');
            desktopState.activeSshHost = null;
            cancelSshAutoReconnect();
            stopSshHealthPoll();
            desktopState.targetMode = view.mode;
            desktopState.targetInfo = view;
            desktopState.bootFailed = false;
            resetHostNodeCaches();
            setTargetModeEditorOpen(false);
            syncTargetUi(view);
            if (view.mode === 'local_host') {
                desktopState.verified = true;
                desktopState.ready = true;
                desktopState.running = true;
                desktopState.busy = false;
                desktopState.stopping = false;
                desktopState.startFailed = false;
                desktopState.runtimeHealth = { vm_running: true, node_running: true };
                if (feedback) feedback.textContent = '已切换到本机模式（' + (view.bind || '') + '）';
                setCurrentPage('overview');
                savePage();
                beginDocking('stage', '启动本地服务');
                render();
                loadGuest(buildTargetGuestUrl(view), 'overview');
            } else {
                desktopState.verified = true;
                desktopState.ready = true;
                desktopState.running = Boolean(view.active_url) && view.healthy !== false;
                desktopState.busy = false;
                desktopState.stopping = false;
                desktopState.startFailed = false;
                desktopState.bootFailed = Boolean(view.active_url) && view.healthy === false;
                desktopState.runtimeHealth = { vm_running: true, node_running: view.healthy !== false };
                if (feedback) feedback.textContent = '已连接到远程 VPS';
                setCurrentPage('overview');
                savePage();
                if (view.active_url && view.healthy !== false) beginDocking('stage', '连接远程节点');
                render();
                if (view.active_url) loadGuest(buildTargetGuestUrl(view), 'overview');
            }
        } catch (error) {
            if (feedback) feedback.textContent = '切换失败：' + String(error);
        } finally {
            desktopState.switchingTarget = false;
            render();
        }
    });
}
