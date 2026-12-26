import type {
    ApiCallFn,
    NotifyFn,
    QuickLaunchState,
    TerminalAgentState,
    TerminalCallbacks,
    TerminalSessionSummary,
    XtermFitAddon,
    XtermTerminal,
} from '../types';
import type { PaneFocusDirection, ShortcutActionId, ShortcutsConfig } from '../shortcuts';
import type { ImeTracePayload, TerminalImeController } from './ime';
import type { TerminalPreviewController } from './preview/index';

export type SellerTerminalApiClient = ApiCallFn;

export interface ApiErrorLike {
    message?: string;
    status?: number;
    code?: string;
    egress_reason?: string;
}

export interface BannerMeta {
    code?: string;
    egress_reason?: string;
}

export interface TerminalHostInfo {
    id: string;
    label: string;
    kind: 'local' | 'ssh';
    sshTarget?: string;
    connected: boolean;
    connecting?: boolean;
    error?: string;
    disconnectReason?: 'explicit' | 'dropped';
}

export interface TerminalRuntimeCallbacks extends TerminalCallbacks {
    openLauncher?: () => void;
    openTerminalPage?: () => void;
    openEgress?: () => void;
    getCatEgressUrl?: () => string;
    getAuthToken?: () => string;
}

export interface TerminalSession extends TerminalSessionSummary {
    host_id?: string;
    remote_session_id?: string;
    osc_title?: string | null;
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

export type JumpFilterId = 'all' | 'blocked' | 'done' | 'working';

export type JumpPaletteEntry =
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

export interface TerminalProxyStatus {
    available?: boolean;
    running?: boolean;
    starting?: boolean;
    ready?: boolean;
    egress_reason?: string;
    tier?: string;
    region?: string;
    note?: string;
}

export interface TerminalTicketResponse {
    ticket?: string;
}

export interface TerminalSessionsListResponse {
    sessions?: TerminalSession[];
}

export type TerminalRendererPreference = 'native' | 'web';

export interface NativeTerminalSlotRect {
    slotId: string;
    hostId?: string;
    sessionId: string;
    x: number;
    y: number;
    width: number;
    height: number;
    focused: boolean;
    visible?: boolean;
}

export interface NativeActiveSessionRef {
    hostId?: string;
    sessionId: string;
}

export interface NativeShortcutBinding {
    action: string;
    key: string;
    cmd: boolean;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
}

export interface NativeTerminalCutoutRect {
    x: number;
    y: number;
    width: number;
    height: number;
    radius?: number;
}

export interface NativeTerminalSyncPayload {
    enabled: boolean;
    overlayBlocked: boolean;
    overlayDimmed?: boolean;
    suspendFocus?: boolean;
    overlayCutouts?: NativeTerminalCutoutRect[];
    theme: 'dark' | 'light';
    fontSize: number;
    liveResizing?: boolean;
    slots: NativeTerminalSlotRect[];
    activeSessionIds?: string[];
    activeSessions?: NativeActiveSessionRef[];
    shortcuts?: NativeShortcutBinding[];
}

export interface NativePastePeekPayload {
    peekId: number;
    imageBase64: string;
    title: string;
    meta: string;
    isDark: boolean;
}

export type NativeTerminalActionKind =
    | 'clear'
    | 'zoom_in'
    | 'zoom_out'
    | 'zoom_reset'
    | 'find'
    | 'scroll_to_bottom'
    | 'input'
    | 'paste_text'
    | 'show_paste_peek'
    | 'dismiss_paste_peek'
    | 'unfocus';

export interface NativeTerminalActionPayload {
    slotId?: string;
    hostId?: string;
    sessionId?: string;
    action: NativeTerminalActionKind;
    fontSize?: number;
    data?: string;
    pastePeek?: NativePastePeekPayload;
}

export interface TerminalWsOutgoingMessage {
    type: 'input' | 'resize';
    data?: string;
    cols?: number;
    rows?: number;
    redraw?: boolean;
}

export interface TerminalWsIncomingMessage {
    type?: string;
    session?: Partial<TerminalSession>;
    cols?: number;
    rows?: number;
    replay_bytes?: number;
    truncated?: boolean;
    code?: number | null;
    message?: string;
}

export interface XtermTheme {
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

export interface TabEntry {
    id: string;
    hostId: string;
    remoteSessionId: string;
    session: TerminalSession;
    paneEl: HTMLDivElement;
    paneInnerEl: HTMLDivElement;
    hostDisconnectNoticeEl: HTMLDivElement;
    hostDisconnectTextEl: HTMLSpanElement;
    hostDisconnectBtnEl: HTMLButtonElement;
    hostDisconnected: boolean;
    scrollToBottomBtn: HTMLButtonElement;
    scrollToBottomLabelEl: HTMLSpanElement;
    scrollToBottomVisible: boolean;
    scrollToBottomHasNewOutput: boolean;
    scrollToBottomRenderedNewOutput: boolean;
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
    awaitingReplay: boolean;
    replayHadBytes: boolean;
    pendingRedrawOnFit: boolean;
    replayFallbackTimer: number;
    replaySeq: number;
    kittyKeyboardActive: boolean;
    pinBottomUntil: number;
    wasAtBottomBeforeGeometry: boolean;
    savedScrollTop: number | null;
    outputBytes: number;
    outputDecoder: TextDecoder;
    outputLineBuf: string;
    outputLineFlushTimer: number;
    pendingWriteChunks: Array<{ bytes: Uint8Array; hasVisible: boolean }>;
    pendingWriteBytes: number;
    inFlightWriteBytes: number;
    writeFlushHandle: number;
    writeFlushUsesTimeout: boolean;
    writeEpoch: number;
    writeDrainWaiters: Array<() => void>;
    artifactScanWindowStart: number;
    artifactScanWindowBytes: number;
    exitNoticeShown: boolean;
    unread: boolean;
    disposed: boolean;
}

export type LayoutPresetId = '1x1' | '1x2' | '2x1' | '2x2' | '2x3' | '3x3';

export interface LayoutPresetDef {
    readonly id: LayoutPresetId;
    readonly label: string;
    readonly cols: number;
    readonly rows: number;
    readonly dimText: string;
}

export interface WorkspaceTab {
    id: string;
    customName?: string;
    layoutPreset: LayoutPresetId;
    slotSessionIds: Array<string | null>;
    focusedSlotIndex: number;
    zoomedSlotIndex: number | null;
    collapsedSlots: number[];
    colWeights: number[];
    rowWeights: number[];
}

export interface PersistedWorkspaceStateV2 {
    version: 2;
    activeWorkspaceId: string | null;
    workspaces: WorkspaceTab[];
}

export interface SlotNode {
    index: number;
    col: number;
    row: number;
    slotEl: HTMLDivElement;
    headEl: HTMLDivElement;
    metaEl: HTMLDivElement;
    actionsEl: HTMLDivElement;
    dotEl: HTMLSpanElement;
    hostBadgeEl: HTMLSpanElement;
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
    emptyHostPickerEl: HTMLDivElement;
    emptyNewBtn: HTMLButtonElement;
    emptyLauncherBtn: HTMLButtonElement;
    emptyAttachWrapEl: HTMLDivElement;
    mountedSessionId: string | null;
}

export interface SplitterNode {
    kind: 'col' | 'row' | 'corner';
    colIndex: number;
    rowIndex: number;
    el: HTMLDivElement;
}

export const LAYOUT_PRESETS: readonly LayoutPresetDef[] = [
    { id: '1x1', label: '单屏', cols: 1, rows: 1, dimText: '1×1' },
    { id: '1x2', label: '左右双屏', cols: 2, rows: 1, dimText: '1×2' },
    { id: '2x1', label: '上下双屏', cols: 1, rows: 2, dimText: '2×1' },
    { id: '2x2', label: '四宫格', cols: 2, rows: 2, dimText: '2×2' },
    { id: '2x3', label: '六宫格', cols: 3, rows: 2, dimText: '2×3' },
    { id: '3x3', label: '九宫格', cols: 3, rows: 3, dimText: '3×3' },
];

export const LAYOUT_PRESET_MAP: Record<LayoutPresetId, LayoutPresetDef> = {
    '1x1': LAYOUT_PRESETS[0],
    '1x2': LAYOUT_PRESETS[1],
    '2x1': LAYOUT_PRESETS[2],
    '2x2': LAYOUT_PRESETS[3],
    '2x3': LAYOUT_PRESETS[4],
    '3x3': LAYOUT_PRESETS[5],
};

export const SLOT_ICONS = {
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
    globe:
        '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
        '<circle cx="12" cy="12" r="9"/>' +
        '<path d="M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/>' +
        '</svg>',
} as const;

export type TerminalToolKind = 'shell' | 'agy' | 'codex' | 'claude';

export interface PersistedSessionSpec {
    sessionId: string;
    hostId: string;
    toolKind: TerminalToolKind;
    cwd: string;
    modelId: string | null;
    crossPoolAuto: boolean;
    pinnedCanonicalId: string | null;
    skipPermissions: boolean;
    proxyEnabled: boolean;
    customName?: string;
}

export interface PersistedWorkspaceEntry {
    customName?: string;
    layoutPreset: LayoutPresetId;
    focusedSlotIndex: number;
    zoomedSlotIndex: number | null;
    collapsedSlots: number[];
    colWeights: number[];
    rowWeights: number[];
    slots: Array<PersistedSessionSpec | null>;
}

export interface PersistedWorkspaceSnapshot {
    version: 1;
    savedAt: number;
    activeWorkspaceIndex: number;
    workspaces: PersistedWorkspaceEntry[];
}

export const STORAGE_TERMINAL_DEFAULT_PROXY_KEY = 'modelcat.terminal.defaultProxy';
export const LEGACY_STORAGE_USE_FIXED_EGRESS_KEY = 'modelcat.launcher.useFixedEgress';
export const LEGACY_STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
export const STORAGE_LAYOUT_KEY = 'modelcat.terminal.layout.v1';
export const STORAGE_SESSION_NAMES_KEY = 'modelcat.terminal.sessionNames.v1';
export const STORAGE_SNAPSHOT_KEY = 'modelcat.terminal.snapshot.v1';
export const MAX_SNAPSHOT_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_RESTORE_SESSIONS = 12;
export const MAX_SESSION_CUSTOM_NAME_LEN = 48;
export const MAX_STORED_SESSION_NAMES = 200;

export interface ResolvedSessionDisplayTitle {
    primary: string;
    secondary: string;
    ordinal: string;
    source: 'custom' | 'osc' | 'default';
    compact: string;
    fullText: string;
}

export interface InlineRenameOptions {
    hiddenTargetEl: HTMLElement;
    draggableAncestorEl: HTMLElement | null;
    mountParentEl: HTMLElement;
    insertBeforeEl: Node | null;
    wrapClassName?: string;
    withLeadingDot?: boolean;
    targetSessionId?: string;
    targetWorkspaceId?: string;
    slotIndex?: number;
    initialValue: string;
    placeholder: string;
    ariaLabel: string;
    onCommit: (nextName: string | null) => void;
}
export const TERM_FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, Monaco, "PingFang SC", monospace';
export const TERM_LINE_HEIGHT = 1.28;
export const TERM_PANE_PAD_X = 32;
export const TERM_PANE_PAD_Y = 20;
export const TERM_MULTIPANE_PAD_X = 20;
export const TERM_MULTIPANE_PAD_Y = 12;
export const TERM_SLOT_HEAD_HEIGHT = 26;
export const TERM_CHROME_HEIGHT = 64;
export const MIN_PANE_WIDTH_PX = 140;
export const MIN_PANE_HEIGHT_PX = 100;
export const MIN_COL_WEIGHT = 0.14;
export const MIN_ROW_WEIGHT = 0.15;
export const TERM_SLOT_DRAG_MIME = 'application/x-modelcat-term-slot';
export const TERM_WORKSPACE_TAB_DRAG_MIME = 'application/x-modelcat-term-workspace-tab';
export const CLOSE_SHORTCUT_DEDUP_MS = 150;
export const PIN_BOTTOM_WINDOW_MS = 1200;
export const WS_CONNECT_TIMEOUT_MS = 6000;

export interface TerminalDom {
    root: HTMLElement;
    stageEl: HTMLElement;
    parkingEl: HTMLDivElement;
    tabBarEl: HTMLElement | null;
    tabListEl: HTMLElement | null;
    jumpBtn: HTMLButtonElement | null;
    quickLaunchBtn: HTMLButtonElement | null;
    newShellSwitcherEl: HTMLElement | null;
    newShellBtn: HTMLButtonElement | null;
    newShellMenuEl: HTMLElement | null;
    zoomRestoreBtn: HTMLButtonElement | null;
    layoutSwitcherEl: HTMLElement | null;
    layoutBtn: HTMLButtonElement | null;
    layoutMenuEl: HTMLElement | null;
    filesBtn: HTMLButtonElement | null;
    infoBarEl: HTMLElement | null;
    infoHostGroupEl: HTMLSpanElement | null;
    infoHostBadgeEl: HTMLSpanElement | null;
    infoStatePillEl: HTMLSpanElement | null;
    infoCwdEl: HTMLElement | null;
    infoProxyBadgeEl: HTMLButtonElement | null;
    proxyPopoverEl: HTMLDivElement | null;
    restartBtn: HTMLButtonElement | null;
    clearBtn: HTMLButtonElement | null;
    closeBtn: HTMLButtonElement | null;
    workspaceBodyEl: HTMLElement | null;
    emptyEl: HTMLElement | null;
    emptyStatusEl: HTMLElement | null;
    emptyHostPickerEl: HTMLElement | null;
    emptyNewShellBtn: HTMLButtonElement | null;
    emptyLauncherBtn: HTMLButtonElement | null;
    emptyRestoreBtn: HTMLButtonElement | null;
    statusBannerEl: HTMLElement | null;
    jumpPaletteEl: HTMLElement | null;
    jumpBackdropEl: HTMLElement | null;
    jumpInputEl: HTMLInputElement | null;
    jumpFiltersEl: HTMLElement | null;
    jumpListEl: HTMLElement | null;
    attentionToastEl: HTMLElement | null;
    qlOverlayEl: HTMLElement | null;
    qlBackdropEl: HTMLElement | null;
    qlTitleEl: HTMLElement | null;
    qlCloseBtn: HTMLButtonElement | null;
    qlHostRowEl: HTMLElement | null;
    qlHostPickerEl: HTMLElement | null;
    qlToolsEl: HTMLElement | null;
    qlDirInput: HTMLInputElement | null;
    qlChooseDirBtn: HTMLButtonElement | null;
    qlRemoteDirEl: HTMLElement | null;
    qlRemoteDirUpBtn: HTMLButtonElement | null;
    qlRemoteDirHomeBtn: HTMLButtonElement | null;
    qlRemoteDirRefreshBtn: HTMLButtonElement | null;
    qlRemoteDirCloseBtn: HTMLButtonElement | null;
    qlRemoteDirPathEl: HTMLElement | null;
    qlRemoteDirFilterInput: HTMLInputElement | null;
    qlRemoteDirErrorEl: HTMLElement | null;
    qlRemoteDirListEl: HTMLElement | null;
    qlRemoteDirCountEl: HTMLElement | null;
    qlRemoteDirSelectBtn: HTMLButtonElement | null;
    qlRecentDirsEl: HTMLElement | null;
    qlModelLabel: HTMLLabelElement | null;
    qlModelPickerWrap: HTMLElement | null;
    qlModelTrigger: HTMLButtonElement | null;
    qlModelNameEl: HTMLElement | null;
    qlModelSourceEl: HTMLElement | null;
    qlModelPanel: HTMLElement | null;
    qlModelSearch: HTMLInputElement | null;
    qlModelResults: HTMLElement | null;
    qlCliMissingEl: HTMLElement | null;
    qlCliMissingText: HTMLElement | null;
    qlCliInstallBtn: HTMLButtonElement | null;
    qlErrorEl: HTMLElement | null;
    qlSkipPermissionsBox: HTMLLabelElement | null;
    qlSkipPermissionsToggle: HTMLInputElement | null;
    qlOpenLauncherBtn: HTMLButtonElement | null;
    qlCancelBtn: HTMLButtonElement | null;
    qlSubmitBtn: HTMLButtonElement | null;
}

export interface TerminalState {
    isMac: boolean;
    isSshHost: boolean;
    hosts: TerminalHostInfo[];
    activeSidebarHostId: string;
    selectedTargetHostId: string;
    shortcutsConfig: ShortcutsConfig;
    currentTermFontSize: number;
    api: SellerTerminalApiClient | null;
    notify: NotifyFn;
    callbacks: TerminalRuntimeCallbacks;
    isPageVisible: boolean;
    activeSessionId: string | null;
    sessionsOrder: string[];
    tabs: Map<string, TabEntry>;
    closingSessionIds: Set<string>;
    closingWorkspaceIds: Set<string>;
    hasSyncedFromServer: boolean;
    lastCloseShortcutAt: number;
    sessionListSeq: number;
    creatingShell: boolean;
    remoteMode: boolean;
    resizeDebounceTimer: number;
    pollTimer: number;
    pollIntervalMs: number;
    bannerTimer: number;
    layoutPreset: LayoutPresetId;
    colWeights: number[];
    rowWeights: number[];
    slotSessionIds: Array<string | null>;
    focusedSlotIndex: number;
    zoomedSlotIndex: number | null;
    collapsedSlots: Set<number>;
    workspaces: WorkspaceTab[];
    activeWorkspaceId: string | null;
    nextWorkspaceSeq: number;
    legacyHydratePending: boolean;
    draggingWorkspaceId: string | null;
    pendingTargetSlotIndex: number | null;
    layoutMenuOpen: boolean;
    newShellMenuOpen: boolean;
    builtGridCols: number;
    builtGridRows: number;
    slotNodes: SlotNode[];
    splitterNodes: SplitterNode[];
    draggingSlotIndex: number | null;
    layoutResetBtn: HTMLButtonElement | null;
    layoutOptionButtons: Map<LayoutPresetId, HTMLButtonElement>;
    rendererMenuSepEl: HTMLDivElement | null;
    rendererMenuHeadingEl: HTMLDivElement | null;
    rendererOptionButtons: Map<TerminalRendererPreference, HTMLButtonElement>;
    fpsHudMenuBtn: HTMLButtonElement | null;
    previewController: TerminalPreviewController | null;
    quickLaunchOpen: boolean;
    quickLaunchTargetSlotIndex: number | null;
    quickLaunchNewWorkspace: boolean;
    quickLaunchTriggerEl: HTMLElement | null;
    qlUnsubscribe: (() => void) | null;
    qlModelActiveIndex: number;
    qlLastRecentSig: string;
    qlLastSubmitText: string;
    qlCliCopyTimer: number;
    qlLastState: QuickLaunchState | null;
    qlDirPicking: boolean;
    prevAgentStates: Map<string, TerminalAgentState>;
    hasSeededInitialAgentStates: boolean;
    settleBlockedSyncTimer: number;
    settleDoneSyncTimer: number;
    lastSettleScheduleAt: number;
    attentionToastTimer: number;
    attentionToastSessionId: string | null;
    jumpPaletteOpen: boolean;
    jumpFilter: JumpFilterId;
    jumpActiveIndex: number;
    jumpRenderedEntries: JumpPaletteEntry[];
    jumpTriggerEl: HTMLElement | null;
    terminalDefaultProxy: boolean;
    proxyPopoverOpen: boolean;
    proxyPopoverSessionId: string | null;
    proxyPopoverAnchor: HTMLButtonElement | null;
    proxyPopoverSeq: number;
    proxyPopoverLoading: boolean;
    cachedProxyStatus: TerminalProxyStatus | null;
    lastAppliedDark: boolean | null;
    sessionCustomNames: Map<string, string>;
    inlineRenameActive: boolean;
    restoringSnapshot: boolean;
    hasAttemptedAutoRestore: boolean;
    hasReceivedAuthoritativeHostsRoster: boolean;
    rosterWaitTimer: number;
}

export interface TerminalActions {
    // Core / index
    setBanner: (message: string, tone?: string, meta?: BannerMeta | null) => void;
    emitBadgeUpdate: () => void;
    requestGuestFrameFocus: () => void;
    uploadImeTrace: (payload: ImeTracePayload) => Promise<boolean>;
    flushImeTrace: (reason?: string, showBanner?: boolean) => Promise<boolean>;
    focusTerminalEntry: (tab: TabEntry | null | undefined) => void;
    syncShortcutTooltips: () => void;
    finishStuckTerminalSelection: () => void;
    applyTerminalFontSize: (rawSize: unknown, opts?: { broadcast?: boolean; announce?: boolean }) => void;
    executeShortcutAction: (
        action: ShortcutActionId | 'switch_tab_n' | 'focus_pane_dir',
        opts?: { sourceSessionId?: string; tabIndex?: number; dir?: PaneFocusDirection }
    ) => void;
    switchToTabByNumber: (tabIndex: number) => void;
    cycleTerminalTab: (delta: -1 | 1) => void;

    // Geometry
    currentPresetDef: () => LayoutPresetDef;
    isMultiPane: () => boolean;
    slotCount: () => number;
    hasCustomWeights: () => boolean;
    loadPersistedLayout: () => void;
    persistLayout: () => void;
    isSessionInGrid: (id: string | null | undefined) => boolean;
    isColumnCollapsed: (col: number) => boolean;
    isRowCollapsed: (row: number) => boolean;
    canCollapseSlot: (slotIdx: number) => boolean;
    isTabDisplayed: (id: string | null | undefined) => boolean;
    displayedSessionIds: () => string[];
    unassignedSessionIds: () => string[];
    estimateCharCell: () => { width: number; height: number };
    estimateSize: (targetSlotIndex?: number) => { cols: number; rows: number };
    isTerminalAtBottom: (term: XtermTerminal | null | undefined, toleranceLines?: number) => boolean;
    isGeometrySuspended: () => boolean;
    captureDisplayedBottomState: (forceFocusedBottom?: boolean) => void;
    pinTabToBottom: (tab: TabEntry | null | undefined) => void;
    syncScrollToBottomButton: (
        tab: TabEntry | null | undefined,
        opts?: { clearNewOutput?: boolean }
    ) => void;
    applyPostGeometryPinAndFit: (forceResize: boolean, forceFocusedBottom?: boolean) => void;
    fitTab: (
        tab: TabEntry | null | undefined,
        sendResize?: boolean,
        forceResize?: boolean,
        opts?: { redraw?: boolean }
    ) => void;
    fitVisibleTabs: (forceResize?: boolean, sendResize?: boolean) => void;
    scheduleFitVisible: () => void;
    getFocusedSessionIdForPreview: () => string | null;
    scrollFocusedToBottomForPreview: () => void;

    // WebSocket & Tab lifecycle
    scheduleOutputSettleSync: () => void;
    flushPendingInput: (tab: TabEntry | null | undefined) => boolean;
    sendWsJson: (tab: TabEntry | null | undefined, payload: TerminalWsOutgoingMessage) => boolean;
    sendTerminalInputChunk: (entry: TabEntry, chunk: string) => void;
    ensureTab: (session: TerminalSession, opts?: { deferConnect?: boolean }) => TabEntry;
    syncTabHostDisconnectNotice: (tab: TabEntry) => void;
    showReconnectBanner: (tab: TabEntry) => void;
    suspendTabWs: (tab: TabEntry) => void;
    syncTabStreams: () => void;
    connectTabWs: (tab: TabEntry) => Promise<void>;
    disposeTab: (id: string) => void;

    // Workspaces (Model A)
    createWorkspaceTab: (initialSessionId?: string | null) => WorkspaceTab;
    workspaceSessionIds: (ws: WorkspaceTab) => string[];
    findWorkspaceBySessionId: (sessionId: string) => WorkspaceTab | null;
    syncActiveWorkspaceFromState: () => WorkspaceTab | null;
    loadWorkspaceIntoState: (ws: WorkspaceTab) => void;
    compactWorkspaceLayout: (ws: WorkspaceTab, preferredFocusSessionId?: string | null) => void;
    activateWorkspace: (workspaceId: string, opts?: { focus?: boolean; forceResize?: boolean }) => void;
    reorderWorkspaces: (sourceWorkspaceId: string, targetWorkspaceId: string, placeAfter: boolean) => void;

    // Grid & Slot operations
    applyGridTrackTemplates: () => void;
    resetWeightsToEqual: () => void;
    ensureGridSkeleton: () => void;
    renderSlotHeaders: () => void;
    reconcileStageLayout: () => void;
    syncActiveFromFocusedSlot: () => void;
    collapseSlot: (slotIdx: number) => void;
    expandSlot: (slotIdx: number, focusTerm?: boolean) => void;
    focusSlot: (slotIdx: number, focusTerm?: boolean) => void;
    assignSessionToSlot: (slotIdx: number, sessionId: string, focusTerm?: boolean) => void;
    swapSlots: (indexA: number, indexB: number) => void;
    setZoomedSlot: (slotIdx: number | null) => void;
    toggleZoomForSlot: (slotIdx: number) => void;
    collapseSplitLayoutToFit: (opts?: {
        preferredFocusSessionId?: string | null;
        fallbackSlotIdx?: number;
        focusTerm?: boolean;
    }) => boolean;
    collapseEmptySlot: (emptySlotIdx: number) => boolean;
    switchLayoutPreset: (nextPreset: LayoutPresetId, opts?: { autoFillBackground?: boolean }) => void;
    commitLayoutAndRefresh: (focusTerm: boolean, forceResize?: boolean) => void;
    focusPaneInDirection: (dir: PaneFocusDirection) => void;
    splitTerminal: (direction: 'right' | 'down') => void;

    // Tabbar & Layout menu
    scrollActiveTabIntoView: () => void;
    selectSession: (id: string | null, focusTerm?: boolean) => void;
    renderEmptyState: () => void;
    renderTabBar: () => void;
    renderInfoBar: () => void;
    buildLayoutMenu: () => void;
    renderLayoutMenuState: () => void;
    openLayoutMenu: () => void;
    closeLayoutMenu: (restoreFocus?: boolean) => void;
    renderNewShellMenu: () => void;
    openNewShellMenu: () => void;
    closeNewShellMenu: (restoreFocus?: boolean) => void;

    // Proxy popover
    openProxyPopover: (sessionId: string, anchor: HTMLButtonElement) => void;
    closeProxyPopover: (restoreFocus?: boolean) => void;

    // Multi-host roster & routing
    getHosts: () => TerminalHostInfo[];
    isMultiHostAvailable: () => boolean;
    getHostById: (hostId: string) => TerminalHostInfo | undefined;
    getHostLabel: (hostId: string) => string;
    getCompactHostLabel: (hostId: string) => string;
    getHostBadgeTitle: (hostId: string) => string;
    shouldShowHostBadge: (hostId?: string | null) => boolean;
    getSelectedTargetHostId: () => string;
    setSelectedTargetHostId: (hostId: string) => void;
    renderHostPickers: () => void;
    ensureHostConnected: (hostId: string) => Promise<{ ok: boolean; error?: string }>;
    setHostsRoster: (hosts: unknown, activeHostId?: unknown, hostsLoaded?: boolean) => void;

    // Quick launch
    onQuickLaunchHostChanged?: () => void;
    isQlModelPickerOpen: () => boolean;
    closeQlModelPicker: (restoreFocus?: boolean) => void;
    isQlRemoteDirPickerOpen: () => boolean;
    closeQlRemoteDirPicker: (restoreFocus?: boolean) => void;
    renderQuickLaunch: () => void;
    resolveToolbarQuickLaunchSlot: () => number | null;
    openQuickLaunch: (
        targetSlotIndex?: number | null,
        triggerEl?: HTMLElement | null,
        opts?: { newWorkspace?: boolean }
    ) => void;
    closeQuickLaunch: (restoreFocus?: boolean) => void;

    // Jump palette & Attention toast
    syncAttentionToastPlacement: () => void;
    hideAttentionToast: () => void;
    dismissAttentionToastIfDisplayed: () => void;
    showAttentionToast: (session: TerminalSession, kind: 'blocked' | 'done') => void;
    acknowledgeSession: (sessionId: string) => void;
    jumpToSession: (sessionId: string) => void;
    setJumpActiveIndex: (nextIndex: number, scroll?: boolean) => void;
    activateJumpEntry: (entry: JumpPaletteEntry | undefined) => void;
    renderJumpPaletteList: (resetActive?: boolean) => void;
    openJumpPalette: (triggerEl?: HTMLElement | null) => void;
    closeJumpPalette: (restoreFocus?: boolean) => void;
    toggleJumpPalette: (triggerEl?: HTMLElement | null) => void;

    // Sessions CRUD & Polling
    syncSessionsFromServer: (fromPoll?: boolean) => Promise<void>;
    createShellSession: (
        targetSlotIndex?: number,
        opts?: { newWorkspace?: boolean; hostId?: string }
    ) => Promise<void>;
    attachSession: (
        session: TerminalSessionSummary,
        targetSlotIndex?: number | null,
        opts?: { newWorkspace?: boolean; hostId?: string }
    ) => void;
    closeTopOpenGuestDialog: () => boolean;
    closeTransientOverlay: () => boolean;
    closeFocusedSession: () => boolean;
    closeSession: (id: string) => Promise<void>;
    closeWorkspace: (workspaceId: string) => Promise<void>;
    restartSession: (
        sessionId: string,
        triggerBtn?: HTMLButtonElement | null,
        opts?: { proxyEnabled?: boolean }
    ) => Promise<void>;
    isWindowVisible: () => boolean;
    syncPolling: () => void;
    handleVisibilityChange: () => void;

    // Native Metal terminal bridge
    isNativeTerminalSupported: () => boolean;
    getNativeRendererPreference: () => TerminalRendererPreference;
    isNativeRendererActive: () => boolean;
    getFocusedNativeSlotId: () => string | null;
    isNativeOverlayBlocked: () => boolean;
    setNativeTerminalCapability: (
        supported: boolean,
        incomingPref?: TerminalRendererPreference,
        incomingShowFpsHud?: boolean
    ) => void;
    setNativeRendererPreference: (rawPref: unknown, opts?: { notifyHost?: boolean }) => void;
    reconcileNativeRendererMode: () => void;
    observeNativeSlotBodies: () => void;
    scheduleNativeLayoutSync: (opts?: { immediate?: boolean; force?: boolean }) => void;
    focusNativeSlot: (slotIdx: number) => void;
    sendNativeTerminalAction: (payload: NativeTerminalActionPayload) => boolean;
    detachNativeTerminals: () => void;
    handleNativeTerminalEvent: (rawEvent: unknown) => void;

    // Debug FPS HUD (Web compatibility mode & synced toggle)
    isTerminalFpsHudEnabled: () => boolean;
    setTerminalFpsHudEnabled: (enabled: boolean, opts?: { notifyHost?: boolean }) => void;
    toggleTerminalFpsHud: (opts?: { notifyHost?: boolean }) => void;
    syncWebFpsHud: () => void;
    detachTabWebFpsHud: (sessionId: string) => void;

    // Session & Workspace titles + inline rename
    getSessionCustomName: (tabKey: string) => string | null;
    setSessionCustomName: (tabKey: string, name: string | null) => void;
    migrateSessionCustomName: (oldTabKey: string, newTabKey: string) => void;
    pruneSessionCustomName: (tabKey: string) => void;
    setWorkspaceCustomName: (workspaceId: string, name: string | null) => void;
    computeLiveDuplicateOrdinals: () => Map<string, number>;
    resolveSessionDisplayTitle: (
        tabKey: string,
        duplicateOrdinals?: ReadonlyMap<string, number>
    ) => ResolvedSessionDisplayTitle;
    beginInlineRename: (opts: InlineRenameOptions) => void;
    cancelInlineRename: (restoreFocus?: boolean) => boolean;
    ensureInlineRenameAlive: () => boolean;
    isInlineRenameInside: (container: Node | null | undefined) => boolean;
    getActiveInlineRenameTarget: () => {
        targetSessionId?: string;
        targetWorkspaceId?: string;
        slotIndex?: number;
    } | null;

    // Workspace snapshot persistence & restore
    saveWorkspaceSnapshot: () => void;
    clearWorkspaceSnapshot: () => void;
    loadWorkspaceSnapshot: () => PersistedWorkspaceSnapshot | null;
    hasRestorableSnapshot: () => boolean;
    countRestorableSnapshotSessions: () => number;
    maybeAutoRestoreWorkspaceSnapshot: () => void;
    restoreWorkspaceSnapshot: (opts?: { auto?: boolean }) => Promise<void>;
}

export interface TerminalContext {
    dom: TerminalDom;
    state: TerminalState;
    actions: TerminalActions;
}
