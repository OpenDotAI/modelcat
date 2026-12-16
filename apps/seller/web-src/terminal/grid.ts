import { formatShortcutBinding, type PaneFocusDirection } from '../shortcuts';
import {
    LAYOUT_PRESET_MAP,
    MIN_COL_WEIGHT,
    MIN_PANE_HEIGHT_PX,
    MIN_PANE_WIDTH_PX,
    MIN_ROW_WEIGHT,
    SLOT_ICONS,
    TERM_SLOT_DRAG_MIME,
    type LayoutPresetId,
    type SlotNode,
    type SplitterNode,
    type TabEntry,
    type TerminalContext,
} from './types';
import {
    agentStateLabel,
    agentStatePillText,
    clampNumber,
    effectiveAgentState,
    equalWeights,
    formatProxyBadge,
    pathBasename,
    smallestPresetForSessionCount,
    toolBadgeText,
} from './utils';

export function registerGrid(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function applyGridTrackTemplates(): void {
        const def = actions.currentPresetDef();
        if (def.cols * def.rows <= 1) {
            dom.stageEl.style.gridTemplateColumns = 'minmax(0, 1fr)';
            dom.stageEl.style.gridTemplateRows = 'minmax(0, 1fr)';
            return;
        }
        if (state.zoomedSlotIndex !== null) {
            dom.stageEl.style.gridTemplateColumns = 'minmax(0, 1fr)';
            dom.stageEl.style.gridTemplateRows = 'minmax(0, 1fr)';
            return;
        }
        const colTracks: string[] = [];
        for (let c = 0; c < def.cols; c++) {
            if (actions.isColumnCollapsed(c)) {
                colTracks.push('34px');
            } else {
                const w = state.colWeights[c] ?? (1 / def.cols);
                colTracks.push(`minmax(0, ${(w * 100).toFixed(4)}fr)`);
            }
            if (c < def.cols - 1) colTracks.push('1px');
        }
        const rowTracks: string[] = [];
        for (let r = 0; r < def.rows; r++) {
            if (actions.isRowCollapsed(r)) {
                rowTracks.push('32px');
            } else {
                const h = state.rowWeights[r] ?? (1 / def.rows);
                rowTracks.push(`minmax(0, ${(h * 100).toFixed(4)}fr)`);
            }
            if (r < def.rows - 1) rowTracks.push('1px');
        }
        dom.stageEl.style.gridTemplateColumns = colTracks.join(' ');
        dom.stageEl.style.gridTemplateRows = rowTracks.join(' ');
    }

    function resetWeightsToEqual(): void {
        actions.captureDisplayedBottomState(false);
        const def = actions.currentPresetDef();
        state.colWeights = equalWeights(def.cols);
        state.rowWeights = equalWeights(def.rows);
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        applyGridTrackTemplates();
        actions.renderLayoutMenuState();
        if (state.isPageVisible) {
            requestAnimationFrame(() => actions.applyPostGeometryPinAndFit(true, false));
        }
    }

    function attachSplitterEvents(splitter: SplitterNode): void {
        splitter.el.addEventListener('dblclick', ev => {
            ev.preventDefault();
            ev.stopPropagation();
            resetWeightsToEqual();
        });

        splitter.el.addEventListener('pointerdown', ev => {
            if (ev.button !== 0 || state.zoomedSlotIndex !== null) return;
            if (
                (splitter.kind === 'col' || splitter.kind === 'corner')
                && (actions.isColumnCollapsed(splitter.colIndex) || actions.isColumnCollapsed(splitter.colIndex + 1))
            ) {
                return;
            }
            if (
                (splitter.kind === 'row' || splitter.kind === 'corner')
                && (actions.isRowCollapsed(splitter.rowIndex) || actions.isRowCollapsed(splitter.rowIndex + 1))
            ) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();

            const def = actions.currentPresetDef();
            const stageRect = dom.stageEl.getBoundingClientRect();
            const availW = Math.max(1, stageRect.width - Math.max(0, def.cols - 1));
            const availH = Math.max(1, stageRect.height - Math.max(0, def.rows - 1));
            const startX = ev.clientX;
            const startY = ev.clientY;
            const startCols = [...state.colWeights];
            const startRows = [...state.rowWeights];
            const pointerId = ev.pointerId;

            try {
                splitter.el.setPointerCapture(pointerId);
            } catch {
                // Synthetic tests may dispatch pointerdown without active pointer capture
            }

            actions.captureDisplayedBottomState(false);
            dom.stageEl.dataset.resizing = 'true';
            splitter.el.dataset.dragging = 'true';
            document.documentElement.dataset.termResizing = splitter.kind;

            let dragFinished = false;

            const onPointerMove = (moveEv: PointerEvent): void => {
                if (dragFinished) return;
                let changed = false;
                if (splitter.kind === 'col' || splitter.kind === 'corner') {
                    const idx = splitter.colIndex;
                    if (idx >= 0 && idx + 1 < startCols.length) {
                        const pairSum = startCols[idx] + startCols[idx + 1];
                        const minPxFrac = MIN_PANE_WIDTH_PX / availW;
                        const minAllowed = Math.min(pairSum * 0.45, Math.max(MIN_COL_WEIGHT, minPxFrac));
                        const deltaFrac = (moveEv.clientX - startX) / availW;
                        const nextA = clampNumber(startCols[idx] + deltaFrac, minAllowed, pairSum - minAllowed);
                        const nextB = pairSum - nextA;
                        state.colWeights[idx] = nextA;
                        state.colWeights[idx + 1] = nextB;
                        changed = true;
                    }
                }
                if (splitter.kind === 'row' || splitter.kind === 'corner') {
                    const idx = splitter.rowIndex;
                    if (idx >= 0 && idx + 1 < startRows.length) {
                        const pairSum = startRows[idx] + startRows[idx + 1];
                        const minPxFrac = MIN_PANE_HEIGHT_PX / availH;
                        const minAllowed = Math.min(pairSum * 0.45, Math.max(MIN_ROW_WEIGHT, minPxFrac));
                        const deltaFrac = (moveEv.clientY - startY) / availH;
                        const nextA = clampNumber(startRows[idx] + deltaFrac, minAllowed, pairSum - minAllowed);
                        const nextB = pairSum - nextA;
                        state.rowWeights[idx] = nextA;
                        state.rowWeights[idx + 1] = nextB;
                        changed = true;
                    }
                }
                if (changed) {
                    applyGridTrackTemplates();
                    for (const sid of actions.displayedSessionIds()) {
                        const tab = state.tabs.get(sid);
                        if (tab && !tab.disposed && tab.wasAtBottomBeforeGeometry) {
                            actions.pinTabToBottom(tab);
                        }
                    }
                }
            };

            const finishSplitterDrag = (): void => {
                if (dragFinished) return;
                dragFinished = true;
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', finishSplitterDrag);
                window.removeEventListener('pointercancel', finishSplitterDrag);
                window.removeEventListener('blur', finishSplitterDrag);
                splitter.el.removeEventListener('lostpointercapture', finishSplitterDrag);
                try {
                    if (splitter.el.hasPointerCapture?.(pointerId)) {
                        splitter.el.releasePointerCapture(pointerId);
                    }
                } catch {
                    // Ignore release failure
                }
                delete dom.stageEl.dataset.resizing;
                delete splitter.el.dataset.dragging;
                delete document.documentElement.dataset.termResizing;
                actions.syncActiveWorkspaceFromState();
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.applyPostGeometryPinAndFit(true, false);
            };

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', finishSplitterDrag);
            window.addEventListener('pointercancel', finishSplitterDrag);
            window.addEventListener('blur', finishSplitterDrag);
            splitter.el.addEventListener('lostpointercapture', finishSplitterDrag);
        });
    }

    function createSlotNode(index: number, col: number, row: number): SlotNode {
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

        metaEl.append(dotEl, titleEl, statePillEl, proxyEl);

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

        emptySlotEl.append(emptyHint, emptyActions, emptyAttachWrapEl);
        bodyEl.append(emptySlotEl);

        slotEl.append(railBtn, headEl, bodyEl);

        const node: SlotNode = {
            index,
            col,
            row,
            slotEl,
            headEl,
            metaEl,
            dotEl,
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
            const targetInXterm = Boolean(target?.closest('.xterm'));
            const sid = state.slotSessionIds[node.index] ?? null;
            if (!targetInXterm || node.index !== state.focusedSlotIndex || state.activeSessionId !== sid) {
                focusSlot(node.index, !isInteractive && !targetInXterm);
            }
            if (!isInteractive && sid) {
                actions.acknowledgeSession(sid);
            }
        });

        // Double-click slot header toggles zoom
        headEl.addEventListener('dblclick', ev => {
            if (ev.target instanceof Element && ev.target.closest('button, a, input, select')) {
                return;
            }
            ev.preventDefault();
            toggleZoomForSlot(node.index);
        });

        // Slot header actions
        proxyEl.addEventListener('click', ev => {
            ev.stopPropagation();
            const sid = state.slotSessionIds[node.index];
            if (sid) actions.openProxyPopover(sid, proxyEl);
        });

        collapseBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            collapseSlot(node.index);
        });

        railBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            expandSlot(node.index, true);
        });

        zoomBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            toggleZoomForSlot(node.index);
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
            focusSlot(node.index, true);
            const tab = state.tabs.get(sid);
            tab?.term?.clear();
            actions.focusTerminalEntry(tab);
        });

        closeBtnSlot.addEventListener('click', ev => {
            ev.stopPropagation();
            const sid = state.slotSessionIds[node.index];
            if (sid) {
                void actions.closeSession(sid);
            } else {
                collapseEmptySlot(node.index);
            }
        });

        // Empty slot actions
        emptyNewBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            focusSlot(node.index, false);
            void actions.createShellSession(node.index);
        });

        emptyLauncherBtnSlot.addEventListener('click', ev => {
            ev.stopPropagation();
            focusSlot(node.index, false);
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
                swapSlots(sourceIdx, node.index);
            }
        });

        return node;
    }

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
                node = createSlotNode(i, col, row);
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
            for (const child of Array.from(removedNode.bodyEl.children)) {
                if (child instanceof HTMLElement && child.classList.contains('term-pane')) {
                    const sid = child.dataset.sessionId;
                    const tab = sid ? state.tabs.get(sid) : null;
                    if (tab) {
                        parkTabPane(tab);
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
            for (const oldSplitter of state.splitterNodes) {
                oldSplitter.el.remove();
            }
            state.splitterNodes = [];
            state.builtGridCols = def.cols;
            state.builtGridRows = def.rows;

            if (targetCount > 1) {
                const splitterFrag = document.createDocumentFragment();
                // Column splitters (vertical dividers)
                for (let c = 0; c < def.cols - 1; c++) {
                    const el = document.createElement('div');
                    el.className = 'term-splitter term-splitter-col';
                    el.setAttribute('role', 'separator');
                    el.setAttribute('aria-orientation', 'vertical');
                    el.setAttribute('aria-label', '拖动调整左右窗格宽度，双击重置比例');
                    el.title = '拖动调整宽度，双击重置比例';
                    el.dataset.splitterKind = 'col';
                    el.dataset.splitterIndex = String(c);
                    el.style.gridColumn = String(c * 2 + 2);
                    el.style.gridRow = `1 / ${def.rows * 2}`;
                    const sNode: SplitterNode = { kind: 'col', colIndex: c, rowIndex: -1, el };
                    attachSplitterEvents(sNode);
                    state.splitterNodes.push(sNode);
                    splitterFrag.append(el);
                }

                // Row splitters (horizontal dividers)
                for (let r = 0; r < def.rows - 1; r++) {
                    const el = document.createElement('div');
                    el.className = 'term-splitter term-splitter-row';
                    el.setAttribute('role', 'separator');
                    el.setAttribute('aria-orientation', 'horizontal');
                    el.setAttribute('aria-label', '拖动调整上下窗格高度，双击重置比例');
                    el.title = '拖动调整高度，双击重置比例';
                    el.dataset.splitterKind = 'row';
                    el.dataset.splitterIndex = String(r);
                    el.style.gridColumn = `1 / ${def.cols * 2}`;
                    el.style.gridRow = String(r * 2 + 2);
                    const sNode: SplitterNode = { kind: 'row', colIndex: -1, rowIndex: r, el };
                    attachSplitterEvents(sNode);
                    state.splitterNodes.push(sNode);
                    splitterFrag.append(el);
                }

                // Intersection corner splitters
                for (let r = 0; r < def.rows - 1; r++) {
                    for (let c = 0; c < def.cols - 1; c++) {
                        const el = document.createElement('div');
                        el.className = 'term-splitter term-splitter-corner';
                        el.setAttribute('role', 'separator');
                        el.setAttribute('aria-label', '拖动同时调整行列比例，双击重置比例');
                        el.title = '拖动调整行列比例，双击重置比例';
                        el.dataset.splitterKind = 'corner';
                        el.dataset.splitterCol = String(c);
                        el.dataset.splitterRow = String(r);
                        el.style.gridColumn = String(c * 2 + 2);
                        el.style.gridRow = String(r * 2 + 2);
                        const sNode: SplitterNode = { kind: 'corner', colIndex: c, rowIndex: r, el };
                        attachSplitterEvents(sNode);
                        state.splitterNodes.push(sNode);
                        splitterFrag.append(el);
                    }
                }

                dom.stageEl.append(splitterFrag);
            }
        }
    }

    function renderEmptySlotAttachOptions(node: SlotNode, unassigned: readonly string[]): void {
        if (unassigned.length === 0) {
            node.emptyAttachWrapEl.hidden = true;
            node.emptyAttachWrapEl.dataset.sig = '';
            node.emptyAttachWrapEl.replaceChildren();
            return;
        }
        const sig = unassigned
            .map(id => {
                const t = state.tabs.get(id);
                return `${id}:${t?.session.tool_kind || ''}:${t?.session.cwd || ''}`;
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
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'quiet-button term-slot-attach-pill';
            pill.dataset.slotAttachSession = sid;
            pill.title = `移入此窗格：${t.session.cwd || toolBadgeText(t.session.tool_kind)}`;
            const toolSpan = document.createElement('span');
            toolSpan.className = 'term-slot-attach-tool';
            toolSpan.textContent = toolBadgeText(t.session.tool_kind);
            const dirSpan = document.createElement('span');
            dirSpan.className = 'term-slot-attach-dir';
            dirSpan.textContent = pathBasename(t.session.cwd);
            pill.append(toolSpan, dirSpan);
            pill.addEventListener('click', ev => {
                ev.stopPropagation();
                assignSessionToSlot(node.index, sid, true);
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
                const opt = document.createElement('option');
                opt.value = sid;
                opt.textContent = `${toolBadgeText(t.session.tool_kind)} ${pathBasename(t.session.cwd)}`;
                select.append(opt);
            }
            select.addEventListener('change', () => {
                const picked = select.value;
                select.value = '';
                if (picked && state.tabs.has(picked)) {
                    assignSessionToSlot(node.index, picked, true);
                }
            });
            frag.append(select);
        }

        node.emptyAttachWrapEl.replaceChildren(frag);
    }

    function renderSlotHeaders(): void {
        if (!actions.isMultiPane()) return;
        const unassigned = actions.unassignedSessionIds();
        const def = actions.currentPresetDef();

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
                node.headEl.dataset.agentState = agentState;
                node.dotEl.title = agentStateLabel(agentState);

                const toolName = toolBadgeText(s.tool_kind);
                const dirName = pathBasename(s.cwd);
                const titleKey = `${toolName}\u0000${dirName}`;
                if (node.titleEl.dataset.titleKey !== titleKey) {
                    node.titleEl.dataset.titleKey = titleKey;
                    const toolEl = document.createElement('span');
                    toolEl.className = 'term-slot-tool';
                    toolEl.textContent = toolName;
                    if (dirName) {
                        const dirEl = document.createElement('span');
                        dirEl.className = 'term-slot-dir';
                        dirEl.textContent = dirName;
                        node.titleEl.replaceChildren(toolEl, dirEl);
                    } else {
                        node.titleEl.replaceChildren(toolEl);
                    }
                }

                const pillText = agentStatePillText(agentState);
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

                const tooltipLines = [`${s.title || toolName} (${agentStateLabel(agentState)})`];
                if (s.cwd) tooltipLines.push(s.cwd);
                if (s.last_line) tooltipLines.push(s.last_line);
                const tooltip = tooltipLines.join('\n');
                if (node.metaEl.title !== tooltip) node.metaEl.title = tooltip;

                const badge = formatProxyBadge(s, true);
                node.proxyEl.hidden = false;
                if (node.proxyEl.textContent !== badge.text) node.proxyEl.textContent = badge.text;
                node.proxyEl.dataset.mode = badge.mode;
                if (node.proxyEl.title !== badge.title) node.proxyEl.title = badge.title;
                node.proxyEl.disabled = state.remoteMode;

                node.restartBtn.hidden = false;
                node.clearBtn.hidden = false;
                node.closeBtn.hidden = false;
                node.closeBtn.title = '关闭会话 (⌘W)';
                node.closeBtn.setAttribute('aria-label', '关闭会话');
                node.emptyEl.hidden = true;

                const railLabel = dirName ? `${toolName} ${dirName}` : (s.title || toolName);
                if (node.railTitleEl.textContent !== railLabel) {
                    node.railTitleEl.textContent = railLabel;
                }
                node.railBtn.title = `展开 ${railLabel}（${agentStateLabel(agentState)}）`;
                node.railBtn.setAttribute('aria-label', `展开窗格 ${railLabel}`);
            } else {
                node.slotEl.dataset.status = 'empty';
                delete node.slotEl.dataset.agentState;
                delete node.headEl.dataset.agentState;
                node.dotEl.title = '';
                node.statePillEl.hidden = true;
                delete node.statePillEl.dataset.agentState;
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

                renderEmptySlotAttachOptions(node, unassigned);
            }
        }
    }

    function parkTabPane(tab: TabEntry): void {
        if (tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== dom.parkingEl) {
            const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            if (viewportEl) {
                tab.savedScrollTop = viewportEl.scrollTop;
            }
        }
        if (tab.paneEl.parentElement !== dom.parkingEl) {
            dom.parkingEl.append(tab.paneEl);
        }
        tab.paneEl.hidden = true;
    }

    function mountTabPaneIntoSlot(tab: TabEntry, bodyEl: HTMLElement): void {
        const wasHidden = tab.paneEl.hidden || tab.paneEl.parentElement !== bodyEl;
        if (tab.paneEl.parentElement !== bodyEl) {
            bodyEl.append(tab.paneEl);
        }
        tab.paneEl.hidden = false;
        if (wasHidden && !tab.wasAtBottomBeforeGeometry && tab.savedScrollTop !== null && tab.pinBottomUntil <= performance.now()) {
            const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            if (viewportEl) {
                viewportEl.scrollTop = tab.savedScrollTop;
            }
        }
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
        applyGridTrackTemplates();

        if (!multi) {
            const singleNode = state.slotNodes[0];
            const singleId = state.slotSessionIds[0] && state.tabs.has(state.slotSessionIds[0]) ? state.slotSessionIds[0] : null;

            for (const [sid, tab] of state.tabs.entries()) {
                if (sid !== singleId) {
                    parkTabPane(tab);
                }
            }

            if (singleNode) {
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
                parkTabPane(tab);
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
                    node.mountedSessionId = targetId;
                }
            } else {
                node.mountedSessionId = null;
            }
        }

        for (const sNode of state.splitterNodes) {
            sNode.el.hidden = state.zoomedSlotIndex !== null;
        }

        renderSlotHeaders();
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

    function collapseSlot(slotIdx: number): void {
        if (!actions.canCollapseSlot(slotIdx)) return;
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
        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        reconcileStageLayout();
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

    function expandSlot(slotIdx: number, focusTerm = true): void {
        if (!state.collapsedSlots.has(slotIdx)) return;
        actions.captureDisplayedBottomState(false);
        state.collapsedSlots.delete(slotIdx);
        state.focusedSlotIndex = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        reconcileStageLayout();
        actions.renderTabBar();
        actions.renderInfoBar();
        actions.scrollActiveTabIntoView();
        actions.emitBadgeUpdate();
        if (state.isPageVisible) {
            requestAnimationFrame(() => {
                actions.applyPostGeometryPinAndFit(true, false);
                if (focusTerm && state.activeSessionId) {
                    actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
                }
            });
        }
    }

    function focusSlot(slotIdx: number, focusTerm = true): void {
        const count = actions.slotCount();
        if (slotIdx < 0 || slotIdx >= count) return;
        if (state.collapsedSlots.has(slotIdx)) {
            expandSlot(slotIdx, focusTerm);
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
        renderSlotHeaders();
        actions.renderTabBar();
        actions.renderInfoBar();
        actions.scrollActiveTabIntoView();
        actions.emitBadgeUpdate();
        const focusedCwd = state.activeSessionId ? (state.tabs.get(state.activeSessionId)?.session.cwd ?? null) : null;
        state.previewController?.onFocusedSessionChanged(state.activeSessionId, focusedCwd);

        if (focusTerm && state.activeSessionId && state.isPageVisible) {
            actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
    }

    function assignSessionToSlot(slotIdx: number, sessionId: string, focusTerm = true): void {
        if (!state.tabs.has(sessionId)) return;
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

    function swapSlots(indexA: number, indexB: number): void {
        if (indexA === indexB) return;
        if (indexA < 0 || indexB < 0 || indexA >= state.slotSessionIds.length || indexB >= state.slotSessionIds.length) {
            return;
        }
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

        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        commitLayoutAndRefresh(true, true);
    }

    function setZoomedSlot(slotIdx: number | null): void {
        if (!actions.isMultiPane()) {
            state.zoomedSlotIndex = null;
            return;
        }
        actions.captureDisplayedBottomState(false);
        if (slotIdx === null) {
            state.zoomedSlotIndex = null;
        } else {
            state.collapsedSlots.clear();
            const clamped = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
            state.zoomedSlotIndex = clamped;
            state.focusedSlotIndex = clamped;
        }
        syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        commitLayoutAndRefresh(true, true);
    }

    function toggleZoomForSlot(slotIdx: number): void {
        if (!actions.isMultiPane()) return;
        if (state.zoomedSlotIndex === slotIdx) {
            setZoomedSlot(null);
        } else {
            setZoomedSlot(slotIdx);
        }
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
            focusSlot(nearestIdx, true);
            return true;
        }
        return false;
    }

    function switchLayoutPreset(
        nextPreset: LayoutPresetId,
        _opts: { autoFillBackground?: boolean } = {}
    ): void {
        actions.closeProxyPopover(false);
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
        actions.closeProxyPopover(false);
        actions.closeLayoutMenu(false);

        if (workspaceId === state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
            syncActiveFromFocusedSlot();
            if (state.isPageVisible) {
                for (const sid of actions.displayedSessionIds()) {
                    const tab = state.tabs.get(sid);
                    if (tab?.unread) tab.unread = false;
                }
            }
            renderSlotHeaders();
            actions.renderTabBar();
            actions.renderInfoBar();
            actions.scrollActiveTabIntoView();
            actions.emitBadgeUpdate();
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
            focusSlot(target, true);
            const sid = state.slotSessionIds[target];
            if (sid) actions.acknowledgeSession(sid);
        }
    }

    function splitTerminal(direction: 'right' | 'down'): void {
        if (!state.isPageVisible || state.remoteMode) return;
        if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
        if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
        if (state.zoomedSlotIndex !== null) {
            setZoomedSlot(null);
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
            focusSlot(targetSlot, hasSession);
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
            focusSlot(emptyIdx, false);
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
    actions.applyGridTrackTemplates = applyGridTrackTemplates;
    actions.resetWeightsToEqual = resetWeightsToEqual;
    actions.ensureGridSkeleton = ensureGridSkeleton;
    actions.renderSlotHeaders = renderSlotHeaders;
    actions.reconcileStageLayout = reconcileStageLayout;
    actions.syncActiveFromFocusedSlot = syncActiveFromFocusedSlot;
    actions.collapseSlot = collapseSlot;
    actions.expandSlot = expandSlot;
    actions.focusSlot = focusSlot;
    actions.assignSessionToSlot = assignSessionToSlot;
    actions.swapSlots = swapSlots;
    actions.setZoomedSlot = setZoomedSlot;
    actions.toggleZoomForSlot = toggleZoomForSlot;
    actions.collapseSplitLayoutToFit = collapseSplitLayoutToFit;
    actions.collapseEmptySlot = collapseEmptySlot;
    actions.switchLayoutPreset = switchLayoutPreset;
    actions.commitLayoutAndRefresh = commitLayoutAndRefresh;
    actions.focusPaneInDirection = focusPaneInDirection;
    actions.splitTerminal = splitTerminal;
}
