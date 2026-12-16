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

export interface TerminalImeControllerOptions {
    term: XtermTerminal;
    paneInnerEl: HTMLElement;
    isDisposed: () => boolean;
    sendInput: (chunk: string) => void;
}

export interface TerminalImeController {
    /** Return false to veto xterm handling of this keydown/keypress event (e.g. WebKit #165004 confirming Space/Enter, CapsLock mid-composition). */
    handleCustomKeyEvent: (ev: KeyboardEvent) => boolean;
    /** Clean up all timers, subscriptions, and DOM listeners. */
    dispose: () => void;
}

const POST_CE_ECHO_WINDOW_MS = 40;
const POST_CE_CONFIRM_VETO_MS = 25;
const POST_CE_TRIM_MS = 20;
const XTERM_KEY_DEDUP_MS = 20;
const XTERM_KEY_RECORD_MS = 25;
const DEAD_KEY_CHECK_MS = 40;
const ASYNC_RECOVERY_COOLDOWN_MS = 2000;
const MAX_TRACE_ENTRIES = 200;
const PRINTABLE_CODE_RE =
    /^(?:Key[A-Z]|Digit[0-9]|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash)$/;
const BARE_MOD_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta']);
const BARE_MOD_CODES = new Set([16, 17, 18, 91, 93]);

// Pillar D: Shared privacy-safe diagnostic ring buffer (never stores user text/characters).
const traceRing: ImeTraceEntry[] = [];
let traceInstalled = false;

function ensureTraceGlobal(): void {
    if (traceInstalled || typeof window === 'undefined') return;
    traceInstalled = true;
    (window as unknown as { __modelcatImeTrace?: { dump: () => ImeTraceEntry[]; clear: () => void } }).__modelcatImeTrace = {
        dump: () => traceRing.slice(),
        clear: () => { traceRing.length = 0; },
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
    const { term, paneInnerEl, isDisposed, sendInput } = opts;
    const ta = term.textarea ?? paneInnerEl.querySelector<HTMLTextAreaElement>('textarea.xterm-helper-textarea');
    const abortController = new AbortController();
    const { signal } = abortController;
    ensureTraceGlobal();

    let dataSeq = 0;
    let inputSeq = 0;
    let compSeq = 0;
    let isTextareaComposing = false;
    let compositionJustEndedInTask = false;
    let suppressNextConfirmKeyAfterCe = false;
    let lastCommittedText = '';
    let taValueBeforeComposition = '';
    let lastCompositionEventAt = 0;
    let lastCompositionEndAt = 0;
    let lastPostCeVetoKeydownAt = 0;
    let lastKeydownAt = 0;
    let lastKeydownKeyCode = 0;
    let lastDirectEmitAt = 0;
    let lastXtermKeyEmission: XtermKeyEmission | null = null;
    let deadKeydownStreak = 0;
    let lastAsyncRecoveryAt = 0;

    let ceTaskResetTimer = 0;
    let confirmKeyTimer = 0;
    let postCeTrimTimer = 0;
    let asyncRefocusRaf = 0;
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
            kc: info?.kc ?? 0,
            kind: info?.kind ?? '',
            it: info?.it ?? '',
            len: info?.len ?? 0,
            taLen: ta ? ta.value.length : 0,
            flags,
            action,
        });
        if (traceRing.length > MAX_TRACE_ENTRIES) traceRing.splice(0, traceRing.length - MAX_TRACE_ENTRIES);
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

    const onDataDisposable: XtermDisposable = term.onData(data => {
        const chunk = String(data || '');
        if (!chunk) return;
        dataSeq += 1;
        deadKeydownStreak = 0;
        const now = performance.now();
        if (!isXtermSendingComposition() && !compositionJustEndedInTask && lastKeydownKeyCode !== 229 && now - lastKeydownAt <= XTERM_KEY_RECORD_MS) {
            lastXtermKeyEmission = { text: chunk, at: now, consumed: false };
        }
        sendInput(chunk);
    });

    // Pillar A: Single-owner synchronous capture `insertText` handler on paneInnerEl (runs before xterm._inputEvent).
    paneInnerEl.addEventListener('input', (ev: Event) => {
        if (!ta || ev.target !== ta) return;
        inputSeq += 1;
        deadKeydownStreak = 0;
        const inputEv = ev as InputEvent;
        if (inputEv.inputType !== 'insertText') return;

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
        if (!inputEv.isComposing && (isTextareaComposing || isXtermComposing()) && !isXtermSendingComposition() && now - lastCompositionEventAt > 60) {
            isTextareaComposing = false;
            resetXtermCompositionHelper();
            trace('heal-leaked', 'input', { it: inputEv.inputType, len: text.length, evComposing: false });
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
        sendInput(text);
        clearTextareaAndHelperPosition();
        trace('direct-emit', 'input', { it: inputEv.inputType, len: text.length });
    }, { capture: true, signal });

    // Capture keydown for turn tracking, _keyPressHandled reset, and last-resort async TSM deadlock recovery.
    paneInnerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!ta || ev.target !== ta) return;
        const now = performance.now();
        lastKeydownAt = now;
        lastKeydownKeyCode = ev.keyCode;
        lastXtermKeyEmission = null;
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

        // Pillar C: Strictly last-resort async recovery after 2 consecutive completely dead printable keydowns.
        if (
            ev.repeat || ev.isComposing || !isPrintableKeyEvent(ev) || document.activeElement !== ta
            || isTextareaComposing || isXtermComposing() || isXtermSendingComposition() || compositionJustEndedInTask
            || now - lastCompositionEndAt <= 150 || now - lastDirectEmitAt <= 25
        ) {
            return;
        }
        const seqBefore = dataSeq;
        const inputBefore = inputSeq;
        const compBefore = compSeq;
        const valBefore = ta.value;
        const id = window.setTimeout(() => {
            pendingTimers.delete(id);
            if (isDisposed() || dataSeq !== seqBefore || inputSeq !== inputBefore || compSeq !== compBefore || ta.value !== valBefore) return;
            if (isTextareaComposing || isXtermComposing() || isXtermSendingComposition() || compositionJustEndedInTask) return;
            deadKeydownStreak += 1;
            const checkNow = performance.now();
            if (deadKeydownStreak >= 2 && checkNow - lastAsyncRecoveryAt >= ASYNC_RECOVERY_COOLDOWN_MS && document.activeElement === ta) {
                deadKeydownStreak = 0;
                lastAsyncRecoveryAt = checkNow;
                isTextareaComposing = false;
                resetXtermCompositionHelper();
                trace('async-refocus', 'timer');
                ta.blur();
                window.cancelAnimationFrame(asyncRefocusRaf);
                asyncRefocusRaf = window.requestAnimationFrame(() => {
                    asyncRefocusRaf = 0;
                    if (!isDisposed() && ta.isConnected && !document.querySelector('dialog[open]')) {
                        ta.focus({ preventScroll: true });
                    }
                });
            }
        }, DEAD_KEY_CHECK_MS);
        pendingTimers.add(id);
    }, { capture: true, signal });

    paneInnerEl.addEventListener('keyup', (ev: KeyboardEvent) => {
        if (!ta || ev.target !== ta) return;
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
            deadKeydownStreak = 0;
            isTextareaComposing = true;
            compositionJustEndedInTask = false;
            suppressNextConfirmKeyAfterCe = false;
            lastCommittedText = '';
            taValueBeforeComposition = ta.value;
            lastCompositionEventAt = performance.now();
            window.clearTimeout(ceTaskResetTimer);
            window.clearTimeout(confirmKeyTimer);
            window.clearTimeout(postCeTrimTimer);
            ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = 0;
        }, { signal });

        ta.addEventListener('compositionupdate', () => {
            compSeq += 1;
            deadKeydownStreak = 0;
            isTextareaComposing = true;
            lastCompositionEventAt = performance.now();
            window.clearTimeout(postCeTrimTimer);
            postCeTrimTimer = 0;
        }, { signal });

        ta.addEventListener('compositionend', (ev: CompositionEvent) => {
            const now = performance.now();
            compSeq += 1;
            deadKeydownStreak = 0;
            isTextareaComposing = false;
            compositionJustEndedInTask = true;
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

        // Rule B5: Safe stale-composition heal (only when genuinely orphaned).
        if (
            ev.type === 'keydown' && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)
            && !compositionJustEndedInTask && !isXtermSendingComposition()
            && !ev.isComposing && (isTextareaComposing || isXtermComposing())
        ) {
            const staleNon229 = ev.keyCode !== 229 && (!hasVisiblePreedit() || now - lastCompositionEventAt > 300);
            const stale229 = ev.keyCode === 229 && !hasVisiblePreedit() && now - lastCompositionEventAt > 200;
            if (staleNon229 || stale229) {
                isTextareaComposing = false;
                resetXtermCompositionHelper();
                trace('heal-leaked', ev.type, { kc: ev.keyCode === 229 ? 229 : 0, kind: classifyKeyKind(ev), evComposing: false });
            }
        }

        return true;
    }

    return {
        handleCustomKeyEvent,
        dispose(): void {
            abortController.abort();
            window.clearTimeout(ceTaskResetTimer);
            window.clearTimeout(confirmKeyTimer);
            window.clearTimeout(postCeTrimTimer);
            ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = 0;
            window.cancelAnimationFrame(asyncRefocusRaf);
            asyncRefocusRaf = 0;
            for (const id of pendingTimers) window.clearTimeout(id);
            pendingTimers.clear();
            try { onDataDisposable.dispose(); } catch { /* ignore xterm dispose race */ }
        },
    };
}
