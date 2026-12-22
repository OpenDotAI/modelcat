import {
    MIN_COL_WEIGHT,
    MIN_PANE_HEIGHT_PX,
    MIN_PANE_WIDTH_PX,
    MIN_ROW_WEIGHT,
    type SplitterNode,
    type TerminalContext,
} from './types';
import { clampNumber, equalWeights } from './utils';

export function applyGridTrackTemplates(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;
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

export function resetWeightsToEqual(ctx: TerminalContext): void {
    const { state, actions } = ctx;
    actions.captureDisplayedBottomState(false);
    const def = actions.currentPresetDef();
    state.colWeights = equalWeights(def.cols);
    state.rowWeights = equalWeights(def.rows);
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    applyGridTrackTemplates(ctx);
    actions.renderLayoutMenuState();
    if (state.isPageVisible) {
        requestAnimationFrame(() => actions.applyPostGeometryPinAndFit(true, false));
    }
}

export let activeSplitterDragCanceller: (() => void) | null = null;

export function cancelActiveSplitterDrag(): void {
    activeSplitterDragCanceller?.();
}

function attachSplitterEvents(ctx: TerminalContext, splitter: SplitterNode): void {
    const { dom, state, actions } = ctx;

    splitter.el.addEventListener('dblclick', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        cancelActiveSplitterDrag();
        resetWeightsToEqual(ctx);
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
        cancelActiveSplitterDrag();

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
        // Enter liveResizing mode on native Metal views immediately before the first pointermove
        // so hitTest passes through to WKWebView and Metal never steals focus or redraws mid-drag.
        actions.scheduleNativeLayoutSync({ immediate: true });

        let dragFinished = false;

        const onPointerMove = (moveEv: PointerEvent): void => {
            if (dragFinished) return;
            if ((moveEv.buttons & 1) === 0) {
                finishSplitterDrag();
                return;
            }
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
                applyGridTrackTemplates(ctx);
                actions.scheduleNativeLayoutSync();
                if (!actions.isNativeRendererActive()) {
                    for (const sid of actions.displayedSessionIds()) {
                        const tab = state.tabs.get(sid);
                        if (tab && !tab.disposed && tab.wasAtBottomBeforeGeometry) {
                            actions.pinTabToBottom(tab);
                        }
                    }
                }
            }
        };

        const finishSplitterDrag = (): void => {
            if (dragFinished) return;
            dragFinished = true;
            if (activeSplitterDragCanceller === finishSplitterDrag) {
                activeSplitterDragCanceller = null;
            }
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
            actions.scheduleNativeLayoutSync({ immediate: true });
        };

        activeSplitterDragCanceller = finishSplitterDrag;
        window.addEventListener('pointermove', onPointerMove);
        window.addEventListener('pointerup', finishSplitterDrag);
        window.addEventListener('pointercancel', finishSplitterDrag);
        window.addEventListener('blur', finishSplitterDrag);
        splitter.el.addEventListener('lostpointercapture', finishSplitterDrag);
    });
}

export function rebuildGridSplitters(ctx: TerminalContext, cols: number, rows: number): void {
    cancelActiveSplitterDrag();
    const { dom, state } = ctx;
    for (const oldSplitter of state.splitterNodes) {
        oldSplitter.el.remove();
    }
    state.splitterNodes = [];
    state.builtGridCols = cols;
    state.builtGridRows = rows;

    if (cols * rows <= 1) return;

    const splitterFrag = document.createDocumentFragment();
    // Column splitters (vertical dividers)
    for (let c = 0; c < cols - 1; c++) {
        const el = document.createElement('div');
        el.className = 'term-splitter term-splitter-col';
        el.setAttribute('role', 'separator');
        el.setAttribute('aria-orientation', 'vertical');
        el.setAttribute('aria-label', '拖动调整左右窗格宽度，双击重置比例');
        el.title = '拖动调整宽度，双击重置比例';
        el.dataset.splitterKind = 'col';
        el.dataset.splitterIndex = String(c);
        el.style.gridColumn = String(c * 2 + 2);
        el.style.gridRow = `1 / ${rows * 2}`;
        const sNode: SplitterNode = { kind: 'col', colIndex: c, rowIndex: -1, el };
        attachSplitterEvents(ctx, sNode);
        state.splitterNodes.push(sNode);
        splitterFrag.append(el);
    }

    // Row splitters (horizontal dividers)
    for (let r = 0; r < rows - 1; r++) {
        const el = document.createElement('div');
        el.className = 'term-splitter term-splitter-row';
        el.setAttribute('role', 'separator');
        el.setAttribute('aria-orientation', 'horizontal');
        el.setAttribute('aria-label', '拖动调整上下窗格高度，双击重置比例');
        el.title = '拖动调整高度，双击重置比例';
        el.dataset.splitterKind = 'row';
        el.dataset.splitterIndex = String(r);
        el.style.gridColumn = `1 / ${cols * 2}`;
        el.style.gridRow = String(r * 2 + 2);
        const sNode: SplitterNode = { kind: 'row', colIndex: -1, rowIndex: r, el };
        attachSplitterEvents(ctx, sNode);
        state.splitterNodes.push(sNode);
        splitterFrag.append(el);
    }

    // Intersection corner splitters
    for (let r = 0; r < rows - 1; r++) {
        for (let c = 0; c < cols - 1; c++) {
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
            attachSplitterEvents(ctx, sNode);
            state.splitterNodes.push(sNode);
            splitterFrag.append(el);
        }
    }

    dom.stageEl.append(splitterFrag);
}
