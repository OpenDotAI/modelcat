import type { TerminalAgentState } from '../types';
import { LOCAL_HOST_ID } from './hosts';
import {
    LAYOUT_PRESETS,
    LAYOUT_PRESET_MAP,
    SLOT_ICONS,
    TERM_WORKSPACE_TAB_DRAG_MIME,
    type TabEntry,
    type TerminalContext,
} from './types';
import {
    agentStateLabel,
    agentStatePriority,
    effectiveAgentState,
    formatProxyBadge,
    presetGridSvg,
} from './utils';

export function registerTabBar(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;
    let tabOverflowRaf = 0;

    function updateTabListOverflow(): void {
        const el = dom.tabListEl;
        if (!el) return;
        const overflowLeft = el.scrollLeft > 2;
        const overflowRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
        if (overflowLeft) el.dataset.overflowLeft = 'true';
        else delete el.dataset.overflowLeft;
        if (overflowRight) el.dataset.overflowRight = 'true';
        else delete el.dataset.overflowRight;
    }

    function scheduleTabListOverflowSync(): void {
        if (tabOverflowRaf) return;
        tabOverflowRaf = requestAnimationFrame(() => {
            tabOverflowRaf = 0;
            updateTabListOverflow();
        });
    }

    if (dom.tabListEl) {
        dom.tabListEl.addEventListener('scroll', updateTabListOverflow, { passive: true });
        if (typeof ResizeObserver !== 'undefined') {
            const tabListResizeObserver = new ResizeObserver(() => {
                updateTabListOverflow();
            });
            tabListResizeObserver.observe(dom.tabListEl);
        }
    }

    function scrollActiveTabIntoView(): void {
        if (!state.activeWorkspaceId || !dom.tabListEl || !state.isPageVisible) return;
        const activeTabEl = dom.tabListEl.querySelector<HTMLElement>(
            `.term-tab[data-workspace-id="${CSS.escape(state.activeWorkspaceId)}"]`
        );
        activeTabEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
        scheduleTabListOverflowSync();
    }

    function selectSession(id: string | null, focusTerm = true): void {
        if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
        }
        if (!id || !state.tabs.has(id)) {
            const fallbackWs = (state.activeWorkspaceId
                ? state.workspaces.find(w => w.id === state.activeWorkspaceId)
                : null) || state.workspaces[0] || null;
            if (fallbackWs) {
                actions.activateWorkspace(fallbackWs.id, { focus: focusTerm });
            } else {
                actions.syncActiveFromFocusedSlot();
                actions.commitLayoutAndRefresh(focusTerm, false);
            }
            return;
        }

        let ownerWs = actions.findWorkspaceBySessionId(id);
        if (!ownerWs) {
            ownerWs = actions.createWorkspaceTab(id);
            state.workspaces.push(ownerWs);
        }
        const slotIdx = Math.max(0, ownerWs.slotSessionIds.indexOf(id));

        if (ownerWs.id === state.activeWorkspaceId) {
            const wasCollapsed = state.collapsedSlots.has(slotIdx);
            const wasZoomedElsewhere = state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== slotIdx;
            if (wasCollapsed) {
                state.collapsedSlots.delete(slotIdx);
            }
            if (wasZoomedElsewhere) {
                state.zoomedSlotIndex = null;
            }
            state.focusedSlotIndex = slotIdx;
            actions.syncActiveFromFocusedSlot();
            actions.syncActiveWorkspaceFromState();
            if (wasCollapsed || wasZoomedElsewhere) {
                actions.persistLayout();
                actions.commitLayoutAndRefresh(focusTerm, true);
            } else {
                actions.focusSlot(slotIdx, focusTerm);
            }
            return;
        }

        ownerWs.focusedSlotIndex = slotIdx;
        ownerWs.collapsedSlots = ownerWs.collapsedSlots.filter(idx => idx !== slotIdx);
        if (ownerWs.zoomedSlotIndex !== null && ownerWs.zoomedSlotIndex !== slotIdx) {
            ownerWs.zoomedSlotIndex = null;
        }
        actions.activateWorkspace(ownerWs.id, { focus: focusTerm });
    }

    function renderEmptyState(): void {
        const hasSessions = state.sessionsOrder.length > 0;
        const restoring = state.restoringSnapshot;
        if (dom.tabBarEl) dom.tabBarEl.hidden = !hasSessions;
        if (dom.emptyEl) {
            dom.emptyEl.hidden = hasSessions;
            if (restoring) dom.emptyEl.dataset.restoring = 'true';
            else delete dom.emptyEl.dataset.restoring;
        }
        if (dom.emptyStatusEl) {
            const nextStatus = restoring
                ? '正在恢复上次会话…'
                : '直接启动 AI 开发工具，或新建终端。';
            if (dom.emptyStatusEl.textContent !== nextStatus) {
                dom.emptyStatusEl.textContent = nextStatus;
            }
        }
        if (dom.quickLaunchBtn) {
            dom.quickLaunchBtn.disabled = state.remoteMode || restoring;
        }
        if (dom.newShellBtn) {
            dom.newShellBtn.disabled = state.remoteMode || state.creatingShell || restoring;
        }
        if (dom.emptyLauncherBtn) {
            dom.emptyLauncherBtn.disabled = state.remoteMode || restoring;
        }
        if (dom.emptyNewShellBtn) {
            dom.emptyNewShellBtn.disabled = state.remoteMode || state.creatingShell || restoring;
        }
        for (const node of state.slotNodes) {
            node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell || restoring;
            node.emptyLauncherBtn.disabled = state.remoteMode || restoring;
        }
        if (dom.emptyRestoreBtn) {
            const restorableCount = !restoring && !state.remoteMode && !hasSessions
                ? (actions.countRestorableSnapshotSessions?.() ?? 0)
                : 0;
            dom.emptyRestoreBtn.hidden = restorableCount === 0;
            dom.emptyRestoreBtn.disabled = restoring || state.remoteMode;
            if (restorableCount > 0) {
                const labelText = `恢复上次会话 (${restorableCount})`;
                const labelEl = dom.emptyRestoreBtn.querySelector<HTMLElement>('.term-empty-restore-label');
                if (labelEl) {
                    if (labelEl.textContent !== labelText) labelEl.textContent = labelText;
                } else {
                    dom.emptyRestoreBtn.textContent = labelText;
                }
            }
        }
        if (dom.infoBarEl) dom.infoBarEl.hidden = !hasSessions || actions.isMultiPane();
        if (dom.workspaceBodyEl) dom.workspaceBodyEl.hidden = !hasSessions;
        dom.stageEl.hidden = !hasSessions;
        if (!hasSessions) {
            state.collapsedSlots.clear();
            closeLayoutMenu(false);
            closeNewShellMenu(false);
        }
        actions.renderHostPickers();
        state.previewController?.syncHasSessions(hasSessions);
        actions.syncPolling();
        actions.scheduleNativeLayoutSync();
    }

    function clearWorkspaceTabDragCues(): void {
        if (!dom.tabListEl) return;
        for (const child of Array.from(dom.tabListEl.children)) {
            if (child instanceof HTMLElement) {
                delete child.dataset.dragging;
                delete child.dataset.dragOver;
            }
        }
    }

    function renderTabBar(): void {
        if (!dom.tabListEl) return;
        if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
        }
        const tabListEl = dom.tabListEl;
        const existingByWsId = new Map<string, HTMLElement>();
        for (const child of Array.from(tabListEl.children)) {
            if (child instanceof HTMLElement) {
                const wid = child.dataset.workspaceId;
                if (wid) existingByWsId.set(wid, child);
            }
        }
        const validWsIds = new Set(state.workspaces.map(w => w.id));
        for (const [wid, el] of existingByWsId.entries()) {
            if (!validWsIds.has(wid)) {
                if (actions.isInlineRenameInside?.(el)) {
                    actions.cancelInlineRename(false);
                }
                el.remove();
                existingByWsId.delete(wid);
            }
        }

        let prevNode: HTMLElement | null = null;
        const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
        for (const ws of state.workspaces) {
            const wsId = ws.id;
            const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
            const wsSlotCount = def.cols * def.rows;
            const isWsMulti = wsSlotCount > 1;
            const isActive = wsId === state.activeWorkspaceId;

            const occupied: Array<{ slotIdx: number; sid: string; tab: TabEntry; agentState: TerminalAgentState }> = [];
            for (let i = 0; i < ws.slotSessionIds.length; i++) {
                const sid = ws.slotSessionIds[i];
                if (!sid) continue;
                const tab = state.tabs.get(sid);
                if (!tab) continue;
                occupied.push({
                    slotIdx: i,
                    sid,
                    tab,
                    agentState: effectiveAgentState(tab.session),
                });
            }

            // Highest priority state across occupied panes: blocked > done > working > idle > exited
            let bestAgentState: TerminalAgentState = 'idle';
            if (occupied.length > 0) {
                bestAgentState = occupied[0].agentState;
                let bestRank = agentStatePriority(bestAgentState);
                for (let i = 1; i < occupied.length; i++) {
                    const rank = agentStatePriority(occupied[i].agentState);
                    if (rank < bestRank) {
                        bestRank = rank;
                        bestAgentState = occupied[i].agentState;
                    }
                }
            }

            // Focused pane's session (fallback: first occupied pane) for workspace title
            const focusedSlotSid = ws.slotSessionIds[ws.focusedSlotIndex] ?? null;
            const focusedEntry = (focusedSlotSid ? occupied.find(e => e.sid === focusedSlotSid) : null)
                ?? occupied[0]
                ?? null;

            const hasUnread = occupied.some(e => e.tab.unread && (!isActive || !actions.isTabDisplayed(e.sid)));
            const hasDisconnectedHost = occupied.some(e => e.tab.hostDisconnected);
            const isAllExited = occupied.length > 0 && bestAgentState === 'exited';
            const statusAttr = isAllExited ? 'exited' : (hasUnread ? 'unread' : 'running');

            // Status pill logic:
            // - 1x1 workspace: show blocked / done / exited pill (no duplicate infobar pill).
            // - Inactive multi-pane workspace: show highest-priority blocked / done / exited pill.
            // - Active multi-pane workspace: omit pill when all blocked/done sessions are visible
            //   in non-collapsed/non-zoomed panes; show pill only if a hidden/collapsed/zoomed-out
            //   pane needs attention (blocked > done).
            let pillState: TerminalAgentState | null = null;
            if (!isWsMulti) {
                if (bestAgentState === 'blocked' || bestAgentState === 'done' || bestAgentState === 'exited') {
                    pillState = bestAgentState;
                }
            } else if (!isActive) {
                if (bestAgentState === 'blocked' || bestAgentState === 'done' || bestAgentState === 'exited') {
                    pillState = bestAgentState;
                }
            } else {
                for (const entry of occupied) {
                    if (actions.isTabDisplayed(entry.sid)) continue;
                    if (entry.agentState === 'blocked') {
                        pillState = 'blocked';
                        break;
                    }
                    if (entry.agentState === 'done') {
                        pillState = 'done';
                    }
                }
            }

            type TabTitleRender =
                | { kind: 'single'; source: 'custom' | 'osc' | 'default'; primary: string; secondary: string; ordinal: string; key: string; plain: string }
                | { kind: 'pair'; left: string; right: string; key: string; plain: string };

            let tabTitle: TabTitleRender;
            if (!isWsMulti) {
                if (focusedEntry) {
                    const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
                    tabTitle = {
                        kind: 'single',
                        source: resolved.source,
                        primary: resolved.primary,
                        secondary: resolved.secondary,
                        ordinal: resolved.ordinal,
                        key: `single\u0000${resolved.source}\u0000${resolved.primary}\u0000${resolved.secondary}\u0000${resolved.ordinal}`,
                        plain: resolved.fullText,
                    };
                } else {
                    tabTitle = {
                        kind: 'single',
                        source: 'default',
                        primary: '新工作区',
                        secondary: '',
                        ordinal: '',
                        key: 'single\u0000default\u0000新工作区\u0000\u0000',
                        plain: '新工作区',
                    };
                }
            } else if (ws.customName) {
                tabTitle = {
                    kind: 'single',
                    source: 'custom',
                    primary: ws.customName,
                    secondary: '',
                    ordinal: '',
                    key: `ws-custom\u0000${ws.customName}`,
                    plain: ws.customName,
                };
            } else {
                const resolvedByEntry = occupied.map(e => ({
                    entry: e,
                    resolved: actions.resolveSessionDisplayTitle(e.sid, duplicateOrdinals),
                }));
                if (
                    resolvedByEntry.length === 2
                    && resolvedByEntry[0].resolved.compact
                    && resolvedByEntry[1].resolved.compact
                    && resolvedByEntry[0].resolved.compact !== resolvedByEntry[1].resolved.compact
                ) {
                    const left = resolvedByEntry[0].resolved.compact;
                    const right = resolvedByEntry[1].resolved.compact;
                    tabTitle = {
                        kind: 'pair',
                        left,
                        right,
                        key: `pair\u0000${left}\u0000${right}`,
                        plain: `${left} / ${right}`,
                    };
                } else if (focusedEntry) {
                    const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
                    tabTitle = {
                        kind: 'single',
                        source: resolved.source,
                        primary: resolved.primary,
                        secondary: resolved.secondary,
                        ordinal: '',
                        key: `multi-focus\u0000${resolved.source}\u0000${resolved.primary}\u0000${resolved.secondary}`,
                        plain: resolved.secondary ? `${resolved.primary} ${resolved.secondary}` : resolved.primary,
                    };
                } else {
                    tabTitle = {
                        kind: 'single',
                        source: 'default',
                        primary: '新工作区',
                        secondary: '',
                        ordinal: '',
                        key: 'single\u0000default\u0000新工作区\u0000\u0000',
                        plain: '新工作区',
                    };
                }
            }

            const distinctHostIds = new Set<string>();
            for (const entry of occupied) {
                distinctHostIds.add(entry.tab.hostId);
            }
            const showHostBadge = occupied.some(e => actions.shouldShowHostBadge(e.tab.hostId));
            let hostBadgeText = '';
            let hostBadgeTitle = '';
            let hostBadgeKind: 'local' | 'ssh' | 'mixed' = 'local';
            if (showHostBadge) {
                if (distinctHostIds.size > 1) {
                    hostBadgeText = '多主机';
                    hostBadgeKind = 'mixed';
                    const hostList = Array.from(distinctHostIds)
                        .map(id => actions.getHostBadgeTitle(id))
                        .join(', ');
                    hostBadgeTitle = `多主机：${hostList}`;
                } else if (focusedEntry) {
                    hostBadgeText = actions.getCompactHostLabel(focusedEntry.tab.hostId);
                    hostBadgeTitle = actions.getHostBadgeTitle(focusedEntry.tab.hostId);
                    hostBadgeKind = focusedEntry.tab.hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
                }
            }

            const tooltipParts: string[] = [];
            if (!isWsMulti && focusedEntry) {
                const s = focusedEntry.tab.session;
                const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
                const hostPrefix = showHostBadge ? `[${actions.getHostLabel(focusedEntry.tab.hostId)}] ` : '';
                tooltipParts.push(`${hostPrefix}${resolved.fullText} (${agentStateLabel(bestAgentState)})`);
                if (s.cwd && !resolved.fullText.includes(s.cwd)) tooltipParts.push(s.cwd);
                if (s.last_line) tooltipParts.push(s.last_line);
                tooltipParts.push('双击标题可重命名会话');
            } else if (isWsMulti) {
                const wsHeader = ws.customName
                    ? `${ws.customName} — ${wsSlotCount} 栏工作区 (${occupied.length}/${wsSlotCount})`
                    : `${wsSlotCount} 栏工作区 (${occupied.length}/${wsSlotCount})`;
                tooltipParts.push(wsHeader);
                for (const entry of occupied) {
                    const resolved = actions.resolveSessionDisplayTitle(entry.sid, duplicateOrdinals);
                    const hostPrefix = showHostBadge ? `[${actions.getHostLabel(entry.tab.hostId)}] ` : '';
                    tooltipParts.push(`${hostPrefix}${resolved.fullText} (${agentStateLabel(entry.agentState)})`);
                }
                tooltipParts.push('双击标题可重命名工作区');
            } else {
                tooltipParts.push('新工作区');
            }
            const tooltip = tooltipParts.join('\n');

            let item = existingByWsId.get(wsId);
            if (!item) {
                item = document.createElement('div');
                item.className = 'term-tab';
                item.dataset.workspaceId = wsId;
                item.setAttribute('role', 'presentation');
                item.draggable = true;

                const mainBtn = document.createElement('button');
                mainBtn.type = 'button';
                mainBtn.className = 'term-tab-main';
                mainBtn.setAttribute('role', 'tab');

                const dot = document.createElement('span');
                dot.className = 'term-tab-dot';
                dot.setAttribute('aria-hidden', 'true');

                const hostBadge = document.createElement('span');
                hostBadge.className = 'term-host-badge term-tab-host-badge';
                hostBadge.hidden = true;

                const titleSpan = document.createElement('span');
                titleSpan.className = 'term-tab-title';
                titleSpan.addEventListener('dblclick', (ev: MouseEvent) => {
                    ev.stopPropagation();
                    ev.preventDefault();
                    const liveWs = state.workspaces.find(w => w.id === wsId);
                    if (!liveWs) return;
                    const liveDef = LAYOUT_PRESET_MAP[liveWs.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
                    const liveMulti = liveDef.cols * liveDef.rows > 1;
                    const liveCloseBtn = item!.querySelector<HTMLButtonElement>('.term-tab-close');
                    if (!liveMulti) {
                        const sid = liveWs.slotSessionIds[0] ?? null;
                        if (!sid || !state.tabs.has(sid)) return;
                        const resolved = actions.resolveSessionDisplayTitle(sid);
                        actions.beginInlineRename({
                            hiddenTargetEl: mainBtn,
                            draggableAncestorEl: item!,
                            mountParentEl: item!,
                            insertBeforeEl: liveCloseBtn,
                            wrapClassName: 'term-tab-rename-wrap',
                            withLeadingDot: true,
                            targetSessionId: sid,
                            targetWorkspaceId: wsId,
                            initialValue: actions.getSessionCustomName(sid) ?? '',
                            placeholder: resolved.primary,
                            ariaLabel: '重命名会话',
                            onCommit: nextName => {
                                actions.setSessionCustomName(sid, nextName);
                            },
                        });
                    } else {
                        const currentTitle = titleSpan.textContent?.trim() || `${liveDef.cols * liveDef.rows} 栏工作区`;
                        actions.beginInlineRename({
                            hiddenTargetEl: mainBtn,
                            draggableAncestorEl: item!,
                            mountParentEl: item!,
                            insertBeforeEl: liveCloseBtn,
                            wrapClassName: 'term-tab-rename-wrap',
                            withLeadingDot: true,
                            targetWorkspaceId: wsId,
                            initialValue: liveWs.customName ?? '',
                            placeholder: currentTitle,
                            ariaLabel: '重命名工作区',
                            onCommit: nextName => {
                                actions.setWorkspaceCustomName(wsId, nextName);
                            },
                        });
                    }
                });

                const splitBadge = document.createElement('span');
                splitBadge.className = 'term-tab-split-badge';
                splitBadge.hidden = true;

                const tabStatePill = document.createElement('span');
                tabStatePill.className = 'term-state-pill term-tab-state';
                tabStatePill.hidden = true;

                mainBtn.append(dot, hostBadge, titleSpan, splitBadge, tabStatePill);
                mainBtn.addEventListener('click', (ev: MouseEvent) => {
                    const suppressFocus = ev.detail >= 2 || state.inlineRenameActive;
                    actions.activateWorkspace(wsId, { focus: !suppressFocus });
                    if (state.activeSessionId) {
                        actions.acknowledgeSession(state.activeSessionId);
                    }
                });
                mainBtn.addEventListener('keydown', (event: KeyboardEvent) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    if (state.workspaces.length < 2) return;
                    event.preventDefault();
                    const curIdx = state.workspaces.findIndex(w => w.id === wsId);
                    if (curIdx < 0) return;
                    let targetIdx = curIdx;
                    if (event.key === 'ArrowRight') targetIdx = (curIdx + 1) % state.workspaces.length;
                    else if (event.key === 'ArrowLeft') targetIdx = (curIdx - 1 + state.workspaces.length) % state.workspaces.length;
                    else if (event.key === 'Home') targetIdx = 0;
                    else if (event.key === 'End') targetIdx = state.workspaces.length - 1;
                    const targetWs = state.workspaces[targetIdx];
                    if (targetWs) {
                        actions.activateWorkspace(targetWs.id, { focus: false });
                        if (state.activeSessionId) {
                            actions.acknowledgeSession(state.activeSessionId);
                        }
                        const nextBtn = tabListEl.querySelector<HTMLButtonElement>(
                            `.term-tab[data-workspace-id="${CSS.escape(targetWs.id)}"] .term-tab-main`
                        );
                        nextBtn?.focus();
                    }
                });

                const closeTabBtn = document.createElement('button');
                closeTabBtn.type = 'button';
                closeTabBtn.className = 'term-tab-close';
                closeTabBtn.title = '关闭工作区';
                closeTabBtn.textContent = '×';
                closeTabBtn.addEventListener('click', (event: MouseEvent) => {
                    event.stopPropagation();
                    void actions.closeWorkspace(wsId);
                });

                // Drag-to-reorder workspace tabs
                item.addEventListener('dragstart', (ev: DragEvent) => {
                    if (ev.target instanceof Element && ev.target.closest('.term-tab-close')) {
                        ev.preventDefault();
                        return;
                    }
                    state.draggingWorkspaceId = wsId;
                    item!.dataset.dragging = 'true';
                    if (ev.dataTransfer) {
                        ev.dataTransfer.effectAllowed = 'move';
                        try {
                            ev.dataTransfer.setData(TERM_WORKSPACE_TAB_DRAG_MIME, wsId);
                        } catch {
                            // Ignore restricted dataTransfer
                        }
                    }
                });

                item.addEventListener('dragend', () => {
                    state.draggingWorkspaceId = null;
                    clearWorkspaceTabDragCues();
                });

                item.addEventListener('dragover', (ev: DragEvent) => {
                    const types = Array.from(ev.dataTransfer?.types || []);
                    const isWsDrag = state.draggingWorkspaceId !== null || types.includes(TERM_WORKSPACE_TAB_DRAG_MIME);
                    if (!isWsDrag || state.draggingWorkspaceId === wsId) return;
                    ev.preventDefault();
                    if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
                    const rect = item!.getBoundingClientRect();
                    const placeAfter = ev.clientX > rect.left + rect.width / 2;
                    item!.dataset.dragOver = placeAfter ? 'after' : 'before';
                });

                item.addEventListener('dragleave', (ev: DragEvent) => {
                    if (!item!.contains(ev.relatedTarget as Node | null)) {
                        delete item!.dataset.dragOver;
                    }
                });

                item.addEventListener('drop', (ev: DragEvent) => {
                    const dt = ev.dataTransfer;
                    const types = Array.from(dt?.types || []);
                    const hasMime = types.includes(TERM_WORKSPACE_TAB_DRAG_MIME);
                    if (state.draggingWorkspaceId === null && !hasMime) return;
                    ev.preventDefault();
                    let sourceId = state.draggingWorkspaceId;
                    if (!sourceId && dt) {
                        sourceId = dt.getData(TERM_WORKSPACE_TAB_DRAG_MIME).trim() || null;
                    }
                    const rect = item!.getBoundingClientRect();
                    const placeAfter = ev.clientX > rect.left + rect.width / 2;
                    state.draggingWorkspaceId = null;
                    clearWorkspaceTabDragCues();
                    if (sourceId && sourceId !== wsId) {
                        actions.reorderWorkspaces(sourceId, wsId, placeAfter);
                    }
                });

                item.append(mainBtn, closeTabBtn);
            }

            item.dataset.active = String(isActive);
            item.dataset.multipane = String(isWsMulti);
            item.dataset.status = statusAttr;
            item.dataset.agentState = bestAgentState;
            if (hasDisconnectedHost) {
                item.dataset.hostDisconnected = 'true';
            } else {
                delete item.dataset.hostDisconnected;
            }
            if (focusedEntry) {
                item.dataset.sessionId = focusedEntry.sid;
                item.dataset.hostId = focusedEntry.tab.hostId;
            } else {
                delete item.dataset.sessionId;
                delete item.dataset.hostId;
            }

            const mainBtn = item.querySelector<HTMLButtonElement>('.term-tab-main');
            const dotSpan = item.querySelector<HTMLSpanElement>('.term-tab-dot');
            const hostBadgeSpan = item.querySelector<HTMLSpanElement>('.term-tab-host-badge');
            const titleSpan = item.querySelector<HTMLSpanElement>('.term-tab-title');
            const splitBadge = item.querySelector<HTMLSpanElement>('.term-tab-split-badge');
            const tabStatePill = item.querySelector<HTMLSpanElement>('.term-tab-state');
            const closeTabBtn = item.querySelector<HTMLButtonElement>('.term-tab-close');

            if (dotSpan) {
                dotSpan.title = occupied.length > 0 ? agentStateLabel(bestAgentState) : '';
            }
            if (hostBadgeSpan) {
                if (hostBadgeText) {
                    hostBadgeSpan.hidden = false;
                    hostBadgeSpan.dataset.hostKind = hostBadgeKind;
                    if (hostBadgeSpan.textContent !== hostBadgeText) {
                        hostBadgeSpan.textContent = hostBadgeText;
                    }
                    if (hostBadgeSpan.title !== hostBadgeTitle) {
                        hostBadgeSpan.title = hostBadgeTitle;
                    }
                } else {
                    hostBadgeSpan.hidden = true;
                    hostBadgeSpan.title = '';
                    delete hostBadgeSpan.dataset.hostKind;
                }
            }
            if (splitBadge) {
                if (isWsMulti) {
                    const badgeText = `${wsSlotCount} 栏`;
                    splitBadge.hidden = false;
                    if (splitBadge.textContent !== badgeText) splitBadge.textContent = badgeText;
                } else {
                    splitBadge.hidden = true;
                }
            }
            if (tabStatePill) {
                if (pillState) {
                    const label = agentStateLabel(pillState);
                    tabStatePill.hidden = false;
                    tabStatePill.dataset.agentState = pillState;
                    if (tabStatePill.textContent !== label) tabStatePill.textContent = label;
                } else {
                    tabStatePill.hidden = true;
                    delete tabStatePill.dataset.agentState;
                }
            }
            if (mainBtn) {
                mainBtn.setAttribute('aria-selected', String(isActive));
                mainBtn.tabIndex = isActive ? 0 : -1;
                if (mainBtn.title !== tooltip) mainBtn.title = tooltip;
            }
            if (titleSpan && titleSpan.dataset.titleKey !== tabTitle.key) {
                titleSpan.dataset.titleKey = tabTitle.key;
                if (tabTitle.kind === 'pair') {
                    titleSpan.dataset.titleSource = 'pair';
                    const leftEl = document.createElement('span');
                    leftEl.className = 'term-tab-pair-item';
                    leftEl.textContent = tabTitle.left;
                    const sepEl = document.createElement('span');
                    sepEl.className = 'term-tab-pair-sep';
                    sepEl.textContent = ' / ';
                    const rightEl = document.createElement('span');
                    rightEl.className = 'term-tab-pair-item';
                    rightEl.textContent = tabTitle.right;
                    titleSpan.replaceChildren(leftEl, sepEl, rightEl);
                } else {
                    titleSpan.dataset.titleSource = tabTitle.source;
                    const primaryEl = document.createElement('span');
                    primaryEl.className = 'term-tab-tool';
                    primaryEl.textContent = tabTitle.primary;
                    const children: Node[] = [primaryEl];
                    if (tabTitle.secondary) {
                        const secEl = document.createElement('span');
                        secEl.className = 'term-tab-dir';
                        secEl.textContent = tabTitle.secondary;
                        children.push(secEl);
                    }
                    if (tabTitle.ordinal) {
                        const ordEl = document.createElement('span');
                        ordEl.className = 'term-title-ordinal';
                        ordEl.textContent = tabTitle.ordinal;
                        children.push(ordEl);
                    }
                    titleSpan.replaceChildren(...children);
                }
            }
            if (closeTabBtn) {
                const closeTitle = isWsMulti ? '关闭工作区' : '关闭会话';
                const closeLabel = isWsMulti
                    ? `关闭工作区（${wsSlotCount} 栏）`
                    : `关闭 ${tabTitle.plain}`;
                if (closeTabBtn.title !== closeTitle) closeTabBtn.title = closeTitle;
                if (closeTabBtn.getAttribute('aria-label') !== closeLabel) {
                    closeTabBtn.setAttribute('aria-label', closeLabel);
                }
            }

            const expectedNext: Element | null = prevNode
                ? prevNode.nextElementSibling
                : tabListEl.firstElementChild;
            if (item !== expectedNext) {
                tabListEl.insertBefore(item, expectedNext || null);
            }
            prevNode = item;
        }
        updateTabListOverflow();
        scheduleTabListOverflowSync();
    }

    function renderInfoBar(): void {
        if (actions.isMultiPane()) return;
        const tab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        if (!tab) return;
        const s = tab.session;

        // Single-pane mode already renders the status pill on `.term-tab` right above `#term-infobar`;
        // keep `#term-info-state-pill` hidden so `[已完成]` / `[待确认]` never duplicates.
        if (dom.infoStatePillEl) {
            dom.infoStatePillEl.hidden = true;
            dom.infoStatePillEl.textContent = '';
            delete dom.infoStatePillEl.dataset.agentState;
        }
        if (dom.infoBarEl) {
            if (tab.hostDisconnected) {
                dom.infoBarEl.dataset.hostDisconnected = 'true';
            } else {
                delete dom.infoBarEl.dataset.hostDisconnected;
            }
        }
        if (dom.infoHostBadgeEl) {
            const showBadge = actions.shouldShowHostBadge(tab.hostId);
            const hostGroupEl = dom.infoHostGroupEl
                || (dom.infoHostBadgeEl.parentElement?.classList.contains('term-info-host-group')
                    ? dom.infoHostBadgeEl.parentElement
                    : null);
            if (showBadge) {
                const label = actions.getCompactHostLabel(tab.hostId);
                const badgeTitle = actions.getHostBadgeTitle(tab.hostId);
                if (hostGroupEl) hostGroupEl.hidden = false;
                dom.infoHostBadgeEl.hidden = false;
                dom.infoHostBadgeEl.dataset.hostKind = tab.hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
                dom.infoHostBadgeEl.dataset.hostId = tab.hostId;
                if (tab.hostDisconnected) {
                    dom.infoHostBadgeEl.dataset.hostDisconnected = 'true';
                } else {
                    delete dom.infoHostBadgeEl.dataset.hostDisconnected;
                }
                if (dom.infoHostBadgeEl.textContent !== label) {
                    dom.infoHostBadgeEl.textContent = label;
                }
                if (dom.infoHostBadgeEl.title !== badgeTitle) {
                    dom.infoHostBadgeEl.title = badgeTitle;
                }
            } else {
                if (hostGroupEl) hostGroupEl.hidden = true;
                dom.infoHostBadgeEl.hidden = true;
                dom.infoHostBadgeEl.title = '';
                delete dom.infoHostBadgeEl.dataset.hostKind;
                delete dom.infoHostBadgeEl.dataset.hostId;
                delete dom.infoHostBadgeEl.dataset.hostDisconnected;
            }
        }
        if (dom.infoCwdEl) {
            dom.infoCwdEl.textContent = s.cwd || '—';
            dom.infoCwdEl.title = s.cwd || '';
        }
        if (dom.infoProxyBadgeEl) {
            const badge = formatProxyBadge(s, false, { isRemoteHost: tab.hostId !== LOCAL_HOST_ID });
            dom.infoProxyBadgeEl.textContent = badge.text;
            dom.infoProxyBadgeEl.dataset.mode = badge.mode;
            dom.infoProxyBadgeEl.title = badge.title;
            dom.infoProxyBadgeEl.disabled = state.remoteMode;
        }
    }

    function renderLayoutMenuState(): void {
        const def = actions.currentPresetDef();
        if (dom.layoutBtn) {
            if (dom.layoutBtn.dataset.preset !== def.id) {
                dom.layoutBtn.dataset.preset = def.id;
                dom.layoutBtn.innerHTML = presetGridSvg(def.cols, def.rows);
            }
            dom.layoutBtn.dataset.active = String(def.cols * def.rows > 1);
            dom.layoutBtn.title = `分屏布局（当前：${def.label}）`;
            dom.layoutBtn.setAttribute('aria-label', `分屏布局，当前为${def.label}`);
        }
        for (const [id, btn] of state.layoutOptionButtons.entries()) {
            const selected = id === state.layoutPreset;
            btn.setAttribute('aria-checked', String(selected));
            btn.dataset.selected = String(selected);
        }
        if (state.layoutResetBtn) {
            state.layoutResetBtn.disabled = !actions.hasCustomWeights();
        }
        const nativeSupported = actions.isNativeTerminalSupported();
        const activeRenderer = actions.getNativeRendererPreference();
        if (state.rendererMenuSepEl) state.rendererMenuSepEl.hidden = !nativeSupported;
        if (state.rendererMenuHeadingEl) state.rendererMenuHeadingEl.hidden = !nativeSupported;
        for (const [mode, btn] of state.rendererOptionButtons.entries()) {
            btn.hidden = !nativeSupported;
            const selected = mode === activeRenderer;
            btn.setAttribute('aria-checked', String(selected));
            btn.dataset.selected = String(selected);
        }
        if (state.fpsHudMenuBtn) {
            const fpsEnabled = actions.isTerminalFpsHudEnabled?.() ?? false;
            state.fpsHudMenuBtn.setAttribute('aria-checked', String(fpsEnabled));
            state.fpsHudMenuBtn.dataset.active = String(fpsEnabled);
            state.fpsHudMenuBtn.dataset.selected = String(fpsEnabled);
        }
    }

    function buildLayoutMenu(): void {
        if (!dom.layoutMenuEl) return;
        state.layoutOptionButtons.clear();
        state.rendererOptionButtons.clear();
        const frag = document.createDocumentFragment();

        for (const preset of LAYOUT_PRESETS) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'term-layout-option';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', 'false');
            item.dataset.layoutPreset = preset.id;
            item.innerHTML =
                `<span class="term-layout-option-icon" aria-hidden="true">${presetGridSvg(preset.cols, preset.rows)}</span>` +
                `<span class="term-layout-option-label">${preset.label}</span>` +
                `<span class="term-layout-option-dim">${preset.dimText}</span>` +
                `<span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
            item.addEventListener('click', () => {
                actions.switchLayoutPreset(preset.id);
            });
            state.layoutOptionButtons.set(preset.id, item);
            frag.append(item);
        }

        const sep = document.createElement('div');
        sep.className = 'term-layout-menu-sep';
        sep.setAttribute('role', 'separator');
        frag.append(sep);

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.id = 'term-layout-reset';
        resetBtn.className = 'term-layout-option term-layout-reset';
        resetBtn.setAttribute('role', 'menuitem');
        resetBtn.textContent = '重置比例';
        resetBtn.disabled = true;
        resetBtn.addEventListener('click', () => {
            actions.resetWeightsToEqual();
            closeLayoutMenu(false);
        });
        state.layoutResetBtn = resetBtn;
        frag.append(resetBtn);

        const rendererSep = document.createElement('div');
        rendererSep.id = 'term-renderer-menu-sep';
        rendererSep.className = 'term-layout-menu-sep';
        rendererSep.setAttribute('role', 'separator');
        rendererSep.hidden = true;
        state.rendererMenuSepEl = rendererSep;
        frag.append(rendererSep);

        const rendererHeading = document.createElement('div');
        rendererHeading.id = 'term-renderer-menu-heading';
        rendererHeading.className = 'term-layout-menu-heading';
        rendererHeading.textContent = '终端渲染引擎';
        rendererHeading.hidden = true;
        state.rendererMenuHeadingEl = rendererHeading;
        frag.append(rendererHeading);

        const rendererChoices: ReadonlyArray<{ id: 'native' | 'web'; label: string }> = [
            { id: 'native', label: '原生高性能（推荐）' },
            { id: 'web', label: '网页兼容模式' },
        ];
        for (const choice of rendererChoices) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = `term-renderer-opt-${choice.id}`;
            btn.className = 'term-layout-option term-renderer-option';
            btn.setAttribute('role', 'menuitemradio');
            btn.setAttribute('aria-checked', 'false');
            btn.dataset.nativeRendererOption = choice.id;
            btn.hidden = true;
            btn.innerHTML =
                `<span class="term-layout-option-label">${choice.label}</span>` +
                `<span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
            btn.addEventListener('click', () => {
                actions.setNativeRendererPreference(choice.id, { notifyHost: true });
                closeLayoutMenu(false);
            });
            state.rendererOptionButtons.set(choice.id, btn);
            frag.append(btn);
        }

        const fpsSep = document.createElement('div');
        fpsSep.id = 'term-fps-hud-menu-sep';
        fpsSep.className = 'term-layout-menu-sep';
        fpsSep.setAttribute('role', 'separator');
        frag.append(fpsSep);

        const fpsBtn = document.createElement('button');
        fpsBtn.type = 'button';
        fpsBtn.id = 'term-fps-hud-toggle';
        fpsBtn.className = 'term-layout-option term-fps-hud-option';
        fpsBtn.setAttribute('role', 'menuitemcheckbox');
        fpsBtn.setAttribute('aria-checked', 'false');
        fpsBtn.dataset.active = 'false';
        fpsBtn.dataset.selected = 'false';
        const fpsShortcutHint = state.isMac ? '⌘⌥F' : 'Ctrl+Alt+F';
        fpsBtn.innerHTML =
            `<span class="term-layout-option-label">显示刷新帧率</span>` +
            `<span class="term-layout-option-dim">${fpsShortcutHint}</span>` +
            `<span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
        fpsBtn.addEventListener('click', () => {
            actions.toggleTerminalFpsHud?.({ notifyHost: true });
            closeLayoutMenu(false);
        });
        state.fpsHudMenuBtn = fpsBtn;
        frag.append(fpsBtn);

        dom.layoutMenuEl.replaceChildren(frag);
        renderLayoutMenuState();
    }

    function openLayoutMenu(): void {
        if (!dom.layoutMenuEl || !dom.layoutBtn) return;
        closeNewShellMenu(false);
        actions.closeProxyPopover?.(false);
        state.layoutMenuOpen = true;
        renderLayoutMenuState();
        dom.layoutMenuEl.hidden = false;
        dom.layoutBtn.setAttribute('aria-expanded', 'true');
        actions.scheduleNativeLayoutSync({ immediate: true });
    }

    function closeLayoutMenu(restoreFocus = false): void {
        if (!state.layoutMenuOpen) return;
        state.layoutMenuOpen = false;
        if (dom.layoutMenuEl) dom.layoutMenuEl.hidden = true;
        if (dom.layoutBtn) {
            dom.layoutBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus) dom.layoutBtn.focus();
        }
        actions.scheduleNativeLayoutSync({ immediate: true });
    }

    function renderNewShellMenu(): void {
        const multiHost = actions.isMultiHostAvailable();
        if (dom.newShellBtn) {
            if (multiHost) {
                dom.newShellBtn.setAttribute('aria-haspopup', 'menu');
                dom.newShellBtn.setAttribute('aria-expanded', String(state.newShellMenuOpen));
            } else {
                dom.newShellBtn.removeAttribute('aria-haspopup');
                dom.newShellBtn.setAttribute('aria-expanded', 'false');
            }
        }
        if (!multiHost && state.newShellMenuOpen) {
            closeNewShellMenu(false);
        }
        if (!dom.newShellMenuEl) return;
        if (!multiHost) {
            dom.newShellMenuEl.replaceChildren();
            dom.newShellMenuEl.hidden = true;
            return;
        }

        const frag = document.createDocumentFragment();
        const heading = document.createElement('div');
        heading.className = 'term-layout-menu-heading';
        heading.textContent = '新建终端';
        frag.append(heading);

        const hostsWrap = document.createElement('div');
        hostsWrap.className = 'term-new-shell-menu-hosts';
        for (const host of state.hosts) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'term-layout-option term-new-shell-option';
            btn.setAttribute('role', 'menuitem');
            btn.dataset.hostId = host.id;
            btn.dataset.hostKind = host.kind;
            btn.dataset.connected = String(host.connected);
            btn.dataset.connecting = String(Boolean(host.connecting));
            btn.disabled = state.remoteMode || state.restoringSnapshot || Boolean(host.connecting);

            const dot = document.createElement('span');
            dot.className = 'term-host-picker-dot term-new-shell-dot';
            dot.dataset.tone = host.connecting
                ? 'connecting'
                : host.connected
                    ? 'online'
                    : 'idle';
            dot.setAttribute('aria-hidden', 'true');

            const label = document.createElement('span');
            label.className = 'term-layout-option-label term-new-shell-option-label';
            label.textContent = actions.getCompactHostLabel(host.id);

            const status = document.createElement('span');
            status.className = 'term-layout-option-dim term-new-shell-option-status';
            if (host.kind === 'ssh') {
                status.textContent = host.connecting
                    ? '连接中'
                    : host.connected
                        ? '已连接'
                        : '未连接';
                status.dataset.tone = host.connecting
                    ? 'connecting'
                    : host.connected
                        ? 'online'
                        : 'idle';
            }

            btn.title = host.kind === 'local'
                ? '在本机新建终端'
                : host.connected
                    ? `在 ${host.label}（${host.sshTarget || host.id}）新建终端`
                    : `连接并在 ${host.label}（${host.sshTarget || host.id}）新建终端`;

            btn.append(dot, label);
            if (status.textContent) btn.append(status);

            btn.addEventListener('click', ev => {
                ev.stopPropagation();
                closeNewShellMenu(false);
                actions.setSelectedTargetHostId(host.id);
                void actions.createShellSession(undefined, { newWorkspace: true, hostId: host.id });
            });
            hostsWrap.append(btn);
        }
        frag.append(hostsWrap);

        const sep = document.createElement('div');
        sep.className = 'term-layout-menu-sep';
        sep.setAttribute('role', 'separator');
        frag.append(sep);

        const qlBtn = document.createElement('button');
        qlBtn.type = 'button';
        qlBtn.className = 'term-layout-option term-new-shell-ql-action';
        qlBtn.setAttribute('role', 'menuitem');
        qlBtn.dataset.action = 'quick-launch';
        qlBtn.disabled = state.remoteMode || state.restoringSnapshot;
        qlBtn.innerHTML =
            `<span class="term-layout-option-icon" aria-hidden="true">${SLOT_ICONS.play}</span>` +
            `<span class="term-layout-option-label">启动 AI 工具…</span>`;
        qlBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            closeNewShellMenu(false);
            actions.openQuickLaunch(null, dom.newShellBtn, { newWorkspace: true });
        });
        frag.append(qlBtn);

        dom.newShellMenuEl.replaceChildren(frag);
        if (state.newShellMenuOpen && !dom.newShellMenuEl.hidden) {
            actions.scheduleNativeLayoutSync({ immediate: true });
        }
    }

    function openNewShellMenu(): void {
        if (!dom.newShellMenuEl || !dom.newShellBtn || !actions.isMultiHostAvailable()) return;
        closeLayoutMenu(false);
        actions.closeProxyPopover?.(false);
        state.newShellMenuOpen = true;
        renderNewShellMenu();
        dom.newShellMenuEl.hidden = false;
        dom.newShellBtn.setAttribute('aria-expanded', 'true');
        actions.scheduleNativeLayoutSync({ immediate: true });
    }

    function closeNewShellMenu(restoreFocus = false): void {
        if (!state.newShellMenuOpen) return;
        state.newShellMenuOpen = false;
        if (dom.newShellMenuEl) dom.newShellMenuEl.hidden = true;
        if (dom.newShellBtn) {
            dom.newShellBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus) dom.newShellBtn.focus();
        }
        actions.scheduleNativeLayoutSync({ immediate: true });
    }

    dom.layoutBtn?.addEventListener('click', ev => {
        ev.stopPropagation();
        if (state.layoutMenuOpen) closeLayoutMenu(false);
        else openLayoutMenu();
    });

    dom.zoomRestoreBtn?.addEventListener('click', () => {
        actions.setZoomedSlot(null);
    });

    actions.scrollActiveTabIntoView = scrollActiveTabIntoView;
    actions.selectSession = selectSession;
    actions.renderEmptyState = renderEmptyState;
    actions.renderTabBar = renderTabBar;
    actions.renderInfoBar = renderInfoBar;
    actions.buildLayoutMenu = buildLayoutMenu;
    actions.renderLayoutMenuState = renderLayoutMenuState;
    actions.openLayoutMenu = openLayoutMenu;
    actions.closeLayoutMenu = closeLayoutMenu;
    actions.renderNewShellMenu = renderNewShellMenu;
    actions.openNewShellMenu = openNewShellMenu;
    actions.closeNewShellMenu = closeNewShellMenu;
}
