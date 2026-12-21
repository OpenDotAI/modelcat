import type { QuickLaunchPickerItem, QuickLaunchState, QuickLaunchToolId, TerminalSessionSummary } from '../types';
import { apiPathForHost, LOCAL_HOST_ID } from './hosts';
import type { TerminalContext, TerminalSession } from './types';
import { pathBasename } from './utils';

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

interface RemoteQlHostState {
    hostId: string;
    loading: boolean;
    launching: boolean;
    activeTool: QuickLaunchToolId;
    projectDir: string;
    selectedModel: string;
    skipPermissions: boolean;
    errorText: string;
    models: Array<{ id: string; label: string; groupLabel: string; badge: string }>;
    cliStatus: Partial<Record<QuickLaunchToolId, { installed: boolean; installCommand?: string }>>;
    recentDirs: string[];
}

export function registerQuickLaunch(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    const remoteQlByHost = new Map<string, RemoteQlHostState>();
    let remoteQlLoadSeq = 0;

    function isRemoteTargetHost(): boolean {
        return actions.getSelectedTargetHostId() !== LOCAL_HOST_ID;
    }

    function getOrCreateRemoteQl(hostId: string): RemoteQlHostState {
        let entry = remoteQlByHost.get(hostId);
        if (!entry) {
            let defaultDir = '';
            for (const sid of state.sessionsOrder) {
                const t = state.tabs.get(sid);
                if (t && t.hostId === hostId && t.session.cwd) {
                    defaultDir = t.session.cwd;
                    break;
                }
            }
            entry = {
                hostId,
                loading: false,
                launching: false,
                activeTool: 'agy',
                projectDir: defaultDir,
                selectedModel: '',
                skipPermissions: false,
                errorText: '',
                models: [],
                cliStatus: {},
                recentDirs: defaultDir ? [defaultDir] : [],
            };
            remoteQlByHost.set(hostId, entry);
        }
        return entry;
    }

    function buildRemoteQuickLaunchState(hostId: string): QuickLaunchState {
        const remote = getOrCreateRemoteQl(hostId);
        const toolMeta = REMOTE_QL_TOOL_META[remote.activeTool];
        const cli = remote.cliStatus[remote.activeTool];
        const cliMissing = Boolean(cli && !cli.installed);
        const hostLabel = actions.getHostLabel(hostId);
        const hostInfo = actions.getHostById(hostId);
        const selectedModelObj = remote.selectedModel
            ? remote.models.find(m => m.id === remote.selectedModel)
            : null;
        const grouped = new Map<string, QuickLaunchPickerItem[]>();
        for (const m of remote.models) {
            const list = grouped.get(m.groupLabel) || [];
            list.push({
                value: m.id,
                displayName: m.label,
                sourceBadge: m.badge,
                groupLabel: m.groupLabel,
                isAuto: false,
            });
            grouped.set(m.groupLabel, list);
        }
        const pickerGroups = Array.from(grouped.entries()).map(([label, items]) => ({
            id: label,
            label,
            items,
        }));
        const autoItem: QuickLaunchPickerItem = {
            value: '',
            displayName: '自动选择（远端推荐）',
            sourceBadge: hostLabel,
            groupLabel: '',
            isAuto: true,
        };
        const dirReady = Boolean(remote.projectDir.trim());
        const canLaunch = !remote.loading && !remote.launching && !cliMissing && dirReady && Boolean(hostInfo?.connected);
        let disabledReason = '';
        if (remote.loading) disabledReason = `正在连接并读取 ${hostLabel} 配置…`;
        else if (!hostInfo?.connected) disabledReason = `${hostLabel} 尚未连接`;
        else if (cliMissing) disabledReason = `${hostLabel} 未检测到 ${toolMeta.cliBin}`;
        else if (!dirReady) disabledReason = '请先输入远端主机目录';

        return {
            activeTool: remote.activeTool,
            toolLabel: toolMeta.label,
            projectDir: remote.projectDir,
            recentDirs: remote.recentDirs,
            canPickDir: false,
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
            selectedModel: remote.selectedModel,
            selectedModelDisplay: selectedModelObj ? selectedModelObj.label : '自动选择（远端推荐）',
            selectedModelBadge: selectedModelObj ? selectedModelObj.badge : hostLabel,
            selectedModelIsAuto: !selectedModelObj,
            selectedModelStale: false,
            pickerAutoItem: autoItem,
            pickerGroups,
        };
    }

    async function loadRemoteQuickLaunchInfo(hostId: string): Promise<void> {
        if (!state.api) return;
        const remote = getOrCreateRemoteQl(hostId);
        const seq = ++remoteQlLoadSeq;
        remote.loading = true;
        remote.errorText = '';
        renderQuickLaunch();

        const connected = await actions.ensureHostConnected(hostId);
        if (seq !== remoteQlLoadSeq) return;
        if (!connected.ok) {
            remote.loading = false;
            remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(hostId)}`;
            renderQuickLaunch();
            return;
        }

        const [termRes, statusRes, filesRes] = await Promise.allSettled([
            state.api<{
                cli?: Record<string, { installed?: boolean; install_command?: string }>;
                tools?: Record<string, { installed?: boolean; install_command?: string }>;
            }>(apiPathForHost(hostId, '/api/launcher/terminals')),
            state.api<{
                models?: Array<{ id?: string; name?: string; display_name?: string; provider?: string; source?: string }>;
                pool?: { models?: Array<{ id?: string; name?: string; display_name?: string; provider?: string; source?: string }> };
            }>(apiPathForHost(hostId, '/api/status')),
            state.api<{ dir?: string }>(apiPathForHost(hostId, '/api/terminal/files?limit=1')),
        ]);
        if (seq !== remoteQlLoadSeq) return;

        if (termRes.status === 'fulfilled' && termRes.value) {
            const rawMap = termRes.value.cli || termRes.value.tools || {};
            for (const tid of ['agy', 'codex', 'claude'] as const) {
                const info = rawMap[tid];
                if (info && typeof info.installed === 'boolean') {
                    remote.cliStatus[tid] = {
                        installed: info.installed,
                        installCommand: info.install_command,
                    };
                }
            }
        }

        if (statusRes.status === 'fulfilled' && statusRes.value) {
            const rawModels = Array.isArray(statusRes.value.models)
                ? statusRes.value.models
                : (Array.isArray(statusRes.value.pool?.models) ? statusRes.value.pool!.models! : []);
            const seen = new Set<string>();
            const parsed: RemoteQlHostState['models'] = [];
            for (const m of rawModels) {
                const id = String(m?.id || '').trim();
                if (!id || seen.has(id)) continue;
                seen.add(id);
                const label = String(m?.display_name || m?.name || id).trim();
                const groupLabel = String(m?.provider || m?.source || '远端可用模型').trim();
                parsed.push({ id, label, groupLabel, badge: actions.getHostLabel(hostId) });
            }
            remote.models = parsed;
        }

        if (filesRes.status === 'fulfilled' && filesRes.value?.dir) {
            const dir = String(filesRes.value.dir).trim();
            if (dir) {
                if (!remote.projectDir.trim()) {
                    remote.projectDir = dir;
                }
                if (!remote.recentDirs.includes(dir)) {
                    remote.recentDirs = [dir, ...remote.recentDirs].slice(0, 5);
                }
            }
        }

        remote.loading = false;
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
        dom.qlModelSearch.value = '';
        dom.qlModelPanel.hidden = false;
        dom.qlModelTrigger.setAttribute('aria-expanded', 'true');
        refreshQlModelPicker(true);
        dom.qlModelSearch.focus({ preventScroll: true });
    }

    function selectQlModelValue(value: string): void {
        if (isRemoteTargetHost()) {
            const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
            remote.selectedModel = value;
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
        const recent = qlState.recentDirs.slice(0, 5);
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
        dom.qlErrorEl.append(document.createTextNode(message));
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
                dom.qlErrorEl.append(' ', link);
            } else if (typeof state.callbacks.openEgress === 'function') {
                const link = document.createElement('button');
                link.type = 'button';
                link.className = 'egress-inline-link';
                link.textContent = '前往固定出口 →';
                link.addEventListener('click', () => {
                    closeQuickLaunch(false);
                    state.callbacks.openEgress?.();
                });
                dom.qlErrorEl.append(' ', link);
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
        state.quickLaunchOpen = true;
        actions.scheduleNativeLayoutSync({ immediate: true });
        state.qlLastRecentSig = '';
        closeQlModelPicker(false);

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
        closeQlModelPicker(false);
        state.quickLaunchOpen = false;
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
                const created = await state.api<TerminalSessionSummary>(
                    apiPathForHost(targetHostId, '/api/terminal/sessions'),
                    {
                        tool: remote.activeTool,
                        cwd: dir,
                        model_id: remote.selectedModel || null,
                        cross_pool_auto: false,
                        proxy_enabled: false,
                        skip_permissions: remote.skipPermissions,
                        cols: est.cols,
                        rows: est.rows,
                    }
                );
                if (!remote.recentDirs.includes(dir)) {
                    remote.recentDirs = [dir, ...remote.recentDirs].slice(0, 5);
                }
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
        if (state.qlDirPicking || !dom.qlChooseDirBtn) return;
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
    actions.renderQuickLaunch = renderQuickLaunch;
    actions.onQuickLaunchHostChanged = onQuickLaunchHostChanged;
    actions.resolveToolbarQuickLaunchSlot = resolveToolbarQuickLaunchSlot;
    actions.openQuickLaunch = openQuickLaunch;
    actions.closeQuickLaunch = closeQuickLaunch;
}
