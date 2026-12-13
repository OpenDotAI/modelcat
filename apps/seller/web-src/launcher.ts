import type {
    ApiCallFn,
    ConnectionItem,
    ConnectionModel,
    LauncherCallbacks,
    NodeSnapshot,
    NotifyFn,
    QuickLaunchPickerGroup,
    QuickLaunchPickerItem,
    QuickLaunchResult,
    QuickLaunchState,
    QuickLaunchToolId,
    TerminalSessionSummary,
} from './types';
import {
    compareModelsByPriority,
    isNonChatUtilityModel,
    setActiveNonChatFilters,
    stripModelRoutePrefixes,
} from './connections/helpers';

type ToolId = 'agy' | 'codex' | 'claude';
type RouteKind = 'local' | 'pin' | 'cat_my' | 'cat_paid';
type ReadinessState = 'ready' | 'todo' | 'warn' | 'error';

interface SellerApiClient {
    <T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
}

interface ApiErrorLike {
    message?: string;
    status?: number;
    code?: string;
    egress_reason?: string;
}

interface StatusMeta {
    code?: string;
    egress_reason?: string;
}

interface RemoteDirEntry {
    name?: string;
    path?: string;
    kind?: string;
}

interface RemoteFilesListResponse {
    dir?: string;
    parent?: string | null;
    entries?: RemoteDirEntry[];
    error?: string;
}

interface LauncherRuntimeCallbacks extends LauncherCallbacks {
    openPool?: (filter?: string, addKind?: string | null) => void;
    openEmbeddedTerminal?: (session: TerminalSessionSummary) => void;
    openEgress?: () => void;
    getCatEgressUrl?: () => string;
    openCatKeySettings?: () => void;
    hasCatBuyerKey?: () => boolean;
}

interface LauncherModel extends ConnectionModel {
    wires?: string[];
    invoke_model?: string;
    online?: boolean;
    route_scope?: string;
    bare_model?: string;
    auto_model?: string;
}

interface LauncherConnection extends ConnectionItem {
    oauth?: boolean;
    source_kind?: string;
    pool_health?: { status?: string } | null;
    models?: LauncherModel[];
}

interface ClaudeApiSnapshot {
    error?: unknown;
    paused?: boolean;
    models?: unknown[];
}

interface ReferencePriceEntry {
    vendor?: string;
    input?: number;
    output?: number;
    release_date?: string;
}

interface ReferencePricesSnapshot {
    checked?: number;
    failed?: boolean;
    prices?: Record<string, ReferencePriceEntry>;
}

interface LauncherSnapshot extends NodeSnapshot {
    vm_workspace?: boolean;
    scoped_route_prefixes?: boolean;
    auto_route_prefix?: boolean;
    claude_api?: ClaudeApiSnapshot | null;
    reference_prices?: ReferencePricesSnapshot | null;
    connections?: LauncherConnection[];
}

interface TerminalEntry {
    id: string;
    name: string;
    available: boolean;
    embedded?: boolean;
}

interface EmbeddedProxyStatus {
    available?: boolean;
    ready?: boolean;
    running?: boolean;
    starting?: boolean;
    egress_reason?: string;
    tier?: string;
    region?: string;
    note?: string;
}

interface CliToolStatus {
    bin: string;
    installed: boolean;
    path?: string | null;
}

interface CliInstallSpec {
    bin: string;
    missingText: string;
    installCommand: string | null;
    showClientConnect: boolean;
}

interface AccountStats {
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

interface ModelRouteMeta {
    routeKind: RouteKind;
    scopePrefix: string;
    bareModel: string;
    autoModel?: string;
    pinned: boolean;
}

interface SplitRouteResult {
    baseUrl: string;
    model: string;
    pinned: boolean;
}

interface PooledModelAcc {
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

interface PooledModelOption {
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

interface CatModelRaw {
    value: string;
    displayName: string;
    connLabel: string;
    hasHealthy: boolean;
    releaseDate: string;
    routeMeta: ModelRouteMeta;
}

interface CatModelOption {
    value: string;
    hasHealthy: boolean;
    routeMeta: ModelRouteMeta;
    label: string;
    displayName: string;
    sourceBadge: string;
    badgeTone: 'free' | 'paid';
    searchExtra?: string;
}

interface PinnedModelRaw {
    rawName: string;
    value: string;
    legacyId: string;
    connLabel: string;
    releaseDate: string;
    routeMeta: ModelRouteMeta;
}

interface PinnedModelOption {
    value: string;
    label: string;
    displayName: string;
    sourceBadge: string;
    releaseDate?: string;
    routeMeta: ModelRouteMeta;
}

interface LauncherPickerItem {
    value: string;
    displayName: string;
    sourceBadge: string;
    badgeTone?: 'free' | 'paid';
    groupLabel: string;
    searchExtra?: string;
    isAuto?: boolean;
}

interface LauncherPickerGroup {
    label: string;
    items: LauncherPickerItem[];
}

interface ModelOptionLike {
    value: string;
    label: string;
    routeMeta?: ModelRouteMeta;
}

interface ModelGroups {
    stats: AccountStats;
    pooledItems: PooledModelOption[];
    catSelfFreeItems: CatModelOption[];
    catPaidItems: CatModelOption[];
    pinnedItems: PinnedModelOption[];
    legacyIdMap: Map<string, string>;
}

interface LauncherPrefsPatch {
    tool?: string;
    model?: string;
    last_tool?: string;
    embedded_proxy?: boolean;
}

interface LauncherPrefsPayload {
    tool?: ToolId;
    model?: string;
    last_tool?: ToolId;
    embedded_proxy?: boolean;
}

interface TerminalsResponse {
    terminals?: TerminalEntry[];
    preferred?: string;
    recent_projects?: unknown[];
    last_project_dir?: string;
    last_models?: Record<string, unknown>;
    last_tool?: string;
    embedded_proxy?: boolean | null;
    cli_tools?: Partial<Record<ToolId, CliToolStatus>>;
}

interface LauncherPayload {
    project_dir: string;
    model: string | null;
    terminal: string | null;
    extra_args: string[];
    cross_pool_auto: boolean;
}

interface PreviewPlanResponse {
    display_command?: string;
    shell_command?: string;
}

interface LocalKeyResponse {
    key?: string;
}

interface LaunchResultResponse {
    terminal?: string;
}

function asApiError(err: unknown): ApiErrorLike {
    if (err && typeof err === 'object') {
        return err as ApiErrorLike;
    }
    return { message: String(err) };
}

function errorMessage(err: unknown): string {
    const info = asApiError(err);
    return info.message || String(err);
}

function initLauncher(): void {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const section = byId('agy-launcher');
    if (!section) return;

    const rawToolSwitcher = byId('launcher-tool-switcher');
    const remoteNotice = byId('launcher-remote-notice');
    const rawProjectDirInput = byId<HTMLInputElement>('launcher-project-dir');
    const rawChooseDirBtn = byId<HTMLButtonElement>('launcher-choose-dir');
    const rawRecentDirsBox = byId('launcher-recent-dirs');
    const rawModelSelect = byId<HTMLSelectElement>('launcher-model');
    const modelField = byId('launcher-model-field');
    const modelLabel = byId<HTMLLabelElement>('launcher-model-label')
        || modelField?.querySelector<HTMLLabelElement>('label[for="launcher-model"], label[for="launcher-model-trigger"]')
        || null;
    const modelPickerWrap = byId('launcher-model-picker');
    const modelPickerTrigger = byId<HTMLButtonElement>('launcher-model-trigger');
    const modelPickerTriggerName = byId('launcher-model-trigger-name');
    const modelPickerTriggerSource = byId('launcher-model-trigger-source');
    const modelPickerPanel = byId('launcher-model-panel');
    const modelPickerSearch = byId<HTMLInputElement>('launcher-model-search');
    const modelPickerResults = byId('launcher-model-results');
    const rawModelHint = byId('launcher-model-hint');
    const rawEmptyCta = byId('launcher-empty-cta');
    const rawEmptyText = byId('launcher-empty-text');
    const rawEmptyBtn = byId<HTMLButtonElement>('launcher-empty-btn');
    const emptyCatBtn = byId<HTMLButtonElement>('launcher-empty-cat-btn');
    const cliMissingBox = byId('launcher-cli-missing');
    const cliMissingText = byId('launcher-cli-missing-text');
    const cliInstallBtn = byId<HTMLButtonElement>('launcher-cli-install-btn');
    const cliRecheckBtn = byId<HTMLButtonElement>('launcher-cli-recheck-btn');
    const cliConnectBtn = byId<HTMLButtonElement>('launcher-cli-connect-btn');
    const terminalField = byId('launcher-terminal-field');
    const terminalSelect = byId<HTMLSelectElement>('launcher-terminal-select');
    const rawRefreshTerminalsBtn = byId<HTMLButtonElement>('launcher-refresh-terminals');
    const embeddedProxyBox = byId<HTMLLabelElement>('launcher-embedded-proxy-box');
    const embeddedProxyToggle = byId<HTMLInputElement>('launcher-embedded-proxy');
    const embeddedProxyBadge = byId('launcher-embedded-proxy-badge');
    const readinessStrip = byId('launcher-readiness');
    const readinessErrorEl = byId('launcher-readiness-error');
    const readinessAccountBtn = byId<HTMLButtonElement>('readiness-account');
    const readinessAccountValue = byId('readiness-account-value');
    const readinessDirBtn = byId<HTMLButtonElement>('readiness-dir');
    const readinessDirValue = byId('readiness-dir-value');
    const readinessTerminalBtn = byId<HTMLButtonElement>('readiness-terminal');
    const readinessTerminalValue = byId('readiness-terminal-value');
    const readinessConn1 = byId('readiness-conn-1');
    const readinessConn2 = byId('readiness-conn-2');
    const cmdStrip = byId('launcher-cmd-strip');
    const cmdBar = byId('launcher-cmd-bar');
    const rawPreviewCode = byId('launcher-preview-code');
    const inlineCopyBtn = byId<HTMLButtonElement>('launcher-inline-copy');
    const expandBtn = byId<HTMLButtonElement>('launcher-cmd-expand');
    const rawLaunchBtn = byId<HTMLButtonElement>('launcher-launch-btn');
    const rawCopyBtn = byId<HTMLButtonElement>('launcher-copy-btn');
    const rawStatusEl = byId('launcher-status');

    if (
        !rawToolSwitcher
        || !rawProjectDirInput
        || !rawChooseDirBtn
        || !rawRecentDirsBox
        || !rawModelSelect
        || !rawModelHint
        || !rawEmptyCta
        || !rawEmptyText
        || !rawEmptyBtn
        || !rawRefreshTerminalsBtn
        || !rawPreviewCode
        || !rawLaunchBtn
        || !rawCopyBtn
        || !rawStatusEl
    ) {
        return;
    }

    const toolSwitcher: HTMLElement = rawToolSwitcher;
    const projectDirInput: HTMLInputElement = rawProjectDirInput;
    const chooseDirBtn: HTMLButtonElement = rawChooseDirBtn;
    const recentDirsBox: HTMLElement = rawRecentDirsBox;
    const modelSelect: HTMLSelectElement = rawModelSelect;
    const modelHint: HTMLElement = rawModelHint;
    const emptyCta: HTMLElement = rawEmptyCta;
    const emptyText: HTMLElement = rawEmptyText;
    const emptyBtn: HTMLButtonElement = rawEmptyBtn;
    const refreshTerminalsBtn: HTMLButtonElement = rawRefreshTerminalsBtn;
    const previewCode: HTMLElement = rawPreviewCode;
    const launchBtn: HTMLButtonElement = rawLaunchBtn;
    const copyBtn: HTMLButtonElement = rawCopyBtn;
    const statusEl: HTMLElement = rawStatusEl;

    const remoteDirDialog = byId<HTMLDialogElement>('remote-dir-picker');
    const remoteDirCloseBtn = byId<HTMLButtonElement>('remote-dir-close');
    const remoteDirUpBtn = byId<HTMLButtonElement>('remote-dir-up');
    const remoteDirCurrentEl = byId<HTMLElement>('remote-dir-current');
    const remoteDirHomeChip = byId<HTMLButtonElement>('remote-dir-home-chip');
    const remoteDirVolumesChip = byId<HTMLButtonElement>('remote-dir-volumes-chip');
    const remoteDirFilterInput = byId<HTMLInputElement>('remote-dir-filter');
    const remoteDirErrorEl = byId<HTMLElement>('remote-dir-error');
    const remoteDirListEl = byId<HTMLElement>('remote-dir-list');
    const remoteDirCountEl = byId<HTMLElement>('remote-dir-count');
    const remoteDirCancelBtn = byId<HTMLButtonElement>('remote-dir-cancel');
    const remoteDirConfirmBtn = byId<HTMLButtonElement>('remote-dir-confirm');

    const STORAGE_TOOL_KEY = 'modelcat.launcher.tool';
    const STORAGE_DIR_KEY = 'modelcat.launcher.projectDir';
    const STORAGE_RECENT_KEY = 'modelcat.launcher.recentDirs';
    const STORAGE_MODEL_PREFIX = 'modelcat.launcher.model.';
    const STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
    const AUTO_MODEL_SENTINEL = '__auto__';
    const EMBEDDED_TERMINAL_ID = 'embedded';
    const EMBEDDED_TERMINAL_ENTRY: TerminalEntry = {
        id: EMBEDDED_TERMINAL_ID,
        name: '内置终端',
        available: true,
        embedded: true,
    };
    const VALID_TOOLS: readonly ToolId[] = ['agy', 'codex', 'claude'];
    const CLI_TOOL_SPECS: Readonly<Record<ToolId, CliInstallSpec>> = {
        agy: {
            bin: 'agy',
            missingText: '本机未检测到 agy 命令，请先安装 Antigravity CLI 或改用其他客户端接入',
            installCommand: null,
            showClientConnect: true,
        },
        codex: {
            bin: 'codex',
            missingText: '本机未检测到 codex 命令',
            installCommand: 'npm i -g @openai/codex',
            showClientConnect: false,
        },
        claude: {
            bin: 'claude',
            missingText: '本机未检测到 claude 命令',
            installCommand: 'npm i -g @anthropic-ai/claude-code',
            showClientConnect: false,
        },
    };

    function normalizeToolId(raw: unknown): ToolId | '' {
        const clean = String(raw || '').trim().toLowerCase();
        if (clean === 'claude_code') return 'claude';
        return (VALID_TOOLS as readonly string[]).includes(clean) ? (clean as ToolId) : '';
    }

    let api: SellerApiClient | null = null;
    let notify: NotifyFn = () => {};
    let callbacks: LauncherRuntimeCallbacks = {};
    let latestSnapshot: LauncherSnapshot | null = null;
    let hostTargetMode = '';

    const storedTool = normalizeToolId(readStorage(STORAGE_TOOL_KEY));
    let activeTool: ToolId = storedTool || 'agy';
    let userPickedTool = Boolean(storedTool);
    let userInteractedTool = false;
    const userPickedModelTools = new Set<ToolId>();
    let userToggledEmbeddedProxy = false;
    const rememberedModels: Partial<Record<ToolId, string>> = {};
    for (const t of VALID_TOOLS) {
        const localSaved = readStorage(STORAGE_MODEL_PREFIX + t);
        if (localSaved) rememberedModels[t] = localSaved;
    }
    const storedEmbeddedProxyRaw = readStorage(STORAGE_EMBEDDED_PROXY_KEY);
    let rememberedEmbeddedProxy: boolean | null = storedEmbeddedProxyRaw === 'true'
        ? true
        : (storedEmbeddedProxyRaw === 'false' ? false : null);
    let smartDefaultApplied = false;
    let terminals: TerminalEntry[] = [EMBEDDED_TERMINAL_ENTRY];
    let selectedTerminal = EMBEDDED_TERMINAL_ID;
    let terminalsLoaded = false;
    let terminalsError = '';
    let loadingTerminals = false;
    let launcherPrewarmed = false;
    let cliTools: Partial<Record<ToolId, CliToolStatus>> = {};
    let cliInstallCopyTimer = 0;
    let embeddedProxyStatus: EmbeddedProxyStatus | null = null;
    let embeddedProxyInFlight: Promise<void> | null = null;
    let lastRecentDirsSignature = '';
    let lastLaunchBtnText = '';
    let modelSignature = '';
    let previewTimer = 0;
    let previewController: AbortController | null = null;
    let previewLoading = false;
    let previewError = '';
    let previewErrorIsDir = false;
    let lastValidPlan = false;
    let lastPreviewPayloadKey = '';
    let inFlightPreviewPayloadKey = '';
    let hasUsableAccount = false;
    let hasAnyToolAccount = false;
    let allowEmptyAutoModel = true;
    let stalePaidFallback = false;
    let latestAccountStats: AccountStats = {
        total: 0,
        enabled: 0,
        disabled: 0,
        healthy: 0,
        cooling: 0,
        authFailed: 0,
        issues: 0,
        oauthCount: 0,
        apiCount: 0,
        officialApiCount: 0,
        customApiCount: 0,
        oauthTotalCount: 0,
        apiTotalCount: 0,
        catTotalCount: 0,
        catCount: 0,
        catSelfFreeCount: 0,
        catPaidCount: 0,
        hasDirect: false,
    };
    let latestPooledItems: PooledModelOption[] = [];
    let pickerAutoItem: LauncherPickerItem | null = null;
    let pickerGroups: LauncherPickerGroup[] = [];
    let pickerItemsByValue = new Map<string, LauncherPickerItem>();
    let modelPickerActiveIndex = -1;
    let cmdExpanded = false;
    let launching = false;
    let copying = false;
    let statusTimer = 0;
    let copyTimer = 0;
    let quickLaunchError = '';
    let quickLaunchErrorCode = '';
    let quickLaunchErrorEgressReason = '';
    const quickLaunchListeners = new Set<() => void>();

    function emitQuickLaunchChange(): void {
        if (quickLaunchListeners.size === 0) return;
        for (const listener of [...quickLaunchListeners]) {
            try {
                listener();
            } catch {
                // Keep other subscribers resilient
            }
        }
    }

    function clearQuickLaunchError(): void {
        quickLaunchError = '';
        quickLaunchErrorCode = '';
        quickLaunchErrorEgressReason = '';
    }

    const isCatConn = (conn: LauncherConnection | null | undefined): boolean =>
        conn?.protocol === 'cat_platform';
    const isOAuthConn = (conn: LauncherConnection | null | undefined): boolean => Boolean(
        conn?.oauth
        || conn?.protocol === 'antigravity'
        || conn?.source_kind === 'oauth_codex'
        || conn?.source_kind === 'oauth_antigravity'
        || conn?.source_kind === 'oauth_claude'
    );
    const isOfficialApiConn = (conn: LauncherConnection | null | undefined): boolean => !isOAuthConn(conn) && (
        conn?.source_kind === 'openai_api'
        || conn?.source_kind === 'anthropic_api'
        || conn?.source_kind === 'gemini_api'
    );

    function isDirectToolConn(conn: LauncherConnection | null | undefined, tool: ToolId): boolean {
        if (!conn || isCatConn(conn)) return false;
        if (tool === 'agy') {
            return conn.protocol === 'antigravity' || conn.protocol === 'gemini_api_key';
        }
        if (tool === 'codex') {
            return conn.source_kind === 'oauth_codex' || conn.protocol === 'responses';
        }
        if (tool === 'claude') {
            return conn.source_kind === 'oauth_claude' || conn.protocol === 'messages';
        }
        return false;
    }

    function catModelMatchesTool(model: LauncherModel | null | undefined, tool: ToolId): boolean {
        const wires = Array.isArray(model?.wires)
            ? model.wires.map(w => String(w || '').toLowerCase()).filter(Boolean)
            : (model?.wire ? [String(model.wire).toLowerCase()] : []);
        const expectedWire = tool === 'agy' ? 'gemini' : (tool === 'codex' ? 'responses' : 'messages');
        if (wires.length > 0) return wires.includes(expectedWire);
        const raw = String(model?.name || model?.invoke_model || '').toLowerCase();
        if (!raw) return false;
        if (tool === 'agy') return raw.includes('gemini');
        if (tool === 'codex') return /(^|\/)(gpt-|codex|o[134](-|$))/.test(raw);
        if (tool === 'claude') return raw.includes('claude');
        return false;
    }

    function isCatModelUsable(model: LauncherModel | null | undefined): boolean {
        return model?.available !== false && model?.online !== false;
    }

    function isCatSelfFree(model: LauncherModel | null | undefined): boolean {
        if (model?.source != null && String(model.source).trim() !== '') {
            return model.source === 'self_free';
        }
        return String(model?.invoke_model || model?.name || '').startsWith('my/');
    }

    function getClaudeApiInfo(snapshot: LauncherSnapshot | null): { exists: boolean; active: boolean; models: string[] } {
        const raw = snapshot?.claude_api;
        const models = (raw && !raw.error && Array.isArray(raw.models))
            ? raw.models.map(m => String(m || '').trim()).filter(Boolean)
            : [];
        return {
            exists: models.length > 0,
            active: models.length > 0 && !raw?.paused,
            models,
        };
    }

    function isAllAuthFailed(): boolean {
        return hasUsableAccount
            && latestAccountStats.healthy === 0
            && latestAccountStats.cooling === 0
            && latestAccountStats.authFailed > 0;
    }

    function isAccountReady(): boolean {
        return hasUsableAccount && !isAllAuthFailed();
    }

    function isModelSelectionMissing(): boolean {
        if (!hasUsableAccount) return false;
        if (modelSelect.value.trim()) return false;
        return !allowEmptyAutoModel || !latestAccountStats.hasDirect || stalePaidFallback;
    }

    const isSshHostParam = new URLSearchParams(location.search).get('ssh') === '1';

    function isSshHost(): boolean {
        return isSshHostParam || hostTargetMode === 'ssh_host';
    }

    function canPickProjectDir(): boolean {
        if (isSshHost()) return true;
        return !isRemoteTarget() && Boolean(window.modelcatNavigation?.canPickProjectDir?.());
    }

    let remotePickerResolve: ((dir: string | null) => void) | null = null;
    let remotePickerAbort: AbortController | null = null;
    let remotePickerCurrentDir = '';
    let remotePickerParentDir: string | null = null;
    let remotePickerEntries: Array<{ name: string; path: string }> = [];
    let remotePickerLoading = false;
    let remoteHomeDir = '';
    let remoteVolumesProbed = false;
    let remoteVolumesAvailable = false;
    let sshHomePrefillAttempted = false;

    function createRemoteFolderIcon(): SVGSVGElement {
        const ns = 'http://www.w3.org/2000/svg';
        const svg = document.createElementNS(ns, 'svg');
        svg.setAttribute('viewBox', '0 0 16 16');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('class', 'remote-dir-item-icon');
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', 'M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.85c.35 0 .68.15.92.41l.76.84c.24.26.57.41.92.41h3.55a1.25 1.25 0 0 1 1.25 1.25v5.84A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z');
        path.setAttribute('stroke', 'currentColor');
        path.setAttribute('stroke-width', '1.3');
        path.setAttribute('stroke-linejoin', 'round');
        svg.append(path);
        return svg;
    }

    function setRemoteDirError(message: string): void {
        if (!remoteDirErrorEl) return;
        const clean = message.trim();
        remoteDirErrorEl.textContent = clean;
        remoteDirErrorEl.hidden = !clean;
    }

    function updateRemoteDirChrome(): void {
        if (remoteDirCurrentEl) {
            const label = remotePickerCurrentDir || '—';
            remoteDirCurrentEl.textContent = label;
            remoteDirCurrentEl.title = remotePickerCurrentDir || '';
        }
        if (remoteDirUpBtn) {
            remoteDirUpBtn.disabled = remotePickerLoading || !remotePickerParentDir;
        }
        if (remoteDirConfirmBtn) {
            remoteDirConfirmBtn.disabled = remotePickerLoading || !remotePickerCurrentDir;
        }
        if (remoteDirHomeChip) {
            const atHome = Boolean(remoteHomeDir) && remotePickerCurrentDir === remoteHomeDir;
            remoteDirHomeChip.setAttribute('aria-pressed', String(atHome));
            remoteDirHomeChip.disabled = remotePickerLoading;
        }
        if (remoteDirVolumesChip) {
            remoteDirVolumesChip.hidden = !remoteVolumesAvailable;
            const atVolumes = remotePickerCurrentDir === '/Volumes';
            remoteDirVolumesChip.setAttribute('aria-pressed', String(atVolumes));
            remoteDirVolumesChip.disabled = remotePickerLoading;
        }
    }

    function renderRemoteDirList(): void {
        updateRemoteDirChrome();
        if (!remoteDirListEl) return;
        remoteDirListEl.replaceChildren();
        if (remotePickerLoading) {
            const empty = document.createElement('div');
            empty.className = 'remote-dir-empty';
            empty.textContent = '正在读取远端目录…';
            remoteDirListEl.append(empty);
            if (remoteDirCountEl) remoteDirCountEl.textContent = '';
            return;
        }
        const query = (remoteDirFilterInput?.value || '').trim().toLowerCase();
        const filtered = query
            ? remotePickerEntries.filter(entry => entry.name.toLowerCase().includes(query))
            : remotePickerEntries;
        if (remoteDirCountEl) {
            if (!remotePickerEntries.length) {
                remoteDirCountEl.textContent = '0 个子目录';
            } else if (query) {
                remoteDirCountEl.textContent = `匹配 ${filtered.length} / ${remotePickerEntries.length} 个子目录`;
            } else {
                remoteDirCountEl.textContent = `${remotePickerEntries.length} 个子目录`;
            }
        }
        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'remote-dir-empty';
            empty.textContent = query ? '没有匹配的文件夹' : '当前目录下没有子文件夹';
            remoteDirListEl.append(empty);
            return;
        }
        const frag = document.createDocumentFragment();
        for (const entry of filtered) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'remote-dir-item';
            item.setAttribute('role', 'option');
            item.dataset.path = entry.path;
            item.title = entry.path;

            const main = document.createElement('span');
            main.className = 'remote-dir-item-main';
            const nameEl = document.createElement('span');
            nameEl.className = 'remote-dir-item-name';
            nameEl.textContent = entry.name;
            main.append(createRemoteFolderIcon(), nameEl);

            const chevron = document.createElement('span');
            chevron.className = 'remote-dir-item-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            chevron.textContent = '›';

            item.append(main, chevron);
            item.addEventListener('click', () => {
                void loadRemoteDir(entry.path, { fallbackHome: false });
            });
            frag.append(item);
        }
        remoteDirListEl.append(frag);
    }

    async function probeRemoteVolumesOnce(): Promise<void> {
        if (!api || remoteVolumesProbed) return;
        remoteVolumesProbed = true;
        try {
            const qs = new URLSearchParams({ dir: '/Volumes', limit: '1' });
            const res = await api<RemoteFilesListResponse>(`/api/terminal/files?${qs.toString()}`);
            if (res && typeof res.dir === 'string' && res.dir.trim()) {
                remoteVolumesAvailable = true;
                updateRemoteDirChrome();
            }
        } catch {
            remoteVolumesAvailable = false;
        }
    }

    async function maybePrefillSshHomeDir(): Promise<void> {
        if (!isSshHost() || sshHomePrefillAttempted || !api || projectDirInput.value.trim()) return;
        sshHomePrefillAttempted = true;
        try {
            const res = await api<RemoteFilesListResponse>('/api/terminal/files?limit=1');
            const home = typeof res?.dir === 'string' ? normalizeDirForStorage(res.dir) : '';
            if (!home) return;
            remoteHomeDir = home;
            if (!projectDirInput.value.trim()) {
                projectDirInput.value = home;
                writeStorage(STORAGE_DIR_KEY, home);
                renderRecentDirs();
                emitQuickLaunchChange();
                void refreshPreview();
            }
        } catch {
            // Leave empty if remote home probe fails; user can still click 选择目录 or type path.
        }
    }

    async function loadRemoteDir(dirPath: string, opts: { fallbackHome?: boolean } = {}): Promise<void> {
        if (!api) return;
        if (remotePickerAbort) {
            remotePickerAbort.abort();
            remotePickerAbort = null;
        }
        const controller = new AbortController();
        remotePickerAbort = controller;
        remotePickerLoading = true;
        setRemoteDirError('');
        renderRemoteDirList();

        try {
            const qs = new URLSearchParams({ limit: '500' });
            const trimmed = dirPath.trim();
            if (trimmed) qs.set('dir', trimmed);
            const data = await api<RemoteFilesListResponse>(
                `/api/terminal/files?${qs.toString()}`,
                undefined,
                controller.signal
            );
            if (controller.signal.aborted || remotePickerAbort !== controller) return;
            const resolvedDir = typeof data?.dir === 'string' ? normalizeDirForStorage(data.dir) : normalizeDirForStorage(trimmed);
            remotePickerCurrentDir = resolvedDir;
            if (!trimmed && resolvedDir) {
                remoteHomeDir = resolvedDir;
            }
            remotePickerParentDir = typeof data?.parent === 'string' && data.parent.trim()
                ? normalizeDirForStorage(data.parent)
                : null;
            const rawEntries = Array.isArray(data?.entries) ? data.entries : [];
            remotePickerEntries = rawEntries
                .filter((e): e is { name: string; path: string; kind: string } =>
                    e != null
                    && e.kind === 'dir'
                    && typeof e.name === 'string'
                    && e.name.trim().length > 0
                    && typeof e.path === 'string'
                    && e.path.trim().length > 0
                )
                .map(e => ({ name: e.name, path: normalizeDirForStorage(e.path) }))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            if (remoteDirFilterInput) remoteDirFilterInput.value = '';
            remotePickerLoading = false;
            renderRemoteDirList();
        } catch (error: unknown) {
            if (controller.signal.aborted || remotePickerAbort !== controller) return;
            if (opts.fallbackHome && dirPath.trim()) {
                remotePickerAbort = null;
                remotePickerLoading = false;
                await loadRemoteDir('', { fallbackHome: false });
                return;
            }
            remotePickerLoading = false;
            setRemoteDirError('无法读取远端目录：' + errorMessage(error));
            renderRemoteDirList();
        } finally {
            if (remotePickerAbort === controller) {
                remotePickerAbort = null;
            }
        }
    }

    function finishRemoteDirPicker(result: string | null): void {
        if (remotePickerAbort) {
            remotePickerAbort.abort();
            remotePickerAbort = null;
        }
        remotePickerLoading = false;
        const resolve = remotePickerResolve;
        remotePickerResolve = null;
        if (remoteDirDialog?.open) {
            remoteDirDialog.close();
        }
        resolve?.(result);
    }

    function openRemoteDirPicker(initialDir?: string): Promise<string | null> {
        if (!remoteDirDialog || !api) {
            return Promise.resolve(null);
        }
        if (remotePickerResolve) {
            finishRemoteDirPicker(null);
        }
        remotePickerCurrentDir = '';
        remotePickerParentDir = null;
        remotePickerEntries = [];
        if (remoteDirFilterInput) remoteDirFilterInput.value = '';
        setRemoteDirError('');
        if (!remoteDirDialog.open) {
            if (typeof remoteDirDialog.showModal === 'function') {
                remoteDirDialog.showModal();
            } else {
                remoteDirDialog.setAttribute('open', '');
            }
        }
        void probeRemoteVolumesOnce();
        void loadRemoteDir(initialDir || '', { fallbackHome: true });
        return new Promise<string | null>(resolve => {
            remotePickerResolve = resolve;
        });
    }

    remoteDirCloseBtn?.addEventListener('click', () => finishRemoteDirPicker(null));
    remoteDirCancelBtn?.addEventListener('click', () => finishRemoteDirPicker(null));
    remoteDirConfirmBtn?.addEventListener('click', () => {
        if (!remotePickerCurrentDir || remotePickerLoading) return;
        finishRemoteDirPicker(remotePickerCurrentDir);
    });
    remoteDirUpBtn?.addEventListener('click', () => {
        if (!remotePickerParentDir || remotePickerLoading) return;
        void loadRemoteDir(remotePickerParentDir, { fallbackHome: false });
    });
    remoteDirHomeChip?.addEventListener('click', () => {
        if (remotePickerLoading) return;
        void loadRemoteDir('', { fallbackHome: false });
    });
    remoteDirVolumesChip?.addEventListener('click', () => {
        if (remotePickerLoading) return;
        void loadRemoteDir('/Volumes', { fallbackHome: false });
    });
    remoteDirFilterInput?.addEventListener('input', () => {
        renderRemoteDirList();
    });
    remoteDirDialog?.addEventListener('click', (event: MouseEvent) => {
        if (event.target === remoteDirDialog) {
            finishRemoteDirPicker(null);
        }
    });
    remoteDirDialog?.addEventListener('cancel', (event: Event) => {
        event.preventDefault();
        finishRemoteDirPicker(null);
    });
    remoteDirDialog?.addEventListener('close', () => {
        if (remotePickerResolve) {
            finishRemoteDirPicker(null);
        }
    });

    function isRemoteTarget(): boolean {
        if (isSshHost()) return false;
        if (hostTargetMode === 'remote_vps' || hostTargetMode === 'legacy_vm') return true;
        if (latestSnapshot?.vm_workspace === true) return true;
        const host = location.hostname;
        if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return true;
        return false;
    }

    function toolLabel(tool: ToolId = activeTool): string {
        if (tool === 'codex') return 'Codex';
        if (tool === 'claude') return 'Claude Code';
        return 'Antigravity';
    }

    function endpointBase(tool: ToolId = activeTool): string {
        if (tool === 'codex') return '/api/launcher/codex';
        if (tool === 'claude') return '/api/launcher/claude';
        return '/api/launcher/agy';
    }

    function openModelConfig(forAdd = false): void {
        if (forAdd) {
            callbacks.openPool?.('all', 'picker');
            return;
        }
        let filter = 'all';
        if (activeTool === 'codex') {
            const oauthOnly = latestAccountStats.enabled > 0
                ? (latestAccountStats.oauthCount > 0 && latestAccountStats.apiCount === 0 && latestAccountStats.catCount === 0)
                : (latestAccountStats.oauthTotalCount > 0 && latestAccountStats.apiTotalCount === 0 && latestAccountStats.catTotalCount === 0);
            filter = oauthOnly ? 'subscription' : 'all';
        } else if (activeTool === 'agy') {
            const directOnly = latestAccountStats.enabled > 0
                ? (latestAccountStats.hasDirect && latestAccountStats.catCount === 0)
                : (latestAccountStats.hasDirect && latestAccountStats.catTotalCount === 0);
            filter = directOnly ? 'subscription' : 'all';
        }
        callbacks.openPool?.(filter, null);
    }

    function readStorage(key: string): string {
        try { return localStorage.getItem(key) || ''; } catch { return ''; }
    }

    function writeStorage(key: string, value: string): void {
        try {
            if (value) localStorage.setItem(key, value);
            else localStorage.removeItem(key);
        } catch { /* Storage unavailable */ }
    }

    function normalizeDirForStorage(raw: unknown): string {
        const clean = String(raw || '').trim();
        if (!clean) return '';
        if (clean === '/') return '/';
        const stripped = clean.replace(/\/+$/, '');
        return stripped || '/';
    }

    function readRecentDirs(limit = 4): string[] {
        try {
            const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_RECENT_KEY) || '[]');
            if (!Array.isArray(parsed)) return [];
            const seen = new Set<string>();
            const out: string[] = [];
            const maxItems = Math.max(1, limit);
            for (const item of parsed) {
                if (typeof item !== 'string') continue;
                const norm = normalizeDirForStorage(item);
                if (!norm || seen.has(norm)) continue;
                seen.add(norm);
                out.push(norm);
                if (out.length >= maxItems) break;
            }
            return out;
        } catch {
            return [];
        }
    }

    let persistDirTimer: number | undefined;

    function persistProjectDirToBackend(dir: string, { recordRecent = false }: { recordRecent?: boolean } = {}): void {
        const clean = normalizeDirForStorage(dir);
        writeStorage(STORAGE_DIR_KEY, clean);
        if (!api || isRemoteTarget()) return;
        window.clearTimeout(persistDirTimer);
        persistDirTimer = window.setTimeout(() => {
            if (!api) return;
            void api('/api/launcher/project-dir', {
                project_dir: clean,
                record_recent: Boolean(recordRecent),
            }).catch(() => {});
        }, 120);
    }

    function persistLauncherPrefs(patch: LauncherPrefsPatch = {}): void {
        const payload: LauncherPrefsPayload = {};
        if (patch.tool) {
            const normTool = normalizeToolId(patch.tool);
            if (normTool && typeof patch.model === 'string') {
                const cleanModel = patch.model.trim();
                rememberedModels[normTool] = cleanModel;
                writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
                payload.tool = normTool;
                payload.model = cleanModel;
            }
        }
        if (patch.last_tool) {
            const normLast = normalizeToolId(patch.last_tool);
            if (normLast) {
                writeStorage(STORAGE_TOOL_KEY, normLast);
                payload.last_tool = normLast;
            }
        }
        if (typeof patch.embedded_proxy === 'boolean') {
            rememberedEmbeddedProxy = patch.embedded_proxy;
            writeStorage(STORAGE_EMBEDDED_PROXY_KEY, patch.embedded_proxy ? 'true' : 'false');
            payload.embedded_proxy = patch.embedded_proxy;
        }
        if (!api || isRemoteTarget() || Object.keys(payload).length === 0) return;
        void api('/api/launcher/preferences', payload).catch(() => {});
    }

    function rememberRecentDir(dir: string, syncBackend = true): void {
        const clean = normalizeDirForStorage(dir);
        if (!clean) return;
        const list = [clean, ...readRecentDirs().filter(item => normalizeDirForStorage(item) !== clean)].slice(0, 6);
        writeStorage(STORAGE_RECENT_KEY, JSON.stringify(list));
        writeStorage(STORAGE_DIR_KEY, clean);
        renderRecentDirs();
        if (syncBackend) persistProjectDirToBackend(clean, { recordRecent: true });
    }

    function pathBasename(dir: string): string {
        const trimmed = dir.replace(/\/+$/, '');
        if (!trimmed) return '/';
        const parts = trimmed.split('/');
        return parts[parts.length - 1] || trimmed;
    }

    function shellQuote(arg: unknown): string {
        return "'" + String(arg).replace(/'/g, "'\\''") + "'";
    }

    function tomlEscapeBasic(value: unknown): string {
        return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    }

    function isPinnedClaudeModel(model: string): boolean {
        return model.startsWith('connection/')
            || model.startsWith('cat/')
            || model.startsWith('my/')
            || model.startsWith('pin/');
    }

    function isValidScopeSegment(seg: string): boolean {
        return Boolean(seg)
            && seg.length <= 128
            && seg !== '.'
            && seg !== '..'
            && !seg.includes('..')
            && /^[A-Za-z0-9._-]+$/.test(seg);
    }

    function isValidCatScopeSlug(seg: string): boolean {
        return isValidScopeSegment(seg)
            && !['my', 'cat', 'pin', 'pool', 'connection', 'models', 'v1', 'v1beta', 'r'].includes(seg);
    }

    function isValidRouteScopePrefix(prefix: string): boolean {
        const clean = String(prefix || '').trim();
        if (clean === '/r/my' || clean === '/r/cat') return true;
        if (clean.startsWith('/r/pin/')) {
            const slug = clean.slice('/r/pin/'.length);
            return !slug.includes('/') && isValidScopeSegment(slug);
        }
        if (clean.startsWith('/r/cat/')) {
            const rest = clean.slice('/r/cat/'.length);
            if (rest.endsWith('/my')) {
                const slug = rest.slice(0, -3);
                return !slug.includes('/') && isValidCatScopeSlug(slug);
            }
            return !rest.includes('/') && isValidCatScopeSlug(rest);
        }
        return false;
    }

    function isValidBareModel(bare: string): boolean {
        const clean = String(bare || '').trim();
        return Boolean(clean)
            && clean !== '.'
            && clean !== '..'
            && !clean.startsWith('/')
            && !clean.split('/').some(seg => !seg || seg === '.' || seg === '..');
    }

    function resolveModelOptionRoute(
        kind: RouteKind,
        cliModel: string,
        modelObj: LauncherModel | null = null
    ): ModelRouteMeta {
        const value = String(cliModel || '').trim();
        if (kind === 'local') {
            return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
        }

        const serverScope = String(modelObj?.route_scope || '').trim();
        const serverBare = String(modelObj?.bare_model || '').trim();
        const serverAuto = String(modelObj?.auto_model || '').trim();
        if (serverScope && serverBare && isValidRouteScopePrefix(serverScope) && isValidBareModel(serverBare)) {
            return {
                routeKind: kind,
                scopePrefix: serverScope,
                bareModel: serverBare,
                autoModel: serverAuto && isValidBareModel(serverAuto) ? serverAuto : undefined,
                pinned: true,
            };
        }

        if (kind === 'pin') {
            if (value.startsWith('pin/')) {
                const rest = value.slice(4);
                const slash = rest.indexOf('/');
                if (slash > 0) {
                    const slug = rest.slice(0, slash);
                    const bare = rest.slice(slash + 1);
                    if (isValidScopeSegment(slug) && isValidBareModel(bare)) {
                        return { routeKind: 'pin', scopePrefix: '/r/pin/' + slug, bareModel: bare, pinned: true };
                    }
                }
            }
            return { routeKind: 'pin', scopePrefix: '', bareModel: value, pinned: true };
        }

        if (kind === 'cat_my') {
            if (value.startsWith('my/')) {
                const bare = value.slice(3);
                if (isValidBareModel(bare)) {
                    return { routeKind: 'cat_my', scopePrefix: '/r/my', bareModel: bare, pinned: true };
                }
            } else if (value.startsWith('cat/')) {
                const rest = value.slice(4);
                const marker = rest.indexOf('/my/');
                if (marker > 0) {
                    const slug = rest.slice(0, marker);
                    const bare = rest.slice(marker + 4);
                    if (isValidCatScopeSlug(slug) && isValidBareModel(bare)) {
                        return { routeKind: 'cat_my', scopePrefix: '/r/cat/' + slug + '/my', bareModel: bare, pinned: true };
                    }
                }
            }
            return { routeKind: 'cat_my', scopePrefix: '', bareModel: value, pinned: true };
        }

        if (kind === 'cat_paid') {
            const expectedBare = String(modelObj?.invoke_model || modelObj?.name || '')
                .trim()
                .replace(/^models\//, '');
            if (value.startsWith('cat/')) {
                if (expectedBare && value === 'cat/' + expectedBare && isValidBareModel(expectedBare)) {
                    return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: expectedBare, pinned: true };
                }
                if (expectedBare && value.endsWith('/' + expectedBare)) {
                    const slug = value.slice(4, value.length - expectedBare.length - 1);
                    if (!slug.includes('/') && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
                        return { routeKind: 'cat_paid', scopePrefix: '/r/cat/' + slug, bareModel: expectedBare, pinned: true };
                    }
                }
                const rest = value.slice(4);
                const slash = rest.indexOf('/');
                if (expectedBare && slash > 0) {
                    const slug = rest.slice(0, slash);
                    const afterSlug = rest.slice(slash + 1);
                    if (
                        isValidCatScopeSlug(slug)
                        && afterSlug.startsWith(expectedBare + '-')
                        && isValidBareModel(afterSlug)
                    ) {
                        return {
                            routeKind: 'cat_paid',
                            scopePrefix: '/r/cat/' + slug,
                            bareModel: afterSlug,
                            autoModel: isValidBareModel(expectedBare) ? expectedBare : undefined,
                            pinned: true,
                        };
                    }
                }
                if (isValidBareModel(rest)) {
                    return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: rest, pinned: true };
                }
            }
            return { routeKind: 'cat_paid', scopePrefix: '', bareModel: value, pinned: true };
        }

        return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
    }

    function isCrossPoolAutoEffective(): boolean {
        if (!hasUsableAccount) {
            return false;
        }
        const raw = String(modelSelect.value || '').trim();
        if (raw.startsWith('connection/') || raw.startsWith('pool/')) {
            return false;
        }
        const meta = selectedModelRouteMeta();
        if (meta && meta.routeKind === 'pin') {
            return false;
        }
        if (meta && meta.routeKind === 'local' && isPinnedClaudeModel(meta.bareModel || raw)) {
            return false;
        }
        return true;
    }

    function splitRemoteLauncherRouteScope(
        baseOrigin: string,
        model: string,
        routeMeta: ModelRouteMeta | null = null
    ): SplitRouteResult {
        const cleanOrigin = String(baseOrigin || '').replace(/\/+$/, '');
        const trimmed = String(model || '').trim();
        const fallbackPinned = routeMeta && typeof routeMeta === 'object'
            ? Boolean(routeMeta.pinned)
            : isPinnedClaudeModel(trimmed);
        if (!cleanOrigin || latestSnapshot?.scoped_route_prefixes !== true) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        const hasReservedScopedPrefix = (v: string): boolean =>
            isPinnedClaudeModel(v) || v.startsWith('pool/') || v.startsWith('connection/');
        if (isCrossPoolAutoEffective() && latestSnapshot?.auto_route_prefix === true) {
            if (!trimmed) {
                return { baseUrl: cleanOrigin + '/r/auto', model: '', pinned: false };
            }
            if (trimmed.startsWith('connection/') || trimmed.startsWith('pool/')) {
                return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
            }
            if (routeMeta && typeof routeMeta === 'object') {
                const bare = String(routeMeta.autoModel || routeMeta.bareModel || trimmed).trim();
                if (hasReservedScopedPrefix(bare)) {
                    return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
                }
                // Disambiguated paid CAT account (`/r/cat/<slug>`) stays locked to its chosen billing account/rate.
                if (routeMeta.routeKind === 'cat_paid' && routeMeta.scopePrefix.startsWith('/r/cat/')) {
                    const lockedBare = String(routeMeta.bareModel || trimmed).trim();
                    if (isValidRouteScopePrefix(routeMeta.scopePrefix) && isValidBareModel(lockedBare) && !hasReservedScopedPrefix(lockedBare)) {
                        return { baseUrl: cleanOrigin + routeMeta.scopePrefix, model: lockedBare, pinned: false };
                    }
                }
                const pinHelpers = routeMeta.routeKind !== 'cat_paid';
                if (isValidBareModel(bare)) {
                    return { baseUrl: cleanOrigin + '/r/auto', model: bare, pinned: pinHelpers };
                }
            } else if (isValidBareModel(trimmed) && !hasReservedScopedPrefix(trimmed)) {
                return { baseUrl: cleanOrigin + '/r/auto', model: trimmed, pinned: true };
            }
        }
        if (!trimmed) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        if (routeMeta && typeof routeMeta === 'object') {
            const scopePrefix = String(routeMeta.scopePrefix || '').trim();
            const bare = String(routeMeta.bareModel || trimmed).trim();
            if (scopePrefix && isValidRouteScopePrefix(scopePrefix) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
                return { baseUrl: cleanOrigin + scopePrefix, model: bare, pinned: Boolean(routeMeta.pinned) };
            }
            return { baseUrl: cleanOrigin, model: trimmed, pinned: Boolean(routeMeta.pinned) };
        }
        return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
    }

    function selectedModelRouteMeta(): ModelRouteMeta | null {
        const opt: HTMLOptionElement | null = modelSelect.selectedOptions?.[0]
            || (modelSelect.options && modelSelect.selectedIndex >= 0
                ? (modelSelect.options[modelSelect.selectedIndex] ?? null)
                : null);
        if (!opt || !opt.dataset?.routeKind) return null;
        const rawKind = opt.dataset.routeKind;
        const routeKind: RouteKind = (
            rawKind === 'pin' || rawKind === 'cat_my' || rawKind === 'cat_paid'
        ) ? rawKind : 'local';
        return {
            routeKind,
            scopePrefix: opt.dataset.scopePrefix || '',
            bareModel: opt.dataset.bareModel || opt.value || '',
            autoModel: opt.dataset.autoModel || undefined,
            pinned: opt.dataset.pinned === '1',
        };
    }

    function buildRemoteShellCommand(apiKey: string): string {
        const dir = projectDirInput.value.trim();
        const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
        const rawModel = modelSelect.value.trim();
        const { baseUrl: scopedOrigin, model, pinned } = splitRemoteLauncherRouteScope(
            origin,
            rawModel,
            selectedModelRouteMeta()
        );
        const parts: string[] = [];
        if (dir) parts.push('cd ' + shellQuote(dir) + ' &&');
        if (activeTool === 'codex') {
            const baseUrl = scopedOrigin + '/v1';
            const providerTable = 'model_providers.modelcat={ name="ModelCat", base_url="'
                + tomlEscapeBasic(baseUrl)
                + '", env_key="MODELCAT_API_KEY", wire_api="responses" }';
            const cmd = [
                'MODELCAT_API_KEY=' + shellQuote(apiKey),
                'codex',
                '-c', shellQuote('model_provider="modelcat"'),
                '-c', shellQuote(providerTable),
            ];
            if (model) cmd.push('-m', shellQuote(model));
            parts.push(cmd.join(' '));
        } else if (activeTool === 'claude') {
            const cmd = [
                'env', '-u', 'ANTHROPIC_API_KEY',
                'ANTHROPIC_AUTH_TOKEN=' + shellQuote(apiKey),
                'ANTHROPIC_BASE_URL=' + shellQuote(scopedOrigin),
            ];
            if (model) {
                if (pinned) {
                    cmd.push('ANTHROPIC_DEFAULT_HAIKU_MODEL=' + shellQuote(model));
                }
                cmd.push('ANTHROPIC_MODEL=' + shellQuote(model));
                if (pinned) {
                    cmd.push('ANTHROPIC_SMALL_FAST_MODEL=' + shellQuote(model));
                }
            }
            cmd.push('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=' + shellQuote('1'));
            cmd.push('claude');
            if (model) cmd.push('--model', shellQuote(model));
            parts.push(cmd.join(' '));
        } else {
            const settings: { model_provider: string; model?: string } = { model_provider: 'gemini' };
            if (model) settings.model = model;
            const cmd = [
                'GEMINI_API_KEY=' + shellQuote(apiKey),
                'GOOGLE_GEMINI_BASE_URL=' + shellQuote(scopedOrigin),
                'agy',
                '--settings', shellQuote(JSON.stringify(settings)),
            ];
            parts.push(cmd.join(' '));
        }
        return parts.join(' ');
    }

    function isDirectoryPreviewError(error: unknown): boolean {
        const err = asApiError(error);
        if (!error || err.status === 404) return false;
        const msg = String(err.message || error || '').toLowerCase();
        return msg.includes('project_dir')
            || msg.includes('not a directory')
            || msg.includes('does not exist')
            || msg.includes('no such file')
            || msg.includes('目录')
            || msg.includes('路径');
    }

    function invalidatePlan(): void {
        lastValidPlan = false;
        lastPreviewPayloadKey = '';
        previewError = '';
        previewErrorIsDir = false;
        updateActionButtons();
    }

    function setCmdExpanded(expanded: boolean): void {
        cmdExpanded = Boolean(expanded);
        if (cmdBar) cmdBar.dataset.expanded = String(cmdExpanded);
        if (expandBtn) {
            expandBtn.textContent = cmdExpanded ? '收起' : '展开';
            expandBtn.setAttribute('aria-expanded', String(cmdExpanded));
        }
    }

    function setReadinessNode(
        btn: HTMLButtonElement | null,
        valueEl: HTMLElement | null,
        state: ReadinessState,
        valueText: string,
        titleText: string
    ): void {
        if (!btn) return;
        btn.dataset.state = state;
        if (valueEl) valueEl.textContent = valueText;
        btn.title = titleText || '';
    }

    function renderReadinessAndCommandBar(): void {
        const remote = isRemoteTarget();
        const dir = projectDirInput.value.trim();
        const hasDir = Boolean(dir);
        const terminalReady = hasDetectedAvailableTerminal();
        const hasCommand = Boolean(previewCode.textContent?.trim());

        const allAuthFailed = isAllAuthFailed();

        // Node 1: 模型来源
        if (!latestSnapshot) {
            setReadinessNode(readinessAccountBtn, readinessAccountValue, 'todo', '检查中', '正在读取模型来源');
        } else if (allAuthFailed) {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'error',
                '需要重新授权',
                '所有已启用的 ' + toolLabel() + ' 来源均需重新授权，点击管理模型来源'
            );
        } else if (hasUsableAccount) {
            let readyText = latestAccountStats.enabled + ' 个可用';
            let readyTitle = '已启用 ' + latestAccountStats.enabled + ' 个 ' + toolLabel() + ' 模型来源，点击管理';
            if (latestAccountStats.oauthCount === 0 && latestAccountStats.apiCount === 0 && latestAccountStats.catCount > 0) {
                readyText = latestAccountStats.catSelfFreeCount > 0 ? 'CAT 私有可用' : 'CAT 平台可用';
                readyTitle = '已就绪 CAT 平台 ' + toolLabel() + ' 模型，点击管理来源';
            } else if (latestAccountStats.oauthCount === 0 && latestAccountStats.apiCount > 0 && latestAccountStats.catCount === 0) {
                if (latestAccountStats.officialApiCount > 0 && latestAccountStats.customApiCount === 0) {
                    readyText = latestAccountStats.officialApiCount > 1
                        ? (latestAccountStats.officialApiCount + ' 个官方 API 可用')
                        : '官方 API 已就绪';
                } else if (latestAccountStats.customApiCount > 0 && latestAccountStats.officialApiCount === 0) {
                    readyText = latestAccountStats.customApiCount > 1
                        ? (latestAccountStats.customApiCount + ' 个自定义 API 可用')
                        : '自定义 API 已就绪';
                } else {
                    readyText = latestAccountStats.apiCount + ' 个 API 可用';
                }
                readyTitle = '已启用 ' + latestAccountStats.apiCount + ' 个 ' + toolLabel() + ' API 来源，点击管理';
            }
            setReadinessNode(readinessAccountBtn, readinessAccountValue, 'ready', readyText, readyTitle);
        } else if (hasAnyToolAccount) {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'warn',
                '已停用',
                '所有 ' + toolLabel() + ' 模型来源已停用或暂停，点击前往启用'
            );
        } else {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'warn',
                '未配置',
                '尚未配置 ' + toolLabel() + ' 模型来源，点击前往添加'
            );
        }

        // Node 2: 项目目录
        if (remote) {
            setReadinessNode(
                readinessDirBtn,
                readinessDirValue,
                'ready',
                hasDir ? pathBasename(dir) : '可选目录',
                hasDir ? dir : '远程模式目录可选，点击输入本机项目路径'
            );
        } else if (hasDir && lastValidPlan) {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'ready', pathBasename(dir), dir);
        } else if (hasDir && previewLoading) {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'todo', '校验中…', dir);
        } else if (hasDir && previewError) {
            if (previewErrorIsDir) {
                setReadinessNode(readinessDirBtn, readinessDirValue, 'error', '目录无效', previewError);
            } else {
                setReadinessNode(readinessDirBtn, readinessDirValue, 'warn', pathBasename(dir), previewError);
            }
        } else {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'todo', '选择目录', '点击选择或输入项目目录');
        }

        // Node 3: 终端
        if (remote) {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'ready', '本机执行', '远程节点模式：复制命令后在本机终端运行');
        } else if (terminalReady) {
            const termName = terminalDisplayName();
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'ready', termName, '当前终端：' + termName);
        } else if (loadingTerminals && !terminalsLoaded) {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'todo', '检测中…', '正在检测本机终端');
        } else {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'warn', '未检测到', terminalsError || '未检测到可用本机终端，点击刷新重试');
        }

        if (readinessConn1) readinessConn1.dataset.done = String(readinessAccountBtn?.dataset.state === 'ready');
        if (readinessConn2) readinessConn2.dataset.done = String(readinessDirBtn?.dataset.state === 'ready');

        const accountReady = isAccountReady();
        const modelMissing = isModelSelectionMissing();
        const previewPending = previewLoading || previewTimer !== 0;
        const initialTerminalsPending = !terminalsLoaded && loadingTerminals;
        const readyForTerminalBar = remote
            ? (accountReady && !modelMissing && hasCommand)
            : (accountReady && !modelMissing && hasDir && lastValidPlan && terminalReady && hasCommand);
        const hideReadiness = readyForTerminalBar
            || (!remote && !latestSnapshot && !previewError)
            || (!remote && initialTerminalsPending && !hasDir && accountReady && !modelMissing && !previewError)
            || (!remote && previewPending && accountReady && !modelMissing && hasDir && terminalReady && !previewError);

        if (readinessStrip) readinessStrip.hidden = hideReadiness;
        if (cmdStrip) cmdStrip.hidden = !(remote && readyForTerminalBar);
        if (!readyForTerminalBar && cmdExpanded) setCmdExpanded(false);
        if (readinessErrorEl) {
            const errText = (!readyForTerminalBar && !remote && previewError) ? previewError : '';
            readinessErrorEl.textContent = errText;
            readinessErrorEl.hidden = !errText;
        }
        if (inlineCopyBtn) inlineCopyBtn.disabled = copyBtn.disabled;
    }

    function normalizeDirForMatch(value: unknown): string {
        const clean = String(value || '').trim();
        if (!clean) return '';
        return clean === '/' ? '/' : clean.replace(/\/+$/, '');
    }

    function renderRecentDirs(): void {
        const recent = readRecentDirs(4);
        const current = normalizeDirForMatch(projectDirInput.value);
        const sig = JSON.stringify([current, recent]);
        if (sig === lastRecentDirsSignature) return;
        lastRecentDirsSignature = sig;
        recentDirsBox.replaceChildren();
        if (!recent.length) {
            recentDirsBox.hidden = true;
            emitQuickLaunchChange();
            return;
        }
        recentDirsBox.hidden = false;
        const label = document.createElement('span');
        label.className = 'recent-chips-label';
        label.textContent = '最近项目';
        recentDirsBox.append(label);

        for (const dir of recent) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'recent-chip';
            chip.textContent = pathBasename(dir);
            chip.title = dir;
            const normalizedDir = normalizeDirForMatch(dir);
            chip.setAttribute('aria-pressed', String(Boolean(current) && normalizedDir === current));
            chip.addEventListener('click', () => {
                projectDirInput.value = dir;
                rememberRecentDir(dir, true);
                setStatus('');
                invalidatePlan();
                void refreshPreview();
            });
            recentDirsBox.append(chip);
        }
        emitQuickLaunchChange();
    }

    function setStatus(message: string, state = '', meta: StatusMeta | null = null): void {
        window.clearTimeout(statusTimer);
        const text = message || '';
        statusEl.replaceChildren();
        if (text) {
            statusEl.append(document.createTextNode(text));
            const reason = String(meta?.egress_reason || '').trim().toLowerCase();
            const isProxyError = meta?.code === 'proxy_unavailable'
                || Boolean(reason)
                || text.includes('固定出口');
            if (isProxyError) {
                if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                    && typeof callbacks.getCatEgressUrl === 'function') {
                    const link = document.createElement('a');
                    link.className = 'egress-inline-link';
                    link.href = callbacks.getCatEgressUrl();
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = '续费 / 加油包 ↗';
                    statusEl.append(' ', link);
                } else if (typeof callbacks.openEgress === 'function') {
                    const link = document.createElement('button');
                    link.type = 'button';
                    link.className = 'egress-inline-link';
                    link.textContent = '前往固定出口 →';
                    link.addEventListener('click', () => callbacks.openEgress?.());
                    statusEl.append(' ', link);
                }
            }
        }
        if (state) statusEl.dataset.state = state;
        else delete statusEl.dataset.state;
        if (text && state !== 'error') {
            statusTimer = window.setTimeout(() => {
                if (statusEl.textContent === text) {
                    statusEl.replaceChildren();
                    delete statusEl.dataset.state;
                }
            }, 5000);
        }
    }

    function isEmbeddedTerminalSelected(): boolean {
        return isSshHost() || selectedTerminal === EMBEDDED_TERMINAL_ID;
    }

    function hasDetectedAvailableTerminal(): boolean {
        if (isEmbeddedTerminalSelected()) return true;
        return terminalsLoaded && terminals.some(item => item.available && item.id === selectedTerminal);
    }

    function terminalDisplayName(id: string = selectedTerminal): string {
        if (id === EMBEDDED_TERMINAL_ID) return '内置终端';
        const found = terminals.find(item => item.id === id);
        if (found) return found.name === 'Terminal.app' ? 'Terminal' : found.name;
        return '';
    }

    function updatePrimaryButtonLabel(): void {
        const tool = toolLabel();
        const term = hasDetectedAvailableTerminal() ? terminalDisplayName() : '';
        let text: string;
        if (launching) {
            text = '正在启动 ' + tool + '…';
        } else if (isRemoteTarget()) {
            text = '仅本机支持启动 ' + tool;
        } else if (isEmbeddedTerminalSelected()) {
            text = '启动 ' + tool;
        } else if (term) {
            text = '在 ' + term + ' 中启动 ' + tool;
        } else {
            text = '启动 ' + tool;
        }
        if (text === lastLaunchBtnText && launchBtn.querySelector('.glyph')) return;
        lastLaunchBtnText = text;
        launchBtn.replaceChildren(document.createTextNode(text));
        window.modelcatVisuals?.setIcon?.(launchBtn, 'play');
    }

    function activeCliSpec(tool: ToolId = activeTool): CliInstallSpec {
        return CLI_TOOL_SPECS[tool];
    }

    function activeCliBin(tool: ToolId = activeTool): string {
        const reported = cliTools[tool]?.bin;
        return typeof reported === 'string' && reported.trim()
            ? reported.trim()
            : activeCliSpec(tool).bin;
    }

    function isActiveCliMissing(tool: ToolId = activeTool): boolean {
        return cliTools[tool]?.installed === false;
    }

    function renderCliMissingCallout(): void {
        if (!cliMissingBox || !cliMissingText) return;
        const shouldShow = !isRemoteTarget() && emptyCta.hidden && isActiveCliMissing();
        cliMissingBox.hidden = !shouldShow;
        if (!shouldShow) return;
        const spec = activeCliSpec();
        cliMissingText.textContent = spec.missingText;
        if (cliInstallBtn) {
            const hasInstallCmd = Boolean(spec.installCommand);
            const nextCmd = spec.installCommand || '';
            if (cliInstallBtn.dataset.installCmd !== nextCmd) {
                window.clearTimeout(cliInstallCopyTimer);
                delete cliInstallBtn.dataset.copied;
                cliInstallBtn.dataset.installCmd = nextCmd;
            }
            cliInstallBtn.hidden = !hasInstallCmd;
            cliInstallBtn.title = nextCmd;
            if (cliInstallBtn.dataset.copied !== 'true') {
                cliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
                window.modelcatVisuals?.setIcon?.(cliInstallBtn, 'copy');
            }
        }
        if (cliRecheckBtn) {
            cliRecheckBtn.disabled = loadingTerminals;
        }
        if (cliConnectBtn) {
            cliConnectBtn.hidden = !spec.showClientConnect;
        }
    }

    interface ComputedEmbeddedProxyUi {
        visible: boolean;
        checked: boolean;
        disabled: boolean;
        badgeVisible: boolean;
        badgeText: string;
        badgeState: 'idle' | 'ok' | 'warn' | 'error';
        badgeTitle: string;
        boxTitle: string;
    }

    function computeEmbeddedProxyState(forceEmbedded: boolean): ComputedEmbeddedProxyUi {
        const remote = isRemoteTarget();
        const available = Boolean(embeddedProxyStatus?.available || embeddedProxyStatus?.ready);
        const reason = String(embeddedProxyStatus?.egress_reason || '').trim().toLowerCase();
        const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
        const fixedEgressReady = available && !hasPolicyBlock;
        const userWantsProxy = rememberedEmbeddedProxy === true;
        const show = !remote && (forceEmbedded || isEmbeddedTerminalSelected()) && (available || hasPolicyBlock || userWantsProxy);
        const checked = !show
            ? false
            : (typeof rememberedEmbeddedProxy === 'boolean' ? rememberedEmbeddedProxy : fixedEgressReady);
        const disabled = launching || remote;
        const baseProxyTooltip = '让终端中的 AI 工具使用固定出口。';

        if (!show || !embeddedProxyStatus) {
            return {
                visible: show,
                checked,
                disabled,
                badgeVisible: false,
                badgeText: '',
                badgeState: 'idle',
                badgeTitle: '',
                boxTitle: baseProxyTooltip,
            };
        }

        if (!available && hasPolicyBlock) {
            const blockLabel = reason === 'quota_exhausted'
                ? '流量已用尽'
                : reason === 'seat_expired'
                    ? '已到期'
                    : reason === 'node_offline'
                        ? '节点不可用'
                        : '不可用';
            return {
                visible: show,
                checked,
                disabled,
                badgeVisible: true,
                badgeText: blockLabel,
                badgeState: 'warn',
                badgeTitle: embeddedProxyStatus.note || '',
                boxTitle: embeddedProxyStatus.note
                    ? `${baseProxyTooltip}（${blockLabel}：${embeddedProxyStatus.note}）`
                    : `${baseProxyTooltip}（${blockLabel}）`,
            };
        }

        if (!available) {
            return {
                visible: show,
                checked,
                disabled,
                badgeVisible: false,
                badgeText: '',
                badgeState: 'idle',
                badgeTitle: embeddedProxyStatus.note || '',
                boxTitle: baseProxyTooltip,
            };
        }

        const tier = String(embeddedProxyStatus.tier || '').toLowerCase();
        const tierText = tier === 'dedicated' ? '独享' : (tier === 'shared' ? '共享' : '');
        const regionText = embeddedProxyStatus.region ? String(embeddedProxyStatus.region).toUpperCase() : '';
        const detail = [regionText, tierText].filter(Boolean).join(' ');
        const detailNote = [detail, embeddedProxyStatus.note].filter(Boolean).join(' - ');
        const boxTitle = detailNote ? `${baseProxyTooltip}（当前：${detailNote}）` : baseProxyTooltip;

        if (detail && !hasPolicyBlock) {
            return {
                visible: show,
                checked,
                disabled,
                badgeVisible: true,
                badgeText: detail,
                badgeState: checked ? 'ok' : 'idle',
                badgeTitle: embeddedProxyStatus.note || '',
                boxTitle,
            };
        }
        return {
            visible: show,
            checked,
            disabled,
            badgeVisible: false,
            badgeText: '',
            badgeState: 'idle',
            badgeTitle: embeddedProxyStatus.note || '',
            boxTitle,
        };
    }

    function renderEmbeddedProxyUi(): void {
        const ui = computeEmbeddedProxyState(false);
        if (embeddedProxyBox) {
            embeddedProxyBox.hidden = !ui.visible;
            embeddedProxyBox.title = ui.boxTitle;
        }
        if (embeddedProxyToggle) {
            embeddedProxyToggle.checked = ui.checked;
        }
        if (embeddedProxyBadge) {
            embeddedProxyBadge.hidden = !ui.badgeVisible;
            if (ui.badgeVisible) {
                embeddedProxyBadge.textContent = ui.badgeText;
            }
            embeddedProxyBadge.dataset.state = ui.badgeState;
            embeddedProxyBadge.title = ui.badgeTitle;
        }
        emitQuickLaunchChange();
    }

    async function refreshEmbeddedProxyStatus(): Promise<void> {
        if (!api || isRemoteTarget()) return;
        if (embeddedProxyInFlight) return embeddedProxyInFlight;
        const req = (async () => {
            try {
                embeddedProxyStatus = await api<EmbeddedProxyStatus>('/api/terminal/proxy-status');
            } catch {
                if (!embeddedProxyStatus) embeddedProxyStatus = null;
            }
            renderEmbeddedProxyUi();
        })();
        embeddedProxyInFlight = req;
        try {
            await req;
        } finally {
            if (embeddedProxyInFlight === req) embeddedProxyInFlight = null;
        }
    }

    function updateRemoteModeUi(): void {
        const remote = isRemoteTarget();
        const ssh = isSshHost();
        if (remoteNotice) remoteNotice.hidden = !remote;
        if (terminalField) terminalField.hidden = remote;
        copyBtn.hidden = false;
        renderEmbeddedProxyUi();
        const canPickDir = canPickProjectDir();
        chooseDirBtn.hidden = !canPickDir;
        projectDirInput.placeholder = remote
            ? '可选：输入本机项目目录（用于本机终端 cd，不会发送到远程节点）'
            : ssh
                ? '/Users/you/workspace/my-project（远端主机目录）'
                : '/Users/you/workspace/my-project';
    }

    function updateActionButtons(): void {
        updateRemoteModeUi();
        const remote = isRemoteTarget();
        const hasDir = Boolean(projectDirInput.value.trim());
        const terminalReady = hasDetectedAvailableTerminal();
        const allAuthFailed = isAllAuthFailed();
        const accountReady = isAccountReady();
        const modelMissing = isModelSelectionMissing();
        const cliMissing = !remote && isActiveCliMissing();
        const modelMissingReason = stalePaidFallback
            ? '原模型已离线，请重新选择'
            : '请先手动选择目标模型';

        renderCliMissingCallout();

        if (remote) {
            launchBtn.disabled = true;
            launchBtn.title = '请复制命令，在本机终端运行。';
            copyBtn.disabled = !api || !accountReady || modelMissing || copying;
            copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!hasUsableAccount
                    ? ('请先配置可用的 ' + toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : '复制命令到本机终端运行'));
        } else {
            launchBtn.disabled = !api || !accountReady || modelMissing || cliMissing || !hasDir || !lastValidPlan || !terminalReady || launching;
            if (allAuthFailed) {
                launchBtn.title = '所有已启用模型来源均需重新授权';
            } else if (!hasUsableAccount) {
                launchBtn.title = '请先配置并启用至少一个 ' + toolLabel() + ' 模型来源';
            } else if (modelMissing) {
                launchBtn.title = modelMissingReason;
            } else if (cliMissing) {
                launchBtn.title = '本机未检测到 ' + activeCliBin() + ' 命令，请先安装后点击重新检测';
            } else if (!terminalReady) {
                launchBtn.title = terminalsError || '尚未检测到可用终端，请点击刷新重试';
            } else if (!hasDir) {
                launchBtn.title = '请先输入或选择项目目录';
            } else if (!lastValidPlan) {
                launchBtn.title = '请等待启动命令校验通过';
            } else {
                launchBtn.title = '';
            }
            copyBtn.disabled = !api || !accountReady || modelMissing || !hasDir || !lastValidPlan || copying;
            copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!hasUsableAccount
                    ? ('请先配置可用的 ' + toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : ''));
        }
        updatePrimaryButtonLabel();
        renderReadinessAndCommandBar();
        emitQuickLaunchChange();
    }

    function renderTerminalPills(): void {
        if (!terminalSelect) return;
        const externalAvailable = isSshHost()
            ? []
            : terminals.filter(item => item.id !== EMBEDDED_TERMINAL_ID && item.available);
        const ordered = [EMBEDDED_TERMINAL_ENTRY, ...externalAvailable];

        const selectedItem = ordered.find(item => item.id === selectedTerminal);
        if (!selectedItem || !selectedItem.available) {
            selectedTerminal = EMBEDDED_TERMINAL_ID;
        }

        const nextOptions = ordered.map(item => ({
            value: item.id,
            label: item.id === EMBEDDED_TERMINAL_ID
                ? '内置终端'
                : (item.name === 'Terminal.app' ? 'Terminal' : item.name),
        }));
        const existingOptions = Array.from(terminalSelect.options);
        const optionsChanged = existingOptions.length !== nextOptions.length
            || nextOptions.some((opt, idx) =>
                existingOptions[idx]?.value !== opt.value
                || existingOptions[idx]?.textContent !== opt.label
            );
        if (optionsChanged) {
            terminalSelect.replaceChildren();
            for (const item of nextOptions) {
                const opt = document.createElement('option');
                opt.value = item.value;
                opt.textContent = item.label;
                terminalSelect.append(opt);
            }
        }
        terminalSelect.value = selectedTerminal;
        updateActionButtons();
    }

    async function selectTerminal(id: string): Promise<void> {
        if (isSshHost() && id !== EMBEDDED_TERMINAL_ID) return;
        const entry = id === EMBEDDED_TERMINAL_ID
            ? EMBEDDED_TERMINAL_ENTRY
            : terminals.find(item => item.id === id);
        if (!id || id === selectedTerminal || (entry && !entry.available)) return;
        selectedTerminal = id;
        renderTerminalPills();
        if (id === EMBEDDED_TERMINAL_ID) {
            void refreshEmbeddedProxyStatus();
        }
        if (api) {
            try {
                await api('/api/launcher/terminals/preferred', { terminal: id });
            } catch (error: unknown) {
                setStatus('保存终端偏好失败：' + errorMessage(error), 'error');
            }
        }
        if (!isRemoteTarget() && projectDirInput.value.trim() && !lastValidPlan && !previewLoading) {
            void refreshPreview({ preserveValid: true });
        }
    }

    async function loadTerminals(
        force = false,
        opts: { silent?: boolean; announceCli?: boolean } = {}
    ): Promise<void> {
        if (!api || loadingTerminals || isRemoteTarget()) return;
        if (terminalsLoaded && !force) return;
        const backgroundRefresh = Boolean(terminalsLoaded && opts.silent && !opts.announceCli);
        loadingTerminals = true;
        if (!backgroundRefresh) {
            terminalsError = '';
            refreshTerminalsBtn.disabled = true;
            if (cliRecheckBtn) cliRecheckBtn.disabled = true;
            renderTerminalPills();
        }
        try {
            const data = await api<TerminalsResponse>('/api/launcher/terminals');
            const detected = Array.isArray(data?.terminals) ? data.terminals : [];
            terminals = [EMBEDDED_TERMINAL_ENTRY, ...detected];
            if (data?.cli_tools && typeof data.cli_tools === 'object') {
                const nextCliTools: Partial<Record<ToolId, CliToolStatus>> = {};
                for (const toolId of VALID_TOOLS) {
                    const entry = data.cli_tools[toolId];
                    if (entry && typeof entry.installed === 'boolean') {
                        nextCliTools[toolId] = {
                            bin: typeof entry.bin === 'string' && entry.bin.trim()
                                ? entry.bin.trim()
                                : CLI_TOOL_SPECS[toolId].bin,
                            installed: entry.installed,
                            path: typeof entry.path === 'string' ? entry.path : null,
                        };
                    }
                }
                cliTools = nextCliTools;
            }
            const pref = data?.preferred;
            if (isSshHost() || pref === EMBEDDED_TERMINAL_ID) {
                selectedTerminal = EMBEDDED_TERMINAL_ID;
            } else {
                const preferredEntry = detected.find(item => item.id === pref && item.available);
                if (preferredEntry) {
                    selectedTerminal = preferredEntry.id;
                } else if (selectedTerminal !== EMBEDDED_TERMINAL_ID) {
                    const currentEntry = detected.find(item => item.id === selectedTerminal && item.available);
                    if (!currentEntry) selectedTerminal = EMBEDDED_TERMINAL_ID;
                }
            }
            terminalsLoaded = true;
            terminalsError = '';
            // Hydrate remembered project directory & recent chips from durable backend settings.
            const backendRecent = Array.isArray(data?.recent_projects)
                ? Array.from(new Set(
                    data.recent_projects
                        .filter((item): item is string => typeof item === 'string')
                        .map(normalizeDirForStorage)
                        .filter(Boolean)
                ))
                : [];
            if (backendRecent.length) {
                const merged = [...backendRecent, ...readRecentDirs().filter(d => !backendRecent.includes(normalizeDirForStorage(d)))].slice(0, 6);
                writeStorage(STORAGE_RECENT_KEY, JSON.stringify(merged));
            }
            const backendDir = typeof data?.last_project_dir === 'string' ? normalizeDirForStorage(data.last_project_dir) : '';
            let needsPreviewRefresh = false;
            if (!projectDirInput.value.trim() && backendDir) {
                projectDirInput.value = backendDir;
                writeStorage(STORAGE_DIR_KEY, backendDir);
                needsPreviewRefresh = true;
            }
            if (isSshHost() && !projectDirInput.value.trim()) {
                void maybePrefillSshHomeDir();
            }
            renderRecentDirs();
            // Hydrate durable per-tool model selection, last active tool & embedded proxy preference.
            let hydratedToolOrModel = false;
            if (data?.last_models && typeof data.last_models === 'object') {
                for (const [rawTool, rawModel] of Object.entries(data.last_models)) {
                    const normTool = normalizeToolId(rawTool);
                    if (!normTool || typeof rawModel !== 'string') continue;
                    const cleanModel = rawModel.trim();
                    if (!cleanModel) continue;
                    if (!userPickedModelTools.has(normTool)) {
                        if (rememberedModels[normTool] !== cleanModel) {
                            rememberedModels[normTool] = cleanModel;
                            if (normTool === activeTool) hydratedToolOrModel = true;
                        }
                        writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
                    }
                }
            }
            const backendTool = normalizeToolId(data?.last_tool);
            if (backendTool && !userInteractedTool) {
                userPickedTool = true;
                writeStorage(STORAGE_TOOL_KEY, backendTool);
                if (backendTool !== activeTool) {
                    activeTool = backendTool;
                    for (const btn of toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
                        btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
                    }
                    hydratedToolOrModel = true;
                }
            }
            if (typeof data?.embedded_proxy === 'boolean' && !userToggledEmbeddedProxy) {
                rememberedEmbeddedProxy = data.embedded_proxy;
                writeStorage(STORAGE_EMBEDDED_PROXY_KEY, data.embedded_proxy ? 'true' : 'false');
            }
            renderTerminalPills();
            if (hydratedToolOrModel && latestSnapshot) {
                syncModelsForTool(true);
                if (projectDirInput.value.trim()) {
                    needsPreviewRefresh = true;
                }
            }
            if (needsPreviewRefresh && projectDirInput.value.trim()) {
                void refreshPreview({ preserveValid: true });
            }
            if (opts.announceCli) {
                const bin = activeCliBin();
                if (isActiveCliMissing()) {
                    setStatus(`仍未检测到 ${bin} 命令，请确认已安装并在 PATH 中`, 'error');
                } else {
                    setStatus(`已检测到 ${bin} 命令`, 'ok');
                }
            } else if (force && !opts.silent) {
                setStatus('已刷新本机终端列表', 'ok');
            }
        } catch (error: unknown) {
            if (!backgroundRefresh) {
                terminalsError = '检测外部终端失败：' + errorMessage(error);
                if (!terminalsLoaded) {
                    terminals = [EMBEDDED_TERMINAL_ENTRY];
                    selectedTerminal = EMBEDDED_TERMINAL_ID;
                }
                renderTerminalPills();
                if (!opts.silent) setStatus(terminalsError, 'error');
            }
        } finally {
            loadingTerminals = false;
            if (!backgroundRefresh) {
                refreshTerminalsBtn.disabled = false;
                if (cliRecheckBtn) cliRecheckBtn.disabled = false;
                renderCliMissingCallout();
            }
        }
    }

    function buildPayload(): LauncherPayload {
        return {
            project_dir: projectDirInput.value.trim(),
            model: modelSelect.value || null,
            terminal: (selectedTerminal && selectedTerminal !== EMBEDDED_TERMINAL_ID) ? selectedTerminal : null,
            extra_args: [],
            cross_pool_auto: isCrossPoolAutoEffective(),
        };
    }

    function currentPreviewKey(): string {
        return JSON.stringify([isRemoteTarget(), activeTool, buildPayload()]);
    }

    function schedulePreview(delay = 200, opts: { preserveValid?: boolean } = {}): void {
        window.clearTimeout(previewTimer);
        previewTimer = window.setTimeout(() => {
            previewTimer = 0;
            void refreshPreview(opts);
        }, delay);
    }

    async function refreshPreview(
        { rememberOnSuccess = false, preserveValid = false, force = false }: { rememberOnSuccess?: boolean; preserveValid?: boolean; force?: boolean } = {}
    ): Promise<void> {
        const payloadKey = currentPreviewKey();
        if (!force && !rememberOnSuccess && previewLoading && inFlightPreviewPayloadKey === payloadKey) {
            return;
        }
        window.clearTimeout(previewTimer);
        previewTimer = 0;
        previewController?.abort();
        previewController = null;
        previewLoading = false;
        inFlightPreviewPayloadKey = '';
        previewError = '';
        previewErrorIsDir = false;

        if (isModelSelectionMissing()) {
            lastValidPlan = false;
            lastPreviewPayloadKey = '';
            if (previewCode.textContent) previewCode.textContent = '';
            updateActionButtons();
            return;
        }

        if (isRemoteTarget()) {
            lastValidPlan = isAccountReady();
            lastPreviewPayloadKey = lastValidPlan ? payloadKey : '';
            const nextCmd = buildRemoteShellCommand('••••');
            if (previewCode.textContent !== nextCmd) previewCode.textContent = nextCmd;
            updateActionButtons();
            return;
        }

        const dir = projectDirInput.value.trim();
        if (!dir) {
            lastValidPlan = false;
            lastPreviewPayloadKey = '';
            if (previewCode.textContent) previewCode.textContent = '';
            updateActionButtons();
            return;
        }
        if (!api) return;

        const keepValid = Boolean(preserveValid && lastValidPlan);
        const controller = new AbortController();
        previewController = controller;
        previewLoading = true;
        inFlightPreviewPayloadKey = payloadKey;
        if (!keepValid) {
            lastValidPlan = false;
            lastPreviewPayloadKey = '';
        }
        updateActionButtons();
        try {
            const plan = await api<PreviewPlanResponse>(endpointBase() + '/preview', buildPayload(), controller.signal);
            if (previewController !== controller) return;
            previewLoading = false;
            inFlightPreviewPayloadKey = '';
            previewError = '';
            previewErrorIsDir = false;
            lastValidPlan = true;
            lastPreviewPayloadKey = payloadKey;
            const nextCmd = plan.display_command || '';
            if (previewCode.textContent !== nextCmd) previewCode.textContent = nextCmd;
            if (rememberOnSuccess && normalizeDirForStorage(projectDirInput.value) === normalizeDirForStorage(dir)) {
                rememberRecentDir(dir);
            }
        } catch (error: unknown) {
            if (controller.signal.aborted || previewController !== controller) return;
            const err = asApiError(error);
            previewLoading = false;
            inFlightPreviewPayloadKey = '';
            lastValidPlan = false;
            lastPreviewPayloadKey = '';
            if (previewCode.textContent) previewCode.textContent = '';
            previewErrorIsDir = isDirectoryPreviewError(error);
            previewError = err.status === 404
                ? '当前节点尚未启用 ' + toolLabel() + ' 启动接口，请升级/重启节点后重试'
                : '无法生成启动命令：' + errorMessage(error);
        } finally {
            if (previewController === controller) {
                previewController = null;
                previewLoading = false;
                inFlightPreviewPayloadKey = '';
                updateActionButtons();
            }
        }
    }

    function computeToolStats(snapshot: LauncherSnapshot | null, tool: ToolId): AccountStats {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const directAll = connections.filter(conn => isDirectToolConn(conn, tool));
        const directEnabled = directAll.filter(conn => conn.enabled !== false);

        const claudeApi = tool === 'claude'
            ? getClaudeApiInfo(snapshot)
            : { exists: false, active: false, models: [] };

        const catConns = connections.filter(isCatConn);
        const catAllForTool: LauncherConnection[] = [];
        const catEnabledForTool: LauncherConnection[] = [];
        let catSelfFreeCount = 0;
        let catPaidCount = 0;

        for (const conn of catConns) {
            const matching = (conn.models || []).filter(
                model =>
                    catModelMatchesTool(model, tool)
                    && !isNonChatUtilityModel(String(model.invoke_model || model.name || ''))
            );
            if (!matching.length) continue;
            catAllForTool.push(conn);
            if (conn.enabled === false) continue;
            const usable = matching.filter(isCatModelUsable);
            if (!usable.length) continue;
            catEnabledForTool.push(conn);
            for (const model of usable) {
                if (isCatSelfFree(model)) catSelfFreeCount += 1;
                else catPaidCount += 1;
            }
        }

        let healthy = 0;
        let cooling = 0;
        let authFailed = 0;
        let oauthCount = 0;
        let officialApiCount = 0;
        let customApiCount = 0;
        let oauthTotalCount = 0;
        let apiTotalCount = 0;

        for (const conn of directAll) {
            if (isOAuthConn(conn)) oauthTotalCount += 1;
            else apiTotalCount += 1;
        }
        if (claudeApi.exists) {
            apiTotalCount += 1;
        }

        for (const conn of directEnabled) {
            if (isOAuthConn(conn)) oauthCount += 1;
            else if (isOfficialApiConn(conn)) officialApiCount += 1;
            else customApiCount += 1;
            const st = conn.pool_health?.status || 'healthy';
            if (st === 'cooldown') cooling += 1;
            else if (st === 'auth_failed') authFailed += 1;
            else healthy += 1;
        }

        if (claudeApi.active) {
            officialApiCount += 1;
            healthy += 1;
        }

        const apiCount = officialApiCount + customApiCount;

        for (const conn of catEnabledForTool) {
            const st = conn.pool_health?.status || 'healthy';
            if (st === 'cooldown') cooling += 1;
            else if (st === 'auth_failed') authFailed += 1;
            else healthy += 1;
        }

        const total = directAll.length + (claudeApi.exists ? 1 : 0) + catAllForTool.length;
        const enabled = directEnabled.length + (claudeApi.active ? 1 : 0) + catEnabledForTool.length;

        return {
            total,
            enabled,
            disabled: total - enabled,
            healthy,
            cooling,
            authFailed,
            issues: cooling + authFailed,
            oauthCount,
            apiCount,
            officialApiCount,
            customApiCount,
            oauthTotalCount,
            apiTotalCount,
            catTotalCount: catAllForTool.length,
            catCount: catEnabledForTool.length,
            catSelfFreeCount,
            catPaidCount,
            hasDirect: directAll.length > 0 || claudeApi.exists,
        };
    }

    function lookupReferenceReleaseDate(
        snapshot: LauncherSnapshot | null,
        ...candidates: Array<string | undefined | null>
    ): string {
        const prices = snapshot?.reference_prices?.prices;
        if (!prices) return '';
        for (const raw of candidates) {
            const trimmed = String(raw || '').trim();
            if (!trimmed) continue;
            const bare = trimmed.replace(/^(?:my|models)\//i, '');
            const direct = prices[trimmed]?.release_date || prices[bare]?.release_date;
            if (direct) return String(direct).trim();
        }
        return '';
    }

    function compareByReleaseDateThenName(
        aName: string,
        aDate: string,
        bName: string,
        bDate: string
    ): number {
        return compareModelsByPriority(aName, aDate, bName, bDate);
    }

    function buildModelGroups(snapshot: LauncherSnapshot | null, tool: ToolId): ModelGroups {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const matchingDirect = connections.filter(conn => conn.enabled !== false && isDirectToolConn(conn, tool));

        const pooledMap = new Map<string, PooledModelAcc>();
        const localAccountCountByModel = new Map<string, number>();
        const releaseDateByDirectName = new Map<string, string>();
        const pinnedCandidates: PinnedModelRaw[] = [];
        const legacyIdMap = new Map<string, string>();

        for (const conn of matchingDirect) {
            const oauth = isOAuthConn(conn);
            const officialApi = isOfficialApiConn(conn);
            const customApi = !oauth && !officialApi;
            const healthStatus = conn.pool_health?.status || 'healthy';
            const healthyConn = healthStatus === 'healthy';
            const nonAuthFailedConn = healthStatus !== 'auth_failed';
            for (const model of conn.models || []) {
                const rawName = (tool === 'agy'
                    ? String(model.name || '').replace(/^models\//, '')
                    : String(model.name || '')
                ).trim();
                if (!rawName || isNonChatUtilityModel(rawName)) continue;
                const releaseDate = String(model.release_date || '').trim()
                    || lookupReferenceReleaseDate(snapshot, rawName, model.name);
                if (releaseDate) {
                    const prevDate = releaseDateByDirectName.get(rawName) || '';
                    if (!prevDate || releaseDate > prevDate) {
                        releaseDateByDirectName.set(rawName, releaseDate);
                    }
                }
                const legacyId = String(model.id || '').trim();
                const cliModel = String(model.cli_model || legacyId).trim();
                if (!cliModel) continue;
                if (legacyId && legacyId !== cliModel) {
                    legacyIdMap.set(legacyId, cliModel);
                }
                const entry: PooledModelAcc = pooledMap.get(rawName) || {
                    count: 0,
                    hasOAuth: false,
                    hasOfficialApi: false,
                    hasCustomApi: false,
                    hasHealthy: false,
                    hasNonAuthFailed: false,
                    singleLabel: conn.label || '',
                    singleModelId: cliModel,
                    singleRouteMeta: resolveModelOptionRoute('pin', cliModel, model),
                };
                entry.count += 1;
                localAccountCountByModel.set(rawName, (localAccountCountByModel.get(rawName) || 0) + 1);
                if (oauth) entry.hasOAuth = true;
                if (officialApi) entry.hasOfficialApi = true;
                if (customApi) entry.hasCustomApi = true;
                if (healthyConn) entry.hasHealthy = true;
                if (nonAuthFailedConn) entry.hasNonAuthFailed = true;
                const pinRouteMeta = resolveModelOptionRoute('pin', cliModel, model);
                if (entry.count === 1) {
                    entry.singleLabel = conn.label || '';
                    entry.singleModelId = cliModel;
                    entry.singleRouteMeta = pinRouteMeta;
                }
                pooledMap.set(rawName, entry);

                pinnedCandidates.push({
                    rawName,
                    value: cliModel,
                    legacyId,
                    connLabel: conn.label || '',
                    releaseDate,
                    routeMeta: pinRouteMeta,
                });
            }
        }

        const claudeApiModels = new Set<string>();
        if (tool === 'claude') {
            const claudeApi = getClaudeApiInfo(snapshot);
            if (claudeApi.active) {
                for (const rawName of claudeApi.models) {
                    if (isNonChatUtilityModel(rawName)) continue;
                    claudeApiModels.add(rawName);
                    const rd = lookupReferenceReleaseDate(snapshot, rawName);
                    if (rd && !(releaseDateByDirectName.get(rawName) || '')) {
                        releaseDateByDirectName.set(rawName, rd);
                    }
                }
            }
        }

        const allDirectNames = [...new Set([...pooledMap.keys(), ...claudeApiModels])]
            .sort((a, b) => compareByReleaseDateThenName(
                a,
                releaseDateByDirectName.get(a) || '',
                b,
                releaseDateByDirectName.get(b) || ''
            ));
        const pooledItems: PooledModelOption[] = [];
        const emittedIds = new Set<string>();

        for (const name of allDirectNames) {
            const hasClaudeApi = claudeApiModels.has(name);
            const info = pooledMap.get(name);
            if (hasClaudeApi) {
                pooledItems.push({
                    value: name,
                    label: name + '（官方 API）',
                    displayName: name,
                    sourceBadge: '官方 API',
                    count: 1,
                    hasHealthy: true,
                    hasNonAuthFailed: true,
                    routeMeta: resolveModelOptionRoute('local', name),
                });
            }
            if (info) {
                if (hasClaudeApi) {
                    if (info.count > 1) {
                        pooledItems.push({
                            value: 'pool/' + name,
                            label: name + '（自动轮换 ' + info.count + ' 个账号）',
                            displayName: name,
                            sourceBadge: '多号轮换',
                            searchExtra: '自动轮换 ' + info.count + ' 个账号',
                            count: info.count,
                            hasHealthy: info.hasHealthy,
                            hasNonAuthFailed: info.hasNonAuthFailed,
                            routeMeta: resolveModelOptionRoute('local', 'pool/' + name),
                        });
                    } else if (info.singleModelId) {
                        const connTag = info.singleLabel || (info.hasOfficialApi ? '官方 API' : '自定义 API');
                        pooledItems.push({
                            value: info.singleModelId,
                            label: name + '（' + connTag + '）',
                            displayName: name,
                            sourceBadge: connTag,
                            count: 1,
                            hasHealthy: info.hasHealthy,
                            hasNonAuthFailed: info.hasNonAuthFailed,
                            routeMeta: info.singleRouteMeta || resolveModelOptionRoute('pin', info.singleModelId),
                        });
                        emittedIds.add(info.singleModelId);
                    }
                } else {
                    let sourceBadge = '';
                    let searchExtra = '';
                    let label = name;
                    if (info.count > 1) {
                        sourceBadge = '多号轮换';
                        searchExtra = '自动轮换 ' + info.count + ' 个账号';
                        label = name + '（自动轮换 ' + info.count + ' 个账号）';
                    } else if (info.hasOfficialApi && !info.hasOAuth) {
                        sourceBadge = '官方 API';
                        searchExtra = info.singleLabel && info.singleLabel !== '官方 API' ? info.singleLabel : '';
                        label = name + '（官方 API）';
                    } else if (info.singleLabel) {
                        sourceBadge = info.singleLabel;
                        label = name + '（' + info.singleLabel + '）';
                    } else if (info.hasCustomApi && !info.hasOAuth) {
                        sourceBadge = '自定义 API';
                        label = name + '（自定义 API）';
                    }
                    pooledItems.push({
                        value: name,
                        label,
                        displayName: name,
                        sourceBadge,
                        searchExtra: searchExtra || undefined,
                        count: info.count,
                        hasHealthy: info.hasHealthy,
                        hasNonAuthFailed: info.hasNonAuthFailed,
                        routeMeta: resolveModelOptionRoute('local', name),
                    });
                }
            }
        }

        // Only emit `pin` (指定账号) options when 2+ local accounts serve the same model.
        // For unambiguous single-account models, migrate any previously saved pin/legacy ID to the local model.
        const filteredPinnedItems: PinnedModelOption[] = [];
        for (const candidate of pinnedCandidates) {
            if (emittedIds.has(candidate.value)) continue;
            const localCount = localAccountCountByModel.get(candidate.rawName) || 0;
            if (localCount < 2) {
                legacyIdMap.set(candidate.value, candidate.rawName);
                if (candidate.legacyId) {
                    legacyIdMap.set(candidate.legacyId, candidate.rawName);
                }
                continue;
            }
            const sourceBadge = candidate.connLabel || '指定账号';
            filteredPinnedItems.push({
                value: candidate.value,
                label: candidate.rawName + '（' + sourceBadge + ' 指定账号）',
                displayName: candidate.rawName,
                sourceBadge,
                releaseDate: candidate.releaseDate,
                routeMeta: candidate.routeMeta,
            });
        }
        filteredPinnedItems.sort((a, b) => {
            const cmp = compareByReleaseDateThenName(
                a.displayName,
                a.releaseDate || '',
                b.displayName,
                b.releaseDate || ''
            );
            return cmp !== 0 ? cmp : a.sourceBadge.localeCompare(b.sourceBadge);
        });

        // Map active local bare model names so self-loopback `my/<bare>` duplicates can be omitted & migrated.
        const localBareToValue = new Map<string, string>();
        for (const item of pooledItems) {
            const bareKey = stripModelRoutePrefixes(item.displayName).toLowerCase();
            if (bareKey && !localBareToValue.has(bareKey)) {
                localBareToValue.set(bareKey, item.value);
            }
        }

        const catSelfFreeRaw: CatModelRaw[] = [];
        const catPaidRaw: CatModelRaw[] = [];
        const selfFreeNameCounts = new Map<string, number>();
        const paidNameCounts = new Map<string, number>();

        for (const conn of connections) {
            if (!isCatConn(conn) || conn.enabled === false) continue;
            const catHealthy = (conn.pool_health?.status || 'healthy') === 'healthy';
            for (const model of conn.models || []) {
                if (!catModelMatchesTool(model, tool) || !isCatModelUsable(model)) continue;
                if (
                    isNonChatUtilityModel(String(model.invoke_model || ''))
                    || isNonChatUtilityModel(String(model.name || ''))
                ) {
                    continue;
                }
                const legacyId = String(model.id || '').trim();
                const cliModel = String(model.cli_model || legacyId).trim();
                if (!cliModel) continue;
                if (legacyId && legacyId !== cliModel) {
                    legacyIdMap.set(legacyId, cliModel);
                }
                const releaseDate = String(model.release_date || '').trim()
                    || lookupReferenceReleaseDate(snapshot, model.name, model.invoke_model);
                if (isCatSelfFree(model)) {
                    const displayName = String(model.invoke_model || model.name || '').trim();
                    if (!displayName) continue;
                    const bareKey = stripModelRoutePrefixes(
                        displayName || model.bare_model || cliModel
                    ).toLowerCase();
                    const localMatch = localBareToValue.get(bareKey);
                    if (localMatch) {
                        legacyIdMap.set(cliModel, localMatch);
                        if (legacyId) legacyIdMap.set(legacyId, localMatch);
                        continue;
                    }
                    selfFreeNameCounts.set(displayName, (selfFreeNameCounts.get(displayName) || 0) + 1);
                    catSelfFreeRaw.push({
                        value: cliModel,
                        displayName,
                        connLabel: conn.label || 'CAT 平台',
                        hasHealthy: catHealthy,
                        releaseDate,
                        routeMeta: resolveModelOptionRoute('cat_my', cliModel, model),
                    });
                } else {
                    const displayName = String(model.name || model.invoke_model || '')
                        .trim()
                        .replace(/^models\//, '');
                    if (!displayName) continue;
                    paidNameCounts.set(displayName, (paidNameCounts.get(displayName) || 0) + 1);
                    catPaidRaw.push({
                        value: cliModel,
                        displayName,
                        connLabel: conn.label || 'CAT 平台',
                        hasHealthy: catHealthy,
                        releaseDate,
                        routeMeta: resolveModelOptionRoute('cat_paid', cliModel, model),
                    });
                }
            }
        }

        const catSelfFreeItems: CatModelOption[] = catSelfFreeRaw
            .sort((a, b) => compareByReleaseDateThenName(
                a.displayName,
                a.releaseDate,
                b.displayName,
                b.releaseDate
            ))
            .map(item => {
                const dup = (selfFreeNameCounts.get(item.displayName) || 0) > 1;
                const sourceBadge = dup ? item.connLabel : '自用';
                return {
                    value: item.value,
                    hasHealthy: item.hasHealthy,
                    routeMeta: item.routeMeta,
                    displayName: item.displayName,
                    sourceBadge,
                    badgeTone: 'free',
                    searchExtra: '云端自用 自用 不扣余额 my/ 远程访问 ' + item.connLabel,
                    label: dup
                        ? item.displayName + '（' + item.connLabel + ' 云端自用）'
                        : item.displayName + '（云端自用）',
                };
            });

        const catPaidItems: CatModelOption[] = catPaidRaw
            .sort((a, b) => compareByReleaseDateThenName(
                a.displayName,
                a.releaseDate,
                b.displayName,
                b.releaseDate
            ))
            .map(item => {
                const dup = (paidNameCounts.get(item.displayName) || 0) > 1;
                const sourceBadge = dup ? item.connLabel : '按量';
                return {
                    value: item.value,
                    hasHealthy: item.hasHealthy,
                    routeMeta: item.routeMeta,
                    displayName: item.displayName,
                    sourceBadge,
                    badgeTone: 'paid',
                    searchExtra: '云端计费 按量 cat CAT 平台 按量计费 付费 ' + item.connLabel,
                    label: dup
                        ? item.displayName + '（' + item.connLabel + ' 云端计费）'
                        : item.displayName + '（云端计费）',
                };
            });

        return {
            stats: computeToolStats(snapshot, tool),
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems: filteredPinnedItems,
            legacyIdMap,
        };
    }

    function formatCatCompactMicrosPrice(micros: number | null | undefined, currency = 'USD'): string | null {
        if (typeof micros !== 'number' || !Number.isFinite(micros) || micros < 0) return null;
        const cur = String(currency || 'USD').trim().toUpperCase();
        const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : '');
        const suffix = sym ? '' : (' ' + cur);
        const amount = micros / 1_000_000;
        if (amount === 0) return sym + '0' + suffix;
        const formatted = amount >= 1
            ? amount.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
            : amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
        return sym + formatted + suffix;
    }

    function findSelectedCatPaidRate(snapshot: LauncherSnapshot | null, tool: ToolId, selectedValue: string): string {
        const val = String(selectedValue || '').trim();
        if (!val || !snapshot) return '';
        for (const conn of snapshot.connections || []) {
            if (!isCatConn(conn) || conn.enabled === false) continue;
            for (const model of conn.models || []) {
                if (!catModelMatchesTool(model, tool) || !isCatModelUsable(model) || isCatSelfFree(model)) continue;
                const cliModel = String(model.cli_model || model.id || '').trim();
                const legacyId = String(model.id || '').trim();
                if (val !== cliModel && val !== legacyId) continue;
                const cur = model.currency || 'USD';
                const inp = formatCatCompactMicrosPrice(model.ask_input_micros_per_m, cur);
                const out = formatCatCompactMicrosPrice(model.ask_output_micros_per_m, cur);
                if (inp && out) return inp + '/' + out + ' /M';
                return '';
            }
        }
        return '';
    }

    function renderModelHintLine(stats: AccountStats, _pooledItems: PooledModelOption[]): void {
        modelHint.replaceChildren();
        const manageLink = document.createElement('button');
        manageLink.type = 'button';
        manageLink.className = 'launcher-pool-link';
        manageLink.textContent = '管理来源 ›';
        manageLink.addEventListener('click', () => {
            openModelConfig(false);
        });

        let warnTone: 'warn' | 'error' | null = null;
        let warnText = '';
        if (!latestSnapshot || stats.total === 0) {
            warnTone = 'warn';
            warnText = '未配置模型';
        } else if (stalePaidFallback) {
            warnTone = 'warn';
            warnText = '原模型离线';
        } else if (stats.enabled === 0) {
            warnTone = 'warn';
            warnText = '来源已停用';
        } else if (stats.healthy === 0 && stats.authFailed > 0 && stats.cooling === 0) {
            warnTone = 'error';
            warnText = '需重新授权';
        } else if (stats.healthy === 0 && stats.issues > 0) {
            warnTone = 'warn';
            warnText = '来源离线';
        } else if (stats.issues > 0) {
            warnTone = 'warn';
            warnText = stats.issues + ' 个异常';
        }

        if (warnTone && warnText) {
            const badge = document.createElement('span');
            badge.className = 'launcher-pool-badge';
            badge.dataset.tone = warnTone;
            badge.textContent = warnText;
            modelHint.append(badge);
        }

        const paidRate = !stalePaidFallback ? findSelectedCatPaidRate(latestSnapshot, activeTool, modelSelect.value) : '';
        if (paidRate) {
            const rateEl = document.createElement('span');
            rateEl.className = 'launcher-rate-pill';
            rateEl.textContent = paidRate;
            rateEl.title = 'CAT 平台按量计费单价（输入 / 输出 每百万 Token）';
            modelHint.append(rateEl);
        }

        modelHint.append(manageLink);
    }

    function syncEmptyCatShortcut(showEmpty: boolean): void {
        if (!emptyCatBtn) return;
        if (!showEmpty) {
            emptyCatBtn.hidden = true;
            return;
        }
        const hasCatConn = (latestSnapshot?.connections || []).some(isCatConn);
        const catBound = Boolean(callbacks.hasCatBuyerKey?.()) || hasCatConn;
        emptyCatBtn.hidden = hasAnyToolAccount || catBound || typeof callbacks.openCatKeySettings !== 'function';
    }

    function modelPickerOptions(): HTMLButtonElement[] {
        if (!modelPickerResults) return [];
        return [...modelPickerResults.querySelectorAll<HTMLButtonElement>('.launcher-model-option')];
    }

    function setModelPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
        if (!modelPickerSearch) return;
        const options = modelPickerOptions();
        if (!options.length) {
            modelPickerActiveIndex = -1;
            modelPickerSearch.removeAttribute('aria-activedescendant');
            return;
        }
        const clamped = ((nextIndex % options.length) + options.length) % options.length;
        modelPickerActiveIndex = clamped;
        for (let i = 0; i < options.length; i++) {
            options[i].toggleAttribute('data-active', i === clamped);
        }
        const activeOption = options[clamped];
        modelPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
        if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
    }

    function sizeModelPickerPanel(): void {
        if (!modelPickerPanel || !modelPickerTrigger || !modelPickerResults || modelPickerPanel.hidden) return;
        const triggerRect = modelPickerTrigger.getBoundingClientRect();
        const viewportH = window.innerHeight || document.documentElement.clientHeight || 0;
        if (!viewportH || (!triggerRect.top && !triggerRect.bottom)) return;
        const spaceBelow = Math.floor(viewportH - triggerRect.bottom - 16);
        const spaceAbove = Math.floor(triggerRect.top - 16);
        const openAbove = spaceBelow < 200 && spaceAbove > spaceBelow;
        modelPickerPanel.dataset.placement = openAbove ? 'top' : 'bottom';
        const availableSpace = openAbove ? spaceAbove : spaceBelow;
        const chromeHeight = 56;
        const maxHeight = Math.max(96, Math.min(420, availableSpace - chromeHeight));
        modelPickerResults.style.maxHeight = maxHeight + 'px';
    }

    function closeModelPicker(restoreFocus = false): void {
        if (!modelPickerPanel || !modelPickerTrigger || !modelPickerResults || !modelPickerSearch) return;
        const wasOpen = !modelPickerPanel.hidden;
        modelPickerPanel.hidden = true;
        delete modelPickerPanel.dataset.placement;
        modelPickerResults.style.maxHeight = '';
        modelPickerTrigger.setAttribute('aria-expanded', 'false');
        modelPickerSearch.removeAttribute('aria-activedescendant');
        modelPickerActiveIndex = -1;
        if (wasOpen && restoreFocus && !modelPickerTrigger.disabled) {
            modelPickerTrigger.focus({ preventScroll: true });
        }
    }

    function syncModelPickerTrigger(): void {
        if (!modelPickerTrigger || !modelPickerTriggerName || !modelPickerTriggerSource) return;
        const currentVal = modelSelect.value;
        if (stalePaidFallback && !currentVal) {
            modelPickerTriggerName.textContent = '原模型已离线，请重新选择';
            modelPickerTriggerName.dataset.auto = 'true';
            modelPickerTriggerSource.textContent = '';
            modelPickerTriggerSource.hidden = true;
            delete modelPickerTriggerSource.dataset.tone;
            modelPickerTrigger.dataset.stale = 'true';
            modelPickerTrigger.title = '原模型已离线，请重新选择';
            return;
        }
        delete modelPickerTrigger.dataset.stale;
        const item = pickerItemsByValue.get(currentVal);
        if (item) {
            modelPickerTriggerName.textContent = item.displayName;
            if (item.isAuto) {
                modelPickerTriggerName.dataset.auto = 'true';
            } else {
                delete modelPickerTriggerName.dataset.auto;
            }
            if (item.sourceBadge) {
                modelPickerTriggerSource.textContent = item.sourceBadge;
                modelPickerTriggerSource.hidden = false;
                if (item.badgeTone) modelPickerTriggerSource.dataset.tone = item.badgeTone;
                else delete modelPickerTriggerSource.dataset.tone;
                modelPickerTrigger.title = item.displayName + ' ' + item.sourceBadge;
            } else {
                modelPickerTriggerSource.textContent = '';
                modelPickerTriggerSource.hidden = true;
                delete modelPickerTriggerSource.dataset.tone;
                modelPickerTrigger.title = item.displayName;
            }
            return;
        }
        const autoLabel = '自动（使用 ' + toolLabel() + ' 默认模型）';
        modelPickerTriggerName.textContent = currentVal || autoLabel;
        if (!currentVal) modelPickerTriggerName.dataset.auto = 'true';
        else delete modelPickerTriggerName.dataset.auto;
        modelPickerTriggerSource.textContent = '';
        modelPickerTriggerSource.hidden = true;
        delete modelPickerTriggerSource.dataset.tone;
        modelPickerTrigger.title = currentVal || autoLabel;
    }

    function renderModelPickerOption(
        item: LauncherPickerItem,
        optionSeq: number,
        isSelected: boolean
    ): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.tabIndex = -1;
        btn.className = 'launcher-model-option';
        btn.id = 'launcher-model-opt-' + optionSeq;
        btn.setAttribute('role', 'option');
        btn.dataset.value = item.value;
        if (item.isAuto) btn.dataset.auto = 'true';
        btn.setAttribute('aria-selected', String(isSelected));

        const nameEl = document.createElement('span');
        nameEl.className = 'launcher-model-option-name';
        if (item.isAuto) nameEl.dataset.auto = 'true';
        nameEl.textContent = item.displayName;

        const metaEl = document.createElement('span');
        metaEl.className = 'launcher-model-option-meta';
        if (item.sourceBadge) {
            const badgeEl = document.createElement('span');
            badgeEl.className = 'launcher-model-badge';
            if (item.badgeTone) badgeEl.dataset.tone = item.badgeTone;
            badgeEl.textContent = item.sourceBadge;
            metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'launcher-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        btn.append(nameEl, metaEl);
        return btn;
    }

    function refreshModelPicker(preferSelected = false): void {
        if (!modelPickerPanel || !modelPickerSearch || !modelPickerResults || modelPickerPanel.hidden) return;
        const prevActiveBtn = preferSelected ? null : (modelPickerOptions()[modelPickerActiveIndex] ?? null);
        const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== undefined);
        const prevActiveVal = hasPrevActive ? (prevActiveBtn?.dataset.value ?? '') : '';
        const rawQuery = modelPickerSearch.value.trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
        const selectedVal = stalePaidFallback && !modelSelect.value ? null : modelSelect.value;

        const matchesTokens = (item: LauncherPickerItem): boolean => {
            if (!tokens.length) return true;
            const haystack = [
                item.displayName,
                item.value,
                item.sourceBadge,
                item.groupLabel,
                item.searchExtra || '',
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            return tokens.every(token => haystack.includes(token));
        };

        const content = document.createDocumentFragment();
        let optionSeq = 0;
        let selectedOptionIndex = -1;
        let preservedActiveIndex = -1;

        if (pickerAutoItem && matchesTokens(pickerAutoItem)) {
            const isSelected = selectedVal === '';
            if (isSelected) selectedOptionIndex = optionSeq;
            if (hasPrevActive && prevActiveVal === '') preservedActiveIndex = optionSeq;
            const autoWrap = document.createElement('div');
            autoWrap.className = 'launcher-model-group launcher-model-group-auto';
            autoWrap.append(renderModelPickerOption(pickerAutoItem, optionSeq, isSelected));
            optionSeq += 1;
            content.append(autoWrap);
        }

        for (const groupSpec of pickerGroups) {
            const matched = groupSpec.items.filter(matchesTokens);
            if (!matched.length) continue;
            const groupEl = document.createElement('div');
            groupEl.className = 'launcher-model-group';
            groupEl.setAttribute('role', 'group');
            groupEl.setAttribute('aria-label', groupSpec.label);

            const head = document.createElement('div');
            head.className = 'launcher-model-group-head';
            const title = document.createElement('span');
            title.textContent = groupSpec.label;
            const count = document.createElement('span');
            count.className = 'launcher-model-group-count';
            count.textContent = String(matched.length);
            head.append(title, count);
            groupEl.append(head);

            for (const item of matched) {
                const isSelected = selectedVal === item.value;
                if (isSelected) selectedOptionIndex = optionSeq;
                if (hasPrevActive && prevActiveVal === item.value) preservedActiveIndex = optionSeq;
                groupEl.append(renderModelPickerOption(item, optionSeq, isSelected));
                optionSeq += 1;
            }
            content.append(groupEl);
        }

        if (!optionSeq) {
            const empty = document.createElement('p');
            empty.className = 'launcher-model-empty';
            empty.textContent = '未找到匹配的模型';
            content.append(empty);
        }

        modelPickerResults.replaceChildren(content);
        sizeModelPickerPanel();
        if (!optionSeq) {
            setModelPickerActiveIndex(-1, false);
            return;
        }
        const targetIdx = preservedActiveIndex >= 0
            ? preservedActiveIndex
            : ((preferSelected || !tokens.length) && selectedOptionIndex >= 0
                ? selectedOptionIndex
                : 0);
        setModelPickerActiveIndex(targetIdx, preferSelected);
    }

    function openModelPicker(): void {
        if (!modelPickerPanel || !modelPickerTrigger || !modelPickerSearch || modelPickerTrigger.disabled) return;
        if (!modelPickerPanel.hidden) {
            closeModelPicker(true);
            return;
        }
        modelPickerSearch.value = '';
        modelPickerPanel.hidden = false;
        modelPickerTrigger.setAttribute('aria-expanded', 'true');
        refreshModelPicker(true);
        modelPickerSearch.focus({ preventScroll: true });
    }

    function handleModelSelectionChanged(): void {
        if (modelSelect.value.trim()) {
            stalePaidFallback = false;
            const staleOpt = modelSelect.querySelector('option[data-stale-placeholder="true"]');
            if (staleOpt) staleOpt.remove();
        }
        syncModelPickerTrigger();
        renderModelHintLine(latestAccountStats, latestPooledItems);
        userPickedModelTools.add(activeTool);
        const persistedVal = modelSelect.value || (allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : '');
        persistLauncherPrefs({
            tool: activeTool,
            model: persistedVal,
            last_tool: activeTool,
        });
        invalidatePlan();
        if (isRemoteTarget() || projectDirInput.value.trim()) void refreshPreview();
    }

    function selectModelPickerValue(nextVal: string): void {
        modelSelect.value = nextVal;
        handleModelSelectionChanged();
        closeModelPicker(true);
    }

    function syncModelsForTool(force = false): void {
        const {
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
            legacyIdMap,
        } = buildModelGroups(latestSnapshot, activeTool);
        latestAccountStats = stats;
        latestPooledItems = pooledItems;
        hasAnyToolAccount = stats.total > 0;
        hasUsableAccount = stats.enabled > 0;

        const nextSignature = JSON.stringify([
            activeTool,
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
        ]);
        if (!force && nextSignature === modelSignature) {
            syncEmptyCatShortcut(Boolean(latestSnapshot) && !hasUsableAccount);
            syncModelPickerTrigger();
            renderModelHintLine(stats, pooledItems);
            updateActionButtons();
            return;
        }
        modelSignature = nextSignature;

        const storageKey = STORAGE_MODEL_PREFIX + activeTool;
        const previous = force ? null : modelSelect.value;
        const saved = rememberedModels[activeTool] || readStorage(storageKey);
        const hadPriorSelection = Boolean(previous) || Boolean(saved);
        const allValues = new Set<string>();
        const hasCatModels = catSelfFreeItems.length > 0 || catPaidItems.length > 0;
        const includeAuto = pooledItems.length > 0 || !hasCatModels;
        allowEmptyAutoModel = includeAuto;
        stalePaidFallback = false;

        const makeModelOption = (item: ModelOptionLike): HTMLOptionElement => {
            const opt = new Option(item.label, item.value);
            if (item.routeMeta) {
                opt.dataset.routeKind = item.routeMeta.routeKind || 'local';
                opt.dataset.scopePrefix = item.routeMeta.scopePrefix || '';
                opt.dataset.bareModel = item.routeMeta.bareModel || item.value;
                if (item.routeMeta.autoModel) opt.dataset.autoModel = item.routeMeta.autoModel;
                opt.dataset.pinned = item.routeMeta.pinned ? '1' : '0';
            }
            return opt;
        };

        const nextPickerGroups: LauncherPickerGroup[] = [];
        const nextItemsByValue = new Map<string, LauncherPickerItem>();
        const autoLabel = '自动（使用 ' + toolLabel() + ' 默认模型）';

        const fragment = document.createDocumentFragment();
        if (includeAuto) {
            allValues.add('');
            fragment.append(new Option(autoLabel, ''));
            const autoItem: LauncherPickerItem = {
                value: '',
                displayName: autoLabel,
                sourceBadge: '',
                groupLabel: '',
                searchExtra: '自动 auto default ' + toolLabel(),
                isAuto: true,
            };
            pickerAutoItem = autoItem;
            nextItemsByValue.set('', autoItem);
        } else {
            pickerAutoItem = null;
        }

        if (pooledItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = pooledItems.some(i => i.count > 1)
                ? '本机（自动切换）'
                : '本机';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of pooledItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (catSelfFreeItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '云端自用';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of catSelfFreeItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    badgeTone: item.badgeTone,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (catPaidItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '云端计费';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of catPaidItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    badgeTone: item.badgeTone,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (pinnedItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '指定账号';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of pinnedItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    groupLabel,
                    searchExtra: '指定账号 pin ' + item.sourceBadge,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        pickerGroups = nextPickerGroups;
        pickerItemsByValue = nextItemsByValue;
        modelSelect.replaceChildren(fragment);

        const firstHealthyPooled = pooledItems.find(item => item.hasHealthy);
        const firstHealthyCatSelfFree = catSelfFreeItems.find(item => item.hasHealthy) || catSelfFreeItems[0];
        const firstFallbackPooled = pooledItems.find(item => item.hasNonAuthFailed) || pooledItems[0];
        const migratedPrevious = previous && !allValues.has(previous)
            ? (legacyIdMap.get(previous) || previous)
            : previous;
        const migratedSaved = saved && saved !== AUTO_MODEL_SENTINEL && !allValues.has(saved)
            ? (legacyIdMap.get(saved) || saved)
            : saved;
        if (migratedPrevious && allValues.has(migratedPrevious)) {
            modelSelect.value = migratedPrevious;
            if (migratedPrevious !== previous) {
                persistLauncherPrefs({ tool: activeTool, model: migratedPrevious });
            }
        } else if (saved === AUTO_MODEL_SENTINEL && includeAuto && allValues.has('')) {
            modelSelect.value = '';
        } else if (migratedSaved && migratedSaved !== AUTO_MODEL_SENTINEL && allValues.has(migratedSaved)) {
            modelSelect.value = migratedSaved;
            if (migratedSaved !== saved) {
                persistLauncherPrefs({ tool: activeTool, model: migratedSaved });
            }
        } else if (firstHealthyPooled) {
            modelSelect.value = firstHealthyPooled.value;
        } else if (firstHealthyCatSelfFree) {
            modelSelect.value = firstHealthyCatSelfFree.value;
        } else if (firstFallbackPooled) {
            modelSelect.value = firstFallbackPooled.value;
        } else if (pinnedItems.length) {
            modelSelect.value = pinnedItems[0].value;
        } else if (catPaidItems.length) {
            if (hadPriorSelection) {
                const placeholder = new Option('原模型已离线，请重新选择', '');
                placeholder.disabled = true;
                placeholder.dataset.stalePlaceholder = 'true';
                modelSelect.insertBefore(placeholder, modelSelect.firstChild);
                modelSelect.value = '';
                stalePaidFallback = true;
            } else {
                const firstHealthyCatPaid = catPaidItems.find(item => item.hasHealthy) || catPaidItems[0];
                if (firstHealthyCatPaid) {
                    modelSelect.value = firstHealthyCatPaid.value;
                }
            }
        } else {
            modelSelect.value = '';
        }

        const showEmpty = Boolean(latestSnapshot) && !hasUsableAccount;
        emptyCta.hidden = !showEmpty;
        if (showEmpty) {
            if (hasAnyToolAccount) {
                emptyText.textContent = toolLabel() + ' 的来源已停用或暂停，启用后即可启动';
                emptyBtn.textContent = '启用来源 →';
            } else if (activeTool === 'claude') {
                emptyText.textContent = '暂无可用于 Claude Code 的模型';
                emptyBtn.textContent = '添加来源 →';
            } else if (activeTool === 'codex') {
                emptyText.textContent = '暂无可用于 Codex 的模型';
                emptyBtn.textContent = '添加来源 →';
            } else {
                emptyText.textContent = '暂无可用于 Antigravity 的模型';
                emptyBtn.textContent = '添加来源 →';
            }
        }
        syncEmptyCatShortcut(showEmpty);
        syncModelPickerTrigger();
        if (modelPickerPanel && !modelPickerPanel.hidden) {
            refreshModelPicker(false);
        }
        renderModelHintLine(stats, pooledItems);
        updateActionButtons();

        if (isRemoteTarget()) {
            void refreshPreview({ preserveValid: true });
        } else if (projectDirInput.value.trim()) {
            if (!lastValidPlan && !previewLoading) {
                void refreshPreview({ preserveValid: true });
            } else if (lastPreviewPayloadKey !== currentPreviewKey()) {
                schedulePreview(60, { preserveValid: true });
            }
        }
    }

    function maybePrewarmLauncher(): void {
        if (launcherPrewarmed || !api || !latestSnapshot) return;
        launcherPrewarmed = true;
        if (!isRemoteTarget()) {
            if (!terminalsLoaded && !loadingTerminals) {
                void loadTerminals(false, { silent: true });
            }
            void refreshEmbeddedProxyStatus();
        }
        if (isRemoteTarget() || projectDirInput.value.trim()) {
            if (!lastValidPlan && !previewLoading) {
                void refreshPreview({ preserveValid: true });
            }
        }
    }

    function sync(snapshot: NodeSnapshot): void {
        const wasRemote = isRemoteTarget();
        const nextSnapshot = snapshot as LauncherSnapshot;
        latestSnapshot = nextSnapshot;
        if (nextSnapshot && Object.prototype.hasOwnProperty.call(nextSnapshot, 'non_chat_filters')) {
            setActiveNonChatFilters(nextSnapshot.non_chat_filters);
        }
        if (!smartDefaultApplied && !userPickedTool && nextSnapshot) {
            const strictlyHealthyTool = VALID_TOOLS.find(tool => computeToolStats(nextSnapshot, tool).healthy > 0);
            const readyTool = strictlyHealthyTool || VALID_TOOLS.find(tool => {
                const st = computeToolStats(nextSnapshot, tool);
                return st.enabled > 0 && !(st.healthy === 0 && st.cooling === 0 && st.authFailed > 0);
            });
            if (readyTool) {
                smartDefaultApplied = true;
                if (readyTool !== activeTool) {
                    setActiveTool(readyTool, { persist: false });
                    maybePrewarmLauncher();
                    return;
                }
            }
        }
        syncModelsForTool(false);
        if (wasRemote !== isRemoteTarget()) {
            void refreshPreview({ preserveValid: true });
        }
        maybePrewarmLauncher();
    }

    function setActiveTool(tool: string | undefined, opts: { persist?: boolean } = {}): void {
        const next: ToolId = normalizeToolId(tool) || 'agy';
        if (opts.persist !== false) {
            persistLauncherPrefs({ last_tool: next });
        }
        if (next === activeTool) return;
        closeModelPicker(false);
        activeTool = next;
        for (const btn of toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
        }
        invalidatePlan();
        syncModelsForTool(true);
        if (isRemoteTarget() || projectDirInput.value.trim()) {
            void refreshPreview();
        }
    }

    async function copyShellCommand(): Promise<void> {
        if (!api || copying) return;
        if (!isAccountReady()) {
            setStatus(
                isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (isModelSelectionMissing()) {
            setStatus(
                stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型',
                'error'
            );
            (modelPickerTrigger || modelSelect).focus();
            return;
        }
        const remote = isRemoteTarget();
        const dir = projectDirInput.value.trim();
        if (!remote && !dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        copying = true;
        updateActionButtons();
        const payload = buildPayload();
        try {
            let copied = false;
            if (remote) {
                const { key } = await api<LocalKeyResponse>('/api/local-key');
                if (!key) throw new Error('无法读取本地网关密钥');
                const command = buildRemoteShellCommand(key);
                await navigator.clipboard.writeText(command);
                copied = true;
            } else {
                if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
                    try {
                        const blobPromise = api<PreviewPlanResponse>(endpointBase() + '/preview', payload).then(plan => {
                            if (!plan?.shell_command) throw new Error('未能生成启动命令');
                            return new Blob([plan.shell_command], { type: 'text/plain' });
                        });
                        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
                        copied = true;
                    } catch {
                        // Fallback below
                    }
                }
                if (!copied) {
                    const plan = await api<PreviewPlanResponse>(endpointBase() + '/preview', payload);
                    if (!plan?.shell_command) throw new Error('未能生成启动命令');
                    await navigator.clipboard.writeText(plan.shell_command);
                }
            }
            if (dir) rememberRecentDir(dir);
            const msg = '已复制，可直接粘贴到终端回车';
            setStatus(msg, 'ok');
            window.clearTimeout(copyTimer);
            copyBtn.dataset.copied = 'true';
            copyBtn.replaceChildren(document.createTextNode('已复制'));
            window.modelcatVisuals?.setIcon?.(copyBtn, 'check');
            if (inlineCopyBtn) {
                inlineCopyBtn.dataset.copied = 'true';
                window.modelcatVisuals?.setIcon?.(inlineCopyBtn, 'check');
            }
            copyTimer = window.setTimeout(() => {
                delete copyBtn.dataset.copied;
                copyBtn.replaceChildren(document.createTextNode('复制命令'));
                window.modelcatVisuals?.setIcon?.(copyBtn, 'copy');
                if (inlineCopyBtn) {
                    delete inlineCopyBtn.dataset.copied;
                    window.modelcatVisuals?.setIcon?.(inlineCopyBtn, 'copy');
                }
            }, 2200);
        } catch (error: unknown) {
            const msg = '复制失败：' + errorMessage(error);
            setStatus(msg, 'error');
            notify(msg);
        } finally {
            copying = false;
            updateActionButtons();
        }
    }

    async function launchTerminal(): Promise<void> {
        if (!api || launching || isRemoteTarget()) return;
        if (!isAccountReady()) {
            setStatus(
                isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (isModelSelectionMissing()) {
            setStatus(
                stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型',
                'error'
            );
            (modelPickerTrigger || modelSelect).focus();
            return;
        }
        if (isActiveCliMissing()) {
            setStatus(`本机未检测到 ${activeCliBin()} 命令，请先安装后点击重新检测`, 'error');
            return;
        }
        if (!hasDetectedAvailableTerminal()) {
            setStatus(terminalsError || '未检测到可用本机终端，请点击刷新重试', 'error');
            return;
        }
        const dir = projectDirInput.value.trim();
        if (!dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        const launchSnapshot = {
            tool: activeTool,
            label: toolLabel(),
            model: modelSelect.value || '',
            allowEmptyAuto: allowEmptyAutoModel,
            terminal: selectedTerminal,
            embedded: isEmbeddedTerminalSelected(),
            embeddedProxy: Boolean(embeddedProxyToggle?.checked),
            crossPoolAuto: isCrossPoolAutoEffective(),
            endpoint: endpointBase(),
            payload: buildPayload(),
        };
        launching = true;
        updateActionButtons();
        if (launchSnapshot.embedded) {
            setStatus('正在内置终端中启动 ' + launchSnapshot.label + '…');
            try {
                const initialTermSize = window.modelcatTerminal?.estimateSize?.() || { cols: 120, rows: 36 };
                const session = await api<TerminalSessionSummary>('/api/terminal/sessions', {
                    tool: launchSnapshot.tool,
                    cwd: dir,
                    model_id: launchSnapshot.model || null,
                    cross_pool_auto: launchSnapshot.crossPoolAuto,
                    proxy_enabled: launchSnapshot.embeddedProxy,
                    cols: initialTermSize.cols,
                    rows: initialTermSize.rows,
                });
                rememberRecentDir(dir);
                persistLauncherPrefs({
                    tool: launchSnapshot.tool,
                    model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ''),
                    last_tool: launchSnapshot.tool,
                    embedded_proxy: launchSnapshot.embeddedProxy,
                });
                const msg = '已在内置终端中启动 ' + launchSnapshot.label;
                setStatus(msg, 'ok');
                callbacks.openEmbeddedTerminal?.(session);
            } catch (error: unknown) {
                const err = asApiError(error);
                const rawErrMsg = errorMessage(error);
                if (err.code === 'proxy_unavailable' || err.egress_reason) {
                    embeddedProxyStatus = {
                        available: false,
                        egress_reason: err.egress_reason || 'unavailable',
                        note: rawErrMsg,
                    };
                    renderEmbeddedProxyUi();
                    void refreshEmbeddedProxyStatus();
                }
                const msg = '启动失败：' + rawErrMsg;
                setStatus(msg, 'error', { code: err.code, egress_reason: err.egress_reason });
                notify(msg);
            } finally {
                launching = false;
                updateActionButtons();
            }
            return;
        }
        setStatus('正在向 ' + terminalDisplayName(launchSnapshot.terminal) + ' 发送 ' + launchSnapshot.label + ' 启动命令…');
        try {
            const result = await api<LaunchResultResponse>(launchSnapshot.endpoint + '/launch', launchSnapshot.payload);
            rememberRecentDir(dir);
            persistLauncherPrefs({
                tool: launchSnapshot.tool,
                model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ''),
                last_tool: launchSnapshot.tool,
            });
            const termName = terminalDisplayName(result?.terminal || launchSnapshot.terminal) || '终端';
            const msg = '已向 ' + termName + ' 发送 ' + launchSnapshot.label + ' 启动命令';
            setStatus(msg, 'ok');
            notify(msg);
        } catch (error: unknown) {
            const msg = '启动失败：' + errorMessage(error);
            setStatus(msg, 'error');
            notify(msg);
        } finally {
            launching = false;
            updateActionButtons();
        }
    }

    // Event bindings
    for (const btn of toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
        btn.addEventListener('click', () => {
            userPickedTool = true;
            userInteractedTool = true;
            setActiveTool(btn.dataset.tool, { persist: true });
        });
    }

    emptyBtn.addEventListener('click', () => {
        openModelConfig(!hasAnyToolAccount);
    });

    emptyCatBtn?.addEventListener('click', () => {
        callbacks.openCatKeySettings?.();
    });

    chooseDirBtn.addEventListener('click', async () => {
        if (isSshHost()) {
            if (!api) {
                setStatus('远端连接尚未就绪，请稍候重试', 'error');
                return;
            }
            chooseDirBtn.disabled = true;
            try {
                const selected = await openRemoteDirPicker(projectDirInput.value.trim() || undefined);
                if (selected) {
                    projectDirInput.value = selected;
                    writeStorage(STORAGE_DIR_KEY, selected);
                    rememberRecentDir(selected);
                    setStatus('');
                    invalidatePlan();
                    emitQuickLaunchChange();
                    await refreshPreview();
                }
            } catch (error: unknown) {
                setStatus(errorMessage(error), 'error');
            } finally {
                chooseDirBtn.disabled = false;
            }
            return;
        }
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            setStatus('仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径', 'error');
            projectDirInput.focus();
            return;
        }
        chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(projectDirInput.value.trim() || undefined);
            if (selected) {
                projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
                rememberRecentDir(selected);
                setStatus('');
                invalidatePlan();
                emitQuickLaunchChange();
                await refreshPreview();
            }
        } catch (error: unknown) {
            setStatus(errorMessage(error), 'error');
        } finally {
            chooseDirBtn.disabled = false;
        }
    });

    projectDirInput.addEventListener('input', () => {
        if (previewController) {
            previewController.abort();
            previewController = null;
        }
        persistProjectDirToBackend(projectDirInput.value.trim(), { recordRecent: false });
        renderRecentDirs();
        invalidatePlan();
        schedulePreview(240);
    });

    projectDirInput.addEventListener('blur', () => {
        const clean = normalizeDirForStorage(projectDirInput.value);
        persistProjectDirToBackend(clean, { recordRecent: false });
    });

    projectDirInput.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            void refreshPreview({ rememberOnSuccess: true });
        }
    });

    modelSelect.addEventListener('change', () => {
        handleModelSelectionChanged();
    });

    const preventModelPickerBlurWhileOpen = (event: MouseEvent): void => {
        if (modelPickerPanel && !modelPickerPanel.hidden) event.preventDefault();
    };
    modelPickerTrigger?.addEventListener('mousedown', preventModelPickerBlurWhileOpen);
    modelLabel?.addEventListener('mousedown', preventModelPickerBlurWhileOpen);
    modelPickerTrigger?.addEventListener('click', () => openModelPicker());
    modelPickerSearch?.addEventListener('input', () => refreshModelPicker(false));
    modelPickerResults?.addEventListener('click', (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item || item.dataset.value === undefined) return;
        selectModelPickerValue(item.dataset.value);
    });
    modelPickerResults?.addEventListener('pointermove', (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item) return;
        const idx = modelPickerOptions().indexOf(item);
        if (idx >= 0 && idx !== modelPickerActiveIndex) {
            setModelPickerActiveIndex(idx, false);
        }
    });
    modelPickerPanel?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (modelPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setModelPickerActiveIndex(modelPickerActiveIndex + 1, true);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setModelPickerActiveIndex(
                modelPickerActiveIndex < 0 ? 0 : modelPickerActiveIndex - 1,
                true
            );
            return;
        }
        if (event.key === 'Home' && (event.target !== modelPickerSearch || !modelPickerSearch?.value)) {
            event.preventDefault();
            setModelPickerActiveIndex(0, true);
            return;
        }
        if (event.key === 'End' && (event.target !== modelPickerSearch || !modelPickerSearch?.value)) {
            event.preventDefault();
            const opts = modelPickerOptions();
            if (opts.length) setModelPickerActiveIndex(opts.length - 1, true);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const opts = modelPickerOptions();
            const picked = opts[modelPickerActiveIndex] || opts[0];
            if (picked && picked.dataset.value !== undefined) {
                selectModelPickerValue(picked.dataset.value);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeModelPicker(true);
        }
    });
    document.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && modelPickerPanel && !modelPickerPanel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closeModelPicker(true);
        }
    });
    document.addEventListener('pointerdown', (event: PointerEvent) => {
        if (!modelPickerPanel || modelPickerPanel.hidden) return;
        const target = event.target instanceof Node ? event.target : null;
        if (!target) return;
        if (modelPickerWrap?.contains(target) || modelLabel?.contains(target)) return;
        closeModelPicker(false);
    });
    modelPickerWrap?.addEventListener('focusout', (event: FocusEvent) => {
        if (!modelPickerPanel || modelPickerPanel.hidden) return;
        const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
        if (next && !modelPickerWrap.contains(next) && !modelLabel?.contains(next)) {
            closeModelPicker(false);
        }
    });
    window.addEventListener('resize', () => {
        if (modelPickerPanel && !modelPickerPanel.hidden) sizeModelPickerPanel();
    });

    embeddedProxyToggle?.addEventListener('change', () => {
        userToggledEmbeddedProxy = true;
        rememberedEmbeddedProxy = Boolean(embeddedProxyToggle.checked);
        renderEmbeddedProxyUi();
        persistLauncherPrefs({ embedded_proxy: rememberedEmbeddedProxy });
    });

    terminalSelect?.addEventListener('change', () => {
        void selectTerminal(terminalSelect.value);
    });

    async function copyCliInstallCommand(): Promise<void> {
        const cmd = activeCliSpec().installCommand;
        if (!cmd || !cliInstallBtn) return;
        let copied = false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(cmd);
                copied = true;
            } catch {
                // Fall back to textarea selection copy below.
            }
        }
        if (!copied) {
            const ta = document.createElement('textarea');
            ta.value = cmd;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            try {
                ta.focus();
                ta.select();
                copied = Boolean(document.execCommand?.('copy'));
            } catch {
                copied = false;
            } finally {
                ta.remove();
            }
        }
        if (!copied) {
            setStatus('复制失败，请手动执行：' + cmd, 'error');
            return;
        }
        setStatus('已复制安装命令：' + cmd, 'ok');
        window.clearTimeout(cliInstallCopyTimer);
        cliInstallBtn.dataset.copied = 'true';
        cliInstallBtn.replaceChildren(document.createTextNode('已复制'));
        window.modelcatVisuals?.setIcon?.(cliInstallBtn, 'check');
        cliInstallCopyTimer = window.setTimeout(() => {
            delete cliInstallBtn.dataset.copied;
            cliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
            window.modelcatVisuals?.setIcon?.(cliInstallBtn, 'copy');
        }, 2000);
    }

    cliInstallBtn?.addEventListener('click', () => void copyCliInstallCommand());
    cliRecheckBtn?.addEventListener('click', () => void loadTerminals(true, { announceCli: true }));
    cliConnectBtn?.addEventListener('click', () => {
        if (window.modelcatConnections?.openClientConnect) {
            window.modelcatConnections.openClientConnect(cliConnectBtn);
        } else {
            callbacks.openPool?.('all', null);
        }
    });

    refreshTerminalsBtn.addEventListener('click', () => void loadTerminals(true));
    launchBtn.addEventListener('click', () => void launchTerminal());
    copyBtn.addEventListener('click', () => void copyShellCommand());
    inlineCopyBtn?.addEventListener('click', () => void copyShellCommand());
    expandBtn?.addEventListener('click', () => setCmdExpanded(!cmdExpanded));

    readinessAccountBtn?.addEventListener('click', () => {
        openModelConfig(!hasAnyToolAccount);
    });
    readinessDirBtn?.addEventListener('click', () => {
        const canPick = canPickProjectDir() && !chooseDirBtn.hidden;
        if (canPick) {
            chooseDirBtn.click();
        } else {
            projectDirInput.focus();
            projectDirInput.select();
        }
    });
    readinessTerminalBtn?.addEventListener('click', () => {
        if (isRemoteTarget()) {
            copyBtn.focus();
            return;
        }
        if (isActiveCliMissing()) {
            setStatus(`本机未检测到 ${activeCliBin()} 命令，请先安装后点击重新检测`, 'error');
            return;
        }
        if (!hasDetectedAvailableTerminal()) {
            void loadTerminals(true);
            return;
        }
        terminalSelect?.focus();
    });

    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) projectDirInput.value = savedDir;
    renderRecentDirs();
    renderTerminalPills();
    syncModelPickerTrigger();
    updateActionButtons();

    function getQuickLaunchState(): QuickLaunchState {
        const remote = isRemoteTarget();
        const dir = projectDirInput.value;
        const trimmedDir = dir.trim();
        const hasDir = Boolean(trimmedDir);
        const allAuthFailed = isAllAuthFailed();
        const accountReady = isAccountReady();
        const modelMissing = isModelSelectionMissing();
        const cliMissing = !remote && isActiveCliMissing();
        const spec = activeCliSpec();
        const proxyUi = computeEmbeddedProxyState(true);
        const currentModelVal = modelSelect.value;
        const isStale = Boolean(stalePaidFallback && !currentModelVal);
        const selectedItem = isStale ? null : (pickerItemsByValue.get(currentModelVal) ?? null);
        const autoFallbackLabel = '自动（使用 ' + toolLabel() + ' 默认模型）';

        let selectedModelDisplay = autoFallbackLabel;
        let selectedModelBadge = '';
        let selectedModelBadgeTone: 'free' | 'paid' | undefined;
        let selectedModelIsAuto = true;
        if (isStale) {
            selectedModelDisplay = '原模型已离线，请重新选择';
            selectedModelIsAuto = true;
        } else if (selectedItem) {
            selectedModelDisplay = selectedItem.displayName;
            selectedModelBadge = selectedItem.sourceBadge;
            selectedModelBadgeTone = selectedItem.badgeTone;
            selectedModelIsAuto = Boolean(selectedItem.isAuto);
        } else if (currentModelVal) {
            selectedModelDisplay = currentModelVal;
            selectedModelIsAuto = false;
        }

        const modelMissingReason = stalePaidFallback
            ? '原模型已离线，请重新选择'
            : '请先手动选择目标模型';

        let disabledReason = '';
        if (remote) {
            disabledReason = '内置终端仅在本机可用，请前往完整启动器复制命令';
        } else if (allAuthFailed) {
            disabledReason = '所有已启用模型来源均需重新授权';
        } else if (!hasUsableAccount) {
            disabledReason = '请先配置并启用至少一个 ' + toolLabel() + ' 模型来源';
        } else if (modelMissing) {
            disabledReason = modelMissingReason;
        } else if (cliMissing) {
            disabledReason = '本机未检测到 ' + activeCliBin() + ' 命令，请先安装后重试';
        } else if (!hasDir) {
            disabledReason = '请先输入或选择项目目录';
        } else if (!lastValidPlan) {
            disabledReason = previewError || '请等待启动目录校验通过';
        }

        const canLaunch = !remote
            && Boolean(api)
            && accountReady
            && !modelMissing
            && !cliMissing
            && hasDir
            && lastValidPlan
            && !launching;

        const clonedAutoItem: QuickLaunchPickerItem | null = pickerAutoItem ? { ...pickerAutoItem } : null;
        const clonedGroups: QuickLaunchPickerGroup[] = pickerGroups.map(group => ({
            label: group.label,
            items: group.items.map(item => ({ ...item })),
        }));

        const activeErrorText = quickLaunchError || (!remote && hasDir ? previewError : '');

        return {
            activeTool,
            toolLabel: toolLabel(),
            projectDir: dir,
            recentDirs: readRecentDirs(5),
            canPickDir: canPickProjectDir(),
            selectedModel: currentModelVal,
            selectedModelDisplay,
            selectedModelBadge,
            selectedModelBadgeTone,
            selectedModelIsAuto,
            selectedModelStale: isStale,
            pickerAutoItem: clonedAutoItem,
            pickerGroups: clonedGroups,
            embeddedProxyVisible: proxyUi.visible,
            embeddedProxyChecked: proxyUi.checked,
            embeddedProxyDisabled: proxyUi.disabled,
            embeddedProxyBadgeText: proxyUi.badgeVisible ? proxyUi.badgeText : '',
            embeddedProxyBadgeState: proxyUi.badgeState,
            embeddedProxyTitle: proxyUi.boxTitle,
            cliMissing,
            cliMissingText: spec.missingText,
            cliInstallCommand: spec.installCommand || '',
            hasUsableAccount,
            hasAnyToolAccount,
            canLaunch,
            launching,
            disabledReason,
            errorText: activeErrorText,
            errorCode: quickLaunchError ? (quickLaunchErrorCode || undefined) : undefined,
            errorEgressReason: quickLaunchError ? (quickLaunchErrorEgressReason || undefined) : undefined,
            isRemote: remote,
        };
    }

    function prepareQuickLaunch(): void {
        clearQuickLaunchError();
        updateActionButtons();
        if (!isRemoteTarget()) {
            void loadTerminals(terminalsLoaded, { silent: true });
            void refreshEmbeddedProxyStatus();
        }
        if (isRemoteTarget() || projectDirInput.value.trim()) {
            const payloadKey = currentPreviewKey();
            const alreadyValidSame = lastValidPlan && lastPreviewPayloadKey === payloadKey;
            const alreadyInFlightSame = previewLoading && inFlightPreviewPayloadKey === payloadKey;
            if (!alreadyValidSame && !alreadyInFlightSame) {
                void refreshPreview({ preserveValid: true });
            }
        }
        if (isSshHost() && !projectDirInput.value.trim()) {
            void maybePrefillSshHomeDir();
        }
        void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
        emitQuickLaunchChange();
    }

    function setQuickLaunchTool(tool: QuickLaunchToolId): void {
        clearQuickLaunchError();
        userPickedTool = true;
        userInteractedTool = true;
        setActiveTool(tool, { persist: true });
        emitQuickLaunchChange();
    }

    function setQuickLaunchProjectDir(dir: string, opts: { immediate?: boolean } = {}): void {
        clearQuickLaunchError();
        if (previewController) {
            previewController.abort();
            previewController = null;
        }
        const nextVal = String(dir ?? '');
        projectDirInput.value = nextVal;
        const trimmed = nextVal.trim();
        if (opts.immediate && trimmed) {
            rememberRecentDir(trimmed, true);
        } else {
            persistProjectDirToBackend(trimmed, { recordRecent: false });
            renderRecentDirs();
        }
        invalidatePlan();
        if (opts.immediate) {
            void refreshPreview();
        } else {
            schedulePreview(200);
        }
        emitQuickLaunchChange();
    }

    async function pickQuickLaunchDir(): Promise<string | null> {
        if (isSshHost()) {
            if (!api) {
                quickLaunchError = '远端连接尚未就绪，请稍候重试';
                quickLaunchErrorCode = '';
                quickLaunchErrorEgressReason = '';
                emitQuickLaunchChange();
                return null;
            }
            chooseDirBtn.disabled = true;
            try {
                const selected = await openRemoteDirPicker(projectDirInput.value.trim() || undefined);
                if (selected) {
                    clearQuickLaunchError();
                    projectDirInput.value = selected;
                    writeStorage(STORAGE_DIR_KEY, selected);
                    rememberRecentDir(selected);
                    setStatus('');
                    invalidatePlan();
                    emitQuickLaunchChange();
                    await refreshPreview();
                    return selected;
                }
                return null;
            } catch (error: unknown) {
                quickLaunchError = errorMessage(error);
                quickLaunchErrorCode = '';
                quickLaunchErrorEgressReason = '';
                emitQuickLaunchChange();
                return null;
            } finally {
                chooseDirBtn.disabled = false;
            }
        }
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            quickLaunchError = '仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径';
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return null;
        }
        chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(projectDirInput.value.trim() || undefined);
            if (selected) {
                clearQuickLaunchError();
                projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
                rememberRecentDir(selected);
                setStatus('');
                invalidatePlan();
                emitQuickLaunchChange();
                await refreshPreview();
                return selected;
            }
            return null;
        } catch (error: unknown) {
            quickLaunchError = errorMessage(error);
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return null;
        } finally {
            chooseDirBtn.disabled = false;
        }
    }

    function setQuickLaunchModel(value: string): void {
        clearQuickLaunchError();
        modelSelect.value = value;
        handleModelSelectionChanged();
        emitQuickLaunchChange();
    }

    function setQuickLaunchEmbeddedProxy(checked: boolean): void {
        clearQuickLaunchError();
        userToggledEmbeddedProxy = true;
        rememberedEmbeddedProxy = Boolean(checked);
        if (embeddedProxyToggle) {
            embeddedProxyToggle.checked = rememberedEmbeddedProxy;
        }
        renderEmbeddedProxyUi();
        persistLauncherPrefs({ embedded_proxy: rememberedEmbeddedProxy });
        emitQuickLaunchChange();
    }

    async function launchEmbeddedFromQuickLaunch(
        opts: { targetSlotIndex?: number | null } = {}
    ): Promise<QuickLaunchResult> {
        if (!api || launching) {
            return { ok: false, error: launching ? '正在启动中，请稍候' : '本地服务尚未就绪' };
        }
        if (isRemoteTarget()) {
            const msg = '内置终端仅在本机可用，请前往完整启动器复制命令';
            quickLaunchError = msg;
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (!isAccountReady()) {
            const msg = isAllAuthFailed()
                ? '所有已启用模型来源均需重新授权'
                : ('请先配置并启用至少一个 ' + toolLabel() + ' 模型来源');
            quickLaunchError = msg;
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (isModelSelectionMissing()) {
            const msg = stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型';
            quickLaunchError = msg;
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (isActiveCliMissing()) {
            const msg = `本机未检测到 ${activeCliBin()} 命令，请先安装后重试`;
            quickLaunchError = msg;
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        const dir = projectDirInput.value.trim();
        if (!dir) {
            const msg = '请先输入项目目录';
            quickLaunchError = msg;
            quickLaunchErrorCode = '';
            quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }

        const targetSlot = typeof opts.targetSlotIndex === 'number' ? opts.targetSlotIndex : undefined;
        const embeddedProxyEnabled = computeEmbeddedProxyState(true).checked;
        const launchSnapshot = {
            tool: activeTool,
            label: toolLabel(),
            model: modelSelect.value || '',
            allowEmptyAuto: allowEmptyAutoModel,
            embeddedProxy: embeddedProxyEnabled,
            crossPoolAuto: isCrossPoolAutoEffective(),
        };

        clearQuickLaunchError();
        launching = true;
        updateActionButtons();
        try {
            const initialTermSize = window.modelcatTerminal?.estimateSize?.(targetSlot) || { cols: 120, rows: 36 };
            const session = await api<TerminalSessionSummary>('/api/terminal/sessions', {
                tool: launchSnapshot.tool,
                cwd: dir,
                model_id: launchSnapshot.model || null,
                cross_pool_auto: launchSnapshot.crossPoolAuto,
                proxy_enabled: launchSnapshot.embeddedProxy,
                cols: initialTermSize.cols,
                rows: initialTermSize.rows,
            });
            rememberRecentDir(dir);
            persistLauncherPrefs({
                tool: launchSnapshot.tool,
                model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ''),
                last_tool: launchSnapshot.tool,
                embedded_proxy: launchSnapshot.embeddedProxy,
            });
            window.modelcatTerminal?.attachSession?.(session, targetSlot);
            return { ok: true, session };
        } catch (error: unknown) {
            const err = asApiError(error);
            const rawErrMsg = errorMessage(error);
            if (err.code === 'proxy_unavailable' || err.egress_reason) {
                embeddedProxyStatus = {
                    available: false,
                    egress_reason: err.egress_reason || 'unavailable',
                    note: rawErrMsg,
                };
                renderEmbeddedProxyUi();
                void refreshEmbeddedProxyStatus();
            }
            const msg = '启动失败：' + rawErrMsg;
            quickLaunchError = msg;
            quickLaunchErrorCode = err.code || '';
            quickLaunchErrorEgressReason = err.egress_reason || '';
            emitQuickLaunchChange();
            return {
                ok: false,
                error: msg,
                code: err.code,
                egress_reason: err.egress_reason,
            };
        } finally {
            launching = false;
            updateActionButtons();
        }
    }

    function subscribeQuickLaunch(listener: () => void): () => void {
        quickLaunchListeners.add(listener);
        return () => {
            quickLaunchListeners.delete(listener);
        };
    }

    window.modelcatLauncher = {
        configure(call: ApiCallFn, toast?: NotifyFn, opts: LauncherCallbacks = {}): void {
            api = call;
            if (typeof toast === 'function') notify = toast;
            callbacks = opts || {};
            updateActionButtons();
            maybePrewarmLauncher();
        },
        setHostMode(mode: string): void {
            const next = String(mode || '');
            if (next === hostTargetMode) return;
            hostTargetMode = next;
            if (isSshHost()) {
                selectedTerminal = EMBEDDED_TERMINAL_ID;
            }
            invalidatePlan();
            renderTerminalPills();
            updateActionButtons();
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                void refreshPreview();
            }
        },
        sync,
        refresh(): void {
            if (latestSnapshot) sync(latestSnapshot);
            updateActionButtons();
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                const payloadKey = currentPreviewKey();
                const alreadyValidSame = lastValidPlan && lastPreviewPayloadKey === payloadKey;
                const alreadyInFlightSame = previewLoading && inFlightPreviewPayloadKey === payloadKey;
                if (!alreadyValidSame && !alreadyInFlightSame) {
                    void refreshPreview({ preserveValid: true });
                }
            }
        },
        onShow(): void {
            updateActionButtons();
            if (!isRemoteTarget()) {
                void loadTerminals(terminalsLoaded, { silent: true });
                void refreshEmbeddedProxyStatus();
            }
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                const payloadKey = currentPreviewKey();
                const alreadyInFlightSame = previewLoading && inFlightPreviewPayloadKey === payloadKey;
                if (!alreadyInFlightSame) {
                    void refreshPreview({ preserveValid: true });
                }
            }
            void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
        },
        onHide(): void {
            closeModelPicker(false);
        },
        getQuickLaunchState,
        prepareQuickLaunch,
        setQuickLaunchTool,
        setQuickLaunchProjectDir,
        pickQuickLaunchDir,
        setQuickLaunchModel,
        setQuickLaunchEmbeddedProxy,
        launchEmbeddedFromQuickLaunch,
        subscribeQuickLaunch,
    };
}

initLauncher();
