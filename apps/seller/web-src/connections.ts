import type {
  ApiCallFn,
  ConnectionItem,
  ConnectionsCallbacks,
  DrawerController,
  DrawerHooks,
  ModelChoice,
  NonChatModelFilters,
  RequestRecord,
} from './types';

import type {
  AntigravityAttempt,
  AntigravityBrowserInfo,
  AntigravityCallbackResponse,
  AntigravityPollResult,
  AntigravityStartResponse,
  CatAccountSummary,
  CatKeyMode,
  CatRelayConfig,
  CatRelayConfigChangedHandler,
  CatRelayRegionsResponse,
  CatSummaryCacheEntry,
  ClaudeAttempt,
  ClaudeCompleteResponse,
  ClaudeStartResponse,
  CodexPollResult,
  CodexStartResponse,
  ConnectionSavePayload,
  ConnectionTestResult,
  DebugTarget,
  DeviceAttempt,
  DrawerCategory,
  EgressMode,
  ExtendedConnectionItem,
  ExtendedConnectionModel,
  ExtendedRequestRecord,
  NetworkPolicy,
  OAuthProvider,
  OfficialApiProvider,
  OpenCatRelaySettingsHandler,
  PickerGroup,
  SellerApiClient,
  SourceFilter,
  TestResultEntry,
} from './connections/types';

import {
  CAT_AUTO_REFRESH_COOLDOWN_MS,
  CAT_SUMMARY_ERROR_BACKOFF_MS,
  CAT_SUMMARY_TTL_MS,
  DEFAULT_CAT_GATEWAY_URL,
  EGRESS_MODE_DESCRIPTIONS,
  OFFICIAL_API_DEFAULT_LABELS,
  OFFICIAL_API_PRESETS,
  SOURCE_FILTER_LABELS,
  TOOLBAR_ACTION_META,
  asApiError,
  catConnectionSignature,
  compareModelsByReleaseDate,
  copyTextWithFallback,
  displayModelName,
  duration,
  formatAntigravityTier,
  formatCatBalanceAmount,
  formatCatModelPriceTag,
  formatCatRegion,
  formatCatWireLabel,
  formatCompactCooldown,
  formatCooldownRemaining,
  formatHost,
  formatMicrosPrice,
  formatPlanLabel,
  formatTierBadge,
  formatTimestamp,
  getErrorMessage,
  isAbortError,
  isAntigravity,
  isApiKey,
  isCatPlatform,
  isClaudeOauth,
  isCodexOauth,
  isEgressMode,
  isGeminiKey,
  isLocalModelConnection,
  isLoopbackBaseUrl,
  isNonChatUtilityModel,
  isOfficialApiProvider,
  isSubscription,
  matchOfficialApiPreset,
  matchesModelTokens,
  normalizeProxyUrl,
  normalizeSource,
  pickerGroupForCategory,
  poolHealthInfo,
  protocolInfo,
  proxyChipInfo,
  readTrialResponse,
  resolveEffectiveCatBalance,
  resolveLocalClientGuide,
  resolveProviderBrand,
  safeHttpOrigin,
  setActiveNonChatFilters,
  sourceFilterForConnection,
  summarizeConnectionQuota,
  testStatusMeta,
  tokenizeModelQuery,
  visibleConnectionModels,
} from './connections/helpers';

declare const embedded: boolean | undefined;
declare const inDesktop: boolean | undefined;

(() => {
  const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

  const requireById = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing required element #${id}`);
    return el as T;
  };

  const requireQuery = <T extends Element = HTMLElement>(
    root: ParentNode,
    selector: string
  ): T => {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Missing required element matching ${selector}`);
    return el as T;
  };

  function node<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    text: string
  ): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }

  function button(
    text: string,
    handler: (event: MouseEvent) => void,
    icon?: string
  ): HTMLButtonElement {
    const control = node('button', text);
    control.type = 'button';
    if (icon) window.modelcatVisuals?.setIcon(control, icon);
    control.addEventListener('click', handler);
    return control;
  }

  function createDrawer(
    dialog: HTMLDialogElement,
    closeButton: HTMLButtonElement,
    hooks?: DrawerHooks
  ): DrawerController {
    if (window.modelcatDrawer) {
      return window.modelcatDrawer(dialog, closeButton, hooks);
    }
    return {
      open() {
        dialog.showModal();
      },
      async close(restoreFocus = true) {
        hooks?.beforeClose?.();
        dialog.close();
        hooks?.afterClose?.(restoreFocus);
      },
      dismiss() {
        hooks?.beforeClose?.();
        dialog.close();
        hooks?.afterClose?.(false);
      },
    };
  }

  const openClientConnectBtn = byId<HTMLButtonElement>('open-client-connect-btn');
  const addConnectionBtn = byId<HTMLButtonElement>('add-connection-btn');
  const typePicker = byId<HTMLDivElement>('connection-type-picker');
  const pickerLevel1 = byId<HTMLDivElement>('connection-picker-level1');
  const pickerOauth = byId<HTMLDivElement>('connection-picker-oauth');
  const pickerApiKey = byId<HTMLDivElement>('connection-picker-apikey');
  const backToPickerBtn = byId<HTMLButtonElement>('connection-back-to-picker');
  const wizard = requireById<HTMLDialogElement>('connection-wizard');
  const wizardTitle = requireById<HTMLHeadingElement>('connection-wizard-title');
  const form = requireById<HTMLFormElement>('connection-form');
  const list = requireById<HTMLDivElement>('connection-list');
  const sources = requireQuery<HTMLElement>(document, '.connection-sources');
  const feedback = requireById<HTMLParagraphElement>('connection-feedback');
  const formError = requireById<HTMLParagraphElement>('connection-error');

  // Typed form controls for #connection-form
  const labelInput = form.elements.namedItem('label') as HTMLInputElement;
  const baseInput = form.elements.namedItem('base') as HTMLInputElement;
  const protocolSelect = form.elements.namedItem('protocol') as HTMLSelectElement;
  const keyInput = form.elements.namedItem('key') as HTMLInputElement;
  const codexMethodRadios = form.elements.namedItem('codexMethod') as RadioNodeList;

  const requireValue = <T>(value: T | null, label: string): T => {
    if (value === null) throw new Error(`Missing required ${label}`);
    return value;
  };

  // Trial drawer elements
  const trial = requireById<HTMLFormElement>('inference-form');
  const send = requireById<HTMLButtonElement>('inference-submit');
  const stopTrialBtn = byId<HTMLButtonElement>('inference-stop');
  const workbench = requireValue(
    trial.closest<HTMLElement>('.trial-workbench'),
    '.trial-workbench ancestor'
  );
  const promptField = trial.elements.namedItem('prompt') as HTMLTextAreaElement;
  const editor = requireById<HTMLDialogElement>('prompt-editor');
  const exchange = requireValue(trial.parentElement, 'parent element for #inference-form');

  const trialCatArt = requireById<HTMLTemplateElement>('trial-cat-art');
  for (const mascot of workbench.querySelectorAll('[data-trial-cat]')) {
    mascot.append(trialCatArt.content.cloneNode(true));
  }
  const reader = requireQuery<HTMLElement>(workbench, '.trial-reader');

  let followReply = true;
  let draggingReader = false;
  let lastReaderTop = 0;

  function followLatestReply(): void {
    if (!followReply || !reader.clientHeight) return;
    reader.scrollTop = reader.scrollHeight;
    lastReaderTop = reader.scrollTop;
  }

  function bottomGap(): number {
    return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
  }

  reader.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (event.deltaY < 0 && reader.scrollTop > 0) followReply = false;
      if (event.deltaMode === 0 && event.deltaY > 0 && event.deltaY >= bottomGap()) {
        followReply = true;
      }
    },
    { passive: true }
  );
  reader.addEventListener('pointerdown', () => {
    draggingReader = true;
    lastReaderTop = reader.scrollTop;
  });
  window.addEventListener('pointerup', () => {
    draggingReader = false;
  });
  reader.addEventListener(
    'scroll',
    () => {
      const top = reader.scrollTop;
      if (draggingReader && top < lastReaderTop) followReply = false;
      if (top > lastReaderTop && bottomGap() <= 4) followReply = true;
      lastReaderTop = top;
      if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
    },
    { passive: true }
  );

  let followFrame = 0;
  function scheduleFollow(): void {
    if (!followReply || followFrame) return;
    followFrame = requestAnimationFrame(() => {
      followFrame = 0;
      followLatestReply();
    });
  }

  const metrics = requireById<HTMLDivElement>('trial-metrics');
  const currentFacts = requireById<HTMLDListElement>('trial-current-facts');
  const detailsToggle = requireById<HTMLButtonElement>('trial-details-toggle');
  const detailsPopover = requireById<HTMLElement>('trial-details-popover');
  const currentDetails = requireById<HTMLDivElement>('trial-current-details');

  function toggleNewState(event: Event): string {
    return 'newState' in event && typeof event.newState === 'string' ? event.newState : '';
  }

  function isTrialDetailsPopoverOpen(): boolean {
    try {
      return detailsPopover.matches(':popover-open');
    } catch {
      return false;
    }
  }

  function clearTrialDetailsPopoverPosition(): void {
    detailsPopover.style.left = '';
    detailsPopover.style.top = '';
    detailsPopover.style.right = '';
    detailsPopover.style.bottom = '';
    detailsPopover.style.width = '';
  }

  function positionTrialDetailsPopover(force = false): void {
    if (!force && !isTrialDetailsPopoverOpen()) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!vw || !vh) return;
    const toggleRect = detailsToggle.getBoundingClientRect();
    const drawerRect = trialDrawer.getBoundingClientRect();
    const hasDrawerBounds = drawerRect.width > 0 && drawerRect.height > 0;
    const boundLeft = hasDrawerBounds ? Math.max(12, drawerRect.left + 16) : 12;
    const boundRight = hasDrawerBounds ? Math.min(vw - 12, drawerRect.right - 16) : vw - 12;
    const popWidth = Math.min(
      384,
      Math.max(240, hasDrawerBounds ? drawerRect.width - 32 : vw - 24),
      Math.max(160, boundRight - boundLeft),
      vw - 24
    );
    detailsPopover.style.width = `${Math.round(popWidth)}px`;
    detailsPopover.style.right = 'auto';
    detailsPopover.style.bottom = 'auto';

    const measuredRect = detailsPopover.getBoundingClientRect();
    const popHeight = Math.min(
      measuredRect.height || detailsPopover.offsetHeight || 160,
      Math.max(120, vh - 24)
    );

    const anchorRight = Math.min(
      toggleRect.width > 0 ? toggleRect.right : boundRight,
      boundRight
    );
    const left = Math.max(
      boundLeft,
      Math.max(12, Math.min(anchorRight - popWidth, boundRight - popWidth))
    );

    let top = (toggleRect.height > 0 ? toggleRect.bottom : 12) + 8;
    if (top + popHeight > vh - 12) {
      const aboveTop = (toggleRect.height > 0 ? toggleRect.top : vh - 12) - popHeight - 8;
      top = aboveTop >= 12 ? aboveTop : Math.max(12, vh - popHeight - 12);
    }
    top = Math.max(12, Math.min(top, Math.max(12, vh - popHeight - 12)));

    detailsPopover.style.left = `${Math.round(left)}px`;
    detailsPopover.style.top = `${Math.round(top)}px`;
  }

  detailsPopover.addEventListener('beforetoggle', (event: Event) => {
    if (toggleNewState(event) === 'open') {
      positionTrialDetailsPopover(true);
      requestAnimationFrame(() => positionTrialDetailsPopover());
    }
  });
  detailsPopover.addEventListener('toggle', (event: Event) => {
    const state = toggleNewState(event);
    if (state === 'open') {
      positionTrialDetailsPopover();
      requestAnimationFrame(() => positionTrialDetailsPopover());
    } else if (state === 'closed') {
      clearTrialDetailsPopoverPosition();
    }
  });

  function resetTrialDetails(): void {
    try {
      detailsPopover.hidePopover();
    } catch {
      // Popover may already be hidden or unsupported.
    }
    clearTrialDetailsPopoverPosition();
    currentDetails.hidden = true;
  }

  function moveComposer(parentEl: HTMLElement): void {
    const { selectionStart, selectionEnd, selectionDirection } = promptField;
    parentEl.append(trial);
    promptField.focus({ preventScroll: true });
    promptField.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  }

  requireById<HTMLButtonElement>('prompt-expand').onclick = () => {
    editor.showModal();
    moveComposer(editor);
  };

  function collapseComposer(): void {
    if (!editor.open) return;
    editor.close();
    moveComposer(exchange);
  }

  requireById<HTMLButtonElement>('prompt-collapse').onclick = collapseComposer;
  editor.oncancel = (event: Event) => {
    event.preventDefault();
    collapseComposer();
  };
  promptField.addEventListener('keydown', (event: KeyboardEvent) => {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    event.preventDefault();
    if (!event.repeat && !send.disabled) trial.requestSubmit(send);
  });

  // State
  let connections: ExtendedConnectionItem[] = [];
  let oauthMarketAllowed = false;
  let remoteAccessActive: boolean | null = null;
  let source: SourceFilter = 'all';
  let editing = '';
  let drawerCategory: DrawerCategory = 'cat_platform';
  let pickerReturnGroup: PickerGroup = '';
  let latest: ExtendedRequestRecord[] = [];
  let active: ExtendedRequestRecord[] = [];
  let api: SellerApiClient | undefined;
  let refresh: (() => Promise<void> | void) | undefined;
  let signature = '';
  let wizardTrigger: HTMLElement | null | undefined;
  let testing = false;
  let trialController: AbortController | null = null;
  let trialSessionSeq = 0;
  let trialTrace = '';
  let trialRequestId = '';
  let trialModel = '';
  const trialDrawer = requireById<HTMLDialogElement>('model-trial-drawer');
  let trialTrigger: HTMLElement | null | undefined;
  let debugTarget: DebugTarget | undefined;
  type CheckSource = 'quota' | 'check';
  const checking = new Map<string, CheckSource>();
  const testingConnections = new Set<string>();
  const testResults = new Map<string, TestResultEntry>();

  function refreshAsync(): Promise<void> {
    return Promise.resolve(refresh?.());
  }

  const isEmbeddedDesktop = (): boolean => typeof embedded !== 'undefined' && Boolean(embedded);
  const isInDesktop = (): boolean => typeof inDesktop !== 'undefined' && Boolean(inDesktop);
  const settingsPageName = (): string => '「设置」';

  // On-demand 1s cooldown countdown tick (only active while visible & cooldown badges exist)
  let cooldownTimer = 0;
  const pendingBridgeToggleIds = new Set<string>();
  const pendingEnabledToggleIds = new Set<string>();
  const OAUTH_POLL_MAX_MS = 10 * 60 * 1000;
  const LOCAL_SAVE_POLL_MAX_MS = 10 * 60 * 1000;

  function isWindowAwake(): boolean {
    return !document.hidden && document.documentElement.dataset.windowHidden !== 'true';
  }

  async function waitWhileAwake(
    delayMs: number,
    deadline: number,
    signal?: AbortSignal
  ): Promise<void> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return;
    const sleepMs = Math.min(delayMs, remaining);
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = (): void => {
        window.clearTimeout(timer);
        reject(signal?.reason);
      };
      const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, sleepMs);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
    if (isWindowAwake() || Date.now() >= deadline) return;
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const cleanup = (): void => {
        window.clearTimeout(deadlineTimer);
        document.removeEventListener('visibilitychange', onWake);
        window.removeEventListener('modelcat-visibility', onWake);
        signal?.removeEventListener('abort', onAbort);
      };
      const onWake = (): void => {
        if (isWindowAwake()) {
          cleanup();
          resolve();
        }
      };
      const onAbort = (): void => {
        cleanup();
        reject(signal?.reason);
      };
      const left = Math.max(0, deadline - Date.now());
      const deadlineTimer = window.setTimeout(() => {
        cleanup();
        resolve();
      }, left);
      document.addEventListener('visibilitychange', onWake);
      window.addEventListener('modelcat-visibility', onWake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  function stopCooldownTimer(): void {
    if (cooldownTimer) {
      window.clearInterval(cooldownTimer);
      cooldownTimer = 0;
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
    if (expiredAny) void refreshAsync().catch(() => {});
  }

  function syncCooldownTimer(): void {
    const hasBadges = list.querySelector('[data-cooldown-until]') !== null;
    if (!hasBadges || !isConnectionsHostVisible()) {
      stopCooldownTimer();
      return;
    }
    if (!cooldownTimer) {
      cooldownTimer = window.setInterval(tickCooldownBadges, 1000);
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

  let feedbackTimer: number | undefined;
  function confirmChange(message: string): void {
    window.clearTimeout(feedbackTimer);
    feedback.textContent = message;
    feedback.hidden = !message;
    feedbackTimer = window.setTimeout(() => {
      if (feedback.textContent === message) {
        feedback.textContent = '';
        feedback.hidden = true;
      }
    }, 4000);
  }

  async function run(
    control: HTMLButtonElement | HTMLInputElement,
    output: HTMLElement | null,
    work: () => Promise<void>
  ): Promise<void> {
    control.disabled = true;
    if (output) output.textContent = '';
    try {
      await work();
    } catch (error) {
      if (output) {
        output.textContent = getErrorMessage(error);
        output.hidden = false;
      }
    } finally {
      control.disabled = false;
    }
  }

  function showSource(next: string, focus = false): void {
    const normalized = normalizeSource(next);
    const option = sources.querySelector<HTMLInputElement>('input[value="' + normalized + '"]');
    if (option) option.checked = true;
    if (source !== normalized) {
      source = normalized;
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

  let openModelList = '';
  const expandedModelQueries = new Map<string, string>();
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
      if (rowId) expandedModelQueries.delete(rowId);
      const searchInput = panel.querySelector<HTMLInputElement>('.connection-expanded-search');
      if (searchInput && searchInput.value !== '') {
        searchInput.value = '';
        searchInput.dispatchEvent(new Event('input'));
      }
    }
    panel.hidden = !open;
    panel.inert = !open;
  }

  let openMoreMenuId = '';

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
    const prevId = openMoreMenuId;
    openMoreMenuId = '';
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
    if (openMoreMenuId && openMoreMenuId !== connectionId) {
      closeAllMoreMenus(false);
    }
    openMoreMenuId = connectionId;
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
    if (!openMoreMenuId) return;
    const target = event.target;
    if (target instanceof Node) {
      const { row } = getMoreMenuElements(openMoreMenuId);
      const wrap = row?.querySelector('.connection-more-wrap');
      if (wrap?.contains(target)) return;
    }
    closeAllMoreMenus(false);
  });

  document.addEventListener('keydown', (event: KeyboardEvent) => {
    if (!openMoreMenuId) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAllMoreMenus(true);
    }
  });

  window.addEventListener('resize', () => {
    if (openMoreMenuId) closeAllMoreMenus(false);
  });

  function updateModelResults(): void {
    const byConnection = new Map<string, Map<string, ExtendedRequestRecord>>();
    for (const record of latest) {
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
    if (testingConnections.has(connectionId)) {
      const box = document.createElement('div');
      box.className = 'connection-diagnostics';
      box.dataset.state = 'pending';
      box.append(node('p', '正在测试账号连通性（出口 IP、密钥与首字延迟）…'));
      return box;
    }
    const entry = testResults.get(connectionId);
    if (!entry) return null;

    const box = document.createElement('div');
    box.className = 'connection-diagnostics';
    const head = document.createElement('div');
    head.className = 'diagnostics-head';

    const closeBtn = button('收起', () => {
      testResults.delete(connectionId);
      renderConnections();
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

  const catAccountSummaries = new Map<string, CatSummaryCacheEntry>();
  const catLastRefreshAt = new Map<string, number>();
  const catAutoRefreshing = new Set<string>();
  let catSummarySeq = 0;
  let hasSyncedConnections = false;
  let pendingAutoRefreshOnSync = false;

  async function autoRefreshCatPlatformConnectionsInternal({
    force = false,
  }: { force?: boolean; silent?: boolean } = {}): Promise<boolean> {
    if (!api) return false;
    if (!hasSyncedConnections) {
      pendingAutoRefreshOnSync = true;
      return false;
    }
    const targets = connections.filter((conn) => isCatPlatform(conn) && conn.enabled !== false);
    if (!targets.length) return false;

    const now = Date.now();
    let anyChanged = false;
    const tasks: Array<Promise<void>> = [];

    for (const conn of targets) {
      if (checking.has(conn.id) || catAutoRefreshing.has(conn.id)) continue;
      const lastAt = catLastRefreshAt.get(conn.id) || 0;
      if (!force && lastAt && now - lastAt < CAT_AUTO_REFRESH_COOLDOWN_MS) continue;

      const prevSig = catConnectionSignature(conn);
      catAutoRefreshing.add(conn.id);
      const client = api;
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
            catLastRefreshAt.set(conn.id, Date.now());
            catAutoRefreshing.delete(conn.id);
          }
        })()
      );
    }

    if (!tasks.length) return false;
    await Promise.all(tasks);

    if (anyChanged) {
      try {
        await refreshAsync();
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
      rawBase || catRelayConfig?.effective_gateway_url || catRelayConfig?.gateway_url,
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
    const conn = connId ? connections.find((c) => c.id === connId) : null;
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
    const entry = catAccountSummaries.get(connectionId);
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
    if (!api || !connectionId) return null;
    const conn = connections.find((c) => c.id === connectionId);
    if (conn && conn.enabled === false) {
      catAccountSummaries.delete(connectionId);
      clearRenderedCatSummaryPills(connectionId);
      return null;
    }
    const prev = catAccountSummaries.get(connectionId);
    if (!force && prev && (prev.pending || Date.now() < prev.expiresAt)) {
      return prev.data || null;
    }
    const seq = ++catSummarySeq;
    catAccountSummaries.set(connectionId, {
      data: force ? null : prev?.data || null,
      expiresAt: prev?.expiresAt || 0,
      pending: true,
      seq,
    });
    if (force) clearRenderedCatSummaryPills(connectionId);
    try {
      const data = await api<CatAccountSummary>(
        '/api/cat-platform/account-summary?connection_id=' + encodeURIComponent(connectionId)
      );
      const cur = catAccountSummaries.get(connectionId);
      if (!cur || cur.seq !== seq) return data;
      const latestConn = connections.find((c) => c.id === connectionId);
      if (latestConn && latestConn.enabled === false) {
        catAccountSummaries.delete(connectionId);
        clearRenderedCatSummaryPills(connectionId);
        return null;
      }
      catAccountSummaries.set(connectionId, {
        data,
        expiresAt: Date.now() + CAT_SUMMARY_TTL_MS,
        pending: false,
        seq,
      });
      updateRenderedCatSummaryPills(connectionId);
      if (data?.models_synced) {
        if (latestConn && isCatPlatform(latestConn) && latestConn.cat_key_mode !== 'override') {
          catLastRefreshAt.set(connectionId, Date.now());
        }
        void refreshAsync().catch(() => {});
      }
      return data;
    } catch {
      const cur = catAccountSummaries.get(connectionId);
      if (cur && cur.seq === seq) {
        catAccountSummaries.set(connectionId, {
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

  async function runConnectionCheck(
    target: ExtendedConnectionItem,
    control: HTMLButtonElement,
    checkSource: CheckSource = 'check'
  ): Promise<void> {
    if (!api || checking.has(target.id) || testingConnections.has(target.id)) return;
    await run(control, feedback, async () => {
      if (!api) return;
      const current = connections.find((item) => item.id === target.id) ?? target;
      checking.set(current.id, checkSource);
      renderConnections();
      try {
        await api('/api/connections/' + current.id + '/check', {});
        if (isCatPlatform(current)) {
          catLastRefreshAt.set(current.id, Date.now());
        }
        if (isCatPlatform(current) && current.enabled !== false) {
          void ensureCatAccountSummary(current.id, true);
        }
        await refreshAsync();
        const refreshed = connections.find((item) => item.id === current.id) ?? current;
        confirmChange(
          refreshed.label +
            (isAntigravity(refreshed) ? ' 额度与模型已刷新' : ' 模型列表已刷新')
        );
      } finally {
        checking.delete(current.id);
        renderConnections();
      }
    });
  }

  async function runConnectionTest(
    connection: ExtendedConnectionItem,
    control: HTMLButtonElement
  ): Promise<void> {
    if (!api || testingConnections.has(connection.id) || checking.has(connection.id)) return;
    testingConnections.add(connection.id);
    renderConnections();
    try {
      const result = await api<ConnectionTestResult>(
        '/api/connections/' + connection.id + '/test',
        {}
      );
      testResults.set(connection.id, { result, at: Date.now() });
      if (result.ok) {
        confirmChange(
          connection.label +
            ' 测试通过' +
            (result.ttft_ms != null ? '（首字延迟 ' + duration(result.ttft_ms) + '）' : '')
        );
      }
      if (isCatPlatform(connection) && connection.enabled !== false) {
        void ensureCatAccountSummary(connection.id, true);
      }
    } catch (error) {
      testResults.set(connection.id, { error: getErrorMessage(error), at: Date.now() });
    } finally {
      testingConnections.delete(connection.id);
      renderConnections();
      void refreshAsync().catch(() => {});
      if (control?.isConnected) control.focus({ preventScroll: true });
    }
  }

  function updateToolbarAction(): void {
    if (!addConnectionBtn) return;
    const meta = TOOLBAR_ACTION_META[source] || TOOLBAR_ACTION_META.all;
    addConnectionBtn.textContent = meta.label;
    window.modelcatVisuals?.setIcon(addConnectionBtn, meta.icon);
  }

  function updateFilterCounts(): void {
    const catCount = connections.filter(isCatPlatform).length;
    const subscriptionCount = connections.filter(isSubscription).length;
    const apiKeyCount = connections.filter(isApiKey).length;
    const localCount = connections.filter(isLocalModelConnection).length;
    const allEl = byId('filter-count-all');
    const catEl = byId('filter-count-cat_platform');
    const subscriptionEl = byId('filter-count-subscription');
    const apiKeyEl = byId('filter-count-api_key');
    const localEl = byId('filter-count-local');
    if (allEl) allEl.textContent = String(connections.length);
    if (catEl) catEl.textContent = String(catCount);
    if (subscriptionEl) subscriptionEl.textContent = String(subscriptionCount);
    if (apiKeyEl) apiKeyEl.textContent = String(apiKeyCount);
    if (localEl) localEl.textContent = String(localCount);
  }

  function filterConnectionsForSource(items: ExtendedConnectionItem[]): ExtendedConnectionItem[] {
    return source === 'all'
      ? items
      : source === 'cat_platform'
        ? items.filter(isCatPlatform)
        : source === 'subscription'
          ? items.filter(isSubscription)
          : source === 'api_key'
            ? items.filter(isApiKey)
            : items.filter(isLocalModelConnection);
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
    if (nextOauthMarket !== oauthMarketAllowed) return false;
    if (!list.firstElementChild) return false;
    if (connections.length !== nextItems.length || !nextItems.length) return false;
    for (let i = 0; i < nextItems.length; i += 1) {
      if (connections[i].id !== nextItems[i].id) return false;
      if (
        JSON.stringify(stripBridgePatchFields(connections[i])) !==
        JSON.stringify(stripBridgePatchFields(nextItems[i]))
      ) {
        return false;
      }
    }
    const visibleNext = filterConnectionsForSource(nextItems);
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
    connections = nextItems;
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

  function renderConnections(): void {
    openMoreMenuId = '';
    updateFilterCounts();
    updateToolbarAction();
    const visible = filterConnectionsForSource(connections);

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
        const catBtn = button('CAT 平台', () => openAdd('cat_platform', catBtn), 'gateway');
        const oauthBtn = button('订阅账号', () => openTypePicker(oauthBtn, 'oauth'), 'shield');
        const apiKeyBtn = button('API Key', () => openTypePicker(apiKeyBtn, 'api_key'), 'key');
        const ollamaBtn = button('本地模型', () => openAdd('ollama', ollamaBtn), 'chip');
        actions.append(catBtn, oauthBtn, apiKeyBtn, ollamaBtn);
        card.append(title, desc, actions);
      } else {
        card.append(title, desc);
      }
      list.replaceChildren(card);
      return;
    }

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

    const rows = document.createDocumentFragment();
    for (const connection of visible) {
      const proto = protocolInfo(connection);
      const ph = poolHealthInfo(connection);
      const checkSource = checking.get(connection.id);
      const isChecking = checkSource !== undefined;
      const isQuotaRefreshing = checkSource === 'quota';
      const isFullChecking = checkSource === 'check';
      const isTesting = testingConnections.has(connection.id);
      const showCheckingBadge = isFullChecking || isTesting;
      const connectionId = connection.id;
      const latestConnection = (): ExtendedConnectionItem =>
        connections.find((item) => item.id === connectionId) ?? connection;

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
          catAccountSummaries.delete(connection.id);
        } else {
          populateCatSummaryPills(summaryPills, catAccountSummaries.get(connection.id)?.data);
          void ensureCatAccountSummary(connection.id, false);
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

      if (!isLocalModelConnection(connection) && !isCatPlatform(connection)) {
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
              checking.has(connectionId) ||
              testingConnections.has(connectionId)
            ) {
              return;
            }
            closeAllMoreMenus(false);
            void runConnectionCheck(latestConnection(), refreshBtn, 'quota');
          });
          quotaRow.append(refreshBtn);
        }
      }

      const panel = document.createElement('div');
      panel.className = 'connection-reveal';
      panel.id = 'connection-models-' + connection.id;
      panel.hidden = openModelList !== connection.id;
      panel.inert = panel.hidden;
      summary.setAttribute('aria-controls', panel.id);
      summary.setAttribute('aria-expanded', String(!panel.hidden));
      summary.onclick = () => {
        const open = summary.getAttribute('aria-expanded') !== 'true';
        const prev = rowSummary(openModelList);
        if (prev && prev !== summary) setModelList(prev, false);
        openModelList = open ? connection.id : '';
        setModelList(summary, open);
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
            if (pendingBridgeToggleIds.has(connectionId)) return;
            void (async () => {
              pendingBridgeToggleIds.add(connectionId);
              bridgeBtn.dataset.busy = 'true';
              bridgeBtn.setAttribute('aria-busy', 'true');
              feedback.textContent = '';
              try {
                if (!api?.put) throw new Error('当前客户端不支持远程访问切换');
                const current = latestConnection();
                const currentEligible = current.private_bridge_eligible !== false;
                const currentOn = Boolean(current.private_bridge_enabled) && currentEligible;
                const nextEnabled = !currentOn;
                await api.put('/api/connections/' + current.id + '/private-bridge', {
                  enabled: nextEnabled,
                });
                current.private_bridge_enabled = nextEnabled;
                const liveRow = list.querySelector<HTMLElement>(
                  `.connection-row[data-id="${CSS.escape(connectionId)}"]`
                );
                const liveBtn =
                  liveRow?.querySelector<HTMLButtonElement>('.private-bridge-toggle') ?? bridgeBtn;
                syncBridgeToggleDom(liveBtn, nextEnabled, currentEligible, current);
                signature = JSON.stringify([oauthMarketAllowed, connections]);
                if (clientConnectDrawer.open) renderClientConnectDrawer();
                await refreshAsync();
                onCatRelayConfigChangedCb?.({ kind: 'bridge' });
                confirmChange(
                  nextEnabled
                    ? remoteAccessActive === false
                      ? current.label + ' 已保存映射，请先开启远程访问'
                      : current.label + ' 已映射到你的 CAT 账号'
                    : current.label + ' 已取消映射'
                );
              } catch (error) {
                feedback.textContent = getErrorMessage(error);
                feedback.hidden = false;
              } finally {
                pendingBridgeToggleIds.delete(connectionId);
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
        if (pendingBridgeToggleIds.has(connectionId)) {
          bridgeBtn.dataset.busy = 'true';
          bridgeBtn.setAttribute('aria-busy', 'true');
        }
        syncBridgeToggleDom(
          bridgeBtn,
          Boolean(connection.private_bridge_enabled),
          bridgeEligible,
          connection
        );
        toolbar.append(bridgeBtn);
      }

      const testBtn = button(isTesting ? '测试中…' : '测试连接', () => {
        if (checking.has(connectionId) || testingConnections.has(connectionId)) return;
        void runConnectionTest(latestConnection(), testBtn);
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
          closeAllMoreMenus(false);
          onSelect(item);
        });
        return item;
      };

      const editItem = createMoreItem('编辑', 'edit', () => {
        openForm(latestConnection(), moreBtn);
      });

      const checkItemLabel = isChecking
        ? '刷新中…'
        : isSubscription(connection)
          ? '刷新模型与额度'
          : '刷新模型列表';
      const checkItem = createMoreItem(
        checkItemLabel,
        'refresh',
        (itemBtn) => void runConnectionCheck(latestConnection(), itemBtn, 'check'),
        { disabled: isChecking || isTesting }
      );

      moreMenu.append(editItem, checkItem);

      if (isClaudeOauth(connection)) {
        const reauthItem = createMoreItem('重新授权', 'key', () => {
          openForm(latestConnection(), moreBtn);
          if (!claudeAttempt) void authorizeClaude(true);
        });
        moreMenu.append(reauthItem);
      } else if (connection.oauth) {
        const renewItem = createMoreItem('刷新令牌', 'key', () => {
          void run(moreBtn, feedback, async () => {
            if (!api) return;
            const current = latestConnection();
            await api('/api/connections/' + current.id + '/refresh', {});
            await refreshAsync();
            confirmChange(current.label + ' 令牌已刷新');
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
            void run(moreBtn, feedback, async () => {
              if (!api) return;
              await api('/api/connections/' + current.id + '/remove', {});
              testResults.delete(current.id);
              catSummarySeq++;
              catAccountSummaries.delete(current.id);
              catLastRefreshAt.delete(current.id);
              catAutoRefreshing.delete(current.id);
              clearRenderedCatSummaryPills(current.id);
              await refreshAsync();
              confirmChange('已移除 ' + current.label);
            });
          };
          dialog.showModal();
          dialog.querySelector<HTMLButtonElement>('button[value="cancel"]')?.focus();
        },
        { danger: true }
      );

      moreMenu.append(menuSep, removeItem);

      moreBtn.addEventListener('mousedown', (event: MouseEvent) => {
        if (openMoreMenuId === connectionId) {
          event.preventDefault();
        }
      });
      moreBtn.addEventListener('click', (event: MouseEvent) => {
        event.stopPropagation();
        if (openMoreMenuId === connectionId) {
          closeAllMoreMenus(false);
        } else {
          openMoreMenu(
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
          openMoreMenu(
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
          closeAllMoreMenus(true);
        } else if (event.key === 'Tab') {
          closeAllMoreMenus(false);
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
      if (pendingEnabledToggleIds.has(connectionId)) {
        enableSwitch.disabled = true;
        enableSwitch.setAttribute('aria-busy', 'true');
      }
      enableSwitch.addEventListener('change', () => {
        if (pendingEnabledToggleIds.has(connectionId)) {
          enableSwitch.checked = latestConnection().enabled !== false;
          return;
        }
        const nextEnabled = enableSwitch.checked;
        void (async () => {
          pendingEnabledToggleIds.add(connectionId);
          enableSwitch.disabled = true;
          enableSwitch.setAttribute('aria-busy', 'true');
          feedback.textContent = '';
          try {
            if (!api?.put) throw new Error('当前客户端不支持切换来源状态');
            const current = latestConnection();
            await api.put('/api/connections/' + current.id + '/enabled', {
              enabled: nextEnabled,
            });
            current.enabled = nextEnabled;
            syncEnableSwitchMeta(nextEnabled);
            if (nextEnabled) {
              delete row.dataset.disabled;
            } else {
              row.dataset.disabled = 'true';
            }
            signature = JSON.stringify([oauthMarketAllowed, connections]);
            if (clientConnectDrawer.open) renderClientConnectDrawer();
            await refreshAsync();
            onCatRelayConfigChangedCb?.({ kind: 'bridge' });
            confirmChange(
              nextEnabled ? current.label + ' 已恢复启用' : current.label + ' 已暂停使用'
            );
          } catch (error) {
            const reverted = !nextEnabled;
            enableSwitch.checked = reverted;
            syncEnableSwitchMeta(reverted);
            feedback.textContent = getErrorMessage(error);
            feedback.hidden = false;
          } finally {
            pendingEnabledToggleIds.delete(connectionId);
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

      const diagBox = renderDiagnosticsBox(connection);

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
        const useModel = button('调试模型', () => openModelTest(model.id, useModel), 'play');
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
            openModelList === connection.id ? expandedModelQueries.get(connection.id) || '' : '';

          const applyFilter = (): void => {
            const rawQuery = searchInput.value;
            if (rawQuery) expandedModelQueries.set(connection.id, rawQuery);
            else expandedModelQueries.delete(connection.id);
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
            connection.base || catRelayConfig?.effective_gateway_url,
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
      rows.append(row);
    }

    list.replaceChildren(rows);
    updateModelResults();
    syncCooldownTimer();
  }

  function rowSummary(id: string | undefined): HTMLButtonElement | null {
    if (!id) return null;
    return list.querySelector<HTMLButtonElement>(
      '[data-id="' + CSS.escape(id) + '"] .connection-heading'
    );
  }

  // =========================================================================
  // SLIDE-OVER DRAWER (ADD / EDIT)
  // =========================================================================
  const authSelect = requireById<HTMLSelectElement>('connection-auth');
  const officialApiProviderGroup = byId<HTMLDivElement>('official-api-provider-group');
  const officialApiProviderSegmented = byId<HTMLDivElement>('official-api-provider-segmented');
  const officialApiProviderHint = byId<HTMLElement>('official-api-provider-hint');

  let drawerOfficialProvider: OfficialApiProvider = 'openai';
  let savingConnection = false;

  const agyAuthGroup = requireById<HTMLDivElement>('agy-auth-group');
  const agyAuthSegmented = requireById<HTMLDivElement>('agy-auth-segmented');
  const catKeyModeGroup = byId<HTMLDivElement>('cat-key-mode-group');
  const catKeyModeSegmented = byId<HTMLDivElement>('cat-key-mode-segmented');
  const catKeyModeHint = byId<HTMLElement>('cat-key-mode-hint');
  let drawerCatKeyMode: CatKeyMode = 'global';
  const submitConnection = requireQuery<HTMLButtonElement>(form, 'button[type="submit"]');
  const reauthorize = requireById<HTMLButtonElement>('connection-reauthorize');
  const networkPolicyBox = requireById<HTMLDivElement>('connection-network-policy');
  const policyCompactBar = byId<HTMLDivElement>('policy-compact-bar');
  const policyCompactSummary = byId<HTMLSpanElement>('policy-compact-summary');
  const policyCompactToggle = byId<HTMLButtonElement>('policy-compact-toggle');
  const policyCardBody = byId<HTMLDivElement>('policy-card-body');
  const policyCollapseBtn = byId<HTMLButtonElement>('policy-collapse-btn');
  const egressSegmented = requireById<HTMLDivElement>('egress-mode-segmented');
  const egressModeDesc = byId<HTMLParagraphElement>('egress-mode-desc');
  const egressModeSelect = requireById<HTMLSelectElement>('connection-egress-mode');
  const catRelayFields = requireById<HTMLDivElement>('connection-cat-relay-fields');
  const drawerCatStatusBar = requireById<HTMLDivElement>('drawer-cat-status-bar');
  const drawerCatStatusText = requireById<HTMLSpanElement>('drawer-cat-status-text');
  const drawerCatStatusBadge = byId<HTMLSpanElement>('drawer-cat-status-badge');
  const drawerCatQuickToggle = requireById<HTMLButtonElement>('drawer-cat-quick-toggle');
  const drawerCatRefreshBtn = requireById<HTMLButtonElement>('drawer-cat-refresh-regions');
  const drawerCatOpenSettingsBtn = requireById<HTMLButtonElement>('drawer-cat-open-settings');
  const drawerCatQuickConfig = requireById<HTMLDivElement>('drawer-cat-quick-config');
  const drawerCatQuickGateway = requireById<HTMLInputElement>('drawer-cat-quick-gateway');
  const drawerCatQuickKey = requireById<HTMLInputElement>('drawer-cat-quick-key');
  const drawerCatQuickKeyToggle = byId<HTMLButtonElement>('drawer-cat-quick-key-toggle');
  const drawerCatQuickSave = requireById<HTMLButtonElement>('drawer-cat-quick-save');
  const drawerCatQuickFeedback = byId<HTMLSpanElement>('drawer-cat-quick-feedback');
  const catRegionSelect = requireById<HTMLSelectElement>('connection-cat-region');
  const catRegionHint = byId<HTMLElement>('connection-cat-region-hint');
  const proxyUrlField = requireById<HTMLDivElement>('connection-proxy-url-field');
  const proxyUrlInput = requireById<HTMLInputElement>('connection-proxy-url');
  const strictLockRow = requireById<HTMLLabelElement>('connection-strict-lock-row');
  const strictLockInput = requireById<HTMLInputElement>('connection-strict-lock');
  const ipProbeInput = requireById<HTMLInputElement>('connection-ip-probe');
  const policyAdvancedDetails = requireById<HTMLDetailsElement>('policy-advanced-details');
  const enabledRow = requireById<HTMLLabelElement>('connection-enabled-row');
  const enabledInput = requireById<HTMLInputElement>('connection-enabled');
  const agySection = requireById<HTMLDivElement>('connection-antigravity');
  const agyMetaBox = requireById<HTMLDListElement>('antigravity-saved-meta');
  const agySecretHint = requireById<HTMLDivElement>('antigravity-secret-hint');
  const agyPendingBox = requireById<HTMLDivElement>('connection-antigravity-pending');
  const agyFlowHint = requireById<HTMLParagraphElement>('agy-flow-hint');
  const agyOpenBrowser = requireById<HTMLButtonElement>('agy-open-browser');
  const agyCopyUrl = requireById<HTMLButtonElement>('agy-copy-url');
  const agyManualToggle = byId<HTMLButtonElement>('agy-manual-toggle');
  const agyCancelAuth = byId<HTMLButtonElement>('agy-cancel-auth');
  const agyCallbackInput = requireById<HTMLInputElement>('agy-callback');
  const agySubmitCallback = requireById<HTMLButtonElement>('agy-submit-callback');
  const agySwitchGemini = requireById<HTMLButtonElement>('antigravity-switch-gemini');
  const codexPendingBox = requireById<HTMLDivElement>('connection-device-pending');
  const codexManualToggle = byId<HTMLButtonElement>('codex-manual-toggle');
  const codexCancelAuth = byId<HTMLButtonElement>('codex-cancel-auth');
  const codexCopyCode = byId<HTMLButtonElement>('codex-copy-code');
  const claudeSection = byId<HTMLDivElement>('connection-claude');
  const claudeMetaBox = byId<HTMLDListElement>('claude-saved-meta');
  const claudePendingBox = byId<HTMLDivElement>('connection-claude-pending');
  const claudeWaitStatus = byId<HTMLParagraphElement>('claude-wait-status');
  const claudeFlowHint = byId<HTMLParagraphElement>('claude-flow-hint');
  const claudeCopyUrl = byId<HTMLButtonElement>('claude-copy-url');
  const claudeOpenBrowser = byId<HTMLButtonElement>('claude-open-browser');
  const claudeCodeInput = byId<HTMLInputElement>('claude-code-input');
  const claudeCodeToggle = byId<HTMLButtonElement>('claude-code-toggle');
  const claudeCancelAuth = byId<HTMLButtonElement>('claude-cancel-auth');
  const claudeCompleteAuth = byId<HTMLButtonElement>('claude-complete-auth');

  let deviceAttempt: DeviceAttempt | null = null;
  let antigravityAttempt: AntigravityAttempt | null = null;
  let claudeAttempt: ClaudeAttempt | null = null;
  let openCatRelaySettingsCb: OpenCatRelaySettingsHandler | null = null;
  let onCatRelayConfigChangedCb: CatRelayConfigChangedHandler | null = null;

  // Live global CAT relay config & discovered regions state
  const CAT_RELAY_REGIONS_TTL_MS = 60_000;
  let catRelayConfig: CatRelayConfig | null = null;
  let catRelayRegions: CatRelayRegionsResponse | null = null;
  let catRelayLoading = false;
  let catRelayLoadSeq = 0;
  let catRelayLoaded = false;
  let catRelayLoadedAt = 0;
  let drawerSavedCatRegion = '';
  let drawerSavedCatGatewayUrl = '';
  let drawerSavedCatAccountSlot = '';
  let drawerSavedStrictLock: boolean | null = null;
  let drawerSavedEgressMode = '';
  let drawerUserPickedRegion = '';
  let editingHasLegacyCatKey = false;
  let drawerCatQuickOpen = false;
  let policyUserExpanded = false;
  let egressModeUserTouched = false;
  let catRelayPrefetched = false;
  let catRelayPrefetchPromise: Promise<void> | null = null;
  let catRelayUpgradeOnPrefetch = false;

  function isCatRelayCacheFresh(): boolean {
    return (
      catRelayLoaded &&
      Boolean(catRelayRegions?.ok) &&
      catRelayLoadedAt > 0 &&
      Date.now() - catRelayLoadedAt < CAT_RELAY_REGIONS_TTL_MS
    );
  }

  function syncPolicyCompactState(): void {
    if (!policyCompactBar || !policyCardBody || !networkPolicyBox) return;
    const mode = egressModeSelect.value;
    const selectedRegionId = catRegionSelect.value.trim().toLowerCase();
    const regionLabel = selectedRegionId ? formatCatRegion(selectedRegionId) : '';
    const baseEligible =
      !editing &&
      !networkPolicyBox.hidden &&
      mode === 'cat_relay' &&
      Boolean(catRelayConfig?.ready) &&
      !drawerCatQuickOpen;
    const hasResolvedRegion = Boolean(catRelayRegions?.ok) && Boolean(selectedRegionId);
    const canCollapse = baseEligible && (hasResolvedRegion || catRelayLoading);
    if (policyCompactSummary) {
      if (hasResolvedRegion) {
        policyCompactSummary.textContent =
          '网络出口：固定出口' + (regionLabel ? '（' + regionLabel + '）' : '');
      } else if (catRelayLoading) {
        policyCompactSummary.textContent = '网络出口：固定出口（正在读取区域…）';
      } else {
        policyCompactSummary.textContent =
          '网络出口：固定出口' + (regionLabel ? '（' + regionLabel + '）' : '');
      }
    }
    const collapsed = canCollapse && !policyUserExpanded;
    policyCompactBar.hidden = !collapsed;
    policyCardBody.hidden = collapsed;
    if (policyCompactToggle) policyCompactToggle.setAttribute('aria-expanded', String(!collapsed));
    if (policyCollapseBtn) policyCollapseBtn.hidden = !canCollapse;
    if (collapsed) networkPolicyBox.dataset.compact = 'true';
    else delete networkPolicyBox.dataset.compact;
  }

  policyCompactToggle?.addEventListener('click', () => {
    policyUserExpanded = true;
    syncPolicyCompactState();
  });
  policyCollapseBtn?.addEventListener('click', () => {
    policyUserExpanded = false;
    syncPolicyCompactState();
  });

  function defaultEgressModeForOAuthAccount(): EgressMode {
    return catRelayConfig?.ready ? 'cat_relay' : 'inherit_workspace';
  }

  async function prefetchCatRelayReady(upgradeAddForm = false): Promise<void> {
    if (!api) return;
    if (upgradeAddForm) catRelayUpgradeOnPrefetch = true;
    if (catRelayPrefetchPromise) return catRelayPrefetchPromise;

    const runPrefetch = (async () => {
      const startSeq = catRelayLoadSeq;
      try {
        const cfg = await api<CatRelayConfig>('/api/cat-relay/config');
        if (startSeq !== catRelayLoadSeq) return;
        catRelayConfig = cfg;
        catRelayPrefetched = true;
        const wantUpgrade = upgradeAddForm || catRelayUpgradeOnPrefetch;
        catRelayUpgradeOnPrefetch = false;
        const shouldUpgrade =
          wantUpgrade &&
          !editing &&
          wizard.open &&
          (drawerCategory === 'agy' || drawerCategory === 'codex' || drawerCategory === 'claude') &&
          !egressModeUserTouched &&
          Boolean(cfg?.ready) &&
          egressModeSelect.value === 'inherit_workspace';

        if (cfg?.ready) {
          const hasValidCache = catRelayLoaded && Boolean(catRelayRegions?.ok);
          if (isCatRelayCacheFresh()) {
            if (shouldUpgrade) {
              setEgressMode('cat_relay');
            } else if (wizard.open && egressModeSelect.value === 'cat_relay') {
              renderDrawerCatStatusAndRegions();
            }
            return;
          }

          const seq = ++catRelayLoadSeq;
          const silentPrefetch = hasValidCache;
          if (!silentPrefetch) {
            catRelayLoading = true;
          }
          if (shouldUpgrade) {
            setEgressMode('cat_relay');
          } else if (wizard.open && egressModeSelect.value === 'cat_relay') {
            renderDrawerCatStatusAndRegions();
          }

          try {
            const res = await api<CatRelayRegionsResponse>('/api/cat-relay/regions');
            if (seq !== catRelayLoadSeq) return;
            catRelayRegions = res;
            catRelayLoaded = true;
            catRelayLoadedAt = Date.now();
          } catch (error) {
            if (seq !== catRelayLoadSeq) return;
            if (!silentPrefetch) {
              catRelayRegions = {
                ok: false,
                configured: Boolean(catRelayConfig?.ready),
                regions: [],
                error: getErrorMessage(error),
              };
            }
          } finally {
            if (seq === catRelayLoadSeq) {
              if (!silentPrefetch) {
                catRelayLoading = false;
              }
              if (wizard.open && egressModeSelect.value === 'cat_relay') {
                renderDrawerCatStatusAndRegions();
              }
            }
          }
        } else {
          const seq = ++catRelayLoadSeq;
          catRelayRegions = {
            ok: false,
            configured: false,
            regions: [],
            error: '尚未配置全局 CAT 凭据',
          };
          catRelayLoaded = true;
          catRelayLoadedAt = Date.now();
          if (seq === catRelayLoadSeq && wizard.open && egressModeSelect.value === 'cat_relay') {
            renderDrawerCatStatusAndRegions();
          }
        }
      } catch {
        // Silent best-effort prefetch; inherit_workspace stays safe default.
      }
    })();

    catRelayPrefetchPromise = runPrefetch;
    try {
      await runPrefetch;
    } finally {
      if (catRelayPrefetchPromise === runPrefetch) {
        catRelayPrefetchPromise = null;
      }
    }
  }

  function setDrawerCatQuickFeedback(text: string, tone = ''): void {
    if (!drawerCatQuickFeedback) return;
    drawerCatQuickFeedback.textContent = text || '';
    if (tone) drawerCatQuickFeedback.dataset.tone = tone;
    else drawerCatQuickFeedback.removeAttribute('data-tone');
  }

  function syncDrawerCatQuickKeyToggle(): void {
    if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
    const hasValue = drawerCatQuickKey.value.length > 0;
    if (!hasValue && drawerCatQuickKey.type !== 'password') {
      showDrawerCatQuickKey(false);
    }
    drawerCatQuickKeyToggle.hidden = !hasValue;
    drawerCatQuickKeyToggle.disabled = drawerCatQuickKey.disabled || !hasValue;
  }

  function showDrawerCatQuickKey(visible: boolean): void {
    if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
    const effective = Boolean(visible) && drawerCatQuickKey.value.length > 0;
    drawerCatQuickKey.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏 CAT API Key' : '显示 CAT API Key';
    drawerCatQuickKeyToggle.title = label;
    drawerCatQuickKeyToggle.setAttribute('aria-label', label);
    drawerCatQuickKeyToggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(drawerCatQuickKeyToggle, effective ? 'eyeOff' : 'eye');
  }

  drawerCatQuickKey.addEventListener('input', syncDrawerCatQuickKeyToggle);
  drawerCatQuickKeyToggle?.addEventListener('click', () => {
    if (!drawerCatQuickKey.disabled && drawerCatQuickKey.value.length > 0) {
      showDrawerCatQuickKey(drawerCatQuickKey.type === 'password');
    }
  });
  syncDrawerCatQuickKeyToggle();

  function setPolicyDisabled(disabled: boolean): void {
    networkPolicyBox.dataset.disabled = String(Boolean(disabled));
    for (const el of networkPolicyBox.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement
    >('input, button, select')) {
      el.disabled = Boolean(disabled);
    }
    if (!disabled) {
      const hasRealRegion = [...catRegionSelect.options].some((opt) => !opt.disabled && opt.value);
      catRegionSelect.disabled = !hasRealRegion;
    }
    syncDrawerCatQuickKeyToggle();
  }

  function renderDrawerCatStatusAndRegions(): void {
    const cfg = catRelayConfig;
    const res = catRelayRegions;

    if (catRelayLoading) {
      drawerCatStatusBar.dataset.state = 'loading';
      drawerCatStatusText.textContent = '正在读取 CAT 配置…';
      drawerCatStatusBar.title = '正在读取固定出口配置与在线区域…';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = '';
        drawerCatStatusBadge.hidden = true;
      }
      drawerCatRefreshBtn.hidden = true;
      drawerCatQuickToggle.hidden = true;
      drawerCatOpenSettingsBtn.textContent = '设置';
    } else if (cfg?.ready) {
      const host = formatHost(cfg.effective_gateway_url) || 'token.opendot.pro';
      const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';
      const badgeText =
        cfg.token_source === 'bound_node' ? '已绑定节点' : masked || '全局 CAT API Key';
      const authFailed = Boolean(res && res.configured && !res.ok);
      drawerCatStatusBar.dataset.state = authFailed ? 'warn' : 'ready';
      drawerCatStatusText.textContent = authFailed ? host + '（校验失败）' : host;
      drawerCatStatusBar.title =
        '已接入 ' + host + '（' + badgeText + (authFailed ? '，校验未通过' : '') + '）';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = badgeText;
        drawerCatStatusBadge.hidden = false;
      }
      drawerCatRefreshBtn.hidden = false;
      drawerCatQuickConfig.hidden = !drawerCatQuickOpen;
      if (authFailed) {
        drawerCatQuickToggle.hidden = false;
        drawerCatQuickToggle.textContent = drawerCatQuickOpen ? '收起' : '更换 CAT API Key';
      } else {
        drawerCatQuickToggle.hidden = !drawerCatQuickOpen;
        drawerCatQuickToggle.textContent = '收起';
      }
      drawerCatOpenSettingsBtn.textContent = '设置';
      if (!drawerCatQuickGateway.value.trim()) {
        drawerCatQuickGateway.value =
          cfg.gateway_url || cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      }
      drawerCatQuickKey.placeholder = masked
        ? '已配置 ' + masked + '（留空保持不变）'
        : '粘贴 CAT API Key (sk-...)';
    } else {
      drawerCatStatusBar.dataset.state = 'warn';
      drawerCatStatusText.textContent = '未配置 CAT 凭据';
      drawerCatStatusBar.title = '尚未配置全局 CAT 凭据';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = '';
        drawerCatStatusBadge.hidden = true;
      }
      drawerCatRefreshBtn.hidden = true;
      drawerCatQuickConfig.hidden = !drawerCatQuickOpen;
      drawerCatQuickToggle.hidden = false;
      drawerCatQuickToggle.textContent = drawerCatQuickOpen ? '收起' : '快速配置';
      drawerCatOpenSettingsBtn.textContent = '设置';
      if (!drawerCatQuickGateway.value.trim()) {
        drawerCatQuickGateway.value =
          cfg?.gateway_url || cfg?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      }
      drawerCatQuickKey.placeholder = '粘贴 CAT API Key (sk-...)';
    }

    const liveRegions =
      res?.ok && res?.enabled && Array.isArray(res.regions) ? res.regions : [];
    const defaultRegion = String(res?.default_region || '').trim().toLowerCase();
    const savedRegion = drawerSavedCatRegion;
    const picked = drawerUserPickedRegion;

    catRegionSelect.replaceChildren();
    const policyLocked = networkPolicyBox.dataset.disabled === 'true';

    if (liveRegions.length > 0) {
      const liveIds = new Set<string>();
      for (const reg of liveRegions) {
        const id = String(reg.id || '').trim().toLowerCase();
        if (!id || liveIds.has(id)) continue;
        liveIds.add(id);
        const opt = document.createElement('option');
        opt.value = id;
        const labelText = reg.label || formatCatRegion(id);
        const hasCount = typeof reg.count === 'number' && Number.isFinite(reg.count);
        const isDef = Boolean(defaultRegion && id === defaultRegion);
        const suffixParts: string[] = [];
        if (hasCount) suffixParts.push(reg.count + ' 条可用');
        if (isDef) suffixParts.push('默认');
        opt.textContent =
          suffixParts.length > 0 ? labelText + '（' + suffixParts.join('，') + '）' : labelText;
        catRegionSelect.append(opt);
      }
      if (savedRegion && !liveIds.has(savedRegion)) {
        const lockedOpt = document.createElement('option');
        lockedOpt.value = savedRegion;
        lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用，已锁定）';
        catRegionSelect.prepend(lockedOpt);
      }
      const targetVal =
        picked && [...catRegionSelect.options].some((o) => o.value === picked)
          ? picked
          : savedRegion && [...catRegionSelect.options].some((o) => o.value === savedRegion)
            ? savedRegion
            : defaultRegion && liveIds.has(defaultRegion)
              ? defaultRegion
              : catRegionSelect.options[0]?.value ?? '';
      catRegionSelect.value = targetVal;
      catRegionSelect.disabled = policyLocked;
      if (catRegionHint) {
        catRegionHint.textContent =
          savedRegion && !liveIds.has(savedRegion)
            ? '当前区域暂时离线，已保留原区域（也可改选其他在线区域）。'
            : '所选区域不可用时，请求将停止，不会切换区域或直连。';
      }
    } else if (savedRegion) {
      const lockedOpt = document.createElement('option');
      lockedOpt.value = savedRegion;
      lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用，已锁定）';
      catRegionSelect.append(lockedOpt);
      catRegionSelect.value = savedRegion;
      catRegionSelect.disabled = policyLocked;
      if (catRegionHint) {
        catRegionHint.textContent = res?.error
          ? res.error + '；已保留原区域。'
          : '网关暂未返回在线区域，已保留原区域。';
      }
    } else {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.disabled = true;
      placeholder.selected = true;
      if (catRelayLoading) {
        placeholder.textContent = '正在检测在线区域…';
      } else if (!cfg?.ready) {
        placeholder.textContent = '请先配置 CAT 凭据';
      } else {
        placeholder.textContent = '网关暂无可用区域';
      }
      catRegionSelect.append(placeholder);
      catRegionSelect.disabled = true;
      if (catRegionHint) {
        catRegionHint.textContent = catRelayLoading
          ? '正在查询可用区域…'
          : !cfg?.ready
            ? '配置 CAT 账号后可选择出口区域。'
            : res?.error || '当前没有在线的固定出口节点，请稍后刷新重试。';
      }
    }
    syncPolicyCompactState();
  }

  async function loadDrawerCatRelay(force = false, silent = false): Promise<void> {
    if (!api) return;
    const hasValidCache = catRelayLoaded && Boolean(catRelayRegions?.ok);
    if (!force) {
      if (catRelayLoading) {
        renderDrawerCatStatusAndRegions();
        return;
      }
      if (hasValidCache) {
        renderDrawerCatStatusAndRegions();
        if (!isCatRelayCacheFresh()) {
          void loadDrawerCatRelay(true, true);
        }
        return;
      }
    }
    if (silent && catRelayLoading) return;
    const effectiveSilent = Boolean(silent && hasValidCache);
    const seq = ++catRelayLoadSeq;
    if (!effectiveSilent) {
      catRelayLoading = true;
      renderDrawerCatStatusAndRegions();
    }
    try {
      const cfg = await api<CatRelayConfig>('/api/cat-relay/config');
      if (seq !== catRelayLoadSeq) return;
      catRelayConfig = cfg;
      catRelayPrefetched = true;
      if (cfg?.ready) {
        const res = await api<CatRelayRegionsResponse>('/api/cat-relay/regions');
        if (seq !== catRelayLoadSeq) return;
        catRelayRegions = res;
      } else {
        catRelayRegions = {
          ok: false,
          configured: false,
          regions: [],
          error: '尚未配置全局 CAT 凭据',
        };
      }
      catRelayLoaded = true;
      catRelayLoadedAt = Date.now();
    } catch (error) {
      if (seq !== catRelayLoadSeq) return;
      if (!effectiveSilent) {
        catRelayRegions = {
          ok: false,
          configured: Boolean(catRelayConfig?.ready),
          regions: [],
          error: getErrorMessage(error),
        };
      }
    } finally {
      if (seq === catRelayLoadSeq) {
        if (!effectiveSilent) {
          catRelayLoading = false;
        }
        if (!effectiveSilent || (wizard.open && egressModeSelect.value === 'cat_relay')) {
          renderDrawerCatStatusAndRegions();
        }
      }
    }
  }

  catRegionSelect.addEventListener('change', () => {
    drawerUserPickedRegion = catRegionSelect.value.trim().toLowerCase();
    if (formError.textContent?.includes('出口区域')) formError.textContent = '';
    syncPolicyCompactState();
  });

  drawerCatRefreshBtn.addEventListener('click', () => {
    policyUserExpanded = true;
    void loadDrawerCatRelay(true, false);
  });

  drawerCatQuickToggle.addEventListener('click', () => {
    drawerCatQuickOpen = !drawerCatQuickOpen;
    renderDrawerCatStatusAndRegions();
    if (drawerCatQuickOpen) {
      setDrawerCatQuickFeedback('');
      (drawerCatQuickGateway.value.trim() ? drawerCatQuickKey : drawerCatQuickGateway).focus();
    }
  });

  drawerCatOpenSettingsBtn.addEventListener('click', async () => {
    if (wizard.open) await connectionPanel.close(false);
    openCatRelaySettingsCb?.();
  });

  drawerCatQuickSave.addEventListener('click', async () => {
    if (!api?.put) return;
    const sessionSeq = formSessionSeq;
    const gw = drawerCatQuickGateway.value.trim();
    const key = drawerCatQuickKey.value.trim();
    if (!key && !catRelayConfig?.ready) {
      setDrawerCatQuickFeedback('请填写 CAT API Key', 'error');
      drawerCatQuickKey.focus();
      return;
    }
    drawerCatQuickSave.disabled = true;
    setDrawerCatQuickFeedback('正在保存并验证…');
    try {
      const payload: { gateway_url: string; api_key?: string } = { gateway_url: gw };
      if (key) payload.api_key = key;
      const updated = await api.put<CatRelayConfig>('/api/cat-relay/config', payload);
      catRelayConfig = updated;
      onCatRelayConfigChangedCb?.({ kind: 'config' });
      void refreshAsync().catch(() => {});
      if (sessionSeq !== formSessionSeq) return;
      drawerCatQuickKey.value = '';
      showDrawerCatQuickKey(false);
      syncDrawerCatQuickKeyToggle();
      formError.textContent = '';
      drawerCatQuickOpen = true;

      if (updated?.ready) {
        const seq = ++catRelayLoadSeq;
        const hasBuyerKey = Boolean(updated.has_api_key || updated.token_source === 'api_key');
        const regionsPromise: Promise<CatRelayRegionsResponse> = api<CatRelayRegionsResponse>('/api/cat-relay/regions')
          .catch((probeErr: unknown): CatRelayRegionsResponse => ({
            ok: false,
            configured: true,
            regions: [],
            error: getErrorMessage(probeErr),
          }));
        if (hasBuyerKey) {
          let summary: {
            configured?: boolean;
            balance_ok?: boolean;
            preferences_ok?: boolean;
            error?: string | null;
          } | null = null;
          try {
            summary = await api('/api/cat-platform/account-summary');
          } catch (sumErr: unknown) {
            summary = { configured: false, error: getErrorMessage(sumErr) };
          }
          const probeRes = await regionsPromise;
          if (seq === catRelayLoadSeq) {
            catRelayRegions = probeRes;
            catRelayLoaded = true;
            catRelayLoadedAt = Date.now();
            catRelayLoading = false;
            if (sessionSeq === formSessionSeq) renderDrawerCatStatusAndRegions();
          }
          if (sessionSeq !== formSessionSeq) return;
          const buyerVerified = Boolean(summary?.configured && (summary.balance_ok || summary.preferences_ok));
          if (buyerVerified) {
            if (probeRes?.ok) {
              const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
              setDrawerCatQuickFeedback('✓ CAT 账号已连接，发现 ' + count + ' 个在线区域', 'ok');
            } else {
              const regionReason = probeRes?.error || '固定出口区域探测暂不可用';
              setDrawerCatQuickFeedback('✓ CAT 账号已连接（固定出口区域暂不可用：' + regionReason + '）', 'ok');
            }
          } else {
            const reason = summary?.error || '无法验证 CAT API Key，请检查密钥是否有效';
            setDrawerCatQuickFeedback('已保存，但 CAT 账号校验未通过：' + reason, 'error');
          }
        } else {
          const probeRes = await regionsPromise;
          if (seq === catRelayLoadSeq) {
            catRelayRegions = probeRes;
            catRelayLoaded = true;
            catRelayLoadedAt = Date.now();
            catRelayLoading = false;
            if (sessionSeq === formSessionSeq) renderDrawerCatStatusAndRegions();
          }
          if (sessionSeq !== formSessionSeq) return;
          if (probeRes?.ok) {
            const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
            setDrawerCatQuickFeedback('✓ 已保存并验证通过，发现 ' + count + ' 个在线区域', 'ok');
          } else {
            const reason = probeRes?.error || '无法连通 CAT 网关';
            setDrawerCatQuickFeedback('已保存，但账号验证失败：' + reason, 'error');
          }
        }
      } else {
        catRelayRegions = {
          ok: false,
          configured: false,
          regions: [],
          error: '尚未配置全局 CAT 凭据',
        };
        catRelayLoaded = true;
        catRelayLoadedAt = Date.now();
        if (sessionSeq === formSessionSeq) {
          renderDrawerCatStatusAndRegions();
          setDrawerCatQuickFeedback('已保存网关地址（尚未配置 CAT API Key）', 'warn');
        }
      }
    } catch (error) {
      if (sessionSeq === formSessionSeq) {
        setDrawerCatQuickFeedback('保存失败：' + getErrorMessage(error), 'error');
      }
    } finally {
      if (sessionSeq === formSessionSeq) {
        drawerCatQuickSave.disabled = false;
      }
    }
  });

  function setEgressMode(mode: string | undefined): void {
    const clean: EgressMode = isEgressMode(mode) ? mode : 'inherit_workspace';
    egressModeSelect.value = clean;
    for (const btn of egressSegmented.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === clean));
    }
    updateNetworkPolicyFields();
  }

  for (const btn of egressSegmented.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
    btn.addEventListener('click', () => {
      egressModeUserTouched = true;
      setEgressMode(btn.dataset.mode);
    });
  }

  function updateNetworkPolicyFields(): void {
    const showBox = !networkPolicyBox.hidden;
    const mode = egressModeSelect.value;
    const isCatRelay = mode === 'cat_relay';
    const dedicated = mode === 'dedicated_proxy';
    if (egressModeDesc) {
      egressModeDesc.textContent = EGRESS_MODE_DESCRIPTIONS[mode] || '';
    }
    catRelayFields.hidden = !isCatRelay;
    proxyUrlField.hidden = !dedicated;
    proxyUrlInput.required = showBox && dedicated;
    proxyUrlInput.setCustomValidity('');
    strictLockRow.hidden = !dedicated;
    if (showBox && isCatRelay) {
      if (catRelayLoaded && catRelayRegions?.ok) {
        renderDrawerCatStatusAndRegions();
        if (!isCatRelayCacheFresh()) {
          void loadDrawerCatRelay(true, true);
        }
        return;
      }
      void loadDrawerCatRelay(false, false);
      return;
    }
    syncPolicyCompactState();
  }

  proxyUrlInput.addEventListener('input', () => {
    proxyUrlInput.setCustomValidity('');
    if (formError.textContent?.includes('代理地址')) formError.textContent = '';
  });
  proxyUrlInput.addEventListener('invalid', () => {
    if (proxyUrlInput.required && !proxyUrlInput.value.trim()) {
      const msg =
        '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」';
      proxyUrlInput.setCustomValidity(msg);
      formError.textContent = msg;
    }
  });

  function validatePolicyBeforeSubmit(): boolean {
    if (networkPolicyBox.hidden) return true;
    const mode = egressModeSelect.value;
    if (mode === 'dedicated_proxy' && !proxyUrlInput.value.trim()) {
      const msg =
        '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」';
      formError.textContent = msg;
      proxyUrlInput.focus();
      return false;
    }
    if (mode === 'cat_relay') {
      if (catRelayLoading) {
        formError.textContent = '正在检测 CAT 在线区域，请稍候再试';
        return false;
      }
      if (!catRelayConfig?.ready && !editingHasLegacyCatKey) {
        formError.textContent =
          '尚未配置全局 CAT 凭据，请先在上方快速配置或前往' + settingsPageName() + '配置';
        drawerCatQuickOpen = true;
        renderDrawerCatStatusAndRegions();
        drawerCatQuickKey.focus();
        return false;
      }
      if (!catRegionSelect.value.trim()) {
        formError.textContent =
          '当前 CAT 网关暂无可用出口区域，请先检查全局 CAT 配置或点击「刷新」重试';
        return false;
      }
    }
    return true;
  }

  function populateNetworkPolicy(
    policy: NetworkPolicy | null | undefined,
    defaultMode: EgressMode = 'inherit_workspace',
    defaultStrict = true,
    hasCatRelayKey = false
  ): void {
    const mode = policy?.mode || defaultMode;
    egressModeUserTouched = false;
    editingHasLegacyCatKey = Boolean(hasCatRelayKey);
    drawerSavedEgressMode = mode;
    drawerSavedStrictLock =
      typeof policy?.strict_egress_lock === 'boolean' ? policy.strict_egress_lock : null;
    drawerSavedCatRegion =
      mode === 'cat_relay' ? String(policy?.region || '').trim().toLowerCase() : '';
    drawerSavedCatGatewayUrl =
      mode === 'cat_relay' ? String(policy?.gateway_url || '').trim() : '';
    drawerSavedCatAccountSlot =
      mode === 'cat_relay' ? String(policy?.account_slot || '').trim() : '';
    drawerUserPickedRegion = '';
    drawerCatQuickOpen = false;
    policyUserExpanded = false;
    drawerCatQuickConfig.hidden = true;
    drawerCatQuickKey.value = '';
    showDrawerCatQuickKey(false);
    syncDrawerCatQuickKeyToggle();
    setDrawerCatQuickFeedback('');
    proxyUrlInput.value = mode === 'dedicated_proxy' ? policy?.proxy_url || '' : '';
    strictLockInput.checked = policy?.strict_egress_lock ?? defaultStrict;
    ipProbeInput.value = policy?.ip_probe_url || '';
    policyAdvancedDetails.open = Boolean(policy?.ip_probe_url);
    setEgressMode(mode);
    if (mode === 'cat_relay' && networkPolicyBox.hidden && catRelayLoaded && catRelayRegions?.ok) {
      renderDrawerCatStatusAndRegions();
    }
  }

  function readNetworkPolicy(): NetworkPolicy {
    const mode = egressModeSelect.value || 'inherit_workspace';
    let strictLock: boolean;
    if (mode === 'cat_relay') {
      strictLock = true;
    } else if (mode === 'direct') {
      strictLock =
        editing && drawerSavedEgressMode === 'direct' && drawerSavedStrictLock !== null
          ? drawerSavedStrictLock
          : false;
    } else if (mode === 'inherit_workspace') {
      strictLock =
        editing && drawerSavedStrictLock !== null
          ? drawerSavedStrictLock
          : Boolean(strictLockInput.checked);
    } else {
      strictLock = Boolean(strictLockInput.checked);
    }
    const policy: NetworkPolicy = {
      mode,
      strict_egress_lock: strictLock,
    };
    if (mode === 'dedicated_proxy') {
      policy.proxy_url = normalizeProxyUrl(proxyUrlInput.value);
    } else if (mode === 'cat_relay') {
      policy.gateway_url = drawerSavedCatGatewayUrl || '';
      const region = catRegionSelect.value.trim().toLowerCase() || drawerSavedCatRegion;
      if (region) policy.region = region;
      if (drawerSavedCatAccountSlot) policy.account_slot = drawerSavedCatAccountSlot;
    }
    const probe = ipProbeInput.value.trim();
    if (probe) policy.ip_probe_url = probe;
    return policy;
  }

  function applyOfficialProvider(provider: string | undefined): void {
    const key: OfficialApiProvider = isOfficialApiProvider(provider) ? provider : 'openai';
    const preset = OFFICIAL_API_PRESETS[key];
    const providerChanged = key !== drawerOfficialProvider;
    drawerOfficialProvider = key;
    if (officialApiProviderSegmented) {
      for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-official-provider]'
      )) {
        btn.setAttribute('aria-pressed', String(btn.dataset.officialProvider === key));
      }
    }
    authSelect.value = preset.auth;
    protocolSelect.value = preset.protocol;
    baseInput.value = preset.base;
    if (providerChanged) {
      keyInput.value = '';
      showKey(false);
      syncKeyToggle();
    }
    if (!editing) {
      const curLabel = labelInput.value.trim();
      if (!curLabel || OFFICIAL_API_DEFAULT_LABELS.has(curLabel)) {
        labelInput.value = preset.defaultLabel;
      }
    }
    formError.textContent = '';
    updateProtocol();
  }

  if (officialApiProviderSegmented) {
    for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
      'button[data-official-provider]'
    )) {
      btn.addEventListener('click', () => {
        if (!editing && !savingConnection) {
          applyOfficialProvider(btn.dataset.officialProvider);
          focusDrawerField(keyInput);
        }
      });
    }
  }

  function setAgyAuth(mode: string | undefined): void {
    const next = mode === 'gemini_api_key' ? 'gemini_api_key' : 'antigravity';
    authSelect.value = next;
    protocolSelect.value = next;
    for (const btn of agyAuthSegmented.querySelectorAll<HTMLButtonElement>('button[data-auth]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.auth === next));
    }
    agySecretHint.hidden = true;
    formError.textContent = '';
    if (!editing) {
      if (
        next === 'antigravity' &&
        (!labelInput.value.trim() || labelInput.value.trim() === 'Gemini-Key-01')
      ) {
        labelInput.value = '';
      }
    }
    updateProtocol();
  }

  for (const btn of agyAuthSegmented.querySelectorAll<HTMLButtonElement>('button[data-auth]')) {
    btn.addEventListener('click', () => {
      if (!editing && !antigravityAttempt) setAgyAuth(btn.dataset.auth);
    });
  }

  function setCatKeyMode(mode: string | undefined): void {
    drawerCatKeyMode = mode === 'override' ? 'override' : 'global';
    if (catKeyModeSegmented) {
      for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-cat-key-mode]'
      )) {
        btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === drawerCatKeyMode));
      }
    }
    updateProtocol();
  }

  if (catKeyModeSegmented) {
    for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
      'button[data-cat-key-mode]'
    )) {
      btn.addEventListener('click', () => setCatKeyMode(btn.dataset.catKeyMode));
    }
  }

  function renderAntigravityMeta(connection: ExtendedConnectionItem | null | undefined): void {
    const meta = connection?.antigravity_meta;
    if (!meta) {
      agyMetaBox.hidden = true;
      agyMetaBox.replaceChildren();
      return;
    }
    const rows: Array<[string, string]> = [];
    if (meta.email) rows.push(['Google 账号', meta.email]);
    if (meta.project) rows.push(['托管项目', meta.project]);
    const formattedTier = formatAntigravityTier(meta.tier);
    if (formattedTier) rows.push(['订阅层级', formattedTier]);
    if (connection) {
      const quotaChips = summarizeConnectionQuota(connection);
      if (quotaChips.length > 0) {
        const quotaSummary = quotaChips
          .map((chip) =>
            chip.resetLabel
              ? chip.label + ' ' + chip.valueText + '（' + chip.resetLabel + '后重置）'
              : chip.label + ' ' + chip.valueText
          )
          .join('、');
        rows.push(['剩余额度', quotaSummary]);
      }
    }
    agyMetaBox.replaceChildren(
      ...rows.map(([k, v]) => {
        const div = document.createElement('div');
        div.append(node('dt', k), node('dd', v));
        return div;
      })
    );
    agyMetaBox.hidden = rows.length === 0;
  }

  function renderClaudeMeta(connection: ExtendedConnectionItem | null | undefined): void {
    if (!claudeMetaBox) return;
    const meta = connection?.claude_meta;
    if (!meta) {
      claudeMetaBox.hidden = true;
      claudeMetaBox.replaceChildren();
      return;
    }
    const rows: Array<[string, string]> = [];
    if (meta.email) rows.push(['Claude 账号', meta.email]);
    if (meta.org_id) rows.push(['组织 ID', meta.org_id]);
    claudeMetaBox.replaceChildren(
      ...rows.map(([k, v]) => {
        const div = document.createElement('div');
        div.append(node('dt', k), node('dd', v));
        return div;
      })
    );
    claudeMetaBox.hidden = rows.length === 0;
  }

  function closeAuthorizationWindow(
    attempt: { id?: string } | null | undefined
  ): void {
    if (isEmbeddedDesktop() && attempt?.id) {
      parent.postMessage({ type: 'close-workspace-authorization', attempt: attempt.id }, '*');
    }
  }

  function showSecretField(
    input: HTMLInputElement | null,
    toggleBtn: HTMLButtonElement | null,
    visible: boolean,
    showLabel: string,
    hideLabel: string
  ): void {
    if (!input || !toggleBtn) return;
    input.type = visible ? 'text' : 'password';
    const label = visible ? hideLabel : showLabel;
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-pressed', String(Boolean(visible)));
    window.modelcatVisuals?.setIcon(toggleBtn, visible ? 'eyeOff' : 'eye');
  }

  const agyCallbackToggle = byId<HTMLButtonElement>('agy-callback-toggle');
  const codexCallbackInput = byId<HTMLInputElement>('codex-callback');
  const codexCallbackToggle = byId<HTMLButtonElement>('codex-callback-toggle');
  const showAgyCallback = (visible: boolean): void =>
    showSecretField(agyCallbackInput, agyCallbackToggle, visible, '显示回调内容', '隐藏回调内容');
  const showCodexCallback = (visible: boolean): void =>
    showSecretField(
      codexCallbackInput,
      codexCallbackToggle,
      visible,
      '显示回调内容',
      '隐藏回调内容'
    );
  const showClaudeCode = (visible: boolean): void =>
    showSecretField(claudeCodeInput, claudeCodeToggle, visible, '显示授权码', '隐藏授权码');

  agyCallbackToggle?.addEventListener('click', () =>
    showAgyCallback(agyCallbackInput.type === 'password')
  );
  codexCallbackToggle?.addEventListener('click', () => {
    if (codexCallbackInput) showCodexCallback(codexCallbackInput.type === 'password');
  });
  claudeCodeToggle?.addEventListener('click', () => {
    if (claudeCodeInput) showClaudeCode(claudeCodeInput.type === 'password');
  });

  const codexSubmitCallback = byId<HTMLButtonElement>('codex-submit-callback');
  const codexPendingHint = byId<HTMLParagraphElement>('codex-pending-hint');
  const agyWindowHint = byId<HTMLParagraphElement>('agy-window-hint');

  function syncOAuthPendingVisibility(): void {
    const waiting =
      !codexPendingBox.hidden ||
      !agyPendingBox.hidden ||
      Boolean(claudePendingBox && !claudePendingBox.hidden);
    const agySecretBlocked =
      !editing && authSelect.value === 'antigravity' && !agySecretHint.hidden;
    submitConnection.hidden = waiting || agySecretBlocked;
    if (waiting) reauthorize.hidden = true;
  }

  function cancelDevice(): void {
    const attempt = deviceAttempt;
    attempt?.callbackController?.abort();
    closeAuthorizationWindow(attempt);
    deviceAttempt = null;
    if (codexSubmitCallback) codexSubmitCallback.disabled = false;
    if (codexCallbackInput) codexCallbackInput.value = '';
    showCodexCallback(false);
    if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
    requireById('codex-wait-status').textContent = '等待 OpenAI 账号授权…';
    requireById<HTMLFieldSetElement>('codex-login-method').disabled = false;
    setPolicyDisabled(false);
    if (attempt?.id && api) {
      void api('/api/connections/codex/' + attempt.id + '/cancel', {}).catch(() => {});
    }
    codexPendingBox.hidden = true;
    requireById('connection-device-code').textContent = '';
    resetCodexCopyButton();
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
  }

  function cancelAntigravity(): void {
    const attempt = antigravityAttempt;
    attempt?.callbackController?.abort();
    closeAuthorizationWindow(attempt);
    antigravityAttempt = null;
    if (agySubmitCallback) agySubmitCallback.disabled = false;
    agyCallbackInput.value = '';
    showAgyCallback(false);
    if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
    requireById('agy-wait-status').textContent = '等待 Google 账号授权…';
    agyPendingBox.hidden = true;
    agyFlowHint.textContent = '';
    setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    if (attempt?.id && api) {
      void api('/api/connections/antigravity/' + attempt.id + '/cancel', {}).catch(() => {});
    }
  }

  function cancelClaude(): void {
    const attempt = claudeAttempt;
    attempt?.completeController?.abort();
    closeAuthorizationWindow(attempt);
    claudeAttempt = null;
    if (claudeCompleteAuth) claudeCompleteAuth.disabled = false;
    if (claudeCodeInput) claudeCodeInput.value = '';
    showClaudeCode(false);
    if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
    if (claudePendingBox) claudePendingBox.hidden = true;
    setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    if (attempt?.id && api) {
      void api('/api/connections/claude/oauth/cancel', { session_id: attempt.id }).catch(() => {});
    }
  }

  function cancelActiveOAuth(): void {
    cancelDevice();
    cancelAntigravity();
    cancelClaude();
  }

  codexCancelAuth?.addEventListener('click', () => {
    cancelDevice();
    formError.textContent = '';
    updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  agyCancelAuth?.addEventListener('click', () => {
    cancelAntigravity();
    formError.textContent = '';
    updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  claudeCancelAuth?.addEventListener('click', () => {
    cancelClaude();
    formError.textContent = '';
    updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  let codexCopyTimer = 0;
  function resetCodexCopyButton(): void {
    window.clearTimeout(codexCopyTimer);
    codexCopyTimer = 0;
    if (!codexCopyCode) return;
    codexCopyCode.textContent = '复制';
    window.modelcatVisuals?.setIcon(codexCopyCode, 'copy');
  }

  function flashCodexCopyButton(): void {
    if (!codexCopyCode) return;
    window.clearTimeout(codexCopyTimer);
    codexCopyCode.textContent = '已复制';
    window.modelcatVisuals?.setIcon(codexCopyCode, 'check');
    codexCopyTimer = window.setTimeout(() => {
      codexCopyTimer = 0;
      if (!codexCopyCode) return;
      codexCopyCode.textContent = '复制';
      window.modelcatVisuals?.setIcon(codexCopyCode, 'copy');
    }, 2200);
  }

  codexCopyCode?.addEventListener('click', () => {
    const code = byId('connection-device-code')?.textContent?.trim();
    if (!code) return;
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        flashCodexCopyButton();
        confirmChange('已复制设备码');
      })
      .catch((error) => {
        formError.textContent = '复制失败：' + getErrorMessage(error);
      });
  });

  const openBrowser = requireById<HTMLButtonElement>('codex-open-browser');

  async function launchBrowser(
    attempt: { id?: string; url?: string },
    provider: OAuthProvider = 'codex'
  ): Promise<void> {
    if (!isEmbeddedDesktop()) {
      if (attempt.url) window.open(attempt.url, '_blank', 'noopener');
      return;
    }
    const channel = new MessageChannel();
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        channel.port1.close();
        reject(new Error('打开浏览器超时，请重试'));
      }, 30000);
      channel.port1.onmessage = ({ data }: MessageEvent<{ error?: string }>) => {
        window.clearTimeout(timer);
        channel.port1.close();
        if (data?.error) reject(new Error(data.error));
        else resolve();
      };
      parent.postMessage(
        { type: 'workspace-authorization', attempt: attempt.id, provider },
        '*',
        [channel.port2]
      );
    });
  }

  openBrowser.onclick = () => {
    const attempt = deviceAttempt;
    if (attempt) void run(openBrowser, formError, () => launchBrowser(attempt, 'codex'));
  };

  async function openAntigravityBrowser(attempt: AntigravityAttempt): Promise<void> {
    if (!api || !attempt.id) return;
    const info = await api<AntigravityBrowserInfo>(
      '/api/connections/antigravity/' + attempt.id + '/browser'
    );
    const targetUrl = info?.authorize_url || info?.url || attempt.url;
    attempt.url = targetUrl;
    const parts: string[] = [];
    parts.push(
      attempt.loopback_listening
        ? '等待浏览器返回（' +
            (info?.redirect_uri || attempt.redirect_uri || 'http://localhost:51121/oauth-callback') +
            '）'
        : '本地 51121 端口不可用，请在完成授权后手动粘贴回调地址'
    );
    if (info?.proxy_display || info?.proxy) {
      parts.push('授权使用 ' + (info.proxy_display || info.proxy));
    }
    agyFlowHint.textContent = parts.join('；');
    if (isEmbeddedDesktop()) {
      await launchBrowser(attempt, 'antigravity');
    } else if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener');
    }
  }

  agyOpenBrowser.onclick = () => {
    const attempt = antigravityAttempt;
    if (attempt) void run(agyOpenBrowser, formError, () => openAntigravityBrowser(attempt));
  };

  agyCopyUrl.onclick = () => {
    if (!antigravityAttempt?.url) return;
    void navigator.clipboard
      .writeText(antigravityAttempt.url)
      .then(() => {
        confirmChange('已复制 Google 授权链接');
      })
      .catch((error) => {
        formError.textContent = '复制失败：' + getErrorMessage(error);
      });
  };

  agySwitchGemini.onclick = () => {
    setAgyAuth('gemini_api_key');
    focusDrawerField(keyInput);
  };

  async function openClaudeBrowser(attempt: ClaudeAttempt): Promise<void> {
    if (!attempt?.url) return;
    if (isEmbeddedDesktop()) {
      await launchBrowser(attempt, 'claude');
    } else {
      window.open(attempt.url, '_blank', 'noopener');
    }
  }

  claudeOpenBrowser?.addEventListener('click', () => {
    const attempt = claudeAttempt;
    if (attempt && claudeOpenBrowser) {
      void run(claudeOpenBrowser, formError, () => openClaudeBrowser(attempt));
    }
  });

  claudeCopyUrl?.addEventListener('click', async () => {
    if (!claudeAttempt?.url) return;
    const ok = await copyTextWithFallback(claudeAttempt.url);
    if (ok) confirmChange('已复制 Claude 授权链接');
    else formError.textContent = '复制失败，请手动复制链接';
  });

  async function authorizeClaude(useSavedPolicy = false): Promise<void> {
    if (!api) return;
    const attempt: ClaudeAttempt = {};
    claudeAttempt = attempt;
    formError.textContent = '';
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload: {
        label: string;
        connection_id: string | null;
        network_policy?: NetworkPolicy;
      } = {
        label: labelInput.value.trim(),
        connection_id: editing || null,
      };
      if (!useSavedPolicy) {
        payload.network_policy = readNetworkPolicy();
      }
      const flow = await api<ClaudeStartResponse>(
        '/api/connections/claude/oauth/start',
        payload
      );
      if (attempt !== claudeAttempt) {
        await api('/api/connections/claude/oauth/cancel', { session_id: flow.session_id }).catch(
          () => {}
        );
        return;
      }
      attempt.id = flow.session_id;
      attempt.url = flow.authorize_url;
      if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
      if (claudeCompleteAuth) {
        claudeCompleteAuth.textContent = editing ? '完成重新授权' : '完成授权并添加';
        claudeCompleteAuth.disabled = false;
      }
      if (claudeFlowHint) {
        claudeFlowHint.textContent = isEmbeddedDesktop()
          ? '授权后，在下方粘贴授权码或完整回调链接。'
          : '已在新标签页打开 Anthropic 授权页，授权后在下方粘贴授权码或完整回调链接。';
      }
      if (claudePendingBox) claudePendingBox.hidden = false;
      syncOAuthPendingVisibility();
      try {
        await openClaudeBrowser(attempt);
      } catch (error) {
        if (attempt === claudeAttempt) {
          formError.textContent =
            getErrorMessage(error) + '（也可点击上方「复制链接」在浏览器中打开）';
        }
      }
      claudeCodeInput?.focus({ preventScroll: true });
    } catch (error) {
      if (attempt === claudeAttempt) {
        formError.textContent = getErrorMessage(error);
        cancelClaude();
        updateProtocol();
      }
    }
  }

  async function submitClaudeComplete(): Promise<void> {
    const attempt = claudeAttempt;
    if (!api || !attempt?.id || !claudeCompleteAuth) return;
    // Never abort an in-flight completion on double-Enter / double-click, which would
    // burn a single-use Anthropic authorization code.
    if (attempt.completeController) return;
    const code = claudeCodeInput?.value?.trim() || '';
    formError.textContent = '';
    if (!code) {
      formError.textContent = '请先粘贴 Claude 授权页返回的授权码（code#state）或回调链接';
      claudeCodeInput?.focus();
      return;
    }
    const controller = new AbortController();
    attempt.completeController = controller;
    const prevText = claudeCompleteAuth.textContent;
    claudeCompleteAuth.disabled = true;
    claudeCompleteAuth.textContent = '正在校验并保存…';
    if (claudeWaitStatus) claudeWaitStatus.textContent = '正在完成授权并读取模型…';
    try {
      const res = await api<ClaudeCompleteResponse>(
        '/api/connections/claude/oauth/complete',
        { session_id: attempt.id, code },
        controller.signal
      );
      if (attempt !== claudeAttempt || controller.signal.aborted) return;
      const wasEditing = Boolean(editing);
      closeAuthorizationWindow(attempt);
      claudeAttempt = null;
      if (claudeCodeInput) claudeCodeInput.value = '';
      showClaudeCode(false);
      if (claudePendingBox) claudePendingBox.hidden = true;
      setPolicyDisabled(false);
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
      if (res?.connection) showSavedScreen(res.connection, wasEditing);
    } catch (error) {
      if (attempt !== claudeAttempt || controller.signal.aborted || isAbortError(error)) return;
      const msg = getErrorMessage(error);
      formError.textContent = msg;
      if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
      if (msg.includes('已使用') || msg.includes('已过期')) {
        cancelClaude();
        updateProtocol();
      }
    } finally {
      if (attempt.completeController === controller) attempt.completeController = null;
      if (attempt === claudeAttempt) {
        claudeCompleteAuth.disabled = false;
        claudeCompleteAuth.textContent = prevText;
      }
    }
  }

  claudeCompleteAuth?.addEventListener('click', () => {
    void submitClaudeComplete();
  });
  claudeCodeInput?.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitClaudeComplete();
    }
  });

  function showSavedScreen(connection: ExtendedConnectionItem, isReauth: boolean): void {
    formError.textContent = '';
    agySecretHint.hidden = true;
    connections = [...connections.filter((item) => item.id !== connection.id), connection];
    renderConnections();
    form.hidden = true;
    wizardTitle.textContent = isReauth ? '已重新授权' : '账号已添加';
    requireById('connection-saved-name').textContent = connection.label;
    requireById('connection-saved-models').textContent = connection.model_check_failed
      ? '模型清单获取失败，可在账号卡片点击刷新重试。'
      : '已检测到 ' + (connection.models?.length || 0) + ' 个模型';
    if (isAntigravity(connection)) {
      const parts = ['Antigravity OAuth'];
      if (connection.antigravity_meta?.email) parts.push(connection.antigravity_meta.email);
      if (connection.antigravity_meta?.project) parts.push(connection.antigravity_meta.project);
      requireById('connection-saved-plan').textContent = parts.join(' ');
    } else if (isClaudeOauth(connection)) {
      const parts = ['Claude OAuth'];
      if (connection.claude_meta?.email) parts.push(connection.claude_meta.email);
      requireById('connection-saved-plan').textContent = parts.join(' ');
    } else {
      const planLabel = formatPlanLabel(connection.plan);
      requireById('connection-saved-plan').textContent = planLabel
        ? 'Codex ' + planLabel
        : 'Codex OAuth';
    }
    requireById('connection-saved-list').replaceChildren(
      ...(connection.models || []).map((m) => node('li', m.name))
    );
    requireById('connection-saved').hidden = false;
    const cancelBtn = requireById<HTMLButtonElement>('connection-cancel');
    cancelBtn.textContent = '完成';
    wizardTrigger = rowSummary(connection.id) || addConnectionBtn;
    cancelBtn.focus();
    void refreshAsync().catch(() => {});
  }

  function completeAntigravityFlow(
    attempt: AntigravityAttempt,
    connection: ExtendedConnectionItem
  ): void {
    if (attempt !== antigravityAttempt) return;
    closeAuthorizationWindow(attempt);
    const wasEditing = Boolean(editing);
    antigravityAttempt = null;
    agyCallbackInput.value = '';
    showAgyCallback(false);
    if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
    agyPendingBox.hidden = true;
    agyFlowHint.textContent = '';
    setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    showSavedScreen(connection, wasEditing);
  }

  async function authorizeAntigravity(): Promise<void> {
    if (!api) return;
    const attempt: AntigravityAttempt = {};
    antigravityAttempt = attempt;
    formError.textContent = '';
    agySecretHint.hidden = true;
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload = {
        id: editing || null,
        label: labelInput.value.trim(),
        network_policy: readNetworkPolicy(),
      };
      const flow = await api<AntigravityStartResponse>(
        '/api/connections/antigravity/start',
        payload
      );
      if (attempt !== antigravityAttempt) {
        await api('/api/connections/antigravity/' + flow.id + '/cancel', {}).catch(() => {});
        return;
      }
      attempt.id = flow.id;
      attempt.url = flow.url;
      attempt.redirect_uri = flow.redirect_uri;
      attempt.loopback_listening = Boolean(flow.loopback_listening);

      const waitStatusEl = requireById('agy-wait-status');
      waitStatusEl.textContent = '等待 Google 账号授权…';
      if (agyWindowHint) {
        agyWindowHint.textContent = isEmbeddedDesktop()
          ? '隔离窗口不含旧浏览器密码或扩展；若提示无通行密钥，点「试试其他方式」即可。'
          : '已在新标签页打开 Google 授权页，完成授权后返回此窗口等待自动保存。';
      }
      agyPendingBox.hidden = false;
      syncOAuthPendingVisibility();
      if (agyManualToggle) {
        window.modelcatVisuals?.setPanelOpen(agyManualToggle, !attempt.loopback_listening);
      }
      waitStatusEl.focus({ preventScroll: true });

      try {
        await openAntigravityBrowser(attempt);
      } catch (error) {
        if (attempt === antigravityAttempt) formError.textContent = getErrorMessage(error);
      }

      const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
      let netFailures = 0;
      while (attempt === antigravityAttempt) {
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        const waitMs = netFailures > 0 ? Math.min(15000, 1500 * Math.pow(2, netFailures - 1)) : 1500;
        await waitWhileAwake(waitMs, pollDeadline);
        if (attempt !== antigravityAttempt) return;
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        let result: AntigravityPollResult;
        try {
          result = await api<AntigravityPollResult>(
            '/api/connections/antigravity/' + flow.id + '/poll',
            {}
          );
          netFailures = 0;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          netFailures += 1;
          if (attempt === antigravityAttempt) {
            formError.textContent = '节点连接中断，正在重试检查回调…';
          }
          continue;
        }
        if (attempt !== antigravityAttempt || result.pending) continue;
        completeAntigravityFlow(attempt, result);
        return;
      }
    } catch (error) {
      if (attempt === antigravityAttempt) {
        const msg = getErrorMessage(error);
        if (
          msg.includes('暂不支持 Google OAuth 直接登录') ||
          msg.includes('无法使用 Antigravity 登录') ||
          msg.includes('ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY')
        ) {
          agySecretHint.hidden = false;
          formError.textContent = '';
        } else {
          formError.textContent = msg;
        }
      }
    } finally {
      if (attempt === antigravityAttempt) {
        cancelAntigravity();
        updateProtocol();
      }
    }
  }

  agySubmitCallback.onclick = async (event: MouseEvent) => {
    const attempt = antigravityAttempt;
    if (!api || !attempt?.id) return;
    const btn = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : agySubmitCallback;
    const raw = agyCallbackInput.value.trim();
    formError.textContent = '';
    if (!raw) {
      formError.textContent = '请先粘贴回调地址或授权码';
      return;
    }
    attempt.callbackController?.abort();
    const controller = new AbortController();
    attempt.callbackController = controller;
    btn.disabled = true;
    try {
      const body = raw.includes('://') || raw.includes('state=') ? { url: raw } : { code: raw };
      const res = await api<AntigravityCallbackResponse>(
        '/api/connections/antigravity/' + attempt.id + '/callback',
        body,
        controller.signal
      );
      if (attempt !== antigravityAttempt || controller.signal.aborted) return;
      agyCallbackInput.value = '';
      showAgyCallback(false);
      if (res?.connection) completeAntigravityFlow(attempt, res.connection);
    } catch (error) {
      if (attempt !== antigravityAttempt || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      formError.textContent = getErrorMessage(error);
    } finally {
      if (attempt.callbackController === controller) attempt.callbackController = null;
      if (attempt === antigravityAttempt) btn.disabled = false;
    }
  };

  async function authorizeDevice(): Promise<void> {
    if (!api) return;
    const attempt: DeviceAttempt = {};
    deviceAttempt = attempt;
    formError.textContent = '';
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    const browser = codexMethodRadios.value === 'browser';
    requireById<HTMLFieldSetElement>('codex-login-method').disabled = true;
    setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload = {
        id: editing || null,
        label: labelInput.value.trim(),
        browser,
        network_policy: readNetworkPolicy(),
      };
      const flow = await api<CodexStartResponse>('/api/connections/codex/start', payload);
      if (attempt !== deviceAttempt) {
        await api('/api/connections/codex/' + flow.id + '/cancel', {}).catch(() => {});
        return;
      }
      attempt.id = flow.id;
      const waitStatusEl = requireById('codex-wait-status');
      waitStatusEl.textContent = '等待 OpenAI 账号授权…';
      requireById('device-code-line').hidden = browser;
      if (codexManualToggle) {
        codexManualToggle.hidden = !browser;
        window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
      }
      attempt.url = browser ? flow.url : 'https://auth.openai.com/codex/device';
      requireById('connection-device-code').textContent = flow.code || '';
      resetCodexCopyButton();
      if (codexPendingHint) {
        if (!browser) {
          codexPendingHint.textContent = isEmbeddedDesktop()
            ? '设备码已复制，请在授权页粘贴并确认。无法使用通行密钥时，选择「试试其他方式」。'
            : '设备码已复制，请在授权页粘贴并确认，完成后将自动保存。';
        } else {
          codexPendingHint.textContent = isEmbeddedDesktop()
            ? '无法使用通行密钥时，选择「试试其他方式」。'
            : '已在新标签页打开 OpenAI 授权页，登录后将自动保存。';
        }
      }
      codexPendingBox.hidden = false;
      syncOAuthPendingVisibility();
      openBrowser.textContent = browser ? '返回授权窗口 ↗' : '打开 OpenAI 授权页 ↗';
      (browser ? waitStatusEl : openBrowser).focus({ preventScroll: true });
      if (!browser && flow.code && navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(flow.code)
          .then(() => {
            if (attempt === deviceAttempt) flashCodexCopyButton();
          })
          .catch(() => {});
      }
      try {
        await launchBrowser(attempt);
      } catch (error) {
        if (attempt === deviceAttempt) formError.textContent = getErrorMessage(error);
      }
      const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
      const baseIntervalMs = Math.max(1500, (flow.interval || 2) * 1000);
      let netFailures = 0;
      while (attempt === deviceAttempt) {
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        const waitMs =
          netFailures > 0
            ? Math.min(15000, baseIntervalMs * Math.pow(2, netFailures - 1))
            : baseIntervalMs;
        await waitWhileAwake(waitMs, pollDeadline);
        if (attempt !== deviceAttempt) return;
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        let connection: CodexPollResult;
        try {
          connection = await api<CodexPollResult>(
            '/api/connections/codex/' + flow.id + '/poll',
            {}
          );
          netFailures = 0;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          netFailures += 1;
          if (attempt === deviceAttempt) {
            formError.textContent = '节点连接中断，正在重试查询授权结果…';
          }
          continue;
        }
        if (attempt !== deviceAttempt || connection.pending) continue;
        closeAuthorizationWindow(attempt);
        deviceAttempt = null;
        if (codexCallbackInput) codexCallbackInput.value = '';
        showCodexCallback(false);
        if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
        codexPendingBox.hidden = true;
        requireById<HTMLFieldSetElement>('codex-login-method').disabled = false;
        setPolicyDisabled(false);
        labelInput.readOnly = false;
        syncOAuthPendingVisibility();
        showSavedScreen(connection, Boolean(editing));
        return;
      }
    } catch (error) {
      if (attempt === deviceAttempt) formError.textContent = getErrorMessage(error);
    } finally {
      if (attempt === deviceAttempt) {
        cancelDevice();
        updateProtocol();
      }
    }
  }

  reauthorize.onclick = () => {
    if (!validatePolicyBeforeSubmit()) return;
    if (!form.reportValidity()) return;
    if (authSelect.value === 'antigravity') {
      if (!antigravityAttempt) void authorizeAntigravity();
    } else if (authSelect.value === 'claude_oauth') {
      if (!claudeAttempt) void authorizeClaude();
    } else if (!deviceAttempt) {
      void authorizeDevice();
    }
  };

  if (codexSubmitCallback) {
    codexSubmitCallback.onclick = async (event: MouseEvent) => {
      const attempt = deviceAttempt;
      if (!api || !attempt?.id || !codexCallbackInput) return;
      const btn =
        event.currentTarget instanceof HTMLButtonElement
          ? event.currentTarget
          : codexSubmitCallback;
      const raw = codexCallbackInput.value.trim();
      formError.textContent = '';
      if (!raw) {
        formError.textContent = '请先粘贴回调地址';
        return;
      }
      attempt.callbackController?.abort();
      const controller = new AbortController();
      attempt.callbackController = controller;
      btn.disabled = true;
      try {
        await api(
          '/api/connections/codex/' + attempt.id + '/callback',
          { url: raw },
          controller.signal
        );
        if (attempt !== deviceAttempt || controller.signal.aborted) return;
        codexCallbackInput.value = '';
        showCodexCallback(false);
        requireById('codex-wait-status').textContent = '已提交回调，正在完成授权…';
        confirmChange('已提交回调，正在完成授权…');
      } catch (error) {
        if (attempt !== deviceAttempt || controller.signal.aborted || isAbortError(error)) return;
        formError.textContent = getErrorMessage(error);
      } finally {
        if (attempt.callbackController === controller) attempt.callbackController = null;
        if (attempt === deviceAttempt) btn.disabled = false;
      }
    };
  }

  requireById<HTMLFieldSetElement>('codex-login-method').onchange = updateProtocol;

  function syncProtocolSelectOptions(localMode: boolean): void {
    const localLabels: Record<string, string> = {
      ollama: 'Ollama',
      responses: 'OpenAI Responses（Codex 可用）',
      messages: 'Anthropic Messages（Claude Code 可用）',
      chat_completions: 'OpenAI 兼容（Chat Completions）',
    };
    const standardLabels: Record<string, string> = {
      chat_completions: 'OpenAI Chat Completions',
      responses: 'OpenAI Responses',
      messages: 'Anthropic Messages',
      gemini_api_key: 'Google Gemini API (v1beta)',
      antigravity: 'Google Antigravity (OAuth)',
      cat_platform: 'CAT 平台（多协议）',
      ollama: 'Ollama (本机 / 内网)',
    };
    const localAllowed = new Set(['ollama', 'responses', 'messages', 'chat_completions']);
    for (const opt of Array.from(protocolSelect.options)) {
      const val = opt.value;
      if (localMode) {
        const allowed = localAllowed.has(val);
        opt.hidden = !allowed;
        opt.disabled = !allowed;
        if (localLabels[val]) opt.textContent = localLabels[val];
      } else {
        const alwaysHidden = val === 'antigravity' || val === 'cat_platform';
        opt.hidden = alwaysHidden;
        opt.disabled = alwaysHidden;
        if (standardLabels[val]) opt.textContent = standardLabels[val];
      }
    }
  }

  function updateProtocol(): void {
    const catPlatform =
      authSelect.value === 'cat_platform' || protocolSelect.value === 'cat_platform';
    const isOllamaProto = !catPlatform && protocolSelect.value === 'ollama';
    const isLocalDrawer = !catPlatform && drawerCategory === 'ollama';
    const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
    const local = isOllamaProto || isLocalDrawer;
    const agy = !catPlatform && !local && authSelect.value === 'antigravity';
    const geminiKey =
      !catPlatform &&
      !local &&
      (authSelect.value === 'gemini_api_key' || protocolSelect.value === 'gemini_api_key');
    const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
    const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';
    const customKey =
      !catPlatform && !local && !agy && !geminiKey && !codexOauth && !claudeOauth;
    const busyOAuth = Boolean(deviceAttempt || antigravityAttempt || claudeAttempt);

    if (catPlatform) protocolSelect.value = 'cat_platform';
    else if (agy) protocolSelect.value = 'antigravity';
    else if (claudeOauth) protocolSelect.value = 'messages';
    else if (geminiKey) protocolSelect.value = 'gemini_api_key';

    syncProtocolSelectOptions(isLocalDrawer);

    const officialApi = drawerCategory === 'official_api';
    const officialPreset =
      OFFICIAL_API_PRESETS[drawerOfficialProvider] || OFFICIAL_API_PRESETS.openai;
    if (officialApiProviderGroup) officialApiProviderGroup.hidden = Boolean(editing) || !officialApi;
    if (officialApiProviderSegmented) {
      for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-official-provider]'
      )) {
        btn.disabled = savingConnection || busyOAuth;
      }
    }
    if (officialApiProviderHint && officialApi) {
      officialApiProviderHint.textContent = officialPreset.hint;
    }
    agyAuthGroup.hidden = Boolean(editing) || drawerCategory !== 'agy';
    if (catKeyModeGroup) catKeyModeGroup.hidden = !catPlatform;
    const catKeysUrl =
      resolveCatPortalBase(baseInput.value.trim()) + '/market?view=buyer&tab=keys';
    const globalCatMissingKey =
      catPlatform && drawerCatKeyMode === 'global' && !catRelayConfig?.has_api_key;
    if (catKeyModeHint && catPlatform) {
      catKeyModeHint.replaceChildren();
      if (drawerCatKeyMode === 'global') {
        const masked = catRelayConfig?.api_key_masked
          ? '（' + catRelayConfig.api_key_masked + '）'
          : '';
        const settingsLabel = settingsPageName();
        if (catRelayConfig?.has_api_key) {
          catKeyModeHint.textContent =
            '将使用' +
            settingsLabel +
            '中的全局 CAT API Key' +
            masked +
            '；仅限已配置的全局 CAT 网关使用。';
        } else {
          catKeyModeHint.append(
            document.createTextNode(
              '尚未在' +
                settingsLabel +
                '配置全局 CAT API Key，可先绑定或切换为「单独填写 CAT API Key」。'
            )
          );
          const actionsRow = document.createElement('span');
          actionsRow.className = 'cat-key-hint-actions';
          if (typeof openCatRelaySettingsCb === 'function') {
            const bindBtn = document.createElement('button');
            bindBtn.type = 'button';
            bindBtn.className = 'egress-inline-link';
            bindBtn.textContent = '绑定 CAT API Key →';
            bindBtn.addEventListener('click', async () => {
              if (wizard.open) await connectionPanel.close(false);
              openCatRelaySettingsCb?.('cat-relay');
            });
            actionsRow.append(bindBtn);
          }
          const getKeyLink = document.createElement('a');
          getKeyLink.className = 'cat-portal-link';
          getKeyLink.href = catKeysUrl;
          getKeyLink.target = '_blank';
          getKeyLink.rel = 'noopener noreferrer';
          getKeyLink.textContent = '获取 CAT API Key ↗';
          actionsRow.append(getKeyLink);
          catKeyModeHint.append(actionsRow);
        }
      } else {
        catKeyModeHint.append(
          document.createTextNode(
            '密钥加密保存在本机，仅用于此来源，不会自动改用全局 CAT API Key。 '
          )
        );
        const getKeyLink = document.createElement('a');
        getKeyLink.className = 'cat-portal-link';
        getKeyLink.href = catKeysUrl;
        getKeyLink.target = '_blank';
        getKeyLink.rel = 'noopener noreferrer';
        getKeyLink.textContent = '获取 CAT API Key ↗';
        catKeyModeHint.append(getKeyLink);
      }
    }
    requireById('connection-protocol-label').hidden = !(
      (drawerCategory === 'custom' && (customKey || geminiKey || isOllamaProto)) ||
      isLocalDrawer
    );

    const original = editing ? connections.find((c) => c.id === editing) : undefined;
    const lockedOfficialBase =
      officialApi ||
      (Boolean(original) &&
        !catPlatform &&
        !local &&
        Boolean(matchOfficialApiPreset(original?.base, original?.protocol)));
    const hideBase = codexOauth || agy || claudeOauth;
    requireById('connection-base-field').hidden = hideBase;
    baseInput.disabled = hideBase;
    baseInput.readOnly = lockedOfficialBase;
    baseInput.required = !hideBase && !geminiKey && !catPlatform;
    const baseLabelEl = byId('connection-base-label');
    if (baseLabelEl) {
      const nextBaseLabel = '服务地址';
      if (baseLabelEl.textContent?.trim() !== nextBaseLabel) {
        baseLabelEl.textContent = nextBaseLabel;
        window.modelcatVisuals?.setIcon(baseLabelEl, 'link');
      }
    }
    const baseNote = requireById('connection-base-note');
    if (lockedOfficialBase) baseNote.textContent = '已锁定官方端点，可在本机调用或映射到 CAT。';
    else if (catPlatform)
      baseNote.textContent =
        '留空默认使用全局 CAT 网关地址（' +
        (catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) +
        '）';
    else if (geminiKey)
      baseNote.textContent = '留空默认使用官方地址 https://generativelanguage.googleapis.com';
    else if (isOllamaProto)
      baseNote.textContent = '例如 http://127.0.0.1:11434（Ollama 默认端口）';
    else if (isLocalDrawer)
      baseNote.textContent =
        '例如 http://127.0.0.1:8000/v1（支持 lbe serve / LM Studio / llama.cpp / vLLM / MLX 等本机服务）';
    else baseNote.textContent = '只填主机地址将自动补齐 /v1';

    const keyFieldLabel = requireById('connection-key-label').querySelector<HTMLLabelElement>('label');
    if (keyFieldLabel) {
      const nextKeyLabel = catPlatform
        ? 'CAT API Key'
        : isLocalDrawer || isLoopback
          ? 'API Key（可选）'
          : 'API Key';
      if (keyFieldLabel.textContent?.trim() !== nextKeyLabel) {
        keyFieldLabel.textContent = nextKeyLabel;
        window.modelcatVisuals?.setIcon(keyFieldLabel, 'key');
      }
    }
    const hideKey =
      isOllamaProto || codexOauth || agy || claudeOauth || (catPlatform && drawerCatKeyMode === 'global');
    requireById('connection-key-label').hidden = hideKey;
    keyInput.disabled = hideKey;
    syncKeyToggle();

    requireById('connection-device').hidden = !codexOauth;
    agySection.hidden = !agy;
    if (claudeSection) claudeSection.hidden = !claudeOauth;
    if (!agy) agySecretHint.hidden = true;

    // Export network policy shown for cloud APIs and OAuth (hidden for Ollama, loopback local services, and CAT Platform anti-loop).
    const showPolicy = !isOllamaProto && !isLoopback && !catPlatform;
    networkPolicyBox.hidden = !showPolicy;
    setPolicyDisabled(busyOAuth);
    updateNetworkPolicyFields();

    const waitingOAuth =
      !codexPendingBox.hidden ||
      !agyPendingBox.hidden ||
      Boolean(claudePendingBox && !claudePendingBox.hidden);
    const agyOAuthUnconfigured = agy && !agySecretHint.hidden;
    const agySecretBlocked = !editing && agyOAuthUnconfigured;
    enabledRow.hidden = !editing;
    reauthorize.hidden = !(codexOauth || agy || claudeOauth) || !editing || waitingOAuth;
    reauthorize.disabled = busyOAuth || agyOAuthUnconfigured;

    if (catPlatform) {
      submitConnection.textContent = editing ? '读取模型并保存' : '读取模型并添加';
    } else if (agy) {
      submitConnection.textContent = editing ? '保存配置' : '发起 Google OAuth 登录';
    } else if (claudeOauth) {
      submitConnection.textContent = editing ? '保存配置' : '打开 Claude 官方授权页 ↗';
    } else if (codexOauth) {
      submitConnection.textContent = editing
        ? '保存配置'
        : codexMethodRadios.value === 'browser'
          ? '使用 ChatGPT 登录'
          : '获取设备码';
    } else if (local) {
      submitConnection.textContent = editing ? '检测并保存' : '检测并添加';
    } else {
      submitConnection.textContent = '测试并保存';
    }
    submitConnection.hidden = waitingOAuth || agySecretBlocked;
    submitConnection.disabled =
      busyOAuth || savingConnection || globalCatMissingKey || agySecretBlocked;

    const normalizedBase = baseInput.value.trim();
    const sameGeminiBase =
      geminiKey &&
      (!normalizedBase ||
        normalizedBase === original?.base ||
        (!original?.base && normalizedBase === OFFICIAL_API_PRESETS.gemini.base));
    const defaultCatBase = catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
    const effectiveCatBase = (normalizedBase || defaultCatBase).replace(/\/+$/, '');
    const originalCatBase = String(original?.base || '').replace(/\/+$/, '');
    const canReuseCatKey =
      catPlatform &&
      drawerCatKeyMode === 'override' &&
      Boolean(original?.has_cat_key) &&
      original?.cat_key_mode === 'override' &&
      effectiveCatBase === originalCatBase;
    const canReuse = catPlatform
      ? canReuseCatKey
      : Boolean(original) &&
        original?.protocol === protocolSelect.value &&
        (sameGeminiBase || original?.base === normalizedBase);
    const keyOptionalForLoopback = isOllamaProto || isLoopback;
    keyInput.required = !hideKey && !canReuse && !keyOptionalForLoopback;
    keyInput.placeholder = canReuseCatKey
      ? '已保存（' + (original?.cat_key_masked || '••••') + '），留空保持不变'
      : canReuse
        ? '留空以保留现有密钥'
        : catPlatform
          ? '粘贴 CAT API Key'
          : officialApi
            ? officialPreset.keyPlaceholder
            : geminiKey
              ? 'AIzaSy...'
              : isLocalDrawer || isLoopback
                ? '本机回环服务无需鉴权时可留空'
                : 'sk-...';
    baseInput.placeholder = officialApi
      ? officialPreset.base
      : catPlatform
        ? catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL
        : isOllamaProto
          ? 'http://127.0.0.1:11434'
          : isLocalDrawer
            ? 'http://127.0.0.1:8000/v1'
            : geminiKey
              ? 'https://generativelanguage.googleapis.com（可选）'
              : 'https://api.example.com';
    labelInput.placeholder = officialApi
      ? officialPreset.defaultLabel
      : catPlatform
        ? 'CAT 平台'
        : agy
          ? 'Antigravity-US-01'
          : claudeOauth
            ? 'Claude 账号'
            : geminiKey
              ? 'Gemini-Key-01'
              : codexOauth
                ? 'Codex-01'
                : local
                  ? '本地模型'
                  : '自定义接口';

    if (agy && editing) renderAntigravityMeta(original);
    else renderAntigravityMeta(null);
    if (claudeOauth && editing) renderClaudeMeta(original);
    else renderClaudeMeta(null);
  }

  protocolSelect.onchange = () => {
    if (drawerCategory === 'ollama' && !editing) {
      const curBase = baseInput.value.trim();
      if (protocolSelect.value === 'ollama' && !curBase) {
        baseInput.value = 'http://127.0.0.1:11434';
      } else if (protocolSelect.value !== 'ollama' && curBase === 'http://127.0.0.1:11434') {
        baseInput.value = '';
      }
    }
    updateProtocol();
  };
  baseInput.oninput = updateProtocol;

  const keyToggle = byId<HTMLButtonElement>('connection-key-toggle');
  function syncKeyToggle(): void {
    const toggle = byId<HTMLButtonElement>('connection-key-toggle');
    if (!toggle) return;
    const hasValue = keyInput.value.length > 0;
    if (!hasValue && keyInput.type !== 'password') {
      showKey(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = keyInput.disabled || !hasValue;
  }

  function showKey(visible: boolean): void {
    const toggle = byId<HTMLButtonElement>('connection-key-toggle');
    if (!toggle) return;
    const effective = Boolean(visible) && keyInput.value.length > 0;
    keyInput.type = effective ? 'text' : 'password';
    const keyLabelName = authSelect.value === 'cat_platform' ? 'CAT API Key' : 'API Key';
    toggle.title = effective ? '隐藏 ' + keyLabelName : '显示 ' + keyLabelName;
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? 'eyeOff' : 'eye');
  }

  function isControlDisabled(el: HTMLElement): boolean {
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLButtonElement
    ) {
      return el.disabled;
    }
    return false;
  }

  function focusDrawerField(el: HTMLElement | null): void {
    if (!el || isControlDisabled(el)) return;
    window.focus();
    el.focus();
    requestAnimationFrame(() => {
      if (wizard.open && el.isConnected && !isControlDisabled(el) && document.activeElement !== el) {
        window.focus();
        el.focus();
      }
    });
  }

  keyInput.addEventListener('input', syncKeyToggle);
  keyInput.addEventListener('pointerdown', () => {
    if (!document.hasFocus()) window.focus();
  });
  form.addEventListener(
    'pointerdown',
    (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (!document.hasFocus()) window.focus();
      }
    },
    true
  );
  if (keyToggle) {
    keyToggle.onclick = () => {
      if (!keyInput.disabled && keyInput.value.length > 0) showKey(keyInput.type === 'password');
    };
  }
  syncKeyToggle();
  form.addEventListener('reset', () => {
    showKey(false);
    if (keyToggle) {
      keyToggle.hidden = true;
      keyToggle.disabled = true;
    }
    queueMicrotask(syncKeyToggle);
    showAgyCallback(false);
    showCodexCallback(false);
    showClaudeCode(false);
    showDrawerCatQuickKey(false);
    syncOAuthPendingVisibility();
  });

  function openWizard(trigger: HTMLElement | null | undefined): void {
    cancelWaitSave();
    savingConnection = false;
    formSessionSeq++;
    drawerCatQuickSave.disabled = false;
    wizardTrigger = trigger;
    requireById('connection-saved').hidden = true;
    agySecretHint.hidden = true;
    requireById('connection-cancel').textContent = '取消';
    connectionPanel.open();
    feedback.textContent = '';
    feedback.hidden = true;
    formError.textContent = '';
  }

  function showPickerView(group: string = 'root', focusSelector = ''): void {
    const view: 'root' | 'oauth' | 'api_key' =
      group === 'oauth' || group === 'api_key' ? group : 'root';
    if (pickerLevel1) pickerLevel1.hidden = view !== 'root';
    if (pickerOauth) pickerOauth.hidden = view !== 'oauth';
    if (pickerApiKey) pickerApiKey.hidden = view !== 'api_key';
    if (view === 'oauth') {
      wizardTitle.textContent = '订阅账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'shield');
    } else if (view === 'api_key') {
      wizardTitle.textContent = 'API Key';
      window.modelcatVisuals?.setIcon(wizardTitle, 'key');
    } else {
      wizardTitle.textContent = '添加来源';
      window.modelcatVisuals?.setIcon(wizardTitle, 'plus');
    }
    const activePanel =
      view === 'oauth' ? pickerOauth : view === 'api_key' ? pickerApiKey : pickerLevel1;
    const focusEl =
      (focusSelector && activePanel?.querySelector<HTMLElement>(focusSelector)) ||
      activePanel?.querySelector<HTMLElement>('.connection-type-card');
    focusDrawerField(focusEl ?? null);
  }

  interface DetectedModelEntry {
    displayName: string;
    rawId: string;
    rawName: string;
    rawModel: string;
  }

  const detectedModelsBox = requireById<HTMLDivElement>('detected-models');
  const detectedCount = requireById<HTMLSpanElement>('detected-count');
  const detectedModelsSearchWrap = requireById<HTMLDivElement>('detected-models-search-wrap');
  const detectedModelsSearch = requireById<HTMLInputElement>('detected-models-search');
  const detectedList = requireById<HTMLUListElement>('detected-list');
  let detectedModelEntries: DetectedModelEntry[] = [];
  let detectedSearchSuppressNextCancel = false;
  const detectedCopyTimers = new WeakMap<HTMLButtonElement, number>();

  function renderDetectedModels(): void {
    const total = detectedModelEntries.length;
    if (!total) {
      detectedModelsBox.hidden = true;
      detectedModelsSearchWrap.hidden = true;
      detectedCount.textContent = '';
      detectedList.replaceChildren();
      return;
    }
    const tokens = tokenizeModelQuery(detectedModelsSearch.value);
    const filtered = tokens.length
      ? detectedModelEntries.filter((entry) =>
          matchesModelTokens(tokens, entry.displayName, entry.rawId, entry.rawName, entry.rawModel)
        )
      : detectedModelEntries;
    detectedCount.textContent = tokens.length
      ? '(匹配 ' + filtered.length + ' / ' + total + ')'
      : '(' + total + ')';

    if (!filtered.length) {
      const empty = node('li', '未找到匹配的模型');
      empty.className = 'detected-models-empty';
      detectedList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
      const row = document.createElement('li');
      row.className = 'detected-model-row';

      const nameEl = node('span', entry.displayName);
      nameEl.className = 'detected-model-name';
      nameEl.title = entry.displayName;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'quiet-button icon-button detected-model-copy';
      copyBtn.title = '复制模型 ID';
      copyBtn.setAttribute('aria-label', '复制模型 ID ' + entry.displayName);
      window.modelcatVisuals?.setIcon(copyBtn, 'copy');
      copyBtn.addEventListener('click', (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        void (async () => {
          const copied = await copyTextWithFallback(entry.displayName);
          if (!copied) {
            confirmChange('复制失败，请手动复制 ' + entry.displayName);
            return;
          }
          const prevTimer = detectedCopyTimers.get(copyBtn);
          if (prevTimer) window.clearTimeout(prevTimer);
          copyBtn.dataset.copied = 'true';
          copyBtn.title = '已复制';
          window.modelcatVisuals?.setIcon(copyBtn, 'check');
          confirmChange('已复制模型 ID');
          const timer = window.setTimeout(() => {
            if (!copyBtn.isConnected) return;
            delete copyBtn.dataset.copied;
            copyBtn.title = '复制模型 ID';
            window.modelcatVisuals?.setIcon(copyBtn, 'copy');
          }, 1600);
          detectedCopyTimers.set(copyBtn, timer);
        })();
      });

      row.append(nameEl, copyBtn);
      frag.append(row);
    }
    detectedList.replaceChildren(frag);
  }

  function resetDetectedModels(): void {
    detectedModelEntries = [];
    detectedSearchSuppressNextCancel = false;
    detectedModelsSearch.value = '';
    detectedModelsSearchWrap.hidden = true;
    detectedModelsBox.hidden = true;
    detectedCount.textContent = '';
    detectedList.replaceChildren();
  }

  function populateDetectedModels(
    connection: ExtendedConnectionItem,
    detectedModels: ExtendedConnectionModel[]
  ): void {
    resetDetectedModels();
    if (!detectedModels.length) return;
    detectedModelEntries = detectedModels.map((m) => ({
      displayName: displayModelName(connection, m),
      rawId: m.id || '',
      rawName: m.name || '',
      rawModel: m.model || '',
    }));
    detectedModelsSearchWrap.hidden = detectedModelEntries.length <= 6;
    detectedModelsBox.hidden = false;
    renderDetectedModels();
  }

  detectedModelsSearch.addEventListener('input', () => renderDetectedModels());
  detectedModelsSearch.addEventListener('search', () => renderDetectedModels());
  detectedModelsSearch.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && detectedModelsSearch.value !== '') {
      detectedSearchSuppressNextCancel = true;
      window.setTimeout(() => {
        detectedSearchSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      detectedModelsSearch.value = '';
      renderDetectedModels();
    }
  });

  function openTypePicker(
    trigger: HTMLElement | null = null,
    group: 'root' | 'oauth' | 'api_key' = 'root'
  ): void {
    cancelActiveOAuth();
    editing = '';
    drawerCategory = '';
    pickerReturnGroup = '';
    form.reset();
    openWizard(trigger || addConnectionBtn);
    if (typePicker) typePicker.hidden = false;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    form.hidden = true;
    resetDetectedModels();
    showPickerView(group);
  }

  function openAdd(
    category = 'cat_platform',
    trigger: HTMLElement | null = null,
    fromPicker: boolean | string = false
  ): void {
    if (category === 'picker') {
      openTypePicker(trigger, 'root');
      return;
    }
    if (category === 'picker:oauth') {
      openTypePicker(trigger, 'oauth');
      return;
    }
    if (category === 'picker:api_key') {
      openTypePicker(trigger, 'api_key');
      return;
    }
    cancelActiveOAuth();
    editing = '';
    drawerCategory = (
      category === 'cat_platform' ||
      category === 'agy' ||
      category === 'codex' ||
      category === 'claude' ||
      category === 'official_api' ||
      category === 'custom' ||
      category === 'ollama'
        ? category
        : 'custom'
    );
    pickerReturnGroup = fromPicker
      ? typeof fromPicker === 'string'
        ? fromPicker === 'oauth' || fromPicker === 'api_key' || fromPicker === 'root'
          ? fromPicker
          : 'root'
        : pickerGroupForCategory(category)
      : '';
    form.hidden = true;
    form.reset();
    if (typePicker) typePicker.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = !pickerReturnGroup;
    resetDetectedModels();
    enabledInput.checked = true;
    openWizard(trigger || addConnectionBtn);

    let initialFocus: HTMLElement = labelInput;
    if (category === 'official_api') {
      wizardTitle.textContent = '添加官方 API Key';
      window.modelcatVisuals?.setIcon(wizardTitle, 'key');
      populateNetworkPolicy(null, 'inherit_workspace', true);
      applyOfficialProvider('openai');
      initialFocus = keyInput;
    } else if (category === 'agy') {
      wizardTitle.textContent = '添加 Antigravity 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'shield');
      populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
      setAgyAuth('antigravity');
      if (!catRelayPrefetched || !catRelayConfig) void prefetchCatRelayReady(true);
    } else if (category === 'codex') {
      wizardTitle.textContent = '添加 Codex 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'terminal');
      authSelect.value = 'oauth';
      protocolSelect.value = 'responses';
      populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
      updateProtocol();
      if (!catRelayPrefetched || !catRelayConfig) void prefetchCatRelayReady(true);
    } else if (category === 'claude') {
      wizardTitle.textContent = '添加 Claude 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'sparkle');
      authSelect.value = 'claude_oauth';
      protocolSelect.value = 'messages';
      labelInput.value = 'Claude 账号';
      populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
      updateProtocol();
      if (!catRelayPrefetched || !catRelayConfig) void prefetchCatRelayReady(true);
    } else if (category === 'cat_platform') {
      wizardTitle.textContent = '添加 CAT 平台来源';
      window.modelcatVisuals?.setIcon(wizardTitle, 'gateway');
      authSelect.value = 'cat_platform';
      protocolSelect.value = 'cat_platform';
      labelInput.value = 'CAT 平台';
      const initialCatBase = catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      baseInput.value = initialCatBase;
      populateNetworkPolicy(null, 'direct', false);
      setCatKeyMode('global');
      const seq = formSessionSeq;
      void prefetchCatRelayReady(false).then(() => {
        if (
          wizard.open &&
          !editing &&
          drawerCategory === 'cat_platform' &&
          formSessionSeq === seq
        ) {
          const currentBase = baseInput.value.trim();
          if (
            (!currentBase ||
              currentBase === initialCatBase ||
              currentBase === DEFAULT_CAT_GATEWAY_URL) &&
            catRelayConfig?.effective_gateway_url
          ) {
            baseInput.value = catRelayConfig.effective_gateway_url;
          }
          updateProtocol();
        }
      });
    } else if (category === 'ollama') {
      wizardTitle.textContent = '添加本地模型';
      window.modelcatVisuals?.setIcon(wizardTitle, 'chip');
      authSelect.value = 'key';
      protocolSelect.value = 'ollama';
      labelInput.value = '本地模型';
      baseInput.value = 'http://127.0.0.1:11434';
      populateNetworkPolicy(null, 'direct', false);
      updateProtocol();
    } else {
      wizardTitle.textContent = '添加自定义兼容接口';
      window.modelcatVisuals?.setIcon(wizardTitle, 'cloud');
      authSelect.value = 'key';
      protocolSelect.value = 'chat_completions';
      populateNetworkPolicy(null, 'inherit_workspace', true);
      updateProtocol();
    }
    form.hidden = false;
    focusDrawerField(initialFocus);
  }

  function openForm(connection: ExtendedConnectionItem, trigger: HTMLElement | null): void {
    cancelActiveOAuth();
    form.hidden = true;
    pickerReturnGroup = '';
    if (typePicker) typePicker.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    form.reset();
    openWizard(trigger);
    editing = connection.id;
    let matchedOfficial: ReturnType<typeof matchOfficialApiPreset> = null;
    if (isCatPlatform(connection)) {
      drawerCategory = 'cat_platform';
      authSelect.value = 'cat_platform';
      drawerCatKeyMode = connection.cat_key_mode === 'override' ? 'override' : 'global';
      if (catKeyModeSegmented) {
        for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
          'button[data-cat-key-mode]'
        )) {
          btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === drawerCatKeyMode));
        }
      }
    } else if (isAntigravity(connection)) {
      drawerCategory = 'agy';
      authSelect.value = 'antigravity';
    } else if (isClaudeOauth(connection)) {
      drawerCategory = 'claude';
      authSelect.value = 'claude_oauth';
    } else if (isCodexOauth(connection)) {
      drawerCategory = 'codex';
      authSelect.value = 'oauth';
    } else if (isLocalModelConnection(connection)) {
      drawerCategory = 'ollama';
      authSelect.value = 'key';
    } else if ((matchedOfficial = matchOfficialApiPreset(connection.base, connection.protocol))) {
      drawerCategory = 'official_api';
      drawerOfficialProvider = matchedOfficial.provider;
      authSelect.value = isGeminiKey(connection) ? 'gemini_api_key' : 'key';
    } else if (isGeminiKey(connection)) {
      drawerCategory = 'custom';
      authSelect.value = 'gemini_api_key';
    } else {
      drawerCategory = 'custom';
      authSelect.value = 'key';
    }
    labelInput.value = connection.label;
    baseInput.value = connection.base || matchedOfficial?.base || '';
    protocolSelect.value = connection.protocol;
    enabledInput.checked = connection.enabled !== false;
    populateNetworkPolicy(
      connection.network_policy,
      isAntigravity(connection) ? 'dedicated_proxy' : 'inherit_workspace',
      true,
      Boolean(connection.has_cat_relay_key)
    );

    const detectedModels = visibleConnectionModels(connection);
    populateDetectedModels(connection, detectedModels);
    wizardTitle.textContent = '编辑 ' + connection.label;
    window.modelcatVisuals?.setIcon(wizardTitle, protocolInfo(connection).icon);
    updateProtocol();
    form.hidden = false;
    focusDrawerField(labelInput);
  }

  let waitSaveController: AbortController | null = null;
  let formSessionSeq = 0;

  function cancelWaitSave(): void {
    if (waitSaveController) {
      waitSaveController.abort();
      waitSaveController = null;
    }
    const waitEl = byId('connection-wait');
    if (waitEl) waitEl.hidden = true;
  }

  function abortTrialStream(): void {
    if (trialController) {
      trialController.abort();
      trialController = null;
    }
  }

  function resetTrialSession(): void {
    trialSessionSeq++;
    promptField.value = '';
    requireById('trial-sent').textContent = '';
    requireById('inference-output').textContent = '';
    requireById('inference-error').textContent = '';
    requireById('trial-limit-note').textContent = '';
    for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
    metrics.hidden = true;
    trialRequestId = '';
    trialTrace = '';
    trialModel = '';
    workbench.dataset.phase = 'idle';
    workbench.removeAttribute('data-has-output');
    resetTrialDetails();
  }

  stopTrialBtn?.addEventListener('click', () => {
    abortTrialStream();
  });

  // In-drawer searchable model picker refs (wired before trialPanel so Escape closes popover first)
  const trialPickerWrap = requireById<HTMLDivElement>('trial-model-picker');
  const trialModelBar =
    trialPickerWrap.closest<HTMLElement>('.trial-model-bar') || trialPickerWrap;
  const trialPickerTrigger = requireById<HTMLButtonElement>('trial-model-picker-trigger');
  const trialPickerName = requireById<HTMLSpanElement>('trial-model-trigger-name');
  const trialPickerSource = requireById<HTMLSpanElement>('trial-model-trigger-source');
  const trialPickerPanel = requireById<HTMLDivElement>('trial-model-picker-panel');
  const trialPickerSearch = requireById<HTMLInputElement>('trial-model-picker-search');
  const trialPickerResults = requireById<HTMLDivElement>('trial-model-picker-results');
  const trialDestinationTrigger = requireById<HTMLButtonElement>('trial-destination-trigger');
  let trialPickerActiveIndex = -1;
  let trialPickerOpener: HTMLButtonElement | null = null;
  let trialPickerSuppressNextCancel = false;
  let trialDetailsSuppressNextCancel = false;

  function closeTrialPicker(restoreFocus = false): void {
    const wasOpen = !trialPickerPanel.hidden;
    trialPickerPanel.hidden = true;
    trialPickerResults.style.maxHeight = '';
    trialPickerTrigger.setAttribute('aria-expanded', 'false');
    trialDestinationTrigger.setAttribute('aria-expanded', 'false');
    trialPickerSearch.removeAttribute('aria-activedescendant');
    trialPickerActiveIndex = -1;
    const opener = trialPickerOpener;
    trialPickerOpener = null;
    if (wasOpen && restoreFocus) {
      const target =
        opener && opener.isConnected && !opener.disabled ? opener : trialPickerTrigger;
      if (!target.disabled) target.focus({ preventScroll: true });
    }
  }

  trialDrawer.addEventListener(
    'cancel',
    (event: Event) => {
      if (isTrialDetailsPopoverOpen() || trialDetailsSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        trialDetailsSuppressNextCancel = false;
        if (isTrialDetailsPopoverOpen()) {
          try {
            detailsPopover.hidePopover();
          } catch {
            // Popover may already be hidden.
          }
          detailsToggle.focus({ preventScroll: true });
        }
        return;
      }
      if (!trialPickerPanel.hidden || trialPickerSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        trialPickerSuppressNextCancel = false;
        if (!trialPickerPanel.hidden) closeTrialPicker(true);
      }
    },
    true
  );

  const trialPanel = createDrawer(
    trialDrawer,
    requireById<HTMLButtonElement>('model-trial-close'),
    {
      beforeClose: () => {
        closeTrialPicker(false);
        collapseComposer();
        abortTrialStream();
        resetTrialSession();
      },
      afterClose: finishTrial,
    }
  );

  wizard.addEventListener(
    'cancel',
    (event: Event) => {
      if (
        detectedSearchSuppressNextCancel ||
        (document.activeElement === detectedModelsSearch && detectedModelsSearch.value !== '')
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        detectedSearchSuppressNextCancel = false;
        if (detectedModelsSearch.value !== '') {
          detectedModelsSearch.value = '';
          renderDetectedModels();
        }
      }
    },
    true
  );

  const connectionPanel = createDrawer(
    wizard,
    requireById<HTMLButtonElement>('connection-cancel'),
    {
      beforeClose: () => {
        formSessionSeq++;
        cancelWaitSave();
        cancelActiveOAuth();
        resetDetectedModels();
        showKey(false);
        syncKeyToggle();
        showAgyCallback(false);
        showCodexCallback(false);
        showClaudeCode(false);
        showDrawerCatQuickKey(false);
        syncDrawerCatQuickKeyToggle();
      },
      afterClose: finishForm,
    }
  );

  function finishTrial(restoreFocus: boolean): void {
    debugTarget = undefined;
    resetTrialSession();
    updateTrialModel();
    if (restoreFocus && trialTrigger?.isConnected) trialTrigger.focus({ preventScroll: true });
  }

  function finishForm(restoreFocus: boolean): void {
    const origin = wizardTrigger?.isConnected
      ? wizardTrigger
      : rowSummary(editing) || addConnectionBtn;
    savingConnection = false;
    drawerCatQuickSave.disabled = false;
    baseInput.readOnly = false;
    form.reset();
    resetDetectedModels();
    syncKeyToggle();
    syncDrawerCatQuickKeyToggle();
    editing = '';
    pickerReturnGroup = '';
    agySecretHint.hidden = true;
    if (typePicker) typePicker.hidden = true;
    if (pickerLevel1) pickerLevel1.hidden = false;
    if (pickerOauth) pickerOauth.hidden = true;
    if (pickerApiKey) pickerApiKey.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    if (restoreFocus && origin) origin.focus({ preventScroll: true });
  }

  if (addConnectionBtn) {
    addConnectionBtn.onclick = () => {
      const meta = TOOLBAR_ACTION_META[source] || TOOLBAR_ACTION_META.all;
      if (meta.category === 'picker') openTypePicker(addConnectionBtn, 'root');
      else if (meta.category === 'picker:oauth') openTypePicker(addConnectionBtn, 'oauth');
      else if (meta.category === 'picker:api_key') openTypePicker(addConnectionBtn, 'api_key');
      else openAdd(meta.category, addConnectionBtn);
    };
  }

  typePicker?.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-picker-back]')) {
      const prevGroup =
        pickerOauth && !pickerOauth.hidden
          ? 'oauth'
          : pickerApiKey && !pickerApiKey.hidden
            ? 'api_key'
            : '';
      showPickerView('root', prevGroup ? '[data-pick-group="' + prevGroup + '"]' : '');
      return;
    }
    const groupCard = target.closest<HTMLElement>('[data-pick-group]');
    if (groupCard) {
      showPickerView(groupCard.dataset.pickGroup);
      return;
    }
    const card = target.closest<HTMLElement>('[data-pick-category]');
    if (!card) return;
    const cat = card.dataset.pickCategory || '';
    openAdd(cat, wizardTrigger || addConnectionBtn, pickerGroupForCategory(cat));
  });

  if (backToPickerBtn) {
    backToPickerBtn.onclick = () =>
      openTypePicker(
        wizardTrigger || addConnectionBtn,
        pickerReturnGroup === 'oauth' || pickerReturnGroup === 'api_key'
          ? pickerReturnGroup
          : 'root'
      );
  }
  updateToolbarAction();

  const waitNotice = requireById<HTMLDivElement>('connection-wait');
  const stopWaiting = requireById<HTMLButtonElement>('connection-stop');

  async function saveWhenReachable(
    endpoint: string,
    payload: ConnectionSavePayload,
    sessionSeq: number
  ): Promise<ExtendedConnectionItem | null> {
    if (!api) return null;
    cancelWaitSave();
    const controller = new AbortController();
    waitSaveController = controller;
    const { signal } = controller;
    stopWaiting.onclick = () => controller.abort();
    let probe = false;
    let probeAttempt = 0;
    const deadline = Date.now() + LOCAL_SAVE_POLL_MAX_MS;
    try {
      for (;;) {
        if (signal.aborted || sessionSeq !== formSessionSeq) return null;
        if (probe && Date.now() >= deadline) {
          throw new Error('等待本地服务超时，请确认服务已启动后重试');
        }
        try {
          if (!probe) {
            const saved = await api<ExtendedConnectionItem>(endpoint, payload, signal);
            if (signal.aborted) return null;
            return saved;
          }
          await api(endpoint + '?probe_only=true', payload, signal);
          signal.throwIfAborted();
          if (sessionSeq !== formSessionSeq) return null;
          waitNotice.hidden = true;
          probe = false;
          probeAttempt = 0;
        } catch (error) {
          if (signal.aborted || sessionSeq !== formSessionSeq || isAbortError(error)) return null;
          const apiErr = asApiError(error);
          if (!isInDesktop() || apiErr.code !== 'local_service_unreachable') throw error;
          probe = true;
          probeAttempt += 1;
          if (Date.now() >= deadline) {
            throw new Error('等待本地服务超时，请确认服务已启动后重试');
          }
          waitNotice.hidden = false;
          stopWaiting.disabled = false;
          const backoffMs = Math.min(15000, Math.round(2000 * Math.pow(1.5, Math.min(probeAttempt - 1, 6))));
          await waitWhileAwake(backoffMs, deadline, signal);
        }
      }
    } catch (error) {
      if (!signal.aborted && sessionSeq === formSessionSeq && !isAbortError(error)) throw error;
      return null;
    } finally {
      if (waitSaveController === controller) {
        waitSaveController = null;
        stopWaiting.onclick = null;
        waitNotice.hidden = true;
      }
    }
  }

  form.onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (deviceAttempt || antigravityAttempt || claudeAttempt || savingConnection) return;
    if (!validatePolicyBeforeSubmit()) return;
    const catPlatform =
      authSelect.value === 'cat_platform' || protocolSelect.value === 'cat_platform';
    const isOllamaProto = !catPlatform && protocolSelect.value === 'ollama';
    const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
    const local = isOllamaProto || (!catPlatform && drawerCategory === 'ollama');
    const agy = !catPlatform && !local && authSelect.value === 'antigravity';
    const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
    const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';

    if (agy && !editing) {
      if (!agySecretHint.hidden) return;
      void authorizeAntigravity();
      return;
    }
    if (codexOauth && !editing) {
      void authorizeDevice();
      return;
    }
    if (claudeOauth && !editing) {
      void authorizeClaude();
      return;
    }

    const sessionSeq = formSessionSeq;
    const wasEditing = Boolean(editing);
    const submit =
      event.submitter instanceof HTMLButtonElement ? event.submitter : submitConnection;
    void run(submit, formError, async () => {
      if (!api) return;
      const endpoint = editing ? '/api/connections/' + editing : '/api/connections';
      const label = labelInput.value.trim();
      const protocol = catPlatform
        ? 'cat_platform'
        : agy
          ? 'antigravity'
          : claudeOauth
            ? 'messages'
            : authSelect.value === 'gemini_api_key'
              ? 'gemini_api_key'
              : protocolSelect.value;
      const initialLabel = submit.textContent;
      savingConnection = true;
      updateProtocol();
      submit.textContent =
        codexOauth || agy || claudeOauth
          ? '正在保存…'
          : catPlatform
            ? '正在读取模型并保存…'
            : '正在验证并保存…';
      try {
        let value: ExtendedConnectionItem | null;
        if (catPlatform) {
          const payload: ConnectionSavePayload = {
            label,
            base: baseInput.value.trim(),
            protocol: 'cat_platform',
            cat_key_mode: drawerCatKeyMode,
            key: drawerCatKeyMode === 'override' ? keyInput.value : '',
          };
          if (editing) payload.enabled = enabledInput.checked;
          value = await api<ExtendedConnectionItem>(endpoint, payload);
        } else if (codexOauth) {
          const nextPolicy = readNetworkPolicy();
          const orig = connections.find((c) => c.id === editing);
          const policyChanged =
            JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) ||
            (orig?.enabled !== false) !== enabledInput.checked;
          if (policyChanged) {
            const codexPayload: ConnectionSavePayload = {
              label,
              protocol: 'responses',
              network_policy: nextPolicy,
              enabled: enabledInput.checked,
            };
            value = await api<ExtendedConnectionItem>(endpoint, codexPayload);
          } else {
            value = await api<ExtendedConnectionItem>(endpoint + '/rename', { label });
          }
        } else if (claudeOauth) {
          const nextPolicy = readNetworkPolicy();
          const orig = connections.find((c) => c.id === editing);
          const policyChanged =
            JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) ||
            (orig?.enabled !== false) !== enabledInput.checked;
          if (policyChanged) {
            const claudePayload: ConnectionSavePayload = {
              label,
              protocol: 'messages',
              network_policy: nextPolicy,
              enabled: enabledInput.checked,
            };
            value = await api<ExtendedConnectionItem>(endpoint, claudePayload);
          } else {
            value = await api<ExtendedConnectionItem>(endpoint + '/rename', { label });
          }
        } else if (agy) {
          const agyPayload: ConnectionSavePayload = {
            label,
            protocol: 'antigravity',
            network_policy: readNetworkPolicy(),
            enabled: enabledInput.checked,
          };
          value = await api<ExtendedConnectionItem>(endpoint, agyPayload);
        } else {
          const payload: ConnectionSavePayload = {
            label,
            base: baseInput.value.trim(),
            protocol,
            key: isOllamaProto ? '' : keyInput.value,
          };
          if (!isOllamaProto && !isLoopback) {
            payload.network_policy = readNetworkPolicy();
          }
          if (editing) payload.enabled = enabledInput.checked;
          value = await saveWhenReachable(endpoint, payload, sessionSeq);
        }
        if (!value) return;
        if (value.id) {
          catSummarySeq++;
          catAccountSummaries.delete(value.id);
          clearRenderedCatSummaryPills(value.id);
        }
        const savedVisibleCount = visibleConnectionModels(value).length;
        const savedCountText =
          isCatPlatform(value) && savedVisibleCount === 0
            ? '暂无可用模型'
            : savedVisibleCount + ' 个模型';
        if (sessionSeq !== formSessionSeq) {
          await refreshAsync();
          confirmChange(
            (wasEditing ? '已保存 ' : '已添加 ') + value.label + '（' + savedCountText + '）'
          );
          return;
        }
        await connectionPanel.close(false);
        await refreshAsync();
        confirmChange((wasEditing ? '已保存 ' : '已添加 ') + value.label + '（' + savedCountText + '）');
        (rowSummary(value.id) || addConnectionBtn)?.focus();
      } finally {
        if (sessionSeq === formSessionSeq) {
          savingConnection = false;
          submit.textContent = initialLabel;
          updateProtocol();
        }
      }
    });
  };

  // =========================================================================
  // LOCAL CATALOG, INTERACTIVE TRIAL DRAWER & CLIENT CONNECT DRAWER
  // =========================================================================
  const TRIAL_LAST_MODEL_KEY = 'modelcat.trial.lastModel';
  const CLIENT_CONNECT_LAST_MODEL_PREFIX = 'modelcat.clientConnect.lastModel.';
  let rawLocalModels: string[] = [];
  let localModels: string[] = [];
  let localAliases: Record<string, string> = {};
  let scopedRoutePrefixes = true;
  let trialSelectedModel = '';
  let nonChatFilterSignature = '';

  function readStorageItem(key: string): string {
    try {
      return localStorage.getItem(key) || '';
    } catch {
      return '';
    }
  }

  function writeStorageItem(key: string, value: string): void {
    if (!value) return;
    try {
      localStorage.setItem(key, value);
    } catch {
      // Ignore storage failures in private/restricted webviews.
    }
  }

  function fallbackClientIdForModel(modelId: string, choice?: Partial<ModelChoice>): string {
    const publicByRoute = new Map(
      Object.entries(localAliases).map(([name, route]) => [route, name])
    );
    const pooledNames = new Set(
      Object.entries(localAliases)
        .filter(([name, route]) => route === 'pool/' + name)
        .map(([name]) => name)
    );
    if (choice?.protocol === 'cat_platform') {
      return choice.cliModel || modelId;
    }
    return (
      publicByRoute.get(modelId) ||
      (choice?.name && pooledNames.has(choice.name) ? choice.name : choice?.cliModel || modelId)
    );
  }

  function choiceForModel(id: string): ModelChoice | undefined {
    for (const connection of connections) {
      const model = (connection.models || []).find((item) => item.id === id);
      if (model) {
        const filterBucket = sourceFilterForConnection(connection);
        if (isCatPlatform(connection)) {
          const shownName = displayModelName(connection, model);
          const isFree = model.source === 'self_free';
          let tag = isFree ? '自用' : 'CAT 付费';
          if (!isFree) {
            const cur = model.currency || 'USD';
            const inp = formatMicrosPrice(model.ask_input_micros_per_m, cur);
            const out = formatMicrosPrice(model.ask_output_micros_per_m, cur);
            if (inp && out) tag = 'CAT 付费 ' + inp + '/' + out;
          }
          const cleanLabel = shownName + ' (' + tag + ')';
          return {
            name: cleanLabel,
            rawName: shownName,
            source: connection.label,
            label: cleanLabel,
            protocol: connection.protocol,
            wire: model.wire || '',
            catSource: model.source || 'market_paid',
            badgeText: tag,
            badgeTone: isFree ? 'free' : 'paid',
            cliModel: model.cli_model || '',
            connectionId: connection.id,
            sourceFilter: filterBucket,
            routeScope: model.route_scope || '',
            bareModel: model.bare_model || '',
            releaseDate: model.release_date || '',
          };
        }
        const connLabel = String(connection.label || '').trim();
        const cleanLabel = connLabel ? model.name + ' (' + connLabel + ')' : model.name;
        return {
          name: model.name,
          rawName: model.name,
          source: connection.label,
          label: cleanLabel,
          protocol: connection.protocol,
          wire: connection.wire || '',
          cliModel: model.cli_model || '',
          connectionId: connection.id,
          sourceFilter: filterBucket,
          routeScope: model.route_scope || '',
          bareModel: model.bare_model || '',
          releaseDate: model.release_date || '',
        };
      }
    }
    return undefined;
  }

  interface TrialPickerItem {
    id: string;
    rawName: string;
    source: string;
    badgeText: string;
    badgeTone?: 'free' | 'paid';
  }

  function hasSelectableTrialModels(): boolean {
    return localModels.length > 0;
  }

  function resolveTrialSelectedModel(): string {
    if (trialSelectedModel && localModels.includes(trialSelectedModel)) {
      return trialSelectedModel;
    }
    const saved = readStorageItem(TRIAL_LAST_MODEL_KEY);
    if (saved && localModels.includes(saved)) {
      trialSelectedModel = saved;
      return saved;
    }
    const fallback = localModels[0] || '';
    trialSelectedModel = fallback;
    return fallback;
  }

  function activeTrialModelId(): string {
    if (debugTarget?.id && (testing || localModels.includes(debugTarget.id))) {
      return debugTarget.id;
    }
    return resolveTrialSelectedModel();
  }

  function trialPickerOptions(): HTMLButtonElement[] {
    return [...trialPickerResults.querySelectorAll<HTMLButtonElement>('.trial-model-option')];
  }

  function setTrialPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
    const options = trialPickerOptions();
    if (!options.length) {
      trialPickerActiveIndex = -1;
      trialPickerSearch.removeAttribute('aria-activedescendant');
      return;
    }
    const clamped = ((nextIndex % options.length) + options.length) % options.length;
    trialPickerActiveIndex = clamped;
    for (let i = 0; i < options.length; i++) {
      options[i].toggleAttribute('data-active', i === clamped);
    }
    const activeOption = options[clamped];
    trialPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
    if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
  }

  function sizeTrialPickerPanel(): void {
    if (trialPickerPanel.hidden) return;
    const drawerBottom = trialDrawer.getBoundingClientRect().bottom;
    const resultsTop = trialPickerResults.getBoundingClientRect().top;
    if (!drawerBottom || !resultsTop) return;
    const available = Math.floor(drawerBottom - resultsTop - 22);
    const maxHeight = Math.max(96, Math.min(336, available));
    trialPickerResults.style.maxHeight = maxHeight + 'px';
  }

  function refreshTrialPicker(preferSelected = false): void {
    if (trialPickerPanel.hidden) return;
    const previousActiveId = preferSelected
      ? ''
      : trialPickerOptions()[trialPickerActiveIndex]?.dataset.value || '';
    const rawQuery = trialPickerSearch.value.trim().toLowerCase();
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const selectedId = activeTrialModelId();
    const groups = new Map<string, TrialPickerItem[]>();
    for (const modelId of localModels) {
      if (!modelId) continue;
      const choice = choiceForModel(modelId);
      const rawName = choice?.rawName || choice?.name || modelId;
      const src = choice?.source || '可用模型';
      const badgeText = choice?.badgeText || '';
      const clientId = fallbackClientIdForModel(modelId, choice);
      const labelText = choice?.label || modelId;
      const catHint =
        choice?.catSource === 'self_free'
          ? '云端自用（不扣余额）'
          : choice?.catSource
            ? '云端计费（按量计费）'
            : '';
      if (tokens.length) {
        const haystack = [modelId, clientId, labelText, rawName, src, badgeText, catHint]
          .join(' ')
          .toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) continue;
      }
      let listForSrc = groups.get(src);
      if (!listForSrc) {
        listForSrc = [];
        groups.set(src, listForSrc);
      }
      listForSrc.push({
        id: modelId,
        rawName,
        source: src,
        badgeText,
        badgeTone: choice?.badgeTone,
      });
    }

    const content = document.createDocumentFragment();
    let optionSeq = 0;
    let selectedOptionIndex = -1;
    let preservedActiveIndex = -1;
    for (const [src, models] of groups) {
      models.sort((a, b) => {
        const ca = choiceForModel(a.id);
        const cb = choiceForModel(b.id);
        return compareModelsByReleaseDate(ca?.releaseDate, cb?.releaseDate, a.rawName, b.rawName);
      });
      const group = document.createElement('div');
      group.className = 'trial-model-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', src);

      const head = document.createElement('div');
      head.className = 'trial-model-group-head';
      const title = document.createElement('span');
      title.textContent = src;
      const count = document.createElement('span');
      count.className = 'trial-model-group-count';
      count.textContent = String(models.length);
      head.append(title, count);
      group.append(head);

      for (const model of models) {
        const isSelected = model.id === selectedId;
        if (isSelected) selectedOptionIndex = optionSeq;
        if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
        const item = document.createElement('button');
        item.type = 'button';
        item.tabIndex = -1;
        item.className = 'trial-model-option';
        item.id = 'trial-model-opt-' + optionSeq;
        item.setAttribute('role', 'option');
        item.dataset.value = model.id;
        item.setAttribute('aria-selected', String(isSelected));
        optionSeq++;

        const nameEl = document.createElement('span');
        nameEl.className = 'trial-model-option-name';
        nameEl.textContent = model.rawName;

        const metaEl = document.createElement('span');
        metaEl.className = 'trial-model-option-meta';
        if (model.badgeText) {
          const badgeEl = document.createElement('span');
          badgeEl.className = 'trial-model-badge';
          if (model.badgeTone) badgeEl.dataset.tone = model.badgeTone;
          badgeEl.textContent = model.badgeText;
          metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'trial-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        item.append(nameEl, metaEl);
        group.append(item);
      }
      content.append(group);
    }
    if (!groups.size) {
      const empty = document.createElement('p');
      empty.className = 'trial-model-empty';
      empty.textContent = '没有匹配的模型';
      content.append(empty);
    }
    trialPickerResults.replaceChildren(content);
    sizeTrialPickerPanel();
    if (!optionSeq) {
      setTrialPickerActiveIndex(-1, false);
      return;
    }
    const targetIdx =
      preservedActiveIndex >= 0
        ? preservedActiveIndex
        : (preferSelected || !tokens.length) && selectedOptionIndex >= 0
          ? selectedOptionIndex
          : 0;
    setTrialPickerActiveIndex(targetIdx, preferSelected);
  }

  function openTrialPicker(opener: HTMLButtonElement): void {
    if (testing || !hasSelectableTrialModels()) return;
    if (isTrialDetailsPopoverOpen()) {
      try {
        detailsPopover.hidePopover();
      } catch {
        // Ignore if already closed.
      }
    }
    if (!trialPickerPanel.hidden) {
      closeTrialPicker(true);
      return;
    }
    trialPickerOpener = opener;
    trialPickerSearch.value = '';
    trialPickerPanel.hidden = false;
    trialPickerTrigger.setAttribute('aria-expanded', 'true');
    trialDestinationTrigger.setAttribute('aria-expanded', 'true');
    refreshTrialPicker(true);
    trialPickerSearch.focus({ preventScroll: true });
  }

  function selectTrialModel(id: string): void {
    if (testing || !id) return;
    if (!localModels.includes(id)) return;
    trialSelectedModel = id;
    writeStorageItem(TRIAL_LAST_MODEL_KEY, id);
    debugTarget = { id, ...choiceForModel(id) };
    updateTrialModel();
    closeTrialPicker(false);
    promptField.focus({ preventScroll: true });
  }

  function syncTrialPickerTrigger(
    id: string,
    choice: ModelChoice | Partial<ModelChoice> | undefined,
    hasAnyModel: boolean
  ): void {
    const disabled = testing || !hasAnyModel;
    trialPickerTrigger.disabled = disabled;
    trialDestinationTrigger.disabled = disabled;
    if (disabled) closeTrialPicker(false);
    if (!hasAnyModel) {
      trialPickerName.textContent = '暂无可用模型';
      trialPickerSource.textContent = '';
      trialPickerSource.hidden = true;
      trialPickerTrigger.title = '暂无可用模型';
      trialDestinationTrigger.title = '';
      return;
    }
    const shownName = choice?.rawName || choice?.name || id || '选择模型';
    const srcText = choice?.source || '';
    trialPickerName.textContent = shownName;
    trialPickerSource.textContent = srcText;
    trialPickerSource.hidden = !srcText;
    trialPickerTrigger.title = srcText ? shownName + ' ' + srcText : shownName;
    trialDestinationTrigger.title = disabled ? '' : '点击切换调试模型';
  }

  const trialModelLabel = trialModelBar.querySelector<HTMLLabelElement>(
    'label[for="trial-model-picker-trigger"]'
  );
  const preventTrialPickerBlurWhileOpen = (event: MouseEvent): void => {
    if (!trialPickerPanel.hidden) event.preventDefault();
  };
  trialPickerTrigger.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialModelLabel?.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialDestinationTrigger.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialPickerTrigger.onclick = () => openTrialPicker(trialPickerTrigger);
  trialDestinationTrigger.onclick = () => openTrialPicker(trialDestinationTrigger);
  trialPickerSearch.oninput = () => refreshTrialPicker(false);
  trialPickerResults.onclick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item || !item.dataset.value) return;
    selectTrialModel(item.dataset.value);
  };
  trialPickerResults.addEventListener('pointermove', (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item) return;
    const idx = trialPickerOptions().indexOf(item);
    if (idx >= 0 && idx !== trialPickerActiveIndex) {
      setTrialPickerActiveIndex(idx, false);
    }
  });
  trialPickerPanel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (trialPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setTrialPickerActiveIndex(trialPickerActiveIndex + 1, true);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setTrialPickerActiveIndex(
        trialPickerActiveIndex < 0 ? 0 : trialPickerActiveIndex - 1,
        true
      );
      return;
    }
    if (event.key === 'Home' && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
      event.preventDefault();
      setTrialPickerActiveIndex(0, true);
      return;
    }
    if (event.key === 'End' && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
      event.preventDefault();
      const opts = trialPickerOptions();
      if (opts.length) setTrialPickerActiveIndex(opts.length - 1, true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const opts = trialPickerOptions();
      const picked = opts[trialPickerActiveIndex] || opts[0];
      if (picked?.dataset.value) selectTrialModel(picked.dataset.value);
    }
  });
  trialDrawer.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && isTrialDetailsPopoverOpen()) {
      trialDetailsSuppressNextCancel = true;
      setTimeout(() => {
        trialDetailsSuppressNextCancel = false;
      }, 0);
      return;
    }
    if (event.key === 'Escape' && !trialPickerPanel.hidden) {
      trialPickerSuppressNextCancel = true;
      setTimeout(() => {
        trialPickerSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      closeTrialPicker(true);
    }
  });
  trialDrawer.addEventListener('keyup', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      trialPickerSuppressNextCancel = false;
      trialDetailsSuppressNextCancel = false;
    }
  });
  trialDrawer.addEventListener('pointerdown', (event: PointerEvent) => {
    if (trialPickerPanel.hidden) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target) return;
    if (trialModelBar.contains(target) || trialDestinationTrigger.contains(target)) return;
    closeTrialPicker(false);
  });
  trialPickerWrap.addEventListener('focusout', (event: FocusEvent) => {
    if (trialPickerPanel.hidden) return;
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (next && !trialModelBar.contains(next) && !trialDestinationTrigger.contains(next)) {
      closeTrialPicker(false);
    }
  });
  window.addEventListener('resize', () => {
    if (!trialPickerPanel.hidden) sizeTrialPickerPanel();
    if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
  });

  // =========================================================================
  // LOCAL CLIENT INTEGRATION SLIDE-OVER DRAWER (#local-client-connect-drawer)
  // =========================================================================
  const clientConnectDrawer = requireById<HTMLDialogElement>('local-client-connect-drawer');
  const clientConnectCloseBtn = requireById<HTMLButtonElement>('client-connect-close');
  const clientConnectScopeBar = requireById<HTMLDivElement>('client-connect-scope-bar');
  const clientConnectScopeLabel = requireById<HTMLSpanElement>('client-connect-scope-label');
  const clientConnectShowAllBtn = requireById<HTMLButtonElement>('client-connect-show-all');
  const clientConnectEmpty = requireById<HTMLDivElement>('client-connect-empty');
  const clientConnectEmptyText = requireById<HTMLParagraphElement>('client-connect-empty-text');
  const clientConnectResetScopeBtn = requireById<HTMLButtonElement>('client-connect-reset-scope');
  const clientConnectAddSourceBtn = requireById<HTMLButtonElement>('client-connect-add-source');
  const clientConnectContent = requireById<HTMLDivElement>('client-connect-content');
  const clientConnectPickerWrap = requireById<HTMLDivElement>('client-connect-picker');
  const clientConnectModelTrigger = requireById<HTMLButtonElement>('client-connect-model-trigger');
  const clientConnectTriggerName = requireById<HTMLSpanElement>('client-connect-trigger-name');
  const clientConnectTriggerSource = requireById<HTMLSpanElement>('client-connect-trigger-source');
  const clientConnectPickerPanel = requireById<HTMLDivElement>('client-connect-picker-panel');
  const clientConnectPickerSearch = requireById<HTMLInputElement>('client-connect-picker-search');
  const clientConnectPickerResults = requireById<HTMLDivElement>('client-connect-picker-results');
  const clientConnectClientName = requireById<HTMLSpanElement>('client-connect-client-name');
  const clientConnectBaseUrl = requireById<HTMLElement>('client-connect-base-url');
  const clientConnectGatewayKey = requireById<HTMLElement>('client-connect-gateway-key');
  const clientConnectCopyUrlBtn = requireById<HTMLButtonElement>('client-connect-copy-url');
  const clientConnectCopyModelBtn = requireById<HTMLButtonElement>('client-connect-copy-model');
  const clientConnectToggleKeyBtn = requireById<HTMLButtonElement>('client-connect-toggle-key');
  const clientConnectCopyKeyBtn = requireById<HTMLButtonElement>('client-connect-copy-key');

  let clientConnectScope: SourceFilter = 'all';
  let clientConnectSelectedModel = '';
  let clientConnectGuideModelId = '';
  let clientConnectTrigger: HTMLElement | null | undefined;
  let clientConnectPickerActiveIndex = -1;
  let clientConnectPickerSuppressNextCancel = false;
  let clientConnectKeyRequest: AbortController | null = null;
  let clientConnectKeyRevealed = false;
  const clientConnectCopyTimers = new WeakMap<HTMLButtonElement, number>();

  function maskClientConnectKey(): void {
    if (clientConnectKeyRequest) {
      clientConnectKeyRequest.abort();
      clientConnectKeyRequest = null;
    }
    clientConnectKeyRevealed = false;
    clientConnectGatewayKey.textContent = '••••••••';
    clientConnectGatewayKey.setAttribute('aria-label', '本地网关密钥，已隐藏');
    clientConnectToggleKeyBtn.disabled = false;
    clientConnectToggleKeyBtn.setAttribute('aria-pressed', 'false');
    clientConnectToggleKeyBtn.setAttribute('aria-label', '显示本地网关密钥');
    clientConnectToggleKeyBtn.title = '显示本地网关密钥';
    window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, 'eye');
  }

  function closeClientConnectPicker(restoreFocus = false): void {
    const wasOpen = !clientConnectPickerPanel.hidden;
    clientConnectPickerPanel.hidden = true;
    clientConnectPickerResults.style.maxHeight = '';
    clientConnectModelTrigger.setAttribute('aria-expanded', 'false');
    clientConnectPickerSearch.removeAttribute('aria-activedescendant');
    clientConnectPickerActiveIndex = -1;
    if (wasOpen && restoreFocus && !clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  }

  clientConnectDrawer.addEventListener(
    'cancel',
    (event: Event) => {
      if (!clientConnectPickerPanel.hidden || clientConnectPickerSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        clientConnectPickerSuppressNextCancel = false;
        if (!clientConnectPickerPanel.hidden) closeClientConnectPicker(true);
      }
    },
    true
  );

  const clientConnectPanel = createDrawer(clientConnectDrawer, clientConnectCloseBtn, {
    beforeClose: () => {
      closeClientConnectPicker(false);
      maskClientConnectKey();
    },
    afterClose: (restoreFocus) => {
      if (restoreFocus && clientConnectTrigger?.isConnected) {
        clientConnectTrigger.focus({ preventScroll: true });
      }
    },
  });

  function modelsForClientConnectScope(scope: SourceFilter): string[] {
    const filtered =
      scope === 'all'
        ? localModels.slice()
        : localModels.filter((modelId) => {
            const choice = choiceForModel(modelId);
            return choice?.sourceFilter === scope;
          });
    filtered.sort((a, b) => {
      const ca = choiceForModel(a);
      const cb = choiceForModel(b);
      return compareModelsByReleaseDate(
        ca?.releaseDate,
        cb?.releaseDate,
        ca?.rawName || ca?.name || a,
        cb?.rawName || cb?.name || b
      );
    });
    return filtered;
  }

  function clientConnectPickerOptions(): HTMLButtonElement[] {
    return [
      ...clientConnectPickerResults.querySelectorAll<HTMLButtonElement>('.trial-model-option'),
    ];
  }

  function setClientConnectPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
    const options = clientConnectPickerOptions();
    if (!options.length) {
      clientConnectPickerActiveIndex = -1;
      clientConnectPickerSearch.removeAttribute('aria-activedescendant');
      return;
    }
    const clamped = ((nextIndex % options.length) + options.length) % options.length;
    clientConnectPickerActiveIndex = clamped;
    for (let i = 0; i < options.length; i++) {
      options[i].toggleAttribute('data-active', i === clamped);
    }
    const activeOption = options[clamped];
    clientConnectPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
    if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
  }

  function sizeClientConnectPickerPanel(): void {
    if (clientConnectPickerPanel.hidden) return;
    const drawerBottom = clientConnectDrawer.getBoundingClientRect().bottom;
    const resultsTop = clientConnectPickerResults.getBoundingClientRect().top;
    if (!drawerBottom || !resultsTop) return;
    const available = Math.floor(drawerBottom - resultsTop - 22);
    const maxHeight = Math.max(96, Math.min(320, available));
    clientConnectPickerResults.style.maxHeight = maxHeight + 'px';
  }

  function refreshClientConnectPicker(preferSelected = false): void {
    if (clientConnectPickerPanel.hidden) return;
    const previousActiveId = preferSelected
      ? ''
      : clientConnectPickerOptions()[clientConnectPickerActiveIndex]?.dataset.value || '';
    const rawQuery = clientConnectPickerSearch.value.trim().toLowerCase();
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const scopedModels = modelsForClientConnectScope(clientConnectScope);
    const groups = new Map<string, TrialPickerItem[]>();
    for (const modelId of scopedModels) {
      const choice = choiceForModel(modelId);
      const rawName = choice?.rawName || choice?.name || modelId;
      const src = choice?.source || '可用模型';
      const badgeText = choice?.badgeText || '';
      const clientId = fallbackClientIdForModel(modelId, choice);
      const labelText = choice?.label || modelId;
      const catHint =
        choice?.catSource === 'self_free'
          ? '云端自用（不扣余额）'
          : choice?.catSource
            ? '云端计费（按量计费）'
            : '';
      if (tokens.length) {
        const haystack = [modelId, clientId, labelText, rawName, src, badgeText, catHint]
          .join(' ')
          .toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) continue;
      }
      let listForSrc = groups.get(src);
      if (!listForSrc) {
        listForSrc = [];
        groups.set(src, listForSrc);
      }
      listForSrc.push({
        id: modelId,
        rawName,
        source: src,
        badgeText,
        badgeTone: choice?.badgeTone,
      });
    }

    const content = document.createDocumentFragment();
    let optionSeq = 0;
    let selectedOptionIndex = -1;
    let preservedActiveIndex = -1;
    for (const [src, models] of groups) {
      models.sort((a, b) => {
        const ca = choiceForModel(a.id);
        const cb = choiceForModel(b.id);
        return compareModelsByReleaseDate(ca?.releaseDate, cb?.releaseDate, a.rawName, b.rawName);
      });
      const group = document.createElement('div');
      group.className = 'trial-model-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', src);

      const head = document.createElement('div');
      head.className = 'trial-model-group-head';
      const title = document.createElement('span');
      title.textContent = src;
      const count = document.createElement('span');
      count.className = 'trial-model-group-count';
      count.textContent = String(models.length);
      head.append(title, count);
      group.append(head);

      for (const model of models) {
        const isSelected = model.id === clientConnectSelectedModel;
        if (isSelected) selectedOptionIndex = optionSeq;
        if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
        const item = document.createElement('button');
        item.type = 'button';
        item.tabIndex = -1;
        item.className = 'trial-model-option';
        item.id = 'client-connect-opt-' + optionSeq;
        item.setAttribute('role', 'option');
        item.dataset.value = model.id;
        item.setAttribute('aria-selected', String(isSelected));
        optionSeq++;

        const nameEl = document.createElement('span');
        nameEl.className = 'trial-model-option-name';
        nameEl.textContent = model.rawName;

        const metaEl = document.createElement('span');
        metaEl.className = 'trial-model-option-meta';
        if (model.badgeText) {
          const badgeEl = document.createElement('span');
          badgeEl.className = 'trial-model-badge';
          if (model.badgeTone) badgeEl.dataset.tone = model.badgeTone;
          badgeEl.textContent = model.badgeText;
          metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'trial-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        item.append(nameEl, metaEl);
        group.append(item);
      }
      content.append(group);
    }
    if (!groups.size) {
      const empty = document.createElement('p');
      empty.className = 'trial-model-empty';
      empty.textContent = '没有匹配的模型';
      content.append(empty);
    }
    clientConnectPickerResults.replaceChildren(content);
    sizeClientConnectPickerPanel();
    if (!optionSeq) {
      setClientConnectPickerActiveIndex(-1, false);
      return;
    }
    const targetIdx =
      preservedActiveIndex >= 0
        ? preservedActiveIndex
        : (preferSelected || !tokens.length) && selectedOptionIndex >= 0
          ? selectedOptionIndex
          : 0;
    setClientConnectPickerActiveIndex(targetIdx, preferSelected);
  }

  function renderClientConnectDrawer(): void {
    const scopedModels = modelsForClientConnectScope(clientConnectScope);
    const hasAnyOverall = localModels.length > 0;
    const isFiltered = clientConnectScope !== 'all';

    clientConnectScopeBar.hidden = !isFiltered;
    if (isFiltered) {
      clientConnectScopeLabel.textContent =
        '当前范围：' + (SOURCE_FILTER_LABELS[clientConnectScope] || clientConnectScope);
      clientConnectShowAllBtn.hidden = !(hasAnyOverall && scopedModels.length > 0);
    } else {
      clientConnectScopeLabel.textContent = '';
      clientConnectShowAllBtn.hidden = true;
    }

    if (!scopedModels.length) {
      clientConnectSelectedModel = '';
      clientConnectGuideModelId = '';
      clientConnectCopyModelBtn.dataset.modelId = '';
      closeClientConnectPicker(false);
      clientConnectContent.hidden = true;
      clientConnectEmpty.hidden = false;
      clientConnectEmptyText.textContent = isFiltered
        ? '当前筛选下没有可接入的模型'
        : '尚未添加可用的模型来源';
      clientConnectResetScopeBtn.hidden = !(isFiltered && hasAnyOverall);
      clientConnectAddSourceBtn.hidden = hasAnyOverall;
      return;
    }

    clientConnectEmpty.hidden = true;
    clientConnectContent.hidden = false;

    if (!clientConnectSelectedModel || !scopedModels.includes(clientConnectSelectedModel)) {
      const saved = readStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + clientConnectScope);
      if (saved && scopedModels.includes(saved)) {
        clientConnectSelectedModel = saved;
      } else {
        const preferredOwn =
          scopedModels.find((id) => choiceForModel(id)?.sourceFilter !== 'cat_platform') ??
          scopedModels.find((id) => choiceForModel(id)?.catSource !== 'market_paid');
        clientConnectSelectedModel = preferredOwn ?? scopedModels[0];
      }
    }

    const modelId = clientConnectSelectedModel;
    const choice = choiceForModel(modelId);
    const shownName = choice?.rawName || choice?.name || modelId;
    const srcText = choice?.source || '';

    const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
    const guide = resolveLocalClientGuide(
      modelId,
      choice,
      origin,
      scopedRoutePrefixes,
      fallbackClientIdForModel(modelId, choice)
    );
    const displayedModelId = guide.modelId || shownName;
    clientConnectGuideModelId = guide.modelId || '';
    clientConnectCopyModelBtn.dataset.modelId = clientConnectGuideModelId;

    clientConnectModelTrigger.disabled = false;
    clientConnectTriggerName.textContent = displayedModelId;
    clientConnectTriggerSource.textContent = srcText;
    clientConnectTriggerSource.hidden = !srcText;
    clientConnectModelTrigger.title = srcText ? displayedModelId + ' ' + srcText : displayedModelId;

    clientConnectClientName.textContent = guide.clientName;
    clientConnectBaseUrl.textContent = guide.baseUrl;
    clientConnectCopyUrlBtn.disabled = !guide.baseUrl;
    clientConnectCopyModelBtn.disabled = !clientConnectGuideModelId;
    clientConnectToggleKeyBtn.disabled = false;
    clientConnectCopyKeyBtn.disabled = false;

    if (!clientConnectPickerPanel.hidden) refreshClientConnectPicker(false);
  }

  function selectClientConnectModel(id: string): void {
    const scopedModels = modelsForClientConnectScope(clientConnectScope);
    if (!id || !scopedModels.includes(id)) return;
    clientConnectSelectedModel = id;
    writeStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + clientConnectScope, id);
    renderClientConnectDrawer();
    closeClientConnectPicker(true);
  }

  function openClientConnectPicker(): void {
    if (clientConnectModelTrigger.disabled) return;
    if (!clientConnectPickerPanel.hidden) {
      closeClientConnectPicker(true);
      return;
    }
    clientConnectPickerSearch.value = '';
    clientConnectPickerPanel.hidden = false;
    clientConnectModelTrigger.setAttribute('aria-expanded', 'true');
    refreshClientConnectPicker(true);
    clientConnectPickerSearch.focus({ preventScroll: true });
  }

  function openClientConnect(trigger: HTMLElement | null = null): void {
    clientConnectTrigger = trigger || openClientConnectBtn;
    clientConnectScope = source;
    clientConnectSelectedModel = '';
    maskClientConnectKey();
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    clientConnectPanel.open();
    const titleEl = byId('client-connect-title');
    if (titleEl) {
      titleEl.focus({ preventScroll: true });
    } else if (!clientConnectResetScopeBtn.hidden) {
      clientConnectResetScopeBtn.focus({ preventScroll: true });
    } else if (!clientConnectAddSourceBtn.hidden) {
      clientConnectAddSourceBtn.focus({ preventScroll: true });
    } else {
      clientConnectCloseBtn.focus({ preventScroll: true });
    }
  }

  async function copyClientConnectValue(
    btn: HTMLButtonElement,
    getText: () => Promise<string> | string,
    toastLabel: string
  ): Promise<void> {
    try {
      const value = await getText();
      if (!value) return;
      const ok = await copyTextWithFallback(value);
      if (!ok) throw new Error('剪贴板不可用');
      const prevTimer = clientConnectCopyTimers.get(btn);
      if (prevTimer) window.clearTimeout(prevTimer);
      window.modelcatVisuals?.setIcon(btn, 'check');
      btn.title = '已复制';
      confirmChange('已复制' + toastLabel);
      const restoreTitle = btn.getAttribute('aria-label') || toastLabel;
      clientConnectCopyTimers.set(
        btn,
        window.setTimeout(() => {
          window.modelcatVisuals?.setIcon(btn, 'copy');
          btn.title = restoreTitle;
        }, 1500)
      );
    } catch (error) {
      confirmChange('复制失败：' + getErrorMessage(error));
    }
  }

  openClientConnectBtn?.addEventListener('click', () => {
    openClientConnect(openClientConnectBtn);
  });
  clientConnectShowAllBtn.onclick = () => {
    clientConnectScope = 'all';
    clientConnectSelectedModel = '';
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    if (!clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  };
  clientConnectResetScopeBtn.onclick = () => {
    clientConnectScope = 'all';
    clientConnectSelectedModel = '';
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    if (!clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  };
  clientConnectAddSourceBtn.onclick = async () => {
    await clientConnectPanel.close(false);
    openAdd('picker', addConnectionBtn);
  };
  const clientConnectModelField = clientConnectPickerWrap.closest<HTMLElement>(
    '.client-connect-model-field'
  );
  const clientConnectModelLabel = clientConnectModelField?.querySelector<HTMLLabelElement>(
    'label[for="client-connect-model-trigger"]'
  );
  const preventClientConnectPickerBlurWhileOpen = (event: MouseEvent): void => {
    if (!clientConnectPickerPanel.hidden) event.preventDefault();
  };
  clientConnectModelTrigger.addEventListener('mousedown', preventClientConnectPickerBlurWhileOpen);
  clientConnectModelLabel?.addEventListener('mousedown', preventClientConnectPickerBlurWhileOpen);
  clientConnectModelTrigger.onclick = openClientConnectPicker;
  clientConnectPickerSearch.oninput = () => refreshClientConnectPicker(false);
  clientConnectPickerResults.onclick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item || !item.dataset.value) return;
    selectClientConnectModel(item.dataset.value);
  };
  clientConnectPickerResults.addEventListener('pointermove', (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item) return;
    const idx = clientConnectPickerOptions().indexOf(item);
    if (idx >= 0 && idx !== clientConnectPickerActiveIndex) {
      setClientConnectPickerActiveIndex(idx, false);
    }
  });
  clientConnectPickerPanel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (clientConnectPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setClientConnectPickerActiveIndex(clientConnectPickerActiveIndex + 1, true);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setClientConnectPickerActiveIndex(
        clientConnectPickerActiveIndex < 0 ? 0 : clientConnectPickerActiveIndex - 1,
        true
      );
      return;
    }
    if (
      event.key === 'Home' &&
      (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)
    ) {
      event.preventDefault();
      setClientConnectPickerActiveIndex(0, true);
      return;
    }
    if (
      event.key === 'End' &&
      (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)
    ) {
      event.preventDefault();
      const opts = clientConnectPickerOptions();
      if (opts.length) setClientConnectPickerActiveIndex(opts.length - 1, true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const opts = clientConnectPickerOptions();
      const picked = opts[clientConnectPickerActiveIndex] || opts[0];
      if (picked?.dataset.value) selectClientConnectModel(picked.dataset.value);
    }
  });
  clientConnectDrawer.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !clientConnectPickerPanel.hidden) {
      clientConnectPickerSuppressNextCancel = true;
      setTimeout(() => {
        clientConnectPickerSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      closeClientConnectPicker(true);
    }
  });
  clientConnectDrawer.addEventListener('keyup', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      clientConnectPickerSuppressNextCancel = false;
    }
  });
  clientConnectDrawer.addEventListener('pointerdown', (event: PointerEvent) => {
    if (clientConnectPickerPanel.hidden) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target) return;
    if (clientConnectPickerWrap.contains(target) || clientConnectModelLabel?.contains(target)) {
      return;
    }
    closeClientConnectPicker(false);
  });
  clientConnectPickerWrap.addEventListener('focusout', (event: FocusEvent) => {
    if (clientConnectPickerPanel.hidden) return;
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (next && !clientConnectPickerWrap.contains(next) && !clientConnectModelLabel?.contains(next)) {
      closeClientConnectPicker(false);
    }
  });
  window.addEventListener('resize', () => {
    if (!clientConnectPickerPanel.hidden) sizeClientConnectPickerPanel();
  });

  clientConnectCopyUrlBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyUrlBtn,
      () => clientConnectBaseUrl.textContent || '',
      '客户端基础地址'
    );
  clientConnectCopyModelBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyModelBtn,
      () => clientConnectGuideModelId,
      '模型 ID'
    );
  clientConnectCopyKeyBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyKeyBtn,
      async () => {
        if (!api) throw new Error('节点尚未就绪');
        const result = await api<{ key: string }>('/api/local-key');
        return result.key;
      },
      '本地网关密钥'
    );
  clientConnectToggleKeyBtn.onclick = async () => {
    if (clientConnectKeyRevealed) {
      maskClientConnectKey();
      return;
    }
    if (!api) return;
    const request = new AbortController();
    clientConnectKeyRequest = request;
    clientConnectToggleKeyBtn.disabled = true;
    try {
      const { key } = await api<{ key: string }>('/api/local-key', undefined, request.signal);
      if (request.signal.aborted) return;
      clientConnectKeyRevealed = true;
      clientConnectGatewayKey.textContent = key;
      clientConnectGatewayKey.removeAttribute('aria-label');
      clientConnectToggleKeyBtn.setAttribute('aria-pressed', 'true');
      clientConnectToggleKeyBtn.setAttribute('aria-label', '隐藏本地网关密钥');
      clientConnectToggleKeyBtn.title = '隐藏本地网关密钥';
      window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, 'eyeOff');
    } catch (error) {
      if (!request.signal.aborted) {
        confirmChange('读取本地网关密钥失败：' + getErrorMessage(error));
      }
    } finally {
      if (clientConnectKeyRequest === request) {
        clientConnectKeyRequest = null;
        clientConnectToggleKeyBtn.disabled = false;
      }
    }
  };
  window.addEventListener('pagehide', maskClientConnectKey);

  function openModelTest(id: string, trigger: HTMLElement | null): void {
    const resolvedId = id || resolveTrialSelectedModel();
    if (!resolvedId) {
      confirmChange('暂无可调试的模型，请先添加模型来源');
      return;
    }
    if (testing && trialModel !== resolvedId) {
      confirmChange('请等待当前回复完成后再切换模型');
      return;
    }
    if (!testing) resetTrialSession();
    trialSelectedModel = resolvedId;
    writeStorageItem(TRIAL_LAST_MODEL_KEY, resolvedId);
    debugTarget = { id: resolvedId, ...choiceForModel(resolvedId) };
    trialTrigger = trigger;
    updateTrialModel();
    trialPanel.open();
    if (testing) followLatestReply();
    else reader.scrollTop = 0;
    promptField.focus({ preventScroll: true });
  }

  function openTrial(trigger: HTMLElement | null = null, modelId = ''): void {
    openModelTest(modelId || resolveTrialSelectedModel(), trigger);
  }

  function updateTrialModel(_modelId?: string): void {
    if (!testing && debugTarget && !localModels.includes(debugTarget.id)) {
      const nextId = resolveTrialSelectedModel();
      debugTarget = nextId ? { id: nextId, ...choiceForModel(nextId) } : undefined;
    }
    const id = activeTrialModelId();
    const hasAnyModel = hasSelectableTrialModels();
    const available = !!id && localModels.includes(id);
    if (trialModel && trialModel !== id && !testing) {
      requireById('trial-sent').textContent = '';
      requireById('inference-output').textContent = '';
      requireById('inference-error').textContent = '';
      requireById('trial-limit-note').textContent = '';
      trialRequestId = '';
      resetTrialDetails();
      trialModel = '';
      workbench.dataset.phase = 'idle';
      workbench.removeAttribute('data-has-output');
      metrics.hidden = true;
    }
    if (workbench.dataset.phase === 'idle') {
      requireById('inference-result-status').textContent = available ? '待发送' : '暂无可用模型';
    }
    workbench.toggleAttribute('data-ready', available);
    const choice = choiceForModel(id) || debugTarget;
    const destinationModelEl = requireById('destination-model');
    const cleanDestinationModel =
      choice?.rawName || choice?.name || fallbackClientIdForModel(id, choice) || '暂无可用模型';
    destinationModelEl.textContent = cleanDestinationModel;
    destinationModelEl.title = cleanDestinationModel;
    requireById('destination-source').textContent = choice?.source || '';
    const targetIcon = byId('trial-target-icon');
    if (targetIcon) {
      window.modelcatVisuals?.setIcon?.(
        targetIcon,
        choice?.sourceFilter === 'local' ? 'chip' : 'models'
      );
    }
    syncTrialPickerTrigger(id, choice, hasAnyModel);
    if (!trialPickerPanel.hidden) refreshTrialPicker(false);
    send.hidden = testing;
    send.disabled = !available || !promptField.value.trim() || testing;
    if (stopTrialBtn) stopTrialBtn.hidden = !testing;
  }

  function rebuildLocalModels(): void {
    localModels = rawLocalModels.filter((id) => {
      if (!id) return false;
      const choice = choiceForModel(id);
      return !isNonChatUtilityModel(id) && !isNonChatUtilityModel(choice?.rawName || '');
    });
  }

  function syncLocalCatalog(
    models: string[],
    aliases: Record<string, string> = {},
    opts: { scopedRoutePrefixes?: boolean } = {}
  ): void {
    rawLocalModels = Array.isArray(models) ? models.filter(Boolean) : [];
    rebuildLocalModels();
    localAliases = aliases && typeof aliases === 'object' ? aliases : {};
    if (typeof opts?.scopedRoutePrefixes === 'boolean') {
      scopedRoutePrefixes = opts.scopedRoutePrefixes;
    }
    updateTrialModel();
    if (clientConnectDrawer.open) {
      renderClientConnectDrawer();
    }
  }

  function updateTrialDetails(): void {
    if (trialTrace) {
      const current =
        active.find((r) => r.trace === trialTrace) || latest.find((r) => r.trace === trialTrace);
      if (current) {
        trialRequestId = current.id;
        trialTrace = '';
      }
    }
    if (!trialRequestId) return;
    const record =
      latest.find((r) => r.id === trialRequestId) || active.find((r) => r.id === trialRequestId);
    const fields: Array<[string, string | number | undefined]> = [
      ['请求 ID', record?.id || trialRequestId],
      ['HTTP 状态码', record?.http_status],
      ['输入 Token', record?.input_tokens],
    ];
    currentFacts.replaceChildren();
    for (const [label, value] of fields) {
      if (value == null) continue;
      const row = document.createElement('div');
      row.append(node('dt', label), node('dd', String(value)));
      currentFacts.append(row);
    }
    currentDetails.hidden = false;
    if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
  }

  promptField.addEventListener('input', () => {
    send.disabled = !workbench.hasAttribute('data-ready') || !promptField.value.trim() || testing;
  });

  trial.onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (testing || !workbench.hasAttribute('data-ready') || !promptField.value.trim()) return;
    collapseComposer();
    const output = requireById<HTMLPreElement>('inference-output');
    const sessionSeq = trialSessionSeq;
    testing = true;
    const controller = new AbortController();
    trialController = controller;
    workbench.dataset.phase = 'sending';
    workbench.removeAttribute('data-has-output');
    trialModel = activeTrialModelId();
    const prompt = promptField.value;
    promptField.value = '';
    requireById('trial-sent').textContent = prompt;
    followReply = true;
    for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
    metrics.hidden = false;
    requireById('trial-limit-note').textContent = '';
    trialTrace = crypto.randomUUID();
    syncTrialPickerTrigger(
      trialModel,
      choiceForModel(trialModel) || debugTarget,
      hasSelectableTrialModels()
    );
    trialRequestId = '';
    resetTrialDetails();
    send.hidden = true;
    if (stopTrialBtn) stopTrialBtn.hidden = false;
    const submit = event.submitter instanceof HTMLButtonElement ? event.submitter : send;
    const resultStatus = requireById('inference-result-status');
    const started = performance.now();
    resultStatus.textContent = '等待模型响应…';
    output.textContent = '';
    followLatestReply();
    void run(submit, byId('inference-error'), async () => {
      if (!api) return;
      try {
        const timing = await api(
          '/api/inference/test',
          { model: trialModel, prompt, trace: trialTrace, stream: true },
          controller.signal,
          (response) =>
            readTrialResponse(
              response,
              output,
              started,
              () => {
                resultStatus.textContent = '正在接收回复…';
              },
              scheduleFollow
            )
        );
        if (sessionSeq !== trialSessionSeq) return;
        workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
        workbench.dataset.phase = timing.incomplete ? 'failed' : 'done';
        resultStatus.textContent = timing.incomplete
          ? timing.limited
            ? '输出未完成（已达上限）'
            : '输出未完成'
          : '已完成';
        requireById('trial-limit-note').textContent = timing.limited
          ? '已达输出上限'
          : timing.incomplete && timing.incompleteReason
            ? '未完成原因：' + timing.incompleteReason
            : '';
        const totalEl = metrics.querySelector<HTMLElement>('[data-metric="total"]');
        const firstEl = metrics.querySelector<HTMLElement>('[data-metric="first"]');
        const perTokenEl = metrics.querySelector<HTMLElement>('[data-metric="perToken"]');
        const outputEl = metrics.querySelector<HTMLElement>('[data-metric="output"]');
        if (totalEl) totalEl.textContent = duration(timing.total);
        if (firstEl) firstEl.textContent = timing.first == null ? '—' : duration(timing.first);
        if (perTokenEl) {
          perTokenEl.textContent =
            timing.perToken == null ? '—' : timing.perToken.toFixed(1) + ' ms';
        }
        if (outputEl) {
          outputEl.textContent = (timing.tokens ?? '—') + ' / ' + (timing.limit || '默认');
        }
      } catch (error) {
        if (sessionSeq !== trialSessionSeq) return;
        if (controller.signal.aborted || isAbortError(error)) {
          const hasOutput = Boolean(output.textContent);
          workbench.toggleAttribute('data-has-output', hasOutput);
          workbench.dataset.phase = 'stopped';
          resultStatus.textContent = '已停止生成';
          if (!promptField.value && !hasOutput) promptField.value = prompt;
          return;
        }
        workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
        workbench.dataset.phase = 'failed';
        if (!promptField.value && !output.textContent) promptField.value = prompt;
        resultStatus.textContent = output.textContent ? '输出中断' : '请求失败';
        const apiErr = asApiError(error);
        if (apiErr.message && window.modelcatFormatApiError) {
          const formatted = window.modelcatFormatApiError(apiErr.message);
          if (formatted !== apiErr.message) {
            throw Object.assign(new Error(formatted), {
              code: apiErr.code,
              status: apiErr.status,
            });
          }
        }
        throw error;
      } finally {
        if (trialController === controller) trialController = null;
        try {
          await refreshAsync();
        } finally {
          if (sessionSeq === trialSessionSeq) followLatestReply();
          testing = false;
          trialTrace = '';
          send.hidden = false;
          if (stopTrialBtn) stopTrialBtn.hidden = true;
        }
      }
    }).then(() => {
      updateTrialModel();
      if (sessionSeq === trialSessionSeq) scheduleFollow();
    });
  };

  const traceModelSettingsBtn = requireById<HTMLButtonElement>('trace-model-settings');
  traceModelSettingsBtn.onclick = () => {
    const sourceId = traceModelSettingsBtn.dataset.sourceId;
    requireById<HTMLButtonElement>('trace-open-models').click();
    showSource('all', false);
    const connection = rowSummary(sourceId);
    if (!connection) {
      confirmChange('该历史请求的来源已移除或未记录');
      return;
    }
    if (connection.getAttribute('aria-expanded') !== 'true') connection.click();
    connection.focus();
  };

  window.modelcatConnections = {
    configure(
      call: ApiCallFn,
      update: () => Promise<void> | void,
      opts: ConnectionsCallbacks = {}
    ): void {
      api = call;
      refresh = update;
      openCatRelaySettingsCb =
        typeof opts?.openCatRelaySettings === 'function'
          ? (opts.openCatRelaySettings as OpenCatRelaySettingsHandler)
          : null;
      onCatRelayConfigChangedCb =
        typeof opts?.onCatRelayConfigChanged === 'function'
          ? (opts.onCatRelayConfigChanged as CatRelayConfigChangedHandler)
          : null;
    },
    invalidateCatRelay(): void {
      catRelayLoaded = false;
      catRelayLoadedAt = 0;
      catRelayPrefetched = false;
      catRelayPrefetchPromise = null;
      catRelayUpgradeOnPrefetch = false;
      catSummarySeq++;
      catAccountSummaries.clear();
      catLastRefreshAt.clear();
      clearRenderedCatSummaryPills();
      for (const conn of connections) {
        if (isCatPlatform(conn) && conn.enabled !== false) {
          void ensureCatAccountSummary(conn.id, true);
        }
      }
      if (wizard.open && egressModeSelect.value === 'cat_relay') {
        void loadDrawerCatRelay(true, false);
      }
    },
    autoRefreshCatPlatformConnections,
    onShow(opts: { force?: boolean; silent?: boolean } = {}): void {
      tickCooldownBadges();
      syncCooldownTimer();
      void autoRefreshCatPlatformConnections(opts);
    },
    onHide(): void {
      stopCooldownTimer();
      closeAllMoreMenus(false);
    },
    showSource,
    openAdd,
    openTrial,
    openClientConnect,
    maskLocalKey: maskClientConnectKey,
    syncLocalCatalog,
    dismissEditor(): void {
      abortTrialStream();
      closeAllMoreMenus(false);
      closeTrialPicker(false);
      closeClientConnectPicker(false);
      maskClientConnectKey();
      collapseComposer();
      const removeDialog = byId<HTMLDialogElement>('remove-connection');
      if (removeDialog?.open) {
        removeDialog.returnValue = '';
        removeDialog.close('');
      }
      if (editor.open) editor.close();
      if (wizard.open) connectionPanel.dismiss();
      if (trialDrawer.open) trialPanel.dismiss();
      if (clientConnectDrawer.open) clientConnectPanel.dismiss();
    },
    sync(
      items: ConnectionItem[],
      records: RequestRecord[],
      opts: {
        oauthMarketAllowed?: boolean;
        remoteAccessActive?: boolean;
        nonChatFilters?: NonChatModelFilters | null;
      } = {}
    ): void {
      hasSyncedConnections = true;
      if (opts && Object.prototype.hasOwnProperty.call(opts, 'nonChatFilters')) {
        setActiveNonChatFilters(opts.nonChatFilters);
      }
      const nextFilterSig = JSON.stringify(window.modelcatNonChatFilters ?? null);
      const nonChatFiltersChanged = nextFilterSig !== nonChatFilterSignature;
      nonChatFilterSignature = nextFilterSig;
      if (typeof opts?.remoteAccessActive === 'boolean') {
        remoteAccessActive = opts.remoteAccessActive;
      }
      const nextOauthMarket = Boolean(opts?.oauthMarketAllowed);
      const next = JSON.stringify([nextOauthMarket, items]);
      if (next !== signature) {
        const nextItems = items as ExtendedConnectionItem[];
        if (tryPatchBridgeOnly(nextOauthMarket, nextItems)) {
          if (clientConnectDrawer.open) renderClientConnectDrawer();
          signature = next;
        } else {
          oauthMarketAllowed = nextOauthMarket;
          connections = nextItems;
          renderConnections();
          if (clientConnectDrawer.open) renderClientConnectDrawer();
          signature = next;
        }
      }
      if (nonChatFiltersChanged && rawLocalModels.length > 0) {
        rebuildLocalModels();
        updateTrialModel();
        if (clientConnectDrawer.open) renderClientConnectDrawer();
      }
      latest = records as ExtendedRequestRecord[];
      updateModelResults();
      window.modelcatHistory?.update(connections, latest, active);
      updateTrialDetails();
      if (!catRelayPrefetched && !catRelayPrefetchPromise && api) {
        void prefetchCatRelayReady(false);
      }
      if (pendingAutoRefreshOnSync) {
        pendingAutoRefreshOnSync = false;
        void autoRefreshCatPlatformConnections();
      }
      void oauthMarketAllowed;
    },
    activity(items: RequestRecord[], recent: RequestRecord[]): void {
      const typedItems = items as ExtendedRequestRecord[];
      const typedRecent = recent as ExtendedRequestRecord[];
      active = typedItems;
      const known = new Set(latest.map((record) => record.id));
      const updates = new Map(typedRecent.map((record) => [record.id, record]));
      latest = latest.map((record) => updates.get(record.id) || record);
      latest = [
        ...latest,
        ...typedRecent
          .slice()
          .reverse()
          .filter((record) => !known.has(record.id)),
      ].slice(-1000);
      updateModelResults();
      window.modelcatHistory?.update(connections, latest, active);
      updateTrialDetails();
    },
    selectRequest(id: string): void {
      trialRequestId = id;
      updateTrialDetails();
    },
    updateTrialModel,
    choice: choiceForModel,
  };
})();
