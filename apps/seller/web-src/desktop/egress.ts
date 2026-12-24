import { byId, invoke } from './dom';
import { desktopState, isLocalHost } from './state';
import { isHostVisible, sendEgressProfileToGuest } from './guest-bridge';
import { getCurrentPage, hostOrigin, openPage, openSettingsTab, rememberOrigin } from './navigation';
import {
    getHostCatRelayLoadSeq,
    getHostCatRelayState,
    hostCatRelayTargetKey,
    isHostCatRelayBusy,
    isHostCatRelayLoaded,
    isHostCatRelayLoading,
    isHostCatRelayOnline,
    probeHostCatRelayRegions,
    setHostCatRelaySaveStatus,
} from './cat-relay';
import { resolveHostCatEgressUrl } from './cat-account';
import {
    classifySuspendedEgress,
    computeEgressExpiryState,
    formatEgressRegionLabel,
    formatEgressTelemetrySummary,
    formatRegionPillLabel,
    renderEgressMetaItems,
    renderHostEgressTraffic,
    resolveEgressTierBadgeBase,
} from './egress-format';
import { setMenuBarEgressActive } from './menu-bar';
import type {
    HostCatRelayCheckResult,
    HostCatRelayConfig,
    HostCatRelayRegionsResponse,
    HostEgressProfile,
    HostTerminalProxyStatus,
    RefreshButtonState,
} from './types';

export const HOST_EGRESS_POLL_INTERVAL_MS = 30_000;
export const EGRESS_AUTO_CHECK_TTL_MS = 60_000;
export const EGRESS_PREWARM_TTL_MS = 60_000;

export const egressState: {
    profile: HostEgressProfile | null;
    regions: HostCatRelayRegionsResponse | null;
    proxyStatus: HostTerminalProxyStatus | null;
    proxySeq: number;
    proxyInFlight: boolean;
    proxyWarmupAttempts: number;
    prewarmTargetKey: string;
    prewarmSeq: number;
    prewarmInFlight: boolean;
    profileAt: number;
    regionsAt: number;
    proxyAt: number;
    lastCheckRegion: string;
    lastCheckFingerprint: string;
    configFingerprint: string;
    profileSeq: number;
    checkSeq: number;
    checking: boolean;
} = {
    profile: null,
    regions: null,
    proxyStatus: null,
    proxySeq: 0,
    proxyInFlight: false,
    proxyWarmupAttempts: 0,
    prewarmTargetKey: '',
    prewarmSeq: 0,
    prewarmInFlight: false,
    profileAt: 0,
    regionsAt: 0,
    proxyAt: 0,
    lastCheckRegion: '',
    lastCheckFingerprint: '',
    configFingerprint: '',
    profileSeq: 0,
    checkSeq: 0,
    checking: false,
};

let hostEgressProxyCopyTimer = 0;
let hostEgressProxyWarmupTimer = 0;
let hostEgressPollTimer = 0;
let hostEgressPollInFlight = false;
let hostEgressLastCheckText = '';
let hostEgressLastCheckParts: string[] = [];
let hostEgressLastCheckTone = '';
let hostEgressLastCheckAt = 0;
let hostEgressCheckFeedbackTimer = 0;

export function resetHostEgressPrewarmCache(): void {
    egressState.prewarmTargetKey = '';
    egressState.prewarmSeq++;
    egressState.prewarmInFlight = false;
    egressState.profileAt = 0;
    egressState.regionsAt = 0;
    egressState.proxyAt = 0;
}

export function isHostEgressProfileFresh(): boolean {
    return egressState.profile !== null
        && egressState.profileAt > 0
        && (Date.now() - egressState.profileAt) < EGRESS_PREWARM_TTL_MS;
}

export function isHostEgressRegionsFresh(): boolean {
    return egressState.regions !== null
        && egressState.regionsAt > 0
        && (Date.now() - egressState.regionsAt) < EGRESS_PREWARM_TTL_MS;
}

export function isHostEgressProxyFresh(): boolean {
    if (egressState.proxyAt <= 0) return false;
    if (!isLocalHost()) return true;
    return !egressState.proxyStatus?.starting
        && (Date.now() - egressState.proxyAt) < EGRESS_PREWARM_TTL_MS;
}

export function isHostEgressPrewarmFresh(): boolean {
    const relay = getHostCatRelayState();
    if (!isHostCatRelayOnline() || !isHostCatRelayLoaded() || !relay) return false;
    if (egressState.prewarmTargetKey !== hostCatRelayTargetKey()) return false;
    if (!isHostEgressProfileFresh() || !isHostEgressProxyFresh()) return false;
    if (relay.ready && !isHostEgressRegionsFresh()) return false;
    return true;
}

export function isHostEgressCheckFresh(): boolean {
    return Boolean(hostEgressLastCheckText)
        && hostEgressLastCheckTone === 'ok'
        && hostEgressLastCheckAt > 0
        && (Date.now() - hostEgressLastCheckAt) < EGRESS_AUTO_CHECK_TTL_MS
        && resolveHostEgressRegionKey() === egressState.lastCheckRegion
        && hostEgressCheckFingerprint() === egressState.lastCheckFingerprint;
}

export function setHostProxyCopyButtonAvailable(copyBtn: HTMLButtonElement | null, available: boolean): void {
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

export function hostEgressCheckFingerprint(cfg: HostCatRelayConfig | null = getHostCatRelayState()): string {
    return [
        hostCatRelayTargetKey(),
        String(cfg?.effective_gateway_url || cfg?.gateway_url || '').trim(),
        String(cfg?.token_source || '').trim(),
        String(cfg?.api_key_masked || '').trim(),
        String(cfg?.bound_node_id || '').trim(),
        cfg?.ready ? '1' : '0',
    ].join('|');
}

export function clearHostEgressCheckState(): void {
    egressState.checkSeq++;
    egressState.checking = false;
    hostEgressLastCheckAt = 0;
    egressState.lastCheckRegion = '';
    egressState.lastCheckFingerprint = '';
    setHostEgressCheckButtonState('idle');
    setHostEgressCheckLine('');
    updateHostEgressCheckButton();
}

export function stopHostEgressPoll(): void {
    if (hostEgressPollTimer) {
        clearInterval(hostEgressPollTimer);
        hostEgressPollTimer = 0;
    }
}

export function shouldPollHostEgress(): boolean {
    return getCurrentPage() === 'egress'
        && isHostVisible()
        && isHostCatRelayOnline()
        && Boolean(getHostCatRelayState()?.ready)
        && !isHostCatRelayBusy();
}

export async function pollHostEgressProfileOnce(): Promise<void> {
    if (hostEgressPollInFlight || !shouldPollHostEgress() || isHostCatRelayLoading()) return;
    const gw = (getHostCatRelayState()?.gateway_url || '').trim();
    hostEgressPollInFlight = true;
    try {
        await probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: true });
    } finally {
        hostEgressPollInFlight = false;
    }
}

export function syncHostEgressPoll(): void {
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

export function setHostEgressCheckButtonState(state: RefreshButtonState = 'idle'): void {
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

export function resolveActiveStandardEgressRegionLabel(): string {
    const res = egressState.regions;
    if (!res?.ok || !res.enabled || !Array.isArray(res.regions) || res.regions.length === 0) {
        return '';
    }
    const defaultId = String(res.default_region || '').trim();
    const matched = defaultId ? res.regions.find(r => r && r.id === defaultId) : null;
    const chosen = matched || res.regions[0];
    return formatRegionPillLabel(chosen);
}

export function updateHostEgressCheckButton(): void {
    const btn = byId<HTMLButtonElement>('host-egress-seat-check-btn');
    if (!btn) return;
    const online = isHostCatRelayOnline();
    const isReady = Boolean(getHostCatRelayState()?.ready);
    const mode = egressState.profile?.mode || '';
    const disabled = !online || isHostCatRelayBusy() || egressState.checking || !isReady || mode === 'unconfigured';
    btn.disabled = disabled;
}

export function setHostEgressConflictNote(conflict: unknown): void {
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

export function setHostEgressCheckLine(textOrParts: string | readonly string[], tone = ''): void {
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
        const mode = egressState.profile?.mode || 'idle';
        const canCheck = mode === 'anytls' || mode === 'wss_relay';
        el.textContent = canCheck ? (egressState.checking ? '正在检测出口…' : '待检测') : '—';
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

export function setHostEgressAlert(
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

export function syncHostAnyTlsReadinessBanner(profile: HostEgressProfile): void {
    const dotEl = byId('host-egress-status-dot');
    const badge = byId('host-egress-seat-badge');
    if (!badge) return;
    const isReady = profile.singbox_ready !== false;
    const fallbackActive = !isReady && Boolean(egressState.proxyStatus?.proxy_url?.trim());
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

export function renderHostEgressProfile(profile: HostEgressProfile | null | undefined): void {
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

    egressState.profile = profile || null;
    setMenuBarEgressActive(Boolean(egressState.profile?.ok || egressState.proxyStatus?.proxy_url));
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

    const knownRegions = egressState.regions?.regions;
    let telemetryParts: string[] = [];
    if (mode === 'anytls') {
        const tierBase = resolveEgressTierBadgeBase(profile.tier);
        const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || tierBase;
        if (titleEl) titleEl.textContent = regionLabel;
        telemetryParts = formatEgressTelemetrySummary(profile);
        syncHostAnyTlsReadinessBanner(profile);
    } else if (mode === 'suspended') {
        const info = classifySuspendedEgress(profile.error_code);
        const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || '固定出口';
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
        const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || '固定出口';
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
        if (titleEl) titleEl.textContent = '固定出口';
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

export async function probeHostCatRelayProfile(
    explicitGateway = '',
    { silent = false, fresh = false, preserveOnError = false }: { silent?: boolean; fresh?: boolean; preserveOnError?: boolean } = {}
): Promise<HostEgressProfile | null> {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = getHostCatRelayLoadSeq();
    const profileSeq = ++egressState.profileSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = (): boolean =>
        loadSeq === getHostCatRelayLoadSeq() &&
        profileSeq === egressState.profileSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey;

    if (!silent && !egressState.profile) {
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
        if (preserveOnError && !res?.ok && res?.mode === 'error' && egressState.profile?.ok) {
            return egressState.profile;
        }
        if (res && (res.ok || res.mode === 'suspended' || res.mode === 'offline' || res.mode === 'unconfigured')) {
            egressState.profileAt = Date.now();
        }
        renderHostEgressProfile(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && egressState.profile?.ok) {
            return egressState.profile;
        }
        const errProfile: HostEgressProfile = { ok: false, mode: 'error', error: String(error) };
        renderHostEgressProfile(errProfile);
        return errProfile;
    }
}

export function resolveHostEgressRegionKey(): string {
    return String(egressState.profile?.region || egressState.regions?.default_region || '').trim().toLowerCase();
}

export function maybeAutoProbeHostEgress({ force = false, allowBackground = false }: { force?: boolean; allowBackground?: boolean } = {}): void {
    if (!allowBackground && getCurrentPage() !== 'egress') return;
    if (!isHostCatRelayOnline() || isHostCatRelayBusy() || egressState.checking) return;
    if (!getHostCatRelayState()?.ready) return;
    const mode = egressState.profile?.mode || '';
    if (mode !== 'anytls' && mode !== 'wss_relay') return;
    const pendingKey = byId<HTMLInputElement>('host-cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) return;
    const activeRegion = resolveHostEgressRegionKey();
    const activeFingerprint = hostEgressCheckFingerprint();
    const fresh = isHostEgressCheckFresh();
    if (!force && fresh) return;
    if (!fresh && (
        (egressState.lastCheckRegion && activeRegion !== egressState.lastCheckRegion)
        || (egressState.lastCheckFingerprint && activeFingerprint !== egressState.lastCheckFingerprint)
    )) {
        clearHostEgressCheckState();
    }
    void runHostCatRelayCheck({ silent: true, skipPrefetch: true });
}

export async function runHostCatRelayCheck(
    { silent = false, skipPrefetch = false }: { silent?: boolean; skipPrefetch?: boolean } = {}
): Promise<void> {
    if (!isHostCatRelayOnline() || isHostCatRelayBusy() || egressState.checking) return;
    const pendingKey = byId<HTMLInputElement>('host-cat-relay-key-input')?.value.trim() || '';
    if (pendingKey) {
        if (silent) return;
        if (getCurrentPage() !== 'settings') {
            void openPage('settings', true, undefined, { section: 'cat-relay' });
        } else {
            openSettingsTab('cat');
        }
        setHostCatRelaySaveStatus('请先点击「保存配置」保存新 CAT API Key 后再检测出口', 'warn');
        byId('host-cat-relay-save-btn')?.focus();
        return;
    }
    const loadSeq = getHostCatRelayLoadSeq();
    const checkSeq = ++egressState.checkSeq;
    const targetKey = hostCatRelayTargetKey();
    let startFingerprint = hostEgressCheckFingerprint();
    const isCurrent = (): boolean =>
        loadSeq === getHostCatRelayLoadSeq() &&
        checkSeq === egressState.checkSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey &&
        hostEgressCheckFingerprint() === startFingerprint;

    egressState.checking = true;
    setHostEgressCheckButtonState('spinning');
    updateHostEgressCheckButton();
    if (!hostEgressLastCheckText) {
        setHostEgressCheckLine('正在检测出口…', 'muted');
    }
    let outcome: RefreshButtonState = 'idle';
    let completedCurrent = false;
    try {
        const gw = (getHostCatRelayState()?.gateway_url || '').trim();
        if (!skipPrefetch) {
            await Promise.all([
                probeHostCatRelayRegions(gw, { preservePillsWhileLoading: true }),
                probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: Boolean(egressState.profile?.ok) }),
            ]);
            if (loadSeq !== getHostCatRelayLoadSeq() || checkSeq !== egressState.checkSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
                return;
            }
            startFingerprint = hostEgressCheckFingerprint();
        }
        const args: Record<string, unknown> = {};
        const region = String(egressState.profile?.region || '').trim();
        if (region) args.region = region;
        if (gw) args.gatewayUrl = gw;
        const res = await invoke<HostCatRelayCheckResult>('host_cat_relay_check', args);
        if (!isCurrent()) return;
        completedCurrent = true;
        if (res?.tun_conflict) setHostEgressConflictNote(res.tun_conflict);
        if (res?.ok) {
            const loc = formatEgressRegionLabel(res.egress_loc, egressState.regions?.regions) || String(res.egress_loc || '');
            const latency = Number.isFinite(Number(res.latency_ms)) ? (Math.round(Number(res.latency_ms)) + ' ms') : '';
            const parts = [res.egress_ip || '', loc, latency].filter(Boolean);
            hostEgressLastCheckAt = Date.now();
            egressState.lastCheckRegion = resolveHostEgressRegionKey();
            egressState.lastCheckFingerprint = startFingerprint;
            setHostEgressCheckLine(parts.length ? parts : '固定出口连通正常', 'ok');
            outcome = silent ? 'idle' : 'done';
        } else {
            if (res?.mode === 'suspended' || res?.mode === 'offline') {
                renderHostEgressProfile({ ...(egressState.profile || {}), ...res });
            }
            hostEgressLastCheckAt = 0;
            egressState.lastCheckFingerprint = '';
            setHostEgressCheckLine('检测未通过：' + (res?.error || '无法连通固定出口节点'), 'error');
            outcome = 'error';
        }
    } catch (error) {
        if (!isCurrent()) return;
        completedCurrent = true;
        hostEgressLastCheckAt = 0;
        egressState.lastCheckFingerprint = '';
        setHostEgressCheckLine('检测失败：' + String(error), 'error');
        outcome = 'error';
    } finally {
        if (checkSeq === egressState.checkSeq) {
            egressState.checking = false;
            if (!completedCurrent && hostEgressLastCheckText === '正在检测出口…') {
                setHostEgressCheckLine('');
            }
            updateHostEgressCheckButton();
            setHostEgressCheckButtonState(outcome);
            if (!completedCurrent && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey && isHostCatRelayLoaded() && !isHostCatRelayLoading() && getCurrentPage() === 'egress') {
                maybeAutoProbeHostEgress();
            } else if (completedCurrent && isHostCatRelayOnline() && (!isHostEgressProxyFresh() || !silent) && !egressState.proxyInFlight) {
                void probeHostTerminalProxyStatus();
            }
        }
    }
}

export function setHostProxyStateBadge(tone: string, text: string): void {
    const badge = byId('host-egress-proxy-badge');
    if (!badge) return;
    badge.dataset.tone = tone;
    const textEl = badge.querySelector('.egress-proxy-state-text');
    if (textEl) textEl.textContent = text;
    else badge.textContent = text;
}

export function clearHostEgressProxyWarmupTimer(): void {
    clearTimeout(hostEgressProxyWarmupTimer);
    hostEgressProxyWarmupTimer = 0;
}

export function resetHostEgressProxyOffline(): void {
    clearTimeout(hostEgressProxyCopyTimer);
    hostEgressProxyCopyTimer = 0;
    clearHostEgressProxyWarmupTimer();
    egressState.proxyWarmupAttempts = 0;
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

export function renderHostEgressProxyStatus(proxyStatus: HostTerminalProxyStatus | null | undefined): void {
    egressState.proxyStatus = proxyStatus || null;
    setMenuBarEgressActive(Boolean(egressState.profile?.ok || egressState.proxyStatus?.proxy_url));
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
        setHostProxyStateBadge('muted', desktopState.targetMode === 'remote_vps' ? '远程节点' : '工作区模式');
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
        egressState.proxyWarmupAttempts = 0;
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
        const maxAttempts = getCurrentPage() === 'egress' ? 10 : 6;
        if (isHostVisible() && egressState.proxyWarmupAttempts < maxAttempts && !hostEgressProxyWarmupTimer) {
            const delayMs = Math.min(2500, 1200 + egressState.proxyWarmupAttempts * 300);
            egressState.proxyWarmupAttempts += 1;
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
    if (egressState.profile?.mode === 'anytls' && egressState.profile.singbox_ready === false) {
        syncHostAnyTlsReadinessBanner(egressState.profile);
    }
}

export async function probeHostTerminalProxyStatus(): Promise<HostTerminalProxyStatus | null> {
    if (!isHostCatRelayOnline()) {
        resetHostEgressProxyOffline();
        return null;
    }
    if (!isLocalHost()) {
        egressState.proxyAt = Date.now();
        renderHostEgressProxyStatus(null);
        return null;
    }
    const loadSeq = getHostCatRelayLoadSeq();
    const proxySeq = ++egressState.proxySeq;
    const targetKey = hostCatRelayTargetKey();
    egressState.proxyInFlight = true;
    try {
        const res = await invoke<HostTerminalProxyStatus>('host_terminal_proxy_status');
        if (loadSeq !== getHostCatRelayLoadSeq() || proxySeq !== egressState.proxySeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
            return null;
        }
        const proxyUrl = typeof res?.proxy_url === 'string' ? res.proxy_url.trim() : '';
        egressState.proxyAt = (!res?.starting || Boolean(proxyUrl)) ? Date.now() : 0;
        renderHostEgressProxyStatus(res);
        return res;
    } catch {
        if (loadSeq !== getHostCatRelayLoadSeq() || proxySeq !== egressState.proxySeq) return null;
        egressState.proxyAt = 0;
        renderHostEgressProxyStatus({ _error: true });
        return null;
    } finally {
        if (proxySeq === egressState.proxySeq) {
            egressState.proxyInFlight = false;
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


export function resetEgressCache(): void {
    egressState.profileSeq++;
    egressState.checkSeq++;
    egressState.checking = false;
    setHostEgressCheckButtonState('idle');
    egressState.proxySeq++;
    egressState.proxyInFlight = false;
    egressState.profile = null;
    egressState.regions = null;
    egressState.proxyStatus = null;
    setMenuBarEgressActive(false);
    stopHostEgressPoll();
    resetHostEgressProxyOffline();
    resetHostEgressPrewarmCache();
    clearHostEgressCheckState();
    egressState.configFingerprint = '';
}

export function initEgress(): void {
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
}
