import { api } from './api';
import { loadCatAccountSummary, setCatAccountStatus } from './cat-account';
import { renderCatRelayConfigCard, setCatRelaySaveStatus } from './cat-relay-config';
import { $, copyButtonText, getErrorMessage } from './dom';
import {
    classifyCatSuspendedEgress,
    computeCatEgressExpiryState,
    formatCatEgressRegionLabel,
    formatCatEgressTelemetrySummary,
    renderCatEgressMetaItems,
    renderCatEgressTraffic,
    resolveCatEgressGatewayBase,
    resolveCatEgressTierBadgeBase,
} from './egress-format';
import {
    clearCatEgressProxyWarmupTimer,
    loadStandaloneEgressProxyStatus,
    probeCatRelaySettingsRegions,
    readStandaloneTerminalDefaultProxy,
    renderCatRelayRegionsPills,
    resolveCatActiveStandardRegionLabel,
} from './egress-proxy';
import { showPage } from './navigation';
import { renderWorkspaceRuntime } from './overview';
import { embedded, isRemoteTarget, workspaceState } from './state';
import type { CatEgressCheckResponse, CatEgressProfile, CatRelayConfig } from './types';

export {
    clearCatEgressProxyWarmupTimer,
    loadStandaloneEgressProxyStatus,
    probeCatRelaySettingsRegions,
    renderCatRelayRegionsPills,
};

export const CAT_EGRESS_AUTO_CHECK_TTL_MS = 60_000;
export const CAT_EGRESS_PREWARM_TTL_MS = 60_000;
export const CAT_EGRESS_POLL_INTERVAL_MS = 30_000;

export function resetCatEgressPrewarmCache(): void {
    workspaceState.catEgressPrewarmToken = '';
    workspaceState.catEgressPrewarmSeq++;
    workspaceState.catEgressPrewarmInFlight = false;
    workspaceState.catEgressProfileAt = 0;
    workspaceState.catEgressRegionsAt = 0;
    workspaceState.catEgressProxyAt = 0;
}

export function isCatEgressProfileFresh(): boolean {
    return (
        workspaceState.catEgressProfile !== null &&
        workspaceState.catEgressProfileAt > 0 &&
        Date.now() - workspaceState.catEgressProfileAt < CAT_EGRESS_PREWARM_TTL_MS
    );
}

export function isCatEgressRegionsFresh(): boolean {
    return (
        workspaceState.catEgressRegionsState !== null &&
        workspaceState.catEgressRegionsAt > 0 &&
        Date.now() - workspaceState.catEgressRegionsAt < CAT_EGRESS_PREWARM_TTL_MS
    );
}

export function isCatEgressProxyFresh(): boolean {
    if (workspaceState.catEgressProxyAt <= 0) return false;
    if (isRemoteTarget()) return true;
    return (
        !workspaceState.catEgressProxyStatus?.starting &&
        Date.now() - workspaceState.catEgressProxyAt < CAT_EGRESS_PREWARM_TTL_MS
    );
}

export function isCatEgressPrewarmFresh(): boolean {
    if (!workspaceState.token || !workspaceState.catRelayLoaded || !workspaceState.catRelaySettingsState) {
        return false;
    }
    if (workspaceState.catEgressPrewarmToken !== workspaceState.token) return false;
    if (!isCatEgressProfileFresh() || !isCatEgressProxyFresh()) return false;
    if (workspaceState.catRelaySettingsState.ready && !isCatEgressRegionsFresh()) return false;
    return true;
}

export function resolveCatEgressRegionKey(): string {
    return String(
        workspaceState.catEgressProfile?.region ||
            workspaceState.catEgressRegionsState?.default_region ||
            ''
    )
        .trim()
        .toLowerCase();
}

export function catEgressCheckFingerprint(
    cfg: CatRelayConfig | null = workspaceState.catRelaySettingsState
): string {
    return [
        location.origin + (window.MODELCAT_BASE_PATH || ''),
        String(cfg?.effective_gateway_url || cfg?.gateway_url || '').trim(),
        String(cfg?.token_source || '').trim(),
        String(cfg?.api_key_masked || '').trim(),
        String(cfg?.bound_node_id || '').trim(),
        cfg?.ready ? '1' : '0',
    ].join('|');
}

export function isCatEgressCheckFresh(): boolean {
    return (
        Boolean(workspaceState.catEgressLastCheckText) &&
        workspaceState.catEgressLastCheckTone === 'ok' &&
        workspaceState.catEgressLastCheckAt > 0 &&
        Date.now() - workspaceState.catEgressLastCheckAt < CAT_EGRESS_AUTO_CHECK_TTL_MS &&
        resolveCatEgressRegionKey() === workspaceState.catEgressLastCheckRegion &&
        catEgressCheckFingerprint() === workspaceState.catEgressLastCheckFingerprint
    );
}

export function clearCatEgressCheckState(): void {
    workspaceState.catEgressCheckSeq++;
    workspaceState.catEgressChecking = false;
    workspaceState.catEgressLastCheckAt = 0;
    workspaceState.catEgressLastCheckRegion = '';
    workspaceState.catEgressLastCheckFingerprint = '';
    setCatEgressCheckLine('');
    updateCatEgressCheckButton();
}

export function stopCatEgressPoll(): void {
    if (workspaceState.catEgressPollTimer) {
        clearInterval(workspaceState.catEgressPollTimer);
        workspaceState.catEgressPollTimer = 0;
    }
}

export function shouldPollCatEgress(): boolean {
    return (
        workspaceState.currentPage === 'egress' &&
        !document.hidden &&
        !workspaceState.workspaceHidden &&
        Boolean(workspaceState.token) &&
        Boolean(workspaceState.catRelaySettingsState?.ready) &&
        !workspaceState.catRelaySettingsBusy
    );
}

export async function pollCatEgressProfileOnce(): Promise<void> {
    if (workspaceState.catEgressPollInFlight || !shouldPollCatEgress()) return;
    const gw = (workspaceState.catRelaySettingsState?.gateway_url || '').trim();
    workspaceState.catEgressPollInFlight = true;
    try {
        await probeCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: true });
    } finally {
        workspaceState.catEgressPollInFlight = false;
    }
}

export function syncCatEgressPoll(): void {
    if (!shouldPollCatEgress()) {
        stopCatEgressPoll();
        return;
    }
    if (!workspaceState.catEgressPollTimer) {
        workspaceState.catEgressPollTimer = window.setInterval(() => {
            if (!shouldPollCatEgress()) {
                stopCatEgressPoll();
                return;
            }
            void pollCatEgressProfileOnce();
        }, CAT_EGRESS_POLL_INTERVAL_MS);
    }
}

export function setCatEgressCheckLine(textOrParts: string | string[], tone = ''): void {
    const parts = Array.isArray(textOrParts)
        ? textOrParts.map(item => String(item || '').trim()).filter(Boolean)
        : [];
    workspaceState.catEgressLastCheckParts = parts;
    workspaceState.catEgressLastCheckText = Array.isArray(textOrParts)
        ? parts.join(' ')
        : String(textOrParts || '').trim();
    workspaceState.catEgressLastCheckTone = tone || '';
    const el = $<HTMLElement>('#cat-egress-seat-check');
    if (!el) return;
    if (!workspaceState.catEgressLastCheckText) {
        const mode = workspaceState.catEgressProfile?.mode || 'idle';
        const canCheck = mode === 'anytls' || mode === 'wss_relay' || mode === 'standard';
        el.textContent = canCheck ? (workspaceState.catEgressChecking ? '正在检测出口…' : '待检测') : '—';
        el.dataset.tone = 'muted';
        return;
    }
    if (workspaceState.catEgressLastCheckParts.length > 0) {
        renderCatEgressMetaItems(el, workspaceState.catEgressLastCheckParts);
    } else {
        el.textContent = workspaceState.catEgressLastCheckText;
    }
    if (workspaceState.catEgressLastCheckTone) {
        el.dataset.tone = workspaceState.catEgressLastCheckTone;
    } else {
        el.removeAttribute('data-tone');
    }
}

export function setCatEgressConflictNote(text: string): void {
    const el = $<HTMLElement>('#cat-egress-seat-conflict');
    if (!el) return;
    const clean = String(text || '').trim();
    el.textContent = clean;
    el.hidden = !clean;
}

export function setCatEgressAlert(
    text = '',
    showGotoNet = false,
    tone = 'muted',
    { actionLabel = '', actionHref = '' }: { actionLabel?: string; actionHref?: string } = {}
): void {
    const bar = $<HTMLElement>('#cat-egress-alert-bar');
    const summary = $<HTMLElement>('#cat-egress-seat-summary');
    const gotoNet = $<HTMLElement>('#cat-egress-goto-network');
    const actionLink = $<HTMLAnchorElement>('#cat-egress-action-link');
    const clean = String(text || '').trim();
    const cleanAction = String(actionLabel || '').trim();
    if (summary) summary.textContent = clean;
    if (gotoNet) gotoNet.hidden = !showGotoNet;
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
        bar.hidden = !clean && !showGotoNet && !(cleanAction && actionHref);
    }
}

export function updateCatEgressCheckButton(): void {
    const btn = $<HTMLButtonElement>('#cat-egress-seat-check-btn');
    if (!btn) return;
    const ready = Boolean(workspaceState.token && workspaceState.catRelaySettingsState?.ready);
    btn.disabled = !ready || workspaceState.catRelaySettingsBusy || workspaceState.catEgressChecking;
    btn.classList.toggle('is-spinning', Boolean(workspaceState.catEgressChecking));
    const label = workspaceState.catEgressChecking ? '正在检测出口…' : '重新检测出口';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    window.modelcatVisuals?.setIcon?.(btn, 'refresh');
}

export function renderCatEgressProfile(profile: CatEgressProfile | null): void {
    const panel = $<HTMLElement>('#cat-egress-panel');
    const row = $<HTMLElement>('#cat-egress-seat-row');
    const titleEl = $<HTMLElement>('#cat-egress-title');
    const dotEl = $<HTMLElement>('#cat-egress-status-dot');
    const badge = $<HTMLElement>('#cat-egress-seat-badge');
    const manageLink = $<HTMLAnchorElement>('#cat-egress-manage-link');
    const telemetryWrap = $<HTMLElement>('#cat-egress-telemetry-wrap');
    const telemetryEl = $<HTMLElement>('#cat-egress-telemetry');
    const telemetryAction = $<HTMLAnchorElement>('#cat-egress-telemetry-action');
    workspaceState.catEgressProfile = profile || null;
    const egressUrl = resolveCatEgressGatewayBase() + '/market?view=buyer&tab=egress';
    if (!row || !badge) {
        if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
        return;
    }
    if (!profile) {
        if (panel) panel.dataset.mode = 'idle';
        row.dataset.mode = 'idle';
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
        renderCatEgressTraffic(null);
        setCatEgressAlert('配置 CAT API Key 后自动启用固定出口', true, 'muted');
        clearCatEgressCheckState();
        setCatEgressConflictNote('');
        updateCatEgressCheckButton();
        if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
        return;
    }
    const mode = String(profile.mode || (profile.ok ? 'standard' : 'error'));
    if (panel) panel.dataset.mode = mode;
    row.dataset.mode = mode;
    if (manageLink) {
        manageLink.href = egressUrl;
        manageLink.textContent =
            mode === 'wss_relay' || mode === 'standard' ? '查看出口方案 ↗' : '管理 ↗';
    }

    let telemetryParts: string[] = [];
    if (mode === 'anytls') {
        const ready = profile.singbox_ready !== false;
        const tierBase = resolveCatEgressTierBadgeBase(profile.tier);
        const regionLabel = formatCatEgressRegionLabel(profile.region) || tierBase;
        if (titleEl) titleEl.textContent = regionLabel;
        if (dotEl) dotEl.dataset.tone = ready ? 'ok' : 'warn';
        badge.dataset.tone = ready ? 'ok' : 'warn';
        badge.textContent = ready ? tierBase : tierBase + '（未就绪）';
        telemetryParts = formatCatEgressTelemetrySummary(profile);
        setCatEgressAlert(
            ready ? '' : '未检测到内置出口引擎，请更新或重新安装客户端后再试',
            false,
            'warn'
        );
    } else if (mode === 'suspended') {
        const info = classifyCatSuspendedEgress(profile.error_code);
        const regionLabel = formatCatEgressRegionLabel(profile.region) || '固定出口';
        if (titleEl) titleEl.textContent = info.kind === 'no_seat' ? '固定出口' : regionLabel;
        if (dotEl) dotEl.dataset.tone = info.dotTone;
        badge.dataset.tone = info.badgeTone;
        badge.textContent = info.badge;
        const alertMsg =
            info.kind === 'no_seat' ? info.defaultMessage : profile.error || info.defaultMessage;
        setCatEgressAlert(alertMsg, false, info.alertTone, {
            actionLabel: info.actionLabel,
            actionHref: egressUrl,
        });
    } else if (mode === 'offline') {
        const regionLabel = formatCatEgressRegionLabel(profile.region) || '固定出口';
        if (titleEl) titleEl.textContent = regionLabel;
        if (dotEl) dotEl.dataset.tone = 'error';
        badge.dataset.tone = 'error';
        badge.textContent = '节点不可用';
        setCatEgressAlert(
            profile.error || '专属出口节点当前不可达，已阻断直连以保持固定出口',
            false,
            'error'
        );
    } else if (mode === 'wss_relay' || mode === 'standard') {
        const activeRegion = resolveCatActiveStandardRegionLabel();
        if (titleEl) titleEl.textContent = activeRegion || '标准出口';
        if (dotEl) dotEl.dataset.tone = 'ok';
        badge.dataset.tone = 'info';
        badge.textContent = '标准出口';
        setCatEgressAlert('', false);
    } else if (mode === 'unconfigured') {
        if (titleEl) titleEl.textContent = '固定出口';
        if (dotEl) dotEl.dataset.tone = 'idle';
        badge.dataset.tone = 'idle';
        badge.textContent = '未连接';
        setCatEgressAlert('配置 CAT API Key 后自动启用固定出口', true, 'muted');
    } else {
        if (titleEl) titleEl.textContent = '固定出口';
        if (dotEl) dotEl.dataset.tone = 'error';
        badge.dataset.tone = 'error';
        badge.textContent = '连接异常';
        setCatEgressAlert(profile.error || '暂时无法读取固定出口状态', false, 'error');
    }
    const trafficVisible = renderCatEgressTraffic(profile);
    const expiryState = computeCatEgressExpiryState(profile.expires_at);
    const showLegacyTelemetry = !trafficVisible && telemetryParts.length > 0;
    const showLegacyRenewal = showLegacyTelemetry && mode === 'anytls' && expiryState.expiringSoon;
    if (telemetryWrap) telemetryWrap.hidden = !showLegacyTelemetry;
    if (telemetryEl) {
        if (showLegacyTelemetry) {
            renderCatEgressMetaItems(telemetryEl, telemetryParts);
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
    if (mode !== 'anytls' && mode !== 'wss_relay' && mode !== 'standard') {
        clearCatEgressCheckState();
    } else if (!workspaceState.catEgressLastCheckText) {
        setCatEgressCheckLine('');
    }
    setCatEgressConflictNote(profile.tun_conflict || '');
    updateCatEgressCheckButton();
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
}

export async function probeCatRelayProfile(
    explicitGateway = '',
    {
        silent = false,
        fresh = false,
        preserveOnError = false,
    }: { silent?: boolean; fresh?: boolean; preserveOnError?: boolean } = {}
): Promise<CatEgressProfile | null> {
    if (!workspaceState.token) return null;
    const loadSeq = workspaceState.catRelayLoadSeq;
    const seq = ++workspaceState.catEgressProfileSeq;
    const reqToken = workspaceState.token;
    const startFingerprint = catEgressCheckFingerprint();
    const isCurrent = () =>
        loadSeq === workspaceState.catRelayLoadSeq &&
        seq === workspaceState.catEgressProfileSeq &&
        workspaceState.token === reqToken &&
        catEgressCheckFingerprint() === startFingerprint;
    workspaceState.catEgressProfileInFlight = true;
    if (!silent && !workspaceState.catEgressProfile) {
        const badge = $<HTMLElement>('#cat-egress-seat-badge');
        if (badge) {
            badge.dataset.tone = 'idle';
            badge.textContent = '读取中…';
        }
        if (!workspaceState.catEgressLastCheckText) {
            setCatEgressCheckLine('');
        }
    }
    try {
        const gw = explicitGateway.trim();
        const params = new URLSearchParams();
        if (gw) params.set('gateway_url', gw);
        if (fresh) params.set('fresh', 'true');
        const qs = params.toString();
        const res = await api<CatEgressProfile>('/api/cat-relay/profile' + (qs ? '?' + qs : ''));
        if (!isCurrent()) return null;
        if (
            preserveOnError &&
            !res?.ok &&
            res?.mode === 'error' &&
            workspaceState.catEgressProfile?.ok
        ) {
            return workspaceState.catEgressProfile;
        }
        if (
            res &&
            (res.ok ||
                res.mode === 'suspended' ||
                res.mode === 'offline' ||
                res.mode === 'unconfigured')
        ) {
            workspaceState.catEgressProfileAt = Date.now();
        }
        renderCatEgressProfile(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && workspaceState.catEgressProfile?.ok) {
            return workspaceState.catEgressProfile;
        }
        const errProfile: CatEgressProfile = {
            ok: false,
            mode: 'error',
            error: getErrorMessage(error),
        };
        renderCatEgressProfile(errProfile);
        return errProfile;
    } finally {
        if (seq === workspaceState.catEgressProfileSeq) {
            workspaceState.catEgressProfileInFlight = false;
        }
    }
}

export function maybeAutoProbeCatEgress({
    force = false,
    allowBackground = false,
}: { force?: boolean; allowBackground?: boolean } = {}): void {
    if (!allowBackground && workspaceState.currentPage !== 'egress') return;
    if (
        !workspaceState.token ||
        workspaceState.catRelaySettingsBusy ||
        workspaceState.catEgressChecking
    ) {
        return;
    }
    if (!workspaceState.catRelaySettingsState?.ready) return;
    const mode = workspaceState.catEgressProfile?.mode || '';
    if (mode !== 'anytls' && mode !== 'wss_relay' && mode !== 'standard') return;
    const pendingKey = $<HTMLInputElement>('#cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) return;
    const activeRegion = resolveCatEgressRegionKey();
    const activeFingerprint = catEgressCheckFingerprint();
    const fresh = isCatEgressCheckFresh();
    if (!force && fresh) return;
    if (
        !fresh &&
        ((workspaceState.catEgressLastCheckRegion &&
            activeRegion !== workspaceState.catEgressLastCheckRegion) ||
            (workspaceState.catEgressLastCheckFingerprint &&
                activeFingerprint !== workspaceState.catEgressLastCheckFingerprint))
    ) {
        clearCatEgressCheckState();
    }
    void runCatEgressCheck({ silent: true, skipPrefetch: true });
}

export async function runCatEgressCheck({
    silent = false,
    skipPrefetch = false,
}: { silent?: boolean; skipPrefetch?: boolean } = {}): Promise<void> {
    if (
        !workspaceState.token ||
        workspaceState.catRelaySettingsBusy ||
        workspaceState.catEgressChecking
    ) {
        return;
    }
    const pendingKey = $<HTMLInputElement>('#cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) {
        if (silent) return;
        if (workspaceState.currentPage !== 'network') showPage('network', true);
        setCatRelaySaveStatus('请先点击「保存配置」保存新 CAT API Key 后再检测出口', 'warn');
        $<HTMLButtonElement>('#cat-relay-save-btn')?.focus();
        return;
    }
    const loadSeq = workspaceState.catRelayLoadSeq;
    const checkSeq = ++workspaceState.catEgressCheckSeq;
    const reqToken = workspaceState.token;
    let startFingerprint = catEgressCheckFingerprint();
    const isCurrent = () =>
        loadSeq === workspaceState.catRelayLoadSeq &&
        checkSeq === workspaceState.catEgressCheckSeq &&
        workspaceState.token === reqToken &&
        catEgressCheckFingerprint() === startFingerprint;
    workspaceState.catEgressChecking = true;
    updateCatEgressCheckButton();
    if (!workspaceState.catEgressLastCheckText) {
        setCatEgressCheckLine('正在检测出口…', 'muted');
    }
    let completedCurrent = false;
    try {
        const gw = (workspaceState.catRelaySettingsState?.gateway_url || '').trim();
        if (!skipPrefetch) {
            await Promise.all([
                probeCatRelaySettingsRegions(gw, {
                    preservePillsWhileLoading: true,
                    preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok),
                }),
                probeCatRelayProfile(gw, {
                    silent: true,
                    fresh: true,
                    preserveOnError: Boolean(workspaceState.catEgressProfile?.ok),
                }),
            ]);
            if (
                loadSeq !== workspaceState.catRelayLoadSeq ||
                checkSeq !== workspaceState.catEgressCheckSeq ||
                workspaceState.token !== reqToken
            ) {
                return;
            }
            startFingerprint = catEgressCheckFingerprint();
        }
        const payload: { region?: string; gateway_url?: string } = {};
        const region = String(workspaceState.catEgressProfile?.region || '').trim();
        if (region) payload.region = region;
        if (gw) payload.gateway_url = gw;
        const res = await api<CatEgressCheckResponse>('/api/cat-relay/check', payload);
        if (!isCurrent()) return;
        completedCurrent = true;
        if (res?.tun_conflict) setCatEgressConflictNote(res.tun_conflict);
        if (res?.ok) {
            const loc = formatCatEgressRegionLabel(res.egress_loc) || String(res.egress_loc || '');
            const latency = Number.isFinite(Number(res.latency_ms))
                ? Math.round(Number(res.latency_ms)) + ' ms'
                : '';
            const parts = [res.egress_ip || '', loc, latency].filter(Boolean);
            workspaceState.catEgressLastCheckAt = Date.now();
            workspaceState.catEgressLastCheckRegion = resolveCatEgressRegionKey();
            workspaceState.catEgressLastCheckFingerprint = startFingerprint;
            setCatEgressCheckLine(parts.length ? parts : '固定出口连通正常', 'ok');
        } else {
            if (res?.mode === 'suspended' || res?.mode === 'offline') {
                renderCatEgressProfile({ ...(workspaceState.catEgressProfile || {}), ...res });
            }
            workspaceState.catEgressLastCheckAt = 0;
            workspaceState.catEgressLastCheckFingerprint = '';
            setCatEgressCheckLine('检测未通过：' + (res?.error || '无法连通固定出口节点'), 'error');
        }
    } catch (error) {
        if (!isCurrent()) return;
        completedCurrent = true;
        workspaceState.catEgressLastCheckAt = 0;
        workspaceState.catEgressLastCheckFingerprint = '';
        setCatEgressCheckLine('检测失败：' + getErrorMessage(error), 'error');
    } finally {
        if (checkSeq === workspaceState.catEgressCheckSeq) {
            workspaceState.catEgressChecking = false;
            if (!completedCurrent && workspaceState.catEgressLastCheckText === '正在检测出口…') {
                setCatEgressCheckLine('');
            }
            updateCatEgressCheckButton();
            if (
                !completedCurrent &&
                workspaceState.token === reqToken &&
                workspaceState.catRelayLoaded &&
                !workspaceState.catRelayLoading &&
                workspaceState.currentPage === 'egress'
            ) {
                maybeAutoProbeCatEgress();
            } else if (
                completedCurrent &&
                workspaceState.token &&
                (!isCatEgressProxyFresh() || !silent) &&
                !workspaceState.catEgressProxyInFlight
            ) {
                void loadStandaloneEgressProxyStatus();
            }
        }
    }
}

export async function loadCatRelaySettings(
    probeRegions = true,
    {
        silent = false,
        backgroundPrewarm = false,
    }: { silent?: boolean; backgroundPrewarm?: boolean } = {}
): Promise<void> {
    if (!workspaceState.token) return;
    const seq = ++workspaceState.catRelayLoadSeq;
    const reqToken = workspaceState.token;
    const prewarmSeq = backgroundPrewarm ? ++workspaceState.catEgressPrewarmSeq : 0;
    workspaceState.catRelayLoading = true;
    if (backgroundPrewarm) {
        workspaceState.catEgressPrewarmToken = reqToken;
        workspaceState.catEgressPrewarmInFlight = true;
    }
    const prevConfigFingerprint = workspaceState.catRelayConfigFingerprint;
    const prevCheckFingerprint = workspaceState.catEgressLastCheckFingerprint;
    if (
        probeRegions &&
        !workspaceState.catEgressProfile &&
        (workspaceState.currentPage === 'egress' || backgroundPrewarm)
    ) {
        renderCatEgressTraffic(null, { pending: true });
        const regionsRow = $<HTMLElement>('#cat-egress-regions-row');
        const pills = $<HTMLElement>('#cat-relay-regions-pills');
        if (regionsRow && pills && pills.children.length === 0) {
            regionsRow.hidden = false;
            pills.replaceChildren(
                Object.assign(document.createElement('span'), {
                    className: 'cat-region-empty',
                    textContent: '—',
                })
            );
        }
    }
    try {
        const cfg = await api<CatRelayConfig>('/api/cat-relay/config');
        if (seq !== workspaceState.catRelayLoadSeq || workspaceState.token !== reqToken) return;
        renderCatRelayConfigCard(cfg);
        workspaceState.catRelayLoaded = true;
        workspaceState.catEgressPrewarmToken = reqToken;
        updateCatEgressCheckButton();
        const nextFingerprint = catEgressCheckFingerprint(cfg);
        const configChanged =
            (Boolean(prevConfigFingerprint) && prevConfigFingerprint !== nextFingerprint) ||
            (Boolean(prevCheckFingerprint) && prevCheckFingerprint !== nextFingerprint);
        workspaceState.catRelayConfigFingerprint = nextFingerprint;
        if (configChanged) {
            clearCatEgressCheckState();
            workspaceState.catEgressProfileAt = 0;
            workspaceState.catEgressRegionsAt = 0;
        }
        const silentRefresh = Boolean(
            (silent || backgroundPrewarm) && !configChanged && workspaceState.catEgressProfile
        );
        const summaryPromise = loadCatAccountSummary();
        const shouldProbeProxy =
            !embedded &&
            (workspaceState.currentPage === 'egress' || backgroundPrewarm) &&
            (configChanged || !isCatEgressProxyFresh()) &&
            !workspaceState.catEgressProxyInFlight;
        const proxyPromise = shouldProbeProxy
            ? loadStandaloneEgressProxyStatus()
            : Promise.resolve(workspaceState.catEgressProxyStatus);
        if (probeRegions) {
            if (cfg.ready) {
                if (!workspaceState.catEgressProfile) {
                    renderCatEgressTraffic(null, { pending: true });
                }
                const needRegions = configChanged || !isCatEgressRegionsFresh();
                const needProfile =
                    configChanged ||
                    !isCatEgressProfileFresh() ||
                    (workspaceState.currentPage === 'egress' &&
                        !backgroundPrewarm &&
                        !silentRefresh);
                await Promise.all([
                    needRegions
                        ? probeCatRelaySettingsRegions('', {
                              preservePillsWhileLoading:
                                  Boolean(workspaceState.catEgressRegionsState) ||
                                  silentRefresh ||
                                  backgroundPrewarm,
                              preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok),
                          })
                        : Promise.resolve(workspaceState.catEgressRegionsState),
                    needProfile
                        ? probeCatRelayProfile('', {
                              silent:
                                  silentRefresh ||
                                  backgroundPrewarm ||
                                  Boolean(workspaceState.catEgressProfile),
                              fresh: workspaceState.currentPage === 'egress' && !backgroundPrewarm,
                              preserveOnError: Boolean(workspaceState.catEgressProfile?.ok),
                          })
                        : Promise.resolve(workspaceState.catEgressProfile),
                    summaryPromise,
                    proxyPromise,
                ]);
                if (seq === workspaceState.catRelayLoadSeq && workspaceState.token === reqToken) {
                    const activeRegion = resolveCatEgressRegionKey();
                    if (
                        workspaceState.catEgressLastCheckRegion &&
                        activeRegion !== workspaceState.catEgressLastCheckRegion
                    ) {
                        clearCatEgressCheckState();
                    }
                    syncCatEgressPoll();
                    if (workspaceState.currentPage === 'egress' || (backgroundPrewarm && !embedded)) {
                        maybeAutoProbeCatEgress({
                            allowBackground: backgroundPrewarm && !embedded,
                        });
                    }
                }
            } else {
                stopCatEgressPoll();
                renderCatRelayRegionsPills({
                    ok: false,
                    configured: false,
                    error: '尚未配置全局 CAT 凭据',
                });
                renderCatEgressProfile({
                    ok: false,
                    mode: 'unconfigured',
                    error: '尚未配置全局 CAT API Key',
                });
                workspaceState.catEgressProfileAt = Date.now();
                workspaceState.catEgressRegionsAt = Date.now();
                await Promise.all([summaryPromise, proxyPromise]);
            }
        } else {
            await Promise.all([summaryPromise, proxyPromise]);
        }
    } catch (error) {
        if (seq !== workspaceState.catRelayLoadSeq) return;
        workspaceState.catEgressPrewarmToken = '';
        if (!workspaceState.catEgressProfile) {
            renderCatEgressTraffic(null);
            const regionsRow = $<HTMLElement>('#cat-egress-regions-row');
            const pills = $<HTMLElement>('#cat-relay-regions-pills');
            if (regionsRow && pills && !pills.querySelector('.cat-region-pill')) {
                regionsRow.hidden = true;
                pills.replaceChildren();
            }
        }
        const badge = $<HTMLElement>('#cat-relay-status-badge');
        if (badge) window.modelcatVisuals?.stateBadge(badge, 'offline', '读取失败');
        if (!backgroundPrewarm) {
            const statusEl = $<HTMLElement>('#cat-relay-save-status');
            const msg = getErrorMessage(error);
            if (statusEl) statusEl.textContent = msg;
            if (workspaceState.currentPage === 'remote') {
                setCatAccountStatus('无法读取远程访问状态：' + msg, 'error');
            }
        }
    } finally {
        if (seq === workspaceState.catRelayLoadSeq) workspaceState.catRelayLoading = false;
        if (backgroundPrewarm && prewarmSeq === workspaceState.catEgressPrewarmSeq) {
            workspaceState.catEgressPrewarmInFlight = false;
        }
    }
}

export function initEgressListeners(): void {
    $('#cat-egress-proxy-copy')?.addEventListener('click', event => {
        const urlText = $<HTMLElement>('#cat-egress-proxy-url')?.textContent?.trim() || '';
        if (!urlText) return;
        void copyButtonText(event.currentTarget as HTMLButtonElement | null, urlText);
    });
    $('#cat-egress-goto-network')?.addEventListener('click', () => {
        showPage('network', true);
        $<HTMLInputElement>('#cat-relay-key-input')?.focus();
    });
    $('#cat-egress-seat-check-btn')?.addEventListener('click', () => {
        void runCatEgressCheck({ silent: false });
    });

    const standaloneTermDefaultToggle = $<HTMLInputElement>('#cat-egress-terminal-default');
    if (standaloneTermDefaultToggle) {
        standaloneTermDefaultToggle.checked = readStandaloneTerminalDefaultProxy();
        standaloneTermDefaultToggle.addEventListener('change', () => {
            const enabled = Boolean(standaloneTermDefaultToggle.checked);
            try {
                localStorage.setItem('modelcat.terminal.defaultProxy', enabled ? '1' : '0');
            } catch {}
            window.modelcatLauncher?.setTerminalDefaultProxy?.(enabled);
            window.modelcatTerminal?.setTerminalDefaultProxy?.(enabled);
        });
    }
    $('#cat-egress-goto-models')?.addEventListener('click', () => {
        window.modelcatNavigation?.select('models');
    });
}
