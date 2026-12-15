import type { XtermDisposable, XtermTerminal } from '../types';

interface XtermCompositionHelperLike {
    _isComposing?: boolean;
    _isSendingComposition?: boolean;
    _dataAlreadySent?: string;
    _compositionPosition?: { start: number; end: number };
    _compositionView?: HTMLElement;
    isComposing?: boolean;
}

interface XtermCoreImeAccess {
    _core?: {
        _compositionHelper?: XtermCompositionHelperLike;
    };
}

interface RecentEmission {
    seq: number;
    text: string;
    at: number;
    matched: boolean;
}

export interface TerminalImeControllerOptions {
    term: XtermTerminal;
    paneInnerEl: HTMLElement;
    isDisposed: () => boolean;
    sendInput: (chunk: string) => void;
}

export interface TerminalImeController {
    /** Heal stuck composition state before xterm's custom key event handler evaluates keyCode === 229. */
    beforeCustomKeyEvent: (ev: KeyboardEvent) => void;
    /** Clean up all timers, subscriptions, and DOM listeners. */
    dispose: () => void;
}

const IDLE_TRIM_MIN_LEN = 64;
const IDLE_TRIM_DELAY_MS = 300;
const IDLE_TRIM_QUIET_MS = 250;
const TOGGLE_STUCK_CHECK_MS = 80;
const IME_RECOVERY_COOLDOWN_MS = 400;
const POST_XTERM_TICK_MS = 16;
const MAX_RECENT_EMISSIONS = 12;

const PRINTABLE_CODE_RE =
    /^(?:Key[A-Z]|Digit[0-9]|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash)$/;

function getCompositionHelper(term: XtermTerminal): XtermCompositionHelperLike | null {
    return (term as unknown as XtermCoreImeAccess)._core?._compositionHelper ?? null;
}

function isBareModifierEvent(ev: KeyboardEvent): boolean {
    return (
        ev.key === 'Shift'
        || ev.key === 'Control'
        || ev.key === 'Alt'
        || ev.key === 'Meta'
        || ev.keyCode === 16
        || ev.keyCode === 17
        || ev.keyCode === 18
        || ev.keyCode === 91
        || ev.keyCode === 93
    );
}

function isCapsLockEvent(ev: KeyboardEvent): boolean {
    return ev.keyCode === 20 || ev.key === 'CapsLock' || ev.code === 'CapsLock';
}

function isShiftToggleEvent(ev: KeyboardEvent): boolean {
    return ev.keyCode === 16 || ev.key === 'Shift';
}

function resolveControlKeySequence(ev: KeyboardEvent, term: XtermTerminal): string | null {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return null;
    const appCursor = Boolean(term.modes?.applicationCursorKeysMode);
    const code = ev.code || '';
    const key = ev.key || '';
    if (code === 'Enter' || code === 'NumpadEnter' || key === 'Enter') return '\r';
    if (code === 'Backspace' || key === 'Backspace') return '\x7f';
    if (code === 'Escape' || key === 'Escape') return '\x1b';
    if (code === 'Tab' || key === 'Tab') return '\t';
    if (code === 'ArrowUp' || key === 'ArrowUp') return appCursor ? '\x1bOA' : '\x1b[A';
    if (code === 'ArrowDown' || key === 'ArrowDown') return appCursor ? '\x1bOB' : '\x1b[B';
    if (code === 'ArrowRight' || key === 'ArrowRight') return appCursor ? '\x1bOC' : '\x1b[C';
    if (code === 'ArrowLeft' || key === 'ArrowLeft') return appCursor ? '\x1bOD' : '\x1b[D';
    return null;
}

function isPrintableWedgedKey(ev: KeyboardEvent): boolean {
    if (ev.metaKey || ev.ctrlKey || ev.altKey) return false;
    if (ev.key && ev.key.length === 1 && ev.key !== 'Process' && ev.key !== 'Unidentified') {
        return true;
    }
    return Boolean(ev.code && PRINTABLE_CODE_RE.test(ev.code));
}

export function attachTerminalImeController(opts: TerminalImeControllerOptions): TerminalImeController {
    const { term, paneInnerEl, isDisposed, sendInput } = opts;
    const ta = term.textarea ?? paneInnerEl.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea');
    const abortController = new AbortController();
    const { signal } = abortController;

    let dataSeq = 0;
    let turnStartSeq = 0;
    let lastKeydownAt = 0;
    let lastActivityAt = 0;
    let isTextareaComposing = false;
    let lastCompositionUpdateAt = 0;
    let lastCompositionEndAt = 0;
    let shiftAloneDown = false;
    let pendingToggleStuckSince = 0;
    let isRecoveringIme = false;
    let lastImeRecoveryAt = 0;

    let idleTrimTimer = 0;
    let toggleCheckTimer = 0;
    const pendingTimers = new Set<number>();
    const recentEmissions: RecentEmission[] = [];

    function trackTimer(fn: () => void, delayMs: number): number {
        const id = window.setTimeout(() => {
            pendingTimers.delete(id);
            if (!isDisposed()) fn();
        }, delayMs);
        pendingTimers.add(id);
        return id;
    }

    function isXtermComposing(): boolean {
        const helper = getCompositionHelper(term);
        return Boolean(helper?._isComposing || helper?.isComposing);
    }

    function isXtermSendingComposition(): boolean {
        const helper = getCompositionHelper(term);
        return Boolean(helper?._isSendingComposition);
    }

    function activeCompositionView(): HTMLElement | null {
        const helper = getCompositionHelper(term);
        if (helper?._compositionView?.classList.contains('active')) {
            return helper._compositionView;
        }
        return paneInnerEl.querySelector<HTMLElement>('.composition-view.active');
    }

    function resetXtermCompositionHelper(): void {
        const helper = getCompositionHelper(term);
        if (helper) {
            helper._isComposing = false;
            helper._isSendingComposition = false;
            helper._dataAlreadySent = '';
            if (helper._compositionPosition && ta) {
                const len = ta.value.length;
                helper._compositionPosition.start = len;
                helper._compositionPosition.end = len;
            }
            if (helper._compositionView) {
                helper._compositionView.classList.remove('active');
                helper._compositionView.textContent = '';
            }
        }
        const strayView = paneInnerEl.querySelector<HTMLElement>('.composition-view.active');
        if (strayView) {
            strayView.classList.remove('active');
            strayView.textContent = '';
        }
    }

    function scheduleIdleTrim(): void {
        if (!ta) return;
        window.clearTimeout(idleTrimTimer);
        idleTrimTimer = window.setTimeout(() => {
            idleTrimTimer = 0;
            if (isDisposed() || !ta.isConnected) return;
            if (isTextareaComposing || isXtermComposing() || isXtermSendingComposition()) return;
            if (performance.now() - lastActivityAt < IDLE_TRIM_QUIET_MS) {
                scheduleIdleTrim();
                return;
            }
            if (ta.value.length > IDLE_TRIM_MIN_LEN) {
                ta.value = '';
                const helper = getCompositionHelper(term);
                if (helper) {
                    helper._dataAlreadySent = '';
                    if (helper._compositionPosition) {
                        helper._compositionPosition.start = 0;
                        helper._compositionPosition.end = 0;
                    }
                }
            }
        }, IDLE_TRIM_DELAY_MS);
    }

    function recoverWkWebViewIme(): void {
        if (!ta || isRecoveringIme || isDisposed() || !ta.isConnected) return;
        const now = performance.now();
        if (now - lastImeRecoveryAt < IME_RECOVERY_COOLDOWN_MS) return;
        isTextareaComposing = false;
        pendingToggleStuckSince = 0;
        resetXtermCompositionHelper();
        if (document.activeElement !== ta) return;
        isRecoveringIme = true;
        lastImeRecoveryAt = now;
        try {
            ta.blur();
            ta.focus({ preventScroll: true });
        } finally {
            isRecoveringIme = false;
        }
    }

    function consumeEmittedTextSince(sinceSeq: number, text: string): boolean {
        for (let i = recentEmissions.length - 1; i >= 0; i--) {
            const item = recentEmissions[i];
            if (item.seq <= sinceSeq) break;
            if (!item.matched && item.text === text) {
                item.matched = true;
                return true;
            }
        }
        // Handle split emission chunks since `sinceSeq`
        let combined = '';
        const matchingIndices: number[] = [];
        for (let i = 0; i < recentEmissions.length; i++) {
            const item = recentEmissions[i];
            if (item.seq > sinceSeq && !item.matched) {
                combined += item.text;
                matchingIndices.push(i);
            }
        }
        if (combined && combined.includes(text)) {
            for (const idx of matchingIndices) {
                recentEmissions[idx].matched = true;
            }
            return true;
        }
        return false;
    }

    function healStuckCompositionIfNeeded(ev: KeyboardEvent): void {
        if (ev.isComposing || ev.keyCode === 229 || isBareModifierEvent(ev) || isCapsLockEvent(ev)) {
            return;
        }
        const now = performance.now();
        const xtermStuck = isXtermComposing()
            || (isXtermSendingComposition() && now - lastCompositionEndAt > 50);
        if (isTextareaComposing || xtermStuck) {
            isTextareaComposing = false;
            pendingToggleStuckSince = 0;
            resetXtermCompositionHelper();
        }
    }

    function scheduleToggleStuckCheck(): void {
        if (!ta) return;
        const wasComposing = isTextareaComposing || isXtermComposing() || Boolean(activeCompositionView());
        if (!wasComposing) return;
        window.clearTimeout(toggleCheckTimer);
        const snapshotUpdateAt = lastCompositionUpdateAt;
        const snapshotVal = ta.value;
        toggleCheckTimer = window.setTimeout(() => {
            toggleCheckTimer = 0;
            if (isDisposed() || !ta.isConnected) return;
            if (lastCompositionUpdateAt !== snapshotUpdateAt) return;
            const activeView = activeCompositionView();
            const hasLivePreedit = Boolean(activeView && (activeView.textContent ?? '').trim().length > 0);
            const valueChangedWithoutEnd = ta.value !== snapshotVal;
            const stillComposing = isTextareaComposing || isXtermComposing() || Boolean(activeView);
            if (!stillComposing) return;
            // Never abort an active composition that still has live preedit text (e.g. standalone Shift
            // or CapsLock while the IME candidate window is still active). Defer recovery so normal
            // composition continues uninterrupted; if the IME actually wedged, the next non-IME keydown
            // or wedged keyCode=229 keydown will heal it cleanly.
            if (hasLivePreedit && !valueChangedWithoutEnd) {
                pendingToggleStuckSince = performance.now();
                return;
            }
            isTextareaComposing = false;
            pendingToggleStuckSince = 0;
            lastCompositionEndAt = performance.now();
            resetXtermCompositionHelper();
            if (document.activeElement === ta) {
                recoverWkWebViewIme();
            }
        }, TOGGLE_STUCK_CHECK_MS);
    }

    const onDataDisposable: XtermDisposable = term.onData(data => {
        const chunk = String(data || '');
        if (!chunk) return;
        dataSeq += 1;
        recentEmissions.push({
            seq: dataSeq,
            text: chunk,
            at: performance.now(),
            matched: false,
        });
        if (recentEmissions.length > MAX_RECENT_EMISSIONS) {
            recentEmissions.splice(0, recentEmissions.length - MAX_RECENT_EMISSIONS);
        }
        sendInput(chunk);
    });

    paneInnerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
        const now = performance.now();
        lastActivityAt = now;
        lastKeydownAt = now;
        turnStartSeq = dataSeq;
        scheduleIdleTrim();

        // Track standalone Shift tap vs Shift+key combos so holding Shift for uppercase/punctuation
        // never triggers the IME toggle stuck-composition check on keyup.
        if (isShiftToggleEvent(ev)) {
            if (!ev.repeat) {
                shiftAloneDown = !ev.ctrlKey && !ev.altKey && !ev.metaKey;
            }
        } else {
            shiftAloneDown = false;
        }

        // Sync Defect 1B: CapsLock can switch Chinese<->English IME on macOS while xterm's
        // CompositionHelper.keydown does not exempt keyCode 20, desyncing composing state.
        if (isCapsLockEvent(ev)) {
            scheduleToggleStuckCheck();
            return;
        }

        // Heal stuck composition on any regular non-IME keydown before xterm drops it.
        healStuckCompositionIfNeeded(ev);

        if (ev.keyCode !== 229 || !ta) return;

        const seqBefore = dataSeq;
        const valBefore = ta.value;
        const updateAtBefore = lastCompositionUpdateAt;
        const endAtBefore = lastCompositionEndAt;
        const activeViewTextBefore = activeCompositionView()?.textContent ?? '';
        const controlSeq = resolveControlKeySequence(ev, term);
        const toggleDeferredStuck = pendingToggleStuckSince > 0 && !ev.isComposing;

        // Defect 1D: Rescue control keys swallowed by keyCode === 229 when not editing preedit text,
        // or when a prior IME toggle deferred recovery and the IME does not react at all.
        if (controlSeq) {
            const activelyEditingPreedit = activeViewTextBefore.trim().length > 0;
            const allowControlRescue =
                (!activelyEditingPreedit && (!ev.isComposing || !isTextareaComposing || valBefore.length === 0))
                || toggleDeferredStuck;
            if (allowControlRescue) {
                trackTimer(() => {
                    if (dataSeq !== seqBefore || ta.value !== valBefore) return;
                    if (lastCompositionUpdateAt !== updateAtBefore || lastCompositionEndAt !== endAtBefore) return;
                    if (!toggleDeferredStuck && (activeCompositionView()?.textContent ?? '').trim().length > 0) return;
                    const wasStuck = isTextareaComposing || isXtermComposing() || toggleDeferredStuck;
                    if (wasStuck) {
                        isTextareaComposing = false;
                        pendingToggleStuckSince = 0;
                        resetXtermCompositionHelper();
                    }
                    sendInput(controlSeq);
                    if (wasStuck || !ev.isComposing) {
                        recoverWkWebViewIme();
                    }
                }, POST_XTERM_TICK_MS);
            }
            return;
        }

        // Defect 1A: Detect wedged WKWebView NSTextInputClient emitting keyCode 229 with zero
        // composition, zero textarea change, and zero xterm onData for printable keys.
        if ((!isTextareaComposing || toggleDeferredStuck) && !ev.isComposing && isPrintableWedgedKey(ev)) {
            const printableKey = ev.key && ev.key.length === 1 && ev.key !== 'Process' && ev.key !== 'Unidentified'
                ? ev.key
                : '';
            trackTimer(() => {
                if (!toggleDeferredStuck && (isTextareaComposing || isXtermComposing())) return;
                if (lastCompositionUpdateAt !== updateAtBefore || lastCompositionEndAt !== endAtBefore) return;
                if (dataSeq !== seqBefore || ta.value !== valBefore) return;
                pendingToggleStuckSince = 0;
                recoverWkWebViewIme();
                if (printableKey && !consumeEmittedTextSince(seqBefore, printableKey)) {
                    sendInput(printableKey);
                }
            }, POST_XTERM_TICK_MS);
        }
    }, { capture: true, signal });

    paneInnerEl.addEventListener('keyup', (ev: KeyboardEvent) => {
        if (isCapsLockEvent(ev)) {
            scheduleToggleStuckCheck();
            return;
        }
        if (isShiftToggleEvent(ev)) {
            const wasStandaloneShift = shiftAloneDown;
            shiftAloneDown = false;
            if (wasStandaloneShift) {
                scheduleToggleStuckCheck();
            }
        }
    }, { capture: true, signal });

    window.addEventListener('blur', () => {
        shiftAloneDown = false;
    }, { signal });

    if (ta) {
        ta.addEventListener('compositionstart', () => {
            const now = performance.now();
            isTextareaComposing = true;
            pendingToggleStuckSince = 0;
            lastCompositionUpdateAt = now;
            lastActivityAt = now;
            window.clearTimeout(toggleCheckTimer);
            toggleCheckTimer = 0;
        }, { signal });

        ta.addEventListener('compositionupdate', () => {
            const now = performance.now();
            isTextareaComposing = true;
            pendingToggleStuckSince = 0;
            lastCompositionUpdateAt = now;
            lastActivityAt = now;
        }, { signal });

        ta.addEventListener('compositionend', () => {
            const now = performance.now();
            isTextareaComposing = false;
            pendingToggleStuckSince = 0;
            lastCompositionEndAt = now;
            lastActivityAt = now;
            window.clearTimeout(toggleCheckTimer);
            toggleCheckTimer = 0;
            // Never clear ta.value on a short timer here; xterm flushes composition in setTimeout(0).
            scheduleIdleTrim();
        }, { signal });

        ta.addEventListener('beforeinput', () => {
            const now = performance.now();
            lastActivityAt = now;
            // If insertText arrives without a recent keydown (e.g. emoji picker / accent menu / dictation),
            // anchor the deduplication sequence to this turn.
            if (now - lastKeydownAt > 50) {
                turnStartSeq = dataSeq;
            }
        }, { capture: true, signal });

        ta.addEventListener('blur', () => {
            shiftAloneDown = false;
            if (isRecoveringIme) return;
            window.clearTimeout(toggleCheckTimer);
            toggleCheckTimer = 0;
            pendingToggleStuckSince = 0;
            if (isTextareaComposing || isXtermComposing()) {
                isTextareaComposing = false;
                lastCompositionEndAt = performance.now();
                resetXtermCompositionHelper();
            }
            // Wait past any in-flight compositionend setTimeout(0) before clearing an unfocused textarea.
            trackTimer(() => {
                if (document.activeElement !== ta && !isTextareaComposing && !isXtermComposing() && !isXtermSendingComposition()) {
                    if (ta.isConnected) ta.value = '';
                }
            }, POST_XTERM_TICK_MS);
        }, { signal });

        ta.addEventListener('input', (ev: Event) => {
            const inputEv = ev as InputEvent;
            lastActivityAt = performance.now();
            scheduleIdleTrim();
            if (inputEv.inputType !== 'insertText') return;
            const text = typeof inputEv.data === 'string' ? inputEv.data : '';
            if (!text || isTextareaComposing || isXtermComposing()) return;

            const localTurnSeq = turnStartSeq;
            if (consumeEmittedTextSince(localTurnSeq, text)) return;

            // Wait past xterm's setTimeout(0) _handleAnyTextareaChanges() before delivering fallback
            // full-width punctuation (e.g. `？`, `！`, `，`) and NEVER wipe ta.value in a microtask.
            trackTimer(() => {
                if (isTextareaComposing || isXtermComposing()) return;
                if (consumeEmittedTextSince(localTurnSeq, text)) return;
                sendInput(text);
                scheduleIdleTrim();
            }, POST_XTERM_TICK_MS);
        }, { signal });
    }

    return {
        beforeCustomKeyEvent(ev: KeyboardEvent): void {
            healStuckCompositionIfNeeded(ev);
        },
        dispose(): void {
            abortController.abort();
            window.clearTimeout(idleTrimTimer);
            idleTrimTimer = 0;
            window.clearTimeout(toggleCheckTimer);
            toggleCheckTimer = 0;
            for (const id of pendingTimers) {
                window.clearTimeout(id);
            }
            pendingTimers.clear();
            try {
                onDataDisposable.dispose();
            } catch {
                // Ignore xterm dispose race
            }
        },
    };
}
