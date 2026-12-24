import type { TerminalSessionSummary } from '../types';
import type {
    LaunchResultResponse,
    LauncherContext,
    LauncherPayload,
    LocalKeyResponse,
    PreviewPlanResponse,
} from './types';
import {
    AUTO_MODEL_SENTINEL,
    EMBEDDED_TERMINAL_ID,
    asApiError,
    errorMessage,
    formatAgyCliModelArg,
    isProxyUnavailableApiError,
    normalizeDirForStorage,
    shellQuote,
    tomlEscapeBasic,
} from './utils';

export function registerLaunch(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function buildRemoteShellCommand(apiKey: string): string {
        const dir = dom.projectDirInput.value.trim();
        const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
        const rawModel = dom.modelSelect.value.trim();
        const { baseUrl: scopedOrigin, model, pinned } = actions.splitRemoteLauncherRouteScope(
            origin,
            rawModel,
            actions.selectedModelRouteMeta()
        );
        const parts: string[] = [];
        if (dir) parts.push('cd ' + shellQuote(dir) + ' &&');
        if (state.activeTool === 'codex') {
            const baseUrl = scopedOrigin + '/v1';
            const providerTable = 'model_providers.modelcat={ name="ModelCat", base_url="'
                + tomlEscapeBasic(baseUrl)
                + '", env_key="MODELCAT_API_KEY", wire_api="responses" }';
            const cmd = [
                'MODELCAT_API_KEY=' + shellQuote(apiKey),
                'codex',
            ];
            if (state.cliTools.codex?.supports_no_daemon) cmd.push('--no-daemon');
            cmd.push(
                '-c', shellQuote('model_provider="modelcat"'),
                '-c', shellQuote(providerTable),
            );
            if (model) cmd.push('-m', shellQuote(model));
            if (state.skipPermissions) cmd.push('--dangerously-bypass-approvals-and-sandbox');
            parts.push(cmd.join(' '));
        } else if (state.activeTool === 'claude') {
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
            if (state.skipPermissions) cmd.push('--dangerously-skip-permissions');
            parts.push(cmd.join(' '));
        } else {
            const cliModel = model ? formatAgyCliModelArg(model) : '';
            const settings: { modelProvider: string; model?: string } = { modelProvider: 'gemini' };
            if (cliModel) settings.model = cliModel;
            const cmd = [
                'GEMINI_API_KEY=' + shellQuote(apiKey),
                'GOOGLE_GEMINI_BASE_URL=' + shellQuote(scopedOrigin),
                'agy',
                '--settings', shellQuote(JSON.stringify(settings)),
            ];
            if (cliModel) cmd.push('--model', shellQuote(cliModel));
            if (state.skipPermissions) cmd.push('--dangerously-skip-permissions');
            parts.push(cmd.join(' '));
        }
        return parts.join(' ');
    }

    function invalidatePlan(): void {
        state.lastValidPlan = false;
        state.lastPreviewPayloadKey = '';
        state.previewError = '';
        actions.updateActionButtons();
    }

    function setCmdExpanded(expanded: boolean): void {
        state.cmdExpanded = Boolean(expanded);
        if (dom.cmdBar) dom.cmdBar.dataset.expanded = String(state.cmdExpanded);
        if (dom.expandBtn) {
            dom.expandBtn.textContent = state.cmdExpanded ? '收起' : '展开';
            dom.expandBtn.setAttribute('aria-expanded', String(state.cmdExpanded));
        }
    }

    function renderActionHintAndCommandBar(): void {
        const remote = actions.isRemoteTarget();
        const dir = dom.projectDirInput.value.trim();
        const hasDir = Boolean(dir);
        const terminalReady = actions.hasDetectedAvailableTerminal();
        const hasCommand = Boolean(dom.previewCode.textContent?.trim());
        const allAuthFailed = actions.isAllAuthFailed();
        const accountReady = actions.isAccountReady();
        const modelMissing = actions.isModelSelectionMissing();
        const cliMissing = !remote && actions.isActiveCliMissing();
        const previewPending = state.previewLoading || state.previewTimer !== 0;
        const initialTerminalsPending = !state.terminalsLoaded && state.loadingTerminals;
        const readyForTerminalBar = remote
            ? (accountReady && !modelMissing && hasCommand)
            : (accountReady && !modelMissing && hasDir && state.lastValidPlan && terminalReady && hasCommand);

        let actionHint = '';
        if (!remote && dom.launchBtn.disabled && !state.launching && state.latestSnapshot) {
            if (allAuthFailed) {
                actionHint = '所有已启用模型来源均需重新授权';
            } else if (!state.hasUsableAccount) {
                if (dom.emptyCta.hidden) {
                    actionHint = '请先配置可用的 ' + actions.toolLabel() + ' 模型来源';
                }
            } else if (modelMissing) {
                actionHint = state.stalePaidFallback ? '原模型已离线，请重新选择' : '请先选择目标模型';
            } else if (cliMissing) {
                if (!dom.cliMissingBox || dom.cliMissingBox.hidden) {
                    actionHint = '请先安装本机命令';
                }
            } else if (!terminalReady) {
                if (!initialTerminalsPending) {
                    actionHint = state.terminalsError || '未检测到可用终端';
                }
            } else if (!hasDir) {
                if (!initialTerminalsPending) {
                    actionHint = '请先选择项目目录';
                }
            } else if (!state.lastValidPlan && !previewPending && !state.previewError) {
                actionHint = '请等待启动命令校验通过';
            }
        }

        if (dom.actionHintEl) {
            dom.actionHintEl.textContent = actionHint;
            dom.actionHintEl.hidden = !actionHint;
        }
        if (dom.cmdStrip) dom.cmdStrip.hidden = !(remote && readyForTerminalBar);
        if (!readyForTerminalBar && state.cmdExpanded) setCmdExpanded(false);
        if (dom.readinessErrorEl) {
            const errText = (!readyForTerminalBar && !remote && state.previewError) ? state.previewError : '';
            dom.readinessErrorEl.textContent = errText;
            dom.readinessErrorEl.hidden = !errText;
        }
        if (dom.inlineCopyBtn) dom.inlineCopyBtn.disabled = dom.copyBtn.disabled;
    }

    function buildPayload(): LauncherPayload {
        const { isCrossPoolAutoEffective } = actions;
        return {
            project_dir: dom.projectDirInput.value.trim(),
            model: dom.modelSelect.value || null,
            terminal: (state.selectedTerminal && state.selectedTerminal !== EMBEDDED_TERMINAL_ID) ? state.selectedTerminal : null,
            extra_args: [],
            cross_pool_auto: isCrossPoolAutoEffective(),
            skip_permissions: state.skipPermissions,
        };
    }

    function currentPreviewKey(): string {
        return JSON.stringify([actions.isRemoteTarget(), state.activeTool, buildPayload()]);
    }

    function schedulePreview(delay = 200, opts: { preserveValid?: boolean } = {}): void {
        window.clearTimeout(state.previewTimer);
        state.previewTimer = window.setTimeout(() => {
            state.previewTimer = 0;
            void refreshPreview(opts);
        }, delay);
    }

    async function refreshPreview(
        { rememberOnSuccess = false, preserveValid = false, force = false }: { rememberOnSuccess?: boolean; preserveValid?: boolean; force?: boolean } = {}
    ): Promise<void> {
        const payloadKey = currentPreviewKey();
        if (!force && !rememberOnSuccess && state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey) {
            return;
        }
        window.clearTimeout(state.previewTimer);
        state.previewTimer = 0;
        state.previewController?.abort();
        state.previewController = null;
        state.previewLoading = false;
        state.inFlightPreviewPayloadKey = '';
        state.previewError = '';

        if (actions.isModelSelectionMissing()) {
            state.lastValidPlan = false;
            state.lastPreviewPayloadKey = '';
            if (dom.previewCode.textContent) dom.previewCode.textContent = '';
            actions.updateActionButtons();
            return;
        }

        if (actions.isRemoteTarget()) {
            state.lastValidPlan = actions.isAccountReady();
            state.lastPreviewPayloadKey = state.lastValidPlan ? payloadKey : '';
            const nextCmd = buildRemoteShellCommand('••••');
            if (dom.previewCode.textContent !== nextCmd) dom.previewCode.textContent = nextCmd;
            actions.updateActionButtons();
            return;
        }

        const dir = dom.projectDirInput.value.trim();
        if (!dir) {
            state.lastValidPlan = false;
            state.lastPreviewPayloadKey = '';
            if (dom.previewCode.textContent) dom.previewCode.textContent = '';
            actions.updateActionButtons();
            return;
        }
        if (!state.api) return;

        const keepValid = Boolean(preserveValid && state.lastValidPlan);
        const controller = new AbortController();
        state.previewController = controller;
        state.previewLoading = true;
        state.inFlightPreviewPayloadKey = payloadKey;
        if (!keepValid) {
            state.lastValidPlan = false;
            state.lastPreviewPayloadKey = '';
        }
        actions.updateActionButtons();
        try {
            const plan = await state.api<PreviewPlanResponse>(actions.endpointBase() + '/preview', buildPayload(), controller.signal);
            if (state.previewController !== controller) return;
            state.previewLoading = false;
            state.inFlightPreviewPayloadKey = '';
            state.previewError = '';
            state.lastValidPlan = true;
            state.lastPreviewPayloadKey = payloadKey;
            const nextCmd = plan.display_command || '';
            if (dom.previewCode.textContent !== nextCmd) dom.previewCode.textContent = nextCmd;
            if (rememberOnSuccess && normalizeDirForStorage(dom.projectDirInput.value) === normalizeDirForStorage(dir)) {
                actions.rememberRecentDir(dir);
            }
        } catch (error: unknown) {
            if (controller.signal.aborted || state.previewController !== controller) return;
            const err = asApiError(error);
            state.previewLoading = false;
            state.inFlightPreviewPayloadKey = '';
            state.lastValidPlan = false;
            state.lastPreviewPayloadKey = '';
            if (dom.previewCode.textContent) dom.previewCode.textContent = '';
            state.previewError = err.status === 404
                ? '当前节点尚未启用 ' + actions.toolLabel() + ' 启动接口，请升级/重启节点后重试'
                : '无法生成启动命令：' + errorMessage(error);
        } finally {
            if (state.previewController === controller) {
                state.previewController = null;
                state.previewLoading = false;
                state.inFlightPreviewPayloadKey = '';
                actions.updateActionButtons();
            }
        }
    }

    async function copyShellCommand(): Promise<void> {
        if (!state.api || state.copying) return;
        if (!actions.isAccountReady()) {
            actions.setStatus(
                actions.isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + actions.toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (actions.isModelSelectionMissing()) {
            actions.setStatus(
                state.stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型',
                'error'
            );
            (dom.modelPickerTrigger || dom.modelSelect).focus();
            return;
        }
        const remote = actions.isRemoteTarget();
        const dir = dom.projectDirInput.value.trim();
        if (!remote && !dir) {
            actions.setStatus('请先输入项目目录', 'error');
            dom.projectDirInput.focus();
            return;
        }
        state.copying = true;
        actions.updateActionButtons();
        const payload = buildPayload();
        try {
            let copied = false;
            if (remote) {
                const { key } = await state.api<LocalKeyResponse>('/api/local-key');
                if (!key) throw new Error('无法读取本地网关密钥');
                const command = buildRemoteShellCommand(key);
                await navigator.clipboard.writeText(command);
                copied = true;
            } else {
                if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
                    try {
                        const blobPromise = state.api<PreviewPlanResponse>(actions.endpointBase() + '/preview', payload).then(plan => {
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
                    const plan = await state.api<PreviewPlanResponse>(actions.endpointBase() + '/preview', payload);
                    if (!plan?.shell_command) throw new Error('未能生成启动命令');
                    await navigator.clipboard.writeText(plan.shell_command);
                }
            }
            if (dir) actions.rememberRecentDir(dir);
            const msg = '已复制，可直接粘贴到终端回车';
            actions.setStatus(msg, 'ok');
            window.clearTimeout(state.copyTimer);
            dom.copyBtn.dataset.copied = 'true';
            dom.copyBtn.replaceChildren(document.createTextNode('已复制'));
            window.modelcatVisuals?.setIcon?.(dom.copyBtn, 'check');
            if (dom.inlineCopyBtn) {
                dom.inlineCopyBtn.dataset.copied = 'true';
                window.modelcatVisuals?.setIcon?.(dom.inlineCopyBtn, 'check');
            }
            state.copyTimer = window.setTimeout(() => {
                delete dom.copyBtn.dataset.copied;
                dom.copyBtn.replaceChildren(document.createTextNode('复制命令'));
                window.modelcatVisuals?.setIcon?.(dom.copyBtn, 'copy');
                if (dom.inlineCopyBtn) {
                    delete dom.inlineCopyBtn.dataset.copied;
                    window.modelcatVisuals?.setIcon?.(dom.inlineCopyBtn, 'copy');
                }
            }, 2200);
        } catch (error: unknown) {
            const msg = '复制失败：' + errorMessage(error);
            actions.setStatus(msg, 'error');
            state.notify(msg);
        } finally {
            state.copying = false;
            actions.updateActionButtons();
        }
    }

    async function launchTerminal(): Promise<void> {
        if (!state.api || state.launching || actions.isRemoteTarget()) return;
        if (!actions.isAccountReady()) {
            actions.setStatus(
                actions.isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + actions.toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (actions.isModelSelectionMissing()) {
            actions.setStatus(
                state.stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型',
                'error'
            );
            (dom.modelPickerTrigger || dom.modelSelect).focus();
            return;
        }
        if (actions.isActiveCliMissing()) {
            actions.setStatus(`本机未检测到 ${actions.activeCliBin()} 命令，请先安装后点击重新检测`, 'error');
            return;
        }
        if (!actions.hasDetectedAvailableTerminal()) {
            actions.setStatus(state.terminalsError || '未检测到可用本机终端，请点击刷新重试', 'error');
            return;
        }
        const dir = dom.projectDirInput.value.trim();
        if (!dir) {
            actions.setStatus('请先输入项目目录', 'error');
            dom.projectDirInput.focus();
            return;
        }
        const launchSnapshot = {
            tool: state.activeTool,
            label: actions.toolLabel(),
            model: dom.modelSelect.value || '',
            allowEmptyAuto: state.allowEmptyAutoModel,
            terminal: state.selectedTerminal,
            embedded: actions.isEmbeddedTerminalSelected(),
            crossPoolAuto: actions.isCrossPoolAutoEffective(),
            skipPermissions: state.skipPermissions,
            endpoint: actions.endpointBase(),
            payload: buildPayload(),
        };
        state.launching = true;
        actions.updateActionButtons();
        if (launchSnapshot.embedded) {
            actions.setStatus('正在内置终端中启动 ' + launchSnapshot.label + '…');
            try {
                const initialTermSize = window.modelcatTerminal?.estimateSize?.() || { cols: 120, rows: 36 };
                const useProxy = await actions.resolveLaunchProxyEnabled();
                let session: TerminalSessionSummary;
                try {
                    session = await state.api<TerminalSessionSummary>('/api/terminal/sessions', {
                        tool: launchSnapshot.tool,
                        cwd: dir,
                        model_id: launchSnapshot.model || null,
                        cross_pool_auto: launchSnapshot.crossPoolAuto,
                        proxy_enabled: useProxy,
                        skip_permissions: launchSnapshot.skipPermissions,
                        cols: initialTermSize.cols,
                        rows: initialTermSize.rows,
                    });
                } catch (proxyErr: unknown) {
                    if (useProxy && isProxyUnavailableApiError(proxyErr)) {
                        state.embeddedProxyStatus = {
                            available: false,
                            egress_reason: asApiError(proxyErr).egress_reason || 'unavailable',
                            note: errorMessage(proxyErr),
                        };
                        session = await state.api<TerminalSessionSummary>('/api/terminal/sessions', {
                            tool: launchSnapshot.tool,
                            cwd: dir,
                            model_id: launchSnapshot.model || null,
                            cross_pool_auto: launchSnapshot.crossPoolAuto,
                            proxy_enabled: false,
                            skip_permissions: launchSnapshot.skipPermissions,
                            cols: initialTermSize.cols,
                            rows: initialTermSize.rows,
                        });
                        const directLabel = actions.isSshHost() ? '远端直连' : '本机直连';
                        state.notify(`固定出口暂不可用，已使用${directLabel}打开终端`);
                    } else {
                        throw proxyErr;
                    }
                }
                actions.rememberRecentDir(dir);
                actions.persistLauncherPrefs({
                    tool: launchSnapshot.tool,
                    model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ''),
                    last_tool: launchSnapshot.tool,
                });
                const msg = '已在内置终端中启动 ' + launchSnapshot.label;
                actions.setStatus(msg, 'ok');
                state.callbacks.openEmbeddedTerminal?.(session);
            } catch (error: unknown) {
                const err = asApiError(error);
                const rawErrMsg = errorMessage(error);
                const msg = '启动失败：' + rawErrMsg;
                actions.setStatus(msg, 'error', { code: err.code, egress_reason: err.egress_reason });
                state.notify(msg);
            } finally {
                state.launching = false;
                actions.updateActionButtons();
            }
            return;
        }
        actions.setStatus('正在向 ' + actions.terminalDisplayName(launchSnapshot.terminal) + ' 发送 ' + launchSnapshot.label + ' 启动命令…');
        try {
            const result = await state.api<LaunchResultResponse>(launchSnapshot.endpoint + '/launch', launchSnapshot.payload);
            actions.rememberRecentDir(dir);
            actions.persistLauncherPrefs({
                tool: launchSnapshot.tool,
                model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ''),
                last_tool: launchSnapshot.tool,
            });
            const termName = actions.terminalDisplayName(result?.terminal || launchSnapshot.terminal) || '终端';
            const msg = '已向 ' + termName + ' 发送 ' + launchSnapshot.label + ' 启动命令';
            actions.setStatus(msg, 'ok');
            state.notify(msg);
        } catch (error: unknown) {
            const msg = '启动失败：' + errorMessage(error);
            actions.setStatus(msg, 'error');
            state.notify(msg);
        } finally {
            state.launching = false;
            actions.updateActionButtons();
        }
    }

    async function copyCliInstallCommand(): Promise<void> {
        const cmd = actions.activeCliSpec().installCommand;
        if (!cmd || !dom.cliInstallBtn) return;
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
            actions.setStatus('复制失败，请手动执行：' + cmd, 'error');
            return;
        }
        actions.setStatus('已复制安装命令：' + cmd, 'ok');
        window.clearTimeout(state.cliInstallCopyTimer);
        dom.cliInstallBtn.dataset.copied = 'true';
        dom.cliInstallBtn.replaceChildren(document.createTextNode('已复制'));
        window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, 'check');
        state.cliInstallCopyTimer = window.setTimeout(() => {
            if (!dom.cliInstallBtn) return;
            delete dom.cliInstallBtn.dataset.copied;
            dom.cliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
            window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, 'copy');
        }, 2000);
    }

    dom.cliInstallBtn?.addEventListener('click', () => void copyCliInstallCommand());
    dom.launchBtn.addEventListener('click', () => void launchTerminal());
    dom.copyBtn.addEventListener('click', () => void copyShellCommand());
    dom.inlineCopyBtn?.addEventListener('click', () => void copyShellCommand());
    dom.expandBtn?.addEventListener('click', () => setCmdExpanded(!state.cmdExpanded));

    actions.buildRemoteShellCommand = buildRemoteShellCommand;
    actions.invalidatePlan = invalidatePlan;
    actions.setCmdExpanded = setCmdExpanded;
    actions.renderActionHintAndCommandBar = renderActionHintAndCommandBar;
    actions.buildPayload = buildPayload;
    actions.currentPreviewKey = currentPreviewKey;
    actions.schedulePreview = schedulePreview;
    actions.refreshPreview = refreshPreview;
    actions.copyShellCommand = copyShellCommand;
    actions.launchTerminal = launchTerminal;
    actions.copyCliInstallCommand = copyCliInstallCommand;
}
