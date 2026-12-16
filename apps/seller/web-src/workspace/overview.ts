import { api } from './api';
import { loadCatAccountSummary } from './cat-account';
import { renderCatRelayConfigCard } from './cat-relay-config';
import { $, getErrorMessage, healthText, notify } from './dom';
import {
    isCatEgressProfileFresh,
    loadCatRelaySettings,
    loadStandaloneEgressProxyStatus,
    probeCatRelayProfile,
    resetCatEgressPrewarmCache,
} from './egress';
import {
    classifyCatSuspendedEgress,
    formatCatEgressRegionLabel,
    resolveCatEgressTierBadgeBase,
} from './egress-format';
import {
    guestOrigin,
    openBindingSettings,
    openEgressPage,
    showPage,
    showRequestsView,
} from './navigation';
import { refresh } from './polling';
import {
    embedded,
    gatewayNames,
    isRemoteTarget,
    isSshHost,
    isSshTarget,
    workspaceState,
} from './state';
import type {
    ActivityResponse,
    CatRelayConfig,
    RuntimeHealth,
    WorkspaceConnectionItem,
    WorkspaceNodeSnapshot,
} from './types';

let stopCoreArmed = false;
let stopCoreArmTimer = 0;
let stopCoreChecking = false;

export function clearStopCoreArm(): void {
    if (stopCoreArmTimer) {
        clearTimeout(stopCoreArmTimer);
        stopCoreArmTimer = 0;
    }
    if (!stopCoreArmed) return;
    stopCoreArmed = false;
    updateStopCoreLink();
}

export function updateStopCoreLink(): void {
    const stopCoreLink = $<HTMLElement>('.stop-workspace');
    if (!stopCoreLink || !embedded) return;
    const isSsh = isSshTarget();
    const isRemote = workspaceState.runtimeHealth?.target_mode === 'remote_vps';
    const label = isSsh
        ? '断开 SSH 连接'
        : isRemote
          ? '切换连接目标'
          : stopCoreArmed
            ? '再次点击确认停止'
            : '停止工作区';
    stopCoreLink.title = label;
    stopCoreLink.setAttribute('aria-label', label);
    stopCoreLink.dataset.armed = stopCoreArmed ? 'true' : 'false';
    const caption = stopCoreLink.querySelector('.topology-core-caption');
    if (caption) caption.textContent = label;
}

export function syncRemoteTargetCopy(): void {
    const remote = isRemoteTarget();
    const ssh = isSshTarget();
    const tokenInput = $<HTMLInputElement>('#token');
    if (tokenInput) {
        tokenInput.placeholder = remote || ssh ? '节点管理密钥' : '本地管理密钥';
    }
    const topologyTitle = $<HTMLElement>('#topology-title');
    if (topologyTitle) {
        const sshName =
            typeof workspaceState.runtimeHealth?.ssh_host_name === 'string'
                ? workspaceState.runtimeHealth.ssh_host_name.trim()
                : '';
        topologyTitle.textContent = ssh
            ? sshName
                ? `${sshName}（SSH）`
                : 'SSH 远端工作区'
            : remote
              ? '远程工作区'
              : '本机工作区';
    }
    const toggle = $<HTMLButtonElement>('#token-toggle');
    if (toggle && tokenInput) {
        const visible = tokenInput.type === 'text' && tokenInput.value.length > 0;
        const label = visible
            ? remote || ssh
                ? '隐藏节点管理密钥'
                : '隐藏本地管理密钥'
            : remote || ssh
              ? '显示节点管理密钥'
              : '显示本地管理密钥';
        toggle.title = label;
        toggle.setAttribute('aria-label', label);
    }
}

export function syncUnlockTokenToggle(): void {
    const input = $<HTMLInputElement>('#token');
    const toggle = $<HTMLButtonElement>('#token-toggle');
    if (!input || !toggle) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== 'password') {
        setUnlockTokenVisible(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = input.disabled || !hasValue;
}

export function setUnlockTokenVisible(visible: boolean): void {
    const input = $<HTMLInputElement>('#token');
    const toggle = $<HTMLButtonElement>('#token-toggle');
    if (!input || !toggle) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? 'text' : 'password';
    const remote = isRemoteTarget();
    const label = effective
        ? remote
            ? '隐藏节点管理密钥'
            : '隐藏本地管理密钥'
        : remote
          ? '显示节点管理密钥'
          : '显示本地管理密钥';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? 'eyeOff' : 'eye');
}

function setOverviewStripCell(
    cellId: string,
    valueId: string,
    subId: string,
    state: string,
    value: string,
    sub: string
): void {
    const cell = $<HTMLElement>(cellId);
    const valEl = $<HTMLElement>(valueId);
    const subEl = $<HTMLElement>(subId);
    if (!cell || !valEl || !subEl) return;
    cell.dataset.state = state || 'idle';
    valEl.textContent = value;
    subEl.textContent = sub;
    subEl.title = sub;
}

export function renderOverviewStatusStrip(
    s: WorkspaceNodeSnapshot | null,
    nodeRunning: boolean | null
): void {
    const conns = Array.isArray(s?.connections) ? s.connections : [];
    const enabledConns = conns.filter(c => c?.enabled !== false);
    if (!s) {
        setOverviewStripCell(
            '#strip-card-connections',
            '#strip-connections-value',
            '#strip-connections-sub',
            'offline',
            '暂不可用',
            '请检查节点连接'
        );
    } else if (conns.length > 0 && enabledConns.length > 0) {
        setOverviewStripCell(
            '#strip-card-connections',
            '#strip-connections-value',
            '#strip-connections-sub',
            'online',
            `${conns.length} 个来源`,
            `已启用 ${enabledConns.length} 个`
        );
    } else if (conns.length > 0) {
        setOverviewStripCell(
            '#strip-card-connections',
            '#strip-connections-value',
            '#strip-connections-sub',
            'pending',
            `${conns.length} 个来源`,
            '已全部停用'
        );
    } else {
        setOverviewStripCell(
            '#strip-card-connections',
            '#strip-connections-value',
            '#strip-connections-sub',
            'idle',
            '尚未添加',
            '添加模型来源后即可使用'
        );
    }

    const relayCfg = workspaceState.catRelaySettingsState;
    const relayConnCount = enabledConns.filter(c => c?.network_policy?.mode === 'cat_relay').length;
    if (relayCfg?.ready) {
        const ep = workspaceState.catEgressProfile;
        if (!ep) {
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                'pending',
                '检测中…',
                '正在同步固定出口'
            );
        } else if (ep.mode === 'anytls') {
            const tierLabel = resolveCatEgressTierBadgeBase(ep.tier);
            const regionLabel = formatCatEgressRegionLabel(ep.region);
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                ep.singbox_ready === false ? 'pending' : 'online',
                regionLabel || tierLabel,
                regionLabel ? tierLabel : '多端共用同一 IP'
            );
        } else if (ep.mode === 'wss_relay' || ep.mode === 'standard') {
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                'online',
                '标准出口',
                '多端共用同一 IP'
            );
        } else if (ep.mode === 'suspended') {
            const info = classifyCatSuspendedEgress(ep.error_code);
            const egressSub =
                info.kind === 'no_seat'
                    ? '多端共用同一 IP'
                    : info.kind === 'quota'
                      ? '流量已用尽，点击续费'
                      : info.kind === 'expired'
                        ? '固定出口已到期，点击续费'
                        : '前往固定出口查看';
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                info.kind === 'no_seat' ? 'idle' : 'pending',
                info.kind === 'no_seat' ? '未开启' : info.badge,
                egressSub
            );
        } else if (ep.mode === 'offline') {
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                'offline',
                '节点离线',
                '已阻断直连，点击排查'
            );
        } else {
            setOverviewStripCell(
                '#strip-card-egress',
                '#strip-egress-value',
                '#strip-egress-sub',
                'pending',
                '连接异常',
                '前往重新检测'
            );
        }
    } else if (relayConnCount > 0 || Boolean(s?.config?.cat_relay?.gateway_url)) {
        setOverviewStripCell(
            '#strip-card-egress',
            '#strip-egress-value',
            '#strip-egress-sub',
            'pending',
            '未开启',
            '配置 CAT API Key 后启用'
        );
    } else {
        setOverviewStripCell(
            '#strip-card-egress',
            '#strip-egress-value',
            '#strip-egress-sub',
            'idle',
            '未配置',
            '多端共用同一 IP'
        );
    }

    const bound = Boolean(s?.binding?.node_id);
    const bridgePaused = Boolean(s?.config?.private_bridge_paused);
    const bridgeConnCount = Number(s?.private_bridge_enabled_count || 0);
    if (!s) {
        setOverviewStripCell(
            '#strip-card-remote',
            '#strip-remote-value',
            '#strip-remote-sub',
            'offline',
            '暂不可用',
            '在其他设备调用本机模型'
        );
    } else if (!bound) {
        setOverviewStripCell(
            '#strip-card-remote',
            '#strip-remote-value',
            '#strip-remote-sub',
            'idle',
            '未开启',
            '在其他设备调用本机模型'
        );
    } else if (bridgePaused) {
        setOverviewStripCell(
            '#strip-card-remote',
            '#strip-remote-value',
            '#strip-remote-sub',
            'paused',
            '已暂停',
            bridgeConnCount > 0 ? `已映射 ${bridgeConnCount} 个来源` : '在其他设备调用本机模型'
        );
    } else {
        const gwOnline = s?.runtime?.connection === 'online';
        setOverviewStripCell(
            '#strip-card-remote',
            '#strip-remote-value',
            '#strip-remote-sub',
            gwOnline ? 'online' : 'pending',
            gwOnline ? '已连接' : gatewayNames[s?.runtime?.connection] || '连接中',
            bridgeConnCount > 0 ? `已映射 ${bridgeConnCount} 个来源` : '尚未映射来源'
        );
    }

    const activeRequests = workspaceState.activeRequests;
    if (!nodeRunning || !s || activeRequests === null) {
        setOverviewStripCell(
            '#strip-card-requests',
            '#strip-requests-value',
            '#strip-requests-sub',
            'idle',
            '—',
            !s ? '暂不可用' : '同步中'
        );
    } else {
        const activeNum = Math.max(0, Math.trunc(Number(activeRequests) || 0));
        setOverviewStripCell(
            '#strip-card-requests',
            '#strip-requests-value',
            '#strip-requests-sub',
            activeNum > 0 ? 'online' : 'idle',
            String(activeNum),
            activeNum > 0 ? '处理中' : '空闲'
        );
    }
}

export function renderWorkspaceRuntime(): void {
    syncRemoteTargetCopy();
    const s = workspaceState.nodeSnapshot;
    const isBoundNode = Boolean(s?.binding?.node_id);
    const bridgePaused = Boolean(s?.config?.private_bridge_paused);
    const gateway = !s
        ? '未知'
        : !isBoundNode
          ? '未开启'
          : bridgePaused
            ? '已暂停'
            : s.runtime.connection === 'online'
              ? '已连接'
              : gatewayNames[s.runtime.connection] || '连接中';
    const visuals = window.modelcatVisuals;
    const workspaceRunning = workspaceState.runtimeHealth.vm_running ?? (s ? true : null);
    const workspaceStateLabel =
        workspaceRunning == null ? 'idle' : workspaceRunning ? 'online' : 'offline';
    const gatewayStateMap: Record<string, string> = {
        online: 'online',
        connecting: 'pending',
        reconnecting: 'pending',
        drained: 'offline',
        offline: 'offline',
    };
    const gatewayState = !isBoundNode
        ? 'idle'
        : bridgePaused
          ? 'paused'
          : (s?.runtime?.connection ? gatewayStateMap[s.runtime.connection] : undefined) || 'idle';
    const nodeRunning =
        workspaceState.runtimeHealth.node_running === false ? false : s ? true : null;
    const active = s ? (workspaceState.activeRequests ?? s.runtime.active) : 0;

    const isLoopbackBaseUrl = (base: string | undefined): boolean => {
        const raw = String(base || '').trim();
        if (!raw) return false;
        let parsed: URL;
        try {
            parsed = new URL(raw);
        } catch {
            return false;
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
        const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
        return (
            host === '127.0.0.1' ||
            host === 'localhost' ||
            host.endsWith('.localhost') ||
            host === '::1' ||
            host === '0.0.0.0'
        );
    };
    const isLocalConnection = (connection: WorkspaceConnectionItem | undefined): boolean => {
        if (!connection) return false;
        if (connection.protocol === 'ollama') return true;
        if (connection.protocol === 'cat_platform' || connection.protocol === 'antigravity') {
            return false;
        }
        if (connection.oauth || connection.source_kind === 'oauth_claude') return false;
        return isLoopbackBaseUrl(connection.base);
    };
    const localIds = new Set<string>(s?.ollama_models || []);
    for (const connection of s?.connections || []) {
        if (isLocalConnection(connection)) {
            for (const model of connection.models || []) localIds.add(model.id);
        }
    }

    const relayConnCount = (s?.connections || []).filter(
        c => c?.enabled !== false && c?.network_policy?.mode === 'cat_relay'
    ).length;
    let egressState = 'idle';
    let egressRegion = '';
    if (workspaceState.catRelaySettingsState?.ready) {
        const ep = workspaceState.catEgressProfile;
        if (!ep) {
            egressState = 'pending';
        } else if (ep.mode === 'anytls') {
            egressState = ep.singbox_ready === false ? 'pending' : 'online';
            egressRegion = String(ep.region || '').trim().toUpperCase();
        } else if (ep.mode === 'wss_relay' || ep.mode === 'standard') {
            egressState = 'online';
            egressRegion = String(ep.region || '').trim().toUpperCase();
        } else if (ep.mode === 'suspended') {
            const info = classifyCatSuspendedEgress(ep.error_code);
            egressState = info.kind === 'no_seat' ? 'idle' : 'pending';
        } else {
            egressState = 'pending';
        }
    } else if (relayConnCount > 0) {
        egressState = 'pending';
    }

    visuals?.topologyState({
        workspace: workspaceStateLabel,
        active,
        recentCount: workspaceState.recentRequestCount,
        agentRunning:
            workspaceState.runtimeHealth.agent_running === true ||
            (!s?.vm_workspace && Boolean(s?.local_models?.length)),
        subscriberActive: workspaceState.subscriberActive,
        gateway: gatewayState,
        gatewayUrl: s?.binding?.gateway_url,
        hasCloud: s?.local_models?.some(id => !localIds.has(id)),
        hasLocal: s?.local_models?.some(id => localIds.has(id)),
        egressReady: egressState === 'online',
        egressState,
        egressRegion,
        vmWorkspace: Boolean(s?.vm_workspace),
    });
    visuals?.stateBadge(
        $<HTMLElement>('#topology-status'),
        workspaceStateLabel,
        healthText(workspaceRunning, '运行中', '已停止')
    );
    visuals?.stateBadge($<HTMLElement>('#connection'), gatewayState, '远程访问 ' + gateway);

    const hasModel = Boolean(s?.local_models?.length);
    const next = $<HTMLButtonElement>('#workspace-next');
    const hasConnections = Boolean(s?.connections?.length);
    const nextLabel = hasModel ? '调试模型' : hasConnections ? '检查来源' : '添加来源';
    if (next && next.dataset.label !== nextLabel) {
        next.dataset.label = nextLabel;
        next.replaceChildren(nextLabel);
        visuals?.setIcon(next, hasModel ? 'sliders' : hasConnections ? 'refresh' : 'plus');
    }
    if (next) next.disabled = !s;

    const issue =
        workspaceState.runtimeHealth.issue ||
        (workspaceState.runtimeHealth.vm_running === false
            ? s?.vm_workspace
                ? '工作区已停止'
                : '本机工作区已停止'
            : workspaceState.runtimeHealth.docker_ready === false
              ? '工作区服务未就绪'
              : !s && workspaceState.config
                ? '无法读取工作区状态'
                : '');
    const issueEl = $<HTMLElement>('#runtime-issue');
    if (issueEl && issueEl.textContent !== issue) issueEl.textContent = issue;
    updateStopCoreLink();
    renderOverviewStatusStrip(s, nodeRunning);
}

export async function refreshOverviewCatStatus(force = false): Promise<void> {
    if (!workspaceState.token) return;
    if (!embedded && (workspaceState.catRelayLoading || workspaceState.catEgressPrewarmInFlight)) {
        return;
    }
    const now = Date.now();
    if (!force && workspaceState.lastOverviewCatSyncAt && now - workspaceState.lastOverviewCatSyncAt < 30000) {
        return;
    }
    workspaceState.lastOverviewCatSyncAt = now;
    try {
        const cfg = await api<CatRelayConfig>('/api/cat-relay/config');
        renderCatRelayConfigCard(cfg);
    } catch {}
    const tasks: Promise<unknown>[] = [loadCatAccountSummary().catch(() => null)];
    if (workspaceState.catRelaySettingsState?.ready) {
        if (
            !isCatEgressProfileFresh() &&
            !workspaceState.catEgressProfileInFlight &&
            !workspaceState.catRelayLoading
        ) {
            tasks.push(
                probeCatRelayProfile('', {
                    silent: true,
                    fresh: false,
                    preserveOnError: true,
                }).catch(() => null)
            );
        }
    } else {
        workspaceState.catEgressProfile = null;
    }
    await Promise.all(tasks);
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
}

export function initOverviewListeners(): void {
    const stopCoreLink = $<HTMLElement>('.stop-workspace');
    if (stopCoreLink) {
        if (!embedded) {
            stopCoreLink.removeAttribute('href');
            stopCoreLink.setAttribute('role', 'button');
            stopCoreLink.setAttribute('tabindex', '0');
            stopCoreLink.title = '命令行独立运行中（请在终端按 Ctrl+C 停止）';
            stopCoreLink.setAttribute('aria-label', stopCoreLink.title);
        }
        const handleCoreStop = async (event: Event) => {
            event.preventDefault();
            if (embedded) {
                if (isSshTarget()) {
                    clearStopCoreArm();
                    parent.postMessage({ type: 'host', action: 'ssh-disconnect' }, '*');
                    return;
                }
                if (workspaceState.runtimeHealth?.target_mode === 'remote_vps') {
                    clearStopCoreArm();
                    parent.postMessage({ type: 'host', action: 'settings', section: 'runtime' }, '*');
                    return;
                }
                if (!stopCoreArmed) {
                    if (stopCoreChecking) return;
                    stopCoreChecking = true;
                    let fresh: ActivityResponse | null = null;
                    let probeFailed = false;
                    try {
                        fresh = await api<ActivityResponse>(
                            '/api/activity',
                            undefined,
                            AbortSignal.timeout(1200)
                        );
                    } catch {
                        probeFailed = true;
                    } finally {
                        stopCoreChecking = false;
                    }
                    const activeCount = Math.max(
                        Number(fresh?.active ?? 0),
                        Number(workspaceState.activeRequests || 0),
                        Number(workspaceState.nodeSnapshot?.runtime?.active || 0)
                    );
                    if (activeCount > 0 || probeFailed) {
                        stopCoreArmed = true;
                        updateStopCoreLink();
                        notify(
                            activeCount > 0
                                ? `当前有 ${activeCount} 个进行中的请求，再次点击确认停止工作区`
                                : '无法确认当前是否有进行中的请求，再次点击确认停止工作区'
                        );
                        stopCoreArmTimer = window.setTimeout(clearStopCoreArm, 4000);
                        return;
                    }
                }
                clearStopCoreArm();
                parent.postMessage({ type: 'host', action: 'stop' }, '*');
            } else {
                notify('当前为命令行独立运行模式，请在终端按 Ctrl+C 停止节点');
            }
        };
        stopCoreLink.addEventListener('click', event => {
            void handleCoreStop(event);
        });
        stopCoreLink.addEventListener('keydown', event => {
            if (!embedded && (event.key === 'Enter' || event.key === ' ')) {
                void handleCoreStop(event);
            }
        });
    }

    $('#token')?.addEventListener('input', syncUnlockTokenToggle);
    $('#token-toggle')?.addEventListener('click', () => {
        const input = $<HTMLInputElement>('#token');
        if (input && !input.disabled && input.value.length > 0) {
            setUnlockTokenVisible(input.type === 'password');
        }
    });

    const unlockForm = $<HTMLFormElement>('#unlock-form');
    if (unlockForm) {
        unlockForm.onsubmit = e => {
            e.preventDefault();
            workspaceState.token = $<HTMLInputElement>('#token')?.value.trim() || '';
            setUnlockTokenVisible(false);
            syncUnlockTokenToggle();
            sessionStorage.setItem('node-token', workspaceState.token);
            resetCatEgressPrewarmCache();
            workspaceState.catRelayLoaded = false;
            workspaceState.catRelayConfigFingerprint = '';
            refresh().catch(err => notify(getErrorMessage(err)));
            if (
                workspaceState.currentPage === 'network' ||
                workspaceState.currentPage === 'egress' ||
                workspaceState.currentPage === 'remote'
            ) {
                void loadCatRelaySettings(true);
                if (
                    workspaceState.currentPage === 'egress' &&
                    !workspaceState.catEgressProxyInFlight
                ) {
                    void loadStandaloneEgressProxyStatus();
                }
            }
        };
    }

    window.addEventListener('modelcat-runtime', event => {
        const customEv = event as CustomEvent<RuntimeHealth>;
        workspaceState.runtimeHealth = customEv.detail || {};
        window.modelcatLauncher?.setHostMode?.(
            workspaceState.runtimeHealth?.target_mode || (isSshHost ? 'ssh_host' : '')
        );
        window.modelcatTerminal?.setRemoteMode?.(isRemoteTarget());
        syncRemoteTargetCopy();
        updateStopCoreLink();
        renderWorkspaceRuntime();
    });

    $('#strip-card-egress')?.addEventListener('click', () => {
        openEgressPage();
    });
    $('#strip-card-remote')?.addEventListener('click', () => openBindingSettings());
    $('#strip-card-requests')?.addEventListener('click', () => {
        const activeCount =
            workspaceState.activeRequests == null
                ? 0
                : Math.max(0, Math.trunc(Number(workspaceState.activeRequests) || 0));
        const statusEl = $<HTMLSelectElement>('#history-status');
        if (statusEl) {
            statusEl.value = activeCount > 0 ? 'running' : '';
        }
        showRequestsView('log');
        showPage('requests', true);
    });

    $('.topology-panel .topology')?.addEventListener('click', event => {
        const target = event.target as HTMLElement | null;
        const node = target?.closest<HTMLButtonElement>('button[data-node]');
        if (!node) return;
        if (node.dataset.node === 'agent') {
            if (workspaceState.nodeSnapshot?.vm_workspace) {
                if (embedded) {
                    parent.postMessage({ type: 'host', action: 'tools', origin: guestOrigin() }, '*');
                } else {
                    location.href = 'tauri://localhost/vm.html?page=tools';
                }
            } else {
                showPage('local', true);
            }
            return;
        }
        if (node.dataset.node === 'gateway' || node.dataset.node === 'remoteBadge') {
            openBindingSettings();
            return;
        }
        if (node.dataset.node === 'egress') {
            openEgressPage();
            return;
        }
        showPage('models', true);
        window.modelcatConnections?.showSource(node.dataset.node === 'localModel' ? 'local' : 'all');
    });

    window.modelcatOpenTrial = (trigger = null) => {
        window.modelcatConnections?.openTrial(trigger);
    };

    const nextBtn = $<HTMLButtonElement>('#workspace-next');
    if (nextBtn) {
        nextBtn.onclick = () => {
            const trigger = $<HTMLButtonElement>('#workspace-next');
            if (workspaceState.nodeSnapshot?.local_models?.length) {
                window.modelcatOpenTrial?.(trigger);
                return;
            }
            showPage('models', true);
            window.modelcatConnections?.showSource('all');
            if (workspaceState.nodeSnapshot?.connections?.length) return;
            window.modelcatConnections?.openAdd('picker');
        };
    }
}
