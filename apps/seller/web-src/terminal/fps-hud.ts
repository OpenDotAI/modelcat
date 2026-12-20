import type { XtermDisposable } from '../types';
import type { TabEntry, TerminalContext } from './types';

export const TERMINAL_FPS_HUD_STORAGE_KEY = 'modelcat_terminal_fps_hud_v1';
export const DEFAULT_FPS_WINDOW_MS = 1000;
export const DEFAULT_FPS_REFRESH_MS = 250;

export interface FrameScheduler {
    now: () => number;
    requestFrame: (cb: () => void) => number;
    cancelFrame: (id: number) => void;
}

export function formatWebFpsHudText(fps: number): string {
    const safeFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 0;
    return `网页 ${safeFps} FPS`;
}

export interface ShortcutKeyLike {
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    code?: string;
    key?: string;
}

export function isToggleFpsHudShortcut(ev: ShortcutKeyLike, isMac: boolean): boolean {
    const modMatches = isMac
        ? ev.metaKey && ev.altKey && !ev.ctrlKey && !ev.shiftKey
        : ev.ctrlKey && ev.altKey && !ev.metaKey && !ev.shiftKey;
    if (!modMatches) return false;
    return ev.code === 'KeyF' || (typeof ev.key === 'string' && ev.key.toLowerCase() === 'f');
}

export class SlidingWindowFpsCounter {
    private readonly windowMs: number;
    private readonly timestamps: number[] = [];
    private head = 0;

    constructor(windowMs = DEFAULT_FPS_WINDOW_MS) {
        this.windowMs = Math.max(1, windowMs);
    }

    recordFrame(nowMs: number): void {
        if (!Number.isFinite(nowMs)) return;
        this.timestamps.push(nowMs);
        this.prune(nowMs);
    }

    getFps(nowMs: number): number {
        if (!Number.isFinite(nowMs)) return 0;
        this.prune(nowMs);
        return this.timestamps.length - this.head;
    }

    reset(): void {
        this.timestamps.length = 0;
        this.head = 0;
    }

    private prune(nowMs: number): void {
        const cutoff = nowMs - this.windowMs;
        while (this.head < this.timestamps.length && this.timestamps[this.head] < cutoff) {
            this.head += 1;
        }
        if (this.head > 64 && this.head * 2 >= this.timestamps.length) {
            this.timestamps.splice(0, this.head);
            this.head = 0;
        }
    }
}

export class CoalescedFrameFpsTracker {
    private readonly counter: SlidingWindowFpsCounter;
    private readonly scheduler: FrameScheduler;
    private pendingRafId = 0;
    private dirtyInCurrentFrame = false;

    constructor(scheduler: FrameScheduler, windowMs = DEFAULT_FPS_WINDOW_MS) {
        this.counter = new SlidingWindowFpsCounter(windowMs);
        this.scheduler = scheduler;
    }

    notifyRender(): void {
        this.dirtyInCurrentFrame = true;
        if (this.pendingRafId !== 0) return;
        this.pendingRafId = this.scheduler.requestFrame(() => {
            this.pendingRafId = 0;
            if (!this.dirtyInCurrentFrame) return;
            this.dirtyInCurrentFrame = false;
            this.counter.recordFrame(this.scheduler.now());
        });
    }

    getFps(nowMs = this.scheduler.now()): number {
        return this.counter.getFps(nowMs);
    }

    format(nowMs = this.scheduler.now()): string {
        return formatWebFpsHudText(this.getFps(nowMs));
    }

    reset(): void {
        if (this.pendingRafId !== 0) {
            this.scheduler.cancelFrame(this.pendingRafId);
            this.pendingRafId = 0;
        }
        this.dirtyInCurrentFrame = false;
        this.counter.reset();
    }
}

interface TabFpsHudAttachment {
    tab: TabEntry;
    tracker: CoalescedFrameFpsTracker;
    renderDisposable: XtermDisposable | null;
    pillEl: HTMLDivElement;
    lastText: string;
}

function readStandaloneFpsHudPref(): boolean {
    try {
        if (typeof window === 'undefined' || window.self !== window.top) {
            return false;
        }
        return localStorage.getItem(TERMINAL_FPS_HUD_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

export function registerFpsHud(ctx: TerminalContext): void {
    const { state, actions } = ctx;

    let showFpsHud = readStandaloneFpsHudPref();
    let refreshTimer = 0;
    const attachments = new Map<string, TabFpsHudAttachment>();

    const browserScheduler: FrameScheduler = {
        now: () => performance.now(),
        requestFrame: cb => window.requestAnimationFrame(() => cb()),
        cancelFrame: id => window.cancelAnimationFrame(id),
    };

    function stopRefreshTimer(): void {
        if (refreshTimer) {
            window.clearInterval(refreshTimer);
            refreshTimer = 0;
        }
    }

    function detachTabWebFpsHud(sessionId: string): void {
        const att = attachments.get(sessionId);
        if (!att) return;
        attachments.delete(sessionId);
        att.tracker.reset();
        try {
            att.renderDisposable?.dispose();
        } catch {
            // Ignore disposal errors on already-disposed xterm instances
        }
        att.pillEl.remove();
        if (attachments.size === 0) {
            stopRefreshTimer();
        }
    }

    function detachAllWebFpsHuds(): void {
        for (const sid of Array.from(attachments.keys())) {
            detachTabWebFpsHud(sid);
        }
        stopRefreshTimer();
    }

    function refreshAllPills(): void {
        if (attachments.size === 0) {
            stopRefreshTimer();
            return;
        }
        const nowMs = browserScheduler.now();
        for (const [sid, att] of attachments.entries()) {
            if (att.tab.disposed || !att.pillEl.isConnected) {
                detachTabWebFpsHud(sid);
                continue;
            }
            const nextText = att.tracker.format(nowMs);
            if (nextText !== att.lastText) {
                att.lastText = nextText;
                att.pillEl.textContent = nextText;
            }
        }
    }

    function ensureRefreshTimer(): void {
        if (refreshTimer || attachments.size === 0) return;
        refreshTimer = window.setInterval(refreshAllPills, DEFAULT_FPS_REFRESH_MS);
    }

    function attachTabWebFpsHud(tab: TabEntry): void {
        const existing = attachments.get(tab.id);
        if (existing) {
            if (existing.tab === tab && existing.pillEl.parentElement === tab.paneEl) {
                return;
            }
            detachTabWebFpsHud(tab.id);
        }
        if (tab.disposed || !tab.term) return;

        const tracker = new CoalescedFrameFpsTracker(browserScheduler, DEFAULT_FPS_WINDOW_MS);
        const renderDisposable = tab.term.onRender?.(() => {
            tracker.notifyRender();
        }) ?? null;

        const pillEl = document.createElement('div');
        pillEl.className = 'term-fps-hud';
        pillEl.setAttribute('aria-hidden', 'true');
        const initialText = formatWebFpsHudText(0);
        pillEl.textContent = initialText;
        tab.paneEl.append(pillEl);

        attachments.set(tab.id, {
            tab,
            tracker,
            renderDisposable,
            pillEl,
            lastText: initialText,
        });
    }

    function isWebFpsHudActive(): boolean {
        const windowVisible = typeof actions.isWindowVisible === 'function'
            ? actions.isWindowVisible()
            : !document.hidden;
        return Boolean(
            showFpsHud
            && !actions.isNativeRendererActive()
            && !state.remoteMode
            && state.isPageVisible
            && windowVisible
        );
    }

    function syncWebFpsHud(): void {
        if (!isWebFpsHudActive()) {
            detachAllWebFpsHuds();
            return;
        }

        const displayedIds = new Set(actions.displayedSessionIds());
        for (const sid of Array.from(attachments.keys())) {
            const tab = state.tabs.get(sid);
            if (!displayedIds.has(sid) || !tab || tab.disposed || !tab.term) {
                detachTabWebFpsHud(sid);
            }
        }

        for (const sid of displayedIds) {
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed || !tab.term) continue;
            attachTabWebFpsHud(tab);
        }

        if (attachments.size > 0) {
            ensureRefreshTimer();
        } else {
            stopRefreshTimer();
        }
    }

    function writeStandaloneFpsHudPref(enabled: boolean): void {
        try {
            if (typeof window !== 'undefined' && window.self === window.top) {
                localStorage.setItem(TERMINAL_FPS_HUD_STORAGE_KEY, enabled ? 'true' : 'false');
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function notifyHostFpsHudToggle(enabled: boolean): void {
        if (
            typeof window !== 'undefined'
            && window.parent
            && window.parent !== window
            && typeof window.parent.postMessage === 'function'
        ) {
            window.parent.postMessage({ type: 'terminal-fps-hud-toggle', enabled }, '*');
        }
    }

    function isTerminalFpsHudEnabled(): boolean {
        return showFpsHud;
    }

    function setTerminalFpsHudEnabled(
        enabled: boolean,
        opts: { notifyHost?: boolean } = {}
    ): void {
        const next = Boolean(enabled);
        showFpsHud = next;
        writeStandaloneFpsHudPref(next);
        if (opts.notifyHost) {
            notifyHostFpsHudToggle(next);
        }
        syncWebFpsHud();
        actions.renderLayoutMenuState?.();
    }

    function toggleTerminalFpsHud(opts: { notifyHost?: boolean } = {}): void {
        setTerminalFpsHudEnabled(!showFpsHud, opts);
    }

    actions.isTerminalFpsHudEnabled = isTerminalFpsHudEnabled;
    actions.setTerminalFpsHudEnabled = setTerminalFpsHudEnabled;
    actions.toggleTerminalFpsHud = toggleTerminalFpsHud;
    actions.syncWebFpsHud = syncWebFpsHud;
    actions.detachTabWebFpsHud = detachTabWebFpsHud;
}
