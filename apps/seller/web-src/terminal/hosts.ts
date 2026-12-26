import type { TerminalContext, TerminalHostInfo } from './types';

export const LOCAL_HOST_ID = 'local';
const SSH_TAB_KEY_PREFIX = 'ssh:';
const CONNECT_SSH_HOST_TIMEOUT_MS = 135_000;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff]/;

export function formatCompactHostLabel(raw: string): string {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed || trimmed === '本机') return '本机';
    if (/\s/.test(trimmed) || CJK_RE.test(trimmed)) {
        return trimmed;
    }
    const atIdx = trimmed.indexOf('@');
    let hostPart = atIdx > 0 && atIdx < trimmed.length - 1
        ? trimmed.slice(atIdx + 1)
        : trimmed;
    const bracketedIpv6 = /^\[([^\]]+)\](?::\d+)?$/.exec(hostPart);
    if (bracketedIpv6) {
        hostPart = bracketedIpv6[1];
    } else if (/^[^:]+:\d+$/.test(hostPart)) {
        hostPart = hostPart.slice(0, hostPart.lastIndexOf(':'));
    }
    if (hostPart.includes(':') || IPV4_RE.test(hostPart)) {
        return hostPart;
    }
    if (hostPart.includes('.')) {
        const firstLabel = hostPart.split('.')[0]?.trim();
        if (firstLabel) {
            return firstLabel;
        }
    }
    return hostPart || trimmed;
}

export function normalizeHostId(raw: unknown): string {
    if (typeof raw !== 'string') return LOCAL_HOST_ID;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === LOCAL_HOST_ID) return LOCAL_HOST_ID;
    return trimmed;
}

export function makeTabKey(hostId: string, remoteSessionId: string): string {
    const normalized = normalizeHostId(hostId);
    if (normalized === LOCAL_HOST_ID) {
        return remoteSessionId;
    }
    return `${SSH_TAB_KEY_PREFIX}${normalized}:${remoteSessionId}`;
}

export function parseTabKey(tabKey: string): { hostId: string; sessionId: string } {
    if (tabKey.startsWith(SSH_TAB_KEY_PREFIX)) {
        const rest = tabKey.slice(SSH_TAB_KEY_PREFIX.length);
        const sepIdx = rest.indexOf(':');
        if (sepIdx > 0 && sepIdx + 1 < rest.length) {
            return {
                hostId: normalizeHostId(rest.slice(0, sepIdx)),
                sessionId: rest.slice(sepIdx + 1),
            };
        }
    }
    return {
        hostId: LOCAL_HOST_ID,
        sessionId: tabKey,
    };
}

export function apiPathForHost(hostId: string, path: string): string {
    const normalized = normalizeHostId(hostId);
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    if (normalized === LOCAL_HOST_ID) {
        return cleanPath;
    }
    return `/api/ssh-proxy/${encodeURIComponent(normalized)}${cleanPath}`;
}

export function wsUrlForHostSession(
    hostId: string,
    remoteSessionId: string,
    ticket: string
): string {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = window.MODELCAT_BASE_PATH || '';
    const normalized = normalizeHostId(hostId);
    if (normalized === LOCAL_HOST_ID) {
        return `${proto}//${location.host}${basePath}/api/terminal/sessions/${encodeURIComponent(remoteSessionId)}/ws?ticket=${encodeURIComponent(ticket)}`;
    }
    return `${proto}//${location.host}${basePath}/api/ssh-proxy/${encodeURIComponent(normalized)}/api/terminal/sessions/${encodeURIComponent(remoteSessionId)}/ws?ticket=${encodeURIComponent(ticket)}`;
}

const ALLOWED_HOST_MESSAGE_ORIGINS = new Set([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'null',
]);

export function registerHostsController(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    let connectReqSeq = 0;
    const pendingHostConnects = new Map<
        string,
        {
            hostId: string;
            resolve: (result: { ok: boolean; error?: string }) => void;
            timer: number;
        }
    >();

    function getHosts(): TerminalHostInfo[] {
        return state.hosts;
    }

    function isMultiHostAvailable(): boolean {
        return state.hosts.length > 1;
    }

    function getHostById(hostId: string): TerminalHostInfo | undefined {
        const normalized = normalizeHostId(hostId);
        return state.hosts.find(h => h.id === normalized);
    }

    function getHostLabel(hostId: string): string {
        const normalized = normalizeHostId(hostId);
        const found = getHostById(normalized);
        if (found?.label) return found.label;
        return normalized === LOCAL_HOST_ID ? '本机' : normalized;
    }

    function getCompactHostLabel(hostId: string): string {
        return formatCompactHostLabel(getHostLabel(hostId));
    }

    function getHostBadgeTitle(hostId: string): string {
        const normalized = normalizeHostId(hostId);
        if (normalized === LOCAL_HOST_ID) return '本机';
        const found = getHostById(normalized);
        const fullLabel = getHostLabel(normalized);
        const target = found?.sshTarget?.trim();
        if (target && target !== fullLabel) {
            return `${fullLabel} (${target})`;
        }
        return fullLabel;
    }

    function shouldShowHostBadge(hostId?: string | null): boolean {
        if (state.hosts.length > 1) return true;
        return Boolean(hostId && normalizeHostId(hostId) !== LOCAL_HOST_ID);
    }

    function getSelectedTargetHostId(): string {
        const normalized = normalizeHostId(state.selectedTargetHostId);
        if (state.hosts.some(h => h.id === normalized)) {
            return normalized;
        }
        return LOCAL_HOST_ID;
    }

    function setSelectedTargetHostId(hostId: string): void {
        const normalized = normalizeHostId(hostId);
        const valid = state.hosts.some(h => h.id === normalized) ? normalized : LOCAL_HOST_ID;
        if (state.selectedTargetHostId === valid) return;
        state.selectedTargetHostId = valid;
        renderHostPickers();
        if (state.quickLaunchOpen) {
            actions.onQuickLaunchHostChanged?.();
        }
    }

    function renderPickerInto(
        container: HTMLElement | null,
        opts: {
            selectedHostId: string;
            onSelect: (hostId: string) => void;
            compact?: boolean;
            disabled?: boolean;
        }
    ): void {
        if (!container) return;
        if (!isMultiHostAvailable()) {
            container.hidden = true;
            container.replaceChildren();
            return;
        }
        container.hidden = false;
        const frag = document.createDocumentFragment();
        for (const host of state.hosts) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = opts.compact
                ? 'term-host-picker-pill term-host-picker-pill-compact'
                : 'term-host-picker-pill';
            btn.dataset.hostId = host.id;
            btn.dataset.hostKind = host.kind;
            btn.dataset.connected = String(host.connected);
            btn.dataset.connecting = String(Boolean(host.connecting));
            const selected = host.id === opts.selectedHostId;
            btn.setAttribute('aria-pressed', String(selected));
            btn.disabled = Boolean(opts.disabled) || Boolean(host.connecting);

            const dot = document.createElement('span');
            dot.className = 'term-host-picker-dot';
            dot.dataset.tone = host.connecting
                ? 'connecting'
                : host.connected
                    ? 'online'
                    : 'idle';
            dot.setAttribute('aria-hidden', 'true');

            const label = document.createElement('span');
            label.className = 'term-host-picker-label';
            label.textContent = host.connecting ? `${host.label} 连接中` : host.label;

            btn.title = host.kind === 'local'
                ? '在本机打开终端'
                : host.connected
                    ? `在 ${host.label}（${host.sshTarget || host.id}）打开终端`
                    : `点击连接并在 ${host.label}（${host.sshTarget || host.id}）打开终端`;
            btn.append(dot, label);
            btn.addEventListener('click', ev => {
                ev.stopPropagation();
                opts.onSelect(host.id);
            });
            frag.append(btn);
        }
        container.replaceChildren(frag);
    }

    function renderHostPickers(): void {
        const selected = getSelectedTargetHostId();
        actions.renderNewShellMenu?.();
        renderPickerInto(dom.emptyHostPickerEl, {
            selectedHostId: selected,
            onSelect: hostId => setSelectedTargetHostId(hostId),
            compact: false,
            disabled: state.remoteMode || state.restoringSnapshot,
        });
        if (dom.qlHostRowEl && dom.qlHostPickerEl) {
            dom.qlHostRowEl.hidden = !isMultiHostAvailable();
            renderPickerInto(dom.qlHostPickerEl, {
                selectedHostId: selected,
                onSelect: hostId => setSelectedTargetHostId(hostId),
                compact: false,
                disabled: state.remoteMode,
            });
        }
        for (const node of state.slotNodes) {
            if (node.emptyHostPickerEl) {
                renderPickerInto(node.emptyHostPickerEl, {
                    selectedHostId: selected,
                    onSelect: hostId => setSelectedTargetHostId(hostId),
                    compact: true,
                    disabled: state.remoteMode,
                });
            }
        }
    }

    function ensureHostConnected(hostId: string): Promise<{ ok: boolean; error?: string }> {
        const normalized = normalizeHostId(hostId);
        if (normalized === LOCAL_HOST_ID) {
            return Promise.resolve({ ok: true });
        }
        const host = getHostById(normalized);
        if (host?.connected) {
            return Promise.resolve({ ok: true });
        }
        if (!window.parent || window.parent === window || typeof window.parent.postMessage !== 'function') {
            return Promise.resolve({ ok: false, error: 'SSH 主机未连接' });
        }
        const requestId = `ssh-conn-${++connectReqSeq}-${Date.now()}`;
        if (host) {
            host.connecting = true;
            renderHostPickers();
        }
        return new Promise(resolve => {
            const timer = window.setTimeout(() => {
                pendingHostConnects.delete(requestId);
                const latest = getHostById(normalized);
                if (latest) {
                    latest.connecting = false;
                    renderHostPickers();
                }
                resolve({ ok: false, error: '连接 SSH 主机超时，请重试' });
            }, CONNECT_SSH_HOST_TIMEOUT_MS);

            pendingHostConnects.set(requestId, { hostId: normalized, resolve, timer });
            window.parent.postMessage(
                {
                    type: 'modelcat:connect-ssh-host',
                    requestId,
                    hostId: normalized,
                    activateSidebar: false,
                },
                '*'
            );
        });
    }

    function setHostsRoster(rawHosts: unknown, rawActiveHostId?: unknown, hostsLoaded?: boolean): void {
        const incoming = Array.isArray(rawHosts) ? rawHosts : [];
        const normalizedHosts: TerminalHostInfo[] = [];
        const seen = new Set<string>();

        for (const item of incoming) {
            if (!item || typeof item !== 'object') continue;
            const rec = item as Record<string, unknown>;
            const id = normalizeHostId(rec.id);
            if (seen.has(id)) continue;
            seen.add(id);
            const kind: 'local' | 'ssh' = id === LOCAL_HOST_ID || rec.kind === 'local' ? 'local' : 'ssh';
            const label = typeof rec.label === 'string' && rec.label.trim()
                ? rec.label.trim()
                : (kind === 'local' ? '本机' : id);
            const disconnectReason = rec.disconnectReason === 'explicit' || rec.disconnectReason === 'dropped'
                ? rec.disconnectReason
                : undefined;
            normalizedHosts.push({
                id,
                label,
                kind,
                sshTarget: typeof rec.sshTarget === 'string' ? rec.sshTarget : undefined,
                connected: Boolean(rec.connected),
                connecting: Boolean(rec.connecting),
                error: typeof rec.error === 'string' && rec.error.trim() ? rec.error.trim() : undefined,
                ...(disconnectReason ? { disconnectReason } : {}),
            });
        }

        if (!seen.has(LOCAL_HOST_ID)) {
            normalizedHosts.unshift({
                id: LOCAL_HOST_ID,
                label: '本机',
                kind: 'local',
                connected: true,
            });
        }

        const prevConnectedSet = new Set(state.hosts.filter(h => h.connected).map(h => h.id));
        const prevDroppedSet = new Set(
            state.hosts
                .filter(h => h.kind === 'ssh' && !h.connected && h.disconnectReason === 'dropped')
                .map(h => h.id)
        );
        const prevIdsSet = new Set(state.hosts.map(h => h.id));
        const nextConnectedSet = new Set(normalizedHosts.filter(h => h.connected).map(h => h.id));
        const nextDroppedSet = new Set(
            normalizedHosts
                .filter(h => h.kind === 'ssh' && !h.connected && h.disconnectReason === 'dropped')
                .map(h => h.id)
        );

        const prevSidebarHostId = state.activeSidebarHostId;
        const prevSelectedTargetHostId = state.selectedTargetHostId;
        const nextSidebarHostId = rawActiveHostId !== undefined
            ? normalizeHostId(rawActiveHostId)
            : state.activeSidebarHostId;

        state.hosts = normalizedHosts;
        state.activeSidebarHostId = normalizedHosts.some(h => h.id === nextSidebarHostId)
            ? nextSidebarHostId
            : LOCAL_HOST_ID;

        if (nextSidebarHostId !== prevSidebarHostId) {
            state.selectedTargetHostId = state.activeSidebarHostId;
        } else if (!normalizedHosts.some(h => h.id === state.selectedTargetHostId)) {
            state.selectedTargetHostId = LOCAL_HOST_ID;
        }
        const selectedTargetHostChanged = state.selectedTargetHostId !== prevSelectedTargetHostId;

        const hostById = new Map<string, TerminalHostInfo>();
        for (const h of normalizedHosts) hostById.set(h.id, h);

        let anyTabHostStateChanged = false;
        for (const tab of state.tabs.values()) {
            if (tab.hostId === LOCAL_HOST_ID) continue;
            const host = hostById.get(tab.hostId);
            if (host && host.connected) {
                if (tab.hostDisconnected) {
                    tab.hostDisconnected = false;
                    tab.disconnected = false;
                    tab.reconnectAttempts = 0;
                    anyTabHostStateChanged = true;
                }
                actions.syncTabHostDisconnectNotice?.(tab);
            } else if (host && !host.connected && host.disconnectReason === 'dropped') {
                if (!tab.hostDisconnected) {
                    tab.hostDisconnected = true;
                    anyTabHostStateChanged = true;
                }
                actions.suspendTabWs?.(tab);
                actions.syncTabHostDisconnectNotice?.(tab);
            } else {
                if (tab.hostDisconnected) {
                    tab.hostDisconnected = false;
                    anyTabHostStateChanged = true;
                }
                actions.syncTabHostDisconnectNotice?.(tab);
            }
        }

        let topologyChanged = prevConnectedSet.size !== nextConnectedSet.size
            || prevIdsSet.size !== normalizedHosts.length
            || prevDroppedSet.size !== nextDroppedSet.size;
        if (!topologyChanged) {
            for (const id of nextConnectedSet) {
                if (!prevConnectedSet.has(id)) {
                    topologyChanged = true;
                    break;
                }
            }
        }
        if (!topologyChanged) {
            for (const id of nextDroppedSet) {
                if (!prevDroppedSet.has(id)) {
                    topologyChanged = true;
                    break;
                }
            }
        }

        renderHostPickers();
        actions.renderTabBar?.();
        actions.renderSlotHeaders?.();
        actions.renderInfoBar?.();
        state.previewController?.onHostsUpdated?.();
        if (state.quickLaunchOpen) {
            if (selectedTargetHostChanged) {
                actions.onQuickLaunchHostChanged?.();
            } else {
                actions.renderQuickLaunch?.();
            }
        }
        if (state.jumpPaletteOpen) {
            actions.renderJumpPaletteList?.(false);
        }

        const hasAnySshHost = normalizedHosts.some(h => h.kind === 'ssh');
        const isAuthoritative = hostsLoaded === true || (hostsLoaded === undefined && hasAnySshHost);
        const becameAuthoritative = isAuthoritative && !state.hasReceivedAuthoritativeHostsRoster;
        if (becameAuthoritative) {
            state.hasReceivedAuthoritativeHostsRoster = true;
            if (state.rosterWaitTimer) {
                window.clearTimeout(state.rosterWaitTimer);
                state.rosterWaitTimer = 0;
            }
        }

        if (anyTabHostStateChanged || topologyChanged) {
            actions.syncTabStreams?.();
            actions.scheduleNativeLayoutSync?.({ immediate: true, force: true });
        }

        if (becameAuthoritative) {
            actions.maybeAutoRestoreWorkspaceSnapshot?.();
        }

        if (topologyChanged && state.api && !state.remoteMode && !state.restoringSnapshot) {
            void actions.syncSessionsFromServer?.(false);
        }
    }

    window.addEventListener('message', event => {
        const isEmbeddedFrame = window.self !== window.top;
        if (isEmbeddedFrame) {
            if (event.source !== window.parent) return;
        } else if (event.source !== window && event.source !== window.parent) {
            return;
        }
        const originAllowed = ALLOWED_HOST_MESSAGE_ORIGINS.has(event.origin)
            || event.origin === window.location.origin;
        if (!originAllowed) return;
        const msg = event.data as Record<string, unknown> | null | undefined;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'modelcat:hosts-updated') {
            setHostsRoster(
                msg.hosts,
                msg.activeHostId,
                typeof msg.hostsLoaded === 'boolean' ? msg.hostsLoaded : undefined
            );
        } else if (msg.type === 'modelcat:connect-ssh-host:result') {
            const reqId = msg.requestId !== undefined && msg.requestId !== null ? String(msg.requestId) : '';
            const pending = reqId ? pendingHostConnects.get(reqId) : undefined;
            if (!pending) return;
            pendingHostConnects.delete(reqId);
            window.clearTimeout(pending.timer);
            const host = getHostById(pending.hostId);
            if (host) {
                host.connecting = false;
                if (msg.ok) {
                    host.connected = true;
                    host.error = undefined;
                }
                renderHostPickers();
            }
            pending.resolve({
                ok: Boolean(msg.ok),
                error: typeof msg.error === 'string' && msg.error ? msg.error : undefined,
            });
        }
    });

    actions.getHosts = getHosts;
    actions.isMultiHostAvailable = isMultiHostAvailable;
    actions.getHostById = getHostById;
    actions.getHostLabel = getHostLabel;
    actions.getCompactHostLabel = getCompactHostLabel;
    actions.getHostBadgeTitle = getHostBadgeTitle;
    actions.shouldShowHostBadge = shouldShowHostBadge;
    actions.getSelectedTargetHostId = getSelectedTargetHostId;
    actions.setSelectedTargetHostId = setSelectedTargetHostId;
    actions.renderHostPickers = renderHostPickers;
    actions.ensureHostConnected = ensureHostConnected;
    actions.setHostsRoster = setHostsRoster;
}
