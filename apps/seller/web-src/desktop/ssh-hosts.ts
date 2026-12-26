import { byId, guest, invoke, navigation, status } from './dom';
import { desktopState, usesGuest } from './state';
import { beginDocking, cancelDocking } from './docking';
import { buildSshGuestUrl, buildTargetGuestUrl, syncTargetUi } from './host-target';
import { clearGuestLoadTimer, clearPendingTerminalAttach, isHostVisible, loadGuest, sendToGuest } from './guest-bridge';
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
    SshHostView,
    TerminalHostInfo,
} from './types';

let sshDeleteArmedId: string | null = null;
let sshDeleteArmTimer = 0;
let sshHealthPollTimer = 0;
let sshHealthCheckInFlight = false;
let sshDialogEditingId: string | null = null;
let sshDialogEditingOriginal: SshHostView | null = null;
let sshDialogConnectingHostId: string | null = null;
let sshDialogAutoFilledName = '';
let sshConnectSeq = 0;
let sshConnectInFlight = false;
let sshSwitchToLocalInFlight = false;
let pendingSwitchHost: { id: string; name: string; seq: number } | null = null;
const connectingHostIds = new Set<string>();
const backgroundConnectingHostIds = new Set<string>();
const backgroundConnectGen = new Map<string, number>();
const backgroundConnectInFlight = new Map<string, Promise<{ ok: boolean; error?: string }>>();
const explicitlyDisconnectedHostIds = new Set<string>();
const droppedHostIds = new Set<string>();
const disconnectingHostIds = new Set<string>();
const deletingHostIds = new Set<string>();
let hasLoadedSshHostsRoster = false;
let sshHostsListEpoch = 0;

const SSH_AUTOCONNECT_STORAGE_KEY = 'modelcat.ssh.autoconnect.v1';
const SSH_AUTOCONNECT_MAX_HOSTS = 16;
let hasTriggeredStartupSshReconnect = false;
let startupOnlineRetryBound = false;

export function loadPersistedSshAutoConnectIds(): string[] {
    try {
        const raw = localStorage.getItem(SSH_AUTOCONNECT_STORAGE_KEY);
        if (!raw) return [];
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const result: string[] = [];
        const seen = new Set<string>();
        for (const item of parsed) {
            if (typeof item !== 'string') continue;
            const trimmed = item.trim();
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            result.push(trimmed);
            if (result.length >= SSH_AUTOCONNECT_MAX_HOSTS) break;
        }
        return result;
    } catch {
        return [];
    }
}

function savePersistedSshAutoConnectIds(ids: string[]): void {
    try {
        const clean: string[] = [];
        const seen = new Set<string>();
        for (const id of ids) {
            const trimmed = typeof id === 'string' ? id.trim() : '';
            if (!trimmed || seen.has(trimmed)) continue;
            seen.add(trimmed);
            clean.push(trimmed);
        }
        const capped = clean.length > SSH_AUTOCONNECT_MAX_HOSTS
            ? clean.slice(clean.length - SSH_AUTOCONNECT_MAX_HOSTS)
            : clean;
        localStorage.setItem(SSH_AUTOCONNECT_STORAGE_KEY, JSON.stringify(capped));
    } catch {
        // Ignore storage write errors
    }
}

export function rememberSshAutoConnectHost(id: string): void {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed) return;
    const current = loadPersistedSshAutoConnectIds();
    const filtered = current.filter(existing => existing !== trimmed);
    filtered.push(trimmed);
    savePersistedSshAutoConnectIds(filtered);
}

export function forgetSshAutoConnectHost(id: string): void {
    const trimmed = typeof id === 'string' ? id.trim() : '';
    if (!trimmed) return;
    const current = loadPersistedSshAutoConnectIds();
    if (!current.includes(trimmed)) return;
    savePersistedSshAutoConnectIds(current.filter(existing => existing !== trimmed));
}

export function pruneSshAutoConnectHosts(validIds: ReadonlySet<string>): void {
    const current = loadPersistedSshAutoConnectIds();
    if (current.length === 0) return;
    const next = current.filter(id => validIds.has(id));
    if (next.length !== current.length) {
        savePersistedSshAutoConnectIds(next);
    }
}

function triggerStartupSshAutoReconnect(): void {
    if (hasTriggeredStartupSshReconnect) return;
    const persistedIds = loadPersistedSshAutoConnectIds();
    if (persistedIds.length === 0) {
        hasTriggeredStartupSshReconnect = true;
        return;
    }
    if (!isNavigatorOnline()) {
        if (!startupOnlineRetryBound) {
            startupOnlineRetryBound = true;
            window.addEventListener(
                'online',
                () => {
                    startupOnlineRetryBound = false;
                    triggerStartupSshAutoReconnect();
                },
                { once: true }
            );
        }
        return;
    }
    hasTriggeredStartupSshReconnect = true;
    for (const id of persistedIds) {
        const host = desktopState.sshHosts.find(h => h.id === id);
        if (!host) continue;
        if (host.connected) continue;
        if (desktopState.activeSshHost?.host_id === id) continue;
        if (explicitlyDisconnectedHostIds.has(id)) continue;
        if (connectingHostIds.has(id) || backgroundConnectingHostIds.has(id)) continue;
        void connectSshHostInBackground(id, { activateSidebar: false, auto: true });
    }
}

function bumpBackgroundConnectGen(hostId: string): number {
    const next = (backgroundConnectGen.get(hostId) ?? 0) + 1;
    backgroundConnectGen.set(hostId, next);
    return next;
}

interface BackgroundReconnectEntry {
    timer: number;
    attempts: number;
    status: SshAutoReconnectStatus;
    pendingOnVisible: boolean;
}

const backgroundReconnectTimers = new Map<string, BackgroundReconnectEntry>();

const EDIT_HOST_ICON_SVG =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.6 12.6 2.5 13.5l.9-3.1 7.9-7.7Z"/>' +
    '</svg>';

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

function clearBackgroundReconnectTimer(entry: BackgroundReconnectEntry): void {
    clearTimeout(entry.timer);
    entry.timer = 0;
}

export function cancelBackgroundSshReconnect(hostId?: string): void {
    if (hostId) {
        const entry = backgroundReconnectTimers.get(hostId);
        if (entry) {
            clearBackgroundReconnectTimer(entry);
            backgroundReconnectTimers.delete(hostId);
        }
        return;
    }
    for (const entry of backgroundReconnectTimers.values()) {
        clearBackgroundReconnectTimer(entry);
    }
    backgroundReconnectTimers.clear();
}

function scheduleBackgroundSshReconnect(
    hostId: string,
    opts: { resetAttempts?: boolean; delayMs?: number } = {}
): void {
    if (!hostId) return;
    if (desktopState.activeSshHost?.host_id === hostId) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    if (explicitlyDisconnectedHostIds.has(hostId) || !droppedHostIds.has(hostId)) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    const hostRecord = desktopState.sshHosts.find(h => h.id === hostId);
    if (!hostRecord || hostRecord.connected) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    if (connectingHostIds.has(hostId) || backgroundConnectingHostIds.has(hostId)) {
        const existing = backgroundReconnectTimers.get(hostId);
        if (existing) clearBackgroundReconnectTimer(existing);
        return;
    }
    let entry = backgroundReconnectTimers.get(hostId);
    if (!entry || opts.resetAttempts) {
        if (entry) clearBackgroundReconnectTimer(entry);
        entry = {
            timer: 0,
            attempts: 0,
            status: 'idle',
            pendingOnVisible: false,
        };
        backgroundReconnectTimers.set(hostId, entry);
    }
    if (isNonRetryableSshError(hostRecord.error || '')) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'non_retryable';
        entry.pendingOnVisible = false;
        return;
    }
    if (!isNavigatorOnline()) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'waiting_online';
        entry.pendingOnVisible = false;
        return;
    }
    if (entry.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'exhausted';
        entry.pendingOnVisible = false;
        return;
    }
    if (!isHostVisible()) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'paused_hidden';
        entry.pendingOnVisible = true;
        return;
    }
    clearBackgroundReconnectTimer(entry);
    const delayMs = opts.delayMs ?? SSH_AUTO_RECONNECT_BACKOFF_MS[entry.attempts];
    entry.status = 'scheduled';
    entry.pendingOnVisible = false;
    entry.timer = window.setTimeout(() => {
        const latest = backgroundReconnectTimers.get(hostId);
        if (!latest) return;
        latest.timer = 0;
        void runBackgroundSshReconnectAttempt(hostId);
    }, delayMs);
}

async function runBackgroundSshReconnectAttempt(hostId: string): Promise<void> {
    const entry = backgroundReconnectTimers.get(hostId);
    if (!entry) return;
    if (
        desktopState.activeSshHost?.host_id === hostId
        || explicitlyDisconnectedHostIds.has(hostId)
        || !droppedHostIds.has(hostId)
    ) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    const hostRecord = desktopState.sshHosts.find(h => h.id === hostId);
    if (!hostRecord || hostRecord.connected) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    if (connectingHostIds.has(hostId) || backgroundConnectingHostIds.has(hostId)) {
        return;
    }
    if (isNonRetryableSshError(hostRecord.error || '')) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'non_retryable';
        return;
    }
    if (!isNavigatorOnline()) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'waiting_online';
        return;
    }
    if (!isHostVisible()) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'paused_hidden';
        entry.pendingOnVisible = true;
        return;
    }
    if (entry.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
        clearBackgroundReconnectTimer(entry);
        entry.status = 'exhausted';
        return;
    }
    const res = await connectSshHostInBackground(hostId, { activateSidebar: false, auto: true });
    if (res.ok) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    const latest = backgroundReconnectTimers.get(hostId);
    if (!latest || explicitlyDisconnectedHostIds.has(hostId) || !droppedHostIds.has(hostId)) {
        cancelBackgroundSshReconnect(hostId);
        return;
    }
    latest.attempts += 1;
    if (isNonRetryableSshError(res.error || '')) {
        clearBackgroundReconnectTimer(latest);
        latest.status = 'non_retryable';
        return;
    }
    scheduleBackgroundSshReconnect(hostId);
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
    for (const entry of backgroundReconnectTimers.values()) {
        if (entry.status === 'scheduled') {
            clearBackgroundReconnectTimer(entry);
            entry.status = 'paused_hidden';
            entry.pendingOnVisible = true;
        }
    }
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
    for (const hostId of droppedHostIds) {
        if (desktopState.activeSshHost?.host_id === hostId) continue;
        if (explicitlyDisconnectedHostIds.has(hostId)) continue;
        const entry = backgroundReconnectTimers.get(hostId);
        if (entry && entry.status === 'non_retryable') continue;
        scheduleBackgroundSshReconnect(hostId, { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    }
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
    if (hasAnyConnectedSshTunnel() && isHostVisible() && !desktopState.sshBusy) {
        void probeAllSshTunnelsOnce();
    }
    for (const hostId of droppedHostIds) {
        if (desktopState.activeSshHost?.host_id === hostId) continue;
        if (explicitlyDisconnectedHostIds.has(hostId)) continue;
        if (!isNavigatorOnline()) continue;
        scheduleBackgroundSshReconnect(hostId, { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    }
    const active = desktopState.activeSshHost;
    if (!active) return;
    if (desktopState.sshBusy) {
        sshAutoReconnect.resetAttemptsAfterBusy = true;
        return;
    }
    if (!active.disconnected) {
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
    for (const [hostId, entry] of backgroundReconnectTimers.entries()) {
        clearBackgroundReconnectTimer(entry);
        entry.pendingOnVisible = false;
        const hostRecord = desktopState.sshHosts.find(h => h.id === hostId);
        if (!isNonRetryableSshError(hostRecord?.error || '')) {
            entry.status = 'waiting_online';
        }
    }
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

export function isGuestOnLocalOrigin(): boolean {
    if (desktopState.targetMode !== 'local_host' || !desktopState.guestReady || !desktopState.guestOrigin) {
        return false;
    }
    const localUrl = desktopState.targetInfo?.active_url;
    if (!localUrl) return false;
    try {
        return new URL(localUrl).origin === desktopState.guestOrigin;
    } catch {
        return false;
    }
}

export function hasAnyConnectedSshTunnel(): boolean {
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) return true;
    return desktopState.sshHosts.some(h => Boolean(h.connected));
}

export function buildTerminalHostsPayload(): { hosts: TerminalHostInfo[]; activeHostId: string } {
    const localLabel = desktopState.targetMode === 'remote_vps' && desktopState.targetInfo?.remote_label?.trim()
        ? desktopState.targetInfo.remote_label.trim()
        : '本机';
    const hosts: TerminalHostInfo[] = [
        {
            id: 'local',
            label: localLabel,
            kind: 'local',
            connected: desktopState.targetMode === 'local_host'
                ? Boolean(desktopState.running && !desktopState.bootFailed)
                : Boolean(desktopState.running && !desktopState.bootFailed),
        },
    ];
    for (const h of desktopState.sshHosts) {
        const isActive = desktopState.activeSshHost?.host_id === h.id;
        const isActiveDisconnected = Boolean(isActive && desktopState.activeSshHost?.disconnected);
        const isActiveConnected = Boolean(isActive && !desktopState.activeSshHost?.disconnected);
        const isConnected = isActiveDisconnected ? false : (isActiveConnected || Boolean(h.connected));
        let disconnectReason: 'explicit' | 'dropped' | undefined;
        if (!isConnected) {
            if (explicitlyDisconnectedHostIds.has(h.id)) {
                disconnectReason = 'explicit';
            } else if (droppedHostIds.has(h.id) || isActiveDisconnected) {
                disconnectReason = 'dropped';
            }
        }
        hosts.push({
            id: h.id,
            label: h.name,
            kind: 'ssh',
            sshTarget: h.ssh_target,
            connected: isConnected,
            connecting: connectingHostIds.has(h.id) || backgroundConnectingHostIds.has(h.id),
            error: isActiveDisconnected
                ? (desktopState.activeSshHost?.error || h.error || undefined)
                : (h.error || undefined),
            ...(disconnectReason ? { disconnectReason } : {}),
        });
    }
    const activeHostId = desktopState.activeSshHost?.host_id ?? 'local';
    return { hosts, activeHostId };
}

export function sendHostsUpdatedToGuest(): void {
    if (!desktopState.guestReady) return;
    const payload = buildTerminalHostsPayload();
    sendToGuest({
        type: 'modelcat:hosts-updated',
        hosts: payload.hosts,
        activeHostId: payload.activeHostId,
        hostsLoaded: hasLoadedSshHostsRoster,
    });
}

export function stopSshHealthPoll(): void {
    clearInterval(sshHealthPollTimer);
    sshHealthPollTimer = 0;
}

export function startSshHealthPoll(): void {
    stopSshHealthPoll();
    if (!hasAnyConnectedSshTunnel() || !isHostVisible()) return;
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
    hasLoadedSshHostsRoster = true;
    const prevConnectedIds = new Set<string>();
    for (const prev of desktopState.sshHosts) {
        if (prev.connected) prevConnectedIds.add(prev.id);
    }
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
        prevConnectedIds.add(desktopState.activeSshHost.host_id);
    }

    desktopState.sshHosts = Array.isArray(res.hosts) ? res.hosts : [];
    desktopState.sshAliases = Array.isArray(res.ssh_aliases) ? res.ssh_aliases : [];

    const validHostIds = new Set(desktopState.sshHosts.map(h => h.id));
    pruneSshAutoConnectHosts(validHostIds);
    for (const id of Array.from(droppedHostIds)) {
        if (!validHostIds.has(id)) {
            droppedHostIds.delete(id);
            cancelBackgroundSshReconnect(id);
        }
    }
    for (const id of Array.from(explicitlyDisconnectedHostIds)) {
        if (!validHostIds.has(id)) {
            explicitlyDisconnectedHostIds.delete(id);
        }
    }

    for (const h of desktopState.sshHosts) {
        if (h.connected) {
            if (disconnectingHostIds.has(h.id) || deletingHostIds.has(h.id)) {
                continue;
            }
            if (!explicitlyDisconnectedHostIds.has(h.id)) {
                rememberSshAutoConnectHost(h.id);
            }
            explicitlyDisconnectedHostIds.delete(h.id);
            droppedHostIds.delete(h.id);
            cancelBackgroundSshReconnect(h.id);
        } else if (
            prevConnectedIds.has(h.id)
            && !explicitlyDisconnectedHostIds.has(h.id)
            && !disconnectingHostIds.has(h.id)
            && !deletingHostIds.has(h.id)
        ) {
            droppedHostIds.add(h.id);
            if (desktopState.activeSshHost?.host_id !== h.id) {
                scheduleBackgroundSshReconnect(h.id, { resetAttempts: true });
            }
        }
    }

    if (desktopState.activeSshHost) {
        const updatedRecord = desktopState.sshHosts.find(h => h.id === desktopState.activeSshHost?.host_id);
        if (updatedRecord && updatedRecord.name && updatedRecord.name !== desktopState.activeSshHost.name) {
            desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                name: updatedRecord.name,
                ssh_target: updatedRecord.ssh_target,
            };
        }
    }
    if (desktopState.activeSshHost && !desktopState.sshBusy) {
        const stillMatches = res.active_host_id === desktopState.activeSshHost.host_id;
        if (!stillMatches || !res.connected) {
            const wasAlreadyDisconnected = desktopState.activeSshHost.disconnected;
            const nextError = (res.error && res.error.trim()) ? res.error.trim() : 'SSH 隧道已断开';
            if (!explicitlyDisconnectedHostIds.has(desktopState.activeSshHost.host_id)) {
                droppedHostIds.add(desktopState.activeSshHost.host_id);
            }
            desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: nextError,
            };
            const hostedOnThisSsh = desktopState.guestOrigin === desktopState.activeSshHost.origin;
            if (hostedOnThisSsh) {
                clearGuestLoadTimer();
                cancelDocking();
                detachAllNativeTerminals();
            }
            if (!hasAnyConnectedSshTunnel()) {
                stopSshHealthPoll();
            }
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
                if (desktopState.guestOrigin === desktopState.activeSshHost.origin) {
                    clearGuestLoadTimer();
                    detachAllNativeTerminals();
                    desktopState.guestReady = false;
                    desktopState.guestOrigin = '';
                    if (usesGuest(getCurrentPage()) && getCurrentPage() !== 'terminal') {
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
    }
    if (hasAnyConnectedSshTunnel() && isHostVisible() && !sshHealthPollTimer) {
        startSshHealthPoll();
    } else if (!hasAnyConnectedSshTunnel()) {
        stopSshHealthPoll();
    }
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
    if (dialog?.open) renderSshAliasChips();
    sendHostsUpdatedToGuest();
}

export async function refreshSshHosts(): Promise<SshHostsListResponse | null> {
    if (!window.__TAURI__?.core?.invoke) {
        if (!hasLoadedSshHostsRoster) {
            hasLoadedSshHostsRoster = true;
            sendHostsUpdatedToGuest();
        }
        return null;
    }
    const reqEpoch = sshHostsListEpoch;
    let applied = false;
    try {
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list');
        if (reqEpoch !== sshHostsListEpoch) {
            return null;
        }
        applySshHostsList(res);
        applied = true;
        if (res && Array.isArray(res.hosts)) {
            triggerStartupSshAutoReconnect();
        }
        return res;
    } catch {
        return null;
    } finally {
        const wasLoaded = hasLoadedSshHostsRoster;
        hasLoadedSshHostsRoster = true;
        if (!wasLoaded && !applied) {
            sendHostsUpdatedToGuest();
        }
    }
}

export async function pollSshTunnelHealthOnce(): Promise<void> {
    if (sshHealthCheckInFlight || desktopState.sshBusy || !hasAnyConnectedSshTunnel() || !isHostVisible()) {
        return;
    }
    sshHealthCheckInFlight = true;
    const reqEpoch = sshHostsListEpoch;
    try {
        const probeAssets = Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
        const res = await invoke<SshHostsListResponse>('ssh_hosts_list', { probeAssets });
        if (reqEpoch !== sshHostsListEpoch) return;
        applySshHostsList(res);
    } catch {
        // Ignore transient IPC error while polling.
    } finally {
        sshHealthCheckInFlight = false;
    }
}

export async function probeAllSshTunnelsOnce(): Promise<void> {
    if (sshHealthCheckInFlight || desktopState.sshBusy || !hasAnyConnectedSshTunnel() || !isHostVisible()) {
        return;
    }
    sshHealthCheckInFlight = true;
    const reqEpoch = sshHostsListEpoch;
    try {
        let res: SshHostsListResponse | null | undefined = null;
        try {
            res = await invoke<SshHostsListResponse>('ssh_host_probe_all');
        } catch {
            res = null;
        }
        if (reqEpoch !== sshHostsListEpoch) return;
        if (!res || !Array.isArray(res.hosts)) {
            const probeAssets = Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
            res = await invoke<SshHostsListResponse>('ssh_hosts_list', { probeAssets });
        }
        if (reqEpoch !== sshHostsListEpoch) return;
        applySshHostsList(res);
    } catch {
        // Ignore transient IPC error while probing.
    } finally {
        sshHealthCheckInFlight = false;
    }
}

export async function cancelSshConnect(hostId?: string | null): Promise<void> {
    const targetId = typeof hostId === 'string' && hostId.trim() ? hostId.trim() : null;
    if (!targetId || pendingSwitchHost?.id === targetId) {
        if (pendingSwitchHost || sshConnectInFlight) {
            sshConnectSeq += 1;
            sshConnectInFlight = false;
            pendingSwitchHost = null;
            sshAutoReconnect.resetAttemptsAfterBusy = false;
        }
    }
    if (targetId) {
        bumpBackgroundConnectGen(targetId);
        backgroundConnectInFlight.delete(targetId);
        connectingHostIds.delete(targetId);
        backgroundConnectingHostIds.delete(targetId);
        if (sshDialogConnectingHostId === targetId) {
            sshDialogConnectingHostId = null;
        }
    } else {
        for (const id of backgroundConnectingHostIds) {
            bumpBackgroundConnectGen(id);
        }
        backgroundConnectInFlight.clear();
        connectingHostIds.clear();
        backgroundConnectingHostIds.clear();
        sshDialogConnectingHostId = null;
    }
    desktopState.sshBusy = sshSwitchToLocalInFlight;
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    sendHostsUpdatedToGuest();
    try {
        await invoke<boolean>('ssh_host_cancel_connect', { id: targetId });
    } catch {
        // Best-effort cancellation (e.g. mock test environments without ssh_host_cancel_connect).
    }
}

export function renderSshHostUi(): void {
    const switcherBtn = byId<HTMLButtonElement>('sidebar-host-switcher');
    const labelEl = byId('sidebar-host-label');
    const badgeEl = byId('sidebar-host-badge');
    const isConnectingAny = pendingSwitchHost !== null || connectingHostIds.size > 0;
    if (switcherBtn && labelEl && badgeEl) {
        const isSsh = desktopState.activeSshHost !== null;
        const localName = desktopState.targetMode === 'remote_vps' && desktopState.targetInfo?.remote_label?.trim()
            ? desktopState.targetInfo.remote_label.trim()
            : '本机';
        const displayName = isSsh ? desktopState.activeSshHost!.name : localName;
        const state = (sshSwitchToLocalInFlight || isConnectingAny || desktopState.sshBusy)
            ? 'connecting'
            : isSsh
                ? (desktopState.activeSshHost!.disconnected ? 'error' : 'online')
                : (desktopState.running && !desktopState.bootFailed ? 'online' : 'idle');

        switcherBtn.dataset.mode = isSsh ? 'ssh' : 'local';
        switcherBtn.dataset.state = state;
        // NEVER disable the host switcher while an SSH host is connecting (Bug #3):
        // the user must always be able to switch hosts, cancel, or keep working!
        switcherBtn.disabled = sshSwitchToLocalInFlight;
        switcherBtn.setAttribute('aria-expanded', String(desktopState.sshMenuOpen));
        if (labelEl.textContent !== displayName) labelEl.textContent = displayName;
        badgeEl.hidden = !isSsh;

        const tooltip = pendingSwitchHost
            ? `正在连接 ${pendingSwitchHost.name}… 点击可切换其他主机或取消`
            : isSsh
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
        const showConnecting = Boolean(pendingSwitchHost);
        const showDisconnected = !showConnecting && Boolean(desktopState.activeSshHost && desktopState.activeSshHost.disconnected);
        const showSwitchError = !showConnecting && !showDisconnected && Boolean(desktopState.sshSwitchError);
        const showBar = showConnecting || showDisconnected || showSwitchError;
        reconnectBar.hidden = !showBar;
        if (showConnecting && pendingSwitchHost) {
            const reconnectingDisconnectedActive = Boolean(
                desktopState.activeSshHost
                && desktopState.activeSshHost.disconnected
                && desktopState.activeSshHost.host_id === pendingSwitchHost.id
            );
            reconnectBar.dataset.tone = 'connecting';
            if (reconnectText) {
                reconnectText.textContent = reconnectingDisconnectedActive
                    ? `正在重连 ${pendingSwitchHost.name}…`
                    : `正在连接 ${pendingSwitchHost.name}…`;
            }
            if (reconnectRetry) {
                reconnectRetry.hidden = !reconnectingDisconnectedActive;
                reconnectRetry.disabled = true;
                reconnectRetry.textContent = '正在重连…';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = sshSwitchToLocalInFlight;
                reconnectLocal.textContent = reconnectingDisconnectedActive ? '切回本机' : '取消连接';
                reconnectLocal.dataset.action = reconnectingDisconnectedActive ? 'switch-local' : 'cancel-connect';
            }
        } else if (showDisconnected && desktopState.activeSshHost) {
            delete reconnectBar.dataset.tone;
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
                reconnectRetry.hidden = false;
                reconnectRetry.disabled = sshSwitchToLocalInFlight;
                reconnectRetry.textContent = scheduled ? '立即重连' : '重新连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = sshSwitchToLocalInFlight;
                reconnectLocal.textContent = '切回本机';
                delete reconnectLocal.dataset.action;
            }
        } else if (showSwitchError && desktopState.sshSwitchError) {
            delete reconnectBar.dataset.tone;
            const currentLabel = desktopState.activeSshHost ? desktopState.activeSshHost.name : '本机';
            if (reconnectText) {
                reconnectText.textContent = `连接 ${desktopState.sshSwitchError.hostName} 失败（已保持 ${currentLabel} 连接）：${desktopState.sshSwitchError.message}`;
            }
            if (reconnectRetry) {
                reconnectRetry.hidden = false;
                reconnectRetry.disabled = sshSwitchToLocalInFlight;
                reconnectRetry.textContent = '重试连接';
            }
            if (reconnectLocal) {
                reconnectLocal.disabled = false;
                reconnectLocal.textContent = '关闭提示';
                delete reconnectLocal.dataset.action;
            }
        } else {
            delete reconnectBar.dataset.tone;
            if (reconnectRetry) reconnectRetry.hidden = false;
            if (reconnectLocal) delete reconnectLocal.dataset.action;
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
        if (pendingSwitchHost) {
            void cancelSshConnect(pendingSwitchHost.id);
        }
        if (desktopState.activeSshHost) {
            void switchToLocalHost({ disconnectActive: false });
        }
    });
    menu.append(localItem);

    for (const host of desktopState.sshHosts) {
        const isCurrent = desktopState.activeSshHost?.host_id === host.id;
        const isCurrentDisconnected = isCurrent && Boolean(desktopState.activeSshHost?.disconnected);
        const isTunnelLive = isCurrent
            ? !desktopState.activeSshHost?.disconnected
            : Boolean(host.connected);
        const isConnecting = connectingHostIds.has(host.id) || backgroundConnectingHostIds.has(host.id);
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
        itemBtn.disabled = sshSwitchToLocalInFlight;
        if (isCurrent) itemBtn.dataset.active = 'true';

        const dot = document.createElement('span');
        dot.className = 'ssh-host-menu-dot';
        dot.dataset.tone = isConnecting
            ? 'connecting'
            : isTunnelLive
                ? 'online'
                : (isCurrentDisconnected ? 'error' : 'idle');
        dot.setAttribute('aria-hidden', 'true');

        const meta = document.createElement('span');
        meta.className = 'ssh-host-menu-meta';
        const nameEl = document.createElement('span');
        nameEl.className = 'ssh-host-menu-name';
        nameEl.textContent = host.name;
        meta.append(nameEl);
        const trimmedName = host.name.trim();
        const trimmedTarget = host.ssh_target.trim();
        const hasCustomPort = Boolean(host.ssh_port && host.ssh_port !== 22);
        const sameNameAndTarget = trimmedName === trimmedTarget;
        const subText = isConnecting
            ? (sameNameAndTarget ? '正在连接…' : `正在连接 ${trimmedTarget}…`)
            : sameNameAndTarget
                ? (hasCustomPort ? `端口 ${host.ssh_port}` : '')
                : (hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget);
        if (subText) {
            const subEl = document.createElement('span');
            subEl.className = 'ssh-host-menu-sub';
            subEl.textContent = subText;
            meta.append(subEl);
        }
        itemBtn.title = sameNameAndTarget
            ? (hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget)
            : `${trimmedName} (${hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget})`;

        const check = document.createElement('span');
        check.className = 'ssh-host-menu-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = isCurrent ? '✓' : '';

        itemBtn.append(dot, meta, check);
        itemBtn.addEventListener('click', () => {
            closeSshHostMenu();
            if (!isCurrent || isCurrentDisconnected) {
                void connectSshHost(host.id);
            }
        });

        const rowActions = document.createElement('div');
        rowActions.className = 'ssh-host-menu-actions';

        if (isConnecting && !isArmed) {
            const cancelBtn = document.createElement('button');
            cancelBtn.type = 'button';
            cancelBtn.className = 'ssh-host-menu-disconnect';
            cancelBtn.dataset.cancelSshHost = host.id;
            cancelBtn.textContent = '取消';
            cancelBtn.title = `取消连接 ${host.name}`;
            cancelBtn.setAttribute('aria-label', `取消连接 ${host.name}`);
            cancelBtn.addEventListener('click', event => {
                event.stopPropagation();
                clearSshDeleteArm();
                void cancelSshConnect(host.id);
            });
            rowActions.append(cancelBtn);
        } else if (isTunnelLive && !isArmed) {
            const discBtn = document.createElement('button');
            discBtn.type = 'button';
            discBtn.className = 'ssh-host-menu-disconnect';
            discBtn.dataset.disconnectSshHost = host.id;
            discBtn.disabled = sshSwitchToLocalInFlight;
            discBtn.textContent = '断开';
            discBtn.title = `断开 ${host.name} 的 SSH 隧道`;
            discBtn.setAttribute('aria-label', `断开 ${host.name}`);
            discBtn.addEventListener('click', event => {
                event.stopPropagation();
                clearSshDeleteArm();
                void disconnectSshHost(host.id);
            });
            rowActions.append(discBtn);
        }

        if (!isArmed) {
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.className = 'ssh-host-menu-edit';
            editBtn.dataset.editSshHost = host.id;
            editBtn.disabled = sshSwitchToLocalInFlight;
            editBtn.title = '编辑主机';
            editBtn.setAttribute('aria-label', `编辑 ${host.name}`);
            editBtn.innerHTML = EDIT_HOST_ICON_SVG;
            editBtn.addEventListener('click', event => {
                event.stopPropagation();
                closeSshHostMenu();
                openSshHostDialog(host);
            });
            rowActions.append(editBtn);
        }

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = isArmed ? 'ssh-host-menu-del armed' : 'ssh-host-menu-del';
        delBtn.dataset.deleteSshHost = host.id;
        delBtn.dataset.armed = String(isArmed);
        delBtn.disabled = sshSwitchToLocalInFlight;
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

        rowActions.append(delBtn);
        row.append(itemBtn, rowActions);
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
    if (desktopState.sshMenuOpen && !menu.hidden) {
        syncHostNativeTerminalOverlayState();
    }
}

export function openSshHostMenu(): void {
    const menu = byId('sidebar-host-menu');
    const trigger = byId<HTMLButtonElement>('sidebar-host-switcher');
    if (!menu || !trigger || sshSwitchToLocalInFlight) return;
    desktopState.sshMenuOpen = true;
    clearSshDeleteArm();
    renderSshHostMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    syncHostNativeTerminalOverlayState();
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

export function setSshDialogBusy(busyState: boolean, busyLabel?: string): void {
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
    // NEVER lock Cancel or Close while connecting (Bug #3): user can always abort immediately.
    if (cancelBtn) {
        cancelBtn.disabled = false;
        cancelBtn.textContent = busyState ? '取消连接' : '取消';
    }
    if (closeBtn) closeBtn.disabled = false;
    if (submitBtn) {
        submitBtn.disabled = busyState;
        const idleLabel = sshDialogEditingId ? '保存修改' : '连接并保存';
        submitBtn.textContent = busyState ? (busyLabel || '正在建立 SSH 隧道…') : idleLabel;
    }
}

export function openSshHostDialog(host?: SshHostView): void {
    const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
    if (!dialog) return;
    const isEdit = Boolean(host);
    sshDialogEditingId = host ? host.id : null;
    sshDialogEditingOriginal = host ? { ...host } : null;
    sshDialogConnectingHostId = null;
    sshDialogAutoFilledName = '';
    const form = byId<HTMLFormElement>('ssh-host-form');
    form?.reset();

    const titleEl = byId('ssh-host-dialog-title');
    if (titleEl) {
        titleEl.textContent = isEdit ? '编辑 SSH 主机' : '添加 SSH 主机';
    }
    const nameInput = byId<HTMLInputElement>('ssh-host-name');
    const targetInput = byId<HTMLInputElement>('ssh-host-target');
    const portInput = byId<HTMLInputElement>('ssh-host-port');
    const remotePortInput = byId<HTMLInputElement>('ssh-host-remote-port');
    const timeoutInput = byId<HTMLInputElement>('ssh-host-timeout');
    const tokenInput = byId<HTMLInputElement>('ssh-host-token');
    const clearTokenRow = byId('ssh-host-clear-token-row');
    const clearTokenInput = byId<HTMLInputElement>('ssh-host-clear-token');
    const adv = byId<HTMLDetailsElement>('ssh-host-advanced');

    if (host) {
        if (nameInput) nameInput.value = host.name || '';
        if (targetInput) targetInput.value = host.ssh_target || '';
        if (portInput) portInput.value = host.ssh_port != null ? String(host.ssh_port) : '';
        if (remotePortInput) remotePortInput.value = host.remote_port != null ? String(host.remote_port) : '';
        if (timeoutInput) timeoutInput.value = host.connect_timeout_secs != null ? String(host.connect_timeout_secs) : '';
        if (tokenInput) {
            tokenInput.value = '';
            tokenInput.placeholder = host.has_saved_token ? '已保存令牌（留空保持不变）' : '留空自动读取';
        }
        if (clearTokenRow) clearTokenRow.hidden = !host.has_saved_token;
        if (clearTokenInput) clearTokenInput.checked = false;
        if (adv) {
            adv.open = Boolean(
                host.ssh_port != null
                || host.remote_port != null
                || host.connect_timeout_secs != null
                || host.has_saved_token
            );
        }
    } else {
        if (timeoutInput) timeoutInput.value = '';
        if (tokenInput) {
            tokenInput.value = '';
            tokenInput.placeholder = '留空自动读取';
        }
        if (clearTokenRow) clearTokenRow.hidden = true;
        if (clearTokenInput) clearTokenInput.checked = false;
        if (adv) adv.open = false;
    }

    setSshDialogError('');
    setSshDialogBusy(false);
    renderSshAliasChips();
    if (!dialog.open) dialog.showModal();
    void refreshSshHosts().then(() => {
        if (dialog.open) renderSshAliasChips();
    });
    requestAnimationFrame(() => {
        (isEdit ? nameInput : targetInput)?.focus({ preventScroll: true });
    });
}

export async function connectSshHostInBackground(
    id: string,
    opts: { activateSidebar?: boolean; auto?: boolean } = {}
): Promise<{ ok: boolean; error?: string }> {
    if (!id) return { ok: false, error: '无效的主机标识' };
    if (opts.activateSidebar) {
        const ok = await connectSshHost(id);
        return ok
            ? { ok: true }
            : { ok: false, error: desktopState.sshSwitchError?.message || desktopState.activeSshHost?.error || '连接 SSH 主机失败' };
    }
    if (!isNavigatorOnline()) {
        return { ok: false, error: '当前网络已断开，请恢复网络后重试' };
    }
    if (opts.auto && explicitlyDisconnectedHostIds.has(id)) {
        return { ok: false };
    }
    if (!opts.auto) {
        cancelBackgroundSshReconnect(id);
        explicitlyDisconnectedHostIds.delete(id);
    }
    const existingInFlight = backgroundConnectInFlight.get(id);
    if (existingInFlight) {
        return existingInFlight;
    }
    const gen = bumpBackgroundConnectGen(id);
    backgroundConnectingHostIds.add(id);
    sendHostsUpdatedToGuest();
    let runPromise!: Promise<{ ok: boolean; error?: string }>;
    runPromise = (async (): Promise<{ ok: boolean; error?: string }> => {
        try {
            await invoke<SshConnectResult>('ssh_host_connect', { id, activateSidebar: false });
            const staleOrRevoked = gen !== backgroundConnectGen.get(id)
                || explicitlyDisconnectedHostIds.has(id)
                || disconnectingHostIds.has(id)
                || deletingHostIds.has(id)
                || !desktopState.sshHosts.some(h => h.id === id);
            if (staleOrRevoked) {
                const currentInFlight = backgroundConnectInFlight.get(id);
                const ownedByOtherBg = Boolean(currentInFlight && currentInFlight !== runPromise);
                const ownedByOther = !explicitlyDisconnectedHostIds.has(id)
                    && !disconnectingHostIds.has(id)
                    && !deletingHostIds.has(id)
                    && desktopState.sshHosts.some(h => h.id === id)
                    && (
                        desktopState.activeSshHost?.host_id === id
                        || connectingHostIds.has(id)
                        || ownedByOtherBg
                        || (backgroundConnectingHostIds.has(id) && gen !== backgroundConnectGen.get(id))
                        || desktopState.sshHosts.some(h => h.id === id && Boolean(h.connected))
                    );
                if (!ownedByOther) {
                    void invoke<SshHostsListResponse>('ssh_host_disconnect', { id }).catch(() => {});
                }
                return { ok: false };
            }
            const list = await invoke<SshHostsListResponse>('ssh_hosts_list');
            if (
                gen !== backgroundConnectGen.get(id)
                || explicitlyDisconnectedHostIds.has(id)
                || disconnectingHostIds.has(id)
                || deletingHostIds.has(id)
                || !desktopState.sshHosts.some(h => h.id === id)
            ) {
                return { ok: false };
            }
            rememberSshAutoConnectHost(id);
            explicitlyDisconnectedHostIds.delete(id);
            droppedHostIds.delete(id);
            cancelBackgroundSshReconnect(id);
            sshHostsListEpoch += 1;
            applySshHostsList(list);
            if (isHostVisible()) {
                startSshHealthPoll();
            }
            return { ok: true };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error || '无法建立 SSH 隧道');
            return { ok: false, error: msg };
        } finally {
            if (backgroundConnectInFlight.get(id) === runPromise) {
                backgroundConnectInFlight.delete(id);
            }
            if (gen === backgroundConnectGen.get(id)) {
                backgroundConnectingHostIds.delete(id);
            }
            sendHostsUpdatedToGuest();
        }
    })();
    backgroundConnectInFlight.set(id, runPromise);
    return runPromise;
}

export async function disconnectSshHost(id: string): Promise<void> {
    if (sshSwitchToLocalInFlight || !id) return;
    sshHostsListEpoch += 1;
    disconnectingHostIds.add(id);
    try {
        clearPendingTerminalAttach();
        bumpBackgroundConnectGen(id);
        backgroundConnectInFlight.delete(id);
        forgetSshAutoConnectHost(id);
        explicitlyDisconnectedHostIds.add(id);
        droppedHostIds.delete(id);
        cancelBackgroundSshReconnect(id);
        if (pendingSwitchHost?.id === id || backgroundConnectingHostIds.has(id)) {
            await cancelSshConnect(id);
        }
        const wasActiveSidebar = desktopState.activeSshHost?.host_id === id;
        const hostedOnThisSsh = Boolean(
            wasActiveSidebar
            && desktopState.activeSshHost
            && desktopState.guestOrigin === desktopState.activeSshHost.origin
        );
        if (wasActiveSidebar) {
            cancelSshAutoReconnect();
        }
        closeSshHostMenu();
        renderSshHostUi();
        try {
            const list = await invoke<SshHostsListResponse>('ssh_host_disconnect', { id });
            if (wasActiveSidebar) {
                desktopState.activeSshHost = null;
            }
            sshHostsListEpoch += 1;
            applySshHostsList(list);
            if (wasActiveSidebar && hostedOnThisSsh) {
                clearGuestLoadTimer();
                detachAllNativeTerminals();
                desktopState.guestReady = false;
                desktopState.guestOrigin = '';
                guest?.removeAttribute('src');
                resetHostNodeCaches();
                if (desktopState.targetMode === 'local_host') {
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
                    }
                } else {
                    render();
                }
            } else if (wasActiveSidebar) {
                resetHostNodeCaches();
                render();
            }
        } catch (error) {
            const targetHost = desktopState.sshHosts.find(h => h.id === id);
            desktopState.sshSwitchError = {
                hostId: id,
                hostName: targetHost?.name || targetHost?.ssh_target || '目标主机',
                message: '断开失败：' + String(error),
            };
        }
    } finally {
        disconnectingHostIds.delete(id);
        sshHostsListEpoch += 1;
        if (hasAnyConnectedSshTunnel() && isHostVisible()) {
            startSshHealthPoll();
        } else {
            stopSshHealthPoll();
        }
        renderSshHostUi();
        sendHostsUpdatedToGuest();
    }
}

export async function connectSshHost(
    id: string,
    opts: { fromDialog?: boolean; auto?: boolean; activateSidebar?: boolean } = {}
): Promise<boolean> {
    if (opts.activateSidebar === false) {
        const res = await connectSshHostInBackground(id, { activateSidebar: false });
        if (!res.ok && opts.fromDialog) {
            throw new Error(res.error || '无法建立 SSH 隧道');
        }
        return res.ok;
    }
    if (sshSwitchToLocalInFlight) return false;
    // Switching to another host while an earlier host connect is pending cancels the prior attempt!
    if (pendingSwitchHost && pendingSwitchHost.id !== id) {
        void cancelSshConnect(pendingSwitchHost.id);
    } else if (pendingSwitchHost && pendingSwitchHost.id === id) {
        return false;
    }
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
            if (!hasAnyConnectedSshTunnel()) stopSshHealthPoll();
            render();
            renderSshHostUi();
            sendHostsUpdatedToGuest();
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
    bumpBackgroundConnectGen(id);
    backgroundConnectInFlight.delete(id);
    explicitlyDisconnectedHostIds.delete(id);
    cancelBackgroundSshReconnect(id);
    const targetHostMeta = desktopState.sshHosts.find(h => h.id === id);
    const targetName = targetHostMeta?.name || targetHostMeta?.ssh_target || id;
    const mySeq = ++sshConnectSeq;
    sshHostsListEpoch += 1;
    sshConnectInFlight = true;
    pendingSwitchHost = { id, name: targetName, seq: mySeq };
    connectingHostIds.add(id);
    desktopState.sshSwitchError = null;
    const stayOnLocalTerminal = getCurrentPage() === 'terminal' && isGuestOnLocalOrigin();
    stopSshHealthPoll();
    closeSshHostMenu();
    renderSshHostUi();
    sendHostsUpdatedToGuest();
    let scheduleAfterFailure = false;
    let shouldRefreshAfter = false;
    try {
        const res = await invoke<SshConnectResult>('ssh_host_connect', { id, activateSidebar: true });
        if (mySeq !== sshConnectSeq) {
            // Cancelled or superseded while connect was in flight — never hijack the user's current view,
            // and reap any late-resolved orphaned tunnel if not already active on this host.
            if (!desktopState.activeSshHost || desktopState.activeSshHost.host_id !== id) {
                void invoke<SshHostsListResponse>('ssh_host_disconnect', { id }).catch(() => {});
            }
            return false;
        }
        cancelSshAutoReconnect();
        rememberSshAutoConnectHost(res.host_id);
        explicitlyDisconnectedHostIds.delete(res.host_id);
        droppedHostIds.delete(res.host_id);
        cancelBackgroundSshReconnect(res.host_id);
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
        desktopState.sshHosts = desktopState.sshHosts.map(h =>
            h.id === res.host_id
                ? { ...h, name: res.name, ssh_target: res.ssh_target, connected: true, local_port: res.local_port, active_origin: res.origin, error: null }
                : h
        );
        resetHostNodeCaches();

        // Keep Unified Multi-Host Terminal alive on local origin with ZERO iframe reload & ZERO native detach!
        if (stayOnLocalTerminal && getCurrentPage() === 'terminal' && isGuestOnLocalOrigin()) {
            desktopState.verified = true;
            desktopState.ready = true;
            desktopState.running = true;
            desktopState.busy = false;
            desktopState.stopping = false;
            desktopState.starting = false;
            desktopState.startFailed = false;
            desktopState.bootFailed = false;
            if (status) status.textContent = '';
            render();
            sendHostsUpdatedToGuest();
            shouldRefreshAfter = true;
            return true;
        }

        clearGuestLoadTimer();
        detachAllNativeTerminals();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        guest?.removeAttribute('src');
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

        // In local_host mode, ALWAYS host the Terminal page on the local origin so Local + SSH tabs coexist!
        if (targetPage === 'terminal' && desktopState.targetMode === 'local_host') {
            const started = desktopState.targetInfo?.active_url
                ? desktopState.targetInfo
                : await invoke<HostTargetView>('host_start_local');
            desktopState.targetInfo = started;
            syncTargetUi(started);
            beginDocking('stage', '打开终端');
            render();
            loadGuest(buildTargetGuestUrl(started), 'terminal', false, false);
            shouldRefreshAfter = true;
            return true;
        }

        beginDocking('stage', '连接 ' + res.name);
        render();
        loadGuest(buildSshGuestUrl(desktopState.activeSshHost), getCurrentPage(), false, true);
        shouldRefreshAfter = true;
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
        connectingHostIds.delete(id);
        sshHostsListEpoch += 1;
        if (mySeq === sshConnectSeq) {
            sshConnectInFlight = false;
            pendingSwitchHost = null;
            const resetAfterBusy = sshAutoReconnect.resetAttemptsAfterBusy;
            sshAutoReconnect.resetAttemptsAfterBusy = false;
            if (hasAnyConnectedSshTunnel()) {
                if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
                    cancelSshAutoReconnect();
                }
                startSshHealthPoll();
            } else {
                stopSshHealthPoll();
            }
            if (scheduleAfterFailure) {
                scheduleSshAutoReconnect(
                    resetAfterBusy
                        ? { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS }
                        : undefined
                );
            }
            renderSshHostUi();
            if (desktopState.sshMenuOpen) renderSshHostMenu();
            sendHostsUpdatedToGuest();
            if (shouldRefreshAfter) {
                void refreshSshHosts();
            }
        }
    }
}

export async function switchToLocalHost(opts: { disconnectActive?: boolean } = {}): Promise<void> {
    if (sshSwitchToLocalInFlight) return;
    clearPendingTerminalAttach();
    const preemptingConnect = sshConnectInFlight;
    const pendingCancelId = preemptingConnect ? (pendingSwitchHost?.id ?? null) : null;
    if (preemptingConnect) {
        sshConnectSeq += 1;
        sshConnectInFlight = false;
        pendingSwitchHost = null;
        if (pendingCancelId) connectingHostIds.delete(pendingCancelId);
        sshAutoReconnect.resetAttemptsAfterBusy = false;
        void invoke<boolean>('ssh_host_cancel_connect', { id: pendingCancelId }).catch(() => {});
    }
    const shouldDisconnect = Boolean(opts.disconnectActive);
    cancelSshAutoReconnect();
    desktopState.sshSwitchError = null;
    closeSshHostMenu();
    if (!desktopState.activeSshHost) {
        renderSshHostUi();
        sendHostsUpdatedToGuest();
        return;
    }

    const activeId = desktopState.activeSshHost.host_id;
    const stayOnLocalTerminal = !shouldDisconnect
        && getCurrentPage() === 'terminal'
        && isGuestOnLocalOrigin();

    sshSwitchToLocalInFlight = true;
    desktopState.sshBusy = true;
    if (!stayOnLocalTerminal) {
        clearGuestLoadTimer();
        stopSshHealthPoll();
        detachAllNativeTerminals();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
    }
    renderSshHostUi();
    try {
        if (shouldDisconnect) {
            sshHostsListEpoch += 1;
            disconnectingHostIds.add(activeId);
            forgetSshAutoConnectHost(activeId);
            explicitlyDisconnectedHostIds.add(activeId);
            droppedHostIds.delete(activeId);
            cancelBackgroundSshReconnect(activeId);
            try {
                const list = await invoke<SshHostsListResponse>('ssh_host_disconnect', { id: activeId });
                desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : desktopState.sshHosts;
                desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
            } catch {
                // Best-effort scoped disconnect for active host only.
            } finally {
                disconnectingHostIds.delete(activeId);
                sshHostsListEpoch += 1;
            }
        } else {
            // Non-destructive switch (including when preempting a pending connect):
            // keep all already-connected background SSH tunnels alive!
            try {
                const list = await invoke<SshHostsListResponse>('ssh_host_select_local');
                desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : desktopState.sshHosts;
                desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
            } catch {
                // Fallback if running against a test mock without ssh_host_select_local.
            }
        }
        desktopState.activeSshHost = null;
        cancelSshAutoReconnect();
        resetHostNodeCaches();
        if (!shouldDisconnect && activeId && droppedHostIds.has(activeId)) {
            scheduleBackgroundSshReconnect(activeId, { resetAttempts: false });
        }

        if (stayOnLocalTerminal) {
            desktopState.runtimeHealth = { vm_running: true, node_running: true };
            render();
            sendHostsUpdatedToGuest();
            return;
        }

        clearGuestLoadTimer();
        stopSshHealthPoll();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        guest?.removeAttribute('src');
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
        if (hasAnyConnectedSshTunnel() && isHostVisible()) {
            startSshHealthPoll();
        } else {
            stopSshHealthPoll();
        }
        renderSshHostUi();
        sendHostsUpdatedToGuest();
    }
}

export async function deleteSshHost(id: string): Promise<void> {
    if (sshSwitchToLocalInFlight) return;
    sshHostsListEpoch += 1;
    deletingHostIds.add(id);
    let shouldSwitchLocal = false;
    try {
        bumpBackgroundConnectGen(id);
        backgroundConnectInFlight.delete(id);
        forgetSshAutoConnectHost(id);
        explicitlyDisconnectedHostIds.add(id);
        droppedHostIds.delete(id);
        cancelBackgroundSshReconnect(id);
        if (pendingSwitchHost?.id === id || backgroundConnectingHostIds.has(id)) {
            await cancelSshConnect(id);
        }
        const wasActive = desktopState.activeSshHost?.host_id === id;
        if (wasActive) {
            cancelSshAutoReconnect();
        }
        if (desktopState.sshSwitchError?.hostId === id) {
            desktopState.sshSwitchError = null;
        }
        renderSshHostUi();
        if (desktopState.sshMenuOpen) renderSshHostMenu();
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
        }
    } finally {
        deletingHostIds.delete(id);
        sshHostsListEpoch += 1;
        renderSshHostUi();
        if (desktopState.sshMenuOpen) renderSshHostMenu();
        sendHostsUpdatedToGuest();
    }
    if (shouldSwitchLocal) {
        await switchToLocalHost({ disconnectActive: false });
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
            void switchToLocalHost({ disconnectActive: true });
        } else if (pendingSwitchHost) {
            void cancelSshConnect(pendingSwitchHost.id);
        } else if (desktopState.sshSwitchError) {
            desktopState.sshSwitchError = null;
            renderSshHostUi();
        }
    });

    byId<HTMLDialogElement>('ssh-host-dialog')?.addEventListener('close', () => {
        if (sshDialogConnectingHostId) {
            const cancelId = sshDialogConnectingHostId;
            sshDialogConnectingHostId = null;
            void cancelSshConnect(cancelId);
        }
        sshDialogEditingId = null;
        sshDialogEditingOriginal = null;
        sshDialogAutoFilledName = '';
        setSshDialogError('');
        setSshDialogBusy(false);
    });

    byId<HTMLInputElement>('ssh-host-target')?.addEventListener('input', () => {
        setSshDialogError('');
        renderSshAliasChips();
    });

    byId<HTMLInputElement>('ssh-host-token')?.addEventListener('input', () => {
        const tokenInput = byId<HTMLInputElement>('ssh-host-token');
        const clearTokenInput = byId<HTMLInputElement>('ssh-host-clear-token');
        if (tokenInput?.value.trim() && clearTokenInput?.checked) {
            clearTokenInput.checked = false;
        }
    });

    byId<HTMLInputElement>('ssh-host-clear-token')?.addEventListener('change', () => {
        const tokenInput = byId<HTMLInputElement>('ssh-host-token');
        const clearTokenInput = byId<HTMLInputElement>('ssh-host-clear-token');
        if (clearTokenInput?.checked && tokenInput) {
            tokenInput.value = '';
        }
    });

    byId<HTMLFormElement>('ssh-host-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (sshDialogConnectingHostId) return;

        const nameInput = byId<HTMLInputElement>('ssh-host-name');
        const targetInput = byId<HTMLInputElement>('ssh-host-target');
        const portInput = byId<HTMLInputElement>('ssh-host-port');
        const remotePortInput = byId<HTMLInputElement>('ssh-host-remote-port');
        const timeoutInput = byId<HTMLInputElement>('ssh-host-timeout');
        const tokenInput = byId<HTMLInputElement>('ssh-host-token');
        const clearTokenInput = byId<HTMLInputElement>('ssh-host-clear-token');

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

        const parseOptionalTimeout = (el: HTMLInputElement | null): number | null => {
            const raw = (el?.value || '').trim();
            if (!raw) return null;
            const parsed = Number.parseInt(raw, 10);
            if (!Number.isInteger(parsed) || String(parsed) !== raw || parsed < 5 || parsed > 120) {
                throw new Error('连接超时必须为 5 到 120 秒之间的整数');
            }
            return parsed;
        };

        let sshPort: number | null = null;
        let remotePort: number | null = null;
        let connectTimeoutSecs: number | null = null;
        try {
            sshPort = parseOptionalPort(portInput, 'SSH 端口');
            remotePort = parseOptionalPort(remotePortInput, '远端 ModelCat 端口');
            connectTimeoutSecs = parseOptionalTimeout(timeoutInput);
        } catch (validationError) {
            setSshDialogError(validationError instanceof Error ? validationError.message : String(validationError));
            return;
        }

        const name = (nameInput?.value || '').trim() || sshTarget;
        const remoteToken = (tokenInput?.value || '').trim() || null;
        const clearToken = Boolean(sshDialogEditingId && clearTokenInput?.checked && !remoteToken);
        const isEditMode = sshDialogEditingId !== null;
        const original = sshDialogEditingOriginal;

        // Changing only `name` or `connect_timeout_secs` keeps an already-connected live tunnel intact!
        const connectionParamsChanged = !isEditMode
            || !original
            || original.ssh_target !== sshTarget
            || (original.ssh_port ?? null) !== sshPort
            || (original.remote_port ?? null) !== remotePort
            || remoteToken !== null
            || clearToken;

        const wasActiveSidebar = Boolean(
            isEditMode && desktopState.activeSshHost?.host_id === sshDialogEditingId
        );
        const wasConnected = Boolean(
            isEditMode && (
                (wasActiveSidebar && !desktopState.activeSshHost?.disconnected)
                || original?.connected
            )
        );

        setSshDialogError('');
        setSshDialogBusy(
            true,
            !isEditMode
                ? '正在建立 SSH 隧道…'
                : connectionParamsChanged && wasConnected
                    ? '正在保存并重连…'
                    : '正在保存…'
        );
        const dialog = byId<HTMLDialogElement>('ssh-host-dialog');
        try {
            const payload: SshHostSaveInput = {
                id: sshDialogEditingId,
                name,
                ssh_target: sshTarget,
                ssh_port: sshPort,
                remote_port: remotePort,
                connect_timeout_secs: connectTimeoutSecs,
                remote_token: remoteToken,
                clear_token: clearToken,
            };
            const saved = await invoke<SshHostSaveResponse>('ssh_host_save', { host: payload });
            sshDialogEditingId = saved.id;
            applySshHostsList(saved);

            if (!isEditMode) {
                sshDialogConnectingHostId = saved.id;
                const ok = await connectSshHost(saved.id, { fromDialog: true, activateSidebar: true });
                if (!ok || !dialog?.open) return;
            } else if (connectionParamsChanged && wasConnected) {
                sshDialogConnectingHostId = saved.id;
                // Tear down the old tunnel first so changed ssh_target/port/token take effect cleanly.
                try {
                    const disconnectedList = await invoke<SshHostsListResponse>('ssh_host_disconnect', { id: saved.id });
                    applySshHostsList(disconnectedList);
                    cancelSshAutoReconnect();
                } catch {
                    // Proceed to fresh connect even if old tunnel already exited.
                }
                let ok = false;
                try {
                    ok = await connectSshHost(saved.id, { fromDialog: true, activateSidebar: wasActiveSidebar });
                } catch (reconnectErr) {
                    const errMsg = reconnectErr instanceof Error ? reconnectErr.message : String(reconnectErr);
                    await refreshSshHosts();
                    if (wasActiveSidebar && desktopState.activeSshHost?.host_id === saved.id) {
                        desktopState.activeSshHost = {
                            ...desktopState.activeSshHost,
                            disconnected: true,
                            loadTimedOut: false,
                            error: errMsg,
                        };
                    }
                    renderSshHostUi();
                    sendHostsUpdatedToGuest();
                    throw reconnectErr;
                }
                if (!ok || !dialog?.open) {
                    await refreshSshHosts();
                    if (wasActiveSidebar && desktopState.activeSshHost?.host_id === saved.id) {
                        desktopState.activeSshHost = {
                            ...desktopState.activeSshHost,
                            disconnected: true,
                            loadTimedOut: false,
                            error: '已取消重连',
                        };
                    }
                    renderSshHostUi();
                    sendHostsUpdatedToGuest();
                    return;
                }
            }
            sshDialogConnectingHostId = null;
            sshDialogEditingId = null;
            sshDialogEditingOriginal = null;
            if (dialog?.open) dialog.close();
        } catch (error) {
            if (!dialog?.open) return;
            const msg = error instanceof Error ? error.message : String(error);
            setSshDialogError(msg);
        } finally {
            sshDialogConnectingHostId = null;
            setSshDialogBusy(false);
        }
    });
}
