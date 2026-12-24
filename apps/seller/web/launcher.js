// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // connections/model-utils.ts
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

  // connections/helpers.ts
  var OAUTH_POLL_MAX_MS = 10 * 60 * 1e3;
  var LOCAL_SAVE_POLL_MAX_MS = 10 * 60 * 1e3;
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

  // launcher/utils.ts
  var STORAGE_TOOL_KEY = "modelcat.launcher.tool";
  var STORAGE_DIR_KEY = "modelcat.launcher.projectDir";
  var STORAGE_RECENT_KEY = "modelcat.launcher.recentDirs";
  var STORAGE_MODEL_PREFIX = "modelcat.launcher.model.";
  var STORAGE_TERMINAL_DEFAULT_PROXY_KEY = "modelcat.terminal.defaultProxy";
  var LEGACY_STORAGE_USE_FIXED_EGRESS_KEY = "modelcat.launcher.useFixedEgress";
  var LEGACY_STORAGE_EMBEDDED_PROXY_KEY = "modelcat.launcher.embeddedProxy";
  var STORAGE_SKIP_PERMISSIONS_KEY = "modelcat.launcher.skipPermissions";
  var SKIP_PERMISSIONS_TITLE = "跳过工具权限确认，直接执行命令与文件修改（默认关闭）";
  var AUTO_MODEL_SENTINEL = "__auto__";
  var EMBEDDED_TERMINAL_ID = "embedded";
  var EMBEDDED_TERMINAL_ENTRY = {
    id: EMBEDDED_TERMINAL_ID,
    name: "内置终端",
    available: true,
    embedded: true
  };
  var VALID_TOOLS = ["agy", "codex", "claude"];
  var CLI_TOOL_SPECS = {
    agy: {
      bin: "agy",
      missingText: "本机未检测到 agy 命令，请先安装 Antigravity CLI 或改用其他客户端接入",
      installCommand: null,
      showClientConnect: true
    },
    codex: {
      bin: "codex",
      missingText: "本机未检测到 codex 命令",
      installCommand: "npm i -g @openai/codex",
      showClientConnect: false
    },
    claude: {
      bin: "claude",
      missingText: "本机未检测到 claude 命令",
      installCommand: "npm i -g @anthropic-ai/claude-code",
      showClientConnect: false
    }
  };
  function createEmptyAccountStats() {
    return {
      total: 0,
      enabled: 0,
      disabled: 0,
      healthy: 0,
      cooling: 0,
      authFailed: 0,
      issues: 0,
      oauthCount: 0,
      apiCount: 0,
      officialApiCount: 0,
      customApiCount: 0,
      oauthTotalCount: 0,
      apiTotalCount: 0,
      catTotalCount: 0,
      catCount: 0,
      catSelfFreeCount: 0,
      catPaidCount: 0,
      hasDirect: false
    };
  }
  function asApiError(err) {
    if (err && typeof err === "object") {
      return err;
    }
    return { message: String(err) };
  }
  function errorMessage(err) {
    const info = asApiError(err);
    return info.message || String(err);
  }
  function normalizeToolId(raw) {
    const clean = String(raw || "").trim().toLowerCase();
    if (clean === "claude_code") return "claude";
    return VALID_TOOLS.includes(clean) ? clean : "";
  }
  function readStorage(key) {
    try {
      return localStorage.getItem(key) || "";
    } catch {
      return "";
    }
  }
  function writeStorage(key, value) {
    try {
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch {
    }
  }
  function readTerminalDefaultProxyPref() {
    const raw = readStorage(STORAGE_TERMINAL_DEFAULT_PROXY_KEY).trim().toLowerCase();
    if (raw === "1" || raw === "true") return true;
    if (raw === "0" || raw === "false") return false;
    const legacyUse = readStorage(LEGACY_STORAGE_USE_FIXED_EGRESS_KEY).trim().toLowerCase();
    if (legacyUse === "1" || legacyUse === "true") return true;
    if (legacyUse === "0" || legacyUse === "false") return false;
    const legacyEmb = readStorage(LEGACY_STORAGE_EMBEDDED_PROXY_KEY).trim().toLowerCase();
    return legacyEmb === "1" || legacyEmb === "true";
  }
  function normalizeDirForStorage(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    if (clean === "/") return "/";
    const stripped = clean.replace(/\/+$/, "");
    return stripped || "/";
  }
  function normalizeDirForMatch(value) {
    const clean = String(value || "").trim();
    if (!clean) return "";
    return clean === "/" ? "/" : clean.replace(/\/+$/, "");
  }
  function readRecentDirs(limit = 4) {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_RECENT_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      const seen = /* @__PURE__ */ new Set();
      const out = [];
      const maxItems = Math.max(1, limit);
      for (const item of parsed) {
        if (typeof item !== "string") continue;
        const norm = normalizeDirForStorage(item);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push(norm);
        if (out.length >= maxItems) break;
      }
      return out;
    } catch {
      return [];
    }
  }
  function pathBasename(dir) {
    const trimmed = dir.replace(/\/+$/, "");
    if (!trimmed) return "/";
    const parts = trimmed.split("/");
    return parts[parts.length - 1] || trimmed;
  }
  function shellQuote(arg) {
    return "'" + String(arg).replace(/'/g, "'\\''") + "'";
  }
  function tomlEscapeBasic(value) {
    return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }
  function isPinnedClaudeModel(model) {
    return model.startsWith("connection/") || model.startsWith("cat/") || model.startsWith("my/") || model.startsWith("pin/");
  }
  function isValidScopeSegment(seg) {
    return Boolean(seg) && seg.length <= 128 && seg !== "." && seg !== ".." && !seg.includes("..") && /^[A-Za-z0-9._-]+$/.test(seg);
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
  function isCatConn(conn) {
    return conn?.protocol === "cat_platform";
  }
  function isOAuthConn(conn) {
    return Boolean(
      conn?.oauth || conn?.protocol === "antigravity" || conn?.source_kind === "oauth_codex" || conn?.source_kind === "oauth_antigravity" || conn?.source_kind === "oauth_claude"
    );
  }
  function isOfficialApiConn(conn) {
    return !isOAuthConn(conn) && (conn?.source_kind === "openai_api" || conn?.source_kind === "anthropic_api" || conn?.source_kind === "gemini_api");
  }
  function formatCatCompactMicrosPrice(micros, currency = "USD") {
    if (typeof micros !== "number" || !Number.isFinite(micros) || micros < 0) return null;
    const cur = String(currency || "USD").trim().toUpperCase();
    const sym = cur === "USD" ? "$" : cur === "CNY" || cur === "RMB" ? "¥" : "";
    const suffix = sym ? "" : " " + cur;
    const amount = micros / 1e6;
    if (amount === 0) return sym + "0" + suffix;
    const formatted = amount >= 1 ? amount.toFixed(2).replace(/\.00$/, "").replace(/(\.\d)0$/, "$1") : amount.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    return sym + formatted + suffix;
  }
  function lookupReferenceReleaseDate(snapshot, ...candidates) {
    const prices = snapshot?.reference_prices?.prices;
    if (!prices) return "";
    for (const raw of candidates) {
      const trimmed = String(raw || "").trim();
      if (!trimmed) continue;
      const bare = trimmed.replace(/^(?:my|models)\//i, "");
      const direct = prices[trimmed]?.release_date || prices[bare]?.release_date;
      if (direct) return String(direct).trim();
    }
    return "";
  }
  function compareByReleaseDateThenName(aName, aDate, bName, bDate) {
    return compareModelsByPriority(aName, aDate, bName, bDate);
  }
  function isProxyStatusRunning(status) {
    if (!status) return false;
    const reason = String(status.egress_reason || "").trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== "unconfigured");
    return status.running === true && !hasPolicyBlock;
  }
  function isProxyUnavailableApiError(error) {
    const err = asApiError(error);
    return err.code === "proxy_unavailable" || Boolean(err.egress_reason);
  }
  var AGY_CUSTOM_MODEL_URI_PREFIX = "gemini-api://modelcat/models/";
  function isAgyBuiltinGeminiModel(model) {
    const m = model.trim();
    if (m.startsWith("gemini-4-neon") || m.startsWith("gemini-4-hydrogen")) {
      const suffix = m.startsWith("gemini-4-neon") ? m.slice("gemini-4-neon".length) : m.slice("gemini-4-hydrogen".length);
      return suffix === "" || suffix === "-low" || suffix === "-medium" || suffix === "-high" || suffix === "-xhigh";
    }
    for (const base of ["gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"]) {
      if (m.startsWith(base)) {
        const suffix = m.slice(base.length);
        return suffix === "" || suffix === "-low" || suffix === "-medium" || suffix === "-high";
      }
    }
    if (m.startsWith("gemini-3.1-pro")) {
      const suffix = m.slice("gemini-3.1-pro".length);
      return suffix === "" || suffix === "-low" || suffix === "-high";
    }
    return false;
  }
  function isSafeAgyModelSlug(slug) {
    if (!slug) return false;
    if (/\s/.test(slug) || slug.includes("://")) return false;
    if (/[?#\\%:]/.test(slug)) return false;
    return !slug.split("/").some((seg) => !seg || seg === "." || seg === "..");
  }
  function formatAgyCliModelArg(model) {
    const trimmed = model.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith(AGY_CUSTOM_MODEL_URI_PREFIX)) {
      const rest = trimmed.slice(AGY_CUSTOM_MODEL_URI_PREFIX.length);
      return isSafeAgyModelSlug(rest) ? trimmed : "";
    }
    if (isAgyBuiltinGeminiModel(trimmed)) {
      return trimmed;
    }
    if (!isSafeAgyModelSlug(trimmed)) {
      return "";
    }
    return AGY_CUSTOM_MODEL_URI_PREFIX + trimmed;
  }

  // launcher/models.ts
  function isDirectToolConn(conn, tool) {
    if (!conn || isCatConn(conn)) return false;
    if (tool === "agy") {
      return conn.protocol === "antigravity" || conn.protocol === "gemini_api_key";
    }
    if (tool === "codex") {
      return conn.source_kind === "oauth_codex" || conn.protocol === "responses" || conn.protocol === "chat_completions" || conn.protocol === "ollama";
    }
    if (tool === "claude") {
      return conn.source_kind === "oauth_claude" || conn.protocol === "messages";
    }
    return false;
  }
  function catModelMatchesTool(model, tool) {
    const wires = Array.isArray(model?.wires) ? model.wires.map((w) => String(w || "").toLowerCase()).filter(Boolean) : model?.wire ? [String(model.wire).toLowerCase()] : [];
    const expectedWire = tool === "agy" ? "gemini" : tool === "codex" ? "responses" : "messages";
    if (wires.length > 0) {
      if (wires.includes(expectedWire)) return true;
      if (tool === "codex" && wires.includes("chat_completions")) return true;
      return false;
    }
    const raw = String(model?.name || model?.invoke_model || "").toLowerCase();
    if (!raw) return false;
    if (tool === "agy") return raw.includes("gemini");
    if (tool === "codex") return /(^|\/)(gpt-|codex|o[134](-|$))/.test(raw);
    if (tool === "claude") return raw.includes("claude");
    return false;
  }
  function modelWiresLower(model) {
    return Array.isArray(model?.wires) ? model.wires.map((w) => String(w || "").toLowerCase()).filter(Boolean) : model?.wire ? [String(model.wire).toLowerCase()] : [];
  }
  function catCodexDedupKey(model) {
    const lane = isCatSelfFree(model) ? "free" : "paid";
    const ident = String(model.cli_model || model.invoke_model || model.name || "").trim();
    return `${lane}:${ident}`;
  }
  function filterCatModelsForTool(models, tool) {
    const list = Array.isArray(models) ? models : [];
    const matching = list.filter(
      (model) => catModelMatchesTool(model, tool) && !isNonChatUtilityModel(String(model.invoke_model || model.name || ""))
    );
    if (tool !== "codex") return matching;
    const nativeResponsesKeys = /* @__PURE__ */ new Set();
    for (const model of matching) {
      if (isCatModelUsable(model) && modelWiresLower(model).includes("responses")) {
        nativeResponsesKeys.add(catCodexDedupKey(model));
      }
    }
    return matching.filter((model) => {
      if (modelWiresLower(model).includes("responses")) return true;
      return !nativeResponsesKeys.has(catCodexDedupKey(model));
    });
  }
  function isCatModelUsable(model) {
    return model?.available !== false && model?.online !== false;
  }
  function isCatSelfFree(model) {
    if (model?.source != null && String(model.source).trim() !== "") {
      return model.source === "self_free";
    }
    return String(model?.invoke_model || model?.name || "").startsWith("my/");
  }
  function getClaudeApiInfo(snapshot) {
    const raw = snapshot?.claude_api;
    const models = raw && !raw.error && Array.isArray(raw.models) ? raw.models.map((m) => String(m || "").trim()).filter(Boolean) : [];
    return {
      exists: models.length > 0,
      active: models.length > 0 && !raw?.paused,
      models
    };
  }
  function resolveModelOptionRoute(kind, cliModel, modelObj = null) {
    const value = String(cliModel || "").trim();
    if (kind === "local") {
      return { routeKind: "local", scopePrefix: "", bareModel: value, pinned: false };
    }
    const serverScope = String(modelObj?.route_scope || "").trim();
    const serverBare = String(modelObj?.bare_model || "").trim();
    const serverAuto = String(modelObj?.auto_model || "").trim();
    if (serverScope && serverBare && isValidRouteScopePrefix(serverScope) && isValidBareModel(serverBare)) {
      return {
        routeKind: kind,
        scopePrefix: serverScope,
        bareModel: serverBare,
        autoModel: serverAuto && isValidBareModel(serverAuto) ? serverAuto : void 0,
        pinned: true
      };
    }
    if (kind === "pin") {
      if (value.startsWith("pin/")) {
        const rest = value.slice(4);
        const slash = rest.indexOf("/");
        if (slash > 0) {
          const slug = rest.slice(0, slash);
          const bare = rest.slice(slash + 1);
          if (isValidScopeSegment(slug) && isValidBareModel(bare)) {
            return { routeKind: "pin", scopePrefix: "/r/pin/" + slug, bareModel: bare, pinned: true };
          }
        }
      }
      return { routeKind: "pin", scopePrefix: "", bareModel: value, pinned: true };
    }
    if (kind === "cat_my") {
      if (value.startsWith("my/")) {
        const bare = value.slice(3);
        if (isValidBareModel(bare)) {
          return { routeKind: "cat_my", scopePrefix: "/r/my", bareModel: bare, pinned: true };
        }
      } else if (value.startsWith("cat/")) {
        const rest = value.slice(4);
        const marker = rest.indexOf("/my/");
        if (marker > 0) {
          const slug = rest.slice(0, marker);
          const bare = rest.slice(marker + 4);
          if (isValidCatScopeSlug(slug) && isValidBareModel(bare)) {
            return { routeKind: "cat_my", scopePrefix: "/r/cat/" + slug + "/my", bareModel: bare, pinned: true };
          }
        }
      }
      return { routeKind: "cat_my", scopePrefix: "", bareModel: value, pinned: true };
    }
    if (kind === "cat_paid") {
      const expectedBare = String(modelObj?.invoke_model || modelObj?.name || "").trim().replace(/^models\//, "");
      if (value.startsWith("cat/")) {
        if (expectedBare && value === "cat/" + expectedBare && isValidBareModel(expectedBare)) {
          return { routeKind: "cat_paid", scopePrefix: "/r/cat", bareModel: expectedBare, pinned: true };
        }
        if (expectedBare && value.endsWith("/" + expectedBare)) {
          const slug = value.slice(4, value.length - expectedBare.length - 1);
          if (!slug.includes("/") && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
            return { routeKind: "cat_paid", scopePrefix: "/r/cat/" + slug, bareModel: expectedBare, pinned: true };
          }
        }
        const rest = value.slice(4);
        const slash = rest.indexOf("/");
        if (expectedBare && slash > 0) {
          const slug = rest.slice(0, slash);
          const afterSlug = rest.slice(slash + 1);
          if (isValidCatScopeSlug(slug) && afterSlug.startsWith(expectedBare + "-") && isValidBareModel(afterSlug)) {
            return {
              routeKind: "cat_paid",
              scopePrefix: "/r/cat/" + slug,
              bareModel: afterSlug,
              autoModel: isValidBareModel(expectedBare) ? expectedBare : void 0,
              pinned: true
            };
          }
        }
        if (isValidBareModel(rest)) {
          return { routeKind: "cat_paid", scopePrefix: "/r/cat", bareModel: rest, pinned: true };
        }
      }
      return { routeKind: "cat_paid", scopePrefix: "", bareModel: value, pinned: true };
    }
    return { routeKind: "local", scopePrefix: "", bareModel: value, pinned: false };
  }
  function isExplicitScopedModelValue(raw) {
    return raw.startsWith("my/") || raw.startsWith("cat/") || raw.startsWith("pin/") || raw.startsWith("connection/") || raw.startsWith("pool/");
  }
  function computeToolStats(snapshot, tool) {
    const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
    const directAll = connections.filter((conn) => isDirectToolConn(conn, tool));
    const directEnabled = directAll.filter((conn) => conn.enabled !== false);
    const claudeApi = tool === "claude" ? getClaudeApiInfo(snapshot) : { exists: false, active: false, models: [] };
    const catConns = connections.filter(isCatConn);
    const catAllForTool = [];
    const catEnabledForTool = [];
    let catSelfFreeCount = 0;
    let catPaidCount = 0;
    for (const conn of catConns) {
      const matching = filterCatModelsForTool(conn.models, tool);
      if (!matching.length) continue;
      catAllForTool.push(conn);
      if (conn.enabled === false) continue;
      const usable = matching.filter(isCatModelUsable);
      if (!usable.length) continue;
      catEnabledForTool.push(conn);
      for (const model of usable) {
        if (isCatSelfFree(model)) catSelfFreeCount += 1;
        else catPaidCount += 1;
      }
    }
    let healthy = 0;
    let cooling = 0;
    let authFailed = 0;
    let oauthCount = 0;
    let officialApiCount = 0;
    let customApiCount = 0;
    let oauthTotalCount = 0;
    let apiTotalCount = 0;
    for (const conn of directAll) {
      if (isOAuthConn(conn)) oauthTotalCount += 1;
      else apiTotalCount += 1;
    }
    if (claudeApi.exists) {
      apiTotalCount += 1;
    }
    for (const conn of directEnabled) {
      if (isOAuthConn(conn)) oauthCount += 1;
      else if (isOfficialApiConn(conn)) officialApiCount += 1;
      else customApiCount += 1;
      const st = conn.pool_health?.status || "healthy";
      if (st === "cooldown") cooling += 1;
      else if (st === "auth_failed") authFailed += 1;
      else healthy += 1;
    }
    if (claudeApi.active) {
      officialApiCount += 1;
      healthy += 1;
    }
    const apiCount = officialApiCount + customApiCount;
    for (const conn of catEnabledForTool) {
      const st = conn.pool_health?.status || "healthy";
      if (st === "cooldown") cooling += 1;
      else if (st === "auth_failed") authFailed += 1;
      else healthy += 1;
    }
    const total = directAll.length + (claudeApi.exists ? 1 : 0) + catAllForTool.length;
    const enabled = directEnabled.length + (claudeApi.active ? 1 : 0) + catEnabledForTool.length;
    return {
      total,
      enabled,
      disabled: total - enabled,
      healthy,
      cooling,
      authFailed,
      issues: cooling + authFailed,
      oauthCount,
      apiCount,
      officialApiCount,
      customApiCount,
      oauthTotalCount,
      apiTotalCount,
      catTotalCount: catAllForTool.length,
      catCount: catEnabledForTool.length,
      catSelfFreeCount,
      catPaidCount,
      hasDirect: directAll.length > 0 || claudeApi.exists
    };
  }
  function isCodexNativeResponsesConn(conn) {
    return conn.source_kind === "oauth_codex" || conn.protocol === "responses";
  }
  function buildModelGroups(snapshot, tool) {
    const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
    const matchingDirect = connections.filter((conn) => conn.enabled !== false && isDirectToolConn(conn, tool));
    const codexNativeResponsesModels = /* @__PURE__ */ new Set();
    if (tool === "codex") {
      for (const conn of matchingDirect) {
        if (!isCodexNativeResponsesConn(conn)) continue;
        for (const model of conn.models || []) {
          const rawName = String(model.name || "").trim();
          if (!rawName || isNonChatUtilityModel(rawName)) continue;
          const cliModel = String(model.cli_model || model.id || "").trim();
          if (!cliModel) continue;
          codexNativeResponsesModels.add(rawName);
        }
      }
    }
    const pooledMap = /* @__PURE__ */ new Map();
    const localAccountCountByModel = /* @__PURE__ */ new Map();
    const releaseDateByDirectName = /* @__PURE__ */ new Map();
    const pinnedCandidates = [];
    const legacyIdMap = /* @__PURE__ */ new Map();
    for (const conn of matchingDirect) {
      const oauth = isOAuthConn(conn);
      const officialApi = isOfficialApiConn(conn);
      const customApi = !oauth && !officialApi;
      const healthStatus = conn.pool_health?.status || "healthy";
      const healthyConn = healthStatus === "healthy";
      const nonAuthFailedConn = healthStatus !== "auth_failed";
      const codexNative = isCodexNativeResponsesConn(conn);
      for (const model of conn.models || []) {
        const rawName = (tool === "agy" ? String(model.name || "").replace(/^models\//, "") : String(model.name || "")).trim();
        if (!rawName || isNonChatUtilityModel(rawName)) continue;
        const releaseDate = String(model.release_date || "").trim() || lookupReferenceReleaseDate(snapshot, rawName, model.name);
        if (releaseDate) {
          const prevDate = releaseDateByDirectName.get(rawName) || "";
          if (!prevDate || releaseDate > prevDate) {
            releaseDateByDirectName.set(rawName, releaseDate);
          }
        }
        const legacyId = String(model.id || "").trim();
        const cliModel = String(model.cli_model || legacyId).trim();
        if (!cliModel) continue;
        if (legacyId && legacyId !== cliModel) {
          legacyIdMap.set(legacyId, cliModel);
        }
        localAccountCountByModel.set(rawName, (localAccountCountByModel.get(rawName) || 0) + 1);
        const pinRouteMeta = resolveModelOptionRoute("pin", cliModel, model);
        const skipForCodexPool = tool === "codex" && codexNativeResponsesModels.has(rawName) && !codexNative;
        if (!skipForCodexPool) {
          const entry = pooledMap.get(rawName) || {
            count: 0,
            hasOAuth: false,
            hasOfficialApi: false,
            hasCustomApi: false,
            hasHealthy: false,
            hasNonAuthFailed: false,
            singleLabel: conn.label || "",
            singleModelId: cliModel,
            singleRouteMeta: pinRouteMeta
          };
          entry.count += 1;
          if (oauth) entry.hasOAuth = true;
          if (officialApi) entry.hasOfficialApi = true;
          if (customApi) entry.hasCustomApi = true;
          if (healthyConn) entry.hasHealthy = true;
          if (nonAuthFailedConn) entry.hasNonAuthFailed = true;
          if (entry.count === 1) {
            entry.singleLabel = conn.label || "";
            entry.singleModelId = cliModel;
            entry.singleRouteMeta = pinRouteMeta;
          }
          pooledMap.set(rawName, entry);
        }
        pinnedCandidates.push({
          rawName,
          value: cliModel,
          legacyId,
          connLabel: conn.label || "",
          releaseDate,
          routeMeta: pinRouteMeta
        });
      }
    }
    const claudeApiModels = /* @__PURE__ */ new Set();
    if (tool === "claude") {
      const claudeApi = getClaudeApiInfo(snapshot);
      if (claudeApi.active) {
        for (const rawName of claudeApi.models) {
          if (isNonChatUtilityModel(rawName)) continue;
          claudeApiModels.add(rawName);
          const rd = lookupReferenceReleaseDate(snapshot, rawName);
          if (rd && !(releaseDateByDirectName.get(rawName) || "")) {
            releaseDateByDirectName.set(rawName, rd);
          }
        }
      }
    }
    const allDirectNames = [.../* @__PURE__ */ new Set([...pooledMap.keys(), ...claudeApiModels])].sort((a, b) => compareByReleaseDateThenName(
      a,
      releaseDateByDirectName.get(a) || "",
      b,
      releaseDateByDirectName.get(b) || ""
    ));
    const pooledItems = [];
    const emittedIds = /* @__PURE__ */ new Set();
    for (const name of allDirectNames) {
      const hasClaudeApi = claudeApiModels.has(name);
      const info = pooledMap.get(name);
      if (hasClaudeApi) {
        pooledItems.push({
          value: name,
          label: name + "（官方 API）",
          displayName: name,
          sourceBadge: "官方 API",
          count: 1,
          hasHealthy: true,
          hasNonAuthFailed: true,
          routeMeta: resolveModelOptionRoute("local", name)
        });
      }
      if (info) {
        if (hasClaudeApi) {
          if (info.count > 1) {
            pooledItems.push({
              value: "pool/" + name,
              label: name + "（自动轮换 " + info.count + " 个账号）",
              displayName: name,
              sourceBadge: "多号轮换",
              searchExtra: "自动轮换 " + info.count + " 个账号",
              count: info.count,
              hasHealthy: info.hasHealthy,
              hasNonAuthFailed: info.hasNonAuthFailed,
              routeMeta: resolveModelOptionRoute("local", "pool/" + name)
            });
          } else if (info.singleModelId) {
            const connTag = info.singleLabel || (info.hasOfficialApi ? "官方 API" : "自定义 API");
            pooledItems.push({
              value: info.singleModelId,
              label: name + "（" + connTag + "）",
              displayName: name,
              sourceBadge: connTag,
              count: 1,
              hasHealthy: info.hasHealthy,
              hasNonAuthFailed: info.hasNonAuthFailed,
              routeMeta: info.singleRouteMeta || resolveModelOptionRoute("pin", info.singleModelId)
            });
            emittedIds.add(info.singleModelId);
          }
        } else {
          let sourceBadge = "";
          let searchExtra = "";
          let label = name;
          if (info.count > 1) {
            sourceBadge = "多号轮换";
            searchExtra = "自动轮换 " + info.count + " 个账号";
            label = name + "（自动轮换 " + info.count + " 个账号）";
          } else if (info.hasOfficialApi && !info.hasOAuth) {
            sourceBadge = "官方 API";
            searchExtra = info.singleLabel && info.singleLabel !== "官方 API" ? info.singleLabel : "";
            label = name + "（官方 API）";
          } else if (info.singleLabel) {
            sourceBadge = info.singleLabel;
            label = name + "（" + info.singleLabel + "）";
          } else if (info.hasCustomApi && !info.hasOAuth) {
            sourceBadge = "自定义 API";
            label = name + "（自定义 API）";
          }
          pooledItems.push({
            value: name,
            label,
            displayName: name,
            sourceBadge,
            searchExtra: searchExtra || void 0,
            count: info.count,
            hasHealthy: info.hasHealthy,
            hasNonAuthFailed: info.hasNonAuthFailed,
            routeMeta: resolveModelOptionRoute("local", name)
          });
        }
      }
    }
    const filteredPinnedItems = [];
    for (const candidate of pinnedCandidates) {
      if (emittedIds.has(candidate.value)) continue;
      const localCount = localAccountCountByModel.get(candidate.rawName) || 0;
      if (localCount < 2) {
        legacyIdMap.set(candidate.value, candidate.rawName);
        if (candidate.legacyId) {
          legacyIdMap.set(candidate.legacyId, candidate.rawName);
        }
        continue;
      }
      const sourceBadge = candidate.connLabel || "指定账号";
      filteredPinnedItems.push({
        value: candidate.value,
        label: candidate.rawName + "（" + sourceBadge + " 指定账号）",
        displayName: candidate.rawName,
        sourceBadge,
        releaseDate: candidate.releaseDate,
        routeMeta: candidate.routeMeta
      });
    }
    filteredPinnedItems.sort((a, b) => {
      const cmp = compareByReleaseDateThenName(
        a.displayName,
        a.releaseDate || "",
        b.displayName,
        b.releaseDate || ""
      );
      return cmp !== 0 ? cmp : a.sourceBadge.localeCompare(b.sourceBadge);
    });
    const localBareToValue = /* @__PURE__ */ new Map();
    for (const item of pooledItems) {
      const bareKey = stripModelRoutePrefixes(item.displayName).toLowerCase();
      if (bareKey && !localBareToValue.has(bareKey)) {
        localBareToValue.set(bareKey, item.value);
      }
    }
    const catSelfFreeRaw = [];
    const catPaidRaw = [];
    const selfFreeNameCounts = /* @__PURE__ */ new Map();
    const paidNameCounts = /* @__PURE__ */ new Map();
    for (const conn of connections) {
      if (!isCatConn(conn) || conn.enabled === false) continue;
      const catHealthy = (conn.pool_health?.status || "healthy") === "healthy";
      for (const model of filterCatModelsForTool(conn.models, tool)) {
        if (!isCatModelUsable(model)) continue;
        const legacyId = String(model.id || "").trim();
        const cliModel = String(model.cli_model || legacyId).trim();
        if (!cliModel) continue;
        if (legacyId && legacyId !== cliModel) {
          legacyIdMap.set(legacyId, cliModel);
        }
        const releaseDate = String(model.release_date || "").trim() || lookupReferenceReleaseDate(snapshot, model.name, model.invoke_model);
        if (isCatSelfFree(model)) {
          const displayName = String(model.invoke_model || model.name || "").trim();
          if (!displayName) continue;
          const bareKey = stripModelRoutePrefixes(
            displayName || model.bare_model || cliModel
          ).toLowerCase();
          const localMatch = localBareToValue.get(bareKey);
          if (localMatch) {
            legacyIdMap.set(cliModel, localMatch);
            if (legacyId) legacyIdMap.set(legacyId, localMatch);
            continue;
          }
          selfFreeNameCounts.set(displayName, (selfFreeNameCounts.get(displayName) || 0) + 1);
          catSelfFreeRaw.push({
            value: cliModel,
            displayName,
            connLabel: conn.label || "CAT 平台",
            hasHealthy: catHealthy,
            releaseDate,
            routeMeta: resolveModelOptionRoute("cat_my", cliModel, model)
          });
        } else {
          const displayName = String(model.name || model.invoke_model || "").trim().replace(/^models\//, "");
          if (!displayName) continue;
          paidNameCounts.set(displayName, (paidNameCounts.get(displayName) || 0) + 1);
          catPaidRaw.push({
            value: cliModel,
            displayName,
            connLabel: conn.label || "CAT 平台",
            hasHealthy: catHealthy,
            releaseDate,
            routeMeta: resolveModelOptionRoute("cat_paid", cliModel, model)
          });
        }
      }
    }
    const catSelfFreeItems = catSelfFreeRaw.sort((a, b) => compareByReleaseDateThenName(
      a.displayName,
      a.releaseDate,
      b.displayName,
      b.releaseDate
    )).map((item) => {
      const dup = (selfFreeNameCounts.get(item.displayName) || 0) > 1;
      const sourceBadge = dup ? item.connLabel : "自用";
      return {
        value: item.value,
        hasHealthy: item.hasHealthy,
        routeMeta: item.routeMeta,
        displayName: item.displayName,
        sourceBadge,
        badgeTone: "free",
        searchExtra: "云端自用 自用 不扣余额 my/ 远程访问 " + item.connLabel,
        label: dup ? item.displayName + "（" + item.connLabel + " 云端自用）" : item.displayName + "（云端自用）"
      };
    });
    const catPaidItems = catPaidRaw.sort((a, b) => compareByReleaseDateThenName(
      a.displayName,
      a.releaseDate,
      b.displayName,
      b.releaseDate
    )).map((item) => {
      const dup = (paidNameCounts.get(item.displayName) || 0) > 1;
      const sourceBadge = dup ? item.connLabel : "按量";
      return {
        value: item.value,
        hasHealthy: item.hasHealthy,
        routeMeta: item.routeMeta,
        displayName: item.displayName,
        sourceBadge,
        badgeTone: "paid",
        searchExtra: "云端计费 按量 cat CAT 平台 按量计费 付费 " + item.connLabel,
        label: dup ? item.displayName + "（" + item.connLabel + " 云端计费）" : item.displayName + "（云端计费）"
      };
    });
    return {
      stats: computeToolStats(snapshot, tool),
      pooledItems,
      catSelfFreeItems,
      catPaidItems,
      pinnedItems: filteredPinnedItems,
      legacyIdMap
    };
  }
  function findSelectedCatPaidRate(snapshot, tool, selectedValue) {
    const val = String(selectedValue || "").trim();
    if (!val || !snapshot) return "";
    for (const conn of snapshot.connections || []) {
      if (!isCatConn(conn) || conn.enabled === false) continue;
      for (const model of filterCatModelsForTool(conn.models, tool)) {
        if (!isCatModelUsable(model) || isCatSelfFree(model)) continue;
        const cliModel = String(model.cli_model || model.id || "").trim();
        const legacyId = String(model.id || "").trim();
        if (val !== cliModel && val !== legacyId) continue;
        const cur = model.currency || "USD";
        const inp = formatCatCompactMicrosPrice(model.ask_input_micros_per_m, cur);
        const out = formatCatCompactMicrosPrice(model.ask_output_micros_per_m, cur);
        if (inp && out) return inp + "/" + out + " /M";
        return "";
      }
    }
    return "";
  }
  function registerModels(ctx) {
    const { dom, state, actions } = ctx;
    function isAllAuthFailed() {
      return state.hasUsableAccount && state.latestAccountStats.healthy === 0 && state.latestAccountStats.cooling === 0 && state.latestAccountStats.authFailed > 0;
    }
    function isAccountReady() {
      return state.hasUsableAccount && !isAllAuthFailed();
    }
    function isModelSelectionMissing() {
      if (!state.hasUsableAccount) return false;
      if (dom.modelSelect.value.trim()) return false;
      return !state.allowEmptyAutoModel || !state.latestAccountStats.hasDirect || state.stalePaidFallback;
    }
    function selectedModelRouteMeta() {
      const opt = dom.modelSelect.selectedOptions?.[0] || (dom.modelSelect.options && dom.modelSelect.selectedIndex >= 0 ? dom.modelSelect.options[dom.modelSelect.selectedIndex] ?? null : null);
      if (!opt || !opt.dataset?.routeKind) return null;
      const rawKind = opt.dataset.routeKind;
      const routeKind = rawKind === "pin" || rawKind === "cat_my" || rawKind === "cat_paid" ? rawKind : "local";
      return {
        routeKind,
        scopePrefix: opt.dataset.scopePrefix || "",
        bareModel: opt.dataset.bareModel || opt.value || "",
        autoModel: opt.dataset.autoModel || void 0,
        pinned: opt.dataset.pinned === "1"
      };
    }
    function isCrossPoolAutoEffective() {
      if (!state.hasUsableAccount) {
        return false;
      }
      const raw = String(dom.modelSelect.value || "").trim();
      if (isExplicitScopedModelValue(raw)) {
        return false;
      }
      const meta = selectedModelRouteMeta();
      if (meta && (meta.routeKind === "cat_my" || meta.routeKind === "cat_paid" || meta.routeKind === "pin" || meta.pinned)) {
        return false;
      }
      if (meta && meta.routeKind === "local" && isPinnedClaudeModel(meta.bareModel || raw)) {
        return false;
      }
      return true;
    }
    function splitRemoteLauncherRouteScope(baseOrigin, model, routeMeta = null) {
      const cleanOrigin = String(baseOrigin || "").replace(/\/+$/, "");
      const trimmed = String(model || "").trim();
      const fallbackPinned = routeMeta && typeof routeMeta === "object" ? Boolean(routeMeta.pinned) : isPinnedClaudeModel(trimmed);
      if (!cleanOrigin || state.latestSnapshot?.scoped_route_prefixes !== true) {
        return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
      }
      const hasReservedScopedPrefix = (v) => isPinnedClaudeModel(v) || v.startsWith("pool/") || v.startsWith("connection/");
      const explicitScopeSelected = isExplicitScopedModelValue(trimmed) || Boolean(
        routeMeta && typeof routeMeta === "object" && (routeMeta.routeKind === "cat_my" || routeMeta.routeKind === "cat_paid" || routeMeta.routeKind === "pin" || routeMeta.pinned)
      );
      if (!explicitScopeSelected && isCrossPoolAutoEffective() && state.latestSnapshot?.auto_route_prefix === true) {
        if (!trimmed) {
          return { baseUrl: cleanOrigin + "/r/auto", model: "", pinned: false };
        }
        if (routeMeta && typeof routeMeta === "object") {
          const bare = String(routeMeta.autoModel || routeMeta.bareModel || trimmed).trim();
          if (hasReservedScopedPrefix(bare)) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
          }
          if (isValidBareModel(bare)) {
            return { baseUrl: cleanOrigin + "/r/auto", model: bare, pinned: true };
          }
        } else if (isValidBareModel(trimmed) && !hasReservedScopedPrefix(trimmed)) {
          return { baseUrl: cleanOrigin + "/r/auto", model: trimmed, pinned: true };
        }
      }
      if (!trimmed) {
        return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
      }
      if (routeMeta && typeof routeMeta === "object") {
        const scopePrefix = String(routeMeta.scopePrefix || "").trim();
        const bare = String(routeMeta.bareModel || trimmed).trim();
        if (scopePrefix && isValidRouteScopePrefix(scopePrefix) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
          return { baseUrl: cleanOrigin + scopePrefix, model: bare, pinned: Boolean(routeMeta.pinned) };
        }
        return { baseUrl: cleanOrigin, model: trimmed, pinned: Boolean(routeMeta.pinned) };
      }
      return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
    }
    actions.isAllAuthFailed = isAllAuthFailed;
    actions.isAccountReady = isAccountReady;
    actions.isModelSelectionMissing = isModelSelectionMissing;
    actions.selectedModelRouteMeta = selectedModelRouteMeta;
    actions.isCrossPoolAutoEffective = isCrossPoolAutoEffective;
    actions.splitRemoteLauncherRouteScope = splitRemoteLauncherRouteScope;
  }

  // launcher/remote-dir.ts
  function registerRemoteDir(ctx) {
    const { dom, state, actions } = ctx;
    function createRemoteFolderIcon() {
      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("fill", "none");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("class", "remote-dir-item-icon");
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", "M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.85c.35 0 .68.15.92.41l.76.84c.24.26.57.41.92.41h3.55a1.25 1.25 0 0 1 1.25 1.25v5.84A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.3");
      path.setAttribute("stroke-linejoin", "round");
      svg.append(path);
      return svg;
    }
    function setRemoteDirError(message) {
      if (!dom.remoteDirErrorEl) return;
      const clean = message.trim();
      dom.remoteDirErrorEl.textContent = clean;
      dom.remoteDirErrorEl.hidden = !clean;
    }
    function updateRemoteDirChrome() {
      if (dom.remoteDirCurrentEl) {
        const label = state.remotePickerCurrentDir || "—";
        dom.remoteDirCurrentEl.textContent = label;
        dom.remoteDirCurrentEl.title = state.remotePickerCurrentDir || "";
      }
      if (dom.remoteDirUpBtn) {
        dom.remoteDirUpBtn.disabled = state.remotePickerLoading || !state.remotePickerParentDir;
      }
      if (dom.remoteDirConfirmBtn) {
        dom.remoteDirConfirmBtn.disabled = state.remotePickerLoading || !state.remotePickerCurrentDir;
      }
      if (dom.remoteDirHomeChip) {
        const atHome = Boolean(state.remoteHomeDir) && state.remotePickerCurrentDir === state.remoteHomeDir;
        dom.remoteDirHomeChip.setAttribute("aria-pressed", String(atHome));
        dom.remoteDirHomeChip.disabled = state.remotePickerLoading;
      }
      if (dom.remoteDirVolumesChip) {
        dom.remoteDirVolumesChip.hidden = !state.remoteVolumesAvailable;
        const atVolumes = state.remotePickerCurrentDir === "/Volumes";
        dom.remoteDirVolumesChip.setAttribute("aria-pressed", String(atVolumes));
        dom.remoteDirVolumesChip.disabled = state.remotePickerLoading;
      }
    }
    function renderRemoteDirList() {
      updateRemoteDirChrome();
      if (!dom.remoteDirListEl) return;
      dom.remoteDirListEl.replaceChildren();
      if (state.remotePickerLoading) {
        const empty = document.createElement("div");
        empty.className = "remote-dir-empty";
        empty.textContent = "正在读取远端目录…";
        dom.remoteDirListEl.append(empty);
        if (dom.remoteDirCountEl) dom.remoteDirCountEl.textContent = "";
        return;
      }
      const query = (dom.remoteDirFilterInput?.value || "").trim().toLowerCase();
      const filtered = query ? state.remotePickerEntries.filter((entry) => entry.name.toLowerCase().includes(query)) : state.remotePickerEntries;
      if (dom.remoteDirCountEl) {
        if (!state.remotePickerEntries.length) {
          dom.remoteDirCountEl.textContent = "0 个子目录";
        } else if (query) {
          dom.remoteDirCountEl.textContent = `匹配 ${filtered.length} / ${state.remotePickerEntries.length} 个子目录`;
        } else {
          dom.remoteDirCountEl.textContent = `${state.remotePickerEntries.length} 个子目录`;
        }
      }
      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.className = "remote-dir-empty";
        empty.textContent = query ? "没有匹配的文件夹" : "当前目录下没有子文件夹";
        dom.remoteDirListEl.append(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const entry of filtered) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "remote-dir-item";
        item.setAttribute("role", "option");
        item.dataset.path = entry.path;
        item.title = entry.path;
        const main = document.createElement("span");
        main.className = "remote-dir-item-main";
        const nameEl = document.createElement("span");
        nameEl.className = "remote-dir-item-name";
        nameEl.textContent = entry.name;
        main.append(createRemoteFolderIcon(), nameEl);
        const chevron = document.createElement("span");
        chevron.className = "remote-dir-item-chevron";
        chevron.setAttribute("aria-hidden", "true");
        chevron.textContent = "›";
        item.append(main, chevron);
        item.addEventListener("click", () => {
          void loadRemoteDir(entry.path, { fallbackHome: false });
        });
        frag.append(item);
      }
      dom.remoteDirListEl.append(frag);
    }
    async function probeRemoteVolumesOnce() {
      if (!state.api || state.remoteVolumesProbed) return;
      state.remoteVolumesProbed = true;
      try {
        const qs = new URLSearchParams({ dir: "/Volumes", limit: "1" });
        const res = await state.api(`/api/terminal/files?${qs.toString()}`);
        if (res && typeof res.dir === "string" && res.dir.trim()) {
          state.remoteVolumesAvailable = true;
          updateRemoteDirChrome();
        }
      } catch {
        state.remoteVolumesAvailable = false;
      }
    }
    async function maybePrefillSshHomeDir() {
      if (!actions.isSshHost() || state.sshHomePrefillAttempted || !state.api || dom.projectDirInput.value.trim()) return;
      state.sshHomePrefillAttempted = true;
      try {
        const res = await state.api("/api/terminal/files?limit=1");
        const home = typeof res?.dir === "string" ? normalizeDirForStorage(res.dir) : "";
        if (!home) return;
        state.remoteHomeDir = home;
        if (!dom.projectDirInput.value.trim()) {
          dom.projectDirInput.value = home;
          writeStorage(STORAGE_DIR_KEY, home);
          actions.renderRecentDirs();
          actions.emitQuickLaunchChange();
          void actions.refreshPreview();
        }
      } catch {
      }
    }
    async function loadRemoteDir(dirPath, opts = {}) {
      if (!state.api) return;
      if (state.remotePickerAbort) {
        state.remotePickerAbort.abort();
        state.remotePickerAbort = null;
      }
      const controller = new AbortController();
      state.remotePickerAbort = controller;
      state.remotePickerLoading = true;
      setRemoteDirError("");
      renderRemoteDirList();
      try {
        const qs = new URLSearchParams({ limit: "500" });
        const trimmed = dirPath.trim();
        if (trimmed) qs.set("dir", trimmed);
        const data = await state.api(
          `/api/terminal/files?${qs.toString()}`,
          void 0,
          controller.signal
        );
        if (controller.signal.aborted || state.remotePickerAbort !== controller) return;
        const resolvedDir = typeof data?.dir === "string" ? normalizeDirForStorage(data.dir) : normalizeDirForStorage(trimmed);
        state.remotePickerCurrentDir = resolvedDir;
        if (!trimmed && resolvedDir) {
          state.remoteHomeDir = resolvedDir;
        }
        state.remotePickerParentDir = typeof data?.parent === "string" && data.parent.trim() ? normalizeDirForStorage(data.parent) : null;
        const rawEntries = Array.isArray(data?.entries) ? data.entries : [];
        state.remotePickerEntries = rawEntries.filter(
          (e) => e != null && e.kind === "dir" && typeof e.name === "string" && e.name.trim().length > 0 && typeof e.path === "string" && e.path.trim().length > 0
        ).map((e) => ({ name: e.name, path: normalizeDirForStorage(e.path) })).sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true, sensitivity: "base" }));
        if (dom.remoteDirFilterInput) dom.remoteDirFilterInput.value = "";
        state.remotePickerLoading = false;
        renderRemoteDirList();
      } catch (error) {
        if (controller.signal.aborted || state.remotePickerAbort !== controller) return;
        if (opts.fallbackHome && dirPath.trim()) {
          state.remotePickerAbort = null;
          state.remotePickerLoading = false;
          await loadRemoteDir("", { fallbackHome: false });
          return;
        }
        state.remotePickerLoading = false;
        setRemoteDirError("无法读取远端目录：" + errorMessage(error));
        renderRemoteDirList();
      } finally {
        if (state.remotePickerAbort === controller) {
          state.remotePickerAbort = null;
        }
      }
    }
    function finishRemoteDirPicker(result) {
      if (state.remotePickerAbort) {
        state.remotePickerAbort.abort();
        state.remotePickerAbort = null;
      }
      state.remotePickerLoading = false;
      const resolve = state.remotePickerResolve;
      state.remotePickerResolve = null;
      if (dom.remoteDirDialog?.open) {
        dom.remoteDirDialog.close();
      }
      resolve?.(result);
    }
    function openRemoteDirPicker(initialDir) {
      if (!dom.remoteDirDialog || !state.api) {
        return Promise.resolve(null);
      }
      if (state.remotePickerResolve) {
        finishRemoteDirPicker(null);
      }
      state.remotePickerCurrentDir = "";
      state.remotePickerParentDir = null;
      state.remotePickerEntries = [];
      if (dom.remoteDirFilterInput) dom.remoteDirFilterInput.value = "";
      setRemoteDirError("");
      if (!dom.remoteDirDialog.open) {
        if (typeof dom.remoteDirDialog.showModal === "function") {
          dom.remoteDirDialog.showModal();
        } else {
          dom.remoteDirDialog.setAttribute("open", "");
        }
      }
      void probeRemoteVolumesOnce();
      void loadRemoteDir(initialDir || "", { fallbackHome: true });
      return new Promise((resolve) => {
        state.remotePickerResolve = resolve;
      });
    }
    dom.remoteDirCloseBtn?.addEventListener("click", () => finishRemoteDirPicker(null));
    dom.remoteDirCancelBtn?.addEventListener("click", () => finishRemoteDirPicker(null));
    dom.remoteDirConfirmBtn?.addEventListener("click", () => {
      if (!state.remotePickerCurrentDir || state.remotePickerLoading) return;
      finishRemoteDirPicker(state.remotePickerCurrentDir);
    });
    dom.remoteDirUpBtn?.addEventListener("click", () => {
      if (!state.remotePickerParentDir || state.remotePickerLoading) return;
      void loadRemoteDir(state.remotePickerParentDir, { fallbackHome: false });
    });
    dom.remoteDirHomeChip?.addEventListener("click", () => {
      if (state.remotePickerLoading) return;
      void loadRemoteDir("", { fallbackHome: false });
    });
    dom.remoteDirVolumesChip?.addEventListener("click", () => {
      if (state.remotePickerLoading) return;
      void loadRemoteDir("/Volumes", { fallbackHome: false });
    });
    dom.remoteDirFilterInput?.addEventListener("input", () => {
      renderRemoteDirList();
    });
    dom.remoteDirDialog?.addEventListener("click", (event) => {
      if (event.target === dom.remoteDirDialog) {
        finishRemoteDirPicker(null);
      }
    });
    dom.remoteDirDialog?.addEventListener("cancel", (event) => {
      event.preventDefault();
      finishRemoteDirPicker(null);
    });
    dom.remoteDirDialog?.addEventListener("close", () => {
      if (state.remotePickerResolve) {
        finishRemoteDirPicker(null);
      }
    });
    actions.maybePrefillSshHomeDir = maybePrefillSshHomeDir;
    actions.openRemoteDirPicker = openRemoteDirPicker;
  }

  // launcher/terminals.ts
  function registerTerminals(ctx) {
    const { dom, state, actions } = ctx;
    function persistProjectDirToBackend(dir, { recordRecent = false } = {}) {
      const clean = normalizeDirForStorage(dir);
      writeStorage(STORAGE_DIR_KEY, clean);
      if (!state.api || actions.isRemoteTarget()) return;
      window.clearTimeout(state.persistDirTimer);
      state.persistDirTimer = window.setTimeout(() => {
        if (!state.api) return;
        void state.api("/api/launcher/project-dir", {
          project_dir: clean,
          record_recent: Boolean(recordRecent)
        }).catch(() => {
        });
      }, 120);
    }
    function persistLauncherPrefs(patch = {}) {
      const payload = {};
      if (patch.tool) {
        const normTool = normalizeToolId(patch.tool);
        if (normTool && typeof patch.model === "string") {
          const cleanModel = patch.model.trim();
          state.rememberedModels[normTool] = cleanModel;
          writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
          payload.tool = normTool;
          payload.model = cleanModel;
        }
      }
      if (patch.last_tool) {
        const normLast = normalizeToolId(patch.last_tool);
        if (normLast) {
          writeStorage(STORAGE_TOOL_KEY, normLast);
          payload.last_tool = normLast;
        }
      }
      if (!state.api || actions.isRemoteTarget() || Object.keys(payload).length === 0) return;
      void state.api("/api/launcher/preferences", payload).catch(() => {
      });
    }
    function rememberRecentDir(dir, syncBackend = true) {
      const clean = normalizeDirForStorage(dir);
      if (!clean) return;
      const list = [clean, ...readRecentDirs().filter((item) => normalizeDirForStorage(item) !== clean)].slice(0, 6);
      writeStorage(STORAGE_RECENT_KEY, JSON.stringify(list));
      writeStorage(STORAGE_DIR_KEY, clean);
      renderRecentDirs();
      if (syncBackend) persistProjectDirToBackend(clean, { recordRecent: true });
    }
    function renderRecentDirs() {
      const recent = readRecentDirs(4);
      const current = normalizeDirForMatch(dom.projectDirInput.value);
      const sig = JSON.stringify([current, recent]);
      if (sig === state.lastRecentDirsSignature) return;
      state.lastRecentDirsSignature = sig;
      dom.recentDirsBox.replaceChildren();
      if (!recent.length) {
        dom.recentDirsBox.hidden = true;
        actions.emitQuickLaunchChange();
        return;
      }
      dom.recentDirsBox.hidden = false;
      const label = document.createElement("span");
      label.className = "recent-chips-label";
      label.textContent = "最近项目";
      dom.recentDirsBox.append(label);
      for (const dir of recent) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "recent-chip";
        chip.textContent = pathBasename(dir);
        chip.title = dir;
        const normalizedDir = normalizeDirForMatch(dir);
        chip.setAttribute("aria-pressed", String(Boolean(current) && normalizedDir === current));
        chip.addEventListener("click", () => {
          dom.projectDirInput.value = dir;
          rememberRecentDir(dir, true);
          setStatus("");
          actions.invalidatePlan();
          void actions.refreshPreview();
        });
        dom.recentDirsBox.append(chip);
      }
      actions.emitQuickLaunchChange();
    }
    function setStatus(message, statusState = "", meta = null) {
      window.clearTimeout(state.statusTimer);
      const text = message || "";
      dom.statusEl.replaceChildren();
      if (text) {
        dom.statusEl.append(document.createTextNode(text));
        const reason = String(meta?.egress_reason || "").trim().toLowerCase();
        const isProxyError = meta?.code === "proxy_unavailable" || Boolean(reason) || text.includes("固定出口");
        if (isProxyError) {
          if ((reason === "quota_exhausted" || reason === "seat_expired") && typeof state.callbacks.getCatEgressUrl === "function") {
            const link = document.createElement("a");
            link.className = "egress-inline-link";
            link.href = state.callbacks.getCatEgressUrl();
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            link.textContent = "续费 / 加油包 ↗";
            dom.statusEl.append(" ", link);
          } else if (typeof state.callbacks.openEgress === "function") {
            const link = document.createElement("button");
            link.type = "button";
            link.className = "egress-inline-link";
            link.textContent = "前往固定出口 →";
            link.addEventListener("click", () => state.callbacks.openEgress?.());
            dom.statusEl.append(" ", link);
          }
        }
      }
      if (statusState) dom.statusEl.dataset.state = statusState;
      else delete dom.statusEl.dataset.state;
      if (text && statusState !== "error") {
        state.statusTimer = window.setTimeout(() => {
          if (dom.statusEl.textContent === text) {
            dom.statusEl.replaceChildren();
            delete dom.statusEl.dataset.state;
          }
        }, 5e3);
      }
    }
    function isEmbeddedTerminalSelected() {
      return actions.isSshHost() || state.selectedTerminal === EMBEDDED_TERMINAL_ID;
    }
    function hasDetectedAvailableTerminal() {
      if (isEmbeddedTerminalSelected()) return true;
      return state.terminalsLoaded && state.terminals.some((item) => item.available && item.id === state.selectedTerminal);
    }
    function terminalDisplayName(id = state.selectedTerminal) {
      if (id === EMBEDDED_TERMINAL_ID) return "内置终端";
      const found = state.terminals.find((item) => item.id === id);
      if (found) return found.name === "Terminal.app" ? "Terminal" : found.name;
      return "";
    }
    function updatePrimaryButtonLabel() {
      const tool = actions.toolLabel();
      const term = hasDetectedAvailableTerminal() ? terminalDisplayName() : "";
      let text;
      if (state.launching) {
        text = "正在启动 " + tool + "…";
      } else if (actions.isRemoteTarget()) {
        text = "仅本机支持启动 " + tool;
      } else if (isEmbeddedTerminalSelected()) {
        text = "启动 " + tool;
      } else if (term) {
        text = "在 " + term + " 中启动 " + tool;
      } else {
        text = "启动 " + tool;
      }
      if (text === state.lastLaunchBtnText && dom.launchBtn.querySelector(".glyph")) return;
      state.lastLaunchBtnText = text;
      dom.launchBtn.replaceChildren(document.createTextNode(text));
      window.modelcatVisuals?.setIcon?.(dom.launchBtn, "play");
    }
    function activeCliSpec(tool = state.activeTool) {
      return CLI_TOOL_SPECS[tool];
    }
    function activeCliBin(tool = state.activeTool) {
      const reported = state.cliTools[tool]?.bin;
      return typeof reported === "string" && reported.trim() ? reported.trim() : activeCliSpec(tool).bin;
    }
    function isActiveCliMissing(tool = state.activeTool) {
      return state.cliTools[tool]?.installed === false;
    }
    function renderCliMissingCallout() {
      if (!dom.cliMissingBox || !dom.cliMissingText) return;
      const shouldShow = !actions.isRemoteTarget() && dom.emptyCta.hidden && isActiveCliMissing();
      dom.cliMissingBox.hidden = !shouldShow;
      if (!shouldShow) return;
      const spec = activeCliSpec();
      dom.cliMissingText.textContent = spec.missingText;
      if (dom.cliInstallBtn) {
        const hasInstallCmd = Boolean(spec.installCommand);
        const nextCmd = spec.installCommand || "";
        if (dom.cliInstallBtn.dataset.installCmd !== nextCmd) {
          window.clearTimeout(state.cliInstallCopyTimer);
          delete dom.cliInstallBtn.dataset.copied;
          dom.cliInstallBtn.dataset.installCmd = nextCmd;
        }
        dom.cliInstallBtn.hidden = !hasInstallCmd;
        dom.cliInstallBtn.title = nextCmd;
        if (dom.cliInstallBtn.dataset.copied !== "true") {
          dom.cliInstallBtn.replaceChildren(document.createTextNode("复制安装命令"));
          window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, "copy");
        }
      }
      if (dom.cliRecheckBtn) {
        dom.cliRecheckBtn.disabled = state.loadingTerminals;
      }
      if (dom.cliConnectBtn) {
        dom.cliConnectBtn.hidden = !spec.showClientConnect;
      }
    }
    function setTerminalDefaultProxy(enabled) {
      state.terminalDefaultProxy = Boolean(enabled);
      writeStorage(STORAGE_TERMINAL_DEFAULT_PROXY_KEY, state.terminalDefaultProxy ? "1" : "0");
    }
    async function refreshEmbeddedProxyStatus(force = false) {
      if (!state.api || actions.isRemoteTarget()) return;
      if (state.embeddedProxyInFlight && !force) return state.embeddedProxyInFlight;
      const req = (async () => {
        try {
          state.embeddedProxyStatus = await state.api("/api/terminal/proxy-status");
        } catch {
          state.embeddedProxyStatus = null;
        }
      })();
      state.embeddedProxyInFlight = req;
      try {
        await req;
      } finally {
        if (state.embeddedProxyInFlight === req) state.embeddedProxyInFlight = null;
      }
    }
    async function resolveLaunchProxyEnabled() {
      if (!state.terminalDefaultProxy || actions.isRemoteTarget() || !state.api) return false;
      await refreshEmbeddedProxyStatus(true);
      return isProxyStatusRunning(state.embeddedProxyStatus);
    }
    function updateRemoteModeUi() {
      const remote = actions.isRemoteTarget();
      const ssh = actions.isSshHost();
      if (dom.remoteNotice) dom.remoteNotice.hidden = !remote;
      if (dom.terminalField) dom.terminalField.hidden = remote;
      dom.copyBtn.hidden = false;
      actions.emitQuickLaunchChange();
      const canPickDir = actions.canPickProjectDir();
      dom.chooseDirBtn.hidden = !canPickDir;
      dom.projectDirInput.placeholder = remote ? "可选：输入本机项目目录（用于本机终端 cd，不会发送到远程节点）" : ssh ? "/Users/you/workspace/my-project（远端主机目录）" : "/Users/you/workspace/my-project";
    }
    function syncSkipPermissionsUi() {
      if (dom.skipPermissionsToggle) {
        dom.skipPermissionsToggle.checked = state.skipPermissions;
        dom.skipPermissionsToggle.disabled = state.launching;
      }
      if (dom.skipPermissionsBox) {
        dom.skipPermissionsBox.dataset.active = state.skipPermissions ? "true" : "false";
        dom.skipPermissionsBox.title = SKIP_PERMISSIONS_TITLE;
      }
    }
    function setSkipPermissions(enabled, opts = {}) {
      state.skipPermissions = Boolean(enabled);
      writeStorage(STORAGE_SKIP_PERMISSIONS_KEY, state.skipPermissions ? "1" : "0");
      syncSkipPermissionsUi();
      actions.emitQuickLaunchChange();
      if (opts.refresh !== false) {
        if (actions.isRemoteTarget()) {
          void actions.refreshPreview({ preserveValid: true });
        } else if (dom.projectDirInput.value.trim()) {
          actions.invalidatePlan();
          void actions.refreshPreview({ preserveValid: true });
        }
      }
    }
    function updateActionButtons() {
      updateRemoteModeUi();
      const remote = actions.isRemoteTarget();
      const hasDir = Boolean(dom.projectDirInput.value.trim());
      const terminalReady = hasDetectedAvailableTerminal();
      const allAuthFailed = actions.isAllAuthFailed();
      const accountReady = actions.isAccountReady();
      const modelMissing = actions.isModelSelectionMissing();
      const cliMissing = !remote && isActiveCliMissing();
      const modelMissingReason = state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先手动选择目标模型";
      renderCliMissingCallout();
      syncSkipPermissionsUi();
      if (remote) {
        dom.launchBtn.disabled = true;
        dom.launchBtn.title = "请复制命令，在本机终端运行。";
        dom.copyBtn.disabled = !state.api || !accountReady || modelMissing || state.copying;
        dom.copyBtn.title = allAuthFailed ? "所有已启用模型来源均需重新授权" : !state.hasUsableAccount ? "请先配置可用的 " + actions.toolLabel() + " 模型来源" : modelMissing ? modelMissingReason : "复制命令到本机终端运行";
      } else {
        dom.launchBtn.disabled = !state.api || !accountReady || modelMissing || cliMissing || !hasDir || !state.lastValidPlan || !terminalReady || state.launching;
        if (allAuthFailed) {
          dom.launchBtn.title = "所有已启用模型来源均需重新授权";
        } else if (!state.hasUsableAccount) {
          dom.launchBtn.title = "请先配置并启用至少一个 " + actions.toolLabel() + " 模型来源";
        } else if (modelMissing) {
          dom.launchBtn.title = modelMissingReason;
        } else if (cliMissing) {
          dom.launchBtn.title = "本机未检测到 " + activeCliBin() + " 命令，请先安装后点击重新检测";
        } else if (!terminalReady) {
          dom.launchBtn.title = state.terminalsError || "尚未检测到可用终端，请点击刷新重试";
        } else if (!hasDir) {
          dom.launchBtn.title = "请先输入或选择项目目录";
        } else if (!state.lastValidPlan) {
          dom.launchBtn.title = "请等待启动命令校验通过";
        } else {
          dom.launchBtn.title = "";
        }
        dom.copyBtn.disabled = !state.api || !accountReady || modelMissing || !hasDir || !state.lastValidPlan || state.copying;
        dom.copyBtn.title = allAuthFailed ? "所有已启用模型来源均需重新授权" : !state.hasUsableAccount ? "请先配置可用的 " + actions.toolLabel() + " 模型来源" : modelMissing ? modelMissingReason : "";
      }
      updatePrimaryButtonLabel();
      actions.renderActionHintAndCommandBar();
      actions.emitQuickLaunchChange();
    }
    function renderTerminalPills() {
      if (!dom.terminalSelect) return;
      const externalAvailable = actions.isSshHost() ? [] : state.terminals.filter((item) => item.id !== EMBEDDED_TERMINAL_ID && item.available);
      const ordered = [EMBEDDED_TERMINAL_ENTRY, ...externalAvailable];
      const selectedItem = ordered.find((item) => item.id === state.selectedTerminal);
      if (!selectedItem || !selectedItem.available) {
        state.selectedTerminal = EMBEDDED_TERMINAL_ID;
      }
      const nextOptions = ordered.map((item) => ({
        value: item.id,
        label: item.id === EMBEDDED_TERMINAL_ID ? "内置终端" : item.name === "Terminal.app" ? "Terminal" : item.name
      }));
      const existingOptions = Array.from(dom.terminalSelect.options);
      const optionsChanged = existingOptions.length !== nextOptions.length || nextOptions.some(
        (opt, idx) => existingOptions[idx]?.value !== opt.value || existingOptions[idx]?.textContent !== opt.label
      );
      if (optionsChanged) {
        dom.terminalSelect.replaceChildren();
        for (const item of nextOptions) {
          const opt = document.createElement("option");
          opt.value = item.value;
          opt.textContent = item.label;
          dom.terminalSelect.append(opt);
        }
      }
      dom.terminalSelect.value = state.selectedTerminal;
      updateActionButtons();
    }
    async function selectTerminal(id) {
      if (actions.isSshHost() && id !== EMBEDDED_TERMINAL_ID) return;
      const entry = id === EMBEDDED_TERMINAL_ID ? EMBEDDED_TERMINAL_ENTRY : state.terminals.find((item) => item.id === id);
      if (!id || id === state.selectedTerminal || entry && !entry.available) return;
      state.selectedTerminal = id;
      renderTerminalPills();
      if (id === EMBEDDED_TERMINAL_ID) {
        void refreshEmbeddedProxyStatus();
      }
      if (state.api) {
        try {
          await state.api("/api/launcher/terminals/preferred", { terminal: id });
        } catch (error) {
          setStatus("保存终端偏好失败：" + errorMessage(error), "error");
        }
      }
      if (!actions.isRemoteTarget() && dom.projectDirInput.value.trim() && !state.lastValidPlan && !state.previewLoading) {
        void actions.refreshPreview({ preserveValid: true });
      }
    }
    async function loadTerminals(force = false, opts = {}) {
      if (!state.api || state.loadingTerminals || actions.isRemoteTarget()) return;
      if (state.terminalsLoaded && !force) return;
      const backgroundRefresh = Boolean(state.terminalsLoaded && opts.silent && !opts.announceCli);
      state.loadingTerminals = true;
      if (!backgroundRefresh) {
        state.terminalsError = "";
        dom.refreshTerminalsBtn.disabled = true;
        if (dom.cliRecheckBtn) dom.cliRecheckBtn.disabled = true;
        renderTerminalPills();
      }
      try {
        const data = await state.api("/api/launcher/terminals");
        const detected = Array.isArray(data?.terminals) ? data.terminals : [];
        state.terminals = [EMBEDDED_TERMINAL_ENTRY, ...detected];
        if (data?.cli_tools && typeof data.cli_tools === "object") {
          const nextCliTools = {};
          for (const toolId of VALID_TOOLS) {
            const entry = data.cli_tools[toolId];
            if (entry && typeof entry.installed === "boolean") {
              nextCliTools[toolId] = {
                bin: typeof entry.bin === "string" && entry.bin.trim() ? entry.bin.trim() : CLI_TOOL_SPECS[toolId].bin,
                installed: entry.installed,
                path: typeof entry.path === "string" ? entry.path : null,
                supports_no_daemon: Boolean(entry.supports_no_daemon)
              };
            }
          }
          state.cliTools = nextCliTools;
        }
        const pref = data?.preferred;
        if (actions.isSshHost() || pref === EMBEDDED_TERMINAL_ID) {
          state.selectedTerminal = EMBEDDED_TERMINAL_ID;
        } else {
          const preferredEntry = detected.find((item) => item.id === pref && item.available);
          if (preferredEntry) {
            state.selectedTerminal = preferredEntry.id;
          } else if (state.selectedTerminal !== EMBEDDED_TERMINAL_ID) {
            const currentEntry = detected.find((item) => item.id === state.selectedTerminal && item.available);
            if (!currentEntry) state.selectedTerminal = EMBEDDED_TERMINAL_ID;
          }
        }
        state.terminalsLoaded = true;
        state.terminalsError = "";
        const backendRecent = Array.isArray(data?.recent_projects) ? Array.from(new Set(
          data.recent_projects.filter((item) => typeof item === "string").map(normalizeDirForStorage).filter(Boolean)
        )) : [];
        if (backendRecent.length) {
          const merged = [...backendRecent, ...readRecentDirs().filter((d) => !backendRecent.includes(normalizeDirForStorage(d)))].slice(0, 6);
          writeStorage(STORAGE_RECENT_KEY, JSON.stringify(merged));
        }
        const backendDir = typeof data?.last_project_dir === "string" ? normalizeDirForStorage(data.last_project_dir) : "";
        let needsPreviewRefresh = false;
        if (!dom.projectDirInput.value.trim() && backendDir) {
          dom.projectDirInput.value = backendDir;
          writeStorage(STORAGE_DIR_KEY, backendDir);
          needsPreviewRefresh = true;
        }
        if (actions.isSshHost() && !dom.projectDirInput.value.trim()) {
          void actions.maybePrefillSshHomeDir();
        }
        renderRecentDirs();
        let hydratedToolOrModel = false;
        if (data?.last_models && typeof data.last_models === "object") {
          for (const [rawTool, rawModel] of Object.entries(data.last_models)) {
            const normTool = normalizeToolId(rawTool);
            if (!normTool || typeof rawModel !== "string") continue;
            const cleanModel = rawModel.trim();
            if (!cleanModel) continue;
            if (!state.userPickedModelTools.has(normTool)) {
              if (state.rememberedModels[normTool] !== cleanModel) {
                state.rememberedModels[normTool] = cleanModel;
                if (normTool === state.activeTool) hydratedToolOrModel = true;
              }
              writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
            }
          }
        }
        const backendTool = normalizeToolId(data?.last_tool);
        if (backendTool && !state.userInteractedTool) {
          state.userPickedTool = true;
          writeStorage(STORAGE_TOOL_KEY, backendTool);
          if (backendTool !== state.activeTool) {
            state.activeTool = backendTool;
            for (const btn of dom.toolSwitcher.querySelectorAll("button[data-tool]")) {
              btn.setAttribute("aria-pressed", String(btn.dataset.tool === state.activeTool));
            }
            hydratedToolOrModel = true;
          }
        }
        renderTerminalPills();
        if (hydratedToolOrModel && state.latestSnapshot) {
          actions.syncModelsForTool(true);
          if (dom.projectDirInput.value.trim()) {
            needsPreviewRefresh = true;
          }
        }
        if (needsPreviewRefresh && dom.projectDirInput.value.trim()) {
          void actions.refreshPreview({ preserveValid: true });
        }
        if (opts.announceCli) {
          const bin = activeCliBin();
          if (isActiveCliMissing()) {
            setStatus(`仍未检测到 ${bin} 命令，请确认已安装并在 PATH 中`, "error");
          } else {
            setStatus(`已检测到 ${bin} 命令`, "ok");
          }
        } else if (force && !opts.silent) {
          setStatus("已刷新本机终端列表", "ok");
        }
      } catch (error) {
        if (!backgroundRefresh) {
          state.terminalsError = "检测外部终端失败：" + errorMessage(error);
          if (!state.terminalsLoaded) {
            state.terminals = [EMBEDDED_TERMINAL_ENTRY];
            state.selectedTerminal = EMBEDDED_TERMINAL_ID;
          }
          renderTerminalPills();
          if (!opts.silent) setStatus(state.terminalsError, "error");
        }
      } finally {
        state.loadingTerminals = false;
        if (!backgroundRefresh) {
          dom.refreshTerminalsBtn.disabled = false;
          if (dom.cliRecheckBtn) dom.cliRecheckBtn.disabled = false;
          renderCliMissingCallout();
          syncSkipPermissionsUi();
        }
      }
    }
    dom.skipPermissionsToggle?.addEventListener("change", () => {
      setSkipPermissions(Boolean(dom.skipPermissionsToggle.checked));
    });
    dom.terminalSelect?.addEventListener("change", () => {
      void selectTerminal(dom.terminalSelect.value);
    });
    dom.cliRecheckBtn?.addEventListener("click", () => void loadTerminals(true, { announceCli: true }));
    dom.cliConnectBtn?.addEventListener("click", () => {
      if (window.modelcatConnections?.openClientConnect) {
        window.modelcatConnections.openClientConnect(dom.cliConnectBtn);
      } else {
        state.callbacks.openPool?.("all", null);
      }
    });
    dom.refreshTerminalsBtn.addEventListener("click", () => void loadTerminals(true));
    actions.persistProjectDirToBackend = persistProjectDirToBackend;
    actions.persistLauncherPrefs = persistLauncherPrefs;
    actions.rememberRecentDir = rememberRecentDir;
    actions.renderRecentDirs = renderRecentDirs;
    actions.setStatus = setStatus;
    actions.isEmbeddedTerminalSelected = isEmbeddedTerminalSelected;
    actions.hasDetectedAvailableTerminal = hasDetectedAvailableTerminal;
    actions.terminalDisplayName = terminalDisplayName;
    actions.updatePrimaryButtonLabel = updatePrimaryButtonLabel;
    actions.activeCliSpec = activeCliSpec;
    actions.activeCliBin = activeCliBin;
    actions.isActiveCliMissing = isActiveCliMissing;
    actions.renderCliMissingCallout = renderCliMissingCallout;
    actions.setTerminalDefaultProxy = setTerminalDefaultProxy;
    actions.refreshEmbeddedProxyStatus = refreshEmbeddedProxyStatus;
    actions.resolveLaunchProxyEnabled = resolveLaunchProxyEnabled;
    actions.updateRemoteModeUi = updateRemoteModeUi;
    actions.updateActionButtons = updateActionButtons;
    actions.renderTerminalPills = renderTerminalPills;
    actions.selectTerminal = selectTerminal;
    actions.loadTerminals = loadTerminals;
    actions.syncSkipPermissionsUi = syncSkipPermissionsUi;
    actions.setSkipPermissions = setSkipPermissions;
  }

  // launcher/picker.ts
  function registerPicker(ctx) {
    const { dom, state, actions } = ctx;
    function renderModelHintLine(stats, _pooledItems) {
      dom.modelHint.replaceChildren();
      const manageLink = document.createElement("button");
      manageLink.type = "button";
      manageLink.className = "launcher-pool-link";
      manageLink.textContent = "管理来源 ›";
      manageLink.addEventListener("click", () => {
        actions.openModelConfig(false);
      });
      let warnTone = null;
      let warnText = "";
      if (!state.latestSnapshot || stats.total === 0) {
        warnTone = "warn";
        warnText = "未配置模型";
      } else if (state.stalePaidFallback) {
        warnTone = "warn";
        warnText = "原模型离线";
      } else if (stats.enabled === 0) {
        warnTone = "warn";
        warnText = "来源已停用";
      } else if (stats.healthy === 0 && stats.authFailed > 0 && stats.cooling === 0) {
        warnTone = "error";
        warnText = "需重新授权";
      } else if (stats.healthy === 0 && stats.issues > 0) {
        warnTone = "warn";
        warnText = "来源离线";
      } else if (stats.issues > 0) {
        warnTone = "warn";
        warnText = stats.issues + " 个异常";
      }
      if (warnTone && warnText) {
        const badge = document.createElement("span");
        badge.className = "launcher-pool-badge";
        badge.dataset.tone = warnTone;
        badge.textContent = warnText;
        dom.modelHint.append(badge);
      }
      const paidRate = !state.stalePaidFallback ? findSelectedCatPaidRate(state.latestSnapshot, state.activeTool, dom.modelSelect.value) : "";
      if (paidRate) {
        const rateEl = document.createElement("span");
        rateEl.className = "launcher-rate-pill";
        rateEl.textContent = paidRate;
        rateEl.title = "CAT 平台按量计费单价（输入 / 输出 每百万 Token）";
        dom.modelHint.append(rateEl);
      }
      dom.modelHint.append(manageLink);
    }
    function syncEmptyCatShortcut(showEmpty) {
      if (!dom.emptyCatBtn) return;
      if (!showEmpty) {
        dom.emptyCatBtn.hidden = true;
        return;
      }
      const hasCatConn = (state.latestSnapshot?.connections || []).some(isCatConn);
      const catBound = Boolean(state.callbacks.hasCatBuyerKey?.()) || hasCatConn;
      dom.emptyCatBtn.hidden = state.hasAnyToolAccount || catBound || typeof state.callbacks.openCatKeySettings !== "function";
    }
    function modelPickerOptions() {
      if (!dom.modelPickerResults) return [];
      return [...dom.modelPickerResults.querySelectorAll(".launcher-model-option")];
    }
    function setModelPickerActiveIndex(nextIndex, scrollIntoView = true) {
      if (!dom.modelPickerSearch) return;
      const options = modelPickerOptions();
      if (!options.length) {
        state.modelPickerActiveIndex = -1;
        dom.modelPickerSearch.removeAttribute("aria-activedescendant");
        return;
      }
      const clamped = (nextIndex % options.length + options.length) % options.length;
      state.modelPickerActiveIndex = clamped;
      for (let i = 0; i < options.length; i++) {
        options[i].toggleAttribute("data-active", i === clamped);
      }
      const activeOption = options[clamped];
      dom.modelPickerSearch.setAttribute("aria-activedescendant", activeOption.id);
      if (scrollIntoView) activeOption.scrollIntoView({ block: "nearest" });
    }
    function sizeModelPickerPanel() {
      if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerResults || dom.modelPickerPanel.hidden) return;
      const triggerRect = dom.modelPickerTrigger.getBoundingClientRect();
      const viewportH = window.innerHeight || document.documentElement.clientHeight || 0;
      if (!viewportH || !triggerRect.top && !triggerRect.bottom) return;
      const spaceBelow = Math.floor(viewportH - triggerRect.bottom - 16);
      const spaceAbove = Math.floor(triggerRect.top - 16);
      const openAbove = spaceBelow < 200 && spaceAbove > spaceBelow;
      dom.modelPickerPanel.dataset.placement = openAbove ? "top" : "bottom";
      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const chromeHeight = 56;
      const maxHeight = Math.max(96, Math.min(420, availableSpace - chromeHeight));
      dom.modelPickerResults.style.maxHeight = maxHeight + "px";
    }
    function closeModelPicker(restoreFocus = false) {
      if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerResults || !dom.modelPickerSearch) return;
      const wasOpen = !dom.modelPickerPanel.hidden;
      dom.modelPickerPanel.hidden = true;
      delete dom.modelPickerPanel.dataset.placement;
      dom.modelPickerResults.style.maxHeight = "";
      dom.modelPickerTrigger.setAttribute("aria-expanded", "false");
      dom.modelPickerSearch.removeAttribute("aria-activedescendant");
      state.modelPickerActiveIndex = -1;
      if (wasOpen && restoreFocus && !dom.modelPickerTrigger.disabled) {
        dom.modelPickerTrigger.focus({ preventScroll: true });
      }
    }
    function syncModelPickerTrigger() {
      if (!dom.modelPickerTrigger || !dom.modelPickerTriggerName || !dom.modelPickerTriggerSource) return;
      const currentVal = dom.modelSelect.value;
      if (state.stalePaidFallback && !currentVal) {
        dom.modelPickerTriggerName.textContent = "原模型已离线，请重新选择";
        dom.modelPickerTriggerName.dataset.auto = "true";
        dom.modelPickerTriggerSource.textContent = "";
        dom.modelPickerTriggerSource.hidden = true;
        delete dom.modelPickerTriggerSource.dataset.tone;
        dom.modelPickerTrigger.dataset.stale = "true";
        dom.modelPickerTrigger.title = "原模型已离线，请重新选择";
        return;
      }
      delete dom.modelPickerTrigger.dataset.stale;
      const item = state.pickerItemsByValue.get(currentVal);
      if (item) {
        dom.modelPickerTriggerName.textContent = item.displayName;
        if (item.isAuto) {
          dom.modelPickerTriggerName.dataset.auto = "true";
        } else {
          delete dom.modelPickerTriggerName.dataset.auto;
        }
        if (item.sourceBadge) {
          dom.modelPickerTriggerSource.textContent = item.sourceBadge;
          dom.modelPickerTriggerSource.hidden = false;
          if (item.badgeTone) dom.modelPickerTriggerSource.dataset.tone = item.badgeTone;
          else delete dom.modelPickerTriggerSource.dataset.tone;
          dom.modelPickerTrigger.title = item.displayName + " " + item.sourceBadge;
        } else {
          dom.modelPickerTriggerSource.textContent = "";
          dom.modelPickerTriggerSource.hidden = true;
          delete dom.modelPickerTriggerSource.dataset.tone;
          dom.modelPickerTrigger.title = item.displayName;
        }
        return;
      }
      const autoLabel = "自动（使用 " + actions.toolLabel() + " 默认模型）";
      dom.modelPickerTriggerName.textContent = currentVal || autoLabel;
      if (!currentVal) dom.modelPickerTriggerName.dataset.auto = "true";
      else delete dom.modelPickerTriggerName.dataset.auto;
      dom.modelPickerTriggerSource.textContent = "";
      dom.modelPickerTriggerSource.hidden = true;
      delete dom.modelPickerTriggerSource.dataset.tone;
      dom.modelPickerTrigger.title = currentVal || autoLabel;
    }
    function renderModelPickerOption(item, optionSeq, isSelected) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.className = "launcher-model-option";
      btn.id = "launcher-model-opt-" + optionSeq;
      btn.setAttribute("role", "option");
      btn.dataset.value = item.value;
      if (item.isAuto) btn.dataset.auto = "true";
      btn.setAttribute("aria-selected", String(isSelected));
      const nameEl = document.createElement("span");
      nameEl.className = "launcher-model-option-name";
      if (item.isAuto) nameEl.dataset.auto = "true";
      nameEl.textContent = item.displayName;
      const metaEl = document.createElement("span");
      metaEl.className = "launcher-model-option-meta";
      if (item.sourceBadge) {
        const badgeEl = document.createElement("span");
        badgeEl.className = "launcher-model-badge";
        if (item.badgeTone) badgeEl.dataset.tone = item.badgeTone;
        badgeEl.textContent = item.sourceBadge;
        metaEl.append(badgeEl);
      }
      const checkEl = document.createElement("span");
      checkEl.className = "launcher-model-check";
      checkEl.setAttribute("aria-hidden", "true");
      if (isSelected) checkEl.textContent = "✓";
      metaEl.append(checkEl);
      btn.append(nameEl, metaEl);
      return btn;
    }
    function refreshModelPicker(preferSelected = false) {
      if (!dom.modelPickerPanel || !dom.modelPickerSearch || !dom.modelPickerResults || dom.modelPickerPanel.hidden) return;
      const prevActiveBtn = preferSelected ? null : modelPickerOptions()[state.modelPickerActiveIndex] ?? null;
      const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== void 0);
      const prevActiveVal = hasPrevActive ? prevActiveBtn?.dataset.value ?? "" : "";
      const rawQuery = dom.modelPickerSearch.value.trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
      const selectedVal = state.stalePaidFallback && !dom.modelSelect.value ? null : dom.modelSelect.value;
      const matchesTokens = (item) => {
        if (!tokens.length) return true;
        const haystack = [
          item.displayName,
          item.value,
          item.sourceBadge,
          item.groupLabel,
          item.searchExtra || ""
        ].filter(Boolean).join(" ").toLowerCase();
        return tokens.every((token) => haystack.includes(token));
      };
      const content = document.createDocumentFragment();
      let optionSeq = 0;
      let selectedOptionIndex = -1;
      let preservedActiveIndex = -1;
      if (state.pickerAutoItem && matchesTokens(state.pickerAutoItem)) {
        const isSelected = selectedVal === "";
        if (isSelected) selectedOptionIndex = optionSeq;
        if (hasPrevActive && prevActiveVal === "") preservedActiveIndex = optionSeq;
        const autoWrap = document.createElement("div");
        autoWrap.className = "launcher-model-group launcher-model-group-auto";
        autoWrap.append(renderModelPickerOption(state.pickerAutoItem, optionSeq, isSelected));
        optionSeq += 1;
        content.append(autoWrap);
      }
      for (const groupSpec of state.pickerGroups) {
        const matched = groupSpec.items.filter(matchesTokens);
        if (!matched.length) continue;
        const groupEl = document.createElement("div");
        groupEl.className = "launcher-model-group";
        groupEl.setAttribute("role", "group");
        groupEl.setAttribute("aria-label", groupSpec.label);
        const head = document.createElement("div");
        head.className = "launcher-model-group-head";
        const title = document.createElement("span");
        title.textContent = groupSpec.label;
        const count = document.createElement("span");
        count.className = "launcher-model-group-count";
        count.textContent = String(matched.length);
        head.append(title, count);
        groupEl.append(head);
        for (const item of matched) {
          const isSelected = selectedVal === item.value;
          if (isSelected) selectedOptionIndex = optionSeq;
          if (hasPrevActive && prevActiveVal === item.value) preservedActiveIndex = optionSeq;
          groupEl.append(renderModelPickerOption(item, optionSeq, isSelected));
          optionSeq += 1;
        }
        content.append(groupEl);
      }
      if (!optionSeq) {
        const empty = document.createElement("p");
        empty.className = "launcher-model-empty";
        empty.textContent = "未找到匹配的模型";
        content.append(empty);
      }
      dom.modelPickerResults.replaceChildren(content);
      sizeModelPickerPanel();
      if (!optionSeq) {
        setModelPickerActiveIndex(-1, false);
        return;
      }
      const targetIdx = preservedActiveIndex >= 0 ? preservedActiveIndex : (preferSelected || !tokens.length) && selectedOptionIndex >= 0 ? selectedOptionIndex : 0;
      setModelPickerActiveIndex(targetIdx, preferSelected);
    }
    function openModelPicker() {
      if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerSearch || dom.modelPickerTrigger.disabled) return;
      if (!dom.modelPickerPanel.hidden) {
        closeModelPicker(true);
        return;
      }
      dom.modelPickerSearch.value = "";
      dom.modelPickerPanel.hidden = false;
      dom.modelPickerTrigger.setAttribute("aria-expanded", "true");
      refreshModelPicker(true);
      dom.modelPickerSearch.focus({ preventScroll: true });
    }
    function handleModelSelectionChanged() {
      if (dom.modelSelect.value.trim()) {
        state.stalePaidFallback = false;
        const staleOpt = dom.modelSelect.querySelector('option[data-stale-placeholder="true"]');
        if (staleOpt) staleOpt.remove();
      }
      syncModelPickerTrigger();
      renderModelHintLine(state.latestAccountStats, state.latestPooledItems);
      state.userPickedModelTools.add(state.activeTool);
      const persistedVal = dom.modelSelect.value || (state.allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : "");
      actions.persistLauncherPrefs({
        tool: state.activeTool,
        model: persistedVal,
        last_tool: state.activeTool
      });
      actions.invalidatePlan();
      if (actions.isRemoteTarget() || dom.projectDirInput.value.trim()) void actions.refreshPreview();
    }
    function selectModelPickerValue(nextVal) {
      dom.modelSelect.value = nextVal;
      handleModelSelectionChanged();
      closeModelPicker(true);
    }
    function syncModelsForTool(force = false) {
      const {
        stats,
        pooledItems,
        catSelfFreeItems,
        catPaidItems,
        pinnedItems,
        legacyIdMap
      } = buildModelGroups(state.latestSnapshot, state.activeTool);
      state.latestAccountStats = stats;
      state.latestPooledItems = pooledItems;
      state.hasAnyToolAccount = stats.total > 0;
      state.hasUsableAccount = stats.enabled > 0;
      const nextSignature = JSON.stringify([
        state.activeTool,
        stats,
        pooledItems,
        catSelfFreeItems,
        catPaidItems,
        pinnedItems
      ]);
      if (!force && nextSignature === state.modelSignature) {
        syncEmptyCatShortcut(Boolean(state.latestSnapshot) && !state.hasUsableAccount);
        syncModelPickerTrigger();
        renderModelHintLine(stats, pooledItems);
        actions.updateActionButtons();
        return;
      }
      state.modelSignature = nextSignature;
      const storageKey = STORAGE_MODEL_PREFIX + state.activeTool;
      const previous = force ? null : dom.modelSelect.value;
      const saved = state.rememberedModels[state.activeTool] || readStorage(storageKey);
      const hadPriorSelection = Boolean(previous) || Boolean(saved);
      const allValues = /* @__PURE__ */ new Set();
      const hasCatModels = catSelfFreeItems.length > 0 || catPaidItems.length > 0;
      const includeAuto = pooledItems.length > 0 || !hasCatModels;
      state.allowEmptyAutoModel = includeAuto;
      state.stalePaidFallback = false;
      const makeModelOption = (item) => {
        const opt = new Option(item.label, item.value);
        if (item.routeMeta) {
          opt.dataset.routeKind = item.routeMeta.routeKind || "local";
          opt.dataset.scopePrefix = item.routeMeta.scopePrefix || "";
          opt.dataset.bareModel = item.routeMeta.bareModel || item.value;
          if (item.routeMeta.autoModel) opt.dataset.autoModel = item.routeMeta.autoModel;
          opt.dataset.pinned = item.routeMeta.pinned ? "1" : "0";
        }
        return opt;
      };
      const nextPickerGroups = [];
      const nextItemsByValue = /* @__PURE__ */ new Map();
      const autoLabel = "自动（使用 " + actions.toolLabel() + " 默认模型）";
      const fragment = document.createDocumentFragment();
      if (includeAuto) {
        allValues.add("");
        fragment.append(new Option(autoLabel, ""));
        const autoItem = {
          value: "",
          displayName: autoLabel,
          sourceBadge: "",
          groupLabel: "",
          searchExtra: "自动 auto default " + actions.toolLabel(),
          isAuto: true
        };
        state.pickerAutoItem = autoItem;
        nextItemsByValue.set("", autoItem);
      } else {
        state.pickerAutoItem = null;
      }
      if (pooledItems.length) {
        const group = document.createElement("optgroup");
        const groupLabel = pooledItems.some((i) => i.count > 1) ? "本机（自动切换）" : "本机";
        group.label = groupLabel;
        const pickerItems = [];
        for (const item of pooledItems) {
          allValues.add(item.value);
          group.append(makeModelOption(item));
          const pickerItem = {
            value: item.value,
            displayName: item.displayName,
            sourceBadge: item.sourceBadge,
            groupLabel,
            searchExtra: item.searchExtra
          };
          pickerItems.push(pickerItem);
          nextItemsByValue.set(item.value, pickerItem);
        }
        nextPickerGroups.push({ label: groupLabel, items: pickerItems });
        fragment.append(group);
      }
      if (catSelfFreeItems.length) {
        const group = document.createElement("optgroup");
        const groupLabel = "云端自用";
        group.label = groupLabel;
        const pickerItems = [];
        for (const item of catSelfFreeItems) {
          allValues.add(item.value);
          group.append(makeModelOption(item));
          const pickerItem = {
            value: item.value,
            displayName: item.displayName,
            sourceBadge: item.sourceBadge,
            badgeTone: item.badgeTone,
            groupLabel,
            searchExtra: item.searchExtra
          };
          pickerItems.push(pickerItem);
          nextItemsByValue.set(item.value, pickerItem);
        }
        nextPickerGroups.push({ label: groupLabel, items: pickerItems });
        fragment.append(group);
      }
      if (catPaidItems.length) {
        const group = document.createElement("optgroup");
        const groupLabel = "云端计费";
        group.label = groupLabel;
        const pickerItems = [];
        for (const item of catPaidItems) {
          allValues.add(item.value);
          group.append(makeModelOption(item));
          const pickerItem = {
            value: item.value,
            displayName: item.displayName,
            sourceBadge: item.sourceBadge,
            badgeTone: item.badgeTone,
            groupLabel,
            searchExtra: item.searchExtra
          };
          pickerItems.push(pickerItem);
          nextItemsByValue.set(item.value, pickerItem);
        }
        nextPickerGroups.push({ label: groupLabel, items: pickerItems });
        fragment.append(group);
      }
      if (pinnedItems.length) {
        const group = document.createElement("optgroup");
        const groupLabel = "指定账号";
        group.label = groupLabel;
        const pickerItems = [];
        for (const item of pinnedItems) {
          allValues.add(item.value);
          group.append(makeModelOption(item));
          const pickerItem = {
            value: item.value,
            displayName: item.displayName,
            sourceBadge: item.sourceBadge,
            groupLabel,
            searchExtra: "指定账号 pin " + item.sourceBadge
          };
          pickerItems.push(pickerItem);
          nextItemsByValue.set(item.value, pickerItem);
        }
        nextPickerGroups.push({ label: groupLabel, items: pickerItems });
        fragment.append(group);
      }
      state.pickerGroups = nextPickerGroups;
      state.pickerItemsByValue = nextItemsByValue;
      dom.modelSelect.replaceChildren(fragment);
      const firstHealthyPooled = pooledItems.find((item) => item.hasHealthy);
      const firstHealthyCatSelfFree = catSelfFreeItems.find((item) => item.hasHealthy) || catSelfFreeItems[0];
      const firstFallbackPooled = pooledItems.find((item) => item.hasNonAuthFailed) || pooledItems[0];
      const migratedPrevious = previous && !allValues.has(previous) ? legacyIdMap.get(previous) || previous : previous;
      const migratedSaved = saved && saved !== AUTO_MODEL_SENTINEL && !allValues.has(saved) ? legacyIdMap.get(saved) || saved : saved;
      if (migratedPrevious && allValues.has(migratedPrevious)) {
        dom.modelSelect.value = migratedPrevious;
        if (migratedPrevious !== previous) {
          actions.persistLauncherPrefs({ tool: state.activeTool, model: migratedPrevious });
        }
      } else if (saved === AUTO_MODEL_SENTINEL && includeAuto && allValues.has("")) {
        dom.modelSelect.value = "";
      } else if (migratedSaved && migratedSaved !== AUTO_MODEL_SENTINEL && allValues.has(migratedSaved)) {
        dom.modelSelect.value = migratedSaved;
        if (migratedSaved !== saved) {
          actions.persistLauncherPrefs({ tool: state.activeTool, model: migratedSaved });
        }
      } else if (firstHealthyPooled) {
        dom.modelSelect.value = firstHealthyPooled.value;
      } else if (firstHealthyCatSelfFree) {
        dom.modelSelect.value = firstHealthyCatSelfFree.value;
      } else if (firstFallbackPooled) {
        dom.modelSelect.value = firstFallbackPooled.value;
      } else if (pinnedItems.length) {
        dom.modelSelect.value = pinnedItems[0].value;
      } else if (catPaidItems.length) {
        if (hadPriorSelection) {
          const placeholder = new Option("原模型已离线，请重新选择", "");
          placeholder.disabled = true;
          placeholder.dataset.stalePlaceholder = "true";
          dom.modelSelect.insertBefore(placeholder, dom.modelSelect.firstChild);
          dom.modelSelect.value = "";
          state.stalePaidFallback = true;
        } else {
          const firstHealthyCatPaid = catPaidItems.find((item) => item.hasHealthy) || catPaidItems[0];
          if (firstHealthyCatPaid) {
            dom.modelSelect.value = firstHealthyCatPaid.value;
          }
        }
      } else {
        dom.modelSelect.value = "";
      }
      const showEmpty = Boolean(state.latestSnapshot) && !state.hasUsableAccount;
      dom.emptyCta.hidden = !showEmpty;
      if (showEmpty) {
        if (state.hasAnyToolAccount) {
          dom.emptyText.textContent = actions.toolLabel() + " 的来源已停用或暂停，启用后即可启动";
          dom.emptyBtn.textContent = "启用来源 →";
        } else if (state.activeTool === "claude") {
          dom.emptyText.textContent = "暂无可用于 Claude Code 的模型";
          dom.emptyBtn.textContent = "添加来源 →";
        } else if (state.activeTool === "codex") {
          dom.emptyText.textContent = "暂无可用于 Codex 的模型";
          dom.emptyBtn.textContent = "添加来源 →";
        } else {
          dom.emptyText.textContent = "暂无可用于 Antigravity 的模型";
          dom.emptyBtn.textContent = "添加来源 →";
        }
      }
      syncEmptyCatShortcut(showEmpty);
      syncModelPickerTrigger();
      if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) {
        refreshModelPicker(false);
      }
      renderModelHintLine(stats, pooledItems);
      actions.updateActionButtons();
      if (actions.isRemoteTarget()) {
        void actions.refreshPreview({ preserveValid: true });
      } else if (dom.projectDirInput.value.trim()) {
        if (!state.lastValidPlan && !state.previewLoading) {
          void actions.refreshPreview({ preserveValid: true });
        } else if (state.lastPreviewPayloadKey !== actions.currentPreviewKey()) {
          actions.schedulePreview(60, { preserveValid: true });
        }
      }
    }
    dom.modelSelect.addEventListener("change", () => {
      handleModelSelectionChanged();
    });
    const preventModelPickerBlurWhileOpen = (event) => {
      if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) event.preventDefault();
    };
    dom.modelPickerTrigger?.addEventListener("mousedown", preventModelPickerBlurWhileOpen);
    dom.modelLabel?.addEventListener("mousedown", preventModelPickerBlurWhileOpen);
    dom.modelPickerTrigger?.addEventListener("click", () => openModelPicker());
    dom.modelPickerSearch?.addEventListener("input", () => refreshModelPicker(false));
    dom.modelPickerResults?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".launcher-model-option");
      if (!item || item.dataset.value === void 0) return;
      selectModelPickerValue(item.dataset.value);
    });
    dom.modelPickerResults?.addEventListener("pointermove", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".launcher-model-option");
      if (!item) return;
      const idx = modelPickerOptions().indexOf(item);
      if (idx >= 0 && idx !== state.modelPickerActiveIndex) {
        setModelPickerActiveIndex(idx, false);
      }
    });
    dom.modelPickerPanel?.addEventListener("keydown", (event) => {
      if (dom.modelPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setModelPickerActiveIndex(state.modelPickerActiveIndex + 1, true);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setModelPickerActiveIndex(
          state.modelPickerActiveIndex < 0 ? 0 : state.modelPickerActiveIndex - 1,
          true
        );
        return;
      }
      if (event.key === "Home" && (event.target !== dom.modelPickerSearch || !dom.modelPickerSearch?.value)) {
        event.preventDefault();
        setModelPickerActiveIndex(0, true);
        return;
      }
      if (event.key === "End" && (event.target !== dom.modelPickerSearch || !dom.modelPickerSearch?.value)) {
        event.preventDefault();
        const opts = modelPickerOptions();
        if (opts.length) setModelPickerActiveIndex(opts.length - 1, true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const opts = modelPickerOptions();
        const picked = opts[state.modelPickerActiveIndex] || opts[0];
        if (picked && picked.dataset.value !== void 0) {
          selectModelPickerValue(picked.dataset.value);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeModelPicker(true);
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && dom.modelPickerPanel && !dom.modelPickerPanel.hidden) {
        event.preventDefault();
        event.stopPropagation();
        closeModelPicker(true);
      }
    });
    document.addEventListener("pointerdown", (event) => {
      if (!dom.modelPickerPanel || dom.modelPickerPanel.hidden) return;
      const target = event.target instanceof Node ? event.target : null;
      if (!target) return;
      if (dom.modelPickerWrap?.contains(target) || dom.modelLabel?.contains(target)) return;
      closeModelPicker(false);
    });
    dom.modelPickerWrap?.addEventListener("focusout", (event) => {
      if (!dom.modelPickerPanel || dom.modelPickerPanel.hidden) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (next && !dom.modelPickerWrap.contains(next) && !dom.modelLabel?.contains(next)) {
        closeModelPicker(false);
      }
    });
    window.addEventListener("resize", () => {
      if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) sizeModelPickerPanel();
    });
    actions.renderModelHintLine = renderModelHintLine;
    actions.syncEmptyCatShortcut = syncEmptyCatShortcut;
    actions.closeModelPicker = closeModelPicker;
    actions.syncModelPickerTrigger = syncModelPickerTrigger;
    actions.handleModelSelectionChanged = handleModelSelectionChanged;
    actions.syncModelsForTool = syncModelsForTool;
  }

  // launcher/launch.ts
  function registerLaunch(ctx) {
    const { dom, state, actions } = ctx;
    function buildRemoteShellCommand(apiKey) {
      const dir = dom.projectDirInput.value.trim();
      const origin = location.origin.replace(/\/+$/, "") + (window.MODELCAT_BASE_PATH || "");
      const rawModel = dom.modelSelect.value.trim();
      const { baseUrl: scopedOrigin, model, pinned } = actions.splitRemoteLauncherRouteScope(
        origin,
        rawModel,
        actions.selectedModelRouteMeta()
      );
      const parts = [];
      if (dir) parts.push("cd " + shellQuote(dir) + " &&");
      if (state.activeTool === "codex") {
        const baseUrl = scopedOrigin + "/v1";
        const providerTable = 'model_providers.modelcat={ name="ModelCat", base_url="' + tomlEscapeBasic(baseUrl) + '", env_key="MODELCAT_API_KEY", wire_api="responses" }';
        const cmd = [
          "MODELCAT_API_KEY=" + shellQuote(apiKey),
          "codex"
        ];
        if (state.cliTools.codex?.supports_no_daemon) cmd.push("--no-daemon");
        cmd.push(
          "-c",
          shellQuote('model_provider="modelcat"'),
          "-c",
          shellQuote(providerTable)
        );
        if (model) cmd.push("-m", shellQuote(model));
        if (state.skipPermissions) cmd.push("--dangerously-bypass-approvals-and-sandbox");
        parts.push(cmd.join(" "));
      } else if (state.activeTool === "claude") {
        const cmd = [
          "env",
          "-u",
          "ANTHROPIC_API_KEY",
          "ANTHROPIC_AUTH_TOKEN=" + shellQuote(apiKey),
          "ANTHROPIC_BASE_URL=" + shellQuote(scopedOrigin)
        ];
        if (model) {
          if (pinned) {
            cmd.push("ANTHROPIC_DEFAULT_HAIKU_MODEL=" + shellQuote(model));
          }
          cmd.push("ANTHROPIC_MODEL=" + shellQuote(model));
          if (pinned) {
            cmd.push("ANTHROPIC_SMALL_FAST_MODEL=" + shellQuote(model));
          }
        }
        cmd.push("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=" + shellQuote("1"));
        cmd.push("claude");
        if (model) cmd.push("--model", shellQuote(model));
        if (state.skipPermissions) cmd.push("--dangerously-skip-permissions");
        parts.push(cmd.join(" "));
      } else {
        const cliModel = model ? formatAgyCliModelArg(model) : "";
        const settings = { modelProvider: "gemini" };
        if (cliModel) settings.model = cliModel;
        const cmd = [
          "GEMINI_API_KEY=" + shellQuote(apiKey),
          "GOOGLE_GEMINI_BASE_URL=" + shellQuote(scopedOrigin),
          "agy",
          "--settings",
          shellQuote(JSON.stringify(settings))
        ];
        if (cliModel) cmd.push("--model", shellQuote(cliModel));
        if (state.skipPermissions) cmd.push("--dangerously-skip-permissions");
        parts.push(cmd.join(" "));
      }
      return parts.join(" ");
    }
    function invalidatePlan() {
      state.lastValidPlan = false;
      state.lastPreviewPayloadKey = "";
      state.previewError = "";
      actions.updateActionButtons();
    }
    function setCmdExpanded(expanded) {
      state.cmdExpanded = Boolean(expanded);
      if (dom.cmdBar) dom.cmdBar.dataset.expanded = String(state.cmdExpanded);
      if (dom.expandBtn) {
        dom.expandBtn.textContent = state.cmdExpanded ? "收起" : "展开";
        dom.expandBtn.setAttribute("aria-expanded", String(state.cmdExpanded));
      }
    }
    function renderActionHintAndCommandBar() {
      const remote = actions.isRemoteTarget();
      const dir = dom.projectDirInput.value.trim();
      const hasDir = Boolean(dir);
      const terminalReady = actions.hasDetectedAvailableTerminal();
      const hasCommand = Boolean(dom.previewCode.textContent?.trim());
      const allAuthFailed = actions.isAllAuthFailed();
      const accountReady = actions.isAccountReady();
      const modelMissing = actions.isModelSelectionMissing();
      const cliMissing = !remote && actions.isActiveCliMissing();
      const previewPending = state.previewLoading || state.previewTimer !== 0;
      const initialTerminalsPending = !state.terminalsLoaded && state.loadingTerminals;
      const readyForTerminalBar = remote ? accountReady && !modelMissing && hasCommand : accountReady && !modelMissing && hasDir && state.lastValidPlan && terminalReady && hasCommand;
      let actionHint = "";
      if (!remote && dom.launchBtn.disabled && !state.launching && state.latestSnapshot) {
        if (allAuthFailed) {
          actionHint = "所有已启用模型来源均需重新授权";
        } else if (!state.hasUsableAccount) {
          if (dom.emptyCta.hidden) {
            actionHint = "请先配置可用的 " + actions.toolLabel() + " 模型来源";
          }
        } else if (modelMissing) {
          actionHint = state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先选择目标模型";
        } else if (cliMissing) {
          if (!dom.cliMissingBox || dom.cliMissingBox.hidden) {
            actionHint = "请先安装本机命令";
          }
        } else if (!terminalReady) {
          if (!initialTerminalsPending) {
            actionHint = state.terminalsError || "未检测到可用终端";
          }
        } else if (!hasDir) {
          if (!initialTerminalsPending) {
            actionHint = "请先选择项目目录";
          }
        } else if (!state.lastValidPlan && !previewPending && !state.previewError) {
          actionHint = "请等待启动命令校验通过";
        }
      }
      if (dom.actionHintEl) {
        dom.actionHintEl.textContent = actionHint;
        dom.actionHintEl.hidden = !actionHint;
      }
      if (dom.cmdStrip) dom.cmdStrip.hidden = !(remote && readyForTerminalBar);
      if (!readyForTerminalBar && state.cmdExpanded) setCmdExpanded(false);
      if (dom.readinessErrorEl) {
        const errText = !readyForTerminalBar && !remote && state.previewError ? state.previewError : "";
        dom.readinessErrorEl.textContent = errText;
        dom.readinessErrorEl.hidden = !errText;
      }
      if (dom.inlineCopyBtn) dom.inlineCopyBtn.disabled = dom.copyBtn.disabled;
    }
    function buildPayload() {
      const { isCrossPoolAutoEffective } = actions;
      return {
        project_dir: dom.projectDirInput.value.trim(),
        model: dom.modelSelect.value || null,
        terminal: state.selectedTerminal && state.selectedTerminal !== EMBEDDED_TERMINAL_ID ? state.selectedTerminal : null,
        extra_args: [],
        cross_pool_auto: isCrossPoolAutoEffective(),
        skip_permissions: state.skipPermissions
      };
    }
    function currentPreviewKey() {
      return JSON.stringify([actions.isRemoteTarget(), state.activeTool, buildPayload()]);
    }
    function schedulePreview(delay = 200, opts = {}) {
      window.clearTimeout(state.previewTimer);
      state.previewTimer = window.setTimeout(() => {
        state.previewTimer = 0;
        void refreshPreview(opts);
      }, delay);
    }
    async function refreshPreview({ rememberOnSuccess = false, preserveValid = false, force = false } = {}) {
      const payloadKey = currentPreviewKey();
      if (!force && !rememberOnSuccess && state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey) {
        return;
      }
      window.clearTimeout(state.previewTimer);
      state.previewTimer = 0;
      state.previewController?.abort();
      state.previewController = null;
      state.previewLoading = false;
      state.inFlightPreviewPayloadKey = "";
      state.previewError = "";
      if (actions.isModelSelectionMissing()) {
        state.lastValidPlan = false;
        state.lastPreviewPayloadKey = "";
        if (dom.previewCode.textContent) dom.previewCode.textContent = "";
        actions.updateActionButtons();
        return;
      }
      if (actions.isRemoteTarget()) {
        state.lastValidPlan = actions.isAccountReady();
        state.lastPreviewPayloadKey = state.lastValidPlan ? payloadKey : "";
        const nextCmd = buildRemoteShellCommand("••••");
        if (dom.previewCode.textContent !== nextCmd) dom.previewCode.textContent = nextCmd;
        actions.updateActionButtons();
        return;
      }
      const dir = dom.projectDirInput.value.trim();
      if (!dir) {
        state.lastValidPlan = false;
        state.lastPreviewPayloadKey = "";
        if (dom.previewCode.textContent) dom.previewCode.textContent = "";
        actions.updateActionButtons();
        return;
      }
      if (!state.api) return;
      const keepValid = Boolean(preserveValid && state.lastValidPlan);
      const controller = new AbortController();
      state.previewController = controller;
      state.previewLoading = true;
      state.inFlightPreviewPayloadKey = payloadKey;
      if (!keepValid) {
        state.lastValidPlan = false;
        state.lastPreviewPayloadKey = "";
      }
      actions.updateActionButtons();
      try {
        const plan = await state.api(actions.endpointBase() + "/preview", buildPayload(), controller.signal);
        if (state.previewController !== controller) return;
        state.previewLoading = false;
        state.inFlightPreviewPayloadKey = "";
        state.previewError = "";
        state.lastValidPlan = true;
        state.lastPreviewPayloadKey = payloadKey;
        const nextCmd = plan.display_command || "";
        if (dom.previewCode.textContent !== nextCmd) dom.previewCode.textContent = nextCmd;
        if (rememberOnSuccess && normalizeDirForStorage(dom.projectDirInput.value) === normalizeDirForStorage(dir)) {
          actions.rememberRecentDir(dir);
        }
      } catch (error) {
        if (controller.signal.aborted || state.previewController !== controller) return;
        const err = asApiError(error);
        state.previewLoading = false;
        state.inFlightPreviewPayloadKey = "";
        state.lastValidPlan = false;
        state.lastPreviewPayloadKey = "";
        if (dom.previewCode.textContent) dom.previewCode.textContent = "";
        state.previewError = err.status === 404 ? "当前节点尚未启用 " + actions.toolLabel() + " 启动接口，请升级/重启节点后重试" : "无法生成启动命令：" + errorMessage(error);
      } finally {
        if (state.previewController === controller) {
          state.previewController = null;
          state.previewLoading = false;
          state.inFlightPreviewPayloadKey = "";
          actions.updateActionButtons();
        }
      }
    }
    async function copyShellCommand() {
      if (!state.api || state.copying) return;
      if (!actions.isAccountReady()) {
        actions.setStatus(
          actions.isAllAuthFailed() ? "所有已启用模型来源均需重新授权" : "请先配置并启用至少一个 " + actions.toolLabel() + " 模型来源",
          "error"
        );
        return;
      }
      if (actions.isModelSelectionMissing()) {
        actions.setStatus(
          state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先手动选择目标模型",
          "error"
        );
        (dom.modelPickerTrigger || dom.modelSelect).focus();
        return;
      }
      const remote = actions.isRemoteTarget();
      const dir = dom.projectDirInput.value.trim();
      if (!remote && !dir) {
        actions.setStatus("请先输入项目目录", "error");
        dom.projectDirInput.focus();
        return;
      }
      state.copying = true;
      actions.updateActionButtons();
      const payload = buildPayload();
      try {
        let copied = false;
        if (remote) {
          const { key } = await state.api("/api/local-key");
          if (!key) throw new Error("无法读取本地网关密钥");
          const command = buildRemoteShellCommand(key);
          await navigator.clipboard.writeText(command);
          copied = true;
        } else {
          if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
            try {
              const blobPromise = state.api(actions.endpointBase() + "/preview", payload).then((plan) => {
                if (!plan?.shell_command) throw new Error("未能生成启动命令");
                return new Blob([plan.shell_command], { type: "text/plain" });
              });
              await navigator.clipboard.write([new ClipboardItem({ "text/plain": blobPromise })]);
              copied = true;
            } catch {
            }
          }
          if (!copied) {
            const plan = await state.api(actions.endpointBase() + "/preview", payload);
            if (!plan?.shell_command) throw new Error("未能生成启动命令");
            await navigator.clipboard.writeText(plan.shell_command);
          }
        }
        if (dir) actions.rememberRecentDir(dir);
        const msg = "已复制，可直接粘贴到终端回车";
        actions.setStatus(msg, "ok");
        window.clearTimeout(state.copyTimer);
        dom.copyBtn.dataset.copied = "true";
        dom.copyBtn.replaceChildren(document.createTextNode("已复制"));
        window.modelcatVisuals?.setIcon?.(dom.copyBtn, "check");
        if (dom.inlineCopyBtn) {
          dom.inlineCopyBtn.dataset.copied = "true";
          window.modelcatVisuals?.setIcon?.(dom.inlineCopyBtn, "check");
        }
        state.copyTimer = window.setTimeout(() => {
          delete dom.copyBtn.dataset.copied;
          dom.copyBtn.replaceChildren(document.createTextNode("复制命令"));
          window.modelcatVisuals?.setIcon?.(dom.copyBtn, "copy");
          if (dom.inlineCopyBtn) {
            delete dom.inlineCopyBtn.dataset.copied;
            window.modelcatVisuals?.setIcon?.(dom.inlineCopyBtn, "copy");
          }
        }, 2200);
      } catch (error) {
        const msg = "复制失败：" + errorMessage(error);
        actions.setStatus(msg, "error");
        state.notify(msg);
      } finally {
        state.copying = false;
        actions.updateActionButtons();
      }
    }
    async function launchTerminal() {
      if (!state.api || state.launching || actions.isRemoteTarget()) return;
      if (!actions.isAccountReady()) {
        actions.setStatus(
          actions.isAllAuthFailed() ? "所有已启用模型来源均需重新授权" : "请先配置并启用至少一个 " + actions.toolLabel() + " 模型来源",
          "error"
        );
        return;
      }
      if (actions.isModelSelectionMissing()) {
        actions.setStatus(
          state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先手动选择目标模型",
          "error"
        );
        (dom.modelPickerTrigger || dom.modelSelect).focus();
        return;
      }
      if (actions.isActiveCliMissing()) {
        actions.setStatus(`本机未检测到 ${actions.activeCliBin()} 命令，请先安装后点击重新检测`, "error");
        return;
      }
      if (!actions.hasDetectedAvailableTerminal()) {
        actions.setStatus(state.terminalsError || "未检测到可用本机终端，请点击刷新重试", "error");
        return;
      }
      const dir = dom.projectDirInput.value.trim();
      if (!dir) {
        actions.setStatus("请先输入项目目录", "error");
        dom.projectDirInput.focus();
        return;
      }
      const launchSnapshot = {
        tool: state.activeTool,
        label: actions.toolLabel(),
        model: dom.modelSelect.value || "",
        allowEmptyAuto: state.allowEmptyAutoModel,
        terminal: state.selectedTerminal,
        embedded: actions.isEmbeddedTerminalSelected(),
        crossPoolAuto: actions.isCrossPoolAutoEffective(),
        skipPermissions: state.skipPermissions,
        endpoint: actions.endpointBase(),
        payload: buildPayload()
      };
      state.launching = true;
      actions.updateActionButtons();
      if (launchSnapshot.embedded) {
        actions.setStatus("正在内置终端中启动 " + launchSnapshot.label + "…");
        try {
          const initialTermSize = window.modelcatTerminal?.estimateSize?.() || { cols: 120, rows: 36 };
          const useProxy = await actions.resolveLaunchProxyEnabled();
          let session;
          try {
            session = await state.api("/api/terminal/sessions", {
              tool: launchSnapshot.tool,
              cwd: dir,
              model_id: launchSnapshot.model || null,
              cross_pool_auto: launchSnapshot.crossPoolAuto,
              proxy_enabled: useProxy,
              skip_permissions: launchSnapshot.skipPermissions,
              cols: initialTermSize.cols,
              rows: initialTermSize.rows
            });
          } catch (proxyErr) {
            if (useProxy && isProxyUnavailableApiError(proxyErr)) {
              state.embeddedProxyStatus = {
                available: false,
                egress_reason: asApiError(proxyErr).egress_reason || "unavailable",
                note: errorMessage(proxyErr)
              };
              session = await state.api("/api/terminal/sessions", {
                tool: launchSnapshot.tool,
                cwd: dir,
                model_id: launchSnapshot.model || null,
                cross_pool_auto: launchSnapshot.crossPoolAuto,
                proxy_enabled: false,
                skip_permissions: launchSnapshot.skipPermissions,
                cols: initialTermSize.cols,
                rows: initialTermSize.rows
              });
              const directLabel = actions.isSshHost() ? "远端直连" : "本机直连";
              state.notify(`固定出口暂不可用，已使用${directLabel}打开终端`);
            } else {
              throw proxyErr;
            }
          }
          actions.rememberRecentDir(dir);
          actions.persistLauncherPrefs({
            tool: launchSnapshot.tool,
            model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ""),
            last_tool: launchSnapshot.tool
          });
          const msg = "已在内置终端中启动 " + launchSnapshot.label;
          actions.setStatus(msg, "ok");
          state.callbacks.openEmbeddedTerminal?.(session);
        } catch (error) {
          const err = asApiError(error);
          const rawErrMsg = errorMessage(error);
          const msg = "启动失败：" + rawErrMsg;
          actions.setStatus(msg, "error", { code: err.code, egress_reason: err.egress_reason });
          state.notify(msg);
        } finally {
          state.launching = false;
          actions.updateActionButtons();
        }
        return;
      }
      actions.setStatus("正在向 " + actions.terminalDisplayName(launchSnapshot.terminal) + " 发送 " + launchSnapshot.label + " 启动命令…");
      try {
        const result = await state.api(launchSnapshot.endpoint + "/launch", launchSnapshot.payload);
        actions.rememberRecentDir(dir);
        actions.persistLauncherPrefs({
          tool: launchSnapshot.tool,
          model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ""),
          last_tool: launchSnapshot.tool
        });
        const termName = actions.terminalDisplayName(result?.terminal || launchSnapshot.terminal) || "终端";
        const msg = "已向 " + termName + " 发送 " + launchSnapshot.label + " 启动命令";
        actions.setStatus(msg, "ok");
        state.notify(msg);
      } catch (error) {
        const msg = "启动失败：" + errorMessage(error);
        actions.setStatus(msg, "error");
        state.notify(msg);
      } finally {
        state.launching = false;
        actions.updateActionButtons();
      }
    }
    async function copyCliInstallCommand() {
      const cmd = actions.activeCliSpec().installCommand;
      if (!cmd || !dom.cliInstallBtn) return;
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(cmd);
          copied = true;
        } catch {
        }
      }
      if (!copied) {
        const ta = document.createElement("textarea");
        ta.value = cmd;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.top = "-9999px";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        try {
          ta.focus();
          ta.select();
          copied = Boolean(document.execCommand?.("copy"));
        } catch {
          copied = false;
        } finally {
          ta.remove();
        }
      }
      if (!copied) {
        actions.setStatus("复制失败，请手动执行：" + cmd, "error");
        return;
      }
      actions.setStatus("已复制安装命令：" + cmd, "ok");
      window.clearTimeout(state.cliInstallCopyTimer);
      dom.cliInstallBtn.dataset.copied = "true";
      dom.cliInstallBtn.replaceChildren(document.createTextNode("已复制"));
      window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, "check");
      state.cliInstallCopyTimer = window.setTimeout(() => {
        if (!dom.cliInstallBtn) return;
        delete dom.cliInstallBtn.dataset.copied;
        dom.cliInstallBtn.replaceChildren(document.createTextNode("复制安装命令"));
        window.modelcatVisuals?.setIcon?.(dom.cliInstallBtn, "copy");
      }, 2e3);
    }
    dom.cliInstallBtn?.addEventListener("click", () => void copyCliInstallCommand());
    dom.launchBtn.addEventListener("click", () => void launchTerminal());
    dom.copyBtn.addEventListener("click", () => void copyShellCommand());
    dom.inlineCopyBtn?.addEventListener("click", () => void copyShellCommand());
    dom.expandBtn?.addEventListener("click", () => setCmdExpanded(!state.cmdExpanded));
    actions.buildRemoteShellCommand = buildRemoteShellCommand;
    actions.invalidatePlan = invalidatePlan;
    actions.setCmdExpanded = setCmdExpanded;
    actions.renderActionHintAndCommandBar = renderActionHintAndCommandBar;
    actions.buildPayload = buildPayload;
    actions.currentPreviewKey = currentPreviewKey;
    actions.schedulePreview = schedulePreview;
    actions.refreshPreview = refreshPreview;
    actions.copyShellCommand = copyShellCommand;
    actions.launchTerminal = launchTerminal;
    actions.copyCliInstallCommand = copyCliInstallCommand;
  }

  // launcher/quick-launch.ts
  function registerQuickLaunch(ctx) {
    const { dom, state, actions } = ctx;
    function emitQuickLaunchChange() {
      if (state.quickLaunchListeners.size === 0) return;
      for (const listener of [...state.quickLaunchListeners]) {
        try {
          listener();
        } catch {
        }
      }
    }
    function clearQuickLaunchError() {
      state.quickLaunchError = "";
      state.quickLaunchErrorCode = "";
      state.quickLaunchErrorEgressReason = "";
    }
    function getQuickLaunchState() {
      const remote = actions.isRemoteTarget();
      const dir = dom.projectDirInput.value;
      const trimmedDir = dir.trim();
      const hasDir = Boolean(trimmedDir);
      const allAuthFailed = actions.isAllAuthFailed();
      const accountReady = actions.isAccountReady();
      const modelMissing = actions.isModelSelectionMissing();
      const cliMissing = !remote && actions.isActiveCliMissing();
      const spec = actions.activeCliSpec();
      const currentModelVal = dom.modelSelect.value;
      const isStale = Boolean(state.stalePaidFallback && !currentModelVal);
      const selectedItem = isStale ? null : state.pickerItemsByValue.get(currentModelVal) ?? null;
      const autoFallbackLabel = "自动（使用 " + actions.toolLabel() + " 默认模型）";
      let selectedModelDisplay = autoFallbackLabel;
      let selectedModelBadge = "";
      let selectedModelBadgeTone;
      let selectedModelIsAuto = true;
      if (isStale) {
        selectedModelDisplay = "原模型已离线，请重新选择";
        selectedModelIsAuto = true;
      } else if (selectedItem) {
        selectedModelDisplay = selectedItem.displayName;
        selectedModelBadge = selectedItem.sourceBadge;
        selectedModelBadgeTone = selectedItem.badgeTone;
        selectedModelIsAuto = Boolean(selectedItem.isAuto);
      } else if (currentModelVal) {
        selectedModelDisplay = currentModelVal;
        selectedModelIsAuto = false;
      }
      const modelMissingReason = state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先手动选择目标模型";
      let disabledReason = "";
      if (remote) {
        disabledReason = "内置终端仅在本机可用，请前往完整启动器复制命令";
      } else if (allAuthFailed) {
        disabledReason = "所有已启用模型来源均需重新授权";
      } else if (!state.hasUsableAccount) {
        disabledReason = "请先配置并启用至少一个 " + actions.toolLabel() + " 模型来源";
      } else if (modelMissing) {
        disabledReason = modelMissingReason;
      } else if (cliMissing) {
        disabledReason = "本机未检测到 " + actions.activeCliBin() + " 命令，请先安装后重试";
      } else if (!hasDir) {
        disabledReason = "请先输入或选择项目目录";
      } else if (!state.lastValidPlan) {
        disabledReason = state.previewError || "请等待启动目录校验通过";
      }
      const canLaunch = !remote && Boolean(state.api) && accountReady && !modelMissing && !cliMissing && hasDir && state.lastValidPlan && !state.launching;
      const clonedAutoItem = state.pickerAutoItem ? { ...state.pickerAutoItem } : null;
      const clonedGroups = state.pickerGroups.map((group) => ({
        label: group.label,
        items: group.items.map((item) => ({ ...item }))
      }));
      const activeErrorText = state.quickLaunchError || (!remote && hasDir ? state.previewError : "");
      return {
        activeTool: state.activeTool,
        toolLabel: actions.toolLabel(),
        projectDir: dir,
        recentDirs: readRecentDirs(5),
        canPickDir: actions.canPickProjectDir(),
        selectedModel: currentModelVal,
        selectedModelDisplay,
        selectedModelBadge,
        selectedModelBadgeTone,
        selectedModelIsAuto,
        selectedModelStale: isStale,
        pickerAutoItem: clonedAutoItem,
        pickerGroups: clonedGroups,
        skipPermissions: state.skipPermissions,
        skipPermissionsTitle: SKIP_PERMISSIONS_TITLE,
        cliMissing,
        cliMissingText: spec.missingText,
        cliInstallCommand: spec.installCommand || "",
        hasUsableAccount: state.hasUsableAccount,
        hasAnyToolAccount: state.hasAnyToolAccount,
        canLaunch,
        launching: state.launching,
        disabledReason,
        errorText: activeErrorText,
        errorCode: state.quickLaunchError ? state.quickLaunchErrorCode || void 0 : void 0,
        errorEgressReason: state.quickLaunchError ? state.quickLaunchErrorEgressReason || void 0 : void 0,
        isRemote: remote
      };
    }
    function prepareQuickLaunch() {
      clearQuickLaunchError();
      actions.updateActionButtons();
      if (!actions.isRemoteTarget()) {
        void actions.loadTerminals(state.terminalsLoaded, { silent: true });
        void actions.refreshEmbeddedProxyStatus();
      }
      if (actions.isRemoteTarget() || dom.projectDirInput.value.trim()) {
        const payloadKey = actions.currentPreviewKey();
        const alreadyValidSame = state.lastValidPlan && state.lastPreviewPayloadKey === payloadKey;
        const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
        if (!alreadyValidSame && !alreadyInFlightSame) {
          void actions.refreshPreview({ preserveValid: true });
        }
      }
      if (actions.isSshHost() && !dom.projectDirInput.value.trim()) {
        void actions.maybePrefillSshHomeDir();
      }
      void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
      emitQuickLaunchChange();
    }
    function setQuickLaunchTool(tool) {
      clearQuickLaunchError();
      state.userPickedTool = true;
      state.userInteractedTool = true;
      actions.setActiveTool(tool, { persist: true });
      emitQuickLaunchChange();
    }
    function setQuickLaunchProjectDir(dir, opts = {}) {
      clearQuickLaunchError();
      if (state.previewController) {
        state.previewController.abort();
        state.previewController = null;
      }
      const nextVal = String(dir ?? "");
      dom.projectDirInput.value = nextVal;
      const trimmed = nextVal.trim();
      if (opts.immediate && trimmed) {
        actions.rememberRecentDir(trimmed, true);
      } else {
        actions.persistProjectDirToBackend(trimmed, { recordRecent: false });
        actions.renderRecentDirs();
      }
      actions.invalidatePlan();
      if (opts.immediate) {
        void actions.refreshPreview();
      } else {
        actions.schedulePreview(200);
      }
      emitQuickLaunchChange();
    }
    async function pickQuickLaunchDirInner() {
      if (actions.isSshHost()) {
        if (!state.api) {
          state.quickLaunchError = "远端连接尚未就绪，请稍候重试";
          state.quickLaunchErrorCode = "";
          state.quickLaunchErrorEgressReason = "";
          emitQuickLaunchChange();
          return null;
        }
        dom.chooseDirBtn.disabled = true;
        try {
          const selected = await actions.openRemoteDirPicker(dom.projectDirInput.value.trim() || void 0);
          if (selected) {
            clearQuickLaunchError();
            dom.projectDirInput.value = selected;
            writeStorage(STORAGE_DIR_KEY, selected);
            actions.rememberRecentDir(selected);
            actions.setStatus("");
            actions.invalidatePlan();
            emitQuickLaunchChange();
            await actions.refreshPreview();
            return selected;
          }
          return null;
        } catch (error) {
          state.quickLaunchError = errorMessage(error);
          state.quickLaunchErrorCode = "";
          state.quickLaunchErrorEgressReason = "";
          emitQuickLaunchChange();
          return null;
        } finally {
          dom.chooseDirBtn.disabled = false;
        }
      }
      const nav = window.modelcatNavigation;
      if (typeof nav?.chooseProjectDir !== "function" || !nav?.canPickProjectDir?.()) {
        state.quickLaunchError = "仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径";
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return null;
      }
      dom.chooseDirBtn.disabled = true;
      try {
        const selected = await nav.chooseProjectDir(dom.projectDirInput.value.trim() || void 0);
        if (selected) {
          clearQuickLaunchError();
          dom.projectDirInput.value = selected;
          writeStorage(STORAGE_DIR_KEY, selected);
          actions.rememberRecentDir(selected);
          actions.setStatus("");
          actions.invalidatePlan();
          emitQuickLaunchChange();
          await actions.refreshPreview();
          return selected;
        }
        return null;
      } catch (error) {
        state.quickLaunchError = errorMessage(error);
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return null;
      } finally {
        dom.chooseDirBtn.disabled = false;
      }
    }
    async function pickQuickLaunchDir() {
      if (state.quickLaunchDirPickInFlight) return null;
      state.quickLaunchDirPickInFlight = true;
      try {
        return await pickQuickLaunchDirInner();
      } finally {
        state.quickLaunchDirPickInFlight = false;
      }
    }
    function setQuickLaunchModel(value) {
      clearQuickLaunchError();
      dom.modelSelect.value = value;
      actions.handleModelSelectionChanged();
      emitQuickLaunchChange();
    }
    function setQuickLaunchSkipPermissions(checked) {
      clearQuickLaunchError();
      actions.setSkipPermissions(Boolean(checked));
    }
    async function launchEmbeddedFromQuickLaunch(opts = {}) {
      if (!state.api || state.launching) {
        return { ok: false, error: state.launching ? "正在启动中，请稍候" : "本地服务尚未就绪" };
      }
      if (actions.isRemoteTarget()) {
        const msg = "内置终端仅在本机可用，请前往完整启动器复制命令";
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return { ok: false, error: msg };
      }
      if (!actions.isAccountReady()) {
        const msg = actions.isAllAuthFailed() ? "所有已启用模型来源均需重新授权" : "请先配置并启用至少一个 " + actions.toolLabel() + " 模型来源";
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return { ok: false, error: msg };
      }
      if (actions.isModelSelectionMissing()) {
        const msg = state.stalePaidFallback ? "原模型已离线，请重新选择" : "请先手动选择目标模型";
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return { ok: false, error: msg };
      }
      if (actions.isActiveCliMissing()) {
        const msg = `本机未检测到 ${actions.activeCliBin()} 命令，请先安装后重试`;
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return { ok: false, error: msg };
      }
      const dir = dom.projectDirInput.value.trim();
      if (!dir) {
        const msg = "请先输入项目目录";
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = "";
        state.quickLaunchErrorEgressReason = "";
        emitQuickLaunchChange();
        return { ok: false, error: msg };
      }
      const targetSlot = typeof opts.targetSlotIndex === "number" ? opts.targetSlotIndex : void 0;
      const launchSnapshot = {
        tool: state.activeTool,
        label: actions.toolLabel(),
        model: dom.modelSelect.value || "",
        allowEmptyAuto: state.allowEmptyAutoModel,
        crossPoolAuto: actions.isCrossPoolAutoEffective(),
        skipPermissions: state.skipPermissions
      };
      clearQuickLaunchError();
      state.launching = true;
      actions.updateActionButtons();
      try {
        const initialTermSize = window.modelcatTerminal?.estimateSize?.(targetSlot) || { cols: 120, rows: 36 };
        const useProxy = await actions.resolveLaunchProxyEnabled();
        let session;
        try {
          session = await state.api("/api/terminal/sessions", {
            tool: launchSnapshot.tool,
            cwd: dir,
            model_id: launchSnapshot.model || null,
            cross_pool_auto: launchSnapshot.crossPoolAuto,
            proxy_enabled: useProxy,
            skip_permissions: launchSnapshot.skipPermissions,
            cols: initialTermSize.cols,
            rows: initialTermSize.rows
          });
        } catch (proxyErr) {
          if (useProxy && isProxyUnavailableApiError(proxyErr)) {
            state.embeddedProxyStatus = {
              available: false,
              egress_reason: asApiError(proxyErr).egress_reason || "unavailable",
              note: errorMessage(proxyErr)
            };
            session = await state.api("/api/terminal/sessions", {
              tool: launchSnapshot.tool,
              cwd: dir,
              model_id: launchSnapshot.model || null,
              cross_pool_auto: launchSnapshot.crossPoolAuto,
              proxy_enabled: false,
              skip_permissions: launchSnapshot.skipPermissions,
              cols: initialTermSize.cols,
              rows: initialTermSize.rows
            });
            const directLabel = actions.isSshHost() ? "远端直连" : "本机直连";
            state.notify(`固定出口暂不可用，已使用${directLabel}打开终端`);
          } else {
            throw proxyErr;
          }
        }
        actions.rememberRecentDir(dir);
        actions.persistLauncherPrefs({
          tool: launchSnapshot.tool,
          model: launchSnapshot.model || (launchSnapshot.allowEmptyAuto ? AUTO_MODEL_SENTINEL : ""),
          last_tool: launchSnapshot.tool
        });
        window.modelcatTerminal?.attachSession?.(session, targetSlot);
        return { ok: true, session };
      } catch (error) {
        const err = asApiError(error);
        const rawErrMsg = errorMessage(error);
        const msg = "启动失败：" + rawErrMsg;
        state.quickLaunchError = msg;
        state.quickLaunchErrorCode = err.code || "";
        state.quickLaunchErrorEgressReason = err.egress_reason || "";
        emitQuickLaunchChange();
        return {
          ok: false,
          error: msg,
          code: err.code,
          egress_reason: err.egress_reason
        };
      } finally {
        state.launching = false;
        actions.updateActionButtons();
      }
    }
    function subscribeQuickLaunch(listener) {
      state.quickLaunchListeners.add(listener);
      return () => {
        state.quickLaunchListeners.delete(listener);
      };
    }
    actions.emitQuickLaunchChange = emitQuickLaunchChange;
    actions.clearQuickLaunchError = clearQuickLaunchError;
    actions.getQuickLaunchState = getQuickLaunchState;
    actions.prepareQuickLaunch = prepareQuickLaunch;
    actions.setQuickLaunchTool = setQuickLaunchTool;
    actions.setQuickLaunchProjectDir = setQuickLaunchProjectDir;
    actions.pickQuickLaunchDir = pickQuickLaunchDir;
    actions.setQuickLaunchModel = setQuickLaunchModel;
    actions.setQuickLaunchSkipPermissions = setQuickLaunchSkipPermissions;
    actions.launchEmbeddedFromQuickLaunch = launchEmbeddedFromQuickLaunch;
    actions.subscribeQuickLaunch = subscribeQuickLaunch;
  }

  // launcher/index.ts
  function initLauncher() {
    const byId = (id) => document.getElementById(id);
    const section = byId("agy-launcher");
    if (!section) return;
    const rawToolSwitcher = byId("launcher-tool-switcher");
    const remoteNotice = byId("launcher-remote-notice");
    const rawProjectDirInput = byId("launcher-project-dir");
    const rawChooseDirBtn = byId("launcher-choose-dir");
    const rawRecentDirsBox = byId("launcher-recent-dirs");
    const rawModelSelect = byId("launcher-model");
    const modelField = byId("launcher-model-field");
    const modelLabel = byId("launcher-model-label") || modelField?.querySelector('label[for="launcher-model"], label[for="launcher-model-trigger"]') || null;
    const modelPickerWrap = byId("launcher-model-picker");
    const modelPickerTrigger = byId("launcher-model-trigger");
    const modelPickerTriggerName = byId("launcher-model-trigger-name");
    const modelPickerTriggerSource = byId("launcher-model-trigger-source");
    const modelPickerPanel = byId("launcher-model-panel");
    const modelPickerSearch = byId("launcher-model-search");
    const modelPickerResults = byId("launcher-model-results");
    const rawModelHint = byId("launcher-model-hint");
    const rawEmptyCta = byId("launcher-empty-cta");
    const rawEmptyText = byId("launcher-empty-text");
    const rawEmptyBtn = byId("launcher-empty-btn");
    const emptyCatBtn = byId("launcher-empty-cat-btn");
    const cliMissingBox = byId("launcher-cli-missing");
    const cliMissingText = byId("launcher-cli-missing-text");
    const cliInstallBtn = byId("launcher-cli-install-btn");
    const cliRecheckBtn = byId("launcher-cli-recheck-btn");
    const cliConnectBtn = byId("launcher-cli-connect-btn");
    const terminalField = byId("launcher-terminal-field");
    const terminalSelect = byId("launcher-terminal-select");
    const rawRefreshTerminalsBtn = byId("launcher-refresh-terminals");
    const skipPermissionsBox = byId("launcher-skip-permissions-box");
    const skipPermissionsToggle = byId("launcher-skip-permissions");
    const actionHintEl = byId("launcher-action-hint");
    const readinessErrorEl = byId("launcher-readiness-error");
    const cmdStrip = byId("launcher-cmd-strip");
    const cmdBar = byId("launcher-cmd-bar");
    const rawPreviewCode = byId("launcher-preview-code");
    const inlineCopyBtn = byId("launcher-inline-copy");
    const expandBtn = byId("launcher-cmd-expand");
    const rawLaunchBtn = byId("launcher-launch-btn");
    const rawCopyBtn = byId("launcher-copy-btn");
    const rawStatusEl = byId("launcher-status");
    if (!rawToolSwitcher || !rawProjectDirInput || !rawChooseDirBtn || !rawRecentDirsBox || !rawModelSelect || !rawModelHint || !rawEmptyCta || !rawEmptyText || !rawEmptyBtn || !rawRefreshTerminalsBtn || !rawPreviewCode || !rawLaunchBtn || !rawCopyBtn || !rawStatusEl) {
      return;
    }
    const dom = {
      section,
      toolSwitcher: rawToolSwitcher,
      remoteNotice,
      projectDirInput: rawProjectDirInput,
      chooseDirBtn: rawChooseDirBtn,
      recentDirsBox: rawRecentDirsBox,
      modelSelect: rawModelSelect,
      modelField,
      modelLabel,
      modelPickerWrap,
      modelPickerTrigger,
      modelPickerTriggerName,
      modelPickerTriggerSource,
      modelPickerPanel,
      modelPickerSearch,
      modelPickerResults,
      modelHint: rawModelHint,
      emptyCta: rawEmptyCta,
      emptyText: rawEmptyText,
      emptyBtn: rawEmptyBtn,
      emptyCatBtn,
      cliMissingBox,
      cliMissingText,
      cliInstallBtn,
      cliRecheckBtn,
      cliConnectBtn,
      terminalField,
      terminalSelect,
      refreshTerminalsBtn: rawRefreshTerminalsBtn,
      skipPermissionsBox,
      skipPermissionsToggle,
      actionHintEl,
      readinessErrorEl,
      cmdStrip,
      cmdBar,
      previewCode: rawPreviewCode,
      inlineCopyBtn,
      expandBtn,
      launchBtn: rawLaunchBtn,
      copyBtn: rawCopyBtn,
      statusEl: rawStatusEl,
      remoteDirDialog: byId("remote-dir-picker"),
      remoteDirCloseBtn: byId("remote-dir-close"),
      remoteDirUpBtn: byId("remote-dir-up"),
      remoteDirCurrentEl: byId("remote-dir-current"),
      remoteDirHomeChip: byId("remote-dir-home-chip"),
      remoteDirVolumesChip: byId("remote-dir-volumes-chip"),
      remoteDirFilterInput: byId("remote-dir-filter"),
      remoteDirErrorEl: byId("remote-dir-error"),
      remoteDirListEl: byId("remote-dir-list"),
      remoteDirCountEl: byId("remote-dir-count"),
      remoteDirCancelBtn: byId("remote-dir-cancel"),
      remoteDirConfirmBtn: byId("remote-dir-confirm")
    };
    const storedTool = normalizeToolId(readStorage(STORAGE_TOOL_KEY));
    const rememberedModels = {};
    for (const t of VALID_TOOLS) {
      const localSaved = readStorage(STORAGE_MODEL_PREFIX + t);
      if (localSaved) rememberedModels[t] = localSaved;
    }
    const state = {
      api: null,
      notify: () => {
      },
      callbacks: {},
      latestSnapshot: null,
      hostTargetMode: "",
      isSshHostParam: new URLSearchParams(location.search).get("ssh") === "1",
      activeTool: storedTool || "agy",
      userPickedTool: Boolean(storedTool),
      userInteractedTool: false,
      userPickedModelTools: /* @__PURE__ */ new Set(),
      rememberedModels,
      terminalDefaultProxy: readTerminalDefaultProxyPref(),
      skipPermissions: readStorage(STORAGE_SKIP_PERMISSIONS_KEY) === "1",
      smartDefaultApplied: false,
      terminals: [EMBEDDED_TERMINAL_ENTRY],
      selectedTerminal: EMBEDDED_TERMINAL_ID,
      terminalsLoaded: false,
      terminalsError: "",
      loadingTerminals: false,
      launcherPrewarmed: false,
      cliTools: {},
      cliInstallCopyTimer: 0,
      embeddedProxyStatus: null,
      embeddedProxyInFlight: null,
      lastRecentDirsSignature: "",
      lastLaunchBtnText: "",
      modelSignature: "",
      previewTimer: 0,
      previewController: null,
      previewLoading: false,
      previewError: "",
      lastValidPlan: false,
      lastPreviewPayloadKey: "",
      inFlightPreviewPayloadKey: "",
      hasUsableAccount: false,
      hasAnyToolAccount: false,
      allowEmptyAutoModel: true,
      stalePaidFallback: false,
      latestAccountStats: createEmptyAccountStats(),
      latestPooledItems: [],
      pickerAutoItem: null,
      pickerGroups: [],
      pickerItemsByValue: /* @__PURE__ */ new Map(),
      modelPickerActiveIndex: -1,
      cmdExpanded: false,
      launching: false,
      copying: false,
      statusTimer: 0,
      copyTimer: 0,
      persistDirTimer: void 0,
      quickLaunchError: "",
      quickLaunchErrorCode: "",
      quickLaunchErrorEgressReason: "",
      quickLaunchListeners: /* @__PURE__ */ new Set(),
      quickLaunchDirPickInFlight: false,
      remotePickerResolve: null,
      remotePickerAbort: null,
      remotePickerCurrentDir: "",
      remotePickerParentDir: null,
      remotePickerEntries: [],
      remotePickerLoading: false,
      remoteHomeDir: "",
      remoteVolumesProbed: false,
      remoteVolumesAvailable: false,
      sshHomePrefillAttempted: false
    };
    const actions = {};
    const ctx = { dom, state, actions };
    function isSshHost() {
      return state.isSshHostParam || state.hostTargetMode === "ssh_host";
    }
    function isRemoteTarget() {
      if (isSshHost()) return false;
      if (state.hostTargetMode === "remote_vps" || state.hostTargetMode === "legacy_vm") return true;
      if (state.latestSnapshot?.vm_workspace === true) return true;
      const host = location.hostname;
      if (host && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) return true;
      return false;
    }
    function canPickProjectDir() {
      if (isSshHost()) return true;
      return !isRemoteTarget() && Boolean(window.modelcatNavigation?.canPickProjectDir?.());
    }
    function toolLabel(tool = state.activeTool) {
      if (tool === "codex") return "Codex";
      if (tool === "claude") return "Claude Code";
      return "Antigravity";
    }
    function endpointBase(tool = state.activeTool) {
      if (tool === "codex") return "/api/launcher/codex";
      if (tool === "claude") return "/api/launcher/claude";
      return "/api/launcher/agy";
    }
    function openModelConfig(forAdd = false) {
      if (forAdd) {
        state.callbacks.openPool?.("all", "picker");
        return;
      }
      let filter = "all";
      if (state.activeTool === "codex") {
        const oauthOnly = state.latestAccountStats.enabled > 0 ? state.latestAccountStats.oauthCount > 0 && state.latestAccountStats.apiCount === 0 && state.latestAccountStats.catCount === 0 : state.latestAccountStats.oauthTotalCount > 0 && state.latestAccountStats.apiTotalCount === 0 && state.latestAccountStats.catTotalCount === 0;
        filter = oauthOnly ? "subscription" : "all";
      } else if (state.activeTool === "agy") {
        const directOnly = state.latestAccountStats.enabled > 0 ? state.latestAccountStats.hasDirect && state.latestAccountStats.catCount === 0 : state.latestAccountStats.hasDirect && state.latestAccountStats.catTotalCount === 0;
        filter = directOnly ? "subscription" : "all";
      }
      state.callbacks.openPool?.(filter, null);
    }
    function maybePrewarmLauncher() {
      if (state.launcherPrewarmed || !state.api || !state.latestSnapshot) return;
      state.launcherPrewarmed = true;
      if (!isRemoteTarget()) {
        if (!state.terminalsLoaded && !state.loadingTerminals) {
          void actions.loadTerminals(false, { silent: true });
        }
        void actions.refreshEmbeddedProxyStatus();
      }
      if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
        if (!state.lastValidPlan && !state.previewLoading) {
          void actions.refreshPreview({ preserveValid: true });
        }
      }
    }
    function setActiveTool(tool, opts = {}) {
      const next = normalizeToolId(tool) || "agy";
      if (opts.persist !== false) {
        actions.persistLauncherPrefs({ last_tool: next });
      }
      if (next === state.activeTool) return;
      actions.closeModelPicker(false);
      state.activeTool = next;
      for (const btn of dom.toolSwitcher.querySelectorAll("button[data-tool]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.tool === state.activeTool));
      }
      actions.invalidatePlan();
      actions.syncModelsForTool(true);
      if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
        void actions.refreshPreview();
      }
    }
    function sync(snapshot) {
      const wasRemote = isRemoteTarget();
      const nextSnapshot = snapshot;
      state.latestSnapshot = nextSnapshot;
      if (nextSnapshot && Object.prototype.hasOwnProperty.call(nextSnapshot, "non_chat_filters")) {
        setActiveNonChatFilters(nextSnapshot.non_chat_filters);
      }
      if (!state.smartDefaultApplied && !state.userPickedTool && nextSnapshot) {
        const strictlyHealthyTool = VALID_TOOLS.find((tool) => computeToolStats(nextSnapshot, tool).healthy > 0);
        const readyTool = strictlyHealthyTool || VALID_TOOLS.find((tool) => {
          const st = computeToolStats(nextSnapshot, tool);
          return st.enabled > 0 && !(st.healthy === 0 && st.cooling === 0 && st.authFailed > 0);
        });
        if (readyTool) {
          state.smartDefaultApplied = true;
          if (readyTool !== state.activeTool) {
            setActiveTool(readyTool, { persist: false });
            maybePrewarmLauncher();
            return;
          }
        }
      }
      actions.syncModelsForTool(false);
      if (wasRemote !== isRemoteTarget()) {
        void actions.refreshPreview({ preserveValid: true });
      }
      maybePrewarmLauncher();
    }
    actions.isSshHost = isSshHost;
    actions.isRemoteTarget = isRemoteTarget;
    actions.canPickProjectDir = canPickProjectDir;
    actions.toolLabel = toolLabel;
    actions.endpointBase = endpointBase;
    actions.openModelConfig = openModelConfig;
    actions.maybePrewarmLauncher = maybePrewarmLauncher;
    actions.sync = sync;
    actions.setActiveTool = setActiveTool;
    registerQuickLaunch(ctx);
    registerModels(ctx);
    registerRemoteDir(ctx);
    registerTerminals(ctx);
    registerPicker(ctx);
    registerLaunch(ctx);
    for (const btn of dom.toolSwitcher.querySelectorAll("button[data-tool]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.tool === state.activeTool));
      btn.addEventListener("click", () => {
        state.userPickedTool = true;
        state.userInteractedTool = true;
        setActiveTool(btn.dataset.tool, { persist: true });
      });
    }
    dom.emptyBtn.addEventListener("click", () => {
      openModelConfig(!state.hasAnyToolAccount);
    });
    dom.emptyCatBtn?.addEventListener("click", () => {
      state.callbacks.openCatKeySettings?.();
    });
    dom.chooseDirBtn.addEventListener("click", async () => {
      if (isSshHost()) {
        if (!state.api) {
          actions.setStatus("远端连接尚未就绪，请稍候重试", "error");
          return;
        }
        dom.chooseDirBtn.disabled = true;
        try {
          const selected = await actions.openRemoteDirPicker(dom.projectDirInput.value.trim() || void 0);
          if (selected) {
            dom.projectDirInput.value = selected;
            writeStorage(STORAGE_DIR_KEY, selected);
            actions.rememberRecentDir(selected);
            actions.setStatus("");
            actions.invalidatePlan();
            actions.emitQuickLaunchChange();
            await actions.refreshPreview();
          }
        } catch (error) {
          actions.setStatus(errorMessage(error), "error");
        } finally {
          dom.chooseDirBtn.disabled = false;
        }
        return;
      }
      const nav = window.modelcatNavigation;
      if (typeof nav?.chooseProjectDir !== "function" || !nav?.canPickProjectDir?.()) {
        actions.setStatus("仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径", "error");
        dom.projectDirInput.focus();
        return;
      }
      dom.chooseDirBtn.disabled = true;
      try {
        const selected = await nav.chooseProjectDir(dom.projectDirInput.value.trim() || void 0);
        if (selected) {
          dom.projectDirInput.value = selected;
          writeStorage(STORAGE_DIR_KEY, selected);
          actions.rememberRecentDir(selected);
          actions.setStatus("");
          actions.invalidatePlan();
          actions.emitQuickLaunchChange();
          await actions.refreshPreview();
        }
      } catch (error) {
        actions.setStatus(errorMessage(error), "error");
      } finally {
        dom.chooseDirBtn.disabled = false;
      }
    });
    dom.projectDirInput.addEventListener("input", () => {
      if (state.previewController) {
        state.previewController.abort();
        state.previewController = null;
      }
      actions.persistProjectDirToBackend(dom.projectDirInput.value.trim(), { recordRecent: false });
      actions.renderRecentDirs();
      actions.invalidatePlan();
      actions.schedulePreview(240);
    });
    dom.projectDirInput.addEventListener("blur", () => {
      const clean = normalizeDirForStorage(dom.projectDirInput.value);
      actions.persistProjectDirToBackend(clean, { recordRecent: false });
    });
    dom.projectDirInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        void actions.refreshPreview({ rememberOnSuccess: true });
      }
    });
    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) dom.projectDirInput.value = savedDir;
    actions.renderRecentDirs();
    actions.renderTerminalPills();
    actions.syncModelPickerTrigger();
    actions.updateActionButtons();
    window.modelcatLauncher = {
      configure(call, toast, opts = {}) {
        state.api = call;
        if (typeof toast === "function") state.notify = toast;
        state.callbacks = opts || {};
        actions.updateActionButtons();
        maybePrewarmLauncher();
      },
      setHostMode(mode) {
        const next = String(mode || "");
        if (next === state.hostTargetMode) return;
        state.hostTargetMode = next;
        if (isSshHost()) {
          state.selectedTerminal = EMBEDDED_TERMINAL_ID;
        }
        actions.invalidatePlan();
        actions.renderTerminalPills();
        actions.updateActionButtons();
        if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
          void actions.refreshPreview();
        }
      },
      sync,
      refresh() {
        if (state.latestSnapshot) sync(state.latestSnapshot);
        actions.updateActionButtons();
        if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
          const payloadKey = actions.currentPreviewKey();
          const alreadyValidSame = state.lastValidPlan && state.lastPreviewPayloadKey === payloadKey;
          const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
          if (!alreadyValidSame && !alreadyInFlightSame) {
            void actions.refreshPreview({ preserveValid: true });
          }
        }
      },
      onShow() {
        actions.updateActionButtons();
        if (!isRemoteTarget()) {
          void actions.loadTerminals(state.terminalsLoaded, { silent: true });
          void actions.refreshEmbeddedProxyStatus();
        }
        if (isRemoteTarget() || dom.projectDirInput.value.trim()) {
          const payloadKey = actions.currentPreviewKey();
          const alreadyInFlightSame = state.previewLoading && state.inFlightPreviewPayloadKey === payloadKey;
          if (!alreadyInFlightSame) {
            void actions.refreshPreview({ preserveValid: true });
          }
        }
        void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
      },
      onHide() {
        actions.closeModelPicker(false);
      },
      getQuickLaunchState: actions.getQuickLaunchState,
      prepareQuickLaunch: actions.prepareQuickLaunch,
      setQuickLaunchTool: actions.setQuickLaunchTool,
      setQuickLaunchProjectDir: actions.setQuickLaunchProjectDir,
      pickQuickLaunchDir: actions.pickQuickLaunchDir,
      setQuickLaunchModel: actions.setQuickLaunchModel,
      setQuickLaunchSkipPermissions: actions.setQuickLaunchSkipPermissions,
      setTerminalDefaultProxy: actions.setTerminalDefaultProxy,
      launchEmbeddedFromQuickLaunch: actions.launchEmbeddedFromQuickLaunch,
      subscribeQuickLaunch: actions.subscribeQuickLaunch
    };
  }

  // launcher.ts
  initLauncher();
})();
