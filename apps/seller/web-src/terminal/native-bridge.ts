import { SHORTCUT_ACTION_IDS, type PaneFocusDirection, type ShortcutActionId } from '../shortcuts';
import { makeTabKey, normalizeHostId, parseTabKey } from './hosts';
import { openTerminalExternalUrl } from './links';
import type {
    NativeActiveSessionRef,
    NativeShortcutBinding,
    NativeTerminalActionPayload,
    NativeTerminalCutoutRect,
    NativeTerminalSlotRect,
    NativeTerminalSyncPayload,
    TerminalContext,
    TerminalRendererPreference,
} from './types';
import { isDarkThemeActive } from './utils';

export const NATIVE_RENDERER_STORAGE_KEY = 'modelcat_terminal_renderer_v1';

const ALLOWED_NATIVE_HOST_ORIGINS = new Set([
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'null',
]);

const SHORTCUT_ACTIONS = new Set<ShortcutActionId>([
    'new_terminal_tab',
    'quick_launch',
    'jump_palette',
    'clear_terminal',
    'toggle_zoom',
    'split_right',
    'split_down',
    'zoom_in',
    'zoom_out',
    'zoom_reset',
    'prev_tab',
    'next_tab',
]);

function roundCoord(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 100) / 100;
}

function normalizeRendererPref(raw: unknown): TerminalRendererPreference | null {
    if (raw === 'native' || raw === 'web') return raw;
    return null;
}

function readStoredRendererPref(): TerminalRendererPreference {
    try {
        const stored = localStorage.getItem(NATIVE_RENDERER_STORAGE_KEY);
        if (stored === 'web') return 'web';
        if (stored === 'native') return 'native';
    } catch {
        // Ignore storage restrictions
    }
    return 'native';
}

function writeStoredRendererPref(pref: TerminalRendererPreference): void {
    try {
        localStorage.setItem(NATIVE_RENDERER_STORAGE_KEY, pref);
    } catch {
        // Ignore storage restrictions
    }
}

function decodeBase64ToBytes(rawBase64: string): Uint8Array<ArrayBuffer> | null {
    const cleaned = rawBase64
        .replace(/^data:[^;]+;base64,/i, '')
        .replace(/[\t\n\f\r ]+/g, '');
    if (!cleaned) return null;
    try {
        const binary = atob(cleaned);
        const buf = new ArrayBuffer(binary.length);
        const bytes = new Uint8Array(buf);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    } catch {
        return null;
    }
}

function parseSlotIndex(rawSlotId: unknown, rawSlotIndex: unknown): number {
    if (typeof rawSlotIndex === 'number' && Number.isInteger(rawSlotIndex) && rawSlotIndex >= 0) {
        return rawSlotIndex;
    }
    if (typeof rawSlotId === 'number' && Number.isInteger(rawSlotId) && rawSlotId >= 0) {
        return rawSlotId;
    }
    if (typeof rawSlotId === 'string') {
        const trimmed = rawSlotId.trim();
        const prefixed = /^slot-(\d+)$/.exec(trimmed);
        if (prefixed) return Number.parseInt(prefixed[1], 10);
        if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    }
    return -1;
}

function hasOpenPopoverElement(): boolean {
    try {
        return Boolean(document.querySelector('[popover]:popover-open'));
    } catch {
        return false;
    }
}

export function registerNativeBridge(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;
    const qlCardEl = dom.qlOverlayEl?.querySelector<HTMLElement>('.term-ql-card') ?? null;
    const jpCardEl = dom.jumpPaletteEl?.querySelector<HTMLElement>('.term-jp-card') ?? null;

    let nativeSupported = false;
    let rendererPref: TerminalRendererPreference = readStoredRendererPref();
    let nativeActive = false;
    let syncRafId = 0;
    let pendingForceSync = false;
    let lastSentSyncKey = '';
    let sessionActivitySyncTimer = 0;
    const observedSlotBodies = new Set<HTMLElement>();
    let slotResizeObserver: ResizeObserver | null = null;

    function postToParent(message: Record<string, unknown>): void {
        if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
            window.parent.postMessage(message, '*');
        }
    }

    function isNativeTerminalSupported(): boolean {
        return nativeSupported;
    }

    function getNativeRendererPreference(): TerminalRendererPreference {
        return nativeSupported ? rendererPref : 'web';
    }

    function isNativeRendererActive(): boolean {
        return nativeSupported && rendererPref === 'native' && !state.remoteMode;
    }

    function getFocusedNativeSlotIndex(): number {
        if (!actions.isMultiPane()) return 0;
        if (state.zoomedSlotIndex !== null) return state.zoomedSlotIndex;
        return state.focusedSlotIndex;
    }

    function getFocusedNativeSlotId(): string | null {
        const idx = getFocusedNativeSlotIndex();
        const sid = state.slotSessionIds[idx] ?? null;
        if (!sid || !state.tabs.has(sid)) return null;
        return `slot-${idx}`;
    }

    function measureFloatingCutout(el: HTMLElement | null): NativeTerminalCutoutRect | null {
        if (!el || el.hidden) return null;
        const rect = el.getBoundingClientRect();
        if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
            return null;
        }
        const padLeft = 10;
        const padRight = 10;
        const padTop = 6;
        const padBottom = 16;
        const x = roundCoord(Math.max(0, rect.left - padLeft));
        const y = roundCoord(Math.max(0, rect.top - padTop));
        const width = roundCoord(Math.max(0, rect.right + padRight - x));
        const height = roundCoord(Math.max(0, rect.bottom + padBottom - y));
        if (width < 4 || height < 4) return null;
        return { x, y, width, height, radius: 12 };
    }

    function measureModalCutout(el: HTMLElement | null, radius = 12): NativeTerminalCutoutRect | null {
        if (!el || el.hidden) return null;
        const rect = el.getBoundingClientRect();
        if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
            return null;
        }
        const x = Math.max(0, Math.floor(rect.left));
        const y = Math.max(0, Math.floor(rect.top));
        const width = Math.max(0, Math.ceil(rect.right) - x);
        const height = Math.max(0, Math.ceil(rect.bottom) - y);
        if (width < 4 || height < 4) return null;
        return { x, y, width, height, radius };
    }

    function hasUnmeasuredFloatingOverlay(): boolean {
        if (state.layoutMenuOpen && !measureFloatingCutout(dom.layoutMenuEl)) return true;
        if (state.newShellMenuOpen && !measureFloatingCutout(dom.newShellMenuEl)) return true;
        if (state.proxyPopoverOpen && !measureFloatingCutout(dom.proxyPopoverEl)) return true;
        if (state.quickLaunchOpen && !measureModalCutout(qlCardEl, 12)) return true;
        if (state.jumpPaletteOpen && !measureModalCutout(jpCardEl, 12)) return true;
        return false;
    }

    function collectOverlayCutouts(): NativeTerminalCutoutRect[] {
        const cutouts: NativeTerminalCutoutRect[] = [];
        if (state.layoutMenuOpen) {
            const c = measureFloatingCutout(dom.layoutMenuEl);
            if (c) cutouts.push(c);
        }
        if (state.newShellMenuOpen) {
            const c = measureFloatingCutout(dom.newShellMenuEl);
            if (c) cutouts.push(c);
        }
        if (state.proxyPopoverOpen) {
            const c = measureFloatingCutout(dom.proxyPopoverEl);
            if (c) cutouts.push(c);
        }
        if (state.quickLaunchOpen) {
            const card = measureModalCutout(qlCardEl, 12);
            if (card) cutouts.push(card);
            if (dom.qlModelPanel && !dom.qlModelPanel.hidden) {
                const panel = measureModalCutout(dom.qlModelPanel, 10);
                if (panel) cutouts.push(panel);
            }
        }
        if (state.jumpPaletteOpen) {
            const card = measureModalCutout(jpCardEl, 12);
            if (card) cutouts.push(card);
        }
        return cutouts;
    }

    function isNativeOverlayBlocked(): boolean {
        return Boolean(
            !state.isPageVisible
            || document.hidden
            || document.documentElement.dataset.windowHidden === 'true'
            || state.remoteMode
            || hasUnmeasuredFloatingOverlay()
            || state.previewController?.isLightboxOpen()
            || state.previewController?.isFullscreenOpen?.()
            || document.querySelector('dialog[open]')
            || dom.stageEl.dataset.imageDrop === 'true'
            || hasOpenPopoverElement()
        );
    }

    function collectVisibleNativeSlots(): NativeTerminalSlotRect[] {
        if (state.sessionsOrder.length === 0 || dom.stageEl.hidden) {
            return [];
        }
        const multi = actions.isMultiPane();
        const focusedSlotIdx = getFocusedNativeSlotIndex();
        const slots: NativeTerminalSlotRect[] = [];

        for (const node of state.slotNodes) {
            if (!multi && node.index !== 0) continue;
            if (node.slotEl.hidden) continue;
            if (multi) {
                if (state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== node.index) continue;
                if (state.zoomedSlotIndex === null && state.collapsedSlots.has(node.index)) continue;
            }
            const sessionId = state.slotSessionIds[node.index] ?? null;
            if (!sessionId) continue;
            const tab = state.tabs.get(sessionId);
            if (!tab || tab.disposed || tab.hostDisconnected) continue;

            let rect = node.bodyEl.getBoundingClientRect();
            if (rect.width < 4 || rect.height < 4) {
                rect = tab.paneInnerEl.getBoundingClientRect();
            }
            if (rect.width < 4 || rect.height < 4) continue;

            slots.push({
                slotId: `slot-${node.index}`,
                hostId: tab.hostId,
                sessionId: tab.remoteSessionId,
                x: roundCoord(Math.max(0, rect.left)),
                y: roundCoord(Math.max(0, rect.top)),
                width: roundCoord(rect.width),
                height: roundCoord(rect.height),
                focused: node.index === focusedSlotIdx,
                visible: true,
            });
        }
        return slots;
    }

    function collectActiveNativeSessions(): NativeActiveSessionRef[] {
        const refs: NativeActiveSessionRef[] = [];
        for (const tabKey of state.sessionsOrder) {
            const tab = state.tabs.get(tabKey);
            if (!tab || tab.disposed) continue;
            refs.push({
                hostId: tab.hostId,
                sessionId: tab.remoteSessionId,
            });
        }
        return refs;
    }

    function collectNativeShortcutBindings(): NativeShortcutBinding[] {
        const bindings: NativeShortcutBinding[] = [];
        const cfg = state.shortcutsConfig?.bindings;
        if (!cfg) return bindings;
        for (const action of SHORTCUT_ACTION_IDS) {
            const b = cfg[action];
            if (!b || typeof b.key !== 'string' || !b.key.trim()) continue;
            bindings.push({
                action,
                key: b.key.trim(),
                cmd: state.isMac ? Boolean(b.mod) : false,
                ctrl: state.isMac ? Boolean(b.ctrl) : Boolean(b.mod || b.ctrl),
                alt: Boolean(b.alt),
                shift: Boolean(b.shift),
            });
        }
        return bindings;
    }

    function flushNativeLayoutSync(force = false): void {
        if (!isNativeRendererActive()) return;
        actions.ensureInlineRenameAlive?.();
        const overlayBlocked = isNativeOverlayBlocked();
        const overlayDimmed = !overlayBlocked && (state.quickLaunchOpen || state.jumpPaletteOpen);
        const overlayCutouts = overlayBlocked ? [] : collectOverlayCutouts();
        const liveResizing = Boolean(
            dom.workspaceBodyEl?.dataset.previewResizing === 'true'
            || dom.stageEl.dataset.resizing === 'true'
        );
        const payload: NativeTerminalSyncPayload = {
            enabled: true,
            overlayBlocked,
            overlayDimmed,
            suspendFocus: Boolean(state.inlineRenameActive),
            overlayCutouts,
            theme: isDarkThemeActive() ? 'dark' : 'light',
            fontSize: state.currentTermFontSize,
            liveResizing,
            slots: collectVisibleNativeSlots(),
            activeSessionIds: [...state.sessionsOrder],
            activeSessions: collectActiveNativeSessions(),
            shortcuts: collectNativeShortcutBindings(),
        };
        const key = JSON.stringify(payload);
        if (!force && key === lastSentSyncKey) return;
        lastSentSyncKey = key;
        postToParent({ type: 'native-terminal-sync', payload });
    }

    function scheduleNativeLayoutSync(opts: { immediate?: boolean; force?: boolean } = {}): void {
        if (!isNativeRendererActive()) return;
        const blocked = isNativeOverlayBlocked();
        if (blocked || opts.immediate) {
            if (syncRafId) {
                cancelAnimationFrame(syncRafId);
                syncRafId = 0;
            }
            const force = Boolean(opts.force) || pendingForceSync;
            pendingForceSync = false;
            flushNativeLayoutSync(force);
            return;
        }
        if (opts.force) {
            pendingForceSync = true;
        }
        if (!syncRafId) {
            syncRafId = requestAnimationFrame(() => {
                syncRafId = 0;
                const force = pendingForceSync;
                pendingForceSync = false;
                flushNativeLayoutSync(force);
            });
        }
    }

    function focusNativeSlot(slotIdx: number): void {
        actions.ensureInlineRenameAlive?.();
        if (
            !isNativeRendererActive()
            || isNativeOverlayBlocked()
            || state.inlineRenameActive
            || state.quickLaunchOpen
            || state.jumpPaletteOpen
            || collectOverlayCutouts().length > 0
        ) return;
        if (slotIdx < 0 || slotIdx >= state.slotSessionIds.length) return;
        const sid = state.slotSessionIds[slotIdx];
        const tab = sid ? state.tabs.get(sid) : null;
        if (!tab) return;
        postToParent({
            type: 'native-terminal-focus',
            slotId: `slot-${slotIdx}`,
            hostId: tab.hostId,
            sessionId: tab.remoteSessionId,
        });
    }

    function sendNativeTerminalAction(payload: NativeTerminalActionPayload): boolean {
        if (!isNativeRendererActive()) return false;
        let outgoing: NativeTerminalActionPayload = payload;
        if (payload.sessionId) {
            const tab = state.tabs.get(payload.sessionId);
            if (tab) {
                outgoing = {
                    ...payload,
                    hostId: tab.hostId,
                    sessionId: tab.remoteSessionId,
                };
            } else if (!payload.hostId) {
                const parsed = parseTabKey(payload.sessionId);
                outgoing = {
                    ...payload,
                    hostId: parsed.hostId,
                    sessionId: parsed.sessionId,
                };
            }
        }
        postToParent({
            type: 'native-terminal-action',
            payload: outgoing,
        });
        return true;
    }

    function detachNativeTerminals(): void {
        if (syncRafId) {
            cancelAnimationFrame(syncRafId);
            syncRafId = 0;
        }
        pendingForceSync = false;
        lastSentSyncKey = '';
        postToParent({ type: 'native-terminal-detach-all' });
    }

    function observeNativeSlotBodies(): void {
        if (!slotResizeObserver) return;
        const activeBodies = new Set<HTMLElement>(state.slotNodes.map(n => n.bodyEl));
        for (const el of Array.from(observedSlotBodies)) {
            if (!activeBodies.has(el)) {
                slotResizeObserver.unobserve(el);
                observedSlotBodies.delete(el);
            }
        }
        for (const el of activeBodies) {
            if (!observedSlotBodies.has(el)) {
                slotResizeObserver.observe(el);
                observedSlotBodies.add(el);
            }
        }
    }

    function reconcileNativeRendererMode(): void {
        const nextActive = isNativeRendererActive();
        if (nextActive) {
            dom.stageEl.dataset.nativeRenderer = 'true';
            dom.root.dataset.nativeRenderer = 'true';
            if (document.body) document.body.dataset.nativeTerminal = 'true';
        } else {
            delete dom.stageEl.dataset.nativeRenderer;
            delete dom.root.dataset.nativeRenderer;
            if (document.body) delete document.body.dataset.nativeTerminal;
        }
        actions.syncAttentionToastPlacement?.();
        actions.renderLayoutMenuState?.();
        actions.syncWebFpsHud?.();

        if (nextActive === nativeActive) {
            if (nextActive) {
                observeNativeSlotBodies();
                scheduleNativeLayoutSync({ immediate: true });
            }
            return;
        }

        nativeActive = nextActive;
        for (const tab of state.tabs.values()) {
            actions.syncScrollToBottomButton?.(tab, nextActive ? { clearNewOutput: true } : undefined);
        }
        if (nextActive) {
            window.clearTimeout(state.resizeDebounceTimer);
            state.resizeDebounceTimer = 0;
            actions.syncTabStreams();
            observeNativeSlotBodies();
            scheduleNativeLayoutSync({ immediate: true, force: true });
            if (state.isPageVisible && !isNativeOverlayBlocked()) {
                const focusedIdx = getFocusedNativeSlotIndex();
                if (state.slotSessionIds[focusedIdx]) {
                    focusNativeSlot(focusedIdx);
                }
            }
        } else {
            detachNativeTerminals();
            actions.syncTabStreams();
            if (state.isPageVisible) {
                requestAnimationFrame(() => {
                    actions.fitVisibleTabs(true, true);
                    if (state.activeSessionId && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
                        actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
                    }
                });
            }
        }
    }

    function setNativeTerminalCapability(
        supported: boolean,
        incomingPref?: TerminalRendererPreference,
        incomingShowFpsHud?: boolean
    ): void {
        nativeSupported = Boolean(supported);
        const normalized = normalizeRendererPref(incomingPref);
        if (normalized) {
            rendererPref = normalized;
            writeStoredRendererPref(normalized);
        }
        if (typeof incomingShowFpsHud === 'boolean') {
            actions.setTerminalFpsHudEnabled?.(incomingShowFpsHud);
        }
        reconcileNativeRendererMode();
    }

    function setNativeRendererPreference(
        rawPref: unknown,
        opts: { notifyHost?: boolean } = {}
    ): void {
        const next = normalizeRendererPref(rawPref);
        if (!next) return;
        rendererPref = next;
        writeStoredRendererPref(next);
        if (opts.notifyHost !== false) {
            postToParent({
                type: 'native-terminal-renderer-pref',
                renderer: next,
            });
        }
        reconcileNativeRendererMode();
    }

    function scheduleSessionActivitySync(): void {
        if (sessionActivitySyncTimer) return;
        sessionActivitySyncTimer = window.setTimeout(() => {
            sessionActivitySyncTimer = 0;
            void actions.syncSessionsFromServer(true);
        }, 200);
    }

    function resolveEventTabKey(ev: Record<string, unknown>): string {
        const rawSessionId = typeof ev.sessionId === 'string'
            ? ev.sessionId
            : (typeof ev.session_id === 'string' ? ev.session_id : '');
        if (!rawSessionId) return '';
        const rawHost = ev.hostId ?? ev.host_id;
        if (typeof rawHost === 'string' && rawHost.trim()) {
            const key = makeTabKey(normalizeHostId(rawHost), rawSessionId);
            if (state.tabs.has(key)) return key;
            return key;
        }
        if (state.tabs.has(rawSessionId)) return rawSessionId;
        for (const tab of state.tabs.values()) {
            if (tab.remoteSessionId === rawSessionId) return tab.id;
        }
        return rawSessionId;
    }

    function handleNativeTerminalEvent(rawEvent: unknown): void {
        if (!rawEvent || typeof rawEvent !== 'object') return;
        const ev = rawEvent as Record<string, unknown>;
        const eventType = String(ev.type ?? ev.kind ?? '').trim();
        if (!eventType) return;

        switch (eventType) {
            case 'slot_focused': {
                actions.closeLayoutMenu(false);
                actions.closeNewShellMenu(false);
                actions.closeProxyPopover(false);
                let slotIdx = parseSlotIndex(ev.slotId ?? ev.slot_id, ev.slotIndex ?? ev.slot_index);
                const resolvedTabKey = resolveEventTabKey(ev);
                if (slotIdx < 0 && resolvedTabKey) {
                    slotIdx = state.slotSessionIds.indexOf(resolvedTabKey);
                }
                if (slotIdx >= 0 && slotIdx < actions.slotCount()) {
                    actions.focusSlot(slotIdx, false);
                }
                const ackId = resolvedTabKey || (slotIdx >= 0 ? state.slotSessionIds[slotIdx] : null);
                if (ackId) {
                    actions.acknowledgeSession(ackId);
                }
                return;
            }
            case 'open_url': {
                const url = typeof ev.url === 'string' ? ev.url : '';
                if (url) openTerminalExternalUrl(url);
                return;
            }
            case 'open_file': {
                const filePath = typeof ev.path === 'string'
                    ? ev.path
                    : (typeof ev.filePath === 'string'
                        ? ev.filePath
                        : (typeof ev.file_path === 'string' ? ev.file_path : ''));
                if (!filePath) return;
                const resolvedTabKey = resolveEventTabKey(ev) || null;
                const resolvedSessionId = resolvedTabKey ?? actions.getFocusedSessionIdForPreview();
                const tab = resolvedSessionId ? state.tabs.get(resolvedSessionId) : null;
                void state.previewController?.openFilePath(filePath, tab?.session.cwd ?? null, {
                    sessionId: resolvedSessionId,
                    returnTab: 'artifacts',
                    recordArtifact: true,
                });
                return;
            }
            case 'shortcut': {
                const action = String(ev.action ?? ev.shortcut ?? '').trim();
                if (!action) return;
                const sessionId = resolveEventTabKey(ev) || undefined;
                if (action === 'close_tab' || action === 'close_pane' || action === 'close_session') {
                    if (!actions.closeTopOpenGuestDialog() && !actions.closeTransientOverlay()) {
                        actions.closeFocusedSession();
                    }
                    return;
                }
                if (action === 'new_tab') {
                    actions.executeShortcutAction('new_terminal_tab', { sourceSessionId: sessionId });
                    return;
                }
                if (action.startsWith('tab_number:')) {
                    const tabIndex = Number.parseInt(action.slice('tab_number:'.length), 10);
                    if (Number.isInteger(tabIndex)) {
                        actions.switchToTabByNumber(tabIndex);
                    }
                    return;
                }
                if (action === 'tab_number' || action === 'switch_tab_n') {
                    const rawIdx = ev.tabIndex ?? ev.tab_index ?? ev.number ?? ev.index;
                    const tabIndex = typeof rawIdx === 'number' ? rawIdx : Number(rawIdx);
                    if (Number.isInteger(tabIndex)) {
                        actions.switchToTabByNumber(tabIndex);
                    }
                    return;
                }
                if (action.startsWith('pane_dir:')) {
                    const rawDir = action.slice('pane_dir:'.length).trim();
                    if (rawDir === 'left' || rawDir === 'right' || rawDir === 'up' || rawDir === 'down') {
                        actions.focusPaneInDirection(rawDir as PaneFocusDirection);
                    }
                    return;
                }
                if (action === 'pane_dir' || action === 'focus_pane_dir') {
                    const rawDir = String(ev.dir ?? ev.direction ?? '').trim();
                    if (rawDir === 'left' || rawDir === 'right' || rawDir === 'up' || rawDir === 'down') {
                        actions.focusPaneInDirection(rawDir as PaneFocusDirection);
                    }
                    return;
                }
                if (action === 'toggle_fps_hud') {
                    actions.toggleTerminalFpsHud?.({ notifyHost: true });
                    return;
                }
                if (action === 'find') {
                    const slotId = getFocusedNativeSlotId();
                    sendNativeTerminalAction({
                        slotId: slotId ?? undefined,
                        sessionId: sessionId ?? actions.getFocusedSessionIdForPreview() ?? undefined,
                        action: 'find',
                    });
                    return;
                }
                if (SHORTCUT_ACTIONS.has(action as ShortcutActionId)) {
                    actions.executeShortcutAction(action as ShortcutActionId, { sourceSessionId: sessionId });
                }
                return;
            }
            case 'paste_image': {
                const targetTabKey = resolveEventTabKey(ev) || actions.getFocusedSessionIdForPreview() || null;
                const rawBase64 = typeof ev.base64 === 'string'
                    ? ev.base64
                    : (typeof ev.pngBase64 === 'string'
                        ? ev.pngBase64
                        : (typeof ev.dataBase64 === 'string'
                            ? ev.dataBase64
                            : (typeof ev.data_base64 === 'string' ? ev.data_base64 : '')));
                if (rawBase64) {
                    const bytes = decodeBase64ToBytes(rawBase64);
                    if (!bytes || bytes.byteLength === 0) {
                        state.notify('剪贴板图片解码失败', 'error');
                        return;
                    }
                    const rawMime = typeof ev.mime === 'string' ? ev.mime.trim().toLowerCase() : '';
                    const mime = rawMime.startsWith('image/') ? rawMime : 'image/png';
                    const rawName = typeof ev.fileName === 'string'
                        ? ev.fileName.trim()
                        : (typeof ev.file_name === 'string' ? ev.file_name.trim() : '');
                    const fileName = rawName || 'clipboard-image.png';
                    const file = new File([bytes], fileName, { type: mime });
                    void state.previewController?.handleClipboardImageFile(file, { sessionId: targetTabKey });
                    return;
                }
                const filePath = typeof ev.filePath === 'string'
                    ? ev.filePath.trim()
                    : (typeof ev.file_path === 'string' ? ev.file_path.trim() : '');
                const alreadySent = Boolean(ev.alreadySent ?? ev.already_sent);
                if (filePath) {
                    const targetHostId = targetTabKey
                        ? parseTabKey(targetTabKey).hostId
                        : normalizeHostId(ev.hostId ?? ev.host_id);
                    if (alreadySent || targetHostId === 'local') {
                        // Already written locally and dispatched to the local PTY by host.
                        return;
                    }
                    state.notify('远端主机无法直接读取本机临时图片路径，请拖入图片上传');
                }
                return;
            }
            case 'paste_peek_action': {
                const action = typeof ev.action === 'string' ? ev.action.trim().toLowerCase() : '';
                if (!action) return;
                const resolvedTabKey = resolveEventTabKey(ev) || null;
                const rawPeekId = ev.peekId ?? ev.peek_id;
                const peekId = typeof rawPeekId === 'number' && Number.isFinite(rawPeekId)
                    ? rawPeekId
                    : undefined;
                state.previewController?.handleNativePastePeekAction?.(action, resolvedTabKey, peekId);
                return;
            }
            case 'session_activity': {
                const resolvedTabKey = resolveEventTabKey(ev) || null;
                scheduleSessionActivitySync();
                state.previewController?.onNativeSessionActivity?.(resolvedTabKey);
                return;
            }
        }
    }

    // --- Observers for continuous geometry & synchronous overlay Z-order ---
    if (typeof ResizeObserver !== 'undefined') {
        slotResizeObserver = new ResizeObserver(() => {
            if (isNativeRendererActive()) {
                scheduleNativeLayoutSync();
            }
        });
        slotResizeObserver.observe(dom.stageEl);
        if (dom.layoutMenuEl) slotResizeObserver.observe(dom.layoutMenuEl);
        if (dom.newShellMenuEl) slotResizeObserver.observe(dom.newShellMenuEl);
        if (dom.proxyPopoverEl) slotResizeObserver.observe(dom.proxyPopoverEl);
        if (qlCardEl) slotResizeObserver.observe(qlCardEl);
        if (dom.qlModelPanel) slotResizeObserver.observe(dom.qlModelPanel);
        if (jpCardEl) slotResizeObserver.observe(jpCardEl);
    }

    if (typeof MutationObserver === 'function') {
        const lightboxEl = document.getElementById('term-image-lightbox');
        if (lightboxEl) {
            new MutationObserver(() => {
                if (isNativeRendererActive()) {
                    scheduleNativeLayoutSync({ immediate: true });
                }
            }).observe(lightboxEl, {
                attributes: true,
                attributeFilter: ['hidden'],
            });
        }

        const fileFullscreenEl = document.getElementById('term-file-fullscreen');
        if (fileFullscreenEl) {
            new MutationObserver(() => {
                if (isNativeRendererActive()) {
                    scheduleNativeLayoutSync({ immediate: true });
                }
            }).observe(fileFullscreenEl, {
                attributes: true,
                attributeFilter: ['hidden'],
            });
        }

        if (document.body) {
            new MutationObserver(records => {
                if (!isNativeRendererActive()) return;
                for (const rec of records) {
                    if (rec.target instanceof HTMLDialogElement) {
                        scheduleNativeLayoutSync({ immediate: true });
                        return;
                    }
                }
            }).observe(document.body, {
                subtree: true,
                attributes: true,
                attributeFilter: ['open'],
            });
        }

        new MutationObserver(() => {
            if (isNativeRendererActive()) {
                scheduleNativeLayoutSync({ immediate: true });
            }
        }).observe(dom.stageEl, {
            attributes: true,
            attributeFilter: ['data-image-drop'],
        });
    }

    window.addEventListener('resize', () => {
        if (isNativeRendererActive()) {
            scheduleNativeLayoutSync();
        }
    });

    window.addEventListener('message', event => {
        const isEmbeddedFrame = window.self !== window.top;
        if (isEmbeddedFrame) {
            if (event.source !== window.parent) return;
        } else if (event.source !== window && event.source !== window.parent) {
            return;
        }
        const originAllowed = ALLOWED_NATIVE_HOST_ORIGINS.has(event.origin)
            || event.origin === window.location.origin;
        if (!originAllowed) return;
        const msg = event.data as Record<string, unknown> | null | undefined;
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'native-terminal-capability') {
            setNativeTerminalCapability(
                Boolean(msg.supported),
                normalizeRendererPref(msg.renderer) ?? undefined,
                typeof msg.showFpsHud === 'boolean' ? msg.showFpsHud : undefined
            );
        } else if (msg.type === 'native-terminal-renderer') {
            const next = normalizeRendererPref(msg.renderer);
            if (next) {
                setNativeRendererPreference(next, { notifyHost: false });
            }
        } else if (msg.type === 'terminal-fps-hud') {
            actions.setTerminalFpsHudEnabled?.(Boolean(msg.enabled));
        } else if (msg.type === 'native-terminal-event') {
            handleNativeTerminalEvent(msg.event);
        }
    });

    actions.isNativeTerminalSupported = isNativeTerminalSupported;
    actions.getNativeRendererPreference = getNativeRendererPreference;
    actions.isNativeRendererActive = isNativeRendererActive;
    actions.getFocusedNativeSlotId = getFocusedNativeSlotId;
    actions.isNativeOverlayBlocked = isNativeOverlayBlocked;
    actions.setNativeTerminalCapability = setNativeTerminalCapability;
    actions.setNativeRendererPreference = setNativeRendererPreference;
    actions.reconcileNativeRendererMode = reconcileNativeRendererMode;
    actions.observeNativeSlotBodies = observeNativeSlotBodies;
    actions.scheduleNativeLayoutSync = scheduleNativeLayoutSync;
    actions.focusNativeSlot = focusNativeSlot;
    actions.sendNativeTerminalAction = sendNativeTerminalAction;
    actions.detachNativeTerminals = detachNativeTerminals;
    actions.handleNativeTerminalEvent = handleNativeTerminalEvent;
}
