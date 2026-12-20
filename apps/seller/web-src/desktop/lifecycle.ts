import { byId, guest, invoke, navigation, params, status, toggle } from './dom';
import { desktopState, isLegacyVm, isLocalHost, resetDesktopViewportScroll, usesGuest } from './state';
import {
    advanceDockingToRoute,
    beginDocking,
    cancelDocking,
    getDockingState,
    getDockingStep,
    setDockingStep,
} from './docking';
import { buildTargetGuestUrl, syncTargetUi, updateConnectivity, updateTargetApplyButton } from './host-target';
import { clearGuestLoadTimer, loadGuest } from './guest-bridge';
import {
    clearReturnPath,
    focusSettingsSection,
    getCurrentPage,
    hostOrigin,
    openPage,
    openSettingsTab,
    rememberOrigin,
    renderNavigation,
    savePage,
    setCurrentPage,
} from './navigation';
import { syncHostCatRelayPanel } from './cat-relay';
import { syncMenuBarStatus } from './menu-bar';
import { detachAllNativeTerminals } from './native-terminal';
import { syncHostWorkspaceConfigPanel } from './workspace-config';
import type { HostTargetView, SshHostsListResponse, VmLimitKey, VmLimits, VmResourcesResponse } from './types';

export function render(): void {
    const sshActive = desktopState.activeSshHost !== null;
    const legacy = !sshActive && isLegacyVm();
    const local = !sshActive && isLocalHost();
    const signIn = legacy && desktopState.ready && !desktopState.verified && getCurrentPage() !== 'settings';
    const showWorkspace = !sshActive && desktopState.ready && getCurrentPage() === 'overview' && (
        (legacy && desktopState.verified)
        || (local && (!desktopState.running || desktopState.stopping || desktopState.starting || desktopState.handingOff))
    );
    const showGuest = desktopState.guestReady && usesGuest(getCurrentPage());
    const waitingForDirectGuest = !legacy && !showWorkspace && (!desktopState.ready || (usesGuest(getCurrentPage()) && !desktopState.guestReady && !desktopState.bootFailed && !(desktopState.activeSshHost?.disconnected)));
    const showDirectOffline = !legacy && !sshActive && desktopState.ready && !showGuest && !waitingForDirectGuest && !showWorkspace && getCurrentPage() !== 'settings' && getCurrentPage() !== 'egress' && getCurrentPage() !== 'remote';

    if (showGuest) {
        resetDesktopViewportScroll();
    }
    document.body.toggleAttribute('data-guest-visible', showGuest);
    if (guest) guest.inert = !showGuest;
    const stageMain = document.querySelector<HTMLElement>('.desktop-stage > main');
    if (stageMain) stageMain.hidden = showGuest;
    document.body.dataset.entry = !desktopState.ready ? 'loading' : signIn ? 'login' : desktopState.verified ? 'workspace' : 'settings';
    renderNavigation();
    syncMenuBarStatus();

    const bootLoader = byId('boot-loader');
    const bootText = byId('boot-loader-text');
    if (bootLoader) {
        bootLoader.hidden = !waitingForDirectGuest || getDockingState() !== 'idle';
        if (bootText) {
            bootText.textContent = desktopState.activeSshHost
                ? '正在连接 SSH 主机 ' + desktopState.activeSshHost.name + '…'
                : desktopState.targetMode === 'remote_vps'
                    ? '正在连接远程 ModelCat VPS…'
                    : '正在启动本机工作区…';
        }
    }
    const hostHeading = byId('host-heading');
    if (hostHeading) {
        hostHeading.hidden = showGuest || waitingForDirectGuest || signIn;
    }

    const entryEl = byId('entry');
    if (entryEl) entryEl.hidden = !signIn;
    const platformEl = byId('platform');
    if (platformEl) platformEl.hidden = !signIn;
    const workspaceEl = byId('workspace');
    if (workspaceEl) workspaceEl.hidden = !showWorkspace;
    const backToSignInEl = byId('back-to-sign-in');
    if (backToSignInEl) backToSignInEl.hidden = !legacy || desktopState.verified || getCurrentPage() !== 'settings';
    const accountEl = byId('account');
    if (accountEl) accountEl.hidden = !legacy || !desktopState.verified || getCurrentPage() !== 'account';
    const platformLogoutBtn = byId<HTMLButtonElement>('platform-logout');
    if (platformLogoutBtn) platformLogoutBtn.disabled = !legacy || !desktopState.verified || desktopState.busy;
    const egressPane = byId('egress');
    if (egressPane) egressPane.hidden = signIn || getCurrentPage() !== 'egress';
    const remotePane = byId('remote');
    if (remotePane) remotePane.hidden = signIn || getCurrentPage() !== 'remote';
    const settingsEl = byId('settings');
    if (settingsEl) settingsEl.hidden = getCurrentPage() !== 'settings';
    const toolsEl = byId('tools');
    if (toolsEl) toolsEl.hidden = !legacy || !desktopState.verified || getCurrentPage() !== 'tools';
    window.vmMonitor?.setVisible(legacy && desktopState.verified && desktopState.running && !desktopState.stopping && getCurrentPage() === 'tools');

    const legacyOffline = legacy && desktopState.ready && desktopState.verified && getCurrentPage() !== 'overview' && !navigation.pageFor(getCurrentPage())?.host && !showGuest;
    const offlineEl = byId('offline');
    if (offlineEl) offlineEl.hidden = !(showDirectOffline || legacyOffline);

    const feedback = byId(showWorkspace ? 'workspace-feedback' : 'host-feedback');
    if (status && feedback && status.parentNode !== feedback) feedback.append(status);

    const toolsStart = byId<HTMLButtonElement>('tools-start-workspace');
    const toolVmState = byId('tool-vm-state');
    if (toolVmState) {
        toolVmState.textContent = !legacy
            ? '当前为本机模式'
            : desktopState.starting ? '启动中' : desktopState.stopping ? '停止中' : desktopState.running ? '运行中' : desktopState.ready && !desktopState.busy ? '已停止' : '正在检查…';
    }
    const toolsNetwork = byId<HTMLButtonElement>('tools-network');
    if (toolsNetwork) {
        toolsNetwork.disabled = desktopState.busy || !desktopState.verified;
        toolsNetwork.textContent = desktopState.running ? '网络设置' : '启动并设置网络';
    }
    if (toolsStart) {
        toolsStart.hidden = !legacy || !desktopState.ready || desktopState.running;
        toolsStart.disabled = desktopState.busy;
        const toolsStartSpan = toolsStart.querySelector('span');
        if (toolsStartSpan) toolsStartSpan.textContent = desktopState.starting ? '正在启动…' : '启动工作区';
    }
    if (legacy && !desktopState.running && getCurrentPage() === 'tools') renderToolWorkspaceState();

    window.modelcatVisuals?.stateBadge(
        byId('account-state'),
        !legacy ? 'online' : desktopState.verified ? 'online' : 'idle',
        !legacy ? '本机模式（免平台登录）' : !desktopState.ready ? '正在检查' : desktopState.verified ? 'CAT API Key 已验证' : '尚未验证'
    );
    const pathLabel = byId('path-label');
    if (pathLabel) pathLabel.textContent = desktopState.directory || '正在读取';
    const chooseBtn = byId<HTMLButtonElement>('choose');
    if (chooseBtn) chooseBtn.disabled = !legacy || desktopState.busy || desktopState.running || !desktopState.verified;
    const storageHint = byId('storage-hint');
    if (storageHint) {
        storageHint.textContent = !legacy ? '' : desktopState.running ? '停止工作区后可以更换目录。' : !desktopState.verified && desktopState.ready ? '验证平台账号后可以选择目录。' : '';
        storageHint.hidden = !storageHint.textContent;
    }

    const start = byId<HTMLButtonElement>('start');
    const localStopped = local && desktopState.ready && !desktopState.running && !desktopState.busy && !desktopState.stopping && !desktopState.starting && !desktopState.handingOff;
    if (start) {
        start.setAttribute('aria-disabled', String(desktopState.busy || desktopState.handingOff));
        start.dataset.state = desktopState.starting || desktopState.handingOff
            ? 'starting'
            : desktopState.stopping
                ? 'pending'
                : localStopped
                    ? 'stopped'
                    : desktopState.busy && !desktopState.running
                        ? 'checking'
                        : desktopState.running
                            ? 'online'
                            : 'idle';
        const action = byId('workspace-action');
        const label = desktopState.handingOff
            ? '正在打开概览'
            : desktopState.stopping
                ? '停止中'
                : desktopState.starting
                    ? '启动中'
                    : desktopState.running
                        ? '打开概览'
                        : desktopState.busy
                            ? '正在检查工作区'
                            : desktopState.startFailed
                                ? '重试启动工作区'
                                : local
                                    ? '点击启动工作区'
                                    : '启动工作区';
        if (action) {
            action.textContent = label;
            action.hidden = desktopState.handingOff || !(desktopState.starting || desktopState.stopping || localStopped);
        }
        start.setAttribute('aria-label', label);
        start.title = label;
        const overlay = byId('workspace-power');
        if (overlay) {
            overlay.hidden = start.dataset.state !== 'idle' && start.dataset.state !== 'stopped';
            window.modelcatVisuals?.setIcon(overlay, 'power');
        }
    }

    const offlineTitle = byId('offline-title');
    if (offlineTitle) {
        offlineTitle.textContent = !legacy
            ? (desktopState.targetMode === 'remote_vps'
                ? '无法连接到远程 VPS'
                : desktopState.bootFailed
                    ? '本地节点未就绪'
                    : desktopState.starting
                        ? '工作区正在启动'
                        : desktopState.running
                            ? '正在打开工作区'
                            : '工作区已停止')
            : desktopState.starting ? '工作区正在启动' : desktopState.running ? '正在打开工作区' : '工作区已停止';
    }
    const offlineDetail = byId('offline-detail');
    if (offlineDetail) {
        offlineDetail.textContent = !legacy
            ? (desktopState.targetMode === 'remote_vps'
                ? '目标地址：' + (desktopState.targetInfo?.active_url || '未配置') + '。请在「设置 → 通用」中检查地址与令牌，或切回本机模式。'
                : desktopState.bootFailed
                    ? '未能连接到 ' + (desktopState.targetInfo?.active_url || 'http://127.0.0.1:19701') + '，请在「设置 → 通用」中检查监听地址或重试。'
                    : desktopState.starting || desktopState.running
                        ? '准备就绪后将自动打开此页。'
                        : '启动本机工作区后，即可使用此功能。')
            : desktopState.starting || desktopState.running ? '准备就绪后将自动打开此页。' : '启动本机工作区后，即可使用此功能。';
    }
    const offlineStart = byId<HTMLButtonElement>('offline-start');
    if (offlineStart) {
        offlineStart.hidden = !(legacy || local || (desktopState.targetMode === 'remote_vps' && desktopState.bootFailed));
        offlineStart.disabled = desktopState.busy || (desktopState.running && !desktopState.bootFailed && getCurrentPage() !== 'tools');
        const offlineStartLabel = desktopState.bootFailed ? '重新连接' : '启动工作区';
        if (offlineStart.textContent !== offlineStartLabel) {
            offlineStart.replaceChildren(document.createTextNode(offlineStartLabel));
            window.modelcatVisuals?.setIcon(offlineStart, desktopState.bootFailed ? 'refresh' : 'play');
        }
    }
    const offlineSettings = byId('offline-settings');
    if (offlineSettings) offlineSettings.hidden = legacy;

    for (const el of document.querySelectorAll<HTMLElement>('[data-legacy-vm-only]')) {
        el.hidden = !legacy;
    }
    updateTargetApplyButton();
    syncHostCatRelayPanel();
    syncHostWorkspaceConfigPanel();
    updateConnectivity();
}

export function renderToolWorkspaceState(): void {
    const pending = desktopState.busy && !desktopState.startFailed;
    window.modelcatVisuals?.stateBadge(
        byId('tool-status'),
        pending ? 'pending' : 'offline',
        desktopState.starting ? '工作区启动中' : pending ? '正在检查工作区…' : desktopState.startFailed ? '工作区启动失败' : '工作区已停止'
    );
}

export function showStartupStage(message: string): void {
    clearTimeout(desktopState.stageTimer);
    const statusEl = status;
    if (!statusEl || statusEl.textContent === message) return;
    const show = (): void => {
        desktopState.stageShownAt = performance.now();
        statusEl.textContent = message;
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            statusEl.animate(
                [{ opacity: 0.45, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }],
                { duration: 160, easing: 'ease-out' }
            );
        }
    };
    const delay = desktopState.stageShownAt + 900 - performance.now();
    if (delay > 0) desktopState.stageTimer = setTimeout(show, delay);
    else show();
}

export async function startWorkspace(): Promise<void> {
    if (desktopState.targetMode === 'remote_vps') return;
    if (isLegacyVm() && (desktopState.busy || !desktopState.verified)) return;
    if (isLocalHost() && desktopState.busy) return;
    desktopState.busy = true;
    desktopState.starting = true;
    desktopState.allowArrivalMotion = getCurrentPage() === 'overview' && !document.hidden && document.hasFocus();
    desktopState.startFailed = false;
    desktopState.bootFailed = false;
    desktopState.stageShownAt = -Infinity;
    const dockDuringStart = getCurrentPage() === 'overview' || !navigation.pageFor(getCurrentPage())?.host;
    if (dockDuringStart) beginDocking('stage', '启动本地服务');
    render();
    showStartupStage(isLocalHost() ? '正在启动本机工作区…' : '正在检查工作区…');
    try {
        let url = '';
        if (isLocalHost()) {
            const started = await invoke<HostTargetView>('host_start_local');
            if (desktopState.stopping) {
                cancelDocking();
                return;
            }
            desktopState.targetInfo = started;
            syncTargetUi(started);
            desktopState.verified = true;
            desktopState.ready = true;
            desktopState.running = true;
            desktopState.runtimeHealth = { vm_running: true, node_running: true };
            url = buildTargetGuestUrl(started);
            if (!url) throw new Error('本机工作区未返回有效访问地址');
        } else {
            url = await invoke<string>('vm_start', { directory: desktopState.directory });
            if (desktopState.stopping) {
                cancelDocking();
                return;
            }
            desktopState.running = true;
        }
        if (getCurrentPage() === 'overview' || !navigation.pageFor(getCurrentPage())?.host) {
            desktopState.handingOff = getCurrentPage() === 'overview';
            desktopState.guestReady = false;
            if (status) status.textContent = desktopState.handingOff ? '正在打开首页…' : '';
            advanceDockingToRoute();
            loadGuest(url, getCurrentPage(), desktopState.handingOff && desktopState.allowArrivalMotion);
        } else {
            cancelDocking();
            if (status) status.textContent = '';
            if (getCurrentPage() === 'tools' && isLegacyVm()) window.modelcatUpdateTools?.(desktopState.running);
        }
    } catch (error) {
        cancelDocking();
        desktopState.handingOff = false;
        desktopState.startFailed = !desktopState.running;
        desktopState.bootFailed = !desktopState.running && isLocalHost();
        if (status) status.textContent = String(error);
    } finally {
        desktopState.busy = desktopState.stopping;
        desktopState.starting = false;
        clearTimeout(desktopState.stageTimer);
        render();
    }
}

export async function retryRemoteVps(): Promise<void> {
    if (desktopState.targetMode !== 'remote_vps' || desktopState.busy) return;
    desktopState.busy = true;
    desktopState.bootFailed = false;
    if (status) status.textContent = '正在重新连接远程 VPS…';
    beginDocking('stage', '连接远程节点');
    render();
    try {
        const view = await invoke<HostTargetView>('host_target_get');
        desktopState.targetInfo = view;
        syncTargetUi(view);
        if (!view?.active_url || view.healthy === false) {
            desktopState.running = false;
            desktopState.bootFailed = true;
            cancelDocking();
            if (status) status.textContent = '无法连接到远程 VPS，请检查地址、服务状态或管理令牌。';
            return;
        }
        desktopState.running = true;
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        desktopState.runtimeHealth = { vm_running: true, node_running: true };
        if (status) status.textContent = '';
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(view), usesGuest(getCurrentPage()) ? getCurrentPage() : 'overview');
    } catch (error) {
        cancelDocking();
        desktopState.running = false;
        desktopState.bootFailed = true;
        if (status) status.textContent = String(error);
    } finally {
        desktopState.busy = false;
        render();
    }
}

function getVmLimitInput(form: HTMLFormElement, key: VmLimitKey): HTMLInputElement | null {
    const item = form.elements.namedItem(key);
    return item instanceof HTMLInputElement ? item : null;
}

export function syncResourceControls(): void {
    const form = byId<HTMLFormElement>('vm-limits');
    if (!form) return;
    for (const button of form.querySelectorAll<HTMLButtonElement>('[data-step]')) {
        const input = button.parentElement?.querySelector<HTMLInputElement>('input');
        if (!input) continue;
        button.disabled = button.dataset.step === '-1'
            ? input.valueAsNumber <= Number(input.min)
            : Boolean(input.max) && input.valueAsNumber >= Number(input.max);
    }
    const submitBtn = form.querySelector<HTMLButtonElement>('[type=submit]');
    if (submitBtn) {
        submitBtn.disabled = ![...form.querySelectorAll<HTMLInputElement>('input')].some(input => input.value !== input.defaultValue) || !form.checkValidity();
    }
}

export async function loadVmLimits(limits?: VmLimits): Promise<void> {
    if (!isLegacyVm()) return;
    const form = byId<HTMLFormElement>('vm-limits');
    const feedback = byId('limits-feedback');
    const fields = form?.querySelector<HTMLFieldSetElement>('fieldset');
    if (!form || !feedback || !fields) return;
    fields.disabled = true;
    try {
        const data = await invoke<VmResourcesResponse>('vm_resources', limits ? { limits } : {});
        const saved = data.limits;
        const keys: readonly VmLimitKey[] = ['cpus', 'memory_gib', 'disk_gib'];
        for (const key of keys) {
            const input = getVmLimitInput(form, key);
            if (input) {
                const strVal = String(saved[key]);
                input.defaultValue = strVal;
                input.value = strVal;
            }
        }
        const cpusInput = getVmLimitInput(form, 'cpus');
        const memInput = getVmLimitInput(form, 'memory_gib');
        const diskInput = getVmLimitInput(form, 'disk_gib');
        if (cpusInput) cpusInput.max = String(data.max_cpu);
        if (memInput) memInput.max = String(data.max_memory);
        if (diskInput) diskInput.min = String(data.min_disk);
        const summaryEl = byId('resource-summary');
        if (summaryEl) {
            summaryEl.textContent = saved.cpus + ' 核，' + saved.memory_gib + ' GiB 内存，' + saved.disk_gib + ' GiB 磁盘';
        }
        const pending = keys.some(key => saved[key] !== data.current[key]);
        feedback.textContent = pending ? '已保存，下次启动生效' : limits ? '资源设置已保存' : '';
        fields.disabled = false;
        syncResourceControls();
    } catch (error) {
        feedback.textContent = String(error);
        const cpusInput = getVmLimitInput(form, 'cpus');
        fields.disabled = !cpusInput?.value;
    }
    feedback.hidden = !feedback.textContent;
}


export async function updateStopOnExit(enabled?: boolean): Promise<void> {
    if (!isLegacyVm()) return;
    const error = byId('settings-error');
    const retry = byId<HTMLButtonElement>('exit-retry');
    const feedback = byId('exit-save-status');
    if (toggle) toggle.disabled = true;
    if (retry) retry.hidden = true;
    if (error) error.hidden = true;
    if (feedback) feedback.textContent = enabled === undefined ? '' : '正在保存运行偏好…';
    try {
        desktopState.savedStopOnExit = await invoke<boolean>('vm_stop_on_exit', enabled === undefined ? {} : { enabled });
        if (!isLegacyVm()) return;
        if (toggle) {
            toggle.checked = desktopState.savedStopOnExit;
            toggle.disabled = false;
        }
        if (enabled !== undefined && feedback) {
            feedback.textContent = desktopState.savedStopOnExit ? '已保存，退出时会关闭工作区。' : '已保存，退出后工作区将继续运行。';
        }
    } catch (failure) {
        if (!isLegacyVm()) return;
        if (feedback) feedback.textContent = '';
        if (error) {
            error.textContent = String(failure);
            error.hidden = false;
        }
        if (toggle) toggle.checked = desktopState.savedStopOnExit;
        if (retry) retry.hidden = false;
    }
}

export async function restoreLocalHost(): Promise<void> {
    const action = params.get('action');
    if (action === 'stopped' || action === 'stop') {
        params.delete('action');
        const query = params.toString();
        history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
    }
    if (action === 'stopped') {
        cancelDocking(true);
        if (desktopState.targetInfo) {
            desktopState.targetInfo = { ...desktopState.targetInfo, healthy: false };
            syncTargetUi(desktopState.targetInfo);
        }
        desktopState.verified = true;
        desktopState.ready = true;
        desktopState.running = false;
        desktopState.busy = false;
        desktopState.stopping = false;
        desktopState.starting = false;
        desktopState.handingOff = false;
        desktopState.startFailed = false;
        desktopState.bootFailed = false;
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        if (guest) guest.src = 'about:blank';
        desktopState.runtimeHealth = { vm_running: false, node_running: false };
        if (status) status.textContent = params.get('status') || '';
        setCurrentPage('overview');
        savePage();
        render();
        return;
    }
    if (action === 'stop') {
        cancelDocking(true);
        desktopState.verified = true;
        desktopState.ready = true;
        desktopState.running = true;
        desktopState.busy = false;
        desktopState.stopping = false;
        setCurrentPage('overview');
        await stopWorkspace();
        return;
    }
    const started = await invoke<HostTargetView>('host_start_local');
    desktopState.targetInfo = started;
    syncTargetUi(started);
    desktopState.verified = true;
    desktopState.ready = true;
    desktopState.running = true;
    desktopState.busy = false;
    desktopState.stopping = false;
    desktopState.startFailed = false;
    desktopState.bootFailed = false;
    desktopState.runtimeHealth = { vm_running: true, node_running: true };
    if (status) status.textContent = params.get('status') || '';
    const rawHash = (location.hash || '').replace(/^#/, '').trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith('token=') ? rawHash : '';
    const requestedPageRaw = navigation.pageFor(params.get('page'))?.id || 'overview';
    const requestedSection = params.get('section') || params.get('tab') || (requestedPageRaw === 'settings' ? hashSection : '');
    if (params.has('section') || params.has('tab') || (requestedPageRaw === 'settings' && hashSection)) {
        params.delete('section');
        params.delete('tab');
        const query = params.toString();
        history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
    }
    setCurrentPage(requestedPageRaw === 'tools'
        ? 'local'
        : requestedPageRaw === 'account'
            ? 'overview'
            : requestedPageRaw === 'network'
                ? 'remote'
                : requestedPageRaw);
    savePage();
    render();
    if (getCurrentPage() === 'settings') {
        if (requestedSection) focusSettingsSection(requestedSection);
        else openSettingsTab('cat');
    } else if (getCurrentPage() === 'remote' || getCurrentPage() === 'egress') {
        syncHostCatRelayPanel(true);
    }
    if (usesGuest(getCurrentPage())) {
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(started), getCurrentPage());
    } else {
        cancelDocking(true);
    }
}

export async function restoreRemoteVps(target: HostTargetView): Promise<void> {
    desktopState.verified = true;
    desktopState.ready = true;
    desktopState.running = Boolean(target.active_url);
    desktopState.busy = false;
    desktopState.stopping = false;
    desktopState.startFailed = false;
    desktopState.bootFailed = !target.active_url;
    desktopState.runtimeHealth = { vm_running: true, node_running: target.healthy !== false };
    if (status) status.textContent = params.get('status') || '';
    const rawHash = (location.hash || '').replace(/^#/, '').trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith('token=') ? rawHash : '';
    const requestedPageRaw = navigation.pageFor(params.get('page'))?.id || 'overview';
    const requestedSection = params.get('section') || params.get('tab') || (requestedPageRaw === 'settings' ? hashSection : '');
    if (params.has('section') || params.has('tab') || (requestedPageRaw === 'settings' && hashSection)) {
        params.delete('section');
        params.delete('tab');
        const query = params.toString();
        history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
    }
    if (!target.active_url) {
        cancelDocking(true);
        setCurrentPage('settings');
        savePage();
        render();
        focusSettingsSection('runtime');
        return;
    }
    setCurrentPage(requestedPageRaw === 'tools'
        ? 'local'
        : requestedPageRaw === 'account'
            ? 'overview'
            : requestedPageRaw === 'network'
                ? 'remote'
                : requestedPageRaw);
    savePage();
    render();
    if (getCurrentPage() === 'settings') {
        if (requestedSection) focusSettingsSection(requestedSection);
        else openSettingsTab('cat');
    } else if (getCurrentPage() === 'remote' || getCurrentPage() === 'egress') {
        syncHostCatRelayPanel(true);
    }
    if (usesGuest(getCurrentPage())) {
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(target), getCurrentPage());
    } else {
        cancelDocking(true);
    }
}

export async function restoreLegacyVm(): Promise<void> {
    void updateStopOnExit();
    desktopState.verified = await invoke<boolean>('vm_platform_verified');
    if (!desktopState.verified) {
        cancelDocking(true);
        const market = new URL('/market', await invoke<string>('vm_platform_gateway'));
        const platformLink = byId<HTMLAnchorElement>('platform-link');
        if (platformLink) platformLink.href = market.href;
        const platformHost = byId('platform-host');
        if (platformHost) platformHost.textContent = market.host;
    }
    desktopState.directory = await invoke<string>(desktopState.verified ? 'vm_workspace_directory' : 'vm_default_directory');
    desktopState.ready = true;
    desktopState.busy = desktopState.verified;
    if (status) status.textContent = params.get('status') || '';
    const rawHash = (location.hash || '').replace(/^#/, '').trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith('token=') ? rawHash : '';
    const requestedPage = navigation.pageFor(params.get('page'))?.id;
    const requestedSection = params.get('section') || params.get('tab') || (requestedPage === 'settings' ? hashSection : '');
    if (params.has('section') || params.has('tab') || (requestedPage === 'settings' && hashSection)) {
        params.delete('section');
        params.delete('tab');
        const query = params.toString();
        history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
    }
    await openPage(
        requestedPage && requestedPage !== 'network' ? requestedPage : 'overview',
        false,
        undefined,
        requestedSection ? { section: requestedSection } : null
    );
    if (!desktopState.verified && getCurrentPage() === 'overview') byId<HTMLInputElement>('key')?.focus();
    if (!desktopState.verified) return;
    desktopState.running = await invoke<boolean>('vm_attach_workspace', { directory: desktopState.directory });
    desktopState.busy = false;
    render();
    if (!desktopState.running) cancelDocking(true);
    if (desktopState.running) {
        if (params.get('action') === 'stop') {
            cancelDocking(true);
            await stopWorkspace();
            return;
        }
        if (getCurrentPage() === 'tools') window.modelcatUpdateTools?.(desktopState.running);
        if ((getCurrentPage() === 'overview' && !params.has('status')) || !navigation.pageFor(getCurrentPage())?.host) await openPage(getCurrentPage());
        else cancelDocking(true);
    }
}

export async function restore(): Promise<void> {
    try {
        if (desktopState.activeSshHost === null) {
            await invoke<SshHostsListResponse>('ssh_host_disconnect').catch(() => {});
        }
        const target = await invoke<HostTargetView>('host_target_get');
        desktopState.targetMode = target?.mode || 'local_host';
        desktopState.targetInfo = target;
        syncTargetUi(target);
        if (desktopState.targetMode === 'remote_vps' && getDockingState() === 'active' && getDockingStep() === 0) {
            setDockingStep(0, '连接远程节点');
        }

        if (desktopState.targetMode === 'local_host') {
            await restoreLocalHost();
            return;
        }
        if (desktopState.targetMode === 'remote_vps') {
            await restoreRemoteVps(target);
            return;
        }
        await restoreLegacyVm();
    } catch (error) {
        cancelDocking(true);
        desktopState.ready = true;
        desktopState.busy = false;
        desktopState.bootFailed = true;
        if (status) status.textContent = String(error);
        if (!isLegacyVm()) {
            desktopState.verified = true;
            setCurrentPage('settings');
        }
        render();
        if (isLegacyVm() && !desktopState.verified && getCurrentPage() === 'overview') {
            const platformStatus = byId('platform-status');
            if (platformStatus) platformStatus.textContent = '暂时无法读取本机的工作区状态，请重新打开 ModelCat。';
        }
    }
}

export function showWorkspaceStopping(): void {
    detachAllNativeTerminals();
    cancelDocking(true);
    clearReturnPath();
    desktopState.workspaceArrival?.finishEarly();
    clearTimeout(desktopState.stageTimer);
    desktopState.handingOff = desktopState.starting = false;
    setCurrentPage('overview');
    desktopState.busy = true;
    desktopState.stopping = true;
    if (status) status.textContent = '';
    render();
}

export async function stopWorkspace(): Promise<void> {
    if (desktopState.targetMode === 'remote_vps') return;
    if (desktopState.busy || !desktopState.running) return;
    if (isLocalHost()) {
        showWorkspaceStopping();
        if (status) status.textContent = '正在停止本机工作区…';
        try {
            clearGuestLoadTimer();
            const view = await invoke<HostTargetView | null>('host_stop_local');
            if (view) {
                desktopState.targetInfo = view;
                syncTargetUi(view);
            }
            desktopState.guestReady = false;
            desktopState.guestOrigin = '';
            if (guest) guest.src = 'about:blank';
            desktopState.running = false;
            desktopState.stopping = false;
            desktopState.busy = false;
            desktopState.startFailed = false;
            desktopState.bootFailed = false;
            setCurrentPage('overview');
            desktopState.runtimeHealth = { vm_running: false, node_running: false };
            if (status) status.textContent = '';
            savePage();
            render();
        } catch (error) {
            desktopState.busy = false;
            desktopState.stopping = false;
            if (status) status.textContent = String(error);
            render();
        }
        return;
    }
    showWorkspaceStopping();
    try {
        await invoke<void>('vm_stop');
    } catch (error) {
        desktopState.busy = false;
        desktopState.stopping = false;
        if (status) status.textContent = String(error);
        render();
    }
}

export function initLifecycle(): void {
    Object.assign(window, { renderToolWorkspaceState });
    const vmLimitsForm = byId<HTMLFormElement>('vm-limits');
    if (vmLimitsForm) {
        vmLimitsForm.oninput = syncResourceControls;
        vmLimitsForm.onclick = event => {
            const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('[data-step]') : null;
            if (!button) return;
            const input = button.parentElement?.querySelector<HTMLInputElement>('input');
            if (!input) return;
            if (button.dataset.step === '1') input.stepUp();
            else input.stepDown();
            syncResourceControls();
        };
        vmLimitsForm.onsubmit = event => {
            event.preventDefault();
            const form = event.currentTarget as HTMLFormElement;
            const cpus = getVmLimitInput(form, 'cpus')?.valueAsNumber ?? 0;
            const memory_gib = getVmLimitInput(form, 'memory_gib')?.valueAsNumber ?? 0;
            const disk_gib = getVmLimitInput(form, 'disk_gib')?.valueAsNumber ?? 0;
            const limits: VmLimits = { cpus, memory_gib, disk_gib };
            void loadVmLimits(limits);
        };
    }

    const startBtn = byId<HTMLButtonElement>('start');
    if (startBtn) {
        startBtn.onclick = () => {
            if (desktopState.busy || desktopState.handingOff) return;
            if (desktopState.running) void openPage('overview', true);
            else void startWorkspace();
        };
    }
    const offlineStartBtn = byId<HTMLButtonElement>('offline-start');
    if (offlineStartBtn) {
        offlineStartBtn.onclick = () => {
            if (desktopState.targetMode === 'remote_vps') void retryRemoteVps();
            else void startWorkspace();
        };
    }
    const toolsStartWorkspaceBtn = byId<HTMLButtonElement>('tools-start-workspace');
    if (toolsStartWorkspaceBtn) {
        toolsStartWorkspaceBtn.onclick = () => { void startWorkspace(); };
    }
    const offlineSettingsBtn = byId<HTMLButtonElement>('offline-settings');
    if (offlineSettingsBtn) {
        offlineSettingsBtn.onclick = () => { void openPage('settings', true, undefined, { section: 'runtime' }); };
    }

    const platformLogoutBtn = byId<HTMLButtonElement>('platform-logout');
    if (platformLogoutBtn) {
        platformLogoutBtn.onclick = async () => {
            if (!isLegacyVm() || desktopState.busy || !desktopState.verified) return;
            desktopState.busy = true;
            desktopState.stopping = true;
            platformLogoutBtn.textContent = desktopState.running ? '正在停止工作区并退出…' : '正在退出…';
            if (status) status.textContent = '';
            render();
            try {
                await invoke<void>('vm_logout_platform');
                location.replace(location.pathname);
            } catch (error) {
                if (status) status.textContent = '退出平台账号失败：' + String(error);
                desktopState.stopping = desktopState.busy = false;
                platformLogoutBtn.textContent = '退出平台账号';
                render();
            }
        };
    }
    const backToSignInBtn = byId<HTMLButtonElement>('back-to-sign-in');
    if (backToSignInBtn) {
        backToSignInBtn.onclick = () => { void openPage('overview', true); };
    }
    const toolsNetworkBtn = byId<HTMLButtonElement>('tools-network');
    if (toolsNetworkBtn) {
        toolsNetworkBtn.onclick = async event => {
            const origin = hostOrigin(event.currentTarget as HTMLElement | null);
            if (!desktopState.running && (isLegacyVm() || isLocalHost())) await startWorkspace();
            if (desktopState.running && getCurrentPage() === origin.page) {
                rememberOrigin(origin);
                await openPage('network', true);
            }
        };
    }
    if (toggle) {
        const toggleEl = toggle;
        toggleEl.onchange = () => { void updateStopOnExit(toggleEl.checked); };
    }
    const exitRetryBtn = byId<HTMLButtonElement>('exit-retry');
    if (exitRetryBtn) {
        exitRetryBtn.onclick = () => { void updateStopOnExit(); };
    }

    const chooseDirBtn = byId<HTMLButtonElement>('choose');
    if (chooseDirBtn) {
        chooseDirBtn.onclick = async () => {
            if (!isLegacyVm()) return;
            desktopState.busy = true;
            render();
            try {
                const selected = await invoke<string | null>('vm_choose_directory', { directory: desktopState.directory });
                if (selected) {
                    desktopState.directory = selected;
                    if (status) status.textContent = '';
                }
            } catch (error) {
                if (status) status.textContent = String(error);
            } finally {
                desktopState.busy = false;
                render();
            }
        };
    }

    const platformForm = byId<HTMLFormElement>('platform-form');
    if (platformForm) {
        platformForm.onsubmit = async event => {
            event.preventDefault();
            if (!isLegacyVm() || desktopState.verifying || desktopState.verified) return;
            if (navigator.onLine === false) {
                updateConnectivity();
                return;
            }
            const submit = byId<HTMLButtonElement>('platform-submit');
            const key = byId<HTMLInputElement>('key');
            const feedback = byId('platform-status');
            if (!submit || !key || !feedback) return;
            desktopState.verifying = true;
            desktopState.verificationFailed = false;
            desktopState.verificationInterrupted = false;
            key.readOnly = true;
            key.removeAttribute('aria-invalid');
            submit.disabled = true;
            submit.textContent = '正在验证…';
            feedback.textContent = '';
            try {
                await invoke<void>('vm_verify_platform', { key: key.value });
                key.value = '';
                desktopState.verified = true;
                await openPage('overview', true);
            } catch (error) {
                desktopState.verificationFailed = true;
                const message = String(error);
                feedback.textContent = message;
                if (/拒绝了此 API Key|API Key 格式无效|API Key 验证失败/.test(message)) key.setAttribute('aria-invalid', 'true');
            } finally {
                desktopState.verifying = false;
                key.readOnly = false;
                submit.disabled = false;
                submit.textContent = desktopState.verificationFailed ? '重试验证' : '验证并继续';
                updateConnectivity();
                if (desktopState.verificationFailed && getCurrentPage() === 'overview') key.focus();
            }
        };
    }
}
