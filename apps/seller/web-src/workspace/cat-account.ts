import { api } from './api';
import {
    closeCatNodeBindingPanel,
    initCatBindingListeners,
    renderCatLocalBridgeState,
    syncCatAccountControlsDisabled,
} from './cat-binding';
import { setCatRelaySaveStatus } from './cat-relay-config';
import { $, getErrorMessage } from './dom';
import { resolveCatEgressGatewayBase, updateCatEgressManageLink } from './egress-format';
import { renderWorkspaceRuntime } from './overview';
import { refresh } from './polling';
import { workspaceState } from './state';
import type { CatAccountSummaryPayload } from './types';

export {
    closeCatNodeBindingPanel,
    renderCatLocalBridgeState,
    syncCatAccountControlsDisabled,
};

export function resolveEffectiveCatBalance(
    summary: CatAccountSummaryPayload | null | undefined
): number | null {
    const balanceUsd =
        typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
            ? summary.balance_usd
            : null;
    const remainingUsd =
        typeof summary?.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
            ? summary.remaining_usd
            : null;
    if (balanceUsd !== null && remainingUsd !== null) {
        return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
}

export function clearLastGoodCatSummary(): void {
    workspaceState.lastGoodCatSummary = null;
    workspaceState.catSummaryStaleSyncedAt = 0;
    workspaceState.catSummaryStaleReason = '';
}

export function formatCatSyncedHHMM(ts: number): string {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

export function isStandaloneCatAuthFailure(
    summary: CatAccountSummaryPayload | null | undefined
): boolean {
    if (!summary) return false;
    if (summary.balance_auth_failed === true) return true;
    const err = typeof summary.error === 'string' ? summary.error : '';
    return /\b(401|403)\b|unauthoriz|forbidden|invalid.*key|api\s*key\s*无效|密钥无效|已停用|认证失败/i.test(
        err
    );
}

export function applyStandaloneCatSummarySwr(
    incoming: CatAccountSummaryPayload | null | undefined,
    staleError?: string
): CatAccountSummaryPayload | null {
    if (incoming && !incoming.configured) {
        clearLastGoodCatSummary();
        return incoming;
    }
    if (incoming && isStandaloneCatAuthFailure(incoming)) {
        clearLastGoodCatSummary();
        return incoming;
    }
    const keyMask = String(workspaceState.catRelaySettingsState?.api_key_masked || '').trim();
    const gw = String(
        incoming?.gateway_url || workspaceState.catRelaySettingsState?.effective_gateway_url || ''
    )
        .trim()
        .replace(/\/+$/, '')
        .toLowerCase();
    if (incoming && incoming.configured && incoming.balance_ok === true) {
        workspaceState.lastGoodCatSummary = {
            keyMask,
            gateway: gw,
            summary: { ...incoming },
            syncedAt: Date.now(),
        };
        workspaceState.catSummaryStaleSyncedAt = 0;
        workspaceState.catSummaryStaleReason = '';
        return incoming;
    }
    const hasKey = Boolean(
        workspaceState.catRelaySettingsState?.has_api_key ||
            workspaceState.catRelaySettingsState?.token_source === 'global_key'
    );
    const isTransient = Boolean(
        (incoming &&
            incoming.configured &&
            !incoming.balance_ok &&
            !isStandaloneCatAuthFailure(incoming)) ||
            (!incoming && hasKey)
    );
    const lastGood = workspaceState.lastGoodCatSummary;
    if (isTransient && lastGood) {
        const keyOk = !lastGood.keyMask || !keyMask || lastGood.keyMask === keyMask;
        const gwOk = !lastGood.gateway || !gw || lastGood.gateway === gw;
        if (keyOk && gwOk) {
            workspaceState.catSummaryStaleSyncedAt = lastGood.syncedAt;
            workspaceState.catSummaryStaleReason = String(
                staleError || incoming?.error || '刷新超时'
            ).trim();
            return {
                ...lastGood.summary,
                ...(incoming
                    ? {
                          gateway_url: incoming.gateway_url || lastGood.summary.gateway_url,
                          local_bridge_bound:
                              incoming.local_bridge_bound ?? lastGood.summary.local_bridge_bound,
                          local_bridge_paused:
                              incoming.local_bridge_paused ?? lastGood.summary.local_bridge_paused,
                          local_bridge_node_id:
                              incoming.local_bridge_node_id ??
                              lastGood.summary.local_bridge_node_id,
                          ...(incoming.preferences_ok
                              ? {
                                    preferences_ok: true,
                                    allow_paid_fallback: incoming.allow_paid_fallback,
                                    self_free_count: incoming.self_free_count,
                                    market_paid_count: incoming.market_paid_count,
                                }
                              : {}),
                      }
                    : {}),
                configured: true,
                balance_ok: lastGood.summary.balance_ok,
                balance_usd: lastGood.summary.balance_usd,
                remaining_usd: lastGood.summary.remaining_usd,
                used_usd: lastGood.summary.used_usd,
                total_recharged_usd: lastGood.summary.total_recharged_usd,
                unlimited: lastGood.summary.unlimited,
                currency: lastGood.summary.currency || incoming?.currency,
            };
        }
    }
    workspaceState.catSummaryStaleSyncedAt = 0;
    workspaceState.catSummaryStaleReason = '';
    return incoming || null;
}

export function formatCatBalanceAmount(
    amount: unknown,
    currency: string | null | undefined
): string {
    const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
    const val = Number(amount);
    if (!Number.isFinite(val)) return '—';
    const rounded = Math.round(val * 100) / 100;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    const formatted = normalized.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    });
    if (cur === 'USD') return '$' + formatted;
    if (cur === 'CNY' || cur === 'RMB') return '¥' + formatted;
    return formatted + ' ' + cur;
}

export function setCatAccountStatus(text: string, tone = ''): void {
    const el = $<HTMLElement>('#cat-account-status');
    if (!el) return;
    const clean = String(text || '').trim();
    el.textContent = clean;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
    el.hidden = !clean;
}

function makeInfoIcon(): SVGSVGElement {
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

export function renderCatAccountSummary(
    incoming: CatAccountSummaryPayload | null,
    opts?: { staleError?: string }
): void {
    const summary = applyStandaloneCatSummarySwr(incoming, opts?.staleError);
    workspaceState.catAccountSummary = summary || null;
    const balanceEl = $<HTMLElement>('#cat-account-balance');
    const rechargedEl = $<HTMLElement>('#cat-wallet-recharged');
    const usedEl = $<HTMLElement>('#cat-wallet-used');
    const pillEl = $<HTMLElement>('#cat-account-fallback-pill');
    const subhint = $<HTMLElement>('#cat-account-subhint');
    const portalLink = $<HTMLAnchorElement>('#cat-account-portal-link');
    const bridgeSummary = $<HTMLElement>('#cat-private-bridge-summary');
    const bridgeLabel = $<HTMLElement>('#cat-private-bridge-toggle-label');
    const bridgeToggle = $<HTMLInputElement>('#cat-private-bridge-toggle');
    const bindStatus = $<HTMLElement>('#cat-node-binding-status');

    if (!summary) {
        if (balanceEl) {
            balanceEl.textContent = '无法读取';
            balanceEl.dataset.tone = 'muted';
        }
        if (rechargedEl) rechargedEl.textContent = '—';
        if (usedEl) usedEl.textContent = '—';
        if (pillEl) pillEl.hidden = true;
        const optinLink = $<HTMLAnchorElement>('#cat-billing-optin-link');
        if (optinLink) optinLink.hidden = true;
        if (subhint) {
            subhint.textContent = workspaceState.catLocalBridgeState
                ? '暂时无法同步 CAT 远程账户余额，本地远程访问与节点绑定控制仍可正常使用。'
                : '暂时无法读取 CAT 账户与远程访问状态，请点击「刷新状态」重试。';
        }
        if (portalLink) portalLink.hidden = true;
        if (!workspaceState.catLocalBridgeState) {
            if (bridgeSummary) bridgeSummary.textContent = '无法读取远程访问状态';
            if (bridgeLabel) bridgeLabel.textContent = '未知';
            if (bridgeToggle) bridgeToggle.checked = false;
            if (bindStatus) bindStatus.textContent = '无法读取绑定状态';
        }
        syncCatAccountControlsDisabled();
        if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
        return;
    }

    const currency = String(summary.currency || 'USD').trim() || 'USD';
    const gw = String(summary.gateway_url || '').trim().replace(/\/+$/, '');
    if (portalLink) {
        if (gw && /^https?:\/\//i.test(gw)) {
            portalLink.href = gw + '/market?view=account&tab=wallet';
            portalLink.hidden = false;
        } else {
            portalLink.hidden = true;
        }
    }
    updateCatEgressManageLink(gw);

    if (balanceEl) {
        if (!summary.configured) {
            balanceEl.textContent = '未配置 CAT API Key';
            balanceEl.dataset.tone = 'muted';
        } else if (summary.balance_ok) {
            const eff = resolveEffectiveCatBalance(summary);
            if (eff !== null) {
                balanceEl.textContent = formatCatBalanceAmount(eff, currency);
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
        rechargedEl.textContent =
            summary.configured &&
            typeof summary.total_recharged_usd === 'number' &&
            Number.isFinite(summary.total_recharged_usd)
                ? formatCatBalanceAmount(summary.total_recharged_usd, currency)
                : '—';
    }
    if (usedEl) {
        usedEl.textContent =
            summary.configured &&
            typeof summary.used_usd === 'number' &&
            Number.isFinite(summary.used_usd)
                ? formatCatBalanceAmount(summary.used_usd, currency)
                : '—';
    }

    if (pillEl) {
        const optinLink = $<HTMLAnchorElement>('#cat-billing-optin-link');
        if (summary.configured && summary.preferences_ok && summary.allow_paid_fallback === false) {
            const tip = '仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）';
            pillEl.replaceChildren(document.createTextNode('未开启计费'), makeInfoIcon());
            pillEl.title = tip;
            pillEl.setAttribute('aria-label', '未开启计费：' + tip);
            pillEl.dataset.tone = 'ok';
            pillEl.hidden = false;
            if (optinLink) {
                optinLink.href = resolveCatEgressGatewayBase(gw) + '/market?view=account&tab=profile';
                optinLink.hidden = false;
            }
        } else if (
            summary.configured &&
            summary.preferences_ok &&
            summary.allow_paid_fallback === true
        ) {
            const tip = 'CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）';
            pillEl.replaceChildren(document.createTextNode('按量计费中'), makeInfoIcon());
            pillEl.title = tip;
            pillEl.setAttribute('aria-label', '按量计费中：' + tip);
            pillEl.dataset.tone = 'info';
            pillEl.hidden = false;
            if (optinLink) optinLink.hidden = true;
        } else {
            pillEl.replaceChildren();
            pillEl.title = '';
            pillEl.removeAttribute('aria-label');
            pillEl.hidden = true;
            if (optinLink) optinLink.hidden = true;
        }
    }

    if (summary.configured && (summary.balance_ok || summary.preferences_ok)) {
        const saveStatusEl = $<HTMLElement>('#cat-relay-save-status');
        if (
            saveStatusEl &&
            (saveStatusEl.dataset.tone === 'error' || saveStatusEl.classList.contains('is-error'))
        ) {
            setCatRelaySaveStatus('');
        }
    }

    if (subhint) {
        if (!summary.configured) {
            delete subhint.dataset.stale;
            subhint.textContent = '配置全局 CAT API Key 后同步可用余额、已充值与已消费记录。';
        } else if (workspaceState.catSummaryStaleSyncedAt > 0 && summary.balance_ok) {
            subhint.dataset.stale = 'true';
            subhint.textContent =
                '上次同步于 ' +
                formatCatSyncedHHMM(workspaceState.catSummaryStaleSyncedAt) +
                '，刚才刷新失败（' +
                (workspaceState.catSummaryStaleReason || '刷新超时') +
                '），可点击「刷新状态」重试';
        } else if (!summary.balance_ok && typeof summary.error === 'string' && summary.error.trim()) {
            delete subhint.dataset.stale;
            subhint.textContent = summary.error.trim();
        } else {
            delete subhint.dataset.stale;
            const parts: string[] = [];
            const balanceUsd =
                typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                    ? summary.balance_usd
                    : null;
            const remainingUsd =
                typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                    ? summary.remaining_usd
                    : null;
            if (
                balanceUsd !== null &&
                remainingUsd !== null &&
                remainingUsd < balanceUsd - 0.005
            ) {
                parts.push(
                    '账户余额 ' +
                        formatCatBalanceAmount(balanceUsd, currency) +
                        '，当前 CAT API Key 限额 ' +
                        formatCatBalanceAmount(remainingUsd, currency)
                );
            }
            if (summary.preferences_ok) {
                if (Number.isFinite(summary.self_free_count)) {
                    parts.push('自有模型 ' + summary.self_free_count);
                }
                if (Number.isFinite(summary.market_paid_count)) {
                    parts.push('CAT 平台模型 ' + summary.market_paid_count);
                }
            }
            if (parts.length) {
                subhint.textContent = parts.join('，');
            } else if (summary.preferences_ok) {
                subhint.textContent = '可在 CAT 控制台管理余额、API Key 与路由偏好。';
            } else {
                subhint.textContent = '可在 CAT 控制台查看账户余额与明细。';
            }
        }
    }

    renderCatLocalBridgeState(summary);
}

export async function loadCatAccountSummary(): Promise<CatAccountSummaryPayload | null> {
    if (!workspaceState.token) return null;
    const seq = ++workspaceState.catAccountSummarySeq;
    workspaceState.catAccountSummaryBusy = true;
    syncCatAccountControlsDisabled();
    try {
        const res = await api<CatAccountSummaryPayload>('/api/cat-platform/account-summary');
        if (seq !== workspaceState.catAccountSummarySeq) return null;
        renderCatAccountSummary(res);
        if (res?.models_synced) {
            void refresh().catch(() => {});
        }
        return res;
    } catch (error) {
        if (seq !== workspaceState.catAccountSummarySeq) return null;
        const hasKey = Boolean(
            workspaceState.catRelaySettingsState?.has_api_key ||
                workspaceState.catRelaySettingsState?.token_source === 'global_key'
        );
        if (hasKey && workspaceState.lastGoodCatSummary) {
            renderCatAccountSummary(null, {
                staleError: getErrorMessage(error) || '刷新超时',
            });
            setCatAccountStatus('');
            return workspaceState.catAccountSummary;
        }
        renderCatAccountSummary(null);
        setCatAccountStatus('读取 CAT 账户摘要失败：' + getErrorMessage(error), 'error');
        return null;
    } finally {
        if (seq === workspaceState.catAccountSummarySeq) {
            workspaceState.catAccountSummaryBusy = false;
            syncCatAccountControlsDisabled();
        }
    }
}

export function initCatAccountListeners(): void {
    $('#cat-account-refresh')?.addEventListener('click', () => {
        if (!workspaceState.token || workspaceState.catAccountSummaryBusy) return;
        setCatAccountStatus('');
        void loadCatAccountSummary();
    });
    initCatBindingListeners();
}
