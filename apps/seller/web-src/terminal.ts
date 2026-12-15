import type {
    ApiCallFn,
    NotifyFn,
    QuickLaunchPickerItem,
    QuickLaunchState,
    QuickLaunchToolId,
    TerminalAgentState,
    TerminalCallbacks,
    TerminalSessionSummary,
    XtermFitAddon,
    XtermTerminal,
} from './types';
import {
    createTerminalFileLinkProvider,
    createTerminalPreviewController,
    detectTerminalFilePaths,
    stripAnsiForPathScan,
    type TerminalPreviewController,
} from './terminal-preview';
import {
    attachTerminalImeController,
    type TerminalImeController,
} from './terminal-ime';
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
    type ShortcutsConfig,
} from './shortcuts';

type SellerTerminalApiClient = ApiCallFn;

interface ApiErrorLike {
    message?: string;
    status?: number;
    code?: string;
    egress_reason?: string;
}

interface BannerMeta {
    code?: string;
    egress_reason?: string;
}

interface TerminalRuntimeCallbacks extends TerminalCallbacks {
    openLauncher?: () => void;
    openTerminalPage?: () => void;
    openEgress?: () => void;
    getCatEgressUrl?: () => string;
}

interface TerminalSession extends TerminalSessionSummary {
    tool_kind?: string;
    model_id?: string | null;
    cross_pool_auto?: boolean;
    pinned_canonical_id?: string | null;
    skip_permissions?: boolean;
    proxy_tier?: string;
    proxy_region?: string;
    agent_state?: TerminalAgentState | string;
    last_line?: string | null;
    last_output_at?: string;
    unread_since?: string | number | null;
    kitty_keyboard_active?: boolean;
}

type JumpFilterId = 'all' | 'blocked' | 'done' | 'working';

type JumpPaletteEntry =
    | {
        kind: 'session';
        id: string;
        session: TerminalSession;
        state: TerminalAgentState;
    }
    | {
        kind: 'action';
        action: 'new-shell' | 'quick-launch';
        symbol: string;
        label: string;
        hint: string;
        keywords: string;
    };

interface TerminalProxyStatus {
    available?: boolean;
    running?: boolean;
    starting?: boolean;
    ready?: boolean;
    egress_reason?: string;
    tier?: string;
    region?: string;
    note?: string;
}

interface TerminalTicketResponse {
    ticket?: string;
}

interface TerminalSessionsListResponse {
    sessions?: TerminalSession[];
}

interface TerminalWsOutgoingMessage {
    type: 'input' | 'resize';
    data?: string;
    cols?: number;
    rows?: number;
}

interface TerminalWsIncomingMessage {
    type?: string;
    session?: Partial<TerminalSession>;
    code?: number | null;
    message?: string;
}

interface XtermTheme {
    background: string;
    foreground: string;
    cursor: string;
    cursorAccent: string;
    selectionBackground: string;
    black: string;
    red: string;
    green: string;
    yellow: string;
    blue: string;
    magenta: string;
    cyan: string;
    white: string;
    brightBlack: string;
    brightRed: string;
    brightGreen: string;
    brightYellow: string;
    brightBlue: string;
    brightMagenta: string;
    brightCyan: string;
    brightWhite: string;
}

interface TabEntry {
    id: string;
    session: TerminalSession;
    paneEl: HTMLDivElement;
    paneInnerEl: HTMLDivElement;
    term: XtermTerminal | null;
    fitAddon: XtermFitAddon | null;
    ws: WebSocket | null;
    wsConnectTimer: number;
    connecting: boolean;
    hasConnectedOnce: boolean;
    suspended: boolean;
    disconnected: boolean;
    reconnectTimer: number;
    stableOpenTimer: number;
    reconnectAttempts: number;
    imeController: TerminalImeController | null;
    cleanupListeners: (() => void) | null;
    pendingInput: string[];
    pendingInputBytes: number;
    pendingInputOverflow: boolean;
    lastCols: number;
    lastRows: number;
    lastInnerWidth: number;
    lastInnerHeight: number;
    lastFontSize: number;
    kittyKeyboardActive: boolean;
    pinBottomUntil: number;
    wasAtBottomBeforeGeometry: boolean;
    outputBytes: number;
    outputDecoder: TextDecoder;
    outputLineBuf: string;
    outputLineFlushTimer: number;
    exitNoticeShown: boolean;
    unread: boolean;
    disposed: boolean;
}

type LayoutPresetId = '1x1' | '1x2' | '2x1' | '2x2' | '2x3' | '3x3';

interface LayoutPresetDef {
    readonly id: LayoutPresetId;
    readonly label: string;
    readonly cols: number;
    readonly rows: number;
    readonly dimText: string;
}

interface PersistedLayoutState {
    preset: LayoutPresetId;
    colWeights: number[];
    rowWeights: number[];
}

interface SlotNode {
    index: number;
    col: number;
    row: number;
    slotEl: HTMLDivElement;
    headEl: HTMLDivElement;
    metaEl: HTMLDivElement;
    dotEl: HTMLSpanElement;
    titleEl: HTMLSpanElement;
    statePillEl: HTMLSpanElement;
    proxyEl: HTMLButtonElement;
    collapseBtn: HTMLButtonElement;
    zoomBtn: HTMLButtonElement;
    restartBtn: HTMLButtonElement;
    clearBtn: HTMLButtonElement;
    closeBtn: HTMLButtonElement;
    railBtn: HTMLButtonElement;
    railChevronEl: HTMLSpanElement;
    railDotEl: HTMLSpanElement;
    railTitleEl: HTMLSpanElement;
    bodyEl: HTMLDivElement;
    emptyEl: HTMLDivElement;
    emptyNewBtn: HTMLButtonElement;
    emptyLauncherBtn: HTMLButtonElement;
    emptyAttachWrapEl: HTMLDivElement;
    mountedSessionId: string | null;
}

interface SplitterNode {
    kind: 'col' | 'row' | 'corner';
    colIndex: number;
    rowIndex: number;
    el: HTMLDivElement;
}

const LAYOUT_PRESETS: readonly LayoutPresetDef[] = [
    { id: '1x1', label: '单屏', cols: 1, rows: 1, dimText: '1×1' },
    { id: '1x2', label: '左右双屏', cols: 2, rows: 1, dimText: '1×2' },
    { id: '2x1', label: '上下双屏', cols: 1, rows: 2, dimText: '2×1' },
    { id: '2x2', label: '四宫格', cols: 2, rows: 2, dimText: '2×2' },
    { id: '2x3', label: '六宫格', cols: 3, rows: 2, dimText: '2×3' },
    { id: '3x3', label: '九宫格', cols: 3, rows: 3, dimText: '3×3' },
];

const LAYOUT_PRESET_MAP: Record<LayoutPresetId, LayoutPresetDef> = {
    '1x1': LAYOUT_PRESETS[0],
    '1x2': LAYOUT_PRESETS[1],
    '2x1': LAYOUT_PRESETS[2],
    '2x2': LAYOUT_PRESETS[3],
    '2x3': LAYOUT_PRESETS[4],
    '3x3': LAYOUT_PRESETS[5],
};

function isLayoutPresetId(value: unknown): value is LayoutPresetId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LAYOUT_PRESET_MAP, value);
}

function equalWeights(count: number): number[] {
    const safeCount = Math.max(1, Math.floor(count));
    const unit = 1 / safeCount;
    return Array.from({ length: safeCount }, () => unit);
}

function normalizeWeights(raw: unknown, count: number, minWeight: number): number[] {
    const safeCount = Math.max(1, Math.floor(count));
    if (safeCount === 1) return [1];
    if (!Array.isArray(raw) || raw.length !== safeCount) {
        return equalWeights(safeCount);
    }
    const nums = raw.map(v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : NaN));
    if (nums.some(v => !Number.isFinite(v))) {
        return equalWeights(safeCount);
    }
    const sum = nums.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(sum) || sum <= 0) {
        return equalWeights(safeCount);
    }
    const normalized = nums.map(v => v / sum);
    const maxMin = Math.min(minWeight, 1 / (safeCount + 0.5));
    const clamped = normalized.map(v => Math.max(maxMin, v));
    const clampedSum = clamped.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(clampedSum) || clampedSum <= 0) {
        return equalWeights(safeCount);
    }
    return clamped.map(v => v / clampedSum);
}

function clampNumber(value: number, min: number, max: number): number {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
}

function presetGridSvg(cols: number, rows: number): string {
    const x = 2;
    const y = 2.5;
    const w = 14;
    const h = 13;
    const lines: string[] = [];
    for (let c = 1; c < cols; c++) {
        const lx = (x + (w * c) / cols).toFixed(2);
        lines.push(`<line x1="${lx}" y1="${y}" x2="${lx}" y2="${y + h}"/>`);
    }
    for (let r = 1; r < rows; r++) {
        const ly = (y + (h * r) / rows).toFixed(2);
        lines.push(`<line x1="${x}" y1="${ly}" x2="${x + w}" y2="${ly}"/>`);
    }
    return (
        '<svg class="term-layout-glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">' +
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/>` +
        lines.join('') +
        '</svg>'
    );
}

const SLOT_ICONS = {
    collapse:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M9 4v16M15 9l-3 3 3 3"/>' +
        '</svg>',
    chevronRight:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="m9 6 6 6-6 6"/>' +
        '</svg>',
    chevronLeft:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="m15 6-6 6 6 6"/>' +
        '</svg>',
    chevronDown:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="m6 9 6 6 6-6"/>' +
        '</svg>',
    chevronUp:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="m6 15 6-6 6 6"/>' +
        '</svg>',
    expand:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7"/>' +
        '</svg>',
    restore:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7"/>' +
        '</svg>',
    restart:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M5 9a8 8 0 1 1 1 8M5 4v5h5"/><path d="m11 9 5 3-5 3V9Z"/>' +
        '</svg>',
    clear:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M4 7h16M7 12h10M10 17h4"/>' +
        '</svg>',
    close:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M6 6l12 12M18 6 6 18"/>' +
        '</svg>',
    plus:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M12 5v14M5 12h14"/>' +
        '</svg>',
    play:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="M8 5v14l11-7L8 5Z"/>' +
        '</svg>',
    check:
        '<svg class="term-layout-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<path d="m5 12 4 4L19 6"/>' +
        '</svg>',
} as const;

function asApiError(err: unknown): ApiErrorLike {
    if (err && typeof err === 'object') {
        return err as ApiErrorLike;
    }
    return { message: String(err) };
}

function errorMessage(err: unknown): string {
    const info = asApiError(err);
    return info.message || String(err);
}

interface XtermCoreBufferCell {
    hasExtendedAttrs?(): boolean;
    extended?: { urlId?: number };
}

interface XtermCoreBufferLine {
    loadCell?(x: number, cell: XtermCoreBufferCell): void;
}

interface XtermCoreAccess {
    screenElement?: HTMLElement;
    coreMouseService?: { areMouseEventsActive?: boolean };
    _mouseService?: {
        getCoords?(
            ev: MouseEvent,
            element: HTMLElement,
            cols: number,
            rows: number
        ): [number, number] | undefined;
    };
    _bufferService?: {
        buffer?: {
            lines?: { get?(index: number): XtermCoreBufferLine | undefined };
            getNullCell?(): XtermCoreBufferCell;
        };
    };
    _oscLinkService?: {
        getLinkData?(linkId: number): { uri?: string } | undefined;
    };
}

interface ResolvedTerminalLink {
    kind: 'url' | 'file';
    target: string;
}

const TERMINAL_WEB_LINK_RE = /(https?|HTTPS?):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;

function isXtermMouseTrackingActive(term: XtermTerminal): boolean {
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    if (core?.coreMouseService?.areMouseEventsActive) return true;
    if (term.modes?.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none') return true;
    return Boolean(term.element?.classList.contains('enable-mouse-events'));
}

function getBufferCoordsFromMouseEvent(
    term: XtermTerminal,
    paneInnerEl: HTMLElement,
    ev: MouseEvent
): { col: number; bufferRow: number } | null {
    const active = term.buffer?.active;
    if (!active || term.cols <= 0 || term.rows <= 0) return null;
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    const screenEl = core?.screenElement ?? paneInnerEl.querySelector<HTMLElement>('.xterm-screen');
    if (!screenEl) return null;
    const coords = core?._mouseService?.getCoords?.(ev, screenEl, term.cols, term.rows);
    let col0: number;
    let row0: number;
    if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
        col0 = Math.max(0, Math.min(term.cols - 1, coords[0] - 1));
        row0 = Math.max(0, Math.min(term.rows - 1, coords[1] - 1));
    } else {
        const rect = screenEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        col0 = Math.max(0, Math.min(term.cols - 1, Math.floor(((ev.clientX - rect.left) / rect.width) * term.cols)));
        row0 = Math.max(0, Math.min(term.rows - 1, Math.floor(((ev.clientY - rect.top) / rect.height) * term.rows)));
    }
    return { col: col0, bufferRow: active.viewportY + row0 };
}

function mapJoinedOffsetToBufferPos(
    term: XtermTerminal,
    startLine: number,
    startCol: number,
    offset: number
): [number, number] {
    const active = term.buffer?.active;
    if (!active) return [-1, -1];
    const cell = active.getNullCell();
    let lineIdx = startLine;
    let col = startCol;
    let remaining = offset;
    while (remaining > 0) {
        const line = active.getLine(lineIdx);
        if (!line) return [-1, -1];
        for (let x = col; x < line.length; x++) {
            line.getCell(x, cell);
            const chars = cell.getChars();
            if (cell.getWidth()) {
                remaining -= chars.length || 1;
                if (x === line.length - 1 && chars === '') {
                    const nextLine = active.getLine(lineIdx + 1);
                    if (nextLine && nextLine.isWrapped) {
                        nextLine.getCell(0, cell);
                        if (cell.getWidth() === 2) remaining += 1;
                    }
                }
            }
            if (remaining < 0) return [lineIdx, x];
            if (remaining === 0) return [lineIdx, x + 1];
        }
        lineIdx += 1;
        col = 0;
    }
    return [lineIdx, col];
}

function isCellInRange(
    row: number,
    col: number,
    sRow: number,
    sCol: number,
    eRow: number,
    eCol: number
): boolean {
    if (row < sRow || row > eRow) return false;
    if (row === sRow && col < sCol) return false;
    if (row === eRow && col >= eCol) return false;
    return true;
}

function resolveTerminalLinkAtPointer(
    term: XtermTerminal,
    paneInnerEl: HTMLElement,
    ev: MouseEvent
): ResolvedTerminalLink | null {
    const pos = getBufferCoordsFromMouseEvent(term, paneInnerEl, ev);
    if (!pos) return null;
    const { col, bufferRow } = pos;

    // 1. Check OSC 8 hyperlink directly on the clicked cell
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    const rawBuf = core?._bufferService?.buffer;
    const rawLine = rawBuf?.lines?.get?.(bufferRow);
    const cellData = rawBuf?.getNullCell?.();
    if (rawLine?.loadCell && cellData) {
        rawLine.loadCell(col, cellData);
        const urlId = cellData.hasExtendedAttrs?.() ? cellData.extended?.urlId : 0;
        if (urlId) {
            const uri = core?._oscLinkService?.getLinkData?.(urlId)?.uri?.trim();
            if (uri && /^https?:\/\//i.test(uri)) {
                return { kind: 'url', target: uri };
            }
        }
    }

    // 2. Gather wrapped buffer lines around bufferRow for plain URL / file path detection
    const active = term.buffer?.active;
    const curLine = active?.getLine(bufferRow);
    if (!active || !curLine) return null;
    const lines: string[] = [];
    let startLine = bufferRow;
    const curText = curLine.translateToString(true);
    if (curLine.isWrapped && curText[0] !== ' ') {
        let up = bufferRow;
        let budget = 0;
        let prev = active.getLine(--up);
        while (prev && budget < 2048) {
            const s = prev.translateToString(true);
            budget += s.length;
            lines.push(s);
            startLine = up;
            if (!prev.isWrapped || s.includes(' ')) break;
            prev = active.getLine(--up);
        }
        lines.reverse();
    }
    lines.push(curText);
    let down = bufferRow;
    let budget = 0;
    let next = active.getLine(++down);
    while (next && next.isWrapped && budget < 2048) {
        const s = next.translateToString(true);
        budget += s.length;
        lines.push(s);
        if (s.includes(' ')) break;
        next = active.getLine(++down);
    }
    const joined = lines.join('');

    // 2a. Plain http(s):// URLs
    TERMINAL_WEB_LINK_RE.lastIndex = 0;
    let urlMatch: RegExpExecArray | null;
    while ((urlMatch = TERMINAL_WEB_LINK_RE.exec(joined)) !== null) {
        const uri = urlMatch[0];
        const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, urlMatch.index);
        const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, uri.length);
        if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
            return { kind: 'url', target: uri };
        }
    }

    // 2b. File paths
    for (const item of detectTerminalFilePaths(joined)) {
        const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, item.index);
        const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, item.length);
        if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
            return { kind: 'file', target: item.path };
        }
    }

    return null;
}

function initTerminal(): void {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const root = byId('terminal-workspace');
    if (!root) return;

    const tabBarEl = byId('term-tabbar');
    const tabListEl = byId('term-tab-list');
    const jumpBtn = byId<HTMLButtonElement>('term-jump-btn');
    const quickLaunchBtn = byId<HTMLButtonElement>('term-quick-launch-btn');
    const newShellBtn = byId<HTMLButtonElement>('term-new-shell');
    const zoomRestoreBtn = byId<HTMLButtonElement>('term-zoom-restore');
    const layoutSwitcherEl = byId('term-layout-switcher');
    const layoutBtn = byId<HTMLButtonElement>('term-layout-btn');
    const layoutMenuEl = byId('term-layout-menu');
    const filesBtn = byId<HTMLButtonElement>('term-files-btn');
    const infoBarEl = byId('term-infobar');
    const infoStatePillEl = byId<HTMLSpanElement>('term-info-state-pill');
    const infoCwdEl = byId('term-info-cwd');
    const infoProxyBadgeEl = byId<HTMLButtonElement>('term-info-proxy-badge');
    const proxyPopoverEl = byId<HTMLDivElement>('term-proxy-popover');
    const restartBtn = byId<HTMLButtonElement>('term-action-restart');
    const clearBtn = byId<HTMLButtonElement>('term-action-clear');
    const closeBtn = byId<HTMLButtonElement>('term-action-close');
    const workspaceBodyEl = byId('term-workspace-body');
    const rawStageEl = byId('term-stage');
    const emptyEl = byId('term-empty');
    const emptyNewShellBtn = byId<HTMLButtonElement>('term-empty-new-shell');
    const emptyLauncherBtn = byId<HTMLButtonElement>('term-empty-open-launcher');
    const statusBannerEl = byId('term-status-banner');
    const jumpPaletteEl = byId('term-jump-palette');
    const jumpBackdropEl = jumpPaletteEl?.querySelector<HTMLElement>('.term-jp-backdrop') ?? null;
    const jumpInputEl = byId<HTMLInputElement>('term-jp-input');
    const jumpFiltersEl = byId('term-jp-filters');
    const jumpListEl = byId('term-jp-list');
    const attentionToastEl = byId('term-attention-toast');
    const qlOverlayEl = byId('term-quick-launch');
    const qlBackdropEl = qlOverlayEl?.querySelector<HTMLElement>('.term-ql-backdrop') ?? null;
    const qlTitleEl = byId('term-ql-title');
    const qlCloseBtn = byId<HTMLButtonElement>('term-ql-close');
    const qlToolsEl = byId('term-ql-tools');
    const qlDirInput = byId<HTMLInputElement>('term-ql-dir');

    const isMac = isMacPlatform();
    let shortcutsConfig: ShortcutsConfig = loadShortcutsConfig(isMac);
    let currentTermFontSize = loadTerminalFontSize();

    function syncShortcutTooltips(): void {
        const jumpLabel = formatShortcutBinding(shortcutsConfig.bindings.jump_palette, isMac);
        const qlLabel = formatShortcutBinding(shortcutsConfig.bindings.quick_launch, isMac);
        const newTabLabel = formatShortcutBinding(shortcutsConfig.bindings.new_terminal_tab, isMac);
        const zoomLabel = formatShortcutBinding(shortcutsConfig.bindings.toggle_zoom, isMac);
        const clearLabel = formatShortcutBinding(shortcutsConfig.bindings.clear_terminal, isMac);

        if (jumpBtn) {
            const text = `快速跳转窗格 (${jumpLabel})`;
            jumpBtn.title = text;
            jumpBtn.setAttribute('aria-label', text);
        }
        if (quickLaunchBtn) {
            const text = `启动 AI 工具 (${qlLabel})`;
            quickLaunchBtn.title = text;
            quickLaunchBtn.setAttribute('aria-label', text);
        }
        if (newShellBtn) {
            const text = shortcutsConfig.newTabAction === 'shell'
                ? `新建 Shell 会话 (${newTabLabel})`
                : '新建 Shell 会话';
            newShellBtn.title = text;
            newShellBtn.setAttribute('aria-label', text);
        }
        if (zoomRestoreBtn) {
            zoomRestoreBtn.title = `还原分屏布局 (${zoomLabel})`;
        }
        if (clearBtn) {
            clearBtn.title = `清屏 (${clearLabel})`;
        }
        for (const node of slotNodes) {
            const isZoomed = zoomedSlotIndex === node.index;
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
        if (ev.button !== 0) return;
        if (ev.target instanceof Element && ev.target.closest('.term-pane')) {
            mouseDownInTerminal = true;
        }
    }, true);

    document.addEventListener('mousemove', ev => {
        if (mouseDownInTerminal && (ev.buttons & 1) === 0) {
            finishStuckTerminalSelection();
        }
    }, true);

    document.addEventListener('mouseup', () => {
        if (!dispatchingSyntheticMouseUp) {
            mouseDownInTerminal = false;
        }
    }, true);

    window.addEventListener('blur', () => {
        finishStuckTerminalSelection();
    });

    window.addEventListener('pointercancel', () => {
        finishStuckTerminalSelection();
    });
    const qlChooseDirBtn = byId<HTMLButtonElement>('term-ql-choose-dir');
    const qlRecentDirsEl = byId('term-ql-recent-dirs');
    const qlModelLabel = byId<HTMLLabelElement>('term-ql-model-label');
    const qlModelPickerWrap = byId('term-ql-model-picker');
    const qlModelTrigger = byId<HTMLButtonElement>('term-ql-model-trigger');
    const qlModelNameEl = byId('term-ql-model-name');
    const qlModelSourceEl = byId('term-ql-model-source');
    const qlModelPanel = byId('term-ql-model-panel');
    const qlModelSearch = byId<HTMLInputElement>('term-ql-model-search');
    const qlModelResults = byId('term-ql-model-results');
    const qlCliMissingEl = byId('term-ql-cli-missing');
    const qlCliMissingText = byId('term-ql-cli-missing-text');
    const qlCliInstallBtn = byId<HTMLButtonElement>('term-ql-cli-install-btn');
    const qlErrorEl = byId('term-ql-error');
    const qlSkipPermissionsBox = byId<HTMLLabelElement>('term-ql-skip-permissions-box');
    const qlSkipPermissionsToggle = byId<HTMLInputElement>('term-ql-skip-permissions');
    const qlOpenLauncherBtn = byId<HTMLButtonElement>('term-ql-open-launcher');
    const qlCancelBtn = byId<HTMLButtonElement>('term-ql-cancel');
    const qlSubmitBtn = byId<HTMLButtonElement>('term-ql-submit');

    if (!rawStageEl) return;
    const stageEl: HTMLElement = rawStageEl;

    // Hidden parking container keeps off-grid xterm panes alive without polluting #term-stage grid tracks.
    const parkingEl = document.createElement('div');
    parkingEl.className = 'term-pane-parking';
    parkingEl.hidden = true;
    parkingEl.setAttribute('aria-hidden', 'true');
    root.append(parkingEl);

    const STORAGE_TERMINAL_DEFAULT_PROXY_KEY = 'modelcat.terminal.defaultProxy';
    const LEGACY_STORAGE_USE_FIXED_EGRESS_KEY = 'modelcat.launcher.useFixedEgress';
    const LEGACY_STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
    const STORAGE_LAYOUT_KEY = 'modelcat.terminal.layout.v1';
    const TERM_FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, Monaco, "PingFang SC", monospace';
    const TERM_FONT_SIZE = 13;
    const TERM_LINE_HEIGHT = 1.28;
    const TERM_PANE_PAD_X = 32;
    const TERM_PANE_PAD_Y = 20;
    const TERM_MULTIPANE_PAD_X = 20;
    const TERM_MULTIPANE_PAD_Y = 12;
    const TERM_SLOT_HEAD_HEIGHT = 26;
    const TERM_CHROME_HEIGHT = 64;
    const MIN_PANE_WIDTH_PX = 140;
    const MIN_PANE_HEIGHT_PX = 100;
    const MIN_COL_WEIGHT = 0.14;
    const MIN_ROW_WEIGHT = 0.15;
    const TERM_SLOT_DRAG_MIME = 'application/x-modelcat-term-slot';
    const CLOSE_SHORTCUT_DEDUP_MS = 150;
    let qlDirPicking = false;

    let api: SellerTerminalApiClient | null = null;
    let notify: NotifyFn = () => {};
    let callbacks: TerminalRuntimeCallbacks = {};
    let isPageVisible = false;
    let activeSessionId: string | null = null;
    let sessionsOrder: string[] = [];
    const tabs = new Map<string, TabEntry>();
    const closingSessionIds = new Set<string>();
    let lastCloseShortcutAt = 0;
    let sessionListSeq = 0;
    let creatingShell = false;
    const isSshHost = new URLSearchParams(location.search).get('ssh') === '1';
    let remoteMode = false;
    let resizeDebounceTimer = 0;
    let pollTimer = 0;
    let pollIntervalMs = 0;
    let bannerTimer = 0;

    // Multi-pane layout state
    let layoutPreset: LayoutPresetId = '1x1';
    let colWeights: number[] = [1];
    let rowWeights: number[] = [1];
    let slotSessionIds: Array<string | null> = [null];
    let focusedSlotIndex = 0;
    let zoomedSlotIndex: number | null = null;
    const collapsedSlots = new Set<number>();
    let pendingTargetSlotIndex: number | null = null;
    let layoutMenuOpen = false;
    let builtGridCols = 0;
    let builtGridRows = 0;
    let slotNodes: SlotNode[] = [];
    let splitterNodes: SplitterNode[] = [];
    let draggingSlotIndex: number | null = null;
    let layoutResetBtn: HTMLButtonElement | null = null;
    const layoutOptionButtons = new Map<LayoutPresetId, HTMLButtonElement>();
    let previewController: TerminalPreviewController | null = null;

    // In-terminal quick-launch overlay state
    let quickLaunchOpen = false;
    let quickLaunchTargetSlotIndex: number | null = null;
    let quickLaunchTriggerEl: HTMLElement | null = null;
    let qlUnsubscribe: (() => void) | null = null;
    let qlModelActiveIndex = -1;
    let qlLastRecentSig = '';
    let qlLastSubmitText = '';
    let qlCliCopyTimer = 0;
    let qlLastState: QuickLaunchState | null = null;

    // Semantic agent state tracking, attention toast, & Cmd+P quick-jump palette state
    const prevAgentStates = new Map<string, TerminalAgentState>();
    let hasSeededInitialAgentStates = false;
    let settleBlockedSyncTimer = 0;
    let settleDoneSyncTimer = 0;
    let attentionToastTimer = 0;
    let attentionToastSessionId: string | null = null;
    let jumpPaletteOpen = false;
    let jumpFilter: JumpFilterId = 'all';
    let jumpActiveIndex = 0;
    let jumpRenderedEntries: JumpPaletteEntry[] = [];
    let jumpTriggerEl: HTMLElement | null = null;

    function currentPresetDef(): LayoutPresetDef {
        return LAYOUT_PRESET_MAP[layoutPreset];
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
        for (const w of colWeights) {
            if (Math.abs(w - eqCol) > 0.005) return true;
        }
        for (const w of rowWeights) {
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
            layoutPreset = preset;
            colWeights = normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT);
            rowWeights = normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT);
            slotSessionIds = Array.from({ length: def.cols * def.rows }, () => null);
            focusedSlotIndex = 0;
            zoomedSlotIndex = null;
        } catch {
            layoutPreset = '1x1';
            colWeights = [1];
            rowWeights = [1];
            slotSessionIds = [null];
            focusedSlotIndex = 0;
            zoomedSlotIndex = null;
        }
    }

    function persistLayout(): void {
        try {
            const payload: PersistedLayoutState = {
                preset: layoutPreset,
                colWeights: colWeights.map(w => Number(w.toFixed(6))),
                rowWeights: rowWeights.map(w => Number(w.toFixed(6))),
            };
            localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(payload));
        } catch {
            // Ignore storage quota or private mode errors
        }
    }

    loadPersistedLayout();

    const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');

    function isDarkThemeActive(): boolean {
        const explicit = document.documentElement.dataset.theme;
        if (explicit === 'dark') return true;
        if (explicit === 'light') return false;
        return colorSchemeQuery.matches;
    }

    function xtermTheme(): XtermTheme {
        if (isDarkThemeActive()) {
            return {
                background: '#141618',
                foreground: '#e7e9eb',
                cursor: '#efede8',
                cursorAccent: '#141618',
                selectionBackground: 'rgba(137, 174, 222, 0.30)',
                black: '#24272b',
                red: '#f08b82',
                green: '#7bca9c',
                yellow: '#e4bc72',
                blue: '#89add2',
                magenta: '#cfa2e6',
                cyan: '#7ac7d1',
                white: '#d9d8d4',
                brightBlack: '#767b82',
                brightRed: '#f5a8a1',
                brightGreen: '#99d9b4',
                brightYellow: '#edd093',
                brightBlue: '#a8c6e6',
                brightMagenta: '#dfbcef',
                brightCyan: '#9ad8e0',
                brightWhite: '#f5f4f1',
            };
        }
        return {
            background: '#f8f9fa',
            foreground: '#23272c',
            cursor: '#292825',
            cursorAccent: '#f8f9fa',
            selectionBackground: 'rgba(52, 93, 145, 0.20)',
            black: '#23272c',
            red: '#ae3933',
            green: '#286947',
            yellow: '#86580e',
            blue: '#285c99',
            magenta: '#7a457e',
            cyan: '#216773',
            white: '#d6d4ce',
            brightBlack: '#606772',
            brightRed: '#c64b44',
            brightGreen: '#338058',
            brightYellow: '#9f6b17',
            brightBlue: '#3970b2',
            brightMagenta: '#935898',
            brightCyan: '#2c808e',
            brightWhite: '#ffffff',
        };
    }

    let lastAppliedDark: boolean | null = null;

    function applyThemeToAll(): void {
        const dark = isDarkThemeActive();
        if (lastAppliedDark === dark) return;
        lastAppliedDark = dark;
        const theme = xtermTheme();
        for (const tab of tabs.values()) {
            if (tab.term) {
                tab.term.options.theme = theme;
            }
        }
    }
    colorSchemeQuery.addEventListener?.('change', applyThemeToAll);
    window.addEventListener('modelcat-theme-change', applyThemeToAll);
    if (typeof MutationObserver === 'function') {
        new MutationObserver(applyThemeToAll).observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['data-theme'],
        });
    }

    function setBanner(message: string, tone = '', meta: BannerMeta | null = null): void {
        if (!statusBannerEl) return;
        window.clearTimeout(bannerTimer);
        const text = message || '';
        statusBannerEl.replaceChildren();
        statusBannerEl.hidden = !text;
        if (tone) statusBannerEl.dataset.tone = tone;
        else delete statusBannerEl.dataset.tone;
        if (text) {
            statusBannerEl.append(document.createTextNode(text));
            const reason = String(meta?.egress_reason || '').trim().toLowerCase();
            const isProxyError = meta?.code === 'proxy_unavailable'
                || Boolean(reason)
                || text.includes('固定出口');
            if (isProxyError) {
                if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                    && typeof callbacks.getCatEgressUrl === 'function') {
                    const link = document.createElement('a');
                    link.className = 'egress-inline-link';
                    link.href = callbacks.getCatEgressUrl();
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = '续费 / 加油包 ↗';
                    statusBannerEl.append(' ', link);
                } else if (typeof callbacks.openEgress === 'function') {
                    const link = document.createElement('button');
                    link.type = 'button';
                    link.className = 'egress-inline-link';
                    link.textContent = '前往固定出口 →';
                    link.addEventListener('click', () => callbacks.openEgress?.());
                    statusBannerEl.append(' ', link);
                }
            }
        }
        if (text && tone !== 'error') {
            bannerTimer = window.setTimeout(() => {
                if (statusBannerEl.textContent === text) {
                    statusBannerEl.replaceChildren();
                    statusBannerEl.hidden = true;
                    delete statusBannerEl.dataset.tone;
                }
            }, 4500);
        }
    }

    function toolBadgeText(toolKind: string | undefined): string {
        if (toolKind === 'codex') return 'Codex';
        if (toolKind === 'claude') return 'Claude';
        if (toolKind === 'agy') return 'Antigravity';
        return 'Shell';
    }

    function pathBasename(dir: string | undefined): string {
        const clean = String(dir || '').replace(/\/+$/, '');
        if (!clean) return '/';
        const parts = clean.split('/');
        return parts[parts.length - 1] || clean;
    }

    function shortenHomePath(dir: string | undefined): string {
        const raw = String(dir || '').trim();
        if (!raw) return '—';
        const replaced = raw.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
        return replaced || raw;
    }

    function effectiveAgentState(s: TerminalSession): TerminalAgentState {
        const statusLower = String(s.status || '').trim().toLowerCase();
        const rawState = String(s.agent_state || '').trim().toLowerCase();
        if (statusLower === 'exited' || rawState === 'exited') return 'exited';
        if (rawState === 'blocked') return 'blocked';
        if (rawState === 'working') return 'working';
        if (rawState === 'done') return 'done';
        if (rawState === 'idle') return 'idle';
        return s.unread_since ? 'done' : 'idle';
    }

    function agentStateLabel(state: TerminalAgentState): string {
        switch (state) {
            case 'blocked':
                return '待确认';
            case 'working':
                return '运行中';
            case 'done':
                return '已完成';
            case 'exited':
                return '已退出';
            case 'idle':
            default:
                return '空闲';
        }
    }

    function agentStatePillText(state: TerminalAgentState): string {
        switch (state) {
            case 'blocked':
                return '待确认';
            case 'done':
                return '已完成';
            case 'working':
                return '运行中';
            case 'exited':
                return '已退出';
            case 'idle':
            default:
                return '';
        }
    }

    function agentStatePriority(state: TerminalAgentState): number {
        switch (state) {
            case 'blocked':
                return 0;
            case 'done':
                return 1;
            case 'working':
                return 2;
            case 'idle':
                return 3;
            case 'exited':
            default:
                return 4;
        }
    }

    function formatProxyBadge(s: TerminalSession, _compact = false): { text: string; mode: 'proxy' | 'direct'; title: string } {
        if (s.proxy_enabled) {
            const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : '';
            const text = region ? `${region} 分流` : '固定出口';
            const title = '当前会话已开启代理分流（AI 与研发白名单域名走固定出口），点击可切换为本机直连并重启';
            return { text, mode: 'proxy', title };
        }
        return {
            text: '本机直连',
            mode: 'direct',
            title: '当前会话为本机直连，点击可切换为代理分流并重启',
        };
    }

    function emitBadgeUpdate(): void {
        const count = sessionsOrder.length;
        let unread = false;
        let blockedCount = 0;
        let doneCount = 0;
        let workingCount = 0;
        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
            if (!tab) continue;
            if (tab.unread) {
                unread = true;
            }
            const state = effectiveAgentState(tab.session);
            if (state === 'blocked') blockedCount += 1;
            else if (state === 'done') doneCount += 1;
            else if (state === 'working') workingCount += 1;
        }
        if (blockedCount > 0 || doneCount > 0) {
            unread = true;
        }
        const payload = { count, unread, blockedCount, doneCount, workingCount };
        window.modelcatNavigation?.setTerminalBadge?.(payload);
        callbacks.onBadgeChange?.(payload);
    }

    function scheduleOutputSettleSync(): void {
        if (!api || remoteMode) return;
        window.clearTimeout(settleBlockedSyncTimer);
        settleBlockedSyncTimer = window.setTimeout(() => {
            settleBlockedSyncTimer = 0;
            void syncSessionsFromServer(true);
        }, 420);
        window.clearTimeout(settleDoneSyncTimer);
        settleDoneSyncTimer = window.setTimeout(() => {
            settleDoneSyncTimer = 0;
            void syncSessionsFromServer(true);
        }, 1900);
    }

    function hideAttentionToast(): void {
        window.clearTimeout(attentionToastTimer);
        attentionToastTimer = 0;
        attentionToastSessionId = null;
        if (attentionToastEl) {
            attentionToastEl.hidden = true;
            attentionToastEl.replaceChildren();
            delete attentionToastEl.dataset.tone;
        }
    }

    function acknowledgeSession(sessionId: string): void {
        const tab = tabs.get(sessionId);
        if (!tab || tab.disposed) return;
        let mutated = false;
        if (tab.unread) {
            tab.unread = false;
            mutated = true;
        }
        const curState = effectiveAgentState(tab.session);
        if (curState === 'done') {
            tab.session.agent_state = 'idle';
            tab.session.unread_since = null;
            prevAgentStates.set(sessionId, 'idle');
            mutated = true;
            if (attentionToastSessionId === sessionId) {
                hideAttentionToast();
            }
            if (api && !remoteMode) {
                const ackSeq = ++sessionListSeq;
                void api<{ ok?: boolean; session?: TerminalSession }>(
                    `/api/terminal/sessions/${encodeURIComponent(sessionId)}/ack`,
                    {}
                )
                    .then(res => {
                        if (res?.session && ackSeq === sessionListSeq) {
                            const latest = tabs.get(sessionId);
                            if (latest && !latest.disposed) {
                                latest.session = { ...latest.session, ...res.session };
                            }
                        }
                    })
                    .catch(() => {});
            }
        }
        if (mutated) {
            renderSlotHeaders();
            renderTabBar();
            renderInfoBar();
            emitBadgeUpdate();
            if (jumpPaletteOpen) {
                renderJumpPaletteList(false);
            }
        }
    }

    function requestGuestFrameFocus(): void {
        if (document.hasFocus()) return;
        window.focus();
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'focus-guest' }, '*');
        }
    }

    function focusTerminalEntry(tab: TabEntry | null | undefined): void {
        if (!tab || tab.disposed || !isPageVisible) return;
        requestGuestFrameFocus();
        tab.term?.focus();
    }

    function openTerminalExternalUrl(uri: string): void {
        const trimmed = String(uri || '').trim();
        if (!/^https?:\/\//i.test(trimmed)) return;
        if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'open-external-url', url: trimmed }, '*');
        } else {
            window.open(trimmed, '_blank', 'noopener,noreferrer');
        }
    }

    function jumpToSession(sessionId: string): void {
        if (!tabs.has(sessionId)) return;
        if (jumpPaletteOpen) {
            closeJumpPalette(false);
        }
        if (attentionToastSessionId === sessionId) {
            hideAttentionToast();
        }
        if (!isPageVisible) {
            callbacks.openTerminalPage?.();
        }
        selectSession(sessionId, true);
        acknowledgeSession(sessionId);
        requestAnimationFrame(() => {
            focusTerminalEntry(tabs.get(sessionId));
        });
    }

    function isTerminalProtocolReport(chunk: string): boolean {
        if (!chunk || chunk.charCodeAt(0) !== 0x1b) return false;
        if (chunk === '\x1b[I' || chunk === '\x1b[O' || chunk === '\x1b[0n') return true;
        if (/^\x1b\[<\d+;\d+;\d+[Mm]$/.test(chunk)) return true;
        if (/^\x1b\[[?>]?\d+(?:;\d+)*[Rc]$/.test(chunk)) return true;
        if (/^\x1b\[\??\d+(?:;\d+)*\$y$/.test(chunk)) return true;
        if (/^\x1b\](?:4|10|11|12);[^\x07\x1b]*(?:\x07|\x1b\\)$/.test(chunk)) return true;
        return false;
    }

    function showAttentionToast(session: TerminalSession, kind: 'blocked' | 'done'): void {
        if (
            !isWindowVisible()
            && typeof Notification === 'function'
            && Notification.permission === 'granted'
        ) {
            try {
                const title = `${toolBadgeText(session.tool_kind)} ${agentStateLabel(kind)} (${pathBasename(session.cwd)})`;
                const body = (session.last_line || '').trim() || shortenHomePath(session.cwd);
                const nativeNotice = new Notification(title, {
                    body,
                    tag: `modelcat-term-${session.id}`,
                });
                nativeNotice.onclick = () => {
                    window.focus();
                    void window.__TAURI__?.window?.getCurrentWindow?.()?.setFocus?.();
                    hideAttentionToast();
                    jumpToSession(session.id);
                    nativeNotice.close();
                };
            } catch {
                // Ignore restricted Notification environments
            }
        }

        if (!attentionToastEl) return;
        window.clearTimeout(attentionToastTimer);
        attentionToastSessionId = session.id;
        attentionToastEl.dataset.tone = kind;
        attentionToastEl.dataset.sessionId = session.id;

        const mainBtn = document.createElement('button');
        mainBtn.type = 'button';
        mainBtn.className = 'term-toast-main';

        const topRow = document.createElement('span');
        topRow.className = 'term-toast-top';

        const dot = document.createElement('span');
        dot.className = 'term-toast-dot';
        dot.dataset.agentState = kind;
        dot.setAttribute('aria-hidden', 'true');

        const toolSpan = document.createElement('span');
        toolSpan.className = 'term-toast-tool';
        toolSpan.textContent = toolBadgeText(session.tool_kind);

        const dirSpan = document.createElement('span');
        dirSpan.className = 'term-toast-dir';
        dirSpan.textContent = pathBasename(session.cwd);

        const pillSpan = document.createElement('span');
        pillSpan.className = 'term-state-pill';
        pillSpan.dataset.agentState = kind;
        pillSpan.textContent = agentStateLabel(kind);

        const ctaSpan = document.createElement('span');
        ctaSpan.className = 'term-toast-cta';
        ctaSpan.textContent = '点击跳转 ›';

        topRow.append(dot, toolSpan, dirSpan, pillSpan, ctaSpan);
        mainBtn.append(topRow);

        const snippet = (session.last_line || '').trim();
        if (snippet) {
            const lineEl = document.createElement('code');
            lineEl.className = 'term-toast-line';
            lineEl.textContent = snippet;
            mainBtn.append(lineEl);
        }

        mainBtn.addEventListener('click', () => {
            const targetId = session.id;
            hideAttentionToast();
            jumpToSession(targetId);
        });

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'quiet-button icon-button term-toast-close';
        dismissBtn.title = '关闭提示';
        dismissBtn.setAttribute('aria-label', '关闭提示');
        dismissBtn.textContent = '×';
        dismissBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            hideAttentionToast();
        });

        attentionToastEl.replaceChildren(mainBtn, dismissBtn);
        attentionToastEl.hidden = false;

        const durationMs = kind === 'blocked' ? 12000 : 8000;
        attentionToastTimer = window.setTimeout(() => {
            if (attentionToastSessionId === session.id) {
                hideAttentionToast();
            }
        }, durationMs);
    }

    function wsUrlForSession(id: string, ticket: string): string {
        const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
        const basePath = window.MODELCAT_BASE_PATH || '';
        return `${proto}//${location.host}${basePath}/api/terminal/sessions/${encodeURIComponent(id)}/ws?ticket=${encodeURIComponent(ticket)}`;
    }

    const utf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;
    function utf8ByteLength(str: string): number {
        return utf8Encoder ? utf8Encoder.encode(str).length : str.length;
    }

    function flushPendingInput(tab: TabEntry | null | undefined): boolean {
        if (!tab?.pendingInput?.length) return true;
        while (tab.pendingInput.length > 0) {
            const nextChunk = tab.pendingInput[0];
            if (!sendWsJson(tab, { type: 'input', data: nextChunk })) return false;
            tab.pendingInput.shift();
            tab.pendingInputBytes = Math.max(0, tab.pendingInputBytes - utf8ByteLength(nextChunk));
        }
        return true;
    }

    function sendWsJson(tab: TabEntry | null | undefined, payload: TerminalWsOutgoingMessage): boolean {
        if (tab?.ws && tab.ws.readyState === WebSocket.OPEN) {
            try {
                tab.ws.send(JSON.stringify(payload));
                return true;
            } catch {
                return false;
            }
        }
        return false;
    }

    function readTerminalDefaultProxyPref(): boolean {
        try {
            const raw = (localStorage.getItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY) || '').trim().toLowerCase();
            if (raw === '1' || raw === 'true') return true;
            if (raw === '0' || raw === 'false') return false;
            const legacyUse = (localStorage.getItem(LEGACY_STORAGE_USE_FIXED_EGRESS_KEY) || '').trim().toLowerCase();
            if (legacyUse === '1' || legacyUse === 'true') return true;
            if (legacyUse === '0' || legacyUse === 'false') return false;
            const legacyEmb = (localStorage.getItem(LEGACY_STORAGE_EMBEDDED_PROXY_KEY) || '').trim().toLowerCase();
            return legacyEmb === '1' || legacyEmb === 'true';
        } catch {
            return false;
        }
    }

    let terminalDefaultProxy = readTerminalDefaultProxyPref();

    function setTerminalDefaultProxy(enabled: boolean): void {
        terminalDefaultProxy = Boolean(enabled);
        try {
            localStorage.setItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY, terminalDefaultProxy ? '1' : '0');
        } catch {
            // Ignore storage write failures
        }
    }

    function isProxyStatusAvailable(status: TerminalProxyStatus | null): boolean {
        if (!status) return false;
        const available = Boolean(status.available || status.ready);
        const reason = String(status.egress_reason || '').trim().toLowerCase();
        const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
        return available && !hasPolicyBlock;
    }

    function isProxyStatusRunning(status: TerminalProxyStatus | null): boolean {
        if (!status) return false;
        const reason = String(status.egress_reason || '').trim().toLowerCase();
        const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
        return status.running === true && !hasPolicyBlock;
    }

    function isProxyUnavailableError(err: unknown): boolean {
        const info = asApiError(err);
        return info.code === 'proxy_unavailable' || Boolean(info.egress_reason);
    }

    let proxyPopoverOpen = false;
    let proxyPopoverSessionId: string | null = null;
    let proxyPopoverAnchor: HTMLButtonElement | null = null;
    let proxyPopoverSeq = 0;
    let proxyPopoverLoading = false;
    let cachedProxyStatus: TerminalProxyStatus | null = null;

    function closeProxyPopover(restoreFocus = false): void {
        if (!proxyPopoverOpen) return;
        proxyPopoverOpen = false;
        proxyPopoverSeq += 1;
        proxyPopoverLoading = false;
        const anchor = proxyPopoverAnchor;
        proxyPopoverSessionId = null;
        proxyPopoverAnchor = null;
        if (anchor) {
            anchor.setAttribute('aria-expanded', 'false');
        }
        if (proxyPopoverEl) {
            proxyPopoverEl.hidden = true;
            proxyPopoverEl.replaceChildren();
        }
        if (restoreFocus && anchor && document.contains(anchor)) {
            anchor.focus({ preventScroll: true });
        }
    }

    function positionProxyPopover(): void {
        if (!proxyPopoverOpen || !proxyPopoverEl || !proxyPopoverAnchor) return;
        const rect = proxyPopoverAnchor.getBoundingClientRect();
        const margin = 8;
        const popRect = proxyPopoverEl.getBoundingClientRect();
        const width = popRect.width || 248;
        const height = popRect.height || 120;
        let left = rect.left;
        if (left + width > window.innerWidth - margin) {
            left = Math.max(margin, rect.right - width);
        }
        left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
        let top = rect.bottom + 6;
        if (top + height > window.innerHeight - margin && rect.top - height - 6 >= margin) {
            top = rect.top - height - 6;
        }
        proxyPopoverEl.style.left = `${Math.round(left)}px`;
        proxyPopoverEl.style.top = `${Math.round(top)}px`;
    }

    function proxyUnavailableHint(status: TerminalProxyStatus | null): string {
        const reason = String(status?.egress_reason || '').trim().toLowerCase();
        if (reason === 'quota_exhausted') {
            return '固定出口流量已用尽，请先在「固定出口」处理';
        }
        if (reason === 'seat_expired') {
            return '固定出口已到期，请先在「固定出口」续费';
        }
        if (reason === 'node_offline') {
            return '固定出口节点暂不可用，请先在「固定出口」检查';
        }
        return '固定出口未就绪，请先在「固定出口」启用';
    }

    function renderProxyPopover(): void {
        if (!proxyPopoverOpen || !proxyPopoverEl || !proxyPopoverSessionId) return;
        const sid = proxyPopoverSessionId;
        const tab = tabs.get(sid);
        if (!tab) {
            closeProxyPopover(false);
            return;
        }
        const s = tab.session;
        proxyPopoverEl.replaceChildren();

        const titleEl = document.createElement('div');
        titleEl.className = 'term-proxy-popover-title';
        if (s.proxy_enabled) {
            const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : '';
            titleEl.textContent = region
                ? `当前会话：${region} 代理分流`
                : '当前会话：固定出口代理分流';
        } else {
            titleEl.textContent = '当前会话：本机直连';
        }

        const noteEl = document.createElement('p');
        noteEl.className = 'term-proxy-popover-note';
        noteEl.textContent = '仅重启当前终端会话，不影响其他终端';

        const actionsEl = document.createElement('div');
        actionsEl.className = 'term-proxy-popover-actions';

        if (s.proxy_enabled) {
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.dataset.proxySwitchAction = 'direct';
            switchBtn.textContent = '切换为本机直连并重启';
            switchBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                void restartSession(sid, null, { proxyEnabled: false });
            });
            actionsEl.append(switchBtn);
        } else if (proxyPopoverLoading && !cachedProxyStatus) {
            const hintEl = document.createElement('p');
            hintEl.className = 'term-proxy-popover-hint';
            hintEl.textContent = '正在检查固定出口状态…';
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.textContent = '切换为代理分流并重启';
            switchBtn.disabled = true;
            actionsEl.append(hintEl, switchBtn);
        } else if (isProxyStatusAvailable(cachedProxyStatus)) {
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.dataset.proxySwitchAction = 'proxy';
            switchBtn.textContent = '切换为代理分流并重启';
            switchBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                void restartSession(sid, null, { proxyEnabled: true });
            });
            actionsEl.append(switchBtn);
        } else {
            const hintEl = document.createElement('p');
            hintEl.className = 'term-proxy-popover-hint';
            hintEl.textContent = proxyUnavailableHint(cachedProxyStatus);
            const settingsLink = document.createElement('button');
            settingsLink.type = 'button';
            settingsLink.className = 'egress-inline-link term-proxy-popover-link';
            settingsLink.textContent = '前往设置 ›';
            settingsLink.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                callbacks.openEgress?.();
            });
            actionsEl.append(hintEl, settingsLink);
        }

        proxyPopoverEl.append(titleEl, noteEl, actionsEl);
        positionProxyPopover();
    }

    function openProxyPopover(sessionId: string, anchor: HTMLButtonElement): void {
        if (remoteMode || !proxyPopoverEl) return;
        if (!tabs.has(sessionId)) return;
        if (proxyPopoverOpen && proxyPopoverSessionId === sessionId && proxyPopoverAnchor === anchor) {
            closeProxyPopover(true);
            return;
        }
        closeLayoutMenu(false);
        if (proxyPopoverOpen && proxyPopoverAnchor && proxyPopoverAnchor !== anchor) {
            proxyPopoverAnchor.setAttribute('aria-expanded', 'false');
        }
        proxyPopoverOpen = true;
        proxyPopoverSessionId = sessionId;
        proxyPopoverAnchor = anchor;
        const seq = ++proxyPopoverSeq;
        anchor.setAttribute('aria-expanded', 'true');
        proxyPopoverEl.hidden = false;

        const tab = tabs.get(sessionId);
        const needsStatusProbe = Boolean(tab && !tab.session.proxy_enabled && api);
        proxyPopoverLoading = needsStatusProbe;
        renderProxyPopover();

        if (needsStatusProbe && api) {
            void api<TerminalProxyStatus>('/api/terminal/proxy-status')
                .then(status => {
                    if (seq !== proxyPopoverSeq || !proxyPopoverOpen) return;
                    cachedProxyStatus = status || null;
                    proxyPopoverLoading = false;
                    renderProxyPopover();
                })
                .catch(() => {
                    if (seq !== proxyPopoverSeq || !proxyPopoverOpen) return;
                    cachedProxyStatus = null;
                    proxyPopoverLoading = false;
                    renderProxyPopover();
                });
        }
    }

    function isSessionInGrid(id: string | null | undefined): boolean {
        if (!id) return false;
        return slotSessionIds.includes(id);
    }

    function isColumnCollapsed(col: number): boolean {
        const def = currentPresetDef();
        if (def.cols <= 1 || zoomedSlotIndex !== null) return false;
        for (let r = 0; r < def.rows; r++) {
            if (!collapsedSlots.has(r * def.cols + col)) return false;
        }
        return true;
    }

    function isRowCollapsed(row: number): boolean {
        const def = currentPresetDef();
        if (def.rows <= 1 || zoomedSlotIndex !== null) return false;
        for (let c = 0; c < def.cols; c++) {
            if (!collapsedSlots.has(row * def.cols + c)) return false;
        }
        return true;
    }

    function canCollapseSlot(slotIdx: number): boolean {
        if (!isMultiPane() || zoomedSlotIndex !== null) return false;
        if (collapsedSlots.has(slotIdx)) return false;
        return slotCount() - collapsedSlots.size > 1;
    }

    function isTabDisplayed(id: string | null | undefined): boolean {
        if (!id) return false;
        if (!isMultiPane()) {
            return slotSessionIds[0] === id;
        }
        if (zoomedSlotIndex !== null) {
            return slotSessionIds[zoomedSlotIndex] === id;
        }
        for (let i = 0; i < slotSessionIds.length; i++) {
            if (slotSessionIds[i] === id && !collapsedSlots.has(i)) {
                return true;
            }
        }
        return false;
    }

    function displayedSessionIds(): string[] {
        if (!isMultiPane()) {
            const sid = slotSessionIds[0];
            return sid && tabs.has(sid) ? [sid] : [];
        }
        if (zoomedSlotIndex !== null) {
            const sid = slotSessionIds[zoomedSlotIndex];
            return sid && tabs.has(sid) ? [sid] : [];
        }
        const ids: string[] = [];
        const seen = new Set<string>();
        for (let i = 0; i < slotSessionIds.length; i++) {
            if (collapsedSlots.has(i)) continue;
            const sid = slotSessionIds[i];
            if (sid && tabs.has(sid) && !seen.has(sid)) {
                seen.add(sid);
                ids.push(sid);
            }
        }
        return ids;
    }

    function unassignedSessionIds(): string[] {
        const assigned = new Set<string>();
        for (const sid of slotSessionIds) {
            if (sid) assigned.add(sid);
        }
        return sessionsOrder.filter(sid => tabs.has(sid) && !assigned.has(sid));
    }

    function estimateCharCell(): { width: number; height: number } {
        const fallback = {
            width: currentTermFontSize * 0.6,
            height: Math.ceil(currentTermFontSize * TERM_LINE_HEIGHT),
        };
        try {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (!ctx) return fallback;
            ctx.font = `${currentTermFontSize}px ${TERM_FONT_FAMILY}`;
            const measured = ctx.measureText('MMMMMMMMMM').width / 10;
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
            targetSlotIndex ?? pendingTargetSlotIndex ?? focusedSlotIndex,
            0,
            Math.max(0, def.cols * def.rows - 1)
        );

        if (!multi) {
            const active = activeSessionId ? tabs.get(activeSessionId) : null;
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
            const slotNode = zoomedSlotIndex !== null
                ? slotNodes[zoomedSlotIndex]
                : slotNodes[resolvedSlot];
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

        let stageW = stageEl.clientWidth;
        let stageH = stageEl.clientHeight;
        if (stageW < 40 || stageH < 40) {
            const mainEl = root?.closest<HTMLElement>('.workspace-main') || null;
            const mainWidth = mainEl?.clientWidth || window.innerWidth || 1000;
            stageW = Math.max(320, mainWidth);
            stageH = Math.max(240, (window.innerHeight || 720) - TERM_CHROME_HEIGHT);
        }

        const cell = estimateCharCell();
        const rightSafetyPx = Math.max(10, Math.ceil(cell.width) + 2);
        if (multi && zoomedSlotIndex === null) {
            const colIdx = resolvedSlot % def.cols;
            const rowIdx = Math.floor(resolvedSlot / def.cols);
            const colFrac = colWeights[colIdx] ?? (1 / def.cols);
            const rowFrac = rowWeights[rowIdx] ?? (1 / def.rows);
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
        return stageEl.dataset.resizing === 'true'
            || workspaceBodyEl?.dataset.previewAnimating === 'true'
            || workspaceBodyEl?.dataset.previewResizing === 'true';
    }

    function captureDisplayedBottomState(forceFocusedBottom = false): void {
        const focusedId = getFocusedSessionIdForPreview();
        for (const sid of displayedSessionIds()) {
            const tab = tabs.get(sid);
            if (!tab || tab.disposed || !tab.term) continue;
            const atBottom = isTerminalAtBottom(tab.term, 2);
            tab.wasAtBottomBeforeGeometry = atBottom || (forceFocusedBottom && sid === focusedId);
        }
    }

    const PIN_BOTTOM_WINDOW_MS = 1200;
    const WS_CONNECT_TIMEOUT_MS = 6000;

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
        if (!isPageVisible) return;
        const focusedId = getFocusedSessionIdForPreview();
        const now = performance.now();
        for (const sid of displayedSessionIds()) {
            const tab = tabs.get(sid);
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
                const tab = tabs.get(sid);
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
        if (!isPageVisible || !isTabDisplayed(tab.id)) return;
        if (isGeometrySuspended()) return;
        if (tab.paneEl.offsetWidth < 40 || tab.paneEl.offsetHeight < 40) return;
        try {
            const innerRect = tab.paneInnerEl.getBoundingClientRect();
            if (innerRect.width < 40 || innerRect.height < 40) return;

            if (
                !forceResize
                && tab.lastInnerWidth > 0
                && tab.lastInnerHeight > 0
                && tab.lastFontSize === currentTermFontSize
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
            tab.lastFontSize = currentTermFontSize;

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
                if (sendWsJson(tab, { type: 'resize', cols: finalCols, rows: finalRows })) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                } else if (api) {
                    tab.lastCols = finalCols;
                    tab.lastRows = finalRows;
                    void api(`/api/terminal/sessions/${encodeURIComponent(tab.id)}/resize`, {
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
        if (!isPageVisible || isGeometrySuspended()) return;
        for (const sid of displayedSessionIds()) {
            const tab = tabs.get(sid);
            if (tab) fitTab(tab, sendResize, forceResize);
        }
    }

    function scheduleFitVisible(): void {
        if (isGeometrySuspended()) return;
        window.clearTimeout(resizeDebounceTimer);
        resizeDebounceTimer = window.setTimeout(() => {
            if (!isGeometrySuspended()) {
                fitVisibleTabs(false, true);
            }
        }, 70);
    }

    const GATEKEEPER_HINT_ANSI =
        '\r\n\x1b[33m提示：进程可能被 macOS 安全机制（Gatekeeper）拦截。若系统弹窗提示「无法验证开发者」，请前往「系统设置 → 隐私与安全性」点击「仍要打开」，或在系统终端先运行一次确认放行后再重试。\x1b[0m\r\n';

    function isLikelyGatekeeperKill(tab: TabEntry, exitCode: number | null): boolean {
        const toolKind = String(tab.session.tool_kind || '').trim().toLowerCase();
        if (!toolKind || toolKind === 'shell') return false;
        if (exitCode !== 137 && exitCode !== 9 && exitCode !== -9) return false;
        return tab.outputBytes <= 2048;
    }

    function writeExitNotice(tab: TabEntry, exitCode: number | null): void {
        if (tab.exitNoticeShown || !tab.term) return;
        tab.exitNoticeShown = true;
        const codeLabel = exitCode == null ? '未知' : String(exitCode);
        tab.term.write(`\r\n\x1b[90m[进程已退出 退出码 ${codeLabel}]\x1b[0m\r\n`);
        if (isLikelyGatekeeperKill(tab, exitCode)) {
            tab.term.write(GATEKEEPER_HINT_ANSI);
        }
    }

    const KITTY_KEYBOARD_ENABLE_RE = /\x1b\[(?:>[1-9]\d*u|\?u|>4;[12]m)/;

    function sendTerminalInputChunk(entry: TabEntry, chunk: string): void {
        if (!chunk || entry.disposed) return;
        if (!isTerminalProtocolReport(chunk)) {
            const curState = effectiveAgentState(entry.session);
            if (curState === 'done') {
                acknowledgeSession(entry.id);
            } else if (curState === 'blocked') {
                const nextLocal: TerminalAgentState = (chunk.includes('\r') || chunk.includes('\n'))
                    ? 'working'
                    : 'idle';
                entry.session.agent_state = nextLocal;
                prevAgentStates.set(entry.id, nextLocal);
                if (attentionToastSessionId === entry.id) {
                    hideAttentionToast();
                }
                renderSlotHeaders();
                renderTabBar();
                renderInfoBar();
                emitBadgeUpdate();
            }
        }
        if (flushPendingInput(entry) && sendWsJson(entry, { type: 'input', data: chunk })) return;
        if (entry.session.status !== 'running' || entry.disposed) return;
        if (entry.pendingInputOverflow) return;
        const byteLen = utf8ByteLength(chunk);
        if (entry.pendingInput.length < 64 && entry.pendingInputBytes + byteLen <= 16384) {
            entry.pendingInput.push(chunk);
            entry.pendingInputBytes += byteLen;
            if (!remoteMode && (activeSessionId === entry.id || isTabDisplayed(entry.id))) {
                setBanner('终端连接中…');
            }
        } else {
            // Fail safely: drop buffered input rather than replaying a partial paste + Enter.
            entry.pendingInput.length = 0;
            entry.pendingInputBytes = 0;
            entry.pendingInputOverflow = true;
            setBanner('终端连接中，超长输入未发送，请待连接恢复后重试', 'error');
        }
    }

    function ensureTab(session: TerminalSession): TabEntry {
        const existing = tabs.get(session.id);
        if (existing) {
            existing.session = { ...existing.session, ...session };
            if (typeof session.kitty_keyboard_active === 'boolean') {
                existing.kittyKeyboardActive = session.kitty_keyboard_active;
            }
            if (session.unread_since && (!isPageVisible || !isTabDisplayed(session.id))) {
                existing.unread = true;
            }
            if (existing.session.status === 'exited' && !existing.exitNoticeShown) {
                writeExitNotice(existing, existing.session.exit_code ?? null);
            }
            return existing;
        }

        const paneEl = document.createElement('div');
        paneEl.className = 'term-pane';
        paneEl.dataset.sessionId = session.id;
        paneEl.hidden = true;
        const paneInnerEl = document.createElement('div');
        paneInnerEl.className = 'term-pane-inner';
        paneEl.append(paneInnerEl);
        parkingEl.append(paneEl);

        const TerminalCtor = window.Terminal;
        const FitAddonCtor = window.FitAddon?.FitAddon;
        const WebLinksCtor = window.WebLinksAddon?.WebLinksAddon;

        const term: XtermTerminal | null = TerminalCtor
            ? new TerminalCtor({
                fontFamily: TERM_FONT_FAMILY,
                fontSize: currentTermFontSize,
                lineHeight: TERM_LINE_HEIGHT,
                cursorBlink: true,
                scrollback: 5000,
                macOptionIsMeta: false,
                theme: xtermTheme(),
                linkHandler: {
                    activate: (_event: MouseEvent, uri: string) => {
                        openTerminalExternalUrl(uri);
                    },
                },
            })
            : null;

        let fitAddon: XtermFitAddon | null = null;
        if (term) {
            if (FitAddonCtor) {
                fitAddon = new FitAddonCtor();
                term.loadAddon(fitAddon);
            }
            if (WebLinksCtor) {
                const linksAddon = new WebLinksCtor((_event, uri) => {
                    openTerminalExternalUrl(uri);
                });
                term.loadAddon(linksAddon);
            }
            term.open(paneInnerEl);
        }

        const entry: TabEntry = {
            id: session.id,
            session: { ...session },
            paneEl,
            paneInnerEl,
            term,
            fitAddon,
            ws: null,
            wsConnectTimer: 0,
            connecting: false,
            hasConnectedOnce: false,
            suspended: false,
            disconnected: false,
            reconnectTimer: 0,
            stableOpenTimer: 0,
            reconnectAttempts: 0,
            imeController: null,
            cleanupListeners: null,
            pendingInput: [],
            pendingInputBytes: 0,
            pendingInputOverflow: false,
            lastCols: 0,
            lastRows: 0,
            lastInnerWidth: 0,
            lastInnerHeight: 0,
            lastFontSize: 0,
            kittyKeyboardActive: Boolean(session.kitty_keyboard_active),
            pinBottomUntil: 0,
            wasAtBottomBeforeGeometry: false,
            outputBytes: 0,
            outputDecoder: new TextDecoder('utf-8', { fatal: false }),
            outputLineBuf: '',
            outputLineFlushTimer: 0,
            exitNoticeShown: false,
            unread: Boolean(session.unread_since) && (!isPageVisible || !isTabDisplayed(session.id)),
            disposed: false,
        };

        if (term) {
            const tabListenersAbort = new AbortController();
            const tabSignal = tabListenersAbort.signal;
            entry.cleanupListeners = () => tabListenersAbort.abort();

            // Smooth Shift+Enter, Cmd+C / Cmd+V / Cmd+W / Cmd+1..9, and customizable shortcuts while preserving IME & Ctrl+key codes.
            term.attachCustomKeyEventHandler?.(ev => {
                if (ev.type !== 'keydown') return true;
                entry.imeController?.beforeCustomKeyEvent(ev);
                if (ev.isComposing || ev.keyCode === 229) return true;

                if (ev.key === 'Enter' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const useCsiU = entry.session.tool_kind !== 'shell' || entry.kittyKeyboardActive;
                    sendTerminalInputChunk(entry, useCsiU ? '\x1b[13;2u' : '\x1b\r');
                    return false;
                }

                const key = ev.key.toLowerCase();

                if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
                    if (key === 'w') {
                        if (ev.repeat) {
                            ev.preventDefault();
                            ev.stopPropagation();
                            return false;
                        }
                        if (closeTopOpenGuestDialog() || closeTransientOverlay() || closeFocusedSession()) {
                            ev.preventDefault();
                            ev.stopPropagation();
                        }
                        return false;
                    }
                    if (key === 'c' && term.hasSelection()) {
                        const sel = term.getSelection();
                        if (sel && navigator.clipboard?.writeText) {
                            void navigator.clipboard.writeText(sel).catch(() => {});
                        }
                        return false;
                    }
                    if (key === 'v') {
                        // Let browser perform native paste into xterm textarea (no double-paste).
                        return false;
                    }
                }

                if (previewController?.isLightboxOpen()) {
                    const matchedAction = matchShortcutAction(ev, shortcutsConfig, isMac);
                    if (
                        matchedAction === 'zoom_in'
                        || matchedAction === 'zoom_out'
                        || matchedAction === 'zoom_reset'
                    ) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (!ev.repeat) {
                            previewController.zoomLightbox(
                                matchedAction === 'zoom_in'
                                    ? 'in'
                                    : matchedAction === 'zoom_out'
                                        ? 'out'
                                        : 'reset'
                            );
                        }
                        return false;
                    }
                    if (
                        matchPaneDirectionShortcut(ev, isMac) !== null
                        || matchTabNumberShortcut(ev, isMac) !== null
                        || matchedAction !== null
                    ) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        return false;
                    }
                }

                const paneDir = matchPaneDirectionShortcut(ev, isMac);
                if (paneDir !== null) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        focusPaneInDirection(paneDir);
                    }
                    return false;
                }

                const tabNum = matchTabNumberShortcut(ev, isMac);
                if (tabNum !== null) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        switchToTabByNumber(tabNum);
                    }
                    return false;
                }

                const matchedAction = matchShortcutAction(ev, shortcutsConfig, isMac);
                if (matchedAction) {
                    if (matchedAction === 'toggle_zoom' && !isMultiPane()) {
                        return true;
                    }
                    if (matchedAction === 'clear_terminal' && (quickLaunchOpen || jumpPaletteOpen)) {
                        return true;
                    }
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        executeShortcutAction(matchedAction, { sourceSessionId: session.id });
                    }
                    return false;
                }

                return true;
            });

            // Cancel bottom-pin immediately if the user explicitly scrolls up.
            const cancelBottomPin = (): void => {
                entry.pinBottomUntil = 0;
                entry.wasAtBottomBeforeGeometry = false;
            };

            paneInnerEl.addEventListener('wheel', (ev: WheelEvent) => {
                if (ev.deltaY < 0) cancelBottomPin();
            }, { passive: true, capture: true, signal: tabSignal });

            paneInnerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
                if (ev.key === 'PageUp' || (ev.key === 'Home' && ev.shiftKey)) {
                    cancelBottomPin();
                }
            }, { capture: true, signal: tabSignal });

            const viewportEl = paneInnerEl.querySelector<HTMLElement>('.xterm-viewport');
            viewportEl?.addEventListener('pointerdown', (ev: PointerEvent) => {
                const rect = viewportEl.getBoundingClientRect();
                const scrollbarWidth = Math.max(16, viewportEl.offsetWidth - viewportEl.clientWidth);
                if (ev.clientX >= rect.right - scrollbarWidth && ev.clientX <= rect.right) {
                    cancelBottomPin();
                }
            }, { capture: true, passive: true, signal: tabSignal });

            let pinScrolling = false;
            const enforceBottomPinIfNeeded = (): void => {
                if (pinScrolling || entry.disposed) return;
                const lockDuringGeometry = isGeometrySuspended() && entry.wasAtBottomBeforeGeometry;
                const lockAfterGeometry = entry.pinBottomUntil > performance.now();
                if (!lockDuringGeometry && !lockAfterGeometry) return;
                const maxScrollTop = viewportEl
                    ? Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight)
                    : 0;
                const driftedViewport = Boolean(viewportEl && maxScrollTop - viewportEl.scrollTop > 2);
                if (!isTerminalAtBottom(term, 1) || driftedViewport) {
                    pinScrolling = true;
                    try {
                        pinTabToBottom(entry);
                    } finally {
                        pinScrolling = false;
                    }
                }
            };

            term.onScroll?.(enforceBottomPinIfNeeded);
            // xterm.js Viewport._handleScroll updates ydisp with suppressScrollEvent:true,
            // bypassing term.onScroll during drawer/splitter resizes; listen directly on .xterm-viewport.
            viewportEl?.addEventListener('scroll', enforceBottomPinIfNeeded, { passive: true, signal: tabSignal });

            // Cmd+Click (macOS) / Ctrl+Click (non-Mac) link activation even when a TUI enables mouse tracking (?1000h..1006h).
            let pendingCmdLink: { kind: 'url' | 'file'; target: string; x: number; y: number } | null = null;
            paneInnerEl.addEventListener('mousedown', (ev: MouseEvent) => {
                pendingCmdLink = null;
                if (ev.button !== 0 || ev.altKey) return;
                const isModClick = isMac ? (ev.metaKey && !ev.ctrlKey) : (ev.ctrlKey && !ev.metaKey);
                if (!isModClick || !isXtermMouseTrackingActive(term)) return;
                const resolved = resolveTerminalLinkAtPointer(term, paneInnerEl, ev);
                if (!resolved) return;
                ev.preventDefault();
                ev.stopPropagation();
                focusTerminalEntry(entry);
                pendingCmdLink = { kind: resolved.kind, target: resolved.target, x: ev.clientX, y: ev.clientY };
                const onMouseUp = (upEv: MouseEvent): void => {
                    window.removeEventListener('mouseup', onMouseUp, true);
                    const pending = pendingCmdLink;
                    pendingCmdLink = null;
                    if (!pending || entry.disposed) return;
                    if (Math.hypot(upEv.clientX - pending.x, upEv.clientY - pending.y) > 6) return;
                    upEv.preventDefault();
                    upEv.stopPropagation();
                    if (pending.kind === 'url') {
                        openTerminalExternalUrl(pending.target);
                    } else {
                        void previewController?.openFilePath(pending.target, entry.session.cwd ?? null, {
                            sessionId: entry.id,
                            returnTab: 'artifacts',
                            recordArtifact: true,
                        });
                    }
                };
                window.addEventListener('mouseup', onMouseUp, true);
            }, { capture: true, signal: tabSignal });

            paneEl.addEventListener('pointerdown', ev => {
                if (
                    ev.target instanceof Element &&
                    ev.target.closest('button, a, input, select, textarea, [role="button"]')
                ) {
                    return;
                }
                const targetInXterm = ev.target instanceof Element && Boolean(ev.target.closest('.xterm'));
                const slotIdx = slotSessionIds.indexOf(entry.id);
                if (slotIdx >= 0 && (slotIdx !== focusedSlotIndex || activeSessionId !== entry.id)) {
                    focusSlot(slotIdx, false);
                }
                acknowledgeSession(entry.id);
                if (targetInXterm) {
                    // xterm.js handles focus on mousedown naturally; when guest iframe lacks OS focus,
                    // ask the host to focus the iframe and ensure xterm regains focus next frame.
                    if (!document.hasFocus()) {
                        requestGuestFrameFocus();
                        requestAnimationFrame(() => {
                            if (!entry.disposed && isPageVisible && activeSessionId === entry.id) {
                                entry.term?.focus();
                            }
                        });
                    }
                    return;
                }
                focusTerminalEntry(entry);
            }, { signal: tabSignal });

            term.registerLinkProvider?.(
                createTerminalFileLinkProvider(term, rawPath => {
                    void previewController?.openFilePath(rawPath, entry.session.cwd ?? null, {
                        sessionId: entry.id,
                        returnTab: 'artifacts',
                        recordArtifact: true,
                    });
                })
            );

            entry.imeController = attachTerminalImeController({
                term,
                paneInnerEl,
                isDisposed: () => entry.disposed,
                sendInput: chunk => sendTerminalInputChunk(entry, chunk),
            });
        }

        tabs.set(session.id, entry);
        if (entry.session.status === 'exited') {
            writeExitNotice(entry, entry.session.exit_code ?? null);
        } else if (shouldStreamTab(entry)) {
            void connectTabWs(entry);
        }
        return entry;
    }

    function shouldStreamTab(tab: TabEntry | null | undefined): boolean {
        return Boolean(
            tab &&
            !tab.disposed &&
            !remoteMode &&
            tab.session.status === 'running'
        );
    }

    function showReconnectBanner(tab: TabEntry): void {
        if (!statusBannerEl || !isPageVisible) return;
        if (activeSessionId !== tab.id && !isTabDisplayed(tab.id)) return;
        window.clearTimeout(bannerTimer);
        statusBannerEl.replaceChildren();
        statusBannerEl.hidden = false;
        statusBannerEl.dataset.tone = 'error';
        statusBannerEl.append(document.createTextNode('终端连接已中断'));
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'egress-inline-link';
        retryBtn.textContent = '重新连接';
        retryBtn.addEventListener('click', () => {
            if (tab.disposed || tab.session.status !== 'running') return;
            tab.reconnectAttempts = 0;
            tab.disconnected = false;
            tab.suspended = false;
            setBanner('');
            void connectTabWs(tab);
        });
        statusBannerEl.append(' ', retryBtn);
    }

    function suspendTabWs(tab: TabEntry): void {
        window.clearTimeout(tab.wsConnectTimer);
        tab.wsConnectTimer = 0;
        window.clearTimeout(tab.reconnectTimer);
        tab.reconnectTimer = 0;
        window.clearTimeout(tab.stableOpenTimer);
        tab.stableOpenTimer = 0;
        tab.suspended = true;
        if (tab.ws) {
            const ws = tab.ws;
            tab.ws = null;
            try { ws.close(); } catch { /* ignore */ }
        }
    }

    function syncTabStreams(): void {
        for (const tab of tabs.values()) {
            if (shouldStreamTab(tab)) {
                tab.suspended = false;
                if (tab.disconnected) {
                    showReconnectBanner(tab);
                } else if (!tab.ws && !tab.connecting && !tab.reconnectTimer) {
                    void connectTabWs(tab);
                }
            } else if (tab.ws || tab.reconnectTimer || tab.stableOpenTimer) {
                suspendTabWs(tab);
            }
        }
    }

    function scheduleReconnect(tab: TabEntry | null | undefined): void {
        if (!tab || tab.disposed || tab.suspended || tab.session.status !== 'running') return;
        if (!shouldStreamTab(tab)) {
            tab.suspended = true;
            return;
        }
        if (tab.reconnectTimer) return;
        if (tab.reconnectAttempts >= 5) {
            tab.disconnected = true;
            showReconnectBanner(tab);
            return;
        }
        tab.reconnectAttempts += 1;
        const delay = Math.min(4000, 350 * Math.pow(2, tab.reconnectAttempts - 1));
        tab.reconnectTimer = window.setTimeout(() => {
            tab.reconnectTimer = 0;
            if (!shouldStreamTab(tab) || tab.disconnected) return;
            void connectTabWs(tab);
        }, delay);
    }

    function feedTabOutputForArtifacts(tab: TabEntry, chunkText: string): void {
        if (!chunkText || tab.disposed) return;
        tab.outputLineBuf += chunkText;
        if (tab.outputLineBuf.length > 16384) {
            tab.outputLineBuf = tab.outputLineBuf.slice(-8192);
        }
        const parts = tab.outputLineBuf.split(/\r?\n|\r/);
        if (parts.length > 1) {
            const cwd = tab.session.cwd ?? null;
            for (let i = 0; i < parts.length - 1; i++) {
                const stripped = stripAnsiForPathScan(parts[i]).trim();
                if (stripped) {
                    previewController?.recordTerminalOutputLine(tab.id, stripped, cwd);
                }
            }
            tab.outputLineBuf = parts[parts.length - 1] ?? '';
        }
        window.clearTimeout(tab.outputLineFlushTimer);
        if (tab.outputLineBuf) {
            tab.outputLineFlushTimer = window.setTimeout(() => {
                tab.outputLineFlushTimer = 0;
                if (tab.disposed || !tab.outputLineBuf) return;
                const stripped = stripAnsiForPathScan(tab.outputLineBuf).trim();
                tab.outputLineBuf = '';
                if (stripped) {
                    previewController?.recordTerminalOutputLine(tab.id, stripped, tab.session.cwd ?? null);
                }
            }, 240);
        }
    }

    function resetTabOutputScanner(tab: TabEntry): void {
        window.clearTimeout(tab.outputLineFlushTimer);
        tab.outputLineFlushTimer = 0;
        tab.outputLineBuf = '';
        tab.outputDecoder = new TextDecoder('utf-8', { fatal: false });
    }

    async function connectTabWs(tab: TabEntry): Promise<void> {
        if (!api || tab.disposed || tab.connecting || !shouldStreamTab(tab)) return;
        if (tab.ws && (tab.ws.readyState === WebSocket.OPEN || tab.ws.readyState === WebSocket.CONNECTING)) {
            return;
        }
        window.clearTimeout(tab.wsConnectTimer);
        tab.wsConnectTimer = 0;
        window.clearTimeout(tab.reconnectTimer);
        tab.reconnectTimer = 0;
        window.clearTimeout(tab.stableOpenTimer);
        tab.stableOpenTimer = 0;
        tab.suspended = false;
        tab.connecting = true;
        try {
            const ticketResp = await api<TerminalTicketResponse>(
                `/api/terminal/sessions/${encodeURIComponent(tab.id)}/ticket`,
                {}
            );
            if (tab.disposed || !shouldStreamTab(tab)) return;
            const ticket = ticketResp?.ticket;
            if (!ticket) throw new Error('未能获取终端连接凭据');

            const ws = new WebSocket(wsUrlForSession(tab.id, ticket));
            ws.binaryType = 'arraybuffer';
            tab.ws = ws;

            tab.wsConnectTimer = window.setTimeout(() => {
                tab.wsConnectTimer = 0;
                if (tab.disposed || tab.ws !== ws) return;
                if (ws.readyState === WebSocket.CONNECTING) {
                    tab.ws = null;
                    try { ws.close(); } catch { /* ignore */ }
                    if (!tab.suspended) {
                        scheduleReconnect(tab);
                    }
                }
            }, WS_CONNECT_TIMEOUT_MS);

            ws.addEventListener('open', () => {
                window.clearTimeout(tab.wsConnectTimer);
                tab.wsConnectTimer = 0;
                if (tab.disposed || !shouldStreamTab(tab) || tab.ws !== ws) {
                    ws.close();
                    return;
                }
                if (tab.hasConnectedOnce && tab.term) {
                    // Clear before server replays 128 KiB scrollback on reconnect.
                    tab.term.reset();
                    tab.outputBytes = 0;
                    resetTabOutputScanner(tab);
                    tab.exitNoticeShown = false;
                }
                tab.hasConnectedOnce = true;
                tab.disconnected = false;
                tab.pendingInputOverflow = false;
                if (
                    !remoteMode
                    && activeSessionId === tab.id
                    && (statusBannerEl?.dataset.tone === 'error' || statusBannerEl?.textContent === '终端连接中…')
                ) {
                    setBanner('');
                }
                // Only reset reconnectAttempts after the connection stays healthy for 4s.
                window.clearTimeout(tab.stableOpenTimer);
                tab.stableOpenTimer = window.setTimeout(() => {
                    tab.stableOpenTimer = 0;
                    if (!tab.disposed && tab.ws === ws && ws.readyState === WebSocket.OPEN) {
                        tab.reconnectAttempts = 0;
                    }
                }, 4000);
                flushPendingInput(tab);
                if (isPageVisible && isTabDisplayed(tab.id)) {
                    fitTab(tab, true, true);
                }
            });

            ws.addEventListener('message', (event: MessageEvent) => {
                if (tab.disposed || tab.ws !== ws) return;
                if (event.data instanceof ArrayBuffer) {
                    const bytes = new Uint8Array(event.data);
                    if (bytes.length > 0) {
                        tab.outputBytes += bytes.length;
                        scheduleOutputSettleSync();
                        const decoded = tab.outputDecoder.decode(bytes, { stream: true });
                        if (decoded) {
                            if (KITTY_KEYBOARD_ENABLE_RE.test(decoded)) {
                                tab.kittyKeyboardActive = true;
                            }
                            feedTabOutputForArtifacts(tab, decoded);
                        }
                        tab.term?.write(bytes, () => {
                            if (!tab.disposed && tab.term && tab.pinBottomUntil > performance.now()) {
                                pinTabToBottom(tab);
                            }
                        });
                        if (!isPageVisible || !isWindowVisible() || !isTabDisplayed(tab.id)) {
                            if (!tab.unread) {
                                tab.unread = true;
                                renderTabBar();
                                renderSlotHeaders();
                                emitBadgeUpdate();
                            }
                        }
                    }
                    return;
                }
                if (typeof event.data === 'string') {
                    let msg: TerminalWsIncomingMessage | null = null;
                    try { msg = JSON.parse(event.data) as TerminalWsIncomingMessage; } catch { return; }
                    if (msg?.type === 'reset') {
                        tab.outputBytes = 0;
                        resetTabOutputScanner(tab);
                        tab.exitNoticeShown = false;
                        tab.term?.reset();
                    } else if (msg?.type === 'ready' && msg.session) {
                        tab.session = { ...tab.session, ...msg.session };
                        if (typeof msg.session.kitty_keyboard_active === 'boolean') {
                            tab.kittyKeyboardActive = msg.session.kitty_keyboard_active;
                        }
                        renderTabBar();
                        renderSlotHeaders();
                        if (activeSessionId === tab.id) {
                            renderInfoBar();
                        }
                        if (isPageVisible && isTabDisplayed(tab.id)) {
                            fitTab(tab, true, true);
                            requestAnimationFrame(() => fitTab(tab, true));
                        }
                    } else if (msg?.type === 'exit') {
                        tab.session.status = 'exited';
                        tab.session.agent_state = 'exited';
                        tab.session.exit_code = msg.code ?? null;
                        prevAgentStates.set(tab.id, 'exited');
                        writeExitNotice(tab, msg.code ?? null);
                        renderTabBar();
                        renderSlotHeaders();
                        emitBadgeUpdate();
                        if (activeSessionId === tab.id) renderInfoBar();
                        if (jumpPaletteOpen) renderJumpPaletteList(false);
                    } else if (msg?.type === 'error' && msg.message) {
                        if (tab.disposed || (!isTabDisplayed(tab.id) && activeSessionId !== tab.id)) return;
                        const text = String(msg.message).trim();
                        if (!text) return;
                        if (tab.session.status === 'exited' && text === '终端会话已关闭') return;
                        setBanner(text, 'error');
                    }
                }
            });

            ws.addEventListener('close', () => {
                window.clearTimeout(tab.wsConnectTimer);
                tab.wsConnectTimer = 0;
                window.clearTimeout(tab.stableOpenTimer);
                tab.stableOpenTimer = 0;
                if (tab.ws === ws) tab.ws = null;
                if (tab.disposed || tab.suspended) return;
                scheduleReconnect(tab);
            });
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            if (!tab.disposed && !tab.suspended && errInfo.status !== 404 && errInfo.status !== 403) {
                if (!remoteMode && (activeSessionId === tab.id || isTabDisplayed(tab.id))) {
                    setBanner('终端连接失败，正在重试：' + errorMessage(err), 'error');
                }
                scheduleReconnect(tab);
            }
        } finally {
            tab.connecting = false;
        }
    }

    function disposeTab(id: string): void {
        const tab = tabs.get(id);
        if (!tab) return;
        tab.disposed = true;
        window.clearTimeout(tab.wsConnectTimer);
        tab.wsConnectTimer = 0;
        window.clearTimeout(tab.reconnectTimer);
        window.clearTimeout(tab.stableOpenTimer);
        window.clearTimeout(tab.outputLineFlushTimer);
        tab.outputLineFlushTimer = 0;
        tab.outputLineBuf = '';
        tab.imeController?.dispose();
        tab.imeController = null;
        tab.cleanupListeners?.();
        tab.cleanupListeners = null;
        if (tab.ws) {
            try { tab.ws.close(); } catch { /* ignore */ }
            tab.ws = null;
        }
        try { tab.term?.dispose(); } catch { /* ignore */ }
        tab.paneEl?.remove();
        tabs.delete(id);
        prevAgentStates.delete(id);
        if (attentionToastSessionId === id) {
            hideAttentionToast();
        }
        previewController?.onSessionClosed(id);
    }

    function applyGridTrackTemplates(): void {
        const def = currentPresetDef();
        if (def.cols * def.rows <= 1) {
            stageEl.style.gridTemplateColumns = 'minmax(0, 1fr)';
            stageEl.style.gridTemplateRows = 'minmax(0, 1fr)';
            return;
        }
        if (zoomedSlotIndex !== null) {
            stageEl.style.gridTemplateColumns = 'minmax(0, 1fr)';
            stageEl.style.gridTemplateRows = 'minmax(0, 1fr)';
            return;
        }
        const colTracks: string[] = [];
        for (let c = 0; c < def.cols; c++) {
            if (isColumnCollapsed(c)) {
                colTracks.push('34px');
            } else {
                const w = colWeights[c] ?? (1 / def.cols);
                colTracks.push(`minmax(0, ${(w * 100).toFixed(4)}fr)`);
            }
            if (c < def.cols - 1) colTracks.push('1px');
        }
        const rowTracks: string[] = [];
        for (let r = 0; r < def.rows; r++) {
            if (isRowCollapsed(r)) {
                rowTracks.push('32px');
            } else {
                const h = rowWeights[r] ?? (1 / def.rows);
                rowTracks.push(`minmax(0, ${(h * 100).toFixed(4)}fr)`);
            }
            if (r < def.rows - 1) rowTracks.push('1px');
        }
        stageEl.style.gridTemplateColumns = colTracks.join(' ');
        stageEl.style.gridTemplateRows = rowTracks.join(' ');
    }

    function resetWeightsToEqual(): void {
        captureDisplayedBottomState(false);
        const def = currentPresetDef();
        colWeights = equalWeights(def.cols);
        rowWeights = equalWeights(def.rows);
        persistLayout();
        applyGridTrackTemplates();
        renderLayoutMenuState();
        if (isPageVisible) {
            requestAnimationFrame(() => applyPostGeometryPinAndFit(true, false));
        }
    }

    function attachSplitterEvents(splitter: SplitterNode): void {
        splitter.el.addEventListener('dblclick', ev => {
            ev.preventDefault();
            ev.stopPropagation();
            resetWeightsToEqual();
        });

        splitter.el.addEventListener('pointerdown', ev => {
            if (ev.button !== 0 || zoomedSlotIndex !== null) return;
            if (
                (splitter.kind === 'col' || splitter.kind === 'corner')
                && (isColumnCollapsed(splitter.colIndex) || isColumnCollapsed(splitter.colIndex + 1))
            ) {
                return;
            }
            if (
                (splitter.kind === 'row' || splitter.kind === 'corner')
                && (isRowCollapsed(splitter.rowIndex) || isRowCollapsed(splitter.rowIndex + 1))
            ) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();

            const def = currentPresetDef();
            const stageRect = stageEl.getBoundingClientRect();
            const availW = Math.max(1, stageRect.width - Math.max(0, def.cols - 1));
            const availH = Math.max(1, stageRect.height - Math.max(0, def.rows - 1));
            const startX = ev.clientX;
            const startY = ev.clientY;
            const startCols = [...colWeights];
            const startRows = [...rowWeights];
            const pointerId = ev.pointerId;

            try {
                splitter.el.setPointerCapture(pointerId);
            } catch {
                // Synthetic tests may dispatch pointerdown without active pointer capture
            }

            captureDisplayedBottomState(false);
            stageEl.dataset.resizing = 'true';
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
                        colWeights[idx] = nextA;
                        colWeights[idx + 1] = nextB;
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
                        rowWeights[idx] = nextA;
                        rowWeights[idx + 1] = nextB;
                        changed = true;
                    }
                }
                if (changed) {
                    applyGridTrackTemplates();
                    for (const sid of displayedSessionIds()) {
                        const tab = tabs.get(sid);
                        if (tab && !tab.disposed && tab.wasAtBottomBeforeGeometry) {
                            pinTabToBottom(tab);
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
                splitter.el.removeEventListener('lostpointercapture', finishSplitterDrag);
                try {
                    if (splitter.el.hasPointerCapture?.(pointerId)) {
                        splitter.el.releasePointerCapture(pointerId);
                    }
                } catch {
                    // Ignore release failure
                }
                delete stageEl.dataset.resizing;
                delete splitter.el.dataset.dragging;
                delete document.documentElement.dataset.termResizing;
                persistLayout();
                renderLayoutMenuState();
                applyPostGeometryPinAndFit(true, false);
            };

            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', finishSplitterDrag);
            window.addEventListener('pointercancel', finishSplitterDrag);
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
            if (!isMultiPane() || collapsedSlots.has(node.index)) return;
            const target = ev.target instanceof Element ? ev.target : null;
            const isInteractive = Boolean(target?.closest('button, a, input, select, textarea, [role="button"]'));
            const targetInXterm = Boolean(target?.closest('.xterm'));
            const sid = slotSessionIds[node.index] ?? null;
            if (!targetInXterm || node.index !== focusedSlotIndex || activeSessionId !== sid) {
                focusSlot(node.index, !isInteractive && !targetInXterm);
            }
            if (!isInteractive && sid) {
                acknowledgeSession(sid);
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
            const sid = slotSessionIds[node.index];
            if (sid) openProxyPopover(sid, proxyEl);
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
            const sid = slotSessionIds[node.index];
            if (sid) void restartSession(sid, restartBtnSlot);
        });

        clearBtnSlot.addEventListener('click', ev => {
            ev.stopPropagation();
            const sid = slotSessionIds[node.index];
            if (!sid) return;
            focusSlot(node.index, true);
            const tab = tabs.get(sid);
            tab?.term?.clear();
            focusTerminalEntry(tab);
        });

        closeBtnSlot.addEventListener('click', ev => {
            ev.stopPropagation();
            const sid = slotSessionIds[node.index];
            if (sid) {
                void closeSession(sid);
            } else {
                collapseEmptySlot(node.index);
            }
        });

        // Empty slot actions
        emptyNewBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            focusSlot(node.index, false);
            void createShellSession(node.index);
        });

        emptyLauncherBtnSlot.addEventListener('click', ev => {
            ev.stopPropagation();
            focusSlot(node.index, false);
            openQuickLaunch(node.index, emptyLauncherBtnSlot);
        });

        // Drag-and-drop swap between slots
        headEl.addEventListener('dragstart', ev => {
            if (ev.target instanceof Element && ev.target.closest('button, a, input, select')) {
                ev.preventDefault();
                return;
            }
            draggingSlotIndex = node.index;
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
            draggingSlotIndex = null;
            for (const other of slotNodes) {
                delete other.slotEl.dataset.dragging;
                delete other.slotEl.dataset.dragOver;
            }
        });

        slotEl.addEventListener('dragover', ev => {
            const types = Array.from(ev.dataTransfer?.types || []);
            const isSlotDrag = draggingSlotIndex !== null || types.includes(TERM_SLOT_DRAG_MIME);
            if (!isSlotDrag || draggingSlotIndex === node.index) return;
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
            if (draggingSlotIndex === null && !hasSlotMime) {
                return;
            }
            ev.preventDefault();
            let sourceIdx = draggingSlotIndex;
            if (sourceIdx === null && dt) {
                const raw = dt.getData(TERM_SLOT_DRAG_MIME).trim();
                if (/^\d+$/.test(raw)) {
                    sourceIdx = Number.parseInt(raw, 10);
                }
            }
            draggingSlotIndex = null;
            for (const other of slotNodes) {
                delete other.slotEl.dataset.dragging;
                delete other.slotEl.dataset.dragOver;
            }
            if (sourceIdx !== null && sourceIdx !== node.index && sourceIdx >= 0 && sourceIdx < slotSessionIds.length) {
                swapSlots(sourceIdx, node.index);
            }
        });

        return node;
    }

    function ensureGridSkeleton(): void {
        const def = currentPresetDef();
        const targetCount = def.cols * def.rows;
        const dimsChanged = builtGridCols !== def.cols || builtGridRows !== def.rows;

        if (!dimsChanged && slotNodes.length === targetCount) {
            return;
        }

        // Reuse existing SlotNodes in place (prioritizing nodes that already mount target sessions)
        // so live xterm subtrees are never detached or reparented across 1x1 <-> 1x2 <-> 2x2 transitions.
        const available = [...slotNodes];
        const nextSlots: Array<SlotNode | null> = Array.from({ length: targetCount }, () => null);
        const claimed = new Set<SlotNode>();

        for (let i = 0; i < targetCount; i++) {
            const desiredSid = slotSessionIds[i] ?? null;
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
                    parkingEl.append(child);
                    child.hidden = true;
                }
            }
            removedNode.mountedSessionId = null;
            removedNode.slotEl.remove();
        }

        slotNodes = finalizedSlots;
        if (newFrag.childNodes.length > 0) {
            stageEl.append(newFrag);
        }

        if (dimsChanged) {
            for (const oldSplitter of splitterNodes) {
                oldSplitter.el.remove();
            }
            splitterNodes = [];
            builtGridCols = def.cols;
            builtGridRows = def.rows;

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
                    splitterNodes.push(sNode);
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
                    splitterNodes.push(sNode);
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
                        splitterNodes.push(sNode);
                        splitterFrag.append(el);
                    }
                }

                stageEl.append(splitterFrag);
            }
        }
    }

    function renderSlotHeaders(): void {
        if (!isMultiPane()) return;
        const unassigned = unassignedSessionIds();
        const def = currentPresetDef();

        for (const node of slotNodes) {
            const sid = slotSessionIds[node.index] ?? null;
            const tab = sid ? tabs.get(sid) : null;
            const isFocused = node.index === focusedSlotIndex;
            const isZoomed = zoomedSlotIndex === node.index;
            const isCollapsed = zoomedSlotIndex === null && collapsedSlots.has(node.index);
            const isVerticalRail = isColumnCollapsed(node.col);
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

            const canCollapse = canCollapseSlot(node.index);
            node.collapseBtn.hidden = isZoomed || !canCollapse;
            node.collapseBtn.disabled = !canCollapse;

            node.zoomBtn.setAttribute('aria-pressed', String(isZoomed));
            const zoomShortcutText = formatShortcutBinding(shortcutsConfig.bindings.toggle_zoom, isMac);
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
                node.proxyEl.disabled = remoteMode;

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
                node.emptyNewBtn.disabled = remoteMode || creatingShell;
                node.emptyLauncherBtn.disabled = remoteMode;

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

    function renderEmptySlotAttachOptions(node: SlotNode, unassigned: readonly string[]): void {
        if (unassigned.length === 0) {
            node.emptyAttachWrapEl.hidden = true;
            node.emptyAttachWrapEl.dataset.sig = '';
            node.emptyAttachWrapEl.replaceChildren();
            return;
        }
        const sig = unassigned
            .map(id => {
                const t = tabs.get(id);
                return `${id}:${t?.session.tool_kind || ''}:${t?.session.cwd || ''}`;
            })
            .join('|');
        if (node.emptyAttachWrapEl.dataset.sig === sig && !node.emptyAttachWrapEl.hidden) {
            return;
        }
        node.emptyAttachWrapEl.dataset.sig = sig;
        node.emptyAttachWrapEl.hidden = false;

        const frag = document.createDocumentFragment();
        const quickIds = unassigned.slice(0, 3);
        for (const sid of quickIds) {
            const t = tabs.get(sid);
            if (!t) continue;
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'quiet-button term-slot-attach-pill';
            pill.dataset.slotAttachSession = sid;
            pill.title = t.session.cwd || toolBadgeText(t.session.tool_kind);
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
            select.setAttribute('aria-label', '选择已有会话放入此窗格');
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.textContent = `更多会话 (${unassigned.length})`;
            select.append(placeholder);
            for (const sid of unassigned) {
                const t = tabs.get(sid);
                if (!t) continue;
                const opt = document.createElement('option');
                opt.value = sid;
                opt.textContent = `${toolBadgeText(t.session.tool_kind)} ${pathBasename(t.session.cwd)}`;
                select.append(opt);
            }
            select.addEventListener('change', () => {
                const picked = select.value;
                select.value = '';
                if (picked && tabs.has(picked)) {
                    assignSessionToSlot(node.index, picked, true);
                }
            });
            frag.append(select);
        }

        node.emptyAttachWrapEl.replaceChildren(frag);
    }

    function reconcileStageLayout(): void {
        const multi = isMultiPane();
        const hasSessions = sessionsOrder.length > 0;
        stageEl.dataset.layout = layoutPreset;
        stageEl.dataset.multipane = String(multi);
        stageEl.dataset.layoutMode = multi ? 'multi' : 'single';
        stageEl.dataset.zoomed = String(multi && zoomedSlotIndex !== null);

        if (zoomRestoreBtn) {
            zoomRestoreBtn.hidden = !(hasSessions && multi && zoomedSlotIndex !== null);
        }

        ensureGridSkeleton();
        applyGridTrackTemplates();

        if (!multi) {
            const singleNode = slotNodes[0];
            const singleId = slotSessionIds[0] && tabs.has(slotSessionIds[0]) ? slotSessionIds[0] : null;
            slotSessionIds = [singleId];

            for (const [sid, tab] of tabs.entries()) {
                if (sid !== singleId) {
                    if (tab.paneEl.parentElement !== parkingEl) {
                        parkingEl.append(tab.paneEl);
                    }
                    tab.paneEl.hidden = true;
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
                    const tab = tabs.get(singleId);
                    if (tab) {
                        if (tab.paneEl.parentElement !== singleNode.bodyEl) {
                            singleNode.bodyEl.append(tab.paneEl);
                        }
                        tab.paneEl.hidden = false;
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
        for (let i = 0; i < slotNodes.length; i++) {
            const rawId = slotSessionIds[i] ?? null;
            const validId = rawId && tabs.has(rawId) && !assignedSet.has(rawId) ? rawId : null;
            slotSessionIds[i] = validId;
            if (validId) assignedSet.add(validId);
            desiredBySlot.set(i, validId);
        }

        // Park any panes that are no longer assigned to any slot
        for (const [sid, tab] of tabs.entries()) {
            if (!assignedSet.has(sid)) {
                if (tab.paneEl.parentElement !== parkingEl) {
                    parkingEl.append(tab.paneEl);
                }
                tab.paneEl.hidden = true;
            }
        }

        for (const node of slotNodes) {
            const targetId = desiredBySlot.get(node.index) ?? null;
            const isZoomedOut = zoomedSlotIndex !== null && zoomedSlotIndex !== node.index;
            node.slotEl.hidden = isZoomedOut;
            node.slotEl.style.removeProperty('width');
            node.slotEl.style.removeProperty('height');
            node.headEl.hidden = false;

            if (zoomedSlotIndex !== null && zoomedSlotIndex === node.index) {
                node.slotEl.style.gridColumn = '1';
                node.slotEl.style.gridRow = '1';
            } else {
                node.slotEl.style.gridColumn = String(node.col * 2 + 1);
                node.slotEl.style.gridRow = String(node.row * 2 + 1);
            }

            if (targetId) {
                const tab = tabs.get(targetId);
                if (tab) {
                    if (tab.paneEl.parentElement !== node.bodyEl) {
                        node.bodyEl.append(tab.paneEl);
                    }
                    tab.paneEl.hidden = false;
                    node.mountedSessionId = targetId;
                }
            } else {
                node.mountedSessionId = null;
            }
        }

        for (const sNode of splitterNodes) {
            sNode.el.hidden = zoomedSlotIndex !== null;
        }

        renderSlotHeaders();
    }

    function syncActiveFromFocusedSlot(): void {
        const count = slotCount();
        focusedSlotIndex = clampNumber(focusedSlotIndex, 0, Math.max(0, count - 1));
        if (zoomedSlotIndex !== null && (zoomedSlotIndex < 0 || zoomedSlotIndex >= count || !isMultiPane())) {
            zoomedSlotIndex = null;
        }
        const focusedSid = slotSessionIds[focusedSlotIndex] ?? null;
        activeSessionId = focusedSid && tabs.has(focusedSid) ? focusedSid : null;
        const activeCwd = activeSessionId ? (tabs.get(activeSessionId)?.session.cwd ?? null) : null;
        previewController?.onFocusedSessionChanged(activeSessionId, activeCwd);
    }

    function collapseSlot(slotIdx: number): void {
        if (!canCollapseSlot(slotIdx)) return;
        captureDisplayedBottomState(false);
        collapsedSlots.add(slotIdx);
        if (focusedSlotIndex === slotIdx) {
            const count = slotCount();
            let nextFocus: number | null = null;
            for (let i = 0; i < count; i++) {
                if (!collapsedSlots.has(i) && slotSessionIds[i] && tabs.has(slotSessionIds[i]!)) {
                    nextFocus = i;
                    break;
                }
            }
            if (nextFocus === null) {
                for (let i = 0; i < count; i++) {
                    if (!collapsedSlots.has(i)) {
                        nextFocus = i;
                        break;
                    }
                }
            }
            if (nextFocus !== null) {
                focusedSlotIndex = nextFocus;
            }
        }
        syncActiveFromFocusedSlot();
        reconcileStageLayout();
        renderTabBar();
        renderInfoBar();
        emitBadgeUpdate();
        if (isPageVisible) {
            requestAnimationFrame(() => {
                applyPostGeometryPinAndFit(true, true);
                if (activeSessionId) {
                    focusTerminalEntry(tabs.get(activeSessionId));
                }
            });
        }
    }

    function expandSlot(slotIdx: number, focusTerm = true): void {
        if (!collapsedSlots.has(slotIdx)) return;
        captureDisplayedBottomState(false);
        collapsedSlots.delete(slotIdx);
        focusedSlotIndex = clampNumber(slotIdx, 0, Math.max(0, slotCount() - 1));
        syncActiveFromFocusedSlot();
        reconcileStageLayout();
        renderTabBar();
        renderInfoBar();
        scrollActiveTabIntoView();
        emitBadgeUpdate();
        if (isPageVisible) {
            requestAnimationFrame(() => {
                applyPostGeometryPinAndFit(true, true);
                if (focusTerm && activeSessionId) {
                    focusTerminalEntry(tabs.get(activeSessionId));
                }
            });
        }
    }

    function focusSlot(slotIdx: number, focusTerm = true): void {
        const count = slotCount();
        if (slotIdx < 0 || slotIdx >= count) return;
        if (collapsedSlots.has(slotIdx)) {
            expandSlot(slotIdx, focusTerm);
            return;
        }
        focusedSlotIndex = slotIdx;
        const sid = slotSessionIds[slotIdx] ?? null;
        activeSessionId = sid && tabs.has(sid) ? sid : null;

        if (activeSessionId) {
            const tab = tabs.get(activeSessionId);
            if (tab && isPageVisible && tab.unread) {
                tab.unread = false;
            }
        }

        renderSlotHeaders();
        renderTabBar();
        renderInfoBar();
        scrollActiveTabIntoView();
        emitBadgeUpdate();
        const focusedCwd = activeSessionId ? (tabs.get(activeSessionId)?.session.cwd ?? null) : null;
        previewController?.onFocusedSessionChanged(activeSessionId, focusedCwd);

        if (focusTerm && activeSessionId && isPageVisible) {
            focusTerminalEntry(tabs.get(activeSessionId));
        }
    }

    function assignSessionToSlot(slotIdx: number, sessionId: string, focusTerm = true): void {
        if (!tabs.has(sessionId)) return;
        const count = slotCount();
        const target = clampNumber(slotIdx, 0, Math.max(0, count - 1));
        // Prevent duplicate placement of the same session in two slots simultaneously
        for (let i = 0; i < slotSessionIds.length; i++) {
            if (i !== target && slotSessionIds[i] === sessionId) {
                slotSessionIds[i] = null;
            }
        }
        slotSessionIds[target] = sessionId;
        collapsedSlots.delete(target);
        focusedSlotIndex = target;
        if (zoomedSlotIndex !== null) {
            zoomedSlotIndex = target;
        }
        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(focusTerm, true);
    }

    function swapSlots(indexA: number, indexB: number): void {
        if (indexA === indexB) return;
        if (indexA < 0 || indexB < 0 || indexA >= slotSessionIds.length || indexB >= slotSessionIds.length) {
            return;
        }
        const temp = slotSessionIds[indexA];
        slotSessionIds[indexA] = slotSessionIds[indexB];
        slotSessionIds[indexB] = temp;

        if (focusedSlotIndex === indexA) focusedSlotIndex = indexB;
        else if (focusedSlotIndex === indexB) focusedSlotIndex = indexA;

        if (zoomedSlotIndex === indexA) zoomedSlotIndex = indexB;
        else if (zoomedSlotIndex === indexB) zoomedSlotIndex = indexA;

        const aCollapsed = collapsedSlots.has(indexA);
        const bCollapsed = collapsedSlots.has(indexB);
        if (aCollapsed !== bCollapsed) {
            if (bCollapsed) collapsedSlots.add(indexA);
            else collapsedSlots.delete(indexA);
            if (aCollapsed) collapsedSlots.add(indexB);
            else collapsedSlots.delete(indexB);
        }

        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(true, true);
    }

    function setZoomedSlot(slotIdx: number | null): void {
        if (!isMultiPane()) {
            zoomedSlotIndex = null;
            return;
        }
        captureDisplayedBottomState(false);
        if (slotIdx === null) {
            zoomedSlotIndex = null;
        } else {
            collapsedSlots.clear();
            const clamped = clampNumber(slotIdx, 0, Math.max(0, slotCount() - 1));
            zoomedSlotIndex = clamped;
            focusedSlotIndex = clamped;
        }
        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(true, true);
    }

    function toggleZoomForSlot(slotIdx: number): void {
        if (!isMultiPane()) return;
        if (zoomedSlotIndex === slotIdx) {
            setZoomedSlot(null);
        } else {
            setZoomedSlot(slotIdx);
        }
    }

    function smallestPresetForSessionCount(occupiedCount: number, current: LayoutPresetId): LayoutPresetId {
        if (occupiedCount <= 1) return '1x1';
        if (occupiedCount <= 2) return current === '2x1' ? '2x1' : '1x2';
        if (occupiedCount <= 4) return '2x2';
        if (occupiedCount <= 6) return '2x3';
        return '3x3';
    }

    function collapseSplitLayoutToFit(opts: {
        preferredFocusSessionId?: string | null;
        fallbackSlotIdx?: number;
        focusTerm?: boolean;
    } = {}): boolean {
        if (!isMultiPane()) return false;
        const surviving: string[] = [];
        const seen = new Set<string>();
        for (const sid of slotSessionIds) {
            if (sid && tabs.has(sid) && !seen.has(sid)) {
                seen.add(sid);
                surviving.push(sid);
            }
        }
        const targetPreset = smallestPresetForSessionCount(surviving.length, layoutPreset);
        if (targetPreset === layoutPreset && surviving.length > 0) {
            return false;
        }

        captureDisplayedBottomState(false);
        const nextDef = LAYOUT_PRESET_MAP[targetPreset];
        const nextCount = nextDef.cols * nextDef.rows;
        layoutPreset = targetPreset;
        colWeights = equalWeights(nextDef.cols);
        rowWeights = equalWeights(nextDef.rows);
        zoomedSlotIndex = null;
        collapsedSlots.clear();
        pendingTargetSlotIndex = null;

        const nextSlots: Array<string | null> = Array.from({ length: nextCount }, (_, i) => surviving[i] ?? null);
        slotSessionIds = nextSlots;

        const prefId = opts.preferredFocusSessionId;
        if (prefId && nextSlots.includes(prefId)) {
            focusedSlotIndex = nextSlots.indexOf(prefId);
        } else if (surviving.length > 0) {
            const fallbackIdx = typeof opts.fallbackSlotIdx === 'number' ? opts.fallbackSlotIdx : 0;
            focusedSlotIndex = clampNumber(fallbackIdx, 0, surviving.length - 1);
        } else {
            focusedSlotIndex = 0;
        }

        syncActiveFromFocusedSlot();
        persistLayout();
        renderLayoutMenuState();
        commitLayoutAndRefresh(opts.focusTerm ?? isPageVisible, true);
        return true;
    }

    function collapseEmptySlot(emptySlotIdx: number): boolean {
        if (!isMultiPane()) return false;
        if (emptySlotIdx < 0 || emptySlotIdx >= slotSessionIds.length) return false;
        if (slotSessionIds[emptySlotIdx]) return false;

        const prevFocusedSession = slotSessionIds[focusedSlotIndex] ?? activeSessionId;
        if (collapseSplitLayoutToFit({
            preferredFocusSessionId: prevFocusedSession,
            fallbackSlotIdx: Math.max(0, emptySlotIdx - 1),
            focusTerm: isPageVisible,
        })) {
            return true;
        }

        // Preset cannot shrink further (e.g. 2x2 with 3 occupied + 1 empty): focus nearest occupied pane.
        let nearestIdx = -1;
        for (let offset = 1; offset < slotSessionIds.length; offset++) {
            const left = emptySlotIdx - offset;
            if (left >= 0 && slotSessionIds[left] && !collapsedSlots.has(left)) {
                nearestIdx = left;
                break;
            }
            const right = emptySlotIdx + offset;
            if (right < slotSessionIds.length && slotSessionIds[right] && !collapsedSlots.has(right)) {
                nearestIdx = right;
                break;
            }
        }
        if (nearestIdx < 0) {
            nearestIdx = slotSessionIds.findIndex(sid => Boolean(sid && tabs.has(sid)));
        }
        if (nearestIdx >= 0) {
            focusSlot(nearestIdx, true);
            return true;
        }
        return false;
    }

    function switchLayoutPreset(
        nextPreset: LayoutPresetId,
        opts: { autoFillBackground?: boolean } = {}
    ): void {
        closeProxyPopover(false);
        if (nextPreset === layoutPreset) {
            closeLayoutMenu(false);
            return;
        }

        captureDisplayedBottomState(false);
        const autoFillBackground = opts.autoFillBackground !== false;
        const prevSlots = [...slotSessionIds];
        const prevFocusedSession = slotSessionIds[focusedSlotIndex] ?? activeSessionId;
        const nextDef = LAYOUT_PRESET_MAP[nextPreset];
        const nextCount = nextDef.cols * nextDef.rows;

        layoutPreset = nextPreset;
        colWeights = equalWeights(nextDef.cols);
        rowWeights = equalWeights(nextDef.rows);
        zoomedSlotIndex = null;
        collapsedSlots.clear();
        pendingTargetSlotIndex = null;

        const nextSlots: Array<string | null> = Array.from({ length: nextCount }, () => null);

        if (nextCount === 1) {
            const chosen = (prevFocusedSession && tabs.has(prevFocusedSession))
                ? prevFocusedSession
                : (prevSlots.find(sid => sid && tabs.has(sid)) || sessionsOrder[0] || null);
            nextSlots[0] = chosen;
            focusedSlotIndex = 0;
        } else if (nextCount >= prevSlots.length) {
            const used = new Set<string>();
            for (let i = 0; i < prevSlots.length; i++) {
                const sid = prevSlots[i];
                if (sid && tabs.has(sid) && !used.has(sid)) {
                    nextSlots[i] = sid;
                    used.add(sid);
                }
            }
            if (autoFillBackground) {
                const remaining = sessionsOrder.filter(sid => tabs.has(sid) && !used.has(sid));
                let remCursor = 0;
                for (let i = prevSlots.length; i < nextCount && remCursor < remaining.length; i++) {
                    nextSlots[i] = remaining[remCursor++];
                }
            }
            if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
                focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
            } else {
                focusedSlotIndex = clampNumber(focusedSlotIndex, 0, nextCount - 1);
            }
        } else {
            const used = new Set<string>();
            for (let i = 0; i < nextCount; i++) {
                const sid = prevSlots[i];
                if (sid && tabs.has(sid) && !used.has(sid)) {
                    nextSlots[i] = sid;
                    used.add(sid);
                }
            }
            if (prevFocusedSession && tabs.has(prevFocusedSession) && !nextSlots.includes(prevFocusedSession)) {
                const emptyIdx = nextSlots.indexOf(null);
                const targetIdx = emptyIdx >= 0 ? emptyIdx : nextCount - 1;
                nextSlots[targetIdx] = prevFocusedSession;
                focusedSlotIndex = targetIdx;
            } else if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
                focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
            } else {
                focusedSlotIndex = clampNumber(focusedSlotIndex, 0, nextCount - 1);
            }
        }

        slotSessionIds = nextSlots;
        syncActiveFromFocusedSlot();
        persistLayout();
        renderLayoutMenuState();
        closeLayoutMenu(false);
        commitLayoutAndRefresh(true, true);
    }

    function commitLayoutAndRefresh(focusTerm: boolean, forceResize = false): void {
        if (isPageVisible) {
            for (const sid of displayedSessionIds()) {
                const tab = tabs.get(sid);
                if (tab?.unread) tab.unread = false;
            }
        }

        reconcileStageLayout();
        renderTabBar();
        renderInfoBar();
        renderEmptyState();
        renderLayoutMenuState();
        scrollActiveTabIntoView();
        emitBadgeUpdate();
        syncTabStreams();

        const active = activeSessionId ? tabs.get(activeSessionId) : null;
        if (active) {
            if (active.disconnected && isPageVisible) {
                showReconnectBanner(active);
            } else if (!active.disconnected && !remoteMode && statusBannerEl?.dataset.tone === 'error') {
                setBanner('');
            }
        } else if (!remoteMode && statusBannerEl?.dataset.tone === 'error' && displayedSessionIds().length === 0) {
            setBanner('');
        }

        if (isPageVisible) {
            requestAnimationFrame(() => {
                scrollActiveTabIntoView();
                applyPostGeometryPinAndFit(forceResize, false);
                if (focusTerm && active && !quickLaunchOpen && !jumpPaletteOpen) {
                    focusTerminalEntry(active);
                }
            });
        }
    }

    function scrollActiveTabIntoView(): void {
        if (!activeSessionId || !tabListEl || !isPageVisible) return;
        const activeTabEl = tabListEl.querySelector<HTMLElement>(`.term-tab[data-session-id="${CSS.escape(activeSessionId)}"]`);
        activeTabEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    }

    function selectSession(id: string | null, focusTerm = true): void {
        if (!isMultiPane()) {
            const chosen = id && tabs.has(id) ? id : (sessionsOrder[0] || null);
            slotSessionIds = [chosen];
            focusedSlotIndex = 0;
            syncActiveFromFocusedSlot();
            commitLayoutAndRefresh(focusTerm, false);
            return;
        }

        if (id && tabs.has(id)) {
            const existingIdx = slotSessionIds.indexOf(id);
            if (existingIdx >= 0) {
                collapsedSlots.delete(existingIdx);
                focusedSlotIndex = existingIdx;
                if (zoomedSlotIndex !== null && zoomedSlotIndex !== existingIdx) {
                    zoomedSlotIndex = existingIdx;
                }
            } else {
                const targetIdx = zoomedSlotIndex !== null
                    ? zoomedSlotIndex
                    : clampNumber(focusedSlotIndex, 0, Math.max(0, slotCount() - 1));
                collapsedSlots.delete(targetIdx);
                slotSessionIds[targetIdx] = id;
                focusedSlotIndex = targetIdx;
            }
        } else if (sessionsOrder.length > 0 && slotSessionIds.every(s => !s || !tabs.has(s))) {
            // Initial hydration of an empty multi-pane grid when sessions exist
            for (let i = 0; i < slotSessionIds.length && i < sessionsOrder.length; i++) {
                slotSessionIds[i] = sessionsOrder[i];
            }
            focusedSlotIndex = 0;
        }

        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(focusTerm, false);
    }

    function renderEmptyState(): void {
        const hasSessions = sessionsOrder.length > 0;
        if (tabBarEl) tabBarEl.hidden = !hasSessions;
        if (emptyEl) emptyEl.hidden = hasSessions;
        if (infoBarEl) infoBarEl.hidden = !hasSessions || isMultiPane();
        if (workspaceBodyEl) workspaceBodyEl.hidden = !hasSessions;
        stageEl.hidden = !hasSessions;
        if (!hasSessions) {
            collapsedSlots.clear();
            closeLayoutMenu(false);
        }
        previewController?.syncHasSessions(hasSessions);
        syncPolling();
    }

    function renderTabBar(): void {
        if (!tabListEl) return;
        const existingById = new Map<string, HTMLElement>();
        for (const child of Array.from(tabListEl.children)) {
            if (child instanceof HTMLElement) {
                const sid = child.dataset.sessionId;
                if (sid) existingById.set(sid, child);
            }
        }
        const activeIds = new Set(sessionsOrder);
        for (const [sid, el] of existingById.entries()) {
            if (!activeIds.has(sid)) {
                el.remove();
                existingById.delete(sid);
            }
        }

        const multi = isMultiPane();
        const visibleSet = new Set<string>();
        if (multi) {
            for (const sid of slotSessionIds) {
                if (sid) visibleSet.add(sid);
            }
        }

        let prevNode: HTMLElement | null = null;
        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
            if (!tab) continue;
            const s = tab.session;
            const isActive = id === activeSessionId;
            const isVisibleInGrid = multi && visibleSet.has(id);
            const isDisplayedInPane = multi && isTabDisplayed(id);
            const agentState = effectiveAgentState(s);
            const isExited = agentState === 'exited';
            const dirName = pathBasename(s.cwd);
            const toolName = toolBadgeText(s.tool_kind);
            const titleKey = dirName ? `${toolName}\u0000${dirName}` : toolName;
            const tooltipParts = [`${s.title || toolName} (${agentStateLabel(agentState)})`];
            if (s.cwd) tooltipParts.push(s.cwd);
            if (s.last_line) tooltipParts.push(s.last_line);
            const tooltip = tooltipParts.join('\n');
            const statusAttr = isExited ? 'exited' : (tab.unread ? 'unread' : 'running');

            let item = existingById.get(id);
            if (!item) {
                item = document.createElement('div');
                item.className = 'term-tab';
                item.dataset.sessionId = id;
                item.setAttribute('role', 'presentation');

                const mainBtn = document.createElement('button');
                mainBtn.type = 'button';
                mainBtn.className = 'term-tab-main';
                mainBtn.setAttribute('role', 'tab');

                const dot = document.createElement('span');
                dot.className = 'term-tab-dot';
                dot.setAttribute('aria-hidden', 'true');

                const titleSpan = document.createElement('span');
                titleSpan.className = 'term-tab-title';

                const tabStatePill = document.createElement('span');
                tabStatePill.className = 'term-state-pill term-tab-state';
                tabStatePill.hidden = true;

                mainBtn.append(dot, titleSpan, tabStatePill);
                mainBtn.addEventListener('click', () => {
                    selectSession(id, true);
                    acknowledgeSession(id);
                });
                mainBtn.addEventListener('keydown', (event: KeyboardEvent) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    if (sessionsOrder.length < 2) return;
                    event.preventDefault();
                    const curIdx = sessionsOrder.indexOf(id);
                    if (curIdx < 0) return;
                    let targetIdx = curIdx;
                    if (event.key === 'ArrowRight') targetIdx = (curIdx + 1) % sessionsOrder.length;
                    else if (event.key === 'ArrowLeft') targetIdx = (curIdx - 1 + sessionsOrder.length) % sessionsOrder.length;
                    else if (event.key === 'Home') targetIdx = 0;
                    else if (event.key === 'End') targetIdx = sessionsOrder.length - 1;
                    const targetId = sessionsOrder[targetIdx];
                    if (targetId) {
                        selectSession(targetId, false);
                        acknowledgeSession(targetId);
                        const nextBtn = tabListEl.querySelector<HTMLButtonElement>(
                            `.term-tab[data-session-id="${CSS.escape(targetId)}"] .term-tab-main`
                        );
                        nextBtn?.focus();
                    }
                });

                const closeTabBtn = document.createElement('button');
                closeTabBtn.type = 'button';
                closeTabBtn.className = 'term-tab-close';
                closeTabBtn.title = '关闭会话';
                closeTabBtn.textContent = '×';
                closeTabBtn.addEventListener('click', (event: MouseEvent) => {
                    event.stopPropagation();
                    void closeSession(id);
                });

                item.append(mainBtn, closeTabBtn);
            }

            item.dataset.active = String(isActive);
            item.dataset.visibleInGrid = String(isVisibleInGrid);
            item.dataset.status = statusAttr;
            item.dataset.agentState = agentState;
            const mainBtn = item.querySelector<HTMLButtonElement>('.term-tab-main');
            const dotSpan = item.querySelector<HTMLSpanElement>('.term-tab-dot');
            const titleSpan = item.querySelector<HTMLSpanElement>('.term-tab-title');
            const tabStatePill = item.querySelector<HTMLSpanElement>('.term-tab-state');
            const closeTabBtn = item.querySelector<HTMLButtonElement>('.term-tab-close');
            if (dotSpan) {
                dotSpan.title = agentStateLabel(agentState);
            }
            if (tabStatePill) {
                // In multi-pane mode, panes currently visible on screen already render
                // their own status pill in `.term-slot-head`, so omit the duplicate pill
                // from the top tab bar. Keep it in single-pane mode or for hidden/background tabs.
                const showTabPill =
                    !isDisplayedInPane &&
                    (agentState === 'blocked' || agentState === 'done' || agentState === 'exited');
                if (showTabPill) {
                    const label = agentStateLabel(agentState);
                    tabStatePill.hidden = false;
                    tabStatePill.dataset.agentState = agentState;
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
            if (titleSpan && titleSpan.dataset.titleKey !== titleKey) {
                titleSpan.dataset.titleKey = titleKey;
                const toolEl = document.createElement('span');
                toolEl.className = 'term-tab-tool';
                toolEl.textContent = toolName;
                if (dirName) {
                    const dirEl = document.createElement('span');
                    dirEl.className = 'term-tab-dir';
                    dirEl.textContent = dirName;
                    titleSpan.replaceChildren(toolEl, dirEl);
                } else {
                    titleSpan.replaceChildren(toolEl);
                }
            }
            if (closeTabBtn) {
                const closeLabel = `关闭 ${s.title || toolBadgeText(s.tool_kind)}`;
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
    }

    function renderInfoBar(): void {
        if (isMultiPane()) return;
        const tab = activeSessionId ? tabs.get(activeSessionId) : null;
        if (!tab) return;
        const s = tab.session;

        // Single-pane mode already renders the status pill on `.term-tab` right above `#term-infobar`;
        // keep `#term-info-state-pill` hidden so `[已完成]` / `[待确认]` never duplicates.
        if (infoStatePillEl) {
            infoStatePillEl.hidden = true;
            infoStatePillEl.textContent = '';
            delete infoStatePillEl.dataset.agentState;
        }
        if (infoCwdEl) {
            infoCwdEl.textContent = s.cwd || '—';
            infoCwdEl.title = s.cwd || '';
        }
        if (infoProxyBadgeEl) {
            const badge = formatProxyBadge(s, false);
            infoProxyBadgeEl.textContent = badge.text;
            infoProxyBadgeEl.dataset.mode = badge.mode;
            infoProxyBadgeEl.title = badge.title;
            infoProxyBadgeEl.disabled = remoteMode;
        }
    }

    function buildLayoutMenu(): void {
        if (!layoutMenuEl) return;
        layoutOptionButtons.clear();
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
                switchLayoutPreset(preset.id);
            });
            layoutOptionButtons.set(preset.id, item);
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
            resetWeightsToEqual();
            closeLayoutMenu(false);
        });
        layoutResetBtn = resetBtn;
        frag.append(resetBtn);

        layoutMenuEl.replaceChildren(frag);
        renderLayoutMenuState();
    }

    function renderLayoutMenuState(): void {
        const def = currentPresetDef();
        if (layoutBtn) {
            if (layoutBtn.dataset.preset !== def.id) {
                layoutBtn.dataset.preset = def.id;
                layoutBtn.innerHTML = presetGridSvg(def.cols, def.rows);
            }
            layoutBtn.dataset.active = String(def.cols * def.rows > 1);
            layoutBtn.title = `分屏布局（当前：${def.label}）`;
            layoutBtn.setAttribute('aria-label', `分屏布局，当前为${def.label}`);
        }
        for (const [id, btn] of layoutOptionButtons.entries()) {
            const selected = id === layoutPreset;
            btn.setAttribute('aria-checked', String(selected));
            btn.dataset.selected = String(selected);
        }
        if (layoutResetBtn) {
            layoutResetBtn.disabled = !hasCustomWeights();
        }
    }

    function openLayoutMenu(): void {
        if (!layoutMenuEl || !layoutBtn) return;
        layoutMenuOpen = true;
        renderLayoutMenuState();
        layoutMenuEl.hidden = false;
        layoutBtn.setAttribute('aria-expanded', 'true');
    }

    function closeLayoutMenu(restoreFocus = false): void {
        if (!layoutMenuOpen) return;
        layoutMenuOpen = false;
        if (layoutMenuEl) layoutMenuEl.hidden = true;
        if (layoutBtn) {
            layoutBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus) layoutBtn.focus();
        }
    }

    function isQlModelPickerOpen(): boolean {
        return Boolean(qlModelPanel && !qlModelPanel.hidden);
    }

    function qlModelPickerOptions(): HTMLButtonElement[] {
        if (!qlModelResults) return [];
        return [...qlModelResults.querySelectorAll<HTMLButtonElement>('.launcher-model-option')];
    }

    function setQlModelActiveIndex(nextIndex: number, scrollIntoView = true): void {
        if (!qlModelSearch) return;
        const options = qlModelPickerOptions();
        if (!options.length) {
            qlModelActiveIndex = -1;
            qlModelSearch.removeAttribute('aria-activedescendant');
            return;
        }
        const clamped = ((nextIndex % options.length) + options.length) % options.length;
        qlModelActiveIndex = clamped;
        for (let i = 0; i < options.length; i++) {
            options[i].toggleAttribute('data-active', i === clamped);
        }
        const activeOption = options[clamped];
        qlModelSearch.setAttribute('aria-activedescendant', activeOption.id);
        if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
    }

    function sizeQlModelPickerPanel(): void {
        if (!qlModelPanel || !qlModelTrigger || !qlModelResults || qlModelPanel.hidden) return;
        const triggerRect = qlModelTrigger.getBoundingClientRect();
        const rootRect = root?.getBoundingClientRect() ?? null;
        const topBound = rootRect && rootRect.height > 0 ? rootRect.top : 0;
        const bottomBound = rootRect && rootRect.height > 0
            ? rootRect.bottom
            : (window.innerHeight || document.documentElement.clientHeight || 0);
        if (!bottomBound || (!triggerRect.top && !triggerRect.bottom)) return;
        const spaceBelow = Math.floor(bottomBound - triggerRect.bottom - 12);
        const spaceAbove = Math.floor(triggerRect.top - topBound - 12);
        const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
        qlModelPanel.dataset.placement = openAbove ? 'top' : 'bottom';
        const availableSpace = openAbove ? spaceAbove : spaceBelow;
        const chromeHeight = 64;
        const maxHeight = Math.max(96, Math.min(320, availableSpace - chromeHeight));
        qlModelResults.style.maxHeight = maxHeight + 'px';
    }

    function closeQlModelPicker(restoreFocus = false): void {
        if (!qlModelPanel || !qlModelTrigger || !qlModelResults || !qlModelSearch) return;
        const wasOpen = !qlModelPanel.hidden;
        qlModelPanel.hidden = true;
        delete qlModelPanel.dataset.placement;
        qlModelResults.style.maxHeight = '';
        qlModelTrigger.setAttribute('aria-expanded', 'false');
        qlModelSearch.removeAttribute('aria-activedescendant');
        qlModelActiveIndex = -1;
        if (wasOpen && restoreFocus && !qlModelTrigger.disabled) {
            qlModelTrigger.focus({ preventScroll: true });
        }
    }

    function renderQlModelOption(
        item: QuickLaunchPickerItem,
        optionSeq: number,
        isSelected: boolean
    ): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.tabIndex = -1;
        btn.className = 'launcher-model-option';
        btn.id = 'term-ql-model-opt-' + optionSeq;
        btn.setAttribute('role', 'option');
        btn.dataset.value = item.value;
        if (item.isAuto) btn.dataset.auto = 'true';
        btn.setAttribute('aria-selected', String(isSelected));

        const nameEl = document.createElement('span');
        nameEl.className = 'launcher-model-option-name';
        if (item.isAuto) nameEl.dataset.auto = 'true';
        nameEl.textContent = item.displayName;

        const metaEl = document.createElement('span');
        metaEl.className = 'launcher-model-option-meta';
        if (item.sourceBadge) {
            const badgeEl = document.createElement('span');
            badgeEl.className = 'launcher-model-badge';
            if (item.badgeTone) badgeEl.dataset.tone = item.badgeTone;
            badgeEl.textContent = item.sourceBadge;
            metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'launcher-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        btn.append(nameEl, metaEl);
        return btn;
    }

    function refreshQlModelPicker(preferSelected = false): void {
        if (!qlModelPanel || !qlModelSearch || !qlModelResults || qlModelPanel.hidden || !qlLastState) return;
        const state = qlLastState;
        const prevActiveBtn = preferSelected ? null : (qlModelPickerOptions()[qlModelActiveIndex] ?? null);
        const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== undefined);
        const prevActiveVal = hasPrevActive ? (prevActiveBtn?.dataset.value ?? '') : '';
        const rawQuery = qlModelSearch.value.trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
        const selectedVal = state.selectedModelStale && !state.selectedModel ? null : state.selectedModel;

        const matchesTokens = (item: QuickLaunchPickerItem): boolean => {
            if (!tokens.length) return true;
            const haystack = [
                item.displayName,
                item.value,
                item.sourceBadge,
                item.groupLabel,
                item.searchExtra || '',
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            return tokens.every(token => haystack.includes(token));
        };

        const content = document.createDocumentFragment();
        let optionSeq = 0;
        let selectedOptionIndex = -1;
        let preservedActiveIndex = -1;

        if (state.pickerAutoItem && matchesTokens(state.pickerAutoItem)) {
            const isSelected = selectedVal === '';
            if (isSelected) selectedOptionIndex = optionSeq;
            if (hasPrevActive && prevActiveVal === '') preservedActiveIndex = optionSeq;
            const autoWrap = document.createElement('div');
            autoWrap.className = 'launcher-model-group launcher-model-group-auto';
            autoWrap.append(renderQlModelOption(state.pickerAutoItem, optionSeq, isSelected));
            optionSeq += 1;
            content.append(autoWrap);
        }

        for (const groupSpec of state.pickerGroups) {
            const matched = groupSpec.items.filter(matchesTokens);
            if (!matched.length) continue;
            const groupEl = document.createElement('div');
            groupEl.className = 'launcher-model-group';
            groupEl.setAttribute('role', 'group');
            groupEl.setAttribute('aria-label', groupSpec.label);

            const head = document.createElement('div');
            head.className = 'launcher-model-group-head';
            const title = document.createElement('span');
            title.textContent = groupSpec.label;
            const count = document.createElement('span');
            count.className = 'launcher-model-group-count';
            count.textContent = String(matched.length);
            head.append(title, count);
            groupEl.append(head);

            for (const item of matched) {
                const isSelected = selectedVal === item.value;
                if (isSelected) selectedOptionIndex = optionSeq;
                if (hasPrevActive && prevActiveVal === item.value) preservedActiveIndex = optionSeq;
                groupEl.append(renderQlModelOption(item, optionSeq, isSelected));
                optionSeq += 1;
            }
            content.append(groupEl);
        }

        if (!optionSeq) {
            const empty = document.createElement('p');
            empty.className = 'launcher-model-empty';
            empty.textContent = '未找到匹配的模型';
            content.append(empty);
        }

        qlModelResults.replaceChildren(content);
        sizeQlModelPickerPanel();
        if (!optionSeq) {
            setQlModelActiveIndex(-1, false);
            return;
        }
        const targetIdx = preservedActiveIndex >= 0
            ? preservedActiveIndex
            : ((preferSelected || !tokens.length) && selectedOptionIndex >= 0
                ? selectedOptionIndex
                : 0);
        setQlModelActiveIndex(targetIdx, preferSelected);
    }

    function openQlModelPicker(): void {
        if (!qlModelPanel || !qlModelTrigger || !qlModelSearch || qlModelTrigger.disabled) return;
        if (!qlModelPanel.hidden) {
            closeQlModelPicker(true);
            return;
        }
        qlModelSearch.value = '';
        qlModelPanel.hidden = false;
        qlModelTrigger.setAttribute('aria-expanded', 'true');
        refreshQlModelPicker(true);
        qlModelSearch.focus({ preventScroll: true });
    }

    function selectQlModelValue(value: string): void {
        window.modelcatLauncher?.setQuickLaunchModel?.(value);
        closeQlModelPicker(true);
        renderQuickLaunch();
    }

    function normalizeDirForChipMatch(value: string): string {
        const clean = String(value || '').trim();
        if (!clean) return '';
        return clean === '/' ? '/' : clean.replace(/\/+$/, '');
    }

    function renderQlRecentDirs(state: QuickLaunchState): void {
        if (!qlRecentDirsEl) return;
        const recent = state.recentDirs.slice(0, 5);
        const current = normalizeDirForChipMatch(state.projectDir);
        const sig = JSON.stringify([current, recent, state.launching]);
        if (sig === qlLastRecentSig) return;
        qlLastRecentSig = sig;
        qlRecentDirsEl.replaceChildren();
        if (!recent.length) {
            qlRecentDirsEl.hidden = true;
            return;
        }
        qlRecentDirsEl.hidden = false;
        for (const dir of recent) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'recent-chip';
            chip.textContent = pathBasename(dir);
            chip.title = dir;
            chip.disabled = state.launching;
            const norm = normalizeDirForChipMatch(dir);
            chip.setAttribute('aria-pressed', String(Boolean(current) && norm === current));
            chip.addEventListener('click', () => {
                window.modelcatLauncher?.setQuickLaunchProjectDir?.(dir, { immediate: true });
            });
            qlRecentDirsEl.append(chip);
        }
    }

    function renderQlError(state: QuickLaunchState): void {
        if (!qlErrorEl) return;
        const message = state.errorText
            || (!state.hasUsableAccount && !state.isRemote ? state.disabledReason : '');
        qlErrorEl.replaceChildren();
        qlErrorEl.hidden = !message;
        if (!message) return;
        qlErrorEl.append(document.createTextNode(message));
        const reason = String(state.errorEgressReason || '').trim().toLowerCase();
        const isProxyError = state.errorCode === 'proxy_unavailable'
            || Boolean(reason)
            || message.includes('固定出口');
        if (isProxyError) {
            if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                && typeof callbacks.getCatEgressUrl === 'function') {
                const link = document.createElement('a');
                link.className = 'egress-inline-link';
                link.href = callbacks.getCatEgressUrl();
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = '续费 / 加油包 ↗';
                qlErrorEl.append(' ', link);
            } else if (typeof callbacks.openEgress === 'function') {
                const link = document.createElement('button');
                link.type = 'button';
                link.className = 'egress-inline-link';
                link.textContent = '前往固定出口 →';
                link.addEventListener('click', () => {
                    closeQuickLaunch(false);
                    callbacks.openEgress?.();
                });
                qlErrorEl.append(' ', link);
            }
        }
    }

    function renderQuickLaunch(): void {
        if (!quickLaunchOpen || !qlOverlayEl) return;
        const launcher = window.modelcatLauncher;
        if (!launcher?.getQuickLaunchState) return;
        const state = launcher.getQuickLaunchState();
        qlLastState = state;

        if (qlTitleEl) {
            const titleText = quickLaunchTargetSlotIndex !== null && isMultiPane()
                ? `在窗格 ${quickLaunchTargetSlotIndex + 1} 启动工具`
                : '启动工具';
            if (qlTitleEl.textContent !== titleText) qlTitleEl.textContent = titleText;
        }

        if (qlToolsEl) {
            for (const btn of qlToolsEl.querySelectorAll<HTMLButtonElement>('button[data-ql-tool]')) {
                const toolId = btn.dataset.qlTool;
                btn.setAttribute('aria-pressed', String(toolId === state.activeTool));
                btn.disabled = state.launching;
            }
        }

        if (qlDirInput) {
            if (qlDirInput.value !== state.projectDir) {
                qlDirInput.value = state.projectDir;
            }
            qlDirInput.placeholder = isSshHost
                ? '/Users/you/workspace/my-project（远端主机目录）'
                : '/Users/you/workspace/my-project';
            qlDirInput.disabled = state.launching;
        }

        if (qlChooseDirBtn) {
            qlChooseDirBtn.hidden = !state.canPickDir;
            qlChooseDirBtn.disabled = state.launching || qlDirPicking;
        }

        renderQlRecentDirs(state);

        if (qlModelTrigger && qlModelNameEl && qlModelSourceEl) {
            qlModelTrigger.disabled = state.launching;
            qlModelNameEl.textContent = state.selectedModelDisplay;
            if (state.selectedModelIsAuto) qlModelNameEl.dataset.auto = 'true';
            else delete qlModelNameEl.dataset.auto;
            if (state.selectedModelStale) qlModelTrigger.dataset.stale = 'true';
            else delete qlModelTrigger.dataset.stale;

            if (state.selectedModelBadge) {
                qlModelSourceEl.textContent = state.selectedModelBadge;
                qlModelSourceEl.hidden = false;
                if (state.selectedModelBadgeTone) qlModelSourceEl.dataset.tone = state.selectedModelBadgeTone;
                else delete qlModelSourceEl.dataset.tone;
                qlModelTrigger.title = state.selectedModelDisplay + ' ' + state.selectedModelBadge;
            } else {
                qlModelSourceEl.textContent = '';
                qlModelSourceEl.hidden = true;
                delete qlModelSourceEl.dataset.tone;
                qlModelTrigger.title = state.selectedModelDisplay;
            }
        }

        if (isQlModelPickerOpen()) {
            refreshQlModelPicker(false);
        }

        if (qlCliMissingEl && qlCliMissingText) {
            qlCliMissingEl.hidden = !state.cliMissing;
            if (state.cliMissing) {
                qlCliMissingText.textContent = state.cliMissingText;
                if (qlCliInstallBtn) {
                    const nextCmd = state.cliInstallCommand || '';
                    if (qlCliInstallBtn.dataset.installCmd !== nextCmd) {
                        window.clearTimeout(qlCliCopyTimer);
                        delete qlCliInstallBtn.dataset.copied;
                        qlCliInstallBtn.dataset.installCmd = nextCmd;
                    }
                    qlCliInstallBtn.hidden = !nextCmd;
                    qlCliInstallBtn.title = nextCmd;
                    if (qlCliInstallBtn.dataset.copied !== 'true') {
                        qlCliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
                        window.modelcatVisuals?.setIcon?.(qlCliInstallBtn, 'copy');
                    }
                }
            }
        }

        renderQlError(state);

        if (qlSkipPermissionsBox) {
            qlSkipPermissionsBox.dataset.active = state.skipPermissions ? 'true' : 'false';
            qlSkipPermissionsBox.title = state.skipPermissionsTitle;
        }
        if (qlSkipPermissionsToggle) {
            qlSkipPermissionsToggle.checked = state.skipPermissions;
            qlSkipPermissionsToggle.disabled = state.launching;
        }

        if (qlCancelBtn) {
            qlCancelBtn.disabled = state.launching;
        }
        if (qlSubmitBtn) {
            qlSubmitBtn.disabled = !state.canLaunch;
            qlSubmitBtn.title = state.disabledReason || '';
            const nextBtnText = state.launching
                ? `正在启动 ${state.toolLabel}…`
                : `启动 ${state.toolLabel}`;
            if (nextBtnText !== qlLastSubmitText || !qlSubmitBtn.querySelector('.glyph')) {
                qlLastSubmitText = nextBtnText;
                qlSubmitBtn.replaceChildren(document.createTextNode(nextBtnText));
                window.modelcatVisuals?.setIcon?.(qlSubmitBtn, 'play');
            }
        }
    }

    function resolveToolbarQuickLaunchSlot(): number | null {
        if (!isMultiPane() || sessionsOrder.length === 0) return null;
        if (zoomedSlotIndex !== null) {
            return !slotSessionIds[zoomedSlotIndex] ? zoomedSlotIndex : null;
        }
        if (!slotSessionIds[focusedSlotIndex]) {
            return focusedSlotIndex;
        }
        const firstEmpty = slotSessionIds.findIndex(sid => !sid);
        return firstEmpty >= 0 ? firstEmpty : null;
    }

    function openQuickLaunch(targetSlotIndex: number | null = null, triggerEl: HTMLElement | null = null): void {
        if (remoteMode || !qlOverlayEl || !window.modelcatLauncher?.getQuickLaunchState) {
            if (typeof targetSlotIndex === 'number') {
                pendingTargetSlotIndex = targetSlotIndex;
            }
            callbacks.openLauncher?.();
            return;
        }
        closeLayoutMenu(false);
        const validSlot = typeof targetSlotIndex === 'number'
            && isMultiPane()
            && targetSlotIndex >= 0
            && targetSlotIndex < slotCount()
            ? targetSlotIndex
            : null;
        quickLaunchTargetSlotIndex = validSlot;
        quickLaunchTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        if (jumpPaletteOpen) {
            closeJumpPalette(false);
        }
        quickLaunchOpen = true;
        qlLastRecentSig = '';
        closeQlModelPicker(false);

        qlUnsubscribe?.();
        qlUnsubscribe = window.modelcatLauncher.subscribeQuickLaunch(() => {
            renderQuickLaunch();
        });
        window.modelcatLauncher.prepareQuickLaunch();
        renderQuickLaunch();
        qlOverlayEl.hidden = false;

        requestAnimationFrame(() => {
            if (!quickLaunchOpen) return;
            if (qlDirInput && !qlDirInput.value.trim()) {
                qlDirInput.focus({ preventScroll: true });
            } else if (qlSubmitBtn && !qlSubmitBtn.disabled) {
                qlSubmitBtn.focus({ preventScroll: true });
            } else if (qlCloseBtn) {
                qlCloseBtn.focus({ preventScroll: true });
            }
        });
    }

    function closeQuickLaunch(restoreFocus = false): void {
        if (!quickLaunchOpen) return;
        closeQlModelPicker(false);
        quickLaunchOpen = false;
        quickLaunchTargetSlotIndex = null;
        qlUnsubscribe?.();
        qlUnsubscribe = null;
        qlLastState = null;
        if (qlOverlayEl) qlOverlayEl.hidden = true;

        const returnFocusTo = quickLaunchTriggerEl;
        quickLaunchTriggerEl = null;
        if (restoreFocus && isPageVisible) {
            if (
                returnFocusTo
                && returnFocusTo.isConnected
                && !returnFocusTo.hidden
                && returnFocusTo.offsetParent !== null
            ) {
                requestGuestFrameFocus();
                returnFocusTo.focus({ preventScroll: true });
            } else if (activeSessionId) {
                focusTerminalEntry(tabs.get(activeSessionId));
            }
        }
    }

    async function submitQuickLaunch(): Promise<void> {
        if (!quickLaunchOpen) return;
        const launcher = window.modelcatLauncher;
        if (!launcher?.launchEmbeddedFromQuickLaunch) return;
        const targetSlot = quickLaunchTargetSlotIndex;
        const result = await launcher.launchEmbeddedFromQuickLaunch({ targetSlotIndex: targetSlot });
        if (result.ok) {
            closeQuickLaunch(false);
            const attachedId = result.session?.id ?? activeSessionId;
            const attachedTab = attachedId ? tabs.get(attachedId) : null;
            if (attachedTab) {
                focusTerminalEntry(attachedTab);
                requestAnimationFrame(() => {
                    if (!quickLaunchOpen && !jumpPaletteOpen) {
                        focusTerminalEntry(attachedTab);
                    }
                });
            }
        } else {
            renderQuickLaunch();
        }
    }

    async function copyQlCliInstallCommand(): Promise<void> {
        const cmd = qlLastState?.cliInstallCommand || '';
        if (!cmd || !qlCliInstallBtn) return;
        let copied = false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(cmd);
                copied = true;
            } catch {
                copied = false;
            }
        }
        if (!copied) {
            const ta = document.createElement('textarea');
            ta.value = cmd;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.top = '-9999px';
            ta.style.left = '-9999px';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            try {
                ta.focus();
                ta.select();
                copied = Boolean(document.execCommand?.('copy'));
            } catch {
                copied = false;
            } finally {
                ta.remove();
            }
        }
        if (!copied) {
            notify('复制失败，请手动执行：' + cmd);
            return;
        }
        notify('已复制安装命令：' + cmd);
        window.clearTimeout(qlCliCopyTimer);
        qlCliInstallBtn.dataset.copied = 'true';
        qlCliInstallBtn.replaceChildren(document.createTextNode('已复制'));
        window.modelcatVisuals?.setIcon?.(qlCliInstallBtn, 'check');
        qlCliCopyTimer = window.setTimeout(() => {
            if (!qlCliInstallBtn) return;
            delete qlCliInstallBtn.dataset.copied;
            qlCliInstallBtn.replaceChildren(document.createTextNode('复制安装命令'));
            window.modelcatVisuals?.setIcon?.(qlCliInstallBtn, 'copy');
        }, 2000);
    }

    // Quick-launch overlay event bindings
    qlBackdropEl?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    qlCloseBtn?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    qlCancelBtn?.addEventListener('click', () => {
        closeQuickLaunch(true);
    });
    qlOpenLauncherBtn?.addEventListener('click', () => {
        const slot = quickLaunchTargetSlotIndex;
        closeQuickLaunch(false);
        if (slot !== null) pendingTargetSlotIndex = slot;
        callbacks.openLauncher?.();
    });
    qlSubmitBtn?.addEventListener('click', () => {
        void submitQuickLaunch();
    });
    if (qlToolsEl) {
        for (const btn of qlToolsEl.querySelectorAll<HTMLButtonElement>('button[data-ql-tool]')) {
            btn.addEventListener('click', () => {
                const rawTool = btn.dataset.qlTool;
                if (rawTool === 'agy' || rawTool === 'codex' || rawTool === 'claude') {
                    closeQlModelPicker(false);
                    window.modelcatLauncher?.setQuickLaunchTool?.(rawTool as QuickLaunchToolId);
                }
            });
        }
    }
    qlDirInput?.addEventListener('input', () => {
        window.modelcatLauncher?.setQuickLaunchProjectDir?.(qlDirInput.value);
    });
    qlDirInput?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Enter' && !event.isComposing && !isQlModelPickerOpen()) {
            event.preventDefault();
            const currentState = window.modelcatLauncher?.getQuickLaunchState?.();
            if (currentState?.canLaunch) {
                void submitQuickLaunch();
            } else {
                window.modelcatLauncher?.setQuickLaunchProjectDir?.(qlDirInput.value, { immediate: true });
            }
        }
    });
    qlChooseDirBtn?.addEventListener('click', () => {
        if (qlDirPicking || !qlChooseDirBtn) return;
        qlDirPicking = true;
        qlChooseDirBtn.disabled = true;
        void Promise.resolve(window.modelcatLauncher?.pickQuickLaunchDir?.())
            .catch(() => null)
            .finally(() => {
                qlDirPicking = false;
                if (qlChooseDirBtn) {
                    qlChooseDirBtn.disabled = Boolean(qlLastState?.launching);
                }
            });
    });
    qlSkipPermissionsToggle?.addEventListener('change', () => {
        window.modelcatLauncher?.setQuickLaunchSkipPermissions?.(Boolean(qlSkipPermissionsToggle.checked));
    });
    qlCliInstallBtn?.addEventListener('click', () => {
        void copyQlCliInstallCommand();
    });

    const preventQlModelPickerBlurWhileOpen = (event: MouseEvent): void => {
        if (isQlModelPickerOpen()) event.preventDefault();
    };
    qlModelTrigger?.addEventListener('mousedown', preventQlModelPickerBlurWhileOpen);
    qlModelLabel?.addEventListener('mousedown', preventQlModelPickerBlurWhileOpen);
    qlModelTrigger?.addEventListener('click', () => openQlModelPicker());
    qlModelSearch?.addEventListener('input', () => refreshQlModelPicker(false));
    qlModelResults?.addEventListener('click', (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item || item.dataset.value === undefined) return;
        selectQlModelValue(item.dataset.value);
    });
    qlModelResults?.addEventListener('pointermove', (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item) return;
        const idx = qlModelPickerOptions().indexOf(item);
        if (idx >= 0 && idx !== qlModelActiveIndex) {
            setQlModelActiveIndex(idx, false);
        }
    });
    qlModelPanel?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (qlModelPanel.hidden || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setQlModelActiveIndex(qlModelActiveIndex + 1, true);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setQlModelActiveIndex(qlModelActiveIndex < 0 ? 0 : qlModelActiveIndex - 1, true);
            return;
        }
        if (event.key === 'Home' && (event.target !== qlModelSearch || !qlModelSearch?.value)) {
            event.preventDefault();
            setQlModelActiveIndex(0, true);
            return;
        }
        if (event.key === 'End' && (event.target !== qlModelSearch || !qlModelSearch?.value)) {
            event.preventDefault();
            const opts = qlModelPickerOptions();
            if (opts.length) setQlModelActiveIndex(opts.length - 1, true);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const opts = qlModelPickerOptions();
            const picked = opts[qlModelActiveIndex] || opts[0];
            if (picked && picked.dataset.value !== undefined) {
                selectQlModelValue(picked.dataset.value);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeQlModelPicker(true);
        }
    });
    qlModelPickerWrap?.addEventListener('focusout', (event: FocusEvent) => {
        if (!isQlModelPickerOpen()) return;
        const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
        if (next && !qlModelPickerWrap.contains(next) && !qlModelLabel?.contains(next)) {
            closeQlModelPicker(false);
        }
    });
    window.addEventListener('resize', () => {
        if (quickLaunchOpen && isQlModelPickerOpen()) sizeQlModelPickerPanel();
    });

    buildLayoutMenu();

    layoutBtn?.addEventListener('click', ev => {
        ev.stopPropagation();
        if (layoutMenuOpen) closeLayoutMenu(false);
        else openLayoutMenu();
    });

    zoomRestoreBtn?.addEventListener('click', () => {
        setZoomedSlot(null);
    });

    function parseOutputTimestampMs(s: TerminalSession): number {
        if (!s.last_output_at) return 0;
        const parsed = Date.parse(s.last_output_at);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function setJumpActiveIndex(nextIndex: number, scroll = true): void {
        if (!jumpListEl) return;
        const items = [...jumpListEl.querySelectorAll<HTMLButtonElement>('.term-jp-item')];
        if (items.length === 0) {
            jumpActiveIndex = -1;
            jumpInputEl?.removeAttribute('aria-activedescendant');
            return;
        }
        const wrapped = ((nextIndex % items.length) + items.length) % items.length;
        jumpActiveIndex = wrapped;
        for (let i = 0; i < items.length; i++) {
            const selected = i === wrapped;
            items[i].dataset.active = String(selected);
            items[i].setAttribute('aria-selected', String(selected));
        }
        const activeEl = items[wrapped];
        if (activeEl?.id) {
            jumpInputEl?.setAttribute('aria-activedescendant', activeEl.id);
        }
        if (scroll) {
            activeEl?.scrollIntoView?.({ block: 'nearest' });
        }
    }

    function activateJumpEntry(entry: JumpPaletteEntry | undefined): void {
        if (!entry) return;
        if (entry.kind === 'session') {
            jumpToSession(entry.id);
            return;
        }
        closeJumpPalette(false);
        if (!isPageVisible) {
            callbacks.openTerminalPage?.();
        }
        if (entry.action === 'new-shell') {
            void createShellSession();
        } else if (entry.action === 'quick-launch') {
            requestAnimationFrame(() => {
                openQuickLaunch(resolveToolbarQuickLaunchSlot(), jumpBtn || quickLaunchBtn);
            });
        }
    }

    function renderJumpPaletteList(resetActive = false): void {
        if (!jumpPaletteOpen || !jumpListEl) return;

        let blockedTotal = 0;
        let doneTotal = 0;
        let workingTotal = 0;
        const allSessions: Array<{ id: string; session: TerminalSession; state: TerminalAgentState }> = [];

        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
            if (!tab) continue;
            const state = effectiveAgentState(tab.session);
            if (state === 'blocked') blockedTotal += 1;
            else if (state === 'done') doneTotal += 1;
            else if (state === 'working') workingTotal += 1;
            allSessions.push({ id, session: tab.session, state });
        }

        if (jumpFiltersEl) {
            const countsByFilter: Record<JumpFilterId, number> = {
                all: allSessions.length,
                blocked: blockedTotal,
                done: doneTotal,
                working: workingTotal,
            };
            for (const btn of jumpFiltersEl.querySelectorAll<HTMLButtonElement>('button[data-jp-filter]')) {
                const fid = (btn.dataset.jpFilter || 'all') as JumpFilterId;
                btn.setAttribute('aria-pressed', String(fid === jumpFilter));
                const countSpan = btn.querySelector<HTMLElement>('.term-jp-filter-count');
                if (countSpan) {
                    countSpan.textContent = String(countsByFilter[fid] ?? 0);
                }
            }
        }

        const rawQuery = (jumpInputEl?.value || '').trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];

        const matchedSessions = allSessions.filter(({ session, state }) => {
            if (jumpFilter !== 'all' && state !== jumpFilter) {
                return false;
            }
            if (tokens.length === 0) return true;
            const proxy = formatProxyBadge(session, true).text;
            const haystack = [
                toolBadgeText(session.tool_kind),
                session.tool_kind || '',
                session.title || '',
                session.cwd || '',
                shortenHomePath(session.cwd),
                session.last_line || '',
                agentStateLabel(state),
                state,
                proxy,
            ]
                .join(' ')
                .toLowerCase();
            return tokens.every(tok => haystack.includes(tok));
        });

        // Attention-first ordering: blocked -> done -> working -> idle -> exited
        matchedSessions.sort((a, b) => {
            const rankDiff = agentStatePriority(a.state) - agentStatePriority(b.state);
            if (rankDiff !== 0) return rankDiff;
            const tsDiff = parseOutputTimestampMs(b.session) - parseOutputTimestampMs(a.session);
            if (tsDiff !== 0) return tsDiff;
            return sessionsOrder.indexOf(a.id) - sessionsOrder.indexOf(b.id);
        });

        const prevEntry = !resetActive ? jumpRenderedEntries[jumpActiveIndex] : undefined;
        const entries: JumpPaletteEntry[] = matchedSessions.map(item => ({
            kind: 'session',
            id: item.id,
            session: item.session,
            state: item.state,
        }));

        if (!remoteMode && jumpFilter === 'all') {
            const quickActions: Array<Extract<JumpPaletteEntry, { kind: 'action' }>> = [
                {
                    kind: 'action',
                    action: 'new-shell',
                    symbol: '+',
                    label: '新建 Shell 终端',
                    hint: '在当前工作目录打开新终端会话',
                    keywords: '新建 shell 终端 terminal bash zsh new',
                },
                {
                    kind: 'action',
                    action: 'quick-launch',
                    symbol: '▷',
                    label: '启动 AI 工具…',
                    hint: '快速在窗格中启动 Antigravity / Codex / Claude Code',
                    keywords: '启动 ai 工具 launch agy antigravity codex claude',
                },
            ];
            for (const act of quickActions) {
                if (tokens.length === 0) {
                    entries.push(act);
                } else {
                    const hay = `${act.label} ${act.hint} ${act.keywords}`.toLowerCase();
                    if (tokens.every(tok => hay.includes(tok))) {
                        entries.push(act);
                    }
                }
            }
        }

        jumpRenderedEntries = entries;
        const frag = document.createDocumentFragment();

        if (entries.length === 0) {
            const emptyMsg = document.createElement('p');
            emptyMsg.className = 'term-jp-empty';
            emptyMsg.textContent = jumpFilter === 'all'
                ? '未找到匹配的终端会话或快捷操作'
                : `当前没有「${agentStateLabel(jumpFilter)}」状态的终端会话`;
            frag.append(emptyMsg);
            jumpListEl.replaceChildren(frag);
            setJumpActiveIndex(-1, false);
            return;
        }

        let addedActionDivider = false;
        let preservedIndex = -1;

        for (let idx = 0; idx < entries.length; idx++) {
            const entry = entries[idx];
            if (
                prevEntry
                && entry.kind === prevEntry.kind
                && (entry.kind === 'session'
                    ? (prevEntry.kind === 'session' && entry.id === prevEntry.id)
                    : (prevEntry.kind === 'action' && entry.action === prevEntry.action))
            ) {
                preservedIndex = idx;
            }

            if (entry.kind === 'action' && !addedActionDivider && matchedSessions.length > 0) {
                addedActionDivider = true;
                const sep = document.createElement('div');
                sep.className = 'term-jp-divider';
                sep.setAttribute('role', 'separator');
                frag.append(sep);
            }

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = `term-jp-opt-${idx}`;
            btn.className = 'term-jp-item';
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', 'false');
            btn.dataset.jpIndex = String(idx);

            if (entry.kind === 'session') {
                const s = entry.session;
                btn.dataset.jpSessionId = entry.id;
                btn.dataset.agentState = entry.state;

                const topRow = document.createElement('div');
                topRow.className = 'term-jp-item-top';

                const dot = document.createElement('span');
                dot.className = 'term-jp-dot';
                dot.dataset.agentState = entry.state;
                dot.setAttribute('aria-hidden', 'true');

                const toolEl = document.createElement('span');
                toolEl.className = 'term-jp-tool';
                toolEl.textContent = toolBadgeText(s.tool_kind);

                const dirEl = document.createElement('span');
                dirEl.className = 'term-jp-dir';
                dirEl.textContent = shortenHomePath(s.cwd);

                const badgesWrap = document.createElement('span');
                badgesWrap.className = 'term-jp-badges';

                const pillText = agentStatePillText(entry.state);
                if (pillText) {
                    const statePill = document.createElement('span');
                    statePill.className = 'term-state-pill';
                    statePill.dataset.agentState = entry.state;
                    statePill.textContent = pillText;
                    badgesWrap.append(statePill);
                }

                const egressInfo = formatProxyBadge(s, true);
                const egressTag = document.createElement('span');
                egressTag.className = 'term-jp-egress';
                egressTag.dataset.mode = egressInfo.mode;
                egressTag.textContent = egressInfo.text;
                badgesWrap.append(egressTag);

                topRow.append(dot, toolEl, dirEl, badgesWrap);

                const lineRow = document.createElement('code');
                lineRow.className = 'term-jp-line';
                const preview = (s.last_line || '').trim();
                if (preview) {
                    lineRow.textContent = preview;
                } else {
                    lineRow.dataset.placeholder = 'true';
                    lineRow.textContent = entry.state === 'exited' ? '进程已退出' : '就绪，等待输入…';
                }

                btn.append(topRow, lineRow);
            } else {
                btn.dataset.jpAction = entry.action;
                btn.classList.add('term-jp-action-item');

                const topRow = document.createElement('div');
                topRow.className = 'term-jp-item-top';

                const sym = document.createElement('span');
                sym.className = 'term-jp-action-sym';
                sym.setAttribute('aria-hidden', 'true');
                sym.textContent = entry.symbol;

                const labelEl = document.createElement('span');
                labelEl.className = 'term-jp-action-label';
                labelEl.textContent = entry.label;

                const hintEl = document.createElement('span');
                hintEl.className = 'term-jp-action-hint';
                hintEl.textContent = entry.hint;

                topRow.append(sym, labelEl, hintEl);
                btn.append(topRow);
            }

            btn.addEventListener('pointermove', () => {
                if (jumpActiveIndex !== idx) {
                    setJumpActiveIndex(idx, false);
                }
            });
            btn.addEventListener('click', () => {
                activateJumpEntry(entry);
            });

            frag.append(btn);
        }

        jumpListEl.replaceChildren(frag);
        const targetIndex = preservedIndex >= 0 ? preservedIndex : 0;
        setJumpActiveIndex(targetIndex, resetActive);
    }

    function openJumpPalette(triggerEl: HTMLElement | null = null): void {
        if (remoteMode || !jumpPaletteEl) return;
        closeLayoutMenu(false);
        if (quickLaunchOpen) {
            closeQuickLaunch(false);
        }
        jumpTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        jumpPaletteOpen = true;
        jumpFilter = 'all';
        jumpActiveIndex = 0;
        if (jumpInputEl) {
            jumpInputEl.value = '';
        }
        jumpPaletteEl.hidden = false;
        jumpBtn?.setAttribute('aria-expanded', 'true');
        renderJumpPaletteList(true);
        jumpInputEl?.focus({ preventScroll: true });
        void syncSessionsFromServer(true);
        requestAnimationFrame(() => {
            if (jumpPaletteOpen && jumpInputEl && document.activeElement !== jumpInputEl) {
                jumpInputEl.focus({ preventScroll: true });
            }
        });
    }

    function closeJumpPalette(restoreFocus = false): void {
        if (!jumpPaletteOpen) return;
        jumpPaletteOpen = false;
        jumpRenderedEntries = [];
        jumpActiveIndex = 0;
        if (jumpPaletteEl) jumpPaletteEl.hidden = true;
        jumpBtn?.setAttribute('aria-expanded', 'false');
        jumpInputEl?.removeAttribute('aria-activedescendant');

        const returnTo = jumpTriggerEl;
        jumpTriggerEl = null;
        if (restoreFocus) {
            if (
                returnTo
                && returnTo.isConnected
                && !returnTo.hidden
                && returnTo.offsetParent !== null
            ) {
                requestGuestFrameFocus();
                returnTo.focus({ preventScroll: true });
            } else if (isPageVisible && activeSessionId) {
                focusTerminalEntry(tabs.get(activeSessionId));
            }
        }
    }

    function toggleJumpPalette(triggerEl: HTMLElement | null = null): void {
        if (jumpPaletteOpen) {
            closeJumpPalette(true);
        } else {
            openJumpPalette(triggerEl);
        }
    }

    jumpBtn?.addEventListener('click', () => {
        toggleJumpPalette(jumpBtn);
    });
    jumpBackdropEl?.addEventListener('click', () => {
        closeJumpPalette(true);
    });
    jumpInputEl?.addEventListener('input', () => {
        renderJumpPaletteList(true);
    });
    if (jumpFiltersEl) {
        for (const btn of jumpFiltersEl.querySelectorAll<HTMLButtonElement>('button[data-jp-filter]')) {
            btn.addEventListener('click', () => {
                const nextFilter = (btn.dataset.jpFilter || 'all') as JumpFilterId;
                if (
                    nextFilter === 'all'
                    || nextFilter === 'blocked'
                    || nextFilter === 'done'
                    || nextFilter === 'working'
                ) {
                    jumpFilter = nextFilter;
                    renderJumpPaletteList(true);
                    jumpInputEl?.focus({ preventScroll: true });
                }
            });
        }
    }
    jumpPaletteEl?.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!jumpPaletteOpen || ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'ArrowDown' || (ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'n')) {
            ev.preventDefault();
            ev.stopPropagation();
            setJumpActiveIndex(jumpActiveIndex + 1, true);
            return;
        }
        if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            ev.stopPropagation();
            setJumpActiveIndex(jumpActiveIndex - 1, true);
            return;
        }
        if (ev.key === 'Enter') {
            if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute('data-jp-filter')) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            const picked = jumpRenderedEntries[jumpActiveIndex] ?? jumpRenderedEntries[0];
            activateJumpEntry(picked);
            return;
        }
        if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            closeJumpPalette(true);
        }
    });

    document.addEventListener('pointerdown', ev => {
        const target = ev.target instanceof Node ? ev.target : null;
        if (layoutMenuOpen && (!target || !layoutSwitcherEl?.contains(target))) {
            closeLayoutMenu(false);
        }
        if (quickLaunchOpen && isQlModelPickerOpen() && target) {
            if (!qlModelPickerWrap?.contains(target) && !qlModelLabel?.contains(target)) {
                closeQlModelPicker(false);
            }
        }
    });

    function isNonXtermEditableElement(el: Element | null): boolean {
        if (!el) return false;
        if (el.closest('.xterm')) return false;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
            return true;
        }
        return Boolean(el instanceof HTMLElement && el.isContentEditable);
    }

    function switchToTabByNumber(tabIndex: number): void {
        if (remoteMode || !Number.isInteger(tabIndex) || tabIndex < 1 || tabIndex > 9) return;
        const targetId = sessionsOrder[tabIndex - 1];
        if (!targetId || !tabs.has(targetId)) return;
        if (jumpPaletteOpen) closeJumpPalette(false);
        if (quickLaunchOpen) closeQuickLaunch(false);
        if (!isPageVisible) {
            callbacks.openTerminalPage?.();
        }
        selectSession(targetId, true);
        acknowledgeSession(targetId);
    }

    function cycleTerminalTab(delta: -1 | 1): void {
        if (remoteMode) return;
        if (sessionsOrder.length === 0) return;
        if (jumpPaletteOpen) closeJumpPalette(false);
        if (quickLaunchOpen) closeQuickLaunch(false);
        if (proxyPopoverOpen) closeProxyPopover(false);
        if (!isPageVisible) {
            callbacks.openTerminalPage?.();
        }
        if (sessionsOrder.length === 1) {
            selectSession(sessionsOrder[0], true);
            acknowledgeSession(sessionsOrder[0]);
            return;
        }
        const curId = activeSessionId && sessionsOrder.includes(activeSessionId)
            ? activeSessionId
            : (slotSessionIds[focusedSlotIndex] ?? sessionsOrder[0]);
        const curIdx = Math.max(0, sessionsOrder.indexOf(curId));
        const nextIdx = (curIdx + delta + sessionsOrder.length) % sessionsOrder.length;
        const nextId = sessionsOrder[nextIdx];
        if (!nextId) return;
        selectSession(nextId, true);
        acknowledgeSession(nextId);
    }

    function applyTerminalFontSize(
        rawSize: unknown,
        opts: { broadcast?: boolean; announce?: boolean } = {}
    ): void {
        const next = clampTerminalFontSize(rawSize);
        const changed = next !== currentTermFontSize;
        currentTermFontSize = next;
        saveTerminalFontSize(next);
        if (opts.broadcast !== false && window.parent && window.parent !== window) {
            window.parent.postMessage({ type: 'terminal-font-size', fontSize: next }, '*');
        }
        if (changed) {
            captureDisplayedBottomState(false);
            for (const tab of tabs.values()) {
                tab.lastInnerWidth = 0;
                tab.lastInnerHeight = 0;
                tab.lastFontSize = 0;
                if (tab.disposed || !tab.term) continue;
                tab.term.options.fontSize = next;
            }
            if (isPageVisible) {
                requestAnimationFrame(() => applyPostGeometryPinAndFit(true, false));
            }
        }
        if (opts.announce) {
            notify(`终端字号 ${next}px`);
        }
    }

    function focusPaneInDirection(dir: PaneFocusDirection): void {
        if (!isPageVisible || !isMultiPane() || zoomedSlotIndex !== null) return;
        const def = currentPresetDef();
        const curIdx = clampNumber(focusedSlotIndex, 0, Math.max(0, slotCount() - 1));
        const curCol = curIdx % def.cols;
        const curRow = Math.floor(curIdx / def.cols);
        const dc = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
        const dr = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;

        let target: number | null = null;
        if (dc !== 0) {
            for (let c = curCol + dc; c >= 0 && c < def.cols; c += dc) {
                const direct = curRow * def.cols + c;
                if (!collapsedSlots.has(direct)) {
                    target = direct;
                    break;
                }
                for (let r = 0; r < def.rows; r++) {
                    const alt = r * def.cols + c;
                    if (!collapsedSlots.has(alt)) {
                        target = alt;
                        break;
                    }
                }
                if (target !== null) break;
            }
        } else if (dr !== 0) {
            for (let r = curRow + dr; r >= 0 && r < def.rows; r += dr) {
                const direct = r * def.cols + curCol;
                if (!collapsedSlots.has(direct)) {
                    target = direct;
                    break;
                }
                for (let c = 0; c < def.cols; c++) {
                    const alt = r * def.cols + c;
                    if (!collapsedSlots.has(alt)) {
                        target = alt;
                        break;
                    }
                }
                if (target !== null) break;
            }
        }

        if (target !== null && target !== focusedSlotIndex) {
            focusSlot(target, true);
            const sid = slotSessionIds[target];
            if (sid) acknowledgeSession(sid);
        }
    }

    function splitTerminal(direction: 'right' | 'down'): void {
        if (!isPageVisible || remoteMode) return;
        if (quickLaunchOpen) closeQuickLaunch(false);
        if (jumpPaletteOpen) closeJumpPalette(false);
        if (zoomedSlotIndex !== null) {
            setZoomedSlot(null);
        }

        const nextPreset: LayoutPresetId | null =
            direction === 'right'
                ? (layoutPreset === '1x1'
                    ? '1x2'
                    : layoutPreset === '2x1'
                        ? '2x2'
                        : layoutPreset === '2x2'
                            ? '2x3'
                            : null)
                : (layoutPreset === '1x1'
                    ? '2x1'
                    : layoutPreset === '1x2'
                        ? '2x2'
                        : layoutPreset === '2x3'
                            ? '3x3'
                            : null);

        if (nextPreset) {
            const prevCount = slotCount();
            switchLayoutPreset(nextPreset, { autoFillBackground: false });
            const count = slotCount();
            let targetSlot = -1;
            for (let i = prevCount; i < count; i++) {
                if (!slotSessionIds[i]) {
                    targetSlot = i;
                    break;
                }
            }
            if (targetSlot < 0) {
                for (let i = 0; i < count; i++) {
                    if (!slotSessionIds[i]) {
                        targetSlot = i;
                        break;
                    }
                }
            }
            if (targetSlot < 0) {
                targetSlot = Math.min(prevCount, count - 1);
            }
            const hasSession = Boolean(slotSessionIds[targetSlot]);
            focusSlot(targetSlot, hasSession);
            if (!hasSession) {
                // Option A inline chooser: focus the new empty pane's "启动 AI 工具" button so the user
                // can immediately press Enter (Quick Launch), click 新建空白终端, attach a background
                // session, or press Cmd+W / Esc to collapse back — without spawning or popping a modal.
                requestAnimationFrame(() => {
                    const node = slotNodes[targetSlot];
                    if (
                        node
                        && !slotSessionIds[targetSlot]
                        && !node.emptyLauncherBtn.disabled
                        && !quickLaunchOpen
                        && !jumpPaletteOpen
                    ) {
                        requestGuestFrameFocus();
                        node.emptyLauncherBtn.focus({ preventScroll: true });
                    }
                });
            }
            return;
        }

        const emptyIdx = slotSessionIds.findIndex(sid => !sid);
        if (emptyIdx >= 0) {
            focusSlot(emptyIdx, false);
            requestAnimationFrame(() => {
                const node = slotNodes[emptyIdx];
                if (node && !slotSessionIds[emptyIdx] && !node.emptyLauncherBtn.disabled) {
                    requestGuestFrameFocus();
                    node.emptyLauncherBtn.focus({ preventScroll: true });
                }
            });
            return;
        }
        focusPaneInDirection(direction);
    }

    function executeShortcutAction(
        action: ShortcutActionId | 'switch_tab_n' | 'focus_pane_dir',
        opts: { sourceSessionId?: string; tabIndex?: number; dir?: PaneFocusDirection } = {}
    ): void {
        if (remoteMode) return;
        if (previewController?.isLightboxOpen()) {
            if (action === 'zoom_in') {
                previewController.zoomLightbox('in');
            } else if (action === 'zoom_out') {
                previewController.zoomLightbox('out');
            } else if (action === 'zoom_reset') {
                previewController.zoomLightbox('reset');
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
                focusPaneInDirection(opts.dir);
            }
            return;
        }
        switch (action) {
            case 'jump_palette':
                toggleJumpPalette();
                return;
            case 'new_terminal_tab':
                if (jumpPaletteOpen) closeJumpPalette(false);
                if (!isPageVisible) callbacks.openTerminalPage?.();
                if (shortcutsConfig.newTabAction === 'quick_launch') {
                    if (!quickLaunchOpen) {
                        openQuickLaunch(resolveToolbarQuickLaunchSlot(), quickLaunchBtn || newShellBtn);
                    }
                } else {
                    if (quickLaunchOpen) closeQuickLaunch(false);
                    void createShellSession();
                }
                return;
            case 'quick_launch':
                if (jumpPaletteOpen) closeJumpPalette(false);
                if (!isPageVisible) callbacks.openTerminalPage?.();
                if (!quickLaunchOpen) {
                    openQuickLaunch(resolveToolbarQuickLaunchSlot(), quickLaunchBtn || newShellBtn);
                }
                return;
            case 'clear_terminal': {
                if (!isPageVisible || quickLaunchOpen || jumpPaletteOpen) return;
                const targetId = opts.sourceSessionId
                    || (isMultiPane()
                        ? (slotSessionIds[zoomedSlotIndex !== null ? zoomedSlotIndex : focusedSlotIndex] ?? activeSessionId)
                        : (activeSessionId ?? slotSessionIds[0] ?? null));
                const tab = targetId ? tabs.get(targetId) : null;
                tab?.term?.clear();
                return;
            }
            case 'toggle_zoom': {
                if (!isPageVisible || !isMultiPane()) return;
                const slotIdx = opts.sourceSessionId
                    ? slotSessionIds.indexOf(opts.sourceSessionId)
                    : focusedSlotIndex;
                toggleZoomForSlot(slotIdx >= 0 ? slotIdx : focusedSlotIndex);
                return;
            }
            case 'split_right':
                splitTerminal('right');
                return;
            case 'split_down':
                splitTerminal('down');
                return;
            case 'zoom_in':
                if (!isPageVisible) return;
                applyTerminalFontSize(currentTermFontSize + 1, { broadcast: true, announce: true });
                return;
            case 'zoom_out':
                if (!isPageVisible) return;
                applyTerminalFontSize(currentTermFontSize - 1, { broadcast: true, announce: true });
                return;
            case 'zoom_reset':
                if (!isPageVisible) return;
                applyTerminalFontSize(TERMINAL_FONT_SIZE_DEFAULT, { broadcast: true, announce: true });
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
        shortcutsConfig = sanitizeShortcutsConfig(rawConfig, isMac);
        syncShortcutTooltips();
    }

    function handleShortcutAction(action: string, opts?: { tabIndex?: number; dir?: string }): void {
        if (document.querySelector('dialog[open]')) return;
        if (previewController?.isLightboxOpen()) {
            if (action === 'zoom_in') {
                previewController.zoomLightbox('in');
            } else if (action === 'zoom_out') {
                previewController.zoomLightbox('out');
            } else if (action === 'zoom_reset') {
                previewController.zoomLightbox('reset');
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

    document.addEventListener('keydown', ev => {
        if (ev.isComposing || ev.keyCode === 229) return;
        const lowerKey = ev.key.toLowerCase();

        if (jumpPaletteOpen && !ev.defaultPrevented && !ev.metaKey && !ev.altKey) {
            if (ev.key === 'ArrowDown' || (ev.ctrlKey && lowerKey === 'n')) {
                ev.preventDefault();
                ev.stopPropagation();
                setJumpActiveIndex(jumpActiveIndex + 1, true);
                return;
            }
            if (ev.key === 'ArrowUp' || (ev.ctrlKey && lowerKey === 'p')) {
                ev.preventDefault();
                ev.stopPropagation();
                setJumpActiveIndex(jumpActiveIndex - 1, true);
                return;
            }
            if (ev.key === 'Enter' && !ev.ctrlKey) {
                if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute('data-jp-filter')) {
                    return;
                }
                ev.preventDefault();
                ev.stopPropagation();
                const picked = jumpRenderedEntries[jumpActiveIndex] ?? jumpRenderedEntries[0];
                activateJumpEntry(picked);
                return;
            }
        }

        if (ev.key === 'Escape') {
            if (document.querySelector('dialog[open]')) {
                return;
            }
            if (previewController?.isLightboxOpen()) {
                ev.preventDefault();
                ev.stopPropagation();
                previewController.closeLightbox(true);
                return;
            }
            if (jumpPaletteOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                closeJumpPalette(true);
                return;
            }
            if (quickLaunchOpen && isQlModelPickerOpen()) {
                ev.preventDefault();
                ev.stopPropagation();
                closeQlModelPicker(true);
                return;
            }
            if (quickLaunchOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                closeQuickLaunch(true);
                return;
            }
            if (proxyPopoverOpen) {
                ev.preventDefault();
                ev.stopPropagation();
                closeProxyPopover(true);
                return;
            }
            if (layoutMenuOpen) {
                ev.preventDefault();
                closeLayoutMenu(true);
                return;
            }
            if (isPageVisible && isMultiPane() && sessionsOrder.length > 0 && zoomedSlotIndex === null) {
                const focusedNode = slotNodes[focusedSlotIndex];
                const focusedSid = slotSessionIds[focusedSlotIndex] ?? null;
                const targetEl = ev.target instanceof Element ? ev.target : document.activeElement;
                if (
                    !focusedSid
                    && focusedNode
                    && targetEl instanceof Element
                    && focusedNode.emptyEl.contains(targetEl)
                ) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    collapseEmptySlot(focusedSlotIndex);
                    return;
                }
            }
        }
        if (
            !ev.defaultPrevented
            && ev.metaKey
            && !ev.ctrlKey
            && !ev.altKey
            && !ev.shiftKey
            && lowerKey === 'w'
        ) {
            if (ev.repeat) {
                if (
                    document.querySelector('dialog[open]')
                    || previewController?.isLightboxOpen()
                    || jumpPaletteOpen
                    || quickLaunchOpen
                    || (isPageVisible && sessionsOrder.length > 0)
                ) {
                    ev.preventDefault();
                    ev.stopPropagation();
                }
                return;
            }
            if (closeTopOpenGuestDialog() || closeTransientOverlay() || closeFocusedSession()) {
                ev.preventDefault();
                ev.stopPropagation();
            }
            return;
        }

        if (ev.defaultPrevented || remoteMode || document.querySelector('dialog[open]')) {
            return;
        }

        if (previewController?.isLightboxOpen()) {
            const matchedAction = matchShortcutAction(ev, shortcutsConfig, isMac);
            if (
                matchedAction === 'zoom_in'
                || matchedAction === 'zoom_out'
                || matchedAction === 'zoom_reset'
            ) {
                ev.preventDefault();
                ev.stopPropagation();
                if (!ev.repeat) {
                    previewController.zoomLightbox(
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
                matchPaneDirectionShortcut(ev, isMac) !== null
                || matchTabNumberShortcut(ev, isMac) !== null
                || matchedAction !== null
            ) {
                ev.preventDefault();
                ev.stopPropagation();
                return;
            }
            return;
        }

        const paneDir = matchPaneDirectionShortcut(ev, isMac);
        if (paneDir !== null && !isNonXtermEditableElement(document.activeElement)) {
            if (isPageVisible && isMultiPane() && zoomedSlotIndex === null) {
                ev.preventDefault();
                ev.stopPropagation();
                if (!ev.repeat) focusPaneInDirection(paneDir);
                return;
            }
        }

        const matchedAction = matchShortcutAction(ev, shortcutsConfig, isMac);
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
            if (matchedAction === 'clear_terminal' && (!isPageVisible || quickLaunchOpen || jumpPaletteOpen)) {
                return;
            }
            if (matchedAction === 'toggle_zoom' && (!isPageVisible || !isMultiPane() || quickLaunchOpen || jumpPaletteOpen)) {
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
                && !isPageVisible
            ) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) executeShortcutAction(matchedAction);
            return;
        }

        const tabNum = matchTabNumberShortcut(ev, isMac);
        if (tabNum !== null && !isNonXtermEditableElement(document.activeElement)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) switchToTabByNumber(tabNum);
        }
    });

    function sessionPollSignature(s: TerminalSession): string {
        return [
            s.id,
            s.status ?? '',
            s.agent_state ?? '',
            s.last_line ?? '',
            s.exit_code ?? '',
            s.title ?? '',
            s.unread_since ?? '',
            s.last_output_at ?? '',
            s.kitty_keyboard_active ? '1' : '0',
            s.proxy_enabled ? '1' : '0',
            s.proxy_region ?? '',
            s.proxy_tier ?? '',
        ].join('\u001f');
    }

    async function syncSessionsFromServer(fromPoll = false): Promise<void> {
        if (!api || remoteMode) return;
        const seq = ++sessionListSeq;
        try {
            const data = await api<TerminalSessionsListResponse>('/api/terminal/sessions');
            if (seq !== sessionListSeq) return;
            const list = Array.isArray(data?.sessions) ? data.sessions : [];
            const prevOrder = sessionsOrder;
            let structuralChanged = list.length !== prevOrder.length;
            let metadataChanged = false;
            if (!structuralChanged) {
                for (let i = 0; i < list.length; i++) {
                    const s = list[i];
                    const prevId = prevOrder[i];
                    const existing = prevId ? tabs.get(prevId) : undefined;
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
                const prevState = prevAgentStates.get(s.id);
                ensureTab(s);
                const nextState = effectiveAgentState(s);
                prevAgentStates.set(s.id, nextState);

                if (hasSeededInitialAgentStates && prevState !== nextState) {
                    const isFocusedByUser = isPageVisible
                        && isWindowVisible()
                        && isTabDisplayed(s.id)
                        && activeSessionId === s.id;
                    if (nextState === 'blocked' && !isFocusedByUser) {
                        toastCandidate = { session: s, kind: 'blocked' };
                    } else if (
                        nextState === 'done'
                        && prevState !== undefined
                        && (s.tool_kind === 'agy' || s.tool_kind === 'codex' || s.tool_kind === 'claude')
                        && (!isPageVisible || !isTabDisplayed(s.id) || !isWindowVisible())
                        && toastCandidate?.kind !== 'blocked'
                    ) {
                        toastCandidate = { session: s, kind: 'done' };
                    }
                }
                if (
                    attentionToastSessionId === s.id
                    && nextState !== 'blocked'
                    && nextState !== 'done'
                ) {
                    hideAttentionToast();
                }
            }
            hasSeededInitialAgentStates = true;

            if (fromPoll && !structuralChanged) {
                renderTabBar();
                renderSlotHeaders();
                renderInfoBar();
                emitBadgeUpdate();
                if (jumpPaletteOpen) {
                    renderJumpPaletteList(false);
                }
                if (toastCandidate) {
                    showAttentionToast(toastCandidate.session, toastCandidate.kind);
                }
                return;
            }

            for (const id of [...tabs.keys()]) {
                if (!seen.has(id)) {
                    disposeTab(id);
                }
            }
            sessionsOrder = nextOrder;

            // Clean removed session IDs from slots
            for (let i = 0; i < slotSessionIds.length; i++) {
                const sid = slotSessionIds[i];
                if (sid && !tabs.has(sid)) {
                    slotSessionIds[i] = null;
                }
            }

            if (sessionsOrder.length === 0) {
                zoomedSlotIndex = null;
                slotSessionIds = Array.from({ length: slotCount() }, () => null);
                focusedSlotIndex = 0;
                activeSessionId = null;
                commitLayoutAndRefresh(false, false);
                return;
            }

            if (!isMultiPane()) {
                const keep = slotSessionIds[0] && tabs.has(slotSessionIds[0])
                    ? slotSessionIds[0]
                    : (activeSessionId && tabs.has(activeSessionId) ? activeSessionId : sessionsOrder[0]);
                slotSessionIds = [keep];
                focusedSlotIndex = 0;
            } else if (slotSessionIds.every(sid => !sid)) {
                // Hydrate empty multi-pane slots from server session list
                for (let i = 0; i < slotSessionIds.length && i < sessionsOrder.length; i++) {
                    slotSessionIds[i] = sessionsOrder[i];
                }
                focusedSlotIndex = 0;
            }

            if (zoomedSlotIndex !== null && !slotSessionIds[zoomedSlotIndex]) {
                zoomedSlotIndex = null;
            }

            syncActiveFromFocusedSlot();
            commitLayoutAndRefresh(false, false);
            if (jumpPaletteOpen) {
                renderJumpPaletteList(false);
            }
            if (toastCandidate) {
                showAttentionToast(toastCandidate.session, toastCandidate.kind);
            }
        } catch {
            // Silently ignore transient polling errors
        }
    }

    function resolveTargetSlotForNewSession(explicitSlotIndex?: number): number {
        const count = slotCount();
        if (!isMultiPane()) return 0;
        if (typeof explicitSlotIndex === 'number' && explicitSlotIndex >= 0 && explicitSlotIndex < count) {
            return explicitSlotIndex;
        }
        if (pendingTargetSlotIndex !== null && pendingTargetSlotIndex >= 0 && pendingTargetSlotIndex < count) {
            const picked = pendingTargetSlotIndex;
            pendingTargetSlotIndex = null;
            return picked;
        }
        if (zoomedSlotIndex !== null) {
            return zoomedSlotIndex;
        }
        if (!slotSessionIds[focusedSlotIndex]) {
            return focusedSlotIndex;
        }
        const firstEmpty = slotSessionIds.findIndex(sid => !sid);
        if (firstEmpty >= 0) return firstEmpty;
        return clampNumber(focusedSlotIndex, 0, Math.max(0, count - 1));
    }

    function setCreatingShellUi(busy: boolean): void {
        creatingShell = busy;
        if (newShellBtn) newShellBtn.disabled = remoteMode || busy;
        if (emptyNewShellBtn) emptyNewShellBtn.disabled = remoteMode || busy;
        for (const node of slotNodes) {
            node.emptyNewBtn.disabled = remoteMode || busy;
        }
    }

    async function createShellSession(targetSlotIndex?: number): Promise<void> {
        if (!api || creatingShell || remoteMode) return;
        setCreatingShellUi(true);
        setBanner('正在打开终端…');
        try {
            const focusedTab = activeSessionId ? tabs.get(activeSessionId) : null;
            const fallbackTab = focusedTab || (slotSessionIds.map(id => (id ? tabs.get(id) : null)).find(Boolean) ?? null);
            const preferredCwd = fallbackTab?.session?.cwd || null;
            const initialSize = estimateSize(targetSlotIndex);
            let useProxy = false;
            if (terminalDefaultProxy) {
                try {
                    const proxyStatus = await api<TerminalProxyStatus>('/api/terminal/proxy-status');
                    cachedProxyStatus = proxyStatus || null;
                    // Only attach fixed-egress proxy when already running; never block Cmd+T 10-20s on cold warm-up.
                    useProxy = isProxyStatusRunning(proxyStatus);
                } catch {
                    useProxy = false;
                }
            }
            sessionListSeq++;
            let session: TerminalSession;
            try {
                session = await api<TerminalSession>('/api/terminal/sessions', {
                    tool: 'shell',
                    cwd: preferredCwd,
                    proxy_enabled: useProxy,
                    cols: initialSize.cols,
                    rows: initialSize.rows,
                });
            } catch (err: unknown) {
                if (useProxy && isProxyUnavailableError(err)) {
                    session = await api<TerminalSession>('/api/terminal/sessions', {
                        tool: 'shell',
                        cwd: preferredCwd,
                        proxy_enabled: false,
                        cols: initialSize.cols,
                        rows: initialSize.rows,
                    });
                    notify('固定出口暂不可用，已使用本机直连打开终端');
                } else {
                    throw err;
                }
            }
            if (statusBannerEl?.textContent === '正在打开终端…') {
                setBanner('');
            }
            attachSessionIntoSlot(session, targetSlotIndex);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = errorMessage(err);
            setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            notify(msg);
        } finally {
            setCreatingShellUi(false);
            if (statusBannerEl?.textContent === '正在打开终端…') {
                setBanner('');
            }
        }
    }

    function attachSessionIntoSlot(session: TerminalSessionSummary, explicitSlotIndex?: number): void {
        if (!session?.id) return;
        sessionListSeq++;
        const termSession = session as TerminalSession;
        if (!sessionsOrder.includes(termSession.id)) {
            sessionsOrder.push(termSession.id);
        }
        const tab = ensureTab(termSession);
        prevAgentStates.set(termSession.id, effectiveAgentState(termSession));
        tab.unread = false;
        tab.disconnected = false;
        tab.reconnectAttempts = 0;
        if (!remoteMode && statusBannerEl?.dataset.tone === 'error') {
            setBanner('');
        }

        if (!isMultiPane()) {
            slotSessionIds = [termSession.id];
            focusedSlotIndex = 0;
            syncActiveFromFocusedSlot();
            commitLayoutAndRefresh(true, true);
            return;
        }

        const existingSlot = slotSessionIds.indexOf(termSession.id);
        if (existingSlot >= 0) {
            collapsedSlots.delete(existingSlot);
            focusedSlotIndex = existingSlot;
            if (zoomedSlotIndex !== null) zoomedSlotIndex = existingSlot;
        } else {
            const targetSlot = resolveTargetSlotForNewSession(explicitSlotIndex);
            collapsedSlots.delete(targetSlot);
            slotSessionIds[targetSlot] = termSession.id;
            focusedSlotIndex = targetSlot;
            if (zoomedSlotIndex !== null) zoomedSlotIndex = targetSlot;
        }
        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(true, true);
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
        lastCloseShortcutAt = performance.now();
        return true;
    }

    function closeTransientOverlay(): boolean {
        const now = performance.now();
        if (previewController?.isLightboxOpen()) {
            if (now - lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            lastCloseShortcutAt = now;
            previewController.closeLightbox(true);
            return true;
        }
        if (proxyPopoverOpen) {
            if (now - lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            lastCloseShortcutAt = now;
            closeProxyPopover(true);
            return true;
        }
        if (jumpPaletteOpen) {
            if (now - lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            lastCloseShortcutAt = now;
            closeJumpPalette(true);
            return true;
        }
        if (quickLaunchOpen) {
            if (now - lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
            lastCloseShortcutAt = now;
            if (isQlModelPickerOpen()) {
                closeQlModelPicker(true);
            } else {
                closeQuickLaunch(true);
            }
            return true;
        }
        return false;
    }

    function closeFocusedSession(): boolean {
        if (closeTransientOverlay()) {
            return true;
        }
        if (!isPageVisible) return false;
        const now = performance.now();
        if (now - lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) {
            return true;
        }
        if (sessionsOrder.length === 0) {
            return false;
        }
        const targetId = isMultiPane()
            ? (slotSessionIds[zoomedSlotIndex !== null ? zoomedSlotIndex : focusedSlotIndex] ?? null)
            : (activeSessionId && tabs.has(activeSessionId) ? activeSessionId : (slotSessionIds[0] ?? null));
        lastCloseShortcutAt = now;
        if (targetId && tabs.has(targetId)) {
            void closeSession(targetId);
            return true;
        }
        // In multi-pane mode, Cmd+W on an empty split pane collapses that empty pane cleanly.
        if (isMultiPane()) {
            const targetSlot = zoomedSlotIndex !== null ? zoomedSlotIndex : focusedSlotIndex;
            collapseEmptySlot(targetSlot);
            return true;
        }
        return true;
    }

    async function closeSession(id: string): Promise<void> {
        if (!api || !id || closingSessionIds.has(id)) return;
        if (proxyPopoverSessionId === id) {
            closeProxyPopover(false);
        }
        closingSessionIds.add(id);
        sessionListSeq++;
        const idx = sessionsOrder.indexOf(id);
        try {
            await api.delete(`/api/terminal/sessions/${encodeURIComponent(id)}`);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            if (errInfo.status !== 404) {
                const msg = '关闭会话失败：' + errorMessage(err);
                setBanner(msg, 'error');
                notify(msg);
                closingSessionIds.delete(id);
                return;
            }
        }
        closingSessionIds.delete(id);
        sessionListSeq++;
        const prevFocusedSession = slotSessionIds[focusedSlotIndex] ?? activeSessionId;
        disposeTab(id);
        sessionsOrder = sessionsOrder.filter(sid => sid !== id);

        if (!isMultiPane()) {
            const fallback = sessionsOrder[Math.max(0, idx - 1)] || sessionsOrder[0] || null;
            slotSessionIds = [fallback];
            focusedSlotIndex = 0;
            syncActiveFromFocusedSlot();
            commitLayoutAndRefresh(isPageVisible, false);
            return;
        }

        const closedSlotIdx = slotSessionIds.indexOf(id);
        let filledFromBackground = false;
        if (closedSlotIdx >= 0) {
            slotSessionIds[closedSlotIdx] = null;
            const unassigned = unassignedSessionIds();
            if (unassigned.length > 0) {
                slotSessionIds[closedSlotIdx] = unassigned[0];
                filledFromBackground = true;
            } else if (zoomedSlotIndex === closedSlotIdx) {
                zoomedSlotIndex = null;
            }
        }

        if (sessionsOrder.length === 0) {
            layoutPreset = '1x1';
            colWeights = [1];
            rowWeights = [1];
            zoomedSlotIndex = null;
            collapsedSlots.clear();
            pendingTargetSlotIndex = null;
            slotSessionIds = [null];
            focusedSlotIndex = 0;
            syncActiveFromFocusedSlot();
            persistLayout();
            renderLayoutMenuState();
            commitLayoutAndRefresh(false, false);
            return;
        }

        if (closedSlotIdx >= 0 && !filledFromBackground) {
            const preferredFocus = prevFocusedSession && prevFocusedSession !== id && tabs.has(prevFocusedSession)
                ? prevFocusedSession
                : null;
            if (collapseSplitLayoutToFit({
                preferredFocusSessionId: preferredFocus,
                fallbackSlotIdx: Math.max(0, closedSlotIdx - 1),
                focusTerm: isPageVisible,
            })) {
                return;
            }
            // Could not shrink preset further (e.g. 2x2 with 3 remaining): focus nearest occupied slot.
            if (focusedSlotIndex === closedSlotIdx && !slotSessionIds[focusedSlotIndex]) {
                const nearestOccupied = slotSessionIds.findIndex(sid => Boolean(sid && tabs.has(sid)));
                if (nearestOccupied >= 0) focusedSlotIndex = nearestOccupied;
            }
        }

        syncActiveFromFocusedSlot();
        commitLayoutAndRefresh(isPageVisible, true);
    }

    async function restartSession(
        sessionId: string,
        triggerBtn?: HTMLButtonElement | null,
        opts?: { proxyEnabled?: boolean }
    ): Promise<void> {
        if (!api || !sessionId) return;
        const tab = tabs.get(sessionId);
        if (!tab) return;
        if (proxyPopoverSessionId === sessionId) {
            closeProxyPopover(false);
        }
        sessionListSeq++;
        const s = tab.session;
        const oldId = tab.id;
        const slotIdx = slotSessionIds.indexOf(oldId);
        const nextProxyEnabled = typeof opts?.proxyEnabled === 'boolean'
            ? opts.proxyEnabled
            : Boolean(s.proxy_enabled);
        const proxyModeChanged = typeof opts?.proxyEnabled === 'boolean'
            && nextProxyEnabled !== Boolean(s.proxy_enabled);
        if (triggerBtn) triggerBtn.disabled = true;
        if (restartBtn) restartBtn.disabled = true;
        setBanner('');
        try {
            const fallbackSize = estimateSize(slotIdx >= 0 ? slotIdx : undefined);
            const created = await api<TerminalSession>('/api/terminal/sessions', {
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
                await api.delete(`/api/terminal/sessions/${encodeURIComponent(oldId)}`);
            } catch (delErr: unknown) {
                const delInfo = asApiError(delErr);
                if (delInfo.status !== 404) {
                    oldDeleted = false;
                    setBanner('已启动新会话，但关闭旧会话失败：' + errorMessage(delErr), 'error');
                }
            }
            sessionListSeq++;
            if (oldDeleted) {
                disposeTab(oldId);
                const idx = sessionsOrder.indexOf(oldId);
                if (idx >= 0) sessionsOrder.splice(idx, 1, created.id);
                else sessionsOrder.push(created.id);
            } else if (!sessionsOrder.includes(created.id)) {
                sessionsOrder.push(created.id);
            }

            const nextTab = ensureTab(created);
            nextTab.unread = false;
            nextTab.disconnected = false;
            nextTab.reconnectAttempts = 0;

            if (slotIdx >= 0 && slotIdx < slotSessionIds.length) {
                slotSessionIds[slotIdx] = created.id;
                focusedSlotIndex = slotIdx;
                syncActiveFromFocusedSlot();
                commitLayoutAndRefresh(true, true);
            } else {
                selectSession(created.id, true);
            }
            if (proxyModeChanged) {
                notify(nextProxyEnabled ? '已切换为代理分流并重启当前终端' : '已切换为本机直连并重启当前终端');
            }
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = '重启失败：' + errorMessage(err);
            setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            notify(msg);
        } finally {
            if (triggerBtn) triggerBtn.disabled = false;
            if (restartBtn) restartBtn.disabled = false;
        }
    }

    // ResizeObserver for responsive xterm.js canvas sizing across all visible panes
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
            if (isPageVisible && !isGeometrySuspended()) scheduleFitVisible();
        });
        ro.observe(stageEl);
    }
    window.addEventListener('resize', () => {
        if (proxyPopoverOpen) closeProxyPopover(false);
        if (isPageVisible) scheduleFitVisible();
    });
    document.addEventListener('click', ev => {
        if (!proxyPopoverOpen) return;
        const target = ev.target instanceof Node ? ev.target : null;
        if (target && (proxyPopoverEl?.contains(target) || proxyPopoverAnchor?.contains(target))) {
            return;
        }
        closeProxyPopover(false);
    });
    infoProxyBadgeEl?.addEventListener('click', ev => {
        ev.stopPropagation();
        if (activeSessionId) {
            openProxyPopover(activeSessionId, infoProxyBadgeEl);
        }
    });
    const fitVisibleAfterFonts = (): void => {
        if (!isPageVisible) return;
        requestAnimationFrame(() => fitVisibleTabs(false, true));
    };
    if (document.fonts) {
        void document.fonts.ready.then(fitVisibleAfterFonts);
        document.fonts.addEventListener?.('loadingdone', fitVisibleAfterFonts);
    }

    quickLaunchBtn?.addEventListener('click', () => {
        openQuickLaunch(resolveToolbarQuickLaunchSlot(), quickLaunchBtn);
    });
    newShellBtn?.addEventListener('click', () => void createShellSession());
    emptyNewShellBtn?.addEventListener('click', () => void createShellSession());
    emptyLauncherBtn?.addEventListener('click', () => {
        openQuickLaunch(null, emptyLauncherBtn);
    });
    restartBtn?.addEventListener('click', () => {
        if (activeSessionId) void restartSession(activeSessionId, restartBtn);
    });
    clearBtn?.addEventListener('click', () => {
        const tab = activeSessionId ? tabs.get(activeSessionId) : null;
        tab?.term?.clear();
        focusTerminalEntry(tab);
    });
    closeBtn?.addEventListener('click', () => {
        if (activeSessionId) void closeSession(activeSessionId);
    });

    function isWindowVisible(): boolean {
        return !document.hidden && document.documentElement.dataset.windowHidden !== 'true';
    }

    function stopPolling(): void {
        if (pollTimer) {
            window.clearInterval(pollTimer);
            pollTimer = 0;
        }
        pollIntervalMs = 0;
    }

    function shouldPollBackgroundSessions(): boolean {
        return Boolean(api) && !remoteMode && sessionsOrder.length > 0 && !isPageVisible && isWindowVisible();
    }

    function shouldPollVisibleSessions(): boolean {
        return Boolean(api) && !remoteMode && isPageVisible && isWindowVisible();
    }

    function hasRunningOrWorkingSession(): { anyRunning: boolean; anyWorking: boolean } {
        let anyRunning = false;
        let anyWorking = false;
        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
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
            Boolean(api)
            && !remoteMode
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
        if (pollTimer && pollIntervalMs === nextInterval) {
            return;
        }
        stopPolling();
        pollIntervalMs = nextInterval;
        pollTimer = window.setInterval(() => {
            if (!desiredPollIntervalMs()) {
                stopPolling();
                return;
            }
            void syncSessionsFromServer(true);
        }, nextInterval);
    }

    function handleVisibilityChange(): void {
        if (document.hidden || !isWindowVisible()) {
            finishStuckTerminalSelection();
        }
        syncPolling();
        syncTabStreams();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('modelcat-visibility', handleVisibilityChange);

    function getFocusedSessionIdForPreview(): string | null {
        const targetId = isMultiPane()
            ? (slotSessionIds[zoomedSlotIndex !== null ? zoomedSlotIndex : focusedSlotIndex] ?? activeSessionId)
            : (activeSessionId ?? slotSessionIds[0] ?? null);
        return targetId && tabs.has(targetId) ? targetId : null;
    }

    function scrollFocusedToBottomForPreview(): void {
        const targetId = getFocusedSessionIdForPreview();
        const tab = targetId ? tabs.get(targetId) : null;
        if (!tab || tab.disposed) return;
        tab.term?.scrollToBottom();
    }

    if (workspaceBodyEl) {
        previewController = createTerminalPreviewController({
            root,
            workspaceBodyEl,
            stageEl,
            toggleBtn: filesBtn,
            getApi: () => api,
            notify: (message: string, kind?: string) => notify(message, kind),
            isPageVisible: () => isPageVisible,
            isRemoteMode: () => remoteMode,
            isQuickLaunchOpen: () => quickLaunchOpen || jumpPaletteOpen,
            isSlotDragging: () => draggingSlotIndex !== null,
            hasSessions: () => sessionsOrder.length > 0,
            getFocusedSessionId: getFocusedSessionIdForPreview,
            getFocusedSessionCwd: () => {
                const targetId = getFocusedSessionIdForPreview();
                return targetId ? (tabs.get(targetId)?.session.cwd ?? null) : null;
            },
            focusSlotElement: (target: EventTarget | null) => {
                if (!(target instanceof Element)) return;
                const slotEl = target.closest<HTMLElement>('.term-slot');
                if (!slotEl) return;
                const idx = Number(slotEl.dataset.slotIndex);
                if (Number.isInteger(idx) && idx >= 0 && idx < slotCount()) {
                    focusSlot(idx, false);
                }
            },
            insertInputToFocused: (data: string): boolean => {
                if (!data) return false;
                const targetId = getFocusedSessionIdForPreview();
                const tab = targetId ? tabs.get(targetId) : null;
                if (!tab || tab.disposed || tab.session.status !== 'running') return false;
                if (flushPendingInput(tab) && sendWsJson(tab, { type: 'input', data })) {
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
                const targetId = getFocusedSessionIdForPreview();
                const tab = targetId ? tabs.get(targetId) : null;
                if (!tab || tab.disposed) return;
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
            scrollFocusedToBottom: scrollFocusedToBottomForPreview,
            onDrawerGeometryStart: (pinBottom = false) => {
                captureDisplayedBottomState(pinBottom);
            },
            onDrawerGeometryChange: (forceResize: boolean, pinBottom = false) => {
                if (!isPageVisible) return;
                applyPostGeometryPinAndFit(forceResize, pinBottom);
            },
        });
    }

    function syncRemoteUi(): void {
        if (jumpBtn) jumpBtn.disabled = remoteMode;
        if (quickLaunchBtn) quickLaunchBtn.disabled = remoteMode;
        if (newShellBtn) newShellBtn.disabled = remoteMode || creatingShell;
        if (emptyNewShellBtn) emptyNewShellBtn.disabled = remoteMode || creatingShell;
        if (filesBtn) filesBtn.disabled = remoteMode;
        for (const node of slotNodes) {
            node.emptyNewBtn.disabled = remoteMode || creatingShell;
            node.emptyLauncherBtn.disabled = remoteMode;
        }
        previewController?.syncRemoteMode(remoteMode);
        if (remoteMode) {
            closeQuickLaunch(false);
            closeJumpPalette(false);
            closeProxyPopover(false);
            hideAttentionToast();
            setBanner('内置终端仅在本机可用；远程工作区请从启动器复制命令在本机运行。', 'error');
        } else if (statusBannerEl?.textContent?.includes('内置终端仅在本机可用')) {
            setBanner('');
        }
    }

    syncShortcutTooltips();

    window.modelcatTerminal = {
        configure(call: ApiCallFn, toast?: NotifyFn, opts: TerminalCallbacks = {}): void {
            api = call;
            if (typeof toast === 'function') notify = toast;
            callbacks = opts || {};
            syncPolling();
            if (!remoteMode) {
                void syncSessionsFromServer();
            }
        },
        setRemoteMode(isRemote: boolean): void {
            const next = isSshHost ? false : Boolean(isRemote);
            if (next === remoteMode) return;
            remoteMode = next;
            syncRemoteUi();
            syncPolling();
            syncTabStreams();
        },
        attachSession,
        closeFocusedSession,
        closeTransientOverlay,
        openJumpPalette: () => openJumpPalette(),
        toggleJumpPalette: () => toggleJumpPalette(),
        releasePointerSelection: finishStuckTerminalSelection,
        setShortcutsConfig,
        setTerminalDefaultProxy,
        setFontSize: (size: unknown, opts?: { broadcast?: boolean }) =>
            applyTerminalFontSize(size, { broadcast: opts?.broadcast ?? false, announce: false }),
        handleShortcutAction,
        focusActive(): void {
            if (!isPageVisible) return;
            const targetId = getFocusedSessionIdForPreview();
            const tab = targetId ? tabs.get(targetId) : null;
            focusTerminalEntry(tab);
        },
        estimateSize: (targetSlotIndex?: number | null) =>
            estimateSize(typeof targetSlotIndex === 'number' ? targetSlotIndex : undefined),
        applyTheme: applyThemeToAll,
        sync: syncSessionsFromServer,
        onShow(): void {
            isPageVisible = true;
            syncPolling();
            syncRemoteUi();
            if (remoteMode) return;
            reconcileStageLayout();
            syncTabStreams();
            const currentTab = activeSessionId ? tabs.get(activeSessionId) : null;
            if (currentTab && !currentTab.disconnected && statusBannerEl?.dataset.tone === 'error') {
                setBanner('');
            }
            if (displayedSessionIds().length > 0) {
                requestAnimationFrame(() => {
                    fitVisibleTabs(true, true);
                });
            }
            void syncSessionsFromServer().then(() => {
                if (isPageVisible && activeSessionId && !quickLaunchOpen && !jumpPaletteOpen) {
                    focusTerminalEntry(tabs.get(activeSessionId));
                }
            });
        },
        onHide(): void {
            finishStuckTerminalSelection();
            isPageVisible = false;
            closeQuickLaunch(false);
            closeJumpPalette(false);
            closeProxyPopover(false);
            closeLayoutMenu(false);
            previewController?.onWorkspaceHide();
            const activeTab = activeSessionId ? tabs.get(activeSessionId) : null;
            const activeEl = document.activeElement;
            if (activeEl instanceof HTMLElement && root.contains(activeEl)) {
                activeTab?.term?.blur?.();
                for (const tab of tabs.values()) {
                    if (tab !== activeTab) tab.term?.blur?.();
                }
                if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            } else {
                activeTab?.term?.blur?.();
                for (const tab of tabs.values()) {
                    if (tab !== activeTab) tab.term?.blur?.();
                }
            }
            syncPolling();
            syncTabStreams();
        },
    };
}

initTerminal();
