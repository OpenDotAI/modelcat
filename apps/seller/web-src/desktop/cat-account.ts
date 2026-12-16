import { byId, invoke } from './dom';
import { isHostVisible } from './guest-bridge';
import {
    getHostCatRelayDirty,
    getHostCatRelayLoadSeq,
    getHostCatRelayState,
    hasHostCatBuyerKey,
    hostCatRelayTargetKey,
    isHostCatRelayOnline,
    normalizeCatGatewayUrl,
    resolveEffectiveCatBalance,
    setHostCatRelaySaveStatus,
} from './cat-relay';
import {
    clearHostRemoteConnectPoll,
    closeHostBindingPanel,
    disarmHostNodeUnbind,
    remoteAccessState,
    renderHostLocalCatBridgeState,
    renderHostRemoteAccessCard,
    syncHostCatAccountControlsDisabled,
} from './remote-access';
import {
    formatHostCatBalanceAmount,
    renderSidebarCatPill,
    resolveHostCatProfileUrl,
    updateHostCatPortalLinks,
} from './cat-sidebar-pill';
import type { CachedCatSummaryEntry, HostCatAccountSummary, RefreshButtonState } from './types';

export {
    formatCompactCatBalance,
    formatHostCatBalanceAmount,
    renderSidebarCatPill,
    resolveHostCatEgressUrl,
    resolveHostCatGatewayBase,
    resolveHostCatKeysUrl,
    resolveHostCatPortalUrl,
    resolveHostCatProfileUrl,
    updateHostCatPortalLinks,
} from './cat-sidebar-pill';

export const catAccountState: {
    summary: HostCatAccountSummary | null;
    state: 'idle' | 'loading' | 'ready' | 'error';
    refreshSpinning: boolean;
    seq: number;
    busy: boolean;
    inFlightTargetKey: string;
} = {
    summary: null,
    state: 'idle',
    refreshSpinning: false,
    seq: 0,
    busy: false,
    inFlightTargetKey: '',
};

let hostCatRefreshFeedbackTimer = 0;
let hostCatAccountRetryTimer = 0;
let hostCatAccountRetryCount = 0;

export function setHostCatAccountStatus(text: string, tone = ''): void {
    const el = byId('host-cat-account-status');
    if (!el) return;
    const clean = String(text || '').trim();
    el.textContent = clean;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
    el.hidden = !clean;
}


export function setHostCatRefreshButtonState(state: RefreshButtonState = 'idle'): void {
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

export function setHostCatWalletCollapsed(collapsed: boolean, emptyText = ''): void {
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

export function resetHostCatAccountWalletDom(balanceText = '尚未读取', subhintText = '', collapseEmpty = false): void {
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

export function clearHostCatAccountRetry(resetCount = false): void {
    if (hostCatAccountRetryTimer) {
        clearTimeout(hostCatAccountRetryTimer);
        hostCatAccountRetryTimer = 0;
    }
    if (resetCount) {
        hostCatAccountRetryCount = 0;
    }
}

let lastGoodCatSummary: CachedCatSummaryEntry | null = null;
let hostCatSummaryStaleSyncedAt = 0;
let hostCatSummaryStaleReason = '';

export function getHostCatSummaryStaleSyncedAt(): number {
    return hostCatSummaryStaleSyncedAt;
}

export function getHostCatSummaryStaleReason(): string {
    return hostCatSummaryStaleReason;
}

export function clearLastGoodCatSummary(): void {
    lastGoodCatSummary = null;
    hostCatSummaryStaleSyncedAt = 0;
    hostCatSummaryStaleReason = '';
}

export function formatCatSyncedTimeHHMM(ts: number): string {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${hh}:${mm}`;
}

function resolveCurrentHostCatGateway(summary?: HostCatAccountSummary | null): string {
    return normalizeCatSummaryGateway(summary)
        || String(getHostCatRelayState()?.effective_gateway_url || getHostCatRelayState()?.gateway_url || '')
            .trim()
            .replace(/\/+$/, '')
            .toLowerCase();
}

function getValidLastGoodCatSummary(incoming?: HostCatAccountSummary | null): CachedCatSummaryEntry | null {
    if (!lastGoodCatSummary) return null;
    if (lastGoodCatSummary.targetKey !== hostCatRelayTargetKey()) return null;
    const currentKeyMask = String(getHostCatRelayState()?.api_key_masked || '').trim();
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
            keyMask: String(getHostCatRelayState()?.api_key_masked || '').trim(),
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
            keyMask: String(getHostCatRelayState()?.api_key_masked || '').trim(),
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
        if (getHostCatRelayLoadSeq() !== loadSeq || hostCatRelayTargetKey() !== targetKey) return;
        if (catAccountState.busy) return;
        if (catAccountState.summary?.balance_ok === true) return;
        void loadHostCatAccountSummary({ isQuietRetry: true });
    }, 5000);
}

export function resetHostCatAccountCardOffline(): void {
    clearHostRemoteConnectPoll();
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    catAccountState.seq++;
    catAccountState.summary = null;
    catAccountState.state = 'idle';
    catAccountState.refreshSpinning = false;
    remoteAccessState.localBridge = null;
    catAccountState.busy = false;
    catAccountState.inFlightTargetKey = '';
    setHostCatRefreshButtonState('idle');
    remoteAccessState.privateBridgeMutationSeq++;
    remoteAccessState.privateBridgeBusy = false;
    remoteAccessState.quickBindBusy = false;
    remoteAccessState.bindingOpSeq++;
    remoteAccessState.bindingBusy = false;
    remoteAccessState.manualOpen = false;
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

export function renderHostCatAccountSummary(
    summary: HostCatAccountSummary | null | undefined,
    opts?: { staleError?: string },
): void {
    const effectiveSummary = applyCatSummarySwr(summary, opts?.staleError);
    catAccountState.summary = effectiveSummary;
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
            subhint.textContent = remoteAccessState.localBridge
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
    updateHostCatPortalLinks((getHostCatRelayDirty() ? byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() : '') || gw);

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

export async function loadHostCatAccountSummary({
    feedback = false,
    isQuietRetry = false,
}: {
    feedback?: boolean;
    isQuietRetry?: boolean;
} = {}): Promise<HostCatAccountSummary | null> {
    if (!isHostCatRelayOnline()) return null;
    const targetKey = hostCatRelayTargetKey();
    if (!feedback && !isQuietRetry && catAccountState.busy && catAccountState.inFlightTargetKey === targetKey) {
        return catAccountState.summary;
    }
    clearHostCatAccountRetry(feedback);
    const seq = ++catAccountState.seq;
    const loadSeq = getHostCatRelayLoadSeq();
    const hadValidBalance = Boolean(catAccountState.summary?.configured && catAccountState.summary?.balance_ok === true);
    catAccountState.busy = true;
    catAccountState.inFlightTargetKey = targetKey;
    catAccountState.state = 'loading';
    if (feedback) {
        catAccountState.refreshSpinning = true;
        setHostCatRefreshButtonState('spinning');
    }
    syncHostCatAccountControlsDisabled();
    renderSidebarCatPill();
    let outcome: RefreshButtonState = 'idle';
    try {
        const res = await invoke<HostCatAccountSummary>('host_cat_account_summary', {});
        if (seq !== catAccountState.seq || loadSeq !== getHostCatRelayLoadSeq() || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
            return null;
        }
        catAccountState.state = res ? 'ready' : 'error';
        renderHostCatAccountSummary(res);
        if (res?.configured && res.balance_ok === true) {
            clearHostCatAccountRetry(true);
        } else if (
            res?.configured
            && res.balance_ok !== true
            && !hadValidBalance
            && catAccountState.summary?.balance_ok !== true
            && !isQuietRetry
            && !isCatAccountAuthFailure(res)
        ) {
            scheduleHostCatAccountQuietRetry(targetKey, loadSeq);
        } else {
            clearHostCatAccountRetry(false);
        }
        outcome = (!res || (res.configured && res.balance_ok === false)) ? 'error' : 'done';
        return catAccountState.summary ?? res;
    } catch (error) {
        if (seq !== catAccountState.seq) return null;
        clearHostCatAccountRetry(false);
        const errText = error instanceof Error ? error.message : String(error || '刷新超时');
        const cached = hasHostCatBuyerKey() ? getValidLastGoodCatSummary(null) : null;
        if (cached) {
            catAccountState.state = 'ready';
            renderHostCatAccountSummary(null, { staleError: errText });
            setHostCatAccountStatus('');
            outcome = 'error';
            return catAccountState.summary;
        }
        catAccountState.state = 'error';
        renderHostCatAccountSummary(null);
        setHostCatAccountStatus('读取 CAT 账户摘要失败：' + errText, 'error');
        outcome = 'error';
        return null;
    } finally {
        if (seq === catAccountState.seq) {
            catAccountState.busy = false;
            catAccountState.inFlightTargetKey = '';
            syncHostCatAccountControlsDisabled();
            renderSidebarCatPill();
            if (feedback || catAccountState.refreshSpinning) {
                catAccountState.refreshSpinning = false;
                setHostCatRefreshButtonState(outcome);
            }
        }
    }
}

export function resetCatAccountCache(): void {
    setHostCatRefreshButtonState('idle');
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    catAccountState.seq++;
    catAccountState.summary = null;
    catAccountState.state = 'idle';
    catAccountState.refreshSpinning = false;
    catAccountState.busy = false;
    catAccountState.inFlightTargetKey = '';
    resetHostCatAccountWalletDom('尚未读取', '正在同步目标节点的 CAT 余额与路由偏好…');
    setHostCatAccountStatus('');
}

export function initCatAccount(): void {
    byId('host-cat-account-refresh')?.addEventListener('click', () => {
        if (!isHostCatRelayOnline() || catAccountState.busy) return;
        clearHostCatAccountRetry(true);
        setHostCatAccountStatus('');
        void loadHostCatAccountSummary({ feedback: true });
    });
}
