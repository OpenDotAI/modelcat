// Strict TypeScript domain contracts for the Connections & Model Trial module.

import type {
  ConnectionItem,
  ConnectionModel,
  DrawerController,
  ModelChoice,
  RequestRecord,
} from '../types';

export interface SellerApiClient {
  <T = unknown>(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    readResponse?: (response: Response) => Promise<T>
  ): Promise<T>;
  put?<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  delete?<T = unknown>(path: string, signal?: AbortSignal): Promise<T>;
}

export interface ApiError extends Error {
  code?: string;
  status?: number;
  egress_reason?: string;
}

export type SourceFilter = 'all' | 'cat_platform' | 'subscription' | 'api_key' | 'local';

export type DrawerCategory =
  | ''
  | 'cat_platform'
  | 'agy'
  | 'codex'
  | 'claude'
  | 'official_api'
  | 'custom'
  | 'ollama';

export type PickerGroup = '' | 'root' | 'oauth' | 'api_key';

export type OfficialApiProvider = 'openai' | 'anthropic' | 'gemini';

export type CatKeyMode = 'global' | 'override';

export type EgressMode = 'cat_relay' | 'dedicated_proxy' | 'inherit_workspace' | 'direct';

export type OAuthProvider = 'codex' | 'antigravity' | 'claude';

export interface OfficialApiPreset {
  provider: OfficialApiProvider;
  auth: 'key' | 'gemini_api_key';
  protocol: 'responses' | 'messages' | 'gemini_api_key';
  base: string;
  defaultLabel: string;
  keyPlaceholder: string;
  hint: string;
}

export interface ToolbarActionMeta {
  label: string;
  icon: string;
  category: string;
}

export interface NetworkPolicy {
  mode?: EgressMode | string;
  strict_egress_lock?: boolean;
  proxy_url?: string;
  gateway_url?: string;
  region?: string;
  account_slot?: string;
  ip_probe_url?: string;
}

export interface PoolHealth {
  status?: string;
  auth_failed?: boolean;
  cooldown_until?: number | null;
  retry_after_secs?: number | null;
}

export interface AntigravityMeta {
  email?: string;
  project?: string;
  tier?: string;
  expires_at?: number;
  quota_updated_at?: number | null;
  remaining_fraction?: Record<string, number> | null;
  model_resets?: Record<string, number> | null;
}

export interface QuotaWindowSnapshot {
  primary_used_percent?: number | null;
  primary_reset_at?: number | null;
  secondary_used_percent?: number | null;
  secondary_reset_at?: number | null;
  observed_at?: number | null;
}

export interface ClaudeMeta {
  email?: string;
  org_id?: string;
  tier?: string;
  plan?: string;
  expires_at?: number;
}

export interface ExtendedConnectionModel extends ConnectionModel {
  online?: boolean;
  invoke_model?: string;
  route_scope?: string | null;
  bare_model?: string | null;
  auto_model?: string | null;
}

export interface ExtendedConnectionItem extends ConnectionItem {
  oauth?: boolean;
  has_key?: boolean;
  source_kind?: string;
  plan?: string;
  cat_key_masked?: string;
  has_cat_key?: boolean;
  has_cat_relay_key?: boolean;
  private_bridge_eligible?: boolean;
  private_bridge_ineligible_reason?: string;
  model_check_failed?: boolean;
  network_policy?: NetworkPolicy | null;
  pool_health?: PoolHealth | null;
  antigravity_meta?: AntigravityMeta | null;
  claude_meta?: ClaudeMeta | null;
  quota_snapshot?: QuotaWindowSnapshot | null;
  models?: ExtendedConnectionModel[];
}

export interface ExtendedRequestRecord extends RequestRecord {
  source_id?: string;
  trace?: string;
  http_status?: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  status?: string;
  egress_ip?: string;
  proxy_latency_ms?: number | null;
  egress_proxy?: string;
  strict_egress_lock?: boolean;
  egress_mode?: string;
  ttft_ms?: number | null;
  total_ms?: number | null;
  http_status?: number | null;
  cooldown_until?: number | null;
  retry_after_secs?: number | null;
  model_tested?: string;
  project?: string;
  error?: string;
}

export interface TestResultEntry {
  result?: ConnectionTestResult;
  error?: string;
  at: number;
}

export interface CatAccountSummary {
  configured?: boolean;
  gateway_url?: string;
  display_name?: string | null;
  balance_ok?: boolean;
  balance_usd?: number | null;
  remaining_usd?: number | null;
  currency?: string;
  unlimited?: boolean;
  preferences_ok?: boolean;
  allow_paid_fallback?: boolean;
  models_synced?: boolean;
}

export interface CatSummaryCacheEntry {
  data: CatAccountSummary | null;
  expiresAt: number;
  pending: boolean;
  seq: number;
}

export interface CatRelayConfig {
  ready?: boolean;
  gateway_url?: string;
  effective_gateway_url?: string;
  api_key_masked?: string;
  token_source?: string;
  has_api_key?: boolean;
}

export interface CatRelayRegionItem {
  id?: string;
  label?: string;
  count?: number;
}

export interface CatRelayRegionsResponse {
  ok?: boolean;
  configured?: boolean;
  enabled?: boolean;
  regions?: CatRelayRegionItem[];
  default_region?: string;
  error?: string;
}

export interface ProtocolInfo {
  badge: string;
  tone: string;
  icon: string;
}

export type ProviderBrandKey = 'openai' | 'anthropic' | 'google' | 'cat' | 'local' | 'custom';

export interface ProviderBrandInfo {
  key: ProviderBrandKey;
  glyph: string;
  label: string;
}

export type QuotaChipTone = 'ok' | 'warn' | 'danger';

export interface QuotaChipInfo {
  id: string;
  label: string;
  pct: number;
  valueText: string;
  tone: QuotaChipTone;
  tooltip: string;
  resetLabel: string;
  compactResetLabel: string;
  resetClockLabel: string;
}

export type TierBadgeTone = 'ultra' | 'pro' | 'free' | 'neutral';

export interface TierBadgeInfo {
  text: string;
  title: string;
  tone: TierBadgeTone;
}

export interface ProxyChipInfo {
  text: string;
  strict: boolean;
}

export interface PoolHealthInfo {
  label: string;
  state: 'disabled' | 'failed' | 'pending' | 'ok';
  cooldownUntil: number | null;
}

export interface TestStatusMeta {
  label: string;
  state: 'ok' | 'pending' | 'failed';
}

export interface CatModelPriceTag {
  text: string;
  rate?: string;
  kind: 'self-free' | 'market-paid';
}

export interface DeviceAttempt {
  id?: string;
  url?: string;
  callbackController?: AbortController | null;
}

export interface AntigravityAttempt {
  id?: string;
  url?: string;
  redirect_uri?: string;
  loopback_listening?: boolean;
  callbackController?: AbortController | null;
}

export interface ClaudeAttempt {
  id?: string;
  url?: string;
  completeController?: AbortController | null;
}

export interface CodexStartResponse {
  id: string;
  url?: string;
  code?: string;
  interval?: number;
}

export interface CodexPollResult extends ExtendedConnectionItem {
  pending?: boolean;
}

export interface AntigravityStartResponse {
  id: string;
  url?: string;
  redirect_uri?: string;
  loopback_listening?: boolean;
}

export interface AntigravityBrowserInfo {
  authorize_url?: string;
  url?: string;
  redirect_uri?: string;
  proxy_display?: string;
  proxy?: string;
}

export interface AntigravityPollResult extends ExtendedConnectionItem {
  pending?: boolean;
}

export interface AntigravityCallbackResponse {
  connection?: ExtendedConnectionItem;
}

export interface ClaudeStartResponse {
  session_id: string;
  authorize_url: string;
}

export interface ClaudeCompleteResponse {
  connection?: ExtendedConnectionItem;
}

export interface TrialTiming {
  total: number;
  first: number | null;
  perToken: number | null;
  tokens: number | undefined;
  limit: string | null;
  limited: boolean;
  incomplete: boolean;
  incompleteReason: string;
}

export interface TrialPayloadContentPart {
  type?: string;
  text?: string;
}

export interface TrialPayloadOutputItem {
  content?: TrialPayloadContentPart[];
}

export interface TrialPayloadChoice {
  delta?: { content?: string };
  message?: { content?: string };
  finish_reason?: string | null;
}

export interface TrialPayloadCandidate {
  content?: { parts?: Array<{ text?: unknown }> };
  finishReason?: string | null;
}

export interface TrialPayload {
  type?: string;
  status?: string;
  error?: { message?: string };
  response?: TrialPayload;
  usage?: {
    output_tokens?: number;
    completion_tokens?: number;
  };
  usageMetadata?: {
    candidatesTokenCount?: number;
  };
  stop_reason?: string;
  delta?: {
    stop_reason?: string;
    text?: string;
  } | string;
  incomplete_details?: {
    reason?: string;
  };
  choices?: TrialPayloadChoice[];
  candidates?: TrialPayloadCandidate[];
  content?: TrialPayloadContentPart[];
  output_text?: string;
  output?: TrialPayloadOutputItem[];
}

export interface DebugTarget extends Partial<ModelChoice> {
  id: string;
}

export interface LocalClientGuide {
  clientName: string;
  baseUrl: string;
  modelId: string;
}

export interface CatRelayConfigChangeDetail {
  kind: 'config' | 'bridge' | 'binding';
}

export type OpenCatRelaySettingsHandler = (section?: string) => void;
export type CatRelayConfigChangedHandler = (detail?: CatRelayConfigChangeDetail) => void;

export interface ConnectionSavePayload {
  label: string;
  protocol: string;
  base?: string;
  key?: string;
  cat_key_mode?: CatKeyMode;
  network_policy?: NetworkPolicy;
  enabled?: boolean;
}

export type CheckSource = 'quota' | 'check';

export interface DetectedModelEntry {
  displayName: string;
  rawId: string;
  rawName: string;
  rawModel: string;
}

export interface TrialPickerItem {
  id: string;
  rawName: string;
  source: string;
  badgeText: string;
  badgeTone?: 'free' | 'paid';
}

export interface ConnectionsDom {
  // Toolbar, list & source filters
  openClientConnectBtn: HTMLButtonElement | null;
  addConnectionBtn: HTMLButtonElement | null;
  typePicker: HTMLDivElement | null;
  pickerLevel1: HTMLDivElement | null;
  pickerOauth: HTMLDivElement | null;
  pickerApiKey: HTMLDivElement | null;
  backToPickerBtn: HTMLButtonElement | null;
  wizard: HTMLDialogElement;
  wizardTitle: HTMLHeadingElement;
  form: HTMLFormElement;
  list: HTMLDivElement;
  sources: HTMLElement;
  feedback: HTMLParagraphElement;
  formError: HTMLParagraphElement;
  labelInput: HTMLInputElement;
  baseInput: HTMLInputElement;
  protocolSelect: HTMLSelectElement;
  keyInput: HTMLInputElement;
  codexMethodRadios: RadioNodeList;

  // Drawer form & detected models
  authSelect: HTMLSelectElement;
  officialApiProviderGroup: HTMLDivElement | null;
  officialApiProviderSegmented: HTMLDivElement | null;
  officialApiProviderHint: HTMLElement | null;
  agyAuthGroup: HTMLDivElement;
  agyAuthSegmented: HTMLDivElement;
  catKeyModeGroup: HTMLDivElement | null;
  catKeyModeSegmented: HTMLDivElement | null;
  catKeyModeHint: HTMLElement | null;
  submitConnection: HTMLButtonElement;
  reauthorize: HTMLButtonElement;
  keyToggle: HTMLButtonElement | null;
  waitNotice: HTMLDivElement;
  stopWaiting: HTMLButtonElement;
  detectedModelsBox: HTMLDivElement;
  detectedCount: HTMLSpanElement;
  detectedModelsSearchWrap: HTMLDivElement;
  detectedModelsSearch: HTMLInputElement;
  detectedList: HTMLUListElement;

  // Network policy & CAT relay
  networkPolicyBox: HTMLDivElement;
  policyCompactBar: HTMLDivElement | null;
  policyCompactSummary: HTMLSpanElement | null;
  policyCompactToggle: HTMLButtonElement | null;
  policyCardBody: HTMLDivElement | null;
  policyCollapseBtn: HTMLButtonElement | null;
  egressSegmented: HTMLDivElement;
  egressModeDesc: HTMLParagraphElement;
  egressModeSelect: HTMLSelectElement;
  catRelayFields: HTMLDivElement;
  drawerCatStatusBar: HTMLDivElement;
  drawerCatStatusText: HTMLSpanElement;
  drawerCatStatusBadge: HTMLSpanElement | null;
  drawerCatQuickToggle: HTMLButtonElement;
  drawerCatRefreshBtn: HTMLButtonElement;
  drawerCatOpenSettingsBtn: HTMLButtonElement;
  drawerCatQuickConfig: HTMLDivElement;
  drawerCatQuickGateway: HTMLInputElement;
  drawerCatQuickKey: HTMLInputElement;
  drawerCatQuickKeyToggle: HTMLButtonElement | null;
  drawerCatQuickSave: HTMLButtonElement;
  drawerCatQuickFeedback: HTMLSpanElement;
  catRegionSelect: HTMLSelectElement;
  catRegionHint: HTMLElement | null;
  proxyUrlField: HTMLDivElement;
  proxyUrlInput: HTMLInputElement;
  strictLockRow: HTMLLabelElement;
  strictLockInput: HTMLInputElement;
  ipProbeInput: HTMLInputElement;
  policyAdvancedDetails: HTMLDetailsElement;
  enabledRow: HTMLLabelElement;
  enabledInput: HTMLInputElement;

  // OAuth sections
  agySection: HTMLDivElement;
  agyMetaBox: HTMLDListElement;
  agySecretHint: HTMLDivElement;
  agyPendingBox: HTMLDivElement;
  agyFlowHint: HTMLParagraphElement;
  agyOpenBrowser: HTMLButtonElement;
  agyCopyUrl: HTMLButtonElement;
  agyManualToggle: HTMLButtonElement | null;
  agyCancelAuth: HTMLButtonElement | null;
  agyCallbackInput: HTMLInputElement;
  agyCallbackToggle: HTMLButtonElement | null;
  agySubmitCallback: HTMLButtonElement;
  agySwitchGemini: HTMLButtonElement;
  agyWindowHint: HTMLParagraphElement | null;
  codexPendingBox: HTMLDivElement;
  codexManualToggle: HTMLButtonElement | null;
  codexCancelAuth: HTMLButtonElement | null;
  codexCopyCode: HTMLButtonElement | null;
  codexCallbackInput: HTMLInputElement | null;
  codexCallbackToggle: HTMLButtonElement | null;
  codexSubmitCallback: HTMLButtonElement | null;
  codexPendingHint: HTMLParagraphElement | null;
  openBrowser: HTMLButtonElement;
  claudeSection: HTMLDivElement | null;
  claudeMetaBox: HTMLDListElement | null;
  claudePendingBox: HTMLDivElement | null;
  claudeWaitStatus: HTMLParagraphElement | null;
  claudeFlowHint: HTMLParagraphElement | null;
  claudeCopyUrl: HTMLButtonElement | null;
  claudeOpenBrowser: HTMLButtonElement | null;
  claudeCodeInput: HTMLInputElement | null;
  claudeCodeToggle: HTMLButtonElement | null;
  claudeCancelAuth: HTMLButtonElement | null;
  claudeCompleteAuth: HTMLButtonElement | null;

  // Trial drawer & picker
  trialDrawer: HTMLDialogElement;
  trial: HTMLFormElement;
  send: HTMLButtonElement;
  stopTrialBtn: HTMLButtonElement | null;
  workbench: HTMLElement;
  promptField: HTMLTextAreaElement;
  editor: HTMLDialogElement;
  exchange: HTMLElement;
  reader: HTMLElement;
  metrics: HTMLDivElement;
  currentFacts: HTMLDListElement;
  detailsToggle: HTMLButtonElement;
  detailsPopover: HTMLElement;
  currentDetails: HTMLDivElement;
  trialPickerWrap: HTMLDivElement;
  trialModelBar: HTMLElement;
  trialPickerTrigger: HTMLButtonElement;
  trialPickerName: HTMLSpanElement;
  trialPickerSource: HTMLSpanElement;
  trialPickerPanel: HTMLDivElement;
  trialPickerSearch: HTMLInputElement;
  trialPickerResults: HTMLDivElement;
  trialDestinationTrigger: HTMLButtonElement;

  // Local client connect drawer
  clientConnectDrawer: HTMLDialogElement;
  clientConnectCloseBtn: HTMLButtonElement;
  clientConnectScopeBar: HTMLDivElement;
  clientConnectScopeLabel: HTMLSpanElement;
  clientConnectShowAllBtn: HTMLButtonElement;
  clientConnectEmpty: HTMLDivElement;
  clientConnectEmptyText: HTMLParagraphElement;
  clientConnectResetScopeBtn: HTMLButtonElement;
  clientConnectAddSourceBtn: HTMLButtonElement;
  clientConnectContent: HTMLDivElement;
  clientConnectPickerWrap: HTMLDivElement;
  clientConnectModelTrigger: HTMLButtonElement;
  clientConnectTriggerName: HTMLSpanElement;
  clientConnectTriggerSource: HTMLSpanElement;
  clientConnectPickerPanel: HTMLDivElement;
  clientConnectPickerSearch: HTMLInputElement;
  clientConnectPickerResults: HTMLDivElement;
  clientConnectClientName: HTMLSpanElement;
  clientConnectBaseUrl: HTMLElement;
  clientConnectGatewayKey: HTMLElement;
  clientConnectCopyUrlBtn: HTMLButtonElement;
  clientConnectCopyModelBtn: HTMLButtonElement;
  clientConnectToggleKeyBtn: HTMLButtonElement;
  clientConnectCopyKeyBtn: HTMLButtonElement;
}

export interface ConnectionsState {
  // Core & API
  connections: ExtendedConnectionItem[];
  oauthMarketAllowed: boolean;
  remoteAccessActive: boolean | null;
  source: SourceFilter;
  editing: string;
  drawerCategory: DrawerCategory;
  pickerReturnGroup: PickerGroup;
  latest: ExtendedRequestRecord[];
  active: ExtendedRequestRecord[];
  api: SellerApiClient | undefined;
  refresh: (() => Promise<void> | void) | undefined;
  signature: string;
  wizardTrigger: HTMLElement | null | undefined;
  configuredEmbedded: boolean | undefined;
  configuredInDesktop: boolean | undefined;
  openCatRelaySettingsCb: OpenCatRelaySettingsHandler | null;
  onCatRelayConfigChangedCb: CatRelayConfigChangedHandler | null;

  // Drawer controllers (wired in index.ts after capture cancel listeners)
  connectionPanel: DrawerController;
  trialPanel: DrawerController;
  clientConnectPanel: DrawerController;

  // List, cooldowns & test/check tracking
  checking: Map<string, CheckSource>;
  testingConnections: Set<string>;
  testResults: Map<string, TestResultEntry>;
  cooldownTimer: number;
  pendingBridgeToggleIds: Set<string>;
  pendingEnabledToggleIds: Set<string>;
  feedbackTimer: number | undefined;
  openModelList: string;
  expandedModelQueries: Map<string, string>;
  openMoreMenuId: string;

  // CAT platform summaries & auto-refresh
  catAccountSummaries: Map<string, CatSummaryCacheEntry>;
  catLastRefreshAt: Map<string, number>;
  catAutoRefreshing: Set<string>;
  catSummarySeq: number;
  hasSyncedConnections: boolean;
  pendingAutoRefreshOnSync: boolean;

  // Drawer form & CAT relay state
  drawerOfficialProvider: OfficialApiProvider;
  savingConnection: boolean;
  drawerCatKeyMode: CatKeyMode;
  waitSaveController: AbortController | null;
  formSessionSeq: number;
  detectedModelEntries: DetectedModelEntry[];
  detectedSearchSuppressNextCancel: boolean;
  detectedCopyTimers: WeakMap<HTMLButtonElement, number>;
  catRelayConfig: CatRelayConfig | null;
  catRelayRegions: CatRelayRegionsResponse | null;
  catRelayLoading: boolean;
  catRelayLoadSeq: number;
  catRelayLoaded: boolean;
  catRelayLoadedAt: number;
  drawerSavedCatRegion: string;
  drawerSavedCatGatewayUrl: string;
  drawerSavedCatAccountSlot: string;
  drawerSavedStrictLock: boolean | null;
  drawerSavedEgressMode: string;
  drawerUserPickedRegion: string;
  editingHasLegacyCatKey: boolean;
  drawerCatQuickOpen: boolean;
  policyUserExpanded: boolean;
  egressModeUserTouched: boolean;
  catRelayPrefetched: boolean;
  catRelayPrefetchPromise: Promise<void> | null;
  catRelayUpgradeOnPrefetch: boolean;

  // OAuth attempts
  deviceAttempt: DeviceAttempt | null;
  antigravityAttempt: AntigravityAttempt | null;
  claudeAttempt: ClaudeAttempt | null;
  codexCopyTimer: number;

  // Local catalog & trial state
  rawLocalModels: string[];
  localModels: string[];
  localAliases: Record<string, string>;
  scopedRoutePrefixes: boolean;
  trialSelectedModel: string;
  nonChatFilterSignature: string;
  testing: boolean;
  trialController: AbortController | null;
  trialSessionSeq: number;
  trialTrace: string;
  trialRequestId: string;
  trialModel: string;
  trialTrigger: HTMLElement | null | undefined;
  debugTarget: DebugTarget | undefined;
  followReply: boolean;
  draggingReader: boolean;
  lastReaderTop: number;
  followFrame: number;
  trialPickerActiveIndex: number;
  trialPickerOpener: HTMLButtonElement | null;
  trialPickerSuppressNextCancel: boolean;
  trialDetailsSuppressNextCancel: boolean;

  // Client connect drawer state
  clientConnectScope: SourceFilter;
  clientConnectSelectedModel: string;
  clientConnectGuideModelId: string;
  clientConnectTrigger: HTMLElement | null | undefined;
  clientConnectPickerActiveIndex: number;
  clientConnectPickerSuppressNextCancel: boolean;
  clientConnectKeyRequest: AbortController | null;
  clientConnectKeyRevealed: boolean;
  clientConnectCopyTimers: WeakMap<HTMLButtonElement, number>;
}

export interface ConnectionsActions {
  // Core (index.ts)
  refreshAsync: () => Promise<void>;
  isEmbeddedDesktop: () => boolean;
  isInDesktop: () => boolean;
  settingsPageName: () => string;
  isWindowAwake: () => boolean;
  waitWhileAwake: (delayMs: number, deadline: number, signal?: AbortSignal) => Promise<void>;
  confirmChange: (message: string) => void;
  run: (
    control: HTMLButtonElement | HTMLInputElement,
    output: HTMLElement | null,
    work: () => Promise<void>
  ) => Promise<void>;

  // CAT platform summaries & auto-refresh (cat-platform.ts)
  autoRefreshCatPlatformConnections: (opts?: {
    force?: boolean;
    silent?: boolean;
  }) => Promise<boolean>;
  resolveCatPortalBase: (rawBase?: string) => string;
  populateCatSummaryPills: (
    container: HTMLElement | null,
    summary: CatAccountSummary | null | undefined
  ) => void;
  clearRenderedCatSummaryPills: (connectionId?: string) => void;
  updateRenderedCatSummaryPills: (connectionId: string) => void;
  ensureCatAccountSummary: (
    connectionId: string,
    force?: boolean
  ) => Promise<CatAccountSummary | null>;
  invalidateCatRelay: () => void;

  // CAT relay & network policy (cat-relay.ts)
  isCatRelayCacheFresh: () => boolean;
  syncPolicyCompactState: () => void;
  defaultEgressModeForOAuthAccount: () => EgressMode;
  prefetchCatRelayReady: (upgradeAddForm?: boolean) => Promise<void>;
  setDrawerCatQuickFeedback: (text: string, tone?: string) => void;
  syncDrawerCatQuickKeyToggle: () => void;
  showDrawerCatQuickKey: (visible: boolean) => void;
  setPolicyDisabled: (disabled: boolean) => void;
  renderDrawerCatStatusAndRegions: () => void;
  loadDrawerCatRelay: (force?: boolean, silent?: boolean) => Promise<void>;
  setEgressMode: (mode: string | undefined) => void;
  updateNetworkPolicyFields: () => void;
  validatePolicyBeforeSubmit: () => boolean;
  populateNetworkPolicy: (
    policy: NetworkPolicy | null | undefined,
    defaultMode?: EgressMode,
    defaultStrict?: boolean,
    hasCatRelayKey?: boolean
  ) => void;
  readNetworkPolicy: () => NetworkPolicy;
  setCatKeyMode: (mode: string | undefined) => void;

  // Diagnostics & bridge DOM patching (diagnostics.ts)
  formatDiagnosticsEgress: (
    r: ConnectionTestResult,
    connection?: ExtendedConnectionItem
  ) => string;
  renderDiagnosticsBox: (connection: ExtendedConnectionItem) => HTMLDivElement | null;
  setBridgeToggleLabel: (bridgeBtn: HTMLButtonElement, label: string) => void;
  syncBridgeToggleDom: (
    bridgeBtn: HTMLButtonElement,
    enabled: boolean,
    eligible: boolean,
    connection: ExtendedConnectionItem
  ) => void;
  tryPatchBridgeOnly: (
    nextOauthMarket: boolean,
    nextItems: ExtendedConnectionItem[]
  ) => boolean;
  rowSummary: (id: string | undefined) => HTMLButtonElement | null;

  // Card builder (card.ts)
  renderConnectionCard: (connection: ExtendedConnectionItem) => HTMLElement;

  // List, filters, cooldowns & checks (list.ts)
  stopCooldownTimer: () => void;
  isConnectionsHostVisible: () => boolean;
  tickCooldownBadges: () => void;
  syncCooldownTimer: () => void;
  showSource: (next: string, focus?: boolean) => void;
  setModelList: (btn: HTMLButtonElement, open: boolean) => void;
  closeAllMoreMenus: (restoreFocus?: boolean) => void;
  openMoreMenu: (
    connectionId: string,
    row: HTMLElement,
    btn: HTMLButtonElement,
    menu: HTMLDivElement,
    focusTarget?: 'none' | 'first' | 'last'
  ) => void;
  updateModelResults: () => void;
  runConnectionCheck: (
    target: ExtendedConnectionItem,
    control: HTMLButtonElement,
    checkSource?: CheckSource
  ) => Promise<void>;
  runConnectionTest: (
    connection: ExtendedConnectionItem,
    control: HTMLButtonElement
  ) => Promise<void>;
  updateToolbarAction: () => void;
  updateFilterCounts: () => void;
  filterConnectionsForSource: (items: ExtendedConnectionItem[]) => ExtendedConnectionItem[];
  renderConnections: () => void;

  // OAuth flows (oauth.ts)
  renderAntigravityMeta: (connection: ExtendedConnectionItem | null | undefined) => void;
  renderClaudeMeta: (connection: ExtendedConnectionItem | null | undefined) => void;
  showAgyCallback: (visible: boolean) => void;
  showCodexCallback: (visible: boolean) => void;
  showClaudeCode: (visible: boolean) => void;
  syncOAuthPendingVisibility: () => void;
  cancelDevice: () => void;
  cancelAntigravity: () => void;
  cancelClaude: () => void;
  cancelActiveOAuth: () => void;
  authorizeClaude: (useSavedPolicy?: boolean) => Promise<void>;
  authorizeAntigravity: () => Promise<void>;
  authorizeDevice: () => Promise<void>;
  showSavedScreen: (connection: ExtendedConnectionItem, isReauth: boolean) => void;

  // Protocol & key form logic (protocol-form.ts)
  applyOfficialProvider: (provider: string | undefined) => void;
  setAgyAuth: (mode: string | undefined) => void;
  updateProtocol: () => void;
  syncKeyToggle: () => void;
  showKey: (visible: boolean) => void;
  focusDrawerField: (el: HTMLElement | null) => void;

  // Drawer form, picker & save flow (drawer-form.ts)
  renderDetectedModels: () => void;
  resetDetectedModels: () => void;
  populateDetectedModels: (
    connection: ExtendedConnectionItem,
    detectedModels: ExtendedConnectionModel[]
  ) => void;
  openTypePicker: (
    trigger?: HTMLElement | null,
    group?: 'root' | 'oauth' | 'api_key'
  ) => void;
  openAdd: (
    category?: string,
    trigger?: HTMLElement | null,
    fromPicker?: boolean | string
  ) => void;
  openForm: (connection: ExtendedConnectionItem, trigger: HTMLElement | null) => void;
  cancelWaitSave: () => void;
  finishForm: (restoreFocus: boolean) => void;

  // Trial model catalog & picker (trial-picker.ts)
  closeTrialPicker: (restoreFocus?: boolean) => void;
  fallbackClientIdForModel: (modelId: string, choice?: Partial<ModelChoice>) => string;
  choiceForModel: (id: string) => ModelChoice | undefined;
  hasSelectableTrialModels: () => boolean;
  resolveTrialSelectedModel: () => string;
  activeTrialModelId: () => string;
  sizeTrialPickerPanel: () => void;
  refreshTrialPicker: (preferSelected?: boolean) => void;
  openTrialPicker: (opener: HTMLButtonElement) => void;
  selectTrialModel: (id: string) => void;
  syncTrialPickerTrigger: (
    id: string,
    choice: ModelChoice | Partial<ModelChoice> | undefined,
    hasAnyModel: boolean
  ) => void;
  rebuildLocalModels: () => void;
  syncLocalCatalog: (
    models: string[],
    aliases?: Record<string, string>,
    opts?: { scopedRoutePrefixes?: boolean }
  ) => void;

  // Trial drawer & streaming (trial.ts)
  followLatestReply: () => void;
  scheduleFollow: () => void;
  isTrialDetailsPopoverOpen: () => boolean;
  positionTrialDetailsPopover: (force?: boolean) => void;
  resetTrialDetails: () => void;
  collapseComposer: () => void;
  abortTrialStream: () => void;
  resetTrialSession: () => void;
  finishTrial: (restoreFocus: boolean) => void;
  openModelTest: (id: string, trigger: HTMLElement | null) => void;
  openTrial: (trigger?: HTMLElement | null, modelId?: string) => void;
  updateTrialModel: (modelId?: string) => void;
  updateTrialDetails: () => void;

  // Local client connect drawer (client-connect.ts)
  maskClientConnectKey: () => void;
  closeClientConnectPicker: (restoreFocus?: boolean) => void;
  renderClientConnectDrawer: () => void;
  openClientConnect: (trigger?: HTMLElement | null) => void;
}

export interface ConnectionsContext {
  dom: ConnectionsDom;
  state: ConnectionsState;
  actions: ConnectionsActions;
}
