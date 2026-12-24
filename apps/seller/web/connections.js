// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // connections/model-utils.ts
  function isValidScopeSegment(seg) {
    return Boolean(seg) && seg.length <= 64 && seg !== "." && seg !== ".." && !seg.includes("..") && /^[A-Za-z0-9._-]+$/.test(seg);
  }
  function isValidCatScopeSlug(seg) {
    return isValidScopeSegment(seg) && !["my", "cat", "pin", "pool", "connection", "models", "v1", "v1beta", "r"].includes(seg);
  }
  function isValidRouteScopePrefix(prefix) {
    const clean = String(prefix || "").trim();
    if (clean === "/r/my" || clean === "/r/cat") return true;
    if (clean.startsWith("/r/pin/")) {
      const slug = clean.slice("/r/pin/".length);
      return !slug.includes("/") && isValidScopeSegment(slug);
    }
    if (clean.startsWith("/r/cat/")) {
      const rest = clean.slice("/r/cat/".length);
      if (rest.endsWith("/my")) {
        const slug = rest.slice(0, -3);
        return !slug.includes("/") && isValidCatScopeSlug(slug);
      }
      return !rest.includes("/") && isValidCatScopeSlug(rest);
    }
    return false;
  }
  function isValidBareModel(bare) {
    const clean = String(bare || "").trim();
    return Boolean(clean) && clean !== "." && clean !== ".." && !clean.startsWith("/") && !clean.split("/").some((seg) => !seg || seg === "." || seg === "..");
  }
  function hasReservedScopedPrefix(value) {
    return value.startsWith("pin/") || value.startsWith("my/") || value.startsWith("cat/") || value.startsWith("pool/") || value.startsWith("connection/");
  }
  function parseScopedRouteFromAlias(cliModel, protocol, catSource, rawName) {
    const value = String(cliModel || "").trim();
    if (!value) return null;
    if (value.startsWith("pin/")) {
      const rest = value.slice(4);
      const slash = rest.indexOf("/");
      if (slash > 0) {
        const slug = rest.slice(0, slash);
        const bare = rest.slice(slash + 1);
        if (isValidScopeSegment(slug) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
          return { scopePrefix: "/r/pin/" + slug, bareModel: bare };
        }
      }
      return null;
    }
    if (protocol === "cat_platform" && catSource === "self_free") {
      if (value.startsWith("my/")) {
        const bare = value.slice(3);
        if (isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
          return { scopePrefix: "/r/my", bareModel: bare };
        }
      } else if (value.startsWith("cat/")) {
        const rest = value.slice(4);
        const marker = rest.indexOf("/my/");
        if (marker > 0) {
          const slug = rest.slice(0, marker);
          const bare = rest.slice(marker + 4);
          if (isValidCatScopeSlug(slug) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
            return { scopePrefix: "/r/cat/" + slug + "/my", bareModel: bare };
          }
        }
      }
      return null;
    }
    if (protocol === "cat_platform" && value.startsWith("cat/")) {
      const expectedBare = String(rawName || "").trim().replace(/^models\//, "");
      if (expectedBare && value === "cat/" + expectedBare && isValidBareModel(expectedBare)) {
        return { scopePrefix: "/r/cat", bareModel: expectedBare };
      }
      if (expectedBare && value.endsWith("/" + expectedBare)) {
        const slug = value.slice(4, value.length - expectedBare.length - 1);
        if (!slug.includes("/") && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
          return { scopePrefix: "/r/cat/" + slug, bareModel: expectedBare };
        }
      }
      const rest = value.slice(4);
      if (isValidBareModel(rest) && !hasReservedScopedPrefix(rest)) {
        return { scopePrefix: "/r/cat", bareModel: rest };
      }
    }
    return null;
  }
  function stripModelRoutePrefixes(raw) {
    let clean = String(raw || "").trim();
    if (clean.startsWith("connection/")) {
      const rest = clean.slice("connection/".length);
      const slash = rest.indexOf("/");
      if (slash > 0) clean = rest.slice(slash + 1);
    }
    if (clean.startsWith("pin/")) {
      const rest = clean.slice("pin/".length);
      const slash = rest.indexOf("/");
      if (slash > 0) clean = rest.slice(slash + 1);
    }
    if (clean.startsWith("cat/")) {
      const rest = clean.slice("cat/".length);
      const myMarker = rest.indexOf("/my/");
      if (myMarker > 0) {
        clean = rest.slice(myMarker + 4);
      } else {
        const slash = rest.indexOf("/");
        clean = slash > 0 ? rest.slice(slash + 1) : rest;
      }
    }
    clean = clean.replace(/^(?:my|pool|models)\//i, "");
    return clean.trim();
  }
  var OFFLINE_FALLBACK_FILTERS = {
    exact: ["imagen", "veo", "sora"],
    prefixes: ["tab_", "imagen-", "veo-", "sora-", "lyria-", "tts-", "dall-e"],
    substrings: ["nano-banana", "-image-", "-tts", "whisper", "embedding", "moderation"],
    suffixes: ["-image"]
  };
  var MAX_NON_CHAT_PATTERNS_PER_KIND = 256;
  var MAX_NON_CHAT_PATTERN_LEN = 128;
  function sanitizeNonChatPatternList(values) {
    if (!Array.isArray(values)) return [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of values) {
      if (typeof raw !== "string") continue;
      const clean = raw.trim().toLowerCase();
      if (!clean || clean.length > MAX_NON_CHAT_PATTERN_LEN || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= MAX_NON_CHAT_PATTERNS_PER_KIND) break;
    }
    return out;
  }
  function normalizeNonChatFilters(filters) {
    if (!filters || typeof filters !== "object") return null;
    const normalized = {
      exact: sanitizeNonChatPatternList(filters.exact),
      prefixes: sanitizeNonChatPatternList(filters.prefixes),
      substrings: sanitizeNonChatPatternList(filters.substrings),
      suffixes: sanitizeNonChatPatternList(filters.suffixes)
    };
    if (normalized.exact.length === 0 && normalized.prefixes.length === 0 && normalized.substrings.length === 0 && normalized.suffixes.length === 0) {
      return null;
    }
    return normalized;
  }
  var activeNonChatFilters = null;
  var cachedWindowRaw = void 0;
  var cachedWindowNormalized = null;
  function readSharedWindowNonChatFilters() {
    if (typeof window === "undefined") return void 0;
    const raw = window.modelcatNonChatFilters;
    if (raw === void 0) return void 0;
    if (raw !== cachedWindowRaw) {
      cachedWindowRaw = raw;
      cachedWindowNormalized = normalizeNonChatFilters(raw);
    }
    return cachedWindowNormalized;
  }
  function setActiveNonChatFilters(filters) {
    const normalized = normalizeNonChatFilters(filters);
    activeNonChatFilters = normalized;
    if (typeof window !== "undefined") {
      const sharedValue = normalized ? {
        exact: [...normalized.exact],
        prefixes: [...normalized.prefixes],
        substrings: [...normalized.substrings],
        suffixes: [...normalized.suffixes]
      } : null;
      window.modelcatNonChatFilters = sharedValue;
      cachedWindowRaw = sharedValue;
      cachedWindowNormalized = normalized;
    }
  }
  function resolveEffectiveNonChatFilters(explicit) {
    if (explicit !== void 0) {
      return normalizeNonChatFilters(explicit) ?? OFFLINE_FALLBACK_FILTERS;
    }
    const shared = readSharedWindowNonChatFilters();
    if (shared !== void 0) {
      return shared ?? OFFLINE_FALLBACK_FILTERS;
    }
    return activeNonChatFilters ?? OFFLINE_FALLBACK_FILTERS;
  }
  function isNonChatUtilityModel(rawModelId, filters) {
    const lower = stripModelRoutePrefixes(rawModelId).toLowerCase();
    if (!lower) return false;
    const rules = resolveEffectiveNonChatFilters(filters);
    return rules.exact.some((pattern) => lower === pattern) || rules.prefixes.some((pattern) => lower.startsWith(pattern)) || rules.substrings.some((pattern) => lower.includes(pattern)) || rules.suffixes.some((pattern) => lower.endsWith(pattern));
  }
  function parseVersionNumber(majorStr, minorStr) {
    const major = Number.parseInt(majorStr, 10);
    if (!Number.isFinite(major)) return 0;
    if (!minorStr) return major;
    const minor = Number.parseInt(minorStr, 10);
    if (!Number.isFinite(minor)) return major;
    return minorStr.length >= 2 ? major + minor / 100 : major + minor / 10;
  }
  function computeModelRankInfo(rawName) {
    const s = stripModelRoutePrefixes(rawName).toLowerCase();
    let family = "other";
    let version = 0;
    let genRank = 0;
    const geminiMatch = s.match(/(?:^|[-/])gemini-(\d+)(?:[.-](\d{1,2})(?![0-9]))?/);
    const claudeMatch = s.match(
      /(?:^|[-/])claude-(?:(?:opus|sonnet|haiku)-)?(\d+)(?:[.-](\d{1,2})(?![0-9]))?/
    );
    const gptMatch = s.match(/(?:^|[-/])gpt-(\d+)(?:[.-](\d{1,2})(?![0-9]))?/);
    const oMatch = s.match(/(?:^|[-/])o(\d+)(?:[.-](\d{1,2})(?![0-9]))?(?:-|$)/);
    if (claudeMatch) {
      family = "claude";
      version = parseVersionNumber(claudeMatch[1], claudeMatch[2]);
      genRank = version >= 5 ? 4.5 + (version - 5) * 0.2 : version >= 4.5 ? 3.8 + (version - 4.5) * 0.4 : version >= 4 ? 3.2 : version >= 3.7 ? 2.4 : version >= 3.5 ? 2 : 1.2;
    } else if (geminiMatch) {
      family = "gemini";
      version = parseVersionNumber(geminiMatch[1], geminiMatch[2]);
      genRank = version >= 4 ? 4.5 + (version - 4) * 0.2 : version >= 3.5 ? 3.8 : version >= 3 ? 3.2 + (version - 3) * 0.5 : version >= 2.5 ? 2.2 : version >= 2 ? 1.5 : 0.8;
    } else if (gptMatch) {
      family = "gpt";
      version = parseVersionNumber(gptMatch[1], gptMatch[2]);
      genRank = version >= 6 ? 4.5 + (version - 6) * 0.2 : version >= 5.3 ? 3.8 + (version - 5.3) * 0.3 : version >= 5 ? 3.2 + (version - 5) * 0.4 : version >= 4.1 ? 2.4 : version >= 4 ? 1.8 : 1;
    } else if (oMatch) {
      family = "openai_o";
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
  function compareModelsByPriority(aName, aReleaseDate, bName, bReleaseDate) {
    const ad = String(aReleaseDate || "").trim();
    const bd = String(bReleaseDate || "").trim();
    const ra = computeModelRankInfo(aName);
    const rb = computeModelRankInfo(bName);
    if (ad && bd && ad !== bd) {
      return bd.localeCompare(ad);
    }
    if (Boolean(ad) !== Boolean(bd)) {
      const datedRank = ad ? ra : rb;
      const undatedRank = ad ? rb : ra;
      const undatedIsNewerFamilyVersion = datedRank.family !== "other" && undatedRank.family === datedRank.family && undatedRank.version > datedRank.version;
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
    return aName.localeCompare(bName, void 0, { sensitivity: "base" });
  }
  function compareModelsByReleaseDate(aReleaseDate, bReleaseDate, aName, bName) {
    return compareModelsByPriority(aName, aReleaseDate, bName, bReleaseDate);
  }
  function resolveLocalClientGuide(modelId, choice, rawOrigin, scopedRoutePrefixes, fallbackClientId = "") {
    const cleanOrigin = String(rawOrigin || "").replace(/\/+$/, "");
    if (!modelId) {
      return {
        clientName: "对应模型的原生客户端",
        baseUrl: cleanOrigin + "/v1",
        modelId: ""
      };
    }
    const protocol = String(choice?.protocol || "").toLowerCase();
    const wire = String(choice?.wire || "").toLowerCase();
    const catSource = String(choice?.catSource || "").toLowerCase();
    let scopedOrigin = cleanOrigin;
    let clientModelId = String(choice?.cliModel || fallbackClientId || modelId).trim();
    if (scopedRoutePrefixes) {
      const serverScope = String(choice?.routeScope || "").trim();
      const serverBare = String(choice?.bareModel || "").trim();
      if (serverScope && serverBare && isValidRouteScopePrefix(serverScope) && isValidBareModel(serverBare) && !hasReservedScopedPrefix(serverBare)) {
        scopedOrigin = cleanOrigin + serverScope;
        clientModelId = serverBare;
      } else {
        const parsed = parseScopedRouteFromAlias(
          choice?.cliModel || fallbackClientId || "",
          protocol,
          catSource,
          choice?.rawName || choice?.name || ""
        );
        if (parsed) {
          scopedOrigin = cleanOrigin + parsed.scopePrefix;
          clientModelId = parsed.bareModel;
        }
      }
    }
    if (protocol === "ollama") {
      return {
        clientName: "OpenAI 兼容接口",
        baseUrl: scopedOrigin + "/v1",
        modelId: clientModelId
      };
    }
    const bareLower = stripModelRoutePrefixes(
      choice?.bareModel || choice?.rawName || choice?.name || clientModelId || modelId
    ).toLowerCase();
    const isCat = protocol === "cat_platform";
    const isGeminiFamily = bareLower.startsWith("gemini") || bareLower.includes("gemini") || bareLower.startsWith("antigravity") || bareLower.startsWith("agy");
    const isClaudeFamily = bareLower.startsWith("claude") || bareLower.includes("claude");
    const isOpenAiFamily = bareLower.startsWith("gpt") || bareLower.startsWith("o1") || bareLower.startsWith("o3") || bareLower.startsWith("o4") || bareLower.startsWith("codex") || bareLower.startsWith("chatgpt");
    if (isGeminiFamily) {
      if (protocol === "chat_completions" || protocol === "responses" || wire === "chat_completions" || wire === "responses") {
        return {
          clientName: "OpenAI 兼容接口",
          baseUrl: scopedOrigin + "/v1",
          modelId: clientModelId
        };
      }
      return {
        clientName: "Gemini CLI（Gemini 原生客户端）",
        baseUrl: scopedOrigin,
        modelId: clientModelId
      };
    }
    if (isClaudeFamily) {
      if (protocol === "antigravity" || protocol === "gemini_api_key" || wire === "gemini") {
        return {
          clientName: "Antigravity / Gemini 原生客户端",
          baseUrl: scopedOrigin,
          modelId: clientModelId
        };
      }
      if (protocol === "chat_completions" || protocol === "responses" || wire === "chat_completions" || wire === "responses") {
        return {
          clientName: "OpenAI 兼容接口",
          baseUrl: scopedOrigin + "/v1",
          modelId: clientModelId
        };
      }
      return {
        clientName: "Claude Code（Anthropic 原生客户端）",
        baseUrl: scopedOrigin,
        modelId: clientModelId
      };
    }
    if (isOpenAiFamily) {
      if (protocol === "antigravity" || protocol === "gemini_api_key" || wire === "gemini") {
        return {
          clientName: "Antigravity / Gemini 原生客户端",
          baseUrl: scopedOrigin,
          modelId: clientModelId
        };
      }
      const supportsResponses = protocol === "responses" || isCat && wire !== "chat_completions" && wire !== "messages" && wire !== "gemini";
      return {
        clientName: supportsResponses ? "Codex（OpenAI 原生客户端）" : "OpenAI 兼容接口",
        baseUrl: scopedOrigin + "/v1",
        modelId: clientModelId
      };
    }
    if (protocol === "antigravity" || protocol === "gemini_api_key" || wire === "gemini") {
      return {
        clientName: "Gemini CLI（Gemini 原生客户端）",
        baseUrl: scopedOrigin,
        modelId: clientModelId
      };
    }
    if (protocol === "messages" || wire === "messages") {
      return {
        clientName: "Claude Code（Anthropic 原生客户端）",
        baseUrl: scopedOrigin,
        modelId: clientModelId
      };
    }
    return {
      clientName: "OpenAI 兼容接口",
      baseUrl: scopedOrigin + "/v1",
      modelId: clientModelId
    };
  }
  function isCatModelOnline(m) {
    return m?.online !== false && m?.available !== false;
  }
  function visibleConnectionModels(connection) {
    const all = Array.isArray(connection?.models) ? connection.models : [];
    return isCatPlatform(connection) ? all.filter(isCatModelOnline) : all;
  }
  function displayModelName(connection, model) {
    if (isCatPlatform(connection) && model?.source === "self_free") {
      return model.invoke_model || model.model || model.name || "";
    }
    return model?.name || model?.model || "";
  }
  function tokenizeModelQuery(raw) {
    const trimmed = String(raw || "").trim().toLowerCase();
    return trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  }
  function matchesModelTokens(tokens, ...fields) {
    if (!tokens.length) return true;
    const haystack = fields.filter(Boolean).join(" ").toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  }

  // connections/formatters.ts
  var CAT_REGION_LABELS = {
    kr: "韩国 (KR)",
    sg: "新加坡 (SG)",
    my: "马来西亚 (MY)",
    us: "美国 (US)",
    jp: "日本 (JP)",
    hk: "香港 (HK)",
    tw: "台湾 (TW)",
    eu: "欧洲 (EU)",
    de: "德国 (DE)",
    uk: "英国 (UK)",
    gb: "英国 (GB)",
    nl: "荷兰 (NL)",
    fr: "法国 (FR)",
    ca: "加拿大 (CA)",
    au: "澳大利亚 (AU)"
  };
  function safeHttpOrigin(raw, fallback) {
    try {
      const parsed = new URL(String(raw || "").trim());
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        return parsed.origin;
      }
    } catch {
    }
    return fallback;
  }
  function formatMicrosPrice(micros, currency = "USD") {
    if (typeof micros !== "number" || !Number.isFinite(micros) || micros < 0) return null;
    const cur = String(currency || "USD").trim().toUpperCase();
    const sym = cur === "USD" ? "$" : cur === "CNY" || cur === "RMB" ? "¥" : "";
    const suffix = sym ? "" : " " + cur;
    const amount = micros / 1e6;
    if (amount === 0) return sym + "0" + suffix;
    const formatted = amount >= 1 ? amount.toFixed(2).replace(/\.00$/, "") : amount.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    return sym + formatted + suffix;
  }
  function formatCatModelPriceTag(model) {
    if (model?.source === "self_free") {
      return { text: "自用", kind: "self-free" };
    }
    const cur = model?.currency || "USD";
    const inp = formatMicrosPrice(model?.ask_input_micros_per_m, cur);
    const out = formatMicrosPrice(model?.ask_output_micros_per_m, cur);
    if (inp && out) {
      return { text: "CAT 付费", rate: inp + "/" + out + " /M", kind: "market-paid" };
    }
    return { text: "CAT 付费", kind: "market-paid" };
  }
  function formatCatWireLabel(wire) {
    const map = {
      responses: "Responses",
      chat_completions: "Chat",
      messages: "Messages",
      gemini: "Gemini"
    };
    return map[String(wire || "").toLowerCase()] || wire || "Chat";
  }
  function normalizeProxyUrl(raw) {
    const trimmed = String(raw || "").trim();
    if (trimmed.startsWith("socks5://")) return "socks5h://" + trimmed.slice("socks5://".length);
    return trimmed;
  }
  function formatHost(base) {
    if (!base) return "";
    try {
      return new URL(base).host;
    } catch {
      return base;
    }
  }
  function duration(ms) {
    return ms < 1e3 ? Math.round(ms) + " ms" : (ms / 1e3).toFixed(1) + " s";
  }
  function formatTimestamp(unixSecs) {
    if (typeof unixSecs !== "number" || !Number.isFinite(unixSecs) || unixSecs <= 0) return "—";
    return new Date(unixSecs * 1e3).toLocaleString("zh-CN");
  }
  function protocolInfo(connection) {
    if (isCatPlatform(connection)) return { badge: "CAT 平台", tone: "cat", icon: "gateway" };
    if (isAntigravity(connection)) return { badge: "Antigravity OAuth", tone: "antigravity", icon: "shield" };
    if (isGeminiKey(connection)) return { badge: "Gemini API Key", tone: "gemini", icon: "key" };
    if (isClaudeOauth(connection)) return { badge: "Claude OAuth", tone: "claude", icon: "sparkle" };
    if (isCodexOauth(connection)) return { badge: "Codex OAuth", tone: "oauth", icon: "terminal" };
    if (connection.protocol === "ollama") return { badge: "Ollama", tone: "local", icon: "chip" };
    if (isLocalModelConnection(connection)) {
      if (connection.protocol === "messages") return { badge: "本地 Anthropic", tone: "local", icon: "chip" };
      if (connection.protocol === "responses") return { badge: "本地 Responses", tone: "local", icon: "chip" };
      return { badge: "本地 OpenAI", tone: "local", icon: "chip" };
    }
    if (connection.protocol === "messages") return { badge: "Anthropic", tone: "cloud", icon: "cloud" };
    if (connection.protocol === "responses") return { badge: "Responses", tone: "cloud", icon: "cloud" };
    return { badge: "OpenAI API", tone: "cloud", icon: "cloud" };
  }
  function resolveProviderBrand(connection) {
    if (isCatPlatform(connection)) {
      return { key: "cat", glyph: "providerCat", label: "CAT 平台" };
    }
    if (isLocalModelConnection(connection)) {
      return { key: "local", glyph: "providerLocal", label: "本地模型" };
    }
    if (isAntigravity(connection) || isGeminiKey(connection)) {
      return { key: "google", glyph: "providerGoogle", label: "Google" };
    }
    if (isClaudeOauth(connection)) {
      return { key: "anthropic", glyph: "providerAnthropic", label: "Anthropic" };
    }
    if (isCodexOauth(connection)) {
      return { key: "openai", glyph: "providerOpenai", label: "OpenAI" };
    }
    const official = matchOfficialApiPreset(connection.base, connection.protocol);
    if (official?.provider === "openai") {
      return { key: "openai", glyph: "providerOpenai", label: "OpenAI" };
    }
    if (official?.provider === "anthropic") {
      return { key: "anthropic", glyph: "providerAnthropic", label: "Anthropic" };
    }
    if (official?.provider === "gemini") {
      return { key: "google", glyph: "providerGoogle", label: "Google" };
    }
    return { key: "custom", glyph: "providerCustom", label: "自定义接口" };
  }
  function formatResetCountdown(resetAtSecs, nowSecs = Math.floor(Date.now() / 1e3)) {
    if (typeof resetAtSecs !== "number" || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
      return "";
    }
    const diff = Math.round(resetAtSecs - nowSecs);
    if (diff < 60) return "1 分钟内";
    if (diff < 3600) {
      return Math.max(1, Math.round(diff / 60)) + " 分钟";
    }
    if (diff < 86400) {
      const hours2 = Math.floor(diff / 3600);
      const mins = Math.round(diff % 3600 / 60);
      if (mins >= 60) return hours2 + 1 + " 小时";
      return mins > 0 ? hours2 + " 小时 " + mins + " 分" : hours2 + " 小时";
    }
    const days = Math.floor(diff / 86400);
    const hours = Math.round(diff % 86400 / 3600);
    if (hours >= 24) return days + 1 + " 天";
    return hours > 0 ? days + " 天 " + hours + " 小时" : days + " 天";
  }
  function formatCompactResetCountdown(resetAtSecs, nowSecs = Math.floor(Date.now() / 1e3)) {
    if (typeof resetAtSecs !== "number" || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
      return "";
    }
    const diff = resetAtSecs - nowSecs;
    if (diff < 60) return "即将重置";
    if (diff < 3600) {
      const mins = Math.ceil(diff / 60);
      return mins >= 60 ? "1h 后重置" : mins + "m 后重置";
    }
    if (diff < 86400) {
      const h2 = Math.floor(diff / 3600);
      const m = Math.floor(diff % 3600 / 60);
      return m > 0 ? h2 + "h" + m + "m 后重置" : h2 + "h 后重置";
    }
    const d = Math.floor(diff / 86400);
    const h = Math.floor(diff % 86400 / 3600);
    return h > 0 ? d + "d" + h + "h 后重置" : d + "d 后重置";
  }
  function formatResetClock(resetAtSecs, nowSecs = Math.floor(Date.now() / 1e3)) {
    if (typeof resetAtSecs !== "number" || !Number.isFinite(resetAtSecs) || resetAtSecs <= nowSecs) {
      return "";
    }
    const target = new Date(resetAtSecs * 1e3);
    const now = new Date(nowSecs * 1e3);
    const pad = (n) => String(n).padStart(2, "0");
    const hhmm = pad(target.getHours()) + ":" + pad(target.getMinutes());
    const sameDay = target.getFullYear() === now.getFullYear() && target.getMonth() === now.getMonth() && target.getDate() === now.getDate();
    if (sameDay) return hhmm;
    return pad(target.getMonth() + 1) + "/" + pad(target.getDate()) + " " + hhmm;
  }
  function formatTooltipResetSuffix(resetLabel, resetClockLabel) {
    if (!resetLabel) return "";
    return "，" + resetLabel + "后重置" + (resetClockLabel ? "（" + resetClockLabel + "）" : "");
  }
  function quotaTone(remainingPct) {
    if (remainingPct >= 40) return "ok";
    if (remainingPct >= 15) return "warn";
    return "danger";
  }
  function summarizeConnectionQuota(connection, nowSecs = Math.floor(Date.now() / 1e3)) {
    const chips = [];
    if (isCodexOauth(connection) || isClaudeOauth(connection)) {
      const snap = connection.quota_snapshot;
      if (!snap) return chips;
      const observedAt = typeof snap.observed_at === "number" && Number.isFinite(snap.observed_at) ? snap.observed_at : 0;
      const primaryReset = typeof snap.primary_reset_at === "number" && Number.isFinite(snap.primary_reset_at) ? snap.primary_reset_at : null;
      const primaryExpired = primaryReset !== null && primaryReset > 0 && primaryReset <= nowSecs || primaryReset === null && observedAt > 0 && nowSecs - observedAt >= 5 * 3600;
      if (!primaryExpired && typeof snap.primary_used_percent === "number" && Number.isFinite(snap.primary_used_percent)) {
        const pct = Math.round(Math.max(0, Math.min(100, 100 - snap.primary_used_percent)));
        const resetLabel = formatResetCountdown(primaryReset, nowSecs);
        const compactResetLabel = formatCompactResetCountdown(primaryReset, nowSecs);
        const resetClockLabel = formatResetClock(primaryReset, nowSecs);
        chips.push({
          id: "5h",
          label: "5h",
          pct,
          valueText: "剩 " + pct + "%",
          tone: quotaTone(pct),
          resetLabel,
          compactResetLabel,
          resetClockLabel,
          tooltip: "5 小时额度剩余 " + pct + "%" + formatTooltipResetSuffix(resetLabel, resetClockLabel)
        });
      }
      const secondaryReset = typeof snap.secondary_reset_at === "number" && Number.isFinite(snap.secondary_reset_at) ? snap.secondary_reset_at : null;
      const secondaryExpired = secondaryReset !== null && secondaryReset > 0 && secondaryReset <= nowSecs || secondaryReset === null && observedAt > 0 && nowSecs - observedAt >= 7 * 86400;
      if (!secondaryExpired && typeof snap.secondary_used_percent === "number" && Number.isFinite(snap.secondary_used_percent)) {
        const pct = Math.round(Math.max(0, Math.min(100, 100 - snap.secondary_used_percent)));
        const resetLabel = formatResetCountdown(secondaryReset, nowSecs);
        const compactResetLabel = formatCompactResetCountdown(secondaryReset, nowSecs);
        const resetClockLabel = formatResetClock(secondaryReset, nowSecs);
        chips.push({
          id: "7d",
          label: "7d",
          pct,
          valueText: "剩 " + pct + "%",
          tone: quotaTone(pct),
          resetLabel,
          compactResetLabel,
          resetClockLabel,
          tooltip: "7 天额度剩余 " + pct + "%" + formatTooltipResetSuffix(resetLabel, resetClockLabel)
        });
      }
      return chips;
    }
    if (isAntigravity(connection)) {
      const fractions = connection.antigravity_meta?.remaining_fraction;
      const resets = connection.antigravity_meta?.model_resets;
      if (!fractions || typeof fractions !== "object") return chips;
      const emptyAgg = () => ({
        minFrac: 1,
        minModels: [],
        earliestReset: null,
        count: 0
      });
      const claude = emptyAgg();
      const geminiMain = emptyAgg();
      const geminiFlash = emptyAgg();
      const record = (agg, modelId, rawFrac, resetAt) => {
        let frac = Math.max(0, Math.min(1, rawFrac));
        let effectiveReset = null;
        if (typeof resetAt === "number" && Number.isFinite(resetAt) && resetAt > 0) {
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
          agg.earliestReset = agg.earliestReset === null ? effectiveReset : Math.min(agg.earliestReset, effectiveReset);
        }
      };
      const mergeAgg = (a, b) => {
        let minFrac;
        let minModels;
        if (a.minFrac < b.minFrac - 1e-9) {
          minFrac = a.minFrac;
          minModels = [...a.minModels];
        } else if (b.minFrac < a.minFrac - 1e-9) {
          minFrac = b.minFrac;
          minModels = [...b.minModels];
        } else {
          minFrac = Math.min(a.minFrac, b.minFrac);
          minModels = Array.from(/* @__PURE__ */ new Set([...a.minModels, ...b.minModels]));
        }
        return {
          minFrac,
          minModels,
          earliestReset: a.earliestReset !== null && b.earliestReset !== null ? Math.min(a.earliestReset, b.earliestReset) : a.earliestReset ?? b.earliestReset,
          count: a.count + b.count
        };
      };
      for (const [modelId, rawVal] of Object.entries(fractions)) {
        if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) continue;
        const lower = modelId.toLowerCase();
        const resetVal = resets?.[modelId];
        if (lower.includes("claude")) {
          record(claude, modelId, rawVal, resetVal);
        } else if (lower.includes("gemini") && lower.includes("flash")) {
          record(geminiFlash, modelId, rawVal, resetVal);
        } else if (lower.includes("gemini")) {
          record(geminiMain, modelId, rawVal, resetVal);
        }
      }
      const pushGroup = (id, label, agg) => {
        if (agg.count === 0) return;
        const pct = Math.round(Math.max(0, Math.min(100, agg.minFrac * 100)));
        const resetLabel = formatResetCountdown(agg.earliestReset, nowSecs);
        const compactResetLabel = formatCompactResetCountdown(agg.earliestReset, nowSecs);
        const resetClockLabel = formatResetClock(agg.earliestReset, nowSecs);
        const sortedModels = agg.minModels.slice().sort();
        let modelSummary = "";
        if (sortedModels.length === 1) {
          modelSummary = sortedModels[0];
        } else if (sortedModels.length === 2) {
          modelSummary = sortedModels[0] + "、" + sortedModels[1];
        } else if (sortedModels.length > 2) {
          modelSummary = sortedModels[0] + "、" + sortedModels[1] + " 等 " + sortedModels.length + " 个模型";
        }
        const modelDetail = modelSummary ? pct < 100 ? "（最低：" + modelSummary + "）" : "（" + modelSummary + "）" : "";
        chips.push({
          id,
          label,
          pct,
          valueText: "剩 " + pct + "%",
          tone: quotaTone(pct),
          resetLabel,
          compactResetLabel,
          resetClockLabel,
          tooltip: label + " 剩余 " + pct + "%" + modelDetail + formatTooltipResetSuffix(resetLabel, resetClockLabel)
        });
      };
      pushGroup("claude", "Claude", claude);
      if (geminiMain.count > 0 && geminiFlash.count > 0) {
        const mainPct = Math.round(Math.max(0, Math.min(100, geminiMain.minFrac * 100)));
        const flashPct = Math.round(Math.max(0, Math.min(100, geminiFlash.minFrac * 100)));
        const mainReset = formatResetCountdown(geminiMain.earliestReset, nowSecs);
        const flashReset = formatResetCountdown(geminiFlash.earliestReset, nowSecs);
        const mainCompact = formatCompactResetCountdown(geminiMain.earliestReset, nowSecs);
        const flashCompact = formatCompactResetCountdown(geminiFlash.earliestReset, nowSecs);
        if (mainPct === flashPct && mainReset === flashReset && mainCompact === flashCompact) {
          pushGroup("gemini", "Gemini", mergeAgg(geminiMain, geminiFlash));
        } else {
          pushGroup("gemini", "Gemini", geminiMain);
          pushGroup("gemini-flash", "Gemini Flash", geminiFlash);
        }
      } else if (geminiMain.count > 0) {
        pushGroup("gemini", "Gemini", geminiMain);
      } else if (geminiFlash.count > 0) {
        pushGroup("gemini-flash", "Gemini Flash", geminiFlash);
      }
      return chips.slice(0, 3);
    }
    return chips;
  }
  function formatPlanLabel(plan) {
    const raw = String(plan || "").trim();
    if (!raw) return "";
    const map = {
      free: "Free",
      plus: "Plus",
      pro: "Pro",
      max: "Max",
      team: "Team",
      enterprise: "Enterprise",
      edu: "Edu"
    };
    return map[raw.toLowerCase()] || raw.charAt(0).toUpperCase() + raw.slice(1);
  }
  function formatAntigravityTier(tier) {
    const raw = String(tier || "").trim();
    if (!raw) return "";
    const lower = raw.toLowerCase();
    if (lower === "g1-ultra-tier" || lower === "ultra" || lower.includes("ultra") && lower.endsWith("-tier")) {
      return "Google AI Ultra";
    }
    if (lower === "g1-pro-tier" || lower === "pro-tier" || lower === "pro") {
      return "Google AI Pro";
    }
    if (lower === "free-tier" || lower === "legacy-tier") {
      return "Free";
    }
    if (lower === "standard-tier") {
      return "Standard";
    }
    if (lower === "enterprise-tier") {
      return "Enterprise";
    }
    return raw;
  }
  function formatTierBadge(connection) {
    if (isAntigravity(connection)) {
      const rawTier = connection.antigravity_meta?.tier || connection.plan;
      const formatted = formatAntigravityTier(rawTier);
      if (!formatted) return null;
      const title = "订阅层级：" + formatted;
      if (formatted === "Google AI Ultra") return { text: "Ultra", title, tone: "ultra" };
      if (formatted === "Google AI Pro") return { text: "Pro", title, tone: "pro" };
      if (formatted === "Free") return { text: "Free", title, tone: "free" };
      if (formatted === "Standard") return { text: "Standard", title, tone: "neutral" };
      if (formatted === "Enterprise") return { text: "Enterprise", title, tone: "ultra" };
      return { text: formatted, title, tone: "neutral" };
    }
    if (isCodexOauth(connection)) {
      const planLabel = formatPlanLabel(connection.plan);
      if (!planLabel) return null;
      const title = "订阅层级：" + planLabel;
      if (planLabel === "Pro" || planLabel === "Team" || planLabel === "Enterprise") {
        return { text: planLabel, title, tone: "ultra" };
      }
      if (planLabel === "Plus" || planLabel === "Edu") {
        return { text: planLabel, title, tone: "pro" };
      }
      if (planLabel === "Free") {
        return { text: "Free", title, tone: "free" };
      }
      return { text: planLabel, title, tone: "neutral" };
    }
    if (isClaudeOauth(connection)) {
      const rawPlan = connection.claude_meta?.tier || connection.claude_meta?.plan || connection.plan;
      const planLabel = formatPlanLabel(rawPlan);
      if (!planLabel) return null;
      const title = "订阅层级：" + planLabel;
      if (planLabel === "Max" || planLabel === "Team" || planLabel === "Enterprise") {
        return { text: planLabel, title, tone: "ultra" };
      }
      if (planLabel === "Pro") {
        return { text: "Pro", title, tone: "pro" };
      }
      if (planLabel === "Free") {
        return { text: "Free", title, tone: "free" };
      }
      return { text: planLabel, title, tone: "neutral" };
    }
    return null;
  }
  function formatCatRegion(region) {
    const key = String(region || "").trim().toLowerCase();
    if (!key) return "";
    return CAT_REGION_LABELS[key] || key.toUpperCase();
  }
  function proxyChipInfo(policy) {
    if (!policy || policy.mode === "inherit_workspace") return { text: "跟随系统", strict: false };
    if (policy.mode === "direct") return { text: "直连", strict: false };
    if (policy.mode === "cat_relay") {
      const regionLabel = formatCatRegion(policy.region);
      const host = formatHost(policy.gateway_url);
      const strict = policy.strict_egress_lock !== false;
      const text = regionLabel ? "固定出口 " + regionLabel : host ? "固定出口 " + host : "固定出口（默认区域）";
      return { text, strict };
    }
    if (policy.mode === "dedicated_proxy") {
      const addr = policy.proxy_url || "未配置代理";
      const strict = policy.strict_egress_lock !== false;
      return { text: "自定义代理 " + addr + (strict ? "（禁止直连）" : ""), strict };
    }
    return { text: "跟随系统", strict: false };
  }
  function formatCompactCooldown(seconds) {
    const clean = Math.max(1, Math.ceil(seconds));
    if (clean < 60) return clean + "s";
    if (clean < 600) {
      const m = Math.floor(clean / 60);
      const s = clean % 60;
      return s > 0 ? m + "m" + s + "s" : m + "m";
    }
    if (clean < 3600) {
      const m = Math.ceil(clean / 60);
      return m >= 60 ? "1h" : m + "m";
    }
    if (clean < 86400) {
      const totalMins = Math.ceil(clean / 60);
      if (totalMins >= 1440) return "1d";
      const h2 = Math.floor(totalMins / 60);
      const m = totalMins % 60;
      return m > 0 ? h2 + "h" + m + "m" : h2 + "h";
    }
    const totalHours = Math.ceil(clean / 3600);
    const d = Math.floor(totalHours / 24);
    const h = totalHours % 24;
    return h > 0 ? d + "d" + h + "h" : d + "d";
  }
  function poolHealthInfo(connection) {
    const ph = connection.pool_health;
    if (connection.enabled === false || ph?.status === "disabled") {
      return { label: "已停用", state: "disabled", cooldownUntil: null };
    }
    if (ph?.status === "auth_failed" || ph?.auth_failed) {
      return { label: "需重新授权", state: "failed", cooldownUntil: null };
    }
    if (ph?.status === "cooldown" || typeof ph?.cooldown_until === "number" && ph.cooldown_until > Math.floor(Date.now() / 1e3)) {
      const nowSec = Math.floor(Date.now() / 1e3);
      const until = ph.cooldown_until || nowSec + Math.max(1, ph.retry_after_secs || 1);
      const rem = Math.max(1, until - nowSec);
      return { label: "稍后重试：" + formatCompactCooldown(rem), state: "pending", cooldownUntil: until };
    }
    return { label: "正常", state: "ok", cooldownUntil: null };
  }
  function testStatusMeta(status, ok) {
    const map = {
      healthy: { label: "正常", state: "ok" },
      proxy_misconfigured: { label: "代理配置无效", state: "failed" },
      proxy_unreachable: { label: "代理不可达", state: "failed" },
      auth_expired: { label: "需重新授权", state: "failed" },
      rate_limited: { label: "请求受限", state: "pending" },
      upstream_error: { label: "模型服务异常", state: "failed" }
    };
    if (status && map[status]) return map[status];
    return { label: ok ? "正常" : status || "测试失败", state: ok ? "ok" : "failed" };
  }
  function formatCooldownRemaining(seconds) {
    const clean = Math.max(1, Math.round(seconds));
    if (clean < 60) return "约 " + clean + " 秒后恢复";
    if (clean < 3600) return "约 " + Math.max(1, Math.round(clean / 60)) + " 分钟后恢复";
    const hours = clean / 3600;
    const rounded = hours >= 10 ? String(Math.round(hours)) : hours.toFixed(1).replace(/\.0$/, "");
    return "约 " + rounded + " 小时后恢复";
  }
  function catConnectionSignature(conn) {
    if (!conn) return "";
    return JSON.stringify({
      models: Array.isArray(conn.models) ? conn.models : [],
      base: conn.base || "",
      cat_key_mode: conn.cat_key_mode || "",
      cat_key_masked: conn.cat_key_masked || "",
      enabled: conn.enabled !== false
    });
  }
  function formatCatBalanceAmount(amount, currency, includeCodeForUsd = false) {
    const cur = String(currency || "USD").trim().toUpperCase() || "USD";
    const val = Number(amount);
    if (!Number.isFinite(val)) return "—";
    const rounded = Math.round(val * 100) / 100;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    if (cur === "USD" && !includeCodeForUsd) {
      return (normalized < 0 ? "-$" : "$") + Math.abs(normalized).toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      });
    }
    return normalized.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }) + " " + cur;
  }
  function resolveEffectiveCatBalance(summary) {
    const balanceUsd = typeof summary?.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
    const remainingUsd = typeof summary?.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
    if (balanceUsd !== null && remainingUsd !== null) {
      return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
  }

  // connections/helpers.ts
  var DEFAULT_CAT_GATEWAY_URL = "https://token.opendot.pro";
  var CAT_SUMMARY_TTL_MS = 6e4;
  var CAT_SUMMARY_ERROR_BACKOFF_MS = 5e3;
  var CAT_AUTO_REFRESH_COOLDOWN_MS = 2e4;
  var CAT_RELAY_REGIONS_TTL_MS = 6e4;
  var OAUTH_POLL_MAX_MS = 10 * 60 * 1e3;
  var LOCAL_SAVE_POLL_MAX_MS = 10 * 60 * 1e3;
  var TRIAL_LAST_MODEL_KEY = "modelcat.trial.lastModel";
  var CLIENT_CONNECT_LAST_MODEL_PREFIX = "modelcat.clientConnect.lastModel.";
  var EGRESS_MODE_DESCRIPTIONS = {
    cat_relay: "使用所选区域的固定出口，无需本机代理。",
    dedicated_proxy: "为此来源单独设置代理地址，不使用系统代理。",
    inherit_workspace: "跟随「设置」中的默认代理；未设置时直接连接。",
    direct: "不使用任何代理，直接连接模型服务。"
  };
  var TOOLBAR_ACTION_META = {
    all: { label: "添加来源", icon: "plus", category: "picker" },
    cat_platform: { label: "添加 CAT 平台", icon: "plus", category: "cat_platform" },
    subscription: { label: "添加订阅账号", icon: "plus", category: "picker:oauth" },
    api_key: { label: "添加 API Key", icon: "plus", category: "picker:api_key" },
    local: { label: "添加本地模型", icon: "plus", category: "ollama" }
  };
  var SOURCE_FILTER_LABELS = {
    all: "全部来源",
    cat_platform: "CAT 平台",
    subscription: "订阅账号",
    api_key: "API Key",
    local: "本地模型"
  };
  var OFFICIAL_API_PRESETS = {
    openai: {
      provider: "openai",
      auth: "key",
      protocol: "responses",
      base: "https://api.openai.com/v1",
      defaultLabel: "OpenAI 官方 API",
      keyPlaceholder: "sk-...",
      hint: "OpenAI 官方 Responses 端点（https://api.openai.com/v1），可在本机调用或映射到 CAT。"
    },
    anthropic: {
      provider: "anthropic",
      auth: "key",
      protocol: "messages",
      base: "https://api.anthropic.com/v1",
      defaultLabel: "Anthropic 官方 API",
      keyPlaceholder: "sk-ant-...",
      hint: "Anthropic 官方 Messages 端点（https://api.anthropic.com/v1），可在本机调用或映射到 CAT。"
    },
    gemini: {
      provider: "gemini",
      auth: "gemini_api_key",
      protocol: "gemini_api_key",
      base: "https://generativelanguage.googleapis.com",
      defaultLabel: "Gemini 官方 API",
      keyPlaceholder: "AIza...",
      hint: "Google Gemini 官方端点（https://generativelanguage.googleapis.com），可在本机调用或映射到 CAT。"
    }
  };
  var OFFICIAL_API_DEFAULT_LABELS = new Set(
    Object.values(OFFICIAL_API_PRESETS).map((p) => p.defaultLabel)
  );
  function matchOfficialApiPreset(base, protocol) {
    const normalized = String(base || "").trim().replace(/\/+$/, "").toLowerCase();
    if (!normalized) {
      return protocol === "gemini_api_key" ? OFFICIAL_API_PRESETS.gemini : null;
    }
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      const path = parsed.pathname.replace(/\/+$/, "").toLowerCase();
      if (host === "generativelanguage.googleapis.com" && (path === "" || path === "/v1" || path === "/v1beta")) {
        return OFFICIAL_API_PRESETS.gemini;
      }
      if (host === "api.openai.com" && (path === "" || path === "/v1")) {
        return OFFICIAL_API_PRESETS.openai;
      }
      if (host === "api.anthropic.com" && (path === "" || path === "/v1")) {
        return OFFICIAL_API_PRESETS.anthropic;
      }
    } catch {
    }
    return null;
  }
  function isAntigravity(c) {
    return c?.protocol === "antigravity";
  }
  function isGeminiKey(c) {
    return c?.protocol === "gemini_api_key";
  }
  function isClaudeOauth(c) {
    return Boolean(c?.source_kind === "oauth_claude" || c?.oauth && c?.protocol === "messages");
  }
  function isCodexOauth(c) {
    return Boolean(c?.oauth && c?.protocol !== "antigravity" && !isClaudeOauth(c));
  }
  function isLoopbackBaseUrl(base) {
    const raw = String(base || "").trim();
    if (!raw) return false;
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      return false;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host.endsWith(".localhost") || host === "::1";
  }
  function isCatPlatform(c) {
    return c?.protocol === "cat_platform";
  }
  function isLocalModelConnection(c) {
    if (!c) return false;
    if (c.protocol === "ollama") return true;
    if (isCatPlatform(c)) return false;
    if (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c)) return false;
    if (c.has_key) return false;
    return isLoopbackBaseUrl(c.base);
  }
  function isSubscription(c) {
    return !isCatPlatform(c) && !isLocalModelConnection(c) && (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c));
  }
  function isApiKey(c) {
    return !isCatPlatform(c) && !isSubscription(c) && !isLocalModelConnection(c);
  }
  function sourceFilterForConnection(c) {
    if (isCatPlatform(c)) return "cat_platform";
    if (isSubscription(c)) return "subscription";
    if (isLocalModelConnection(c)) return "local";
    return "api_key";
  }
  function normalizeSource(next) {
    if (next === "cat" || next === "cat_platform") return "cat_platform";
    if (next === "codex" || next === "agy" || next === "subscription") return "subscription";
    if (next === "custom" || next === "api_key") return "api_key";
    if (next === "local") return "local";
    return "all";
  }
  function pickerGroupForCategory(category) {
    if (category === "codex" || category === "claude" || category === "agy") return "oauth";
    if (category === "official_api" || category === "custom") return "api_key";
    return "root";
  }
  function isOfficialApiProvider(value) {
    return value === "openai" || value === "anthropic" || value === "gemini";
  }
  function isEgressMode(value) {
    return value === "cat_relay" || value === "dedicated_proxy" || value === "inherit_workspace" || value === "direct";
  }
  function getErrorMessage(error) {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null && "message" in error) {
      const msg = error.message;
      if (typeof msg === "string") return msg;
    }
    return String(error);
  }
  function asApiError(error) {
    if (error instanceof Error) return error;
    return new Error(getErrorMessage(error));
  }
  function isAbortError(error) {
    return error instanceof Error && error.name === "AbortError";
  }
  function byId(id) {
    return document.getElementById(id);
  }
  function requireById(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Missing required element #${id}`);
    return el;
  }
  function requireQuery(root, selector) {
    const el = root.querySelector(selector);
    if (!el) throw new Error(`Missing required element matching ${selector}`);
    return el;
  }
  function requireValue(value, label) {
    if (value === null) throw new Error(`Missing required ${label}`);
    return value;
  }
  function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function button(text, handler, icon) {
    const control = node("button", text);
    control.type = "button";
    if (icon) window.modelcatVisuals?.setIcon(control, icon);
    control.addEventListener("click", handler);
    return control;
  }
  function readStorageItem(key) {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }
  function writeStorageItem(key, value) {
    if (!value) return;
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  async function copyTextWithFallback(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
      }
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    try {
      ta.focus();
      ta.select();
      return Boolean(document.execCommand?.("copy"));
    } catch {
      return false;
    } finally {
      ta.remove();
    }
  }
  async function readTrialResponse(response, output, started, onFirstChunk, onChunk) {
    let first;
    let last;
    let tokens;
    let limited = false;
    let incomplete = false;
    let incompleteReason = "";
    let terminal = false;
    const limit = response.headers.get("x-modelcat-output-limit");
    function metadata(value) {
      tokens = value.usage?.output_tokens ?? value.usage?.completion_tokens ?? value.usageMetadata?.candidatesTokenCount ?? tokens;
      const deltaStopReason = typeof value.delta === "object" && value.delta !== null ? value.delta.stop_reason : void 0;
      limited ||= value.stop_reason === "max_tokens" || deltaStopReason === "max_tokens" || value.choices?.[0]?.finish_reason === "length" || value.incomplete_details?.reason === "max_output_tokens" || value.candidates?.[0]?.finishReason === "MAX_TOKENS";
      if (value.incomplete_details?.reason) {
        incompleteReason = String(value.incomplete_details.reason);
      }
    }
    function append(text) {
      if (!text) return;
      last = performance.now();
      if (first == null) {
        first = last;
        onFirstChunk();
        output.replaceChildren(document.createTextNode(""));
      }
      const textNode = output.firstChild;
      if (textNode instanceof Text) {
        textNode.appendData(text);
      } else {
        output.append(document.createTextNode(text));
      }
      onChunk();
    }
    function extractGeminiText(payload) {
      const parts = payload?.candidates?.[0]?.content?.parts;
      return Array.isArray(parts) ? parts.map((p) => typeof p?.text === "string" ? p.text : "").join("") : "";
    }
    function eventData(raw) {
      if (raw === "[DONE]") {
        terminal = true;
        return;
      }
      const event = JSON.parse(raw);
      if (event.error || event.type === "response.failed") {
        const rawErr = event.error?.message || event.response?.error?.message || "模型返回错误";
        const formatted = window.modelcatFormatApiError ? window.modelcatFormatApiError(rawErr) : rawErr;
        throw new Error(formatted);
      }
      const unwrapped = event.response || event;
      metadata(unwrapped);
      if (event.type === "response.incomplete") {
        incomplete = true;
      }
      const choice = unwrapped.choices?.[0];
      const unwrappedDeltaText = typeof unwrapped.delta === "object" && unwrapped.delta !== null ? unwrapped.delta.text : "";
      const outputTextDelta = event.type === "response.output_text.delta" && typeof event.delta === "string" ? event.delta : "";
      append(
        choice?.delta?.content || unwrappedDeltaText || outputTextDelta || extractGeminiText(unwrapped)
      );
      terminal ||= Boolean(choice?.finish_reason) || Boolean(unwrapped.candidates?.[0]?.finishReason) || typeof event.type === "string" && ["message_stop", "response.completed", "response.incomplete"].includes(event.type);
    }
    if (response.headers.get("content-type")?.includes("text/event-stream")) {
      if (!response.body) {
        throw new Error("回复流不可用");
      }
      const stream = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      let data = [];
      const line = (value) => {
        if (value.startsWith("data:")) data.push(value.slice(5).trimStart());
        if (!value && data.length) {
          eventData(data.join("\n"));
          data = [];
        }
      };
      try {
        for (; ; ) {
          const { value, done } = await stream.read();
          pending += decoder.decode(value, { stream: !done });
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() ?? "";
          for (const entry of lines) line(entry);
          if (done) break;
        }
        line(pending);
        line("");
        if (!terminal) throw new Error("回复流提前结束");
      } finally {
        await stream.cancel().catch(() => {
        });
        stream.releaseLock();
      }
    } else {
      const value = await response.json();
      const unwrapped = value.response || value;
      metadata(unwrapped);
      if (unwrapped.status === "incomplete") incomplete = true;
      output.textContent = unwrapped.choices?.[0]?.message?.content || unwrapped.content?.filter((i) => i.type === "text").map((i) => i.text ?? "").join("\n") || unwrapped.output_text || unwrapped.output?.flatMap((i) => i.content || []).filter((i) => i.type === "output_text").map((i) => i.text ?? "").join("\n") || extractGeminiText(unwrapped) || JSON.stringify(value, null, 2);
    }
    return {
      total: performance.now() - started,
      first: first == null ? null : first - started,
      perToken: tokens !== void 0 && tokens > 1 && last !== void 0 && first !== void 0 && last > first ? (last - first) / (tokens - 1) : null,
      tokens,
      limit,
      limited,
      incomplete,
      incompleteReason
    };
  }

  // connections/cat-platform.ts
  function registerCatPlatform(ctx) {
    const { dom, state, actions } = ctx;
    const { list, wizard, egressModeSelect } = dom;
    async function autoRefreshCatPlatformConnectionsInternal({
      force = false
    } = {}) {
      if (!state.api) return false;
      if (!state.hasSyncedConnections) {
        state.pendingAutoRefreshOnSync = true;
        return false;
      }
      const targets = state.connections.filter((conn) => isCatPlatform(conn) && conn.enabled !== false);
      if (!targets.length) return false;
      const now = Date.now();
      let anyChanged = false;
      const tasks = [];
      for (const conn of targets) {
        if (state.checking.has(conn.id) || state.catAutoRefreshing.has(conn.id)) continue;
        const lastAt = state.catLastRefreshAt.get(conn.id) || 0;
        if (!force && lastAt && now - lastAt < CAT_AUTO_REFRESH_COOLDOWN_MS) continue;
        const prevSig = catConnectionSignature(conn);
        state.catAutoRefreshing.add(conn.id);
        const client = state.api;
        tasks.push(
          (async () => {
            try {
              const timeoutSignal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(1e4) : void 0;
              const updated = await client(
                "/api/connections/" + conn.id + "/refresh",
                {},
                timeoutSignal
              );
              if (updated && catConnectionSignature(updated) !== prevSig) {
                anyChanged = true;
              }
            } catch {
            } finally {
              state.catLastRefreshAt.set(conn.id, Date.now());
              state.catAutoRefreshing.delete(conn.id);
            }
          })()
        );
      }
      if (!tasks.length) return false;
      await Promise.all(tasks);
      if (anyChanged) {
        try {
          await actions.refreshAsync();
        } catch {
        }
        try {
          window.modelcatLauncher?.refresh?.();
        } catch {
        }
      }
      return anyChanged;
    }
    async function autoRefreshCatPlatformConnections(opts) {
      return autoRefreshCatPlatformConnectionsInternal(opts);
    }
    function resolveCatPortalBase(rawBase = "") {
      return safeHttpOrigin(
        rawBase || state.catRelayConfig?.effective_gateway_url || state.catRelayConfig?.gateway_url,
        DEFAULT_CAT_GATEWAY_URL
      );
    }
    function populateCatSummaryPills(container, summary) {
      if (!container) return;
      container.replaceChildren();
      if (!summary || !summary.configured) return;
      const connId = container.dataset.catSummaryId || "";
      const conn = connId ? state.connections.find((c) => c.id === connId) : null;
      const gatewayBase = resolveCatPortalBase(summary.gateway_url || conn?.base || "");
      if (summary.balance_ok) {
        const balanceUsd = typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
        const remainingUsd = typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
        const eff = resolveEffectiveCatBalance(summary);
        const currency = String(summary.currency || "USD").trim() || "USD";
        if (eff !== null) {
          const pill = node("span", "余额 " + formatCatBalanceAmount(eff, currency, false));
          pill.className = "cat-summary-pill";
          pill.dataset.kind = "balance";
          pill.title = balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 5e-3 ? "CAT 可用额度：" + formatCatBalanceAmount(eff, currency, true) + "（账户余额 " + formatCatBalanceAmount(balanceUsd, currency, true) + "，当前 CAT API Key 限额 " + formatCatBalanceAmount(remainingUsd, currency, true) + "）" : "CAT 账户可用余额：" + formatCatBalanceAmount(eff, currency, true);
          container.append(pill);
        } else if (summary.unlimited) {
          const pill = node("span", "不限额");
          pill.className = "cat-summary-pill";
          pill.dataset.kind = "balance";
          pill.title = "CAT 账户当前不限额";
          container.append(pill);
        }
      }
      if (summary.preferences_ok && typeof summary.allow_paid_fallback === "boolean") {
        const allowPaid = summary.allow_paid_fallback;
        const pill = node("span", allowPaid ? "按量计费" : "仅自有模型");
        pill.className = "cat-summary-pill";
        pill.dataset.kind = allowPaid ? "fallback-paid" : "fallback-safe";
        pill.title = allowPaid ? "CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）" : "仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）";
        container.append(pill);
        if (!allowPaid) {
          const optinLink = document.createElement("a");
          optinLink.className = "cat-summary-link";
          optinLink.href = gatewayBase + "/market?view=account&tab=profile";
          optinLink.target = "_blank";
          optinLink.rel = "noopener noreferrer";
          optinLink.textContent = "开启按量计费 ↗";
          optinLink.title = "前往 CAT 控制台「个人中心 → 个人信息」开启按量计费";
          optinLink.addEventListener("click", (event) => event.stopPropagation());
          container.append(optinLink);
        }
      }
    }
    function clearRenderedCatSummaryPills(connectionId = "") {
      const selector = connectionId ? '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]' : ".cat-summary-pills";
      for (const el of list.querySelectorAll(selector)) {
        el.replaceChildren();
      }
    }
    function updateRenderedCatSummaryPills(connectionId) {
      const entry = state.catAccountSummaries.get(connectionId);
      const selector = '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]';
      for (const el of list.querySelectorAll(selector)) {
        populateCatSummaryPills(el, entry?.data || null);
      }
    }
    async function ensureCatAccountSummary(connectionId, force = false) {
      if (!state.api || !connectionId) return null;
      const conn = state.connections.find((c) => c.id === connectionId);
      if (conn && conn.enabled === false) {
        state.catAccountSummaries.delete(connectionId);
        clearRenderedCatSummaryPills(connectionId);
        return null;
      }
      const prev = state.catAccountSummaries.get(connectionId);
      if (!force && prev && (prev.pending || Date.now() < prev.expiresAt)) {
        return prev.data || null;
      }
      const seq = ++state.catSummarySeq;
      state.catAccountSummaries.set(connectionId, {
        data: force ? null : prev?.data || null,
        expiresAt: prev?.expiresAt || 0,
        pending: true,
        seq
      });
      if (force) clearRenderedCatSummaryPills(connectionId);
      try {
        const data = await state.api(
          "/api/cat-platform/account-summary?connection_id=" + encodeURIComponent(connectionId)
        );
        const cur = state.catAccountSummaries.get(connectionId);
        if (!cur || cur.seq !== seq) return data;
        const latestConn = state.connections.find((c) => c.id === connectionId);
        if (latestConn && latestConn.enabled === false) {
          state.catAccountSummaries.delete(connectionId);
          clearRenderedCatSummaryPills(connectionId);
          return null;
        }
        state.catAccountSummaries.set(connectionId, {
          data,
          expiresAt: Date.now() + CAT_SUMMARY_TTL_MS,
          pending: false,
          seq
        });
        updateRenderedCatSummaryPills(connectionId);
        if (data?.models_synced) {
          if (latestConn && isCatPlatform(latestConn) && latestConn.cat_key_mode !== "override") {
            state.catLastRefreshAt.set(connectionId, Date.now());
          }
          void actions.refreshAsync().catch(() => {
          });
        }
        return data;
      } catch {
        const cur = state.catAccountSummaries.get(connectionId);
        if (cur && cur.seq === seq) {
          state.catAccountSummaries.set(connectionId, {
            data: null,
            expiresAt: Date.now() + CAT_SUMMARY_ERROR_BACKOFF_MS,
            pending: false,
            seq
          });
          clearRenderedCatSummaryPills(connectionId);
        }
        return null;
      }
    }
    function invalidateCatRelay() {
      state.catRelayLoaded = false;
      state.catRelayLoadedAt = 0;
      state.catRelayPrefetched = false;
      state.catRelayPrefetchPromise = null;
      state.catRelayUpgradeOnPrefetch = false;
      state.catSummarySeq++;
      state.catAccountSummaries.clear();
      state.catLastRefreshAt.clear();
      clearRenderedCatSummaryPills();
      for (const conn of state.connections) {
        if (isCatPlatform(conn) && conn.enabled !== false) {
          void ensureCatAccountSummary(conn.id, true);
        }
      }
      if (wizard.open && egressModeSelect.value === "cat_relay") {
        void actions.loadDrawerCatRelay(true, false);
      }
    }
    actions.autoRefreshCatPlatformConnections = autoRefreshCatPlatformConnections;
    actions.resolveCatPortalBase = resolveCatPortalBase;
    actions.populateCatSummaryPills = populateCatSummaryPills;
    actions.clearRenderedCatSummaryPills = clearRenderedCatSummaryPills;
    actions.updateRenderedCatSummaryPills = updateRenderedCatSummaryPills;
    actions.ensureCatAccountSummary = ensureCatAccountSummary;
    actions.invalidateCatRelay = invalidateCatRelay;
  }

  // connections/cat-relay.ts
  function registerCatRelay(ctx) {
    const { dom, state, actions } = ctx;
    const {
      wizard,
      formError,
      catKeyModeSegmented,
      networkPolicyBox,
      policyCompactBar,
      policyCompactSummary,
      policyCompactToggle,
      policyCardBody,
      policyCollapseBtn,
      egressSegmented,
      egressModeDesc,
      egressModeSelect,
      catRelayFields,
      drawerCatStatusBar,
      drawerCatStatusText,
      drawerCatStatusBadge,
      drawerCatQuickToggle,
      drawerCatRefreshBtn,
      drawerCatOpenSettingsBtn,
      drawerCatQuickConfig,
      drawerCatQuickGateway,
      drawerCatQuickKey,
      drawerCatQuickKeyToggle,
      drawerCatQuickSave,
      drawerCatQuickFeedback,
      catRegionSelect,
      catRegionHint,
      proxyUrlField,
      proxyUrlInput,
      strictLockRow,
      strictLockInput,
      ipProbeInput,
      policyAdvancedDetails
    } = dom;
    function isCatRelayCacheFresh() {
      return state.catRelayLoaded && Boolean(state.catRelayRegions?.ok) && state.catRelayLoadedAt > 0 && Date.now() - state.catRelayLoadedAt < CAT_RELAY_REGIONS_TTL_MS;
    }
    function syncPolicyCompactState() {
      if (!policyCompactBar || !policyCardBody || !networkPolicyBox) return;
      const mode = egressModeSelect.value;
      const selectedRegionId = catRegionSelect.value.trim().toLowerCase();
      const regionLabel = selectedRegionId ? formatCatRegion(selectedRegionId) : "";
      const baseEligible = !state.editing && !networkPolicyBox.hidden && mode === "cat_relay" && Boolean(state.catRelayConfig?.ready) && !state.drawerCatQuickOpen;
      const hasResolvedRegion = Boolean(state.catRelayRegions?.ok) && Boolean(selectedRegionId);
      const canCollapse = baseEligible && (hasResolvedRegion || state.catRelayLoading);
      if (policyCompactSummary) {
        if (hasResolvedRegion) {
          policyCompactSummary.textContent = "网络出口：固定出口" + (regionLabel ? "（" + regionLabel + "）" : "");
        } else if (state.catRelayLoading) {
          policyCompactSummary.textContent = "网络出口：固定出口（正在读取区域…）";
        } else {
          policyCompactSummary.textContent = "网络出口：固定出口" + (regionLabel ? "（" + regionLabel + "）" : "");
        }
      }
      const collapsed = canCollapse && !state.policyUserExpanded;
      policyCompactBar.hidden = !collapsed;
      policyCardBody.hidden = collapsed;
      if (policyCompactToggle) policyCompactToggle.setAttribute("aria-expanded", String(!collapsed));
      if (policyCollapseBtn) policyCollapseBtn.hidden = !canCollapse;
      if (collapsed) networkPolicyBox.dataset.compact = "true";
      else delete networkPolicyBox.dataset.compact;
    }
    policyCompactToggle?.addEventListener("click", () => {
      state.policyUserExpanded = true;
      syncPolicyCompactState();
    });
    policyCollapseBtn?.addEventListener("click", () => {
      state.policyUserExpanded = false;
      syncPolicyCompactState();
    });
    function defaultEgressModeForOAuthAccount() {
      return state.catRelayConfig?.ready ? "cat_relay" : "inherit_workspace";
    }
    async function prefetchCatRelayReady(upgradeAddForm = false) {
      if (!state.api) return;
      if (upgradeAddForm) state.catRelayUpgradeOnPrefetch = true;
      if (state.catRelayPrefetchPromise) return state.catRelayPrefetchPromise;
      const runPrefetch = (async () => {
        const startSeq = state.catRelayLoadSeq;
        try {
          const cfg = await state.api("/api/cat-relay/config");
          if (startSeq !== state.catRelayLoadSeq) return;
          state.catRelayConfig = cfg;
          state.catRelayPrefetched = true;
          const wantUpgrade = upgradeAddForm || state.catRelayUpgradeOnPrefetch;
          state.catRelayUpgradeOnPrefetch = false;
          const shouldUpgrade = wantUpgrade && !state.editing && wizard.open && (state.drawerCategory === "agy" || state.drawerCategory === "codex" || state.drawerCategory === "claude") && !state.egressModeUserTouched && Boolean(cfg?.ready) && egressModeSelect.value === "inherit_workspace";
          if (cfg?.ready) {
            const hasValidCache = state.catRelayLoaded && Boolean(state.catRelayRegions?.ok);
            if (isCatRelayCacheFresh()) {
              if (shouldUpgrade) {
                setEgressMode("cat_relay");
              } else if (wizard.open && egressModeSelect.value === "cat_relay") {
                renderDrawerCatStatusAndRegions();
              }
              return;
            }
            const seq = ++state.catRelayLoadSeq;
            const silentPrefetch = hasValidCache;
            if (!silentPrefetch) {
              state.catRelayLoading = true;
            }
            if (shouldUpgrade) {
              setEgressMode("cat_relay");
            } else if (wizard.open && egressModeSelect.value === "cat_relay") {
              renderDrawerCatStatusAndRegions();
            }
            try {
              const res = await state.api("/api/cat-relay/regions");
              if (seq !== state.catRelayLoadSeq) return;
              state.catRelayRegions = res;
              state.catRelayLoaded = true;
              state.catRelayLoadedAt = Date.now();
            } catch (error) {
              if (seq !== state.catRelayLoadSeq) return;
              if (!silentPrefetch) {
                state.catRelayRegions = {
                  ok: false,
                  configured: Boolean(state.catRelayConfig?.ready),
                  regions: [],
                  error: getErrorMessage(error)
                };
              }
            } finally {
              if (seq === state.catRelayLoadSeq) {
                if (!silentPrefetch) {
                  state.catRelayLoading = false;
                }
                if (wizard.open && egressModeSelect.value === "cat_relay") {
                  renderDrawerCatStatusAndRegions();
                }
              }
            }
          } else {
            const seq = ++state.catRelayLoadSeq;
            state.catRelayRegions = {
              ok: false,
              configured: false,
              regions: [],
              error: "尚未配置全局 CAT 凭据"
            };
            state.catRelayLoaded = true;
            state.catRelayLoadedAt = Date.now();
            if (seq === state.catRelayLoadSeq && wizard.open && egressModeSelect.value === "cat_relay") {
              renderDrawerCatStatusAndRegions();
            }
          }
        } catch {
        }
      })();
      state.catRelayPrefetchPromise = runPrefetch;
      try {
        await runPrefetch;
      } finally {
        if (state.catRelayPrefetchPromise === runPrefetch) {
          state.catRelayPrefetchPromise = null;
        }
      }
    }
    function setDrawerCatQuickFeedback(text, tone = "") {
      if (!drawerCatQuickFeedback) return;
      drawerCatQuickFeedback.textContent = text || "";
      if (tone) drawerCatQuickFeedback.dataset.tone = tone;
      else drawerCatQuickFeedback.removeAttribute("data-tone");
    }
    function syncDrawerCatQuickKeyToggle() {
      if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
      const hasValue = drawerCatQuickKey.value.length > 0;
      if (!hasValue && drawerCatQuickKey.type !== "password") {
        showDrawerCatQuickKey(false);
      }
      drawerCatQuickKeyToggle.hidden = !hasValue;
      drawerCatQuickKeyToggle.disabled = drawerCatQuickKey.disabled || !hasValue;
    }
    function showDrawerCatQuickKey(visible) {
      if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
      const effective = Boolean(visible) && drawerCatQuickKey.value.length > 0;
      drawerCatQuickKey.type = effective ? "text" : "password";
      const label = effective ? "隐藏 CAT API Key" : "显示 CAT API Key";
      drawerCatQuickKeyToggle.title = label;
      drawerCatQuickKeyToggle.setAttribute("aria-label", label);
      drawerCatQuickKeyToggle.setAttribute("aria-pressed", String(effective));
      window.modelcatVisuals?.setIcon(drawerCatQuickKeyToggle, effective ? "eyeOff" : "eye");
    }
    drawerCatQuickKey.addEventListener("input", syncDrawerCatQuickKeyToggle);
    drawerCatQuickKeyToggle?.addEventListener("click", () => {
      if (!drawerCatQuickKey.disabled && drawerCatQuickKey.value.length > 0) {
        showDrawerCatQuickKey(drawerCatQuickKey.type === "password");
      }
    });
    syncDrawerCatQuickKeyToggle();
    function setPolicyDisabled(disabled) {
      networkPolicyBox.dataset.disabled = String(Boolean(disabled));
      for (const el of networkPolicyBox.querySelectorAll("input, button, select")) {
        el.disabled = Boolean(disabled);
      }
      if (!disabled) {
        const hasRealRegion = [...catRegionSelect.options].some((opt) => !opt.disabled && opt.value);
        catRegionSelect.disabled = !hasRealRegion;
      }
      syncDrawerCatQuickKeyToggle();
    }
    function renderDrawerCatStatusAndRegions() {
      const cfg = state.catRelayConfig;
      const res = state.catRelayRegions;
      if (state.catRelayLoading) {
        drawerCatStatusBar.dataset.state = "loading";
        drawerCatStatusText.textContent = "正在读取 CAT 配置…";
        drawerCatStatusBar.title = "正在读取固定出口配置与在线区域…";
        if (drawerCatStatusBadge) {
          drawerCatStatusBadge.textContent = "";
          drawerCatStatusBadge.hidden = true;
        }
        drawerCatRefreshBtn.hidden = true;
        drawerCatQuickToggle.hidden = true;
        drawerCatOpenSettingsBtn.textContent = "设置";
      } else if (cfg?.ready) {
        const host = formatHost(cfg.effective_gateway_url) || "token.opendot.pro";
        const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : "";
        const badgeText = cfg.token_source === "bound_node" ? "已绑定节点" : masked || "全局 CAT API Key";
        const authFailed = Boolean(res && res.configured && !res.ok);
        drawerCatStatusBar.dataset.state = authFailed ? "warn" : "ready";
        drawerCatStatusText.textContent = authFailed ? host + "（校验失败）" : host;
        drawerCatStatusBar.title = "已接入 " + host + "（" + badgeText + (authFailed ? "，校验未通过" : "") + "）";
        if (drawerCatStatusBadge) {
          drawerCatStatusBadge.textContent = badgeText;
          drawerCatStatusBadge.hidden = false;
        }
        drawerCatRefreshBtn.hidden = false;
        drawerCatQuickConfig.hidden = !state.drawerCatQuickOpen;
        if (authFailed) {
          drawerCatQuickToggle.hidden = false;
          drawerCatQuickToggle.textContent = state.drawerCatQuickOpen ? "收起" : "更换 CAT API Key";
        } else {
          drawerCatQuickToggle.hidden = !state.drawerCatQuickOpen;
          drawerCatQuickToggle.textContent = "收起";
        }
        drawerCatOpenSettingsBtn.textContent = "设置";
        if (!drawerCatQuickGateway.value.trim()) {
          drawerCatQuickGateway.value = cfg.gateway_url || cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
        }
        drawerCatQuickKey.placeholder = masked ? "已配置 " + masked + "（留空保持不变）" : "粘贴 CAT API Key (sk-...)";
      } else {
        drawerCatStatusBar.dataset.state = "warn";
        drawerCatStatusText.textContent = "未配置 CAT 凭据";
        drawerCatStatusBar.title = "尚未配置全局 CAT 凭据";
        if (drawerCatStatusBadge) {
          drawerCatStatusBadge.textContent = "";
          drawerCatStatusBadge.hidden = true;
        }
        drawerCatRefreshBtn.hidden = true;
        drawerCatQuickConfig.hidden = !state.drawerCatQuickOpen;
        drawerCatQuickToggle.hidden = false;
        drawerCatQuickToggle.textContent = state.drawerCatQuickOpen ? "收起" : "快速配置";
        drawerCatOpenSettingsBtn.textContent = "设置";
        if (!drawerCatQuickGateway.value.trim()) {
          drawerCatQuickGateway.value = cfg?.gateway_url || cfg?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
        }
        drawerCatQuickKey.placeholder = "粘贴 CAT API Key (sk-...)";
      }
      const liveRegions = res?.ok && res?.enabled && Array.isArray(res.regions) ? res.regions : [];
      const defaultRegion = String(res?.default_region || "").trim().toLowerCase();
      const savedRegion = state.drawerSavedCatRegion;
      const picked = state.drawerUserPickedRegion;
      catRegionSelect.replaceChildren();
      const policyLocked = networkPolicyBox.dataset.disabled === "true";
      if (liveRegions.length > 0) {
        const liveIds = /* @__PURE__ */ new Set();
        for (const reg of liveRegions) {
          const id = String(reg.id || "").trim().toLowerCase();
          if (!id || liveIds.has(id)) continue;
          liveIds.add(id);
          const opt = document.createElement("option");
          opt.value = id;
          const labelText = reg.label || formatCatRegion(id);
          const hasCount = typeof reg.count === "number" && Number.isFinite(reg.count);
          const isDef = Boolean(defaultRegion && id === defaultRegion);
          const suffixParts = [];
          if (hasCount) suffixParts.push(reg.count + " 条可用");
          if (isDef) suffixParts.push("默认");
          opt.textContent = suffixParts.length > 0 ? labelText + "（" + suffixParts.join("，") + "）" : labelText;
          catRegionSelect.append(opt);
        }
        if (savedRegion && !liveIds.has(savedRegion)) {
          const lockedOpt = document.createElement("option");
          lockedOpt.value = savedRegion;
          lockedOpt.textContent = formatCatRegion(savedRegion) + "（当前不可用，已锁定）";
          catRegionSelect.prepend(lockedOpt);
        }
        const targetVal = picked && [...catRegionSelect.options].some((o) => o.value === picked) ? picked : savedRegion && [...catRegionSelect.options].some((o) => o.value === savedRegion) ? savedRegion : defaultRegion && liveIds.has(defaultRegion) ? defaultRegion : catRegionSelect.options[0]?.value ?? "";
        catRegionSelect.value = targetVal;
        catRegionSelect.disabled = policyLocked;
        if (catRegionHint) {
          catRegionHint.textContent = savedRegion && !liveIds.has(savedRegion) ? "当前区域暂时离线，已保留原区域（也可改选其他在线区域）。" : "所选区域不可用时，请求将停止，不会切换区域或直连。";
        }
      } else if (savedRegion) {
        const lockedOpt = document.createElement("option");
        lockedOpt.value = savedRegion;
        lockedOpt.textContent = formatCatRegion(savedRegion) + "（当前不可用，已锁定）";
        catRegionSelect.append(lockedOpt);
        catRegionSelect.value = savedRegion;
        catRegionSelect.disabled = policyLocked;
        if (catRegionHint) {
          catRegionHint.textContent = res?.error ? res.error + "；已保留原区域。" : "网关暂未返回在线区域，已保留原区域。";
        }
      } else {
        const placeholder = document.createElement("option");
        placeholder.value = "";
        placeholder.disabled = true;
        placeholder.selected = true;
        if (state.catRelayLoading) {
          placeholder.textContent = "正在检测在线区域…";
        } else if (!cfg?.ready) {
          placeholder.textContent = "请先配置 CAT 凭据";
        } else {
          placeholder.textContent = "网关暂无可用区域";
        }
        catRegionSelect.append(placeholder);
        catRegionSelect.disabled = true;
        if (catRegionHint) {
          catRegionHint.textContent = state.catRelayLoading ? "正在查询可用区域…" : !cfg?.ready ? "配置 CAT 账号后可选择出口区域。" : res?.error || "当前没有在线的固定出口节点，请稍后刷新重试。";
        }
      }
      syncPolicyCompactState();
    }
    async function loadDrawerCatRelay(force = false, silent = false) {
      if (!state.api) return;
      const hasValidCache = state.catRelayLoaded && Boolean(state.catRelayRegions?.ok);
      if (!force) {
        if (state.catRelayLoading) {
          renderDrawerCatStatusAndRegions();
          return;
        }
        if (hasValidCache) {
          renderDrawerCatStatusAndRegions();
          if (!isCatRelayCacheFresh()) {
            void loadDrawerCatRelay(true, true);
          }
          return;
        }
      }
      if (silent && state.catRelayLoading) return;
      const effectiveSilent = Boolean(silent && hasValidCache);
      const seq = ++state.catRelayLoadSeq;
      if (!effectiveSilent) {
        state.catRelayLoading = true;
        renderDrawerCatStatusAndRegions();
      }
      try {
        const cfg = await state.api("/api/cat-relay/config");
        if (seq !== state.catRelayLoadSeq) return;
        state.catRelayConfig = cfg;
        state.catRelayPrefetched = true;
        if (cfg?.ready) {
          const res = await state.api("/api/cat-relay/regions");
          if (seq !== state.catRelayLoadSeq) return;
          state.catRelayRegions = res;
        } else {
          state.catRelayRegions = {
            ok: false,
            configured: false,
            regions: [],
            error: "尚未配置全局 CAT 凭据"
          };
        }
        state.catRelayLoaded = true;
        state.catRelayLoadedAt = Date.now();
      } catch (error) {
        if (seq !== state.catRelayLoadSeq) return;
        if (!effectiveSilent) {
          state.catRelayRegions = {
            ok: false,
            configured: Boolean(state.catRelayConfig?.ready),
            regions: [],
            error: getErrorMessage(error)
          };
        }
      } finally {
        if (seq === state.catRelayLoadSeq) {
          if (!effectiveSilent) {
            state.catRelayLoading = false;
          }
          if (!effectiveSilent || wizard.open && egressModeSelect.value === "cat_relay") {
            renderDrawerCatStatusAndRegions();
          }
        }
      }
    }
    catRegionSelect.addEventListener("change", () => {
      state.drawerUserPickedRegion = catRegionSelect.value.trim().toLowerCase();
      if (formError.textContent?.includes("出口区域")) formError.textContent = "";
      syncPolicyCompactState();
    });
    drawerCatRefreshBtn.addEventListener("click", () => {
      state.policyUserExpanded = true;
      void loadDrawerCatRelay(true, false);
    });
    drawerCatQuickToggle.addEventListener("click", () => {
      state.drawerCatQuickOpen = !state.drawerCatQuickOpen;
      renderDrawerCatStatusAndRegions();
      if (state.drawerCatQuickOpen) {
        setDrawerCatQuickFeedback("");
        (drawerCatQuickGateway.value.trim() ? drawerCatQuickKey : drawerCatQuickGateway).focus();
      }
    });
    drawerCatOpenSettingsBtn.addEventListener("click", async () => {
      if (wizard.open) await state.connectionPanel.close(false);
      state.openCatRelaySettingsCb?.();
    });
    drawerCatQuickSave.addEventListener("click", async () => {
      if (!state.api?.put) return;
      const sessionSeq = state.formSessionSeq;
      const gw = drawerCatQuickGateway.value.trim();
      const key = drawerCatQuickKey.value.trim();
      if (!key && !state.catRelayConfig?.ready) {
        setDrawerCatQuickFeedback("请填写 CAT API Key", "error");
        drawerCatQuickKey.focus();
        return;
      }
      drawerCatQuickSave.disabled = true;
      setDrawerCatQuickFeedback("正在保存并验证…");
      try {
        const payload = { gateway_url: gw };
        if (key) payload.api_key = key;
        const updated = await state.api.put("/api/cat-relay/config", payload);
        state.catRelayConfig = updated;
        state.onCatRelayConfigChangedCb?.({ kind: "config" });
        void actions.refreshAsync().catch(() => {
        });
        if (sessionSeq !== state.formSessionSeq) return;
        drawerCatQuickKey.value = "";
        showDrawerCatQuickKey(false);
        syncDrawerCatQuickKeyToggle();
        formError.textContent = "";
        state.drawerCatQuickOpen = true;
        if (updated?.ready) {
          const seq = ++state.catRelayLoadSeq;
          const hasBuyerKey = Boolean(updated.has_api_key || updated.token_source === "api_key");
          const regionsPromise = state.api(
            "/api/cat-relay/regions"
          ).catch((probeErr) => ({
            ok: false,
            configured: true,
            regions: [],
            error: getErrorMessage(probeErr)
          }));
          if (hasBuyerKey) {
            let summary = null;
            try {
              summary = await state.api("/api/cat-platform/account-summary");
            } catch (sumErr) {
              summary = { configured: false, error: getErrorMessage(sumErr) };
            }
            const probeRes = await regionsPromise;
            if (seq === state.catRelayLoadSeq) {
              state.catRelayRegions = probeRes;
              state.catRelayLoaded = true;
              state.catRelayLoadedAt = Date.now();
              state.catRelayLoading = false;
              if (sessionSeq === state.formSessionSeq) renderDrawerCatStatusAndRegions();
            }
            if (sessionSeq !== state.formSessionSeq) return;
            const buyerVerified = Boolean(
              summary?.configured && (summary.balance_ok || summary.preferences_ok)
            );
            if (buyerVerified) {
              if (probeRes?.ok) {
                const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
                setDrawerCatQuickFeedback("✓ CAT 账号已连接，发现 " + count + " 个在线区域", "ok");
              } else {
                const regionReason = probeRes?.error || "固定出口区域探测暂不可用";
                setDrawerCatQuickFeedback(
                  "✓ CAT 账号已连接（固定出口区域暂不可用：" + regionReason + "）",
                  "ok"
                );
              }
            } else {
              const reason = summary?.error || "无法验证 CAT API Key，请检查密钥是否有效";
              setDrawerCatQuickFeedback("已保存，但 CAT 账号校验未通过：" + reason, "error");
            }
          } else {
            const probeRes = await regionsPromise;
            if (seq === state.catRelayLoadSeq) {
              state.catRelayRegions = probeRes;
              state.catRelayLoaded = true;
              state.catRelayLoadedAt = Date.now();
              state.catRelayLoading = false;
              if (sessionSeq === state.formSessionSeq) renderDrawerCatStatusAndRegions();
            }
            if (sessionSeq !== state.formSessionSeq) return;
            if (probeRes?.ok) {
              const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
              setDrawerCatQuickFeedback("✓ 已保存并验证通过，发现 " + count + " 个在线区域", "ok");
            } else {
              const reason = probeRes?.error || "无法连通 CAT 网关";
              setDrawerCatQuickFeedback("已保存，但账号验证失败：" + reason, "error");
            }
          }
        } else {
          state.catRelayRegions = {
            ok: false,
            configured: false,
            regions: [],
            error: "尚未配置全局 CAT 凭据"
          };
          state.catRelayLoaded = true;
          state.catRelayLoadedAt = Date.now();
          if (sessionSeq === state.formSessionSeq) {
            renderDrawerCatStatusAndRegions();
            setDrawerCatQuickFeedback("已保存网关地址（尚未配置 CAT API Key）", "warn");
          }
        }
      } catch (error) {
        if (sessionSeq === state.formSessionSeq) {
          setDrawerCatQuickFeedback("保存失败：" + getErrorMessage(error), "error");
        }
      } finally {
        if (sessionSeq === state.formSessionSeq) {
          drawerCatQuickSave.disabled = false;
        }
      }
    });
    function setEgressMode(mode) {
      const clean = isEgressMode(mode) ? mode : "inherit_workspace";
      egressModeSelect.value = clean;
      for (const btn of egressSegmented.querySelectorAll("button[data-mode]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.mode === clean));
      }
      updateNetworkPolicyFields();
    }
    for (const btn of egressSegmented.querySelectorAll("button[data-mode]")) {
      btn.addEventListener("click", () => {
        state.egressModeUserTouched = true;
        setEgressMode(btn.dataset.mode);
      });
    }
    function updateNetworkPolicyFields() {
      const showBox = !networkPolicyBox.hidden;
      const mode = egressModeSelect.value;
      const isCatRelay = mode === "cat_relay";
      const dedicated = mode === "dedicated_proxy";
      if (egressModeDesc) {
        egressModeDesc.textContent = EGRESS_MODE_DESCRIPTIONS[mode] || "";
      }
      catRelayFields.hidden = !isCatRelay;
      proxyUrlField.hidden = !dedicated;
      proxyUrlInput.required = showBox && dedicated;
      proxyUrlInput.setCustomValidity("");
      strictLockRow.hidden = !dedicated;
      if (showBox && isCatRelay) {
        if (state.catRelayLoaded && state.catRelayRegions?.ok) {
          renderDrawerCatStatusAndRegions();
          if (!isCatRelayCacheFresh()) {
            void loadDrawerCatRelay(true, true);
          }
          return;
        }
        void loadDrawerCatRelay(false, false);
        return;
      }
      syncPolicyCompactState();
    }
    proxyUrlInput.addEventListener("input", () => {
      proxyUrlInput.setCustomValidity("");
      if (formError.textContent?.includes("代理地址")) formError.textContent = "";
    });
    proxyUrlInput.addEventListener("invalid", () => {
      if (proxyUrlInput.required && !proxyUrlInput.value.trim()) {
        const msg = "选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」";
        proxyUrlInput.setCustomValidity(msg);
        formError.textContent = msg;
      }
    });
    function validatePolicyBeforeSubmit() {
      if (networkPolicyBox.hidden) return true;
      const mode = egressModeSelect.value;
      if (mode === "dedicated_proxy" && !proxyUrlInput.value.trim()) {
        const msg = "选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」";
        formError.textContent = msg;
        proxyUrlInput.focus();
        return false;
      }
      if (mode === "cat_relay") {
        if (state.catRelayLoading) {
          formError.textContent = "正在检测 CAT 在线区域，请稍候再试";
          return false;
        }
        if (!state.catRelayConfig?.ready && !state.editingHasLegacyCatKey) {
          formError.textContent = "尚未配置全局 CAT 凭据，请先在上方快速配置或前往" + actions.settingsPageName() + "配置";
          state.drawerCatQuickOpen = true;
          renderDrawerCatStatusAndRegions();
          drawerCatQuickKey.focus();
          return false;
        }
        if (!catRegionSelect.value.trim()) {
          formError.textContent = "当前 CAT 网关暂无可用出口区域，请先检查全局 CAT 配置或点击「刷新」重试";
          return false;
        }
      }
      return true;
    }
    function populateNetworkPolicy(policy, defaultMode = "inherit_workspace", defaultStrict = true, hasCatRelayKey = false) {
      const mode = policy?.mode || defaultMode;
      state.egressModeUserTouched = false;
      state.editingHasLegacyCatKey = Boolean(hasCatRelayKey);
      state.drawerSavedEgressMode = mode;
      state.drawerSavedStrictLock = typeof policy?.strict_egress_lock === "boolean" ? policy.strict_egress_lock : null;
      state.drawerSavedCatRegion = mode === "cat_relay" ? String(policy?.region || "").trim().toLowerCase() : "";
      state.drawerSavedCatGatewayUrl = mode === "cat_relay" ? String(policy?.gateway_url || "").trim() : "";
      state.drawerSavedCatAccountSlot = mode === "cat_relay" ? String(policy?.account_slot || "").trim() : "";
      state.drawerUserPickedRegion = "";
      state.drawerCatQuickOpen = false;
      state.policyUserExpanded = false;
      drawerCatQuickConfig.hidden = true;
      drawerCatQuickKey.value = "";
      showDrawerCatQuickKey(false);
      syncDrawerCatQuickKeyToggle();
      setDrawerCatQuickFeedback("");
      proxyUrlInput.value = mode === "dedicated_proxy" ? policy?.proxy_url || "" : "";
      strictLockInput.checked = policy?.strict_egress_lock ?? defaultStrict;
      ipProbeInput.value = policy?.ip_probe_url || "";
      policyAdvancedDetails.open = Boolean(policy?.ip_probe_url);
      setEgressMode(mode);
      if (mode === "cat_relay" && networkPolicyBox.hidden && state.catRelayLoaded && state.catRelayRegions?.ok) {
        renderDrawerCatStatusAndRegions();
      }
    }
    function readNetworkPolicy() {
      const mode = egressModeSelect.value || "inherit_workspace";
      let strictLock;
      if (mode === "cat_relay") {
        strictLock = true;
      } else if (mode === "direct") {
        strictLock = state.editing && state.drawerSavedEgressMode === "direct" && state.drawerSavedStrictLock !== null ? state.drawerSavedStrictLock : false;
      } else if (mode === "inherit_workspace") {
        strictLock = state.editing && state.drawerSavedStrictLock !== null ? state.drawerSavedStrictLock : Boolean(strictLockInput.checked);
      } else {
        strictLock = Boolean(strictLockInput.checked);
      }
      const policy = {
        mode,
        strict_egress_lock: strictLock
      };
      if (mode === "dedicated_proxy") {
        policy.proxy_url = normalizeProxyUrl(proxyUrlInput.value);
      } else if (mode === "cat_relay") {
        policy.gateway_url = state.drawerSavedCatGatewayUrl || "";
        const region = catRegionSelect.value.trim().toLowerCase() || state.drawerSavedCatRegion;
        if (region) policy.region = region;
        if (state.drawerSavedCatAccountSlot) policy.account_slot = state.drawerSavedCatAccountSlot;
      }
      const probe = ipProbeInput.value.trim();
      if (probe) policy.ip_probe_url = probe;
      return policy;
    }
    function setCatKeyMode(mode) {
      state.drawerCatKeyMode = mode === "override" ? "override" : "global";
      if (catKeyModeSegmented) {
        for (const btn of catKeyModeSegmented.querySelectorAll(
          "button[data-cat-key-mode]"
        )) {
          btn.setAttribute("aria-pressed", String(btn.dataset.catKeyMode === state.drawerCatKeyMode));
        }
      }
      actions.updateProtocol();
    }
    if (catKeyModeSegmented) {
      for (const btn of catKeyModeSegmented.querySelectorAll(
        "button[data-cat-key-mode]"
      )) {
        btn.addEventListener("click", () => setCatKeyMode(btn.dataset.catKeyMode));
      }
    }
    actions.isCatRelayCacheFresh = isCatRelayCacheFresh;
    actions.syncPolicyCompactState = syncPolicyCompactState;
    actions.defaultEgressModeForOAuthAccount = defaultEgressModeForOAuthAccount;
    actions.prefetchCatRelayReady = prefetchCatRelayReady;
    actions.setDrawerCatQuickFeedback = setDrawerCatQuickFeedback;
    actions.syncDrawerCatQuickKeyToggle = syncDrawerCatQuickKeyToggle;
    actions.showDrawerCatQuickKey = showDrawerCatQuickKey;
    actions.setPolicyDisabled = setPolicyDisabled;
    actions.renderDrawerCatStatusAndRegions = renderDrawerCatStatusAndRegions;
    actions.loadDrawerCatRelay = loadDrawerCatRelay;
    actions.setEgressMode = setEgressMode;
    actions.updateNetworkPolicyFields = updateNetworkPolicyFields;
    actions.validatePolicyBeforeSubmit = validatePolicyBeforeSubmit;
    actions.populateNetworkPolicy = populateNetworkPolicy;
    actions.readNetworkPolicy = readNetworkPolicy;
    actions.setCatKeyMode = setCatKeyMode;
  }

  // connections/diagnostics.ts
  function registerDiagnostics(ctx) {
    const { dom, state, actions } = ctx;
    const { list } = dom;
    function formatDiagnosticsEgress(r, connection) {
      if (r.egress_mode === "cat_relay") {
        const policyRegion = connection?.network_policy?.mode === "cat_relay" ? connection.network_policy.region : "";
        const rawProxy = r.egress_proxy || "";
        const regionMatch = /\(([a-zA-Z]{2,8})\)\s*$/.exec(rawProxy);
        const regionCode = policyRegion || (regionMatch ? regionMatch[1] : "");
        const regionLabel = regionCode ? formatCatRegion(regionCode) : "";
        return regionLabel ? regionLabel + " 固定出口" : "CAT 固定出口";
      }
      if (r.egress_proxy) {
        return r.egress_proxy.replace(/\s*·\s*/g, " ").trim();
      }
      return r.egress_mode === "direct" ? "直连" : r.egress_mode === "dedicated_proxy" ? "自定义代理" : "跟随系统";
    }
    function renderDiagnosticsBox(connection) {
      const connectionId = connection.id;
      if (state.testingConnections.has(connectionId)) {
        const box2 = document.createElement("div");
        box2.className = "connection-diagnostics";
        box2.dataset.state = "pending";
        box2.append(node("p", "正在测试账号连通性（出口 IP、密钥与首字延迟）…"));
        return box2;
      }
      const entry = state.testResults.get(connectionId);
      if (!entry) return null;
      const box = document.createElement("div");
      box.className = "connection-diagnostics";
      const head = document.createElement("div");
      head.className = "diagnostics-head";
      const closeBtn = button("收起", () => {
        state.testResults.delete(connectionId);
        actions.renderConnections();
      });
      closeBtn.className = "quiet-button diagnostics-close";
      if (entry.error || !entry.result) {
        box.dataset.state = "failed";
        const badge2 = node("span", "测试失败");
        badge2.className = "diagnostics-badge";
        badge2.dataset.state = "failed";
        head.append(badge2, closeBtn);
        const errText = node("p", entry.error || "测试失败");
        errText.className = "diagnostics-error";
        box.append(head, errText);
        return box;
      }
      const r = entry.result;
      const meta = testStatusMeta(r.status, r.ok);
      box.dataset.state = meta.state;
      const badgeText = r.ok ? "测试通过" : meta.label && meta.label !== "模型服务异常" ? "测试失败（" + meta.label + "）" : "测试失败";
      const badge = node("span", badgeText);
      badge.className = "diagnostics-badge";
      badge.dataset.state = meta.state;
      const timeLabel = node("small", new Date(entry.at).toLocaleTimeString("zh-CN"));
      timeLabel.className = "muted";
      head.append(badge, timeLabel, closeBtn);
      const grid = document.createElement("dl");
      grid.className = "diagnostics-grid";
      const items = [];
      if (r.egress_ip) {
        items.push([
          "出口 IP",
          r.egress_ip + (r.proxy_latency_ms != null ? " (" + duration(r.proxy_latency_ms) + ")" : "")
        ]);
      } else {
        items.push(["网络出口", formatDiagnosticsEgress(r, connection)]);
      }
      items.push([
        "首字延迟 (TTFT)",
        r.ttft_ms != null ? duration(r.ttft_ms) : r.total_ms != null ? duration(r.total_ms) : "—"
      ]);
      items.push([
        "HTTP 状态",
        r.http_status != null ? r.ok ? "正常 (" + r.http_status + ")" : "HTTP " + r.http_status : r.ok ? "正常" : meta.label
      ]);
      const nowSec = Math.floor(Date.now() / 1e3);
      const remainingCooldown = typeof r.retry_after_secs === "number" && r.retry_after_secs > 0 ? r.retry_after_secs : typeof r.cooldown_until === "number" && r.cooldown_until > nowSec ? Math.max(1, r.cooldown_until - nowSec) : 0;
      if (remainingCooldown > 0) {
        items.push(["预计恢复时间", formatCooldownRemaining(remainingCooldown)]);
      }
      if (r.model_tested) items.push(["测试模型", r.model_tested]);
      if (r.project) items.push(["托管项目", r.project]);
      for (const [label, value] of items) {
        const cell = document.createElement("div");
        const dd = node("dd", value);
        dd.title = value;
        cell.append(node("dt", label), dd);
        grid.append(cell);
      }
      box.append(head, grid);
      if (r.error) {
        const errText = node("p", r.error);
        errText.className = "diagnostics-error";
        box.append(errText);
      }
      return box;
    }
    function setBridgeToggleLabel(bridgeBtn, label) {
      let labelEl = bridgeBtn.querySelector(":scope > .private-bridge-toggle-label");
      if (!labelEl) {
        for (const child of Array.from(bridgeBtn.childNodes)) {
          if (child.nodeType === Node.TEXT_NODE) child.remove();
        }
        labelEl = node("span", label);
        labelEl.className = "private-bridge-toggle-label";
        bridgeBtn.append(labelEl);
        return;
      }
      labelEl.textContent = label;
    }
    function syncBridgeToggleDom(bridgeBtn, enabled, eligible, connection) {
      const bridgeOn = Boolean(enabled) && eligible;
      setBridgeToggleLabel(
        bridgeBtn,
        bridgeOn ? "已映射" : eligible ? "映射到 CAT" : "不可映射"
      );
      bridgeBtn.setAttribute("aria-pressed", String(bridgeOn));
      bridgeBtn.removeAttribute("title");
      bridgeBtn.dataset.tooltipAlign = "end";
      if (!eligible && !bridgeOn) {
        bridgeBtn.disabled = true;
        const tip = connection.private_bridge_ineligible_reason || "此来源指向当前网关，无法映射到 CAT";
        bridgeBtn.dataset.tooltip = tip;
        bridgeBtn.setAttribute("aria-label", "不可映射：" + tip);
      } else {
        bridgeBtn.disabled = false;
        const tip = bridgeOn ? "已映射到你的 CAT 账号，可在「远程访问」页查看跨设备调用方式；点击取消映射" : "映射后，你可以在其他设备调用此来源（仅限你的 CAT 账号，不扣 CAT 余额）。";
        bridgeBtn.dataset.tooltip = tip;
        bridgeBtn.setAttribute("aria-label", (bridgeOn ? "已映射：" : "映射到 CAT：") + tip);
      }
    }
    function stripBridgePatchFields(item) {
      const clone = { ...item };
      delete clone.private_bridge_enabled;
      delete clone.private_bridge_eligible;
      delete clone.private_bridge_ineligible_reason;
      delete clone.updated_at;
      return clone;
    }
    function tryPatchBridgeOnly(nextOauthMarket, nextItems) {
      if (nextOauthMarket !== state.oauthMarketAllowed) return false;
      if (!list.firstElementChild) return false;
      if (state.connections.length !== nextItems.length || !nextItems.length) return false;
      for (let i = 0; i < nextItems.length; i += 1) {
        if (state.connections[i].id !== nextItems[i].id) return false;
        if (JSON.stringify(stripBridgePatchFields(state.connections[i])) !== JSON.stringify(stripBridgePatchFields(nextItems[i]))) {
          return false;
        }
      }
      const visibleNext = actions.filterConnectionsForSource(nextItems);
      const rowMap = /* @__PURE__ */ new Map();
      for (const rowEl of list.querySelectorAll(":scope > .connection-row[data-id]")) {
        const rowId = rowEl.dataset.id;
        if (rowId) rowMap.set(rowId, rowEl);
      }
      if (visibleNext.length !== rowMap.size) return false;
      for (const conn of visibleNext) {
        const rowEl = rowMap.get(conn.id);
        if (!rowEl) return false;
        if (!isCatPlatform(conn)) {
          const bridgeBtn = rowEl.querySelector(".private-bridge-toggle");
          if (!bridgeBtn) return false;
        }
      }
      state.connections = nextItems;
      for (const conn of visibleNext) {
        if (isCatPlatform(conn)) continue;
        const rowEl = rowMap.get(conn.id);
        if (!rowEl) continue;
        const bridgeBtn = rowEl.querySelector(".private-bridge-toggle");
        if (bridgeBtn) {
          syncBridgeToggleDom(
            bridgeBtn,
            Boolean(conn.private_bridge_enabled),
            conn.private_bridge_eligible !== false,
            conn
          );
        }
      }
      return true;
    }
    function rowSummary(id) {
      if (!id) return null;
      return list.querySelector(
        '[data-id="' + CSS.escape(id) + '"] .connection-heading'
      );
    }
    actions.formatDiagnosticsEgress = formatDiagnosticsEgress;
    actions.renderDiagnosticsBox = renderDiagnosticsBox;
    actions.setBridgeToggleLabel = setBridgeToggleLabel;
    actions.syncBridgeToggleDom = syncBridgeToggleDom;
    actions.tryPatchBridgeOnly = tryPatchBridgeOnly;
    actions.rowSummary = rowSummary;
  }

  // connections/card.ts
  function registerCard(ctx) {
    const { dom, state, actions } = ctx;
    const { list, feedback, clientConnectDrawer } = dom;
    const isRedundantKind = (label, badge) => {
      const a = String(label || "").trim().toLowerCase();
      const b = String(badge || "").trim().toLowerCase();
      if (!a || !b) return true;
      return a === b || a.includes(b);
    };
    const appendMeta = (container, text, opts = {}) => {
      if (!text) return null;
      const el = node("span", text);
      el.className = "connection-meta-item";
      if (opts.mono) el.dataset.mono = "true";
      if (opts.strict) el.dataset.lock = "strict";
      if (opts.title) el.title = opts.title;
      container.append(el);
      return el;
    };
    function renderConnectionCard(connection) {
      const proto = protocolInfo(connection);
      const ph = poolHealthInfo(connection);
      const checkSource = state.checking.get(connection.id);
      const isChecking = checkSource !== void 0;
      const isQuotaRefreshing = checkSource === "quota";
      const isFullChecking = checkSource === "check";
      const isTesting = state.testingConnections.has(connection.id);
      const showCheckingBadge = isFullChecking || isTesting;
      const connectionId = connection.id;
      const latestConnection = () => state.connections.find((item) => item.id === connectionId) ?? connection;
      const row = document.createElement("article");
      row.className = "connection-row";
      row.dataset.id = connection.id;
      if (connection.enabled === false) {
        row.dataset.disabled = "true";
      }
      const header = document.createElement("div");
      header.className = "connection-head";
      const main = document.createElement("div");
      main.className = "connection-main";
      const brand = resolveProviderBrand(connection);
      const leading = document.createElement("div");
      leading.className = "connection-leading";
      const providerMark = document.createElement("span");
      providerMark.className = "connection-provider-mark";
      providerMark.dataset.provider = brand.key;
      providerMark.setAttribute("aria-hidden", "true");
      window.modelcatVisuals?.setIcon(providerMark, brand.glyph);
      const dot = document.createElement("span");
      dot.className = "status-dot";
      dot.dataset.state = showCheckingBadge ? "pending" : ph.state;
      providerMark.append(dot);
      const summary = node("button", "");
      summary.type = "button";
      summary.className = "connection-heading";
      const identity = document.createElement("span");
      identity.className = "connection-identity";
      const caption = document.createElement("span");
      caption.className = "connection-caption";
      const health = node("span", showCheckingBadge ? "检测中…" : ph.label);
      health.className = "connection-health";
      health.dataset.state = showCheckingBadge ? "pending" : ph.state;
      if (ph.cooldownUntil && !showCheckingBadge) {
        health.dataset.cooldownUntil = String(ph.cooldownUntil);
        health.title = "可重试时间：" + formatTimestamp(ph.cooldownUntil);
      }
      caption.append(node("strong", connection.label));
      if (!isRedundantKind(connection.label, proto.badge)) {
        const kindText = node("span", proto.badge);
        kindText.className = "connection-kind";
        caption.append(kindText);
      }
      const tierBadge = formatTierBadge(connection);
      if (tierBadge) {
        const tierEl = node("span", tierBadge.text);
        tierEl.className = "connection-tier-badge";
        tierEl.dataset.tone = tierBadge.tone;
        tierEl.title = tierBadge.title;
        caption.append(tierEl);
      }
      caption.append(health);
      const metaRow = document.createElement("div");
      metaRow.className = "connection-meta-line";
      if (isCatPlatform(connection)) {
        const host = formatHost(connection.base);
        const defaultCatHost = formatHost(DEFAULT_CAT_GATEWAY_URL).toLowerCase();
        const isCustomCatHost = Boolean(host) && host.toLowerCase() !== defaultCatHost;
        const keyTooltip = connection.cat_key_mode === "override" ? "独立 CAT API Key" + (connection.cat_key_masked ? " " + connection.cat_key_masked : "") : "使用全局 CAT API Key" + (connection.cat_key_masked ? " " + connection.cat_key_masked : "");
        if (isCustomCatHost) appendMeta(metaRow, host, { mono: true, title: keyTooltip });
        if (connection.cat_key_mode === "override") {
          appendMeta(metaRow, "独立 CAT API Key", { title: keyTooltip });
        }
        const summaryPills = document.createElement("span");
        summaryPills.className = "cat-summary-pills";
        summaryPills.dataset.catSummaryId = connection.id;
        summaryPills.title = keyTooltip;
        if (connection.enabled === false) {
          state.catAccountSummaries.delete(connection.id);
        } else {
          actions.populateCatSummaryPills(
            summaryPills,
            state.catAccountSummaries.get(connection.id)?.data
          );
          void actions.ensureCatAccountSummary(connection.id, false);
        }
        metaRow.append(summaryPills);
      } else if (isAntigravity(connection)) {
        if (connection.antigravity_meta?.email) {
          appendMeta(metaRow, connection.antigravity_meta.email);
        }
      } else if (isClaudeOauth(connection)) {
        if (connection.claude_meta?.email) {
          appendMeta(metaRow, connection.claude_meta.email);
        }
      } else if (isCodexOauth(connection)) {
        if (connection.account_email) {
          appendMeta(metaRow, connection.account_email);
        }
      } else {
        const officialPreset = matchOfficialApiPreset(connection.base, connection.protocol);
        const isOfficial = isGeminiKey(connection) || Boolean(officialPreset);
        const host = formatHost(connection.base) || (officialPreset ? formatHost(officialPreset.base) : isGeminiKey(connection) ? formatHost(OFFICIAL_API_PRESETS.gemini.base) : "");
        if (isOfficial) {
          appendMeta(metaRow, "官方端点", host ? { title: host } : {});
        } else if (host) {
          appendMeta(metaRow, host, { mono: true });
        }
      }
      if (!isLocalModelConnection(connection) && !isCatPlatform(connection) && !isLoopbackBaseUrl(connection.base)) {
        const proxy = proxyChipInfo(connection.network_policy);
        appendMeta(metaRow, proxy.text, { strict: proxy.strict });
      }
      const displayModels = visibleConnectionModels(connection);
      const modelCount = isCatPlatform(connection) ? displayModels.length : connection.models?.length || 0;
      const modelCountLabel = modelCount + " 个模型";
      const quotaChips = summarizeConnectionQuota(connection);
      let quotaRow = null;
      if (quotaChips.length > 0) {
        quotaRow = document.createElement("div");
        quotaRow.className = "connection-quota-row";
        for (const chip of quotaChips) {
          const item = document.createElement("span");
          item.className = "connection-quota-chip";
          item.dataset.quotaId = chip.id;
          item.dataset.tone = chip.tone;
          item.dataset.tooltip = chip.tooltip;
          item.tabIndex = 0;
          item.setAttribute("aria-label", chip.tooltip);
          const labelEl = node("span", chip.label);
          labelEl.className = "connection-quota-label";
          const track = document.createElement("span");
          track.className = "connection-quota-track";
          track.setAttribute("aria-hidden", "true");
          const fill = document.createElement("span");
          fill.className = "connection-quota-fill";
          fill.style.width = chip.pct + "%";
          track.append(fill);
          const valEl = node("span", chip.valueText);
          valEl.className = "connection-quota-value";
          item.append(labelEl, track, valEl);
          if (chip.compactResetLabel) {
            const resetEl = node("span", chip.compactResetLabel);
            resetEl.className = "connection-quota-reset";
            item.append(resetEl);
          }
          quotaRow.append(item);
        }
        if (isAntigravity(connection)) {
          const refreshBtn = document.createElement("button");
          refreshBtn.type = "button";
          refreshBtn.className = "connection-quota-refresh";
          refreshBtn.dataset.icon = "refresh";
          refreshBtn.setAttribute("aria-label", "刷新额度与模型");
          refreshBtn.dataset.tooltip = "刷新额度与模型";
          if (isQuotaRefreshing) {
            refreshBtn.disabled = true;
            refreshBtn.dataset.spinning = "true";
          }
          window.modelcatVisuals?.setIcon(refreshBtn, "refresh");
          refreshBtn.addEventListener("click", (event) => {
            event.stopPropagation();
            if (refreshBtn.disabled || state.checking.has(connectionId) || state.testingConnections.has(connectionId)) {
              return;
            }
            actions.closeAllMoreMenus(false);
            void actions.runConnectionCheck(latestConnection(), refreshBtn, "quota");
          });
          quotaRow.append(refreshBtn);
        }
      }
      const panel = document.createElement("div");
      panel.className = "connection-reveal";
      panel.id = "connection-models-" + connection.id;
      panel.hidden = state.openModelList !== connection.id;
      panel.inert = panel.hidden;
      summary.setAttribute("aria-controls", panel.id);
      summary.setAttribute("aria-expanded", String(!panel.hidden));
      summary.onclick = () => {
        const open = summary.getAttribute("aria-expanded") !== "true";
        const prev = actions.rowSummary(state.openModelList);
        if (prev && prev !== summary) actions.setModelList(prev, false);
        state.openModelList = open ? connection.id : "";
        actions.setModelList(summary, open);
      };
      const modelBtn = node("button", "");
      modelBtn.type = "button";
      modelBtn.className = "connection-models-btn";
      modelBtn.setAttribute("aria-controls", panel.id);
      modelBtn.setAttribute("aria-expanded", String(!panel.hidden));
      const countSpan = node("span", modelCountLabel);
      countSpan.className = "connection-models-count";
      const caretSpan = node("span", "▾");
      caretSpan.className = "connection-models-caret";
      caretSpan.setAttribute("aria-hidden", "true");
      modelBtn.append(countSpan, caretSpan);
      modelBtn.onclick = () => summary.click();
      identity.append(caption);
      summary.append(identity);
      const titleRow = document.createElement("div");
      titleRow.className = "connection-title-row";
      titleRow.append(summary, modelBtn);
      main.append(titleRow, metaRow);
      if (quotaRow) main.append(quotaRow);
      leading.append(providerMark, main);
      const toolbar = document.createElement("div");
      toolbar.className = "connection-toolbar";
      if (!isCatPlatform(connection)) {
        const bridgeEligible = connection.private_bridge_eligible !== false;
        const bridgeBtn = button(
          "",
          () => {
            if (state.pendingBridgeToggleIds.has(connectionId)) return;
            void (async () => {
              state.pendingBridgeToggleIds.add(connectionId);
              bridgeBtn.dataset.busy = "true";
              bridgeBtn.setAttribute("aria-busy", "true");
              feedback.textContent = "";
              try {
                if (!state.api?.put) throw new Error("当前客户端不支持远程访问切换");
                const current = latestConnection();
                const currentEligible = current.private_bridge_eligible !== false;
                const currentOn = Boolean(current.private_bridge_enabled) && currentEligible;
                const nextEnabled = !currentOn;
                await state.api.put("/api/connections/" + current.id + "/private-bridge", {
                  enabled: nextEnabled
                });
                current.private_bridge_enabled = nextEnabled;
                const liveRow = list.querySelector(
                  `.connection-row[data-id="${CSS.escape(connectionId)}"]`
                );
                const liveBtn = liveRow?.querySelector(".private-bridge-toggle") ?? bridgeBtn;
                actions.syncBridgeToggleDom(liveBtn, nextEnabled, currentEligible, current);
                state.signature = JSON.stringify([state.oauthMarketAllowed, state.connections]);
                if (clientConnectDrawer.open) actions.renderClientConnectDrawer();
                await actions.refreshAsync();
                state.onCatRelayConfigChangedCb?.({ kind: "bridge" });
                actions.confirmChange(
                  nextEnabled ? state.remoteAccessActive === false ? current.label + " 已保存映射，请先开启远程访问" : current.label + " 已映射到你的 CAT 账号" : current.label + " 已取消映射"
                );
              } catch (error) {
                feedback.textContent = getErrorMessage(error);
                feedback.hidden = false;
              } finally {
                state.pendingBridgeToggleIds.delete(connectionId);
                const liveBtn = list.querySelector(
                  `.connection-row[data-id="${CSS.escape(connectionId)}"] .private-bridge-toggle`
                ) ?? bridgeBtn;
                delete liveBtn.dataset.busy;
                liveBtn.removeAttribute("aria-busy");
              }
            })();
          },
          "link"
        );
        bridgeBtn.className = "private-bridge-toggle";
        if (state.pendingBridgeToggleIds.has(connectionId)) {
          bridgeBtn.dataset.busy = "true";
          bridgeBtn.setAttribute("aria-busy", "true");
        }
        actions.syncBridgeToggleDom(
          bridgeBtn,
          Boolean(connection.private_bridge_enabled),
          bridgeEligible,
          connection
        );
        toolbar.append(bridgeBtn);
      }
      const testBtn = button(isTesting ? "测试中…" : "测试连接", () => {
        if (state.checking.has(connectionId) || state.testingConnections.has(connectionId)) return;
        void actions.runConnectionTest(latestConnection(), testBtn);
      });
      testBtn.disabled = isTesting;
      testBtn.className = "connection-test-btn";
      const moreWrap = document.createElement("div");
      moreWrap.className = "connection-more-wrap";
      const moreMenuId = "connection-more-menu-" + connectionId;
      const moreBtn = document.createElement("button");
      moreBtn.type = "button";
      moreBtn.className = "quiet-button icon-action connection-more-btn";
      moreBtn.dataset.icon = "more";
      moreBtn.setAttribute("aria-haspopup", "menu");
      moreBtn.setAttribute("aria-expanded", "false");
      moreBtn.setAttribute("aria-controls", moreMenuId);
      moreBtn.setAttribute("aria-label", "更多操作");
      moreBtn.dataset.tooltip = "更多操作";
      moreBtn.dataset.tooltipAlign = "end";
      window.modelcatVisuals?.setIcon(moreBtn, "more");
      const moreMenu = document.createElement("div");
      moreMenu.className = "connection-more-menu";
      moreMenu.id = moreMenuId;
      moreMenu.setAttribute("role", "menu");
      moreMenu.setAttribute("aria-label", connection.label + " 更多操作");
      moreMenu.hidden = true;
      const createMoreItem = (label, iconName, onSelect, opts = {}) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "connection-more-item";
        item.setAttribute("role", "menuitem");
        if (opts.danger) item.dataset.tone = "danger";
        if (opts.disabled) item.disabled = true;
        const textEl = node("span", label);
        textEl.className = "connection-more-item-label";
        item.append(textEl);
        window.modelcatVisuals?.setIcon(item, iconName);
        item.addEventListener("click", () => {
          if (item.disabled) return;
          actions.closeAllMoreMenus(false);
          onSelect(item);
        });
        return item;
      };
      const editItem = createMoreItem("编辑", "edit", () => {
        actions.openForm(latestConnection(), moreBtn);
      });
      const checkItemLabel = isChecking ? "刷新中…" : isSubscription(connection) ? "刷新模型与额度" : "刷新模型列表";
      const checkItem = createMoreItem(
        checkItemLabel,
        "refresh",
        (itemBtn) => void actions.runConnectionCheck(latestConnection(), itemBtn, "check"),
        { disabled: isChecking || isTesting }
      );
      moreMenu.append(editItem, checkItem);
      if (isClaudeOauth(connection)) {
        const reauthItem = createMoreItem("重新授权", "key", () => {
          actions.openForm(latestConnection(), moreBtn);
          if (!state.claudeAttempt) void actions.authorizeClaude(true);
        });
        moreMenu.append(reauthItem);
      } else if (connection.oauth) {
        const renewItem = createMoreItem("刷新令牌", "key", () => {
          void actions.run(moreBtn, feedback, async () => {
            if (!state.api) return;
            const current = latestConnection();
            await state.api("/api/connections/" + current.id + "/refresh", {});
            await actions.refreshAsync();
            actions.confirmChange(current.label + " 令牌已刷新");
          });
        });
        moreMenu.append(renewItem);
      }
      const menuSep = document.createElement("div");
      menuSep.className = "connection-more-sep";
      menuSep.setAttribute("role", "separator");
      const removeItem = createMoreItem(
        "移除来源",
        "trash",
        () => {
          const current = latestConnection();
          const dialog = requireById("remove-connection");
          requireById("remove-description").textContent = "将移除「" + current.label + "」及其保存在本机凭据库中的凭据。";
          dialog.returnValue = "";
          dialog.onclose = () => {
            if (dialog.returnValue !== "remove") return;
            void actions.run(moreBtn, feedback, async () => {
              if (!state.api) return;
              await state.api("/api/connections/" + current.id + "/remove", {});
              state.testResults.delete(current.id);
              state.catSummarySeq++;
              state.catAccountSummaries.delete(current.id);
              state.catLastRefreshAt.delete(current.id);
              state.catAutoRefreshing.delete(current.id);
              actions.clearRenderedCatSummaryPills(current.id);
              await actions.refreshAsync();
              actions.confirmChange("已移除 " + current.label);
            });
          };
          dialog.showModal();
          dialog.querySelector('button[value="cancel"]')?.focus();
        },
        { danger: true }
      );
      moreMenu.append(menuSep, removeItem);
      moreBtn.addEventListener("mousedown", (event) => {
        if (state.openMoreMenuId === connectionId) {
          event.preventDefault();
        }
      });
      moreBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (state.openMoreMenuId === connectionId) {
          actions.closeAllMoreMenus(false);
        } else {
          actions.openMoreMenu(
            connectionId,
            row,
            moreBtn,
            moreMenu,
            event.detail === 0 ? "first" : "none"
          );
        }
      });
      moreBtn.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          actions.openMoreMenu(
            connectionId,
            row,
            moreBtn,
            moreMenu,
            event.key === "ArrowUp" ? "last" : "first"
          );
        }
      });
      moreMenu.addEventListener("keydown", (event) => {
        const items = Array.from(
          moreMenu.querySelectorAll(".connection-more-item:not(:disabled)")
        );
        if (!items.length) return;
        const currentIndex = items.indexOf(document.activeElement);
        if (event.key === "ArrowDown") {
          event.preventDefault();
          items[(currentIndex + 1 + items.length) % items.length]?.focus();
        } else if (event.key === "ArrowUp") {
          event.preventDefault();
          items[(currentIndex - 1 + items.length) % items.length]?.focus();
        } else if (event.key === "Home") {
          event.preventDefault();
          items[0]?.focus();
        } else if (event.key === "End") {
          event.preventDefault();
          items[items.length - 1]?.focus();
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          actions.closeAllMoreMenus(true);
        } else if (event.key === "Tab") {
          actions.closeAllMoreMenus(false);
        }
      });
      moreWrap.append(moreBtn, moreMenu);
      const enableWrap = document.createElement("label");
      enableWrap.className = "connection-enable-wrap";
      enableWrap.dataset.tooltipAlign = "end";
      const enableSwitch = document.createElement("input");
      enableSwitch.type = "checkbox";
      enableSwitch.setAttribute("switch", "");
      enableSwitch.setAttribute("role", "switch");
      enableSwitch.className = "connection-enable-switch";
      const isSourceEnabled = connection.enabled !== false;
      const syncEnableSwitchMeta = (enabledNow) => {
        const tip = enabledNow ? "点击暂停此来源（暂停后不再参与本机路由和远程调用）" : "点击恢复启用此来源";
        enableWrap.dataset.tooltip = tip;
        enableSwitch.setAttribute("aria-label", tip);
        enableSwitch.setAttribute("aria-checked", String(enabledNow));
      };
      enableSwitch.checked = isSourceEnabled;
      syncEnableSwitchMeta(isSourceEnabled);
      if (state.pendingEnabledToggleIds.has(connectionId)) {
        enableSwitch.disabled = true;
        enableSwitch.setAttribute("aria-busy", "true");
      }
      enableSwitch.addEventListener("change", () => {
        if (state.pendingEnabledToggleIds.has(connectionId)) {
          enableSwitch.checked = latestConnection().enabled !== false;
          return;
        }
        const nextEnabled = enableSwitch.checked;
        void (async () => {
          state.pendingEnabledToggleIds.add(connectionId);
          enableSwitch.disabled = true;
          enableSwitch.setAttribute("aria-busy", "true");
          feedback.textContent = "";
          try {
            if (!state.api?.put) throw new Error("当前客户端不支持切换来源状态");
            const current = latestConnection();
            await state.api.put("/api/connections/" + current.id + "/enabled", {
              enabled: nextEnabled
            });
            current.enabled = nextEnabled;
            syncEnableSwitchMeta(nextEnabled);
            if (nextEnabled) {
              delete row.dataset.disabled;
            } else {
              row.dataset.disabled = "true";
            }
            state.signature = JSON.stringify([state.oauthMarketAllowed, state.connections]);
            if (clientConnectDrawer.open) actions.renderClientConnectDrawer();
            await actions.refreshAsync();
            state.onCatRelayConfigChangedCb?.({ kind: "bridge" });
            actions.confirmChange(
              nextEnabled ? current.label + " 已恢复启用" : current.label + " 已暂停使用"
            );
          } catch (error) {
            const reverted = !nextEnabled;
            enableSwitch.checked = reverted;
            syncEnableSwitchMeta(reverted);
            feedback.textContent = getErrorMessage(error);
            feedback.hidden = false;
          } finally {
            state.pendingEnabledToggleIds.delete(connectionId);
            const liveSwitch = list.querySelector(
              `.connection-row[data-id="${CSS.escape(connectionId)}"] .connection-enable-switch`
            ) ?? enableSwitch;
            liveSwitch.disabled = false;
            liveSwitch.removeAttribute("aria-busy");
          }
        })();
      });
      enableWrap.append(enableSwitch);
      toolbar.append(testBtn, moreWrap, enableWrap);
      header.append(leading, toolbar);
      const diagBox = actions.renderDiagnosticsBox(connection);
      const content = document.createElement("div");
      content.className = "connection-expanded";
      const expandedHead = document.createElement("div");
      expandedHead.className = "connection-expanded-head";
      const titleGroup = document.createElement("div");
      titleGroup.className = "connection-expanded-title-group";
      const titleEl = node("h4", "可用模型");
      titleEl.className = "model-list-title";
      const matchBadge = node("span", "");
      matchBadge.className = "connection-expanded-match-count";
      matchBadge.hidden = true;
      titleGroup.append(titleEl, matchBadge);
      expandedHead.append(titleGroup);
      content.append(expandedHead);
      const createModelEntry = (model) => {
        const entry = document.createElement("li");
        const info = document.createElement("span");
        info.className = "model-entry";
        const mainGroup = document.createElement("span");
        mainGroup.className = "model-entry-main";
        const mName = node("span", displayModelName(connection, model));
        mName.className = "model-entry-name";
        mainGroup.append(mName);
        if (isCatPlatform(connection)) {
          const badges = document.createElement("span");
          badges.className = "cat-model-badges";
          if (model.online === false) {
            const offlinePill = node("span", "离线");
            offlinePill.className = "cat-model-badge";
            offlinePill.dataset.kind = "offline";
            badges.append(offlinePill);
          }
          const priceTag = formatCatModelPriceTag(model);
          const pricePill = node("span", priceTag.text);
          pricePill.className = "cat-model-badge";
          pricePill.dataset.kind = priceTag.kind;
          badges.append(pricePill);
          if (priceTag.rate) {
            const ratePill = node("span", priceTag.rate);
            ratePill.className = "cat-model-badge";
            ratePill.dataset.kind = "rate";
            badges.append(ratePill);
          }
          const wirePill = node("span", formatCatWireLabel(model.wire));
          wirePill.className = "cat-model-badge";
          wirePill.dataset.kind = "wire";
          badges.append(wirePill);
          mainGroup.append(badges);
        }
        const mRes = node("small", "");
        mRes.className = "model-entry-status";
        mRes.dataset.modelResult = model.name;
        info.append(mainGroup, mRes);
        const useModel = button("调试模型", () => actions.openModelTest(model.id, useModel), "play");
        useModel.className = "model-try";
        useModel.dataset.model = model.id;
        if (connection.enabled === false) {
          useModel.disabled = true;
          useModel.title = "请先启用此来源";
        }
        entry.append(info, useModel);
        return entry;
      };
      const renderExpandedModelsList = (modelsToRender) => {
        const modelsList = document.createElement("ul");
        modelsList.className = "connection-models-list";
        const rowEntries = [];
        for (const model of modelsToRender) {
          const entryEl = createModelEntry(model);
          rowEntries.push({
            el: entryEl,
            displayName: displayModelName(connection, model),
            rawId: model.id || "",
            rawName: model.name || "",
            rawModel: model.model || ""
          });
          modelsList.append(entryEl);
        }
        if (modelsToRender.length > 10) {
          const emptyRow = node("li", "未找到匹配的模型");
          emptyRow.className = "connection-models-empty";
          emptyRow.hidden = true;
          modelsList.append(emptyRow);
          const searchInput = document.createElement("input");
          searchInput.type = "search";
          searchInput.className = "connection-expanded-search";
          searchInput.placeholder = "搜索模型…";
          searchInput.setAttribute("aria-label", "搜索 " + connection.label + " 可用模型");
          searchInput.autocomplete = "off";
          searchInput.autocapitalize = "none";
          searchInput.setAttribute("autocorrect", "off");
          searchInput.spellcheck = false;
          searchInput.value = state.openModelList === connection.id ? state.expandedModelQueries.get(connection.id) || "" : "";
          const applyFilter = () => {
            const rawQuery = searchInput.value;
            if (rawQuery) state.expandedModelQueries.set(connection.id, rawQuery);
            else state.expandedModelQueries.delete(connection.id);
            const tokens = tokenizeModelQuery(rawQuery);
            let matchedCount = 0;
            for (const item of rowEntries) {
              const matched = matchesModelTokens(
                tokens,
                item.displayName,
                item.rawId,
                item.rawName,
                item.rawModel
              );
              item.el.hidden = !matched;
              if (matched) {
                matchedCount++;
                if (matchedCount === 1) item.el.dataset.firstVisible = "true";
                else delete item.el.dataset.firstVisible;
              } else {
                delete item.el.dataset.firstVisible;
              }
            }
            if (tokens.length) {
              matchBadge.textContent = "匹配 " + matchedCount + " / " + modelsToRender.length;
              matchBadge.hidden = false;
            } else {
              matchBadge.textContent = "";
              matchBadge.hidden = true;
            }
            emptyRow.hidden = matchedCount > 0;
          };
          searchInput.addEventListener("input", applyFilter);
          searchInput.addEventListener("search", applyFilter);
          searchInput.addEventListener("keydown", (event) => {
            if (event.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && searchInput.value !== "") {
              event.preventDefault();
              event.stopPropagation();
              searchInput.value = "";
              applyFilter();
            }
          });
          expandedHead.append(searchInput);
          applyFilter();
        } else if (rowEntries.length > 0) {
          rowEntries[0].el.dataset.firstVisible = "true";
        }
        content.append(modelsList);
      };
      if (isCatPlatform(connection)) {
        const onlineModels = displayModels;
        if (onlineModels.length === 0) {
          const emptyNote = document.createElement("div");
          emptyNote.className = "cat-models-empty-note";
          const emptyText = node("span", "暂无可用的 CAT 模型");
          const gateway = safeHttpOrigin(
            connection.base || state.catRelayConfig?.effective_gateway_url,
            DEFAULT_CAT_GATEWAY_URL
          );
          const consoleLink = node("a", "前往 CAT 控制台查看 ↗");
          consoleLink.className = "cat-console-link";
          consoleLink.href = gateway + "/market?view=buyer&tab=usage";
          consoleLink.target = "_blank";
          consoleLink.rel = "noopener noreferrer";
          emptyNote.append(emptyText, consoleLink);
          content.append(emptyNote);
        } else {
          renderExpandedModelsList(onlineModels);
        }
      } else {
        renderExpandedModelsList(connection.models || []);
      }
      panel.append(content);
      if (diagBox) row.append(header, diagBox, panel);
      else row.append(header, panel);
      return row;
    }
    actions.renderConnectionCard = renderConnectionCard;
  }

  // connections/list.ts
  function registerList(ctx) {
    const { dom, state, actions: appActions } = ctx;
    const { list, sources, addConnectionBtn, feedback } = dom;
    function stopCooldownTimer() {
      if (state.cooldownTimer) {
        window.clearInterval(state.cooldownTimer);
        state.cooldownTimer = 0;
      }
    }
    function isConnectionsHostVisible() {
      return !document.hidden && document.documentElement.dataset.windowHidden !== "true" && !list.closest("[hidden]");
    }
    function tickCooldownBadges() {
      const badges = list.querySelectorAll("[data-cooldown-until]");
      if (!badges.length) {
        stopCooldownTimer();
        return;
      }
      if (!isConnectionsHostVisible()) {
        stopCooldownTimer();
        return;
      }
      const nowSec = Math.floor(Date.now() / 1e3);
      let expiredAny = false;
      let remainingCount = 0;
      for (const badge of badges) {
        const until = Number(badge.dataset.cooldownUntil);
        if (!Number.isFinite(until)) continue;
        const rem = until - nowSec;
        if (rem > 0) {
          badge.textContent = "稍后重试：" + formatCompactCooldown(rem);
          remainingCount++;
        } else {
          badge.textContent = "可重试";
          badge.dataset.state = "pending";
          delete badge.dataset.cooldownUntil;
          expiredAny = true;
        }
      }
      if (remainingCount === 0) {
        stopCooldownTimer();
      }
      if (expiredAny) void appActions.refreshAsync().catch(() => {
      });
    }
    function syncCooldownTimer() {
      const hasBadges = list.querySelector("[data-cooldown-until]") !== null;
      if (!hasBadges || !isConnectionsHostVisible()) {
        stopCooldownTimer();
        return;
      }
      if (!state.cooldownTimer) {
        state.cooldownTimer = window.setInterval(tickCooldownBadges, 1e3);
      }
    }
    const handleVisibilityChange = () => {
      if (!isConnectionsHostVisible()) {
        stopCooldownTimer();
      } else {
        tickCooldownBadges();
        syncCooldownTimer();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("modelcat-visibility", handleVisibilityChange);
    function getLocalSourceTabLabel() {
      const localInput = sources.querySelector('input[value="local"]');
      return localInput ? localInput.closest("label") : null;
    }
    function showSource(next, focus = false) {
      let normalized = normalizeSource(next);
      if (normalized === "local" && state.connections.filter(isLocalModelConnection).length === 0) {
        normalized = "all";
      }
      const option = sources.querySelector('input[value="' + normalized + '"]');
      if (option) option.checked = true;
      if (state.source !== normalized) {
        state.source = normalized;
        renderConnections();
      }
      if (focus && option) option.focus();
    }
    sources.addEventListener("change", (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement) {
        showSource(target.value, false);
      }
    });
    function setModelList(btn, open) {
      const controlsId = btn.getAttribute("aria-controls");
      if (!controlsId) return;
      const panel = document.getElementById(controlsId);
      if (!panel) return;
      const row = btn.closest(".connection-row");
      btn.setAttribute("aria-expanded", String(open));
      const modelBtn = row?.querySelector(".connection-models-btn");
      if (modelBtn) modelBtn.setAttribute("aria-expanded", String(open));
      if (!open) {
        const rowId = row?.dataset.id;
        if (rowId) state.expandedModelQueries.delete(rowId);
        const searchInput = panel.querySelector(".connection-expanded-search");
        if (searchInput && searchInput.value !== "") {
          searchInput.value = "";
          searchInput.dispatchEvent(new Event("input"));
        }
      }
      panel.hidden = !open;
      panel.inert = !open;
    }
    function getMoreMenuElements(connectionId) {
      if (!connectionId) return { row: null, btn: null, menu: null };
      const row = list.querySelector(
        `.connection-row[data-id="${CSS.escape(connectionId)}"]`
      );
      if (!row) return { row: null, btn: null, menu: null };
      return {
        row,
        btn: row.querySelector(".connection-more-btn"),
        menu: row.querySelector(".connection-more-menu")
      };
    }
    function closeAllMoreMenus(restoreFocus = false) {
      const prevId = state.openMoreMenuId;
      state.openMoreMenuId = "";
      let triggerToFocus = null;
      for (const rowEl of list.querySelectorAll(
        '.connection-row[data-menu-open="true"]'
      )) {
        delete rowEl.dataset.menuOpen;
        const btn = rowEl.querySelector(".connection-more-btn");
        const menu = rowEl.querySelector(".connection-more-menu");
        if (btn) {
          btn.setAttribute("aria-expanded", "false");
          if (restoreFocus && prevId && rowEl.dataset.id === prevId) {
            triggerToFocus = btn;
          }
        }
        if (menu) {
          menu.hidden = true;
          delete menu.dataset.placement;
        }
      }
      if (restoreFocus && triggerToFocus?.isConnected) {
        triggerToFocus.focus({ preventScroll: true });
      }
    }
    function openMoreMenu(connectionId, row, btn, menu, focusTarget = "none") {
      if (state.openMoreMenuId && state.openMoreMenuId !== connectionId) {
        closeAllMoreMenus(false);
      }
      state.openMoreMenuId = connectionId;
      row.dataset.menuOpen = "true";
      btn.setAttribute("aria-expanded", "true");
      delete menu.dataset.placement;
      menu.hidden = false;
      const btnRect = btn.getBoundingClientRect();
      const menuHeight = menu.getBoundingClientRect().height || menu.offsetHeight || 168;
      if (btnRect.bottom + menuHeight + 12 > window.innerHeight && btnRect.top > window.innerHeight - btnRect.bottom) {
        menu.dataset.placement = "top";
      }
      if (focusTarget !== "none") {
        const enabledItems = Array.from(
          menu.querySelectorAll(".connection-more-item:not(:disabled)")
        );
        const targetItem = focusTarget === "last" ? enabledItems[enabledItems.length - 1] : enabledItems[0];
        targetItem?.focus({ preventScroll: true });
      }
    }
    document.addEventListener("pointerdown", (event) => {
      if (!state.openMoreMenuId) return;
      const target = event.target;
      if (target instanceof Node) {
        const { row } = getMoreMenuElements(state.openMoreMenuId);
        const wrap = row?.querySelector(".connection-more-wrap");
        if (wrap?.contains(target)) return;
      }
      closeAllMoreMenus(false);
    });
    document.addEventListener("keydown", (event) => {
      if (!state.openMoreMenuId) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeAllMoreMenus(true);
      }
    });
    window.addEventListener("resize", () => {
      if (state.openMoreMenuId) closeAllMoreMenus(false);
    });
    function updateModelResults() {
      const byConnection = /* @__PURE__ */ new Map();
      for (const record of state.latest) {
        if (!record.source_id || !record.status || !record.model) continue;
        let modelMap = byConnection.get(record.source_id);
        if (!modelMap) {
          modelMap = /* @__PURE__ */ new Map();
          byConnection.set(record.source_id, modelMap);
        }
        modelMap.set(record.model, record);
      }
      for (const cell of list.querySelectorAll("[data-model-result]")) {
        const rowId = cell.closest(".connection-row")?.dataset.id;
        const modelName = cell.dataset.modelResult;
        const record = rowId && modelName ? byConnection.get(rowId)?.get(modelName) : void 0;
        const phase = record?.status;
        const detail = phase === "ok" ? "成功" : phase === "cancelled" ? "已取消" : "失败";
        const value = phase ? "最近 " + detail + (record?.duration_ms == null ? "" : " " + duration(record.duration_ms)) : "暂无调用";
        if (cell.textContent !== value) cell.textContent = value;
      }
    }
    async function runConnectionCheck(target, control, checkSource = "check") {
      if (!state.api || state.checking.has(target.id) || state.testingConnections.has(target.id)) return;
      await appActions.run(control, feedback, async () => {
        if (!state.api) return;
        const current = state.connections.find((item) => item.id === target.id) ?? target;
        state.checking.set(current.id, checkSource);
        renderConnections();
        try {
          await state.api("/api/connections/" + current.id + "/check", {});
          if (isCatPlatform(current)) {
            state.catLastRefreshAt.set(current.id, Date.now());
          }
          if (isCatPlatform(current) && current.enabled !== false) {
            void appActions.ensureCatAccountSummary(current.id, true);
          }
          await appActions.refreshAsync();
          const refreshed = state.connections.find((item) => item.id === current.id) ?? current;
          appActions.confirmChange(
            refreshed.label + (isAntigravity(refreshed) ? " 额度与模型已刷新" : " 模型列表已刷新")
          );
        } finally {
          state.checking.delete(current.id);
          renderConnections();
        }
      });
    }
    async function runConnectionTest(connection, control) {
      if (!state.api || state.testingConnections.has(connection.id) || state.checking.has(connection.id)) {
        return;
      }
      state.testingConnections.add(connection.id);
      renderConnections();
      try {
        const result = await state.api(
          "/api/connections/" + connection.id + "/test",
          {}
        );
        state.testResults.set(connection.id, { result, at: Date.now() });
        if (result.ok) {
          appActions.confirmChange(
            connection.label + " 测试通过" + (result.ttft_ms != null ? "（首字延迟 " + duration(result.ttft_ms) + "）" : "")
          );
        }
        if (isCatPlatform(connection) && connection.enabled !== false) {
          void appActions.ensureCatAccountSummary(connection.id, true);
        }
      } catch (error) {
        state.testResults.set(connection.id, { error: getErrorMessage(error), at: Date.now() });
      } finally {
        state.testingConnections.delete(connection.id);
        renderConnections();
        void appActions.refreshAsync().catch(() => {
        });
        if (control?.isConnected) control.focus({ preventScroll: true });
      }
    }
    function updateToolbarAction() {
      if (!addConnectionBtn) return;
      const meta = TOOLBAR_ACTION_META[state.source] || TOOLBAR_ACTION_META.all;
      addConnectionBtn.textContent = meta.label;
      window.modelcatVisuals?.setIcon(addConnectionBtn, meta.icon);
    }
    function updateFilterCounts() {
      const catCount = state.connections.filter(isCatPlatform).length;
      const subscriptionCount = state.connections.filter(isSubscription).length;
      const apiKeyCount = state.connections.filter(isApiKey).length;
      const localCount = state.connections.filter(isLocalModelConnection).length;
      const allEl = byId("filter-count-all");
      const catEl = byId("filter-count-cat_platform");
      const subscriptionEl = byId("filter-count-subscription");
      const apiKeyEl = byId("filter-count-api_key");
      const localEl = byId("filter-count-local");
      if (allEl) allEl.textContent = String(state.connections.length);
      if (catEl) catEl.textContent = String(catCount);
      if (subscriptionEl) subscriptionEl.textContent = String(subscriptionCount);
      if (apiKeyEl) apiKeyEl.textContent = String(apiKeyCount);
      if (localEl) localEl.textContent = String(localCount);
      const localTab = getLocalSourceTabLabel();
      if (localTab) {
        localTab.hidden = localCount === 0;
      }
      if (localCount === 0 && state.source === "local") {
        state.source = "all";
        const allRadio = sources.querySelector('input[value="all"]');
        if (allRadio) allRadio.checked = true;
      }
    }
    function filterConnectionsForSource(items) {
      return state.source === "all" ? items : state.source === "cat_platform" ? items.filter(isCatPlatform) : state.source === "subscription" ? items.filter(isSubscription) : state.source === "api_key" ? items.filter(isApiKey) : items.filter(isLocalModelConnection);
    }
    function renderConnections() {
      state.openMoreMenuId = "";
      updateFilterCounts();
      updateToolbarAction();
      const visible = filterConnectionsForSource(state.connections);
      const source = state.source;
      if (!visible.length) {
        const card = document.createElement("div");
        card.id = "connections-empty";
        card.className = "connection-empty-card";
        const title = node(
          "h3",
          source === "cat_platform" ? "暂无 CAT 平台来源" : source === "subscription" ? "暂无订阅账号" : source === "api_key" ? "尚未添加 API Key" : source === "local" ? "暂无本地模型" : "尚未添加模型来源"
        );
        const desc = node(
          "p",
          source === "cat_platform" ? "添加 CAT API Key 即可查看可用模型。" : source === "subscription" ? "登录 Codex、Claude 或 Antigravity 账号。" : source === "api_key" ? "添加官方 API Key 或兼容接口。" : source === "local" ? "从本机或局域网读取模型。" : "添加来源后，即可在启动器中选择模型。"
        );
        if (source === "all") {
          const actions = document.createElement("div");
          actions.className = "controls";
          const catBtn = button("CAT 平台", () => appActions.openAdd("cat_platform", catBtn), "gateway");
          const oauthBtn = button("订阅账号", () => appActions.openTypePicker(oauthBtn, "oauth"), "shield");
          const apiKeyBtn = button("API Key", () => appActions.openTypePicker(apiKeyBtn, "api_key"), "key");
          const ollamaBtn = button("本地模型", () => appActions.openAdd("ollama", ollamaBtn), "chip");
          actions.append(catBtn, oauthBtn, apiKeyBtn, ollamaBtn);
          card.append(title, desc, actions);
        } else {
          card.append(title, desc);
        }
        list.replaceChildren(card);
        return;
      }
      const rows = document.createDocumentFragment();
      for (const connection of visible) {
        rows.append(appActions.renderConnectionCard(connection));
      }
      list.replaceChildren(rows);
      updateModelResults();
      syncCooldownTimer();
    }
    appActions.stopCooldownTimer = stopCooldownTimer;
    appActions.isConnectionsHostVisible = isConnectionsHostVisible;
    appActions.tickCooldownBadges = tickCooldownBadges;
    appActions.syncCooldownTimer = syncCooldownTimer;
    appActions.showSource = showSource;
    appActions.setModelList = setModelList;
    appActions.closeAllMoreMenus = closeAllMoreMenus;
    appActions.openMoreMenu = openMoreMenu;
    appActions.updateModelResults = updateModelResults;
    appActions.runConnectionCheck = runConnectionCheck;
    appActions.runConnectionTest = runConnectionTest;
    appActions.updateToolbarAction = updateToolbarAction;
    appActions.updateFilterCounts = updateFilterCounts;
    appActions.filterConnectionsForSource = filterConnectionsForSource;
    appActions.renderConnections = renderConnections;
  }

  // connections/oauth.ts
  function registerOAuth(ctx) {
    const { dom, state, actions } = ctx;
    const {
      addConnectionBtn,
      wizardTitle,
      form,
      formError,
      labelInput,
      keyInput,
      codexMethodRadios,
      authSelect,
      submitConnection,
      reauthorize,
      agyMetaBox,
      agySecretHint,
      agyPendingBox,
      agyFlowHint,
      agyOpenBrowser,
      agyCopyUrl,
      agyManualToggle,
      agyCancelAuth,
      agyCallbackInput,
      agyCallbackToggle,
      agySubmitCallback,
      agySwitchGemini,
      agyWindowHint,
      codexPendingBox,
      codexManualToggle,
      codexCancelAuth,
      codexCopyCode,
      codexCallbackInput,
      codexCallbackToggle,
      codexSubmitCallback,
      codexPendingHint,
      openBrowser,
      claudeMetaBox,
      claudePendingBox,
      claudeWaitStatus,
      claudeFlowHint,
      claudeCopyUrl,
      claudeOpenBrowser,
      claudeCodeInput,
      claudeCodeToggle,
      claudeCancelAuth,
      claudeCompleteAuth
    } = dom;
    function renderAntigravityMeta(connection) {
      const meta = connection?.antigravity_meta;
      if (!meta) {
        agyMetaBox.hidden = true;
        agyMetaBox.replaceChildren();
        return;
      }
      const rows = [];
      if (meta.email) rows.push(["Google 账号", meta.email]);
      if (meta.project) rows.push(["托管项目", meta.project]);
      const formattedTier = formatAntigravityTier(meta.tier);
      if (formattedTier) rows.push(["订阅层级", formattedTier]);
      if (connection) {
        const quotaChips = summarizeConnectionQuota(connection);
        if (quotaChips.length > 0) {
          const quotaSummary = quotaChips.map(
            (chip) => chip.resetLabel ? chip.label + " " + chip.valueText + "（" + chip.resetLabel + "后重置）" : chip.label + " " + chip.valueText
          ).join("、");
          rows.push(["剩余额度", quotaSummary]);
        }
      }
      agyMetaBox.replaceChildren(
        ...rows.map(([k, v]) => {
          const div = document.createElement("div");
          div.append(node("dt", k), node("dd", v));
          return div;
        })
      );
      agyMetaBox.hidden = rows.length === 0;
    }
    function renderClaudeMeta(connection) {
      if (!claudeMetaBox) return;
      const meta = connection?.claude_meta;
      if (!meta) {
        claudeMetaBox.hidden = true;
        claudeMetaBox.replaceChildren();
        return;
      }
      const rows = [];
      if (meta.email) rows.push(["Claude 账号", meta.email]);
      if (meta.org_id) rows.push(["组织 ID", meta.org_id]);
      claudeMetaBox.replaceChildren(
        ...rows.map(([k, v]) => {
          const div = document.createElement("div");
          div.append(node("dt", k), node("dd", v));
          return div;
        })
      );
      claudeMetaBox.hidden = rows.length === 0;
    }
    function closeAuthorizationWindow(attempt) {
      if (actions.isEmbeddedDesktop() && attempt?.id) {
        parent.postMessage({ type: "close-workspace-authorization", attempt: attempt.id }, "*");
      }
    }
    function showSecretField(input, toggleBtn, visible, showLabel, hideLabel) {
      if (!input || !toggleBtn) return;
      input.type = visible ? "text" : "password";
      const label = visible ? hideLabel : showLabel;
      toggleBtn.title = label;
      toggleBtn.setAttribute("aria-label", label);
      toggleBtn.setAttribute("aria-pressed", String(Boolean(visible)));
      window.modelcatVisuals?.setIcon(toggleBtn, visible ? "eyeOff" : "eye");
    }
    const showAgyCallback = (visible) => showSecretField(agyCallbackInput, agyCallbackToggle, visible, "显示回调内容", "隐藏回调内容");
    const showCodexCallback = (visible) => showSecretField(
      codexCallbackInput,
      codexCallbackToggle,
      visible,
      "显示回调内容",
      "隐藏回调内容"
    );
    const showClaudeCode = (visible) => showSecretField(claudeCodeInput, claudeCodeToggle, visible, "显示授权码", "隐藏授权码");
    agyCallbackToggle?.addEventListener(
      "click",
      () => showAgyCallback(agyCallbackInput.type === "password")
    );
    codexCallbackToggle?.addEventListener("click", () => {
      if (codexCallbackInput) showCodexCallback(codexCallbackInput.type === "password");
    });
    claudeCodeToggle?.addEventListener("click", () => {
      if (claudeCodeInput) showClaudeCode(claudeCodeInput.type === "password");
    });
    function syncOAuthPendingVisibility() {
      const waiting = !codexPendingBox.hidden || !agyPendingBox.hidden || Boolean(claudePendingBox && !claudePendingBox.hidden);
      const agySecretBlocked = !state.editing && authSelect.value === "antigravity" && !agySecretHint.hidden;
      submitConnection.hidden = waiting || agySecretBlocked;
      if (waiting) reauthorize.hidden = true;
    }
    function resetCodexCopyButton() {
      window.clearTimeout(state.codexCopyTimer);
      state.codexCopyTimer = 0;
      if (!codexCopyCode) return;
      codexCopyCode.textContent = "复制";
      window.modelcatVisuals?.setIcon(codexCopyCode, "copy");
    }
    function flashCodexCopyButton() {
      if (!codexCopyCode) return;
      window.clearTimeout(state.codexCopyTimer);
      codexCopyCode.textContent = "已复制";
      window.modelcatVisuals?.setIcon(codexCopyCode, "check");
      state.codexCopyTimer = window.setTimeout(() => {
        state.codexCopyTimer = 0;
        if (!codexCopyCode) return;
        codexCopyCode.textContent = "复制";
        window.modelcatVisuals?.setIcon(codexCopyCode, "copy");
      }, 2200);
    }
    function cancelDevice() {
      const attempt = state.deviceAttempt;
      attempt?.callbackController?.abort();
      closeAuthorizationWindow(attempt);
      state.deviceAttempt = null;
      if (codexSubmitCallback) codexSubmitCallback.disabled = false;
      if (codexCallbackInput) codexCallbackInput.value = "";
      showCodexCallback(false);
      if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
      requireById("codex-wait-status").textContent = "等待 OpenAI 账号授权…";
      requireById("codex-login-method").disabled = false;
      actions.setPolicyDisabled(false);
      if (attempt?.id && state.api) {
        void state.api("/api/connections/codex/" + attempt.id + "/cancel", {}).catch(() => {
        });
      }
      codexPendingBox.hidden = true;
      requireById("connection-device-code").textContent = "";
      resetCodexCopyButton();
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
    }
    function cancelAntigravity() {
      const attempt = state.antigravityAttempt;
      attempt?.callbackController?.abort();
      closeAuthorizationWindow(attempt);
      state.antigravityAttempt = null;
      if (agySubmitCallback) agySubmitCallback.disabled = false;
      agyCallbackInput.value = "";
      showAgyCallback(false);
      if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
      requireById("agy-wait-status").textContent = "等待 Google 账号授权…";
      agyPendingBox.hidden = true;
      agyFlowHint.textContent = "";
      actions.setPolicyDisabled(false);
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
      if (attempt?.id && state.api) {
        void state.api("/api/connections/antigravity/" + attempt.id + "/cancel", {}).catch(() => {
        });
      }
    }
    function cancelClaude() {
      const attempt = state.claudeAttempt;
      attempt?.completeController?.abort();
      closeAuthorizationWindow(attempt);
      state.claudeAttempt = null;
      if (claudeCompleteAuth) claudeCompleteAuth.disabled = false;
      if (claudeCodeInput) claudeCodeInput.value = "";
      showClaudeCode(false);
      if (claudeWaitStatus) claudeWaitStatus.textContent = "等待粘贴 Claude 授权码…";
      if (claudePendingBox) claudePendingBox.hidden = true;
      actions.setPolicyDisabled(false);
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
      if (attempt?.id && state.api) {
        void state.api("/api/connections/claude/oauth/cancel", { session_id: attempt.id }).catch(
          () => {
          }
        );
      }
    }
    function cancelActiveOAuth() {
      cancelDevice();
      cancelAntigravity();
      cancelClaude();
    }
    codexCancelAuth?.addEventListener("click", () => {
      cancelDevice();
      formError.textContent = "";
      actions.updateProtocol();
      submitConnection.focus({ preventScroll: true });
    });
    agyCancelAuth?.addEventListener("click", () => {
      cancelAntigravity();
      formError.textContent = "";
      actions.updateProtocol();
      submitConnection.focus({ preventScroll: true });
    });
    claudeCancelAuth?.addEventListener("click", () => {
      cancelClaude();
      formError.textContent = "";
      actions.updateProtocol();
      submitConnection.focus({ preventScroll: true });
    });
    codexCopyCode?.addEventListener("click", () => {
      const code = byId("connection-device-code")?.textContent?.trim();
      if (!code) return;
      void navigator.clipboard.writeText(code).then(() => {
        flashCodexCopyButton();
        actions.confirmChange("已复制设备码");
      }).catch((error) => {
        formError.textContent = "复制失败：" + getErrorMessage(error);
      });
    });
    async function launchBrowser(attempt, provider = "codex") {
      if (!actions.isEmbeddedDesktop()) {
        if (attempt.url) window.open(attempt.url, "_blank", "noopener");
        return;
      }
      const channel = new MessageChannel();
      await new Promise((resolve, reject) => {
        const timer = window.setTimeout(() => {
          channel.port1.close();
          reject(new Error("打开浏览器超时，请重试"));
        }, 3e4);
        channel.port1.onmessage = ({ data }) => {
          window.clearTimeout(timer);
          channel.port1.close();
          if (data?.error) reject(new Error(data.error));
          else resolve();
        };
        parent.postMessage(
          { type: "workspace-authorization", attempt: attempt.id, provider },
          "*",
          [channel.port2]
        );
      });
    }
    openBrowser.onclick = () => {
      const attempt = state.deviceAttempt;
      if (attempt) void actions.run(openBrowser, formError, () => launchBrowser(attempt, "codex"));
    };
    async function openAntigravityBrowser(attempt) {
      if (!state.api || !attempt.id) return;
      const info = await state.api(
        "/api/connections/antigravity/" + attempt.id + "/browser"
      );
      const targetUrl = info?.authorize_url || info?.url || attempt.url;
      attempt.url = targetUrl;
      const parts = [];
      parts.push(
        attempt.loopback_listening ? "等待浏览器返回（" + (info?.redirect_uri || attempt.redirect_uri || "http://localhost:51121/oauth-callback") + "）" : "本地 51121 端口不可用，请在完成授权后手动粘贴回调地址"
      );
      if (info?.proxy_display || info?.proxy) {
        parts.push("授权使用 " + (info.proxy_display || info.proxy));
      }
      agyFlowHint.textContent = parts.join("；");
      if (actions.isEmbeddedDesktop()) {
        await launchBrowser(attempt, "antigravity");
      } else if (targetUrl) {
        window.open(targetUrl, "_blank", "noopener");
      }
    }
    agyOpenBrowser.onclick = () => {
      const attempt = state.antigravityAttempt;
      if (attempt) void actions.run(agyOpenBrowser, formError, () => openAntigravityBrowser(attempt));
    };
    agyCopyUrl.onclick = () => {
      if (!state.antigravityAttempt?.url) return;
      void navigator.clipboard.writeText(state.antigravityAttempt.url).then(() => {
        actions.confirmChange("已复制 Google 授权链接");
      }).catch((error) => {
        formError.textContent = "复制失败：" + getErrorMessage(error);
      });
    };
    agySwitchGemini.onclick = () => {
      actions.setAgyAuth("gemini_api_key");
      actions.focusDrawerField(keyInput);
    };
    async function openClaudeBrowser(attempt) {
      if (!attempt?.url) return;
      if (actions.isEmbeddedDesktop()) {
        await launchBrowser(attempt, "claude");
      } else {
        window.open(attempt.url, "_blank", "noopener");
      }
    }
    claudeOpenBrowser?.addEventListener("click", () => {
      const attempt = state.claudeAttempt;
      if (attempt && claudeOpenBrowser) {
        void actions.run(claudeOpenBrowser, formError, () => openClaudeBrowser(attempt));
      }
    });
    claudeCopyUrl?.addEventListener("click", async () => {
      if (!state.claudeAttempt?.url) return;
      const ok = await copyTextWithFallback(state.claudeAttempt.url);
      if (ok) actions.confirmChange("已复制 Claude 授权链接");
      else formError.textContent = "复制失败，请手动复制链接";
    });
    async function authorizeClaude(useSavedPolicy = false) {
      if (!state.api) return;
      const attempt = {};
      state.claudeAttempt = attempt;
      formError.textContent = "";
      submitConnection.disabled = true;
      reauthorize.disabled = true;
      actions.setPolicyDisabled(true);
      labelInput.readOnly = true;
      try {
        const payload = {
          label: labelInput.value.trim(),
          connection_id: state.editing || null
        };
        if (!useSavedPolicy) {
          payload.network_policy = actions.readNetworkPolicy();
        }
        const flow = await state.api(
          "/api/connections/claude/oauth/start",
          payload
        );
        if (attempt !== state.claudeAttempt) {
          await state.api("/api/connections/claude/oauth/cancel", {
            session_id: flow.session_id
          }).catch(() => {
          });
          return;
        }
        attempt.id = flow.session_id;
        attempt.url = flow.authorize_url;
        if (claudeWaitStatus) claudeWaitStatus.textContent = "等待粘贴 Claude 授权码…";
        if (claudeCompleteAuth) {
          claudeCompleteAuth.textContent = state.editing ? "完成重新授权" : "完成授权并添加";
          claudeCompleteAuth.disabled = false;
        }
        if (claudeFlowHint) {
          claudeFlowHint.textContent = actions.isEmbeddedDesktop() ? "授权后，在下方粘贴授权码或完整回调链接。" : "已在新标签页打开 Anthropic 授权页，授权后在下方粘贴授权码或完整回调链接。";
        }
        if (claudePendingBox) claudePendingBox.hidden = false;
        syncOAuthPendingVisibility();
        try {
          await openClaudeBrowser(attempt);
        } catch (error) {
          if (attempt === state.claudeAttempt) {
            formError.textContent = getErrorMessage(error) + "（也可点击上方「复制链接」在浏览器中打开）";
          }
        }
        claudeCodeInput?.focus({ preventScroll: true });
      } catch (error) {
        if (attempt === state.claudeAttempt) {
          formError.textContent = getErrorMessage(error);
          cancelClaude();
          actions.updateProtocol();
        }
      }
    }
    async function submitClaudeComplete() {
      const attempt = state.claudeAttempt;
      if (!state.api || !attempt?.id || !claudeCompleteAuth) return;
      if (attempt.completeController) return;
      const code = claudeCodeInput?.value?.trim() || "";
      formError.textContent = "";
      if (!code) {
        formError.textContent = "请先粘贴 Claude 授权页返回的授权码（code#state）或回调链接";
        claudeCodeInput?.focus();
        return;
      }
      const controller = new AbortController();
      attempt.completeController = controller;
      const prevText = claudeCompleteAuth.textContent;
      claudeCompleteAuth.disabled = true;
      claudeCompleteAuth.textContent = "正在校验并保存…";
      if (claudeWaitStatus) claudeWaitStatus.textContent = "正在完成授权并读取模型…";
      try {
        const res = await state.api(
          "/api/connections/claude/oauth/complete",
          { session_id: attempt.id, code },
          controller.signal
        );
        if (attempt !== state.claudeAttempt || controller.signal.aborted) return;
        const wasEditing = Boolean(state.editing);
        closeAuthorizationWindow(attempt);
        state.claudeAttempt = null;
        if (claudeCodeInput) claudeCodeInput.value = "";
        showClaudeCode(false);
        if (claudePendingBox) claudePendingBox.hidden = true;
        actions.setPolicyDisabled(false);
        labelInput.readOnly = false;
        syncOAuthPendingVisibility();
        if (res?.connection) showSavedScreen(res.connection, wasEditing);
      } catch (error) {
        if (attempt !== state.claudeAttempt || controller.signal.aborted || isAbortError(error)) return;
        const msg = getErrorMessage(error);
        formError.textContent = msg;
        if (claudeWaitStatus) claudeWaitStatus.textContent = "等待粘贴 Claude 授权码…";
        if (msg.includes("已使用") || msg.includes("已过期")) {
          cancelClaude();
          actions.updateProtocol();
        }
      } finally {
        if (attempt.completeController === controller) attempt.completeController = null;
        if (attempt === state.claudeAttempt) {
          claudeCompleteAuth.disabled = false;
          claudeCompleteAuth.textContent = prevText;
        }
      }
    }
    claudeCompleteAuth?.addEventListener("click", () => {
      void submitClaudeComplete();
    });
    claudeCodeInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void submitClaudeComplete();
      }
    });
    function showSavedScreen(connection, isReauth) {
      formError.textContent = "";
      agySecretHint.hidden = true;
      state.connections = [
        ...state.connections.filter((item) => item.id !== connection.id),
        connection
      ];
      actions.renderConnections();
      form.hidden = true;
      wizardTitle.textContent = isReauth ? "已重新授权" : "账号已添加";
      requireById("connection-saved-name").textContent = connection.label;
      requireById("connection-saved-models").textContent = connection.model_check_failed ? "模型清单获取失败，可在账号卡片点击刷新重试。" : "已检测到 " + (connection.models?.length || 0) + " 个模型";
      if (isAntigravity(connection)) {
        const parts = ["Antigravity OAuth"];
        if (connection.antigravity_meta?.email) parts.push(connection.antigravity_meta.email);
        if (connection.antigravity_meta?.project) parts.push(connection.antigravity_meta.project);
        requireById("connection-saved-plan").textContent = parts.join(" ");
      } else if (isClaudeOauth(connection)) {
        const parts = ["Claude OAuth"];
        if (connection.claude_meta?.email) parts.push(connection.claude_meta.email);
        requireById("connection-saved-plan").textContent = parts.join(" ");
      } else {
        const planLabel = formatPlanLabel(connection.plan);
        requireById("connection-saved-plan").textContent = planLabel ? "Codex " + planLabel : "Codex OAuth";
      }
      requireById("connection-saved-list").replaceChildren(
        ...(connection.models || []).map((m) => node("li", m.name))
      );
      requireById("connection-saved").hidden = false;
      const cancelBtn = requireById("connection-cancel");
      cancelBtn.textContent = "完成";
      state.wizardTrigger = actions.rowSummary(connection.id) || addConnectionBtn;
      cancelBtn.focus();
      void actions.refreshAsync().catch(() => {
      });
    }
    function completeAntigravityFlow(attempt, connection) {
      if (attempt !== state.antigravityAttempt) return;
      closeAuthorizationWindow(attempt);
      const wasEditing = Boolean(state.editing);
      state.antigravityAttempt = null;
      agyCallbackInput.value = "";
      showAgyCallback(false);
      if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
      agyPendingBox.hidden = true;
      agyFlowHint.textContent = "";
      actions.setPolicyDisabled(false);
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
      showSavedScreen(connection, wasEditing);
    }
    async function authorizeAntigravity() {
      if (!state.api) return;
      const attempt = {};
      state.antigravityAttempt = attempt;
      formError.textContent = "";
      agySecretHint.hidden = true;
      submitConnection.disabled = true;
      reauthorize.disabled = true;
      actions.setPolicyDisabled(true);
      labelInput.readOnly = true;
      try {
        const payload = {
          id: state.editing || null,
          label: labelInput.value.trim(),
          network_policy: actions.readNetworkPolicy()
        };
        const flow = await state.api(
          "/api/connections/antigravity/start",
          payload
        );
        if (attempt !== state.antigravityAttempt) {
          await state.api("/api/connections/antigravity/" + flow.id + "/cancel", {}).catch(() => {
          });
          return;
        }
        attempt.id = flow.id;
        attempt.url = flow.url;
        attempt.redirect_uri = flow.redirect_uri;
        attempt.loopback_listening = Boolean(flow.loopback_listening);
        const waitStatusEl = requireById("agy-wait-status");
        waitStatusEl.textContent = "等待 Google 账号授权…";
        if (agyWindowHint) {
          agyWindowHint.textContent = actions.isEmbeddedDesktop() ? "隔离窗口不含旧浏览器密码或扩展；若提示无通行密钥，点「试试其他方式」即可。" : "已在新标签页打开 Google 授权页，完成授权后返回此窗口等待自动保存。";
        }
        agyPendingBox.hidden = false;
        syncOAuthPendingVisibility();
        if (agyManualToggle) {
          window.modelcatVisuals?.setPanelOpen(agyManualToggle, !attempt.loopback_listening);
        }
        waitStatusEl.focus({ preventScroll: true });
        try {
          await openAntigravityBrowser(attempt);
        } catch (error) {
          if (attempt === state.antigravityAttempt) formError.textContent = getErrorMessage(error);
        }
        const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
        let netFailures = 0;
        while (attempt === state.antigravityAttempt) {
          if (Date.now() >= pollDeadline) {
            throw new Error("授权等待已超时，请重新发起授权");
          }
          const waitMs = netFailures > 0 ? Math.min(15e3, 1500 * Math.pow(2, netFailures - 1)) : 1500;
          await actions.waitWhileAwake(waitMs, pollDeadline);
          if (attempt !== state.antigravityAttempt) return;
          if (Date.now() >= pollDeadline) {
            throw new Error("授权等待已超时，请重新发起授权");
          }
          let result;
          try {
            result = await state.api(
              "/api/connections/antigravity/" + flow.id + "/poll",
              {}
            );
            netFailures = 0;
          } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            netFailures += 1;
            if (attempt === state.antigravityAttempt) {
              formError.textContent = "节点连接中断，正在重试检查回调…";
            }
            continue;
          }
          if (attempt !== state.antigravityAttempt || result.pending) continue;
          completeAntigravityFlow(attempt, result);
          return;
        }
      } catch (error) {
        if (attempt === state.antigravityAttempt) {
          const msg = getErrorMessage(error);
          if (msg.includes("暂不支持 Google OAuth 直接登录") || msg.includes("无法使用 Antigravity 登录") || msg.includes("ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY")) {
            agySecretHint.hidden = false;
            formError.textContent = "";
          } else {
            formError.textContent = msg;
          }
        }
      } finally {
        if (attempt === state.antigravityAttempt) {
          cancelAntigravity();
          actions.updateProtocol();
        }
      }
    }
    agySubmitCallback.onclick = async (event) => {
      const attempt = state.antigravityAttempt;
      if (!state.api || !attempt?.id) return;
      const btn = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : agySubmitCallback;
      const raw = agyCallbackInput.value.trim();
      formError.textContent = "";
      if (!raw) {
        formError.textContent = "请先粘贴回调地址或授权码";
        return;
      }
      attempt.callbackController?.abort();
      const controller = new AbortController();
      attempt.callbackController = controller;
      btn.disabled = true;
      try {
        const body = raw.includes("://") || raw.includes("state=") ? { url: raw } : { code: raw };
        const res = await state.api(
          "/api/connections/antigravity/" + attempt.id + "/callback",
          body,
          controller.signal
        );
        if (attempt !== state.antigravityAttempt || controller.signal.aborted) return;
        agyCallbackInput.value = "";
        showAgyCallback(false);
        if (res?.connection) completeAntigravityFlow(attempt, res.connection);
      } catch (error) {
        if (attempt !== state.antigravityAttempt || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        formError.textContent = getErrorMessage(error);
      } finally {
        if (attempt.callbackController === controller) attempt.callbackController = null;
        if (attempt === state.antigravityAttempt) btn.disabled = false;
      }
    };
    async function authorizeDevice() {
      if (!state.api) return;
      const attempt = {};
      state.deviceAttempt = attempt;
      formError.textContent = "";
      submitConnection.disabled = true;
      reauthorize.disabled = true;
      const browser = codexMethodRadios.value === "browser";
      requireById("codex-login-method").disabled = true;
      actions.setPolicyDisabled(true);
      labelInput.readOnly = true;
      try {
        const payload = {
          id: state.editing || null,
          label: labelInput.value.trim(),
          browser,
          network_policy: actions.readNetworkPolicy()
        };
        const flow = await state.api("/api/connections/codex/start", payload);
        if (attempt !== state.deviceAttempt) {
          await state.api("/api/connections/codex/" + flow.id + "/cancel", {}).catch(() => {
          });
          return;
        }
        attempt.id = flow.id;
        const waitStatusEl = requireById("codex-wait-status");
        waitStatusEl.textContent = "等待 OpenAI 账号授权…";
        requireById("device-code-line").hidden = browser;
        if (codexManualToggle) {
          codexManualToggle.hidden = !browser;
          window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
        }
        attempt.url = browser ? flow.url : "https://auth.openai.com/codex/device";
        requireById("connection-device-code").textContent = flow.code || "";
        resetCodexCopyButton();
        if (codexPendingHint) {
          if (!browser) {
            codexPendingHint.textContent = actions.isEmbeddedDesktop() ? "设备码已复制，请在授权页粘贴并确认。无法使用通行密钥时，选择「试试其他方式」。" : "设备码已复制，请在授权页粘贴并确认，完成后将自动保存。";
          } else {
            codexPendingHint.textContent = actions.isEmbeddedDesktop() ? "无法使用通行密钥时，选择「试试其他方式」。" : "已在新标签页打开 OpenAI 授权页，登录后将自动保存。";
          }
        }
        codexPendingBox.hidden = false;
        syncOAuthPendingVisibility();
        openBrowser.textContent = browser ? "返回授权窗口 ↗" : "打开 OpenAI 授权页 ↗";
        (browser ? waitStatusEl : openBrowser).focus({ preventScroll: true });
        if (!browser && flow.code && navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(flow.code).then(() => {
            if (attempt === state.deviceAttempt) flashCodexCopyButton();
          }).catch(() => {
          });
        }
        try {
          await launchBrowser(attempt);
        } catch (error) {
          if (attempt === state.deviceAttempt) formError.textContent = getErrorMessage(error);
        }
        const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
        const baseIntervalMs = Math.max(1500, (flow.interval || 2) * 1e3);
        let netFailures = 0;
        while (attempt === state.deviceAttempt) {
          if (Date.now() >= pollDeadline) {
            throw new Error("授权等待已超时，请重新发起授权");
          }
          const waitMs = netFailures > 0 ? Math.min(15e3, baseIntervalMs * Math.pow(2, netFailures - 1)) : baseIntervalMs;
          await actions.waitWhileAwake(waitMs, pollDeadline);
          if (attempt !== state.deviceAttempt) return;
          if (Date.now() >= pollDeadline) {
            throw new Error("授权等待已超时，请重新发起授权");
          }
          let connection;
          try {
            connection = await state.api(
              "/api/connections/codex/" + flow.id + "/poll",
              {}
            );
            netFailures = 0;
          } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            netFailures += 1;
            if (attempt === state.deviceAttempt) {
              formError.textContent = "节点连接中断，正在重试查询授权结果…";
            }
            continue;
          }
          if (attempt !== state.deviceAttempt || connection.pending) continue;
          closeAuthorizationWindow(attempt);
          state.deviceAttempt = null;
          if (codexCallbackInput) codexCallbackInput.value = "";
          showCodexCallback(false);
          if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
          codexPendingBox.hidden = true;
          requireById("codex-login-method").disabled = false;
          actions.setPolicyDisabled(false);
          labelInput.readOnly = false;
          syncOAuthPendingVisibility();
          showSavedScreen(connection, Boolean(state.editing));
          return;
        }
      } catch (error) {
        if (attempt === state.deviceAttempt) formError.textContent = getErrorMessage(error);
      } finally {
        if (attempt === state.deviceAttempt) {
          cancelDevice();
          actions.updateProtocol();
        }
      }
    }
    reauthorize.onclick = () => {
      if (!actions.validatePolicyBeforeSubmit()) return;
      if (!form.reportValidity()) return;
      if (authSelect.value === "antigravity") {
        if (!state.antigravityAttempt) void authorizeAntigravity();
      } else if (authSelect.value === "claude_oauth") {
        if (!state.claudeAttempt) void authorizeClaude();
      } else if (!state.deviceAttempt) {
        void authorizeDevice();
      }
    };
    if (codexSubmitCallback) {
      codexSubmitCallback.onclick = async (event) => {
        const attempt = state.deviceAttempt;
        if (!state.api || !attempt?.id || !codexCallbackInput) return;
        const btn = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : codexSubmitCallback;
        const raw = codexCallbackInput.value.trim();
        formError.textContent = "";
        if (!raw) {
          formError.textContent = "请先粘贴回调地址";
          return;
        }
        attempt.callbackController?.abort();
        const controller = new AbortController();
        attempt.callbackController = controller;
        btn.disabled = true;
        try {
          await state.api(
            "/api/connections/codex/" + attempt.id + "/callback",
            { url: raw },
            controller.signal
          );
          if (attempt !== state.deviceAttempt || controller.signal.aborted) return;
          codexCallbackInput.value = "";
          showCodexCallback(false);
          requireById("codex-wait-status").textContent = "已提交回调，正在完成授权…";
          actions.confirmChange("已提交回调，正在完成授权…");
        } catch (error) {
          if (attempt !== state.deviceAttempt || controller.signal.aborted || isAbortError(error)) {
            return;
          }
          formError.textContent = getErrorMessage(error);
        } finally {
          if (attempt.callbackController === controller) attempt.callbackController = null;
          if (attempt === state.deviceAttempt) btn.disabled = false;
        }
      };
    }
    requireById("codex-login-method").onchange = () => actions.updateProtocol();
    actions.renderAntigravityMeta = renderAntigravityMeta;
    actions.renderClaudeMeta = renderClaudeMeta;
    actions.showAgyCallback = showAgyCallback;
    actions.showCodexCallback = showCodexCallback;
    actions.showClaudeCode = showClaudeCode;
    actions.syncOAuthPendingVisibility = syncOAuthPendingVisibility;
    actions.cancelDevice = cancelDevice;
    actions.cancelAntigravity = cancelAntigravity;
    actions.cancelClaude = cancelClaude;
    actions.cancelActiveOAuth = cancelActiveOAuth;
    actions.authorizeClaude = authorizeClaude;
    actions.authorizeAntigravity = authorizeAntigravity;
    actions.authorizeDevice = authorizeDevice;
    actions.showSavedScreen = showSavedScreen;
  }

  // connections/protocol-form.ts
  function registerProtocolForm(ctx) {
    const { dom, state, actions } = ctx;
    const {
      wizard,
      form,
      formError,
      labelInput,
      baseInput,
      protocolSelect,
      keyInput,
      codexMethodRadios,
      authSelect,
      officialApiProviderGroup,
      officialApiProviderSegmented,
      officialApiProviderHint,
      agyAuthGroup,
      agyAuthSegmented,
      catKeyModeGroup,
      catKeyModeHint,
      submitConnection,
      reauthorize,
      keyToggle,
      networkPolicyBox,
      enabledRow,
      agySection,
      agySecretHint,
      agyPendingBox,
      codexPendingBox,
      claudeSection,
      claudePendingBox
    } = dom;
    function applyOfficialProvider(provider) {
      const key = isOfficialApiProvider(provider) ? provider : "openai";
      const preset = OFFICIAL_API_PRESETS[key];
      const providerChanged = key !== state.drawerOfficialProvider;
      state.drawerOfficialProvider = key;
      if (officialApiProviderSegmented) {
        for (const btn of officialApiProviderSegmented.querySelectorAll(
          "button[data-official-provider]"
        )) {
          btn.setAttribute("aria-pressed", String(btn.dataset.officialProvider === key));
        }
      }
      authSelect.value = preset.auth;
      protocolSelect.value = preset.protocol;
      baseInput.value = preset.base;
      if (providerChanged) {
        keyInput.value = "";
        showKey(false);
        syncKeyToggle();
      }
      if (!state.editing) {
        const curLabel = labelInput.value.trim();
        if (!curLabel || OFFICIAL_API_DEFAULT_LABELS.has(curLabel)) {
          labelInput.value = preset.defaultLabel;
        }
      }
      formError.textContent = "";
      updateProtocol();
    }
    if (officialApiProviderSegmented) {
      for (const btn of officialApiProviderSegmented.querySelectorAll(
        "button[data-official-provider]"
      )) {
        btn.addEventListener("click", () => {
          if (!state.editing && !state.savingConnection) {
            applyOfficialProvider(btn.dataset.officialProvider);
            focusDrawerField(keyInput);
          }
        });
      }
    }
    function setAgyAuth(mode) {
      const next = mode === "gemini_api_key" ? "gemini_api_key" : "antigravity";
      authSelect.value = next;
      protocolSelect.value = next;
      for (const btn of agyAuthSegmented.querySelectorAll("button[data-auth]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.auth === next));
      }
      agySecretHint.hidden = true;
      formError.textContent = "";
      if (!state.editing) {
        if (next === "antigravity" && (!labelInput.value.trim() || labelInput.value.trim() === "Gemini-Key-01")) {
          labelInput.value = "";
        }
      }
      updateProtocol();
    }
    for (const btn of agyAuthSegmented.querySelectorAll("button[data-auth]")) {
      btn.addEventListener("click", () => {
        if (!state.editing && !state.antigravityAttempt) setAgyAuth(btn.dataset.auth);
      });
    }
    function syncProtocolSelectOptions(localMode) {
      const localLabels = {
        ollama: "Ollama",
        responses: "OpenAI Responses（Codex 可用）",
        messages: "Anthropic Messages（Claude Code 可用）",
        chat_completions: "OpenAI 兼容（Chat Completions）"
      };
      const standardLabels = {
        chat_completions: "OpenAI Chat Completions",
        responses: "OpenAI Responses",
        messages: "Anthropic Messages",
        gemini_api_key: "Google Gemini API (v1beta)",
        antigravity: "Google Antigravity (OAuth)",
        cat_platform: "CAT 平台（多协议）",
        ollama: "Ollama (本机 / 内网)"
      };
      const localAllowed = /* @__PURE__ */ new Set(["ollama", "responses", "messages", "chat_completions"]);
      for (const opt of Array.from(protocolSelect.options)) {
        const val = opt.value;
        if (localMode) {
          const allowed = localAllowed.has(val);
          opt.hidden = !allowed;
          opt.disabled = !allowed;
          if (localLabels[val]) opt.textContent = localLabels[val];
        } else {
          const alwaysHidden = val === "antigravity" || val === "cat_platform";
          opt.hidden = alwaysHidden;
          opt.disabled = alwaysHidden;
          if (standardLabels[val]) opt.textContent = standardLabels[val];
        }
      }
    }
    function updateProtocol() {
      const catPlatform = authSelect.value === "cat_platform" || protocolSelect.value === "cat_platform";
      const isOllamaProto = !catPlatform && protocolSelect.value === "ollama";
      const isLocalDrawer = !catPlatform && state.drawerCategory === "ollama";
      const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
      const local = isOllamaProto || isLocalDrawer;
      const agy = !catPlatform && !local && authSelect.value === "antigravity";
      const geminiKey = !catPlatform && !local && (state.drawerCategory === "custom" ? protocolSelect.value === "gemini_api_key" : authSelect.value === "gemini_api_key" || protocolSelect.value === "gemini_api_key");
      const codexOauth = !catPlatform && !local && authSelect.value === "oauth";
      const claudeOauth = !catPlatform && !local && authSelect.value === "claude_oauth";
      const customKey = !catPlatform && !local && !agy && !geminiKey && !codexOauth && !claudeOauth;
      const busyOAuth = Boolean(state.deviceAttempt || state.antigravityAttempt || state.claudeAttempt);
      if (catPlatform) protocolSelect.value = "cat_platform";
      else if (agy) protocolSelect.value = "antigravity";
      else if (claudeOauth) protocolSelect.value = "messages";
      else if (geminiKey) protocolSelect.value = "gemini_api_key";
      syncProtocolSelectOptions(isLocalDrawer);
      const officialApi = state.drawerCategory === "official_api";
      const officialPreset = OFFICIAL_API_PRESETS[state.drawerOfficialProvider] || OFFICIAL_API_PRESETS.openai;
      if (officialApiProviderGroup) {
        officialApiProviderGroup.hidden = Boolean(state.editing) || !officialApi;
      }
      if (officialApiProviderSegmented) {
        for (const btn of officialApiProviderSegmented.querySelectorAll(
          "button[data-official-provider]"
        )) {
          btn.disabled = state.savingConnection || busyOAuth;
        }
      }
      if (officialApiProviderHint && officialApi) {
        officialApiProviderHint.textContent = officialPreset.hint;
      }
      agyAuthGroup.hidden = Boolean(state.editing) || state.drawerCategory !== "agy";
      if (catKeyModeGroup) catKeyModeGroup.hidden = !catPlatform;
      const catKeysUrl = actions.resolveCatPortalBase(baseInput.value.trim()) + "/market?view=buyer&tab=keys";
      const globalCatMissingKey = catPlatform && state.drawerCatKeyMode === "global" && !state.catRelayConfig?.has_api_key;
      if (catKeyModeHint && catPlatform) {
        catKeyModeHint.replaceChildren();
        if (state.drawerCatKeyMode === "global") {
          const masked = state.catRelayConfig?.api_key_masked ? "（" + state.catRelayConfig.api_key_masked + "）" : "";
          const settingsLabel = actions.settingsPageName();
          if (state.catRelayConfig?.has_api_key) {
            catKeyModeHint.textContent = "将使用" + settingsLabel + "中的全局 CAT API Key" + masked + "；仅限已配置的全局 CAT 网关使用。";
          } else {
            catKeyModeHint.append(
              document.createTextNode(
                "尚未在" + settingsLabel + "配置全局 CAT API Key，可先绑定或切换为「单独填写 CAT API Key」。"
              )
            );
            const actionsRow = document.createElement("span");
            actionsRow.className = "cat-key-hint-actions";
            if (typeof state.openCatRelaySettingsCb === "function") {
              const bindBtn = document.createElement("button");
              bindBtn.type = "button";
              bindBtn.className = "egress-inline-link";
              bindBtn.textContent = "绑定 CAT API Key →";
              bindBtn.addEventListener("click", async () => {
                if (wizard.open) await state.connectionPanel.close(false);
                state.openCatRelaySettingsCb?.("cat-relay");
              });
              actionsRow.append(bindBtn);
            }
            const getKeyLink = document.createElement("a");
            getKeyLink.className = "cat-portal-link";
            getKeyLink.href = catKeysUrl;
            getKeyLink.target = "_blank";
            getKeyLink.rel = "noopener noreferrer";
            getKeyLink.textContent = "获取 CAT API Key ↗";
            actionsRow.append(getKeyLink);
            catKeyModeHint.append(actionsRow);
          }
        } else {
          catKeyModeHint.append(
            document.createTextNode(
              "密钥加密保存在本机，仅用于此来源，不会自动改用全局 CAT API Key。 "
            )
          );
          const getKeyLink = document.createElement("a");
          getKeyLink.className = "cat-portal-link";
          getKeyLink.href = catKeysUrl;
          getKeyLink.target = "_blank";
          getKeyLink.rel = "noopener noreferrer";
          getKeyLink.textContent = "获取 CAT API Key ↗";
          catKeyModeHint.append(getKeyLink);
        }
      }
      requireById("connection-protocol-label").hidden = !(state.drawerCategory === "custom" && (customKey || geminiKey || isOllamaProto) || isLocalDrawer);
      const original = state.editing ? state.connections.find((c) => c.id === state.editing) : void 0;
      const lockedOfficialBase = officialApi || Boolean(original) && !catPlatform && !local && Boolean(matchOfficialApiPreset(original?.base, original?.protocol));
      const hideBase = codexOauth || agy || claudeOauth;
      requireById("connection-base-field").hidden = hideBase;
      baseInput.disabled = hideBase;
      baseInput.readOnly = lockedOfficialBase;
      baseInput.required = !hideBase && !geminiKey && !catPlatform;
      const baseLabelEl = byId("connection-base-label");
      if (baseLabelEl) {
        const nextBaseLabel = "服务地址";
        if (baseLabelEl.textContent?.trim() !== nextBaseLabel) {
          baseLabelEl.textContent = nextBaseLabel;
          window.modelcatVisuals?.setIcon(baseLabelEl, "link");
        }
      }
      const baseNote = requireById("connection-base-note");
      if (lockedOfficialBase) baseNote.textContent = "已锁定官方端点，可在本机调用或映射到 CAT。";
      else if (catPlatform)
        baseNote.textContent = "留空默认使用全局 CAT 网关地址（" + (state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) + "）";
      else if (geminiKey)
        baseNote.textContent = "留空默认使用官方地址 https://generativelanguage.googleapis.com";
      else if (isOllamaProto)
        baseNote.textContent = "例如 http://127.0.0.1:11434（Ollama 默认端口）";
      else if (isLocalDrawer)
        baseNote.textContent = "例如 http://127.0.0.1:8000/v1（支持 lbe serve / LM Studio / llama.cpp / vLLM / MLX 等本机服务）";
      else baseNote.textContent = "只填主机地址将自动补齐 /v1";
      const originalHasReusableKey = Boolean(original) && original?.has_key !== false && original?.protocol !== "ollama" && !isCatPlatform(original) && !isAntigravity(original) && !isCodexOauth(original) && !isClaudeOauth(original);
      const keyFieldLabel = requireById("connection-key-label").querySelector(
        "label"
      );
      if (keyFieldLabel) {
        const nextKeyLabel = catPlatform ? "CAT API Key" : isLoopback && !originalHasReusableKey ? "API Key（可选）" : "API Key";
        if (keyFieldLabel.textContent?.trim() !== nextKeyLabel) {
          keyFieldLabel.textContent = nextKeyLabel;
          window.modelcatVisuals?.setIcon(keyFieldLabel, "key");
        }
      }
      const hideKey = isOllamaProto || codexOauth || agy || claudeOauth || catPlatform && state.drawerCatKeyMode === "global";
      requireById("connection-key-label").hidden = hideKey;
      keyInput.disabled = hideKey;
      syncKeyToggle();
      requireById("connection-device").hidden = !codexOauth;
      agySection.hidden = !agy;
      if (claudeSection) claudeSection.hidden = !claudeOauth;
      if (!agy) agySecretHint.hidden = true;
      const showPolicy = !isOllamaProto && !isLoopback && !catPlatform;
      networkPolicyBox.hidden = !showPolicy;
      actions.setPolicyDisabled(busyOAuth);
      actions.updateNetworkPolicyFields();
      const waitingOAuth = !codexPendingBox.hidden || !agyPendingBox.hidden || Boolean(claudePendingBox && !claudePendingBox.hidden);
      const agyOAuthUnconfigured = agy && !agySecretHint.hidden;
      const agySecretBlocked = !state.editing && agyOAuthUnconfigured;
      enabledRow.hidden = !state.editing;
      reauthorize.hidden = !(codexOauth || agy || claudeOauth) || !state.editing || waitingOAuth;
      reauthorize.disabled = busyOAuth || agyOAuthUnconfigured;
      if (catPlatform) {
        submitConnection.textContent = state.editing ? "读取模型并保存" : "读取模型并添加";
      } else if (agy) {
        submitConnection.textContent = state.editing ? "保存配置" : "发起 Google OAuth 登录";
      } else if (claudeOauth) {
        submitConnection.textContent = state.editing ? "保存配置" : "打开 Claude 官方授权页 ↗";
      } else if (codexOauth) {
        submitConnection.textContent = state.editing ? "保存配置" : codexMethodRadios.value === "browser" ? "使用 ChatGPT 登录" : "获取设备码";
      } else if (local) {
        submitConnection.textContent = state.editing ? "检测并保存" : "检测并添加";
      } else {
        submitConnection.textContent = "测试并保存";
      }
      submitConnection.hidden = waitingOAuth || agySecretBlocked;
      submitConnection.disabled = busyOAuth || state.savingConnection || globalCatMissingKey || agySecretBlocked;
      const stripTrailingSlash = (value) => value.replace(/\/+$/, "");
      const normalizedBase = baseInput.value.trim();
      const normalizedBaseTrimmed = stripTrailingSlash(normalizedBase);
      const originalBaseTrimmed = stripTrailingSlash(String(original?.base || ""));
      const sameBase = Boolean(originalBaseTrimmed) && normalizedBaseTrimmed === originalBaseTrimmed;
      const sameGeminiBase = geminiKey && (!normalizedBase ? !originalBaseTrimmed || originalBaseTrimmed === OFFICIAL_API_PRESETS.gemini.base : sameBase || !originalBaseTrimmed && normalizedBaseTrimmed === OFFICIAL_API_PRESETS.gemini.base);
      const defaultCatBase = state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      const effectiveCatBase = stripTrailingSlash(normalizedBase || defaultCatBase);
      const canReuseCatKey = catPlatform && state.drawerCatKeyMode === "override" && Boolean(original?.has_cat_key) && original?.cat_key_mode === "override" && effectiveCatBase === originalBaseTrimmed;
      const canReuse = catPlatform ? canReuseCatKey : originalHasReusableKey && (sameGeminiBase || sameBase);
      const keyOptionalForLoopback = isOllamaProto || isLoopback;
      keyInput.required = !hideKey && !canReuse && !keyOptionalForLoopback;
      keyInput.placeholder = canReuseCatKey ? "已保存（" + (original?.cat_key_masked || "••••") + "），留空保持不变" : canReuse ? "留空以保留现有密钥" : catPlatform ? "粘贴 CAT API Key" : officialApi ? officialPreset.keyPlaceholder : geminiKey ? "AIzaSy..." : isLoopback ? "本机回环服务无需鉴权时可留空" : "sk-...";
      baseInput.placeholder = officialApi ? officialPreset.base : catPlatform ? state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL : isOllamaProto ? "http://127.0.0.1:11434" : isLocalDrawer ? "http://127.0.0.1:8000/v1" : geminiKey ? "https://generativelanguage.googleapis.com（可选）" : "https://api.example.com";
      labelInput.placeholder = officialApi ? officialPreset.defaultLabel : catPlatform ? "CAT 平台" : agy ? "Antigravity-US-01" : claudeOauth ? "Claude 账号" : geminiKey ? "Gemini-Key-01" : codexOauth ? "Codex-01" : local ? "本地模型" : "自定义接口";
      if (agy && state.editing) actions.renderAntigravityMeta(original);
      else actions.renderAntigravityMeta(null);
      if (claudeOauth && state.editing) actions.renderClaudeMeta(original);
      else actions.renderClaudeMeta(null);
    }
    protocolSelect.onchange = () => {
      if (state.drawerCategory === "custom") {
        authSelect.value = protocolSelect.value === "gemini_api_key" ? "gemini_api_key" : "key";
      }
      if (state.drawerCategory === "ollama" && !state.editing) {
        const curBase = baseInput.value.trim();
        if (protocolSelect.value === "ollama" && !curBase) {
          baseInput.value = "http://127.0.0.1:11434";
        } else if (protocolSelect.value !== "ollama" && curBase === "http://127.0.0.1:11434") {
          baseInput.value = "";
        }
      }
      updateProtocol();
    };
    baseInput.oninput = updateProtocol;
    function syncKeyToggle() {
      const toggle = byId("connection-key-toggle");
      if (!toggle) return;
      const hasValue = keyInput.value.length > 0;
      if (!hasValue && keyInput.type !== "password") {
        showKey(false);
      }
      toggle.hidden = !hasValue;
      toggle.disabled = keyInput.disabled || !hasValue;
    }
    function showKey(visible) {
      const toggle = byId("connection-key-toggle");
      if (!toggle) return;
      const effective = Boolean(visible) && keyInput.value.length > 0;
      keyInput.type = effective ? "text" : "password";
      const keyLabelName = authSelect.value === "cat_platform" ? "CAT API Key" : "API Key";
      toggle.title = effective ? "隐藏 " + keyLabelName : "显示 " + keyLabelName;
      toggle.setAttribute("aria-label", toggle.title);
      toggle.setAttribute("aria-pressed", String(effective));
      window.modelcatVisuals?.setIcon(toggle, effective ? "eyeOff" : "eye");
    }
    function isControlDisabled(el) {
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || el instanceof HTMLButtonElement) {
        return el.disabled;
      }
      return false;
    }
    function focusDrawerField(el) {
      if (!el || isControlDisabled(el)) return;
      window.focus();
      el.focus();
      requestAnimationFrame(() => {
        if (wizard.open && el.isConnected && !isControlDisabled(el) && document.activeElement !== el) {
          window.focus();
          el.focus();
        }
      });
    }
    keyInput.addEventListener("input", syncKeyToggle);
    keyInput.addEventListener("pointerdown", () => {
      if (!document.hasFocus()) window.focus();
    });
    form.addEventListener(
      "pointerdown",
      (event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
          if (!document.hasFocus()) window.focus();
        }
      },
      true
    );
    if (keyToggle) {
      keyToggle.onclick = () => {
        if (!keyInput.disabled && keyInput.value.length > 0) showKey(keyInput.type === "password");
      };
    }
    syncKeyToggle();
    form.addEventListener("reset", () => {
      showKey(false);
      if (keyToggle) {
        keyToggle.hidden = true;
        keyToggle.disabled = true;
      }
      queueMicrotask(syncKeyToggle);
      actions.showAgyCallback(false);
      actions.showCodexCallback(false);
      actions.showClaudeCode(false);
      actions.showDrawerCatQuickKey(false);
      actions.syncOAuthPendingVisibility();
    });
    actions.applyOfficialProvider = applyOfficialProvider;
    actions.setAgyAuth = setAgyAuth;
    actions.updateProtocol = updateProtocol;
    actions.syncKeyToggle = syncKeyToggle;
    actions.showKey = showKey;
    actions.focusDrawerField = focusDrawerField;
  }

  // connections/drawer-form.ts
  function registerDrawerForm(ctx) {
    const { dom, state, actions } = ctx;
    const {
      addConnectionBtn,
      typePicker,
      pickerLevel1,
      pickerOauth,
      pickerApiKey,
      backToPickerBtn,
      wizard,
      wizardTitle,
      form,
      feedback,
      formError,
      labelInput,
      baseInput,
      protocolSelect,
      keyInput,
      authSelect,
      catKeyModeSegmented,
      submitConnection,
      drawerCatQuickSave,
      enabledInput,
      agySecretHint,
      waitNotice,
      stopWaiting,
      detectedModelsBox,
      detectedCount,
      detectedModelsSearchWrap,
      detectedModelsSearch,
      detectedList
    } = dom;
    function openWizard(trigger) {
      cancelWaitSave();
      state.savingConnection = false;
      state.formSessionSeq++;
      drawerCatQuickSave.disabled = false;
      state.wizardTrigger = trigger;
      requireById("connection-saved").hidden = true;
      agySecretHint.hidden = true;
      requireById("connection-cancel").textContent = "取消";
      state.connectionPanel.open();
      feedback.textContent = "";
      feedback.hidden = true;
      formError.textContent = "";
    }
    function showPickerView(group = "root", focusSelector = "") {
      const view = group === "oauth" || group === "api_key" ? group : "root";
      if (pickerLevel1) pickerLevel1.hidden = view !== "root";
      if (pickerOauth) pickerOauth.hidden = view !== "oauth";
      if (pickerApiKey) pickerApiKey.hidden = view !== "api_key";
      if (view === "oauth") {
        wizardTitle.textContent = "订阅账号";
        window.modelcatVisuals?.setIcon(wizardTitle, "shield");
      } else if (view === "api_key") {
        wizardTitle.textContent = "API Key";
        window.modelcatVisuals?.setIcon(wizardTitle, "key");
      } else {
        wizardTitle.textContent = "添加来源";
        window.modelcatVisuals?.setIcon(wizardTitle, "plus");
      }
      const activePanel = view === "oauth" ? pickerOauth : view === "api_key" ? pickerApiKey : pickerLevel1;
      const focusEl = focusSelector && activePanel?.querySelector(focusSelector) || activePanel?.querySelector(".connection-type-card");
      actions.focusDrawerField(focusEl ?? null);
    }
    function renderDetectedModels() {
      const total = state.detectedModelEntries.length;
      if (!total) {
        detectedModelsBox.hidden = true;
        detectedModelsSearchWrap.hidden = true;
        detectedCount.textContent = "";
        detectedList.replaceChildren();
        return;
      }
      const tokens = tokenizeModelQuery(detectedModelsSearch.value);
      const filtered = tokens.length ? state.detectedModelEntries.filter(
        (entry) => matchesModelTokens(tokens, entry.displayName, entry.rawId, entry.rawName, entry.rawModel)
      ) : state.detectedModelEntries;
      detectedCount.textContent = tokens.length ? "(匹配 " + filtered.length + " / " + total + ")" : "(" + total + ")";
      if (!filtered.length) {
        const empty = node("li", "未找到匹配的模型");
        empty.className = "detected-models-empty";
        detectedList.replaceChildren(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const entry of filtered) {
        const row = document.createElement("li");
        row.className = "detected-model-row";
        const nameEl = node("span", entry.displayName);
        nameEl.className = "detected-model-name";
        nameEl.title = entry.displayName;
        const copyBtn = document.createElement("button");
        copyBtn.type = "button";
        copyBtn.className = "quiet-button icon-button detected-model-copy";
        copyBtn.title = "复制模型 ID";
        copyBtn.setAttribute("aria-label", "复制模型 ID " + entry.displayName);
        window.modelcatVisuals?.setIcon(copyBtn, "copy");
        copyBtn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void (async () => {
            const copied = await copyTextWithFallback(entry.displayName);
            if (!copied) {
              actions.confirmChange("复制失败，请手动复制 " + entry.displayName);
              return;
            }
            const prevTimer = state.detectedCopyTimers.get(copyBtn);
            if (prevTimer) window.clearTimeout(prevTimer);
            copyBtn.dataset.copied = "true";
            copyBtn.title = "已复制";
            window.modelcatVisuals?.setIcon(copyBtn, "check");
            actions.confirmChange("已复制模型 ID");
            const timer = window.setTimeout(() => {
              if (!copyBtn.isConnected) return;
              delete copyBtn.dataset.copied;
              copyBtn.title = "复制模型 ID";
              window.modelcatVisuals?.setIcon(copyBtn, "copy");
            }, 1600);
            state.detectedCopyTimers.set(copyBtn, timer);
          })();
        });
        row.append(nameEl, copyBtn);
        frag.append(row);
      }
      detectedList.replaceChildren(frag);
    }
    function resetDetectedModels() {
      state.detectedModelEntries = [];
      state.detectedSearchSuppressNextCancel = false;
      detectedModelsSearch.value = "";
      detectedModelsSearchWrap.hidden = true;
      detectedModelsBox.hidden = true;
      detectedCount.textContent = "";
      detectedList.replaceChildren();
    }
    function populateDetectedModels(connection, detectedModels) {
      resetDetectedModels();
      if (!detectedModels.length) return;
      state.detectedModelEntries = detectedModels.map((m) => ({
        displayName: displayModelName(connection, m),
        rawId: m.id || "",
        rawName: m.name || "",
        rawModel: m.model || ""
      }));
      detectedModelsSearchWrap.hidden = state.detectedModelEntries.length <= 6;
      detectedModelsBox.hidden = false;
      renderDetectedModels();
    }
    detectedModelsSearch.addEventListener("input", () => renderDetectedModels());
    detectedModelsSearch.addEventListener("search", () => renderDetectedModels());
    detectedModelsSearch.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === "Escape" && detectedModelsSearch.value !== "") {
        state.detectedSearchSuppressNextCancel = true;
        window.setTimeout(() => {
          state.detectedSearchSuppressNextCancel = false;
        }, 0);
        event.preventDefault();
        event.stopPropagation();
        detectedModelsSearch.value = "";
        renderDetectedModels();
      }
    });
    function openTypePicker(trigger = null, group = "root") {
      actions.cancelActiveOAuth();
      state.editing = "";
      state.drawerCategory = "";
      state.pickerReturnGroup = "";
      form.reset();
      openWizard(trigger || addConnectionBtn);
      if (typePicker) typePicker.hidden = false;
      if (backToPickerBtn) backToPickerBtn.hidden = true;
      form.hidden = true;
      resetDetectedModels();
      showPickerView(group);
    }
    function openAdd(category = "cat_platform", trigger = null, fromPicker = false) {
      if (category === "picker") {
        openTypePicker(trigger, "root");
        return;
      }
      if (category === "picker:oauth") {
        openTypePicker(trigger, "oauth");
        return;
      }
      if (category === "picker:api_key") {
        openTypePicker(trigger, "api_key");
        return;
      }
      actions.cancelActiveOAuth();
      state.editing = "";
      state.drawerCategory = category === "cat_platform" || category === "agy" || category === "codex" || category === "claude" || category === "official_api" || category === "custom" || category === "ollama" ? category : "custom";
      state.pickerReturnGroup = fromPicker ? typeof fromPicker === "string" ? fromPicker === "oauth" || fromPicker === "api_key" || fromPicker === "root" ? fromPicker : "root" : pickerGroupForCategory(category) : "";
      form.hidden = true;
      form.reset();
      if (typePicker) typePicker.hidden = true;
      if (backToPickerBtn) backToPickerBtn.hidden = !state.pickerReturnGroup;
      resetDetectedModels();
      enabledInput.checked = true;
      openWizard(trigger || addConnectionBtn);
      let initialFocus = labelInput;
      if (category === "official_api") {
        wizardTitle.textContent = "添加官方 API Key";
        window.modelcatVisuals?.setIcon(wizardTitle, "key");
        actions.populateNetworkPolicy(null, "inherit_workspace", true);
        actions.applyOfficialProvider("openai");
        initialFocus = keyInput;
      } else if (category === "agy") {
        wizardTitle.textContent = "添加 Antigravity 账号";
        window.modelcatVisuals?.setIcon(wizardTitle, "shield");
        actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
        actions.setAgyAuth("antigravity");
        if (!state.catRelayPrefetched || !state.catRelayConfig) {
          void actions.prefetchCatRelayReady(true);
        }
      } else if (category === "codex") {
        wizardTitle.textContent = "添加 Codex 账号";
        window.modelcatVisuals?.setIcon(wizardTitle, "terminal");
        authSelect.value = "oauth";
        protocolSelect.value = "responses";
        actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
        actions.updateProtocol();
        if (!state.catRelayPrefetched || !state.catRelayConfig) {
          void actions.prefetchCatRelayReady(true);
        }
      } else if (category === "claude") {
        wizardTitle.textContent = "添加 Claude 账号";
        window.modelcatVisuals?.setIcon(wizardTitle, "sparkle");
        authSelect.value = "claude_oauth";
        protocolSelect.value = "messages";
        labelInput.value = "Claude 账号";
        actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
        actions.updateProtocol();
        if (!state.catRelayPrefetched || !state.catRelayConfig) {
          void actions.prefetchCatRelayReady(true);
        }
      } else if (category === "cat_platform") {
        wizardTitle.textContent = "添加 CAT 平台来源";
        window.modelcatVisuals?.setIcon(wizardTitle, "gateway");
        authSelect.value = "cat_platform";
        protocolSelect.value = "cat_platform";
        labelInput.value = "CAT 平台";
        const initialCatBase = state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
        baseInput.value = initialCatBase;
        actions.populateNetworkPolicy(null, "direct", false);
        actions.setCatKeyMode("global");
        const seq = state.formSessionSeq;
        void actions.prefetchCatRelayReady(false).then(() => {
          if (wizard.open && !state.editing && state.drawerCategory === "cat_platform" && state.formSessionSeq === seq) {
            const currentBase = baseInput.value.trim();
            if ((!currentBase || currentBase === initialCatBase || currentBase === DEFAULT_CAT_GATEWAY_URL) && state.catRelayConfig?.effective_gateway_url) {
              baseInput.value = state.catRelayConfig.effective_gateway_url;
            }
            actions.updateProtocol();
          }
        });
      } else if (category === "ollama") {
        wizardTitle.textContent = "添加本地模型";
        window.modelcatVisuals?.setIcon(wizardTitle, "chip");
        authSelect.value = "key";
        protocolSelect.value = "ollama";
        labelInput.value = "本地模型";
        baseInput.value = "http://127.0.0.1:11434";
        actions.populateNetworkPolicy(null, "direct", false);
        actions.updateProtocol();
      } else {
        wizardTitle.textContent = "添加自定义兼容接口";
        window.modelcatVisuals?.setIcon(wizardTitle, "cloud");
        authSelect.value = "key";
        protocolSelect.value = "chat_completions";
        actions.populateNetworkPolicy(null, "inherit_workspace", true);
        actions.updateProtocol();
      }
      form.hidden = false;
      actions.focusDrawerField(initialFocus);
    }
    function openForm(connection, trigger) {
      actions.cancelActiveOAuth();
      form.hidden = true;
      state.pickerReturnGroup = "";
      if (typePicker) typePicker.hidden = true;
      if (backToPickerBtn) backToPickerBtn.hidden = true;
      form.reset();
      openWizard(trigger);
      state.editing = connection.id;
      let matchedOfficial = null;
      if (isCatPlatform(connection)) {
        state.drawerCategory = "cat_platform";
        authSelect.value = "cat_platform";
        state.drawerCatKeyMode = connection.cat_key_mode === "override" ? "override" : "global";
        if (catKeyModeSegmented) {
          for (const btn of catKeyModeSegmented.querySelectorAll(
            "button[data-cat-key-mode]"
          )) {
            btn.setAttribute("aria-pressed", String(btn.dataset.catKeyMode === state.drawerCatKeyMode));
          }
        }
      } else if (isAntigravity(connection)) {
        state.drawerCategory = "agy";
        authSelect.value = "antigravity";
      } else if (isClaudeOauth(connection)) {
        state.drawerCategory = "claude";
        authSelect.value = "claude_oauth";
      } else if (isCodexOauth(connection)) {
        state.drawerCategory = "codex";
        authSelect.value = "oauth";
      } else if (isLocalModelConnection(connection)) {
        state.drawerCategory = "ollama";
        authSelect.value = "key";
      } else if (matchedOfficial = matchOfficialApiPreset(connection.base, connection.protocol)) {
        state.drawerCategory = "official_api";
        state.drawerOfficialProvider = matchedOfficial.provider;
        authSelect.value = isGeminiKey(connection) ? "gemini_api_key" : "key";
      } else if (isGeminiKey(connection)) {
        state.drawerCategory = "custom";
        authSelect.value = "gemini_api_key";
      } else {
        state.drawerCategory = "custom";
        authSelect.value = "key";
      }
      labelInput.value = connection.label;
      baseInput.value = connection.base || matchedOfficial?.base || "";
      protocolSelect.value = connection.protocol;
      enabledInput.checked = connection.enabled !== false;
      actions.populateNetworkPolicy(
        connection.network_policy,
        isAntigravity(connection) ? "dedicated_proxy" : "inherit_workspace",
        true,
        Boolean(connection.has_cat_relay_key)
      );
      const detectedModels = visibleConnectionModels(connection);
      populateDetectedModels(connection, detectedModels);
      wizardTitle.textContent = "编辑 " + connection.label;
      window.modelcatVisuals?.setIcon(wizardTitle, protocolInfo(connection).icon);
      actions.updateProtocol();
      form.hidden = false;
      actions.focusDrawerField(labelInput);
    }
    function cancelWaitSave() {
      if (state.waitSaveController) {
        state.waitSaveController.abort();
        state.waitSaveController = null;
      }
      const waitEl = byId("connection-wait");
      if (waitEl) waitEl.hidden = true;
    }
    wizard.addEventListener(
      "cancel",
      (event) => {
        if (state.detectedSearchSuppressNextCancel || document.activeElement === detectedModelsSearch && detectedModelsSearch.value !== "") {
          event.preventDefault();
          event.stopImmediatePropagation();
          state.detectedSearchSuppressNextCancel = false;
          if (detectedModelsSearch.value !== "") {
            detectedModelsSearch.value = "";
            renderDetectedModels();
          }
        }
      },
      true
    );
    function finishForm(restoreFocus) {
      const origin = state.wizardTrigger?.isConnected ? state.wizardTrigger : actions.rowSummary(state.editing) || addConnectionBtn;
      state.savingConnection = false;
      drawerCatQuickSave.disabled = false;
      baseInput.readOnly = false;
      form.reset();
      resetDetectedModels();
      actions.syncKeyToggle();
      actions.syncDrawerCatQuickKeyToggle();
      state.editing = "";
      state.pickerReturnGroup = "";
      agySecretHint.hidden = true;
      if (typePicker) typePicker.hidden = true;
      if (pickerLevel1) pickerLevel1.hidden = false;
      if (pickerOauth) pickerOauth.hidden = true;
      if (pickerApiKey) pickerApiKey.hidden = true;
      if (backToPickerBtn) backToPickerBtn.hidden = true;
      if (restoreFocus && origin) origin.focus({ preventScroll: true });
    }
    if (addConnectionBtn) {
      addConnectionBtn.onclick = () => {
        const meta = TOOLBAR_ACTION_META[state.source] || TOOLBAR_ACTION_META.all;
        if (meta.category === "picker") openTypePicker(addConnectionBtn, "root");
        else if (meta.category === "picker:oauth") openTypePicker(addConnectionBtn, "oauth");
        else if (meta.category === "picker:api_key") openTypePicker(addConnectionBtn, "api_key");
        else openAdd(meta.category, addConnectionBtn);
      };
    }
    typePicker?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (target.closest("[data-picker-back]")) {
        const prevGroup = pickerOauth && !pickerOauth.hidden ? "oauth" : pickerApiKey && !pickerApiKey.hidden ? "api_key" : "";
        showPickerView("root", prevGroup ? '[data-pick-group="' + prevGroup + '"]' : "");
        return;
      }
      const groupCard = target.closest("[data-pick-group]");
      if (groupCard) {
        showPickerView(groupCard.dataset.pickGroup);
        return;
      }
      const card = target.closest("[data-pick-category]");
      if (!card) return;
      const cat = card.dataset.pickCategory || "";
      openAdd(cat, state.wizardTrigger || addConnectionBtn, pickerGroupForCategory(cat));
    });
    if (backToPickerBtn) {
      backToPickerBtn.onclick = () => openTypePicker(
        state.wizardTrigger || addConnectionBtn,
        state.pickerReturnGroup === "oauth" || state.pickerReturnGroup === "api_key" ? state.pickerReturnGroup : "root"
      );
    }
    async function saveWhenReachable(endpoint, payload, sessionSeq) {
      if (!state.api) return null;
      cancelWaitSave();
      const controller = new AbortController();
      state.waitSaveController = controller;
      const { signal } = controller;
      stopWaiting.onclick = () => controller.abort();
      let probe = false;
      let probeAttempt = 0;
      const deadline = Date.now() + LOCAL_SAVE_POLL_MAX_MS;
      try {
        for (; ; ) {
          if (signal.aborted || sessionSeq !== state.formSessionSeq) return null;
          if (probe && Date.now() >= deadline) {
            throw new Error("等待本地服务超时，请确认服务已启动后重试");
          }
          try {
            if (!probe) {
              const saved = await state.api(endpoint, payload, signal);
              if (signal.aborted) return null;
              return saved;
            }
            await state.api(endpoint + "?probe_only=true", payload, signal);
            signal.throwIfAborted();
            if (sessionSeq !== state.formSessionSeq) return null;
            waitNotice.hidden = true;
            probe = false;
            probeAttempt = 0;
          } catch (error) {
            if (signal.aborted || sessionSeq !== state.formSessionSeq || isAbortError(error)) {
              return null;
            }
            const apiErr = asApiError(error);
            if (!actions.isInDesktop() || apiErr.code !== "local_service_unreachable") throw error;
            probe = true;
            probeAttempt += 1;
            if (Date.now() >= deadline) {
              throw new Error("等待本地服务超时，请确认服务已启动后重试");
            }
            waitNotice.hidden = false;
            stopWaiting.disabled = false;
            const backoffMs = Math.min(
              15e3,
              Math.round(2e3 * Math.pow(1.5, Math.min(probeAttempt - 1, 6)))
            );
            await actions.waitWhileAwake(backoffMs, deadline, signal);
          }
        }
      } catch (error) {
        if (!signal.aborted && sessionSeq === state.formSessionSeq && !isAbortError(error)) {
          throw error;
        }
        return null;
      } finally {
        if (state.waitSaveController === controller) {
          state.waitSaveController = null;
          stopWaiting.onclick = null;
          waitNotice.hidden = true;
        }
      }
    }
    form.onsubmit = (event) => {
      event.preventDefault();
      if (state.deviceAttempt || state.antigravityAttempt || state.claudeAttempt || state.savingConnection) {
        return;
      }
      if (!actions.validatePolicyBeforeSubmit()) return;
      const catPlatform = authSelect.value === "cat_platform" || protocolSelect.value === "cat_platform";
      const isOllamaProto = !catPlatform && protocolSelect.value === "ollama";
      const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
      const local = isOllamaProto || !catPlatform && state.drawerCategory === "ollama";
      const agy = !catPlatform && !local && authSelect.value === "antigravity";
      const codexOauth = !catPlatform && !local && authSelect.value === "oauth";
      const claudeOauth = !catPlatform && !local && authSelect.value === "claude_oauth";
      if (agy && !state.editing) {
        if (!agySecretHint.hidden) return;
        void actions.authorizeAntigravity();
        return;
      }
      if (codexOauth && !state.editing) {
        void actions.authorizeDevice();
        return;
      }
      if (claudeOauth && !state.editing) {
        void actions.authorizeClaude();
        return;
      }
      const sessionSeq = state.formSessionSeq;
      const wasEditing = Boolean(state.editing);
      const submit = event.submitter instanceof HTMLButtonElement ? event.submitter : submitConnection;
      void actions.run(submit, formError, async () => {
        if (!state.api) return;
        const endpoint = state.editing ? "/api/connections/" + state.editing : "/api/connections";
        const label = labelInput.value.trim();
        const protocol = catPlatform ? "cat_platform" : agy ? "antigravity" : claudeOauth ? "messages" : authSelect.value === "gemini_api_key" && state.drawerCategory !== "custom" ? "gemini_api_key" : protocolSelect.value;
        const initialLabel = submit.textContent;
        state.savingConnection = true;
        actions.updateProtocol();
        submit.textContent = codexOauth || agy || claudeOauth ? "正在保存…" : catPlatform ? "正在读取模型并保存…" : "正在验证并保存…";
        try {
          let value;
          if (catPlatform) {
            const payload = {
              label,
              base: baseInput.value.trim(),
              protocol: "cat_platform",
              cat_key_mode: state.drawerCatKeyMode,
              key: state.drawerCatKeyMode === "override" ? keyInput.value : ""
            };
            if (state.editing) payload.enabled = enabledInput.checked;
            value = await state.api(endpoint, payload);
          } else if (codexOauth) {
            const nextPolicy = actions.readNetworkPolicy();
            const orig = state.connections.find((c) => c.id === state.editing);
            const policyChanged = JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) || orig?.enabled !== false !== enabledInput.checked;
            if (policyChanged) {
              const codexPayload = {
                label,
                protocol: "responses",
                network_policy: nextPolicy,
                enabled: enabledInput.checked
              };
              value = await state.api(endpoint, codexPayload);
            } else {
              value = await state.api(endpoint + "/rename", { label });
            }
          } else if (claudeOauth) {
            const nextPolicy = actions.readNetworkPolicy();
            const orig = state.connections.find((c) => c.id === state.editing);
            const policyChanged = JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) || orig?.enabled !== false !== enabledInput.checked;
            if (policyChanged) {
              const claudePayload = {
                label,
                protocol: "messages",
                network_policy: nextPolicy,
                enabled: enabledInput.checked
              };
              value = await state.api(endpoint, claudePayload);
            } else {
              value = await state.api(endpoint + "/rename", { label });
            }
          } else if (agy) {
            const agyPayload = {
              label,
              protocol: "antigravity",
              network_policy: actions.readNetworkPolicy(),
              enabled: enabledInput.checked
            };
            value = await state.api(endpoint, agyPayload);
          } else {
            const payload = {
              label,
              base: baseInput.value.trim(),
              protocol,
              key: isOllamaProto ? "" : keyInput.value
            };
            if (!isOllamaProto && !isLoopback) {
              payload.network_policy = actions.readNetworkPolicy();
            }
            if (state.editing) payload.enabled = enabledInput.checked;
            value = await saveWhenReachable(endpoint, payload, sessionSeq);
          }
          if (!value) return;
          if (value.id) {
            state.catSummarySeq++;
            state.catAccountSummaries.delete(value.id);
            actions.clearRenderedCatSummaryPills(value.id);
          }
          const savedVisibleCount = visibleConnectionModels(value).length;
          const savedCountText = isCatPlatform(value) && savedVisibleCount === 0 ? "暂无可用模型" : savedVisibleCount + " 个模型";
          if (sessionSeq !== state.formSessionSeq) {
            await actions.refreshAsync();
            actions.confirmChange(
              (wasEditing ? "已保存 " : "已添加 ") + value.label + "（" + savedCountText + "）"
            );
            return;
          }
          await state.connectionPanel.close(false);
          await actions.refreshAsync();
          actions.confirmChange(
            (wasEditing ? "已保存 " : "已添加 ") + value.label + "（" + savedCountText + "）"
          );
          (actions.rowSummary(value.id) || addConnectionBtn)?.focus();
        } finally {
          if (sessionSeq === state.formSessionSeq) {
            state.savingConnection = false;
            submit.textContent = initialLabel;
            actions.updateProtocol();
          }
        }
      });
    };
    actions.renderDetectedModels = renderDetectedModels;
    actions.resetDetectedModels = resetDetectedModels;
    actions.populateDetectedModels = populateDetectedModels;
    actions.openTypePicker = openTypePicker;
    actions.openAdd = openAdd;
    actions.openForm = openForm;
    actions.cancelWaitSave = cancelWaitSave;
    actions.finishForm = finishForm;
  }

  // connections/trial-picker.ts
  function registerTrialPicker(ctx) {
    const { dom, state, actions } = ctx;
    const {
      trialDrawer,
      promptField,
      detailsPopover,
      trialPickerWrap,
      trialModelBar,
      trialPickerTrigger,
      trialPickerName,
      trialPickerSource,
      trialPickerPanel,
      trialPickerSearch,
      trialPickerResults,
      trialDestinationTrigger,
      clientConnectDrawer
    } = dom;
    function closeTrialPicker(restoreFocus = false) {
      const wasOpen = !trialPickerPanel.hidden;
      trialPickerPanel.hidden = true;
      trialPickerResults.style.maxHeight = "";
      trialPickerTrigger.setAttribute("aria-expanded", "false");
      trialDestinationTrigger.setAttribute("aria-expanded", "false");
      trialPickerSearch.removeAttribute("aria-activedescendant");
      state.trialPickerActiveIndex = -1;
      const opener = state.trialPickerOpener;
      state.trialPickerOpener = null;
      if (wasOpen && restoreFocus) {
        const target = opener && opener.isConnected && !opener.disabled ? opener : trialPickerTrigger;
        if (!target.disabled) target.focus({ preventScroll: true });
      }
    }
    function fallbackClientIdForModel(modelId, choice) {
      const publicByRoute = new Map(
        Object.entries(state.localAliases).map(([name, route]) => [route, name])
      );
      const pooledNames = new Set(
        Object.entries(state.localAliases).filter(([name, route]) => route === "pool/" + name).map(([name]) => name)
      );
      if (choice?.protocol === "cat_platform") {
        return choice.cliModel || modelId;
      }
      return publicByRoute.get(modelId) || (choice?.name && pooledNames.has(choice.name) ? choice.name : choice?.cliModel || modelId);
    }
    function choiceForModel(id) {
      for (const connection of state.connections) {
        const model = (connection.models || []).find((item) => item.id === id);
        if (model) {
          const filterBucket = sourceFilterForConnection(connection);
          if (isCatPlatform(connection)) {
            const shownName = displayModelName(connection, model);
            const isFree = model.source === "self_free";
            let tag = isFree ? "自用" : "CAT 付费";
            if (!isFree) {
              const cur = model.currency || "USD";
              const inp = formatMicrosPrice(model.ask_input_micros_per_m, cur);
              const out = formatMicrosPrice(model.ask_output_micros_per_m, cur);
              if (inp && out) tag = "CAT 付费 " + inp + "/" + out;
            }
            const cleanLabel2 = shownName + " (" + tag + ")";
            return {
              name: cleanLabel2,
              rawName: shownName,
              source: connection.label,
              label: cleanLabel2,
              protocol: connection.protocol,
              wire: model.wire || "",
              catSource: model.source || "market_paid",
              badgeText: tag,
              badgeTone: isFree ? "free" : "paid",
              cliModel: model.cli_model || "",
              connectionId: connection.id,
              sourceFilter: filterBucket,
              routeScope: model.route_scope || "",
              bareModel: model.bare_model || "",
              releaseDate: model.release_date || ""
            };
          }
          const connLabel = String(connection.label || "").trim();
          const cleanLabel = connLabel ? model.name + " (" + connLabel + ")" : model.name;
          return {
            name: model.name,
            rawName: model.name,
            source: connection.label,
            label: cleanLabel,
            protocol: connection.protocol,
            wire: connection.wire || "",
            cliModel: model.cli_model || "",
            connectionId: connection.id,
            sourceFilter: filterBucket,
            routeScope: model.route_scope || "",
            bareModel: model.bare_model || "",
            releaseDate: model.release_date || ""
          };
        }
      }
      return void 0;
    }
    function hasSelectableTrialModels() {
      return state.localModels.length > 0;
    }
    function resolveTrialSelectedModel() {
      if (state.trialSelectedModel && state.localModels.includes(state.trialSelectedModel)) {
        return state.trialSelectedModel;
      }
      const saved = readStorageItem(TRIAL_LAST_MODEL_KEY);
      if (saved && state.localModels.includes(saved)) {
        state.trialSelectedModel = saved;
        return saved;
      }
      const fallback = state.localModels[0] || "";
      state.trialSelectedModel = fallback;
      return fallback;
    }
    function activeTrialModelId() {
      if (state.debugTarget?.id && (state.testing || state.localModels.includes(state.debugTarget.id))) {
        return state.debugTarget.id;
      }
      return resolveTrialSelectedModel();
    }
    function trialPickerOptions() {
      return [...trialPickerResults.querySelectorAll(".trial-model-option")];
    }
    function setTrialPickerActiveIndex(nextIndex, scrollIntoView = true) {
      const options = trialPickerOptions();
      if (!options.length) {
        state.trialPickerActiveIndex = -1;
        trialPickerSearch.removeAttribute("aria-activedescendant");
        return;
      }
      const clamped = (nextIndex % options.length + options.length) % options.length;
      state.trialPickerActiveIndex = clamped;
      for (let i = 0; i < options.length; i++) {
        options[i].toggleAttribute("data-active", i === clamped);
      }
      const activeOption = options[clamped];
      trialPickerSearch.setAttribute("aria-activedescendant", activeOption.id);
      if (scrollIntoView) activeOption.scrollIntoView({ block: "nearest" });
    }
    function sizeTrialPickerPanel() {
      if (trialPickerPanel.hidden) return;
      const drawerBottom = trialDrawer.getBoundingClientRect().bottom;
      const resultsTop = trialPickerResults.getBoundingClientRect().top;
      if (!drawerBottom || !resultsTop) return;
      const available = Math.floor(drawerBottom - resultsTop - 22);
      const maxHeight = Math.max(96, Math.min(336, available));
      trialPickerResults.style.maxHeight = maxHeight + "px";
    }
    function refreshTrialPicker(preferSelected = false) {
      if (trialPickerPanel.hidden) return;
      const previousActiveId = preferSelected ? "" : trialPickerOptions()[state.trialPickerActiveIndex]?.dataset.value || "";
      const rawQuery = trialPickerSearch.value.trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
      const selectedId = activeTrialModelId();
      const groups = /* @__PURE__ */ new Map();
      for (const modelId of state.localModels) {
        if (!modelId) continue;
        const choice = choiceForModel(modelId);
        const rawName = choice?.rawName || choice?.name || modelId;
        const src = choice?.source || "可用模型";
        const badgeText = choice?.badgeText || "";
        const clientId = fallbackClientIdForModel(modelId, choice);
        const labelText = choice?.label || modelId;
        const catHint = choice?.catSource === "self_free" ? "云端自用（不扣余额）" : choice?.catSource ? "云端计费（按量计费）" : "";
        if (tokens.length) {
          const haystack = [modelId, clientId, labelText, rawName, src, badgeText, catHint].join(" ").toLowerCase();
          if (!tokens.every((token) => haystack.includes(token))) continue;
        }
        let listForSrc = groups.get(src);
        if (!listForSrc) {
          listForSrc = [];
          groups.set(src, listForSrc);
        }
        listForSrc.push({
          id: modelId,
          rawName,
          source: src,
          badgeText,
          badgeTone: choice?.badgeTone
        });
      }
      const content = document.createDocumentFragment();
      let optionSeq = 0;
      let selectedOptionIndex = -1;
      let preservedActiveIndex = -1;
      for (const [src, models] of groups) {
        models.sort((a, b) => {
          const ca = choiceForModel(a.id);
          const cb = choiceForModel(b.id);
          return compareModelsByReleaseDate(ca?.releaseDate, cb?.releaseDate, a.rawName, b.rawName);
        });
        const group = document.createElement("div");
        group.className = "trial-model-group";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", src);
        const head = document.createElement("div");
        head.className = "trial-model-group-head";
        const title = document.createElement("span");
        title.textContent = src;
        const count = document.createElement("span");
        count.className = "trial-model-group-count";
        count.textContent = String(models.length);
        head.append(title, count);
        group.append(head);
        for (const model of models) {
          const isSelected = model.id === selectedId;
          if (isSelected) selectedOptionIndex = optionSeq;
          if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
          const item = document.createElement("button");
          item.type = "button";
          item.tabIndex = -1;
          item.className = "trial-model-option";
          item.id = "trial-model-opt-" + optionSeq;
          item.setAttribute("role", "option");
          item.dataset.value = model.id;
          item.setAttribute("aria-selected", String(isSelected));
          optionSeq++;
          const nameEl = document.createElement("span");
          nameEl.className = "trial-model-option-name";
          nameEl.textContent = model.rawName;
          const metaEl = document.createElement("span");
          metaEl.className = "trial-model-option-meta";
          if (model.badgeText) {
            const badgeEl = document.createElement("span");
            badgeEl.className = "trial-model-badge";
            if (model.badgeTone) badgeEl.dataset.tone = model.badgeTone;
            badgeEl.textContent = model.badgeText;
            metaEl.append(badgeEl);
          }
          const checkEl = document.createElement("span");
          checkEl.className = "trial-model-check";
          checkEl.setAttribute("aria-hidden", "true");
          if (isSelected) checkEl.textContent = "✓";
          metaEl.append(checkEl);
          item.append(nameEl, metaEl);
          group.append(item);
        }
        content.append(group);
      }
      if (!groups.size) {
        const empty = document.createElement("p");
        empty.className = "trial-model-empty";
        empty.textContent = "没有匹配的模型";
        content.append(empty);
      }
      trialPickerResults.replaceChildren(content);
      sizeTrialPickerPanel();
      if (!optionSeq) {
        setTrialPickerActiveIndex(-1, false);
        return;
      }
      const targetIdx = preservedActiveIndex >= 0 ? preservedActiveIndex : (preferSelected || !tokens.length) && selectedOptionIndex >= 0 ? selectedOptionIndex : 0;
      setTrialPickerActiveIndex(targetIdx, preferSelected);
    }
    function openTrialPicker(opener) {
      if (state.testing || !hasSelectableTrialModels()) return;
      if (actions.isTrialDetailsPopoverOpen()) {
        try {
          detailsPopover.hidePopover();
        } catch {
        }
      }
      if (!trialPickerPanel.hidden) {
        closeTrialPicker(true);
        return;
      }
      state.trialPickerOpener = opener;
      trialPickerSearch.value = "";
      trialPickerPanel.hidden = false;
      trialPickerTrigger.setAttribute("aria-expanded", "true");
      trialDestinationTrigger.setAttribute("aria-expanded", "true");
      refreshTrialPicker(true);
      trialPickerSearch.focus({ preventScroll: true });
    }
    function selectTrialModel(id) {
      if (state.testing || !id) return;
      if (!state.localModels.includes(id)) return;
      state.trialSelectedModel = id;
      writeStorageItem(TRIAL_LAST_MODEL_KEY, id);
      state.debugTarget = { id, ...choiceForModel(id) };
      actions.updateTrialModel();
      closeTrialPicker(false);
      promptField.focus({ preventScroll: true });
    }
    function syncTrialPickerTrigger(id, choice, hasAnyModel) {
      const disabled = state.testing || !hasAnyModel;
      trialPickerTrigger.disabled = disabled;
      trialDestinationTrigger.disabled = disabled;
      if (disabled) closeTrialPicker(false);
      if (!hasAnyModel) {
        trialPickerName.textContent = "暂无可用模型";
        trialPickerSource.textContent = "";
        trialPickerSource.hidden = true;
        trialPickerTrigger.title = "暂无可用模型";
        trialDestinationTrigger.title = "";
        return;
      }
      const shownName = choice?.rawName || choice?.name || id || "选择模型";
      const srcText = choice?.source || "";
      trialPickerName.textContent = shownName;
      trialPickerSource.textContent = srcText;
      trialPickerSource.hidden = !srcText;
      trialPickerTrigger.title = srcText ? shownName + " " + srcText : shownName;
      trialDestinationTrigger.title = disabled ? "" : "点击切换调试模型";
    }
    const trialModelLabel = trialModelBar.querySelector(
      'label[for="trial-model-picker-trigger"]'
    );
    const preventTrialPickerBlurWhileOpen = (event) => {
      if (!trialPickerPanel.hidden) event.preventDefault();
    };
    trialPickerTrigger.addEventListener("mousedown", preventTrialPickerBlurWhileOpen);
    trialModelLabel?.addEventListener("mousedown", preventTrialPickerBlurWhileOpen);
    trialDestinationTrigger.addEventListener("mousedown", preventTrialPickerBlurWhileOpen);
    trialPickerTrigger.onclick = () => openTrialPicker(trialPickerTrigger);
    trialDestinationTrigger.onclick = () => openTrialPicker(trialDestinationTrigger);
    trialPickerSearch.oninput = () => refreshTrialPicker(false);
    trialPickerResults.onclick = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".trial-model-option");
      if (!item || !item.dataset.value) return;
      selectTrialModel(item.dataset.value);
    };
    trialPickerResults.addEventListener("pointermove", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".trial-model-option");
      if (!item) return;
      const idx = trialPickerOptions().indexOf(item);
      if (idx >= 0 && idx !== state.trialPickerActiveIndex) {
        setTrialPickerActiveIndex(idx, false);
      }
    });
    trialPickerPanel.addEventListener("keydown", (event) => {
      if (trialPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setTrialPickerActiveIndex(state.trialPickerActiveIndex + 1, true);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setTrialPickerActiveIndex(
          state.trialPickerActiveIndex < 0 ? 0 : state.trialPickerActiveIndex - 1,
          true
        );
        return;
      }
      if (event.key === "Home" && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
        event.preventDefault();
        setTrialPickerActiveIndex(0, true);
        return;
      }
      if (event.key === "End" && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
        event.preventDefault();
        const opts = trialPickerOptions();
        if (opts.length) setTrialPickerActiveIndex(opts.length - 1, true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const opts = trialPickerOptions();
        const picked = opts[state.trialPickerActiveIndex] || opts[0];
        if (picked?.dataset.value) selectTrialModel(picked.dataset.value);
      }
    });
    trialDrawer.addEventListener("pointerdown", (event) => {
      if (trialPickerPanel.hidden) return;
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (trialModelBar.contains(target) || trialDestinationTrigger.contains(target)) return;
      closeTrialPicker(false);
    });
    trialPickerWrap.addEventListener("focusout", (event) => {
      if (trialPickerPanel.hidden) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (next && !trialModelBar.contains(next) && !trialDestinationTrigger.contains(next)) {
        closeTrialPicker(false);
      }
    });
    function rebuildLocalModels() {
      state.localModels = state.rawLocalModels.filter((id) => {
        if (!id) return false;
        const choice = choiceForModel(id);
        return !isNonChatUtilityModel(id) && !isNonChatUtilityModel(choice?.rawName || "");
      });
    }
    function syncLocalCatalog(models, aliases = {}, opts = {}) {
      state.rawLocalModels = Array.isArray(models) ? models.filter(Boolean) : [];
      rebuildLocalModels();
      state.localAliases = aliases && typeof aliases === "object" ? aliases : {};
      if (typeof opts?.scopedRoutePrefixes === "boolean") {
        state.scopedRoutePrefixes = opts.scopedRoutePrefixes;
      }
      actions.updateTrialModel();
      if (clientConnectDrawer.open) {
        actions.renderClientConnectDrawer();
      }
    }
    actions.closeTrialPicker = closeTrialPicker;
    actions.fallbackClientIdForModel = fallbackClientIdForModel;
    actions.choiceForModel = choiceForModel;
    actions.hasSelectableTrialModels = hasSelectableTrialModels;
    actions.resolveTrialSelectedModel = resolveTrialSelectedModel;
    actions.activeTrialModelId = activeTrialModelId;
    actions.sizeTrialPickerPanel = sizeTrialPickerPanel;
    actions.refreshTrialPicker = refreshTrialPicker;
    actions.openTrialPicker = openTrialPicker;
    actions.selectTrialModel = selectTrialModel;
    actions.syncTrialPickerTrigger = syncTrialPickerTrigger;
    actions.rebuildLocalModels = rebuildLocalModels;
    actions.syncLocalCatalog = syncLocalCatalog;
  }

  // connections/trial.ts
  function registerTrial(ctx) {
    const { dom, state, actions } = ctx;
    const {
      trialDrawer,
      trial,
      send,
      stopTrialBtn,
      workbench,
      promptField,
      editor,
      exchange,
      reader,
      metrics,
      currentFacts,
      detailsToggle,
      detailsPopover,
      currentDetails,
      trialPickerPanel
    } = dom;
    const trialCatArt = requireById("trial-cat-art");
    for (const mascot of workbench.querySelectorAll("[data-trial-cat]")) {
      mascot.append(trialCatArt.content.cloneNode(true));
    }
    function followLatestReply() {
      if (!state.followReply || !reader.clientHeight) return;
      reader.scrollTop = reader.scrollHeight;
      state.lastReaderTop = reader.scrollTop;
    }
    function bottomGap() {
      return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
    }
    reader.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey) return;
        if (event.deltaY < 0 && reader.scrollTop > 0) state.followReply = false;
        if (event.deltaMode === 0 && event.deltaY > 0 && event.deltaY >= bottomGap()) {
          state.followReply = true;
        }
      },
      { passive: true }
    );
    reader.addEventListener("pointerdown", () => {
      state.draggingReader = true;
      state.lastReaderTop = reader.scrollTop;
    });
    window.addEventListener("pointerup", () => {
      state.draggingReader = false;
    });
    reader.addEventListener(
      "scroll",
      () => {
        const top = reader.scrollTop;
        if (state.draggingReader && top < state.lastReaderTop) state.followReply = false;
        if (top > state.lastReaderTop && bottomGap() <= 4) state.followReply = true;
        state.lastReaderTop = top;
        if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
      },
      { passive: true }
    );
    function scheduleFollow() {
      if (!state.followReply || state.followFrame) return;
      state.followFrame = requestAnimationFrame(() => {
        state.followFrame = 0;
        followLatestReply();
      });
    }
    function toggleNewState(event) {
      return "newState" in event && typeof event.newState === "string" ? event.newState : "";
    }
    function isTrialDetailsPopoverOpen() {
      try {
        return detailsPopover.matches(":popover-open");
      } catch {
        return false;
      }
    }
    function clearTrialDetailsPopoverPosition() {
      detailsPopover.style.left = "";
      detailsPopover.style.top = "";
      detailsPopover.style.right = "";
      detailsPopover.style.bottom = "";
      detailsPopover.style.width = "";
    }
    function positionTrialDetailsPopover(force = false) {
      if (!force && !isTrialDetailsPopoverOpen()) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!vw || !vh) return;
      const toggleRect = detailsToggle.getBoundingClientRect();
      const drawerRect = trialDrawer.getBoundingClientRect();
      const hasDrawerBounds = drawerRect.width > 0 && drawerRect.height > 0;
      const boundLeft = hasDrawerBounds ? Math.max(12, drawerRect.left + 16) : 12;
      const boundRight = hasDrawerBounds ? Math.min(vw - 12, drawerRect.right - 16) : vw - 12;
      const popWidth = Math.min(
        384,
        Math.max(240, hasDrawerBounds ? drawerRect.width - 32 : vw - 24),
        Math.max(160, boundRight - boundLeft),
        vw - 24
      );
      detailsPopover.style.width = `${Math.round(popWidth)}px`;
      detailsPopover.style.right = "auto";
      detailsPopover.style.bottom = "auto";
      const measuredRect = detailsPopover.getBoundingClientRect();
      const popHeight = Math.min(
        measuredRect.height || detailsPopover.offsetHeight || 160,
        Math.max(120, vh - 24)
      );
      const anchorRight = Math.min(
        toggleRect.width > 0 ? toggleRect.right : boundRight,
        boundRight
      );
      const left = Math.max(
        boundLeft,
        Math.max(12, Math.min(anchorRight - popWidth, boundRight - popWidth))
      );
      let top = (toggleRect.height > 0 ? toggleRect.bottom : 12) + 8;
      if (top + popHeight > vh - 12) {
        const aboveTop = (toggleRect.height > 0 ? toggleRect.top : vh - 12) - popHeight - 8;
        top = aboveTop >= 12 ? aboveTop : Math.max(12, vh - popHeight - 12);
      }
      top = Math.max(12, Math.min(top, Math.max(12, vh - popHeight - 12)));
      detailsPopover.style.left = `${Math.round(left)}px`;
      detailsPopover.style.top = `${Math.round(top)}px`;
    }
    detailsPopover.addEventListener("beforetoggle", (event) => {
      if (toggleNewState(event) === "open") {
        positionTrialDetailsPopover(true);
        requestAnimationFrame(() => positionTrialDetailsPopover());
      }
    });
    detailsPopover.addEventListener("toggle", (event) => {
      const nextState = toggleNewState(event);
      if (nextState === "open") {
        positionTrialDetailsPopover();
        requestAnimationFrame(() => positionTrialDetailsPopover());
      } else if (nextState === "closed") {
        clearTrialDetailsPopoverPosition();
      }
    });
    function resetTrialDetails() {
      try {
        detailsPopover.hidePopover();
      } catch {
      }
      clearTrialDetailsPopoverPosition();
      currentDetails.hidden = true;
    }
    function moveComposer(parentEl) {
      const { selectionStart, selectionEnd, selectionDirection } = promptField;
      parentEl.append(trial);
      promptField.focus({ preventScroll: true });
      promptField.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? void 0);
    }
    requireById("prompt-expand").onclick = () => {
      editor.showModal();
      moveComposer(editor);
    };
    function collapseComposer() {
      if (!editor.open) return;
      editor.close();
      moveComposer(exchange);
    }
    requireById("prompt-collapse").onclick = collapseComposer;
    editor.oncancel = (event) => {
      event.preventDefault();
      collapseComposer();
    };
    promptField.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey || event.defaultPrevented || event.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      if (!event.repeat && !send.disabled) trial.requestSubmit(send);
    });
    function abortTrialStream() {
      if (state.trialController) {
        state.trialController.abort();
        state.trialController = null;
      }
    }
    function resetTrialSession() {
      state.trialSessionSeq++;
      promptField.value = "";
      requireById("trial-sent").textContent = "";
      requireById("inference-output").textContent = "";
      requireById("inference-error").textContent = "";
      requireById("trial-limit-note").textContent = "";
      for (const value of metrics.querySelectorAll("[data-metric]")) value.textContent = "";
      metrics.hidden = true;
      state.trialRequestId = "";
      state.trialTrace = "";
      state.trialModel = "";
      workbench.dataset.phase = "idle";
      workbench.removeAttribute("data-has-output");
      resetTrialDetails();
    }
    stopTrialBtn?.addEventListener("click", () => {
      abortTrialStream();
    });
    trialDrawer.addEventListener(
      "cancel",
      (event) => {
        if (isTrialDetailsPopoverOpen() || state.trialDetailsSuppressNextCancel) {
          event.preventDefault();
          event.stopImmediatePropagation();
          state.trialDetailsSuppressNextCancel = false;
          if (isTrialDetailsPopoverOpen()) {
            try {
              detailsPopover.hidePopover();
            } catch {
            }
            detailsToggle.focus({ preventScroll: true });
          }
          return;
        }
        if (!trialPickerPanel.hidden || state.trialPickerSuppressNextCancel) {
          event.preventDefault();
          event.stopImmediatePropagation();
          state.trialPickerSuppressNextCancel = false;
          if (!trialPickerPanel.hidden) actions.closeTrialPicker(true);
        }
      },
      true
    );
    trialDrawer.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && isTrialDetailsPopoverOpen()) {
        state.trialDetailsSuppressNextCancel = true;
        setTimeout(() => {
          state.trialDetailsSuppressNextCancel = false;
        }, 0);
        return;
      }
      if (event.key === "Escape" && !trialPickerPanel.hidden) {
        state.trialPickerSuppressNextCancel = true;
        setTimeout(() => {
          state.trialPickerSuppressNextCancel = false;
        }, 0);
        event.preventDefault();
        event.stopPropagation();
        actions.closeTrialPicker(true);
      }
    });
    trialDrawer.addEventListener("keyup", (event) => {
      if (event.key === "Escape") {
        state.trialPickerSuppressNextCancel = false;
        state.trialDetailsSuppressNextCancel = false;
      }
    });
    window.addEventListener("resize", () => {
      if (!trialPickerPanel.hidden) actions.sizeTrialPickerPanel();
      if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
    });
    function finishTrial(restoreFocus) {
      state.debugTarget = void 0;
      resetTrialSession();
      updateTrialModel();
      if (restoreFocus && state.trialTrigger?.isConnected) {
        state.trialTrigger.focus({ preventScroll: true });
      }
    }
    function openModelTest(id, trigger) {
      const resolvedId = id || actions.resolveTrialSelectedModel();
      if (!resolvedId) {
        actions.confirmChange("暂无可调试的模型，请先添加模型来源");
        return;
      }
      if (state.testing && state.trialModel !== resolvedId) {
        actions.confirmChange("请等待当前回复完成后再切换模型");
        return;
      }
      if (!state.testing) resetTrialSession();
      state.trialSelectedModel = resolvedId;
      writeStorageItem(TRIAL_LAST_MODEL_KEY, resolvedId);
      state.debugTarget = { id: resolvedId, ...actions.choiceForModel(resolvedId) };
      state.trialTrigger = trigger;
      updateTrialModel();
      state.trialPanel.open();
      if (state.testing) followLatestReply();
      else reader.scrollTop = 0;
      promptField.focus({ preventScroll: true });
    }
    function openTrial(trigger = null, modelId = "") {
      openModelTest(modelId || actions.resolveTrialSelectedModel(), trigger);
    }
    function updateTrialModel(_modelId) {
      if (!state.testing && state.debugTarget && !state.localModels.includes(state.debugTarget.id)) {
        const nextId = actions.resolveTrialSelectedModel();
        state.debugTarget = nextId ? { id: nextId, ...actions.choiceForModel(nextId) } : void 0;
      }
      const id = actions.activeTrialModelId();
      const hasAnyModel = actions.hasSelectableTrialModels();
      const available = !!id && state.localModels.includes(id);
      if (state.trialModel && state.trialModel !== id && !state.testing) {
        requireById("trial-sent").textContent = "";
        requireById("inference-output").textContent = "";
        requireById("inference-error").textContent = "";
        requireById("trial-limit-note").textContent = "";
        state.trialRequestId = "";
        resetTrialDetails();
        state.trialModel = "";
        workbench.dataset.phase = "idle";
        workbench.removeAttribute("data-has-output");
        metrics.hidden = true;
      }
      if (workbench.dataset.phase === "idle") {
        requireById("inference-result-status").textContent = available ? "待发送" : "暂无可用模型";
      }
      workbench.toggleAttribute("data-ready", available);
      const choice = actions.choiceForModel(id) || state.debugTarget;
      const destinationModelEl = requireById("destination-model");
      const cleanDestinationModel = choice?.rawName || choice?.name || actions.fallbackClientIdForModel(id, choice) || "暂无可用模型";
      destinationModelEl.textContent = cleanDestinationModel;
      destinationModelEl.title = cleanDestinationModel;
      requireById("destination-source").textContent = choice?.source || "";
      const targetIcon = byId("trial-target-icon");
      if (targetIcon) {
        window.modelcatVisuals?.setIcon?.(
          targetIcon,
          choice?.sourceFilter === "local" ? "chip" : "models"
        );
      }
      actions.syncTrialPickerTrigger(id, choice, hasAnyModel);
      if (!trialPickerPanel.hidden) actions.refreshTrialPicker(false);
      send.hidden = state.testing;
      send.disabled = !available || !promptField.value.trim() || state.testing;
      if (stopTrialBtn) stopTrialBtn.hidden = !state.testing;
    }
    function updateTrialDetails() {
      if (state.trialTrace) {
        const current = state.active.find((r) => r.trace === state.trialTrace) || state.latest.find((r) => r.trace === state.trialTrace);
        if (current) {
          state.trialRequestId = current.id;
          state.trialTrace = "";
        }
      }
      if (!state.trialRequestId) return;
      const record = state.latest.find((r) => r.id === state.trialRequestId) || state.active.find((r) => r.id === state.trialRequestId);
      const fields = [
        ["请求 ID", record?.id || state.trialRequestId],
        ["HTTP 状态码", record?.http_status],
        ["输入 Token", record?.input_tokens]
      ];
      currentFacts.replaceChildren();
      for (const [label, value] of fields) {
        if (value == null) continue;
        const row = document.createElement("div");
        row.append(node("dt", label), node("dd", String(value)));
        currentFacts.append(row);
      }
      currentDetails.hidden = false;
      if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
    }
    promptField.addEventListener("input", () => {
      send.disabled = !workbench.hasAttribute("data-ready") || !promptField.value.trim() || state.testing;
    });
    trial.onsubmit = (event) => {
      event.preventDefault();
      if (state.testing || !workbench.hasAttribute("data-ready") || !promptField.value.trim()) return;
      collapseComposer();
      const output = requireById("inference-output");
      const sessionSeq = state.trialSessionSeq;
      state.testing = true;
      const controller = new AbortController();
      state.trialController = controller;
      workbench.dataset.phase = "sending";
      workbench.removeAttribute("data-has-output");
      state.trialModel = actions.activeTrialModelId();
      const prompt = promptField.value;
      promptField.value = "";
      requireById("trial-sent").textContent = prompt;
      state.followReply = true;
      for (const value of metrics.querySelectorAll("[data-metric]")) value.textContent = "";
      metrics.hidden = false;
      requireById("trial-limit-note").textContent = "";
      state.trialTrace = crypto.randomUUID();
      actions.syncTrialPickerTrigger(
        state.trialModel,
        actions.choiceForModel(state.trialModel) || state.debugTarget,
        actions.hasSelectableTrialModels()
      );
      state.trialRequestId = "";
      resetTrialDetails();
      send.hidden = true;
      if (stopTrialBtn) stopTrialBtn.hidden = false;
      const submit = event.submitter instanceof HTMLButtonElement ? event.submitter : send;
      const resultStatus = requireById("inference-result-status");
      const started = performance.now();
      resultStatus.textContent = "等待模型响应…";
      output.textContent = "";
      followLatestReply();
      void actions.run(submit, byId("inference-error"), async () => {
        if (!state.api) return;
        try {
          const timing = await state.api(
            "/api/inference/test",
            { model: state.trialModel, prompt, trace: state.trialTrace, stream: true },
            controller.signal,
            (response) => readTrialResponse(
              response,
              output,
              started,
              () => {
                resultStatus.textContent = "正在接收回复…";
              },
              scheduleFollow
            )
          );
          if (sessionSeq !== state.trialSessionSeq) return;
          workbench.toggleAttribute("data-has-output", Boolean(output.textContent));
          workbench.dataset.phase = timing.incomplete ? "failed" : "done";
          resultStatus.textContent = timing.incomplete ? timing.limited ? "输出未完成（已达上限）" : "输出未完成" : "已完成";
          requireById("trial-limit-note").textContent = timing.limited ? "已达输出上限" : timing.incomplete && timing.incompleteReason ? "未完成原因：" + timing.incompleteReason : "";
          const totalEl = metrics.querySelector('[data-metric="total"]');
          const firstEl = metrics.querySelector('[data-metric="first"]');
          const perTokenEl = metrics.querySelector('[data-metric="perToken"]');
          const outputEl = metrics.querySelector('[data-metric="output"]');
          if (totalEl) totalEl.textContent = duration(timing.total);
          if (firstEl) firstEl.textContent = timing.first == null ? "—" : duration(timing.first);
          if (perTokenEl) {
            perTokenEl.textContent = timing.perToken == null ? "—" : timing.perToken.toFixed(1) + " ms";
          }
          if (outputEl) {
            outputEl.textContent = (timing.tokens ?? "—") + " / " + (timing.limit || "默认");
          }
        } catch (error) {
          if (sessionSeq !== state.trialSessionSeq) return;
          if (controller.signal.aborted || isAbortError(error)) {
            const hasOutput = Boolean(output.textContent);
            workbench.toggleAttribute("data-has-output", hasOutput);
            workbench.dataset.phase = "stopped";
            resultStatus.textContent = "已停止生成";
            if (!promptField.value && !hasOutput) promptField.value = prompt;
            return;
          }
          workbench.toggleAttribute("data-has-output", Boolean(output.textContent));
          workbench.dataset.phase = "failed";
          if (!promptField.value && !output.textContent) promptField.value = prompt;
          resultStatus.textContent = output.textContent ? "输出中断" : "请求失败";
          const apiErr = asApiError(error);
          if (apiErr.message && window.modelcatFormatApiError) {
            const formatted = window.modelcatFormatApiError(apiErr.message);
            if (formatted !== apiErr.message) {
              throw Object.assign(new Error(formatted), {
                code: apiErr.code,
                status: apiErr.status
              });
            }
          }
          throw error;
        } finally {
          if (state.trialController === controller) state.trialController = null;
          try {
            await actions.refreshAsync();
          } finally {
            if (sessionSeq === state.trialSessionSeq) followLatestReply();
            state.testing = false;
            state.trialTrace = "";
            send.hidden = false;
            if (stopTrialBtn) stopTrialBtn.hidden = true;
          }
        }
      }).then(() => {
        updateTrialModel();
        if (sessionSeq === state.trialSessionSeq) scheduleFollow();
      });
    };
    actions.followLatestReply = followLatestReply;
    actions.scheduleFollow = scheduleFollow;
    actions.isTrialDetailsPopoverOpen = isTrialDetailsPopoverOpen;
    actions.positionTrialDetailsPopover = positionTrialDetailsPopover;
    actions.resetTrialDetails = resetTrialDetails;
    actions.collapseComposer = collapseComposer;
    actions.abortTrialStream = abortTrialStream;
    actions.resetTrialSession = resetTrialSession;
    actions.finishTrial = finishTrial;
    actions.openModelTest = openModelTest;
    actions.openTrial = openTrial;
    actions.updateTrialModel = updateTrialModel;
    actions.updateTrialDetails = updateTrialDetails;
  }

  // connections/client-connect.ts
  function registerClientConnect(ctx) {
    const { dom, state, actions } = ctx;
    const {
      openClientConnectBtn,
      addConnectionBtn,
      clientConnectDrawer,
      clientConnectCloseBtn,
      clientConnectScopeBar,
      clientConnectScopeLabel,
      clientConnectShowAllBtn,
      clientConnectEmpty,
      clientConnectEmptyText,
      clientConnectResetScopeBtn,
      clientConnectAddSourceBtn,
      clientConnectContent,
      clientConnectPickerWrap,
      clientConnectModelTrigger,
      clientConnectTriggerName,
      clientConnectTriggerSource,
      clientConnectPickerPanel,
      clientConnectPickerSearch,
      clientConnectPickerResults,
      clientConnectClientName,
      clientConnectBaseUrl,
      clientConnectGatewayKey,
      clientConnectCopyUrlBtn,
      clientConnectCopyModelBtn,
      clientConnectToggleKeyBtn,
      clientConnectCopyKeyBtn
    } = dom;
    function maskClientConnectKey() {
      if (state.clientConnectKeyRequest) {
        state.clientConnectKeyRequest.abort();
        state.clientConnectKeyRequest = null;
      }
      state.clientConnectKeyRevealed = false;
      clientConnectGatewayKey.textContent = "••••••••";
      clientConnectGatewayKey.setAttribute("aria-label", "本地网关密钥，已隐藏");
      clientConnectToggleKeyBtn.disabled = false;
      clientConnectToggleKeyBtn.setAttribute("aria-pressed", "false");
      clientConnectToggleKeyBtn.setAttribute("aria-label", "显示本地网关密钥");
      clientConnectToggleKeyBtn.title = "显示本地网关密钥";
      window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, "eye");
    }
    function closeClientConnectPicker(restoreFocus = false) {
      const wasOpen = !clientConnectPickerPanel.hidden;
      clientConnectPickerPanel.hidden = true;
      clientConnectPickerResults.style.maxHeight = "";
      clientConnectModelTrigger.setAttribute("aria-expanded", "false");
      clientConnectPickerSearch.removeAttribute("aria-activedescendant");
      state.clientConnectPickerActiveIndex = -1;
      if (wasOpen && restoreFocus && !clientConnectModelTrigger.disabled) {
        clientConnectModelTrigger.focus({ preventScroll: true });
      }
    }
    clientConnectDrawer.addEventListener(
      "cancel",
      (event) => {
        if (!clientConnectPickerPanel.hidden || state.clientConnectPickerSuppressNextCancel) {
          event.preventDefault();
          event.stopImmediatePropagation();
          state.clientConnectPickerSuppressNextCancel = false;
          if (!clientConnectPickerPanel.hidden) closeClientConnectPicker(true);
        }
      },
      true
    );
    function modelsForClientConnectScope(scope) {
      const filtered = scope === "all" ? state.localModels.slice() : state.localModels.filter((modelId) => {
        const choice = actions.choiceForModel(modelId);
        return choice?.sourceFilter === scope;
      });
      filtered.sort((a, b) => {
        const ca = actions.choiceForModel(a);
        const cb = actions.choiceForModel(b);
        return compareModelsByReleaseDate(
          ca?.releaseDate,
          cb?.releaseDate,
          ca?.rawName || ca?.name || a,
          cb?.rawName || cb?.name || b
        );
      });
      return filtered;
    }
    function clientConnectPickerOptions() {
      return [
        ...clientConnectPickerResults.querySelectorAll(".trial-model-option")
      ];
    }
    function setClientConnectPickerActiveIndex(nextIndex, scrollIntoView = true) {
      const options = clientConnectPickerOptions();
      if (!options.length) {
        state.clientConnectPickerActiveIndex = -1;
        clientConnectPickerSearch.removeAttribute("aria-activedescendant");
        return;
      }
      const clamped = (nextIndex % options.length + options.length) % options.length;
      state.clientConnectPickerActiveIndex = clamped;
      for (let i = 0; i < options.length; i++) {
        options[i].toggleAttribute("data-active", i === clamped);
      }
      const activeOption = options[clamped];
      clientConnectPickerSearch.setAttribute("aria-activedescendant", activeOption.id);
      if (scrollIntoView) activeOption.scrollIntoView({ block: "nearest" });
    }
    function sizeClientConnectPickerPanel() {
      if (clientConnectPickerPanel.hidden) return;
      const drawerBottom = clientConnectDrawer.getBoundingClientRect().bottom;
      const resultsTop = clientConnectPickerResults.getBoundingClientRect().top;
      if (!drawerBottom || !resultsTop) return;
      const available = Math.floor(drawerBottom - resultsTop - 22);
      const maxHeight = Math.max(96, Math.min(320, available));
      clientConnectPickerResults.style.maxHeight = maxHeight + "px";
    }
    function refreshClientConnectPicker(preferSelected = false) {
      if (clientConnectPickerPanel.hidden) return;
      const previousActiveId = preferSelected ? "" : clientConnectPickerOptions()[state.clientConnectPickerActiveIndex]?.dataset.value || "";
      const rawQuery = clientConnectPickerSearch.value.trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
      const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
      const groups = /* @__PURE__ */ new Map();
      for (const modelId of scopedModels) {
        const choice = actions.choiceForModel(modelId);
        const rawName = choice?.rawName || choice?.name || modelId;
        const src = choice?.source || "可用模型";
        const badgeText = choice?.badgeText || "";
        const clientId = actions.fallbackClientIdForModel(modelId, choice);
        const labelText = choice?.label || modelId;
        const catHint = choice?.catSource === "self_free" ? "云端自用（不扣余额）" : choice?.catSource ? "云端计费（按量计费）" : "";
        if (tokens.length) {
          const haystack = [modelId, clientId, labelText, rawName, src, badgeText, catHint].join(" ").toLowerCase();
          if (!tokens.every((token) => haystack.includes(token))) continue;
        }
        let listForSrc = groups.get(src);
        if (!listForSrc) {
          listForSrc = [];
          groups.set(src, listForSrc);
        }
        listForSrc.push({
          id: modelId,
          rawName,
          source: src,
          badgeText,
          badgeTone: choice?.badgeTone
        });
      }
      const content = document.createDocumentFragment();
      let optionSeq = 0;
      let selectedOptionIndex = -1;
      let preservedActiveIndex = -1;
      for (const [src, models] of groups) {
        models.sort((a, b) => {
          const ca = actions.choiceForModel(a.id);
          const cb = actions.choiceForModel(b.id);
          return compareModelsByReleaseDate(ca?.releaseDate, cb?.releaseDate, a.rawName, b.rawName);
        });
        const group = document.createElement("div");
        group.className = "trial-model-group";
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", src);
        const head = document.createElement("div");
        head.className = "trial-model-group-head";
        const title = document.createElement("span");
        title.textContent = src;
        const count = document.createElement("span");
        count.className = "trial-model-group-count";
        count.textContent = String(models.length);
        head.append(title, count);
        group.append(head);
        for (const model of models) {
          const isSelected = model.id === state.clientConnectSelectedModel;
          if (isSelected) selectedOptionIndex = optionSeq;
          if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
          const item = document.createElement("button");
          item.type = "button";
          item.tabIndex = -1;
          item.className = "trial-model-option";
          item.id = "client-connect-opt-" + optionSeq;
          item.setAttribute("role", "option");
          item.dataset.value = model.id;
          item.setAttribute("aria-selected", String(isSelected));
          optionSeq++;
          const nameEl = document.createElement("span");
          nameEl.className = "trial-model-option-name";
          nameEl.textContent = model.rawName;
          const metaEl = document.createElement("span");
          metaEl.className = "trial-model-option-meta";
          if (model.badgeText) {
            const badgeEl = document.createElement("span");
            badgeEl.className = "trial-model-badge";
            if (model.badgeTone) badgeEl.dataset.tone = model.badgeTone;
            badgeEl.textContent = model.badgeText;
            metaEl.append(badgeEl);
          }
          const checkEl = document.createElement("span");
          checkEl.className = "trial-model-check";
          checkEl.setAttribute("aria-hidden", "true");
          if (isSelected) checkEl.textContent = "✓";
          metaEl.append(checkEl);
          item.append(nameEl, metaEl);
          group.append(item);
        }
        content.append(group);
      }
      if (!groups.size) {
        const empty = document.createElement("p");
        empty.className = "trial-model-empty";
        empty.textContent = "没有匹配的模型";
        content.append(empty);
      }
      clientConnectPickerResults.replaceChildren(content);
      sizeClientConnectPickerPanel();
      if (!optionSeq) {
        setClientConnectPickerActiveIndex(-1, false);
        return;
      }
      const targetIdx = preservedActiveIndex >= 0 ? preservedActiveIndex : (preferSelected || !tokens.length) && selectedOptionIndex >= 0 ? selectedOptionIndex : 0;
      setClientConnectPickerActiveIndex(targetIdx, preferSelected);
    }
    function renderClientConnectDrawer() {
      const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
      const hasAnyOverall = state.localModels.length > 0;
      const isFiltered = state.clientConnectScope !== "all";
      clientConnectScopeBar.hidden = !isFiltered;
      if (isFiltered) {
        clientConnectScopeLabel.textContent = "当前范围：" + (SOURCE_FILTER_LABELS[state.clientConnectScope] || state.clientConnectScope);
        clientConnectShowAllBtn.hidden = !(hasAnyOverall && scopedModels.length > 0);
      } else {
        clientConnectScopeLabel.textContent = "";
        clientConnectShowAllBtn.hidden = true;
      }
      if (!scopedModels.length) {
        state.clientConnectSelectedModel = "";
        state.clientConnectGuideModelId = "";
        clientConnectCopyModelBtn.dataset.modelId = "";
        closeClientConnectPicker(false);
        clientConnectContent.hidden = true;
        clientConnectEmpty.hidden = false;
        clientConnectEmptyText.textContent = isFiltered ? "当前筛选下没有可接入的模型" : "尚未添加可用的模型来源";
        clientConnectResetScopeBtn.hidden = !(isFiltered && hasAnyOverall);
        clientConnectAddSourceBtn.hidden = hasAnyOverall;
        return;
      }
      clientConnectEmpty.hidden = true;
      clientConnectContent.hidden = false;
      if (!state.clientConnectSelectedModel || !scopedModels.includes(state.clientConnectSelectedModel)) {
        const saved = readStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + state.clientConnectScope);
        if (saved && scopedModels.includes(saved)) {
          state.clientConnectSelectedModel = saved;
        } else {
          const preferredOwn = scopedModels.find((id) => actions.choiceForModel(id)?.sourceFilter !== "cat_platform") ?? scopedModels.find((id) => actions.choiceForModel(id)?.catSource !== "market_paid");
          state.clientConnectSelectedModel = preferredOwn ?? scopedModels[0];
        }
      }
      const modelId = state.clientConnectSelectedModel;
      const choice = actions.choiceForModel(modelId);
      const shownName = choice?.rawName || choice?.name || modelId;
      const srcText = choice?.source || "";
      const origin = location.origin.replace(/\/+$/, "") + (window.MODELCAT_BASE_PATH || "");
      const guide = resolveLocalClientGuide(
        modelId,
        choice,
        origin,
        state.scopedRoutePrefixes,
        actions.fallbackClientIdForModel(modelId, choice)
      );
      const displayedModelId = guide.modelId || shownName;
      state.clientConnectGuideModelId = guide.modelId || "";
      clientConnectCopyModelBtn.dataset.modelId = state.clientConnectGuideModelId;
      clientConnectModelTrigger.disabled = false;
      clientConnectTriggerName.textContent = displayedModelId;
      clientConnectTriggerSource.textContent = srcText;
      clientConnectTriggerSource.hidden = !srcText;
      clientConnectModelTrigger.title = srcText ? displayedModelId + " " + srcText : displayedModelId;
      clientConnectClientName.textContent = guide.clientName;
      clientConnectBaseUrl.textContent = guide.baseUrl;
      clientConnectCopyUrlBtn.disabled = !guide.baseUrl;
      clientConnectCopyModelBtn.disabled = !state.clientConnectGuideModelId;
      clientConnectToggleKeyBtn.disabled = false;
      clientConnectCopyKeyBtn.disabled = false;
      if (!clientConnectPickerPanel.hidden) refreshClientConnectPicker(false);
    }
    function selectClientConnectModel(id) {
      const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
      if (!id || !scopedModels.includes(id)) return;
      state.clientConnectSelectedModel = id;
      writeStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + state.clientConnectScope, id);
      renderClientConnectDrawer();
      closeClientConnectPicker(true);
    }
    function openClientConnectPicker() {
      if (clientConnectModelTrigger.disabled) return;
      if (!clientConnectPickerPanel.hidden) {
        closeClientConnectPicker(true);
        return;
      }
      clientConnectPickerSearch.value = "";
      clientConnectPickerPanel.hidden = false;
      clientConnectModelTrigger.setAttribute("aria-expanded", "true");
      refreshClientConnectPicker(true);
      clientConnectPickerSearch.focus({ preventScroll: true });
    }
    function openClientConnect(trigger = null) {
      state.clientConnectTrigger = trigger || openClientConnectBtn;
      state.clientConnectScope = state.source;
      state.clientConnectSelectedModel = "";
      maskClientConnectKey();
      closeClientConnectPicker(false);
      renderClientConnectDrawer();
      state.clientConnectPanel.open();
      const titleEl = byId("client-connect-title");
      if (titleEl) {
        titleEl.focus({ preventScroll: true });
      } else if (!clientConnectResetScopeBtn.hidden) {
        clientConnectResetScopeBtn.focus({ preventScroll: true });
      } else if (!clientConnectAddSourceBtn.hidden) {
        clientConnectAddSourceBtn.focus({ preventScroll: true });
      } else {
        clientConnectCloseBtn.focus({ preventScroll: true });
      }
    }
    async function copyClientConnectValue(btn, getText, toastLabel) {
      try {
        const value = await getText();
        if (!value) return;
        const ok = await copyTextWithFallback(value);
        if (!ok) throw new Error("剪贴板不可用");
        const prevTimer = state.clientConnectCopyTimers.get(btn);
        if (prevTimer) window.clearTimeout(prevTimer);
        window.modelcatVisuals?.setIcon(btn, "check");
        btn.title = "已复制";
        actions.confirmChange("已复制" + toastLabel);
        const restoreTitle = btn.getAttribute("aria-label") || toastLabel;
        state.clientConnectCopyTimers.set(
          btn,
          window.setTimeout(() => {
            window.modelcatVisuals?.setIcon(btn, "copy");
            btn.title = restoreTitle;
          }, 1500)
        );
      } catch (error) {
        actions.confirmChange("复制失败：" + getErrorMessage(error));
      }
    }
    openClientConnectBtn?.addEventListener("click", () => {
      openClientConnect(openClientConnectBtn);
    });
    clientConnectShowAllBtn.onclick = () => {
      state.clientConnectScope = "all";
      state.clientConnectSelectedModel = "";
      closeClientConnectPicker(false);
      renderClientConnectDrawer();
      if (!clientConnectModelTrigger.disabled) {
        clientConnectModelTrigger.focus({ preventScroll: true });
      }
    };
    clientConnectResetScopeBtn.onclick = () => {
      state.clientConnectScope = "all";
      state.clientConnectSelectedModel = "";
      closeClientConnectPicker(false);
      renderClientConnectDrawer();
      if (!clientConnectModelTrigger.disabled) {
        clientConnectModelTrigger.focus({ preventScroll: true });
      }
    };
    clientConnectAddSourceBtn.onclick = async () => {
      await state.clientConnectPanel.close(false);
      actions.openAdd("picker", addConnectionBtn);
    };
    const clientConnectModelField = clientConnectPickerWrap.closest(
      ".client-connect-model-field"
    );
    const clientConnectModelLabel = clientConnectModelField?.querySelector(
      'label[for="client-connect-model-trigger"]'
    );
    const preventClientConnectPickerBlurWhileOpen = (event) => {
      if (!clientConnectPickerPanel.hidden) event.preventDefault();
    };
    clientConnectModelTrigger.addEventListener("mousedown", preventClientConnectPickerBlurWhileOpen);
    clientConnectModelLabel?.addEventListener("mousedown", preventClientConnectPickerBlurWhileOpen);
    clientConnectModelTrigger.onclick = openClientConnectPicker;
    clientConnectPickerSearch.oninput = () => refreshClientConnectPicker(false);
    clientConnectPickerResults.onclick = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".trial-model-option");
      if (!item || !item.dataset.value) return;
      selectClientConnectModel(item.dataset.value);
    };
    clientConnectPickerResults.addEventListener("pointermove", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".trial-model-option");
      if (!item) return;
      const idx = clientConnectPickerOptions().indexOf(item);
      if (idx >= 0 && idx !== state.clientConnectPickerActiveIndex) {
        setClientConnectPickerActiveIndex(idx, false);
      }
    });
    clientConnectPickerPanel.addEventListener("keydown", (event) => {
      if (clientConnectPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setClientConnectPickerActiveIndex(state.clientConnectPickerActiveIndex + 1, true);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setClientConnectPickerActiveIndex(
          state.clientConnectPickerActiveIndex < 0 ? 0 : state.clientConnectPickerActiveIndex - 1,
          true
        );
        return;
      }
      if (event.key === "Home" && (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)) {
        event.preventDefault();
        setClientConnectPickerActiveIndex(0, true);
        return;
      }
      if (event.key === "End" && (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)) {
        event.preventDefault();
        const opts = clientConnectPickerOptions();
        if (opts.length) setClientConnectPickerActiveIndex(opts.length - 1, true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const opts = clientConnectPickerOptions();
        const picked = opts[state.clientConnectPickerActiveIndex] || opts[0];
        if (picked?.dataset.value) selectClientConnectModel(picked.dataset.value);
      }
    });
    clientConnectDrawer.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && !clientConnectPickerPanel.hidden) {
        state.clientConnectPickerSuppressNextCancel = true;
        setTimeout(() => {
          state.clientConnectPickerSuppressNextCancel = false;
        }, 0);
        event.preventDefault();
        event.stopPropagation();
        closeClientConnectPicker(true);
      }
    });
    clientConnectDrawer.addEventListener("keyup", (event) => {
      if (event.key === "Escape") {
        state.clientConnectPickerSuppressNextCancel = false;
      }
    });
    clientConnectDrawer.addEventListener("pointerdown", (event) => {
      if (clientConnectPickerPanel.hidden) return;
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (clientConnectPickerWrap.contains(target) || clientConnectModelLabel?.contains(target)) {
        return;
      }
      closeClientConnectPicker(false);
    });
    clientConnectPickerWrap.addEventListener("focusout", (event) => {
      if (clientConnectPickerPanel.hidden) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (next && !clientConnectPickerWrap.contains(next) && !clientConnectModelLabel?.contains(next)) {
        closeClientConnectPicker(false);
      }
    });
    window.addEventListener("resize", () => {
      if (!clientConnectPickerPanel.hidden) sizeClientConnectPickerPanel();
    });
    clientConnectCopyUrlBtn.onclick = () => void copyClientConnectValue(
      clientConnectCopyUrlBtn,
      () => clientConnectBaseUrl.textContent || "",
      "客户端基础地址"
    );
    clientConnectCopyModelBtn.onclick = () => void copyClientConnectValue(
      clientConnectCopyModelBtn,
      () => state.clientConnectGuideModelId,
      "模型 ID"
    );
    clientConnectCopyKeyBtn.onclick = () => void copyClientConnectValue(
      clientConnectCopyKeyBtn,
      async () => {
        if (!state.api) throw new Error("节点尚未就绪");
        const result = await state.api("/api/local-key");
        return result.key;
      },
      "本地网关密钥"
    );
    clientConnectToggleKeyBtn.onclick = async () => {
      if (state.clientConnectKeyRevealed) {
        maskClientConnectKey();
        return;
      }
      if (!state.api) return;
      const request = new AbortController();
      state.clientConnectKeyRequest = request;
      clientConnectToggleKeyBtn.disabled = true;
      try {
        const { key } = await state.api(
          "/api/local-key",
          void 0,
          request.signal
        );
        if (request.signal.aborted) return;
        state.clientConnectKeyRevealed = true;
        clientConnectGatewayKey.textContent = key;
        clientConnectGatewayKey.removeAttribute("aria-label");
        clientConnectToggleKeyBtn.setAttribute("aria-pressed", "true");
        clientConnectToggleKeyBtn.setAttribute("aria-label", "隐藏本地网关密钥");
        clientConnectToggleKeyBtn.title = "隐藏本地网关密钥";
        window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, "eyeOff");
      } catch (error) {
        if (!request.signal.aborted) {
          actions.confirmChange("读取本地网关密钥失败：" + getErrorMessage(error));
        }
      } finally {
        if (state.clientConnectKeyRequest === request) {
          state.clientConnectKeyRequest = null;
          clientConnectToggleKeyBtn.disabled = false;
        }
      }
    };
    window.addEventListener("pagehide", maskClientConnectKey);
    actions.maskClientConnectKey = maskClientConnectKey;
    actions.closeClientConnectPicker = closeClientConnectPicker;
    actions.renderClientConnectDrawer = renderClientConnectDrawer;
    actions.openClientConnect = openClientConnect;
  }

  // connections/index.ts
  function createDrawer(dialog, closeButton, hooks) {
    if (window.modelcatDrawer) {
      return window.modelcatDrawer(dialog, closeButton, hooks);
    }
    return {
      open() {
        dialog.showModal();
      },
      async close(restoreFocus = true) {
        hooks?.beforeClose?.();
        dialog.close();
        hooks?.afterClose?.(restoreFocus);
      },
      dismiss() {
        hooks?.beforeClose?.();
        dialog.close();
        hooks?.afterClose?.(false);
      }
    };
  }
  var noopDrawer = {
    open() {
    },
    async close() {
    },
    dismiss() {
    }
  };
  function initConnections() {
    const form = requireById("connection-form");
    const trial = requireById("inference-form");
    const workbench = requireValue(
      trial.closest(".trial-workbench"),
      ".trial-workbench ancestor"
    );
    const exchange = requireValue(trial.parentElement, "parent element for #inference-form");
    const trialPickerWrap = requireById("trial-model-picker");
    const trialModelBar = trialPickerWrap.closest(".trial-model-bar") || trialPickerWrap;
    const dom = {
      // Toolbar, list & source filters
      openClientConnectBtn: byId("open-client-connect-btn"),
      addConnectionBtn: byId("add-connection-btn"),
      typePicker: byId("connection-type-picker"),
      pickerLevel1: byId("connection-picker-level1"),
      pickerOauth: byId("connection-picker-oauth"),
      pickerApiKey: byId("connection-picker-apikey"),
      backToPickerBtn: byId("connection-back-to-picker"),
      wizard: requireById("connection-wizard"),
      wizardTitle: requireById("connection-wizard-title"),
      form,
      list: requireById("connection-list"),
      sources: requireQuery(document, ".connection-sources"),
      feedback: requireById("connection-feedback"),
      formError: requireById("connection-error"),
      labelInput: form.elements.namedItem("label"),
      baseInput: form.elements.namedItem("base"),
      protocolSelect: form.elements.namedItem("protocol"),
      keyInput: form.elements.namedItem("key"),
      codexMethodRadios: form.elements.namedItem("codexMethod"),
      // Drawer form & detected models
      authSelect: requireById("connection-auth"),
      officialApiProviderGroup: byId("official-api-provider-group"),
      officialApiProviderSegmented: byId("official-api-provider-segmented"),
      officialApiProviderHint: byId("official-api-provider-hint"),
      agyAuthGroup: requireById("agy-auth-group"),
      agyAuthSegmented: requireById("agy-auth-segmented"),
      catKeyModeGroup: byId("cat-key-mode-group"),
      catKeyModeSegmented: byId("cat-key-mode-segmented"),
      catKeyModeHint: byId("cat-key-mode-hint"),
      submitConnection: requireQuery(form, 'button[type="submit"]'),
      reauthorize: requireById("connection-reauthorize"),
      keyToggle: byId("connection-key-toggle"),
      waitNotice: requireById("connection-wait"),
      stopWaiting: requireById("connection-stop"),
      detectedModelsBox: requireById("detected-models"),
      detectedCount: requireById("detected-count"),
      detectedModelsSearchWrap: requireById("detected-models-search-wrap"),
      detectedModelsSearch: requireById("detected-models-search"),
      detectedList: requireById("detected-list"),
      // Network policy & CAT relay
      networkPolicyBox: requireById("connection-network-policy"),
      policyCompactBar: byId("policy-compact-bar"),
      policyCompactSummary: byId("policy-compact-summary"),
      policyCompactToggle: byId("policy-compact-toggle"),
      policyCardBody: byId("policy-card-body"),
      policyCollapseBtn: byId("policy-collapse-btn"),
      egressSegmented: requireById("egress-mode-segmented"),
      egressModeDesc: requireById("egress-mode-desc"),
      egressModeSelect: requireById("connection-egress-mode"),
      catRelayFields: requireById("connection-cat-relay-fields"),
      drawerCatStatusBar: requireById("drawer-cat-status-bar"),
      drawerCatStatusText: requireById("drawer-cat-status-text"),
      drawerCatStatusBadge: byId("drawer-cat-status-badge"),
      drawerCatQuickToggle: requireById("drawer-cat-quick-toggle"),
      drawerCatRefreshBtn: requireById("drawer-cat-refresh-regions"),
      drawerCatOpenSettingsBtn: requireById("drawer-cat-open-settings"),
      drawerCatQuickConfig: requireById("drawer-cat-quick-config"),
      drawerCatQuickGateway: requireById("drawer-cat-quick-gateway"),
      drawerCatQuickKey: requireById("drawer-cat-quick-key"),
      drawerCatQuickKeyToggle: byId("drawer-cat-quick-key-toggle"),
      drawerCatQuickSave: requireById("drawer-cat-quick-save"),
      drawerCatQuickFeedback: requireById("drawer-cat-quick-feedback"),
      catRegionSelect: requireById("connection-cat-region"),
      catRegionHint: byId("connection-cat-region-hint"),
      proxyUrlField: requireById("connection-proxy-url-field"),
      proxyUrlInput: requireById("connection-proxy-url"),
      strictLockRow: requireById("connection-strict-lock-row"),
      strictLockInput: requireById("connection-strict-lock"),
      ipProbeInput: requireById("connection-ip-probe"),
      policyAdvancedDetails: requireById("policy-advanced-details"),
      enabledRow: requireById("connection-enabled-row"),
      enabledInput: requireById("connection-enabled"),
      // OAuth sections
      agySection: requireById("connection-antigravity"),
      agyMetaBox: requireById("antigravity-saved-meta"),
      agySecretHint: requireById("antigravity-secret-hint"),
      agyPendingBox: requireById("connection-antigravity-pending"),
      agyFlowHint: requireById("agy-flow-hint"),
      agyOpenBrowser: requireById("agy-open-browser"),
      agyCopyUrl: requireById("agy-copy-url"),
      agyManualToggle: byId("agy-manual-toggle"),
      agyCancelAuth: byId("agy-cancel-auth"),
      agyCallbackInput: requireById("agy-callback"),
      agyCallbackToggle: byId("agy-callback-toggle"),
      agySubmitCallback: requireById("agy-submit-callback"),
      agySwitchGemini: requireById("antigravity-switch-gemini"),
      agyWindowHint: byId("agy-window-hint"),
      codexPendingBox: requireById("connection-device-pending"),
      codexManualToggle: byId("codex-manual-toggle"),
      codexCancelAuth: byId("codex-cancel-auth"),
      codexCopyCode: byId("codex-copy-code"),
      codexCallbackInput: byId("codex-callback"),
      codexCallbackToggle: byId("codex-callback-toggle"),
      codexSubmitCallback: byId("codex-submit-callback"),
      codexPendingHint: byId("codex-pending-hint"),
      openBrowser: requireById("codex-open-browser"),
      claudeSection: byId("connection-claude"),
      claudeMetaBox: byId("claude-saved-meta"),
      claudePendingBox: byId("connection-claude-pending"),
      claudeWaitStatus: byId("claude-wait-status"),
      claudeFlowHint: byId("claude-flow-hint"),
      claudeCopyUrl: byId("claude-copy-url"),
      claudeOpenBrowser: byId("claude-open-browser"),
      claudeCodeInput: byId("claude-code-input"),
      claudeCodeToggle: byId("claude-code-toggle"),
      claudeCancelAuth: byId("claude-cancel-auth"),
      claudeCompleteAuth: byId("claude-complete-auth"),
      // Trial drawer & picker
      trialDrawer: requireById("model-trial-drawer"),
      trial,
      send: requireById("inference-submit"),
      stopTrialBtn: byId("inference-stop"),
      workbench,
      promptField: trial.elements.namedItem("prompt"),
      editor: requireById("prompt-editor"),
      exchange,
      reader: requireQuery(workbench, ".trial-reader"),
      metrics: requireById("trial-metrics"),
      currentFacts: requireById("trial-current-facts"),
      detailsToggle: requireById("trial-details-toggle"),
      detailsPopover: requireById("trial-details-popover"),
      currentDetails: requireById("trial-current-details"),
      trialPickerWrap,
      trialModelBar,
      trialPickerTrigger: requireById("trial-model-picker-trigger"),
      trialPickerName: requireById("trial-model-trigger-name"),
      trialPickerSource: requireById("trial-model-trigger-source"),
      trialPickerPanel: requireById("trial-model-picker-panel"),
      trialPickerSearch: requireById("trial-model-picker-search"),
      trialPickerResults: requireById("trial-model-picker-results"),
      trialDestinationTrigger: requireById("trial-destination-trigger"),
      // Local client connect drawer
      clientConnectDrawer: requireById("local-client-connect-drawer"),
      clientConnectCloseBtn: requireById("client-connect-close"),
      clientConnectScopeBar: requireById("client-connect-scope-bar"),
      clientConnectScopeLabel: requireById("client-connect-scope-label"),
      clientConnectShowAllBtn: requireById("client-connect-show-all"),
      clientConnectEmpty: requireById("client-connect-empty"),
      clientConnectEmptyText: requireById("client-connect-empty-text"),
      clientConnectResetScopeBtn: requireById("client-connect-reset-scope"),
      clientConnectAddSourceBtn: requireById("client-connect-add-source"),
      clientConnectContent: requireById("client-connect-content"),
      clientConnectPickerWrap: requireById("client-connect-picker"),
      clientConnectModelTrigger: requireById("client-connect-model-trigger"),
      clientConnectTriggerName: requireById("client-connect-trigger-name"),
      clientConnectTriggerSource: requireById("client-connect-trigger-source"),
      clientConnectPickerPanel: requireById("client-connect-picker-panel"),
      clientConnectPickerSearch: requireById("client-connect-picker-search"),
      clientConnectPickerResults: requireById("client-connect-picker-results"),
      clientConnectClientName: requireById("client-connect-client-name"),
      clientConnectBaseUrl: requireById("client-connect-base-url"),
      clientConnectGatewayKey: requireById("client-connect-gateway-key"),
      clientConnectCopyUrlBtn: requireById("client-connect-copy-url"),
      clientConnectCopyModelBtn: requireById("client-connect-copy-model"),
      clientConnectToggleKeyBtn: requireById("client-connect-toggle-key"),
      clientConnectCopyKeyBtn: requireById("client-connect-copy-key")
    };
    const state = {
      connections: [],
      oauthMarketAllowed: false,
      remoteAccessActive: null,
      source: "all",
      editing: "",
      drawerCategory: "cat_platform",
      pickerReturnGroup: "",
      latest: [],
      active: [],
      api: void 0,
      refresh: void 0,
      signature: "",
      wizardTrigger: void 0,
      configuredEmbedded: void 0,
      configuredInDesktop: void 0,
      openCatRelaySettingsCb: null,
      onCatRelayConfigChangedCb: null,
      connectionPanel: noopDrawer,
      trialPanel: noopDrawer,
      clientConnectPanel: noopDrawer,
      checking: /* @__PURE__ */ new Map(),
      testingConnections: /* @__PURE__ */ new Set(),
      testResults: /* @__PURE__ */ new Map(),
      cooldownTimer: 0,
      pendingBridgeToggleIds: /* @__PURE__ */ new Set(),
      pendingEnabledToggleIds: /* @__PURE__ */ new Set(),
      feedbackTimer: void 0,
      openModelList: "",
      expandedModelQueries: /* @__PURE__ */ new Map(),
      openMoreMenuId: "",
      catAccountSummaries: /* @__PURE__ */ new Map(),
      catLastRefreshAt: /* @__PURE__ */ new Map(),
      catAutoRefreshing: /* @__PURE__ */ new Set(),
      catSummarySeq: 0,
      hasSyncedConnections: false,
      pendingAutoRefreshOnSync: false,
      drawerOfficialProvider: "openai",
      savingConnection: false,
      drawerCatKeyMode: "global",
      waitSaveController: null,
      formSessionSeq: 0,
      detectedModelEntries: [],
      detectedSearchSuppressNextCancel: false,
      detectedCopyTimers: /* @__PURE__ */ new WeakMap(),
      catRelayConfig: null,
      catRelayRegions: null,
      catRelayLoading: false,
      catRelayLoadSeq: 0,
      catRelayLoaded: false,
      catRelayLoadedAt: 0,
      drawerSavedCatRegion: "",
      drawerSavedCatGatewayUrl: "",
      drawerSavedCatAccountSlot: "",
      drawerSavedStrictLock: null,
      drawerSavedEgressMode: "",
      drawerUserPickedRegion: "",
      editingHasLegacyCatKey: false,
      drawerCatQuickOpen: false,
      policyUserExpanded: false,
      egressModeUserTouched: false,
      catRelayPrefetched: false,
      catRelayPrefetchPromise: null,
      catRelayUpgradeOnPrefetch: false,
      deviceAttempt: null,
      antigravityAttempt: null,
      claudeAttempt: null,
      codexCopyTimer: 0,
      rawLocalModels: [],
      localModels: [],
      localAliases: {},
      scopedRoutePrefixes: true,
      trialSelectedModel: "",
      nonChatFilterSignature: "",
      testing: false,
      trialController: null,
      trialSessionSeq: 0,
      trialTrace: "",
      trialRequestId: "",
      trialModel: "",
      trialTrigger: void 0,
      debugTarget: void 0,
      followReply: true,
      draggingReader: false,
      lastReaderTop: 0,
      followFrame: 0,
      trialPickerActiveIndex: -1,
      trialPickerOpener: null,
      trialPickerSuppressNextCancel: false,
      trialDetailsSuppressNextCancel: false,
      clientConnectScope: "all",
      clientConnectSelectedModel: "",
      clientConnectGuideModelId: "",
      clientConnectTrigger: void 0,
      clientConnectPickerActiveIndex: -1,
      clientConnectPickerSuppressNextCancel: false,
      clientConnectKeyRequest: null,
      clientConnectKeyRevealed: false,
      clientConnectCopyTimers: /* @__PURE__ */ new WeakMap()
    };
    const actions = {};
    const ctx = { dom, state, actions };
    function refreshAsync() {
      return Promise.resolve(state.refresh?.());
    }
    const isInDesktop = () => {
      if (typeof state.configuredInDesktop === "boolean") return state.configuredInDesktop;
      const params = new URLSearchParams(location.search);
      return params.get("desktop") === "1" || document.body.classList.contains("desktop");
    };
    const isEmbeddedDesktop = () => {
      if (typeof state.configuredEmbedded === "boolean") return state.configuredEmbedded;
      const params = new URLSearchParams(location.search);
      const desktopFlag = params.get("desktop") === "1" || document.body.classList.contains("desktop");
      const embeddedFlag = params.get("embedded") === "1" || document.body.classList.contains("embedded");
      return desktopFlag && embeddedFlag && window.parent !== window;
    };
    const settingsPageName = () => "「设置」";
    function isWindowAwake() {
      return !document.hidden && document.documentElement.dataset.windowHidden !== "true";
    }
    async function waitWhileAwake(delayMs, deadline, signal) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return;
      const sleepMs = Math.min(delayMs, remaining);
      await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const onAbort = () => {
          window.clearTimeout(timer);
          reject(signal?.reason);
        };
        const timer = window.setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, sleepMs);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      if (isWindowAwake() || Date.now() >= deadline) return;
      await new Promise((resolve, reject) => {
        if (signal?.aborted) {
          reject(signal.reason);
          return;
        }
        const cleanup = () => {
          window.clearTimeout(deadlineTimer);
          document.removeEventListener("visibilitychange", onWake);
          window.removeEventListener("modelcat-visibility", onWake);
          signal?.removeEventListener("abort", onAbort);
        };
        const onWake = () => {
          if (isWindowAwake()) {
            cleanup();
            resolve();
          }
        };
        const onAbort = () => {
          cleanup();
          reject(signal?.reason);
        };
        const left = Math.max(0, deadline - Date.now());
        const deadlineTimer = window.setTimeout(() => {
          cleanup();
          resolve();
        }, left);
        document.addEventListener("visibilitychange", onWake);
        window.addEventListener("modelcat-visibility", onWake);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    function confirmChange(message) {
      window.clearTimeout(state.feedbackTimer);
      dom.feedback.textContent = message;
      dom.feedback.hidden = !message;
      state.feedbackTimer = window.setTimeout(() => {
        if (dom.feedback.textContent === message) {
          dom.feedback.textContent = "";
          dom.feedback.hidden = true;
        }
      }, 4e3);
    }
    async function run(control, output, work) {
      control.disabled = true;
      if (output) output.textContent = "";
      try {
        await work();
      } catch (error) {
        if (output) {
          output.textContent = getErrorMessage(error);
          output.hidden = false;
        }
      } finally {
        control.disabled = false;
      }
    }
    actions.refreshAsync = refreshAsync;
    actions.isEmbeddedDesktop = isEmbeddedDesktop;
    actions.isInDesktop = isInDesktop;
    actions.settingsPageName = settingsPageName;
    actions.isWindowAwake = isWindowAwake;
    actions.waitWhileAwake = waitWhileAwake;
    actions.confirmChange = confirmChange;
    actions.run = run;
    registerCatPlatform(ctx);
    registerCatRelay(ctx);
    registerDiagnostics(ctx);
    registerCard(ctx);
    registerList(ctx);
    registerOAuth(ctx);
    registerProtocolForm(ctx);
    registerDrawerForm(ctx);
    registerTrialPicker(ctx);
    registerTrial(ctx);
    registerClientConnect(ctx);
    const trialPanel = createDrawer(
      dom.trialDrawer,
      requireById("model-trial-close"),
      {
        beforeClose: () => {
          actions.closeTrialPicker(false);
          actions.collapseComposer();
          actions.abortTrialStream();
          actions.resetTrialSession();
        },
        afterClose: (restoreFocus) => actions.finishTrial(restoreFocus)
      }
    );
    const connectionPanel = createDrawer(
      dom.wizard,
      requireById("connection-cancel"),
      {
        beforeClose: () => {
          state.formSessionSeq++;
          actions.cancelWaitSave();
          actions.cancelActiveOAuth();
          actions.resetDetectedModels();
          actions.showKey(false);
          actions.syncKeyToggle();
          actions.showAgyCallback(false);
          actions.showCodexCallback(false);
          actions.showClaudeCode(false);
          actions.showDrawerCatQuickKey(false);
          actions.syncDrawerCatQuickKeyToggle();
        },
        afterClose: (restoreFocus) => actions.finishForm(restoreFocus)
      }
    );
    const clientConnectPanel = createDrawer(dom.clientConnectDrawer, dom.clientConnectCloseBtn, {
      beforeClose: () => {
        actions.closeClientConnectPicker(false);
        actions.maskClientConnectKey();
      },
      afterClose: (restoreFocus) => {
        if (restoreFocus && state.clientConnectTrigger?.isConnected) {
          state.clientConnectTrigger.focus({ preventScroll: true });
        }
      }
    });
    state.trialPanel = trialPanel;
    state.connectionPanel = connectionPanel;
    state.clientConnectPanel = clientConnectPanel;
    actions.updateToolbarAction();
    const traceModelSettingsBtn = requireById("trace-model-settings");
    traceModelSettingsBtn.onclick = () => {
      const sourceId = traceModelSettingsBtn.dataset.sourceId;
      requireById("trace-open-models").click();
      actions.showSource("all", false);
      const connection = actions.rowSummary(sourceId);
      if (!connection) {
        confirmChange("该历史请求的来源已移除或未记录");
        return;
      }
      if (connection.getAttribute("aria-expanded") !== "true") connection.click();
      connection.focus();
    };
    const { editor, wizard, trialDrawer, clientConnectDrawer } = dom;
    const {
      abortTrialStream,
      closeAllMoreMenus,
      closeTrialPicker,
      closeClientConnectPicker,
      maskClientConnectKey,
      collapseComposer
    } = actions;
    window.modelcatConnections = {
      configure(call, update, opts = {}) {
        state.api = call;
        state.refresh = update;
        state.configuredEmbedded = typeof opts?.embedded === "boolean" ? opts.embedded : void 0;
        state.configuredInDesktop = typeof opts?.inDesktop === "boolean" ? opts.inDesktop : void 0;
        state.openCatRelaySettingsCb = typeof opts?.openCatRelaySettings === "function" ? opts.openCatRelaySettings : null;
        state.onCatRelayConfigChangedCb = typeof opts?.onCatRelayConfigChanged === "function" ? opts.onCatRelayConfigChanged : null;
      },
      invalidateCatRelay: actions.invalidateCatRelay,
      autoRefreshCatPlatformConnections: actions.autoRefreshCatPlatformConnections,
      onShow(opts = {}) {
        actions.tickCooldownBadges();
        actions.syncCooldownTimer();
        void actions.autoRefreshCatPlatformConnections(opts);
      },
      onHide() {
        actions.stopCooldownTimer();
        actions.closeAllMoreMenus(false);
      },
      showSource: actions.showSource,
      openAdd: actions.openAdd,
      openTrial: actions.openTrial,
      openClientConnect: actions.openClientConnect,
      maskLocalKey: actions.maskClientConnectKey,
      syncLocalCatalog: actions.syncLocalCatalog,
      dismissEditor() {
        abortTrialStream();
        closeAllMoreMenus(false);
        closeTrialPicker(false);
        closeClientConnectPicker(false);
        maskClientConnectKey();
        collapseComposer();
        const removeDialog = byId("remove-connection");
        if (removeDialog?.open) {
          removeDialog.returnValue = "";
          removeDialog.close("");
        }
        if (editor.open) editor.close();
        if (wizard.open) connectionPanel.dismiss();
        if (trialDrawer.open) trialPanel.dismiss();
        if (clientConnectDrawer.open) clientConnectPanel.dismiss();
      },
      sync(items, records, opts = {}) {
        state.hasSyncedConnections = true;
        if (opts && Object.prototype.hasOwnProperty.call(opts, "nonChatFilters")) {
          setActiveNonChatFilters(opts.nonChatFilters);
        }
        const nextFilterSig = JSON.stringify(window.modelcatNonChatFilters ?? null);
        const nonChatFiltersChanged = nextFilterSig !== state.nonChatFilterSignature;
        state.nonChatFilterSignature = nextFilterSig;
        if (typeof opts?.remoteAccessActive === "boolean") {
          state.remoteAccessActive = opts.remoteAccessActive;
        }
        const nextOauthMarket = Boolean(opts?.oauthMarketAllowed);
        const next = JSON.stringify([nextOauthMarket, items]);
        if (next !== state.signature) {
          const nextItems = items;
          if (actions.tryPatchBridgeOnly(nextOauthMarket, nextItems)) {
            if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
            state.signature = next;
          } else {
            state.oauthMarketAllowed = nextOauthMarket;
            state.connections = nextItems;
            actions.renderConnections();
            if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
            state.signature = next;
          }
        }
        if (nonChatFiltersChanged && state.rawLocalModels.length > 0) {
          actions.rebuildLocalModels();
          actions.updateTrialModel();
          if (dom.clientConnectDrawer.open) actions.renderClientConnectDrawer();
        }
        state.latest = records;
        actions.updateModelResults();
        window.modelcatHistory?.update(state.connections, state.latest, state.active);
        actions.updateTrialDetails();
        if (!state.catRelayPrefetched && !state.catRelayPrefetchPromise && state.api) {
          void actions.prefetchCatRelayReady(false);
        }
        if (state.pendingAutoRefreshOnSync) {
          state.pendingAutoRefreshOnSync = false;
          void actions.autoRefreshCatPlatformConnections();
        }
        void state.oauthMarketAllowed;
      },
      activity(items, recent) {
        const typedItems = items;
        const typedRecent = recent;
        state.active = typedItems;
        const known = new Set(state.latest.map((record) => record.id));
        const updates = new Map(typedRecent.map((record) => [record.id, record]));
        state.latest = state.latest.map((record) => updates.get(record.id) || record);
        state.latest = [
          ...state.latest,
          ...typedRecent.slice().reverse().filter((record) => !known.has(record.id))
        ].slice(-1e3);
        actions.updateModelResults();
        window.modelcatHistory?.update(state.connections, state.latest, state.active);
        actions.updateTrialDetails();
      },
      selectRequest(id) {
        state.trialRequestId = id;
        actions.updateTrialDetails();
      },
      updateTrialModel: actions.updateTrialModel,
      choice: actions.choiceForModel
    };
  }

  // connections.ts
  initConnections();
})();
