import { byId } from './dom';
import { formatRegionPillLabel } from './egress-format';
import { egressState, renderHostEgressProfile, updateHostEgressCheckButton } from './egress';
import { getHostCatRelayDirty, getHostCatRelayState, isHostCatRelayDirty } from './cat-relay';
import type { HostCatRelayConfig, HostCatRelayRegionsResponse, HostCatSaveAction } from './types';

export const DEFAULT_CAT_GATEWAY_URL = 'https://token.opendot.pro';

let hostCatGatewayExpanded = false;
let hostCatGatewayUserToggled = false;

export function isHostCatGatewayExpanded(): boolean {
    return hostCatGatewayExpanded;
}

export function isHostCatGatewayUserToggled(): boolean {
    return hostCatGatewayUserToggled;
}

export function setHostCatGatewayUserToggled(toggled: boolean): void {
    hostCatGatewayUserToggled = toggled;
}

export function setHostCatRelaySaveStatus(text: string, tone = '', actions: HostCatSaveAction[] | null = null): void {
    const statusEl = byId('host-cat-relay-save-status');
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

export function syncHostCatRelayKeyToggle(): void {
    const input = byId<HTMLInputElement>('host-cat-relay-key-input');
    const toggleBtn = byId<HTMLButtonElement>('host-cat-relay-key-toggle');
    if (!input || !toggleBtn) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== 'password') {
        setHostCatRelayKeyVisible(false);
    }
    toggleBtn.hidden = !hasValue;
    toggleBtn.disabled = input.disabled || !hasValue;
}

export function setHostCatRelayKeyVisible(visible: boolean): void {
    const input = byId<HTMLInputElement>('host-cat-relay-key-input');
    const toggleBtn = byId<HTMLButtonElement>('host-cat-relay-key-toggle');
    if (!input || !toggleBtn) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏 CAT API Key' : '显示 CAT API Key';
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggleBtn, effective ? 'eyeOff' : 'eye');
}

export function normalizeCatGatewayUrl(raw: unknown): string {
    const trimmed = String(raw || '').trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        return parsed.protocol.toLowerCase() + '//' + parsed.host.toLowerCase() + path;
    } catch {
        return trimmed.toLowerCase();
    }
}

export function isCustomCatGatewayUrl(raw: unknown): boolean {
    const norm = normalizeCatGatewayUrl(raw);
    return Boolean(norm) && norm !== DEFAULT_CAT_GATEWAY_URL;
}

export function formatCatGatewayHost(raw: unknown): string {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return 'token.opendot.pro';
    try {
        const parsed = new URL(trimmed);
        const path = parsed.pathname.replace(/\/+$/, '');
        return path ? (parsed.host + path) : parsed.host;
    } catch {
        return trimmed.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || 'token.opendot.pro';
    }
}

export function setHostCatGatewayExpanded(expanded: boolean, { focus = false }: { focus?: boolean } = {}): void {
    hostCatGatewayExpanded = Boolean(expanded);
    const adv = byId('host-cat-gateway-advanced');
    const toggleBtn = byId('host-cat-gateway-toggle');
    if (adv) adv.hidden = !hostCatGatewayExpanded;
    if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', String(hostCatGatewayExpanded));
        toggleBtn.textContent = hostCatGatewayExpanded ? '收起网关 ▴' : '自定义网关 ▾';
    }
    if (focus && hostCatGatewayExpanded) {
        const input = byId<HTMLInputElement>('host-cat-relay-gateway-input');
        if (input && !input.disabled) input.focus();
    }
}

export function renderHostCatGatewaySummary(cfg: HostCatRelayConfig | null = getHostCatRelayState()): void {
    const summaryEl = byId('host-cat-gateway-summary');
    const readySummaryEl = byId('host-cat-ready-gateway-summary');
    if (!summaryEl && !readySummaryEl) return;
    const draft = (byId<HTMLInputElement>('host-cat-relay-gateway-input')?.value || '').trim();
    const saved = (cfg?.gateway_url || '').trim();
    const effective = (cfg?.effective_gateway_url || '').trim();
    const activeUrl = getHostCatRelayDirty() ? draft : saved;
    let text: string;
    if (isCustomCatGatewayUrl(activeUrl)) {
        text = '网关：' + formatCatGatewayHost(activeUrl) + '（自定义）';
    } else if (cfg?.bound_gateway && isCustomCatGatewayUrl(effective)) {
        text = '网关：' + formatCatGatewayHost(effective) + '（已绑定节点）';
    } else {
        text = '网关：token.opendot.pro（默认）';
    }
    if (summaryEl) summaryEl.textContent = text;
    if (readySummaryEl) readySummaryEl.textContent = text;
}

export function renderHostCatRelayRegionsPills(res: HostCatRelayRegionsResponse | null | undefined): void {
    egressState.regions = res || null;
    const block = byId('host-cat-regions-block');
    const pills = byId('host-cat-relay-regions-pills');
    if (!pills) return;
    pills.replaceChildren();

    if (!res || (!res.ok && !res.configured)) {
        if (block) block.hidden = true;
        if (egressState.profile?.mode === 'wss_relay') renderHostEgressProfile(egressState.profile);
        return;
    }
    if (!res.ok) {
        if (block) block.hidden = false;
        pills.append(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty is-error',
            textContent: '节点列表暂不可用',
        }));
        if (egressState.profile?.mode === 'wss_relay') renderHostEgressProfile(egressState.profile);
        return;
    }
    const regions = Array.isArray(res.regions) ? res.regions : [];
    if (!res.enabled || regions.length === 0) {
        if (block) block.hidden = false;
        pills.append(Object.assign(document.createElement('span'), {
            className: 'cat-region-empty',
            textContent: '暂无在线节点',
        }));
        if (egressState.profile?.mode === 'wss_relay') renderHostEgressProfile(egressState.profile);
        return;
    }
    if (block) block.hidden = false;
    for (const region of regions) {
        const isDefault = Boolean(res.default_region && region.id === res.default_region);
        const pill = document.createElement('span');
        pill.className = 'cat-region-pill' + (isDefault ? ' is-default' : '');
        pill.textContent = formatRegionPillLabel(region);
        pills.append(pill);
    }
    if (
        egressState.profile?.mode === 'wss_relay'
        || egressState.profile?.mode === 'anytls'
        || egressState.profile?.mode === 'suspended'
        || egressState.profile?.mode === 'offline'
    ) {
        renderHostEgressProfile(egressState.profile);
    }
}

export function setHostCatRelayControlsDisabled(disabled: boolean): void {
    for (const id of [
        'host-cat-relay-gateway-input',
        'host-cat-relay-key-input',
        'host-cat-relay-key-toggle',
        'host-cat-relay-clear-key',
        'host-cat-relay-edit-btn',
        'host-cat-relay-cancel-btn',
    ]) {
        const el = byId<HTMLInputElement | HTMLButtonElement>(id);
        if (el) el.disabled = Boolean(disabled);
    }
    const saveBtn = byId<HTMLButtonElement>('host-cat-relay-save-btn');
    if (saveBtn) saveBtn.disabled = Boolean(disabled) || !isHostCatRelayDirty();
    syncHostCatRelayKeyToggle();
    updateHostEgressCheckButton();
}
