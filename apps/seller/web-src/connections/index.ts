// Connections & Model Trial module orchestrator and window.modelcatConnections export.

import type {
  ApiCallFn,
  ConnectionItem,
  ConnectionsCallbacks,
  DrawerController,
  DrawerHooks,
  NonChatModelFilters,
  RequestRecord,
} from '../types';
import type {
  CatRelayConfigChangedHandler,
  CatSummaryCacheEntry,
  CheckSource,
  ConnectionsActions,
  ConnectionsContext,
  ConnectionsDom,
  ConnectionsState,
  ExtendedConnectionItem,
  ExtendedRequestRecord,
  OpenCatRelaySettingsHandler,
  TestResultEntry,
} from './types';
import {
  byId,
  getErrorMessage,
  requireById,
  requireQuery,
  requireValue,
  setActiveNonChatFilters,
} from './helpers';
import { registerCatPlatform } from './cat-platform';
import { registerCatRelay } from './cat-relay';
import { registerDiagnostics } from './diagnostics';
import { registerCard } from './card';
import { registerList } from './list';
import { registerOAuth } from './oauth';
import { registerProtocolForm } from './protocol-form';
import { registerDrawerForm } from './drawer-form';
import { registerTrialPicker } from './trial-picker';
import { registerTrial } from './trial';
import { registerClientConnect } from './client-connect';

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

const noopDrawer: DrawerController = {
  open() {},
  async close() {},
  dismiss() {},
};

export function initConnections(): void {
  const form = requireById<HTMLFormElement>('connection-form');
  const trial = requireById<HTMLFormElement>('inference-form');
  const workbench = requireValue(
    trial.closest<HTMLElement>('.trial-workbench'),
    '.trial-workbench ancestor'
  );
  const exchange = requireValue(trial.parentElement, 'parent element for #inference-form');
  const trialPickerWrap = requireById<HTMLDivElement>('trial-model-picker');
  const trialModelBar =
    trialPickerWrap.closest<HTMLElement>('.trial-model-bar') || trialPickerWrap;

  const dom: ConnectionsDom = {
    // Toolbar, list & source filters
    openClientConnectBtn: byId<HTMLButtonElement>('open-client-connect-btn'),
    addConnectionBtn: byId<HTMLButtonElement>('add-connection-btn'),
    typePicker: byId<HTMLDivElement>('connection-type-picker'),
    pickerLevel1: byId<HTMLDivElement>('connection-picker-level1'),
    pickerOauth: byId<HTMLDivElement>('connection-picker-oauth'),
    pickerApiKey: byId<HTMLDivElement>('connection-picker-apikey'),
    backToPickerBtn: byId<HTMLButtonElement>('connection-back-to-picker'),
    wizard: requireById<HTMLDialogElement>('connection-wizard'),
    wizardTitle: requireById<HTMLHeadingElement>('connection-wizard-title'),
    form,
    list: requireById<HTMLDivElement>('connection-list'),
    sources: requireQuery<HTMLElement>(document, '.connection-sources'),
    feedback: requireById<HTMLParagraphElement>('connection-feedback'),
    formError: requireById<HTMLParagraphElement>('connection-error'),
    labelInput: form.elements.namedItem('label') as HTMLInputElement,
    baseInput: form.elements.namedItem('base') as HTMLInputElement,
    protocolSelect: form.elements.namedItem('protocol') as HTMLSelectElement,
    keyInput: form.elements.namedItem('key') as HTMLInputElement,
    codexMethodRadios: form.elements.namedItem('codexMethod') as RadioNodeList,

    // Drawer form & detected models
    authSelect: requireById<HTMLSelectElement>('connection-auth'),
    officialApiProviderGroup: byId<HTMLDivElement>('official-api-provider-group'),
    officialApiProviderSegmented: byId<HTMLDivElement>('official-api-provider-segmented'),
    officialApiProviderHint: byId<HTMLElement>('official-api-provider-hint'),
    agyAuthGroup: requireById<HTMLDivElement>('agy-auth-group'),
    agyAuthSegmented: requireById<HTMLDivElement>('agy-auth-segmented'),
    catKeyModeGroup: byId<HTMLDivElement>('cat-key-mode-group'),
    catKeyModeSegmented: byId<HTMLDivElement>('cat-key-mode-segmented'),
    catKeyModeHint: byId<HTMLElement>('cat-key-mode-hint'),
    submitConnection: requireQuery<HTMLButtonElement>(form, 'button[type="submit"]'),
    reauthorize: requireById<HTMLButtonElement>('connection-reauthorize'),
    keyToggle: byId<HTMLButtonElement>('connection-key-toggle'),
    waitNotice: requireById<HTMLDivElement>('connection-wait'),
    stopWaiting: requireById<HTMLButtonElement>('connection-stop'),
    detectedModelsBox: requireById<HTMLDivElement>('detected-models'),
    detectedCount: requireById<HTMLSpanElement>('detected-count'),
    detectedModelsSearchWrap: requireById<HTMLDivElement>('detected-models-search-wrap'),
    detectedModelsSearch: requireById<HTMLInputElement>('detected-models-search'),
    detectedList: requireById<HTMLUListElement>('detected-list'),

    // Network policy & CAT relay
    networkPolicyBox: requireById<HTMLDivElement>('connection-network-policy'),
    policyCompactBar: byId<HTMLDivElement>('policy-compact-bar'),
    policyCompactSummary: byId<HTMLSpanElement>('policy-compact-summary'),
    policyCompactToggle: byId<HTMLButtonElement>('policy-compact-toggle'),
    policyCardBody: byId<HTMLDivElement>('policy-card-body'),
    policyCollapseBtn: byId<HTMLButtonElement>('policy-collapse-btn'),
    egressSegmented: requireById<HTMLDivElement>('egress-mode-segmented'),
    egressModeDesc: requireById<HTMLParagraphElement>('egress-mode-desc'),
    egressModeSelect: requireById<HTMLSelectElement>('connection-egress-mode'),
    catRelayFields: requireById<HTMLDivElement>('connection-cat-relay-fields'),
    drawerCatStatusBar: requireById<HTMLDivElement>('drawer-cat-status-bar'),
    drawerCatStatusText: requireById<HTMLSpanElement>('drawer-cat-status-text'),
    drawerCatStatusBadge: byId<HTMLSpanElement>('drawer-cat-status-badge'),
    drawerCatQuickToggle: requireById<HTMLButtonElement>('drawer-cat-quick-toggle'),
    drawerCatRefreshBtn: requireById<HTMLButtonElement>('drawer-cat-refresh-regions'),
    drawerCatOpenSettingsBtn: requireById<HTMLButtonElement>('drawer-cat-open-settings'),
    drawerCatQuickConfig: requireById<HTMLDivElement>('drawer-cat-quick-config'),
    drawerCatQuickGateway: requireById<HTMLInputElement>('drawer-cat-quick-gateway'),
    drawerCatQuickKey: requireById<HTMLInputElement>('drawer-cat-quick-key'),
    drawerCatQuickKeyToggle: byId<HTMLButtonElement>('drawer-cat-quick-key-toggle'),
    drawerCatQuickSave: requireById<HTMLButtonElement>('drawer-cat-quick-save'),
    drawerCatQuickFeedback: requireById<HTMLSpanElement>('drawer-cat-quick-feedback'),
    catRegionSelect: requireById<HTMLSelectElement>('connection-cat-region'),
    catRegionHint: byId<HTMLElement>('connection-cat-region-hint'),
    proxyUrlField: requireById<HTMLDivElement>('connection-proxy-url-field'),
    proxyUrlInput: requireById<HTMLInputElement>('connection-proxy-url'),
    strictLockRow: requireById<HTMLLabelElement>('connection-strict-lock-row'),
    strictLockInput: requireById<HTMLInputElement>('connection-strict-lock'),
    ipProbeInput: requireById<HTMLInputElement>('connection-ip-probe'),
    policyAdvancedDetails: requireById<HTMLDetailsElement>('policy-advanced-details'),
    enabledRow: requireById<HTMLLabelElement>('connection-enabled-row'),
    enabledInput: requireById<HTMLInputElement>('connection-enabled'),

    // OAuth sections
    agySection: requireById<HTMLDivElement>('connection-antigravity'),
    agyMetaBox: requireById<HTMLDListElement>('antigravity-saved-meta'),
    agySecretHint: requireById<HTMLDivElement>('antigravity-secret-hint'),
    agyPendingBox: requireById<HTMLDivElement>('connection-antigravity-pending'),
    agyFlowHint: requireById<HTMLParagraphElement>('agy-flow-hint'),
    agyOpenBrowser: requireById<HTMLButtonElement>('agy-open-browser'),
    agyCopyUrl: requireById<HTMLButtonElement>('agy-copy-url'),
    agyManualToggle: byId<HTMLButtonElement>('agy-manual-toggle'),
    agyCancelAuth: byId<HTMLButtonElement>('agy-cancel-auth'),
    agyCallbackInput: requireById<HTMLInputElement>('agy-callback'),
    agyCallbackToggle: byId<HTMLButtonElement>('agy-callback-toggle'),
    agySubmitCallback: requireById<HTMLButtonElement>('agy-submit-callback'),
    agySwitchGemini: requireById<HTMLButtonElement>('antigravity-switch-gemini'),
    agyWindowHint: byId<HTMLParagraphElement>('agy-window-hint'),
    codexPendingBox: requireById<HTMLDivElement>('connection-device-pending'),
    codexManualToggle: byId<HTMLButtonElement>('codex-manual-toggle'),
    codexCancelAuth: byId<HTMLButtonElement>('codex-cancel-auth'),
    codexCopyCode: byId<HTMLButtonElement>('codex-copy-code'),
    codexCallbackInput: byId<HTMLInputElement>('codex-callback'),
    codexCallbackToggle: byId<HTMLButtonElement>('codex-callback-toggle'),
    codexSubmitCallback: byId<HTMLButtonElement>('codex-submit-callback'),
    codexPendingHint: byId<HTMLParagraphElement>('codex-pending-hint'),
    openBrowser: requireById<HTMLButtonElement>('codex-open-browser'),
    claudeSection: byId<HTMLDivElement>('connection-claude'),
    claudeMetaBox: byId<HTMLDListElement>('claude-saved-meta'),
    claudePendingBox: byId<HTMLDivElement>('connection-claude-pending'),
    claudeWaitStatus: byId<HTMLParagraphElement>('claude-wait-status'),
    claudeFlowHint: byId<HTMLParagraphElement>('claude-flow-hint'),
    claudeCopyUrl: byId<HTMLButtonElement>('claude-copy-url'),
    claudeOpenBrowser: byId<HTMLButtonElement>('claude-open-browser'),
    claudeCodeInput: byId<HTMLInputElement>('claude-code-input'),
    claudeCodeToggle: byId<HTMLButtonElement>('claude-code-toggle'),
    claudeCancelAuth: byId<HTMLButtonElement>('claude-cancel-auth'),
    claudeCompleteAuth: byId<HTMLButtonElement>('claude-complete-auth'),

    // Trial drawer & picker
    trialDrawer: requireById<HTMLDialogElement>('model-trial-drawer'),
    trial,
    send: requireById<HTMLButtonElement>('inference-submit'),
    stopTrialBtn: byId<HTMLButtonElement>('inference-stop'),
    workbench,
    promptField: trial.elements.namedItem('prompt') as HTMLTextAreaElement,
    editor: requireById<HTMLDialogElement>('prompt-editor'),
    exchange,
    reader: requireQuery<HTMLElement>(workbench, '.trial-reader'),
    metrics: requireById<HTMLDivElement>('trial-metrics'),
    currentFacts: requireById<HTMLDListElement>('trial-current-facts'),
    detailsToggle: requireById<HTMLButtonElement>('trial-details-toggle'),
    detailsPopover: requireById<HTMLElement>('trial-details-popover'),
    currentDetails: requireById<HTMLDivElement>('trial-current-details'),
    trialPickerWrap,
    trialModelBar,
    trialPickerTrigger: requireById<HTMLButtonElement>('trial-model-picker-trigger'),
    trialPickerName: requireById<HTMLSpanElement>('trial-model-trigger-name'),
    trialPickerSource: requireById<HTMLSpanElement>('trial-model-trigger-source'),
    trialPickerPanel: requireById<HTMLDivElement>('trial-model-picker-panel'),
    trialPickerSearch: requireById<HTMLInputElement>('trial-model-picker-search'),
    trialPickerResults: requireById<HTMLDivElement>('trial-model-picker-results'),
    trialDestinationTrigger: requireById<HTMLButtonElement>('trial-destination-trigger'),

    // Local client connect drawer
    clientConnectDrawer: requireById<HTMLDialogElement>('local-client-connect-drawer'),
    clientConnectCloseBtn: requireById<HTMLButtonElement>('client-connect-close'),
    clientConnectScopeBar: requireById<HTMLDivElement>('client-connect-scope-bar'),
    clientConnectScopeLabel: requireById<HTMLSpanElement>('client-connect-scope-label'),
    clientConnectShowAllBtn: requireById<HTMLButtonElement>('client-connect-show-all'),
    clientConnectEmpty: requireById<HTMLDivElement>('client-connect-empty'),
    clientConnectEmptyText: requireById<HTMLParagraphElement>('client-connect-empty-text'),
    clientConnectResetScopeBtn: requireById<HTMLButtonElement>('client-connect-reset-scope'),
    clientConnectAddSourceBtn: requireById<HTMLButtonElement>('client-connect-add-source'),
    clientConnectContent: requireById<HTMLDivElement>('client-connect-content'),
    clientConnectPickerWrap: requireById<HTMLDivElement>('client-connect-picker'),
    clientConnectModelTrigger: requireById<HTMLButtonElement>('client-connect-model-trigger'),
    clientConnectTriggerName: requireById<HTMLSpanElement>('client-connect-trigger-name'),
    clientConnectTriggerSource: requireById<HTMLSpanElement>('client-connect-trigger-source'),
    clientConnectPickerPanel: requireById<HTMLDivElement>('client-connect-picker-panel'),
    clientConnectPickerSearch: requireById<HTMLInputElement>('client-connect-picker-search'),
    clientConnectPickerResults: requireById<HTMLDivElement>('client-connect-picker-results'),
    clientConnectClientName: requireById<HTMLSpanElement>('client-connect-client-name'),
    clientConnectBaseUrl: requireById<HTMLElement>('client-connect-base-url'),
    clientConnectGatewayKey: requireById<HTMLElement>('client-connect-gateway-key'),
    clientConnectCopyUrlBtn: requireById<HTMLButtonElement>('client-connect-copy-url'),
    clientConnectCopyModelBtn: requireById<HTMLButtonElement>('client-connect-copy-model'),
    clientConnectToggleKeyBtn: requireById<HTMLButtonElement>('client-connect-toggle-key'),
    clientConnectCopyKeyBtn: requireById<HTMLButtonElement>('client-connect-copy-key'),
  };

  const state: ConnectionsState = {
    connections: [],
    oauthMarketAllowed: false,
    remoteAccessActive: null,
    source: 'all',
    editing: '',
    drawerCategory: 'cat_platform',
    pickerReturnGroup: '',
    latest: [],
    active: [],
    api: undefined,
    refresh: undefined,
    signature: '',
    wizardTrigger: undefined,
    configuredEmbedded: undefined,
    configuredInDesktop: undefined,
    openCatRelaySettingsCb: null,
    onCatRelayConfigChangedCb: null,

    connectionPanel: noopDrawer,
    trialPanel: noopDrawer,
    clientConnectPanel: noopDrawer,

    checking: new Map<string, CheckSource>(),
    testingConnections: new Set<string>(),
    testResults: new Map<string, TestResultEntry>(),
    cooldownTimer: 0,
    pendingBridgeToggleIds: new Set<string>(),
    pendingEnabledToggleIds: new Set<string>(),
    feedbackTimer: undefined,
    openModelList: '',
    expandedModelQueries: new Map<string, string>(),
    openMoreMenuId: '',

    catAccountSummaries: new Map<string, CatSummaryCacheEntry>(),
    catLastRefreshAt: new Map<string, number>(),
    catAutoRefreshing: new Set<string>(),
    catSummarySeq: 0,
    hasSyncedConnections: false,
    pendingAutoRefreshOnSync: false,

    drawerOfficialProvider: 'openai',
    savingConnection: false,
    drawerCatKeyMode: 'global',
    waitSaveController: null,
    formSessionSeq: 0,
    detectedModelEntries: [],
    detectedSearchSuppressNextCancel: false,
    detectedCopyTimers: new WeakMap<HTMLButtonElement, number>(),
    catRelayConfig: null,
    catRelayRegions: null,
    catRelayLoading: false,
    catRelayLoadSeq: 0,
    catRelayLoaded: false,
    catRelayLoadedAt: 0,
    drawerSavedCatRegion: '',
    drawerSavedCatGatewayUrl: '',
    drawerSavedCatAccountSlot: '',
    drawerSavedStrictLock: null,
    drawerSavedEgressMode: '',
    drawerUserPickedRegion: '',
    editingHasLegacyCatKey: false,
    drawerCatQuickOpen: false,
    policyUserExpanded: false,
    egressModeUserTouched: false,
    catRelayPrefetched: false,
    catRelayPrefetchPromise: null,
    catRelayUpgradeOnPrefetch: false,

    deviceAttempt: null,
    antigravityAttempt: null,
    claudeAttempt: null,
    codexCopyTimer: 0,

    rawLocalModels: [],
    localModels: [],
    localAliases: {},
    scopedRoutePrefixes: true,
    trialSelectedModel: '',
    nonChatFilterSignature: '',
    testing: false,
    trialController: null,
    trialSessionSeq: 0,
    trialTrace: '',
    trialRequestId: '',
    trialModel: '',
    trialTrigger: undefined,
    debugTarget: undefined,
    followReply: true,
    draggingReader: false,
    lastReaderTop: 0,
    followFrame: 0,
    trialPickerActiveIndex: -1,
    trialPickerOpener: null,
    trialPickerSuppressNextCancel: false,
    trialDetailsSuppressNextCancel: false,

    clientConnectScope: 'all',
    clientConnectSelectedModel: '',
    clientConnectGuideModelId: '',
    clientConnectTrigger: undefined,
    clientConnectPickerActiveIndex: -1,
    clientConnectPickerSuppressNextCancel: false,
    clientConnectKeyRequest: null,
    clientConnectKeyRevealed: false,
    clientConnectCopyTimers: new WeakMap<HTMLButtonElement, number>(),
  };

  const actions = {} as ConnectionsActions;
  const ctx: ConnectionsContext = { dom, state, actions };

  function refreshAsync(): Promise<void> {
    return Promise.resolve(state.refresh?.());
  }

  const isInDesktop = (): boolean => {
    if (typeof state.configuredInDesktop === 'boolean') return state.configuredInDesktop;
    const params = new URLSearchParams(location.search);
    return params.get('desktop') === '1' || document.body.classList.contains('desktop');
  };
  const isEmbeddedDesktop = (): boolean => {
    if (typeof state.configuredEmbedded === 'boolean') return state.configuredEmbedded;
    const params = new URLSearchParams(location.search);
    const desktopFlag =
      params.get('desktop') === '1' || document.body.classList.contains('desktop');
    const embeddedFlag =
      params.get('embedded') === '1' || document.body.classList.contains('embedded');
    return desktopFlag && embeddedFlag && window.parent !== window;
  };
  const settingsPageName = (): string => '「设置」';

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

  function confirmChange(message: string): void {
    window.clearTimeout(state.feedbackTimer);
    dom.feedback.textContent = message;
    dom.feedback.hidden = !message;
    state.feedbackTimer = window.setTimeout(() => {
      if (dom.feedback.textContent === message) {
        dom.feedback.textContent = '';
        dom.feedback.hidden = true;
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

  actions.refreshAsync = refreshAsync;
  actions.isEmbeddedDesktop = isEmbeddedDesktop;
  actions.isInDesktop = isInDesktop;
  actions.settingsPageName = settingsPageName;
  actions.isWindowAwake = isWindowAwake;
  actions.waitWhileAwake = waitWhileAwake;
  actions.confirmChange = confirmChange;
  actions.run = run;

  // Register domain controllers (capture-phase cancel listeners attach before drawer creation)
  registerCatPlatform(ctx);
  registerCatRelay(ctx);
  registerDiagnostics(ctx);
  registerCard(ctx);
  registerList(ctx);
  registerOAuth(ctx);
  registerProtocolForm(ctx);
  registerDrawerForm(ctx);
  registerTrialPicker(ctx);
  registerTrial(ctx);
  registerClientConnect(ctx);

  const trialPanel = createDrawer(
    dom.trialDrawer,
    requireById<HTMLButtonElement>('model-trial-close'),
    {
      beforeClose: () => {
        actions.closeTrialPicker(false);
        actions.collapseComposer();
        actions.abortTrialStream();
        actions.resetTrialSession();
      },
      afterClose: (restoreFocus) => actions.finishTrial(restoreFocus),
    }
  );

  const connectionPanel = createDrawer(
    dom.wizard,
    requireById<HTMLButtonElement>('connection-cancel'),
    {
      beforeClose: () => {
        state.formSessionSeq++;
        actions.cancelWaitSave();
        actions.cancelActiveOAuth();
        actions.resetDetectedModels();
        actions.showKey(false);
        actions.syncKeyToggle();
        actions.showAgyCallback(false);
        actions.showCodexCallback(false);
        actions.showClaudeCode(false);
        actions.showDrawerCatQuickKey(false);
        actions.syncDrawerCatQuickKeyToggle();
      },
      afterClose: (restoreFocus) => actions.finishForm(restoreFocus),
    }
  );

  const clientConnectPanel = createDrawer(dom.clientConnectDrawer, dom.clientConnectCloseBtn, {
    beforeClose: () => {
      actions.closeClientConnectPicker(false);
      actions.maskClientConnectKey();
    },
    afterClose: (restoreFocus) => {
      if (restoreFocus && state.clientConnectTrigger?.isConnected) {
        state.clientConnectTrigger.focus({ preventScroll: true });
      }
    },
  });

  state.trialPanel = trialPanel;
  state.connectionPanel = connectionPanel;
  state.clientConnectPanel = clientConnectPanel;

  actions.updateToolbarAction();

  const traceModelSettingsBtn = requireById<HTMLButtonElement>('trace-model-settings');
  traceModelSettingsBtn.onclick = () => {
    const sourceId = traceModelSettingsBtn.dataset.sourceId;
    requireById<HTMLButtonElement>('trace-open-models').click();
    actions.showSource('all', false);
    const connection = actions.rowSummary(sourceId);
    if (!connection) {
      confirmChange('该历史请求的来源已移除或未记录');
      return;
    }
    if (connection.getAttribute('aria-expanded') !== 'true') connection.click();
    connection.focus();
  };

  const { editor, wizard, trialDrawer, clientConnectDrawer } = dom;
  const {
    abortTrialStream,
    closeAllMoreMenus,
    closeTrialPicker,
    closeClientConnectPicker,
    maskClientConnectKey,
    collapseComposer,
  } = actions;

  window.modelcatConnections = {
    configure(
      call: ApiCallFn,
      update: () => Promise<void> | void,
      opts: ConnectionsCallbacks = {}
    ): void {
      state.api = call;
      state.refresh = update;
      state.configuredEmbedded =
        typeof opts?.embedded === 'boolean' ? opts.embedded : undefined;
      state.configuredInDesktop =
        typeof opts?.inDesktop === 'boolean' ? opts.inDesktop : undefined;
      state.openCatRelaySettingsCb =
        typeof opts?.openCatRelaySettings === 'function'
          ? (opts.openCatRelaySettings as OpenCatRelaySettingsHandler)
          : null;
      state.onCatRelayConfigChangedCb =
        typeof opts?.onCatRelayConfigChanged === 'function'
          ? (opts.onCatRelayConfigChanged as CatRelayConfigChangedHandler)
          : null;
    },
    invalidateCatRelay: actions.invalidateCatRelay,
    autoRefreshCatPlatformConnections: actions.autoRefreshCatPlatformConnections,
    onShow(opts: { force?: boolean; silent?: boolean } = {}): void {
      actions.tickCooldownBadges();
      actions.syncCooldownTimer();
      void actions.autoRefreshCatPlatformConnections(opts);
    },
    onHide(): void {
      actions.stopCooldownTimer();
      actions.closeAllMoreMenus(false);
    },
    showSource: actions.showSource,
    openAdd: actions.openAdd,
    openTrial: actions.openTrial,
    openClientConnect: actions.openClientConnect,
    maskLocalKey: actions.maskClientConnectKey,
    syncLocalCatalog: actions.syncLocalCatalog,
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
      state.hasSyncedConnections = true;
      if (opts && Object.prototype.hasOwnProperty.call(opts, 'nonChatFilters')) {
        setActiveNonChatFilters(opts.nonChatFilters);
      }
      const nextFilterSig = JSON.stringify(window.modelcatNonChatFilters ?? null);
      const nonChatFiltersChanged = nextFilterSig !== state.nonChatFilterSignature;
      state.nonChatFilterSignature = nextFilterSig;
      if (typeof opts?.remoteAccessActive === 'boolean') {
        state.remoteAccessActive = opts.remoteAccessActive;
      }
      const nextOauthMarket = Boolean(opts?.oauthMarketAllowed);
      const next = JSON.stringify([nextOauthMarket, items]);
      if (next !== state.signature) {
        const nextItems = items as ExtendedConnectionItem[];
        if (actions.tryPatchBridgeOnly(nextOauthMarket, nextItems)) {
          if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
          state.signature = next;
        } else {
          state.oauthMarketAllowed = nextOauthMarket;
          state.connections = nextItems;
          actions.renderConnections();
          if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
          state.signature = next;
        }
      }
      if (nonChatFiltersChanged && state.rawLocalModels.length > 0) {
        actions.rebuildLocalModels();
        actions.updateTrialModel();
        if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
      }
      state.latest = records as ExtendedRequestRecord[];
      actions.updateModelResults();
      window.modelcatHistory?.update(state.connections, state.latest, state.active);
      actions.updateTrialDetails();
      if (!state.catRelayPrefetched && !state.catRelayPrefetchPromise && state.api) {
        void actions.prefetchCatRelayReady(false);
      }
      if (state.pendingAutoRefreshOnSync) {
        state.pendingAutoRefreshOnSync = false;
        void actions.autoRefreshCatPlatformConnections();
      }
      void state.oauthMarketAllowed;
    },
    activity(items: RequestRecord[], recent: RequestRecord[]): void {
      const typedItems = items as ExtendedRequestRecord[];
      const typedRecent = recent as ExtendedRequestRecord[];
      state.active = typedItems;
      const known = new Set(state.latest.map((record) => record.id));
      const updates = new Map(typedRecent.map((record) => [record.id, record]));
      state.latest = state.latest.map((record) => updates.get(record.id) || record);
      state.latest = [
        ...state.latest,
        ...typedRecent
          .slice()
          .reverse()
          .filter((record) => !known.has(record.id)),
      ].slice(-1000);
      actions.updateModelResults();
      window.modelcatHistory?.update(state.connections, state.latest, state.active);
      actions.updateTrialDetails();
    },
    selectRequest(id: string): void {
      state.trialRequestId = id;
      actions.updateTrialDetails();
    },
    updateTrialModel: actions.updateTrialModel,
    choice: actions.choiceForModel,
  };
}
