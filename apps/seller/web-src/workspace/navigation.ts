import { api } from './api';
import { closeCatNodeBindingPanel } from './cat-account';
import { renderCatRelayConfigCard, setCatRelayKeyVisible } from './cat-relay-config';
import { $ } from './dom';
import {
    clearCatEgressProxyWarmupTimer,
    isCatEgressPrewarmFresh,
    isCatEgressProxyFresh,
    loadCatRelaySettings,
    loadStandaloneEgressProxyStatus,
    maybeAutoProbeCatEgress,
    stopCatEgressPoll,
    syncCatEgressPoll,
} from './egress';
import { refreshOverviewCatStatus, renderWorkspaceRuntime } from './overview';
import {
    maskLocalKey,
    refreshActivity,
    refreshTraffic,
    stopActivityPoll,
    stopTrafficPoll,
} from './polling';
import { renderWarmupCard, syncWarmupPlacement } from './settings';
import { embedded, inDesktop, pageParams, workspaceState } from './state';
import type { CatRelayConfig, GuestOrigin } from './types';
import { loadSoftwareUpdateStatus } from './updater';

let navigationTrigger: HTMLElement | null = null;
let terminalLeaveRepaintSeq = 0;

export function showRequestsView(view: string | undefined): void {
    const normalized: 'log' | 'usage' = view === 'usage' ? 'usage' : 'log';
    workspaceState.requestsView = normalized;
    for (const button of document.querySelectorAll<HTMLElement>('[data-requests-view]')) {
        const active = button.dataset.requestsView === normalized;
        button.setAttribute('aria-pressed', String(active));
        const controlsId = button.getAttribute('aria-controls');
        const panel = controlsId ? document.getElementById(controlsId) : null;
        if (panel) panel.hidden = !active;
    }
    if (normalized === 'usage' && workspaceState.nodeSnapshot) {
        window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
    } else if (normalized === 'log') {
        window.modelcatHistory?.onLogShow?.();
    }
}

export function guestOrigin(): GuestOrigin {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trigger = navigationTrigger || active;
    return {
        page: workspaceState.currentPage,
        scroll: window.scrollY,
        triggerId: trigger?.id,
        node: trigger?.dataset.node,
    };
}

export function showPage(
    rawTab: string,
    focus = false,
    fromHost = false,
    traceReturn = false
): void {
    const navigation = window.modelcatNavigation;
    const tab = navigation?.resolvePageId
        ? navigation.resolvePageId(rawTab, 'overview')
        : navigation?.pageFor(rawTab)?.id || 'overview';
    document.body.dataset.activePage = tab;
    if (tab === 'terminal') {
        window.scrollTo(0, 0);
        document.documentElement.scrollTop = 0;
        if (document.body) document.body.scrollTop = 0;
    }
    if (tab === workspaceState.currentPage) {
        if (focus) $<HTMLElement>('#page-title')?.focus({ preventScroll: true });
        return;
    }
    const origin = guestOrigin();
    const prevPage = workspaceState.currentPage;
    const currentPage = workspaceState.currentPage;
    if (currentPage === 'models') maskLocalKey();
    if (currentPage === 'models') window.modelcatConnections?.onHide?.();
    if (currentPage === 'local') window.modelcatLauncher?.onHide?.();
    if (currentPage === 'terminal') {
        window.modelcatTerminal?.onHide?.();
        const terminalRoot = $('#terminal-workspace');
        const activeEl = document.activeElement;
        if (terminalRoot && activeEl instanceof HTMLElement && terminalRoot.contains(activeEl)) {
            activeEl.blur();
        }
    }
    if (currentPage === 'egress' && tab !== 'egress') {
        clearCatEgressProxyWarmupTimer();
        stopCatEgressPoll();
    }
    if (currentPage === 'network') {
        setCatRelayKeyVisible(false);
        const configDialog = $<HTMLDialogElement>('#config-editor');
        if (configDialog?.open) configDialog.close();
    }
    if (currentPage === 'remote') {
        closeCatNodeBindingPanel();
    }
    window.modelcatHistory?.dismissDetail();
    window.modelcatConnections?.dismissEditor();
    if (currentPage !== tab) {
        window.modelcatTerminal?.closeTransientOverlay?.();
    }
    workspaceState.currentPage = tab;

    document.querySelectorAll<HTMLElement>('[data-tab-pane]').forEach(pane => {
        pane.hidden = pane.dataset.tabPane !== tab;
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
    if (tab !== 'overview') stopTrafficPoll();
    syncWarmupPlacement(workspaceState.nodeSnapshot);
    const connEl = $<HTMLElement>('#connection');
    if (connEl) connEl.hidden = tab !== 'overview';
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();

    navigation?.select(tab, focus);
    if (inDesktop) {
        pageParams.set('page', tab);
        history.replaceState(null, '', location.pathname + '?' + pageParams);
    } else {
        pageParams.delete('page');
        const nextSearch = pageParams.toString() ? '?' + pageParams.toString() : '';
        const nextHash = tab === 'overview' ? '' : '#' + tab;
        history.replaceState(null, '', location.pathname + nextSearch + nextHash);
    }
    if (workspaceState.reportedReady && !fromHost) {
        parent.postMessage(
            { type: 'page', page: tab, origin: traceReturn ? null : origin, traceReturn },
            '*'
        );
    }
    window.scrollTo(0, 0);
    const repaintSeq = ++terminalLeaveRepaintSeq;
    const workspaceMain = document.querySelector('.workspace-main');
    if (workspaceMain instanceof HTMLElement && workspaceMain.style.transform) {
        workspaceMain.style.removeProperty('transform');
    }
    if (prevPage === 'terminal' && tab !== 'terminal') {
        requestAnimationFrame(() => {
            if (repaintSeq !== terminalLeaveRepaintSeq || workspaceState.currentPage !== tab) return;
            const mainEl = document.querySelector('.workspace-main');
            if (!(mainEl instanceof HTMLElement)) return;
            void mainEl.offsetHeight;
            window.scrollTo(0, 0);
            mainEl.style.transform = 'translateZ(0)';
            void mainEl.offsetHeight;
            requestAnimationFrame(() => {
                if (repaintSeq !== terminalLeaveRepaintSeq) return;
                mainEl.style.removeProperty('transform');
            });
        });
    }
    if (tab === 'overview') {
        if (workspaceState.nodeSnapshot) {
            window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
        }
        void refreshTraffic();
        if (workspaceState.token) void refreshOverviewCatStatus(false);
    }
    if (tab === 'requests' && workspaceState.nodeSnapshot) {
        if (workspaceState.requestsView === 'usage') {
            window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
        } else {
            void window.modelcatHistory?.load();
        }
    }
    if (tab === 'models') {
        if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
        window.modelcatConnections?.onShow?.();
    }
    if (tab === 'egress' && workspaceState.token) {
        if (!workspaceState.catRelayLoading && !workspaceState.catRelaySettingsBusy) {
            if (!workspaceState.catRelayLoaded) {
                void loadCatRelaySettings(true, {
                    silent: Boolean(workspaceState.catEgressProfile),
                });
            } else if (!isCatEgressPrewarmFresh()) {
                void loadCatRelaySettings(true, { silent: true });
            }
        }
        if (!workspaceState.catEgressProxyInFlight) {
            if (workspaceState.catEgressProxyStatus?.starting) {
                workspaceState.catEgressProxyWarmupAttempts = 0;
                clearCatEgressProxyWarmupTimer();
                void loadStandaloneEgressProxyStatus();
            } else if (!isCatEgressProxyFresh() && !workspaceState.catRelayLoading) {
                void loadStandaloneEgressProxyStatus();
            }
        }
        syncCatEgressPoll();
        if (workspaceState.catRelayLoaded && !workspaceState.catRelayLoading) {
            maybeAutoProbeCatEgress();
        }
    }
    if (tab === 'local') {
        window.modelcatLauncher?.onShow();
        if (workspaceState.token && !workspaceState.catRelaySettingsState) {
            void api<CatRelayConfig>('/api/cat-relay/config')
                .then(cfg => {
                    renderCatRelayConfigCard(cfg);
                    window.modelcatLauncher?.refresh?.();
                })
                .catch(() => {});
        }
    }
    if (tab === 'terminal') {
        window.modelcatTerminal?.onShow?.();
    }
    if (tab === 'remote' && workspaceState.token) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    if (tab === 'network' && workspaceState.token) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
        if (!embedded) void loadSoftwareUpdateStatus(false);
    }
    if (tab === 'overview' || tab === 'models' || tab === 'local' || tab === 'requests') {
        void refreshActivity();
    } else {
        stopActivityPoll();
    }
}

export function openEgressPage(): void {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
        parent.postMessage({ type: 'host', action: 'egress', origin: guestOrigin() }, '*');
        return;
    }
    const alreadyEgress = workspaceState.currentPage === 'egress';
    showPage('egress', true);
    if (
        alreadyEgress &&
        workspaceState.token &&
        !workspaceState.catRelayLoading &&
        !workspaceState.catRelaySettingsBusy &&
        !isCatEgressPrewarmFresh()
    ) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
        if (!isCatEgressProxyFresh() && !workspaceState.catEgressProxyInFlight) {
            void loadStandaloneEgressProxyStatus();
        }
    }
}

export function openBindingSettings(): void {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
        parent.postMessage(
            { type: 'host', action: 'settings', section: 'cat-account', origin: guestOrigin() },
            '*'
        );
        return;
    }
    const alreadyRemote = workspaceState.currentPage === 'remote';
    showPage('remote', true);
    if (alreadyRemote && workspaceState.token) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $<HTMLElement>('#cat-private-bridge-card');
    if (card) card.scrollIntoView({ block: 'start' });
    const targetBtn = $<HTMLButtonElement>('#cat-node-binding-import');
    if (targetBtn && !targetBtn.disabled) targetBtn.focus({ preventScroll: true });
    else $<HTMLButtonElement>('#cat-node-binding-paste-btn')?.focus({ preventScroll: true });
}

export function openCatRelaySettings(section = 'cat-relay'): void {
    window.modelcatHistory?.dismissDetail?.();
    const targetSection = typeof section === 'string' && section ? section : 'cat-relay';
    const cleanTarget = targetSection.trim().toLowerCase();
    if (cleanTarget === 'egress') {
        openEgressPage();
        return;
    }
    if (
        cleanTarget === 'remote' ||
        cleanTarget === 'bridge' ||
        cleanTarget === 'binding' ||
        cleanTarget === 'cat-account'
    ) {
        openBindingSettings();
        return;
    }
    if (embedded) {
        parent.postMessage({ type: 'host', action: 'settings', section: targetSection }, '*');
        return;
    }
    const alreadyNetwork = workspaceState.currentPage === 'network';
    showPage('network', true);
    if (alreadyNetwork && workspaceState.token) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $<HTMLElement>('#cat-relay-settings-card');
    if (card) card.scrollIntoView({ block: 'start' });
    ($<HTMLInputElement>('#cat-relay-key-input') ||
        $<HTMLInputElement>('#cat-relay-gateway-input'))?.focus();
}

export function openWalletSettings(): void {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
        parent.postMessage({ type: 'host', action: 'settings', section: 'cat-wallet' }, '*');
        return;
    }
    const alreadyNetwork = workspaceState.currentPage === 'network';
    showPage('network', true);
    if (alreadyNetwork && workspaceState.token) {
        void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $<HTMLElement>('#cat-account-card');
    if (card) card.scrollIntoView({ block: 'start' });
    $<HTMLButtonElement>('#cat-account-refresh')?.focus({ preventScroll: true });
}

export function handleHashRoute(): void {
    const rawHash = (location.hash || '').replace(/^#/, '').trim();
    if (!rawHash || rawHash.includes('=')) return;
    const lowered = rawHash.toLowerCase();
    if (['seller', 'billing', 'earnings'].includes(lowered)) {
        history.replaceState(null, '', location.pathname + location.search);
        showPage('overview', false);
        return;
    }
    const resolved = window.modelcatNavigation?.pageFor(lowered);
    if (resolved && !resolved.host) {
        showPage(resolved.id, false);
    }
}

export function initNavigationListeners(): void {
    document.querySelectorAll<HTMLElement>('[data-requests-view]').forEach(button => {
        button.addEventListener('click', () => showRequestsView(button.dataset.requestsView));
    });

    document.addEventListener(
        'click',
        event => {
            const target = event.target as HTMLElement | null;
            const trigger = target?.closest<HTMLElement>('button, a, [role="button"]') || null;
            if (trigger) {
                navigationTrigger = trigger;
                window.setTimeout(() => {
                    if (navigationTrigger === trigger) navigationTrigger = null;
                }, 0);
            }
        },
        true
    );

    window.modelcatNavigation?.onNavigate(tab => showPage(tab, true));

    window.modelcatNavigateTo = (tab, opts = {}) => {
        if (!tab) return;
        showPage(tab, true);
        if (tab === 'models' && opts?.openAdd) {
            requestAnimationFrame(() => $<HTMLButtonElement>('#add-connection-btn')?.click());
        }
    };

    document.querySelectorAll<HTMLButtonElement>('[data-open-tab]').forEach(button => {
        button.addEventListener('click', () => {
            const targetTab = button.dataset.openTab;
            if (!targetTab || button.disabled) return;
            if (targetTab === 'binding-settings') {
                openBindingSettings();
                return;
            }
            if (embedded && targetTab === 'network') {
                parent.postMessage({ type: 'host', action: 'settings', section: 'proxy' }, '*');
                return;
            }
            showPage(targetTab, true);
        });
    });

    window.addEventListener('hashchange', handleHashRoute);
}

export function resolveInitialPage(): void {
    const navigation = window.modelcatNavigation;
    const rawHashTab = (location.hash || '').replace(/^#/, '').trim();
    const rawPageParam = (pageParams.get('page') || '').trim();
    const rawSectionParam = (pageParams.get('section') || pageParams.get('tab') || '')
        .trim()
        .toLowerCase();
    let initialTabParam = rawPageParam || (rawHashTab && !rawHashTab.includes('=') ? rawHashTab : '');
    if (!inDesktop && rawPageParam.toLowerCase() === 'settings') {
        const sec =
            rawSectionParam ||
            (rawHashTab && !rawHashTab.includes('=') ? rawHashTab.toLowerCase() : '');
        if (['remote', 'bridge', 'binding', 'cat-account'].includes(sec)) initialTabParam = 'remote';
        else if (sec === 'egress') initialTabParam = 'egress';
        else initialTabParam = 'network';
    }
    let cleanedRetiredUrl = false;
    if (['seller', 'billing', 'earnings'].includes(rawPageParam.toLowerCase())) {
        pageParams.delete('page');
        cleanedRetiredUrl = true;
    }
    if (['seller', 'billing', 'earnings'].includes(rawHashTab.toLowerCase())) {
        cleanedRetiredUrl = true;
    }
    if (cleanedRetiredUrl) {
        const nextSearch = pageParams.toString() ? '?' + pageParams.toString() : '';
        history.replaceState(null, '', location.pathname + nextSearch);
    }
    const resolvedId = navigation?.resolvePageId
        ? navigation.resolvePageId(initialTabParam, 'overview')
        : initialTabParam;
    const initialPage = navigation?.pageFor(resolvedId);
    showPage(initialPage && !initialPage.host ? initialPage.id : 'overview');
}
