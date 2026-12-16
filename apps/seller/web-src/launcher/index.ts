import type {
    ApiCallFn,
    LauncherCallbacks,
    NodeSnapshot,
    NotifyFn,
} from '../types';
import { setActiveNonChatFilters } from '../connections/helpers';
import type {
    LauncherActions,
    LauncherContext,
    LauncherDom,
    LauncherSnapshot,
    LauncherState,
    ToolId,
} from './types';
import {
    EMBEDDED_TERMINAL_ENTRY,
    EMBEDDED_TERMINAL_ID,
    STORAGE_DIR_KEY,
    STORAGE_MODEL_PREFIX,
    STORAGE_SKIP_PERMISSIONS_KEY,
    STORAGE_TOOL_KEY,
    VALID_TOOLS,
    createEmptyAccountStats,
    errorMessage,
    normalizeDirForStorage,
    normalizeToolId,
    readStorage,
    readTerminalDefaultProxyPref,
    writeStorage,
} from './utils';
import { computeToolStats, registerModels } from './models';
import { registerRemoteDir } from './remote-dir';
import { registerTerminals } from './terminals';
import { registerPicker } from './picker';
import { registerLaunch } from './launch';
import { registerQuickLaunch } from './quick-launch';

export function initLauncher(): void {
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
    const skipPermissionsBox = byId<HTMLLabelElement>('launcher-skip-permissions-box');
    const skipPermissionsToggle = byId<HTMLInputElement>('launcher-skip-permissions');
    const actionHintEl = byId('launcher-action-hint');
    const readinessErrorEl = byId('launcher-readiness-error');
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

    const dom: LauncherDom = {
        section,
        toolSwitcher: rawToolSwitcher,
        remoteNotice,
        projectDirInput: rawProjectDirInput,
        chooseDirBtn: rawChooseDirBtn,
        recentDirsBox: rawRecentDirsBox,
        modelSelect: rawModelSelect,
        modelField,
        modelLabel,
        modelPickerWrap,
        modelPickerTrigger,
        modelPickerTriggerName,
        modelPickerTriggerSource,
        modelPickerPanel,
        modelPickerSearch,
        modelPickerResults,
        modelHint: rawModelHint,
        emptyCta: rawEmptyCta,
        emptyText: rawEmptyText,
        emptyBtn: rawEmptyBtn,
        emptyCatBtn,
        cliMissingBox,
        cliMissingText,
        cliInstallBtn,
        cliRecheckBtn,
        cliConnectBtn,
        terminalField,
        terminalSelect,
        refreshTerminalsBtn: rawRefreshTerminalsBtn,
        skipPermissionsBox,
        skipPermissionsToggle,
        actionHintEl,
        readinessErrorEl,
        cmdStrip,
        cmdBar,
        previewCode: rawPreviewCode,
        inlineCopyBtn,
        expandBtn,
        launchBtn: rawLaunchBtn,
        copyBtn: rawCopyBtn,
        statusEl: rawStatusEl,
        remoteDirDialog: byId<HTMLDialogElement>('remote-dir-picker'),
        remoteDirCloseBtn: byId<HTMLButtonElement>('remote-dir-close'),
        remoteDirUpBtn: byId<HTMLButtonElement>('remote-dir-up'),
        remoteDirCurrentEl: byId<HTMLElement>('remote-dir-current'),
        remoteDirHomeChip: byId<HTMLButtonElement>('remote-dir-home-chip'),
        remoteDirVolumesChip: byId<HTMLButtonElement>('remote-dir-volumes-chip'),
        remoteDirFilterInput: byId<HTMLInputElement>('remote-dir-filter'),
        remoteDirErrorEl: byId<HTMLElement>('remote-dir-error'),
        remoteDirListEl: byId<HTMLElement>('remote-dir-list'),
        remoteDirCountEl: byId<HTMLElement>('remote-dir-count'),
        remoteDirCancelBtn: byId<HTMLButtonElement>('remote-dir-cancel'),
        remoteDirConfirmBtn: byId<HTMLButtonElement>('remote-dir-confirm'),
    };

    const storedTool = normalizeToolId(readStorage(STORAGE_TOOL_KEY));
    const rememberedModels: Partial<Record<ToolId, string>> = {};
    for (const t of VALID_TOOLS) {
        const localSaved = readStorage(STORAGE_MODEL_PREFIX + t);
        if (localSaved) rememberedModels[t] = localSaved;
    }

    const state: LauncherState = {
        api: null,
        notify: () => {},
        callbacks: {},
        latestSnapshot: null,
        hostTargetMode: '',
        isSshHostParam: new URLSearchParams(location.search).get('ssh') === '1',
        activeTool: storedTool || 'agy',
        userPickedTool: Boolean(storedTool),
        userInteractedTool: false,
        userPickedModelTools: new Set<ToolId>(),
        rememberedModels,
        terminalDefaultProxy: readTerminalDefaultProxyPref(),
        skipPermissions: readStorage(STORAGE_SKIP_PERMISSIONS_KEY) === '1',
        smartDefaultApplied: false,
        terminals: [EMBEDDED_TERMINAL_ENTRY],
        selectedTerminal: EMBEDDED_TERMINAL_ID,
        terminalsLoaded: false,
        terminalsError: '',
        loadingTerminals: false,
        launcherPrewarmed: false,
        cliTools: {},
        cliInstallCopyTimer: 0,
        embeddedProxyStatus: null,
        embeddedProxyInFlight: null,
        lastRecentDirsSignature: '',
        lastLaunchBtnText: '',
        modelSignature: '',
        previewTimer: 0,
        previewController: null,
        previewLoading: false,
        previewError: '',
        lastValidPlan: false,
        lastPreviewPayloadKey: '',
        inFlightPreviewPayloadKey: '',
        hasUsableAccount: false,
        hasAnyToolAccount: false,
        allowEmptyAutoModel: true,
        stalePaidFallback: false,
        latestAccountStats: createEmptyAccountStats(),
        latestPooledItems: [],
        pickerAutoItem: null,
        pickerGroups: [],
        pickerItemsByValue: new Map(),
        modelPickerActiveIndex: -1,
        cmdExpanded: false,
        launching: false,
        copying: false,
        statusTimer: 0,
        copyTimer: 0,
        persistDirTimer: undefined,
        quickLaunchError: '',
        quickLaunchErrorCode: '',
        quickLaunchErrorEgressReason: '',
        quickLaunchListeners: new Set<() => void>(),
        quickLaunchDirPickInFlight: false,
        remotePickerResolve: null,
        remotePickerAbort: null,
        remotePickerCurrentDir: '',
        remotePickerParentDir: null,
        remotePickerEntries: [],
        remotePickerLoading: false,
        remoteHomeDir: '',
        remoteVolumesProbed: false,
        remoteVolumesAvailable: false,
        sshHomePrefillAttempted: false,
    };

    const actions = {} as LauncherActions;
    const ctx: LauncherContext = { dom, state, actions };

    function isSshHost(): boolean {
        return state.isSshHostParam || state.hostTargetMode === 'ssh_host';
    }

    function isRemoteTarget(): boolean {
        if (isSshHost()) return false;
        if (state.hostTargetMode === 'remote_vps' || state.hostTargetMode === 'legacy_vm') return true;
        if (state.latestSnapshot?.vm_workspace === true) return true;
        const host = location.hostname;
        if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return true;
        return false;
    }

    function canPickProjectDir(): boolean {
        if (isSshHost()) return true;
        return !isRemoteTarget() && Boolean(window.modelcatNavigation?.canPickProjectDir?.());
    }

    function toolLabel(tool: ToolId = state.activeTool): string {
        if (tool === 'codex') return 'Codex';
        if (tool === 'claude') return 'Claude Code';
        return 'Antigravity';
    }

    function endpointBase(tool: ToolId = state.activeTool): string {
        if (tool === 'codex') return '/api/launcher/codex';
        if (tool === 'claude') return '/api/launcher/claude';
        return '/api/launcher/agy';
    }

    function openModelConfig(forAdd = false): void {
        if (forAdd) {
            state.callbacks.openPool?.('all', 'picker');
            return;
        }
        let filter = 'all';
        if (state.activeTool === 'codex') {
            const oauthOnly = state.latestAccountStats.enabled > 0
                ? (state.latestAccountStats.oauthCount > 0 && state.latestAccountStats.apiCount === 0 && state.latestAccountStats.catCount === 0)
                : (state.latestAccountStats.oauthTotalCount > 0 && state.latestAccountStats.apiTotalCount === 0 && state.latestAccountStats.catTotalCount === 0);
            filter = oauthOnly ? 'subscription' : 'all';
        } else if (state.activeTool === 'agy') {
            const directOnly = state.latestAccountStats.enabled > 0
                ? (state.latestAccountStats.hasDirect && state.latestAccountStats.catCount === 0)
                : (state.latestAccountStats.hasDirect && state.latestAccountStats.catTotalCount === 0);
            filter = directOnly ? 'subscription' : 'all';
        }
        state.callbacks.openPool?.(filter, null);
    }

    function maybePrewarmLauncher(): void {
        if (state.launcherPrewarmed || !state.api || !state.latestSnapshot) return;
        state.launcherPrewarmed = true;
        if (!isRemoteTarget()) {
            if (!state.terminalsLoaded && !state.loadingTerminals) {
                void actions.loadTerminals(false, { silent: true });
            }
            void actions.refreshEmbeddedProxyStatus();
        }
        if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
            if (!state.lastValidPlan && !state.previewLoading) {
                void actions.refreshPreview({ preserveValid: true });
            }
        }
    }

    function setActiveTool(tool: string | undefined, opts: { persist?: boolean } = {}): void {
        const next: ToolId = normalizeToolId(tool) || 'agy';
        if (opts.persist !== false) {
            actions.persistLauncherPrefs({ last_tool: next });
        }
        if (next === state.activeTool) return;
        actions.closeModelPicker(false);
        state.activeTool = next;
        for (const btn of dom.toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === state.activeTool));
        }
        actions.invalidatePlan();
        actions.syncModelsForTool(true);
        if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
            void actions.refreshPreview();
        }
    }

    function sync(snapshot: NodeSnapshot): void {
        const wasRemote = isRemoteTarget();
        const nextSnapshot = snapshot as LauncherSnapshot;
        state.latestSnapshot = nextSnapshot;
        if (nextSnapshot && Object.prototype.hasOwnProperty.call(nextSnapshot, 'non_chat_filters')) {
            setActiveNonChatFilters(nextSnapshot.non_chat_filters);
        }
        if (!state.smartDefaultApplied && !state.userPickedTool && nextSnapshot) {
            const strictlyHealthyTool = VALID_TOOLS.find(tool => computeToolStats(nextSnapshot, tool).healthy > 0);
            const readyTool = strictlyHealthyTool || VALID_TOOLS.find(tool => {
                const st = computeToolStats(nextSnapshot, tool);
                return st.enabled > 0 && !(st.healthy === 0 && st.cooling === 0 && st.authFailed > 0);
            });
            if (readyTool) {
                state.smartDefaultApplied = true;
                if (readyTool !== state.activeTool) {
                    setActiveTool(readyTool, { persist: false });
                    maybePrewarmLauncher();
                    return;
                }
            }
        }
        actions.syncModelsForTool(false);
        if (wasRemote !== isRemoteTarget()) {
            void actions.refreshPreview({ preserveValid: true });
        }
        maybePrewarmLauncher();
    }

    actions.isSshHost = isSshHost;
    actions.isRemoteTarget = isRemoteTarget;
    actions.canPickProjectDir = canPickProjectDir;
    actions.toolLabel = toolLabel;
    actions.endpointBase = endpointBase;
    actions.openModelConfig = openModelConfig;
    actions.maybePrewarmLauncher = maybePrewarmLauncher;
    actions.sync = sync;
    actions.setActiveTool = setActiveTool;

    registerQuickLaunch(ctx);
    registerModels(ctx);
    registerRemoteDir(ctx);
    registerTerminals(ctx);
    registerPicker(ctx);
    registerLaunch(ctx);

    // Event bindings
    for (const btn of dom.toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.tool === state.activeTool));
        btn.addEventListener('click', () => {
            state.userPickedTool = true;
            state.userInteractedTool = true;
            setActiveTool(btn.dataset.tool, { persist: true });
        });
    }

    dom.emptyBtn.addEventListener('click', () => {
        openModelConfig(!state.hasAnyToolAccount);
    });

    dom.emptyCatBtn?.addEventListener('click', () => {
        state.callbacks.openCatKeySettings?.();
    });

    dom.chooseDirBtn.addEventListener('click', async () => {
        if (isSshHost()) {
            if (!state.api) {
                actions.setStatus('远端连接尚未就绪，请稍候重试', 'error');
                return;
            }
            dom.chooseDirBtn.disabled = true;
            try {
                const selected = await actions.openRemoteDirPicker(dom.projectDirInput.value.trim() || undefined);
                if (selected) {
                    dom.projectDirInput.value = selected;
                    writeStorage(STORAGE_DIR_KEY, selected);
                    actions.rememberRecentDir(selected);
                    actions.setStatus('');
                    actions.invalidatePlan();
                    actions.emitQuickLaunchChange();
                    await actions.refreshPreview();
                }
            } catch (error: unknown) {
                actions.setStatus(errorMessage(error), 'error');
            } finally {
                dom.chooseDirBtn.disabled = false;
            }
            return;
        }
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            actions.setStatus('仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径', 'error');
            dom.projectDirInput.focus();
            return;
        }
        dom.chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(dom.projectDirInput.value.trim() || undefined);
            if (selected) {
                dom.projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
                actions.rememberRecentDir(selected);
                actions.setStatus('');
                actions.invalidatePlan();
                actions.emitQuickLaunchChange();
                await actions.refreshPreview();
            }
        } catch (error: unknown) {
            actions.setStatus(errorMessage(error), 'error');
        } finally {
            dom.chooseDirBtn.disabled = false;
        }
    });

    dom.projectDirInput.addEventListener('input', () => {
        if (state.previewController) {
            state.previewController.abort();
            state.previewController = null;
        }
        actions.persistProjectDirToBackend(dom.projectDirInput.value.trim(), { recordRecent: false });
        actions.renderRecentDirs();
        actions.invalidatePlan();
        actions.schedulePreview(240);
    });

    dom.projectDirInput.addEventListener('blur', () => {
        const clean = normalizeDirForStorage(dom.projectDirInput.value);
        actions.persistProjectDirToBackend(clean, { recordRecent: false });
    });

    dom.projectDirInput.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            void actions.refreshPreview({ rememberOnSuccess: true });
        }
    });

    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) dom.projectDirInput.value = savedDir;
    actions.renderRecentDirs();
    actions.renderTerminalPills();
    actions.syncModelPickerTrigger();
    actions.updateActionButtons();

    window.modelcatLauncher = {
        configure(call: ApiCallFn, toast?: NotifyFn, opts: LauncherCallbacks = {}): void {
            state.api = call;
            if (typeof toast === 'function') state.notify = toast;
            state.callbacks = opts || {};
            actions.updateActionButtons();
            maybePrewarmLauncher();
        },
        setHostMode(mode: string): void {
            const next = String(mode || '');
            if (next === state.hostTargetMode) return;
            state.hostTargetMode = next;
            if (isSshHost()) {
                state.selectedTerminal = EMBEDDED_TERMINAL_ID;
            }
            actions.invalidatePlan();
            actions.renderTerminalPills();
            actions.updateActionButtons();
            if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
                void actions.refreshPreview();
            }
        },
        sync,
        refresh(): void {
            if (state.latestSnapshot) sync(state.latestSnapshot);
            actions.updateActionButtons();
            if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
                const payloadKey = actions.currentPreviewKey();
                const alreadyValidSame = state.lastValidPlan && state.lastPreviewPayloadKey === payloadKey;
                const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
                if (!alreadyValidSame && !alreadyInFlightSame) {
                    void actions.refreshPreview({ preserveValid: true });
                }
            }
        },
        onShow(): void {
            actions.updateActionButtons();
            if (!isRemoteTarget()) {
                void actions.loadTerminals(state.terminalsLoaded, { silent: true });
                void actions.refreshEmbeddedProxyStatus();
            }
            if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
                const payloadKey = actions.currentPreviewKey();
                const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
                if (!alreadyInFlightSame) {
                    void actions.refreshPreview({ preserveValid: true });
                }
            }
            void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
        },
        onHide(): void {
            actions.closeModelPicker(false);
        },
        getQuickLaunchState: actions.getQuickLaunchState,
        prepareQuickLaunch: actions.prepareQuickLaunch,
        setQuickLaunchTool: actions.setQuickLaunchTool,
        setQuickLaunchProjectDir: actions.setQuickLaunchProjectDir,
        pickQuickLaunchDir: actions.pickQuickLaunchDir,
        setQuickLaunchModel: actions.setQuickLaunchModel,
        setQuickLaunchSkipPermissions: actions.setQuickLaunchSkipPermissions,
        setTerminalDefaultProxy: actions.setTerminalDefaultProxy,
        launchEmbeddedFromQuickLaunch: actions.launchEmbeddedFromQuickLaunch,
        subscribeQuickLaunch: actions.subscribeQuickLaunch,
    };
}
