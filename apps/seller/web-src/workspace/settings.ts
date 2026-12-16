import { api } from './api';
import { $, getErrorMessage, notify } from './dom';
import {
    clearCatEgressCheckState,
    loadCatRelaySettings,
    loadStandaloneEgressProxyStatus,
} from './egress';
import { refresh } from './polling';
import { embedded, workspaceState } from './state';
import type { WarmupRunResponse, WorkspaceConfig, WorkspaceNodeSnapshot } from './types';

let warmupDirty = false;
let warmupSaving = false;
let warmupRunning = false;
let warmupError = '';

export function renderProxyMode(): void {
    const globalMode =
        document.querySelector<HTMLInputElement>('input[name="proxy-mode"]:checked')?.value ===
        'global';
    const choice = $<HTMLInputElement>('#proxy-choice input:checked')?.value || 'auto';
    const manual = choice === 'manual';
    const addressRow = $<HTMLElement>('#proxy-address-row');
    const proxyInput = $<HTMLInputElement>('#proxy');
    const proxyModes = $<HTMLElement>('#proxy-modes');
    const claudeDirectRule = $<HTMLElement>('#claude-direct-rule');
    const proxyHint = $<HTMLElement>('#proxy-hint');
    if (addressRow) addressRow.hidden = !manual;
    if (proxyInput) proxyInput.required = manual;
    if (proxyModes) proxyModes.hidden = !workspaceState.nodeSnapshot?.vm_workspace || !manual;
    if (claudeDirectRule) {
        claudeDirectRule.hidden =
            !workspaceState.nodeSnapshot?.vm_workspace || globalMode || choice === 'off';
    }
    const hints: Record<string, string> = {
        auto: '跟随工作区检测到的代理（优先使用来源的自定义代理）。',
        off: '工作区直接访问模型服务（优先使用来源的自定义代理）。',
        manual: '通过指定的 HTTP 或 SOCKS 代理连接（优先使用来源的自定义代理）。',
    };
    if (proxyHint) proxyHint.textContent = hints[choice] || '';
    const limit = $<HTMLInputElement>('#concurrency');
    const decBtn = $<HTMLButtonElement>('#concurrency-stepper [data-step="-1"]');
    const incBtn = $<HTMLButtonElement>('#concurrency-stepper [data-step="1"]');
    if (limit) {
        if (decBtn) decBtn.disabled = limit.valueAsNumber <= Number(limit.min);
        if (incBtn) incBtn.disabled = limit.valueAsNumber >= Number(limit.max);
    }
    const saveBtn = $<HTMLButtonElement>('#settings button.primary');
    if (saveBtn) saveBtn.disabled = workspaceState.settingsSaving || !workspaceState.settingsDirty;
}

export function localizeProxyError(raw: unknown): string {
    const msg = getErrorMessage(raw).trim();
    const lower = msg.toLowerCase();
    if (lower.includes('proxy address must start with http://, https:// or socks5://')) {
        return '代理地址必须以 http://、https:// 或 socks5:// 开头';
    }
    if (lower.includes('proxy address is empty')) {
        return '代理地址不能为空';
    }
    if (lower.includes('workspace-wide proxy mode requires an explicit proxy address')) {
        return '全局代理模式需要填写明确的代理地址';
    }
    if (
        lower.includes('invalid proxy url') ||
        lower.includes('builder error') ||
        lower.includes('empty host') ||
        lower.includes('invalid port') ||
        lower.includes('relative url without a base')
    ) {
        return '代理地址格式无效，请检查协议、主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
    }
    return msg || '代理地址无效';
}

export function validateProxyInputValue(raw: string): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed || trimmed === 'auto' || trimmed === 'off') return '';
    if (!/^(https?|socks5h?):\/\//i.test(trimmed)) {
        return '代理地址必须以 http://、https:// 或 socks5:// 开头';
    }
    try {
        const parsed = new URL(trimmed);
        if (!parsed.hostname) {
            return '代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
        }
    } catch {
        return '代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）';
    }
    return '';
}

export function renderConfigEdit(message: string): void {
    const dirty = workspaceState.configEditBase !== null;
    const field = $<HTMLTextAreaElement>('#config-json');
    const saveBtn = $<HTMLButtonElement>('#save-json');
    const discardBtn = $<HTMLButtonElement>('#discard-json');
    const statusEl = $<HTMLElement>('#config-edit-status');
    if (field) field.readOnly = workspaceState.configEditSaving;
    if (saveBtn) saveBtn.disabled = !dirty || workspaceState.configEditSaving;
    if (discardBtn) {
        discardBtn.hidden = !dirty;
        discardBtn.disabled = workspaceState.configEditSaving;
    }
    if (statusEl) statusEl.textContent = message;
}

export function syncWarmupPlacement(s: WorkspaceNodeSnapshot | null): void {
    const warmupCard = $<HTMLElement>('#seller-warmup');
    const modelsWarmupSlot = $<HTMLElement>('#models-warmup-slot');
    const hasCodexOauth = (s?.connections || []).some(
        c => c.source_kind === 'oauth_codex' || (Boolean(c.oauth) && c.protocol === 'responses')
    );
    const show = hasCodexOauth && workspaceState.currentPage === 'models';
    if (modelsWarmupSlot) modelsWarmupSlot.hidden = !show;
    if (warmupCard) warmupCard.hidden = !show;
}

export function parseWarmupHours(
    raw: string
): { ok: true; hours: number[] } | { ok: false; error: string } {
    const parts = String(raw || '')
        .split(/[\s,，、/]+/)
        .map(s => s.trim())
        .filter(Boolean);
    if (!parts.length) {
        return { ok: false, error: '请至少填写一个 0–23 的整点小时（如 8, 13, 18）' };
    }
    const seen = new Set<number>();
    for (const part of parts) {
        const cleaned = part.replace(/:00$/, '');
        if (!/^\d{1,2}$/.test(cleaned)) {
            return { ok: false, error: `无效小时「${part}」，请输入 0–23 的整数` };
        }
        const n = Number(cleaned);
        if (!Number.isInteger(n) || n < 0 || n > 23) {
            return { ok: false, error: `小时「${part}」超出范围（仅支持 0–23）` };
        }
        seen.add(n);
    }
    return { ok: true, hours: [...seen].sort((a, b) => a - b) };
}

export function formatWarmupSchedule(hours: number[] | undefined): string {
    if (!Array.isArray(hours) || !hours.length) return '未设置时段';
    return hours.map(h => String(h).padStart(2, '0') + ':00').join(' / ');
}

export function syncWarmupSummaryState(
    enabled: boolean,
    hours: number[] | undefined,
    busy = false
): void {
    const summaryEl = $<HTMLElement>('#warmup-summary-state');
    if (!summaryEl) return;
    if (busy) {
        summaryEl.textContent = '预热中…';
        summaryEl.dataset.state = 'busy';
    } else if (enabled) {
        const list = Array.isArray(hours) && hours.length ? hours.join(', ') : '未设置时段';
        summaryEl.textContent = `已开启（${list}）`;
        summaryEl.dataset.state = 'on';
    } else {
        summaryEl.textContent = '未开启';
        summaryEl.dataset.state = 'off';
    }
}

export function renderWarmupCard(snapshot: WorkspaceNodeSnapshot | null): void {
    const enabledEl = $<HTMLInputElement>('#warmup-enabled');
    const hoursEl = $<HTMLInputElement>('#warmup-hours');
    const toggleLabel = $<HTMLElement>('#warmup-toggle-label');
    const statusEl = $<HTMLElement>('#warmup-status-text');
    const saveBtn = $<HTMLButtonElement>('#warmup-save');
    const runBtn = $<HTMLButtonElement>('#warmup-run');
    if (!enabledEl || !hoursEl) return;

    const ws = snapshot?.warmup_status || {};
    const cfgWarmup = snapshot?.config?.warmup || {};
    const enabled = Boolean(ws.enabled ?? cfgWarmup.enabled ?? false);
    const hours = Array.isArray(ws.hours)
        ? ws.hours
        : Array.isArray(cfgWarmup.hours)
          ? cfgWarmup.hours
          : [8, 13, 18];
    const busy = warmupRunning || Boolean(ws.running);

    if (!warmupSaving) {
        enabledEl.checked = enabled;
        if (toggleLabel) toggleLabel.textContent = enabled ? '已开启' : '未开启';
        syncWarmupSummaryState(enabled, hours, busy);
    } else {
        syncWarmupSummaryState(enabledEl.checked, hours, busy);
    }
    if (!warmupDirty && document.activeElement !== hoursEl) {
        hoursEl.value = hours.join(', ');
    }
    enabledEl.disabled = warmupSaving;
    if (saveBtn) saveBtn.disabled = warmupSaving;
    if (runBtn) {
        runBtn.disabled = busy;
        runBtn.textContent = busy ? '预热中…' : '立即预热';
    }

    if (!warmupSaving && !warmupRunning && statusEl) {
        if (warmupError) {
            statusEl.textContent = warmupError;
            return;
        }
        const parts: string[] = [];
        parts.push(
            enabled
                ? `计划时段：${formatWarmupSchedule(hours)}`
                : `默认时段：${formatWarmupSchedule(hours)}`
        );
        if (ws.last_run_at && ws.last_result?.message) {
            const dt = new Date(ws.last_run_at * 1000);
            const hh = String(dt.getHours()).padStart(2, '0');
            const mm = String(dt.getMinutes()).padStart(2, '0');
            parts.push(`最近执行 ${hh}:${mm} ${ws.last_result.message}`);
        } else if (ws.last_result?.message) {
            parts.push(ws.last_result.message);
        }
        statusEl.textContent = parts.join('；');
    }
}

export async function saveWarmupConfig(nextEnabled: boolean, rawHours: string): Promise<void> {
    if (warmupSaving) return;
    const statusEl = $<HTMLElement>('#warmup-status-text');
    const enabledEl = $<HTMLInputElement>('#warmup-enabled');
    const hoursEl = $<HTMLInputElement>('#warmup-hours');
    const saveBtn = $<HTMLButtonElement>('#warmup-save');
    const parsed = parseWarmupHours(rawHours);
    if (!parsed.ok) {
        warmupError = parsed.error;
        const savedEnabled = Boolean(
            workspaceState.nodeSnapshot?.warmup_status?.enabled ??
                workspaceState.nodeSnapshot?.config?.warmup?.enabled ??
                workspaceState.config?.warmup?.enabled ??
                false
        );
        if (enabledEl) enabledEl.checked = savedEnabled;
        const toggleLabel = $<HTMLElement>('#warmup-toggle-label');
        if (toggleLabel) toggleLabel.textContent = savedEnabled ? '已开启' : '未开启';
        if (statusEl) statusEl.textContent = parsed.error;
        return;
    }
    warmupError = '';
    warmupSaving = true;
    const submittedRaw = String(rawHours ?? '');
    if (enabledEl) enabledEl.disabled = true;
    if (hoursEl) hoursEl.disabled = true;
    if (saveBtn) saveBtn.disabled = true;
    if (statusEl) statusEl.textContent = '正在保存预热设置…';
    try {
        const fresh = await api<WorkspaceConfig>('/api/config');
        delete fresh.cat_relay;
        delete fresh.private_bridge_paused;
        fresh.warmup = { enabled: Boolean(nextEnabled), hours: parsed.hours };
        await api('/api/config', fresh);
        workspaceState.config = fresh;
        if (!hoursEl || hoursEl.value === submittedRaw) {
            warmupDirty = false;
            if (hoursEl) hoursEl.value = parsed.hours.join(', ');
        }
        const toggleLabel = $<HTMLElement>('#warmup-toggle-label');
        if (toggleLabel) toggleLabel.textContent = nextEnabled ? '已开启' : '未开启';
        syncWarmupSummaryState(Boolean(nextEnabled), parsed.hours, warmupRunning);
        notify(
            nextEnabled
                ? `已开启定时预热（${formatWarmupSchedule(parsed.hours)}）。`
                : '已关闭定时预热。',
            statusEl
        );
        await refresh();
    } catch (error) {
        warmupError = getErrorMessage(error) || '保存预热设置失败';
        if (statusEl) statusEl.textContent = warmupError;
    } finally {
        warmupSaving = false;
        if (enabledEl) enabledEl.disabled = false;
        if (hoursEl) hoursEl.disabled = false;
        if (saveBtn) saveBtn.disabled = false;
        if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
    }
}

export function initSettingsListeners(): void {
    const proxyChoice = $<HTMLElement>('#proxy-choice');
    if (proxyChoice) {
        proxyChoice.onchange = () => {
            if ($<HTMLInputElement>('#proxy-choice input:checked')?.value !== 'manual') {
                const rulesRadio = document.querySelector<HTMLInputElement>(
                    'input[name="proxy-mode"][value="rules"]'
                );
                if (rulesRadio) rulesRadio.checked = true;
            }
            renderProxyMode();
        };
    }

    const stepper = $<HTMLElement>('#concurrency-stepper');
    if (stepper) {
        stepper.onclick = event => {
            const target = event.target as HTMLElement | null;
            const step = target?.closest<HTMLButtonElement>('button[data-step]');
            if (!step) return;
            const input = $<HTMLInputElement>('#concurrency');
            if (!input) return;
            if (step.dataset.step === '1') input.stepUp();
            else input.stepDown();
            input.dispatchEvent(new Event('input', { bubbles: true }));
        };
    }

    const settingsForm = $<HTMLFormElement>('#settings');
    if (settingsForm) {
        settingsForm.oninput = () => {
            workspaceState.settingsDirty = true;
            const status = $<HTMLElement>('#network-settings-status');
            if (status) status.textContent = '有未保存的更改';
            renderProxyMode();
        };
        settingsForm.onsubmit = async e => {
            e.preventDefault();
            const choice = $<HTMLInputElement>('#proxy-choice input:checked')?.value || 'auto';
            const proxyInput = $<HTMLInputElement>('#proxy');
            const proxy = choice === 'manual' ? (proxyInput?.value.trim() || '') : choice;
            const mode =
                document.querySelector<HTMLInputElement>('input[name="proxy-mode"]:checked')
                    ?.value || 'rules';
            const status = $<HTMLElement>('#network-settings-status');
            if (choice === 'manual' && ['', 'auto', 'off'].includes(proxy)) {
                if (status) status.textContent = '请输入工作区代理地址。';
                proxyInput?.focus();
                return;
            }
            if (choice === 'manual') {
                const proxyErr = validateProxyInputValue(proxy);
                if (proxyErr) {
                    if (status) status.textContent = proxyErr;
                    proxyInput?.focus();
                    return;
                }
            }
            const {
                cat_relay: _ignoredCatRelay,
                private_bridge_paused: _ignoredPrivateBridgePaused,
                warmup: _ignoredWarmup,
                ...restConfig
            } = workspaceState.config || {};
            const next = {
                ...restConfig,
                concurrency: Number($<HTMLInputElement>('#concurrency')?.value),
                upstream_proxy: proxy || 'auto',
                proxy_mode: mode,
                claude_api_direct: Boolean($<HTMLInputElement>('#claude-api-direct')?.checked),
            };
            const button =
                (e.submitter as HTMLButtonElement | null) ||
                $<HTMLButtonElement>('#settings button.primary');
            workspaceState.settingsDirty = false;
            workspaceState.settingsSaving = true;
            if (button) button.disabled = true;
            if (status) status.textContent = '正在保存…';
            try {
                await api('/api/config', next);
                notify('工作区网络设置已保存。', status);
            } catch (error) {
                workspaceState.settingsDirty = true;
                if (status) status.textContent = localizeProxyError(error);
            } finally {
                workspaceState.settingsSaving = false;
                if (button) button.disabled = false;
                await refresh().catch(error => notify(getErrorMessage(error)));
            }
        };
    }

    const configJson = $<HTMLTextAreaElement>('#config-json');
    if (configJson) {
        configJson.oninput = () => {
            if (!workspaceState.config) return;
            workspaceState.configEditBase ??= JSON.stringify(workspaceState.config);
            configJson.removeAttribute('aria-invalid');
            renderConfigEdit('有未保存的修改');
        };
    }

    const discardJson = $<HTMLButtonElement>('#discard-json');
    if (discardJson) {
        discardJson.onclick = () => {
            workspaceState.configEditBase = null;
            const field = $<HTMLTextAreaElement>('#config-json');
            if (field) {
                field.value = JSON.stringify(workspaceState.config, null, 2);
                field.removeAttribute('aria-invalid');
                renderConfigEdit('已恢复当前配置');
                field.focus();
            }
        };
    }

    const saveJson = $<HTMLButtonElement>('#save-json');
    if (saveJson) {
        saveJson.onclick = async () => {
            if (workspaceState.configEditSaving || workspaceState.configEditBase === null) return;
            const field = $<HTMLTextAreaElement>('#config-json');
            if (!field) return;
            let next: unknown;
            try {
                next = JSON.parse(field.value);
            } catch {
                field.setAttribute('aria-invalid', 'true');
                renderConfigEdit('JSON 格式有误，请检查引号、逗号和括号。');
                field.focus();
                return;
            }
            workspaceState.configEditSaving = true;
            renderConfigEdit('正在保存…');
            let message = '';
            try {
                const latest = await api<WorkspaceNodeSnapshot>('/api/status');
                if (JSON.stringify(latest.config) !== workspaceState.configEditBase) {
                    throw Error(
                        '配置已发生变化。请先复制要保留的修改，再点「撤销修改」载入当前配置。'
                    );
                }
                await api('/api/config', next);
                workspaceState.configEditBase = null;
                workspaceState.catRelaySettingsDirty = false;
                clearCatEgressCheckState();
                window.modelcatConnections?.invalidateCatRelay?.();
                if (embedded) parent.postMessage({ type: 'cat-relay-changed', kind: 'config' }, '*');
                if (
                    (workspaceState.currentPage === 'network' ||
                        workspaceState.currentPage === 'egress' ||
                        workspaceState.currentPage === 'remote') &&
                    workspaceState.token
                ) {
                    void loadCatRelaySettings(true);
                    if (workspaceState.currentPage === 'egress') {
                        void loadStandaloneEgressProxyStatus();
                    }
                }
                message = '完整配置已保存';
            } catch (error) {
                message = getErrorMessage(error);
            } finally {
                await refresh().catch(error => notify(getErrorMessage(error)));
                workspaceState.configEditSaving = false;
                if (workspaceState.configEditBase === null && workspaceState.config) {
                    field.value = JSON.stringify(workspaceState.config, null, 2);
                }
                renderConfigEdit(message);
            }
        };
    }

    $('#warmup-hours')?.addEventListener('input', () => {
        warmupDirty = true;
        warmupError = '';
    });
    $('#warmup-enabled')?.addEventListener('change', event => {
        const target = event.target as HTMLInputElement | null;
        void saveWarmupConfig(Boolean(target?.checked), $<HTMLInputElement>('#warmup-hours')?.value ?? '');
    });
    $('#warmup-save')?.addEventListener('click', () => {
        void saveWarmupConfig(
            Boolean($<HTMLInputElement>('#warmup-enabled')?.checked),
            $<HTMLInputElement>('#warmup-hours')?.value ?? ''
        );
    });
    $('#warmup-run')?.addEventListener('click', async () => {
        if (warmupRunning) return;
        const statusEl = $<HTMLElement>('#warmup-status-text');
        warmupError = '';
        warmupRunning = true;
        if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
        if (statusEl) statusEl.textContent = '正在向 Codex 发送预热请求…';
        try {
            const res = await api<WarmupRunResponse>('/api/warmup/run', {});
            const msg = res?.result?.message || res?.last_result?.message || '预热请求已完成';
            notify(msg, statusEl);
            await refresh();
        } catch (error) {
            warmupError = getErrorMessage(error) || '预热执行失败';
            if (statusEl) statusEl.textContent = warmupError;
        } finally {
            warmupRunning = false;
            if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
        }
    });
}
