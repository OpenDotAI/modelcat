import type { TerminalAgentState, XtermDisposable, XtermFitAddon, XtermTerminal } from '../types';
import {
    matchPaneDirectionShortcut,
    matchShortcutAction,
    matchTabNumberShortcut,
} from '../shortcuts';
import { registerOsc52ClipboardHandler, writeTerminalClipboard } from './clipboard';
import { apiPathForHost, LOCAL_HOST_ID, normalizeHostId, parseTabKey, wsUrlForHostSession } from './hosts';
import { isToggleFpsHudShortcut } from './fps-hud';
import { attachTerminalImeController } from './ime';
import { attachMouseTrackingLinkHandler, openTerminalExternalUrl } from './links';
import { createTerminalFileLinkProvider, stripAnsiForPathScan } from './preview/index';
import { activateTerminalUnicodeProvider } from './unicode';
import {
    PIN_BOTTOM_WINDOW_MS,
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
    xtermTheme,
} from './utils';

const GATEKEEPER_HINT_ANSI =
    '\r\n\x1b[33m提示：进程可能被 macOS 安全机制（Gatekeeper）拦截。若系统弹窗提示「无法验证开发者」，请前往「系统设置 → 隐私与安全性」点击「仍要打开」，或在系统终端先运行一次确认放行后再重试。\x1b[0m\r\n';

const KITTY_KEYBOARD_ENABLE_RE = /\x1b\[(?:>[1-9]\d*u|\?u|>4;[12]m)/;
const SCROLL_BOTTOM_ICON_SVG =
    '<svg class="term-scroll-bottom-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">' +
    '<path d="M8 3.25v9.5m0 0-3.75-3.75M8 12.75l3.75-3.75"/>' +
    '</svg>';
const REPLAY_READY_FALLBACK_MS = 1500;
const REPLAY_DONE_FALLBACK_MS = 3000;
const REPLAY_DONE_FALLBACK_MAX_MS = 12000;
const MAX_WRITE_BATCH_BYTES = 128 * 1024;
const MAX_INFLIGHT_WRITE_BYTES = 256 * 1024;
const MAX_PENDING_WRITE_BYTES = 8 * 1024 * 1024;
const ARTIFACT_SCAN_WINDOW_MS = 250;
const ARTIFACT_SCAN_FLOOD_BYTES = 64 * 1024;
const SETTLE_SYNC_THROTTLE_MS = 100;

function replayDoneFallbackMs(replayBytes: number): number {
    if (!Number.isFinite(replayBytes) || replayBytes <= 0) return REPLAY_DONE_FALLBACK_MS;
    const scaled = REPLAY_DONE_FALLBACK_MS + Math.ceil(replayBytes / 32768) * 1000;
    return Math.min(REPLAY_DONE_FALLBACK_MAX_MS, scaled);
}

function validSessionDims(cols: unknown, rows: unknown): { cols: number; rows: number } | null {
    const c = typeof cols === 'number' && Number.isFinite(cols) ? Math.floor(cols) : 0;
    const r = typeof rows === 'number' && Number.isFinite(rows) ? Math.floor(rows) : 0;
    if (c >= 20 && c <= 500 && r >= 5 && r <= 200) {
        return { cols: c, rows: r };
    }
    return null;
}

export function registerWsController(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function resolveInitialTerminalDims(session: TerminalSession): { cols: number; rows: number } {
        const fromSession = validSessionDims(session.cols, session.rows);
        if (fromSession) return fromSession;
        const est = actions.estimateSize();
        return {
            cols: Math.max(20, Math.min(500, Math.floor(est.cols || 120))),
            rows: Math.max(5, Math.min(200, Math.floor(est.rows || 36))),
        };
    }

    function alignTermToServerDims(tab: TabEntry, cols: unknown, rows: unknown): void {
        if (!tab.term) return;
        const dims = validSessionDims(cols, rows);
        if (!dims) return;
        if (tab.term.cols !== dims.cols || tab.term.rows !== dims.rows) {
            tab.term.resize(dims.cols, dims.rows);
        }
        // Keep lastCols/lastRows aligned with authoritative server PTY dimensions so
        // fitTab() detects any mismatch when the tab is later displayed.
        tab.lastCols = dims.cols;
        tab.lastRows = dims.rows;
    }

    function clearReplayFallback(tab: TabEntry): void {
        if (tab.replayFallbackTimer) {
            window.clearTimeout(tab.replayFallbackTimer);
            tab.replayFallbackTimer = 0;
        }
    }

    function cancelPendingReplay(tab: TabEntry): void {
        clearReplayFallback(tab);
        tab.replaySeq += 1;
        tab.awaitingReplay = false;
        tab.replayHadBytes = false;
        tab.pendingRedrawOnFit = false;
    }

    function finishReplayAndFit(tab: TabEntry, expectedSeq: number, requestRedraw: boolean): void {
        if (tab.disposed || state.remoteMode || actions.isNativeRendererActive() || tab.replaySeq !== expectedSeq) return;
        // Bump replaySeq so duplicate callbacks for the same replay (e.g. replay_done + exit
        // or fallback timer racing a queued write callback) become harmless no-ops.
        const postFitSeq = ++tab.replaySeq;
        clearReplayFallback(tab);
        tab.awaitingReplay = false;
        tab.replayHadBytes = false;
        tab.lastInnerWidth = 0;
        tab.lastInnerHeight = 0;
        const wantRedraw = requestRedraw && tab.session.status === 'running';
        if (wantRedraw) {
            tab.pendingRedrawOnFit = true;
        }
        if (state.isPageVisible && actions.isTabDisplayed(tab.id)) {
            tab.pinBottomUntil = Math.max(tab.pinBottomUntil, performance.now() + PIN_BOTTOM_WINDOW_MS);
            actions.fitTab(tab, true, true, { redraw: wantRedraw });
            actions.pinTabToBottom(tab);
            requestAnimationFrame(() => {
                if (!tab.disposed && !state.remoteMode && tab.term && tab.replaySeq === postFitSeq) {
                    actions.fitTab(tab, true, false);
                    if (tab.pinBottomUntil > performance.now()) {
                        actions.pinTabToBottom(tab);
                    }
                }
            });
        } else {
            actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
        }
    }

    function armReplayFallback(tab: TabEntry, expectedWs: WebSocket, expectedSeq: number, delayMs: number): void {
        clearReplayFallback(tab);
        tab.replayFallbackTimer = window.setTimeout(() => {
            tab.replayFallbackTimer = 0;
            if (tab.disposed || tab.ws !== expectedWs || tab.replaySeq !== expectedSeq) return;
            if (tab.awaitingReplay) {
                finishReplayAndFit(tab, expectedSeq, tab.replayHadBytes || tab.outputBytes > 0);
            }
        }, delayMs);
    }

    function scheduleOutputSettleSync(): void {
        if (!state.api || state.remoteMode) return;
        const now = performance.now();
        if (
            state.settleBlockedSyncTimer
            && state.settleDoneSyncTimer
            && now - state.lastSettleScheduleAt < SETTLE_SYNC_THROTTLE_MS
        ) {
            return;
        }
        state.lastSettleScheduleAt = now;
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

    function cancelWriteFlush(tab: TabEntry): void {
        if (!tab.writeFlushHandle) return;
        if (tab.writeFlushUsesTimeout) {
            window.clearTimeout(tab.writeFlushHandle);
        } else {
            window.cancelAnimationFrame(tab.writeFlushHandle);
        }
        tab.writeFlushHandle = 0;
        tab.writeFlushUsesTimeout = false;
    }

    function clearPendingWrites(tab: TabEntry): void {
        cancelWriteFlush(tab);
        tab.writeEpoch += 1;
        tab.pendingWriteChunks.length = 0;
        tab.pendingWriteBytes = 0;
        tab.inFlightWriteBytes = 0;
        tab.writeDrainWaiters.length = 0;
    }

    function dequeueWriteBatch(tab: TabEntry): { bytes: Uint8Array; hasVisible: boolean } | null {
        if (tab.pendingWriteChunks.length === 0) return null;
        const first = tab.pendingWriteChunks[0];
        if (first.bytes.length > MAX_WRITE_BATCH_BYTES) {
            const slice = first.bytes.subarray(0, MAX_WRITE_BATCH_BYTES);
            first.bytes = first.bytes.subarray(MAX_WRITE_BATCH_BYTES);
            tab.pendingWriteBytes = Math.max(0, tab.pendingWriteBytes - slice.length);
            return { bytes: slice, hasVisible: first.hasVisible };
        }
        if (tab.pendingWriteChunks.length === 1) {
            tab.pendingWriteChunks.shift();
            tab.pendingWriteBytes = 0;
            return first;
        }
        let batchLen = 0;
        let takeCount = 0;
        let hasVisible = false;
        while (takeCount < tab.pendingWriteChunks.length) {
            const item = tab.pendingWriteChunks[takeCount];
            if (takeCount > 0 && batchLen + item.bytes.length > MAX_WRITE_BATCH_BYTES) {
                break;
            }
            batchLen += item.bytes.length;
            if (item.hasVisible) hasVisible = true;
            takeCount += 1;
        }
        const taken = tab.pendingWriteChunks.splice(0, takeCount);
        tab.pendingWriteBytes = Math.max(0, tab.pendingWriteBytes - batchLen);
        if (taken.length === 1) {
            return taken[0];
        }
        const merged = new Uint8Array(batchLen);
        let offset = 0;
        for (const item of taken) {
            merged.set(item.bytes, offset);
            offset += item.bytes.length;
        }
        return { bytes: merged, hasVisible };
    }

    function scheduleWriteFlush(tab: TabEntry): void {
        if (tab.disposed || !tab.term || tab.writeFlushHandle) return;
        if (tab.pendingWriteChunks.length === 0 && tab.writeDrainWaiters.length === 0) return;
        if (tab.pendingWriteChunks.length > 0 && tab.inFlightWriteBytes >= MAX_INFLIGHT_WRITE_BYTES) return;
        if (document.hidden || !state.isPageVisible) {
            tab.writeFlushUsesTimeout = true;
            tab.writeFlushHandle = window.setTimeout(() => {
                tab.writeFlushHandle = 0;
                tab.writeFlushUsesTimeout = false;
                flushPendingWrites(tab);
            }, 0);
        } else {
            tab.writeFlushUsesTimeout = false;
            tab.writeFlushHandle = window.requestAnimationFrame(() => {
                tab.writeFlushHandle = 0;
                tab.writeFlushUsesTimeout = false;
                flushPendingWrites(tab);
            });
        }
    }

    function flushWriteDrainWaiters(tab: TabEntry): void {
        if (tab.disposed || !tab.term || tab.pendingWriteChunks.length > 0 || tab.writeDrainWaiters.length === 0) {
            return;
        }
        const waiters = tab.writeDrainWaiters.splice(0, tab.writeDrainWaiters.length);
        const epoch = tab.writeEpoch;
        tab.term.write('', () => {
            if (tab.disposed || tab.writeEpoch !== epoch) return;
            for (const fn of waiters) {
                fn();
            }
        });
    }

    function flushPendingWrites(tab: TabEntry): void {
        if (tab.disposed || !tab.term) return;
        if (tab.pendingWriteChunks.length === 0) {
            flushWriteDrainWaiters(tab);
            return;
        }
        if (tab.inFlightWriteBytes >= MAX_INFLIGHT_WRITE_BYTES) return;
        const batch = dequeueWriteBatch(tab);
        if (!batch) {
            flushWriteDrainWaiters(tab);
            return;
        }
        const beforeBuf = tab.term.buffer?.active;
        const beforeBaseY = beforeBuf?.baseY ?? 0;
        const beforeViewportY = beforeBuf?.viewportY ?? 0;
        const wasNotAtBottomBeforeWrite = Boolean(
            !tab.awaitingReplay
            && tab.pinBottomUntil <= performance.now()
            && beforeBuf
            && beforeBuf.type !== 'alternate'
            && beforeBaseY > beforeViewportY
        );
        const batchLen = batch.bytes.length;
        const hasVisibleOutput = batch.hasVisible;
        const epoch = tab.writeEpoch;
        tab.inFlightWriteBytes += batchLen;
        tab.term.write(batch.bytes, () => {
            if (tab.disposed || !tab.term || tab.writeEpoch !== epoch) return;
            tab.inFlightWriteBytes = Math.max(0, tab.inFlightWriteBytes - batchLen);
            if (tab.pinBottomUntil > performance.now()) {
                actions.pinTabToBottom(tab);
            }
            const afterBuf = tab.term.buffer?.active;
            const isNormalAfter = afterBuf?.type !== 'alternate';
            const scrolledUpAfter = Boolean(
                afterBuf
                && isNormalAfter
                && !actions.isTerminalAtBottom(tab.term, 2)
            );
            if (
                wasNotAtBottomBeforeWrite
                && scrolledUpAfter
                && !tab.awaitingReplay
                && tab.pinBottomUntil <= performance.now()
                && (hasVisibleOutput || (afterBuf ? afterBuf.baseY > beforeBaseY : false))
            ) {
                tab.scrollToBottomHasNewOutput = true;
            }
            actions.syncScrollToBottomButton(tab);
            if (tab.pendingWriteChunks.length > 0) {
                scheduleWriteFlush(tab);
            } else if (tab.writeDrainWaiters.length > 0) {
                flushWriteDrainWaiters(tab);
            }
        });
        if (tab.pendingWriteChunks.length === 0 && tab.writeDrainWaiters.length > 0) {
            flushWriteDrainWaiters(tab);
        } else if (tab.pendingWriteChunks.length > 0 && tab.inFlightWriteBytes < MAX_INFLIGHT_WRITE_BYTES) {
            scheduleWriteFlush(tab);
        }
    }

    function afterQueuedWritesFlushed(tab: TabEntry, cb: () => void): void {
        if (tab.disposed) return;
        if (!tab.term) {
            cb();
            return;
        }
        if (tab.pendingWriteChunks.length === 0) {
            const epoch = tab.writeEpoch;
            tab.term.write('', () => {
                if (!tab.disposed && tab.writeEpoch === epoch) cb();
            });
            return;
        }
        tab.writeDrainWaiters.push(cb);
        if (tab.inFlightWriteBytes < MAX_INFLIGHT_WRITE_BYTES) {
            scheduleWriteFlush(tab);
        }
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
        const onNoticeWritten = (): void => {
            if (!tab.disposed) actions.syncScrollToBottomButton(tab);
        };
        if (isLikelyGatekeeperKill(tab, exitCode)) {
            tab.term.write(`\r\n\x1b[90m[进程已退出 退出码 ${codeLabel}]\x1b[0m\r\n`);
            tab.term.write(GATEKEEPER_HINT_ANSI, onNoticeWritten);
        } else {
            tab.term.write(`\r\n\x1b[90m[进程已退出 退出码 ${codeLabel}]\x1b[0m\r\n`, onNoticeWritten);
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
            !tab.hostDisconnected &&
            !state.remoteMode &&
            tab.session.status === 'running' &&
            !actions.isNativeRendererActive()
        );
    }

    function syncTabHostDisconnectNotice(tab: TabEntry): void {
        if (tab.disposed) return;
        const noticeEl = tab.hostDisconnectNoticeEl;
        const textEl = tab.hostDisconnectTextEl;
        const btnEl = tab.hostDisconnectBtnEl;
        if (!tab.hostDisconnected || tab.hostId === LOCAL_HOST_ID) {
            noticeEl.hidden = true;
            delete tab.paneEl.dataset.hostDisconnected;
            btnEl.disabled = false;
            return;
        }
        const host = actions.getHostById(tab.hostId);
        const compactLabel = actions.getCompactHostLabel(tab.hostId);
        const isConnecting = Boolean(host?.connecting);
        noticeEl.hidden = false;
        tab.paneEl.dataset.hostDisconnected = 'true';
        noticeEl.dataset.connecting = String(isConnecting);
        if (isConnecting) {
            textEl.textContent = `正在重连 ${compactLabel}…`;
            btnEl.textContent = '重连中…';
            btnEl.disabled = true;
        } else {
            textEl.textContent = `${compactLabel} 连接已断开`;
            btnEl.textContent = `重连 ${compactLabel}`;
            btnEl.disabled = false;
        }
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
        cancelPendingReplay(tab);
        clearPendingWrites(tab);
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
            } else if (
                tab.ws
                || tab.reconnectTimer
                || tab.stableOpenTimer
                || tab.awaitingReplay
                || tab.replayFallbackTimer
                || tab.pendingRedrawOnFit
            ) {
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
        tab.artifactScanWindowStart = 0;
        tab.artifactScanWindowBytes = 0;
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
        clearReplayFallback(tab);
        tab.replaySeq += 1;
        tab.awaitingReplay = true;
        tab.replayHadBytes = false;
        tab.suspended = false;
        tab.connecting = true;
        try {
            const ticketEndpoint = tab.hostId === LOCAL_HOST_ID
                ? `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/ticket`
                : apiPathForHost(tab.hostId, `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/ws-ticket`);
            const ticketResp = await state.api<TerminalTicketResponse>(ticketEndpoint, {});
            if (tab.disposed || !shouldStreamTab(tab)) {
                cancelPendingReplay(tab);
                return;
            }
            const ticket = ticketResp?.ticket;
            if (!ticket) throw new Error('未能获取终端连接凭据');

            const ws = new WebSocket(
                wsUrlForHostSession(tab.hostId, tab.remoteSessionId, ticket)
            );
            ws.binaryType = 'arraybuffer';
            tab.ws = ws;

            tab.wsConnectTimer = window.setTimeout(() => {
                tab.wsConnectTimer = 0;
                if (tab.disposed || tab.ws !== ws) return;
                if (ws.readyState === WebSocket.CONNECTING) {
                    tab.ws = null;
                    cancelPendingReplay(tab);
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
                const openReplaySeq = ++tab.replaySeq;
                tab.awaitingReplay = true;
                tab.replayHadBytes = false;
                if (tab.hasConnectedOnce && tab.term) {
                    // Clear and align to live PTY dimensions before server replays scrollback on reconnect.
                    clearPendingWrites(tab);
                    tab.term.reset();
                    actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
                    alignTermToServerDims(tab, tab.session.cols, tab.session.rows);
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
                // Defer fitTab until `ready` + `replay_done` complete so historical scrollback
                // replays strictly at the PTY's live geometry; arm a fallback for legacy/mock servers.
                armReplayFallback(tab, ws, openReplaySeq, REPLAY_READY_FALLBACK_MS);
            });

            ws.addEventListener('message', (event: MessageEvent) => {
                if (tab.disposed || tab.ws !== ws) return;
                if (event.data instanceof ArrayBuffer) {
                    const bytes = new Uint8Array(event.data);
                    if (bytes.length > 0) {
                        tab.outputBytes += bytes.length;
                        scheduleOutputSettleSync();

                        // If xterm.js cannot keep up with an extreme sustained flood and the
                        // pending write queue exceeds 8 MiB, reconnect cleanly so the server
                        // sends a fresh VtScreen snapshot rather than risking OOM or mid-escape drops.
                        if (tab.pendingWriteBytes + bytes.length > MAX_PENDING_WRITE_BYTES) {
                            clearPendingWrites(tab);
                            resetTabOutputScanner(tab);
                            tab.reconnectAttempts = 0;
                            try { ws.close(); } catch { /* ignore */ }
                            return;
                        }

                        // Guard artifact path scanning under high-rate floods (> 64 KiB / 250ms);
                        // the server-side `/artifacts` endpoint still captures all real file links.
                        const nowMs = performance.now();
                        if (nowMs - tab.artifactScanWindowStart >= ARTIFACT_SCAN_WINDOW_MS) {
                            tab.artifactScanWindowStart = nowMs;
                            tab.artifactScanWindowBytes = 0;
                        }
                        tab.artifactScanWindowBytes += bytes.length;
                        const isFlooding = tab.artifactScanWindowBytes > ARTIFACT_SCAN_FLOOD_BYTES;

                        let hasVisibleOutput = isFlooding;
                        if (!isFlooding) {
                            const decoded = tab.outputDecoder.decode(bytes, { stream: true });
                            if (decoded) {
                                if (!tab.kittyKeyboardActive && KITTY_KEYBOARD_ENABLE_RE.test(decoded)) {
                                    tab.kittyKeyboardActive = true;
                                }
                                feedTabOutputForArtifacts(tab, decoded);
                                hasVisibleOutput = stripAnsiForPathScan(decoded).trim().length > 0;
                            }
                        } else {
                            if (tab.outputLineBuf) {
                                tab.outputLineBuf = '';
                                window.clearTimeout(tab.outputLineFlushTimer);
                                tab.outputLineFlushTimer = 0;
                            }
                            if (!tab.kittyKeyboardActive && bytes.length <= 8192) {
                                const decoded = tab.outputDecoder.decode(bytes, { stream: true });
                                if (decoded && KITTY_KEYBOARD_ENABLE_RE.test(decoded)) {
                                    tab.kittyKeyboardActive = true;
                                }
                            }
                        }

                        if (tab.term) {
                            tab.pendingWriteChunks.push({ bytes, hasVisible: hasVisibleOutput });
                            tab.pendingWriteBytes += bytes.length;
                            if (
                                tab.inFlightWriteBytes === 0
                                && !tab.writeFlushHandle
                                && tab.pendingWriteChunks.length === 1
                                && bytes.length <= MAX_WRITE_BATCH_BYTES
                            ) {
                                // Zero-latency fast path when idle (interactive typing & normal chunks).
                                flushPendingWrites(tab);
                            } else {
                                scheduleWriteFlush(tab);
                            }
                        }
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
                        const resetSeq = ++tab.replaySeq;
                        tab.outputBytes = 0;
                        resetTabOutputScanner(tab);
                        clearPendingWrites(tab);
                        tab.exitNoticeShown = false;
                        tab.term?.reset();
                        actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
                        const resetDims = validSessionDims(msg.cols, msg.rows);
                        if (resetDims) {
                            tab.session.cols = resetDims.cols;
                            tab.session.rows = resetDims.rows;
                        }
                        alignTermToServerDims(tab, msg.cols ?? tab.session.cols, msg.rows ?? tab.session.rows);
                        const replayBytes = typeof msg.replay_bytes === 'number' && Number.isFinite(msg.replay_bytes)
                            ? msg.replay_bytes
                            : -1;
                        if (replayBytes > 0) {
                            tab.awaitingReplay = true;
                            tab.replayHadBytes = true;
                            armReplayFallback(tab, ws, resetSeq, replayDoneFallbackMs(replayBytes));
                        } else {
                            finishReplayAndFit(tab, resetSeq, false);
                        }
                    } else if (msg?.type === 'ready' && msg.session) {
                        const readySeq = ++tab.replaySeq;
                        tab.session = {
                            ...tab.session,
                            ...msg.session,
                            id: tab.id,
                            host_id: tab.hostId,
                            remote_session_id: tab.remoteSessionId,
                        };
                        if (typeof msg.session.kitty_keyboard_active === 'boolean') {
                            tab.kittyKeyboardActive = msg.session.kitty_keyboard_active;
                        }
                        const readyDims = validSessionDims(
                            msg.cols ?? msg.session.cols,
                            msg.rows ?? msg.session.rows
                        );
                        if (readyDims) {
                            tab.session.cols = readyDims.cols;
                            tab.session.rows = readyDims.rows;
                        }
                        alignTermToServerDims(
                            tab,
                            msg.cols ?? msg.session.cols,
                            msg.rows ?? msg.session.rows
                        );
                        actions.renderTabBar();
                        actions.renderSlotHeaders();
                        if (state.activeSessionId === tab.id) {
                            actions.renderInfoBar();
                        }
                        const replayBytes = typeof msg.replay_bytes === 'number' && Number.isFinite(msg.replay_bytes)
                            ? msg.replay_bytes
                            : -1;
                        if (replayBytes > 0) {
                            tab.awaitingReplay = true;
                            tab.replayHadBytes = true;
                            armReplayFallback(tab, ws, readySeq, replayDoneFallbackMs(replayBytes));
                        } else {
                            finishReplayAndFit(tab, readySeq, false);
                        }
                    } else if (msg?.type === 'replay_done') {
                        if (!tab.awaitingReplay) return;
                        const doneSeq = tab.replaySeq;
                        const shouldRedraw = tab.replayHadBytes || tab.outputBytes > 0;
                        // Flush both our pending write queue and xterm's async write queue so
                        // all scrollback bytes finish parsing at the PTY's live geometry before
                        // fitTab() resizes or nudges redraw.
                        afterQueuedWritesFlushed(tab, () => {
                            finishReplayAndFit(tab, doneSeq, shouldRedraw);
                        });
                    } else if (msg?.type === 'exit') {
                        tab.session.status = 'exited';
                        tab.session.agent_state = 'exited';
                        tab.session.exit_code = msg.code ?? null;
                        tab.pendingRedrawOnFit = false;
                        state.prevAgentStates.set(tab.id, 'exited');
                        const exitCode = msg.code ?? null;
                        if (tab.awaitingReplay) {
                            const exitSeq = tab.replaySeq;
                            afterQueuedWritesFlushed(tab, () => {
                                finishReplayAndFit(tab, exitSeq, false);
                                writeExitNotice(tab, exitCode);
                            });
                        } else if (tab.pendingWriteChunks.length > 0) {
                            afterQueuedWritesFlushed(tab, () => {
                                writeExitNotice(tab, exitCode);
                            });
                        } else {
                            writeExitNotice(tab, exitCode);
                        }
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
                cancelPendingReplay(tab);
                if (tab.ws === ws) tab.ws = null;
                if (tab.disposed || tab.suspended) return;
                scheduleReconnect(tab);
            });
        } catch (err: unknown) {
            const errInfo = asApiError(err);
            cancelPendingReplay(tab);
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

    function ensureTab(session: TerminalSession, opts: { deferConnect?: boolean } = {}): TabEntry {
        const existing = state.tabs.get(session.id);
        if (existing) {
            existing.session = { ...existing.session, ...session };
            if (typeof session.kitty_keyboard_active === 'boolean') {
                existing.kittyKeyboardActive = session.kitty_keyboard_active;
            }
            if (session.unread_since && (!state.isPageVisible || !actions.isTabDisplayed(session.id))) {
                existing.unread = true;
            }
            if (existing.session.status === 'exited') {
                if (existing.awaitingReplay || existing.pendingRedrawOnFit || existing.replayFallbackTimer) {
                    cancelPendingReplay(existing);
                }
                if (!existing.exitNoticeShown) {
                    writeExitNotice(existing, existing.session.exit_code ?? null);
                }
            }
            return existing;
        }

        const paneEl = document.createElement('div');
        paneEl.className = 'term-pane';
        paneEl.dataset.sessionId = session.id;
        paneEl.hidden = true;
        const paneInnerEl = document.createElement('div');
        paneInnerEl.className = 'term-pane-inner';
        const hostDisconnectNoticeEl = document.createElement('div');
        hostDisconnectNoticeEl.className = 'term-host-disconnect-notice';
        hostDisconnectNoticeEl.setAttribute('role', 'status');
        hostDisconnectNoticeEl.hidden = true;
        const hostDisconnectDotEl = document.createElement('span');
        hostDisconnectDotEl.className = 'term-host-disconnect-dot';
        hostDisconnectDotEl.setAttribute('aria-hidden', 'true');
        const hostDisconnectTextEl = document.createElement('span');
        hostDisconnectTextEl.className = 'term-host-disconnect-text';
        const hostDisconnectBtnEl = document.createElement('button');
        hostDisconnectBtnEl.type = 'button';
        hostDisconnectBtnEl.className = 'quiet-button term-host-disconnect-btn';
        hostDisconnectNoticeEl.append(hostDisconnectDotEl, hostDisconnectTextEl, hostDisconnectBtnEl);
        const scrollToBottomBtn = document.createElement('button');
        scrollToBottomBtn.type = 'button';
        scrollToBottomBtn.className = 'term-scroll-bottom-btn';
        scrollToBottomBtn.dataset.visible = 'false';
        scrollToBottomBtn.dataset.newOutput = 'false';
        scrollToBottomBtn.setAttribute('aria-label', '回到底部');
        scrollToBottomBtn.title = '回到底部';
        scrollToBottomBtn.hidden = true;
        const scrollToBottomDotEl = document.createElement('span');
        scrollToBottomDotEl.className = 'term-scroll-bottom-dot';
        scrollToBottomDotEl.setAttribute('aria-hidden', 'true');
        const scrollToBottomIconWrap = document.createElement('span');
        scrollToBottomIconWrap.className = 'term-scroll-bottom-icon-wrap';
        scrollToBottomIconWrap.setAttribute('aria-hidden', 'true');
        scrollToBottomIconWrap.innerHTML = SCROLL_BOTTOM_ICON_SVG;
        const scrollToBottomLabelEl = document.createElement('span');
        scrollToBottomLabelEl.className = 'term-scroll-bottom-label';
        scrollToBottomLabelEl.textContent = '回到底部';
        scrollToBottomBtn.append(scrollToBottomDotEl, scrollToBottomIconWrap, scrollToBottomLabelEl);
        paneEl.append(hostDisconnectNoticeEl, paneInnerEl, scrollToBottomBtn);
        dom.parkingEl.append(paneEl);

        const TerminalCtor = window.Terminal;
        const FitAddonCtor = window.FitAddon?.FitAddon;
        const WebLinksCtor = window.WebLinksAddon?.WebLinksAddon;
        const initDims = resolveInitialTerminalDims(session);

        const term: XtermTerminal | null = TerminalCtor
            ? new TerminalCtor({
                allowProposedApi: true,
                cols: initDims.cols,
                rows: initDims.rows,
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

        const parsedKey = parseTabKey(session.id);
        const hostId = normalizeHostId(session.host_id ?? parsedKey.hostId);
        const remoteSessionId = session.remote_session_id || parsedKey.sessionId;
        const initialHost = hostId !== LOCAL_HOST_ID ? actions.getHostById(hostId) : undefined;
        const initialHostDisconnected = Boolean(
            initialHost && !initialHost.connected && initialHost.disconnectReason === 'dropped'
        );
        const entry: TabEntry = {
            id: session.id,
            hostId,
            remoteSessionId,
            session: {
                ...session,
                id: session.id,
                host_id: hostId,
                remote_session_id: remoteSessionId,
            },
            paneEl,
            paneInnerEl,
            hostDisconnectNoticeEl,
            hostDisconnectTextEl,
            hostDisconnectBtnEl,
            hostDisconnected: initialHostDisconnected,
            scrollToBottomBtn,
            scrollToBottomLabelEl,
            scrollToBottomVisible: false,
            scrollToBottomHasNewOutput: false,
            scrollToBottomRenderedNewOutput: false,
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
            awaitingReplay: session.status === 'running' && !state.remoteMode && !actions.isNativeRendererActive(),
            replayHadBytes: false,
            pendingRedrawOnFit: false,
            replayFallbackTimer: 0,
            replaySeq: 0,
            kittyKeyboardActive: Boolean(session.kitty_keyboard_active),
            pinBottomUntil: 0,
            wasAtBottomBeforeGeometry: false,
            savedScrollTop: null,
            outputBytes: 0,
            outputDecoder: new TextDecoder('utf-8', { fatal: false }),
            outputLineBuf: '',
            outputLineFlushTimer: 0,
            pendingWriteChunks: [],
            pendingWriteBytes: 0,
            inFlightWriteBytes: 0,
            writeFlushHandle: 0,
            writeFlushUsesTimeout: false,
            writeEpoch: 0,
            writeDrainWaiters: [],
            artifactScanWindowStart: 0,
            artifactScanWindowBytes: 0,
            exitNoticeShown: false,
            unread: Boolean(session.unread_since) && (!state.isPageVisible || !actions.isTabDisplayed(session.id)),
            disposed: false,
        };

        if (term) {
            const tabListenersAbort = new AbortController();
            const tabSignal = tabListenersAbort.signal;
            const disposables: Array<XtermDisposable | undefined> = [];
            disposables.push(
                registerOsc52ClipboardHandler(
                    term,
                    () => !entry.disposed && state.isPageVisible && actions.isWindowVisible() && actions.isTabDisplayed(entry.id)
                )
            );
            entry.cleanupListeners = () => {
                tabListenersAbort.abort();
                for (const disposable of disposables) {
                    try { disposable?.dispose(); } catch { /* ignore */ }
                }
            };

            scrollToBottomBtn.addEventListener('mousedown', ev => {
                ev.preventDefault();
                ev.stopPropagation();
            }, { signal: tabSignal });

            scrollToBottomBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                if (entry.disposed || !entry.term) return;
                const slotIdx = state.slotSessionIds.indexOf(entry.id);
                if (slotIdx >= 0 && (slotIdx !== state.focusedSlotIndex || state.activeSessionId !== entry.id)) {
                    actions.focusSlot(slotIdx, false);
                }
                actions.acknowledgeSession(entry.id);
                entry.savedScrollTop = null;
                actions.pinTabToBottom(entry);
                actions.focusTerminalEntry(entry);
            }, { signal: tabSignal });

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
                if (ev.type === 'keydown' && isToggleFpsHudShortcut(ev, state.isMac)) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    if (!ev.repeat) {
                        actions.toggleTerminalFpsHud?.({ notifyHost: true });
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

            const handleScrollTransition = (): void => {
                enforceBottomPinIfNeeded();
                actions.syncScrollToBottomButton(entry);
            };

            disposables.push(term.onScroll?.(handleScrollTransition));
            disposables.push(term.onLineFeed?.(() => {
                actions.syncScrollToBottomButton(entry);
            }));
            disposables.push(term.buffer?.onBufferChange?.(() => {
                actions.syncScrollToBottomButton(entry);
            }));
            // xterm.js Viewport._handleScroll updates ydisp with suppressScrollEvent:true,
            // bypassing term.onScroll during drawer/splitter resizes and user wheel/scrollbar scrolling;
            // listen directly on .xterm-viewport.
            viewportEl?.addEventListener('scroll', handleScrollTransition, { passive: true, signal: tabSignal });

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

        hostDisconnectBtnEl.addEventListener('click', ev => {
            ev.stopPropagation();
            if (entry.disposed || entry.hostId === LOCAL_HOST_ID) return;
            const compactLabel = actions.getCompactHostLabel(entry.hostId);
            hostDisconnectBtnEl.disabled = true;
            hostDisconnectBtnEl.textContent = '重连中…';
            hostDisconnectTextEl.textContent = `正在重连 ${compactLabel}…`;
            hostDisconnectNoticeEl.dataset.connecting = 'true';
            void actions.ensureHostConnected(entry.hostId).then(res => {
                if (entry.disposed) return;
                if (res.ok) {
                    entry.hostDisconnected = false;
                    entry.disconnected = false;
                    entry.reconnectAttempts = 0;
                    syncTabHostDisconnectNotice(entry);
                    actions.renderTabBar();
                    actions.renderSlotHeaders();
                    actions.renderInfoBar();
                    actions.syncTabStreams();
                    actions.scheduleNativeLayoutSync({ immediate: true, force: true });
                    void actions.syncSessionsFromServer(false);
                } else {
                    syncTabHostDisconnectNotice(entry);
                    if (res.error) {
                        hostDisconnectTextEl.textContent = `${compactLabel} 重连失败：${res.error}`;
                    }
                }
            });
        });

        state.tabs.set(session.id, entry);
        syncTabHostDisconnectNotice(entry);
        if (entry.session.status === 'exited') {
            writeExitNotice(entry, entry.session.exit_code ?? null);
        } else if (!opts.deferConnect && shouldStreamTab(entry)) {
            void connectTabWs(entry);
        }
        return entry;
    }

    function disposeTab(id: string): void {
        const tab = state.tabs.get(id);
        if (!tab) return;
        tab.disposed = true;
        actions.detachTabWebFpsHud?.(id);
        window.clearTimeout(tab.wsConnectTimer);
        tab.wsConnectTimer = 0;
        window.clearTimeout(tab.reconnectTimer);
        window.clearTimeout(tab.stableOpenTimer);
        window.clearTimeout(tab.outputLineFlushTimer);
        cancelPendingReplay(tab);
        clearPendingWrites(tab);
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
    actions.syncTabHostDisconnectNotice = syncTabHostDisconnectNotice;
    actions.showReconnectBanner = showReconnectBanner;
    actions.suspendTabWs = suspendTabWs;
    actions.syncTabStreams = syncTabStreams;
    actions.connectTabWs = connectTabWs;
    actions.disposeTab = disposeTab;
}
