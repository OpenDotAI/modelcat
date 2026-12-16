import { byId } from './dom';
import {
    focusSettingsSection,
    getActiveSettingsTab,
    getCurrentPage,
    hostOrigin,
    openPage,
    openSettingsTab,
    rememberOrigin,
} from './navigation';
import {
    getHostCatRelayState,
    hasHostCatBuyerKey,
    isHostCatRelayOnline,
    resolveEffectiveCatBalance,
} from './cat-relay';
import {
    catAccountState,
    formatCatSyncedTimeHHMM,
    getHostCatSummaryStaleReason,
    getHostCatSummaryStaleSyncedAt,
} from './cat-account';

export function formatHostCatBalanceAmount(amount: unknown, currency?: string | null): string {
    const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
    const val = Number(amount);
    if (!Number.isFinite(val)) return '—';
    const scaledCents = val * 100;
    const rounded = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    const sign = normalized < 0 ? '-' : '';
    const formatted = Math.abs(normalized).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    if (cur === 'USD') return sign + '$' + formatted;
    if (cur === 'CNY' || cur === 'RMB') return sign + '¥' + formatted;
    return sign + formatted + ' ' + cur;
}

export function formatCompactCatBalance(amount: unknown, currency?: string | null): string {
    const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
    const val = Number(amount);
    if (!Number.isFinite(val)) return '—';
    const scaledCents = val * 100;
    const roundedCents = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(roundedCents, -0) ? 0 : roundedCents;
    const sign = normalized < 0 ? '-' : '';
    const abs = Math.abs(normalized);

    let body: string;
    if (abs < 1000) {
        body = abs.toFixed(2);
    } else {
        const units = [
            { threshold: 1e12, suffix: 'T' },
            { threshold: 1e9, suffix: 'B' },
            { threshold: 1e6, suffix: 'M' },
            { threshold: 1e3, suffix: 'K' },
        ];
        let idx = units.findIndex(u => abs >= u.threshold);
        if (idx < 0) idx = units.length - 1;
        const decimalsFor = (scaledVal: number): number => (scaledVal < 10 ? 2 : scaledVal < 100 ? 1 : 0);
        const roundUnit = (value: number, threshold: number, decimals: number): number => {
            const factor = Math.pow(10, decimals);
            return Math.round(value / (threshold / factor)) / factor;
        };
        let decimals = decimalsFor(abs / units[idx].threshold);
        let rounded = roundUnit(abs, units[idx].threshold, decimals);
        while (rounded >= 1000 && idx > 0) {
            idx -= 1;
            decimals = decimalsFor(abs / units[idx].threshold);
            rounded = roundUnit(abs, units[idx].threshold, decimals);
        }
        if (rounded >= 1000 && idx === 0) {
            body = '999T+';
        } else {
            const nextDecimals = decimalsFor(rounded);
            if (nextDecimals !== decimals) {
                decimals = nextDecimals;
                rounded = roundUnit(abs, units[idx].threshold, decimals);
            }
            if (rounded >= 1000 && idx > 0) {
                idx -= 1;
                decimals = 2;
                rounded = 1;
            }
            body = rounded >= 1000 && idx === 0
                ? '999T+'
                : (rounded.toFixed(decimals) + units[idx].suffix);
        }
    }

    if (cur === 'USD') return sign + '$' + body;
    if (cur === 'CNY' || cur === 'RMB') return sign + '¥' + body;
    return sign + body + ' ' + cur;
}

export function resolveHostCatGatewayBase(gatewayUrl = ''): string {
    const candidates = [
        gatewayUrl,
        catAccountState.summary?.gateway_url,
        getHostCatRelayState()?.effective_gateway_url,
    ];
    for (const raw of candidates) {
        const candidate = String(raw || '').trim().replace(/\/+$/, '');
        if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
        try {
            const parsed = new URL(candidate);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host) {
                return candidate;
            }
        } catch {
            // ignore incomplete/invalid URL while user is typing
        }
    }
    return 'https://token.opendot.pro';
}

export function resolveHostCatPortalUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=account&tab=wallet';
}

export function resolveHostCatKeysUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=buyer&tab=keys';
}

export function resolveHostCatEgressUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=buyer&tab=egress';
}

export function resolveHostCatProfileUrl(gatewayUrl = ''): string {
    return resolveHostCatGatewayBase(gatewayUrl) + '/market?view=account&tab=profile';
}

export function updateHostCatPortalLinks(gatewayUrl = ''): void {
    const portalLink = byId<HTMLAnchorElement>('host-cat-account-portal-link');
    if (portalLink) {
        portalLink.href = resolveHostCatPortalUrl(gatewayUrl);
        portalLink.hidden = false;
    }
    const getKeyLink = byId<HTMLAnchorElement>('host-cat-get-key-link');
    if (getKeyLink) {
        getKeyLink.href = resolveHostCatKeysUrl(gatewayUrl);
    }
    const egressUrl = resolveHostCatEgressUrl(gatewayUrl);
    for (const id of ['host-egress-manage-link', 'host-egress-traffic-action', 'host-egress-telemetry-action']) {
        const link = byId<HTMLAnchorElement>(id);
        if (link) link.href = egressUrl;
    }
    const alertActionLink = byId<HTMLAnchorElement>('host-egress-action-link');
    if (alertActionLink && !alertActionLink.hidden) {
        alertActionLink.href = egressUrl;
    }
    const optinLink = byId<HTMLAnchorElement>('host-cat-billing-optin-link');
    if (optinLink) {
        optinLink.href = resolveHostCatProfileUrl(gatewayUrl);
    }
}

export function renderSidebarCatPill(): void {
    const pill = byId<HTMLButtonElement>('sidebar-cat-pill');
    if (!pill) return;
    const labelEl = pill.querySelector<HTMLElement>('.sidebar-cat-label');
    const valueEl = pill.querySelector<HTMLElement>('.sidebar-cat-value');
    const footerEl = pill.closest<HTMLElement>('.sidebar-footer');
    const online = isHostCatRelayOnline();
    const isCatSettingsActive = getCurrentPage() === 'settings' && getActiveSettingsTab() === 'cat' && online;
    if (isCatSettingsActive) {
        pill.dataset.active = 'true';
        if (footerEl) footerEl.dataset.catActive = 'true';
    } else {
        delete pill.dataset.active;
        if (footerEl) delete footerEl.dataset.catActive;
    }

    const setInteractive = (interactive: boolean): void => {
        pill.dataset.interactive = interactive ? 'true' : 'false';
        if (interactive) {
            pill.removeAttribute('aria-disabled');
            pill.tabIndex = 0;
        } else {
            pill.setAttribute('aria-disabled', 'true');
            pill.tabIndex = -1;
        }
    };

    const setIdentity = (rawDisplayName?: string | null): string => {
        const cleanName = typeof rawDisplayName === 'string' ? rawDisplayName.trim() : '';
        if (labelEl) {
            labelEl.textContent = cleanName || 'CAT';
        }
        return cleanName;
    };

    setIdentity('');
    delete pill.dataset.stale;

    if (!online) {
        pill.dataset.state = 'offline';
        setInteractive(false);
        if (valueEl) valueEl.textContent = '未启动';
        pill.title = 'CAT 账号（工作区未启动）';
        pill.setAttribute('aria-label', 'CAT 账号（工作区未启动）');
        return;
    }

    const summary = catAccountState.summary;
    const staleSyncedAt = getHostCatSummaryStaleSyncedAt();
    const staleReason = getHostCatSummaryStaleReason();
    if (summary?.configured) {
        const displayName = setIdentity(summary.display_name);
        const currency = String(summary.currency || 'USD').trim() || 'USD';
        if (summary.balance_ok) {
            const balanceUsd = typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                ? summary.balance_usd
                : null;
            const remainingUsd = typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                ? summary.remaining_usd
                : null;
            const eff = resolveEffectiveCatBalance(summary);
            if (eff !== null) {
                const compact = formatCompactCatBalance(eff, currency);
                const exact = formatHostCatBalanceAmount(eff, currency);
                const staleSuffix = staleSyncedAt > 0
                    ? `\n上次同步于 ${formatCatSyncedTimeHHMM(staleSyncedAt)}，刚才刷新失败（${staleReason || '刷新超时'}），点击重试`
                    : '';
                const detailLabel = (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 0.005)
                    ? ((displayName ? displayName + '\n' : '') + 'CAT 可用额度：' + exact + '（账户余额 ' + formatHostCatBalanceAmount(balanceUsd, currency) + '，当前 CAT API Key 限额 ' + formatHostCatBalanceAmount(remainingUsd, currency) + '），点击查看与充值' + staleSuffix)
                    : ((displayName
                        ? (displayName + '  可用余额 ' + exact + '，点击查看与充值')
                        : ('CAT 账号可用余额：' + exact + '，点击查看与充值')) + staleSuffix);
                pill.dataset.state = 'connected';
                if (staleSyncedAt > 0) pill.dataset.stale = 'true';
                else delete pill.dataset.stale;
                setInteractive(true);
                if (valueEl) valueEl.textContent = compact;
                pill.title = detailLabel;
                pill.setAttribute('aria-label', detailLabel);
                return;
            }
            if (summary.unlimited) {
                const staleSuffix = staleSyncedAt > 0
                    ? `\n上次同步于 ${formatCatSyncedTimeHHMM(staleSyncedAt)}，刚才刷新失败（${staleReason || '刷新超时'}），点击重试`
                    : '';
                const detailLabel = (displayName
                    ? (displayName + '  可用余额不限额，点击查看设置')
                    : 'CAT 账号可用余额：不限额，点击查看设置') + staleSuffix;
                pill.dataset.state = 'connected';
                if (staleSyncedAt > 0) pill.dataset.stale = 'true';
                else delete pill.dataset.stale;
                setInteractive(true);
                if (valueEl) valueEl.textContent = '不限额';
                pill.title = detailLabel;
                pill.setAttribute('aria-label', detailLabel);
                return;
            }
        }
        const warnLabel = displayName
            ? (displayName + '  余额暂不可用，点击查看设置')
            : 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    if (catAccountState.state === 'error' && hasHostCatBuyerKey()) {
        const warnLabel = 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    if (hasHostCatBuyerKey() && (catAccountState.state === 'loading' || catAccountState.busy)) {
        pill.dataset.state = 'syncing';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '同步中';
        pill.title = 'CAT 账号已连接，正在同步余额，点击查看';
        pill.setAttribute('aria-label', 'CAT 账号已连接，正在同步余额，点击查看');
        return;
    }

    if (hasHostCatBuyerKey() && !summary) {
        const warnLabel = 'CAT 账号余额暂不可用，点击查看设置';
        pill.dataset.state = 'warn';
        setInteractive(true);
        if (valueEl) valueEl.textContent = '暂不可用';
        pill.title = warnLabel;
        pill.setAttribute('aria-label', warnLabel);
        return;
    }

    pill.dataset.state = 'unbound';
    setInteractive(true);
    if (valueEl) valueEl.textContent = '未绑定';
    pill.title = 'CAT 账号未绑定，点击前往绑定';
    pill.setAttribute('aria-label', 'CAT 账号未绑定，点击前往绑定');
}

export function initCatSidebarPill(): void {
    byId('sidebar-cat-pill')?.addEventListener('click', event => {
        const pill = event.currentTarget as HTMLButtonElement | null;
        if (pill?.dataset.interactive !== 'true' || pill?.dataset.state === 'offline') return;
        const section = pill.dataset.state === 'unbound' ? 'cat-relay' : 'cat-wallet';
        if (getCurrentPage() !== 'settings') {
            rememberOrigin(hostOrigin(pill));
            void openPage('settings', true, undefined, { section });
        } else {
            openSettingsTab('cat');
            focusSettingsSection(section);
        }
    });
}
