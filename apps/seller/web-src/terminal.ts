import type {
    ApiCallFn,
    NotifyFn,
    TerminalCallbacks,
    TerminalSessionSummary,
    XtermFitAddon,
    XtermTerminal,
} from './types';

interface SellerTerminalApiClient {
    <T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
    delete: <T = unknown>(path: string, signal?: AbortSignal) => Promise<T>;
}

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

interface TerminalBadgePayload {
    count: number;
    unread: boolean;
}

interface TerminalRuntimeCallbacks extends TerminalCallbacks {
    openLauncher?: () => void;
    openEgress?: () => void;
    getCatEgressUrl?: () => string;
}

interface TerminalSession extends TerminalSessionSummary {
    tool_kind?: string;
    model_id?: string | null;
    cross_pool_auto?: boolean;
    pinned_canonical_id?: string | null;
    proxy_tier?: string;
    proxy_region?: string;
    unread_since?: string | number | null;
}

interface TerminalProxyStatus {
    available?: boolean;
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
    connecting: boolean;
    hasConnectedOnce: boolean;
    suspended: boolean;
    disconnected: boolean;
    reconnectTimer: number;
    stableOpenTimer: number;
    reconnectAttempts: number;
    pendingInput: string[];
    pendingInputBytes: number;
    pendingInputOverflow: boolean;
    lastCols: number;
    lastRows: number;
    outputBytes: number;
    exitNoticeShown: boolean;
    unread: boolean;
    disposed: boolean;
}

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

function initTerminal(): void {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const root = byId('terminal-workspace');
    if (!root) return;

    const tabBarEl = byId('term-tabbar');
    const tabListEl = byId('term-tab-list');
    const newShellBtn = byId<HTMLButtonElement>('term-new-shell');
    const infoBarEl = byId('term-infobar');
    const infoCwdEl = byId('term-info-cwd');
    const infoProxyBadgeEl = byId('term-info-proxy-badge');
    const restartBtn = byId<HTMLButtonElement>('term-action-restart');
    const clearBtn = byId<HTMLButtonElement>('term-action-clear');
    const closeBtn = byId<HTMLButtonElement>('term-action-close');
    const rawStageEl = byId('term-stage');
    const emptyEl = byId('term-empty');
    const emptyNewShellBtn = byId<HTMLButtonElement>('term-empty-new-shell');
    const emptyLauncherBtn = byId<HTMLButtonElement>('term-empty-open-launcher');
    const statusBannerEl = byId('term-status-banner');

    if (!rawStageEl) return;
    const stageEl: HTMLElement = rawStageEl;

    const STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
    const TERM_FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, Monaco, "PingFang SC", monospace';
    const TERM_FONT_SIZE = 13;
    const TERM_LINE_HEIGHT = 1.28;
    const TERM_PANE_PAD_X = 32;
    const TERM_PANE_PAD_Y = 20;
    const TERM_CHROME_HEIGHT = 64;

    let api: SellerTerminalApiClient | null = null;
    let notify: NotifyFn = () => {};
    let callbacks: TerminalRuntimeCallbacks = {};
    let isPageVisible = false;
    let activeSessionId: string | null = null;
    let sessionsOrder: string[] = [];
    const tabs = new Map<string, TabEntry>();
    let sessionListSeq = 0;
    let creatingShell = false;
    let remoteMode = false;
    let resizeDebounceTimer = 0;
    let pollTimer = 0;
    let bannerTimer = 0;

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

    function emitBadgeUpdate(): void {
        const count = sessionsOrder.length;
        let unread = false;
        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
            if (tab?.unread) {
                unread = true;
                break;
            }
        }
        window.modelcatNavigation?.setTerminalBadge?.({ count, unread });
        callbacks.onBadgeChange?.({ count, unread });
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

    function readEmbeddedProxyPref(): boolean {
        try {
            const raw = (localStorage.getItem(STORAGE_EMBEDDED_PROXY_KEY) || '').trim().toLowerCase();
            if (raw === 'false' || raw === '0') return false;
            return true;
        } catch {
            return true;
        }
    }

    function isProxyUnavailableError(err: unknown): boolean {
        const info = asApiError(err);
        return info.code === 'proxy_unavailable' || Boolean(info.egress_reason);
    }

    function estimateCharCell(): { width: number; height: number } {
        const fallback = { width: 7.8, height: Math.ceil(TERM_FONT_SIZE * TERM_LINE_HEIGHT) };
        try {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            if (!ctx) return fallback;
            ctx.font = `${TERM_FONT_SIZE}px ${TERM_FONT_FAMILY}`;
            const measured = ctx.measureText('MMMMMMMMMM').width / 10;
            const width = measured > 4 && measured < 20 ? measured : fallback.width;
            return { width, height: fallback.height };
        } catch {
            return fallback;
        }
    }

    function estimateSize(): { cols: number; rows: number } {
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

        let stageW = stageEl.clientWidth;
        let stageH = stageEl.clientHeight;
        if (stageW < 40 || stageH < 40) {
            const mainEl = root?.closest<HTMLElement>('.workspace-main') || null;
            const mainWidth = mainEl?.clientWidth || window.innerWidth || 1000;
            stageW = Math.max(320, mainWidth);
            stageH = Math.max(240, (window.innerHeight || 720) - TERM_CHROME_HEIGHT);
        }

        const innerW = Math.max(160, stageW - TERM_PANE_PAD_X);
        const innerH = Math.max(120, stageH - TERM_PANE_PAD_Y);
        const cell = estimateCharCell();
        const cols = Math.max(40, Math.min(300, Math.floor(innerW / cell.width)));
        const rows = Math.max(12, Math.min(120, Math.floor(innerH / cell.height)));
        return { cols, rows };
    }

    function fitTab(tab: TabEntry | null | undefined, sendResize = true, forceResize = false): void {
        if (!tab || tab.disposed || !tab.fitAddon || !tab.term || !tab.paneEl || !tab.paneInnerEl) return;
        if (!isPageVisible || tab.id !== activeSessionId) return;
        if (tab.paneEl.offsetWidth < 40 || tab.paneEl.offsetHeight < 40) return;
        try {
            const proposed = tab.fitAddon.proposeDimensions();
            if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
            let cols = Math.max(2, Math.floor(proposed.cols));
            const rows = Math.max(1, Math.floor(proposed.rows));

            const innerRect = tab.paneInnerEl.getBoundingClientRect();
            const screenEl = tab.paneInnerEl.querySelector<HTMLElement>('.xterm-screen');
            // Reserve 4px inside .term-pane-inner so xterm DOM renderer's subpixel
            // letter-spacing drift at wide widths never clips the rightmost glyph.
            const rightSafetyPx = 4;
            if (screenEl && innerRect.width > rightSafetyPx && tab.term.cols > 0) {
                const currentScreenWidth = screenEl.getBoundingClientRect().width;
                if (currentScreenWidth > 0) {
                    const exactCellWidth = currentScreenWidth / tab.term.cols;
                    const maxFitCols = Math.max(2, Math.floor((innerRect.width - rightSafetyPx) / exactCellWidth));
                    if (cols > maxFitCols) cols = maxFitCols;
                }
            }

            if (tab.term.cols !== cols || tab.term.rows !== rows) {
                tab.term.resize(cols, rows);
            }

            if (screenEl && innerRect.width > rightSafetyPx) {
                for (let guard = 0; guard < 4 && cols > 2; guard++) {
                    const screenRect = screenEl.getBoundingClientRect();
                    if (screenRect.width <= 0 || screenRect.right <= innerRect.right - rightSafetyPx) {
                        break;
                    }
                    cols -= 1;
                    tab.term.resize(cols, rows);
                }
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

    function scheduleFitActive(): void {
        window.clearTimeout(resizeDebounceTimer);
        resizeDebounceTimer = window.setTimeout(() => {
            const tab = activeSessionId ? tabs.get(activeSessionId) : null;
            if (tab) fitTab(tab, true);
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

    function ensureTab(session: TerminalSession): TabEntry {
        const existing = tabs.get(session.id);
        if (existing) {
            existing.session = { ...existing.session, ...session };
            if (session.unread_since && (!isPageVisible || activeSessionId !== session.id)) {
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
        stageEl.append(paneEl);

        const TerminalCtor = window.Terminal;
        const FitAddonCtor = window.FitAddon?.FitAddon;
        const WebLinksCtor = window.WebLinksAddon?.WebLinksAddon;

        const term: XtermTerminal | null = TerminalCtor
            ? new TerminalCtor({
                fontFamily: TERM_FONT_FAMILY,
                fontSize: TERM_FONT_SIZE,
                lineHeight: TERM_LINE_HEIGHT,
                cursorBlink: true,
                scrollback: 5000,
                macOptionIsMeta: false,
                theme: xtermTheme(),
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
                    if (/^https?:\/\//i.test(uri)) {
                        window.open(uri, '_blank', 'noopener,noreferrer');
                    }
                });
                term.loadAddon(linksAddon);
            }
            term.open(paneInnerEl);

            // Smooth macOS Cmd+C / Cmd+V / Cmd+K handling while preserving Chinese IME.
            term.attachCustomKeyEventHandler?.(ev => {
                if (ev.type !== 'keydown') return true;
                const key = ev.key.toLowerCase();
                if (ev.metaKey && !ev.ctrlKey && !ev.altKey) {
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
                    if (key === 'k') {
                        term.clear();
                        return false;
                    }
                }
                return true;
            });
        }

        const entry: TabEntry = {
            id: session.id,
            session: { ...session },
            paneEl,
            paneInnerEl,
            term,
            fitAddon,
            ws: null,
            connecting: false,
            hasConnectedOnce: false,
            suspended: false,
            disconnected: false,
            reconnectTimer: 0,
            stableOpenTimer: 0,
            reconnectAttempts: 0,
            pendingInput: [],
            pendingInputBytes: 0,
            pendingInputOverflow: false,
            lastCols: 0,
            lastRows: 0,
            outputBytes: 0,
            exitNoticeShown: false,
            unread: Boolean(session.unread_since) && (!isPageVisible || activeSessionId !== session.id),
            disposed: false,
        };

        if (term) {
            paneEl.addEventListener('pointerdown', ev => {
                if (
                    ev.target instanceof Element &&
                    ev.target.closest('button, a, input, select, textarea, [role="button"]')
                ) {
                    return;
                }
                if (!document.hasFocus()) {
                    window.focus();
                }
                entry.term?.focus();
            });

            term.onData(data => {
                const chunk = String(data || '');
                if (!chunk) return;
                if (flushPendingInput(entry) && sendWsJson(entry, { type: 'input', data: chunk })) return;
                if (entry.session.status !== 'running' || entry.disposed) return;
                if (entry.pendingInputOverflow) return;
                const byteLen = utf8ByteLength(chunk);
                if (entry.pendingInput.length < 64 && entry.pendingInputBytes + byteLen <= 16384) {
                    entry.pendingInput.push(chunk);
                    entry.pendingInputBytes += byteLen;
                } else {
                    // Fail safely: drop buffered input rather than replaying a partial paste + Enter.
                    entry.pendingInput.length = 0;
                    entry.pendingInputBytes = 0;
                    entry.pendingInputOverflow = true;
                    setBanner('终端连接中，超长输入未发送，请待连接恢复后重试', 'error');
                }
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
            tab.session.status === 'running' &&
            isPageVisible &&
            isWindowVisible() &&
            activeSessionId === tab.id
        );
    }

    function showReconnectBanner(tab: TabEntry): void {
        if (!statusBannerEl || activeSessionId !== tab.id || !isPageVisible) return;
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

    async function connectTabWs(tab: TabEntry): Promise<void> {
        if (!api || tab.disposed || tab.connecting || !shouldStreamTab(tab)) return;
        if (tab.ws && (tab.ws.readyState === WebSocket.OPEN || tab.ws.readyState === WebSocket.CONNECTING)) {
            return;
        }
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

            ws.addEventListener('open', () => {
                if (tab.disposed || !shouldStreamTab(tab) || tab.ws !== ws) {
                    ws.close();
                    return;
                }
                if (tab.hasConnectedOnce && tab.term) {
                    // Clear before server replays 128 KiB scrollback on reconnect.
                    tab.term.reset();
                    tab.outputBytes = 0;
                    tab.exitNoticeShown = false;
                }
                tab.hasConnectedOnce = true;
                tab.disconnected = false;
                tab.pendingInputOverflow = false;
                if (!remoteMode && activeSessionId === tab.id && statusBannerEl?.dataset.tone === 'error') {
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
                if (isPageVisible && activeSessionId === tab.id) {
                    fitTab(tab, true, true);
                }
            });

            ws.addEventListener('message', (event: MessageEvent) => {
                if (tab.disposed || tab.ws !== ws) return;
                if (event.data instanceof ArrayBuffer) {
                    const bytes = new Uint8Array(event.data);
                    if (bytes.length > 0) {
                        tab.outputBytes += bytes.length;
                        if (isPageVisible && isWindowVisible() && activeSessionId === tab.id) {
                            tab.term?.write(bytes);
                        } else {
                            if (!tab.unread) {
                                tab.unread = true;
                                renderTabBar();
                                emitBadgeUpdate();
                            }
                            suspendTabWs(tab);
                        }
                    }
                    return;
                }
                if (typeof event.data === 'string') {
                    let msg: TerminalWsIncomingMessage | null = null;
                    try { msg = JSON.parse(event.data) as TerminalWsIncomingMessage; } catch { return; }
                    if (msg?.type === 'reset') {
                        tab.outputBytes = 0;
                        tab.exitNoticeShown = false;
                        tab.term?.reset();
                    } else if (msg?.type === 'ready' && msg.session) {
                        tab.session = { ...tab.session, ...msg.session };
                        renderTabBar();
                        if (activeSessionId === tab.id) {
                            renderInfoBar();
                            if (isPageVisible) {
                                fitTab(tab, true, true);
                                requestAnimationFrame(() => fitTab(tab, true));
                            }
                        }
                    } else if (msg?.type === 'exit') {
                        tab.session.status = 'exited';
                        tab.session.exit_code = msg.code ?? null;
                        writeExitNotice(tab, msg.code ?? null);
                        renderTabBar();
                        if (activeSessionId === tab.id) renderInfoBar();
                    } else if (msg?.type === 'error' && msg.message) {
                        if (tab.disposed || activeSessionId !== tab.id) return;
                        const text = String(msg.message).trim();
                        if (!text) return;
                        if (tab.session.status === 'exited' && text === '终端会话已关闭') return;
                        setBanner(text, 'error');
                    }
                }
            });

            ws.addEventListener('close', () => {
                window.clearTimeout(tab.stableOpenTimer);
                tab.stableOpenTimer = 0;
                if (tab.ws === ws) tab.ws = null;
                if (tab.disposed || tab.suspended) return;
                scheduleReconnect(tab);
            });
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            if (!tab.disposed && !tab.suspended && errInfo.status !== 404 && errInfo.status !== 403) {
                if (!remoteMode && activeSessionId === tab.id) {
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
        window.clearTimeout(tab.reconnectTimer);
        window.clearTimeout(tab.stableOpenTimer);
        if (tab.ws) {
            try { tab.ws.close(); } catch { /* ignore */ }
            tab.ws = null;
        }
        try { tab.term?.dispose(); } catch { /* ignore */ }
        tab.paneEl?.remove();
        tabs.delete(id);
    }

    function scrollActiveTabIntoView(): void {
        if (!activeSessionId || !tabListEl || !isPageVisible) return;
        const activeTabEl = tabListEl.querySelector<HTMLElement>(`.term-tab[data-session-id="${CSS.escape(activeSessionId)}"]`);
        activeTabEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    }

    function selectSession(id: string | null, focusTerm = true): void {
        if (!id || !tabs.has(id)) {
            activeSessionId = sessionsOrder[0] || null;
        } else {
            activeSessionId = id;
        }

        for (const [sid, tab] of tabs.entries()) {
            const isActive = sid === activeSessionId;
            tab.paneEl.hidden = !isActive;
            if (isActive && isPageVisible && tab.unread) {
                tab.unread = false;
            }
        }

        renderTabBar();
        renderInfoBar();
        renderEmptyState();
        scrollActiveTabIntoView();
        emitBadgeUpdate();

        const active = activeSessionId ? tabs.get(activeSessionId) : null;
        syncTabStreams();
        if (active) {
            if (active.disconnected && isPageVisible) {
                showReconnectBanner(active);
            } else if (!active.disconnected && !remoteMode && statusBannerEl?.dataset.tone === 'error') {
                setBanner('');
            }
            if (isPageVisible) {
                requestAnimationFrame(() => {
                    scrollActiveTabIntoView();
                    fitTab(active, true);
                    if (focusTerm) active.term?.focus();
                    requestAnimationFrame(() => fitTab(active, true));
                });
            }
        } else if (!remoteMode && statusBannerEl?.dataset.tone === 'error') {
            setBanner('');
        }
    }

    function renderEmptyState(): void {
        const hasSessions = sessionsOrder.length > 0;
        if (tabBarEl) tabBarEl.hidden = !hasSessions;
        if (emptyEl) emptyEl.hidden = hasSessions;
        if (infoBarEl) infoBarEl.hidden = !hasSessions;
        stageEl.hidden = !hasSessions;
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

        let prevNode: HTMLElement | null = null;
        for (const id of sessionsOrder) {
            const tab = tabs.get(id);
            if (!tab) continue;
            const s = tab.session;
            const isActive = id === activeSessionId;
            const isExited = s.status === 'exited';
            const dirName = pathBasename(s.cwd);
            const toolName = toolBadgeText(s.tool_kind);
            const titleKey = dirName ? `${toolName}\u0000${dirName}` : toolName;
            const tooltip = `${s.title || toolName}\n${s.cwd || ''}`;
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

                mainBtn.append(dot, titleSpan);
                mainBtn.addEventListener('click', () => {
                    selectSession(id, true);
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
            item.dataset.status = statusAttr;
            const mainBtn = item.querySelector<HTMLButtonElement>('.term-tab-main');
            const titleSpan = item.querySelector<HTMLSpanElement>('.term-tab-title');
            const closeTabBtn = item.querySelector<HTMLButtonElement>('.term-tab-close');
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
        const tab = activeSessionId ? tabs.get(activeSessionId) : null;
        if (!tab) return;
        const s = tab.session;

        if (infoCwdEl) {
            infoCwdEl.textContent = s.cwd || '—';
            infoCwdEl.title = s.cwd || '';
        }
        if (infoProxyBadgeEl) {
            if (s.proxy_enabled) {
                const tier = String(s.proxy_tier || '').toLowerCase();
                const region = s.proxy_region ? ` ${String(s.proxy_region).toUpperCase()}` : '';
                const tierLabel = tier === 'dedicated' ? '独享' : (tier === 'shared' ? '共享' : '');
                infoProxyBadgeEl.textContent = `固定出口${region}${tierLabel ? ' ' + tierLabel : ''}`;
                infoProxyBadgeEl.dataset.mode = 'proxy';
                infoProxyBadgeEl.title = tier === 'dedicated'
                    ? '终端代理已开启，AI 与研发白名单域名走独享专属固定出口，其余流量本机直连'
                    : (tier === 'shared'
                        ? '终端代理已开启，AI 与研发白名单域名走共享固定出口，其余流量本机直连'
                        : '终端代理已开启，AI 与研发白名单域名走固定出口，其余流量本机直连');
            } else {
                infoProxyBadgeEl.textContent = '终端直连';
                infoProxyBadgeEl.dataset.mode = 'direct';
                infoProxyBadgeEl.title = '仅 AI 模型请求经 ModelCat 走固定出口，其他命令直连本机网络';
            }
        }
    }

    async function syncSessionsFromServer(): Promise<void> {
        if (!api || remoteMode) return;
        const seq = ++sessionListSeq;
        try {
            const data = await api<TerminalSessionsListResponse>('/api/terminal/sessions');
            if (seq !== sessionListSeq) return;
            const list = Array.isArray(data?.sessions) ? data.sessions : [];
            const seen = new Set<string>();
            const nextOrder: string[] = [];
            for (const s of list) {
                if (!s?.id) continue;
                seen.add(s.id);
                nextOrder.push(s.id);
                ensureTab(s);
            }
            for (const id of [...tabs.keys()]) {
                if (!seen.has(id)) {
                    disposeTab(id);
                }
            }
            sessionsOrder = nextOrder;
            if (!activeSessionId || !tabs.has(activeSessionId)) {
                activeSessionId = sessionsOrder[0] || null;
            }
            selectSession(activeSessionId, false);
        } catch {
            // Silently ignore transient polling errors
        }
    }

    async function createShellSession(): Promise<void> {
        if (!api || creatingShell || remoteMode) return;
        creatingShell = true;
        if (newShellBtn) newShellBtn.disabled = true;
        if (emptyNewShellBtn) emptyNewShellBtn.disabled = true;
        setBanner('');
        try {
            const activeTab = activeSessionId ? tabs.get(activeSessionId) : null;
            const preferredCwd = activeTab?.session?.cwd || null;
            const initialSize = estimateSize();
            let useProxy = false;
            if (readEmbeddedProxyPref()) {
                try {
                    const proxyStatus = await api<TerminalProxyStatus>('/api/terminal/proxy-status');
                    useProxy = Boolean(proxyStatus?.available);
                } catch {
                    useProxy = false;
                }
            }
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
            attachSession(session);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = errorMessage(err);
            setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            notify(msg);
        } finally {
            creatingShell = false;
            if (newShellBtn) newShellBtn.disabled = false;
            if (emptyNewShellBtn) emptyNewShellBtn.disabled = false;
        }
    }

    function attachSession(session: TerminalSessionSummary): void {
        if (!session?.id) return;
        sessionListSeq++;
        const termSession = session as TerminalSession;
        if (!sessionsOrder.includes(termSession.id)) {
            sessionsOrder.push(termSession.id);
        }
        const tab = ensureTab(termSession);
        tab.unread = false;
        tab.disconnected = false;
        tab.reconnectAttempts = 0;
        if (!remoteMode && statusBannerEl?.dataset.tone === 'error') {
            setBanner('');
        }
        selectSession(termSession.id, true);
    }

    async function closeSession(id: string): Promise<void> {
        if (!api || !id) return;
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
                return;
            }
        }
        sessionListSeq++;
        disposeTab(id);
        sessionsOrder = sessionsOrder.filter(sid => sid !== id);
        if (activeSessionId === id) {
            const fallback = sessionsOrder[Math.max(0, idx - 1)] || sessionsOrder[0] || null;
            activeSessionId = fallback;
        }
        selectSession(activeSessionId, isPageVisible);
    }

    async function restartActiveSession(): Promise<void> {
        if (!api || !activeSessionId) return;
        const tab = tabs.get(activeSessionId);
        if (!tab) return;
        sessionListSeq++;
        const s = tab.session;
        const oldId = tab.id;
        if (restartBtn) restartBtn.disabled = true;
        setBanner('');
        try {
            const fallbackSize = estimateSize();
            const created = await api<TerminalSession>('/api/terminal/sessions', {
                tool: s.tool_kind,
                cwd: s.cwd,
                model_id: s.model_id || null,
                cross_pool_auto: Boolean(s.cross_pool_auto),
                pinned_canonical_id: s.pinned_canonical_id || null,
                proxy_enabled: Boolean(s.proxy_enabled),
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
            selectSession(created.id, true);
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            const msg = '重启失败：' + errorMessage(err);
            setBanner(msg, 'error', { code: errInfo.code, egress_reason: errInfo.egress_reason });
            notify(msg);
        } finally {
            if (restartBtn) restartBtn.disabled = false;
        }
    }

    // ResizeObserver for responsive xterm.js canvas sizing
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
            if (isPageVisible) scheduleFitActive();
        });
        ro.observe(stageEl);
    }
    window.addEventListener('resize', () => {
        if (isPageVisible) scheduleFitActive();
    });
    const fitActiveAfterFonts = (): void => {
        if (!isPageVisible || !activeSessionId) return;
        const active = tabs.get(activeSessionId);
        if (active) {
            requestAnimationFrame(() => fitTab(active, true));
        }
    };
    if (document.fonts) {
        void document.fonts.ready.then(fitActiveAfterFonts);
        document.fonts.addEventListener?.('loadingdone', fitActiveAfterFonts);
    }

    newShellBtn?.addEventListener('click', () => void createShellSession());
    emptyNewShellBtn?.addEventListener('click', () => void createShellSession());
    emptyLauncherBtn?.addEventListener('click', () => callbacks.openLauncher?.());
    restartBtn?.addEventListener('click', () => void restartActiveSession());
    clearBtn?.addEventListener('click', () => {
        const tab = activeSessionId ? tabs.get(activeSessionId) : null;
        tab?.term?.clear();
        tab?.term?.focus();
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
    }

    function shouldPollBackgroundSessions(): boolean {
        return Boolean(api) && sessionsOrder.length > 0 && !isPageVisible && isWindowVisible();
    }

    function syncPolling(): void {
        if (!shouldPollBackgroundSessions()) {
            stopPolling();
            return;
        }
        if (!pollTimer) {
            pollTimer = window.setInterval(() => {
                if (!shouldPollBackgroundSessions()) {
                    stopPolling();
                    return;
                }
                void syncSessionsFromServer();
            }, 12000);
        }
    }

    function handleVisibilityChange(): void {
        syncPolling();
        syncTabStreams();
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('modelcat-visibility', handleVisibilityChange);

    function syncRemoteUi(): void {
        if (newShellBtn) newShellBtn.disabled = remoteMode || creatingShell;
        if (emptyNewShellBtn) emptyNewShellBtn.disabled = remoteMode || creatingShell;
        if (remoteMode) {
            setBanner('内置终端仅在本机可用；远程工作区请从启动器复制命令在本机运行。', 'error');
        } else if (statusBannerEl?.textContent?.includes('内置终端仅在本机可用')) {
            setBanner('');
        }
    }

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
            const next = Boolean(isRemote);
            if (next === remoteMode) return;
            remoteMode = next;
            syncRemoteUi();
            syncTabStreams();
        },
        attachSession,
        estimateSize,
        applyTheme: applyThemeToAll,
        sync: syncSessionsFromServer,
        onShow(): void {
            isPageVisible = true;
            syncPolling();
            syncRemoteUi();
            if (remoteMode) return;
            syncTabStreams();
            const currentTab = activeSessionId ? tabs.get(activeSessionId) : null;
            if (currentTab) {
                if (!currentTab.disconnected && statusBannerEl?.dataset.tone === 'error') {
                    setBanner('');
                }
                requestAnimationFrame(() => {
                    fitTab(currentTab, true, true);
                    requestAnimationFrame(() => fitTab(currentTab, true));
                });
            }
            void syncSessionsFromServer().then(() => {
                if (activeSessionId) selectSession(activeSessionId, true);
            });
        },
        onHide(): void {
            isPageVisible = false;
            const activeTab = activeSessionId ? tabs.get(activeSessionId) : null;
            const activeEl = document.activeElement;
            if (activeEl instanceof HTMLElement && root.contains(activeEl)) {
                activeTab?.term?.blur?.();
                if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
                    document.activeElement.blur();
                }
            } else {
                activeTab?.term?.blur?.();
            }
            syncPolling();
            syncTabStreams();
        },
    };
}

initTerminal();
