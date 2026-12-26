import type { PaneFocusDirection } from '../shortcuts';
import {
    LAYOUT_PRESET_MAP,
    type LayoutPresetId,
    type SlotNode,
    type TerminalContext,
} from './types';
import {
    clampNumber,
    equalWeights,
    smallestPresetForSessionCount,
} from './utils';
import {
    applyGridTrackTemplates,
    rebuildGridSplitters,
    resetWeightsToEqual,
} from './splitters';
import {
    collapseSlot,
    createSlotNode,
    expandSlot,
    focusSlot,
    mountTabPaneIntoSlot,
    parkTabPane,
    renderSlotHeaders,
    setZoomedSlot,
    swapSlots,
    toggleZoomForSlot,
} from './slots';

export function registerGrid(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    const boundApplyGridTrackTemplates = (): void => applyGridTrackTemplates(ctx);
    const boundResetWeightsToEqual = (): void => resetWeightsToEqual(ctx);
    const boundRenderSlotHeaders = (): void => renderSlotHeaders(ctx);
    const boundCollapseSlot = (slotIdx: number): void => collapseSlot(ctx, slotIdx);
    const boundExpandSlot = (slotIdx: number, focusTerm = true): void => expandSlot(ctx, slotIdx, focusTerm);
    const boundFocusSlot = (slotIdx: number, focusTerm = true): void => focusSlot(ctx, slotIdx, focusTerm);
    const boundSwapSlots = (indexA: number, indexB: number): void => swapSlots(ctx, indexA, indexB);
    const boundSetZoomedSlot = (slotIdx: number | null): void => setZoomedSlot(ctx, slotIdx);
    const boundToggleZoomForSlot = (slotIdx: number): void => toggleZoomForSlot(ctx, slotIdx);

    function ensureGridSkeleton(): void {
        const def = actions.currentPresetDef();
        const targetCount = def.cols * def.rows;
        const dimsChanged = state.builtGridCols !== def.cols || state.builtGridRows !== def.rows;

        if (!dimsChanged && state.slotNodes.length === targetCount) {
            return;
        }

        // Reuse existing SlotNodes in place (prioritizing nodes that already mount target sessions)
        // so live xterm subtrees are never detached or reparented across 1x1 <-> 1x2 <-> 2x2 transitions.
        const available = [...state.slotNodes];
        const nextSlots: Array<SlotNode | null> = Array.from({ length: targetCount }, () => null);
        const claimed = new Set<SlotNode>();

        for (let i = 0; i < targetCount; i++) {
            const desiredSid = state.slotSessionIds[i] ?? null;
            if (!desiredSid) continue;
            const match = available.find(n => !claimed.has(n) && n.mountedSessionId === desiredSid);
            if (match) {
                nextSlots[i] = match;
                claimed.add(match);
            }
        }

        const unclaimed = available.filter(n => !claimed.has(n));
        const newFrag = document.createDocumentFragment();
        const finalizedSlots: SlotNode[] = [];

        for (let i = 0; i < targetCount; i++) {
            const col = i % def.cols;
            const row = Math.floor(i / def.cols);
            let node = nextSlots[i] ?? unclaimed.shift() ?? null;
            if (!node) {
                node = createSlotNode(ctx, i, col, row);
                newFrag.append(node.slotEl);
            } else {
                node.index = i;
                node.col = col;
                node.row = row;
                node.slotEl.dataset.slotIndex = String(i);
            }
            finalizedSlots.push(node);
        }

        // Only detach/park panes inside slots that are actually being removed
        for (const removedNode of unclaimed) {
            if (actions.isInlineRenameInside?.(removedNode.slotEl)) {
                actions.cancelInlineRename(false);
            }
            for (const child of Array.from(removedNode.bodyEl.children)) {
                if (child instanceof HTMLElement && child.classList.contains('term-pane')) {
                    const sid = child.dataset.sessionId;
                    const tab = sid ? state.tabs.get(sid) : null;
                    if (tab) {
                        parkTabPane(ctx, tab);
                    } else {
                        dom.parkingEl.append(child);
                        child.hidden = true;
                    }
                }
            }
            removedNode.mountedSessionId = null;
            removedNode.slotEl.remove();
        }

        state.slotNodes = finalizedSlots;
        if (newFrag.childNodes.length > 0) {
            dom.stageEl.append(newFrag);
        }

        if (dimsChanged) {
            rebuildGridSplitters(ctx, def.cols, def.rows);
        }
        actions.observeNativeSlotBodies();
    }

    function reconcileStageLayout(): void {
        const multi = actions.isMultiPane();
        const hasSessions = state.sessionsOrder.length > 0;
        dom.stageEl.dataset.layout = state.layoutPreset;
        dom.stageEl.dataset.multipane = String(multi);
        dom.stageEl.dataset.layoutMode = multi ? 'multi' : 'single';
        dom.stageEl.dataset.zoomed = String(multi && state.zoomedSlotIndex !== null);

        if (dom.zoomRestoreBtn) {
            dom.zoomRestoreBtn.hidden = !(hasSessions && multi && state.zoomedSlotIndex !== null);
        }

        ensureGridSkeleton();
        boundApplyGridTrackTemplates();

        if (!multi) {
            const singleNode = state.slotNodes[0];
            const singleId = state.slotSessionIds[0] && state.tabs.has(state.slotSessionIds[0]) ? state.slotSessionIds[0] : null;

            for (const [sid, tab] of state.tabs.entries()) {
                if (sid !== singleId) {
                    parkTabPane(ctx, tab);
                }
            }

            if (singleNode) {
                if (actions.isInlineRenameInside?.(singleNode.headEl)) {
                    actions.cancelInlineRename(false);
                }
                singleNode.slotEl.hidden = false;
                singleNode.slotEl.style.gridColumn = '1';
                singleNode.slotEl.style.gridRow = '1';
                singleNode.slotEl.style.width = '100%';
                singleNode.slotEl.style.height = '100%';
                singleNode.headEl.hidden = true;
                singleNode.railBtn.hidden = true;
                singleNode.slotEl.dataset.focused = 'true';
                singleNode.slotEl.dataset.empty = String(!singleId);
                singleNode.slotEl.dataset.collapsed = 'false';
                singleNode.slotEl.dataset.zoomedSlot = 'false';
                delete singleNode.slotEl.dataset.collapseOrientation;

                if (singleId) {
                    const tab = state.tabs.get(singleId);
                    if (tab) {
                        mountTabPaneIntoSlot(tab, singleNode.bodyEl);
                        actions.syncScrollToBottomButton(tab);
                        singleNode.mountedSessionId = singleId;
                        singleNode.emptyEl.hidden = true;
                    } else {
                        singleNode.mountedSessionId = null;
                        singleNode.emptyEl.hidden = false;
                    }
                } else {
                    singleNode.mountedSessionId = null;
                    singleNode.emptyEl.hidden = false;
                }
            }
            actions.scheduleNativeLayoutSync();
            actions.syncWebFpsHud?.();
            return;
        }

        const desiredBySlot = new Map<number, string | null>();
        const assignedSet = new Set<string>();
        for (let i = 0; i < state.slotNodes.length; i++) {
            const rawId = state.slotSessionIds[i] ?? null;
            const validId = rawId && state.tabs.has(rawId) && !assignedSet.has(rawId) ? rawId : null;
            if (validId) assignedSet.add(validId);
            desiredBySlot.set(i, validId);
        }

        // Park any panes that are no longer assigned to any slot
        for (const [sid, tab] of state.tabs.entries()) {
            if (!assignedSet.has(sid)) {
                parkTabPane(ctx, tab);
            }
        }

        for (const node of state.slotNodes) {
            const targetId = desiredBySlot.get(node.index) ?? null;
            const isZoomedOut = state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== node.index;
            node.slotEl.hidden = isZoomedOut;
            node.slotEl.style.removeProperty('width');
            node.slotEl.style.removeProperty('height');
            node.headEl.hidden = false;

            if (state.zoomedSlotIndex !== null && state.zoomedSlotIndex === node.index) {
                node.slotEl.style.gridColumn = '1';
                node.slotEl.style.gridRow = '1';
            } else {
                node.slotEl.style.gridColumn = String(node.col * 2 + 1);
                node.slotEl.style.gridRow = String(node.row * 2 + 1);
            }

            if (targetId) {
                const tab = state.tabs.get(targetId);
                if (tab) {
                    mountTabPaneIntoSlot(tab, node.bodyEl);
                    actions.syncScrollToBottomButton(tab);
                    node.mountedSessionId = targetId;
                }
            } else {
                node.mountedSessionId = null;
            }
        }

        for (const sNode of state.splitterNodes) {
            sNode.el.hidden = state.zoomedSlotIndex !== null;
        }

        boundRenderSlotHeaders();
        actions.scheduleNativeLayoutSync();
        actions.syncWebFpsHud?.();
    }

    function syncActiveFromFocusedSlot(): void {
        const count = actions.slotCount();
        state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, Math.max(0, count - 1));
        if (state.zoomedSlotIndex !== null && (state.zoomedSlotIndex < 0 || state.zoomedSlotIndex >= count || !actions.isMultiPane())) {
            state.zoomedSlotIndex = null;
        }
        const focusedSid = state.slotSessionIds[state.focusedSlotIndex] ?? null;
        state.activeSessionId = focusedSid && state.tabs.has(focusedSid) ? focusedSid : null;
        const activeCwd = state.activeSessionId ? (state.tabs.get(state.activeSessionId)?.session.cwd ?? null) : null;
        state.previewController?.onFocusedSessionChanged(state.activeSessionId, activeCwd);
    }

    function assignSessionToSlot(slotIdx: number, sessionId: string, focusTerm = true): void {
        if (!state.tabs.has(sessionId)) return;
        actions.captureDisplayedBottomState(false);
        actions.syncActiveWorkspaceFromState();
        const count = actions.slotCount();
        const target = clampNumber(slotIdx, 0, Math.max(0, count - 1));

        // If the session lives in another workspace tab, move it out of that source workspace
        // and remove the source workspace cleanly if it becomes empty.
        for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
            const otherWs = state.workspaces[wIdx];
            if (otherWs.id === state.activeWorkspaceId) continue;
            let removed = false;
            for (let i = 0; i < otherWs.slotSessionIds.length; i++) {
                if (otherWs.slotSessionIds[i] === sessionId) {
                    otherWs.slotSessionIds[i] = null;
                    removed = true;
                }
            }
            if (removed) {
                actions.compactWorkspaceLayout(otherWs);
                if (actions.workspaceSessionIds(otherWs).length === 0) {
                    state.workspaces.splice(wIdx, 1);
                }
            }
        }

        // Prevent duplicate placement of the same session in two slots simultaneously
        for (let i = 0; i < state.slotSessionIds.length; i++) {
            if (i !== target && state.slotSessionIds[i] === sessionId) {
                state.slotSessionIds[i] = null;
            }
        }
        state.slotSessionIds[target] = sessionId;
        state.pendingTargetSlotIndex = null;
        state.collapsedSlots.delete(target);
        state.focusedSlotIndex = target;
        if (state.zoomedSlotIndex !== null) {
            state.zoomedSlotIndex = target;
        }
        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        commitLayoutAndRefresh(focusTerm, true);
    }

    function collapseSplitLayoutToFit(opts: {
        preferredFocusSessionId?: string | null;
        fallbackSlotIdx?: number;
        focusTerm?: boolean;
    } = {}): boolean {
        if (!actions.isMultiPane()) return false;
        const surviving: string[] = [];
        const seen = new Set<string>();
        for (const sid of state.slotSessionIds) {
            if (sid && state.tabs.has(sid) && !seen.has(sid)) {
                seen.add(sid);
                surviving.push(sid);
            }
        }
        const targetPreset = smallestPresetForSessionCount(surviving.length, state.layoutPreset);
        if (targetPreset === state.layoutPreset && surviving.length > 0) {
            return false;
        }

        actions.captureDisplayedBottomState(false);
        const nextDef = LAYOUT_PRESET_MAP[targetPreset];
        const nextCount = nextDef.cols * nextDef.rows;
        state.layoutPreset = targetPreset;
        state.colWeights = equalWeights(nextDef.cols);
        state.rowWeights = equalWeights(nextDef.rows);
        state.zoomedSlotIndex = null;
        state.collapsedSlots.clear();
        state.pendingTargetSlotIndex = null;

        const nextSlots: Array<string | null> = Array.from({ length: nextCount }, (_, i) => surviving[i] ?? null);
        state.slotSessionIds = nextSlots;

        const prefId = opts.preferredFocusSessionId;
        if (prefId && nextSlots.includes(prefId)) {
            state.focusedSlotIndex = nextSlots.indexOf(prefId);
        } else if (surviving.length > 0) {
            const fallbackIdx = typeof opts.fallbackSlotIdx === 'number' ? opts.fallbackSlotIdx : 0;
            state.focusedSlotIndex = clampNumber(fallbackIdx, 0, surviving.length - 1);
        } else {
            state.focusedSlotIndex = 0;
        }

        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.renderLayoutMenuState();
        commitLayoutAndRefresh(opts.focusTerm ?? state.isPageVisible, true);
        return true;
    }

    function collapseEmptySlot(emptySlotIdx: number): boolean {
        if (!actions.isMultiPane()) return false;
        if (emptySlotIdx < 0 || emptySlotIdx >= state.slotSessionIds.length) return false;
        if (state.slotSessionIds[emptySlotIdx]) return false;

        const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
        if (collapseSplitLayoutToFit({
            preferredFocusSessionId: prevFocusedSession,
            fallbackSlotIdx: Math.max(0, emptySlotIdx - 1),
            focusTerm: state.isPageVisible,
        })) {
            return true;
        }

        // Preset cannot shrink further (e.g. 2x2 with 3 occupied + 1 empty): focus nearest occupied pane.
        let nearestIdx = -1;
        for (let offset = 1; offset < state.slotSessionIds.length; offset++) {
            const left = emptySlotIdx - offset;
            if (left >= 0 && state.slotSessionIds[left] && !state.collapsedSlots.has(left)) {
                nearestIdx = left;
                break;
            }
            const right = emptySlotIdx + offset;
            if (right < state.slotSessionIds.length && state.slotSessionIds[right] && !state.collapsedSlots.has(right)) {
                nearestIdx = right;
                break;
            }
        }
        if (nearestIdx < 0) {
            nearestIdx = state.slotSessionIds.findIndex(sid => Boolean(sid && state.tabs.has(sid)));
        }
        if (nearestIdx >= 0) {
            boundFocusSlot(nearestIdx, true);
            return true;
        }
        return false;
    }

    function switchLayoutPreset(
        nextPreset: LayoutPresetId,
        _opts: { autoFillBackground?: boolean } = {}
    ): void {
        actions.cancelInlineRename(false);
        actions.closeProxyPopover(false);
        actions.closeNewShellMenu?.(false);
        if (nextPreset === state.layoutPreset) {
            actions.closeLayoutMenu(false);
            return;
        }

        actions.captureDisplayedBottomState(false);
        actions.syncActiveWorkspaceFromState();
        const prevSlots = [...state.slotSessionIds];
        const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
        const nextDef = LAYOUT_PRESET_MAP[nextPreset];
        const nextCount = nextDef.cols * nextDef.rows;

        state.layoutPreset = nextPreset;
        state.colWeights = equalWeights(nextDef.cols);
        state.rowWeights = equalWeights(nextDef.rows);
        state.zoomedSlotIndex = null;
        state.collapsedSlots.clear();
        state.pendingTargetSlotIndex = null;

        const nextSlots: Array<string | null> = Array.from({ length: nextCount }, () => null);

        if (nextCount === 1) {
            const chosen = (prevFocusedSession && state.tabs.has(prevFocusedSession))
                ? prevFocusedSession
                : (prevSlots.find(sid => sid && state.tabs.has(sid)) || null);
            nextSlots[0] = chosen;
            state.focusedSlotIndex = 0;
        } else if (nextCount >= prevSlots.length) {
            // Keep existing sessions of this workspace in place; new slots start empty
            // (never steal sessions from other independent Workspace Tabs).
            const used = new Set<string>();
            for (let i = 0; i < prevSlots.length; i++) {
                const sid = prevSlots[i];
                if (sid && state.tabs.has(sid) && !used.has(sid)) {
                    nextSlots[i] = sid;
                    used.add(sid);
                }
            }
            if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
                state.focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
            } else {
                state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, nextCount - 1);
            }
        } else {
            const used = new Set<string>();
            for (let i = 0; i < nextCount; i++) {
                const sid = prevSlots[i];
                if (sid && state.tabs.has(sid) && !used.has(sid)) {
                    nextSlots[i] = sid;
                    used.add(sid);
                }
            }
            if (prevFocusedSession && state.tabs.has(prevFocusedSession) && !nextSlots.includes(prevFocusedSession)) {
                const emptyIdx = nextSlots.indexOf(null);
                const targetIdx = emptyIdx >= 0 ? emptyIdx : nextCount - 1;
                nextSlots[targetIdx] = prevFocusedSession;
                state.focusedSlotIndex = targetIdx;
            } else if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
                state.focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
            } else {
                state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, nextCount - 1);
            }
        }

        // Any live session displaced by shrinking this workspace pops out into its own
        // independent 1x1 Workspace Tab right after this tab so nothing is orphaned.
        const keptSet = new Set(nextSlots.filter((sid): sid is string => Boolean(sid)));
        const displaced: string[] = [];
        const seenDisplaced = new Set<string>();
        for (const sid of prevSlots) {
            if (sid && state.tabs.has(sid) && !keptSet.has(sid) && !seenDisplaced.has(sid)) {
                seenDisplaced.add(sid);
                displaced.push(sid);
            }
        }
        if (displaced.length > 0) {
            const activeIdx = state.workspaces.findIndex(w => w.id === state.activeWorkspaceId);
            const insertAt = activeIdx >= 0 ? activeIdx + 1 : state.workspaces.length;
            const popped = displaced.map(sid => actions.createWorkspaceTab(sid));
            state.workspaces.splice(insertAt, 0, ...popped);
        }

        state.slotSessionIds = nextSlots;
        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.renderLayoutMenuState();
        actions.closeLayoutMenu(false);
        commitLayoutAndRefresh(true, true);
    }

    function activateWorkspace(
        workspaceId: string,
        opts: { focus?: boolean; forceResize?: boolean } = {}
    ): void {
        const targetWs = state.workspaces.find(w => w.id === workspaceId);
        if (!targetWs) return;
        const focus = opts.focus !== false;
        actions.cancelInlineRename(false);
        actions.closeProxyPopover(false);
        actions.closeLayoutMenu(false);
        actions.closeNewShellMenu?.(false);

        if (workspaceId === state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
            syncActiveFromFocusedSlot();
            if (state.isPageVisible) {
                for (const sid of actions.displayedSessionIds()) {
                    const tab = state.tabs.get(sid);
                    if (tab?.unread) tab.unread = false;
                }
            }
            boundRenderSlotHeaders();
            actions.renderTabBar();
            actions.renderInfoBar();
            actions.scrollActiveTabIntoView();
            actions.emitBadgeUpdate();
            actions.dismissAttentionToastIfDisplayed();
            if (focus && state.isPageVisible && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
                if (state.activeSessionId) {
                    actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
                } else if (actions.isMultiPane()) {
                    const node = state.slotNodes[state.focusedSlotIndex];
                    if (node && !state.slotSessionIds[state.focusedSlotIndex] && !node.emptyLauncherBtn.disabled) {
                        actions.requestGuestFrameFocus();
                        node.emptyLauncherBtn.focus({ preventScroll: true });
                    }
                }
            }
            return;
        }

        if (state.activeWorkspaceId && state.workspaces.some(w => w.id === state.activeWorkspaceId)) {
            actions.captureDisplayedBottomState(false);
            actions.syncActiveWorkspaceFromState();
        }
        actions.loadWorkspaceIntoState(targetWs);
        state.pendingTargetSlotIndex = null;
        syncActiveFromFocusedSlot();
        actions.persistLayout();
        commitLayoutAndRefresh(focus, opts.forceResize ?? false);
        actions.dismissAttentionToastIfDisplayed();
    }

    function reorderWorkspaces(
        sourceWorkspaceId: string,
        targetWorkspaceId: string,
        placeAfter: boolean
    ): void {
        if (!sourceWorkspaceId || !targetWorkspaceId || sourceWorkspaceId === targetWorkspaceId) return;
        const fromIdx = state.workspaces.findIndex(w => w.id === sourceWorkspaceId);
        if (fromIdx < 0) return;
        if (!state.workspaces.some(w => w.id === targetWorkspaceId)) return;
        const [moved] = state.workspaces.splice(fromIdx, 1);
        let insertIdx = state.workspaces.findIndex(w => w.id === targetWorkspaceId);
        if (insertIdx < 0) {
            state.workspaces.push(moved);
        } else {
            if (placeAfter) insertIdx += 1;
            state.workspaces.splice(insertIdx, 0, moved);
        }
        actions.persistLayout();
        actions.renderTabBar();
        actions.scrollActiveTabIntoView();
    }

    function commitLayoutAndRefresh(focusTerm: boolean, forceResize = false): void {
        if (state.isPageVisible) {
            for (const sid of actions.displayedSessionIds()) {
                const tab = state.tabs.get(sid);
                if (tab?.unread) tab.unread = false;
            }
        }

        reconcileStageLayout();
        actions.dismissAttentionToastIfDisplayed();
        actions.renderTabBar();
        actions.renderInfoBar();
        actions.renderEmptyState();
        actions.renderLayoutMenuState();
        actions.scrollActiveTabIntoView();
        actions.emitBadgeUpdate();
        actions.syncTabStreams();

        const active = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        const bannerText = dom.statusBannerEl?.textContent || '';
        const isConnectionBanner =
            bannerText.startsWith('终端连接已中断')
            || bannerText.startsWith('终端连接失败')
            || bannerText.startsWith('终端连接中');
        if (active) {
            if (active.disconnected && state.isPageVisible) {
                actions.showReconnectBanner(active);
            } else if (!active.disconnected && !state.remoteMode && dom.statusBannerEl?.dataset.tone === 'error' && isConnectionBanner) {
                actions.setBanner('');
            }
        } else if (!state.remoteMode && dom.statusBannerEl?.dataset.tone === 'error' && isConnectionBanner && actions.displayedSessionIds().length === 0) {
            actions.setBanner('');
        }

        if (state.isPageVisible) {
            requestAnimationFrame(() => {
                actions.scrollActiveTabIntoView();
                actions.applyPostGeometryPinAndFit(forceResize, false);
                if (focusTerm && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
                    if (active && state.activeSessionId === active.id) {
                        actions.focusTerminalEntry(active);
                    } else if (!active && actions.isMultiPane()) {
                        const node = state.slotNodes[state.focusedSlotIndex];
                        if (node && !state.slotSessionIds[state.focusedSlotIndex] && !node.emptyLauncherBtn.disabled) {
                            actions.requestGuestFrameFocus();
                            node.emptyLauncherBtn.focus({ preventScroll: true });
                        }
                    }
                }
            });
        }
    }

    function focusPaneInDirection(dir: PaneFocusDirection): void {
        if (!state.isPageVisible || !actions.isMultiPane() || state.zoomedSlotIndex !== null) return;
        const def = actions.currentPresetDef();
        const curIdx = clampNumber(state.focusedSlotIndex, 0, Math.max(0, actions.slotCount() - 1));
        const curCol = curIdx % def.cols;
        const curRow = Math.floor(curIdx / def.cols);
        const dc = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
        const dr = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;

        let target: number | null = null;
        if (dc !== 0) {
            for (let c = curCol + dc; c >= 0 && c < def.cols; c += dc) {
                const direct = curRow * def.cols + c;
                if (!state.collapsedSlots.has(direct)) {
                    target = direct;
                    break;
                }
                for (let r = 0; r < def.rows; r++) {
                    const alt = r * def.cols + c;
                    if (!state.collapsedSlots.has(alt)) {
                        target = alt;
                        break;
                    }
                }
                if (target !== null) break;
            }
        } else if (dr !== 0) {
            for (let r = curRow + dr; r >= 0 && r < def.rows; r += dr) {
                const direct = r * def.cols + curCol;
                if (!state.collapsedSlots.has(direct)) {
                    target = direct;
                    break;
                }
                for (let c = 0; c < def.cols; c++) {
                    const alt = r * def.cols + c;
                    if (!state.collapsedSlots.has(alt)) {
                        target = alt;
                        break;
                    }
                }
                if (target !== null) break;
            }
        }

        if (target !== null && target !== state.focusedSlotIndex) {
            boundFocusSlot(target, true);
            const sid = state.slotSessionIds[target];
            if (sid) actions.acknowledgeSession(sid);
        }
    }

    function splitTerminal(direction: 'right' | 'down'): void {
        if (!state.isPageVisible || state.remoteMode) return;
        if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
        if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
        if (state.zoomedSlotIndex !== null) {
            boundSetZoomedSlot(null);
        }

        const nextPreset: LayoutPresetId | null =
            direction === 'right'
                ? (state.layoutPreset === '1x1'
                    ? '1x2'
                    : state.layoutPreset === '2x1'
                        ? '2x2'
                        : state.layoutPreset === '2x2'
                            ? '2x3'
                            : null)
                : (state.layoutPreset === '1x1'
                    ? '2x1'
                    : state.layoutPreset === '1x2'
                        ? '2x2'
                        : state.layoutPreset === '2x3'
                            ? '3x3'
                            : null);

        if (nextPreset) {
            const prevCount = actions.slotCount();
            switchLayoutPreset(nextPreset, { autoFillBackground: false });
            const count = actions.slotCount();
            let targetSlot = -1;
            for (let i = prevCount; i < count; i++) {
                if (!state.slotSessionIds[i]) {
                    targetSlot = i;
                    break;
                }
            }
            if (targetSlot < 0) {
                for (let i = 0; i < count; i++) {
                    if (!state.slotSessionIds[i]) {
                        targetSlot = i;
                        break;
                    }
                }
            }
            if (targetSlot < 0) {
                targetSlot = Math.min(prevCount, count - 1);
            }
            const hasSession = Boolean(state.slotSessionIds[targetSlot]);
            boundFocusSlot(targetSlot, hasSession);
            if (!hasSession) {
                // Option A inline chooser: focus the new empty pane's "启动 AI 工具" button so the user
                // can immediately press Enter (Quick Launch), click 新建空白终端, attach a background
                // session, or press Cmd+W / Esc to collapse back — without spawning or popping a modal.
                requestAnimationFrame(() => {
                    const node = state.slotNodes[targetSlot];
                    if (
                        node
                        && !state.slotSessionIds[targetSlot]
                        && !node.emptyLauncherBtn.disabled
                        && !state.quickLaunchOpen
                        && !state.jumpPaletteOpen
                    ) {
                        actions.requestGuestFrameFocus();
                        node.emptyLauncherBtn.focus({ preventScroll: true });
                    }
                });
            }
            return;
        }

        const emptyIdx = state.slotSessionIds.findIndex(sid => !sid);
        if (emptyIdx >= 0) {
            boundFocusSlot(emptyIdx, false);
            requestAnimationFrame(() => {
                const node = state.slotNodes[emptyIdx];
                if (node && !state.slotSessionIds[emptyIdx] && !node.emptyLauncherBtn.disabled) {
                    actions.requestGuestFrameFocus();
                    node.emptyLauncherBtn.focus({ preventScroll: true });
                }
            });
            return;
        }
        focusPaneInDirection(direction);
    }

    actions.activateWorkspace = activateWorkspace;
    actions.reorderWorkspaces = reorderWorkspaces;
    actions.applyGridTrackTemplates = boundApplyGridTrackTemplates;
    actions.resetWeightsToEqual = boundResetWeightsToEqual;
    actions.ensureGridSkeleton = ensureGridSkeleton;
    actions.renderSlotHeaders = boundRenderSlotHeaders;
    actions.reconcileStageLayout = reconcileStageLayout;
    actions.syncActiveFromFocusedSlot = syncActiveFromFocusedSlot;
    actions.collapseSlot = boundCollapseSlot;
    actions.expandSlot = boundExpandSlot;
    actions.focusSlot = boundFocusSlot;
    actions.assignSessionToSlot = assignSessionToSlot;
    actions.swapSlots = boundSwapSlots;
    actions.setZoomedSlot = boundSetZoomedSlot;
    actions.toggleZoomForSlot = boundToggleZoomForSlot;
    actions.collapseSplitLayoutToFit = collapseSplitLayoutToFit;
    actions.collapseEmptySlot = collapseEmptySlot;
    actions.switchLayoutPreset = switchLayoutPreset;
    actions.commitLayoutAndRefresh = commitLayoutAndRefresh;
    actions.focusPaneInDirection = focusPaneInDirection;
    actions.splitTerminal = splitTerminal;
}
