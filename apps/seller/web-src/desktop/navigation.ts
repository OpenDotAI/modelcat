import { byId, guest, invoke, navigation, params, stage, status } from './dom';
import { desktopState, isLegacyVm, resetDesktopViewportScroll, usesGuest } from './state';
import { cancelDocking, prefersReducedMotion } from './docking';
import { buildSshGuestUrl, buildTargetGuestUrl, setTargetModeEditorOpen, setTargetRemoteTokenVisible, syncTargetUi, updateConnectivity } from './host-target';
import { clearGuestLoadTimer, clearPendingTerminalAttach, focusGuestFrame, loadGuest, sendToGuest, skipWorkspaceArrival } from './guest-bridge';
import { loadVmLimits, render } from './lifecycle';
import { loadHostDownloadDir } from './downloads';
import { loadHostExternalEditor } from './external-editor';
import { cancelShortcutRecording, renderShortcutsSettings } from './shortcuts';
import {
    disarmHostCatClearKey,
    hasHostCatBuyerKey,
    isHostCatRelayLoaded,
    isHostCatRelayLoading,
    isHostCatRelayOnline,
    setHostCatRelayEditing,
    setHostCatRelayKeyVisible,
    syncHostCatRelayCollapse,
    syncHostCatRelayPanel,
} from './cat-relay';
import {
    clearHostEgressProxyWarmupTimer,
    egressState,
    isHostEgressProxyFresh,
    maybeAutoProbeHostEgress,
    probeHostTerminalProxyStatus,
    stopHostEgressPoll,
    syncHostEgressPoll,
} from './egress';
import { catAccountState, renderSidebarCatPill } from './cat-account';
import { clearHostRemoteConnectPoll, closeHostBindingPanel, disarmHostNodeUnbind } from './remote-access';
import { syncHostWorkspaceConfigPanel } from './workspace-config';
import { renderSshHostUi } from './ssh-hosts';
import { detachAllNativeTerminals, syncHostNativeTerminalOverlayState } from './native-terminal';
import { loadHostUpdateStatus } from './updater';
import type { HostTargetView, NavigationOrigin, OpenPageOptions, OpenSettingsTabOptions, SettingsTab } from './types';

let page = 'overview';
let openPageSeq = 0;
export const SUBVIEW_RETURN_PAGES = new Set(['settings', 'network']);
const returnPath: NavigationOrigin[] = [];

function doesGuestOriginMatchLocal(): boolean {
    if (desktopState.targetMode !== 'local_host' || !desktopState.guestOrigin) return false;
    const localUrl = desktopState.targetInfo?.active_url;
    if (!localUrl) return false;
    try {
        return new URL(localUrl).origin === desktopState.guestOrigin;
    } catch {
        return false;
    }
}

export function getActiveSettingsTab(): SettingsTab {
    return activeSettingsTab;
}

export function getCurrentPage(): string {
    return page;
}

export function setCurrentPage(next: string): void {
    page = next;
}

export function clearReturnPath(): void {
    returnPath.length = 0;
}

export function popReturnPathIfMatches(dest: string): void {
    if (returnPath.at(-1)?.page === dest) returnPath.pop();
}

export function rememberOrigin(origin: NavigationOrigin): void {
    if (returnPath.length >= 32) returnPath.shift();
    returnPath.push(origin);
}

export function hostOrigin(trigger?: HTMLElement | null): NavigationOrigin {
    return { page, scroll: stage?.scrollTop ?? 0, trigger };
}

export function renderNavigation(): void {
    const origin = returnPath.at(-1);
    const canReturn = SUBVIEW_RETURN_PAGES.has(page);
    const fallbackToSettings = !origin && page === 'network';
    const originPage = origin ? navigation.pageFor(origin.page) : (fallbackToSettings ? navigation.pageFor('settings') : null);
    const label = originPage ? '返回' + originPage.label : '';
    const span = byId('context-back')?.querySelector('span');
    if (span && span.textContent !== label) span.textContent = label;
    const returnBar = byId('return-bar');
    if (returnBar) returnBar.hidden = !canReturn || (!origin && !fallbackToSettings);
    navigation.select(page, false, origin?.page || 'settings');
    renderSidebarCatPill();
    renderSshHostUi();
}

const SETTINGS_TABS: readonly SettingsTab[] = ['cat', 'general', 'shortcuts', 'update'];
let activeSettingsTab: SettingsTab = 'cat';

export function normalizeSettingsTab(raw: unknown): SettingsTab {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'cat' || clean === 'cat-relay' || clean === 'cat-wallet' || clean === 'cat-key' || clean === 'wallet') {
        return 'cat';
    }
    if (clean === 'general' || clean === 'appearance' || clean === 'runtime' || clean === 'advanced' || clean === 'proxy') {
        return 'general';
    }
    if (clean === 'shortcuts' || clean === 'shortcut' || clean === 'keybindings' || clean === 'keyboard') {
        return 'shortcuts';
    }
    if (clean === 'update' || clean === 'updates' || clean === 'check-updates' || clean === 'software-update') {
        return 'update';
    }
    return 'cat';
}

export function syncSettingsOfflineBar(): void {
    const online = isHostCatRelayOnline();
    const offlineBar = byId('host-cat-relay-offline');
    if (offlineBar) {
        const needsOnlineNotice = activeSettingsTab === 'cat' || activeSettingsTab === 'general';
        offlineBar.hidden = online || !needsOnlineNotice;
    }
    const egressOfflineBar = byId('host-egress-offline');
    if (egressOfflineBar) {
        egressOfflineBar.hidden = online;
    }
    const remoteOfflineBar = byId('host-remote-offline');
    if (remoteOfflineBar) {
        remoteOfflineBar.hidden = online;
    }
}

export function openSettingsTab(tab: string, options: OpenSettingsTabOptions | HTMLElement | null = {}): SettingsTab {
    const opts: OpenSettingsTabOptions = options && !(options instanceof HTMLElement) ? options : {};
    const rawClean = String(tab || '').trim().toLowerCase();
    const nextTab = normalizeSettingsTab(rawClean);
    if (nextTab !== activeSettingsTab) {
        disarmHostCatClearKey();
        cancelShortcutRecording(true);
    }
    activeSettingsTab = nextTab;
    const tabsRoot = byId('settings-tabs');
    if (tabsRoot) {
        for (const btn of tabsRoot.querySelectorAll<HTMLElement>('[data-settings-tab]')) {
            const active = btn.dataset.settingsTab === nextTab;
            btn.setAttribute('aria-selected', String(active));
            btn.tabIndex = active ? 0 : -1;
            if (active && opts.focusTab) {
                btn.focus({ preventScroll: true });
            }
        }
    }
    for (const panel of document.querySelectorAll<HTMLElement>('[data-settings-panel]')) {
        panel.hidden = panel.dataset.settingsPanel !== nextTab;
    }
    syncSettingsOfflineBar();
    renderSidebarCatPill();
    if (nextTab === 'general') {
        void loadHostDownloadDir();
        void loadHostExternalEditor();
    }
    if (nextTab === 'shortcuts') {
        renderShortcutsSettings();
    }
    if (nextTab === 'update') {
        void loadHostUpdateStatus(rawClean === 'check-updates');
    }
    if (!opts.preserveScroll && stage) {
        stage.scrollTop = 0;
    }
    return nextTab;
}

export function focusSettingsSection(section: string): void {
    if (page !== 'settings' || !section) return;
    const clean = String(section).trim().toLowerCase();
    if (clean === 'egress') {
        void openPage('egress', true);
        return;
    }
    if (clean === 'remote' || clean === 'cat-account' || clean === 'bridge' || clean === 'binding' || clean === 'network') {
        void openPage('remote', true);
        return;
    }
    openSettingsTab(clean, { preserveScroll: true });
    requestAnimationFrame(() => {
        if (page !== 'settings') return;
        const behavior: ScrollBehavior = prefersReducedMotion() ? 'auto' : 'smooth';
        if (clean === 'cat-relay' || clean === 'cat-key') {
            if (!hasHostCatBuyerKey()) {
                setHostCatRelayEditing(false);
                syncHostCatRelayCollapse();
            }
            const panel = byId('host-cat-relay-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
            const form = byId('host-cat-relay-form');
            const editBtn = byId<HTMLButtonElement>('host-cat-relay-edit-btn');
            const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
            const gwAdv = byId('host-cat-gateway-advanced');
            const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
            const targetEl: HTMLElement | null = (form && form.hidden)
                ? (editBtn && !editBtn.disabled ? editBtn : null)
                : (keyInput && !keyInput.disabled)
                    ? keyInput
                    : (gwInput && !gwInput.disabled && (!gwAdv || !gwAdv.hidden) ? gwInput : null);
            targetEl?.focus({ preventScroll: true });
        } else if (clean === 'cat-wallet' || clean === 'wallet') {
            if (!hasHostCatBuyerKey() && !catAccountState.summary?.configured) {
                setHostCatRelayEditing(true);
                syncHostCatRelayCollapse();
                const panel = byId('host-cat-relay-panel');
                panel?.scrollIntoView({ behavior, block: 'start' });
                const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
                if (keyInput && !keyInput.disabled) {
                    keyInput.focus({ preventScroll: true });
                }
            } else {
                const card = byId('host-cat-account-card');
                card?.scrollIntoView({ behavior, block: 'start' });
                const refreshBtn = byId<HTMLButtonElement>('host-cat-account-refresh');
                const portalLink = byId<HTMLAnchorElement>('host-cat-account-portal-link');
                const targetEl: HTMLElement | null = (refreshBtn && !refreshBtn.hidden && !refreshBtn.disabled)
                    ? refreshBtn
                    : (portalLink && !portalLink.hidden ? portalLink : null);
                targetEl?.focus({ preventScroll: true });
            }
        } else if (clean === 'egress') {
            void openPage('egress', true);
            return;
        } else if (clean === 'remote' || clean === 'cat-account' || clean === 'bridge' || clean === 'binding' || clean === 'network') {
            void openPage('remote', true);
            return;
        } else if (clean === 'proxy') {
            const panel = byId('host-upstream-proxy-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
        } else if (clean === 'runtime') {
            setTargetModeEditorOpen(true);
            const panel = byId('host-runtime-panel');
            panel?.scrollIntoView({ behavior, block: 'start' });
        } else if (clean === 'update' || clean === 'updates' || clean === 'check-updates' || clean === 'software-update') {
            void loadHostUpdateStatus(clean === 'check-updates');
            if (stage) stage.scrollTop = 0;
        } else {
            if (stage) stage.scrollTop = 0;
        }
    });
}

export function savePage(): void {
    if (params.get('page') !== page && (page !== 'overview' || params.has('page'))) {
        params.set('page', page);
        history.replaceState(null, '', location.pathname + '?' + params);
    }
}

export async function openPage(
    destination: string,
    moveFocus = false,
    restoreOrigin?: NavigationOrigin,
    options: OpenPageOptions | null = null
): Promise<void> {
    destination = navigation.resolvePageId ? navigation.resolvePageId(destination, 'overview') : destination;
    if (destination === 'settings' && options?.section) {
        const cleanSec = String(options.section).trim().toLowerCase();
        if (cleanSec === 'egress') {
            destination = 'egress';
            options = null;
        } else if (cleanSec === 'remote' || cleanSec === 'cat-account' || cleanSec === 'bridge' || cleanSec === 'binding' || cleanSec === 'network') {
            destination = 'remote';
            options = null;
        }
    }
    if (!isLegacyVm() && destination === 'network') destination = 'remote';
    if (isLegacyVm() && !desktopState.verified && destination !== 'settings') destination = 'overview';
    if (!isLegacyVm() && destination === 'tools') destination = 'local';
    if (!isLegacyVm() && destination === 'account') destination = 'overview';
    const next = navigation.pageFor(destination);
    if (!next) return;
    if (desktopState.stopping || (!desktopState.running && destination === 'network')) return;
    const previous = page;
    if (previous === 'settings' && destination !== 'settings') {
        setTargetRemoteTokenVisible(false);
        setHostCatRelayKeyVisible(false);
        disarmHostCatClearKey();
        cancelShortcutRecording(true);
        const configDialog = byId<HTMLDialogElement>('host-config-editor');
        if (configDialog?.open) configDialog.close();
    }
    if (previous === 'remote' && destination !== 'remote') {
        clearHostRemoteConnectPoll();
        closeHostBindingPanel();
        disarmHostNodeUnbind();
    }
    if (previous === 'egress' && destination !== 'egress') {
        clearHostEgressProxyWarmupTimer();
        stopHostEgressPoll();
    }
    if (destination !== 'terminal') clearPendingTerminalAttach();
    if (destination !== 'overview') skipWorkspaceArrival();
    if (destination === 'settings' || destination === 'egress' || destination === 'remote') cancelDocking();
    if (desktopState.guestReady && usesGuest(previous) && !usesGuest(destination)) sendToGuest({ type: 'workspace-hidden' });
    page = destination;
    syncHostNativeTerminalOverlayState(page !== 'terminal');
    if (previous !== page || usesGuest(page)) {
        resetDesktopViewportScroll();
    }
    if (!SUBVIEW_RETURN_PAGES.has(page)) {
        returnPath.length = 0;
    }
    savePage();
    const myOpenSeq = ++openPageSeq;
    const wantsLocalForTerminal = page === 'terminal' && desktopState.targetMode === 'local_host';
    const wantsActiveSshOrigin = !wantsLocalForTerminal
        && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
    const originMatchesDesired = wantsLocalForTerminal
        ? doesGuestOriginMatchLocal()
        : wantsActiveSshOrigin
            ? desktopState.guestOrigin === desktopState.activeSshHost?.origin
            : !desktopState.activeSshHost;
    if (usesGuest(page) && desktopState.guestReady && originMatchesDesired) {
        if (!document.body.hasAttribute('data-guest-visible')) {
            render();
        } else {
            if (guest) guest.inert = false;
            renderNavigation();
        }
        const serializableRestore = restoreOrigin
            ? {
                page: restoreOrigin.page,
                scroll: restoreOrigin.scroll,
                ...('triggerId' in restoreOrigin ? { triggerId: (restoreOrigin as { triggerId?: unknown }).triggerId } : {}),
                ...('node' in restoreOrigin ? { node: (restoreOrigin as { node?: unknown }).node } : {}),
            }
            : undefined;
        sendToGuest({ type: 'page', page, focus: moveFocus, restore: serializableRestore });
        return;
    }
    if (usesGuest(page) && desktopState.guestOrigin && !originMatchesDesired) {
        clearGuestLoadTimer();
        detachAllNativeTerminals();
        desktopState.guestReady = false;
        desktopState.guestOrigin = '';
        guest?.removeAttribute('src');
    }
    render();
    if (usesGuest(page)) {
        if (desktopState.opening || desktopState.guestOrigin) return;
        if (wantsActiveSshOrigin && desktopState.activeSshHost) {
            loadGuest(buildSshGuestUrl(desktopState.activeSshHost), usesGuest(page) ? page : destination, false, true);
            return;
        }
        if (desktopState.activeSshHost && !wantsLocalForTerminal) {
            return;
        }
        desktopState.opening = true;
        try {
            let url: string | null = '';
            if (desktopState.targetMode === 'local_host') {
                const started = desktopState.targetInfo?.active_url && desktopState.targetInfo?.healthy !== false
                    ? desktopState.targetInfo
                    : await invoke<HostTargetView>('host_start_local');
                desktopState.targetInfo = started;
                syncTargetUi(started);
                url = buildTargetGuestUrl(started);
            } else if (desktopState.targetMode === 'remote_vps') {
                const view = desktopState.targetInfo?.active_url ? desktopState.targetInfo : await invoke<HostTargetView>('host_target_get');
                desktopState.targetInfo = view;
                syncTargetUi(view);
                url = buildTargetGuestUrl(view);
            } else {
                url = await invoke<string | null>('vm_open');
            }
            const stillWantsLocalForTerminal = page === 'terminal' && desktopState.targetMode === 'local_host';
            const stillWantsActiveSshOrigin = !stillWantsLocalForTerminal
                && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
            if (
                myOpenSeq !== openPageSeq
                || !usesGuest(page)
                || stillWantsActiveSshOrigin !== wantsActiveSshOrigin
                || (desktopState.activeSshHost && !stillWantsLocalForTerminal)
            ) {
                return;
            }
            if (url) {
                loadGuest(url, usesGuest(page) ? page : destination);
                return;
            }
            desktopState.running = false;
            desktopState.bootFailed = true;
            render();
        } catch (error) {
            if (myOpenSeq !== openPageSeq) return;
            desktopState.bootFailed = true;
            if (status) status.textContent = String(error);
            render();
        } finally {
            desktopState.opening = false;
        }
    }
    if (page === 'tools' && isLegacyVm()) {
        window.modelcatUpdateTools?.(desktopState.running);
        void loadVmLimits();
    }
    if (page === 'egress') {
        syncHostCatRelayPanel(true);
        syncHostEgressPoll();
        if (isHostCatRelayOnline() && !egressState.proxyInFlight) {
            if (egressState.proxyStatus?.starting) {
                egressState.proxyWarmupAttempts = 0;
                clearHostEgressProxyWarmupTimer();
                void probeHostTerminalProxyStatus();
            } else if (!isHostEgressProxyFresh() && !isHostCatRelayLoading()) {
                void probeHostTerminalProxyStatus();
            }
        }
        if (isHostCatRelayLoaded() && !isHostCatRelayLoading()) {
            maybeAutoProbeHostEgress();
        }
    }
    if (page === 'remote') {
        syncHostCatRelayPanel(true);
    }
    if (page === 'settings') {
        const requestedSection = options?.section || activeSettingsTab || 'cat';
        openSettingsTab(requestedSection, { preserveScroll: Boolean(options?.section) });
        syncHostCatRelayPanel(true);
        syncHostWorkspaceConfigPanel(true);
        if (String(requestedSection).trim().toLowerCase() !== 'check-updates') {
            void loadHostUpdateStatus(false);
        }
    }
    if (isLegacyVm() && (page === 'account' || previous === 'account')) window.modelcatUpdateAccount?.();
    if (page === 'settings' && options?.section) {
        focusSettingsSection(options.section);
    } else if (moveFocus) {
        if (usesGuest(page) && desktopState.guestReady) {
            if (restoreOrigin?.trigger) {
                restoreOrigin.trigger.focus({ preventScroll: true });
            } else {
                focusGuestFrame();
            }
        } else if (!usesGuest(page)) {
            const target = restoreOrigin?.trigger || byId(desktopState.verified || page === 'settings' || page === 'egress' || page === 'remote' ? 'page-title' : 'key');
            target?.focus({ preventScroll: true });
            if (stage) stage.scrollTop = restoreOrigin?.scroll || 0;
        }
    }
}

export function handleRetiredHostHash(): void {
    const rawHash = (location.hash || '').replace(/^#/, '').trim().toLowerCase();
    if (!rawHash || rawHash.startsWith('token=')) return;
    if (['seller', 'billing', 'earnings'].includes(rawHash)) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('overview', false);
        return;
    }
    if (['settings#network', 'network', 'bridge', 'binding', 'cat-account'].includes(rawHash)) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('remote', false);
        return;
    }
    if (rawHash === 'proxy') {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage('settings', false, undefined, { section: 'proxy' });
        return;
    }
    const resolved = navigation.pageFor(rawHash);
    if (resolved) {
        history.replaceState(null, '', location.pathname + location.search);
        void openPage(resolved.id, false);
    }
}

export function initNavigation(): void {
    window.openSettingsTab = openSettingsTab;
    const contextBackBtn = byId<HTMLButtonElement>('context-back');
    if (contextBackBtn) {
        contextBackBtn.onclick = () => {
            const origin = returnPath.pop();
            if (origin) void openPage(origin.page, true, origin);
            else if (page === 'network') void openPage('settings', true);
        };
    }

    (() => {
        const tabsRoot = byId('settings-tabs');
        if (!tabsRoot) return;
        tabsRoot.addEventListener('click', event => {
            const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-settings-tab]') : null;
            if (!btn?.dataset.settingsTab) return;
            openSettingsTab(btn.dataset.settingsTab);
        });
        tabsRoot.addEventListener('keydown', event => {
            const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-settings-tab]') : null;
            if (!btn?.dataset.settingsTab) return;
            const idx = SETTINGS_TABS.indexOf(btn.dataset.settingsTab as SettingsTab);
            if (idx === -1) return;
            let nextIdx = -1;
            if (event.key === 'ArrowRight') nextIdx = (idx + 1) % SETTINGS_TABS.length;
            else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
            else if (event.key === 'Home') nextIdx = 0;
            else if (event.key === 'End') nextIdx = SETTINGS_TABS.length - 1;
            if (nextIdx === -1) return;
            event.preventDefault();
            openSettingsTab(SETTINGS_TABS[nextIdx], { focusTab: true });
        });
    })();

    window.modelcatOpenPage = (destination, sectionOrTrigger, maybeTrigger) => {
        const resolved = navigation.resolvePageId ? navigation.resolvePageId(destination, 'overview') : destination;
        if (typeof sectionOrTrigger === 'string' && sectionOrTrigger.trim()) {
            const section = sectionOrTrigger.trim();
            const cleanSec = section.toLowerCase();
            const effectiveDest = resolved === 'settings' && cleanSec === 'egress'
                ? 'egress'
                : resolved === 'settings' && (cleanSec === 'remote' || cleanSec === 'cat-account' || cleanSec === 'bridge' || cleanSec === 'binding' || cleanSec === 'network')
                    ? 'remote'
                    : resolved;
            if (SUBVIEW_RETURN_PAGES.has(effectiveDest) && effectiveDest !== page) {
                rememberOrigin(hostOrigin(maybeTrigger));
            }
            return openPage(destination, true, undefined, { section });
        }
        if (SUBVIEW_RETURN_PAGES.has(resolved) && resolved !== page) {
            rememberOrigin(hostOrigin(sectionOrTrigger instanceof HTMLElement ? sectionOrTrigger : null));
        }
        return openPage(destination, true);
    };

    navigation.onNavigate(destination => {
        returnPath.length = 0;
        void openPage(destination, true);
    });

    window.addEventListener('hashchange', handleRetiredHostHash);
    window.addEventListener('online', updateConnectivity);
    window.addEventListener('offline', updateConnectivity);
}
