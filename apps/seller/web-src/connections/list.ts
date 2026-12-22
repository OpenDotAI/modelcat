// Source filter tabs, counts, toolbar, more-menu management, cooldown ticker,
// check/test runners, model result badges, and connection list orchestration.

import type {
  CheckSource,
  ConnectionTestResult,
  ConnectionsContext,
  ExtendedConnectionItem,
  ExtendedRequestRecord,
} from './types';
import {
  TOOLBAR_ACTION_META,
  button,
  byId,
  duration,
  formatCompactCooldown,
  getErrorMessage,
  isAntigravity,
  isApiKey,
  isCatPlatform,
  isLocalModelConnection,
  isSubscription,
  node,
  normalizeSource,
} from './helpers';

export function registerList(ctx: ConnectionsContext): void {
  const { dom, state, actions: appActions } = ctx;
  const { list, sources, addConnectionBtn, feedback } = dom;

  function stopCooldownTimer(): void {
    if (state.cooldownTimer) {
      window.clearInterval(state.cooldownTimer);
      state.cooldownTimer = 0;
    }
  }

  function isConnectionsHostVisible(): boolean {
    return (
      !document.hidden &&
      document.documentElement.dataset.windowHidden !== 'true' &&
      !list.closest('[hidden]')
    );
  }

  function tickCooldownBadges(): void {
    const badges = list.querySelectorAll<HTMLElement>('[data-cooldown-until]');
    if (!badges.length) {
      stopCooldownTimer();
      return;
    }
    if (!isConnectionsHostVisible()) {
      stopCooldownTimer();
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    let expiredAny = false;
    let remainingCount = 0;
    for (const badge of badges) {
      const until = Number(badge.dataset.cooldownUntil);
      if (!Number.isFinite(until)) continue;
      const rem = until - nowSec;
      if (rem > 0) {
        badge.textContent = '稍后重试：' + formatCompactCooldown(rem);
        remainingCount++;
      } else {
        badge.textContent = '可重试';
        badge.dataset.state = 'pending';
        delete badge.dataset.cooldownUntil;
        expiredAny = true;
      }
    }
    if (remainingCount === 0) {
      stopCooldownTimer();
    }
    if (expiredAny) void appActions.refreshAsync().catch(() => {});
  }

  function syncCooldownTimer(): void {
    const hasBadges = list.querySelector('[data-cooldown-until]') !== null;
    if (!hasBadges || !isConnectionsHostVisible()) {
      stopCooldownTimer();
      return;
    }
    if (!state.cooldownTimer) {
      state.cooldownTimer = window.setInterval(tickCooldownBadges, 1000);
    }
  }

  const handleVisibilityChange = (): void => {
    if (!isConnectionsHostVisible()) {
      stopCooldownTimer();
    } else {
      tickCooldownBadges();
      syncCooldownTimer();
    }
  };
  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('modelcat-visibility', handleVisibilityChange);

  function getLocalSourceTabLabel(): HTMLLabelElement | null {
    const localInput = sources.querySelector<HTMLInputElement>('input[value="local"]');
    return localInput ? localInput.closest('label') : null;
  }

  function showSource(next: string, focus = false): void {
    let normalized = normalizeSource(next);
    if (
      normalized === 'local' &&
      state.connections.filter(isLocalModelConnection).length === 0
    ) {
      normalized = 'all';
    }
    const option = sources.querySelector<HTMLInputElement>('input[value="' + normalized + '"]');
    if (option) option.checked = true;
    if (state.source !== normalized) {
      state.source = normalized;
      renderConnections();
    }
    if (focus && option) option.focus();
  }

  sources.addEventListener('change', (event: Event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      showSource(target.value, false);
    }
  });

  function setModelList(btn: HTMLButtonElement, open: boolean): void {
    const controlsId = btn.getAttribute('aria-controls');
    if (!controlsId) return;
    const panel = document.getElementById(controlsId);
    if (!panel) return;
    const row = btn.closest<HTMLElement>('.connection-row');
    btn.setAttribute('aria-expanded', String(open));
    const modelBtn = row?.querySelector<HTMLButtonElement>('.connection-models-btn');
    if (modelBtn) modelBtn.setAttribute('aria-expanded', String(open));
    if (!open) {
      const rowId = row?.dataset.id;
      if (rowId) state.expandedModelQueries.delete(rowId);
      const searchInput = panel.querySelector<HTMLInputElement>('.connection-expanded-search');
      if (searchInput && searchInput.value !== '') {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
      }
    }
    panel.hidden = !open;
    panel.inert = !open;
  }

  function getMoreMenuElements(connectionId: string): {
    row: HTMLElement | null;
    btn: HTMLButtonElement | null;
    menu: HTMLDivElement | null;
  } {
    if (!connectionId) return { row: null, btn: null, menu: null };
    const row = list.querySelector<HTMLElement>(
      `.connection-row[data-id="${CSS.escape(connectionId)}"]`
    );
    if (!row) return { row: null, btn: null, menu: null };
    return {
      row,
      btn: row.querySelector<HTMLButtonElement>('.connection-more-btn'),
      menu: row.querySelector<HTMLDivElement>('.connection-more-menu'),
    };
  }

  function closeAllMoreMenus(restoreFocus = false): void {
    const prevId = state.openMoreMenuId;
    state.openMoreMenuId = '';
    let triggerToFocus: HTMLButtonElement | null = null;
    for (const rowEl of list.querySelectorAll<HTMLElement>(
      '.connection-row[data-menu-open="true"]'
    )) {
      delete rowEl.dataset.menuOpen;
      const btn = rowEl.querySelector<HTMLButtonElement>('.connection-more-btn');
      const menu = rowEl.querySelector<HTMLDivElement>('.connection-more-menu');
      if (btn) {
        btn.setAttribute('aria-expanded', 'false');
        if (restoreFocus && prevId && rowEl.dataset.id === prevId) {
          triggerToFocus = btn;
        }
      }
      if (menu) {
        menu.hidden = true;
        delete menu.dataset.placement;
      }
    }
    if (restoreFocus && triggerToFocus?.isConnected) {
      triggerToFocus.focus({ preventScroll: true });
    }
  }

  function openMoreMenu(
    connectionId: string,
    row: HTMLElement,
    btn: HTMLButtonElement,
    menu: HTMLDivElement,
    focusTarget: 'none' | 'first' | 'last' = 'none'
  ): void {
    if (state.openMoreMenuId && state.openMoreMenuId !== connectionId) {
      closeAllMoreMenus(false);
    }
    state.openMoreMenuId = connectionId;
    row.dataset.menuOpen = 'true';
    btn.setAttribute('aria-expanded', 'true');
    delete menu.dataset.placement;
    menu.hidden = false;

    const btnRect = btn.getBoundingClientRect();
    const menuHeight = menu.getBoundingClientRect().height || menu.offsetHeight || 168;
    if (
      btnRect.bottom + menuHeight + 12 > window.innerHeight &&
      btnRect.top > window.innerHeight - btnRect.bottom
    ) {
      menu.dataset.placement = 'top';
    }

    if (focusTarget !== 'none') {
      const enabledItems = Array.from(
        menu.querySelectorAll<HTMLButtonElement>('.connection-more-item:not(:disabled)')
      );
      const targetItem =
        focusTarget === 'last' ? enabledItems[enabledItems.length - 1] : enabledItems[0];
      targetItem?.focus({ preventScroll: true });
    }
  }

  document.addEventListener('pointerdown', (event: PointerEvent) => {
    if (!state.openMoreMenuId) return;
    const target = event.target;
    if (target instanceof Node) {
      const { row } = getMoreMenuElements(state.openMoreMenuId);
      const wrap = row?.querySelector('.connection-more-wrap');
      if (wrap?.contains(target)) return;
    }
    closeAllMoreMenus(false);
  });

  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!state.openMoreMenuId) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAllMoreMenus(true);
    }
  });

  window.addEventListener('resize', () => {
    if (state.openMoreMenuId) closeAllMoreMenus(false);
  });

  function updateModelResults(): void {
    const byConnection = new Map<string, Map<string, ExtendedRequestRecord>>();
    for (const record of state.latest) {
      if (!record.source_id || !record.status || !record.model) continue;
      let modelMap = byConnection.get(record.source_id);
      if (!modelMap) {
        modelMap = new Map<string, ExtendedRequestRecord>();
        byConnection.set(record.source_id, modelMap);
      }
      modelMap.set(record.model, record);
    }
    for (const cell of list.querySelectorAll<HTMLElement>('[data-model-result]')) {
      const rowId = cell.closest<HTMLElement>('.connection-row')?.dataset.id;
      const modelName = cell.dataset.modelResult;
      const record =
        rowId && modelName ? byConnection.get(rowId)?.get(modelName) : undefined;
      const phase = record?.status;
      const detail = phase === 'ok' ? '成功' : phase === 'cancelled' ? '已取消' : '失败';
      const value = phase
        ? '最近 ' + detail + (record?.duration_ms == null ? '' : ' ' + duration(record.duration_ms))
        : '暂无调用';
      if (cell.textContent !== value) cell.textContent = value;
    }
  }

  async function runConnectionCheck(
    target: ExtendedConnectionItem,
    control: HTMLButtonElement,
    checkSource: CheckSource = 'check'
  ): Promise<void> {
    if (!state.api || state.checking.has(target.id) || state.testingConnections.has(target.id)) return;
    await appActions.run(control, feedback, async () => {
      if (!state.api) return;
      const current = state.connections.find((item) => item.id === target.id) ?? target;
      state.checking.set(current.id, checkSource);
      renderConnections();
      try {
        await state.api('/api/connections/' + current.id + '/check', {});
        if (isCatPlatform(current)) {
          state.catLastRefreshAt.set(current.id, Date.now());
        }
        if (isCatPlatform(current) && current.enabled !== false) {
          void appActions.ensureCatAccountSummary(current.id, true);
        }
        await appActions.refreshAsync();
        const refreshed = state.connections.find((item) => item.id === current.id) ?? current;
        appActions.confirmChange(
          refreshed.label +
            (isAntigravity(refreshed) ? ' 额度与模型已刷新' : ' 模型列表已刷新')
        );
      } finally {
        state.checking.delete(current.id);
        renderConnections();
      }
    });
  }

  async function runConnectionTest(
    connection: ExtendedConnectionItem,
    control: HTMLButtonElement
  ): Promise<void> {
    if (!state.api || state.testingConnections.has(connection.id) || state.checking.has(connection.id)) {
      return;
    }
    state.testingConnections.add(connection.id);
    renderConnections();
    try {
      const result = await state.api<ConnectionTestResult>(
        '/api/connections/' + connection.id + '/test',
        {}
      );
      state.testResults.set(connection.id, { result, at: Date.now() });
      if (result.ok) {
        appActions.confirmChange(
          connection.label +
            ' 测试通过' +
            (result.ttft_ms != null ? '（首字延迟 ' + duration(result.ttft_ms) + '）' : '')
        );
      }
      if (isCatPlatform(connection) && connection.enabled !== false) {
        void appActions.ensureCatAccountSummary(connection.id, true);
      }
    } catch (error) {
      state.testResults.set(connection.id, { error: getErrorMessage(error), at: Date.now() });
    } finally {
      state.testingConnections.delete(connection.id);
      renderConnections();
      void appActions.refreshAsync().catch(() => {});
      if (control?.isConnected) control.focus({ preventScroll: true });
    }
  }

  function updateToolbarAction(): void {
    if (!addConnectionBtn) return;
    const meta = TOOLBAR_ACTION_META[state.source] || TOOLBAR_ACTION_META.all;
    addConnectionBtn.textContent = meta.label;
    window.modelcatVisuals?.setIcon(addConnectionBtn, meta.icon);
  }

  function updateFilterCounts(): void {
    const catCount = state.connections.filter(isCatPlatform).length;
    const subscriptionCount = state.connections.filter(isSubscription).length;
    const apiKeyCount = state.connections.filter(isApiKey).length;
    const localCount = state.connections.filter(isLocalModelConnection).length;
    const allEl = byId('filter-count-all');
    const catEl = byId('filter-count-cat_platform');
    const subscriptionEl = byId('filter-count-subscription');
    const apiKeyEl = byId('filter-count-api_key');
    const localEl = byId('filter-count-local');
    if (allEl) allEl.textContent = String(state.connections.length);
    if (catEl) catEl.textContent = String(catCount);
    if (subscriptionEl) subscriptionEl.textContent = String(subscriptionCount);
    if (apiKeyEl) apiKeyEl.textContent = String(apiKeyCount);
    if (localEl) localEl.textContent = String(localCount);

    const localTab = getLocalSourceTabLabel();
    if (localTab) {
      localTab.hidden = localCount === 0;
    }
    if (localCount === 0 && state.source === 'local') {
      state.source = 'all';
      const allRadio = sources.querySelector<HTMLInputElement>('input[value="all"]');
      if (allRadio) allRadio.checked = true;
    }
  }

  function filterConnectionsForSource(items: ExtendedConnectionItem[]): ExtendedConnectionItem[] {
    return state.source === 'all'
      ? items
      : state.source === 'cat_platform'
        ? items.filter(isCatPlatform)
        : state.source === 'subscription'
          ? items.filter(isSubscription)
          : state.source === 'api_key'
            ? items.filter(isApiKey)
            : items.filter(isLocalModelConnection);
  }

  function renderConnections(): void {
    state.openMoreMenuId = '';
    updateFilterCounts();
    updateToolbarAction();
    const visible = filterConnectionsForSource(state.connections);
    const source = state.source;

    if (!visible.length) {
      const card = document.createElement('div');
      card.id = 'connections-empty';
      card.className = 'connection-empty-card';
      const title = node(
        'h3',
        source === 'cat_platform'
          ? '暂无 CAT 平台来源'
          : source === 'subscription'
            ? '暂无订阅账号'
            : source === 'api_key'
              ? '尚未添加 API Key'
              : source === 'local'
                ? '暂无本地模型'
                : '尚未添加模型来源'
      );
      const desc = node(
        'p',
        source === 'cat_platform'
          ? '添加 CAT API Key 即可查看可用模型。'
          : source === 'subscription'
            ? '登录 Codex、Claude 或 Antigravity 账号。'
            : source === 'api_key'
              ? '添加官方 API Key 或兼容接口。'
              : source === 'local'
                ? '从本机或局域网读取模型。'
                : '添加来源后，即可在启动器中选择模型。'
      );
      if (source === 'all') {
        const actions = document.createElement('div');
        actions.className = 'controls';
        const catBtn = button('CAT 平台', () => appActions.openAdd('cat_platform', catBtn), 'gateway');
        const oauthBtn = button('订阅账号', () => appActions.openTypePicker(oauthBtn, 'oauth'), 'shield');
        const apiKeyBtn = button('API Key', () => appActions.openTypePicker(apiKeyBtn, 'api_key'), 'key');
        const ollamaBtn = button('本地模型', () => appActions.openAdd('ollama', ollamaBtn), 'chip');
        actions.append(catBtn, oauthBtn, apiKeyBtn, ollamaBtn);
        card.append(title, desc, actions);
      } else {
        card.append(title, desc);
      }
      list.replaceChildren(card);
      return;
    }

    const rows = document.createDocumentFragment();
    for (const connection of visible) {
      rows.append(appActions.renderConnectionCard(connection));
    }

    list.replaceChildren(rows);
    updateModelResults();
    syncCooldownTimer();
  }

  appActions.stopCooldownTimer = stopCooldownTimer;
  appActions.isConnectionsHostVisible = isConnectionsHostVisible;
  appActions.tickCooldownBadges = tickCooldownBadges;
  appActions.syncCooldownTimer = syncCooldownTimer;
  appActions.showSource = showSource;
  appActions.setModelList = setModelList;
  appActions.closeAllMoreMenus = closeAllMoreMenus;
  appActions.openMoreMenu = openMoreMenu;
  appActions.updateModelResults = updateModelResults;
  appActions.runConnectionCheck = runConnectionCheck;
  appActions.runConnectionTest = runConnectionTest;
  appActions.updateToolbarAction = updateToolbarAction;
  appActions.updateFilterCounts = updateFilterCounts;
  appActions.filterConnectionsForSource = filterConnectionsForSource;
  appActions.renderConnections = renderConnections;
}
