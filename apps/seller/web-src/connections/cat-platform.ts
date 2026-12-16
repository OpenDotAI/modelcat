// CAT platform auto-refresh, account summary pills, and relay cache invalidation.

import type {
  CatAccountSummary,
  ConnectionsContext,
  ExtendedConnectionItem,
} from './types';
import {
  CAT_AUTO_REFRESH_COOLDOWN_MS,
  CAT_SUMMARY_ERROR_BACKOFF_MS,
  CAT_SUMMARY_TTL_MS,
  DEFAULT_CAT_GATEWAY_URL,
  catConnectionSignature,
  formatCatBalanceAmount,
  isCatPlatform,
  node,
  resolveEffectiveCatBalance,
  safeHttpOrigin,
} from './helpers';

export function registerCatPlatform(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const { list, wizard, egressModeSelect } = dom;

  async function autoRefreshCatPlatformConnectionsInternal({
    force = false,
  }: { force?: boolean; silent?: boolean } = {}): Promise<boolean> {
    if (!state.api) return false;
    if (!state.hasSyncedConnections) {
      state.pendingAutoRefreshOnSync = true;
      return false;
    }
    const targets = state.connections.filter((conn) => isCatPlatform(conn) && conn.enabled !== false);
    if (!targets.length) return false;

    const now = Date.now();
    let anyChanged = false;
    const tasks: Array<Promise<void>> = [];

    for (const conn of targets) {
      if (state.checking.has(conn.id) || state.catAutoRefreshing.has(conn.id)) continue;
      const lastAt = state.catLastRefreshAt.get(conn.id) || 0;
      if (!force && lastAt && now - lastAt < CAT_AUTO_REFRESH_COOLDOWN_MS) continue;

      const prevSig = catConnectionSignature(conn);
      state.catAutoRefreshing.add(conn.id);
      const client = state.api;
      tasks.push(
        (async () => {
          try {
            const timeoutSignal =
              typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
                ? AbortSignal.timeout(10_000)
                : undefined;
            const updated = await client<ExtendedConnectionItem>(
              '/api/connections/' + conn.id + '/refresh',
              {},
              timeoutSignal
            );
            if (updated && catConnectionSignature(updated) !== prevSig) {
              anyChanged = true;
            }
          } catch {
            // Silent background refresh: never spam error toasts on transient offline/network errors.
          } finally {
            state.catLastRefreshAt.set(conn.id, Date.now());
            state.catAutoRefreshing.delete(conn.id);
          }
        })()
      );
    }

    if (!tasks.length) return false;
    await Promise.all(tasks);

    if (anyChanged) {
      try {
        await actions.refreshAsync();
      } catch {
        // Ignore transient refresh failure.
      }
      try {
        window.modelcatLauncher?.refresh?.();
      } catch {
        // Ignore launcher refresh errors when inactive.
      }
    }
    return anyChanged;
  }

  async function autoRefreshCatPlatformConnections(
    opts?: { force?: boolean; silent?: boolean }
  ): Promise<boolean> {
    return autoRefreshCatPlatformConnectionsInternal(opts);
  }

  function resolveCatPortalBase(rawBase = ''): string {
    return safeHttpOrigin(
      rawBase || state.catRelayConfig?.effective_gateway_url || state.catRelayConfig?.gateway_url,
      DEFAULT_CAT_GATEWAY_URL
    );
  }

  function populateCatSummaryPills(
    container: HTMLElement | null,
    summary: CatAccountSummary | null | undefined
  ): void {
    if (!container) return;
    container.replaceChildren();
    if (!summary || !summary.configured) return;

    const connId = container.dataset.catSummaryId || '';
    const conn = connId ? state.connections.find((c) => c.id === connId) : null;
    const gatewayBase = resolveCatPortalBase(summary.gateway_url || conn?.base || '');

    if (summary.balance_ok) {
      const balanceUsd =
        typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
          ? summary.balance_usd
          : null;
      const remainingUsd =
        typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
          ? summary.remaining_usd
          : null;
      const eff = resolveEffectiveCatBalance(summary);
      const currency = String(summary.currency || 'USD').trim() || 'USD';
      if (eff !== null) {
        const pill = node('span', '余额 ' + formatCatBalanceAmount(eff, currency, false));
        pill.className = 'cat-summary-pill';
        pill.dataset.kind = 'balance';
        pill.title =
          balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 0.005
            ? 'CAT 可用额度：' +
              formatCatBalanceAmount(eff, currency, true) +
              '（账户余额 ' +
              formatCatBalanceAmount(balanceUsd, currency, true) +
              '，当前 CAT API Key 限额 ' +
              formatCatBalanceAmount(remainingUsd, currency, true) +
              '）'
            : 'CAT 账户可用余额：' + formatCatBalanceAmount(eff, currency, true);
        container.append(pill);
      } else if (summary.unlimited) {
        const pill = node('span', '不限额');
        pill.className = 'cat-summary-pill';
        pill.dataset.kind = 'balance';
        pill.title = 'CAT 账户当前不限额';
        container.append(pill);
      }
    }

    if (summary.preferences_ok && typeof summary.allow_paid_fallback === 'boolean') {
      const allowPaid = summary.allow_paid_fallback;
      const pill = node('span', allowPaid ? '按量计费' : '仅自有模型');
      pill.className = 'cat-summary-pill';
      pill.dataset.kind = allowPaid ? 'fallback-paid' : 'fallback-safe';
      pill.title = allowPaid
        ? 'CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）'
        : '仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）';
      container.append(pill);
      if (!allowPaid) {
        const optinLink = document.createElement('a');
        optinLink.className = 'cat-summary-link';
        optinLink.href = gatewayBase + '/market?view=account&tab=profile';
        optinLink.target = '_blank';
        optinLink.rel = 'noopener noreferrer';
        optinLink.textContent = '开启按量计费 ↗';
        optinLink.title = '前往 CAT 控制台「个人中心 → 个人信息」开启按量计费';
        optinLink.addEventListener('click', (event) => event.stopPropagation());
        container.append(optinLink);
      }
    }
  }

  function clearRenderedCatSummaryPills(connectionId = ''): void {
    const selector = connectionId
      ? '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]'
      : '.cat-summary-pills';
    for (const el of list.querySelectorAll<HTMLElement>(selector)) {
      el.replaceChildren();
    }
  }

  function updateRenderedCatSummaryPills(connectionId: string): void {
    const entry = state.catAccountSummaries.get(connectionId);
    const selector =
      '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]';
    for (const el of list.querySelectorAll<HTMLElement>(selector)) {
      populateCatSummaryPills(el, entry?.data || null);
    }
  }

  async function ensureCatAccountSummary(
    connectionId: string,
    force = false
  ): Promise<CatAccountSummary | null> {
    if (!state.api || !connectionId) return null;
    const conn = state.connections.find((c) => c.id === connectionId);
    if (conn && conn.enabled === false) {
      state.catAccountSummaries.delete(connectionId);
      clearRenderedCatSummaryPills(connectionId);
      return null;
    }
    const prev = state.catAccountSummaries.get(connectionId);
    if (!force && prev && (prev.pending || Date.now() < prev.expiresAt)) {
      return prev.data || null;
    }
    const seq = ++state.catSummarySeq;
    state.catAccountSummaries.set(connectionId, {
      data: force ? null : prev?.data || null,
      expiresAt: prev?.expiresAt || 0,
      pending: true,
      seq,
    });
    if (force) clearRenderedCatSummaryPills(connectionId);
    try {
      const data = await state.api<CatAccountSummary>(
        '/api/cat-platform/account-summary?connection_id=' + encodeURIComponent(connectionId)
      );
      const cur = state.catAccountSummaries.get(connectionId);
      if (!cur || cur.seq !== seq) return data;
      const latestConn = state.connections.find((c) => c.id === connectionId);
      if (latestConn && latestConn.enabled === false) {
        state.catAccountSummaries.delete(connectionId);
        clearRenderedCatSummaryPills(connectionId);
        return null;
      }
      state.catAccountSummaries.set(connectionId, {
        data,
        expiresAt: Date.now() + CAT_SUMMARY_TTL_MS,
        pending: false,
        seq,
      });
      updateRenderedCatSummaryPills(connectionId);
      if (data?.models_synced) {
        if (latestConn && isCatPlatform(latestConn) && latestConn.cat_key_mode !== 'override') {
          state.catLastRefreshAt.set(connectionId, Date.now());
        }
        void actions.refreshAsync().catch(() => {});
      }
      return data;
    } catch {
      const cur = state.catAccountSummaries.get(connectionId);
      if (cur && cur.seq === seq) {
        state.catAccountSummaries.set(connectionId, {
          data: null,
          expiresAt: Date.now() + CAT_SUMMARY_ERROR_BACKOFF_MS,
          pending: false,
          seq,
        });
        clearRenderedCatSummaryPills(connectionId);
      }
      return null;
    }
  }

  function invalidateCatRelay(): void {
    state.catRelayLoaded = false;
    state.catRelayLoadedAt = 0;
    state.catRelayPrefetched = false;
    state.catRelayPrefetchPromise = null;
    state.catRelayUpgradeOnPrefetch = false;
    state.catSummarySeq++;
    state.catAccountSummaries.clear();
    state.catLastRefreshAt.clear();
    clearRenderedCatSummaryPills();
    for (const conn of state.connections) {
      if (isCatPlatform(conn) && conn.enabled !== false) {
        void ensureCatAccountSummary(conn.id, true);
      }
    }
    if (wizard.open && egressModeSelect.value === 'cat_relay') {
      void actions.loadDrawerCatRelay(true, false);
    }
  }

  actions.autoRefreshCatPlatformConnections = autoRefreshCatPlatformConnections;
  actions.resolveCatPortalBase = resolveCatPortalBase;
  actions.populateCatSummaryPills = populateCatSummaryPills;
  actions.clearRenderedCatSummaryPills = clearRenderedCatSummaryPills;
  actions.updateRenderedCatSummaryPills = updateRenderedCatSummaryPills;
  actions.ensureCatAccountSummary = ensureCatAccountSummary;
  actions.invalidateCatRelay = invalidateCatRelay;
}
