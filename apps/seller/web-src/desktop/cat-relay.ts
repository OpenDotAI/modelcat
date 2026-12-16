import { byId, invoke } from './dom';
import { desktopState, isLocalHost } from './state';
import { sendToGuest } from './guest-bridge';
import { startWorkspace } from './lifecycle';
import { getCurrentPage, openPage, syncSettingsOfflineBar } from './navigation';
import { renderHostEgressTraffic } from './egress-format';
import {
    clearHostEgressCheckState,
    egressState,
    hostEgressCheckFingerprint,
    isHostEgressPrewarmFresh,
    isHostEgressProfileFresh,
    isHostEgressProxyFresh,
    isHostEgressRegionsFresh,
    maybeAutoProbeHostEgress,
    probeHostCatRelayProfile,
    probeHostTerminalProxyStatus,
    renderHostEgressProfile,
    resetHostEgressPrewarmCache,
    resetHostEgressProxyOffline,
    resolveHostEgressRegionKey,
    setHostEgressAlert,
    setHostEgressCheckButtonState,
    setHostEgressCheckLine,
    setHostEgressConflictNote,
    stopHostEgressPoll,
    syncHostEgressPoll,
    updateHostEgressCheckButton,
} from './egress';
import {
    catAccountState,
    clearHostCatAccountRetry,
    clearLastGoodCatSummary,
    loadHostCatAccountSummary,
    renderSidebarCatPill,
    resetHostCatAccountCardOffline,
    resetHostCatAccountWalletDom,
    resolveHostCatKeysUrl,
    resolveHostCatPortalUrl,
    setHostCatAccountStatus,
    updateHostCatPortalLinks,
} from './cat-account';
import {
    renderHostLocalCatBridgeState,
    syncHostCatAccountControlsDisabled,
} from './remote-access';
import {
    DEFAULT_CAT_GATEWAY_URL,
    isCustomCatGatewayUrl,
    isHostCatGatewayExpanded,
    isHostCatGatewayUserToggled,
    renderHostCatGatewaySummary,
    renderHostCatRelayRegionsPills,
    setHostCatGatewayExpanded,
    setHostCatGatewayUserToggled,
    setHostCatRelayControlsDisabled,
    setHostCatRelayKeyVisible,
    setHostCatRelaySaveStatus,
    syncHostCatRelayKeyToggle,
} from './cat-relay-ui';
import type {
    HostCatAccountSummary,
    HostCatRelayConfig,
    HostCatRelayRegionsResponse,
    HostCatSaveAction,
} from './types';

export {
    DEFAULT_CAT_GATEWAY_URL,
    formatCatGatewayHost,
    isCustomCatGatewayUrl,
    normalizeCatGatewayUrl,
    renderHostCatGatewaySummary,
    renderHostCatRelayRegionsPills,
    setHostCatGatewayExpanded,
    setHostCatRelayControlsDisabled,
    setHostCatRelayKeyVisible,
    setHostCatRelaySaveStatus,
    syncHostCatRelayKeyToggle,
} from './cat-relay-ui';

let hostCatRelayState: HostCatRelayConfig | null = null;
let hostCatRelayDirty = false;
let hostCatRelayEditing = false;
let hostCatRelayBusy = false;
let hostCatRelayLoading = false;
let hostCatRelayLoaded = false;
let hostCatRelayLoadSeq = 0;
let hostCatRelayProbeSeq = 0;
let hostCatRelayWasOnline = false;
let hostCatClearKeyArmed = false;
let hostCatClearKeyTimer = 0;

export function getHostCatRelayState(): HostCatRelayConfig | null {
    return hostCatRelayState;
}

export function getHostCatRelayLoadSeq(): number {
    return hostCatRelayLoadSeq;
}

export function isHostCatRelayLoading(): boolean {
    return hostCatRelayLoading;
}

export function isHostCatRelayLoaded(): boolean {
    return hostCatRelayLoaded;
}

export function setHostCatRelayLoaded(loaded: boolean): void {
    hostCatRelayLoaded = loaded;
}

export function setHostCatRelayDirty(dirty: boolean): void {
    hostCatRelayDirty = dirty;
}

export function getHostCatRelayDirty(): boolean {
    return hostCatRelayDirty;
}

export function setHostCatRelayEditing(editing: boolean): void {
    hostCatRelayEditing = editing;
}

export function isHostCatRelayBusy(): boolean {
    return hostCatRelayBusy;
}

export function resetCatRelayCache(): void {
    hostCatRelayLoadSeq++;
    hostCatRelayLoading = false;
    hostCatRelayProbeSeq++;
    hostCatRelayLoaded = false;
    hostCatRelayDirty = false;
    hostCatRelayEditing = false;
    hostCatRelayState = null;
    syncHostCatRelayCollapse();
}

export function disarmHostCatClearKey(): void {
    clearTimeout(hostCatClearKeyTimer);
    hostCatClearKeyTimer = 0;
    hostCatClearKeyArmed = false;
    const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
    if (clearBtn) {
        clearBtn.dataset.confirming = 'false';
        clearBtn.classList.remove('danger');
        clearBtn.textContent = '清除 CAT API Key';
        clearBtn.title = '清除已保存的全局 CAT API Key';
    }
}

export function hostCatRelayTargetKey(): string {
    if (desktopState.activeSshHost) {
        return 'ssh_host|' + desktopState.activeSshHost.host_id + '|' + desktopState.activeSshHost.origin;
    }
    return String(desktopState.targetMode || '') + '|' + String(desktopState.targetInfo?.active_url || '');
}


export function hasHostCatBuyerKey(cfg: HostCatRelayConfig | null = hostCatRelayState): boolean {
    return Boolean(cfg?.has_api_key || cfg?.token_source === 'global_key');
}

export function resolveEffectiveCatBalance(summary: HostCatAccountSummary | null | undefined): number | null {
    const balanceUsd = typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
        ? summary.balance_usd
        : null;
    const remainingUsd = typeof summary?.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
        ? summary.remaining_usd
        : null;
    if (balanceUsd !== null && remainingUsd !== null) {
        return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
}

export function isHostCatRelayOnline(): boolean {
    if (desktopState.activeSshHost) return !desktopState.activeSshHost.disconnected;
    if (!desktopState.running || desktopState.stopping || desktopState.bootFailed) return false;
    if (desktopState.targetMode === 'remote_vps' && desktopState.targetInfo?.healthy === false) return false;
    return true;
}

export function isHostCatRelayDirty(): boolean {
    if (!hostCatRelayState) return false;
    const gwVal = (byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value || '').trim();
    const savedGw = (hostCatRelayState.gateway_url || '').trim();
    const keyVal = (byId<HTMLInputElement>('host-cat-relay-key-input')?.value || '').trim();
    return gwVal !== savedGw || Boolean(keyVal);
}

export function updateHostCatRelaySaveButton(): void {
    const saveBtn = byId<HTMLButtonElement>('host-cat-relay-save-btn');
    if (!saveBtn) return;
    const dirty = isHostCatRelayDirty();
    hostCatRelayDirty = dirty;
    saveBtn.disabled = hostCatRelayBusy || !isHostCatRelayOnline() || !dirty;
}

export function syncHostCatRelayCollapse(): void {
    const panel = byId('host-cat-relay-panel');
    const readyBar = byId('host-cat-relay-ready-bar');
    const form = byId('host-cat-relay-form');
    const cancelBtn = byId('host-cat-relay-cancel-btn');
    const online = isHostCatRelayOnline();
    const hasBuyerKey = hasHostCatBuyerKey();
    const collapsed = online && hasBuyerKey && !hostCatRelayEditing;
    if (panel) panel.dataset.collapsed = String(collapsed);
    if (readyBar) readyBar.hidden = !collapsed;
    if (form) form.hidden = collapsed;
    if (cancelBtn) cancelBtn.hidden = !hasBuyerKey;
    if (!collapsed && hostCatClearKeyArmed) disarmHostCatClearKey();
}

export function renderHostCatRelayConfig(cfg: HostCatRelayConfig | null | undefined): void {
    if (!cfg) return;
    hostCatRelayState = cfg;
    if (!hasHostCatBuyerKey(cfg)) hostCatRelayEditing = false;
    const badge = byId('host-cat-relay-status-badge');
    const keyMaskEl = byId('host-cat-relay-key-mask');
    const gatewayInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
    const gatewayHint = byId('host-cat-relay-gateway-hint');
    const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
    const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
    const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';

    if (badge && window.modelcatVisuals) {
        if (hasHostCatBuyerKey(cfg)) {
            window.modelcatVisuals.stateBadge(badge, 'online', '已就绪');
            if (keyMaskEl) {
                keyMaskEl.textContent = masked || '全局 CAT API Key';
                keyMaskEl.hidden = false;
            }
        } else if (cfg.token_source === 'bound_node') {
            window.modelcatVisuals.stateBadge(badge, 'idle', '未配置 CAT API Key');
            if (keyMaskEl) {
                keyMaskEl.textContent = '';
                keyMaskEl.hidden = true;
            }
        } else {
            window.modelcatVisuals.stateBadge(badge, 'idle', '未配置');
            if (keyMaskEl) {
                keyMaskEl.textContent = '';
                keyMaskEl.hidden = true;
            }
        }
    }
    if (gatewayInput && !hostCatRelayDirty) {
        gatewayInput.value = cfg.gateway_url || '';
        gatewayInput.placeholder = cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
    }
    if (!hostCatRelayDirty && !isHostCatGatewayUserToggled()) {
        setHostCatGatewayExpanded(isCustomCatGatewayUrl(cfg.gateway_url));
    }
    renderHostCatGatewaySummary(cfg);
    if (gatewayHint) {
        gatewayHint.textContent = cfg.gateway_url
            ? '当前全局 CAT 网关：' + (cfg.effective_gateway_url || '')
            : '当前默认使用 ' + (cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) + (cfg.bound_gateway ? '（来自已绑定节点）' : '');
    }
    if (keyInput) {
        keyInput.placeholder = cfg.token_source === 'global_key'
            ? '输入新 CAT API Key 以替换（留空保持不变）'
            : cfg.token_source === 'bound_node'
                ? '已复用绑定节点凭据（可选填新 CAT API Key 覆盖）'
                : '粘贴 CAT API Key (sk-...)';
    }
    if (clearBtn) {
        clearBtn.hidden = !cfg.has_api_key;
        if (!cfg.has_api_key && hostCatClearKeyArmed) disarmHostCatClearKey();
    }
    syncHostCatRelayCollapse();
    updateHostCatPortalLinks(
        (hostCatRelayDirty ? byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() : '')
        || cfg.effective_gateway_url
        || cfg.gateway_url
        || ''
    );
    syncHostCatRelayKeyToggle();
    updateHostCatRelaySaveButton();
    if (typeof cfg.private_bridge_paused === 'boolean') {
        renderHostLocalCatBridgeState(cfg);
    }
    renderSidebarCatPill();
}

export async function probeHostCatRelayRegions(
    explicitGateway = '',
    { preservePillsWhileLoading = false, preserveOnError = false }: { preservePillsWhileLoading?: boolean; preserveOnError?: boolean } = {}
): Promise<HostCatRelayRegionsResponse | null> {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = hostCatRelayLoadSeq;
    const probeSeq = ++hostCatRelayProbeSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = (): boolean =>
        loadSeq === hostCatRelayLoadSeq &&
        probeSeq === hostCatRelayProbeSeq &&
        isHostCatRelayOnline() &&
        hostCatRelayTargetKey() === targetKey;
    const block = byId('host-cat-regions-block');
    const pills = byId('host-cat-relay-regions-pills');
    const hasRenderedPills = Boolean(pills?.querySelector('.cat-region-pill'));
    if (pills && !preservePillsWhileLoading && !hasRenderedPills) {
        if (block) block.hidden = false;
        pills.replaceChildren(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '正在获取可用节点…',
        }));
    } else if (pills && block && !hasRenderedPills && pills.children.length === 0) {
        block.hidden = false;
        pills.replaceChildren(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '—',
        }));
    }
    try {
        const gw = explicitGateway.trim();
        const res = await invoke<HostCatRelayRegionsResponse>('host_cat_relay_regions', gw ? { gatewayUrl: gw } : {});
        if (!isCurrent()) return null;
        if (preserveOnError && !res?.ok && egressState.regions?.ok) {
            return egressState.regions;
        }
        if (res && (res.ok || !res.configured)) {
            egressState.regionsAt = Date.now();
        }
        renderHostCatRelayRegionsPills(res);
        return res;
    } catch (error) {
        if (!isCurrent()) return null;
        if (preserveOnError && egressState.regions?.ok) {
            return egressState.regions;
        }
        const errRes: HostCatRelayRegionsResponse = { ok: false, configured: true, error: String(error) };
        renderHostCatRelayRegionsPills(errRes);
        return errRes;
    }
}

export async function loadHostCatRelaySettings(
    probeRegions = true,
    { silent = false, backgroundPrewarm = false }: { silent?: boolean; backgroundPrewarm?: boolean } = {}
): Promise<void> {
    if (!isHostCatRelayOnline()) return;
    const seq = ++hostCatRelayLoadSeq;
    const targetKey = hostCatRelayTargetKey();
    const prewarmSeq = backgroundPrewarm ? ++egressState.prewarmSeq : 0;
    hostCatRelayLoading = true;
    if (backgroundPrewarm) {
        egressState.prewarmTargetKey = targetKey;
        egressState.prewarmInFlight = true;
    }
    const prevConfigFingerprint = egressState.configFingerprint;
    const prevCheckFingerprint = egressState.lastCheckFingerprint;
    if (probeRegions && !egressState.profile && (getCurrentPage() === 'egress' || backgroundPrewarm)) {
        renderHostEgressTraffic(null, { pending: true });
        const regionsBlock = byId('host-cat-regions-block');
        const pills = byId('host-cat-relay-regions-pills');
        if (regionsBlock && pills && pills.children.length === 0) {
            regionsBlock.hidden = false;
            pills.replaceChildren(Object.assign(document.createElement('span'), {
                className: 'cat-region-empty',
                textContent: '—',
            }));
        }
    }
    try {
        const cfg = await invoke<HostCatRelayConfig>('host_cat_relay_config_get');
        if (seq !== hostCatRelayLoadSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) return;
        renderHostCatRelayConfig(cfg);
        hostCatRelayLoaded = true;
        egressState.prewarmTargetKey = targetKey;
        const nextFingerprint = hostEgressCheckFingerprint(cfg);
        const configChanged = (Boolean(prevConfigFingerprint) && prevConfigFingerprint !== nextFingerprint)
            || (Boolean(prevCheckFingerprint) && prevCheckFingerprint !== nextFingerprint);
        egressState.configFingerprint = nextFingerprint;
        if (configChanged) {
            clearHostEgressCheckState();
            egressState.profileAt = 0;
            egressState.regionsAt = 0;
        }
        const silentRefresh = Boolean((silent || backgroundPrewarm) && !configChanged && egressState.profile);
        const summaryPromise = loadHostCatAccountSummary();
        const shouldProbeProxy = (getCurrentPage() === 'egress' || backgroundPrewarm) && (configChanged || !isHostEgressProxyFresh()) && !egressState.proxyInFlight;
        const proxyPromise = shouldProbeProxy ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus);
        if (probeRegions) {
            if (cfg?.ready) {
                if (!egressState.profile) {
                    renderHostEgressTraffic(null, { pending: true });
                }
                const needRegions = configChanged || !isHostEgressRegionsFresh();
                const needProfile = configChanged || !isHostEgressProfileFresh() || (getCurrentPage() === 'egress' && !backgroundPrewarm && !silentRefresh);
                await Promise.all([
                    needRegions
                        ? probeHostCatRelayRegions('', {
                            preservePillsWhileLoading: Boolean(egressState.regions) || silentRefresh || backgroundPrewarm,
                            preserveOnError: Boolean(egressState.regions?.ok),
                        })
                        : Promise.resolve(egressState.regions),
                    needProfile
                        ? probeHostCatRelayProfile('', {
                            silent: silentRefresh || backgroundPrewarm || Boolean(egressState.profile),
                            fresh: getCurrentPage() === 'egress' && !backgroundPrewarm,
                            preserveOnError: Boolean(egressState.profile?.ok),
                        })
                        : Promise.resolve(egressState.profile),
                    summaryPromise,
                    proxyPromise,
                ]);
                if (seq === hostCatRelayLoadSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey) {
                    const activeRegion = resolveHostEgressRegionKey();
                    if (egressState.lastCheckRegion && activeRegion !== egressState.lastCheckRegion) {
                        clearHostEgressCheckState();
                    }
                    syncHostEgressPoll();
                    if (getCurrentPage() === 'egress' || backgroundPrewarm) {
                        maybeAutoProbeHostEgress({ allowBackground: backgroundPrewarm });
                    }
                }
            } else {
                stopHostEgressPoll();
                renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
                renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
                egressState.profileAt = Date.now();
                egressState.regionsAt = Date.now();
                await Promise.all([summaryPromise, proxyPromise]);
            }
        } else {
            await Promise.all([summaryPromise, proxyPromise]);
        }
    } catch (error) {
        if (seq !== hostCatRelayLoadSeq) return;
        egressState.prewarmTargetKey = '';
        if (!egressState.profile) {
            renderHostEgressTraffic(null);
            const regionsBlock = byId('host-cat-regions-block');
            const pills = byId('host-cat-relay-regions-pills');
            if (regionsBlock && pills && !pills.querySelector('.cat-region-pill')) {
                regionsBlock.hidden = true;
                pills.replaceChildren();
            }
        }
        const badge = byId('host-cat-relay-status-badge');
        if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, 'offline', '读取失败');
        const keyMaskErr = byId('host-cat-relay-key-mask');
        if (keyMaskErr) {
            keyMaskErr.textContent = '';
            keyMaskErr.hidden = true;
        }
        if (!backgroundPrewarm) {
            setHostCatRelaySaveStatus(String(error), 'error');
            if (getCurrentPage() === 'remote') setHostCatAccountStatus('无法读取远程访问状态：' + String(error), 'error');
        }
        clearHostCatAccountRetry(false);
        catAccountState.seq++;
        catAccountState.summary = null;
        catAccountState.state = 'error';
        resetHostCatAccountWalletDom('无法读取 CAT 账户状态', '暂时无法读取 CAT 账户摘要，请点击「刷新状态」重试。');
        renderSidebarCatPill();
    } finally {
        if (seq === hostCatRelayLoadSeq) hostCatRelayLoading = false;
        if (backgroundPrewarm && prewarmSeq === egressState.prewarmSeq) egressState.prewarmInFlight = false;
    }
}

export function syncHostCatRelayPanel(forceLoad = false): void {
    const form = byId('host-cat-relay-form');
    const offlineStartBtn = byId<HTMLButtonElement>('host-cat-relay-start-btn');
    if (!form) return;
    const online = isHostCatRelayOnline();
    syncSettingsOfflineBar();
    const egressOfflineText = byId('host-egress-offline')?.querySelector('.muted');
    if (egressOfflineText) {
        egressOfflineText.textContent = desktopState.targetMode === 'remote_vps'
            ? '远程节点暂未连接，请在「设置 → 通用」中检查连接状态'
            : '启动工作区后可查看固定出口状态';
    }
    const remoteOfflineText = byId('host-remote-offline')?.querySelector('.muted');
    if (remoteOfflineText) {
        remoteOfflineText.textContent = desktopState.targetMode === 'remote_vps'
            ? '远程节点暂未连接，请在「设置 → 通用」中检查连接状态'
            : '工作区未启动，启动后可管理远程访问';
    }
    for (const startBtnEl of [offlineStartBtn, byId<HTMLButtonElement>('host-egress-start-btn'), byId<HTMLButtonElement>('host-remote-start-btn')]) {
        if (!startBtnEl) continue;
        startBtnEl.hidden = online || !isLocalHost();
        startBtnEl.disabled = desktopState.busy || desktopState.starting || desktopState.stopping;
        const label = desktopState.starting ? '正在启动…' : '启动工作区';
        if (startBtnEl.textContent !== label) {
            startBtnEl.replaceChildren(document.createTextNode(label));
            window.modelcatVisuals?.setIcon(startBtnEl, 'play');
        }
    }
    form.dataset.offline = String(!online);
    if (!online) {
        hostCatRelayLoadSeq++;
        hostCatRelayLoading = false;
        hostCatRelayProbeSeq++;
        egressState.profileSeq++;
        egressState.proxySeq++;
        egressState.proxyInFlight = false;
        egressState.profile = null;
        egressState.regions = null;
        egressState.proxyStatus = null;
        stopHostEgressPoll();
        resetHostEgressProxyOffline();
        resetHostEgressPrewarmCache();
        egressState.profileSeq++;
        egressState.checkSeq++;
        hostCatRelayWasOnline = false;
        hostCatRelayLoaded = false;
        hostCatRelayDirty = false;
        hostCatRelayEditing = false;
        hostCatRelayState = null;
        egressState.configFingerprint = '';
        egressState.profile = null;
        egressState.regions = null;
        egressState.checking = false;
        setHostEgressCheckButtonState('idle');
        disarmHostCatClearKey();
        setHostCatRelayKeyVisible(false);
        const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        if (gwInput) {
            gwInput.value = '';
            gwInput.placeholder = DEFAULT_CAT_GATEWAY_URL;
        }
        setHostCatGatewayUserToggled(false);
        setHostCatGatewayExpanded(false);
        renderHostCatGatewaySummary(null);
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (keyInput) {
            keyInput.value = '';
            keyInput.placeholder = '粘贴 CAT API Key (sk-...)';
        }
        syncHostCatRelayCollapse();
        setHostCatRelayControlsDisabled(true);
        const badge = byId('host-cat-relay-status-badge');
        if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, 'idle', '工作区未启动');
        const keyMaskOffline = byId('host-cat-relay-key-mask');
        if (keyMaskOffline) {
            keyMaskOffline.textContent = '';
            keyMaskOffline.hidden = true;
        }
        const regionsBlock = byId('host-cat-regions-block');
        if (regionsBlock) regionsBlock.hidden = true;
        const pills = byId('host-cat-relay-regions-pills');
        if (pills) pills.replaceChildren();
        const clearBtn = byId('host-cat-relay-clear-key');
        if (clearBtn) clearBtn.hidden = true;
        const seatPanel = byId('host-egress-panel');
        const seatCard = byId('host-egress-seat-card');
        const seatTitle = byId('host-egress-title');
        const seatDot = byId('host-egress-status-dot');
        const seatBadge = byId('host-egress-seat-badge');
        const manageLink = byId<HTMLAnchorElement>('host-egress-manage-link');
        const telemetryWrap = byId('host-egress-telemetry-wrap');
        const telemetryEl = byId('host-egress-telemetry');
        const telemetryAction = byId('host-egress-telemetry-action');
        if (seatPanel) seatPanel.dataset.mode = 'idle';
        if (seatCard) seatCard.dataset.mode = 'idle';
        if (seatTitle) seatTitle.textContent = '固定出口';
        if (seatDot) seatDot.dataset.tone = 'idle';
        if (seatBadge) {
            seatBadge.dataset.tone = 'idle';
            seatBadge.textContent = '未连接';
        }
        if (manageLink) manageLink.textContent = '管理 ↗';
        if (telemetryWrap) telemetryWrap.hidden = true;
        if (telemetryEl) {
            telemetryEl.replaceChildren();
            telemetryEl.removeAttribute('data-tone');
            telemetryEl.hidden = true;
        }
        if (telemetryAction) telemetryAction.hidden = true;
        renderHostEgressTraffic(null);
        setHostEgressAlert('', false);
        clearHostEgressCheckState();
        setHostEgressConflictNote('');
        updateHostEgressCheckButton();
        setHostCatRelaySaveStatus('');
        updateHostCatPortalLinks();
        resetHostCatAccountCardOffline();
        renderSidebarCatPill();
        return;
    }
    setHostCatRelayControlsDisabled(hostCatRelayBusy);
    syncHostCatAccountControlsDisabled();
    const targetKey = hostCatRelayTargetKey();
    let justCameOnline = false;
    if (!hostCatRelayWasOnline) {
        hostCatRelayWasOnline = true;
        hostCatRelayLoaded = false;
        justCameOnline = true;
    }
    if (!hostCatRelayLoading && !hostCatRelayBusy) {
        if (getCurrentPage() === 'settings' || getCurrentPage() === 'remote') {
            if (forceLoad || !hostCatRelayLoaded) {
                void loadHostCatRelaySettings(true, { silent: hostCatRelayLoaded });
            }
        } else if (getCurrentPage() === 'egress') {
            if (!hostCatRelayLoaded) {
                void loadHostCatRelaySettings(true, { silent: false });
            } else if (forceLoad && !isHostEgressPrewarmFresh()) {
                void loadHostCatRelaySettings(true, { silent: true });
            }
        } else if ((justCameOnline || egressState.prewarmTargetKey !== targetKey) && !egressState.prewarmInFlight) {
            void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
        }
    }
    renderSidebarCatPill();
}

export function initCatRelay(): void {
    setHostCatGatewayExpanded(false);
    byId('host-cat-relay-key-toggle')?.addEventListener('click', () => {
        const input = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (input && !input.disabled && input.value.length > 0) setHostCatRelayKeyVisible(input.type === 'password');
    });
    syncHostCatRelayKeyToggle();


    byId('host-cat-gateway-toggle')?.addEventListener('click', () => {
        setHostCatGatewayUserToggled(true);
        const next = !isHostCatGatewayExpanded();
        setHostCatGatewayExpanded(next, { focus: next });
    });
    byId('host-cat-relay-edit-btn')?.addEventListener('click', () => {
        if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
        disarmHostCatClearKey();
        hostCatRelayEditing = true;
        setHostCatRelaySaveStatus('');
        syncHostCatRelayCollapse();
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (keyInput && !keyInput.disabled) keyInput.focus();
    });
    byId('host-cat-relay-cancel-btn')?.addEventListener('click', () => {
        if (hostCatRelayBusy) return;
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (keyInput) keyInput.value = '';
        setHostCatRelayKeyVisible(false);
        syncHostCatRelayKeyToggle();
        const gwInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        if (gwInput) gwInput.value = hostCatRelayState?.gateway_url || '';
        hostCatRelayDirty = false;
        setHostCatGatewayUserToggled(false);
        setHostCatGatewayExpanded(isCustomCatGatewayUrl(hostCatRelayState?.gateway_url));
        renderHostCatGatewaySummary(hostCatRelayState);
        updateHostCatPortalLinks(hostCatRelayState?.effective_gateway_url || hostCatRelayState?.gateway_url || '');
        setHostCatRelaySaveStatus('');
        hostCatRelayEditing = false;
        updateHostCatRelaySaveButton();
        syncHostCatRelayCollapse();
    });

    byId('host-cat-relay-start-btn')?.addEventListener('click', () => {
        if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });
    byId('host-egress-start-btn')?.addEventListener('click', () => {
        if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });
    byId('host-remote-start-btn')?.addEventListener('click', () => {
        if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });

    byId('host-cat-relay-gateway-input')?.addEventListener('input', () => {
        disarmHostCatClearKey();
        updateHostCatRelaySaveButton();
        renderHostCatGatewaySummary();
        updateHostCatPortalLinks(byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value?.trim() || '');
        setHostCatRelaySaveStatus(hostCatRelayDirty ? '有未保存的更改' : '');
    });
    byId('host-cat-relay-key-input')?.addEventListener('input', () => {
        disarmHostCatClearKey();
        syncHostCatRelayKeyToggle();
        updateHostCatRelaySaveButton();
        setHostCatRelaySaveStatus(hostCatRelayDirty ? '有未保存的更改' : '');
    });

    byId('host-cat-relay-form')?.addEventListener('submit', async event => {
        event.preventDefault();
        if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
        disarmHostCatClearKey();
        const gatewayInput = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
        if (!gatewayInput || !keyInput) return;
        const args: Record<string, unknown> = {
            gatewayUrl: gatewayInput.value.trim(),
        };
        const keyVal = keyInput.value.trim();
        if (keyVal) args.apiKey = keyVal;

        hostCatRelayBusy = true;
        setHostCatRelayControlsDisabled(true);
        setHostCatRelaySaveStatus('正在保存并验证…');
        const reqTargetKey = hostCatRelayTargetKey();
        const reqLoadSeq = hostCatRelayLoadSeq;
        let postSavePrewarm: Promise<unknown> | null = null;
        try {
            const updated = await invoke<HostCatRelayConfig>('host_cat_relay_config_put', args);
            if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
                return;
            }
            hostCatRelayDirty = false;
            hostCatRelayLoaded = true;
            setHostCatGatewayUserToggled(false);
            if (hasHostCatBuyerKey(updated)) hostCatRelayEditing = false;
            keyInput.value = '';
            setHostCatRelayKeyVisible(false);
            renderHostCatRelayConfig(updated);
            egressState.configFingerprint = hostEgressCheckFingerprint(updated);
            clearHostCatAccountRetry(true);
            clearLastGoodCatSummary();
            catAccountState.summary = null;
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
            if (updated?.ready) {
                clearHostEgressCheckState();
                resetHostEgressPrewarmCache();
                egressState.prewarmTargetKey = reqTargetKey;
                const hasBuyerKey = hasHostCatBuyerKey(updated);
                const regionsPromise = probeHostCatRelayRegions('', { preservePillsWhileLoading: Boolean(egressState.regions) });
                const profilePromise = probeHostCatRelayProfile('', { silent: Boolean(egressState.profile), fresh: true });
                const proxyPromise = !egressState.proxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus);
                const summaryPromise = loadHostCatAccountSummary();
                if (hasBuyerKey) {
                    const summary = await summaryPromise;
                    const buyerVerified = Boolean(summary?.configured && (summary.balance_ok || summary.preferences_ok));
                    if (buyerVerified && summary) {
                        const selfFree = summary.preferences_ok && Number.isFinite(summary.self_free_count)
                            ? Number(summary.self_free_count)
                            : 0;
                        const marketPaid = summary.preferences_ok && Number.isFinite(summary.market_paid_count)
                            ? Number(summary.market_paid_count)
                            : 0;
                        const totalModels = selfFree + marketPaid;
                        const msg = totalModels > 0
                            ? ('✓ CAT 账号已连接，已同步 ' + totalModels + ' 个可用模型')
                            : '✓ CAT 账号已连接';
                        const actions: HostCatSaveAction[] = [
                            {
                                label: '前往启动器 →',
                                onClick: () => void openPage('local', true),
                            },
                        ];
                        const balanceUsd = summary.balance_ok && typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                            ? summary.balance_usd
                            : null;
                        const remainingUsd = summary.balance_ok && typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                            ? summary.remaining_usd
                            : null;
                        if (marketPaid > 0) {
                            if (balanceUsd !== null && balanceUsd <= 0) {
                                actions.push({
                                    label: '前往充值 ↗',
                                    href: resolveHostCatPortalUrl(),
                                });
                            } else if (balanceUsd !== null && balanceUsd > 0 && remainingUsd !== null && remainingUsd <= 0) {
                                actions.push({
                                    label: '调整 CAT API Key 限额 ↗',
                                    href: resolveHostCatKeysUrl(),
                                });
                            }
                        }
                        setHostCatRelaySaveStatus(msg, 'ok', actions);
                    } else {
                        const reason = summary?.error || '无法验证 CAT API Key，请检查密钥是否有效';
                        setHostCatRelaySaveStatus('已保存，但 CAT 账号校验未通过：' + reason, 'error');
                    }
                    postSavePrewarm = Promise.allSettled([regionsPromise, profilePromise, proxyPromise]);
                } else {
                    const [probe] = await Promise.all([regionsPromise, profilePromise, summaryPromise, proxyPromise]);
                    if (probe?.ok) {
                        const count = Array.isArray(probe.regions) ? probe.regions.length : 0;
                        setHostCatRelaySaveStatus('✓ 已保存并验证通过，发现 ' + count + ' 个在线区域', 'ok');
                    } else {
                        const reason = probe?.error || '无法连通 CAT 网关';
                        setHostCatRelaySaveStatus('已保存，但账号验证失败：' + reason, 'error');
                    }
                    postSavePrewarm = Promise.resolve();
                }
            } else {
                resetHostEgressPrewarmCache();
                egressState.prewarmTargetKey = reqTargetKey;
                renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
                renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
                egressState.profileAt = Date.now();
                egressState.regionsAt = Date.now();
                await loadHostCatAccountSummary();
                setHostCatRelaySaveStatus('已保存网关地址（尚未配置 CAT API Key）', 'warn');
            }
        } catch (error) {
            if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
                setHostCatRelaySaveStatus('保存失败：' + String(error), 'error');
            }
        } finally {
            hostCatRelayBusy = false;
            setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
            if (postSavePrewarm) {
                void postSavePrewarm.then(() => {
                    if (reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
                        maybeAutoProbeHostEgress({ allowBackground: true });
                    }
                });
            }
        }
    });

    byId('host-cat-relay-clear-key')?.addEventListener('blur', () => {
        if (hostCatClearKeyArmed) disarmHostCatClearKey();
    });
    window.addEventListener('blur', () => {
        if (hostCatClearKeyArmed) disarmHostCatClearKey();
    });
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && hostCatClearKeyArmed) {
            disarmHostCatClearKey();
        }
    });

    byId('host-cat-relay-clear-key')?.addEventListener('click', async () => {
        if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
        const clearBtn = byId<HTMLButtonElement>('host-cat-relay-clear-key');
        if (!hostCatClearKeyArmed) {
            hostCatClearKeyArmed = true;
            if (clearBtn) {
                clearBtn.dataset.confirming = 'true';
                clearBtn.classList.add('danger');
                clearBtn.textContent = '确认清除 CAT API Key？';
                clearBtn.title = '再次点击立即清除全局 CAT API Key（按 Esc 取消）';
            }
            clearTimeout(hostCatClearKeyTimer);
            hostCatClearKeyTimer = setTimeout(() => {
                disarmHostCatClearKey();
            }, 4000);
            return;
        }

        disarmHostCatClearKey();
        hostCatRelayBusy = true;
        setHostCatRelayControlsDisabled(true);
        setHostEgressCheckLine('');
        setHostCatRelaySaveStatus('正在清除全局 CAT API Key…');
        const reqTargetKey = hostCatRelayTargetKey();
        const reqLoadSeq = hostCatRelayLoadSeq;
        let postClearShouldCheck = false;
        try {
            const updated = await invoke<HostCatRelayConfig>('host_cat_relay_config_put', { clearApiKey: true });
            if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
                return;
            }
            const keyInput = byId<HTMLInputElement>('host-cat-relay-key-input');
            if (keyInput) keyInput.value = '';
            setHostCatRelayKeyVisible(false);
            hostCatRelayDirty = false;
            hostCatRelayEditing = false;
            hostCatRelayLoaded = true;
            renderHostCatRelayConfig(updated);
            egressState.configFingerprint = hostEgressCheckFingerprint(updated);
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            clearHostCatAccountRetry(true);
            clearLastGoodCatSummary();
            catAccountState.summary = null;
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'config' });
            if (updated?.ready) {
                egressState.prewarmTargetKey = reqTargetKey;
                setHostCatRelaySaveStatus('已清除全局 CAT API Key，自动复用绑定节点凭据。', 'ok');
                await Promise.all([
                    probeHostCatRelayRegions('', { preservePillsWhileLoading: Boolean(egressState.regions) }),
                    probeHostCatRelayProfile('', { silent: Boolean(egressState.profile), fresh: true }),
                    !egressState.proxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus),
                    loadHostCatAccountSummary(),
                ]);
                postClearShouldCheck = true;
            } else {
                egressState.prewarmTargetKey = reqTargetKey;
                setHostCatRelaySaveStatus('已清除全局 CAT API Key。');
                renderHostCatRelayRegionsPills({ ok: false, configured: false, error: '尚未配置全局 CAT 凭据' });
                renderHostEgressProfile({ ok: false, mode: 'unconfigured', error: '未配置 CAT 网关或 CAT API Key' });
                egressState.profileAt = Date.now();
                egressState.regionsAt = Date.now();
                await loadHostCatAccountSummary();
            }
        } catch (error) {
            if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
                setHostCatRelaySaveStatus('清除失败：' + String(error), 'error');
            }
        } finally {
            hostCatRelayBusy = false;
            setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
            if (postClearShouldCheck && reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
                maybeAutoProbeHostEgress({ allowBackground: true });
            }
        }
    });
}
