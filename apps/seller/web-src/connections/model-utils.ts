// Model route scope parsing, non-chat utility filtering, ranking, and local client guides.

import type { ModelChoice, NonChatModelFilters } from '../types';
import type {
  ExtendedConnectionItem,
  ExtendedConnectionModel,
  LocalClientGuide,
} from './types';
import { isCatPlatform } from './helpers';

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
