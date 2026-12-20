import {
    BUILTIN_SHORTCUT_META,
    SHORTCUT_ACTION_META,
    bindingFromKeyboardEvent,
    bindingsEqual,
    cloneShortcutsConfig,
    findShortcutConflict,
    formatShortcutBinding,
    formatShortcutTokens,
    getDefaultBinding,
    getDefaultShortcutsConfig,
    isBindingDefault,
    isConfigDefault,
    isMacPlatform,
    loadShortcutsConfig,
    loadTerminalFontSize,
    matchPaneDirectionShortcut,
    matchShortcutAction,
    matchTabNumberShortcut,
    saveShortcutsConfig,
    validateShortcutBinding,
    type NewTabAction,
    type PaneFocusDirection,
    type ShortcutActionId,
    type ShortcutBinding,
    type ShortcutsConfig,
} from '../shortcuts';
import { byId, guest, invoke, isHostEditableElement } from './dom';
import { desktopState, usesGuest } from './state';
import { focusGuestFrame, sendToGuest } from './guest-bridge';
import { getCurrentPage, openPage } from './navigation';
import {
    getHostTerminalFpsHudEnabled,
    isHostNativeTerminalActive,
    setHostTerminalFpsHudEnabled,
} from './native-terminal';
import { closeSshHostMenu } from './ssh-hosts';

export const shortcutsState: {
    recordingAction: ShortcutActionId | null;
    terminalDefaultProxy: boolean;
    terminalFontSize: number;
} = {
    recordingAction: null,
    terminalDefaultProxy: false,
    terminalFontSize: 13,
};

let pendingGuestShortcut: { targetPage: string; payload: Record<string, unknown>; timer: number } | null = null;

export function clearPendingGuestShortcut(): void {
    if (!pendingGuestShortcut) return;
    window.clearTimeout(pendingGuestShortcut.timer);
    pendingGuestShortcut = null;
}

export function flushPendingGuestShortcut(readyPage: string): boolean {
    if (!pendingGuestShortcut || pendingGuestShortcut.targetPage !== readyPage) return false;
    const pending = pendingGuestShortcut;
    clearPendingGuestShortcut();
    focusGuestFrame(() => {
        if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === readyPage) {
            sendToGuest(pending.payload);
        }
    });
    return true;
}

const isMacHost = isMacPlatform();
let hostShortcutsConfig: ShortcutsConfig = loadShortcutsConfig(isMacHost);
let pendingShortcutConflict: {
    actionId: ShortcutActionId;
    conflictActionId: ShortcutActionId;
    conflictLabel: string;
    binding: ShortcutBinding;
} | null = null;
let shortcutFeedbackMessage = '';
let shortcutFeedbackTone: 'info' | 'error' = 'info';

const TERMINAL_DEFAULT_PROXY_STORAGE_KEY = 'modelcat.terminal.defaultProxy';
const LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY = 'modelcat.launcher.useFixedEgress';
const LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';

export function readHostTerminalDefaultProxy(): boolean {
    try {
        const raw = localStorage.getItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY);
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        const legacyUse = localStorage.getItem(LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY);
        if (legacyUse === '1' || legacyUse === 'true') return true;
        if (legacyUse === '0' || legacyUse === 'false') return false;
        const legacyEmbedded = localStorage.getItem(LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY);
        if (legacyEmbedded === '1' || legacyEmbedded === 'true') return true;
    } catch {
        // Ignore storage read failures
    }
    return false;
}

export function writeHostTerminalDefaultProxy(enabled: boolean): void {
    try {
        localStorage.setItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
        // Ignore storage write failures
    }
}


export function sendTerminalEgressDefaultToGuest(): void {
    if (!desktopState.guestReady) return;
    sendToGuest({
        type: 'terminal-egress-default',
        enabled: shortcutsState.terminalDefaultProxy,
    });
}

export function syncHostTerminalDefaultProxyUi(): void {
    const toggle = byId<HTMLInputElement>('host-egress-terminal-default');
    if (toggle) {
        toggle.checked = shortcutsState.terminalDefaultProxy;
    }
}

export function sendShortcutsToGuest(): void {
    if (!desktopState.guestReady) return;
    sendToGuest({
        type: 'shortcuts-config',
        config: hostShortcutsConfig,
    });
    sendToGuest({
        type: 'terminal-font-size',
        fontSize: shortcutsState.terminalFontSize,
    });
}

export function setShortcutFeedback(message: string, tone: 'info' | 'error' = 'info'): void {
    shortcutFeedbackMessage = message;
    shortcutFeedbackTone = tone;
    const el = byId('host-shortcuts-feedback');
    if (!el) return;
    if (!message) {
        el.hidden = true;
        el.textContent = '';
        delete el.dataset.tone;
        return;
    }
    el.hidden = false;
    el.textContent = message;
    el.dataset.tone = tone;
}

export function clearPendingShortcutConflict(): void {
    pendingShortcutConflict = null;
    const banner = byId('host-shortcuts-conflict');
    if (banner) banner.hidden = true;
}

export function cancelShortcutRecording(clearFeedback = false): void {
    const wasRecording = shortcutsState.recordingAction !== null;
    shortcutsState.recordingAction = null;
    clearPendingShortcutConflict();
    if (clearFeedback) setShortcutFeedback('');
    if (wasRecording) renderShortcutsSettings();
}

export function commitShortcutsConfig(next: ShortcutsConfig, feedback = ''): void {
    hostShortcutsConfig = cloneShortcutsConfig(next);
    saveShortcutsConfig(hostShortcutsConfig);
    sendShortcutsToGuest();
    clearPendingShortcutConflict();
    setShortcutFeedback(feedback, 'info');
    renderShortcutsSettings();
}

function buildKeycapGroup(tokens: readonly string[]): DocumentFragment {
    const frag = document.createDocumentFragment();
    for (const token of tokens) {
        const kbd = document.createElement('kbd');
        kbd.className = 'shortcut-kbd';
        kbd.textContent = token;
        frag.append(kbd);
    }
    return frag;
}

export function renderShortcutsSettings(): void {
    const newTabKbd = byId('host-new-tab-kbd');
    if (newTabKbd) {
        newTabKbd.textContent = formatShortcutBinding(hostShortcutsConfig.bindings.new_terminal_tab, isMacHost);
    }

    const behaviorGroup = byId('host-new-tab-action');
    if (behaviorGroup) {
        for (const btn of behaviorGroup.querySelectorAll<HTMLButtonElement>('button[data-new-tab-action]')) {
            const selected = btn.dataset.newTabAction === hostShortcutsConfig.newTabAction;
            btn.setAttribute('aria-pressed', String(selected));
        }
    }

    const resetAllBtn = byId<HTMLButtonElement>('host-shortcuts-reset-all');
    if (resetAllBtn) {
        resetAllBtn.disabled = isConfigDefault(hostShortcutsConfig, isMacHost);
    }

    const conflictBanner = byId('host-shortcuts-conflict');
    const conflictText = byId('host-shortcuts-conflict-text');
    if (conflictBanner && conflictText) {
        if (pendingShortcutConflict) {
            const comboText = formatShortcutBinding(pendingShortcutConflict.binding, isMacHost);
            conflictText.textContent = `「${comboText}」当前已绑定给「${pendingShortcutConflict.conflictLabel}」。确认后将自动互换两者的快捷键。`;
            conflictBanner.hidden = false;
        } else {
            conflictBanner.hidden = true;
            conflictText.textContent = '';
        }
    }

    const listEl = byId('host-shortcuts-list');
    if (listEl) {
        const frag = document.createDocumentFragment();
        for (const meta of SHORTCUT_ACTION_META) {
            const binding = hostShortcutsConfig.bindings[meta.id];
            const isRecording = shortcutsState.recordingAction === meta.id;
            const isDefault = isBindingDefault(meta.id, binding, isMacHost);

            const row = document.createElement('div');
            row.className = 'shortcut-row';
            row.setAttribute('role', 'listitem');
            row.dataset.shortcutAction = meta.id;
            if (isRecording) row.dataset.recording = 'true';

            const info = document.createElement('div');
            info.className = 'shortcut-row-meta';
            const title = document.createElement('span');
            title.className = 'settings-row-label shortcut-row-label';
            title.textContent = meta.label;
            const desc = document.createElement('small');
            desc.className = 'field-hint shortcut-row-desc';
            desc.textContent = meta.description;
            info.append(title, desc);

            const controls = document.createElement('div');
            controls.className = 'shortcut-row-controls';

            if (!isDefault && !isRecording) {
                const resetBtn = document.createElement('button');
                resetBtn.type = 'button';
                resetBtn.className = 'quiet-button shortcut-reset-btn';
                resetBtn.dataset.shortcutReset = meta.id;
                resetBtn.textContent = '重置';
                resetBtn.setAttribute('aria-label', `重置「${meta.label}」为默认快捷键`);
                controls.append(resetBtn);
            }

            const keyBtn = document.createElement('button');
            keyBtn.type = 'button';
            keyBtn.className = 'shortcut-keycap-btn';
            keyBtn.dataset.shortcutRecord = meta.id;
            keyBtn.setAttribute('aria-pressed', String(isRecording));
            if (isRecording) {
                keyBtn.dataset.recording = 'true';
                keyBtn.setAttribute('aria-label', `正在为「${meta.label}」录制快捷键，按 Esc 取消`);
                const prompt = document.createElement('span');
                prompt.className = 'shortcut-recording-label';
                prompt.textContent = '请按下快捷键…';
                keyBtn.append(prompt);
            } else {
                const formatted = formatShortcutBinding(binding, isMacHost);
                keyBtn.setAttribute('aria-label', `${meta.label}，当前快捷键 ${formatted}，点击修改`);
                keyBtn.title = '点击录制新快捷键';
                keyBtn.append(buildKeycapGroup(formatShortcutTokens(binding, isMacHost)));
            }
            controls.append(keyBtn);

            row.append(info, controls);
            frag.append(row);
        }
        listEl.replaceChildren(frag);
    }

    const builtinListEl = byId('host-shortcuts-builtin-list');
    if (builtinListEl) {
        const frag = document.createDocumentFragment();
        for (const item of BUILTIN_SHORTCUT_META) {
            const row = document.createElement('div');
            row.className = 'shortcut-row shortcut-row-builtin';
            row.setAttribute('role', 'listitem');
            row.dataset.shortcutBuiltin = item.id;

            const info = document.createElement('div');
            info.className = 'shortcut-row-meta';
            const title = document.createElement('span');
            title.className = 'settings-row-label shortcut-row-label';
            title.textContent = item.label;
            const desc = document.createElement('small');
            desc.className = 'field-hint shortcut-row-desc';
            desc.textContent = item.description;
            info.append(title, desc);

            const controls = document.createElement('div');
            controls.className = 'shortcut-row-controls';
            const tag = document.createElement('span');
            tag.className = 'shortcut-builtin-tag';
            tag.textContent = '内置';
            const keyGroup = document.createElement('span');
            keyGroup.className = 'shortcut-keycap-static';
            keyGroup.append(buildKeycapGroup(isMacHost ? item.macKeys : item.otherKeys));
            controls.append(tag, keyGroup);

            row.append(info, controls);
            frag.append(row);
        }
        builtinListEl.replaceChildren(frag);
    }

    if (shortcutFeedbackMessage) {
        setShortcutFeedback(shortcutFeedbackMessage, shortcutFeedbackTone);
    }
}


let closeShortcutSeq = 0;
let pendingCloseShortcutId = 0;
let pendingCloseShortcutTimer = 0;
let lastHostCloseHandledAt = -Infinity;
const HOST_CLOSE_SHORTCUT_DEDUP_MS = 150;
const GUEST_CLOSE_SHORTCUT_TIMEOUT_MS = 600;

export function clearPendingCloseShortcut(): void {
    if (pendingCloseShortcutTimer) {
        clearTimeout(pendingCloseShortcutTimer);
        pendingCloseShortcutTimer = 0;
    }
    pendingCloseShortcutId = 0;
}

export function invokeHideMainWindow(): void {
    clearPendingCloseShortcut();
    lastHostCloseHandledAt = performance.now();
    void invoke<void>('hide_main_window').catch(() => {});
}

export function closeTopOpenHostDialog(): boolean {
    const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
    const top = openDialogs.at(-1);
    if (!top) return false;
    const cancelEvent = new Event('cancel', { cancelable: true });
    if (top.dispatchEvent(cancelEvent) && top.open) {
        top.close();
    }
    return true;
}

export function matchesPendingCloseShortcut(requestId: unknown): boolean {
    return requestId === pendingCloseShortcutId;
}

export function dispatchHostTerminalShortcut(
    action: string,
    tabIndex?: number,
    dir?: PaneFocusDirection,
): void {
    if (!desktopState.guestReady || !desktopState.running || desktopState.stopping) return;
    if (desktopState.targetMode === 'remote_vps' && !desktopState.activeSshHost) return;
    const payload: Record<string, unknown> = { type: 'shortcut-action', action };
    if (typeof tabIndex === 'number') payload.tabIndex = tabIndex;
    if (dir) payload.dir = dir;

    const needsTerminalPage = action !== 'jump_palette' || !usesGuest(getCurrentPage());
    if (needsTerminalPage && getCurrentPage() !== 'terminal') {
        clearPendingGuestShortcut();
        const fallbackTimer = window.setTimeout(() => {
            flushPendingGuestShortcut('terminal');
        }, 250);
        pendingGuestShortcut = {
            targetPage: 'terminal',
            payload,
            timer: fallbackTimer,
        };
        void openPage('terminal', false);
    } else {
        focusGuestFrame(() => {
            sendToGuest(payload);
        });
    }
}

export function initShortcuts(): void {
    shortcutsState.terminalDefaultProxy = readHostTerminalDefaultProxy();
    shortcutsState.terminalFontSize = loadTerminalFontSize();
    (() => {
        byId('host-new-tab-action')?.addEventListener('click', event => {
            const btn = event.target instanceof Element
                ? event.target.closest<HTMLButtonElement>('button[data-new-tab-action]')
                : null;
            if (!btn) return;
            const nextAction: NewTabAction = btn.dataset.newTabAction === 'quick_launch' ? 'quick_launch' : 'shell';
            if (nextAction === hostShortcutsConfig.newTabAction) return;
            const next = cloneShortcutsConfig(hostShortcutsConfig);
            next.newTabAction = nextAction;
            commitShortcutsConfig(next);
        });

        byId('host-shortcuts-list')?.addEventListener('click', event => {
            const target = event.target instanceof Element ? event.target : null;
            const resetBtn = target?.closest<HTMLButtonElement>('button[data-shortcut-reset]');
            if (resetBtn?.dataset.shortcutReset) {
                const actionId = resetBtn.dataset.shortcutReset as ShortcutActionId;
                const defBinding = getDefaultBinding(actionId, isMacHost);
                const conflict = findShortcutConflict(hostShortcutsConfig, actionId, defBinding);
                const next = cloneShortcutsConfig(hostShortcutsConfig);
                if (conflict) {
                    next.bindings[conflict.id] = { ...next.bindings[actionId] };
                }
                next.bindings[actionId] = defBinding;
                shortcutsState.recordingAction = null;
                commitShortcutsConfig(next);
                return;
            }

            const recordBtn = target?.closest<HTMLButtonElement>('button[data-shortcut-record]');
            if (recordBtn?.dataset.shortcutRecord) {
                const actionId = recordBtn.dataset.shortcutRecord as ShortcutActionId;
                if (shortcutsState.recordingAction === actionId) {
                    cancelShortcutRecording(true);
                } else {
                    shortcutsState.recordingAction = actionId;
                    clearPendingShortcutConflict();
                    setShortcutFeedback('请直接按下目标快捷键组合，按 Esc 取消', 'info');
                    renderShortcutsSettings();
                    const activeBtn = byId('host-shortcuts-list')?.querySelector<HTMLButtonElement>(
                        `button[data-shortcut-record="${actionId}"]`
                    );
                    activeBtn?.focus({ preventScroll: true });
                }
            }
        });

        byId('host-shortcuts-reset-all')?.addEventListener('click', () => {
            shortcutsState.recordingAction = null;
            commitShortcutsConfig(getDefaultShortcutsConfig(isMacHost), '已恢复全部默认快捷键');
        });

        byId('host-shortcuts-conflict-cancel')?.addEventListener('click', () => {
            clearPendingShortcutConflict();
            setShortcutFeedback('');
            renderShortcutsSettings();
        });

        byId('host-shortcuts-conflict-confirm')?.addEventListener('click', () => {
            if (!pendingShortcutConflict) return;
            const { actionId, conflictActionId, binding } = pendingShortcutConflict;
            const next = cloneShortcutsConfig(hostShortcutsConfig);
            const previousBinding = { ...next.bindings[actionId] };
            next.bindings[actionId] = { ...binding };
            next.bindings[conflictActionId] = previousBinding;
            shortcutsState.recordingAction = null;
            commitShortcutsConfig(next, `已更新并互换快捷键（${formatShortcutBinding(binding, isMacHost)}）`);
        });

        document.addEventListener('keydown', event => {
            if (!shortcutsState.recordingAction) return;
            if (event.isComposing || event.keyCode === 229) return;
            event.preventDefault();
            event.stopPropagation();
            if (event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
                cancelShortcutRecording(true);
                return;
            }
            const candidate = bindingFromKeyboardEvent(event, isMacHost);
            if (!candidate) {
                return;
            }
            const validation = validateShortcutBinding(candidate, isMacHost);
            if (!validation.ok) {
                setShortcutFeedback(validation.reason, 'error');
                return;
            }
            const actionId = shortcutsState.recordingAction;
            if (bindingsEqual(hostShortcutsConfig.bindings[actionId], candidate)) {
                shortcutsState.recordingAction = null;
                clearPendingShortcutConflict();
                setShortcutFeedback('');
                renderShortcutsSettings();
                return;
            }
            const conflict = findShortcutConflict(hostShortcutsConfig, actionId, candidate);
            if (conflict) {
                shortcutsState.recordingAction = null;
                pendingShortcutConflict = {
                    actionId,
                    conflictActionId: conflict.id,
                    conflictLabel: conflict.label,
                    binding: candidate,
                };
                setShortcutFeedback('');
                renderShortcutsSettings();
                return;
            }
            const next = cloneShortcutsConfig(hostShortcutsConfig);
            next.bindings[actionId] = candidate;
            shortcutsState.recordingAction = null;
            commitShortcutsConfig(next, `已设置为 ${formatShortcutBinding(candidate, isMacHost)}`);
        }, true);

        renderShortcutsSettings();
    })();

    window.modelcatHandleCloseShortcut = (): void => {
        if (shortcutsState.recordingAction) {
            setShortcutFeedback('⌘W 为内置关闭窗格快捷键，无法绑定', 'error');
            return;
        }
        if (pendingCloseShortcutId !== 0) {
            return;
        }
        const now = performance.now();
        if (now - lastHostCloseHandledAt < HOST_CLOSE_SHORTCUT_DEDUP_MS) {
            return;
        }
        if (closeTopOpenHostDialog()) {
            lastHostCloseHandledAt = now;
            return;
        }
        if (
            usesGuest(getCurrentPage())
            && desktopState.guestReady
            && guest?.contentWindow
            && desktopState.guestOrigin
        ) {
            clearPendingCloseShortcut();
            lastHostCloseHandledAt = now;
            const requestId = ++closeShortcutSeq;
            pendingCloseShortcutId = requestId;
            pendingCloseShortcutTimer = window.setTimeout(() => {
                if (pendingCloseShortcutId === requestId) {
                    invokeHideMainWindow();
                }
            }, GUEST_CLOSE_SHORTCUT_TIMEOUT_MS);
            sendToGuest({ type: 'shortcut-close-terminal', requestId });
            return;
        }
        invokeHideMainWindow();
    };

    syncHostTerminalDefaultProxyUi();
    byId<HTMLInputElement>('host-egress-terminal-default')?.addEventListener('change', event => {
        const input = event.currentTarget as HTMLInputElement;
        shortcutsState.terminalDefaultProxy = Boolean(input.checked);
        writeHostTerminalDefaultProxy(shortcutsState.terminalDefaultProxy);
        sendTerminalEgressDefaultToGuest();
    });

    document.addEventListener('keydown', event => {
        if (
            !event.defaultPrevented
            && isMacHost
            && event.metaKey
            && !event.ctrlKey
            && !event.altKey
            && !event.shiftKey
            && (event.code === 'KeyW' || event.key.toLowerCase() === 'w')
        ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
                window.modelcatHandleCloseShortcut?.();
            }
            return;
        }
        if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
        if (shortcutsState.recordingAction) return;
        if (event.key === 'Escape' && desktopState.sshMenuOpen) {
            event.preventDefault();
            closeSshHostMenu(true);
            return;
        }
        if (document.querySelector('dialog[open]')) return;
        if (isHostEditableElement(document.activeElement)) return;
        if (!desktopState.guestReady || !desktopState.running || desktopState.stopping) return;
        if (desktopState.targetMode === 'remote_vps' && !desktopState.activeSshHost) return;

        const paneDir = matchPaneDirectionShortcut(event, isMacHost);
        if (paneDir !== null) {
            if (getCurrentPage() !== 'terminal') return;
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) dispatchHostTerminalShortcut('focus_pane_dir', undefined, paneDir);
            return;
        }

        if (
            getCurrentPage() === 'terminal'
            && (
                (isMacHost && event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey)
                || (!isMacHost && event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey)
            )
            && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
        ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
                setHostTerminalFpsHudEnabled(!getHostTerminalFpsHudEnabled(), { notifyGuest: true });
            }
            return;
        }

        if (
            isMacHost
            && isHostNativeTerminalActive()
            && getCurrentPage() === 'terminal'
            && event.metaKey
            && !event.ctrlKey
            && !event.altKey
            && !event.shiftKey
            && (event.code === 'KeyF' || event.key.toLowerCase() === 'f')
        ) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) dispatchHostTerminalShortcut('find');
            return;
        }

        const tabNum = matchTabNumberShortcut(event, isMacHost);
        if (tabNum !== null) {
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) dispatchHostTerminalShortcut('switch_tab_n', tabNum);
            return;
        }

        const matchedAction = matchShortcutAction(event, hostShortcutsConfig, isMacHost);
        if (matchedAction) {
            if (
                (
                    matchedAction === 'clear_terminal'
                    || matchedAction === 'toggle_zoom'
                    || matchedAction === 'split_right'
                    || matchedAction === 'split_down'
                    || matchedAction === 'zoom_in'
                    || matchedAction === 'zoom_out'
                    || matchedAction === 'zoom_reset'
                )
                && getCurrentPage() !== 'terminal'
            ) {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) dispatchHostTerminalShortcut(matchedAction);
        }
    });

    window.addEventListener('mouseup', () => {
        if (desktopState.guestReady) sendToGuest({ type: 'host-pointer-release' });
    });

    window.addEventListener('pointercancel', () => {
        if (desktopState.guestReady) sendToGuest({ type: 'host-pointer-release' });
    });

    window.addEventListener('blur', () => {
        if (desktopState.sshMenuOpen) closeSshHostMenu(false);
        if (shortcutsState.recordingAction) cancelShortcutRecording(false);
        if (desktopState.guestReady) sendToGuest({ type: 'host-pointer-release' });
    });
}
