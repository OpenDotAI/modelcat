import { byId, invoke } from './dom';
import { desktopState } from './state';
import { isHostFocused, isHostVisible, sendToGuest } from './guest-bridge';
import { getCurrentPage, hostOrigin, openPage, rememberOrigin } from './navigation';
import {
    DEFAULT_CAT_GATEWAY_URL,
    formatCatGatewayHost,
    getHostCatRelayLoadSeq,
    getHostCatRelayState,
    hasHostCatBuyerKey,
    hostCatRelayTargetKey,
    isHostCatRelayOnline,
    loadHostCatRelaySettings,
    normalizeCatGatewayUrl,
} from './cat-relay';
import {
    clearHostEgressCheckState,
    resetHostEgressPrewarmCache,
} from './egress';
import {
    catAccountState,
    clearLastGoodCatSummary,
    loadHostCatAccountSummary,
    renderHostCatAccountSummary,
    resolveHostCatGatewayBase,
    setHostCatAccountStatus,
} from './cat-account';
import type {
    BindingPanelMode,
    HostBridgeQuickBindResponse,
    HostCatRelayConfig,
    HostLocalCatBridgeInput,
    HostLocalCatBridgeState,
    HostRemoteClientGuide,
    NodeBindingCertificate,
    ParsedBindingCertificateResult,
} from './types';

export const remoteAccessState: {
    localBridge: HostLocalCatBridgeState | null;
    privateBridgeMutationSeq: number;
    privateBridgeBusy: boolean;
    quickBindBusy: boolean;
    bindingBusy: boolean;
    bindingOpSeq: number;
    bindingMode: BindingPanelMode;
    bindingCandidate: NodeBindingCertificate | null;
    manualOpen: boolean;
    unbindArmed: boolean;
    unbindTimer: number;
    connectPollTimer: number;
    endpointCopyTimer: number;
    sampleCopyTimer: number;
} = {
    localBridge: null,
    privateBridgeMutationSeq: 0,
    privateBridgeBusy: false,
    quickBindBusy: false,
    bindingBusy: false,
    bindingOpSeq: 0,
    bindingMode: '',
    bindingCandidate: null,
    manualOpen: false,
    unbindArmed: false,
    unbindTimer: 0,
    connectPollTimer: 0,
    endpointCopyTimer: 0,
    sampleCopyTimer: 0,
};

export function clearHostRemoteConnectPoll(): void {
    clearTimeout(remoteAccessState.connectPollTimer);
    remoteAccessState.connectPollTimer = 0;
}

export function resolveHostRemoteCatPrivateUrl(gatewayUrl?: string | null): string {
    return normalizeCatGatewayUrl(gatewayUrl) + '/market?view=buyer&tab=private';
}

export function resolveHostRemoteClientGuide(
    sampleModel: string,
    gatewayOrigin: string,
    sampleWire?: string | null
): HostRemoteClientGuide {
    const bare = String(sampleModel || '').trim().replace(/^my\//i, '').trim().toLowerCase();
    if (!bare || bare.includes('<')) {
        return {
            clientName: '对应模型的原生客户端',
            endpointLabel: 'CAT 接口地址',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    const wire = String(sampleWire || '').trim().toLowerCase();
    if (wire === 'gemini') {
        return {
            clientName: 'Antigravity / Gemini 原生客户端',
            endpointLabel: 'CAT 接口地址（Gemini）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (wire === 'messages') {
        return {
            clientName: 'Claude Code（Anthropic 原生客户端）',
            endpointLabel: 'CAT 接口地址（Anthropic）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (wire === 'responses') {
        return {
            clientName: 'Codex（OpenAI 原生客户端）',
            endpointLabel: 'CAT 接口地址（OpenAI）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    if (wire === 'chat_completions') {
        return {
            clientName: 'OpenAI 兼容客户端',
            endpointLabel: 'CAT 接口地址（OpenAI 兼容）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    if (bare.startsWith('gemini') || bare.startsWith('antigravity') || bare.startsWith('agy') || bare.includes('gemini')) {
        return {
            clientName: 'Gemini CLI（Gemini 原生客户端）',
            endpointLabel: 'CAT 接口地址（Gemini）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (bare.startsWith('claude') || bare.includes('claude')) {
        return {
            clientName: 'Claude Code（Anthropic 原生客户端）',
            endpointLabel: 'CAT 接口地址（Anthropic）',
            endpointUrl: gatewayOrigin,
        };
    }
    if (
        bare.startsWith('gpt')
        || bare.startsWith('o1')
        || bare.startsWith('o3')
        || bare.startsWith('o4')
        || bare.startsWith('codex')
        || bare.startsWith('chatgpt')
    ) {
        return {
            clientName: 'Codex（OpenAI 原生客户端）',
            endpointLabel: 'CAT 接口地址（OpenAI）',
            endpointUrl: gatewayOrigin + '/v1',
        };
    }
    return {
        clientName: '对应模型的原生客户端',
        endpointLabel: 'CAT 接口地址（OpenAI 兼容）',
        endpointUrl: gatewayOrigin + '/v1',
    };
}

export function disarmHostNodeUnbind(): void {
    clearTimeout(remoteAccessState.unbindTimer);
    remoteAccessState.unbindTimer = 0;
    remoteAccessState.unbindArmed = false;
    const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
    if (unbindBtn) {
        unbindBtn.removeAttribute('data-armed');
        unbindBtn.textContent = '解绑';
    }
    const hint = byId('host-node-binding-unbind-hint');
    if (hint) {
        hint.textContent = '';
        hint.removeAttribute('data-tone');
        hint.hidden = true;
    }
}

export function hostBindingRebindWarning(
    candidate: NodeBindingCertificate | null,
    currentLocal: HostLocalCatBridgeState | null
): string {
    if (!candidate || !currentLocal?.bound) return '';
    const configCount = Array.isArray(desktopState.hostWorkspaceConfig?.connections)
        ? desktopState.hostWorkspaceConfig.connections.filter(c => c?.private_bridge_enabled).length
        : 0;
    const count = Math.max(Number(currentLocal.private_bridge_enabled_count || 0), configCount);
    if (count <= 0) return '';
    const nextNodeId = String(candidate.node_id || '').trim();
    const prevNodeId = String(currentLocal.bound_node_id || '').trim();
    const nextGw = String(candidate.gateway_url || '').trim();
    const prevGw = String(currentLocal.bound_gateway_url || '').trim();
    if (nextNodeId !== prevNodeId || nextGw !== prevGw) {
        return `注意：更换节点将取消当前 ${count} 个模型来源的映射`;
    }
    return '';
}

export function renderHostLocalCatBridgeState(local: HostLocalCatBridgeInput | null | undefined): void {
    if (!local) return;
    remoteAccessState.localBridge = {
        bound: Boolean(local.bound),
        bound_node_id: local.bound_node_id || null,
        bound_node_name: local.bound_node_name || null,
        bound_gateway_url: local.bound_gateway_url || local.bound_gateway || null,
        runtime_connection: String(local.runtime_connection || '').trim(),
        private_bridge_paused: Boolean(local.private_bridge_paused),
        private_bridge_enabled_count: Number(local.private_bridge_enabled_count || 0),
        private_bridge_model_count: Number(local.private_bridge_model_count || 0),
        private_bridge_sample_model: local.private_bridge_sample_model || null,
        private_bridge_sample_wire: local.private_bridge_sample_wire || null,
    };
    renderHostRemoteAccessCard();
    syncHostCatAccountControlsDisabled();
}

export function setHostRemoteStatusPill(
    badge: HTMLElement | null,
    tone: string,
    text: string,
    liveDot = false
): void {
    if (!badge) return;
    badge.dataset.tone = tone;
    badge.dataset.live = liveDot ? 'true' : 'false';
    badge.textContent = text;
}

export function scheduleHostRemoteConnectPoll(delayMs = 2000): void {
    clearHostRemoteConnectPoll();
    if (!isHostVisible() || !isHostCatRelayOnline() || !remoteAccessState.localBridge?.bound || remoteAccessState.localBridge.private_bridge_paused) {
        return;
    }
    if (getCurrentPage() !== 'remote') return;
    const targetKey = hostCatRelayTargetKey();
    const loadSeq = getHostCatRelayLoadSeq();
    const effectiveDelay = isHostFocused() ? delayMs : Math.max(delayMs, 12000);
    remoteAccessState.connectPollTimer = setTimeout(() => {
        remoteAccessState.connectPollTimer = 0;
        if (!isHostVisible() || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) {
            return;
        }
        if (getCurrentPage() !== 'remote') return;
        void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
            .then(cfg => {
                if (hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq() || !isHostCatRelayOnline()) {
                    return;
                }
                renderHostLocalCatBridgeState(cfg);
            })
            .catch(() => {
                if (hostCatRelayTargetKey() === targetKey && loadSeq === getHostCatRelayLoadSeq() && isHostCatRelayOnline() && getCurrentPage() === 'remote') {
                    scheduleHostRemoteConnectPoll(3500);
                }
            });
    }, effectiveDelay);
}

export function hasHostRemoteQuickBindCredential(): boolean {
    return Boolean(
        catAccountState.summary?.configured
            || hasHostCatBuyerKey()
            || getHostCatRelayState()?.has_quick_bind_credential
    );
}

export function renderHostRemoteAccessCard(): void {
    const card = byId('host-cat-bridge-card');
    const remoteBadge = byId('host-remote-access-badge');
    const stateUnboundCat = byId('host-remote-state-unbound-cat');
    const stateReady = byId('host-remote-state-ready');
    const stateActive = byId('host-remote-state-active');
    const readyDesc = byId('host-remote-ready-desc');
    const deviceNameEl = byId('host-remote-device-name');
    const mappedCountEl = byId('host-remote-mapped-count');
    const openModelsBtn = byId<HTMLButtonElement>('host-remote-open-models');
    const pauseBtn = byId<HTMLButtonElement>('host-remote-pause-btn');
    const usageCard = byId('host-remote-usage-card');
    const clientNameEl = byId('host-remote-client-name');
    const endpointLabel = byId('host-remote-endpoint-label');
    const endpointCode = byId('host-remote-endpoint-code');
    const sampleModelCode = byId('host-remote-sample-model-code');
    const privatePortalLink = byId<HTMLAnchorElement>('host-remote-cat-private-link');
    const manualToggle = byId<HTMLButtonElement>('host-remote-manual-toggle');
    const manualDrawer = byId('host-remote-manual-drawer');

    const bound = Boolean(remoteAccessState.localBridge?.bound);
    const catConfigured = hasHostRemoteQuickBindCredential();
    const paused = Boolean(remoteAccessState.localBridge?.private_bridge_paused);
    const runtimeConn = remoteAccessState.localBridge?.runtime_connection || '';
    const modelCount = Math.max(0, Number(remoteAccessState.localBridge?.private_bridge_model_count || 0));
    const enabledCount = Math.max(0, Number(remoteAccessState.localBridge?.private_bridge_enabled_count || 0));
    const gatewayOrigin = normalizeCatGatewayUrl(
        remoteAccessState.localBridge?.bound_gateway_url
            || catAccountState.summary?.gateway_url
            || getHostCatRelayState()?.effective_gateway_url
            || DEFAULT_CAT_GATEWAY_URL
    );

    if (bound) {
        if (card) card.dataset.state = 'active';
        if (stateUnboundCat) stateUnboundCat.hidden = true;
        if (stateReady) stateReady.hidden = true;
        if (stateActive) stateActive.hidden = false;
        if (usageCard) usageCard.hidden = false;

        if (paused) {
            setHostRemoteStatusPill(remoteBadge, 'warn', '已暂停', true);
            clearHostRemoteConnectPoll();
        } else if (runtimeConn === 'online' || runtimeConn === 'connected') {
            setHostRemoteStatusPill(remoteBadge, 'ok', '已连接', true);
            scheduleHostRemoteConnectPoll(10_000);
        } else {
            setHostRemoteStatusPill(remoteBadge, 'warn', '连接中', true);
            scheduleHostRemoteConnectPoll(2000);
        }

        if (deviceNameEl) {
            deviceNameEl.textContent = remoteAccessState.localBridge?.bound_node_name
                || remoteAccessState.localBridge?.bound_node_id
                || '本机设备';
        }
        if (mappedCountEl) {
            if (paused) {
                if (modelCount > 0) {
                    mappedCountEl.textContent = '已映射 ' + modelCount + ' 个模型';
                    if (openModelsBtn) openModelsBtn.hidden = true;
                } else if (enabledCount > 0) {
                    mappedCountEl.textContent = '已映射 ' + enabledCount + ' 个来源';
                    if (openModelsBtn) openModelsBtn.hidden = true;
                } else {
                    mappedCountEl.textContent = '尚未映射来源';
                    if (openModelsBtn) openModelsBtn.hidden = false;
                }
            } else if (modelCount > 0) {
                mappedCountEl.textContent = '已映射 ' + modelCount + ' 个模型';
                if (openModelsBtn) openModelsBtn.hidden = true;
            } else if (enabledCount > 0) {
                mappedCountEl.textContent = '已映射 ' + enabledCount + ' 个来源';
                if (openModelsBtn) openModelsBtn.hidden = true;
            } else {
                mappedCountEl.textContent = '尚未映射来源';
                if (openModelsBtn) openModelsBtn.hidden = false;
            }
        }
        if (pauseBtn) {
            pauseBtn.textContent = paused ? '恢复' : '暂停';
        }
        const sampleModel = remoteAccessState.localBridge?.private_bridge_sample_model || 'my/<模型名>';
        const sampleWire = remoteAccessState.localBridge?.private_bridge_sample_wire || null;
        const guide = resolveHostRemoteClientGuide(sampleModel, gatewayOrigin, sampleWire);
        if (clientNameEl) {
            clientNameEl.textContent = guide.clientName;
        }
        if (endpointLabel) {
            endpointLabel.textContent = guide.endpointLabel;
        }
        if (endpointCode) {
            endpointCode.textContent = guide.endpointUrl;
        }
        if (sampleModelCode) {
            sampleModelCode.textContent = sampleModel;
        }
        if (privatePortalLink) {
            privatePortalLink.href = resolveHostRemoteCatPrivateUrl(gatewayOrigin);
        }
    } else if (catConfigured) {
        clearHostRemoteConnectPoll();
        if (card) card.dataset.state = 'ready';
        if (stateUnboundCat) stateUnboundCat.hidden = true;
        if (stateReady) stateReady.hidden = false;
        if (stateActive) stateActive.hidden = true;
        if (usageCard) usageCard.hidden = true;
        setHostRemoteStatusPill(remoteBadge, 'idle', '未开启', false);
        if (readyDesc) {
            const displayName = typeof catAccountState.summary?.display_name === 'string'
                ? catAccountState.summary.display_name.trim()
                : '';
            readyDesc.textContent = displayName
                ? ('开启后，可将本机模型映射到你的 CAT 账号（' + displayName + '），在其他设备调用，不扣 CAT 余额。')
                : '开启后，可将本机模型映射到其他设备调用，不扣 CAT 余额。';
        }
    } else {
        clearHostRemoteConnectPoll();
        if (card) card.dataset.state = 'unbound-cat';
        if (stateUnboundCat) stateUnboundCat.hidden = false;
        if (stateReady) stateReady.hidden = true;
        if (stateActive) stateActive.hidden = true;
        if (usageCard) usageCard.hidden = true;
        setHostRemoteStatusPill(remoteBadge, 'idle', '未开启', false);
    }

    if (manualToggle) {
        manualToggle.setAttribute('aria-expanded', String(remoteAccessState.manualOpen));
        manualToggle.textContent = remoteAccessState.manualOpen
            ? '收起手动配置'
            : (bound ? '高级：手动更换绑定配置' : '高级：手动导入绑定配置');
    }
    if (manualDrawer) {
        manualDrawer.hidden = !remoteAccessState.manualOpen;
    }
}

export function parseBindingCertificateJson(rawText: string): ParsedBindingCertificateResult {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return { ok: false, empty: true, error: '' };
    let data: unknown;
    try {
        data = JSON.parse(trimmed);
    } catch {
        return { ok: false, empty: false, error: 'JSON 格式有误，请粘贴完整的节点绑定配置 JSON。' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, empty: false, error: '节点绑定配置必须是 JSON 对象。' };
    }
    const obj = data as Record<string, unknown>;
    const required = ['gateway_url', 'node_id', 'node_secret', 'gateway_public_key', 'currency'] as const;
    if (!required.every(k => typeof obj[k] === 'string' && (obj[k] as string).trim())) {
        return { ok: false, empty: false, error: '绑定配置不完整，请从 CAT 控制台重新复制。' };
    }
    const cert = obj as NodeBindingCertificate;
    return {
        ok: true,
        data: cert,
        preview: [cert.gateway_url.trim(), cert.node_id.trim(), cert.currency.trim()].filter(Boolean).join(' / '),
    };
}

export function setHostBindingPreview(text: string, tone = ''): void {
    const el = byId('host-node-binding-preview');
    if (!el) return;
    el.textContent = String(text || '').trim();
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
}

export function syncHostCatAccountControlsDisabled(): void {
    const card = byId('host-cat-account-card');
    const bridgeCard = byId('host-cat-bridge-card');
    const usageCard = byId('host-remote-usage-card');
    const online = isHostCatRelayOnline();
    if (card) card.dataset.offline = String(!online);
    if (bridgeCard) bridgeCard.dataset.offline = String(!online);
    if (usageCard) usageCard.dataset.offline = String(!online);
    if (!card && !bridgeCard) return;
    const refreshBtn = byId<HTMLButtonElement>('host-cat-account-refresh');
    const configured = Boolean(catAccountState.summary?.configured || hasHostCatBuyerKey());
    if (refreshBtn) {
        refreshBtn.hidden = !online || !configured;
        refreshBtn.disabled = !online || catAccountState.busy || !configured;
    }
    const bound = Boolean(remoteAccessState.localBridge?.bound);
    const anyRemoteBusy = remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || remoteAccessState.privateBridgeBusy;

    const goBindCatBtn = byId<HTMLButtonElement>('host-remote-go-bind-cat');
    if (goBindCatBtn) {
        goBindCatBtn.disabled = !online;
    }

    const quickBindBtn = byId<HTMLButtonElement>('host-remote-quick-bind');
    const quickBindReady = hasHostRemoteQuickBindCredential();
    if (quickBindBtn) {
        quickBindBtn.disabled = !online || anyRemoteBusy || bound || !quickBindReady;
        quickBindBtn.classList.toggle('is-loading', remoteAccessState.quickBindBusy);
        const labelEl = quickBindBtn.querySelector('.btn-label');
        if (labelEl) {
            labelEl.textContent = remoteAccessState.quickBindBusy ? '正在开启…' : '开启远程访问';
        }
    }

    const pauseBtn = byId<HTMLButtonElement>('host-remote-pause-btn');
    if (pauseBtn) {
        pauseBtn.disabled = !online || anyRemoteBusy || !bound;
    }

    const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
    if (unbindBtn) {
        if ((!online || !bound) && remoteAccessState.unbindArmed) disarmHostNodeUnbind();
        unbindBtn.disabled = !online || anyRemoteBusy || !bound;
        unbindBtn.title = remoteAccessState.unbindArmed ? '再次点击确认解绑远程访问' : '解绑远程访问并清除本机绑定';
    }

    const manualToggle = byId<HTMLButtonElement>('host-remote-manual-toggle');
    if (manualToggle) {
        manualToggle.disabled = !online || remoteAccessState.quickBindBusy;
    }

    const importBtn = byId<HTMLButtonElement>('host-node-binding-import');
    const pasteBtn = byId<HTMLButtonElement>('host-node-binding-paste-btn');
    if (importBtn) {
        importBtn.disabled = !online || anyRemoteBusy;
    }
    if (pasteBtn) {
        pasteBtn.disabled = !online || anyRemoteBusy;
    }
    const confirmBtn = byId<HTMLButtonElement>('host-node-binding-confirm');
    const cancelBtn = byId<HTMLButtonElement>('host-node-binding-cancel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    if (confirmBtn) confirmBtn.disabled = !online || anyRemoteBusy || !remoteAccessState.bindingCandidate;
    if (cancelBtn) cancelBtn.disabled = remoteAccessState.bindingBusy;
    if (textarea) textarea.disabled = !online || anyRemoteBusy;
}

export function closeHostBindingPanel(): void {
    disarmHostNodeUnbind();
    remoteAccessState.bindingMode = '';
    remoteAccessState.bindingCandidate = null;
    const panel = byId('host-node-binding-panel');
    const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
    const fileInput = byId<HTMLInputElement>('host-node-binding-file');
    if (panel) panel.hidden = true;
    if (textarea) {
        textarea.value = '';
        textarea.hidden = true;
        textarea.removeAttribute('aria-invalid');
    }
    if (fileInput) fileInput.value = '';
    setHostBindingPreview('');
    syncHostCatAccountControlsDisabled();
}

async function copyHostRemoteCode(
    btn: HTMLButtonElement | null,
    codeId: string,
    getTimer: () => number,
    setTimer: (id: number) => void
): Promise<void> {
    const text = byId(codeId)?.textContent?.trim() || '';
    if (!btn || !text || !navigator.clipboard?.writeText) return;
    try {
        await navigator.clipboard.writeText(text);
        clearTimeout(getTimer());
        window.modelcatVisuals?.setIcon(btn, 'check');
        btn.dataset.copied = 'true';
        btn.title = '已复制';
        setTimer(setTimeout(() => {
            window.modelcatVisuals?.setIcon(btn, 'copy');
            delete btn.dataset.copied;
            btn.title = '复制';
        }, 1500));
    } catch {
        // Ignore clipboard denial
    }
}


export function resetRemoteAccessCache(): void {
    remoteAccessState.localBridge = null;
    remoteAccessState.privateBridgeMutationSeq++;
    remoteAccessState.privateBridgeBusy = false;
    remoteAccessState.quickBindBusy = false;
    clearHostRemoteConnectPoll();
    remoteAccessState.bindingOpSeq++;
    remoteAccessState.bindingBusy = false;
    remoteAccessState.manualOpen = false;
    closeHostBindingPanel();
}

export function initRemoteAccess(): void {
    byId('host-remote-go-bind-cat')?.addEventListener('click', event => {
        rememberOrigin(hostOrigin(event.currentTarget as HTMLElement | null));
        void openPage('settings', true, undefined, { section: 'cat-relay' });
    });

    byId('host-remote-open-models')?.addEventListener('click', () => {
        void openPage('models', true);
    });

    byId('host-remote-quick-bind')?.addEventListener('click', async () => {
        if (!isHostCatRelayOnline() || remoteAccessState.quickBindBusy || remoteAccessState.bindingBusy || remoteAccessState.privateBridgeBusy || remoteAccessState.localBridge?.bound) {
            return;
        }
        const targetKey = hostCatRelayTargetKey();
        const opSeq = ++remoteAccessState.bindingOpSeq;
        remoteAccessState.quickBindBusy = true;
        closeHostBindingPanel();
        setHostCatAccountStatus('');
        syncHostCatAccountControlsDisabled();
        try {
            const res = await invoke<HostBridgeQuickBindResponse>('host_bridge_quick_bind', {});
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
                return;
            }
            remoteAccessState.manualOpen = false;
            remoteAccessState.localBridge = {
                bound: true,
                bound_node_id: res?.node_id || null,
                bound_node_name: res?.node_name || null,
                bound_gateway_url: res?.gateway_url || catAccountState.summary?.gateway_url || null,
                runtime_connection: 'connecting',
                private_bridge_paused: false,
                private_bridge_enabled_count: remoteAccessState.localBridge?.private_bridge_enabled_count || 0,
                private_bridge_model_count: remoteAccessState.localBridge?.private_bridge_model_count || 0,
                private_bridge_sample_model: remoteAccessState.localBridge?.private_bridge_sample_model || null,
                private_bridge_sample_wire: remoteAccessState.localBridge?.private_bridge_sample_wire || null,
            };
            renderHostRemoteAccessCard();
            setHostCatAccountStatus(res?.reused ? '✓ 已重新连接远程访问' : '✓ 已开启远程访问', 'ok');
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
            await loadHostCatRelaySettings(true);
            scheduleHostRemoteConnectPoll(1200);
        } catch (error) {
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
            const msg = String(error || '').trim();
            setHostCatAccountStatus(msg || '开启远程访问失败，请检查网络或 CAT 账号配置后重试', 'error');
        } finally {
            if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
                remoteAccessState.quickBindBusy = false;
                syncHostCatAccountControlsDisabled();
            }
        }
    });

    byId('host-remote-pause-btn')?.addEventListener('click', async () => {
        if (!isHostCatRelayOnline() || remoteAccessState.privateBridgeBusy || remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || !remoteAccessState.localBridge?.bound) {
            return;
        }
        disarmHostNodeUnbind();
        const nextPaused = !remoteAccessState.localBridge.private_bridge_paused;
        const targetKey = hostCatRelayTargetKey();
        const mutationSeq = ++remoteAccessState.privateBridgeMutationSeq;
        remoteAccessState.privateBridgeBusy = true;
        syncHostCatAccountControlsDisabled();
        setHostCatAccountStatus(nextPaused ? '正在暂停远程访问…' : '正在恢复远程访问…');
        try {
            await invoke<void>('host_private_bridge_pause', { paused: nextPaused });
            if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== remoteAccessState.privateBridgeMutationSeq || !isHostCatRelayOnline()) {
                return;
            }
            if (remoteAccessState.localBridge) {
                renderHostLocalCatBridgeState({ ...remoteAccessState.localBridge, private_bridge_paused: nextPaused });
            }
            if (catAccountState.summary) {
                catAccountState.summary = { ...catAccountState.summary, private_bridge_paused: nextPaused };
                renderHostCatAccountSummary(catAccountState.summary);
            }
            setHostCatAccountStatus(nextPaused ? '✓ 已暂停远程访问' : '✓ 已恢复远程访问', 'ok');
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'bridge' });
            void loadHostCatAccountSummary();
        } catch (error) {
            if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== remoteAccessState.privateBridgeMutationSeq) return;
            setHostCatAccountStatus('切换远程访问状态失败：' + String(error), 'error');
            void invoke<HostCatRelayConfig>('host_cat_relay_config_get')
                .then(cfg => {
                    if (hostCatRelayTargetKey() === targetKey && mutationSeq === remoteAccessState.privateBridgeMutationSeq && isHostCatRelayOnline()) {
                        renderHostLocalCatBridgeState(cfg);
                    }
                })
                .catch(() => {});
            void loadHostCatAccountSummary();
        } finally {
            if (hostCatRelayTargetKey() === targetKey && mutationSeq === remoteAccessState.privateBridgeMutationSeq) {
                remoteAccessState.privateBridgeBusy = false;
                syncHostCatAccountControlsDisabled();
            }
        }
    });

    byId('host-remote-manual-toggle')?.addEventListener('click', () => {
        if (!isHostCatRelayOnline() || remoteAccessState.quickBindBusy) return;
        disarmHostNodeUnbind();
        remoteAccessState.manualOpen = !remoteAccessState.manualOpen;
        if (!remoteAccessState.manualOpen) {
            closeHostBindingPanel();
        }
        renderHostRemoteAccessCard();
        syncHostCatAccountControlsDisabled();
    });


    byId('host-remote-endpoint-copy')?.addEventListener('click', event => {
        void copyHostRemoteCode(
            event.currentTarget as HTMLButtonElement | null,
            'host-remote-endpoint-code',
            () => remoteAccessState.endpointCopyTimer,
            id => { remoteAccessState.endpointCopyTimer = id; }
        );
    });

    byId('host-remote-sample-model-copy')?.addEventListener('click', event => {
        void copyHostRemoteCode(
            event.currentTarget as HTMLButtonElement | null,
            'host-remote-sample-model-code',
            () => remoteAccessState.sampleCopyTimer,
            id => { remoteAccessState.sampleCopyTimer = id; }
        );
    });

    byId('host-node-binding-import')?.addEventListener('click', () => {
        if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy) return;
        disarmHostNodeUnbind();
        byId<HTMLInputElement>('host-node-binding-file')?.click();
    });

    byId('host-node-binding-file')?.addEventListener('change', async event => {
        const input = event.currentTarget as HTMLInputElement | null;
        const file = input?.files?.[0];
        if (!input || !file) return;
        const targetKey = hostCatRelayTargetKey();
        const loadSeq = getHostCatRelayLoadSeq();
        remoteAccessState.bindingMode = 'file';
        remoteAccessState.bindingCandidate = null;
        const panel = byId('host-node-binding-panel');
        const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
        if (panel) panel.hidden = false;
        if (textarea) {
            textarea.hidden = true;
            textarea.value = '';
        }
        setHostBindingPreview('正在读取 ' + file.name + '…');
        syncHostCatAccountControlsDisabled();
        try {
            const text = await file.text();
            if (input.files?.[0] !== file || hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) return;
            const parsed = parseBindingCertificateJson(text);
            if (parsed.ok) {
                remoteAccessState.bindingCandidate = parsed.data;
                const warn = hostBindingRebindWarning(parsed.data, remoteAccessState.localBridge);
                setHostBindingPreview(
                    '待绑定文件：' + file.name + '（' + parsed.preview + '）' + (warn ? '；' + warn : ''),
                    warn ? 'warn' : 'ok'
                );
            } else {
                setHostBindingPreview(parsed.error || '文件格式有误，请重新选择节点绑定 JSON。', 'error');
            }
        } catch {
            if (hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) return;
            setHostBindingPreview('无法读取绑定文件，请重试。', 'error');
        }
        syncHostCatAccountControlsDisabled();
    });

    byId('host-node-binding-paste-btn')?.addEventListener('click', () => {
        if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy) return;
        disarmHostNodeUnbind();
        const panel = byId('host-node-binding-panel');
        const textarea = byId<HTMLTextAreaElement>('host-node-binding-textarea');
        if (!panel || !textarea) return;
        if (!panel.hidden && remoteAccessState.bindingMode === 'paste') {
            closeHostBindingPanel();
            return;
        }
        remoteAccessState.bindingMode = 'paste';
        remoteAccessState.bindingCandidate = null;
        const fileInput = byId<HTMLInputElement>('host-node-binding-file');
        if (fileInput) fileInput.value = '';
        panel.hidden = false;
        textarea.hidden = false;
        textarea.value = '';
        textarea.removeAttribute('aria-invalid');
        setHostBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON，校验通过后点击「确认绑定」。');
        syncHostCatAccountControlsDisabled();
        textarea.focus();
    });

    byId('host-node-binding-textarea')?.addEventListener('input', event => {
        const textarea = event.currentTarget as HTMLTextAreaElement | null;
        if (!textarea) return;
        const parsed = parseBindingCertificateJson(textarea.value);
        if (parsed.ok) {
            remoteAccessState.bindingCandidate = parsed.data;
            textarea.removeAttribute('aria-invalid');
            const warn = hostBindingRebindWarning(parsed.data, remoteAccessState.localBridge);
            setHostBindingPreview(
                '校验通过：' + parsed.preview + (warn ? '；' + warn : ''),
                warn ? 'warn' : 'ok'
            );
        } else if (parsed.empty) {
            remoteAccessState.bindingCandidate = null;
            textarea.removeAttribute('aria-invalid');
            setHostBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON。');
        } else {
            remoteAccessState.bindingCandidate = null;
            textarea.setAttribute('aria-invalid', 'true');
            setHostBindingPreview(parsed.error, 'error');
        }
        syncHostCatAccountControlsDisabled();
    });

    byId('host-node-binding-cancel')?.addEventListener('click', () => {
        closeHostBindingPanel();
    });

    byId('host-node-binding-confirm')?.addEventListener('click', async () => {
        if (!remoteAccessState.bindingCandidate || remoteAccessState.bindingBusy || !isHostCatRelayOnline()) return;
        const targetKey = hostCatRelayTargetKey();
        const opSeq = ++remoteAccessState.bindingOpSeq;
        remoteAccessState.bindingBusy = true;
        setHostBindingPreview('正在绑定节点…');
        syncHostCatAccountControlsDisabled();
        try {
            await invoke<void>('host_bind_node', { binding: remoteAccessState.bindingCandidate });
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
                return;
            }
            closeHostBindingPanel();
            remoteAccessState.manualOpen = false;
            setHostCatAccountStatus('✓ 节点绑定已更新', 'ok');
            clearLastGoodCatSummary();
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
            await loadHostCatRelaySettings(true);
            scheduleHostRemoteConnectPoll(1200);
        } catch (error) {
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
            const msg = String(error || '');
            setHostBindingPreview(
                (msg.includes('drain active requests') || msg.includes('等待当前请求完成'))
                    ? '请等待当前进行中的请求完成后再重新绑定。'
                    : ('绑定失败：' + (msg || '请核对绑定配置后重试。')),
                'error'
            );
        } finally {
            if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
                remoteAccessState.bindingBusy = false;
                syncHostCatAccountControlsDisabled();
            }
        }
    });

    byId('host-node-binding-unbind')?.addEventListener('click', async () => {
        if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || remoteAccessState.privateBridgeBusy || !remoteAccessState.localBridge?.bound) return;
        const unbindBtn = byId<HTMLButtonElement>('host-node-binding-unbind');
        const hint = byId('host-node-binding-unbind-hint');
        if (!remoteAccessState.unbindArmed) {
            closeHostBindingPanel();
            remoteAccessState.unbindArmed = true;
            if (unbindBtn) {
                unbindBtn.dataset.armed = 'true';
                unbindBtn.textContent = '再次点击确认解绑';
            }
            const configCount = Array.isArray(desktopState.hostWorkspaceConfig?.connections)
                ? desktopState.hostWorkspaceConfig.connections.filter(c => c?.private_bridge_enabled).length
                : 0;
            const bridgeCount = Math.max(Number(remoteAccessState.localBridge?.private_bridge_enabled_count || 0), configCount);
            if (hint) {
                hint.textContent = bridgeCount > 0
                    ? ('解绑将关闭远程访问，并取消 ' + bridgeCount + ' 个模型来源的映射。')
                    : '解绑将关闭远程访问，并取消已保存的模型来源映射。';
                hint.dataset.tone = 'warn';
                hint.hidden = false;
            }
            clearTimeout(remoteAccessState.unbindTimer);
            remoteAccessState.unbindTimer = setTimeout(() => {
                disarmHostNodeUnbind();
                syncHostCatAccountControlsDisabled();
            }, 6000);
            syncHostCatAccountControlsDisabled();
            return;
        }

        const targetKey = hostCatRelayTargetKey();
        const opSeq = ++remoteAccessState.bindingOpSeq;
        disarmHostNodeUnbind();
        clearHostRemoteConnectPoll();
        remoteAccessState.bindingBusy = true;
        setHostCatAccountStatus('正在解绑远程访问…');
        syncHostCatAccountControlsDisabled();
        try {
            await invoke<void>('host_node_unbind');
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
                return;
            }
            remoteAccessState.manualOpen = false;
            remoteAccessState.localBridge = {
                bound: false,
                bound_node_id: null,
                bound_node_name: null,
                bound_gateway_url: null,
                runtime_connection: 'unbound',
                private_bridge_paused: Boolean(remoteAccessState.localBridge?.private_bridge_paused),
                private_bridge_enabled_count: 0,
                private_bridge_model_count: 0,
                private_bridge_sample_model: null,
                private_bridge_sample_wire: null,
            };
            renderHostLocalCatBridgeState(remoteAccessState.localBridge);
            setHostCatAccountStatus('✓ 已解绑远程访问', 'ok');
            clearLastGoodCatSummary();
            clearHostEgressCheckState();
            resetHostEgressPrewarmCache();
            if (desktopState.guestReady) sendToGuest({ type: 'cat-relay-changed', kind: 'binding' });
            await loadHostCatRelaySettings(true);
        } catch (error) {
            if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
            const msg = String(error || '');
            setHostCatAccountStatus(
                (msg.includes('drain active requests') || msg.includes('等待当前请求完成'))
                    ? '请等待当前进行中的请求完成后再解绑远程访问。'
                    : ('解绑失败：' + (msg || '请稍后重试')),
                'error'
            );
        } finally {
            if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
                remoteAccessState.bindingBusy = false;
                syncHostCatAccountControlsDisabled();
            }
        }
    });
}
