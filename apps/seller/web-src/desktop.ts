import type {
    ActiveSshHostState,
    AppearanceMode,
    BindingPanelMode,
    ConcurrencyValidationResult,
    DesktopNavigationApi,
    DockingScope,
    DockingState,
    EgressExpiryState,
    EgressTrafficModel,
    GuestMessage,
    HostBridgeQuickBindResponse,
    HostCatAccountSummary,
    HostCatRelayCheckResult,
    HostCatRelayConfig,
    HostCatRelayRegionsResponse,
    HostCatSaveAction,
    HostEgressProfile,
    HostEgressRegion,
    HostLocalCatBridgeInput,
    HostLocalCatBridgeState,
    HostProxyMode,
    HostTargetSetMode,
    HostTargetView,
    HostTerminalProxyStatus,
    HostUpdateApplyResponse,
    HostUpdateReport,
    HostWorkspaceConfig,
    NavigationOrigin,
    NodeBindingCertificate,
    OpenPageOptions,
    OpenSettingsTabOptions,
    ParsedBindingCertificateResult,
    RefreshButtonState,
    RuntimeHealth,
    SettingsTab,
    SshConnectResult,
    SshHostSaveInput,
    SshHostSaveResponse,
    SshHostsListResponse,
    SshHostView,
    SuspendedEgressClassification,
    TargetModeKind,
    VmLimitKey,
    VmLimits,
    VmResourcesResponse,
    WorkspaceArrivalHandle,
    WorkspaceArrivalTarget,
} from './desktop/types';
import {
    BUILTIN_SHORTCUT_META,
    SHORTCUT_ACTION_META,
    bindingFromKeyboardEvent,
    bindingsEqual,
    clampTerminalFontSize,
    cloneShortcutsConfig,
    findShortcutConflict,
    formatShortcutBinding,
    formatShortcutTokens,
    getDefaultBinding,
    getDefaultShortcutsConfig,
    isBindingDefault,
    isConfigDefault,
    isMacPlatform,
    loadShortcutsConfig,
    loadTerminalFontSize,
    matchPaneDirectionShortcut,
    matchShortcutAction,
    matchTabNumberShortcut,
    saveShortcutsConfig,
    saveTerminalFontSize,
    validateShortcutBinding,
    type NewTabAction,
    type PaneFocusDirection,
    type ShortcutActionId,
    type ShortcutBinding,
    type ShortcutsConfig,
} from './shortcuts';

const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

const invoke = <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> => {
    const tauri = window.__TAURI__;
    if (!tauri?.core?.invoke) {
        return Promise.reject(new Error('Tauri runtime unavailable'));
    }
    return tauri.core.invoke<T>(command, args);
};

const navigation = window.modelcatNavigation as unknown as DesktopNavigationApi;
const status = byId('status');
const toggle = byId<HTMLInputElement>('stop-on-exit');
const guest = byId<HTMLIFrameElement>('workspace-frame');
const dockingOverlay = byId('docking-overlay');
const params = new URLSearchParams(location.search);

const DOCKING_MIN_MS = 1480;
const DOCKING_STEP1_MS = 500;
const DOCKING_STEP2_HOLD_MS = 450;
const DOCKING_SETTLE_MS = 400;
let dockingState: DockingState = 'idle';
let dockingCompleting = false;
let dockingStartedAt = 0;
let dockingStep = 0;
let dockingStep1Timer = 0;
let dockingStep2Timer = 0;
let dockingCompleteTimer = 0;
let dockingSettleTimer = 0;

function clearDockingTimers(): void {
    clearTimeout(dockingStep1Timer);
    clearTimeout(dockingStep2Timer);
    clearTimeout(dockingCompleteTimer);
    clearTimeout(dockingSettleTimer);
    dockingStep1Timer = 0;
    dockingStep2Timer = 0;
    dockingCompleteTimer = 0;
    dockingSettleTimer = 0;
}

function prefersReducedMotion(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function setDockingStep(step: number, label: string): void {
    if (!dockingOverlay) return;
    dockingStep = step;
    window.modelcatVisuals?.setDockingStep?.(dockingOverlay, step, label);
}

function advanceDockingToRoute(): void {
    if (dockingState !== 'active' || dockingStep >= 1) return;
    const elapsed = performance.now() - dockingStartedAt;
    if (elapsed >= DOCKING_STEP1_MS) {
        clearTimeout(dockingStep1Timer);
        dockingStep1Timer = 0;
        setDockingStep(1, '加载配置');
    }
}

function beginDocking(scope: DockingScope = 'stage', firstLabel?: string): void {
    if (!dockingOverlay) return;
    clearDockingTimers();
    const initial = firstLabel || (targetMode === 'remote_vps' ? '连接远程节点' : '启动本地服务');
    window.modelcatVisuals?.renderDockingStage?.(dockingOverlay, {
        logoSrc: 'modelcat.svg',
        initialStep: initial,
    });
    dockingState = 'active';
    dockingCompleting = false;
    dockingStartedAt = performance.now();
    dockingOverlay.hidden = false;
    dockingOverlay.dataset.dockingScope = scope;
    dockingOverlay.dataset.docking = 'active';
    setDockingStep(0, initial);
    dockingStep1Timer = setTimeout(() => {
        if (dockingState === 'active' && dockingStep < 1) {
            setDockingStep(1, '加载配置');
        }
    }, DOCKING_STEP1_MS);
}

function cancelDocking(immediate = false): void {
    clearDockingTimers();
    dockingState = 'idle';
    dockingCompleting = false;
    if (!dockingOverlay) return;
    dockingOverlay.dataset.docking = 'idle';
    dockingOverlay.hidden = true;
    if (immediate) dockingOverlay.dataset.dockingScope = 'stage';
}

function settleDocking(): void {
    if (!dockingOverlay || dockingState !== 'active') return;
    clearDockingTimers();
    dockingCompleting = false;
    if (prefersReducedMotion()) {
        cancelDocking(true);
        return;
    }
    dockingState = 'settling';
    dockingOverlay.dataset.docking = 'settling';
    dockingSettleTimer = setTimeout(() => {
        dockingState = 'idle';
        dockingOverlay.dataset.docking = 'idle';
        dockingOverlay.hidden = true;
    }, DOCKING_SETTLE_MS);
}

function completeDocking(): void {
    if (dockingState !== 'active' || dockingCompleting) return;
    clearDockingTimers();
    if (prefersReducedMotion()) {
        cancelDocking(true);
        return;
    }
    dockingCompleting = true;
    const elapsed = performance.now() - dockingStartedAt;
    const remaining = Math.max(0, DOCKING_MIN_MS - elapsed);
    const step1Delay = dockingStep < 1 ? Math.max(0, DOCKING_STEP1_MS - elapsed) : -1;
    const minFinish = Math.max(remaining, DOCKING_STEP2_HOLD_MS + (step1Delay > 0 ? step1Delay : 0));
    const step2Delay = Math.max(0, minFinish - DOCKING_STEP2_HOLD_MS);

    if (step1Delay === 0) {
        setDockingStep(1, '加载配置');
    } else if (step1Delay > 0) {
        dockingStep1Timer = setTimeout(() => {
            if (dockingState === 'active' && dockingStep < 1) {
                setDockingStep(1, '加载配置');
            }
        }, step1Delay);
    }

    if (step2Delay === 0) {
        setDockingStep(2, '已就绪');
    } else {
        dockingStep2Timer = setTimeout(() => {
            if (dockingState === 'active') setDockingStep(2, '已就绪');
        }, step2Delay);
    }

    dockingCompleteTimer = setTimeout(settleDocking, minFinish);
}

// Initialize docking stage synchronously so first paint is never blank or jittery.
if (dockingOverlay) {
    const initialAction = params.get('action');
    const initialPageParam = params.get('page');
    if (initialAction === 'stopped' || initialAction === 'stop' || initialPageParam === 'settings' || initialPageParam === 'egress' || initialPageParam === 'remote') {
        cancelDocking(true);
    } else {
        beginDocking('window', '启动本地服务');
    }
}

let guestOrigin = '';
let guestReady = false;
let guestLoadTimer = 0;
let runtimeHealth: RuntimeHealth | undefined;
let page = 'overview';
const SUBVIEW_RETURN_PAGES = new Set(['settings', 'network']);
const returnPath: NavigationOrigin[] = [];
const stage = document.querySelector<HTMLElement>('.desktop-stage');
let targetMode: TargetModeKind = 'local_host';
let targetInfo: HostTargetView | null = null;
let switchingTarget = false;
let bootFailed = false;
let sshHosts: SshHostView[] = [];
let sshAliases: string[] = [];
let activeSshHost: ActiveSshHostState | null = null;
let sshSwitchError: { hostId: string; hostName: string; message: string } | null = null;
let sshBusy = false;
let sshMenuOpen = false;
let sshDeleteArmedId: string | null = null;
let sshDeleteArmTimer = 0;
let sshHealthPollTimer = 0;
let sshHealthCheckInFlight = false;
let sshDialogEditingId: string | null = null;
let sshDialogAutoFilledName = '';
const isLegacyVm = (): boolean => targetMode === 'legacy_vm';
const isLocalHost = (): boolean => targetMode === 'local_host';

function rememberOrigin(origin: NavigationOrigin): void {
    if (returnPath.length >= 32) returnPath.shift();
    returnPath.push(origin);
}

function hostOrigin(trigger?: HTMLElement | null): NavigationOrigin {
    return { page, scroll: stage?.scrollTop ?? 0, trigger };
}

function renderNavigation(): void {
    const origin = returnPath.at(-1);
    const canReturn = SUBVIEW_RETURN_PAGES.has(page);
    const fallbackToSettings = !origin && page === 'network';
    const originPage = origin ? navigation.pageFor(origin.page) : (fallbackToSettings ? navigation.pageFor('settings') : null);
    const label = originPage ? '返回' + originPage.label : '';
    const span = byId('context-back')?.querySelector('span');
    if (span && span.textContent !== label) span.textContent = label;
    const returnBar = byId('return-bar');
    if (returnBar) returnBar.hidden = !canReturn || (!origin && !fallbackToSettings);
    navigation.select(page, false, origin?.page || 'settings');
    renderSidebarCatPill();
    renderSshHostUi();
}

const contextBackBtn = byId<HTMLButtonElement>('context-back');
if (contextBackBtn) {
    contextBackBtn.onclick = () => {
        const origin = returnPath.pop();
        if (origin) void openPage(origin.page, true, origin);
        else if (page === 'network') void openPage('settings', true);
    };
}

let directory = '';
let verified = false;
let ready = false;
let running = false;
let busy = true;
let opening = false;
let starting = false;
let stageTimer: number | undefined;
let stageShownAt = -Infinity;
let stopping = false;
let startFailed = false;
let handingOff = false;
let allowArrivalMotion = false;
let workspaceArrival: WorkspaceArrivalHandle | undefined;
let verifying = false;
let verificationFailed = false;
let verificationInterrupted = false;
let savedStopOnExit = true;

function buildTargetGuestUrl(view: HostTargetView | null | undefined): string {
    if (!view?.active_url) return '';
    const url = new URL(view.active_url);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    if (view.token) url.hash = 'token=' + encodeURIComponent(view.token);
    return url.href;
}

function buildSshGuestUrl(host: ActiveSshHostState): string {
    const url = new URL(host.origin);
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    if (host.token) url.hash = 'token=' + encodeURIComponent(host.token);
    return url.href;
}

function selectedTargetRadio(): 'local_host' | 'remote_vps' {
    const val = byId('target-mode-selector')?.querySelector<HTMLInputElement>('input[name="target-mode"]:checked')?.value;
    return val === 'remote_vps' ? 'remote_vps' : 'local_host';
}

function syncTargetRemoteTokenToggle(): void {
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

function setTargetRemoteTokenVisible(visible: boolean): void {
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

byId('target-remote-token-toggle')?.addEventListener('click', () => {
    const input = byId<HTMLInputElement>('target-remote-token');
    if (input && !input.disabled && input.value.length > 0) setTargetRemoteTokenVisible(input.type === 'password');
});
syncTargetRemoteTokenToggle();

function isTargetModeDirty(): boolean {
    const selected = selectedTargetRadio();
    if (!targetInfo) return true;
    const currentMode = targetInfo.mode === 'remote_vps' ? 'remote_vps' : 'local_host';
    if (selected !== currentMode) return true;
    if (selected === 'local_host') {
        const bind = (byId<HTMLInputElement>('target-local-bind')?.value || '').trim() || '127.0.0.1:19701';
        const savedBind = (targetInfo.bind || '127.0.0.1:19701').trim();
        return bind !== savedBind;
    }
    const url = (byId<HTMLInputElement>('target-remote-url')?.value || '').trim().replace(/\/+$/, '');
    const savedUrl = (targetInfo.remote_url || '').trim().replace(/\/+$/, '');
    const label = (byId<HTMLInputElement>('target-remote-label')?.value || '').trim();
    const savedLabel = (targetInfo.remote_label || '').trim();
    const tokenVal = (byId<HTMLInputElement>('target-remote-token')?.value || '').trim();
    if (url !== savedUrl || label !== savedLabel || Boolean(tokenVal)) return true;
    return targetInfo.healthy === false;
}

function updateTargetApplyButton(): void {
    const applyBtn = byId<HTMLButtonElement>('target-mode-apply');
    if (applyBtn) applyBtn.disabled = switchingTarget || !isTargetModeDirty();
}

function updateTargetFormFields(selected: 'local_host' | 'remote_vps'): void {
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

function setTargetModeEditorOpen(open: boolean): void {
    const editor = byId('target-mode-editor');
    const toggleBtn = byId<HTMLButtonElement>('target-mode-toggle');
    if (!editor || !toggleBtn) return;
    const expanded = Boolean(open);
    editor.hidden = !expanded;
    toggleBtn.setAttribute('aria-expanded', String(expanded));
    if (!expanded) setTargetRemoteTokenVisible(false);
}

byId('target-mode-toggle')?.addEventListener('click', () => {
    const editor = byId('target-mode-editor');
    if (!editor) return;
    setTargetModeEditorOpen(editor.hidden);
});

byId('target-mode-cancel')?.addEventListener('click', () => {
    setTargetModeEditorOpen(false);
    byId('target-mode-toggle')?.focus({ preventScroll: true });
});

function syncTargetUi(view: HostTargetView | null | undefined): void {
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
                running ? 'online' : 'idle',
                running ? '工作区运行中' : '工作区'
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

function updateConnectivity(): void {
    const offline = navigator.onLine === false;
    const internetStatus = byId('internet-status');
    if (internetStatus) internetStatus.hidden = !isLegacyVm() || !verified || !offline;
    if (isLegacyVm() && !verified && !verifying) {
        const feedback = byId('platform-status');
        if (feedback) {
            if (offline) {
                feedback.textContent = '当前离线。首次验证需要联网，请连接网络后重试。';
                verificationInterrupted = true;
            } else if (verificationInterrupted) {
                feedback.textContent = '网络已恢复，可以继续验证。';
            } else if (!verificationFailed) {
                feedback.textContent = '';
            }
        }
    }
}

function usesGuest(destination: string): boolean {
    const meta = navigation.pageFor(destination);
    if (!meta) return false;
    return running && !stopping && (destination === 'overview' || !meta.host);
}

function resetDesktopViewportScroll(): void {
    const stage = document.querySelector<HTMLElement>('.desktop-stage');
    if (stage && stage.scrollTop !== 0) {
        stage.scrollTop = 0;
    }
    if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollTop !== 0) {
        document.documentElement.scrollTop = 0;
    }
}

function render(): void {
    const sshActive = activeSshHost !== null;
    const legacy = !sshActive && isLegacyVm();
    const local = !sshActive && isLocalHost();
    const signIn = legacy && ready && !verified && page !== 'settings';
    const showWorkspace = !sshActive && ready && page === 'overview' && (
        (legacy && verified)
        || (local && (!running || stopping || starting || handingOff))
    );
    const showGuest = guestReady && usesGuest(page);
    const waitingForDirectGuest = !legacy && !showWorkspace && (!ready || (usesGuest(page) && !guestReady && !bootFailed && !(activeSshHost?.disconnected)));
    const showDirectOffline = !legacy && !sshActive && ready && !showGuest && !waitingForDirectGuest && !showWorkspace && page !== 'settings' && page !== 'egress' && page !== 'remote';

    if (showGuest) {
        resetDesktopViewportScroll();
    }
    document.body.toggleAttribute('data-guest-visible', showGuest);
    if (guest) guest.inert = !showGuest;
    const stageMain = document.querySelector<HTMLElement>('.desktop-stage > main');
    if (stageMain) stageMain.hidden = showGuest;
    document.body.dataset.entry = !ready ? 'loading' : signIn ? 'login' : verified ? 'workspace' : 'settings';
    renderNavigation();

    const bootLoader = byId('boot-loader');
    const bootText = byId('boot-loader-text');
    if (bootLoader) {
        bootLoader.hidden = !waitingForDirectGuest || dockingState !== 'idle';
        if (bootText) {
            bootText.textContent = activeSshHost
                ? '正在连接 SSH 主机 ' + activeSshHost.name + '…'
                : targetMode === 'remote_vps'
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
    if (backToSignInEl) backToSignInEl.hidden = !legacy || verified || page !== 'settings';
    const accountEl = byId('account');
    if (accountEl) accountEl.hidden = !legacy || !verified || page !== 'account';
    const platformLogoutBtn = byId<HTMLButtonElement>('platform-logout');
    if (platformLogoutBtn) platformLogoutBtn.disabled = !legacy || !verified || busy;
    const egressPane = byId('egress');
    if (egressPane) egressPane.hidden = signIn || page !== 'egress';
    const remotePane = byId('remote');
    if (remotePane) remotePane.hidden = signIn || page !== 'remote';
    const settingsEl = byId('settings');
    if (settingsEl) settingsEl.hidden = page !== 'settings';
    const toolsEl = byId('tools');
    if (toolsEl) toolsEl.hidden = !legacy || !verified || page !== 'tools';
    window.vmMonitor?.setVisible(legacy && verified && running && !stopping && page === 'tools');

    const legacyOffline = legacy && ready && verified && page !== 'overview' && !navigation.pageFor(page)?.host && !showGuest;
    const offlineEl = byId('offline');
    if (offlineEl) offlineEl.hidden = !(showDirectOffline || legacyOffline);

    const feedback = byId(showWorkspace ? 'workspace-feedback' : 'host-feedback');
    if (status && feedback && status.parentNode !== feedback) feedback.append(status);

    const toolsStart = byId<HTMLButtonElement>('tools-start-workspace');
    const toolVmState = byId('tool-vm-state');
    if (toolVmState) {
        toolVmState.textContent = !legacy
            ? '当前为本机模式'
            : starting ? '启动中' : stopping ? '停止中' : running ? '运行中' : ready && !busy ? '已停止' : '正在检查…';
    }
    const toolsNetwork = byId<HTMLButtonElement>('tools-network');
    if (toolsNetwork) {
        toolsNetwork.disabled = busy || !verified;
        toolsNetwork.textContent = running ? '网络设置' : '启动并设置网络';
    }
    if (toolsStart) {
        toolsStart.hidden = !legacy || !ready || running;
        toolsStart.disabled = busy;
        const toolsStartSpan = toolsStart.querySelector('span');
        if (toolsStartSpan) toolsStartSpan.textContent = starting ? '正在启动…' : '启动工作区';
    }
    if (legacy && !running && page === 'tools') renderToolWorkspaceState();

    window.modelcatVisuals?.stateBadge(
        byId('account-state'),
        !legacy ? 'online' : verified ? 'online' : 'idle',
        !legacy ? '本机模式（免平台登录）' : !ready ? '正在检查' : verified ? 'CAT API Key 已验证' : '尚未验证'
    );
    const pathLabel = byId('path-label');
    if (pathLabel) pathLabel.textContent = directory || '正在读取';
    const chooseBtn = byId<HTMLButtonElement>('choose');
    if (chooseBtn) chooseBtn.disabled = !legacy || busy || running || !verified;
    const storageHint = byId('storage-hint');
    if (storageHint) {
        storageHint.textContent = !legacy ? '' : running ? '停止工作区后可以更换目录。' : !verified && ready ? '验证平台账号后可以选择目录。' : '';
        storageHint.hidden = !storageHint.textContent;
    }

    const start = byId<HTMLButtonElement>('start');
    const localStopped = local && ready && !running && !busy && !stopping && !starting && !handingOff;
    if (start) {
        start.setAttribute('aria-disabled', String(busy || handingOff));
        start.dataset.state = starting || handingOff
            ? 'starting'
            : stopping
                ? 'pending'
                : localStopped
                    ? 'stopped'
                    : busy && !running
                        ? 'checking'
                        : running
                            ? 'online'
                            : 'idle';
        const action = byId('workspace-action');
        const label = handingOff
            ? '正在打开概览'
            : stopping
                ? '停止中'
                : starting
                    ? '启动中'
                    : running
                        ? '打开概览'
                        : busy
                            ? '正在检查工作区'
                            : startFailed
                                ? '重试启动工作区'
                                : local
                                    ? '点击启动工作区'
                                    : '启动工作区';
        if (action) {
            action.textContent = label;
            action.hidden = handingOff || !(starting || stopping || localStopped);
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
            ? (targetMode === 'remote_vps'
                ? '无法连接到远程 VPS'
                : bootFailed
                    ? '本地节点未就绪'
                    : starting
                        ? '工作区正在启动'
                        : running
                            ? '正在打开工作区'
                            : '工作区已停止')
            : starting ? '工作区正在启动' : running ? '正在打开工作区' : '工作区已停止';
    }
    const offlineDetail = byId('offline-detail');
    if (offlineDetail) {
        offlineDetail.textContent = !legacy
            ? (targetMode === 'remote_vps'
                ? '目标地址：' + (targetInfo?.active_url || '未配置') + '。请在「设置 → 通用」中检查地址与令牌，或切回本机模式。'
                : bootFailed
                    ? '未能连接到 ' + (targetInfo?.active_url || 'http://127.0.0.1:19701') + '，请在「设置 → 通用」中检查监听地址或重试。'
                    : starting || running
                        ? '准备就绪后将自动打开此页。'
                        : '启动本机工作区后，即可使用此功能。')
            : starting || running ? '准备就绪后将自动打开此页。' : '启动本机工作区后，即可使用此功能。';
    }
    const offlineStart = byId<HTMLButtonElement>('offline-start');
    if (offlineStart) {
        offlineStart.hidden = !(legacy || local || (targetMode === 'remote_vps' && bootFailed));
        offlineStart.disabled = busy || (running && !bootFailed && page !== 'tools');
        const offlineStartLabel = bootFailed ? '重新连接' : '启动工作区';
        if (offlineStart.textContent !== offlineStartLabel) {
            offlineStart.replaceChildren(document.createTextNode(offlineStartLabel));
            window.modelcatVisuals?.setIcon(offlineStart, bootFailed ? 'refresh' : 'play');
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

function renderToolWorkspaceState(): void {
    const pending = busy && !startFailed;
    window.modelcatVisuals?.stateBadge(
        byId('tool-status'),
        pending ? 'pending' : 'offline',
        starting ? '工作区启动中' : pending ? '正在检查工作区…' : startFailed ? '工作区启动失败' : '工作区已停止'
    );
}
Object.assign(window, { renderToolWorkspaceState });

function clearGuestLoadTimer(): void {
    clearTimeout(guestLoadTimer);
    guestLoadTimer = 0;
}

function loadGuest(url: string, destination: string, fromLaunch = false, sshMode = false): void {
    if (!url || !guest) return;
    clearGuestLoadTimer();
    const target = new URL(url);
    if (!target.pathname.endsWith('/')) target.pathname += '/';
    guestOrigin = target.origin;
    target.searchParams.set('desktop', '1');
    target.searchParams.set('embedded', '1');
    if (sshMode) target.searchParams.set('ssh', '1');
    target.searchParams.set('page', destination);
    target.searchParams.set('theme', resolveAppearanceTheme(savedAppearance));
    if (fromLaunch) target.searchParams.set('launch', '1');
    guest.src = target.href;
    if (!isLegacyVm() || sshMode) {
        const expectedOrigin = guestOrigin;
        guestLoadTimer = setTimeout(() => {
            if (!guestReady && guestOrigin === expectedOrigin && (!isLegacyVm() || sshMode)) {
                if (activeSshHost && sshMode) {
                    activeSshHost = {
                        ...activeSshHost,
                        disconnected: true,
                        error: 'SSH 远端页面响应超时，请重新连接或切回本机。',
                    };
                    cancelDocking();
                    renderSshHostUi();
                    render();
                    return;
                }
                bootFailed = true;
                handingOff = false;
                running = false;
                guestOrigin = '';
                guest.src = 'about:blank';
                cancelDocking();
                if (status) {
                    status.textContent = targetMode === 'remote_vps'
                        ? '连接远程 VPS 超时，请检查远程地址、HTTPS 证书或管理令牌。'
                        : '本地工作区页面响应超时，请点击「重新连接」重试或检查本地监听地址。';
                }
                render();
            }
        }, 10000);
    }
}

function sendToGuest(message: Record<string, unknown>): void {
    if (!guest?.contentWindow || !guestOrigin) return;
    guest.contentWindow.postMessage(message, guestOrigin);
}

function focusGuestFrame(onFocused?: () => void): void {
    if (!guest || !guestReady || !usesGuest(page)) return;
    if (!document.body.hasAttribute('data-guest-visible')) {
        document.body.toggleAttribute('data-guest-visible', true);
    }
    guest.inert = false;
    const stageMain = document.querySelector<HTMLElement>('.desktop-stage > main');
    if (stageMain) stageMain.hidden = true;
    requestAnimationFrame(() => {
        if (!guest || !guestReady || !usesGuest(page)) return;
        guest.inert = false;
        guest.focus({ preventScroll: true });
        try {
            guest.contentWindow?.focus?.();
        } catch {
            // Ignore cross-origin focus restrictions.
        }
        onFocused?.();
    });
}

let pendingGuestShortcut: { targetPage: string; payload: Record<string, unknown>; timer: number } | null = null;

function clearPendingGuestShortcut(): void {
    if (!pendingGuestShortcut) return;
    window.clearTimeout(pendingGuestShortcut.timer);
    pendingGuestShortcut = null;
}

function flushPendingGuestShortcut(readyPage: string): boolean {
    if (!pendingGuestShortcut || pendingGuestShortcut.targetPage !== readyPage) return false;
    const pending = pendingGuestShortcut;
    clearPendingGuestShortcut();
    focusGuestFrame(() => {
        if (guestReady && usesGuest(page) && page === readyPage) {
            sendToGuest(pending.payload);
        }
    });
    return true;
}

function sendEgressProfileToGuest(): void {
    if (!guestReady) return;
    const p = hostEgressProfile;
    const overviewProfile = p ? {
        ok: Boolean(p.ok),
        mode: p.mode || null,
        region: p.region || null,
        tier: p.tier || null,
        error_code: p.error_code || null,
        singbox_ready: p.singbox_ready !== false,
    } : null;
    sendToGuest({
        type: 'egress-profile',
        profile: overviewProfile,
    });
}

const isMacHost = isMacPlatform();
let hostShortcutsConfig: ShortcutsConfig = loadShortcutsConfig(isMacHost);
let recordingShortcutAction: ShortcutActionId | null = null;
let pendingShortcutConflict: {
    actionId: ShortcutActionId;
    conflictActionId: ShortcutActionId;
    conflictLabel: string;
    binding: ShortcutBinding;
} | null = null;
let shortcutFeedbackMessage = '';
let shortcutFeedbackTone: 'info' | 'error' = 'info';

const TERMINAL_DEFAULT_PROXY_STORAGE_KEY = 'modelcat.terminal.defaultProxy';
const LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY = 'modelcat.launcher.useFixedEgress';
const LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';

function readHostTerminalDefaultProxy(): boolean {
    try {
        const raw = localStorage.getItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        const legacyUse = localStorage.getItem(LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY);
        if (legacyUse === '1' || legacyUse === 'true') return true;
        if (legacyUse === '0' || legacyUse === 'false') return false;
        const legacyEmbedded = localStorage.getItem(LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY);
        if (legacyEmbedded === '1' || legacyEmbedded === 'true') return true;
    } catch {
        // Ignore storage read failures
    }
    return false;
}

function writeHostTerminalDefaultProxy(enabled: boolean): void {
    try {
        localStorage.setItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
        // Ignore storage write failures
    }
}

let hostTerminalDefaultProxy = readHostTerminalDefaultProxy();
let hostTerminalFontSize = loadTerminalFontSize();

function sendTerminalEgressDefaultToGuest(): void {
    if (!guestReady) return;
    sendToGuest({
        type: 'terminal-egress-default',
        enabled: hostTerminalDefaultProxy,
    });
}

function syncHostTerminalDefaultProxyUi(): void {
    const toggle = byId<HTMLInputElement>('host-egress-terminal-default');
    if (toggle) {
        toggle.checked = hostTerminalDefaultProxy;
    }
}

function sendShortcutsToGuest(): void {
    if (!guestReady) return;
    sendToGuest({
        type: 'shortcuts-config',
        config: hostShortcutsConfig,
    });
    sendToGuest({
        type: 'terminal-font-size',
        fontSize: hostTerminalFontSize,
    });
}

function setShortcutFeedback(message: string, tone: 'info' | 'error' = 'info'): void {
    shortcutFeedbackMessage = message;
    shortcutFeedbackTone = tone;
    const el = byId('host-shortcuts-feedback');
    if (!el) return;
    if (!message) {
        el.hidden = true;
        el.textContent = '';
        delete el.dataset.tone;
        return;
    }
    el.hidden = false;
    el.textContent = message;
    el.dataset.tone = tone;
}

function clearPendingShortcutConflict(): void {
    pendingShortcutConflict = null;
    const banner = byId('host-shortcuts-conflict');
    if (banner) banner.hidden = true;
}

function cancelShortcutRecording(clearFeedback = false): void {
    const wasRecording = recordingShortcutAction !== null;
    recordingShortcutAction = null;
    clearPendingShortcutConflict();
    if (clearFeedback) setShortcutFeedback('');
    if (wasRecording) renderShortcutsSettings();
}

function commitShortcutsConfig(next: ShortcutsConfig, feedback = ''): void {
    hostShortcutsConfig = cloneShortcutsConfig(next);
    saveShortcutsConfig(hostShortcutsConfig);
    sendShortcutsToGuest();
    clearPendingShortcutConflict();
    setShortcutFeedback(feedback, 'info');
    renderShortcutsSettings();
}

function buildKeycapGroup(tokens: readonly string[]): DocumentFragment {
    const frag = document.createDocumentFragment();
    for (const token of tokens) {
        const kbd = document.createElement('kbd');
        kbd.className = 'shortcut-kbd';
        kbd.textContent = token;
        frag.append(kbd);
    }
    return frag;
}

function renderShortcutsSettings(): void {
    const newTabKbd = byId('host-new-tab-kbd');
    if (newTabKbd) {
        newTabKbd.textContent = formatShortcutBinding(hostShortcutsConfig.bindings.new_terminal_tab, isMacHost);
    }

    const behaviorGroup = byId('host-new-tab-action');
    if (behaviorGroup) {
        for (const btn of behaviorGroup.querySelectorAll<HTMLButtonElement>('button[data-new-tab-action]')) {
            const selected = btn.dataset.newTabAction === hostShortcutsConfig.newTabAction;
            btn.setAttribute('aria-pressed', String(selected));
        }
    }

    const resetAllBtn = byId<HTMLButtonElement>('host-shortcuts-reset-all');
    if (resetAllBtn) {
        resetAllBtn.disabled = isConfigDefault(hostShortcutsConfig, isMacHost);
    }

    const conflictBanner = byId('host-shortcuts-conflict');
    const conflictText = byId('host-shortcuts-conflict-text');
    if (conflictBanner && conflictText) {
        if (pendingShortcutConflict) {
            const comboText = formatShortcutBinding(pendingShortcutConflict.binding, isMacHost);
            conflictText.textContent = `「${comboText}」当前已绑定给「${pendingShortcutConflict.conflictLabel}」。确认后将自动互换两者的快捷键。`;
            conflictBanner.hidden = false;
        } else {
            conflictBanner.hidden = true;
            conflictText.textContent = '';
        }
    }

    const listEl = byId('host-shortcuts-list');
    if (listEl) {
        const frag = document.createDocumentFragment();
        for (const meta of SHORTCUT_ACTION_META) {
            const binding = hostShortcutsConfig.bindings[meta.id];
            const isRecording = recordingShortcutAction === meta.id;
            const isDefault = isBindingDefault(meta.id, binding, isMacHost);

            const row = document.createElement('div');
            row.className = 'shortcut-row';
            row.setAttribute('role', 'listitem');
            row.dataset.shortcutAction = meta.id;
            if (isRecording) row.dataset.recording = 'true';

            const info = document.createElement('div');
            info.className = 'shortcut-row-meta';
            const title = document.createElement('span');
            title.className = 'settings-row-label shortcut-row-label';
            title.textContent = meta.label;
            const desc = document.createElement('small');
            desc.className = 'field-hint shortcut-row-desc';
            desc.textContent = meta.description;
            info.append(title, desc);

            const controls = document.createElement('div');
            controls.className = 'shortcut-row-controls';

            if (!isDefault && !isRecording) {
                const resetBtn = document.createElement('button');
                resetBtn.type = 'button';
                resetBtn.className = 'quiet-button shortcut-reset-btn';
                resetBtn.dataset.shortcutReset = meta.id;
                resetBtn.textContent = '重置';
                resetBtn.setAttribute('aria-label', `重置「${meta.label}」为默认快捷键`);
                controls.append(resetBtn);
            }

            const keyBtn = document.createElement('button');
            keyBtn.type = 'button';
            keyBtn.className = 'shortcut-keycap-btn';
            keyBtn.dataset.shortcutRecord = meta.id;
            keyBtn.setAttribute('aria-pressed', String(isRecording));
            if (isRecording) {
                keyBtn.dataset.recording = 'true';
                keyBtn.setAttribute('aria-label', `正在为「${meta.label}」录制快捷键，按 Esc 取消`);
                const prompt = document.createElement('span');
                prompt.className = 'shortcut-recording-label';
                prompt.textContent = '请按下快捷键…';
                keyBtn.append(prompt);
            } else {
                const formatted = formatShortcutBinding(binding, isMacHost);
                keyBtn.setAttribute('aria-label', `${meta.label}，当前快捷键 ${formatted}，点击修改`);
                keyBtn.title = '点击录制新快捷键';
                keyBtn.append(buildKeycapGroup(formatShortcutTokens(binding, isMacHost)));
            }
            controls.append(keyBtn);

            row.append(info, controls);
            frag.append(row);
        }
        listEl.replaceChildren(frag);
    }

    const builtinListEl = byId('host-shortcuts-builtin-list');
    if (builtinListEl) {
        const frag = document.createDocumentFragment();
        for (const item of BUILTIN_SHORTCUT_META) {
            const row = document.createElement('div');
            row.className = 'shortcut-row shortcut-row-builtin';
            row.setAttribute('role', 'listitem');
            row.dataset.shortcutBuiltin = item.id;

            const info = document.createElement('div');
            info.className = 'shortcut-row-meta';
            const title = document.createElement('span');
            title.className = 'settings-row-label shortcut-row-label';
            title.textContent = item.label;
            const desc = document.createElement('small');
            desc.className = 'field-hint shortcut-row-desc';
            desc.textContent = item.description;
            info.append(title, desc);

            const controls = document.createElement('div');
            controls.className = 'shortcut-row-controls';
            const tag = document.createElement('span');
            tag.className = 'shortcut-builtin-tag';
            tag.textContent = '内置';
            const keyGroup = document.createElement('span');
            keyGroup.className = 'shortcut-keycap-static';
            keyGroup.append(buildKeycapGroup(isMacHost ? item.macKeys : item.otherKeys));
            controls.append(tag, keyGroup);

            row.append(info, controls);
            frag.append(row);
        }
        builtinListEl.replaceChildren(frag);
    }

    if (shortcutFeedbackMessage) {
        setShortcutFeedback(shortcutFeedbackMessage, shortcutFeedbackTone);
    }
}

(() => {
    byId('host-new-tab-action')?.addEventListener('click', event => {
        const btn = event.target instanceof Element
            ? event.target.closest<HTMLButtonElement>('button[data-new-tab-action]')
            : null;
        if (!btn) return;
        const nextAction: NewTabAction = btn.dataset.newTabAction === 'quick_launch' ? 'quick_launch' : 'shell';
        if (nextAction === hostShortcutsConfig.newTabAction) return;
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        next.newTabAction = nextAction;
        commitShortcutsConfig(next);
    });

    byId('host-shortcuts-list')?.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const resetBtn = target?.closest<HTMLButtonElement>('button[data-shortcut-reset]');
        if (resetBtn?.dataset.shortcutReset) {
            const actionId = resetBtn.dataset.shortcutReset as ShortcutActionId;
            const defBinding = getDefaultBinding(actionId, isMacHost);
            const conflict = findShortcutConflict(hostShortcutsConfig, actionId, defBinding);
            const next = cloneShortcutsConfig(hostShortcutsConfig);
            if (conflict) {
                next.bindings[conflict.id] = { ...next.bindings[actionId] };
            }
            next.bindings[actionId] = defBinding;
            recordingShortcutAction = null;
            commitShortcutsConfig(next);
            return;
        }

        const recordBtn = target?.closest<HTMLButtonElement>('button[data-shortcut-record]');
        if (recordBtn?.dataset.shortcutRecord) {
            const actionId = recordBtn.dataset.shortcutRecord as ShortcutActionId;
            if (recordingShortcutAction === actionId) {
                cancelShortcutRecording(true);
            } else {
                recordingShortcutAction = actionId;
                clearPendingShortcutConflict();
                setShortcutFeedback('请直接按下目标快捷键组合，按 Esc 取消', 'info');
                renderShortcutsSettings();
                const activeBtn = byId('host-shortcuts-list')?.querySelector<HTMLButtonElement>(
                    `button[data-shortcut-record="${actionId}"]`
                );
                activeBtn?.focus({ preventScroll: true });
            }
        }
    });

    byId('host-shortcuts-reset-all')?.addEventListener('click', () => {
        recordingShortcutAction = null;
        commitShortcutsConfig(getDefaultShortcutsConfig(isMacHost), '已恢复全部默认快捷键');
    });

    byId('host-shortcuts-conflict-cancel')?.addEventListener('click', () => {
        clearPendingShortcutConflict();
        setShortcutFeedback('');
        renderShortcutsSettings();
    });

    byId('host-shortcuts-conflict-confirm')?.addEventListener('click', () => {
        if (!pendingShortcutConflict) return;
        const { actionId, conflictActionId, binding } = pendingShortcutConflict;
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        const previousBinding = { ...next.bindings[actionId] };
        next.bindings[actionId] = { ...binding };
        next.bindings[conflictActionId] = previousBinding;
        recordingShortcutAction = null;
        commitShortcutsConfig(next, `已更新并互换快捷键（${formatShortcutBinding(binding, isMacHost)}）`);
    });

    document.addEventListener('keydown', event => {
        if (!recordingShortcutAction) return;
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
            cancelShortcutRecording(true);
            return;
        }
        const candidate = bindingFromKeyboardEvent(event, isMacHost);
        if (!candidate) {
            return;
        }
        const validation = validateShortcutBinding(candidate, isMacHost);
        if (!validation.ok) {
            setShortcutFeedback(validation.reason, 'error');
            return;
        }
        const actionId = recordingShortcutAction;
        if (bindingsEqual(hostShortcutsConfig.bindings[actionId], candidate)) {
            recordingShortcutAction = null;
            clearPendingShortcutConflict();
            setShortcutFeedback('');
            renderShortcutsSettings();
            return;
        }
        const conflict = findShortcutConflict(hostShortcutsConfig, actionId, candidate);
        if (conflict) {
            recordingShortcutAction = null;
            pendingShortcutConflict = {
                actionId,
                conflictActionId: conflict.id,
                conflictLabel: conflict.label,
                binding: candidate,
            };
            setShortcutFeedback('');
            renderShortcutsSettings();
            return;
        }
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        next.bindings[actionId] = candidate;
        recordingShortcutAction = null;
        commitShortcutsConfig(next, `已设置为 ${formatShortcutBinding(candidate, isMacHost)}`);
    }, true);

    renderShortcutsSettings();
})();

function sendRuntimeToGuest(): void {
    if (!guestReady) return;
    if (activeSshHost) {
        sendToGuest({
            type: 'runtime',
            health: {
                ...(runtimeHealth || {}),
                target_mode: 'ssh_host',
                ssh_host_name: activeSshHost.name,
                ssh_target: activeSshHost.ssh_target,
            },
        });
        return;
    }
    sendToGuest({
        type: 'runtime',
        health: { ...(runtimeHealth || {}), target_mode: targetMode },
    });
}

function skipWorkspaceArrival(): void {
    allowArrivalMotion = false;
    workspaceArrival?.finishEarly();
}

let hostWindowVisible = !document.hidden;
let hostWindowFocused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
let lastEffectiveHostVisible = hostWindowVisible;
let lastEffectiveHostFocused = hostWindowVisible && hostWindowFocused;

function isHostVisible(): boolean {
    return hostWindowVisible && !document.hidden;
}

function isHostFocused(): boolean {
    return isHostVisible() && hostWindowFocused;
}

function syncHostTopologyVisibility(visible: boolean, blurred: boolean): void {
    document.documentElement.dataset.windowHidden = visible ? 'false' : 'true';
    document.documentElement.dataset.windowBlurred = visible && blurred ? 'true' : 'false';
    document.querySelectorAll<HTMLElement>('.topology').forEach(el => {
        if (!visible || el.closest('[hidden]')) {
            el.dataset.visible = 'false';
        }
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
}

function applyHostVisibilityChange(): void {
    const effectiveVisible = isHostVisible();
    const effectiveFocused = isHostFocused();
    const effectiveBlurred = effectiveVisible && !effectiveFocused;
    if (effectiveVisible === lastEffectiveHostVisible && effectiveFocused === lastEffectiveHostFocused) return;
    const wasVisible = lastEffectiveHostVisible;
    const wasFocused = lastEffectiveHostFocused;
    lastEffectiveHostVisible = effectiveVisible;
    lastEffectiveHostFocused = effectiveFocused;
    syncHostTopologyVisibility(effectiveVisible, effectiveBlurred);
    if (guestReady) {
        sendToGuest({ type: 'visibility', hidden: !effectiveVisible, blurred: effectiveBlurred });
    }
    if (!effectiveVisible) {
        skipWorkspaceArrival();
        stopHostEgressPoll();
        stopSshHealthPoll();
        clearHostEgressProxyWarmupTimer();
        clearHostRemoteConnectPoll();
        clearHostCatAccountRetry(false);
        window.vmMonitor?.setVisible(false);
    } else if (!wasVisible) {
        window.vmMonitor?.setVisible(isLegacyVm() && verified && running && !stopping && page === 'tools');
        syncHostEgressPoll();
        if (activeSshHost && !activeSshHost.disconnected) {
            void pollSshTunnelHealthOnce();
            startSshHealthPoll();
        }
        if (shouldPollHostEgress()) void pollHostEgressProfileOnce();
        if (
            page === 'remote'
            && isHostCatRelayOnline()
            && hostLocalCatBridgeState?.bound
            && !hostLocalCatBridgeState.private_bridge_paused
        ) {
            scheduleHostRemoteConnectPoll(effectiveFocused ? 300 : 12000);
        }
    } else if (!wasFocused && effectiveFocused) {
        if (
            page === 'remote'
            && isHostCatRelayOnline()
            && hostLocalCatBridgeState?.bound
            && !hostLocalCatBridgeState.private_bridge_paused
        ) {
            scheduleHostRemoteConnectPoll(500);
        }
    } else if (wasFocused && !effectiveFocused) {
        skipWorkspaceArrival();
    }
}

window.addEventListener('blur', () => {
    skipWorkspaceArrival();
    if (!window.__TAURI__?.event) {
        hostWindowFocused = false;
        applyHostVisibilityChange();
    }
});
window.addEventListener('focus', () => {
    if (!window.__TAURI__?.event) {
        hostWindowFocused = true;
        applyHostVisibilityChange();
    }
    if (guestReady && usesGuest(page)) sendToGuest({ type: 'window-focus' });
});
document.addEventListener('visibilitychange', applyHostVisibilityChange);

function animateWorkspaceArrival(target: WorkspaceArrivalTarget): boolean {
    const start = byId('start');
    const core = start?.querySelector<HTMLElement>('.topology-core');
    if (!start || !core || !guest) return false;
    const bounds = core.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !target.width || !target.height) return false;

    const focus = document.activeElement === start;
    const frame = guest.getBoundingClientRect();
    const x = frame.left + target.left - bounds.left;
    const y = frame.top + target.top - bounds.top;
    const scale = target.width / bounds.width;
    const fromBorder = getComputedStyle(core).borderColor;
    const movingCore = core.cloneNode(false) as HTMLElement;
    const coreImg = core.querySelector('img');
    if (coreImg) movingCore.append(coreImg.cloneNode());
    Object.assign(movingCore.style, { left: bounds.left + 'px', top: bounds.top + 'px', width: bounds.width + 'px' });
    movingCore.classList.add('workspace-moving-core');
    document.body.append(movingCore);
    const move = movingCore.animate([
        { transform: 'translate(0, 0) scale(1)', borderColor: fromBorder },
        { transform: 'translate(' + x + 'px, ' + y + 'px) scale(' + scale + ')', borderColor: target.borderColor }
    ], { duration: 620, easing: 'cubic-bezier(.45, 0, .22, 1)', fill: 'both' });
    let revealTimeout: number | undefined;
    const complete = (moveFocus = false): void => {
        if (revealTimeout !== undefined) return;
        sendToGuest({ type: 'arrival-complete', focus: focus && moveFocus });
        revealTimeout = setTimeout(cleanup, 500);
    };
    const cleanup = (): void => {
        clearTimeout(revealTimeout);
        window.removeEventListener('resize', finishEarly);
        workspaceArrival = undefined;
        move.cancel();
        movingCore.remove();
    };
    const finishEarly = (): void => {
        complete();
        cleanup();
    };
    window.addEventListener('resize', finishEarly);
    workspaceArrival = { cleanup, finishEarly };
    move.finished.then(() => complete(page === 'overview'), () => {});
    return true;
}

window.addEventListener('modelcat-runtime', event => {
    runtimeHealth = (event as CustomEvent<RuntimeHealth | undefined>).detail;
    sendRuntimeToGuest();
});

let closeShortcutSeq = 0;
let pendingCloseShortcutId = 0;
let pendingCloseShortcutTimer = 0;

function clearPendingCloseShortcut(): void {
    if (pendingCloseShortcutTimer) {
        clearTimeout(pendingCloseShortcutTimer);
        pendingCloseShortcutTimer = 0;
    }
    pendingCloseShortcutId = 0;
}

function invokeHideMainWindow(): void {
    clearPendingCloseShortcut();
    void invoke<void>('hide_main_window').catch(() => {});
}

function closeTopOpenHostDialog(): boolean {
    const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
    const top = openDialogs.at(-1);
    if (!top) return false;
    const cancelEvent = new Event('cancel', { cancelable: true });
    if (top.dispatchEvent(cancelEvent) && top.open) {
        top.close();
    }
    return true;
}

window.modelcatHandleCloseShortcut = (): void => {
    if (recordingShortcutAction) {
        setShortcutFeedback('⌘W 为内置关闭窗格快捷键，无法绑定', 'error');
        return;
    }
    if (closeTopOpenHostDialog()) {
        return;
    }
    if (
        usesGuest(page)
        && guestReady
        && guest?.contentWindow
        && guestOrigin
    ) {
        clearPendingCloseShortcut();
        const requestId = ++closeShortcutSeq;
        pendingCloseShortcutId = requestId;
        pendingCloseShortcutTimer = window.setTimeout(() => {
            if (pendingCloseShortcutId === requestId) {
                invokeHideMainWindow();
            }
        }, 250);
        sendToGuest({ type: 'shortcut-close-terminal', requestId });
        return;
    }
    invokeHideMainWindow();
};

window.addEventListener('message', event => {
    if (!guest || event.source !== guest.contentWindow || event.origin !== guestOrigin) return;
    const message = event.data as GuestMessage | null | undefined;
    if (message?.type === 'guest-pointerdown' || message?.type === 'guest-escape') {
        if (sshMenuOpen) closeSshHostMenu(message.type === 'guest-escape');
        return;
    }
    if (message?.type === 'modelcat:choose-project-dir') {
        const initial = typeof message.initial === 'string' && message.initial.trim() ? message.initial.trim() : null;
        const port = event.ports[0];
        invoke<string | null>('choose_project_directory', { initial })
            .then(
                selected => {
                    const payload = { path: selected ?? null };
                    if (port) port.postMessage(payload);
                    else sendToGuest({ type: 'modelcat:choose-project-dir:result', requestId: message.requestId ?? null, ...payload });
                },
                error => {
                    const payload = { path: null, error: String(error) };
                    if (port) port.postMessage(payload);
                    else sendToGuest({ type: 'modelcat:choose-project-dir:result', requestId: message.requestId ?? null, ...payload });
                }
            )
            .finally(() => port?.close());
        return;
    }
    if (guestReady && message?.type === 'workspace-authorization' && event.ports[0]) {
        const port = event.ports[0];
        invoke<void>('workspace_authorization', {
            attempt: message.attempt,
            provider: typeof message.provider === 'string' ? message.provider : null,
        })
            .then(() => port.postMessage({}), error => port.postMessage({ error: String(error) }))
            .finally(() => port.close());
    } else if (guestReady && message?.type === 'close-workspace-authorization') {
        void invoke<void>('close_workspace_authorization', { attempt: message.attempt }).catch(() => {});
    } else if (message?.type === 'workspace-ready') {
        clearGuestLoadTimer();
        guestReady = true;
        bootFailed = false;
        sendThemeToGuest();
        sendRuntimeToGuest();
        sendEgressProfileToGuest();
        sendShortcutsToGuest();
        sendTerminalEgressDefaultToGuest();
        sendToGuest({
            type: 'visibility',
            hidden: !isHostVisible(),
            blurred: isHostVisible() && !isHostFocused(),
        });
        if (usesGuest(page) && message.page !== page) sendToGuest({ type: 'page', page });
        const dockingActive = dockingState === 'active';
        const moving = !dockingActive && handingOff && allowArrivalMotion && !document.hidden && document.hasFocus()
            && page === 'overview' && Boolean(message.arrival) && animateWorkspaceArrival(message.arrival as WorkspaceArrivalTarget);
        allowArrivalMotion = false;
        if (message.arrival && !moving) sendToGuest({ type: 'arrival-complete' });
        if (handingOff && status) status.textContent = '';
        handingOff = false;
        render();
        if (usesGuest(page) && guestReady) {
            focusGuestFrame();
        }
        if (dockingActive) completeDocking();
    } else if (guestReady && message?.type === 'cat-relay-changed') {
        const kind = message.kind || 'config';
        if (kind === 'bridge' || kind === 'binding') {
            if (isHostCatRelayOnline()) {
                if (kind === 'binding') {
                    clearHostEgressCheckState();
                    resetHostEgressPrewarmCache();
                    if (page === 'settings' || page === 'egress' || page === 'remote') {
                        void loadHostCatRelaySettings(true);
                    } else {
                        void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                    }
                } else if (page === 'settings' || page === 'egress' || page === 'remote') {
                    const targetKey = hostCatRelayTargetKey();
                    const loadSeq = hostCatRelayLoadSeq;
                    void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
                        .then(cfg => {
                            if (hostCatRelayTargetKey() === targetKey && loadSeq === hostCatRelayLoadSeq && isHostCatRelayOnline()) {
                                renderHostLocalCatBridgeState(cfg);
                            }
                        })
                        .catch(() => {});
                    void loadHostCatAccountSummary();
                } else {
                    void loadHostCatAccountSummary();
                }
            }
        } else {
            hostCatRelayLoaded = false;
            hostCatRelayDirty = false;
            clearHostCatAccountRetry(true);
            clearLastGoodCatSummary();
            hostCatAccountSummary = null;
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            if (isHostCatRelayOnline()) {
                if (page === 'settings' || page === 'egress' || page === 'remote') {
                    void loadHostCatRelaySettings(true);
                } else {
                    void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                }
            }
        }
    } else if (guestReady && message?.type === 'shortcut-close-terminal-result') {
        if (message.requestId !== pendingCloseShortcutId) return;
        const handled = Boolean(message.handled);
        clearPendingCloseShortcut();
        if (!handled) {
            invokeHideMainWindow();
        }
    } else if (guestReady && message?.type === 'terminal-font-size') {
        hostTerminalFontSize = clampTerminalFontSize(message.fontSize);
        saveTerminalFontSize(hostTerminalFontSize);
    } else if (guestReady && message?.type === 'terminal-badge') {
        navigation.setTerminalBadge?.({
            count: Number(message.count || 0),
            unread: Boolean(message.unread),
            blockedCount: Number(message.blockedCount || 0),
            doneCount: Number(message.doneCount || 0),
            workingCount: Number(message.workingCount || 0),
        });
    } else if (guestReady && message?.type === 'open-external-url' && typeof message.url === 'string') {
        const trimmedUrl = message.url.trim();
        if (/^https?:\/\//i.test(trimmedUrl)) {
            void invoke('host_open_external_url', { url: trimmedUrl }).catch(() => {});
        }
    } else if (guestReady && message?.type === 'focus-guest') {
        if (usesGuest(page) && page === 'terminal' && !sshMenuOpen && !document.querySelector('dialog[open]')) {
            focusGuestFrame();
        }
    } else if (guestReady && message?.type === 'arrival-visible') {
        workspaceArrival?.cleanup();
    } else if (guestReady && usesGuest(page) && message?.type === 'page-ready' && message.page === page) {
        render();
        const flushedShortcut = flushPendingGuestShortcut(page);
        if (message.focus) {
            const targetPage = page;
            const restore = message.restore;
            focusGuestFrame(() => {
                if (guestReady && usesGuest(page) && page === targetPage) {
                    sendToGuest({ type: 'focus', page: targetPage, restore });
                }
            });
        } else if (!flushedShortcut && page === 'terminal') {
            focusGuestFrame(() => {
                if (guestReady && usesGuest(page) && page === 'terminal') {
                    sendToGuest({ type: 'focus', page: 'terminal' });
                }
            });
        }
    } else if (guestReady && usesGuest(page) && message?.type === 'page') {
        const destination = navigation.pageFor(message.page);
        if (destination?.id === 'overview' || (destination && !destination.host)) {
            if (destination.id !== 'overview') skipWorkspaceArrival();
            if (SUBVIEW_RETURN_PAGES.has(destination.id)) {
                if (message.origin?.page === page && destination.id !== page) rememberOrigin(message.origin);
            } else {
                returnPath.length = 0;
            }
            if (message.traceReturn && returnPath.at(-1)?.page === destination.id) returnPath.pop();
            page = destination.id;
            savePage();
            renderNavigation();
        }
    } else if (guestReady && usesGuest(page) && message?.type === 'navigate-settings') {
        const section = typeof message.section === 'string' && message.section ? message.section : 'cat-relay';
        const cleanSection = section.trim().toLowerCase();
        if (cleanSection === 'egress') {
            void openPage('egress', true);
        } else if (cleanSection === 'remote' || cleanSection === 'bridge' || cleanSection === 'binding' || cleanSection === 'cat-account' || cleanSection === 'network') {
            void openPage('remote', true);
        } else {
            if (message.origin?.page === page) rememberOrigin(message.origin);
            void openPage('settings', true, undefined, { section });
        }
    } else if (guestReady && usesGuest(page) && message?.type === 'host') {
        if (message.action === 'ssh-disconnect') {
            void switchToLocalHost();
            return;
        }
        if (message.action === 'stop') {
            if (activeSshHost) {
                void switchToLocalHost();
            } else if (isLegacyVm() || isLocalHost()) void stopWorkspace();
            else {
                const feedback = byId('target-mode-status');
                if (feedback) feedback.textContent = '远程 VPS 请在服务器端停止，或在此切换回本机模式。';
                void openPage('settings', true, undefined, { section: 'runtime' });
            }
        }
        if (message.action === 'egress') {
            void openPage('egress', true);
        }
        if (message.action === 'remote') {
            void openPage('remote', true);
        }
        if (message.action === 'settings') {
            const section = typeof message.section === 'string' ? message.section : '';
            const cleanSection = section.trim().toLowerCase();
            if (cleanSection === 'egress') {
                void openPage('egress', true);
            } else if (cleanSection === 'remote' || cleanSection === 'bridge' || cleanSection === 'binding' || cleanSection === 'cat-account' || cleanSection === 'network') {
                void openPage('remote', true);
            } else {
                if (message.origin?.page === page) rememberOrigin(message.origin);
                void openPage('settings', true, undefined, section ? { section } : null);
            }
        }
        if (message.action === 'tools') {
            if (isLegacyVm()) {
                void openPage('tools', true);
            } else {
                void openPage('local', true);
            }
        }
    }
});

const SETTINGS_TABS: readonly SettingsTab[] = ['cat', 'general', 'shortcuts', 'update'];
let activeSettingsTab: SettingsTab = 'cat';

function normalizeSettingsTab(raw: unknown): SettingsTab {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'cat' || clean === 'cat-relay' || clean === 'cat-wallet' || clean === 'cat-key' || clean === 'wallet') {
        return 'cat';
    }
    if (clean === 'general' || clean === 'appearance' || clean === 'runtime' || clean === 'advanced' || clean === 'proxy') {
        return 'general';
    }
    if (clean === 'shortcuts' || clean === 'shortcut' || clean === 'keybindings' || clean === 'keyboard') {
        return 'shortcuts';
    }
    if (clean === 'update' || clean === 'software-update') {
        return 'update';
    }
    return 'cat';
}

function syncSettingsOfflineBar(): void {
    const online = isHostCatRelayOnline();
    const offlineBar = byId('host-cat-relay-offline');
    if (offlineBar) {
        const needsOnlineNotice = activeSettingsTab === 'cat' || activeSettingsTab === 'general';
        offlineBar.hidden = online || !needsOnlineNotice;
    }
    const egressOfflineBar = byId('host-egress-offline');
    if (egressOfflineBar) {
        egressOfflineBar.hidden = online;
    }
    const remoteOfflineBar = byId('host-remote-offline');
    if (remoteOfflineBar) {
        remoteOfflineBar.hidden = online;
    }
}

function openSettingsTab(tab: string, options: OpenSettingsTabOptions | HTMLElement | null = {}): SettingsTab {
    const opts: OpenSettingsTabOptions = options && !(options instanceof HTMLElement) ? options : {};
    const nextTab = normalizeSettingsTab(tab);
    if (nextTab !== activeSettingsTab) {
        disarmHostCatClearKey();
        cancelShortcutRecording(true);
    }
    activeSettingsTab = nextTab;
    const tabsRoot = byId('settings-tabs');
    if (tabsRoot) {
        for (const btn of tabsRoot.querySelectorAll<HTMLElement>('[data-settings-tab]')) {
            const active = btn.dataset.settingsTab === nextTab;
            btn.setAttribute('aria-selected', String(active));
            btn.tabIndex = active ? 0 : -1;
            if (active && opts.focusTab) {
                btn.focus({ preventScroll: true });
            }
        }
    }
    for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-panel]')) {
        panel.hidden = panel.dataset.settingsPanel !== nextTab;
    }
    syncSettingsOfflineBar();
    renderSidebarCatPill();
    if (nextTab === 'shortcuts') {
        renderShortcutsSettings();
    }
    if (nextTab === 'update') {
        void loadHostUpdateStatus(false);
    }
    if (!opts.preserveScroll && stage) {
        stage.scrollTop = 0;
    }
    return nextTab;
}
window.openSettingsTab = openSettingsTab;

(() => {
    const tabsRoot = byId('settings-tabs');
    if (!tabsRoot) return;
    tabsRoot.addEventListener('click', event => {
        const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-settings-tab]') : null;
        if (!btn?.dataset.settingsTab) return;
        openSettingsTab(btn.dataset.settingsTab);
    });
    tabsRoot.addEventListener('keydown', event => {
        const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-settings-tab]') : null;
        if (!btn?.dataset.settingsTab) return;
        const idx = SETTINGS_TABS.indexOf(btn.dataset.settingsTab as SettingsTab);
        if (idx === -1) return;
        let nextIdx = -1;
        if (event.key === 'ArrowRight') nextIdx = (idx + 1) % SETTINGS_TABS.length;
        else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
        else if (event.key === 'Home') nextIdx = 0;
        else if (event.key === 'End') nextIdx = SETTINGS_TABS.length - 1;
        if (nextIdx === -1) return;
        event.preventDefault();
        openSettingsTab(SETTINGS_TABS[nextIdx], { focusTab: true });
    });
})();

function focusSettingsSection(section: string): void {
    if (page !== 'settings' || !section) return;
    const clean = String(section).trim().toLowerCase();
    if (clean === 'egress') {
        void openPage('egress', true);
        return;
    }
    if (clean === 'remote' || clean === 'cat-account' || clean === 'bridge' || clean === 'binding' || clean === 'network') {
        void openPage('remote', true);
        return;
    }
    openSettingsTab(clean, { preserveScroll: true });
    requestAnimationFrame(() => {
        if (page !== 'settings') return;
        const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
        if (clean === 'cat-relay' || clean === 'cat-key') {
            if (!hasHostCatBuyerKey()) {
                hostCatRelayEditing = false;
                syncHostCatRelayCollapse();
            }
            const panel = byId('host-cat-relay-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
            const form = byId('host-cat-relay-form');
            const editBtn = byId<HTMLButtonElement>('host-cat-relay-edit-btn');
            const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
            const gwAdv = byId('host-cat-gateway-advanced');
            const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
            const targetEl: HTMLElement | null = (form && form.hidden)
                ? (editBtn && !editBtn.disabled ? editBtn : null)
                : (keyInput && !keyInput.disabled)
                    ? keyInput
                    : (gwInput && !gwInput.disabled && (!gwAdv || !gwAdv.hidden) ? gwInput : null);
            targetEl?.focus({ preventScroll: true });
        } else if (clean === 'cat-wallet' || clean === 'wallet') {
            if (!hasHostCatBuyerKey() && !hostCatAccountSummary?.configured) {
                hostCatRelayEditing = true;
                syncHostCatRelayCollapse();
                const panel = byId('host-cat-relay-panel');
                panel?.scrollIntoView({ behavior, block: 'start' });
                const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
                if (keyInput && !keyInput.disabled) {
                    keyInput.focus({ preventScroll: true });
                }
            } else {
                const card = byId('host-cat-account-card');
                card?.scrollIntoView({ behavior, block: 'start' });
                const refreshBtn = byId<HTMLButtonElement>('host-cat-account-refresh');
                const portalLink = byId<HTMLAnchorElement>('host-cat-account-portal-link');
                const targetEl: HTMLElement | null = (refreshBtn && !refreshBtn.hidden && !refreshBtn.disabled)
                    ? refreshBtn
                    : (portalLink && !portalLink.hidden ? portalLink : null);
                targetEl?.focus({ preventScroll: true });
            }
        } else if (clean === 'egress') {
            void openPage('egress', true);
            return;
        } else if (clean === 'remote' || clean === 'cat-account' || clean === 'bridge' || clean === 'binding' || clean === 'network') {
            void openPage('remote', true);
            return;
        } else if (clean === 'proxy') {
            const panel = byId('host-upstream-proxy-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
        } else if (clean === 'runtime') {
            setTargetModeEditorOpen(true);
            const panel = byId('host-runtime-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
        } else if (clean === 'update' || clean === 'software-update') {
            void loadHostUpdateStatus(false);
            if (stage) stage.scrollTop = 0;
        } else {
            if (stage) stage.scrollTop = 0;
        }
    });
}

function savePage(): void {
    if (params.get('page') !== page && (page !== 'overview' || params.has('page'))) {
        params.set('page', page);
        history.replaceState(null, '', location.pathname + '?' + params);
    }
}

async function openPage(
    destination: string,
    moveFocus = false,
    restoreOrigin?: NavigationOrigin,
    options: OpenPageOptions | null = null
): Promise<void> {
    destination = navigation.resolvePageId ? navigation.resolvePageId(destination, 'overview') : destination;
    if (destination === 'settings' && options?.section) {
        const cleanSec = String(options.section).trim().toLowerCase();
        if (cleanSec === 'egress') {
            destination = 'egress';
            options = null;
        } else if (cleanSec === 'remote' || cleanSec === 'cat-account' || cleanSec === 'bridge' || cleanSec === 'binding' || cleanSec === 'network') {
            destination = 'remote';
            options = null;
        }
    }
    if (!isLegacyVm() && destination === 'network') destination = 'remote';
    if (isLegacyVm() && !verified && destination !== 'settings') destination = 'overview';
    if (!isLegacyVm() && destination === 'tools') destination = 'local';
    if (!isLegacyVm() && destination === 'account') destination = 'overview';
    const next = navigation.pageFor(destination);
    if (!next) return;
    if (stopping || (!running && destination === 'network')) return;
    const previous = page;
    if (previous === 'settings' && destination !== 'settings') {
        setTargetRemoteTokenVisible(false);
        setHostCatRelayKeyVisible(false);
        disarmHostCatClearKey();
        cancelShortcutRecording(true);
        const configDialog = byId<HTMLDialogElement>('host-config-editor');
        if (configDialog?.open) configDialog.close();
    }
    if (previous === 'remote' && destination !== 'remote') {
        clearHostRemoteConnectPoll();
        closeHostBindingPanel();
        disarmHostNodeUnbind();
    }
    if (previous === 'egress' && destination !== 'egress') {
        clearHostEgressProxyWarmupTimer();
        stopHostEgressPoll();
    }
    if (destination !== 'overview') skipWorkspaceArrival();
    if (destination === 'settings' || destination === 'egress' || destination === 'remote') cancelDocking();
    if (guestReady && usesGuest(previous) && !usesGuest(destination)) sendToGuest({ type: 'workspace-hidden' });
    page = destination;
    if (previous !== page || usesGuest(page)) {
        resetDesktopViewportScroll();
    }
    if (!SUBVIEW_RETURN_PAGES.has(page)) {
        returnPath.length = 0;
    }
    savePage();
    if (usesGuest(page) && guestReady) {
        if (!document.body.hasAttribute('data-guest-visible')) {
            render();
        } else {
            if (guest) guest.inert = false;
            renderNavigation();
        }
        const serializableRestore = restoreOrigin
            ? {
                page: restoreOrigin.page,
                scroll: restoreOrigin.scroll,
                ...('triggerId' in restoreOrigin ? { triggerId: (restoreOrigin as { triggerId?: unknown }).triggerId } : {}),
                ...('node' in restoreOrigin ? { node: (restoreOrigin as { node?: unknown }).node } : {}),
            }
            : undefined;
        sendToGuest({ type: 'page', page, focus: moveFocus, restore: serializableRestore });
        return;
    }
    render();
    if (usesGuest(page)) {
        if (opening || guestOrigin) return;
        if (activeSshHost) {
            if (!activeSshHost.disconnected) {
                loadGuest(buildSshGuestUrl(activeSshHost), usesGuest(page) ? page : destination, false, true);
            }
            return;
        }
        opening = true;
        try {
            let url: string | null = '';
            if (targetMode === 'local_host') {
                const started = await invoke<HostTargetView>('host_start_local');
                targetInfo = started;
                syncTargetUi(started);
                url = buildTargetGuestUrl(started);
            } else if (targetMode === 'remote_vps') {
                const view = targetInfo?.active_url ? targetInfo : await invoke<HostTargetView>('host_target_get');
                targetInfo = view;
                syncTargetUi(view);
                url = buildTargetGuestUrl(view);
            } else {
                url = await invoke<string | null>('vm_open');
            }
            if (url) {
                loadGuest(url, usesGuest(page) ? page : destination);
                return;
            }
            running = false;
            bootFailed = true;
            render();
        } catch (error) {
            bootFailed = true;
            if (status) status.textContent = String(error);
            render();
        } finally {
            opening = false;
        }
    }
    if (page === 'tools' && isLegacyVm()) {
        window.modelcatUpdateTools?.(running);
        void loadVmLimits();
    }
    if (page === 'egress') {
        syncHostCatRelayPanel(true);
        syncHostEgressPoll();
        if (isHostCatRelayOnline() && !hostEgressProxyInFlight) {
            if (hostEgressProxyStatus?.starting) {
                hostEgressProxyWarmupAttempts = 0;
                clearHostEgressProxyWarmupTimer();
                void probeHostTerminalProxyStatus();
            } else if (!isHostEgressProxyFresh() && !hostCatRelayLoading) {
                void probeHostTerminalProxyStatus();
            }
        }
        if (hostCatRelayLoaded && !hostCatRelayLoading) {
            maybeAutoProbeHostEgress();
        }
    }
    if (page === 'remote') {
        syncHostCatRelayPanel(true);
    }
    if (page === 'settings') {
        openSettingsTab(options?.section || activeSettingsTab || 'cat', { preserveScroll: Boolean(options?.section) });
        syncHostCatRelayPanel(true);
        syncHostWorkspaceConfigPanel(true);
        void loadHostUpdateStatus(false);
    }
    if (isLegacyVm() && (page === 'account' || previous === 'account')) window.modelcatUpdateAccount?.();
    if (page === 'settings' && options?.section) {
        focusSettingsSection(options.section);
    } else if (moveFocus) {
        if (usesGuest(page) && guestReady) {
            if (restoreOrigin?.trigger) {
                restoreOrigin.trigger.focus({ preventScroll: true });
            } else {
                focusGuestFrame();
            }
        } else if (!usesGuest(page)) {
            const target = restoreOrigin?.trigger || byId(verified || page === 'settings' || page === 'egress' || page === 'remote' ? 'page-title' : 'key');
            target?.focus({ preventScroll: true });
            if (stage) stage.scrollTop = restoreOrigin?.scroll || 0;
        }
    }
}
window.modelcatOpenPage = (destination, sectionOrTrigger, maybeTrigger) => {
    const resolved = navigation.resolvePageId ? navigation.resolvePageId(destination, 'overview') : destination;
    if (typeof sectionOrTrigger === 'string' && sectionOrTrigger.trim()) {
        const section = sectionOrTrigger.trim();
        const cleanSec = section.toLowerCase();
        const effectiveDest = resolved === 'settings' && cleanSec === 'egress'
            ? 'egress'
            : resolved === 'settings' && (cleanSec === 'remote' || cleanSec === 'cat-account' || cleanSec === 'bridge' || cleanSec === 'binding' || cleanSec === 'network')
                ? 'remote'
                : resolved;
        if (SUBVIEW_RETURN_PAGES.has(effectiveDest) && effectiveDest !== page) {
            rememberOrigin(hostOrigin(maybeTrigger));
        }
        return openPage(destination, true, undefined, { section });
    }
    if (SUBVIEW_RETURN_PAGES.has(resolved) && resolved !== page) {
        rememberOrigin(hostOrigin(sectionOrTrigger instanceof HTMLElement ? sectionOrTrigger : null));
    }
    return openPage(destination, true);
};

function showStartupStage(message: string): void {
    clearTimeout(stageTimer);
    if (!status || status.textContent === message) return;
    const show = (): void => {
        stageShownAt = performance.now();
        status.textContent = message;
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            status.animate(
                [{ opacity: 0.45, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }],
                { duration: 160, easing: 'ease-out' }
            );
        }
    };
    const delay = stageShownAt + 900 - performance.now();
    if (delay > 0) stageTimer = setTimeout(show, delay);
    else show();
}

async function startWorkspace(): Promise<void> {
    if (targetMode === 'remote_vps') return;
    if (isLegacyVm() && (busy || !verified)) return;
    if (isLocalHost() && busy) return;
    busy = true;
    starting = true;
    allowArrivalMotion = page === 'overview' && !document.hidden && document.hasFocus();
    startFailed = false;
    bootFailed = false;
    stageShownAt = -Infinity;
    const dockDuringStart = page === 'overview' || !navigation.pageFor(page)?.host;
    if (dockDuringStart) beginDocking('stage', '启动本地服务');
    render();
    showStartupStage(isLocalHost() ? '正在启动本机工作区…' : '正在检查工作区…');
    try {
        let url = '';
        if (isLocalHost()) {
            const started = await invoke<HostTargetView>('host_start_local');
            if (stopping) {
                cancelDocking();
                return;
            }
            targetInfo = started;
            syncTargetUi(started);
            verified = true;
            ready = true;
            running = true;
            runtimeHealth = { vm_running: true, node_running: true };
            url = buildTargetGuestUrl(started);
            if (!url) throw new Error('本机工作区未返回有效访问地址');
        } else {
            url = await invoke<string>('vm_start', { directory });
            if (stopping) {
                cancelDocking();
                return;
            }
            running = true;
        }
        if (page === 'overview' || !navigation.pageFor(page)?.host) {
            handingOff = page === 'overview';
            guestReady = false;
            if (status) status.textContent = handingOff ? '正在打开首页…' : '';
            advanceDockingToRoute();
            loadGuest(url, page, handingOff && allowArrivalMotion);
        } else {
            cancelDocking();
            if (status) status.textContent = '';
            if (page === 'tools' && isLegacyVm()) window.modelcatUpdateTools?.(running);
        }
    } catch (error) {
        cancelDocking();
        handingOff = false;
        startFailed = !running;
        bootFailed = !running && isLocalHost();
        if (status) status.textContent = String(error);
    } finally {
        busy = stopping;
        starting = false;
        clearTimeout(stageTimer);
        render();
    }
}

async function retryRemoteVps(): Promise<void> {
    if (targetMode !== 'remote_vps' || busy) return;
    busy = true;
    bootFailed = false;
    if (status) status.textContent = '正在重新连接远程 VPS…';
    beginDocking('stage', '连接远程节点');
    render();
    try {
        const view = await invoke<HostTargetView>('host_target_get');
        targetInfo = view;
        syncTargetUi(view);
        if (!view?.active_url || view.healthy === false) {
            running = false;
            bootFailed = true;
            cancelDocking();
            if (status) status.textContent = '无法连接到远程 VPS，请检查地址、服务状态或管理令牌。';
            return;
        }
        running = true;
        guestReady = false;
        guestOrigin = '';
        runtimeHealth = { vm_running: true, node_running: true };
        if (status) status.textContent = '';
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(view), usesGuest(page) ? page : 'overview');
    } catch (error) {
        cancelDocking();
        running = false;
        bootFailed = true;
        if (status) status.textContent = String(error);
    } finally {
        busy = false;
        render();
    }
}

function getVmLimitInput(form: HTMLFormElement, key: VmLimitKey): HTMLInputElement | null {
    const item = form.elements.namedItem(key);
    return item instanceof HTMLInputElement ? item : null;
}

function syncResourceControls(): void {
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

async function loadVmLimits(limits?: VmLimits): Promise<void> {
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

const appearanceControl = byId<HTMLFieldSetElement>('appearance');
const appearanceMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
let savedAppearance: AppearanceMode = 'system';

function resolveAppearanceTheme(mode: string): 'light' | 'dark' {
    if (mode === 'light' || mode === 'dark') return mode;
    return appearanceMediaQuery.matches ? 'dark' : 'light';
}

function sendThemeToGuest(): void {
    if (!guestReady) return;
    sendToGuest({
        type: 'theme',
        mode: savedAppearance,
        theme: resolveAppearanceTheme(savedAppearance),
    });
}

function applyHostAppearance(mode: string): void {
    const clean: AppearanceMode = mode === 'light' || mode === 'dark' ? mode : 'system';
    const resolved = resolveAppearanceTheme(clean);
    document.documentElement.dataset.theme = resolved;
    try { localStorage.setItem('modelcat.appearance', clean); } catch {}
    sendThemeToGuest();
}

appearanceMediaQuery.addEventListener?.('change', () => {
    if (savedAppearance === 'system') applyHostAppearance('system');
});

async function updateAppearance(mode?: string): Promise<void> {
    const error = byId('appearance-error');
    if (appearanceControl) appearanceControl.disabled = true;
    if (error) error.hidden = true;
    try {
        savedAppearance = await invoke<AppearanceMode>('desktop_appearance', mode ? { mode } : {});
        applyHostAppearance(savedAppearance);
    } catch (failure) {
        if (error) {
            error.textContent = String(failure);
            error.hidden = false;
        }
    } finally {
        if (appearanceControl) {
            const radio = appearanceControl.querySelector<HTMLInputElement>('input[value="' + savedAppearance + '"]');
            if (radio) radio.checked = true;
            appearanceControl.disabled = false;
        }
    }
}

if (appearanceControl) {
    appearanceControl.onchange = event => {
        const target = event.target;
        if (target instanceof HTMLInputElement) {
            void updateAppearance(target.value);
        }
    };
}

async function updateStopOnExit(enabled?: boolean): Promise<void> {
    if (!isLegacyVm()) return;
    const error = byId('settings-error');
    const retry = byId<HTMLButtonElement>('exit-retry');
    const feedback = byId('exit-save-status');
    if (toggle) toggle.disabled = true;
    if (retry) retry.hidden = true;
    if (error) error.hidden = true;
    if (feedback) feedback.textContent = enabled === undefined ? '' : '正在保存运行偏好…';
    try {
        savedStopOnExit = await invoke<boolean>('vm_stop_on_exit', enabled === undefined ? {} : { enabled });
        if (!isLegacyVm()) return;
        if (toggle) {
            toggle.checked = savedStopOnExit;
            toggle.disabled = false;
        }
        if (enabled !== undefined && feedback) {
            feedback.textContent = savedStopOnExit ? '已保存，退出时会关闭工作区。' : '已保存，退出后工作区将继续运行。';
        }
    } catch (failure) {
        if (!isLegacyVm()) return;
        if (feedback) feedback.textContent = '';
        if (error) {
            error.textContent = String(failure);
            error.hidden = false;
        }
        if (toggle) toggle.checked = savedStopOnExit;
        if (retry) retry.hidden = false;
    }
}

async function restoreLocalHost(): Promise<void> {
    const action = params.get('action');
    if (action === 'stopped' || action === 'stop') {
        params.delete('action');
        const query = params.toString();
        history.replaceState(null, '', location.pathname + (query ? '?' + query : ''));
    }
    if (action === 'stopped') {
        cancelDocking(true);
        if (targetInfo) {
            targetInfo = { ...targetInfo, healthy: false };
            syncTargetUi(targetInfo);
        }
        verified = true;
        ready = true;
        running = false;
        busy = false;
        stopping = false;
        starting = false;
        handingOff = false;
        startFailed = false;
        bootFailed = false;
        guestReady = false;
        guestOrigin = '';
        if (guest) guest.src = 'about:blank';
        runtimeHealth = { vm_running: false, node_running: false };
        if (status) status.textContent = params.get('status') || '';
        page = 'overview';
        savePage();
        render();
        return;
    }
    if (action === 'stop') {
        cancelDocking(true);
        verified = true;
        ready = true;
        running = true;
        busy = false;
        stopping = false;
        page = 'overview';
        await stopWorkspace();
        return;
    }
    const started = await invoke<HostTargetView>('host_start_local');
    targetInfo = started;
    syncTargetUi(started);
    verified = true;
    ready = true;
    running = true;
    busy = false;
    stopping = false;
    startFailed = false;
    bootFailed = false;
    runtimeHealth = { vm_running: true, node_running: true };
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
    page = requestedPageRaw === 'tools'
        ? 'local'
        : requestedPageRaw === 'account'
            ? 'overview'
            : requestedPageRaw === 'network'
                ? 'remote'
                : requestedPageRaw;
    savePage();
    render();
    if (page === 'settings') {
        if (requestedSection) focusSettingsSection(requestedSection);
        else openSettingsTab('cat');
    } else if (page === 'remote' || page === 'egress') {
        syncHostCatRelayPanel(true);
    }
    if (usesGuest(page)) {
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(started), page);
    } else {
        cancelDocking(true);
    }
}

async function restoreRemoteVps(target: HostTargetView): Promise<void> {
    verified = true;
    ready = true;
    running = Boolean(target.active_url);
    busy = false;
    stopping = false;
    startFailed = false;
    bootFailed = !target.active_url;
    runtimeHealth = { vm_running: true, node_running: target.healthy !== false };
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
        page = 'settings';
        savePage();
        render();
        focusSettingsSection('runtime');
        return;
    }
    page = requestedPageRaw === 'tools'
        ? 'local'
        : requestedPageRaw === 'account'
            ? 'overview'
            : requestedPageRaw === 'network'
                ? 'remote'
                : requestedPageRaw;
    savePage();
    render();
    if (page === 'settings') {
        if (requestedSection) focusSettingsSection(requestedSection);
        else openSettingsTab('cat');
    } else if (page === 'remote' || page === 'egress') {
        syncHostCatRelayPanel(true);
    }
    if (usesGuest(page)) {
        advanceDockingToRoute();
        loadGuest(buildTargetGuestUrl(target), page);
    } else {
        cancelDocking(true);
    }
}

async function restoreLegacyVm(): Promise<void> {
    void updateStopOnExit();
    verified = await invoke<boolean>('vm_platform_verified');
    if (!verified) {
        cancelDocking(true);
        const market = new URL('/market', await invoke<string>('vm_platform_gateway'));
        const platformLink = byId<HTMLAnchorElement>('platform-link');
        if (platformLink) platformLink.href = market.href;
        const platformHost = byId('platform-host');
        if (platformHost) platformHost.textContent = market.host;
    }
    directory = await invoke<string>(verified ? 'vm_workspace_directory' : 'vm_default_directory');
    ready = true;
    busy = verified;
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
    if (!verified && page === 'overview') byId<HTMLInputElement>('key')?.focus();
    if (!verified) return;
    running = await invoke<boolean>('vm_attach_workspace', { directory });
    busy = false;
    render();
    if (!running) cancelDocking(true);
    if (running) {
        if (params.get('action') === 'stop') {
            cancelDocking(true);
            await stopWorkspace();
            return;
        }
        if (page === 'tools') window.modelcatUpdateTools?.(running);
        if ((page === 'overview' && !params.has('status')) || !navigation.pageFor(page)?.host) await openPage(page);
        else cancelDocking(true);
    }
}

async function restore(): Promise<void> {
    try {
        if (activeSshHost === null) {
            await invoke<SshHostsListResponse>('ssh_host_disconnect').catch(() => {});
        }
        const target = await invoke<HostTargetView>('host_target_get');
        targetMode = target?.mode || 'local_host';
        targetInfo = target;
        syncTargetUi(target);
        if (targetMode === 'remote_vps' && dockingState === 'active' && dockingStep === 0) {
            setDockingStep(0, '连接远程节点');
        }

        if (targetMode === 'local_host') {
            await restoreLocalHost();
            return;
        }
        if (targetMode === 'remote_vps') {
            await restoreRemoteVps(target);
            return;
        }
        await restoreLegacyVm();
    } catch (error) {
        cancelDocking(true);
        ready = true;
        busy = false;
        bootFailed = true;
        if (status) status.textContent = String(error);
        if (!isLegacyVm()) {
            verified = true;
            page = 'settings';
        }
        render();
        if (isLegacyVm() && !verified && page === 'overview') {
            const platformStatus = byId('platform-status');
            if (platformStatus) platformStatus.textContent = '暂时无法读取本机的工作区状态，请重新打开 ModelCat。';
        }
    }
}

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
    if (switchingTarget || !isTargetModeDirty()) return;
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

    switchingTarget = true;
    if (feedback) feedback.textContent = selected === 'remote_vps' ? '正在验证并连接远程节点…' : '正在切换连接目标…';
    render();
    try {
        const view = await invoke<HostTargetView>('host_target_set', { mode, remoteToken });
        const tokenField = byId<HTMLInputElement>('target-remote-token');
        if (tokenField) tokenField.value = '';
        setTargetRemoteTokenVisible(false);
        syncTargetRemoteTokenToggle();
        guestReady = false;
        guestOrigin = '';
        guest?.removeAttribute('src');
        activeSshHost = null;
        stopSshHealthPoll();
        targetMode = view.mode;
        targetInfo = view;
        bootFailed = false;
        resetHostNodeCaches();
        setTargetModeEditorOpen(false);
        syncTargetUi(view);
        if (view.mode === 'local_host') {
            verified = true;
            ready = true;
            running = true;
            busy = false;
            stopping = false;
            startFailed = false;
            runtimeHealth = { vm_running: true, node_running: true };
            if (feedback) feedback.textContent = '已切换到本机模式（' + (view.bind || '') + '）';
            page = 'overview';
            savePage();
            beginDocking('stage', '启动本地服务');
            render();
            loadGuest(buildTargetGuestUrl(view), 'overview');
        } else {
            verified = true;
            ready = true;
            running = Boolean(view.active_url) && view.healthy !== false;
            busy = false;
            stopping = false;
            startFailed = false;
            bootFailed = Boolean(view.active_url) && view.healthy === false;
            runtimeHealth = { vm_running: true, node_running: view.healthy !== false };
            if (feedback) feedback.textContent = '已连接到远程 VPS';
            page = 'overview';
            savePage();
            if (view.active_url && view.healthy !== false) beginDocking('stage', '连接远程节点');
            render();
            if (view.active_url) loadGuest(buildTargetGuestUrl(view), 'overview');
        }
    } catch (error) {
        if (feedback) feedback.textContent = '切换失败：' + String(error);
    } finally {
        switchingTarget = false;
        render();
    }
});

navigation.onNavigate(destination => {
    returnPath.length = 0;
    void openPage(destination, true);
});

function showWorkspaceStopping(): void {
    cancelDocking(true);
    returnPath.length = 0;
    workspaceArrival?.finishEarly();
    clearTimeout(stageTimer);
    handingOff = starting = false;
    page = 'overview';
    busy = true;
    stopping = true;
    if (status) status.textContent = '';
    render();
}

async function stopWorkspace(): Promise<void> {
    if (targetMode === 'remote_vps') return;
    if (busy || !running) return;
    if (isLocalHost()) {
        showWorkspaceStopping();
        if (status) status.textContent = '正在停止本机工作区…';
        try {
            clearGuestLoadTimer();
            const view = await invoke<HostTargetView | null>('host_stop_local');
            if (view) {
                targetInfo = view;
                syncTargetUi(view);
            }
            guestReady = false;
            guestOrigin = '';
            if (guest) guest.src = 'about:blank';
            running = false;
            stopping = false;
            busy = false;
            startFailed = false;
            bootFailed = false;
            page = 'overview';
            runtimeHealth = { vm_running: false, node_running: false };
            if (status) status.textContent = '';
            savePage();
            render();
        } catch (error) {
            busy = false;
            stopping = false;
            if (status) status.textContent = String(error);
            render();
        }
        return;
    }
    showWorkspaceStopping();
    try {
        await invoke<void>('vm_stop');
    } catch (error) {
        busy = false;
        stopping = false;
        if (status) status.textContent = String(error);
        render();
    }
}

const startBtn = byId<HTMLButtonElement>('start');
if (startBtn) {
    startBtn.onclick = () => {
        if (busy || handingOff) return;
        if (running) void openPage('overview', true);
        else void startWorkspace();
    };
}
const offlineStartBtn = byId<HTMLButtonElement>('offline-start');
if (offlineStartBtn) {
    offlineStartBtn.onclick = () => {
        if (targetMode === 'remote_vps') void retryRemoteVps();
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
        if (!isLegacyVm() || busy || !verified) return;
        busy = true;
        stopping = true;
        platformLogoutBtn.textContent = running ? '正在停止工作区并退出…' : '正在退出…';
        if (status) status.textContent = '';
        render();
        try {
            await invoke<void>('vm_logout_platform');
            location.replace(location.pathname);
        } catch (error) {
            if (status) status.textContent = '退出平台账号失败：' + String(error);
            stopping = busy = false;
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
        if (!running && (isLegacyVm() || isLocalHost())) await startWorkspace();
        if (running && page === origin.page) {
            rememberOrigin(origin);
            await openPage('network', true);
        }
    };
}
if (toggle) {
    toggle.onchange = () => { void updateStopOnExit(toggle.checked); };
}
const exitRetryBtn = byId<HTMLButtonElement>('exit-retry');
if (exitRetryBtn) {
    exitRetryBtn.onclick = () => { void updateStopOnExit(); };
}

const chooseDirBtn = byId<HTMLButtonElement>('choose');
if (chooseDirBtn) {
    chooseDirBtn.onclick = async () => {
        if (!isLegacyVm()) return;
        busy = true;
        render();
        try {
            const selected = await invoke<string | null>('vm_choose_directory', { directory });
            if (selected) {
                directory = selected;
                if (status) status.textContent = '';
            }
        } catch (error) {
            if (status) status.textContent = String(error);
        } finally {
            busy = false;
            render();
        }
    };
}

const platformForm = byId<HTMLFormElement>('platform-form');
if (platformForm) {
    platformForm.onsubmit = async event => {
        event.preventDefault();
        if (!isLegacyVm() || verifying || verified) return;
        if (navigator.onLine === false) {
            updateConnectivity();
            return;
        }
        const submit = byId<HTMLButtonElement>('platform-submit');
        const key = byId<HTMLInputElement>('key');
        const feedback = byId('platform-status');
        if (!submit || !key || !feedback) return;
        verifying = true;
        verificationFailed = false;
        verificationInterrupted = false;
        key.readOnly = true;
        key.removeAttribute('aria-invalid');
        submit.disabled = true;
        submit.textContent = '正在验证…';
        feedback.textContent = '';
        try {
            await invoke<void>('vm_verify_platform', { key: key.value });
            key.value = '';
            verified = true;
            await openPage('overview', true);
        } catch (error) {
            verificationFailed = true;
            const message = String(error);
            feedback.textContent = message;
            if (/拒绝了此 API Key|API Key 格式无效|API Key 验证失败/.test(message)) key.setAttribute('aria-invalid', 'true');
        } finally {
            verifying = false;
            key.readOnly = false;
            submit.disabled = false;
            submit.textContent = verificationFailed ? '重试验证' : '验证并继续';
            updateConnectivity();
            if (verificationFailed && page === 'overview') key.focus();
        }
    };
}

// =========================================================================
// FIRST-LEVEL SETTINGS: CAT MANAGED RELAY PANEL
// =========================================================================
let hostCatRelayState: HostCatRelayConfig | null = null;
let hostCatRelayDirty = false;
let hostCatRelayEditing = false;
let hostCatRelayBusy = false;
let hostCatRelayLoading = false;
let hostCatRelayLoaded = false;
let hostCatRelayLoadSeq = 0;
let hostCatRelayProbeSeq = 0;
let hostCatRelayProfileSeq = 0;
let hostCatRelayCheckSeq = 0;
let hostCatRelayWasOnline = false;
let hostEgressProfile: HostEgressProfile | null = null;
let hostEgressRegions: HostCatRelayRegionsResponse | null = null;
let hostEgressProxyStatus: HostTerminalProxyStatus | null = null;
let hostEgressProxySeq = 0;
let hostEgressProxyCopyTimer = 0;
let hostEgressProxyWarmupTimer = 0;
let hostEgressProxyWarmupAttempts = 0;
const HOST_EGRESS_POLL_INTERVAL_MS = 30_000;
let hostEgressPollTimer = 0;
let hostEgressPollInFlight = false;
const EGRESS_AUTO_CHECK_TTL_MS = 60_000;
const EGRESS_PREWARM_TTL_MS = 60_000;
let hostEgressPrewarmTargetKey = '';
let hostEgressPrewarmSeq = 0;
let hostEgressPrewarmInFlight = false;
let hostEgressProfileAt = 0;
let hostEgressRegionsAt = 0;
let hostEgressProxyAt = 0;
let hostEgressProxyInFlight = false;
let hostEgressLastCheckText = '';
let hostEgressLastCheckParts: string[] = [];
let hostEgressLastCheckTone = '';
let hostEgressLastCheckAt = 0;
let hostEgressLastCheckRegion = '';
let hostEgressLastCheckFingerprint = '';
let hostCatRelayConfigFingerprint = '';
let hostCatRelayChecking = false;
let hostEgressCheckFeedbackTimer = 0;
let hostCatClearKeyArmed = false;
let hostCatClearKeyTimer = 0;

function resetHostEgressPrewarmCache(): void {
    hostEgressPrewarmTargetKey = '';
    hostEgressPrewarmSeq++;
    hostEgressPrewarmInFlight = false;
    hostEgressProfileAt = 0;
    hostEgressRegionsAt = 0;
    hostEgressProxyAt = 0;
}

function isHostEgressProfileFresh(): boolean {
    return hostEgressProfile !== null
        && hostEgressProfileAt > 0
        && (Date.now() - hostEgressProfileAt) < EGRESS_PREWARM_TTL_MS;
}

function isHostEgressRegionsFresh(): boolean {
    return hostEgressRegions !== null
        && hostEgressRegionsAt > 0
        && (Date.now() - hostEgressRegionsAt) < EGRESS_PREWARM_TTL_MS;
}

function isHostEgressProxyFresh(): boolean {
    if (hostEgressProxyAt <= 0) return false;
    if (!isLocalHost()) return true;
    return !hostEgressProxyStatus?.starting
        && (Date.now() - hostEgressProxyAt) < EGRESS_PREWARM_TTL_MS;
}

function isHostEgressPrewarmFresh(): boolean {
    if (!isHostCatRelayOnline() || !hostCatRelayLoaded || !hostCatRelayState) return false;
    if (hostEgressPrewarmTargetKey !== hostCatRelayTargetKey()) return false;
    if (!isHostEgressProfileFresh() || !isHostEgressProxyFresh()) return false;
    if (hostCatRelayState.ready && !isHostEgressRegionsFresh()) return false;
    return true;
}

function isHostEgressCheckFresh(): boolean {
    return Boolean(hostEgressLastCheckText)
        && hostEgressLastCheckTone === 'ok'
        && hostEgressLastCheckAt > 0
        && (Date.now() - hostEgressLastCheckAt) < EGRESS_AUTO_CHECK_TTL_MS
        && resolveHostEgressRegionKey() === hostEgressLastCheckRegion
        && hostEgressCheckFingerprint() === hostEgressLastCheckFingerprint;
}

function renderEgressMetaItems(el: HTMLElement | null, items: readonly string[]): void {
    if (!el) return;
    el.replaceChildren();
    for (const item of items) {
        const clean = String(item || '').trim();
        if (!clean) continue;
        const span = document.createElement('span');
        span.className = 'egress-meta-item';
        span.textContent = clean;
        el.append(span);
    }
}

function setHostProxyCopyButtonAvailable(copyBtn: HTMLButtonElement | null, available: boolean): void {
    if (!copyBtn) return;
    copyBtn.hidden = false;
    copyBtn.disabled = !available;
    if (available) {
        copyBtn.removeAttribute('data-unavailable');
        copyBtn.removeAttribute('aria-hidden');
        copyBtn.tabIndex = 0;
    } else {
        copyBtn.dataset.unavailable = 'true';
        copyBtn.setAttribute('aria-hidden', 'true');
        copyBtn.tabIndex = -1;
    }
}

function disarmHostCatClearKey(): void {
    clearTimeout(hostCatClearKeyTimer);
    hostCatClearKeyTimer = 0;
    hostCatClearKeyArmed = false;
    const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
    if (clearBtn) {
        clearBtn.dataset.confirming = 'false';
        clearBtn.classList.remove('danger');
        clearBtn.textContent = '清除 CAT API Key';
        clearBtn.title = '清除已保存的全局 CAT API Key';
    }
}

function hostCatRelayTargetKey(): string {
    if (activeSshHost) {
        return 'ssh_host|' + activeSshHost.host_id + '|' + activeSshHost.origin;
    }
    return String(targetMode || '') + '|' + String(targetInfo?.active_url || '');
}

function hostEgressCheckFingerprint(cfg: HostCatRelayConfig | null = hostCatRelayState): string {
    return [
        hostCatRelayTargetKey(),
        String(cfg?.effective_gateway_url || cfg?.gateway_url || '').trim(),
        String(cfg?.token_source || '').trim(),
        String(cfg?.api_key_masked || '').trim(),
        String(cfg?.bound_node_id || '').trim(),
        cfg?.ready ? '1' : '0',
    ].join('|');
}

function clearHostEgressCheckState(): void {
    hostCatRelayCheckSeq++;
    hostCatRelayChecking = false;
    hostEgressLastCheckAt = 0;
    hostEgressLastCheckRegion = '';
    hostEgressLastCheckFingerprint = '';
    setHostEgressCheckButtonState('idle');
    setHostEgressCheckLine('');
    updateHostEgressCheckButton();
}

function hasHostCatBuyerKey(cfg: HostCatRelayConfig | null = hostCatRelayState): boolean {
    return Boolean(cfg?.has_api_key || cfg?.token_source === 'global_key');
}

function resolveEffectiveCatBalance(summary: HostCatAccountSummary | null | undefined): number | null {
    const balanceUsd = typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
        ? summary.balance_usd
        : null;
    const remainingUsd = typeof summary?.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
        ? summary.remaining_usd
        : null;
    if (balanceUsd !== null && remainingUsd !== null) {
        return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
}

function isHostCatRelayOnline(): boolean {
    if (activeSshHost) return !activeSshHost.disconnected;
    if (!running || stopping || bootFailed) return false;
    if (targetMode === 'remote_vps' && targetInfo?.healthy === false) return false;
    return true;
}

function setHostCatRelaySaveStatus(text: string, tone = '', actions: HostCatSaveAction[] | null = null): void {
    const statusEl = byId('host-cat-relay-save-status');
    if (!statusEl) return;
    statusEl.replaceChildren();
    const clean = String(text || '');
    if (clean) {
        statusEl.append(document.createTextNode(clean));
    }
    if (Array.isArray(actions) && actions.length) {
        for (const action of actions) {
            if (!action || !action.label) continue;
            if (action.href) {
                const a = document.createElement('a');
                a.className = action.className || 'cat-portal-link host-cat-save-action';
                a.href = action.href;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = action.label;
                statusEl.append(' ', a);
            } else if (typeof action.onClick === 'function') {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = action.className || 'egress-inline-link host-cat-save-action';
                btn.textContent = action.label;
                btn.addEventListener('click', action.onClick);
                statusEl.append(' ', btn);
            }
        }
    }
    if (tone) statusEl.dataset.tone = tone;
    else statusEl.removeAttribute('data-tone');
}

function syncHostCatRelayKeyToggle(): void {
    const input = byId<HTMLInputElement>('host-cat-relay-key-input');
    const toggleBtn = byId<HTMLButtonElement>('host-cat-relay-key-toggle');
    if (!input || !toggleBtn) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== 'password') {
        setHostCatRelayKeyVisible(false);
    }
    toggleBtn.hidden = !hasValue;
    toggleBtn.disabled = input.disabled || !hasValue;
}

function setHostCatRelayKeyVisible(visible: boolean): void {
    const input = byId<HTMLInputElement>('host-cat-relay-key-input');
    const toggleBtn = byId<HTMLButtonElement>('host-cat-relay-key-toggle');
    if (!input || !toggleBtn) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏 CAT API Key' : '显示 CAT API Key';
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggleBtn, effective ? 'eyeOff' : 'eye');
}

byId('host-cat-relay-key-toggle')?.addEventListener('click', () => {
    const input = byId<HTMLInputElement>('host-cat-relay-key-input');
    if (input && !input.disabled && input.value.length > 0) setHostCatRelayKeyVisible(input.type === 'password');
});
syncHostCatRelayKeyToggle();

function isHostCatRelayDirty(): boolean {
    if (!hostCatRelayState) return false;
    const gwVal = (byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value || '').trim();
    const savedGw = (hostCatRelayState.gateway_url || '').trim();
    const keyVal = (byId<HTMLInputElement>('host-cat-relay-key-input')?.value || '').trim();
    return gwVal !== savedGw || Boolean(keyVal);
}

function updateHostCatRelaySaveButton(): void {
    const saveBtn = byId<HTMLButtonElement>('host-cat-relay-save-btn');
    if (!saveBtn) return;
    const dirty = isHostCatRelayDirty();
    hostCatRelayDirty = dirty;
    saveBtn.disabled = hostCatRelayBusy || !isHostCatRelayOnline() || !dirty;
}

function setHostCatRelayControlsDisabled(disabled: boolean): void {
    for (const id of [
        'host-cat-relay-gateway-input',
        'host-cat-relay-key-input',
        'host-cat-relay-key-toggle',
        'host-cat-relay-clear-key',
        'host-cat-relay-edit-btn',
        'host-cat-relay-cancel-btn',
    ]) {
        const el = byId<HTMLInputElement | HTMLButtonElement>(id);
        if (el) el.disabled = Boolean(disabled);
    }
    const saveBtn = byId<HTMLButtonElement>('host-cat-relay-save-btn');
    if (saveBtn) saveBtn.disabled = Boolean(disabled) || !isHostCatRelayDirty();
    syncHostCatRelayKeyToggle();
    updateHostEgressCheckButton();
}

const EGRESS_REGION_LABELS: Readonly<Record<string, string>> = {
    kr: '韩国 (KR)',
    jp: '日本 (JP)',
    us: '美国 (US)',
    sg: '新加坡 (SG)',
    my: '马来西亚 (MY)',
    hk: '香港 (HK)',
    tw: '台湾 (TW)',
    de: '德国 (DE)',
    eu: '欧洲 (EU)',
    uk: '英国 (UK)',
    gb: '英国 (GB)',
    nl: '荷兰 (NL)',
    fr: '法国 (FR)',
    ca: '加拿大 (CA)',
    au: '澳大利亚 (AU)',
};

function formatEgressRegionLabel(code: unknown): string {
    const raw = String(code || '').trim();
    if (!raw) return '';
    const lower = raw.toLowerCase();
    return EGRESS_REGION_LABELS[lower] || raw.toUpperCase();
}

function formatRegionPillLabel(region: HostEgressRegion | null | undefined): string {
    const id = String(region?.id || '').trim();
    if (id && EGRESS_REGION_LABELS[id.toLowerCase()]) {
        return EGRESS_REGION_LABELS[id.toLowerCase()];
    }
    const label = String(region?.label || '').trim();
    if (label) {
        return label.replace(/\(([a-z]{2,4})\)/g, (_, code: string) => '(' + code.toUpperCase() + ')');
    }
    return id ? id.toUpperCase() : '';
}

function resolveEgressTierBadgeBase(tier: unknown): string {
    const lower = String(tier || '').trim().toLowerCase();
    if (lower === 'shared' || lower === 'pool' || lower === 'carpool' || lower === 'group') {
        return '共享出口';
    }
    return '独享出口';
}

function classifySuspendedEgress(code: unknown): SuspendedEgressClassification {
    const c = String(code || '').trim().toLowerCase();
    if (c === 'no_seat' || c === 'seat_required' || c.includes('no_seat') || c.includes('seat_required')) {
        return {
            kind: 'no_seat',
            badge: '未开通',
            badgeTone: 'idle',
            dotTone: 'idle',
            alertTone: 'muted',
            defaultMessage: '多台设备共用同一 IP，减少因地址变化触发的验证。',
            actionLabel: '开通固定出口 ↗',
        };
    }
    if (c === 'suspended_quota' || c === 'quota_exhausted' || c.includes('quota')) {
        return {
            kind: 'quota',
            badge: '流量已用尽',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '固定出口流量已用尽，购买加油包后立即恢复',
            actionLabel: '购买加油包 ↗',
        };
    }
    if (c === 'expired' || c === 'grace' || c.includes('expir') || c.includes('grace')) {
        return {
            kind: 'expired',
            badge: '已到期',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '固定出口已到期，续费后自动恢复',
            actionLabel: '立即续费 ↗',
        };
    }
    if (c.includes('unprovision') || c.includes('provision') || c.includes('unavail') || c.includes('offline')) {
        return {
            kind: 'offline',
            badge: '节点不可用',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '专属出口节点暂不可用，请前往 CAT 控制台查看',
            actionLabel: '前往管理 ↗',
        };
    }
    return {
        kind: 'suspended',
        badge: '出口已暂停',
        badgeTone: 'warn',
        dotTone: 'warn',
        alertTone: 'warn',
        defaultMessage: '固定出口当前已暂停，请前往 CAT 控制台查看或续费',
        actionLabel: '前往管理 ↗',
    };
}

function computeEgressExpiryState(expiresAt: unknown): EgressExpiryState {
    const raw = String(expiresAt || '').trim();
    if (!raw) return { expiringSoon: false, expired: false, diffMs: NaN };
    const expDate = new Date(raw);
    if (Number.isNaN(expDate.getTime())) return { expiringSoon: false, expired: false, diffMs: NaN };
    const diffMs = expDate.getTime() - Date.now();
    return {
        expiringSoon: diffMs > 0 && diffMs <= 72 * 3600 * 1000,
        expired: diffMs <= 0,
        diffMs,
    };
}

function formatEgressGiB(bytes: number): string {
    const gib = bytes / (1024 * 1024 * 1024);
    if (gib === 0) return '0';
    if (gib < 0.1) return gib.toFixed(2);
    const rounded = Math.round(gib * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function formatEgressExpiryDate(raw: unknown): string {
    const s = String(raw || '').trim();
    if (!s) return '';
    const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoMatch) return isoMatch[1];
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function formatEgressExpirySlashDate(raw: unknown): string {
    const dashed = formatEgressExpiryDate(raw);
    return dashed ? dashed.replace(/-/g, '/') : '';
}

function formatEgressTrafficGiB(bytes: number, { isTotal = false }: { isTotal?: boolean } = {}): string {
    const gib = Math.max(0, Number(bytes) || 0) / (1024 * 1024 * 1024);
    if (gib >= 1000) return String(Math.round(gib));
    if (isTotal) return gib < 1 ? gib.toFixed(2) : gib.toFixed(1);
    if (gib === 0) return '0.00';
    if (gib < 1) return gib.toFixed(2);
    return gib.toFixed(1);
}

function formatEgressTrafficPercent(rawPct: number): string {
    if (!Number.isFinite(rawPct) || rawPct <= 0) return '0%';
    if (rawPct < 0.1) return '<0.1%';
    if (rawPct >= 100) return '100%';
    if (rawPct < 10) return rawPct.toFixed(1) + '%';
    const rounded1 = Math.round(rawPct * 10) / 10;
    return (Number.isInteger(rounded1) ? String(rounded1) : rounded1.toFixed(1)) + '%';
}

function formatEgressTrafficMeta(profile: HostEgressProfile | null | undefined): string[] {
    const parts: string[] = [];
    const bw = Number(profile?.bandwidth_mbps);
    if (Number.isFinite(bw) && bw > 0) {
        parts.push(`${Math.round(bw)} Mbps`);
    }
    const expiryRaw = String(profile?.expires_at || '').trim();
    if (expiryRaw) {
        const expDate = new Date(expiryRaw);
        if (!Number.isNaN(expDate.getTime())) {
            const diffMs = expDate.getTime() - Date.now();
            if (diffMs <= 0) {
                parts.push('已到期');
            } else {
                const diffDays = Math.ceil(diffMs / 86_400_000);
                if (diffDays <= 180) {
                    parts.push(`剩 ${diffDays} 天`);
                } else {
                    const slash = formatEgressExpirySlashDate(expiryRaw);
                    if (slash) parts.push(`到期 ${slash}`);
                }
            }
        } else {
            const slash = formatEgressExpirySlashDate(expiryRaw);
            if (slash) parts.push(`到期 ${slash}`);
        }
    }
    return parts;
}

function buildEgressTrafficModel(profile: HostEgressProfile | null | undefined): EgressTrafficModel | null {
    if (!profile) return null;
    const mode = String(profile.mode || '');
    if (mode !== 'anytls' && mode !== 'suspended') return null;
    const baseQuota = Number(profile.quota_bytes);
    if (!Number.isFinite(baseQuota) || baseQuota <= 0) return null;
    const bonusQuota = Number(profile.bonus_quota_bytes);
    const validBonus = Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0;
    const totalQuota = baseQuota + validBonus;
    const hasUsed = profile.used_bytes !== null && profile.used_bytes !== undefined && profile.used_bytes !== '';
    if (!hasUsed) return null;
    const usedRaw = Number(profile.used_bytes);
    if (!Number.isFinite(usedRaw) || usedRaw < 0) return null;
    const usedBytes = usedRaw;
    const rawPct = totalQuota > 0 ? (usedBytes / totalQuota) * 100 : 0;
    const clampedPct = Math.max(0, Math.min(100, rawPct));
    const visualPct = clampedPct > 0 ? Math.max(clampedPct, 1.2) : 0;
    const tone: 'ok' | 'warn' | 'danger' = rawPct >= 95 ? 'danger' : (rawPct >= 80 ? 'warn' : 'ok');
    const expiryState = computeEgressExpiryState(profile.expires_at);
    const needsRenewal = mode === 'anytls' && (rawPct >= 80 || expiryState.expiringSoon);
    const usageText = `${formatEgressTrafficGiB(usedBytes)} / ${formatEgressTrafficGiB(totalQuota, { isTotal: true })} GiB`;
    const pctText = formatEgressTrafficPercent(rawPct);
    const metaParts = formatEgressTrafficMeta(profile);
    const breakdownTitle = validBonus > 0
        ? `基础 ${formatEgressTrafficGiB(baseQuota, { isTotal: true })} GiB + 加油包 ${formatEgressTrafficGiB(validBonus, { isTotal: true })} GiB`
        : '';
    return {
        usageText,
        pctText,
        metaParts,
        tone,
        clampedPct,
        visualPct,
        breakdownTitle,
        expiringSoon: expiryState.expiringSoon,
        needsRenewal,
    };
}

function renderHostEgressTraffic(
    profile: HostEgressProfile | null | undefined,
    { pending = false }: { pending?: boolean } = {}
): boolean {
    const row = byId('host-egress-traffic-row');
    const usageEl = byId('host-egress-traffic-usage');
    const pctEl = byId('host-egress-traffic-pct');
    const metaEl = byId('host-egress-traffic-meta');
    const actionEl = byId<HTMLAnchorElement>('host-egress-traffic-action');
    const barEl = byId('host-egress-traffic-bar');
    const fillEl = byId('host-egress-traffic-fill');
    if (!row) return false;

    const model = buildEgressTrafficModel(profile);
    if (!model) {
        if (pending) {
            row.hidden = false;
            row.dataset.state = 'loading';
            if (usageEl) {
                usageEl.textContent = '—';
                usageEl.dataset.tone = 'muted';
                usageEl.removeAttribute('title');
            }
            if (pctEl) {
                pctEl.textContent = '';
                pctEl.removeAttribute('data-tone');
            }
            if (metaEl) {
                metaEl.replaceChildren();
                metaEl.removeAttribute('data-tone');
                metaEl.hidden = true;
            }
            if (actionEl) actionEl.hidden = true;
            if (barEl) {
                barEl.setAttribute('aria-valuenow', '0');
                barEl.removeAttribute('aria-valuetext');
            }
            if (fillEl) {
                fillEl.style.width = '0%';
                fillEl.dataset.tone = 'ok';
            }
            return false;
        }
        row.hidden = true;
        delete row.dataset.state;
        if (usageEl) {
            usageEl.textContent = '';
            usageEl.removeAttribute('data-tone');
            usageEl.removeAttribute('title');
        }
        if (pctEl) {
            pctEl.textContent = '';
            pctEl.removeAttribute('data-tone');
        }
        if (metaEl) {
            metaEl.replaceChildren();
            metaEl.removeAttribute('data-tone');
            metaEl.hidden = true;
        }
        if (actionEl) {
            actionEl.hidden = true;
        }
        if (barEl) {
            barEl.setAttribute('aria-valuenow', '0');
            barEl.removeAttribute('aria-valuetext');
        }
        if (fillEl) {
            fillEl.style.width = '0%';
            fillEl.dataset.tone = 'ok';
        }
        return false;
    }

    row.hidden = false;
    delete row.dataset.state;
    if (usageEl) {
        usageEl.textContent = model.usageText;
        usageEl.removeAttribute('data-tone');
        if (model.breakdownTitle) usageEl.title = model.breakdownTitle;
        else usageEl.removeAttribute('title');
    }
    if (pctEl) {
        pctEl.textContent = model.pctText;
        if (model.tone === 'ok') pctEl.removeAttribute('data-tone');
        else pctEl.dataset.tone = model.tone;
    }
    if (metaEl) {
        renderEgressMetaItems(metaEl, model.metaParts);
        metaEl.hidden = model.metaParts.length === 0;
        if (model.expiringSoon) metaEl.dataset.tone = 'warn';
        else metaEl.removeAttribute('data-tone');
    }
    if (actionEl) {
        actionEl.href = resolveHostCatEgressUrl();
        actionEl.hidden = !model.needsRenewal;
    }
    if (barEl) {
        barEl.setAttribute('aria-valuenow', String(Math.round(model.clampedPct)));
        barEl.setAttribute('aria-valuetext', `${model.usageText} (${model.pctText})`);
    }
    if (fillEl) {
        fillEl.dataset.tone = model.tone;
        fillEl.style.width = `${model.visualPct.toFixed(2)}%`;
    }
    return true;
}

function stopHostEgressPoll(): void {
    if (hostEgressPollTimer) {
        clearInterval(hostEgressPollTimer);
        hostEgressPollTimer = 0;
    }
}

function shouldPollHostEgress(): boolean {
    return page === 'egress'
        && isHostVisible()
        && isHostCatRelayOnline()
        && Boolean(hostCatRelayState?.ready)
        && !hostCatRelayBusy;
}

async function pollHostEgressProfileOnce(): Promise<void> {
    if (hostEgressPollInFlight || !shouldPollHostEgress() || hostCatRelayLoading) return;
    const gw = (hostCatRelayState?.gateway_url || '').trim();
    hostEgressPollInFlight = true;
    try {
        await probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: true });
    } finally {
        hostEgressPollInFlight = false;
    }
}

function syncHostEgressPoll(): void {
    if (!shouldPollHostEgress()) {
        stopHostEgressPoll();
        return;
    }
    if (!hostEgressPollTimer) {
        hostEgressPollTimer = setInterval(() => {
            if (!shouldPollHostEgress()) {
                stopHostEgressPoll();
                return;
            }
            void pollHostEgressProfileOnce();
        }, HOST_EGRESS_POLL_INTERVAL_MS);
    }
}

function formatEgressTelemetrySummary(profile: HostEgressProfile | null | undefined): string[] {
    const items: string[] = [];
    const baseQuota = Number(profile?.quota_bytes);
    if (Number.isFinite(baseQuota) && baseQuota > 0) {
        const bonusQuota = Number(profile?.bonus_quota_bytes);
        const totalQuota = baseQuota + (Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0);
        const hasUsed = profile?.used_bytes !== null && profile?.used_bytes !== undefined && profile?.used_bytes !== '';
        const usedRaw = hasUsed ? Number(profile.used_bytes) : NaN;
        if (Number.isFinite(usedRaw) && usedRaw >= 0) {
            const remaining = Math.max(0, totalQuota - usedRaw);
            items.push(`剩余 ${formatEgressGiB(remaining)} GiB`);
        } else {
            items.push(`额度 ${formatEgressGiB(totalQuota)} GiB`);
        }
    }
    const expiryRaw = String(profile?.expires_at || '').trim();
    if (expiryRaw) {
        const expDate = new Date(expiryRaw);
        if (!Number.isNaN(expDate.getTime())) {
            const diffDays = Math.ceil((expDate.getTime() - Date.now()) / 86_400_000);
            if (diffDays >= 0 && diffDays <= 3650) {
                items.push(`剩 ${diffDays} 天`);
            } else {
                const expiry = formatEgressExpiryDate(expiryRaw);
                if (expiry) items.push(`到期 ${expiry}`);
            }
        } else {
            const expiry = formatEgressExpiryDate(expiryRaw);
            if (expiry) items.push(`到期 ${expiry}`);
        }
    }
    return items;
}

function setHostEgressCheckButtonState(state: RefreshButtonState = 'idle'): void {
    clearTimeout(hostEgressCheckFeedbackTimer);
    hostEgressCheckFeedbackTimer = 0;
    const btn = byId<HTMLButtonElement>('host-egress-seat-check-btn');
    if (!btn) return;
    btn.classList.remove('is-spinning', 'is-done', 'is-error');
    let label = '重新检测出口';
    let iconName = 'refresh';
    if (state === 'spinning') {
        btn.classList.add('is-spinning');
        label = '正在检测出口…';
        iconName = 'refresh';
    } else if (state === 'done') {
        btn.classList.add('is-done');
        label = '出口检测完成，点击重新检测';
        iconName = 'check';
        hostEgressCheckFeedbackTimer = setTimeout(() => {
            setHostEgressCheckButtonState('idle');
        }, 1400);
    } else if (state === 'error') {
        btn.classList.add('is-error');
        label = '出口检测失败，点击重试';
        iconName = 'refresh';
        hostEgressCheckFeedbackTimer = setTimeout(() => {
            setHostEgressCheckButtonState('idle');
        }, 2000);
    }
    btn.title = label;
    btn.setAttribute('aria-label', label);
    window.modelcatVisuals?.setIcon(btn, iconName);
}

function resolveActiveStandardEgressRegionLabel(): string {
    const res = hostEgressRegions;
    if (!res?.ok || !res.enabled || !Array.isArray(res.regions) || res.regions.length === 0) {
        return '';
    }
    const defaultId = String(res.default_region || '').trim();
    const matched = defaultId ? res.regions.find(r => r && r.id === defaultId) : null;
    const chosen = matched || res.regions[0];
    return formatRegionPillLabel(chosen);
}

function updateHostEgressCheckButton(): void {
    const btn = byId<HTMLButtonElement>('host-egress-seat-check-btn');
    if (!btn) return;
    const online = isHostCatRelayOnline();
    const isReady = Boolean(hostCatRelayState?.ready);
    const mode = hostEgressProfile?.mode || '';
    const disabled = !online || hostCatRelayBusy || hostCatRelayChecking || !isReady || mode === 'unconfigured';
    btn.disabled = disabled;
}

function setHostEgressConflictNote(conflict: unknown): void {
    const el = byId('host-egress-seat-conflict');
    if (!el) return;
    const text = typeof conflict === 'string' ? conflict.trim() : '';
    if (!text) {
        el.textContent = '';
        el.hidden = true;
        return;
    }
    const ifaces = text.match(/utun\d+/g);
    if (ifaces && ifaces.length) {
        const unique = [...new Set(ifaces)].join(', ');
        el.textContent = `当前使用本地代理模式，不受本机其他 VPN/代理虚拟网卡 (${unique}) 影响；仅在未来开启系统级接管时需先关闭。`;
    } else {
        el.textContent = '当前使用本地代理模式，不受本机其他 VPN/代理虚拟网卡影响；仅在未来开启系统级接管时需先关闭。';
    }
    el.hidden = false;
}

function setHostEgressCheckLine(textOrParts: string | readonly string[], tone = ''): void {
    const parts = Array.isArray(textOrParts)
        ? textOrParts.map(item => String(item || '').trim()).filter(Boolean)
        : [];
    hostEgressLastCheckParts = parts;
    hostEgressLastCheckText = Array.isArray(textOrParts)
        ? parts.join(' ')
        : String(textOrParts || '').trim();
    hostEgressLastCheckTone = tone || '';
    const el = byId('host-egress-seat-check');
    if (!el) return;
    if (!hostEgressLastCheckText) {
        const mode = hostEgressProfile?.mode || 'idle';
        const canCheck = mode === 'anytls' || mode === 'wss_relay';
        el.textContent = canCheck ? (hostCatRelayChecking ? '正在检测出口…' : '待检测') : '—';
        el.dataset.tone = 'muted';
        return;
    }
    if (hostEgressLastCheckParts.length > 0) {
        renderEgressMetaItems(el, hostEgressLastCheckParts);
    } else {
        el.textContent = hostEgressLastCheckText;
    }
    if (hostEgressLastCheckTone) el.dataset.tone = hostEgressLastCheckTone;
    else el.removeAttribute('data-tone');
}

function setHostEgressAlert(
    text = '',
    showGotoCat = false,
    tone = 'muted',
    { actionLabel = '', actionHref = '' }: { actionLabel?: string; actionHref?: string } = {}
): void {
    const bar = byId('host-egress-alert-bar');
    const summary = byId('host-egress-seat-summary');
    const gotoCat = byId('host-egress-goto-cat');
    const actionLink = byId<HTMLAnchorElement>('host-egress-action-link');
    const clean = String(text || '').trim();
    const cleanAction = String(actionLabel || '').trim();
    if (summary) summary.textContent = clean;
    if (gotoCat) gotoCat.hidden = !showGotoCat;
    if (actionLink) {
        if (cleanAction && actionHref) {
            actionLink.textContent = cleanAction;
            actionLink.href = actionHref;
            actionLink.hidden = false;
        } else {
            actionLink.textContent = '';
            actionLink.hidden = true;
        }
    }
    if (bar) {
        bar.dataset.tone = tone;
        bar.hidden = !clean && !showGotoCat && !(cleanAction && actionHref);
    }
}

function syncHostAnyTlsReadinessBanner(profile: HostEgressProfile): void {
    const dotEl = byId('host-egress-status-dot');
    const badge = byId('host-egress-seat-badge');
    if (!badge) return;
    const isReady = profile.singbox_ready !== false;
    const fallbackActive = !isReady && Boolean(hostEgressProxyStatus?.proxy_url?.trim());
    const tierBase = resolveEgressTierBadgeBase(profile.tier);
    if (dotEl) dotEl.dataset.tone = isReady ? 'ok' : 'warn';
    badge.dataset.tone = isReady ? 'ok' : 'warn';
    badge.textContent = isReady
        ? tierBase
        : (fallbackActive ? (tierBase + '（备用通道）') : (tierBase + '（未就绪）'));
    setHostEgressAlert(
        isReady
            ? ''
            : (fallbackActive
                ? '当前已通过备用通道保持固定出口连接；如需启用内置加速引擎，请更新或重新安装客户端'
                : '未检测到内置出口引擎，请更新或重新安装客户端后再试'),
        false,
        'warn',
    );
}

function renderHostEgressProfile(profile: HostEgressProfile | null | undefined): void {
    const panel = byId('host-egress-panel');
    const card = byId('host-egress-seat-card');
    const titleEl = byId('host-egress-title');
    const dotEl = byId('host-egress-status-dot');
    const badge = byId('host-egress-seat-badge');
    const manageLink = byId<HTMLAnchorElement>('host-egress-manage-link');
    const telemetryWrap = byId('host-egress-telemetry-wrap');
    const telemetryEl = byId('host-egress-telemetry');
    const telemetryAction = byId<HTMLAnchorElement>('host-egress-telemetry-action');
    if (!card || !badge) return;

    hostEgressProfile = profile || null;
    const egressUrl = resolveHostCatEgressUrl();
    if (!profile) {
        if (panel) panel.dataset.mode = 'idle';
        card.dataset.mode = 'idle';
        if (titleEl) titleEl.textContent = '固定出口';
        if (dotEl) dotEl.dataset.tone = 'idle';
        badge.dataset.tone = 'idle';
        badge.textContent = '未连接';
        if (manageLink) manageLink.textContent = '管理 ↗';
        if (telemetryWrap) telemetryWrap.hidden = true;
        if (telemetryEl) {
            telemetryEl.textContent = '';
            telemetryEl.removeAttribute('data-tone');
            telemetryEl.hidden = true;
        }
        if (telemetryAction) telemetryAction.hidden = true;
        renderHostEgressTraffic(null);
        setHostEgressAlert('配置 CAT API Key 后自动启用固定出口', true, 'muted');
        clearHostEgressCheckState();
        setHostEgressConflictNote('');
        updateHostEgressCheckButton();
        sendEgressProfileToGuest();
        return;
    }

    const mode = String(profile.mode || (profile.ok ? 'wss_relay' : 'error'));
    if (panel) panel.dataset.mode = mode;
    card.dataset.mode = mode;
    if (manageLink) {
        manageLink.href = egressUrl;
        manageLink.textContent = mode === 'wss_relay' ? '查看出口方案 ↗' : '管理 ↗';
    }

    let telemetryParts: string[] = [];
    if (mode === 'anytls') {
        const tierBase = resolveEgressTierBadgeBase(profile.tier);
        const regionLabel = formatEgressRegionLabel(profile.region) || tierBase;
        if (titleEl) titleEl.textContent = regionLabel;
        telemetryParts = formatEgressTelemetrySummary(profile);
        syncHostAnyTlsReadinessBanner(profile);
    } else if (mode === 'suspended') {
        const info = classifySuspendedEgress(profile.error_code);
        const regionLabel = formatEgressRegionLabel(profile.region) || '固定出口';
        if (titleEl) titleEl.textContent = info.kind === 'no_seat' ? '固定出口' : regionLabel;
        if (dotEl) dotEl.dataset.tone = info.dotTone;
        badge.dataset.tone = info.badgeTone;
        badge.textContent = info.badge;
        const alertMsg = info.kind === 'no_seat'
            ? info.defaultMessage
            : (profile.error || info.defaultMessage);
        setHostEgressAlert(alertMsg, false, info.alertTone, {
            actionLabel: info.actionLabel,
            actionHref: egressUrl,
        });
    } else if (mode === 'offline') {
        const regionLabel = formatEgressRegionLabel(profile.region) || '固定出口';
        if (titleEl) titleEl.textContent = regionLabel;
        if (dotEl) dotEl.dataset.tone = 'error';
        badge.dataset.tone = 'error';
        badge.textContent = '节点不可用';
        setHostEgressAlert(profile.error || '专属出口节点当前不可达，已阻断直连以保持固定出口', false, 'error');
    } else if (mode === 'wss_relay') {
        const activeRegion = resolveActiveStandardEgressRegionLabel();
        if (titleEl) titleEl.textContent = activeRegion || '标准出口';
        if (dotEl) dotEl.dataset.tone = 'ok';
        badge.dataset.tone = 'info';
        badge.textContent = '标准出口';
        setHostEgressAlert('', false);
    } else if (mode === 'unconfigured') {
        if (titleEl) titleEl.textContent = '固定出口';
        if (dotEl) dotEl.dataset.tone = 'idle';
        badge.dataset.tone = 'idle';
        badge.textContent = '未连接';
        setHostEgressAlert('配置 CAT API Key 后自动启用固定出口', true, 'muted');
    } else {
        if (titleEl) titleEl.textContent = '连接异常';
        if (dotEl) dotEl.dataset.tone = 'error';
        badge.dataset.tone = 'error';
        badge.textContent = '连接异常';
        setHostEgressAlert(profile.error || '暂时无法读取固定出口状态', false, 'error');
    }

    const trafficVisible = renderHostEgressTraffic(profile);
    const expiryState = computeEgressExpiryState(profile.expires_at);
    const showLegacyTelemetry = !trafficVisible && telemetryParts.length > 0;
    const showLegacyRenewal = showLegacyTelemetry && mode === 'anytls' && expiryState.expiringSoon;
    if (telemetryWrap) telemetryWrap.hidden = !showLegacyTelemetry;
    if (telemetryEl) {
        if (showLegacyTelemetry) {
            renderEgressMetaItems(telemetryEl, telemetryParts);
        } else {
            telemetryEl.replaceChildren();
        }
        telemetryEl.hidden = !showLegacyTelemetry;
        if (showLegacyRenewal) telemetryEl.dataset.tone = 'warn';
        else telemetryEl.removeAttribute('data-tone');
    }
    if (telemetryAction) {
        telemetryAction.href = egressUrl;
        telemetryAction.hidden = !showLegacyRenewal;
    }
    if (mode !== 'anytls' && mode !== 'wss_relay') {
        clearHostEgressCheckState();
    } else if (!hostEgressLastCheckText) {
        setHostEgressCheckLine('');
    }
    setHostEgressConflictNote(profile.tun_conflict || '');
    updateHostEgressCheckButton();
    sendEgressProfileToGuest();
}

async function probeHostCatRelayProfile(
    explicitGateway = '',
    { silent = false, fresh = false, preserveOnError = false }: { silent?: boolean; fresh?: boolean; preserveOnError?: boolean } = {}
): Promise<HostEgressProfile | null> {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = hostCatRelayLoadSeq;
    const profileSeq = ++hostCatRelayProfileSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = (): boolean =>
        loadSeq === hostCatRelayLoadSeq &&
        profileSeq === hostCatRelayProfileSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey;

    if (!silent && !hostEgressProfile) {
        const badge = byId('host-egress-seat-badge');
        if (badge) {
            badge.dataset.tone = 'idle';
            badge.textContent = '读取中…';
        }
        if (!hostEgressLastCheckText) {
            setHostEgressCheckLine('');
        }
    }
    try {
        const gw = explicitGateway.trim();
        const args: Record<string, unknown> = {};
        if (gw) args.gatewayUrl = gw;
        if (fresh) args.fresh = true;
        const res = await invoke<HostEgressProfile>('host_cat_relay_profile', args);
        if (!isCurrent()) return null;
        if (preserveOnError && !res?.ok && res?.mode === 'error' && hostEgressProfile?.ok) {
            return hostEgressProfile;
        }
        if (res && (res.ok || res.mode === 'suspended' || res.mode === 'offline' || res.mode === 'unconfigured')) {
            hostEgressProfileAt = Date.now();
        }
        renderHostEgressProfile(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && hostEgressProfile?.ok) {
            return hostEgressProfile;
        }
        const errProfile: HostEgressProfile = { ok: false, mode: 'error', error: String(error) };
        renderHostEgressProfile(errProfile);
        return errProfile;
    }
}

function resolveHostEgressRegionKey(): string {
    return String(hostEgressProfile?.region || hostEgressRegions?.default_region || '').trim().toLowerCase();
}

function maybeAutoProbeHostEgress({ force = false, allowBackground = false }: { force?: boolean; allowBackground?: boolean } = {}): void {
    if (!allowBackground && page !== 'egress') return;
    if (!isHostCatRelayOnline() || hostCatRelayBusy || hostCatRelayChecking) return;
    if (!hostCatRelayState?.ready) return;
    const mode = hostEgressProfile?.mode || '';
    if (mode !== 'anytls' && mode !== 'wss_relay') return;
    const pendingKey = byId<HTMLInputElement>('host-cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) return;
    const activeRegion = resolveHostEgressRegionKey();
    const activeFingerprint = hostEgressCheckFingerprint();
    const fresh = isHostEgressCheckFresh();
    if (!force && fresh) return;
    if (!fresh && (
        (hostEgressLastCheckRegion && activeRegion !== hostEgressLastCheckRegion)
        || (hostEgressLastCheckFingerprint && activeFingerprint !== hostEgressLastCheckFingerprint)
    )) {
        clearHostEgressCheckState();
    }
    void runHostCatRelayCheck({ silent: true, skipPrefetch: true });
}

async function runHostCatRelayCheck(
    { silent = false, skipPrefetch = false }: { silent?: boolean; skipPrefetch?: boolean } = {}
): Promise<void> {
    if (!isHostCatRelayOnline() || hostCatRelayBusy || hostCatRelayChecking) return;
    const pendingKey = byId<HTMLInputElement>('host-cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) {
        if (silent) return;
        if (page !== 'settings') {
            void openPage('settings', true, undefined, { section: 'cat-relay' });
        } else {
            openSettingsTab('cat');
        }
        setHostCatRelaySaveStatus('请先点击「保存配置」保存新 CAT API Key 后再检测出口', 'warn');
        byId('host-cat-relay-save-btn')?.focus();
        return;
    }
    const loadSeq = hostCatRelayLoadSeq;
    const checkSeq = ++hostCatRelayCheckSeq;
    const targetKey = hostCatRelayTargetKey();
    let startFingerprint = hostEgressCheckFingerprint();
    const isCurrent = (): boolean =>
        loadSeq === hostCatRelayLoadSeq &&
        checkSeq === hostCatRelayCheckSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey &&
        hostEgressCheckFingerprint() === startFingerprint;

    hostCatRelayChecking = true;
    setHostEgressCheckButtonState('spinning');
    updateHostEgressCheckButton();
    if (!hostEgressLastCheckText) {
        setHostEgressCheckLine('正在检测出口…', 'muted');
    }
    let outcome: RefreshButtonState = 'idle';
    let completedCurrent = false;
    try {
        const gw = (hostCatRelayState?.gateway_url || '').trim();
        if (!skipPrefetch) {
            await Promise.all([
                probeHostCatRelayRegions(gw, { preservePillsWhileLoading: true }),
                probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: Boolean(hostEgressProfile?.ok) }),
            ]);
            if (loadSeq !== hostCatRelayLoadSeq || checkSeq !== hostCatRelayCheckSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
                return;
            }
            startFingerprint = hostEgressCheckFingerprint();
        }
        const args: Record<string, unknown> = {};
        const region = String(hostEgressProfile?.region || '').trim();
        if (region) args.region = region;
        if (gw) args.gatewayUrl = gw;
        const res = await invoke<HostCatRelayCheckResult>('host_cat_relay_check', args);
        if (!isCurrent()) return;
        completedCurrent = true;
        if (res?.tun_conflict) setHostEgressConflictNote(res.tun_conflict);
        if (res?.ok) {
            const loc = formatEgressRegionLabel(res.egress_loc) || String(res.egress_loc || '');
            const latency = Number.isFinite(Number(res.latency_ms)) ? (Math.round(Number(res.latency_ms)) + ' ms') : '';
            const parts = [res.egress_ip || '', loc, latency].filter(Boolean);
            hostEgressLastCheckAt = Date.now();
            hostEgressLastCheckRegion = resolveHostEgressRegionKey();
            hostEgressLastCheckFingerprint = startFingerprint;
            setHostEgressCheckLine(parts.length ? parts : '固定出口连通正常', 'ok');
            outcome = silent ? 'idle' : 'done';
        } else {
            if (res?.mode === 'suspended' || res?.mode === 'offline') {
                renderHostEgressProfile({ ...(hostEgressProfile || {}), ...res });
            }
            hostEgressLastCheckAt = 0;
            hostEgressLastCheckFingerprint = '';
            setHostEgressCheckLine('检测未通过：' + (res?.error || '无法连通固定出口节点'), 'error');
            outcome = 'error';
        }
    } catch (error) {
        if (!isCurrent()) return;
        completedCurrent = true;
        hostEgressLastCheckAt = 0;
        hostEgressLastCheckFingerprint = '';
        setHostEgressCheckLine('检测失败：' + String(error), 'error');
        outcome = 'error';
    } finally {
        if (checkSeq === hostCatRelayCheckSeq) {
            hostCatRelayChecking = false;
            if (!completedCurrent && hostEgressLastCheckText === '正在检测出口…') {
                setHostEgressCheckLine('');
            }
            updateHostEgressCheckButton();
            setHostEgressCheckButtonState(outcome);
            if (!completedCurrent && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey && hostCatRelayLoaded && !hostCatRelayLoading && page === 'egress') {
                maybeAutoProbeHostEgress();
            } else if (completedCurrent && isHostCatRelayOnline() && (!isHostEgressProxyFresh() || !silent) && !hostEgressProxyInFlight) {
                void probeHostTerminalProxyStatus();
            }
        }
    }
}

function setHostProxyStateBadge(tone: string, text: string): void {
    const badge = byId('host-egress-proxy-badge');
    if (!badge) return;
    badge.dataset.tone = tone;
    const textEl = badge.querySelector('.egress-proxy-state-text');
    if (textEl) textEl.textContent = text;
    else badge.textContent = text;
}

function clearHostEgressProxyWarmupTimer(): void {
    clearTimeout(hostEgressProxyWarmupTimer);
    hostEgressProxyWarmupTimer = 0;
}

function resetHostEgressProxyOffline(): void {
    clearTimeout(hostEgressProxyCopyTimer);
    hostEgressProxyCopyTimer = 0;
    clearHostEgressProxyWarmupTimer();
    hostEgressProxyWarmupAttempts = 0;
    const panel = byId('host-egress-panel');
    const urlEl = byId('host-egress-proxy-url');
    const copyBtn = byId<HTMLButtonElement>('host-egress-proxy-copy');
    if (panel) panel.dataset.offline = 'true';
    setHostProxyStateBadge('idle', '未启动');
    if (urlEl) {
        urlEl.textContent = '';
        urlEl.hidden = true;
    }
    if (copyBtn) {
        setHostProxyCopyButtonAvailable(copyBtn, false);
        window.modelcatVisuals?.setIcon(copyBtn, 'copy');
    }
}

function renderHostEgressProxyStatus(proxyStatus: HostTerminalProxyStatus | null | undefined): void {
    hostEgressProxyStatus = proxyStatus || null;
    const panel = byId('host-egress-panel');
    const urlEl = byId('host-egress-proxy-url');
    const copyBtn = byId<HTMLButtonElement>('host-egress-proxy-copy');
    if (!panel) return;

    const online = isHostCatRelayOnline();
    panel.dataset.offline = String(!online);
    if (!online) {
        resetHostEgressProxyOffline();
        return;
    }

    if (!isLocalHost()) {
        clearHostEgressProxyWarmupTimer();
        setHostProxyStateBadge('muted', targetMode === 'remote_vps' ? '远程节点' : '工作区模式');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setHostProxyCopyButtonAvailable(copyBtn, false);
        return;
    }

    if (proxyStatus?._error) {
        clearHostEgressProxyWarmupTimer();
        setHostProxyStateBadge('warn', '暂不可用');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setHostProxyCopyButtonAvailable(copyBtn, false);
        return;
    }

    const proxyUrl = typeof proxyStatus?.proxy_url === 'string' ? proxyStatus.proxy_url.trim() : '';
    const isStarting = Boolean(proxyStatus?.starting);
    if (proxyUrl) {
        clearHostEgressProxyWarmupTimer();
        hostEgressProxyWarmupAttempts = 0;
        setHostProxyStateBadge('ok', '运行中');
        if (urlEl) {
            urlEl.textContent = proxyUrl;
            urlEl.hidden = false;
        }
        setHostProxyCopyButtonAvailable(copyBtn, true);
    } else if (isStarting) {
        setHostProxyStateBadge('info', '启动中');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setHostProxyCopyButtonAvailable(copyBtn, false);
        const maxAttempts = page === 'egress' ? 10 : 6;
        if (isHostVisible() && hostEgressProxyWarmupAttempts < maxAttempts && !hostEgressProxyWarmupTimer) {
            const delayMs = Math.min(2500, 1200 + hostEgressProxyWarmupAttempts * 300);
            hostEgressProxyWarmupAttempts += 1;
            hostEgressProxyWarmupTimer = setTimeout(() => {
                hostEgressProxyWarmupTimer = 0;
                if (isHostVisible() && isHostCatRelayOnline() && isLocalHost()) {
                    void probeHostTerminalProxyStatus();
                }
            }, delayMs);
        }
    } else {
        clearHostEgressProxyWarmupTimer();
        setHostProxyStateBadge('idle', '未启动');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setHostProxyCopyButtonAvailable(copyBtn, false);
    }
    if (hostEgressProfile?.mode === 'anytls' && hostEgressProfile.singbox_ready === false) {
        syncHostAnyTlsReadinessBanner(hostEgressProfile);
    }
}

async function probeHostTerminalProxyStatus(): Promise<HostTerminalProxyStatus | null> {
    if (!isHostCatRelayOnline()) {
        resetHostEgressProxyOffline();
        return null;
    }
    if (!isLocalHost()) {
        hostEgressProxyAt = Date.now();
        renderHostEgressProxyStatus(null);
        return null;
    }
    const loadSeq = hostCatRelayLoadSeq;
    const proxySeq = ++hostEgressProxySeq;
    const targetKey = hostCatRelayTargetKey();
    hostEgressProxyInFlight = true;
    try {
        const res = await invoke<HostTerminalProxyStatus>('host_terminal_proxy_status');
        if (loadSeq !== hostCatRelayLoadSeq || proxySeq !== hostEgressProxySeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
            return null;
        }
        const proxyUrl = typeof res?.proxy_url === 'string' ? res.proxy_url.trim() : '';
        hostEgressProxyAt = (!res?.starting || Boolean(proxyUrl)) ? Date.now() : 0;
        renderHostEgressProxyStatus(res);
        return res;
    } catch {
        if (loadSeq !== hostCatRelayLoadSeq || proxySeq !== hostEgressProxySeq) return null;
        hostEgressProxyAt = 0;
        renderHostEgressProxyStatus({ _error: true });
        return null;
    } finally {
        if (proxySeq === hostEgressProxySeq) {
            hostEgressProxyInFlight = false;
        }
    }
}

byId('host-egress-proxy-copy')?.addEventListener('click', async event => {
    const btn = event.currentTarget as HTMLButtonElement | null;
    const urlText = byId('host-egress-proxy-url')?.textContent?.trim() || '';
    if (!btn || !urlText || !navigator.clipboard?.writeText) return;
    try {
        await navigator.clipboard.writeText(urlText);
        clearTimeout(hostEgressProxyCopyTimer);
        window.modelcatVisuals?.setIcon(btn, 'check');
        btn.dataset.copied = 'true';
        btn.title = '已复制';
        hostEgressProxyCopyTimer = setTimeout(() => {
            window.modelcatVisuals?.setIcon(btn, 'copy');
            delete btn.dataset.copied;
            btn.title = '复制';
        }, 1500);
    } catch {
        // Ignore clipboard denial
    }
});

const DEFAULT_CAT_GATEWAY_URL = 'https://token.opendot.pro';
let hostCatGatewayExpanded = false;
let hostCatGatewayUserToggled = false;

function normalizeCatGatewayUrl(raw: unknown): string {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        return parsed.protocol.toLowerCase() + '//' + parsed.host.toLowerCase() + path;
    } catch {
        return trimmed.toLowerCase();
    }
}

function isCustomCatGatewayUrl(raw: unknown): boolean {
    const norm = normalizeCatGatewayUrl(raw);
    return Boolean(norm) && norm !== DEFAULT_CAT_GATEWAY_URL;
}

function formatCatGatewayHost(raw: unknown): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return 'token.opendot.pro';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        return path ? (parsed.host + path) : parsed.host;
    } catch {
        return trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || 'token.opendot.pro';
    }
}

function setHostCatGatewayExpanded(expanded: boolean, { focus = false }: { focus?: boolean } = {}): void {
    hostCatGatewayExpanded = Boolean(expanded);
    const adv = byId('host-cat-gateway-advanced');
    const toggleBtn = byId('host-cat-gateway-toggle');
    if (adv) adv.hidden = !hostCatGatewayExpanded;
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(hostCatGatewayExpanded));
        toggleBtn.textContent = hostCatGatewayExpanded ? '收起网关 ▴' : '自定义网关 ▾';
    }
    if (focus && hostCatGatewayExpanded) {
        const input = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        if (input && !input.disabled) input.focus();
    }
}

function renderHostCatGatewaySummary(cfg: HostCatRelayConfig | null = hostCatRelayState): void {
    const summaryEl = byId('host-cat-gateway-summary');
    const readySummaryEl = byId('host-cat-ready-gateway-summary');
    if (!summaryEl && !readySummaryEl) return;
    const draft = (byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value || '').trim();
    const saved = (cfg?.gateway_url || '').trim();
    const effective = (cfg?.effective_gateway_url || '').trim();
    const activeUrl = hostCatRelayDirty ? draft : saved;
    let text: string;
    if (isCustomCatGatewayUrl(activeUrl)) {
        text = '网关：' + formatCatGatewayHost(activeUrl) + '（自定义）';
    } else if (cfg?.bound_gateway && isCustomCatGatewayUrl(effective)) {
        text = '网关：' + formatCatGatewayHost(effective) + '（已绑定节点）';
    } else {
        text = '网关：token.opendot.pro（默认）';
    }
    if (summaryEl) summaryEl.textContent = text;
    if (readySummaryEl) readySummaryEl.textContent = text;
}

function syncHostCatRelayCollapse(): void {
    const panel = byId('host-cat-relay-panel');
    const readyBar = byId('host-cat-relay-ready-bar');
    const form = byId('host-cat-relay-form');
    const cancelBtn = byId('host-cat-relay-cancel-btn');
    const online = isHostCatRelayOnline();
    const hasBuyerKey = hasHostCatBuyerKey();
    const collapsed = online && hasBuyerKey && !hostCatRelayEditing;
    if (panel) panel.dataset.collapsed = String(collapsed);
    if (readyBar) readyBar.hidden = !collapsed;
    if (form) form.hidden = collapsed;
    if (cancelBtn) cancelBtn.hidden = !hasBuyerKey;
    if (!collapsed && hostCatClearKeyArmed) disarmHostCatClearKey();
}

byId('host-cat-gateway-toggle')?.addEventListener('click', () => {
    hostCatGatewayUserToggled = true;
    const next = !hostCatGatewayExpanded;
    setHostCatGatewayExpanded(next, { focus: next });
});
setHostCatGatewayExpanded(false);

byId('host-cat-relay-edit-btn')?.addEventListener('click', () => {
    if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
    disarmHostCatClearKey();
    hostCatRelayEditing = true;
    setHostCatRelaySaveStatus('');
    syncHostCatRelayCollapse();
    const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
    if (keyInput && !keyInput.disabled) keyInput.focus();
});

byId('host-cat-relay-cancel-btn')?.addEventListener('click', () => {
    if (hostCatRelayBusy) return;
    const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
    if (keyInput) keyInput.value = '';
    setHostCatRelayKeyVisible(false);
    syncHostCatRelayKeyToggle();
    const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
    if (gwInput) gwInput.value = hostCatRelayState?.gateway_url || '';
    hostCatRelayDirty = false;
    hostCatGatewayUserToggled = false;
    setHostCatGatewayExpanded(isCustomCatGatewayUrl(hostCatRelayState?.gateway_url));
    renderHostCatGatewaySummary(hostCatRelayState);
    updateHostCatPortalLinks(hostCatRelayState?.effective_gateway_url || hostCatRelayState?.gateway_url || '');
    setHostCatRelaySaveStatus('');
    hostCatRelayEditing = false;
    updateHostCatRelaySaveButton();
    syncHostCatRelayCollapse();
});

function renderHostCatRelayConfig(cfg: HostCatRelayConfig | null | undefined): void {
    if (!cfg) return;
    hostCatRelayState = cfg;
    if (!hasHostCatBuyerKey(cfg)) hostCatRelayEditing = false;
    const badge = byId('host-cat-relay-status-badge');
    const keyMaskEl = byId('host-cat-relay-key-mask');
    const gatewayInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
    const gatewayHint = byId('host-cat-relay-gateway-hint');
    const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
    const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
    const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';

    if (badge && window.modelcatVisuals) {
        if (hasHostCatBuyerKey(cfg)) {
            window.modelcatVisuals.stateBadge(badge, 'online', '已就绪');
            if (keyMaskEl) {
                keyMaskEl.textContent = masked || '全局 CAT API Key';
                keyMaskEl.hidden = false;
            }
        } else if (cfg.token_source === 'bound_node') {
            window.modelcatVisuals.stateBadge(badge, 'idle', '未配置 CAT API Key');
            if (keyMaskEl) {
                keyMaskEl.textContent = '';
                keyMaskEl.hidden = true;
            }
        } else {
            window.modelcatVisuals.stateBadge(badge, 'idle', '未配置');
            if (keyMaskEl) {
                keyMaskEl.textContent = '';
                keyMaskEl.hidden = true;
            }
        }
    }
    if (gatewayInput && !hostCatRelayDirty) {
        gatewayInput.value = cfg.gateway_url || '';
        gatewayInput.placeholder = cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
    }
    if (!hostCatRelayDirty && !hostCatGatewayUserToggled) {
        setHostCatGatewayExpanded(isCustomCatGatewayUrl(cfg.gateway_url));
    }
    renderHostCatGatewaySummary(cfg);
    if (gatewayHint) {
        gatewayHint.textContent = cfg.gateway_url
            ? '当前全局 CAT 网关：' + (cfg.effective_gateway_url || '')
            : '当前默认使用 ' + (cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) + (cfg.bound_gateway ? '（来自已绑定节点）' : '');
    }
    if (keyInput) {
        keyInput.placeholder = cfg.token_source === 'global_key'
            ? '输入新 CAT API Key 以替换（留空保持不变）'
            : cfg.token_source === 'bound_node'
                ? '已复用绑定节点凭据（可选填新 CAT API Key 覆盖）'
                : '粘贴 CAT API Key (sk-...)';
    }
    if (clearBtn) {
        clearBtn.hidden = !cfg.has_api_key;
        if (!cfg.has_api_key && hostCatClearKeyArmed) disarmHostCatClearKey();
    }
    syncHostCatRelayCollapse();
    updateHostCatPortalLinks(
        (hostCatRelayDirty ? byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() : '')
        || cfg.effective_gateway_url
        || cfg.gateway_url
        || ''
    );
    syncHostCatRelayKeyToggle();
    updateHostCatRelaySaveButton();
    if (typeof cfg.private_bridge_paused === 'boolean') {
        renderHostLocalCatBridgeState(cfg);
    }
    renderSidebarCatPill();
}

function renderHostCatRelayRegionsPills(res: HostCatRelayRegionsResponse | null | undefined): void {
    hostEgressRegions = res || null;
    const block = byId('host-cat-regions-block');
    const pills = byId('host-cat-relay-regions-pills');
    if (!pills) return;
    pills.replaceChildren();

    if (!res || (!res.ok && !res.configured)) {
        if (block) block.hidden = true;
        if (hostEgressProfile?.mode === 'wss_relay') renderHostEgressProfile(hostEgressProfile);
        return;
    }
    if (!res.ok) {
        if (block) block.hidden = false;
        pills.append(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty is-error',
            textContent: '节点列表暂不可用',
        }));
        if (hostEgressProfile?.mode === 'wss_relay') renderHostEgressProfile(hostEgressProfile);
        return;
    }
    const regions = Array.isArray(res.regions) ? res.regions : [];
    if (!res.enabled || regions.length === 0) {
        if (block) block.hidden = false;
        pills.append(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '暂无在线节点',
        }));
        if (hostEgressProfile?.mode === 'wss_relay') renderHostEgressProfile(hostEgressProfile);
        return;
    }
    if (block) block.hidden = false;
    for (const region of regions) {
        const isDefault = Boolean(res.default_region && region.id === res.default_region);
        const pill = document.createElement('span');
        pill.className = 'cat-region-pill' + (isDefault ? ' is-default' : '');
        pill.textContent = formatRegionPillLabel(region);
        pills.append(pill);
    }
    if (hostEgressProfile?.mode === 'wss_relay') {
        renderHostEgressProfile(hostEgressProfile);
    }
}

async function probeHostCatRelayRegions(
    explicitGateway = '',
    { preservePillsWhileLoading = false, preserveOnError = false }: { preservePillsWhileLoading?: boolean; preserveOnError?: boolean } = {}
): Promise<HostCatRelayRegionsResponse | null> {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = hostCatRelayLoadSeq;
    const probeSeq = ++hostCatRelayProbeSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = (): boolean =>
        loadSeq === hostCatRelayLoadSeq &&
        probeSeq === hostCatRelayProbeSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey;
    const block = byId('host-cat-regions-block');
    const pills = byId('host-cat-relay-regions-pills');
    const hasRenderedPills = Boolean(pills?.querySelector('.cat-region-pill'));
    if (pills && !preservePillsWhileLoading && !hasRenderedPills) {
        if (block) block.hidden = false;
        pills.replaceChildren(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '正在获取可用节点…',
        }));
    } else if (pills && block && !hasRenderedPills && pills.children.length === 0) {
        block.hidden = false;
        pills.replaceChildren(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '—',
        }));
    }
    try {
        const gw = explicitGateway.trim();
        const res = await invoke<HostCatRelayRegionsResponse>('host_cat_relay_regions', gw ? { gatewayUrl: gw } : {});
        if (!isCurrent()) return null;
        if (preserveOnError && !res?.ok && hostEgressRegions?.ok) {
            return hostEgressRegions;
        }
        if (res && (res.ok || !res.configured)) {
            hostEgressRegionsAt = Date.now();
        }
        renderHostCatRelayRegionsPills(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && hostEgressRegions?.ok) {
            return hostEgressRegions;
        }
        const errRes: HostCatRelayRegionsResponse = { ok: false, configured: true, error: String(error) };
        renderHostCatRelayRegionsPills(errRes);
        return errRes;
    }
}

async function loadHostCatRelaySettings(
    probeRegions = true,
    { silent = false, backgroundPrewarm = false }: { silent?: boolean; backgroundPrewarm?: boolean } = {}
): Promise<void> {
    if (!isHostCatRelayOnline()) return;
    const seq = ++hostCatRelayLoadSeq;
    const targetKey = hostCatRelayTargetKey();
    const prewarmSeq = backgroundPrewarm ? ++hostEgressPrewarmSeq : 0;
    hostCatRelayLoading = true;
    if (backgroundPrewarm) {
        hostEgressPrewarmTargetKey = targetKey;
        hostEgressPrewarmInFlight = true;
    }
    const prevConfigFingerprint = hostCatRelayConfigFingerprint;
    const prevCheckFingerprint = hostEgressLastCheckFingerprint;
    if (probeRegions && !hostEgressProfile && (page === 'egress' || backgroundPrewarm)) {
        renderHostEgressTraffic(null, { pending: true });
        const regionsBlock = byId('host-cat-regions-block');
        const pills = byId('host-cat-relay-regions-pills');
        if (regionsBlock && pills && pills.children.length === 0) {
            regionsBlock.hidden = false;
            pills.replaceChildren(Object.assign(document.createElement('span'), {
                className: 'cat-region-empty',
                textContent: '—',
            }));
        }
    }
    try {
        const cfg = await invoke<HostCatRelayConfig>('host_cat_relay_config_get');
        if (seq !== hostCatRelayLoadSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) return;
        renderHostCatRelayConfig(cfg);
        hostCatRelayLoaded = true;
        hostEgressPrewarmTargetKey = targetKey;
        const nextFingerprint = hostEgressCheckFingerprint(cfg);
        const configChanged = (Boolean(prevConfigFingerprint) && prevConfigFingerprint !== nextFingerprint)
            || (Boolean(prevCheckFingerprint) && prevCheckFingerprint !== nextFingerprint);
        hostCatRelayConfigFingerprint = nextFingerprint;
        if (configChanged) {
            clearHostEgressCheckState();
            hostEgressProfileAt = 0;
            hostEgressRegionsAt = 0;
        }
        const silentRefresh = Boolean((silent || backgroundPrewarm) && !configChanged && hostEgressProfile);
        const summaryPromise = loadHostCatAccountSummary();
        const shouldProbeProxy = (page === 'egress' || backgroundPrewarm) && (configChanged || !isHostEgressProxyFresh()) && !hostEgressProxyInFlight;
        const proxyPromise = shouldProbeProxy ? probeHostTerminalProxyStatus() : Promise.resolve(hostEgressProxyStatus);
        if (probeRegions) {
            if (cfg?.ready) {
                if (!hostEgressProfile) {
                    renderHostEgressTraffic(null, { pending: true });
                }
                const needRegions = configChanged || !isHostEgressRegionsFresh();
                const needProfile = configChanged || !isHostEgressProfileFresh() || (page === 'egress' && !backgroundPrewarm && !silentRefresh);
                await Promise.all([
                    needRegions
                        ? probeHostCatRelayRegions('', {
                            preservePillsWhileLoading: Boolean(hostEgressRegions) || silentRefresh || backgroundPrewarm,
                            preserveOnError: Boolean(hostEgressRegions?.ok),
                        })
                        : Promise.resolve(hostEgressRegions),
                    needProfile
                        ? probeHostCatRelayProfile('', {
                            silent: silentRefresh || backgroundPrewarm || Boolean(hostEgressProfile),
                            fresh: page === 'egress' && !backgroundPrewarm,
                            preserveOnError: Boolean(hostEgressProfile?.ok),
                        })
                        : Promise.resolve(hostEgressProfile),
                    summaryPromise,
                    proxyPromise,
                ]);
                if (seq === hostCatRelayLoadSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey) {
                    const activeRegion = resolveHostEgressRegionKey();
                    if (hostEgressLastCheckRegion && activeRegion !== hostEgressLastCheckRegion) {
                        clearHostEgressCheckState();
                    }
                    syncHostEgressPoll();
                    if (page === 'egress' || backgroundPrewarm) {
                        maybeAutoProbeHostEgress({ allowBackground: backgroundPrewarm });
                    }
                }
            } else {
                stopHostEgressPoll();
                renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
                renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
                hostEgressProfileAt = Date.now();
                hostEgressRegionsAt = Date.now();
                await Promise.all([summaryPromise, proxyPromise]);
            }
        } else {
            await Promise.all([summaryPromise, proxyPromise]);
        }
    } catch (error) {
        if (seq !== hostCatRelayLoadSeq) return;
        hostEgressPrewarmTargetKey = '';
        if (!hostEgressProfile) {
            renderHostEgressTraffic(null);
            const regionsBlock = byId('host-cat-regions-block');
            const pills = byId('host-cat-relay-regions-pills');
            if (regionsBlock && pills && !pills.querySelector('.cat-region-pill')) {
                regionsBlock.hidden = true;
                pills.replaceChildren();
            }
        }
        const badge = byId('host-cat-relay-status-badge');
        if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, 'offline', '读取失败');
        const keyMaskErr = byId('host-cat-relay-key-mask');
        if (keyMaskErr) {
            keyMaskErr.textContent = '';
            keyMaskErr.hidden = true;
        }
        if (!backgroundPrewarm) {
            setHostCatRelaySaveStatus(String(error), 'error');
            if (page === 'remote') setHostCatAccountStatus('无法读取远程访问状态：' + String(error), 'error');
        }
        clearHostCatAccountRetry(false);
        hostCatAccountSeq++;
        hostCatAccountSummary = null;
        hostCatAccountState = 'error';
        resetHostCatAccountWalletDom('无法读取 CAT 账户状态', '暂时无法读取 CAT 账户摘要，请点击「刷新状态」重试。');
        renderSidebarCatPill();
    } finally {
        if (seq === hostCatRelayLoadSeq) hostCatRelayLoading = false;
        if (backgroundPrewarm && prewarmSeq === hostEgressPrewarmSeq) hostEgressPrewarmInFlight = false;
    }
}

function syncHostCatRelayPanel(forceLoad = false): void {
    const form = byId('host-cat-relay-form');
    const offlineStartBtn = byId<HTMLButtonElement>('host-cat-relay-start-btn');
    if (!form) return;
    const online = isHostCatRelayOnline();
    syncSettingsOfflineBar();
    const egressOfflineText = byId('host-egress-offline')?.querySelector('.muted');
    if (egressOfflineText) {
        egressOfflineText.textContent = targetMode === 'remote_vps'
            ? '远程节点暂未连接，请在「设置 → 通用」中检查连接状态'
            : '启动工作区后可查看固定出口状态';
    }
    const remoteOfflineText = byId('host-remote-offline')?.querySelector('.muted');
    if (remoteOfflineText) {
        remoteOfflineText.textContent = targetMode === 'remote_vps'
            ? '远程节点暂未连接，请在「设置 → 通用」中检查连接状态'
            : '工作区未启动，启动后可管理远程访问';
    }
    for (const startBtnEl of [offlineStartBtn, byId<HTMLButtonElement>('host-egress-start-btn'), byId<HTMLButtonElement>('host-remote-start-btn')]) {
        if (!startBtnEl) continue;
        startBtnEl.hidden = online || !isLocalHost();
        startBtnEl.disabled = busy || starting || stopping;
        const label = starting ? '正在启动…' : '启动工作区';
        if (startBtnEl.textContent !== label) {
            startBtnEl.replaceChildren(document.createTextNode(label));
            window.modelcatVisuals?.setIcon(startBtnEl, 'play');
        }
    }
    form.dataset.offline = String(!online);
    if (!online) {
        hostCatRelayLoadSeq++;
        hostCatRelayLoading = false;
        hostCatRelayProbeSeq++;
        hostCatRelayProfileSeq++;
        hostEgressProxySeq++;
        hostEgressProxyInFlight = false;
        hostEgressProfile = null;
        hostEgressRegions = null;
        hostEgressProxyStatus = null;
        stopHostEgressPoll();
        resetHostEgressProxyOffline();
        resetHostEgressPrewarmCache();
        hostCatRelayProfileSeq++;
        hostCatRelayCheckSeq++;
        hostCatRelayWasOnline = false;
        hostCatRelayLoaded = false;
        hostCatRelayDirty = false;
        hostCatRelayEditing = false;
        hostCatRelayState = null;
        hostCatRelayConfigFingerprint = '';
        hostEgressProfile = null;
        hostEgressRegions = null;
        hostCatRelayChecking = false;
        setHostEgressCheckButtonState('idle');
        disarmHostCatClearKey();
        setHostCatRelayKeyVisible(false);
        const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        if (gwInput) {
            gwInput.value = '';
            gwInput.placeholder = DEFAULT_CAT_GATEWAY_URL;
        }
        hostCatGatewayUserToggled = false;
        setHostCatGatewayExpanded(false);
        renderHostCatGatewaySummary(null);
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (keyInput) {
            keyInput.value = '';
            keyInput.placeholder = '粘贴 CAT API Key (sk-...)';
        }
        syncHostCatRelayCollapse();
        setHostCatRelayControlsDisabled(true);
        const badge = byId('host-cat-relay-status-badge');
        if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, 'idle', '工作区未启动');
        const keyMaskOffline = byId('host-cat-relay-key-mask');
        if (keyMaskOffline) {
            keyMaskOffline.textContent = '';
            keyMaskOffline.hidden = true;
        }
        const regionsBlock = byId('host-cat-regions-block');
        if (regionsBlock) regionsBlock.hidden = true;
        const pills = byId('host-cat-relay-regions-pills');
        if (pills) pills.replaceChildren();
        const clearBtn = byId('host-cat-relay-clear-key');
        if (clearBtn) clearBtn.hidden = true;
        const seatPanel = byId('host-egress-panel');
        const seatCard = byId('host-egress-seat-card');
        const seatTitle = byId('host-egress-title');
        const seatDot = byId('host-egress-status-dot');
        const seatBadge = byId('host-egress-seat-badge');
        const manageLink = byId<HTMLAnchorElement>('host-egress-manage-link');
        const telemetryWrap = byId('host-egress-telemetry-wrap');
        const telemetryEl = byId('host-egress-telemetry');
        const telemetryAction = byId('host-egress-telemetry-action');
        if (seatPanel) seatPanel.dataset.mode = 'idle';
        if (seatCard) seatCard.dataset.mode = 'idle';
        if (seatTitle) seatTitle.textContent = '固定出口';
        if (seatDot) seatDot.dataset.tone = 'idle';
        if (seatBadge) {
            seatBadge.dataset.tone = 'idle';
            seatBadge.textContent = '未连接';
        }
        if (manageLink) manageLink.textContent = '管理 ↗';
        if (telemetryWrap) telemetryWrap.hidden = true;
        if (telemetryEl) {
            telemetryEl.replaceChildren();
            telemetryEl.removeAttribute('data-tone');
            telemetryEl.hidden = true;
        }
        if (telemetryAction) telemetryAction.hidden = true;
        renderHostEgressTraffic(null);
        setHostEgressAlert('', false);
        clearHostEgressCheckState();
        setHostEgressConflictNote('');
        updateHostEgressCheckButton();
        setHostCatRelaySaveStatus('');
        updateHostCatPortalLinks();
        resetHostCatAccountCardOffline();
        renderSidebarCatPill();
        return;
    }
    setHostCatRelayControlsDisabled(hostCatRelayBusy);
    syncHostCatAccountControlsDisabled();
    const targetKey = hostCatRelayTargetKey();
    let justCameOnline = false;
    if (!hostCatRelayWasOnline) {
        hostCatRelayWasOnline = true;
        hostCatRelayLoaded = false;
        justCameOnline = true;
    }
    if (!hostCatRelayLoading && !hostCatRelayBusy) {
        if (page === 'settings' || page === 'remote') {
            if (forceLoad || !hostCatRelayLoaded) {
                void loadHostCatRelaySettings(true, { silent: hostCatRelayLoaded });
            }
        } else if (page === 'egress') {
            if (!hostCatRelayLoaded) {
                void loadHostCatRelaySettings(true, { silent: false });
            } else if (forceLoad && !isHostEgressPrewarmFresh()) {
                void loadHostCatRelaySettings(true, { silent: true });
            }
        } else if ((justCameOnline || hostEgressPrewarmTargetKey !== targetKey) && !hostEgressPrewarmInFlight) {
            void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
        }
    }
    renderSidebarCatPill();
}

byId('host-cat-relay-start-btn')?.addEventListener('click', () => {
    if (isLocalHost() && !busy) void startWorkspace();
});
byId('host-egress-start-btn')?.addEventListener('click', () => {
    if (isLocalHost() && !busy) void startWorkspace();
});
byId('host-remote-start-btn')?.addEventListener('click', () => {
    if (isLocalHost() && !busy) void startWorkspace();
});

byId('host-cat-relay-gateway-input')?.addEventListener('input', () => {
    disarmHostCatClearKey();
    updateHostCatRelaySaveButton();
    renderHostCatGatewaySummary();
    updateHostCatPortalLinks(byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() || '');
    setHostCatRelaySaveStatus(hostCatRelayDirty ? '有未保存的更改' : '');
});
byId('host-cat-relay-key-input')?.addEventListener('input', () => {
    disarmHostCatClearKey();
    syncHostCatRelayKeyToggle();
    updateHostCatRelaySaveButton();
    setHostCatRelaySaveStatus(hostCatRelayDirty ? '有未保存的更改' : '');
});

byId('host-cat-relay-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
    disarmHostCatClearKey();
    const gatewayInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
    const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
    if (!gatewayInput || !keyInput) return;
    const args: Record<string, unknown> = {
        gatewayUrl: gatewayInput.value.trim(),
    };
    const keyVal = keyInput.value.trim();
    if (keyVal) args.apiKey = keyVal;

    hostCatRelayBusy = true;
    setHostCatRelayControlsDisabled(true);
    setHostCatRelaySaveStatus('正在保存并验证…');
    const reqTargetKey = hostCatRelayTargetKey();
    const reqLoadSeq = hostCatRelayLoadSeq;
    let postSavePrewarm: Promise<unknown> | null = null;
    try {
        const updated = await invoke<HostCatRelayConfig>('host_cat_relay_config_put', args);
        if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
            return;
        }
        hostCatRelayDirty = false;
        hostCatRelayLoaded = true;
        hostCatGatewayUserToggled = false;
        if (hasHostCatBuyerKey(updated)) hostCatRelayEditing = false;
        keyInput.value = '';
        setHostCatRelayKeyVisible(false);
        renderHostCatRelayConfig(updated);
        hostCatRelayConfigFingerprint = hostEgressCheckFingerprint(updated);
        clearHostCatAccountRetry(true);
        clearLastGoodCatSummary();
        hostCatAccountSummary = null;
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
        if (updated?.ready) {
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            hostEgressPrewarmTargetKey = reqTargetKey;
            const hasBuyerKey = hasHostCatBuyerKey(updated);
            const regionsPromise = probeHostCatRelayRegions('', { preservePillsWhileLoading: Boolean(hostEgressRegions) });
            const profilePromise = probeHostCatRelayProfile('', { silent: Boolean(hostEgressProfile), fresh: true });
            const proxyPromise = !hostEgressProxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(hostEgressProxyStatus);
            const summaryPromise = loadHostCatAccountSummary();
            if (hasBuyerKey) {
                const summary = await summaryPromise;
                const buyerVerified = Boolean(summary?.configured && (summary.balance_ok || summary.preferences_ok));
                if (buyerVerified && summary) {
                    const selfFree = summary.preferences_ok && Number.isFinite(summary.self_free_count)
                        ? Number(summary.self_free_count)
                        : 0;
                    const marketPaid = summary.preferences_ok && Number.isFinite(summary.market_paid_count)
                        ? Number(summary.market_paid_count)
                        : 0;
                    const totalModels = selfFree + marketPaid;
                    const msg = totalModels > 0
                        ? ('✓ CAT 账号已连接，已同步 ' + totalModels + ' 个可用模型')
                        : '✓ CAT 账号已连接';
                    const actions: HostCatSaveAction[] = [
                        {
                            label: '前往启动器 →',
                            onClick: () => void openPage('local', true),
                        },
                    ];
                    const balanceUsd = summary.balance_ok && typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                        ? summary.balance_usd
                        : null;
                    const remainingUsd = summary.balance_ok && typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                        ? summary.remaining_usd
                        : null;
                    if (marketPaid > 0) {
                        if (balanceUsd !== null && balanceUsd <= 0) {
                            actions.push({
                                label: '前往充值 ↗',
                                href: resolveHostCatPortalUrl(),
                            });
                        } else if (balanceUsd !== null && balanceUsd > 0 && remainingUsd !== null && remainingUsd <= 0) {
                            actions.push({
                                label: '调整 CAT API Key 限额 ↗',
                                href: resolveHostCatKeysUrl(),
                            });
                        }
                    }
                    setHostCatRelaySaveStatus(msg, 'ok', actions);
                } else {
                    const reason = summary?.error || '无法验证 CAT API Key，请检查密钥是否有效';
                    setHostCatRelaySaveStatus('已保存，但 CAT 账号校验未通过：' + reason, 'error');
                }
                postSavePrewarm = Promise.allSettled([regionsPromise, profilePromise, proxyPromise]);
            } else {
                const [probe] = await Promise.all([regionsPromise, profilePromise, summaryPromise, proxyPromise]);
                if (probe?.ok) {
                    const count = Array.isArray(probe.regions) ? probe.regions.length : 0;
                    setHostCatRelaySaveStatus('✓ 已保存并验证通过，发现 ' + count + ' 个在线区域', 'ok');
                } else {
                    const reason = probe?.error || '无法连通 CAT 网关';
                    setHostCatRelaySaveStatus('已保存，但账号验证失败：' + reason, 'error');
                }
                postSavePrewarm = Promise.resolve();
            }
        } else {
            resetHostEgressPrewarmCache();
            hostEgressPrewarmTargetKey = reqTargetKey;
            renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
            renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
            hostEgressProfileAt = Date.now();
            hostEgressRegionsAt = Date.now();
            await loadHostCatAccountSummary();
            setHostCatRelaySaveStatus('已保存网关地址（尚未配置 CAT API Key）', 'warn');
        }
    } catch (error) {
        if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
            setHostCatRelaySaveStatus('保存失败：' + String(error), 'error');
        }
    } finally {
        hostCatRelayBusy = false;
        setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
        if (postSavePrewarm) {
            void postSavePrewarm.then(() => {
                if (reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
                    maybeAutoProbeHostEgress({ allowBackground: true });
                }
            });
        }
    }
});

byId('host-cat-relay-clear-key')?.addEventListener('blur', () => {
    if (hostCatClearKeyArmed) disarmHostCatClearKey();
});
window.addEventListener('blur', () => {
    if (hostCatClearKeyArmed) disarmHostCatClearKey();
});
document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && hostCatClearKeyArmed) {
        disarmHostCatClearKey();
    }
});

byId('host-cat-relay-clear-key')?.addEventListener('click', async () => {
    if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
    const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
    if (!hostCatClearKeyArmed) {
        hostCatClearKeyArmed = true;
        if (clearBtn) {
            clearBtn.dataset.confirming = 'true';
            clearBtn.classList.add('danger');
            clearBtn.textContent = '确认清除 CAT API Key？';
            clearBtn.title = '再次点击立即清除全局 CAT API Key（按 Esc 取消）';
        }
        clearTimeout(hostCatClearKeyTimer);
        hostCatClearKeyTimer = setTimeout(() => {
            disarmHostCatClearKey();
        }, 4000);
        return;
    }

    disarmHostCatClearKey();
    hostCatRelayBusy = true;
    setHostCatRelayControlsDisabled(true);
    setHostEgressCheckLine('');
    setHostCatRelaySaveStatus('正在清除全局 CAT API Key…');
    const reqTargetKey = hostCatRelayTargetKey();
    const reqLoadSeq = hostCatRelayLoadSeq;
    let postClearShouldCheck = false;
    try {
        const updated = await invoke<HostCatRelayConfig>('host_cat_relay_config_put', { clearApiKey: true });
        if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
            return;
        }
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (keyInput) keyInput.value = '';
        setHostCatRelayKeyVisible(false);
        hostCatRelayDirty = false;
        hostCatRelayEditing = false;
        hostCatRelayLoaded = true;
        renderHostCatRelayConfig(updated);
        hostCatRelayConfigFingerprint = hostEgressCheckFingerprint(updated);
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        clearHostCatAccountRetry(true);
        clearLastGoodCatSummary();
        hostCatAccountSummary = null;
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
        if (updated?.ready) {
            hostEgressPrewarmTargetKey = reqTargetKey;
            setHostCatRelaySaveStatus('已清除全局 CAT API Key，自动复用绑定节点凭据。', 'ok');
            await Promise.all([
                probeHostCatRelayRegions('', { preservePillsWhileLoading: Boolean(hostEgressRegions) }),
                probeHostCatRelayProfile('', { silent: Boolean(hostEgressProfile), fresh: true }),
                !hostEgressProxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(hostEgressProxyStatus),
                loadHostCatAccountSummary(),
            ]);
            postClearShouldCheck = true;
        } else {
            hostEgressPrewarmTargetKey = reqTargetKey;
            setHostCatRelaySaveStatus('已清除全局 CAT API Key。');
            renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
            renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
            hostEgressProfileAt = Date.now();
            hostEgressRegionsAt = Date.now();
            await loadHostCatAccountSummary();
        }
    } catch (error) {
        if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
            setHostCatRelaySaveStatus('清除失败：' + String(error), 'error');
        }
    } finally {
        hostCatRelayBusy = false;
        setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
        if (postClearShouldCheck && reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
            maybeAutoProbeHostEgress({ allowBackground: true });
        }
    }
});

byId('host-egress-seat-check-btn')?.addEventListener('click', () => {
    void runHostCatRelayCheck();
});

byId('host-egress-goto-cat')?.addEventListener('click', event => {
    rememberOrigin(hostOrigin(event.currentTarget as HTMLElement | null));
    void openPage('settings', true, undefined, { section: 'cat-relay' });
});

byId('host-egress-goto-models')?.addEventListener('click', () => {
    void openPage('models', true);
});

syncHostTerminalDefaultProxyUi();
byId<HTMLInputElement>('host-egress-terminal-default')?.addEventListener('change', event => {
    const input = event.currentTarget as HTMLInputElement;
    hostTerminalDefaultProxy = Boolean(input.checked);
    writeHostTerminalDefaultProxy(hostTerminalDefaultProxy);
    sendTerminalEgressDefaultToGuest();
});

// =========================================================================
// UNIFIED SETTINGS: CAT ACCOUNT SUMMARY, PRIVATE BRIDGE & NODE BINDING
// =========================================================================
let hostCatAccountSummary: HostCatAccountSummary | null = null;
let hostCatAccountState: 'idle' | 'loading' | 'ready' | 'error' = 'idle';
let hostCatAccountRefreshSpinning = false;
let hostLocalCatBridgeState: HostLocalCatBridgeState | null = null;
let hostCatAccountSeq = 0;
let hostCatAccountBusy = false;
let hostCatAccountInFlightTargetKey = '';
let hostCatRefreshFeedbackTimer = 0;
let hostCatAccountRetryTimer = 0;
let hostCatAccountRetryCount = 0;
let hostPrivateBridgeMutationSeq = 0;
let hostPrivateBridgeBusy = false;
let hostRemoteQuickBindBusy = false;
let hostBindingBusy = false;
let hostBindingOpSeq = 0;
let hostBindingMode: BindingPanelMode = '';
let hostBindingCandidate: NodeBindingCertificate | null = null;
let hostRemoteManualOpen = false;
let hostNodeUnbindArmed = false;
let hostNodeUnbindTimer = 0;
let hostRemoteConnectPollTimer = 0;
let hostRemoteEndpointCopyTimer = 0;
let hostRemoteSampleCopyTimer = 0;

function clearHostRemoteConnectPoll(): void {
    clearTimeout(hostRemoteConnectPollTimer);
    hostRemoteConnectPollTimer = 0;
}

function resolveHostRemoteCatPrivateUrl(gatewayUrl?: string | null): string {
    return normalizeCatGatewayUrl(gatewayUrl) + '/market?view=buyer&tab=private';
}

interface HostRemoteClientGuide {
    clientName: string;
    endpointLabel: string;
    endpointUrl: string;
}

function resolveHostRemoteClientGuide(
    sampleModel: string,
    gatewayOrigin: string,
    sampleWire?: string | null
): HostRemoteClientGuide {
    const bare = String(sampleModel || '').trim().replace(/^my\//i, '').trim().toLowerCase();
    if (!bare || bare.includes('<')) {
        return {
            clientName: '对应模型的原生客户端',
            endpointLabel: 'CAT 接口地址',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    const wire = String(sampleWire || '').trim().toLowerCase();
    if (wire === 'gemini') {
        return {
            clientName: 'Antigravity / Gemini 原生客户端',
            endpointLabel: 'CAT 接口地址（Gemini）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (wire === 'messages') {
        return {
            clientName: 'Claude Code（Anthropic 原生客户端）',
            endpointLabel: 'CAT 接口地址（Anthropic）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (wire === 'responses') {
        return {
            clientName: 'Codex（OpenAI 原生客户端）',
            endpointLabel: 'CAT 接口地址（OpenAI）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    if (wire === 'chat_completions') {
        return {
            clientName: 'OpenAI 兼容客户端',
            endpointLabel: 'CAT 接口地址（OpenAI 兼容）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    if (bare.startsWith('gemini') || bare.startsWith('antigravity') || bare.startsWith('agy') || bare.includes('gemini')) {
        return {
            clientName: 'Gemini CLI（Gemini 原生客户端）',
            endpointLabel: 'CAT 接口地址（Gemini）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (bare.startsWith('claude') || bare.includes('claude')) {
        return {
            clientName: 'Claude Code（Anthropic 原生客户端）',
            endpointLabel: 'CAT 接口地址（Anthropic）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (
        bare.startsWith('gpt')
        || bare.startsWith('o1')
        || bare.startsWith('o3')
        || bare.startsWith('o4')
        || bare.startsWith('codex')
        || bare.startsWith('chatgpt')
    ) {
        return {
            clientName: 'Codex（OpenAI 原生客户端）',
            endpointLabel: 'CAT 接口地址（OpenAI）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    return {
        clientName: '对应模型的原生客户端',
        endpointLabel: 'CAT 接口地址（OpenAI 兼容）',
        endpointUrl: gatewayOrigin + '/v1',
    };
}

function disarmHostNodeUnbind(): void {
    clearTimeout(hostNodeUnbindTimer);
    hostNodeUnbindTimer = 0;
    hostNodeUnbindArmed = false;
    const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
    if (unbindBtn) {
        unbindBtn.removeAttribute('data-armed');
        unbindBtn.textContent = '解绑';
    }
    const hint = byId('host-node-binding-unbind-hint');
    if (hint) {
        hint.textContent = '';
        hint.removeAttribute('data-tone');
        hint.hidden = true;
    }
}

function formatHostCatBalanceAmount(amount: unknown, currency?: string | null): string {
    const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
    const val = Number(amount);
    if (!Number.isFinite(val)) return '—';
    const scaledCents = val * 100;
    const rounded = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    const sign = normalized < 0 ? '-' : '';
    const formatted = Math.abs(normalized).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    if (cur === 'USD') return sign + '$' + formatted;
    if (cur === 'CNY' || cur === 'RMB') return sign + '¥' + formatted;
    return sign + formatted + ' ' + cur;
}

function formatCompactCatBalance(amount: unknown, currency?: string | null): string {
    const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
    const val = Number(amount);
    if (!Number.isFinite(val)) return '—';
    const scaledCents = val * 100;
    const roundedCents = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(roundedCents, -0) ? 0 : roundedCents;
    const sign = normalized < 0 ? '-' : '';
    const abs = Math.abs(normalized);

    let body: string;
    if (abs < 1000) {
        body = abs.toFixed(2);
    } else {
        const units = [
            { threshold: 1e12, suffix: 'T' },
            { threshold: 1e9, suffix: 'B' },
            { threshold: 1e6, suffix: 'M' },
            { threshold: 1e3, suffix: 'K' },
        ];
        let idx = units.findIndex(u => abs >= u.threshold);
        if (idx < 0) idx = units.length - 1;
        const decimalsFor = (scaledVal: number): number => (scaledVal < 10 ? 2 : scaledVal < 100 ? 1 : 0);
        const roundUnit = (value: number, threshold: number, decimals: number): number => {
            const factor = Math.pow(10, decimals);
            return Math.round(value / (threshold / factor)) / factor;
        };
        let decimals = decimalsFor(abs / units[idx].threshold);
        let rounded = roundUnit(abs, units[idx].threshold, decimals);
        while (rounded >= 1000 && idx > 0) {
            idx -= 1;
            decimals = decimalsFor(abs / units[idx].threshold);
            rounded = roundUnit(abs, units[idx].threshold, decimals);
        }
        if (rounded >= 1000 && idx === 0) {
            body = '999T+';
        } else {
            const nextDecimals = decimalsFor(rounded);
            if (nextDecimals !== decimals) {
                decimals = nextDecimals;
                rounded = roundUnit(abs, units[idx].threshold, decimals);
            }
            if (rounded >= 1000 && idx > 0) {
                idx -= 1;
                decimals = 2;
                rounded = 1;
            }
            body = rounded >= 1000 && idx === 0
                ? '999T+'
                : (rounded.toFixed(decimals) + units[idx].suffix);
        }
    }

    if (cur === 'USD') return sign + '$' + body;
    if (cur === 'CNY' || cur === 'RMB') return sign + '¥' + body;
    return sign + body + ' ' + cur;
}

function resolveHostCatGatewayBase(gatewayUrl = ''): string {
    const candidates = [
        gatewayUrl,
        hostCatAccountSummary?.gateway_url,
        hostCatRelayState?.effective_gateway_url,
    ];
    for (const raw of candidates) {
        const candidate = String(raw || '').trim().replace(/\/+$/, '');
        if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
        try {
            const parsed = new URL(candidate);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host) {
                return candidate;
            }
        } catch {
            // ignore incomplete/invalid URL while user is typing
        }
    }
    return 'https://token.opendot.pro';
}

function resolveHostCatPortalUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=account&tab=wallet';
}

function resolveHostCatKeysUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=buyer&tab=keys';
}

function resolveHostCatEgressUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=buyer&tab=egress';
}

function resolveHostCatProfileUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=account&tab=profile';
}

function updateHostCatPortalLinks(gatewayUrl = ''): void {
    const portalLink = byId<HTMLAnchorElement>('host-cat-account-portal-link');
    if (portalLink) {
        portalLink.href = resolveHostCatPortalUrl(gatewayUrl);
        portalLink.hidden = false;
    }
    const getKeyLink = byId<HTMLAnchorElement>('host-cat-get-key-link');
    if (getKeyLink) {
        getKeyLink.href = resolveHostCatKeysUrl(gatewayUrl);
    }
    const egressUrl = resolveHostCatEgressUrl(gatewayUrl);
    for (const id of ['host-egress-manage-link', 'host-egress-traffic-action', 'host-egress-telemetry-action']) {
        const link = byId<HTMLAnchorElement>(id);
        if (link) link.href = egressUrl;
    }
    const alertActionLink = byId<HTMLAnchorElement>('host-egress-action-link');
    if (alertActionLink && !alertActionLink.hidden) {
        alertActionLink.href = egressUrl;
    }
    const optinLink = byId<HTMLAnchorElement>('host-cat-billing-optin-link');
    if (optinLink) {
        optinLink.href = resolveHostCatProfileUrl(gatewayUrl);
    }
}

function renderSidebarCatPill(): void {
    const pill = byId<HTMLButtonElement>('sidebar-cat-pill');
    if (!pill) return;
    const labelEl = pill.querySelector<HTMLElement>('.sidebar-cat-label');
    const valueEl = pill.querySelector<HTMLElement>('.sidebar-cat-value');
    const footerEl = pill.closest<HTMLElement>('.sidebar-footer');
    const online = isHostCatRelayOnline();
    const isCatSettingsActive = page === 'settings' && activeSettingsTab === 'cat' && online;
    if (isCatSettingsActive) {
        pill.dataset.active = 'true';
        if (footerEl) footerEl.dataset.catActive = 'true';
    } else {
        delete pill.dataset.active;
        if (footerEl) delete footerEl.dataset.catActive;
    }

    const setInteractive = (interactive: boolean): void => {
        pill.dataset.interactive = interactive ? 'true' : 'false';
        if (interactive) {
            pill.removeAttribute('aria-disabled');
            pill.tabIndex = 0;
        } else {
            pill.setAttribute('aria-disabled', 'true');
            pill.tabIndex = -1;
        }
    };

    const setIdentity = (rawDisplayName?: string | null): string => {
        const cleanName = typeof rawDisplayName === 'string' ? rawDisplayName.trim() : '';
        if (labelEl) {
            labelEl.textContent = cleanName || 'CAT';
        }
        return cleanName;
    };

    setIdentity('');
    delete pill.dataset.stale;

    if (!online) {
        pill.dataset.state = 'offline';
        setInteractive(false);
        if (valueEl) valueEl.textContent = '未启动';
        pill.title = 'CAT 账号（工作区未启动）';
        pill.setAttribute('aria-label', 'CAT 账号（工作区未启动）');
        return;
    }

    const summary = hostCatAccountSummary;
    if (summary?.configured) {
        const displayName = setIdentity(summary.display_name);
        const currency = String(summary.currency || 'USD').trim() || 'USD';
        if (summary.balance_ok) {
            const balanceUsd = typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                ? summary.balance_usd
                : null;
            const remainingUsd = typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                ? summary.remaining_usd
                : null;
            const eff = resolveEffectiveCatBalance(summary);
            if (eff !== null) {
                const compact = formatCompactCatBalance(eff, currency);
                const exact = formatHostCatBalanceAmount(eff, currency);
                const staleSuffix = hostCatSummaryStaleSyncedAt > 0
                    ? `\n上次同步于 ${formatCatSyncedTimeHHMM(hostCatSummaryStaleSyncedAt)}，刚才刷新失败（${hostCatSummaryStaleReason || '刷新超时'}），点击重试`
                    : '';
                const detailLabel = (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 0.005)
                    ? ((displayName ? displayName + '\n' : '') + 'CAT 可用额度：' + exact + '（账户余额 ' + formatHostCatBalanceAmount(balanceUsd, currency) + '，当前 CAT API Key 限额 ' + formatHostCatBalanceAmount(remainingUsd, currency) + '），点击查看与充值' + staleSuffix)
                    : ((displayName
                        ? (displayName + '  可用余额 ' + exact + '，点击查看与充值')
                        : ('CAT 账号可用余额：' + exact + '，点击查看与充值')) + staleSuffix);
                pill.dataset.state = 'connected';
                if (hostCatSummaryStaleSyncedAt > 0) pill.dataset.stale = 'true';
                else delete pill.dataset.stale;
                setInteractive(true);
                if (valueEl) valueEl.textContent = compact;
                pill.title = detailLabel;
                pill.setAttribute('aria-label', detailLabel);
                return;
            }
            if (summary.unlimited) {
                const staleSuffix = hostCatSummaryStaleSyncedAt > 0
                    ? `\n上次同步于 ${formatCatSyncedTimeHHMM(hostCatSummaryStaleSyncedAt)}，刚才刷新失败（${hostCatSummaryStaleReason || '刷新超时'}），点击重试`
                    : '';
                const detailLabel = (displayName
                    ? (displayName + '  可用余额不限额，点击查看设置')
                    : 'CAT 账号可用余额：不限额，点击查看设置') + staleSuffix;
                pill.dataset.state = 'connected';
                if (hostCatSummaryStaleSyncedAt > 0) pill.dataset.stale = 'true';
                else delete pill.dataset.stale;
                setInteractive(true);
                if (valueEl) valueEl.textContent = '不限额';
                pill.title = detailLabel;
                pill.setAttribute('aria-label', detailLabel);
                return;
            }
        }
        const warnLabel = displayName
            ? (displayName + '  余额暂不可用，点击查看设置')
            : 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    if (hostCatAccountState === 'error' && hasHostCatBuyerKey()) {
        const warnLabel = 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    if (hasHostCatBuyerKey() && (hostCatAccountState === 'loading' || hostCatAccountBusy)) {
        pill.dataset.state = 'syncing';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '同步中';
        pill.title = 'CAT 账号已连接，正在同步余额，点击查看';
        pill.setAttribute('aria-label', 'CAT 账号已连接，正在同步余额，点击查看');
        return;
    }

    if (hasHostCatBuyerKey() && !summary) {
        const warnLabel = 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    pill.dataset.state = 'unbound';
    setInteractive(true);
    if (valueEl) valueEl.textContent = '未绑定';
    pill.title = 'CAT 账号未绑定，点击前往绑定';
    pill.setAttribute('aria-label', 'CAT 账号未绑定，点击前往绑定');
}

byId('sidebar-cat-pill')?.addEventListener('click', event => {
    const pill = event.currentTarget as HTMLButtonElement | null;
    if (pill?.dataset.interactive !== 'true' || pill?.dataset.state === 'offline') return;
    const section = pill.dataset.state === 'unbound' ? 'cat-relay' : 'cat-wallet';
    if (page !== 'settings') {
        rememberOrigin(hostOrigin(pill));
        void openPage('settings', true, undefined, { section });
    } else {
        openSettingsTab('cat');
        focusSettingsSection(section);
    }
});

function hostBindingRebindWarning(
    candidate: NodeBindingCertificate | null,
    currentLocal: HostLocalCatBridgeState | null
): string {
    if (!candidate || !currentLocal?.bound) return '';
    const configCount = Array.isArray(hostWorkspaceConfig?.connections)
        ? hostWorkspaceConfig.connections.filter(c => c?.private_bridge_enabled).length
        : 0;
    const count = Math.max(Number(currentLocal.private_bridge_enabled_count || 0), configCount);
    if (count <= 0) return '';
    const nextNodeId = String(candidate.node_id || '').trim();
    const prevNodeId = String(currentLocal.bound_node_id || '').trim();
    const nextGw = String(candidate.gateway_url || '').trim();
    const prevGw = String(currentLocal.bound_gateway_url || '').trim();
    if (nextNodeId !== prevNodeId || nextGw !== prevGw) {
        return `注意：更换节点将取消当前 ${count} 个模型来源的映射`;
    }
    return '';
}

function renderHostLocalCatBridgeState(local: HostLocalCatBridgeInput | null | undefined): void {
    if (!local) return;
    hostLocalCatBridgeState = {
        bound: Boolean(local.bound),
        bound_node_id: local.bound_node_id || null,
        bound_node_name: local.bound_node_name || null,
        bound_gateway_url: local.bound_gateway_url || local.bound_gateway || null,
        runtime_connection: String(local.runtime_connection || '').trim(),
        private_bridge_paused: Boolean(local.private_bridge_paused),
        private_bridge_enabled_count: Number(local.private_bridge_enabled_count || 0),
        private_bridge_model_count: Number(local.private_bridge_model_count || 0),
        private_bridge_sample_model: local.private_bridge_sample_model || null,
        private_bridge_sample_wire: local.private_bridge_sample_wire || null,
    };
    renderHostRemoteAccessCard();
    syncHostCatAccountControlsDisabled();
}

function setHostRemoteStatusPill(
    badge: HTMLElement | null,
    tone: string,
    text: string,
    liveDot = false
): void {
    if (!badge) return;
    badge.dataset.tone = tone;
    badge.dataset.live = liveDot ? 'true' : 'false';
    badge.textContent = text;
}

function scheduleHostRemoteConnectPoll(delayMs = 2000): void {
    clearHostRemoteConnectPoll();
    if (!isHostVisible() || !isHostCatRelayOnline() || !hostLocalCatBridgeState?.bound || hostLocalCatBridgeState.private_bridge_paused) {
        return;
    }
    if (page !== 'remote') return;
    const targetKey = hostCatRelayTargetKey();
    const loadSeq = hostCatRelayLoadSeq;
    const effectiveDelay = isHostFocused() ? delayMs : Math.max(delayMs, 12000);
    hostRemoteConnectPollTimer = setTimeout(() => {
        hostRemoteConnectPollTimer = 0;
        if (!isHostVisible() || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey || loadSeq !== hostCatRelayLoadSeq) {
            return;
        }
        if (page !== 'remote') return;
        void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
            .then(cfg => {
                if (hostCatRelayTargetKey() !== targetKey || loadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
                    return;
                }
                renderHostLocalCatBridgeState(cfg);
            })
            .catch(() => {
                if (hostCatRelayTargetKey() === targetKey && loadSeq === hostCatRelayLoadSeq && isHostCatRelayOnline() && page === 'remote') {
                    scheduleHostRemoteConnectPoll(3500);
                }
            });
    }, effectiveDelay);
}

function hasHostRemoteQuickBindCredential(): boolean {
    return Boolean(
        hostCatAccountSummary?.configured
            || hasHostCatBuyerKey()
            || hostCatRelayState?.has_quick_bind_credential
    );
}

function renderHostRemoteAccessCard(): void {
    const card = byId('host-cat-bridge-card');
    const remoteBadge = byId('host-remote-access-badge');
    const stateUnboundCat = byId('host-remote-state-unbound-cat');
    const stateReady = byId('host-remote-state-ready');
    const stateActive = byId('host-remote-state-active');
    const readyDesc = byId('host-remote-ready-desc');
    const deviceNameEl = byId('host-remote-device-name');
    const mappedCountEl = byId('host-remote-mapped-count');
    const openModelsBtn = byId<HTMLButtonElement>('host-remote-open-models');
    const pauseBtn = byId<HTMLButtonElement>('host-remote-pause-btn');
    const usageCard = byId('host-remote-usage-card');
    const clientNameEl = byId('host-remote-client-name');
    const endpointLabel = byId('host-remote-endpoint-label');
    const endpointCode = byId('host-remote-endpoint-code');
    const sampleModelCode = byId('host-remote-sample-model-code');
    const privatePortalLink = byId<HTMLAnchorElement>('host-remote-cat-private-link');
    const manualToggle = byId<HTMLButtonElement>('host-remote-manual-toggle');
    const manualDrawer = byId('host-remote-manual-drawer');

    const bound = Boolean(hostLocalCatBridgeState?.bound);
    const catConfigured = hasHostRemoteQuickBindCredential();
    const paused = Boolean(hostLocalCatBridgeState?.private_bridge_paused);
    const runtimeConn = hostLocalCatBridgeState?.runtime_connection || '';
    const modelCount = Math.max(0, Number(hostLocalCatBridgeState?.private_bridge_model_count || 0));
    const enabledCount = Math.max(0, Number(hostLocalCatBridgeState?.private_bridge_enabled_count || 0));
    const gatewayOrigin = normalizeCatGatewayUrl(
        hostLocalCatBridgeState?.bound_gateway_url
            || hostCatAccountSummary?.gateway_url
            || hostCatRelayState?.effective_gateway_url
            || DEFAULT_CAT_GATEWAY_URL
    );

    if (bound) {
        if (card) card.dataset.state = 'active';
        if (stateUnboundCat) stateUnboundCat.hidden = true;
        if (stateReady) stateReady.hidden = true;
        if (stateActive) stateActive.hidden = false;
        if (usageCard) usageCard.hidden = false;

        if (paused) {
            setHostRemoteStatusPill(remoteBadge, 'warn', '已暂停', true);
            clearHostRemoteConnectPoll();
        } else if (runtimeConn === 'online' || runtimeConn === 'connected') {
            setHostRemoteStatusPill(remoteBadge, 'ok', '已连接', true);
            scheduleHostRemoteConnectPoll(10_000);
        } else {
            setHostRemoteStatusPill(remoteBadge, 'warn', '连接中', true);
            scheduleHostRemoteConnectPoll(2000);
        }

        if (deviceNameEl) {
            deviceNameEl.textContent = hostLocalCatBridgeState?.bound_node_name
                || hostLocalCatBridgeState?.bound_node_id
                || '本机设备';
        }
        if (mappedCountEl) {
            if (paused) {
                if (modelCount > 0) {
                    mappedCountEl.textContent = '已映射 ' + modelCount + ' 个模型';
                    if (openModelsBtn) openModelsBtn.hidden = true;
                } else if (enabledCount > 0) {
                    mappedCountEl.textContent = '已映射 ' + enabledCount + ' 个来源';
                    if (openModelsBtn) openModelsBtn.hidden = true;
                } else {
                    mappedCountEl.textContent = '尚未映射来源';
                    if (openModelsBtn) openModelsBtn.hidden = false;
                }
            } else if (modelCount > 0) {
                mappedCountEl.textContent = '已映射 ' + modelCount + ' 个模型';
                if (openModelsBtn) openModelsBtn.hidden = true;
            } else if (enabledCount > 0) {
                mappedCountEl.textContent = '已映射 ' + enabledCount + ' 个来源';
                if (openModelsBtn) openModelsBtn.hidden = true;
            } else {
                mappedCountEl.textContent = '尚未映射来源';
                if (openModelsBtn) openModelsBtn.hidden = false;
            }
        }
        if (pauseBtn) {
            pauseBtn.textContent = paused ? '恢复' : '暂停';
        }
        const sampleModel = hostLocalCatBridgeState?.private_bridge_sample_model || 'my/<模型名>';
        const sampleWire = hostLocalCatBridgeState?.private_bridge_sample_wire || null;
        const guide = resolveHostRemoteClientGuide(sampleModel, gatewayOrigin, sampleWire);
        if (clientNameEl) {
            clientNameEl.textContent = guide.clientName;
        }
        if (endpointLabel) {
            endpointLabel.textContent = guide.endpointLabel;
        }
        if (endpointCode) {
            endpointCode.textContent = guide.endpointUrl;
        }
        if (sampleModelCode) {
            sampleModelCode.textContent = sampleModel;
        }
        if (privatePortalLink) {
            privatePortalLink.href = resolveHostRemoteCatPrivateUrl(gatewayOrigin);
        }
    } else if (catConfigured) {
        clearHostRemoteConnectPoll();
        if (card) card.dataset.state = 'ready';
        if (stateUnboundCat) stateUnboundCat.hidden = true;
        if (stateReady) stateReady.hidden = false;
        if (stateActive) stateActive.hidden = true;
        if (usageCard) usageCard.hidden = true;
        setHostRemoteStatusPill(remoteBadge, 'idle', '未开启', false);
        if (readyDesc) {
            const displayName = typeof hostCatAccountSummary?.display_name === 'string'
                ? hostCatAccountSummary.display_name.trim()
                : '';
            readyDesc.textContent = displayName
                ? ('开启后，可将本机模型映射到你的 CAT 账号（' + displayName + '），在其他设备调用，不扣 CAT 余额。')
                : '开启后，可将本机模型映射到其他设备调用，不扣 CAT 余额。';
        }
    } else {
        clearHostRemoteConnectPoll();
        if (card) card.dataset.state = 'unbound-cat';
        if (stateUnboundCat) stateUnboundCat.hidden = false;
        if (stateReady) stateReady.hidden = true;
        if (stateActive) stateActive.hidden = true;
        if (usageCard) usageCard.hidden = true;
        setHostRemoteStatusPill(remoteBadge, 'idle', '未开启', false);
    }

    if (manualToggle) {
        manualToggle.setAttribute('aria-expanded', String(hostRemoteManualOpen));
        manualToggle.textContent = hostRemoteManualOpen
            ? '收起手动配置'
            : (bound ? '高级：手动更换绑定配置' : '高级：手动导入绑定配置');
    }
    if (manualDrawer) {
        manualDrawer.hidden = !hostRemoteManualOpen;
    }
}

function parseBindingCertificateJson(rawText: string): ParsedBindingCertificateResult {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return { ok: false, empty: true, error: '' };
    let data: unknown;
    try {
        data = JSON.parse(trimmed);
    } catch {
        return { ok: false, empty: false, error: 'JSON 格式有误，请粘贴完整的节点绑定配置 JSON。' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, empty: false, error: '节点绑定配置必须是 JSON 对象。' };
    }
    const obj = data as Record<string, unknown>;
    const required = ['gateway_url', 'node_id', 'node_secret', 'gateway_public_key', 'currency'] as const;
    if (!required.every(k => typeof obj[k] === 'string' && (obj[k] as string).trim())) {
        return { ok: false, empty: false, error: '绑定配置不完整，请从 CAT 控制台重新复制。' };
    }
    const cert = obj as NodeBindingCertificate;
    return {
        ok: true,
        data: cert,
        preview: [cert.gateway_url.trim(), cert.node_id.trim(), cert.currency.trim()].filter(Boolean).join(' / '),
    };
}

function setHostCatAccountStatus(text: string, tone = ''): void {
    const el = byId('host-cat-account-status');
    if (!el) return;
    const clean = String(text || '').trim();
    el.textContent = clean;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
    el.hidden = !clean;
}

function setHostBindingPreview(text: string, tone = ''): void {
    const el = byId('host-node-binding-preview');
    if (!el) return;
    el.textContent = String(text || '').trim();
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
}

function syncHostCatAccountControlsDisabled(): void {
    const card = byId('host-cat-account-card');
    const bridgeCard = byId('host-cat-bridge-card');
    const usageCard = byId('host-remote-usage-card');
    const online = isHostCatRelayOnline();
    if (card) card.dataset.offline = String(!online);
    if (bridgeCard) bridgeCard.dataset.offline = String(!online);
    if (usageCard) usageCard.dataset.offline = String(!online);
    if (!card && !bridgeCard) return;
    const refreshBtn = byId<HTMLButtonElement>('host-cat-account-refresh');
    const configured = Boolean(hostCatAccountSummary?.configured || hasHostCatBuyerKey());
    if (refreshBtn) {
        refreshBtn.hidden = !online || !configured;
        refreshBtn.disabled = !online || hostCatAccountBusy || !configured;
    }
    const bound = Boolean(hostLocalCatBridgeState?.bound);
    const anyRemoteBusy = hostBindingBusy || hostRemoteQuickBindBusy || hostPrivateBridgeBusy;

    const goBindCatBtn = byId<HTMLButtonElement>('host-remote-go-bind-cat');
    if (goBindCatBtn) {
        goBindCatBtn.disabled = !online;
    }

    const quickBindBtn = byId<HTMLButtonElement>('host-remote-quick-bind');
    const quickBindReady = hasHostRemoteQuickBindCredential();
    if (quickBindBtn) {
        quickBindBtn.disabled = !online || anyRemoteBusy || bound || !quickBindReady;
        quickBindBtn.classList.toggle('is-loading', hostRemoteQuickBindBusy);
        const labelEl = quickBindBtn.querySelector('.btn-label');
        if (labelEl) {
            labelEl.textContent = hostRemoteQuickBindBusy ? '正在开启…' : '开启远程访问';
        }
    }

    const pauseBtn = byId<HTMLButtonElement>('host-remote-pause-btn');
    if (pauseBtn) {
        pauseBtn.disabled = !online || anyRemoteBusy || !bound;
    }

    const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
    if (unbindBtn) {
        if ((!online || !bound) && hostNodeUnbindArmed) disarmHostNodeUnbind();
        unbindBtn.disabled = !online || anyRemoteBusy || !bound;
        unbindBtn.title = hostNodeUnbindArmed ? '再次点击确认解绑远程访问' : '解绑远程访问并清除本机绑定';
    }

    const manualToggle = byId<HTMLButtonElement>('host-remote-manual-toggle');
    if (manualToggle) {
        manualToggle.disabled = !online || hostRemoteQuickBindBusy;
    }

    const importBtn = byId<HTMLButtonElement>('host-node-binding-import');
    const pasteBtn = byId<HTMLButtonElement>('host-node-binding-paste-btn');
    if (importBtn) {
        importBtn.disabled = !online || anyRemoteBusy;
    }
    if (pasteBtn) {
        pasteBtn.disabled = !online || anyRemoteBusy;
    }
    const confirmBtn = byId<HTMLButtonElement>('host-node-binding-confirm');
    const cancelBtn = byId<HTMLButtonElement>('host-node-binding-cancel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    if (confirmBtn) confirmBtn.disabled = !online || anyRemoteBusy || !hostBindingCandidate;
    if (cancelBtn) cancelBtn.disabled = hostBindingBusy;
    if (textarea) textarea.disabled = !online || anyRemoteBusy;
}

function closeHostBindingPanel(): void {
    disarmHostNodeUnbind();
    hostBindingMode = '';
    hostBindingCandidate = null;
    const panel = byId('host-node-binding-panel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    const fileInput = byId<HTMLInputElement>('host-node-binding-file');
    if (panel) panel.hidden = true;
    if (textarea) {
        textarea.value = '';
        textarea.hidden = true;
        textarea.removeAttribute('aria-invalid');
    }
    if (fileInput) fileInput.value = '';
    setHostBindingPreview('');
    syncHostCatAccountControlsDisabled();
}

function setHostCatRefreshButtonState(state: RefreshButtonState = 'idle'): void {
    clearTimeout(hostCatRefreshFeedbackTimer);
    hostCatRefreshFeedbackTimer = 0;
    const btn = byId<HTMLButtonElement>('host-cat-account-refresh');
    if (!btn) return;
    btn.classList.remove('is-spinning', 'is-done', 'is-error');
    const labelEl = btn.querySelector('.btn-label');
    let label = '刷新状态';
    let iconName = 'refresh';
    if (state === 'spinning') {
        btn.classList.add('is-spinning');
        label = '刷新中…';
        iconName = 'refresh';
    } else if (state === 'done') {
        btn.classList.add('is-done');
        label = '已更新';
        iconName = 'check';
        hostCatRefreshFeedbackTimer = setTimeout(() => {
            setHostCatRefreshButtonState('idle');
        }, 1800);
    } else if (state === 'error') {
        btn.classList.add('is-error');
        label = '刷新失败';
        iconName = 'refresh';
        hostCatRefreshFeedbackTimer = setTimeout(() => {
            setHostCatRefreshButtonState('idle');
        }, 2400);
    }
    if (labelEl) {
        labelEl.textContent = label;
    } else {
        const span = document.createElement('span');
        span.className = 'btn-label';
        span.textContent = label;
        btn.replaceChildren(span);
    }
    window.modelcatVisuals?.setIcon(btn, iconName);
}

function setHostCatWalletCollapsed(collapsed: boolean, emptyText = ''): void {
    const emptyEl = byId('host-cat-wallet-empty');
    const metricsEl = byId('host-cat-wallet-metrics');
    const modelStatsEl = byId('host-cat-model-stats');
    const subhint = byId('host-cat-account-subhint');
    if (emptyEl) {
        if (emptyText) emptyEl.textContent = emptyText;
        emptyEl.hidden = !collapsed;
    }
    if (metricsEl) metricsEl.hidden = Boolean(collapsed);
    if (collapsed) {
        if (modelStatsEl) modelStatsEl.hidden = true;
        if (subhint) {
            subhint.textContent = '';
            subhint.hidden = true;
        }
    }
}

function resetHostCatAccountWalletDom(balanceText = '尚未读取', subhintText = '', collapseEmpty = false): void {
    const accountNameEl = byId('host-cat-account-name');
    const balanceEl = byId('host-cat-account-balance');
    const rechargedEl = byId('host-cat-wallet-recharged');
    const usedEl = byId('host-cat-wallet-used');
    const selfFreeEl = byId('host-cat-self-free-count');
    const marketPaidEl = byId('host-cat-market-paid-count');
    const modelStatsEl = byId('host-cat-model-stats');
    const pillEl = byId('host-cat-account-fallback-pill');
    const optinLink = byId('host-cat-billing-optin-link');
    const subhint = byId('host-cat-account-subhint');
    if (accountNameEl) {
        accountNameEl.textContent = '';
        accountNameEl.hidden = true;
    }
    if (balanceEl) {
        balanceEl.textContent = balanceText;
        balanceEl.dataset.tone = 'muted';
    }
    if (rechargedEl) rechargedEl.textContent = '—';
    if (usedEl) usedEl.textContent = '—';
    if (selfFreeEl) selfFreeEl.textContent = '—';
    if (marketPaidEl) marketPaidEl.textContent = '—';
    if (modelStatsEl) modelStatsEl.hidden = true;
    if (pillEl) {
        pillEl.replaceChildren();
        pillEl.removeAttribute('title');
        delete pillEl.dataset.tooltip;
        delete pillEl.dataset.tipOpen;
        pillEl.removeAttribute('aria-label');
        pillEl.hidden = true;
    }
    if (optinLink) optinLink.hidden = true;
    if (subhint) {
        subhint.textContent = collapseEmpty ? '' : (subhintText || '');
        subhint.hidden = collapseEmpty || !subhintText;
    }
    setHostCatWalletCollapsed(collapseEmpty, subhintText || '配置 CAT API Key 后可同步可用余额与消费记录');
    updateHostCatPortalLinks();
}

function clearHostCatAccountRetry(resetCount = false): void {
    if (hostCatAccountRetryTimer) {
        clearTimeout(hostCatAccountRetryTimer);
        hostCatAccountRetryTimer = 0;
    }
    if (resetCount) {
        hostCatAccountRetryCount = 0;
    }
}

interface CachedCatSummaryEntry {
    targetKey: string;
    keyMask: string;
    gateway: string;
    summary: HostCatAccountSummary;
    syncedAt: number;
}

let lastGoodCatSummary: CachedCatSummaryEntry | null = null;
let hostCatSummaryStaleSyncedAt = 0;
let hostCatSummaryStaleReason = '';

function clearLastGoodCatSummary(): void {
    lastGoodCatSummary = null;
    hostCatSummaryStaleSyncedAt = 0;
    hostCatSummaryStaleReason = '';
}

function formatCatSyncedTimeHHMM(ts: number): string {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function resolveCurrentHostCatGateway(summary?: HostCatAccountSummary | null): string {
    return normalizeCatSummaryGateway(summary)
        || String(hostCatRelayState?.effective_gateway_url || hostCatRelayState?.gateway_url || '')
            .trim()
            .replace(/\/+$/, '')
            .toLowerCase();
}

function getValidLastGoodCatSummary(incoming?: HostCatAccountSummary | null): CachedCatSummaryEntry | null {
    if (!lastGoodCatSummary) return null;
    if (lastGoodCatSummary.targetKey !== hostCatRelayTargetKey()) return null;
    const currentKeyMask = String(hostCatRelayState?.api_key_masked || '').trim();
    if (lastGoodCatSummary.keyMask && currentKeyMask && lastGoodCatSummary.keyMask !== currentKeyMask) {
        return null;
    }
    const incomingGw = resolveCurrentHostCatGateway(incoming);
    if (lastGoodCatSummary.gateway && incomingGw && lastGoodCatSummary.gateway !== incomingGw) {
        return null;
    }
    return lastGoodCatSummary;
}

function normalizeCatSummaryGateway(summary: HostCatAccountSummary | null | undefined): string {
    const raw = typeof summary?.gateway_url === 'string' && summary.gateway_url.trim()
        ? summary.gateway_url
        : (typeof summary?.effective_gateway_url === 'string' ? summary.effective_gateway_url : '');
    return raw.trim().replace(/\/+$/, '').toLowerCase();
}

function isCatAccountAuthFailure(summary: HostCatAccountSummary | null | undefined): boolean {
    if (!summary) return false;
    if (summary.balance_auth_failed === true) return true;
    const err = typeof summary.error === 'string' ? summary.error : '';
    return /\b(401|403)\b|unauthoriz|forbidden|invalid.*key|api\s*key\s*无效|密钥无效|已停用|认证失败/i.test(err);
}

function applyCatSummarySwr(
    incoming: HostCatAccountSummary | null | undefined,
    staleError?: string,
): HostCatAccountSummary | null {
    if (incoming && !incoming.configured) {
        clearLastGoodCatSummary();
        return incoming;
    }
    if (incoming && isCatAccountAuthFailure(incoming)) {
        clearLastGoodCatSummary();
        return incoming;
    }
    if (incoming && incoming.configured && incoming.balance_ok === true) {
        lastGoodCatSummary = {
            targetKey: hostCatRelayTargetKey(),
            keyMask: String(hostCatRelayState?.api_key_masked || '').trim(),
            gateway: resolveCurrentHostCatGateway(incoming),
            summary: { ...incoming },
            syncedAt: Date.now(),
        };
        hostCatSummaryStaleSyncedAt = 0;
        hostCatSummaryStaleReason = '';
        return incoming;
    }

    const isTransientFailure = Boolean(
        (incoming && incoming.configured && !incoming.balance_ok && !isCatAccountAuthFailure(incoming))
        || (!incoming && hasHostCatBuyerKey())
    );
    if (isTransientFailure) {
        const cached = getValidLastGoodCatSummary(incoming ?? null);
        if (cached) {
            hostCatSummaryStaleSyncedAt = cached.syncedAt;
            hostCatSummaryStaleReason = (
                staleError
                || (typeof incoming?.error === 'string' ? incoming.error : '')
                || '刷新超时'
            ).trim();
            const merged: HostCatAccountSummary = {
                ...cached.summary,
                ...(incoming ? {
                    gateway_url: incoming.gateway_url || cached.summary.gateway_url,
                    effective_gateway_url: incoming.effective_gateway_url || cached.summary.effective_gateway_url,
                    local_bridge_bound: incoming.local_bridge_bound ?? cached.summary.local_bridge_bound,
                    local_bridge_paused: incoming.local_bridge_paused ?? cached.summary.local_bridge_paused,
                    local_bridge_node_id: incoming.local_bridge_node_id ?? cached.summary.local_bridge_node_id,
                    ...(incoming.preferences_ok ? {
                        preferences_ok: true,
                        allow_paid_fallback: incoming.allow_paid_fallback,
                        self_free_count: incoming.self_free_count,
                        market_paid_count: incoming.market_paid_count,
                    } : {}),
                    display_name: (typeof incoming.display_name === 'string' && incoming.display_name.trim())
                        ? incoming.display_name
                        : cached.summary.display_name,
                } : {}),
                configured: true,
                balance_ok: cached.summary.balance_ok,
                balance_usd: cached.summary.balance_usd,
                remaining_usd: cached.summary.remaining_usd,
                used_usd: cached.summary.used_usd,
                total_recharged_usd: cached.summary.total_recharged_usd,
                unlimited: cached.summary.unlimited,
                currency: cached.summary.currency || incoming?.currency,
            };
            return merged;
        }
    }

    hostCatSummaryStaleSyncedAt = 0;
    hostCatSummaryStaleReason = '';
    if (incoming && incoming.configured && incoming.preferences_ok) {
        lastGoodCatSummary = {
            targetKey: hostCatRelayTargetKey(),
            keyMask: String(hostCatRelayState?.api_key_masked || '').trim(),
            gateway: resolveCurrentHostCatGateway(incoming),
            summary: { ...incoming },
            syncedAt: Date.now(),
        };
    }
    return incoming ?? null;
}

function scheduleHostCatAccountQuietRetry(targetKey: string, loadSeq: number): void {
    clearHostCatAccountRetry(false);
    if (hostCatAccountRetryCount >= 1) return;
    if (!isHostVisible() || !isHostCatRelayOnline()) return;
    hostCatAccountRetryCount++;
    hostCatAccountRetryTimer = setTimeout(() => {
        hostCatAccountRetryTimer = 0;
        if (!isHostVisible() || !isHostCatRelayOnline()) return;
        if (hostCatRelayLoadSeq !== loadSeq || hostCatRelayTargetKey() !== targetKey) return;
        if (hostCatAccountBusy) return;
        if (hostCatAccountSummary?.balance_ok === true) return;
        void loadHostCatAccountSummary({ isQuietRetry: true });
    }, 5000);
}

function resetHostCatAccountCardOffline(): void {
    clearHostRemoteConnectPoll();
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    hostCatAccountSeq++;
    hostCatAccountSummary = null;
    hostCatAccountState = 'idle';
    hostCatAccountRefreshSpinning = false;
    hostLocalCatBridgeState = null;
    hostCatAccountBusy = false;
    hostCatAccountInFlightTargetKey = '';
    setHostCatRefreshButtonState('idle');
    hostPrivateBridgeMutationSeq++;
    hostPrivateBridgeBusy = false;
    hostRemoteQuickBindBusy = false;
    hostBindingOpSeq++;
    hostBindingBusy = false;
    hostRemoteManualOpen = false;
    closeHostBindingPanel();
    resetHostCatAccountWalletDom('工作区未启动', '启动工作区后可同步可用余额与消费记录', true);
    renderHostRemoteAccessCard();
    setHostCatAccountStatus('');
    syncHostCatAccountControlsDisabled();
    renderSidebarCatPill();
}

function createCatPillInfoIcon(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'cat-pill-info-icon');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('cx', '8');
    circle.setAttribute('cy', '8');
    circle.setAttribute('r', '6.5');
    circle.setAttribute('stroke', 'currentColor');
    circle.setAttribute('stroke-width', '1.35');
    const dot = document.createElementNS(ns, 'circle');
    dot.setAttribute('cx', '8');
    dot.setAttribute('cy', '5.1');
    dot.setAttribute('r', '.85');
    dot.setAttribute('fill', 'currentColor');
    const stem = document.createElementNS(ns, 'path');
    stem.setAttribute('d', 'M8 7.4v3.8');
    stem.setAttribute('stroke', 'currentColor');
    stem.setAttribute('stroke-width', '1.4');
    stem.setAttribute('stroke-linecap', 'round');
    svg.append(circle, dot, stem);
    return svg;
}

function renderHostCatAccountSummary(
    summary: HostCatAccountSummary | null | undefined,
    opts?: { staleError?: string },
): void {
    const effectiveSummary = applyCatSummarySwr(summary, opts?.staleError);
    hostCatAccountSummary = effectiveSummary;
    summary = effectiveSummary;
    const accountNameEl = byId('host-cat-account-name');
    const balanceEl = byId('host-cat-account-balance');
    const rechargedEl = byId('host-cat-wallet-recharged');
    const usedEl = byId('host-cat-wallet-used');
    const modelStatsEl = byId('host-cat-model-stats');
    const selfFreeEl = byId('host-cat-self-free-count');
    const marketPaidEl = byId('host-cat-market-paid-count');
    const pillEl = byId('host-cat-account-fallback-pill');
    const optinLink = byId<HTMLAnchorElement>('host-cat-billing-optin-link');
    const subhint = byId('host-cat-account-subhint');

    if (!summary) {
        if (accountNameEl) {
            accountNameEl.textContent = '';
            accountNameEl.hidden = true;
        }
        setHostCatWalletCollapsed(false);
        if (balanceEl) {
            balanceEl.textContent = '无法读取';
            balanceEl.dataset.tone = 'muted';
        }
        if (rechargedEl) rechargedEl.textContent = '—';
        if (usedEl) usedEl.textContent = '—';
        if (modelStatsEl) modelStatsEl.hidden = true;
        if (pillEl) pillEl.hidden = true;
        if (optinLink) optinLink.hidden = true;
        if (subhint) {
            subhint.textContent = hostLocalCatBridgeState
                ? '暂时无法同步 CAT 远程账户余额，本地远程访问控制仍可正常使用。'
                : '暂时无法读取 CAT 账户状态，请点击「刷新状态」重试。';
            subhint.hidden = false;
        }
        updateHostCatPortalLinks();
        renderHostRemoteAccessCard();
        syncHostCatAccountControlsDisabled();
        renderSidebarCatPill();
        return;
    }

    const currency = String(summary.currency || 'USD').trim() || 'USD';
    const gw = String(summary.gateway_url || '').trim().replace(/\/+$/, '');
    updateHostCatPortalLinks((hostCatRelayDirty ? byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() : '') || gw);

    if (!summary.configured) {
        if (accountNameEl) {
            accountNameEl.textContent = '';
            accountNameEl.hidden = true;
        }
        setHostCatWalletCollapsed(true, '配置 CAT API Key 后可同步可用余额与消费记录');
        if (pillEl) {
            pillEl.replaceChildren();
            pillEl.removeAttribute('title');
            delete pillEl.dataset.tooltip;
            delete pillEl.dataset.tipOpen;
            pillEl.removeAttribute('aria-label');
            pillEl.hidden = true;
        }
        if (optinLink) optinLink.hidden = true;
        renderHostLocalCatBridgeState(summary);
        renderSidebarCatPill();
        return;
    }

    setHostCatWalletCollapsed(false);

    if (summary.balance_ok || summary.preferences_ok) {
        const saveStatusEl = byId('host-cat-relay-save-status');
        if (saveStatusEl && (saveStatusEl.dataset.tone === 'error' || saveStatusEl.classList.contains('is-error'))) {
            setHostCatRelaySaveStatus('');
        }
    }

    if (accountNameEl) {
        const cleanDisplayName = typeof summary.display_name === 'string' ? summary.display_name.trim() : '';
        accountNameEl.textContent = cleanDisplayName;
        accountNameEl.hidden = !cleanDisplayName;
        if (cleanDisplayName) {
            accountNameEl.title = 'CAT 账号：' + cleanDisplayName;
        } else {
            accountNameEl.removeAttribute('title');
        }
    }

    if (balanceEl) {
        if (summary.balance_ok) {
            const eff = resolveEffectiveCatBalance(summary);
            if (eff !== null) {
                balanceEl.textContent = formatHostCatBalanceAmount(eff, currency);
                balanceEl.dataset.tone = '';
            } else if (summary.unlimited) {
                balanceEl.textContent = '不限额';
                balanceEl.dataset.tone = '';
            } else {
                balanceEl.textContent = '暂不可用';
                balanceEl.dataset.tone = 'muted';
            }
        } else {
            balanceEl.textContent = '查询失败';
            balanceEl.dataset.tone = 'muted';
        }
    }
    if (rechargedEl) {
        rechargedEl.textContent = typeof summary.total_recharged_usd === 'number' && Number.isFinite(summary.total_recharged_usd)
            ? formatHostCatBalanceAmount(summary.total_recharged_usd, currency)
            : '—';
    }
    if (usedEl) {
        usedEl.textContent = typeof summary.used_usd === 'number' && Number.isFinite(summary.used_usd)
            ? formatHostCatBalanceAmount(summary.used_usd, currency)
            : '—';
    }

    if (pillEl) {
        if (summary.preferences_ok && summary.allow_paid_fallback === false) {
            const tip = '仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）';
            pillEl.replaceChildren(document.createTextNode('未开启计费'), createCatPillInfoIcon());
            pillEl.removeAttribute('title');
            pillEl.dataset.tooltip = tip;
            pillEl.setAttribute('aria-label', '未开启计费：' + tip);
            pillEl.dataset.tone = 'ok';
            pillEl.hidden = false;
            if (optinLink) {
                optinLink.href = resolveHostCatProfileUrl(gw);
                optinLink.hidden = false;
            }
        } else if (summary.preferences_ok && summary.allow_paid_fallback === true) {
            const tip = 'CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）';
            pillEl.replaceChildren(document.createTextNode('按量计费中'), createCatPillInfoIcon());
            pillEl.removeAttribute('title');
            pillEl.dataset.tooltip = tip;
            pillEl.setAttribute('aria-label', '按量计费中：' + tip);
            pillEl.dataset.tone = 'info';
            pillEl.hidden = false;
            if (optinLink) optinLink.hidden = true;
        } else {
            pillEl.replaceChildren();
            pillEl.removeAttribute('title');
            delete pillEl.dataset.tooltip;
            delete pillEl.dataset.tipOpen;
            pillEl.removeAttribute('aria-label');
            pillEl.hidden = true;
            if (optinLink) optinLink.hidden = true;
        }
    }

    if (modelStatsEl) {
        modelStatsEl.hidden = false;
        if (selfFreeEl) {
            selfFreeEl.textContent = summary.preferences_ok && Number.isFinite(summary.self_free_count)
                ? String(summary.self_free_count)
                : '—';
        }
        if (marketPaidEl) {
            marketPaidEl.textContent = summary.preferences_ok && Number.isFinite(summary.market_paid_count)
                ? String(summary.market_paid_count)
                : '—';
        }
    }

    if (subhint) {
        const balanceUsd = typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
            ? summary.balance_usd
            : null;
        const remainingUsd = typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
            ? summary.remaining_usd
            : null;
        const summaryErr = typeof summary.error === 'string' ? summary.error.trim() : '';
        if (hostCatSummaryStaleSyncedAt > 0 && summary.balance_ok) {
            const reason = hostCatSummaryStaleReason || '刷新超时';
            subhint.textContent = `上次同步于 ${formatCatSyncedTimeHHMM(hostCatSummaryStaleSyncedAt)}，刚才刷新失败（${reason}），可点击「刷新状态」重试`;
            subhint.dataset.stale = 'true';
            subhint.hidden = false;
        } else if (!summary.balance_ok && summaryErr) {
            delete subhint.dataset.stale;
            subhint.textContent = summaryErr;
            subhint.hidden = false;
        } else if (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 0.005) {
            delete subhint.dataset.stale;
            subhint.textContent = '账户余额 ' + formatHostCatBalanceAmount(balanceUsd, currency) + '，当前 CAT API Key 限额 ' + formatHostCatBalanceAmount(remainingUsd, currency);
            subhint.hidden = false;
        } else {
            delete subhint.dataset.stale;
            subhint.textContent = '';
            subhint.hidden = true;
        }
    }

    renderHostLocalCatBridgeState(summary);
    renderSidebarCatPill();
}

async function loadHostCatAccountSummary({
    feedback = false,
    isQuietRetry = false,
}: {
    feedback?: boolean;
    isQuietRetry?: boolean;
} = {}): Promise<HostCatAccountSummary | null> {
    if (!isHostCatRelayOnline()) return null;
    const targetKey = hostCatRelayTargetKey();
    if (!feedback && !isQuietRetry && hostCatAccountBusy && hostCatAccountInFlightTargetKey === targetKey) {
        return hostCatAccountSummary;
    }
    clearHostCatAccountRetry(feedback);
    const seq = ++hostCatAccountSeq;
    const loadSeq = hostCatRelayLoadSeq;
    const hadValidBalance = Boolean(hostCatAccountSummary?.configured && hostCatAccountSummary?.balance_ok === true);
    hostCatAccountBusy = true;
    hostCatAccountInFlightTargetKey = targetKey;
    hostCatAccountState = 'loading';
    if (feedback) {
        hostCatAccountRefreshSpinning = true;
        setHostCatRefreshButtonState('spinning');
    }
    syncHostCatAccountControlsDisabled();
    renderSidebarCatPill();
    let outcome: RefreshButtonState = 'idle';
    try {
        const res = await invoke<HostCatAccountSummary>('host_cat_account_summary', {});
        if (seq !== hostCatAccountSeq || loadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
            return null;
        }
        hostCatAccountState = res ? 'ready' : 'error';
        renderHostCatAccountSummary(res);
        if (res?.configured && res.balance_ok === true) {
            clearHostCatAccountRetry(true);
        } else if (
            res?.configured
            && res.balance_ok !== true
            && !hadValidBalance
            && hostCatAccountSummary?.balance_ok !== true
            && !isQuietRetry
            && !isCatAccountAuthFailure(res)
        ) {
            scheduleHostCatAccountQuietRetry(targetKey, loadSeq);
        } else {
            clearHostCatAccountRetry(false);
        }
        outcome = (!res || (res.configured && res.balance_ok === false)) ? 'error' : 'done';
        return hostCatAccountSummary ?? res;
    } catch (error) {
        if (seq !== hostCatAccountSeq) return null;
        clearHostCatAccountRetry(false);
        const errText = error instanceof Error ? error.message : String(error || '刷新超时');
        const cached = hasHostCatBuyerKey() ? getValidLastGoodCatSummary(null) : null;
        if (cached) {
            hostCatAccountState = 'ready';
            renderHostCatAccountSummary(null, { staleError: errText });
            setHostCatAccountStatus('');
            outcome = 'error';
            return hostCatAccountSummary;
        }
        hostCatAccountState = 'error';
        renderHostCatAccountSummary(null);
        setHostCatAccountStatus('读取 CAT 账户摘要失败：' + errText, 'error');
        outcome = 'error';
        return null;
    } finally {
        if (seq === hostCatAccountSeq) {
            hostCatAccountBusy = false;
            hostCatAccountInFlightTargetKey = '';
            syncHostCatAccountControlsDisabled();
            renderSidebarCatPill();
            if (feedback || hostCatAccountRefreshSpinning) {
                hostCatAccountRefreshSpinning = false;
                setHostCatRefreshButtonState(outcome);
            }
        }
    }
}

byId('host-cat-account-refresh')?.addEventListener('click', () => {
    if (!isHostCatRelayOnline() || hostCatAccountBusy) return;
    clearHostCatAccountRetry(true);
    setHostCatAccountStatus('');
    void loadHostCatAccountSummary({ feedback: true });
});

byId('host-remote-go-bind-cat')?.addEventListener('click', event => {
    rememberOrigin(hostOrigin(event.currentTarget as HTMLElement | null));
    void openPage('settings', true, undefined, { section: 'cat-relay' });
});

byId('host-remote-open-models')?.addEventListener('click', () => {
    void openPage('models', true);
});

byId('host-remote-quick-bind')?.addEventListener('click', async () => {
    if (!isHostCatRelayOnline() || hostRemoteQuickBindBusy || hostBindingBusy || hostPrivateBridgeBusy || hostLocalCatBridgeState?.bound) {
        return;
    }
    const targetKey = hostCatRelayTargetKey();
    const opSeq = ++hostBindingOpSeq;
    hostRemoteQuickBindBusy = true;
    closeHostBindingPanel();
    setHostCatAccountStatus('');
    syncHostCatAccountControlsDisabled();
    try {
        const res = await invoke<HostBridgeQuickBindResponse>('host_bridge_quick_bind', {});
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq || !isHostCatRelayOnline()) {
            return;
        }
        hostRemoteManualOpen = false;
        hostLocalCatBridgeState = {
            bound: true,
            bound_node_id: res?.node_id || null,
            bound_node_name: res?.node_name || null,
            bound_gateway_url: res?.gateway_url || hostCatAccountSummary?.gateway_url || null,
            runtime_connection: 'connecting',
            private_bridge_paused: false,
            private_bridge_enabled_count: hostLocalCatBridgeState?.private_bridge_enabled_count || 0,
            private_bridge_model_count: hostLocalCatBridgeState?.private_bridge_model_count || 0,
            private_bridge_sample_model: hostLocalCatBridgeState?.private_bridge_sample_model || null,
            private_bridge_sample_wire: hostLocalCatBridgeState?.private_bridge_sample_wire || null,
        };
        renderHostRemoteAccessCard();
        setHostCatAccountStatus(res?.reused ? '✓ 已重新连接远程访问' : '✓ 已开启远程访问', 'ok');
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
        await loadHostCatRelaySettings(true);
        scheduleHostRemoteConnectPoll(1200);
    } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq) return;
        const msg = String(error || '').trim();
        setHostCatAccountStatus(msg || '开启远程访问失败，请检查网络或 CAT 账号配置后重试', 'error');
    } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === hostBindingOpSeq) {
            hostRemoteQuickBindBusy = false;
            syncHostCatAccountControlsDisabled();
        }
    }
});

byId('host-remote-pause-btn')?.addEventListener('click', async () => {
    if (!isHostCatRelayOnline() || hostPrivateBridgeBusy || hostBindingBusy || hostRemoteQuickBindBusy || !hostLocalCatBridgeState?.bound) {
        return;
    }
    disarmHostNodeUnbind();
    const nextPaused = !hostLocalCatBridgeState.private_bridge_paused;
    const targetKey = hostCatRelayTargetKey();
    const mutationSeq = ++hostPrivateBridgeMutationSeq;
    hostPrivateBridgeBusy = true;
    syncHostCatAccountControlsDisabled();
    setHostCatAccountStatus(nextPaused ? '正在暂停远程访问…' : '正在恢复远程访问…');
    try {
        await invoke<void>('host_private_bridge_pause', { paused: nextPaused });
        if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== hostPrivateBridgeMutationSeq || !isHostCatRelayOnline()) {
            return;
        }
        if (hostLocalCatBridgeState) {
            renderHostLocalCatBridgeState({ ...hostLocalCatBridgeState, private_bridge_paused: nextPaused });
        }
        if (hostCatAccountSummary) {
            hostCatAccountSummary = { ...hostCatAccountSummary, private_bridge_paused: nextPaused };
            renderHostCatAccountSummary(hostCatAccountSummary);
        }
        setHostCatAccountStatus(nextPaused ? '✓ 已暂停远程访问' : '✓ 已恢复远程访问', 'ok');
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'bridge' });
        void loadHostCatAccountSummary();
    } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== hostPrivateBridgeMutationSeq) return;
        setHostCatAccountStatus('切换远程访问状态失败：' + String(error), 'error');
        void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
            .then(cfg => {
                if (hostCatRelayTargetKey() === targetKey && mutationSeq === hostPrivateBridgeMutationSeq && isHostCatRelayOnline()) {
                    renderHostLocalCatBridgeState(cfg);
                }
            })
            .catch(() => {});
        void loadHostCatAccountSummary();
    } finally {
        if (hostCatRelayTargetKey() === targetKey && mutationSeq === hostPrivateBridgeMutationSeq) {
            hostPrivateBridgeBusy = false;
            syncHostCatAccountControlsDisabled();
        }
    }
});

byId('host-remote-manual-toggle')?.addEventListener('click', () => {
    if (!isHostCatRelayOnline() || hostRemoteQuickBindBusy) return;
    disarmHostNodeUnbind();
    hostRemoteManualOpen = !hostRemoteManualOpen;
    if (!hostRemoteManualOpen) {
        closeHostBindingPanel();
    }
    renderHostRemoteAccessCard();
    syncHostCatAccountControlsDisabled();
});

async function copyHostRemoteCode(
    btn: HTMLButtonElement | null,
    codeId: string,
    getTimer: () => number,
    setTimer: (id: number) => void
): Promise<void> {
    const text = byId(codeId)?.textContent?.trim() || '';
    if (!btn || !text || !navigator.clipboard?.writeText) return;
    try {
        await navigator.clipboard.writeText(text);
        clearTimeout(getTimer());
        window.modelcatVisuals?.setIcon(btn, 'check');
        btn.dataset.copied = 'true';
        btn.title = '已复制';
        setTimer(setTimeout(() => {
            window.modelcatVisuals?.setIcon(btn, 'copy');
            delete btn.dataset.copied;
            btn.title = '复制';
        }, 1500));
    } catch {
        // Ignore clipboard denial
    }
}

byId('host-remote-endpoint-copy')?.addEventListener('click', event => {
    void copyHostRemoteCode(
        event.currentTarget as HTMLButtonElement | null,
        'host-remote-endpoint-code',
        () => hostRemoteEndpointCopyTimer,
        id => { hostRemoteEndpointCopyTimer = id; }
    );
});

byId('host-remote-sample-model-copy')?.addEventListener('click', event => {
    void copyHostRemoteCode(
        event.currentTarget as HTMLButtonElement | null,
        'host-remote-sample-model-code',
        () => hostRemoteSampleCopyTimer,
        id => { hostRemoteSampleCopyTimer = id; }
    );
});

byId('host-node-binding-import')?.addEventListener('click', () => {
    if (!isHostCatRelayOnline() || hostBindingBusy) return;
    disarmHostNodeUnbind();
    byId<HTMLInputElement>('host-node-binding-file')?.click();
});

byId('host-node-binding-file')?.addEventListener('change', async event => {
    const input = event.currentTarget as HTMLInputElement | null;
    const file = input?.files?.[0];
    if (!input || !file) return;
    const targetKey = hostCatRelayTargetKey();
    const loadSeq = hostCatRelayLoadSeq;
    hostBindingMode = 'file';
    hostBindingCandidate = null;
    const panel = byId('host-node-binding-panel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    if (panel) panel.hidden = false;
    if (textarea) {
        textarea.hidden = true;
        textarea.value = '';
    }
    setHostBindingPreview('正在读取 ' + file.name + '…');
    syncHostCatAccountControlsDisabled();
    try {
        const text = await file.text();
        if (input.files?.[0] !== file || hostCatRelayTargetKey() !== targetKey || loadSeq !== hostCatRelayLoadSeq) return;
        const parsed = parseBindingCertificateJson(text);
        if (parsed.ok) {
            hostBindingCandidate = parsed.data;
            const warn = hostBindingRebindWarning(parsed.data, hostLocalCatBridgeState);
            setHostBindingPreview(
                '待绑定文件：' + file.name + '（' + parsed.preview + '）' + (warn ? '；' + warn : ''),
                warn ? 'warn' : 'ok'
            );
        } else {
            setHostBindingPreview(parsed.error || '文件格式有误，请重新选择节点绑定 JSON。', 'error');
        }
    } catch {
        if (hostCatRelayTargetKey() !== targetKey || loadSeq !== hostCatRelayLoadSeq) return;
        setHostBindingPreview('无法读取绑定文件，请重试。', 'error');
    }
    syncHostCatAccountControlsDisabled();
});

byId('host-node-binding-paste-btn')?.addEventListener('click', () => {
    if (!isHostCatRelayOnline() || hostBindingBusy) return;
    disarmHostNodeUnbind();
    const panel = byId('host-node-binding-panel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    if (!panel || !textarea) return;
    if (!panel.hidden && hostBindingMode === 'paste') {
        closeHostBindingPanel();
        return;
    }
    hostBindingMode = 'paste';
    hostBindingCandidate = null;
    const fileInput = byId<HTMLInputElement>('host-node-binding-file');
    if (fileInput) fileInput.value = '';
    panel.hidden = false;
    textarea.hidden = false;
    textarea.value = '';
    textarea.removeAttribute('aria-invalid');
    setHostBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON，校验通过后点击「确认绑定」。');
    syncHostCatAccountControlsDisabled();
    textarea.focus();
});

byId('host-node-binding-textarea')?.addEventListener('input', event => {
    const textarea = event.currentTarget as HTMLTextAreaElement | null;
    if (!textarea) return;
    const parsed = parseBindingCertificateJson(textarea.value);
    if (parsed.ok) {
        hostBindingCandidate = parsed.data;
        textarea.removeAttribute('aria-invalid');
        const warn = hostBindingRebindWarning(parsed.data, hostLocalCatBridgeState);
        setHostBindingPreview(
            '校验通过：' + parsed.preview + (warn ? '；' + warn : ''),
            warn ? 'warn' : 'ok'
        );
    } else if (parsed.empty) {
        hostBindingCandidate = null;
        textarea.removeAttribute('aria-invalid');
        setHostBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON。');
    } else {
        hostBindingCandidate = null;
        textarea.setAttribute('aria-invalid', 'true');
        setHostBindingPreview(parsed.error, 'error');
    }
    syncHostCatAccountControlsDisabled();
});

byId('host-node-binding-cancel')?.addEventListener('click', () => {
    closeHostBindingPanel();
});

byId('host-node-binding-confirm')?.addEventListener('click', async () => {
    if (!hostBindingCandidate || hostBindingBusy || !isHostCatRelayOnline()) return;
    const targetKey = hostCatRelayTargetKey();
    const opSeq = ++hostBindingOpSeq;
    hostBindingBusy = true;
    setHostBindingPreview('正在绑定节点…');
    syncHostCatAccountControlsDisabled();
    try {
        await invoke<void>('host_bind_node', { binding: hostBindingCandidate });
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq || !isHostCatRelayOnline()) {
            return;
        }
        closeHostBindingPanel();
        hostRemoteManualOpen = false;
        setHostCatAccountStatus('✓ 节点绑定已更新', 'ok');
        clearLastGoodCatSummary();
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
        await loadHostCatRelaySettings(true);
        scheduleHostRemoteConnectPoll(1200);
    } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq) return;
        const msg = String(error || '');
        setHostBindingPreview(
            (msg.includes('drain active requests') || msg.includes('等待当前请求完成'))
                ? '请等待当前进行中的请求完成后再重新绑定。'
                : ('绑定失败：' + (msg || '请核对绑定配置后重试。')),
            'error'
        );
    } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === hostBindingOpSeq) {
            hostBindingBusy = false;
            syncHostCatAccountControlsDisabled();
        }
    }
});

byId('host-node-binding-unbind')?.addEventListener('click', async () => {
    if (!isHostCatRelayOnline() || hostBindingBusy || hostRemoteQuickBindBusy || hostPrivateBridgeBusy || !hostLocalCatBridgeState?.bound) return;
    const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
    const hint = byId('host-node-binding-unbind-hint');
    if (!hostNodeUnbindArmed) {
        closeHostBindingPanel();
        hostNodeUnbindArmed = true;
        if (unbindBtn) {
            unbindBtn.dataset.armed = 'true';
            unbindBtn.textContent = '再次点击确认解绑';
        }
        const configCount = Array.isArray(hostWorkspaceConfig?.connections)
            ? hostWorkspaceConfig.connections.filter(c => c?.private_bridge_enabled).length
            : 0;
        const bridgeCount = Math.max(Number(hostLocalCatBridgeState?.private_bridge_enabled_count || 0), configCount);
        if (hint) {
            hint.textContent = bridgeCount > 0
                ? ('解绑将关闭远程访问，并取消 ' + bridgeCount + ' 个模型来源的映射。')
                : '解绑将关闭远程访问，并取消已保存的模型来源映射。';
            hint.dataset.tone = 'warn';
            hint.hidden = false;
        }
        clearTimeout(hostNodeUnbindTimer);
        hostNodeUnbindTimer = setTimeout(() => {
            disarmHostNodeUnbind();
            syncHostCatAccountControlsDisabled();
        }, 6000);
        syncHostCatAccountControlsDisabled();
        return;
    }

    const targetKey = hostCatRelayTargetKey();
    const opSeq = ++hostBindingOpSeq;
    disarmHostNodeUnbind();
    clearHostRemoteConnectPoll();
    hostBindingBusy = true;
    setHostCatAccountStatus('正在解绑远程访问…');
    syncHostCatAccountControlsDisabled();
    try {
        await invoke<void>('host_node_unbind');
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq || !isHostCatRelayOnline()) {
            return;
        }
        hostRemoteManualOpen = false;
        hostLocalCatBridgeState = {
            bound: false,
            bound_node_id: null,
            bound_node_name: null,
            bound_gateway_url: null,
            runtime_connection: 'unbound',
            private_bridge_paused: Boolean(hostLocalCatBridgeState?.private_bridge_paused),
            private_bridge_enabled_count: 0,
            private_bridge_model_count: 0,
            private_bridge_sample_model: null,
            private_bridge_sample_wire: null,
        };
        renderHostLocalCatBridgeState(hostLocalCatBridgeState);
        setHostCatAccountStatus('✓ 已解绑远程访问', 'ok');
        clearLastGoodCatSummary();
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
        await loadHostCatRelaySettings(true);
    } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== hostBindingOpSeq) return;
        const msg = String(error || '');
        setHostCatAccountStatus(
            (msg.includes('drain active requests') || msg.includes('等待当前请求完成'))
                ? '请等待当前进行中的请求完成后再解绑远程访问。'
                : ('解绑失败：' + (msg || '请稍后重试')),
            'error'
        );
    } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === hostBindingOpSeq) {
            hostBindingBusy = false;
            syncHostCatAccountControlsDisabled();
        }
    }
});

// =========================================================================
// UNIFIED SETTINGS: DEFAULT UPSTREAM PROXY, CONCURRENCY & RAW JSON EDITOR
// =========================================================================
let hostWorkspaceConfig: HostWorkspaceConfig | null = null;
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

function setInlineSettingsStatus(id: string, text: string, tone = ''): void {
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
    if (!hostWorkspaceConfig) return false;
    const current = currentHostProxyValue();
    const saved = normalizedHostProxyValue(hostWorkspaceConfig.upstream_proxy);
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
    const saved = Number(hostWorkspaceConfig?.concurrency ?? 2);
    return { ok: true, dirty: num !== saved, value: num, error: '' };
}

function isHostConcurrencyDirty(): boolean {
    if (!hostWorkspaceConfig) return false;
    const check = validateHostConcurrencyInput();
    return check.ok && check.dirty;
}

function setHostProxySaveButtonDone(done: boolean): void {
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
    const readyToEdit = online && Boolean(hostWorkspaceConfig);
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

function renderHostWorkspaceConfig(cfg: HostWorkspaceConfig | null | undefined, forceReset = false): void {
    if (!cfg || typeof cfg !== 'object') return;
    hostWorkspaceConfig = cfg;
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

async function loadHostWorkspaceConfig(force = false): Promise<HostWorkspaceConfig | null> {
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

function syncHostWorkspaceConfigPanel(forceLoad = false): void {
    const online = isHostCatRelayOnline();
    const jsonOpenBtn = byId<HTMLButtonElement>('host-open-config-json');
    if (jsonOpenBtn) jsonOpenBtn.disabled = !online;
    if (!online) {
        hostWorkspaceConfigLoadSeq++;
        hostWorkspaceConfigLoading = false;
        hostWorkspaceConfigWasOnline = false;
        hostWorkspaceConfigLoaded = false;
        hostWorkspaceConfig = null;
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
    if (page === 'settings' && (forceLoad || !hostWorkspaceConfigLoaded) && !hostWorkspaceConfigLoading) {
        void loadHostWorkspaceConfig(forceLoad);
    }
}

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
        const latest = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => hostWorkspaceConfig);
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
        const latest = await invoke<HostWorkspaceConfig>('host_workspace_config_get').catch(() => hostWorkspaceConfig);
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

function validateHostConfigJson(): HostWorkspaceConfig | null {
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

let hostConfigEditorSeq = 0;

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
        hostWorkspaceConfig = cfg;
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
            hostWorkspaceConfig = current;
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
        hostWorkspaceConfig = fresh;
        hostWorkspaceConfigLoaded = true;
        hostProxyDirty = false;
        setHostProxySaveButtonDone(false);
        hostConcurrencyDirty = false;
        hostCatRelayDirty = false;
        hostCatRelayLoaded = false;
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        renderHostWorkspaceConfig(fresh, true);
        void loadHostCatRelaySettings(true);
        if (guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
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

function handleRetiredHostHash(): void {
    const rawHash = (location.hash || '').replace(/^#/, '').trim().toLowerCase();
    if (!rawHash || rawHash.startsWith('token=')) return;
    if (['seller', 'billing', 'earnings'].includes(rawHash)) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('overview', false);
        return;
    }
    if (['settings#network', 'network', 'bridge', 'binding', 'cat-account'].includes(rawHash)) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('remote', false);
        return;
    }
    if (rawHash === 'proxy') {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('settings', false, undefined, { section: 'proxy' });
        return;
    }
    const resolved = navigation.pageFor(rawHash);
    if (resolved) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage(resolved.id, false);
    }
}
window.addEventListener('hashchange', handleRetiredHostHash);
window.addEventListener('online', updateConnectivity);
window.addEventListener('offline', updateConnectivity);

let hostUpdateReport: HostUpdateReport | null = null;
let hostUpdateChecking = false;
let hostUpdateApplying = false;
let hostUpdateConfirming = false;
let hostUpdateAppliedVersion: string | null = null;
let hostPassiveUpdateChecked = false;

function formatVersionLabel(ver: unknown): string {
    const clean = String(ver || '').trim();
    if (!clean) return '未知版本';
    return clean.startsWith('v') || clean.startsWith('V') ? clean : ('v' + clean);
}

function setHostUpdateBadge(visible: boolean): void {
    const navBtn = document.querySelector<HTMLElement>('.sidebar-entry[data-nav-id="settings"]');
    const updateTabBtn = document.querySelector<HTMLElement>('#settings-tabs [data-settings-tab="update"]');
    for (const el of [navBtn, updateTabBtn]) {
        if (!el) continue;
        if (visible) el.dataset.updateBadge = 'true';
        else delete el.dataset.updateBadge;
    }
    if (navBtn) {
        const dot = navBtn.querySelector<HTMLElement>('.sidebar-update-dot');
        if (dot) dot.hidden = !visible;
        const label = visible ? '设置（有新版本可用）' : '设置';
        navBtn.title = label;
        navBtn.setAttribute('aria-label', label);
    }
}

function appendReleaseInlineCode(parent: Node & ParentNode, text: string): void {
    const source = String(text || '');
    const codeRe = /`([^`]+)`/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = codeRe.exec(source)) !== null) {
        if (match.index > cursor) {
            parent.append(document.createTextNode(source.slice(cursor, match.index)));
        }
        const code = document.createElement('code');
        code.textContent = match[1];
        parent.append(code);
        cursor = codeRe.lastIndex;
    }
    if (cursor < source.length) {
        parent.append(document.createTextNode(source.slice(cursor)));
    }
}

function appendReleaseInlineMarkdown(parent: Node & ParentNode, text: string): void {
    const source = String(text || '');
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(source)) !== null) {
        if (match.index > cursor) {
            parent.append(document.createTextNode(source.slice(cursor, match.index)));
        }
        const token = match[0];
        if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
            const strong = document.createElement('strong');
            appendReleaseInlineCode(strong, token.slice(2, -2));
            parent.append(strong);
        } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
            const code = document.createElement('code');
            code.textContent = token.slice(1, -1);
            parent.append(code);
        } else {
            parent.append(document.createTextNode(token));
        }
        cursor = tokenRe.lastIndex;
    }
    if (cursor < source.length) {
        parent.append(document.createTextNode(source.slice(cursor)));
    }
}

function renderReleaseNotes(el: HTMLElement | null, rawText: string | null | undefined): void {
    if (!el) return;
    el.replaceChildren();
    const cleaned = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!cleaned) return;

    const fragment = document.createDocumentFragment();
    let currentList: HTMLUListElement | null = null;
    const flushList = (): void => {
        if (currentList) {
            fragment.append(currentList);
            currentList = null;
        }
    };

    for (const rawLine of cleaned.split('\n')) {
        const line = rawLine.trim();
        if (!line) {
            flushList();
            continue;
        }
        if (/^#\s+ModelCat\s+updates\b/i.test(line)) {
            flushList();
            continue;
        }
        const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
        if (headingMatch) {
            flushList();
            const heading = document.createElement('h3');
            heading.className = 'update-notes-heading';
            heading.textContent = headingMatch[1].trim();
            fragment.append(heading);
            continue;
        }
        const itemMatch = line.match(/^[-*•]\s+(.+)$/);
        if (itemMatch) {
            if (!currentList) {
                currentList = document.createElement('ul');
                currentList.className = 'update-notes-list';
            }
            const li = document.createElement('li');
            appendReleaseInlineMarkdown(li, itemMatch[1].trim());
            currentList.append(li);
            continue;
        }
        flushList();
        const p = document.createElement('p');
        p.className = 'update-notes-paragraph';
        appendReleaseInlineMarkdown(p, line);
        fragment.append(p);
    }
    flushList();
    el.append(fragment);
}

function resetHostUpdateConfirm(): void {
    hostUpdateConfirming = false;
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const cancelBtn = byId<HTMLButtonElement>('apply-update-cancel');
    const confirmNote = byId('apply-update-confirm-note');
    if (applyBtn) {
        applyBtn.dataset.confirming = 'false';
        applyBtn.textContent = '立即更新';
    }
    if (cancelBtn) cancelBtn.hidden = true;
    if (confirmNote) {
        confirmNote.textContent = '';
        confirmNote.hidden = true;
    }
}

function renderHostUpdateReport(report: HostUpdateReport | null): void {
    hostUpdateReport = report;
    const pill = byId('update-version-pill');
    const statusLine = byId('update-status');
    const availBox = byId('update-available');
    const latestBadge = byId('update-latest-badge');
    const notesBox = byId('update-notes');
    const reasonEl = byId('update-reason');
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const checkBtn = byId<HTMLButtonElement>('check-update-btn');

    if (pill && report?.current_version) {
        pill.textContent = formatVersionLabel(report.current_version);
    }

    if (checkBtn) checkBtn.disabled = hostUpdateChecking || hostUpdateApplying;

    if (!report) return;

    if (report.error) {
        setHostUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = String(report.error);
            statusLine.dataset.tone = 'error';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
        return;
    }

    if (hostUpdateAppliedVersion && report.latest_version === hostUpdateAppliedVersion) {
        setHostUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = '已更新至 ' + formatVersionLabel(hostUpdateAppliedVersion) + '，重启应用后生效。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        if (applyBtn) applyBtn.disabled = true;
        resetHostUpdateConfirm();
        return;
    }

    setHostUpdateBadge(Boolean(report.update_available));

    if (report.update_available && report.latest_version) {
        const latestLabel = formatVersionLabel(report.latest_version);
        if (statusLine) {
            statusLine.textContent = '发现官方签名新版本 ' + latestLabel + '，校验通过后可自动替换安装。';
            statusLine.dataset.tone = 'warn';
        }
        if (latestBadge) latestBadge.textContent = latestLabel;
        if (notesBox) renderReleaseNotes(notesBox, report.notes);
        if (availBox) availBox.hidden = false;

        const canApply = report.can_apply === true;
        if (reasonEl) {
            if (!canApply && report.cannot_apply_reason) {
                reasonEl.textContent = String(report.cannot_apply_reason);
                reasonEl.hidden = false;
            } else {
                reasonEl.textContent = '';
                reasonEl.hidden = true;
            }
        }
        if (applyBtn) {
            applyBtn.disabled = hostUpdateApplying || hostUpdateChecking || !canApply;
            if (!hostUpdateConfirming) {
                applyBtn.dataset.confirming = 'false';
                applyBtn.textContent = '立即更新';
            }
        }
    } else if (report.platform_supported === false) {
        if (statusLine) {
            statusLine.textContent = '当前平台（' + String(report.target || '未知') + '）暂未发布更新包。';
            statusLine.dataset.tone = 'warn';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
    } else {
        if (statusLine) {
            statusLine.textContent = '当前已是最新版本（' + formatVersionLabel(report.current_version) + '）。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
    }
}

async function loadHostUpdateStatus(force = false): Promise<void> {
    if (!window.__TAURI__?.core?.invoke || hostUpdateChecking || hostUpdateApplying) return;
    if (!force && hostUpdateReport && !hostUpdateReport.error) {
        renderHostUpdateReport(hostUpdateReport);
        return;
    }
    hostUpdateChecking = true;
    resetHostUpdateConfirm();
    const checkBtn = byId<HTMLButtonElement>('check-update-btn');
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const statusLine = byId('update-status');
    if (checkBtn) checkBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    if (statusLine && (force || !hostUpdateReport)) {
        statusLine.textContent = '正在检查更新…';
        delete statusLine.dataset.tone;
    }
    let succeeded = false;
    try {
        const report = await invoke<HostUpdateReport>('host_update_check', { force: Boolean(force) });
        succeeded = true;
        if (hostUpdateAppliedVersion && report?.latest_version && report.latest_version !== hostUpdateAppliedVersion) {
            hostUpdateAppliedVersion = null;
        }
        hostUpdateChecking = false;
        renderHostUpdateReport(report);
    } catch (error) {
        if (statusLine) {
            statusLine.textContent = '检查更新失败：' + String(error);
            statusLine.dataset.tone = 'error';
        }
    } finally {
        hostUpdateChecking = false;
        if (checkBtn) checkBtn.disabled = hostUpdateApplying;
        if (!succeeded && applyBtn) {
            applyBtn.disabled = hostUpdateApplying || !hostUpdateReport?.can_apply || Boolean(hostUpdateAppliedVersion);
        }
    }
}

byId('check-update-btn')?.addEventListener('click', () => {
    void loadHostUpdateStatus(true);
});

byId('apply-update-cancel')?.addEventListener('click', () => {
    resetHostUpdateConfirm();
});

byId('apply-update-btn')?.addEventListener('click', async () => {
    if (hostUpdateApplying || hostUpdateChecking || hostUpdateAppliedVersion || !hostUpdateReport?.update_available || !hostUpdateReport?.can_apply) {
        return;
    }
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const cancelBtn = byId<HTMLButtonElement>('apply-update-cancel');
    const confirmNote = byId('apply-update-confirm-note');
    const checkBtn = byId<HTMLButtonElement>('check-update-btn');
    const statusLine = byId('update-status');
    const latestLabel = formatVersionLabel(hostUpdateReport.latest_version);
    const isMacApp = hostUpdateReport.install_kind === 'macos-app';

    if (!hostUpdateConfirming) {
        hostUpdateConfirming = true;
        if (cancelBtn) cancelBtn.hidden = false;
        if (applyBtn) {
            applyBtn.dataset.confirming = 'true';
            applyBtn.textContent = isMacApp ? '确认更新并重启' : '确认更新';
        }
        if (confirmNote) {
            confirmNote.textContent = isMacApp
                ? ('安装 ' + latestLabel + ' 后将自动重启 ModelCat')
                : ('将下载校验并安装 ' + latestLabel);
            confirmNote.hidden = false;
        }
        return;
    }

    hostUpdateApplying = true;
    hostUpdateConfirming = false;
    if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.dataset.confirming = 'false';
        applyBtn.textContent = '正在下载并安装…';
    }
    if (cancelBtn) cancelBtn.hidden = true;
    if (confirmNote) {
        confirmNote.textContent = '';
        confirmNote.hidden = true;
    }
    if (checkBtn) checkBtn.disabled = true;
    if (statusLine) {
        statusLine.textContent = '正在下载更新包并校验数字签名，请稍候…';
        statusLine.dataset.tone = 'warn';
    }

    try {
        const res = await invoke<HostUpdateApplyResponse>('host_update_apply', {
            expectedVersion: hostUpdateReport.latest_version || null,
            expectedSha256: hostUpdateReport.asset_sha256 || null,
        });
        setHostUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = String(res?.message || ('已更新至 ' + latestLabel + '，重启应用后生效'));
            statusLine.dataset.tone = 'ok';
        }
        if (res?.restarting) {
            if (applyBtn) applyBtn.textContent = '正在重启…';
        } else {
            hostUpdateApplying = false;
            hostUpdateAppliedVersion = res?.version || hostUpdateReport.latest_version || null;
            if (checkBtn) checkBtn.disabled = false;
            if (applyBtn) {
                applyBtn.disabled = true;
                applyBtn.textContent = '已更新，待重启';
            }
            const updateAvailable = byId('update-available');
            if (updateAvailable) updateAvailable.hidden = true;
        }
    } catch (error) {
        hostUpdateApplying = false;
        if (statusLine) {
            statusLine.textContent = '更新失败：' + String(error);
            statusLine.dataset.tone = 'error';
        }
        if (checkBtn) checkBtn.disabled = false;
        resetHostUpdateConfirm();
        if (applyBtn) applyBtn.disabled = !hostUpdateReport?.can_apply;
    }
});

function resetHostNodeCaches(): void {
    hostCatRelayLoadSeq++;
    hostCatRelayLoading = false;
    hostCatRelayProbeSeq++;
    hostCatRelayProfileSeq++;
    hostCatRelayCheckSeq++;
    hostCatRelayChecking = false;
    setHostEgressCheckButtonState('idle');
    hostEgressProxySeq++;
    hostEgressProxyInFlight = false;
    hostEgressProfile = null;
    hostEgressRegions = null;
    hostEgressProxyStatus = null;
    stopHostEgressPoll();
    resetHostEgressProxyOffline();
    resetHostEgressPrewarmCache();
    clearHostEgressCheckState();
    hostCatRelayLoaded = false;
    hostCatRelayDirty = false;
    hostCatRelayEditing = false;
    hostCatRelayState = null;
    hostCatRelayConfigFingerprint = '';
    syncHostCatRelayCollapse();
    setHostCatRefreshButtonState('idle');
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    hostCatAccountSeq++;
    hostCatAccountSummary = null;
    hostCatAccountState = 'idle';
    hostCatAccountRefreshSpinning = false;
    hostLocalCatBridgeState = null;
    hostCatAccountBusy = false;
    hostCatAccountInFlightTargetKey = '';
    hostPrivateBridgeMutationSeq++;
    hostPrivateBridgeBusy = false;
    hostRemoteQuickBindBusy = false;
    clearHostRemoteConnectPoll();
    hostBindingOpSeq++;
    hostBindingBusy = false;
    hostRemoteManualOpen = false;
    closeHostBindingPanel();
    resetHostCatAccountWalletDom('尚未读取', '正在同步目标节点的 CAT 余额与路由偏好…');
    setHostCatAccountStatus('');
    hostWorkspaceConfigLoadSeq++;
    hostWorkspaceConfigLoaded = false;
    hostWorkspaceConfig = null;
    hostProxyDirty = false;
    setHostProxySaveButtonDone(false);
    hostConcurrencyDirty = false;
}

const SSH_HEALTH_POLL_MS = 5000;
const SSH_GUEST_PAGES = new Set(['overview', 'requests', 'models', 'local', 'terminal']);

function clearSshDeleteArm(): void {
    clearTimeout(sshDeleteArmTimer);
    sshDeleteArmTimer = 0;
    sshDeleteArmedId = null;
}

function stopSshHealthPoll(): void {
    clearInterval(sshHealthPollTimer);
    sshHealthPollTimer = 0;
}

function startSshHealthPoll(): void {
    stopSshHealthPoll();
    if (!activeSshHost || activeSshHost.disconnected || !isHostVisible()) return;
    sshHealthPollTimer = window.setInterval(() => {
        void pollSshTunnelHealthOnce();
    }, SSH_HEALTH_POLL_MS);
}

function applySshHostsList(res: SshHostsListResponse | null | undefined): void {
    if (!res) return;
    sshHosts = Array.isArray(res.hosts) ? res.hosts : [];
    sshAliases = Array.isArray(res.ssh_aliases) ? res.ssh_aliases : [];
    if (activeSshHost && !sshBusy) {
        const stillMatches = res.active_host_id === activeSshHost.host_id;
        if (!stillMatches || !res.connected) {
            activeSshHost = {
                ...activeSshHost,
                disconnected: true,
                error: (res.error && res.error.trim()) ? res.error.trim() : 'SSH 隧道已断开',
            };
            stopSshHealthPoll();
        }
    }
    renderSshHostUi();
    if (sshMenuOpen) renderSshHostMenu();
    const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
    if (dialog?.open) renderSshAliasChips();
}

async function refreshSshHosts(): Promise<SshHostsListResponse | null> {
    if (!window.__TAURI__?.core?.invoke) return null;
    try {
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list');
        applySshHostsList(res);
        return res;
    } catch {
        return null;
    }
}

async function pollSshTunnelHealthOnce(): Promise<void> {
    if (sshHealthCheckInFlight || sshBusy || !activeSshHost || activeSshHost.disconnected || !isHostVisible()) {
        return;
    }
    sshHealthCheckInFlight = true;
    try {
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list');
        applySshHostsList(res);
    } catch {
        // Ignore transient IPC error while polling.
    } finally {
        sshHealthCheckInFlight = false;
    }
}

function renderSshHostUi(): void {
    const switcherBtn = byId<HTMLButtonElement>('sidebar-host-switcher');
    const labelEl = byId('sidebar-host-label');
    const badgeEl = byId('sidebar-host-badge');
    if (switcherBtn && labelEl && badgeEl) {
        const isSsh = activeSshHost !== null;
        const localName = targetMode === 'remote_vps' && targetInfo?.remote_label?.trim()
            ? targetInfo.remote_label.trim()
            : '本机';
        const displayName = isSsh ? activeSshHost!.name : localName;
        const state = sshBusy
            ? 'connecting'
            : isSsh
                ? (activeSshHost!.disconnected ? 'error' : 'online')
                : (running && !bootFailed ? 'online' : 'idle');

        switcherBtn.dataset.mode = isSsh ? 'ssh' : 'local';
        switcherBtn.dataset.state = state;
        switcherBtn.disabled = sshBusy;
        switcherBtn.setAttribute('aria-expanded', String(sshMenuOpen));
        if (labelEl.textContent !== displayName) labelEl.textContent = displayName;
        badgeEl.hidden = !isSsh;

        const tooltip = isSsh
            ? (activeSshHost!.disconnected
                ? `SSH 连接已断开：${activeSshHost!.name}（${activeSshHost!.ssh_target}）`
                : `当前 SSH 主机：${activeSshHost!.name}（${activeSshHost!.ssh_target}），点击切换`)
            : `当前主机：${displayName}，点击切换本机或 SSH 远端主机`;
        switcherBtn.title = tooltip;
        switcherBtn.setAttribute('aria-label', tooltip);
    }

    const reconnectBar = byId('ssh-reconnect-bar');
    const reconnectText = byId('ssh-reconnect-text');
    const reconnectRetry = byId<HTMLButtonElement>('ssh-reconnect-retry');
    const reconnectLocal = byId<HTMLButtonElement>('ssh-reconnect-local');
    if (reconnectBar) {
        const showDisconnected = Boolean(activeSshHost && activeSshHost.disconnected);
        const showSwitchError = !showDisconnected && Boolean(sshSwitchError);
        const showBar = showDisconnected || showSwitchError;
        reconnectBar.hidden = !showBar;
        if (showDisconnected && activeSshHost) {
            if (reconnectText) {
                reconnectText.textContent = activeSshHost.error
                    ? `${activeSshHost.name}：${activeSshHost.error}`
                    : `SSH 隧道已断开（${activeSshHost.name}）`;
            }
            if (reconnectRetry) {
                reconnectRetry.disabled = sshBusy;
                reconnectRetry.textContent = sshBusy ? '正在重连…' : '重新连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = sshBusy;
                reconnectLocal.textContent = '切回本机';
            }
        } else if (showSwitchError && sshSwitchError) {
            const currentLabel = activeSshHost ? activeSshHost.name : '本机';
            if (reconnectText) {
                reconnectText.textContent = `连接 ${sshSwitchError.hostName} 失败（已保持 ${currentLabel} 连接）：${sshSwitchError.message}`;
            }
            if (reconnectRetry) {
                reconnectRetry.disabled = sshBusy;
                reconnectRetry.textContent = sshBusy ? '正在连接…' : '重试连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = false;
                reconnectLocal.textContent = '关闭提示';
            }
        }
    }
}

function closeSshHostMenu(restoreFocus = false): void {
    if (!sshMenuOpen) return;
    sshMenuOpen = false;
    clearSshDeleteArm();
    const menu = byId('sidebar-host-menu');
    const trigger = byId<HTMLButtonElement>('sidebar-host-switcher');
    if (menu) menu.hidden = true;
    if (trigger) {
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({ preventScroll: true });
    }
}

function renderSshHostMenu(): void {
    const menu = byId('sidebar-host-menu');
    if (!menu) return;
    menu.replaceChildren();

    const localActive = activeSshHost === null;
    const localItem = document.createElement('button');
    localItem.type = 'button';
    localItem.className = 'ssh-host-menu-item';
    localItem.setAttribute('role', 'menuitemradio');
    localItem.setAttribute('aria-checked', String(localActive));
    localItem.dataset.hostChoice = 'local';
    if (localActive) localItem.dataset.active = 'true';

    const localDot = document.createElement('span');
    localDot.className = 'ssh-host-menu-dot';
    localDot.dataset.tone = running && !bootFailed ? 'online' : 'idle';
    localDot.setAttribute('aria-hidden', 'true');

    const localMeta = document.createElement('span');
    localMeta.className = 'ssh-host-menu-meta';
    const localTitle = document.createElement('span');
    localTitle.className = 'ssh-host-menu-name';
    localTitle.textContent = '本机';
    const localSub = document.createElement('span');
    localSub.className = 'ssh-host-menu-sub';
    localSub.textContent = targetMode === 'remote_vps' && targetInfo?.remote_label?.trim()
        ? targetInfo.remote_label.trim()
        : '此设备';
    localMeta.append(localTitle, localSub);

    const localCheck = document.createElement('span');
    localCheck.className = 'ssh-host-menu-check';
    localCheck.setAttribute('aria-hidden', 'true');
    localCheck.textContent = localActive ? '✓' : '';

    localItem.append(localDot, localMeta, localCheck);
    localItem.addEventListener('click', () => {
        closeSshHostMenu();
        if (activeSshHost) {
            void switchToLocalHost();
        }
    });
    menu.append(localItem);

    for (const host of sshHosts) {
        const isCurrent = activeSshHost?.host_id === host.id;
        const isConnected = isCurrent && !activeSshHost?.disconnected;
        const isArmed = sshDeleteArmedId === host.id;

        const row = document.createElement('div');
        row.className = 'ssh-host-menu-row';
        if (isCurrent) row.dataset.active = 'true';

        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = 'ssh-host-menu-item';
        itemBtn.setAttribute('role', 'menuitemradio');
        itemBtn.setAttribute('aria-checked', String(isCurrent));
        itemBtn.dataset.sshHostId = host.id;
        itemBtn.disabled = sshBusy;
        if (isCurrent) itemBtn.dataset.active = 'true';

        const dot = document.createElement('span');
        dot.className = 'ssh-host-menu-dot';
        dot.dataset.tone = isConnected ? 'online' : (isCurrent && activeSshHost?.disconnected ? 'error' : 'idle');
        dot.setAttribute('aria-hidden', 'true');

        const meta = document.createElement('span');
        meta.className = 'ssh-host-menu-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'ssh-host-menu-name';
        nameEl.textContent = host.name;
        const subEl = document.createElement('span');
        subEl.className = 'ssh-host-menu-sub';
        subEl.textContent = host.ssh_target;
        meta.append(nameEl, subEl);

        const check = document.createElement('span');
        check.className = 'ssh-host-menu-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = isCurrent ? '✓' : '';

        itemBtn.append(dot, meta, check);
        itemBtn.addEventListener('click', () => {
            closeSshHostMenu();
            if (!isConnected) {
                void connectSshHost(host.id);
            }
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = isArmed ? 'ssh-host-menu-del armed' : 'ssh-host-menu-del';
        delBtn.dataset.deleteSshHost = host.id;
        delBtn.dataset.armed = String(isArmed);
        delBtn.disabled = sshBusy;
        delBtn.textContent = isArmed ? '确认删除' : '×';
        delBtn.title = isArmed ? '再次点击确认删除此 SSH 主机' : '删除 SSH 主机';
        delBtn.setAttribute('aria-label', isArmed ? `确认删除 ${host.name}` : `删除 ${host.name}`);
        delBtn.addEventListener('click', event => {
            event.stopPropagation();
            if (sshDeleteArmedId !== host.id) {
                clearSshDeleteArm();
                sshDeleteArmedId = host.id;
                sshDeleteArmTimer = window.setTimeout(() => {
                    sshDeleteArmedId = null;
                    if (sshMenuOpen) renderSshHostMenu();
                }, 4000);
                renderSshHostMenu();
                return;
            }
            clearSshDeleteArm();
            void deleteSshHost(host.id);
        });

        row.append(itemBtn, delBtn);
        menu.append(row);
    }

    const divider = document.createElement('div');
    divider.className = 'ssh-host-menu-divider';
    divider.setAttribute('role', 'separator');
    menu.append(divider);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.id = 'ssh-host-add-btn';
    addBtn.className = 'ssh-host-menu-add';
    addBtn.setAttribute('role', 'menuitem');
    addBtn.textContent = '+ 添加 SSH 主机…';
    addBtn.addEventListener('click', () => {
        closeSshHostMenu();
        openSshHostDialog();
    });
    menu.append(addBtn);
}

function openSshHostMenu(): void {
    const menu = byId('sidebar-host-menu');
    const trigger = byId<HTMLButtonElement>('sidebar-host-switcher');
    if (!menu || !trigger || sshBusy) return;
    sshMenuOpen = true;
    clearSshDeleteArm();
    renderSshHostMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    void refreshSshHosts();
}

function setSshDialogError(message: string): void {
    const errEl = byId('ssh-host-error');
    if (!errEl) return;
    const clean = message.trim();
    errEl.textContent = clean;
    errEl.hidden = !clean;
}

function renderSshAliasChips(): void {
    const block = byId('ssh-host-aliases-block');
    const container = byId('ssh-host-alias-chips');
    const targetInput = byId<HTMLInputElement>('ssh-host-target');
    const nameInput = byId<HTMLInputElement>('ssh-host-name');
    if (!block || !container) return;
    if (!sshAliases.length) {
        block.hidden = true;
        container.replaceChildren();
        return;
    }
    block.hidden = false;
    const currentTarget = (targetInput?.value || '').trim();
    container.replaceChildren();
    for (const alias of sshAliases) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ssh-alias-chip';
        chip.dataset.sshAlias = alias;
        chip.textContent = alias;
        chip.setAttribute('aria-pressed', String(currentTarget === alias));
        chip.disabled = sshBusy;
        chip.addEventListener('click', () => {
            if (targetInput) targetInput.value = alias;
            if (nameInput) {
                const curName = nameInput.value.trim();
                if (!curName || curName === sshDialogAutoFilledName) {
                    nameInput.value = alias;
                    sshDialogAutoFilledName = alias;
                }
            }
            setSshDialogError('');
            renderSshAliasChips();
            targetInput?.focus({ preventScroll: true });
        });
        container.append(chip);
    }
}

function setSshDialogBusy(busyState: boolean): void {
    const form = byId<HTMLFormElement>('ssh-host-form');
    const submitBtn = byId<HTMLButtonElement>('ssh-host-submit');
    const cancelBtn = byId<HTMLButtonElement>('ssh-host-cancel');
    const closeBtn = byId<HTMLButtonElement>('ssh-host-close');
    if (form) {
        for (const el of form.querySelectorAll<HTMLInputElement | HTMLButtonElement>('input, button')) {
            if (el === cancelBtn || el === closeBtn) continue;
            el.disabled = busyState;
        }
    }
    if (cancelBtn) cancelBtn.disabled = busyState;
    if (closeBtn) closeBtn.disabled = busyState;
    if (submitBtn) {
        submitBtn.disabled = busyState;
        submitBtn.textContent = busyState ? '正在建立 SSH 隧道…' : '连接并保存';
    }
}

function openSshHostDialog(): void {
    const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
    if (!dialog) return;
    sshDialogEditingId = null;
    sshDialogAutoFilledName = '';
    const form = byId<HTMLFormElement>('ssh-host-form');
    form?.reset();
    const adv = byId<HTMLDetailsElement>('ssh-host-advanced');
    if (adv) adv.open = false;
    setSshDialogError('');
    setSshDialogBusy(false);
    renderSshAliasChips();
    if (!dialog.open) dialog.showModal();
    void refreshSshHosts().then(() => {
        if (dialog.open) renderSshAliasChips();
    });
    const targetInput = byId<HTMLInputElement>('ssh-host-target');
    requestAnimationFrame(() => {
        targetInput?.focus({ preventScroll: true });
    });
}

async function connectSshHost(
    id: string,
    opts: { fromDialog?: boolean } = {}
): Promise<boolean> {
    if (sshBusy) return false;
    sshBusy = true;
    sshSwitchError = null;
    closeSshHostMenu();
    renderSshHostUi();
    try {
        const res = await invoke<SshConnectResult>('ssh_host_connect', { id });
        sshSwitchError = null;
        activeSshHost = {
            host_id: res.host_id,
            name: res.name,
            ssh_target: res.ssh_target,
            origin: res.origin,
            token: res.token,
            remote_port: res.remote_port,
            local_port: res.local_port,
            disconnected: false,
            error: '',
        };
        clearGuestLoadTimer();
        guestReady = false;
        guestOrigin = '';
        guest?.removeAttribute('src');
        resetHostNodeCaches();
        navigation.setTerminalBadge?.({ count: 0, unread: false });

        const targetPage = SSH_GUEST_PAGES.has(page) ? page : 'terminal';
        page = targetPage;
        verified = true;
        ready = true;
        running = true;
        busy = false;
        stopping = false;
        starting = false;
        startFailed = false;
        bootFailed = false;
        runtimeHealth = {
            vm_running: true,
            node_running: true,
            target_mode: 'ssh_host',
            ssh_host_name: res.name,
            ssh_target: res.ssh_target,
        };
        if (status) status.textContent = '';
        savePage();
        beginDocking('stage', '连接 ' + res.name);
        render();
        loadGuest(buildSshGuestUrl(activeSshHost), page, false, true);
        startSshHealthPoll();
        void refreshSshHosts();
        return true;
    } catch (error) {
        const msg = String(error || '无法建立 SSH 隧道');
        if (opts.fromDialog) {
            throw new Error(msg);
        }
        if (activeSshHost && activeSshHost.host_id === id) {
            activeSshHost = {
                ...activeSshHost,
                disconnected: true,
                error: msg,
            };
        } else {
            const targetHost = sshHosts.find(h => h.id === id);
            sshSwitchError = {
                hostId: id,
                hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
                message: msg,
            };
        }
        renderSshHostUi();
        return false;
    } finally {
        sshBusy = false;
        renderSshHostUi();
    }
}

async function switchToLocalHost(): Promise<void> {
    if (sshBusy) return;
    sshSwitchError = null;
    closeSshHostMenu();
    stopSshHealthPoll();
    if (!activeSshHost) {
        renderSshHostUi();
        return;
    }

    sshBusy = true;
    renderSshHostUi();
    try {
        try {
            const list = await invoke<SshHostsListResponse>('ssh_host_disconnect');
            sshHosts = Array.isArray(list?.hosts) ? list.hosts : sshHosts;
            sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : sshAliases;
        } catch {
            // Best-effort disconnect.
        }
        activeSshHost = null;
        clearGuestLoadTimer();
        guestReady = false;
        guestOrigin = '';
        guest?.removeAttribute('src');
        resetHostNodeCaches();
        navigation.setTerminalBadge?.({ count: 0, unread: false });

        if (targetMode === 'local_host') {
            try {
                const started = await invoke<HostTargetView>('host_start_local');
                targetInfo = started;
                syncTargetUi(started);
                verified = true;
                ready = true;
                running = true;
                bootFailed = false;
                runtimeHealth = { vm_running: true, node_running: true };
                render();
                if (usesGuest(page)) {
                    beginDocking('stage', '切回本机');
                    loadGuest(buildTargetGuestUrl(started), page, false, false);
                } else {
                    syncHostCatRelayPanel(true);
                    syncHostWorkspaceConfigPanel(true);
                }
            } catch (error) {
                running = false;
                bootFailed = true;
                if (status) status.textContent = String(error);
                render();
            }
        } else if (targetMode === 'remote_vps') {
            const view = await invoke<HostTargetView>('host_target_get').catch(() => targetInfo);
            if (view) {
                targetInfo = view;
                syncTargetUi(view);
            }
            running = Boolean(targetInfo?.active_url) && targetInfo?.healthy !== false;
            bootFailed = !running;
            render();
            if (usesGuest(page) && targetInfo?.active_url) {
                beginDocking('stage', '连接远程节点');
                loadGuest(buildTargetGuestUrl(targetInfo), page, false, false);
            } else {
                syncHostCatRelayPanel(true);
                syncHostWorkspaceConfigPanel(true);
            }
        } else {
            render();
            if (usesGuest(page)) {
                void openPage(page);
            }
        }
    } finally {
        sshBusy = false;
        renderSshHostUi();
    }
}

async function deleteSshHost(id: string): Promise<void> {
    if (sshBusy) return;
    const wasActive = activeSshHost?.host_id === id;
    if (sshSwitchError?.hostId === id) {
        sshSwitchError = null;
    }
    sshBusy = true;
    renderSshHostUi();
    if (sshMenuOpen) renderSshHostMenu();
    let shouldSwitchLocal = false;
    try {
        const list = await invoke<SshHostsListResponse>('ssh_host_delete', { id });
        sshHosts = Array.isArray(list?.hosts) ? list.hosts : [];
        sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : sshAliases;
        if (wasActive) {
            closeSshHostMenu();
            shouldSwitchLocal = true;
        }
    } catch (error) {
        const targetHost = sshHosts.find(h => h.id === id);
        sshSwitchError = {
            hostId: id,
            hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
            message: '删除失败：' + String(error),
        };
    } finally {
        sshBusy = false;
        renderSshHostUi();
        if (sshMenuOpen) renderSshHostMenu();
    }
    if (shouldSwitchLocal) {
        await switchToLocalHost();
    }
}

byId('sidebar-host-switcher')?.addEventListener('click', event => {
    event.stopPropagation();
    if (sshMenuOpen) closeSshHostMenu();
    else openSshHostMenu();
});

document.addEventListener('click', event => {
    if (!sshMenuOpen) return;
    const wrap = byId('sidebar-host-switcher-wrap');
    const target = event.target;
    if (wrap && target instanceof Node && wrap.contains(target)) return;
    closeSshHostMenu();
});

function isHostEditableElement(el: Element | null): boolean {
    if (!el) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
        return true;
    }
    return Boolean(el instanceof HTMLElement && el.isContentEditable);
}

function dispatchHostTerminalShortcut(
    action: string,
    tabIndex?: number,
    dir?: PaneFocusDirection,
): void {
    if (!guestReady || !running || stopping) return;
    if (targetMode === 'remote_vps' && !activeSshHost) return;
    const payload: Record<string, unknown> = { type: 'shortcut-action', action };
    if (typeof tabIndex === 'number') payload.tabIndex = tabIndex;
    if (dir) payload.dir = dir;

    const needsTerminalPage = action !== 'jump_palette' || !usesGuest(page);
    if (needsTerminalPage && page !== 'terminal') {
        clearPendingGuestShortcut();
        const fallbackTimer = window.setTimeout(() => {
            flushPendingGuestShortcut('terminal');
        }, 250);
        pendingGuestShortcut = {
            targetPage: 'terminal',
            payload,
            timer: fallbackTimer,
        };
        void openPage('terminal', false);
    } else {
        focusGuestFrame(() => {
            sendToGuest(payload);
        });
    }
}

document.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (recordingShortcutAction) return;
    if (event.key === 'Escape' && sshMenuOpen) {
        event.preventDefault();
        closeSshHostMenu(true);
        return;
    }
    if (document.querySelector('dialog[open]')) return;
    if (isHostEditableElement(document.activeElement)) return;
    if (!guestReady || !running || stopping) return;
    if (targetMode === 'remote_vps' && !activeSshHost) return;

    const paneDir = matchPaneDirectionShortcut(event, isMacHost);
    if (paneDir !== null) {
        if (page !== 'terminal') return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut('focus_pane_dir', undefined, paneDir);
        return;
    }

    const tabNum = matchTabNumberShortcut(event, isMacHost);
    if (tabNum !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut('switch_tab_n', tabNum);
        return;
    }

    const matchedAction = matchShortcutAction(event, hostShortcutsConfig, isMacHost);
    if (matchedAction) {
        if (
            (
                matchedAction === 'clear_terminal'
                || matchedAction === 'toggle_zoom'
                || matchedAction === 'split_right'
                || matchedAction === 'split_down'
                || matchedAction === 'zoom_in'
                || matchedAction === 'zoom_out'
                || matchedAction === 'zoom_reset'
            )
            && page !== 'terminal'
        ) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut(matchedAction);
    }
});

window.addEventListener('mouseup', () => {
    if (guestReady) sendToGuest({ type: 'host-pointer-release' });
});

window.addEventListener('pointercancel', () => {
    if (guestReady) sendToGuest({ type: 'host-pointer-release' });
});

window.addEventListener('blur', () => {
    if (sshMenuOpen) closeSshHostMenu(false);
    if (recordingShortcutAction) cancelShortcutRecording(false);
    if (guestReady) sendToGuest({ type: 'host-pointer-release' });
});

byId('ssh-reconnect-retry')?.addEventListener('click', () => {
    if (activeSshHost && activeSshHost.disconnected) {
        void connectSshHost(activeSshHost.host_id);
    } else if (sshSwitchError) {
        void connectSshHost(sshSwitchError.hostId);
    }
});

byId('ssh-reconnect-local')?.addEventListener('click', () => {
    if (activeSshHost && activeSshHost.disconnected) {
        void switchToLocalHost();
    } else if (sshSwitchError) {
        sshSwitchError = null;
        renderSshHostUi();
    }
});

byId<HTMLDialogElement>('ssh-host-dialog')?.addEventListener('cancel', event => {
    if (sshBusy) event.preventDefault();
});

byId<HTMLDialogElement>('ssh-host-dialog')?.addEventListener('close', () => {
    sshDialogEditingId = null;
    sshDialogAutoFilledName = '';
    setSshDialogError('');
    setSshDialogBusy(false);
});

byId<HTMLInputElement>('ssh-host-target')?.addEventListener('input', () => {
    setSshDialogError('');
    renderSshAliasChips();
});

byId<HTMLFormElement>('ssh-host-form')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (sshBusy) return;

    const nameInput = byId<HTMLInputElement>('ssh-host-name');
    const targetInput = byId<HTMLInputElement>('ssh-host-target');
    const portInput = byId<HTMLInputElement>('ssh-host-port');
    const remotePortInput = byId<HTMLInputElement>('ssh-host-remote-port');
    const tokenInput = byId<HTMLInputElement>('ssh-host-token');

    const sshTarget = (targetInput?.value || '').trim();
    if (!sshTarget) {
        setSshDialogError('请输入 SSH 主机（例如 macmini 或 user@192.168.1.10）');
        targetInput?.focus();
        return;
    }
    if (sshTarget.startsWith('-') || /\s/.test(sshTarget)) {
        setSshDialogError('SSH 主机不能以 - 开头或包含空格');
        targetInput?.focus();
        return;
    }

    const parseOptionalPort = (el: HTMLInputElement | null, label: string): number | null => {
        const raw = (el?.value || '').trim();
        if (!raw) return null;
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || String(parsed) !== raw || parsed < 1 || parsed > 65535) {
            throw new Error(`${label}必须为 1 到 65535 之间的整数`);
        }
        return parsed;
    };

    let sshPort: number | null = null;
    let remotePort: number | null = null;
    try {
        sshPort = parseOptionalPort(portInput, 'SSH 端口');
        remotePort = parseOptionalPort(remotePortInput, '远端 ModelCat 端口');
    } catch (validationError) {
        setSshDialogError(validationError instanceof Error ? validationError.message : String(validationError));
        return;
    }

    const name = (nameInput?.value || '').trim() || sshTarget;
    const remoteToken = (tokenInput?.value || '').trim() || null;

    setSshDialogError('');
    setSshDialogBusy(true);
    try {
        const payload: SshHostSaveInput = {
            id: sshDialogEditingId,
            name,
            ssh_target: sshTarget,
            ssh_port: sshPort,
            remote_port: remotePort,
            remote_token: remoteToken,
            clear_token: false,
        };
        const saved = await invoke<SshHostSaveResponse>('ssh_host_save', { host: payload });
        sshDialogEditingId = saved.id;
        applySshHostsList(saved);
        await connectSshHost(saved.id, { fromDialog: true });
        const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
        sshDialogEditingId = null;
        if (dialog?.open) dialog.close();
    } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        setSshDialogError(msg);
    } finally {
        setSshDialogBusy(false);
    }
});

const tauriApi = window.__TAURI__;
if (tauriApi?.core?.invoke) {
    void updateAppearance();
    void refreshSshHosts();
    const tauriEvent = tauriApi.event;
    const listeners = tauriEvent
        ? Promise.all([
              tauriEvent.listen('tauri://blur', skipWorkspaceArrival),
              tauriEvent.listen<boolean | { visible?: boolean; focused?: boolean }>(
                  'desktop-window-visibility',
                  event => {
                      const payload = event.payload;
                      if (typeof payload === 'boolean') {
                          hostWindowVisible = payload;
                          hostWindowFocused = payload;
                      } else if (payload && typeof payload === 'object') {
                          hostWindowVisible = payload.visible !== false;
                          hostWindowFocused = hostWindowVisible && payload.focused !== false;
                      } else {
                          hostWindowVisible = true;
                          hostWindowFocused = true;
                      }
                      applyHostVisibilityChange();
                  }
              ),
              tauriEvent.listen('workspace-stopping', showWorkspaceStopping),
              tauriEvent.listen<string>('workspace-start-progress', event => {
                  if (starting && !handingOff) showStartupStage(event.payload);
              }),
          ])
        : Promise.resolve([]);
    listeners.catch(() => {}).then(restore).then(handleRetiredHostHash);
    setTimeout(() => {
        if (hostPassiveUpdateChecked || !navigator.onLine) return;
        hostPassiveUpdateChecked = true;
        void loadHostUpdateStatus(false);
    }, 3000);
}
