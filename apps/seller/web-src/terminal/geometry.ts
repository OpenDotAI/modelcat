import type { XtermTerminal } from '../types';
import { apiPathForHost } from './hosts';
import { sanitizeCustomName } from './titles';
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
    type LayoutPresetId,
    type PersistedWorkspaceStateV2,
    type TabEntry,
    type TerminalContext,
    type TerminalWsOutgoingMessage,
    type WorkspaceTab,
} from './types';
import {
    clampNumber,
    equalWeights,
    isLayoutPresetId,
    normalizeWeights,
    smallestPresetForSessionCount,
} from './utils';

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

    function createWorkspaceTab(initialSessionId: string | null = null): WorkspaceTab {
        const existingIds = new Set(state.workspaces.map(w => w.id));
        let id = `ws-${state.nextWorkspaceSeq++}`;
        while (existingIds.has(id)) {
            id = `ws-${state.nextWorkspaceSeq++}`;
        }
        return {
            id,
            layoutPreset: '1x1',
            slotSessionIds: [initialSessionId ?? null],
            focusedSlotIndex: 0,
            zoomedSlotIndex: null,
            collapsedSlots: [],
            colWeights: [1],
            rowWeights: [1],
        };
    }

    function workspaceSessionIds(ws: WorkspaceTab): string[] {
        const ids: string[] = [];
        const seen = new Set<string>();
        for (const sid of ws.slotSessionIds) {
            if (sid && !seen.has(sid)) {
                seen.add(sid);
                ids.push(sid);
            }
        }
        return ids;
    }

    function findWorkspaceBySessionId(sessionId: string): WorkspaceTab | null {
        if (!sessionId) return null;
        for (const ws of state.workspaces) {
            if (ws.slotSessionIds.includes(sessionId)) {
                return ws;
            }
        }
        return null;
    }

    function loadWorkspaceIntoState(ws: WorkspaceTab): void {
        const preset: LayoutPresetId = isLayoutPresetId(ws.layoutPreset) ? ws.layoutPreset : '1x1';
        const def = LAYOUT_PRESET_MAP[preset];
        const count = def.cols * def.rows;
        state.activeWorkspaceId = ws.id;
        state.layoutPreset = preset;
        state.colWeights = normalizeWeights(ws.colWeights, def.cols, MIN_COL_WEIGHT);
        state.rowWeights = normalizeWeights(ws.rowWeights, def.rows, MIN_ROW_WEIGHT);
        state.slotSessionIds = Array.from({ length: count }, (_, i) => ws.slotSessionIds[i] ?? null);
        state.focusedSlotIndex = clampNumber(
            Number.isInteger(ws.focusedSlotIndex) ? ws.focusedSlotIndex : 0,
            0,
            Math.max(0, count - 1)
        );
        state.zoomedSlotIndex = (
            count > 1
            && typeof ws.zoomedSlotIndex === 'number'
            && Number.isInteger(ws.zoomedSlotIndex)
            && ws.zoomedSlotIndex >= 0
            && ws.zoomedSlotIndex < count
        ) ? ws.zoomedSlotIndex : null;
        const nextCollapsed = new Set<number>();
        if (count > 1 && Array.isArray(ws.collapsedSlots)) {
            for (const idx of ws.collapsedSlots) {
                if (Number.isInteger(idx) && idx >= 0 && idx < count) {
                    nextCollapsed.add(idx);
                }
            }
        }
        if (nextCollapsed.size >= count) {
            nextCollapsed.clear();
        }
        state.collapsedSlots = nextCollapsed;
    }

    function syncActiveWorkspaceFromState(): WorkspaceTab | null {
        if (state.workspaces.length === 0) {
            const hasOccupied = state.slotSessionIds.some(sid => Boolean(sid));
            if (!hasOccupied && state.sessionsOrder.length === 0) {
                state.activeWorkspaceId = null;
                return null;
            }
            const created = createWorkspaceTab(null);
            state.workspaces.push(created);
            state.activeWorkspaceId = created.id;
        }
        let activeWs = state.activeWorkspaceId
            ? (state.workspaces.find(w => w.id === state.activeWorkspaceId) ?? null)
            : null;
        if (!activeWs) {
            activeWs = state.workspaces[0] ?? null;
            state.activeWorkspaceId = activeWs ? activeWs.id : null;
        }
        if (!activeWs) return null;

        const def = currentPresetDef();
        const count = def.cols * def.rows;
        activeWs.layoutPreset = state.layoutPreset;
        activeWs.slotSessionIds = Array.from({ length: count }, (_, i) => state.slotSessionIds[i] ?? null);
        activeWs.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, Math.max(0, count - 1));
        activeWs.zoomedSlotIndex = (
            count > 1
            && state.zoomedSlotIndex !== null
            && state.zoomedSlotIndex >= 0
            && state.zoomedSlotIndex < count
        ) ? state.zoomedSlotIndex : null;
        activeWs.collapsedSlots = count > 1
            ? [...state.collapsedSlots].filter(i => Number.isInteger(i) && i >= 0 && i < count).sort((a, b) => a - b)
            : [];
        activeWs.colWeights = [...state.colWeights];
        activeWs.rowWeights = [...state.rowWeights];
        return activeWs;
    }

    function compactWorkspaceLayout(ws: WorkspaceTab, preferredFocusSessionId: string | null = null): void {
        const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
        const curCount = def.cols * def.rows;
        const surviving: string[] = [];
        const seen = new Set<string>();
        for (const sid of ws.slotSessionIds) {
            if (sid && state.tabs.has(sid) && !seen.has(sid)) {
                seen.add(sid);
                surviving.push(sid);
            }
        }
        const prevFocusedSid = ws.slotSessionIds[ws.focusedSlotIndex] ?? null;
        const focusCandidate = preferredFocusSessionId && surviving.includes(preferredFocusSessionId)
            ? preferredFocusSessionId
            : (prevFocusedSid && surviving.includes(prevFocusedSid) ? prevFocusedSid : null);

        if (curCount <= 1) {
            ws.layoutPreset = '1x1';
            ws.colWeights = [1];
            ws.rowWeights = [1];
            ws.slotSessionIds = [surviving[0] ?? null];
            ws.focusedSlotIndex = 0;
            ws.zoomedSlotIndex = null;
            ws.collapsedSlots = [];
            return;
        }

        const targetPreset = smallestPresetForSessionCount(surviving.length, ws.layoutPreset);
        if (targetPreset !== ws.layoutPreset || surviving.length === 0) {
            const nextDef = LAYOUT_PRESET_MAP[targetPreset];
            const nextCount = nextDef.cols * nextDef.rows;
            ws.layoutPreset = targetPreset;
            ws.colWeights = equalWeights(nextDef.cols);
            ws.rowWeights = equalWeights(nextDef.rows);
            ws.slotSessionIds = Array.from({ length: nextCount }, (_, i) => surviving[i] ?? null);
            ws.zoomedSlotIndex = null;
            ws.collapsedSlots = [];
            if (focusCandidate && ws.slotSessionIds.includes(focusCandidate)) {
                ws.focusedSlotIndex = ws.slotSessionIds.indexOf(focusCandidate);
            } else {
                ws.focusedSlotIndex = 0;
            }
            return;
        }

        // Cannot shrink preset further (e.g. 2x2 with 3 remaining): keep layout and fix zoom/focus.
        if (ws.zoomedSlotIndex !== null && !ws.slotSessionIds[ws.zoomedSlotIndex]) {
            ws.zoomedSlotIndex = null;
        }
        if (!ws.slotSessionIds[ws.focusedSlotIndex]) {
            const firstOccupied = ws.slotSessionIds.findIndex(sid => Boolean(sid && state.tabs.has(sid)));
            ws.focusedSlotIndex = firstOccupied >= 0 ? firstOccupied : 0;
            ws.collapsedSlots = ws.collapsedSlots.filter(i => i !== ws.focusedSlotIndex);
        }
    }

    function resetLiveStateToSingleEmpty(): void {
        state.layoutPreset = '1x1';
        state.colWeights = [1];
        state.rowWeights = [1];
        state.slotSessionIds = [null];
        state.focusedSlotIndex = 0;
        state.zoomedSlotIndex = null;
        state.collapsedSlots.clear();
    }

    function sanitizeLoadedWorkspace(
        raw: unknown,
        seenWorkspaceIds: Set<string>,
        seenSessionIds: Set<string>
    ): WorkspaceTab | null {
        if (!raw || typeof raw !== 'object') return null;
        const rec = raw as Record<string, unknown>;
        const preset: LayoutPresetId = isLayoutPresetId(rec.layoutPreset) ? rec.layoutPreset : '1x1';
        const def = LAYOUT_PRESET_MAP[preset];
        const count = def.cols * def.rows;

        let id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : '';
        if (!id || seenWorkspaceIds.has(id)) {
            id = `ws-${state.nextWorkspaceSeq++}`;
            while (seenWorkspaceIds.has(id)) {
                id = `ws-${state.nextWorkspaceSeq++}`;
            }
        } else {
            const m = /^ws-(\d+)$/.exec(id);
            if (m) {
                const parsedNum = Number.parseInt(m[1], 10);
                if (Number.isFinite(parsedNum) && parsedNum >= state.nextWorkspaceSeq) {
                    state.nextWorkspaceSeq = parsedNum + 1;
                }
            }
        }
        seenWorkspaceIds.add(id);

        const rawSlots = Array.isArray(rec.slotSessionIds) ? rec.slotSessionIds : [];
        const slotSessionIds: Array<string | null> = Array.from({ length: count }, (_, i) => {
            const val = rawSlots[i];
            if (typeof val === 'string' && val.trim() && !seenSessionIds.has(val)) {
                seenSessionIds.add(val);
                return val;
            }
            return null;
        });

        const colWeights = normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT);
        const rowWeights = normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT);
        const focusedSlotIndex = clampNumber(
            typeof rec.focusedSlotIndex === 'number' && Number.isFinite(rec.focusedSlotIndex)
                ? Math.floor(rec.focusedSlotIndex)
                : 0,
            0,
            Math.max(0, count - 1)
        );
        const zoomedSlotIndex = (
            count > 1
            && typeof rec.zoomedSlotIndex === 'number'
            && Number.isInteger(rec.zoomedSlotIndex)
            && rec.zoomedSlotIndex >= 0
            && rec.zoomedSlotIndex < count
        ) ? rec.zoomedSlotIndex : null;

        const collapsedSet = new Set<number>();
        if (count > 1 && Array.isArray(rec.collapsedSlots)) {
            for (const item of rec.collapsedSlots) {
                if (typeof item === 'number' && Number.isInteger(item) && item >= 0 && item < count) {
                    collapsedSet.add(item);
                }
            }
        }
        if (collapsedSet.size >= count) collapsedSet.clear();

        const customName = sanitizeCustomName(rec.customName);

        return {
            id,
            ...(customName ? { customName } : {}),
            layoutPreset: preset,
            slotSessionIds,
            focusedSlotIndex,
            zoomedSlotIndex,
            collapsedSlots: [...collapsedSet].sort((a, b) => a - b),
            colWeights,
            rowWeights,
        };
    }

    function loadPersistedLayout(): void {
        try {
            const raw = localStorage.getItem(STORAGE_LAYOUT_KEY);
            if (!raw) return;
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return;
            const rec = parsed as Record<string, unknown>;

            if (rec.version === 2 && Array.isArray(rec.workspaces)) {
                const seenWorkspaceIds = new Set<string>();
                const seenSessionIds = new Set<string>();
                const loaded: WorkspaceTab[] = [];
                for (const item of rec.workspaces) {
                    const ws = sanitizeLoadedWorkspace(item, seenWorkspaceIds, seenSessionIds);
                    if (ws) loaded.push(ws);
                }
                state.workspaces = loaded;
                state.legacyHydratePending = false;
                if (loaded.length > 0) {
                    const wantedActive = typeof rec.activeWorkspaceId === 'string' ? rec.activeWorkspaceId : null;
                    const activeWs = (wantedActive && loaded.find(w => w.id === wantedActive)) || loaded[0];
                    loadWorkspaceIntoState(activeWs);
                } else {
                    state.activeWorkspaceId = null;
                    resetLiveStateToSingleEmpty();
                }
                return;
            }

            // Migrate legacy v1 ({ preset, colWeights, rowWeights, slotSessionIds? }) into a single WorkspaceTab
            const preset: LayoutPresetId = isLayoutPresetId(rec.preset) ? rec.preset : '1x1';
            const def = LAYOUT_PRESET_MAP[preset];
            const count = def.cols * def.rows;
            const rawSlots = Array.isArray(rec.slotSessionIds) ? rec.slotSessionIds : [];
            const seenSessionIds = new Set<string>();
            const slotSessionIds: Array<string | null> = Array.from({ length: count }, (_, i) => {
                const val = rawSlots[i];
                if (typeof val === 'string' && val.trim() && !seenSessionIds.has(val)) {
                    seenSessionIds.add(val);
                    return val;
                }
                return null;
            });
            const migrated: WorkspaceTab = {
                id: `ws-${state.nextWorkspaceSeq++}`,
                layoutPreset: preset,
                slotSessionIds,
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT),
                rowWeights: normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT),
            };
            state.workspaces = [migrated];
            state.legacyHydratePending = slotSessionIds.every(s => !s);
            loadWorkspaceIntoState(migrated);
        } catch {
            state.workspaces = [];
            state.activeWorkspaceId = null;
            state.legacyHydratePending = false;
            resetLiveStateToSingleEmpty();
        }
    }

    function persistLayout(): void {
        try {
            if (state.activeWorkspaceId) {
                syncActiveWorkspaceFromState();
            }
            const payload: PersistedWorkspaceStateV2 = {
                version: 2,
                activeWorkspaceId: state.activeWorkspaceId,
                workspaces: state.workspaces.map(ws => ({
                    id: ws.id,
                    ...(ws.customName ? { customName: ws.customName } : {}),
                    layoutPreset: ws.layoutPreset,
                    slotSessionIds: [...ws.slotSessionIds],
                    focusedSlotIndex: ws.focusedSlotIndex,
                    zoomedSlotIndex: ws.zoomedSlotIndex,
                    collapsedSlots: [...ws.collapsedSlots],
                    colWeights: ws.colWeights.map(w => Number(w.toFixed(6))),
                    rowWeights: ws.rowWeights.map(w => Number(w.toFixed(6))),
                })),
            };
            localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(payload));
        } catch {
            // Ignore storage quota or private mode errors
        }
        actions.saveWorkspaceSnapshot?.();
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
        if (actions.isNativeRendererActive()) {
            actions.sendNativeTerminalAction({
                slotId: actions.getFocusedNativeSlotId() ?? undefined,
                sessionId: tab.id,
                action: 'scroll_to_bottom',
            });
            return;
        }
        pinTabToBottom(tab);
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
        const isExplicitSlot = typeof targetSlotIndex === 'number' || state.pendingTargetSlotIndex !== null;
        const multi = def.cols * def.rows > 1 && isExplicitSlot;
        const resolvedSlot = clampNumber(
            targetSlotIndex ?? state.pendingTargetSlotIndex ?? state.focusedSlotIndex,
            0,
            Math.max(0, def.cols * def.rows - 1)
        );

        if (!multi && !(def.cols * def.rows > 1)) {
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
        } else if (multi) {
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
            if (!tab.wasAtBottomBeforeGeometry && tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== dom.parkingEl) {
                const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
                if (viewportEl) {
                    tab.savedScrollTop = viewportEl.scrollTop;
                }
            } else if (tab.wasAtBottomBeforeGeometry) {
                tab.savedScrollTop = null;
            }
        }
    }

    function syncScrollToBottomButton(
        tab: TabEntry | null | undefined,
        opts: { clearNewOutput?: boolean } = {}
    ): void {
        if (!tab || tab.disposed) return;
        if (opts.clearNewOutput) {
            tab.scrollToBottomHasNewOutput = false;
        }
        const nativeActive = actions.isNativeRendererActive();
        const buf = tab.term?.buffer?.active;
        const isAlternate = buf?.type === 'alternate';
        const atBottom = !buf || isTerminalAtBottom(tab.term, 2);
        if (nativeActive || (!isAlternate && atBottom)) {
            tab.scrollToBottomHasNewOutput = false;
        }
        const shouldShow = Boolean(!nativeActive && tab.term && !isAlternate && !atBottom);
        const hasNewOutput = shouldShow && tab.scrollToBottomHasNewOutput;

        if (
            tab.scrollToBottomVisible === shouldShow
            && tab.scrollToBottomRenderedNewOutput === hasNewOutput
        ) {
            return;
        }

        tab.scrollToBottomVisible = shouldShow;
        tab.scrollToBottomRenderedNewOutput = hasNewOutput;
        const btn = tab.scrollToBottomBtn;
        btn.hidden = !shouldShow;
        btn.dataset.visible = String(shouldShow);
        btn.dataset.newOutput = String(hasNewOutput);
        const labelText = hasNewOutput ? '有新输出' : '回到底部';
        if (tab.scrollToBottomLabelEl.textContent !== labelText) {
            tab.scrollToBottomLabelEl.textContent = labelText;
        }
        const ariaLabel = hasNewOutput ? '有新输出，点击回到底部' : '回到底部';
        btn.setAttribute('aria-label', ariaLabel);
        btn.title = ariaLabel;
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
        syncScrollToBottomButton(tab, { clearNewOutput: true });
    }

    function applyPostGeometryPinAndFit(forceResize: boolean, forceFocusedBottom = false): void {
        if (!state.isPageVisible) return;
        if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync({ immediate: true });
            return;
        }
        const focusedId = getFocusedSessionIdForPreview();
        const now = performance.now();
        const restoreScrollList: Array<{ tab: TabEntry; scrollTop: number }> = [];
        for (const sid of displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed || !tab.term) continue;
            const shouldPin = tab.wasAtBottomBeforeGeometry
                || (forceFocusedBottom && sid === focusedId)
                || (tab.savedScrollTop === null && isTerminalAtBottom(tab.term, 2));
            const savedTop = tab.savedScrollTop;
            tab.wasAtBottomBeforeGeometry = false;
            tab.savedScrollTop = null;
            if (shouldPin) {
                tab.pinBottomUntil = Math.max(tab.pinBottomUntil, now + PIN_BOTTOM_WINDOW_MS);
            } else if (savedTop !== null) {
                restoreScrollList.push({ tab, scrollTop: savedTop });
            }
        }
        fitVisibleTabs(forceResize, true);
        const restoreSavedScroll = (): void => {
            const ts = performance.now();
            for (const { tab, scrollTop } of restoreScrollList) {
                if (tab.disposed || !tab.term || tab.pinBottomUntil > ts) continue;
                const viewportEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
                if (viewportEl) {
                    viewportEl.scrollTop = scrollTop;
                }
                const core = (tab.term as unknown as {
                    _core?: { viewport?: { syncScrollArea?: (immediate?: boolean) => void } };
                })._core;
                core?.viewport?.syncScrollArea?.(true);
            }
        };
        const pinDisplayed = (): void => {
            const ts = performance.now();
            for (const sid of displayedSessionIds()) {
                const tab = state.tabs.get(sid);
                if (tab && !tab.disposed && tab.term && tab.pinBottomUntil > ts) {
                    pinTabToBottom(tab);
                }
            }
        };
        const syncDisplayedScrollButtons = (): void => {
            for (const sid of displayedSessionIds()) {
                const tab = state.tabs.get(sid);
                if (tab && !tab.disposed) {
                    syncScrollToBottomButton(tab);
                }
            }
        };
        pinDisplayed();
        restoreSavedScroll();
        syncDisplayedScrollButtons();
        requestAnimationFrame(() => {
            pinDisplayed();
            restoreSavedScroll();
            syncDisplayedScrollButtons();
        });
    }

    function fitTab(
        tab: TabEntry | null | undefined,
        sendResize = true,
        forceResize = false,
        opts: { redraw?: boolean } = {}
    ): void {
        if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync();
            return;
        }
        if (!tab || tab.disposed || !tab.fitAddon || !tab.term || !tab.paneEl || !tab.paneInnerEl) return;
        if (tab.awaitingReplay) return;
        if (!state.isPageVisible || !isTabDisplayed(tab.id)) return;
        if (isGeometrySuspended()) return;
        if (tab.paneEl.offsetWidth < 40 || tab.paneEl.offsetHeight < 40) return;
        try {
            const innerRect = tab.paneInnerEl.getBoundingClientRect();
            if (innerRect.width < 40 || innerRect.height < 40) return;

            const shouldRedraw = Boolean(opts.redraw || tab.pendingRedrawOnFit) && tab.session.status === 'running';

            if (
                !forceResize
                && !shouldRedraw
                && tab.lastInnerWidth > 0
                && tab.lastInnerHeight > 0
                && tab.lastFontSize === state.currentTermFontSize
                && Math.abs(innerRect.width - tab.lastInnerWidth) < 1
                && Math.abs(innerRect.height - tab.lastInnerHeight) < 1
                && tab.lastCols === tab.term.cols
                && tab.lastRows === tab.term.rows
            ) {
                syncScrollToBottomButton(tab);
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
            if (sendResize && finalCols > 0 && finalRows > 0 && (forceResize || sizeChanged || shouldRedraw)) {
                const payload: TerminalWsOutgoingMessage = shouldRedraw
                    ? { type: 'resize', cols: finalCols, rows: finalRows, redraw: true }
                    : { type: 'resize', cols: finalCols, rows: finalRows };
                if (actions.sendWsJson(tab, payload)) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                    tab.pendingRedrawOnFit = false;
                } else if (state.api && !state.remoteMode && !tab.hostDisconnected) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                    void state.api(
                        apiPathForHost(
                            tab.hostId,
                            `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/resize`
                        ),
                        {
                            cols: finalCols,
                            rows: finalRows,
                        }
                    ).catch(() => {
                        if (tab.lastCols === finalCols && tab.lastRows === finalRows) {
                            tab.lastCols = 0;
                            tab.lastRows = 0;
                        }
                    });
                }
            }
            syncScrollToBottomButton(tab);
        } catch {
            // Layout not ready yet
        }
    }

    function fitVisibleTabs(forceResize = false, sendResize = true): void {
        if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync();
            return;
        }
        if (!state.isPageVisible || isGeometrySuspended()) return;
        for (const sid of displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (tab) fitTab(tab, sendResize, forceResize);
        }
    }

    function scheduleFitVisible(): void {
        if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync();
            return;
        }
        if (isGeometrySuspended()) return;
        window.clearTimeout(state.resizeDebounceTimer);
        state.resizeDebounceTimer = window.setTimeout(() => {
            if (!isGeometrySuspended()) {
                fitVisibleTabs(false, true);
            }
        }, 70);
    }

    loadPersistedLayout();

    actions.createWorkspaceTab = createWorkspaceTab;
    actions.workspaceSessionIds = workspaceSessionIds;
    actions.findWorkspaceBySessionId = findWorkspaceBySessionId;
    actions.syncActiveWorkspaceFromState = syncActiveWorkspaceFromState;
    actions.loadWorkspaceIntoState = loadWorkspaceIntoState;
    actions.compactWorkspaceLayout = compactWorkspaceLayout;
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
    actions.syncScrollToBottomButton = syncScrollToBottomButton;
    actions.applyPostGeometryPinAndFit = applyPostGeometryPinAndFit;
    actions.fitTab = fitTab;
    actions.fitVisibleTabs = fitVisibleTabs;
    actions.scheduleFitVisible = scheduleFitVisible;
    actions.getFocusedSessionIdForPreview = getFocusedSessionIdForPreview;
    actions.scrollFocusedToBottomForPreview = scrollFocusedToBottomForPreview;
}
