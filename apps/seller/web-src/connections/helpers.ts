// Pure helpers, constants, formatters, predicates, and stream parser for Connections.

import type { ModelChoice, NonChatModelFilters } from '../types';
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
  ProviderBrandInfo,
  ProxyChipInfo,
  QuotaChipInfo,
  QuotaChipTone,
  SourceFilter,
  TestStatusMeta,
  TierBadgeInfo,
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
  cat_relay: '使用所选区域的固定出口，无需本机代理。',
  dedicated_proxy: '为此来源单独设置代理地址，不使用系统代理。',
  inherit_workspace: '跟随「设置」中的默认代理；未设置时直接连接。',
  direct: '不使用任何代理，直接连接模型服务。',
};

export const TOOLBAR_ACTION_META: Readonly<Record<SourceFilter, ToolbarActionMeta>> = {
  all: { label: '添加来源', icon: 'plus', category: 'picker' },
  cat_platform: { label: '添加 CAT 平台', icon: 'plus', category: 'cat_platform' },
  subscription: { label: '添加订阅账号', icon: 'plus', category: 'picker:oauth' },
  api_key: { label: '添加 API Key', icon: 'plus', category: 'picker:api_key' },
  local: { label: '添加本地模型', icon: 'plus', category: 'ollama' },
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
    hint: 'OpenAI 官方 Responses 端点（https://api.openai.com/v1），可在本机调用或映射到 CAT。',
  },
  anthropic: {
    provider: 'anthropic',
    auth: 'key',
    protocol: 'messages',
    base: 'https://api.anthropic.com/v1',
    defaultLabel: 'Anthropic 官方 API',
    keyPlaceholder: 'sk-ant-...',
    hint: 'Anthropic 官方 Messages 端点（https://api.anthropic.com/v1），可在本机调用或映射到 CAT。',
  },
  gemini: {
    provider: 'gemini',
    auth: 'gemini_api_key',
    protocol: 'gemini_api_key',
    base: 'https://generativelanguage.googleapis.com',
    defaultLabel: 'Gemini 官方 API',
    keyPlaceholder: 'AIza...',
    hint: 'Google Gemini 官方端点（https://generativelanguage.googleapis.com），可在本机调用或映射到 CAT。',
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

export function isLoopbackBaseUrl(base: string | undefined | null): boolean {
  const raw = String(base || '').trim();
  if (!raw) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  return (
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '0.0.0.0'
  );
}

export function isLocalOllama(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'ollama';
}

export function isCatPlatform(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'cat_platform';
}

export function isLocalModelConnection(c: ExtendedConnectionItem | null | undefined): boolean {
  if (!c) return false;
  if (c.protocol === 'ollama') return true;
  if (isCatPlatform(c)) return false;
  if (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c)) return false;
  return isLoopbackBaseUrl(c.base);
}

export function isSubscription(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isLocalModelConnection(c) && (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c));
}

export function isApiKey(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isSubscription(c) && !isLocalModelConnection(c);
}

export function sourceFilterForConnection(
  c: ExtendedConnectionItem | null | undefined
): Exclude<SourceFilter, 'all'> {
  if (isCatPlatform(c)) return 'cat_platform';
  if (isSubscription(c)) return 'subscription';
  if (isLocalModelConnection(c)) return 'local';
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

export function stripModelRoutePrefixes(raw: string): string {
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

interface NormalizedNonChatModelFilters {
  readonly exact: readonly string[];
  readonly prefixes: readonly string[];
  readonly substrings: readonly string[];
  readonly suffixes: readonly string[];
}

// Minimal compact offline fallback used ONLY before CAT SSOT `non_chat_filters`
// has been synced from `/api/status` (CAT `/market/api/pricing` is the SSOT).
const OFFLINE_FALLBACK_FILTERS: NormalizedNonChatModelFilters = {
  exact: ['imagen', 'veo', 'sora'],
  prefixes: ['tab_', 'imagen-', 'veo-', 'sora-', 'lyria-', 'tts-', 'dall-e'],
  substrings: ['nano-banana', '-image-', '-tts', 'whisper', 'embedding', 'moderation'],
  suffixes: ['-image'],
};

const MAX_NON_CHAT_PATTERNS_PER_KIND = 256;
const MAX_NON_CHAT_PATTERN_LEN = 128;

function sanitizeNonChatPatternList(values: unknown): string[] {
  if (!Array.isArray(values)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim().toLowerCase();
    if (!clean || clean.length > MAX_NON_CHAT_PATTERN_LEN || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= MAX_NON_CHAT_PATTERNS_PER_KIND) break;
  }
  return out;
}

function normalizeNonChatFilters(
  filters: NonChatModelFilters | null | undefined
): NormalizedNonChatModelFilters | null {
  if (!filters || typeof filters !== 'object') return null;
  const normalized: NormalizedNonChatModelFilters = {
    exact: sanitizeNonChatPatternList(filters.exact),
    prefixes: sanitizeNonChatPatternList(filters.prefixes),
    substrings: sanitizeNonChatPatternList(filters.substrings),
    suffixes: sanitizeNonChatPatternList(filters.suffixes),
  };
  if (
    normalized.exact.length === 0 &&
    normalized.prefixes.length === 0 &&
    normalized.substrings.length === 0 &&
    normalized.suffixes.length === 0
  ) {
    return null;
  }
  return normalized;
}

let activeNonChatFilters: NormalizedNonChatModelFilters | null = null;
let cachedWindowRaw: NonChatModelFilters | null | undefined = undefined;
let cachedWindowNormalized: NormalizedNonChatModelFilters | null = null;

function readSharedWindowNonChatFilters(): NormalizedNonChatModelFilters | null | undefined {
  if (typeof window === 'undefined') return undefined;
  const raw = window.modelcatNonChatFilters;
  if (raw === undefined) return undefined;
  if (raw !== cachedWindowRaw) {
    cachedWindowRaw = raw;
    cachedWindowNormalized = normalizeNonChatFilters(raw);
  }
  return cachedWindowNormalized;
}

export function setActiveNonChatFilters(
  filters: NonChatModelFilters | null | undefined
): void {
  const normalized = normalizeNonChatFilters(filters);
  activeNonChatFilters = normalized;
  if (typeof window !== 'undefined') {
    const sharedValue: NonChatModelFilters | null = normalized
      ? {
          exact: [...normalized.exact],
          prefixes: [...normalized.prefixes],
          substrings: [...normalized.substrings],
          suffixes: [...normalized.suffixes],
        }
      : null;
    window.modelcatNonChatFilters = sharedValue;
    cachedWindowRaw = sharedValue;
    cachedWindowNormalized = normalized;
  }
}

function resolveEffectiveNonChatFilters(
  explicit?: NonChatModelFilters | null
): NormalizedNonChatModelFilters {
  if (explicit !== undefined) {
    return normalizeNonChatFilters(explicit) ?? OFFLINE_FALLBACK_FILTERS;
  }
  const shared = readSharedWindowNonChatFilters();
  if (shared !== undefined) {
    return shared ?? OFFLINE_FALLBACK_FILTERS;
  }
  return activeNonChatFilters ?? OFFLINE_FALLBACK_FILTERS;
}

export function isNonChatUtilityModel(
  rawModelId: string,
  filters?: NonChatModelFilters | null
): boolean {
  const lower = stripModelRoutePrefixes(rawModelId).toLowerCase();
  if (!lower) return false;
  const rules = resolveEffectiveNonChatFilters(filters);
  return (
    rules.exact.some((pattern) => lower === pattern) ||
    rules.prefixes.some((pattern) => lower.startsWith(pattern)) ||
    rules.substrings.some((pattern) => lower.includes(pattern)) ||
    rules.suffixes.some((pattern) => lower.endsWith(pattern))
  );
}

interface ModelRankInfo {
  family: 'gemini' | 'claude' | 'gpt' | 'openai_o' | 'other';
  version: number;
  genRank: number;
  tierRank: number;
  effortRank: number;
}

function parseVersionNumber(majorStr: string, minorStr?: string): number {
  const major = Number.parseInt(majorStr, 10);
  if (!Number.isFinite(major)) return 0;
  if (!minorStr) return major;
  const minor = Number.parseInt(minorStr, 10);
  if (!Number.isFinite(minor)) return major;
  return minorStr.length >= 2 ? major + minor / 100 : major + minor / 10;
}

function computeModelRankInfo(rawName: string): ModelRankInfo {
  const s = stripModelRoutePrefixes(rawName).toLowerCase();
  let family: ModelRankInfo['family'] = 'other';
  let version = 0;
  let genRank = 0;

  const geminiMatch = s.match(/(?:^|[-/])gemini-(\d+)(?:[.-](\d{1,2})(?![0-9]))?/);
  const claudeMatch = s.match(
    /(?:^|[-/])claude-(?:(?:opus|sonnet|haiku)-)?(\d+)(?:[.-](\d{1,2})(?![0-9]))?/
  );
  const gptMatch = s.match(/(?:^|[-/])gpt-(\d+)(?:[.-](\d{1,2})(?![0-9]))?/);
  const oMatch = s.match(/(?:^|[-/])o(\d+)(?:[.-](\d{1,2})(?![0-9]))?(?:-|$)/);

  if (claudeMatch) {
    family = 'claude';
    version = parseVersionNumber(claudeMatch[1], claudeMatch[2]);
    genRank =
      version >= 5
        ? 4.5 + (version - 5) * 0.2
        : version >= 4.5
          ? 3.8 + (version - 4.5) * 0.4
          : version >= 4
            ? 3.2
            : version >= 3.7
              ? 2.4
              : version >= 3.5
                ? 2.0
                : 1.2;
  } else if (geminiMatch) {
    family = 'gemini';
    version = parseVersionNumber(geminiMatch[1], geminiMatch[2]);
    genRank =
      version >= 4
        ? 4.5 + (version - 4) * 0.2
        : version >= 3.5
          ? 3.8
          : version >= 3
            ? 3.2 + (version - 3) * 0.5
            : version >= 2.5
              ? 2.2
              : version >= 2
                ? 1.5
                : 0.8;
  } else if (gptMatch) {
    family = 'gpt';
    version = parseVersionNumber(gptMatch[1], gptMatch[2]);
    genRank =
      version >= 6
        ? 4.5 + (version - 6) * 0.2
        : version >= 5.3
          ? 3.8 + (version - 5.3) * 0.3
          : version >= 5
            ? 3.2 + (version - 5) * 0.4
            : version >= 4.1
              ? 2.4
              : version >= 4
                ? 1.8
                : 1.0;
  } else if (oMatch) {
    family = 'openai_o';
    version = parseVersionNumber(oMatch[1], oMatch[2]);
    genRank = version >= 4 ? 3.5 : version >= 3 ? 2.8 : 1.8;
  }

  let tierRank = 20;
  if (/(?:^|[-_])(lite|nano)(?:$|[-_])/.test(s)) {
    tierRank = 2;
  } else if (/(?:^|[-_])(mini|haiku)(?:$|[-_])/.test(s)) {
    tierRank = 8;
  } else if (/(?:^|[-_])flash(?:$|[-_])/.test(s)) {
    tierRank = 10;
  } else if (/(?:^|[-_])(opus|ultra)(?:$|[-_])/.test(s)) {
    tierRank = 40;
  } else if (/(?:^|[-_])(neon|pro|sonnet|codex|astra|luna|max)(?:$|[-_])/.test(s)) {
    tierRank = 30;
  }

  let effortRank = 0;
  if (/(?:^|[-_])(xhigh|max)(?:$|[-_])/.test(s)) {
    effortRank = 5;
  } else if (/(?:^|[-_])(high|thinking)(?:$|[-_])/.test(s)) {
    effortRank = 4;
  } else if (/(?:^|[-_])medium(?:$|[-_])/.test(s)) {
    effortRank = 3;
  } else if (/(?:^|[-_])low(?:$|[-_])/.test(s)) {
    effortRank = 2;
  } else if (/(?:^|[-_])minimal(?:$|[-_])/.test(s)) {
    effortRank = 1;
  }

  return { family, version, genRank, tierRank, effortRank };
}

export function compareModelsByPriority(
  aName: string,
  aReleaseDate: string | undefined,
  bName: string,
  bReleaseDate: string | undefined
): number {
  const ad = String(aReleaseDate || '').trim();
  const bd = String(bReleaseDate || '').trim();
  const ra = computeModelRankInfo(aName);
  const rb = computeModelRankInfo(bName);

  if (ad && bd && ad !== bd) {
    return bd.localeCompare(ad);
  }
  if (Boolean(ad) !== Boolean(bd)) {
    const datedRank = ad ? ra : rb;
    const undatedRank = ad ? rb : ra;
    const undatedIsNewerFamilyVersion =
      datedRank.family !== 'other' &&
      undatedRank.family === datedRank.family &&
      undatedRank.version > datedRank.version;
    const undatedIsNewerGen = undatedRank.genRank > datedRank.genRank + 0.4;
    if (undatedIsNewerFamilyVersion || undatedIsNewerGen) {
      return ad ? 1 : -1;
    }
    return ad ? -1 : 1;
  }

  if (Math.abs(rb.genRank - ra.genRank) > 1e-6) {
    return rb.genRank - ra.genRank;
  }
  if (rb.tierRank !== ra.tierRank) {
    return rb.tierRank - ra.tierRank;
  }
  if (rb.effortRank !== ra.effortRank) {
    return rb.effortRank - ra.effortRank;
  }
  return aName.localeCompare(bName, undefined, { sensitivity: 'base' });
}

export function compareModelsByReleaseDate(
  aReleaseDate: string | undefined,
  bReleaseDate: string | undefined,
  aName: string,
  bName: string
): number {
  return compareModelsByPriority(aName, aReleaseDate, bName, bReleaseDate);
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

  // 1. Model family FIRST, then cross-check protocol/wire compatibility.
  if (isGeminiFamily) {
    if (
      protocol === 'chat_completions' ||
      protocol === 'responses' ||
      wire === 'chat_completions' ||
      wire === 'responses'
    ) {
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
    if (protocol === 'antigravity' || protocol === 'gemini_api_key' || wire === 'gemini') {
      return {
        clientName: 'Antigravity / Gemini 原生客户端',
        baseUrl: scopedOrigin,
        modelId: clientModelId,
      };
    }
    if (
      protocol === 'chat_completions' ||
      protocol === 'responses' ||
      wire === 'chat_completions' ||
      wire === 'responses'
    ) {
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
    if (protocol === 'antigravity' || protocol === 'gemini_api_key' || wire === 'gemini') {
      return {
        clientName: 'Antigravity / Gemini 原生客户端',
        baseUrl: scopedOrigin,
        modelId: clientModelId,
      };
    }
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

export function displayModelName(
  connection: ExtendedConnectionItem | null | undefined,
  model: ExtendedConnectionModel | null | undefined
): string {
  if (isCatPlatform(connection) && model?.source === 'self_free') {
    return model.invoke_model || model.model || model.name || '';
  }
  return model?.name || model?.model || '';
}

export function tokenizeModelQuery(raw: string | null | undefined): string[] {
  const trimmed = String(raw || '').trim().toLowerCase();
  return trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
}

export function matchesModelTokens(
  tokens: readonly string[],
  ...fields: Array<string | null | undefined>
): boolean {
  if (!tokens.length) return true;
  const haystack = fields.filter(Boolean).join(' ').toLowerCase();
  return tokens.every((token) => haystack.includes(token));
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
