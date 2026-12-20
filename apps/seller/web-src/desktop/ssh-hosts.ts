import { byId, guest, invoke, navigation, status } from './dom';
import { desktopState, usesGuest } from './state';
import { beginDocking, cancelDocking } from './docking';
import { buildSshGuestUrl, buildTargetGuestUrl, syncTargetUi } from './host-target';
import { clearGuestLoadTimer, isHostVisible, loadGuest } from './guest-bridge';
import { render } from './lifecycle';
import { getCurrentPage, openPage, savePage, setCurrentPage } from './navigation';
import { syncHostCatRelayPanel } from './cat-relay';
import { syncHostWorkspaceConfigPanel } from './workspace-config';
import { syncMenuBarStatus, updateMenuBarTerminalCounts } from './menu-bar';
import { detachAllNativeTerminals, syncHostNativeTerminalOverlayState } from './native-terminal';
import { resetHostNodeCaches } from './index';
import type {
    HostTargetView,
    SshAutoReconnectStatus,
    SshConnectResult,
    SshHostSaveInput,
    SshHostSaveResponse,
    SshHostsListResponse,
} from './types';

let sshDeleteArmedId: string | null = null;
let sshDeleteArmTimer = 0;
let sshHealthPollTimer = 0;
let sshHealthCheckInFlight = false;
let sshDialogEditingId: string | null = null;
let sshDialogAutoFilledName = '';
let sshConnectSeq = 0;
let sshConnectInFlight = false;
let sshSwitchToLocalInFlight = false;

const SSH_HEALTH_POLL_MS = 5000;
const SSH_ONLINE_SETTLE_DELAY_MS = 500;
const SSH_AUTO_RECONNECT_BACKOFF_MS = [2000, 5000, 10000, 20000, 30000] as const;
const SSH_GUEST_PAGES = new Set(['overview', 'requests', 'models', 'local', 'terminal']);

const NON_RETRYABLE_SSH_ERROR_PATTERNS = [
    '认证失败',
    'permission denied',
    'authentication failed',
    'publickey',
    '指纹校验失败',
    'host key verification failed',
] as const;

interface SshAutoReconnectState {
    timer: number;
    hostId: string | null;
    attempts: number;
    status: SshAutoReconnectStatus;
    pendingOnVisible: boolean;
    resetAttemptsAfterBusy: boolean;
}

const sshAutoReconnect: SshAutoReconnectState = {
    timer: 0,
    hostId: null,
    attempts: 0,
    status: 'idle',
    pendingOnVisible: false,
    resetAttemptsAfterBusy: false,
};

function isNavigatorOnline(): boolean {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function isNonRetryableSshError(error: string): boolean {
    const normalized = (error || '').trim().toLowerCase();
    if (!normalized) return false;
    return NON_RETRYABLE_SSH_ERROR_PATTERNS.some(pattern => normalized.includes(pattern));
}

function clearSshAutoReconnectTimer(): void {
    clearTimeout(sshAutoReconnect.timer);
    sshAutoReconnect.timer = 0;
}

export function cancelSshAutoReconnect(): void {
    clearSshAutoReconnectTimer();
    sshAutoReconnect.hostId = null;
    sshAutoReconnect.attempts = 0;
    sshAutoReconnect.status = 'idle';
    sshAutoReconnect.pendingOnVisible = false;
    sshAutoReconnect.resetAttemptsAfterBusy = false;
}

function scheduleSshAutoReconnect(opts: { resetAttempts?: boolean; delayMs?: number } = {}): void {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) {
        cancelSshAutoReconnect();
        return;
    }
    if (desktopState.sshBusy) {
        clearSshAutoReconnectTimer();
        return;
    }
    if (sshAutoReconnect.hostId !== active.host_id || opts.resetAttempts) {
        sshAutoReconnect.hostId = active.host_id;
        sshAutoReconnect.attempts = 0;
        sshAutoReconnect.pendingOnVisible = false;
    }
    if (isNonRetryableSshError(active.error)) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'non_retryable';
        sshAutoReconnect.pendingOnVisible = false;
        return;
    }
    if (!isNavigatorOnline()) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'waiting_online';
        sshAutoReconnect.pendingOnVisible = false;
        return;
    }
    if (sshAutoReconnect.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'exhausted';
        sshAutoReconnect.pendingOnVisible = false;
        return;
    }
    if (!isHostVisible()) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'paused_hidden';
        sshAutoReconnect.pendingOnVisible = true;
        return;
    }
    clearSshAutoReconnectTimer();
    const delayMs = opts.delayMs ?? SSH_AUTO_RECONNECT_BACKOFF_MS[sshAutoReconnect.attempts];
    const expectedHostId = active.host_id;
    sshAutoReconnect.status = 'scheduled';
    sshAutoReconnect.pendingOnVisible = false;
    sshAutoReconnect.timer = window.setTimeout(() => {
        sshAutoReconnect.timer = 0;
        void runSshAutoReconnectAttempt(expectedHostId);
    }, delayMs);
}

async function runSshAutoReconnectAttempt(expectedHostId: string): Promise<void> {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected || active.host_id !== expectedHostId) {
        cancelSshAutoReconnect();
        renderSshHostUi();
        return;
    }
    if (desktopState.sshBusy) return;
    if (isNonRetryableSshError(active.error)) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'non_retryable';
        renderSshHostUi();
        return;
    }
    if (!isNavigatorOnline()) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'waiting_online';
        renderSshHostUi();
        return;
    }
    if (!isHostVisible()) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'paused_hidden';
        sshAutoReconnect.pendingOnVisible = true;
        renderSshHostUi();
        return;
    }
    if (sshAutoReconnect.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'exhausted';
        renderSshHostUi();
        return;
    }
    await connectSshHost(expectedHostId, { auto: true });
}

export function onSshInvoluntaryDisconnect(): void {
    scheduleSshAutoReconnect({ resetAttempts: true });
}

export function pauseSshAutoReconnectForHidden(): void {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    if (sshAutoReconnect.status === 'scheduled') {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'paused_hidden';
        sshAutoReconnect.pendingOnVisible = true;
        renderSshHostUi();
    }
}

export function resumeSshAutoReconnectOnVisible(): void {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    if (desktopState.sshBusy) {
        sshAutoReconnect.resetAttemptsAfterBusy = true;
        return;
    }
    if (isNonRetryableSshError(active.error)) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'non_retryable';
        renderSshHostUi();
        return;
    }
    if (!isNavigatorOnline()) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'waiting_online';
        renderSshHostUi();
        return;
    }
    clearSshAutoReconnectTimer();
    sshAutoReconnect.hostId = active.host_id;
    sshAutoReconnect.attempts = 0;
    sshAutoReconnect.pendingOnVisible = false;
    void runSshAutoReconnectAttempt(active.host_id);
}

function handleSshNetworkOnline(): void {
    const active = desktopState.activeSshHost;
    if (!active) return;
    if (desktopState.sshBusy) {
        sshAutoReconnect.resetAttemptsAfterBusy = true;
        return;
    }
    if (!active.disconnected) {
        if (isHostVisible()) {
            void pollSshTunnelHealthOnce();
        }
        return;
    }
    if (isNonRetryableSshError(active.error)) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'non_retryable';
        renderSshHostUi();
        return;
    }
    if (!isNavigatorOnline()) return;
    scheduleSshAutoReconnect({ resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    renderSshHostUi();
}

function handleSshNetworkOffline(): void {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    clearSshAutoReconnectTimer();
    sshAutoReconnect.pendingOnVisible = false;
    if (!isNonRetryableSshError(active.error)) {
        sshAutoReconnect.status = 'waiting_online';
    }
    renderSshHostUi();
}

export function clearSshDeleteArm(): void {
    clearTimeout(sshDeleteArmTimer);
    sshDeleteArmTimer = 0;
    sshDeleteArmedId = null;
}

export function stopSshHealthPoll(): void {
    clearInterval(sshHealthPollTimer);
    sshHealthPollTimer = 0;
}

export function startSshHealthPoll(): void {
    stopSshHealthPoll();
    if (!desktopState.activeSshHost || desktopState.activeSshHost.disconnected || !isHostVisible()) return;
    sshHealthPollTimer = window.setInterval(() => {
        void pollSshTunnelHealthOnce();
    }, SSH_HEALTH_POLL_MS);
}

function normalizeWebAssetsEtag(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
}

export function applySshHostsList(res: SshHostsListResponse | null | undefined): void {
    if (!res) return;
    desktopState.sshHosts = Array.isArray(res.hosts) ? res.hosts : [];
    desktopState.sshAliases = Array.isArray(res.ssh_aliases) ? res.ssh_aliases : [];
    if (desktopState.activeSshHost && !desktopState.sshBusy) {
        const stillMatches = res.active_host_id === desktopState.activeSshHost.host_id;
        if (!stillMatches || !res.connected) {
            const wasAlreadyDisconnected = desktopState.activeSshHost.disconnected;
            const nextError = (res.error && res.error.trim()) ? res.error.trim() : 'SSH 隧道已断开';
            desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: nextError,
            };
            clearGuestLoadTimer();
            cancelDocking();
            stopSshHealthPoll();
            detachAllNativeTerminals();
            if (!wasAlreadyDisconnected) {
                onSshInvoluntaryDisconnect();
            } else if (isNonRetryableSshError(nextError)) {
                scheduleSshAutoReconnect();
            }
            render();
        } else if (!desktopState.activeSshHost.disconnected) {
            const prevEtag = normalizeWebAssetsEtag(desktopState.activeSshHost.web_assets_etag);
            const nextEtag = normalizeWebAssetsEtag(res.web_assets_etag);
            if (!prevEtag && nextEtag) {
                desktopState.activeSshHost = {
                    ...desktopState.activeSshHost,
                    web_assets_etag: nextEtag,
                };
            } else if (prevEtag && nextEtag && prevEtag !== nextEtag) {
                desktopState.activeSshHost = {
                    ...desktopState.activeSshHost,
                    web_assets_etag: nextEtag,
                    loadTimedOut: false,
                    error: '',
                };
                clearGuestLoadTimer();
                detachAllNativeTerminals();
                desktopState.guestReady = false;
                desktopState.guestOrigin = '';
                if (usesGuest(getCurrentPage())) {
                    render();
                    loadGuest(
                        buildSshGuestUrl(desktopState.activeSshHost),
                        getCurrentPage(),
                        false,
                        true
                    );
                } else if (guest) {
                    guest.src = 'about:blank';
                }
            }
        }
    }
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
    if (dialog?.open) renderSshAliasChips();
}

export async function refreshSshHosts(): Promise<SshHostsListResponse | null> {
    if (!window.__TAURI__?.core?.invoke) return null;
    try {
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list');
        applySshHostsList(res);
        return res;
    } catch {
        return null;
    }
}

export async function pollSshTunnelHealthOnce(): Promise<void> {
    if (sshHealthCheckInFlight || desktopState.sshBusy || !desktopState.activeSshHost || desktopState.activeSshHost.disconnected || !isHostVisible()) {
        return;
    }
    sshHealthCheckInFlight = true;
    try {
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list', { probeAssets: true });
        applySshHostsList(res);
    } catch {
        // Ignore transient IPC error while polling.
    } finally {
        sshHealthCheckInFlight = false;
    }
}

export function renderSshHostUi(): void {
    const switcherBtn = byId<HTMLButtonElement>('sidebar-host-switcher');
    const labelEl = byId('sidebar-host-label');
    const badgeEl = byId('sidebar-host-badge');
    if (switcherBtn && labelEl && badgeEl) {
        const isSsh = desktopState.activeSshHost !== null;
        const localName = desktopState.targetMode === 'remote_vps' && desktopState.targetInfo?.remote_label?.trim()
            ? desktopState.targetInfo.remote_label.trim()
            : '本机';
        const displayName = isSsh ? desktopState.activeSshHost!.name : localName;
        const state = desktopState.sshBusy
            ? 'connecting'
            : isSsh
                ? (desktopState.activeSshHost!.disconnected ? 'error' : 'online')
                : (desktopState.running && !desktopState.bootFailed ? 'online' : 'idle');

        switcherBtn.dataset.mode = isSsh ? 'ssh' : 'local';
        switcherBtn.dataset.state = state;
        switcherBtn.disabled = desktopState.sshBusy;
        switcherBtn.setAttribute('aria-expanded', String(desktopState.sshMenuOpen));
        if (labelEl.textContent !== displayName) labelEl.textContent = displayName;
        badgeEl.hidden = !isSsh;

        const tooltip = isSsh
            ? (desktopState.activeSshHost!.disconnected
                ? `SSH 连接已断开：${desktopState.activeSshHost!.name}（${desktopState.activeSshHost!.ssh_target}）`
                : `当前 SSH 主机：${desktopState.activeSshHost!.name}（${desktopState.activeSshHost!.ssh_target}），点击切换`)
            : `当前主机：${displayName}，点击切换本机或 SSH 远端主机`;
        switcherBtn.title = tooltip;
        switcherBtn.setAttribute('aria-label', tooltip);
    }

    const reconnectBar = byId('ssh-reconnect-bar');
    const reconnectText = byId('ssh-reconnect-text');
    const reconnectRetry = byId<HTMLButtonElement>('ssh-reconnect-retry');
    const reconnectLocal = byId<HTMLButtonElement>('ssh-reconnect-local');
    if (reconnectBar) {
        const showDisconnected = Boolean(desktopState.activeSshHost && desktopState.activeSshHost.disconnected);
        const showSwitchError = !showDisconnected && Boolean(desktopState.sshSwitchError);
        const showBar = showDisconnected || showSwitchError;
        reconnectBar.hidden = !showBar;
        if (showDisconnected && desktopState.activeSshHost) {
            const active = desktopState.activeSshHost;
            const baseError = active.error.trim() || 'SSH 隧道已断开';
            const nonRetryable = isNonRetryableSshError(baseError);
            const waitingOnline = !nonRetryable && (!isNavigatorOnline() || sshAutoReconnect.status === 'waiting_online');
            const scheduled = !nonRetryable && !waitingOnline && (sshAutoReconnect.status === 'scheduled' || sshAutoReconnect.status === 'paused_hidden');
            const exhausted = !nonRetryable && !waitingOnline && sshAutoReconnect.status === 'exhausted';
            if (reconnectText) {
                if (waitingOnline) {
                    reconnectText.textContent = `${active.name}：网络已断开，恢复后将自动重连`;
                } else if (exhausted) {
                    reconnectText.textContent = `${active.name}：${baseError}（自动重连未成功，请点击重新连接）`;
                } else if (scheduled) {
                    reconnectText.textContent = `${active.name}：${baseError}（将自动重连…）`;
                } else {
                    reconnectText.textContent = active.error
                        ? `${active.name}：${active.error}`
                        : `SSH 隧道已断开（${active.name}）`;
                }
            }
            if (reconnectRetry) {
                reconnectRetry.disabled = desktopState.sshBusy;
                reconnectRetry.textContent = desktopState.sshBusy
                    ? '正在重连…'
                    : scheduled
                        ? '立即重连'
                        : '重新连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = sshSwitchToLocalInFlight || (desktopState.sshBusy && !sshConnectInFlight);
                reconnectLocal.textContent = '切回本机';
            }
        } else if (showSwitchError && desktopState.sshSwitchError) {
            const currentLabel = desktopState.activeSshHost ? desktopState.activeSshHost.name : '本机';
            if (reconnectText) {
                reconnectText.textContent = `连接 ${desktopState.sshSwitchError.hostName} 失败（已保持 ${currentLabel} 连接）：${desktopState.sshSwitchError.message}`;
            }
            if (reconnectRetry) {
                reconnectRetry.disabled = desktopState.sshBusy;
                reconnectRetry.textContent = desktopState.sshBusy ? '正在连接…' : '重试连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = false;
                reconnectLocal.textContent = '关闭提示';
            }
        }
    }
    syncMenuBarStatus();
}

export function closeSshHostMenu(restoreFocus = false): void {
    if (!desktopState.sshMenuOpen) return;
    desktopState.sshMenuOpen = false;
    clearSshDeleteArm();
    const menu = byId('sidebar-host-menu');
    const trigger = byId<HTMLButtonElement>('sidebar-host-switcher');
    if (menu) menu.hidden = true;
    if (trigger) {
        trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus) trigger.focus({ preventScroll: true });
    }
    syncHostNativeTerminalOverlayState();
}

export function renderSshHostMenu(): void {
    const menu = byId('sidebar-host-menu');
    if (!menu) return;
    menu.replaceChildren();

    const localActive = desktopState.activeSshHost === null;
    const localItem = document.createElement('button');
    localItem.type = 'button';
    localItem.className = 'ssh-host-menu-item';
    localItem.setAttribute('role', 'menuitemradio');
    localItem.setAttribute('aria-checked', String(localActive));
    localItem.dataset.hostChoice = 'local';
    if (localActive) localItem.dataset.active = 'true';

    const localDot = document.createElement('span');
    localDot.className = 'ssh-host-menu-dot';
    localDot.dataset.tone = desktopState.running && !desktopState.bootFailed ? 'online' : 'idle';
    localDot.setAttribute('aria-hidden', 'true');

    const localMeta = document.createElement('span');
    localMeta.className = 'ssh-host-menu-meta';
    const localTitle = document.createElement('span');
    localTitle.className = 'ssh-host-menu-name';
    localTitle.textContent = '本机';
    const localSub = document.createElement('span');
    localSub.className = 'ssh-host-menu-sub';
    localSub.textContent = desktopState.targetMode === 'remote_vps' && desktopState.targetInfo?.remote_label?.trim()
        ? desktopState.targetInfo.remote_label.trim()
        : '此设备';
    localMeta.append(localTitle, localSub);

    const localCheck = document.createElement('span');
    localCheck.className = 'ssh-host-menu-check';
    localCheck.setAttribute('aria-hidden', 'true');
    localCheck.textContent = localActive ? '✓' : '';

    localItem.append(localDot, localMeta, localCheck);
    localItem.addEventListener('click', () => {
        closeSshHostMenu();
        if (desktopState.activeSshHost) {
            void switchToLocalHost();
        }
    });
    menu.append(localItem);

    for (const host of desktopState.sshHosts) {
        const isCurrent = desktopState.activeSshHost?.host_id === host.id;
        const isConnected = isCurrent && !desktopState.activeSshHost?.disconnected;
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
        itemBtn.disabled = desktopState.sshBusy;
        if (isCurrent) itemBtn.dataset.active = 'true';

        const dot = document.createElement('span');
        dot.className = 'ssh-host-menu-dot';
        dot.dataset.tone = isConnected ? 'online' : (isCurrent && desktopState.activeSshHost?.disconnected ? 'error' : 'idle');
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
        delBtn.disabled = desktopState.sshBusy;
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
                    if (desktopState.sshMenuOpen) renderSshHostMenu();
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

export function openSshHostMenu(): void {
    const menu = byId('sidebar-host-menu');
    const trigger = byId<HTMLButtonElement>('sidebar-host-switcher');
    if (!menu || !trigger || desktopState.sshBusy) return;
    desktopState.sshMenuOpen = true;
    clearSshDeleteArm();
    renderSshHostMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    syncHostNativeTerminalOverlayState(true);
    void refreshSshHosts();
}

export function setSshDialogError(message: string): void {
    const errEl = byId('ssh-host-error');
    if (!errEl) return;
    const clean = message.trim();
    errEl.textContent = clean;
    errEl.hidden = !clean;
}

export function renderSshAliasChips(): void {
    const block = byId('ssh-host-aliases-block');
    const container = byId('ssh-host-alias-chips');
    const targetInput = byId<HTMLInputElement>('ssh-host-target');
    const nameInput = byId<HTMLInputElement>('ssh-host-name');
    if (!block || !container) return;
    if (!desktopState.sshAliases.length) {
        block.hidden = true;
        container.replaceChildren();
        return;
    }
    block.hidden = false;
    const currentTarget = (targetInput?.value || '').trim();
    container.replaceChildren();
    for (const alias of desktopState.sshAliases) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'ssh-alias-chip';
        chip.dataset.sshAlias = alias;
        chip.textContent = alias;
        chip.setAttribute('aria-pressed', String(currentTarget === alias));
        chip.disabled = desktopState.sshBusy;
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

export function setSshDialogBusy(busyState: boolean): void {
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

export function openSshHostDialog(): void {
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

export async function connectSshHost(
    id: string,
    opts: { fromDialog?: boolean; auto?: boolean } = {}
): Promise<boolean> {
    if (desktopState.sshBusy) return false;
    if (!opts.fromDialog && !isNavigatorOnline()) {
        if (desktopState.activeSshHost && desktopState.activeSshHost.host_id === id) {
            desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: '当前网络已断开，网络恢复后将自动重连',
            };
            clearSshAutoReconnectTimer();
            sshAutoReconnect.hostId = id;
            sshAutoReconnect.status = 'waiting_online';
            sshAutoReconnect.pendingOnVisible = false;
            closeSshHostMenu();
            cancelDocking();
            stopSshHealthPoll();
            render();
            renderSshHostUi();
        } else {
            const targetHost = desktopState.sshHosts.find(h => h.id === id);
            desktopState.sshSwitchError = {
                hostId: id,
                hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
                message: '当前网络已断开，请恢复网络后重试',
            };
            closeSshHostMenu();
            renderSshHostUi();
        }
        return false;
    }
    const isAuto = Boolean(opts.auto);
    if (isAuto) {
        clearSshAutoReconnectTimer();
        sshAutoReconnect.status = 'idle';
        sshAutoReconnect.pendingOnVisible = false;
    } else {
        cancelSshAutoReconnect();
    }
    const mySeq = ++sshConnectSeq;
    sshConnectInFlight = true;
    desktopState.sshBusy = true;
    desktopState.sshSwitchError = null;
    clearGuestLoadTimer();
    stopSshHealthPoll();
    closeSshHostMenu();
    renderSshHostUi();
    let scheduleAfterFailure = false;
    try {
        const res = await invoke<SshConnectResult>('ssh_host_connect', { id });
        if (mySeq !== sshConnectSeq) {
            if (!desktopState.activeSshHost && !sshConnectInFlight) {
                void invoke<SshHostsListResponse>('ssh_host_disconnect').catch(() => {});
            }
            return false;
        }
        cancelSshAutoReconnect();
        desktopState.sshSwitchError = null;
        desktopState.activeSshHost = {
            host_id: res.host_id,
            name: res.name,
            ssh_target: res.ssh_target,
            origin: res.origin,
            token: res.token,
            remote_port: res.remote_port,
            local_port: res.local_port,
            web_assets_etag: normalizeWebAssetsEtag(res.web_assets_etag),
            disconnected: false,
            loadTimedOut: false,
            error: '',
        };
        clearGuestLoadTimer();
        detachAllNativeTerminals();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        guest?.removeAttribute('src');
        resetHostNodeCaches();
        navigation.setTerminalBadge?.({ count: 0, unread: false });
        updateMenuBarTerminalCounts({ count: 0, blockedCount: 0, workingCount: 0, doneCount: 0 });

        const targetPage = SSH_GUEST_PAGES.has(getCurrentPage()) ? getCurrentPage() : 'terminal';
        setCurrentPage(targetPage);
        desktopState.verified = true;
        desktopState.ready = true;
        desktopState.running = true;
        desktopState.busy = false;
        desktopState.stopping = false;
        desktopState.starting = false;
        desktopState.startFailed = false;
        desktopState.bootFailed = false;
        desktopState.runtimeHealth = {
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
        loadGuest(buildSshGuestUrl(desktopState.activeSshHost), getCurrentPage(), false, true);
        void refreshSshHosts();
        return true;
    } catch (error) {
        if (mySeq !== sshConnectSeq) {
            return false;
        }
        const msg = String(error || '无法建立 SSH 隧道');
        if (opts.fromDialog) {
            throw new Error(msg);
        }
        if (desktopState.activeSshHost && desktopState.activeSshHost.host_id === id) {
            desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: msg,
            };
            sshAutoReconnect.hostId = id;
            if (isAuto) {
                sshAutoReconnect.attempts += 1;
            } else {
                sshAutoReconnect.attempts = 0;
            }
            scheduleAfterFailure = true;
            cancelDocking();
            render();
        } else {
            const targetHost = desktopState.sshHosts.find(h => h.id === id);
            desktopState.sshSwitchError = {
                hostId: id,
                hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
                message: msg,
            };
        }
        return false;
    } finally {
        if (mySeq === sshConnectSeq) {
            sshConnectInFlight = false;
            const resetAfterBusy = sshAutoReconnect.resetAttemptsAfterBusy;
            sshAutoReconnect.resetAttemptsAfterBusy = false;
            desktopState.sshBusy = false;
            if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
                cancelSshAutoReconnect();
                startSshHealthPoll();
            } else {
                stopSshHealthPoll();
                if (scheduleAfterFailure) {
                    scheduleSshAutoReconnect(
                        resetAfterBusy
                            ? { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS }
                            : undefined
                    );
                }
            }
            renderSshHostUi();
        }
    }
}

export async function switchToLocalHost(): Promise<void> {
    if (sshSwitchToLocalInFlight) return;
    const preemptingConnect = sshConnectInFlight;
    if (desktopState.sshBusy && !preemptingConnect) return;
    if (preemptingConnect) {
        sshConnectSeq += 1;
        sshConnectInFlight = false;
        sshAutoReconnect.resetAttemptsAfterBusy = false;
    }
    cancelSshAutoReconnect();
    desktopState.sshSwitchError = null;
    closeSshHostMenu();
    stopSshHealthPoll();
    if (!desktopState.activeSshHost) {
        if (preemptingConnect) {
            desktopState.sshBusy = false;
        }
        renderSshHostUi();
        return;
    }

    sshSwitchToLocalInFlight = true;
    desktopState.sshBusy = true;
    clearGuestLoadTimer();
    stopSshHealthPoll();
    detachAllNativeTerminals();
    desktopState.guestReady = false;
    desktopState.guestOrigin = '';
    renderSshHostUi();
    try {
        if (preemptingConnect) {
            void invoke<SshHostsListResponse>('ssh_host_disconnect').catch(() => {});
        } else {
            try {
                const list = await invoke<SshHostsListResponse>('ssh_host_disconnect');
                desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : desktopState.sshHosts;
                desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
            } catch {
                // Best-effort disconnect.
            }
        }
        desktopState.activeSshHost = null;
        cancelSshAutoReconnect();
        clearGuestLoadTimer();
        stopSshHealthPoll();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        guest?.removeAttribute('src');
        resetHostNodeCaches();
        navigation.setTerminalBadge?.({ count: 0, unread: false });
        updateMenuBarTerminalCounts({ count: 0, blockedCount: 0, workingCount: 0, doneCount: 0 });

        if (desktopState.targetMode === 'local_host') {
            try {
                const started = await invoke<HostTargetView>('host_start_local');
                desktopState.targetInfo = started;
                syncTargetUi(started);
                desktopState.verified = true;
                desktopState.ready = true;
                desktopState.running = true;
                desktopState.bootFailed = false;
                desktopState.runtimeHealth = { vm_running: true, node_running: true };
                render();
                if (usesGuest(getCurrentPage())) {
                    beginDocking('stage', '切回本机');
                    loadGuest(buildTargetGuestUrl(started), getCurrentPage(), false, false);
                } else {
                    syncHostCatRelayPanel(true);
                    syncHostWorkspaceConfigPanel(true);
                }
            } catch (error) {
                desktopState.running = false;
                desktopState.bootFailed = true;
                if (status) status.textContent = String(error);
                render();
            }
        } else if (desktopState.targetMode === 'remote_vps') {
            const view = await invoke<HostTargetView>('host_target_get').catch(() => desktopState.targetInfo);
            if (view) {
                desktopState.targetInfo = view;
                syncTargetUi(view);
            }
            desktopState.running = Boolean(desktopState.targetInfo?.active_url) && desktopState.targetInfo?.healthy !== false;
            desktopState.bootFailed = !desktopState.running;
            render();
            if (usesGuest(getCurrentPage()) && desktopState.targetInfo?.active_url) {
                beginDocking('stage', '连接远程节点');
                loadGuest(buildTargetGuestUrl(desktopState.targetInfo), getCurrentPage(), false, false);
            } else {
                syncHostCatRelayPanel(true);
                syncHostWorkspaceConfigPanel(true);
            }
        } else {
            render();
            if (usesGuest(getCurrentPage())) {
                void openPage(getCurrentPage());
            }
        }
    } finally {
        sshSwitchToLocalInFlight = false;
        desktopState.sshBusy = false;
        if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
            startSshHealthPoll();
        } else {
            stopSshHealthPoll();
        }
        renderSshHostUi();
    }
}

export async function deleteSshHost(id: string): Promise<void> {
    if (desktopState.sshBusy) return;
    const wasActive = desktopState.activeSshHost?.host_id === id;
    if (wasActive) {
        cancelSshAutoReconnect();
    }
    if (desktopState.sshSwitchError?.hostId === id) {
        desktopState.sshSwitchError = null;
    }
    desktopState.sshBusy = true;
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    let shouldSwitchLocal = false;
    try {
        const list = await invoke<SshHostsListResponse>('ssh_host_delete', { id });
        desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : [];
        desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
        if (wasActive) {
            closeSshHostMenu();
            shouldSwitchLocal = true;
        }
    } catch (error) {
        const targetHost = desktopState.sshHosts.find(h => h.id === id);
        desktopState.sshSwitchError = {
            hostId: id,
            hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
            message: '删除失败：' + String(error),
        };
    } finally {
        desktopState.sshBusy = false;
        renderSshHostUi();
        if (desktopState.sshMenuOpen) renderSshHostMenu();
    }
    if (shouldSwitchLocal) {
        await switchToLocalHost();
    }
}

export function initSshHosts(): void {
    window.addEventListener('online', handleSshNetworkOnline);
    window.addEventListener('offline', handleSshNetworkOffline);

    byId('sidebar-host-switcher')?.addEventListener('click', event => {
        event.stopPropagation();
        if (desktopState.sshMenuOpen) closeSshHostMenu();
        else openSshHostMenu();
    });

    document.addEventListener('click', event => {
        if (!desktopState.sshMenuOpen) return;
        const wrap = byId('sidebar-host-switcher-wrap');
        const target = event.target;
        if (wrap && target instanceof Node && wrap.contains(target)) return;
        closeSshHostMenu();
    });

    byId('ssh-reconnect-retry')?.addEventListener('click', () => {
        if (desktopState.activeSshHost && desktopState.activeSshHost.disconnected) {
            void connectSshHost(desktopState.activeSshHost.host_id);
        } else if (desktopState.sshSwitchError) {
            void connectSshHost(desktopState.sshSwitchError.hostId);
        }
    });

    byId('ssh-reconnect-local')?.addEventListener('click', () => {
        if (desktopState.activeSshHost && desktopState.activeSshHost.disconnected) {
            void switchToLocalHost();
        } else if (desktopState.sshSwitchError) {
            desktopState.sshSwitchError = null;
            renderSshHostUi();
        }
    });

    byId<HTMLDialogElement>('ssh-host-dialog')?.addEventListener('cancel', event => {
        if (desktopState.sshBusy) event.preventDefault();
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
        if (desktopState.sshBusy) return;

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
}
