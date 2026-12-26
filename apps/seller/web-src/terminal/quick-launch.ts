import { isNonChatUtilityModel } from '../connections/helpers';
import { buildModelGroups } from '../launcher/models';
import type { LauncherSnapshot } from '../launcher/types';
import type {
    QuickLaunchPickerGroup,
    QuickLaunchPickerItem,
    QuickLaunchState,
    QuickLaunchToolId,
    TerminalSessionSummary,
} from '../types';
import { apiPathForHost, LOCAL_HOST_ID } from './hosts';
import type { TerminalContext, TerminalProxyStatus, TerminalSession } from './types';
import { isProxyStatusRunning, isProxyUnavailableError, pathBasename } from './utils';

interface RemoteQlToolInfo {
    label: string;
    cliBin: string;
    installCmd: string;
    skipPermTitle: string;
}

const REMOTE_QL_TOOL_META: Record<QuickLaunchToolId, RemoteQlToolInfo> = {
    agy: {
        label: 'Antigravity',
        cliBin: 'agy',
        installCmd: 'npm i -g @google/antigravity',
        skipPermTitle: '跳过命令执行和文件修改确认',
    },
    codex: {
        label: 'Codex',
        cliBin: 'codex',
        installCmd: 'npm i -g @openai/codex',
        skipPermTitle: '以完全自动模式启动 Codex',
    },
    claude: {
        label: 'Claude Code',
        cliBin: 'claude',
        installCmd: 'npm i -g @anthropic-ai/claude-code',
        skipPermTitle: '跳过 Claude Code 权限确认',
    },
};

const STORAGE_REMOTE_QL_DIRS_KEY = 'modelcat_remote_ql_dirs_v1';
const REMOTE_QL_MAX_RECENT_DIRS = 6;
const REMOTE_DIR_FILTER_MIN_ENTRIES = 6;

interface RemoteStatusModelEntry {
    id?: unknown;
    name?: unknown;
    display_name?: unknown;
    provider?: unknown;
    source?: unknown;
}

interface RemoteStatusPayload extends LauncherSnapshot {
    available_models?: Array<string | RemoteStatusModelEntry>;
    local_models?: Array<string | RemoteStatusModelEntry>;
    ollama_models?: Array<string | RemoteStatusModelEntry>;
    models?: Array<string | RemoteStatusModelEntry>;
    pool?: {
        models?: Array<string | RemoteStatusModelEntry>;
    };
}

interface RemoteQlHostState {
    hostId: string;
    loading: boolean;
    loadSeq: number;
    launching: boolean;
    activeTool: QuickLaunchToolId;
    projectDir: string;
    homeDir: string;
    launcherDirs: string[];
    selectedModelByTool: Partial<Record<QuickLaunchToolId, string>>;
    skipPermissions: boolean;
    errorText: string;
    statusSnapshot: RemoteStatusPayload | null;
    cliStatus: Partial<Record<QuickLaunchToolId, { installed: boolean; installCommand?: string }>>;
    recentDirs: string[];
}

interface RemoteFilesEntryRaw {
    name?: unknown;
    path?: unknown;
    kind?: unknown;
    is_dir?: unknown;
}

interface RemoteFilesListRaw {
    dir?: unknown;
    parent?: unknown;
    entries?: RemoteFilesEntryRaw[];
}

interface RemoteDirPickerState {
    open: boolean;
    hostId: string;
    connecting: boolean;
    loading: boolean;
    currentDir: string;
    parentDir: string | null;
    entries: Array<{ name: string; path: string }>;
    errorText: string;
    lastRequestedDir: string;
    abort: AbortController | null;
    seq: number;
}

function normalizeRemoteDir(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed === '/') return '/';
    const stripped = trimmed.replace(/\/+$/, '');
    return stripped || '/';
}

function readPersistedRemoteDirsMap(): Record<string, string[]> {
    try {
        const raw = window.localStorage.getItem(STORAGE_REMOTE_QL_DIRS_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const result: Record<string, string[]> = {};
        for (const [hostId, list] of Object.entries(parsed as Record<string, unknown>)) {
            if (!hostId || !Array.isArray(list)) continue;
            const cleaned: string[] = [];
            for (const item of list) {
                const norm = normalizeRemoteDir(item);
                if (norm && !cleaned.includes(norm)) {
                    cleaned.push(norm);
                    if (cleaned.length >= REMOTE_QL_MAX_RECENT_DIRS) break;
                }
            }
            if (cleaned.length) {
                result[hostId] = cleaned;
            }
        }
        return result;
    } catch {
        return {};
    }
}

function loadPersistedRemoteDirs(hostId: string): string[] {
    if (!hostId) return [];
    const map = readPersistedRemoteDirsMap();
    return map[hostId] ? [...map[hostId]] : [];
}

function savePersistedRemoteDir(hostId: string, rawDir: string): string[] {
    const clean = normalizeRemoteDir(rawDir);
    if (!hostId || !clean) return loadPersistedRemoteDirs(hostId);
    const map = readPersistedRemoteDirsMap();
    const existing = map[hostId] || [];
    const next = [clean, ...existing.filter(d => d !== clean)].slice(0, REMOTE_QL_MAX_RECENT_DIRS);
    map[hostId] = next;
    try {
        window.localStorage.setItem(STORAGE_REMOTE_QL_DIRS_KEY, JSON.stringify(map));
    } catch {
        // Ignore storage quota or privacy-mode errors.
    }
    return next;
}

function mergeRemoteRecentDirs(...lists: Array<readonly string[]>): string[] {
    const merged: string[] = [];
    for (const list of lists) {
        for (const raw of list) {
            const norm = normalizeRemoteDir(raw);
            if (!norm || merged.includes(norm)) continue;
            merged.push(norm);
            if (merged.length >= REMOTE_QL_MAX_RECENT_DIRS) {
                return merged;
            }
        }
    }
    return merged;
}

function createRemoteDirFolderIcon(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'term-ql-rdir-item-icon');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute(
        'd',
        'M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.85c.35 0 .68.15.92.41l.76.84c.24.26.57.41.92.41h3.55a1.25 1.25 0 0 1 1.25 1.25v5.84A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z'
    );
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '1.3');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);
    return svg;
}

function flatRemoteModelMatchesTool(
    modelId: string,
    tool: QuickLaunchToolId,
    explicitProvider = ''
): boolean {
    const clean = modelId.replace(/^models\//, '').trim().toLowerCase();
    const prov = explicitProvider.trim().toLowerCase();
    if (!clean) return false;
    if (clean.startsWith('ollama/') || prov.includes('ollama')) {
        return tool === 'codex';
    }
    if (tool === 'agy') {
        return clean.includes('gemini')
            || prov.includes('gemini')
            || prov.includes('antigravity')
            || prov.includes('google');
    }
    if (tool === 'codex') {
        return /(^|\/)(gpt-|codex|o[134](-|$))/.test(clean)
            || prov.includes('openai')
            || prov.includes('codex');
    }
    if (tool === 'claude') {
        return clean.includes('claude')
            || prov.includes('claude')
            || prov.includes('anthropic');
    }
    return false;
}

function classifyRemoteModelGroup(id: string, explicitGroup?: string): string {
    const cleanExplicit = String(explicitGroup || '').trim();
    if (cleanExplicit) return cleanExplicit;
    const lower = id.toLowerCase();
    if (lower.includes('gemini')) return 'Gemini / Antigravity';
    if (lower.includes('claude')) return 'Claude';
    if (/(^|\/)(gpt-|codex|o[134](-|$))/.test(lower)) return 'OpenAI / Codex';
    return '远端可用模型';
}

function remoteModelGroupPriority(groupLabel: string, tool: QuickLaunchToolId): number {
    if (groupLabel === '远端直连模型') return 0;
    if (groupLabel === '云端自用') return 1;
    if (groupLabel === '云端计费') return 2;
    if (groupLabel === '指定账号') return 3;
    const lower = groupLabel.toLowerCase();
    if (tool === 'agy' && (lower.includes('gemini') || lower.includes('antigravity'))) return 4;
    if (tool === 'codex' && (lower.includes('codex') || lower.includes('openai'))) return 4;
    if (tool === 'claude' && lower.includes('claude')) return 4;
    if (groupLabel === '本地模型 (Ollama)') return 6;
    if (groupLabel === '远端可用模型') return 7;
    return 5;
}

function buildRemotePickerGroups(
    remote: RemoteQlHostState,
    hostLabel: string
): { pickerGroups: QuickLaunchPickerGroup[]; allItems: QuickLaunchPickerItem[] } {
    const snapshot = remote.statusSnapshot;
    if (!snapshot) return { pickerGroups: [], allItems: [] };

    const groupsMap = new Map<string, QuickLaunchPickerItem[]>();
    const seenValues = new Set<string>();
    const seenNames = new Set<string>();

    const pushItem = (groupLabel: string, item: QuickLaunchPickerItem): void => {
        const valKey = item.value.trim();
        const nameKey = item.displayName.trim().toLowerCase();
        if (!valKey || seenValues.has(valKey)) return;
        seenValues.add(valKey);
        if (nameKey) seenNames.add(nameKey);
        const list = groupsMap.get(groupLabel) || [];
        list.push(item);
        groupsMap.set(groupLabel, list);
    };

    const hasStructuredSources = (Array.isArray(snapshot.connections) && snapshot.connections.length > 0)
        || Boolean(snapshot.claude_api && Array.isArray(snapshot.claude_api.models) && snapshot.claude_api.models.length > 0);
    if (hasStructuredSources) {
        const structured = buildModelGroups(snapshot, remote.activeTool);
        for (const item of structured.pooledItems) {
            pushItem('远端直连模型', {
                value: item.value,
                displayName: item.displayName,
                sourceBadge: item.sourceBadge || hostLabel,
                groupLabel: '远端直连模型',
                searchExtra: item.searchExtra,
                isAuto: false,
            });
        }
        for (const item of structured.catSelfFreeItems) {
            pushItem('云端自用', {
                value: item.value,
                displayName: item.displayName,
                sourceBadge: item.sourceBadge || '自用',
                badgeTone: 'free',
                groupLabel: '云端自用',
                isAuto: false,
            });
        }
        for (const item of structured.catPaidItems) {
            pushItem('云端计费', {
                value: item.value,
                displayName: item.displayName,
                sourceBadge: item.sourceBadge || '按量',
                badgeTone: 'paid',
                groupLabel: '云端计费',
                isAuto: false,
            });
        }
        for (const item of structured.pinnedItems) {
            pushItem('指定账号', {
                value: item.value,
                displayName: item.displayName,
                sourceBadge: item.sourceBadge || hostLabel,
                groupLabel: '指定账号',
                isAuto: false,
            });
        }
    } else {
        const ingestFlatList = (
            list: Array<string | RemoteStatusModelEntry> | undefined,
            fallbackGroup?: string
        ): void => {
            if (!Array.isArray(list)) return;
            for (const raw of list) {
                if (typeof raw === 'string') {
                    const rawId = raw.trim();
                    if (!rawId || isNonChatUtilityModel(rawId)) continue;
                    const displayName = rawId.replace(/^models\//, '').trim() || rawId;
                    if (!flatRemoteModelMatchesTool(displayName, remote.activeTool, fallbackGroup)) continue;
                    if (seenValues.has(rawId) || seenNames.has(displayName.toLowerCase())) continue;
                    const groupLabel = classifyRemoteModelGroup(displayName, fallbackGroup);
                    pushItem(groupLabel, {
                        value: displayName,
                        displayName,
                        sourceBadge: hostLabel,
                        groupLabel,
                        isAuto: false,
                    });
                    continue;
                }
                if (raw && typeof raw === 'object') {
                    const rawId = String(raw.id || raw.name || '').trim();
                    if (!rawId || isNonChatUtilityModel(rawId)) continue;
                    const displayName = String(raw.display_name || raw.name || rawId)
                        .replace(/^models\//, '')
                        .trim() || rawId;
                    const explicitGroup = String(raw.provider || raw.source || fallbackGroup || '').trim();
                    if (!flatRemoteModelMatchesTool(displayName, remote.activeTool, explicitGroup)) continue;
                    if (seenValues.has(rawId) || seenNames.has(displayName.toLowerCase())) continue;
                    const groupLabel = classifyRemoteModelGroup(displayName, explicitGroup);
                    pushItem(groupLabel, {
                        value: rawId,
                        displayName,
                        sourceBadge: String(raw.source || hostLabel).trim() || hostLabel,
                        groupLabel,
                        isAuto: false,
                    });
                }
            }
        };

        ingestFlatList(snapshot.available_models);
        ingestFlatList(snapshot.local_models);
        if (remote.activeTool === 'codex') {
            ingestFlatList(snapshot.ollama_models, '本地模型 (Ollama)');
        }
        ingestFlatList(snapshot.models);
        ingestFlatList(snapshot.pool?.models);
    }

    const pickerGroups: QuickLaunchPickerGroup[] = Array.from(groupsMap.entries())
        .sort(([a], [b]) => {
            const pa = remoteModelGroupPriority(a, remote.activeTool);
            const pb = remoteModelGroupPriority(b, remote.activeTool);
            if (pa !== pb) return pa - pb;
            return a.localeCompare(b, 'zh-CN');
        })
        .map(([label, items]) => ({
            id: label,
            label,
            items,
        }));

    const allItems = pickerGroups.flatMap(g => g.items);
    return { pickerGroups, allItems };
}

export function registerQuickLaunch(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    const remoteQlByHost = new Map<string, RemoteQlHostState>();

    const rdir: RemoteDirPickerState = {
        open: false,
        hostId: '',
        connecting: false,
        loading: false,
        currentDir: '',
        parentDir: null,
        entries: [],
        errorText: '',
        lastRequestedDir: '',
        abort: null,
        seq: 0,
    };

    const qlCardEl = dom.qlOverlayEl?.querySelector<HTMLElement>('.term-ql-card') ?? null;

    function isRemoteTargetHost(): boolean {
        return actions.getSelectedTargetHostId() !== LOCAL_HOST_ID;
    }

    function getOpenSessionDirsForHost(hostId: string): string[] {
        const dirs: string[] = [];
        for (const sid of state.sessionsOrder) {
            const tab = state.tabs.get(sid);
            if (tab && tab.hostId === hostId && tab.session.cwd) {
                const norm = normalizeRemoteDir(tab.session.cwd);
                if (norm && !dirs.includes(norm)) {
                    dirs.push(norm);
                }
            }
        }
        return dirs;
    }

    function syncRemoteRecentDirs(remote: RemoteQlHostState): void {
        const persisted = loadPersistedRemoteDirs(remote.hostId);
        const sessionDirs = getOpenSessionDirsForHost(remote.hostId);
        const homeList = remote.homeDir ? [remote.homeDir] : [];
        remote.recentDirs = mergeRemoteRecentDirs(
            persisted,
            sessionDirs,
            remote.launcherDirs,
            homeList
        );
        if (!remote.projectDir.trim() && remote.recentDirs.length > 0) {
            remote.projectDir = remote.recentDirs[0];
        }
    }

    function getOrCreateRemoteQl(hostId: string): RemoteQlHostState {
        let entry = remoteQlByHost.get(hostId);
        if (!entry) {
            entry = {
                hostId,
                loading: false,
                loadSeq: 0,
                launching: false,
                activeTool: 'agy',
                projectDir: '',
                homeDir: '',
                launcherDirs: [],
                selectedModelByTool: {},
                skipPermissions: false,
                errorText: '',
                statusSnapshot: null,
                cliStatus: {},
                recentDirs: [],
            };
            remoteQlByHost.set(hostId, entry);
        }
        syncRemoteRecentDirs(entry);
        return entry;
    }

    function buildRemoteQuickLaunchState(hostId: string): QuickLaunchState {
        const remote = getOrCreateRemoteQl(hostId);
        const toolMeta = REMOTE_QL_TOOL_META[remote.activeTool];
        const cli = remote.cliStatus[remote.activeTool];
        const cliMissing = Boolean(cli && !cli.installed);
        const hostLabel = actions.getHostLabel(hostId);
        const compactHostLabel = actions.getCompactHostLabel(hostId);
        const hostInfo = actions.getHostById(hostId);
        const { pickerGroups, allItems } = buildRemotePickerGroups(remote, compactHostLabel);
        const rawSelectedModel = remote.selectedModelByTool[remote.activeTool] || '';
        const selectedModelObj = rawSelectedModel
            ? allItems.find(m => m.value === rawSelectedModel) || null
            : null;
        const autoLabel = `自动（使用 ${toolMeta.label} 默认模型）`;
        const autoItem: QuickLaunchPickerItem = {
            value: '',
            displayName: autoLabel,
            sourceBadge: compactHostLabel,
            groupLabel: '',
            isAuto: true,
        };
        const dirReady = Boolean(remote.projectDir.trim());
        const canLaunch = !remote.loading && !remote.launching && !cliMissing && dirReady && Boolean(hostInfo?.connected);
        let disabledReason = '';
        if (remote.loading) disabledReason = `正在连接并读取 ${hostLabel} 配置…`;
        else if (!hostInfo?.connected) disabledReason = `${hostLabel} 尚未连接`;
        else if (cliMissing) disabledReason = `${hostLabel} 未检测到 ${toolMeta.cliBin}`;
        else if (!dirReady) disabledReason = '请先输入或浏览远端主机目录';

        return {
            activeTool: remote.activeTool,
            toolLabel: toolMeta.label,
            projectDir: remote.projectDir,
            recentDirs: remote.recentDirs,
            canPickDir: true,
            isRemote: false,
            hasUsableAccount: true,
            hasAnyToolAccount: true,
            launching: remote.launching,
            canLaunch,
            disabledReason,
            skipPermissions: remote.skipPermissions,
            skipPermissionsTitle: toolMeta.skipPermTitle,
            cliMissing,
            cliMissingText: cliMissing ? `${hostLabel} 未检测到 ${toolMeta.cliBin} 命令` : '',
            cliInstallCommand: cli?.installCommand || toolMeta.installCmd,
            errorText: remote.errorText,
            errorCode: '',
            errorEgressReason: '',
            selectedModel: selectedModelObj ? selectedModelObj.value : '',
            selectedModelDisplay: selectedModelObj ? selectedModelObj.displayName : autoLabel,
            selectedModelBadge: selectedModelObj ? selectedModelObj.sourceBadge : compactHostLabel,
            selectedModelBadgeTone: selectedModelObj?.badgeTone,
            selectedModelIsAuto: !selectedModelObj,
            selectedModelStale: false,
            pickerAutoItem: autoItem,
            pickerGroups,
        };
    }

    async function loadRemoteQuickLaunchInfo(
        hostId: string,
        opts: { showLoading?: boolean } = {}
    ): Promise<void> {
        if (!state.api) return;
        const remote = getOrCreateRemoteQl(hostId);
        const seq = ++remote.loadSeq;
        const showLoading = opts.showLoading !== false;
        if (showLoading) {
            remote.loading = true;
            remote.errorText = '';
            if (actions.getSelectedTargetHostId() === hostId) {
                renderQuickLaunch();
            }
        }

        try {
            const connected = await actions.ensureHostConnected(hostId);
            if (remote.loadSeq !== seq) return;
            if (!connected.ok) {
                remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(hostId)}`;
                return;
            }

            const [termRes, statusRes, filesRes] = await Promise.allSettled([
                state.api<{
                    cli_tools?: Record<string, { installed?: boolean; install_command?: string }>;
                    cli?: Record<string, { installed?: boolean; install_command?: string }>;
                    tools?: Record<string, { installed?: boolean; install_command?: string }>;
                    last_project_dir?: string;
                    recent_projects?: string[];
                }>(apiPathForHost(hostId, '/api/launcher/terminals')),
                state.api<RemoteStatusPayload>(apiPathForHost(hostId, '/api/status')),
                state.api<{ dir?: string }>(apiPathForHost(hostId, '/api/terminal/files?limit=1')),
            ]);
            if (remote.loadSeq !== seq) return;

            if (termRes.status === 'fulfilled' && termRes.value) {
                const rawMap = termRes.value.cli_tools || termRes.value.cli || termRes.value.tools || {};
                for (const tid of ['agy', 'codex', 'claude'] as const) {
                    const info = rawMap[tid];
                    if (info && typeof info.installed === 'boolean') {
                        remote.cliStatus[tid] = {
                            installed: info.installed,
                            installCommand: info.install_command,
                        };
                    }
                }
                const launcherDirs: string[] = [];
                const lastDir = normalizeRemoteDir(termRes.value.last_project_dir);
                if (lastDir) launcherDirs.push(lastDir);
                if (Array.isArray(termRes.value.recent_projects)) {
                    for (const item of termRes.value.recent_projects) {
                        const norm = normalizeRemoteDir(item);
                        if (norm && !launcherDirs.includes(norm)) {
                            launcherDirs.push(norm);
                        }
                    }
                }
                remote.launcherDirs = launcherDirs;
            }

            if (statusRes.status === 'fulfilled' && statusRes.value) {
                remote.statusSnapshot = statusRes.value;
            }

            if (filesRes.status === 'fulfilled' && filesRes.value?.dir) {
                const dir = normalizeRemoteDir(filesRes.value.dir);
                if (dir) {
                    remote.homeDir = dir;
                }
            }

            syncRemoteRecentDirs(remote);
        } finally {
            if (remote.loadSeq === seq) {
                remote.loading = false;
                if (actions.getSelectedTargetHostId() === hostId) {
                    renderQuickLaunch();
                }
            }
        }
    }

    function isQlRemoteDirPickerOpen(): boolean {
        return rdir.open && Boolean(dom.qlRemoteDirEl && !dom.qlRemoteDirEl.hidden);
    }

    function renderRemoteDirPicker(): void {
        if (!dom.qlRemoteDirEl) return;
        const isOpen = rdir.open;
        dom.qlRemoteDirEl.hidden = !isOpen;
        if (qlCardEl) {
            if (isOpen) qlCardEl.dataset.dirPickerOpen = 'true';
            else delete qlCardEl.dataset.dirPickerOpen;
        }
        if (dom.qlChooseDirBtn && isRemoteTargetHost()) {
            dom.qlChooseDirBtn.setAttribute('aria-expanded', String(isOpen));
        }
        if (!isOpen) return;

        const remote = getOrCreateRemoteQl(rdir.hostId);
        const busy = rdir.connecting || rdir.loading;
        const displayPath = rdir.currentDir || '—';

        if (dom.qlRemoteDirPathEl) {
            let bdi = dom.qlRemoteDirPathEl.querySelector('bdi');
            if (!bdi) {
                bdi = document.createElement('bdi');
                dom.qlRemoteDirPathEl.replaceChildren(bdi);
            }
            bdi.textContent = displayPath;
            dom.qlRemoteDirPathEl.title = rdir.currentDir || '';
        }

        if (dom.qlRemoteDirUpBtn) {
            dom.qlRemoteDirUpBtn.disabled = busy || !rdir.parentDir;
        }
        if (dom.qlRemoteDirHomeBtn) {
            const atHome = Boolean(remote.homeDir) && rdir.currentDir === remote.homeDir;
            dom.qlRemoteDirHomeBtn.setAttribute('aria-pressed', String(atHome));
            dom.qlRemoteDirHomeBtn.disabled = busy;
        }
        if (dom.qlRemoteDirRefreshBtn) {
            dom.qlRemoteDirRefreshBtn.disabled = busy;
        }
        if (dom.qlRemoteDirSelectBtn) {
            dom.qlRemoteDirSelectBtn.disabled = busy || !rdir.currentDir;
        }

        const filterQuery = (dom.qlRemoteDirFilterInput?.value || '').trim().toLowerCase();
        if (dom.qlRemoteDirFilterInput) {
            const shouldShowFilter = !busy && (
                rdir.entries.length >= REMOTE_DIR_FILTER_MIN_ENTRIES || filterQuery.length > 0
            );
            dom.qlRemoteDirFilterInput.hidden = !shouldShowFilter;
            dom.qlRemoteDirFilterInput.disabled = busy;
        }

        if (dom.qlRemoteDirErrorEl) {
            dom.qlRemoteDirErrorEl.replaceChildren();
            const err = rdir.errorText.trim();
            dom.qlRemoteDirErrorEl.hidden = !err;
            if (err) {
                const span = document.createElement('span');
                span.textContent = err;
                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'egress-inline-link term-ql-retry-btn';
                retryBtn.textContent = '重试';
                retryBtn.addEventListener('click', () => {
                    void loadRemoteDir(rdir.lastRequestedDir, { fallbackHome: false });
                });
                dom.qlRemoteDirErrorEl.append(span, retryBtn);
            }
        }

        if (!dom.qlRemoteDirListEl) return;
        dom.qlRemoteDirListEl.replaceChildren();

        if (rdir.connecting) {
            const empty = document.createElement('div');
            empty.className = 'term-ql-rdir-empty';
            empty.textContent = `正在连接 ${actions.getHostLabel(rdir.hostId)}…`;
            dom.qlRemoteDirListEl.append(empty);
            if (dom.qlRemoteDirCountEl) dom.qlRemoteDirCountEl.textContent = '';
            return;
        }

        if (rdir.loading) {
            const empty = document.createElement('div');
            empty.className = 'term-ql-rdir-empty';
            empty.textContent = '正在读取远端目录…';
            dom.qlRemoteDirListEl.append(empty);
            if (dom.qlRemoteDirCountEl) dom.qlRemoteDirCountEl.textContent = '';
            return;
        }

        const filtered = filterQuery
            ? rdir.entries.filter(entry => entry.name.toLowerCase().includes(filterQuery))
            : rdir.entries;

        if (dom.qlRemoteDirCountEl) {
            if (!rdir.entries.length) {
                dom.qlRemoteDirCountEl.textContent = '0 个子目录';
            } else if (filterQuery) {
                dom.qlRemoteDirCountEl.textContent = `匹配 ${filtered.length} / ${rdir.entries.length} 个子目录`;
            } else {
                dom.qlRemoteDirCountEl.textContent = `${rdir.entries.length} 个子目录`;
            }
        }

        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'term-ql-rdir-empty';
            empty.textContent = filterQuery ? '没有匹配的子目录' : '当前目录没有子目录';
            dom.qlRemoteDirListEl.append(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const entry of filtered) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'term-ql-rdir-item';
            item.setAttribute('role', 'option');
            item.dataset.path = entry.path;
            item.title = entry.path;

            const main = document.createElement('span');
            main.className = 'term-ql-rdir-item-main';
            const nameEl = document.createElement('span');
            nameEl.className = 'term-ql-rdir-item-name';
            nameEl.textContent = entry.name;
            main.append(createRemoteDirFolderIcon(), nameEl);

            const chevron = document.createElement('span');
            chevron.className = 'term-ql-rdir-item-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            chevron.textContent = '›';

            item.append(main, chevron);
            item.addEventListener('click', () => {
                void loadRemoteDir(entry.path, { fallbackHome: false });
            });
            frag.append(item);
        }
        dom.qlRemoteDirListEl.append(frag);
    }

    function closeQlRemoteDirPicker(restoreFocus = false): void {
        const wasOpen = rdir.open;
        if (rdir.abort) {
            rdir.abort.abort();
            rdir.abort = null;
        }
        rdir.seq += 1;
        rdir.open = false;
        rdir.hostId = '';
        rdir.connecting = false;
        rdir.loading = false;
        rdir.currentDir = '';
        rdir.parentDir = null;
        rdir.entries = [];
        rdir.errorText = '';
        rdir.lastRequestedDir = '';
        if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = '';
        renderRemoteDirPicker();
        if (wasOpen && state.quickLaunchOpen) {
            actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
        if (wasOpen && restoreFocus && dom.qlChooseDirBtn && !dom.qlChooseDirBtn.disabled) {
            dom.qlChooseDirBtn.focus({ preventScroll: true });
        }
    }

    async function loadRemoteDir(dirPath: string, opts: { fallbackHome?: boolean } = {}): Promise<void> {
        if (!state.api || !rdir.open || !rdir.hostId) return;
        if (rdir.abort) {
            rdir.abort.abort();
            rdir.abort = null;
        }
        const hostId = rdir.hostId;
        const seq = ++rdir.seq;
        const controller = new AbortController();
        rdir.abort = controller;
        rdir.loading = true;
        rdir.errorText = '';
        rdir.lastRequestedDir = dirPath;
        renderRemoteDirPicker();

        try {
            const qs = new URLSearchParams({ limit: '500' });
            const trimmed = dirPath.trim();
            if (trimmed) qs.set('dir', trimmed);
            const data = await state.api<RemoteFilesListRaw>(
                `${apiPathForHost(hostId, '/api/terminal/files')}?${qs.toString()}`,
                undefined,
                controller.signal
            );
            if (controller.signal.aborted || seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) {
                return;
            }
            const resolvedDir = normalizeRemoteDir(data?.dir) || normalizeRemoteDir(trimmed);
            rdir.currentDir = resolvedDir;
            const remote = getOrCreateRemoteQl(hostId);
            if (!trimmed && resolvedDir) {
                remote.homeDir = resolvedDir;
                syncRemoteRecentDirs(remote);
            }
            const parent = normalizeRemoteDir(data?.parent);
            rdir.parentDir = parent && parent !== resolvedDir ? parent : null;
            const rawEntries = Array.isArray(data?.entries) ? data.entries : [];
            rdir.entries = rawEntries
                .filter((entry): entry is RemoteFilesEntryRaw => {
                    if (!entry || typeof entry !== 'object') return false;
                    const isDir = entry.kind === 'dir' || entry.is_dir === true;
                    return (
                        isDir
                        && typeof entry.name === 'string'
                        && entry.name.trim().length > 0
                        && typeof entry.path === 'string'
                        && entry.path.trim().length > 0
                    );
                })
                .map(entry => ({
                    name: String(entry.name),
                    path: normalizeRemoteDir(entry.path),
                }))
                .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = '';
            rdir.loading = false;
            renderRemoteDirPicker();
        } catch (err: unknown) {
            if (controller.signal.aborted || seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) {
                return;
            }
            if (opts.fallbackHome && dirPath.trim()) {
                rdir.abort = null;
                rdir.loading = false;
                await loadRemoteDir('', { fallbackHome: false });
                return;
            }
            rdir.loading = false;
            const msg = err instanceof Error ? err.message : String(err || '未知错误');
            rdir.errorText = `无法读取目录：${msg}`;
            renderRemoteDirPicker();
        } finally {
            if (rdir.abort === controller) {
                rdir.abort = null;
            }
        }
    }

    async function openOrToggleRemoteDirPicker(): Promise<void> {
        const hostId = actions.getSelectedTargetHostId();
        if (hostId === LOCAL_HOST_ID || !dom.qlRemoteDirEl) return;
        if (rdir.open && rdir.hostId === hostId) {
            closeQlRemoteDirPicker(true);
            return;
        }
        closeQlModelPicker(false);
        if (rdir.abort) {
            rdir.abort.abort();
            rdir.abort = null;
        }
        const seq = ++rdir.seq;
        rdir.open = true;
        rdir.hostId = hostId;
        rdir.connecting = false;
        rdir.loading = false;
        rdir.currentDir = '';
        rdir.parentDir = null;
        rdir.entries = [];
        rdir.errorText = '';
        rdir.lastRequestedDir = '';
        if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = '';

        const remote = getOrCreateRemoteQl(hostId);
        const hostInfo = actions.getHostById(hostId);
        if (!hostInfo?.connected) {
            rdir.connecting = true;
            renderRemoteDirPicker();
            actions.scheduleNativeLayoutSync?.({ immediate: true });
            const connected = await actions.ensureHostConnected(hostId);
            if (seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) return;
            rdir.connecting = false;
            if (!connected.ok) {
                remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(hostId)}`;
                closeQlRemoteDirPicker(false);
                renderQuickLaunch();
                return;
            }
            remote.errorText = '';
            if (!remote.statusSnapshot) {
                void loadRemoteQuickLaunchInfo(hostId, { showLoading: false });
            }
            renderQuickLaunch();
        }

        const initialDir = remote.projectDir.trim() || remote.homeDir || '';
        await loadRemoteDir(initialDir, { fallbackHome: true });
        if (state.quickLaunchOpen) {
            actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
    }

    function selectCurrentRemoteDir(): void {
        if (!rdir.open || !rdir.hostId || rdir.loading || rdir.connecting || !rdir.currentDir) return;
        const hostId = rdir.hostId;
        const chosenDir = normalizeRemoteDir(rdir.currentDir);
        if (!chosenDir) return;
        const remote = getOrCreateRemoteQl(hostId);
        remote.projectDir = chosenDir;
        remote.errorText = '';
        savePersistedRemoteDir(hostId, chosenDir);
        syncRemoteRecentDirs(remote);
        state.qlLastRecentSig = '';
        closeQlRemoteDirPicker(false);
        renderQuickLaunch();
    }

    function isQlModelPickerOpen(): boolean {
        return Boolean(dom.qlModelPanel && !dom.qlModelPanel.hidden);
    }

    function qlModelPickerOptions(): HTMLButtonElement[] {
        if (!dom.qlModelResults) return [];
        return [...dom.qlModelResults.querySelectorAll<HTMLButtonElement>('.launcher-model-option')];
    }

    function setQlModelActiveIndex(nextIndex: number, scrollIntoView = true): void {
        if (!dom.qlModelSearch) return;
        const options = qlModelPickerOptions();
        if (!options.length) {
            state.qlModelActiveIndex = -1;
            dom.qlModelSearch.removeAttribute('aria-activedescendant');
            return;
        }
        const clamped = ((nextIndex % options.length) + options.length) % options.length;
        state.qlModelActiveIndex = clamped;
        for (let i = 0; i < options.length; i++) {
            options[i].toggleAttribute('data-active', i === clamped);
        }
        const activeOption = options[clamped];
        dom.qlModelSearch.setAttribute('aria-activedescendant', activeOption.id);
        if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
    }

    function sizeQlModelPickerPanel(): void {
        if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelResults || dom.qlModelPanel.hidden) return;
        const triggerRect = dom.qlModelTrigger.getBoundingClientRect();
        const rootRect = dom.root.getBoundingClientRect();
        const topBound = rootRect.height > 0 ? rootRect.top : 0;
        const bottomBound = rootRect.height > 0
            ? rootRect.bottom
            : (window.innerHeight || document.documentElement.clientHeight || 0);
        if (!bottomBound || (!triggerRect.top && !triggerRect.bottom)) return;
        const spaceBelow = Math.floor(bottomBound - triggerRect.bottom - 12);
        const spaceAbove = Math.floor(triggerRect.top - topBound - 12);
        const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
        dom.qlModelPanel.dataset.placement = openAbove ? 'top' : 'bottom';
        const availableSpace = openAbove ? spaceAbove : spaceBelow;
        const chromeHeight = 64;
        const maxHeight = Math.max(96, Math.min(320, availableSpace - chromeHeight));
        dom.qlModelResults.style.maxHeight = maxHeight + 'px';
        if (state.quickLaunchOpen) {
            actions.scheduleNativeLayoutSync?.();
        }
    }

    function closeQlModelPicker(restoreFocus = false): void {
        if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelResults || !dom.qlModelSearch) return;
        const wasOpen = !dom.qlModelPanel.hidden;
        dom.qlModelPanel.hidden = true;
        delete dom.qlModelPanel.dataset.placement;
        dom.qlModelResults.style.maxHeight = '';
        dom.qlModelTrigger.setAttribute('aria-expanded', 'false');
        dom.qlModelSearch.removeAttribute('aria-activedescendant');
        state.qlModelActiveIndex = -1;
        if (wasOpen && state.quickLaunchOpen) {
            actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
        if (wasOpen && restoreFocus && !dom.qlModelTrigger.disabled) {
            dom.qlModelTrigger.focus({ preventScroll: true });
        }
    }

    function renderQlModelOption(
        item: QuickLaunchPickerItem,
        optionSeq: number,
        isSelected: boolean
    ): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.tabIndex = -1;
        btn.className = 'launcher-model-option';
        btn.id = 'term-ql-model-opt-' + optionSeq;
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

    function refreshQlModelPicker(preferSelected = false): void {
        if (!dom.qlModelPanel || !dom.qlModelSearch || !dom.qlModelResults || dom.qlModelPanel.hidden || !state.qlLastState) return;
        const qlState = state.qlLastState;
        const prevActiveBtn = preferSelected ? null : (qlModelPickerOptions()[state.qlModelActiveIndex] ?? null);
        const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== undefined);
        const prevActiveVal = hasPrevActive ? (prevActiveBtn?.dataset.value ?? '') : '';
        const rawQuery = dom.qlModelSearch.value.trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
        const selectedVal = qlState.selectedModelStale && !qlState.selectedModel ? null : qlState.selectedModel;

        const matchesTokens = (item: QuickLaunchPickerItem): boolean => {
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

        if (qlState.pickerAutoItem && matchesTokens(qlState.pickerAutoItem)) {
            const isSelected = selectedVal === '';
            if (isSelected) selectedOptionIndex = optionSeq;
            if (hasPrevActive && prevActiveVal === '') preservedActiveIndex = optionSeq;
            const autoWrap = document.createElement('div');
            autoWrap.className = 'launcher-model-group launcher-model-group-auto';
            autoWrap.append(renderQlModelOption(qlState.pickerAutoItem, optionSeq, isSelected));
            optionSeq += 1;
            content.append(autoWrap);
        }

        for (const groupSpec of qlState.pickerGroups) {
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
                groupEl.append(renderQlModelOption(item, optionSeq, isSelected));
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

        dom.qlModelResults.replaceChildren(content);
        sizeQlModelPickerPanel();
        if (!optionSeq) {
            setQlModelActiveIndex(-1, false);
            return;
        }
        const targetIdx = preservedActiveIndex >= 0
            ? preservedActiveIndex
            : ((preferSelected || !tokens.length) && selectedOptionIndex >= 0
                ? selectedOptionIndex
                : 0);
        setQlModelActiveIndex(targetIdx, preferSelected);
    }

    function openQlModelPicker(): void {
        if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelSearch || dom.qlModelTrigger.disabled) return;
        if (!dom.qlModelPanel.hidden) {
            closeQlModelPicker(true);
            return;
        }
        closeQlRemoteDirPicker(false);
        dom.qlModelSearch.value = '';
        dom.qlModelPanel.hidden = false;
        dom.qlModelTrigger.setAttribute('aria-expanded', 'true');
        refreshQlModelPicker(true);
        actions.scheduleNativeLayoutSync?.({ immediate: true });
        dom.qlModelSearch.focus({ preventScroll: true });
    }

    function selectQlModelValue(value: string): void {
        if (isRemoteTargetHost()) {
            const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
            remote.selectedModelByTool[remote.activeTool] = value;
            closeQlModelPicker(true);
            renderQuickLaunch();
            return;
        }
        window.modelcatLauncher?.setQuickLaunchModel?.(value);
        closeQlModelPicker(true);
        renderQuickLaunch();
    }

    function normalizeDirForChipMatch(value: string): string {
        const clean = String(value || '').trim();
        if (!clean) return '';
        return clean === '/' ? '/' : clean.replace(/\/+$/, '');
    }

    function renderQlRecentDirs(qlState: QuickLaunchState): void {
        if (!dom.qlRecentDirsEl) return;
        const recent = qlState.recentDirs.slice(0, REMOTE_QL_MAX_RECENT_DIRS);
        const current = normalizeDirForChipMatch(qlState.projectDir);
        const sig = JSON.stringify([current, recent, qlState.launching]);
        if (sig === state.qlLastRecentSig) return;
        state.qlLastRecentSig = sig;
        dom.qlRecentDirsEl.replaceChildren();
        if (!recent.length) {
            dom.qlRecentDirsEl.hidden = true;
            return;
        }
        dom.qlRecentDirsEl.hidden = false;
        for (const dir of recent) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'recent-chip';
            chip.textContent = pathBasename(dir);
            chip.title = dir;
            chip.disabled = qlState.launching;
            const norm = normalizeDirForChipMatch(dir);
            chip.setAttribute('aria-pressed', String(Boolean(current) && norm === current));
            chip.addEventListener('click', () => {
                if (isRemoteTargetHost()) {
                    const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
                    remote.projectDir = dir;
                    remote.errorText = '';
                    renderQuickLaunch();
                    return;
                }
                window.modelcatLauncher?.setQuickLaunchProjectDir?.(dir, { immediate: true });
            });
            dom.qlRecentDirsEl.append(chip);
        }
    }

    function renderQlError(qlState: QuickLaunchState): void {
        if (!dom.qlErrorEl) return;
        const message = qlState.errorText
            || (!qlState.hasUsableAccount && !qlState.isRemote ? qlState.disabledReason : '');
        dom.qlErrorEl.replaceChildren();
        dom.qlErrorEl.hidden = !message;
        if (!message) return;
        const textSpan = document.createElement('span');
        textSpan.textContent = message;
        dom.qlErrorEl.append(textSpan);

        const targetHostId = actions.getSelectedTargetHostId();
        if (targetHostId !== LOCAL_HOST_ID && qlState.errorText) {
            const hostInfo = actions.getHostById(targetHostId);
            const remote = getOrCreateRemoteQl(targetHostId);
            if (!hostInfo?.connected && !remote.loading) {
                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'egress-inline-link term-ql-retry-btn';
                retryBtn.textContent = '重试连接';
                retryBtn.addEventListener('click', () => {
                    void loadRemoteQuickLaunchInfo(targetHostId);
                });
                dom.qlErrorEl.append(retryBtn);
            }
        }

        const reason = String(qlState.errorEgressReason || '').trim().toLowerCase();
        const isProxyError = qlState.errorCode === 'proxy_unavailable'
            || Boolean(reason)
            || message.includes('固定出口');
        if (isProxyError) {
            if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                && typeof state.callbacks.getCatEgressUrl === 'function') {
                const link = document.createElement('a');
                link.className = 'egress-inline-link';
                link.href = state.callbacks.getCatEgressUrl();
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = '续费 / 加油包 ↗';
                dom.qlErrorEl.append(link);
            } else if (typeof state.callbacks.openEgress === 'function') {
                const link = document.createElement('button');
                link.type = 'button';
                link.className = 'egress-inline-link';
                link.textContent = '前往固定出口 →';
                link.addEventListener('click', () => {
                    closeQuickLaunch(false);
                    state.callbacks.openEgress?.();
                });
                dom.qlErrorEl.append(link);
            }
        }
    }

    function renderQuickLaunch(): void {
        if (!state.quickLaunchOpen || !dom.qlOverlayEl) return;
        actions.renderHostPickers();
        const targetHostId = actions.getSelectedTargetHostId();
        const isRemoteTarget = targetHostId !== LOCAL_HOST_ID;
        let qlState: QuickLaunchState;
        if (isRemoteTarget) {
            qlState = buildRemoteQuickLaunchState(targetHostId);
        } else {
            const launcher = window.modelcatLauncher;
            if (!launcher?.getQuickLaunchState) return;
            qlState = launcher.getQuickLaunchState();
        }
        state.qlLastState = qlState;

        if (dom.qlTitleEl) {
            const hostSuffix = actions.shouldShowHostBadge(targetHostId)
                ? `（${actions.getHostLabel(targetHostId)}）`
                : '';
            const titleText = !state.quickLaunchNewWorkspace && state.quickLaunchTargetSlotIndex !== null && actions.isMultiPane()
                ? `在窗格 ${state.quickLaunchTargetSlotIndex + 1} 启动工具${hostSuffix}`
                : `启动工具${hostSuffix}`;
            if (dom.qlTitleEl.textContent !== titleText) dom.qlTitleEl.textContent = titleText;
        }

        if (dom.qlToolsEl) {
            for (const btn of dom.qlToolsEl.querySelectorAll<HTMLButtonElement>('button[data-ql-tool]')) {
                const toolId = btn.dataset.qlTool;
                btn.setAttribute('aria-pressed', String(toolId === qlState.activeTool));
                btn.disabled = qlState.launching;
            }
        }

        if (dom.qlDirInput) {
            if (dom.qlDirInput.value !== qlState.projectDir) {
                dom.qlDirInput.value = qlState.projectDir;
            }
            dom.qlDirInput.placeholder = (isRemoteTarget || state.isSshHost)
                ? '/Users/you/workspace/my-project（远端主机目录）'
                : '/Users/you/workspace/my-project';
            dom.qlDirInput.disabled = qlState.launching;
        }

        if (dom.qlChooseDirBtn) {
            dom.qlChooseDirBtn.hidden = !qlState.canPickDir;
            dom.qlChooseDirBtn.disabled = qlState.launching || state.qlDirPicking;
            if (isRemoteTarget) {
                dom.qlChooseDirBtn.setAttribute('aria-expanded', String(isQlRemoteDirPickerOpen()));
            } else {
                dom.qlChooseDirBtn.removeAttribute('aria-expanded');
            }
        }

        if (rdir.open && (!isRemoteTarget || rdir.hostId !== targetHostId)) {
            closeQlRemoteDirPicker(false);
        }

        renderQlRecentDirs(qlState);

        if (dom.qlModelTrigger && dom.qlModelNameEl && dom.qlModelSourceEl) {
            dom.qlModelTrigger.disabled = qlState.launching;
            dom.qlModelNameEl.textContent = qlState.selectedModelDisplay;
            if (qlState.selectedModelIsAuto) dom.qlModelNameEl.dataset.auto = 'true';
            else delete dom.qlModelNameEl.dataset.auto;
            if (qlState.selectedModelStale) dom.qlModelTrigger.dataset.stale = 'true';
            else delete dom.qlModelTrigger.dataset.stale;

            if (qlState.selectedModelBadge) {
                dom.qlModelSourceEl.textContent = qlState.selectedModelBadge;
                dom.qlModelSourceEl.hidden = false;
                if (qlState.selectedModelBadgeTone) dom.qlModelSourceEl.dataset.tone = qlState.selectedModelBadgeTone;
                else delete dom.qlModelSourceEl.dataset.tone;
                dom.qlModelTrigger.title = qlState.selectedModelDisplay + ' ' + qlState.selectedModelBadge;
            } else {
                dom.qlModelSourceEl.textContent = '';
                dom.qlModelSourceEl.hidden = true;
                delete dom.qlModelSourceEl.dataset.tone;
                dom.qlModelTrigger.title = qlState.selectedModelDisplay;
            }
        }

        if (isQlModelPickerOpen()) {
            refreshQlModelPicker(false);
        }

        if (dom.qlCliMissingEl && dom.qlCliMissingText) {
            dom.qlCliMissingEl.hidden = !qlState.cliMissing;
            if (qlState.cliMissing) {
                dom.qlCliMissingText.textContent = qlState.cliMissingText;
                if (dom.qlCliInstallBtn) {
                    const nextCmd = qlState.cliInstallCommand || '';
                    if (dom.qlCliInstallBtn.dataset.installCmd !== nextCmd) {
                        window.clearTimeout(state.qlCliCopyTimer);
                        delete dom.qlCliInstallBtn.dataset.copied;
                        dom.qlCliInstallBtn.dataset.installCmd = nextCmd;
                    }
                    dom.qlCliInstallBtn.hidden = !nextCmd;
                    dom.qlCliInstallBtn.title = nextCmd;
                    if (dom.qlCliInstallBtn.dataset.copied !== 'true') {
                        dom.qlCliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
                        window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, 'copy');
                    }
                }
            }
        }

        renderQlError(qlState);

        if (dom.qlSkipPermissionsBox) {
            dom.qlSkipPermissionsBox.dataset.active = qlState.skipPermissions ? 'true' : 'false';
            dom.qlSkipPermissionsBox.title = qlState.skipPermissionsTitle;
        }
        if (dom.qlSkipPermissionsToggle) {
            dom.qlSkipPermissionsToggle.checked = qlState.skipPermissions;
            dom.qlSkipPermissionsToggle.disabled = qlState.launching;
        }

        if (dom.qlOpenLauncherBtn) {
            dom.qlOpenLauncherBtn.hidden = isRemoteTarget;
            dom.qlOpenLauncherBtn.disabled = qlState.launching;
        }
        if (dom.qlCancelBtn) {
            dom.qlCancelBtn.disabled = qlState.launching;
        }
        if (dom.qlSubmitBtn) {
            dom.qlSubmitBtn.disabled = !qlState.canLaunch;
            dom.qlSubmitBtn.title = qlState.disabledReason || '';
            const nextBtnText = qlState.launching
                ? `正在启动 ${qlState.toolLabel}…`
                : `启动 ${qlState.toolLabel}`;
            if (nextBtnText !== state.qlLastSubmitText || !dom.qlSubmitBtn.querySelector('.glyph')) {
                state.qlLastSubmitText = nextBtnText;
                dom.qlSubmitBtn.replaceChildren(document.createTextNode(nextBtnText));
                window.modelcatVisuals?.setIcon?.(dom.qlSubmitBtn, 'play');
            }
        }
    }

    function resolveToolbarQuickLaunchSlot(): number | null {
        if (!actions.isMultiPane() || state.sessionsOrder.length === 0) return null;
        if (state.zoomedSlotIndex !== null) {
            return !state.slotSessionIds[state.zoomedSlotIndex] ? state.zoomedSlotIndex : null;
        }
        if (!state.slotSessionIds[state.focusedSlotIndex]) {
            return state.focusedSlotIndex;
        }
        const firstEmpty = state.slotSessionIds.findIndex(sid => !sid);
        return firstEmpty >= 0 ? firstEmpty : null;
    }

    function openQuickLaunch(
        targetSlotIndex: number | null = null,
        triggerEl: HTMLElement | null = null,
        opts: { newWorkspace?: boolean } = {}
    ): void {
        if (state.restoringSnapshot) return;
        const newWorkspace = Boolean(opts.newWorkspace);
        if (state.remoteMode || !dom.qlOverlayEl || !window.modelcatLauncher?.getQuickLaunchState) {
            if (!newWorkspace && typeof targetSlotIndex === 'number') {
                state.pendingTargetSlotIndex = targetSlotIndex;
            } else {
                state.pendingTargetSlotIndex = null;
            }
            state.callbacks.openLauncher?.();
            return;
        }
        actions.closeLayoutMenu(false);
        actions.closeNewShellMenu?.(false);
        actions.closeProxyPopover?.(false);
        const validSlot = !newWorkspace
            && typeof targetSlotIndex === 'number'
            && actions.isMultiPane()
            && targetSlotIndex >= 0
            && targetSlotIndex < actions.slotCount()
            ? targetSlotIndex
            : null;
        state.quickLaunchNewWorkspace = newWorkspace;
        state.quickLaunchTargetSlotIndex = validSlot;
        state.quickLaunchTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        if (state.jumpPaletteOpen) {
            actions.closeJumpPalette(false);
        }
        closeQlModelPicker(false);
        closeQlRemoteDirPicker(false);
        state.quickLaunchOpen = true;
        state.qlLastRecentSig = '';

        state.qlUnsubscribe?.();
        state.qlUnsubscribe = window.modelcatLauncher.subscribeQuickLaunch(() => {
            if (!isRemoteTargetHost()) {
                renderQuickLaunch();
            }
        });
        window.modelcatLauncher.prepareQuickLaunch();
        if (isRemoteTargetHost()) {
            void loadRemoteQuickLaunchInfo(actions.getSelectedTargetHostId());
        }
        renderQuickLaunch();
        dom.qlOverlayEl.hidden = false;
        actions.scheduleNativeLayoutSync({ immediate: true });

        requestAnimationFrame(() => {
            if (!state.quickLaunchOpen) return;
            if (dom.qlDirInput && !dom.qlDirInput.value.trim()) {
                dom.qlDirInput.focus({ preventScroll: true });
            } else if (dom.qlSubmitBtn && !dom.qlSubmitBtn.disabled) {
                dom.qlSubmitBtn.focus({ preventScroll: true });
            } else if (dom.qlCloseBtn) {
                dom.qlCloseBtn.focus({ preventScroll: true });
            }
        });
    }

    function closeQuickLaunch(restoreFocus = false): void {
        if (!state.quickLaunchOpen) return;
        state.quickLaunchOpen = false;
        closeQlModelPicker(false);
        closeQlRemoteDirPicker(false);
        state.quickLaunchTargetSlotIndex = null;
        state.quickLaunchNewWorkspace = false;
        state.qlUnsubscribe?.();
        state.qlUnsubscribe = null;
        state.qlLastState = null;
        if (dom.qlOverlayEl) dom.qlOverlayEl.hidden = true;
        actions.scheduleNativeLayoutSync({ immediate: true });

        const returnFocusTo = state.quickLaunchTriggerEl;
        state.quickLaunchTriggerEl = null;
        if (restoreFocus && state.isPageVisible) {
            if (
                returnFocusTo
                && returnFocusTo.isConnected
                && !returnFocusTo.hidden
                && returnFocusTo.offsetParent !== null
            ) {
                actions.requestGuestFrameFocus();
                returnFocusTo.focus({ preventScroll: true });
            } else if (state.activeSessionId) {
                actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
        }
    }

    function onQuickLaunchHostChanged(): void {
        if (!state.quickLaunchOpen) return;
        closeQlModelPicker(false);
        closeQlRemoteDirPicker(false);
        state.qlLastRecentSig = '';
        if (isRemoteTargetHost()) {
            void loadRemoteQuickLaunchInfo(actions.getSelectedTargetHostId());
        } else {
            renderQuickLaunch();
        }
    }

    async function submitQuickLaunch(): Promise<void> {
        if (!state.quickLaunchOpen) return;
        const targetHostId = actions.getSelectedTargetHostId();
        const targetSlot = state.quickLaunchNewWorkspace ? null : state.quickLaunchTargetSlotIndex;
        if (targetSlot === null) {
            state.pendingTargetSlotIndex = null;
        }

        if (targetHostId !== LOCAL_HOST_ID) {
            if (!state.api) return;
            const remote = getOrCreateRemoteQl(targetHostId);
            if (remote.launching || remote.loading) return;
            const dir = remote.projectDir.trim();
            if (!dir) {
                remote.errorText = '请先输入远端主机目录';
                renderQuickLaunch();
                return;
            }
            remote.launching = true;
            remote.errorText = '';
            renderQuickLaunch();
            try {
                const connected = await actions.ensureHostConnected(targetHostId);
                if (!connected.ok) {
                    remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(targetHostId)}`;
                    return;
                }
                const est = actions.estimateSize(targetSlot ?? undefined);
                const validatedModelId = buildRemoteQuickLaunchState(targetHostId).selectedModel || null;
                let useProxy = false;
                if (state.terminalDefaultProxy) {
                    try {
                        const proxyStatus = await state.api<TerminalProxyStatus>(
                            apiPathForHost(targetHostId, '/api/terminal/proxy-status')
                        );
                        useProxy = isProxyStatusRunning(proxyStatus);
                    } catch {
                        useProxy = false;
                    }
                }
                const createEndpoint = apiPathForHost(targetHostId, '/api/terminal/sessions');
                let created: TerminalSessionSummary;
                try {
                    created = await state.api<TerminalSessionSummary>(createEndpoint, {
                        tool: remote.activeTool,
                        cwd: dir,
                        model_id: validatedModelId,
                        cross_pool_auto: false,
                        proxy_enabled: useProxy,
                        skip_permissions: remote.skipPermissions,
                        cols: est.cols,
                        rows: est.rows,
                    });
                } catch (proxyErr: unknown) {
                    if (useProxy && isProxyUnavailableError(proxyErr)) {
                        created = await state.api<TerminalSessionSummary>(createEndpoint, {
                            tool: remote.activeTool,
                            cwd: dir,
                            model_id: validatedModelId,
                            cross_pool_auto: false,
                            proxy_enabled: false,
                            skip_permissions: remote.skipPermissions,
                            cols: est.cols,
                            rows: est.rows,
                        });
                        state.notify('固定出口暂不可用，已使用远端直连打开终端');
                    } else {
                        throw proxyErr;
                    }
                }
                savePersistedRemoteDir(targetHostId, dir);
                syncRemoteRecentDirs(remote);
                const sessionPayload: TerminalSession = {
                    ...created,
                    hostId: targetHostId,
                    remoteSessionId: created.id,
                };
                actions.attachSession(sessionPayload, targetSlot ?? undefined, {
                    hostId: targetHostId,
                    newWorkspace: state.quickLaunchNewWorkspace,
                });
                closeQuickLaunch(false);
                const attachedTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
                if (attachedTab) {
                    actions.focusTerminalEntry(attachedTab);
                }
            } catch (err: unknown) {
                remote.errorText = '启动失败：' + (err instanceof Error ? err.message : String(err));
            } finally {
                remote.launching = false;
                renderQuickLaunch();
            }
            return;
        }

        const launcher = window.modelcatLauncher;
        if (!launcher?.launchEmbeddedFromQuickLaunch) return;
        const result = await launcher.launchEmbeddedFromQuickLaunch({ targetSlotIndex: targetSlot });
        if (result.ok) {
            closeQuickLaunch(false);
            const attachedId = result.session?.id ?? state.activeSessionId;
            const attachedTab = attachedId ? state.tabs.get(attachedId) : null;
            if (attachedTab) {
                actions.focusTerminalEntry(attachedTab);
                requestAnimationFrame(() => {
                    if (!state.quickLaunchOpen && !state.jumpPaletteOpen) {
                        actions.focusTerminalEntry(attachedTab);
                    }
                });
            }
        } else {
            renderQuickLaunch();
        }
    }

    async function copyQlCliInstallCommand(): Promise<void> {
        const cmd = state.qlLastState?.cliInstallCommand || '';
        if (!cmd || !dom.qlCliInstallBtn) return;
        let copied = false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(cmd);
                copied = true;
            } catch {
                copied = false;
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
            state.notify('复制失败，请手动执行：' + cmd);
            return;
        }
        state.notify('已复制安装命令：' + cmd);
        window.clearTimeout(state.qlCliCopyTimer);
        dom.qlCliInstallBtn.dataset.copied = 'true';
        dom.qlCliInstallBtn.replaceChildren(document.createTextNode('已复制'));
        window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, 'check');
        state.qlCliCopyTimer = window.setTimeout(() => {
            if (!dom.qlCliInstallBtn) return;
            delete dom.qlCliInstallBtn.dataset.copied;
            dom.qlCliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
            window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, 'copy');
        }, 2000);
    }

    // Quick-launch overlay event bindings
    dom.qlBackdropEl?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    dom.qlCloseBtn?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    dom.qlCancelBtn?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    dom.qlOpenLauncherBtn?.addEventListener('click', () => {
        const slot = state.quickLaunchNewWorkspace ? null : state.quickLaunchTargetSlotIndex;
        closeQuickLaunch(false);
        state.pendingTargetSlotIndex = slot;
        state.callbacks.openLauncher?.();
    });
    dom.qlSubmitBtn?.addEventListener('click', () => {
        void submitQuickLaunch();
    });
    if (dom.qlToolsEl) {
        for (const btn of dom.qlToolsEl.querySelectorAll<HTMLButtonElement>('button[data-ql-tool]')) {
            btn.addEventListener('click', () => {
                const rawTool = btn.dataset.qlTool;
                if (rawTool === 'agy' || rawTool === 'codex' || rawTool === 'claude') {
                    closeQlModelPicker(false);
                    if (isRemoteTargetHost()) {
                        const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
                        remote.activeTool = rawTool;
                        remote.errorText = '';
                        renderQuickLaunch();
                        return;
                    }
                    window.modelcatLauncher?.setQuickLaunchTool?.(rawTool as QuickLaunchToolId);
                }
            });
        }
    }
    dom.qlDirInput?.addEventListener('input', () => {
        if (dom.qlDirInput) {
            if (isRemoteTargetHost()) {
                const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
                remote.projectDir = dom.qlDirInput.value;
                renderQuickLaunch();
                return;
            }
            window.modelcatLauncher?.setQuickLaunchProjectDir?.(dom.qlDirInput.value);
        }
    });
    dom.qlDirInput?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' && !event.isComposing && !isQlModelPickerOpen() && dom.qlDirInput) {
            event.preventDefault();
            if (isRemoteTargetHost()) {
                const currentRemote = buildRemoteQuickLaunchState(actions.getSelectedTargetHostId());
                if (currentRemote.canLaunch) {
                    void submitQuickLaunch();
                }
                return;
            }
            const currentState = window.modelcatLauncher?.getQuickLaunchState?.();
            if (currentState?.canLaunch) {
                void submitQuickLaunch();
            } else {
                window.modelcatLauncher?.setQuickLaunchProjectDir?.(dom.qlDirInput.value, { immediate: true });
            }
        }
    });
    dom.qlChooseDirBtn?.addEventListener('click', () => {
        if (!dom.qlChooseDirBtn) return;
        if (isRemoteTargetHost()) {
            void openOrToggleRemoteDirPicker();
            return;
        }
        if (state.qlDirPicking) return;
        state.qlDirPicking = true;
        dom.qlChooseDirBtn.disabled = true;
        void Promise.resolve(window.modelcatLauncher?.pickQuickLaunchDir?.())
            .catch(() => null)
            .finally(() => {
                state.qlDirPicking = false;
                if (dom.qlChooseDirBtn) {
                    dom.qlChooseDirBtn.disabled = Boolean(state.qlLastState?.launching);
                }
            });
    });
    dom.qlRemoteDirUpBtn?.addEventListener('click', () => {
        if (!rdir.parentDir || rdir.loading || rdir.connecting) return;
        void loadRemoteDir(rdir.parentDir, { fallbackHome: false });
    });
    dom.qlRemoteDirHomeBtn?.addEventListener('click', () => {
        if (rdir.loading || rdir.connecting) return;
        void loadRemoteDir('', { fallbackHome: false });
    });
    dom.qlRemoteDirRefreshBtn?.addEventListener('click', () => {
        if (rdir.loading || rdir.connecting) return;
        void loadRemoteDir(rdir.currentDir || rdir.lastRequestedDir, { fallbackHome: false });
    });
    dom.qlRemoteDirCloseBtn?.addEventListener('click', () => {
        closeQlRemoteDirPicker(true);
    });
    dom.qlRemoteDirSelectBtn?.addEventListener('click', () => {
        selectCurrentRemoteDir();
    });
    dom.qlRemoteDirFilterInput?.addEventListener('input', () => {
        renderRemoteDirPicker();
    });
    dom.qlSkipPermissionsToggle?.addEventListener('change', () => {
        if (dom.qlSkipPermissionsToggle) {
            if (isRemoteTargetHost()) {
                const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
                remote.skipPermissions = Boolean(dom.qlSkipPermissionsToggle.checked);
                renderQuickLaunch();
                return;
            }
            window.modelcatLauncher?.setQuickLaunchSkipPermissions?.(Boolean(dom.qlSkipPermissionsToggle.checked));
        }
    });
    dom.qlCliInstallBtn?.addEventListener('click', () => {
        void copyQlCliInstallCommand();
    });

    const preventQlModelPickerBlurWhileOpen = (event: MouseEvent): void => {
        if (isQlModelPickerOpen()) event.preventDefault();
    };
    dom.qlModelTrigger?.addEventListener('mousedown', preventQlModelPickerBlurWhileOpen);
    dom.qlModelLabel?.addEventListener('mousedown', preventQlModelPickerBlurWhileOpen);
    dom.qlModelTrigger?.addEventListener('click', () => openQlModelPicker());
    dom.qlModelSearch?.addEventListener('input', () => refreshQlModelPicker(false));
    dom.qlModelResults?.addEventListener('click', (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item || item.dataset.value === undefined) return;
        selectQlModelValue(item.dataset.value);
    });
    dom.qlModelResults?.addEventListener('pointermove', (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item) return;
        const idx = qlModelPickerOptions().indexOf(item);
        if (idx >= 0 && idx !== state.qlModelActiveIndex) {
            setQlModelActiveIndex(idx, false);
        }
    });
    dom.qlModelPanel?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (!dom.qlModelPanel || dom.qlModelPanel.hidden || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setQlModelActiveIndex(state.qlModelActiveIndex + 1, true);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setQlModelActiveIndex(state.qlModelActiveIndex < 0 ? 0 : state.qlModelActiveIndex - 1, true);
            return;
        }
        if (event.key === 'Home' && (event.target !== dom.qlModelSearch || !dom.qlModelSearch?.value)) {
            event.preventDefault();
            setQlModelActiveIndex(0, true);
            return;
        }
        if (event.key === 'End' && (event.target !== dom.qlModelSearch || !dom.qlModelSearch?.value)) {
            event.preventDefault();
            const opts = qlModelPickerOptions();
            if (opts.length) setQlModelActiveIndex(opts.length - 1, true);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const opts = qlModelPickerOptions();
            const picked = opts[state.qlModelActiveIndex] || opts[0];
            if (picked && picked.dataset.value !== undefined) {
                selectQlModelValue(picked.dataset.value);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeQlModelPicker(true);
        }
    });
    dom.qlModelPickerWrap?.addEventListener('focusout', (event: FocusEvent) => {
        if (!isQlModelPickerOpen() || !dom.qlModelPickerWrap) return;
        const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
        if (next && !dom.qlModelPickerWrap.contains(next) && !dom.qlModelLabel?.contains(next)) {
            closeQlModelPicker(false);
        }
    });
    window.addEventListener('resize', () => {
        if (state.quickLaunchOpen && isQlModelPickerOpen()) sizeQlModelPickerPanel();
    });

    actions.isQlModelPickerOpen = isQlModelPickerOpen;
    actions.closeQlModelPicker = closeQlModelPicker;
    actions.isQlRemoteDirPickerOpen = isQlRemoteDirPickerOpen;
    actions.closeQlRemoteDirPicker = closeQlRemoteDirPicker;
    actions.renderQuickLaunch = renderQuickLaunch;
    actions.onQuickLaunchHostChanged = onQuickLaunchHostChanged;
    actions.resolveToolbarQuickLaunchSlot = resolveToolbarQuickLaunchSlot;
    actions.openQuickLaunch = openQuickLaunch;
    actions.closeQuickLaunch = closeQuickLaunch;
}
