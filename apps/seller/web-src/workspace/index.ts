import { api, setUnauthorizedHandler } from './api';
import {
    clearLastGoodCatSummary,
    closeCatNodeBindingPanel,
    initCatAccountListeners,
    loadCatAccountSummary,
    syncCatAccountControlsDisabled,
} from './cat-account';
import { initCatRelayConfigListeners } from './cat-relay-config';
import { startStandaloneDocking } from './docking';
import { $, formatFriendlyApiError, getErrorMessage, notify } from './dom';
import {
    clearCatEgressCheckState,
    initEgressListeners,
    loadCatRelaySettings,
    loadStandaloneEgressProxyStatus,
    resetCatEgressPrewarmCache,
} from './egress';
import { resolveCatEgressGatewayBase } from './egress-format';
import { initEmbeddedChromeGuards, initHostBridge } from './host-bridge';
import {
    initNavigationListeners,
    openCatRelaySettings,
    openEgressPage,
    openWalletSettings,
    resolveInitialPage,
    showPage,
} from './navigation';
import {
    initOverviewListeners,
    syncRemoteTargetCopy,
    syncUnlockTokenToggle,
} from './overview';
import { initPollingListeners, maskLocalKey, refresh } from './polling';
import { initSettingsListeners } from './settings';
import { embedded, inDesktop, isSshHost, workspaceState } from './state';
import { initUpdaterListeners, loadSoftwareUpdateStatus } from './updater';

function configureSiblingBundles(): void {
    window.modelcatFormatApiError = formatFriendlyApiError;

    window.modelcatConnections?.configure(api, refresh, {
        embedded,
        inDesktop,
        openCatRelaySettings,
        onCatRelayConfigChanged(detail = null) {
            const kind = detail?.kind || 'config';
            workspaceState.lastOverviewCatSyncAt = 0;
            if (kind === 'bridge' || kind === 'binding') {
                if (kind === 'binding') {
                    clearCatEgressCheckState();
                    resetCatEgressPrewarmCache();
                    window.modelcatConnections?.invalidateCatRelay?.();
                }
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
                } else if (!embedded && kind === 'binding' && workspaceState.token) {
                    void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                }
            } else {
                workspaceState.catRelaySettingsDirty = false;
                clearCatEgressCheckState();
                resetCatEgressPrewarmCache();
                window.modelcatConnections?.invalidateCatRelay?.();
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
                } else if (!embedded && workspaceState.token) {
                    void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
                }
            }
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind }, '*');
        },
    });

    window.modelcatHistory?.configure?.({
        api,
        getCatSummary: () => workspaceState.catAccountSummary,
        getCatGatewayBase: () => resolveCatEgressGatewayBase(),
        openWalletSettings,
    });

    window.modelcatLauncher?.configure(api, message => notify(message), {
        openPool(filter = 'all', addKind = null) {
            showPage('models', true);
            window.modelcatConnections?.showSource(filter, false);
            if (addKind) window.modelcatConnections?.openAdd(addKind);
        },
        openEmbeddedTerminal(session) {
            if (embedded && isSshHost) {
                parent.postMessage({ type: 'page', page: 'terminal', session }, '*');
                return;
            }
            showPage('terminal', true);
            window.modelcatTerminal?.attachSession?.(session);
        },
        openEgress: openEgressPage,
        getCatEgressUrl: () => resolveCatEgressGatewayBase() + '/market?view=buyer&tab=egress',
        openCatKeySettings: () => openCatRelaySettings('cat-relay'),
        hasCatBuyerKey: () =>
            Boolean(
                workspaceState.catRelaySettingsState?.has_api_key ||
                    workspaceState.catRelaySettingsState?.token_source === 'global_key' ||
                    workspaceState.catAccountSummary?.configured
            ),
    });

    window.modelcatTerminal?.configure(api, message => notify(message), {
        openLauncher() {
            showPage('local', true);
        },
        openTerminalPage() {
            showPage('terminal', false);
        },
        openEgress: openEgressPage,
        getCatEgressUrl: () => resolveCatEgressGatewayBase() + '/market?view=buyer&tab=egress',
        getAuthToken: () => workspaceState.token || '',
        onBadgeChange(badge) {
            if (embedded) parent.postMessage({ type: 'terminal-badge', ...badge }, '*');
        },
    });
}

export function initWorkspace(): void {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (fragment.has('token')) {
        workspaceState.token = fragment.get('token') || '';
        sessionStorage.setItem('node-token', workspaceState.token);
        history.replaceState(null, '', location.pathname + location.search);
    }

    const unlockEl = $<HTMLElement>('#unlock');
    if (unlockEl) unlockEl.hidden = Boolean(workspaceState.token);

    if (inDesktop) {
        document.body.classList.add('desktop');
        document.querySelectorAll<HTMLElement>('[data-host-link]').forEach(link => {
            link.hidden = false;
        });
    }

    initEmbeddedChromeGuards();

    setUnauthorizedHandler(() => {
        maskLocalKey();
        closeCatNodeBindingPanel();
        clearLastGoodCatSummary();
        workspaceState.catAccountSummary = null;
        workspaceState.catLocalBridgeState = null;
        syncCatAccountControlsDisabled();
        const unlock = $<HTMLElement>('#unlock');
        if (unlock) unlock.hidden = false;
        $('#app')?.classList.add('hidden');
        syncUnlockTokenToggle();
    });

    configureSiblingBundles();
    initOverviewListeners();
    initCatRelayConfigListeners();
    initEgressListeners();
    initCatAccountListeners();
    initSettingsListeners();
    initUpdaterListeners();
    initNavigationListeners();

    resolveInitialPage();
    syncRemoteTargetCopy();
    syncUnlockTokenToggle();

    if (workspaceState.token) {
        startStandaloneDocking();
        refresh().catch(e => notify(getErrorMessage(e)));
        if (!embedded) {
            window.setTimeout(() => {
                if (workspaceState.softwarePassiveUpdateChecked) return;
                workspaceState.softwarePassiveUpdateChecked = true;
                void loadSoftwareUpdateStatus(false);
            }, 3000);
        }
    }

    initPollingListeners();
    initHostBridge();
}
