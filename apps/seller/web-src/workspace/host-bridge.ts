import { closeCatNodeBindingPanel, loadCatAccountSummary } from './cat-account';
import { setCatRelayKeyVisible } from './cat-relay-config';
import { reportWorkspaceReady } from './docking';
import { $ } from './dom';
import {
    clearCatEgressCheckState,
    loadCatRelaySettings,
    loadStandaloneEgressProxyStatus,
    resetCatEgressPrewarmCache,
    syncCatEgressPoll,
} from './egress';
import { showPage } from './navigation';
import { renderWorkspaceRuntime, setUnlockTokenVisible } from './overview';
import {
    maskLocalKey,
    refresh,
    refreshActivity,
    syncWorkspaceHiddenState,
    triggerCatAutoRefreshIfActive,
} from './polling';
import { embedded, workspaceState } from './state';
import type { TerminalSessionSummary } from '../types';
import type { CatEgressProfile } from './types';

interface HostRestoreOrigin {
    triggerId?: string;
    node?: string;
    scroll?: number;
}

interface HostBridgeMessage {
    type?: string;
    hidden?: boolean;
    blurred?: boolean;
    focus?: boolean;
    requestId?: unknown;
    config?: unknown;
    fontSize?: unknown;
    enabled?: boolean;
    action?: string;
    tabIndex?: number;
    dir?: string;
    theme?: string | null;
    mode?: string | null;
    profile?: CatEgressProfile | null;
    health?: unknown;
    page?: string;
    restore?: HostRestoreOrigin | null;
    kind?: string;
    session?: TerminalSessionSummary | null;
    hostId?: string | null;
}

const ALLOWED_HOST_ORIGINS = [
    'tauri://localhost',
    'http://tauri.localhost',
    'https://tauri.localhost',
    'null',
];

export function initEmbeddedChromeGuards(): void {
    if (!embedded) return;

    document.addEventListener(
        'pointerdown',
        () => {
            try {
                parent.postMessage({ type: 'guest-pointerdown' }, '*');
            } catch {}
        },
        true
    );
    document.addEventListener(
        'keydown',
        event => {
            if (event.key === 'Escape') {
                try {
                    parent.postMessage({ type: 'guest-escape' }, '*');
                } catch {}
            }
        },
        true
    );

    document.body.classList.add('embedded');
    const embeddedUpdateCard = $<HTMLElement>('#software-update-card');
    if (embeddedUpdateCard) embeddedUpdateCard.hidden = true;
    document.addEventListener('contextmenu', event => {
        const target = event.target as HTMLElement | null;
        if (!target) return;
        if (target.closest('input, textarea, select, a[href]') || target.isContentEditable) return;
        const selection = window.getSelection();
        if (selection?.rangeCount && !selection.isCollapsed && selection.containsNode(target, true)) {
            return;
        }
        event.preventDefault();
    });
    const backLink = $<HTMLElement>('[data-tab-pane="network"] a[data-host-link]');
    if (backLink) backLink.hidden = true;
}

export function initHostBridge(): void {
    if (!embedded) return;

    window.addEventListener('message', event => {
        if (event.source !== parent || !ALLOWED_HOST_ORIGINS.includes(event.origin)) return;
        const message = (event.data || null) as HostBridgeMessage | null;
        if (message?.type === 'visibility') {
            workspaceState.hostWindowHidden = Boolean(message.hidden);
            workspaceState.hostWindowBlurred =
                !workspaceState.hostWindowHidden && Boolean(message.blurred);
            syncWorkspaceHiddenState(!workspaceState.hostWindowHidden);
        } else if (message?.type === 'arrival-complete') {
            const wasRouteHidden = workspaceState.workspaceRouteHidden;
            workspaceState.workspaceRouteHidden = false;
            syncWorkspaceHiddenState(false);
            if (wasRouteHidden) {
                if (workspaceState.currentPage === 'models') window.modelcatConnections?.onShow?.();
                if (workspaceState.currentPage === 'local') window.modelcatLauncher?.onShow?.();
                if (workspaceState.currentPage === 'terminal') window.modelcatTerminal?.onShow?.();
            }
            document.body.removeAttribute('data-workspace-arriving');
            parent.postMessage({ type: 'arrival-visible' }, '*');
            if (message.focus && workspaceState.currentPage === 'overview') {
                $<HTMLElement>('#page-title')?.focus({ preventScroll: true });
            }
            triggerCatAutoRefreshIfActive();
            syncCatEgressPoll();
        } else if (message?.type === 'workspace-hidden') {
            workspaceState.workspaceRouteHidden = true;
            syncWorkspaceHiddenState(false);
            maskLocalKey();
            setUnlockTokenVisible(false);
            setCatRelayKeyVisible(false);
            closeCatNodeBindingPanel();
            const configDialog = $<HTMLDialogElement>('#config-editor');
            if (configDialog?.open) configDialog.close();
            window.modelcatConnections?.onHide?.();
            window.modelcatConnections?.dismissEditor?.();
            window.modelcatHistory?.dismissDetail();
            window.modelcatTerminal?.closeTransientOverlay?.();
            window.modelcatTerminal?.onHide?.();
        } else if (message?.type === 'shortcut-close-terminal') {
            let handled = false;
            if (window.modelcatTerminal?.closeTopOpenGuestDialog?.()) {
                handled = true;
            } else {
                const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
                const topDialog = openDialogs.at(-1);
                if (topDialog) {
                    const cancelEv = new Event('cancel', { cancelable: true });
                    if (topDialog.dispatchEvent(cancelEv) && topDialog.open) {
                        topDialog.close();
                    }
                    handled = true;
                } else if (window.modelcatTerminal?.wasCloseShortcutRecentlyHandled?.()) {
                    handled = true;
                } else {
                    if (
                        workspaceState.currentPage === 'terminal' &&
                        !workspaceState.workspaceRouteHidden &&
                        window.modelcatTerminal?.isVisible?.() === false
                    ) {
                        window.modelcatTerminal.onShow();
                    }
                    handled = Boolean(
                        window.modelcatTerminal?.closeTransientOverlay?.() ||
                            (workspaceState.currentPage === 'terminal' &&
                                !workspaceState.workspaceRouteHidden &&
                                window.modelcatTerminal?.closeFocusedSession?.())
                    );
                }
            }
            parent.postMessage(
                {
                    type: 'shortcut-close-terminal-result',
                    requestId: message.requestId,
                    handled,
                },
                '*'
            );
        } else if (message?.type === 'shortcut-jump-palette') {
            window.modelcatTerminal?.openJumpPalette?.();
        } else if (message?.type === 'host-pointer-release') {
            window.modelcatTerminal?.releasePointerSelection?.();
        } else if (message?.type === 'shortcuts-config' && message.config) {
            window.modelcatTerminal?.setShortcutsConfig?.(message.config);
        } else if (message?.type === 'terminal-font-size') {
            window.modelcatTerminal?.setFontSize?.(message.fontSize, { broadcast: false });
        } else if (message?.type === 'terminal-egress-default') {
            const enabled = Boolean(message.enabled);
            try {
                localStorage.setItem('modelcat.terminal.defaultProxy', enabled ? '1' : '0');
            } catch {}
            const toggle = $<HTMLInputElement>('#cat-egress-terminal-default');
            if (toggle) toggle.checked = enabled;
            window.modelcatLauncher?.setTerminalDefaultProxy?.(enabled);
            window.modelcatTerminal?.setTerminalDefaultProxy?.(enabled);
        } else if (message?.type === 'shortcut-action' && typeof message.action === 'string') {
            window.modelcatTerminal?.handleShortcutAction?.(message.action, {
                tabIndex: typeof message.tabIndex === 'number' ? message.tabIndex : undefined,
                dir: typeof message.dir === 'string' ? message.dir : undefined,
            });
        } else if (message?.type === 'theme') {
            window.modelcatApplyTheme?.(message.theme, message.mode);
        } else if (message?.type === 'window-focus') {
            triggerCatAutoRefreshIfActive();
        } else if (message?.type === 'egress-profile') {
            workspaceState.catEgressProfile = message.profile || null;
            if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
        } else if (message?.type === 'runtime') {
            window.dispatchEvent(new CustomEvent('modelcat-runtime', { detail: message.health }));
        } else if (message?.type === 'focus' && message.page === workspaceState.currentPage) {
            if (workspaceState.currentPage === 'terminal') {
                window.modelcatTerminal?.focusActive?.();
            } else {
                const origin = message.restore;
                const trigger =
                    (origin?.triggerId ? document.getElementById(origin.triggerId) : null) ||
                    (origin?.node
                        ? document.querySelector<HTMLElement>(
                              'button[data-node="' + CSS.escape(origin.node) + '"]'
                          )
                        : null);
                (trigger || $<HTMLElement>('#page-title'))?.focus({ preventScroll: true });
                if (origin && typeof origin.scroll === 'number') window.scrollTo(0, origin.scroll);
            }
        } else if (message?.type === 'cat-relay-changed') {
            const kind = message.kind || 'config';
            workspaceState.lastOverviewCatSyncAt = 0;
            if (kind === 'bridge' || kind === 'binding') {
                if (kind === 'binding') {
                    clearCatEgressCheckState();
                    resetCatEgressPrewarmCache();
                    window.modelcatConnections?.invalidateCatRelay?.();
                }
                if (workspaceState.token) void refresh().catch(() => {});
                if (
                    (workspaceState.currentPage === 'network' ||
                        workspaceState.currentPage === 'egress' ||
                        workspaceState.currentPage === 'remote') &&
                    workspaceState.token
                ) {
                    if (kind === 'binding') void loadCatRelaySettings(true);
                    else void loadCatAccountSummary();
                    if (
                        workspaceState.currentPage === 'egress' &&
                        !workspaceState.catEgressProxyInFlight
                    ) {
                        void loadStandaloneEgressProxyStatus();
                    }
                }
            } else {
                workspaceState.catRelaySettingsDirty = false;
                clearCatEgressCheckState();
                resetCatEgressPrewarmCache();
                window.modelcatConnections?.invalidateCatRelay?.();
                if (workspaceState.token) void refresh().catch(() => {});
                if (
                    (workspaceState.currentPage === 'network' ||
                        workspaceState.currentPage === 'egress' ||
                        workspaceState.currentPage === 'remote') &&
                    workspaceState.token
                ) {
                    void loadCatRelaySettings(true);
                    if (
                        workspaceState.currentPage === 'egress' &&
                        !workspaceState.catEgressProxyInFlight
                    ) {
                        void loadStandaloneEgressProxyStatus();
                    }
                }
            }
        } else if (message?.type === 'page') {
            const navigation = window.modelcatNavigation;
            const wasRouteHidden = workspaceState.workspaceRouteHidden;
            const wasHidden = workspaceState.workspaceHidden;
            workspaceState.workspaceRouteHidden = false;
            syncWorkspaceHiddenState(false);
            const resolvedId = navigation?.resolvePageId
                ? navigation.resolvePageId(message.page, 'overview')
                : message.page;
            const destination = navigation?.pageFor(resolvedId);
            if (destination?.id === 'overview' || (destination && !destination.host)) {
                const samePage = destination.id === workspaceState.currentPage;
                showPage(destination.id, false, true);
                if (samePage) {
                    const needsReshow = wasRouteHidden || wasHidden;
                    if (needsReshow && destination.id === 'models') {
                        window.modelcatConnections?.onShow?.();
                    }
                    if (needsReshow && destination.id === 'local') {
                        window.modelcatLauncher?.onShow?.();
                    }
                    if (
                        destination.id === 'terminal' &&
                        (needsReshow || window.modelcatTerminal?.isVisible?.() === false)
                    ) {
                        window.modelcatTerminal?.onShow?.();
                    }
                    if (
                        needsReshow &&
                        (destination.id === 'overview' ||
                            destination.id === 'models' ||
                            destination.id === 'local' ||
                            destination.id === 'requests')
                    ) {
                        void refreshActivity();
                    }
                }
                parent.postMessage(
                    {
                        type: 'page-ready',
                        page: destination.id,
                        focus: message.focus === true,
                        restore: message.restore,
                    },
                    '*'
                );
            }
        } else if (message?.type === 'attach-session' && message.session && typeof message.session === 'object') {
            const hostId = typeof message.hostId === 'string' && message.hostId.trim()
                ? message.hostId.trim()
                : undefined;
            window.modelcatTerminal?.attachSession?.(
                message.session,
                null,
                hostId ? { hostId } : undefined
            );
        }
    });

    if (!workspaceState.token) reportWorkspaceReady();
}
