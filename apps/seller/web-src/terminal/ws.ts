import type { TerminalAgentState, XtermFitAddon, XtermTerminal } from '../types';
import {
    matchPaneDirectionShortcut,
    matchShortcutAction,
    matchTabNumberShortcut,
} from '../shortcuts';
import { registerOsc52ClipboardHandler, writeTerminalClipboard } from './clipboard';
import { attachTerminalImeController } from './ime';
import { attachMouseTrackingLinkHandler, openTerminalExternalUrl } from './links';
import { createTerminalFileLinkProvider, stripAnsiForPathScan } from './preview/index';
import { activateTerminalUnicodeProvider } from './unicode';
import {
    TERM_FONT_FAMILY,
    TERM_LINE_HEIGHT,
    WS_CONNECT_TIMEOUT_MS,
    type TabEntry,
    type TerminalContext,
    type TerminalSession,
    type TerminalTicketResponse,
    type TerminalWsIncomingMessage,
    type TerminalWsOutgoingMessage,
} from './types';
import {
    asApiError,
    effectiveAgentState,
    errorMessage,
    isTerminalProtocolReport,
    utf8ByteLength,
    wsUrlForSession,
    xtermTheme,
} from './utils';

const GATEKEEPER_HINT_ANSI =
    '\r\n\x1b[33m提示：进程可能被 macOS 安全机制（Gatekeeper）拦截。若系统弹窗提示「无法验证开发者」，请前往「系统设置 → 隐私与安全性」点击「仍要打开」，或在系统终端先运行一次确认放行后再重试。\x1b[0m\r\n';

const KITTY_KEYBOARD_ENABLE_RE = /\x1b\[(?:>[1-9]\d*u|\?u|>4;[12]m)/;

export function registerWsController(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function scheduleOutputSettleSync(): void {
        if (!state.api || state.remoteMode) return;
        window.clearTimeout(state.settleBlockedSyncTimer);
        state.settleBlockedSyncTimer = window.setTimeout(() => {
            state.settleBlockedSyncTimer = 0;
            void actions.syncSessionsFromServer(true);
        }, 420);
        window.clearTimeout(state.settleDoneSyncTimer);
        state.settleDoneSyncTimer = window.setTimeout(() => {
            state.settleDoneSyncTimer = 0;
            void actions.syncSessionsFromServer(true);
        }, 1900);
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

    function sendTerminalInputChunk(entry: TabEntry, chunk: string): void {
        if (!chunk || entry.disposed) return;
        if (!isTerminalProtocolReport(chunk)) {
            const curState = effectiveAgentState(entry.session);
            if (curState === 'done') {
                actions.acknowledgeSession(entry.id);
            } else if (curState === 'blocked') {
                const nextLocal: TerminalAgentState = (chunk.includes('\r') || chunk.includes('\n'))
                    ? 'working'
                    : 'idle';
                entry.session.agent_state = nextLocal;
                state.prevAgentStates.set(entry.id, nextLocal);
                if (state.attentionToastSessionId === entry.id) {
                    actions.hideAttentionToast();
                }
                actions.renderSlotHeaders();
                actions.renderTabBar();
                actions.renderInfoBar();
                actions.emitBadgeUpdate();
            }
        }
        if (flushPendingInput(entry) && sendWsJson(entry, { type: 'input', data: chunk })) return;
        if (entry.session.status !== 'running' || entry.disposed) return;
        if (entry.pendingInputOverflow) return;
        const byteLen = utf8ByteLength(chunk);
        if (entry.pendingInput.length < 64 && entry.pendingInputBytes + byteLen <= 16384) {
            entry.pendingInput.push(chunk);
            entry.pendingInputBytes += byteLen;
            if (!state.remoteMode && (state.activeSessionId === entry.id || actions.isTabDisplayed(entry.id))) {
                actions.setBanner('终端连接中…');
            }
        } else {
            // Fail safely: drop buffered input rather than replaying a partial paste + Enter.
            entry.pendingInput.length = 0;
            entry.pendingInputBytes = 0;
            entry.pendingInputOverflow = true;
            actions.setBanner('终端连接中，超长输入未发送，请待连接恢复后重试', 'error');
        }
    }

    function shouldStreamTab(tab: TabEntry | null | undefined): boolean {
        return Boolean(
            tab &&
            !tab.disposed &&
            !state.remoteMode &&
            tab.session.status === 'running' &&
            !actions.isNativeRendererActive()
        );
    }

    function showReconnectBanner(tab: TabEntry): void {
        if (!dom.statusBannerEl || !state.isPageVisible) return;
        if (state.activeSessionId !== tab.id && !actions.isTabDisplayed(tab.id)) return;
        window.clearTimeout(state.bannerTimer);
        dom.statusBannerEl.replaceChildren();
        dom.statusBannerEl.hidden = false;
        dom.statusBannerEl.dataset.tone = 'error';
        dom.statusBannerEl.append(document.createTextNode('终端连接已中断'));
        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'egress-inline-link';
        retryBtn.textContent = '重新连接';
        retryBtn.addEventListener('click', () => {
            if (tab.disposed || tab.session.status !== 'running') return;
            tab.reconnectAttempts = 0;
            tab.disconnected = false;
            tab.suspended = false;
            actions.setBanner('');
            void connectTabWs(tab);
        });
        dom.statusBannerEl.append(' ', retryBtn);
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
        for (const tab of state.tabs.values()) {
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
                    state.previewController?.recordTerminalOutputLine(tab.id, stripped, cwd);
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
                    state.previewController?.recordTerminalOutputLine(tab.id, stripped, tab.session.cwd ?? null);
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
        if (!state.api || tab.disposed || tab.connecting || !shouldStreamTab(tab)) return;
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
            const ticketResp = await state.api<TerminalTicketResponse>(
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
                    !state.remoteMode
                    && state.activeSessionId === tab.id
                    && (dom.statusBannerEl?.dataset.tone === 'error' || dom.statusBannerEl?.textContent === '终端连接中…')
                ) {
                    actions.setBanner('');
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
                if (state.isPageVisible && actions.isTabDisplayed(tab.id)) {
                    actions.fitTab(tab, true, true);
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
                                actions.pinTabToBottom(tab);
                            }
                        });
                        if (!state.isPageVisible || !actions.isWindowVisible() || !actions.isTabDisplayed(tab.id)) {
                            if (!tab.unread) {
                                tab.unread = true;
                                actions.renderTabBar();
                                actions.renderSlotHeaders();
                                actions.emitBadgeUpdate();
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
                        actions.renderTabBar();
                        actions.renderSlotHeaders();
                        if (state.activeSessionId === tab.id) {
                            actions.renderInfoBar();
                        }
                        if (state.isPageVisible && actions.isTabDisplayed(tab.id)) {
                            actions.fitTab(tab, true, true);
                            requestAnimationFrame(() => actions.fitTab(tab, true));
                        }
                    } else if (msg?.type === 'exit') {
                        tab.session.status = 'exited';
                        tab.session.agent_state = 'exited';
                        tab.session.exit_code = msg.code ?? null;
                        state.prevAgentStates.set(tab.id, 'exited');
                        writeExitNotice(tab, msg.code ?? null);
                        actions.renderTabBar();
                        actions.renderSlotHeaders();
                        actions.emitBadgeUpdate();
                        if (state.activeSessionId === tab.id) actions.renderInfoBar();
                        if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
                    } else if (msg?.type === 'error' && msg.message) {
                        if (tab.disposed || (!actions.isTabDisplayed(tab.id) && state.activeSessionId !== tab.id)) return;
                        const text = String(msg.message).trim();
                        if (!text) return;
                        if (tab.session.status === 'exited' && text === '终端会话已关闭') return;
                        actions.setBanner(text, 'error');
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
                if (!state.remoteMode && (state.activeSessionId === tab.id || actions.isTabDisplayed(tab.id))) {
                    actions.setBanner('终端连接失败，正在重试：' + errorMessage(err), 'error');
                }
                scheduleReconnect(tab);
            }
        } finally {
            tab.connecting = false;
        }
    }

    function ensureTab(session: TerminalSession): TabEntry {
        const existing = state.tabs.get(session.id);
        if (existing) {
            existing.session = { ...existing.session, ...session };
            if (typeof session.kitty_keyboard_active === 'boolean') {
                existing.kittyKeyboardActive = session.kitty_keyboard_active;
            }
            if (session.unread_since && (!state.isPageVisible || !actions.isTabDisplayed(session.id))) {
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
        dom.parkingEl.append(paneEl);

        const TerminalCtor = window.Terminal;
        const FitAddonCtor = window.FitAddon?.FitAddon;
        const WebLinksCtor = window.WebLinksAddon?.WebLinksAddon;

        const term: XtermTerminal | null = TerminalCtor
            ? new TerminalCtor({
                allowProposedApi: true,
                fontFamily: TERM_FONT_FAMILY,
                fontSize: state.currentTermFontSize,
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
            activateTerminalUnicodeProvider(term);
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
            savedScrollTop: null,
            outputBytes: 0,
            outputDecoder: new TextDecoder('utf-8', { fatal: false }),
            outputLineBuf: '',
            outputLineFlushTimer: 0,
            exitNoticeShown: false,
            unread: Boolean(session.unread_since) && (!state.isPageVisible || !actions.isTabDisplayed(session.id)),
            disposed: false,
        };

        if (term) {
            const tabListenersAbort = new AbortController();
            const tabSignal = tabListenersAbort.signal;
            const osc52Disposable = registerOsc52ClipboardHandler(
                term,
                () => !entry.disposed && state.isPageVisible && actions.isWindowVisible() && actions.isTabDisplayed(entry.id)
            );
            entry.cleanupListeners = () => {
                tabListenersAbort.abort();
                try { osc52Disposable?.dispose(); } catch { /* ignore */ }
            };

            // Smooth Shift+Enter, Cmd+C / Cmd+V / Cmd+W / Cmd+1..9, and customizable shortcuts while preserving IME & Ctrl+key codes.
            term.attachCustomKeyEventHandler?.(ev => {
                if (
                    ev.type === 'keydown'
                    && ev.metaKey
                    && ev.altKey
                    && ev.shiftKey
                    && !ev.ctrlKey
                    && ev.code === 'KeyI'
                ) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        void actions.flushImeTrace('shortcut', true);
                    }
                    return false;
                }
                if (ev.type === 'keydown' || ev.type === 'keypress') {
                    if (entry.imeController && !entry.imeController.handleCustomKeyEvent(ev)) {
                        return false;
                    }
                }
                if (ev.type !== 'keydown') return true;
                const key = ev.key.toLowerCase();

                // Match Cmd+W via physical code or key BEFORE the IME composing/229 bailout:
                // on macOS, Command+W is never text composition input, and Chinese IMEs can
                // report keyCode=229 or non-ASCII ev.key while Cmd is held.
                if (
                    ev.metaKey
                    && !ev.ctrlKey
                    && !ev.altKey
                    && !ev.shiftKey
                    && (ev.code === 'KeyW' || key === 'w')
                ) {
                    if (ev.repeat) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        return false;
                    }
                    if (
                        actions.closeTopOpenGuestDialog()
                        || actions.closeTransientOverlay()
                        || actions.closeFocusedSession()
                    ) {
                        ev.preventDefault();
                        ev.stopPropagation();
                    }
                    return false;
                }

                if (ev.isComposing || ev.keyCode === 229) return true;

                if (ev.key === 'Enter' && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const useCsiU = entry.session.tool_kind !== 'shell' || entry.kittyKeyboardActive;
                    sendTerminalInputChunk(entry, useCsiU ? '\x1b[13;2u' : '\x1b\r');
                    return false;
                }

                if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
                    if (key === 'c' && term.hasSelection()) {
                        const sel = term.getSelection();
                        if (sel) {
                            writeTerminalClipboard(sel);
                        }
                        return false;
                    }
                    if (key === 'v') {
                        // Let browser perform native paste into xterm textarea (no double-paste).
                        return false;
                    }
                }

                if (state.previewController?.isLightboxOpen()) {
                    const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
                    if (
                        matchedAction === 'zoom_in'
                        || matchedAction === 'zoom_out'
                        || matchedAction === 'zoom_reset'
                    ) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        if (!ev.repeat) {
                            state.previewController.zoomLightbox(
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
                        matchPaneDirectionShortcut(ev, state.isMac) !== null
                        || matchTabNumberShortcut(ev, state.isMac) !== null
                        || matchedAction !== null
                    ) {
                        ev.preventDefault();
                        ev.stopPropagation();
                        return false;
                    }
                }

                const paneDir = matchPaneDirectionShortcut(ev, state.isMac);
                if (paneDir !== null) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        actions.focusPaneInDirection(paneDir);
                    }
                    return false;
                }

                const tabNum = matchTabNumberShortcut(ev, state.isMac);
                if (tabNum !== null) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        actions.switchToTabByNumber(tabNum);
                    }
                    return false;
                }

                const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
                if (matchedAction) {
                    if (matchedAction === 'toggle_zoom' && !actions.isMultiPane()) {
                        return true;
                    }
                    if (matchedAction === 'clear_terminal' && (state.quickLaunchOpen || state.jumpPaletteOpen)) {
                        return true;
                    }
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        actions.executeShortcutAction(matchedAction, { sourceSessionId: session.id });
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
                const lockDuringGeometry = actions.isGeometrySuspended() && entry.wasAtBottomBeforeGeometry;
                const lockAfterGeometry = entry.pinBottomUntil > performance.now();
                if (!lockDuringGeometry && !lockAfterGeometry) return;
                const maxScrollTop = viewportEl
                    ? Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight)
                    : 0;
                const driftedViewport = Boolean(viewportEl && maxScrollTop - viewportEl.scrollTop > 2);
                if (!actions.isTerminalAtBottom(term, 1) || driftedViewport) {
                    pinScrolling = true;
                    try {
                        actions.pinTabToBottom(entry);
                    } finally {
                        pinScrolling = false;
                    }
                }
            };

            term.onScroll?.(enforceBottomPinIfNeeded);
            // xterm.js Viewport._handleScroll updates ydisp with suppressScrollEvent:true,
            // bypassing term.onScroll during drawer/splitter resizes; listen directly on .xterm-viewport.
            viewportEl?.addEventListener('scroll', enforceBottomPinIfNeeded, { passive: true, signal: tabSignal });

            attachMouseTrackingLinkHandler({
                term,
                paneInnerEl,
                isMac: state.isMac,
                isDisposed: () => entry.disposed,
                onFocusTerminal: () => actions.focusTerminalEntry(entry),
                onOpenUrl: uri => openTerminalExternalUrl(uri),
                onOpenFile: filePath => {
                    void state.previewController?.openFilePath(filePath, entry.session.cwd ?? null, {
                        sessionId: entry.id,
                        returnTab: 'artifacts',
                        recordArtifact: true,
                    });
                },
                signal: tabSignal,
            });

            paneEl.addEventListener('pointerdown', ev => {
                if (
                    ev.target instanceof Element &&
                    ev.target.closest('button, a, input, select, textarea, [role="button"]')
                ) {
                    return;
                }
                const targetInXterm = ev.target instanceof Element && Boolean(ev.target.closest('.xterm'));
                const slotIdx = state.slotSessionIds.indexOf(entry.id);
                if (slotIdx >= 0 && (slotIdx !== state.focusedSlotIndex || state.activeSessionId !== entry.id)) {
                    actions.focusSlot(slotIdx, false);
                }
                actions.acknowledgeSession(entry.id);
                if (targetInXterm) {
                    // xterm.js handles focus on mousedown naturally; when guest iframe lacks OS focus,
                    // ask the host to focus the iframe and ensure xterm regains focus next frame.
                    if (!document.hasFocus()) {
                        actions.requestGuestFrameFocus();
                        requestAnimationFrame(() => {
                            if (!entry.disposed && state.isPageVisible && state.activeSessionId === entry.id) {
                                entry.term?.focus();
                            }
                        });
                    }
                    return;
                }
                actions.focusTerminalEntry(entry);
            }, { signal: tabSignal });

            term.registerLinkProvider?.(
                createTerminalFileLinkProvider(term, rawPath => {
                    void state.previewController?.openFilePath(rawPath, entry.session.cwd ?? null, {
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
                requestGuestFrameFocus: () => actions.requestGuestFrameFocus(),
                requestNativeImeReset: (stage, reason) => {
                    if (window.parent && window.parent !== window) {
                        window.parent.postMessage({ type: 'reset-ime-context', stage, reason }, '*');
                    }
                },
                uploadImeTrace: payload => {
                    void actions.uploadImeTrace(payload);
                },
            });
        }

        state.tabs.set(session.id, entry);
        if (entry.session.status === 'exited') {
            writeExitNotice(entry, entry.session.exit_code ?? null);
        } else if (shouldStreamTab(entry)) {
            void connectTabWs(entry);
        }
        return entry;
    }

    function disposeTab(id: string): void {
        const tab = state.tabs.get(id);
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
        state.tabs.delete(id);
        state.prevAgentStates.delete(id);
        if (state.attentionToastSessionId === id) {
            actions.hideAttentionToast();
        }
        state.previewController?.onSessionClosed(id);
    }

    actions.scheduleOutputSettleSync = scheduleOutputSettleSync;
    actions.flushPendingInput = flushPendingInput;
    actions.sendWsJson = sendWsJson;
    actions.sendTerminalInputChunk = sendTerminalInputChunk;
    actions.ensureTab = ensureTab;
    actions.showReconnectBanner = showReconnectBanner;
    actions.suspendTabWs = suspendTabWs;
    actions.syncTabStreams = syncTabStreams;
    actions.connectTabWs = connectTabWs;
    actions.disposeTab = disposeTab;
}
