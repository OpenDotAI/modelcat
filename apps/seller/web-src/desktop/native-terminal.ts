import { resolveAppearanceTheme } from './appearance';
import { byId, guest, invoke } from './dom';
import { getDockingState } from './docking';
import { isHostVisible, sendToGuest } from './guest-bridge';
import { getCurrentPage } from './navigation';
import { shortcutsState } from './shortcuts';
import { desktopState, usesGuest } from './state';
import type { NativeTerminalCutoutRect } from './types';

export type { NativeTerminalCutoutRect } from './types';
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
    visible: boolean;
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

export interface NativeTerminalSyncPayload {
    enabled: boolean;
    overlayBlocked: boolean;
    overlayDimmed?: boolean;
    suspendFocus?: boolean;
    overlayCutouts?: NativeTerminalCutoutRect[];
    controlBaseUrl: string;
    controlToken: string;
    theme: 'dark' | 'light';
    fontSize: number;
    showFpsHud: boolean;
    liveResizing?: boolean;
    seq?: number;
    slots: NativeTerminalSlotRect[];
    activeSessionIds?: string[];
    activeSessions?: NativeActiveSessionRef[];
    shortcuts?: NativeShortcutBinding[];
}

export interface GuestNativeTerminalSyncData {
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

const NATIVE_RENDERER_STORAGE_KEY = 'modelcat_terminal_renderer_v1';
const TERMINAL_FPS_HUD_STORAGE_KEY = 'modelcat_terminal_fps_hud_v1';

let nativeTerminalSupported = false;
let hostRendererPref: TerminalRendererPreference = 'native';
let hostShowFpsHud = false;
let lastGuestSync: GuestNativeTerminalSyncData | null = null;
let lastSentSyncKey = '';
let syncSeq = 0;
let syncInFlight = false;
let pendingSyncPayload: NativeTerminalSyncPayload | null = null;
let pendingDetachAll = false;
let hostOverlayObserver: MutationObserver | null = null;
let hostGuestResizeObserver: ResizeObserver | null = null;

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
        // Ignore storage errors
    }
    return 'native';
}

function writeStoredRendererPref(pref: TerminalRendererPreference): void {
    try {
        localStorage.setItem(NATIVE_RENDERER_STORAGE_KEY, pref);
    } catch {
        // Ignore storage errors
    }
}

function readStoredFpsHudPref(): boolean {
    try {
        return localStorage.getItem(TERMINAL_FPS_HUD_STORAGE_KEY) === 'true';
    } catch {
        return false;
    }
}

function writeStoredFpsHudPref(enabled: boolean): void {
    try {
        localStorage.setItem(TERMINAL_FPS_HUD_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
        // Ignore storage errors
    }
}

export function isNativeTerminalSupported(): boolean {
    return nativeTerminalSupported;
}

export function getHostTerminalRendererPref(): TerminalRendererPreference {
    return nativeTerminalSupported ? hostRendererPref : 'web';
}

export function isHostNativeTerminalActive(): boolean {
    return nativeTerminalSupported && hostRendererPref === 'native';
}

export function getHostTerminalFpsHudEnabled(): boolean {
    return hostShowFpsHud;
}

export function syncHostTerminalFpsHudUi(): void {
    const toggle = byId<HTMLInputElement>('terminal-fps-hud');
    if (toggle) {
        toggle.checked = hostShowFpsHud;
        toggle.disabled = false;
    }
}

export function syncHostTerminalRendererUi(): void {
    const row = byId('native-terminal-renderer-row');
    const fieldset = byId<HTMLFieldSetElement>('native-terminal-renderer');
    if (row) {
        row.hidden = !nativeTerminalSupported;
    }
    if (fieldset) {
        fieldset.disabled = !nativeTerminalSupported;
        const radio = fieldset.querySelector<HTMLInputElement>(
            `input[name="native-terminal-renderer"][value="${hostRendererPref}"]`
        );
        if (radio) radio.checked = true;
    }
}

export function sendNativeTerminalCapabilityToGuest(): void {
    if (!desktopState.guestReady) return;
    sendToGuest({
        type: 'native-terminal-capability',
        supported: nativeTerminalSupported,
        renderer: nativeTerminalSupported ? hostRendererPref : 'web',
        showFpsHud: hostShowFpsHud,
    });
}

const MAX_OVERLAY_CUTOUTS = 16;

export function collectHostOverlayCutouts(): NativeTerminalCutoutRect[] {
    if (!desktopState.sshMenuOpen) return [];
    const menu = byId('sidebar-host-menu');
    if (!menu || menu.hidden) return [];
    const rect = menu.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
        return [];
    }
    const padLeft = 10;
    const padRight = 14;
    const padTop = 6;
    const padBottom = 18;
    const x = roundCoord(Math.max(0, rect.left - padLeft));
    const y = roundCoord(Math.max(0, rect.top - padTop));
    const width = roundCoord(Math.max(0, rect.right + padRight - x));
    const height = roundCoord(Math.max(0, rect.bottom + padBottom - y));
    if (width < 4 || height < 4) return [];
    return [{ x, y, width, height, radius: 12 }];
}

function translateAndMergeOverlayCutouts(
    guestCutouts?: readonly NativeTerminalCutoutRect[]
): NativeTerminalCutoutRect[] {
    const merged: NativeTerminalCutoutRect[] = [];
    // Prioritize desktop host cutouts ahead of guest cutouts so an untrusted SSH guest
    // can never starve #sidebar-host-menu out of the MAX_OVERLAY_CUTOUTS cap.
    for (const hostCutout of collectHostOverlayCutouts()) {
        if (merged.length >= MAX_OVERLAY_CUTOUTS) break;
        merged.push(hostCutout);
    }
    if (guestCutouts && guestCutouts.length > 0 && merged.length < MAX_OVERLAY_CUTOUTS) {
        const guestRect = guest?.getBoundingClientRect();
        const offsetX = guestRect && Number.isFinite(guestRect.left) ? guestRect.left : 0;
        const offsetY = guestRect && Number.isFinite(guestRect.top) ? guestRect.top : 0;
        for (const item of guestCutouts) {
            if (merged.length >= MAX_OVERLAY_CUTOUTS) break;
            const rawX = Number(item.x);
            const rawY = Number(item.y);
            const rawW = Number(item.width);
            const rawH = Number(item.height);
            if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawW) || !Number.isFinite(rawH)) {
                continue;
            }
            const width = roundCoord(Math.max(0, rawW));
            const height = roundCoord(Math.max(0, rawH));
            if (width < 4 || height < 4) continue;
            const rawRadius = Number(item.radius);
            const radius = Number.isFinite(rawRadius) ? roundCoord(Math.max(0, Math.min(24, rawRadius))) : 0;
            merged.push({
                x: roundCoord(Math.max(0, rawX + offsetX)),
                y: roundCoord(Math.max(0, rawY + offsetY)),
                width,
                height,
                ...(radius > 0 ? { radius } : {}),
            });
        }
    }
    return merged;
}

export function computeHostOverlayBlocked(guestBlocked = false): boolean {
    const activeSshDisconnectedAndHostingGuest = Boolean(
        desktopState.activeSshHost?.disconnected
        && desktopState.guestOrigin === desktopState.activeSshHost.origin
    );
    const unmeasuredSshMenu = desktopState.sshMenuOpen && collectHostOverlayCutouts().length === 0;
    return Boolean(
        guestBlocked
        || !desktopState.guestReady
        || getCurrentPage() !== 'terminal'
        || !usesGuest(getCurrentPage())
        || !isHostVisible()
        || unmeasuredSshMenu
        || Boolean(document.querySelector('dialog[open]'))
        || getDockingState() !== 'idle'
        || Boolean(desktopState.workspaceArrival)
        || desktopState.sshBusy
        || desktopState.stopping
        || activeSshDisconnectedAndHostingGuest
    );
}

function resolveActiveControlTarget(): { controlBaseUrl: string; controlToken: string } {
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
        return {
            controlBaseUrl: desktopState.activeSshHost.origin || '',
            controlToken: desktopState.activeSshHost.token || '',
        };
    }
    return {
        controlBaseUrl: desktopState.targetInfo?.active_url || desktopState.guestOrigin || '',
        controlToken: desktopState.targetInfo?.token || '',
    };
}

function translateSlotsToDesktopViewport(
    slots: readonly NativeTerminalSlotRect[]
): NativeTerminalSlotRect[] {
    const guestRect = guest?.getBoundingClientRect();
    const offsetX = guestRect && Number.isFinite(guestRect.left) ? guestRect.left : 0;
    const offsetY = guestRect && Number.isFinite(guestRect.top) ? guestRect.top : 0;
    const translated: NativeTerminalSlotRect[] = [];
    for (const slot of slots) {
        const width = roundCoord(Math.max(0, Number(slot.width) || 0));
        const height = roundCoord(Math.max(0, Number(slot.height) || 0));
        if (width < 4 || height < 4) continue;
        translated.push({
            slotId: String(slot.slotId || ''),
            ...(typeof slot.hostId === 'string' && slot.hostId.trim() ? { hostId: slot.hostId.trim() } : {}),
            sessionId: String(slot.sessionId || ''),
            x: roundCoord(Math.max(0, (Number(slot.x) || 0) + offsetX)),
            y: roundCoord(Math.max(0, (Number(slot.y) || 0) + offsetY)),
            width,
            height,
            focused: Boolean(slot.focused),
            visible: slot.visible !== false,
        });
    }
    return translated;
}

function parseGuestSyncData(raw: unknown): GuestNativeTerminalSyncData | null {
    if (!raw || typeof raw !== 'object') return null;
    const rec = raw as Record<string, unknown>;
    const rawSlots = Array.isArray(rec.slots) ? rec.slots : [];
    const slots: NativeTerminalSlotRect[] = [];
    for (const item of rawSlots) {
        if (!item || typeof item !== 'object') continue;
        const s = item as Record<string, unknown>;
        const slotId = typeof s.slotId === 'string' ? s.slotId : '';
        const sessionId = typeof s.sessionId === 'string' ? s.sessionId : '';
        const hostId = typeof s.hostId === 'string' && s.hostId.trim() ? s.hostId.trim() : undefined;
        if (!slotId || !sessionId) continue;
        slots.push({
            slotId,
            ...(hostId ? { hostId } : {}),
            sessionId,
            x: Number(s.x) || 0,
            y: Number(s.y) || 0,
            width: Number(s.width) || 0,
            height: Number(s.height) || 0,
            focused: Boolean(s.focused),
            visible: s.visible !== false,
        });
    }
    const theme = rec.theme === 'light' || rec.theme === 'dark'
        ? rec.theme
        : resolveAppearanceTheme(desktopState.savedAppearance);
    const fontSize = typeof rec.fontSize === 'number' && Number.isFinite(rec.fontSize)
        ? rec.fontSize
        : shortcutsState.terminalFontSize;
    let activeSessionIds: string[] | undefined;
    if (Array.isArray(rec.activeSessionIds)) {
        const seen = new Set<string>();
        activeSessionIds = [];
        for (const item of rec.activeSessionIds) {
            if (typeof item === 'string' && item && !seen.has(item)) {
                seen.add(item);
                activeSessionIds.push(item);
            }
        }
    }
    let activeSessions: NativeActiveSessionRef[] | undefined;
    if (Array.isArray(rec.activeSessions)) {
        activeSessions = [];
        for (const item of rec.activeSessions) {
            if (!item || typeof item !== 'object') continue;
            const ref = item as Record<string, unknown>;
            const sid = typeof ref.sessionId === 'string' ? ref.sessionId.trim() : '';
            if (!sid) continue;
            const hid = typeof ref.hostId === 'string' && ref.hostId.trim() ? ref.hostId.trim() : undefined;
            activeSessions.push({ ...(hid ? { hostId: hid } : {}), sessionId: sid });
        }
    }
    let shortcuts: NativeShortcutBinding[] | undefined;
    if (Array.isArray(rec.shortcuts)) {
        shortcuts = [];
        for (const item of rec.shortcuts) {
            if (!item || typeof item !== 'object') continue;
            const b = item as Record<string, unknown>;
            const action = typeof b.action === 'string' ? b.action.trim() : '';
            const key = typeof b.key === 'string' ? b.key.trim() : '';
            if (!action || !key) continue;
            shortcuts.push({
                action,
                key,
                cmd: Boolean(b.cmd),
                ctrl: Boolean(b.ctrl),
                alt: Boolean(b.alt),
                shift: Boolean(b.shift),
            });
        }
    }
    let overlayCutouts: NativeTerminalCutoutRect[] | undefined;
    if (Array.isArray(rec.overlayCutouts)) {
        overlayCutouts = [];
        for (const item of rec.overlayCutouts) {
            if (overlayCutouts.length >= MAX_OVERLAY_CUTOUTS) break;
            if (!item || typeof item !== 'object') continue;
            const c = item as Record<string, unknown>;
            const x = Number(c.x);
            const y = Number(c.y);
            const width = Number(c.width);
            const height = Number(c.height);
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
                continue;
            }
            if (x < 0 || y < 0 || width < 4 || height < 4) continue;
            const rawRadius = Number(c.radius);
            const radius = Number.isFinite(rawRadius) ? Math.max(0, Math.min(24, rawRadius)) : 0;
            overlayCutouts.push({
                x: roundCoord(x),
                y: roundCoord(y),
                width: roundCoord(width),
                height: roundCoord(height),
                ...(radius > 0 ? { radius: roundCoord(radius) } : {}),
            });
        }
    }
    return {
        enabled: rec.enabled !== false,
        overlayBlocked: Boolean(rec.overlayBlocked),
        overlayDimmed: Boolean(rec.overlayDimmed),
        suspendFocus: Boolean(rec.suspendFocus),
        ...(overlayCutouts !== undefined ? { overlayCutouts } : {}),
        theme,
        fontSize,
        liveResizing: Boolean(rec.liveResizing),
        slots,
        ...(activeSessionIds !== undefined ? { activeSessionIds } : {}),
        ...(activeSessions !== undefined ? { activeSessions } : {}),
        ...(shortcuts !== undefined ? { shortcuts } : {}),
    };
}

function flushSyncQueue(): void {
    if (syncInFlight) return;
    const nextDetach = pendingDetachAll && !pendingSyncPayload;
    const nextPayload = pendingSyncPayload;
    if (!nextDetach && !nextPayload) return;

    syncInFlight = true;
    if (nextPayload) {
        pendingSyncPayload = null;
        pendingDetachAll = false;
        void invoke('host_native_terminal_sync_layout', { payload: nextPayload })
            .catch(() => {})
            .finally(() => {
                syncInFlight = false;
                flushSyncQueue();
            });
        return;
    }

    pendingDetachAll = false;
    void invoke('host_native_terminal_detach_all')
        .catch(() => {})
        .finally(() => {
            syncInFlight = false;
            flushSyncQueue();
        });
}

function dispatchSyncPayload(payload: NativeTerminalSyncPayload, force = false): void {
    if (!nativeTerminalSupported) return;
    const key = JSON.stringify(payload);
    if (!force && key === lastSentSyncKey) return;
    lastSentSyncKey = key;
    syncSeq += 1;
    pendingDetachAll = false;
    pendingSyncPayload = {
        ...payload,
        seq: syncSeq,
    };
    flushSyncQueue();
}

export function handleGuestNativeTerminalSync(rawPayload: unknown): void {
    const parsed = parseGuestSyncData(rawPayload);
    if (!parsed) return;
    lastGuestSync = parsed;
    if (!nativeTerminalSupported) return;
    const { controlBaseUrl, controlToken } = resolveActiveControlTarget();
    const overlayBlocked = computeHostOverlayBlocked(parsed.overlayBlocked);
    const overlayDimmed = !overlayBlocked && Boolean(parsed.overlayDimmed);
    const overlayCutouts = overlayBlocked ? [] : translateAndMergeOverlayCutouts(parsed.overlayCutouts);
    const payload: NativeTerminalSyncPayload = {
        enabled: parsed.enabled && hostRendererPref === 'native',
        overlayBlocked,
        overlayDimmed,
        suspendFocus: Boolean(parsed.suspendFocus),
        overlayCutouts,
        controlBaseUrl,
        controlToken,
        theme: parsed.theme,
        fontSize: parsed.fontSize,
        showFpsHud: hostShowFpsHud,
        liveResizing: Boolean(parsed.liveResizing),
        slots: translateSlotsToDesktopViewport(parsed.slots),
        ...(parsed.activeSessionIds !== undefined ? { activeSessionIds: parsed.activeSessionIds } : {}),
        ...(parsed.activeSessions !== undefined ? { activeSessions: parsed.activeSessions } : {}),
        ...(parsed.shortcuts !== undefined ? { shortcuts: parsed.shortcuts } : {}),
    };
    dispatchSyncPayload(payload);
}

export function syncHostNativeTerminalOverlayState(forceBlock = false): void {
    if (!nativeTerminalSupported) return;
    const overlayBlocked = forceBlock || computeHostOverlayBlocked(Boolean(lastGuestSync?.overlayBlocked));
    if (!lastGuestSync) {
        if (!overlayBlocked) return;
        const { controlBaseUrl, controlToken } = resolveActiveControlTarget();
        dispatchSyncPayload({
            enabled: hostRendererPref === 'native',
            overlayBlocked: true,
            overlayDimmed: false,
            overlayCutouts: [],
            controlBaseUrl,
            controlToken,
            theme: resolveAppearanceTheme(desktopState.savedAppearance),
            fontSize: shortcutsState.terminalFontSize,
            showFpsHud: hostShowFpsHud,
            liveResizing: false,
            slots: [],
        });
        return;
    }
    const { controlBaseUrl, controlToken } = resolveActiveControlTarget();
    const overlayCutouts = overlayBlocked ? [] : translateAndMergeOverlayCutouts(lastGuestSync.overlayCutouts);
    const overlayDimmed = !overlayBlocked && Boolean(lastGuestSync.overlayDimmed);
    dispatchSyncPayload({
        enabled: lastGuestSync.enabled && hostRendererPref === 'native',
        overlayBlocked,
        overlayDimmed,
        suspendFocus: Boolean(lastGuestSync.suspendFocus),
        overlayCutouts,
        controlBaseUrl,
        controlToken,
        theme: lastGuestSync.theme,
        fontSize: lastGuestSync.fontSize,
        showFpsHud: hostShowFpsHud,
        liveResizing: Boolean(lastGuestSync.liveResizing),
        slots: translateSlotsToDesktopViewport(lastGuestSync.slots),
        ...(lastGuestSync.activeSessionIds !== undefined ? { activeSessionIds: lastGuestSync.activeSessionIds } : {}),
        ...(lastGuestSync.activeSessions !== undefined ? { activeSessions: lastGuestSync.activeSessions } : {}),
        ...(lastGuestSync.shortcuts !== undefined ? { shortcuts: lastGuestSync.shortcuts } : {}),
    }, !overlayBlocked && !overlayDimmed && overlayCutouts.length === 0 && !lastGuestSync.suspendFocus);
}

export function handleGuestNativeTerminalFocus(
    slotId: string,
    opts: { hostId?: string; sessionId?: string } = {}
): void {
    if (!nativeTerminalSupported || !slotId) return;
    if (computeHostOverlayBlocked(false)) return;
    if (lastGuestSync?.suspendFocus || lastGuestSync?.overlayDimmed) return;
    if (translateAndMergeOverlayCutouts(lastGuestSync?.overlayCutouts).length > 0) return;
    void invoke('host_native_terminal_focus', {
        slotId,
        ...(opts.hostId ? { hostId: opts.hostId } : {}),
        ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    }).catch(() => {});
}

export function handleGuestNativeTerminalAction(payload: unknown): void {
    if (!nativeTerminalSupported || !payload || typeof payload !== 'object') return;
    void invoke('host_native_terminal_action', { payload }).catch(() => {});
}

export function detachAllNativeTerminals(): void {
    lastGuestSync = null;
    lastSentSyncKey = '';
    pendingSyncPayload = null;
    if (!nativeTerminalSupported) return;
    pendingDetachAll = true;
    flushSyncQueue();
}

export function setHostTerminalRendererPref(
    rawPref: unknown,
    opts: { notifyGuest?: boolean } = {}
): void {
    const next = normalizeRendererPref(rawPref);
    if (!next) return;
    const changed = next !== hostRendererPref;
    hostRendererPref = next;
    writeStoredRendererPref(next);
    syncHostTerminalRendererUi();
    if (next === 'web') {
        detachAllNativeTerminals();
    }
    if (opts.notifyGuest !== false && desktopState.guestReady && (changed || next === 'web')) {
        sendToGuest({
            type: 'native-terminal-renderer',
            renderer: next,
        });
    }
}

export function setHostTerminalFpsHudEnabled(
    rawEnabled: unknown,
    opts: { notifyGuest?: boolean } = {}
): void {
    const next = Boolean(rawEnabled);
    hostShowFpsHud = next;
    writeStoredFpsHudPref(next);
    syncHostTerminalFpsHudUi();
    if (opts.notifyGuest !== false && desktopState.guestReady) {
        sendToGuest({
            type: 'terminal-fps-hud',
            enabled: next,
        });
    }
    if (nativeTerminalSupported && hostRendererPref === 'native' && lastGuestSync) {
        syncHostNativeTerminalOverlayState();
    }
}

export function forwardNativeTerminalEventToGuest(payload: unknown): void {
    if (!desktopState.guestReady || !payload || typeof payload !== 'object') return;
    sendToGuest({
        type: 'native-terminal-event',
        event: payload,
    });
}

export async function probeNativeTerminalSupport(): Promise<boolean> {
    if (!window.__TAURI__?.core?.invoke) {
        nativeTerminalSupported = false;
        syncHostTerminalRendererUi();
        return false;
    }
    try {
        nativeTerminalSupported = Boolean(await invoke<boolean>('host_native_terminal_supported'));
    } catch {
        nativeTerminalSupported = false;
    }
    syncHostTerminalRendererUi();
    if (desktopState.guestReady) {
        sendNativeTerminalCapabilityToGuest();
    }
    return nativeTerminalSupported;
}

export function initNativeTerminalHost(): void {
    hostRendererPref = readStoredRendererPref();
    hostShowFpsHud = readStoredFpsHudPref();
    syncHostTerminalRendererUi();
    syncHostTerminalFpsHudUi();

    const fieldset = byId<HTMLFieldSetElement>('native-terminal-renderer');
    if (fieldset) {
        fieldset.addEventListener('change', event => {
            const target = event.target;
            if (target instanceof HTMLInputElement && target.checked) {
                setHostTerminalRendererPref(target.value, { notifyGuest: true });
            }
        });
    }

    const fpsToggle = byId<HTMLInputElement>('terminal-fps-hud');
    if (fpsToggle) {
        fpsToggle.addEventListener('change', () => {
            setHostTerminalFpsHudEnabled(fpsToggle.checked, { notifyGuest: true });
        });
    }

    if (typeof MutationObserver === 'function' && document.body && !hostOverlayObserver) {
        hostOverlayObserver = new MutationObserver(records => {
            for (const record of records) {
                if (
                    record.target instanceof HTMLDialogElement
                    || (record.target instanceof HTMLElement
                        && (record.target.id === 'ssh-reconnect-bar' || record.target.id === 'return-bar'))
                ) {
                    syncHostNativeTerminalOverlayState();
                    break;
                }
            }
        });
        hostOverlayObserver.observe(document.body, {
            subtree: true,
            attributes: true,
            attributeFilter: ['open', 'hidden'],
        });
    }

    if (typeof ResizeObserver === 'function' && guest && !hostGuestResizeObserver) {
        hostGuestResizeObserver = new ResizeObserver(() => {
            if (nativeTerminalSupported && lastGuestSync) {
                syncHostNativeTerminalOverlayState();
            }
        });
        hostGuestResizeObserver.observe(guest);
        const hostMenu = byId('sidebar-host-menu');
        if (hostMenu) hostGuestResizeObserver.observe(hostMenu);
    }

    window.addEventListener('resize', () => {
        if (nativeTerminalSupported && lastGuestSync) {
            syncHostNativeTerminalOverlayState();
        }
    });
}
