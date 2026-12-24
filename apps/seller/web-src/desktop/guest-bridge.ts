import { clampTerminalFontSize, saveTerminalFontSize } from '../shortcuts';
import { byId, guest, invoke, navigation, status } from './dom';
import { desktopState, isLegacyVm, isLocalHost, usesGuest } from './state';
import { resolveAppearanceTheme, sendThemeToGuest } from './appearance';
import { cancelDocking, completeDocking, getDockingState } from './docking';
import { render, stopWorkspace } from './lifecycle';
import {
    clearReturnPath,
    getCurrentPage,
    openPage,
    popReturnPathIfMatches,
    rememberOrigin,
    renderNavigation,
    savePage,
    setCurrentPage,
    SUBVIEW_RETURN_PAGES,
} from './navigation';
import {
    clearPendingCloseShortcut,
    flushPendingGuestShortcut,
    invokeHideMainWindow,
    matchesPendingCloseShortcut,
    sendShortcutsToGuest,
    sendTerminalEgressDefaultToGuest,
    shortcutsState,
} from './shortcuts';
import {
    getHostCatRelayLoadSeq,
    hostCatRelayTargetKey,
    isHostCatRelayOnline,
    loadHostCatRelaySettings,
    setHostCatRelayDirty,
    setHostCatRelayLoaded,
} from './cat-relay';
import {
    clearHostEgressCheckState,
    clearHostEgressProxyWarmupTimer,
    egressState,
    pollHostEgressProfileOnce,
    resetHostEgressPrewarmCache,
    shouldPollHostEgress,
    stopHostEgressPoll,
    syncHostEgressPoll,
} from './egress';
import {
    catAccountState,
    clearHostCatAccountRetry,
    clearLastGoodCatSummary,
    loadHostCatAccountSummary,
} from './cat-account';
import {
    clearHostRemoteConnectPoll,
    remoteAccessState,
    renderHostLocalCatBridgeState,
    scheduleHostRemoteConnectPoll,
} from './remote-access';
import {
    cancelSshAutoReconnect,
    closeSshHostMenu,
    connectSshHostInBackground,
    hasAnyConnectedSshTunnel,
    isGuestOnLocalOrigin,
    onSshInvoluntaryDisconnect,
    pauseSshAutoReconnectForHidden,
    pollSshTunnelHealthOnce,
    probeAllSshTunnelsOnce,
    renderSshHostUi,
    resumeSshAutoReconnectOnVisible,
    sendHostsUpdatedToGuest,
    startSshHealthPoll,
    stopSshHealthPoll,
    switchToLocalHost,
} from './ssh-hosts';
import { updateMenuBarTerminalCounts } from './menu-bar';
import { handleGuestOpenExternalFile, sendExternalEditorInfoToGuest } from './external-editor';
import {
    computeHostOverlayBlocked,
    detachAllNativeTerminals,
    handleGuestNativeTerminalAction,
    handleGuestNativeTerminalFocus,
    handleGuestNativeTerminalSync,
    isHostNativeTerminalActive,
    sendNativeTerminalCapabilityToGuest,
    setHostTerminalFpsHudEnabled,
    setHostTerminalRendererPref,
    syncHostNativeTerminalOverlayState,
} from './native-terminal';
import type {
    GuestMessage,
    HostCatRelayConfig,
    HostDownloadFileResult,
    RuntimeHealth,
    WorkspaceArrivalTarget,
} from './types';

const LOCAL_GUEST_LOAD_TIMEOUT_MS = 10_000;
const SSH_GUEST_LOAD_TIMEOUT_MS = 30_000;
const MAX_TERMINAL_CLIPBOARD_BYTES = 1024 * 1024;
const CROSS_HOST_FORBIDDEN_ERROR = '当前页面无权跨主机访问';
const clipboardUtf8Encoder = new TextEncoder();

function authorizeGuestHostId(rawHostId: string | null): { ok: true; hostId: string | null } | { ok: false; error: string } {
    if (isGuestOnLocalOrigin()) {
        return { ok: true, hostId: rawHostId };
    }
    const pinnedSshId = desktopState.activeSshHost?.host_id?.trim() || '';
    if (pinnedSshId) {
        if (rawHostId !== null) {
            if (rawHostId.toLowerCase() === 'local' || rawHostId !== pinnedSshId) {
                return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
            }
        }
        return { ok: true, hostId: pinnedSshId };
    }
    if (desktopState.targetMode === 'local_host') {
        return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
    }
    if (rawHostId !== null && rawHostId.toLowerCase() !== 'local') {
        return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
    }
    return { ok: true, hostId: null };
}

function sanitizeUntrustedNativeTerminalSyncPayload(rawPayload: unknown): unknown | null {
    if (isGuestOnLocalOrigin()) return rawPayload;
    if (!rawPayload || typeof rawPayload !== 'object') return null;
    const pinnedSshId = desktopState.activeSshHost?.host_id?.trim() || '';
    if (!pinnedSshId && desktopState.targetMode === 'local_host') {
        return null;
    }
    const rec = rawPayload as Record<string, unknown>;
    const isAllowedHost = (rawHost: unknown): boolean => {
        const trimmed = typeof rawHost === 'string' ? rawHost.trim() : '';
        if (pinnedSshId) {
            if (!trimmed) return true;
            return trimmed.toLowerCase() !== 'local' && trimmed === pinnedSshId;
        }
        // remote_vps / legacy_vm without active SSH host: allow omitted or 'local' only
        return !trimmed || trimmed.toLowerCase() === 'local';
    };

    const nextSlots: unknown[] = [];
    if (Array.isArray(rec.slots)) {
        for (const item of rec.slots) {
            if (!item || typeof item !== 'object') continue;
            const slot = item as Record<string, unknown>;
            if (!isAllowedHost(slot.hostId)) continue;
            nextSlots.push(pinnedSshId ? { ...slot, hostId: pinnedSshId } : { ...slot, hostId: undefined });
        }
    }

    let nextActiveSessions: unknown[] | undefined;
    if (Array.isArray(rec.activeSessions)) {
        nextActiveSessions = [];
        for (const item of rec.activeSessions) {
            if (!item || typeof item !== 'object') continue;
            const ref = item as Record<string, unknown>;
            if (!isAllowedHost(ref.hostId)) continue;
            nextActiveSessions.push(pinnedSshId ? { ...ref, hostId: pinnedSshId } : { ...ref, hostId: undefined });
        }
    }

    let nextActiveSessionIds: string[] | undefined;
    if (Array.isArray(rec.activeSessionIds)) {
        nextActiveSessionIds = [];
        for (const item of rec.activeSessionIds) {
            if (typeof item !== 'string' || !item.trim()) continue;
            const raw = item.trim();
            if (pinnedSshId) {
                if (raw.startsWith('ssh:')) {
                    const rest = raw.slice(4);
                    const sep = rest.indexOf(':');
                    if (sep <= 0) continue;
                    const hid = rest.slice(0, sep);
                    const sid = rest.slice(sep + 1);
                    if (hid !== pinnedSshId || !sid) continue;
                    nextActiveSessionIds.push(raw);
                } else {
                    nextActiveSessionIds.push(`ssh:${pinnedSshId}:${raw}`);
                }
            } else if (!raw.startsWith('ssh:')) {
                nextActiveSessionIds.push(raw);
            }
        }
    }

    return {
        ...rec,
        slots: nextSlots,
        ...(nextActiveSessions !== undefined ? { activeSessions: nextActiveSessions } : {}),
        ...(nextActiveSessionIds !== undefined ? { activeSessionIds: nextActiveSessionIds } : {}),
    };
}

let guestLoadSeq = 0;
let pendingTerminalAttach: { session: Record<string, unknown>; hostId?: string } | null = null;

export function clearPendingTerminalAttach(): void {
    pendingTerminalAttach = null;
}

export const visibilityState = {
    hostWindowVisible: !document.hidden,
    hostWindowFocused: typeof document.hasFocus === 'function' ? document.hasFocus() : true,
};

export function clearGuestLoadTimer(): void {
    clearTimeout(desktopState.guestLoadTimer);
    desktopState.guestLoadTimer = 0;
}

export function loadGuest(url: string, destination: string, fromLaunch = false, sshMode = false): void {
    if (!url || !guest) return;
    if (destination !== 'terminal') {
        pendingTerminalAttach = null;
    }
    clearGuestLoadTimer();
    guestLoadSeq += 1;
    const target = new URL(url);
    if (!target.pathname.endsWith('/')) target.pathname += '/';
    desktopState.guestOrigin = target.origin;
    target.searchParams.set('desktop', '1');
    target.searchParams.set('embedded', '1');
    if (sshMode) target.searchParams.set('ssh', '1');
    target.searchParams.set('page', destination);
    target.searchParams.set('theme', resolveAppearanceTheme(desktopState.savedAppearance));
    if (fromLaunch) target.searchParams.set('launch', '1');
    // Force a fresh document navigation even when reconnecting to the same deterministic origin/page
    // so WebKit never treats same-query + #token as a fragment-only hashchange.
    target.searchParams.set('r', String(guestLoadSeq));
    guest.src = target.href;
    if (!isLegacyVm() || sshMode) {
        const expectedOrigin = desktopState.guestOrigin;
        const timeoutMs = sshMode ? SSH_GUEST_LOAD_TIMEOUT_MS : LOCAL_GUEST_LOAD_TIMEOUT_MS;
        desktopState.guestLoadTimer = setTimeout(() => {
            if (!desktopState.guestReady && desktopState.guestOrigin === expectedOrigin && (!isLegacyVm() || sshMode)) {
                if (sshMode) {
                    if (
                        desktopState.activeSshHost
                        && !desktopState.sshBusy
                        && !desktopState.activeSshHost.disconnected
                        && desktopState.activeSshHost.origin === expectedOrigin
                    ) {
                        desktopState.activeSshHost = {
                            ...desktopState.activeSshHost,
                            disconnected: true,
                            loadTimedOut: true,
                            error: 'SSH 远端页面响应超时，请重新连接或切回本机。',
                        };
                        cancelDocking();
                        stopSshHealthPoll();
                        onSshInvoluntaryDisconnect();
                        renderSshHostUi();
                        render();
                    }
                    return;
                }
                desktopState.bootFailed = true;
                desktopState.handingOff = false;
                desktopState.running = false;
                desktopState.guestOrigin = '';
                if (guest) guest.src = 'about:blank';
                cancelDocking();
                if (status) {
                    status.textContent = desktopState.targetMode === 'remote_vps'
                        ? '连接远程 VPS 超时，请检查远程地址、HTTPS 证书或管理令牌。'
                        : '本地工作区页面响应超时，请点击「重新连接」重试或检查本地监听地址。';
                }
                render();
            }
        }, timeoutMs);
    }
}

export function sendToGuest(message: Record<string, unknown>): void {
    if (!guest?.contentWindow || !desktopState.guestOrigin) return;
    guest.contentWindow.postMessage(message, desktopState.guestOrigin);
}

export function focusGuestFrame(onFocused?: () => void): void {
    if (!guest || !desktopState.guestReady || !usesGuest(getCurrentPage())) return;
    if (!document.body.hasAttribute('data-guest-visible')) {
        document.body.toggleAttribute('data-guest-visible', true);
    }
    guest.inert = false;
    const stageMain = document.querySelector<HTMLElement>('.desktop-stage > main');
    if (stageMain) stageMain.hidden = true;
    // When the native macOS Metal terminal is actively showing on the terminal page,
    // avoid calling `guest.focus()` which would steal AppKit First Responder from the NSView.
    if (isHostNativeTerminalActive() && getCurrentPage() === 'terminal' && !computeHostOverlayBlocked()) {
        onFocused?.();
        return;
    }
    requestAnimationFrame(() => {
        if (!guest || !desktopState.guestReady || !usesGuest(getCurrentPage())) return;
        guest.inert = false;
        if (isHostNativeTerminalActive() && getCurrentPage() === 'terminal' && !computeHostOverlayBlocked()) {
            onFocused?.();
            return;
        }
        guest.focus({ preventScroll: true });
        try {
            guest.contentWindow?.focus?.();
        } catch {
            // Ignore cross-origin focus restrictions.
        }
        onFocused?.();
    });
}


export function sendEgressProfileToGuest(): void {
    if (!desktopState.guestReady) return;
    const p = egressState.profile;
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

export function sendRuntimeToGuest(): void {
    if (!desktopState.guestReady) return;
    if (desktopState.activeSshHost) {
        sendToGuest({
            type: 'runtime',
            health: {
                ...(desktopState.runtimeHealth || {}),
                target_mode: 'ssh_host',
                ssh_host_name: desktopState.activeSshHost.name,
                ssh_target: desktopState.activeSshHost.ssh_target,
            },
        });
        return;
    }
    sendToGuest({
        type: 'runtime',
        health: { ...(desktopState.runtimeHealth || {}), target_mode: desktopState.targetMode },
    });
}

export function skipWorkspaceArrival(): void {
    desktopState.allowArrivalMotion = false;
    desktopState.workspaceArrival?.finishEarly();
}

let lastEffectiveHostVisible = visibilityState.hostWindowVisible;
let lastEffectiveHostFocused = visibilityState.hostWindowVisible && visibilityState.hostWindowFocused;

export function isHostVisible(): boolean {
    return visibilityState.hostWindowVisible && !document.hidden;
}

export function isHostFocused(): boolean {
    return isHostVisible() && visibilityState.hostWindowFocused;
}

export function syncHostTopologyVisibility(visible: boolean, blurred: boolean): void {
    document.documentElement.dataset.windowHidden = visible ? 'false' : 'true';
    document.documentElement.dataset.windowBlurred = visible && blurred ? 'true' : 'false';
    document.querySelectorAll<HTMLElement>('.topology').forEach(el => {
        if (!visible || el.closest('[hidden]')) {
            el.dataset.visible = 'false';
        }
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
}

export function applyHostVisibilityChange(): void {
    const effectiveVisible = isHostVisible();
    const effectiveFocused = isHostFocused();
    const effectiveBlurred = effectiveVisible && !effectiveFocused;
    if (effectiveVisible === lastEffectiveHostVisible && effectiveFocused === lastEffectiveHostFocused) return;
    const wasVisible = lastEffectiveHostVisible;
    const wasFocused = lastEffectiveHostFocused;
    lastEffectiveHostVisible = effectiveVisible;
    lastEffectiveHostFocused = effectiveFocused;
    syncHostTopologyVisibility(effectiveVisible, effectiveBlurred);
    if (desktopState.guestReady) {
        sendToGuest({ type: 'visibility', hidden: !effectiveVisible, blurred: effectiveBlurred });
    }
    syncHostNativeTerminalOverlayState(!effectiveVisible);
    if (!effectiveVisible) {
        skipWorkspaceArrival();
        stopHostEgressPoll();
        stopSshHealthPoll();
        pauseSshAutoReconnectForHidden();
        clearHostEgressProxyWarmupTimer();
        clearHostRemoteConnectPoll();
        clearHostCatAccountRetry(false);
        window.vmMonitor?.setVisible(false);
    } else if (!wasVisible) {
        window.vmMonitor?.setVisible(isLegacyVm() && desktopState.verified && desktopState.running && !desktopState.stopping && getCurrentPage() === 'tools');
        syncHostEgressPoll();
        if (hasAnyConnectedSshTunnel()) {
            void probeAllSshTunnelsOnce();
            startSshHealthPoll();
        }
        resumeSshAutoReconnectOnVisible();
        if (shouldPollHostEgress()) void pollHostEgressProfileOnce();
        if (
            getCurrentPage() === 'remote'
            && isHostCatRelayOnline()
            && remoteAccessState.localBridge?.bound
            && !remoteAccessState.localBridge.private_bridge_paused
        ) {
            scheduleHostRemoteConnectPoll(effectiveFocused ? 300 : 12000);
        }
    } else if (!wasFocused && effectiveFocused) {
        if (
            getCurrentPage() === 'remote'
            && isHostCatRelayOnline()
            && remoteAccessState.localBridge?.bound
            && !remoteAccessState.localBridge.private_bridge_paused
        ) {
            scheduleHostRemoteConnectPoll(500);
        }
    } else if (wasFocused && !effectiveFocused) {
        skipWorkspaceArrival();
    }
}

export function animateWorkspaceArrival(target: WorkspaceArrivalTarget): boolean {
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
        desktopState.workspaceArrival = undefined;
        move.cancel();
        movingCore.remove();
        syncHostNativeTerminalOverlayState();
    };
    const finishEarly = (): void => {
        complete();
        cleanup();
    };
    window.addEventListener('resize', finishEarly);
    desktopState.workspaceArrival = { cleanup, finishEarly };
    syncHostNativeTerminalOverlayState(true);
    move.finished.then(() => complete(getCurrentPage() === 'overview'), () => {});
    return true;
}

export function initGuestBridge(): void {
    window.addEventListener('blur', () => {
        skipWorkspaceArrival();
        if (!window.__TAURI__?.event) {
            visibilityState.hostWindowFocused = false;
            applyHostVisibilityChange();
        }
    });
    window.addEventListener('focus', () => {
        if (!window.__TAURI__?.event) {
            visibilityState.hostWindowFocused = true;
            applyHostVisibilityChange();
        }
        if (desktopState.guestReady && usesGuest(getCurrentPage())) sendToGuest({ type: 'window-focus' });
    });
    document.addEventListener('visibilitychange', applyHostVisibilityChange);

    window.addEventListener('modelcat-runtime', event => {
        desktopState.runtimeHealth = (event as CustomEvent<RuntimeHealth | undefined>).detail;
        sendRuntimeToGuest();
    });

    window.addEventListener('message', event => {
        if (!guest || event.source !== guest.contentWindow || event.origin !== desktopState.guestOrigin) return;
        const message = event.data as GuestMessage | null | undefined;
        if (message?.type === 'guest-pointerdown' || message?.type === 'guest-escape') {
            if (desktopState.sshMenuOpen) closeSshHostMenu(message.type === 'guest-escape');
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
        if (desktopState.guestReady && message?.type === 'workspace-authorization' && event.ports[0]) {
            const port = event.ports[0];
            invoke<void>('workspace_authorization', {
                attempt: message.attempt,
                provider: typeof message.provider === 'string' ? message.provider : null,
            })
                .then(() => port.postMessage({}), error => port.postMessage({ error: String(error) }))
                .finally(() => port.close());
        } else if (desktopState.guestReady && message?.type === 'close-workspace-authorization') {
            void invoke<void>('close_workspace_authorization', { attempt: message.attempt }).catch(() => {});
        } else if (message?.type === 'workspace-ready') {
            if (desktopState.sshBusy) return;
            if (desktopState.activeSshHost?.disconnected) {
                if (
                    !desktopState.activeSshHost.loadTimedOut
                    || desktopState.activeSshHost.origin !== event.origin
                ) {
                    return;
                }
                desktopState.activeSshHost = {
                    ...desktopState.activeSshHost,
                    disconnected: false,
                    loadTimedOut: false,
                    error: '',
                };
                cancelSshAutoReconnect();
                renderSshHostUi();
                startSshHealthPoll();
                void pollSshTunnelHealthOnce();
            }
            clearGuestLoadTimer();
            desktopState.guestReady = true;
            desktopState.bootFailed = false;
            sendThemeToGuest();
            sendRuntimeToGuest();
            sendEgressProfileToGuest();
            sendShortcutsToGuest();
            sendTerminalEgressDefaultToGuest();
            sendNativeTerminalCapabilityToGuest();
            sendHostsUpdatedToGuest();
            sendExternalEditorInfoToGuest();
            sendToGuest({
                type: 'visibility',
                hidden: !isHostVisible(),
                blurred: isHostVisible() && !isHostFocused(),
            });
            if (usesGuest(getCurrentPage()) && message.page !== getCurrentPage()) {
                sendToGuest({ type: 'page', page: getCurrentPage() });
            } else if (getCurrentPage() === 'terminal' && pendingTerminalAttach) {
                const pending = pendingTerminalAttach;
                pendingTerminalAttach = null;
                sendToGuest({
                    type: 'attach-session',
                    session: pending.session,
                    ...(pending.hostId ? { hostId: pending.hostId } : {}),
                });
            }
            const dockingActive = getDockingState() === 'active';
            const moving = !dockingActive && desktopState.handingOff && desktopState.allowArrivalMotion && !document.hidden && document.hasFocus()
                && getCurrentPage() === 'overview' && Boolean(message.arrival) && animateWorkspaceArrival(message.arrival as WorkspaceArrivalTarget);
            desktopState.allowArrivalMotion = false;
            if (message.arrival && !moving) sendToGuest({ type: 'arrival-complete' });
            if (desktopState.handingOff && status) status.textContent = '';
            desktopState.handingOff = false;
            render();
            if (usesGuest(getCurrentPage()) && desktopState.guestReady) {
                focusGuestFrame();
            }
            if (dockingActive) completeDocking();
        } else if (desktopState.guestReady && message?.type === 'cat-relay-changed') {
            const kind = message.kind || 'config';
            if (kind === 'bridge' || kind === 'binding') {
                if (isHostCatRelayOnline()) {
                    if (kind === 'binding') {
                        clearHostEgressCheckState();
                        resetHostEgressPrewarmCache();
                        if (getCurrentPage() === 'settings' || getCurrentPage() === 'egress' || getCurrentPage() === 'remote') {
                            void loadHostCatRelaySettings(true);
                        } else {
                            void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                        }
                    } else if (getCurrentPage() === 'settings' || getCurrentPage() === 'egress' || getCurrentPage() === 'remote') {
                        const targetKey = hostCatRelayTargetKey();
                        const loadSeq = getHostCatRelayLoadSeq();
                        void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
                            .then(cfg => {
                                if (hostCatRelayTargetKey() === targetKey && loadSeq === getHostCatRelayLoadSeq() && isHostCatRelayOnline()) {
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
                setHostCatRelayLoaded(false);
                setHostCatRelayDirty(false);
                clearHostCatAccountRetry(true);
                clearLastGoodCatSummary();
                catAccountState.summary = null;
                clearHostEgressCheckState();
                resetHostEgressPrewarmCache();
                if (isHostCatRelayOnline()) {
                    if (getCurrentPage() === 'settings' || getCurrentPage() === 'egress' || getCurrentPage() === 'remote') {
                        void loadHostCatRelaySettings(true);
                    } else {
                        void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                    }
                }
            }
        } else if (desktopState.guestReady && message?.type === 'shortcut-close-terminal-result') {
            if (!matchesPendingCloseShortcut(message.requestId)) return;
            const handled = Boolean(message.handled);
            clearPendingCloseShortcut();
            if (!handled) {
                invokeHideMainWindow();
            }
        } else if (desktopState.guestReady && message?.type === 'modelcat:connect-ssh-host') {
            const hostId = typeof message.hostId === 'string' ? message.hostId.trim() : '';
            const activateSidebar = message.activateSidebar === true;
            const requestId = message.requestId ?? null;
            const originAtReq = desktopState.guestOrigin;
            const loadSeqAtReq = guestLoadSeq;
            const reply = (payload: Record<string, unknown>): void => {
                if (
                    !desktopState.guestReady
                    || desktopState.guestOrigin !== originAtReq
                    || guestLoadSeq !== loadSeqAtReq
                ) {
                    return;
                }
                sendToGuest(payload);
            };
            if (!isGuestOnLocalOrigin()) {
                reply({
                    type: 'modelcat:connect-ssh-host:result',
                    requestId,
                    hostId,
                    ok: false,
                    error: CROSS_HOST_FORBIDDEN_ERROR,
                });
                return;
            }
            if (!hostId) {
                reply({
                    type: 'modelcat:connect-ssh-host:result',
                    requestId,
                    hostId,
                    ok: false,
                    error: '无效的主机标识',
                });
                return;
            }
            void connectSshHostInBackground(hostId, { activateSidebar }).then(result => {
                reply({
                    type: 'modelcat:connect-ssh-host:result',
                    requestId,
                    hostId,
                    ok: result.ok,
                    error: result.error,
                });
            });
        } else if (desktopState.guestReady && message?.type === 'native-terminal-sync') {
            const safePayload = sanitizeUntrustedNativeTerminalSyncPayload(message.payload ?? message);
            if (safePayload !== null) {
                handleGuestNativeTerminalSync(safePayload);
            }
        } else if (desktopState.guestReady && message?.type === 'native-terminal-focus') {
            if (typeof message.slotId === 'string') {
                const rawHostId = typeof message.hostId === 'string' && message.hostId.trim() ? message.hostId.trim() : null;
                const auth = authorizeGuestHostId(rawHostId);
                if (!auth.ok) return;
                handleGuestNativeTerminalFocus(message.slotId, {
                    hostId: auth.hostId ?? undefined,
                    sessionId: typeof message.sessionId === 'string' && message.sessionId.trim() ? message.sessionId.trim() : undefined,
                });
            }
        } else if (desktopState.guestReady && message?.type === 'native-terminal-action') {
            const rawAction = message.payload ?? message;
            if (!rawAction || typeof rawAction !== 'object') return;
            const rec = rawAction as Record<string, unknown>;
            const rawHostId = typeof rec.hostId === 'string' && rec.hostId.trim() ? rec.hostId.trim() : null;
            const auth = authorizeGuestHostId(rawHostId);
            if (!auth.ok) return;
            handleGuestNativeTerminalAction(
                isGuestOnLocalOrigin()
                    ? rawAction
                    : { ...rec, ...(auth.hostId ? { hostId: auth.hostId } : { hostId: undefined }) }
            );
        } else if (desktopState.guestReady && message?.type === 'native-terminal-detach-all') {
            detachAllNativeTerminals();
        } else if (desktopState.guestReady && message?.type === 'native-terminal-renderer-pref') {
            setHostTerminalRendererPref(message.renderer, { notifyGuest: false });
        } else if (
            desktopState.guestReady
            && (message?.type === 'terminal-fps-hud-toggle' || message?.type === 'terminal-fps-hud-pref')
        ) {
            setHostTerminalFpsHudEnabled(Boolean(message.enabled), { notifyGuest: false });
        } else if (desktopState.guestReady && message?.type === 'terminal-font-size') {
            shortcutsState.terminalFontSize = clampTerminalFontSize(message.fontSize);
            saveTerminalFontSize(shortcutsState.terminalFontSize);
        } else if (desktopState.guestReady && message?.type === 'terminal-badge') {
            const counts = {
                count: Number(message.count || 0),
                blockedCount: Number(message.blockedCount || 0),
                doneCount: Number(message.doneCount || 0),
                workingCount: Number(message.workingCount || 0),
            };
            navigation.setTerminalBadge?.({
                ...counts,
                unread: Boolean(message.unread),
            });
            updateMenuBarTerminalCounts(counts);
        } else if (desktopState.guestReady && message?.type === 'open-external-url' && typeof message.url === 'string') {
            const trimmedUrl = message.url.trim();
            if (/^https?:\/\//i.test(trimmedUrl)) {
                void invoke('host_open_external_url', { url: trimmedUrl }).catch(() => {});
            }
        } else if (desktopState.guestReady && message?.type === 'download-terminal-file') {
            const requestId = message.requestId ?? null;
            const originAtReq = desktopState.guestOrigin;
            const loadSeqAtReq = guestLoadSeq;
            const replyToSameGuest = (payload: Record<string, unknown>): void => {
                if (
                    !desktopState.guestReady
                    || desktopState.guestOrigin !== originAtReq
                    || guestLoadSeq !== loadSeqAtReq
                ) {
                    return;
                }
                sendToGuest(payload);
            };
            const rawPath = typeof message.path === 'string' ? message.path.trim() : '';
            const rawCwd = typeof message.cwd === 'string' && message.cwd.trim() ? message.cwd.trim() : null;
            const suggestedName = typeof message.suggestedName === 'string' && message.suggestedName.trim()
                ? message.suggestedName.trim()
                : null;
            const rawHostId = typeof message.hostId === 'string' && message.hostId.trim()
                ? message.hostId.trim()
                : null;
            const auth = authorizeGuestHostId(rawHostId);
            if (!auth.ok) {
                replyToSameGuest({
                    type: 'download-terminal-file-result',
                    requestId,
                    ok: false,
                    error: auth.error,
                });
                return;
            }
            if (!rawPath) {
                replyToSameGuest({
                    type: 'download-terminal-file-result',
                    requestId,
                    ok: false,
                    error: '文件路径为空',
                });
                return;
            }
            invoke<HostDownloadFileResult>('host_download_terminal_file', {
                path: rawPath,
                cwd: rawCwd,
                suggestedName,
                hostId: auth.hostId,
            }).then(
                result => {
                    replyToSameGuest({
                        type: 'download-terminal-file-result',
                        requestId,
                        ok: true,
                        savedPath: result?.savedPath ?? '',
                        fileName: result?.fileName ?? '',
                        bytesWritten: typeof result?.bytesWritten === 'number' ? result.bytesWritten : 0,
                    });
                },
                error => {
                    replyToSameGuest({
                        type: 'download-terminal-file-result',
                        requestId,
                        ok: false,
                        error: String(error),
                    });
                }
            );
        } else if (desktopState.guestReady && message?.type === 'modelcat:open-terminal-file-external') {
            const originAtReq = desktopState.guestOrigin;
            const loadSeqAtReq = guestLoadSeq;
            const replyToSameGuest = (payload: Record<string, unknown>): void => {
                if (
                    !desktopState.guestReady
                    || desktopState.guestOrigin !== originAtReq
                    || guestLoadSeq !== loadSeqAtReq
                ) {
                    return;
                }
                sendToGuest(payload);
            };
            const rawHostId = typeof message.hostId === 'string' && message.hostId.trim()
                ? message.hostId.trim()
                : null;
            const auth = authorizeGuestHostId(rawHostId);
            if (!auth.ok) {
                replyToSameGuest({
                    type: 'modelcat:open-terminal-file-external-result',
                    requestId: message.requestId ?? null,
                    ok: false,
                    error: auth.error,
                });
                return;
            }
            handleGuestOpenExternalFile(
                { ...message, hostId: auth.hostId ?? undefined },
                replyToSameGuest
            );
        } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === 'reveal-local-file') {
            const rawPath = typeof message.path === 'string' ? message.path.trim() : '';
            if (rawPath) {
                void invoke('host_reveal_in_finder', { path: rawPath }).catch(() => {});
            }
        } else if (
            desktopState.guestReady
            && usesGuest(getCurrentPage())
            && isHostVisible()
            && message?.type === 'terminal-clipboard-write'
            && typeof message.text === 'string'
        ) {
            const text = message.text;
            if (text.length > 0 && text.length <= MAX_TERMINAL_CLIPBOARD_BYTES) {
                const byteLen = clipboardUtf8Encoder.encode(text).byteLength;
                if (byteLen > 0 && byteLen <= MAX_TERMINAL_CLIPBOARD_BYTES) {
                    void invoke('host_write_clipboard', { text }).catch(() => {
                        if (navigator.clipboard?.writeText) {
                            void navigator.clipboard.writeText(text).catch(() => {});
                        }
                    });
                }
            }
        } else if (desktopState.guestReady && message?.type === 'focus-guest') {
            if (usesGuest(getCurrentPage()) && getCurrentPage() === 'terminal' && !desktopState.sshMenuOpen && !document.querySelector('dialog[open]')) {
                focusGuestFrame();
            }
        } else if (desktopState.guestReady && message?.type === 'reset-ime-context') {
            if (usesGuest(getCurrentPage()) && getCurrentPage() === 'terminal' && !desktopState.sshMenuOpen && !document.querySelector('dialog[open]')) {
                const cycleResponder = message.stage === 2;
                void invoke('host_reset_ime_context', { cycleResponder })
                    .catch(() => {})
                    .finally(() => {
                        focusGuestFrame(() => {
                            if (desktopState.guestReady && getCurrentPage() === 'terminal' && !desktopState.sshMenuOpen && !document.querySelector('dialog[open]')) {
                                sendToGuest({ type: 'focus', page: 'terminal' });
                            }
                        });
                    });
            }
        } else if (desktopState.guestReady && message?.type === 'arrival-visible') {
            desktopState.workspaceArrival?.cleanup();
        } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === 'page-ready' && message.page === getCurrentPage()) {
            render();
            syncHostNativeTerminalOverlayState();
            if (message.page === 'terminal' && pendingTerminalAttach) {
                const pending = pendingTerminalAttach;
                pendingTerminalAttach = null;
                sendToGuest({
                    type: 'attach-session',
                    session: pending.session,
                    ...(pending.hostId ? { hostId: pending.hostId } : {}),
                });
            }
            const flushedShortcut = flushPendingGuestShortcut(getCurrentPage());
            if (message.focus) {
                const targetPage = getCurrentPage();
                const restore = message.restore;
                focusGuestFrame(() => {
                    if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === targetPage) {
                        sendToGuest({ type: 'focus', page: targetPage, restore });
                    }
                });
            } else if (!flushedShortcut && getCurrentPage() === 'terminal') {
                focusGuestFrame(() => {
                    if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === 'terminal') {
                        sendToGuest({ type: 'focus', page: 'terminal' });
                    }
                });
            }
        } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === 'page') {
            const destination = navigation.pageFor(message.page);
            if (destination?.id === 'overview' || (destination && !destination.host)) {
                if (destination.id !== 'overview') skipWorkspaceArrival();
                if (SUBVIEW_RETURN_PAGES.has(destination.id)) {
                    if (message.origin?.page === getCurrentPage() && destination.id !== getCurrentPage()) rememberOrigin(message.origin);
                } else {
                    clearReturnPath();
                }
                if (message.traceReturn) popReturnPathIfMatches(destination.id);

                const wantsLocalForTerminal = destination.id === 'terminal' && desktopState.targetMode === 'local_host';
                const wantsActiveSshOrigin = !wantsLocalForTerminal
                    && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
                const originMatchesDesired = wantsLocalForTerminal
                    ? isGuestOnLocalOrigin()
                    : wantsActiveSshOrigin
                        ? desktopState.guestOrigin === desktopState.activeSshHost?.origin
                        : !desktopState.activeSshHost;

                if (!originMatchesDesired) {
                    if (destination.id === 'terminal' && message.session && typeof message.session === 'object') {
                        const sourceHostId = desktopState.activeSshHost?.host_id || undefined;
                        pendingTerminalAttach = {
                            session: message.session as Record<string, unknown>,
                            hostId: sourceHostId,
                        };
                    }
                    void openPage(destination.id, false);
                    return;
                }

                setCurrentPage(destination.id);
                savePage();
                renderNavigation();
                syncHostNativeTerminalOverlayState(destination.id !== 'terminal');
            }
        } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === 'navigate-settings') {
            const section = typeof message.section === 'string' && message.section ? message.section : 'cat-relay';
            const cleanSection = section.trim().toLowerCase();
            if (cleanSection === 'egress') {
                void openPage('egress', true);
            } else if (cleanSection === 'remote' || cleanSection === 'bridge' || cleanSection === 'binding' || cleanSection === 'cat-account' || cleanSection === 'network') {
                void openPage('remote', true);
            } else {
                if (message.origin?.page === getCurrentPage()) rememberOrigin(message.origin);
                void openPage('settings', true, undefined, { section });
            }
        } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === 'host') {
            if (message.action === 'ssh-disconnect') {
                void switchToLocalHost({ disconnectActive: true });
                return;
            }
            if (message.action === 'stop') {
                if (desktopState.activeSshHost) {
                    void switchToLocalHost({ disconnectActive: true });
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
                    if (message.origin?.page === getCurrentPage()) rememberOrigin(message.origin);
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
}
