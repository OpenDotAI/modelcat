import { api } from './api';
import { renderCatLocalBridgeState, syncCatAccountControlsDisabled } from './cat-account';
import { finishStandaloneDocking, reportWorkspaceReady } from './docking';
import { $, countRecentRequests } from './dom';
import {
    clearCatEgressProxyWarmupTimer,
    loadCatRelaySettings,
    pollCatEgressProfileOnce,
    shouldPollCatEgress,
    stopCatEgressPoll,
    syncCatEgressPoll,
} from './egress';
import { refreshOverviewCatStatus, renderWorkspaceRuntime } from './overview';
import { renderProxyMode, renderWarmupCard, syncWarmupPlacement } from './settings';
import { embedded, workspaceState } from './state';
import type { ActivityResponse, TrafficData, WorkspaceNodeSnapshot } from './types';

let refreshSeq = 0;
let refreshController: AbortController | null = null;

export function updateInternetStatus(): void {
    const el = $<HTMLElement>('#internet-status');
    if (el) el.hidden = navigator.onLine !== false;
}

export function renderLocalModels(
    models: string[],
    aliases: Record<string, string> = {},
    scopedRoutePrefixes = true
): void {
    window.modelcatConnections?.syncLocalCatalog(models, aliases, { scopedRoutePrefixes });
}

export function maskLocalKey(): void {
    window.modelcatConnections?.maskLocalKey?.();
}

export function currentRange(): string {
    return $<HTMLInputElement>('input[name="traffic-range"]:checked')?.value || '1h';
}

export function shouldPollTraffic(): boolean {
    return (
        Boolean(workspaceState.token) &&
        workspaceState.currentPage === 'overview' &&
        !document.hidden &&
        !workspaceState.workspaceHidden
    );
}

export function stopTrafficPoll(): void {
    if (workspaceState.trafficPollTimer) {
        clearTimeout(workspaceState.trafficPollTimer);
        workspaceState.trafficPollTimer = 0;
    }
}

export function nextTrafficPollDelay(): number {
    if (workspaceState.workspaceBlurred) return 12000;
    const activeRequests = workspaceState.activeRequests;
    return (activeRequests ?? 0) > 0 ? 2000 : 5000;
}

export function scheduleTrafficPoll(delayMs?: number): void {
    stopTrafficPoll();
    if (!shouldPollTraffic()) return;
    const delay = typeof delayMs === 'number' ? delayMs : nextTrafficPollDelay();
    workspaceState.trafficPollTimer = window.setTimeout(() => {
        workspaceState.trafficPollTimer = 0;
        void refreshTraffic();
    }, delay);
}

export async function refreshTraffic(): Promise<void> {
    if (
        !workspaceState.token ||
        workspaceState.currentPage !== 'overview' ||
        document.hidden ||
        workspaceState.workspaceHidden
    ) {
        stopTrafficPoll();
        return;
    }
    const range = currentRange();
    const tokens = $<HTMLInputElement>('input[name="usage-view"]:checked')?.value === 'tokens';
    const path = (tokens ? '/api/token-usage/' : '/api/traffic/') + range;
    if (workspaceState.statsOwner !== workspaceState.token) {
        workspaceState.statsCache.clear();
        workspaceState.statsKey = null;
        workspaceState.statsOwner = workspaceState.token;
    }
    if (workspaceState.statsKey !== path) {
        workspaceState.statsPending?.abort();
        workspaceState.statsPending = null;
        workspaceState.statsKey = path;
        window.modelcatVisuals?.gatewayTraffic(
            workspaceState.statsCache.get(path),
            range,
            '正在读取统计…',
            tokens
        );
    }
    if (workspaceState.statsPending) return;
    const controller = new AbortController();
    workspaceState.statsPending = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    try {
        const data = await api<TrafficData>(path, undefined, controller.signal);
        if (workspaceState.statsPending !== controller) return;
        if (!tokens) {
            const previousLimit = workspaceState.statsCache.get(path)?.axisLimit || 0;
            const peak = data.samples.reduce((max, point) => Math.max(max, point.rx, point.tx), 0);
            data.axisLimit = previousLimit;
            if (peak > previousLimit || !previousLimit) {
                const target = Math.max(20, peak);
                const unit = 10 ** Math.floor(Math.log10(target));
                data.axisLimit = [1, 2, 5, 10]
                    .map(step => step * unit)
                    .find(limit => limit >= target);
            }
        }
        workspaceState.statsCache.set(path, data);
        window.modelcatVisuals?.gatewayTraffic(data, range, '', tokens);
    } catch {
        if (workspaceState.statsPending === controller) {
            window.modelcatVisuals?.gatewayTraffic(
                workspaceState.statsCache.get(path),
                range,
                '统计暂不可用',
                tokens
            );
            const emptyEl = $<HTMLElement>('.traffic-empty');
            if (workspaceState.statsCache.has(path) && emptyEl) {
                emptyEl.textContent = '刷新失败，显示上次数据';
            }
        }
    } finally {
        clearTimeout(timeout);
        if (workspaceState.statsPending === controller) workspaceState.statsPending = null;
        scheduleTrafficPoll();
    }
}

export function shouldPollActivity(): boolean {
    return (
        !document.hidden &&
        !workspaceState.workspaceHidden &&
        Boolean(workspaceState.nodeSnapshot) &&
        (workspaceState.currentPage === 'overview' ||
            workspaceState.currentPage === 'models' ||
            workspaceState.currentPage === 'local' ||
            workspaceState.currentPage === 'requests')
    );
}

export function stopActivityPoll(): void {
    if (workspaceState.activityPollTimer) {
        clearTimeout(workspaceState.activityPollTimer);
        workspaceState.activityPollTimer = 0;
    }
}

export function nextActivityPollDelay(): number {
    if (workspaceState.workspaceBlurred) return 10000;
    const conn = workspaceState.nodeSnapshot?.runtime?.connection;
    const busy =
        (workspaceState.activeRequests ?? 0) > 0 ||
        conn === 'connecting' ||
        conn === 'reconnecting';
    return busy ? 750 : 4000;
}

export function scheduleActivityPoll(delayMs?: number): void {
    stopActivityPoll();
    if (!shouldPollActivity()) return;
    const delay = typeof delayMs === 'number' ? delayMs : nextActivityPollDelay();
    workspaceState.activityPollTimer = window.setTimeout(() => {
        workspaceState.activityPollTimer = 0;
        void refreshActivity();
    }, delay);
}

export async function refreshActivity(): Promise<void> {
    const overviewEl = $<HTMLElement>('.overview');
    const workspaceHidden = workspaceState.workspaceHidden;
    const visible =
        !document.hidden &&
        !workspaceHidden &&
        (Boolean(overviewEl && !overviewEl.hidden) ||
            workspaceState.currentPage === 'models' ||
            workspaceState.currentPage === 'local' ||
            workspaceState.currentPage === 'requests');
    if (!visible || !workspaceState.nodeSnapshot || workspaceState.activityPending) {
        if (!visible) stopActivityPoll();
        return;
    }
    workspaceState.activityPending = true;
    try {
        const snapshot = workspaceState.nodeSnapshot;
        const { active, requests, recent, gateway } = await api<ActivityResponse>(
            '/api/activity',
            undefined,
            AbortSignal.timeout(2200)
        );
        if (snapshot !== workspaceState.nodeSnapshot) return;
        const rt = snapshot.runtime;
        const timed =
            gateway &&
            typeof gateway.connection === 'string' &&
            ['connecting', 'reconnecting'].includes(gateway.connection);
        const gatewayChanged =
            gateway &&
            (rt.connection !== gateway.connection ||
                rt.last_error !== gateway.last_error ||
                (timed &&
                    (rt.now !== gateway.now ||
                        rt.retry_at !== gateway.retry_at ||
                        rt.connecting_since !== gateway.connecting_since)));
        if (gateway) Object.assign(rt, gateway);
        window.modelcatConnections?.activity(requests || [], recent || []);
        const subscriber = (requests || []).some(request => Boolean(request.gateway));
        const recentCount = countRecentRequests(recent, gateway?.now);
        if (
            workspaceState.nodeSnapshot &&
            (gatewayChanged ||
                active !== workspaceState.activeRequests ||
                recentCount !== workspaceState.recentRequestCount ||
                subscriber !== workspaceState.subscriberActive)
        ) {
            workspaceState.subscriberActive = subscriber;
            workspaceState.activeRequests = active;
            workspaceState.recentRequestCount = recentCount;
            renderWorkspaceRuntime();
        }
    } catch {
        workspaceState.activeRequests = null;
        workspaceState.subscriberActive = false;
        if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
    } finally {
        workspaceState.activityPending = false;
        scheduleActivityPoll();
    }
}

export async function refresh(): Promise<void> {
    const seq = ++refreshSeq;
    refreshController?.abort();
    const controller = new AbortController();
    refreshController = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
        timedOut = true;
        controller.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    }, 8000);
    let s: WorkspaceNodeSnapshot;
    try {
        s = await api<WorkspaceNodeSnapshot>('/api/status', undefined, controller.signal);
    } catch (error) {
        clearTimeout(timeout);
        if (refreshController === controller) refreshController = null;
        if (seq !== refreshSeq || (controller.signal.aborted && !timedOut)) return;
        workspaceState.nodeSnapshot = null;
        workspaceState.activeRequests = null;
        workspaceState.recentRequestCount = 0;
        workspaceState.subscriberActive = false;
        finishStandaloneDocking(true);
        const unlockEl = $<HTMLElement>('#unlock');
        if (!workspaceState.config && unlockEl) unlockEl.hidden = false;
        if (workspaceState.config) renderWorkspaceRuntime();
        reportWorkspaceReady();
        throw error;
    }
    clearTimeout(timeout);
    if (refreshController === controller) refreshController = null;
    if (seq !== refreshSeq || controller.signal.aborted) return;
    workspaceState.config = s.config;
    workspaceState.nodeSnapshot = s;
    if (workspaceState.activeRequests == null) {
        workspaceState.recentRequestCount = countRecentRequests(s.records, s.runtime?.now);
    }
    const unlockEl = $<HTMLElement>('#unlock');
    if (unlockEl) unlockEl.hidden = true;
    $('#app')?.classList.remove('hidden');
    renderWorkspaceRuntime();
    reportWorkspaceReady(true);
    finishStandaloneDocking();

    const chartsVisible =
        workspaceState.currentPage === 'overview' ||
        (workspaceState.currentPage === 'requests' && workspaceState.requestsView === 'usage');
    if (chartsVisible) {
        window.modelcatVisuals?.renderCharts(s);
    }
    syncWarmupPlacement(s);
    if (workspaceState.currentPage === 'models') {
        renderWarmupCard(s);
    }
    if (!workspaceState.activityPollTimer && !workspaceState.activityPending && shouldPollActivity()) {
        if (workspaceState.activeRequests === null) void refreshActivity();
        else scheduleActivityPoll();
    }
    if (!workspaceState.trafficPollTimer && !workspaceState.statsPending && shouldPollTraffic()) {
        scheduleTrafficPoll();
    }

    if (!embedded) {
        if (workspaceState.configEditBase === null && !workspaceState.configEditSaving) {
            const configJson = $<HTMLTextAreaElement>('#config-json');
            if (configJson) configJson.value = JSON.stringify(workspaceState.config, null, 2);
        }
        if (!workspaceState.settingsDirty && !workspaceState.settingsSaving) {
            const proxy = workspaceState.config.upstream_proxy || 'auto';
            const manual = !['auto', 'off'].includes(proxy);
            const choice = manual ? 'manual' : proxy;
            const radio = document.querySelector<HTMLInputElement>(
                '#proxy-choice input[value="' + choice + '"]'
            );
            if (radio) radio.checked = true;
            const proxyInput = $<HTMLInputElement>('#proxy');
            if (proxyInput) proxyInput.value = manual ? proxy : '';
            const concInput = $<HTMLInputElement>('#concurrency');
            if (concInput && workspaceState.config.concurrency != null) {
                concInput.value = String(workspaceState.config.concurrency);
            }
            const modeRadio = document.querySelector<HTMLInputElement>(
                'input[name="proxy-mode"][value="' + (workspaceState.config.proxy_mode || 'rules') + '"]'
            );
            if (modeRadio) modeRadio.checked = true;
            const directCheckbox = $<HTMLInputElement>('#claude-api-direct');
            if (directCheckbox) {
                directCheckbox.checked = Boolean(workspaceState.config.claude_api_direct);
            }
        }
        renderProxyMode();
    }

    window.modelcatNonChatFilters = s.non_chat_filters ?? null;
    window.modelcatConnections?.sync(s.connections || [], s.records || [], {
        oauthMarketAllowed: false,
        remoteAccessActive: Boolean(s.binding) && !Boolean(s.config?.private_bridge_paused),
        nonChatFilters: s.non_chat_filters ?? null,
    });
    if (!embedded) {
        renderCatLocalBridgeState({
            bound: Boolean(s.binding),
            bound_node_id: s.binding?.node_id || null,
            bound_gateway_url: s.binding?.gateway_url || null,
            private_bridge_paused: Boolean(s.config?.private_bridge_paused),
            private_bridge_enabled_count: Number(s.private_bridge_enabled_count || 0),
        });
        syncCatAccountControlsDisabled();
    }
    renderLocalModels(
        s.local_models || [],
        s.local_aliases || {},
        s.scoped_route_prefixes !== false
    );
    window.modelcatLauncher?.sync(s);
    if (
        !embedded &&
        workspaceState.token &&
        workspaceState.catEgressPrewarmToken !== workspaceState.token &&
        !workspaceState.catRelayLoading &&
        !workspaceState.catRelaySettingsBusy &&
        !workspaceState.catEgressPrewarmInFlight
    ) {
        void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
    }
    if (workspaceState.currentPage === 'overview') void refreshOverviewCatStatus(false);
}

export function isCatAutoRefreshTabActive(): boolean {
    return (
        Boolean(workspaceState.token) &&
        !workspaceState.workspaceHidden &&
        document.visibilityState === 'visible' &&
        (workspaceState.currentPage === 'models' || workspaceState.currentPage === 'local')
    );
}

export function triggerCatAutoRefreshIfActive(): void {
    if (!isCatAutoRefreshTabActive()) return;
    void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
}

export function syncWorkspaceHiddenState(triggerRefreshOnShow = false): void {
    const wasEffectiveHidden =
        document.documentElement.dataset.windowHidden === 'true' || workspaceState.workspaceHidden;
    const wasBlurred = workspaceState.workspaceBlurred;
    workspaceState.workspaceHidden =
        workspaceState.workspaceRouteHidden || workspaceState.hostWindowHidden;
    const effectiveHidden = document.hidden || workspaceState.workspaceHidden;
    workspaceState.workspaceBlurred = !effectiveHidden && workspaceState.hostWindowBlurred;
    document.documentElement.dataset.windowHidden = effectiveHidden ? 'true' : 'false';
    document.documentElement.dataset.windowBlurred = workspaceState.workspaceBlurred
        ? 'true'
        : 'false';
    document.querySelectorAll('.topology').forEach(el => {
        if (effectiveHidden || el.closest('[hidden]')) {
            el.setAttribute('data-visible', 'false');
        }
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
    window.dispatchEvent(new Event('modelcat-visibility'));
    if (effectiveHidden) {
        stopActivityPoll();
        stopTrafficPoll();
        stopCatEgressPoll();
        clearCatEgressProxyWarmupTimer();
    } else {
        const resumed = wasEffectiveHidden && triggerRefreshOnShow;
        const refocused = !wasEffectiveHidden && wasBlurred && !workspaceState.workspaceBlurred;
        if (resumed) {
            if (workspaceState.token && workspaceState.config) void refresh().catch(() => {});
            if (workspaceState.currentPage === 'overview') void refreshTraffic();
            if (
                workspaceState.currentPage === 'overview' ||
                workspaceState.currentPage === 'models' ||
                workspaceState.currentPage === 'local' ||
                workspaceState.currentPage === 'requests'
            ) {
                void refreshActivity();
            }
            triggerCatAutoRefreshIfActive();
        } else if (refocused) {
            scheduleActivityPoll();
            scheduleTrafficPoll();
        } else {
            scheduleActivityPoll();
            scheduleTrafficPoll();
        }
        syncCatEgressPoll();
        if (resumed && shouldPollCatEgress()) void pollCatEgressProfileOnce();
    }
}

export function initPollingListeners(): void {
    window.addEventListener('online', updateInternetStatus);
    window.addEventListener('offline', updateInternetStatus);
    updateInternetStatus();

    const usageTabs = $<HTMLElement>('.usage-tabs');
    const trafficRanges = $<HTMLElement>('.traffic-ranges');
    if (usageTabs) usageTabs.onchange = () => { void refreshTraffic(); };
    if (trafficRanges) trafficRanges.onchange = () => { void refreshTraffic(); };

    window.setInterval(() => {
        const workspaceHidden = workspaceState.workspaceHidden;
        const token = workspaceState.token;
        const config = workspaceState.config;
        if (!document.hidden && !workspaceHidden && token && config) {
            refresh().catch(() => {});
        }
    }, 15000);

    window.addEventListener('focus', () => {
        if (!embedded) {
            workspaceState.hostWindowBlurred = false;
            syncWorkspaceHiddenState(false);
        }
        triggerCatAutoRefreshIfActive();
    });
    window.addEventListener('blur', () => {
        if (!embedded) {
            workspaceState.hostWindowBlurred = true;
            syncWorkspaceHiddenState(false);
        }
    });
    document.addEventListener('visibilitychange', () => {
        syncWorkspaceHiddenState(document.visibilityState === 'visible');
    });
    window.setInterval(triggerCatAutoRefreshIfActive, 60_000);
}
