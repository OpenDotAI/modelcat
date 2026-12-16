import type { XtermDisposable, XtermTerminal } from '../types';

interface XtermCompositionHelperLike {
    _isComposing?: boolean;
    _isSendingComposition?: boolean;
    _dataAlreadySent?: string;
    _compositionPosition?: { start: number; end: number };
    _compositionView?: HTMLElement;
    isComposing?: boolean;
}

interface XtermCoreLike {
    _compositionHelper?: XtermCompositionHelperLike;
    _keyDownSeen?: boolean;
    _keyPressHandled?: boolean;
}

interface XtermKeyEmission {
    text: string;
    at: number;
    consumed: boolean;
}

export interface ImeTraceEntry {
    t: number;
    ev: string;
    kc: number;
    kind: string;
    it: string;
    len: number;
    taLen: number;
    flags: number;
    action: string;
}

export interface ImeTraceSnapshot {
    hasFocus: boolean;
    activeIsTa: boolean;
    taLen: number;
    isTextareaComposing: boolean;
    isXtermComposing: boolean;
    isXtermSending: boolean;
    hasVisiblePreedit: boolean;
    deadStreak: number;
    recoveryAttempts: number;
    lastRecoveryStage: number;
}

export interface ImeTracePayload {
    reason: string;
    snapshot: ImeTraceSnapshot;
    entries: ImeTraceEntry[];
}

export interface TerminalImeControllerOptions {
    term: XtermTerminal;
    paneInnerEl: HTMLElement;
    isDisposed: () => boolean;
    sendInput: (chunk: string) => void;
    requestGuestFrameFocus: () => void;
    requestNativeImeReset: (stage: 1 | 2, reason: string) => void;
    uploadImeTrace?: (payload: ImeTracePayload) => void;
}

export interface TerminalImeController {
    /** Return false to veto xterm handling of this keydown/keypress event (e.g. WebKit #165004 confirming Space/Enter, CapsLock mid-composition). */
    handleCustomKeyEvent: (ev: KeyboardEvent) => boolean;
    /** Privacy-safe snapshot of current IME controller state (zero user text). */
    getSnapshot: () => ImeTraceSnapshot;
    /** Immediately flush current snapshot + trace ring to the upload handler. */
    flushTrace: (reason?: string) => void;
    /** Clean up all timers, subscriptions, and DOM listeners. */
    dispose: () => void;
}

const POST_CE_ECHO_WINDOW_MS = 40;
const POST_CE_CONFIRM_VETO_MS = 25;
const POST_CE_TRIM_MS = 20;
const POST_CE_DEAD_KEY_GRACE_MS = 40;
const XTERM_KEY_DEDUP_MS = 20;
const XTERM_KEY_RECORD_MS = 25;
const DEAD_KEY_CHECK_MS = 45;
const RECOVERY_COOLDOWN_MS = 1500;
const STAGE2_ESCALATION_WINDOW_MS = 6000;
const TRACE_UPLOAD_DEBOUNCE_MS = 500;
const MAX_TRACE_ENTRIES = 200;
const PRINTABLE_CODE_RE =
    /^(?:Key[A-Z]|Digit[0-9]|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash)$/;
const BARE_MOD_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
const BARE_MOD_CODES = new Set([16, 17, 18, 91, 93]);
// Preserve only structural keyCodes (0=unset, 13=Enter, 16=Shift, 20=CapsLock, 32=Space, 229=IME);
// normalize all other keyCodes (including printable ASCII letters/digits) to 1 for zero-PII traces.
const STRUCTURAL_KEY_CODES = new Set([0, 13, 16, 20, 32, 229]);

// Pillar D: Shared privacy-safe diagnostic ring buffer (never stores user text/characters).
const traceRing: ImeTraceEntry[] = [];
let traceInstalled = false;
let registeredFlushHandler: ((reason?: string) => Promise<boolean> | void) | null = null;

export function dumpImeTrace(): ImeTraceEntry[] {
    return traceRing.slice();
}

export function registerImeTraceFlushHandler(
    handler: (reason?: string) => Promise<boolean> | void
): void {
    registeredFlushHandler = handler;
    ensureTraceGlobal();
}

function sanitizeKeyCode(kc: number | undefined): number {
    const code = typeof kc === 'number' && Number.isFinite(kc) ? Math.trunc(kc) : 0;
    return STRUCTURAL_KEY_CODES.has(code) ? code : 1;
}

function ensureTraceGlobal(): void {
    if (traceInstalled || typeof window === 'undefined') return;
    traceInstalled = true;
    (window as unknown as {
        __modelcatImeTrace?: {
            dump: () => ImeTraceEntry[];
            clear: () => void;
            flush: (reason?: string) => Promise<boolean> | void;
        };
    }).__modelcatImeTrace = {
        dump: () => traceRing.slice(),
        clear: () => { traceRing.length = 0; },
        flush: (reason?: string) => registeredFlushHandler?.(reason || 'manual'),
    };
}

function getCore(term: XtermTerminal): XtermCoreLike | null {
    return (term as unknown as { _core?: XtermCoreLike })._core ?? null;
}

function getCompositionHelper(term: XtermTerminal): XtermCompositionHelperLike | null {
    return getCore(term)?._compositionHelper ?? null;
}

function isBareModifierEvent(ev: KeyboardEvent): boolean {
    return BARE_MOD_KEYS.has(ev.key) || BARE_MOD_CODES.has(ev.keyCode);
}

function isShiftKeyEvent(ev: KeyboardEvent): boolean {
    return ev.key === 'Shift' || ev.keyCode === 16 || ev.code === 'ShiftLeft' || ev.code === 'ShiftRight';
}

function isCapsLockEvent(ev: KeyboardEvent): boolean {
    return ev.keyCode === 20 || ev.key === 'CapsLock' || ev.code === 'CapsLock';
}

function isUnmodifiedSpace(ev: KeyboardEvent): boolean {
    return (ev.key === ' ' || ev.code === 'Space' || ev.keyCode === 32) && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey;
}

function isUnmodifiedEnter(ev: KeyboardEvent): boolean {
    return (ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.keyCode === 13)
        && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey;
}

function isPrintableKeyEvent(ev: KeyboardEvent): boolean {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || isBareModifierEvent(ev) || isCapsLockEvent(ev)) return false;
    if (ev.key === 'Dead') return false;
    if (ev.key && ev.key.length === 1 && ev.key !== 'Process' && ev.key !== 'Unidentified') return true;
    return Boolean(ev.code && PRINTABLE_CODE_RE.test(ev.code));
}

function classifyKeyKind(ev: KeyboardEvent): string {
    if (isUnmodifiedSpace(ev)) return 'space';
    if (isUnmodifiedEnter(ev)) return 'enter';
    if (isCapsLockEvent(ev)) return 'caps';
    if (isBareModifierEvent(ev)) return 'mod';
    if (ev.keyCode === 229) return 'ime229';
    if (isPrintableKeyEvent(ev)) return 'print';
    return ev.ctrlKey || ev.metaKey || ev.altKey ? 'shortcut' : 'other';
}

export function attachTerminalImeController(opts: TerminalImeControllerOptions): TerminalImeController {
    const {
        term,
        paneInnerEl,
        isDisposed,
        sendInput,
        requestGuestFrameFocus,
        requestNativeImeReset,
        uploadImeTrace,
    } = opts;
    const ta = term.textarea ?? paneInnerEl.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea');
    const abortController = new AbortController();
    const { signal } = abortController;
    ensureTraceGlobal();

    let emittedSeq = 0;
    let compSeq = 0;
    let isTextareaComposing = false;
    let compositionJustEndedInTask = false;
    let suppressNextConfirmKeyAfterCe = false;
    let lastCommittedText = '';
    let taValueBeforeComposition = '';
    let lastPreeditText = '';
    let lastCompositionEventAt = 0;
    let lastCompositionEndAt = 0;
    let lastShiftKeyAt = 0;
    let lastPostCeVetoKeydownAt = 0;
    let lastKeydownAt = 0;
    let lastKeydownKeyCode = 0;
    let lastDirectEmitAt = 0;
    let lastXtermKeyEmission: XtermKeyEmission | null = null;
    let deadKeydownStreak = 0;
    let lastRecoveryAt = -RECOVERY_COOLDOWN_MS;
    let lastRecoveryStage: 0 | 1 | 2 = 0;
    let recoveryAttempts = 0;

    let ceTaskResetTimer = 0;
    let confirmKeyTimer = 0;
    let postCeTrimTimer = 0;
    let asyncRefocusTimer = 0;
    let traceUploadTimer = 0;
    let pendingUploadReason = 'auto';
    const pendingTimers = new Set<number>();

    const isXtermComposing = (): boolean => {
        const helper = getCompositionHelper(term);
        return Boolean(helper?._isComposing || helper?.isComposing);
    };
    const isXtermSendingComposition = (): boolean => Boolean(getCompositionHelper(term)?._isSendingComposition);

    function hasVisiblePreedit(): boolean {
        const helperView = getCompositionHelper(term)?._compositionView;
        const view = helperView?.classList.contains('active')
            ? helperView
            : paneInnerEl.querySelector<HTMLElement>('.composition-view.active');
        return Boolean(view && (view.textContent ?? '').trim().length > 0);
    }

    function getSnapshot(): ImeTraceSnapshot {
        return {
            hasFocus: document.hasFocus(),
            activeIsTa: Boolean(ta && document.activeElement === ta),
            taLen: ta ? ta.value.length : 0,
            isTextareaComposing,
            isXtermComposing: isXtermComposing(),
            isXtermSending: isXtermSendingComposition(),
            hasVisiblePreedit: hasVisiblePreedit(),
            deadStreak: deadKeydownStreak,
            recoveryAttempts,
            lastRecoveryStage,
        };
    }

    function flushTrace(reason = 'manual'): void {
        if (!uploadImeTrace) return;
        window.clearTimeout(traceUploadTimer);
        traceUploadTimer = 0;
        uploadImeTrace({
            reason,
            snapshot: getSnapshot(),
            entries: traceRing.slice(),
        });
    }

    function scheduleTraceUpload(reason: string): void {
        if (!uploadImeTrace || isDisposed()) return;
        pendingUploadReason = reason;
        window.clearTimeout(traceUploadTimer);
        traceUploadTimer = window.setTimeout(() => {
            traceUploadTimer = 0;
            if (isDisposed()) return;
            uploadImeTrace({
                reason: pendingUploadReason,
                snapshot: getSnapshot(),
                entries: traceRing.slice(),
            });
        }, TRACE_UPLOAD_DEBOUNCE_MS);
    }

    function trace(
        action: string,
        evName: string,
        info?: { kc?: number; kind?: string; it?: string; len?: number; evComposing?: boolean }
    ): void {
        const core = getCore(term);
        const flags =
            (info?.evComposing ? 1 : 0) | (isTextareaComposing ? 2 : 0) | (isXtermComposing() ? 4 : 0)
            | (isXtermSendingComposition() ? 8 : 0) | (compositionJustEndedInTask ? 16 : 0)
            | (suppressNextConfirmKeyAfterCe ? 32 : 0) | (core?._keyDownSeen ? 64 : 0) | (core?._keyPressHandled ? 128 : 0);
        traceRing.push({
            t: Math.round(performance.now()),
            ev: evName,
            kc: sanitizeKeyCode(info?.kc),
            kind: info?.kind ?? '',
            it: info?.it ?? '',
            len: info?.len ?? 0,
            taLen: ta ? ta.value.length : 0,
            flags,
            action,
        });
        if (traceRing.length > MAX_TRACE_ENTRIES) traceRing.splice(0, traceRing.length - MAX_TRACE_ENTRIES);
    }

    function emitToPty(chunk: string): void {
        emittedSeq += 1;
        deadKeydownStreak = 0;
        lastRecoveryStage = 0;
        sendInput(chunk);
    }

    function clearConfirmKeySuppression(): void {
        suppressNextConfirmKeyAfterCe = false;
        window.clearTimeout(confirmKeyTimer);
        confirmKeyTimer = 0;
    }

    function clearTextareaAndHelperPosition(): void {
        if (ta && ta.isConnected) ta.value = '';
        const helper = getCompositionHelper(term);
        if (helper) {
            helper._dataAlreadySent = '';
            if (helper._compositionPosition) {
                helper._compositionPosition.start = 0;
                helper._compositionPosition.end = 0;
            }
        }
    }

    function resetXtermCompositionHelper(): void {
        lastPreeditText = '';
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

    function schedulePostCeTrim(): void {
        if (!ta) return;
        window.clearTimeout(postCeTrimTimer);
        postCeTrimTimer = window.setTimeout(() => {
            postCeTrimTimer = 0;
            if (isDisposed() || !ta.isConnected || term.options?.screenReaderMode) return;
            if (isTextareaComposing || isXtermComposing() || isXtermSendingComposition()) return;
            if (ta.value.length > 0) {
                clearTextareaAndHelperPosition();
                trace('trim-ta', 'timer');
            }
        }, POST_CE_TRIM_MS);
    }

    function triggerEscalatingRecovery(checkNow: number): void {
        const stage: 1 | 2 =
            lastRecoveryStage >= 1 && checkNow - lastRecoveryAt <= STAGE2_ESCALATION_WINDOW_MS
                ? 2
                : 1;
        const reason = stage === 2 ? 'dead-keydown-streak-s2' : 'dead-keydown-streak-s1';
        deadKeydownStreak = 0;
        lastRecoveryAt = checkNow;
        lastRecoveryStage = stage;
        recoveryAttempts += 1;

        isTextareaComposing = false;
        resetXtermCompositionHelper();
        clearTextareaAndHelperPosition();
        trace(stage === 2 ? 'recover-s2' : 'recover-s1', 'timer');
        scheduleTraceUpload(reason);

        if (ta) {
            ta.blur();
        }
        requestNativeImeReset(stage, reason);

        // Standalone fallback (also ensures refocus if host does not reply with a focus message).
        requestGuestFrameFocus();
        window.clearTimeout(asyncRefocusTimer);
        asyncRefocusTimer = window.setTimeout(() => {
            asyncRefocusTimer = 0;
            if (!isDisposed() && ta && ta.isConnected && !document.querySelector('dialog[open]')) {
                if (document.activeElement !== ta) {
                    ta.focus({ preventScroll: true });
                }
            }
        }, 30);
    }

    const onDataDisposable: XtermDisposable = term.onData(data => {
        const chunk = String(data || '');
        if (!chunk) return;
        const now = performance.now();
        if (!isXtermSendingComposition() && !compositionJustEndedInTask && lastKeydownKeyCode !== 229 && now - lastKeydownAt <= XTERM_KEY_RECORD_MS) {
            lastXtermKeyEmission = { text: chunk, at: now, consumed: false };
        }
        emitToPty(chunk);
    });

    // Pillar A: Single-owner synchronous capture committed-input handler on paneInnerEl (runs before xterm._inputEvent).
    paneInnerEl.addEventListener('input', (ev: Event) => {
        if (!ta || ev.target !== ta) return;
        // Do NOT reset deadKeydownStreak here before knowing whether bytes were actually emitted!
        const inputEv = ev as InputEvent;
        const isInsertText = inputEv.inputType === 'insertText';
        const isAltCommittedInsert =
            (inputEv.inputType === 'insertFromComposition' || inputEv.inputType === 'insertReplacementText')
            && !inputEv.isComposing;
        if (!isInsertText && !isAltCommittedInsert) return;

        const text = typeof inputEv.data === 'string' ? inputEv.data : '';
        if (!text) return;
        const now = performance.now();

        // Step A1: Post-compositionend echo suppression (kills double Chinese characters).
        if (
            isXtermSendingComposition()
            || compositionJustEndedInTask
            || (now - lastCompositionEndAt <= POST_CE_ECHO_WINDOW_MS && Boolean(lastCommittedText) && text === lastCommittedText)
        ) {
            ev.stopImmediatePropagation();
            trace('dedup-drop', 'input', { it: inputEv.inputType, len: text.length, evComposing: inputEv.isComposing });
            return;
        }

        // Step A2: Self-heal leaked composition state in WeType English sub-mode.
        if (
            !inputEv.isComposing
            && (isTextareaComposing || isXtermComposing())
            && !isXtermSendingComposition()
            && (now - lastCompositionEventAt > 60 || lastShiftKeyAt > lastCompositionEventAt)
        ) {
            isTextareaComposing = false;
            resetXtermCompositionHelper();
            trace('heal-leaked', 'input', { it: inputEv.inputType, len: text.length, evComposing: false });
            scheduleTraceUpload('heal-leaked');
        }

        // Step A3: Skip if genuinely composing.
        if (inputEv.isComposing || isTextareaComposing || isXtermComposing()) return;

        // Step A4: Dedupe against xterm's synchronous _keyDown / _keyPress (normal ABC & uppercase A-Z).
        const core = getCore(term);
        const keyPressHandledThisTurn =
            Boolean(core?._keyPressHandled) && now - lastKeydownAt <= XTERM_KEY_DEDUP_MS && lastKeydownKeyCode !== 229
            && (!lastXtermKeyEmission || lastXtermKeyEmission.text === text);
        const matchedXtermEmission =
            lastKeydownKeyCode !== 229
            && lastXtermKeyEmission !== null
            && !lastXtermKeyEmission.consumed
            && lastXtermKeyEmission.at >= lastKeydownAt
            && lastXtermKeyEmission.text === text
            && now - lastXtermKeyEmission.at <= XTERM_KEY_DEDUP_MS;

        if (keyPressHandledThisTurn || matchedXtermEmission) {
            if (lastXtermKeyEmission && lastXtermKeyEmission.text === text) lastXtermKeyEmission.consumed = true;
            if (core) core._keyPressHandled = false;
            ev.stopImmediatePropagation();
            clearTextareaAndHelperPosition();
            trace('dedup-drop', 'input', { it: inputEv.inputType, len: text.length });
            return;
        }

        // Step A5: Direct synchronous single delivery (0ms latency, kills ？->？？ / rollover drops / #6078).
        ev.stopImmediatePropagation();
        clearConfirmKeySuppression();
        lastDirectEmitAt = now;
        emitToPty(text);
        clearTextareaAndHelperPosition();
        trace(isAltCommittedInsert ? 'direct-emit-alt' : 'direct-emit', 'input', { it: inputEv.inputType, len: text.length });
    }, { capture: true, signal });

    // Capture keydown for turn tracking, _keyPressHandled reset, and 2-stage escalating TSM deadlock recovery.
    paneInnerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!ta || ev.target !== ta) return;
        const now = performance.now();
        lastKeydownAt = now;
        lastKeydownKeyCode = ev.keyCode;
        lastXtermKeyEmission = null;
        if (isShiftKeyEvent(ev)) {
            lastShiftKeyAt = now;
            if (!ev.repeat) {
                trace('shift', 'keydown', { kc: 16, kind: 'mod', evComposing: ev.isComposing });
            }
        }
        const core = getCore(term);
        if (core) {
            core._keyPressHandled = false;
            if (isBareModifierEvent(ev) || isCapsLockEvent(ev)) core._keyDownSeen = false;
        }

        if (!isUnmodifiedSpace(ev) && !isUnmodifiedEnter(ev) && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)) {
            clearConfirmKeySuppression();
        }

        // Clear any leftover committed text from ta.value before xterm._keyDown -> _handleAnyTextareaChanges()
        // snapshots it, preventing spurious \x7f Backspace when direct-emit subsequently empties ta.value.
        if (
            !isTextareaComposing
            && !isXtermComposing()
            && !isXtermSendingComposition()
            && !compositionJustEndedInTask
            && ta.value.length > 0
            && !term.options?.screenReaderMode
        ) {
            clearTextareaAndHelperPosition();
        }

        // Pillar C: Escalating recovery when printable or non-modifier keyCode=229 keydowns produce zero
        // PTY bytes, zero composition events, and zero textarea mutations.
        // Do NOT unconditionally bail on ev.isComposing / isTextareaComposing / isXtermComposing():
        // during legitimate Chinese typing, compSeq or ta.value or emittedSeq always advances within 45ms.
        // However, exclude Dead keys, non-printable navigation keys (Arrow*/Tab/PageUp/PageDown), and
        // non-letter keys (=, -, ,, ., digits, brackets, Space, Enter) while a visible preedit is active
        // so Chinese Pinyin candidate paging/selection never triggers false-positive dead-key recovery.
        const isNonMod229 =
            ev.keyCode === 229
            && ev.key !== 'Dead'
            && !ev.metaKey && !ev.ctrlKey && !ev.altKey
            && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)
            && (Boolean(ev.code && PRINTABLE_CODE_RE.test(ev.code)) || isUnmodifiedEnter(ev));
        const isActiveCandidatePagingKey =
            ev.isComposing
            && (isTextareaComposing || isXtermComposing())
            && hasVisiblePreedit()
            && !/^Key[A-Z]$/.test(ev.code || '');
        const inPostCeGrace =
            now - lastCompositionEndAt <= POST_CE_DEAD_KEY_GRACE_MS
            && lastShiftKeyAt <= lastCompositionEndAt;
        if (
            ev.repeat
            || (!isPrintableKeyEvent(ev) && !isNonMod229)
            || isActiveCandidatePagingKey
            || document.activeElement !== ta
            || isXtermSendingComposition()
            || compositionJustEndedInTask
            || inPostCeGrace
            || now - lastDirectEmitAt <= 25
        ) {
            return;
        }
        const emittedBefore = emittedSeq;
        const compBefore = compSeq;
        const valBefore = ta.value;
        const kdKeyCode = ev.keyCode;
        const kdKind = classifyKeyKind(ev);
        const kdComposing = ev.isComposing;
        const id = window.setTimeout(() => {
            pendingTimers.delete(id);
            if (isDisposed()) return;
            if (emittedSeq !== emittedBefore || compSeq !== compBefore || ta.value !== valBefore) return;
            if (isXtermSendingComposition() || compositionJustEndedInTask) return;
            if (document.activeElement !== ta) return;
            deadKeydownStreak += 1;
            trace('dead-key', 'timer', { kc: kdKeyCode, kind: kdKind, evComposing: kdComposing });
            scheduleTraceUpload('dead-key');
            const checkNow = performance.now();
            if (deadKeydownStreak >= 2 && checkNow - lastRecoveryAt >= RECOVERY_COOLDOWN_MS) {
                triggerEscalatingRecovery(checkNow);
            }
        }, DEAD_KEY_CHECK_MS);
        pendingTimers.add(id);
    }, { capture: true, signal });

    paneInnerEl.addEventListener('keyup', (ev: KeyboardEvent) => {
        if (!ta || ev.target !== ta) return;
        if (isShiftKeyEvent(ev)) {
            lastShiftKeyAt = performance.now();
        }
        const core = getCore(term);
        if (core) core._keyPressHandled = false;
    }, { capture: true, signal });

    window.addEventListener('blur', () => {
        deadKeydownStreak = 0;
        const core = getCore(term);
        if (core) {
            core._keyDownSeen = false;
            core._keyPressHandled = false;
        }
    }, { signal });

    if (ta) {
        ta.addEventListener('compositionstart', () => {
            compSeq += 1;
            isTextareaComposing = true;
            compositionJustEndedInTask = false;
            suppressNextConfirmKeyAfterCe = false;
            lastCommittedText = '';
            lastPreeditText = '';
            taValueBeforeComposition = ta.value;
            lastCompositionEventAt = performance.now();
            window.clearTimeout(ceTaskResetTimer);
            window.clearTimeout(confirmKeyTimer);
            window.clearTimeout(postCeTrimTimer);
            ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = 0;
            trace('compstart', 'compstart');
        }, { signal });

        ta.addEventListener('compositionupdate', (ev: CompositionEvent) => {
            compSeq += 1;
            const nextPreedit = typeof ev.data === 'string' ? ev.data : ta.value;
            if (nextPreedit !== lastPreeditText) {
                deadKeydownStreak = 0;
            }
            lastPreeditText = nextPreedit;
            isTextareaComposing = true;
            lastCompositionEventAt = performance.now();
            window.clearTimeout(postCeTrimTimer);
            postCeTrimTimer = 0;
        }, { signal });

        ta.addEventListener('compositionend', (ev: CompositionEvent) => {
            const now = performance.now();
            compSeq += 1;
            isTextareaComposing = false;
            compositionJustEndedInTask = true;
            lastPreeditText = '';
            lastCompositionEventAt = now;
            lastCompositionEndAt = now;
            lastCommittedText = typeof ev.data === 'string' && ev.data.length > 0
                ? ev.data
                : (ta.value.startsWith(taValueBeforeComposition) ? ta.value.slice(taValueBeforeComposition.length) : ta.value);
            const hasCommittedText = lastCommittedText.length > 0;
            suppressNextConfirmKeyAfterCe = hasCommittedText;

            window.clearTimeout(ceTaskResetTimer);
            ceTaskResetTimer = window.setTimeout(() => {
                ceTaskResetTimer = 0;
                compositionJustEndedInTask = false;
                if (
                    !isDisposed()
                    && ta.isConnected
                    && !term.options?.screenReaderMode
                    && !isTextareaComposing
                    && !isXtermComposing()
                    && !isXtermSendingComposition()
                    && ta.value.length > 0
                ) {
                    clearTextareaAndHelperPosition();
                    trace('trim-ta', 'timer');
                }
            }, 0);

            window.clearTimeout(confirmKeyTimer);
            confirmKeyTimer = 0;
            if (hasCommittedText) {
                confirmKeyTimer = window.setTimeout(() => {
                    confirmKeyTimer = 0;
                    suppressNextConfirmKeyAfterCe = false;
                }, POST_CE_CONFIRM_VETO_MS);
            }

            schedulePostCeTrim();
            trace('compend', 'compend', { len: lastCommittedText.length });
        }, { signal });

        ta.addEventListener('blur', () => {
            deadKeydownStreak = 0;
            lastPreeditText = '';
            const core = getCore(term);
            if (core) {
                core._keyDownSeen = false;
                core._keyPressHandled = false;
            }
            if ((isTextareaComposing || isXtermComposing()) && !isXtermSendingComposition()) {
                isTextareaComposing = false;
                resetXtermCompositionHelper();
            }
            schedulePostCeTrim();
        }, { signal });
    }

    // Pillar B: Custom key event handler (WebKit #165004 confirming Space/Enter, mid-comp Space/Enter, CapsLock, _keyDownSeen).
    function handleCustomKeyEvent(ev: KeyboardEvent): boolean {
        const now = performance.now();
        const core = getCore(term);

        // Rule B4: Clear _keyDownSeen after xterm._keyDown sets it for bare modifiers / CapsLock.
        if (ev.type === 'keydown' && (isBareModifierEvent(ev) || isCapsLockEvent(ev)) && core) {
            core._keyDownSeen = false;
        }

        // Rule B3: Veto CapsLock during composition (backports xterm 6.0 fix 0433fb8a to 5.5.0).
        if (ev.type === 'keydown' && isCapsLockEvent(ev) && (isTextareaComposing || isXtermComposing() || isXtermSendingComposition())) {
            trace('capslock-veto', ev.type, { kc: ev.keyCode, kind: 'caps', evComposing: ev.isComposing });
            return false;
        }

        if (isUnmodifiedSpace(ev) || isUnmodifiedEnter(ev)) {
            // Rule B1: Veto trailing confirming Space/Enter after compositionend (WebKit Bug #165004).
            const inPostCeWindow =
                (compositionJustEndedInTask && lastCommittedText.length > 0)
                || isXtermSendingComposition()
                || (suppressNextConfirmKeyAfterCe && now - lastCompositionEndAt <= POST_CE_CONFIRM_VETO_MS)
                || (ev.type === 'keypress' && now - lastPostCeVetoKeydownAt <= 15);
            if (inPostCeWindow) {
                if (ev.type === 'keydown') {
                    clearConfirmKeySuppression();
                    lastPostCeVetoKeydownAt = now;
                }
                ev.preventDefault();
                ev.stopPropagation();
                trace('post-ce-veto', ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: ev.isComposing });
                return false;
            }

            // Rule B2: Veto mid-composition Space/Enter without preventDefault() so macOS IME still commits.
            if ((isTextareaComposing || isXtermComposing()) && (hasVisiblePreedit() || now - lastCompositionEventAt <= 300)) {
                trace('mid-comp-veto', ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: ev.isComposing });
                return false;
            }
        }

        // Rule B5: Safe stale-composition heal (including stale .composition-view.active after Shift or >600ms idle).
        if (
            ev.type === 'keydown' && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)
            && !compositionJustEndedInTask && !isXtermSendingComposition()
            && !ev.isComposing && (isTextareaComposing || isXtermComposing())
        ) {
            const shiftedAfterComp = lastShiftKeyAt > lastCompositionEventAt;
            const staleNon229 =
                ev.keyCode !== 229
                && (!hasVisiblePreedit() || now - lastCompositionEventAt > 300 || shiftedAfterComp);
            const stale229 =
                ev.keyCode === 229
                && (
                    (!hasVisiblePreedit() && now - lastCompositionEventAt > 200)
                    || (isPrintableKeyEvent(ev) && (now - lastCompositionEventAt > 600 || shiftedAfterComp))
                );
            if (staleNon229 || stale229) {
                isTextareaComposing = false;
                resetXtermCompositionHelper();
                clearTextareaAndHelperPosition();
                trace('heal-leaked', ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: false });
                scheduleTraceUpload('heal-leaked');
            }
        }

        return true;
    }

    return {
        handleCustomKeyEvent,
        getSnapshot,
        flushTrace,
        dispose(): void {
            abortController.abort();
            window.clearTimeout(ceTaskResetTimer);
            window.clearTimeout(confirmKeyTimer);
            window.clearTimeout(postCeTrimTimer);
            window.clearTimeout(asyncRefocusTimer);
            window.clearTimeout(traceUploadTimer);
            ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = asyncRefocusTimer = traceUploadTimer = 0;
            for (const id of pendingTimers) window.clearTimeout(id);
            pendingTimers.clear();
            try { onDataDisposable.dispose(); } catch { /* ignore xterm dispose race */ }
        },
    };
}
