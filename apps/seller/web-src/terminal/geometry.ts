import type { XtermTerminal } from '../types';
import {
    LAYOUT_PRESET_MAP,
    MIN_COL_WEIGHT,
    MIN_PANE_HEIGHT_PX,
    MIN_PANE_WIDTH_PX,
    MIN_ROW_WEIGHT,
    PIN_BOTTOM_WINDOW_MS,
    STORAGE_LAYOUT_KEY,
    TERM_CHROME_HEIGHT,
    TERM_FONT_FAMILY,
    TERM_LINE_HEIGHT,
    TERM_MULTIPANE_PAD_X,
    TERM_MULTIPANE_PAD_Y,
    TERM_PANE_PAD_X,
    TERM_PANE_PAD_Y,
    TERM_SLOT_HEAD_HEIGHT,
    type LayoutPresetDef,
    type PersistedLayoutState,
    type TabEntry,
    type TerminalContext,
} from './types';
import { clampNumber, isLayoutPresetId, normalizeWeights } from './utils';

export function registerGeometry(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function currentPresetDef(): LayoutPresetDef {
        return LAYOUT_PRESET_MAP[state.layoutPreset];
    }

    function isMultiPane(): boolean {
        const def = currentPresetDef();
        return def.cols * def.rows > 1;
    }

    function slotCount(): number {
        const def = currentPresetDef();
        return def.cols * def.rows;
    }

    function hasCustomWeights(): boolean {
        const def = currentPresetDef();
        if (def.cols === 1 && def.rows === 1) return false;
        const eqCol = 1 / def.cols;
        const eqRow = 1 / def.rows;
        for (const w of state.colWeights) {
            if (Math.abs(w - eqCol) > 0.005) return true;
        }
        for (const w of state.rowWeights) {
            if (Math.abs(w - eqRow) > 0.005) return true;
        }
        return false;
    }

    function loadPersistedLayout(): void {
        try {
            const raw = localStorage.getItem(STORAGE_LAYOUT_KEY);
            if (!raw) return;
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;
            const rec = parsed as Record<string, unknown>;
            const preset = isLayoutPresetId(rec.preset) ? rec.preset : '1x1';
            const def = LAYOUT_PRESET_MAP[preset];
            state.layoutPreset = preset;
            state.colWeights = normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT);
            state.rowWeights = normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT);
            state.slotSessionIds = Array.from({ length: def.cols * def.rows }, () => null);
            state.focusedSlotIndex = 0;
            state.zoomedSlotIndex = null;
        } catch {
            state.layoutPreset = '1x1';
            state.colWeights = [1];
            state.rowWeights = [1];
            state.slotSessionIds = [null];
            state.focusedSlotIndex = 0;
            state.zoomedSlotIndex = null;
        }
    }

    function persistLayout(): void {
        try {
            const payload: PersistedLayoutState = {
                preset: state.layoutPreset,
                colWeights: state.colWeights.map(w => Number(w.toFixed(6))),
                rowWeights: state.rowWeights.map(w => Number(w.toFixed(6))),
            };
            localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(payload));
        } catch {
            // Ignore storage quota or private mode errors
        }
    }

    function isSessionInGrid(id: string | null | undefined): boolean {
        if (!id) return false;
        return state.slotSessionIds.includes(id);
    }

    function isColumnCollapsed(col: number): boolean {
        const def = currentPresetDef();
        if (def.cols <= 1 || state.zoomedSlotIndex !== null) return false;
        for (let r = 0; r < def.rows; r++) {
            if (!state.collapsedSlots.has(r * def.cols + col)) return false;
        }
        return true;
    }

    function isRowCollapsed(row: number): boolean {
        const def = currentPresetDef();
        if (def.rows <= 1 || state.zoomedSlotIndex !== null) return false;
        for (let c = 0; c < def.cols; c++) {
            if (!state.collapsedSlots.has(row * def.cols + c)) return false;
        }
        return true;
    }

    function canCollapseSlot(slotIdx: number): boolean {
        if (!isMultiPane() || state.zoomedSlotIndex !== null) return false;
        if (state.collapsedSlots.has(slotIdx)) return false;
        return slotCount() - state.collapsedSlots.size > 1;
    }

    function isTabDisplayed(id: string | null | undefined): boolean {
        if (!id) return false;
        if (!isMultiPane()) {
            return state.slotSessionIds[0] === id;
        }
        if (state.zoomedSlotIndex !== null) {
            return state.slotSessionIds[state.zoomedSlotIndex] === id;
        }
        for (let i = 0; i < state.slotSessionIds.length; i++) {
            if (state.slotSessionIds[i] === id && !state.collapsedSlots.has(i)) {
                return true;
            }
        }
        return false;
    }

    function displayedSessionIds(): string[] {
        if (!isMultiPane()) {
            const sid = state.slotSessionIds[0];
            return sid && state.tabs.has(sid) ? [sid] : [];
        }
        if (state.zoomedSlotIndex !== null) {
            const sid = state.slotSessionIds[state.zoomedSlotIndex];
            return sid && state.tabs.has(sid) ? [sid] : [];
        }
        const ids: string[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < state.slotSessionIds.length; i++) {
            if (state.collapsedSlots.has(i)) continue;
            const sid = state.slotSessionIds[i];
            if (sid && state.tabs.has(sid) && !seen.has(sid)) {
                seen.add(sid);
                ids.push(sid);
            }
        }
        return ids;
    }

    function unassignedSessionIds(): string[] {
        const assigned = new Set<string>();
        for (const sid of state.slotSessionIds) {
            if (sid) assigned.add(sid);
        }
        return state.sessionsOrder.filter(sid => state.tabs.has(sid) && !assigned.has(sid));
    }

    function getFocusedSessionIdForPreview(): string | null {
        const targetId = isMultiPane()
            ? (state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? state.activeSessionId)
            : (state.activeSessionId ?? state.slotSessionIds[0] ?? null);
        return targetId && state.tabs.has(targetId) ? targetId : null;
    }

    function scrollFocusedToBottomForPreview(): void {
        const targetId = getFocusedSessionIdForPreview();
        const tab = targetId ? state.tabs.get(targetId) : null;
        if (!tab || tab.disposed) return;
        tab.term?.scrollToBottom();
    }

    function estimateCharCell(): { width: number; height: number } {
        const fallback = {
            width: state.currentTermFontSize * 0.6,
            height: Math.ceil(state.currentTermFontSize * TERM_LINE_HEIGHT),
        };
        try {
            const canvas = document.createElement('canvas');
            const ctx2d = canvas.getContext('2d');
            if (!ctx2d) return fallback;
            ctx2d.font = `${state.currentTermFontSize}px ${TERM_FONT_FAMILY}`;
            const measured = ctx2d.measureText('MMMMMMMMMM').width / 10;
            const width = measured > 4 && measured < 24 ? measured : fallback.width;
            return { width, height: fallback.height };
        } catch {
            return fallback;
        }
    }

    function estimateSize(targetSlotIndex?: number): { cols: number; rows: number } {
        const def = currentPresetDef();
        const multi = def.cols * def.rows > 1;
        const resolvedSlot = clampNumber(
            targetSlotIndex ?? state.pendingTargetSlotIndex ?? state.focusedSlotIndex,
            0,
            Math.max(0, def.cols * def.rows - 1)
        );

        if (!multi) {
            const active = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
            if (
                active
                && !active.disposed
                && active.term
                && active.paneEl.offsetWidth >= 40
                && active.paneEl.offsetHeight >= 40
            ) {
                const proposed = active.fitAddon?.proposeDimensions();
                if (
                    proposed
                    && Number.isFinite(proposed.cols)
                    && Number.isFinite(proposed.rows)
                    && proposed.cols >= 20
                    && proposed.rows >= 8
                ) {
                    return {
                        cols: Math.max(20, Math.min(300, Math.floor(proposed.cols))),
                        rows: Math.max(8, Math.min(120, Math.floor(proposed.rows))),
                    };
                }
                if (active.term.cols >= 20 && active.term.rows >= 8) {
                    return { cols: active.term.cols, rows: active.term.rows };
                }
            }
        } else {
            const slotNode = state.zoomedSlotIndex !== null
                ? state.slotNodes[state.zoomedSlotIndex]
                : state.slotNodes[resolvedSlot];
            if (
                slotNode
                && !slotNode.slotEl.hidden
                && slotNode.bodyEl.clientWidth >= 60
                && slotNode.bodyEl.clientHeight >= 40
            ) {
                const cell = estimateCharCell();
                const innerW = Math.max(80, slotNode.bodyEl.clientWidth - TERM_MULTIPANE_PAD_X);
                const innerH = Math.max(60, slotNode.bodyEl.clientHeight - TERM_MULTIPANE_PAD_Y);
                return {
                    cols: Math.max(20, Math.min(300, Math.floor(innerW / cell.width))),
                    rows: Math.max(6, Math.min(120, Math.floor(innerH / cell.height))),
                };
            }
        }

        let stageW = dom.stageEl.clientWidth;
        let stageH = dom.stageEl.clientHeight;
        if (stageW < 40 || stageH < 40) {
            const mainEl = dom.root.closest<HTMLElement>('.workspace-main') || null;
            const mainWidth = mainEl?.clientWidth || window.innerWidth || 1000;
            stageW = Math.max(320, mainWidth);
            stageH = Math.max(240, (window.innerHeight || 720) - TERM_CHROME_HEIGHT);
        }

        const cell = estimateCharCell();
        const rightSafetyPx = Math.max(10, Math.ceil(cell.width) + 2);
        if (multi && state.zoomedSlotIndex === null) {
            const colIdx = resolvedSlot % def.cols;
            const rowIdx = Math.floor(resolvedSlot / def.cols);
            const colFrac = state.colWeights[colIdx] ?? (1 / def.cols);
            const rowFrac = state.rowWeights[rowIdx] ?? (1 / def.rows);
            const availW = Math.max(120, stageW - Math.max(0, def.cols - 1));
            const availH = Math.max(120, stageH - Math.max(0, def.rows - 1));
            const slotW = Math.max(MIN_PANE_WIDTH_PX, availW * colFrac);
            const slotH = Math.max(MIN_PANE_HEIGHT_PX, availH * rowFrac);
            const innerW = Math.max(80, slotW - TERM_MULTIPANE_PAD_X - rightSafetyPx);
            const innerH = Math.max(60, slotH - TERM_SLOT_HEAD_HEIGHT - TERM_MULTIPANE_PAD_Y);
            return {
                cols: Math.max(20, Math.min(300, Math.floor(innerW / cell.width))),
                rows: Math.max(6, Math.min(120, Math.floor(innerH / cell.height))),
            };
        }

        const padX = multi ? TERM_MULTIPANE_PAD_X : TERM_PANE_PAD_X;
        const padY = multi ? (TERM_SLOT_HEAD_HEIGHT + TERM_MULTIPANE_PAD_Y) : TERM_PANE_PAD_Y;
        const innerW = Math.max(160, stageW - padX - rightSafetyPx);
        const innerH = Math.max(120, stageH - padY);
        const cols = Math.max(40, Math.min(300, Math.floor(innerW / cell.width)));
        const rows = Math.max(12, Math.min(120, Math.floor(innerH / cell.height)));
        return { cols, rows };
    }

    function isTerminalAtBottom(term: XtermTerminal | null | undefined, toleranceLines = 2): boolean {
        const buf = term?.buffer?.active;
        if (!buf) return true;
        return (buf.baseY - buf.viewportY) <= toleranceLines;
    }

    function isGeometrySuspended(): boolean {
        return dom.stageEl.dataset.resizing === 'true'
            || dom.workspaceBodyEl?.dataset.previewAnimating === 'true'
            || dom.workspaceBodyEl?.dataset.previewResizing === 'true';
    }

    function captureDisplayedBottomState(forceFocusedBottom = false): void {
        const focusedId = getFocusedSessionIdForPreview();
        for (const sid of displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed || !tab.term) continue;
            const atBottom = isTerminalAtBottom(tab.term, 2);
            tab.wasAtBottomBeforeGeometry = atBottom || (forceFocusedBottom && sid === focusedId);
        }
    }

    function pinTabToBottom(tab: TabEntry | null | undefined): void {
        if (!tab || tab.disposed || !tab.term) return;
        tab.term.scrollToBottom();
        const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
        if (viewportEl) {
            const maxScrollTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
            if (maxScrollTop - viewportEl.scrollTop > 1) {
                viewportEl.scrollTop = maxScrollTop;
            }
        }
    }

    function applyPostGeometryPinAndFit(forceResize: boolean, forceFocusedBottom = false): void {
        if (!state.isPageVisible) return;
        const focusedId = getFocusedSessionIdForPreview();
        const now = performance.now();
        for (const sid of displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed || !tab.term) continue;
            const shouldPin = tab.wasAtBottomBeforeGeometry
                || (forceFocusedBottom && sid === focusedId)
                || isTerminalAtBottom(tab.term, 2);
            tab.wasAtBottomBeforeGeometry = false;
            if (shouldPin) {
                tab.pinBottomUntil = Math.max(tab.pinBottomUntil, now + PIN_BOTTOM_WINDOW_MS);
            }
        }
        fitVisibleTabs(forceResize, true);
        const pinDisplayed = (): void => {
            const ts = performance.now();
            for (const sid of displayedSessionIds()) {
                const tab = state.tabs.get(sid);
                if (tab && !tab.disposed && tab.term && tab.pinBottomUntil > ts) {
                    pinTabToBottom(tab);
                }
            }
        };
        pinDisplayed();
        requestAnimationFrame(pinDisplayed);
    }

    function fitTab(tab: TabEntry | null | undefined, sendResize = true, forceResize = false): void {
        if (!tab || tab.disposed || !tab.fitAddon || !tab.term || !tab.paneEl || !tab.paneInnerEl) return;
        if (!state.isPageVisible || !isTabDisplayed(tab.id)) return;
        if (isGeometrySuspended()) return;
        if (tab.paneEl.offsetWidth < 40 || tab.paneEl.offsetHeight < 40) return;
        try {
            const innerRect = tab.paneInnerEl.getBoundingClientRect();
            if (innerRect.width < 40 || innerRect.height < 40) return;

            if (
                !forceResize
                && tab.lastInnerWidth > 0
                && tab.lastInnerHeight > 0
                && tab.lastFontSize === state.currentTermFontSize
                && Math.abs(innerRect.width - tab.lastInnerWidth) < 1
                && Math.abs(innerRect.height - tab.lastInnerHeight) < 1
                && tab.lastCols === tab.term.cols
                && tab.lastRows === tab.term.rows
            ) {
                return;
            }

            const proposed = tab.fitAddon.proposeDimensions();
            if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
            let cols = Math.max(2, Math.floor(proposed.cols));
            const rows = Math.max(1, Math.floor(proposed.rows));

            const screenEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-screen');
            const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            const scrollbarWidth = viewportEl
                ? Math.max(0, viewportEl.offsetWidth - viewportEl.clientWidth)
                : 0;
            // Reserve horizontal breathing room inside .term-pane-inner for any scrollbar plus
            // at least one full cell + 2px so xterm DOM renderer's subpixel glyph advance drift
            // never clips the rightmost character in single-pane or multi-pane layouts.
            let exactCellWidth = 0;
            if (screenEl && tab.term.cols > 0) {
                const currentScreenWidth = screenEl.getBoundingClientRect().width;
                if (currentScreenWidth > 0) {
                    exactCellWidth = currentScreenWidth / tab.term.cols;
                }
            }
            if (exactCellWidth <= 0) {
                exactCellWidth = estimateCharCell().width;
            }
            const rightSafetyPx = Math.max(10, Math.ceil(exactCellWidth) + 2) + scrollbarWidth;
            if (innerRect.width > rightSafetyPx && exactCellWidth > 0) {
                const maxFitCols = Math.max(2, Math.floor((innerRect.width - rightSafetyPx) / exactCellWidth));
                if (cols > maxFitCols) cols = maxFitCols;
            }

            const wasAtBottom = tab.wasAtBottomBeforeGeometry
                || tab.pinBottomUntil > performance.now()
                || isTerminalAtBottom(tab.term, 2);
            let didResize = false;

            if (tab.term.cols !== cols || tab.term.rows !== rows) {
                tab.term.resize(cols, rows);
                didResize = true;
            }

            if (screenEl && innerRect.width > rightSafetyPx) {
                for (let guard = 0; guard < 6 && cols > 2; guard++) {
                    const screenRect = screenEl.getBoundingClientRect();
                    if (screenRect.width <= 0 || screenRect.right <= innerRect.right - rightSafetyPx) {
                        break;
                    }
                    cols -= 1;
                    tab.term.resize(cols, rows);
                    didResize = true;
                }
            }

            tab.lastInnerWidth = innerRect.width;
            tab.lastInnerHeight = innerRect.height;
            tab.lastFontSize = state.currentTermFontSize;

            if (didResize && wasAtBottom) {
                tab.pinBottomUntil = Math.max(tab.pinBottomUntil, performance.now() + PIN_BOTTOM_WINDOW_MS);
                pinTabToBottom(tab);
                requestAnimationFrame(() => {
                    if (!tab.disposed && tab.term && tab.pinBottomUntil > performance.now()) {
                        pinTabToBottom(tab);
                    }
                });
            }

            const finalCols = tab.term.cols;
            const finalRows = tab.term.rows;
            const sizeChanged = finalCols !== tab.lastCols || finalRows !== tab.lastRows;
            if (sendResize && finalCols > 0 && finalRows > 0 && (forceResize || sizeChanged)) {
                if (actions.sendWsJson(tab, { type: 'resize', cols: finalCols, rows: finalRows })) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                } else if (state.api) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                    void state.api(`/api/terminal/sessions/${encodeURIComponent(tab.id)}/resize`, {
                        cols: finalCols,
                        rows: finalRows,
                    }).catch(() => {
                        if (tab.lastCols === finalCols && tab.lastRows === finalRows) {
                            tab.lastCols = 0;
                            tab.lastRows = 0;
                        }
                    });
                }
            }
        } catch {
            // Layout not ready yet
        }
    }

    function fitVisibleTabs(forceResize = false, sendResize = true): void {
        if (!state.isPageVisible || isGeometrySuspended()) return;
        for (const sid of displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (tab) fitTab(tab, sendResize, forceResize);
        }
    }

    function scheduleFitVisible(): void {
        if (isGeometrySuspended()) return;
        window.clearTimeout(state.resizeDebounceTimer);
        state.resizeDebounceTimer = window.setTimeout(() => {
            if (!isGeometrySuspended()) {
                fitVisibleTabs(false, true);
            }
        }, 70);
    }

    loadPersistedLayout();

    actions.currentPresetDef = currentPresetDef;
    actions.isMultiPane = isMultiPane;
    actions.slotCount = slotCount;
    actions.hasCustomWeights = hasCustomWeights;
    actions.loadPersistedLayout = loadPersistedLayout;
    actions.persistLayout = persistLayout;
    actions.isSessionInGrid = isSessionInGrid;
    actions.isColumnCollapsed = isColumnCollapsed;
    actions.isRowCollapsed = isRowCollapsed;
    actions.canCollapseSlot = canCollapseSlot;
    actions.isTabDisplayed = isTabDisplayed;
    actions.displayedSessionIds = displayedSessionIds;
    actions.unassignedSessionIds = unassignedSessionIds;
    actions.estimateCharCell = estimateCharCell;
    actions.estimateSize = estimateSize;
    actions.isTerminalAtBottom = isTerminalAtBottom;
    actions.isGeometrySuspended = isGeometrySuspended;
    actions.captureDisplayedBottomState = captureDisplayedBottomState;
    actions.pinTabToBottom = pinTabToBottom;
    actions.applyPostGeometryPinAndFit = applyPostGeometryPinAndFit;
    actions.fitTab = fitTab;
    actions.fitVisibleTabs = fitVisibleTabs;
    actions.scheduleFitVisible = scheduleFitVisible;
    actions.getFocusedSessionIdForPreview = getFocusedSessionIdForPreview;
    actions.scrollFocusedToBottomForPreview = scrollFocusedToBottomForPreview;
}
