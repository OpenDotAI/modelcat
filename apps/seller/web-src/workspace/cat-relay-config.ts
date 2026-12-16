import { api } from './api';
import { clearLastGoodCatSummary, loadCatAccountSummary, renderCatLocalBridgeState } from './cat-account';
import { $, getErrorMessage } from './dom';
import {
    catEgressCheckFingerprint,
    clearCatEgressCheckState,
    loadStandaloneEgressProxyStatus,
    maybeAutoProbeCatEgress,
    probeCatRelayProfile,
    probeCatRelaySettingsRegions,
    renderCatEgressProfile,
    renderCatRelayRegionsPills,
    resetCatEgressPrewarmCache,
    updateCatEgressCheckButton,
} from './egress';
import { resolveCatEgressGatewayBase, updateCatEgressManageLink } from './egress-format';
import { showPage } from './navigation';
import { refresh } from './polling';
import { embedded, workspaceState } from './state';
import type { CatRelayConfig, CatSaveStatusAction } from './types';

export function setCatRelaySaveStatus(
    text: string,
    tone = '',
    actions: CatSaveStatusAction[] | null = null
): void {
    const statusEl = $<HTMLElement>('#cat-relay-save-status');
    if (!statusEl) return;
    statusEl.replaceChildren();
    const clean = String(text || '');
    if (clean) {
        statusEl.append(document.createTextNode(clean));
    }
    if (Array.isArray(actions) && actions.length) {
        for (const action of actions) {
            if (!action || !action.label) continue;
            if (action.href) {
                const a = document.createElement('a');
                a.className = action.className || 'cat-portal-link host-cat-save-action';
                a.href = action.href;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = action.label;
                statusEl.append(' ', a);
            } else if (typeof action.onClick === 'function') {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = action.className || 'egress-inline-link host-cat-save-action';
                btn.textContent = action.label;
                btn.addEventListener('click', action.onClick);
                statusEl.append(' ', btn);
            }
        }
    }
    if (tone) statusEl.dataset.tone = tone;
    else statusEl.removeAttribute('data-tone');
}

export function syncCatRelayKeyToggle(): void {
    const input = $<HTMLInputElement>('#cat-relay-key-input');
    const toggle = $<HTMLButtonElement>('#cat-relay-key-toggle');
    if (!input || !toggle) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== 'password') {
        setCatRelayKeyVisible(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = input.disabled || !hasValue;
}

export function setCatRelayKeyVisible(visible: boolean): void {
    const input = $<HTMLInputElement>('#cat-relay-key-input');
    const toggle = $<HTMLButtonElement>('#cat-relay-key-toggle');
    if (!input || !toggle) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏 CAT API Key' : '显示 CAT API Key';
    toggle.title = label;
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? 'eyeOff' : 'eye');
}

export function isCatRelaySettingsDirty(): boolean {
    if (!workspaceState.catRelaySettingsState) return false;
    const gwVal = ($<HTMLInputElement>('#cat-relay-gateway-input')?.value || '').trim();
    const savedGw = (workspaceState.catRelaySettingsState.gateway_url || '').trim();
    const keyVal = ($<HTMLInputElement>('#cat-relay-key-input')?.value || '').trim();
    return gwVal !== savedGw || Boolean(keyVal);
}

export function updateCatRelaySaveButton(): void {
    const saveBtn = $<HTMLButtonElement>('#cat-relay-save-btn');
    if (!saveBtn) return;
    const dirty = isCatRelaySettingsDirty();
    workspaceState.catRelaySettingsDirty = dirty;
    saveBtn.disabled = workspaceState.catRelaySettingsBusy || !dirty;
}

export function renderCatRelayConfigCard(cfg: CatRelayConfig | null | undefined): void {
    if (!cfg) return;
    workspaceState.catRelaySettingsState = cfg;
    const badge = $<HTMLElement>('#cat-relay-status-badge');
    const gatewayInput = $<HTMLInputElement>('#cat-relay-gateway-input');
    const gatewayHint = $<HTMLElement>('#cat-relay-gateway-hint');
    const keyInput = $<HTMLInputElement>('#cat-relay-key-input');
    const keyHint = $<HTMLElement>('#cat-relay-key-hint');
    const clearBtn = $<HTMLButtonElement>('#cat-relay-clear-key');
    const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';

    const hasBuyerKey = Boolean(cfg.has_api_key || cfg.token_source === 'global_key');
    if (badge) {
        if (hasBuyerKey) {
            window.modelcatVisuals?.stateBadge(
                badge,
                'online',
                masked ? '已就绪 ' + masked : '已就绪（全局 CAT API Key）'
            );
        } else if (cfg.token_source === 'bound_node') {
            window.modelcatVisuals?.stateBadge(badge, 'idle', '未配置 CAT API Key');
        } else {
            window.modelcatVisuals?.stateBadge(badge, 'paused', '未配置');
        }
    }
    if (gatewayInput && !workspaceState.catRelaySettingsDirty) {
        gatewayInput.value = cfg.gateway_url || '';
        gatewayInput.placeholder = cfg.effective_gateway_url || 'https://token.opendot.pro';
    }
    if (gatewayHint) {
        gatewayHint.textContent = cfg.gateway_url
            ? '当前全局 CAT 网关：' + cfg.effective_gateway_url
            : '当前默认使用 ' +
              (cfg.effective_gateway_url || 'https://token.opendot.pro') +
              (cfg.bound_gateway ? '（来自已绑定节点）' : '');
    }
    if (keyInput) {
        keyInput.placeholder = hasBuyerKey
            ? masked
                ? '已配置 ' + masked + '（留空保持不变）'
                : '已配置全局 CAT API Key（留空保持不变）'
            : cfg.token_source === 'bound_node'
              ? '已复用绑定节点凭据（填入 CAT API Key 以解锁余额与云端模型）'
              : '粘贴 CAT API Key (sk-...)';
    }
    if (keyHint) {
        keyHint.textContent =
            cfg.has_api_key && masked
                ? '已配置 ' + masked + '（密钥加密保存在本机，留空保持不变）。'
                : '密钥加密保存在本机，供固定出口和 CAT 平台共用。';
    }
    if (clearBtn) clearBtn.hidden = !cfg.has_api_key;
    syncCatRelayKeyToggle();
    updateCatRelaySaveButton();
    updateCatEgressManageLink(cfg.effective_gateway_url || cfg.gateway_url || '');
    if (typeof cfg.private_bridge_paused === 'boolean') {
        renderCatLocalBridgeState(cfg);
    }
}

export function initCatRelayConfigListeners(): void {
    $('#cat-relay-key-toggle')?.addEventListener('click', () => {
        const input = $<HTMLInputElement>('#cat-relay-key-input');
        if (input && !input.disabled && input.value.length > 0) {
            setCatRelayKeyVisible(input.type === 'password');
        }
    });
    syncCatRelayKeyToggle();

    $('#cat-relay-gateway-input')?.addEventListener('input', () => {
        updateCatRelaySaveButton();
        updateCatEgressManageLink($<HTMLInputElement>('#cat-relay-gateway-input')?.value?.trim() || '');
        setCatRelaySaveStatus(workspaceState.catRelaySettingsDirty ? '有未保存的更改' : '');
    });
    $('#cat-relay-key-input')?.addEventListener('input', () => {
        syncCatRelayKeyToggle();
        updateCatRelaySaveButton();
        setCatRelaySaveStatus(workspaceState.catRelaySettingsDirty ? '有未保存的更改' : '');
    });

    $('#cat-relay-settings-form')?.addEventListener('submit', async e => {
        e.preventDefault();
        if (workspaceState.catRelaySettingsBusy || !isCatRelaySettingsDirty()) return;
        const gatewayInput = $<HTMLInputElement>('#cat-relay-gateway-input');
        const keyInput = $<HTMLInputElement>('#cat-relay-key-input');
        const saveBtn = $<HTMLButtonElement>('#cat-relay-save-btn');
        if (!gatewayInput || !keyInput || !saveBtn) return;

        const payload: { gateway_url: string; api_key?: string } = {
            gateway_url: gatewayInput.value.trim(),
        };
        const keyVal = keyInput.value.trim();
        if (keyVal) payload.api_key = keyVal;

        workspaceState.catRelaySettingsBusy = true;
        saveBtn.disabled = true;
        updateCatEgressCheckButton();
        setCatRelaySaveStatus('正在保存并验证…');
        const reqToken = workspaceState.token;
        const reqLoadSeq = workspaceState.catRelayLoadSeq;
        let postSavePrewarm: Promise<unknown> | null = null;
        try {
            const updated = await api.put<CatRelayConfig>('/api/cat-relay/config', payload);
            if (workspaceState.token !== reqToken || reqLoadSeq !== workspaceState.catRelayLoadSeq) {
                return;
            }
            workspaceState.catRelaySettingsDirty = false;
            workspaceState.catRelayLoaded = true;
            keyInput.value = '';
            setCatRelayKeyVisible(false);
            syncCatRelayKeyToggle();
            renderCatRelayConfigCard(updated);
            workspaceState.catRelayConfigFingerprint = catEgressCheckFingerprint(updated);
            window.modelcatConnections?.invalidateCatRelay?.();
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'config' }, '*');
            if (updated.ready) {
                clearLastGoodCatSummary();
                clearCatEgressCheckState();
                resetCatEgressPrewarmCache();
                workspaceState.catEgressPrewarmToken = reqToken;
                const hasBuyerKey = Boolean(
                    updated?.has_api_key || updated?.token_source === 'global_key'
                );
                const regionsPromise = probeCatRelaySettingsRegions('', {
                    preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState),
                });
                const profilePromise = probeCatRelayProfile('', {
                    silent: Boolean(workspaceState.catEgressProfile),
                    fresh: true,
                });
                const proxyPromise =
                    !embedded && !workspaceState.catEgressProxyInFlight
                        ? loadStandaloneEgressProxyStatus()
                        : Promise.resolve(workspaceState.catEgressProxyStatus);
                const summaryPromise = loadCatAccountSummary();
                if (hasBuyerKey) {
                    const summary = await summaryPromise;
                    const buyerVerified = Boolean(
                        summary?.configured && (summary.balance_ok || summary.preferences_ok)
                    );
                    if (buyerVerified && summary) {
                        const selfFree =
                            summary.preferences_ok && Number.isFinite(summary.self_free_count)
                                ? Number(summary.self_free_count)
                                : 0;
                        const marketPaid =
                            summary.preferences_ok && Number.isFinite(summary.market_paid_count)
                                ? Number(summary.market_paid_count)
                                : 0;
                        const totalModels = selfFree + marketPaid;
                        const msg =
                            totalModels > 0
                                ? '✓ CAT 账号已连接，已同步 ' + totalModels + ' 个可用模型'
                                : '✓ CAT 账号已连接';
                        const actions: CatSaveStatusAction[] = [
                            {
                                label: '前往启动器 →',
                                onClick: () => showPage('local', true),
                            },
                        ];
                        const balanceUsd =
                            summary.balance_ok &&
                            typeof summary.balance_usd === 'number' &&
                            Number.isFinite(summary.balance_usd)
                                ? summary.balance_usd
                                : null;
                        const remainingUsd =
                            summary.balance_ok &&
                            typeof summary.remaining_usd === 'number' &&
                            Number.isFinite(summary.remaining_usd)
                                ? summary.remaining_usd
                                : null;
                        if (marketPaid > 0) {
                            if (balanceUsd !== null && balanceUsd <= 0) {
                                actions.push({
                                    label: '前往充值 ↗',
                                    href:
                                        resolveCatEgressGatewayBase() +
                                        '/market?view=account&tab=wallet',
                                });
                            } else if (
                                balanceUsd !== null &&
                                balanceUsd > 0 &&
                                remainingUsd !== null &&
                                remainingUsd <= 0
                            ) {
                                actions.push({
                                    label: '调整 CAT API Key 限额 ↗',
                                    href:
                                        resolveCatEgressGatewayBase() +
                                        '/market?view=buyer&tab=keys',
                                });
                            }
                        }
                        setCatRelaySaveStatus(msg, 'ok', actions);
                    } else {
                        const reason =
                            summary?.error || '无法验证 CAT API Key，请检查密钥是否有效';
                        setCatRelaySaveStatus('已保存，但 CAT 账号校验未通过：' + reason, 'error');
                    }
                    postSavePrewarm = Promise.allSettled([
                        regionsPromise,
                        profilePromise,
                        proxyPromise,
                    ]);
                } else {
                    const [probe] = await Promise.all([
                        regionsPromise,
                        profilePromise,
                        summaryPromise,
                        proxyPromise,
                    ]);
                    if (probe?.ok) {
                        const count = Array.isArray(probe.regions) ? probe.regions.length : 0;
                        setCatRelaySaveStatus(
                            '✓ 已保存并验证通过，发现 ' + count + ' 个在线区域',
                            'ok'
                        );
                    } else {
                        const reason = probe?.error || '无法连通 CAT 网关';
                        setCatRelaySaveStatus('已保存，但账号验证失败：' + reason, 'error');
                    }
                    postSavePrewarm = Promise.resolve();
                }
            } else {
                resetCatEgressPrewarmCache();
                workspaceState.catEgressPrewarmToken = reqToken;
                renderCatRelayRegionsPills({
                    ok: false,
                    configured: false,
                    error: '尚未配置全局 CAT 凭据',
                });
                renderCatEgressProfile({
                    ok: false,
                    mode: 'unconfigured',
                    error: '尚未配置全局 CAT API Key',
                });
                workspaceState.catEgressProfileAt = Date.now();
                workspaceState.catEgressRegionsAt = Date.now();
                await loadCatAccountSummary();
                setCatRelaySaveStatus('已保存网关地址（尚未配置 CAT API Key）', 'warn');
            }
            void refresh().catch(() => {});
        } catch (error) {
            if (workspaceState.token === reqToken && reqLoadSeq === workspaceState.catRelayLoadSeq) {
                setCatRelaySaveStatus('保存失败：' + getErrorMessage(error), 'error');
            }
        } finally {
            workspaceState.catRelaySettingsBusy = false;
            updateCatRelaySaveButton();
            updateCatEgressCheckButton();
            if (postSavePrewarm && !embedded) {
                void postSavePrewarm.then(() => {
                    if (
                        reqLoadSeq === workspaceState.catRelayLoadSeq &&
                        workspaceState.token === reqToken
                    ) {
                        maybeAutoProbeCatEgress({ allowBackground: true });
                    }
                });
            }
        }
    });

    $('#cat-relay-clear-key')?.addEventListener('click', async () => {
        if (workspaceState.catRelaySettingsBusy) return;
        const clearBtn = $<HTMLButtonElement>('#cat-relay-clear-key');
        if (!clearBtn) return;
        workspaceState.catRelaySettingsBusy = true;
        clearBtn.disabled = true;
        updateCatEgressCheckButton();
        clearCatEgressCheckState();
        setCatRelaySaveStatus('正在清除全局 CAT API Key…');
        const reqToken = workspaceState.token;
        const reqLoadSeq = workspaceState.catRelayLoadSeq;
        let postClearShouldCheck = false;
        try {
            const updated = await api.put<CatRelayConfig>('/api/cat-relay/config', {
                clear_api_key: true,
            });
            if (workspaceState.token !== reqToken || reqLoadSeq !== workspaceState.catRelayLoadSeq) {
                return;
            }
            const keyInput = $<HTMLInputElement>('#cat-relay-key-input');
            if (keyInput) keyInput.value = '';
            setCatRelayKeyVisible(false);
            syncCatRelayKeyToggle();
            workspaceState.catRelaySettingsDirty = false;
            workspaceState.catRelayLoaded = true;
            renderCatRelayConfigCard(updated);
            workspaceState.catRelayConfigFingerprint = catEgressCheckFingerprint(updated);
            clearCatEgressCheckState();
            clearLastGoodCatSummary();
            resetCatEgressPrewarmCache();
            window.modelcatConnections?.invalidateCatRelay?.();
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'config' }, '*');
            if (updated.ready) {
                workspaceState.catEgressPrewarmToken = reqToken;
                setCatRelaySaveStatus('已清除全局 CAT API Key，自动复用绑定节点凭据。', 'ok');
                await Promise.all([
                    probeCatRelaySettingsRegions('', {
                        preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState),
                    }),
                    probeCatRelayProfile('', {
                        silent: Boolean(workspaceState.catEgressProfile),
                        fresh: true,
                    }),
                    !embedded && !workspaceState.catEgressProxyInFlight
                        ? loadStandaloneEgressProxyStatus()
                        : Promise.resolve(workspaceState.catEgressProxyStatus),
                    loadCatAccountSummary(),
                ]);
                postClearShouldCheck = true;
            } else {
                workspaceState.catEgressPrewarmToken = reqToken;
                setCatRelaySaveStatus('已清除全局 CAT API Key。');
                renderCatRelayRegionsPills({
                    ok: false,
                    configured: false,
                    error: '尚未配置全局 CAT 凭据',
                });
                renderCatEgressProfile({
                    ok: false,
                    mode: 'unconfigured',
                    error: '尚未配置全局 CAT API Key',
                });
                workspaceState.catEgressProfileAt = Date.now();
                workspaceState.catEgressRegionsAt = Date.now();
                await loadCatAccountSummary();
            }
            void refresh().catch(() => {});
        } catch (error) {
            if (workspaceState.token === reqToken && reqLoadSeq === workspaceState.catRelayLoadSeq) {
                setCatRelaySaveStatus('清除失败：' + getErrorMessage(error), 'error');
            }
        } finally {
            workspaceState.catRelaySettingsBusy = false;
            clearBtn.disabled = false;
            updateCatRelaySaveButton();
            updateCatEgressCheckButton();
            if (
                postClearShouldCheck &&
                !embedded &&
                reqLoadSeq === workspaceState.catRelayLoadSeq &&
                workspaceState.token === reqToken
            ) {
                maybeAutoProbeCatEgress({ allowBackground: true });
            }
        }
    });

    $('#cat-relay-probe-regions')?.addEventListener('click', () => {
        if (workspaceState.catRelaySettingsBusy) return;
        const pendingKey = $<HTMLInputElement>('#cat-relay-key-input')?.value.trim() || '';
        if (pendingKey) {
            if (workspaceState.currentPage !== 'network') showPage('network', true);
            setCatRelaySaveStatus(
                '请先点击「保存配置」保存新 CAT API Key（保存时会自动校验）',
                'warn'
            );
            $<HTMLButtonElement>('#cat-relay-save-btn')?.focus();
            return;
        }
        const gw = (workspaceState.catRelaySettingsState?.gateway_url || '').trim();
        void probeCatRelaySettingsRegions(gw, {
            preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState),
            preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok),
        });
    });
}
