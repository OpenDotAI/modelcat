import type { TerminalSessionSummary } from '../types';
import {
    CLOSE_SHORTCUT_DEDUP_MS,
    type TerminalContext,
    type TerminalProxyStatus,
    type TerminalSession,
    type TerminalSessionsListResponse,
} from './types';
import {
    asApiError,
    clampNumber,
    effectiveAgentState,
    errorMessage,
    isProxyStatusRunning,
    isProxyUnavailableError,
    sessionPollSignature,
} from './utils';

export function registerSessions(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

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
        }
        syncPolling();
        actions.syncTabStreams();
    }

    async function syncSessionsFromServer(fromPoll = false): Promise<void> {
        if (!state.api || state.remoteMode) return;
        const seq = ++state.sessionListSeq;
        try {
            const data = await state.api<TerminalSessionsListResponse>('/api/terminal/sessions');
            if (seq !== state.sessionListSeq) return;
            const list = Array.isArray(data?.sessions) ? data.sessions : [];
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
                return;
            }
            const seen = new Set<string>();
            const nextOrder: string[] = [];
            let toastCandidate: { session: TerminalSession; kind: 'blocked' | 'done' } | null = null;
            for (const s of list) {
                if (!s?.id) continue;
                seen.add(s.id);
                nextOrder.push(s.id);
                const prevState = state.prevAgentStates.get(s.id);
                actions.ensureTab(s);
                const nextState = effectiveAgentState(s);
                state.prevAgentStates.set(s.id, nextState);

                if (state.hasSeededInitialAgentStates && prevState !== nextState) {
                    const isFocusedByUser = state.isPageVisible
                        && isWindowVisible()
                        && actions.isTabDisplayed(s.id)
                        && state.activeSessionId === s.id;
                    if (nextState === 'blocked' && !isFocusedByUser) {
                        toastCandidate = { session: s, kind: 'blocked' };
                    } else if (
                        nextState === 'done'
                        && prevState !== undefined
                        && (s.tool_kind === 'agy' || s.tool_kind === 'codex' || s.tool_kind === 'claude')
                        && (!state.isPageVisible || !actions.isTabDisplayed(s.id) || !isWindowVisible())
                        && toastCandidate?.kind !== 'blocked'
                    ) {
                        toastCandidate = { session: s, kind: 'done' };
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

            if (fromPoll && !structuralChanged) {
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
                return;
            }

            for (const id of [...state.tabs.keys()]) {
                if (!seen.has(id)) {
                    actions.disposeTab(id);
                }
            }
            state.sessionsOrder = nextOrder;

            // Clean removed session IDs from slots
            for (let i = 0; i < state.slotSessionIds.length; i++) {
                const sid = state.slotSessionIds[i];
                if (sid && !state.tabs.has(sid)) {
                    state.slotSessionIds[i] = null;
                }
            }

            if (state.sessionsOrder.length === 0) {
                state.zoomedSlotIndex = null;
                state.slotSessionIds = Array.from({ length: actions.slotCount() }, () => null);
                state.focusedSlotIndex = 0;
                state.activeSessionId = null;
                actions.commitLayoutAndRefresh(false, false);
                return;
            }

            if (!actions.isMultiPane()) {
                const keep = state.slotSessionIds[0] && state.tabs.has(state.slotSessionIds[0])
                    ? state.slotSessionIds[0]
                    : (state.activeSessionId && state.tabs.has(state.activeSessionId)
                        ? state.activeSessionId
                        : state.sessionsOrder[0]);
                state.slotSessionIds = [keep];
                state.focusedSlotIndex = 0;
            } else if (state.slotSessionIds.every(sid => !sid)) {
                // Hydrate empty multi-pane slots from server session list
                for (let i = 0; i < state.slotSessionIds.length && i < state.sessionsOrder.length; i++) {
                    state.slotSessionIds[i] = state.sessionsOrder[i];
                }
                state.focusedSlotIndex = 0;
            }

            if (state.zoomedSlotIndex !== null && !state.slotSessionIds[state.zoomedSlotIndex]) {
                state.zoomedSlotIndex = null;
            }

            actions.syncActiveFromFocusedSlot();
            actions.commitLayoutAndRefresh(false, false);
            if (state.jumpPaletteOpen) {
                actions.renderJumpPaletteList(false);
            }
            if (toastCandidate) {
                actions.showAttentionToast(toastCandidate.session, toastCandidate.kind);
            }
        } catch {
            // Silently ignore transient polling errors
        }
    }

    function resolveTargetSlotForNewSession(explicitSlotIndex?: number): number {
        const count = actions.slotCount();
        if (!actions.isMultiPane()) return 0;
        if (typeof explicitSlotIndex === 'number' && explicitSlotIndex >= 0 && explicitSlotIndex < count) {
            return explicitSlotIndex;
        }
        if (state.pendingTargetSlotIndex !== null && state.pendingTargetSlotIndex >= 0 && state.pendingTargetSlotIndex < count) {
            const picked = state.pendingTargetSlotIndex;
            state.pendingTargetSlotIndex = null;
            return picked;
        }
        if (state.zoomedSlotIndex !== null) {
            return state.zoomedSlotIndex;
        }
        if (!state.slotSessionIds[state.focusedSlotIndex]) {
            return state.focusedSlotIndex;
        }
        const firstEmpty = state.slotSessionIds.findIndex(sid => !sid);
        if (firstEmpty >= 0) return firstEmpty;
        return clampNumber(state.focusedSlotIndex, 0, Math.max(0, count - 1));
    }

    function setCreatingShellUi(busy: boolean): void {
        state.creatingShell = busy;
        if (dom.newShellBtn) dom.newShellBtn.disabled = state.remoteMode || busy;
        if (dom.emptyNewShellBtn) dom.emptyNewShellBtn.disabled = state.remoteMode || busy;
        for (const node of state.slotNodes) {
            node.emptyNewBtn.disabled = state.remoteMode || busy;
        }
    }

    async function createShellSession(targetSlotIndex?: number): Promise<void> {
        if (!state.api || state.creatingShell || state.remoteMode) return;
        setCreatingShellUi(true);
        actions.setBanner('正在打开终端…');
        try {
            const focusedTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
            const fallbackTab = focusedTab || (state.slotSessionIds.map(id => (id ? state.tabs.get(id) : null)).find(Boolean) ?? null);
            const preferredCwd = fallbackTab?.session?.cwd || null;
            const initialSize = actions.estimateSize(targetSlotIndex);
            let useProxy = false;
            if (state.terminalDefaultProxy) {
                try {
                    const proxyStatus = await state.api<TerminalProxyStatus>('/api/terminal/proxy-status');
                    state.cachedProxyStatus = proxyStatus || null;
                    // Only attach fixed-egress proxy when already running; never block Cmd+T 10-20s on cold warm-up.
                    useProxy = isProxyStatusRunning(proxyStatus);
                } catch {
                    useProxy = false;
                }
            }
            state.sessionListSeq++;
            let session: TerminalSession;
            try {
                session = await state.api<TerminalSession>('/api/terminal/sessions', {
                    tool: 'shell',
                    cwd: preferredCwd,
                    proxy_enabled: useProxy,
                    cols: initialSize.cols,
                    rows: initialSize.rows,
                });
            } catch (err: unknown) {
                if (useProxy && isProxyUnavailableError(err)) {
                    session = await state.api<TerminalSession>('/api/terminal/sessions', {
                        tool: 'shell',
                        cwd: preferredCwd,
                        proxy_enabled: false,
                        cols: initialSize.cols,
                        rows: initialSize.rows,
                    });
                    state.notify('固定出口暂不可用，已使用本机直连打开终端');
                } else {
                    throw err;
                }
            }
            if (dom.statusBannerEl?.textContent === '正在打开终端…') {
                actions.setBanner('');
            }
            attachSessionIntoSlot(session, targetSlotIndex);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = errorMessage(err);
            actions.setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            state.notify(msg);
        } finally {
            setCreatingShellUi(false);
            if (dom.statusBannerEl?.textContent === '正在打开终端…') {
                actions.setBanner('');
            }
        }
    }

    function attachSessionIntoSlot(session: TerminalSessionSummary, explicitSlotIndex?: number): void {
        if (!session?.id) return;
        state.sessionListSeq++;
        const termSession = session as TerminalSession;
        if (!state.sessionsOrder.includes(termSession.id)) {
            state.sessionsOrder.push(termSession.id);
        }
        const tab = actions.ensureTab(termSession);
        state.prevAgentStates.set(termSession.id, effectiveAgentState(termSession));
        tab.unread = false;
        tab.disconnected = false;
        tab.reconnectAttempts = 0;
        if (!state.remoteMode && dom.statusBannerEl?.dataset.tone === 'error') {
            actions.setBanner('');
        }

        if (!actions.isMultiPane()) {
            state.slotSessionIds = [termSession.id];
            state.focusedSlotIndex = 0;
            actions.syncActiveFromFocusedSlot();
            actions.commitLayoutAndRefresh(true, true);
            return;
        }

        const existingSlot = state.slotSessionIds.indexOf(termSession.id);
        if (existingSlot >= 0) {
            state.collapsedSlots.delete(existingSlot);
            state.focusedSlotIndex = existingSlot;
            if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = existingSlot;
        } else {
            const targetSlot = resolveTargetSlotForNewSession(explicitSlotIndex);
            state.collapsedSlots.delete(targetSlot);
            state.slotSessionIds[targetSlot] = termSession.id;
            state.focusedSlotIndex = targetSlot;
            if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = targetSlot;
        }
        actions.syncActiveFromFocusedSlot();
        actions.commitLayoutAndRefresh(true, true);
    }

    function attachSession(session: TerminalSessionSummary, targetSlotIndex?: number | null): void {
        attachSessionIntoSlot(session, typeof targetSlotIndex === 'number' ? targetSlotIndex : undefined);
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
        if (state.sessionsOrder.length === 0) {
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
        return true;
    }

    async function closeSession(id: string): Promise<void> {
        if (!state.api || !id || state.closingSessionIds.has(id)) return;
        if (state.proxyPopoverSessionId === id) {
            actions.closeProxyPopover(false);
        }
        state.closingSessionIds.add(id);
        state.sessionListSeq++;
        const idx = state.sessionsOrder.indexOf(id);
        try {
            await state.api.delete(`/api/terminal/sessions/${encodeURIComponent(id)}`);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            if (errInfo.status !== 404) {
                const msg = '关闭会话失败：' + errorMessage(err);
                actions.setBanner(msg, 'error');
                state.notify(msg);
                state.closingSessionIds.delete(id);
                return;
            }
        }
        state.closingSessionIds.delete(id);
        state.sessionListSeq++;
        const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
        actions.disposeTab(id);
        state.sessionsOrder = state.sessionsOrder.filter(sid => sid !== id);

        if (!actions.isMultiPane()) {
            const fallback = state.sessionsOrder[Math.max(0, idx - 1)] || state.sessionsOrder[0] || null;
            state.slotSessionIds = [fallback];
            state.focusedSlotIndex = 0;
            actions.syncActiveFromFocusedSlot();
            actions.commitLayoutAndRefresh(state.isPageVisible, false);
            return;
        }

        const closedSlotIdx = state.slotSessionIds.indexOf(id);
        let filledFromBackground = false;
        if (closedSlotIdx >= 0) {
            state.slotSessionIds[closedSlotIdx] = null;
            const unassigned = actions.unassignedSessionIds();
            if (unassigned.length > 0) {
                state.slotSessionIds[closedSlotIdx] = unassigned[0];
                filledFromBackground = true;
            } else if (state.zoomedSlotIndex === closedSlotIdx) {
                state.zoomedSlotIndex = null;
            }
        }

        if (state.sessionsOrder.length === 0) {
            state.layoutPreset = '1x1';
            state.colWeights = [1];
            state.rowWeights = [1];
            state.zoomedSlotIndex = null;
            state.collapsedSlots.clear();
            state.pendingTargetSlotIndex = null;
            state.slotSessionIds = [null];
            state.focusedSlotIndex = 0;
            actions.syncActiveFromFocusedSlot();
            actions.persistLayout();
            actions.renderLayoutMenuState();
            actions.commitLayoutAndRefresh(false, false);
            return;
        }

        if (closedSlotIdx >= 0 && !filledFromBackground) {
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
        actions.commitLayoutAndRefresh(state.isPageVisible, true);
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
        const s = tab.session;
        const oldId = tab.id;
        const slotIdx = state.slotSessionIds.indexOf(oldId);
        const nextProxyEnabled = typeof opts?.proxyEnabled === 'boolean'
            ? opts.proxyEnabled
            : Boolean(s.proxy_enabled);
        const proxyModeChanged = typeof opts?.proxyEnabled === 'boolean'
            && nextProxyEnabled !== Boolean(s.proxy_enabled);
        if (triggerBtn) triggerBtn.disabled = true;
        if (dom.restartBtn) dom.restartBtn.disabled = true;
        actions.setBanner('');
        try {
            const fallbackSize = actions.estimateSize(slotIdx >= 0 ? slotIdx : undefined);
            const created = await state.api<TerminalSession>('/api/terminal/sessions', {
                tool: s.tool_kind,
                cwd: s.cwd,
                model_id: s.model_id || null,
                cross_pool_auto: Boolean(s.cross_pool_auto),
                pinned_canonical_id: s.pinned_canonical_id || null,
                proxy_enabled: nextProxyEnabled,
                skip_permissions: Boolean(s.skip_permissions),
                cols: tab.term?.cols || fallbackSize.cols,
                rows: tab.term?.rows || fallbackSize.rows,
            });
            // Remove old session after replacement succeeds; keep old tab visible if deletion fails.
            let oldDeleted = true;
            try {
                await state.api.delete(`/api/terminal/sessions/${encodeURIComponent(oldId)}`);
            } catch (delErr: unknown) {
                const delInfo = asApiError(delErr);
                if (delInfo.status !== 404) {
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

            const nextTab = actions.ensureTab(created);
            nextTab.unread = false;
            nextTab.disconnected = false;
            nextTab.reconnectAttempts = 0;

            if (slotIdx >= 0 && slotIdx < state.slotSessionIds.length) {
                state.slotSessionIds[slotIdx] = created.id;
                state.focusedSlotIndex = slotIdx;
                actions.syncActiveFromFocusedSlot();
                actions.commitLayoutAndRefresh(true, true);
            } else {
                actions.selectSession(created.id, true);
            }
            if (proxyModeChanged) {
                state.notify(nextProxyEnabled ? '已切换为代理分流并重启当前终端' : '已切换为本机直连并重启当前终端');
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

    actions.syncSessionsFromServer = syncSessionsFromServer;
    actions.createShellSession = createShellSession;
    actions.attachSession = attachSession;
    actions.closeTopOpenGuestDialog = closeTopOpenGuestDialog;
    actions.closeTransientOverlay = closeTransientOverlay;
    actions.closeFocusedSession = closeFocusedSession;
    actions.closeSession = closeSession;
    actions.restartSession = restartSession;
    actions.isWindowVisible = isWindowVisible;
    actions.syncPolling = syncPolling;
    actions.handleVisibilityChange = handleVisibilityChange;
}
