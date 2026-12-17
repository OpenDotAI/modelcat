import type {
    ConnectionItem,
    ConnectionModel,
    LauncherCallbacks,
    NodeSnapshot,
    NotifyFn,
    QuickLaunchResult,
    QuickLaunchState,
    QuickLaunchToolId,
    TerminalSessionSummary,
} from '../types';

export type ToolId = 'agy' | 'codex' | 'claude';
export type RouteKind = 'local' | 'pin' | 'cat_my' | 'cat_paid';

export interface SellerApiClient {
    <T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
}

export interface ApiErrorLike {
    message?: string;
    status?: number;
    code?: string;
    egress_reason?: string;
}

export interface StatusMeta {
    code?: string;
    egress_reason?: string;
}

export interface RemoteDirEntry {
    name?: string;
    path?: string;
    kind?: string;
}

export interface RemoteFilesListResponse {
    dir?: string;
    parent?: string | null;
    entries?: RemoteDirEntry[];
    error?: string;
}

export interface LauncherRuntimeCallbacks extends LauncherCallbacks {
    openPool?: (filter?: string, addKind?: string | null) => void;
    openEmbeddedTerminal?: (session: TerminalSessionSummary) => void;
    openEgress?: () => void;
    getCatEgressUrl?: () => string;
    openCatKeySettings?: () => void;
    hasCatBuyerKey?: () => boolean;
}

export interface LauncherModel extends ConnectionModel {
    wires?: string[];
    invoke_model?: string;
    online?: boolean;
    route_scope?: string;
    bare_model?: string;
    auto_model?: string;
}

export interface LauncherConnection extends ConnectionItem {
    oauth?: boolean;
    source_kind?: string;
    pool_health?: { status?: string } | null;
    models?: LauncherModel[];
}

export interface ClaudeApiSnapshot {
    error?: unknown;
    paused?: boolean;
    models?: unknown[];
}

export interface ReferencePriceEntry {
    vendor?: string;
    input?: number;
    output?: number;
    release_date?: string;
}

export interface ReferencePricesSnapshot {
    checked?: number;
    failed?: boolean;
    prices?: Record<string, ReferencePriceEntry>;
}

export interface LauncherSnapshot extends NodeSnapshot {
    vm_workspace?: boolean;
    scoped_route_prefixes?: boolean;
    auto_route_prefix?: boolean;
    claude_api?: ClaudeApiSnapshot | null;
    reference_prices?: ReferencePricesSnapshot | null;
    connections?: LauncherConnection[];
}

export interface TerminalEntry {
    id: string;
    name: string;
    available: boolean;
    embedded?: boolean;
}

export interface EmbeddedProxyStatus {
    available?: boolean;
    ready?: boolean;
    running?: boolean;
    starting?: boolean;
    egress_reason?: string;
    tier?: string;
    region?: string;
    note?: string;
}

export interface CliToolStatus {
    bin: string;
    installed: boolean;
    path?: string | null;
    supports_no_daemon?: boolean;
}

export interface CliInstallSpec {
    bin: string;
    missingText: string;
    installCommand: string | null;
    showClientConnect: boolean;
}

export interface AccountStats {
    total: number;
    enabled: number;
    disabled: number;
    healthy: number;
    cooling: number;
    authFailed: number;
    issues: number;
    oauthCount: number;
    apiCount: number;
    officialApiCount: number;
    customApiCount: number;
    oauthTotalCount: number;
    apiTotalCount: number;
    catTotalCount: number;
    catCount: number;
    catSelfFreeCount: number;
    catPaidCount: number;
    hasDirect: boolean;
}

export interface ModelRouteMeta {
    routeKind: RouteKind;
    scopePrefix: string;
    bareModel: string;
    autoModel?: string;
    pinned: boolean;
}

export interface SplitRouteResult {
    baseUrl: string;
    model: string;
    pinned: boolean;
}

export interface PooledModelAcc {
    count: number;
    hasOAuth: boolean;
    hasOfficialApi: boolean;
    hasCustomApi: boolean;
    hasHealthy: boolean;
    hasNonAuthFailed: boolean;
    singleLabel: string;
    singleModelId: string;
    singleRouteMeta: ModelRouteMeta;
}

export interface PooledModelOption {
    value: string;
    label: string;
    displayName: string;
    sourceBadge: string;
    searchExtra?: string;
    count: number;
    hasHealthy: boolean;
    hasNonAuthFailed: boolean;
    routeMeta: ModelRouteMeta;
}

export interface CatModelRaw {
    value: string;
    displayName: string;
    connLabel: string;
    hasHealthy: boolean;
    releaseDate: string;
    routeMeta: ModelRouteMeta;
}

export interface CatModelOption {
    value: string;
    hasHealthy: boolean;
    routeMeta: ModelRouteMeta;
    label: string;
    displayName: string;
    sourceBadge: string;
    badgeTone: 'free' | 'paid';
    searchExtra?: string;
}

export interface PinnedModelRaw {
    rawName: string;
    value: string;
    legacyId: string;
    connLabel: string;
    releaseDate: string;
    routeMeta: ModelRouteMeta;
}

export interface PinnedModelOption {
    value: string;
    label: string;
    displayName: string;
    sourceBadge: string;
    releaseDate?: string;
    routeMeta: ModelRouteMeta;
}

export interface LauncherPickerItem {
    value: string;
    displayName: string;
    sourceBadge: string;
    badgeTone?: 'free' | 'paid';
    groupLabel: string;
    searchExtra?: string;
    isAuto?: boolean;
}

export interface LauncherPickerGroup {
    label: string;
    items: LauncherPickerItem[];
}

export interface ModelOptionLike {
    value: string;
    label: string;
    routeMeta?: ModelRouteMeta;
}

export interface ModelGroups {
    stats: AccountStats;
    pooledItems: PooledModelOption[];
    catSelfFreeItems: CatModelOption[];
    catPaidItems: CatModelOption[];
    pinnedItems: PinnedModelOption[];
    legacyIdMap: Map<string, string>;
}

export interface LauncherPrefsPatch {
    tool?: string;
    model?: string;
    last_tool?: string;
    embedded_proxy?: boolean;
}

export interface LauncherPrefsPayload {
    tool?: ToolId;
    model?: string;
    last_tool?: ToolId;
    embedded_proxy?: boolean;
}

export interface TerminalsResponse {
    terminals?: TerminalEntry[];
    preferred?: string;
    recent_projects?: unknown[];
    last_project_dir?: string;
    last_models?: Record<string, unknown>;
    last_tool?: string;
    embedded_proxy?: boolean | null;
    cli_tools?: Partial<Record<ToolId, CliToolStatus>>;
}

export interface LauncherPayload {
    project_dir: string;
    model: string | null;
    terminal: string | null;
    extra_args: string[];
    cross_pool_auto: boolean;
    skip_permissions: boolean;
}

export interface PreviewPlanResponse {
    display_command?: string;
    shell_command?: string;
}

export interface LocalKeyResponse {
    key?: string;
}

export interface LaunchResultResponse {
    terminal?: string;
}

export interface LauncherDom {
    section: HTMLElement;
    toolSwitcher: HTMLElement;
    remoteNotice: HTMLElement | null;
    projectDirInput: HTMLInputElement;
    chooseDirBtn: HTMLButtonElement;
    recentDirsBox: HTMLElement;
    modelSelect: HTMLSelectElement;
    modelField: HTMLElement | null;
    modelLabel: HTMLLabelElement | null;
    modelPickerWrap: HTMLElement | null;
    modelPickerTrigger: HTMLButtonElement | null;
    modelPickerTriggerName: HTMLElement | null;
    modelPickerTriggerSource: HTMLElement | null;
    modelPickerPanel: HTMLElement | null;
    modelPickerSearch: HTMLInputElement | null;
    modelPickerResults: HTMLElement | null;
    modelHint: HTMLElement;
    emptyCta: HTMLElement;
    emptyText: HTMLElement;
    emptyBtn: HTMLButtonElement;
    emptyCatBtn: HTMLButtonElement | null;
    cliMissingBox: HTMLElement | null;
    cliMissingText: HTMLElement | null;
    cliInstallBtn: HTMLButtonElement | null;
    cliRecheckBtn: HTMLButtonElement | null;
    cliConnectBtn: HTMLButtonElement | null;
    terminalField: HTMLElement | null;
    terminalSelect: HTMLSelectElement | null;
    refreshTerminalsBtn: HTMLButtonElement;
    skipPermissionsBox: HTMLLabelElement | null;
    skipPermissionsToggle: HTMLInputElement | null;
    actionHintEl: HTMLElement | null;
    readinessErrorEl: HTMLElement | null;
    cmdStrip: HTMLElement | null;
    cmdBar: HTMLElement | null;
    previewCode: HTMLElement;
    inlineCopyBtn: HTMLButtonElement | null;
    expandBtn: HTMLButtonElement | null;
    launchBtn: HTMLButtonElement;
    copyBtn: HTMLButtonElement;
    statusEl: HTMLElement;
    remoteDirDialog: HTMLDialogElement | null;
    remoteDirCloseBtn: HTMLButtonElement | null;
    remoteDirUpBtn: HTMLButtonElement | null;
    remoteDirCurrentEl: HTMLElement | null;
    remoteDirHomeChip: HTMLButtonElement | null;
    remoteDirVolumesChip: HTMLButtonElement | null;
    remoteDirFilterInput: HTMLInputElement | null;
    remoteDirErrorEl: HTMLElement | null;
    remoteDirListEl: HTMLElement | null;
    remoteDirCountEl: HTMLElement | null;
    remoteDirCancelBtn: HTMLButtonElement | null;
    remoteDirConfirmBtn: HTMLButtonElement | null;
}

export interface LauncherState {
    api: SellerApiClient | null;
    notify: NotifyFn;
    callbacks: LauncherRuntimeCallbacks;
    latestSnapshot: LauncherSnapshot | null;
    hostTargetMode: string;
    isSshHostParam: boolean;
    activeTool: ToolId;
    userPickedTool: boolean;
    userInteractedTool: boolean;
    userPickedModelTools: Set<ToolId>;
    rememberedModels: Partial<Record<ToolId, string>>;
    terminalDefaultProxy: boolean;
    skipPermissions: boolean;
    smartDefaultApplied: boolean;
    terminals: TerminalEntry[];
    selectedTerminal: string;
    terminalsLoaded: boolean;
    terminalsError: string;
    loadingTerminals: boolean;
    launcherPrewarmed: boolean;
    cliTools: Partial<Record<ToolId, CliToolStatus>>;
    cliInstallCopyTimer: number;
    embeddedProxyStatus: EmbeddedProxyStatus | null;
    embeddedProxyInFlight: Promise<void> | null;
    lastRecentDirsSignature: string;
    lastLaunchBtnText: string;
    modelSignature: string;
    previewTimer: number;
    previewController: AbortController | null;
    previewLoading: boolean;
    previewError: string;
    lastValidPlan: boolean;
    lastPreviewPayloadKey: string;
    inFlightPreviewPayloadKey: string;
    hasUsableAccount: boolean;
    hasAnyToolAccount: boolean;
    allowEmptyAutoModel: boolean;
    stalePaidFallback: boolean;
    latestAccountStats: AccountStats;
    latestPooledItems: PooledModelOption[];
    pickerAutoItem: LauncherPickerItem | null;
    pickerGroups: LauncherPickerGroup[];
    pickerItemsByValue: Map<string, LauncherPickerItem>;
    modelPickerActiveIndex: number;
    cmdExpanded: boolean;
    launching: boolean;
    copying: boolean;
    statusTimer: number;
    copyTimer: number;
    persistDirTimer: number | undefined;
    quickLaunchError: string;
    quickLaunchErrorCode: string;
    quickLaunchErrorEgressReason: string;
    quickLaunchListeners: Set<() => void>;
    quickLaunchDirPickInFlight: boolean;
    remotePickerResolve: ((dir: string | null) => void) | null;
    remotePickerAbort: AbortController | null;
    remotePickerCurrentDir: string;
    remotePickerParentDir: string | null;
    remotePickerEntries: Array<{ name: string; path: string }>;
    remotePickerLoading: boolean;
    remoteHomeDir: string;
    remoteVolumesProbed: boolean;
    remoteVolumesAvailable: boolean;
    sshHomePrefillAttempted: boolean;
}

export interface LauncherActions {
    // Core helpers (index.ts)
    isSshHost: () => boolean;
    isRemoteTarget: () => boolean;
    canPickProjectDir: () => boolean;
    toolLabel: (tool?: ToolId) => string;
    endpointBase: (tool?: ToolId) => string;
    openModelConfig: (forAdd?: boolean) => void;
    maybePrewarmLauncher: () => void;
    sync: (snapshot: NodeSnapshot) => void;
    setActiveTool: (tool: string | undefined, opts?: { persist?: boolean }) => void;

    // Models & routes (models.ts)
    isAllAuthFailed: () => boolean;
    isAccountReady: () => boolean;
    isModelSelectionMissing: () => boolean;
    selectedModelRouteMeta: () => ModelRouteMeta | null;
    isCrossPoolAutoEffective: () => boolean;
    splitRemoteLauncherRouteScope: (
        baseOrigin: string,
        model: string,
        routeMeta?: ModelRouteMeta | null
    ) => SplitRouteResult;

    // Remote dir modal (remote-dir.ts)
    maybePrefillSshHomeDir: () => Promise<void>;
    openRemoteDirPicker: (initialDir?: string) => Promise<string | null>;

    // Picker & model sync (picker.ts)
    renderModelHintLine: (stats: AccountStats, pooledItems: PooledModelOption[]) => void;
    syncEmptyCatShortcut: (showEmpty: boolean) => void;
    closeModelPicker: (restoreFocus?: boolean) => void;
    syncModelPickerTrigger: () => void;
    handleModelSelectionChanged: () => void;
    syncModelsForTool: (force?: boolean) => void;

    // Terminals, dirs, prefs, status, proxy, skip-permissions (terminals.ts)
    persistProjectDirToBackend: (dir: string, opts?: { recordRecent?: boolean }) => void;
    persistLauncherPrefs: (patch?: LauncherPrefsPatch) => void;
    rememberRecentDir: (dir: string, syncBackend?: boolean) => void;
    renderRecentDirs: () => void;
    setStatus: (message: string, state?: string, meta?: StatusMeta | null) => void;
    isEmbeddedTerminalSelected: () => boolean;
    hasDetectedAvailableTerminal: () => boolean;
    terminalDisplayName: (id?: string) => string;
    updatePrimaryButtonLabel: () => void;
    activeCliSpec: (tool?: ToolId) => CliInstallSpec;
    activeCliBin: (tool?: ToolId) => string;
    isActiveCliMissing: (tool?: ToolId) => boolean;
    renderCliMissingCallout: () => void;
    setTerminalDefaultProxy: (enabled: boolean) => void;
    refreshEmbeddedProxyStatus: (force?: boolean) => Promise<void>;
    resolveLaunchProxyEnabled: () => Promise<boolean>;
    updateRemoteModeUi: () => void;
    updateActionButtons: () => void;
    renderTerminalPills: () => void;
    selectTerminal: (id: string) => Promise<void>;
    loadTerminals: (
        force?: boolean,
        opts?: { silent?: boolean; announceCli?: boolean }
    ) => Promise<void>;
    syncSkipPermissionsUi: () => void;
    setSkipPermissions: (enabled: boolean, opts?: { refresh?: boolean }) => void;

    // Launch, preview & copy (launch.ts)
    buildRemoteShellCommand: (apiKey: string) => string;
    invalidatePlan: () => void;
    setCmdExpanded: (expanded: boolean) => void;
    renderActionHintAndCommandBar: () => void;
    buildPayload: () => LauncherPayload;
    currentPreviewKey: () => string;
    schedulePreview: (delay?: number, opts?: { preserveValid?: boolean }) => void;
    refreshPreview: (opts?: {
        rememberOnSuccess?: boolean;
        preserveValid?: boolean;
        force?: boolean;
    }) => Promise<void>;
    copyShellCommand: () => Promise<void>;
    launchTerminal: () => Promise<void>;
    copyCliInstallCommand: () => Promise<void>;

    // Quick-launch bridge (quick-launch.ts)
    emitQuickLaunchChange: () => void;
    clearQuickLaunchError: () => void;
    getQuickLaunchState: () => QuickLaunchState;
    prepareQuickLaunch: () => void;
    setQuickLaunchTool: (tool: QuickLaunchToolId) => void;
    setQuickLaunchProjectDir: (dir: string, opts?: { immediate?: boolean }) => void;
    pickQuickLaunchDir: () => Promise<string | null>;
    setQuickLaunchModel: (value: string) => void;
    setQuickLaunchSkipPermissions: (checked: boolean) => void;
    launchEmbeddedFromQuickLaunch: (opts?: {
        targetSlotIndex?: number | null;
    }) => Promise<QuickLaunchResult>;
    subscribeQuickLaunch: (listener: () => void) => () => void;
}

export interface LauncherContext {
    dom: LauncherDom;
    state: LauncherState;
    actions: LauncherActions;
}
