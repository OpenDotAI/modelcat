import type {
    ApiCallFn,
    NotifyFn,
    TerminalAgentState,
    TerminalCallbacks,
} from '../types';
import {
    TERMINAL_FONT_SIZE_DEFAULT,
    clampTerminalFontSize,
    formatShortcutBinding,
    isMacPlatform,
    loadShortcutsConfig,
    loadTerminalFontSize,
    matchPaneDirectionShortcut,
    matchShortcutAction,
    matchTabNumberShortcut,
    sanitizeShortcutsConfig,
    saveTerminalFontSize,
    type PaneFocusDirection,
    type ShortcutActionId,
} from '../shortcuts';
import { createTerminalPreviewController } from './preview/index';
import { cancelActiveSplitterDrag } from './splitters';
import {
    dumpImeTrace,
    registerImeTraceFlushHandler,
    type ImeTracePayload,
    type ImeTraceSnapshot,
} from './ime';
import {
    CLOSE_SHORTCUT_DEDUP_MS,
    type BannerMeta,
    type LayoutPresetId,
    type TabEntry,
    type TerminalActions,
    type TerminalContext,
    type TerminalDom,
    type TerminalState,
} from './types';
import {
    effectiveAgentState,
    getColorSchemeMediaQuery,
    isDarkThemeActive,
    isNonXtermEditableElement,
    readTerminalDefaultProxyPref,
    utf8ByteLength,
    writeTerminalDefaultProxyPref,
    xtermTheme,
} from './utils';
import { isToggleFpsHudShortcut, registerFpsHud } from './fps-hud';
import { registerGeometry } from './geometry';
import { apiPathForHost, LOCAL_HOST_ID, normalizeHostId, registerHostsController } from './hosts';
import { registerNativeBridge } from './native-bridge';
import { registerProxyPopover } from './proxy-popover';
import { registerWsController } from './ws';
import { registerGrid } from './grid';
import { registerTabBar } from './tabbar';
import { registerQuickLaunch } from './quick-launch';
import { registerJumpPalette } from './jump-palette';
import { registerSessions } from './sessions';
import { registerSnapshotController } from './snapshot';
import { loadSessionCustomNames, registerTitlesController } from './titles';

export function initTerminal(): void {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const root = byId('terminal-workspace');
    if (!root) return;

    const rawStageEl = byId('term-stage');
    if (!rawStageEl) return;
    const stageEl: HTMLElement = rawStageEl;

    // Hidden parking container keeps off-grid xterm panes alive without polluting #term-stage grid tracks.
    const parkingEl = document.createElement('div');
    parkingEl.className = 'term-pane-parking';
    parkingEl.hidden = true;
    parkingEl.setAttribute('aria-hidden', 'true');
    root.append(parkingEl);

    const jumpPaletteEl = byId('term-jump-palette');
    const qlOverlayEl = byId('term-quick-launch');

    const dom: TerminalDom = {
        root,
        stageEl,
        parkingEl,
        tabBarEl: byId('term-tabbar'),
        tabListEl: byId('term-tab-list'),
        jumpBtn: byId<HTMLButtonElement>('term-jump-btn'),
        quickLaunchBtn: byId<HTMLButtonElement>('term-quick-launch-btn'),
        newShellSwitcherEl: byId('term-new-shell-switcher'),
        newShellBtn: byId<HTMLButtonElement>('term-new-shell'),
        newShellMenuEl: byId('term-new-shell-menu'),
        zoomRestoreBtn: byId<HTMLButtonElement>('term-zoom-restore'),
        layoutSwitcherEl: byId('term-layout-switcher'),
        layoutBtn: byId<HTMLButtonElement>('term-layout-btn'),
        layoutMenuEl: byId('term-layout-menu'),
        filesBtn: byId<HTMLButtonElement>('term-files-btn'),
        infoBarEl: byId('term-infobar'),
        infoHostGroupEl: byId<HTMLSpanElement>('term-info-host-group'),
        infoHostBadgeEl: byId<HTMLSpanElement>('term-info-host-badge'),
        infoStatePillEl: byId<HTMLSpanElement>('term-info-state-pill'),
        infoCwdEl: byId('term-info-cwd'),
        infoProxyBadgeEl: byId<HTMLButtonElement>('term-info-proxy-badge'),
        proxyPopoverEl: byId<HTMLDivElement>('term-proxy-popover'),
        restartBtn: byId<HTMLButtonElement>('term-action-restart'),
        clearBtn: byId<HTMLButtonElement>('term-action-clear'),
        closeBtn: byId<HTMLButtonElement>('term-action-close'),
        workspaceBodyEl: byId('term-workspace-body'),
        emptyEl: byId('term-empty'),
        emptyStatusEl: byId('term-empty-status'),
        emptyHostPickerEl: byId('term-empty-host-picker'),
        emptyNewShellBtn: byId<HTMLButtonElement>('term-empty-new-shell'),
        emptyLauncherBtn: byId<HTMLButtonElement>('term-empty-open-launcher'),
        emptyRestoreBtn: byId<HTMLButtonElement>('term-empty-restore'),
        statusBannerEl: byId('term-status-banner'),
        jumpPaletteEl,
        jumpBackdropEl: jumpPaletteEl?.querySelector<HTMLElement>('.term-jp-backdrop') ?? null,
        jumpInputEl: byId<HTMLInputElement>('term-jp-input'),
        jumpFiltersEl: byId('term-jp-filters'),
        jumpListEl: byId('term-jp-list'),
        attentionToastEl: byId('term-attention-toast'),
        qlOverlayEl,
        qlBackdropEl: qlOverlayEl?.querySelector<HTMLElement>('.term-ql-backdrop') ?? null,
        qlTitleEl: byId('term-ql-title'),
        qlCloseBtn: byId<HTMLButtonElement>('term-ql-close'),
        qlHostRowEl: byId('term-ql-host-row'),
        qlHostPickerEl: byId('term-ql-host-picker'),
        qlToolsEl: byId('term-ql-tools'),
        qlDirInput: byId<HTMLInputElement>('term-ql-dir'),
        qlChooseDirBtn: byId<HTMLButtonElement>('term-ql-choose-dir'),
        qlRemoteDirEl: byId('term-ql-remote-dir-picker'),
        qlRemoteDirUpBtn: byId<HTMLButtonElement>('term-ql-rdir-up'),
        qlRemoteDirHomeBtn: byId<HTMLButtonElement>('term-ql-rdir-home'),
        qlRemoteDirRefreshBtn: byId<HTMLButtonElement>('term-ql-rdir-refresh'),
        qlRemoteDirCloseBtn: byId<HTMLButtonElement>('term-ql-rdir-close'),
        qlRemoteDirPathEl: byId('term-ql-rdir-path'),
        qlRemoteDirFilterInput: byId<HTMLInputElement>('term-ql-rdir-filter'),
        qlRemoteDirErrorEl: byId('term-ql-rdir-error'),
        qlRemoteDirListEl: byId('term-ql-rdir-list'),
        qlRemoteDirCountEl: byId('term-ql-rdir-count'),
        qlRemoteDirSelectBtn: byId<HTMLButtonElement>('term-ql-rdir-select'),
        qlRecentDirsEl: byId('term-ql-recent-dirs'),
        qlModelLabel: byId<HTMLLabelElement>('term-ql-model-label'),
        qlModelPickerWrap: byId('term-ql-model-picker'),
        qlModelTrigger: byId<HTMLButtonElement>('term-ql-model-trigger'),
        qlModelNameEl: byId('term-ql-model-name'),
        qlModelSourceEl: byId('term-ql-model-source'),
        qlModelPanel: byId('term-ql-model-panel'),
        qlModelSearch: byId<HTMLInputElement>('term-ql-model-search'),
        qlModelResults: byId('term-ql-model-results'),
        qlCliMissingEl: byId('term-ql-cli-missing'),
        qlCliMissingText: byId('term-ql-cli-missing-text'),
        qlCliInstallBtn: byId<HTMLButtonElement>('term-ql-cli-install-btn'),
        qlErrorEl: byId('term-ql-error'),
        qlSkipPermissionsBox: byId<HTMLLabelElement>('term-ql-skip-permissions-box'),
        qlSkipPermissionsToggle: byId<HTMLInputElement>('term-ql-skip-permissions'),
        qlOpenLauncherBtn: byId<HTMLButtonElement>('term-ql-open-launcher'),
        qlCancelBtn: byId<HTMLButtonElement>('term-ql-cancel'),
        qlSubmitBtn: byId<HTMLButtonElement>('term-ql-submit'),
    };

    const isMac = isMacPlatform();
    const isSshHost = new URLSearchParams(location.search).get('ssh') === '1';
    const isEmbeddedFrame = window.self !== window.top;
    const state: TerminalState = {
        isMac,
        isSshHost,
        hosts: [
            {
                id: LOCAL_HOST_ID,
                label: '本机',
                kind: 'local',
                connected: true,
            },
        ],
        activeSidebarHostId: LOCAL_HOST_ID,
        selectedTargetHostId: LOCAL_HOST_ID,
        shortcutsConfig: loadShortcutsConfig(isMac),
        currentTermFontSize: loadTerminalFontSize(),
        api: null,
        notify: () => {},
        callbacks: {},
        isPageVisible: false,
        activeSessionId: null,
        sessionsOrder: [],
        tabs: new Map<string, TabEntry>(),
        closingSessionIds: new Set<string>(),
        closingWorkspaceIds: new Set<string>(),
        hasSyncedFromServer: false,
        lastCloseShortcutAt: -Infinity,
        sessionListSeq: 0,
        creatingShell: false,
        remoteMode: false,
        resizeDebounceTimer: 0,
        pollTimer: 0,
        pollIntervalMs: 0,
        bannerTimer: 0,
        layoutPreset: '1x1',
        colWeights: [1],
        rowWeights: [1],
        slotSessionIds: [null],
        focusedSlotIndex: 0,
        zoomedSlotIndex: null,
        collapsedSlots: new Set<number>(),
        workspaces: [],
        activeWorkspaceId: null,
        nextWorkspaceSeq: 1,
        legacyHydratePending: false,
        draggingWorkspaceId: null,
        pendingTargetSlotIndex: null,
        layoutMenuOpen: false,
        newShellMenuOpen: false,
        builtGridCols: 0,
        builtGridRows: 0,
        slotNodes: [],
        splitterNodes: [],
        draggingSlotIndex: null,
        layoutResetBtn: null,
        layoutOptionButtons: new Map<LayoutPresetId, HTMLButtonElement>(),
        rendererMenuSepEl: null,
        rendererMenuHeadingEl: null,
        rendererOptionButtons: new Map(),
        fpsHudMenuBtn: null,
        previewController: null,
        quickLaunchOpen: false,
        quickLaunchTargetSlotIndex: null,
        quickLaunchNewWorkspace: false,
        quickLaunchTriggerEl: null,
        qlUnsubscribe: null,
        qlModelActiveIndex: -1,
        qlLastRecentSig: '',
        qlLastSubmitText: '',
        qlCliCopyTimer: 0,
        qlLastState: null,
        qlDirPicking: false,
        prevAgentStates: new Map<string, TerminalAgentState>(),
        hasSeededInitialAgentStates: false,
        settleBlockedSyncTimer: 0,
        settleDoneSyncTimer: 0,
        lastSettleScheduleAt: 0,
        attentionToastTimer: 0,
        attentionToastSessionId: null,
        jumpPaletteOpen: false,
        jumpFilter: 'all',
        jumpActiveIndex: 0,
        jumpRenderedEntries: [],
        jumpTriggerEl: null,
        terminalDefaultProxy: readTerminalDefaultProxyPref(),
        proxyPopoverOpen: false,
        proxyPopoverSessionId: null,
        proxyPopoverAnchor: null,
        proxyPopoverSeq: 0,
        proxyPopoverLoading: false,
        cachedProxyStatus: null,
        lastAppliedDark: null,
        sessionCustomNames: loadSessionCustomNames(),
        inlineRenameActive: false,
        restoringSnapshot: false,
        hasAttemptedAutoRestore: false,
        hasReceivedAuthoritativeHostsRoster: !isEmbeddedFrame || isSshHost,
        rosterWaitTimer: 0,
    };

    const actions = {} as TerminalActions;
    const ctx: TerminalContext = { dom, state, actions };

    // --- Core helpers registered on ctx.actions ---
    function syncShortcutTooltips(): void {
        const jumpLabel = formatShortcutBinding(state.shortcutsConfig.bindings.jump_palette, state.isMac);
        const qlLabel = formatShortcutBinding(state.shortcutsConfig.bindings.quick_launch, state.isMac);
        const newTabLabel = formatShortcutBinding(state.shortcutsConfig.bindings.new_terminal_tab, state.isMac);
        const zoomLabel = formatShortcutBinding(state.shortcutsConfig.bindings.toggle_zoom, state.isMac);
        const clearLabel = formatShortcutBinding(state.shortcutsConfig.bindings.clear_terminal, state.isMac);

        if (dom.jumpBtn) {
            const text = `快速跳转窗格 (${jumpLabel})`;
            dom.jumpBtn.title = text;
            dom.jumpBtn.setAttribute('aria-label', text);
        }
        if (dom.quickLaunchBtn) {
            const text = `启动 AI 工具 (${qlLabel})`;
            dom.quickLaunchBtn.title = text;
            dom.quickLaunchBtn.setAttribute('aria-label', text);
        }
        if (dom.newShellBtn) {
            const text = state.shortcutsConfig.newTabAction === 'shell'
                ? `新建 Shell 会话 (${newTabLabel})`
                : '新建 Shell 会话';
            dom.newShellBtn.title = text;
            dom.newShellBtn.setAttribute('aria-label', text);
        }
        if (dom.zoomRestoreBtn) {
            dom.zoomRestoreBtn.title = `还原分屏布局 (${zoomLabel})`;
        }
        if (dom.clearBtn) {
            dom.clearBtn.title = `清屏 (${clearLabel})`;
        }
        for (const node of state.slotNodes) {
            const isZoomed = state.zoomedSlotIndex === node.index;
            node.zoomBtn.title = isZoomed ? `还原分屏 (${zoomLabel})` : `全屏此终端 (${zoomLabel})`;
            node.clearBtn.title = `清屏 (${clearLabel})`;
        }
    }

    // Guard against xterm.js sticky drag-selection when mouseup is lost outside the guest iframe or in WKWebView.
    let mouseDownInTerminal = false;
    let dispatchingSyntheticMouseUp = false;

    function finishStuckTerminalSelection(): void {
        if (!mouseDownInTerminal) return;
        mouseDownInTerminal = false;
        if (dispatchingSyntheticMouseUp) return;
        dispatchingSyntheticMouseUp = true;
        try {
            document.dispatchEvent(new MouseEvent('mouseup', {
                bubbles: false,
                cancelable: true,
                button: 0,
                buttons: 0,
            }));
        } finally {
            dispatchingSyntheticMouseUp = false;
        }
    }

    document.addEventListener('mousedown', ev => {
        if (ev.button !== 0 || ev.defaultPrevented) return;
        if (ev.target instanceof Element && ev.target.closest('.term-pane')) {
            mouseDownInTerminal = true;
        }
    }, true);

    document.addEventListener('mousemove', ev => {
        if (mouseDownInTerminal && (ev.buttons & 1) === 0) {
            finishStuckTerminalSelection();
        }
    }, true);

    window.addEventListener('mouseup', () => {
        if (!dispatchingSyntheticMouseUp) {
            mouseDownInTerminal = false;
        }
    }, true);

    window.addEventListener('blur', () => {
        finishStuckTerminalSelection();
        actions.closeLayoutMenu?.(false);
        actions.closeNewShellMenu?.(false);
        actions.closeProxyPopover?.(false);
    });

    window.addEventListener('pointercancel', () => {
        finishStuckTerminalSelection();
    });

    function applyThemeToAll(): void {
        const dark = isDarkThemeActive();
        if (state.lastAppliedDark === dark) return;
        state.lastAppliedDark = dark;
        const theme = xtermTheme();
        for (const tab of state.tabs.values()) {
            if (tab.term) {
                tab.term.options.theme = theme;
            }
        }
        actions.scheduleNativeLayoutSync?.({ immediate: true });
    }

    getColorSchemeMediaQuery().addEventListener?.('change', applyThemeToAll);
    window.addEventListener('modelcat-theme-change', applyThemeToAll);
    if (typeof MutationObserver === 'function') {
        new MutationObserver(applyThemeToAll).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
        });
    }

    function setBanner(message: string, tone = '', meta: BannerMeta | null = null): void {
        if (!dom.statusBannerEl) return;
        const bannerEl = dom.statusBannerEl;
        window.clearTimeout(state.bannerTimer);
        const text = message || '';
        bannerEl.replaceChildren();
        bannerEl.hidden = !text;
        if (tone) bannerEl.dataset.tone = tone;
        else delete bannerEl.dataset.tone;
        if (text) {
            bannerEl.append(document.createTextNode(text));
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
                    bannerEl.append(' ', link);
                } else if (typeof state.callbacks.openEgress === 'function') {
                    const link = document.createElement('button');
                    link.type = 'button';
                    link.className = 'egress-inline-link';
                    link.textContent = '前往固定出口 →';
                    link.addEventListener('click', () => state.callbacks.openEgress?.());
                    bannerEl.append(' ', link);
                }
            }
        }
        if (text && tone !== 'error') {
            state.bannerTimer = window.setTimeout(() => {
                if (bannerEl.textContent === text) {
                    bannerEl.replaceChildren();
                    bannerEl.hidden = true;
                    delete bannerEl.dataset.tone;
                }
            }, 4500);
        }
    }

    function emitBadgeUpdate(): void {
        const count = state.sessionsOrder.length;
        let unread = false;
        let blockedCount = 0;
        let doneCount = 0;
        let workingCount = 0;
        for (const id of state.sessionsOrder) {
            const tab = state.tabs.get(id);
            if (!tab) continue;
            if (tab.unread) {
                unread = true;
            }
            const st = effectiveAgentState(tab.session);
            if (st === 'blocked') blockedCount += 1;
            else if (st === 'done') doneCount += 1;
            else if (st === 'working') workingCount += 1;
        }
        if (blockedCount > 0 || doneCount > 0) {
            unread = true;
        }
        const payload = { count, unread, blockedCount, doneCount, workingCount };
        window.modelcatNavigation?.setTerminalBadge?.(payload);
        state.callbacks.onBadgeChange?.(payload);
    }

    function requestGuestFrameFocus(): void {
        if (document.hasFocus()) return;
        window.focus();
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'focus-guest' }, '*');
        }
    }

    async function uploadImeTrace(payload: ImeTracePayload): Promise<boolean> {
        if (!state.api || state.remoteMode) return false;
        try {
            await state.api('/api/terminal/ime-trace', payload);
            return true;
        } catch {
            return false;
        }
    }

    async function flushImeTrace(reason = 'manual', showBanner = true): Promise<boolean> {
        const targetId = actions.getFocusedSessionIdForPreview?.() ?? state.activeSessionId;
        const tab = targetId ? state.tabs.get(targetId) : null;
        const snapshot: ImeTraceSnapshot = tab?.imeController?.getSnapshot() ?? {
            hasFocus: document.hasFocus(),
            activeIsTa: false,
            taLen: 0,
            isTextareaComposing: false,
            isXtermComposing: false,
            isXtermSending: false,
            hasVisiblePreedit: false,
            deadStreak: 0,
            recoveryAttempts: 0,
            lastRecoveryStage: 0,
        };
        const ok = await uploadImeTrace({
            reason,
            snapshot,
            entries: dumpImeTrace(),
        });
        if (showBanner && ok) {
            setBanner('已保存 IME 诊断快照（不含输入内容）');
        }
        return ok;
    }

    function focusTerminalEntry(tab: TabEntry | null | undefined): void {
        if (!tab || tab.disposed || !state.isPageVisible || state.inlineRenameActive) return;
        if (actions.isNativeRendererActive?.()) {
            const slotIdx = state.slotSessionIds.indexOf(tab.id);
            if (slotIdx >= 0) {
                actions.focusNativeSlot(slotIdx);
            }
            return;
        }
        requestGuestFrameFocus();
        tab.term?.focus();
    }

    function setTerminalDefaultProxy(enabled: boolean): void {
        state.terminalDefaultProxy = Boolean(enabled);
        writeTerminalDefaultProxyPref(state.terminalDefaultProxy);
    }

    function switchToTabByNumber(tabIndex: number): void {
        if (state.remoteMode || !Number.isInteger(tabIndex) || tabIndex < 1 || tabIndex > 9) return;
        const targetWs = state.workspaces[tabIndex - 1];
        if (!targetWs) return;
        if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
        if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
        if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
        if (!state.isPageVisible) {
            state.callbacks.openTerminalPage?.();
        }
        actions.activateWorkspace(targetWs.id, { focus: true });
        if (state.activeSessionId) {
            actions.acknowledgeSession(state.activeSessionId);
        }
    }

    function cycleTerminalTab(delta: -1 | 1): void {
        if (state.remoteMode) return;
        if (state.workspaces.length === 0) return;
        if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
        if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
        if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
        if (!state.isPageVisible) {
            state.callbacks.openTerminalPage?.();
        }
        if (state.workspaces.length === 1) {
            actions.activateWorkspace(state.workspaces[0].id, { focus: true });
            if (state.activeSessionId) {
                actions.acknowledgeSession(state.activeSessionId);
            }
            return;
        }
        const curIdx = state.workspaces.findIndex(w => w.id === state.activeWorkspaceId);
        const baseIdx = curIdx >= 0 ? curIdx : 0;
        const nextIdx = (baseIdx + delta + state.workspaces.length) % state.workspaces.length;
        const nextWs = state.workspaces[nextIdx];
        if (!nextWs) return;
        actions.activateWorkspace(nextWs.id, { focus: true });
        if (state.activeSessionId) {
            actions.acknowledgeSession(state.activeSessionId);
        }
    }

    function applyTerminalFontSize(
        rawSize: unknown,
        opts: { broadcast?: boolean; announce?: boolean } = {}
    ): void {
        const next = clampTerminalFontSize(rawSize);
        const changed = next !== state.currentTermFontSize;
        state.currentTermFontSize = next;
        saveTerminalFontSize(next);
        if (opts.broadcast !== false && window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'terminal-font-size', fontSize: next }, '*');
        }
        if (changed) {
            if (actions.isNativeRendererActive?.()) {
                actions.scheduleNativeLayoutSync({ immediate: true, force: true });
            } else {
                actions.captureDisplayedBottomState(false);
                for (const tab of state.tabs.values()) {
                    tab.lastInnerWidth = 0;
                    tab.lastInnerHeight = 0;
                    tab.lastFontSize = 0;
                    if (tab.disposed || !tab.term) continue;
                    tab.term.options.fontSize = next;
                }
                if (state.isPageVisible) {
                    requestAnimationFrame(() => actions.applyPostGeometryPinAndFit(true, false));
                }
            }
        }
        if (opts.announce) {
            state.notify(`终端字号 ${next}px`);
        }
    }

    function executeShortcutAction(
        action: ShortcutActionId | 'switch_tab_n' | 'focus_pane_dir',
        opts: { sourceSessionId?: string; tabIndex?: number; dir?: PaneFocusDirection } = {}
    ): void {
        if (state.remoteMode) return;
        if (state.previewController?.isLightboxOpen()) {
            if (action === 'zoom_in') {
                state.previewController.zoomLightbox('in');
            } else if (action === 'zoom_out') {
                state.previewController.zoomLightbox('out');
            } else if (action === 'zoom_reset') {
                state.previewController.zoomLightbox('reset');
            }
            return;
        }
        if (action === 'switch_tab_n') {
            if (typeof opts.tabIndex === 'number') {
                switchToTabByNumber(opts.tabIndex);
            }
            return;
        }
        if (action === 'focus_pane_dir') {
            if (opts.dir) {
                actions.focusPaneInDirection(opts.dir);
            }
            return;
        }
        switch (action) {
            case 'jump_palette':
                actions.toggleJumpPalette();
                return;
            case 'new_terminal_tab':
                if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
                if (!state.isPageVisible) state.callbacks.openTerminalPage?.();
                if (state.shortcutsConfig.newTabAction === 'quick_launch') {
                    if (!state.quickLaunchOpen) {
                        actions.openQuickLaunch(null, dom.quickLaunchBtn || dom.newShellBtn, { newWorkspace: true });
                    }
                } else {
                    if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
                    void actions.createShellSession(undefined, { newWorkspace: true });
                }
                return;
            case 'quick_launch':
                if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
                if (!state.isPageVisible) state.callbacks.openTerminalPage?.();
                if (!state.quickLaunchOpen) {
                    actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.quickLaunchBtn || dom.newShellBtn);
                }
                return;
            case 'clear_terminal': {
                if (!state.isPageVisible || state.quickLaunchOpen || state.jumpPaletteOpen) return;
                const targetId = opts.sourceSessionId
                    || (actions.isMultiPane()
                        ? (state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? state.activeSessionId)
                        : (state.activeSessionId ?? state.slotSessionIds[0] ?? null));
                if (actions.isNativeRendererActive?.()) {
                    const slotIdx = targetId ? state.slotSessionIds.indexOf(targetId) : -1;
                    actions.sendNativeTerminalAction({
                        slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                        sessionId: targetId ?? undefined,
                        action: 'clear',
                    });
                    return;
                }
                const tab = targetId ? state.tabs.get(targetId) : null;
                tab?.term?.clear();
                actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
                return;
            }
            case 'toggle_zoom': {
                if (!state.isPageVisible || !actions.isMultiPane()) return;
                const slotIdx = opts.sourceSessionId
                    ? state.slotSessionIds.indexOf(opts.sourceSessionId)
                    : state.focusedSlotIndex;
                actions.toggleZoomForSlot(slotIdx >= 0 ? slotIdx : state.focusedSlotIndex);
                return;
            }
            case 'split_right':
                actions.splitTerminal('right');
                return;
            case 'split_down':
                actions.splitTerminal('down');
                return;
            case 'zoom_in':
                if (!state.isPageVisible) return;
                applyTerminalFontSize(state.currentTermFontSize + 1, { broadcast: true, announce: true });
                if (actions.isNativeRendererActive?.()) {
                    actions.sendNativeTerminalAction({
                        slotId: actions.getFocusedNativeSlotId() ?? undefined,
                        sessionId: actions.getFocusedSessionIdForPreview() ?? undefined,
                        action: 'zoom_in',
                        fontSize: state.currentTermFontSize,
                    });
                }
                return;
            case 'zoom_out':
                if (!state.isPageVisible) return;
                applyTerminalFontSize(state.currentTermFontSize - 1, { broadcast: true, announce: true });
                if (actions.isNativeRendererActive?.()) {
                    actions.sendNativeTerminalAction({
                        slotId: actions.getFocusedNativeSlotId() ?? undefined,
                        sessionId: actions.getFocusedSessionIdForPreview() ?? undefined,
                        action: 'zoom_out',
                        fontSize: state.currentTermFontSize,
                    });
                }
                return;
            case 'zoom_reset':
                if (!state.isPageVisible) return;
                applyTerminalFontSize(TERMINAL_FONT_SIZE_DEFAULT, { broadcast: true, announce: true });
                if (actions.isNativeRendererActive?.()) {
                    actions.sendNativeTerminalAction({
                        slotId: actions.getFocusedNativeSlotId() ?? undefined,
                        sessionId: actions.getFocusedSessionIdForPreview() ?? undefined,
                        action: 'zoom_reset',
                        fontSize: state.currentTermFontSize,
                    });
                }
                return;
            case 'prev_tab':
                cycleTerminalTab(-1);
                return;
            case 'next_tab':
                cycleTerminalTab(1);
                return;
        }
    }

    function setShortcutsConfig(rawConfig: unknown): void {
        state.shortcutsConfig = sanitizeShortcutsConfig(rawConfig, state.isMac);
        syncShortcutTooltips();
        actions.scheduleNativeLayoutSync?.({ immediate: true });
    }

    function handleShortcutAction(action: string, opts?: { tabIndex?: number; dir?: string }): void {
        if (document.querySelector('dialog[open]')) return;
        if (state.previewController?.isLightboxOpen()) {
            if (action === 'zoom_in') {
                state.previewController.zoomLightbox('in');
            } else if (action === 'zoom_out') {
                state.previewController.zoomLightbox('out');
            } else if (action === 'zoom_reset') {
                state.previewController.zoomLightbox('reset');
            }
            return;
        }
        if (action === 'find') {
            if (state.isPageVisible && actions.isNativeRendererActive?.() && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
                actions.sendNativeTerminalAction({
                    slotId: actions.getFocusedNativeSlotId() ?? undefined,
                    sessionId: actions.getFocusedSessionIdForPreview() ?? undefined,
                    action: 'find',
                });
            }
            return;
        }
        const parsedDir: PaneFocusDirection | undefined =
            opts?.dir === 'left' || opts?.dir === 'right' || opts?.dir === 'up' || opts?.dir === 'down'
                ? opts.dir
                : undefined;
        if (
            action === 'new_terminal_tab'
            || action === 'quick_launch'
            || action === 'jump_palette'
            || action === 'clear_terminal'
            || action === 'toggle_zoom'
            || action === 'split_right'
            || action === 'split_down'
            || action === 'zoom_in'
            || action === 'zoom_out'
            || action === 'zoom_reset'
            || action === 'prev_tab'
            || action === 'next_tab'
            || action === 'switch_tab_n'
            || action === 'focus_pane_dir'
        ) {
            executeShortcutAction(action, { tabIndex: opts?.tabIndex, dir: parsedDir });
        }
    }

    actions.setBanner = setBanner;
    actions.emitBadgeUpdate = emitBadgeUpdate;
    actions.requestGuestFrameFocus = requestGuestFrameFocus;
    actions.uploadImeTrace = uploadImeTrace;
    actions.flushImeTrace = flushImeTrace;
    actions.focusTerminalEntry = focusTerminalEntry;
    registerImeTraceFlushHandler(reason => flushImeTrace(reason || 'manual', true));
    actions.syncShortcutTooltips = syncShortcutTooltips;
    actions.finishStuckTerminalSelection = finishStuckTerminalSelection;
    actions.applyTerminalFontSize = applyTerminalFontSize;
    actions.executeShortcutAction = executeShortcutAction;
    actions.switchToTabByNumber = switchToTabByNumber;
    actions.cycleTerminalTab = cycleTerminalTab;

    // --- Register all domain controllers ---
    registerHostsController(ctx);
    registerTitlesController(ctx);
    registerNativeBridge(ctx);
    registerFpsHud(ctx);
    registerGeometry(ctx);
    registerProxyPopover(ctx);
    registerWsController(ctx);
    registerGrid(ctx);
    registerTabBar(ctx);
    registerQuickLaunch(ctx);
    registerJumpPalette(ctx);
    registerSessions(ctx);
    registerSnapshotController(ctx);

    actions.buildLayoutMenu();

    // --- Global pointer & keyboard listeners ---
    document.addEventListener('pointerdown', ev => {
        const target = ev.target instanceof Node ? ev.target : null;
        if (state.layoutMenuOpen && (!target || !dom.layoutSwitcherEl?.contains(target))) {
            actions.closeLayoutMenu(false);
        }
        if (state.newShellMenuOpen && (!target || !dom.newShellSwitcherEl?.contains(target))) {
            actions.closeNewShellMenu(false);
        }
        if (state.quickLaunchOpen && actions.isQlModelPickerOpen() && target) {
            if (!dom.qlModelPickerWrap?.contains(target) && !dom.qlModelLabel?.contains(target)) {
                actions.closeQlModelPicker(false);
            }
        }
    });

    document.addEventListener('keydown', ev => {
        if (
            state.isPageVisible
            && !ev.defaultPrevented
            && ev.metaKey
            && ev.altKey
            && ev.shiftKey
            && !ev.ctrlKey
            && ev.code === 'KeyI'
        ) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
                void flushImeTrace('shortcut', true);
            }
            return;
        }
        if (state.isPageVisible && !ev.defaultPrevented && isToggleFpsHudShortcut(ev, state.isMac)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
                actions.toggleTerminalFpsHud?.({ notifyHost: true });
            }
            return;
        }
        const lowerKey = ev.key.toLowerCase();
        // Match macOS Cmd+W before the IME composing/229 bailout using physical code or key.
        if (
            !ev.defaultPrevented
            && ev.metaKey
            && !ev.ctrlKey
            && !ev.altKey
            && !ev.shiftKey
            && (ev.code === 'KeyW' || lowerKey === 'w')
        ) {
            if (ev.repeat) {
                if (
                    document.querySelector('dialog[open]')
                    || state.previewController?.isLightboxOpen()
                    || state.previewController?.isFullscreenOpen?.()
                    || state.jumpPaletteOpen
                    || state.quickLaunchOpen
                    || (state.isPageVisible && state.sessionsOrder.length > 0)
                ) {
                    ev.preventDefault();
                    ev.stopPropagation();
                }
                return;
            }
            if (
                actions.closeTopOpenGuestDialog()
                || actions.closeTransientOverlay()
                || actions.closeFocusedSession()
            ) {
                ev.preventDefault();
                ev.stopPropagation();
            }
            return;
        }
        if (ev.isComposing || ev.keyCode === 229) return;

        if (state.jumpPaletteOpen && !ev.defaultPrevented && !ev.metaKey && !ev.altKey) {
            if (ev.key === 'ArrowDown' || (ev.ctrlKey && lowerKey === 'n')) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.setJumpActiveIndex(state.jumpActiveIndex + 1, true);
                return;
            }
            if (ev.key === 'ArrowUp' || (ev.ctrlKey && lowerKey === 'p')) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.setJumpActiveIndex(state.jumpActiveIndex - 1, true);
                return;
            }
            if (ev.key === 'Enter' && !ev.ctrlKey) {
                if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute('data-jp-filter')) {
                    return;
                }
                ev.preventDefault();
                ev.stopPropagation();
                const picked = state.jumpRenderedEntries[state.jumpActiveIndex] ?? state.jumpRenderedEntries[0];
                actions.activateJumpEntry(picked);
                return;
            }
        }

        if (ev.key === 'Escape') {
            if (document.querySelector('dialog[open]')) {
                return;
            }
            if (state.previewController?.isFindOpen?.()) {
                ev.preventDefault();
                ev.stopPropagation();
                state.previewController.closeFind?.(true);
                return;
            }
            if (state.previewController?.isFullscreenOpen?.()) {
                ev.preventDefault();
                ev.stopPropagation();
                state.previewController.closeFullscreen?.(true);
                return;
            }
            if (state.previewController?.isLightboxOpen()) {
                ev.preventDefault();
                ev.stopPropagation();
                state.previewController.closeLightbox(true);
                return;
            }
            if (state.jumpPaletteOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeJumpPalette(true);
                return;
            }
            if (state.quickLaunchOpen && actions.isQlModelPickerOpen()) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeQlModelPicker(true);
                return;
            }
            if (state.quickLaunchOpen && actions.isQlRemoteDirPickerOpen()) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeQlRemoteDirPicker(true);
                return;
            }
            if (state.quickLaunchOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeQuickLaunch(true);
                return;
            }
            if (state.proxyPopoverOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeProxyPopover(true);
                return;
            }
            if (state.layoutMenuOpen) {
                ev.preventDefault();
                actions.closeLayoutMenu(true);
                return;
            }
            if (state.newShellMenuOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                actions.closeNewShellMenu(true);
                return;
            }
            if (state.isPageVisible && actions.isMultiPane() && state.sessionsOrder.length > 0 && state.zoomedSlotIndex === null) {
                const focusedNode = state.slotNodes[state.focusedSlotIndex];
                const focusedSid = state.slotSessionIds[state.focusedSlotIndex] ?? null;
                const targetEl = ev.target instanceof Element ? ev.target : document.activeElement;
                if (
                    !focusedSid
                    && focusedNode
                    && targetEl instanceof Element
                    && focusedNode.emptyEl.contains(targetEl)
                ) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    actions.collapseEmptySlot(state.focusedSlotIndex);
                    return;
                }
            }
        }

        if (ev.defaultPrevented || state.remoteMode || document.querySelector('dialog[open]')) {
            return;
        }

        if (state.previewController?.isFullscreenOpen?.()) {
            const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
            if (
                matchPaneDirectionShortcut(ev, state.isMac) !== null
                || matchTabNumberShortcut(ev, state.isMac) !== null
                || matchedAction !== null
            ) {
                ev.preventDefault();
                ev.stopPropagation();
                return;
            }
            return;
        }

        if (state.previewController?.isLightboxOpen()) {
            const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
            if (
                matchedAction === 'zoom_in'
                || matchedAction === 'zoom_out'
                || matchedAction === 'zoom_reset'
            ) {
                ev.preventDefault();
                ev.stopPropagation();
                if (!ev.repeat) {
                    state.previewController.zoomLightbox(
                        matchedAction === 'zoom_in'
                            ? 'in'
                            : matchedAction === 'zoom_out'
                                ? 'out'
                                : 'reset'
                    );
                }
                return;
            }
            if (
                matchPaneDirectionShortcut(ev, state.isMac) !== null
                || matchTabNumberShortcut(ev, state.isMac) !== null
                || matchedAction !== null
            ) {
                ev.preventDefault();
                ev.stopPropagation();
                return;
            }
            return;
        }

        const paneDir = matchPaneDirectionShortcut(ev, state.isMac);
        if (paneDir !== null && !isNonXtermEditableElement(document.activeElement)) {
            if (state.isPageVisible && actions.isMultiPane() && state.zoomedSlotIndex === null) {
                ev.preventDefault();
                ev.stopPropagation();
                if (!ev.repeat) actions.focusPaneInDirection(paneDir);
                return;
            }
        }

        if (
            state.isMac
            && state.isPageVisible
            && actions.isNativeRendererActive()
            && !state.quickLaunchOpen
            && !state.jumpPaletteOpen
            && !isNonXtermEditableElement(document.activeElement)
            && ev.metaKey
            && !ev.ctrlKey
            && !ev.altKey
            && !ev.shiftKey
            && (ev.code === 'KeyF' || lowerKey === 'f')
        ) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
                actions.sendNativeTerminalAction({
                    slotId: actions.getFocusedNativeSlotId() ?? undefined,
                    sessionId: actions.getFocusedSessionIdForPreview() ?? undefined,
                    action: 'find',
                });
            }
            return;
        }

        const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
        if (matchedAction) {
            if (matchedAction === 'jump_palette') {
                ev.preventDefault();
                ev.stopPropagation();
                if (!ev.repeat) executeShortcutAction('jump_palette');
                return;
            }
            if (isNonXtermEditableElement(document.activeElement)) {
                return;
            }
            if (matchedAction === 'clear_terminal' && (!state.isPageVisible || state.quickLaunchOpen || state.jumpPaletteOpen)) {
                return;
            }
            if (matchedAction === 'toggle_zoom' && (!state.isPageVisible || !actions.isMultiPane() || state.quickLaunchOpen || state.jumpPaletteOpen)) {
                return;
            }
            if (
                (
                    matchedAction === 'split_right'
                    || matchedAction === 'split_down'
                    || matchedAction === 'zoom_in'
                    || matchedAction === 'zoom_out'
                    || matchedAction === 'zoom_reset'
                )
                && !state.isPageVisible
            ) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) executeShortcutAction(matchedAction);
            return;
        }

        const tabNum = matchTabNumberShortcut(ev, state.isMac);
        if (tabNum !== null && !isNonXtermEditableElement(document.activeElement)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) switchToTabByNumber(tabNum);
        }
    });

    // --- ResizeObserver & Font loading ---
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
            if (state.isPageVisible && !actions.isGeometrySuspended()) actions.scheduleFitVisible();
        });
        ro.observe(stageEl);
    }
    window.addEventListener('resize', () => {
        if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
        if (state.isPageVisible) actions.scheduleFitVisible();
    });
    const fitVisibleAfterFonts = (): void => {
        if (!state.isPageVisible) return;
        requestAnimationFrame(() => actions.fitVisibleTabs(false, true));
    };
    if (document.fonts) {
        void document.fonts.ready.then(fitVisibleAfterFonts);
        document.fonts.addEventListener?.('loadingdone', fitVisibleAfterFonts);
    }

    // --- Toolbar & empty-state buttons ---
    dom.quickLaunchBtn?.addEventListener('click', () => {
        actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.quickLaunchBtn);
    });
    dom.newShellBtn?.addEventListener('click', ev => {
        if (actions.isMultiHostAvailable()) {
            ev.stopPropagation();
            if (state.newShellMenuOpen) actions.closeNewShellMenu(false);
            else actions.openNewShellMenu();
            return;
        }
        void actions.createShellSession(undefined, { newWorkspace: true });
    });
    dom.emptyNewShellBtn?.addEventListener('click', () => void actions.createShellSession(undefined, { newWorkspace: true }));
    dom.emptyLauncherBtn?.addEventListener('click', () => {
        actions.openQuickLaunch(null, dom.emptyLauncherBtn, { newWorkspace: true });
    });
    dom.emptyRestoreBtn?.addEventListener('click', () => {
        void actions.restoreWorkspaceSnapshot({ auto: false });
    });
    dom.restartBtn?.addEventListener('click', () => {
        if (state.activeSessionId) void actions.restartSession(state.activeSessionId, dom.restartBtn);
    });
    dom.clearBtn?.addEventListener('click', () => {
        const tab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        if (actions.isNativeRendererActive()) {
            const slotIdx = tab ? state.slotSessionIds.indexOf(tab.id) : -1;
            actions.sendNativeTerminalAction({
                slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                sessionId: tab?.id ?? undefined,
                action: 'clear',
            });
            focusTerminalEntry(tab);
            return;
        }
        tab?.term?.clear();
        actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
        focusTerminalEntry(tab);
    });
    dom.closeBtn?.addEventListener('click', () => {
        if (state.activeSessionId) void actions.closeSession(state.activeSessionId);
    });

    // --- Preview Drawer Controller ---
    if (dom.workspaceBodyEl) {
        state.previewController = createTerminalPreviewController({
            root,
            workspaceBodyEl: dom.workspaceBodyEl,
            stageEl,
            toggleBtn: dom.filesBtn,
            getApi: () => state.api,
            notify: (message: string, kind?: string) => state.notify(message, kind),
            isPageVisible: () => state.isPageVisible,
            isRemoteMode: () => state.remoteMode,
            isQuickLaunchOpen: () => state.quickLaunchOpen || state.jumpPaletteOpen,
            isSlotDragging: () => state.draggingSlotIndex !== null,
            hasSessions: () => state.sessionsOrder.length > 0,
            getFocusedSessionId: actions.getFocusedSessionIdForPreview,
            getFocusedSessionCwd: () => {
                const targetId = actions.getFocusedSessionIdForPreview();
                return targetId ? (state.tabs.get(targetId)?.session.cwd ?? null) : null;
            },
            getFocusedSessionHostId: () => {
                const targetId = actions.getFocusedSessionIdForPreview();
                return targetId ? (state.tabs.get(targetId)?.hostId ?? LOCAL_HOST_ID) : LOCAL_HOST_ID;
            },
            getSessionHostId: (sessionId: string | null) => {
                if (!sessionId) return LOCAL_HOST_ID;
                const tab = state.tabs.get(sessionId);
                return tab ? tab.hostId : normalizeHostId(LOCAL_HOST_ID);
            },
            getRemoteSessionId: (sessionId: string | null) => {
                if (!sessionId) return null;
                const tab = state.tabs.get(sessionId);
                return tab ? tab.remoteSessionId : sessionId;
            },
            getHostLabel: (hostId: string) => actions.getHostLabel(hostId),
            getCompactHostLabel: (hostId: string) => actions.getCompactHostLabel(hostId),
            getHostBadgeTitle: (hostId: string) => actions.getHostBadgeTitle(hostId),
            isMultiHost: () => actions.isMultiHostAvailable(),
            apiPathForHost: (hostId: string, path: string) => apiPathForHost(hostId, path),
            focusSlotElement: (target: EventTarget | null) => {
                if (!(target instanceof Element)) return;
                const slotEl = target.closest<HTMLElement>('.term-slot');
                if (!slotEl) return;
                const idx = Number(slotEl.dataset.slotIndex);
                if (Number.isInteger(idx) && idx >= 0 && idx < actions.slotCount()) {
                    actions.focusSlot(idx, false);
                }
            },
            insertInputToFocused: (data: string): boolean => {
                if (!data) return false;
                const targetId = actions.getFocusedSessionIdForPreview();
                const tab = targetId ? state.tabs.get(targetId) : null;
                if (!tab || tab.disposed || tab.session.status !== 'running') return false;
                if (actions.isNativeRendererActive()) {
                    const slotIdx = state.slotSessionIds.indexOf(tab.id);
                    return actions.sendNativeTerminalAction({
                        slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                        sessionId: tab.id,
                        action: 'input',
                        data,
                    });
                }
                if (actions.flushPendingInput(tab) && actions.sendWsJson(tab, { type: 'input', data })) {
                    return true;
                }
                if (tab.pendingInputOverflow) return false;
                const byteLen = utf8ByteLength(data);
                if (tab.pendingInput.length < 64 && tab.pendingInputBytes + byteLen <= 16384) {
                    tab.pendingInput.push(data);
                    tab.pendingInputBytes += byteLen;
                    return true;
                }
                return false;
            },
            pasteTextToFocused: (data: string): boolean => {
                if (!data) return false;
                const targetId = actions.getFocusedSessionIdForPreview();
                const tab = targetId ? state.tabs.get(targetId) : null;
                if (!tab || tab.disposed || tab.session.status !== 'running') return false;
                if (actions.isNativeRendererActive()) {
                    const slotIdx = state.slotSessionIds.indexOf(tab.id);
                    return actions.sendNativeTerminalAction({
                        slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                        sessionId: tab.id,
                        action: 'paste_text',
                        data,
                    });
                }
                if (tab.term && typeof tab.term.paste === 'function') {
                    tab.term.paste(data);
                    return true;
                }
                if (actions.flushPendingInput(tab) && actions.sendWsJson(tab, { type: 'input', data })) {
                    return true;
                }
                if (tab.pendingInputOverflow) return false;
                const byteLen = utf8ByteLength(data);
                if (tab.pendingInput.length < 64 && tab.pendingInputBytes + byteLen <= 16384) {
                    tab.pendingInput.push(data);
                    tab.pendingInputBytes += byteLen;
                    return true;
                }
                return false;
            },
            focusActiveTerminal: () => {
                const targetId = actions.getFocusedSessionIdForPreview();
                const tab = targetId ? state.tabs.get(targetId) : null;
                if (!tab || tab.disposed) return;
                if (actions.isNativeRendererActive()) {
                    focusTerminalEntry(tab);
                    return;
                }
                requestGuestFrameFocus();
                const activeEl = document.activeElement;
                if (
                    activeEl instanceof HTMLTextAreaElement
                    && activeEl.classList.contains('xterm-helper-textarea')
                    && tab.paneEl.contains(activeEl)
                ) {
                    return;
                }
                focusTerminalEntry(tab);
            },
            scrollFocusedToBottom: actions.scrollFocusedToBottomForPreview,
            onDrawerGeometryStart: (pinBottom = false) => {
                actions.captureDisplayedBottomState(pinBottom);
                actions.scheduleNativeLayoutSync({ immediate: true });
            },
            onDrawerGeometryChange: (forceResize: boolean, pinBottom = false) => {
                if (!state.isPageVisible) return;
                if (actions.isNativeRendererActive()) {
                    actions.scheduleNativeLayoutSync({ immediate: true });
                    return;
                }
                actions.applyPostGeometryPinAndFit(forceResize, pinBottom);
                actions.scheduleNativeLayoutSync({ immediate: true });
            },
            isNativeRendererActive: () => actions.isNativeRendererActive(),
            showNativePastePeek: payload => {
                if (!actions.isNativeRendererActive()) return false;
                const slotIdx = payload.sessionId ? state.slotSessionIds.indexOf(payload.sessionId) : -1;
                return actions.sendNativeTerminalAction({
                    slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                    sessionId: payload.sessionId ?? undefined,
                    action: 'show_paste_peek',
                    pastePeek: {
                        peekId: payload.peekId,
                        imageBase64: payload.imageBase64,
                        title: payload.title,
                        meta: payload.meta,
                        isDark: payload.isDark,
                    },
                });
            },
            dismissNativePastePeek: sessionId => {
                if (!actions.isNativeRendererActive()) return;
                const slotIdx = sessionId ? state.slotSessionIds.indexOf(sessionId) : -1;
                actions.sendNativeTerminalAction({
                    slotId: slotIdx >= 0 ? `slot-${slotIdx}` : (actions.getFocusedNativeSlotId() ?? undefined),
                    sessionId: sessionId ?? undefined,
                    action: 'dismiss_paste_peek',
                });
            },
        });
    }

    function syncRemoteUi(): void {
        if (dom.jumpBtn) dom.jumpBtn.disabled = state.remoteMode;
        if (dom.quickLaunchBtn) dom.quickLaunchBtn.disabled = state.remoteMode || state.restoringSnapshot;
        if (dom.newShellBtn) dom.newShellBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
        if (dom.emptyNewShellBtn) dom.emptyNewShellBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
        if (dom.emptyLauncherBtn) dom.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
        if (dom.filesBtn) dom.filesBtn.disabled = state.remoteMode;
        for (const node of state.slotNodes) {
            node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
            node.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
        }
        actions.renderEmptyState();
        state.previewController?.syncRemoteMode(state.remoteMode);
        if (state.remoteMode) {
            actions.cancelInlineRename(false);
            actions.closeQuickLaunch(false);
            actions.closeJumpPalette(false);
            actions.closeProxyPopover(false);
            actions.closeNewShellMenu(false);
            actions.hideAttentionToast();
            setBanner('内置终端仅在本机可用；远程工作区请从启动器复制命令在本机运行。', 'error');
        } else if (dom.statusBannerEl?.textContent?.includes('内置终端仅在本机可用')) {
            setBanner('');
        }
    }

    syncShortcutTooltips();

    window.modelcatTerminal = {
        configure(call: ApiCallFn, toast?: NotifyFn, opts: TerminalCallbacks = {}): void {
            state.api = call;
            if (typeof toast === 'function') state.notify = toast;
            state.callbacks = opts || {};
            actions.syncPolling();
            if (!state.remoteMode) {
                void actions.syncSessionsFromServer();
            }
        },
        setRemoteMode(isRemote: boolean): void {
            const next = state.isSshHost ? false : Boolean(isRemote);
            if (next === state.remoteMode) return;
            state.remoteMode = next;
            syncRemoteUi();
            actions.reconcileNativeRendererMode();
            actions.syncPolling();
            actions.syncTabStreams();
        },
        setHostsRoster(hosts: unknown, activeHostId?: unknown, hostsLoaded?: boolean): void {
            actions.setHostsRoster(hosts, activeHostId, hostsLoaded);
        },
        attachSession: actions.attachSession,
        closeTopOpenGuestDialog: actions.closeTopOpenGuestDialog,
        wasCloseShortcutRecentlyHandled(): boolean {
            return performance.now() - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS;
        },
        closeFocusedSession: actions.closeFocusedSession,
        closeTransientOverlay: actions.closeTransientOverlay,
        openJumpPalette: () => actions.openJumpPalette(),
        toggleJumpPalette: () => actions.toggleJumpPalette(),
        releasePointerSelection: finishStuckTerminalSelection,
        setShortcutsConfig,
        setTerminalDefaultProxy,
        setFontSize: (size: unknown, opts?: { broadcast?: boolean }) =>
            applyTerminalFontSize(size, { broadcast: opts?.broadcast ?? false, announce: false }),
        handleShortcutAction,
        focusActive(): void {
            if (!state.isPageVisible) return;
            const targetId = actions.getFocusedSessionIdForPreview();
            const tab = targetId ? state.tabs.get(targetId) : null;
            focusTerminalEntry(tab);
        },
        estimateSize: (targetSlotIndex?: number | null) =>
            actions.estimateSize(typeof targetSlotIndex === 'number' ? targetSlotIndex : undefined),
        applyTheme: applyThemeToAll,
        sync: actions.syncSessionsFromServer,
        isVisible(): boolean {
            return state.isPageVisible;
        },
        isNativeRendererActive(): boolean {
            return actions.isNativeRendererActive();
        },
        setNativeTerminalCapability(
            supported: boolean,
            rendererPref?: 'native' | 'web',
            showFpsHud?: boolean
        ): void {
            actions.setNativeTerminalCapability(supported, rendererPref, showFpsHud);
        },
        setNativeRendererPreference(pref: 'native' | 'web', opts?: { notifyHost?: boolean }): void {
            actions.setNativeRendererPreference(pref, opts);
        },
        setTerminalFpsHudEnabled(enabled: boolean): void {
            actions.setTerminalFpsHudEnabled(enabled);
        },
        handleNativeTerminalEvent(event: unknown): void {
            actions.handleNativeTerminalEvent(event);
        },
        syncNativeLayout(opts?: { immediate?: boolean; force?: boolean }): void {
            actions.scheduleNativeLayoutSync(opts);
        },
        onShow(): void {
            state.isPageVisible = true;
            actions.syncPolling();
            syncRemoteUi();
            if (state.remoteMode) return;
            actions.reconcileStageLayout();
            actions.syncAttentionToastPlacement();
            actions.dismissAttentionToastIfDisplayed();
            actions.syncTabStreams();
            actions.scheduleNativeLayoutSync({ immediate: true, force: true });
            actions.syncWebFpsHud?.();
            const currentTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
            if (currentTab && !currentTab.disconnected && dom.statusBannerEl?.dataset.tone === 'error') {
                setBanner('');
            }
            if (actions.displayedSessionIds().length > 0) {
                requestAnimationFrame(() => {
                    actions.fitVisibleTabs(true, true);
                });
            }
            if (state.hasSyncedFromServer && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
                actions.maybeAutoRestoreWorkspaceSnapshot?.();
            }
            void actions.syncSessionsFromServer().then(() => {
                if (state.isPageVisible && state.activeSessionId && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
                    focusTerminalEntry(state.tabs.get(state.activeSessionId));
                }
            });
        },
        onHide(): void {
            finishStuckTerminalSelection();
            cancelActiveSplitterDrag();
            state.isPageVisible = false;
            actions.syncAttentionToastPlacement();
            state.previewController?.onWorkspaceHide();
            actions.scheduleNativeLayoutSync({ immediate: true });
            actions.syncWebFpsHud?.();
            actions.closeQuickLaunch(false);
            actions.closeJumpPalette(false);
            actions.closeProxyPopover(false);
            actions.closeNewShellMenu(false);
            actions.closeLayoutMenu(false);
            actions.cancelInlineRename(false);
            const activeTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
            const activeEl = document.activeElement;
            if (activeEl instanceof HTMLElement && root.contains(activeEl)) {
                activeTab?.term?.blur?.();
                for (const tab of state.tabs.values()) {
                    if (tab !== activeTab) tab.term?.blur?.();
                }
                if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            } else {
                activeTab?.term?.blur?.();
                for (const tab of state.tabs.values()) {
                    if (tab !== activeTab) tab.term?.blur?.();
                }
            }
            actions.syncPolling();
            actions.syncTabStreams();
        },
    };
}
