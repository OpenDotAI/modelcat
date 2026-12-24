import type {
    QuickLaunchPickerGroup,
    QuickLaunchPickerItem,
    QuickLaunchResult,
    QuickLaunchState,
    QuickLaunchToolId,
    TerminalSessionSummary,
} from '../types';
import type { LauncherContext } from './types';
import {
    AUTO_MODEL_SENTINEL,
    SKIP_PERMISSIONS_TITLE,
    STORAGE_DIR_KEY,
    asApiError,
    errorMessage,
    isProxyUnavailableApiError,
    readRecentDirs,
    writeStorage,
} from './utils';

export function registerQuickLaunch(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function emitQuickLaunchChange(): void {
        if (state.quickLaunchListeners.size === 0) return;
        for (const listener of [...state.quickLaunchListeners]) {
            try {
                listener();
            } catch {
                // Keep other subscribers resilient
            }
        }
    }

    function clearQuickLaunchError(): void {
        state.quickLaunchError = '';
        state.quickLaunchErrorCode = '';
        state.quickLaunchErrorEgressReason = '';
    }

    function getQuickLaunchState(): QuickLaunchState {
        const remote = actions.isRemoteTarget();
        const dir = dom.projectDirInput.value;
        const trimmedDir = dir.trim();
        const hasDir = Boolean(trimmedDir);
        const allAuthFailed = actions.isAllAuthFailed();
        const accountReady = actions.isAccountReady();
        const modelMissing = actions.isModelSelectionMissing();
        const cliMissing = !remote && actions.isActiveCliMissing();
        const spec = actions.activeCliSpec();
        const currentModelVal = dom.modelSelect.value;
        const isStale = Boolean(state.stalePaidFallback && !currentModelVal);
        const selectedItem = isStale ? null : (state.pickerItemsByValue.get(currentModelVal) ?? null);
        const autoFallbackLabel = '自动（使用 ' + actions.toolLabel() + ' 默认模型）';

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

        const modelMissingReason = state.stalePaidFallback
            ? '原模型已离线，请重新选择'
            : '请先手动选择目标模型';

        let disabledReason = '';
        if (remote) {
            disabledReason = '内置终端仅在本机可用，请前往完整启动器复制命令';
        } else if (allAuthFailed) {
            disabledReason = '所有已启用模型来源均需重新授权';
        } else if (!state.hasUsableAccount) {
            disabledReason = '请先配置并启用至少一个 ' + actions.toolLabel() + ' 模型来源';
        } else if (modelMissing) {
            disabledReason = modelMissingReason;
        } else if (cliMissing) {
            disabledReason = '本机未检测到 ' + actions.activeCliBin() + ' 命令，请先安装后重试';
        } else if (!hasDir) {
            disabledReason = '请先输入或选择项目目录';
        } else if (!state.lastValidPlan) {
            disabledReason = state.previewError || '请等待启动目录校验通过';
        }

        const canLaunch = !remote
            && Boolean(state.api)
            && accountReady
            && !modelMissing
            && !cliMissing
            && hasDir
            && state.lastValidPlan
            && !state.launching;

        const clonedAutoItem: QuickLaunchPickerItem | null = state.pickerAutoItem ? { ...state.pickerAutoItem } : null;
        const clonedGroups: QuickLaunchPickerGroup[] = state.pickerGroups.map(group => ({
            label: group.label,
            items: group.items.map(item => ({ ...item })),
        }));

        const activeErrorText = state.quickLaunchError || (!remote && hasDir ? state.previewError : '');

        return {
            activeTool: state.activeTool,
            toolLabel: actions.toolLabel(),
            projectDir: dir,
            recentDirs: readRecentDirs(5),
            canPickDir: actions.canPickProjectDir(),
            selectedModel: currentModelVal,
            selectedModelDisplay,
            selectedModelBadge,
            selectedModelBadgeTone,
            selectedModelIsAuto,
            selectedModelStale: isStale,
            pickerAutoItem: clonedAutoItem,
            pickerGroups: clonedGroups,
            skipPermissions: state.skipPermissions,
            skipPermissionsTitle: SKIP_PERMISSIONS_TITLE,
            cliMissing,
            cliMissingText: spec.missingText,
            cliInstallCommand: spec.installCommand || '',
            hasUsableAccount: state.hasUsableAccount,
            hasAnyToolAccount: state.hasAnyToolAccount,
            canLaunch,
            launching: state.launching,
            disabledReason,
            errorText: activeErrorText,
            errorCode: state.quickLaunchError ? (state.quickLaunchErrorCode || undefined) : undefined,
            errorEgressReason: state.quickLaunchError ? (state.quickLaunchErrorEgressReason || undefined) : undefined,
            isRemote: remote,
        };
    }

    function prepareQuickLaunch(): void {
        clearQuickLaunchError();
        actions.updateActionButtons();
        if (!actions.isRemoteTarget()) {
            void actions.loadTerminals(state.terminalsLoaded, { silent: true });
            void actions.refreshEmbeddedProxyStatus();
        }
        if (actions.isRemoteTarget() || dom.projectDirInput.value.trim()) {
            const payloadKey = actions.currentPreviewKey();
            const alreadyValidSame = state.lastValidPlan && state.lastPreviewPayloadKey === payloadKey;
            const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
            if (!alreadyValidSame && !alreadyInFlightSame) {
                void actions.refreshPreview({ preserveValid: true });
            }
        }
        if (actions.isSshHost() && !dom.projectDirInput.value.trim()) {
            void actions.maybePrefillSshHomeDir();
        }
        void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
        emitQuickLaunchChange();
    }

    function setQuickLaunchTool(tool: QuickLaunchToolId): void {
        clearQuickLaunchError();
        state.userPickedTool = true;
        state.userInteractedTool = true;
        actions.setActiveTool(tool, { persist: true });
        emitQuickLaunchChange();
    }

    function setQuickLaunchProjectDir(dir: string, opts: { immediate?: boolean } = {}): void {
        clearQuickLaunchError();
        if (state.previewController) {
            state.previewController.abort();
            state.previewController = null;
        }
        const nextVal = String(dir ?? '');
        dom.projectDirInput.value = nextVal;
        const trimmed = nextVal.trim();
        if (opts.immediate && trimmed) {
            actions.rememberRecentDir(trimmed, true);
        } else {
            actions.persistProjectDirToBackend(trimmed, { recordRecent: false });
            actions.renderRecentDirs();
        }
        actions.invalidatePlan();
        if (opts.immediate) {
            void actions.refreshPreview();
        } else {
            actions.schedulePreview(200);
        }
        emitQuickLaunchChange();
    }

    async function pickQuickLaunchDirInner(): Promise<string | null> {
        if (actions.isSshHost()) {
            if (!state.api) {
                state.quickLaunchError = '远端连接尚未就绪，请稍候重试';
                state.quickLaunchErrorCode = '';
                state.quickLaunchErrorEgressReason = '';
                emitQuickLaunchChange();
                return null;
            }
            dom.chooseDirBtn.disabled = true;
            try {
                const selected = await actions.openRemoteDirPicker(dom.projectDirInput.value.trim() || undefined);
                if (selected) {
                    clearQuickLaunchError();
                    dom.projectDirInput.value = selected;
                    writeStorage(STORAGE_DIR_KEY, selected);
                    actions.rememberRecentDir(selected);
                    actions.setStatus('');
                    actions.invalidatePlan();
                    emitQuickLaunchChange();
                    await actions.refreshPreview();
                    return selected;
                }
                return null;
            } catch (error: unknown) {
                state.quickLaunchError = errorMessage(error);
                state.quickLaunchErrorCode = '';
                state.quickLaunchErrorEgressReason = '';
                emitQuickLaunchChange();
                return null;
            } finally {
                dom.chooseDirBtn.disabled = false;
            }
        }
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            state.quickLaunchError = '仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径';
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return null;
        }
        dom.chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(dom.projectDirInput.value.trim() || undefined);
            if (selected) {
                clearQuickLaunchError();
                dom.projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
                actions.rememberRecentDir(selected);
                actions.setStatus('');
                actions.invalidatePlan();
                emitQuickLaunchChange();
                await actions.refreshPreview();
                return selected;
            }
            return null;
        } catch (error: unknown) {
            state.quickLaunchError = errorMessage(error);
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return null;
        } finally {
            dom.chooseDirBtn.disabled = false;
        }
    }

    async function pickQuickLaunchDir(): Promise<string | null> {
        if (state.quickLaunchDirPickInFlight) return null;
        state.quickLaunchDirPickInFlight = true;
        try {
            return await pickQuickLaunchDirInner();
        } finally {
            state.quickLaunchDirPickInFlight = false;
        }
    }

    function setQuickLaunchModel(value: string): void {
        clearQuickLaunchError();
        dom.modelSelect.value = value;
        actions.handleModelSelectionChanged();
        emitQuickLaunchChange();
    }

    function setQuickLaunchSkipPermissions(checked: boolean): void {
        clearQuickLaunchError();
        actions.setSkipPermissions(Boolean(checked));
    }

    async function launchEmbeddedFromQuickLaunch(
        opts: { targetSlotIndex?: number | null } = {}
    ): Promise<QuickLaunchResult> {
        if (!state.api || state.launching) {
            return { ok: false, error: state.launching ? '正在启动中，请稍候' : '本地服务尚未就绪' };
        }
        if (actions.isRemoteTarget()) {
            const msg = '内置终端仅在本机可用，请前往完整启动器复制命令';
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (!actions.isAccountReady()) {
            const msg = actions.isAllAuthFailed()
                ? '所有已启用模型来源均需重新授权'
                : ('请先配置并启用至少一个 ' + actions.toolLabel() + ' 模型来源');
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (actions.isModelSelectionMissing()) {
            const msg = state.stalePaidFallback ? '原模型已离线，请重新选择' : '请先手动选择目标模型';
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        if (actions.isActiveCliMissing()) {
            const msg = `本机未检测到 ${actions.activeCliBin()} 命令，请先安装后重试`;
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }
        const dir = dom.projectDirInput.value.trim();
        if (!dir) {
            const msg = '请先输入项目目录';
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = '';
            state.quickLaunchErrorEgressReason = '';
            emitQuickLaunchChange();
            return { ok: false, error: msg };
        }

        const targetSlot = typeof opts.targetSlotIndex === 'number' ? opts.targetSlotIndex : undefined;
        const launchSnapshot = {
            tool: state.activeTool,
            label: actions.toolLabel(),
            model: dom.modelSelect.value || '',
            allowEmptyAuto: state.allowEmptyAutoModel,
            crossPoolAuto: actions.isCrossPoolAutoEffective(),
            skipPermissions: state.skipPermissions,
        };

        clearQuickLaunchError();
        state.launching = true;
        actions.updateActionButtons();
        try {
            const initialTermSize = window.modelcatTerminal?.estimateSize?.(targetSlot) || { cols: 120, rows: 36 };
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
            window.modelcatTerminal?.attachSession?.(session, targetSlot);
            return { ok: true, session };
        } catch (error: unknown) {
            const err = asApiError(error);
            const rawErrMsg = errorMessage(error);
            const msg = '启动失败：' + rawErrMsg;
            state.quickLaunchError = msg;
            state.quickLaunchErrorCode = err.code || '';
            state.quickLaunchErrorEgressReason = err.egress_reason || '';
            emitQuickLaunchChange();
            return {
                ok: false,
                error: msg,
                code: err.code,
                egress_reason: err.egress_reason,
            };
        } finally {
            state.launching = false;
            actions.updateActionButtons();
        }
    }

    function subscribeQuickLaunch(listener: () => void): () => void {
        state.quickLaunchListeners.add(listener);
        return () => {
            state.quickLaunchListeners.delete(listener);
        };
    }

    actions.emitQuickLaunchChange = emitQuickLaunchChange;
    actions.clearQuickLaunchError = clearQuickLaunchError;
    actions.getQuickLaunchState = getQuickLaunchState;
    actions.prepareQuickLaunch = prepareQuickLaunch;
    actions.setQuickLaunchTool = setQuickLaunchTool;
    actions.setQuickLaunchProjectDir = setQuickLaunchProjectDir;
    actions.pickQuickLaunchDir = pickQuickLaunchDir;
    actions.setQuickLaunchModel = setQuickLaunchModel;
    actions.setQuickLaunchSkipPermissions = setQuickLaunchSkipPermissions;
    actions.launchEmbeddedFromQuickLaunch = launchEmbeddedFromQuickLaunch;
    actions.subscribeQuickLaunch = subscribeQuickLaunch;
}
