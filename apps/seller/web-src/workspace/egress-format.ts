import { $ } from './dom';
import { workspaceState } from './state';
import type {
    CatEgressProfile,
    CatEgressTrafficModel,
    CatSuspendedEgressInfo,
} from './types';

const REGION_LABEL_MAP: Record<string, string> = {
    kr: '韩国 (KR)',
    sg: '新加坡 (SG)',
    my: '马来西亚 (MY)',
    us: '美国 (US)',
    jp: '日本 (JP)',
    hk: '香港 (HK)',
    tw: '台湾 (TW)',
    eu: '欧洲 (EU)',
    de: '德国 (DE)',
    uk: '英国 (UK)',
    gb: '英国 (GB)',
    nl: '荷兰 (NL)',
    fr: '法国 (FR)',
    ca: '加拿大 (CA)',
    au: '澳大利亚 (AU)',
};

const REGION_COUNTRY_NAMES: Record<string, string> = {
    kr: '韩国',
    sg: '新加坡',
    my: '马来西亚',
    us: '美国',
    jp: '日本',
    hk: '香港',
    tw: '台湾',
    eu: '欧洲',
    de: '德国',
    uk: '英国',
    gb: '英国',
    nl: '荷兰',
    fr: '法国',
    ca: '加拿大',
    au: '澳大利亚',
};

const REGION_CITY_NAMES: Record<string, string> = {
    tokyo: '东京',
    tyo: '东京',
    osaka: '大阪',
    osa: '大阪',
    seoul: '首尔',
    icn: '首尔',
    sel: '首尔',
    singapore: '新加坡',
    sin: '新加坡',
    hongkong: '香港',
    hkg: '香港',
    taipei: '台北',
    tpe: '台北',
    west: '美西',
    east: '美东',
    central: '美中',
    losangeles: '洛杉矶',
    lax: '洛杉矶',
    sanjose: '圣何塞',
    siliconvalley: '圣何塞',
    sjc: '圣何塞',
    seattle: '西雅图',
    sea: '西雅图',
    newyork: '纽约',
    nyc: '纽约',
    ashburn: '阿什本',
    iad: '阿什本',
    dallas: '达拉斯',
    dfw: '达拉斯',
    chicago: '芝加哥',
    ord: '芝加哥',
    frankfurt: '法兰克福',
    fra: '法兰克福',
    london: '伦敦',
    lon: '伦敦',
    lhr: '伦敦',
    amsterdam: '阿姆斯特丹',
    ams: '阿姆斯特丹',
    paris: '巴黎',
    par: '巴黎',
    cdg: '巴黎',
    kualalumpur: '吉隆坡',
    kl: '吉隆坡',
    kul: '吉隆坡',
    toronto: '多伦多',
    yyz: '多伦多',
    vancouver: '温哥华',
    yvr: '温哥华',
    sydney: '悉尼',
    syd: '悉尼',
};

export function sanitizeCatRegionText(raw: string): string {
    return raw
        .replace(/\s*\u00b7\s*/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

export function renderCatEgressMetaItems(el: HTMLElement | null, items: string[]): void {
    if (!el) return;
    el.replaceChildren();
    for (const item of items) {
        const clean = String(item || '').trim();
        if (!clean) continue;
        const span = document.createElement('span');
        span.className = 'egress-meta-item';
        span.textContent = clean;
        el.append(span);
    }
}

export function formatCatEgressRegionLabel(code: unknown): string {
    const raw = String(code || '').trim();
    if (!raw) return '';
    const key = raw.toLowerCase();
    const knownRegions = workspaceState.catEgressRegionsState?.regions;
    if (Array.isArray(knownRegions) && knownRegions.length > 0) {
        const matched = knownRegions.find(r => String(r?.id || '').trim().toLowerCase() === key);
        if (matched) {
            if (REGION_LABEL_MAP[key]) return REGION_LABEL_MAP[key];
            const cleanLabel = sanitizeCatRegionText(String(matched.label || ''));
            if (cleanLabel) {
                return cleanLabel.replace(
                    /\(([a-z]{2,4})\)/g,
                    (_, c: string) => '(' + c.toUpperCase() + ')'
                );
            }
        }
    }
    if (REGION_LABEL_MAP[key]) return REGION_LABEL_MAP[key];
    const compound = key.match(/^([a-z]{2})[-_](.+)$/);
    if (compound) {
        const country = REGION_COUNTRY_NAMES[compound[1]];
        const citySlug = compound[2].replace(/[-_\s]+/g, '');
        const city = REGION_CITY_NAMES[citySlug] || REGION_CITY_NAMES[compound[2]];
        if (country && city) {
            return country === city ? country : `${country} ${city}`;
        }
    }
    return sanitizeCatRegionText(raw).toUpperCase();
}

export function resolveCatEgressGatewayBase(explicitGateway = ''): string {
    const gatewayInput = $<HTMLInputElement>('#cat-relay-gateway-input');
    const candidates = [
        explicitGateway,
        gatewayInput?.value,
        workspaceState.catRelaySettingsState?.effective_gateway_url,
        workspaceState.catAccountSummary?.gateway_url,
    ];
    for (const raw of candidates) {
        const candidate = String(raw || '').trim().replace(/\/+$/, '');
        if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
        try {
            const parsed = new URL(candidate);
            if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.host) {
                return candidate;
            }
        } catch {
            // ignore incomplete URL while typing
        }
    }
    return 'https://token.opendot.pro';
}

export function updateCatEgressManageLink(explicitGateway = ''): void {
    const base = resolveCatEgressGatewayBase(explicitGateway);
    const egressUrl = base + '/market?view=buyer&tab=egress';
    for (const sel of [
        '#cat-egress-manage-link',
        '#cat-egress-traffic-action',
        '#cat-egress-telemetry-action',
    ]) {
        const link = $<HTMLAnchorElement>(sel);
        if (link) link.href = egressUrl;
    }
    const alertAction = $<HTMLAnchorElement>('#cat-egress-action-link');
    if (alertAction && !alertAction.hidden) {
        alertAction.href = egressUrl;
    }
    const optinLink = $<HTMLAnchorElement>('#cat-billing-optin-link');
    if (optinLink) {
        optinLink.href = base + '/market?view=account&tab=profile';
    }
}

export function resolveCatEgressTierBadgeBase(tier: unknown): string {
    const lower = String(tier || '').trim().toLowerCase();
    if (lower === 'shared' || lower === 'pool' || lower === 'carpool' || lower === 'group') {
        return '共享出口';
    }
    if (lower === 'dedicated' || lower === 'exclusive' || lower === 'solo') {
        return '独享出口';
    }
    return '独享出口';
}

export function classifyCatSuspendedEgress(code: unknown): CatSuspendedEgressInfo {
    const c = String(code || '').trim().toLowerCase();
    if (
        c === 'no_seat' ||
        c === 'seat_required' ||
        c.includes('no_seat') ||
        c.includes('seat_required')
    ) {
        return {
            kind: 'no_seat',
            badge: '未开通',
            badgeTone: 'idle',
            dotTone: 'idle',
            alertTone: 'muted',
            defaultMessage: '多台设备共用同一 IP，减少因地址变化触发的验证。',
            actionLabel: '开通固定出口 ↗',
        };
    }
    if (c === 'suspended_quota' || c === 'quota_exhausted' || c.includes('quota')) {
        return {
            kind: 'quota',
            badge: '流量已用尽',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '固定出口流量已用尽，购买加油包后立即恢复',
            actionLabel: '购买加油包 ↗',
        };
    }
    if (c === 'expired' || c === 'grace' || c.includes('expir') || c.includes('grace')) {
        return {
            kind: 'expired',
            badge: '已到期',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '固定出口已到期，续费后自动恢复',
            actionLabel: '立即续费 ↗',
        };
    }
    if (
        c.includes('unprovision') ||
        c.includes('provision') ||
        c.includes('unavail') ||
        c.includes('offline')
    ) {
        return {
            kind: 'offline',
            badge: '节点不可用',
            badgeTone: 'warn',
            dotTone: 'warn',
            alertTone: 'warn',
            defaultMessage: '专属出口节点暂不可用，请前往 CAT 控制台查看',
            actionLabel: '前往管理 ↗',
        };
    }
    return {
        kind: 'suspended',
        badge: '出口已暂停',
        badgeTone: 'warn',
        dotTone: 'warn',
        alertTone: 'warn',
        defaultMessage: '固定出口当前已暂停，请前往 CAT 控制台查看或续费',
        actionLabel: '前往管理 ↗',
    };
}

export function computeCatEgressExpiryState(expiresAt: unknown): {
    expiringSoon: boolean;
    expired: boolean;
    diffMs: number;
} {
    const raw = String(expiresAt || '').trim();
    if (!raw) return { expiringSoon: false, expired: false, diffMs: NaN };
    const expDate = new Date(raw);
    if (Number.isNaN(expDate.getTime())) {
        return { expiringSoon: false, expired: false, diffMs: NaN };
    }
    const diffMs = expDate.getTime() - Date.now();
    return {
        expiringSoon: diffMs > 0 && diffMs <= 72 * 3600 * 1000,
        expired: diffMs <= 0,
        diffMs,
    };
}

export function formatCatEgressGiB(bytes: number): string {
    const gib = bytes / (1024 * 1024 * 1024);
    if (gib === 0) return '0';
    if (gib < 0.1) return gib.toFixed(2);
    const rounded = Math.round(gib * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatCatEgressExpiryDate(raw: unknown): string {
    const s = String(raw || '').trim();
    if (!s) return '';
    const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoMatch) return isoMatch[1];
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return '';
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

export function formatCatEgressExpirySlashDate(raw: unknown): string {
    const dashed = formatCatEgressExpiryDate(raw);
    return dashed ? dashed.replace(/-/g, '/') : '';
}

export function formatCatEgressTrafficGiB(
    bytes: unknown,
    { isTotal = false }: { isTotal?: boolean } = {}
): string {
    const gib = Math.max(0, Number(bytes) || 0) / (1024 * 1024 * 1024);
    if (gib >= 1000) return String(Math.round(gib));
    if (isTotal) return gib < 1 ? gib.toFixed(2) : gib.toFixed(1);
    if (gib === 0) return '0.00';
    if (gib < 1) return gib.toFixed(2);
    return gib.toFixed(1);
}

export function formatCatEgressTrafficPercent(rawPct: number): string {
    if (!Number.isFinite(rawPct) || rawPct <= 0) return '0%';
    if (rawPct < 0.1) return '<0.1%';
    if (rawPct >= 100) return '100%';
    if (rawPct < 10) return rawPct.toFixed(1) + '%';
    const rounded1 = Math.round(rawPct * 10) / 10;
    return (Number.isInteger(rounded1) ? String(rounded1) : rounded1.toFixed(1)) + '%';
}

export function formatCatEgressTrafficMeta(profile: CatEgressProfile | null | undefined): string[] {
    const parts: string[] = [];
    const bw = Number(profile?.bandwidth_mbps);
    if (Number.isFinite(bw) && bw > 0) {
        parts.push(`${Math.round(bw)} Mbps`);
    }
    const expiryRaw = String(profile?.expires_at || '').trim();
    if (expiryRaw) {
        const expDate = new Date(expiryRaw);
        if (!Number.isNaN(expDate.getTime())) {
            const diffMs = expDate.getTime() - Date.now();
            if (diffMs <= 0) {
                parts.push('已到期');
            } else {
                const diffDays = Math.ceil(diffMs / 86_400_000);
                if (diffDays <= 180) {
                    parts.push(`剩 ${diffDays} 天`);
                } else {
                    const slash = formatCatEgressExpirySlashDate(expiryRaw);
                    if (slash) parts.push(`到期 ${slash}`);
                }
            }
        } else {
            const slash = formatCatEgressExpirySlashDate(expiryRaw);
            if (slash) parts.push(`到期 ${slash}`);
        }
    }
    return parts;
}

export function buildCatEgressTrafficModel(
    profile: CatEgressProfile | null | undefined
): CatEgressTrafficModel | null {
    if (!profile) return null;
    const mode = String(profile.mode || '');
    if (mode !== 'anytls' && mode !== 'suspended') return null;
    const baseQuota = Number(profile.quota_bytes);
    if (!Number.isFinite(baseQuota) || baseQuota <= 0) return null;
    const bonusQuota = Number(profile.bonus_quota_bytes);
    const validBonus = Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0;
    const totalQuota = baseQuota + validBonus;
    const hasUsed =
        profile.used_bytes !== null && profile.used_bytes !== undefined && profile.used_bytes !== '';
    if (!hasUsed) return null;
    const usedRaw = Number(profile.used_bytes);
    if (!Number.isFinite(usedRaw) || usedRaw < 0) return null;
    const usedBytes = usedRaw;
    const rawPct = totalQuota > 0 ? (usedBytes / totalQuota) * 100 : 0;
    const clampedPct = Math.max(0, Math.min(100, rawPct));
    const visualPct = clampedPct > 0 ? Math.max(clampedPct, 1.2) : 0;
    const tone: 'ok' | 'warn' | 'danger' = rawPct >= 95 ? 'danger' : rawPct >= 80 ? 'warn' : 'ok';
    const expiryState = computeCatEgressExpiryState(profile.expires_at);
    const needsRenewal = mode === 'anytls' && (rawPct >= 80 || expiryState.expiringSoon);
    const usageText = `${formatCatEgressTrafficGiB(usedBytes)} / ${formatCatEgressTrafficGiB(totalQuota, { isTotal: true })} GiB`;
    const pctText = formatCatEgressTrafficPercent(rawPct);
    const metaParts = formatCatEgressTrafficMeta(profile);
    const breakdownTitle =
        validBonus > 0
            ? `基础 ${formatCatEgressTrafficGiB(baseQuota, { isTotal: true })} GiB + 加油包 ${formatCatEgressTrafficGiB(validBonus, { isTotal: true })} GiB`
            : '';
    return {
        usageText,
        pctText,
        metaParts,
        tone,
        clampedPct,
        visualPct,
        breakdownTitle,
        expiringSoon: expiryState.expiringSoon,
        needsRenewal,
    };
}

export function renderCatEgressTraffic(
    profile: CatEgressProfile | null | undefined,
    { pending = false }: { pending?: boolean } = {}
): boolean {
    const row = $<HTMLElement>('#cat-egress-traffic-row');
    const usageEl = $<HTMLElement>('#cat-egress-traffic-usage');
    const pctEl = $<HTMLElement>('#cat-egress-traffic-pct');
    const metaEl = $<HTMLElement>('#cat-egress-traffic-meta');
    const actionEl = $<HTMLAnchorElement>('#cat-egress-traffic-action');
    const barEl = $<HTMLElement>('#cat-egress-traffic-bar');
    const fillEl = $<HTMLElement>('#cat-egress-traffic-fill');
    if (!row) return false;

    const model = buildCatEgressTrafficModel(profile);
    if (!model) {
        if (pending) {
            row.hidden = false;
            row.dataset.state = 'loading';
            if (usageEl) {
                usageEl.textContent = '—';
                usageEl.dataset.tone = 'muted';
                usageEl.removeAttribute('title');
            }
            if (pctEl) {
                pctEl.textContent = '';
                pctEl.removeAttribute('data-tone');
            }
            if (metaEl) {
                metaEl.replaceChildren();
                metaEl.removeAttribute('data-tone');
                metaEl.hidden = true;
            }
            if (actionEl) actionEl.hidden = true;
            if (barEl) {
                barEl.setAttribute('aria-valuenow', '0');
                barEl.removeAttribute('aria-valuetext');
            }
            if (fillEl) {
                fillEl.style.width = '0%';
                fillEl.dataset.tone = 'ok';
            }
            return false;
        }
        row.hidden = true;
        delete row.dataset.state;
        if (usageEl) {
            usageEl.textContent = '';
            usageEl.removeAttribute('data-tone');
            usageEl.removeAttribute('title');
        }
        if (pctEl) {
            pctEl.textContent = '';
            pctEl.removeAttribute('data-tone');
        }
        if (metaEl) {
            metaEl.replaceChildren();
            metaEl.removeAttribute('data-tone');
            metaEl.hidden = true;
        }
        if (actionEl) actionEl.hidden = true;
        if (barEl) {
            barEl.setAttribute('aria-valuenow', '0');
            barEl.removeAttribute('aria-valuetext');
        }
        if (fillEl) {
            fillEl.style.width = '0%';
            fillEl.dataset.tone = 'ok';
        }
        return false;
    }

    row.hidden = false;
    delete row.dataset.state;
    if (usageEl) {
        usageEl.textContent = model.usageText;
        usageEl.removeAttribute('data-tone');
        if (model.breakdownTitle) usageEl.title = model.breakdownTitle;
        else usageEl.removeAttribute('title');
    }
    if (pctEl) {
        pctEl.textContent = model.pctText;
        if (model.tone === 'ok') pctEl.removeAttribute('data-tone');
        else pctEl.dataset.tone = model.tone;
    }
    if (metaEl) {
        renderCatEgressMetaItems(metaEl, model.metaParts);
        metaEl.hidden = model.metaParts.length === 0;
        if (model.expiringSoon) metaEl.dataset.tone = 'warn';
        else metaEl.removeAttribute('data-tone');
    }
    if (actionEl) {
        actionEl.href = resolveCatEgressGatewayBase() + '/market?view=buyer&tab=egress';
        actionEl.hidden = !model.needsRenewal;
    }
    if (barEl) {
        barEl.setAttribute('aria-valuenow', String(Math.round(model.clampedPct)));
        barEl.setAttribute('aria-valuetext', `${model.usageText} (${model.pctText})`);
    }
    if (fillEl) {
        fillEl.dataset.tone = model.tone;
        fillEl.style.width = `${model.visualPct.toFixed(2)}%`;
    }
    return true;
}

export function formatCatEgressTelemetrySummary(
    profile: CatEgressProfile | null | undefined
): string[] {
    const items: string[] = [];
    const baseQuota = Number(profile?.quota_bytes);
    if (Number.isFinite(baseQuota) && baseQuota > 0) {
        const bonusQuota = Number(profile?.bonus_quota_bytes);
        const totalQuota =
            baseQuota + (Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0);
        const hasUsed =
            profile?.used_bytes !== null &&
            profile?.used_bytes !== undefined &&
            profile?.used_bytes !== '';
        const usedRaw = hasUsed ? Number(profile?.used_bytes) : NaN;
        if (Number.isFinite(usedRaw) && usedRaw >= 0) {
            const remaining = Math.max(0, totalQuota - usedRaw);
            items.push(`剩余 ${formatCatEgressGiB(remaining)} GiB`);
        } else {
            items.push(`额度 ${formatCatEgressGiB(totalQuota)} GiB`);
        }
    }
    const expiryRaw = String(profile?.expires_at || '').trim();
    if (expiryRaw) {
        const expDate = new Date(expiryRaw);
        if (!Number.isNaN(expDate.getTime())) {
            const diffDays = Math.ceil((expDate.getTime() - Date.now()) / 86_400_000);
            if (diffDays >= 0 && diffDays <= 3650) {
                items.push(`剩 ${diffDays} 天`);
            } else {
                const expiry = formatCatEgressExpiryDate(expiryRaw);
                if (expiry) items.push(`到期 ${expiry}`);
            }
        } else {
            const expiry = formatCatEgressExpiryDate(expiryRaw);
            if (expiry) items.push(`到期 ${expiry}`);
        }
    }
    return items;
}
