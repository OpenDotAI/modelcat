// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // workspace/dom.ts
  function $(selector) {
    return document.querySelector(selector);
  }
  var noticeTimers = /* @__PURE__ */ new WeakMap();
  function notify(message, target = $("#notice")) {
    if (!target) return;
    const prevTimer = noticeTimers.get(target);
    if (prevTimer !== void 0) clearTimeout(prevTimer);
    target.textContent = message;
    noticeTimers.set(
      target,
      window.setTimeout(() => {
        if (target.textContent === message) target.textContent = "";
      }, 7e3)
    );
  }
  function formatFriendlyApiError(raw) {
    const text = String(raw || "").trim();
    if (!text) return text;
    if (/no online channel with available capacity/i.test(text)) {
      return "当前暂无卖家在线提供该模型，请稍后再试或切换其他来源";
    }
    return text;
  }
  function healthText(value, up, down) {
    return value == null ? "未知" : value ? up : down;
  }
  function countRecentRequests(records, nowSec = Math.floor(Date.now() / 1e3)) {
    if (!Array.isArray(records) || !records.length) return 0;
    const cutoff = nowSec - 120;
    let count = 0;
    for (const record of records) {
      if (record && typeof record.at === "number" && record.at >= cutoff) count++;
    }
    return count;
  }
  function countBridgedModels(snapshot) {
    let total = 0;
    for (const conn of snapshot?.connections || []) {
      if (conn?.enabled !== false && conn?.private_bridge_enabled && conn?.private_bridge_eligible !== false) {
        total += Array.isArray(conn.models) ? conn.models.length : 0;
      }
    }
    return total;
  }
  var copyButtonTimers = /* @__PURE__ */ new WeakMap();
  async function copyButtonText(button, text) {
    if (!button || !text) return;
    let copied = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        copied = true;
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand("copy");
        ta.remove();
      } catch {
        copied = false;
      }
    }
    if (!copied) {
      notify("复制失败，请手动复制");
      return;
    }
    const prevTimer = copyButtonTimers.get(button);
    if (prevTimer !== void 0) clearTimeout(prevTimer);
    const prevTitle = button.dataset.origTitle ?? button.title ?? "复制";
    button.dataset.origTitle = prevTitle;
    window.modelcatVisuals?.setIcon(button, "check");
    button.dataset.copied = "true";
    button.title = "已复制";
    copyButtonTimers.set(
      button,
      window.setTimeout(() => {
        window.modelcatVisuals?.setIcon(button, "copy");
        delete button.dataset.copied;
        button.title = prevTitle;
      }, 1600)
    );
  }
  function getErrorMessage(error) {
    if (error instanceof Error) return error.message;
    if (typeof error === "object" && error !== null && "message" in error) {
      return String(error.message ?? "");
    }
    return String(error ?? "");
  }

  // workspace/state.ts
  var pageParams = new URLSearchParams(location.search);
  var inDesktop = pageParams.get("desktop") === "1";
  var embedded = inDesktop && pageParams.get("embedded") === "1" && parent !== window;
  var isSshHost = pageParams.get("ssh") === "1";
  var workspaceState = {
    token: sessionStorage.getItem("node-token") || "",
    config: null,
    reportedReady: false,
    workspaceRouteHidden: false,
    hostWindowHidden: false,
    hostWindowBlurred: false,
    workspaceHidden: false,
    workspaceBlurred: false,
    currentPage: void 0,
    requestsView: "log",
    runtimeHealth: {},
    nodeSnapshot: null,
    statsCache: /* @__PURE__ */ new Map(),
    statsPending: null,
    statsKey: null,
    statsOwner: void 0,
    activeRequests: null,
    recentRequestCount: 0,
    subscriberActive: false,
    activityPending: false,
    settingsDirty: false,
    settingsSaving: false,
    configEditBase: null,
    configEditSaving: false,
    lastOverviewCatSyncAt: 0,
    catRelaySettingsState: null,
    catRelaySettingsDirty: false,
    catRelaySettingsBusy: false,
    catRelayLoadSeq: 0,
    catRelayLoading: false,
    catRelayLoaded: false,
    catRelayConfigFingerprint: "",
    catEgressRegionsState: null,
    catEgressRegionsSeq: 0,
    catEgressRegionsAt: 0,
    catEgressProfile: null,
    catEgressProfileSeq: 0,
    catEgressProfileInFlight: false,
    catEgressProfileAt: 0,
    catEgressLastCheckText: "",
    catEgressLastCheckParts: [],
    catEgressLastCheckTone: "",
    catEgressCheckSeq: 0,
    catEgressChecking: false,
    catEgressLastCheckAt: 0,
    catEgressLastCheckRegion: "",
    catEgressLastCheckFingerprint: "",
    catEgressPollTimer: 0,
    catEgressPollInFlight: false,
    catEgressPrewarmToken: "",
    catEgressPrewarmSeq: 0,
    catEgressPrewarmInFlight: false,
    catEgressProxyStatus: null,
    catEgressProxySeq: 0,
    catEgressProxyInFlight: false,
    catEgressProxyAt: 0,
    catEgressProxyWarmupTimer: 0,
    catEgressProxyWarmupAttempts: 0,
    catAccountSummary: null,
    lastGoodCatSummary: null,
    catSummaryStaleSyncedAt: 0,
    catSummaryStaleReason: "",
    catLocalBridgeState: null,
    catAccountSummarySeq: 0,
    catAccountSummaryBusy: false,
    catPrivateBridgeBusy: false,
    catNodeBindingBusy: false,
    catNodeBindingMode: "",
    catNodeBindingCandidate: null,
    catNodeUnbindArmed: false,
    catNodeUnbindTimer: 0,
    softwareUpdateReport: null,
    softwareUpdateChecking: false,
    softwareUpdateApplying: false,
    softwareUpdateConfirming: false,
    softwareUpdateAppliedVersion: null,
    softwarePassiveUpdateChecked: false,
    activityPollTimer: 0,
    trafficPollTimer: 0
  };
  var gatewayNames = {
    unbound: "未开启",
    connecting: "连接中",
    reconnecting: "连接中",
    online: "已连接",
    drained: "未开启"
  };
  function isSshTarget() {
    return isSshHost || workspaceState.runtimeHealth?.target_mode === "ssh_host";
  }
  function isRemoteTarget() {
    if (isSshTarget()) return false;
    if (workspaceState.runtimeHealth?.target_mode === "remote_vps" || workspaceState.runtimeHealth?.target_mode === "legacy_vm") {
      return true;
    }
    if (workspaceState.nodeSnapshot?.vm_workspace === true) return true;
    const host = location.hostname;
    if (host && !["127.0.0.1", "localhost", "::1", "[::1]"].includes(host)) return true;
    return false;
  }

  // workspace/api.ts
  var unauthorizedHandler = null;
  function setUnauthorizedHandler(handler) {
    unauthorizedHandler = handler;
  }
  async function apiRequest(method, path, body, signal, readResponse) {
    const hasBody = body !== void 0 && body !== null && method !== "GET" && method !== "HEAD";
    const isBinaryBody = hasBody && (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body));
    const contentType = isBinaryBody ? body instanceof Blob && body.type ? body.type : "application/octet-stream" : "application/json";
    const url = window.modelcatApiUrl ? window.modelcatApiUrl(path) : path;
    const response = await fetch(url, {
      signal,
      method,
      headers: {
        Authorization: "Bearer " + workspaceState.token,
        ...hasBody ? { "Content-Type": contentType } : {}
      },
      body: hasBody ? isBinaryBody ? body : JSON.stringify(body) : void 0
    });
    if (response.status === 401 && path === "/api/status") {
      unauthorizedHandler?.();
      throw Error(isRemoteTarget() ? "节点管理密钥无效" : "本地管理密钥无效");
    }
    const requestId = response.headers.get("x-modelcat-request-id");
    if (requestId && path === "/api/inference/test") {
      window.modelcatConnections?.selectRequest(requestId);
    }
    if (response.ok && readResponse) {
      return readResponse(response);
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch {
    }
    if (!response.ok) {
      const errField = payload.error;
      const errObj = typeof errField === "object" && errField !== null ? errField : null;
      const rawMessage = errObj?.message || (typeof errField === "string" ? errField : "") || "请求失败（HTTP " + response.status + "）";
      const apiError = Object.assign(Error(formatFriendlyApiError(rawMessage)), {
        code: String(payload.code || errObj?.code || ""),
        egress_reason: String(payload.egress_reason || errObj?.egress_reason || ""),
        status: response.status
      });
      throw apiError;
    }
    return payload;
  }
  function apiImpl(path, body, signal, readResponse) {
    return apiRequest(body ? "POST" : "GET", path, body, signal, readResponse);
  }
  var api = Object.assign(apiImpl, {
    put(path, body, signal) {
      return apiRequest("PUT", path, body, signal);
    },
    delete(path, signal) {
      return apiRequest("DELETE", path, void 0, signal);
    }
  });

  // workspace/egress-format.ts
  var REGION_LABEL_MAP = {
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
  var REGION_COUNTRY_NAMES = {
    kr: "韩国",
    sg: "新加坡",
    my: "马来西亚",
    us: "美国",
    jp: "日本",
    hk: "香港",
    tw: "台湾",
    eu: "欧洲",
    de: "德国",
    uk: "英国",
    gb: "英国",
    nl: "荷兰",
    fr: "法国",
    ca: "加拿大",
    au: "澳大利亚"
  };
  var REGION_CITY_NAMES = {
    tokyo: "东京",
    tyo: "东京",
    osaka: "大阪",
    osa: "大阪",
    seoul: "首尔",
    icn: "首尔",
    sel: "首尔",
    singapore: "新加坡",
    sin: "新加坡",
    hongkong: "香港",
    hkg: "香港",
    taipei: "台北",
    tpe: "台北",
    west: "美西",
    east: "美东",
    central: "美中",
    losangeles: "洛杉矶",
    lax: "洛杉矶",
    sanjose: "圣何塞",
    siliconvalley: "圣何塞",
    sjc: "圣何塞",
    seattle: "西雅图",
    sea: "西雅图",
    newyork: "纽约",
    nyc: "纽约",
    ashburn: "阿什本",
    iad: "阿什本",
    dallas: "达拉斯",
    dfw: "达拉斯",
    chicago: "芝加哥",
    ord: "芝加哥",
    frankfurt: "法兰克福",
    fra: "法兰克福",
    london: "伦敦",
    lon: "伦敦",
    lhr: "伦敦",
    amsterdam: "阿姆斯特丹",
    ams: "阿姆斯特丹",
    paris: "巴黎",
    par: "巴黎",
    cdg: "巴黎",
    kualalumpur: "吉隆坡",
    kl: "吉隆坡",
    kul: "吉隆坡",
    toronto: "多伦多",
    yyz: "多伦多",
    vancouver: "温哥华",
    yvr: "温哥华",
    sydney: "悉尼",
    syd: "悉尼"
  };
  function sanitizeCatRegionText(raw) {
    return raw.replace(/\s*\u00b7\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  function renderCatEgressMetaItems(el, items) {
    if (!el) return;
    el.replaceChildren();
    for (const item of items) {
      const clean = String(item || "").trim();
      if (!clean) continue;
      const span = document.createElement("span");
      span.className = "egress-meta-item";
      span.textContent = clean;
      el.append(span);
    }
  }
  function formatCatEgressRegionLabel(code) {
    const raw = String(code || "").trim();
    if (!raw) return "";
    const key = raw.toLowerCase();
    const knownRegions = workspaceState.catEgressRegionsState?.regions;
    if (Array.isArray(knownRegions) && knownRegions.length > 0) {
      const matched = knownRegions.find((r) => String(r?.id || "").trim().toLowerCase() === key);
      if (matched) {
        if (REGION_LABEL_MAP[key]) return REGION_LABEL_MAP[key];
        const cleanLabel = sanitizeCatRegionText(String(matched.label || ""));
        if (cleanLabel) {
          return cleanLabel.replace(
            /\(([a-z]{2,4})\)/g,
            (_, c) => "(" + c.toUpperCase() + ")"
          );
        }
      }
    }
    if (REGION_LABEL_MAP[key]) return REGION_LABEL_MAP[key];
    const compound = key.match(/^([a-z]{2})[-_](.+)$/);
    if (compound) {
      const country = REGION_COUNTRY_NAMES[compound[1]];
      const citySlug = compound[2].replace(/[-_\s]+/g, "");
      const city = REGION_CITY_NAMES[citySlug] || REGION_CITY_NAMES[compound[2]];
      if (country && city) {
        return country === city ? country : `${country} ${city}`;
      }
    }
    return sanitizeCatRegionText(raw).toUpperCase();
  }
  function resolveCatEgressGatewayBase(explicitGateway = "") {
    const gatewayInput = $("#cat-relay-gateway-input");
    const candidates = [
      explicitGateway,
      gatewayInput?.value,
      workspaceState.catRelaySettingsState?.effective_gateway_url,
      workspaceState.catAccountSummary?.gateway_url
    ];
    for (const raw of candidates) {
      const candidate = String(raw || "").trim().replace(/\/+$/, "");
      if (!candidate || !/^https?:\/\//i.test(candidate)) continue;
      try {
        const parsed = new URL(candidate);
        if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.host) {
          return candidate;
        }
      } catch {
      }
    }
    return "https://token.opendot.pro";
  }
  function updateCatEgressManageLink(explicitGateway = "") {
    const base = resolveCatEgressGatewayBase(explicitGateway);
    const egressUrl = base + "/market?view=buyer&tab=egress";
    for (const sel of [
      "#cat-egress-manage-link",
      "#cat-egress-traffic-action",
      "#cat-egress-telemetry-action"
    ]) {
      const link = $(sel);
      if (link) link.href = egressUrl;
    }
    const alertAction = $("#cat-egress-action-link");
    if (alertAction && !alertAction.hidden) {
      alertAction.href = egressUrl;
    }
    const optinLink = $("#cat-billing-optin-link");
    if (optinLink) {
      optinLink.href = base + "/market?view=account&tab=profile";
    }
  }
  function resolveCatEgressTierBadgeBase(tier) {
    const lower = String(tier || "").trim().toLowerCase();
    if (lower === "shared" || lower === "pool" || lower === "carpool" || lower === "group") {
      return "共享出口";
    }
    if (lower === "dedicated" || lower === "exclusive" || lower === "solo") {
      return "独享出口";
    }
    return "独享出口";
  }
  function classifyCatSuspendedEgress(code) {
    const c = String(code || "").trim().toLowerCase();
    if (c === "no_seat" || c === "seat_required" || c.includes("no_seat") || c.includes("seat_required")) {
      return {
        kind: "no_seat",
        badge: "未开通",
        badgeTone: "idle",
        dotTone: "idle",
        alertTone: "muted",
        defaultMessage: "多台设备共用同一 IP，减少因地址变化触发的验证。",
        actionLabel: "开通固定出口 ↗"
      };
    }
    if (c === "suspended_quota" || c === "quota_exhausted" || c.includes("quota")) {
      return {
        kind: "quota",
        badge: "流量已用尽",
        badgeTone: "warn",
        dotTone: "warn",
        alertTone: "warn",
        defaultMessage: "固定出口流量已用尽，购买加油包后立即恢复",
        actionLabel: "购买加油包 ↗"
      };
    }
    if (c === "expired" || c === "grace" || c.includes("expir") || c.includes("grace")) {
      return {
        kind: "expired",
        badge: "已到期",
        badgeTone: "warn",
        dotTone: "warn",
        alertTone: "warn",
        defaultMessage: "固定出口已到期，续费后自动恢复",
        actionLabel: "立即续费 ↗"
      };
    }
    if (c.includes("unprovision") || c.includes("provision") || c.includes("unavail") || c.includes("offline")) {
      return {
        kind: "offline",
        badge: "节点不可用",
        badgeTone: "warn",
        dotTone: "warn",
        alertTone: "warn",
        defaultMessage: "专属出口节点暂不可用，请前往 CAT 控制台查看",
        actionLabel: "前往管理 ↗"
      };
    }
    return {
      kind: "suspended",
      badge: "出口已暂停",
      badgeTone: "warn",
      dotTone: "warn",
      alertTone: "warn",
      defaultMessage: "固定出口当前已暂停，请前往 CAT 控制台查看或续费",
      actionLabel: "前往管理 ↗"
    };
  }
  function computeCatEgressExpiryState(expiresAt) {
    const raw = String(expiresAt || "").trim();
    if (!raw) return { expiringSoon: false, expired: false, diffMs: NaN };
    const expDate = new Date(raw);
    if (Number.isNaN(expDate.getTime())) {
      return { expiringSoon: false, expired: false, diffMs: NaN };
    }
    const diffMs = expDate.getTime() - Date.now();
    return {
      expiringSoon: diffMs > 0 && diffMs <= 72 * 3600 * 1e3,
      expired: diffMs <= 0,
      diffMs
    };
  }
  function formatCatEgressGiB(bytes) {
    const gib = bytes / (1024 * 1024 * 1024);
    if (gib === 0) return "0";
    if (gib < 0.1) return gib.toFixed(2);
    const rounded = Math.round(gib * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }
  function formatCatEgressExpiryDate(raw) {
    const s = String(raw || "").trim();
    if (!s) return "";
    const isoMatch = s.match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoMatch) return isoMatch[1];
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return "";
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }
  function formatCatEgressExpirySlashDate(raw) {
    const dashed = formatCatEgressExpiryDate(raw);
    return dashed ? dashed.replace(/-/g, "/") : "";
  }
  function formatCatEgressTrafficGiB(bytes, { isTotal = false } = {}) {
    const gib = Math.max(0, Number(bytes) || 0) / (1024 * 1024 * 1024);
    if (gib >= 1e3) return String(Math.round(gib));
    if (isTotal) return gib < 1 ? gib.toFixed(2) : gib.toFixed(1);
    if (gib === 0) return "0.00";
    if (gib < 1) return gib.toFixed(2);
    return gib.toFixed(1);
  }
  function formatCatEgressTrafficPercent(rawPct) {
    if (!Number.isFinite(rawPct) || rawPct <= 0) return "0%";
    if (rawPct < 0.1) return "<0.1%";
    if (rawPct >= 100) return "100%";
    if (rawPct < 10) return rawPct.toFixed(1) + "%";
    const rounded1 = Math.round(rawPct * 10) / 10;
    return (Number.isInteger(rounded1) ? String(rounded1) : rounded1.toFixed(1)) + "%";
  }
  function formatCatEgressTrafficMeta(profile) {
    const parts = [];
    const bw = Number(profile?.bandwidth_mbps);
    if (Number.isFinite(bw) && bw > 0) {
      parts.push(`${Math.round(bw)} Mbps`);
    }
    const expiryRaw = String(profile?.expires_at || "").trim();
    if (expiryRaw) {
      const expDate = new Date(expiryRaw);
      if (!Number.isNaN(expDate.getTime())) {
        const diffMs = expDate.getTime() - Date.now();
        if (diffMs <= 0) {
          parts.push("已到期");
        } else {
          const diffDays = Math.ceil(diffMs / 864e5);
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
  function buildCatEgressTrafficModel(profile) {
    if (!profile) return null;
    const mode = String(profile.mode || "");
    if (mode !== "anytls" && mode !== "suspended") return null;
    const baseQuota = Number(profile.quota_bytes);
    if (!Number.isFinite(baseQuota) || baseQuota <= 0) return null;
    const bonusQuota = Number(profile.bonus_quota_bytes);
    const validBonus = Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0;
    const totalQuota = baseQuota + validBonus;
    const hasUsed = profile.used_bytes !== null && profile.used_bytes !== void 0 && profile.used_bytes !== "";
    if (!hasUsed) return null;
    const usedRaw = Number(profile.used_bytes);
    if (!Number.isFinite(usedRaw) || usedRaw < 0) return null;
    const usedBytes = usedRaw;
    const rawPct = totalQuota > 0 ? usedBytes / totalQuota * 100 : 0;
    const clampedPct = Math.max(0, Math.min(100, rawPct));
    const visualPct = clampedPct > 0 ? Math.max(clampedPct, 1.2) : 0;
    const tone = rawPct >= 95 ? "danger" : rawPct >= 80 ? "warn" : "ok";
    const expiryState = computeCatEgressExpiryState(profile.expires_at);
    const needsRenewal = mode === "anytls" && (rawPct >= 80 || expiryState.expiringSoon);
    const usageText = `${formatCatEgressTrafficGiB(usedBytes)} / ${formatCatEgressTrafficGiB(totalQuota, { isTotal: true })} GiB`;
    const pctText = formatCatEgressTrafficPercent(rawPct);
    const metaParts = formatCatEgressTrafficMeta(profile);
    const breakdownTitle = validBonus > 0 ? `基础 ${formatCatEgressTrafficGiB(baseQuota, { isTotal: true })} GiB + 加油包 ${formatCatEgressTrafficGiB(validBonus, { isTotal: true })} GiB` : "";
    return {
      usageText,
      pctText,
      metaParts,
      tone,
      clampedPct,
      visualPct,
      breakdownTitle,
      expiringSoon: expiryState.expiringSoon,
      needsRenewal
    };
  }
  function renderCatEgressTraffic(profile, { pending = false } = {}) {
    const row = $("#cat-egress-traffic-row");
    const usageEl = $("#cat-egress-traffic-usage");
    const pctEl = $("#cat-egress-traffic-pct");
    const metaEl = $("#cat-egress-traffic-meta");
    const actionEl = $("#cat-egress-traffic-action");
    const barEl = $("#cat-egress-traffic-bar");
    const fillEl = $("#cat-egress-traffic-fill");
    if (!row) return false;
    const model = buildCatEgressTrafficModel(profile);
    if (!model) {
      if (pending) {
        row.hidden = false;
        row.dataset.state = "loading";
        if (usageEl) {
          usageEl.textContent = "—";
          usageEl.dataset.tone = "muted";
          usageEl.removeAttribute("title");
        }
        if (pctEl) {
          pctEl.textContent = "";
          pctEl.removeAttribute("data-tone");
        }
        if (metaEl) {
          metaEl.replaceChildren();
          metaEl.removeAttribute("data-tone");
          metaEl.hidden = true;
        }
        if (actionEl) actionEl.hidden = true;
        if (barEl) {
          barEl.setAttribute("aria-valuenow", "0");
          barEl.removeAttribute("aria-valuetext");
        }
        if (fillEl) {
          fillEl.style.width = "0%";
          fillEl.dataset.tone = "ok";
        }
        return false;
      }
      row.hidden = true;
      delete row.dataset.state;
      if (usageEl) {
        usageEl.textContent = "";
        usageEl.removeAttribute("data-tone");
        usageEl.removeAttribute("title");
      }
      if (pctEl) {
        pctEl.textContent = "";
        pctEl.removeAttribute("data-tone");
      }
      if (metaEl) {
        metaEl.replaceChildren();
        metaEl.removeAttribute("data-tone");
        metaEl.hidden = true;
      }
      if (actionEl) actionEl.hidden = true;
      if (barEl) {
        barEl.setAttribute("aria-valuenow", "0");
        barEl.removeAttribute("aria-valuetext");
      }
      if (fillEl) {
        fillEl.style.width = "0%";
        fillEl.dataset.tone = "ok";
      }
      return false;
    }
    row.hidden = false;
    delete row.dataset.state;
    if (usageEl) {
      usageEl.textContent = model.usageText;
      usageEl.removeAttribute("data-tone");
      if (model.breakdownTitle) usageEl.title = model.breakdownTitle;
      else usageEl.removeAttribute("title");
    }
    if (pctEl) {
      pctEl.textContent = model.pctText;
      if (model.tone === "ok") pctEl.removeAttribute("data-tone");
      else pctEl.dataset.tone = model.tone;
    }
    if (metaEl) {
      renderCatEgressMetaItems(metaEl, model.metaParts);
      metaEl.hidden = model.metaParts.length === 0;
      if (model.expiringSoon) metaEl.dataset.tone = "warn";
      else metaEl.removeAttribute("data-tone");
    }
    if (actionEl) {
      actionEl.href = resolveCatEgressGatewayBase() + "/market?view=buyer&tab=egress";
      actionEl.hidden = !model.needsRenewal;
    }
    if (barEl) {
      barEl.setAttribute("aria-valuenow", String(Math.round(model.clampedPct)));
      barEl.setAttribute("aria-valuetext", `${model.usageText} (${model.pctText})`);
    }
    if (fillEl) {
      fillEl.dataset.tone = model.tone;
      fillEl.style.width = `${model.visualPct.toFixed(2)}%`;
    }
    return true;
  }
  function formatCatEgressTelemetrySummary(profile) {
    const items = [];
    const baseQuota = Number(profile?.quota_bytes);
    if (Number.isFinite(baseQuota) && baseQuota > 0) {
      const bonusQuota = Number(profile?.bonus_quota_bytes);
      const totalQuota = baseQuota + (Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0);
      const hasUsed = profile?.used_bytes !== null && profile?.used_bytes !== void 0 && profile?.used_bytes !== "";
      const usedRaw = hasUsed ? Number(profile?.used_bytes) : NaN;
      if (Number.isFinite(usedRaw) && usedRaw >= 0) {
        const remaining = Math.max(0, totalQuota - usedRaw);
        items.push(`剩余 ${formatCatEgressGiB(remaining)} GiB`);
      } else {
        items.push(`额度 ${formatCatEgressGiB(totalQuota)} GiB`);
      }
    }
    const expiryRaw = String(profile?.expires_at || "").trim();
    if (expiryRaw) {
      const expDate = new Date(expiryRaw);
      if (!Number.isNaN(expDate.getTime())) {
        const diffDays = Math.ceil((expDate.getTime() - Date.now()) / 864e5);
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

  // workspace/docking.ts
  var STANDALONE_DOCKING_MIN_MS = 1400;
  var STANDALONE_DOCKING_STEP1_MS = 480;
  var STANDALONE_DOCKING_STEP2_HOLD_MS = 440;
  var STANDALONE_DOCKING_SETTLE_MS = 400;
  var standaloneDockingState = "idle";
  var standaloneDockingStartedAt = 0;
  var standaloneDockingStep = 0;
  var standaloneDockingStep1Timer = 0;
  var standaloneDockingStep2Timer = 0;
  var standaloneDockingTimer = 0;
  function clearStandaloneDockingTimers() {
    clearTimeout(standaloneDockingStep1Timer);
    clearTimeout(standaloneDockingStep2Timer);
    clearTimeout(standaloneDockingTimer);
    standaloneDockingStep1Timer = 0;
    standaloneDockingStep2Timer = 0;
    standaloneDockingTimer = 0;
  }
  function startStandaloneDocking() {
    const overlay = $("#standalone-docking");
    if (!overlay || embedded || !workspaceState.token || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }
    clearStandaloneDockingTimers();
    window.modelcatVisuals?.renderDockingStage?.(overlay, {
      logoSrc: "modelcat.svg",
      initialStep: "连接本地服务"
    });
    window.modelcatVisuals?.setDockingStep?.(overlay, 0, "连接本地服务");
    standaloneDockingStep = 0;
    standaloneDockingState = "active";
    standaloneDockingStartedAt = performance.now();
    overlay.hidden = false;
    overlay.dataset.docking = "active";
    standaloneDockingStep1Timer = window.setTimeout(() => {
      if (standaloneDockingState !== "active" && standaloneDockingState !== "finishing") return;
      if (standaloneDockingStep >= 1) return;
      standaloneDockingStep = 1;
      window.modelcatVisuals?.setDockingStep?.(overlay, 1, "加载配置");
    }, STANDALONE_DOCKING_STEP1_MS);
  }
  function finishStandaloneDocking(immediate = false) {
    const overlay = $("#standalone-docking");
    if (!overlay || standaloneDockingState === "idle") return;
    if (immediate || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      clearStandaloneDockingTimers();
      standaloneDockingState = "idle";
      overlay.dataset.docking = "idle";
      overlay.hidden = true;
      return;
    }
    if (standaloneDockingState !== "active") return;
    clearStandaloneDockingTimers();
    standaloneDockingState = "finishing";
    const elapsed = performance.now() - standaloneDockingStartedAt;
    const remaining = Math.max(0, STANDALONE_DOCKING_MIN_MS - elapsed);
    const step1Delay = standaloneDockingStep < 1 ? Math.max(0, STANDALONE_DOCKING_STEP1_MS - elapsed) : -1;
    const minFinish = Math.max(
      remaining,
      STANDALONE_DOCKING_STEP2_HOLD_MS + (step1Delay > 0 ? step1Delay : 0)
    );
    const step2Delay = Math.max(0, minFinish - STANDALONE_DOCKING_STEP2_HOLD_MS);
    if (step1Delay === 0) {
      standaloneDockingStep = 1;
      window.modelcatVisuals?.setDockingStep?.(overlay, 1, "加载配置");
    } else if (step1Delay > 0) {
      standaloneDockingStep1Timer = window.setTimeout(() => {
        if (standaloneDockingState !== "finishing" || standaloneDockingStep >= 1) return;
        standaloneDockingStep = 1;
        window.modelcatVisuals?.setDockingStep?.(overlay, 1, "加载配置");
      }, step1Delay);
    }
    if (step2Delay === 0) {
      standaloneDockingStep = 2;
      window.modelcatVisuals?.setDockingStep?.(overlay, 2, "已就绪");
    } else {
      standaloneDockingStep2Timer = window.setTimeout(() => {
        if (standaloneDockingState !== "finishing") return;
        standaloneDockingStep = 2;
        window.modelcatVisuals?.setDockingStep?.(overlay, 2, "已就绪");
      }, step2Delay);
    }
    standaloneDockingTimer = window.setTimeout(() => {
      if (standaloneDockingState !== "finishing") return;
      standaloneDockingState = "settling";
      overlay.dataset.docking = "settling";
      standaloneDockingTimer = window.setTimeout(() => {
        standaloneDockingState = "idle";
        overlay.dataset.docking = "idle";
        overlay.hidden = true;
      }, STANDALONE_DOCKING_SETTLE_MS);
    }, minFinish);
  }
  function reportWorkspaceReady(ready = false) {
    if (!embedded || workspaceState.reportedReady) return;
    workspaceState.reportedReady = true;
    let arrival;
    if (pageParams.get("launch") === "1") {
      pageParams.delete("launch");
      history.replaceState(null, "", location.pathname + "?" + pageParams);
      if (ready && workspaceState.currentPage === "overview" && matchMedia("(prefers-reduced-motion: no-preference)").matches) {
        const core = $(".topology-panel .topology-core");
        if (core) {
          const { left, top, width, height } = core.getBoundingClientRect();
          if (width && height) {
            arrival = {
              left,
              top,
              width,
              height,
              borderColor: getComputedStyle(core).borderColor
            };
            document.body.setAttribute("data-workspace-arriving", "");
          }
        }
      }
    }
    parent.postMessage(
      { type: "workspace-ready", page: workspaceState.currentPage, arrival },
      "*"
    );
  }

  // workspace/settings.ts
  var warmupDirty = false;
  var warmupSaving = false;
  var warmupRunning = false;
  var warmupError = "";
  function renderProxyMode() {
    const globalMode = document.querySelector('input[name="proxy-mode"]:checked')?.value === "global";
    const choice = $("#proxy-choice input:checked")?.value || "auto";
    const manual = choice === "manual";
    const addressRow = $("#proxy-address-row");
    const proxyInput = $("#proxy");
    const proxyModes = $("#proxy-modes");
    const claudeDirectRule = $("#claude-direct-rule");
    const proxyHint = $("#proxy-hint");
    if (addressRow) addressRow.hidden = !manual;
    if (proxyInput) proxyInput.required = manual;
    if (proxyModes) proxyModes.hidden = !workspaceState.nodeSnapshot?.vm_workspace || !manual;
    if (claudeDirectRule) {
      claudeDirectRule.hidden = !workspaceState.nodeSnapshot?.vm_workspace || globalMode || choice === "off";
    }
    const hints = {
      auto: "跟随工作区检测到的代理（优先使用来源的自定义代理）。",
      off: "工作区直接访问模型服务（优先使用来源的自定义代理）。",
      manual: "通过指定的 HTTP 或 SOCKS 代理连接（优先使用来源的自定义代理）。"
    };
    if (proxyHint) proxyHint.textContent = hints[choice] || "";
    const limit = $("#concurrency");
    const decBtn = $('#concurrency-stepper [data-step="-1"]');
    const incBtn = $('#concurrency-stepper [data-step="1"]');
    if (limit) {
      if (decBtn) decBtn.disabled = limit.valueAsNumber <= Number(limit.min);
      if (incBtn) incBtn.disabled = limit.valueAsNumber >= Number(limit.max);
    }
    const saveBtn = $("#settings button.primary");
    if (saveBtn) saveBtn.disabled = workspaceState.settingsSaving || !workspaceState.settingsDirty;
  }
  function localizeProxyError(raw) {
    const msg = getErrorMessage(raw).trim();
    const lower = msg.toLowerCase();
    if (lower.includes("proxy address must start with http://, https:// or socks5://")) {
      return "代理地址必须以 http://、https:// 或 socks5:// 开头";
    }
    if (lower.includes("proxy address is empty")) {
      return "代理地址不能为空";
    }
    if (lower.includes("workspace-wide proxy mode requires an explicit proxy address")) {
      return "全局代理模式需要填写明确的代理地址";
    }
    if (lower.includes("invalid proxy url") || lower.includes("builder error") || lower.includes("empty host") || lower.includes("invalid port") || lower.includes("relative url without a base")) {
      return "代理地址格式无效，请检查协议、主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）";
    }
    return msg || "代理地址无效";
  }
  function validateProxyInputValue(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || trimmed === "auto" || trimmed === "off") return "";
    if (!/^(https?|socks5h?):\/\//i.test(trimmed)) {
      return "代理地址必须以 http://、https:// 或 socks5:// 开头";
    }
    try {
      const parsed = new URL(trimmed);
      if (!parsed.hostname) {
        return "代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）";
      }
    } catch {
      return "代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）";
    }
    return "";
  }
  function renderConfigEdit(message) {
    const dirty = workspaceState.configEditBase !== null;
    const field = $("#config-json");
    const saveBtn = $("#save-json");
    const discardBtn = $("#discard-json");
    const statusEl = $("#config-edit-status");
    if (field) field.readOnly = workspaceState.configEditSaving;
    if (saveBtn) saveBtn.disabled = !dirty || workspaceState.configEditSaving;
    if (discardBtn) {
      discardBtn.hidden = !dirty;
      discardBtn.disabled = workspaceState.configEditSaving;
    }
    if (statusEl) statusEl.textContent = message;
  }
  function syncWarmupPlacement(s) {
    const warmupCard = $("#seller-warmup");
    const modelsWarmupSlot = $("#models-warmup-slot");
    const hasCodexOauth = (s?.connections || []).some(
      (c) => c.source_kind === "oauth_codex" || Boolean(c.oauth) && c.protocol === "responses"
    );
    const show = hasCodexOauth && workspaceState.currentPage === "models";
    if (modelsWarmupSlot) modelsWarmupSlot.hidden = !show;
    if (warmupCard) warmupCard.hidden = !show;
  }
  function parseWarmupHours(raw) {
    const parts = String(raw || "").split(/[\s,，、/]+/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) {
      return { ok: false, error: "请至少填写一个 0–23 的整点小时（如 8, 13, 18）" };
    }
    const seen = /* @__PURE__ */ new Set();
    for (const part of parts) {
      const cleaned = part.replace(/:00$/, "");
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
  function formatWarmupSchedule(hours) {
    if (!Array.isArray(hours) || !hours.length) return "未设置时段";
    return hours.map((h) => String(h).padStart(2, "0") + ":00").join(" / ");
  }
  function syncWarmupSummaryState(enabled, hours, busy = false) {
    const summaryEl = $("#warmup-summary-state");
    if (!summaryEl) return;
    if (busy) {
      summaryEl.textContent = "预热中…";
      summaryEl.dataset.state = "busy";
    } else if (enabled) {
      const list = Array.isArray(hours) && hours.length ? hours.join(", ") : "未设置时段";
      summaryEl.textContent = `已开启（${list}）`;
      summaryEl.dataset.state = "on";
    } else {
      summaryEl.textContent = "未开启";
      summaryEl.dataset.state = "off";
    }
  }
  function renderWarmupCard(snapshot) {
    const enabledEl = $("#warmup-enabled");
    const hoursEl = $("#warmup-hours");
    const toggleLabel = $("#warmup-toggle-label");
    const statusEl = $("#warmup-status-text");
    const saveBtn = $("#warmup-save");
    const runBtn = $("#warmup-run");
    if (!enabledEl || !hoursEl) return;
    const ws = snapshot?.warmup_status || {};
    const cfgWarmup = snapshot?.config?.warmup || {};
    const enabled = Boolean(ws.enabled ?? cfgWarmup.enabled ?? false);
    const hours = Array.isArray(ws.hours) ? ws.hours : Array.isArray(cfgWarmup.hours) ? cfgWarmup.hours : [8, 13, 18];
    const busy = warmupRunning || Boolean(ws.running);
    if (!warmupSaving) {
      enabledEl.checked = enabled;
      if (toggleLabel) toggleLabel.textContent = enabled ? "已开启" : "未开启";
      syncWarmupSummaryState(enabled, hours, busy);
    } else {
      syncWarmupSummaryState(enabledEl.checked, hours, busy);
    }
    if (!warmupDirty && document.activeElement !== hoursEl) {
      hoursEl.value = hours.join(", ");
    }
    enabledEl.disabled = warmupSaving;
    if (saveBtn) saveBtn.disabled = warmupSaving;
    if (runBtn) {
      runBtn.disabled = busy;
      runBtn.textContent = busy ? "预热中…" : "立即预热";
    }
    if (!warmupSaving && !warmupRunning && statusEl) {
      if (warmupError) {
        statusEl.textContent = warmupError;
        return;
      }
      const parts = [];
      parts.push(
        enabled ? `计划时段：${formatWarmupSchedule(hours)}` : `默认时段：${formatWarmupSchedule(hours)}`
      );
      if (ws.last_run_at && ws.last_result?.message) {
        const dt = new Date(ws.last_run_at * 1e3);
        const hh = String(dt.getHours()).padStart(2, "0");
        const mm = String(dt.getMinutes()).padStart(2, "0");
        parts.push(`最近执行 ${hh}:${mm} ${ws.last_result.message}`);
      } else if (ws.last_result?.message) {
        parts.push(ws.last_result.message);
      }
      statusEl.textContent = parts.join("；");
    }
  }
  async function saveWarmupConfig(nextEnabled, rawHours) {
    if (warmupSaving) return;
    const statusEl = $("#warmup-status-text");
    const enabledEl = $("#warmup-enabled");
    const hoursEl = $("#warmup-hours");
    const saveBtn = $("#warmup-save");
    const parsed = parseWarmupHours(rawHours);
    if (!parsed.ok) {
      warmupError = parsed.error;
      const savedEnabled = Boolean(
        workspaceState.nodeSnapshot?.warmup_status?.enabled ?? workspaceState.nodeSnapshot?.config?.warmup?.enabled ?? workspaceState.config?.warmup?.enabled ?? false
      );
      if (enabledEl) enabledEl.checked = savedEnabled;
      const toggleLabel = $("#warmup-toggle-label");
      if (toggleLabel) toggleLabel.textContent = savedEnabled ? "已开启" : "未开启";
      if (statusEl) statusEl.textContent = parsed.error;
      return;
    }
    warmupError = "";
    warmupSaving = true;
    const submittedRaw = String(rawHours ?? "");
    if (enabledEl) enabledEl.disabled = true;
    if (hoursEl) hoursEl.disabled = true;
    if (saveBtn) saveBtn.disabled = true;
    if (statusEl) statusEl.textContent = "正在保存预热设置…";
    try {
      const fresh = await api("/api/config");
      delete fresh.cat_relay;
      delete fresh.private_bridge_paused;
      fresh.warmup = { enabled: Boolean(nextEnabled), hours: parsed.hours };
      await api("/api/config", fresh);
      workspaceState.config = fresh;
      if (!hoursEl || hoursEl.value === submittedRaw) {
        warmupDirty = false;
        if (hoursEl) hoursEl.value = parsed.hours.join(", ");
      }
      const toggleLabel = $("#warmup-toggle-label");
      if (toggleLabel) toggleLabel.textContent = nextEnabled ? "已开启" : "未开启";
      syncWarmupSummaryState(Boolean(nextEnabled), parsed.hours, warmupRunning);
      notify(
        nextEnabled ? `已开启定时预热（${formatWarmupSchedule(parsed.hours)}）。` : "已关闭定时预热。",
        statusEl
      );
      await refresh();
    } catch (error) {
      warmupError = getErrorMessage(error) || "保存预热设置失败";
      if (statusEl) statusEl.textContent = warmupError;
    } finally {
      warmupSaving = false;
      if (enabledEl) enabledEl.disabled = false;
      if (hoursEl) hoursEl.disabled = false;
      if (saveBtn) saveBtn.disabled = false;
      if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
    }
  }
  function initSettingsListeners() {
    const proxyChoice = $("#proxy-choice");
    if (proxyChoice) {
      proxyChoice.onchange = () => {
        if ($("#proxy-choice input:checked")?.value !== "manual") {
          const rulesRadio = document.querySelector(
            'input[name="proxy-mode"][value="rules"]'
          );
          if (rulesRadio) rulesRadio.checked = true;
        }
        renderProxyMode();
      };
    }
    const stepper = $("#concurrency-stepper");
    if (stepper) {
      stepper.onclick = (event) => {
        const target = event.target;
        const step = target?.closest("button[data-step]");
        if (!step) return;
        const input = $("#concurrency");
        if (!input) return;
        if (step.dataset.step === "1") input.stepUp();
        else input.stepDown();
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
    }
    const settingsForm = $("#settings");
    if (settingsForm) {
      settingsForm.oninput = () => {
        workspaceState.settingsDirty = true;
        const status = $("#network-settings-status");
        if (status) status.textContent = "有未保存的更改";
        renderProxyMode();
      };
      settingsForm.onsubmit = async (e) => {
        e.preventDefault();
        const choice = $("#proxy-choice input:checked")?.value || "auto";
        const proxyInput = $("#proxy");
        const proxy = choice === "manual" ? proxyInput?.value.trim() || "" : choice;
        const mode = document.querySelector('input[name="proxy-mode"]:checked')?.value || "rules";
        const status = $("#network-settings-status");
        if (choice === "manual" && ["", "auto", "off"].includes(proxy)) {
          if (status) status.textContent = "请输入工作区代理地址。";
          proxyInput?.focus();
          return;
        }
        if (choice === "manual") {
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
          concurrency: Number($("#concurrency")?.value),
          upstream_proxy: proxy || "auto",
          proxy_mode: mode,
          claude_api_direct: Boolean($("#claude-api-direct")?.checked)
        };
        const button = e.submitter || $("#settings button.primary");
        workspaceState.settingsDirty = false;
        workspaceState.settingsSaving = true;
        if (button) button.disabled = true;
        if (status) status.textContent = "正在保存…";
        try {
          await api("/api/config", next);
          notify("工作区网络设置已保存。", status);
        } catch (error) {
          workspaceState.settingsDirty = true;
          if (status) status.textContent = localizeProxyError(error);
        } finally {
          workspaceState.settingsSaving = false;
          if (button) button.disabled = false;
          await refresh().catch((error) => notify(getErrorMessage(error)));
        }
      };
    }
    const configJson = $("#config-json");
    if (configJson) {
      configJson.oninput = () => {
        if (!workspaceState.config) return;
        workspaceState.configEditBase ??= JSON.stringify(workspaceState.config);
        configJson.removeAttribute("aria-invalid");
        renderConfigEdit("有未保存的修改");
      };
    }
    const discardJson = $("#discard-json");
    if (discardJson) {
      discardJson.onclick = () => {
        workspaceState.configEditBase = null;
        const field = $("#config-json");
        if (field) {
          field.value = JSON.stringify(workspaceState.config, null, 2);
          field.removeAttribute("aria-invalid");
          renderConfigEdit("已恢复当前配置");
          field.focus();
        }
      };
    }
    const saveJson = $("#save-json");
    if (saveJson) {
      saveJson.onclick = async () => {
        if (workspaceState.configEditSaving || workspaceState.configEditBase === null) return;
        const field = $("#config-json");
        if (!field) return;
        let next;
        try {
          next = JSON.parse(field.value);
        } catch {
          field.setAttribute("aria-invalid", "true");
          renderConfigEdit("JSON 格式有误，请检查引号、逗号和括号。");
          field.focus();
          return;
        }
        workspaceState.configEditSaving = true;
        renderConfigEdit("正在保存…");
        let message = "";
        try {
          const latest = await api("/api/status");
          if (JSON.stringify(latest.config) !== workspaceState.configEditBase) {
            throw Error(
              "配置已发生变化。请先复制要保留的修改，再点「撤销修改」载入当前配置。"
            );
          }
          await api("/api/config", next);
          workspaceState.configEditBase = null;
          workspaceState.catRelaySettingsDirty = false;
          clearCatEgressCheckState();
          window.modelcatConnections?.invalidateCatRelay?.();
          if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "config" }, "*");
          if ((workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") && workspaceState.token) {
            void loadCatRelaySettings(true);
            if (workspaceState.currentPage === "egress") {
              void loadStandaloneEgressProxyStatus();
            }
          }
          message = "完整配置已保存";
        } catch (error) {
          message = getErrorMessage(error);
        } finally {
          await refresh().catch((error) => notify(getErrorMessage(error)));
          workspaceState.configEditSaving = false;
          if (workspaceState.configEditBase === null && workspaceState.config) {
            field.value = JSON.stringify(workspaceState.config, null, 2);
          }
          renderConfigEdit(message);
        }
      };
    }
    $("#warmup-hours")?.addEventListener("input", () => {
      warmupDirty = true;
      warmupError = "";
    });
    $("#warmup-enabled")?.addEventListener("change", (event) => {
      const target = event.target;
      void saveWarmupConfig(Boolean(target?.checked), $("#warmup-hours")?.value ?? "");
    });
    $("#warmup-save")?.addEventListener("click", () => {
      void saveWarmupConfig(
        Boolean($("#warmup-enabled")?.checked),
        $("#warmup-hours")?.value ?? ""
      );
    });
    $("#warmup-run")?.addEventListener("click", async () => {
      if (warmupRunning) return;
      const statusEl = $("#warmup-status-text");
      warmupError = "";
      warmupRunning = true;
      if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
      if (statusEl) statusEl.textContent = "正在向 Codex 发送预热请求…";
      try {
        const res = await api("/api/warmup/run", {});
        const msg = res?.result?.message || res?.last_result?.message || "预热请求已完成";
        notify(msg, statusEl);
        await refresh();
      } catch (error) {
        warmupError = getErrorMessage(error) || "预热执行失败";
        if (statusEl) statusEl.textContent = warmupError;
      } finally {
        warmupRunning = false;
        if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
      }
    });
  }

  // workspace/polling.ts
  var refreshSeq = 0;
  var refreshController = null;
  function updateInternetStatus() {
    const el = $("#internet-status");
    if (el) el.hidden = navigator.onLine !== false;
  }
  function renderLocalModels(models, aliases = {}, scopedRoutePrefixes = true) {
    window.modelcatConnections?.syncLocalCatalog(models, aliases, { scopedRoutePrefixes });
  }
  function maskLocalKey() {
    window.modelcatConnections?.maskLocalKey?.();
  }
  function currentRange() {
    return $('input[name="traffic-range"]:checked')?.value || "1h";
  }
  function shouldPollTraffic() {
    return Boolean(workspaceState.token) && workspaceState.currentPage === "overview" && !document.hidden && !workspaceState.workspaceHidden;
  }
  function stopTrafficPoll() {
    if (workspaceState.trafficPollTimer) {
      clearTimeout(workspaceState.trafficPollTimer);
      workspaceState.trafficPollTimer = 0;
    }
  }
  function nextTrafficPollDelay() {
    if (workspaceState.workspaceBlurred) return 12e3;
    const activeRequests = workspaceState.activeRequests;
    return (activeRequests ?? 0) > 0 ? 2e3 : 5e3;
  }
  function scheduleTrafficPoll(delayMs) {
    stopTrafficPoll();
    if (!shouldPollTraffic()) return;
    const delay = typeof delayMs === "number" ? delayMs : nextTrafficPollDelay();
    workspaceState.trafficPollTimer = window.setTimeout(() => {
      workspaceState.trafficPollTimer = 0;
      void refreshTraffic();
    }, delay);
  }
  async function refreshTraffic() {
    if (!workspaceState.token || workspaceState.currentPage !== "overview" || document.hidden || workspaceState.workspaceHidden) {
      stopTrafficPoll();
      return;
    }
    const range = currentRange();
    const tokens = $('input[name="usage-view"]:checked')?.value === "tokens";
    const path = (tokens ? "/api/token-usage/" : "/api/traffic/") + range;
    if (workspaceState.statsOwner !== workspaceState.token) {
      workspaceState.statsCache.clear();
      workspaceState.statsKey = null;
      workspaceState.statsOwner = workspaceState.token;
    }
    if (workspaceState.statsKey !== path) {
      workspaceState.statsPending?.abort();
      workspaceState.statsPending = null;
      workspaceState.statsKey = path;
      window.modelcatVisuals?.gatewayTraffic(
        workspaceState.statsCache.get(path),
        range,
        "正在读取统计…",
        tokens
      );
    }
    if (workspaceState.statsPending) return;
    const controller = new AbortController();
    workspaceState.statsPending = controller;
    const timeout = window.setTimeout(() => controller.abort(), 8e3);
    try {
      const data = await api(path, void 0, controller.signal);
      if (workspaceState.statsPending !== controller) return;
      if (!tokens) {
        const previousLimit = workspaceState.statsCache.get(path)?.axisLimit || 0;
        const peak = data.samples.reduce((max, point) => Math.max(max, point.rx, point.tx), 0);
        data.axisLimit = previousLimit;
        if (peak > previousLimit || !previousLimit) {
          const target = Math.max(20, peak);
          const unit = 10 ** Math.floor(Math.log10(target));
          data.axisLimit = [1, 2, 5, 10].map((step) => step * unit).find((limit) => limit >= target);
        }
      }
      workspaceState.statsCache.set(path, data);
      window.modelcatVisuals?.gatewayTraffic(data, range, "", tokens);
    } catch {
      if (workspaceState.statsPending === controller) {
        window.modelcatVisuals?.gatewayTraffic(
          workspaceState.statsCache.get(path),
          range,
          "统计暂不可用",
          tokens
        );
        const emptyEl = $(".traffic-empty");
        if (workspaceState.statsCache.has(path) && emptyEl) {
          emptyEl.textContent = "刷新失败，显示上次数据";
        }
      }
    } finally {
      clearTimeout(timeout);
      if (workspaceState.statsPending === controller) workspaceState.statsPending = null;
      scheduleTrafficPoll();
    }
  }
  function shouldPollActivity() {
    return !document.hidden && !workspaceState.workspaceHidden && Boolean(workspaceState.nodeSnapshot) && (workspaceState.currentPage === "overview" || workspaceState.currentPage === "models" || workspaceState.currentPage === "local" || workspaceState.currentPage === "requests");
  }
  function stopActivityPoll() {
    if (workspaceState.activityPollTimer) {
      clearTimeout(workspaceState.activityPollTimer);
      workspaceState.activityPollTimer = 0;
    }
  }
  function nextActivityPollDelay() {
    if (workspaceState.workspaceBlurred) return 1e4;
    const conn = workspaceState.nodeSnapshot?.runtime?.connection;
    const busy = (workspaceState.activeRequests ?? 0) > 0 || conn === "connecting" || conn === "reconnecting";
    return busy ? 750 : 4e3;
  }
  function scheduleActivityPoll(delayMs) {
    stopActivityPoll();
    if (!shouldPollActivity()) return;
    const delay = typeof delayMs === "number" ? delayMs : nextActivityPollDelay();
    workspaceState.activityPollTimer = window.setTimeout(() => {
      workspaceState.activityPollTimer = 0;
      void refreshActivity();
    }, delay);
  }
  async function refreshActivity() {
    const overviewEl = $(".overview");
    const workspaceHidden = workspaceState.workspaceHidden;
    const visible = !document.hidden && !workspaceHidden && (Boolean(overviewEl && !overviewEl.hidden) || workspaceState.currentPage === "models" || workspaceState.currentPage === "local" || workspaceState.currentPage === "requests");
    if (!visible || !workspaceState.nodeSnapshot || workspaceState.activityPending) {
      if (!visible) stopActivityPoll();
      return;
    }
    workspaceState.activityPending = true;
    try {
      const snapshot = workspaceState.nodeSnapshot;
      const { active, requests, recent, gateway } = await api(
        "/api/activity",
        void 0,
        AbortSignal.timeout(2200)
      );
      if (snapshot !== workspaceState.nodeSnapshot) return;
      const rt = snapshot.runtime;
      const timed = gateway && typeof gateway.connection === "string" && ["connecting", "reconnecting"].includes(gateway.connection);
      const gatewayChanged = gateway && (rt.connection !== gateway.connection || rt.last_error !== gateway.last_error || timed && (rt.now !== gateway.now || rt.retry_at !== gateway.retry_at || rt.connecting_since !== gateway.connecting_since));
      if (gateway) Object.assign(rt, gateway);
      window.modelcatConnections?.activity(requests || [], recent || []);
      const subscriber = (requests || []).some((request) => Boolean(request.gateway));
      const recentCount = countRecentRequests(recent, gateway?.now);
      if (workspaceState.nodeSnapshot && (gatewayChanged || active !== workspaceState.activeRequests || recentCount !== workspaceState.recentRequestCount || subscriber !== workspaceState.subscriberActive)) {
        workspaceState.subscriberActive = subscriber;
        workspaceState.activeRequests = active;
        workspaceState.recentRequestCount = recentCount;
        renderWorkspaceRuntime();
      }
    } catch {
      workspaceState.activeRequests = null;
      workspaceState.subscriberActive = false;
      if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
    } finally {
      workspaceState.activityPending = false;
      scheduleActivityPoll();
    }
  }
  async function refresh() {
    const seq = ++refreshSeq;
    refreshController?.abort();
    const controller = new AbortController();
    refreshController = controller;
    let timedOut = false;
    const timeout = window.setTimeout(() => {
      timedOut = true;
      controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
    }, 8e3);
    let s;
    try {
      s = await api("/api/status", void 0, controller.signal);
    } catch (error) {
      clearTimeout(timeout);
      if (refreshController === controller) refreshController = null;
      if (seq !== refreshSeq || controller.signal.aborted && !timedOut) return;
      workspaceState.nodeSnapshot = null;
      workspaceState.activeRequests = null;
      workspaceState.recentRequestCount = 0;
      workspaceState.subscriberActive = false;
      finishStandaloneDocking(true);
      const unlockEl2 = $("#unlock");
      if (!workspaceState.config && unlockEl2) unlockEl2.hidden = false;
      if (workspaceState.config) renderWorkspaceRuntime();
      reportWorkspaceReady();
      throw error;
    }
    clearTimeout(timeout);
    if (refreshController === controller) refreshController = null;
    if (seq !== refreshSeq || controller.signal.aborted) return;
    workspaceState.config = s.config;
    workspaceState.nodeSnapshot = s;
    if (workspaceState.activeRequests == null) {
      workspaceState.recentRequestCount = countRecentRequests(s.records, s.runtime?.now);
    }
    const unlockEl = $("#unlock");
    if (unlockEl) unlockEl.hidden = true;
    $("#app")?.classList.remove("hidden");
    renderWorkspaceRuntime();
    reportWorkspaceReady(true);
    finishStandaloneDocking();
    const chartsVisible = workspaceState.currentPage === "overview" || workspaceState.currentPage === "requests" && workspaceState.requestsView === "usage";
    if (chartsVisible) {
      window.modelcatVisuals?.renderCharts(s);
    }
    syncWarmupPlacement(s);
    if (workspaceState.currentPage === "models") {
      renderWarmupCard(s);
    }
    if (!workspaceState.activityPollTimer && !workspaceState.activityPending && shouldPollActivity()) {
      if (workspaceState.activeRequests === null) void refreshActivity();
      else scheduleActivityPoll();
    }
    if (!workspaceState.trafficPollTimer && !workspaceState.statsPending && shouldPollTraffic()) {
      scheduleTrafficPoll();
    }
    if (!embedded) {
      if (workspaceState.configEditBase === null && !workspaceState.configEditSaving) {
        const configJson = $("#config-json");
        if (configJson) configJson.value = JSON.stringify(workspaceState.config, null, 2);
      }
      if (!workspaceState.settingsDirty && !workspaceState.settingsSaving) {
        const proxy = workspaceState.config.upstream_proxy || "auto";
        const manual = !["auto", "off"].includes(proxy);
        const choice = manual ? "manual" : proxy;
        const radio = document.querySelector(
          '#proxy-choice input[value="' + choice + '"]'
        );
        if (radio) radio.checked = true;
        const proxyInput = $("#proxy");
        if (proxyInput) proxyInput.value = manual ? proxy : "";
        const concInput = $("#concurrency");
        if (concInput && workspaceState.config.concurrency != null) {
          concInput.value = String(workspaceState.config.concurrency);
        }
        const modeRadio = document.querySelector(
          'input[name="proxy-mode"][value="' + (workspaceState.config.proxy_mode || "rules") + '"]'
        );
        if (modeRadio) modeRadio.checked = true;
        const directCheckbox = $("#claude-api-direct");
        if (directCheckbox) {
          directCheckbox.checked = Boolean(workspaceState.config.claude_api_direct);
        }
      }
      renderProxyMode();
    }
    window.modelcatNonChatFilters = s.non_chat_filters ?? null;
    window.modelcatConnections?.sync(s.connections || [], s.records || [], {
      oauthMarketAllowed: false,
      remoteAccessActive: Boolean(s.binding) && !Boolean(s.config?.private_bridge_paused),
      nonChatFilters: s.non_chat_filters ?? null
    });
    if (!embedded) {
      renderCatLocalBridgeState({
        bound: Boolean(s.binding),
        bound_node_id: s.binding?.node_id || null,
        bound_gateway_url: s.binding?.gateway_url || null,
        private_bridge_paused: Boolean(s.config?.private_bridge_paused),
        private_bridge_enabled_count: Number(s.private_bridge_enabled_count || 0)
      });
      syncCatAccountControlsDisabled();
    }
    renderLocalModels(
      s.local_models || [],
      s.local_aliases || {},
      s.scoped_route_prefixes !== false
    );
    window.modelcatLauncher?.sync(s);
    if (!embedded && workspaceState.token && workspaceState.catEgressPrewarmToken !== workspaceState.token && !workspaceState.catRelayLoading && !workspaceState.catRelaySettingsBusy && !workspaceState.catEgressPrewarmInFlight) {
      void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
    }
    if (workspaceState.currentPage === "overview") void refreshOverviewCatStatus(false);
  }
  function isCatAutoRefreshTabActive() {
    return Boolean(workspaceState.token) && !workspaceState.workspaceHidden && document.visibilityState === "visible" && (workspaceState.currentPage === "models" || workspaceState.currentPage === "local");
  }
  function triggerCatAutoRefreshIfActive() {
    if (!isCatAutoRefreshTabActive()) return;
    void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
  }
  function syncWorkspaceHiddenState(triggerRefreshOnShow = false) {
    const wasEffectiveHidden = document.documentElement.dataset.windowHidden === "true" || workspaceState.workspaceHidden;
    const wasBlurred = workspaceState.workspaceBlurred;
    workspaceState.workspaceHidden = workspaceState.workspaceRouteHidden || workspaceState.hostWindowHidden;
    const effectiveHidden = document.hidden || workspaceState.workspaceHidden;
    workspaceState.workspaceBlurred = !effectiveHidden && workspaceState.hostWindowBlurred;
    document.documentElement.dataset.windowHidden = effectiveHidden ? "true" : "false";
    document.documentElement.dataset.windowBlurred = workspaceState.workspaceBlurred ? "true" : "false";
    document.querySelectorAll(".topology").forEach((el) => {
      if (effectiveHidden || el.closest("[hidden]")) {
        el.setAttribute("data-visible", "false");
      }
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
    window.dispatchEvent(new Event("modelcat-visibility"));
    if (effectiveHidden) {
      stopActivityPoll();
      stopTrafficPoll();
      stopCatEgressPoll();
      clearCatEgressProxyWarmupTimer();
    } else {
      const resumed = wasEffectiveHidden && triggerRefreshOnShow;
      const refocused = !wasEffectiveHidden && wasBlurred && !workspaceState.workspaceBlurred;
      if (resumed) {
        if (workspaceState.token && workspaceState.config) void refresh().catch(() => {
        });
        if (workspaceState.currentPage === "overview") void refreshTraffic();
        if (workspaceState.currentPage === "overview" || workspaceState.currentPage === "models" || workspaceState.currentPage === "local" || workspaceState.currentPage === "requests") {
          void refreshActivity();
        }
        triggerCatAutoRefreshIfActive();
      } else if (refocused) {
        scheduleActivityPoll();
        scheduleTrafficPoll();
      } else {
        scheduleActivityPoll();
        scheduleTrafficPoll();
      }
      syncCatEgressPoll();
      if (resumed && shouldPollCatEgress()) void pollCatEgressProfileOnce();
    }
  }
  function initPollingListeners() {
    window.addEventListener("online", updateInternetStatus);
    window.addEventListener("offline", updateInternetStatus);
    updateInternetStatus();
    const usageTabs = $(".usage-tabs");
    const trafficRanges = $(".traffic-ranges");
    if (usageTabs) usageTabs.onchange = () => {
      void refreshTraffic();
    };
    if (trafficRanges) trafficRanges.onchange = () => {
      void refreshTraffic();
    };
    window.setInterval(() => {
      const workspaceHidden = workspaceState.workspaceHidden;
      const token = workspaceState.token;
      const config = workspaceState.config;
      if (!document.hidden && !workspaceHidden && token && config) {
        refresh().catch(() => {
        });
      }
    }, 15e3);
    window.addEventListener("focus", () => {
      if (!embedded) {
        workspaceState.hostWindowBlurred = false;
        syncWorkspaceHiddenState(false);
      }
      triggerCatAutoRefreshIfActive();
    });
    window.addEventListener("blur", () => {
      if (!embedded) {
        workspaceState.hostWindowBlurred = true;
        syncWorkspaceHiddenState(false);
      }
    });
    document.addEventListener("visibilitychange", () => {
      syncWorkspaceHiddenState(document.visibilityState === "visible");
    });
    window.setInterval(triggerCatAutoRefreshIfActive, 6e4);
  }

  // workspace/overview.ts
  var stopCoreArmed = false;
  var stopCoreArmTimer = 0;
  var stopCoreChecking = false;
  function clearStopCoreArm() {
    if (stopCoreArmTimer) {
      clearTimeout(stopCoreArmTimer);
      stopCoreArmTimer = 0;
    }
    if (!stopCoreArmed) return;
    stopCoreArmed = false;
    updateStopCoreLink();
  }
  function updateStopCoreLink() {
    const stopCoreLink = $(".stop-workspace");
    if (!stopCoreLink || !embedded) return;
    const isSsh = isSshTarget();
    const isRemote = workspaceState.runtimeHealth?.target_mode === "remote_vps";
    const label = isSsh ? "断开 SSH 连接" : isRemote ? "切换连接目标" : stopCoreArmed ? "再次点击确认停止" : "停止工作区";
    stopCoreLink.title = label;
    stopCoreLink.setAttribute("aria-label", label);
    stopCoreLink.dataset.armed = stopCoreArmed ? "true" : "false";
    const caption = stopCoreLink.querySelector(".topology-core-caption");
    if (caption) caption.textContent = label;
  }
  function syncRemoteTargetCopy() {
    const remote = isRemoteTarget();
    const ssh = isSshTarget();
    const tokenInput = $("#token");
    if (tokenInput) {
      tokenInput.placeholder = remote || ssh ? "节点管理密钥" : "本地管理密钥";
    }
    const topologyTitle = $("#topology-title");
    if (topologyTitle) {
      const sshName = typeof workspaceState.runtimeHealth?.ssh_host_name === "string" ? workspaceState.runtimeHealth.ssh_host_name.trim() : "";
      topologyTitle.textContent = ssh ? sshName ? `${sshName}（SSH）` : "SSH 远端工作区" : remote ? "远程工作区" : "本机工作区";
    }
    const toggle = $("#token-toggle");
    if (toggle && tokenInput) {
      const visible = tokenInput.type === "text" && tokenInput.value.length > 0;
      const label = visible ? remote || ssh ? "隐藏节点管理密钥" : "隐藏本地管理密钥" : remote || ssh ? "显示节点管理密钥" : "显示本地管理密钥";
      toggle.title = label;
      toggle.setAttribute("aria-label", label);
    }
  }
  function syncUnlockTokenToggle() {
    const input = $("#token");
    const toggle = $("#token-toggle");
    if (!input || !toggle) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== "password") {
      setUnlockTokenVisible(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = input.disabled || !hasValue;
  }
  function setUnlockTokenVisible(visible) {
    const input = $("#token");
    const toggle = $("#token-toggle");
    if (!input || !toggle) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? "text" : "password";
    const remote = isRemoteTarget();
    const label = effective ? remote ? "隐藏节点管理密钥" : "隐藏本地管理密钥" : remote ? "显示节点管理密钥" : "显示本地管理密钥";
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("aria-pressed", String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? "eyeOff" : "eye");
  }
  function setOverviewStripCell(cellId, valueId, subId, state, value, sub) {
    const cell = $(cellId);
    const valEl = $(valueId);
    const subEl = $(subId);
    if (!cell || !valEl || !subEl) return;
    cell.dataset.state = state || "idle";
    valEl.textContent = value;
    subEl.textContent = sub;
    subEl.title = sub;
  }
  function renderOverviewStatusStrip(s, nodeRunning) {
    const conns = Array.isArray(s?.connections) ? s.connections : [];
    const enabledConns = conns.filter((c) => c?.enabled !== false);
    if (!s) {
      setOverviewStripCell(
        "#strip-card-connections",
        "#strip-connections-value",
        "#strip-connections-sub",
        "offline",
        "暂不可用",
        "请检查节点连接"
      );
    } else if (conns.length > 0 && enabledConns.length > 0) {
      setOverviewStripCell(
        "#strip-card-connections",
        "#strip-connections-value",
        "#strip-connections-sub",
        "online",
        `${conns.length} 个来源`,
        `已启用 ${enabledConns.length} 个`
      );
    } else if (conns.length > 0) {
      setOverviewStripCell(
        "#strip-card-connections",
        "#strip-connections-value",
        "#strip-connections-sub",
        "pending",
        `${conns.length} 个来源`,
        "已全部停用"
      );
    } else {
      setOverviewStripCell(
        "#strip-card-connections",
        "#strip-connections-value",
        "#strip-connections-sub",
        "idle",
        "尚未添加",
        "添加模型来源后即可使用"
      );
    }
    const relayCfg = workspaceState.catRelaySettingsState;
    const relayConnCount = enabledConns.filter((c) => c?.network_policy?.mode === "cat_relay").length;
    if (relayCfg?.ready) {
      const ep = workspaceState.catEgressProfile;
      if (!ep) {
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          "pending",
          "检测中…",
          "正在同步固定出口"
        );
      } else if (ep.mode === "anytls") {
        const tierLabel = resolveCatEgressTierBadgeBase(ep.tier);
        const regionLabel = formatCatEgressRegionLabel(ep.region);
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          ep.singbox_ready === false ? "pending" : "online",
          regionLabel || tierLabel,
          regionLabel ? tierLabel : "多端共用同一 IP"
        );
      } else if (ep.mode === "wss_relay" || ep.mode === "standard") {
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          "online",
          "标准出口",
          "多端共用同一 IP"
        );
      } else if (ep.mode === "suspended") {
        const info = classifyCatSuspendedEgress(ep.error_code);
        const egressSub = info.kind === "no_seat" ? "多端共用同一 IP" : info.kind === "quota" ? "流量已用尽，点击续费" : info.kind === "expired" ? "固定出口已到期，点击续费" : "前往固定出口查看";
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          info.kind === "no_seat" ? "idle" : "pending",
          info.kind === "no_seat" ? "未开启" : info.badge,
          egressSub
        );
      } else if (ep.mode === "offline") {
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          "offline",
          "节点离线",
          "已阻断直连，点击排查"
        );
      } else {
        setOverviewStripCell(
          "#strip-card-egress",
          "#strip-egress-value",
          "#strip-egress-sub",
          "pending",
          "连接异常",
          "前往重新检测"
        );
      }
    } else if (relayConnCount > 0 || Boolean(s?.config?.cat_relay?.gateway_url)) {
      setOverviewStripCell(
        "#strip-card-egress",
        "#strip-egress-value",
        "#strip-egress-sub",
        "pending",
        "未开启",
        "配置 CAT API Key 后启用"
      );
    } else {
      setOverviewStripCell(
        "#strip-card-egress",
        "#strip-egress-value",
        "#strip-egress-sub",
        "idle",
        "未配置",
        "多端共用同一 IP"
      );
    }
    const bound = Boolean(s?.binding?.node_id);
    const bridgePaused = Boolean(s?.config?.private_bridge_paused);
    const bridgeConnCount = Number(s?.private_bridge_enabled_count || 0);
    if (!s) {
      setOverviewStripCell(
        "#strip-card-remote",
        "#strip-remote-value",
        "#strip-remote-sub",
        "offline",
        "暂不可用",
        "在其他设备调用本机模型"
      );
    } else if (!bound) {
      setOverviewStripCell(
        "#strip-card-remote",
        "#strip-remote-value",
        "#strip-remote-sub",
        "idle",
        "未开启",
        "在其他设备调用本机模型"
      );
    } else if (bridgePaused) {
      setOverviewStripCell(
        "#strip-card-remote",
        "#strip-remote-value",
        "#strip-remote-sub",
        "paused",
        "已暂停",
        bridgeConnCount > 0 ? `已映射 ${bridgeConnCount} 个来源` : "在其他设备调用本机模型"
      );
    } else {
      const gwOnline = s?.runtime?.connection === "online";
      setOverviewStripCell(
        "#strip-card-remote",
        "#strip-remote-value",
        "#strip-remote-sub",
        gwOnline ? "online" : "pending",
        gwOnline ? "已连接" : gatewayNames[s?.runtime?.connection] || "连接中",
        bridgeConnCount > 0 ? `已映射 ${bridgeConnCount} 个来源` : "尚未映射来源"
      );
    }
    const activeRequests = workspaceState.activeRequests;
    if (!nodeRunning || !s || activeRequests === null) {
      setOverviewStripCell(
        "#strip-card-requests",
        "#strip-requests-value",
        "#strip-requests-sub",
        "idle",
        "—",
        !s ? "暂不可用" : "同步中"
      );
    } else {
      const activeNum = Math.max(0, Math.trunc(Number(activeRequests) || 0));
      setOverviewStripCell(
        "#strip-card-requests",
        "#strip-requests-value",
        "#strip-requests-sub",
        activeNum > 0 ? "online" : "idle",
        String(activeNum),
        activeNum > 0 ? "处理中" : "空闲"
      );
    }
  }
  function renderWorkspaceRuntime() {
    syncRemoteTargetCopy();
    const s = workspaceState.nodeSnapshot;
    const isBoundNode = Boolean(s?.binding?.node_id);
    const bridgePaused = Boolean(s?.config?.private_bridge_paused);
    const gateway = !s ? "未知" : !isBoundNode ? "未开启" : bridgePaused ? "已暂停" : s.runtime.connection === "online" ? "已连接" : gatewayNames[s.runtime.connection] || "连接中";
    const visuals = window.modelcatVisuals;
    const workspaceRunning = workspaceState.runtimeHealth.vm_running ?? (s ? true : null);
    const workspaceStateLabel = workspaceRunning == null ? "idle" : workspaceRunning ? "online" : "offline";
    const gatewayStateMap = {
      online: "online",
      connecting: "pending",
      reconnecting: "pending",
      drained: "offline",
      offline: "offline"
    };
    const gatewayState = !isBoundNode ? "idle" : bridgePaused ? "paused" : (s?.runtime?.connection ? gatewayStateMap[s.runtime.connection] : void 0) || "idle";
    const nodeRunning = workspaceState.runtimeHealth.node_running === false ? false : s ? true : null;
    const active = s ? workspaceState.activeRequests ?? s.runtime.active : 0;
    const isLoopbackBaseUrl = (base) => {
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
      return host === "127.0.0.1" || host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "0.0.0.0";
    };
    const isLocalConnection = (connection) => {
      if (!connection) return false;
      if (connection.protocol === "ollama") return true;
      if (connection.protocol === "cat_platform" || connection.protocol === "antigravity") {
        return false;
      }
      if (connection.oauth || connection.source_kind === "oauth_claude") return false;
      return isLoopbackBaseUrl(connection.base);
    };
    const localIds = new Set(s?.ollama_models || []);
    for (const connection of s?.connections || []) {
      if (isLocalConnection(connection)) {
        for (const model of connection.models || []) localIds.add(model.id);
      }
    }
    const relayConnCount = (s?.connections || []).filter(
      (c) => c?.enabled !== false && c?.network_policy?.mode === "cat_relay"
    ).length;
    let egressState = "idle";
    let egressRegion = "";
    if (workspaceState.catRelaySettingsState?.ready) {
      const ep = workspaceState.catEgressProfile;
      if (!ep) {
        egressState = "pending";
      } else if (ep.mode === "anytls") {
        egressState = ep.singbox_ready === false ? "pending" : "online";
        egressRegion = String(ep.region || "").trim().toUpperCase();
      } else if (ep.mode === "wss_relay" || ep.mode === "standard") {
        egressState = "online";
        egressRegion = String(ep.region || "").trim().toUpperCase();
      } else if (ep.mode === "suspended") {
        const info = classifyCatSuspendedEgress(ep.error_code);
        egressState = info.kind === "no_seat" ? "idle" : "pending";
      } else {
        egressState = "pending";
      }
    } else if (relayConnCount > 0) {
      egressState = "pending";
    }
    visuals?.topologyState({
      workspace: workspaceStateLabel,
      active,
      recentCount: workspaceState.recentRequestCount,
      agentRunning: workspaceState.runtimeHealth.agent_running === true || !s?.vm_workspace && Boolean(s?.local_models?.length),
      subscriberActive: workspaceState.subscriberActive,
      gateway: gatewayState,
      gatewayUrl: s?.binding?.gateway_url,
      hasCloud: s?.local_models?.some((id) => !localIds.has(id)),
      hasLocal: s?.local_models?.some((id) => localIds.has(id)),
      egressReady: egressState === "online",
      egressState,
      egressRegion,
      vmWorkspace: Boolean(s?.vm_workspace)
    });
    visuals?.stateBadge(
      $("#topology-status"),
      workspaceStateLabel,
      healthText(workspaceRunning, "运行中", "已停止")
    );
    visuals?.stateBadge($("#connection"), gatewayState, "远程访问 " + gateway);
    const hasModel = Boolean(s?.local_models?.length);
    const next = $("#workspace-next");
    const hasConnections = Boolean(s?.connections?.length);
    const nextLabel = hasModel ? "调试模型" : hasConnections ? "检查来源" : "添加来源";
    if (next && next.dataset.label !== nextLabel) {
      next.dataset.label = nextLabel;
      next.replaceChildren(nextLabel);
      visuals?.setIcon(next, hasModel ? "sliders" : hasConnections ? "refresh" : "plus");
    }
    if (next) next.disabled = !s;
    const issue = workspaceState.runtimeHealth.issue || (workspaceState.runtimeHealth.vm_running === false ? s?.vm_workspace ? "工作区已停止" : "本机工作区已停止" : workspaceState.runtimeHealth.docker_ready === false ? "工作区服务未就绪" : !s && workspaceState.config ? "无法读取工作区状态" : "");
    const issueEl = $("#runtime-issue");
    if (issueEl && issueEl.textContent !== issue) issueEl.textContent = issue;
    updateStopCoreLink();
    renderOverviewStatusStrip(s, nodeRunning);
  }
  async function refreshOverviewCatStatus(force = false) {
    if (!workspaceState.token) return;
    if (!embedded && (workspaceState.catRelayLoading || workspaceState.catEgressPrewarmInFlight)) {
      return;
    }
    const now = Date.now();
    if (!force && workspaceState.lastOverviewCatSyncAt && now - workspaceState.lastOverviewCatSyncAt < 3e4) {
      return;
    }
    workspaceState.lastOverviewCatSyncAt = now;
    try {
      const cfg = await api("/api/cat-relay/config");
      renderCatRelayConfigCard(cfg);
    } catch {
    }
    const tasks = [loadCatAccountSummary().catch(() => null)];
    if (workspaceState.catRelaySettingsState?.ready) {
      if (!isCatEgressProfileFresh() && !workspaceState.catEgressProfileInFlight && !workspaceState.catRelayLoading) {
        tasks.push(
          probeCatRelayProfile("", {
            silent: true,
            fresh: false,
            preserveOnError: true
          }).catch(() => null)
        );
      }
    } else {
      workspaceState.catEgressProfile = null;
    }
    await Promise.all(tasks);
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
  }
  function initOverviewListeners() {
    const stopCoreLink = $(".stop-workspace");
    if (stopCoreLink) {
      if (!embedded) {
        stopCoreLink.removeAttribute("href");
        stopCoreLink.setAttribute("role", "button");
        stopCoreLink.setAttribute("tabindex", "0");
        stopCoreLink.title = "命令行独立运行中（请在终端按 Ctrl+C 停止）";
        stopCoreLink.setAttribute("aria-label", stopCoreLink.title);
      }
      const handleCoreStop = async (event) => {
        event.preventDefault();
        if (embedded) {
          if (isSshTarget()) {
            clearStopCoreArm();
            parent.postMessage({ type: "host", action: "ssh-disconnect" }, "*");
            return;
          }
          if (workspaceState.runtimeHealth?.target_mode === "remote_vps") {
            clearStopCoreArm();
            parent.postMessage({ type: "host", action: "settings", section: "runtime" }, "*");
            return;
          }
          if (!stopCoreArmed) {
            if (stopCoreChecking) return;
            stopCoreChecking = true;
            let fresh = null;
            let probeFailed = false;
            try {
              fresh = await api(
                "/api/activity",
                void 0,
                AbortSignal.timeout(1200)
              );
            } catch {
              probeFailed = true;
            } finally {
              stopCoreChecking = false;
            }
            const activeCount = Math.max(
              Number(fresh?.active ?? 0),
              Number(workspaceState.activeRequests || 0),
              Number(workspaceState.nodeSnapshot?.runtime?.active || 0)
            );
            if (activeCount > 0 || probeFailed) {
              stopCoreArmed = true;
              updateStopCoreLink();
              notify(
                activeCount > 0 ? `当前有 ${activeCount} 个进行中的请求，再次点击确认停止工作区` : "无法确认当前是否有进行中的请求，再次点击确认停止工作区"
              );
              stopCoreArmTimer = window.setTimeout(clearStopCoreArm, 4e3);
              return;
            }
          }
          clearStopCoreArm();
          parent.postMessage({ type: "host", action: "stop" }, "*");
        } else {
          notify("当前为命令行独立运行模式，请在终端按 Ctrl+C 停止节点");
        }
      };
      stopCoreLink.addEventListener("click", (event) => {
        void handleCoreStop(event);
      });
      stopCoreLink.addEventListener("keydown", (event) => {
        if (!embedded && (event.key === "Enter" || event.key === " ")) {
          void handleCoreStop(event);
        }
      });
    }
    $("#token")?.addEventListener("input", syncUnlockTokenToggle);
    $("#token-toggle")?.addEventListener("click", () => {
      const input = $("#token");
      if (input && !input.disabled && input.value.length > 0) {
        setUnlockTokenVisible(input.type === "password");
      }
    });
    const unlockForm = $("#unlock-form");
    if (unlockForm) {
      unlockForm.onsubmit = (e) => {
        e.preventDefault();
        workspaceState.token = $("#token")?.value.trim() || "";
        setUnlockTokenVisible(false);
        syncUnlockTokenToggle();
        sessionStorage.setItem("node-token", workspaceState.token);
        resetCatEgressPrewarmCache();
        workspaceState.catRelayLoaded = false;
        workspaceState.catRelayConfigFingerprint = "";
        refresh().catch((err) => notify(getErrorMessage(err)));
        if (workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") {
          void loadCatRelaySettings(true);
          if (workspaceState.currentPage === "egress" && !workspaceState.catEgressProxyInFlight) {
            void loadStandaloneEgressProxyStatus();
          }
        }
      };
    }
    window.addEventListener("modelcat-runtime", (event) => {
      const customEv = event;
      workspaceState.runtimeHealth = customEv.detail || {};
      window.modelcatLauncher?.setHostMode?.(
        workspaceState.runtimeHealth?.target_mode || (isSshHost ? "ssh_host" : "")
      );
      window.modelcatTerminal?.setRemoteMode?.(isRemoteTarget());
      syncRemoteTargetCopy();
      updateStopCoreLink();
      renderWorkspaceRuntime();
    });
    $("#strip-card-egress")?.addEventListener("click", () => {
      openEgressPage();
    });
    $("#strip-card-remote")?.addEventListener("click", () => openBindingSettings());
    $("#strip-card-requests")?.addEventListener("click", () => {
      const activeCount = workspaceState.activeRequests == null ? 0 : Math.max(0, Math.trunc(Number(workspaceState.activeRequests) || 0));
      const statusEl = $("#history-status");
      if (statusEl) {
        statusEl.value = activeCount > 0 ? "running" : "";
      }
      showRequestsView("log");
      showPage("requests", true);
    });
    $(".topology-panel .topology")?.addEventListener("click", (event) => {
      const target = event.target;
      const node = target?.closest("button[data-node]");
      if (!node) return;
      if (node.dataset.node === "agent") {
        if (workspaceState.nodeSnapshot?.vm_workspace) {
          if (embedded) {
            parent.postMessage({ type: "host", action: "tools", origin: guestOrigin() }, "*");
          } else {
            location.href = "tauri://localhost/vm.html?page=tools";
          }
        } else {
          showPage("local", true);
        }
        return;
      }
      if (node.dataset.node === "gateway" || node.dataset.node === "remoteBadge") {
        openBindingSettings();
        return;
      }
      if (node.dataset.node === "egress") {
        openEgressPage();
        return;
      }
      showPage("models", true);
      window.modelcatConnections?.showSource(node.dataset.node === "localModel" ? "local" : "all");
    });
    window.modelcatOpenTrial = (trigger = null) => {
      window.modelcatConnections?.openTrial(trigger);
    };
    const nextBtn = $("#workspace-next");
    if (nextBtn) {
      nextBtn.onclick = () => {
        const trigger = $("#workspace-next");
        if (workspaceState.nodeSnapshot?.local_models?.length) {
          window.modelcatOpenTrial?.(trigger);
          return;
        }
        showPage("models", true);
        window.modelcatConnections?.showSource("all");
        if (workspaceState.nodeSnapshot?.connections?.length) return;
        window.modelcatConnections?.openAdd("picker");
      };
    }
  }

  // workspace/updater.ts
  function formatUpdateVersion(ver) {
    const clean = String(ver || "").trim();
    if (!clean) return "未知版本";
    return clean.startsWith("v") || clean.startsWith("V") ? clean : "v" + clean;
  }
  function setSoftwareUpdateBadge(visible) {
    const navBtn = document.querySelector('.sidebar-entry[data-nav-id="network"]');
    if (!navBtn) return;
    if (visible) navBtn.dataset.updateBadge = "true";
    else delete navBtn.dataset.updateBadge;
    const label = visible ? "设置（有新版本可用）" : "设置";
    navBtn.title = label;
    navBtn.setAttribute("aria-label", label);
  }
  function resetSoftwareUpdateConfirm() {
    workspaceState.softwareUpdateConfirming = false;
    const applyBtn = $("#apply-update-btn");
    const cancelBtn = $("#apply-update-cancel");
    if (applyBtn) {
      applyBtn.dataset.confirming = "false";
      applyBtn.textContent = "立即更新";
    }
    if (cancelBtn) cancelBtn.hidden = true;
  }
  function renderSoftwareUpdateReport(report) {
    workspaceState.softwareUpdateReport = report;
    const pill = $("#update-version-pill");
    const statusLine = $("#update-status");
    const availBox = $("#update-available");
    const latestBadge = $("#update-latest-badge");
    const notesBox = $("#update-notes");
    const reasonEl = $("#update-reason");
    const applyBtn = $("#apply-update-btn");
    const checkBtn = $("#check-update-btn");
    if (pill && report?.current_version) {
      pill.textContent = formatUpdateVersion(report.current_version);
    }
    if (checkBtn) {
      checkBtn.disabled = workspaceState.softwareUpdateChecking || workspaceState.softwareUpdateApplying;
    }
    if (!report) return;
    if (report.error) {
      setSoftwareUpdateBadge(false);
      if (statusLine) {
        statusLine.textContent = String(report.error);
        statusLine.dataset.tone = "error";
      }
      if (availBox) availBox.hidden = true;
      resetSoftwareUpdateConfirm();
      return;
    }
    if (workspaceState.softwareUpdateAppliedVersion && report.latest_version === workspaceState.softwareUpdateAppliedVersion) {
      setSoftwareUpdateBadge(false);
      if (statusLine) {
        statusLine.textContent = "已更新至 " + formatUpdateVersion(workspaceState.softwareUpdateAppliedVersion) + "，重启服务后生效。";
        statusLine.dataset.tone = "ok";
      }
      if (availBox) availBox.hidden = true;
      if (applyBtn) applyBtn.disabled = true;
      resetSoftwareUpdateConfirm();
      return;
    }
    setSoftwareUpdateBadge(Boolean(report.update_available));
    if (report.update_available && report.latest_version) {
      const latestLabel = formatUpdateVersion(report.latest_version);
      if (statusLine) {
        statusLine.textContent = "发现官方签名新版本 " + latestLabel + "，校验通过后可自动替换安装。";
        statusLine.dataset.tone = "warn";
      }
      if (latestBadge) latestBadge.textContent = latestLabel;
      if (notesBox) notesBox.textContent = String(report.notes || "").trim();
      if (availBox) availBox.hidden = false;
      const canApply = report.can_apply === true;
      if (reasonEl) {
        if (!canApply && report.cannot_apply_reason) {
          reasonEl.textContent = String(report.cannot_apply_reason);
          reasonEl.hidden = false;
        } else {
          reasonEl.textContent = "";
          reasonEl.hidden = true;
        }
      }
      if (applyBtn) {
        applyBtn.disabled = workspaceState.softwareUpdateApplying || workspaceState.softwareUpdateChecking || !canApply;
        if (!workspaceState.softwareUpdateConfirming) {
          applyBtn.dataset.confirming = "false";
          applyBtn.textContent = "立即更新";
        }
      }
    } else if (report.platform_supported === false) {
      if (statusLine) {
        statusLine.textContent = "当前平台（" + String(report.target || "未知") + "）暂未发布更新包。";
        statusLine.dataset.tone = "warn";
      }
      if (availBox) availBox.hidden = true;
      resetSoftwareUpdateConfirm();
    } else {
      if (statusLine) {
        statusLine.textContent = "当前已是最新版本（" + formatUpdateVersion(report.current_version) + "）。";
        statusLine.dataset.tone = "ok";
      }
      if (availBox) availBox.hidden = true;
      resetSoftwareUpdateConfirm();
    }
  }
  async function loadSoftwareUpdateStatus(force = false) {
    if (embedded || !workspaceState.token || workspaceState.softwareUpdateChecking || workspaceState.softwareUpdateApplying) {
      return;
    }
    if (!force && workspaceState.softwareUpdateReport && !workspaceState.softwareUpdateReport.error) {
      renderSoftwareUpdateReport(workspaceState.softwareUpdateReport);
      return;
    }
    workspaceState.softwareUpdateChecking = true;
    resetSoftwareUpdateConfirm();
    const checkBtn = $("#check-update-btn");
    const applyBtn = $("#apply-update-btn");
    const statusLine = $("#update-status");
    if (checkBtn) checkBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    if (statusLine && (force || !workspaceState.softwareUpdateReport)) {
      statusLine.textContent = "正在检查更新…";
      delete statusLine.dataset.tone;
    }
    let succeeded = false;
    try {
      const path = force ? "/api/update/check?force=true" : "/api/update/check";
      const report = await api(path);
      succeeded = true;
      if (workspaceState.softwareUpdateAppliedVersion && report?.latest_version && report.latest_version !== workspaceState.softwareUpdateAppliedVersion) {
        workspaceState.softwareUpdateAppliedVersion = null;
      }
      workspaceState.softwareUpdateChecking = false;
      renderSoftwareUpdateReport(report);
    } catch (error) {
      if (statusLine) {
        statusLine.textContent = "检查更新失败：" + getErrorMessage(error);
        statusLine.dataset.tone = "error";
      }
    } finally {
      workspaceState.softwareUpdateChecking = false;
      if (checkBtn) checkBtn.disabled = workspaceState.softwareUpdateApplying;
      if (!succeeded && applyBtn) {
        applyBtn.disabled = workspaceState.softwareUpdateApplying || !workspaceState.softwareUpdateReport?.can_apply || Boolean(workspaceState.softwareUpdateAppliedVersion);
      }
    }
  }
  function initUpdaterListeners() {
    $("#check-update-btn")?.addEventListener("click", () => {
      void loadSoftwareUpdateStatus(true);
    });
    $("#apply-update-cancel")?.addEventListener("click", () => {
      resetSoftwareUpdateConfirm();
    });
    $("#apply-update-btn")?.addEventListener("click", async () => {
      if (embedded || !workspaceState.token || workspaceState.softwareUpdateApplying || workspaceState.softwareUpdateChecking || workspaceState.softwareUpdateAppliedVersion || !workspaceState.softwareUpdateReport?.update_available || !workspaceState.softwareUpdateReport?.can_apply) {
        return;
      }
      const applyBtn = $("#apply-update-btn");
      const cancelBtn = $("#apply-update-cancel");
      const checkBtn = $("#check-update-btn");
      const statusLine = $("#update-status");
      const latestLabel = formatUpdateVersion(
        workspaceState.softwareUpdateReport.latest_version
      );
      if (!workspaceState.softwareUpdateConfirming) {
        workspaceState.softwareUpdateConfirming = true;
        if (applyBtn) {
          applyBtn.dataset.confirming = "true";
          applyBtn.textContent = "确认更新至 " + latestLabel + "？";
        }
        if (cancelBtn) cancelBtn.hidden = false;
        return;
      }
      workspaceState.softwareUpdateApplying = true;
      workspaceState.softwareUpdateConfirming = false;
      if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.dataset.confirming = "false";
        applyBtn.textContent = "正在下载并安装…";
      }
      if (cancelBtn) cancelBtn.hidden = true;
      if (checkBtn) checkBtn.disabled = true;
      if (statusLine) {
        statusLine.textContent = "正在下载更新包并校验数字签名，请稍候…";
        statusLine.dataset.tone = "warn";
      }
      try {
        const res = await api("/api/update/apply", {
          expected_version: workspaceState.softwareUpdateReport.latest_version || null,
          expected_sha256: workspaceState.softwareUpdateReport.asset_sha256 || null
        });
        setSoftwareUpdateBadge(false);
        if (statusLine) {
          statusLine.textContent = String(
            res?.message || "已更新至 " + latestLabel + "，重启服务后生效"
          );
          statusLine.dataset.tone = "ok";
        }
        workspaceState.softwareUpdateApplying = false;
        workspaceState.softwareUpdateAppliedVersion = res?.version || workspaceState.softwareUpdateReport.latest_version || null;
        if (checkBtn) checkBtn.disabled = false;
        if (applyBtn) {
          applyBtn.disabled = true;
          applyBtn.textContent = "已更新，待重启";
        }
        const availBox = $("#update-available");
        if (availBox) availBox.hidden = true;
      } catch (error) {
        workspaceState.softwareUpdateApplying = false;
        if (statusLine) {
          statusLine.textContent = "更新失败：" + getErrorMessage(error);
          statusLine.dataset.tone = "error";
        }
        if (checkBtn) checkBtn.disabled = false;
        resetSoftwareUpdateConfirm();
        if (applyBtn) applyBtn.disabled = !workspaceState.softwareUpdateReport?.can_apply;
      }
    });
  }

  // workspace/navigation.ts
  var navigationTrigger = null;
  var terminalLeaveRepaintSeq = 0;
  function showRequestsView(view) {
    const normalized = view === "usage" ? "usage" : "log";
    workspaceState.requestsView = normalized;
    for (const button of document.querySelectorAll("[data-requests-view]")) {
      const active = button.dataset.requestsView === normalized;
      button.setAttribute("aria-pressed", String(active));
      const controlsId = button.getAttribute("aria-controls");
      const panel = controlsId ? document.getElementById(controlsId) : null;
      if (panel) panel.hidden = !active;
    }
    if (normalized === "usage" && workspaceState.nodeSnapshot) {
      window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
    } else if (normalized === "log") {
      window.modelcatHistory?.onLogShow?.();
    }
  }
  function guestOrigin() {
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const trigger = navigationTrigger || active;
    return {
      page: workspaceState.currentPage,
      scroll: window.scrollY,
      triggerId: trigger?.id,
      node: trigger?.dataset.node
    };
  }
  function showPage(rawTab, focus = false, fromHost = false, traceReturn = false) {
    const navigation = window.modelcatNavigation;
    const tab = navigation?.resolvePageId ? navigation.resolvePageId(rawTab, "overview") : navigation?.pageFor(rawTab)?.id || "overview";
    document.body.dataset.activePage = tab;
    if (tab === "terminal") {
      window.scrollTo(0, 0);
      document.documentElement.scrollTop = 0;
      if (document.body) document.body.scrollTop = 0;
    }
    if (tab === workspaceState.currentPage) {
      if (focus) $("#page-title")?.focus({ preventScroll: true });
      return;
    }
    const origin = guestOrigin();
    const prevPage = workspaceState.currentPage;
    const currentPage = workspaceState.currentPage;
    if (currentPage === "models") maskLocalKey();
    if (currentPage === "models") window.modelcatConnections?.onHide?.();
    if (currentPage === "local") window.modelcatLauncher?.onHide?.();
    if (currentPage === "terminal") {
      window.modelcatTerminal?.onHide?.();
      const terminalRoot = $("#terminal-workspace");
      const activeEl = document.activeElement;
      if (terminalRoot && activeEl instanceof HTMLElement && terminalRoot.contains(activeEl)) {
        activeEl.blur();
      }
    }
    if (currentPage === "egress" && tab !== "egress") {
      clearCatEgressProxyWarmupTimer();
      stopCatEgressPoll();
    }
    if (currentPage === "network") {
      setCatRelayKeyVisible(false);
      const configDialog = $("#config-editor");
      if (configDialog?.open) configDialog.close();
    }
    if (currentPage === "remote") {
      closeCatNodeBindingPanel();
    }
    window.modelcatHistory?.dismissDetail();
    window.modelcatConnections?.dismissEditor();
    if (currentPage !== tab) {
      window.modelcatTerminal?.closeTransientOverlay?.();
    }
    workspaceState.currentPage = tab;
    document.querySelectorAll("[data-tab-pane]").forEach((pane) => {
      pane.hidden = pane.dataset.tabPane !== tab;
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
    if (tab !== "overview") stopTrafficPoll();
    syncWarmupPlacement(workspaceState.nodeSnapshot);
    const connEl = $("#connection");
    if (connEl) connEl.hidden = tab !== "overview";
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
    navigation?.select(tab, focus);
    if (inDesktop) {
      pageParams.set("page", tab);
      history.replaceState(null, "", location.pathname + "?" + pageParams);
    } else {
      pageParams.delete("page");
      const nextSearch = pageParams.toString() ? "?" + pageParams.toString() : "";
      const nextHash = tab === "overview" ? "" : "#" + tab;
      history.replaceState(null, "", location.pathname + nextSearch + nextHash);
    }
    if (workspaceState.reportedReady && !fromHost) {
      parent.postMessage(
        { type: "page", page: tab, origin: traceReturn ? null : origin, traceReturn },
        "*"
      );
    }
    window.scrollTo(0, 0);
    const repaintSeq = ++terminalLeaveRepaintSeq;
    const workspaceMain = document.querySelector(".workspace-main");
    if (workspaceMain instanceof HTMLElement && workspaceMain.style.transform) {
      workspaceMain.style.removeProperty("transform");
    }
    if (prevPage === "terminal" && tab !== "terminal") {
      requestAnimationFrame(() => {
        if (repaintSeq !== terminalLeaveRepaintSeq || workspaceState.currentPage !== tab) return;
        const mainEl = document.querySelector(".workspace-main");
        if (!(mainEl instanceof HTMLElement)) return;
        void mainEl.offsetHeight;
        window.scrollTo(0, 0);
        mainEl.style.transform = "translateZ(0)";
        void mainEl.offsetHeight;
        requestAnimationFrame(() => {
          if (repaintSeq !== terminalLeaveRepaintSeq) return;
          mainEl.style.removeProperty("transform");
        });
      });
    }
    if (tab === "overview") {
      if (workspaceState.nodeSnapshot) {
        window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
      }
      void refreshTraffic();
      if (workspaceState.token) void refreshOverviewCatStatus(false);
    }
    if (tab === "requests" && workspaceState.nodeSnapshot) {
      if (workspaceState.requestsView === "usage") {
        window.modelcatVisuals?.renderCharts(workspaceState.nodeSnapshot);
      } else {
        void window.modelcatHistory?.load();
      }
    }
    if (tab === "models") {
      if (workspaceState.nodeSnapshot) renderWarmupCard(workspaceState.nodeSnapshot);
      window.modelcatConnections?.onShow?.();
    }
    if (tab === "egress" && workspaceState.token) {
      if (!workspaceState.catRelayLoading && !workspaceState.catRelaySettingsBusy) {
        if (!workspaceState.catRelayLoaded) {
          void loadCatRelaySettings(true, {
            silent: Boolean(workspaceState.catEgressProfile)
          });
        } else if (!isCatEgressPrewarmFresh()) {
          void loadCatRelaySettings(true, { silent: true });
        }
      }
      if (!workspaceState.catEgressProxyInFlight) {
        if (workspaceState.catEgressProxyStatus?.starting) {
          workspaceState.catEgressProxyWarmupAttempts = 0;
          clearCatEgressProxyWarmupTimer();
          void loadStandaloneEgressProxyStatus();
        } else if (!isCatEgressProxyFresh() && !workspaceState.catRelayLoading) {
          void loadStandaloneEgressProxyStatus();
        }
      }
      syncCatEgressPoll();
      if (workspaceState.catRelayLoaded && !workspaceState.catRelayLoading) {
        maybeAutoProbeCatEgress();
      }
    }
    if (tab === "local") {
      window.modelcatLauncher?.onShow();
      if (workspaceState.token && !workspaceState.catRelaySettingsState) {
        void api("/api/cat-relay/config").then((cfg) => {
          renderCatRelayConfigCard(cfg);
          window.modelcatLauncher?.refresh?.();
        }).catch(() => {
        });
      }
    }
    if (tab === "terminal") {
      window.modelcatTerminal?.onShow?.();
    }
    if (tab === "remote" && workspaceState.token) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    if (tab === "network" && workspaceState.token) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
      if (!embedded) void loadSoftwareUpdateStatus(false);
    }
    if (tab === "overview" || tab === "models" || tab === "local" || tab === "requests") {
      void refreshActivity();
    } else {
      stopActivityPoll();
    }
  }
  function openEgressPage() {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
      parent.postMessage({ type: "host", action: "egress", origin: guestOrigin() }, "*");
      return;
    }
    const alreadyEgress = workspaceState.currentPage === "egress";
    showPage("egress", true);
    if (alreadyEgress && workspaceState.token && !workspaceState.catRelayLoading && !workspaceState.catRelaySettingsBusy && !isCatEgressPrewarmFresh()) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
      if (!isCatEgressProxyFresh() && !workspaceState.catEgressProxyInFlight) {
        void loadStandaloneEgressProxyStatus();
      }
    }
  }
  function openBindingSettings() {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
      parent.postMessage(
        { type: "host", action: "settings", section: "cat-account", origin: guestOrigin() },
        "*"
      );
      return;
    }
    const alreadyRemote = workspaceState.currentPage === "remote";
    showPage("remote", true);
    if (alreadyRemote && workspaceState.token) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $("#cat-private-bridge-card");
    if (card) card.scrollIntoView({ block: "start" });
    const targetBtn = $("#cat-node-binding-import");
    if (targetBtn && !targetBtn.disabled) targetBtn.focus({ preventScroll: true });
    else $("#cat-node-binding-paste-btn")?.focus({ preventScroll: true });
  }
  function openCatRelaySettings(section = "cat-relay") {
    window.modelcatHistory?.dismissDetail?.();
    const targetSection = typeof section === "string" && section ? section : "cat-relay";
    const cleanTarget = targetSection.trim().toLowerCase();
    if (cleanTarget === "egress") {
      openEgressPage();
      return;
    }
    if (cleanTarget === "remote" || cleanTarget === "bridge" || cleanTarget === "binding" || cleanTarget === "cat-account") {
      openBindingSettings();
      return;
    }
    if (embedded) {
      parent.postMessage({ type: "host", action: "settings", section: targetSection }, "*");
      return;
    }
    const alreadyNetwork = workspaceState.currentPage === "network";
    showPage("network", true);
    if (alreadyNetwork && workspaceState.token) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $("#cat-relay-settings-card");
    if (card) card.scrollIntoView({ block: "start" });
    ($("#cat-relay-key-input") || $("#cat-relay-gateway-input"))?.focus();
  }
  function openWalletSettings() {
    window.modelcatHistory?.dismissDetail?.();
    if (embedded) {
      parent.postMessage({ type: "host", action: "settings", section: "cat-wallet" }, "*");
      return;
    }
    const alreadyNetwork = workspaceState.currentPage === "network";
    showPage("network", true);
    if (alreadyNetwork && workspaceState.token) {
      void loadCatRelaySettings(true, { silent: Boolean(workspaceState.catEgressProfile) });
    }
    const card = $("#cat-account-card");
    if (card) card.scrollIntoView({ block: "start" });
    $("#cat-account-refresh")?.focus({ preventScroll: true });
  }
  function handleHashRoute() {
    const rawHash = (location.hash || "").replace(/^#/, "").trim();
    if (!rawHash || rawHash.includes("=")) return;
    const lowered = rawHash.toLowerCase();
    if (["seller", "billing", "earnings"].includes(lowered)) {
      history.replaceState(null, "", location.pathname + location.search);
      showPage("overview", false);
      return;
    }
    const resolved = window.modelcatNavigation?.pageFor(lowered);
    if (resolved && !resolved.host) {
      showPage(resolved.id, false);
    }
  }
  function initNavigationListeners() {
    document.querySelectorAll("[data-requests-view]").forEach((button) => {
      button.addEventListener("click", () => showRequestsView(button.dataset.requestsView));
    });
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target;
        const trigger = target?.closest('button, a, [role="button"]') || null;
        if (trigger) {
          navigationTrigger = trigger;
          window.setTimeout(() => {
            if (navigationTrigger === trigger) navigationTrigger = null;
          }, 0);
        }
      },
      true
    );
    window.modelcatNavigation?.onNavigate((tab) => showPage(tab, true));
    window.modelcatNavigateTo = (tab, opts = {}) => {
      if (!tab) return;
      showPage(tab, true);
      if (tab === "models" && opts?.openAdd) {
        requestAnimationFrame(() => $("#add-connection-btn")?.click());
      }
    };
    document.querySelectorAll("[data-open-tab]").forEach((button) => {
      button.addEventListener("click", () => {
        const targetTab = button.dataset.openTab;
        if (!targetTab || button.disabled) return;
        if (targetTab === "binding-settings") {
          openBindingSettings();
          return;
        }
        if (embedded && targetTab === "network") {
          parent.postMessage({ type: "host", action: "settings", section: "proxy" }, "*");
          return;
        }
        showPage(targetTab, true);
      });
    });
    window.addEventListener("hashchange", handleHashRoute);
  }
  function resolveInitialPage() {
    const navigation = window.modelcatNavigation;
    const rawHashTab = (location.hash || "").replace(/^#/, "").trim();
    const rawPageParam = (pageParams.get("page") || "").trim();
    const rawSectionParam = (pageParams.get("section") || pageParams.get("tab") || "").trim().toLowerCase();
    let initialTabParam = rawPageParam || (rawHashTab && !rawHashTab.includes("=") ? rawHashTab : "");
    if (!inDesktop && rawPageParam.toLowerCase() === "settings") {
      const sec = rawSectionParam || (rawHashTab && !rawHashTab.includes("=") ? rawHashTab.toLowerCase() : "");
      if (["remote", "bridge", "binding", "cat-account"].includes(sec)) initialTabParam = "remote";
      else if (sec === "egress") initialTabParam = "egress";
      else initialTabParam = "network";
    }
    let cleanedRetiredUrl = false;
    if (["seller", "billing", "earnings"].includes(rawPageParam.toLowerCase())) {
      pageParams.delete("page");
      cleanedRetiredUrl = true;
    }
    if (["seller", "billing", "earnings"].includes(rawHashTab.toLowerCase())) {
      cleanedRetiredUrl = true;
    }
    if (cleanedRetiredUrl) {
      const nextSearch = pageParams.toString() ? "?" + pageParams.toString() : "";
      history.replaceState(null, "", location.pathname + nextSearch);
    }
    const resolvedId = navigation?.resolvePageId ? navigation.resolvePageId(initialTabParam, "overview") : initialTabParam;
    const initialPage = navigation?.pageFor(resolvedId);
    showPage(initialPage && !initialPage.host ? initialPage.id : "overview");
  }

  // workspace/cat-relay-config.ts
  function setCatRelaySaveStatus(text, tone = "", actions = null) {
    const statusEl = $("#cat-relay-save-status");
    if (!statusEl) return;
    statusEl.replaceChildren();
    const clean = String(text || "");
    if (clean) {
      statusEl.append(document.createTextNode(clean));
    }
    if (Array.isArray(actions) && actions.length) {
      for (const action of actions) {
        if (!action || !action.label) continue;
        if (action.href) {
          const a = document.createElement("a");
          a.className = action.className || "cat-portal-link host-cat-save-action";
          a.href = action.href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = action.label;
          statusEl.append(" ", a);
        } else if (typeof action.onClick === "function") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = action.className || "egress-inline-link host-cat-save-action";
          btn.textContent = action.label;
          btn.addEventListener("click", action.onClick);
          statusEl.append(" ", btn);
        }
      }
    }
    if (tone) statusEl.dataset.tone = tone;
    else statusEl.removeAttribute("data-tone");
  }
  function syncCatRelayKeyToggle() {
    const input = $("#cat-relay-key-input");
    const toggle = $("#cat-relay-key-toggle");
    if (!input || !toggle) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== "password") {
      setCatRelayKeyVisible(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = input.disabled || !hasValue;
  }
  function setCatRelayKeyVisible(visible) {
    const input = $("#cat-relay-key-input");
    const toggle = $("#cat-relay-key-toggle");
    if (!input || !toggle) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? "text" : "password";
    const label = effective ? "隐藏 CAT API Key" : "显示 CAT API Key";
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("aria-pressed", String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? "eyeOff" : "eye");
  }
  function isCatRelaySettingsDirty() {
    if (!workspaceState.catRelaySettingsState) return false;
    const gwVal = ($("#cat-relay-gateway-input")?.value || "").trim();
    const savedGw = (workspaceState.catRelaySettingsState.gateway_url || "").trim();
    const keyVal = ($("#cat-relay-key-input")?.value || "").trim();
    return gwVal !== savedGw || Boolean(keyVal);
  }
  function updateCatRelaySaveButton() {
    const saveBtn = $("#cat-relay-save-btn");
    if (!saveBtn) return;
    const dirty = isCatRelaySettingsDirty();
    workspaceState.catRelaySettingsDirty = dirty;
    saveBtn.disabled = workspaceState.catRelaySettingsBusy || !dirty;
  }
  function renderCatRelayConfigCard(cfg) {
    if (!cfg) return;
    workspaceState.catRelaySettingsState = cfg;
    const badge = $("#cat-relay-status-badge");
    const gatewayInput = $("#cat-relay-gateway-input");
    const gatewayHint = $("#cat-relay-gateway-hint");
    const keyInput = $("#cat-relay-key-input");
    const keyHint = $("#cat-relay-key-hint");
    const clearBtn = $("#cat-relay-clear-key");
    const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : "";
    const hasBuyerKey = Boolean(cfg.has_api_key || cfg.token_source === "global_key");
    if (badge) {
      if (hasBuyerKey) {
        window.modelcatVisuals?.stateBadge(
          badge,
          "online",
          masked ? "已就绪 " + masked : "已就绪（全局 CAT API Key）"
        );
      } else if (cfg.token_source === "bound_node") {
        window.modelcatVisuals?.stateBadge(badge, "idle", "未配置 CAT API Key");
      } else {
        window.modelcatVisuals?.stateBadge(badge, "paused", "未配置");
      }
    }
    if (gatewayInput && !workspaceState.catRelaySettingsDirty) {
      gatewayInput.value = cfg.gateway_url || "";
      gatewayInput.placeholder = cfg.effective_gateway_url || "https://token.opendot.pro";
    }
    if (gatewayHint) {
      gatewayHint.textContent = cfg.gateway_url ? "当前全局 CAT 网关：" + cfg.effective_gateway_url : "当前默认使用 " + (cfg.effective_gateway_url || "https://token.opendot.pro") + (cfg.bound_gateway ? "（来自已绑定节点）" : "");
    }
    if (keyInput) {
      keyInput.placeholder = hasBuyerKey ? masked ? "已配置 " + masked + "（留空保持不变）" : "已配置全局 CAT API Key（留空保持不变）" : cfg.token_source === "bound_node" ? "已复用绑定节点凭据（填入 CAT API Key 以解锁余额与云端模型）" : "粘贴 CAT API Key (sk-...)";
    }
    if (keyHint) {
      keyHint.textContent = cfg.has_api_key && masked ? "已配置 " + masked + "（密钥加密保存在本机，留空保持不变）。" : "密钥加密保存在本机，供固定出口和 CAT 平台共用。";
    }
    if (clearBtn) clearBtn.hidden = !cfg.has_api_key;
    syncCatRelayKeyToggle();
    updateCatRelaySaveButton();
    updateCatEgressManageLink(cfg.effective_gateway_url || cfg.gateway_url || "");
    if (typeof cfg.private_bridge_paused === "boolean") {
      renderCatLocalBridgeState(cfg);
    }
  }
  function initCatRelayConfigListeners() {
    $("#cat-relay-key-toggle")?.addEventListener("click", () => {
      const input = $("#cat-relay-key-input");
      if (input && !input.disabled && input.value.length > 0) {
        setCatRelayKeyVisible(input.type === "password");
      }
    });
    syncCatRelayKeyToggle();
    $("#cat-relay-gateway-input")?.addEventListener("input", () => {
      updateCatRelaySaveButton();
      updateCatEgressManageLink($("#cat-relay-gateway-input")?.value?.trim() || "");
      setCatRelaySaveStatus(workspaceState.catRelaySettingsDirty ? "有未保存的更改" : "");
    });
    $("#cat-relay-key-input")?.addEventListener("input", () => {
      syncCatRelayKeyToggle();
      updateCatRelaySaveButton();
      setCatRelaySaveStatus(workspaceState.catRelaySettingsDirty ? "有未保存的更改" : "");
    });
    $("#cat-relay-settings-form")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (workspaceState.catRelaySettingsBusy || !isCatRelaySettingsDirty()) return;
      const gatewayInput = $("#cat-relay-gateway-input");
      const keyInput = $("#cat-relay-key-input");
      const saveBtn = $("#cat-relay-save-btn");
      if (!gatewayInput || !keyInput || !saveBtn) return;
      const payload = {
        gateway_url: gatewayInput.value.trim()
      };
      const keyVal = keyInput.value.trim();
      if (keyVal) payload.api_key = keyVal;
      workspaceState.catRelaySettingsBusy = true;
      saveBtn.disabled = true;
      updateCatEgressCheckButton();
      setCatRelaySaveStatus("正在保存并验证…");
      const reqToken = workspaceState.token;
      const reqLoadSeq = workspaceState.catRelayLoadSeq;
      let postSavePrewarm = null;
      try {
        const updated = await api.put("/api/cat-relay/config", payload);
        if (workspaceState.token !== reqToken || reqLoadSeq !== workspaceState.catRelayLoadSeq) {
          return;
        }
        workspaceState.catRelaySettingsDirty = false;
        workspaceState.catRelayLoaded = true;
        keyInput.value = "";
        setCatRelayKeyVisible(false);
        syncCatRelayKeyToggle();
        renderCatRelayConfigCard(updated);
        workspaceState.catRelayConfigFingerprint = catEgressCheckFingerprint(updated);
        window.modelcatConnections?.invalidateCatRelay?.();
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "config" }, "*");
        if (updated.ready) {
          clearLastGoodCatSummary();
          clearCatEgressCheckState();
          resetCatEgressPrewarmCache();
          workspaceState.catEgressPrewarmToken = reqToken;
          const hasBuyerKey = Boolean(
            updated?.has_api_key || updated?.token_source === "global_key"
          );
          const regionsPromise = probeCatRelaySettingsRegions("", {
            preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState)
          });
          const profilePromise = probeCatRelayProfile("", {
            silent: Boolean(workspaceState.catEgressProfile),
            fresh: true
          });
          const proxyPromise = !embedded && !workspaceState.catEgressProxyInFlight ? loadStandaloneEgressProxyStatus() : Promise.resolve(workspaceState.catEgressProxyStatus);
          const summaryPromise = loadCatAccountSummary();
          if (hasBuyerKey) {
            const summary = await summaryPromise;
            const buyerVerified = Boolean(
              summary?.configured && (summary.balance_ok || summary.preferences_ok)
            );
            if (buyerVerified && summary) {
              const selfFree = summary.preferences_ok && Number.isFinite(summary.self_free_count) ? Number(summary.self_free_count) : 0;
              const marketPaid = summary.preferences_ok && Number.isFinite(summary.market_paid_count) ? Number(summary.market_paid_count) : 0;
              const totalModels = selfFree + marketPaid;
              const msg = totalModels > 0 ? "✓ CAT 账号已连接，已同步 " + totalModels + " 个可用模型" : "✓ CAT 账号已连接";
              const actions = [
                {
                  label: "前往启动器 →",
                  onClick: () => showPage("local", true)
                }
              ];
              const balanceUsd = summary.balance_ok && typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
              const remainingUsd = summary.balance_ok && typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
              if (marketPaid > 0) {
                if (balanceUsd !== null && balanceUsd <= 0) {
                  actions.push({
                    label: "前往充值 ↗",
                    href: resolveCatEgressGatewayBase() + "/market?view=account&tab=wallet"
                  });
                } else if (balanceUsd !== null && balanceUsd > 0 && remainingUsd !== null && remainingUsd <= 0) {
                  actions.push({
                    label: "调整 CAT API Key 限额 ↗",
                    href: resolveCatEgressGatewayBase() + "/market?view=buyer&tab=keys"
                  });
                }
              }
              setCatRelaySaveStatus(msg, "ok", actions);
            } else {
              const reason = summary?.error || "无法验证 CAT API Key，请检查密钥是否有效";
              setCatRelaySaveStatus("已保存，但 CAT 账号校验未通过：" + reason, "error");
            }
            postSavePrewarm = Promise.allSettled([
              regionsPromise,
              profilePromise,
              proxyPromise
            ]);
          } else {
            const [probe] = await Promise.all([
              regionsPromise,
              profilePromise,
              summaryPromise,
              proxyPromise
            ]);
            if (probe?.ok) {
              const count = Array.isArray(probe.regions) ? probe.regions.length : 0;
              setCatRelaySaveStatus(
                "✓ 已保存并验证通过，发现 " + count + " 个在线区域",
                "ok"
              );
            } else {
              const reason = probe?.error || "无法连通 CAT 网关";
              setCatRelaySaveStatus("已保存，但账号验证失败：" + reason, "error");
            }
            postSavePrewarm = Promise.resolve();
          }
        } else {
          resetCatEgressPrewarmCache();
          workspaceState.catEgressPrewarmToken = reqToken;
          renderCatRelayRegionsPills({
            ok: false,
            configured: false,
            error: "尚未配置全局 CAT 凭据"
          });
          renderCatEgressProfile({
            ok: false,
            mode: "unconfigured",
            error: "尚未配置全局 CAT API Key"
          });
          workspaceState.catEgressProfileAt = Date.now();
          workspaceState.catEgressRegionsAt = Date.now();
          await loadCatAccountSummary();
          setCatRelaySaveStatus("已保存网关地址（尚未配置 CAT API Key）", "warn");
        }
        void refresh().catch(() => {
        });
      } catch (error) {
        if (workspaceState.token === reqToken && reqLoadSeq === workspaceState.catRelayLoadSeq) {
          setCatRelaySaveStatus("保存失败：" + getErrorMessage(error), "error");
        }
      } finally {
        workspaceState.catRelaySettingsBusy = false;
        updateCatRelaySaveButton();
        updateCatEgressCheckButton();
        if (postSavePrewarm && !embedded) {
          void postSavePrewarm.then(() => {
            if (reqLoadSeq === workspaceState.catRelayLoadSeq && workspaceState.token === reqToken) {
              maybeAutoProbeCatEgress({ allowBackground: true });
            }
          });
        }
      }
    });
    $("#cat-relay-clear-key")?.addEventListener("click", async () => {
      if (workspaceState.catRelaySettingsBusy) return;
      const clearBtn = $("#cat-relay-clear-key");
      if (!clearBtn) return;
      workspaceState.catRelaySettingsBusy = true;
      clearBtn.disabled = true;
      updateCatEgressCheckButton();
      clearCatEgressCheckState();
      setCatRelaySaveStatus("正在清除全局 CAT API Key…");
      const reqToken = workspaceState.token;
      const reqLoadSeq = workspaceState.catRelayLoadSeq;
      let postClearShouldCheck = false;
      try {
        const updated = await api.put("/api/cat-relay/config", {
          clear_api_key: true
        });
        if (workspaceState.token !== reqToken || reqLoadSeq !== workspaceState.catRelayLoadSeq) {
          return;
        }
        const keyInput = $("#cat-relay-key-input");
        if (keyInput) keyInput.value = "";
        setCatRelayKeyVisible(false);
        syncCatRelayKeyToggle();
        workspaceState.catRelaySettingsDirty = false;
        workspaceState.catRelayLoaded = true;
        renderCatRelayConfigCard(updated);
        workspaceState.catRelayConfigFingerprint = catEgressCheckFingerprint(updated);
        clearCatEgressCheckState();
        clearLastGoodCatSummary();
        resetCatEgressPrewarmCache();
        window.modelcatConnections?.invalidateCatRelay?.();
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "config" }, "*");
        if (updated.ready) {
          workspaceState.catEgressPrewarmToken = reqToken;
          setCatRelaySaveStatus("已清除全局 CAT API Key，自动复用绑定节点凭据。", "ok");
          await Promise.all([
            probeCatRelaySettingsRegions("", {
              preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState)
            }),
            probeCatRelayProfile("", {
              silent: Boolean(workspaceState.catEgressProfile),
              fresh: true
            }),
            !embedded && !workspaceState.catEgressProxyInFlight ? loadStandaloneEgressProxyStatus() : Promise.resolve(workspaceState.catEgressProxyStatus),
            loadCatAccountSummary()
          ]);
          postClearShouldCheck = true;
        } else {
          workspaceState.catEgressPrewarmToken = reqToken;
          setCatRelaySaveStatus("已清除全局 CAT API Key。");
          renderCatRelayRegionsPills({
            ok: false,
            configured: false,
            error: "尚未配置全局 CAT 凭据"
          });
          renderCatEgressProfile({
            ok: false,
            mode: "unconfigured",
            error: "尚未配置全局 CAT API Key"
          });
          workspaceState.catEgressProfileAt = Date.now();
          workspaceState.catEgressRegionsAt = Date.now();
          await loadCatAccountSummary();
        }
        void refresh().catch(() => {
        });
      } catch (error) {
        if (workspaceState.token === reqToken && reqLoadSeq === workspaceState.catRelayLoadSeq) {
          setCatRelaySaveStatus("清除失败：" + getErrorMessage(error), "error");
        }
      } finally {
        workspaceState.catRelaySettingsBusy = false;
        clearBtn.disabled = false;
        updateCatRelaySaveButton();
        updateCatEgressCheckButton();
        if (postClearShouldCheck && !embedded && reqLoadSeq === workspaceState.catRelayLoadSeq && workspaceState.token === reqToken) {
          maybeAutoProbeCatEgress({ allowBackground: true });
        }
      }
    });
    $("#cat-relay-probe-regions")?.addEventListener("click", () => {
      if (workspaceState.catRelaySettingsBusy) return;
      const pendingKey = $("#cat-relay-key-input")?.value.trim() || "";
      if (pendingKey) {
        if (workspaceState.currentPage !== "network") showPage("network", true);
        setCatRelaySaveStatus(
          "请先点击「保存配置」保存新 CAT API Key（保存时会自动校验）",
          "warn"
        );
        $("#cat-relay-save-btn")?.focus();
        return;
      }
      const gw = (workspaceState.catRelaySettingsState?.gateway_url || "").trim();
      void probeCatRelaySettingsRegions(gw, {
        preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState),
        preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok)
      });
    });
  }

  // workspace/egress-proxy.ts
  function setStandaloneProxyCopyButtonAvailable(copyBtn, available) {
    if (!copyBtn) return;
    copyBtn.hidden = false;
    copyBtn.disabled = !available;
    if (available) {
      copyBtn.removeAttribute("data-unavailable");
      copyBtn.removeAttribute("aria-hidden");
      copyBtn.tabIndex = 0;
    } else {
      copyBtn.dataset.unavailable = "true";
      copyBtn.setAttribute("aria-hidden", "true");
      copyBtn.tabIndex = -1;
    }
  }
  function clearCatEgressProxyWarmupTimer() {
    clearTimeout(workspaceState.catEgressProxyWarmupTimer);
    workspaceState.catEgressProxyWarmupTimer = 0;
  }
  function resolveCatActiveStandardRegionLabel() {
    const res = workspaceState.catEgressRegionsState;
    if (!res?.ok || !res.enabled || !Array.isArray(res.regions) || res.regions.length === 0) {
      return "";
    }
    const defId = String(res.default_region || "").trim();
    const chosen = defId && res.regions.find((r) => r && r.id === defId) || res.regions[0];
    if (!chosen) return "";
    return formatCatEgressRegionLabel(chosen.id) || sanitizeCatRegionText(String(chosen.label || chosen.id || "")).toUpperCase();
  }
  function renderCatRelayRegionsPills(res) {
    workspaceState.catEgressRegionsState = res || null;
    const row = $("#cat-egress-regions-row");
    const pills = $("#cat-relay-regions-pills");
    if (!pills) return;
    pills.replaceChildren();
    const syncStandardTitle = () => {
      if (workspaceState.catEgressProfile?.mode === "wss_relay" || workspaceState.catEgressProfile?.mode === "standard" || workspaceState.catEgressProfile?.mode === "anytls" || workspaceState.catEgressProfile?.mode === "suspended" || workspaceState.catEgressProfile?.mode === "offline") {
        renderCatEgressProfile(workspaceState.catEgressProfile);
      }
    };
    if (!res || !res.ok && !res.configured) {
      if (row) row.hidden = true;
      syncStandardTitle();
      return;
    }
    if (!res.ok) {
      if (row) row.hidden = false;
      const span = Object.assign(document.createElement("span"), {
        className: "cat-region-empty is-error",
        textContent: "节点列表暂不可用"
      });
      pills.append(span);
      syncStandardTitle();
      return;
    }
    const regions = Array.isArray(res.regions) ? res.regions : [];
    if (!res.enabled || regions.length === 0) {
      if (row) row.hidden = false;
      const span = Object.assign(document.createElement("span"), {
        className: "cat-region-empty",
        textContent: "暂无在线节点"
      });
      pills.append(span);
      syncStandardTitle();
      return;
    }
    if (row) row.hidden = false;
    for (const region of regions) {
      const isDefault = Boolean(res.default_region && region.id === res.default_region);
      const pill = document.createElement("span");
      pill.className = "cat-region-pill" + (isDefault ? " is-default" : "");
      const rawLabel = formatCatEgressRegionLabel(region.id) || sanitizeCatRegionText(String(region.label || region.id || ""));
      pill.textContent = rawLabel.replace(
        /\(([a-z]{2,4})\)/g,
        (_, code) => "(" + code.toUpperCase() + ")"
      );
      pills.append(pill);
    }
    syncStandardTitle();
  }
  async function probeCatRelaySettingsRegions(explicitGateway = "", {
    preservePillsWhileLoading = false,
    preserveOnError = false
  } = {}) {
    if (!workspaceState.token) return null;
    const loadSeq = workspaceState.catRelayLoadSeq;
    const probeSeq = ++workspaceState.catEgressRegionsSeq;
    const reqToken = workspaceState.token;
    const isCurrent = () => loadSeq === workspaceState.catRelayLoadSeq && probeSeq === workspaceState.catEgressRegionsSeq && workspaceState.token === reqToken;
    const probeBtn = $("#cat-relay-probe-regions");
    const row = $("#cat-egress-regions-row");
    const pills = $("#cat-relay-regions-pills");
    const hasRenderedPills = Boolean(pills?.querySelector(".cat-region-pill"));
    if (probeBtn) {
      probeBtn.disabled = true;
      probeBtn.classList.add("is-spinning");
    }
    if (pills && !preservePillsWhileLoading && !hasRenderedPills) {
      if (row) row.hidden = false;
      pills.replaceChildren(
        Object.assign(document.createElement("span"), {
          className: "cat-region-empty",
          textContent: "正在检测在线区域…"
        })
      );
    } else if (pills && row && !hasRenderedPills && pills.children.length === 0) {
      row.hidden = false;
      pills.replaceChildren(
        Object.assign(document.createElement("span"), {
          className: "cat-region-empty",
          textContent: "—"
        })
      );
    }
    try {
      const gw = explicitGateway.trim();
      const query = gw ? "?gateway_url=" + encodeURIComponent(gw) : "";
      const res = await api("/api/cat-relay/regions" + query);
      if (!isCurrent()) return null;
      if (preserveOnError && !res?.ok && workspaceState.catEgressRegionsState?.ok) {
        return workspaceState.catEgressRegionsState;
      }
      if (res && (res.ok || !res.configured)) {
        workspaceState.catEgressRegionsAt = Date.now();
      }
      renderCatRelayRegionsPills(res);
      return res;
    } catch (error) {
      if (!isCurrent()) return null;
      if (preserveOnError && workspaceState.catEgressRegionsState?.ok) {
        return workspaceState.catEgressRegionsState;
      }
      renderCatRelayRegionsPills({ ok: false, configured: true, error: getErrorMessage(error) });
      return null;
    } finally {
      if (probeSeq === workspaceState.catEgressRegionsSeq && probeBtn) {
        probeBtn.disabled = false;
        probeBtn.classList.remove("is-spinning");
      }
    }
  }
  function setStandaloneProxyStateBadge(tone, text) {
    const badge = $("#cat-egress-proxy-badge");
    if (!badge) return;
    badge.dataset.tone = tone;
    const textEl = badge.querySelector(".egress-proxy-state-text");
    if (textEl) textEl.textContent = text;
    else badge.textContent = text;
  }
  function renderStandaloneEgressProxyStatus(status) {
    workspaceState.catEgressProxyStatus = status || null;
    const urlEl = $("#cat-egress-proxy-url");
    const copyBtn = $("#cat-egress-proxy-copy");
    if (!$("#cat-egress-proxy-badge")) return;
    if (isRemoteTarget()) {
      clearCatEgressProxyWarmupTimer();
      setStandaloneProxyStateBadge("muted", "远程节点");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setStandaloneProxyCopyButtonAvailable(copyBtn, false);
      return;
    }
    if (status?._error) {
      clearCatEgressProxyWarmupTimer();
      setStandaloneProxyStateBadge("warn", "暂不可用");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setStandaloneProxyCopyButtonAvailable(copyBtn, false);
      return;
    }
    const proxyUrl = typeof status?.proxy_url === "string" ? status.proxy_url.trim() : "";
    const starting = Boolean(status?.starting);
    if (proxyUrl) {
      clearCatEgressProxyWarmupTimer();
      workspaceState.catEgressProxyWarmupAttempts = 0;
      setStandaloneProxyStateBadge("ok", "运行中");
      if (urlEl) {
        urlEl.textContent = proxyUrl;
        urlEl.hidden = false;
      }
      setStandaloneProxyCopyButtonAvailable(copyBtn, true);
    } else if (starting) {
      setStandaloneProxyStateBadge("info", "启动中");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setStandaloneProxyCopyButtonAvailable(copyBtn, false);
      const maxAttempts = workspaceState.currentPage === "egress" ? 10 : 6;
      if (!embedded && workspaceState.token && !document.hidden && !workspaceState.workspaceHidden && workspaceState.catEgressProxyWarmupAttempts < maxAttempts && !workspaceState.catEgressProxyWarmupTimer) {
        const delayMs = Math.min(2500, 1200 + workspaceState.catEgressProxyWarmupAttempts * 300);
        workspaceState.catEgressProxyWarmupAttempts += 1;
        workspaceState.catEgressProxyWarmupTimer = window.setTimeout(() => {
          workspaceState.catEgressProxyWarmupTimer = 0;
          if (!embedded && workspaceState.token && !document.hidden && !workspaceState.workspaceHidden && !isRemoteTarget()) {
            void loadStandaloneEgressProxyStatus();
          }
        }, delayMs);
      }
    } else {
      clearCatEgressProxyWarmupTimer();
      setStandaloneProxyStateBadge("idle", "未启动");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setStandaloneProxyCopyButtonAvailable(copyBtn, false);
    }
  }
  async function loadStandaloneEgressProxyStatus() {
    if (!workspaceState.token || isRemoteTarget()) {
      workspaceState.catEgressProxyAt = workspaceState.token ? Date.now() : 0;
      renderStandaloneEgressProxyStatus(null);
      return null;
    }
    const loadSeq = workspaceState.catRelayLoadSeq;
    const proxySeq = ++workspaceState.catEgressProxySeq;
    const reqToken = workspaceState.token;
    workspaceState.catEgressProxyInFlight = true;
    try {
      const res = await api("/api/terminal/proxy-status");
      if (loadSeq !== workspaceState.catRelayLoadSeq || proxySeq !== workspaceState.catEgressProxySeq || workspaceState.token !== reqToken) {
        return null;
      }
      const proxyUrl = typeof res?.proxy_url === "string" ? res.proxy_url.trim() : "";
      workspaceState.catEgressProxyAt = !res?.starting || Boolean(proxyUrl) ? Date.now() : 0;
      renderStandaloneEgressProxyStatus(res);
      return res;
    } catch {
      if (loadSeq !== workspaceState.catRelayLoadSeq || proxySeq !== workspaceState.catEgressProxySeq) {
        return null;
      }
      workspaceState.catEgressProxyAt = 0;
      renderStandaloneEgressProxyStatus({ _error: true });
      return null;
    } finally {
      if (proxySeq === workspaceState.catEgressProxySeq) {
        workspaceState.catEgressProxyInFlight = false;
      }
    }
  }
  function readStandaloneTerminalDefaultProxy() {
    try {
      const raw = localStorage.getItem("modelcat.terminal.defaultProxy");
      if (raw === "1" || raw === "true") return true;
      if (raw === "0" || raw === "false") return false;
      const legacyUse = localStorage.getItem("modelcat.launcher.useFixedEgress");
      if (legacyUse === "1" || legacyUse === "true") return true;
      if (legacyUse === "0" || legacyUse === "false") return false;
      const legacyEmbedded = localStorage.getItem("modelcat.launcher.embeddedProxy");
      if (legacyEmbedded === "1" || legacyEmbedded === "true") return true;
    } catch {
    }
    return false;
  }

  // workspace/egress.ts
  var CAT_EGRESS_AUTO_CHECK_TTL_MS = 6e4;
  var CAT_EGRESS_PREWARM_TTL_MS = 6e4;
  var CAT_EGRESS_POLL_INTERVAL_MS = 3e4;
  function resetCatEgressPrewarmCache() {
    workspaceState.catEgressPrewarmToken = "";
    workspaceState.catEgressPrewarmSeq++;
    workspaceState.catEgressPrewarmInFlight = false;
    workspaceState.catEgressProfileAt = 0;
    workspaceState.catEgressRegionsAt = 0;
    workspaceState.catEgressProxyAt = 0;
  }
  function isCatEgressProfileFresh() {
    return workspaceState.catEgressProfile !== null && workspaceState.catEgressProfileAt > 0 && Date.now() - workspaceState.catEgressProfileAt < CAT_EGRESS_PREWARM_TTL_MS;
  }
  function isCatEgressRegionsFresh() {
    return workspaceState.catEgressRegionsState !== null && workspaceState.catEgressRegionsAt > 0 && Date.now() - workspaceState.catEgressRegionsAt < CAT_EGRESS_PREWARM_TTL_MS;
  }
  function isCatEgressProxyFresh() {
    if (workspaceState.catEgressProxyAt <= 0) return false;
    if (isRemoteTarget()) return true;
    return !workspaceState.catEgressProxyStatus?.starting && Date.now() - workspaceState.catEgressProxyAt < CAT_EGRESS_PREWARM_TTL_MS;
  }
  function isCatEgressPrewarmFresh() {
    if (!workspaceState.token || !workspaceState.catRelayLoaded || !workspaceState.catRelaySettingsState) {
      return false;
    }
    if (workspaceState.catEgressPrewarmToken !== workspaceState.token) return false;
    if (!isCatEgressProfileFresh() || !isCatEgressProxyFresh()) return false;
    if (workspaceState.catRelaySettingsState.ready && !isCatEgressRegionsFresh()) return false;
    return true;
  }
  function resolveCatEgressRegionKey() {
    return String(
      workspaceState.catEgressProfile?.region || workspaceState.catEgressRegionsState?.default_region || ""
    ).trim().toLowerCase();
  }
  function catEgressCheckFingerprint(cfg = workspaceState.catRelaySettingsState) {
    return [
      location.origin + (window.MODELCAT_BASE_PATH || ""),
      String(cfg?.effective_gateway_url || cfg?.gateway_url || "").trim(),
      String(cfg?.token_source || "").trim(),
      String(cfg?.api_key_masked || "").trim(),
      String(cfg?.bound_node_id || "").trim(),
      cfg?.ready ? "1" : "0"
    ].join("|");
  }
  function isCatEgressCheckFresh() {
    return Boolean(workspaceState.catEgressLastCheckText) && workspaceState.catEgressLastCheckTone === "ok" && workspaceState.catEgressLastCheckAt > 0 && Date.now() - workspaceState.catEgressLastCheckAt < CAT_EGRESS_AUTO_CHECK_TTL_MS && resolveCatEgressRegionKey() === workspaceState.catEgressLastCheckRegion && catEgressCheckFingerprint() === workspaceState.catEgressLastCheckFingerprint;
  }
  function clearCatEgressCheckState() {
    workspaceState.catEgressCheckSeq++;
    workspaceState.catEgressChecking = false;
    workspaceState.catEgressLastCheckAt = 0;
    workspaceState.catEgressLastCheckRegion = "";
    workspaceState.catEgressLastCheckFingerprint = "";
    setCatEgressCheckLine("");
    updateCatEgressCheckButton();
  }
  function stopCatEgressPoll() {
    if (workspaceState.catEgressPollTimer) {
      clearInterval(workspaceState.catEgressPollTimer);
      workspaceState.catEgressPollTimer = 0;
    }
  }
  function shouldPollCatEgress() {
    return workspaceState.currentPage === "egress" && !document.hidden && !workspaceState.workspaceHidden && Boolean(workspaceState.token) && Boolean(workspaceState.catRelaySettingsState?.ready) && !workspaceState.catRelaySettingsBusy;
  }
  async function pollCatEgressProfileOnce() {
    if (workspaceState.catEgressPollInFlight || !shouldPollCatEgress()) return;
    const gw = (workspaceState.catRelaySettingsState?.gateway_url || "").trim();
    workspaceState.catEgressPollInFlight = true;
    try {
      await probeCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: true });
    } finally {
      workspaceState.catEgressPollInFlight = false;
    }
  }
  function syncCatEgressPoll() {
    if (!shouldPollCatEgress()) {
      stopCatEgressPoll();
      return;
    }
    if (!workspaceState.catEgressPollTimer) {
      workspaceState.catEgressPollTimer = window.setInterval(() => {
        if (!shouldPollCatEgress()) {
          stopCatEgressPoll();
          return;
        }
        void pollCatEgressProfileOnce();
      }, CAT_EGRESS_POLL_INTERVAL_MS);
    }
  }
  function setCatEgressCheckLine(textOrParts, tone = "") {
    const parts = Array.isArray(textOrParts) ? textOrParts.map((item) => String(item || "").trim()).filter(Boolean) : [];
    workspaceState.catEgressLastCheckParts = parts;
    workspaceState.catEgressLastCheckText = Array.isArray(textOrParts) ? parts.join(" ") : String(textOrParts || "").trim();
    workspaceState.catEgressLastCheckTone = tone || "";
    const el = $("#cat-egress-seat-check");
    if (!el) return;
    if (!workspaceState.catEgressLastCheckText) {
      const mode = workspaceState.catEgressProfile?.mode || "idle";
      const canCheck = mode === "anytls" || mode === "wss_relay" || mode === "standard";
      el.textContent = canCheck ? workspaceState.catEgressChecking ? "正在检测出口…" : "待检测" : "—";
      el.dataset.tone = "muted";
      return;
    }
    if (workspaceState.catEgressLastCheckParts.length > 0) {
      renderCatEgressMetaItems(el, workspaceState.catEgressLastCheckParts);
    } else {
      el.textContent = workspaceState.catEgressLastCheckText;
    }
    if (workspaceState.catEgressLastCheckTone) {
      el.dataset.tone = workspaceState.catEgressLastCheckTone;
    } else {
      el.removeAttribute("data-tone");
    }
  }
  function setCatEgressConflictNote(text) {
    const el = $("#cat-egress-seat-conflict");
    if (!el) return;
    const clean = String(text || "").trim();
    el.textContent = clean;
    el.hidden = !clean;
  }
  function setCatEgressAlert(text = "", showGotoNet = false, tone = "muted", { actionLabel = "", actionHref = "" } = {}) {
    const bar = $("#cat-egress-alert-bar");
    const summary = $("#cat-egress-seat-summary");
    const gotoNet = $("#cat-egress-goto-network");
    const actionLink = $("#cat-egress-action-link");
    const clean = String(text || "").trim();
    const cleanAction = String(actionLabel || "").trim();
    if (summary) summary.textContent = clean;
    if (gotoNet) gotoNet.hidden = !showGotoNet;
    if (actionLink) {
      if (cleanAction && actionHref) {
        actionLink.textContent = cleanAction;
        actionLink.href = actionHref;
        actionLink.hidden = false;
      } else {
        actionLink.textContent = "";
        actionLink.hidden = true;
      }
    }
    if (bar) {
      bar.dataset.tone = tone;
      bar.hidden = !clean && !showGotoNet && !(cleanAction && actionHref);
    }
  }
  function updateCatEgressCheckButton() {
    const btn = $("#cat-egress-seat-check-btn");
    if (!btn) return;
    const ready = Boolean(workspaceState.token && workspaceState.catRelaySettingsState?.ready);
    btn.disabled = !ready || workspaceState.catRelaySettingsBusy || workspaceState.catEgressChecking;
    btn.classList.toggle("is-spinning", Boolean(workspaceState.catEgressChecking));
    const label = workspaceState.catEgressChecking ? "正在检测出口…" : "重新检测出口";
    btn.title = label;
    btn.setAttribute("aria-label", label);
    window.modelcatVisuals?.setIcon?.(btn, "refresh");
  }
  function renderCatEgressProfile(profile) {
    const panel = $("#cat-egress-panel");
    const row = $("#cat-egress-seat-row");
    const titleEl = $("#cat-egress-title");
    const dotEl = $("#cat-egress-status-dot");
    const badge = $("#cat-egress-seat-badge");
    const manageLink = $("#cat-egress-manage-link");
    const telemetryWrap = $("#cat-egress-telemetry-wrap");
    const telemetryEl = $("#cat-egress-telemetry");
    const telemetryAction = $("#cat-egress-telemetry-action");
    workspaceState.catEgressProfile = profile || null;
    const egressUrl = resolveCatEgressGatewayBase() + "/market?view=buyer&tab=egress";
    if (!row || !badge) {
      if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
      return;
    }
    if (!profile) {
      if (panel) panel.dataset.mode = "idle";
      row.dataset.mode = "idle";
      if (titleEl) titleEl.textContent = "固定出口";
      if (dotEl) dotEl.dataset.tone = "idle";
      badge.dataset.tone = "idle";
      badge.textContent = "未连接";
      if (manageLink) manageLink.textContent = "管理 ↗";
      if (telemetryWrap) telemetryWrap.hidden = true;
      if (telemetryEl) {
        telemetryEl.textContent = "";
        telemetryEl.removeAttribute("data-tone");
        telemetryEl.hidden = true;
      }
      if (telemetryAction) telemetryAction.hidden = true;
      renderCatEgressTraffic(null);
      setCatEgressAlert("配置 CAT API Key 后自动启用固定出口", true, "muted");
      clearCatEgressCheckState();
      setCatEgressConflictNote("");
      updateCatEgressCheckButton();
      if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
      return;
    }
    const mode = String(profile.mode || (profile.ok ? "standard" : "error"));
    if (panel) panel.dataset.mode = mode;
    row.dataset.mode = mode;
    if (manageLink) {
      manageLink.href = egressUrl;
      manageLink.textContent = mode === "wss_relay" || mode === "standard" ? "查看出口方案 ↗" : "管理 ↗";
    }
    let telemetryParts = [];
    if (mode === "anytls") {
      const ready = profile.singbox_ready !== false;
      const tierBase = resolveCatEgressTierBadgeBase(profile.tier);
      const regionLabel = formatCatEgressRegionLabel(profile.region) || tierBase;
      if (titleEl) titleEl.textContent = regionLabel;
      if (dotEl) dotEl.dataset.tone = ready ? "ok" : "warn";
      badge.dataset.tone = ready ? "ok" : "warn";
      badge.textContent = ready ? tierBase : tierBase + "（未就绪）";
      telemetryParts = formatCatEgressTelemetrySummary(profile);
      setCatEgressAlert(
        ready ? "" : "未检测到内置出口引擎，请更新或重新安装客户端后再试",
        false,
        "warn"
      );
    } else if (mode === "suspended") {
      const info = classifyCatSuspendedEgress(profile.error_code);
      const regionLabel = formatCatEgressRegionLabel(profile.region) || "固定出口";
      if (titleEl) titleEl.textContent = info.kind === "no_seat" ? "固定出口" : regionLabel;
      if (dotEl) dotEl.dataset.tone = info.dotTone;
      badge.dataset.tone = info.badgeTone;
      badge.textContent = info.badge;
      const alertMsg = info.kind === "no_seat" ? info.defaultMessage : profile.error || info.defaultMessage;
      setCatEgressAlert(alertMsg, false, info.alertTone, {
        actionLabel: info.actionLabel,
        actionHref: egressUrl
      });
    } else if (mode === "offline") {
      const regionLabel = formatCatEgressRegionLabel(profile.region) || "固定出口";
      if (titleEl) titleEl.textContent = regionLabel;
      if (dotEl) dotEl.dataset.tone = "error";
      badge.dataset.tone = "error";
      badge.textContent = "节点不可用";
      setCatEgressAlert(
        profile.error || "专属出口节点当前不可达，已阻断直连以保持固定出口",
        false,
        "error"
      );
    } else if (mode === "wss_relay" || mode === "standard") {
      const activeRegion = resolveCatActiveStandardRegionLabel();
      if (titleEl) titleEl.textContent = activeRegion || "标准出口";
      if (dotEl) dotEl.dataset.tone = "ok";
      badge.dataset.tone = "info";
      badge.textContent = "标准出口";
      setCatEgressAlert("", false);
    } else if (mode === "unconfigured") {
      if (titleEl) titleEl.textContent = "固定出口";
      if (dotEl) dotEl.dataset.tone = "idle";
      badge.dataset.tone = "idle";
      badge.textContent = "未连接";
      setCatEgressAlert("配置 CAT API Key 后自动启用固定出口", true, "muted");
    } else {
      if (titleEl) titleEl.textContent = "固定出口";
      if (dotEl) dotEl.dataset.tone = "error";
      badge.dataset.tone = "error";
      badge.textContent = "连接异常";
      setCatEgressAlert(profile.error || "暂时无法读取固定出口状态", false, "error");
    }
    const trafficVisible = renderCatEgressTraffic(profile);
    const expiryState = computeCatEgressExpiryState(profile.expires_at);
    const showLegacyTelemetry = !trafficVisible && telemetryParts.length > 0;
    const showLegacyRenewal = showLegacyTelemetry && mode === "anytls" && expiryState.expiringSoon;
    if (telemetryWrap) telemetryWrap.hidden = !showLegacyTelemetry;
    if (telemetryEl) {
      if (showLegacyTelemetry) {
        renderCatEgressMetaItems(telemetryEl, telemetryParts);
      } else {
        telemetryEl.replaceChildren();
      }
      telemetryEl.hidden = !showLegacyTelemetry;
      if (showLegacyRenewal) telemetryEl.dataset.tone = "warn";
      else telemetryEl.removeAttribute("data-tone");
    }
    if (telemetryAction) {
      telemetryAction.href = egressUrl;
      telemetryAction.hidden = !showLegacyRenewal;
    }
    if (mode !== "anytls" && mode !== "wss_relay" && mode !== "standard") {
      clearCatEgressCheckState();
    } else if (!workspaceState.catEgressLastCheckText) {
      setCatEgressCheckLine("");
    }
    setCatEgressConflictNote(profile.tun_conflict || "");
    updateCatEgressCheckButton();
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
  }
  async function probeCatRelayProfile(explicitGateway = "", {
    silent = false,
    fresh = false,
    preserveOnError = false
  } = {}) {
    if (!workspaceState.token) return null;
    const loadSeq = workspaceState.catRelayLoadSeq;
    const seq = ++workspaceState.catEgressProfileSeq;
    const reqToken = workspaceState.token;
    const startFingerprint = catEgressCheckFingerprint();
    const isCurrent = () => loadSeq === workspaceState.catRelayLoadSeq && seq === workspaceState.catEgressProfileSeq && workspaceState.token === reqToken && catEgressCheckFingerprint() === startFingerprint;
    workspaceState.catEgressProfileInFlight = true;
    if (!silent && !workspaceState.catEgressProfile) {
      const badge = $("#cat-egress-seat-badge");
      if (badge) {
        badge.dataset.tone = "idle";
        badge.textContent = "读取中…";
      }
      if (!workspaceState.catEgressLastCheckText) {
        setCatEgressCheckLine("");
      }
    }
    try {
      const gw = explicitGateway.trim();
      const params = new URLSearchParams();
      if (gw) params.set("gateway_url", gw);
      if (fresh) params.set("fresh", "true");
      const qs = params.toString();
      const res = await api("/api/cat-relay/profile" + (qs ? "?" + qs : ""));
      if (!isCurrent()) return null;
      if (preserveOnError && !res?.ok && res?.mode === "error" && workspaceState.catEgressProfile?.ok) {
        return workspaceState.catEgressProfile;
      }
      if (res && (res.ok || res.mode === "suspended" || res.mode === "offline" || res.mode === "unconfigured")) {
        workspaceState.catEgressProfileAt = Date.now();
      }
      renderCatEgressProfile(res);
      return res;
    } catch (error) {
      if (!isCurrent()) return null;
      if (preserveOnError && workspaceState.catEgressProfile?.ok) {
        return workspaceState.catEgressProfile;
      }
      const errProfile = {
        ok: false,
        mode: "error",
        error: getErrorMessage(error)
      };
      renderCatEgressProfile(errProfile);
      return errProfile;
    } finally {
      if (seq === workspaceState.catEgressProfileSeq) {
        workspaceState.catEgressProfileInFlight = false;
      }
    }
  }
  function maybeAutoProbeCatEgress({
    force = false,
    allowBackground = false
  } = {}) {
    if (!allowBackground && workspaceState.currentPage !== "egress") return;
    if (!workspaceState.token || workspaceState.catRelaySettingsBusy || workspaceState.catEgressChecking) {
      return;
    }
    if (!workspaceState.catRelaySettingsState?.ready) return;
    const mode = workspaceState.catEgressProfile?.mode || "";
    if (mode !== "anytls" && mode !== "wss_relay" && mode !== "standard") return;
    const pendingKey = $("#cat-relay-key-input")?.value.trim() || "";
    if (pendingKey) return;
    const activeRegion = resolveCatEgressRegionKey();
    const activeFingerprint = catEgressCheckFingerprint();
    const fresh = isCatEgressCheckFresh();
    if (!force && fresh) return;
    if (!fresh && (workspaceState.catEgressLastCheckRegion && activeRegion !== workspaceState.catEgressLastCheckRegion || workspaceState.catEgressLastCheckFingerprint && activeFingerprint !== workspaceState.catEgressLastCheckFingerprint)) {
      clearCatEgressCheckState();
    }
    void runCatEgressCheck({ silent: true, skipPrefetch: true });
  }
  async function runCatEgressCheck({
    silent = false,
    skipPrefetch = false
  } = {}) {
    if (!workspaceState.token || workspaceState.catRelaySettingsBusy || workspaceState.catEgressChecking) {
      return;
    }
    const pendingKey = $("#cat-relay-key-input")?.value.trim() || "";
    if (pendingKey) {
      if (silent) return;
      if (workspaceState.currentPage !== "network") showPage("network", true);
      setCatRelaySaveStatus("请先点击「保存配置」保存新 CAT API Key 后再检测出口", "warn");
      $("#cat-relay-save-btn")?.focus();
      return;
    }
    const loadSeq = workspaceState.catRelayLoadSeq;
    const checkSeq = ++workspaceState.catEgressCheckSeq;
    const reqToken = workspaceState.token;
    let startFingerprint = catEgressCheckFingerprint();
    const isCurrent = () => loadSeq === workspaceState.catRelayLoadSeq && checkSeq === workspaceState.catEgressCheckSeq && workspaceState.token === reqToken && catEgressCheckFingerprint() === startFingerprint;
    workspaceState.catEgressChecking = true;
    updateCatEgressCheckButton();
    if (!workspaceState.catEgressLastCheckText) {
      setCatEgressCheckLine("正在检测出口…", "muted");
    }
    let completedCurrent = false;
    try {
      const gw = (workspaceState.catRelaySettingsState?.gateway_url || "").trim();
      if (!skipPrefetch) {
        await Promise.all([
          probeCatRelaySettingsRegions(gw, {
            preservePillsWhileLoading: true,
            preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok)
          }),
          probeCatRelayProfile(gw, {
            silent: true,
            fresh: true,
            preserveOnError: Boolean(workspaceState.catEgressProfile?.ok)
          })
        ]);
        if (loadSeq !== workspaceState.catRelayLoadSeq || checkSeq !== workspaceState.catEgressCheckSeq || workspaceState.token !== reqToken) {
          return;
        }
        startFingerprint = catEgressCheckFingerprint();
      }
      const payload = {};
      const region = String(workspaceState.catEgressProfile?.region || "").trim();
      if (region) payload.region = region;
      if (gw) payload.gateway_url = gw;
      const res = await api("/api/cat-relay/check", payload);
      if (!isCurrent()) return;
      completedCurrent = true;
      if (res?.tun_conflict) setCatEgressConflictNote(res.tun_conflict);
      if (res?.ok) {
        const loc = formatCatEgressRegionLabel(res.egress_loc) || String(res.egress_loc || "");
        const latency = Number.isFinite(Number(res.latency_ms)) ? Math.round(Number(res.latency_ms)) + " ms" : "";
        const parts = [res.egress_ip || "", loc, latency].filter(Boolean);
        workspaceState.catEgressLastCheckAt = Date.now();
        workspaceState.catEgressLastCheckRegion = resolveCatEgressRegionKey();
        workspaceState.catEgressLastCheckFingerprint = startFingerprint;
        setCatEgressCheckLine(parts.length ? parts : "固定出口连通正常", "ok");
      } else {
        if (res?.mode === "suspended" || res?.mode === "offline") {
          renderCatEgressProfile({ ...workspaceState.catEgressProfile || {}, ...res });
        }
        workspaceState.catEgressLastCheckAt = 0;
        workspaceState.catEgressLastCheckFingerprint = "";
        setCatEgressCheckLine("检测未通过：" + (res?.error || "无法连通固定出口节点"), "error");
      }
    } catch (error) {
      if (!isCurrent()) return;
      completedCurrent = true;
      workspaceState.catEgressLastCheckAt = 0;
      workspaceState.catEgressLastCheckFingerprint = "";
      setCatEgressCheckLine("检测失败：" + getErrorMessage(error), "error");
    } finally {
      if (checkSeq === workspaceState.catEgressCheckSeq) {
        workspaceState.catEgressChecking = false;
        if (!completedCurrent && workspaceState.catEgressLastCheckText === "正在检测出口…") {
          setCatEgressCheckLine("");
        }
        updateCatEgressCheckButton();
        if (!completedCurrent && workspaceState.token === reqToken && workspaceState.catRelayLoaded && !workspaceState.catRelayLoading && workspaceState.currentPage === "egress") {
          maybeAutoProbeCatEgress();
        } else if (completedCurrent && workspaceState.token && (!isCatEgressProxyFresh() || !silent) && !workspaceState.catEgressProxyInFlight) {
          void loadStandaloneEgressProxyStatus();
        }
      }
    }
  }
  async function loadCatRelaySettings(probeRegions = true, {
    silent = false,
    backgroundPrewarm = false
  } = {}) {
    if (!workspaceState.token) return;
    const seq = ++workspaceState.catRelayLoadSeq;
    const reqToken = workspaceState.token;
    const prewarmSeq = backgroundPrewarm ? ++workspaceState.catEgressPrewarmSeq : 0;
    workspaceState.catRelayLoading = true;
    if (backgroundPrewarm) {
      workspaceState.catEgressPrewarmToken = reqToken;
      workspaceState.catEgressPrewarmInFlight = true;
    }
    const prevConfigFingerprint = workspaceState.catRelayConfigFingerprint;
    const prevCheckFingerprint = workspaceState.catEgressLastCheckFingerprint;
    if (probeRegions && !workspaceState.catEgressProfile && (workspaceState.currentPage === "egress" || backgroundPrewarm)) {
      renderCatEgressTraffic(null, { pending: true });
      const regionsRow = $("#cat-egress-regions-row");
      const pills = $("#cat-relay-regions-pills");
      if (regionsRow && pills && pills.children.length === 0) {
        regionsRow.hidden = false;
        pills.replaceChildren(
          Object.assign(document.createElement("span"), {
            className: "cat-region-empty",
            textContent: "—"
          })
        );
      }
    }
    try {
      const cfg = await api("/api/cat-relay/config");
      if (seq !== workspaceState.catRelayLoadSeq || workspaceState.token !== reqToken) return;
      renderCatRelayConfigCard(cfg);
      workspaceState.catRelayLoaded = true;
      workspaceState.catEgressPrewarmToken = reqToken;
      updateCatEgressCheckButton();
      const nextFingerprint = catEgressCheckFingerprint(cfg);
      const configChanged = Boolean(prevConfigFingerprint) && prevConfigFingerprint !== nextFingerprint || Boolean(prevCheckFingerprint) && prevCheckFingerprint !== nextFingerprint;
      workspaceState.catRelayConfigFingerprint = nextFingerprint;
      if (configChanged) {
        clearCatEgressCheckState();
        workspaceState.catEgressProfileAt = 0;
        workspaceState.catEgressRegionsAt = 0;
      }
      const silentRefresh = Boolean(
        (silent || backgroundPrewarm) && !configChanged && workspaceState.catEgressProfile
      );
      const summaryPromise = loadCatAccountSummary();
      const shouldProbeProxy = !embedded && (workspaceState.currentPage === "egress" || backgroundPrewarm) && (configChanged || !isCatEgressProxyFresh()) && !workspaceState.catEgressProxyInFlight;
      const proxyPromise = shouldProbeProxy ? loadStandaloneEgressProxyStatus() : Promise.resolve(workspaceState.catEgressProxyStatus);
      if (probeRegions) {
        if (cfg.ready) {
          if (!workspaceState.catEgressProfile) {
            renderCatEgressTraffic(null, { pending: true });
          }
          const needRegions = configChanged || !isCatEgressRegionsFresh();
          const needProfile = configChanged || !isCatEgressProfileFresh() || workspaceState.currentPage === "egress" && !backgroundPrewarm && !silentRefresh;
          await Promise.all([
            needRegions ? probeCatRelaySettingsRegions("", {
              preservePillsWhileLoading: Boolean(workspaceState.catEgressRegionsState) || silentRefresh || backgroundPrewarm,
              preserveOnError: Boolean(workspaceState.catEgressRegionsState?.ok)
            }) : Promise.resolve(workspaceState.catEgressRegionsState),
            needProfile ? probeCatRelayProfile("", {
              silent: silentRefresh || backgroundPrewarm || Boolean(workspaceState.catEgressProfile),
              fresh: workspaceState.currentPage === "egress" && !backgroundPrewarm,
              preserveOnError: Boolean(workspaceState.catEgressProfile?.ok)
            }) : Promise.resolve(workspaceState.catEgressProfile),
            summaryPromise,
            proxyPromise
          ]);
          if (seq === workspaceState.catRelayLoadSeq && workspaceState.token === reqToken) {
            const activeRegion = resolveCatEgressRegionKey();
            if (workspaceState.catEgressLastCheckRegion && activeRegion !== workspaceState.catEgressLastCheckRegion) {
              clearCatEgressCheckState();
            }
            syncCatEgressPoll();
            if (workspaceState.currentPage === "egress" || backgroundPrewarm && !embedded) {
              maybeAutoProbeCatEgress({
                allowBackground: backgroundPrewarm && !embedded
              });
            }
          }
        } else {
          stopCatEgressPoll();
          renderCatRelayRegionsPills({
            ok: false,
            configured: false,
            error: "尚未配置全局 CAT 凭据"
          });
          renderCatEgressProfile({
            ok: false,
            mode: "unconfigured",
            error: "尚未配置全局 CAT API Key"
          });
          workspaceState.catEgressProfileAt = Date.now();
          workspaceState.catEgressRegionsAt = Date.now();
          await Promise.all([summaryPromise, proxyPromise]);
        }
      } else {
        await Promise.all([summaryPromise, proxyPromise]);
      }
    } catch (error) {
      if (seq !== workspaceState.catRelayLoadSeq) return;
      workspaceState.catEgressPrewarmToken = "";
      if (!workspaceState.catEgressProfile) {
        renderCatEgressTraffic(null);
        const regionsRow = $("#cat-egress-regions-row");
        const pills = $("#cat-relay-regions-pills");
        if (regionsRow && pills && !pills.querySelector(".cat-region-pill")) {
          regionsRow.hidden = true;
          pills.replaceChildren();
        }
      }
      const badge = $("#cat-relay-status-badge");
      if (badge) window.modelcatVisuals?.stateBadge(badge, "offline", "读取失败");
      if (!backgroundPrewarm) {
        const statusEl = $("#cat-relay-save-status");
        const msg = getErrorMessage(error);
        if (statusEl) statusEl.textContent = msg;
        if (workspaceState.currentPage === "remote") {
          setCatAccountStatus("无法读取远程访问状态：" + msg, "error");
        }
      }
    } finally {
      if (seq === workspaceState.catRelayLoadSeq) workspaceState.catRelayLoading = false;
      if (backgroundPrewarm && prewarmSeq === workspaceState.catEgressPrewarmSeq) {
        workspaceState.catEgressPrewarmInFlight = false;
      }
    }
  }
  function initEgressListeners() {
    $("#cat-egress-proxy-copy")?.addEventListener("click", (event) => {
      const urlText = $("#cat-egress-proxy-url")?.textContent?.trim() || "";
      if (!urlText) return;
      void copyButtonText(event.currentTarget, urlText);
    });
    $("#cat-egress-goto-network")?.addEventListener("click", () => {
      showPage("network", true);
      $("#cat-relay-key-input")?.focus();
    });
    $("#cat-egress-seat-check-btn")?.addEventListener("click", () => {
      void runCatEgressCheck({ silent: false });
    });
    const standaloneTermDefaultToggle = $("#cat-egress-terminal-default");
    if (standaloneTermDefaultToggle) {
      standaloneTermDefaultToggle.checked = readStandaloneTerminalDefaultProxy();
      standaloneTermDefaultToggle.addEventListener("change", () => {
        const enabled = Boolean(standaloneTermDefaultToggle.checked);
        try {
          localStorage.setItem("modelcat.terminal.defaultProxy", enabled ? "1" : "0");
        } catch {
        }
        window.modelcatLauncher?.setTerminalDefaultProxy?.(enabled);
        window.modelcatTerminal?.setTerminalDefaultProxy?.(enabled);
      });
    }
    $("#cat-egress-goto-models")?.addEventListener("click", () => {
      window.modelcatNavigation?.select("models");
    });
  }

  // workspace/cat-binding.ts
  function disarmCatNodeUnbind() {
    clearTimeout(workspaceState.catNodeUnbindTimer);
    workspaceState.catNodeUnbindTimer = 0;
    workspaceState.catNodeUnbindArmed = false;
    const unbindBtn = $("#cat-node-binding-unbind");
    if (unbindBtn) {
      unbindBtn.removeAttribute("data-armed");
      unbindBtn.textContent = "解绑";
    }
    const hint = $("#cat-node-binding-unbind-hint");
    if (hint) {
      hint.textContent = "";
      hint.removeAttribute("data-tone");
      hint.hidden = true;
    }
  }
  function parseBindingCertificateJson(rawText) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return { ok: false, empty: true, error: "" };
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return {
        ok: false,
        empty: false,
        error: "JSON 格式有误，请粘贴完整的节点绑定配置 JSON。"
      };
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, empty: false, error: "节点绑定配置必须是 JSON 对象。" };
    }
    const record = data;
    if (!["gateway_url", "node_id", "node_secret", "gateway_public_key", "currency"].every(
      (key) => typeof record[key] === "string" && String(record[key]).trim()
    )) {
      return {
        ok: false,
        empty: false,
        error: "绑定配置不完整，请从 CAT 控制台重新复制。"
      };
    }
    const cert = record;
    return {
      ok: true,
      data: cert,
      preview: [cert.gateway_url.trim(), cert.node_id.trim(), cert.currency.trim()].filter(Boolean).join(" / ")
    };
  }
  function bindingRebindWarning(candidate, currentLocal) {
    if (!candidate || !currentLocal?.bound) return "";
    const snapshotCount = Array.isArray(workspaceState.nodeSnapshot?.connections) ? workspaceState.nodeSnapshot.connections.filter((c) => c?.private_bridge_enabled).length : 0;
    const count = Math.max(Number(currentLocal.private_bridge_enabled_count || 0), snapshotCount);
    if (count <= 0) return "";
    const nextNodeId = String(candidate.node_id || "").trim();
    const prevNodeId = String(currentLocal.bound_node_id || "").trim();
    const nextGw = String(candidate.gateway_url || "").trim();
    const prevGw = String(currentLocal.bound_gateway_url || "").trim();
    if (nextNodeId !== prevNodeId || nextGw !== prevGw) {
      return `注意：更换节点将取消当前 ${count} 个模型来源的映射`;
    }
    return "";
  }
  function setCatNodeBindingPreview(text, tone = "") {
    const el = $("#cat-node-binding-preview");
    if (!el) return;
    el.textContent = String(text || "").trim();
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute("data-tone");
  }
  function syncCatAccountControlsDisabled() {
    const token = workspaceState.token;
    const refreshBtn = $("#cat-account-refresh");
    if (refreshBtn) refreshBtn.disabled = !token || workspaceState.catAccountSummaryBusy;
    const toggle = $("#cat-private-bridge-toggle");
    const bound = Boolean(workspaceState.catLocalBridgeState?.bound);
    if (toggle) toggle.disabled = !token || workspaceState.catPrivateBridgeBusy || !bound;
    const importBtn = $("#cat-node-binding-import");
    const pasteBtn = $("#cat-node-binding-paste-btn");
    if (importBtn) importBtn.disabled = !token || workspaceState.catNodeBindingBusy;
    if (pasteBtn) pasteBtn.disabled = !token || workspaceState.catNodeBindingBusy;
    const active = workspaceState.nodeSnapshot?.runtime?.active || 0;
    const unbindBtn = $("#cat-node-binding-unbind");
    if (unbindBtn) {
      if ((!bound || !token) && workspaceState.catNodeUnbindArmed) disarmCatNodeUnbind();
      unbindBtn.hidden = !bound;
      unbindBtn.disabled = !token || workspaceState.catNodeBindingBusy || !bound || active > 0;
      unbindBtn.title = active > 0 ? "请先等待当前进行中的请求完成后再解绑" : workspaceState.catNodeUnbindArmed ? "再次点击确认解绑远程访问" : "解绑远程访问并清除本机绑定";
    }
    const confirmBtn = $("#cat-node-binding-confirm");
    const cancelBtn = $("#cat-node-binding-cancel");
    const textarea = $("#cat-node-binding-textarea");
    if (confirmBtn) {
      confirmBtn.disabled = !token || workspaceState.catNodeBindingBusy || active > 0 || !workspaceState.catNodeBindingCandidate;
    }
    if (cancelBtn) cancelBtn.disabled = workspaceState.catNodeBindingBusy;
    if (textarea) textarea.disabled = !token || workspaceState.catNodeBindingBusy;
  }
  function closeCatNodeBindingPanel() {
    disarmCatNodeUnbind();
    workspaceState.catNodeBindingMode = "";
    workspaceState.catNodeBindingCandidate = null;
    const panel = $("#cat-node-binding-panel");
    const textarea = $("#cat-node-binding-textarea");
    const fileInput = $("#cat-node-binding-file");
    if (panel) panel.hidden = true;
    if (textarea) {
      textarea.value = "";
      textarea.hidden = true;
      textarea.removeAttribute("aria-invalid");
    }
    if (fileInput) fileInput.value = "";
    setCatNodeBindingPreview("");
    syncCatAccountControlsDisabled();
  }
  function renderCatLocalBridgeState(local) {
    if (!local) return;
    workspaceState.catLocalBridgeState = {
      bound: Boolean(local.bound),
      bound_node_id: local.bound_node_id || null,
      bound_gateway_url: local.bound_gateway_url || local.bound_gateway || null,
      private_bridge_paused: Boolean(local.private_bridge_paused),
      private_bridge_enabled_count: Number(local.private_bridge_enabled_count || 0)
    };
    const bridgeSummary = $("#cat-private-bridge-summary");
    const bridgeLabel = $("#cat-private-bridge-toggle-label");
    const bridgeToggle = $("#cat-private-bridge-toggle");
    const bindStatus = $("#cat-node-binding-status");
    const bound = workspaceState.catLocalBridgeState.bound;
    const paused = workspaceState.catLocalBridgeState.private_bridge_paused;
    const enabledCount = workspaceState.catLocalBridgeState.private_bridge_enabled_count;
    const gwOnline = workspaceState.nodeSnapshot?.runtime?.connection === "online";
    if (!bound) {
      if (bridgeToggle) bridgeToggle.checked = false;
      if (bridgeLabel) bridgeLabel.textContent = "未开启";
      if (bridgeSummary) {
        bridgeSummary.textContent = "请先在下方导入或粘贴节点绑定配置，再将模型来源映射到 CAT。";
      }
    } else if (paused) {
      if (bridgeToggle) bridgeToggle.checked = false;
      if (bridgeLabel) bridgeLabel.textContent = "已暂停";
      if (bridgeSummary) {
        bridgeSummary.textContent = enabledCount > 0 ? "已映射 " + enabledCount + " 个来源" : "远程访问已暂停。";
      }
    } else if (enabledCount === 0) {
      if (bridgeToggle) bridgeToggle.checked = true;
      if (bridgeLabel) bridgeLabel.textContent = gwOnline ? "已连接" : "连接中";
      if (bridgeSummary) {
        bridgeSummary.textContent = "尚未映射来源；请在「模型来源」中点击「映射到 CAT」。";
      }
    } else {
      const bridgedModels = countBridgedModels(workspaceState.nodeSnapshot);
      if (bridgeToggle) bridgeToggle.checked = true;
      if (bridgeLabel) bridgeLabel.textContent = gwOnline ? "已连接" : "连接中";
      if (bridgeSummary) {
        bridgeSummary.textContent = bridgedModels > 0 ? "已映射 " + enabledCount + " 个来源（" + bridgedModels + " 个模型）" : "已映射 " + enabledCount + " 个来源";
      }
    }
    if (bindStatus) {
      if (workspaceState.catLocalBridgeState.bound && workspaceState.catLocalBridgeState.bound_node_id) {
        bindStatus.textContent = "已绑定节点：" + workspaceState.catLocalBridgeState.bound_node_id + (workspaceState.catLocalBridgeState.bound_gateway_url ? "（" + workspaceState.catLocalBridgeState.bound_gateway_url + "）" : "");
      } else {
        bindStatus.textContent = "绑定 CAT 节点后，可在其他设备通过你的 CAT 账号远程调用本机模型";
      }
    }
    syncCatAccountControlsDisabled();
    if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
  }
  function initCatBindingListeners() {
    $("#cat-private-bridge-toggle")?.addEventListener("change", async (event) => {
      const toggle = event.currentTarget;
      if (!toggle || !workspaceState.token || workspaceState.catPrivateBridgeBusy || !workspaceState.catLocalBridgeState?.bound) {
        return;
      }
      const nextPaused = !toggle.checked;
      workspaceState.catPrivateBridgeBusy = true;
      syncCatAccountControlsDisabled();
      setCatAccountStatus(nextPaused ? "正在暂停远程访问…" : "正在恢复远程访问…");
      try {
        await api.put("/api/private-bridge/pause", { paused: nextPaused });
        if (workspaceState.catLocalBridgeState) {
          renderCatLocalBridgeState({
            ...workspaceState.catLocalBridgeState,
            private_bridge_paused: nextPaused
          });
        }
        if (workspaceState.catAccountSummary) {
          workspaceState.catAccountSummary = {
            ...workspaceState.catAccountSummary,
            private_bridge_paused: nextPaused
          };
          renderCatAccountSummary(workspaceState.catAccountSummary);
        }
        setCatAccountStatus(nextPaused ? "✓ 已暂停远程访问" : "✓ 已恢复远程访问", "ok");
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "bridge" }, "*");
        void refresh().catch(() => {
        });
        void loadCatAccountSummary();
      } catch (error) {
        setCatAccountStatus("切换远程访问状态失败：" + getErrorMessage(error), "error");
        void refresh().catch(() => {
        });
        void loadCatAccountSummary();
      } finally {
        workspaceState.catPrivateBridgeBusy = false;
        syncCatAccountControlsDisabled();
      }
    });
    $("#cat-node-binding-import")?.addEventListener("click", () => {
      if (!workspaceState.token || workspaceState.catNodeBindingBusy) return;
      disarmCatNodeUnbind();
      $("#cat-node-binding-file")?.click();
    });
    $("#cat-node-binding-file")?.addEventListener("change", async (event) => {
      const input = event.currentTarget;
      const file = input?.files?.[0];
      if (!input || !file) return;
      workspaceState.catNodeBindingMode = "file";
      workspaceState.catNodeBindingCandidate = null;
      const panel = $("#cat-node-binding-panel");
      const textarea = $("#cat-node-binding-textarea");
      if (panel) panel.hidden = false;
      if (textarea) {
        textarea.hidden = true;
        textarea.value = "";
      }
      setCatNodeBindingPreview("正在读取 " + file.name + "…");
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
            "待绑定文件：" + file.name + "（" + parsed.preview + (warn ? "；" + warn : "") + "）",
            warn ? "warn" : "ok"
          );
        } else {
          setCatNodeBindingPreview(
            parsed.error || "文件格式有误，请重新选择节点绑定 JSON。",
            "error"
          );
        }
      } catch {
        setCatNodeBindingPreview("无法读取绑定文件，请重试。", "error");
      }
      syncCatAccountControlsDisabled();
    });
    $("#cat-node-binding-paste-btn")?.addEventListener("click", () => {
      if (!workspaceState.token || workspaceState.catNodeBindingBusy) return;
      disarmCatNodeUnbind();
      const panel = $("#cat-node-binding-panel");
      const textarea = $("#cat-node-binding-textarea");
      if (!panel || !textarea) return;
      if (!panel.hidden && workspaceState.catNodeBindingMode === "paste") {
        closeCatNodeBindingPanel();
        return;
      }
      workspaceState.catNodeBindingMode = "paste";
      workspaceState.catNodeBindingCandidate = null;
      const fileInput = $("#cat-node-binding-file");
      if (fileInput) fileInput.value = "";
      panel.hidden = false;
      textarea.hidden = false;
      textarea.value = "";
      textarea.removeAttribute("aria-invalid");
      setCatNodeBindingPreview("请粘贴从 CAT 控制台复制的节点绑定 JSON，校验通过后点击「确认绑定」。");
      syncCatAccountControlsDisabled();
      textarea.focus();
    });
    $("#cat-node-binding-textarea")?.addEventListener("input", (event) => {
      const textarea = event.currentTarget;
      if (!textarea) return;
      const parsed = parseBindingCertificateJson(textarea.value);
      if (parsed.ok) {
        workspaceState.catNodeBindingCandidate = parsed.data;
        textarea.removeAttribute("aria-invalid");
        const warn = bindingRebindWarning(parsed.data, workspaceState.catLocalBridgeState);
        setCatNodeBindingPreview(
          "校验通过：" + parsed.preview + (warn ? "；" + warn : ""),
          warn ? "warn" : "ok"
        );
      } else if (parsed.empty) {
        workspaceState.catNodeBindingCandidate = null;
        textarea.removeAttribute("aria-invalid");
        setCatNodeBindingPreview("请粘贴从 CAT 控制台复制的节点绑定 JSON。");
      } else {
        workspaceState.catNodeBindingCandidate = null;
        textarea.setAttribute("aria-invalid", "true");
        setCatNodeBindingPreview(parsed.error, "error");
      }
      syncCatAccountControlsDisabled();
    });
    $("#cat-node-binding-cancel")?.addEventListener("click", () => {
      closeCatNodeBindingPanel();
    });
    $("#cat-node-binding-confirm")?.addEventListener("click", async () => {
      if (!workspaceState.catNodeBindingCandidate || workspaceState.catNodeBindingBusy || !workspaceState.token) {
        return;
      }
      workspaceState.catNodeBindingBusy = true;
      setCatNodeBindingPreview("正在绑定节点…");
      syncCatAccountControlsDisabled();
      try {
        await api("/api/bind", workspaceState.catNodeBindingCandidate);
        closeCatNodeBindingPanel();
        setCatAccountStatus("✓ 节点绑定已更新", "ok");
        notify("节点绑定已更新");
        window.modelcatConnections?.invalidateCatRelay?.();
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "binding" }, "*");
        clearCatEgressCheckState();
        clearLastGoodCatSummary();
        resetCatEgressPrewarmCache();
        await refresh();
        await loadCatRelaySettings(true);
      } catch (error) {
        const msg = getErrorMessage(error);
        setCatNodeBindingPreview(
          msg.includes("drain active requests") || msg.includes("等待当前请求完成") ? "请等待当前进行中的请求完成后再重新绑定。" : "绑定失败：" + (msg || "请核对绑定配置后重试。"),
          "error"
        );
      } finally {
        workspaceState.catNodeBindingBusy = false;
        syncCatAccountControlsDisabled();
      }
    });
    $("#cat-node-binding-unbind")?.addEventListener("click", async () => {
      if (!workspaceState.token || workspaceState.catNodeBindingBusy || !workspaceState.catLocalBridgeState?.bound) {
        return;
      }
      const active = workspaceState.nodeSnapshot?.runtime?.active || 0;
      if (active > 0) {
        setCatAccountStatus("请等待当前进行中的请求完成后再解绑远程访问。", "warn");
        syncCatAccountControlsDisabled();
        return;
      }
      const unbindBtn = $("#cat-node-binding-unbind");
      const hint = $("#cat-node-binding-unbind-hint");
      if (!workspaceState.catNodeUnbindArmed) {
        closeCatNodeBindingPanel();
        workspaceState.catNodeUnbindArmed = true;
        if (unbindBtn) {
          unbindBtn.dataset.armed = "true";
          unbindBtn.textContent = "再次点击确认解绑";
        }
        const snapshotCount = Array.isArray(workspaceState.nodeSnapshot?.connections) ? workspaceState.nodeSnapshot.connections.filter((c) => c?.private_bridge_enabled).length : 0;
        const bridgeCount = Math.max(
          Number(workspaceState.catLocalBridgeState?.private_bridge_enabled_count || 0),
          snapshotCount
        );
        if (hint) {
          hint.textContent = bridgeCount > 0 ? "解绑将关闭远程访问，并取消 " + bridgeCount + " 个模型来源的映射。" : "解绑将关闭远程访问，并取消已保存的模型来源映射。";
          hint.dataset.tone = "warn";
          hint.hidden = false;
        }
        clearTimeout(workspaceState.catNodeUnbindTimer);
        workspaceState.catNodeUnbindTimer = window.setTimeout(() => {
          disarmCatNodeUnbind();
          syncCatAccountControlsDisabled();
        }, 6e3);
        syncCatAccountControlsDisabled();
        return;
      }
      disarmCatNodeUnbind();
      workspaceState.catNodeBindingBusy = true;
      setCatAccountStatus("正在解绑远程访问…");
      syncCatAccountControlsDisabled();
      try {
        try {
          await api("/api/unbind", {});
        } catch (error) {
          const msg = getErrorMessage(error);
          setCatAccountStatus(
            msg.includes("drain active requests") || msg.includes("等待当前请求完成") ? "请等待当前进行中的请求完成后再解绑远程访问。" : "解绑失败：" + (msg || "请稍后重试"),
            "error"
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
          private_bridge_enabled_count: 0
        };
        renderCatLocalBridgeState(workspaceState.catLocalBridgeState);
        setCatAccountStatus("✓ 已解绑远程访问", "ok");
        notify("已解绑远程访问");
        window.modelcatConnections?.invalidateCatRelay?.();
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind: "binding" }, "*");
        clearCatEgressCheckState();
        clearLastGoodCatSummary();
        resetCatEgressPrewarmCache();
        try {
          await refresh();
          await loadCatRelaySettings(true);
        } catch {
          setCatAccountStatus("✓ 已解绑远程访问（状态刷新稍后自动同步）", "ok");
        }
      } finally {
        workspaceState.catNodeBindingBusy = false;
        syncCatAccountControlsDisabled();
      }
    });
  }

  // workspace/cat-account.ts
  function resolveEffectiveCatBalance(summary) {
    const balanceUsd = typeof summary?.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
    const remainingUsd = typeof summary?.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
    if (balanceUsd !== null && remainingUsd !== null) {
      return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
  }
  function clearLastGoodCatSummary() {
    workspaceState.lastGoodCatSummary = null;
    workspaceState.catSummaryStaleSyncedAt = 0;
    workspaceState.catSummaryStaleReason = "";
  }
  function formatCatSyncedHHMM(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
  }
  function isStandaloneCatAuthFailure(summary) {
    if (!summary) return false;
    if (summary.balance_auth_failed === true) return true;
    const err = typeof summary.error === "string" ? summary.error : "";
    return /\b(401|403)\b|unauthoriz|forbidden|invalid.*key|api\s*key\s*无效|密钥无效|已停用|认证失败/i.test(
      err
    );
  }
  function applyStandaloneCatSummarySwr(incoming, staleError) {
    if (incoming && !incoming.configured) {
      clearLastGoodCatSummary();
      return incoming;
    }
    if (incoming && isStandaloneCatAuthFailure(incoming)) {
      clearLastGoodCatSummary();
      return incoming;
    }
    const keyMask = String(workspaceState.catRelaySettingsState?.api_key_masked || "").trim();
    const gw = String(
      incoming?.gateway_url || workspaceState.catRelaySettingsState?.effective_gateway_url || ""
    ).trim().replace(/\/+$/, "").toLowerCase();
    if (incoming && incoming.configured && incoming.balance_ok === true) {
      workspaceState.lastGoodCatSummary = {
        keyMask,
        gateway: gw,
        summary: { ...incoming },
        syncedAt: Date.now()
      };
      workspaceState.catSummaryStaleSyncedAt = 0;
      workspaceState.catSummaryStaleReason = "";
      return incoming;
    }
    const hasKey = Boolean(
      workspaceState.catRelaySettingsState?.has_api_key || workspaceState.catRelaySettingsState?.token_source === "global_key"
    );
    const isTransient = Boolean(
      incoming && incoming.configured && !incoming.balance_ok && !isStandaloneCatAuthFailure(incoming) || !incoming && hasKey
    );
    const lastGood = workspaceState.lastGoodCatSummary;
    if (isTransient && lastGood) {
      const keyOk = !lastGood.keyMask || !keyMask || lastGood.keyMask === keyMask;
      const gwOk = !lastGood.gateway || !gw || lastGood.gateway === gw;
      if (keyOk && gwOk) {
        workspaceState.catSummaryStaleSyncedAt = lastGood.syncedAt;
        workspaceState.catSummaryStaleReason = String(
          staleError || incoming?.error || "刷新超时"
        ).trim();
        return {
          ...lastGood.summary,
          ...incoming ? {
            gateway_url: incoming.gateway_url || lastGood.summary.gateway_url,
            local_bridge_bound: incoming.local_bridge_bound ?? lastGood.summary.local_bridge_bound,
            local_bridge_paused: incoming.local_bridge_paused ?? lastGood.summary.local_bridge_paused,
            local_bridge_node_id: incoming.local_bridge_node_id ?? lastGood.summary.local_bridge_node_id,
            ...incoming.preferences_ok ? {
              preferences_ok: true,
              allow_paid_fallback: incoming.allow_paid_fallback,
              self_free_count: incoming.self_free_count,
              market_paid_count: incoming.market_paid_count
            } : {}
          } : {},
          configured: true,
          balance_ok: lastGood.summary.balance_ok,
          balance_usd: lastGood.summary.balance_usd,
          remaining_usd: lastGood.summary.remaining_usd,
          used_usd: lastGood.summary.used_usd,
          total_recharged_usd: lastGood.summary.total_recharged_usd,
          unlimited: lastGood.summary.unlimited,
          currency: lastGood.summary.currency || incoming?.currency
        };
      }
    }
    workspaceState.catSummaryStaleSyncedAt = 0;
    workspaceState.catSummaryStaleReason = "";
    return incoming || null;
  }
  function formatCatBalanceAmount(amount, currency) {
    const cur = String(currency || "USD").trim().toUpperCase() || "USD";
    const val = Number(amount);
    if (!Number.isFinite(val)) return "—";
    const rounded = Math.round(val * 100) / 100;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    const formatted = normalized.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    if (cur === "USD") return "$" + formatted;
    if (cur === "CNY" || cur === "RMB") return "¥" + formatted;
    return formatted + " " + cur;
  }
  function setCatAccountStatus(text, tone = "") {
    const el = $("#cat-account-status");
    if (!el) return;
    const clean = String(text || "").trim();
    el.textContent = clean;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute("data-tone");
    el.hidden = !clean;
  }
  function makeInfoIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "cat-pill-info-icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    const circle = document.createElementNS(ns, "circle");
    circle.setAttribute("cx", "8");
    circle.setAttribute("cy", "8");
    circle.setAttribute("r", "6.5");
    circle.setAttribute("stroke", "currentColor");
    circle.setAttribute("stroke-width", "1.35");
    const dot = document.createElementNS(ns, "circle");
    dot.setAttribute("cx", "8");
    dot.setAttribute("cy", "5.1");
    dot.setAttribute("r", ".85");
    dot.setAttribute("fill", "currentColor");
    const stem = document.createElementNS(ns, "path");
    stem.setAttribute("d", "M8 7.4v3.8");
    stem.setAttribute("stroke", "currentColor");
    stem.setAttribute("stroke-width", "1.4");
    stem.setAttribute("stroke-linecap", "round");
    svg.append(circle, dot, stem);
    return svg;
  }
  function renderCatAccountSummary(incoming, opts) {
    const summary = applyStandaloneCatSummarySwr(incoming, opts?.staleError);
    workspaceState.catAccountSummary = summary || null;
    const balanceEl = $("#cat-account-balance");
    const rechargedEl = $("#cat-wallet-recharged");
    const usedEl = $("#cat-wallet-used");
    const pillEl = $("#cat-account-fallback-pill");
    const subhint = $("#cat-account-subhint");
    const portalLink = $("#cat-account-portal-link");
    const bridgeSummary = $("#cat-private-bridge-summary");
    const bridgeLabel = $("#cat-private-bridge-toggle-label");
    const bridgeToggle = $("#cat-private-bridge-toggle");
    const bindStatus = $("#cat-node-binding-status");
    if (!summary) {
      if (balanceEl) {
        balanceEl.textContent = "无法读取";
        balanceEl.dataset.tone = "muted";
      }
      if (rechargedEl) rechargedEl.textContent = "—";
      if (usedEl) usedEl.textContent = "—";
      if (pillEl) pillEl.hidden = true;
      const optinLink = $("#cat-billing-optin-link");
      if (optinLink) optinLink.hidden = true;
      if (subhint) {
        subhint.textContent = workspaceState.catLocalBridgeState ? "暂时无法同步 CAT 远程账户余额，本地远程访问与节点绑定控制仍可正常使用。" : "暂时无法读取 CAT 账户与远程访问状态，请点击「刷新状态」重试。";
      }
      if (portalLink) portalLink.hidden = true;
      if (!workspaceState.catLocalBridgeState) {
        if (bridgeSummary) bridgeSummary.textContent = "无法读取远程访问状态";
        if (bridgeLabel) bridgeLabel.textContent = "未知";
        if (bridgeToggle) bridgeToggle.checked = false;
        if (bindStatus) bindStatus.textContent = "无法读取绑定状态";
      }
      syncCatAccountControlsDisabled();
      if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
      return;
    }
    const currency = String(summary.currency || "USD").trim() || "USD";
    const gw = String(summary.gateway_url || "").trim().replace(/\/+$/, "");
    if (portalLink) {
      if (gw && /^https?:\/\//i.test(gw)) {
        portalLink.href = gw + "/market?view=account&tab=wallet";
        portalLink.hidden = false;
      } else {
        portalLink.hidden = true;
      }
    }
    updateCatEgressManageLink(gw);
    if (balanceEl) {
      if (!summary.configured) {
        balanceEl.textContent = "未配置 CAT API Key";
        balanceEl.dataset.tone = "muted";
      } else if (summary.balance_ok) {
        const eff = resolveEffectiveCatBalance(summary);
        if (eff !== null) {
          balanceEl.textContent = formatCatBalanceAmount(eff, currency);
          balanceEl.dataset.tone = "";
        } else if (summary.unlimited) {
          balanceEl.textContent = "不限额";
          balanceEl.dataset.tone = "";
        } else {
          balanceEl.textContent = "暂不可用";
          balanceEl.dataset.tone = "muted";
        }
      } else {
        balanceEl.textContent = "查询失败";
        balanceEl.dataset.tone = "muted";
      }
    }
    if (rechargedEl) {
      rechargedEl.textContent = summary.configured && typeof summary.total_recharged_usd === "number" && Number.isFinite(summary.total_recharged_usd) ? formatCatBalanceAmount(summary.total_recharged_usd, currency) : "—";
    }
    if (usedEl) {
      usedEl.textContent = summary.configured && typeof summary.used_usd === "number" && Number.isFinite(summary.used_usd) ? formatCatBalanceAmount(summary.used_usd, currency) : "—";
    }
    if (pillEl) {
      const optinLink = $("#cat-billing-optin-link");
      if (summary.configured && summary.preferences_ok && summary.allow_paid_fallback === false) {
        const tip = "仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）";
        pillEl.replaceChildren(document.createTextNode("未开启计费"), makeInfoIcon());
        pillEl.title = tip;
        pillEl.setAttribute("aria-label", "未开启计费：" + tip);
        pillEl.dataset.tone = "ok";
        pillEl.hidden = false;
        if (optinLink) {
          optinLink.href = resolveCatEgressGatewayBase(gw) + "/market?view=account&tab=profile";
          optinLink.hidden = false;
        }
      } else if (summary.configured && summary.preferences_ok && summary.allow_paid_fallback === true) {
        const tip = "CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）";
        pillEl.replaceChildren(document.createTextNode("按量计费中"), makeInfoIcon());
        pillEl.title = tip;
        pillEl.setAttribute("aria-label", "按量计费中：" + tip);
        pillEl.dataset.tone = "info";
        pillEl.hidden = false;
        if (optinLink) optinLink.hidden = true;
      } else {
        pillEl.replaceChildren();
        pillEl.title = "";
        pillEl.removeAttribute("aria-label");
        pillEl.hidden = true;
        if (optinLink) optinLink.hidden = true;
      }
    }
    if (summary.configured && (summary.balance_ok || summary.preferences_ok)) {
      const saveStatusEl = $("#cat-relay-save-status");
      if (saveStatusEl && (saveStatusEl.dataset.tone === "error" || saveStatusEl.classList.contains("is-error"))) {
        setCatRelaySaveStatus("");
      }
    }
    if (subhint) {
      if (!summary.configured) {
        delete subhint.dataset.stale;
        subhint.textContent = "配置全局 CAT API Key 后同步可用余额、已充值与已消费记录。";
      } else if (workspaceState.catSummaryStaleSyncedAt > 0 && summary.balance_ok) {
        subhint.dataset.stale = "true";
        subhint.textContent = "上次同步于 " + formatCatSyncedHHMM(workspaceState.catSummaryStaleSyncedAt) + "，刚才刷新失败（" + (workspaceState.catSummaryStaleReason || "刷新超时") + "），可点击「刷新状态」重试";
      } else if (!summary.balance_ok && typeof summary.error === "string" && summary.error.trim()) {
        delete subhint.dataset.stale;
        subhint.textContent = summary.error.trim();
      } else {
        delete subhint.dataset.stale;
        const parts = [];
        const balanceUsd = typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
        const remainingUsd = typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
        if (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 5e-3) {
          parts.push(
            "账户余额 " + formatCatBalanceAmount(balanceUsd, currency) + "，当前 CAT API Key 限额 " + formatCatBalanceAmount(remainingUsd, currency)
          );
        }
        if (summary.preferences_ok) {
          if (Number.isFinite(summary.self_free_count)) {
            parts.push("自有模型 " + summary.self_free_count);
          }
          if (Number.isFinite(summary.market_paid_count)) {
            parts.push("CAT 平台模型 " + summary.market_paid_count);
          }
        }
        if (parts.length) {
          subhint.textContent = parts.join("，");
        } else if (summary.preferences_ok) {
          subhint.textContent = "可在 CAT 控制台管理余额、API Key 与路由偏好。";
        } else {
          subhint.textContent = "可在 CAT 控制台查看账户余额与明细。";
        }
      }
    }
    renderCatLocalBridgeState(summary);
  }
  async function loadCatAccountSummary() {
    if (!workspaceState.token) return null;
    const seq = ++workspaceState.catAccountSummarySeq;
    workspaceState.catAccountSummaryBusy = true;
    syncCatAccountControlsDisabled();
    try {
      const res = await api("/api/cat-platform/account-summary");
      if (seq !== workspaceState.catAccountSummarySeq) return null;
      renderCatAccountSummary(res);
      if (res?.models_synced) {
        void refresh().catch(() => {
        });
      }
      return res;
    } catch (error) {
      if (seq !== workspaceState.catAccountSummarySeq) return null;
      const hasKey = Boolean(
        workspaceState.catRelaySettingsState?.has_api_key || workspaceState.catRelaySettingsState?.token_source === "global_key"
      );
      if (hasKey && workspaceState.lastGoodCatSummary) {
        renderCatAccountSummary(null, {
          staleError: getErrorMessage(error) || "刷新超时"
        });
        setCatAccountStatus("");
        return workspaceState.catAccountSummary;
      }
      renderCatAccountSummary(null);
      setCatAccountStatus("读取 CAT 账户摘要失败：" + getErrorMessage(error), "error");
      return null;
    } finally {
      if (seq === workspaceState.catAccountSummarySeq) {
        workspaceState.catAccountSummaryBusy = false;
        syncCatAccountControlsDisabled();
      }
    }
  }
  function initCatAccountListeners() {
    $("#cat-account-refresh")?.addEventListener("click", () => {
      if (!workspaceState.token || workspaceState.catAccountSummaryBusy) return;
      setCatAccountStatus("");
      void loadCatAccountSummary();
    });
    initCatBindingListeners();
  }

  // workspace/host-bridge.ts
  var ALLOWED_HOST_ORIGINS = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "null"
  ];
  function initEmbeddedChromeGuards() {
    if (!embedded) return;
    document.addEventListener(
      "pointerdown",
      () => {
        try {
          parent.postMessage({ type: "guest-pointerdown" }, "*");
        } catch {
        }
      },
      true
    );
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape") {
          try {
            parent.postMessage({ type: "guest-escape" }, "*");
          } catch {
          }
        }
      },
      true
    );
    document.body.classList.add("embedded");
    const embeddedUpdateCard = $("#software-update-card");
    if (embeddedUpdateCard) embeddedUpdateCard.hidden = true;
    document.addEventListener("contextmenu", (event) => {
      const target = event.target;
      if (!target) return;
      if (target.closest("input, textarea, select, a[href]") || target.isContentEditable) return;
      const selection = window.getSelection();
      if (selection?.rangeCount && !selection.isCollapsed && selection.containsNode(target, true)) {
        return;
      }
      event.preventDefault();
    });
    const backLink = $('[data-tab-pane="network"] a[data-host-link]');
    if (backLink) backLink.hidden = true;
  }
  function initHostBridge() {
    if (!embedded) return;
    window.addEventListener("message", (event) => {
      if (event.source !== parent || !ALLOWED_HOST_ORIGINS.includes(event.origin)) return;
      const message = event.data || null;
      if (message?.type === "visibility") {
        workspaceState.hostWindowHidden = Boolean(message.hidden);
        workspaceState.hostWindowBlurred = !workspaceState.hostWindowHidden && Boolean(message.blurred);
        syncWorkspaceHiddenState(!workspaceState.hostWindowHidden);
      } else if (message?.type === "arrival-complete") {
        const wasRouteHidden = workspaceState.workspaceRouteHidden;
        workspaceState.workspaceRouteHidden = false;
        syncWorkspaceHiddenState(false);
        if (wasRouteHidden) {
          if (workspaceState.currentPage === "models") window.modelcatConnections?.onShow?.();
          if (workspaceState.currentPage === "local") window.modelcatLauncher?.onShow?.();
          if (workspaceState.currentPage === "terminal") window.modelcatTerminal?.onShow?.();
        }
        document.body.removeAttribute("data-workspace-arriving");
        parent.postMessage({ type: "arrival-visible" }, "*");
        if (message.focus && workspaceState.currentPage === "overview") {
          $("#page-title")?.focus({ preventScroll: true });
        }
        triggerCatAutoRefreshIfActive();
        syncCatEgressPoll();
      } else if (message?.type === "workspace-hidden") {
        workspaceState.workspaceRouteHidden = true;
        syncWorkspaceHiddenState(false);
        maskLocalKey();
        setUnlockTokenVisible(false);
        setCatRelayKeyVisible(false);
        closeCatNodeBindingPanel();
        const configDialog = $("#config-editor");
        if (configDialog?.open) configDialog.close();
        window.modelcatConnections?.onHide?.();
        window.modelcatConnections?.dismissEditor?.();
        window.modelcatHistory?.dismissDetail();
        window.modelcatTerminal?.closeTransientOverlay?.();
        window.modelcatTerminal?.onHide?.();
      } else if (message?.type === "shortcut-close-terminal") {
        let handled = false;
        if (window.modelcatTerminal?.closeTopOpenGuestDialog?.()) {
          handled = true;
        } else {
          const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
          const topDialog = openDialogs.at(-1);
          if (topDialog) {
            const cancelEv = new Event("cancel", { cancelable: true });
            if (topDialog.dispatchEvent(cancelEv) && topDialog.open) {
              topDialog.close();
            }
            handled = true;
          } else if (window.modelcatTerminal?.wasCloseShortcutRecentlyHandled?.()) {
            handled = true;
          } else {
            if (workspaceState.currentPage === "terminal" && !workspaceState.workspaceRouteHidden && window.modelcatTerminal?.isVisible?.() === false) {
              window.modelcatTerminal.onShow();
            }
            handled = Boolean(
              window.modelcatTerminal?.closeTransientOverlay?.() || workspaceState.currentPage === "terminal" && !workspaceState.workspaceRouteHidden && window.modelcatTerminal?.closeFocusedSession?.()
            );
          }
        }
        parent.postMessage(
          {
            type: "shortcut-close-terminal-result",
            requestId: message.requestId,
            handled
          },
          "*"
        );
      } else if (message?.type === "shortcut-jump-palette") {
        window.modelcatTerminal?.openJumpPalette?.();
      } else if (message?.type === "host-pointer-release") {
        window.modelcatTerminal?.releasePointerSelection?.();
      } else if (message?.type === "shortcuts-config" && message.config) {
        window.modelcatTerminal?.setShortcutsConfig?.(message.config);
      } else if (message?.type === "terminal-font-size") {
        window.modelcatTerminal?.setFontSize?.(message.fontSize, { broadcast: false });
      } else if (message?.type === "terminal-egress-default") {
        const enabled = Boolean(message.enabled);
        try {
          localStorage.setItem("modelcat.terminal.defaultProxy", enabled ? "1" : "0");
        } catch {
        }
        const toggle = $("#cat-egress-terminal-default");
        if (toggle) toggle.checked = enabled;
        window.modelcatLauncher?.setTerminalDefaultProxy?.(enabled);
        window.modelcatTerminal?.setTerminalDefaultProxy?.(enabled);
      } else if (message?.type === "shortcut-action" && typeof message.action === "string") {
        window.modelcatTerminal?.handleShortcutAction?.(message.action, {
          tabIndex: typeof message.tabIndex === "number" ? message.tabIndex : void 0,
          dir: typeof message.dir === "string" ? message.dir : void 0
        });
      } else if (message?.type === "theme") {
        window.modelcatApplyTheme?.(message.theme, message.mode);
      } else if (message?.type === "window-focus") {
        triggerCatAutoRefreshIfActive();
      } else if (message?.type === "egress-profile") {
        workspaceState.catEgressProfile = message.profile || null;
        if (workspaceState.nodeSnapshot) renderWorkspaceRuntime();
      } else if (message?.type === "runtime") {
        window.dispatchEvent(new CustomEvent("modelcat-runtime", { detail: message.health }));
      } else if (message?.type === "focus" && message.page === workspaceState.currentPage) {
        if (workspaceState.currentPage === "terminal") {
          window.modelcatTerminal?.focusActive?.();
        } else {
          const origin = message.restore;
          const trigger = (origin?.triggerId ? document.getElementById(origin.triggerId) : null) || (origin?.node ? document.querySelector(
            'button[data-node="' + CSS.escape(origin.node) + '"]'
          ) : null);
          (trigger || $("#page-title"))?.focus({ preventScroll: true });
          if (origin && typeof origin.scroll === "number") window.scrollTo(0, origin.scroll);
        }
      } else if (message?.type === "cat-relay-changed") {
        const kind = message.kind || "config";
        workspaceState.lastOverviewCatSyncAt = 0;
        if (kind === "bridge" || kind === "binding") {
          if (kind === "binding") {
            clearCatEgressCheckState();
            resetCatEgressPrewarmCache();
            window.modelcatConnections?.invalidateCatRelay?.();
          }
          if (workspaceState.token) void refresh().catch(() => {
          });
          if ((workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") && workspaceState.token) {
            if (kind === "binding") void loadCatRelaySettings(true);
            else void loadCatAccountSummary();
            if (workspaceState.currentPage === "egress" && !workspaceState.catEgressProxyInFlight) {
              void loadStandaloneEgressProxyStatus();
            }
          }
        } else {
          workspaceState.catRelaySettingsDirty = false;
          clearCatEgressCheckState();
          resetCatEgressPrewarmCache();
          window.modelcatConnections?.invalidateCatRelay?.();
          if (workspaceState.token) void refresh().catch(() => {
          });
          if ((workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") && workspaceState.token) {
            void loadCatRelaySettings(true);
            if (workspaceState.currentPage === "egress" && !workspaceState.catEgressProxyInFlight) {
              void loadStandaloneEgressProxyStatus();
            }
          }
        }
      } else if (message?.type === "page") {
        const navigation = window.modelcatNavigation;
        const wasRouteHidden = workspaceState.workspaceRouteHidden;
        const wasHidden = workspaceState.workspaceHidden;
        workspaceState.workspaceRouteHidden = false;
        syncWorkspaceHiddenState(false);
        const resolvedId = navigation?.resolvePageId ? navigation.resolvePageId(message.page, "overview") : message.page;
        const destination = navigation?.pageFor(resolvedId);
        if (destination?.id === "overview" || destination && !destination.host) {
          const samePage = destination.id === workspaceState.currentPage;
          showPage(destination.id, false, true);
          if (samePage) {
            const needsReshow = wasRouteHidden || wasHidden;
            if (needsReshow && destination.id === "models") {
              window.modelcatConnections?.onShow?.();
            }
            if (needsReshow && destination.id === "local") {
              window.modelcatLauncher?.onShow?.();
            }
            if (destination.id === "terminal" && (needsReshow || window.modelcatTerminal?.isVisible?.() === false)) {
              window.modelcatTerminal?.onShow?.();
            }
            if (needsReshow && (destination.id === "overview" || destination.id === "models" || destination.id === "local" || destination.id === "requests")) {
              void refreshActivity();
            }
          }
          parent.postMessage(
            {
              type: "page-ready",
              page: destination.id,
              focus: message.focus === true,
              restore: message.restore
            },
            "*"
          );
        }
      } else if (message?.type === "attach-session" && message.session && typeof message.session === "object") {
        const hostId = typeof message.hostId === "string" && message.hostId.trim() ? message.hostId.trim() : void 0;
        window.modelcatTerminal?.attachSession?.(
          message.session,
          null,
          hostId ? { hostId } : void 0
        );
      }
    });
    if (!workspaceState.token) reportWorkspaceReady();
  }

  // workspace/index.ts
  function configureSiblingBundles() {
    window.modelcatFormatApiError = formatFriendlyApiError;
    window.modelcatConnections?.configure(api, refresh, {
      embedded,
      inDesktop,
      openCatRelaySettings,
      onCatRelayConfigChanged(detail = null) {
        const kind = detail?.kind || "config";
        workspaceState.lastOverviewCatSyncAt = 0;
        if (kind === "bridge" || kind === "binding") {
          if (kind === "binding") {
            clearCatEgressCheckState();
            resetCatEgressPrewarmCache();
            window.modelcatConnections?.invalidateCatRelay?.();
          }
          if ((workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") && workspaceState.token) {
            if (kind === "binding") void loadCatRelaySettings(true);
            else void loadCatAccountSummary();
            if (workspaceState.currentPage === "egress" && !workspaceState.catEgressProxyInFlight) {
              void loadStandaloneEgressProxyStatus();
            }
          } else if (!embedded && kind === "binding" && workspaceState.token) {
            void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
          }
        } else {
          workspaceState.catRelaySettingsDirty = false;
          clearCatEgressCheckState();
          resetCatEgressPrewarmCache();
          window.modelcatConnections?.invalidateCatRelay?.();
          if ((workspaceState.currentPage === "network" || workspaceState.currentPage === "egress" || workspaceState.currentPage === "remote") && workspaceState.token) {
            void loadCatRelaySettings(true);
            if (workspaceState.currentPage === "egress" && !workspaceState.catEgressProxyInFlight) {
              void loadStandaloneEgressProxyStatus();
            }
          } else if (!embedded && workspaceState.token) {
            void loadCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
          }
        }
        if (embedded) parent.postMessage({ type: "cat-relay-changed", kind }, "*");
      }
    });
    window.modelcatHistory?.configure?.({
      api,
      getCatSummary: () => workspaceState.catAccountSummary,
      getCatGatewayBase: () => resolveCatEgressGatewayBase(),
      openWalletSettings
    });
    window.modelcatLauncher?.configure(api, (message) => notify(message), {
      openPool(filter = "all", addKind = null) {
        showPage("models", true);
        window.modelcatConnections?.showSource(filter, false);
        if (addKind) window.modelcatConnections?.openAdd(addKind);
      },
      openEmbeddedTerminal(session) {
        if (embedded && isSshHost) {
          parent.postMessage({ type: "page", page: "terminal", session }, "*");
          return;
        }
        showPage("terminal", true);
        window.modelcatTerminal?.attachSession?.(session);
      },
      openEgress: openEgressPage,
      getCatEgressUrl: () => resolveCatEgressGatewayBase() + "/market?view=buyer&tab=egress",
      openCatKeySettings: () => openCatRelaySettings("cat-relay"),
      hasCatBuyerKey: () => Boolean(
        workspaceState.catRelaySettingsState?.has_api_key || workspaceState.catRelaySettingsState?.token_source === "global_key" || workspaceState.catAccountSummary?.configured
      )
    });
    window.modelcatTerminal?.configure(api, (message) => notify(message), {
      openLauncher() {
        showPage("local", true);
      },
      openTerminalPage() {
        showPage("terminal", false);
      },
      openEgress: openEgressPage,
      getCatEgressUrl: () => resolveCatEgressGatewayBase() + "/market?view=buyer&tab=egress",
      getAuthToken: () => workspaceState.token || "",
      onBadgeChange(badge) {
        if (embedded) parent.postMessage({ type: "terminal-badge", ...badge }, "*");
      }
    });
  }
  function initWorkspace() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (fragment.has("token")) {
      workspaceState.token = fragment.get("token") || "";
      sessionStorage.setItem("node-token", workspaceState.token);
      history.replaceState(null, "", location.pathname + location.search);
    }
    const unlockEl = $("#unlock");
    if (unlockEl) unlockEl.hidden = Boolean(workspaceState.token);
    if (inDesktop) {
      document.body.classList.add("desktop");
      document.querySelectorAll("[data-host-link]").forEach((link) => {
        link.hidden = false;
      });
    }
    initEmbeddedChromeGuards();
    setUnauthorizedHandler(() => {
      maskLocalKey();
      closeCatNodeBindingPanel();
      clearLastGoodCatSummary();
      workspaceState.catAccountSummary = null;
      workspaceState.catLocalBridgeState = null;
      syncCatAccountControlsDisabled();
      const unlock = $("#unlock");
      if (unlock) unlock.hidden = false;
      $("#app")?.classList.add("hidden");
      syncUnlockTokenToggle();
    });
    configureSiblingBundles();
    initOverviewListeners();
    initCatRelayConfigListeners();
    initEgressListeners();
    initCatAccountListeners();
    initSettingsListeners();
    initUpdaterListeners();
    initNavigationListeners();
    resolveInitialPage();
    syncRemoteTargetCopy();
    syncUnlockTokenToggle();
    if (workspaceState.token) {
      startStandaloneDocking();
      refresh().catch((e) => notify(getErrorMessage(e)));
      if (!embedded) {
        window.setTimeout(() => {
          if (workspaceState.softwarePassiveUpdateChecked) return;
          workspaceState.softwarePassiveUpdateChecked = true;
          void loadSoftwareUpdateStatus(false);
        }, 3e3);
      }
    }
    initPollingListeners();
    initHostBridge();
  }

  // workspace.ts
  initWorkspace();
})();
