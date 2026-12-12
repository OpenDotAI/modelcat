// Pure helpers, constants, formatters, predicates, and stream parser for Connections.

import type { ModelChoice } from '../types';
import type {
  ApiError,
  CatAccountSummary,
  CatModelPriceTag,
  ConnectionScopeInfo,
  EgressMode,
  ExtendedConnectionItem,
  ExtendedConnectionModel,
  LocalClientGuide,
  NetworkPolicy,
  OfficialApiPreset,
  OfficialApiProvider,
  PickerGroup,
  PoolHealthInfo,
  ProtocolInfo,
  ProxyChipInfo,
  SourceFilter,
  TestStatusMeta,
  ToolbarActionMeta,
  TrialPayload,
  TrialTiming,
} from './types';

export const DEFAULT_CAT_GATEWAY_URL = 'https://token.opendot.pro';

export const CAT_SUMMARY_TTL_MS = 60_000;
export const CAT_SUMMARY_ERROR_BACKOFF_MS = 5_000;
export const CAT_AUTO_REFRESH_COOLDOWN_MS = 20_000;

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

export const EGRESS_MODE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  cat_relay: '经 CAT 平台按区域锁定加密出口，不依赖本机代理 / VPN',
  dedicated_proxy: '为当前账号绑定专属代理地址（如独立住宅 IP 或本地代理端口），绝不读取系统代理',
  inherit_workspace: '自动跟随「设置」中的全局代理或本机系统代理；未开启代理时自动直连（适合海外合规区或已开本机代理）',
  direct: '跳过全局工作区代理与系统代理，此账号始终直连上游接口（适合海外节点或无需代理的端点）',
};

export const TOOLBAR_ACTION_META: Readonly<Record<SourceFilter, ToolbarActionMeta>> = {
  all: { label: '添加来源', icon: 'plus', category: 'picker' },
  cat_platform: { label: '添加 CAT 平台', icon: 'plus', category: 'cat_platform' },
  subscription: { label: '添加订阅账号', icon: 'plus', category: 'picker:oauth' },
  api_key: { label: '添加 API Key', icon: 'plus', category: 'picker:api_key' },
  local: { label: '接入 Ollama', icon: 'plus', category: 'ollama' },
};

export const SOURCE_FILTER_LABELS: Readonly<Record<SourceFilter, string>> = {
  all: '全部来源',
  cat_platform: 'CAT 平台',
  subscription: '订阅账号',
  api_key: 'API Key',
  local: '本地模型',
};

export const OFFICIAL_API_PRESETS: Readonly<Record<OfficialApiProvider, OfficialApiPreset>> = {
  openai: {
    provider: 'openai',
    auth: 'key',
    protocol: 'responses',
    base: 'https://api.openai.com/v1',
    defaultLabel: 'OpenAI 官方 API',
    keyPlaceholder: 'sk-...',
    hint: 'OpenAI 官方 Responses 端点（https://api.openai.com/v1），接入后支持本机自用与映射到 CAT。',
  },
  anthropic: {
    provider: 'anthropic',
    auth: 'key',
    protocol: 'messages',
    base: 'https://api.anthropic.com/v1',
    defaultLabel: 'Anthropic 官方 API',
    keyPlaceholder: 'sk-ant-...',
    hint: 'Anthropic 官方 Messages 端点（https://api.anthropic.com/v1），接入后支持本机自用与映射到 CAT。',
  },
  gemini: {
    provider: 'gemini',
    auth: 'gemini_api_key',
    protocol: 'gemini_api_key',
    base: 'https://generativelanguage.googleapis.com',
    defaultLabel: 'Gemini 官方 API',
    keyPlaceholder: 'AIza...',
    hint: 'Google Gemini 官方端点（https://generativelanguage.googleapis.com），接入后支持本机自用与映射到 CAT。',
  },
};

export const OFFICIAL_API_DEFAULT_LABELS: ReadonlySet<string> = new Set(
  Object.values(OFFICIAL_API_PRESETS).map((p) => p.defaultLabel)
);

export function matchOfficialApiPreset(
  base: string | null | undefined,
  protocol?: string | null
): OfficialApiPreset | null {
  const normalized = String(base || '').trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized) {
    return protocol === 'gemini_api_key' ? OFFICIAL_API_PRESETS.gemini : null;
  }
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (
      host === 'generativelanguage.googleapis.com' &&
      (path === '' || path === '/v1' || path === '/v1beta')
    ) {
      return OFFICIAL_API_PRESETS.gemini;
    }
    if (host === 'api.openai.com' && (path === '' || path === '/v1')) {
      return OFFICIAL_API_PRESETS.openai;
    }
    if (host === 'api.anthropic.com' && (path === '' || path === '/v1')) {
      return OFFICIAL_API_PRESETS.anthropic;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

export const VALID_EGRESS_MODES: readonly EgressMode[] = [
  'cat_relay',
  'dedicated_proxy',
  'inherit_workspace',
  'direct',
];

export function isAntigravity(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'antigravity';
}

export function isGeminiKey(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'gemini_api_key';
}

export function isClaudeOauth(c: ExtendedConnectionItem | null | undefined): boolean {
  return Boolean(c?.source_kind === 'oauth_claude' || (c?.oauth && c?.protocol === 'messages'));
}

export function isCodexOauth(c: ExtendedConnectionItem | null | undefined): boolean {
  return Boolean(c?.oauth && c?.protocol !== 'antigravity' && !isClaudeOauth(c));
}

export function isLocalOllama(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'ollama';
}

export function isCatPlatform(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'cat_platform';
}

export function isSubscription(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isLocalOllama(c) && (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c));
}

export function isApiKey(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isSubscription(c) && !isLocalOllama(c);
}

export function sourceFilterForConnection(
  c: ExtendedConnectionItem | null | undefined
): Exclude<SourceFilter, 'all'> {
  if (isCatPlatform(c)) return 'cat_platform';
  if (isSubscription(c)) return 'subscription';
  if (isLocalOllama(c)) return 'local';
  return 'api_key';
}

function isValidScopeSegment(seg: string): boolean {
  return (
    Boolean(seg) &&
    seg.length <= 64 &&
    seg !== '.' &&
    seg !== '..' &&
    !seg.includes('..') &&
    /^[A-Za-z0-9._-]+$/.test(seg)
  );
}

function isValidCatScopeSlug(seg: string): boolean {
  return (
    isValidScopeSegment(seg) &&
    !['my', 'cat', 'pin', 'pool', 'connection', 'models', 'v1', 'v1beta', 'r'].includes(seg)
  );
}

export function isValidRouteScopePrefix(prefix: string): boolean {
  const clean = String(prefix || '').trim();
  if (clean === '/r/my' || clean === '/r/cat') return true;
  if (clean.startsWith('/r/pin/')) {
    const slug = clean.slice('/r/pin/'.length);
    return !slug.includes('/') && isValidScopeSegment(slug);
  }
  if (clean.startsWith('/r/cat/')) {
    const rest = clean.slice('/r/cat/'.length);
    if (rest.endsWith('/my')) {
      const slug = rest.slice(0, -3);
      return !slug.includes('/') && isValidCatScopeSlug(slug);
    }
    return !rest.includes('/') && isValidCatScopeSlug(rest);
  }
  return false;
}

function isValidBareModel(bare: string): boolean {
  const clean = String(bare || '').trim();
  return (
    Boolean(clean) &&
    clean !== '.' &&
    clean !== '..' &&
    !clean.startsWith('/') &&
    !clean.split('/').some((seg) => !seg || seg === '.' || seg === '..')
  );
}

function hasReservedScopedPrefix(value: string): boolean {
  return (
    value.startsWith('pin/') ||
    value.startsWith('my/') ||
    value.startsWith('cat/') ||
    value.startsWith('pool/') ||
    value.startsWith('connection/')
  );
}

function parseScopedRouteFromAlias(
  cliModel: string,
  protocol: string,
  catSource: string,
  rawName: string
): { scopePrefix: string; bareModel: string } | null {
  const value = String(cliModel || '').trim();
  if (!value) return null;
  if (value.startsWith('pin/')) {
    const rest = value.slice(4);
    const slash = rest.indexOf('/');
    if (slash > 0) {
      const slug = rest.slice(0, slash);
      const bare = rest.slice(slash + 1);
      if (isValidScopeSegment(slug) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
        return { scopePrefix: '/r/pin/' + slug, bareModel: bare };
      }
    }
    return null;
  }
  if (protocol === 'cat_platform' && catSource === 'self_free') {
    if (value.startsWith('my/')) {
      const bare = value.slice(3);
      if (isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
        return { scopePrefix: '/r/my', bareModel: bare };
      }
    } else if (value.startsWith('cat/')) {
      const rest = value.slice(4);
      const marker = rest.indexOf('/my/');
      if (marker > 0) {
        const slug = rest.slice(0, marker);
        const bare = rest.slice(marker + 4);
        if (isValidCatScopeSlug(slug) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
          return { scopePrefix: '/r/cat/' + slug + '/my', bareModel: bare };
        }
      }
    }
    return null;
  }
  if (protocol === 'cat_platform' && value.startsWith('cat/')) {
    const expectedBare = String(rawName || '').trim().replace(/^models\//, '');
    if (expectedBare && value === 'cat/' + expectedBare && isValidBareModel(expectedBare)) {
      return { scopePrefix: '/r/cat', bareModel: expectedBare };
    }
    if (expectedBare && value.endsWith('/' + expectedBare)) {
      const slug = value.slice(4, value.length - expectedBare.length - 1);
      if (!slug.includes('/') && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
        return { scopePrefix: '/r/cat/' + slug, bareModel: expectedBare };
      }
    }
    const rest = value.slice(4);
    if (isValidBareModel(rest) && !hasReservedScopedPrefix(rest)) {
      return { scopePrefix: '/r/cat', bareModel: rest };
    }
  }
  return null;
}

function stripModelRoutePrefixes(raw: string): string {
  let clean = String(raw || '').trim();
  if (clean.startsWith('connection/')) {
    const rest = clean.slice('connection/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0) clean = rest.slice(slash + 1);
  }
  if (clean.startsWith('pin/')) {
    const rest = clean.slice('pin/'.length);
    const slash = rest.indexOf('/');
    if (slash > 0) clean = rest.slice(slash + 1);
  }
  if (clean.startsWith('cat/')) {
    const rest = clean.slice('cat/'.length);
    const myMarker = rest.indexOf('/my/');
    if (myMarker > 0) {
      clean = rest.slice(myMarker + 4);
    } else {
      const slash = rest.indexOf('/');
      clean = slash > 0 ? rest.slice(slash + 1) : rest;
    }
  }
  clean = clean.replace(/^(?:my|pool|models)\//i, '');
  return clean.trim();
}

export function compareModelsByReleaseDate(
  aReleaseDate: string | undefined,
  bReleaseDate: string | undefined,
  aName: string,
  bName: string
): number {
  const ad = String(aReleaseDate || '').trim();
  const bd = String(bReleaseDate || '').trim();
  if (ad && bd && ad !== bd) return bd.localeCompare(ad);
  if (ad && !bd) return -1;
  if (!ad && bd) return 1;
  return aName.localeCompare(bName, undefined, { sensitivity: 'base' });
}

export function resolveLocalClientGuide(
  modelId: string,
  choice: ModelChoice | undefined,
  rawOrigin: string,
  scopedRoutePrefixes: boolean,
  fallbackClientId = ''
): LocalClientGuide {
  const cleanOrigin = String(rawOrigin || '').replace(/\/+$/, '');
  if (!modelId) {
    return {
      clientName: '对应模型的原生客户端',
      baseUrl: cleanOrigin + '/v1',
      modelId: '',
    };
  }

  const protocol = String(choice?.protocol || '').toLowerCase();
  const wire = String(choice?.wire || '').toLowerCase();
  const catSource = String(choice?.catSource || '').toLowerCase();

  let scopedOrigin = cleanOrigin;
  let clientModelId = String(choice?.cliModel || fallbackClientId || modelId).trim();

  if (scopedRoutePrefixes) {
    const serverScope = String(choice?.routeScope || '').trim();
    const serverBare = String(choice?.bareModel || '').trim();
    if (
      serverScope &&
      serverBare &&
      isValidRouteScopePrefix(serverScope) &&
      isValidBareModel(serverBare) &&
      !hasReservedScopedPrefix(serverBare)
    ) {
      scopedOrigin = cleanOrigin + serverScope;
      clientModelId = serverBare;
    } else {
      const parsed = parseScopedRouteFromAlias(
        choice?.cliModel || fallbackClientId || '',
        protocol,
        catSource,
        choice?.rawName || choice?.name || ''
      );
      if (parsed) {
        scopedOrigin = cleanOrigin + parsed.scopePrefix;
        clientModelId = parsed.bareModel;
      }
    }
  }

  if (protocol === 'ollama') {
    return {
      clientName: 'OpenAI 兼容接口',
      baseUrl: scopedOrigin + '/v1',
      modelId: clientModelId,
    };
  }

  const bareLower = stripModelRoutePrefixes(
    choice?.bareModel || choice?.rawName || choice?.name || clientModelId || modelId
  ).toLowerCase();
  const isCat = protocol === 'cat_platform';

  const isGeminiFamily =
    bareLower.startsWith('gemini') ||
    bareLower.includes('gemini') ||
    bareLower.startsWith('antigravity') ||
    bareLower.startsWith('agy');
  const isClaudeFamily = bareLower.startsWith('claude') || bareLower.includes('claude');
  const isOpenAiFamily =
    bareLower.startsWith('gpt') ||
    bareLower.startsWith('o1') ||
    bareLower.startsWith('o3') ||
    bareLower.startsWith('o4') ||
    bareLower.startsWith('codex') ||
    bareLower.startsWith('chatgpt');

  // 1. Model family FIRST, then cross-check protocol compatibility.
  if (isGeminiFamily) {
    if (protocol === 'chat_completions' || protocol === 'responses') {
      return {
        clientName: 'OpenAI 兼容接口',
        baseUrl: scopedOrigin + '/v1',
        modelId: clientModelId,
      };
    }
    return {
      clientName: 'Gemini CLI（Gemini 原生客户端）',
      baseUrl: scopedOrigin,
      modelId: clientModelId,
    };
  }

  if (isClaudeFamily) {
    if (protocol === 'antigravity' || protocol === 'gemini_api_key') {
      return {
        clientName: 'Gemini CLI（Gemini 原生客户端）',
        baseUrl: scopedOrigin,
        modelId: clientModelId,
      };
    }
    if (protocol === 'chat_completions' || protocol === 'responses') {
      return {
        clientName: 'OpenAI 兼容接口',
        baseUrl: scopedOrigin + '/v1',
        modelId: clientModelId,
      };
    }
    return {
      clientName: 'Claude Code（Anthropic 原生客户端）',
      baseUrl: scopedOrigin,
      modelId: clientModelId,
    };
  }

  if (isOpenAiFamily) {
    const supportsResponses =
      protocol === 'responses' ||
      (isCat && wire !== 'chat_completions' && wire !== 'messages' && wire !== 'gemini');
    return {
      clientName: supportsResponses ? 'Codex（OpenAI 原生客户端）' : 'OpenAI 兼容接口',
      baseUrl: scopedOrigin + '/v1',
      modelId: clientModelId,
    };
  }

  // 2. Fallback to protocol/wire for non-standard model names.
  if (protocol === 'antigravity' || protocol === 'gemini_api_key' || wire === 'gemini') {
    return {
      clientName: 'Gemini CLI（Gemini 原生客户端）',
      baseUrl: scopedOrigin,
      modelId: clientModelId,
    };
  }
  if (protocol === 'messages' || wire === 'messages') {
    return {
      clientName: 'Claude Code（Anthropic 原生客户端）',
      baseUrl: scopedOrigin,
      modelId: clientModelId,
    };
  }
  return {
    clientName: 'OpenAI 兼容接口',
    baseUrl: scopedOrigin + '/v1',
    modelId: clientModelId,
  };
}

export function isCatModelOnline(m: ExtendedConnectionModel | null | undefined): boolean {
  return m?.online !== false && m?.available !== false;
}

export function visibleConnectionModels(
  connection: ExtendedConnectionItem | null | undefined
): ExtendedConnectionModel[] {
  const all = Array.isArray(connection?.models) ? connection.models : [];
  return isCatPlatform(connection) ? all.filter(isCatModelOnline) : all;
}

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
    return { text: '自有免费', kind: 'self-free' };
  }
  const cur = model?.currency || 'USD';
  const inp = formatMicrosPrice(model?.ask_input_micros_per_m, cur);
  const out = formatMicrosPrice(model?.ask_output_micros_per_m, cur);
  if (inp && out) {
    return { text: 'CAT 付费', rate: inp + '/' + out + ' /M', kind: 'market-paid' };
  }
  return { text: 'CAT 付费', kind: 'market-paid' };
}

export function privateBridgeModelNames(
  connection: ExtendedConnectionItem | null | undefined
): string[] {
  if (!Array.isArray(connection?.models) || !connection.models.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const model of connection.models) {
    const raw = String(model?.name || model?.model || '').trim();
    const canonical = raw.replace(/^models\//, '');
    if (
      !canonical ||
      canonical.length > 128 ||
      canonical.startsWith('my/') ||
      canonical.includes('/') ||
      canonical.includes('|') ||
      /[\s\x00-\x1f\x7f]/.test(canonical)
    ) {
      continue;
    }
    const invoke = 'my/' + canonical;
    if (seen.has(invoke)) continue;
    seen.add(invoke);
    out.push(invoke);
  }
  return out;
}

export function displayModelName(
  connection: ExtendedConnectionItem | null | undefined,
  model: ExtendedConnectionModel | null | undefined
): string {
  if (isCatPlatform(connection) && model?.source === 'self_free') {
    return model.invoke_model || model.model || model.name || '';
  }
  return model?.name || model?.model || '';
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
  if (isAntigravity(connection)) return { badge: 'AGY OAuth', tone: 'antigravity', icon: 'shield' };
  if (isGeminiKey(connection)) return { badge: 'Gemini Key', tone: 'gemini', icon: 'key' };
  if (isClaudeOauth(connection)) return { badge: 'Claude OAuth', tone: 'claude', icon: 'sparkle' };
  if (isCodexOauth(connection)) return { badge: 'Codex OAuth', tone: 'oauth', icon: 'terminal' };
  if (connection.protocol === 'ollama') return { badge: 'Ollama', tone: 'local', icon: 'chip' };
  if (connection.protocol === 'messages') return { badge: 'Anthropic', tone: 'cloud', icon: 'cloud' };
  if (connection.protocol === 'responses') return { badge: 'Responses', tone: 'cloud', icon: 'cloud' };
  return { badge: 'OpenAI API', tone: 'cloud', icon: 'cloud' };
}

export function connectionScopeInfo(
  connection: ExtendedConnectionItem | null | undefined
): ConnectionScopeInfo {
  if (isCatPlatform(connection)) {
    return {
      label: 'CAT 云端',
      scope: 'local-only',
      title: '通过 CAT 平台调用云端模型，仅用于本机自用',
    };
  }
  let kind = String(connection?.source_kind || '');
  if (!kind) {
    if (isAntigravity(connection)) kind = 'oauth_antigravity';
    else if (isClaudeOauth(connection)) kind = 'oauth_claude';
    else if (isCodexOauth(connection)) kind = 'oauth_codex';
    else if (connection?.protocol === 'ollama') kind = 'ollama';
    else {
      const host = formatHost(connection?.base || '').toLowerCase();
      if (
        connection?.protocol === 'gemini_api_key' &&
        (!connection?.base || host === 'generativelanguage.googleapis.com')
      ) {
        kind = 'gemini_api';
      } else if (connection?.protocol === 'messages' && host === 'api.anthropic.com') {
        kind = 'anthropic_api';
      } else if (
        (connection?.protocol === 'responses' || connection?.protocol === 'chat_completions') &&
        host === 'api.openai.com'
      ) {
        kind = 'openai_api';
      } else {
        kind = 'custom_url';
      }
    }
  }
  if (kind === 'openai_api' || kind === 'anthropic_api' || kind === 'gemini_api') {
    return {
      label: '官方 API',
      scope: 'local-only',
      title: '官方 API Key 连接，支持本机调用与映射到 CAT 自用',
    };
  }
  return {
    label: '本机自用',
    scope: 'local-only',
    title:
      kind === 'oauth_codex' || kind === 'oauth_antigravity' || kind === 'oauth_claude'
        ? '个人订阅账号，支持本机调用、CAT 固定出口 IP 与映射到 CAT'
        : '本地模型或自定义兼容端点，支持本机调用与映射到 CAT',
  };
}

export function formatPlanLabel(plan: string | null | undefined): string {
  const raw = String(plan || '').trim();
  if (!raw) return '';
  const map: Readonly<Record<string, string>> = {
    free: 'Free',
    plus: 'Plus',
    pro: 'Pro',
    team: 'Team',
    enterprise: 'Enterprise',
    edu: 'Edu',
  };
  return map[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1);
}

export function formatCatRegion(region: string | null | undefined): string {
  const key = String(region || '').trim().toLowerCase();
  if (!key) return '';
  return CAT_REGION_LABELS[key] || key.toUpperCase();
}

export function proxyChipInfo(policy: NetworkPolicy | null | undefined): ProxyChipInfo {
  if (!policy || policy.mode === 'inherit_workspace') return { text: '跟随系统', strict: false };
  if (policy.mode === 'direct') return { text: '强制直连', strict: false };
  if (policy.mode === 'cat_relay') {
    const regionLabel = formatCatRegion(policy.region);
    const host = formatHost(policy.gateway_url);
    const strict = policy.strict_egress_lock !== false;
    const text = regionLabel
      ? 'CAT 托管 ' + regionLabel
      : host
        ? 'CAT 托管 ' + host
        : 'CAT 托管（默认区域）';
    return { text, strict };
  }
  if (policy.mode === 'dedicated_proxy') {
    const addr = policy.proxy_url || '未配置代理';
    const strict = policy.strict_egress_lock !== false;
    return { text: '自定义代理 ' + addr + (strict ? '（严格锁）' : ''), strict };
  }
  return { text: '跟随系统', strict: false };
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
    return { label: '冷却中 ' + rem + 's', state: 'pending', cooldownUntil: until };
  }
  return { label: '健康', state: 'ok', cooldownUntil: null };
}

export function testStatusMeta(status: string | undefined, ok: boolean): TestStatusMeta {
  const map: Readonly<Record<string, TestStatusMeta>> = {
    healthy: { label: '健康', state: 'ok' },
    proxy_misconfigured: { label: '代理配置无效', state: 'failed' },
    proxy_unreachable: { label: '代理不可达', state: 'failed' },
    auth_expired: { label: '需重新授权', state: 'failed' },
    rate_limited: { label: '触发限流', state: 'pending' },
    upstream_error: { label: '上游错误', state: 'failed' },
  };
  if (status && map[status]) return map[status];
  return { label: ok ? '健康' : status || '检测失败', state: ok ? 'ok' : 'failed' };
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

export function normalizeSource(next: string | null | undefined): SourceFilter {
  if (next === 'cat' || next === 'cat_platform') return 'cat_platform';
  if (next === 'codex' || next === 'agy' || next === 'subscription') return 'subscription';
  if (next === 'custom' || next === 'api_key') return 'api_key';
  if (next === 'local') return 'local';
  return 'all';
}

export function pickerGroupForCategory(category: string | undefined): PickerGroup {
  if (category === 'codex' || category === 'claude' || category === 'agy') return 'oauth';
  if (category === 'official_api' || category === 'custom') return 'api_key';
  return 'root';
}

export function isOfficialApiProvider(value: string | undefined): value is OfficialApiProvider {
  return value === 'openai' || value === 'anthropic' || value === 'gemini';
}

export function isEgressMode(value: string | undefined): value is EgressMode {
  return (
    value === 'cat_relay' ||
    value === 'dedicated_proxy' ||
    value === 'inherit_workspace' ||
    value === 'direct'
  );
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return String(error);
}

export function asApiError(error: unknown): ApiError {
  if (error instanceof Error) return error as ApiError;
  return new Error(getErrorMessage(error)) as ApiError;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand copy below.
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    return Boolean(document.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

export async function readTrialResponse(
  response: Response,
  output: HTMLElement,
  started: number,
  onFirstChunk: () => void,
  onChunk: () => void
): Promise<TrialTiming> {
  let first: number | undefined;
  let last: number | undefined;
  let tokens: number | undefined;
  let limited = false;
  let incomplete = false;
  let incompleteReason = '';
  let terminal = false;
  const limit = response.headers.get('x-modelcat-output-limit');

  function metadata(value: TrialPayload): void {
    tokens =
      value.usage?.output_tokens ??
      value.usage?.completion_tokens ??
      value.usageMetadata?.candidatesTokenCount ??
      tokens;
    const deltaStopReason =
      typeof value.delta === 'object' && value.delta !== null ? value.delta.stop_reason : undefined;
    limited ||=
      value.stop_reason === 'max_tokens' ||
      deltaStopReason === 'max_tokens' ||
      value.choices?.[0]?.finish_reason === 'length' ||
      value.incomplete_details?.reason === 'max_output_tokens' ||
      value.candidates?.[0]?.finishReason === 'MAX_TOKENS';
    if (value.incomplete_details?.reason) {
      incompleteReason = String(value.incomplete_details.reason);
    }
  }

  function append(text: string): void {
    if (!text) return;
    last = performance.now();
    if (first == null) {
      first = last;
      onFirstChunk();
      output.replaceChildren(document.createTextNode(''));
    }
    const textNode = output.firstChild;
    if (textNode instanceof Text) {
      textNode.appendData(text);
    } else {
      output.append(document.createTextNode(text));
    }
    onChunk();
  }

  function extractGeminiText(payload: TrialPayload | undefined): string {
    const parts = payload?.candidates?.[0]?.content?.parts;
    return Array.isArray(parts)
      ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';
  }

  function eventData(raw: string): void {
    if (raw === '[DONE]') {
      terminal = true;
      return;
    }
    const event = JSON.parse(raw) as TrialPayload;
    if (event.error || event.type === 'response.failed') {
      const rawErr = event.error?.message || event.response?.error?.message || '模型返回错误';
      const formatted = window.modelcatFormatApiError
        ? window.modelcatFormatApiError(rawErr)
        : rawErr;
      throw new Error(formatted);
    }
    const unwrapped = event.response || event;
    metadata(unwrapped);
    if (event.type === 'response.incomplete') {
      incomplete = true;
    }
    const choice = unwrapped.choices?.[0];
    const unwrappedDeltaText =
      typeof unwrapped.delta === 'object' && unwrapped.delta !== null ? unwrapped.delta.text : '';
    const outputTextDelta =
      event.type === 'response.output_text.delta' && typeof event.delta === 'string'
        ? event.delta
        : '';
    append(
      choice?.delta?.content ||
        unwrappedDeltaText ||
        outputTextDelta ||
        extractGeminiText(unwrapped)
    );
    terminal ||=
      Boolean(choice?.finish_reason) ||
      Boolean(unwrapped.candidates?.[0]?.finishReason) ||
      (typeof event.type === 'string' &&
        ['message_stop', 'response.completed', 'response.incomplete'].includes(event.type));
  }

  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    if (!response.body) {
      throw new Error('回复流不可用');
    }
    const stream = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let data: string[] = [];
    const line = (value: string): void => {
      if (value.startsWith('data:')) data.push(value.slice(5).trimStart());
      if (!value && data.length) {
        eventData(data.join('\n'));
        data = [];
      }
    };
    try {
      for (;;) {
        const { value, done } = await stream.read();
        pending += decoder.decode(value, { stream: !done });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const entry of lines) line(entry);
        if (done) break;
      }
      line(pending);
      line('');
      if (!terminal) throw new Error('回复流提前结束');
    } finally {
      await stream.cancel().catch(() => {});
      stream.releaseLock();
    }
  } else {
    const value = (await response.json()) as TrialPayload;
    const unwrapped = value.response || value;
    metadata(unwrapped);
    if (unwrapped.status === 'incomplete') incomplete = true;
    output.textContent =
      unwrapped.choices?.[0]?.message?.content ||
      unwrapped.content
        ?.filter((i) => i.type === 'text')
        .map((i) => i.text ?? '')
        .join('\n') ||
      unwrapped.output_text ||
      unwrapped.output
        ?.flatMap((i) => i.content || [])
        .filter((i) => i.type === 'output_text')
        .map((i) => i.text ?? '')
        .join('\n') ||
      extractGeminiText(unwrapped) ||
      JSON.stringify(value, null, 2);
  }

  return {
    total: performance.now() - started,
    first: first == null ? null : first - started,
    perToken:
      tokens !== undefined && tokens > 1 && last !== undefined && first !== undefined && last > first
        ? (last - first) / (tokens - 1)
        : null,
    tokens,
    limit,
    limited,
    incomplete,
    incompleteReason,
  };
}
