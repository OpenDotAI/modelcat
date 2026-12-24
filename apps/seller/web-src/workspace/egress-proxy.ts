import { api } from './api';
import { $, getErrorMessage } from './dom';
import { renderCatEgressProfile } from './egress';
import { formatCatEgressRegionLabel, sanitizeCatRegionText } from './egress-format';
import { embedded, isRemoteTarget, workspaceState } from './state';
import type { CatRelayRegionsResponse, StandaloneEgressProxyStatus } from './types';

export function setStandaloneProxyCopyButtonAvailable(
    copyBtn: HTMLButtonElement | null,
    available: boolean
): void {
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

export function clearCatEgressProxyWarmupTimer(): void {
    clearTimeout(workspaceState.catEgressProxyWarmupTimer);
    workspaceState.catEgressProxyWarmupTimer = 0;
}

export function resolveCatActiveStandardRegionLabel(): string {
    const res = workspaceState.catEgressRegionsState;
    if (!res?.ok || !res.enabled || !Array.isArray(res.regions) || res.regions.length === 0) {
        return '';
    }
    const defId = String(res.default_region || '').trim();
    const chosen = (defId && res.regions.find(r => r && r.id === defId)) || res.regions[0];
    if (!chosen) return '';
    return (
        formatCatEgressRegionLabel(chosen.id) ||
        sanitizeCatRegionText(String(chosen.label || chosen.id || '')).toUpperCase()
    );
}

export function renderCatRelayRegionsPills(res: CatRelayRegionsResponse | null): void {
    workspaceState.catEgressRegionsState = res || null;
    const row = $<HTMLElement>('#cat-egress-regions-row');
    const pills = $<HTMLElement>('#cat-relay-regions-pills');
    if (!pills) return;
    pills.replaceChildren();

    const syncStandardTitle = () => {
        if (
            workspaceState.catEgressProfile?.mode === 'wss_relay' ||
            workspaceState.catEgressProfile?.mode === 'standard' ||
            workspaceState.catEgressProfile?.mode === 'anytls' ||
            workspaceState.catEgressProfile?.mode === 'suspended' ||
            workspaceState.catEgressProfile?.mode === 'offline'
        ) {
            renderCatEgressProfile(workspaceState.catEgressProfile);
        }
    };

    if (!res || (!res.ok && !res.configured)) {
        if (row) row.hidden = true;
        syncStandardTitle();
        return;
    }
    if (!res.ok) {
        if (row) row.hidden = false;
        const span = Object.assign(document.createElement('span'), {
            className: 'cat-region-empty is-error',
            textContent: '节点列表暂不可用',
        });
        pills.append(span);
        syncStandardTitle();
        return;
    }
    const regions = Array.isArray(res.regions) ? res.regions : [];
    if (!res.enabled || regions.length === 0) {
        if (row) row.hidden = false;
        const span = Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '暂无在线节点',
        });
        pills.append(span);
        syncStandardTitle();
        return;
    }
    if (row) row.hidden = false;
    for (const region of regions) {
        const isDefault = Boolean(res.default_region && region.id === res.default_region);
        const pill = document.createElement('span');
        pill.className = 'cat-region-pill' + (isDefault ? ' is-default' : '');
        const rawLabel =
            formatCatEgressRegionLabel(region.id) || sanitizeCatRegionText(String(region.label || region.id || ''));
        pill.textContent = rawLabel.replace(
            /\(([a-z]{2,4})\)/g,
            (_, code: string) => '(' + code.toUpperCase() + ')'
        );
        pills.append(pill);
    }
    syncStandardTitle();
}

export async function probeCatRelaySettingsRegions(
    explicitGateway = '',
    {
        preservePillsWhileLoading = false,
        preserveOnError = false,
    }: { preservePillsWhileLoading?: boolean; preserveOnError?: boolean } = {}
): Promise<CatRelayRegionsResponse | null> {
    if (!workspaceState.token) return null;
    const loadSeq = workspaceState.catRelayLoadSeq;
    const probeSeq = ++workspaceState.catEgressRegionsSeq;
    const reqToken = workspaceState.token;
    const isCurrent = () =>
        loadSeq === workspaceState.catRelayLoadSeq &&
        probeSeq === workspaceState.catEgressRegionsSeq &&
        workspaceState.token === reqToken;
    const probeBtn = $<HTMLButtonElement>('#cat-relay-probe-regions');
    const row = $<HTMLElement>('#cat-egress-regions-row');
    const pills = $<HTMLElement>('#cat-relay-regions-pills');
    const hasRenderedPills = Boolean(pills?.querySelector('.cat-region-pill'));
    if (probeBtn) {
        probeBtn.disabled = true;
        probeBtn.classList.add('is-spinning');
    }
    if (pills && !preservePillsWhileLoading && !hasRenderedPills) {
        if (row) row.hidden = false;
        pills.replaceChildren(
            Object.assign(document.createElement('span'), {
                className: 'cat-region-empty',
                textContent: '正在检测在线区域…',
            })
        );
    } else if (pills && row && !hasRenderedPills && pills.children.length === 0) {
        row.hidden = false;
        pills.replaceChildren(
            Object.assign(document.createElement('span'), {
                className: 'cat-region-empty',
                textContent: '—',
            })
        );
    }
    try {
        const gw = explicitGateway.trim();
        const query = gw ? '?gateway_url=' + encodeURIComponent(gw) : '';
        const res = await api<CatRelayRegionsResponse>('/api/cat-relay/regions' + query);
        if (!isCurrent()) return null;
        if (preserveOnError && !res?.ok && workspaceState.catEgressRegionsState?.ok) {
            return workspaceState.catEgressRegionsState;
        }
        if (res && (res.ok || !res.configured)) {
            workspaceState.catEgressRegionsAt = Date.now();
        }
        renderCatRelayRegionsPills(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && workspaceState.catEgressRegionsState?.ok) {
            return workspaceState.catEgressRegionsState;
        }
        renderCatRelayRegionsPills({ ok: false, configured: true, error: getErrorMessage(error) });
        return null;
    } finally {
        if (probeSeq === workspaceState.catEgressRegionsSeq && probeBtn) {
            probeBtn.disabled = false;
            probeBtn.classList.remove('is-spinning');
        }
    }
}

export function setStandaloneProxyStateBadge(tone: string, text: string): void {
    const badge = $<HTMLElement>('#cat-egress-proxy-badge');
    if (!badge) return;
    badge.dataset.tone = tone;
    const textEl = badge.querySelector<HTMLElement>('.egress-proxy-state-text');
    if (textEl) textEl.textContent = text;
    else badge.textContent = text;
}

export function renderStandaloneEgressProxyStatus(
    status: StandaloneEgressProxyStatus | null
): void {
    workspaceState.catEgressProxyStatus = status || null;
    const urlEl = $<HTMLElement>('#cat-egress-proxy-url');
    const copyBtn = $<HTMLButtonElement>('#cat-egress-proxy-copy');
    if (!$('#cat-egress-proxy-badge')) return;
    if (isRemoteTarget()) {
        clearCatEgressProxyWarmupTimer();
        setStandaloneProxyStateBadge('muted', '远程节点');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setStandaloneProxyCopyButtonAvailable(copyBtn, false);
        return;
    }
    if (status?._error) {
        clearCatEgressProxyWarmupTimer();
        setStandaloneProxyStateBadge('warn', '暂不可用');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setStandaloneProxyCopyButtonAvailable(copyBtn, false);
        return;
    }
    const proxyUrl = typeof status?.proxy_url === 'string' ? status.proxy_url.trim() : '';
    const starting = Boolean(status?.starting);
    if (proxyUrl) {
        clearCatEgressProxyWarmupTimer();
        workspaceState.catEgressProxyWarmupAttempts = 0;
        setStandaloneProxyStateBadge('ok', '运行中');
        if (urlEl) {
            urlEl.textContent = proxyUrl;
            urlEl.hidden = false;
        }
        setStandaloneProxyCopyButtonAvailable(copyBtn, true);
    } else if (starting) {
        setStandaloneProxyStateBadge('info', '启动中');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setStandaloneProxyCopyButtonAvailable(copyBtn, false);
        const maxAttempts = workspaceState.currentPage === 'egress' ? 10 : 6;
        if (
            !embedded &&
            workspaceState.token &&
            !document.hidden &&
            !workspaceState.workspaceHidden &&
            workspaceState.catEgressProxyWarmupAttempts < maxAttempts &&
            !workspaceState.catEgressProxyWarmupTimer
        ) {
            const delayMs = Math.min(2500, 1200 + workspaceState.catEgressProxyWarmupAttempts * 300);
            workspaceState.catEgressProxyWarmupAttempts += 1;
            workspaceState.catEgressProxyWarmupTimer = window.setTimeout(() => {
                workspaceState.catEgressProxyWarmupTimer = 0;
                if (
                    !embedded &&
                    workspaceState.token &&
                    !document.hidden &&
                    !workspaceState.workspaceHidden &&
                    !isRemoteTarget()
                ) {
                    void loadStandaloneEgressProxyStatus();
                }
            }, delayMs);
        }
    } else {
        clearCatEgressProxyWarmupTimer();
        setStandaloneProxyStateBadge('idle', '未启动');
        if (urlEl) {
            urlEl.textContent = '';
            urlEl.hidden = true;
        }
        setStandaloneProxyCopyButtonAvailable(copyBtn, false);
    }
}

export async function loadStandaloneEgressProxyStatus(): Promise<StandaloneEgressProxyStatus | null> {
    if (!workspaceState.token || isRemoteTarget()) {
        workspaceState.catEgressProxyAt = workspaceState.token ? Date.now() : 0;
        renderStandaloneEgressProxyStatus(null);
        return null;
    }
    const loadSeq = workspaceState.catRelayLoadSeq;
    const proxySeq = ++workspaceState.catEgressProxySeq;
    const reqToken = workspaceState.token;
    workspaceState.catEgressProxyInFlight = true;
    try {
        const res = await api<StandaloneEgressProxyStatus>('/api/terminal/proxy-status');
        if (
            loadSeq !== workspaceState.catRelayLoadSeq ||
            proxySeq !== workspaceState.catEgressProxySeq ||
            workspaceState.token !== reqToken
        ) {
            return null;
        }
        const proxyUrl = typeof res?.proxy_url === 'string' ? res.proxy_url.trim() : '';
        workspaceState.catEgressProxyAt = !res?.starting || Boolean(proxyUrl) ? Date.now() : 0;
        renderStandaloneEgressProxyStatus(res);
        return res;
    } catch {
        if (
            loadSeq !== workspaceState.catRelayLoadSeq ||
            proxySeq !== workspaceState.catEgressProxySeq
        ) {
            return null;
        }
        workspaceState.catEgressProxyAt = 0;
        renderStandaloneEgressProxyStatus({ _error: true });
        return null;
    } finally {
        if (proxySeq === workspaceState.catEgressProxySeq) {
            workspaceState.catEgressProxyInFlight = false;
        }
    }
}

export function readStandaloneTerminalDefaultProxy(): boolean {
    try {
        const raw = localStorage.getItem('modelcat.terminal.defaultProxy');
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        const legacyUse = localStorage.getItem('modelcat.launcher.useFixedEgress');
        if (legacyUse === '1' || legacyUse === 'true') return true;
        if (legacyUse === '0' || legacyUse === 'false') return false;
        const legacyEmbedded = localStorage.getItem('modelcat.launcher.embeddedProxy');
        if (legacyEmbedded === '1' || legacyEmbedded === 'true') return true;
    } catch {}
    return false;
}
