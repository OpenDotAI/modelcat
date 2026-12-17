// Per-connection card builder (header, quota chips, toolbar, more menu, expanded models).

import type {
  ConnectionsContext,
  ExtendedConnectionItem,
  ExtendedConnectionModel,
} from './types';
import {
  DEFAULT_CAT_GATEWAY_URL,
  OFFICIAL_API_PRESETS,
  button,
  displayModelName,
  formatCatModelPriceTag,
  formatCatWireLabel,
  formatHost,
  formatTierBadge,
  formatTimestamp,
  getErrorMessage,
  isAntigravity,
  isCatPlatform,
  isClaudeOauth,
  isCodexOauth,
  isGeminiKey,
  isLocalModelConnection,
  isLoopbackBaseUrl,
  isSubscription,
  matchOfficialApiPreset,
  matchesModelTokens,
  node,
  poolHealthInfo,
  protocolInfo,
  proxyChipInfo,
  requireById,
  resolveProviderBrand,
  safeHttpOrigin,
  summarizeConnectionQuota,
  tokenizeModelQuery,
  visibleConnectionModels,
} from './helpers';

export function registerCard(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const { list, feedback, clientConnectDrawer } = dom;

  const isRedundantKind = (label: string, badge: string): boolean => {
    const a = String(label || '').trim().toLowerCase();
    const b = String(badge || '').trim().toLowerCase();
    if (!a || !b) return true;
    return a === b || a.includes(b);
  };

  const appendMeta = (
    container: HTMLElement,
    text: string,
    opts: { mono?: boolean; strict?: boolean; title?: string } = {}
  ): HTMLSpanElement | null => {
    if (!text) return null;
    const el = node('span', text);
    el.className = 'connection-meta-item';
    if (opts.mono) el.dataset.mono = 'true';
    if (opts.strict) el.dataset.lock = 'strict';
    if (opts.title) el.title = opts.title;
    container.append(el);
    return el;
  };

  function renderConnectionCard(connection: ExtendedConnectionItem): HTMLElement {
    const proto = protocolInfo(connection);
    const ph = poolHealthInfo(connection);
    const checkSource = state.checking.get(connection.id);
    const isChecking = checkSource !== undefined;
    const isQuotaRefreshing = checkSource === 'quota';
    const isFullChecking = checkSource === 'check';
    const isTesting = state.testingConnections.has(connection.id);
    const showCheckingBadge = isFullChecking || isTesting;
    const connectionId = connection.id;
    const latestConnection = (): ExtendedConnectionItem =>
      state.connections.find((item) => item.id === connectionId) ?? connection;

    const row = document.createElement('article');
    row.className = 'connection-row';
    row.dataset.id = connection.id;
    if (connection.enabled === false) {
      row.dataset.disabled = 'true';
    }

    const header = document.createElement('div');
    header.className = 'connection-head';

    const main = document.createElement('div');
    main.className = 'connection-main';

    const brand = resolveProviderBrand(connection);
    const leading = document.createElement('div');
    leading.className = 'connection-leading';

    const providerMark = document.createElement('span');
    providerMark.className = 'connection-provider-mark';
    providerMark.dataset.provider = brand.key;
    providerMark.setAttribute('aria-hidden', 'true');
    window.modelcatVisuals?.setIcon(providerMark, brand.glyph);

    const dot = document.createElement('span');
    dot.className = 'status-dot';
    dot.dataset.state = showCheckingBadge ? 'pending' : ph.state;
    providerMark.append(dot);

    const summary = node('button', '');
    summary.type = 'button';
    summary.className = 'connection-heading';

    const identity = document.createElement('span');
    identity.className = 'connection-identity';

    const caption = document.createElement('span');
    caption.className = 'connection-caption';

    const health = node('span', showCheckingBadge ? '检测中…' : ph.label);
    health.className = 'connection-health';
    health.dataset.state = showCheckingBadge ? 'pending' : ph.state;
    if (ph.cooldownUntil && !showCheckingBadge) {
      health.dataset.cooldownUntil = String(ph.cooldownUntil);
      health.title = '可重试时间：' + formatTimestamp(ph.cooldownUntil);
    }

    caption.append(node('strong', connection.label));
    if (!isRedundantKind(connection.label, proto.badge)) {
      const kindText = node('span', proto.badge);
      kindText.className = 'connection-kind';
      caption.append(kindText);
    }
    const tierBadge = formatTierBadge(connection);
    if (tierBadge) {
      const tierEl = node('span', tierBadge.text);
      tierEl.className = 'connection-tier-badge';
      tierEl.dataset.tone = tierBadge.tone;
      tierEl.title = tierBadge.title;
      caption.append(tierEl);
    }
    caption.append(health);

    // Clean muted metadata line separated by crisp vertical hairlines
    const metaRow = document.createElement('div');
    metaRow.className = 'connection-meta-line';

    if (isCatPlatform(connection)) {
      const host = formatHost(connection.base);
      const defaultCatHost = formatHost(DEFAULT_CAT_GATEWAY_URL).toLowerCase();
      const isCustomCatHost = Boolean(host) && host.toLowerCase() !== defaultCatHost;
      const keyTooltip =
        connection.cat_key_mode === 'override'
          ? '独立 CAT API Key' + (connection.cat_key_masked ? ' ' + connection.cat_key_masked : '')
          : '使用全局 CAT API Key' + (connection.cat_key_masked ? ' ' + connection.cat_key_masked : '');
      if (isCustomCatHost) appendMeta(metaRow, host, { mono: true, title: keyTooltip });
      if (connection.cat_key_mode === 'override') {
        appendMeta(metaRow, '独立 CAT API Key', { title: keyTooltip });
      }
      const summaryPills = document.createElement('span');
      summaryPills.className = 'cat-summary-pills';
      summaryPills.dataset.catSummaryId = connection.id;
      summaryPills.title = keyTooltip;
      if (connection.enabled === false) {
        state.catAccountSummaries.delete(connection.id);
      } else {
        actions.populateCatSummaryPills(
          summaryPills,
          state.catAccountSummaries.get(connection.id)?.data
        );
        void actions.ensureCatAccountSummary(connection.id, false);
      }
      metaRow.append(summaryPills);
    } else if (isAntigravity(connection)) {
      if (connection.antigravity_meta?.email) {
        appendMeta(metaRow, connection.antigravity_meta.email);
      }
    } else if (isClaudeOauth(connection)) {
      if (connection.claude_meta?.email) {
        appendMeta(metaRow, connection.claude_meta.email);
      }
    } else if (isCodexOauth(connection)) {
      if (connection.account_email) {
        appendMeta(metaRow, connection.account_email);
      }
    } else {
      const officialPreset = matchOfficialApiPreset(connection.base, connection.protocol);
      const isOfficial = isGeminiKey(connection) || Boolean(officialPreset);
      const host =
        formatHost(connection.base) ||
        (officialPreset
          ? formatHost(officialPreset.base)
          : isGeminiKey(connection)
            ? formatHost(OFFICIAL_API_PRESETS.gemini.base)
            : '');
      if (isOfficial) {
        appendMeta(metaRow, '官方端点', host ? { title: host } : {});
      } else if (host) {
        appendMeta(metaRow, host, { mono: true });
      }
    }

    if (
      !isLocalModelConnection(connection) &&
      !isCatPlatform(connection) &&
      !isLoopbackBaseUrl(connection.base)
    ) {
      const proxy = proxyChipInfo(connection.network_policy);
      appendMeta(metaRow, proxy.text, { strict: proxy.strict });
    }

    const displayModels = visibleConnectionModels(connection);
    const modelCount = isCatPlatform(connection)
      ? displayModels.length
      : connection.models?.length || 0;
    const modelCountLabel = modelCount + ' 个模型';

    const quotaChips = summarizeConnectionQuota(connection);
    let quotaRow: HTMLDivElement | null = null;
    if (quotaChips.length > 0) {
      quotaRow = document.createElement('div');
      quotaRow.className = 'connection-quota-row';
      for (const chip of quotaChips) {
        const item = document.createElement('span');
        item.className = 'connection-quota-chip';
        item.dataset.quotaId = chip.id;
        item.dataset.tone = chip.tone;
        item.dataset.tooltip = chip.tooltip;
        item.tabIndex = 0;
        item.setAttribute('aria-label', chip.tooltip);

        const labelEl = node('span', chip.label);
        labelEl.className = 'connection-quota-label';

        const track = document.createElement('span');
        track.className = 'connection-quota-track';
        track.setAttribute('aria-hidden', 'true');
        const fill = document.createElement('span');
        fill.className = 'connection-quota-fill';
        fill.style.width = chip.pct + '%';
        track.append(fill);

        const valEl = node('span', chip.valueText);
        valEl.className = 'connection-quota-value';

        item.append(labelEl, track, valEl);
        if (chip.compactResetLabel) {
          const resetEl = node('span', chip.compactResetLabel);
          resetEl.className = 'connection-quota-reset';
          item.append(resetEl);
        }
        quotaRow.append(item);
      }
      if (isAntigravity(connection)) {
        const refreshBtn = document.createElement('button');
        refreshBtn.type = 'button';
        refreshBtn.className = 'connection-quota-refresh';
        refreshBtn.dataset.icon = 'refresh';
        refreshBtn.setAttribute('aria-label', '刷新额度与模型');
        refreshBtn.dataset.tooltip = '刷新额度与模型';
        if (isQuotaRefreshing) {
          refreshBtn.disabled = true;
          refreshBtn.dataset.spinning = 'true';
        }
        window.modelcatVisuals?.setIcon(refreshBtn, 'refresh');
        refreshBtn.addEventListener('click', (event: MouseEvent) => {
          event.stopPropagation();
          if (
            refreshBtn.disabled ||
            state.checking.has(connectionId) ||
            state.testingConnections.has(connectionId)
          ) {
            return;
          }
          actions.closeAllMoreMenus(false);
          void actions.runConnectionCheck(latestConnection(), refreshBtn, 'quota');
        });
        quotaRow.append(refreshBtn);
      }
    }

    const panel = document.createElement('div');
    panel.className = 'connection-reveal';
    panel.id = 'connection-models-' + connection.id;
    panel.hidden = state.openModelList !== connection.id;
    panel.inert = panel.hidden;
    summary.setAttribute('aria-controls', panel.id);
    summary.setAttribute('aria-expanded', String(!panel.hidden));
    summary.onclick = () => {
      const open = summary.getAttribute('aria-expanded') !== 'true';
      const prev = actions.rowSummary(state.openModelList);
      if (prev && prev !== summary) actions.setModelList(prev, false);
      state.openModelList = open ? connection.id : '';
      actions.setModelList(summary, open);
    };

    const modelBtn = node('button', '');
    modelBtn.type = 'button';
    modelBtn.className = 'connection-models-btn';
    modelBtn.setAttribute('aria-controls', panel.id);
    modelBtn.setAttribute('aria-expanded', String(!panel.hidden));
    const countSpan = node('span', modelCountLabel);
    countSpan.className = 'connection-models-count';
    const caretSpan = node('span', '▾');
    caretSpan.className = 'connection-models-caret';
    caretSpan.setAttribute('aria-hidden', 'true');
    modelBtn.append(countSpan, caretSpan);
    modelBtn.onclick = () => summary.click();

    identity.append(caption);
    summary.append(identity);
    const titleRow = document.createElement('div');
    titleRow.className = 'connection-title-row';
    titleRow.append(summary, modelBtn);
    main.append(titleRow, metaRow);
    if (quotaRow) main.append(quotaRow);
    leading.append(providerMark, main);

    const toolbar = document.createElement('div');
    toolbar.className = 'connection-toolbar';

    if (!isCatPlatform(connection)) {
      const bridgeEligible = connection.private_bridge_eligible !== false;
      const bridgeBtn = button(
        '',
        () => {
          if (state.pendingBridgeToggleIds.has(connectionId)) return;
          void (async () => {
            state.pendingBridgeToggleIds.add(connectionId);
            bridgeBtn.dataset.busy = 'true';
            bridgeBtn.setAttribute('aria-busy', 'true');
            feedback.textContent = '';
            try {
              if (!state.api?.put) throw new Error('当前客户端不支持远程访问切换');
              const current = latestConnection();
              const currentEligible = current.private_bridge_eligible !== false;
              const currentOn = Boolean(current.private_bridge_enabled) && currentEligible;
              const nextEnabled = !currentOn;
              await state.api.put('/api/connections/' + current.id + '/private-bridge', {
                enabled: nextEnabled,
              });
              current.private_bridge_enabled = nextEnabled;
              const liveRow = list.querySelector<HTMLElement>(
                `.connection-row[data-id="${CSS.escape(connectionId)}"]`
              );
              const liveBtn =
                liveRow?.querySelector<HTMLButtonElement>('.private-bridge-toggle') ?? bridgeBtn;
              actions.syncBridgeToggleDom(liveBtn, nextEnabled, currentEligible, current);
              state.signature = JSON.stringify([state.oauthMarketAllowed, state.connections]);
              if (clientConnectDrawer.open) actions.renderClientConnectDrawer();
              await actions.refreshAsync();
              state.onCatRelayConfigChangedCb?.({ kind: 'bridge' });
              actions.confirmChange(
                nextEnabled
                  ? state.remoteAccessActive === false
                    ? current.label + ' 已保存映射，请先开启远程访问'
                    : current.label + ' 已映射到你的 CAT 账号'
                  : current.label + ' 已取消映射'
              );
            } catch (error) {
              feedback.textContent = getErrorMessage(error);
              feedback.hidden = false;
            } finally {
              state.pendingBridgeToggleIds.delete(connectionId);
              const liveBtn =
                list.querySelector<HTMLButtonElement>(
                  `.connection-row[data-id="${CSS.escape(connectionId)}"] .private-bridge-toggle`
                ) ?? bridgeBtn;
              delete liveBtn.dataset.busy;
              liveBtn.removeAttribute('aria-busy');
            }
          })();
        },
        'link'
      );
      bridgeBtn.className = 'private-bridge-toggle';
      if (state.pendingBridgeToggleIds.has(connectionId)) {
        bridgeBtn.dataset.busy = 'true';
        bridgeBtn.setAttribute('aria-busy', 'true');
      }
      actions.syncBridgeToggleDom(
        bridgeBtn,
        Boolean(connection.private_bridge_enabled),
        bridgeEligible,
        connection
      );
      toolbar.append(bridgeBtn);
    }

    const testBtn = button(isTesting ? '测试中…' : '测试连接', () => {
      if (state.checking.has(connectionId) || state.testingConnections.has(connectionId)) return;
      void actions.runConnectionTest(latestConnection(), testBtn);
    });
    testBtn.disabled = isTesting;
    testBtn.className = 'connection-test-btn';

    const moreWrap = document.createElement('div');
    moreWrap.className = 'connection-more-wrap';

    const moreMenuId = 'connection-more-menu-' + connectionId;
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'quiet-button icon-action connection-more-btn';
    moreBtn.dataset.icon = 'more';
    moreBtn.setAttribute('aria-haspopup', 'menu');
    moreBtn.setAttribute('aria-expanded', 'false');
    moreBtn.setAttribute('aria-controls', moreMenuId);
    moreBtn.setAttribute('aria-label', '更多操作');
    moreBtn.dataset.tooltip = '更多操作';
    moreBtn.dataset.tooltipAlign = 'end';
    window.modelcatVisuals?.setIcon(moreBtn, 'more');

    const moreMenu = document.createElement('div');
    moreMenu.className = 'connection-more-menu';
    moreMenu.id = moreMenuId;
    moreMenu.setAttribute('role', 'menu');
    moreMenu.setAttribute('aria-label', connection.label + ' 更多操作');
    moreMenu.hidden = true;

    const createMoreItem = (
      label: string,
      iconName: string,
      onSelect: (itemBtn: HTMLButtonElement) => void,
      opts: { danger?: boolean; disabled?: boolean } = {}
    ): HTMLButtonElement => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'connection-more-item';
      item.setAttribute('role', 'menuitem');
      if (opts.danger) item.dataset.tone = 'danger';
      if (opts.disabled) item.disabled = true;
      const textEl = node('span', label);
      textEl.className = 'connection-more-item-label';
      item.append(textEl);
      window.modelcatVisuals?.setIcon(item, iconName);
      item.addEventListener('click', () => {
        if (item.disabled) return;
        actions.closeAllMoreMenus(false);
        onSelect(item);
      });
      return item;
    };

    const editItem = createMoreItem('编辑', 'edit', () => {
      actions.openForm(latestConnection(), moreBtn);
    });

    const checkItemLabel = isChecking
      ? '刷新中…'
      : isSubscription(connection)
        ? '刷新模型与额度'
        : '刷新模型列表';
    const checkItem = createMoreItem(
      checkItemLabel,
      'refresh',
      (itemBtn) => void actions.runConnectionCheck(latestConnection(), itemBtn, 'check'),
      { disabled: isChecking || isTesting }
    );

    moreMenu.append(editItem, checkItem);

    if (isClaudeOauth(connection)) {
      const reauthItem = createMoreItem('重新授权', 'key', () => {
        actions.openForm(latestConnection(), moreBtn);
        if (!state.claudeAttempt) void actions.authorizeClaude(true);
      });
      moreMenu.append(reauthItem);
    } else if (connection.oauth) {
      const renewItem = createMoreItem('刷新令牌', 'key', () => {
        void actions.run(moreBtn, feedback, async () => {
          if (!state.api) return;
          const current = latestConnection();
          await state.api('/api/connections/' + current.id + '/refresh', {});
          await actions.refreshAsync();
          actions.confirmChange(current.label + ' 令牌已刷新');
        });
      });
      moreMenu.append(renewItem);
    }

    const menuSep = document.createElement('div');
    menuSep.className = 'connection-more-sep';
    menuSep.setAttribute('role', 'separator');

    const removeItem = createMoreItem(
      '移除来源',
      'trash',
      () => {
        const current = latestConnection();
        const dialog = requireById<HTMLDialogElement>('remove-connection');
        requireById('remove-description').textContent =
          '将移除「' + current.label + '」及其保存在本机凭据库中的凭据。';
        dialog.returnValue = '';
        dialog.onclose = () => {
          if (dialog.returnValue !== 'remove') return;
          void actions.run(moreBtn, feedback, async () => {
            if (!state.api) return;
            await state.api('/api/connections/' + current.id + '/remove', {});
            state.testResults.delete(current.id);
            state.catSummarySeq++;
            state.catAccountSummaries.delete(current.id);
            state.catLastRefreshAt.delete(current.id);
            state.catAutoRefreshing.delete(current.id);
            actions.clearRenderedCatSummaryPills(current.id);
            await actions.refreshAsync();
            actions.confirmChange('已移除 ' + current.label);
          });
        };
        dialog.showModal();
        dialog.querySelector<HTMLButtonElement>('button[value="cancel"]')?.focus();
      },
      { danger: true }
    );

    moreMenu.append(menuSep, removeItem);

    moreBtn.addEventListener('mousedown', (event: MouseEvent) => {
      if (state.openMoreMenuId === connectionId) {
        event.preventDefault();
      }
    });
    moreBtn.addEventListener('click', (event: MouseEvent) => {
      event.stopPropagation();
      if (state.openMoreMenuId === connectionId) {
        actions.closeAllMoreMenus(false);
      } else {
        actions.openMoreMenu(
          connectionId,
          row,
          moreBtn,
          moreMenu,
          event.detail === 0 ? 'first' : 'none'
        );
      }
    });
    moreBtn.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        actions.openMoreMenu(
          connectionId,
          row,
          moreBtn,
          moreMenu,
          event.key === 'ArrowUp' ? 'last' : 'first'
        );
      }
    });

    moreMenu.addEventListener('keydown', (event: KeyboardEvent) => {
      const items = Array.from(
        moreMenu.querySelectorAll<HTMLButtonElement>('.connection-more-item:not(:disabled)')
      );
      if (!items.length) return;
      const currentIndex = items.indexOf(document.activeElement as HTMLButtonElement);
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        items[(currentIndex + 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        items[(currentIndex - 1 + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        actions.closeAllMoreMenus(true);
      } else if (event.key === 'Tab') {
        actions.closeAllMoreMenus(false);
      }
    });

    moreWrap.append(moreBtn, moreMenu);

    const enableWrap = document.createElement('label');
    enableWrap.className = 'connection-enable-wrap';
    enableWrap.dataset.tooltipAlign = 'end';
    const enableSwitch = document.createElement('input');
    enableSwitch.type = 'checkbox';
    enableSwitch.setAttribute('switch', '');
    enableSwitch.setAttribute('role', 'switch');
    enableSwitch.className = 'connection-enable-switch';
    const isSourceEnabled = connection.enabled !== false;
    const syncEnableSwitchMeta = (enabledNow: boolean): void => {
      const tip = enabledNow
        ? '点击暂停此来源（暂停后不再参与本机路由和远程调用）'
        : '点击恢复启用此来源';
      enableWrap.dataset.tooltip = tip;
      enableSwitch.setAttribute('aria-label', tip);
      enableSwitch.setAttribute('aria-checked', String(enabledNow));
    };
    enableSwitch.checked = isSourceEnabled;
    syncEnableSwitchMeta(isSourceEnabled);
    if (state.pendingEnabledToggleIds.has(connectionId)) {
      enableSwitch.disabled = true;
      enableSwitch.setAttribute('aria-busy', 'true');
    }
    enableSwitch.addEventListener('change', () => {
      if (state.pendingEnabledToggleIds.has(connectionId)) {
        enableSwitch.checked = latestConnection().enabled !== false;
        return;
      }
      const nextEnabled = enableSwitch.checked;
      void (async () => {
        state.pendingEnabledToggleIds.add(connectionId);
        enableSwitch.disabled = true;
        enableSwitch.setAttribute('aria-busy', 'true');
        feedback.textContent = '';
        try {
          if (!state.api?.put) throw new Error('当前客户端不支持切换来源状态');
          const current = latestConnection();
          await state.api.put('/api/connections/' + current.id + '/enabled', {
            enabled: nextEnabled,
          });
          current.enabled = nextEnabled;
          syncEnableSwitchMeta(nextEnabled);
          if (nextEnabled) {
            delete row.dataset.disabled;
          } else {
            row.dataset.disabled = 'true';
          }
          state.signature = JSON.stringify([state.oauthMarketAllowed, state.connections]);
          if (clientConnectDrawer.open) actions.renderClientConnectDrawer();
          await actions.refreshAsync();
          state.onCatRelayConfigChangedCb?.({ kind: 'bridge' });
          actions.confirmChange(
            nextEnabled ? current.label + ' 已恢复启用' : current.label + ' 已暂停使用'
          );
        } catch (error) {
          const reverted = !nextEnabled;
          enableSwitch.checked = reverted;
          syncEnableSwitchMeta(reverted);
          feedback.textContent = getErrorMessage(error);
          feedback.hidden = false;
        } finally {
          state.pendingEnabledToggleIds.delete(connectionId);
          const liveSwitch =
            list.querySelector<HTMLInputElement>(
              `.connection-row[data-id="${CSS.escape(connectionId)}"] .connection-enable-switch`
            ) ?? enableSwitch;
          liveSwitch.disabled = false;
          liveSwitch.removeAttribute('aria-busy');
        }
      })();
    });
    enableWrap.append(enableSwitch);

    toolbar.append(testBtn, moreWrap, enableWrap);

    header.append(leading, toolbar);

    const diagBox = actions.renderDiagnosticsBox(connection);

    const content = document.createElement('div');
    content.className = 'connection-expanded';
    const expandedHead = document.createElement('div');
    expandedHead.className = 'connection-expanded-head';
    const titleGroup = document.createElement('div');
    titleGroup.className = 'connection-expanded-title-group';
    const titleEl = node('h4', '可用模型');
    titleEl.className = 'model-list-title';
    const matchBadge = node('span', '');
    matchBadge.className = 'connection-expanded-match-count';
    matchBadge.hidden = true;
    titleGroup.append(titleEl, matchBadge);
    expandedHead.append(titleGroup);
    content.append(expandedHead);

    const createModelEntry = (model: ExtendedConnectionModel): HTMLLIElement => {
      const entry = document.createElement('li');
      const info = document.createElement('span');
      info.className = 'model-entry';
      const mainGroup = document.createElement('span');
      mainGroup.className = 'model-entry-main';
      const mName = node('span', displayModelName(connection, model));
      mName.className = 'model-entry-name';
      mainGroup.append(mName);
      if (isCatPlatform(connection)) {
        const badges = document.createElement('span');
        badges.className = 'cat-model-badges';
        if (model.online === false) {
          const offlinePill = node('span', '离线');
          offlinePill.className = 'cat-model-badge';
          offlinePill.dataset.kind = 'offline';
          badges.append(offlinePill);
        }
        const priceTag = formatCatModelPriceTag(model);
        const pricePill = node('span', priceTag.text);
        pricePill.className = 'cat-model-badge';
        pricePill.dataset.kind = priceTag.kind;
        badges.append(pricePill);
        if (priceTag.rate) {
          const ratePill = node('span', priceTag.rate);
          ratePill.className = 'cat-model-badge';
          ratePill.dataset.kind = 'rate';
          badges.append(ratePill);
        }
        const wirePill = node('span', formatCatWireLabel(model.wire));
        wirePill.className = 'cat-model-badge';
        wirePill.dataset.kind = 'wire';
        badges.append(wirePill);
        mainGroup.append(badges);
      }
      const mRes = node('small', '');
      mRes.className = 'model-entry-status';
      mRes.dataset.modelResult = model.name;
      info.append(mainGroup, mRes);
      const useModel = button('调试模型', () => actions.openModelTest(model.id, useModel), 'play');
      useModel.className = 'model-try';
      useModel.dataset.model = model.id;
      if (connection.enabled === false) {
        useModel.disabled = true;
        useModel.title = '请先启用此来源';
      }
      entry.append(info, useModel);
      return entry;
    };

    const renderExpandedModelsList = (modelsToRender: ExtendedConnectionModel[]): void => {
      const modelsList = document.createElement('ul');
      modelsList.className = 'connection-models-list';
      const rowEntries: Array<{
        el: HTMLLIElement;
        displayName: string;
        rawId: string;
        rawName: string;
        rawModel: string;
      }> = [];
      for (const model of modelsToRender) {
        const entryEl = createModelEntry(model);
        rowEntries.push({
          el: entryEl,
          displayName: displayModelName(connection, model),
          rawId: model.id || '',
          rawName: model.name || '',
          rawModel: model.model || '',
        });
        modelsList.append(entryEl);
      }

      if (modelsToRender.length > 10) {
        const emptyRow = node('li', '未找到匹配的模型');
        emptyRow.className = 'connection-models-empty';
        emptyRow.hidden = true;
        modelsList.append(emptyRow);

        const searchInput = document.createElement('input');
        searchInput.type = 'search';
        searchInput.className = 'connection-expanded-search';
        searchInput.placeholder = '搜索模型…';
        searchInput.setAttribute('aria-label', '搜索 ' + connection.label + ' 可用模型');
        searchInput.autocomplete = 'off';
        searchInput.autocapitalize = 'none';
        searchInput.setAttribute('autocorrect', 'off');
        searchInput.spellcheck = false;
        searchInput.value =
          state.openModelList === connection.id
            ? state.expandedModelQueries.get(connection.id) || ''
            : '';

        const applyFilter = (): void => {
          const rawQuery = searchInput.value;
          if (rawQuery) state.expandedModelQueries.set(connection.id, rawQuery);
          else state.expandedModelQueries.delete(connection.id);
          const tokens = tokenizeModelQuery(rawQuery);
          let matchedCount = 0;
          for (const item of rowEntries) {
            const matched = matchesModelTokens(
              tokens,
              item.displayName,
              item.rawId,
              item.rawName,
              item.rawModel
            );
            item.el.hidden = !matched;
            if (matched) {
              matchedCount++;
              if (matchedCount === 1) item.el.dataset.firstVisible = 'true';
              else delete item.el.dataset.firstVisible;
            } else {
              delete item.el.dataset.firstVisible;
            }
          }
          if (tokens.length) {
            matchBadge.textContent = '匹配 ' + matchedCount + ' / ' + modelsToRender.length;
            matchBadge.hidden = false;
          } else {
            matchBadge.textContent = '';
            matchBadge.hidden = true;
          }
          emptyRow.hidden = matchedCount > 0;
        };

        searchInput.addEventListener('input', applyFilter);
        searchInput.addEventListener('search', applyFilter);
        searchInput.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape' && searchInput.value !== '') {
            event.preventDefault();
            event.stopPropagation();
            searchInput.value = '';
            applyFilter();
          }
        });
        expandedHead.append(searchInput);
        applyFilter();
      } else if (rowEntries.length > 0) {
        rowEntries[0].el.dataset.firstVisible = 'true';
      }
      content.append(modelsList);
    };

    if (isCatPlatform(connection)) {
      const onlineModels = displayModels;
      if (onlineModels.length === 0) {
        const emptyNote = document.createElement('div');
        emptyNote.className = 'cat-models-empty-note';
        const emptyText = node('span', '暂无可用的 CAT 模型');
        const gateway = safeHttpOrigin(
          connection.base || state.catRelayConfig?.effective_gateway_url,
          DEFAULT_CAT_GATEWAY_URL
        );
        const consoleLink = node('a', '前往 CAT 控制台查看 ↗');
        consoleLink.className = 'cat-console-link';
        consoleLink.href = gateway + '/market?view=buyer&tab=usage';
        consoleLink.target = '_blank';
        consoleLink.rel = 'noopener noreferrer';
        emptyNote.append(emptyText, consoleLink);
        content.append(emptyNote);
      } else {
        renderExpandedModelsList(onlineModels);
      }
    } else {
      renderExpandedModelsList(connection.models || []);
    }
    panel.append(content);

    if (diagBox) row.append(header, diagBox, panel);
    else row.append(header, panel);
    return row;
  }

  actions.renderConnectionCard = renderConnectionCard;
}
