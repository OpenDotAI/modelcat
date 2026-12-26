import type { TerminalSessionSummary } from '../types';
import { apiPathForHost, LOCAL_HOST_ID, makeTabKey, normalizeHostId, parseTabKey } from './hosts';
import {
    CLOSE_SHORTCUT_DEDUP_MS,
    type TerminalContext,
    type TerminalProxyStatus,
    type TerminalSession,
    type TerminalSessionsListResponse,
} from './types';
import {
    asApiError,
    effectiveAgentState,
    errorMessage,
    isProxyStatusRunning,
    isProxyUnavailableError,
    sessionPollSignature,
} from './utils';

export function registerSessions(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function resetAllWorkspacesToEmpty(): void {
        state.workspaces = [];
        state.activeWorkspaceId = null;
        state.legacyHydratePending = false;
        state.layoutPreset = '1x1';
        state.colWeights = [1];
        state.rowWeights = [1];
        state.zoomedSlotIndex = null;
        state.collapsedSlots.clear();
        state.pendingTargetSlotIndex = null;
        state.slotSessionIds = [null];
        state.focusedSlotIndex = 0;
        state.activeSessionId = null;
    }

    function isWindowVisible(): boolean {
        return !document.hidden && document.documentElement.dataset.windowHidden !== 'true';
    }

    function stopPolling(): void {
        if (state.pollTimer) {
            window.clearInterval(state.pollTimer);
            state.pollTimer = 0;
        }
        state.pollIntervalMs = 0;
    }

    function shouldPollBackgroundSessions(): boolean {
        return Boolean(state.api) && !state.remoteMode && state.sessionsOrder.length > 0 && !state.isPageVisible && isWindowVisible();
    }

    function shouldPollVisibleSessions(): boolean {
        return Boolean(state.api) && !state.remoteMode && state.isPageVisible && isWindowVisible();
    }

    function hasRunningOrWorkingSession(): { anyRunning: boolean; anyWorking: boolean } {
        let anyRunning = false;
        let anyWorking = false;
        for (const id of state.sessionsOrder) {
            const tab = state.tabs.get(id);
            if (!tab) continue;
            const st = effectiveAgentState(tab.session);
            if (st !== 'exited') anyRunning = true;
            if (st === 'working') anyWorking = true;
        }
        return { anyRunning, anyWorking };
    }

    function desiredPollIntervalMs(): number {
        const { anyRunning, anyWorking } = hasRunningOrWorkingSession();
        if (shouldPollVisibleSessions()) {
            return anyWorking ? 1500 : 3000;
        }
        if (shouldPollBackgroundSessions()) {
            return anyRunning ? 2500 : 12000;
        }
        if (
            Boolean(state.api)
            && !state.remoteMode
            && anyRunning
            && !isWindowVisible()
            && typeof Notification === 'function'
            && Notification.permission === 'granted'
        ) {
            return 5000;
        }
        return 0;
    }

    function syncPolling(): void {
        const nextInterval = desiredPollIntervalMs();
        if (!nextInterval) {
            stopPolling();
            return;
        }
        if (state.pollTimer && state.pollIntervalMs === nextInterval) {
            return;
        }
        stopPolling();
        state.pollIntervalMs = nextInterval;
        state.pollTimer = window.setInterval(() => {
            if (!desiredPollIntervalMs()) {
                stopPolling();
                return;
            }
            void syncSessionsFromServer(true);
        }, nextInterval);
    }

    function handleVisibilityChange(): void {
        if (document.hidden || !isWindowVisible()) {
            actions.finishStuckTerminalSelection();
        } else {
            actions.dismissAttentionToastIfDisplayed();
        }
        syncPolling();
        actions.syncTabStreams();
        actions.scheduleNativeLayoutSync({ immediate: true });
        actions.syncWebFpsHud?.();
    }

    function normalizeSessionForHost(raw: TerminalSession, hostId: string): TerminalSession {
        const normalizedHost = normalizeHostId(hostId);
        const remoteId = raw.remote_session_id || parseTabKey(raw.id).sessionId;
        const tabKey = makeTabKey(normalizedHost, remoteId);
        return {
            ...raw,
            id: tabKey,
            host_id: normalizedHost,
            remote_session_id: remoteId,
        };
    }

    async function syncSessionsFromServer(fromPoll = false): Promise<void> {
        if (!state.api || state.remoteMode || state.restoringSnapshot) return;
        const seq = ++state.sessionListSeq;
        try {
            // Poll Local AND all currently connected SSH hosts in parallel!
            const pollTargets: string[] = [LOCAL_HOST_ID];
            const droppedHostIds = new Set<string>();
            for (const h of state.hosts) {
                if (h.kind === 'ssh') {
                    if (h.connected) {
                        pollTargets.push(h.id);
                    } else if (h.disconnectReason === 'dropped') {
                        droppedHostIds.add(h.id);
                    }
                }
            }

            const results = await Promise.allSettled(
                pollTargets.map(async hostId => {
                    const data = await state.api!<TerminalSessionsListResponse>(
                        apiPathForHost(hostId, '/api/terminal/sessions')
                    );
                    const rawList = Array.isArray(data?.sessions) ? data.sessions : [];
                    return {
                        hostId,
                        sessions: rawList
                            .filter(s => Boolean(s?.id))
                            .map(s => normalizeSessionForHost(s, hostId)),
                    };
                })
            );
            if (seq !== state.sessionListSeq) return;

            const succeededHostIds = new Set<string>();
            const list: TerminalSession[] = [];
            for (let idx = 0; idx < results.length; idx++) {
                const res = results[idx];
                const hostId = pollTargets[idx];
                if (res.status === 'fulfilled') {
                    succeededHostIds.add(hostId);
                    list.push(...res.value.sessions);
                } else {
                    // Transient poll failure for this host: preserve its existing tabs so
                    // momentary tunnel hiccups never wipe tabs or disrupt other hosts!
                    for (const existingId of state.sessionsOrder) {
                        const existingTab = state.tabs.get(existingId);
                        if (existingTab && existingTab.hostId === hostId) {
                            list.push(existingTab.session);
                        }
                    }
                }
            }

            // If EVERY host poll failed (e.g. server momentarily restarting), bail out cleanly.
            if (succeededHostIds.size === 0) return;

            // Involuntarily dropped SSH hosts (sleep / Wi-Fi hiccup / tunnel drop):
            // NEVER dispose their open tabs or collapse persisted mixed Local+SSH split layouts!
            // Explicitly disconnected or deleted SSH hosts are NOT in `droppedHostIds` and are pruned cleanly.
            for (const existingId of state.sessionsOrder) {
                const existingTab = state.tabs.get(existingId);
                if (existingTab && droppedHostIds.has(existingTab.hostId)) {
                    existingTab.hostDisconnected = true;
                    actions.syncTabHostDisconnectNotice(existingTab);
                    list.push(existingTab.session);
                }
            }

            const prevOrder = state.sessionsOrder;
            let structuralChanged = list.length !== prevOrder.length;
            let metadataChanged = false;
            if (!structuralChanged) {
                for (let i = 0; i < list.length; i++) {
                    const s = list[i];
                    const prevId = prevOrder[i];
                    const existing = prevId ? state.tabs.get(prevId) : undefined;
                    if (!s?.id || s.id !== prevId || !existing || existing.session.status !== s.status) {
                        structuralChanged = true;
                        break;
                    }
                    if (sessionPollSignature(existing.session) !== sessionPollSignature(s)) {
                        metadataChanged = true;
                    }
                }
            }
            if (fromPoll && !structuralChanged && !metadataChanged) {
                state.hasSyncedFromServer = true;
                if (state.isPageVisible && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
                    actions.maybeAutoRestoreWorkspaceSnapshot?.();
                }
                return;
            }
            const seen = new Set<string>();
            const nextOrder: string[] = [];
            let toastCandidate: { session: TerminalSession; kind: 'blocked' | 'done'; inApp: boolean } | null = null;
            for (const s of list) {
                if (!s?.id) continue;
                seen.add(s.id);
                nextOrder.push(s.id);
                const prevState = state.prevAgentStates.get(s.id);
                actions.ensureTab(s, { deferConnect: true });
                const nextState = effectiveAgentState(s);
                state.prevAgentStates.set(s.id, nextState);

                if (state.hasSeededInitialAgentStates && prevState !== nextState) {
                    const isDisplayedOnPage = state.isPageVisible && actions.isTabDisplayed(s.id);
                    const isFocusedByUser = isDisplayedOnPage
                        && isWindowVisible()
                        && state.activeSessionId === s.id;
                    if (nextState === 'blocked' && !isFocusedByUser) {
                        const inApp = !isDisplayedOnPage || state.activeSessionId !== s.id;
                        if (!toastCandidate || toastCandidate.kind !== 'blocked' || (inApp && !toastCandidate.inApp)) {
                            toastCandidate = { session: s, kind: 'blocked', inApp };
                        }
                    } else if (
                        nextState === 'done'
                        && prevState !== undefined
                        && (s.tool_kind === 'agy' || s.tool_kind === 'codex' || s.tool_kind === 'claude')
                        && (!isDisplayedOnPage || !isWindowVisible())
                        && toastCandidate?.kind !== 'blocked'
                    ) {
                        const inApp = !isDisplayedOnPage;
                        if (!toastCandidate || (inApp && !toastCandidate.inApp)) {
                            toastCandidate = { session: s, kind: 'done', inApp };
                        }
                    }
                }
                if (
                    state.attentionToastSessionId === s.id
                    && nextState !== 'blocked'
                    && nextState !== 'done'
                ) {
                    actions.hideAttentionToast();
                }
            }
            state.hasSeededInitialAgentStates = true;

            if (fromPoll && !structuralChanged && state.workspaces.length > 0) {
                state.hasSyncedFromServer = true;
                actions.renderTabBar();
                actions.renderSlotHeaders();
                actions.renderInfoBar();
                actions.emitBadgeUpdate();
                if (state.jumpPaletteOpen) {
                    actions.renderJumpPaletteList(false);
                }
                if (toastCandidate) {
                    actions.showAttentionToast(toastCandidate.session, toastCandidate.kind);
                }
                if (state.isPageVisible && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
                    actions.maybeAutoRestoreWorkspaceSnapshot?.();
                }
                return;
            }

            for (const id of [...state.tabs.keys()]) {
                if (!seen.has(id)) {
                    actions.disposeTab(id);
                }
            }
            state.sessionsOrder = nextOrder;

            if (state.sessionsOrder.length === 0) {
                state.hasSyncedFromServer = true;
                resetAllWorkspacesToEmpty();
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.commitLayoutAndRefresh(false, false);
                actions.maybeAutoRestoreWorkspaceSnapshot?.();
                return;
            }

            if (state.hasSyncedFromServer && state.activeWorkspaceId) {
                actions.syncActiveWorkspaceFromState();
            }

            // Legacy v1 layout migration: hydrate initial empty persisted layout once from server sessions.
            if (
                state.legacyHydratePending
                && state.workspaces.length === 1
                && state.workspaces[0].slotSessionIds.every(sid => !sid)
            ) {
                const ws0 = state.workspaces[0];
                for (let i = 0; i < ws0.slotSessionIds.length && i < state.sessionsOrder.length; i++) {
                    ws0.slotSessionIds[i] = state.sessionsOrder[i];
                }
                ws0.focusedSlotIndex = 0;
                state.legacyHydratePending = false;
            }

            const prevActiveWsIdx = state.activeWorkspaceId
                ? state.workspaces.findIndex(w => w.id === state.activeWorkspaceId)
                : -1;

            // Remove dead/duplicate session IDs across all workspaces and auto-collapse vanished splits.
            const assignedAcrossWorkspaces = new Set<string>();
            for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
                const ws = state.workspaces[wIdx];
                let removedAny = false;
                for (let i = 0; i < ws.slotSessionIds.length; i++) {
                    const sid = ws.slotSessionIds[i];
                    if (sid && (!state.tabs.has(sid) || assignedAcrossWorkspaces.has(sid))) {
                        ws.slotSessionIds[i] = null;
                        removedAny = true;
                    } else if (sid) {
                        assignedAcrossWorkspaces.add(sid);
                    }
                }
                if (removedAny) {
                    actions.compactWorkspaceLayout(ws);
                }
                if (actions.workspaceSessionIds(ws).length === 0) {
                    state.workspaces.splice(wIdx, 1);
                }
            }

            // Any newly discovered server session (e.g. `modelcat term run` CLI) gets its own 1x1 Workspace Tab.
            for (const sid of state.sessionsOrder) {
                if (!assignedAcrossWorkspaces.has(sid) && state.tabs.has(sid)) {
                    const ws = actions.createWorkspaceTab(sid);
                    state.workspaces.push(ws);
                    assignedAcrossWorkspaces.add(sid);
                }
            }

            let activeWs = state.activeWorkspaceId
                ? (state.workspaces.find(w => w.id === state.activeWorkspaceId) ?? null)
                : null;
            if (!activeWs && state.workspaces.length > 0) {
                const fallbackIdx = prevActiveWsIdx >= 0
                    ? Math.min(prevActiveWsIdx, state.workspaces.length - 1)
                    : 0;
                activeWs = state.workspaces[Math.max(0, fallbackIdx)] || state.workspaces[0];
            }

            if (activeWs) {
                actions.loadWorkspaceIntoState(activeWs);
            } else {
                resetAllWorkspacesToEmpty();
            }
            state.hasSyncedFromServer = true;

            actions.syncActiveFromFocusedSlot();
            actions.persistLayout();
            actions.renderLayoutMenuState();
            actions.commitLayoutAndRefresh(false, false);
            if (state.jumpPaletteOpen) {
                actions.renderJumpPaletteList(false);
            }
            if (toastCandidate) {
                actions.showAttentionToast(toastCandidate.session, toastCandidate.kind);
            }
            actions.maybeAutoRestoreWorkspaceSnapshot?.();
        } catch {
            // Silently ignore transient polling errors
        }
    }

    function setCreatingShellUi(busy: boolean): void {
        state.creatingShell = busy;
        const disabled = state.remoteMode || busy || state.restoringSnapshot;
        if (dom.newShellBtn) dom.newShellBtn.disabled = disabled;
        if (dom.quickLaunchBtn) dom.quickLaunchBtn.disabled = state.remoteMode || state.restoringSnapshot;
        if (dom.emptyNewShellBtn) dom.emptyNewShellBtn.disabled = disabled;
        for (const node of state.slotNodes) {
            node.emptyNewBtn.disabled = disabled;
            node.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
        }
    }

    async function createShellSession(
        targetSlotIndex?: number,
        opts: { newWorkspace?: boolean; hostId?: string } = {}
    ): Promise<void> {
        if (!state.api || state.creatingShell || state.remoteMode || state.restoringSnapshot) return;
        const explicitSlot = opts.newWorkspace ? undefined : targetSlotIndex;
        if (opts.newWorkspace) {
            state.pendingTargetSlotIndex = null;
        }
        const targetHostId = normalizeHostId(opts.hostId ?? actions.getSelectedTargetHostId());
        const targetHostLabel = actions.getHostLabel(targetHostId);
        setCreatingShellUi(true);
        actions.setBanner(
            targetHostId === LOCAL_HOST_ID ? '正在打开终端…' : `正在连接 ${targetHostLabel}…`
        );
        try {
            if (targetHostId !== LOCAL_HOST_ID) {
                const conn = await actions.ensureHostConnected(targetHostId);
                if (!conn.ok) {
                    throw new Error(conn.error || `无法连接 SSH 主机 ${targetHostLabel}`);
                }
                actions.setBanner(`正在 ${targetHostLabel} 上打开终端…`);
            }
            const focusedTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
            // Only reuse cwd from an existing tab on the SAME host (never send Local Mac path to Linux SSH host!).
            const sameHostFocused = focusedTab?.hostId === targetHostId ? focusedTab : null;
            const sameHostFallback = sameHostFocused
                || (state.slotSessionIds
                    .map(id => (id ? state.tabs.get(id) : null))
                    .find(t => t && t.hostId === targetHostId) ?? null);
            const preferredCwd = sameHostFallback?.session?.cwd || null;
            const initialSize = actions.estimateSize(explicitSlot);
            let useProxy = false;
            if (state.terminalDefaultProxy) {
                try {
                    const proxyStatus = await state.api<TerminalProxyStatus>(
                        apiPathForHost(targetHostId, '/api/terminal/proxy-status')
                    );
                    if (targetHostId === LOCAL_HOST_ID) {
                        state.cachedProxyStatus = proxyStatus || null;
                    }
                    // Only attach fixed-egress proxy when already running; never block Cmd+T 10-20s on cold warm-up.
                    useProxy = isProxyStatusRunning(proxyStatus);
                } catch {
                    useProxy = false;
                }
            }
            state.sessionListSeq++;
            const createEndpoint = apiPathForHost(targetHostId, '/api/terminal/sessions');
            let rawSession: TerminalSession;
            try {
                rawSession = await state.api<TerminalSession>(createEndpoint, {
                    tool: 'shell',
                    cwd: preferredCwd,
                    proxy_enabled: useProxy,
                    cols: initialSize.cols,
                    rows: initialSize.rows,
                });
            } catch (err: unknown) {
                if (useProxy && isProxyUnavailableError(err)) {
                    rawSession = await state.api<TerminalSession>(createEndpoint, {
                        tool: 'shell',
                        cwd: preferredCwd,
                        proxy_enabled: false,
                        cols: initialSize.cols,
                        rows: initialSize.rows,
                    });
                    const directLabel = targetHostId === LOCAL_HOST_ID ? '本机直连' : '远端直连';
                    state.notify(`固定出口暂不可用，已使用${directLabel}打开终端`);
                } else {
                    throw err;
                }
            }
            const session = normalizeSessionForHost(rawSession, targetHostId);
            if (dom.statusBannerEl?.textContent?.includes('正在')) {
                actions.setBanner('');
            }
            attachSessionIntoSlot(session, explicitSlot, { ...opts, hostId: targetHostId });
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = errorMessage(err);
            actions.setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            state.notify(msg);
        } finally {
            setCreatingShellUi(false);
            if (dom.statusBannerEl?.textContent?.includes('正在')) {
                actions.setBanner('');
            }
        }
    }

    function attachSessionIntoSlot(
        session: TerminalSessionSummary,
        explicitSlotIndex?: number,
        opts: { newWorkspace?: boolean; hostId?: string } = {}
    ): void {
        if (!session?.id) return;
        state.sessionListSeq++;
        state.legacyHydratePending = false;
        const rawTerm = session as TerminalSession;
        const hostId = normalizeHostId(opts.hostId ?? rawTerm.host_id ?? parseTabKey(rawTerm.id).hostId);
        const termSession = normalizeSessionForHost(rawTerm, hostId);
        if (!state.sessionsOrder.includes(termSession.id)) {
            state.sessionsOrder.push(termSession.id);
        }
        const tab = actions.ensureTab(termSession, { deferConnect: true });
        state.prevAgentStates.set(termSession.id, effectiveAgentState(termSession));
        tab.unread = false;
        tab.disconnected = false;
        tab.reconnectAttempts = 0;
        if (!state.remoteMode && dom.statusBannerEl?.dataset.tone === 'error') {
            actions.setBanner('');
        }

        const count = actions.slotCount();
        let targetSlot: number | null = null;
        if (!opts.newWorkspace) {
            if (typeof explicitSlotIndex === 'number' && actions.isMultiPane() && explicitSlotIndex >= 0 && explicitSlotIndex < count) {
                state.pendingTargetSlotIndex = null;
                const existingInSlot = state.slotSessionIds[explicitSlotIndex];
                if (!existingInSlot || !state.tabs.has(existingInSlot) || existingInSlot === termSession.id) {
                    targetSlot = explicitSlotIndex;
                }
            } else if (explicitSlotIndex === undefined && state.pendingTargetSlotIndex !== null) {
                const pendingSlot = state.pendingTargetSlotIndex;
                state.pendingTargetSlotIndex = null;
                if (actions.isMultiPane() && pendingSlot >= 0 && pendingSlot < count) {
                    const existingInSlot = state.slotSessionIds[pendingSlot];
                    if (!existingInSlot || !state.tabs.has(existingInSlot) || existingInSlot === termSession.id) {
                        targetSlot = pendingSlot;
                    }
                }
            }
        } else {
            state.pendingTargetSlotIndex = null;
        }

        if (targetSlot !== null) {
            if (state.activeWorkspaceId) {
                actions.syncActiveWorkspaceFromState();
            }
            const existingSlot = state.slotSessionIds.indexOf(termSession.id);
            if (existingSlot >= 0) {
                state.collapsedSlots.delete(existingSlot);
                state.focusedSlotIndex = existingSlot;
                if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = existingSlot;
            } else {
                state.collapsedSlots.delete(targetSlot);
                state.slotSessionIds[targetSlot] = termSession.id;
                state.focusedSlotIndex = targetSlot;
                if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = targetSlot;
            }
            actions.syncActiveFromFocusedSlot();
            actions.syncActiveWorkspaceFromState();
            actions.persistLayout();
            actions.commitLayoutAndRefresh(true, true);
            return;
        }

        // If the session already belongs to an existing workspace tab, focus it there and
        // ensure its pane is mounted & streaming (e.g. if hydrated from persisted layout or reconnecting).
        const existingOwner = actions.findWorkspaceBySessionId(termSession.id);
        if (existingOwner) {
            actions.selectSession(termSession.id, true);
            actions.reconcileStageLayout();
            actions.syncTabStreams();
            return;
        }

        // Reuse active workspace if it is a single empty 1x1 workspace; otherwise create a new 1x1 Workspace Tab.
        const activeIsSingleEmpty = (
            state.workspaces.length > 0
            && state.layoutPreset === '1x1'
            && state.slotSessionIds.length === 1
            && !state.slotSessionIds[0]
        );
        if (activeIsSingleEmpty) {
            state.slotSessionIds = [termSession.id];
            state.focusedSlotIndex = 0;
            actions.syncActiveFromFocusedSlot();
            actions.syncActiveWorkspaceFromState();
            actions.persistLayout();
            actions.commitLayoutAndRefresh(true, true);
            return;
        }

        if (state.activeWorkspaceId && state.workspaces.some(w => w.id === state.activeWorkspaceId)) {
            actions.syncActiveWorkspaceFromState();
        }
        const nextWs = actions.createWorkspaceTab(termSession.id);
        state.workspaces.push(nextWs);
        actions.activateWorkspace(nextWs.id, { focus: true, forceResize: true });
    }

    function attachSession(
        session: TerminalSessionSummary,
        targetSlotIndex?: number | null,
        opts?: { newWorkspace?: boolean; hostId?: string }
    ): void {
        attachSessionIntoSlot(session, typeof targetSlotIndex === 'number' ? targetSlotIndex : undefined, opts);
    }

    function closeTopOpenGuestDialog(): boolean {
        const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
        const top = openDialogs.at(-1);
        if (!top) return false;
        const cancelEv = new Event('cancel', { cancelable: true });
        if (top.dispatchEvent(cancelEv) && top.open) {
            top.close();
        }
        state.lastCloseShortcutAt = performance.now();
        return true;
    }

    function closeTransientOverlay(): boolean {
        const now = performance.now();
        if (state.inlineRenameActive) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            actions.cancelInlineRename(true);
            return true;
        }
        if (state.previewController?.isFullscreenOpen?.()) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            state.previewController.closeFullscreen?.(true);
            return true;
        }
        if (state.previewController?.isLightboxOpen()) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            state.previewController.closeLightbox(true);
            return true;
        }
        if (state.proxyPopoverOpen) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            actions.closeProxyPopover(true);
            return true;
        }
        if (state.newShellMenuOpen) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            actions.closeNewShellMenu(true);
            return true;
        }
        if (state.jumpPaletteOpen) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            actions.closeJumpPalette(true);
            return true;
        }
        if (state.quickLaunchOpen) {
            if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            state.lastCloseShortcutAt = now;
            if (actions.isQlModelPickerOpen()) {
                actions.closeQlModelPicker(true);
            } else if (actions.isQlRemoteDirPickerOpen()) {
                actions.closeQlRemoteDirPicker(true);
            } else {
                actions.closeQuickLaunch(true);
            }
            return true;
        }
        return false;
    }

    function closeFocusedSession(): boolean {
        if (closeTransientOverlay()) {
            return true;
        }
        if (!state.isPageVisible) return false;
        const now = performance.now();
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) {
            return true;
        }
        if (state.sessionsOrder.length === 0 && state.workspaces.length === 0) {
            return false;
        }
        const targetId = actions.isMultiPane()
            ? (state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? null)
            : (state.activeSessionId && state.tabs.has(state.activeSessionId)
                ? state.activeSessionId
                : (state.slotSessionIds[0] ?? null));
        state.lastCloseShortcutAt = now;
        if (targetId && state.tabs.has(targetId)) {
            void closeSession(targetId);
            return true;
        }
        // In multi-pane mode, Cmd+W on an empty split pane collapses that empty pane cleanly.
        if (actions.isMultiPane()) {
            const targetSlot = state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex;
            actions.collapseEmptySlot(targetSlot);
            return true;
        }
        if (state.activeWorkspaceId) {
            void closeWorkspace(state.activeWorkspaceId);
            return true;
        }
        return false;
    }

    async function closeSession(id: string): Promise<void> {
        if (!state.api || !id || state.closingSessionIds.has(id)) return;
        const closingTab = state.tabs.get(id);
        const parsed = parseTabKey(id);
        const targetHostId = closingTab?.hostId ?? parsed.hostId;
        const remoteId = closingTab?.remoteSessionId ?? parsed.sessionId;
        if (state.proxyPopoverSessionId === id) {
            actions.closeProxyPopover(false);
        }
        state.closingSessionIds.add(id);
        state.sessionListSeq++;
        try {
            await state.api.delete(
                apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteId)}`)
            );
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            if (!closingTab?.hostDisconnected && errInfo.status !== 404 && errInfo.status !== 502 && errInfo.status !== 503) {
                const msg = '关闭会话失败：' + errorMessage(err);
                actions.setBanner(msg, 'error');
                state.notify(msg);
                state.closingSessionIds.delete(id);
                return;
            }
        }
        state.closingSessionIds.delete(id);
        state.sessionListSeq++;
        if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
        }
        const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
        const ownerWs = actions.findWorkspaceBySessionId(id);
        const ownerWsIdx = ownerWs ? state.workspaces.indexOf(ownerWs) : -1;

        actions.disposeTab(id);
        actions.pruneSessionCustomName(id);
        state.sessionsOrder = state.sessionsOrder.filter(sid => sid !== id);

        // Defensively clear id from any non-owner workspace too
        for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
            const ws = state.workspaces[wIdx];
            if (ws === ownerWs) continue;
            let removed = false;
            for (let i = 0; i < ws.slotSessionIds.length; i++) {
                if (ws.slotSessionIds[i] === id) {
                    ws.slotSessionIds[i] = null;
                    removed = true;
                }
            }
            if (removed) {
                actions.compactWorkspaceLayout(ws);
                if (actions.workspaceSessionIds(ws).length === 0) {
                    state.workspaces.splice(wIdx, 1);
                }
            }
        }

        if (!ownerWs) {
            if (state.sessionsOrder.length === 0) {
                actions.clearWorkspaceSnapshot?.();
                resetAllWorkspacesToEmpty();
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.commitLayoutAndRefresh(false, false);
            } else {
                actions.persistLayout();
                actions.renderTabBar();
                actions.renderSlotHeaders();
                actions.emitBadgeUpdate();
            }
            return;
        }

        // Closed session belonged to an inactive background workspace
        if (ownerWs.id !== state.activeWorkspaceId) {
            for (let i = 0; i < ownerWs.slotSessionIds.length; i++) {
                if (ownerWs.slotSessionIds[i] === id) ownerWs.slotSessionIds[i] = null;
            }
            actions.compactWorkspaceLayout(ownerWs);
            if (actions.workspaceSessionIds(ownerWs).length === 0) {
                const idx = state.workspaces.indexOf(ownerWs);
                if (idx >= 0) state.workspaces.splice(idx, 1);
            }
            actions.persistLayout();
            actions.renderTabBar();
            actions.renderSlotHeaders();
            actions.renderEmptyState();
            actions.emitBadgeUpdate();
            if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
            return;
        }

        // Active workspace is single-pane (1x1): remove this workspace tab and switch to adjacent workspace
        if (!actions.isMultiPane()) {
            const curWsIdx = state.workspaces.indexOf(ownerWs);
            if (curWsIdx >= 0) state.workspaces.splice(curWsIdx, 1);
            if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
                if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
                resetAllWorkspacesToEmpty();
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.commitLayoutAndRefresh(false, false);
                return;
            }
            const nextWs = state.workspaces[Math.max(0, (curWsIdx >= 0 ? curWsIdx : ownerWsIdx) - 1)] || state.workspaces[0];
            state.activeWorkspaceId = null;
            actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
            return;
        }

        // Active workspace is multi-pane: close ONLY this pane (never steal from other workspaces!)
        const closedSlotIdx = state.slotSessionIds.indexOf(id);
        if (closedSlotIdx >= 0) {
            state.slotSessionIds[closedSlotIdx] = null;
            if (state.zoomedSlotIndex === closedSlotIdx) {
                state.zoomedSlotIndex = null;
            }
        }

        const remainingInActiveWs = state.slotSessionIds.filter(sid => Boolean(sid && state.tabs.has(sid)));
        if (remainingInActiveWs.length === 0) {
            const curWsIdx = state.workspaces.indexOf(ownerWs);
            if (curWsIdx >= 0) state.workspaces.splice(curWsIdx, 1);
            if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
                if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
                resetAllWorkspacesToEmpty();
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.commitLayoutAndRefresh(false, false);
                return;
            }
            const nextWs = state.workspaces[Math.max(0, (curWsIdx >= 0 ? curWsIdx : ownerWsIdx) - 1)] || state.workspaces[0];
            state.activeWorkspaceId = null;
            actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
            return;
        }

        if (closedSlotIdx >= 0) {
            const preferredFocus = prevFocusedSession && prevFocusedSession !== id && state.tabs.has(prevFocusedSession)
                ? prevFocusedSession
                : null;
            if (actions.collapseSplitLayoutToFit({
                preferredFocusSessionId: preferredFocus,
                fallbackSlotIdx: Math.max(0, closedSlotIdx - 1),
                focusTerm: state.isPageVisible,
            })) {
                return;
            }
            // Could not shrink preset further (e.g. 2x2 with 3 remaining): focus an occupied non-collapsed slot.
            if (state.focusedSlotIndex === closedSlotIdx && !state.slotSessionIds[state.focusedSlotIndex]) {
                const nearestOpenOccupied = state.slotSessionIds.findIndex(
                    (sid, idx) => !state.collapsedSlots.has(idx) && Boolean(sid && state.tabs.has(sid))
                );
                if (nearestOpenOccupied >= 0) {
                    state.focusedSlotIndex = nearestOpenOccupied;
                } else {
                    const nearestOccupied = state.slotSessionIds.findIndex(sid => Boolean(sid && state.tabs.has(sid)));
                    if (nearestOccupied >= 0) {
                        state.collapsedSlots.delete(nearestOccupied);
                        state.focusedSlotIndex = nearestOccupied;
                    }
                }
            }
        }

        actions.syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.commitLayoutAndRefresh(state.isPageVisible, true);
    }

    async function closeWorkspace(workspaceId: string): Promise<void> {
        if (!workspaceId || state.closingWorkspaceIds.has(workspaceId)) return;
        if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
        }
        const ws = state.workspaces.find(w => w.id === workspaceId);
        if (!ws) return;

        const wsSids = actions.workspaceSessionIds(ws).filter(sid => state.tabs.has(sid));
        if (wsSids.some(sid => state.closingSessionIds.has(sid))) return;
        const targetSids = wsSids;
        if (targetSids.length > 0 && !state.api) return;

        state.closingWorkspaceIds.add(workspaceId);
        try {
            for (const sid of targetSids) {
                if (state.proxyPopoverSessionId === sid) {
                    actions.closeProxyPopover(false);
                }
                state.closingSessionIds.add(sid);
            }
            state.sessionListSeq++;

            const deletedIds = new Set<string>();
            let firstError: unknown = null;
            if (state.api && targetSids.length > 0) {
                await Promise.all(
                    targetSids.map(async sid => {
                        const closingTab = state.tabs.get(sid);
                        const parsed = parseTabKey(sid);
                        const targetHostId = closingTab?.hostId ?? parsed.hostId;
                        const remoteId = closingTab?.remoteSessionId ?? parsed.sessionId;
                        try {
                            await state.api!.delete(
                                apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteId)}`)
                            );
                            deletedIds.add(sid);
                        } catch (err: unknown) {
                            const errInfo = asApiError(err);
                            if (closingTab?.hostDisconnected || errInfo.status === 404 || errInfo.status === 502 || errInfo.status === 503) {
                                deletedIds.add(sid);
                            } else if (!firstError) {
                                firstError = err;
                            }
                        } finally {
                            state.closingSessionIds.delete(sid);
                        }
                    })
                );
            }
            state.sessionListSeq++;

            for (const sid of deletedIds) {
                actions.disposeTab(sid);
                actions.pruneSessionCustomName(sid);
            }
            if (deletedIds.size > 0) {
                state.sessionsOrder = state.sessionsOrder.filter(sid => !deletedIds.has(sid));
            }

            const wsIdx = state.workspaces.findIndex(w => w.id === workspaceId);
            const latestWs = wsIdx >= 0 ? state.workspaces[wsIdx] : null;

            if (firstError) {
                const msg = '关闭工作区部分会话失败：' + errorMessage(firstError);
                actions.setBanner(msg, 'error');
                state.notify(msg);
                if (latestWs) {
                    for (let i = 0; i < latestWs.slotSessionIds.length; i++) {
                        const sid = latestWs.slotSessionIds[i];
                        if (sid && deletedIds.has(sid)) latestWs.slotSessionIds[i] = null;
                    }
                    actions.compactWorkspaceLayout(latestWs);
                    if (actions.workspaceSessionIds(latestWs).filter(sid => state.tabs.has(sid)).length === 0) {
                        state.workspaces.splice(wsIdx, 1);
                    }
                }
                if (workspaceId === state.activeWorkspaceId) {
                    const stillActive = state.workspaces.find(w => w.id === workspaceId);
                    if (stillActive) {
                        actions.loadWorkspaceIntoState(stillActive);
                        actions.syncActiveFromFocusedSlot();
                        actions.persistLayout();
                        actions.commitLayoutAndRefresh(state.isPageVisible, true);
                    } else if (state.workspaces.length > 0) {
                        const nextWs = state.workspaces[Math.max(0, wsIdx - 1)] || state.workspaces[0];
                        state.activeWorkspaceId = null;
                        actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
                    } else {
                        if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
                        resetAllWorkspacesToEmpty();
                        actions.persistLayout();
                        actions.renderLayoutMenuState();
                        actions.commitLayoutAndRefresh(false, false);
                    }
                } else {
                    actions.persistLayout();
                    actions.renderTabBar();
                    actions.renderSlotHeaders();
                    actions.renderEmptyState();
                    actions.emitBadgeUpdate();
                    if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
                }
                return;
            }

            if (latestWs) {
                for (let i = 0; i < latestWs.slotSessionIds.length; i++) {
                    const sid = latestWs.slotSessionIds[i];
                    if (sid && deletedIds.has(sid)) latestWs.slotSessionIds[i] = null;
                }
                const remainingLive = actions.workspaceSessionIds(latestWs).filter(sid => state.tabs.has(sid));
                if (remainingLive.length === 0) {
                    if (wsIdx >= 0) {
                        state.workspaces.splice(wsIdx, 1);
                    }
                } else {
                    actions.compactWorkspaceLayout(latestWs);
                    if (workspaceId === state.activeWorkspaceId) {
                        actions.loadWorkspaceIntoState(latestWs);
                        actions.syncActiveFromFocusedSlot();
                        actions.persistLayout();
                        actions.commitLayoutAndRefresh(state.isPageVisible, true);
                    } else {
                        actions.persistLayout();
                        actions.renderTabBar();
                        actions.renderSlotHeaders();
                        actions.renderEmptyState();
                        actions.emitBadgeUpdate();
                        if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
                    }
                    return;
                }
            }

            if (workspaceId === state.activeWorkspaceId) {
                state.activeWorkspaceId = null;
                if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
                    if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
                    resetAllWorkspacesToEmpty();
                    actions.persistLayout();
                    actions.renderLayoutMenuState();
                    actions.commitLayoutAndRefresh(false, false);
                    return;
                }
                const nextWs = state.workspaces[Math.max(0, wsIdx - 1)] || state.workspaces[0];
                actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
            } else {
                if (state.sessionsOrder.length === 0 && state.workspaces.length === 0) {
                    actions.clearWorkspaceSnapshot?.();
                    resetAllWorkspacesToEmpty();
                    actions.persistLayout();
                    actions.renderLayoutMenuState();
                    actions.commitLayoutAndRefresh(false, false);
                    return;
                }
                actions.persistLayout();
                actions.renderTabBar();
                actions.renderSlotHeaders();
                actions.renderEmptyState();
                actions.emitBadgeUpdate();
                if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
            }
        } finally {
            state.closingWorkspaceIds.delete(workspaceId);
        }
    }

    async function restartSession(
        sessionId: string,
        triggerBtn?: HTMLButtonElement | null,
        opts?: { proxyEnabled?: boolean }
    ): Promise<void> {
        if (!state.api || !sessionId) return;
        const tab = state.tabs.get(sessionId);
        if (!tab) return;
        if (state.proxyPopoverSessionId === sessionId) {
            actions.closeProxyPopover(false);
        }
        state.sessionListSeq++;
        if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
        }
        const s = tab.session;
        const oldId = tab.id;
        const targetHostId = tab.hostId;
        const oldRemoteId = tab.remoteSessionId;
        const initialOwnerWs = actions.findWorkspaceBySessionId(oldId);
        const initialSlotIdx = initialOwnerWs ? initialOwnerWs.slotSessionIds.indexOf(oldId) : -1;
        const nextProxyEnabled = typeof opts?.proxyEnabled === 'boolean'
            ? opts.proxyEnabled
            : Boolean(s.proxy_enabled);
        const proxyModeChanged = typeof opts?.proxyEnabled === 'boolean'
            && nextProxyEnabled !== Boolean(s.proxy_enabled);
        if (triggerBtn) triggerBtn.disabled = true;
        if (dom.restartBtn) dom.restartBtn.disabled = true;
        actions.setBanner('');
        try {
            const isSlotInActive = initialOwnerWs?.id === state.activeWorkspaceId && initialSlotIdx >= 0;
            const fallbackSize = actions.estimateSize(isSlotInActive ? initialSlotIdx : undefined);
            const rawCreated = await state.api<TerminalSession>(
                apiPathForHost(targetHostId, '/api/terminal/sessions'),
                {
                    tool: s.tool_kind,
                    cwd: s.cwd,
                    model_id: s.model_id || null,
                    cross_pool_auto: Boolean(s.cross_pool_auto),
                    pinned_canonical_id: s.pinned_canonical_id || null,
                    proxy_enabled: nextProxyEnabled,
                    skip_permissions: Boolean(s.skip_permissions),
                    cols: tab.term?.cols || fallbackSize.cols,
                    rows: tab.term?.rows || fallbackSize.rows,
                }
            );
            const created = normalizeSessionForHost(rawCreated, targetHostId);
            // Preserve user's custom session name across restart / egress toggle!
            actions.migrateSessionCustomName(oldId, created.id);
            // Remove old session after replacement succeeds; keep old tab visible if deletion fails.
            let oldDeleted = true;
            try {
                await state.api.delete(
                    apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(oldRemoteId)}`)
                );
            } catch (delErr: unknown) {
                const delInfo = asApiError(delErr);
                if (delInfo.status !== 404 && delInfo.status !== 503) {
                    oldDeleted = false;
                    actions.setBanner('已启动新会话，但关闭旧会话失败：' + errorMessage(delErr), 'error');
                }
            }
            state.sessionListSeq++;
            if (oldDeleted) {
                actions.disposeTab(oldId);
                const idx = state.sessionsOrder.indexOf(oldId);
                if (idx >= 0) state.sessionsOrder.splice(idx, 1, created.id);
                else state.sessionsOrder.push(created.id);
            } else if (!state.sessionsOrder.includes(created.id)) {
                state.sessionsOrder.push(created.id);
            }

            const nextTab = actions.ensureTab(created, { deferConnect: true });
            nextTab.unread = false;
            nextTab.disconnected = false;
            nextTab.reconnectAttempts = 0;

            if (state.activeWorkspaceId) {
                actions.syncActiveWorkspaceFromState();
            }
            const currentOwnerWs = actions.findWorkspaceBySessionId(oldId) ?? initialOwnerWs;
            const currentSlotIdx = currentOwnerWs ? currentOwnerWs.slotSessionIds.indexOf(oldId) : -1;
            const resolvedSlotIdx = currentSlotIdx >= 0 ? currentSlotIdx : initialSlotIdx;

            if (currentOwnerWs && currentOwnerWs.id === state.activeWorkspaceId && resolvedSlotIdx >= 0 && resolvedSlotIdx < state.slotSessionIds.length) {
                state.slotSessionIds[resolvedSlotIdx] = created.id;
                state.focusedSlotIndex = resolvedSlotIdx;
                actions.syncActiveFromFocusedSlot();
                actions.syncActiveWorkspaceFromState();
                actions.persistLayout();
                actions.commitLayoutAndRefresh(true, true);
            } else if (currentOwnerWs && resolvedSlotIdx >= 0 && resolvedSlotIdx < currentOwnerWs.slotSessionIds.length) {
                currentOwnerWs.slotSessionIds[resolvedSlotIdx] = created.id;
                actions.persistLayout();
                actions.renderTabBar();
                actions.emitBadgeUpdate();
                actions.syncTabStreams();
            } else {
                actions.attachSession(created);
            }
            if (proxyModeChanged) {
                const directLabel = targetHostId === LOCAL_HOST_ID ? '本机直连' : '远端直连';
                state.notify(nextProxyEnabled ? '已切换为代理分流并重启当前终端' : `已切换为${directLabel}并重启当前终端`);
            }
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = '重启失败：' + errorMessage(err);
            actions.setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            state.notify(msg);
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
            if (dom.restartBtn) dom.restartBtn.disabled = false;
        }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('modelcat-visibility', handleVisibilityChange);
    window.addEventListener('focus', () => {
        actions.dismissAttentionToastIfDisplayed();
    });

    actions.syncSessionsFromServer = syncSessionsFromServer;
    actions.createShellSession = createShellSession;
    actions.attachSession = attachSession;
    actions.closeTopOpenGuestDialog = closeTopOpenGuestDialog;
    actions.closeTransientOverlay = closeTransientOverlay;
    actions.closeFocusedSession = closeFocusedSession;
    actions.closeSession = closeSession;
    actions.closeWorkspace = closeWorkspace;
    actions.restartSession = restartSession;
    actions.isWindowVisible = isWindowVisible;
    actions.syncPolling = syncPolling;
    actions.handleVisibilityChange = handleVisibilityChange;
}
