import { api } from './api';
import {
    clearLastGoodCatSummary,
    loadCatAccountSummary,
    renderCatAccountSummary,
    setCatAccountStatus,
} from './cat-account';
import { $, countBridgedModels, getErrorMessage, notify } from './dom';
import {
    clearCatEgressCheckState,
    loadCatRelaySettings,
    resetCatEgressPrewarmCache,
} from './egress';
import { renderWorkspaceRuntime } from './overview';
import { refresh } from './polling';
import { embedded, workspaceState } from './state';
import type {
    BindingCertificateData,
    CatLocalBridgeState,
    ParsedBindingCertificate,
} from './types';

export function disarmCatNodeUnbind(): void {
    clearTimeout(workspaceState.catNodeUnbindTimer);
    workspaceState.catNodeUnbindTimer = 0;
    workspaceState.catNodeUnbindArmed = false;
    const unbindBtn = $<HTMLButtonElement>('#cat-node-binding-unbind');
    if (unbindBtn) {
        unbindBtn.removeAttribute('data-armed');
        unbindBtn.textContent = '解绑';
    }
    const hint = $<HTMLElement>('#cat-node-binding-unbind-hint');
    if (hint) {
        hint.textContent = '';
        hint.removeAttribute('data-tone');
        hint.hidden = true;
    }
}

export function parseBindingCertificateJson(rawText: string): ParsedBindingCertificate {
    const trimmed = String(rawText || '').trim();
    if (!trimmed) return { ok: false, empty: true, error: '' };
    let data: unknown;
    try {
        data = JSON.parse(trimmed);
    } catch {
        return {
            ok: false,
            empty: false,
            error: 'JSON 格式有误，请粘贴完整的节点绑定配置 JSON。',
        };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return { ok: false, empty: false, error: '节点绑定配置必须是 JSON 对象。' };
    }
    const record = data as Record<string, unknown>;
    if (
        !['gateway_url', 'node_id', 'node_secret', 'gateway_public_key', 'currency'].every(
            key => typeof record[key] === 'string' && String(record[key]).trim()
        )
    ) {
        return {
            ok: false,
            empty: false,
            error: '绑定配置不完整，请从 CAT 控制台重新复制。',
        };
    }
    const cert = record as BindingCertificateData;
    return {
        ok: true,
        data: cert,
        preview: [cert.gateway_url.trim(), cert.node_id.trim(), cert.currency.trim()]
            .filter(Boolean)
            .join(' / '),
    };
}

export function bindingRebindWarning(
    candidate: BindingCertificateData | null,
    currentLocal: CatLocalBridgeState | null
): string {
    if (!candidate || !currentLocal?.bound) return '';
    const snapshotCount = Array.isArray(workspaceState.nodeSnapshot?.connections)
        ? workspaceState.nodeSnapshot.connections.filter(c => c?.private_bridge_enabled).length
        : 0;
    const count = Math.max(Number(currentLocal.private_bridge_enabled_count || 0), snapshotCount);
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

export function setCatNodeBindingPreview(text: string, tone = ''): void {
    const el = $<HTMLElement>('#cat-node-binding-preview');
    if (!el) return;
    el.textContent = String(text || '').trim();
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute('data-tone');
}

export function syncCatAccountControlsDisabled(): void {
    const token = workspaceState.token;
    const refreshBtn = $<HTMLButtonElement>('#cat-account-refresh');
    if (refreshBtn) refreshBtn.disabled = !token || workspaceState.catAccountSummaryBusy;
    const toggle = $<HTMLInputElement>('#cat-private-bridge-toggle');
    const bound = Boolean(workspaceState.catLocalBridgeState?.bound);
    if (toggle) toggle.disabled = !token || workspaceState.catPrivateBridgeBusy || !bound;
    const importBtn = $<HTMLButtonElement>('#cat-node-binding-import');
    const pasteBtn = $<HTMLButtonElement>('#cat-node-binding-paste-btn');
    if (importBtn) importBtn.disabled = !token || workspaceState.catNodeBindingBusy;
    if (pasteBtn) pasteBtn.disabled = !token || workspaceState.catNodeBindingBusy;
    const active = workspaceState.nodeSnapshot?.runtime?.active || 0;
    const unbindBtn = $<HTMLButtonElement>('#cat-node-binding-unbind');
    if (unbindBtn) {
        if ((!bound || !token) && workspaceState.catNodeUnbindArmed) disarmCatNodeUnbind();
        unbindBtn.hidden = !bound;
        unbindBtn.disabled = !token || workspaceState.catNodeBindingBusy || !bound || active > 0;
        unbindBtn.title =
            active > 0
                ? '请先等待当前进行中的请求完成后再解绑'
                : workspaceState.catNodeUnbindArmed
                  ? '再次点击确认解绑远程访问'
                  : '解绑远程访问并清除本机绑定';
    }
    const confirmBtn = $<HTMLButtonElement>('#cat-node-binding-confirm');
    const cancelBtn = $<HTMLButtonElement>('#cat-node-binding-cancel');
    const textarea = $<HTMLTextAreaElement>('#cat-node-binding-textarea');
    if (confirmBtn) {
        confirmBtn.disabled =
            !token ||
            workspaceState.catNodeBindingBusy ||
            active > 0 ||
            !workspaceState.catNodeBindingCandidate;
    }
    if (cancelBtn) cancelBtn.disabled = workspaceState.catNodeBindingBusy;
    if (textarea) textarea.disabled = !token || workspaceState.catNodeBindingBusy;
}

export function closeCatNodeBindingPanel(): void {
    disarmCatNodeUnbind();
    workspaceState.catNodeBindingMode = '';
    workspaceState.catNodeBindingCandidate = null;
    const panel = $<HTMLElement>('#cat-node-binding-panel');
    const textarea = $<HTMLTextAreaElement>('#cat-node-binding-textarea');
    const fileInput = $<HTMLInputElement>('#cat-node-binding-file');
    if (panel) panel.hidden = true;
    if (textarea) {
        textarea.value = '';
        textarea.hidden = true;
        textarea.removeAttribute('aria-invalid');
    }
    if (fileInput) fileInput.value = '';
    setCatNodeBindingPreview('');
    syncCatAccountControlsDisabled();
}

export function renderCatLocalBridgeState(
    local:
        | {
              bound?: boolean;
              bound_node_id?: string | null;
              bound_gateway_url?: string | null;
              bound_gateway?: string | null;
              private_bridge_paused?: boolean;
              private_bridge_enabled_count?: number;
          }
        | null
        | undefined
): void {
    if (!local) return;
    workspaceState.catLocalBridgeState = {
        bound: Boolean(local.bound),
        bound_node_id: local.bound_node_id || null,
        bound_gateway_url: local.bound_gateway_url || local.bound_gateway || null,
        private_bridge_paused: Boolean(local.private_bridge_paused),
        private_bridge_enabled_count: Number(local.private_bridge_enabled_count || 0),
    };
    const bridgeSummary = $<HTMLElement>('#cat-private-bridge-summary');
    const bridgeLabel = $<HTMLElement>('#cat-private-bridge-toggle-label');
    const bridgeToggle = $<HTMLInputElement>('#cat-private-bridge-toggle');
    const bindStatus = $<HTMLElement>('#cat-node-binding-status');

    const bound = workspaceState.catLocalBridgeState.bound;
    const paused = workspaceState.catLocalBridgeState.private_bridge_paused;
    const enabledCount = workspaceState.catLocalBridgeState.private_bridge_enabled_count;
    const gwOnline = workspaceState.nodeSnapshot?.runtime?.connection === 'online';
    if (!bound) {
        if (bridgeToggle) bridgeToggle.checked = false;
        if (bridgeLabel) bridgeLabel.textContent = '未开启';
        if (bridgeSummary) {
            bridgeSummary.textContent =
                '请先在下方导入或粘贴节点绑定配置，再将模型来源映射到 CAT。';
        }
    } else if (paused) {
        if (bridgeToggle) bridgeToggle.checked = false;
        if (bridgeLabel) bridgeLabel.textContent = '已暂停';
        if (bridgeSummary) {
            bridgeSummary.textContent =
                enabledCount > 0 ? '已映射 ' + enabledCount + ' 个来源' : '远程访问已暂停。';
        }
    } else if (enabledCount === 0) {
        if (bridgeToggle) bridgeToggle.checked = true;
        if (bridgeLabel) bridgeLabel.textContent = gwOnline ? '已连接' : '连接中';
        if (bridgeSummary) {
            bridgeSummary.textContent = '尚未映射来源；请在「模型来源」中点击「映射到 CAT」。';
        }
    } else {
        const bridgedModels = countBridgedModels(workspaceState.nodeSnapshot);
        if (bridgeToggle) bridgeToggle.checked = true;
        if (bridgeLabel) bridgeLabel.textContent = gwOnline ? '已连接' : '连接中';
        if (bridgeSummary) {
            bridgeSummary.textContent =
                bridgedModels > 0
                    ? '已映射 ' + enabledCount + ' 个来源（' + bridgedModels + ' 个模型）'
                    : '已映射 ' + enabledCount + ' 个来源';
        }
    }
    if (bindStatus) {
        if (
            workspaceState.catLocalBridgeState.bound &&
            workspaceState.catLocalBridgeState.bound_node_id
        ) {
            bindStatus.textContent =
                '已绑定节点：' +
                workspaceState.catLocalBridgeState.bound_node_id +
                (workspaceState.catLocalBridgeState.bound_gateway_url
                    ? '（' + workspaceState.catLocalBridgeState.bound_gateway_url + '）'
                    : '');
        } else {
            bindStatus.textContent =
                '绑定 CAT 节点后，可在其他设备通过你的 CAT 账号远程调用本机模型';
        }
    }
    syncCatAccountControlsDisabled();
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
}

export function initCatBindingListeners(): void {
    $('#cat-private-bridge-toggle')?.addEventListener('change', async event => {
        const toggle = event.currentTarget as HTMLInputElement | null;
        if (
            !toggle ||
            !workspaceState.token ||
            workspaceState.catPrivateBridgeBusy ||
            !workspaceState.catLocalBridgeState?.bound
        ) {
            return;
        }
        const nextPaused = !toggle.checked;
        workspaceState.catPrivateBridgeBusy = true;
        syncCatAccountControlsDisabled();
        setCatAccountStatus(nextPaused ? '正在暂停远程访问…' : '正在恢复远程访问…');
        try {
            await api.put('/api/private-bridge/pause', { paused: nextPaused });
            if (workspaceState.catLocalBridgeState) {
                renderCatLocalBridgeState({
                    ...workspaceState.catLocalBridgeState,
                    private_bridge_paused: nextPaused,
                });
            }
            if (workspaceState.catAccountSummary) {
                workspaceState.catAccountSummary = {
                    ...workspaceState.catAccountSummary,
                    private_bridge_paused: nextPaused,
                };
                renderCatAccountSummary(workspaceState.catAccountSummary);
            }
            setCatAccountStatus(nextPaused ? '✓ 已暂停远程访问' : '✓ 已恢复远程访问', 'ok');
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'bridge' }, '*');
            void refresh().catch(() => {});
            void loadCatAccountSummary();
        } catch (error) {
            setCatAccountStatus('切换远程访问状态失败：' + getErrorMessage(error), 'error');
            void refresh().catch(() => {});
            void loadCatAccountSummary();
        } finally {
            workspaceState.catPrivateBridgeBusy = false;
            syncCatAccountControlsDisabled();
        }
    });

    $('#cat-node-binding-import')?.addEventListener('click', () => {
        if (!workspaceState.token || workspaceState.catNodeBindingBusy) return;
        disarmCatNodeUnbind();
        $<HTMLInputElement>('#cat-node-binding-file')?.click();
    });

    $('#cat-node-binding-file')?.addEventListener('change', async event => {
        const input = event.currentTarget as HTMLInputElement | null;
        const file = input?.files?.[0];
        if (!input || !file) return;
        workspaceState.catNodeBindingMode = 'file';
        workspaceState.catNodeBindingCandidate = null;
        const panel = $<HTMLElement>('#cat-node-binding-panel');
        const textarea = $<HTMLTextAreaElement>('#cat-node-binding-textarea');
        if (panel) panel.hidden = false;
        if (textarea) {
            textarea.hidden = true;
            textarea.value = '';
        }
        setCatNodeBindingPreview('正在读取 ' + file.name + '…');
        syncCatAccountControlsDisabled();
        try {
            const text = await file.text();
            if (input.files?.[0] !== file) return;
            const parsed = parseBindingCertificateJson(text);
            if (parsed.ok) {
                workspaceState.catNodeBindingCandidate = parsed.data;
                const warn = bindingRebindWarning(
                    parsed.data,
                    workspaceState.catLocalBridgeState
                );
                setCatNodeBindingPreview(
                    '待绑定文件：' +
                        file.name +
                        '（' +
                        parsed.preview +
                        (warn ? '；' + warn : '') +
                        '）',
                    warn ? 'warn' : 'ok'
                );
            } else {
                setCatNodeBindingPreview(
                    parsed.error || '文件格式有误，请重新选择节点绑定 JSON。',
                    'error'
                );
            }
        } catch {
            setCatNodeBindingPreview('无法读取绑定文件，请重试。', 'error');
        }
        syncCatAccountControlsDisabled();
    });

    $('#cat-node-binding-paste-btn')?.addEventListener('click', () => {
        if (!workspaceState.token || workspaceState.catNodeBindingBusy) return;
        disarmCatNodeUnbind();
        const panel = $<HTMLElement>('#cat-node-binding-panel');
        const textarea = $<HTMLTextAreaElement>('#cat-node-binding-textarea');
        if (!panel || !textarea) return;
        if (!panel.hidden && workspaceState.catNodeBindingMode === 'paste') {
            closeCatNodeBindingPanel();
            return;
        }
        workspaceState.catNodeBindingMode = 'paste';
        workspaceState.catNodeBindingCandidate = null;
        const fileInput = $<HTMLInputElement>('#cat-node-binding-file');
        if (fileInput) fileInput.value = '';
        panel.hidden = false;
        textarea.hidden = false;
        textarea.value = '';
        textarea.removeAttribute('aria-invalid');
        setCatNodeBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON，校验通过后点击「确认绑定」。');
        syncCatAccountControlsDisabled();
        textarea.focus();
    });

    $('#cat-node-binding-textarea')?.addEventListener('input', event => {
        const textarea = event.currentTarget as HTMLTextAreaElement | null;
        if (!textarea) return;
        const parsed = parseBindingCertificateJson(textarea.value);
        if (parsed.ok) {
            workspaceState.catNodeBindingCandidate = parsed.data;
            textarea.removeAttribute('aria-invalid');
            const warn = bindingRebindWarning(parsed.data, workspaceState.catLocalBridgeState);
            setCatNodeBindingPreview(
                '校验通过：' + parsed.preview + (warn ? '；' + warn : ''),
                warn ? 'warn' : 'ok'
            );
        } else if (parsed.empty) {
            workspaceState.catNodeBindingCandidate = null;
            textarea.removeAttribute('aria-invalid');
            setCatNodeBindingPreview('请粘贴从 CAT 控制台复制的节点绑定 JSON。');
        } else {
            workspaceState.catNodeBindingCandidate = null;
            textarea.setAttribute('aria-invalid', 'true');
            setCatNodeBindingPreview(parsed.error, 'error');
        }
        syncCatAccountControlsDisabled();
    });

    $('#cat-node-binding-cancel')?.addEventListener('click', () => {
        closeCatNodeBindingPanel();
    });

    $('#cat-node-binding-confirm')?.addEventListener('click', async () => {
        if (
            !workspaceState.catNodeBindingCandidate ||
            workspaceState.catNodeBindingBusy ||
            !workspaceState.token
        ) {
            return;
        }
        workspaceState.catNodeBindingBusy = true;
        setCatNodeBindingPreview('正在绑定节点…');
        syncCatAccountControlsDisabled();
        try {
            await api('/api/bind', workspaceState.catNodeBindingCandidate);
            closeCatNodeBindingPanel();
            setCatAccountStatus('✓ 节点绑定已更新', 'ok');
            notify('节点绑定已更新');
            window.modelcatConnections?.invalidateCatRelay?.();
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'binding' }, '*');
            clearCatEgressCheckState();
            clearLastGoodCatSummary();
            resetCatEgressPrewarmCache();
            await refresh();
            await loadCatRelaySettings(true);
        } catch (error) {
            const msg = getErrorMessage(error);
            setCatNodeBindingPreview(
                msg.includes('drain active requests') || msg.includes('等待当前请求完成')
                    ? '请等待当前进行中的请求完成后再重新绑定。'
                    : '绑定失败：' + (msg || '请核对绑定配置后重试。'),
                'error'
            );
        } finally {
            workspaceState.catNodeBindingBusy = false;
            syncCatAccountControlsDisabled();
        }
    });

    $('#cat-node-binding-unbind')?.addEventListener('click', async () => {
        if (
            !workspaceState.token ||
            workspaceState.catNodeBindingBusy ||
            !workspaceState.catLocalBridgeState?.bound
        ) {
            return;
        }
        const active = workspaceState.nodeSnapshot?.runtime?.active || 0;
        if (active > 0) {
            setCatAccountStatus('请等待当前进行中的请求完成后再解绑远程访问。', 'warn');
            syncCatAccountControlsDisabled();
            return;
        }
        const unbindBtn = $<HTMLButtonElement>('#cat-node-binding-unbind');
        const hint = $<HTMLElement>('#cat-node-binding-unbind-hint');
        if (!workspaceState.catNodeUnbindArmed) {
            closeCatNodeBindingPanel();
            workspaceState.catNodeUnbindArmed = true;
            if (unbindBtn) {
                unbindBtn.dataset.armed = 'true';
                unbindBtn.textContent = '再次点击确认解绑';
            }
            const snapshotCount = Array.isArray(workspaceState.nodeSnapshot?.connections)
                ? workspaceState.nodeSnapshot.connections.filter(c => c?.private_bridge_enabled)
                      .length
                : 0;
            const bridgeCount = Math.max(
                Number(workspaceState.catLocalBridgeState?.private_bridge_enabled_count || 0),
                snapshotCount
            );
            if (hint) {
                hint.textContent =
                    bridgeCount > 0
                        ? '解绑将关闭远程访问，并取消 ' + bridgeCount + ' 个模型来源的映射。'
                        : '解绑将关闭远程访问，并取消已保存的模型来源映射。';
                hint.dataset.tone = 'warn';
                hint.hidden = false;
            }
            clearTimeout(workspaceState.catNodeUnbindTimer);
            workspaceState.catNodeUnbindTimer = window.setTimeout(() => {
                disarmCatNodeUnbind();
                syncCatAccountControlsDisabled();
            }, 6000);
            syncCatAccountControlsDisabled();
            return;
        }

        disarmCatNodeUnbind();
        workspaceState.catNodeBindingBusy = true;
        setCatAccountStatus('正在解绑远程访问…');
        syncCatAccountControlsDisabled();
        try {
            try {
                await api('/api/unbind', {});
            } catch (error) {
                const msg = getErrorMessage(error);
                setCatAccountStatus(
                    msg.includes('drain active requests') || msg.includes('等待当前请求完成')
                        ? '请等待当前进行中的请求完成后再解绑远程访问。'
                        : '解绑失败：' + (msg || '请稍后重试'),
                    'error'
                );
                return;
            }
            workspaceState.catLocalBridgeState = {
                bound: false,
                bound_node_id: null,
                bound_gateway_url: null,
                private_bridge_paused: Boolean(
                    workspaceState.catLocalBridgeState?.private_bridge_paused
                ),
                private_bridge_enabled_count: 0,
            };
            renderCatLocalBridgeState(workspaceState.catLocalBridgeState);
            setCatAccountStatus('✓ 已解绑远程访问', 'ok');
            notify('已解绑远程访问');
            window.modelcatConnections?.invalidateCatRelay?.();
            if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'binding' }, '*');
            clearCatEgressCheckState();
            clearLastGoodCatSummary();
            resetCatEgressPrewarmCache();
            try {
                await refresh();
                await loadCatRelaySettings(true);
            } catch {
                setCatAccountStatus('✓ 已解绑远程访问（状态刷新稍后自动同步）', 'ok');
            }
        } finally {
            workspaceState.catNodeBindingBusy = false;
            syncCatAccountControlsDisabled();
        }
    });
}
