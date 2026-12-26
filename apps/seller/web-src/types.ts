// Shared TypeScript contracts for ModelCat Seller/Desktop WebUI (apps/seller/web-src).

export interface ApiCallFn {
  <T = unknown>(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    readResponse?: (response: Response) => Promise<T>
  ): Promise<T>;
  put<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  delete<T = unknown>(path: string, signal?: AbortSignal): Promise<T>;
}

export type NotifyFn = (message: string, kind?: string) => void;

export interface DrawerHooks {
  beforeClose?: () => void;
  afterClose?: (restoreFocus: boolean) => void;
}

export interface DrawerController {
  open(): void;
  close(restoreFocus?: boolean): Promise<void>;
  dismiss(): void;
}

export interface NavPage {
  id: string;
  group: string;
  label: string;
  icon: string;
  host?: boolean;
  hidden?: boolean;
  alias?: string;
}

export type TerminalAgentState = 'working' | 'blocked' | 'done' | 'idle' | 'exited';

export interface TerminalBadgePayload {
  count?: number;
  unread?: boolean;
  blockedCount?: number;
  doneCount?: number;
  workingCount?: number;
}

export interface ModelcatNavigation {
  pageFor(id?: string | null): NavPage | null;
  resolvePageId(raw?: string | null, fallback?: string): string;
  select(id: string, focus?: boolean, networkOrigin?: string): void;
  onNavigate(handler: (id: string) => void): void;
  chooseProjectDir(initialDir?: string | null): Promise<string | null>;
  canPickProjectDir(): boolean;
  setTerminalBadge(badgeOrCount?: TerminalBadgePayload | number, unread?: boolean): void;
}

export interface ModelcatVisuals {
  setPanelOpen(button: Element | null, open: boolean): void;
  setIcon(target: Element | null, name: string): void;
  stateBadge(element: HTMLElement | null, state: string, text: string): void;
  topologyState(snapshot: Record<string, unknown> | NodeSnapshot | null | undefined, options?: Record<string, unknown>): void;
  syncTopologyVisibility?(): void;
  renderCharts(snapshot: NodeSnapshot | null | undefined): void;
  flowState(id: string, state?: string, label?: string): void;
  gatewayTraffic(
    data: unknown,
    range?: string,
    errorText?: string,
    tokens?: boolean
  ): void;
  renderDockingStage(container: HTMLElement | null, opts?: Record<string, unknown>): void;
  setDockingStep(container: HTMLElement | null, stepIndex: number, label?: string): void;
}

export interface CatAccountSummary {
  configured?: boolean;
  gateway_url?: string | null;
  display_name?: string | null;
  balance_ok?: boolean;
  balance_usd?: number | null;
  remaining_usd?: number | null;
  currency?: string | null;
  unlimited?: boolean;
  preferences_ok?: boolean;
  allow_paid_fallback?: boolean;
  models_synced?: boolean;
}

export interface RequestRecord {
  id: string;
  at: number;
  model?: string;
  connection_id?: string;
  connection?: string;
  source?: string;
  status?: number | string;
  state?: string;
  ok?: boolean;
  error?: string;
  error_code?: string;
  message?: string;
  detail?: string;
  duration_ms?: number;
  latency_ms?: number;
  ttft_ms?: number;
  input_tokens?: number;
  output_tokens?: number;
  cached_tokens?: number;
  total_tokens?: number;
  cost_micros?: number;
  currency?: string;
  wire?: string;
  protocol?: string;
  path?: string;
  method?: string;
  stream?: boolean;
  egress_mode?: string;
  egress_region?: string;
  cat_charge_micros?: number;
  cat_source?: string;
  [key: string]: unknown;
}

export interface ConnectionModel {
  id: string;
  name: string;
  model?: string;
  upstream?: string;
  wire?: string;
  source?: string;
  cli_model?: string;
  ask_input_micros_per_m?: number | null;
  ask_output_micros_per_m?: number | null;
  currency?: string;
  enabled?: boolean;
  available?: boolean;
  release_date?: string;
  context_window?: number;
  reasoning?: boolean;
  [key: string]: unknown;
}

export interface ConnectionItem {
  id: string;
  label: string;
  protocol: string;
  base?: string;
  wire?: string;
  enabled?: boolean;
  status?: string;
  state?: string;
  error?: string;
  models?: ConnectionModel[];
  cat_models?: ConnectionModel[];
  cat_key_mode?: string;
  egress_mode?: string;
  egress_region?: string;
  private_bridge_enabled?: boolean;
  share_in_market?: boolean;
  account_email?: string;
  account_plan?: string;
  auth_status?: string;
  scope_slug?: string;
  [key: string]: unknown;
}

export interface ModelChoice {
  name: string;
  rawName?: string;
  source: string;
  label: string;
  protocol: string;
  wire: string;
  catSource?: string;
  badgeText?: string;
  badgeTone?: 'free' | 'paid';
  cliModel: string;
  connectionId?: string;
  sourceFilter?: 'cat_platform' | 'subscription' | 'api_key' | 'local';
  routeScope?: string;
  bareModel?: string;
  releaseDate?: string;
}

export interface NonChatModelFilters {
  exact?: string[];
  prefixes?: string[];
  substrings?: string[];
  suffixes?: string[];
}

export interface NodeSnapshot {
  connections?: ConnectionItem[];
  recent_requests?: RequestRecord[];
  active_requests?: RequestRecord[];
  requests?: RequestRecord[];
  models?: unknown[];
  config?: Record<string, unknown>;
  status?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  usage?: Record<string, unknown>;
  traffic?: Record<string, unknown>;
  gateway?: Record<string, unknown>;
  local_api?: string;
  local_api_key?: string;
  oauth_market_allowed?: boolean;
  non_chat_filters?: NonChatModelFilters | null;
  [key: string]: unknown;
}

export interface HistoryCallbacks {
  api?: ApiCallFn;
  getCatSummary?: () => CatAccountSummary | null | undefined;
  getCatGatewayBase?: () => string | null | undefined;
  openWalletSettings?: () => void;
  openCatWallet?: () => void;
  openCatSettings?: () => void;
  openModels?: () => void;
  openEgress?: () => void;
  [key: string]: unknown;
}

export interface ModelcatHistory {
  configure(opts?: HistoryCallbacks): void;
  load(more?: boolean, silent?: boolean): Promise<void>;
  onLogShow(): void;
  dismissDetail(): void;
  openRecord(record: RequestRecord): void;
  update(items: ConnectionItem[], records: RequestRecord[], active: RequestRecord[]): void;
}

export interface ConnectionsCallbacks {
  embedded?: boolean;
  inDesktop?: boolean;
  openCatRelaySettings?: (section?: string) => void;
  onCatRelayConfigChanged?: (detail?: { kind?: string } | null) => void;
}

export interface ModelcatConnections {
  configure(call: ApiCallFn, update: () => Promise<void> | void, opts?: ConnectionsCallbacks): void;
  invalidateCatRelay(): void;
  autoRefreshCatPlatformConnections(opts?: { force?: boolean; silent?: boolean }): Promise<boolean>;
  onShow(opts?: { force?: boolean; silent?: boolean }): void;
  onHide(): void;
  showSource(filter: string, focus?: boolean): void;
  openAdd(kind?: string, trigger?: HTMLElement | null): void;
  openTrial(trigger?: HTMLElement | null, modelId?: string): void;
  openClientConnect(trigger?: HTMLElement | null): void;
  maskLocalKey(): void;
  syncLocalCatalog(
    models: string[],
    aliases?: Record<string, string>,
    opts?: { scopedRoutePrefixes?: boolean }
  ): void;
  dismissEditor(): void;
  sync(
    items: ConnectionItem[],
    records: RequestRecord[],
    opts?: {
      oauthMarketAllowed?: boolean;
      remoteAccessActive?: boolean;
      nonChatFilters?: NonChatModelFilters | null;
    }
  ): void;
  activity(items: RequestRecord[], recent: RequestRecord[]): void;
  selectRequest(id: string): void;
  updateTrialModel(modelId?: string): void;
  choice(id: string): ModelChoice | undefined;
}

export interface TerminalSessionSummary {
  id: string;
  title?: string;
  osc_title?: string | null;
  tool?: string;
  tool_kind?: string;
  cwd?: string;
  model?: string;
  model_id?: string | null;
  cross_pool_auto?: boolean;
  pinned_canonical_id?: string | null;
  skip_permissions?: boolean;
  status?: string;
  agent_state?: TerminalAgentState | string;
  last_line?: string | null;
  state?: string;
  exit_code?: number | null;
  exited?: boolean;
  proxy_enabled?: boolean;
  proxy_mode?: string;
  egress_region?: string;
  created_at?: number | string;
  updated_at?: number | string;
  last_output_at?: string;
  unread_since?: string | number | null;
  kitty_keyboard_active?: boolean;
  cols?: number;
  rows?: number;
  [key: string]: unknown;
}

export type QuickLaunchToolId = 'agy' | 'codex' | 'claude';

export interface QuickLaunchPickerItem {
  value: string;
  displayName: string;
  sourceBadge: string;
  badgeTone?: 'free' | 'paid';
  groupLabel: string;
  searchExtra?: string;
  isAuto?: boolean;
}

export interface QuickLaunchPickerGroup {
  label: string;
  items: QuickLaunchPickerItem[];
}

export interface QuickLaunchState {
  activeTool: QuickLaunchToolId;
  toolLabel: string;
  projectDir: string;
  recentDirs: string[];
  canPickDir: boolean;
  selectedModel: string;
  selectedModelDisplay: string;
  selectedModelBadge: string;
  selectedModelBadgeTone?: 'free' | 'paid';
  selectedModelIsAuto: boolean;
  selectedModelStale: boolean;
  pickerAutoItem: QuickLaunchPickerItem | null;
  pickerGroups: QuickLaunchPickerGroup[];
  skipPermissions: boolean;
  skipPermissionsTitle: string;
  cliMissing: boolean;
  cliMissingText: string;
  cliInstallCommand: string;
  hasUsableAccount: boolean;
  hasAnyToolAccount: boolean;
  canLaunch: boolean;
  launching: boolean;
  disabledReason: string;
  errorText: string;
  errorCode?: string;
  errorEgressReason?: string;
  isRemote: boolean;
}

export interface QuickLaunchResult {
  ok: boolean;
  error?: string;
  code?: string;
  egress_reason?: string;
  session?: TerminalSessionSummary;
}

export interface LauncherCallbacks {
  openPool?: (filter?: string, addKind?: string | null) => void;
  openEmbeddedTerminal?: (session: TerminalSessionSummary) => void;
  openEgress?: () => void;
  getCatEgressUrl?: () => string;
  openCatKeySettings?: () => void;
  hasCatBuyerKey?: () => boolean;
  [key: string]: unknown;
}

export interface ModelcatLauncher {
  configure(call: ApiCallFn, toast?: NotifyFn, opts?: LauncherCallbacks): void;
  setHostMode(mode: string): void;
  sync(snapshot: NodeSnapshot): void;
  refresh(): void;
  onShow(): void;
  onHide?(): void;
  getQuickLaunchState(): QuickLaunchState;
  prepareQuickLaunch(): void;
  setQuickLaunchTool(tool: QuickLaunchToolId): void;
  setQuickLaunchProjectDir(dir: string, opts?: { immediate?: boolean }): void;
  pickQuickLaunchDir(): Promise<string | null>;
  setQuickLaunchModel(value: string): void;
  setQuickLaunchSkipPermissions(checked: boolean): void;
  setTerminalDefaultProxy?(enabled: boolean): void;
  launchEmbeddedFromQuickLaunch(opts?: { targetSlotIndex?: number | null }): Promise<QuickLaunchResult>;
  subscribeQuickLaunch(listener: () => void): () => void;
}

export interface TerminalCallbacks {
  openLauncher?: () => void;
  openTerminalPage?: () => void;
  openEgress?: () => void;
  getCatEgressUrl?: () => string;
  getAuthToken?: () => string;
  onBadgeChange?: (badge: TerminalBadgePayload) => void;
  [key: string]: unknown;
}

export interface ModelcatTerminal {
  configure(call: ApiCallFn, toast?: NotifyFn, opts?: TerminalCallbacks): void;
  setRemoteMode(isRemote: boolean): void;
  setHostsRoster?(hosts: unknown, activeHostId?: unknown, hostsLoaded?: boolean): void;
  attachSession(
    session: TerminalSessionSummary,
    targetSlotIndex?: number | null,
    opts?: { newWorkspace?: boolean; hostId?: string }
  ): void;
  closeTopOpenGuestDialog?(): boolean;
  wasCloseShortcutRecentlyHandled?(): boolean;
  closeFocusedSession?(): boolean;
  closeTransientOverlay?(): boolean;
  openJumpPalette?(): void;
  toggleJumpPalette?(): void;
  releasePointerSelection?(): void;
  setShortcutsConfig?(rawConfig: unknown): void;
  setTerminalDefaultProxy?(enabled: boolean): void;
  setFontSize?(size: unknown, opts?: { broadcast?: boolean }): void;
  handleShortcutAction?(action: string, opts?: { tabIndex?: number; dir?: string }): void;
  focusActive?(): void;
  estimateSize?(targetSlotIndex?: number | null): { cols: number; rows: number };
  applyTheme(theme?: string, mode?: string): void;
  sync(): Promise<void>;
  isVisible?(): boolean;
  isNativeRendererActive?(): boolean;
  setNativeTerminalCapability?(supported: boolean, rendererPref?: 'native' | 'web', showFpsHud?: boolean): void;
  setNativeRendererPreference?(pref: 'native' | 'web', opts?: { notifyHost?: boolean }): void;
  setTerminalFpsHudEnabled?(enabled: boolean): void;
  handleNativeTerminalEvent?(event: unknown): void;
  syncNativeLayout?(opts?: { immediate?: boolean; force?: boolean }): void;
  onShow(): void;
  onHide(): void;
}

export interface VmMonitorApi {
  setVisible(next: boolean): void;
}

export interface TauriEvent<T = unknown> {
  event: string;
  id: number;
  payload: T;
}

export interface TauriApi {
  core: {
    invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  };
  event?: {
    listen<T = unknown>(
      event: string,
      handler: (event: TauriEvent<T>) => void
    ): Promise<() => void>;
    emit?(event: string, payload?: unknown): Promise<void>;
  };
  opener?: {
    openUrl(url: string): Promise<void>;
  };
  dialog?: {
    open(options?: Record<string, unknown>): Promise<string | string[] | null>;
  };
  window?: {
    getCurrentWindow(): {
      setTheme?(theme: string | null): Promise<void>;
      show?(): Promise<void>;
      setFocus?(): Promise<void>;
    };
  };
}

export interface XtermDisposable {
  dispose(): void;
}

export interface XtermBufferCell {
  getChars(): string;
  getWidth(): number;
}

export interface XtermBufferLine {
  readonly isWrapped: boolean;
  readonly length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell(x: number, cell?: XtermBufferCell): XtermBufferCell | undefined;
}

export interface XtermBuffer {
  readonly active: {
    readonly type?: 'normal' | 'alternate';
    readonly baseY: number;
    readonly viewportY: number;
    getLine(y: number): XtermBufferLine | undefined;
    getNullCell(): XtermBufferCell;
  };
  onBufferChange?(listener: (buffer: XtermBuffer['active']) => void): XtermDisposable;
}

export interface XtermBufferPoint {
  x: number;
  y: number;
}

export interface XtermBufferRange {
  start: XtermBufferPoint;
  end: XtermBufferPoint;
}

export interface XtermLink {
  range: XtermBufferRange;
  text: string;
  activate(event: MouseEvent, text: string): void;
  hover?(event: MouseEvent, text: string): void;
  leave?(event: MouseEvent, text: string): void;
}

export interface XtermLinkProvider {
  provideLinks(
    bufferLineNumber: number,
    callback: (links: XtermLink[] | undefined) => void
  ): void;
}

export interface XtermTerminalModes {
  readonly applicationCursorKeysMode?: boolean;
  readonly applicationKeypadMode?: boolean;
  readonly bracketedPasteMode?: boolean;
  readonly insertMode?: boolean;
  readonly mouseTrackingMode?: 'none' | 'x10' | 'vt200' | 'drag' | 'any';
  readonly originMode?: boolean;
  readonly reverseWraparoundMode?: boolean;
  readonly sendFocusMode?: boolean;
  readonly wraparoundMode?: boolean;
}

export interface XtermUnicodeVersionProvider {
  readonly version: string;
  wcwidth(codepoint: number): 0 | 1 | 2;
  charProperties(codepoint: number, preceding: number): number;
}

export interface XtermUnicodeApi {
  register(provider: XtermUnicodeVersionProvider): void;
  readonly versions: string[];
  activeVersion: string;
}

export interface XtermParser {
  registerOscHandler?(
    ident: number,
    callback: (data: string) => boolean | Promise<boolean>
  ): XtermDisposable;
}

export interface XtermTerminal {
  cols: number;
  rows: number;
  options: Record<string, unknown>;
  element?: HTMLElement;
  textarea?: HTMLTextAreaElement;
  buffer?: XtermBuffer;
  modes?: XtermTerminalModes;
  unicode?: XtermUnicodeApi;
  parser?: XtermParser;
  open(parent: HTMLElement): void;
  loadAddon(addon: unknown): void;
  write(data: string | Uint8Array, callback?: () => void): void;
  writeln(data: string): void;
  paste?(data: string): void;
  clear(): void;
  reset(): void;
  focus(): void;
  blur(): void;
  resize(cols: number, rows: number): void;
  dispose(): void;
  scrollToBottom(): void;
  getSelection(): string;
  hasSelection(): boolean;
  onData(listener: (data: string) => void): XtermDisposable;
  onResize(listener: (size: { cols: number; rows: number }) => void): XtermDisposable;
  onScroll?(listener: (viewportY: number) => void): XtermDisposable;
  onRender?(listener: (range: { start: number; end: number }) => void): XtermDisposable;
  onLineFeed?(listener: () => void): XtermDisposable;
  onTitleChange?(listener: (title: string) => void): XtermDisposable;
  attachCustomKeyEventHandler?(handler: (event: KeyboardEvent) => boolean): void;
  registerLinkProvider?(linkProvider: XtermLinkProvider): XtermDisposable;
}

export interface XtermFitAddon {
  fit(): void;
  proposeDimensions(): { cols: number; rows: number } | undefined;
  dispose?(): void;
}

export interface XtermWebLinksAddon {
  dispose?(): void;
}

export interface TerminalConstructor {
  new (options?: Record<string, unknown>): XtermTerminal;
}

export interface FitAddonNamespace {
  FitAddon: new () => XtermFitAddon;
}

export interface WebLinksAddonNamespace {
  WebLinksAddon: new (handler?: (event: MouseEvent, uri: string) => void) => XtermWebLinksAddon;
}

declare global {
  interface Window {
    __TAURI__?: TauriApi;
    MODELCAT_BASE_PATH?: string;
    modelcatApiUrl?: (path: string) => string;
    modelcatApplyTheme?: (theme?: string | null, mode?: string | null) => void;
    modelcatChooseProjectDir?: (initialDir?: string) => Promise<string | null>;
    modelcatConnections?: ModelcatConnections;
    modelcatDrawer?: (
      dialog: HTMLDialogElement,
      closeButton: HTMLButtonElement,
      hooks?: DrawerHooks
    ) => DrawerController;
    modelcatFormatApiError?: (raw: string) => string;
    modelcatHandleCloseShortcut?: () => void;
    modelcatHistory?: ModelcatHistory;
    modelcatLauncher?: ModelcatLauncher;
    modelcatNavigateTo?: (tab: string, opts?: Record<string, unknown>) => void;
    modelcatNavigation?: ModelcatNavigation;
    modelcatNonChatFilters?: NonChatModelFilters | null;
    modelcatOpenPage?: (
      destination: string,
      sectionOrTrigger?: string | HTMLElement | null,
      maybeTrigger?: HTMLElement | null
    ) => void;
    modelcatOpenTrial?: (trigger?: HTMLElement | null) => void;
    modelcatTerminal?: ModelcatTerminal;
    modelcatUpdateAccount?: () => void;
    modelcatUpdateTools?: (isRunning: boolean) => void;
    modelcatVisuals?: ModelcatVisuals;
    openSettingsTab?: (tabKey: string, trigger?: HTMLElement | null) => void;
    vmMonitor?: VmMonitorApi;
    Terminal?: TerminalConstructor;
    FitAddon?: FitAddonNamespace;
    WebLinksAddon?: WebLinksAddonNamespace;
  }
}

export {};
