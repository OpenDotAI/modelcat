// Quota summarization, countdowns, clocks, and badge/price/balance/health formatters.

import type {
  CatAccountSummary,
  CatModelPriceTag,
  ExtendedConnectionItem,
  ExtendedConnectionModel,
  NetworkPolicy,
  PoolHealthInfo,
  ProtocolInfo,
  ProviderBrandInfo,
  ProxyChipInfo,
  QuotaChipInfo,
  QuotaChipTone,
  TestStatusMeta,
  TierBadgeInfo,
} from './types';
import {
  isAntigravity,
  isCatPlatform,
  isClaudeOauth,
  isCodexOauth,
  isGeminiKey,
  isLocalModelConnection,
  matchOfficialApiPreset,
} from './helpers';

export const CAT_REGION_LABELS: Readonly<Record<string, string>> = {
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

export function safeHttpOrigin(raw: string | null | undefined, fallback: string): string {
  try {
    const parsed = new URL(String(raw || '').trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.origin;
    }
  } catch {
    // Ignore invalid URL and return fallback.
  }
  return fallback;
}

export function formatMicrosPrice(
  micros: number | null | undefined,
  currency = 'USD'
): string | null {
  if (typeof micros !== 'number' || !Number.isFinite(micros) || micros < 0) return null;
  const cur = String(currency || 'USD').trim().toUpperCase();
  const sym = cur === 'USD' ? '$' : cur === 'CNY' || cur === 'RMB' ? '¥' : '';
  const suffix = sym ? '' : ' ' + cur;
  const amount = micros / 1_000_000;
  if (amount === 0) return sym + '0' + suffix;
  const formatted =
    amount >= 1
      ? amount.toFixed(2).replace(/\.00$/, '')
      : amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
  return sym + formatted + suffix;
}

export function formatCatModelPriceTag(
  model: ExtendedConnectionModel | null | undefined
): CatModelPriceTag {
  if (model?.source === 'self_free') {
    return { text: '自用', kind: 'self-free' };
  }
  const cur = model?.currency || 'USD';
  const inp = formatMicrosPrice(model?.ask_input_micros_per_m, cur);
  const out = formatMicrosPrice(model?.ask_output_micros_per_m, cur);
  if (inp && out) {
    return { text: 'CAT 付费', rate: inp + '/' + out + ' /M', kind: 'market-paid' };
  }
  return { text: 'CAT 付费', kind: 'market-paid' };
}

export function formatCatWireLabel(wire: string | null | undefined): string {
  const map: Readonly<Record<string, string>> = {
    responses: 'Responses',
    chat_completions: 'Chat',
    messages: 'Messages',
    gemini: 'Gemini',
  };
  return map[String(wire || '').toLowerCase()] || wire || 'Chat';
}

export function normalizeProxyUrl(raw: string | null | undefined): string {
  const trimmed = String(raw || '').trim();
  if (trimmed.startsWith('socks5://')) return 'socks5h://' + trimmed.slice('socks5://'.length);
  return trimmed;
}

export function formatHost(base: string | null | undefined): string {
  if (!base) return '';
  try {
    return new URL(base).host;
  } catch {
    return base;
  }
}

export function duration(ms: number): string {
  return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
}

export function formatTimestamp(unixSecs: number | null | undefined): string {
  if (typeof unixSecs !== 'number' || !Number.isFinite(unixSecs) || unixSecs <= 0) return '—';
  return new Date(unixSecs * 1000).toLocaleString('zh-CN');
}

export function protocolInfo(connection: ExtendedConnectionItem): ProtocolInfo {
  if (isCatPlatform(connection)) return { badge: 'CAT 平台', tone: 'cat', icon: 'gateway' };
  if (isAntigravity(connection)) return { badge: 'Antigravity OAuth', tone: 'antigravity', icon: 'shield' };
  if (isGeminiKey(connection)) return { badge: 'Gemini API Key', tone: 'gemini', icon: 'key' };
  if (isClaudeOauth(connection)) return { badge: 'Claude OAuth', tone: 'claude', icon: 'sparkle' };
  if (isCodexOauth(connection)) return { badge: 'Codex OAuth', tone: 'oauth', icon: 'terminal' };
  if (connection.protocol === 'ollama') return { badge: 'Ollama', tone: 'local', icon: 'chip' };
  if (isLocalModelConnection(connection)) {
    if (connection.protocol === 'messages') return { badge: '本地 Anthropic', tone: 'local', icon: 'chip' };
    if (connection.protocol === 'responses') return { badge: '本地 Responses', tone: 'local', icon: 'chip' };
    return { badge: '本地 OpenAI', tone: 'local', icon: 'chip' };
  }
  if (connection.protocol === 'messages') return { badge: 'Anthropic', tone: 'cloud', icon: 'cloud' };
  if (connection.protocol === 'responses') return { badge: 'Responses', tone: 'cloud', icon: 'cloud' };
  return { badge: 'OpenAI API', tone: 'cloud', icon: 'cloud' };
}

export function resolveProviderBrand(connection: ExtendedConnectionItem): ProviderBrandInfo {
  if (isCatPlatform(connection)) {
    return { key: 'cat', glyph: 'providerCat', label: 'CAT 平台' };
  }
  if (isLocalModelConnection(connection)) {
    return { key: 'local', glyph: 'providerLocal', label: '本地模型' };
  }
  if (isAntigravity(connection) || isGeminiKey(connection)) {
    return { key: 'google', glyph: 'providerGoogle', label: 'Google' };
  }
  if (isClaudeOauth(connection)) {
    return { key: 'anthropic', glyph: 'providerAnthropic', label: 'Anthropic' };
  }
  if (isCodexOauth(connection)) {
    return { key: 'openai', glyph: 'providerOpenai', label: 'OpenAI' };
  }
  const official = matchOfficialApiPreset(connection.base, connection.protocol);
  if (official?.provider === 'openai') {
    return { key: 'openai', glyph: 'providerOpenai', label: 'OpenAI' };
  }
  if (official?.provider === 'anthropic') {
    return { key: 'anthropic', glyph: 'providerAnthropic', label: 'Anthropic' };
  }
  if (official?.provider === 'gemini') {
    return { key: 'google', glyph: 'providerGoogle', label: 'Google' };
  }
  return { key: 'custom', glyph: 'providerCustom', label: '自定义接口' };
}

export function formatResetCountdown(
  resetAtSecs: number | null | undefined,
  nowSecs = Math.floor(Date.now() / 1000)
): string {
  if (typeof resetAtSecs !== 'number' || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
    return '';
  }
  const diff = Math.round(resetAtSecs - nowSecs);
  if (diff < 60) return '1 分钟内';
  if (diff < 3600) {
    return Math.max(1, Math.round(diff / 60)) + ' 分钟';
  }
  if (diff < 86_400) {
    const hours = Math.floor(diff / 3600);
    const mins = Math.round((diff % 3600) / 60);
    if (mins >= 60) return hours + 1 + ' 小时';
    return mins > 0 ? hours + ' 小时 ' + mins + ' 分' : hours + ' 小时';
  }
  const days = Math.floor(diff / 86_400);
  const hours = Math.round((diff % 86_400) / 3600);
  if (hours >= 24) return days + 1 + ' 天';
  return hours > 0 ? days + ' 天 ' + hours + ' 小时' : days + ' 天';
}

export function formatCompactResetCountdown(
  resetAtSecs: number | null | undefined,
  nowSecs = Math.floor(Date.now() / 1000)
): string {
  if (typeof resetAtSecs !== 'number' || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
    return '';
  }
  const diff = resetAtSecs - nowSecs;
  if (diff < 60) return '即将重置';
  if (diff < 3600) {
    const mins = Math.ceil(diff / 60);
    return mins >= 60 ? '1h 后重置' : mins + 'm 后重置';
  }
  if (diff < 86_400) {
    const h = Math.floor(diff / 3600);
    const m = Math.floor((diff % 3600) / 60);
    return m > 0 ? h + 'h' + m + 'm 后重置' : h + 'h 后重置';
  }
  const d = Math.floor(diff / 86_400);
  const h = Math.floor((diff % 86_400) / 3600);
  return h > 0 ? d + 'd' + h + 'h 后重置' : d + 'd 后重置';
}

export function formatResetClock(
  resetAtSecs: number | null | undefined,
  nowSecs = Math.floor(Date.now() / 1000)
): string {
  if (typeof resetAtSecs !== 'number' || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
    return '';
  }
  const target = new Date(resetAtSecs * 1000);
  const now = new Date(nowSecs * 1000);
  const pad = (n: number): string => String(n).padStart(2, '0');
  const hhmm = pad(target.getHours()) + ':' + pad(target.getMinutes());
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return hhmm;
  return pad(target.getMonth() + 1) + '/' + pad(target.getDate()) + ' ' + hhmm;
}

function formatTooltipResetSuffix(resetLabel: string, resetClockLabel: string): string {
  if (!resetLabel) return '';
  return '，' + resetLabel + '后重置' + (resetClockLabel ? '（' + resetClockLabel + '）' : '');
}

function quotaTone(remainingPct: number): QuotaChipTone {
  if (remainingPct >= 40) return 'ok';
  if (remainingPct >= 15) return 'warn';
  return 'danger';
}

export function summarizeConnectionQuota(
  connection: ExtendedConnectionItem,
  nowSecs = Math.floor(Date.now() / 1000)
): QuotaChipInfo[] {
  const chips: QuotaChipInfo[] = [];

  if (isCodexOauth(connection) || isClaudeOauth(connection)) {
    const snap = connection.quota_snapshot;
    if (!snap) return chips;
    const observedAt =
      typeof snap.observed_at === 'number' && Number.isFinite(snap.observed_at)
        ? snap.observed_at
        : 0;

    const primaryReset =
      typeof snap.primary_reset_at === 'number' && Number.isFinite(snap.primary_reset_at)
        ? snap.primary_reset_at
        : null;
    const primaryExpired =
      (primaryReset !== null && primaryReset > 0 && primaryReset <= nowSecs) ||
      (primaryReset === null && observedAt > 0 && nowSecs - observedAt >= 5 * 3600);
    if (
      !primaryExpired &&
      typeof snap.primary_used_percent === 'number' &&
      Number.isFinite(snap.primary_used_percent)
    ) {
      const pct = Math.round(Math.max(0, Math.min(100, 100 - snap.primary_used_percent)));
      const resetLabel = formatResetCountdown(primaryReset, nowSecs);
      const compactResetLabel = formatCompactResetCountdown(primaryReset, nowSecs);
      const resetClockLabel = formatResetClock(primaryReset, nowSecs);
      chips.push({
        id: '5h',
        label: '5h',
        pct,
        valueText: '剩 ' + pct + '%',
        tone: quotaTone(pct),
        resetLabel,
        compactResetLabel,
        resetClockLabel,
        tooltip:
          '5 小时额度剩余 ' + pct + '%' + formatTooltipResetSuffix(resetLabel, resetClockLabel),
      });
    }

    const secondaryReset =
      typeof snap.secondary_reset_at === 'number' && Number.isFinite(snap.secondary_reset_at)
        ? snap.secondary_reset_at
        : null;
    const secondaryExpired =
      (secondaryReset !== null && secondaryReset > 0 && secondaryReset <= nowSecs) ||
      (secondaryReset === null && observedAt > 0 && nowSecs - observedAt >= 7 * 86_400);
    if (
      !secondaryExpired &&
      typeof snap.secondary_used_percent === 'number' &&
      Number.isFinite(snap.secondary_used_percent)
    ) {
      const pct = Math.round(Math.max(0, Math.min(100, 100 - snap.secondary_used_percent)));
      const resetLabel = formatResetCountdown(secondaryReset, nowSecs);
      const compactResetLabel = formatCompactResetCountdown(secondaryReset, nowSecs);
      const resetClockLabel = formatResetClock(secondaryReset, nowSecs);
      chips.push({
        id: '7d',
        label: '7d',
        pct,
        valueText: '剩 ' + pct + '%',
        tone: quotaTone(pct),
        resetLabel,
        compactResetLabel,
        resetClockLabel,
        tooltip:
          '7 天额度剩余 ' + pct + '%' + formatTooltipResetSuffix(resetLabel, resetClockLabel),
      });
    }
    return chips;
  }

  if (isAntigravity(connection)) {
    const fractions = connection.antigravity_meta?.remaining_fraction;
    const resets = connection.antigravity_meta?.model_resets;
    if (!fractions || typeof fractions !== 'object') return chips;

    interface GroupAgg {
      minFrac: number;
      minModels: string[];
      earliestReset: number | null;
      count: number;
    }
    const emptyAgg = (): GroupAgg => ({
      minFrac: 1,
      minModels: [],
      earliestReset: null,
      count: 0,
    });
    const claude = emptyAgg();
    const geminiMain = emptyAgg();
    const geminiFlash = emptyAgg();

    const record = (
      agg: GroupAgg,
      modelId: string,
      rawFrac: number,
      resetAt: number | undefined
    ): void => {
      let frac = Math.max(0, Math.min(1, rawFrac));
      let effectiveReset: number | null = null;
      if (typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > 0) {
        if (resetAt <= nowSecs) {
          frac = 1;
        } else {
          effectiveReset = resetAt;
        }
      }
      if (agg.count === 0 || frac < agg.minFrac - 1e-9) {
        agg.minFrac = frac;
        agg.minModels = [modelId];
      } else if (Math.abs(frac - agg.minFrac) <= 1e-9) {
        if (!agg.minModels.includes(modelId)) {
          agg.minModels.push(modelId);
        }
      }
      agg.count += 1;
      if (effectiveReset !== null) {
        agg.earliestReset =
          agg.earliestReset === null
            ? effectiveReset
            : Math.min(agg.earliestReset, effectiveReset);
      }
    };

    const mergeAgg = (a: GroupAgg, b: GroupAgg): GroupAgg => {
      let minFrac: number;
      let minModels: string[];
      if (a.minFrac < b.minFrac - 1e-9) {
        minFrac = a.minFrac;
        minModels = [...a.minModels];
      } else if (b.minFrac < a.minFrac - 1e-9) {
        minFrac = b.minFrac;
        minModels = [...b.minModels];
      } else {
        minFrac = Math.min(a.minFrac, b.minFrac);
        minModels = Array.from(new Set([...a.minModels, ...b.minModels]));
      }
      return {
        minFrac,
        minModels,
        earliestReset:
          a.earliestReset !== null && b.earliestReset !== null
            ? Math.min(a.earliestReset, b.earliestReset)
            : a.earliestReset ?? b.earliestReset,
        count: a.count + b.count,
      };
    };

    for (const [modelId, rawVal] of Object.entries(fractions)) {
      if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
      const lower = modelId.toLowerCase();
      const resetVal = resets?.[modelId];
      if (lower.includes('claude')) {
        record(claude, modelId, rawVal, resetVal);
      } else if (lower.includes('gemini') && lower.includes('flash')) {
        record(geminiFlash, modelId, rawVal, resetVal);
      } else if (lower.includes('gemini')) {
        record(geminiMain, modelId, rawVal, resetVal);
      }
    }

    const pushGroup = (id: string, label: string, agg: GroupAgg): void => {
      if (agg.count === 0) return;
      const pct = Math.round(Math.max(0, Math.min(100, agg.minFrac * 100)));
      const resetLabel = formatResetCountdown(agg.earliestReset, nowSecs);
      const compactResetLabel = formatCompactResetCountdown(agg.earliestReset, nowSecs);
      const resetClockLabel = formatResetClock(agg.earliestReset, nowSecs);
      const sortedModels = agg.minModels.slice().sort();
      let modelSummary = '';
      if (sortedModels.length === 1) {
        modelSummary = sortedModels[0];
      } else if (sortedModels.length === 2) {
        modelSummary = sortedModels[0] + '、' + sortedModels[1];
      } else if (sortedModels.length > 2) {
        modelSummary =
          sortedModels[0] +
          '、' +
          sortedModels[1] +
          ' 等 ' +
          sortedModels.length +
          ' 个模型';
      }
      const modelDetail = modelSummary
        ? pct < 100
          ? '（最低：' + modelSummary + '）'
          : '（' + modelSummary + '）'
        : '';
      chips.push({
        id,
        label,
        pct,
        valueText: '剩 ' + pct + '%',
        tone: quotaTone(pct),
        resetLabel,
        compactResetLabel,
        resetClockLabel,
        tooltip:
          label +
          ' 剩余 ' +
          pct +
          '%' +
          modelDetail +
          formatTooltipResetSuffix(resetLabel, resetClockLabel),
      });
    };

    pushGroup('claude', 'Claude', claude);

    if (geminiMain.count > 0 && geminiFlash.count > 0) {
      const mainPct = Math.round(Math.max(0, Math.min(100, geminiMain.minFrac * 100)));
      const flashPct = Math.round(Math.max(0, Math.min(100, geminiFlash.minFrac * 100)));
      const mainReset = formatResetCountdown(geminiMain.earliestReset, nowSecs);
      const flashReset = formatResetCountdown(geminiFlash.earliestReset, nowSecs);
      const mainCompact = formatCompactResetCountdown(geminiMain.earliestReset, nowSecs);
      const flashCompact = formatCompactResetCountdown(geminiFlash.earliestReset, nowSecs);
      if (mainPct === flashPct && mainReset === flashReset && mainCompact === flashCompact) {
        pushGroup('gemini', 'Gemini', mergeAgg(geminiMain, geminiFlash));
      } else {
        pushGroup('gemini', 'Gemini', geminiMain);
        pushGroup('gemini-flash', 'Gemini Flash', geminiFlash);
      }
    } else if (geminiMain.count > 0) {
      pushGroup('gemini', 'Gemini', geminiMain);
    } else if (geminiFlash.count > 0) {
      pushGroup('gemini-flash', 'Gemini Flash', geminiFlash);
    }

    return chips.slice(0, 3);
  }

  return chips;
}

export function formatPlanLabel(plan: string | null | undefined): string {
  const raw = String(plan || '').trim();
  if (!raw) return '';
  const map: Readonly<Record<string, string>> = {
    free: 'Free',
    plus: 'Plus',
    pro: 'Pro',
    max: 'Max',
    team: 'Team',
    enterprise: 'Enterprise',
    edu: 'Edu',
  };
  return map[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatAntigravityTier(tier: string | null | undefined): string {
  const raw = String(tier || '').trim();
  if (!raw) return '';
  const lower = raw.toLowerCase();
  if (
    lower === 'g1-ultra-tier' ||
    lower === 'ultra' ||
    (lower.includes('ultra') && lower.endsWith('-tier'))
  ) {
    return 'Google AI Ultra';
  }
  if (lower === 'g1-pro-tier' || lower === 'pro-tier' || lower === 'pro') {
    return 'Google AI Pro';
  }
  if (lower === 'free-tier' || lower === 'legacy-tier') {
    return 'Free';
  }
  if (lower === 'standard-tier') {
    return 'Standard';
  }
  if (lower === 'enterprise-tier') {
    return 'Enterprise';
  }
  return raw;
}

export function formatTierBadge(connection: ExtendedConnectionItem): TierBadgeInfo | null {
  if (isAntigravity(connection)) {
    const rawTier = connection.antigravity_meta?.tier || connection.plan;
    const formatted = formatAntigravityTier(rawTier);
    if (!formatted) return null;
    const title = '订阅层级：' + formatted;
    if (formatted === 'Google AI Ultra') return { text: 'Ultra', title, tone: 'ultra' };
    if (formatted === 'Google AI Pro') return { text: 'Pro', title, tone: 'pro' };
    if (formatted === 'Free') return { text: 'Free', title, tone: 'free' };
    if (formatted === 'Standard') return { text: 'Standard', title, tone: 'neutral' };
    if (formatted === 'Enterprise') return { text: 'Enterprise', title, tone: 'ultra' };
    return { text: formatted, title, tone: 'neutral' };
  }
  if (isCodexOauth(connection)) {
    const planLabel = formatPlanLabel(connection.plan);
    if (!planLabel) return null;
    const title = '订阅层级：' + planLabel;
    if (planLabel === 'Pro' || planLabel === 'Team' || planLabel === 'Enterprise') {
      return { text: planLabel, title, tone: 'ultra' };
    }
    if (planLabel === 'Plus' || planLabel === 'Edu') {
      return { text: planLabel, title, tone: 'pro' };
    }
    if (planLabel === 'Free') {
      return { text: 'Free', title, tone: 'free' };
    }
    return { text: planLabel, title, tone: 'neutral' };
  }
  if (isClaudeOauth(connection)) {
    const rawPlan = connection.claude_meta?.tier || connection.claude_meta?.plan || connection.plan;
    const planLabel = formatPlanLabel(rawPlan);
    if (!planLabel) return null;
    const title = '订阅层级：' + planLabel;
    if (planLabel === 'Max' || planLabel === 'Team' || planLabel === 'Enterprise') {
      return { text: planLabel, title, tone: 'ultra' };
    }
    if (planLabel === 'Pro') {
      return { text: 'Pro', title, tone: 'pro' };
    }
    if (planLabel === 'Free') {
      return { text: 'Free', title, tone: 'free' };
    }
    return { text: planLabel, title, tone: 'neutral' };
  }
  return null;
}

export function formatCatRegion(region: string | null | undefined): string {
  const key = String(region || '').trim().toLowerCase();
  if (!key) return '';
  return CAT_REGION_LABELS[key] || key.toUpperCase();
}

export function proxyChipInfo(policy: NetworkPolicy | null | undefined): ProxyChipInfo {
  if (!policy || policy.mode === 'inherit_workspace') return { text: '跟随系统', strict: false };
  if (policy.mode === 'direct') return { text: '直连', strict: false };
  if (policy.mode === 'cat_relay') {
    const regionLabel = formatCatRegion(policy.region);
    const host = formatHost(policy.gateway_url);
    const strict = policy.strict_egress_lock !== false;
    const text = regionLabel
      ? '固定出口 ' + regionLabel
      : host
        ? '固定出口 ' + host
        : '固定出口（默认区域）';
    return { text, strict };
  }
  if (policy.mode === 'dedicated_proxy') {
    const addr = policy.proxy_url || '未配置代理';
    const strict = policy.strict_egress_lock !== false;
    return { text: '自定义代理 ' + addr + (strict ? '（禁止直连）' : ''), strict };
  }
  return { text: '跟随系统', strict: false };
}

export function formatCompactCooldown(seconds: number): string {
  const clean = Math.max(1, Math.ceil(seconds));
  if (clean < 60) return clean + 's';
  if (clean < 600) {
    const m = Math.floor(clean / 60);
    const s = clean % 60;
    return s > 0 ? m + 'm' + s + 's' : m + 'm';
  }
  if (clean < 3600) {
    const m = Math.ceil(clean / 60);
    return m >= 60 ? '1h' : m + 'm';
  }
  if (clean < 86_400) {
    const totalMins = Math.ceil(clean / 60);
    if (totalMins >= 1440) return '1d';
    const h = Math.floor(totalMins / 60);
    const m = totalMins % 60;
    return m > 0 ? h + 'h' + m + 'm' : h + 'h';
  }
  const totalHours = Math.ceil(clean / 3600);
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return h > 0 ? d + 'd' + h + 'h' : d + 'd';
}

export function poolHealthInfo(connection: ExtendedConnectionItem): PoolHealthInfo {
  const ph = connection.pool_health;
  if (connection.enabled === false || ph?.status === 'disabled') {
    return { label: '已停用', state: 'disabled', cooldownUntil: null };
  }
  if (ph?.status === 'auth_failed' || ph?.auth_failed) {
    return { label: '需重新授权', state: 'failed', cooldownUntil: null };
  }
  if (
    ph?.status === 'cooldown' ||
    (typeof ph?.cooldown_until === 'number' && ph.cooldown_until > Math.floor(Date.now() / 1000))
  ) {
    const nowSec = Math.floor(Date.now() / 1000);
    const until = ph.cooldown_until || nowSec + Math.max(1, ph.retry_after_secs || 1);
    const rem = Math.max(1, until - nowSec);
    return { label: '稍后重试：' + formatCompactCooldown(rem), state: 'pending', cooldownUntil: until };
  }
  return { label: '正常', state: 'ok', cooldownUntil: null };
}

export function testStatusMeta(status: string | undefined, ok: boolean): TestStatusMeta {
  const map: Readonly<Record<string, TestStatusMeta>> = {
    healthy: { label: '正常', state: 'ok' },
    proxy_misconfigured: { label: '代理配置无效', state: 'failed' },
    proxy_unreachable: { label: '代理不可达', state: 'failed' },
    auth_expired: { label: '需重新授权', state: 'failed' },
    rate_limited: { label: '请求受限', state: 'pending' },
    upstream_error: { label: '模型服务异常', state: 'failed' },
  };
  if (status && map[status]) return map[status];
  return { label: ok ? '正常' : status || '测试失败', state: ok ? 'ok' : 'failed' };
}

export function formatCooldownRemaining(seconds: number): string {
  const clean = Math.max(1, Math.round(seconds));
  if (clean < 60) return '约 ' + clean + ' 秒后恢复';
  if (clean < 3600) return '约 ' + Math.max(1, Math.round(clean / 60)) + ' 分钟后恢复';
  const hours = clean / 3600;
  const rounded = hours >= 10 ? String(Math.round(hours)) : hours.toFixed(1).replace(/\.0$/, '');
  return '约 ' + rounded + ' 小时后恢复';
}

export function catConnectionSignature(conn: ExtendedConnectionItem | null | undefined): string {
  if (!conn) return '';
  return JSON.stringify({
    models: Array.isArray(conn.models) ? conn.models : [],
    base: conn.base || '',
    cat_key_mode: conn.cat_key_mode || '',
    cat_key_masked: conn.cat_key_masked || '',
    enabled: conn.enabled !== false,
  });
}

export function formatCatBalanceAmount(
  amount: number | string | null | undefined,
  currency: string | undefined,
  includeCodeForUsd = false
): string {
  const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
  const val = Number(amount);
  if (!Number.isFinite(val)) return '—';
  const rounded = Math.round(val * 100) / 100;
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  if (cur === 'USD' && !includeCodeForUsd) {
    return (
      (normalized < 0 ? '-$' : '$') +
      Math.abs(normalized).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
    );
  }
  return (
    normalized.toLocaleString('en-US', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) +
    ' ' +
    cur
  );
}

export function resolveEffectiveCatBalance(
  summary: CatAccountSummary | null | undefined
): number | null {
  const balanceUsd =
    typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
      ? summary.balance_usd
      : null;
  const remainingUsd =
    typeof summary?.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
      ? summary.remaining_usd
      : null;
  if (balanceUsd !== null && remainingUsd !== null) {
    return Math.min(balanceUsd, remainingUsd);
  }
  return balanceUsd !== null ? balanceUsd : remainingUsd;
}
