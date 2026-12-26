import { formatShortcutBinding } from '../shortcuts';
import { LOCAL_HOST_ID } from './hosts';
import {
    SLOT_ICONS,
    TERM_SLOT_DRAG_MIME,
    type SlotNode,
    type TabEntry,
    type TerminalContext,
} from './types';
import {
    agentStateLabel,
    agentStatePillText,
    clampNumber,
    effectiveAgentState,
    formatProxyBadge,
} from './utils';

export function createSlotNode(ctx: TerminalContext, index: number, col: number, row: number): SlotNode {
    const { state, actions } = ctx;

    const slotEl = document.createElement('div');
    slotEl.className = 'term-slot';
    slotEl.dataset.slotIndex = String(index);
    slotEl.dataset.focused = 'false';
    slotEl.dataset.empty = 'true';

    const headEl = document.createElement('div');
    headEl.className = 'term-slot-head';
    headEl.draggable = true;

    const metaEl = document.createElement('div');
    metaEl.className = 'term-slot-meta';

    const dotEl = document.createElement('span');
    dotEl.className = 'term-slot-dot';
    dotEl.setAttribute('aria-hidden', 'true');

    const hostBadgeEl = document.createElement('span');
    hostBadgeEl.className = 'term-host-badge term-slot-host-badge';
    hostBadgeEl.hidden = true;

    const titleEl = document.createElement('span');
    titleEl.className = 'term-slot-title';

    const statePillEl = document.createElement('span');
    statePillEl.className = 'term-state-pill term-slot-state';
    statePillEl.hidden = true;

    const proxyEl = document.createElement('button');
    proxyEl.type = 'button';
    proxyEl.className = 'term-slot-proxy';
    proxyEl.setAttribute('aria-haspopup', 'dialog');
    proxyEl.setAttribute('aria-expanded', 'false');
    proxyEl.setAttribute('aria-controls', 'term-proxy-popover');
    proxyEl.hidden = true;

    metaEl.append(dotEl, hostBadgeEl, titleEl, statePillEl, proxyEl);

    const actionsEl = document.createElement('div');
    actionsEl.className = 'term-slot-actions';

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'quiet-button term-slot-btn term-slot-btn-collapse';
    collapseBtn.dataset.slotAction = 'collapse';
    collapseBtn.title = '折叠窗格';
    collapseBtn.setAttribute('aria-label', '折叠窗格');
    collapseBtn.innerHTML = SLOT_ICONS.collapse;

    const zoomBtn = document.createElement('button');
    zoomBtn.type = 'button';
    zoomBtn.className = 'quiet-button term-slot-btn';
    zoomBtn.dataset.slotAction = 'zoom';
    zoomBtn.setAttribute('aria-pressed', 'false');
    zoomBtn.title = '全屏此终端 (⌘⇧↩)';
    zoomBtn.setAttribute('aria-label', '全屏此终端');
    zoomBtn.innerHTML = SLOT_ICONS.expand;

    const restartBtnSlot = document.createElement('button');
    restartBtnSlot.type = 'button';
    restartBtnSlot.className = 'quiet-button term-slot-btn';
    restartBtnSlot.dataset.slotAction = 'restart';
    restartBtnSlot.title = '重启会话';
    restartBtnSlot.setAttribute('aria-label', '重启会话');
    restartBtnSlot.innerHTML = SLOT_ICONS.restart;

    const clearBtnSlot = document.createElement('button');
    clearBtnSlot.type = 'button';
    clearBtnSlot.className = 'quiet-button term-slot-btn';
    clearBtnSlot.dataset.slotAction = 'clear';
    clearBtnSlot.title = '清屏';
    clearBtnSlot.setAttribute('aria-label', '清屏');
    clearBtnSlot.innerHTML = SLOT_ICONS.clear;

    const closeBtnSlot = document.createElement('button');
    closeBtnSlot.type = 'button';
    closeBtnSlot.className = 'quiet-button term-slot-btn term-slot-btn-close';
    closeBtnSlot.dataset.slotAction = 'close';
    closeBtnSlot.title = '关闭会话 (⌘W)';
    closeBtnSlot.setAttribute('aria-label', '关闭会话');
    closeBtnSlot.innerHTML = SLOT_ICONS.close;

    actionsEl.append(collapseBtn, zoomBtn, restartBtnSlot, clearBtnSlot, closeBtnSlot);
    headEl.append(metaEl, actionsEl);

    const railBtn = document.createElement('button');
    railBtn.type = 'button';
    railBtn.className = 'term-slot-rail';
    railBtn.dataset.slotAction = 'expand-rail';
    railBtn.hidden = true;

    const railChevronEl = document.createElement('span');
    railChevronEl.className = 'term-slot-rail-chevron';
    railChevronEl.setAttribute('aria-hidden', 'true');
    railChevronEl.innerHTML = SLOT_ICONS.chevronRight;

    const railDotEl = document.createElement('span');
    railDotEl.className = 'term-slot-rail-dot';
    railDotEl.setAttribute('aria-hidden', 'true');

    const railTitleEl = document.createElement('span');
    railTitleEl.className = 'term-slot-rail-title';

    railBtn.append(railChevronEl, railDotEl, railTitleEl);

    const bodyEl = document.createElement('div');
    bodyEl.className = 'term-slot-body';

    const emptySlotEl = document.createElement('div');
    emptySlotEl.className = 'term-slot-empty';

    const emptyHint = document.createElement('p');
    emptyHint.className = 'term-slot-empty-label';
    emptyHint.textContent = '空闲窗格';

    const emptyHostPickerEl = document.createElement('div');
    emptyHostPickerEl.className = 'term-host-picker term-host-picker-compact term-slot-empty-host-picker';
    emptyHostPickerEl.setAttribute('role', 'group');
    emptyHostPickerEl.setAttribute('aria-label', '窗格新建终端主机');
    emptyHostPickerEl.hidden = true;

    const emptyActions = document.createElement('div');
    emptyActions.className = 'term-slot-empty-actions';

    const emptyNewBtn = document.createElement('button');
    emptyNewBtn.type = 'button';
    emptyNewBtn.className = 'quiet-button term-slot-empty-btn';
    emptyNewBtn.dataset.slotEmptyAction = 'new-shell';
    emptyNewBtn.innerHTML = `${SLOT_ICONS.plus}<span>新建空白终端</span>`;

    const emptyLauncherBtnSlot = document.createElement('button');
    emptyLauncherBtnSlot.type = 'button';
    emptyLauncherBtnSlot.className = 'quiet-button term-slot-empty-btn';
    emptyLauncherBtnSlot.dataset.slotEmptyAction = 'launcher';
    emptyLauncherBtnSlot.innerHTML = `${SLOT_ICONS.play}<span>启动 AI 工具</span>`;

    emptyActions.append(emptyLauncherBtnSlot, emptyNewBtn);

    const emptyAttachWrapEl = document.createElement('div');
    emptyAttachWrapEl.className = 'term-slot-attach-list';
    emptyAttachWrapEl.hidden = true;

    emptySlotEl.append(emptyHint, emptyHostPickerEl, emptyActions, emptyAttachWrapEl);
    bodyEl.append(emptySlotEl);

    slotEl.append(railBtn, headEl, bodyEl);

    const node: SlotNode = {
        index,
        col,
        row,
        slotEl,
        headEl,
        metaEl,
        actionsEl,
        dotEl,
        hostBadgeEl,
        titleEl,
        statePillEl,
        proxyEl,
        collapseBtn,
        zoomBtn,
        restartBtn: restartBtnSlot,
        clearBtn: clearBtnSlot,
        closeBtn: closeBtnSlot,
        railBtn,
        railChevronEl,
        railDotEl,
        railTitleEl,
        bodyEl,
        emptyEl: emptySlotEl,
        emptyHostPickerEl,
        emptyNewBtn,
        emptyLauncherBtn: emptyLauncherBtnSlot,
        emptyAttachWrapEl,
        mountedSessionId: null,
    };

    // Focus handling (always read live node.index so incremental slot promotion stays consistent)
    slotEl.addEventListener('pointerdown', ev => {
        if (!actions.isMultiPane() || state.collapsedSlots.has(node.index)) return;
        const target = ev.target instanceof Element ? ev.target : null;
        const isInteractive = Boolean(target?.closest('button, a, input, select, textarea, [role="button"]'));
        const isTitleOrRename = Boolean(target?.closest('.term-slot-title, .term-inline-rename'));
        const targetInXterm = Boolean(target?.closest('.xterm'));
        const sid = state.slotSessionIds[node.index] ?? null;
        if (!targetInXterm || node.index !== state.focusedSlotIndex || state.activeSessionId !== sid) {
            actions.focusSlot(node.index, !isInteractive && !isTitleOrRename && !targetInXterm);
        }
        if (!isInteractive && sid) {
            actions.acknowledgeSession(sid);
        }
    });

    // Double-click slot title opens safe inline rename (without triggering Zoom!)
    titleEl.addEventListener('dblclick', ev => {
        const sid = state.slotSessionIds[node.index];
        if (!sid || !state.tabs.has(sid)) return;
        ev.stopPropagation();
        ev.preventDefault();
        const resolved = actions.resolveSessionDisplayTitle(sid);
        actions.beginInlineRename({
            hiddenTargetEl: titleEl,
            draggableAncestorEl: headEl,
            mountParentEl: metaEl,
            insertBeforeEl: titleEl.nextSibling,
            targetSessionId: sid,
            slotIndex: node.index,
            initialValue: actions.getSessionCustomName(sid) ?? '',
            placeholder: resolved.primary,
            ariaLabel: '重命名会话',
            onCommit: nextName => {
                actions.setSessionCustomName(sid, nextName);
            },
        });
    });

    // Double-click empty slot header area toggles zoom
    headEl.addEventListener('dblclick', ev => {
        if (
            ev.target instanceof Element
            && ev.target.closest('button, a, input, select, .term-slot-title, .term-inline-rename')
        ) {
            return;
        }
        ev.preventDefault();
        actions.toggleZoomForSlot(node.index);
    });

    // Slot header actions
    proxyEl.addEventListener('click', ev => {
        ev.stopPropagation();
        const sid = state.slotSessionIds[node.index];
        if (sid) actions.openProxyPopover(sid, proxyEl);
    });

    collapseBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        actions.collapseSlot(node.index);
    });

    railBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        actions.expandSlot(node.index, true);
    });

    zoomBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        actions.toggleZoomForSlot(node.index);
    });

    restartBtnSlot.addEventListener('click', ev => {
        ev.stopPropagation();
        const sid = state.slotSessionIds[node.index];
        if (sid) void actions.restartSession(sid, restartBtnSlot);
    });

    clearBtnSlot.addEventListener('click', ev => {
        ev.stopPropagation();
        const sid = state.slotSessionIds[node.index];
        if (!sid) return;
        actions.focusSlot(node.index, true);
        if (actions.isNativeRendererActive()) {
            actions.sendNativeTerminalAction({
                slotId: `slot-${node.index}`,
                sessionId: sid,
                action: 'clear',
            });
            actions.focusNativeSlot(node.index);
            return;
        }
        const tab = state.tabs.get(sid);
        tab?.term?.clear();
        actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
        actions.focusTerminalEntry(tab);
    });

    closeBtnSlot.addEventListener('click', ev => {
        ev.stopPropagation();
        const sid = state.slotSessionIds[node.index];
        if (sid) {
            void actions.closeSession(sid);
        } else {
            actions.collapseEmptySlot(node.index);
        }
    });

    // Empty slot actions
    emptyNewBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        actions.focusSlot(node.index, false);
        void actions.createShellSession(node.index);
    });

    emptyLauncherBtnSlot.addEventListener('click', ev => {
        ev.stopPropagation();
        actions.focusSlot(node.index, false);
        actions.openQuickLaunch(node.index, emptyLauncherBtnSlot);
    });

    // Drag-and-drop swap between slots
    headEl.addEventListener('dragstart', ev => {
        if (ev.target instanceof Element && ev.target.closest('button, a, input, select')) {
            ev.preventDefault();
            return;
        }
        state.draggingSlotIndex = node.index;
        slotEl.dataset.dragging = 'true';
        if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try {
                ev.dataTransfer.setData(TERM_SLOT_DRAG_MIME, String(node.index));
            } catch {
                // Ignore restricted dataTransfer
            }
        }
    });

    headEl.addEventListener('dragend', () => {
        state.draggingSlotIndex = null;
        for (const other of state.slotNodes) {
            delete other.slotEl.dataset.dragging;
            delete other.slotEl.dataset.dragOver;
        }
    });

    slotEl.addEventListener('dragover', ev => {
        const types = Array.from(ev.dataTransfer?.types || []);
        const isSlotDrag = state.draggingSlotIndex !== null || types.includes(TERM_SLOT_DRAG_MIME);
        if (!isSlotDrag || state.draggingSlotIndex === node.index) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
        slotEl.dataset.dragOver = 'true';
    });

    slotEl.addEventListener('dragleave', ev => {
        if (!slotEl.contains(ev.relatedTarget as Node | null)) {
            delete slotEl.dataset.dragOver;
        }
    });

    slotEl.addEventListener('drop', ev => {
        const dt = ev.dataTransfer;
        const types = Array.from(dt?.types || []);
        const hasSlotMime = types.includes(TERM_SLOT_DRAG_MIME);
        if (state.draggingSlotIndex === null && !hasSlotMime) {
            return;
        }
        ev.preventDefault();
        let sourceIdx = state.draggingSlotIndex;
        if (sourceIdx === null && dt) {
            const raw = dt.getData(TERM_SLOT_DRAG_MIME).trim();
            if (/^\d+$/.test(raw)) {
                sourceIdx = Number.parseInt(raw, 10);
            }
        }
        state.draggingSlotIndex = null;
        for (const other of state.slotNodes) {
            delete other.slotEl.dataset.dragging;
            delete other.slotEl.dataset.dragOver;
        }
        if (sourceIdx !== null && sourceIdx !== node.index && sourceIdx >= 0 && sourceIdx < state.slotSessionIds.length) {
            actions.swapSlots(sourceIdx, node.index);
        }
    });

    return node;
}

export function renderEmptySlotAttachOptions(
    ctx: TerminalContext,
    node: SlotNode,
    unassigned: readonly string[]
): void {
    const { state, actions } = ctx;
    if (unassigned.length === 0) {
        node.emptyAttachWrapEl.hidden = true;
        node.emptyAttachWrapEl.dataset.sig = '';
        node.emptyAttachWrapEl.replaceChildren();
        return;
    }
    const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
    const sig = unassigned
        .map(id => {
            const t = state.tabs.get(id);
            const resolved = actions.resolveSessionDisplayTitle(id, duplicateOrdinals);
            return `${id}:${t?.hostId || ''}:${t ? actions.getHostLabel(t.hostId) : ''}:${resolved.primary}:${resolved.secondary}:${resolved.ordinal}`;
        })
        .join('|');
    if (node.emptyAttachWrapEl.dataset.sig === sig && !node.emptyAttachWrapEl.hidden) {
        return;
    }
    node.emptyAttachWrapEl.dataset.sig = sig;
    node.emptyAttachWrapEl.hidden = false;

    const frag = document.createDocumentFragment();
    const attachLabel = document.createElement('span');
    attachLabel.className = 'term-slot-attach-label';
    attachLabel.textContent = '移入已有会话';
    frag.append(attachLabel);
    const quickIds = unassigned.slice(0, 3);
    for (const sid of quickIds) {
        const t = state.tabs.get(sid);
        if (!t) continue;
        const resolved = actions.resolveSessionDisplayTitle(sid, duplicateOrdinals);
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'quiet-button term-slot-attach-pill';
        pill.dataset.slotAttachSession = sid;
        const showHost = actions.shouldShowHostBadge(t.hostId);
        const fullHostLabel = showHost ? actions.getHostLabel(t.hostId) : '';
        const compactHostLabel = showHost ? actions.getCompactHostLabel(t.hostId) : '';
        pill.title = `移入此窗格：${fullHostLabel ? `[${fullHostLabel}] ` : ''}${resolved.fullText}`;
        if (showHost) {
            const hostBadge = document.createElement('span');
            hostBadge.className = 'term-host-badge term-slot-attach-host';
            hostBadge.dataset.hostKind = t.hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
            hostBadge.textContent = compactHostLabel;
            hostBadge.title = actions.getHostBadgeTitle(t.hostId);
            pill.append(hostBadge);
        }
        const toolSpan = document.createElement('span');
        toolSpan.className = 'term-slot-attach-tool';
        toolSpan.textContent = resolved.primary;
        pill.append(toolSpan);
        if (resolved.secondary) {
            const dirSpan = document.createElement('span');
            dirSpan.className = 'term-slot-attach-dir';
            dirSpan.textContent = resolved.secondary;
            pill.append(dirSpan);
        }
        if (resolved.ordinal) {
            const ordSpan = document.createElement('span');
            ordSpan.className = 'term-title-ordinal';
            ordSpan.textContent = resolved.ordinal;
            pill.append(ordSpan);
        }
        pill.addEventListener('click', ev => {
            ev.stopPropagation();
            actions.assignSessionToSlot(node.index, sid, true);
        });
        frag.append(pill);
    }

    if (unassigned.length > 3) {
        const select = document.createElement('select');
        select.className = 'term-slot-attach-select';
        select.setAttribute('aria-label', '移入已有会话到此窗格');
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = `移入其他会话 (${unassigned.length})`;
        select.append(placeholder);
        for (const sid of unassigned) {
            const t = state.tabs.get(sid);
            if (!t) continue;
            const resolved = actions.resolveSessionDisplayTitle(sid, duplicateOrdinals);
            const opt = document.createElement('option');
            opt.value = sid;
            const hostPrefix = actions.shouldShowHostBadge(t.hostId)
                ? `[${actions.getHostLabel(t.hostId)}] `
                : '';
            opt.textContent = `${hostPrefix}${resolved.fullText}`;
            select.append(opt);
        }
        select.addEventListener('change', () => {
            const picked = select.value;
            select.value = '';
            if (picked && state.tabs.has(picked)) {
                actions.assignSessionToSlot(node.index, picked, true);
            }
        });
        frag.append(select);
    }

    node.emptyAttachWrapEl.replaceChildren(frag);
}

export function renderSlotHeaders(ctx: TerminalContext): void {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) return;
    const activeRename = actions.getActiveInlineRenameTarget?.();
    if (activeRename && activeRename.slotIndex !== undefined) {
        const renamedSlotSid = state.slotSessionIds[activeRename.slotIndex] ?? null;
        if (!renamedSlotSid || renamedSlotSid !== activeRename.targetSessionId) {
            actions.cancelInlineRename(false);
        }
    }
    const unassigned = actions.unassignedSessionIds();
    const def = actions.currentPresetDef();
    const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();

    const distinctOccupiedHostIds = new Set<string>();
    for (const sid of state.slotSessionIds) {
        if (!sid) continue;
        const occupiedTab = state.tabs.get(sid);
        if (occupiedTab) distinctOccupiedHostIds.add(occupiedTab.hostId);
    }

    for (const node of state.slotNodes) {
        const sid = state.slotSessionIds[node.index] ?? null;
        const tab = sid ? state.tabs.get(sid) : null;
        const isFocused = node.index === state.focusedSlotIndex;
        const isZoomed = state.zoomedSlotIndex === node.index;
        const isCollapsed = state.zoomedSlotIndex === null && state.collapsedSlots.has(node.index);
        const isVerticalRail = actions.isColumnCollapsed(node.col);
        node.slotEl.dataset.focused = String(isFocused);
        node.slotEl.dataset.empty = String(!tab);
        node.slotEl.dataset.zoomedSlot = String(isZoomed);
        node.slotEl.dataset.collapsed = String(isCollapsed);
        if (isCollapsed) {
            node.slotEl.dataset.collapseOrientation = isVerticalRail ? 'vertical' : 'horizontal';
        } else {
            delete node.slotEl.dataset.collapseOrientation;
        }
        node.railBtn.hidden = !isCollapsed;

        const canCollapse = actions.canCollapseSlot(node.index);
        node.collapseBtn.hidden = isZoomed || !canCollapse;
        node.collapseBtn.disabled = !canCollapse;

        node.zoomBtn.setAttribute('aria-pressed', String(isZoomed));
        const zoomShortcutText = formatShortcutBinding(state.shortcutsConfig.bindings.toggle_zoom, state.isMac);
        node.zoomBtn.title = isZoomed ? `还原分屏 (${zoomShortcutText})` : `全屏此终端 (${zoomShortcutText})`;
        node.zoomBtn.setAttribute('aria-label', isZoomed ? '还原分屏' : '全屏此终端');
        const desiredZoomIcon = isZoomed ? SLOT_ICONS.restore : SLOT_ICONS.expand;
        if (node.zoomBtn.dataset.iconState !== (isZoomed ? 'restore' : 'expand')) {
            node.zoomBtn.dataset.iconState = isZoomed ? 'restore' : 'expand';
            node.zoomBtn.innerHTML = desiredZoomIcon;
        }

        const desiredChevronKey = isVerticalRail
            ? (node.col === def.cols - 1 ? 'left' : 'right')
            : (node.row === def.rows - 1 ? 'up' : 'down');
        if (node.railChevronEl.dataset.dir !== desiredChevronKey) {
            node.railChevronEl.dataset.dir = desiredChevronKey;
            node.railChevronEl.innerHTML =
                desiredChevronKey === 'left'
                    ? SLOT_ICONS.chevronLeft
                    : desiredChevronKey === 'right'
                        ? SLOT_ICONS.chevronRight
                        : desiredChevronKey === 'up'
                            ? SLOT_ICONS.chevronUp
                            : SLOT_ICONS.chevronDown;
        }

        if (tab) {
            const s = tab.session;
            const agentState = effectiveAgentState(s);
            const isExited = agentState === 'exited';
            const statusAttr = isExited ? 'exited' : (tab.unread ? 'unread' : 'running');
            node.slotEl.dataset.status = statusAttr;
            node.slotEl.dataset.agentState = agentState;
            node.slotEl.dataset.hostId = tab.hostId;
            if (tab.hostDisconnected) {
                node.slotEl.dataset.hostDisconnected = 'true';
            } else {
                delete node.slotEl.dataset.hostDisconnected;
            }
            node.headEl.dataset.agentState = agentState;
            node.dotEl.title = tab.hostDisconnected
                ? `${actions.getHostLabel(tab.hostId)} 连接已断开`
                : agentStateLabel(agentState);

            const hostEligible = actions.shouldShowHostBadge(tab.hostId);
            const showSlotHostBadge =
                (distinctOccupiedHostIds.size > 1 && hostEligible) || Boolean(tab.hostDisconnected);
            const hostLabel = hostEligible || tab.hostDisconnected ? actions.getHostLabel(tab.hostId) : '';
            const compactHostLabel = showSlotHostBadge ? actions.getCompactHostLabel(tab.hostId) : '';
            const hostBadgeTitle = showSlotHostBadge ? actions.getHostBadgeTitle(tab.hostId) : '';
            if (showSlotHostBadge) {
                node.hostBadgeEl.hidden = false;
                node.hostBadgeEl.dataset.hostKind = tab.hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
                if (node.hostBadgeEl.textContent !== compactHostLabel) {
                    node.hostBadgeEl.textContent = compactHostLabel;
                }
                if (node.hostBadgeEl.title !== hostBadgeTitle) {
                    node.hostBadgeEl.title = hostBadgeTitle;
                }
            } else {
                node.hostBadgeEl.hidden = true;
                node.hostBadgeEl.title = '';
                delete node.hostBadgeEl.dataset.hostKind;
            }

            const resolved = actions.resolveSessionDisplayTitle(tab.id, duplicateOrdinals);
            const titleKey = `${resolved.source}\u0000${resolved.primary}\u0000${resolved.secondary}\u0000${resolved.ordinal}`;
            node.titleEl.dataset.titleSource = resolved.source;
            if (node.titleEl.dataset.titleKey !== titleKey) {
                node.titleEl.dataset.titleKey = titleKey;
                const primaryEl = document.createElement('span');
                primaryEl.className = 'term-slot-tool';
                primaryEl.textContent = resolved.primary;
                const children: Node[] = [primaryEl];
                if (resolved.secondary) {
                    const secEl = document.createElement('span');
                    secEl.className = 'term-slot-dir';
                    secEl.textContent = resolved.secondary;
                    children.push(secEl);
                }
                if (resolved.ordinal) {
                    const ordEl = document.createElement('span');
                    ordEl.className = 'term-title-ordinal';
                    ordEl.textContent = resolved.ordinal;
                    children.push(ordEl);
                }
                node.titleEl.replaceChildren(...children);
            }
            if (node.titleEl.title !== '双击重命名会话') {
                node.titleEl.title = '双击重命名会话';
            }

            // Hide `[运行中]` pill in split slot headers (dot communicates running/working calmly);
            // keep pills ONLY for attention-worthy states: blocked (待确认), done (已完成), exited (已退出).
            const pillText = agentState === 'working' ? '' : agentStatePillText(agentState);
            if (pillText) {
                node.statePillEl.hidden = false;
                node.statePillEl.dataset.agentState = agentState;
                if (node.statePillEl.textContent !== pillText) {
                    node.statePillEl.textContent = pillText;
                }
                node.statePillEl.title = s.last_line
                    ? `${agentStateLabel(agentState)}：${s.last_line}`
                    : agentStateLabel(agentState);
            } else {
                node.statePillEl.hidden = true;
                delete node.statePillEl.dataset.agentState;
            }

            const hostPrefix = hostLabel ? `[${hostLabel}] ` : '';
            const tooltipLines = [`${hostPrefix}${resolved.fullText} (${agentStateLabel(agentState)})`];
            if (s.cwd && !resolved.fullText.includes(s.cwd)) tooltipLines.push(s.cwd);
            if (s.last_line) tooltipLines.push(s.last_line);
            tooltipLines.push('双击标题可重命名会话');
            const tooltip = tooltipLines.join('\n');
            if (node.metaEl.title !== tooltip) node.metaEl.title = tooltip;

            const isRemoteHost = tab.hostId !== LOCAL_HOST_ID;
            const badge = formatProxyBadge(s, true, { isRemoteHost });
            node.proxyEl.hidden = false;
            node.proxyEl.dataset.mode = badge.mode;
            node.proxyEl.disabled = state.remoteMode;
            if (badge.mode === 'proxy') {
                if (node.proxyEl.parentElement !== node.metaEl) {
                    node.metaEl.append(node.proxyEl);
                }
                if (node.proxyEl.className !== 'term-slot-proxy') {
                    node.proxyEl.className = 'term-slot-proxy';
                }
                if (node.proxyEl.dataset.renderKind !== 'pill' || node.proxyEl.textContent !== badge.text) {
                    node.proxyEl.dataset.renderKind = 'pill';
                    node.proxyEl.textContent = badge.text;
                }
                if (node.proxyEl.title !== badge.title) node.proxyEl.title = badge.title;
                const ariaLabel = `网络模式：${badge.text}`;
                if (node.proxyEl.getAttribute('aria-label') !== ariaLabel) {
                    node.proxyEl.setAttribute('aria-label', ariaLabel);
                }
            } else {
                if (node.proxyEl.parentElement !== node.actionsEl) {
                    node.actionsEl.insertBefore(node.proxyEl, node.collapseBtn);
                }
                if (node.proxyEl.className !== 'quiet-button term-slot-btn term-slot-proxy') {
                    node.proxyEl.className = 'quiet-button term-slot-btn term-slot-proxy';
                }
                if (node.proxyEl.dataset.renderKind !== 'icon') {
                    node.proxyEl.dataset.renderKind = 'icon';
                    node.proxyEl.innerHTML = SLOT_ICONS.globe;
                }
                const directLabel = isRemoteHost ? '远端直连' : '本机直连';
                const directTitle = `${directLabel}（点击切换为固定出口）`;
                const directAria = `网络模式：${directLabel}`;
                if (node.proxyEl.title !== directTitle) node.proxyEl.title = directTitle;
                if (node.proxyEl.getAttribute('aria-label') !== directAria) {
                    node.proxyEl.setAttribute('aria-label', directAria);
                }
            }

            node.restartBtn.hidden = false;
            node.clearBtn.hidden = false;
            node.closeBtn.hidden = false;
            node.closeBtn.title = '关闭会话 (⌘W)';
            node.closeBtn.setAttribute('aria-label', '关闭会话');
            node.emptyEl.hidden = true;

            const railLabel = resolved.source === 'default'
                ? resolved.fullText
                : resolved.primary;
            if (node.railTitleEl.textContent !== railLabel) {
                node.railTitleEl.textContent = railLabel;
            }
            node.railBtn.title = `展开 ${hostPrefix}${railLabel}（${agentStateLabel(agentState)}）`;
            node.railBtn.setAttribute('aria-label', `展开窗格 ${railLabel}`);
        } else {
            node.slotEl.dataset.status = 'empty';
            delete node.slotEl.dataset.agentState;
            delete node.slotEl.dataset.hostId;
            delete node.slotEl.dataset.hostDisconnected;
            delete node.headEl.dataset.agentState;
            node.dotEl.title = '';
            node.hostBadgeEl.hidden = true;
            node.hostBadgeEl.title = '';
            delete node.hostBadgeEl.dataset.hostKind;
            node.statePillEl.hidden = true;
            delete node.statePillEl.dataset.agentState;
            delete node.titleEl.dataset.titleSource;
            node.titleEl.title = '';
            if (node.titleEl.dataset.titleKey !== '__empty__') {
                node.titleEl.dataset.titleKey = '__empty__';
                const emptyTitleEl = document.createElement('span');
                emptyTitleEl.className = 'term-slot-dir';
                emptyTitleEl.textContent = `窗格 ${node.index + 1}`;
                node.titleEl.replaceChildren(emptyTitleEl);
            }
            node.metaEl.title = `窗格 ${node.index + 1}`;
            node.proxyEl.hidden = true;
            node.restartBtn.hidden = true;
            node.clearBtn.hidden = true;
            node.closeBtn.hidden = false;
            node.closeBtn.title = '关闭空闲窗格 (⌘W)';
            node.closeBtn.setAttribute('aria-label', '关闭空闲窗格');
            node.emptyEl.hidden = false;
            node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell;
            node.emptyLauncherBtn.disabled = state.remoteMode;

            const emptyRailLabel = `窗格 ${node.index + 1}`;
            if (node.railTitleEl.textContent !== emptyRailLabel) {
                node.railTitleEl.textContent = emptyRailLabel;
            }
            node.railBtn.title = `展开 ${emptyRailLabel}`;
            node.railBtn.setAttribute('aria-label', `展开${emptyRailLabel}`);

            renderEmptySlotAttachOptions(ctx, node, unassigned);
        }
    }
    actions.renderHostPickers();
}

export function parkTabPane(ctx: TerminalContext, tab: TabEntry): void {
    const { dom, actions } = ctx;
    if (tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== dom.parkingEl) {
        const atBottom = actions.isTerminalAtBottom(tab.term, 2);
        tab.wasAtBottomBeforeGeometry = atBottom;
        if (atBottom) {
            tab.savedScrollTop = null;
        } else {
            const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            if (viewportEl) {
                tab.savedScrollTop = viewportEl.scrollTop;
            }
        }
    }
    if (tab.paneEl.parentElement !== dom.parkingEl) {
        dom.parkingEl.append(tab.paneEl);
    }
    tab.paneEl.hidden = true;
}

export function mountTabPaneIntoSlot(tab: TabEntry, bodyEl: HTMLElement): void {
    const wasHidden = tab.paneEl.hidden || tab.paneEl.parentElement !== bodyEl;
    // If reparenting an already-visible pane directly between slots (e.g. swapSlots or
    // assignSessionToSlot), capture its live scroll position before DOM reparenting resets scrollTop.
    if (
        tab.paneEl.isConnected
        && !tab.paneEl.hidden
        && tab.paneEl.parentElement !== null
        && tab.paneEl.parentElement !== bodyEl
    ) {
        const buf = tab.term?.buffer?.active;
        const atBottom = !buf || (buf.baseY - buf.viewportY) <= 2;
        tab.wasAtBottomBeforeGeometry = atBottom;
        if (atBottom) {
            tab.savedScrollTop = null;
        } else {
            const prevViewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            if (prevViewportEl) {
                tab.savedScrollTop = prevViewportEl.scrollTop;
            }
        }
    }
    if (tab.paneEl.parentElement !== bodyEl) {
        bodyEl.append(tab.paneEl);
    }
    tab.paneEl.hidden = false;
    if (wasHidden) {
        const core = (tab.term as unknown as {
            _core?: { viewport?: { syncScrollArea?: (immediate?: boolean) => void } };
        })?._core;
        core?.viewport?.syncScrollArea?.(true);
        const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
        const buf = tab.term?.buffer?.active;
        const termAtBottom = !buf || (buf.baseY - buf.viewportY) <= 2;
        const shouldBeAtBottom = tab.wasAtBottomBeforeGeometry
            || tab.pinBottomUntil > performance.now()
            || (tab.savedScrollTop === null && termAtBottom);
        if (shouldBeAtBottom) {
            tab.term?.scrollToBottom();
            if (viewportEl) {
                viewportEl.scrollTop = viewportEl.scrollHeight;
            }
        } else if (viewportEl && tab.savedScrollTop !== null) {
            viewportEl.scrollTop = tab.savedScrollTop;
        }
        core?.viewport?.syncScrollArea?.(true);
    }
}

export function collapseSlot(ctx: TerminalContext, slotIdx: number): void {
    const { state, actions } = ctx;
    if (!actions.canCollapseSlot(slotIdx)) return;
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    state.collapsedSlots.add(slotIdx);
    if (state.focusedSlotIndex === slotIdx) {
        const count = actions.slotCount();
        let nextFocus: number | null = null;
        for (let i = 0; i < count; i++) {
            if (!state.collapsedSlots.has(i) && state.slotSessionIds[i] && state.tabs.has(state.slotSessionIds[i]!)) {
                nextFocus = i;
                break;
            }
        }
        if (nextFocus === null) {
            for (let i = 0; i < count; i++) {
                if (!state.collapsedSlots.has(i)) {
                    nextFocus = i;
                    break;
                }
            }
        }
        if (nextFocus !== null) {
            state.focusedSlotIndex = nextFocus;
        }
    }
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.reconcileStageLayout();
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.emitBadgeUpdate();
    if (state.isPageVisible) {
        requestAnimationFrame(() => {
            actions.applyPostGeometryPinAndFit(true, false);
            if (state.activeSessionId) {
                actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
        });
    }
}

export function expandSlot(ctx: TerminalContext, slotIdx: number, focusTerm = true): void {
    const { state, actions } = ctx;
    if (!state.collapsedSlots.has(slotIdx)) return;
    actions.captureDisplayedBottomState(false);
    state.collapsedSlots.delete(slotIdx);
    state.focusedSlotIndex = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.reconcileStageLayout();
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.scrollActiveTabIntoView();
    actions.emitBadgeUpdate();
    actions.dismissAttentionToastIfDisplayed();
    if (state.isPageVisible) {
        requestAnimationFrame(() => {
            actions.applyPostGeometryPinAndFit(true, false);
            if (focusTerm && state.activeSessionId) {
                actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
        });
    }
}

export function focusSlot(ctx: TerminalContext, slotIdx: number, focusTerm = true): void {
    const { state, actions } = ctx;
    const count = actions.slotCount();
    if (slotIdx < 0 || slotIdx >= count) return;
    if (state.collapsedSlots.has(slotIdx)) {
        expandSlot(ctx, slotIdx, focusTerm);
        return;
    }
    state.focusedSlotIndex = slotIdx;
    const sid = state.slotSessionIds[slotIdx] ?? null;
    state.activeSessionId = sid && state.tabs.has(sid) ? sid : null;

    if (state.activeSessionId) {
        const tab = state.tabs.get(state.activeSessionId);
        if (tab && state.isPageVisible && tab.unread) {
            tab.unread = false;
        }
    }

    actions.syncActiveWorkspaceFromState();
    renderSlotHeaders(ctx);
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.scrollActiveTabIntoView();
    actions.emitBadgeUpdate();
    actions.dismissAttentionToastIfDisplayed();
    const focusedCwd = state.activeSessionId ? (state.tabs.get(state.activeSessionId)?.session.cwd ?? null) : null;
    state.previewController?.onFocusedSessionChanged(state.activeSessionId, focusedCwd);
    actions.scheduleNativeLayoutSync();

    if (focusTerm && state.activeSessionId && state.isPageVisible) {
        if (actions.isNativeRendererActive()) {
            actions.focusNativeSlot(slotIdx);
        } else {
            actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
    }
}

export function swapSlots(ctx: TerminalContext, indexA: number, indexB: number): void {
    const { state, actions } = ctx;
    if (indexA === indexB) return;
    if (indexA < 0 || indexB < 0 || indexA >= state.slotSessionIds.length || indexB >= state.slotSessionIds.length) {
        return;
    }
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    const temp = state.slotSessionIds[indexA];
    state.slotSessionIds[indexA] = state.slotSessionIds[indexB];
    state.slotSessionIds[indexB] = temp;

    if (state.focusedSlotIndex === indexA) state.focusedSlotIndex = indexB;
    else if (state.focusedSlotIndex === indexB) state.focusedSlotIndex = indexA;

    if (state.zoomedSlotIndex === indexA) state.zoomedSlotIndex = indexB;
    else if (state.zoomedSlotIndex === indexB) state.zoomedSlotIndex = indexA;

    const aCollapsed = state.collapsedSlots.has(indexA);
    const bCollapsed = state.collapsedSlots.has(indexB);
    if (aCollapsed !== bCollapsed) {
        if (bCollapsed) state.collapsedSlots.add(indexA);
        else state.collapsedSlots.delete(indexA);
        if (aCollapsed) state.collapsedSlots.add(indexB);
        else state.collapsedSlots.delete(indexB);
    }

    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.commitLayoutAndRefresh(true, true);
}

export function setZoomedSlot(ctx: TerminalContext, slotIdx: number | null): void {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) {
        state.zoomedSlotIndex = null;
        return;
    }
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    if (slotIdx === null) {
        state.zoomedSlotIndex = null;
    } else {
        state.collapsedSlots.clear();
        const clamped = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
        state.zoomedSlotIndex = clamped;
        state.focusedSlotIndex = clamped;
    }
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.commitLayoutAndRefresh(true, true);
}

export function toggleZoomForSlot(ctx: TerminalContext, slotIdx: number): void {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) return;
    if (state.zoomedSlotIndex === slotIdx) {
        setZoomedSlot(ctx, null);
    } else {
        setZoomedSlot(ctx, slotIdx);
    }
}
