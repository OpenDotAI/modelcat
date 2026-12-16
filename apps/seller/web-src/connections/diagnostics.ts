// Connection diagnostics panel rendering, private-bridge DOM patching, and row lookup.

import type {
  ConnectionTestResult,
  ConnectionsContext,
  ExtendedConnectionItem,
} from './types';
import {
  button,
  duration,
  formatCatRegion,
  formatCooldownRemaining,
  isCatPlatform,
  node,
  testStatusMeta,
} from './helpers';

export function registerDiagnostics(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const { list } = dom;

  function formatDiagnosticsEgress(
    r: ConnectionTestResult,
    connection?: ExtendedConnectionItem
  ): string {
    if (r.egress_mode === 'cat_relay') {
      const policyRegion =
        connection?.network_policy?.mode === 'cat_relay' ? connection.network_policy.region : '';
      const rawProxy = r.egress_proxy || '';
      const regionMatch = /\(([a-zA-Z]{2,8})\)\s*$/.exec(rawProxy);
      const regionCode = policyRegion || (regionMatch ? regionMatch[1] : '');
      const regionLabel = regionCode ? formatCatRegion(regionCode) : '';
      return regionLabel ? regionLabel + ' 固定出口' : 'CAT 固定出口';
    }
    if (r.egress_proxy) {
      return r.egress_proxy.replace(/\s*·\s*/g, ' ').trim();
    }
    return r.egress_mode === 'direct'
      ? '直连'
      : r.egress_mode === 'dedicated_proxy'
        ? '自定义代理'
        : '跟随系统';
  }

  function renderDiagnosticsBox(connection: ExtendedConnectionItem): HTMLDivElement | null {
    const connectionId = connection.id;
    if (state.testingConnections.has(connectionId)) {
      const box = document.createElement('div');
      box.className = 'connection-diagnostics';
      box.dataset.state = 'pending';
      box.append(node('p', '正在测试账号连通性（出口 IP、密钥与首字延迟）…'));
      return box;
    }
    const entry = state.testResults.get(connectionId);
    if (!entry) return null;

    const box = document.createElement('div');
    box.className = 'connection-diagnostics';
    const head = document.createElement('div');
    head.className = 'diagnostics-head';

    const closeBtn = button('收起', () => {
      state.testResults.delete(connectionId);
      actions.renderConnections();
    });
    closeBtn.className = 'quiet-button diagnostics-close';

    if (entry.error || !entry.result) {
      box.dataset.state = 'failed';
      const badge = node('span', '测试失败');
      badge.className = 'diagnostics-badge';
      badge.dataset.state = 'failed';
      head.append(badge, closeBtn);
      const errText = node('p', entry.error || '测试失败');
      errText.className = 'diagnostics-error';
      box.append(head, errText);
      return box;
    }

    const r = entry.result;
    const meta = testStatusMeta(r.status, r.ok);
    box.dataset.state = meta.state;

    const badgeText = r.ok
      ? '测试通过'
      : meta.label && meta.label !== '模型服务异常'
        ? '测试失败（' + meta.label + '）'
        : '测试失败';
    const badge = node('span', badgeText);
    badge.className = 'diagnostics-badge';
    badge.dataset.state = meta.state;

    const timeLabel = node('small', new Date(entry.at).toLocaleTimeString('zh-CN'));
    timeLabel.className = 'muted';
    head.append(badge, timeLabel, closeBtn);

    const grid = document.createElement('dl');
    grid.className = 'diagnostics-grid';

    const items: Array<[string, string]> = [];
    if (r.egress_ip) {
      items.push([
        '出口 IP',
        r.egress_ip + (r.proxy_latency_ms != null ? ' (' + duration(r.proxy_latency_ms) + ')' : ''),
      ]);
    } else {
      items.push(['网络出口', formatDiagnosticsEgress(r, connection)]);
    }
    items.push([
      '首字延迟 (TTFT)',
      r.ttft_ms != null ? duration(r.ttft_ms) : r.total_ms != null ? duration(r.total_ms) : '—',
    ]);
    items.push([
      'HTTP 状态',
      r.http_status != null
        ? r.ok
          ? '正常 (' + r.http_status + ')'
          : 'HTTP ' + r.http_status
        : r.ok
          ? '正常'
          : meta.label,
    ]);
    const nowSec = Math.floor(Date.now() / 1000);
    const remainingCooldown =
      typeof r.retry_after_secs === 'number' && r.retry_after_secs > 0
        ? r.retry_after_secs
        : typeof r.cooldown_until === 'number' && r.cooldown_until > nowSec
          ? Math.max(1, r.cooldown_until - nowSec)
          : 0;
    if (remainingCooldown > 0) {
      items.push(['预计恢复时间', formatCooldownRemaining(remainingCooldown)]);
    }
    if (r.model_tested) items.push(['测试模型', r.model_tested]);
    if (r.project) items.push(['托管项目', r.project]);

    for (const [label, value] of items) {
      const cell = document.createElement('div');
      const dd = node('dd', value);
      dd.title = value;
      cell.append(node('dt', label), dd);
      grid.append(cell);
    }

    box.append(head, grid);
    if (r.error) {
      const errText = node('p', r.error);
      errText.className = 'diagnostics-error';
      box.append(errText);
    }
    return box;
  }

  function setBridgeToggleLabel(bridgeBtn: HTMLButtonElement, label: string): void {
    let labelEl = bridgeBtn.querySelector<HTMLSpanElement>(':scope > .private-bridge-toggle-label');
    if (!labelEl) {
      for (const child of Array.from(bridgeBtn.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) child.remove();
      }
      labelEl = node('span', label);
      labelEl.className = 'private-bridge-toggle-label';
      bridgeBtn.append(labelEl);
      return;
    }
    labelEl.textContent = label;
  }

  function syncBridgeToggleDom(
    bridgeBtn: HTMLButtonElement,
    enabled: boolean,
    eligible: boolean,
    connection: ExtendedConnectionItem
  ): void {
    const bridgeOn = Boolean(enabled) && eligible;
    setBridgeToggleLabel(
      bridgeBtn,
      bridgeOn ? '已映射' : eligible ? '映射到 CAT' : '不可映射'
    );
    bridgeBtn.setAttribute('aria-pressed', String(bridgeOn));
    bridgeBtn.removeAttribute('title');
    bridgeBtn.dataset.tooltipAlign = 'end';
    if (!eligible && !bridgeOn) {
      bridgeBtn.disabled = true;
      const tip =
        connection.private_bridge_ineligible_reason ||
        '此来源指向当前网关，无法映射到 CAT';
      bridgeBtn.dataset.tooltip = tip;
      bridgeBtn.setAttribute('aria-label', '不可映射：' + tip);
    } else {
      bridgeBtn.disabled = false;
      const tip = bridgeOn
        ? '已映射到你的 CAT 账号，可在「远程访问」页查看跨设备调用方式；点击取消映射'
        : '映射后，你可以在其他设备调用此来源（仅限你的 CAT 账号，不扣 CAT 余额）。';
      bridgeBtn.dataset.tooltip = tip;
      bridgeBtn.setAttribute('aria-label', (bridgeOn ? '已映射：' : '映射到 CAT：') + tip);
    }
  }

  function stripBridgePatchFields(item: ExtendedConnectionItem): Record<string, unknown> {
    const clone: Record<string, unknown> = { ...item };
    delete clone.private_bridge_enabled;
    delete clone.private_bridge_eligible;
    delete clone.private_bridge_ineligible_reason;
    delete clone.updated_at;
    return clone;
  }

  function tryPatchBridgeOnly(
    nextOauthMarket: boolean,
    nextItems: ExtendedConnectionItem[]
  ): boolean {
    if (nextOauthMarket !== state.oauthMarketAllowed) return false;
    if (!list.firstElementChild) return false;
    if (state.connections.length !== nextItems.length || !nextItems.length) return false;
    for (let i = 0; i < nextItems.length; i += 1) {
      if (state.connections[i].id !== nextItems[i].id) return false;
      if (
        JSON.stringify(stripBridgePatchFields(state.connections[i])) !==
        JSON.stringify(stripBridgePatchFields(nextItems[i]))
      ) {
        return false;
      }
    }
    const visibleNext = actions.filterConnectionsForSource(nextItems);
    const rowMap = new Map<string, HTMLElement>();
    for (const rowEl of list.querySelectorAll<HTMLElement>(':scope > .connection-row[data-id]')) {
      const rowId = rowEl.dataset.id;
      if (rowId) rowMap.set(rowId, rowEl);
    }
    if (visibleNext.length !== rowMap.size) return false;
    for (const conn of visibleNext) {
      const rowEl = rowMap.get(conn.id);
      if (!rowEl) return false;
      if (!isCatPlatform(conn)) {
        const bridgeBtn = rowEl.querySelector<HTMLButtonElement>('.private-bridge-toggle');
        if (!bridgeBtn) return false;
      }
    }
    state.connections = nextItems;
    for (const conn of visibleNext) {
      if (isCatPlatform(conn)) continue;
      const rowEl = rowMap.get(conn.id);
      if (!rowEl) continue;
      const bridgeBtn = rowEl.querySelector<HTMLButtonElement>('.private-bridge-toggle');
      if (bridgeBtn) {
        syncBridgeToggleDom(
          bridgeBtn,
          Boolean(conn.private_bridge_enabled),
          conn.private_bridge_eligible !== false,
          conn
        );
      }
    }
    return true;
  }

  function rowSummary(id: string | undefined): HTMLButtonElement | null {
    if (!id) return null;
    return list.querySelector<HTMLButtonElement>(
      '[data-id="' + CSS.escape(id) + '"] .connection-heading'
    );
  }

  actions.formatDiagnosticsEgress = formatDiagnosticsEgress;
  actions.renderDiagnosticsBox = renderDiagnosticsBox;
  actions.setBridgeToggleLabel = setBridgeToggleLabel;
  actions.syncBridgeToggleDom = syncBridgeToggleDom;
  actions.tryPatchBridgeOnly = tryPatchBridgeOnly;
  actions.rowSummary = rowSummary;
}
