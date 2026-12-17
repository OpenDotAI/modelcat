import type {
    CliInstallSpec,
    CliToolStatus,
    EmbeddedProxyStatus,
    LauncherContext,
    LauncherPrefsPatch,
    LauncherPrefsPayload,
    StatusMeta,
    TerminalsResponse,
    ToolId,
} from './types';
import {
    CLI_TOOL_SPECS,
    EMBEDDED_TERMINAL_ENTRY,
    EMBEDDED_TERMINAL_ID,
    SKIP_PERMISSIONS_TITLE,
    STORAGE_DIR_KEY,
    STORAGE_MODEL_PREFIX,
    STORAGE_RECENT_KEY,
    STORAGE_SKIP_PERMISSIONS_KEY,
    STORAGE_TERMINAL_DEFAULT_PROXY_KEY,
    STORAGE_TOOL_KEY,
    VALID_TOOLS,
    errorMessage,
    isProxyStatusRunning,
    normalizeDirForMatch,
    normalizeDirForStorage,
    normalizeToolId,
    pathBasename,
    readRecentDirs,
    writeStorage,
} from './utils';

export function registerTerminals(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function persistProjectDirToBackend(dir: string, { recordRecent = false }: { recordRecent?: boolean } = {}): void {
        const clean = normalizeDirForStorage(dir);
        writeStorage(STORAGE_DIR_KEY, clean);
        if (!state.api || actions.isRemoteTarget()) return;
        window.clearTimeout(state.persistDirTimer);
        state.persistDirTimer = window.setTimeout(() => {
            if (!state.api) return;
            void state.api('/api/launcher/project-dir', {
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
                state.rememberedModels[normTool] = cleanModel;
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
        if (!state.api || actions.isRemoteTarget() || Object.keys(payload).length === 0) return;
        void state.api('/api/launcher/preferences', payload).catch(() => {});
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

    function renderRecentDirs(): void {
        const recent = readRecentDirs(4);
        const current = normalizeDirForMatch(dom.projectDirInput.value);
        const sig = JSON.stringify([current, recent]);
        if (sig === state.lastRecentDirsSignature) return;
        state.lastRecentDirsSignature = sig;
        dom.recentDirsBox.replaceChildren();
        if (!recent.length) {
            dom.recentDirsBox.hidden = true;
            actions.emitQuickLaunchChange();
            return;
        }
        dom.recentDirsBox.hidden = false;
        const label = document.createElement('span');
        label.className = 'recent-chips-label';
        label.textContent = '最近项目';
        dom.recentDirsBox.append(label);

        for (const dir of recent) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'recent-chip';
            chip.textContent = pathBasename(dir);
            chip.title = dir;
            const normalizedDir = normalizeDirForMatch(dir);
            chip.setAttribute('aria-pressed', String(Boolean(current) && normalizedDir === current));
            chip.addEventListener('click', () => {
                dom.projectDirInput.value = dir;
                rememberRecentDir(dir, true);
                setStatus('');
                actions.invalidatePlan();
                void actions.refreshPreview();
            });
            dom.recentDirsBox.append(chip);
        }
        actions.emitQuickLaunchChange();
    }

    function setStatus(message: string, statusState = '', meta: StatusMeta | null = null): void {
        window.clearTimeout(state.statusTimer);
        const text = message || '';
        dom.statusEl.replaceChildren();
        if (text) {
            dom.statusEl.append(document.createTextNode(text));
            const reason = String(meta?.egress_reason || '').trim().toLowerCase();
            const isProxyError = meta?.code === 'proxy_unavailable'
                || Boolean(reason)
                || text.includes('固定出口');
            if (isProxyError) {
                if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                    && typeof state.callbacks.getCatEgressUrl === 'function') {
                    const link = document.createElement('a');
                    link.className = 'egress-inline-link';
                    link.href = state.callbacks.getCatEgressUrl();
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = '续费 / 加油包 ↗';
                    dom.statusEl.append(' ', link);
                } else if (typeof state.callbacks.openEgress === 'function') {
                    const link = document.createElement('button');
                    link.type = 'button';
                    link.className = 'egress-inline-link';
                    link.textContent = '前往固定出口 →';
                    link.addEventListener('click', () => state.callbacks.openEgress?.());
                    dom.statusEl.append(' ', link);
                }
            }
        }
        if (statusState) dom.statusEl.dataset.state = statusState;
        else delete dom.statusEl.dataset.state;
        if (text && statusState !== 'error') {
            state.statusTimer = window.setTimeout(() => {
                if (dom.statusEl.textContent === text) {
                    dom.statusEl.replaceChildren();
                    delete dom.statusEl.dataset.state;
                }
            }, 5000);
        }
    }

    function isEmbeddedTerminalSelected(): boolean {
        return actions.isSshHost() || state.selectedTerminal === EMBEDDED_TERMINAL_ID;
    }

    function hasDetectedAvailableTerminal(): boolean {
        if (isEmbeddedTerminalSelected()) return true;
        return state.terminalsLoaded && state.terminals.some(item => item.available && item.id === state.selectedTerminal);
    }

    function terminalDisplayName(id: string = state.selectedTerminal): string {
        if (id === EMBEDDED_TERMINAL_ID) return '内置终端';
        const found = state.terminals.find(item => item.id === id);
        if (found) return found.name === 'Terminal.app' ? 'Terminal' : found.name;
        return '';
    }

    function updatePrimaryButtonLabel(): void {
        const tool = actions.toolLabel();
        const term = hasDetectedAvailableTerminal() ? terminalDisplayName() : '';
        let text: string;
        if (state.launching) {
            text = '正在启动 ' + tool + '…';
        } else if (actions.isRemoteTarget()) {
            text = '仅本机支持启动 ' + tool;
        } else if (isEmbeddedTerminalSelected()) {
            text = '启动 ' + tool;
        } else if (term) {
            text = '在 ' + term + ' 中启动 ' + tool;
        } else {
            text = '启动 ' + tool;
        }
        if (text === state.lastLaunchBtnText && dom.launchBtn.querySelector('.glyph')) return;
        state.lastLaunchBtnText = text;
        dom.launchBtn.replaceChildren(document.createTextNode(text));
        window.modelcatVisuals?.setIcon?.(dom.launchBtn, 'play');
    }

    function activeCliSpec(tool: ToolId = state.activeTool): CliInstallSpec {
        return CLI_TOOL_SPECS[tool];
    }

    function activeCliBin(tool: ToolId = state.activeTool): string {
        const reported = state.cliTools[tool]?.bin;
        return typeof reported === 'string' && reported.trim()
            ? reported.trim()
            : activeCliSpec(tool).bin;
    }

    function isActiveCliMissing(tool: ToolId = state.activeTool): boolean {
        return state.cliTools[tool]?.installed === false;
    }

    function renderCliMissingCallout(): void {
        if (!dom.cliMissingBox || !dom.cliMissingText) return;
        const shouldShow = !actions.isRemoteTarget() && dom.emptyCta.hidden && isActiveCliMissing();
        dom.cliMissingBox.hidden = !shouldShow;
        if (!shouldShow) return;
        const spec = activeCliSpec();
        dom.cliMissingText.textContent = spec.missingText;
        if (dom.cliInstallBtn) {
            const hasInstallCmd = Boolean(spec.installCommand);
            const nextCmd = spec.installCommand || '';
            if (dom.cliInstallBtn.dataset.installCmd !== nextCmd) {
                window.clearTimeout(state.cliInstallCopyTimer);
                delete dom.cliInstallBtn.dataset.copied;
                dom.cliInstallBtn.dataset.installCmd = nextCmd;
            }
            dom.cliInstallBtn.hidden = !hasInstallCmd;
            dom.cliInstallBtn.title = nextCmd;
            if (dom.cliInstallBtn.dataset.copied !== 'true') {
                dom.cliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
                window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, 'copy');
            }
        }
        if (dom.cliRecheckBtn) {
            dom.cliRecheckBtn.disabled = state.loadingTerminals;
        }
        if (dom.cliConnectBtn) {
            dom.cliConnectBtn.hidden = !spec.showClientConnect;
        }
    }

    function setTerminalDefaultProxy(enabled: boolean): void {
        state.terminalDefaultProxy = Boolean(enabled);
        writeStorage(STORAGE_TERMINAL_DEFAULT_PROXY_KEY, state.terminalDefaultProxy ? '1' : '0');
    }

    async function refreshEmbeddedProxyStatus(force = false): Promise<void> {
        if (!state.api || actions.isRemoteTarget()) return;
        if (state.embeddedProxyInFlight && !force) return state.embeddedProxyInFlight;
        const req = (async () => {
            try {
                state.embeddedProxyStatus = await state.api!<EmbeddedProxyStatus>('/api/terminal/proxy-status');
            } catch {
                state.embeddedProxyStatus = null;
            }
        })();
        state.embeddedProxyInFlight = req;
        try {
            await req;
        } finally {
            if (state.embeddedProxyInFlight === req) state.embeddedProxyInFlight = null;
        }
    }

    async function resolveLaunchProxyEnabled(): Promise<boolean> {
        if (!state.terminalDefaultProxy || actions.isRemoteTarget() || !state.api) return false;
        await refreshEmbeddedProxyStatus(true);
        // Only attach fixed-egress proxy when already running; never block launch 10-20s on cold warm-up.
        return isProxyStatusRunning(state.embeddedProxyStatus);
    }

    function updateRemoteModeUi(): void {
        const remote = actions.isRemoteTarget();
        const ssh = actions.isSshHost();
        if (dom.remoteNotice) dom.remoteNotice.hidden = !remote;
        if (dom.terminalField) dom.terminalField.hidden = remote;
        dom.copyBtn.hidden = false;
        actions.emitQuickLaunchChange();
        const canPickDir = actions.canPickProjectDir();
        dom.chooseDirBtn.hidden = !canPickDir;
        dom.projectDirInput.placeholder = remote
            ? '可选：输入本机项目目录（用于本机终端 cd，不会发送到远程节点）'
            : ssh
                ? '/Users/you/workspace/my-project（远端主机目录）'
                : '/Users/you/workspace/my-project';
    }

    function syncSkipPermissionsUi(): void {
        if (dom.skipPermissionsToggle) {
            dom.skipPermissionsToggle.checked = state.skipPermissions;
            dom.skipPermissionsToggle.disabled = state.launching;
        }
        if (dom.skipPermissionsBox) {
            dom.skipPermissionsBox.dataset.active = state.skipPermissions ? 'true' : 'false';
            dom.skipPermissionsBox.title = SKIP_PERMISSIONS_TITLE;
        }
    }

    function setSkipPermissions(enabled: boolean, opts: { refresh?: boolean } = {}): void {
        state.skipPermissions = Boolean(enabled);
        writeStorage(STORAGE_SKIP_PERMISSIONS_KEY, state.skipPermissions ? '1' : '0');
        syncSkipPermissionsUi();
        actions.emitQuickLaunchChange();
        if (opts.refresh !== false) {
            if (actions.isRemoteTarget()) {
                void actions.refreshPreview({ preserveValid: true });
            } else if (dom.projectDirInput.value.trim()) {
                actions.invalidatePlan();
                void actions.refreshPreview({ preserveValid: true });
            }
        }
    }

    function updateActionButtons(): void {
        updateRemoteModeUi();
        const remote = actions.isRemoteTarget();
        const hasDir = Boolean(dom.projectDirInput.value.trim());
        const terminalReady = hasDetectedAvailableTerminal();
        const allAuthFailed = actions.isAllAuthFailed();
        const accountReady = actions.isAccountReady();
        const modelMissing = actions.isModelSelectionMissing();
        const cliMissing = !remote && isActiveCliMissing();
        const modelMissingReason = state.stalePaidFallback
            ? '原模型已离线，请重新选择'
            : '请先手动选择目标模型';

        renderCliMissingCallout();
        syncSkipPermissionsUi();

        if (remote) {
            dom.launchBtn.disabled = true;
            dom.launchBtn.title = '请复制命令，在本机终端运行。';
            dom.copyBtn.disabled = !state.api || !accountReady || modelMissing || state.copying;
            dom.copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!state.hasUsableAccount
                    ? ('请先配置可用的 ' + actions.toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : '复制命令到本机终端运行'));
        } else {
            dom.launchBtn.disabled = !state.api || !accountReady || modelMissing || cliMissing || !hasDir || !state.lastValidPlan || !terminalReady || state.launching;
            if (allAuthFailed) {
                dom.launchBtn.title = '所有已启用模型来源均需重新授权';
            } else if (!state.hasUsableAccount) {
                dom.launchBtn.title = '请先配置并启用至少一个 ' + actions.toolLabel() + ' 模型来源';
            } else if (modelMissing) {
                dom.launchBtn.title = modelMissingReason;
            } else if (cliMissing) {
                dom.launchBtn.title = '本机未检测到 ' + activeCliBin() + ' 命令，请先安装后点击重新检测';
            } else if (!terminalReady) {
                dom.launchBtn.title = state.terminalsError || '尚未检测到可用终端，请点击刷新重试';
            } else if (!hasDir) {
                dom.launchBtn.title = '请先输入或选择项目目录';
            } else if (!state.lastValidPlan) {
                dom.launchBtn.title = '请等待启动命令校验通过';
            } else {
                dom.launchBtn.title = '';
            }
            dom.copyBtn.disabled = !state.api || !accountReady || modelMissing || !hasDir || !state.lastValidPlan || state.copying;
            dom.copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!state.hasUsableAccount
                    ? ('请先配置可用的 ' + actions.toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : ''));
        }
        updatePrimaryButtonLabel();
        actions.renderActionHintAndCommandBar();
        actions.emitQuickLaunchChange();
    }

    function renderTerminalPills(): void {
        if (!dom.terminalSelect) return;
        const externalAvailable = actions.isSshHost()
            ? []
            : state.terminals.filter(item => item.id !== EMBEDDED_TERMINAL_ID && item.available);
        const ordered = [EMBEDDED_TERMINAL_ENTRY, ...externalAvailable];

        const selectedItem = ordered.find(item => item.id === state.selectedTerminal);
        if (!selectedItem || !selectedItem.available) {
            state.selectedTerminal = EMBEDDED_TERMINAL_ID;
        }

        const nextOptions = ordered.map(item => ({
            value: item.id,
            label: item.id === EMBEDDED_TERMINAL_ID
                ? '内置终端'
                : (item.name === 'Terminal.app' ? 'Terminal' : item.name),
        }));
        const existingOptions = Array.from(dom.terminalSelect.options);
        const optionsChanged = existingOptions.length !== nextOptions.length
            || nextOptions.some((opt, idx) =>
                existingOptions[idx]?.value !== opt.value
                || existingOptions[idx]?.textContent !== opt.label
            );
        if (optionsChanged) {
            dom.terminalSelect.replaceChildren();
            for (const item of nextOptions) {
                const opt = document.createElement('option');
                opt.value = item.value;
                opt.textContent = item.label;
                dom.terminalSelect.append(opt);
            }
        }
        dom.terminalSelect.value = state.selectedTerminal;
        updateActionButtons();
    }

    async function selectTerminal(id: string): Promise<void> {
        if (actions.isSshHost() && id !== EMBEDDED_TERMINAL_ID) return;
        const entry = id === EMBEDDED_TERMINAL_ID
            ? EMBEDDED_TERMINAL_ENTRY
            : state.terminals.find(item => item.id === id);
        if (!id || id === state.selectedTerminal || (entry && !entry.available)) return;
        state.selectedTerminal = id;
        renderTerminalPills();
        if (id === EMBEDDED_TERMINAL_ID) {
            void refreshEmbeddedProxyStatus();
        }
        if (state.api) {
            try {
                await state.api('/api/launcher/terminals/preferred', { terminal: id });
            } catch (error: unknown) {
                setStatus('保存终端偏好失败：' + errorMessage(error), 'error');
            }
        }
        if (!actions.isRemoteTarget() && dom.projectDirInput.value.trim() && !state.lastValidPlan && !state.previewLoading) {
            void actions.refreshPreview({ preserveValid: true });
        }
    }

    async function loadTerminals(
        force = false,
        opts: { silent?: boolean; announceCli?: boolean } = {}
    ): Promise<void> {
        if (!state.api || state.loadingTerminals || actions.isRemoteTarget()) return;
        if (state.terminalsLoaded && !force) return;
        const backgroundRefresh = Boolean(state.terminalsLoaded && opts.silent && !opts.announceCli);
        state.loadingTerminals = true;
        if (!backgroundRefresh) {
            state.terminalsError = '';
            dom.refreshTerminalsBtn.disabled = true;
            if (dom.cliRecheckBtn) dom.cliRecheckBtn.disabled = true;
            renderTerminalPills();
        }
        try {
            const data = await state.api<TerminalsResponse>('/api/launcher/terminals');
            const detected = Array.isArray(data?.terminals) ? data.terminals : [];
            state.terminals = [EMBEDDED_TERMINAL_ENTRY, ...detected];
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
                            supports_no_daemon: Boolean(entry.supports_no_daemon),
                        };
                    }
                }
                state.cliTools = nextCliTools;
            }
            const pref = data?.preferred;
            if (actions.isSshHost() || pref === EMBEDDED_TERMINAL_ID) {
                state.selectedTerminal = EMBEDDED_TERMINAL_ID;
            } else {
                const preferredEntry = detected.find(item => item.id === pref && item.available);
                if (preferredEntry) {
                    state.selectedTerminal = preferredEntry.id;
                } else if (state.selectedTerminal !== EMBEDDED_TERMINAL_ID) {
                    const currentEntry = detected.find(item => item.id === state.selectedTerminal && item.available);
                    if (!currentEntry) state.selectedTerminal = EMBEDDED_TERMINAL_ID;
                }
            }
            state.terminalsLoaded = true;
            state.terminalsError = '';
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
            if (!dom.projectDirInput.value.trim() && backendDir) {
                dom.projectDirInput.value = backendDir;
                writeStorage(STORAGE_DIR_KEY, backendDir);
                needsPreviewRefresh = true;
            }
            if (actions.isSshHost() && !dom.projectDirInput.value.trim()) {
                void actions.maybePrefillSshHomeDir();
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
                    if (!state.userPickedModelTools.has(normTool)) {
                        if (state.rememberedModels[normTool] !== cleanModel) {
                            state.rememberedModels[normTool] = cleanModel;
                            if (normTool === state.activeTool) hydratedToolOrModel = true;
                        }
                        writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
                    }
                }
            }
            const backendTool = normalizeToolId(data?.last_tool);
            if (backendTool && !state.userInteractedTool) {
                state.userPickedTool = true;
                writeStorage(STORAGE_TOOL_KEY, backendTool);
                if (backendTool !== state.activeTool) {
                    state.activeTool = backendTool;
                    for (const btn of dom.toolSwitcher.querySelectorAll<HTMLButtonElement>('button[data-tool]')) {
                        btn.setAttribute('aria-pressed', String(btn.dataset.tool === state.activeTool));
                    }
                    hydratedToolOrModel = true;
                }
            }
            renderTerminalPills();
            if (hydratedToolOrModel && state.latestSnapshot) {
                actions.syncModelsForTool(true);
                if (dom.projectDirInput.value.trim()) {
                    needsPreviewRefresh = true;
                }
            }
            if (needsPreviewRefresh && dom.projectDirInput.value.trim()) {
                void actions.refreshPreview({ preserveValid: true });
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
                state.terminalsError = '检测外部终端失败：' + errorMessage(error);
                if (!state.terminalsLoaded) {
                    state.terminals = [EMBEDDED_TERMINAL_ENTRY];
                    state.selectedTerminal = EMBEDDED_TERMINAL_ID;
                }
                renderTerminalPills();
                if (!opts.silent) setStatus(state.terminalsError, 'error');
            }
        } finally {
            state.loadingTerminals = false;
            if (!backgroundRefresh) {
                dom.refreshTerminalsBtn.disabled = false;
                if (dom.cliRecheckBtn) dom.cliRecheckBtn.disabled = false;
                renderCliMissingCallout();
                syncSkipPermissionsUi();
            }
        }
    }

    dom.skipPermissionsToggle?.addEventListener('change', () => {
        setSkipPermissions(Boolean(dom.skipPermissionsToggle!.checked));
    });

    dom.terminalSelect?.addEventListener('change', () => {
        void selectTerminal(dom.terminalSelect!.value);
    });

    dom.cliRecheckBtn?.addEventListener('click', () => void loadTerminals(true, { announceCli: true }));
    dom.cliConnectBtn?.addEventListener('click', () => {
        if (window.modelcatConnections?.openClientConnect) {
            window.modelcatConnections.openClientConnect(dom.cliConnectBtn!);
        } else {
            state.callbacks.openPool?.('all', null);
        }
    });

    dom.refreshTerminalsBtn.addEventListener('click', () => void loadTerminals(true));

    actions.persistProjectDirToBackend = persistProjectDirToBackend;
    actions.persistLauncherPrefs = persistLauncherPrefs;
    actions.rememberRecentDir = rememberRecentDir;
    actions.renderRecentDirs = renderRecentDirs;
    actions.setStatus = setStatus;
    actions.isEmbeddedTerminalSelected = isEmbeddedTerminalSelected;
    actions.hasDetectedAvailableTerminal = hasDetectedAvailableTerminal;
    actions.terminalDisplayName = terminalDisplayName;
    actions.updatePrimaryButtonLabel = updatePrimaryButtonLabel;
    actions.activeCliSpec = activeCliSpec;
    actions.activeCliBin = activeCliBin;
    actions.isActiveCliMissing = isActiveCliMissing;
    actions.renderCliMissingCallout = renderCliMissingCallout;
    actions.setTerminalDefaultProxy = setTerminalDefaultProxy;
    actions.refreshEmbeddedProxyStatus = refreshEmbeddedProxyStatus;
    actions.resolveLaunchProxyEnabled = resolveLaunchProxyEnabled;
    actions.updateRemoteModeUi = updateRemoteModeUi;
    actions.updateActionButtons = updateActionButtons;
    actions.renderTerminalPills = renderTerminalPills;
    actions.selectTerminal = selectTerminal;
    actions.loadTerminals = loadTerminals;
    actions.syncSkipPermissionsUi = syncSkipPermissionsUi;
    actions.setSkipPermissions = setSkipPermissions;
}
