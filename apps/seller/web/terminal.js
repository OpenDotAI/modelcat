// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // shortcuts.ts
  var SHORTCUTS_STORAGE_KEY = "modelcat.shortcuts.v1";
  var TERMINAL_FONT_SIZE_STORAGE_KEY = "modelcat.terminal.fontSize";
  var TERMINAL_FONT_SIZE_DEFAULT = 13;
  var TERMINAL_FONT_SIZE_MIN = 10;
  var TERMINAL_FONT_SIZE_MAX = 22;
  function clampTerminalFontSize(raw) {
    const num = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(num)) return TERMINAL_FONT_SIZE_DEFAULT;
    return Math.max(TERMINAL_FONT_SIZE_MIN, Math.min(TERMINAL_FONT_SIZE_MAX, Math.round(num)));
  }
  function loadTerminalFontSize() {
    try {
      const raw = localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY);
      if (!raw) return TERMINAL_FONT_SIZE_DEFAULT;
      return clampTerminalFontSize(Number(raw));
    } catch {
      return TERMINAL_FONT_SIZE_DEFAULT;
    }
  }
  function saveTerminalFontSize(size) {
    const clamped = clampTerminalFontSize(size);
    try {
      localStorage.setItem(TERMINAL_FONT_SIZE_STORAGE_KEY, String(clamped));
    } catch {
    }
  }
  var SHORTCUT_ACTION_IDS = [
    "new_terminal_tab",
    "quick_launch",
    "jump_palette",
    "clear_terminal",
    "toggle_zoom",
    "split_right",
    "split_down",
    "zoom_in",
    "zoom_out",
    "zoom_reset",
    "prev_tab",
    "next_tab"
  ];
  function isMacPlatform() {
    if (typeof navigator === "undefined") return true;
    const platform = navigator.platform || navigator.userAgent || "";
    return /mac/i.test(platform);
  }
  function getDefaultBinding(actionId, isMac = isMacPlatform()) {
    if (isMac) {
      switch (actionId) {
        case "new_terminal_tab":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "t" };
        case "quick_launch":
          return { mod: true, ctrl: false, alt: false, shift: true, key: "n" };
        case "jump_palette":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "p" };
        case "clear_terminal":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "k" };
        case "toggle_zoom":
          return { mod: true, ctrl: false, alt: false, shift: true, key: "Enter" };
        case "split_right":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "d" };
        case "split_down":
          return { mod: true, ctrl: false, alt: false, shift: true, key: "d" };
        case "zoom_in":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "=" };
        case "zoom_out":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "-" };
        case "zoom_reset":
          return { mod: true, ctrl: false, alt: false, shift: false, key: "0" };
        case "prev_tab":
          return { mod: true, ctrl: false, alt: false, shift: true, key: "[" };
        case "next_tab":
          return { mod: true, ctrl: false, alt: false, shift: true, key: "]" };
      }
    }
    switch (actionId) {
      case "new_terminal_tab":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "t" };
      case "quick_launch":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "n" };
      case "jump_palette":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "p" };
      case "clear_terminal":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "k" };
      case "toggle_zoom":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "Enter" };
      case "split_right":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "d" };
      case "split_down":
        return { mod: true, ctrl: false, alt: true, shift: false, key: "d" };
      case "zoom_in":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "=" };
      case "zoom_out":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "-" };
      case "zoom_reset":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "0" };
      case "prev_tab":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "[" };
      case "next_tab":
        return { mod: true, ctrl: false, alt: false, shift: true, key: "]" };
    }
  }
  function getDefaultShortcutsConfig(isMac = isMacPlatform()) {
    return {
      version: 1,
      newTabAction: "shell",
      bindings: {
        new_terminal_tab: getDefaultBinding("new_terminal_tab", isMac),
        quick_launch: getDefaultBinding("quick_launch", isMac),
        jump_palette: getDefaultBinding("jump_palette", isMac),
        clear_terminal: getDefaultBinding("clear_terminal", isMac),
        toggle_zoom: getDefaultBinding("toggle_zoom", isMac),
        split_right: getDefaultBinding("split_right", isMac),
        split_down: getDefaultBinding("split_down", isMac),
        zoom_in: getDefaultBinding("zoom_in", isMac),
        zoom_out: getDefaultBinding("zoom_out", isMac),
        zoom_reset: getDefaultBinding("zoom_reset", isMac),
        prev_tab: getDefaultBinding("prev_tab", isMac),
        next_tab: getDefaultBinding("next_tab", isMac)
      }
    };
  }
  var IGNORED_KEYS = /* @__PURE__ */ new Set([
    "Meta",
    "Control",
    "Alt",
    "Shift",
    "CapsLock",
    "NumLock",
    "ScrollLock",
    "OS",
    "Fn",
    "FnLock",
    "Dead",
    "Process",
    "Unidentified",
    "Compose"
  ]);
  var CODE_TO_KEY = {
    BracketLeft: "[",
    BracketRight: "]",
    Backslash: "\\",
    Slash: "/",
    Comma: ",",
    Period: ".",
    Semicolon: ";",
    Quote: "'",
    Minus: "-",
    Equal: "=",
    NumpadAdd: "=",
    NumpadSubtract: "-",
    Numpad0: "0",
    Backquote: "`",
    Enter: "Enter",
    NumpadEnter: "Enter",
    Space: "Space",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    Escape: "Escape",
    ArrowUp: "ArrowUp",
    ArrowDown: "ArrowDown",
    ArrowLeft: "ArrowLeft",
    ArrowRight: "ArrowRight",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown"
  };
  var SHIFTED_SYMBOL_TO_BASE = {
    "{": "[",
    "}": "]",
    "|": "\\",
    "?": "/",
    "<": ",",
    ">": ".",
    ":": ";",
    '"': "'",
    "_": "-",
    "+": "=",
    "~": "`",
    "!": "1",
    "@": "2",
    "#": "3",
    "$": "4",
    "%": "5",
    "^": "6",
    "&": "7",
    "*": "8",
    "(": "9",
    ")": "0"
  };
  var NAMED_KEYS = /* @__PURE__ */ new Set([
    "Enter",
    "Space",
    "Tab",
    "Backspace",
    "Delete",
    "Escape",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Home",
    "End",
    "PageUp",
    "PageDown"
  ]);
  function normalizeStoredKey(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed === " ") return "Space";
    if (NAMED_KEYS.has(trimmed)) return trimmed;
    if (/^F(?:[1-9]|1[0-2])$/i.test(trimmed)) {
      return trimmed.toUpperCase();
    }
    if (trimmed.length === 1) {
      const mapped = SHIFTED_SYMBOL_TO_BASE[trimmed] ?? trimmed;
      const lower = mapped.toLowerCase();
      if (/^[a-z0-9[\]\\/,.;'\-=`]$/.test(lower)) {
        return lower;
      }
    }
    return null;
  }
  function normalizeEventKey(ev) {
    if (IGNORED_KEYS.has(ev.key)) return null;
    const code = typeof ev.code === "string" ? ev.code : "";
    if (code) {
      if (/^Key[A-Z]$/.test(code)) {
        return code.slice(3).toLowerCase();
      }
      if (/^Digit[0-9]$/.test(code)) {
        return code.slice(5);
      }
      if (/^F(?:[1-9]|1[0-2])$/.test(code)) {
        return code;
      }
      const fromCode = CODE_TO_KEY[code];
      if (fromCode) return fromCode;
    }
    const key = typeof ev.key === "string" ? ev.key : "";
    if (!key || IGNORED_KEYS.has(key)) return null;
    if (key === " ") return "Space";
    if (NAMED_KEYS.has(key)) return key;
    if (/^F(?:[1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
    if (key.length === 1) {
      const unshifted = ev.shiftKey && SHIFTED_SYMBOL_TO_BASE[key] ? SHIFTED_SYMBOL_TO_BASE[key] : key;
      const lower = unshifted.toLowerCase();
      if (/^[a-z0-9[\]\\/,.;'\-=`]$/.test(lower)) {
        return lower;
      }
    }
    return null;
  }
  var RESERVED_SINGLE_MOD_KEYS = {
    q: "退出应用",
    w: "内置关闭窗格快捷键",
    c: "系统复制",
    v: "系统粘贴",
    x: "系统剪切",
    a: "系统全选",
    z: "系统撤销",
    h: "隐藏应用",
    m: "最小化窗口",
    ",": "打开设置",
    Tab: "系统切换窗口",
    Escape: "系统取消操作"
  };
  function validateShortcutBinding(binding, isMac = isMacPlatform()) {
    const key = normalizeStoredKey(binding.key);
    if (!key) {
      return { ok: false, reason: "暂不支持该按键作为快捷键" };
    }
    if (key === "Escape" && !binding.mod && !binding.ctrl && !binding.alt && !binding.shift) {
      return { ok: false, reason: "不能使用单独的 Escape 键" };
    }
    if (isMac) {
      if (!binding.mod) {
        if (binding.ctrl) {
          return { ok: false, reason: "为避免拦截终端控制键（如 Ctrl+C / Ctrl+R），快捷键需包含 ⌘" };
        }
        if (binding.alt) {
          return { ok: false, reason: "为避免影响终端字符与光标操作，快捷键需包含 ⌘" };
        }
        return { ok: false, reason: "自定义快捷键需包含 ⌘ 修饰键" };
      }
      if (binding.mod && !binding.ctrl && !binding.alt && !binding.shift) {
        const reservedLabel = RESERVED_SINGLE_MOD_KEYS[key];
        if (reservedLabel) {
          return {
            ok: false,
            reason: `${formatShortcutBinding(binding, true)} 为${reservedLabel}保留快捷键，无法绑定`
          };
        }
        if (/^[1-9]$/.test(key)) {
          return {
            ok: false,
            reason: "⌘1–⌘9 已保留用于直接切换第 1–9 个终端标签页"
          };
        }
      }
      if (binding.mod && binding.shift && !binding.ctrl && !binding.alt && key === "z") {
        return { ok: false, reason: "⌘⇧Z 为系统重做快捷键，无法绑定" };
      }
      if (binding.mod && binding.alt && !binding.ctrl && !binding.shift && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")) {
        return { ok: false, reason: "⌘⌥方向键已保留用于切换分屏窗格焦点" };
      }
      return { ok: true };
    }
    const hasCtrl = binding.mod || binding.ctrl;
    if (!hasCtrl && !binding.alt) {
      return { ok: false, reason: "自定义快捷键需包含 Ctrl+Shift 或 Alt 修饰键" };
    }
    if (hasCtrl && !binding.shift && !binding.alt) {
      return { ok: false, reason: "为避免拦截终端控制键（如 Ctrl+C / Ctrl+R），请同时配合 Shift 或 Alt" };
    }
    if (hasCtrl && binding.alt && !binding.shift && (key === "ArrowLeft" || key === "ArrowRight" || key === "ArrowUp" || key === "ArrowDown")) {
      return { ok: false, reason: "Ctrl+Alt+方向键已保留用于切换分屏窗格焦点" };
    }
    return { ok: true };
  }
  function sanitizeShortcutsConfig(raw, isMac = isMacPlatform()) {
    const defaults = getDefaultShortcutsConfig(isMac);
    if (!raw || typeof raw !== "object") {
      return defaults;
    }
    const obj = raw;
    const newTabAction = obj.newTabAction === "quick_launch" ? "quick_launch" : "shell";
    const rawBindings = obj.bindings && typeof obj.bindings === "object" ? obj.bindings : {};
    const bindings = { ...defaults.bindings };
    const seen = /* @__PURE__ */ new Set();
    const keySig = (b) => `${b.mod ? 1 : 0}:${b.ctrl ? 1 : 0}:${b.alt ? 1 : 0}:${b.shift ? 1 : 0}:${b.key}`;
    const customAccepted = /* @__PURE__ */ new Set();
    for (const id of SHORTCUT_ACTION_IDS) {
      const entry = rawBindings[id];
      if (!entry || typeof entry !== "object") continue;
      const rec = entry;
      const key = normalizeStoredKey(rec.key);
      if (!key) continue;
      const candidate = {
        mod: Boolean(rec.mod),
        ctrl: isMac ? Boolean(rec.ctrl) : false,
        alt: Boolean(rec.alt),
        shift: Boolean(rec.shift),
        key
      };
      if (!validateShortcutBinding(candidate, isMac).ok) continue;
      const sig = keySig(candidate);
      if (seen.has(sig)) continue;
      seen.add(sig);
      bindings[id] = candidate;
      customAccepted.add(id);
    }
    for (const id of SHORTCUT_ACTION_IDS) {
      if (customAccepted.has(id)) continue;
      const def = defaults.bindings[id];
      const sig = keySig(def);
      if (!seen.has(sig)) {
        seen.add(sig);
        bindings[id] = def;
      } else {
        return {
          version: 1,
          newTabAction,
          bindings: defaults.bindings
        };
      }
    }
    return {
      version: 1,
      newTabAction,
      bindings
    };
  }
  function loadShortcutsConfig(isMac = isMacPlatform()) {
    try {
      const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
      if (!raw) return getDefaultShortcutsConfig(isMac);
      return sanitizeShortcutsConfig(JSON.parse(raw), isMac);
    } catch {
      return getDefaultShortcutsConfig(isMac);
    }
  }
  function isPlainTerminalControlEvent(ev) {
    return Boolean(ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey);
  }
  function matchesShortcutBinding(ev, binding, isMac = isMacPlatform()) {
    if (isPlainTerminalControlEvent(ev)) return false;
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) return false;
    const eventKey = normalizeEventKey(ev);
    if (!eventKey || eventKey !== binding.key) return false;
    if (isMac) {
      return Boolean(ev.metaKey) === binding.mod && Boolean(ev.ctrlKey) === binding.ctrl && Boolean(ev.altKey) === binding.alt && Boolean(ev.shiftKey) === binding.shift;
    }
    const expectsCtrl = binding.mod || binding.ctrl;
    return !ev.metaKey && Boolean(ev.ctrlKey) === expectsCtrl && Boolean(ev.altKey) === binding.alt && Boolean(ev.shiftKey) === binding.shift;
  }
  function matchShortcutAction(ev, config, isMac = isMacPlatform()) {
    if (isPlainTerminalControlEvent(ev)) return null;
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) return null;
    for (const id of SHORTCUT_ACTION_IDS) {
      if (matchesShortcutBinding(ev, config.bindings[id], isMac)) {
        return id;
      }
    }
    const eventKey = normalizeEventKey(ev);
    if (eventKey === "=" && ev.shiftKey) {
      for (const id of SHORTCUT_ACTION_IDS) {
        const b = config.bindings[id];
        if (b.key !== "=" || b.shift) continue;
        if (isMac) {
          if (Boolean(ev.metaKey) === b.mod && Boolean(ev.ctrlKey) === b.ctrl && Boolean(ev.altKey) === b.alt) {
            return id;
          }
        } else {
          const expectsCtrl = b.mod || b.ctrl;
          if (!ev.metaKey && Boolean(ev.ctrlKey) === expectsCtrl && Boolean(ev.altKey) === b.alt) {
            return id;
          }
        }
      }
    }
    return null;
  }
  function matchPaneDirectionShortcut(ev, isMac = isMacPlatform()) {
    if (isMac) {
      if (!ev.metaKey || !ev.altKey || ev.ctrlKey || ev.shiftKey) return null;
    } else {
      if (!ev.ctrlKey || !ev.altKey || ev.metaKey || ev.shiftKey) return null;
    }
    const key = normalizeEventKey(ev);
    switch (key) {
      case "ArrowLeft":
        return "left";
      case "ArrowRight":
        return "right";
      case "ArrowUp":
        return "up";
      case "ArrowDown":
        return "down";
      default:
        return null;
    }
  }
  function matchTabNumberShortcut(ev, isMac = isMacPlatform()) {
    if (isMac) {
      if (!ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return null;
    } else {
      if (!ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return null;
    }
    const key = normalizeEventKey(ev);
    if (!key || !/^[1-9]$/.test(key)) return null;
    return Number(key);
  }
  function formatKeyCap(key, isMac) {
    switch (key) {
      case "Enter":
        return isMac ? "↩" : "Enter";
      case "Backspace":
        return isMac ? "⌫" : "Backspace";
      case "Delete":
        return isMac ? "⌦" : "Del";
      case "Tab":
        return isMac ? "⇥" : "Tab";
      case "Space":
        return "Space";
      case "ArrowUp":
        return "↑";
      case "ArrowDown":
        return "↓";
      case "ArrowLeft":
        return "←";
      case "ArrowRight":
        return "→";
      case "=":
        return "+";
      default:
        return key.length === 1 ? key.toUpperCase() : key;
    }
  }
  function formatShortcutTokens(binding, isMac = isMacPlatform()) {
    const tokens = [];
    if (isMac) {
      if (binding.mod) tokens.push("⌘");
      if (binding.ctrl) tokens.push("⌃");
      if (binding.alt) tokens.push("⌥");
      if (binding.shift) tokens.push("⇧");
    } else {
      if (binding.mod || binding.ctrl) tokens.push("Ctrl");
      if (binding.alt) tokens.push("Alt");
      if (binding.shift) tokens.push("Shift");
    }
    tokens.push(formatKeyCap(binding.key, isMac));
    return tokens;
  }
  function formatShortcutBinding(binding, isMac = isMacPlatform()) {
    const tokens = formatShortcutTokens(binding, isMac);
    return isMac ? tokens.join("") : tokens.join("+");
  }

  // terminal/preview/paths.ts
  var STORAGE_PREVIEW_WIDTH_KEY = "modelcat.terminal.previewWidth";
  var MIN_PREVIEW_WIDTH_PX = 280;
  var MAX_PREVIEW_WIDTH_PX = 920;
  var MIN_STAGE_WIDTH_PX = 240;
  var MAX_CLIPBOARD_IMAGE_BYTES = 15 * 1024 * 1024;
  var MAX_ARTIFACTS_PER_SESSION = 50;
  var MAX_PATH_SCAN_LINE_LEN = 512;
  var ARTIFACT_STAT_DEBOUNCE_MS = 300;
  var ARTIFACT_STAT_MAX_BATCH = 32;
  var PREVIEWABLE_EXTENSIONS = /* @__PURE__ */ new Set([
    "png",
    "jpg",
    "jpeg",
    "webp",
    "gif",
    "svg",
    "bmp",
    "ico",
    "md",
    "mdx",
    "txt",
    "log",
    "json",
    "jsonl",
    "yaml",
    "yml",
    "toml",
    "rs",
    "ts",
    "tsx",
    "js",
    "jsx",
    "mjs",
    "cjs",
    "go",
    "py",
    "sh",
    "bash",
    "zsh",
    "css",
    "scss",
    "html",
    "htm",
    "csv",
    "tsv",
    "diff",
    "patch",
    "xml",
    "sql",
    "c",
    "h",
    "cc",
    "cpp",
    "hpp",
    "java",
    "kt",
    "swift",
    "rb",
    "php",
    "lua",
    "ini",
    "cfg",
    "conf",
    "env",
    "lock",
    "proto",
    "graphql",
    "vue",
    "svelte",
    "pdf"
  ]);
  var IMAGE_EXTENSIONS = /* @__PURE__ */ new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);
  var ABSOLUTE_PATH_PREFIXES = [
    "/Users/",
    "/Volumes/",
    "/tmp/",
    "/var/",
    "/private/",
    "/opt/",
    "/etc/",
    "/home/",
    "/root/",
    "~/"
  ];
  function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return `${Math.floor(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  function shellEscapePath(rawPath) {
    if (!rawPath) return "''";
    if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(rawPath)) {
      return rawPath;
    }
    return `'${rawPath.replace(/'/g, `'\\''`)}'`;
  }
  function basenameOf(rawPath) {
    const clean = rawPath.replace(/\/+$/, "");
    if (!clean) return "/";
    const idx = clean.lastIndexOf("/");
    return idx >= 0 ? clean.slice(idx + 1) || "/" : clean;
  }
  function dirnameOf(rawPath) {
    const clean = rawPath.replace(/\/+$/, "");
    const idx = clean.lastIndexOf("/");
    if (idx <= 0) return "/";
    return clean.slice(0, idx);
  }
  function extensionOf(name) {
    const base = basenameOf(name);
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return "";
    return base.slice(dot + 1).toLowerCase();
  }
  function kindForPath(rawPath) {
    const ext = extensionOf(rawPath);
    if (IMAGE_EXTENSIONS.has(ext)) return "image";
    if (ext === "md" || ext === "mdx") return "markdown";
    if (ext === "pdf") return "binary";
    if (ext && PREVIEWABLE_EXTENSIONS.has(ext)) return "text";
    return "binary";
  }
  function iconNameForKind(kind) {
    if (kind === "dir") return "folder";
    if (kind === "image") return "image";
    if (kind === "markdown") return "draft";
    if (kind === "text") return "log";
    return "file";
  }
  function isClipboardImagePath(rawPath) {
    return /(?:^|\/)clipboard-images\//i.test(rawPath);
  }
  function normalizePosixPath(rawPath) {
    const isAbs = rawPath.startsWith("/");
    const parts = rawPath.split("/");
    const stack = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (stack.length > 0 && stack[stack.length - 1] !== "..") {
          stack.pop();
        } else if (!isAbs) {
          stack.push("..");
        }
      } else {
        stack.push(part);
      }
    }
    if (isAbs) {
      return "/" + stack.join("/");
    }
    return stack.join("/");
  }
  function resolveArtifactPath(rawPath, cwd) {
    const trimmed = rawPath.trim();
    if (!trimmed) return "";
    if (trimmed.startsWith("/")) {
      return normalizePosixPath(trimmed);
    }
    if (trimmed.startsWith("~/")) {
      const rest = normalizePosixPath(trimmed.slice(2));
      return rest ? `~/${rest}` : "~/";
    }
    if (cwd && cwd.startsWith("/")) {
      const base = cwd.replace(/\/+$/, "");
      return normalizePosixPath(`${base}/${trimmed}`);
    }
    return normalizePosixPath(trimmed);
  }
  function shortenHomeForDisplay(rawPath) {
    const clean = rawPath.trim();
    if (!clean) return "";
    return clean.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
  }
  function formatArtifactLocation(item, focusedCwd) {
    if (item.source === "pasted" || isClipboardImagePath(item.path)) {
      return "";
    }
    const cleanPath = item.path.replace(/\/+$/, "");
    const cleanCwd = (focusedCwd || item.baseCwd || "").replace(/\/+$/, "");
    if (cleanCwd && cleanPath.startsWith(`${cleanCwd}/`)) {
      const rel = cleanPath.slice(cleanCwd.length + 1);
      if (!rel.includes("/")) {
        return "当前目录";
      }
      return rel;
    }
    return shortenHomeForDisplay(cleanPath);
  }
  var ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
  var ANSI_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
  var ANSI_SINGLE_RE = /\x1b[@-Z\\-_]/g;
  var CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
  function stripAnsiForPathScan(raw) {
    if (!raw) return "";
    return raw.replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "").replace(ANSI_SINGLE_RE, "").replace(CONTROL_CHARS_RE, "");
  }
  function isNoisyOutputArtifactPath(cleaned) {
    if (!cleaned) return true;
    if (/(?:^|\/)(?:\.git|node_modules)\//i.test(cleaned)) return true;
    if (/(?:^|\/)target\/(?:debug|release)\//i.test(cleaned)) return true;
    const base = basenameOf(cleaned);
    if (/^\d+(?:\.\d+)+\.[A-Za-z0-9]+$/.test(base)) return true;
    return false;
  }
  function errorMessageOf(err) {
    if (err && typeof err === "object" && "message" in err) {
      const msg = err.message;
      if (typeof msg === "string" && msg.trim()) return msg;
    }
    return String(err);
  }
  function isAbortError(err) {
    return Boolean(
      err && typeof err === "object" && "name" in err && err.name === "AbortError"
    );
  }
  function stripColonLocationSuffix(rawPath) {
    const trimmed = String(rawPath || "").trim();
    if (!trimmed) return "";
    const lastSlash = trimmed.lastIndexOf("/");
    const dirPart = lastSlash >= 0 ? trimmed.slice(0, lastSlash + 1) : "";
    let base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
    base = base.replace(/^(.+?):\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, "$1");
    return dirPart + base;
  }
  function stripFileLocationSuffix(rawPath) {
    const trimmed = String(rawPath || "").trim();
    if (!trimmed) return "";
    const lastSlash = trimmed.lastIndexOf("/");
    const dirPart = lastSlash >= 0 ? trimmed.slice(0, lastSlash + 1) : "";
    let base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
    base = base.replace(/^(.+?)#(?:[Ll]\d+(?:[Cc:]\d+)?(?:-[Ll]?\d+(?:[Cc:]\d+)?)?|\d+(?:-\d+)?)$/, "$1");
    return stripColonLocationSuffix(dirPart + base);
  }
  function sanitizePreviewFilePath(rawPath) {
    const trimmed = String(rawPath || "").trim();
    if (!trimmed) return "";
    if (/^file:\/\//i.test(trimmed)) {
      const decoded = decodeLocalFileUri(trimmed);
      if (decoded) return decoded;
    }
    return stripFileLocationSuffix(trimmed);
  }
  function stripTrailingPunctuationAndLocation(token) {
    const clean = token.replace(/[.,;:!?)\]}'"`>\u3001\u3002\uff0c\uff1b\uff09\u3011\u300b]+$/g, "");
    return stripFileLocationSuffix(clean);
  }
  function isPreviewablePathCandidate(rawToken, textBefore) {
    if (!rawToken || rawToken.includes("://")) return null;
    if (/[A-Za-z0-9_@:]$/.test(textBefore)) return null;
    if (/https?:\/\/[^\s]*$/i.test(textBefore)) return null;
    const cleaned = stripTrailingPunctuationAndLocation(rawToken);
    if (!cleaned || cleaned.length < 3 || cleaned.length > 512) return null;
    const ext = extensionOf(cleaned);
    if (!ext || !PREVIEWABLE_EXTENSIONS.has(ext)) return null;
    const hasAbsPrefix = ABSOLUTE_PATH_PREFIXES.some((prefix) => cleaned.startsWith(prefix));
    const isRelPrefix = cleaned.startsWith("./") || cleaned.startsWith("../");
    const hasSlash = cleaned.includes("/");
    if (hasAbsPrefix || isRelPrefix) {
      return cleaned;
    }
    if (hasSlash) {
      if (/^\d+\/\d+/.test(cleaned)) return null;
      return cleaned;
    }
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,10}$/.test(cleaned)) {
      return cleaned;
    }
    return null;
  }
  function decodeLocalFileUri(rawUri) {
    const trimmed = String(rawUri || "").trim();
    if (!/^file:\/\//i.test(trimmed)) return null;
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== "file:") return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== "" && host !== "localhost") return null;
    if (!parsed.pathname || !parsed.pathname.startsWith("/")) return null;
    let decoded;
    try {
      decoded = decodeURIComponent(parsed.pathname);
    } catch {
      return null;
    }
    if (!decoded || decoded.includes("\0") || !decoded.startsWith("/")) {
      return null;
    }
    decoded = stripColonLocationSuffix(decoded);
    const normalized = normalizePosixPath(decoded);
    if (!normalized || normalized === "/") return null;
    return normalized;
  }
  var SPACED_QUOTED_PATH_RE = /(["'])((?:\/(?:Users|Volumes|tmp|var|private|opt|etc|home|root)\/|~\/)[^"'\r\n\x00-\x1f]{2,510}?)\1/g;
  var SPACED_VOLUME_PATH_RE = /\/Volumes\/[A-Z0-9\u4e00-\u9fff][A-Za-z0-9._+-]*(?: [A-Z0-9\u4e00-\u9fff][A-Za-z0-9._+-]*){1,3}\/[^\s"'`<>()[\]{}|,;\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g;
  function detectTerminalFilePaths(lineText) {
    if (!lineText) return [];
    const scanText = lineText.length > MAX_PATH_SCAN_LINE_LEN ? lineText.slice(0, MAX_PATH_SCAN_LINE_LEN) : lineText;
    const matches = [];
    const occupiedRanges = [];
    const overlapsOccupied = (start, end) => occupiedRanges.some(([s, e]) => start < e && s < end);
    SPACED_QUOTED_PATH_RE.lastIndex = 0;
    let qm;
    while ((qm = SPACED_QUOTED_PATH_RE.exec(scanText)) !== null) {
      const inner = qm[2];
      if (!inner || !inner.includes(" ") || !inner.includes(".") || inner.includes("://")) continue;
      const cleaned = stripTrailingPunctuationAndLocation(inner);
      const ext = extensionOf(cleaned);
      if (!cleaned || !ext || !PREVIEWABLE_EXTENSIONS.has(ext)) continue;
      const start = qm.index + 1;
      const end = start + cleaned.length;
      if (overlapsOccupied(start, end)) continue;
      occupiedRanges.push([start, end]);
      matches.push({ index: start, length: cleaned.length, path: cleaned });
    }
    SPACED_VOLUME_PATH_RE.lastIndex = 0;
    let vm;
    while ((vm = SPACED_VOLUME_PATH_RE.exec(scanText)) !== null) {
      const raw = vm[0];
      if (!raw || !raw.includes(".")) continue;
      const before = scanText.slice(Math.max(0, vm.index - 24), vm.index);
      if (/[A-Za-z0-9_@:/]$/.test(before) || /https?:\/\/[^\s]*$/i.test(before)) continue;
      const cleaned = stripTrailingPunctuationAndLocation(raw);
      const ext = extensionOf(cleaned);
      if (!cleaned || !ext || !PREVIEWABLE_EXTENSIONS.has(ext)) continue;
      const start = vm.index;
      const end = start + cleaned.length;
      if (overlapsOccupied(start, end)) continue;
      occupiedRanges.push([start, end]);
      matches.push({ index: start, length: cleaned.length, path: cleaned });
    }
    const chunkRe = /[^\s"'`<>()[\]{}|,;\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g;
    let cm;
    while ((cm = chunkRe.exec(scanText)) !== null) {
      const rawToken = cm[0];
      if (!rawToken) continue;
      if (/^file:\/\//i.test(rawToken)) {
        const stripped = rawToken.replace(/[.,;:!?)\]}'"`>]+$/g, "");
        const decoded = decodeLocalFileUri(stripped);
        if (decoded && !overlapsOccupied(cm.index, cm.index + stripped.length)) {
          matches.push({
            index: cm.index,
            length: stripped.length,
            path: decoded
          });
        }
        continue;
      }
      if (rawToken.includes("://") || !rawToken.includes(".")) continue;
      let startOffset = 0;
      const eqIdx = rawToken.lastIndexOf("=");
      if (eqIdx >= 0 && eqIdx + 1 < rawToken.length) {
        startOffset = eqIdx + 1;
      }
      while (startOffset < rawToken.length && ":=".includes(rawToken[startOffset])) {
        startOffset += 1;
      }
      const candidate = startOffset > 0 ? rawToken.slice(startOffset) : rawToken;
      if (candidate.length < 3 || candidate.length > 512 || !candidate.includes(".")) continue;
      const index = cm.index + startOffset;
      if (overlapsOccupied(index, index + candidate.length)) continue;
      const before = scanText.slice(Math.max(0, index - 24), index);
      const path = isPreviewablePathCandidate(candidate, before);
      if (!path) continue;
      if (overlapsOccupied(index, index + path.length)) continue;
      matches.push({
        index,
        length: path.length,
        path
      });
    }
    matches.sort((a, b) => a.index - b.index);
    return matches;
  }
  function translateWrappedLine(active, lineIdx, isFinal) {
    const line = active.getLine(lineIdx);
    if (!line) return "";
    if (isFinal) return line.translateToString(true);
    const nextLine = active.getLine(lineIdx + 1);
    if (nextLine?.isWrapped && line.length > 0) {
      const cell = active.getNullCell();
      line.getCell(line.length - 1, cell);
      if (cell.getChars() === "") {
        nextLine.getCell(0, cell);
        if (cell.getWidth() === 2) {
          return line.translateToString(false, 0, line.length - 1);
        }
      }
    }
    return line.translateToString(false);
  }
  function getWindowedBufferLines(term, zeroBasedLine) {
    const active = term.buffer?.active;
    if (!active) return { lines: [], startLine: zeroBasedLine };
    const current = active.getLine(zeroBasedLine);
    if (!current) return { lines: [], startLine: zeroBasedLine };
    const lines = [];
    let startLine = zeroBasedLine;
    const nextAfterCurrent = active.getLine(zeroBasedLine + 1);
    const currentHasWrappedNext = Boolean(nextAfterCurrent?.isWrapped);
    const currentText = translateWrappedLine(active, zeroBasedLine, !currentHasWrappedNext);
    if (current.isWrapped && currentText[0] !== " ") {
      let up = zeroBasedLine;
      let budget2 = 0;
      let prev;
      while ((prev = active.getLine(--up)) && budget2 < 2048) {
        const s = translateWrappedLine(active, up, false);
        budget2 += s.length;
        lines.push(s);
        startLine = up;
        if (!prev.isWrapped || s.includes(" ")) break;
      }
      lines.reverse();
    }
    lines.push(currentText);
    let down = zeroBasedLine + 1;
    let budget = 0;
    let next = active.getLine(down);
    while (next && next.isWrapped && budget < 2048) {
      const nextAfter = active.getLine(down + 1);
      const isFinal = !(nextAfter && nextAfter.isWrapped);
      const s = translateWrappedLine(active, down, isFinal);
      budget += s.length;
      lines.push(s);
      if (s.includes(" ")) break;
      down += 1;
      next = nextAfter;
    }
    return { lines, startLine };
  }
  function mapStringIndexToBufferPos(term, startLine, startCol, offset, wrapAtLineEnd = false) {
    const active = term.buffer?.active;
    if (!active) return [-1, -1];
    const cell = active.getNullCell();
    let lineIdx = startLine;
    let col = startCol;
    let remaining = offset;
    while (remaining > 0) {
      const line = active.getLine(lineIdx);
      if (!line) return [-1, -1];
      for (let x = col; x < line.length; x++) {
        line.getCell(x, cell);
        const chars = cell.getChars();
        const width = cell.getWidth();
        if (width) {
          remaining -= chars.length || 1;
          if (x === line.length - 1 && chars === "") {
            const nextLine = active.getLine(lineIdx + 1);
            if (nextLine && nextLine.isWrapped) {
              nextLine.getCell(0, cell);
              if (cell.getWidth() === 2) {
                remaining += 1;
              }
            }
          }
        }
        if (remaining < 0) {
          return [lineIdx, x];
        }
        if (remaining === 0) {
          const nextCol = x + (width || 1);
          if (wrapAtLineEnd) {
            if (nextCol >= line.length) {
              if (active.getLine(lineIdx + 1)) {
                return [lineIdx + 1, 0];
              }
            } else if (nextCol === line.length - 1) {
              line.getCell(nextCol, cell);
              if (cell.getChars() === "") {
                const nextLine = active.getLine(lineIdx + 1);
                if (nextLine && nextLine.isWrapped) {
                  nextLine.getCell(0, cell);
                  if (cell.getWidth() === 2) {
                    return [lineIdx + 1, 0];
                  }
                }
              }
            }
          }
          return [lineIdx, nextCol];
        }
      }
      lineIdx += 1;
      col = 0;
    }
    return [lineIdx, col];
  }
  function compareBufferPos(lineA, colA, lineB, colB) {
    return lineA !== lineB ? lineA - lineB : colA - colB;
  }
  function rangesOverlap(aStartLine, aStartCol, aEndLine, aEndCol, bStartLine, bStartCol, bEndLine, bEndCol) {
    return compareBufferPos(aStartLine, aStartCol, bEndLine, bEndCol) <= 0 && compareBufferPos(bStartLine, bStartCol, aEndLine, aEndCol) <= 0;
  }
  function collectOsc8SpansInWrappedGroup(term, zeroBasedLine) {
    const active = term.buffer?.active;
    if (!active || !active.getLine(zeroBasedLine)) return [];
    const core = term._core;
    const rawLines = core?._bufferService?.buffer?.lines;
    const oscLinkService = core?._oscLinkService;
    if (!rawLines?.get || !oscLinkService?.getLinkData) return [];
    let firstLine = zeroBasedLine;
    while (firstLine > 0 && zeroBasedLine - firstLine < 32 && active.getLine(firstLine)?.isWrapped) {
      firstLine -= 1;
    }
    let lastLine = zeroBasedLine;
    while (lastLine - zeroBasedLine < 32 && active.getLine(lastLine + 1)?.isWrapped) {
      lastLine += 1;
    }
    const cell = active.getNullCell();
    const peekCell = active.getNullCell();
    const spans = [];
    let current = null;
    const flushCurrent = () => {
      if (!current) return;
      const uri = oscLinkService.getLinkData?.(current.urlId)?.uri?.trim() || "";
      spans.push({
        startLine: current.startLine,
        startCol: current.startCol,
        endLine: current.endLine,
        endCol: current.endCol,
        urlId: current.urlId,
        uri
      });
      current = null;
    };
    for (let lineIdx = firstLine; lineIdx <= lastLine; lineIdx++) {
      const pubLine = active.getLine(lineIdx);
      const rawLine = rawLines.get(lineIdx);
      if (!pubLine || !rawLine?.loadCell) {
        flushCurrent();
        continue;
      }
      const isWrappedToNext = lineIdx < lastLine && Boolean(active.getLine(lineIdx + 1)?.isWrapped);
      const maxCol = isWrappedToNext ? pubLine.length : Math.min(pubLine.length, rawLine.getTrimmedLength?.() ?? pubLine.length);
      for (let col = 0; col < maxCol; col++) {
        rawLine.loadCell(col, cell);
        if (isWrappedToNext && col === pubLine.length - 1 && cell.getChars?.() === "") {
          const nextRawLine = rawLines.get(lineIdx + 1);
          if (nextRawLine?.loadCell) {
            nextRawLine.loadCell(0, peekCell);
            if (peekCell.getWidth?.() === 2) {
              continue;
            }
          }
        }
        const urlId = cell.hasExtendedAttrs?.() ? cell.extended?.urlId ?? 0 : 0;
        const width = cell.getWidth?.() ?? 1;
        if (width === 0 && current && current.endLine === lineIdx && col <= current.endCol) {
          continue;
        }
        if (urlId > 0) {
          const cellEndCol = Math.min(pubLine.length - 1, col + Math.max(1, width) - 1);
          if (current && current.urlId === urlId) {
            current.endLine = lineIdx;
            current.endCol = cellEndCol;
          } else {
            flushCurrent();
            current = {
              urlId,
              startLine: lineIdx,
              startCol: col,
              endLine: lineIdx,
              endCol: cellEndCol
            };
          }
        } else {
          flushCurrent();
        }
      }
      if (!isWrappedToNext) {
        flushCurrent();
      }
    }
    flushCurrent();
    return spans;
  }
  function createTerminalFileLinkProvider(term, onActivatePath) {
    return {
      provideLinks(bufferLineNumber, callback) {
        const zeroBasedLine = bufferLineNumber - 1;
        const links = [];
        const oscSpans = collectOsc8SpansInWrappedGroup(term, zeroBasedLine);
        for (const span of oscSpans) {
          if (span.startLine > zeroBasedLine || span.endLine < zeroBasedLine) continue;
          const decodedPath = decodeLocalFileUri(span.uri);
          if (!decodedPath) continue;
          links.push({
            range: {
              start: { x: span.startCol + 1, y: span.startLine + 1 },
              end: { x: span.endCol + 1, y: span.endLine + 1 }
            },
            text: decodedPath,
            activate(_event, text) {
              onActivatePath(text || decodedPath);
            }
          });
        }
        const { lines, startLine } = getWindowedBufferLines(term, zeroBasedLine);
        if (lines.length) {
          const joined = lines.join("");
          const found = detectTerminalFilePaths(joined);
          for (const item of found) {
            const [sLine, sCol] = mapStringIndexToBufferPos(term, startLine, 0, item.index, true);
            const [eLine, eCol] = mapStringIndexToBufferPos(term, sLine, sCol, item.length, false);
            if (sLine < 0 || sCol < 0 || eLine < 0 || eCol <= 0) continue;
            const overlapsOsc = oscSpans.some(
              (span) => rangesOverlap(sLine, sCol, eLine, eCol - 1, span.startLine, span.startCol, span.endLine, span.endCol)
            );
            if (overlapsOsc) continue;
            links.push({
              range: {
                start: { x: sCol + 1, y: sLine + 1 },
                end: { x: eCol, y: eLine + 1 }
              },
              text: item.path,
              activate(_event, text) {
                onActivatePath(text || item.path);
              }
            });
          }
        }
        callback(links.length ? links : void 0);
      }
    };
  }
  function hasImageExtension(nameOrPath) {
    const trimmed = nameOrPath.trim().replace(/^['"]|['"]$/g, "");
    if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) return false;
    const isUrl = /^(?:https?|file):\/\//i.test(trimmed);
    const candidate = isUrl ? trimmed.split(/[?#]/, 1)[0] || "" : trimmed;
    const ext = extensionOf(candidate);
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
  }
  function isSingleHttpUrl(raw) {
    const trimmed = raw.trim();
    if (!trimmed || /\s/.test(trimmed)) return false;
    return /^https?:\/\/[^\s]+$/i.test(trimmed);
  }
  function isNonImageFileEntry(file) {
    const type = (file.type || "").trim().toLowerCase();
    if (type && !type.startsWith("image/")) {
      return true;
    }
    const name = (file.name || "").trim();
    if (name) {
      const ext = extensionOf(name);
      if (ext && !IMAGE_EXTENSIONS.has(ext)) {
        return true;
      }
    }
    return false;
  }
  function isImageFileCandidate(file) {
    if (isNonImageFileEntry(file)) {
      return false;
    }
    if (file.type && file.type.toLowerCase().startsWith("image/")) {
      return true;
    }
    const ext = extensionOf(file.name || "");
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
  }
  function extractClipboardImageFile(clipboardData) {
    if (!clipboardData) return null;
    const files = clipboardData.files;
    if (files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const candidate = files[i];
        if (candidate && isNonImageFileEntry(candidate)) {
          return null;
        }
      }
    }
    let imageFile = null;
    const items = clipboardData.items;
    if (items && items.length > 0) {
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item || item.kind !== "file") continue;
        const itemType = (item.type || "").trim().toLowerCase();
        const candidate = item.getAsFile();
        if (!candidate) continue;
        if (isNonImageFileEntry(candidate)) {
          return null;
        }
        if (!imageFile && (itemType.startsWith("image/") || isImageFileCandidate(candidate))) {
          imageFile = candidate;
        }
      }
    }
    if (!imageFile && files && files.length > 0) {
      for (let i = 0; i < files.length; i++) {
        const candidate = files[i];
        if (candidate && isImageFileCandidate(candidate)) {
          imageFile = candidate;
          break;
        }
      }
    }
    if (!imageFile) return null;
    const plainText = (clipboardData.getData("text/plain") || "").trim();
    if (plainText) {
      if (!hasImageExtension(plainText) && !isSingleHttpUrl(plainText)) {
        return null;
      }
      if (imageFile.name && !hasImageExtension(imageFile.name)) {
        return null;
      }
    }
    return imageFile;
  }
  function copyTextFallback(text) {
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ta.style.pointerEvents = "none";
      document.body.append(ta);
      ta.select();
      try {
        const ok = document.execCommand("copy");
        ta.remove();
        if (ok) resolve();
        else reject(new Error("复制失败"));
      } catch (err) {
        ta.remove();
        reject(err);
      }
    });
  }

  // terminal/preview/lightbox.ts
  var LIGHTBOX_MIN_SCALE = 0.1;
  var LIGHTBOX_MAX_SCALE = 4;
  var LIGHTBOX_ZOOM_STOPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4];
  function attachGrabToPan(scrollerEl, isEnabled, onPanEnd) {
    if (!scrollerEl) return;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;
    let moved = false;
    const finishPan = (ev) => {
      if (pointerId === null) return;
      if (ev && ev.pointerId !== pointerId) return;
      const activeId = pointerId;
      pointerId = null;
      delete scrollerEl.dataset.panning;
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", finishPan);
      window.removeEventListener("pointercancel", finishPan);
      try {
        if (scrollerEl.hasPointerCapture?.(activeId)) {
          scrollerEl.releasePointerCapture(activeId);
        }
      } catch {
      }
      if (moved) {
        onPanEnd(performance.now());
      }
      moved = false;
    };
    const onPointerMove = (moveEv) => {
      if (pointerId === null || moveEv.pointerId !== pointerId) return;
      const dx = moveEv.clientX - startX;
      const dy = moveEv.clientY - startY;
      if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
        moved = true;
        scrollerEl.dataset.panning = "true";
        try {
          scrollerEl.setPointerCapture(pointerId);
        } catch {
        }
      }
      if (moved) {
        scrollerEl.scrollLeft = startScrollLeft - dx;
        scrollerEl.scrollTop = startScrollTop - dy;
      }
    };
    scrollerEl.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !isEnabled()) return;
      const target = ev.target instanceof Element ? ev.target : null;
      if (target?.closest("button, a, input, select, textarea")) return;
      pointerId = ev.pointerId;
      startX = ev.clientX;
      startY = ev.clientY;
      startScrollLeft = scrollerEl.scrollLeft;
      startScrollTop = scrollerEl.scrollTop;
      moved = false;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishPan);
      window.addEventListener("pointercancel", finishPan);
    });
  }
  function createImageLightboxController(host) {
    const byId = (id) => document.getElementById(id);
    const lightboxEl = byId("term-image-lightbox");
    const lightboxFilenameEl = byId("term-lightbox-filename");
    const lightboxDimsEl = byId("term-lightbox-dims");
    const lightboxZoomOutBtn = byId("term-lightbox-zoom-out");
    const lightboxZoomPctBtn = byId("term-lightbox-zoom-pct");
    const lightboxZoomInBtn = byId("term-lightbox-zoom-in");
    const lightboxFitBtn = byId("term-lightbox-fit");
    const lightboxCloseBtn = byId("term-lightbox-close");
    const lightboxViewportEl = byId("term-lightbox-viewport");
    const lightboxImgEl = byId("term-lightbox-img");
    let lightboxOpen = false;
    let lightboxZoomMode = "fit";
    let lightboxScale = 1;
    let lightboxNaturalWidth = 0;
    let lightboxNaturalHeight = 0;
    let lightboxLastPanEndAt = 0;
    if (lightboxFitBtn) {
      lightboxFitBtn.textContent = "适应屏幕";
      lightboxFitBtn.title = "适应屏幕 (⌘0)";
      lightboxFitBtn.setAttribute("aria-label", "适应屏幕");
    }
    if (lightboxZoomPctBtn) {
      lightboxZoomPctBtn.title = "点击适应屏幕 (⌘0)";
      lightboxZoomPctBtn.setAttribute("aria-label", "当前缩放比例，点击适应屏幕");
    }
    function computeLightboxFitScale() {
      if (!lightboxViewportEl || lightboxNaturalWidth <= 0 || lightboxNaturalHeight <= 0) {
        return 1;
      }
      const availW = Math.max(1, lightboxViewportEl.clientWidth - 48);
      const availH = Math.max(1, lightboxViewportEl.clientHeight - 48);
      const ratio = Math.min(availW / lightboxNaturalWidth, availH / lightboxNaturalHeight, 1);
      return Math.max(LIGHTBOX_MIN_SCALE, Math.min(1, ratio));
    }
    function computeLightboxMinScale() {
      return Math.max(LIGHTBOX_MIN_SCALE, Math.min(0.25, computeLightboxFitScale()));
    }
    function isLightboxPannable() {
      if (!lightboxOpen || lightboxZoomMode !== "scale" || !lightboxViewportEl) {
        return false;
      }
      const fitScale = computeLightboxFitScale();
      if (lightboxScale <= fitScale + 5e-3) {
        return false;
      }
      return lightboxViewportEl.scrollWidth > lightboxViewportEl.clientWidth + 2 || lightboxViewportEl.scrollHeight > lightboxViewportEl.clientHeight + 2;
    }
    function applyLightboxZoom(resetScroll = false) {
      if (!lightboxViewportEl || !lightboxImgEl) return;
      lightboxViewportEl.dataset.zoomMode = lightboxZoomMode;
      const fitScale = computeLightboxFitScale();
      const minScale = computeLightboxMinScale();
      if (lightboxZoomMode === "fit") {
        lightboxImgEl.style.removeProperty("width");
        lightboxImgEl.style.removeProperty("height");
        delete lightboxViewportEl.dataset.pannable;
        delete lightboxViewportEl.dataset.panning;
        if (lightboxFitBtn) lightboxFitBtn.setAttribute("aria-pressed", "true");
        const fitPct = Math.round(fitScale * 100);
        if (lightboxZoomPctBtn) {
          lightboxZoomPctBtn.textContent = `${fitPct}%`;
          lightboxZoomPctBtn.title = "适应屏幕 (⌘0)";
        }
        if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = fitScale <= minScale + 1e-3;
        if (lightboxZoomInBtn) lightboxZoomInBtn.disabled = false;
        if (resetScroll) {
          lightboxViewportEl.scrollLeft = 0;
          lightboxViewportEl.scrollTop = 0;
        }
        return;
      }
      const clamped = Math.max(minScale, Math.min(LIGHTBOX_MAX_SCALE, lightboxScale));
      lightboxScale = clamped;
      const availW = Math.max(1, lightboxViewportEl.clientWidth - 48);
      const availH = Math.max(1, lightboxViewportEl.clientHeight - 48);
      let overflowsViewport = false;
      if (lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0) {
        const scaledW = Math.round(lightboxNaturalWidth * clamped);
        const scaledH = Math.round(lightboxNaturalHeight * clamped);
        lightboxImgEl.style.width = `${scaledW}px`;
        lightboxImgEl.style.height = `${scaledH}px`;
        overflowsViewport = scaledW > availW + 2 || scaledH > availH + 2;
      } else {
        lightboxImgEl.style.removeProperty("width");
        lightboxImgEl.style.removeProperty("height");
      }
      const canPan = clamped > fitScale + 5e-3 && overflowsViewport;
      if (canPan) {
        lightboxViewportEl.dataset.pannable = "true";
      } else {
        delete lightboxViewportEl.dataset.pannable;
        delete lightboxViewportEl.dataset.panning;
      }
      if (lightboxFitBtn) lightboxFitBtn.setAttribute("aria-pressed", "false");
      if (lightboxZoomPctBtn) {
        lightboxZoomPctBtn.textContent = `${Math.round(clamped * 100)}%`;
        lightboxZoomPctBtn.title = "点击适应屏幕 (⌘0)";
      }
      if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = clamped <= minScale + 1e-3;
      if (lightboxZoomInBtn) lightboxZoomInBtn.disabled = clamped >= LIGHTBOX_MAX_SCALE - 1e-3;
      if (resetScroll) {
        lightboxViewportEl.scrollLeft = 0;
        lightboxViewportEl.scrollTop = 0;
      }
    }
    function stepLightboxZoom(direction) {
      if (!lightboxOpen) return;
      const fitScale = computeLightboxFitScale();
      const minScale = computeLightboxMinScale();
      const current = lightboxZoomMode === "fit" ? fitScale : lightboxScale;
      let nextScale;
      if (direction > 0) {
        const found = LIGHTBOX_ZOOM_STOPS.find((stop) => stop > current + 0.02);
        nextScale = found ?? LIGHTBOX_MAX_SCALE;
      } else {
        const reversed = [...LIGHTBOX_ZOOM_STOPS].reverse();
        const found = reversed.find((stop) => stop < current - 0.02);
        nextScale = Math.max(minScale, found ?? minScale);
      }
      lightboxZoomMode = "scale";
      lightboxScale = nextScale;
      applyLightboxZoom(false);
    }
    function zoom(mode) {
      if (!lightboxOpen) return false;
      if (mode === "in") {
        stepLightboxZoom(1);
        return true;
      }
      if (mode === "out") {
        stepLightboxZoom(-1);
        return true;
      }
      lightboxZoomMode = "fit";
      lightboxScale = 1;
      applyLightboxZoom(true);
      return true;
    }
    function open(srcUrl, fileName, natW, natH) {
      if (!lightboxEl || !lightboxImgEl || !lightboxViewportEl) return;
      lightboxNaturalWidth = natW > 0 ? natW : 0;
      lightboxNaturalHeight = natH > 0 ? natH : 0;
      lightboxImgEl.src = srcUrl;
      lightboxImgEl.alt = fileName;
      if (lightboxFilenameEl) {
        lightboxFilenameEl.textContent = fileName;
        lightboxFilenameEl.title = host.getCurrentFilePath() || fileName;
      }
      if (lightboxDimsEl) {
        lightboxDimsEl.textContent = lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0 ? `${lightboxNaturalWidth} × ${lightboxNaturalHeight}` : "";
        lightboxDimsEl.hidden = !(lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0);
      }
      lightboxZoomMode = "fit";
      lightboxScale = 1;
      lightboxOpen = true;
      lightboxEl.hidden = false;
      applyLightboxZoom(true);
      lightboxCloseBtn?.focus({ preventScroll: true });
    }
    function close(restoreFocus = false) {
      if (!lightboxOpen) return false;
      lightboxOpen = false;
      if (lightboxEl) lightboxEl.hidden = true;
      if (lightboxViewportEl) {
        delete lightboxViewportEl.dataset.pannable;
        delete lightboxViewportEl.dataset.panning;
      }
      if (lightboxImgEl) {
        lightboxImgEl.removeAttribute("src");
        lightboxImgEl.style.removeProperty("width");
        lightboxImgEl.style.removeProperty("height");
      }
      if (restoreFocus && host.isPageVisible()) {
        host.focusActiveTerminal();
      }
      return true;
    }
    attachGrabToPan(
      lightboxViewportEl,
      () => isLightboxPannable(),
      (ts) => {
        lightboxLastPanEndAt = ts;
      }
    );
    lightboxImgEl?.addEventListener("load", () => {
      if (!lightboxOpen || !lightboxImgEl) return;
      const w = lightboxImgEl.naturalWidth;
      const h = lightboxImgEl.naturalHeight;
      if (w > 0 && h > 0) {
        lightboxNaturalWidth = w;
        lightboxNaturalHeight = h;
        if (lightboxDimsEl) {
          lightboxDimsEl.textContent = `${w} × ${h}`;
          lightboxDimsEl.hidden = false;
        }
        applyLightboxZoom(false);
      }
    });
    lightboxZoomOutBtn?.addEventListener("click", () => stepLightboxZoom(-1));
    lightboxZoomInBtn?.addEventListener("click", () => stepLightboxZoom(1));
    lightboxZoomPctBtn?.addEventListener("click", () => {
      zoom("reset");
    });
    lightboxFitBtn?.addEventListener("click", () => {
      zoom("reset");
    });
    lightboxCloseBtn?.addEventListener("click", () => {
      close(true);
    });
    lightboxViewportEl?.addEventListener("click", (ev) => {
      if (!lightboxOpen) return;
      if (performance.now() - lightboxLastPanEndAt < 200) return;
      if (ev.target === lightboxImgEl) return;
      close(true);
    });
    lightboxEl?.addEventListener("wheel", (ev) => {
      if (!lightboxOpen) return;
      const isModifierZoom = ev.ctrlKey || ev.metaKey;
      const isUnpannedWheelZoom = !isLightboxPannable() && Math.abs(ev.deltaY) >= 4 && Math.abs(ev.deltaY) >= Math.abs(ev.deltaX);
      if (!isModifierZoom && !isUnpannedWheelZoom) return;
      ev.preventDefault();
      const fitScale = computeLightboxFitScale();
      const minScale = computeLightboxMinScale();
      const current = lightboxZoomMode === "fit" ? fitScale : lightboxScale;
      const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
      lightboxZoomMode = "scale";
      lightboxScale = Math.max(minScale, Math.min(LIGHTBOX_MAX_SCALE, current * factor));
      applyLightboxZoom(false);
    }, { passive: false });
    return {
      isOpen: () => lightboxOpen,
      open,
      close,
      zoom,
      onWindowResize: () => {
        if (lightboxOpen) {
          applyLightboxZoom(false);
        }
      }
    };
  }

  // terminal/preview/find.ts
  var MAX_FIND_MATCHES = 2e3;
  var EXCLUDED_SELECTOR = '.term-code-ln, .term-preview-truncated, script, style, iframe, [aria-hidden="true"]';
  var BLOCK_BOUNDARY_SELECTOR = ".term-code-src, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, .term-json-row, .term-json-string-block";
  function findBlockGroupKey(node, root) {
    const parent = node.parentElement;
    if (!parent) return root;
    const block = parent.closest(BLOCK_BOUNDARY_SELECTOR);
    if (block && root.contains(block)) {
      return block;
    }
    return root;
  }
  function clearFindHighlights(root) {
    if (!root) return;
    const marks = root.querySelectorAll("mark.term-find-hit");
    if (marks.length === 0) return;
    const touchedParents = /* @__PURE__ */ new Set();
    for (let i = 0; i < marks.length; i++) {
      const mark = marks[i];
      const parent = mark.parentNode;
      if (!parent) continue;
      touchedParents.add(parent);
      const text = document.createTextNode(mark.textContent ?? "");
      parent.replaceChild(text, mark);
    }
    for (const parent of touchedParents) {
      parent.normalize();
    }
  }
  function createPreviewFindController(opts) {
    const barEl = document.createElement("div");
    barEl.className = "term-preview-find-bar";
    barEl.setAttribute("role", "search");
    barEl.setAttribute("aria-label", "在文件中查找");
    barEl.hidden = true;
    const inputEl = document.createElement("input");
    inputEl.type = "search";
    inputEl.className = "term-preview-find-input";
    inputEl.placeholder = "在文件中查找…";
    inputEl.setAttribute("aria-label", "在文件中查找");
    inputEl.autocomplete = "off";
    inputEl.spellcheck = false;
    const caseBtn = document.createElement("button");
    caseBtn.type = "button";
    caseBtn.className = "quiet-button term-preview-find-btn term-preview-find-case";
    caseBtn.textContent = "Aa";
    caseBtn.title = "区分大小写";
    caseBtn.setAttribute("aria-label", "区分大小写");
    caseBtn.setAttribute("aria-pressed", "false");
    const countEl = document.createElement("span");
    countEl.className = "term-preview-find-count";
    countEl.setAttribute("aria-live", "polite");
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "quiet-button term-preview-find-btn";
    prevBtn.dataset.findNav = "prev";
    prevBtn.textContent = "↑";
    prevBtn.title = "上一个匹配 (Shift+Enter)";
    prevBtn.setAttribute("aria-label", "上一个匹配");
    prevBtn.disabled = true;
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "quiet-button term-preview-find-btn";
    nextBtn.dataset.findNav = "next";
    nextBtn.textContent = "↓";
    nextBtn.title = "下一个匹配 (Enter)";
    nextBtn.setAttribute("aria-label", "下一个匹配");
    nextBtn.disabled = true;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "quiet-button term-preview-find-btn term-preview-find-close";
    closeBtn.textContent = "×";
    closeBtn.title = "关闭查找 (Esc)";
    closeBtn.setAttribute("aria-label", "关闭查找");
    barEl.append(inputEl, caseBtn, countEl, prevBtn, nextBtn, closeBtn);
    let openState = false;
    let supported = false;
    let caseSensitive = false;
    let debounceTimer = 0;
    let matchGroups = [];
    let currentIndex = -1;
    let capped = false;
    function cancelDebounce() {
      if (debounceTimer) {
        window.clearTimeout(debounceTimer);
        debounceTimer = 0;
      }
    }
    function updateCounterUi() {
      const query = inputEl.value;
      const total = matchGroups.length;
      const hasMatches = total > 0;
      prevBtn.disabled = !hasMatches;
      nextBtn.disabled = !hasMatches;
      if (!query) {
        countEl.textContent = "";
        delete countEl.dataset.empty;
        return;
      }
      if (!hasMatches) {
        countEl.textContent = "无匹配";
        countEl.dataset.empty = "true";
        return;
      }
      delete countEl.dataset.empty;
      const displayIdx = currentIndex >= 0 ? currentIndex + 1 : 1;
      countEl.textContent = `${displayIdx} / ${total}${capped ? "+" : ""}`;
    }
    function setCurrentMatch(nextIdx, scroll = true) {
      if (currentIndex >= 0 && currentIndex < matchGroups.length) {
        for (const el of matchGroups[currentIndex]) {
          el.classList.remove("is-current");
        }
      }
      if (matchGroups.length === 0) {
        currentIndex = -1;
        updateCounterUi();
        return;
      }
      const normalized = (nextIdx % matchGroups.length + matchGroups.length) % matchGroups.length;
      currentIndex = normalized;
      const activeGroup = matchGroups[currentIndex];
      for (const el of activeGroup) {
        el.classList.add("is-current");
      }
      if (scroll && activeGroup[0]) {
        try {
          activeGroup[0].scrollIntoView({ block: "center", inline: "nearest" });
        } catch {
        }
      }
      updateCounterUi();
    }
    function runSearch(scrollToFirst = true) {
      cancelDebounce();
      const root = opts.getSearchRoot();
      clearFindHighlights(root);
      matchGroups = [];
      currentIndex = -1;
      capped = false;
      const query = inputEl.value;
      if (!openState || !supported || !root || !query) {
        updateCounterUi();
        return;
      }
      const needle = caseSensitive ? query : query.toLowerCase();
      if (!needle) {
        updateCounterUi();
        return;
      }
      const groups = /* @__PURE__ */ new Map();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
          const parent = node.parentElement;
          if (!parent || parent.closest(EXCLUDED_SELECTOR)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      });
      let walked;
      while ((walked = walker.nextNode()) !== null) {
        const textNode = walked;
        const key = findBlockGroupKey(textNode, root);
        let list = groups.get(key);
        if (!list) {
          list = [];
          groups.set(key, list);
        }
        list.push(textNode);
      }
      let totalMatches = 0;
      for (const textNodes of groups.values()) {
        if (capped) break;
        const segments = [];
        let combined = "";
        for (let i = 0; i < textNodes.length; i++) {
          const node = textNodes[i];
          const val = node.nodeValue ?? "";
          if (!val) continue;
          const start = combined.length;
          combined += val;
          segments.push({ node, start, end: combined.length });
        }
        if (!combined) continue;
        const haystack = caseSensitive ? combined : combined.toLowerCase();
        const blockMatches = [];
        let searchFrom = 0;
        while (searchFrom <= haystack.length - needle.length) {
          const found = haystack.indexOf(needle, searchFrom);
          if (found < 0) break;
          if (totalMatches >= MAX_FIND_MATCHES) {
            capped = true;
            break;
          }
          const matchId = totalMatches;
          totalMatches += 1;
          blockMatches.push({ start: found, end: found + needle.length, matchId });
          matchGroups.push([]);
          searchFrom = found + needle.length;
        }
        if (blockMatches.length === 0) continue;
        for (let s = 0; s < segments.length; s++) {
          const seg = segments[s];
          const slices = [];
          for (let m = 0; m < blockMatches.length; m++) {
            const bm = blockMatches[m];
            if (bm.end <= seg.start) continue;
            if (bm.start >= seg.end) break;
            slices.push({
              start: Math.max(bm.start, seg.start) - seg.start,
              end: Math.min(bm.end, seg.end) - seg.start,
              matchId: bm.matchId
            });
          }
          if (slices.length === 0) continue;
          const parent = seg.node.parentNode;
          if (!parent) continue;
          const raw = seg.node.nodeValue ?? "";
          const frag = document.createDocumentFragment();
          let cursor = 0;
          for (let k = 0; k < slices.length; k++) {
            const sl = slices[k];
            if (sl.start > cursor) {
              frag.append(document.createTextNode(raw.slice(cursor, sl.start)));
            }
            const mark = document.createElement("mark");
            mark.className = "term-find-hit";
            mark.dataset.findIdx = String(sl.matchId);
            mark.textContent = raw.slice(sl.start, sl.end);
            matchGroups[sl.matchId].push(mark);
            frag.append(mark);
            cursor = sl.end;
          }
          if (cursor < raw.length) {
            frag.append(document.createTextNode(raw.slice(cursor)));
          }
          parent.replaceChild(frag, seg.node);
        }
      }
      if (matchGroups.length > 0) {
        setCurrentMatch(0, scrollToFirst);
      } else {
        updateCounterUi();
      }
    }
    function scheduleSearch() {
      cancelDebounce();
      debounceTimer = window.setTimeout(() => {
        debounceTimer = 0;
        runSearch(true);
      }, 50);
    }
    function open() {
      if (!supported) return;
      const wasOpen = openState;
      openState = true;
      barEl.hidden = false;
      if (!wasOpen) {
        opts.onOpenChange?.(true);
      }
      if (inputEl.value) {
        runSearch(true);
      } else {
        updateCounterUi();
      }
      inputEl.focus({ preventScroll: true });
      inputEl.select();
    }
    function close(restoreFocus = false) {
      cancelDebounce();
      const wasOpen = openState;
      openState = false;
      barEl.hidden = true;
      clearFindHighlights(opts.getSearchRoot());
      matchGroups = [];
      currentIndex = -1;
      capped = false;
      updateCounterUi();
      if (wasOpen) {
        opts.onOpenChange?.(false);
        if (restoreFocus) {
          opts.onCloseFocus?.();
        }
      }
      return wasOpen;
    }
    function reset() {
      inputEl.value = "";
      close(false);
    }
    function next() {
      if (!openState || !supported) return;
      if (debounceTimer) {
        runSearch(true);
        return;
      }
      if (matchGroups.length === 0) return;
      setCurrentMatch(currentIndex + 1, true);
    }
    function prev() {
      if (!openState || !supported) return;
      if (debounceTimer) {
        runSearch(true);
        return;
      }
      if (matchGroups.length === 0) return;
      setCurrentMatch(currentIndex - 1, true);
    }
    function setSupported(nextSupported) {
      supported = nextSupported;
      if (!supported && openState) {
        close(false);
      }
    }
    function refresh() {
      if (openState && supported && inputEl.value) {
        runSearch(false);
      }
    }
    inputEl.addEventListener("input", () => scheduleSearch());
    inputEl.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        ev.stopPropagation();
        if (ev.shiftKey) {
          prev();
        } else {
          next();
        }
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        close(true);
      }
    });
    caseBtn.addEventListener("click", () => {
      caseSensitive = !caseSensitive;
      caseBtn.setAttribute("aria-pressed", String(caseSensitive));
      runSearch(true);
      inputEl.focus({ preventScroll: true });
    });
    prevBtn.addEventListener("click", () => prev());
    nextBtn.addEventListener("click", () => next());
    closeBtn.addEventListener("click", () => close(true));
    return {
      barEl,
      isOpen: () => openState,
      isSupported: () => supported,
      setSupported,
      open,
      close,
      reset,
      refresh,
      next,
      prev
    };
  }

  // terminal/preview/fullscreen.ts
  function captureScrollPositions(root) {
    if (!root) return [];
    const saved = [];
    saved.push({ el: root, top: root.scrollTop, left: root.scrollLeft });
    const inner = root.querySelector(".term-code-viewer, .term-json-tree, .term-preview-code");
    if (inner) {
      saved.push({ el: inner, top: inner.scrollTop, left: inner.scrollLeft });
    }
    return saved;
  }
  function restoreScrollPositions(saved) {
    for (const item of saved) {
      if (!item.el.isConnected) continue;
      item.el.scrollTop = item.top;
      item.el.scrollLeft = item.left;
    }
  }
  function createPreviewFullscreenController(opts) {
    const byId = (id) => document.getElementById(id);
    const overlayEl = byId("term-file-fullscreen");
    const sheetEl = byId("term-fs-sheet");
    const filenameEl = byId("term-fs-filename");
    const metaEl = byId("term-fs-meta");
    const modeActionsHostEl = byId("term-fs-mode-actions");
    const openExternalBtn = byId("term-fs-open-external");
    const downloadBtn = byId("term-fs-download");
    const copyBtn = byId("term-fs-copy");
    const closeBtn = byId("term-fs-close");
    const findHostEl = byId("term-fs-find-host");
    const statusHostEl = byId("term-fs-status-host");
    const bodyHostEl = byId("term-fs-body-host");
    let isOpenState = false;
    let reparentedSlots = [];
    function syncHeader(header) {
      if (filenameEl) {
        filenameEl.textContent = header.fileName;
        filenameEl.title = header.filePath || header.fileName;
      }
      if (metaEl) {
        metaEl.replaceChildren();
        for (const text of header.metaItems) {
          if (!text) continue;
          const item = document.createElement("span");
          item.className = "term-fs-meta-item";
          item.textContent = text;
          metaEl.append(item);
        }
        metaEl.hidden = header.metaItems.length === 0;
      }
      if (openExternalBtn) {
        openExternalBtn.hidden = !header.showExternalOpen;
        openExternalBtn.disabled = header.externalOpenDisabled;
        openExternalBtn.textContent = header.externalOpenBusy ? "打开中…" : "外部打开";
        openExternalBtn.title = header.externalOpenTitle;
        openExternalBtn.setAttribute("aria-busy", String(header.externalOpenBusy));
      }
      if (downloadBtn) {
        downloadBtn.disabled = !header.canDownload;
        downloadBtn.textContent = header.downloading ? "下载中…" : "下载";
        downloadBtn.title = header.downloadTitle;
        downloadBtn.setAttribute("aria-busy", String(header.downloading));
      }
      if (copyBtn) {
        copyBtn.disabled = !header.filePath;
        copyBtn.textContent = header.copyLabel;
      }
    }
    function moveIntoHost(el, host) {
      if (!el || !host || !el.parentNode) return;
      const anchor = document.createComment("term-fs-anchor");
      el.parentNode.insertBefore(anchor, el);
      host.append(el);
      reparentedSlots.push({ el, anchor });
    }
    function restoreReparentedNodes() {
      for (let i = reparentedSlots.length - 1; i >= 0; i--) {
        const { el, anchor } = reparentedSlots[i];
        if (anchor.parentNode) {
          anchor.parentNode.insertBefore(el, anchor);
          anchor.remove();
        }
      }
      reparentedSlots = [];
    }
    function open(header) {
      if (!overlayEl || !bodyHostEl) return false;
      if (isOpenState) {
        syncHeader(header);
        return true;
      }
      const contentEl = opts.getContentEl();
      const savedScroll = captureScrollPositions(contentEl);
      syncHeader(header);
      moveIntoHost(opts.getModeActionsEl(), modeActionsHostEl);
      moveIntoHost(opts.getFindBarEl(), findHostEl);
      moveIntoHost(opts.getDownloadStatusEl(), statusHostEl);
      moveIntoHost(contentEl, bodyHostEl);
      isOpenState = true;
      overlayEl.hidden = false;
      restoreScrollPositions(savedScroll);
      requestAnimationFrame(() => {
        if (isOpenState) {
          restoreScrollPositions(savedScroll);
        }
      });
      const active = document.activeElement;
      if (!(active instanceof HTMLElement && overlayEl.contains(active))) {
        closeBtn?.focus({ preventScroll: true });
      }
      return true;
    }
    function close(restoreFocus = false) {
      if (!isOpenState) return false;
      const contentEl = opts.getContentEl();
      const savedScroll = captureScrollPositions(contentEl);
      isOpenState = false;
      restoreReparentedNodes();
      if (overlayEl) {
        overlayEl.hidden = true;
      }
      restoreScrollPositions(savedScroll);
      requestAnimationFrame(() => {
        restoreScrollPositions(savedScroll);
      });
      if (restoreFocus) {
        opts.onCloseFocus?.();
      }
      return true;
    }
    openExternalBtn?.addEventListener("click", () => opts.onOpenExternal());
    downloadBtn?.addEventListener("click", () => opts.onDownload());
    copyBtn?.addEventListener("click", () => opts.onCopyPath());
    closeBtn?.addEventListener("click", () => close(true));
    overlayEl?.addEventListener("click", (ev) => {
      if (!isOpenState) return;
      if (ev.target === overlayEl || sheetEl && !sheetEl.contains(ev.target)) {
        close(true);
      }
    });
    return {
      isOpen: () => isOpenState,
      open,
      close,
      syncHeader
    };
  }

  // terminal/preview/highlight.ts
  var MAX_HIGHLIGHT_BYTES = 300 * 1024;
  var MAX_HIGHLIGHT_LINES = 6e3;
  var LANG_SPECS = {
    go: { id: "go", label: "Go", grammar: "go" },
    rust: { id: "rust", label: "Rust", grammar: "rust" },
    ts: { id: "typescript", label: "TypeScript", grammar: "ts" },
    python: { id: "python", label: "Python", grammar: "python" },
    java: { id: "java", label: "Java", grammar: "java" },
    kotlin: { id: "kotlin", label: "Kotlin", grammar: "kotlin" },
    swift: { id: "swift", label: "Swift", grammar: "swift" },
    objc: { id: "objc", label: "Objective-C", grammar: "objc" },
    cpp: { id: "cpp", label: "C/C++", grammar: "cpp" },
    csharp: { id: "csharp", label: "C#", grammar: "csharp" },
    ruby: { id: "ruby", label: "Ruby", grammar: "ruby" },
    php: { id: "php", label: "PHP", grammar: "php" },
    shell: { id: "shell", label: "Shell", grammar: "shell" },
    dockerfile: { id: "dockerfile", label: "Dockerfile", grammar: "dockerfile" },
    sql: { id: "sql", label: "SQL", grammar: "sql" },
    json: { id: "json", label: "JSON", grammar: "json" },
    yaml: { id: "yaml", label: "YAML", grammar: "yaml" },
    toml: { id: "toml", label: "TOML", grammar: "toml" },
    ini: { id: "ini", label: "INI", grammar: "ini" },
    markup: { id: "html", label: "HTML/XML", grammar: "markup" },
    css: { id: "css", label: "CSS", grammar: "css" },
    markdown: { id: "markdown", label: "Markdown", grammar: "markdown" },
    diff: { id: "diff", label: "Diff", grammar: "diff" },
    makefile: { id: "makefile", label: "Makefile", grammar: "makefile" },
    proto: { id: "proto", label: "Protobuf", grammar: "proto" },
    graphql: { id: "graphql", label: "GraphQL", grammar: "graphql" },
    hcl: { id: "hcl", label: "HCL", grammar: "hcl" }
  };
  var EXT_TO_SPEC = {
    go: LANG_SPECS.go,
    rs: LANG_SPECS.rust,
    ts: { id: "typescript", label: "TypeScript", grammar: "ts" },
    tsx: { id: "tsx", label: "TSX", grammar: "ts" },
    mts: { id: "typescript", label: "TypeScript", grammar: "ts" },
    cts: { id: "typescript", label: "TypeScript", grammar: "ts" },
    js: { id: "javascript", label: "JavaScript", grammar: "ts" },
    jsx: { id: "jsx", label: "JSX", grammar: "ts" },
    mjs: { id: "javascript", label: "JavaScript", grammar: "ts" },
    cjs: { id: "javascript", label: "JavaScript", grammar: "ts" },
    py: LANG_SPECS.python,
    pyi: LANG_SPECS.python,
    java: LANG_SPECS.java,
    kt: LANG_SPECS.kotlin,
    kts: LANG_SPECS.kotlin,
    swift: LANG_SPECS.swift,
    m: LANG_SPECS.objc,
    mm: { id: "objc++", label: "Objective-C++", grammar: "objc" },
    c: { id: "c", label: "C", grammar: "cpp" },
    h: { id: "c", label: "C/C++", grammar: "cpp" },
    cc: { id: "cpp", label: "C++", grammar: "cpp" },
    cpp: { id: "cpp", label: "C++", grammar: "cpp" },
    cxx: { id: "cpp", label: "C++", grammar: "cpp" },
    hpp: { id: "cpp", label: "C++", grammar: "cpp" },
    hh: { id: "cpp", label: "C++", grammar: "cpp" },
    cs: LANG_SPECS.csharp,
    rb: LANG_SPECS.ruby,
    php: LANG_SPECS.php,
    sh: { id: "shell", label: "Shell", grammar: "shell" },
    bash: { id: "bash", label: "Bash", grammar: "shell" },
    zsh: { id: "zsh", label: "Zsh", grammar: "shell" },
    fish: { id: "fish", label: "Fish", grammar: "shell" },
    sql: LANG_SPECS.sql,
    json: { id: "json", label: "JSON", grammar: "json" },
    jsonc: { id: "jsonc", label: "JSONC", grammar: "json" },
    jsonl: { id: "jsonl", label: "JSONL", grammar: "json" },
    yml: LANG_SPECS.yaml,
    yaml: LANG_SPECS.yaml,
    toml: LANG_SPECS.toml,
    ini: LANG_SPECS.ini,
    env: { id: "env", label: "Env", grammar: "ini" },
    conf: { id: "conf", label: "Conf", grammar: "ini" },
    cfg: { id: "cfg", label: "Config", grammar: "ini" },
    properties: { id: "properties", label: "Properties", grammar: "ini" },
    html: { id: "html", label: "HTML", grammar: "markup" },
    htm: { id: "html", label: "HTML", grammar: "markup" },
    xml: { id: "xml", label: "XML", grammar: "markup" },
    svg: { id: "svg", label: "SVG", grammar: "markup" },
    vue: { id: "vue", label: "Vue", grammar: "markup" },
    svelte: { id: "svelte", label: "Svelte", grammar: "markup" },
    css: { id: "css", label: "CSS", grammar: "css" },
    scss: { id: "scss", label: "SCSS", grammar: "css" },
    less: { id: "less", label: "Less", grammar: "css" },
    md: LANG_SPECS.markdown,
    mdx: { id: "mdx", label: "MDX", grammar: "markdown" },
    markdown: LANG_SPECS.markdown,
    diff: LANG_SPECS.diff,
    patch: { id: "patch", label: "Patch", grammar: "diff" },
    mk: LANG_SPECS.makefile,
    proto: LANG_SPECS.proto,
    graphql: LANG_SPECS.graphql,
    gql: LANG_SPECS.graphql,
    tf: { id: "terraform", label: "Terraform", grammar: "hcl" },
    hcl: LANG_SPECS.hcl
  };
  var HINT_ALIASES = {
    ...EXT_TO_SPEC,
    golang: LANG_SPECS.go,
    rust: LANG_SPECS.rust,
    typescript: LANG_SPECS.ts,
    javascript: { id: "javascript", label: "JavaScript", grammar: "ts" },
    python: LANG_SPECS.python,
    py3: LANG_SPECS.python,
    kotlin: LANG_SPECS.kotlin,
    objc: LANG_SPECS.objc,
    "objective-c": LANG_SPECS.objc,
    objectivec: LANG_SPECS.objc,
    "obj-c": LANG_SPECS.objc,
    "c++": { id: "cpp", label: "C++", grammar: "cpp" },
    csharp: LANG_SPECS.csharp,
    "c#": LANG_SPECS.csharp,
    ruby: LANG_SPECS.ruby,
    shell: LANG_SPECS.shell,
    shellscript: LANG_SPECS.shell,
    "shell-session": LANG_SPECS.shell,
    console: LANG_SPECS.shell,
    terminal: LANG_SPECS.shell,
    dockerfile: LANG_SPECS.dockerfile,
    docker: LANG_SPECS.dockerfile,
    makefile: LANG_SPECS.makefile,
    make: LANG_SPECS.makefile,
    protobuf: LANG_SPECS.proto,
    terraform: { id: "terraform", label: "Terraform", grammar: "hcl" },
    json5: { id: "jsonc", label: "JSON", grammar: "json" },
    dotenv: { id: "env", label: "Env", grammar: "ini" },
    sass: { id: "scss", label: "SCSS", grammar: "css" }
  };
  var BASENAME_TO_SPEC = {
    dockerfile: LANG_SPECS.dockerfile,
    makefile: LANG_SPECS.makefile,
    gnumakefile: LANG_SPECS.makefile,
    ".bashrc": { id: "bash", label: "Bash", grammar: "shell" },
    ".bash_profile": { id: "bash", label: "Bash", grammar: "shell" },
    ".zshrc": { id: "zsh", label: "Zsh", grammar: "shell" },
    ".zprofile": { id: "zsh", label: "Zsh", grammar: "shell" },
    ".zshenv": { id: "zsh", label: "Zsh", grammar: "shell" },
    ".profile": LANG_SPECS.shell,
    ".env": { id: "env", label: "Env", grammar: "ini" }
  };
  function detectCodeLanguage(filenameOrPath, langHint) {
    if (langHint) {
      const cleanHint = langHint.trim().toLowerCase();
      if (cleanHint && HINT_ALIASES[cleanHint]) {
        return HINT_ALIASES[cleanHint];
      }
    }
    if (!filenameOrPath) return null;
    const trimmed = filenameOrPath.trim().replace(/\/+$/, "");
    const slash = trimmed.lastIndexOf("/");
    const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
    const lowerBase = base.toLowerCase();
    if (BASENAME_TO_SPEC[lowerBase]) {
      return BASENAME_TO_SPEC[lowerBase];
    }
    if (lowerBase.startsWith("dockerfile.")) {
      return LANG_SPECS.dockerfile;
    }
    if (lowerBase.startsWith(".env.")) {
      return { id: "env", label: "Env", grammar: "ini" };
    }
    const dot = lowerBase.lastIndexOf(".");
    if (dot > 0 && dot < lowerBase.length - 1) {
      const ext = lowerBase.slice(dot + 1);
      if (EXT_TO_SPEC[ext]) {
        return EXT_TO_SPEC[ext];
      }
    }
    return null;
  }
  function wordSet(words) {
    return new Set(words.split(/\s+/).filter(Boolean));
  }
  var GRAMMAR_CONFIGS = {
    go: {
      keywords: wordSet(
        "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var true false nil iota"
      ),
      types: wordSet(
        "any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr"
      ),
      lineComment: "//",
      blockComment: true,
      backtickString: true,
      charLiteral: true
    },
    rust: {
      keywords: wordSet(
        "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while yield"
      ),
      types: wordSet(
        "bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize String Vec Option Result Box Arc Rc Mutex RwLock HashMap HashSet BTreeMap Path PathBuf"
      ),
      lineComment: "//",
      blockComment: true,
      nestedBlockComment: true,
      rustRawString: true,
      rustLifetime: true,
      rustAttr: true,
      charLiteral: true
    },
    ts: {
      keywords: wordSet(
        "abstract as async await break case catch class const continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface keyof let module namespace new null of override package private protected public readonly return satisfies set static super switch this throw true try type typeof undefined var void while with yield"
      ),
      types: wordSet(
        "any bigint boolean never number object string symbol unknown void Array Date Error Function Map Promise Record Readonly Partial Pick Omit Required Set RegExp HTMLElement Document Window"
      ),
      lineComment: "//",
      blockComment: true,
      backtickString: true,
      singleQuoteString: true,
      atDecorator: true
    },
    python: {
      keywords: wordSet(
        "and as assert async await break case class continue def del elif else except False finally for from global if import in is lambda match None nonlocal not or pass raise return True try while with yield self cls"
      ),
      types: wordSet(
        "bool bytes bytearray complex dict float frozenset int list memoryview object range set str tuple type Any Callable Dict Iterable List Mapping Optional Sequence Set Tuple Union"
      ),
      lineComment: "#",
      blockComment: false,
      tripleQuote: true,
      singleQuoteString: true,
      atDecorator: true
    },
    java: {
      keywords: wordSet(
        "abstract assert break case catch class const continue default do else enum extends false final finally for goto if implements import instanceof interface native new null package private protected public record return sealed static strictfp super switch synchronized this throw throws transient true try var void volatile while yield"
      ),
      types: wordSet(
        "boolean byte char double float int long short String Object Integer Long Double Boolean List Map Set Optional Stream"
      ),
      lineComment: "//",
      blockComment: true,
      tripleQuote: true,
      charLiteral: true,
      atDecorator: true
    },
    kotlin: {
      keywords: wordSet(
        "abstract actual annotation as break by catch class companion const constructor continue crossinline data do else enum expect external false final finally for fun get if import in infix init inline inner interface internal is lateinit noinline null object open operator out override package private protected public reified return sealed set super suspend tailrec this throw true try typealias typeof val var vararg when where while"
      ),
      types: wordSet(
        "Any Boolean Byte Char Double Float Int Long Nothing Short String Unit Array List MutableList Map MutableMap Set Pair Triple"
      ),
      lineComment: "//",
      blockComment: true,
      nestedBlockComment: true,
      tripleQuote: true,
      charLiteral: true,
      atDecorator: true
    },
    swift: {
      keywords: wordSet(
        "actor any as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func guard if import in indirect infix init inout internal is lazy let mutating nil nonisolated open operator optional override private protocol public repeat rethrows return self Self some static struct subscript super switch throw throws true try typealias var where while"
      ),
      types: wordSet(
        "Any AnyObject Array Bool Character Data Date Dictionary Double Float Int Int8 Int16 Int32 Int64 Optional Result Set String UInt URL Void"
      ),
      lineComment: "//",
      blockComment: true,
      nestedBlockComment: true,
      tripleQuote: true,
      atDecorator: true
    },
    objc: {
      keywords: wordSet(
        "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while YES NO nil Nil NULL self super id Class SEL IMP BOOL strong weak nonatomic atomic readonly readwrite copy assign retain nullable nonnull"
      ),
      types: wordSet(
        "void char short int long float double signed unsigned bool size_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t NSInteger NSUInteger CGFloat NSString NSArray NSDictionary NSObject NSView NSWindow NSError"
      ),
      lineComment: "//",
      blockComment: true,
      cPreprocessor: true,
      atDecorator: true,
      charLiteral: true
    },
    cpp: {
      keywords: wordSet(
        "alignas alignof and auto break case catch class co_await co_return co_yield concept const consteval constexpr constinit const_cast continue decltype default delete do dynamic_cast else enum explicit export extern false final for friend goto if inline mutable namespace new noexcept nullptr operator override private protected public register reinterpret_cast requires return sizeof static static_assert static_cast struct switch template this thread_local throw true try typedef typeid typename union using virtual volatile while"
      ),
      types: wordSet(
        "void bool char char8_t char16_t char32_t wchar_t short int long float double signed unsigned size_t ssize_t ptrdiff_t int8_t int16_t int32_t int64_t uint8_t uint16_t uint32_t uint64_t string vector map unordered_map set optional variant unique_ptr shared_ptr span string_view"
      ),
      lineComment: "//",
      blockComment: true,
      cPreprocessor: true,
      charLiteral: true
    },
    csharp: {
      keywords: wordSet(
        "abstract as async await base break case catch checked class const continue default delegate do else enum event explicit extern false finally fixed for foreach goto if implicit in interface internal is lock namespace new null operator out override params private protected public readonly record ref return sealed sizeof stackalloc static struct switch this throw true try typeof unchecked unsafe using var virtual void volatile while yield"
      ),
      types: wordSet(
        "bool byte char decimal double float int long nint nuint object sbyte short string uint ulong ushort Task List Dictionary HashSet IEnumerable"
      ),
      lineComment: "//",
      blockComment: true,
      charLiteral: true
    },
    ruby: {
      keywords: wordSet(
        "alias and begin break case class def defined? do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield require require_relative include extend attr_reader attr_writer attr_accessor"
      ),
      types: wordSet("Array Hash String Integer Float Symbol Regexp Time File Dir IO Proc Lambda Struct"),
      lineComment: "#",
      blockComment: false,
      singleQuoteString: true,
      backtickString: true,
      dollarVar: true
    },
    php: {
      keywords: wordSet(
        "abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends false final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch throw trait true try unset use var while xor yield"
      ),
      types: wordSet("bool int float string array object iterable callable mixed void never self parent"),
      lineComment: "both",
      blockComment: true,
      singleQuoteString: true,
      dollarVar: true
    },
    proto: {
      keywords: wordSet(
        "syntax edition package import public weak option message enum service rpc returns stream oneof map reserved repeated optional required extensions to max group true false"
      ),
      types: wordSet(
        "double float int32 int64 uint32 uint64 sint32 sint64 fixed32 fixed64 sfixed32 sfixed64 bool string bytes"
      ),
      lineComment: "//",
      blockComment: true,
      singleQuoteString: true
    },
    graphql: {
      keywords: wordSet(
        "query mutation subscription fragment on type interface union enum input scalar directive extend schema implements repeatable true false null"
      ),
      types: wordSet("Int Float String Boolean ID"),
      lineComment: "#",
      blockComment: false,
      tripleQuote: true,
      atDecorator: true,
      dollarVar: true
    },
    hcl: {
      keywords: wordSet(
        "resource data variable output locals module provider terraform backend required_providers lifecycle dynamic for for_each in if else true false null"
      ),
      types: wordSet("string number bool list set map object tuple any"),
      lineComment: "both",
      blockComment: true,
      dollarVar: true
    }
  };
  var SQL_KEYWORDS = wordSet(
    "select from where join left right inner outer full cross on as and or not in is null like ilike between exists case when then else end insert into values update set delete create alter drop table index view trigger function procedure schema database primary key foreign references unique check default constraint group by order asc desc having limit offset distinct union all with recursive returning begin commit rollback transaction explain analyze vacuum grant revoke true false"
  );
  var SQL_TYPES = wordSet(
    "int integer smallint bigint serial bigserial numeric decimal real float double precision boolean bool char varchar text bytea date time timestamp timestamptz interval json jsonb uuid blob clob"
  );
  var SHELL_KEYWORDS = wordSet(
    "if then else elif fi for in do done while until case esac function select time coproc export local declare readonly typeset unset return exit break continue shift trap eval exec source set shopt alias unalias true false"
  );
  var DOCKERFILE_INSTRUCTIONS = wordSet(
    "from run cmd label maintainer expose env add copy entrypoint volume user workdir arg onbuild stopsignal healthcheck shell"
  );
  function isIdentStart(ch) {
    const code = ch.charCodeAt(0);
    return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code === 95 || code === 36;
  }
  function isIdentPart(ch) {
    const code = ch.charCodeAt(0);
    return code >= 65 && code <= 90 || code >= 97 && code <= 122 || code >= 48 && code <= 57 || code === 95 || code === 36;
  }
  function isDigit(ch) {
    const code = ch.charCodeAt(0);
    return code >= 48 && code <= 57;
  }
  function pushToken(tokens, kind, text) {
    if (!text) return;
    const prev = tokens[tokens.length - 1];
    if (prev && prev.kind === kind) {
      prev.text += text;
    } else {
      tokens.push({ kind, text });
    }
  }
  function scanQuotedString(line, start, quote) {
    let i = start + 1;
    while (i < line.length) {
      const ch = line[i];
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === quote) {
        return i + 1;
      }
      i += 1;
    }
    return line.length;
  }
  function scanNumber(line, start) {
    let i = start;
    if (line[i] === "0" && i + 1 < line.length && /[xXbBoO]/.test(line[i + 1])) {
      i += 2;
      while (i < line.length && /[0-9a-fA-F_]/.test(line[i])) i += 1;
    } else {
      while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
      if (line[i] === "." && i + 1 < line.length && isDigit(line[i + 1])) {
        i += 1;
        while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
      }
      if ((line[i] === "e" || line[i] === "E") && i + 1 < line.length) {
        let expIdx = i + 1;
        if (line[expIdx] === "+" || line[expIdx] === "-") expIdx += 1;
        if (expIdx < line.length && isDigit(line[expIdx])) {
          i = expIdx + 1;
          while (i < line.length && /[0-9_]/.test(line[i])) i += 1;
        }
      }
    }
    const suffixStart = i;
    if (i < line.length && /[a-zA-Z]/.test(line[i])) {
      while (i < line.length && /[a-zA-Z0-9_]/.test(line[i])) i += 1;
      const suffix = line.slice(suffixStart, i);
      if (!/^(?:u|i|f)(?:8|16|32|64|128|size)$|^(?:n|l|ll|u|ul|ull|f|d|m)$/i.test(suffix)) {
        i = suffixStart;
      }
    }
    return i;
  }
  function continueMultiLineState(line, state, tokens, nestedBlock) {
    if (state.mode === "none") return 0;
    if (state.mode === "block_comment") {
      let i = 0;
      while (i < line.length) {
        if (nestedBlock && line[i] === "/" && line[i + 1] === "*") {
          state.depth += 1;
          i += 2;
          continue;
        }
        if (line[i] === "*" && line[i + 1] === "/") {
          state.depth -= 1;
          i += 2;
          if (state.depth <= 0) {
            pushToken(tokens, "tok-cmt", line.slice(0, i));
            state.mode = "none";
            state.depth = 0;
            return i;
          }
          continue;
        }
        i += 1;
      }
      pushToken(tokens, "tok-cmt", line);
      return line.length;
    }
    if (state.mode === "xml_comment") {
      const end = line.indexOf("-->");
      if (end >= 0) {
        pushToken(tokens, "tok-cmt", line.slice(0, end + 3));
        state.mode = "none";
        return end + 3;
      }
      pushToken(tokens, "tok-cmt", line);
      return line.length;
    }
    if (state.mode === "triple_dq" || state.mode === "triple_sq") {
      const delim = state.mode === "triple_dq" ? '"""' : "'''";
      let i = 0;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line.startsWith(delim, i)) {
          pushToken(tokens, "tok-str", line.slice(0, i + 3));
          state.mode = "none";
          return i + 3;
        }
        i += 1;
      }
      pushToken(tokens, "tok-str", line);
      return line.length;
    }
    if (state.mode === "backtick") {
      let i = 0;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
          continue;
        }
        if (line[i] === "`") {
          pushToken(tokens, "tok-str", line.slice(0, i + 1));
          state.mode = "none";
          return i + 1;
        }
        i += 1;
      }
      pushToken(tokens, "tok-str", line);
      return line.length;
    }
    if (state.mode === "rust_raw") {
      const closing = '"' + "#".repeat(state.hashes);
      const end = line.indexOf(closing);
      if (end >= 0) {
        const stop = end + closing.length;
        pushToken(tokens, "tok-str", line.slice(0, stop));
        state.mode = "none";
        state.hashes = 0;
        return stop;
      }
      pushToken(tokens, "tok-str", line);
      return line.length;
    }
    return 0;
  }
  function tokenizeCStyleLine(line, cfg, state) {
    const tokens = [];
    let i = continueMultiLineState(line, state, tokens, Boolean(cfg.nestedBlockComment));
    let prevSigChar = "";
    if (i === 0 && cfg.cPreprocessor && /^\s*#\s*[A-Za-z_]\w*/.test(line)) {
      const m = /^(\s*#\s*[A-Za-z_]\w*)(.*)$/.exec(line);
      if (m) {
        pushToken(tokens, "tok-meta", m[1]);
        const rest = m[2];
        const incMatch = /^(\s*)(<[^>\n]+>|"[^"\n]+")(.*)$/.exec(rest);
        if (incMatch) {
          pushToken(tokens, null, incMatch[1]);
          pushToken(tokens, "tok-str", incMatch[2]);
          pushToken(tokens, null, incMatch[3]);
        } else {
          pushToken(tokens, null, rest);
        }
        return tokens;
      }
    }
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "	") {
        let j = i + 1;
        while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
        pushToken(tokens, null, line.slice(i, j));
        i = j;
        continue;
      }
      if ((cfg.lineComment === "//" || cfg.lineComment === "both") && ch === "/" && line[i + 1] === "/") {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if ((cfg.lineComment === "#" || cfg.lineComment === "both") && ch === "#") {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (cfg.blockComment && ch === "/" && line[i + 1] === "*") {
        let j = i + 2;
        let depth = 1;
        while (j < line.length) {
          if (cfg.nestedBlockComment && line[j] === "/" && line[j + 1] === "*") {
            depth += 1;
            j += 2;
            continue;
          }
          if (line[j] === "*" && line[j + 1] === "/") {
            depth -= 1;
            j += 2;
            if (depth === 0) break;
            continue;
          }
          j += 1;
        }
        pushToken(tokens, "tok-cmt", line.slice(i, j));
        if (depth > 0) {
          state.mode = "block_comment";
          state.depth = depth;
        }
        i = j;
        continue;
      }
      if (cfg.rustAttr && ch === "#" && (line[i + 1] === "[" || line[i + 1] === "!" && line[i + 2] === "[")) {
        let j = i + (line[i + 1] === "!" ? 3 : 2);
        let bracketDepth = 1;
        while (j < line.length && bracketDepth > 0) {
          if (line[j] === "[") bracketDepth += 1;
          else if (line[j] === "]") bracketDepth -= 1;
          j += 1;
        }
        pushToken(tokens, "tok-meta", line.slice(i, j));
        i = j;
        continue;
      }
      if (cfg.atDecorator && ch === "@" && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
        let j = i + 2;
        while (j < line.length && /[A-Za-z0-9_.]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-meta", line.slice(i, j));
        prevSigChar = "@";
        i = j;
        continue;
      }
      if (cfg.rustRawString && (ch === "r" || ch === "b" && line[i + 1] === "r")) {
        let probe = ch === "b" ? i + 2 : i + 1;
        let hashes = 0;
        while (probe < line.length && line[probe] === "#") {
          hashes += 1;
          probe += 1;
        }
        if (line[probe] === '"') {
          const closing = '"' + "#".repeat(hashes);
          const end = line.indexOf(closing, probe + 1);
          if (end >= 0) {
            const stop = end + closing.length;
            pushToken(tokens, "tok-str", line.slice(i, stop));
            i = stop;
          } else {
            pushToken(tokens, "tok-str", line.slice(i));
            state.mode = "rust_raw";
            state.hashes = hashes;
            break;
          }
          prevSigChar = '"';
          continue;
        }
      }
      if (cfg.tripleQuote && (line.startsWith('"""', i) || cfg.singleQuoteString && line.startsWith("'''", i))) {
        const delim = line.slice(i, i + 3);
        let j = i + 3;
        let closed = false;
        while (j < line.length) {
          if (line[j] === "\\") {
            j += 2;
            continue;
          }
          if (line.startsWith(delim, j)) {
            j += 3;
            closed = true;
            break;
          }
          j += 1;
        }
        pushToken(tokens, "tok-str", line.slice(i, j));
        if (!closed) {
          state.mode = delim === '"""' ? "triple_dq" : "triple_sq";
        }
        prevSigChar = '"';
        i = j;
        continue;
      }
      if (cfg.backtickString && ch === "`") {
        let j = i + 1;
        let closed = false;
        while (j < line.length) {
          if (line[j] === "\\") {
            j += 2;
            continue;
          }
          if (line[j] === "`") {
            j += 1;
            closed = true;
            break;
          }
          j += 1;
        }
        pushToken(tokens, "tok-str", line.slice(i, j));
        if (!closed) {
          state.mode = "backtick";
        }
        prevSigChar = "`";
        i = j;
        continue;
      }
      if (ch === '"') {
        const end = scanQuotedString(line, i, '"');
        pushToken(tokens, "tok-str", line.slice(i, end));
        prevSigChar = '"';
        i = end;
        continue;
      }
      if (ch === "'") {
        if (cfg.singleQuoteString) {
          const end = scanQuotedString(line, i, "'");
          pushToken(tokens, "tok-str", line.slice(i, end));
          prevSigChar = "'";
          i = end;
          continue;
        }
        if (cfg.charLiteral) {
          const charMatch = /^'(?:\\(?:u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|.)|[^'\\])'/.exec(line.slice(i));
          if (charMatch) {
            pushToken(tokens, "tok-str", charMatch[0]);
            prevSigChar = "'";
            i += charMatch[0].length;
            continue;
          }
        }
        if (cfg.rustLifetime && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
          let j = i + 2;
          while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
          pushToken(tokens, "tok-meta", line.slice(i, j));
          prevSigChar = "'";
          i = j;
          continue;
        }
      }
      if (cfg.dollarVar && ch === "$" && i + 1 < line.length && /[A-Za-z_]/.test(line[i + 1])) {
        let j = i + 2;
        while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-attr", line.slice(i, j));
        prevSigChar = "$";
        i = j;
        continue;
      }
      if (isDigit(ch) || ch === "." && i + 1 < line.length && isDigit(line[i + 1])) {
        const end = scanNumber(line, i);
        pushToken(tokens, "tok-num", line.slice(i, end));
        prevSigChar = "0";
        i = end;
        continue;
      }
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < line.length && isIdentPart(line[j])) j += 1;
        const word = line.slice(i, j);
        let lookahead = j;
        while (lookahead < line.length && (line[lookahead] === " " || line[lookahead] === "	")) {
          lookahead += 1;
        }
        const nextCh = line[lookahead] || "";
        let kind = null;
        if (cfg.keywords.has(word)) {
          kind = "tok-kw";
        } else if (cfg.types.has(word)) {
          kind = "tok-type";
        } else if (nextCh === "(" || cfg.rustAttr && nextCh === "!" && line[lookahead + 1] === "(") {
          kind = "tok-fn";
        } else if (prevSigChar === ".") {
          kind = "tok-prop";
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
          kind = "tok-type";
        } else if (/^[A-Z][A-Z0-9_]{2,}$/.test(word)) {
          kind = "tok-attr";
        }
        pushToken(tokens, kind, word);
        prevSigChar = "a";
        i = j;
        continue;
      }
      if (/[=<>!+\-*/%&|^~?:.]/.test(ch)) {
        pushToken(tokens, "tok-op", ch);
        prevSigChar = ch;
        i += 1;
        continue;
      }
      pushToken(tokens, null, ch);
      prevSigChar = ch;
      i += 1;
    }
    return tokens;
  }
  function tokenizeJsonLine(line, state) {
    const tokens = [];
    let i = continueMultiLineState(line, state, tokens, false);
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "	") {
        let j = i + 1;
        while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
        pushToken(tokens, null, line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "/" && line[i + 1] === "/") {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (ch === "/" && line[i + 1] === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end >= 0) {
          pushToken(tokens, "tok-cmt", line.slice(i, end + 2));
          i = end + 2;
        } else {
          pushToken(tokens, "tok-cmt", line.slice(i));
          state.mode = "block_comment";
          state.depth = 1;
          break;
        }
        continue;
      }
      if (ch === '"') {
        const end = scanQuotedString(line, i, '"');
        let look = end;
        while (look < line.length && (line[look] === " " || line[look] === "	")) look += 1;
        const kind = line[look] === ":" ? "tok-prop" : "tok-str";
        pushToken(tokens, kind, line.slice(i, end));
        i = end;
        continue;
      }
      if (ch === "-" || isDigit(ch)) {
        if (ch === "-" && (i + 1 >= line.length || !isDigit(line[i + 1]))) {
          pushToken(tokens, "tok-op", ch);
          i += 1;
          continue;
        }
        const end = scanNumber(line, ch === "-" ? i + 1 : i);
        pushToken(tokens, "tok-num", line.slice(i, end));
        i = end;
        continue;
      }
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < line.length && isIdentPart(line[j])) j += 1;
        const word = line.slice(i, j);
        pushToken(
          tokens,
          word === "true" || word === "false" || word === "null" ? "tok-kw" : null,
          word
        );
        i = j;
        continue;
      }
      if (ch === ":") {
        pushToken(tokens, "tok-op", ch);
        i += 1;
        continue;
      }
      pushToken(tokens, null, ch);
      i += 1;
    }
    return tokens;
  }
  function tokenizeYamlValue(text, tokens) {
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === " " || ch === "	") {
        let j2 = i + 1;
        while (j2 < text.length && (text[j2] === " " || text[j2] === "	")) j2 += 1;
        pushToken(tokens, null, text.slice(i, j2));
        i = j2;
        continue;
      }
      if (ch === "#" && (i === 0 || text[i - 1] === " " || text[i - 1] === "	")) {
        pushToken(tokens, "tok-cmt", text.slice(i));
        return;
      }
      if (ch === '"' || ch === "'") {
        const end = scanQuotedString(text, i, ch);
        pushToken(tokens, "tok-str", text.slice(i, end));
        i = end;
        continue;
      }
      if ((ch === "&" || ch === "*") && i + 1 < text.length && /[A-Za-z0-9_-]/.test(text[i + 1])) {
        let j2 = i + 2;
        while (j2 < text.length && /[A-Za-z0-9_-]/.test(text[j2])) j2 += 1;
        pushToken(tokens, "tok-meta", text.slice(i, j2));
        i = j2;
        continue;
      }
      if (ch === "!" && i + 1 < text.length && !/\s/.test(text[i + 1])) {
        let j2 = i + 1;
        while (j2 < text.length && !/\s/.test(text[j2])) j2 += 1;
        pushToken(tokens, "tok-type", text.slice(i, j2));
        i = j2;
        continue;
      }
      if (ch === "|" || ch === ">" || ch === "[" || ch === "]" || ch === "{" || ch === "}" || ch === ",") {
        pushToken(tokens, "tok-op", ch);
        i += 1;
        continue;
      }
      let j = i;
      while (j < text.length && !/[\s,[\]{}]/.test(text[j])) {
        if (text[j] === "#" && j > i && /\s/.test(text[j - 1])) break;
        j += 1;
      }
      const word = text.slice(i, j);
      if (/^(?:true|false|null|~|yes|no|on|off)$/i.test(word)) {
        pushToken(tokens, "tok-kw", word);
      } else if (/^-?(?:0x[0-9a-fA-F]+|0o[0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(word)) {
        pushToken(tokens, "tok-num", word);
      } else {
        pushToken(tokens, "tok-str", word);
      }
      i = j;
    }
  }
  function tokenizeYamlLine(line) {
    const tokens = [];
    const trimmed = line.trim();
    if (!trimmed) {
      pushToken(tokens, null, line);
      return tokens;
    }
    if (trimmed.startsWith("#")) {
      pushToken(tokens, "tok-cmt", line);
      return tokens;
    }
    if (/^(?:---|\.\.\.)(?:\s|$)/.test(trimmed)) {
      pushToken(tokens, "tok-meta", line);
      return tokens;
    }
    const keyMatch = /^(\s*)(-\s+)?([^:#\n"'][^:\n]*?|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')(\s*:)(.*)$/.exec(line);
    if (keyMatch) {
      pushToken(tokens, null, keyMatch[1]);
      if (keyMatch[2]) pushToken(tokens, "tok-op", keyMatch[2]);
      pushToken(tokens, "tok-prop", keyMatch[3]);
      pushToken(tokens, "tok-op", keyMatch[4]);
      tokenizeYamlValue(keyMatch[5], tokens);
      return tokens;
    }
    const listMatch = /^(\s*)(-\s+)(.*)$/.exec(line);
    if (listMatch) {
      pushToken(tokens, null, listMatch[1]);
      pushToken(tokens, "tok-op", listMatch[2]);
      tokenizeYamlValue(listMatch[3], tokens);
      return tokens;
    }
    tokenizeYamlValue(line, tokens);
    return tokens;
  }
  function tokenizeIniOrTomlLine(line, isToml) {
    const tokens = [];
    const trimmed = line.trim();
    if (!trimmed) {
      pushToken(tokens, null, line);
      return tokens;
    }
    if (trimmed.startsWith("#") || !isToml && trimmed.startsWith(";")) {
      pushToken(tokens, "tok-cmt", line);
      return tokens;
    }
    if (/^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/.test(line)) {
      const m = /^(\s*)(\[{1,2}[^\]]+\]{1,2})(.*)$/.exec(line);
      if (m) {
        pushToken(tokens, null, m[1]);
        pushToken(tokens, "tok-tag", m[2]);
        if (m[3]) pushToken(tokens, "tok-cmt", m[3]);
        return tokens;
      }
    }
    const kv = /^(\s*)(export\s+)?([^=#;\n]+?)(\s*=\s*)(.*)$/.exec(line);
    if (kv) {
      pushToken(tokens, null, kv[1]);
      if (kv[2]) pushToken(tokens, "tok-kw", kv[2]);
      pushToken(tokens, "tok-prop", kv[3]);
      pushToken(tokens, "tok-op", kv[4]);
      tokenizeYamlValue(kv[5], tokens);
      return tokens;
    }
    pushToken(tokens, null, line);
    return tokens;
  }
  function tokenizeMarkupLine(line, state) {
    const tokens = [];
    let i = continueMultiLineState(line, state, tokens, false);
    while (i < line.length) {
      if (line.startsWith("<!--", i)) {
        const end = line.indexOf("-->", i + 4);
        if (end >= 0) {
          pushToken(tokens, "tok-cmt", line.slice(i, end + 3));
          i = end + 3;
        } else {
          pushToken(tokens, "tok-cmt", line.slice(i));
          state.mode = "xml_comment";
          break;
        }
        continue;
      }
      if (line.startsWith("<!", i) || line.startsWith("<?", i)) {
        const end = line.indexOf(">", i + 2);
        const stop2 = end >= 0 ? end + 1 : line.length;
        pushToken(tokens, "tok-meta", line.slice(i, stop2));
        i = stop2;
        continue;
      }
      if (line[i] === "<" && i + 1 < line.length && /[A-Za-z/]/.test(line[i + 1])) {
        const isClose = line[i + 1] === "/";
        pushToken(tokens, "tok-op", isClose ? "</" : "<");
        i += isClose ? 2 : 1;
        let nameEnd = i;
        while (nameEnd < line.length && /[A-Za-z0-9:_-]/.test(line[nameEnd])) nameEnd += 1;
        if (nameEnd > i) {
          pushToken(tokens, "tok-tag", line.slice(i, nameEnd));
          i = nameEnd;
        }
        while (i < line.length) {
          const ch = line[i];
          if (ch === ">") {
            pushToken(tokens, "tok-op", ">");
            i += 1;
            break;
          }
          if (ch === "/" && line[i + 1] === ">") {
            pushToken(tokens, "tok-op", "/>");
            i += 2;
            break;
          }
          if (ch === " " || ch === "	") {
            let j = i + 1;
            while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
            pushToken(tokens, null, line.slice(i, j));
            i = j;
            continue;
          }
          if (ch === '"' || ch === "'") {
            const end = scanQuotedString(line, i, ch);
            pushToken(tokens, "tok-str", line.slice(i, end));
            i = end;
            continue;
          }
          if (ch === "=") {
            pushToken(tokens, "tok-op", "=");
            i += 1;
            continue;
          }
          let attrEnd = i;
          while (attrEnd < line.length && !/[\s=/>"']/.test(line[attrEnd])) attrEnd += 1;
          if (attrEnd > i) {
            pushToken(tokens, "tok-attr", line.slice(i, attrEnd));
            i = attrEnd;
          } else {
            pushToken(tokens, null, ch);
            i += 1;
          }
        }
        continue;
      }
      const nextTag = line.indexOf("<", i + 1);
      const stop = nextTag >= 0 ? nextTag : line.length;
      pushToken(tokens, null, line.slice(i, stop));
      i = stop;
    }
    return tokens;
  }
  function tokenizeCssLine(line, state) {
    const tokens = [];
    let i = continueMultiLineState(line, state, tokens, false);
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "	") {
        let j = i + 1;
        while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
        pushToken(tokens, null, line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "/" && line[i + 1] === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end >= 0) {
          pushToken(tokens, "tok-cmt", line.slice(i, end + 2));
          i = end + 2;
        } else {
          pushToken(tokens, "tok-cmt", line.slice(i));
          state.mode = "block_comment";
          state.depth = 1;
          break;
        }
        continue;
      }
      if (ch === "/" && line[i + 1] === "/") {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (ch === '"' || ch === "'") {
        const end = scanQuotedString(line, i, ch);
        pushToken(tokens, "tok-str", line.slice(i, end));
        i = end;
        continue;
      }
      if (ch === "@" && i + 1 < line.length && /[A-Za-z-]/.test(line[i + 1])) {
        let j = i + 2;
        while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-kw", line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "!" && line.slice(i).startsWith("!important")) {
        pushToken(tokens, "tok-kw", "!important");
        i += 10;
        continue;
      }
      if (ch === "-" && line[i + 1] === "-") {
        let j = i + 2;
        while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-attr", line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "#" && i + 1 < line.length && /[0-9a-fA-F]/.test(line[i + 1])) {
        let j = i + 1;
        while (j < line.length && /[0-9a-fA-F]/.test(line[j])) j += 1;
        const hexLen = j - i - 1;
        pushToken(tokens, hexLen === 3 || hexLen === 4 || hexLen === 6 || hexLen === 8 ? "tok-num" : "tok-tag", line.slice(i, j));
        i = j;
        continue;
      }
      if (isDigit(ch) || ch === "." && i + 1 < line.length && isDigit(line[i + 1])) {
        let j = scanNumber(line, i);
        while (j < line.length && /[a-zA-Z%]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-num", line.slice(i, j));
        i = j;
        continue;
      }
      if (/[A-Za-z_-]/.test(ch)) {
        let j = i + 1;
        while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
        const word = line.slice(i, j);
        let look = j;
        while (look < line.length && (line[look] === " " || line[look] === "	")) look += 1;
        if (line[look] === "(") {
          pushToken(tokens, "tok-fn", word);
        } else if (line[look] === ":" && line[look + 1] !== ":") {
          pushToken(tokens, "tok-prop", word);
        } else {
          pushToken(tokens, null, word);
        }
        i = j;
        continue;
      }
      if (ch === "." && i + 1 < line.length && /[A-Za-z_-]/.test(line[i + 1])) {
        let j = i + 2;
        while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-tag", line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === ":" || ch === ";" || ch === "{" || ch === "}") {
        pushToken(tokens, "tok-op", ch);
        i += 1;
        continue;
      }
      pushToken(tokens, null, ch);
      i += 1;
    }
    return tokens;
  }
  function tokenizeShellLine(line, isDockerfile) {
    const tokens = [];
    const trimmed = line.trim();
    if (trimmed.startsWith("#!")) {
      pushToken(tokens, "tok-meta", line);
      return tokens;
    }
    if (trimmed.startsWith("#")) {
      pushToken(tokens, "tok-cmt", line);
      return tokens;
    }
    let i = 0;
    let atCommandStart = true;
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "	") {
        let j = i + 1;
        while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
        pushToken(tokens, null, line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        const end = scanQuotedString(line, i, ch);
        pushToken(tokens, "tok-str", line.slice(i, end));
        atCommandStart = false;
        i = end;
        continue;
      }
      if (ch === "$") {
        let j = i + 1;
        if (line[j] === "{") {
          const close = line.indexOf("}", j + 1);
          j = close >= 0 ? close + 1 : line.length;
        } else if (line[j] === "(") {
          j += 1;
        } else if (j < line.length && /[A-Za-z0-9_?*@#!-]/.test(line[j])) {
          j += 1;
          while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
        }
        pushToken(tokens, "tok-attr", line.slice(i, j));
        atCommandStart = false;
        i = j;
        continue;
      }
      if (ch === "|" || ch === "&" || ch === ";" || ch === ">" || ch === "<") {
        pushToken(tokens, "tok-op", ch);
        atCommandStart = ch === "|" || ch === "&" || ch === ";";
        i += 1;
        continue;
      }
      if (ch === "-" && i + 1 < line.length && /[A-Za-z0-9-]/.test(line[i + 1]) && (i === 0 || /\s/.test(line[i - 1]))) {
        let j = i + 1;
        while (j < line.length && /[A-Za-z0-9_-]/.test(line[j])) j += 1;
        pushToken(tokens, "tok-prop", line.slice(i, j));
        atCommandStart = false;
        i = j;
        continue;
      }
      if (isDigit(ch) && (i === 0 || /[\s=]/.test(line[i - 1]))) {
        const end = scanNumber(line, i);
        if (end === line.length || /[\s;|&<>)]/.test(line[end])) {
          pushToken(tokens, "tok-num", line.slice(i, end));
          atCommandStart = false;
          i = end;
          continue;
        }
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < line.length && /[A-Za-z0-9_.-]/.test(line[j])) j += 1;
        const word = line.slice(i, j);
        if (line[j] === "=" && !word.includes(".") && !word.includes("-")) {
          pushToken(tokens, "tok-prop", word);
          pushToken(tokens, "tok-op", "=");
          atCommandStart = false;
          i = j + 1;
          continue;
        }
        if (isDockerfile && atCommandStart && DOCKERFILE_INSTRUCTIONS.has(word.toLowerCase())) {
          pushToken(tokens, "tok-kw", word);
        } else if (SHELL_KEYWORDS.has(word)) {
          pushToken(tokens, "tok-kw", word);
        } else if (atCommandStart) {
          pushToken(tokens, "tok-fn", word);
        } else {
          pushToken(tokens, null, word);
        }
        atCommandStart = false;
        i = j;
        continue;
      }
      pushToken(tokens, null, ch);
      atCommandStart = false;
      i += 1;
    }
    return tokens;
  }
  function tokenizeSqlLine(line, state) {
    const tokens = [];
    let i = continueMultiLineState(line, state, tokens, false);
    while (i < line.length) {
      const ch = line[i];
      if (ch === " " || ch === "	") {
        let j = i + 1;
        while (j < line.length && (line[j] === " " || line[j] === "	")) j += 1;
        pushToken(tokens, null, line.slice(i, j));
        i = j;
        continue;
      }
      if (ch === "-" && line[i + 1] === "-") {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (ch === "/" && line[i + 1] === "*") {
        const end = line.indexOf("*/", i + 2);
        if (end >= 0) {
          pushToken(tokens, "tok-cmt", line.slice(i, end + 2));
          i = end + 2;
        } else {
          pushToken(tokens, "tok-cmt", line.slice(i));
          state.mode = "block_comment";
          state.depth = 1;
          break;
        }
        continue;
      }
      if (ch === "'" || ch === '"') {
        const end = scanQuotedString(line, i, ch);
        pushToken(tokens, ch === "'" ? "tok-str" : "tok-prop", line.slice(i, end));
        i = end;
        continue;
      }
      if (isDigit(ch)) {
        const end = scanNumber(line, i);
        pushToken(tokens, "tok-num", line.slice(i, end));
        i = end;
        continue;
      }
      if (/[A-Za-z_]/.test(ch)) {
        let j = i + 1;
        while (j < line.length && /[A-Za-z0-9_]/.test(line[j])) j += 1;
        const word = line.slice(i, j);
        const lower = word.toLowerCase();
        if (SQL_KEYWORDS.has(lower)) {
          pushToken(tokens, "tok-kw", word);
        } else if (SQL_TYPES.has(lower)) {
          pushToken(tokens, "tok-type", word);
        } else if (line[j] === "(") {
          pushToken(tokens, "tok-fn", word);
        } else {
          pushToken(tokens, null, word);
        }
        i = j;
        continue;
      }
      if (/[=<>!+\-*/%]/.test(ch)) {
        pushToken(tokens, "tok-op", ch);
        i += 1;
        continue;
      }
      pushToken(tokens, null, ch);
      i += 1;
    }
    return tokens;
  }
  function tokenizeDiffLine(line) {
    if (line.startsWith("+++ ") || line.startsWith("--- ") || line.startsWith("diff --git ") || line.startsWith("index ") || line.startsWith("@@ ")) {
      return { tokens: [{ kind: "tok-diff-hdr", text: line }], diffKind: "hdr" };
    }
    if (line.startsWith("+")) {
      return { tokens: [{ kind: "tok-diff-add", text: line }], diffKind: "add" };
    }
    if (line.startsWith("-")) {
      return { tokens: [{ kind: "tok-diff-del", text: line }], diffKind: "del" };
    }
    return { tokens: [{ kind: null, text: line }], diffKind: null };
  }
  function tokenizeMakefileLine(line) {
    const tokens = [];
    if (line.trim().startsWith("#")) {
      pushToken(tokens, "tok-cmt", line);
      return tokens;
    }
    const targetMatch = /^([A-Za-z0-9_./%-]+)(\s*:(?!=))(.*)$/.exec(line);
    if (targetMatch && !line.startsWith("	")) {
      pushToken(tokens, targetMatch[1].startsWith(".") ? "tok-meta" : "tok-fn", targetMatch[1]);
      pushToken(tokens, "tok-op", targetMatch[2]);
      pushToken(tokens, null, targetMatch[3]);
      return tokens;
    }
    let i = 0;
    while (i < line.length) {
      if (line[i] === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        pushToken(tokens, "tok-cmt", line.slice(i));
        break;
      }
      if (line[i] === "$" && (line[i + 1] === "(" || line[i + 1] === "{")) {
        const closeChar = line[i + 1] === "(" ? ")" : "}";
        const end = line.indexOf(closeChar, i + 2);
        const stop = end >= 0 ? end + 1 : line.length;
        pushToken(tokens, "tok-attr", line.slice(i, stop));
        i = stop;
        continue;
      }
      if (line[i] === "$" && i + 1 < line.length && /[@<^?*+]/.test(line[i + 1])) {
        pushToken(tokens, "tok-attr", line.slice(i, i + 2));
        i += 2;
        continue;
      }
      if (line[i] === '"' || line[i] === "'") {
        const end = scanQuotedString(line, i, line[i]);
        pushToken(tokens, "tok-str", line.slice(i, end));
        i = end;
        continue;
      }
      pushToken(tokens, null, line[i]);
      i += 1;
    }
    return tokens;
  }
  function tokenizeMarkdownLine(line) {
    const tokens = [];
    const trimmed = line.trim();
    if (/^#{1,6}\s/.test(trimmed)) {
      pushToken(tokens, "tok-tag", line);
      return tokens;
    }
    if (/^```/.test(trimmed)) {
      pushToken(tokens, "tok-meta", line);
      return tokens;
    }
    if (/^>\s?/.test(trimmed)) {
      pushToken(tokens, "tok-cmt", line);
      return tokens;
    }
    const listPrefix = /^(\s*(?:[-*+]|\d+\.)\s+)(.*)$/.exec(line);
    let body = line;
    if (listPrefix) {
      pushToken(tokens, "tok-op", listPrefix[1]);
      body = listPrefix[2];
    }
    const inlineRe = /`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\([^)\n]+\)/g;
    let cursor = 0;
    let m;
    while ((m = inlineRe.exec(body)) !== null) {
      if (m.index > cursor) {
        pushToken(tokens, null, body.slice(cursor, m.index));
      }
      const match = m[0];
      if (match.startsWith("`")) {
        pushToken(tokens, "tok-str", match);
      } else if (match.startsWith("**")) {
        pushToken(tokens, "tok-kw", match);
      } else {
        pushToken(tokens, "tok-fn", match);
      }
      cursor = m.index + match.length;
    }
    if (cursor < body.length) {
      pushToken(tokens, null, body.slice(cursor));
    }
    return tokens;
  }
  function tokenizeLineByGrammar(line, grammar, state) {
    switch (grammar) {
      case "diff":
        return tokenizeDiffLine(line);
      case "json":
        return { tokens: tokenizeJsonLine(line, state) };
      case "yaml":
        return { tokens: tokenizeYamlLine(line) };
      case "toml":
        return { tokens: tokenizeIniOrTomlLine(line, true) };
      case "ini":
        return { tokens: tokenizeIniOrTomlLine(line, false) };
      case "markup":
        return { tokens: tokenizeMarkupLine(line, state) };
      case "css":
        return { tokens: tokenizeCssLine(line, state) };
      case "shell":
        return { tokens: tokenizeShellLine(line, false) };
      case "dockerfile":
        return { tokens: tokenizeShellLine(line, true) };
      case "sql":
        return { tokens: tokenizeSqlLine(line, state) };
      case "makefile":
        return { tokens: tokenizeMakefileLine(line) };
      case "markdown":
        return { tokens: tokenizeMarkdownLine(line) };
      default: {
        const cfg = GRAMMAR_CONFIGS[grammar];
        if (!cfg) return { tokens: [{ kind: null, text: line }] };
        return { tokens: tokenizeCStyleLine(line, cfg, state) };
      }
    }
  }
  function appendTokensToElement(target, tokens) {
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok.text) continue;
      if (!tok.kind) {
        target.append(document.createTextNode(tok.text));
      } else {
        const span = document.createElement("span");
        span.className = tok.kind;
        span.textContent = tok.text;
        target.append(span);
      }
    }
  }
  function renderHighlightedCodeView(source, opts = {}) {
    const normalized = source.replace(/\r\n?/g, "\n");
    const lines = normalized.length === 0 ? [""] : normalized.split("\n");
    if (lines.length > 1 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    const language = detectCodeLanguage(opts.filename, opts.langHint);
    const viewer = document.createElement("div");
    viewer.className = "term-code-viewer";
    viewer.dataset.wrap = String(opts.wrap !== false);
    if (language) {
      viewer.dataset.lang = language.id;
    }
    const gutterDigits = Math.max(2, String(lines.length).length);
    viewer.style.setProperty("--term-code-gutter-ch", String(gutterDigits));
    const state = { mode: "none", depth: 0, hashes: 0 };
    const frag = document.createDocumentFragment();
    let byteOffset = 0;
    let highlightCapped = false;
    for (let idx = 0; idx < lines.length; idx++) {
      const lineText = lines[idx];
      const lineNo = idx + 1;
      const row = document.createElement("div");
      row.className = "term-code-line";
      row.dataset.line = String(lineNo);
      const ln = document.createElement("span");
      ln.className = "term-code-ln";
      ln.setAttribute("aria-hidden", "true");
      ln.textContent = String(lineNo);
      const src = document.createElement("span");
      src.className = "term-code-src";
      const withinCap = idx < MAX_HIGHLIGHT_LINES && byteOffset < MAX_HIGHLIGHT_BYTES;
      if (language && withinCap) {
        const { tokens, diffKind } = tokenizeLineByGrammar(lineText, language.grammar, state);
        if (diffKind) {
          row.dataset.diff = diffKind;
        }
        if (tokens.length > 0 && (tokens.length > 1 || tokens[0].text.length > 0)) {
          appendTokensToElement(src, tokens);
        } else {
          src.textContent = "\n";
        }
      } else {
        if (language && !withinCap) {
          highlightCapped = true;
        }
        src.textContent = lineText.length > 0 ? lineText : "\n";
      }
      byteOffset += lineText.length + 1;
      row.append(ln, src);
      frag.append(row);
    }
    viewer.append(frag);
    return {
      el: viewer,
      language,
      lineCount: lines.length,
      highlightCapped
    };
  }
  function renderHighlightedMarkdownCode(codeEl, source, langHint) {
    const language = detectCodeLanguage(langHint, langHint);
    if (!language || source.length > MAX_HIGHLIGHT_BYTES) {
      codeEl.textContent = source;
      return;
    }
    codeEl.dataset.lang = language.id;
    const normalized = source.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    if (lines.length > MAX_HIGHLIGHT_LINES) {
      codeEl.textContent = source;
      return;
    }
    const state = { mode: "none", depth: 0, hashes: 0 };
    const frag = document.createDocumentFragment();
    for (let i = 0; i < lines.length; i++) {
      const { tokens } = tokenizeLineByGrammar(lines[i], language.grammar, state);
      for (let t = 0; t < tokens.length; t++) {
        const tok = tokens[t];
        if (!tok.text) continue;
        if (!tok.kind) {
          frag.append(document.createTextNode(tok.text));
        } else {
          const span = document.createElement("span");
          span.className = tok.kind;
          span.textContent = tok.text;
          frag.append(span);
        }
      }
      if (i < lines.length - 1) {
        frag.append(document.createTextNode("\n"));
      }
    }
    codeEl.replaceChildren(frag);
  }

  // terminal/preview/markdown.ts
  function openExternalUrl(href) {
    if (!/^https?:\/\//i.test(href)) return;
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "open-external-url", url: href }, "*");
    } else {
      window.open(href, "_blank", "noopener,noreferrer");
    }
  }
  function appendInlineMarkdown(container, text, onOpenRelativeFile) {
    const tokenRe = /`([^`\n]+)`|\[([^\]\n]+)\]\(((?:\([^)\s]*\)|[^)\s])+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
    let cursor = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      if (m.index > cursor) {
        container.append(document.createTextNode(text.slice(cursor, m.index)));
      }
      if (m[1] !== void 0) {
        const code = document.createElement("code");
        code.className = "term-md-inline-code";
        code.textContent = m[1];
        container.append(code);
      } else if (m[2] !== void 0 && m[3] !== void 0) {
        const label = m[2];
        const href = m[3].trim();
        if (/^https?:\/\//i.test(href)) {
          const a = document.createElement("a");
          a.className = "term-md-link";
          a.href = href;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = label;
          a.addEventListener("click", (ev) => {
            ev.preventDefault();
            openExternalUrl(href);
          });
          container.append(a);
        } else if (onOpenRelativeFile && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href) && !href.startsWith("#")) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "term-md-file-link";
          btn.textContent = label;
          btn.title = href;
          btn.addEventListener("click", () => onOpenRelativeFile(href));
          container.append(btn);
        } else {
          container.append(document.createTextNode(label));
        }
      } else if (m[4] !== void 0) {
        const strong = document.createElement("strong");
        strong.textContent = m[4];
        container.append(strong);
      } else if (m[5] !== void 0) {
        const em = document.createElement("em");
        em.textContent = m[5];
        container.append(em);
      }
      cursor = m.index + m[0].length;
    }
    if (cursor < text.length) {
      container.append(document.createTextNode(text.slice(cursor)));
    }
  }
  function splitGfmTableRow(rawLine) {
    let s = rawLine.trim();
    if (s.startsWith("|")) s = s.slice(1);
    if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
    const cells = [];
    let current = "";
    let inCode = false;
    for (let idx = 0; idx < s.length; idx++) {
      const ch = s[idx];
      if (ch === "\\" && idx + 1 < s.length && s[idx + 1] === "|" && !inCode) {
        current += "|";
        idx += 1;
        continue;
      }
      if (ch === "`") {
        inCode = !inCode;
        current += ch;
        continue;
      }
      if (ch === "|" && !inCode) {
        cells.push(current.trim());
        current = "";
        continue;
      }
      current += ch;
    }
    cells.push(current.trim());
    return cells;
  }
  function parseGfmTableDelimiterRow(rawLine) {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.includes("|")) return null;
    const cells = splitGfmTableRow(trimmed);
    if (cells.length === 0) return null;
    const aligns = [];
    for (const cell of cells) {
      if (!/^:?-+:?$/.test(cell)) return null;
      const left = cell.startsWith(":");
      const right = cell.endsWith(":");
      if (left && right) aligns.push("center");
      else if (right) aligns.push("right");
      else if (left) aligns.push("left");
      else aligns.push(null);
    }
    return aligns;
  }
  function isGfmTableStart(lines, idx) {
    if (idx + 1 >= lines.length) return null;
    const headerLine = lines[idx];
    if (!headerLine.includes("|")) return null;
    const aligns = parseGfmTableDelimiterRow(lines[idx + 1]);
    if (!aligns || aligns.length === 0) return null;
    const headers = splitGfmTableRow(headerLine);
    if (headers.length !== aligns.length) return null;
    return aligns;
  }
  function renderSafeMarkdown(source, onOpenRelativeFile) {
    const frag = document.createDocumentFragment();
    const normalized = source.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([^\s`~]*)/);
      if (fenceMatch) {
        const fenceChar = fenceMatch[1][0];
        const fenceLen = fenceMatch[1].length;
        const lang = fenceMatch[2] || "";
        const codeLines = [];
        i += 1;
        while (i < lines.length) {
          const closeTrimmed = lines[i].trim();
          let run = 0;
          while (run < closeTrimmed.length && closeTrimmed[run] === fenceChar) run += 1;
          if (run >= fenceLen && run === closeTrimmed.length) {
            break;
          }
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const wrap = document.createElement("div");
        wrap.className = "term-md-code-block";
        if (lang) {
          const badge = document.createElement("div");
          badge.className = "term-md-code-lang";
          badge.textContent = lang;
          wrap.append(badge);
        }
        const pre = document.createElement("pre");
        pre.className = "term-md-pre";
        const code = document.createElement("code");
        renderHighlightedMarkdownCode(code, codeLines.join("\n"), lang);
        pre.append(code);
        wrap.append(pre);
        frag.append(wrap);
        continue;
      }
      const headingMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*#*\s*$/);
      if (headingMatch) {
        const level = Math.min(4, Math.max(1, headingMatch[1].length));
        const tag = `h${level}`;
        const h = document.createElement(tag);
        h.className = `term-md-h term-md-h${level}`;
        appendInlineMarkdown(h, headingMatch[2], onOpenRelativeFile);
        frag.append(h);
        i += 1;
        continue;
      }
      if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
        const hr = document.createElement("hr");
        hr.className = "term-md-hr";
        frag.append(hr);
        i += 1;
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
          i += 1;
        }
        const bq = document.createElement("blockquote");
        bq.className = "term-md-quote";
        appendInlineMarkdown(bq, quoteLines.join(" "), onOpenRelativeFile);
        frag.append(bq);
        continue;
      }
      if (/^\s*[-*+]\s+/.test(line)) {
        const ul = document.createElement("ul");
        ul.className = "term-md-list";
        while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
          const li = document.createElement("li");
          appendInlineMarkdown(li, lines[i].replace(/^\s*[-*+]\s+/, ""), onOpenRelativeFile);
          ul.append(li);
          i += 1;
        }
        frag.append(ul);
        continue;
      }
      if (/^\s*\d+\.\s+/.test(line)) {
        const ol = document.createElement("ol");
        ol.className = "term-md-list term-md-ol";
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const li = document.createElement("li");
          appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ""), onOpenRelativeFile);
          ol.append(li);
          i += 1;
        }
        frag.append(ol);
        continue;
      }
      const tableAligns = isGfmTableStart(lines, i);
      if (tableAligns) {
        const headerCells = splitGfmTableRow(lines[i]);
        const wrap = document.createElement("div");
        wrap.className = "term-md-table-wrap";
        const table = document.createElement("table");
        table.className = "term-md-table";
        const thead = document.createElement("thead");
        const headTr = document.createElement("tr");
        for (let col = 0; col < tableAligns.length; col++) {
          const th = document.createElement("th");
          const align = tableAligns[col];
          if (align) th.style.textAlign = align;
          appendInlineMarkdown(th, headerCells[col] ?? "", onOpenRelativeFile);
          headTr.append(th);
        }
        thead.append(headTr);
        table.append(thead);
        const tbody = document.createElement("tbody");
        i += 2;
        while (i < lines.length) {
          const rowLine = lines[i];
          const rowTrimmed = rowLine.trim();
          if (!rowTrimmed || !rowLine.includes("|") || /^\s*(?:#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(rowLine)) {
            break;
          }
          const cells = splitGfmTableRow(rowLine);
          const tr = document.createElement("tr");
          for (let col = 0; col < tableAligns.length; col++) {
            const td = document.createElement("td");
            const align = tableAligns[col];
            if (align) td.style.textAlign = align;
            appendInlineMarkdown(td, cells[col] ?? "", onOpenRelativeFile);
            tr.append(td);
          }
          tbody.append(tr);
          i += 1;
        }
        table.append(tbody);
        wrap.append(table);
        frag.append(wrap);
        continue;
      }
      const paraLines = [];
      while (i < lines.length && lines[i].trim() !== "" && !/^\s*(?:#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(lines[i]) && !isGfmTableStart(lines, i)) {
        paraLines.push(lines[i].trim());
        i += 1;
      }
      const p = document.createElement("p");
      p.className = "term-md-p";
      appendInlineMarkdown(p, paraLines.join(" "), onOpenRelativeFile);
      frag.append(p);
    }
    return frag;
  }

  // terminal/preview/rich.ts
  var MAX_TREE_NODES = 3e3;
  var MAX_TREE_DEPTH = 32;
  var LONG_STRING_CHAR_LIMIT = 240;
  var LONG_STRING_PREVIEW_LINES = 5;
  var DEFAULT_AUTO_EXPAND_DEPTH = 2;
  function extensionOf2(nameOrPath) {
    const clean = nameOrPath.replace(/\/+$/, "");
    const slash = clean.lastIndexOf("/");
    const base = slash >= 0 ? clean.slice(slash + 1) : clean;
    const dot = base.lastIndexOf(".");
    if (dot <= 0 || dot === base.length - 1) return "";
    return base.slice(dot + 1).toLowerCase();
  }
  function detectRichPreviewKind(nameOrPath) {
    const ext = extensionOf2(nameOrPath);
    if (ext === "html" || ext === "htm") return "html";
    if (ext === "json") return "json";
    if (ext === "jsonl") return "jsonl";
    return null;
  }
  function createBanner(text, tone = "info") {
    const el = document.createElement("div");
    el.className = "term-preview-truncated";
    if (tone === "warn") {
      el.dataset.tone = "warn";
    }
    el.textContent = text;
    return el;
  }
  function createModeButton(label, title) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "quiet-button term-preview-mode-btn";
    btn.textContent = label;
    if (title) btn.title = title;
    return btn;
  }
  function createSegmentedPair(leftLabel, rightLabel, initialActive, onSelect) {
    const group = document.createElement("div");
    group.className = "term-preview-mode-group";
    group.setAttribute("role", "group");
    const leftBtn = document.createElement("button");
    leftBtn.type = "button";
    leftBtn.className = "term-preview-mode-seg";
    leftBtn.textContent = leftLabel;
    const rightBtn = document.createElement("button");
    rightBtn.type = "button";
    rightBtn.className = "term-preview-mode-seg";
    rightBtn.textContent = rightLabel;
    const setActive = (side) => {
      leftBtn.setAttribute("aria-pressed", String(side === "left"));
      rightBtn.setAttribute("aria-pressed", String(side === "right"));
    };
    leftBtn.addEventListener("click", () => {
      setActive("left");
      onSelect("left");
    });
    rightBtn.addEventListener("click", () => {
      setActive("right");
      onSelect("right");
    });
    setActive(initialActive);
    group.append(leftBtn, rightBtn);
    return { group, leftBtn, rightBtn, setActive };
  }
  function createSourceCodeView(rawText, filename, langHint, ctx) {
    const highlighted = renderHighlightedCodeView(rawText, {
      filename,
      langHint,
      wrap: ctx.getTextWrapMode()
    });
    const el = highlighted.el;
    const wrapBtn = createModeButton("");
    const syncWrap = () => {
      const wrap = ctx.getTextWrapMode();
      el.dataset.wrap = String(wrap);
      wrapBtn.textContent = wrap ? "取消换行" : "自动换行";
      wrapBtn.setAttribute("aria-pressed", String(wrap));
    };
    wrapBtn.addEventListener("click", () => {
      ctx.setTextWrapMode(!ctx.getTextWrapMode());
      syncWrap();
    });
    syncWrap();
    return { el, wrapBtn };
  }
  var HTML_PREVIEW_CSP_META = `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'; child-src 'none'; form-action 'none';">`;
  function findUncommentedTagEnd(html, tagRegex) {
    let pos = 0;
    while (pos < html.length) {
      const commentIdx = html.indexOf("<!--", pos);
      const slice = commentIdx >= 0 ? html.slice(pos, commentIdx) : html.slice(pos);
      const match = tagRegex.exec(slice);
      if (match) {
        return pos + match.index + match[0].length;
      }
      if (commentIdx < 0) break;
      const commentEnd = html.indexOf("-->", commentIdx + 4);
      if (commentEnd < 0) break;
      pos = commentEnd + 3;
    }
    return -1;
  }
  function injectHtmlPreviewCsp(rawHtml) {
    const bodyOrScriptIdx = findUncommentedTagEnd(rawHtml, /<(?:body|script|style)(?:\s|>)/i);
    const preamble = bodyOrScriptIdx >= 0 ? rawHtml.slice(0, bodyOrScriptIdx) : rawHtml;
    const headEnd = findUncommentedTagEnd(preamble, /<head(?:\s[^>]*)?>/i);
    if (headEnd >= 0) {
      return rawHtml.slice(0, headEnd) + HTML_PREVIEW_CSP_META + rawHtml.slice(headEnd);
    }
    const htmlEnd = findUncommentedTagEnd(preamble, /<html(?:\s[^>]*)?>/i);
    if (htmlEnd >= 0) {
      return rawHtml.slice(0, htmlEnd) + HTML_PREVIEW_CSP_META + rawHtml.slice(htmlEnd);
    }
    const doctypeEnd = findUncommentedTagEnd(preamble, /<!doctype\b[^>]*>/i);
    if (doctypeEnd >= 0) {
      return rawHtml.slice(0, doctypeEnd) + HTML_PREVIEW_CSP_META + rawHtml.slice(doctypeEnd);
    }
    return HTML_PREVIEW_CSP_META + rawHtml;
  }
  function renderHtmlRichPreview(data, ctx) {
    const rawHtml = data.content ?? "";
    let viewMode = "preview";
    const metaItems = ["HTML", ctx.formatFileSize(data.size)];
    if (data.truncated) metaItems.push("已截断");
    ctx.setMetaItems(metaItems);
    ctx.subbarEl.hidden = false;
    const renderBody = () => {
      ctx.modeActionsEl.replaceChildren();
      ctx.contentEl.replaceChildren();
      const seg = createSegmentedPair(
        "预览",
        "源码",
        viewMode === "preview" ? "left" : "right",
        (side) => {
          const next = side === "left" ? "preview" : "source";
          if (next !== viewMode) {
            viewMode = next;
            renderBody();
          }
        }
      );
      if (data.truncated) {
        ctx.contentEl.append(createBanner("文件较大已截断，预览内容可能不完整"));
      }
      if (viewMode === "preview") {
        ctx.setContentMode("html-preview");
        ctx.modeActionsEl.append(seg.group);
        const wrap = document.createElement("div");
        wrap.className = "term-preview-html-frame-wrap";
        const iframe = document.createElement("iframe");
        iframe.className = "term-preview-html-frame";
        iframe.setAttribute("sandbox", "allow-scripts");
        iframe.setAttribute("referrerpolicy", "no-referrer");
        iframe.setAttribute("title", data.name || "HTML 预览");
        iframe.srcdoc = injectHtmlPreviewCsp(rawHtml);
        wrap.append(iframe);
        ctx.contentEl.append(wrap);
        ctx.onBodyRendered?.({ findSupported: false, fullscreenSupported: true });
      } else {
        ctx.setContentMode(null);
        const { el, wrapBtn } = createSourceCodeView(rawHtml, data.name || data.path, "html", ctx);
        ctx.modeActionsEl.append(wrapBtn, seg.group);
        ctx.contentEl.append(el);
        ctx.onBodyRendered?.({ findSupported: true, fullscreenSupported: true });
      }
    };
    renderBody();
  }
  function isPlainContainer(value) {
    return value !== null && typeof value === "object";
  }
  function summarizeContainerCount(value) {
    if (Array.isArray(value)) {
      return {
        open: "[",
        close: "]",
        count: value.length,
        badgeText: `[ ${value.length} 项 ]`
      };
    }
    const keys = Object.keys(value);
    return {
      open: "{",
      close: "}",
      count: keys.length,
      badgeText: `{ ${keys.length} 项 }`
    };
  }
  function buildTruncatedStringPreview(normalized) {
    const lines = normalized.split("\n");
    let clipped = normalized;
    let needsExpand = false;
    if (lines.length > LONG_STRING_PREVIEW_LINES) {
      clipped = lines.slice(0, LONG_STRING_PREVIEW_LINES).join("\n");
      needsExpand = true;
    }
    if (clipped.length > LONG_STRING_CHAR_LIMIT) {
      clipped = clipped.slice(0, LONG_STRING_CHAR_LIMIT).trimEnd();
      needsExpand = true;
    }
    return { preview: clipped, needsExpand };
  }
  function createPunct(text) {
    const span = document.createElement("span");
    span.className = "term-json-punct";
    span.textContent = text;
    return span;
  }
  function createCollapsibleTextBlock(normalized, extraTextClass) {
    const { preview, needsExpand } = buildTruncatedStringPreview(normalized);
    const wrap = document.createElement("div");
    wrap.className = "term-json-string-block";
    const textEl = document.createElement("div");
    textEl.className = extraTextClass ? `term-json-multiline ${extraTextClass}` : "term-json-multiline";
    textEl.textContent = needsExpand ? `${preview}…` : normalized;
    wrap.append(textEl);
    if (needsExpand) {
      let expanded = false;
      const toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.className = "term-json-string-toggle";
      const charCountLabel = normalized.length.toLocaleString("en-US");
      toggleBtn.textContent = `展开全文 (${charCountLabel} 字符)`;
      toggleBtn.setAttribute("aria-expanded", "false");
      toggleBtn.addEventListener("click", () => {
        expanded = !expanded;
        textEl.textContent = expanded ? normalized : `${preview}…`;
        toggleBtn.textContent = expanded ? "收起文本" : `展开全文 (${charCountLabel} 字符)`;
        toggleBtn.setAttribute("aria-expanded", String(expanded));
        wrap.dataset.expanded = String(expanded);
      });
      wrap.append(toggleBtn);
    }
    return wrap;
  }
  function createStringValueNode(raw) {
    const hasNewlines = raw.includes("\n") || raw.includes("\r");
    const isLong = raw.length > LONG_STRING_CHAR_LIMIT;
    if (!hasNewlines && !isLong) {
      const span = document.createElement("span");
      span.className = "term-json-string";
      span.textContent = JSON.stringify(raw);
      return span;
    }
    const normalized = raw.replace(/\r\n?/g, "\n");
    return createCollapsibleTextBlock(normalized);
  }
  function createPrimitiveValueNode(value) {
    if (typeof value === "string") {
      return createStringValueNode(value);
    }
    const span = document.createElement("span");
    if (typeof value === "number") {
      span.className = "term-json-number";
      span.textContent = String(value);
    } else if (typeof value === "boolean") {
      span.className = "term-json-boolean";
      span.textContent = value ? "true" : "false";
    } else if (value === null) {
      span.className = "term-json-null";
      span.textContent = "null";
    } else {
      span.className = "term-json-null";
      span.textContent = String(value);
    }
    return span;
  }
  function createKeySpan(key) {
    const keySpan = document.createElement("span");
    keySpan.className = "term-json-key";
    keySpan.textContent = JSON.stringify(key);
    return keySpan;
  }
  function buildJsonTreeNode(value, depth, budget, opts) {
    budget.count += 1;
    const trailing = opts?.trailingComma ?? false;
    const appendPrefix = (header) => {
      if (opts?.indexLabel) {
        const idxBadge = document.createElement("span");
        idxBadge.className = "term-json-line-index";
        idxBadge.textContent = opts.indexLabel;
        header.append(idxBadge);
      }
      if (opts?.keyName !== void 0) {
        header.append(createKeySpan(opts.keyName), createPunct(": "));
      }
    };
    if (!isPlainContainer(value)) {
      const row = document.createElement("div");
      row.className = "term-json-row";
      const spacer = document.createElement("span");
      spacer.className = "term-json-caret-spacer";
      spacer.setAttribute("aria-hidden", "true");
      row.append(spacer);
      const content = document.createElement("div");
      content.className = "term-json-leaf";
      appendPrefix(content);
      content.append(createPrimitiveValueNode(value));
      if (trailing) content.append(createPunct(","));
      row.append(content);
      return row;
    }
    const summary = summarizeContainerCount(value);
    if (summary.count === 0 || depth >= MAX_TREE_DEPTH) {
      const row = document.createElement("div");
      row.className = "term-json-row";
      const spacer = document.createElement("span");
      spacer.className = "term-json-caret-spacer";
      spacer.setAttribute("aria-hidden", "true");
      row.append(spacer);
      const content = document.createElement("div");
      content.className = "term-json-leaf";
      appendPrefix(content);
      if (summary.count === 0) {
        content.append(createPunct(`${summary.open}${summary.close}`));
      } else {
        const badge = document.createElement("span");
        badge.className = "term-json-badge";
        badge.textContent = summary.badgeText;
        badge.title = "嵌套层级较深，请切换源码查看完整结构";
        content.append(badge);
      }
      if (trailing) content.append(createPunct(","));
      row.append(content);
      return row;
    }
    const nodeEl = document.createElement("div");
    nodeEl.className = "term-json-node";
    const headerRow = document.createElement("div");
    headerRow.className = "term-json-row term-json-branch-head";
    const toggleBtn = document.createElement("button");
    toggleBtn.type = "button";
    toggleBtn.className = "term-json-toggle";
    toggleBtn.setAttribute("aria-label", "展开或折叠节点");
    const caretSpan = document.createElement("span");
    caretSpan.className = "term-json-caret";
    caretSpan.setAttribute("aria-hidden", "true");
    caretSpan.textContent = "▾";
    toggleBtn.append(caretSpan);
    headerRow.append(toggleBtn);
    const headContent = document.createElement("div");
    headContent.className = "term-json-head-content";
    appendPrefix(headContent);
    const openBrace = createPunct(summary.open);
    const collapsedBadge = document.createElement("button");
    collapsedBadge.type = "button";
    collapsedBadge.className = "term-json-badge term-json-badge-btn";
    collapsedBadge.textContent = summary.badgeText;
    collapsedBadge.title = "点击展开";
    const collapsedComma = trailing ? createPunct(",") : null;
    headContent.append(openBrace, collapsedBadge);
    if (collapsedComma) headContent.append(collapsedComma);
    headerRow.append(headContent);
    const childrenEl = document.createElement("div");
    childrenEl.className = "term-json-children";
    const closeRow = document.createElement("div");
    closeRow.className = "term-json-row term-json-close-row";
    const closeSpacer = document.createElement("span");
    closeSpacer.className = "term-json-caret-spacer";
    closeSpacer.setAttribute("aria-hidden", "true");
    closeRow.append(closeSpacer, createPunct(trailing ? `${summary.close},` : summary.close));
    const initialCollapsed = opts?.defaultCollapsed ?? depth >= DEFAULT_AUTO_EXPAND_DEPTH;
    let collapsed = initialCollapsed;
    let childrenBuilt = false;
    const ensureChildrenBuilt = () => {
      if (childrenBuilt) return;
      childrenBuilt = true;
      const childFrag = document.createDocumentFragment();
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
          if (budget.count >= MAX_TREE_NODES) {
            budget.limitReached = true;
            break;
          }
          childFrag.append(
            buildJsonTreeNode(value[i], depth + 1, budget, {
              trailingComma: i < value.length - 1
            })
          );
        }
      } else {
        const entries = Object.entries(value);
        for (let i = 0; i < entries.length; i++) {
          if (budget.count >= MAX_TREE_NODES) {
            budget.limitReached = true;
            break;
          }
          const [k, v] = entries[i];
          childFrag.append(
            buildJsonTreeNode(v, depth + 1, budget, {
              keyName: k,
              trailingComma: i < entries.length - 1
            })
          );
        }
      }
      childrenEl.append(childFrag);
      if (budget.limitReached) {
        budget.onLimitReached?.();
      }
    };
    const applyCollapsed = (next) => {
      if (!next) {
        ensureChildrenBuilt();
      }
      collapsed = next;
      nodeEl.dataset.collapsed = String(collapsed);
      toggleBtn.setAttribute("aria-expanded", String(!collapsed));
      caretSpan.textContent = collapsed ? "▸" : "▾";
      openBrace.hidden = collapsed;
      collapsedBadge.hidden = !collapsed;
      if (collapsedComma) collapsedComma.hidden = !collapsed;
      childrenEl.hidden = collapsed;
      closeRow.hidden = collapsed;
    };
    toggleBtn.addEventListener("click", () => applyCollapsed(!collapsed));
    collapsedBadge.addEventListener("click", () => applyCollapsed(false));
    budget.controllers.push({
      depth,
      setCollapsed: applyCollapsed
    });
    applyCollapsed(initialCollapsed);
    nodeEl.append(headerRow, childrenEl, closeRow);
    return nodeEl;
  }
  function parseJsonlEntries(rawText) {
    const normalized = rawText.replace(/\r\n?/g, "\n");
    const lines = normalized.split("\n");
    const entries = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line);
        entries.push({
          lineNumber: entries.length + 1,
          raw: line,
          valid: true,
          value
        });
      } catch {
        entries.push({
          lineNumber: entries.length + 1,
          raw: line,
          valid: false
        });
      }
    }
    return entries;
  }
  function buildPrettyJsonForCopy(kind, rawText, parsedSingle, jsonlEntries) {
    if (kind === "json") {
      if (parsedSingle.ok) {
        return JSON.stringify(parsedSingle.value, null, 2);
      }
      return rawText;
    }
    if (!jsonlEntries.length) return rawText;
    return jsonlEntries.map((entry) => entry.valid ? JSON.stringify(entry.value, null, 2) : entry.raw).join("\n\n");
  }
  function summarizeRootMeta(value) {
    if (Array.isArray(value)) return `${value.length} 项`;
    if (value !== null && typeof value === "object") {
      return `${Object.keys(value).length} 个字段`;
    }
    return "";
  }
  function renderJsonRichPreview(data, kind, ctx) {
    const rawText = data.content ?? "";
    let parsedSingle = {
      ok: false,
      error: ""
    };
    let jsonlEntries = [];
    let hasFormattedView = false;
    if (kind === "json") {
      try {
        const parsed = JSON.parse(rawText);
        parsedSingle = { ok: true, value: parsed };
        hasFormattedView = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        parsedSingle = { ok: false, error: msg };
        hasFormattedView = false;
      }
    } else {
      jsonlEntries = parseJsonlEntries(rawText);
      hasFormattedView = jsonlEntries.length > 0;
    }
    let viewMode = hasFormattedView ? "formatted" : "source";
    let copyTimer = 0;
    const metaItems = [kind === "jsonl" ? "JSONL" : "JSON"];
    if (kind === "json" && parsedSingle.ok) {
      const summary = summarizeRootMeta(parsedSingle.value);
      if (summary) metaItems.push(summary);
    } else if (kind === "jsonl") {
      metaItems.push(`${jsonlEntries.length} 条记录`);
    }
    metaItems.push(ctx.formatFileSize(data.size));
    if (data.truncated) metaItems.push("已截断");
    ctx.setMetaItems(metaItems);
    ctx.subbarEl.hidden = false;
    const renderBody = () => {
      ctx.modeActionsEl.replaceChildren();
      ctx.contentEl.replaceChildren();
      ctx.setContentMode(null);
      const copyFormattedBtn = createModeButton("复制 JSON", "复制格式化后的 JSON 内容");
      copyFormattedBtn.addEventListener("click", () => {
        const formatted = buildPrettyJsonForCopy(
          kind,
          rawText,
          parsedSingle.ok ? parsedSingle : { ok: false },
          jsonlEntries
        );
        void ctx.copyText(formatted).then(
          () => {
            window.clearTimeout(copyTimer);
            copyFormattedBtn.textContent = "已复制";
            copyTimer = window.setTimeout(() => {
              if (copyFormattedBtn.isConnected) {
                copyFormattedBtn.textContent = "复制 JSON";
              }
            }, 1600);
            ctx.notify("已复制格式化 JSON");
          },
          () => {
            ctx.notify("复制失败", "error");
          }
        );
      });
      const seg = hasFormattedView ? createSegmentedPair(
        "格式化",
        "源码",
        viewMode === "formatted" ? "left" : "right",
        (side) => {
          const next = side === "left" ? "formatted" : "source";
          if (next !== viewMode) {
            viewMode = next;
            renderBody();
          }
        }
      ) : null;
      if (data.truncated) {
        const msg = kind === "json" && !parsedSingle.ok ? "文件较大已截断，无法完整解析 JSON，已切换为源码视图" : "文件较大已截断，预览内容可能不完整";
        ctx.contentEl.append(createBanner(msg));
      } else if (kind === "json" && !parsedSingle.ok && rawText.trim().length > 0) {
        const shortErr = parsedSingle.error ? `（${parsedSingle.error.slice(0, 120)}）` : "";
        ctx.contentEl.append(createBanner(`JSON 格式解析失败，已回退为源码视图${shortErr}`, "warn"));
      }
      if (viewMode === "formatted" && hasFormattedView) {
        let limitNoticeEl = null;
        let treeAppended = false;
        const showLimitNotice = () => {
          if (limitNoticeEl || !treeAppended) return;
          limitNoticeEl = createBanner(
            `已达到结构化预览上限（${MAX_TREE_NODES.toLocaleString("en-US")} 项），其余内容可切换至源码视图查看`
          );
          limitNoticeEl.classList.add("term-json-limit-notice");
          ctx.contentEl.append(limitNoticeEl);
        };
        const budget = {
          count: 0,
          limitReached: false,
          controllers: [],
          onLimitReached: showLimitNotice
        };
        const treeEl = document.createElement("div");
        treeEl.className = "term-json-tree";
        treeEl.setAttribute("role", "tree");
        if (kind === "json" && parsedSingle.ok) {
          treeEl.append(
            buildJsonTreeNode(parsedSingle.value, 0, budget, {
              defaultCollapsed: false
            })
          );
        } else {
          const frag = document.createDocumentFragment();
          const autoExpandEntries = jsonlEntries.length <= 25;
          for (const entry of jsonlEntries) {
            if (budget.count >= MAX_TREE_NODES) {
              budget.limitReached = true;
              break;
            }
            const entryWrap = document.createElement("div");
            entryWrap.className = "term-jsonl-entry";
            if (entry.valid) {
              entryWrap.append(
                buildJsonTreeNode(entry.value, 0, budget, {
                  indexLabel: `#${entry.lineNumber}`,
                  defaultCollapsed: !autoExpandEntries
                })
              );
            } else {
              budget.count += 1;
              const invalidRow = document.createElement("div");
              invalidRow.className = "term-json-row term-jsonl-invalid-row";
              const spacer = document.createElement("span");
              spacer.className = "term-json-caret-spacer";
              spacer.setAttribute("aria-hidden", "true");
              const idxBadge = document.createElement("span");
              idxBadge.className = "term-json-line-index";
              idxBadge.textContent = `#${entry.lineNumber}`;
              const rawTag = document.createElement("span");
              rawTag.className = "term-jsonl-raw-tag";
              rawTag.textContent = "原文";
              const normalizedRaw = entry.raw.replace(/\r\n?/g, "\n");
              const isLongRaw = normalizedRaw.length > LONG_STRING_CHAR_LIMIT || normalizedRaw.split("\n").length > LONG_STRING_PREVIEW_LINES;
              let rawEl;
              if (isLongRaw) {
                rawEl = createCollapsibleTextBlock(normalizedRaw, "term-jsonl-raw-text");
              } else {
                const rawSpan = document.createElement("span");
                rawSpan.className = "term-jsonl-raw-text";
                rawSpan.textContent = entry.raw;
                rawEl = rawSpan;
              }
              invalidRow.append(spacer, idxBadge, rawTag, rawEl);
              entryWrap.append(invalidRow);
            }
            frag.append(entryWrap);
          }
          treeEl.append(frag);
        }
        const expandAllBtn = createModeButton("展开", "展开所有折叠节点");
        const collapseAllBtn = createModeButton("折叠", "折叠所有可折叠节点");
        const hasCollapsible = budget.controllers.length > 0;
        expandAllBtn.disabled = !hasCollapsible;
        collapseAllBtn.disabled = !hasCollapsible;
        expandAllBtn.addEventListener("click", () => {
          for (let i = 0; i < budget.controllers.length; i++) {
            budget.controllers[i].setCollapsed(false);
          }
          if (budget.limitReached) {
            showLimitNotice();
          }
        });
        collapseAllBtn.addEventListener("click", () => {
          if (kind === "jsonl") {
            for (const ctrl of budget.controllers) {
              ctrl.setCollapsed(true);
            }
            return;
          }
          const hasNested = budget.controllers.some((ctrl) => ctrl.depth >= 1);
          for (const ctrl of budget.controllers) {
            if (hasNested) {
              ctrl.setCollapsed(ctrl.depth >= 1);
            } else {
              ctrl.setCollapsed(true);
            }
          }
        });
        ctx.modeActionsEl.append(expandAllBtn, collapseAllBtn, copyFormattedBtn);
        if (seg) ctx.modeActionsEl.append(seg.group);
        ctx.contentEl.append(treeEl);
        treeAppended = true;
        if (budget.limitReached) {
          showLimitNotice();
        }
        ctx.onBodyRendered?.({ findSupported: true, fullscreenSupported: true });
      } else {
        const { el, wrapBtn } = createSourceCodeView(rawText, data.name || data.path, "json", ctx);
        if (hasFormattedView) {
          ctx.modeActionsEl.append(wrapBtn, copyFormattedBtn);
          if (seg) ctx.modeActionsEl.append(seg.group);
        } else {
          ctx.modeActionsEl.append(wrapBtn);
        }
        ctx.contentEl.append(el);
        ctx.onBodyRendered?.({ findSupported: true, fullscreenSupported: true });
      }
    };
    renderBody();
  }

  // terminal/preview/detail.ts
  var ALLOWED_DOWNLOAD_HOST_ORIGINS = /* @__PURE__ */ new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "null"
  ]);
  var DESKTOP_DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1e3;
  var DESKTOP_EXTERNAL_OPEN_TIMEOUT_MS = 60 * 1e3;
  function isDesktopGuestContext() {
    if (!window.parent || window.parent === window) return false;
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("desktop") === "1" || params.get("embedded") === "1") return true;
    } catch {
    }
    return document.body.classList.contains("embedded");
  }
  function createPreviewDetailController(deps) {
    const { host, dom, lightbox, find, fullscreen } = deps;
    const {
      backBtn,
      filenameEl,
      openExternalBtn,
      downloadBtn,
      copyBtn,
      subbarEl,
      metaEl,
      modeActionsEl,
      downloadStatusEl,
      contentEl
    } = dom;
    const sessionObjectUrls = /* @__PURE__ */ new Map();
    const pendingDesktopDownloads = /* @__PURE__ */ new Map();
    const pendingDesktopExternalOpens = /* @__PURE__ */ new Map();
    let detailReturnTab = "artifacts";
    let currentFilePath = "";
    let currentFileName = "";
    let currentFileCwd = null;
    let currentDetailSessionId = null;
    let currentDetailHostId = "local";
    let currentMetaItems = [];
    let activeImageObjectUrl = null;
    function resolveApiPath(hostId, path) {
      return host.apiPathForHost ? host.apiPathForHost(hostId, path) : path;
    }
    function resolveHostIdForSession(sessionId) {
      return host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? "local";
    }
    let activeImageSessionId = null;
    let markdownRawMode = false;
    let textWrapMode = true;
    let detailSeq = 0;
    let detailAbort = null;
    let copyResetTimer = 0;
    let copyBtnLabel = "复制路径";
    let uploadingImage = false;
    let downloadingPath = null;
    let downloadAllowed = false;
    let downloadReqSeq = 0;
    let openingExternalPath = null;
    let externalOpenReqSeq = 0;
    let externalEditorLabel = "系统默认应用";
    let binaryDownloadBtn = null;
    function buildFullscreenHeaderState() {
      const isAnyDownloading = downloadingPath !== null;
      const isCurrentDownloading = isAnyDownloading && downloadingPath === currentFilePath;
      const canDownload = Boolean(currentFilePath) && downloadAllowed && !isAnyDownloading;
      const downloadTitle = isAnyDownloading && !isCurrentDownloading ? "已有文件正在下载，请稍候" : "下载文件到本地";
      const showExternalOpen = isDesktopGuestContext() && !host.isRemoteMode();
      const isExternalBusy = openingExternalPath !== null;
      const externalOpenDisabled = !currentFilePath || !downloadAllowed || isExternalBusy;
      const externalOpenTitle = isExternalBusy ? "正在外部编辑器中打开…" : `使用 ${externalEditorLabel} 打开`;
      return {
        fileName: currentFileName,
        filePath: isClipboardImagePath(currentFilePath) ? currentFileName : currentFilePath,
        metaItems: currentMetaItems,
        canDownload,
        downloading: isCurrentDownloading,
        downloadTitle,
        showExternalOpen,
        externalOpenDisabled,
        externalOpenBusy: isExternalBusy,
        externalOpenTitle,
        copyLabel: copyBtnLabel
      };
    }
    function syncFullscreenHeaderIfOpen() {
      if (fullscreen.isOpen()) {
        fullscreen.syncHeader(buildFullscreenHeaderState());
      }
    }
    function syncExternalOpenButtons() {
      const showExternal = isDesktopGuestContext() && !host.isRemoteMode();
      const isBusy = openingExternalPath !== null;
      const disabled = !currentFilePath || !downloadAllowed || isBusy;
      const title = isBusy ? "正在外部编辑器中打开…" : `使用 ${externalEditorLabel} 打开`;
      if (openExternalBtn) {
        openExternalBtn.hidden = !showExternal;
        openExternalBtn.disabled = disabled;
        openExternalBtn.textContent = isBusy ? "打开中…" : "打开";
        openExternalBtn.title = title;
        openExternalBtn.setAttribute("aria-label", title);
        openExternalBtn.setAttribute("aria-busy", String(isBusy));
      }
      syncFullscreenHeaderIfOpen();
    }
    window.addEventListener("message", (event) => {
      const isEmbeddedFrame = window.self !== window.top;
      if (isEmbeddedFrame) {
        if (event.source !== window.parent) return;
      } else if (event.source !== window && event.source !== window.parent) {
        return;
      }
      const originAllowed = ALLOWED_DOWNLOAD_HOST_ORIGINS.has(event.origin) || event.origin === window.location.origin;
      if (!originAllowed) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "modelcat:external-editor-info") {
        if (typeof msg.editorLabel === "string" && msg.editorLabel.trim()) {
          externalEditorLabel = msg.editorLabel.trim();
          syncExternalOpenButtons();
        }
        return;
      }
      if (msg.type === "modelcat:open-terminal-file-external-result") {
        const reqId2 = msg.requestId !== void 0 && msg.requestId !== null ? String(msg.requestId) : "";
        if (!reqId2) return;
        const pending2 = pendingDesktopExternalOpens.get(reqId2);
        if (!pending2) return;
        pendingDesktopExternalOpens.delete(reqId2);
        window.clearTimeout(pending2.timer);
        if (msg.ok) {
          pending2.resolve({
            ok: true,
            mode: typeof msg.mode === "string" ? msg.mode : "local",
            editorLabel: typeof msg.editorLabel === "string" ? msg.editorLabel : externalEditorLabel,
            targetDisplay: typeof msg.targetDisplay === "string" ? msg.targetDisplay : ""
          });
        } else {
          pending2.reject(new Error(typeof msg.error === "string" && msg.error ? msg.error : "外部打开失败"));
        }
        return;
      }
      if (msg.type !== "download-terminal-file-result" || pendingDesktopDownloads.size === 0) return;
      const reqId = msg.requestId !== void 0 && msg.requestId !== null ? String(msg.requestId) : "";
      if (!reqId) return;
      const pending = pendingDesktopDownloads.get(reqId);
      if (!pending) return;
      pendingDesktopDownloads.delete(reqId);
      window.clearTimeout(pending.timer);
      if (msg.ok) {
        pending.resolve({
          ok: true,
          savedPath: typeof msg.savedPath === "string" ? msg.savedPath : "",
          fileName: typeof msg.fileName === "string" ? msg.fileName : "",
          bytesWritten: typeof msg.bytesWritten === "number" ? msg.bytesWritten : 0
        });
      } else {
        pending.reject(new Error(typeof msg.error === "string" && msg.error ? msg.error : "下载文件失败"));
      }
    });
    function syncDownloadButtons() {
      const isAnyDownloading = downloadingPath !== null;
      const isCurrentDownloading = isAnyDownloading && downloadingPath === currentFilePath;
      const disabled = !currentFilePath || !downloadAllowed || isAnyDownloading;
      const busyOtherTitle = isAnyDownloading && !isCurrentDownloading ? "已有文件正在下载，请稍候" : "下载文件到本地";
      if (downloadBtn) {
        downloadBtn.disabled = disabled;
        downloadBtn.textContent = isCurrentDownloading ? "下载中…" : "下载";
        downloadBtn.title = busyOtherTitle;
        downloadBtn.setAttribute("aria-busy", String(isCurrentDownloading));
      }
      if (binaryDownloadBtn && binaryDownloadBtn.isConnected) {
        binaryDownloadBtn.disabled = disabled;
        binaryDownloadBtn.textContent = isCurrentDownloading ? "下载中…" : "下载到本地";
        binaryDownloadBtn.title = busyOtherTitle;
        binaryDownloadBtn.setAttribute("aria-busy", String(isCurrentDownloading));
      }
      syncExternalOpenButtons();
    }
    function clearDownloadStatus() {
      if (!downloadStatusEl) return;
      downloadStatusEl.hidden = true;
      delete downloadStatusEl.dataset.tone;
      downloadStatusEl.replaceChildren();
    }
    function showDownloadStatus(opts) {
      if (!downloadStatusEl) return;
      downloadStatusEl.replaceChildren();
      downloadStatusEl.dataset.tone = opts.tone;
      const textSpan = document.createElement("span");
      textSpan.className = "term-preview-download-status-text";
      textSpan.textContent = opts.text;
      if (opts.title) textSpan.title = opts.title;
      const controls = document.createElement("div");
      controls.className = "term-preview-download-status-actions";
      if (opts.revealPath) {
        const revealBtn = document.createElement("button");
        revealBtn.type = "button";
        revealBtn.className = "quiet-button term-preview-reveal-btn";
        revealBtn.dataset.previewAction = "reveal-in-finder";
        revealBtn.textContent = "在访达中显示";
        const targetPath = opts.revealPath;
        revealBtn.addEventListener("click", () => {
          if (window.parent && window.parent !== window) {
            window.parent.postMessage({ type: "reveal-local-file", path: targetPath }, "*");
          }
        });
        controls.append(revealBtn);
      }
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "quiet-button term-preview-status-dismiss";
      dismissBtn.setAttribute("aria-label", "关闭下载提示");
      dismissBtn.title = "关闭提示";
      dismissBtn.textContent = "×";
      dismissBtn.addEventListener("click", () => clearDownloadStatus());
      controls.append(dismissBtn);
      downloadStatusEl.append(textSpan, controls);
      downloadStatusEl.hidden = false;
    }
    function registerSessionObjectUrl(sessionId, url) {
      if (!sessionId) return;
      let urls = sessionObjectUrls.get(sessionId);
      if (!urls) {
        urls = /* @__PURE__ */ new Set();
        sessionObjectUrls.set(sessionId, urls);
      }
      urls.add(url);
    }
    function revokeActiveImageUrl() {
      if (activeImageObjectUrl) {
        if (activeImageSessionId) {
          sessionObjectUrls.get(activeImageSessionId)?.delete(activeImageObjectUrl);
        }
        try {
          URL.revokeObjectURL(activeImageObjectUrl);
        } catch {
        }
        activeImageObjectUrl = null;
        activeImageSessionId = null;
      }
    }
    function revokeSessionObjectUrls(sessionId) {
      const urls = sessionObjectUrls.get(sessionId);
      if (urls) {
        for (const url of urls) {
          try {
            URL.revokeObjectURL(url);
          } catch {
          }
          if (activeImageObjectUrl === url) {
            activeImageObjectUrl = null;
            activeImageSessionId = null;
          }
        }
        sessionObjectUrls.delete(sessionId);
      }
      if (activeImageSessionId === sessionId) {
        revokeActiveImageUrl();
      }
    }
    function setContentMode(mode) {
      if (!contentEl) return;
      if (mode) {
        contentEl.dataset.contentMode = mode;
      } else {
        delete contentEl.dataset.contentMode;
      }
      delete contentEl.dataset.pannable;
      delete contentEl.dataset.panning;
    }
    function setDetailHeader(filePath, fileName, allowDownload = Boolean(filePath)) {
      currentFilePath = filePath;
      currentFileName = fileName || basenameOf(filePath);
      downloadAllowed = Boolean(filePath) && allowDownload;
      if (filenameEl) {
        filenameEl.textContent = currentFileName;
        filenameEl.title = isClipboardImagePath(filePath) ? currentFileName : filePath;
      }
      if (backBtn) {
        backBtn.title = detailReturnTab === "artifacts" ? "返回会话产物" : "返回工作目录";
      }
      if (copyBtn) copyBtn.disabled = !filePath;
      syncDownloadButtons();
    }
    function setMetaItems(items) {
      currentMetaItems = items.filter(Boolean);
      if (!metaEl || !subbarEl) return;
      metaEl.replaceChildren();
      for (const text of currentMetaItems) {
        const span = document.createElement("span");
        span.className = "term-preview-meta-item";
        span.textContent = text;
        metaEl.append(span);
      }
      subbarEl.hidden = currentMetaItems.length === 0 && (!modeActionsEl || modeActionsEl.childElementCount === 0);
      syncFullscreenHeaderIfOpen();
    }
    function appendStandardPreviewTools(opts) {
      find.setSupported(opts.findSupported);
      if (!modeActionsEl) return;
      if (opts.findSupported) {
        const findBtn = document.createElement("button");
        findBtn.type = "button";
        findBtn.className = "quiet-button term-preview-mode-btn";
        findBtn.dataset.previewAction = "find";
        findBtn.textContent = "查找";
        findBtn.title = "在文件中查找 (⌘F)";
        findBtn.setAttribute("aria-pressed", String(find.isOpen()));
        findBtn.addEventListener("click", () => {
          if (find.isOpen()) {
            find.close(true);
          } else {
            find.open();
          }
          findBtn.setAttribute("aria-pressed", String(find.isOpen()));
        });
        modeActionsEl.append(findBtn);
      }
      if (opts.fullscreenSupported) {
        const fsBtn = document.createElement("button");
        fsBtn.type = "button";
        fsBtn.className = "quiet-button term-preview-mode-btn";
        fsBtn.dataset.previewAction = "file-fullscreen";
        fsBtn.textContent = "全屏";
        fsBtn.title = "全屏查看文件";
        fsBtn.addEventListener("click", () => {
          fullscreen.open(buildFullscreenHeaderState());
        });
        modeActionsEl.append(fsBtn);
      }
      find.refresh();
    }
    function resetDetailState(nextHostId) {
      fullscreen.close(false);
      find.reset();
      find.setSupported(false);
      lightbox.close(false);
      detailAbort?.abort();
      detailSeq += 1;
      revokeActiveImageUrl();
      currentDetailSessionId = null;
      currentDetailHostId = nextHostId || host.getFocusedSessionHostId?.() || "local";
      currentFileCwd = null;
      binaryDownloadBtn = null;
      clearDownloadStatus();
      setDetailHeader("", "", false);
      setContentMode(null);
      if (contentEl) contentEl.replaceChildren();
      if (modeActionsEl) modeActionsEl.replaceChildren();
      setMetaItems([]);
      deps.setViewMode("browser");
    }
    function renderImagePreview(filePath, fileName, size, blob, sessionId = currentDetailSessionId) {
      if (!contentEl || !modeActionsEl || !subbarEl) return;
      fullscreen.close(false);
      find.reset();
      find.setSupported(false);
      revokeActiveImageUrl();
      const objUrl = URL.createObjectURL(blob);
      activeImageObjectUrl = objUrl;
      activeImageSessionId = sessionId;
      registerSessionObjectUrl(sessionId, objUrl);
      setDetailHeader(filePath, fileName);
      modeActionsEl.replaceChildren();
      setContentMode("image-fit");
      const fullscreenBtn = document.createElement("button");
      fullscreenBtn.type = "button";
      fullscreenBtn.className = "quiet-button term-preview-mode-btn";
      fullscreenBtn.dataset.previewAction = "fullscreen";
      fullscreenBtn.textContent = "全屏预览";
      fullscreenBtn.title = "全屏预览图片（也可双击图片）";
      modeActionsEl.append(fullscreenBtn);
      const canvas = document.createElement("div");
      canvas.className = "term-preview-image-canvas";
      canvas.dataset.zoom = "fit";
      const img = document.createElement("img");
      img.className = "term-preview-img";
      img.alt = fileName;
      img.title = "双击全屏预览";
      img.decoding = "async";
      img.draggable = false;
      img.src = objUrl;
      const openCurrentInLightbox = () => {
        lightbox.open(objUrl, fileName, img.naturalWidth, img.naturalHeight);
      };
      const markLoaded = () => {
        requestAnimationFrame(() => {
          img.classList.add("is-loaded");
        });
      };
      fullscreenBtn.addEventListener("click", openCurrentInLightbox);
      img.addEventListener("dblclick", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        openCurrentInLightbox();
      });
      img.addEventListener("load", () => {
        markLoaded();
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const metaItems = [];
        if (w > 0 && h > 0) {
          metaItems.push(`${w} × ${h}`);
          deps.updateArtifactDimensions(sessionId, filePath, w, h);
        }
        if (size > 0) metaItems.push(formatFileSize(size));
        setMetaItems(metaItems);
      });
      img.addEventListener("error", () => {
        img.classList.add("is-loaded");
        setMetaItems(size > 0 ? [formatFileSize(size)] : []);
      });
      setMetaItems(size > 0 ? [formatFileSize(size)] : []);
      subbarEl.hidden = false;
      canvas.append(img);
      contentEl.replaceChildren(canvas);
      if (img.complete && img.naturalWidth > 0) {
        markLoaded();
      }
    }
    function renderMarkdownPreview(data) {
      if (!contentEl || !modeActionsEl || !subbarEl) return;
      markdownRawMode = false;
      setContentMode(null);
      setDetailHeader(data.path, data.name);
      const metaItems = ["Markdown", formatFileSize(data.size)];
      if (data.truncated) metaItems.push("已截断");
      setMetaItems(metaItems);
      subbarEl.hidden = false;
      const baseDir = dirnameOf(data.path);
      const renderBody = () => {
        modeActionsEl.replaceChildren();
        contentEl.replaceChildren();
        if (data.truncated) {
          const notice = document.createElement("div");
          notice.className = "term-preview-truncated";
          notice.textContent = "文件超过 512 KiB，仅展示前 512 KiB 内容";
          contentEl.append(notice);
        }
        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "quiet-button term-preview-mode-btn";
        toggleBtn.textContent = markdownRawMode ? "预览" : "原文";
        toggleBtn.setAttribute("aria-pressed", String(markdownRawMode));
        toggleBtn.addEventListener("click", () => {
          markdownRawMode = !markdownRawMode;
          renderBody();
        });
        if (markdownRawMode) {
          const highlighted = renderHighlightedCodeView(data.content ?? "", {
            filename: data.name || data.path,
            langHint: "markdown",
            wrap: textWrapMode
          });
          const wrapBtn = document.createElement("button");
          wrapBtn.type = "button";
          wrapBtn.className = "quiet-button term-preview-mode-btn";
          const syncWrap = () => {
            highlighted.el.dataset.wrap = String(textWrapMode);
            wrapBtn.textContent = textWrapMode ? "取消换行" : "自动换行";
            wrapBtn.setAttribute("aria-pressed", String(textWrapMode));
          };
          wrapBtn.addEventListener("click", () => {
            textWrapMode = !textWrapMode;
            syncWrap();
          });
          syncWrap();
          modeActionsEl.append(wrapBtn, toggleBtn);
          contentEl.append(highlighted.el);
        } else {
          modeActionsEl.append(toggleBtn);
          const article = document.createElement("article");
          article.className = "term-preview-markdown";
          article.append(
            renderSafeMarkdown(data.content ?? "", (relPath) => {
              void loadFilePreview(relPath, baseDir, {
                sessionId: currentDetailSessionId ?? host.getFocusedSessionId(),
                returnTab: detailReturnTab,
                recordArtifact: false
              });
            })
          );
          contentEl.append(article);
        }
        appendStandardPreviewTools({ findSupported: true, fullscreenSupported: true });
      };
      renderBody();
    }
    function renderTextPreview(data) {
      if (!contentEl || !modeActionsEl || !subbarEl) return;
      setContentMode(null);
      setDetailHeader(data.path, data.name);
      modeActionsEl.replaceChildren();
      const highlighted = renderHighlightedCodeView(data.content ?? "", {
        filename: data.name || data.path,
        langHint: data.lang ?? null,
        wrap: textWrapMode
      });
      const wrapBtn = document.createElement("button");
      wrapBtn.type = "button";
      wrapBtn.className = "quiet-button term-preview-mode-btn";
      modeActionsEl.append(wrapBtn);
      const ext = extensionOf(data.name).toUpperCase();
      const metaItems = [];
      if (highlighted.language) {
        metaItems.push(highlighted.language.label);
      } else if (ext) {
        metaItems.push(ext);
      }
      metaItems.push(`${highlighted.lineCount} 行`);
      metaItems.push(formatFileSize(data.size));
      if (data.truncated) metaItems.push("已截断");
      setMetaItems(metaItems);
      subbarEl.hidden = false;
      contentEl.replaceChildren();
      if (data.truncated) {
        const notice = document.createElement("div");
        notice.className = "term-preview-truncated";
        notice.textContent = "文件超过 512 KiB，仅展示前 512 KiB 内容";
        contentEl.append(notice);
      }
      contentEl.append(highlighted.el);
      const syncWrap = () => {
        highlighted.el.dataset.wrap = String(textWrapMode);
        wrapBtn.textContent = textWrapMode ? "取消换行" : "自动换行";
        wrapBtn.setAttribute("aria-pressed", String(textWrapMode));
      };
      wrapBtn.addEventListener("click", () => {
        textWrapMode = !textWrapMode;
        syncWrap();
      });
      syncWrap();
      appendStandardPreviewTools({ findSupported: true, fullscreenSupported: true });
    }
    function renderBinaryPreview(data) {
      if (!contentEl || !modeActionsEl || !subbarEl) return;
      fullscreen.close(false);
      find.reset();
      find.setSupported(false);
      setContentMode(null);
      setDetailHeader(data.path, data.name, true);
      modeActionsEl.replaceChildren();
      setMetaItems(["二进制文件", formatFileSize(data.size)]);
      subbarEl.hidden = false;
      const card = document.createElement("div");
      card.className = "term-preview-binary-card";
      const iconWrap = document.createElement("div");
      iconWrap.className = "term-preview-binary-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      window.modelcatVisuals?.setIcon?.(iconWrap, "file");
      const title = document.createElement("p");
      title.className = "term-preview-binary-title";
      title.textContent = data.name;
      const desc = document.createElement("p");
      desc.className = "term-preview-binary-desc";
      desc.textContent = "暂不支持直接预览此二进制文件";
      const actions = document.createElement("div");
      actions.className = "term-preview-binary-actions";
      const downloadAction = document.createElement("button");
      downloadAction.type = "button";
      downloadAction.className = "quiet-button term-preview-action-btn term-preview-download-primary-btn";
      downloadAction.dataset.previewAction = "download";
      downloadAction.textContent = downloadingPath === data.path ? "下载中…" : "下载到本地";
      downloadAction.disabled = downloadingPath !== null;
      downloadAction.addEventListener("click", () => void downloadCurrentFile());
      binaryDownloadBtn = downloadAction;
      const insertAction = document.createElement("button");
      insertAction.type = "button";
      insertAction.className = "quiet-button term-preview-action-btn";
      insertAction.textContent = "插入路径";
      insertAction.addEventListener("click", () => insertCurrentPath());
      const copyAction = document.createElement("button");
      copyAction.type = "button";
      copyAction.className = "quiet-button term-preview-action-btn";
      copyAction.textContent = "复制路径";
      copyAction.addEventListener("click", () => void copyCurrentPath());
      actions.append(downloadAction, insertAction, copyAction);
      card.append(iconWrap, title, desc, actions);
      contentEl.replaceChildren(card);
      syncDownloadButtons();
    }
    async function loadFilePreview(rawPath, baseCwd, opts) {
      const api = host.getApi();
      if (!api || host.isRemoteMode()) return;
      const cleanPath = sanitizePreviewFilePath(rawPath);
      if (!cleanPath) return;
      const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
      const targetHostId = resolveHostIdForSession(sessionId);
      const isClip = isClipboardImagePath(cleanPath);
      detailReturnTab = isClip ? "artifacts" : opts?.returnTab ?? "artifacts";
      currentDetailSessionId = sessionId;
      currentDetailHostId = targetHostId;
      if (opts?.recordArtifact !== false && sessionId && detailReturnTab === "artifacts") {
        deps.upsertSessionArtifact(sessionId, {
          path: cleanPath,
          baseCwd: baseCwd ?? host.getFocusedSessionCwd(),
          source: isClip ? "pasted" : "output"
        });
      }
      if (!deps.getDrawerOpen()) {
        deps.openDrawerForDetail(false);
      }
      deps.setViewMode("detail");
      find.reset();
      find.setSupported(false);
      revokeActiveImageUrl();
      detailAbort?.abort();
      const controller = new AbortController();
      detailAbort = controller;
      const seq = ++detailSeq;
      setContentMode(null);
      binaryDownloadBtn = null;
      clearDownloadStatus();
      const cwd = baseCwd ?? host.getFocusedSessionCwd() ?? deps.getCurrentDir();
      currentFileCwd = cwd || null;
      setDetailHeader(cleanPath, basenameOf(cleanPath), false);
      if (modeActionsEl) modeActionsEl.replaceChildren();
      setMetaItems([]);
      if (subbarEl) subbarEl.hidden = true;
      if (contentEl) {
        const loading = document.createElement("div");
        loading.className = "term-preview-state";
        loading.textContent = "正在加载预览…";
        contentEl.replaceChildren(loading);
      }
      const qs = new URLSearchParams();
      qs.set("path", cleanPath);
      if (cwd) qs.set("cwd", cwd);
      try {
        const payload = await api(
          resolveApiPath(targetHostId, `/api/terminal/file-content?${qs.toString()}`),
          void 0,
          controller.signal,
          async (response) => {
            const contentType = (response.headers.get("content-type") || "").toLowerCase();
            if (contentType.startsWith("image/")) {
              const blob = await response.blob();
              const rawHeaderPath = response.headers.get("x-modelcat-file-path") || "";
              let resolvedPath = cleanPath;
              if (rawHeaderPath) {
                try {
                  resolvedPath = decodeURIComponent(rawHeaderPath);
                } catch {
                  resolvedPath = rawHeaderPath;
                }
              }
              const headerSize = Number(response.headers.get("x-modelcat-file-size") || "");
              const size = Number.isFinite(headerSize) && headerSize >= 0 ? headerSize : blob.size;
              return {
                mode: "image",
                path: resolvedPath,
                name: basenameOf(resolvedPath),
                size,
                mime: contentType,
                blob
              };
            }
            const jsonData = await response.json();
            return { mode: "json", data: jsonData };
          }
        );
        if (seq !== detailSeq) return;
        if (payload.mode === "image") {
          if (isClipboardImagePath(payload.path)) {
            detailReturnTab = "artifacts";
          }
          renderImagePreview(payload.path, payload.name, payload.size, payload.blob, sessionId);
        } else if (payload.data.kind === "markdown") {
          renderMarkdownPreview(payload.data);
        } else if (payload.data.kind === "text") {
          const richKind = detectRichPreviewKind(payload.data.name || payload.data.path);
          if (richKind && contentEl && modeActionsEl && subbarEl) {
            setDetailHeader(payload.data.path, payload.data.name);
            const richCtx = {
              contentEl,
              modeActionsEl,
              subbarEl,
              setContentMode,
              setMetaItems,
              formatFileSize,
              copyText: copyTextFallback,
              notify: host.notify,
              getTextWrapMode: () => textWrapMode,
              setTextWrapMode: (next) => {
                textWrapMode = next;
              },
              onBodyRendered: (renderOpts) => {
                appendStandardPreviewTools(renderOpts);
              }
            };
            if (richKind === "html") {
              renderHtmlRichPreview(payload.data, richCtx);
            } else {
              renderJsonRichPreview(payload.data, richKind, richCtx);
            }
          } else {
            renderTextPreview(payload.data);
          }
        } else {
          renderBinaryPreview(payload.data);
        }
      } catch (err) {
        if (seq !== detailSeq || isAbortError(err)) return;
        const errStatus = typeof err === "object" && err !== null && "status" in err ? Number(err.status) : 0;
        downloadAllowed = errStatus === 413;
        syncDownloadButtons();
        if (contentEl) {
          const errBox = document.createElement("div");
          errBox.className = "term-preview-state term-preview-state-error";
          const msg = document.createElement("p");
          msg.textContent = errorMessageOf(err);
          const back = document.createElement("button");
          back.type = "button";
          back.className = "quiet-button term-preview-retry-btn";
          back.textContent = "返回列表";
          back.addEventListener("click", () => returnToBrowser());
          errBox.append(msg, back);
          contentEl.replaceChildren(errBox);
        }
      }
    }
    function returnToBrowser() {
      fullscreen.close(false);
      find.reset();
      find.setSupported(false);
      detailAbort?.abort();
      clearDownloadStatus();
      deps.setViewMode("browser");
      deps.setBrowserTab(detailReturnTab);
    }
    async function openCurrentFileExternal() {
      if (!isDesktopGuestContext() || !currentFilePath || !downloadAllowed || openingExternalPath !== null || host.isRemoteMode()) {
        return;
      }
      const targetPath = currentFilePath;
      const targetName = currentFileName || basenameOf(targetPath);
      const targetCwd = currentFileCwd;
      const targetHostId = currentDetailHostId || resolveHostIdForSession(currentDetailSessionId);
      openingExternalPath = targetPath;
      syncExternalOpenButtons();
      try {
        const requestId = `ext-${++externalOpenReqSeq}-${Date.now()}`;
        const result = await new Promise((resolve, reject) => {
          const timer = window.setTimeout(() => {
            pendingDesktopExternalOpens.delete(requestId);
            reject(new Error("打开外部编辑器超时，请稍后重试"));
          }, DESKTOP_EXTERNAL_OPEN_TIMEOUT_MS);
          pendingDesktopExternalOpens.set(requestId, { resolve, reject, timer });
          window.parent.postMessage(
            {
              type: "modelcat:open-terminal-file-external",
              requestId,
              path: targetPath,
              cwd: targetCwd,
              hostId: targetHostId
            },
            "*"
          );
        });
        const label = result.editorLabel || externalEditorLabel;
        if (result.mode === "remote_ssh") {
          host.notify(`已通过 ${label} (Remote-SSH) 打开 ${targetName}`);
        } else if (result.mode === "local_copy") {
          host.notify(`已下载临时副本并通过 ${label} 打开 ${targetName}`);
        } else {
          host.notify(`已通过 ${label} 打开 ${targetName}`);
        }
      } catch (err) {
        host.notify(`外部打开失败：${errorMessageOf(err)}`, "error");
      } finally {
        openingExternalPath = null;
        syncExternalOpenButtons();
      }
    }
    async function downloadCurrentFile() {
      if (!currentFilePath || !downloadAllowed || downloadingPath !== null || host.isRemoteMode()) return;
      const targetPath = currentFilePath;
      const targetName = currentFileName || basenameOf(targetPath) || "download";
      const targetCwd = currentFileCwd;
      const targetHostId = currentDetailHostId || resolveHostIdForSession(currentDetailSessionId);
      downloadingPath = targetPath;
      clearDownloadStatus();
      syncDownloadButtons();
      try {
        if (isDesktopGuestContext()) {
          const requestId = `dl-${++downloadReqSeq}-${Date.now()}`;
          const result = await new Promise((resolve, reject) => {
            const timer = window.setTimeout(() => {
              pendingDesktopDownloads.delete(requestId);
              reject(new Error("下载超时，请稍后重试"));
            }, DESKTOP_DOWNLOAD_TIMEOUT_MS);
            pendingDesktopDownloads.set(requestId, { resolve, reject, timer });
            window.parent.postMessage(
              {
                type: "download-terminal-file",
                requestId,
                hostId: targetHostId,
                path: targetPath,
                cwd: targetCwd,
                suggestedName: targetName
              },
              "*"
            );
          });
          const actualName = result.fileName || basenameOf(result.savedPath || "") || targetName;
          if (currentFilePath === targetPath) {
            showDownloadStatus({
              tone: "ok",
              text: `已下载到 ${actualName}`,
              title: result.savedPath || actualName,
              revealPath: result.savedPath || void 0
            });
          } else {
            host.notify(`已下载到 ${actualName}`);
          }
          return;
        }
        const api = host.getApi();
        if (!api) {
          throw new Error("当前无法连接工作区下载服务");
        }
        const qs = new URLSearchParams();
        qs.set("path", targetPath);
        if (targetCwd) qs.set("cwd", targetCwd);
        const blob = await api(
          resolveApiPath(targetHostId, `/api/terminal/files/download?${qs.toString()}`),
          void 0,
          void 0,
          async (response) => response.blob()
        );
        const objUrl = URL.createObjectURL(blob);
        try {
          const anchor = document.createElement("a");
          anchor.href = objUrl;
          anchor.download = targetName;
          anchor.rel = "noopener";
          anchor.style.display = "none";
          document.body.append(anchor);
          anchor.click();
          anchor.remove();
        } finally {
          window.setTimeout(() => {
            try {
              URL.revokeObjectURL(objUrl);
            } catch {
            }
          }, 3e4);
        }
        if (currentFilePath === targetPath) {
          showDownloadStatus({
            tone: "ok",
            text: `已下载到 ${targetName}`,
            title: targetName
          });
        } else {
          host.notify(`已下载到 ${targetName}`);
        }
      } catch (err) {
        const msg = errorMessageOf(err);
        if (currentFilePath === targetPath) {
          showDownloadStatus({
            tone: "error",
            text: `下载失败：${msg}`
          });
        } else {
          host.notify(`下载失败：${msg}`, "error");
        }
      } finally {
        downloadingPath = null;
        syncDownloadButtons();
      }
    }
    function insertCurrentPath() {
      if (!currentFilePath) return;
      deps.insertPathToFocusedTerminal(currentFilePath);
    }
    async function copyCurrentPath() {
      if (!currentFilePath) return;
      try {
        await copyTextFallback(currentFilePath);
        window.clearTimeout(copyResetTimer);
        copyBtnLabel = "已复制";
        if (copyBtn) copyBtn.textContent = "已复制";
        syncFullscreenHeaderIfOpen();
        copyResetTimer = window.setTimeout(() => {
          copyBtnLabel = "复制路径";
          if (copyBtn) copyBtn.textContent = "复制";
          syncFullscreenHeaderIfOpen();
        }, 1600);
        host.notify("已复制文件路径");
      } catch {
        host.notify("复制文件路径失败", "error");
      }
    }
    function showLocalImagePreview(saved, blob, opts) {
      detailAbort?.abort();
      detailSeq += 1;
      detailReturnTab = "artifacts";
      const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
      currentDetailSessionId = sessionId;
      currentDetailHostId = resolveHostIdForSession(sessionId);
      const pinBottom = Boolean(opts?.pinBottom);
      if (!deps.getDrawerOpen()) {
        deps.openDrawerForDetail(pinBottom);
      } else if (pinBottom) {
        host.scrollFocusedToBottom();
        requestAnimationFrame(() => {
          host.scrollFocusedToBottom();
        });
      }
      deps.setViewMode("detail");
      binaryDownloadBtn = null;
      currentFileCwd = null;
      clearDownloadStatus();
      renderImagePreview(
        saved.path,
        saved.name || basenameOf(saved.path),
        Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size,
        blob,
        sessionId
      );
    }
    const MAX_CLIPBOARD_UPLOAD_QUEUE = 8;
    const clipboardUploadQueue = [];
    async function processClipboardImageUpload(file, targetSessionId, targetSessionCwd) {
      const api = host.getApi();
      if (!api || host.isRemoteMode() || !host.hasSessions()) return;
      const nativeNoDrawerAtStart = Boolean(host.isNativeRendererActive?.() && !deps.getDrawerOpen());
      if (!nativeNoDrawerAtStart) {
        deps.refocusTerminalIfAppropriate();
      }
      try {
        const rawMime = (file.type || "").trim().toLowerCase();
        const uploadBody = rawMime.startsWith("image/") || rawMime === "application/octet-stream" ? file : file.slice(0, file.size, "application/octet-stream");
        const targetHostId = resolveHostIdForSession(targetSessionId);
        const saved = await api(
          resolveApiPath(targetHostId, "/api/terminal/clipboard-image"),
          uploadBody
        );
        if (saved.path) {
          const escaped = shellEscapePath(saved.path);
          const finalSize = Number.isFinite(saved.size) && saved.size > 0 ? saved.size : file.size;
          if (targetSessionId) {
            deps.upsertSessionArtifact(targetSessionId, {
              path: saved.path,
              baseCwd: targetSessionCwd,
              name: saved.name || basenameOf(saved.path),
              source: "pasted",
              size: finalSize,
              previewBlob: file
            });
          }
          const stillFocusedOnTarget = !targetSessionId || host.getFocusedSessionId() === targetSessionId;
          if (!stillFocusedOnTarget) {
            host.notify("截图已保存至原会话产物栏");
            return;
          }
          const pastedText = `${escaped} `;
          if (host.pasteTextToFocused) {
            host.pasteTextToFocused(pastedText);
          } else {
            host.insertInputToFocused(pastedText);
          }
          const drawerOpenNow = deps.getDrawerOpen();
          const nativeNoDrawerNow = Boolean(host.isNativeRendererActive?.() && !drawerOpenNow);
          if (!nativeNoDrawerNow) {
            host.scrollFocusedToBottom();
            deps.refocusTerminalIfAppropriate();
          }
          host.notify("已保存截图并填入路径");
          if (drawerOpenNow) {
            showLocalImagePreview(saved, file, { sessionId: targetSessionId, pinBottom: true });
          } else {
            deps.showPastePeek(saved, file, targetSessionId);
          }
          if (!nativeNoDrawerNow) {
            host.scrollFocusedToBottom();
            deps.refocusTerminalIfAppropriate();
            requestAnimationFrame(() => {
              host.scrollFocusedToBottom();
              deps.refocusTerminalIfAppropriate();
              requestAnimationFrame(() => {
                host.scrollFocusedToBottom();
                deps.refocusTerminalIfAppropriate();
              });
            });
          }
        }
      } catch (err) {
        host.notify(`保存截图失败：${errorMessageOf(err)}`, "error");
      }
    }
    async function handleClipboardImageFile(file, opts) {
      const api = host.getApi();
      if (!api || host.isRemoteMode() || !host.hasSessions()) return;
      if (file.size <= 0) {
        host.notify("剪贴板图片内容为空", "error");
        deps.refocusTerminalIfAppropriate();
        return;
      }
      if (file.size > MAX_CLIPBOARD_IMAGE_BYTES) {
        host.notify("图片超过 15 MiB 限制，无法粘贴保存", "error");
        deps.refocusTerminalIfAppropriate();
        return;
      }
      const originSessionId = opts?.sessionId ?? host.getFocusedSessionId();
      const originSessionCwd = host.getFocusedSessionCwd();
      if (uploadingImage) {
        if (clipboardUploadQueue.length >= MAX_CLIPBOARD_UPLOAD_QUEUE) {
          host.notify("待上传图片队列已满，请稍后再粘贴", "error");
          deps.refocusTerminalIfAppropriate();
          return;
        }
        return new Promise((resolve) => {
          clipboardUploadQueue.push({
            file,
            sessionId: originSessionId,
            sessionCwd: originSessionCwd,
            resolve
          });
        });
      }
      uploadingImage = true;
      try {
        await processClipboardImageUpload(file, originSessionId, originSessionCwd);
        while (clipboardUploadQueue.length > 0) {
          const next = clipboardUploadQueue.shift();
          try {
            await processClipboardImageUpload(next.file, next.sessionId, next.sessionCwd);
          } finally {
            next.resolve();
          }
        }
      } finally {
        uploadingImage = false;
        if (!(host.isNativeRendererActive?.() && !deps.getDrawerOpen())) {
          deps.refocusTerminalIfAppropriate();
        }
      }
    }
    return {
      getCurrentFilePath: () => currentFilePath,
      getCurrentDetailSessionId: () => currentDetailSessionId,
      setDetailReturnTab: (tab) => {
        detailReturnTab = tab;
      },
      setContentMode,
      revokeActiveImageUrl,
      revokeSessionObjectUrls,
      resetDetailState,
      abortDetailLoad: () => {
        detailAbort?.abort();
      },
      loadFilePreview,
      showLocalImagePreview,
      handleClipboardImageFile,
      returnToBrowser,
      openCurrentFileExternal,
      downloadCurrentFile,
      insertCurrentPath,
      copyCurrentPath
    };
  }

  // terminal/types.ts
  var LAYOUT_PRESETS = [
    { id: "1x1", label: "单屏", cols: 1, rows: 1, dimText: "1×1" },
    { id: "1x2", label: "左右双屏", cols: 2, rows: 1, dimText: "1×2" },
    { id: "2x1", label: "上下双屏", cols: 1, rows: 2, dimText: "2×1" },
    { id: "2x2", label: "四宫格", cols: 2, rows: 2, dimText: "2×2" },
    { id: "2x3", label: "六宫格", cols: 3, rows: 2, dimText: "2×3" },
    { id: "3x3", label: "九宫格", cols: 3, rows: 3, dimText: "3×3" }
  ];
  var LAYOUT_PRESET_MAP = {
    "1x1": LAYOUT_PRESETS[0],
    "1x2": LAYOUT_PRESETS[1],
    "2x1": LAYOUT_PRESETS[2],
    "2x2": LAYOUT_PRESETS[3],
    "2x3": LAYOUT_PRESETS[4],
    "3x3": LAYOUT_PRESETS[5]
  };
  var SLOT_ICONS = {
    collapse: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 4v16M15 9l-3 3 3 3"/></svg>',
    chevronRight: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m9 6 6 6-6 6"/></svg>',
    chevronLeft: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m15 6-6 6 6 6"/></svg>',
    chevronDown: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>',
    chevronUp: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m6 15 6-6 6 6"/></svg>',
    expand: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M14 4h6v6m0-6-7 7M4 14v6h6m-6 0 7-7"/></svg>',
    restore: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 10h-6V4m0 6 7-7M4 14h6v6m0-6-7 7"/></svg>',
    restart: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 9a8 8 0 1 1 1 8M5 4v5h5"/><path d="m11 9 5 3-5 3V9Z"/></svg>',
    clear: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 7h16M7 12h10M10 17h4"/></svg>',
    close: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    plus: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 5v14M5 12h14"/></svg>',
    play: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7L8 5Z"/></svg>',
    check: '<svg class="term-layout-check" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m5 12 4 4L19 6"/></svg>',
    globe: '<svg class="term-slot-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a13 13 0 0 1 0 18M12 3a13 13 0 0 0 0 18"/></svg>'
  };
  var STORAGE_TERMINAL_DEFAULT_PROXY_KEY = "modelcat.terminal.defaultProxy";
  var LEGACY_STORAGE_USE_FIXED_EGRESS_KEY = "modelcat.launcher.useFixedEgress";
  var LEGACY_STORAGE_EMBEDDED_PROXY_KEY = "modelcat.launcher.embeddedProxy";
  var STORAGE_LAYOUT_KEY = "modelcat.terminal.layout.v1";
  var STORAGE_SESSION_NAMES_KEY = "modelcat.terminal.sessionNames.v1";
  var STORAGE_SNAPSHOT_KEY = "modelcat.terminal.snapshot.v1";
  var MAX_SNAPSHOT_AGE_MS = 7 * 24 * 60 * 60 * 1e3;
  var MAX_RESTORE_SESSIONS = 12;
  var MAX_SESSION_CUSTOM_NAME_LEN = 48;
  var MAX_STORED_SESSION_NAMES = 200;
  var TERM_FONT_FAMILY = '"JetBrains Mono", "SF Mono", Menlo, Monaco, "PingFang SC", monospace';
  var TERM_LINE_HEIGHT = 1.28;
  var TERM_PANE_PAD_X = 32;
  var TERM_PANE_PAD_Y = 20;
  var TERM_MULTIPANE_PAD_X = 20;
  var TERM_MULTIPANE_PAD_Y = 12;
  var TERM_SLOT_HEAD_HEIGHT = 26;
  var TERM_CHROME_HEIGHT = 64;
  var MIN_PANE_WIDTH_PX = 140;
  var MIN_PANE_HEIGHT_PX = 100;
  var MIN_COL_WEIGHT = 0.14;
  var MIN_ROW_WEIGHT = 0.15;
  var TERM_SLOT_DRAG_MIME = "application/x-modelcat-term-slot";
  var TERM_WORKSPACE_TAB_DRAG_MIME = "application/x-modelcat-term-workspace-tab";
  var CLOSE_SHORTCUT_DEDUP_MS = 150;
  var PIN_BOTTOM_WINDOW_MS = 1200;
  var WS_CONNECT_TIMEOUT_MS = 6e3;

  // terminal/utils.ts
  function isLayoutPresetId(value) {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(LAYOUT_PRESET_MAP, value);
  }
  function smallestPresetForSessionCount(occupiedCount, current) {
    if (occupiedCount <= 1) return "1x1";
    if (occupiedCount <= 2) return current === "2x1" ? "2x1" : "1x2";
    if (occupiedCount <= 4) return "2x2";
    if (occupiedCount <= 6) return "2x3";
    return "3x3";
  }
  function equalWeights(count) {
    const safeCount = Math.max(1, Math.floor(count));
    const unit = 1 / safeCount;
    return Array.from({ length: safeCount }, () => unit);
  }
  function normalizeWeights(raw, count, minWeight) {
    const safeCount = Math.max(1, Math.floor(count));
    if (safeCount === 1) return [1];
    if (!Array.isArray(raw) || raw.length !== safeCount) {
      return equalWeights(safeCount);
    }
    const nums = raw.map((v) => typeof v === "number" && Number.isFinite(v) && v > 0 ? v : NaN);
    if (nums.some((v) => !Number.isFinite(v))) {
      return equalWeights(safeCount);
    }
    const sum = nums.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(sum) || sum <= 0) {
      return equalWeights(safeCount);
    }
    const normalized = nums.map((v) => v / sum);
    const maxMin = Math.min(minWeight, 1 / (safeCount + 0.5));
    const clamped = normalized.map((v) => Math.max(maxMin, v));
    const clampedSum = clamped.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(clampedSum) || clampedSum <= 0) {
      return equalWeights(safeCount);
    }
    return clamped.map((v) => v / clampedSum);
  }
  function clampNumber(value, min, max) {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
  }
  function presetGridSvg(cols, rows) {
    const x = 2;
    const y = 2.5;
    const w = 14;
    const h = 13;
    const lines = [];
    for (let c = 1; c < cols; c++) {
      const lx = (x + w * c / cols).toFixed(2);
      lines.push(`<line x1="${lx}" y1="${y}" x2="${lx}" y2="${y + h}"/>`);
    }
    for (let r = 1; r < rows; r++) {
      const ly = (y + h * r / rows).toFixed(2);
      lines.push(`<line x1="${x}" y1="${ly}" x2="${x + w}" y2="${ly}"/>`);
    }
    return `<svg class="term-layout-glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/>` + lines.join("") + "</svg>";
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
  var colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
  function getColorSchemeMediaQuery() {
    return colorSchemeQuery;
  }
  function isDarkThemeActive() {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === "dark") return true;
    if (explicit === "light") return false;
    return colorSchemeQuery.matches;
  }
  function xtermTheme() {
    if (isDarkThemeActive()) {
      return {
        background: "#141618",
        foreground: "#e7e9eb",
        cursor: "#efede8",
        cursorAccent: "#141618",
        selectionBackground: "rgba(137, 174, 222, 0.30)",
        black: "#24272b",
        red: "#f08b82",
        green: "#7bca9c",
        yellow: "#e4bc72",
        blue: "#89add2",
        magenta: "#cfa2e6",
        cyan: "#7ac7d1",
        white: "#d9d8d4",
        brightBlack: "#767b82",
        brightRed: "#f5a8a1",
        brightGreen: "#99d9b4",
        brightYellow: "#edd093",
        brightBlue: "#a8c6e6",
        brightMagenta: "#dfbcef",
        brightCyan: "#9ad8e0",
        brightWhite: "#f5f4f1"
      };
    }
    return {
      background: "#f8f9fa",
      foreground: "#23272c",
      cursor: "#292825",
      cursorAccent: "#f8f9fa",
      selectionBackground: "rgba(52, 93, 145, 0.20)",
      black: "#23272c",
      red: "#ae3933",
      green: "#286947",
      yellow: "#86580e",
      blue: "#285c99",
      magenta: "#7a457e",
      cyan: "#216773",
      white: "#d6d4ce",
      brightBlack: "#606772",
      brightRed: "#c64b44",
      brightGreen: "#338058",
      brightYellow: "#9f6b17",
      brightBlue: "#3970b2",
      brightMagenta: "#935898",
      brightCyan: "#2c808e",
      brightWhite: "#ffffff"
    };
  }
  function toolBadgeText(toolKind) {
    if (toolKind === "codex") return "Codex";
    if (toolKind === "claude") return "Claude";
    if (toolKind === "agy") return "Antigravity";
    return "Shell";
  }
  function pathBasename(dir) {
    const clean = String(dir || "").replace(/\/+$/, "");
    if (!clean) return "/";
    const parts = clean.split("/");
    return parts[parts.length - 1] || clean;
  }
  function shortenHomePath(dir) {
    const raw = String(dir || "").trim();
    if (!raw) return "—";
    const replaced = raw.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
    return replaced || raw;
  }
  function effectiveAgentState(s) {
    const statusLower = String(s.status || "").trim().toLowerCase();
    const rawState = String(s.agent_state || "").trim().toLowerCase();
    if (statusLower === "exited" || rawState === "exited") return "exited";
    if (rawState === "blocked") return "blocked";
    if (rawState === "working") return "working";
    if (rawState === "done") return "done";
    if (rawState === "idle") return "idle";
    return s.unread_since ? "done" : "idle";
  }
  function agentStateLabel(state) {
    switch (state) {
      case "blocked":
        return "待确认";
      case "working":
        return "运行中";
      case "done":
        return "已完成";
      case "exited":
        return "已退出";
      case "idle":
      default:
        return "空闲";
    }
  }
  function agentStatePillText(state) {
    switch (state) {
      case "blocked":
        return "待确认";
      case "done":
        return "已完成";
      case "working":
        return "运行中";
      case "exited":
        return "已退出";
      case "idle":
      default:
        return "";
    }
  }
  function agentStatePriority(state) {
    switch (state) {
      case "blocked":
        return 0;
      case "done":
        return 1;
      case "working":
        return 2;
      case "idle":
        return 3;
      case "exited":
      default:
        return 4;
    }
  }
  function formatProxyBadge(s, _compact = false, opts) {
    const directLabel = opts?.isRemoteHost ? "远端直连" : "本机直连";
    if (s.proxy_enabled) {
      const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : "";
      const text = region ? `${region} 固定出口` : "固定出口";
      const title = `当前会话已开启固定出口（AI 与研发白名单域名走固定出口），点击可切换为${directLabel}并重启`;
      return { text, mode: "proxy", title };
    }
    return {
      text: directLabel,
      mode: "direct",
      title: `当前会话为${directLabel}，点击可切换为固定出口并重启`
    };
  }
  function isTerminalProtocolReport(chunk) {
    if (!chunk || chunk.charCodeAt(0) !== 27) return false;
    if (chunk === "\x1B[I" || chunk === "\x1B[O" || chunk === "\x1B[0n") return true;
    if (/^\x1b\[<\d+;\d+;\d+[Mm]$/.test(chunk)) return true;
    if (/^\x1b\[[?>]?\d+(?:;\d+)*[Rc]$/.test(chunk)) return true;
    if (/^\x1b\[\??\d+(?:;\d+)*\$y$/.test(chunk)) return true;
    if (/^\x1b\](?:4|10|11|12);[^\x07\x1b]*(?:\x07|\x1b\\)$/.test(chunk)) return true;
    return false;
  }
  var utf8Encoder = typeof TextEncoder === "function" ? new TextEncoder() : null;
  function utf8ByteLength(str) {
    return utf8Encoder ? utf8Encoder.encode(str).length : str.length;
  }
  function readTerminalDefaultProxyPref() {
    try {
      const raw = (localStorage.getItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY) || "").trim().toLowerCase();
      if (raw === "1" || raw === "true") return true;
      if (raw === "0" || raw === "false") return false;
      const legacyUse = (localStorage.getItem(LEGACY_STORAGE_USE_FIXED_EGRESS_KEY) || "").trim().toLowerCase();
      if (legacyUse === "1" || legacyUse === "true") return true;
      if (legacyUse === "0" || legacyUse === "false") return false;
      const legacyEmb = (localStorage.getItem(LEGACY_STORAGE_EMBEDDED_PROXY_KEY) || "").trim().toLowerCase();
      return legacyEmb === "1" || legacyEmb === "true";
    } catch {
      return false;
    }
  }
  function writeTerminalDefaultProxyPref(enabled) {
    try {
      localStorage.setItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY, enabled ? "1" : "0");
    } catch {
    }
  }
  function isProxyStatusAvailable(status) {
    if (!status) return false;
    const available = Boolean(status.available || status.ready);
    const reason = String(status.egress_reason || "").trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== "unconfigured");
    return available && !hasPolicyBlock;
  }
  function isProxyStatusRunning(status) {
    if (!status) return false;
    const reason = String(status.egress_reason || "").trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== "unconfigured");
    return status.running === true && !hasPolicyBlock;
  }
  function isProxyUnavailableError(err) {
    const info = asApiError(err);
    return info.code === "proxy_unavailable" || Boolean(info.egress_reason);
  }
  function parseOutputTimestampMs(s) {
    if (!s.last_output_at) return 0;
    const parsed = Date.parse(s.last_output_at);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  function isNonXtermEditableElement(el) {
    if (!el) return false;
    if (el.closest(".xterm")) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
      return true;
    }
    return Boolean(el instanceof HTMLElement && el.isContentEditable);
  }
  function sessionPollSignature(s) {
    return [
      s.id,
      s.status ?? "",
      s.agent_state ?? "",
      s.last_line ?? "",
      s.exit_code ?? "",
      s.title ?? "",
      s.osc_title ?? "",
      s.unread_since ?? "",
      s.last_output_at ?? "",
      s.kitty_keyboard_active ? "1" : "0",
      s.proxy_enabled ? "1" : "0",
      s.proxy_region ?? "",
      s.proxy_tier ?? ""
    ].join("");
  }

  // terminal/preview/paste-peek.ts
  var PASTE_PEEK_AUTO_DISMISS_MS = 7e3;
  var PASTE_PEEK_LEAVE_GRACE_MS = 2500;
  var NATIVE_PEEK_DIM_PROBE_TIMEOUT_MS = 160;
  function blobToBase64(blob) {
    if (typeof FileReader !== "undefined") {
      return new Promise((resolve) => {
        try {
          const reader = new FileReader();
          reader.onload = () => {
            const result = typeof reader.result === "string" ? reader.result : "";
            const commaIdx = result.indexOf(",");
            resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
          };
          reader.onerror = () => resolve("");
          reader.readAsDataURL(blob);
        } catch {
          resolve("");
        }
      });
    }
    if (typeof blob.arrayBuffer === "function") {
      return blob.arrayBuffer().then((buf) => {
        const bytes = new Uint8Array(buf);
        let binary = "";
        const chunkSize = 32768;
        for (let i = 0; i < bytes.length; i += chunkSize) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
        }
        return btoa(binary);
      }).catch(() => "");
    }
    return Promise.resolve("");
  }
  function probeImageDimensions(blob) {
    if (typeof Image === "undefined" || typeof URL?.createObjectURL !== "function") {
      return Promise.resolve({ width: 0, height: 0 });
    }
    return new Promise((resolve) => {
      let settled = false;
      let objUrl = "";
      try {
        objUrl = URL.createObjectURL(blob);
      } catch {
        resolve({ width: 0, height: 0 });
        return;
      }
      const img = new Image();
      const finish = (width, height) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        try {
          URL.revokeObjectURL(objUrl);
        } catch {
        }
        resolve({ width, height });
      };
      const timer = window.setTimeout(() => finish(0, 0), NATIVE_PEEK_DIM_PROBE_TIMEOUT_MS);
      img.onload = () => finish(img.naturalWidth || 0, img.naturalHeight || 0);
      img.onerror = () => finish(0, 0);
      img.src = objUrl;
    });
  }
  function createPastePeekController(deps) {
    const {
      host,
      lightbox,
      lightboxDomEl,
      updateArtifactDimensions,
      showLocalImagePreview,
      refocusTerminalIfAppropriate
    } = deps;
    let peekEl = null;
    let peekObjectUrl = null;
    let peekSessionId = null;
    let peekTimer = 0;
    let peekHovered = false;
    let peekFocused = false;
    let nativePeekActive = false;
    let nativePeekSeq = 0;
    let nativePeekState = null;
    let standaloneLightboxUrl = null;
    let standaloneLightboxPath = "";
    let standaloneLightboxSessionId = null;
    function revokeStandaloneLightboxUrl() {
      if (standaloneLightboxUrl) {
        try {
          URL.revokeObjectURL(standaloneLightboxUrl);
        } catch {
        }
        standaloneLightboxUrl = null;
      }
      standaloneLightboxPath = "";
      standaloneLightboxSessionId = null;
    }
    if (lightboxDomEl && typeof MutationObserver === "function") {
      const lightboxObserver = new MutationObserver(() => {
        if (lightboxDomEl.hidden && standaloneLightboxUrl) {
          revokeStandaloneLightboxUrl();
        }
      });
      lightboxObserver.observe(lightboxDomEl, {
        attributes: true,
        attributeFilter: ["hidden"]
      });
    }
    function clearPeekTimer() {
      if (peekTimer) {
        window.clearTimeout(peekTimer);
        peekTimer = 0;
      }
    }
    function dismissPastePeek(opts) {
      clearPeekTimer();
      peekHovered = false;
      peekFocused = false;
      const prevSessionId = nativePeekState?.sessionId ?? peekSessionId;
      peekSessionId = null;
      nativePeekSeq += 1;
      if (nativePeekActive) {
        nativePeekActive = false;
        nativePeekState = null;
        host.dismissNativePastePeek?.(prevSessionId);
      }
      if (peekEl) {
        peekEl.remove();
        peekEl = null;
      }
      if (!opts?.keepObjectUrl && peekObjectUrl) {
        try {
          URL.revokeObjectURL(peekObjectUrl);
        } catch {
        }
      }
      peekObjectUrl = null;
    }
    function handleNativePastePeekAction(action, actionSessionId, actionPeekId) {
      const current = nativePeekState;
      if (!current) return;
      if (typeof actionPeekId === "number" && actionPeekId > 0 && actionPeekId !== current.peekId) {
        return;
      }
      if (actionSessionId && current.sessionId && actionSessionId !== current.sessionId) {
        return;
      }
      const normalized = action.trim().toLowerCase();
      if (normalized !== "fullscreen" && normalized !== "drawer" && normalized !== "dismiss") {
        return;
      }
      nativePeekSeq += 1;
      nativePeekActive = false;
      nativePeekState = null;
      peekSessionId = null;
      if (normalized === "fullscreen") {
        revokeStandaloneLightboxUrl();
        const lbUrl = URL.createObjectURL(current.blob);
        standaloneLightboxUrl = lbUrl;
        standaloneLightboxPath = current.saved.path;
        standaloneLightboxSessionId = current.sessionId;
        lightbox.open(lbUrl, current.displayName, current.width, current.height);
        if (!lightbox.isOpen()) {
          revokeStandaloneLightboxUrl();
        }
        return;
      }
      if (normalized === "drawer") {
        showLocalImagePreview(current.saved, current.blob, {
          sessionId: current.sessionId,
          pinBottom: true
        });
        refocusTerminalIfAppropriate();
        return;
      }
      refocusTerminalIfAppropriate();
    }
    function schedulePeekDismiss(delayMs) {
      clearPeekTimer();
      if (!peekEl) return;
      peekTimer = window.setTimeout(() => {
        peekTimer = 0;
        dismissPastePeek();
      }, delayMs);
    }
    function setPeekMetaItems(metaContainer, items) {
      metaContainer.replaceChildren();
      for (const text of items) {
        if (!text) continue;
        const span = document.createElement("span");
        span.textContent = text;
        metaContainer.append(span);
      }
    }
    function showPastePeek(saved, blob, sessionId) {
      if (!host.isPageVisible() || host.isRemoteMode() || !host.hasSessions()) return;
      dismissPastePeek();
      const displayName = saved.name || basenameOf(saved.path);
      const finalSize = Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size;
      if (host.isNativeRendererActive?.() && host.showNativePastePeek) {
        const seq = ++nativePeekSeq;
        const nextState = {
          peekId: seq,
          saved,
          blob,
          displayName,
          sessionId,
          width: 0,
          height: 0
        };
        nativePeekActive = true;
        nativePeekState = nextState;
        peekSessionId = sessionId;
        void Promise.all([blobToBase64(blob), probeImageDimensions(blob)]).then(([imageBase64, dims]) => {
          if (seq !== nativePeekSeq || !nativePeekActive || nativePeekState !== nextState || !host.isPageVisible() || host.isRemoteMode() || !host.hasSessions() || !host.isNativeRendererActive?.()) {
            return;
          }
          if (!imageBase64) {
            nativePeekActive = false;
            nativePeekState = null;
            peekSessionId = null;
            return;
          }
          if (dims.width > 0 && dims.height > 0) {
            nextState.width = dims.width;
            nextState.height = dims.height;
            updateArtifactDimensions(sessionId, saved.path, dims.width, dims.height);
          }
          const metaParts = [];
          if (dims.width > 0 && dims.height > 0) {
            metaParts.push(`${dims.width} × ${dims.height}`);
          }
          if (finalSize > 0) {
            metaParts.push(formatFileSize(finalSize));
          }
          const meta = metaParts.length > 0 ? metaParts.join("  ") : "剪贴板图片";
          const sent = host.showNativePastePeek?.({
            peekId: seq,
            sessionId,
            imageBase64,
            title: displayName,
            meta,
            isDark: isDarkThemeActive()
          });
          if (!sent) {
            nativePeekActive = false;
            nativePeekState = null;
            peekSessionId = null;
          }
        });
        return;
      }
      const objUrl = URL.createObjectURL(blob);
      peekObjectUrl = objUrl;
      peekSessionId = sessionId;
      const card = document.createElement("div");
      card.id = "term-paste-peek";
      card.className = "term-paste-peek";
      card.setAttribute("role", "region");
      card.setAttribute("aria-label", "已粘贴截图预览");
      const head = document.createElement("div");
      head.className = "term-paste-peek-head";
      const info = document.createElement("div");
      info.className = "term-paste-peek-info";
      const nameEl = document.createElement("span");
      nameEl.className = "term-paste-peek-name";
      nameEl.textContent = displayName;
      nameEl.title = displayName;
      const peekMetaEl = document.createElement("div");
      peekMetaEl.className = "term-paste-peek-meta";
      setPeekMetaItems(peekMetaEl, finalSize > 0 ? [formatFileSize(finalSize)] : ["剪贴板图片"]);
      info.append(nameEl, peekMetaEl);
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "quiet-button term-paste-peek-close";
      closeBtn.textContent = "×";
      closeBtn.title = "关闭预览卡片";
      closeBtn.setAttribute("aria-label", "关闭预览卡片");
      head.append(info, closeBtn);
      const thumbBtn = document.createElement("button");
      thumbBtn.type = "button";
      thumbBtn.className = "term-paste-peek-thumb-btn";
      thumbBtn.title = "点击全屏预览";
      thumbBtn.setAttribute("aria-label", `全屏预览 ${displayName}`);
      const thumbImg = document.createElement("img");
      thumbImg.className = "term-paste-peek-thumb";
      thumbImg.alt = displayName;
      thumbImg.decoding = "async";
      thumbImg.draggable = false;
      thumbImg.src = objUrl;
      thumbBtn.append(thumbImg);
      const actions = document.createElement("div");
      actions.className = "term-paste-peek-actions";
      const fullscreenBtn = document.createElement("button");
      fullscreenBtn.type = "button";
      fullscreenBtn.className = "term-paste-peek-action term-paste-peek-action-primary";
      fullscreenBtn.textContent = "全屏";
      fullscreenBtn.title = "全屏预览图片";
      const drawerBtn = document.createElement("button");
      drawerBtn.type = "button";
      drawerBtn.className = "term-paste-peek-action";
      drawerBtn.textContent = "产物栏";
      drawerBtn.title = "在右侧产物栏中查看";
      actions.append(fullscreenBtn, drawerBtn);
      card.append(head, thumbBtn, actions);
      const openInLightboxDirectly = () => {
        const natW = thumbImg.naturalWidth;
        const natH = thumbImg.naturalHeight;
        const transferUrl = peekObjectUrl;
        revokeStandaloneLightboxUrl();
        dismissPastePeek({ keepObjectUrl: Boolean(transferUrl) });
        const lbUrl = transferUrl || URL.createObjectURL(blob);
        standaloneLightboxUrl = lbUrl;
        standaloneLightboxPath = saved.path;
        standaloneLightboxSessionId = sessionId;
        lightbox.open(lbUrl, displayName, natW, natH);
        if (!lightbox.isOpen()) {
          revokeStandaloneLightboxUrl();
        }
      };
      thumbImg.addEventListener("load", () => {
        const w = thumbImg.naturalWidth;
        const h = thumbImg.naturalHeight;
        const metaItems = [];
        if (w > 0 && h > 0) {
          metaItems.push(`${w} × ${h}`);
          updateArtifactDimensions(sessionId, saved.path, w, h);
        }
        if (finalSize > 0) metaItems.push(formatFileSize(finalSize));
        if (metaItems.length > 0) {
          setPeekMetaItems(peekMetaEl, metaItems);
        }
      });
      thumbBtn.addEventListener("click", openInLightboxDirectly);
      fullscreenBtn.addEventListener("click", openInLightboxDirectly);
      drawerBtn.addEventListener("click", () => {
        dismissPastePeek();
        showLocalImagePreview(saved, blob, { sessionId, pinBottom: true });
        refocusTerminalIfAppropriate();
      });
      closeBtn.addEventListener("click", () => {
        dismissPastePeek();
        refocusTerminalIfAppropriate();
      });
      card.addEventListener("pointerenter", () => {
        peekHovered = true;
        clearPeekTimer();
      });
      card.addEventListener("pointerleave", () => {
        peekHovered = false;
        if (!peekFocused) {
          schedulePeekDismiss(PASTE_PEEK_LEAVE_GRACE_MS);
        }
      });
      card.addEventListener("focusin", () => {
        peekFocused = true;
        clearPeekTimer();
      });
      card.addEventListener("focusout", (ev) => {
        const next = ev.relatedTarget instanceof Node ? ev.relatedTarget : null;
        if (next && card.contains(next)) return;
        peekFocused = false;
        if (!peekHovered) {
          schedulePeekDismiss(PASTE_PEEK_LEAVE_GRACE_MS);
        }
      });
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          dismissPastePeek();
          refocusTerminalIfAppropriate();
        }
      });
      peekEl = card;
      host.workspaceBodyEl.append(card);
      schedulePeekDismiss(PASTE_PEEK_AUTO_DISMISS_MS);
    }
    window.addEventListener("pagehide", () => {
      dismissPastePeek();
      revokeStandaloneLightboxUrl();
    });
    return {
      showPastePeek,
      dismissPastePeek,
      handleNativePastePeekAction,
      getPeekSessionId: () => peekSessionId,
      getStandaloneLightboxPath: () => standaloneLightboxPath,
      getStandaloneLightboxSessionId: () => standaloneLightboxSessionId,
      revokeStandaloneLightboxUrl
    };
  }

  // terminal/preview/resizer.ts
  function createPreviewResizerController(deps) {
    const { host, resizerEl, drawerEl, isDrawerOpen, cancelPendingGeometrySync } = deps;
    let persistedWidthPx = null;
    let cancelResizeImpl = null;
    function loadPersistedWidth() {
      try {
        const raw = localStorage.getItem(STORAGE_PREVIEW_WIDTH_KEY);
        if (!raw) return;
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed >= MIN_PREVIEW_WIDTH_PX && parsed <= MAX_PREVIEW_WIDTH_PX) {
          persistedWidthPx = Math.round(parsed);
        }
      } catch {
      }
    }
    function savePersistedWidth(widthPx) {
      persistedWidthPx = widthPx;
      try {
        if (widthPx === null) {
          localStorage.removeItem(STORAGE_PREVIEW_WIDTH_KEY);
        } else {
          localStorage.setItem(STORAGE_PREVIEW_WIDTH_KEY, String(Math.round(widthPx)));
        }
      } catch {
      }
    }
    function clampPreviewWidth(rawWidth) {
      const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1e3;
      const maxAllowed = Math.max(
        MIN_PREVIEW_WIDTH_PX,
        Math.min(
          MAX_PREVIEW_WIDTH_PX,
          Math.floor(bodyWidth * 0.72),
          Math.floor(bodyWidth - MIN_STAGE_WIDTH_PX)
        )
      );
      return Math.max(MIN_PREVIEW_WIDTH_PX, Math.min(maxAllowed, Math.round(rawWidth)));
    }
    function computeDrawerWidthPx() {
      if (persistedWidthPx !== null) {
        return clampPreviewWidth(persistedWidthPx);
      }
      const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1e3;
      return clampPreviewWidth(Math.round(bodyWidth * 0.34));
    }
    function applyDrawerWidth() {
      if (!drawerEl) return;
      const widthPx = computeDrawerWidthPx();
      drawerEl.style.setProperty("--term-preview-width", `${widthPx}px`);
    }
    loadPersistedWidth();
    applyDrawerWidth();
    if (resizerEl && drawerEl) {
      let activeDragPointerId = null;
      let dragStartX = 0;
      let dragStartWidth = 0;
      let dragCurrentWidth = null;
      const onWindowPointerMove = (ev) => {
        if (activeDragPointerId === null || ev.pointerId !== activeDragPointerId) return;
        ev.preventDefault();
        const deltaX = dragStartX - ev.clientX;
        const nextWidth = clampPreviewWidth(dragStartWidth + deltaX);
        dragCurrentWidth = nextWidth;
        drawerEl.style.setProperty("--term-preview-width", `${nextWidth}px`);
      };
      const finishDrag = (ev) => {
        if (activeDragPointerId === null) return;
        if (ev && ev.pointerId !== activeDragPointerId) return;
        const releasedPointerId = activeDragPointerId;
        activeDragPointerId = null;
        if (dragCurrentWidth !== null) {
          savePersistedWidth(dragCurrentWidth);
          dragCurrentWidth = null;
        }
        resizerEl.dataset.dragging = "false";
        host.workspaceBodyEl.dataset.previewResizing = "false";
        window.removeEventListener("pointermove", onWindowPointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
        window.removeEventListener("blur", onWindowBlur);
        try {
          if (resizerEl.hasPointerCapture?.(releasedPointerId)) {
            resizerEl.releasePointerCapture(releasedPointerId);
          }
        } catch {
        }
        host.onDrawerGeometryChange(true);
      };
      const onWindowBlur = () => {
        finishDrag();
      };
      cancelResizeImpl = () => {
        finishDrag();
      };
      resizerEl.addEventListener("pointerdown", (ev) => {
        if (ev.button !== 0 || !isDrawerOpen()) return;
        ev.preventDefault();
        cancelPendingGeometrySync();
        if (activeDragPointerId !== null) {
          finishDrag();
        }
        activeDragPointerId = ev.pointerId;
        dragStartX = ev.clientX;
        dragStartWidth = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
        dragCurrentWidth = dragStartWidth;
        resizerEl.dataset.dragging = "true";
        host.workspaceBodyEl.dataset.previewResizing = "true";
        host.onDrawerGeometryStart(false);
        window.addEventListener("pointermove", onWindowPointerMove);
        window.addEventListener("pointerup", finishDrag);
        window.addEventListener("pointercancel", finishDrag);
        window.addEventListener("blur", onWindowBlur);
        try {
          resizerEl.setPointerCapture(ev.pointerId);
        } catch {
        }
      });
      resizerEl.addEventListener("lostpointercapture", finishDrag);
      resizerEl.addEventListener("dblclick", () => {
        if (!isDrawerOpen()) return;
        host.onDrawerGeometryStart(false);
        savePersistedWidth(null);
        applyDrawerWidth();
        host.onDrawerGeometryChange(true);
      });
      resizerEl.addEventListener("keydown", (ev) => {
        if (!isDrawerOpen()) return;
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
        ev.preventDefault();
        host.onDrawerGeometryStart(false);
        const current = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
        const delta = ev.key === "ArrowLeft" ? 24 : -24;
        const nextWidth = clampPreviewWidth(current + delta);
        savePersistedWidth(nextWidth);
        drawerEl.style.setProperty("--term-preview-width", `${nextWidth}px`);
        host.onDrawerGeometryChange(true);
      });
    }
    return {
      applyDrawerWidth,
      cancelActiveResize: () => cancelResizeImpl?.()
    };
  }

  // terminal/preview/artifacts.ts
  function formatDirectoryPathTail(fullPath, maxChars = 40) {
    const display = shortenHomeForDisplay(fullPath.trim());
    if (!display || display.length <= maxChars) return display;
    const parts = display.split("/").filter(Boolean);
    if (parts.length <= 1) {
      return `…${display.slice(-(maxChars - 1))}`;
    }
    const kept = [];
    let length = 2;
    for (let idx = parts.length - 1; idx >= 0; idx--) {
      const seg = parts[idx];
      const nextLen = length + seg.length + (kept.length > 0 ? 1 : 0);
      if (kept.length >= 2 && nextLen > maxChars) {
        break;
      }
      kept.unshift(seg);
      length = nextLen;
      if (kept.length >= 2 && length >= maxChars - 6) {
        break;
      }
    }
    if (kept.length === parts.length) return display;
    const tail = `…/${kept.join("/")}`;
    if (tail.length > maxChars && kept.length > 1) {
      const last = kept[kept.length - 1];
      const oneSeg = `…/${last}`;
      return oneSeg.length <= maxChars ? oneSeg : `…/${last.slice(-(maxChars - 3))}`;
    }
    return tail;
  }
  function createPreviewArtifactsController(deps) {
    const {
      host,
      dom,
      isDrawerOpen,
      getViewMode,
      insertPathToFocusedTerminal,
      openArtifactDetail,
      openWorkspaceFileDetail
    } = deps;
    const {
      browserViewEl,
      artifactsTabBtn,
      artifactsCountEl,
      workspaceTabBtn,
      workspaceBarEl,
      upBtn,
      homeBtn,
      refreshBtn,
      dirEl,
      filterAllBtn,
      filterImagesBtn,
      searchInput,
      listEl
    } = dom;
    let browserTab = "artifacts";
    let filterMode = "all";
    let followSessionCwd = true;
    let currentDir = "";
    let currentDirHostId = host.getFocusedSessionHostId?.() || "local";
    let parentDir = null;
    let dirEntries = [];
    let browserLoading = false;
    let browserError = "";
    let browserSeq = 0;
    let browserAbort = null;
    let artifactsSeq = 0;
    let artifactsAbort = null;
    let nativeActivityRefreshTimer = 0;
    function resolveApiPath(hostId, path) {
      return host.apiPathForHost ? host.apiPathForHost(hostId, path) : path;
    }
    function hostIdForSession(sessionId) {
      return host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? "local";
    }
    function remoteSessionIdFor(sessionId) {
      return host.getRemoteSessionId?.(sessionId) || sessionId;
    }
    const sessionArtifacts = /* @__PURE__ */ new Map();
    const pendingArtifactBatches = /* @__PURE__ */ new Map();
    const closedSessionIds = /* @__PURE__ */ new Set();
    function clearNativeActivityRefreshTimer() {
      if (nativeActivityRefreshTimer) {
        window.clearTimeout(nativeActivityRefreshTimer);
        nativeActivityRefreshTimer = 0;
      }
    }
    function abortArtifactsSync() {
      clearNativeActivityRefreshTimer();
      artifactsAbort?.abort();
      artifactsAbort = null;
      artifactsSeq += 1;
    }
    function normalizeServerArtifactKind(rawKind, resolvedPath) {
      if (rawKind === "image" || rawKind === "markdown" || rawKind === "text" || rawKind === "binary") {
        return rawKind;
      }
      return kindForPath(resolvedPath);
    }
    function mergeServerArtifacts(sessionId, records, serverCwd) {
      if (!sessionId || closedSessionIds.has(sessionId)) return;
      const existing = sessionArtifacts.get(sessionId) ?? [];
      const pastedItems = [];
      const existingOutputById = /* @__PURE__ */ new Map();
      const pastedIds = /* @__PURE__ */ new Set();
      const pastedNames = /* @__PURE__ */ new Set();
      for (const item of existing) {
        if (item.source === "pasted") {
          pastedItems.push(item);
          pastedIds.add(item.id);
          pastedNames.add(item.name);
        } else {
          existingOutputById.set(item.id, item);
        }
      }
      const now = Date.now();
      const serverOutputItems = [];
      const seenOutputIds = /* @__PURE__ */ new Set();
      for (let idx = 0; idx < records.length; idx++) {
        const rec = records[idx];
        if (!rec || typeof rec.path !== "string") continue;
        const cleanRaw = sanitizePreviewFilePath(rec.path);
        if (!cleanRaw) continue;
        const baseCwd = typeof rec.base_cwd === "string" && rec.base_cwd.trim() ? rec.base_cwd.trim() : serverCwd || host.getFocusedSessionCwd() || null;
        const resolvedPath = resolveArtifactPath(cleanRaw, baseCwd);
        if (!resolvedPath || isNoisyOutputArtifactPath(resolvedPath)) continue;
        const name = typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : basenameOf(resolvedPath);
        const isClip = isClipboardImagePath(resolvedPath);
        const isBare = !cleanRaw.includes("/");
        if (pastedIds.has(resolvedPath) || isClip && pastedNames.has(name) || isBare && pastedNames.has(name)) {
          continue;
        }
        if (seenOutputIds.has(resolvedPath)) continue;
        seenOutputIds.add(resolvedPath);
        const prev = existingOutputById.get(resolvedPath);
        serverOutputItems.push({
          id: resolvedPath,
          path: resolvedPath,
          baseCwd: baseCwd ?? prev?.baseCwd ?? null,
          name: name || prev?.name || basenameOf(resolvedPath),
          kind: normalizeServerArtifactKind(rec.kind, resolvedPath),
          source: isClip ? "pasted" : "output",
          size: prev?.size,
          width: prev?.width,
          height: prev?.height,
          previewBlob: prev?.previewBlob,
          createdAt: prev?.createdAt ?? Math.max(1, now - idx)
        });
      }
      const remainingLocalOutputs = [];
      for (const item of existing) {
        if (item.source === "pasted") continue;
        if (seenOutputIds.has(item.id)) continue;
        remainingLocalOutputs.push(item);
      }
      const merged = [...pastedItems, ...serverOutputItems, ...remainingLocalOutputs];
      while (merged.length > MAX_ARTIFACTS_PER_SESSION) {
        const evicted = merged.pop();
        if (evicted) {
          evicted.previewBlob = void 0;
        }
      }
      sessionArtifacts.set(sessionId, merged);
      if (host.getFocusedSessionId() === sessionId) {
        syncArtifactsCountBadge();
        if (isDrawerOpen() && getViewMode() === "browser" && browserTab === "artifacts") {
          renderArtifactsList();
        }
      }
    }
    async function syncServerArtifacts(targetSessionId) {
      const sessionId = targetSessionId ?? host.getFocusedSessionId();
      if (!sessionId || closedSessionIds.has(sessionId) || host.isRemoteMode()) return;
      const api = host.getApi();
      if (!api) return;
      artifactsAbort?.abort();
      const controller = new AbortController();
      artifactsAbort = controller;
      const seq = ++artifactsSeq;
      try {
        const targetHostId = hostIdForSession(sessionId);
        const remoteSid = remoteSessionIdFor(sessionId);
        const resp = await api(
          resolveApiPath(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteSid)}/artifacts`),
          void 0,
          controller.signal
        );
        if (seq !== artifactsSeq || closedSessionIds.has(sessionId)) return;
        const list = Array.isArray(resp?.artifacts) ? resp.artifacts : [];
        const serverCwd = typeof resp?.cwd === "string" && resp.cwd.trim() ? resp.cwd.trim() : null;
        mergeServerArtifacts(sessionId, list, serverCwd);
      } catch {
      } finally {
        if (artifactsAbort === controller) {
          artifactsAbort = null;
        }
      }
    }
    function onNativeSessionActivity(sessionId) {
      if (host.isRemoteMode() || !isDrawerOpen() || getViewMode() !== "browser" || browserTab !== "artifacts") {
        return;
      }
      const focusedId = host.getFocusedSessionId();
      if (!focusedId) return;
      if (sessionId && sessionId !== focusedId) return;
      if (nativeActivityRefreshTimer) return;
      nativeActivityRefreshTimer = window.setTimeout(() => {
        nativeActivityRefreshTimer = 0;
        if (!isDrawerOpen() || getViewMode() !== "browser" || browserTab !== "artifacts") return;
        const currentFocused = host.getFocusedSessionId();
        if (!currentFocused) return;
        void syncServerArtifacts(currentFocused);
      }, 500);
    }
    function getFocusedArtifacts() {
      const sid = host.getFocusedSessionId();
      if (!sid) return [];
      return sessionArtifacts.get(sid) ?? [];
    }
    function syncArtifactsCountBadge() {
      if (!artifactsCountEl) return;
      const count = getFocusedArtifacts().length;
      if (count > 0) {
        artifactsCountEl.textContent = count > 99 ? "99+" : String(count);
        artifactsCountEl.hidden = false;
      } else {
        artifactsCountEl.textContent = "";
        artifactsCountEl.hidden = true;
      }
    }
    function updateArtifactDimensions(sessionId, filePath, width, height) {
      if (!sessionId || width <= 0 || height <= 0) return;
      const list = sessionArtifacts.get(sessionId);
      if (!list || list.length === 0) return;
      const normalized = normalizePosixPath(filePath);
      let changed = false;
      for (const item of list) {
        if (item.path === filePath || item.id === normalized) {
          if (item.width !== width || item.height !== height) {
            item.width = width;
            item.height = height;
            changed = true;
          }
          break;
        }
      }
      if (changed && getViewMode() === "browser" && browserTab === "artifacts" && host.getFocusedSessionId() === sessionId) {
        renderArtifactsList();
      }
    }
    function upsertSessionArtifact(sessionId, entry) {
      if (!sessionId || !entry.path.trim()) return;
      const resolvedPath = resolveArtifactPath(entry.path, entry.baseCwd);
      if (!resolvedPath) return;
      const isClip = isClipboardImagePath(resolvedPath);
      const effectiveSource = isClip ? "pasted" : entry.source;
      const id = resolvedPath;
      const name = entry.name?.trim() || basenameOf(resolvedPath);
      const kind = kindForPath(resolvedPath);
      let list = sessionArtifacts.get(sessionId);
      if (!list) {
        list = [];
        sessionArtifacts.set(sessionId, list);
      }
      const existingIdx = list.findIndex(
        (item) => item.id === id || item.source === "pasted" && entry.source === "output" && item.name === name || isClip && isClipboardImagePath(item.path) && item.name === name
      );
      if (existingIdx >= 0) {
        const existing = list[existingIdx];
        if (existing.source === "pasted" && entry.source === "output") {
          return;
        }
        const merged = {
          ...existing,
          path: existing.source === "pasted" ? existing.path : resolvedPath,
          baseCwd: entry.baseCwd ?? existing.baseCwd,
          name: name || existing.name,
          kind,
          source: existing.source === "pasted" || effectiveSource === "pasted" ? "pasted" : "output",
          size: entry.size ?? existing.size,
          width: entry.width ?? existing.width,
          height: entry.height ?? existing.height,
          previewBlob: entry.previewBlob ?? existing.previewBlob,
          createdAt: Date.now()
        };
        list.splice(existingIdx, 1);
        list.unshift(merged);
      } else {
        list.unshift({
          id,
          path: resolvedPath,
          baseCwd: entry.baseCwd,
          name,
          kind,
          source: effectiveSource,
          size: entry.size,
          width: entry.width,
          height: entry.height,
          previewBlob: entry.previewBlob,
          createdAt: Date.now()
        });
        while (list.length > MAX_ARTIFACTS_PER_SESSION) {
          const evicted = list.pop();
          if (evicted) {
            evicted.previewBlob = void 0;
          }
        }
      }
      if (host.getFocusedSessionId() === sessionId) {
        syncArtifactsCountBadge();
        if (isDrawerOpen() && getViewMode() === "browser" && browserTab === "artifacts") {
          renderArtifactsList();
        }
      }
    }
    function syncBrowserModeUi() {
      if (browserViewEl) {
        browserViewEl.dataset.browserTab = browserTab;
      }
      if (artifactsTabBtn) {
        artifactsTabBtn.setAttribute("aria-pressed", String(browserTab === "artifacts"));
      }
      if (workspaceTabBtn) {
        workspaceTabBtn.setAttribute("aria-pressed", String(browserTab === "workspace"));
      }
      if (workspaceBarEl) {
        workspaceBarEl.hidden = browserTab !== "workspace";
      }
      if (listEl) {
        listEl.setAttribute("aria-label", browserTab === "artifacts" ? "会话产物列表" : "目录文件列表");
      }
      syncArtifactsCountBadge();
    }
    function setBrowserTab(next, opts) {
      browserTab = next;
      syncBrowserModeUi();
      if (next === "artifacts") {
        renderArtifactsList();
        if (isDrawerOpen()) {
          void syncServerArtifacts();
        }
      } else {
        abortArtifactsSync();
        const target = followSessionCwd ? host.getFocusedSessionCwd() || currentDir : currentDir || host.getFocusedSessionCwd() || "";
        if (opts?.forceLoadWorkspace || !dirEntries.length || !currentDir || followSessionCwd && target && target !== currentDir) {
          void loadDirectory(target);
        } else {
          renderWorkspaceList();
        }
      }
    }
    function renderArtifactsList() {
      if (!listEl) return;
      syncBrowserModeUi();
      listEl.replaceChildren();
      const focusedSessionId = host.getFocusedSessionId();
      const focusedCwd = host.getFocusedSessionCwd();
      const items = focusedSessionId ? sessionArtifacts.get(focusedSessionId) ?? [] : [];
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "term-preview-state term-preview-artifacts-empty";
        const iconWrap = document.createElement("div");
        iconWrap.className = "term-preview-artifacts-empty-icon";
        iconWrap.setAttribute("aria-hidden", "true");
        window.modelcatVisuals?.setIcon?.(iconWrap, "image");
        const hint = document.createElement("p");
        hint.textContent = "粘贴截图（⌘V）或终端输出文件后，会显示在这里";
        const browseBtn = document.createElement("button");
        browseBtn.type = "button";
        browseBtn.className = "quiet-button term-preview-switch-workspace-btn";
        browseBtn.textContent = "浏览工作目录";
        browseBtn.addEventListener("click", () => {
          setBrowserTab("workspace", { forceLoadWorkspace: !dirEntries.length });
        });
        empty.append(iconWrap, hint, browseBtn);
        listEl.append(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const item of items) {
        const row = document.createElement("div");
        row.className = "term-preview-artifact-row";
        row.setAttribute("role", "listitem");
        row.dataset.kind = item.kind;
        row.dataset.source = item.source;
        row.dataset.path = item.path;
        const mainBtn = document.createElement("button");
        mainBtn.type = "button";
        mainBtn.className = "term-preview-artifact-main";
        mainBtn.title = item.source === "pasted" ? item.name : shortenHomeForDisplay(item.path);
        const iconSpan = document.createElement("span");
        iconSpan.className = "term-preview-row-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(item.kind));
        const bodySpan = document.createElement("span");
        bodySpan.className = "term-preview-artifact-body";
        const topSpan = document.createElement("span");
        topSpan.className = "term-preview-artifact-top";
        const nameSpan = document.createElement("span");
        nameSpan.className = "term-preview-row-name";
        nameSpan.textContent = item.name;
        const sourceTag = document.createElement("span");
        sourceTag.className = "term-preview-source-tag";
        sourceTag.dataset.source = item.source;
        sourceTag.textContent = item.source === "pasted" ? "粘贴截图" : "终端输出";
        topSpan.append(nameSpan, sourceTag);
        const subSpan = document.createElement("span");
        subSpan.className = "term-preview-artifact-sub";
        if (item.source === "pasted") {
          if (item.width && item.height) {
            const dimSpan = document.createElement("span");
            dimSpan.textContent = `${item.width} × ${item.height}`;
            subSpan.append(dimSpan);
          }
          if (item.size && item.size > 0) {
            const sizeSpan = document.createElement("span");
            sizeSpan.textContent = formatFileSize(item.size);
            subSpan.append(sizeSpan);
          }
          if (subSpan.childElementCount === 0) {
            const fallbackSpan = document.createElement("span");
            fallbackSpan.textContent = "剪贴板图片";
            subSpan.append(fallbackSpan);
          }
        } else {
          const locText = formatArtifactLocation(item, focusedCwd);
          if (locText) {
            const locSpan = document.createElement("span");
            locSpan.className = "term-preview-artifact-sub-text";
            locSpan.textContent = locText;
            subSpan.append(locSpan);
          }
          if (item.size && item.size > 0) {
            const sizeSpan = document.createElement("span");
            sizeSpan.textContent = formatFileSize(item.size);
            subSpan.append(sizeSpan);
          }
        }
        bodySpan.append(topSpan, subSpan);
        mainBtn.append(iconSpan, bodySpan);
        mainBtn.addEventListener("click", () => {
          openArtifactDetail(item, focusedSessionId);
        });
        const quickInsertBtn = document.createElement("button");
        quickInsertBtn.type = "button";
        quickInsertBtn.className = "quiet-button term-preview-row-insert";
        quickInsertBtn.textContent = "插入路径";
        quickInsertBtn.title = "将路径插入当前终端";
        quickInsertBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          insertPathToFocusedTerminal(item.path);
        });
        row.append(mainBtn, quickInsertBtn);
        frag.append(row);
      }
      listEl.append(frag);
    }
    function renderWorkspaceList() {
      if (!listEl) return;
      syncBrowserModeUi();
      if (browserTab !== "workspace") return;
      if (dirEl) {
        dirEl.textContent = currentDir ? formatDirectoryPathTail(currentDir) : "—";
        dirEl.title = currentDir || "";
      }
      if (upBtn) {
        upBtn.disabled = !parentDir || browserLoading;
      }
      if (homeBtn) {
        const focusedCwd = host.getFocusedSessionCwd();
        homeBtn.disabled = !focusedCwd || browserLoading;
        homeBtn.dataset.active = String(followSessionCwd);
      }
      if (filterAllBtn) {
        filterAllBtn.setAttribute("aria-pressed", String(filterMode === "all"));
      }
      if (filterImagesBtn) {
        filterImagesBtn.setAttribute("aria-pressed", String(filterMode === "images"));
      }
      listEl.replaceChildren();
      if (browserLoading && dirEntries.length === 0) {
        const loading = document.createElement("div");
        loading.className = "term-preview-state";
        loading.textContent = "正在加载目录…";
        listEl.append(loading);
        return;
      }
      if (browserError) {
        const errBox = document.createElement("div");
        errBox.className = "term-preview-state term-preview-state-error";
        const msg = document.createElement("p");
        msg.textContent = browserError;
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "quiet-button term-preview-retry-btn";
        retry.textContent = "重试";
        retry.addEventListener("click", () => void loadDirectory(currentDir || host.getFocusedSessionCwd() || ""));
        errBox.append(msg, retry);
        listEl.append(errBox);
        return;
      }
      const query = (searchInput?.value || "").trim().toLowerCase();
      const filtered = dirEntries.filter((entry) => {
        if (filterMode === "images" && entry.kind !== "image" && entry.kind !== "dir") {
          return false;
        }
        if (query && !entry.name.toLowerCase().includes(query)) {
          return false;
        }
        return true;
      });
      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.className = "term-preview-state";
        empty.textContent = query ? "没有匹配的文件" : filterMode === "images" ? "当前目录暂无图片" : "当前目录为空";
        listEl.append(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const entry of filtered) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "term-preview-row";
        item.setAttribute("role", "listitem");
        item.dataset.kind = entry.kind;
        item.dataset.path = entry.path;
        item.title = entry.path;
        const iconSpan = document.createElement("span");
        iconSpan.className = "term-preview-row-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(entry.kind));
        const nameSpan = document.createElement("span");
        nameSpan.className = "term-preview-row-name";
        nameSpan.textContent = entry.name;
        const sizeSpan = document.createElement("span");
        sizeSpan.className = "term-preview-row-size";
        sizeSpan.textContent = entry.kind === "dir" ? "目录" : formatFileSize(entry.size);
        item.append(iconSpan, nameSpan, sizeSpan);
        item.addEventListener("click", () => {
          if (entry.kind === "dir") {
            followSessionCwd = false;
            void loadDirectory(entry.path);
          } else {
            openWorkspaceFileDetail(entry.path, currentDir);
          }
        });
        frag.append(item);
      }
      listEl.append(frag);
    }
    async function loadDirectory(targetDir) {
      const api = host.getApi();
      if (!api || host.isRemoteMode()) return;
      browserAbort?.abort();
      const controller = new AbortController();
      browserAbort = controller;
      const seq = ++browserSeq;
      browserLoading = true;
      browserError = "";
      if (browserTab === "workspace") renderWorkspaceList();
      const targetHostId = host.getFocusedSessionHostId?.() || "local";
      const qs = new URLSearchParams();
      if (targetDir.trim()) qs.set("dir", targetDir.trim());
      qs.set("limit", "250");
      try {
        const res = await api(
          resolveApiPath(targetHostId, `/api/terminal/files?${qs.toString()}`),
          void 0,
          controller.signal
        );
        if (seq !== browserSeq) return;
        currentDir = res.dir || targetDir;
        currentDirHostId = targetHostId;
        parentDir = res.parent ?? null;
        dirEntries = Array.isArray(res.entries) ? res.entries : [];
        browserLoading = false;
        browserError = "";
        if (browserTab === "workspace") renderWorkspaceList();
      } catch (err) {
        if (seq !== browserSeq || isAbortError(err)) return;
        browserLoading = false;
        browserError = errorMessageOf(err);
        if (browserTab === "workspace") renderWorkspaceList();
      }
    }
    function hasMatchingPastedArtifact(sessionId, candidatePath) {
      const list = sessionArtifacts.get(sessionId);
      if (!list || list.length === 0) return false;
      const base = basenameOf(candidatePath);
      if (!base) return false;
      const isBare = !candidatePath.includes("/");
      const isClip = isClipboardImagePath(candidatePath);
      return list.some(
        (item) => item.source === "pasted" && item.name === base && (isBare || isClip || item.path === candidatePath)
      );
    }
    function hasExistingArtifact(sessionId, candidatePath, cwd) {
      const list = sessionArtifacts.get(sessionId);
      if (!list || list.length === 0) return false;
      const resolved = resolveArtifactPath(candidatePath, cwd);
      return list.some((item) => item.id === resolved || item.path === resolved);
    }
    async function flushArtifactStatBatch(sessionId) {
      const batch = pendingArtifactBatches.get(sessionId);
      if (!batch) return;
      batch.timer = 0;
      const paths = Array.from(batch.paths).slice(0, ARTIFACT_STAT_MAX_BATCH);
      const cwd = batch.cwd;
      for (const p of paths) {
        batch.paths.delete(p);
      }
      if (batch.paths.size === 0) {
        pendingArtifactBatches.delete(sessionId);
      } else {
        batch.timer = window.setTimeout(() => {
          void flushArtifactStatBatch(sessionId);
        }, ARTIFACT_STAT_DEBOUNCE_MS);
      }
      if (paths.length === 0 || closedSessionIds.has(sessionId) || host.isRemoteMode()) return;
      const api = host.getApi();
      if (!api) return;
      try {
        const targetHostId = hostIdForSession(sessionId);
        const resp = await api(
          resolveApiPath(targetHostId, "/api/terminal/files-stat"),
          {
            paths,
            cwd
          }
        );
        if (closedSessionIds.has(sessionId)) return;
        const existing = Array.isArray(resp?.existing) ? resp.existing : [];
        for (const item of existing) {
          if (!item?.path) continue;
          if (hasMatchingPastedArtifact(sessionId, item.path)) continue;
          upsertSessionArtifact(sessionId, {
            path: item.path,
            baseCwd: cwd,
            name: item.name || basenameOf(item.path),
            source: "output",
            size: typeof item.size === "number" ? item.size : void 0
          });
        }
      } catch {
      }
    }
    function recordTerminalOutputLine(sessionId, strippedLine, cwd) {
      if (!sessionId || !strippedLine || host.isRemoteMode()) return;
      closedSessionIds.delete(sessionId);
      const found = detectTerminalFilePaths(strippedLine);
      if (!found.length) return;
      let batch = pendingArtifactBatches.get(sessionId);
      for (const match of found) {
        if (isNoisyOutputArtifactPath(match.path)) continue;
        if (hasMatchingPastedArtifact(sessionId, match.path)) continue;
        if (hasExistingArtifact(sessionId, match.path, cwd)) continue;
        if (!batch) {
          batch = { cwd, paths: /* @__PURE__ */ new Set(), timer: 0 };
          pendingArtifactBatches.set(sessionId, batch);
        }
        batch.cwd = cwd ?? batch.cwd;
        if (batch.paths.size < ARTIFACT_STAT_MAX_BATCH * 2) {
          batch.paths.add(match.path);
        }
      }
      if (batch && batch.paths.size > 0 && !batch.timer) {
        batch.timer = window.setTimeout(() => {
          void flushArtifactStatBatch(sessionId);
        }, ARTIFACT_STAT_DEBOUNCE_MS);
      }
    }
    artifactsTabBtn?.addEventListener("click", () => {
      setBrowserTab("artifacts");
    });
    workspaceTabBtn?.addEventListener("click", () => {
      setBrowserTab("workspace");
    });
    upBtn?.addEventListener("click", () => {
      if (!parentDir) return;
      followSessionCwd = false;
      void loadDirectory(parentDir);
    });
    homeBtn?.addEventListener("click", () => {
      const focusedCwd = host.getFocusedSessionCwd();
      if (!focusedCwd) return;
      followSessionCwd = true;
      void loadDirectory(focusedCwd);
    });
    refreshBtn?.addEventListener("click", () => {
      const target = currentDir || host.getFocusedSessionCwd() || "";
      void loadDirectory(target);
    });
    filterAllBtn?.addEventListener("click", () => {
      filterMode = "all";
      renderWorkspaceList();
    });
    filterImagesBtn?.addEventListener("click", () => {
      filterMode = "images";
      renderWorkspaceList();
    });
    searchInput?.addEventListener("input", () => {
      renderWorkspaceList();
    });
    syncBrowserModeUi();
    return {
      getCurrentDir: () => currentDir,
      syncBrowserModeUi,
      syncArtifactsCountBadge,
      setBrowserTab,
      renderArtifactsList,
      renderWorkspaceList,
      loadDirectory,
      abortBrowserLoad: () => {
        browserAbort?.abort();
        abortArtifactsSync();
      },
      upsertSessionArtifact,
      updateArtifactDimensions,
      recordTerminalOutputLine,
      syncServerArtifacts,
      onNativeSessionActivity,
      resetDirectoryForHostChange() {
        browserAbort?.abort();
        abortArtifactsSync();
        browserSeq += 1;
        followSessionCwd = true;
        currentDir = "";
        currentDirHostId = host.getFocusedSessionHostId?.() || "local";
        parentDir = null;
        dirEntries = [];
        browserLoading = false;
        browserError = "";
      },
      onFocusedSessionChanged(cwd, hostChanged = false) {
        abortArtifactsSync();
        syncArtifactsCountBadge();
        if (!isDrawerOpen() || getViewMode() !== "browser") return;
        if (browserTab === "artifacts") {
          renderArtifactsList();
          void syncServerArtifacts();
          return;
        }
        const focusedHostId = host.getFocusedSessionHostId?.() || "local";
        if (hostChanged || currentDirHostId !== focusedHostId) {
          void loadDirectory(cwd || "");
          return;
        }
        if (followSessionCwd && cwd && cwd !== currentDir) {
          void loadDirectory(cwd);
        }
      },
      onSessionClosed(sessionId) {
        closedSessionIds.add(sessionId);
        if (host.getFocusedSessionId() === sessionId) {
          abortArtifactsSync();
        }
        const batch = pendingArtifactBatches.get(sessionId);
        if (batch) {
          window.clearTimeout(batch.timer);
          pendingArtifactBatches.delete(sessionId);
        }
        const list = sessionArtifacts.get(sessionId);
        if (list) {
          for (const item of list) {
            item.previewBlob = void 0;
          }
          sessionArtifacts.delete(sessionId);
        }
        syncArtifactsCountBadge();
        if (isDrawerOpen() && getViewMode() === "browser" && browserTab === "artifacts") {
          renderArtifactsList();
        }
      },
      refreshForDrawerOpen(wasOpen, forceRefresh) {
        syncBrowserModeUi();
        if (browserTab === "artifacts") {
          renderArtifactsList();
          void syncServerArtifacts();
        } else {
          const target = followSessionCwd ? host.getFocusedSessionCwd() || currentDir : currentDir || host.getFocusedSessionCwd() || "";
          if (!wasOpen || forceRefresh || target !== currentDir || !dirEntries.length) {
            void loadDirectory(target);
          } else {
            renderWorkspaceList();
          }
        }
      },
      refreshOnHasSessions() {
        if (browserTab === "artifacts") {
          renderArtifactsList();
          void syncServerArtifacts();
        } else if (!dirEntries.length) {
          const target = followSessionCwd ? host.getFocusedSessionCwd() || currentDir : currentDir || host.getFocusedSessionCwd() || "";
          void loadDirectory(target);
        }
      }
    };
  }

  // terminal/preview/index.ts
  function createTerminalPreviewController(host) {
    const byId = (id) => document.getElementById(id);
    const resizerEl = byId("term-preview-resizer");
    const drawerEl = byId("term-preview-drawer");
    const browserViewEl = byId("term-preview-browser");
    const detailViewEl = byId("term-preview-detail");
    const artifactsTabBtn = byId("term-preview-tab-artifacts");
    const artifactsCountEl = byId("term-preview-artifacts-count");
    const workspaceTabBtn = byId("term-preview-tab-workspace");
    const previewHostBadgeEl = byId("term-preview-host-badge");
    const workspaceBarEl = byId("term-preview-workspace-bar");
    const upBtn = byId("term-preview-up");
    const homeBtn = byId("term-preview-home");
    const refreshBtn = byId("term-preview-refresh");
    const dirEl = byId("term-preview-dir");
    const closeBrowserBtn = byId("term-preview-close");
    const filterAllBtn = byId("term-preview-filter-all");
    const filterImagesBtn = byId("term-preview-filter-images");
    const searchInput = byId("term-preview-search");
    const listEl = byId("term-preview-list");
    const backBtn = byId("term-preview-back");
    const filenameEl = byId("term-preview-filename");
    const openExternalBtn = byId("term-preview-open-external");
    const downloadBtn = byId("term-preview-download");
    const copyBtn = byId("term-preview-copy");
    const closeDetailBtn = byId("term-preview-detail-close");
    const subbarEl = byId("term-preview-subbar");
    const metaEl = byId("term-preview-meta");
    const modeActionsEl = byId("term-preview-mode-actions");
    const downloadStatusEl = byId("term-preview-download-status");
    const contentEl = byId("term-preview-content");
    let drawerOpen = false;
    let viewMode = "browser";
    let lastFocusedHostId = host.getFocusedSessionHostId?.() || "local";
    let geometryRaf = 0;
    let geometryGen = 0;
    let pendingGeometryPinBottom = false;
    let pendingCloseReset = false;
    function syncPreviewHostBadge() {
      if (!previewHostBadgeEl) return;
      const hostId = host.getFocusedSessionHostId?.() || "local";
      const show = Boolean(host.isMultiHost?.()) || hostId !== "local";
      if (show) {
        const label = host.getCompactHostLabel?.(hostId) || host.getHostLabel?.(hostId) || (hostId === "local" ? "本机" : hostId);
        const badgeTitle = host.getHostBadgeTitle?.(hostId) || host.getHostLabel?.(hostId) || label;
        previewHostBadgeEl.hidden = false;
        previewHostBadgeEl.dataset.hostKind = hostId === "local" ? "local" : "ssh";
        previewHostBadgeEl.dataset.hostId = hostId;
        if (previewHostBadgeEl.textContent !== label) {
          previewHostBadgeEl.textContent = label;
        }
        if (previewHostBadgeEl.title !== badgeTitle) {
          previewHostBadgeEl.title = badgeTitle;
        }
      } else {
        previewHostBadgeEl.hidden = true;
        previewHostBadgeEl.title = "";
        delete previewHostBadgeEl.dataset.hostKind;
        delete previewHostBadgeEl.dataset.hostId;
      }
    }
    const lightbox = createImageLightboxController({
      getCurrentFilePath: () => pastePeek.getStandaloneLightboxPath() || detail.getCurrentFilePath(),
      isPageVisible: () => host.isPageVisible(),
      focusActiveTerminal: () => host.focusActiveTerminal()
    });
    const fullscreenEl = byId("term-file-fullscreen");
    const find = createPreviewFindController({
      getSearchRoot: () => contentEl,
      onOpenChange: (open) => {
        const btn = modeActionsEl?.querySelector('button[data-preview-action="find"]');
        if (btn) btn.setAttribute("aria-pressed", String(open));
      },
      onCloseFocus: () => {
        if (fullscreen.isOpen()) {
          byId("term-fs-close")?.focus({ preventScroll: true });
        } else if (contentEl && drawerOpen && viewMode === "detail") {
          contentEl.focus({ preventScroll: true });
        } else {
          refocusTerminalIfAppropriate();
        }
      }
    });
    if (contentEl) {
      contentEl.tabIndex = -1;
    }
    if (detailViewEl && downloadStatusEl && downloadStatusEl.parentNode === detailViewEl) {
      detailViewEl.insertBefore(find.barEl, downloadStatusEl);
    } else if (detailViewEl && contentEl && contentEl.parentNode === detailViewEl) {
      detailViewEl.insertBefore(find.barEl, contentEl);
    }
    const fullscreen = createPreviewFullscreenController({
      getModeActionsEl: () => modeActionsEl,
      getFindBarEl: () => find.barEl,
      getDownloadStatusEl: () => downloadStatusEl,
      getContentEl: () => contentEl,
      onOpenExternal: () => void detail.openCurrentFileExternal(),
      onDownload: () => void detail.downloadCurrentFile(),
      onCopyPath: () => void detail.copyCurrentPath(),
      onCloseFocus: () => {
        if (drawerOpen && viewMode === "detail" && contentEl) {
          contentEl.focus({ preventScroll: true });
        } else {
          refocusTerminalIfAppropriate();
        }
      }
    });
    function insertPathToFocusedTerminal(filePath) {
      if (!filePath) return;
      const escaped = shellEscapePath(filePath);
      if (host.insertInputToFocused(`${escaped} `)) {
        host.focusActiveTerminal();
        host.scrollFocusedToBottom();
        host.notify("已将路径插入终端");
      } else {
        host.notify("当前没有可输入的运行中终端会话", "error");
      }
    }
    function isFocusInsidePreviewInteractive() {
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !drawerEl || !drawerEl.contains(active)) {
        return false;
      }
      return active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT" || active.isContentEditable;
    }
    function refocusTerminalIfAppropriate() {
      if (!host.isPageVisible() || host.isQuickLaunchOpen()) return;
      if (isFocusInsidePreviewInteractive()) return;
      host.focusActiveTerminal();
    }
    function cancelPendingGeometrySync() {
      if (geometryRaf) {
        cancelAnimationFrame(geometryRaf);
        geometryRaf = 0;
      }
      geometryGen += 1;
      pendingGeometryPinBottom = false;
      delete host.workspaceBodyEl.dataset.previewAnimating;
    }
    const resizer = createPreviewResizerController({
      host,
      resizerEl,
      drawerEl,
      isDrawerOpen: () => drawerOpen,
      cancelPendingGeometrySync
    });
    const pastePeek = createPastePeekController({
      host,
      lightbox,
      lightboxDomEl: byId("term-image-lightbox"),
      updateArtifactDimensions: (sessionId, filePath, width, height) => artifacts.updateArtifactDimensions(sessionId, filePath, width, height),
      showLocalImagePreview: (saved, blob, opts) => detail.showLocalImagePreview(saved, blob, opts),
      refocusTerminalIfAppropriate
    });
    const artifacts = createPreviewArtifactsController({
      host,
      dom: {
        browserViewEl,
        artifactsTabBtn,
        artifactsCountEl,
        workspaceTabBtn,
        workspaceBarEl,
        upBtn,
        homeBtn,
        refreshBtn,
        dirEl,
        filterAllBtn,
        filterImagesBtn,
        searchInput,
        listEl
      },
      isDrawerOpen: () => drawerOpen,
      getViewMode: () => viewMode,
      insertPathToFocusedTerminal,
      openArtifactDetail: (item, focusedSessionId) => {
        detail.setDetailReturnTab("artifacts");
        if (item.source === "pasted" && item.previewBlob) {
          detail.showLocalImagePreview(
            {
              path: item.path,
              name: item.name,
              size: item.size ?? item.previewBlob.size,
              mime: item.previewBlob.type || "image/png"
            },
            item.previewBlob,
            { sessionId: focusedSessionId, pinBottom: false }
          );
        } else {
          void detail.loadFilePreview(item.path, item.baseCwd, {
            sessionId: focusedSessionId,
            returnTab: "artifacts",
            recordArtifact: false
          });
        }
      },
      openWorkspaceFileDetail: (filePath, currentDir) => {
        void detail.loadFilePreview(filePath, currentDir, {
          sessionId: host.getFocusedSessionId(),
          returnTab: "workspace",
          recordArtifact: false
        });
      }
    });
    function syncToggleButton() {
      if (!host.toggleBtn) return;
      const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
      host.toggleBtn.setAttribute("aria-pressed", String(visible));
      host.toggleBtn.dataset.active = String(visible);
      host.toggleBtn.disabled = host.isRemoteMode();
    }
    function syncDrawerVisibility(forceResize, opts) {
      const wasVisible = host.workspaceBodyEl.dataset.previewOpen === "true";
      const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
      const visibilityChanged = visible !== wasVisible;
      const pinBottom = Boolean(opts?.pinBottom);
      const nativeActive = Boolean(host.isNativeRendererActive?.());
      const shouldSyncNativeImmediately = nativeActive && visibilityChanged && !opts?.immediateCleanup;
      const shouldReflowOnNextFrame = !nativeActive && visibilityChanged && !opts?.immediateCleanup;
      const prevStageWidth = shouldSyncNativeImmediately ? host.stageEl.getBoundingClientRect().width : 0;
      if (shouldSyncNativeImmediately) {
        cancelPendingGeometrySync();
      } else if (shouldReflowOnNextFrame) {
        host.onDrawerGeometryStart(pinBottom);
        host.workspaceBodyEl.dataset.previewAnimating = "true";
      }
      if (visible) {
        pendingCloseReset = false;
        pastePeek.dismissPastePeek();
        resizer.applyDrawerWidth();
      } else if (pendingCloseReset) {
        pendingCloseReset = false;
        detail.resetDetailState();
      } else if (opts?.immediateCleanup) {
        detail.revokeActiveImageUrl();
      }
      if (drawerEl) {
        drawerEl.dataset.open = String(visible);
        if (visible) {
          drawerEl.removeAttribute("aria-hidden");
          drawerEl.removeAttribute("inert");
        } else {
          drawerEl.setAttribute("aria-hidden", "true");
          drawerEl.setAttribute("inert", "");
        }
      }
      if (resizerEl) {
        resizerEl.dataset.open = String(visible);
        resizerEl.tabIndex = visible ? 0 : -1;
        if (visible) {
          resizerEl.removeAttribute("aria-hidden");
        } else {
          resizerEl.setAttribute("aria-hidden", "true");
        }
      }
      host.workspaceBodyEl.dataset.previewOpen = String(visible);
      syncToggleButton();
      if (shouldSyncNativeImmediately) {
        const nextStageWidth = host.stageEl.getBoundingClientRect().width;
        host.onDrawerGeometryChange(true, pinBottom);
        return Math.abs(nextStageWidth - prevStageWidth) >= 1 && host.isPageVisible() && host.hasSessions() && !host.isRemoteMode();
      }
      if (shouldReflowOnNextFrame) {
        if (geometryRaf) {
          cancelAnimationFrame(geometryRaf);
          geometryRaf = 0;
        }
        const gen = ++geometryGen;
        pendingGeometryPinBottom = pendingGeometryPinBottom || pinBottom;
        geometryRaf = requestAnimationFrame(() => {
          if (gen !== geometryGen) return;
          geometryRaf = 0;
          const pin = pendingGeometryPinBottom;
          pendingGeometryPinBottom = false;
          delete host.workspaceBodyEl.dataset.previewAnimating;
          host.onDrawerGeometryChange(true, pin);
        });
      } else {
        if (opts?.immediateCleanup) {
          cancelPendingGeometrySync();
        }
        if (visibilityChanged && forceResize) {
          host.onDrawerGeometryChange(forceResize, pinBottom);
        } else if (pinBottom) {
          host.scrollFocusedToBottom();
        }
      }
      return false;
    }
    function setViewMode(next) {
      viewMode = next;
      if (browserViewEl) browserViewEl.hidden = next !== "browser";
      if (detailViewEl) detailViewEl.hidden = next !== "detail";
      if (next === "browser") {
        detail.revokeActiveImageUrl();
        detail.setContentMode(null);
      }
    }
    const detail = createPreviewDetailController({
      host,
      dom: {
        backBtn,
        filenameEl,
        openExternalBtn,
        downloadBtn,
        copyBtn,
        subbarEl,
        metaEl,
        modeActionsEl,
        downloadStatusEl,
        contentEl
      },
      lightbox,
      find,
      fullscreen,
      getDrawerOpen: () => drawerOpen,
      openDrawerForDetail: (pinBottom = false) => {
        pastePeek.dismissPastePeek();
        drawerOpen = true;
        syncDrawerVisibility(true, { pinBottom });
      },
      setViewMode,
      getCurrentDir: () => artifacts.getCurrentDir(),
      setBrowserTab: (next) => artifacts.setBrowserTab(next),
      upsertSessionArtifact: (sessionId, entry) => artifacts.upsertSessionArtifact(sessionId, entry),
      updateArtifactDimensions: (sessionId, filePath, width, height) => artifacts.updateArtifactDimensions(sessionId, filePath, width, height),
      insertPathToFocusedTerminal,
      refocusTerminalIfAppropriate,
      showPastePeek: (saved, blob, sessionId) => pastePeek.showPastePeek(saved, blob, sessionId)
    });
    function openDrawer(opts) {
      if (host.isRemoteMode() || !host.hasSessions()) return;
      pastePeek.dismissPastePeek();
      syncPreviewHostBadge();
      const wasOpen = drawerOpen;
      drawerOpen = true;
      if (!wasOpen) {
        syncDrawerVisibility(true);
      }
      if (viewMode === "browser") {
        artifacts.refreshForDrawerOpen(wasOpen, opts?.forceRefresh);
      }
    }
    function closeDrawer(restoreFocus = false) {
      pastePeek.dismissPastePeek();
      resizer.cancelActiveResize();
      fullscreen.close(false);
      find.reset();
      lightbox.close(false);
      pastePeek.revokeStandaloneLightboxUrl();
      if (!drawerOpen) return;
      drawerOpen = false;
      artifacts.abortBrowserLoad();
      detail.abortDetailLoad();
      pendingCloseReset = true;
      const flushedNativeSync = syncDrawerVisibility(true);
      if (restoreFocus && !flushedNativeSync) {
        host.focusActiveTerminal();
      }
    }
    function toggleDrawer() {
      if (drawerOpen) {
        closeDrawer(true);
      } else {
        setViewMode("browser");
        openDrawer({ forceRefresh: true });
      }
    }
    host.toggleBtn?.addEventListener("click", () => toggleDrawer());
    closeBrowserBtn?.addEventListener("click", () => closeDrawer(true));
    closeDetailBtn?.addEventListener("click", () => closeDrawer(true));
    backBtn?.addEventListener("click", () => detail.returnToBrowser());
    openExternalBtn?.addEventListener("click", () => void detail.openCurrentFileExternal());
    downloadBtn?.addEventListener("click", () => void detail.downloadCurrentFile());
    copyBtn?.addEventListener("click", () => void detail.copyCurrentPath());
    document.addEventListener("keydown", (ev) => {
      if (!host.isPageVisible() || ev.isComposing || ev.keyCode === 229) return;
      const isFindShortcut = (ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && (ev.code === "KeyF" || ev.key.toLowerCase() === "f");
      if (!isFindShortcut) return;
      const fsOpen = fullscreen.isOpen();
      const active = document.activeElement;
      const targetEl = ev.target instanceof Element ? ev.target : null;
      const focusInPreview = Boolean(
        active instanceof Node && (drawerEl?.contains(active) || fullscreenEl?.contains(active)) || targetEl && (drawerEl?.contains(targetEl) || fullscreenEl?.contains(targetEl))
      );
      if (!fsOpen && !(drawerOpen && viewMode === "detail" && focusInPreview)) {
        return;
      }
      if (find.isSupported()) {
        ev.preventDefault();
        ev.stopPropagation();
        find.open();
      } else if (fsOpen) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);
    window.addEventListener("resize", () => {
      if (drawerOpen) {
        resizer.applyDrawerWidth();
      }
      lightbox.onWindowResize();
    });
    host.root.addEventListener("paste", (ev) => {
      if (!host.isPageVisible() || host.isRemoteMode() || host.isQuickLaunchOpen() || !host.hasSessions()) {
        return;
      }
      const target = ev.target;
      if (target instanceof HTMLElement) {
        if ((target.tagName === "INPUT" || target.tagName === "TEXTAREA") && !target.classList.contains("xterm-helper-textarea") && !target.closest(".xterm")) {
          return;
        }
      }
      const imageFile = extractClipboardImageFile(ev.clipboardData);
      if (!imageFile) {
        if (target instanceof HTMLTextAreaElement && target.classList.contains("xterm-helper-textarea")) {
          window.setTimeout(() => {
            if (target.isConnected) {
              target.value = "";
            }
          }, 0);
        }
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      void detail.handleClipboardImageFile(imageFile);
    }, true);
    let fileDragDepth = 0;
    function hasExternalFileTransfer(ev) {
      if (host.isSlotDragging()) return false;
      const dt = ev.dataTransfer;
      if (!dt) return false;
      const types = Array.from(dt.types || []);
      if (types.includes("application/x-modelcat-term-slot")) return false;
      return types.includes("Files");
    }
    function clearStageDropHighlight() {
      fileDragDepth = 0;
      delete host.stageEl.dataset.imageDrop;
    }
    host.stageEl.addEventListener("dragenter", (ev) => {
      if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
      ev.preventDefault();
      fileDragDepth += 1;
      host.stageEl.dataset.imageDrop = "true";
    });
    host.stageEl.addEventListener("dragover", (ev) => {
      if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      host.stageEl.dataset.imageDrop = "true";
    });
    host.stageEl.addEventListener("dragleave", (ev) => {
      if (!hasExternalFileTransfer(ev)) return;
      fileDragDepth = Math.max(0, fileDragDepth - 1);
      if (fileDragDepth === 0) {
        delete host.stageEl.dataset.imageDrop;
      }
    });
    host.stageEl.addEventListener("drop", (ev) => {
      if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
      clearStageDropHighlight();
      const files = ev.dataTransfer?.files;
      if (!files || files.length === 0) return;
      let imageFile = null;
      for (let i = 0; i < files.length; i++) {
        const candidate = files[i];
        if (candidate && isImageFileCandidate(candidate)) {
          imageFile = candidate;
          break;
        }
      }
      if (!imageFile) return;
      ev.preventDefault();
      ev.stopPropagation();
      host.focusSlotElement(ev.target);
      void detail.handleClipboardImageFile(imageFile);
    });
    return {
      isOpen: () => drawerOpen && host.hasSessions() && !host.isRemoteMode(),
      isLightboxOpen: () => lightbox.isOpen(),
      closeLightbox: (restoreFocus) => {
        const closed = lightbox.close(restoreFocus);
        pastePeek.revokeStandaloneLightboxUrl();
        return closed;
      },
      zoomLightbox: (mode) => lightbox.zoom(mode),
      isFullscreenOpen: () => fullscreen.isOpen(),
      closeFullscreen: (restoreFocus) => fullscreen.close(restoreFocus),
      isFindOpen: () => find.isOpen(),
      closeFind: (restoreFocus) => find.close(restoreFocus),
      openFind: () => find.open(),
      open: openDrawer,
      close: closeDrawer,
      toggle: toggleDrawer,
      openFilePath: (rawPath, baseCwd, opts) => detail.loadFilePreview(rawPath, baseCwd, opts),
      onFocusedSessionChanged(sessionId, cwd) {
        const peekSid = pastePeek.getPeekSessionId();
        if (peekSid && sessionId !== peekSid) {
          pastePeek.dismissPastePeek();
        }
        const nextHostId = host.getSessionHostId?.(sessionId) ?? host.getFocusedSessionHostId?.() ?? "local";
        const hostChanged = nextHostId !== lastFocusedHostId;
        lastFocusedHostId = nextHostId;
        syncPreviewHostBadge();
        if (hostChanged) {
          fullscreen.close(false);
          find.reset();
          lightbox.close(false);
          pastePeek.revokeStandaloneLightboxUrl();
          artifacts.resetDirectoryForHostChange();
          if (viewMode === "detail") {
            detail.resetDetailState(nextHostId);
          }
        }
        artifacts.onFocusedSessionChanged(cwd, hostChanged);
      },
      onHostsUpdated() {
        syncPreviewHostBadge();
      },
      onSessionClosed(sessionId) {
        if (pastePeek.getPeekSessionId() === sessionId) {
          pastePeek.dismissPastePeek();
        }
        if (pastePeek.getStandaloneLightboxSessionId() === sessionId) {
          lightbox.close(false);
          pastePeek.revokeStandaloneLightboxUrl();
        }
        const viewingClosedSession = detail.getCurrentDetailSessionId() === sessionId && viewMode === "detail";
        detail.revokeSessionObjectUrls(sessionId);
        if (viewingClosedSession) {
          detail.resetDetailState();
        }
        artifacts.onSessionClosed(sessionId);
      },
      recordTerminalOutputLine: (sessionId, strippedLine, cwd) => artifacts.recordTerminalOutputLine(sessionId, strippedLine, cwd),
      onNativeSessionActivity: (sessionId) => artifacts.onNativeSessionActivity(sessionId),
      syncRemoteMode(isRemote) {
        if (isRemote) {
          pastePeek.dismissPastePeek();
          fullscreen.close(false);
          find.reset();
          lightbox.close(false);
          pastePeek.revokeStandaloneLightboxUrl();
        }
        if (isRemote && drawerOpen) {
          drawerOpen = false;
          artifacts.abortBrowserLoad();
          detail.resetDetailState();
        }
        syncDrawerVisibility(false, { immediateCleanup: true });
      },
      syncHasSessions(hasSessions) {
        if (!hasSessions) {
          pastePeek.dismissPastePeek();
          fullscreen.close(false);
          find.reset();
          lightbox.close(false);
          pastePeek.revokeStandaloneLightboxUrl();
          artifacts.abortBrowserLoad();
          detail.resetDetailState();
        }
        syncDrawerVisibility(false, { immediateCleanup: !hasSessions });
        if (hasSessions && drawerOpen && !host.isRemoteMode() && viewMode === "browser") {
          artifacts.refreshOnHasSessions();
        }
      },
      onWorkspaceHide() {
        cancelPendingGeometrySync();
        pastePeek.dismissPastePeek();
        resizer.cancelActiveResize();
        fullscreen.close(false);
        find.reset();
        lightbox.close(false);
        pastePeek.revokeStandaloneLightboxUrl();
        clearStageDropHighlight();
        artifacts.abortBrowserLoad();
        detail.abortDetailLoad();
      },
      handleClipboardImageFile: (file, opts) => detail.handleClipboardImageFile(file, opts),
      handleNativePastePeekAction: (action, sessionId, peekId) => pastePeek.handleNativePastePeekAction(action, sessionId, peekId)
    };
  }

  // terminal/splitters.ts
  function applyGridTrackTemplates(ctx) {
    const { dom, state, actions } = ctx;
    const def = actions.currentPresetDef();
    if (def.cols * def.rows <= 1) {
      dom.stageEl.style.gridTemplateColumns = "minmax(0, 1fr)";
      dom.stageEl.style.gridTemplateRows = "minmax(0, 1fr)";
      return;
    }
    if (state.zoomedSlotIndex !== null) {
      dom.stageEl.style.gridTemplateColumns = "minmax(0, 1fr)";
      dom.stageEl.style.gridTemplateRows = "minmax(0, 1fr)";
      return;
    }
    const colTracks = [];
    for (let c = 0; c < def.cols; c++) {
      if (actions.isColumnCollapsed(c)) {
        colTracks.push("34px");
      } else {
        const w = state.colWeights[c] ?? 1 / def.cols;
        colTracks.push(`minmax(0, ${(w * 100).toFixed(4)}fr)`);
      }
      if (c < def.cols - 1) colTracks.push("1px");
    }
    const rowTracks = [];
    for (let r = 0; r < def.rows; r++) {
      if (actions.isRowCollapsed(r)) {
        rowTracks.push("32px");
      } else {
        const h = state.rowWeights[r] ?? 1 / def.rows;
        rowTracks.push(`minmax(0, ${(h * 100).toFixed(4)}fr)`);
      }
      if (r < def.rows - 1) rowTracks.push("1px");
    }
    dom.stageEl.style.gridTemplateColumns = colTracks.join(" ");
    dom.stageEl.style.gridTemplateRows = rowTracks.join(" ");
  }
  function resetWeightsToEqual(ctx) {
    const { state, actions } = ctx;
    actions.captureDisplayedBottomState(false);
    const def = actions.currentPresetDef();
    state.colWeights = equalWeights(def.cols);
    state.rowWeights = equalWeights(def.rows);
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    applyGridTrackTemplates(ctx);
    actions.renderLayoutMenuState();
    if (state.isPageVisible) {
      requestAnimationFrame(() => actions.applyPostGeometryPinAndFit(true, false));
    }
  }
  var activeSplitterDragCanceller = null;
  function cancelActiveSplitterDrag() {
    activeSplitterDragCanceller?.();
  }
  function attachSplitterEvents(ctx, splitter) {
    const { dom, state, actions } = ctx;
    splitter.el.addEventListener("dblclick", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      cancelActiveSplitterDrag();
      resetWeightsToEqual(ctx);
    });
    splitter.el.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || state.zoomedSlotIndex !== null) return;
      if ((splitter.kind === "col" || splitter.kind === "corner") && (actions.isColumnCollapsed(splitter.colIndex) || actions.isColumnCollapsed(splitter.colIndex + 1))) {
        return;
      }
      if ((splitter.kind === "row" || splitter.kind === "corner") && (actions.isRowCollapsed(splitter.rowIndex) || actions.isRowCollapsed(splitter.rowIndex + 1))) {
        return;
      }
      ev.preventDefault();
      ev.stopPropagation();
      cancelActiveSplitterDrag();
      const def = actions.currentPresetDef();
      const stageRect = dom.stageEl.getBoundingClientRect();
      const availW = Math.max(1, stageRect.width - Math.max(0, def.cols - 1));
      const availH = Math.max(1, stageRect.height - Math.max(0, def.rows - 1));
      const startX = ev.clientX;
      const startY = ev.clientY;
      const startCols = [...state.colWeights];
      const startRows = [...state.rowWeights];
      const pointerId = ev.pointerId;
      try {
        splitter.el.setPointerCapture(pointerId);
      } catch {
      }
      actions.captureDisplayedBottomState(false);
      dom.stageEl.dataset.resizing = "true";
      splitter.el.dataset.dragging = "true";
      document.documentElement.dataset.termResizing = splitter.kind;
      actions.scheduleNativeLayoutSync({ immediate: true });
      let dragFinished = false;
      const onPointerMove = (moveEv) => {
        if (dragFinished) return;
        if ((moveEv.buttons & 1) === 0) {
          finishSplitterDrag();
          return;
        }
        let changed = false;
        if (splitter.kind === "col" || splitter.kind === "corner") {
          const idx = splitter.colIndex;
          if (idx >= 0 && idx + 1 < startCols.length) {
            const pairSum = startCols[idx] + startCols[idx + 1];
            const minPxFrac = MIN_PANE_WIDTH_PX / availW;
            const minAllowed = Math.min(pairSum * 0.45, Math.max(MIN_COL_WEIGHT, minPxFrac));
            const deltaFrac = (moveEv.clientX - startX) / availW;
            const nextA = clampNumber(startCols[idx] + deltaFrac, minAllowed, pairSum - minAllowed);
            const nextB = pairSum - nextA;
            state.colWeights[idx] = nextA;
            state.colWeights[idx + 1] = nextB;
            changed = true;
          }
        }
        if (splitter.kind === "row" || splitter.kind === "corner") {
          const idx = splitter.rowIndex;
          if (idx >= 0 && idx + 1 < startRows.length) {
            const pairSum = startRows[idx] + startRows[idx + 1];
            const minPxFrac = MIN_PANE_HEIGHT_PX / availH;
            const minAllowed = Math.min(pairSum * 0.45, Math.max(MIN_ROW_WEIGHT, minPxFrac));
            const deltaFrac = (moveEv.clientY - startY) / availH;
            const nextA = clampNumber(startRows[idx] + deltaFrac, minAllowed, pairSum - minAllowed);
            const nextB = pairSum - nextA;
            state.rowWeights[idx] = nextA;
            state.rowWeights[idx + 1] = nextB;
            changed = true;
          }
        }
        if (changed) {
          applyGridTrackTemplates(ctx);
          actions.scheduleNativeLayoutSync();
          if (!actions.isNativeRendererActive()) {
            for (const sid of actions.displayedSessionIds()) {
              const tab = state.tabs.get(sid);
              if (tab && !tab.disposed && tab.wasAtBottomBeforeGeometry) {
                actions.pinTabToBottom(tab);
              }
            }
          }
        }
      };
      const finishSplitterDrag = () => {
        if (dragFinished) return;
        dragFinished = true;
        if (activeSplitterDragCanceller === finishSplitterDrag) {
          activeSplitterDragCanceller = null;
        }
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishSplitterDrag);
        window.removeEventListener("pointercancel", finishSplitterDrag);
        window.removeEventListener("blur", finishSplitterDrag);
        splitter.el.removeEventListener("lostpointercapture", finishSplitterDrag);
        try {
          if (splitter.el.hasPointerCapture?.(pointerId)) {
            splitter.el.releasePointerCapture(pointerId);
          }
        } catch {
        }
        delete dom.stageEl.dataset.resizing;
        delete splitter.el.dataset.dragging;
        delete document.documentElement.dataset.termResizing;
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.renderLayoutMenuState();
        actions.applyPostGeometryPinAndFit(true, false);
        actions.scheduleNativeLayoutSync({ immediate: true });
      };
      activeSplitterDragCanceller = finishSplitterDrag;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishSplitterDrag);
      window.addEventListener("pointercancel", finishSplitterDrag);
      window.addEventListener("blur", finishSplitterDrag);
      splitter.el.addEventListener("lostpointercapture", finishSplitterDrag);
    });
  }
  function rebuildGridSplitters(ctx, cols, rows) {
    cancelActiveSplitterDrag();
    const { dom, state } = ctx;
    for (const oldSplitter of state.splitterNodes) {
      oldSplitter.el.remove();
    }
    state.splitterNodes = [];
    state.builtGridCols = cols;
    state.builtGridRows = rows;
    if (cols * rows <= 1) return;
    const splitterFrag = document.createDocumentFragment();
    for (let c = 0; c < cols - 1; c++) {
      const el = document.createElement("div");
      el.className = "term-splitter term-splitter-col";
      el.setAttribute("role", "separator");
      el.setAttribute("aria-orientation", "vertical");
      el.setAttribute("aria-label", "拖动调整左右窗格宽度，双击重置比例");
      el.title = "拖动调整宽度，双击重置比例";
      el.dataset.splitterKind = "col";
      el.dataset.splitterIndex = String(c);
      el.style.gridColumn = String(c * 2 + 2);
      el.style.gridRow = `1 / ${rows * 2}`;
      const sNode = { kind: "col", colIndex: c, rowIndex: -1, el };
      attachSplitterEvents(ctx, sNode);
      state.splitterNodes.push(sNode);
      splitterFrag.append(el);
    }
    for (let r = 0; r < rows - 1; r++) {
      const el = document.createElement("div");
      el.className = "term-splitter term-splitter-row";
      el.setAttribute("role", "separator");
      el.setAttribute("aria-orientation", "horizontal");
      el.setAttribute("aria-label", "拖动调整上下窗格高度，双击重置比例");
      el.title = "拖动调整高度，双击重置比例";
      el.dataset.splitterKind = "row";
      el.dataset.splitterIndex = String(r);
      el.style.gridColumn = `1 / ${cols * 2}`;
      el.style.gridRow = String(r * 2 + 2);
      const sNode = { kind: "row", colIndex: -1, rowIndex: r, el };
      attachSplitterEvents(ctx, sNode);
      state.splitterNodes.push(sNode);
      splitterFrag.append(el);
    }
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const el = document.createElement("div");
        el.className = "term-splitter term-splitter-corner";
        el.setAttribute("role", "separator");
        el.setAttribute("aria-label", "拖动同时调整行列比例，双击重置比例");
        el.title = "拖动调整行列比例，双击重置比例";
        el.dataset.splitterKind = "corner";
        el.dataset.splitterCol = String(c);
        el.dataset.splitterRow = String(r);
        el.style.gridColumn = String(c * 2 + 2);
        el.style.gridRow = String(r * 2 + 2);
        const sNode = { kind: "corner", colIndex: c, rowIndex: r, el };
        attachSplitterEvents(ctx, sNode);
        state.splitterNodes.push(sNode);
        splitterFrag.append(el);
      }
    }
    dom.stageEl.append(splitterFrag);
  }

  // terminal/ime.ts
  var POST_CE_ECHO_WINDOW_MS = 40;
  var POST_CE_CONFIRM_VETO_MS = 25;
  var POST_CE_TRIM_MS = 20;
  var POST_CE_DEAD_KEY_GRACE_MS = 40;
  var PRE_KEYDOWN_COMP_WINDOW_MS = 20;
  var DIRECT_KEYDOWN_DEDUP_MS = 25;
  var ASYNC_PROGRAMMATIC_CE_SUPPRESS_MS = 60;
  var XTERM_KEY_DEDUP_MS = 20;
  var XTERM_KEY_RECORD_MS = 25;
  var DEAD_KEY_CHECK_MS = 45;
  var RECOVERY_COOLDOWN_MS = 1500;
  var STAGE2_ESCALATION_COOLDOWN_MS = 350;
  var STAGE2_ESCALATION_WINDOW_MS = 6e3;
  var TRACE_UPLOAD_DEBOUNCE_MS = 500;
  var MAX_TRACE_ENTRIES = 200;
  var PRINTABLE_CODE_RE = /^(?:Key[A-Z]|Digit[0-9]|Space|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Backquote|Comma|Period|Slash|IntlBackslash)$/;
  var BARE_MOD_KEYS = /* @__PURE__ */ new Set(["Shift", "Control", "Alt", "Meta"]);
  var BARE_MOD_CODES = /* @__PURE__ */ new Set([16, 17, 18, 91, 93]);
  var STRUCTURAL_KEY_CODES = /* @__PURE__ */ new Set([0, 13, 16, 20, 32, 229]);
  var traceRing = [];
  var traceInstalled = false;
  var registeredFlushHandler = null;
  function dumpImeTrace() {
    return traceRing.slice();
  }
  function registerImeTraceFlushHandler(handler) {
    registeredFlushHandler = handler;
    ensureTraceGlobal();
  }
  function sanitizeKeyCode(kc) {
    const code = typeof kc === "number" && Number.isFinite(kc) ? Math.trunc(kc) : 0;
    return STRUCTURAL_KEY_CODES.has(code) ? code : 1;
  }
  function ensureTraceGlobal() {
    if (traceInstalled || typeof window === "undefined") return;
    traceInstalled = true;
    window.__modelcatImeTrace = {
      dump: () => traceRing.slice(),
      clear: () => {
        traceRing.length = 0;
      },
      flush: (reason) => registeredFlushHandler?.(reason || "manual")
    };
  }
  function getCore(term) {
    return term._core ?? null;
  }
  function getCompositionHelper(term) {
    return getCore(term)?._compositionHelper ?? null;
  }
  function isBareModifierEvent(ev) {
    return BARE_MOD_KEYS.has(ev.key) || BARE_MOD_CODES.has(ev.keyCode);
  }
  function isShiftKeyEvent(ev) {
    return ev.key === "Shift" || ev.keyCode === 16 || ev.code === "ShiftLeft" || ev.code === "ShiftRight";
  }
  function isCapsLockEvent(ev) {
    return ev.keyCode === 20 || ev.key === "CapsLock" || ev.code === "CapsLock";
  }
  function isMetaKeyEvent(ev) {
    return ev.key === "Meta" || ev.keyCode === 91 || ev.keyCode === 93;
  }
  function isUnmodifiedSpace(ev) {
    return (ev.key === " " || ev.code === "Space" || ev.keyCode === 32) && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey;
  }
  function isUnmodifiedEnter(ev) {
    return (ev.key === "Enter" || ev.code === "Enter" || ev.code === "NumpadEnter" || ev.keyCode === 13) && !ev.ctrlKey && !ev.altKey && !ev.metaKey && !ev.shiftKey;
  }
  function isPrintableKeyEvent(ev) {
    if (ev.metaKey || ev.ctrlKey || ev.altKey || isBareModifierEvent(ev) || isCapsLockEvent(ev)) return false;
    if (ev.key === "Dead") return false;
    if (ev.key && ev.key.length === 1 && ev.key !== "Process" && ev.key !== "Unidentified") return true;
    return Boolean(ev.code && PRINTABLE_CODE_RE.test(ev.code));
  }
  function classifyKeyKind(ev) {
    if (isUnmodifiedSpace(ev)) return "space";
    if (isUnmodifiedEnter(ev)) return "enter";
    if (isCapsLockEvent(ev)) return "caps";
    if (isBareModifierEvent(ev)) return "mod";
    if (ev.keyCode === 229) return "ime229";
    if (isPrintableKeyEvent(ev)) return "print";
    return ev.ctrlKey || ev.metaKey || ev.altKey ? "shortcut" : "other";
  }
  function attachTerminalImeController(opts) {
    const {
      term,
      paneInnerEl,
      isDisposed,
      sendInput,
      requestGuestFrameFocus,
      requestNativeImeReset,
      uploadImeTrace
    } = opts;
    const ta = term.textarea ?? paneInnerEl.querySelector("textarea.xterm-helper-textarea");
    const abortController = new AbortController();
    const { signal } = abortController;
    ensureTraceGlobal();
    let emittedSeq = 0;
    let compSeq = 0;
    let isTextareaComposing = false;
    let compositionJustEndedInTask = false;
    let suppressNextConfirmKeyAfterCe = false;
    let lastCommittedText = "";
    let taValueBeforeComposition = "";
    let lastPreeditText = "";
    let lastCompositionEventAt = -Infinity;
    let lastCompositionEndAt = -Infinity;
    let lastCompProgressAt = -Infinity;
    let lastCompProgressConsumedByKeydown = true;
    let lastShiftKeyAt = -Infinity;
    let lastPostCeVetoKeydownAt = -Infinity;
    let lastDirectKeydownEmitAt = -Infinity;
    let lastDirectKeydownEmitText = "";
    let lastKeydownAt = -Infinity;
    let lastKeydownKeyCode = 0;
    let lastDirectEmitAt = -Infinity;
    let lastXtermKeyEmission = null;
    let deadKeydownStreak = 0;
    let lastRecoveryAt = -RECOVERY_COOLDOWN_MS;
    let lastRecoveryStage = 0;
    let recoveryAttempts = 0;
    let suppressingProgrammaticCompEnd = false;
    let sawProgrammaticCompEnd = false;
    let suppressProgrammaticCompEndUntil = -Infinity;
    let ceTaskResetTimer = 0;
    let confirmKeyTimer = 0;
    let postCeTrimTimer = 0;
    let asyncRefocusTimer = 0;
    let traceUploadTimer = 0;
    let pendingUploadReason = "auto";
    const pendingTimers = /* @__PURE__ */ new Set();
    const hasXtermCompositionHelper = () => getCompositionHelper(term) !== null;
    const isXtermComposing = () => {
      const helper = getCompositionHelper(term);
      return Boolean(helper?._isComposing || helper?.isComposing);
    };
    const isXtermSendingComposition = () => Boolean(getCompositionHelper(term)?._isSendingComposition);
    function hasVisiblePreedit() {
      const helperView = getCompositionHelper(term)?._compositionView;
      const view = helperView?.classList.contains("active") ? helperView : paneInnerEl.querySelector(".composition-view.active");
      return Boolean(view && (view.textContent ?? "").trim().length > 0);
    }
    function isOrphanedNativeComposition() {
      return hasXtermCompositionHelper() && isTextareaComposing && !isXtermComposing() && !isXtermSendingComposition() && !hasVisiblePreedit();
    }
    function isEmptyZombieComposition(now) {
      return (isTextareaComposing || isXtermComposing()) && !isXtermSendingComposition() && !hasVisiblePreedit() && lastPreeditText.trim().length === 0 && now - lastCompositionEventAt > 300;
    }
    function getSnapshot() {
      return {
        hasFocus: document.hasFocus(),
        activeIsTa: Boolean(ta && document.activeElement === ta),
        taLen: ta ? ta.value.length : 0,
        isTextareaComposing,
        isXtermComposing: isXtermComposing(),
        isXtermSending: isXtermSendingComposition(),
        hasVisiblePreedit: hasVisiblePreedit(),
        deadStreak: deadKeydownStreak,
        recoveryAttempts,
        lastRecoveryStage
      };
    }
    function flushTrace(reason = "manual") {
      if (!uploadImeTrace) return;
      window.clearTimeout(traceUploadTimer);
      traceUploadTimer = 0;
      uploadImeTrace({
        reason,
        snapshot: getSnapshot(),
        entries: traceRing.slice()
      });
    }
    function scheduleTraceUpload(reason) {
      if (!uploadImeTrace || isDisposed()) return;
      pendingUploadReason = reason;
      window.clearTimeout(traceUploadTimer);
      traceUploadTimer = window.setTimeout(() => {
        traceUploadTimer = 0;
        if (isDisposed()) return;
        uploadImeTrace({
          reason: pendingUploadReason,
          snapshot: getSnapshot(),
          entries: traceRing.slice()
        });
      }, TRACE_UPLOAD_DEBOUNCE_MS);
    }
    function trace(action, evName, info) {
      const core = getCore(term);
      const flags = (info?.evComposing ? 1 : 0) | (isTextareaComposing ? 2 : 0) | (isXtermComposing() ? 4 : 0) | (isXtermSendingComposition() ? 8 : 0) | (compositionJustEndedInTask ? 16 : 0) | (suppressNextConfirmKeyAfterCe ? 32 : 0) | (core?._keyDownSeen ? 64 : 0) | (core?._keyPressHandled ? 128 : 0);
      traceRing.push({
        t: Math.round(performance.now()),
        ev: evName,
        kc: sanitizeKeyCode(info?.kc),
        kind: info?.kind ?? "",
        it: info?.it ?? "",
        len: info?.len ?? 0,
        taLen: ta ? ta.value.length : 0,
        flags,
        action
      });
      if (traceRing.length > MAX_TRACE_ENTRIES) traceRing.splice(0, traceRing.length - MAX_TRACE_ENTRIES);
    }
    function emitToPty(chunk) {
      emittedSeq += 1;
      deadKeydownStreak = 0;
      lastRecoveryStage = 0;
      sendInput(chunk);
    }
    function clearConfirmKeySuppression() {
      suppressNextConfirmKeyAfterCe = false;
      window.clearTimeout(confirmKeyTimer);
      confirmKeyTimer = 0;
    }
    function clearTextareaAndHelperPosition() {
      if (ta && ta.isConnected) ta.value = "";
      const helper = getCompositionHelper(term);
      if (helper) {
        helper._dataAlreadySent = "";
        if (helper._compositionPosition) {
          helper._compositionPosition.start = 0;
          helper._compositionPosition.end = 0;
        }
      }
    }
    function resetXtermCompositionHelper() {
      lastPreeditText = "";
      const helper = getCompositionHelper(term);
      if (helper) {
        helper._isComposing = false;
        helper._isSendingComposition = false;
        helper._dataAlreadySent = "";
        if (helper._compositionPosition && ta) {
          const len = ta.value.length;
          helper._compositionPosition.start = len;
          helper._compositionPosition.end = len;
        }
        if (helper._compositionView) {
          helper._compositionView.classList.remove("active");
          helper._compositionView.textContent = "";
        }
      }
      const strayView = paneInnerEl.querySelector(".composition-view.active");
      if (strayView) {
        strayView.classList.remove("active");
        strayView.textContent = "";
      }
    }
    function schedulePostCeTrim() {
      if (!ta) return;
      window.clearTimeout(postCeTrimTimer);
      postCeTrimTimer = window.setTimeout(() => {
        postCeTrimTimer = 0;
        if (isDisposed() || !ta.isConnected || term.options?.screenReaderMode) return;
        if (isTextareaComposing || isXtermComposing() || isXtermSendingComposition()) return;
        if (ta.value.length > 0) {
          clearTextareaAndHelperPosition();
          trace("trim-ta", "timer");
        }
      }, POST_CE_TRIM_MS);
    }
    function healStaleComposition(opts2) {
      const cycleFocus = Boolean(opts2?.cycleFocusIfNoCompEnd);
      const resetNativeIme = Boolean(opts2?.resetNativeImeIfNoCompEnd);
      const resetReason = opts2?.resetReason ?? "heal-orphaned";
      suppressingProgrammaticCompEnd = true;
      sawProgrammaticCompEnd = false;
      let triggeredAsyncReset = false;
      try {
        isTextareaComposing = false;
        compositionJustEndedInTask = false;
        clearConfirmKeySuppression();
        lastCommittedText = "";
        lastPreeditText = "";
        lastCompProgressConsumedByKeydown = true;
        window.clearTimeout(ceTaskResetTimer);
        window.clearTimeout(postCeTrimTimer);
        ceTaskResetTimer = postCeTrimTimer = 0;
        clearTextareaAndHelperPosition();
        resetXtermCompositionHelper();
        if (cycleFocus && !sawProgrammaticCompEnd && ta && ta.isConnected) {
          const wasFocused = document.activeElement === ta;
          if (wasFocused) {
            triggeredAsyncReset = true;
            ta.blur();
            clearTextareaAndHelperPosition();
            resetXtermCompositionHelper();
            if (!isDisposed() && ta.isConnected && !document.querySelector("dialog[open]")) {
              ta.focus({ preventScroll: true });
            }
          }
          if (!sawProgrammaticCompEnd && resetNativeIme) {
            triggeredAsyncReset = true;
            requestNativeImeReset(1, resetReason);
          }
        }
        clearTextareaAndHelperPosition();
        resetXtermCompositionHelper();
      } finally {
        suppressingProgrammaticCompEnd = false;
        if (triggeredAsyncReset && !sawProgrammaticCompEnd) {
          suppressProgrammaticCompEndUntil = performance.now() + ASYNC_PROGRAMMATIC_CE_SUPPRESS_MS;
        }
      }
    }
    function triggerEscalatingRecovery(checkNow) {
      const stage = lastRecoveryStage >= 1 && checkNow - lastRecoveryAt <= STAGE2_ESCALATION_WINDOW_MS ? 2 : 1;
      const reason = stage === 2 ? "dead-keydown-streak-s2" : "dead-keydown-streak-s1";
      deadKeydownStreak = 0;
      lastRecoveryAt = checkNow;
      lastRecoveryStage = stage;
      recoveryAttempts += 1;
      healStaleComposition({ cycleFocusIfNoCompEnd: false, resetNativeImeIfNoCompEnd: false });
      trace(stage === 2 ? "recover-s2" : "recover-s1", "timer");
      scheduleTraceUpload(reason);
      const inDesktopGuestFrame = typeof window !== "undefined" && window.parent !== window;
      requestNativeImeReset(stage, reason);
      if (!inDesktopGuestFrame && ta) {
        ta.blur();
      }
      requestGuestFrameFocus();
      window.clearTimeout(asyncRefocusTimer);
      asyncRefocusTimer = window.setTimeout(() => {
        asyncRefocusTimer = 0;
        if (!isDisposed() && ta && ta.isConnected && !document.querySelector("dialog[open]")) {
          if (document.activeElement !== ta) {
            ta.focus({ preventScroll: true });
          }
        }
      }, 30);
    }
    const onDataDisposable = term.onData((data) => {
      const chunk = String(data || "");
      if (!chunk) return;
      const now = performance.now();
      if (!isXtermSendingComposition() && !compositionJustEndedInTask && lastKeydownKeyCode !== 229 && now - lastKeydownAt <= XTERM_KEY_RECORD_MS) {
        lastXtermKeyEmission = { text: chunk, at: now, consumed: false };
      }
      emitToPty(chunk);
    });
    paneInnerEl.addEventListener("input", (ev) => {
      if (!ta || ev.target !== ta) return;
      const inputEv = ev;
      const isInsertText = inputEv.inputType === "insertText";
      const isAltCommittedInsert = (inputEv.inputType === "insertFromComposition" || inputEv.inputType === "insertReplacementText") && !inputEv.isComposing;
      if (!isInsertText && !isAltCommittedInsert) return;
      const text = typeof inputEv.data === "string" ? inputEv.data : "";
      if (!text) return;
      const now = performance.now();
      suppressProgrammaticCompEndUntil = -Infinity;
      if (lastDirectKeydownEmitText && now - lastDirectKeydownEmitAt <= DIRECT_KEYDOWN_DEDUP_MS && (text === lastDirectKeydownEmitText || lastDirectKeydownEmitText === "\r" && (text === "\n" || text === "\r\n"))) {
        lastDirectKeydownEmitText = "";
        ev.stopImmediatePropagation();
        clearTextareaAndHelperPosition();
        trace("dedup-drop", "input", { it: inputEv.inputType, len: text.length, evComposing: inputEv.isComposing });
        return;
      }
      if (lastCommittedText.length > 0 && (isXtermSendingComposition() || compositionJustEndedInTask) || now - lastCompositionEndAt <= POST_CE_ECHO_WINDOW_MS && Boolean(lastCommittedText) && text === lastCommittedText) {
        ev.stopImmediatePropagation();
        trace("dedup-drop", "input", { it: inputEv.inputType, len: text.length, evComposing: inputEv.isComposing });
        return;
      }
      const orphanedOrZombieInput = isInsertText && (isOrphanedNativeComposition() || isEmptyZombieComposition(now));
      const leakedNonComposingInput = !inputEv.isComposing && (isTextareaComposing || isXtermComposing()) && !isXtermSendingComposition() && (isOrphanedNativeComposition() || now - lastCompositionEventAt > 60 || lastShiftKeyAt > lastCompositionEventAt);
      if (orphanedOrZombieInput || leakedNonComposingInput) {
        healStaleComposition({ cycleFocusIfNoCompEnd: false, resetNativeImeIfNoCompEnd: false });
        const healAction = orphanedOrZombieInput ? "heal-orphaned" : "heal-leaked";
        trace(healAction, "input", {
          it: inputEv.inputType,
          len: text.length,
          evComposing: inputEv.isComposing
        });
        scheduleTraceUpload(healAction);
      }
      const spuriousComposingInsertText = isInsertText && inputEv.isComposing && !isTextareaComposing && !isXtermComposing() && !hasVisiblePreedit();
      if (inputEv.isComposing && !spuriousComposingInsertText || isTextareaComposing || isXtermComposing()) return;
      const core = getCore(term);
      const keyPressHandledThisTurn = Boolean(core?._keyPressHandled) && now - lastKeydownAt <= XTERM_KEY_DEDUP_MS && lastKeydownKeyCode !== 229 && (!lastXtermKeyEmission || lastXtermKeyEmission.text === text);
      const matchedXtermEmission = lastKeydownKeyCode !== 229 && lastXtermKeyEmission !== null && !lastXtermKeyEmission.consumed && lastXtermKeyEmission.at >= lastKeydownAt && lastXtermKeyEmission.text === text && now - lastXtermKeyEmission.at <= XTERM_KEY_DEDUP_MS;
      if (keyPressHandledThisTurn || matchedXtermEmission) {
        if (lastXtermKeyEmission && lastXtermKeyEmission.text === text) lastXtermKeyEmission.consumed = true;
        if (core) core._keyPressHandled = false;
        ev.stopImmediatePropagation();
        clearTextareaAndHelperPosition();
        trace("dedup-drop", "input", { it: inputEv.inputType, len: text.length });
        return;
      }
      ev.stopImmediatePropagation();
      clearConfirmKeySuppression();
      lastDirectEmitAt = now;
      emitToPty(text);
      clearTextareaAndHelperPosition();
      trace(isAltCommittedInsert ? "direct-emit-alt" : "direct-emit", "input", { it: inputEv.inputType, len: text.length });
    }, { capture: true, signal });
    paneInnerEl.addEventListener("keydown", (ev) => {
      if (!ta || ev.target !== ta) return;
      const now = performance.now();
      lastKeydownAt = now;
      lastKeydownKeyCode = ev.keyCode;
      lastXtermKeyEmission = null;
      if (isShiftKeyEvent(ev)) {
        lastShiftKeyAt = now;
        if (!ev.repeat) {
          trace("shift", "keydown", { kc: 16, kind: "mod", evComposing: ev.isComposing });
        }
      }
      const core = getCore(term);
      if (core) {
        core._keyPressHandled = false;
        if (isBareModifierEvent(ev) || isCapsLockEvent(ev)) core._keyDownSeen = false;
      }
      if (!isUnmodifiedSpace(ev) && !isUnmodifiedEnter(ev) && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)) {
        clearConfirmKeySuppression();
      }
      if (!isTextareaComposing && !isXtermComposing() && !isXtermSendingComposition() && !compositionJustEndedInTask && ta.value.length > 0 && !term.options?.screenReaderMode) {
        clearTextareaAndHelperPosition();
      }
      const isNonMod229 = ev.keyCode === 229 && ev.key !== "Dead" && !ev.metaKey && !ev.ctrlKey && !ev.altKey && !isBareModifierEvent(ev) && !isCapsLockEvent(ev) && (Boolean(ev.code && PRINTABLE_CODE_RE.test(ev.code)) || isUnmodifiedEnter(ev));
      const isMonitoredKey = isPrintableKeyEvent(ev) || isNonMod229 || isUnmodifiedEnter(ev);
      const isActiveCandidatePagingKey = ev.isComposing && (isTextareaComposing || isXtermComposing()) && hasVisiblePreedit() && !/^Key[A-Z]$/.test(ev.code || "") && !isUnmodifiedEnter(ev) && !isUnmodifiedSpace(ev);
      const inPostCeGrace = Number.isFinite(lastCompositionEndAt) && now - lastCompositionEndAt <= POST_CE_DEAD_KEY_GRACE_MS && lastShiftKeyAt <= lastCompositionEndAt;
      const consumedPreKeydownCompProgress = ev.keyCode === 229 && !isUnmodifiedEnter(ev) && !isUnmodifiedSpace(ev) && !lastCompProgressConsumedByKeydown && now - lastCompProgressAt <= PRE_KEYDOWN_COMP_WINDOW_MS && (ta.value.length > 0 || lastPreeditText.length > 0);
      if (consumedPreKeydownCompProgress) {
        lastCompProgressConsumedByKeydown = true;
        return;
      }
      if (ev.repeat || !isMonitoredKey || isActiveCandidatePagingKey || document.activeElement !== ta || isXtermSendingComposition() || compositionJustEndedInTask || inPostCeGrace || now - lastDirectEmitAt <= 25) {
        return;
      }
      const emittedBefore = emittedSeq;
      const compBefore = compSeq;
      const kdKeyCode = ev.keyCode;
      const kdKind = classifyKeyKind(ev);
      const kdComposing = ev.isComposing;
      const id = window.setTimeout(() => {
        pendingTimers.delete(id);
        if (isDisposed()) return;
        if (emittedSeq !== emittedBefore || compSeq !== compBefore) return;
        if (isXtermSendingComposition() || compositionJustEndedInTask) return;
        if (document.activeElement !== ta) return;
        deadKeydownStreak += 1;
        trace("dead-key", "timer", { kc: kdKeyCode, kind: kdKind, evComposing: kdComposing });
        scheduleTraceUpload("dead-key");
        const checkNow = performance.now();
        const requiredCooldownMs = lastRecoveryStage === 1 ? STAGE2_ESCALATION_COOLDOWN_MS : RECOVERY_COOLDOWN_MS;
        if (deadKeydownStreak >= 2 && checkNow - lastRecoveryAt >= requiredCooldownMs) {
          triggerEscalatingRecovery(checkNow);
        }
      }, DEAD_KEY_CHECK_MS);
      pendingTimers.add(id);
    }, { capture: true, signal });
    paneInnerEl.addEventListener("keyup", (ev) => {
      if (!ta || ev.target !== ta) return;
      if (isShiftKeyEvent(ev)) {
        lastShiftKeyAt = performance.now();
      }
      const core = getCore(term);
      if (core) core._keyPressHandled = false;
    }, { capture: true, signal });
    window.addEventListener("blur", () => {
      deadKeydownStreak = 0;
      const core = getCore(term);
      if (core) {
        core._keyDownSeen = false;
        core._keyPressHandled = false;
      }
    }, { signal });
    if (ta) {
      ta.addEventListener("compositionstart", () => {
        const now = performance.now();
        suppressProgrammaticCompEndUntil = -Infinity;
        compSeq += 1;
        isTextareaComposing = true;
        compositionJustEndedInTask = false;
        suppressNextConfirmKeyAfterCe = false;
        lastCommittedText = "";
        lastPreeditText = "";
        taValueBeforeComposition = ta.value;
        lastCompositionEventAt = now;
        lastCompProgressAt = now;
        lastCompProgressConsumedByKeydown = false;
        window.clearTimeout(ceTaskResetTimer);
        window.clearTimeout(confirmKeyTimer);
        window.clearTimeout(postCeTrimTimer);
        ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = 0;
        trace("compstart", "compstart");
      }, { signal });
      ta.addEventListener("compositionupdate", (ev) => {
        const now = performance.now();
        suppressProgrammaticCompEndUntil = -Infinity;
        compSeq += 1;
        const nextPreedit = typeof ev.data === "string" ? ev.data : ta.value;
        if (nextPreedit !== lastPreeditText) {
          deadKeydownStreak = 0;
        }
        if (nextPreedit !== lastPreeditText || nextPreedit.length > 0) {
          lastCompProgressAt = now;
          lastCompProgressConsumedByKeydown = false;
        }
        if (!suppressingProgrammaticCompEnd && nextPreedit.length > 0 && !isXtermComposing() && !isXtermSendingComposition()) {
          const helper = getCompositionHelper(term);
          if (helper) {
            helper._isComposing = true;
            helper._dataAlreadySent = "";
            if (helper._compositionPosition) {
              const taLen = ta.value.length;
              helper._compositionPosition.start = Math.max(0, taLen - nextPreedit.length);
              helper._compositionPosition.end = taLen;
            }
            if (helper._compositionView) {
              helper._compositionView.textContent = nextPreedit;
              helper._compositionView.classList.add("active");
            }
          }
        }
        lastPreeditText = nextPreedit;
        isTextareaComposing = true;
        lastCompositionEventAt = now;
        window.clearTimeout(postCeTrimTimer);
        postCeTrimTimer = 0;
      }, { signal });
      ta.addEventListener("compositionend", (ev) => {
        const now = performance.now();
        if (suppressingProgrammaticCompEnd || now <= suppressProgrammaticCompEndUntil) {
          sawProgrammaticCompEnd = true;
          suppressProgrammaticCompEndUntil = -Infinity;
          compSeq += 1;
          isTextareaComposing = false;
          lastPreeditText = "";
          resetXtermCompositionHelper();
          clearTextareaAndHelperPosition();
          return;
        }
        compSeq += 1;
        isTextareaComposing = false;
        compositionJustEndedInTask = true;
        lastPreeditText = "";
        lastCompositionEventAt = now;
        lastCompositionEndAt = now;
        lastCompProgressConsumedByKeydown = true;
        lastCommittedText = typeof ev.data === "string" && ev.data.length > 0 ? ev.data : ta.value.startsWith(taValueBeforeComposition) ? ta.value.slice(taValueBeforeComposition.length) : ta.value;
        const hasCommittedText = lastCommittedText.length > 0;
        suppressNextConfirmKeyAfterCe = hasCommittedText;
        window.clearTimeout(ceTaskResetTimer);
        ceTaskResetTimer = window.setTimeout(() => {
          ceTaskResetTimer = 0;
          compositionJustEndedInTask = false;
          if (!isDisposed() && ta.isConnected && !term.options?.screenReaderMode && !isTextareaComposing && !isXtermComposing() && !isXtermSendingComposition() && ta.value.length > 0) {
            clearTextareaAndHelperPosition();
            trace("trim-ta", "timer");
          }
        }, 0);
        window.clearTimeout(confirmKeyTimer);
        confirmKeyTimer = 0;
        if (hasCommittedText) {
          confirmKeyTimer = window.setTimeout(() => {
            confirmKeyTimer = 0;
            suppressNextConfirmKeyAfterCe = false;
          }, POST_CE_CONFIRM_VETO_MS);
        }
        schedulePostCeTrim();
        trace("compend", "compend", { len: lastCommittedText.length });
      }, { signal });
      ta.addEventListener("blur", () => {
        deadKeydownStreak = 0;
        lastPreeditText = "";
        const core = getCore(term);
        if (core) {
          core._keyDownSeen = false;
          core._keyPressHandled = false;
        }
        if ((isTextareaComposing || isXtermComposing()) && !isXtermSendingComposition()) {
          isTextareaComposing = false;
          resetXtermCompositionHelper();
        }
        schedulePostCeTrim();
      }, { signal });
    }
    function handleCustomKeyEvent(ev) {
      const now = performance.now();
      const core = getCore(term);
      if (ev.type === "keydown" && (isBareModifierEvent(ev) || isCapsLockEvent(ev)) && core) {
        core._keyDownSeen = false;
      }
      if (ev.type === "keydown" && (isTextareaComposing || isXtermComposing() || isXtermSendingComposition())) {
        if (isCapsLockEvent(ev)) {
          trace("capslock-veto", ev.type, { kc: ev.keyCode, kind: "caps", evComposing: ev.isComposing });
          return false;
        }
        if (isMetaKeyEvent(ev)) {
          trace("meta-veto", ev.type, { kc: ev.keyCode, kind: "mod", evComposing: ev.isComposing });
          return false;
        }
      }
      if (ev.type === "keypress" && (isUnmodifiedSpace(ev) || isUnmodifiedEnter(ev)) && now - lastDirectKeydownEmitAt <= 15) {
        ev.preventDefault();
        ev.stopPropagation();
        return false;
      }
      if (isUnmodifiedSpace(ev) || isUnmodifiedEnter(ev)) {
        const inPostCeWindow = compositionJustEndedInTask && lastCommittedText.length > 0 || isXtermSendingComposition() && lastCommittedText.length > 0 || suppressNextConfirmKeyAfterCe && now - lastCompositionEndAt <= POST_CE_CONFIRM_VETO_MS || ev.type === "keypress" && now - lastPostCeVetoKeydownAt <= 15;
        if (inPostCeWindow) {
          if (ev.type === "keydown") {
            clearConfirmKeySuppression();
            lastPostCeVetoKeydownAt = now;
          }
          ev.preventDefault();
          ev.stopPropagation();
          trace("post-ce-veto", ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: ev.isComposing });
          return false;
        }
      }
      if (ev.type === "keydown" && !isBareModifierEvent(ev) && !isCapsLockEvent(ev) && !compositionJustEndedInTask && !isXtermSendingComposition() && !ev.isComposing && (isTextareaComposing || isXtermComposing())) {
        const shiftedAfterComp = lastShiftKeyAt > lastCompositionEventAt;
        const staleNon229 = ev.keyCode !== 229 && (!hasVisiblePreedit() || now - lastCompositionEventAt > 300 || shiftedAfterComp);
        const stale229 = ev.keyCode === 229 && (!hasVisiblePreedit() && now - lastCompositionEventAt > 200 || (isPrintableKeyEvent(ev) || isUnmodifiedEnter(ev)) && (now - lastCompositionEventAt > 600 || shiftedAfterComp));
        if (staleNon229 || stale229) {
          const isDirect229ConfirmKey = ev.keyCode === 229 && (isUnmodifiedEnter(ev) || isUnmodifiedSpace(ev));
          healStaleComposition({
            cycleFocusIfNoCompEnd: isDirect229ConfirmKey,
            resetNativeImeIfNoCompEnd: isDirect229ConfirmKey,
            resetReason: "heal-leaked"
          });
          trace("heal-leaked", ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: false });
          scheduleTraceUpload("heal-leaked");
          if (isDirect229ConfirmKey) {
            const directText = isUnmodifiedEnter(ev) ? "\r" : " ";
            ev.preventDefault();
            ev.stopPropagation();
            lastDirectKeydownEmitAt = now;
            lastDirectKeydownEmitText = directText;
            emitToPty(directText);
            return false;
          }
        }
      }
      if (ev.type === "keydown" && !isBareModifierEvent(ev) && !isCapsLockEvent(ev)) {
        const isConfirmKey = isUnmodifiedEnter(ev) || isUnmodifiedSpace(ev);
        if (isConfirmKey && (isOrphanedNativeComposition() || isEmptyZombieComposition(now))) {
          const directText = isUnmodifiedEnter(ev) ? "\r" : " ";
          healStaleComposition({
            cycleFocusIfNoCompEnd: true,
            resetNativeImeIfNoCompEnd: true,
            resetReason: "heal-orphaned"
          });
          trace("heal-orphaned", ev.type, {
            kc: ev.keyCode,
            kind: classifyKeyKind(ev),
            evComposing: ev.isComposing
          });
          scheduleTraceUpload("heal-orphaned");
          ev.preventDefault();
          ev.stopPropagation();
          lastDirectKeydownEmitAt = now;
          lastDirectKeydownEmitText = directText;
          emitToPty(directText);
          return false;
        }
        if (!isConfirmKey && isOrphanedNativeComposition()) {
          healStaleComposition({
            cycleFocusIfNoCompEnd: false,
            resetNativeImeIfNoCompEnd: false,
            resetReason: "heal-orphaned"
          });
          trace("heal-orphaned", ev.type, {
            kc: ev.keyCode,
            kind: classifyKeyKind(ev),
            evComposing: ev.isComposing
          });
          scheduleTraceUpload("heal-orphaned");
        }
      }
      if ((isUnmodifiedSpace(ev) || isUnmodifiedEnter(ev)) && (ev.isComposing || ev.keyCode === 229) && (isTextareaComposing || isXtermComposing()) && (hasVisiblePreedit() || now - lastCompositionEventAt <= 300)) {
        trace("mid-comp-veto", ev.type, { kc: ev.keyCode, kind: classifyKeyKind(ev), evComposing: ev.isComposing });
        return false;
      }
      return true;
    }
    return {
      handleCustomKeyEvent,
      getSnapshot,
      flushTrace,
      dispose() {
        abortController.abort();
        window.clearTimeout(ceTaskResetTimer);
        window.clearTimeout(confirmKeyTimer);
        window.clearTimeout(postCeTrimTimer);
        window.clearTimeout(asyncRefocusTimer);
        window.clearTimeout(traceUploadTimer);
        ceTaskResetTimer = confirmKeyTimer = postCeTrimTimer = asyncRefocusTimer = traceUploadTimer = 0;
        for (const id of pendingTimers) window.clearTimeout(id);
        pendingTimers.clear();
        try {
          onDataDisposable.dispose();
        } catch {
        }
      }
    };
  }

  // terminal/fps-hud.ts
  var TERMINAL_FPS_HUD_STORAGE_KEY = "modelcat_terminal_fps_hud_v1";
  var DEFAULT_FPS_WINDOW_MS = 1e3;
  var DEFAULT_FPS_REFRESH_MS = 250;
  function formatWebFpsHudText(fps) {
    const safeFps = Number.isFinite(fps) && fps > 0 ? Math.round(fps) : 0;
    return `网页 ${safeFps} FPS`;
  }
  function isToggleFpsHudShortcut(ev, isMac) {
    const modMatches = isMac ? ev.metaKey && ev.altKey && !ev.ctrlKey && !ev.shiftKey : ev.ctrlKey && ev.altKey && !ev.metaKey && !ev.shiftKey;
    if (!modMatches) return false;
    return ev.code === "KeyF" || typeof ev.key === "string" && ev.key.toLowerCase() === "f";
  }
  var SlidingWindowFpsCounter = class {
    windowMs;
    timestamps = [];
    head = 0;
    constructor(windowMs = DEFAULT_FPS_WINDOW_MS) {
      this.windowMs = Math.max(1, windowMs);
    }
    recordFrame(nowMs) {
      if (!Number.isFinite(nowMs)) return;
      this.timestamps.push(nowMs);
      this.prune(nowMs);
    }
    getFps(nowMs) {
      if (!Number.isFinite(nowMs)) return 0;
      this.prune(nowMs);
      return this.timestamps.length - this.head;
    }
    reset() {
      this.timestamps.length = 0;
      this.head = 0;
    }
    prune(nowMs) {
      const cutoff = nowMs - this.windowMs;
      while (this.head < this.timestamps.length && this.timestamps[this.head] < cutoff) {
        this.head += 1;
      }
      if (this.head > 64 && this.head * 2 >= this.timestamps.length) {
        this.timestamps.splice(0, this.head);
        this.head = 0;
      }
    }
  };
  var CoalescedFrameFpsTracker = class {
    counter;
    scheduler;
    pendingRafId = 0;
    dirtyInCurrentFrame = false;
    constructor(scheduler, windowMs = DEFAULT_FPS_WINDOW_MS) {
      this.counter = new SlidingWindowFpsCounter(windowMs);
      this.scheduler = scheduler;
    }
    notifyRender() {
      this.dirtyInCurrentFrame = true;
      if (this.pendingRafId !== 0) return;
      this.pendingRafId = this.scheduler.requestFrame(() => {
        this.pendingRafId = 0;
        if (!this.dirtyInCurrentFrame) return;
        this.dirtyInCurrentFrame = false;
        this.counter.recordFrame(this.scheduler.now());
      });
    }
    getFps(nowMs = this.scheduler.now()) {
      return this.counter.getFps(nowMs);
    }
    format(nowMs = this.scheduler.now()) {
      return formatWebFpsHudText(this.getFps(nowMs));
    }
    reset() {
      if (this.pendingRafId !== 0) {
        this.scheduler.cancelFrame(this.pendingRafId);
        this.pendingRafId = 0;
      }
      this.dirtyInCurrentFrame = false;
      this.counter.reset();
    }
  };
  function readStandaloneFpsHudPref() {
    try {
      if (typeof window === "undefined" || window.self !== window.top) {
        return false;
      }
      return localStorage.getItem(TERMINAL_FPS_HUD_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  }
  function registerFpsHud(ctx) {
    const { state, actions } = ctx;
    let showFpsHud = readStandaloneFpsHudPref();
    let refreshTimer = 0;
    const attachments = /* @__PURE__ */ new Map();
    const browserScheduler = {
      now: () => performance.now(),
      requestFrame: (cb) => window.requestAnimationFrame(() => cb()),
      cancelFrame: (id) => window.cancelAnimationFrame(id)
    };
    function stopRefreshTimer() {
      if (refreshTimer) {
        window.clearInterval(refreshTimer);
        refreshTimer = 0;
      }
    }
    function detachTabWebFpsHud(sessionId) {
      const att = attachments.get(sessionId);
      if (!att) return;
      attachments.delete(sessionId);
      att.tracker.reset();
      try {
        att.renderDisposable?.dispose();
      } catch {
      }
      att.pillEl.remove();
      if (attachments.size === 0) {
        stopRefreshTimer();
      }
    }
    function detachAllWebFpsHuds() {
      for (const sid of Array.from(attachments.keys())) {
        detachTabWebFpsHud(sid);
      }
      stopRefreshTimer();
    }
    function refreshAllPills() {
      if (attachments.size === 0) {
        stopRefreshTimer();
        return;
      }
      const nowMs = browserScheduler.now();
      for (const [sid, att] of attachments.entries()) {
        if (att.tab.disposed || !att.pillEl.isConnected) {
          detachTabWebFpsHud(sid);
          continue;
        }
        const nextText = att.tracker.format(nowMs);
        if (nextText !== att.lastText) {
          att.lastText = nextText;
          att.pillEl.textContent = nextText;
        }
      }
    }
    function ensureRefreshTimer() {
      if (refreshTimer || attachments.size === 0) return;
      refreshTimer = window.setInterval(refreshAllPills, DEFAULT_FPS_REFRESH_MS);
    }
    function attachTabWebFpsHud(tab) {
      const existing = attachments.get(tab.id);
      if (existing) {
        if (existing.tab === tab && existing.pillEl.parentElement === tab.paneEl) {
          return;
        }
        detachTabWebFpsHud(tab.id);
      }
      if (tab.disposed || !tab.term) return;
      const tracker = new CoalescedFrameFpsTracker(browserScheduler, DEFAULT_FPS_WINDOW_MS);
      const renderDisposable = tab.term.onRender?.(() => {
        tracker.notifyRender();
      }) ?? null;
      const pillEl = document.createElement("div");
      pillEl.className = "term-fps-hud";
      pillEl.setAttribute("aria-hidden", "true");
      const initialText = formatWebFpsHudText(0);
      pillEl.textContent = initialText;
      tab.paneEl.append(pillEl);
      attachments.set(tab.id, {
        tab,
        tracker,
        renderDisposable,
        pillEl,
        lastText: initialText
      });
    }
    function isWebFpsHudActive() {
      const windowVisible = typeof actions.isWindowVisible === "function" ? actions.isWindowVisible() : !document.hidden;
      return Boolean(
        showFpsHud && !actions.isNativeRendererActive() && !state.remoteMode && state.isPageVisible && windowVisible
      );
    }
    function syncWebFpsHud() {
      if (!isWebFpsHudActive()) {
        detachAllWebFpsHuds();
        return;
      }
      const displayedIds = new Set(actions.displayedSessionIds());
      for (const sid of Array.from(attachments.keys())) {
        const tab = state.tabs.get(sid);
        if (!displayedIds.has(sid) || !tab || tab.disposed || !tab.term) {
          detachTabWebFpsHud(sid);
        }
      }
      for (const sid of displayedIds) {
        const tab = state.tabs.get(sid);
        if (!tab || tab.disposed || !tab.term) continue;
        attachTabWebFpsHud(tab);
      }
      if (attachments.size > 0) {
        ensureRefreshTimer();
      } else {
        stopRefreshTimer();
      }
    }
    function writeStandaloneFpsHudPref(enabled) {
      try {
        if (typeof window !== "undefined" && window.self === window.top) {
          localStorage.setItem(TERMINAL_FPS_HUD_STORAGE_KEY, enabled ? "true" : "false");
        }
      } catch {
      }
    }
    function notifyHostFpsHudToggle(enabled) {
      if (typeof window !== "undefined" && window.parent && window.parent !== window && typeof window.parent.postMessage === "function") {
        window.parent.postMessage({ type: "terminal-fps-hud-toggle", enabled }, "*");
      }
    }
    function isTerminalFpsHudEnabled() {
      return showFpsHud;
    }
    function setTerminalFpsHudEnabled(enabled, opts = {}) {
      const next = Boolean(enabled);
      showFpsHud = next;
      writeStandaloneFpsHudPref(next);
      if (opts.notifyHost) {
        notifyHostFpsHudToggle(next);
      }
      syncWebFpsHud();
      actions.renderLayoutMenuState?.();
    }
    function toggleTerminalFpsHud(opts = {}) {
      setTerminalFpsHudEnabled(!showFpsHud, opts);
    }
    actions.isTerminalFpsHudEnabled = isTerminalFpsHudEnabled;
    actions.setTerminalFpsHudEnabled = setTerminalFpsHudEnabled;
    actions.toggleTerminalFpsHud = toggleTerminalFpsHud;
    actions.syncWebFpsHud = syncWebFpsHud;
    actions.detachTabWebFpsHud = detachTabWebFpsHud;
  }

  // terminal/hosts.ts
  var LOCAL_HOST_ID = "local";
  var SSH_TAB_KEY_PREFIX = "ssh:";
  var CONNECT_SSH_HOST_TIMEOUT_MS = 135e3;
  var IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  var CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff]/;
  function formatCompactHostLabel(raw) {
    const trimmed = String(raw ?? "").trim();
    if (!trimmed || trimmed === "本机") return "本机";
    if (/\s/.test(trimmed) || CJK_RE.test(trimmed)) {
      return trimmed;
    }
    const atIdx = trimmed.indexOf("@");
    let hostPart = atIdx > 0 && atIdx < trimmed.length - 1 ? trimmed.slice(atIdx + 1) : trimmed;
    const bracketedIpv6 = /^\[([^\]]+)\](?::\d+)?$/.exec(hostPart);
    if (bracketedIpv6) {
      hostPart = bracketedIpv6[1];
    } else if (/^[^:]+:\d+$/.test(hostPart)) {
      hostPart = hostPart.slice(0, hostPart.lastIndexOf(":"));
    }
    if (hostPart.includes(":") || IPV4_RE.test(hostPart)) {
      return hostPart;
    }
    if (hostPart.includes(".")) {
      const firstLabel = hostPart.split(".")[0]?.trim();
      if (firstLabel) {
        return firstLabel;
      }
    }
    return hostPart || trimmed;
  }
  function normalizeHostId(raw) {
    if (typeof raw !== "string") return LOCAL_HOST_ID;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === LOCAL_HOST_ID) return LOCAL_HOST_ID;
    return trimmed;
  }
  function makeTabKey(hostId, remoteSessionId) {
    const normalized = normalizeHostId(hostId);
    if (normalized === LOCAL_HOST_ID) {
      return remoteSessionId;
    }
    return `${SSH_TAB_KEY_PREFIX}${normalized}:${remoteSessionId}`;
  }
  function parseTabKey(tabKey) {
    if (tabKey.startsWith(SSH_TAB_KEY_PREFIX)) {
      const rest = tabKey.slice(SSH_TAB_KEY_PREFIX.length);
      const sepIdx = rest.indexOf(":");
      if (sepIdx > 0 && sepIdx + 1 < rest.length) {
        return {
          hostId: normalizeHostId(rest.slice(0, sepIdx)),
          sessionId: rest.slice(sepIdx + 1)
        };
      }
    }
    return {
      hostId: LOCAL_HOST_ID,
      sessionId: tabKey
    };
  }
  function apiPathForHost(hostId, path) {
    const normalized = normalizeHostId(hostId);
    const cleanPath = path.startsWith("/") ? path : `/${path}`;
    if (normalized === LOCAL_HOST_ID) {
      return cleanPath;
    }
    return `/api/ssh-proxy/${encodeURIComponent(normalized)}${cleanPath}`;
  }
  function wsUrlForHostSession(hostId, remoteSessionId, ticket) {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    const basePath = window.MODELCAT_BASE_PATH || "";
    const normalized = normalizeHostId(hostId);
    if (normalized === LOCAL_HOST_ID) {
      return `${proto}//${location.host}${basePath}/api/terminal/sessions/${encodeURIComponent(remoteSessionId)}/ws?ticket=${encodeURIComponent(ticket)}`;
    }
    return `${proto}//${location.host}${basePath}/api/ssh-proxy/${encodeURIComponent(normalized)}/api/terminal/sessions/${encodeURIComponent(remoteSessionId)}/ws?ticket=${encodeURIComponent(ticket)}`;
  }
  var ALLOWED_HOST_MESSAGE_ORIGINS = /* @__PURE__ */ new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "null"
  ]);
  function registerHostsController(ctx) {
    const { dom, state, actions } = ctx;
    let connectReqSeq = 0;
    const pendingHostConnects = /* @__PURE__ */ new Map();
    function getHosts() {
      return state.hosts;
    }
    function isMultiHostAvailable() {
      return state.hosts.length > 1;
    }
    function getHostById(hostId) {
      const normalized = normalizeHostId(hostId);
      return state.hosts.find((h) => h.id === normalized);
    }
    function getHostLabel(hostId) {
      const normalized = normalizeHostId(hostId);
      const found = getHostById(normalized);
      if (found?.label) return found.label;
      return normalized === LOCAL_HOST_ID ? "本机" : normalized;
    }
    function getCompactHostLabel(hostId) {
      return formatCompactHostLabel(getHostLabel(hostId));
    }
    function getHostBadgeTitle(hostId) {
      const normalized = normalizeHostId(hostId);
      if (normalized === LOCAL_HOST_ID) return "本机";
      const found = getHostById(normalized);
      const fullLabel = getHostLabel(normalized);
      const target = found?.sshTarget?.trim();
      if (target && target !== fullLabel) {
        return `${fullLabel} (${target})`;
      }
      return fullLabel;
    }
    function shouldShowHostBadge(hostId) {
      if (state.hosts.length > 1) return true;
      return Boolean(hostId && normalizeHostId(hostId) !== LOCAL_HOST_ID);
    }
    function getSelectedTargetHostId() {
      const normalized = normalizeHostId(state.selectedTargetHostId);
      if (state.hosts.some((h) => h.id === normalized)) {
        return normalized;
      }
      return LOCAL_HOST_ID;
    }
    function setSelectedTargetHostId(hostId) {
      const normalized = normalizeHostId(hostId);
      const valid = state.hosts.some((h) => h.id === normalized) ? normalized : LOCAL_HOST_ID;
      if (state.selectedTargetHostId === valid) return;
      state.selectedTargetHostId = valid;
      renderHostPickers();
      if (state.quickLaunchOpen) {
        actions.onQuickLaunchHostChanged?.();
      }
    }
    function renderPickerInto(container, opts) {
      if (!container) return;
      if (!isMultiHostAvailable()) {
        container.hidden = true;
        container.replaceChildren();
        return;
      }
      container.hidden = false;
      const frag = document.createDocumentFragment();
      for (const host of state.hosts) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = opts.compact ? "term-host-picker-pill term-host-picker-pill-compact" : "term-host-picker-pill";
        btn.dataset.hostId = host.id;
        btn.dataset.hostKind = host.kind;
        btn.dataset.connected = String(host.connected);
        btn.dataset.connecting = String(Boolean(host.connecting));
        const selected = host.id === opts.selectedHostId;
        btn.setAttribute("aria-pressed", String(selected));
        btn.disabled = Boolean(opts.disabled) || Boolean(host.connecting);
        const dot = document.createElement("span");
        dot.className = "term-host-picker-dot";
        dot.dataset.tone = host.connecting ? "connecting" : host.connected ? "online" : "idle";
        dot.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.className = "term-host-picker-label";
        label.textContent = host.connecting ? `${host.label} 连接中` : host.label;
        btn.title = host.kind === "local" ? "在本机打开终端" : host.connected ? `在 ${host.label}（${host.sshTarget || host.id}）打开终端` : `点击连接并在 ${host.label}（${host.sshTarget || host.id}）打开终端`;
        btn.append(dot, label);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          opts.onSelect(host.id);
        });
        frag.append(btn);
      }
      container.replaceChildren(frag);
    }
    function renderHostPickers() {
      const selected = getSelectedTargetHostId();
      actions.renderNewShellMenu?.();
      renderPickerInto(dom.emptyHostPickerEl, {
        selectedHostId: selected,
        onSelect: (hostId) => setSelectedTargetHostId(hostId),
        compact: false,
        disabled: state.remoteMode || state.restoringSnapshot
      });
      if (dom.qlHostRowEl && dom.qlHostPickerEl) {
        dom.qlHostRowEl.hidden = !isMultiHostAvailable();
        renderPickerInto(dom.qlHostPickerEl, {
          selectedHostId: selected,
          onSelect: (hostId) => setSelectedTargetHostId(hostId),
          compact: false,
          disabled: state.remoteMode
        });
      }
      for (const node of state.slotNodes) {
        if (node.emptyHostPickerEl) {
          renderPickerInto(node.emptyHostPickerEl, {
            selectedHostId: selected,
            onSelect: (hostId) => setSelectedTargetHostId(hostId),
            compact: true,
            disabled: state.remoteMode
          });
        }
      }
    }
    function ensureHostConnected(hostId) {
      const normalized = normalizeHostId(hostId);
      if (normalized === LOCAL_HOST_ID) {
        return Promise.resolve({ ok: true });
      }
      const host = getHostById(normalized);
      if (host?.connected) {
        return Promise.resolve({ ok: true });
      }
      if (!window.parent || window.parent === window || typeof window.parent.postMessage !== "function") {
        return Promise.resolve({ ok: false, error: "SSH 主机未连接" });
      }
      const requestId = `ssh-conn-${++connectReqSeq}-${Date.now()}`;
      if (host) {
        host.connecting = true;
        renderHostPickers();
      }
      return new Promise((resolve) => {
        const timer = window.setTimeout(() => {
          pendingHostConnects.delete(requestId);
          const latest = getHostById(normalized);
          if (latest) {
            latest.connecting = false;
            renderHostPickers();
          }
          resolve({ ok: false, error: "连接 SSH 主机超时，请重试" });
        }, CONNECT_SSH_HOST_TIMEOUT_MS);
        pendingHostConnects.set(requestId, { hostId: normalized, resolve, timer });
        window.parent.postMessage(
          {
            type: "modelcat:connect-ssh-host",
            requestId,
            hostId: normalized,
            activateSidebar: false
          },
          "*"
        );
      });
    }
    function setHostsRoster(rawHosts, rawActiveHostId, hostsLoaded) {
      const incoming = Array.isArray(rawHosts) ? rawHosts : [];
      const normalizedHosts = [];
      const seen = /* @__PURE__ */ new Set();
      for (const item of incoming) {
        if (!item || typeof item !== "object") continue;
        const rec = item;
        const id = normalizeHostId(rec.id);
        if (seen.has(id)) continue;
        seen.add(id);
        const kind = id === LOCAL_HOST_ID || rec.kind === "local" ? "local" : "ssh";
        const label = typeof rec.label === "string" && rec.label.trim() ? rec.label.trim() : kind === "local" ? "本机" : id;
        const disconnectReason = rec.disconnectReason === "explicit" || rec.disconnectReason === "dropped" ? rec.disconnectReason : void 0;
        normalizedHosts.push({
          id,
          label,
          kind,
          sshTarget: typeof rec.sshTarget === "string" ? rec.sshTarget : void 0,
          connected: Boolean(rec.connected),
          connecting: Boolean(rec.connecting),
          error: typeof rec.error === "string" && rec.error.trim() ? rec.error.trim() : void 0,
          ...disconnectReason ? { disconnectReason } : {}
        });
      }
      if (!seen.has(LOCAL_HOST_ID)) {
        normalizedHosts.unshift({
          id: LOCAL_HOST_ID,
          label: "本机",
          kind: "local",
          connected: true
        });
      }
      const prevConnectedSet = new Set(state.hosts.filter((h) => h.connected).map((h) => h.id));
      const prevDroppedSet = new Set(
        state.hosts.filter((h) => h.kind === "ssh" && !h.connected && h.disconnectReason === "dropped").map((h) => h.id)
      );
      const prevIdsSet = new Set(state.hosts.map((h) => h.id));
      const nextConnectedSet = new Set(normalizedHosts.filter((h) => h.connected).map((h) => h.id));
      const nextDroppedSet = new Set(
        normalizedHosts.filter((h) => h.kind === "ssh" && !h.connected && h.disconnectReason === "dropped").map((h) => h.id)
      );
      const prevSidebarHostId = state.activeSidebarHostId;
      const prevSelectedTargetHostId = state.selectedTargetHostId;
      const nextSidebarHostId = rawActiveHostId !== void 0 ? normalizeHostId(rawActiveHostId) : state.activeSidebarHostId;
      state.hosts = normalizedHosts;
      state.activeSidebarHostId = normalizedHosts.some((h) => h.id === nextSidebarHostId) ? nextSidebarHostId : LOCAL_HOST_ID;
      if (nextSidebarHostId !== prevSidebarHostId) {
        state.selectedTargetHostId = state.activeSidebarHostId;
      } else if (!normalizedHosts.some((h) => h.id === state.selectedTargetHostId)) {
        state.selectedTargetHostId = LOCAL_HOST_ID;
      }
      const selectedTargetHostChanged = state.selectedTargetHostId !== prevSelectedTargetHostId;
      const hostById = /* @__PURE__ */ new Map();
      for (const h of normalizedHosts) hostById.set(h.id, h);
      let anyTabHostStateChanged = false;
      for (const tab of state.tabs.values()) {
        if (tab.hostId === LOCAL_HOST_ID) continue;
        const host = hostById.get(tab.hostId);
        if (host && host.connected) {
          if (tab.hostDisconnected) {
            tab.hostDisconnected = false;
            tab.disconnected = false;
            tab.reconnectAttempts = 0;
            anyTabHostStateChanged = true;
          }
          actions.syncTabHostDisconnectNotice?.(tab);
        } else if (host && !host.connected && host.disconnectReason === "dropped") {
          if (!tab.hostDisconnected) {
            tab.hostDisconnected = true;
            anyTabHostStateChanged = true;
          }
          actions.suspendTabWs?.(tab);
          actions.syncTabHostDisconnectNotice?.(tab);
        } else {
          if (tab.hostDisconnected) {
            tab.hostDisconnected = false;
            anyTabHostStateChanged = true;
          }
          actions.syncTabHostDisconnectNotice?.(tab);
        }
      }
      let topologyChanged = prevConnectedSet.size !== nextConnectedSet.size || prevIdsSet.size !== normalizedHosts.length || prevDroppedSet.size !== nextDroppedSet.size;
      if (!topologyChanged) {
        for (const id of nextConnectedSet) {
          if (!prevConnectedSet.has(id)) {
            topologyChanged = true;
            break;
          }
        }
      }
      if (!topologyChanged) {
        for (const id of nextDroppedSet) {
          if (!prevDroppedSet.has(id)) {
            topologyChanged = true;
            break;
          }
        }
      }
      renderHostPickers();
      actions.renderTabBar?.();
      actions.renderSlotHeaders?.();
      actions.renderInfoBar?.();
      state.previewController?.onHostsUpdated?.();
      if (state.quickLaunchOpen) {
        if (selectedTargetHostChanged) {
          actions.onQuickLaunchHostChanged?.();
        } else {
          actions.renderQuickLaunch?.();
        }
      }
      if (state.jumpPaletteOpen) {
        actions.renderJumpPaletteList?.(false);
      }
      const hasAnySshHost = normalizedHosts.some((h) => h.kind === "ssh");
      const isAuthoritative = hostsLoaded === true || hostsLoaded === void 0 && hasAnySshHost;
      const becameAuthoritative = isAuthoritative && !state.hasReceivedAuthoritativeHostsRoster;
      if (becameAuthoritative) {
        state.hasReceivedAuthoritativeHostsRoster = true;
        if (state.rosterWaitTimer) {
          window.clearTimeout(state.rosterWaitTimer);
          state.rosterWaitTimer = 0;
        }
      }
      if (anyTabHostStateChanged || topologyChanged) {
        actions.syncTabStreams?.();
        actions.scheduleNativeLayoutSync?.({ immediate: true, force: true });
      }
      if (becameAuthoritative) {
        actions.maybeAutoRestoreWorkspaceSnapshot?.();
      }
      if (topologyChanged && state.api && !state.remoteMode && !state.restoringSnapshot) {
        void actions.syncSessionsFromServer?.(false);
      }
    }
    window.addEventListener("message", (event) => {
      const isEmbeddedFrame = window.self !== window.top;
      if (isEmbeddedFrame) {
        if (event.source !== window.parent) return;
      } else if (event.source !== window && event.source !== window.parent) {
        return;
      }
      const originAllowed = ALLOWED_HOST_MESSAGE_ORIGINS.has(event.origin) || event.origin === window.location.origin;
      if (!originAllowed) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "modelcat:hosts-updated") {
        setHostsRoster(
          msg.hosts,
          msg.activeHostId,
          typeof msg.hostsLoaded === "boolean" ? msg.hostsLoaded : void 0
        );
      } else if (msg.type === "modelcat:connect-ssh-host:result") {
        const reqId = msg.requestId !== void 0 && msg.requestId !== null ? String(msg.requestId) : "";
        const pending = reqId ? pendingHostConnects.get(reqId) : void 0;
        if (!pending) return;
        pendingHostConnects.delete(reqId);
        window.clearTimeout(pending.timer);
        const host = getHostById(pending.hostId);
        if (host) {
          host.connecting = false;
          if (msg.ok) {
            host.connected = true;
            host.error = void 0;
          }
          renderHostPickers();
        }
        pending.resolve({
          ok: Boolean(msg.ok),
          error: typeof msg.error === "string" && msg.error ? msg.error : void 0
        });
      }
    });
    actions.getHosts = getHosts;
    actions.isMultiHostAvailable = isMultiHostAvailable;
    actions.getHostById = getHostById;
    actions.getHostLabel = getHostLabel;
    actions.getCompactHostLabel = getCompactHostLabel;
    actions.getHostBadgeTitle = getHostBadgeTitle;
    actions.shouldShowHostBadge = shouldShowHostBadge;
    actions.getSelectedTargetHostId = getSelectedTargetHostId;
    actions.setSelectedTargetHostId = setSelectedTargetHostId;
    actions.renderHostPickers = renderHostPickers;
    actions.ensureHostConnected = ensureHostConnected;
    actions.setHostsRoster = setHostsRoster;
  }

  // terminal/titles.ts
  var OSC_TITLE_MAX_CHARS = 64;
  function isInvisibleOrBidiFormatCode(code) {
    return code === 1564 || code >= 8203 && code <= 8207 || code >= 8234 && code <= 8238 || code >= 8288 && code <= 8303 || code === 65279;
  }
  function stripControlChars(raw) {
    let out = "";
    for (const ch of raw) {
      const code = ch.codePointAt(0) ?? 0;
      if (isInvisibleOrBidiFormatCode(code)) {
        continue;
      }
      if (code < 32 || code === 127 || code >= 128 && code <= 159) {
        if (ch === "	" || ch === "\n" || ch === "\r") {
          out += " ";
        }
        continue;
      }
      out += ch;
    }
    return out;
  }
  function sanitizeCustomName(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
    if (!cleaned) return null;
    const capped = Array.from(cleaned).slice(0, MAX_SESSION_CUSTOM_NAME_LEN).join("").trim();
    return capped || null;
  }
  function normalizeOscTitle(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = stripControlChars(raw).replace(/\s+/g, " ").trim();
    if (!cleaned) return null;
    const capped = Array.from(cleaned).slice(0, OSC_TITLE_MAX_CHARS).join("").trim();
    return capped.length >= 2 ? capped : null;
  }
  function loadSessionCustomNames() {
    const map = /* @__PURE__ */ new Map();
    try {
      const raw = localStorage.getItem(STORAGE_SESSION_NAMES_KEY);
      if (!raw) return map;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return map;
      }
      for (const [key, val] of Object.entries(parsed)) {
        const cleanKey = key.trim();
        if (!cleanKey) continue;
        const cleanVal = sanitizeCustomName(val);
        if (!cleanVal) continue;
        map.set(cleanKey, cleanVal);
        if (map.size >= MAX_STORED_SESSION_NAMES) break;
      }
    } catch {
    }
    return map;
  }
  function persistSessionCustomNames(map) {
    try {
      while (map.size > MAX_STORED_SESSION_NAMES) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === void 0) break;
        map.delete(oldestKey);
      }
      const obj = {};
      for (const [k, v] of map.entries()) {
        obj[k] = v;
      }
      localStorage.setItem(STORAGE_SESSION_NAMES_KEY, JSON.stringify(obj));
    } catch {
    }
  }
  function registerTitlesController(ctx) {
    const { state, actions } = ctx;
    let activeRename = null;
    function getSessionCustomName(tabKey) {
      if (!tabKey) return null;
      return state.sessionCustomNames.get(tabKey) ?? null;
    }
    function setSessionCustomName(tabKey, name) {
      if (!tabKey) return;
      const sanitized = sanitizeCustomName(name);
      const prev = state.sessionCustomNames.get(tabKey) ?? null;
      if (sanitized === prev) return;
      if (sanitized) {
        state.sessionCustomNames.delete(tabKey);
        state.sessionCustomNames.set(tabKey, sanitized);
      } else {
        state.sessionCustomNames.delete(tabKey);
      }
      persistSessionCustomNames(state.sessionCustomNames);
      actions.saveWorkspaceSnapshot?.();
      actions.renderSlotHeaders();
      actions.renderTabBar();
      actions.renderInfoBar();
      if (state.jumpPaletteOpen) {
        actions.renderJumpPaletteList(false);
      }
    }
    function migrateSessionCustomName(oldTabKey, newTabKey) {
      if (!oldTabKey || !newTabKey || oldTabKey === newTabKey) return;
      const existing = state.sessionCustomNames.get(oldTabKey);
      if (!existing) return;
      state.sessionCustomNames.delete(oldTabKey);
      state.sessionCustomNames.delete(newTabKey);
      state.sessionCustomNames.set(newTabKey, existing);
      persistSessionCustomNames(state.sessionCustomNames);
    }
    function pruneSessionCustomName(tabKey) {
      if (!tabKey) return;
      if (!state.sessionCustomNames.delete(tabKey)) return;
      persistSessionCustomNames(state.sessionCustomNames);
    }
    function setWorkspaceCustomName(workspaceId, name) {
      if (!workspaceId) return;
      const ws = state.workspaces.find((w) => w.id === workspaceId);
      if (!ws) return;
      const sanitized = sanitizeCustomName(name);
      const prev = ws.customName ?? null;
      if (sanitized === prev) return;
      if (sanitized) {
        ws.customName = sanitized;
      } else {
        delete ws.customName;
      }
      actions.persistLayout();
      actions.renderTabBar();
    }
    function computeLiveDuplicateOrdinals() {
      const groups = /* @__PURE__ */ new Map();
      for (const sid of state.sessionsOrder) {
        const tab = state.tabs.get(sid);
        if (!tab || tab.disposed) continue;
        if (state.sessionCustomNames.has(sid)) continue;
        if (normalizeOscTitle(tab.session.osc_title)) continue;
        const key = `${tab.hostId}::${tab.session.tool_kind || "shell"}::${pathBasename(tab.session.cwd)}`;
        let list = groups.get(key);
        if (!list) {
          list = [];
          groups.set(key, list);
        }
        list.push(sid);
      }
      const ordinals = /* @__PURE__ */ new Map();
      for (const list of groups.values()) {
        if (list.length < 2) continue;
        for (let i = 0; i < list.length; i++) {
          ordinals.set(list[i], i + 1);
        }
      }
      return ordinals;
    }
    function resolveSessionDisplayTitle(tabKey, duplicateOrdinals) {
      const tab = state.tabs.get(tabKey);
      if (!tab) {
        return {
          primary: "Shell",
          secondary: "",
          ordinal: "",
          source: "default",
          compact: "Shell",
          fullText: "Shell"
        };
      }
      const s = tab.session;
      const toolName = toolBadgeText(s.tool_kind);
      const dirName = pathBasename(s.cwd);
      const cwdLabel = (s.cwd || "").trim() || dirName;
      const customName = state.sessionCustomNames.get(tabKey);
      if (customName) {
        return {
          primary: customName,
          secondary: toolName,
          ordinal: "",
          source: "custom",
          compact: customName,
          fullText: cwdLabel ? `${customName} — ${toolName} (${cwdLabel})` : `${customName} — ${toolName}`
        };
      }
      const oscTitle = normalizeOscTitle(s.osc_title);
      if (oscTitle) {
        return {
          primary: oscTitle,
          secondary: toolName,
          ordinal: "",
          source: "osc",
          compact: oscTitle,
          fullText: cwdLabel ? `${oscTitle} — ${toolName} (${cwdLabel})` : `${oscTitle} — ${toolName}`
        };
      }
      const ordinals = duplicateOrdinals ?? computeLiveDuplicateOrdinals();
      const dupNum = ordinals.get(tabKey);
      const ordinal = dupNum !== void 0 ? `#${dupNum}` : "";
      const compact = dirName && dirName !== "/" ? dirName : toolName;
      const baseText = dirName ? `${toolName} ${dirName}` : toolName;
      return {
        primary: toolName,
        secondary: dirName,
        ordinal,
        source: "default",
        compact,
        fullText: ordinal ? `${baseText} ${ordinal}` : baseText
      };
    }
    function cancelInlineRename(restoreFocus = false) {
      if (!activeRename) {
        if (state.inlineRenameActive) {
          state.inlineRenameActive = false;
          if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync({ immediate: true });
          }
        }
        return false;
      }
      activeRename.cancel(restoreFocus, true);
      return true;
    }
    function ensureInlineRenameAlive() {
      if (!state.inlineRenameActive && !activeRename) return false;
      if (!activeRename) {
        state.inlineRenameActive = false;
        return true;
      }
      const { input } = activeRename;
      if (!input.isConnected || input.offsetParent === null) {
        activeRename.cancel(false, false);
        return true;
      }
      return false;
    }
    function isInlineRenameInside(container) {
      return Boolean(activeRename && container && container.contains(activeRename.input));
    }
    function getActiveInlineRenameTarget() {
      if (!activeRename) return null;
      return {
        targetSessionId: activeRename.targetSessionId,
        targetWorkspaceId: activeRename.targetWorkspaceId,
        slotIndex: activeRename.slotIndex
      };
    }
    function beginInlineRename(opts) {
      if (activeRename) {
        activeRename.cancel(false, false);
      }
      const {
        hiddenTargetEl,
        draggableAncestorEl,
        mountParentEl,
        insertBeforeEl,
        wrapClassName,
        withLeadingDot,
        targetSessionId,
        targetWorkspaceId,
        slotIndex,
        initialValue,
        placeholder,
        ariaLabel,
        onCommit
      } = opts;
      const prevDraggable = draggableAncestorEl ? draggableAncestorEl.draggable : false;
      if (draggableAncestorEl) {
        draggableAncestorEl.draggable = false;
        draggableAncestorEl.dataset.renaming = "true";
      }
      hiddenTargetEl.hidden = true;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "term-inline-rename";
      input.maxLength = MAX_SESSION_CUSTOM_NAME_LEN;
      input.value = initialValue;
      input.placeholder = placeholder;
      input.autocomplete = "off";
      input.spellcheck = false;
      input.setAttribute("aria-label", ariaLabel);
      let mountedEl = input;
      if (wrapClassName) {
        const wrap = document.createElement("span");
        wrap.className = wrapClassName;
        if (withLeadingDot) {
          const dot = document.createElement("span");
          dot.className = "term-tab-dot";
          dot.setAttribute("aria-hidden", "true");
          wrap.append(dot);
        }
        wrap.append(input);
        mountedEl = wrap;
      }
      if (insertBeforeEl && insertBeforeEl.parentNode === mountParentEl) {
        mountParentEl.insertBefore(mountedEl, insertBeforeEl);
      } else {
        mountParentEl.append(mountedEl);
      }
      let finished = false;
      let blurCausedByOtherTarget = false;
      const onDocPointerDown = (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        if (!target || mountedEl.contains(target)) return;
        const clickedSlot = target.closest(".term-slot");
        const clickedSlotIdx = clickedSlot ? Number(clickedSlot.dataset.slotIndex) : NaN;
        const clickedOtherSlot = Number.isInteger(clickedSlotIdx) && slotIndex !== void 0 && clickedSlotIdx !== slotIndex;
        if (clickedOtherSlot || Boolean(
          target.closest(
            ".term-pane, .xterm, .term-tab, button, a, input, select, textarea, [tabindex]"
          )
        )) {
          blurCausedByOtherTarget = true;
        }
      };
      document.addEventListener("pointerdown", onDocPointerDown, true);
      const finish = (commit, restoreTerminalFocus, syncNative = true) => {
        if (finished) return;
        finished = true;
        document.removeEventListener("pointerdown", onDocPointerDown, true);
        if (activeRename === renameRecord) {
          activeRename = null;
        }
        mountedEl.remove();
        hiddenTargetEl.hidden = false;
        if (draggableAncestorEl) {
          draggableAncestorEl.draggable = prevDraggable;
          delete draggableAncestorEl.dataset.renaming;
        }
        state.inlineRenameActive = false;
        if (commit) {
          const nextName = sanitizeCustomName(input.value);
          onCommit(nextName);
        }
        if (syncNative && actions.isNativeRendererActive()) {
          actions.scheduleNativeLayoutSync({ immediate: true });
        }
        if (restoreTerminalFocus && state.isPageVisible && state.activeSessionId) {
          actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
      };
      const renameRecord = {
        input,
        mountedEl,
        targetSessionId,
        targetWorkspaceId,
        slotIndex,
        cancel: (restoreFocus, syncNative = true) => {
          finish(false, restoreFocus, syncNative);
        }
      };
      activeRename = renameRecord;
      state.inlineRenameActive = true;
      if (actions.isNativeRendererActive()) {
        actions.sendNativeTerminalAction({ action: "unfocus" });
        actions.scheduleNativeLayoutSync({ immediate: true });
      }
      actions.requestGuestFrameFocus();
      const stopPointerEvent = (ev) => {
        ev.stopPropagation();
      };
      input.addEventListener("pointerdown", stopPointerEvent);
      input.addEventListener("mousedown", stopPointerEvent);
      input.addEventListener("click", stopPointerEvent);
      input.addEventListener("dblclick", stopPointerEvent);
      input.addEventListener("keydown", (ev) => {
        if ((ev.metaKey || ev.ctrlKey) && !ev.altKey && !ev.shiftKey && (ev.code === "KeyW" || ev.key.toLowerCase() === "w")) {
          ev.preventDefault();
          ev.stopPropagation();
          state.lastCloseShortcutAt = performance.now();
          finish(false, true);
          return;
        }
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === "Enter" || ev.key === "Tab") {
          ev.preventDefault();
          ev.stopPropagation();
          finish(true, true);
          return;
        }
        if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          finish(false, true);
          return;
        }
        ev.stopPropagation();
      });
      input.addEventListener("blur", (ev) => {
        const related = ev.relatedTarget instanceof HTMLElement ? ev.relatedTarget : null;
        const shouldRestoreFocus = related === null && !blurCausedByOtherTarget && document.hasFocus();
        finish(true, shouldRestoreFocus);
      });
      input.focus({ preventScroll: true });
      input.select();
    }
    actions.getSessionCustomName = getSessionCustomName;
    actions.setSessionCustomName = setSessionCustomName;
    actions.migrateSessionCustomName = migrateSessionCustomName;
    actions.pruneSessionCustomName = pruneSessionCustomName;
    actions.setWorkspaceCustomName = setWorkspaceCustomName;
    actions.computeLiveDuplicateOrdinals = computeLiveDuplicateOrdinals;
    actions.resolveSessionDisplayTitle = resolveSessionDisplayTitle;
    actions.beginInlineRename = beginInlineRename;
    actions.cancelInlineRename = cancelInlineRename;
    actions.ensureInlineRenameAlive = ensureInlineRenameAlive;
    actions.isInlineRenameInside = isInlineRenameInside;
    actions.getActiveInlineRenameTarget = getActiveInlineRenameTarget;
  }

  // terminal/geometry.ts
  function registerGeometry(ctx) {
    const { dom, state, actions } = ctx;
    function currentPresetDef() {
      return LAYOUT_PRESET_MAP[state.layoutPreset];
    }
    function isMultiPane() {
      const def = currentPresetDef();
      return def.cols * def.rows > 1;
    }
    function slotCount() {
      const def = currentPresetDef();
      return def.cols * def.rows;
    }
    function hasCustomWeights() {
      const def = currentPresetDef();
      if (def.cols === 1 && def.rows === 1) return false;
      const eqCol = 1 / def.cols;
      const eqRow = 1 / def.rows;
      for (const w of state.colWeights) {
        if (Math.abs(w - eqCol) > 5e-3) return true;
      }
      for (const w of state.rowWeights) {
        if (Math.abs(w - eqRow) > 5e-3) return true;
      }
      return false;
    }
    function createWorkspaceTab(initialSessionId = null) {
      const existingIds = new Set(state.workspaces.map((w) => w.id));
      let id = `ws-${state.nextWorkspaceSeq++}`;
      while (existingIds.has(id)) {
        id = `ws-${state.nextWorkspaceSeq++}`;
      }
      return {
        id,
        layoutPreset: "1x1",
        slotSessionIds: [initialSessionId ?? null],
        focusedSlotIndex: 0,
        zoomedSlotIndex: null,
        collapsedSlots: [],
        colWeights: [1],
        rowWeights: [1]
      };
    }
    function workspaceSessionIds(ws) {
      const ids = [];
      const seen = /* @__PURE__ */ new Set();
      for (const sid of ws.slotSessionIds) {
        if (sid && !seen.has(sid)) {
          seen.add(sid);
          ids.push(sid);
        }
      }
      return ids;
    }
    function findWorkspaceBySessionId(sessionId) {
      if (!sessionId) return null;
      for (const ws of state.workspaces) {
        if (ws.slotSessionIds.includes(sessionId)) {
          return ws;
        }
      }
      return null;
    }
    function loadWorkspaceIntoState(ws) {
      const preset = isLayoutPresetId(ws.layoutPreset) ? ws.layoutPreset : "1x1";
      const def = LAYOUT_PRESET_MAP[preset];
      const count = def.cols * def.rows;
      state.activeWorkspaceId = ws.id;
      state.layoutPreset = preset;
      state.colWeights = normalizeWeights(ws.colWeights, def.cols, MIN_COL_WEIGHT);
      state.rowWeights = normalizeWeights(ws.rowWeights, def.rows, MIN_ROW_WEIGHT);
      state.slotSessionIds = Array.from({ length: count }, (_, i) => ws.slotSessionIds[i] ?? null);
      state.focusedSlotIndex = clampNumber(
        Number.isInteger(ws.focusedSlotIndex) ? ws.focusedSlotIndex : 0,
        0,
        Math.max(0, count - 1)
      );
      state.zoomedSlotIndex = count > 1 && typeof ws.zoomedSlotIndex === "number" && Number.isInteger(ws.zoomedSlotIndex) && ws.zoomedSlotIndex >= 0 && ws.zoomedSlotIndex < count ? ws.zoomedSlotIndex : null;
      const nextCollapsed = /* @__PURE__ */ new Set();
      if (count > 1 && Array.isArray(ws.collapsedSlots)) {
        for (const idx of ws.collapsedSlots) {
          if (Number.isInteger(idx) && idx >= 0 && idx < count) {
            nextCollapsed.add(idx);
          }
        }
      }
      if (nextCollapsed.size >= count) {
        nextCollapsed.clear();
      }
      state.collapsedSlots = nextCollapsed;
    }
    function syncActiveWorkspaceFromState() {
      if (state.workspaces.length === 0) {
        const hasOccupied = state.slotSessionIds.some((sid) => Boolean(sid));
        if (!hasOccupied && state.sessionsOrder.length === 0) {
          state.activeWorkspaceId = null;
          return null;
        }
        const created = createWorkspaceTab(null);
        state.workspaces.push(created);
        state.activeWorkspaceId = created.id;
      }
      let activeWs = state.activeWorkspaceId ? state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? null : null;
      if (!activeWs) {
        activeWs = state.workspaces[0] ?? null;
        state.activeWorkspaceId = activeWs ? activeWs.id : null;
      }
      if (!activeWs) return null;
      const def = currentPresetDef();
      const count = def.cols * def.rows;
      activeWs.layoutPreset = state.layoutPreset;
      activeWs.slotSessionIds = Array.from({ length: count }, (_, i) => state.slotSessionIds[i] ?? null);
      activeWs.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, Math.max(0, count - 1));
      activeWs.zoomedSlotIndex = count > 1 && state.zoomedSlotIndex !== null && state.zoomedSlotIndex >= 0 && state.zoomedSlotIndex < count ? state.zoomedSlotIndex : null;
      activeWs.collapsedSlots = count > 1 ? [...state.collapsedSlots].filter((i) => Number.isInteger(i) && i >= 0 && i < count).sort((a, b) => a - b) : [];
      activeWs.colWeights = [...state.colWeights];
      activeWs.rowWeights = [...state.rowWeights];
      return activeWs;
    }
    function compactWorkspaceLayout(ws, preferredFocusSessionId = null) {
      const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
      const curCount = def.cols * def.rows;
      const surviving = [];
      const seen = /* @__PURE__ */ new Set();
      for (const sid of ws.slotSessionIds) {
        if (sid && state.tabs.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          surviving.push(sid);
        }
      }
      const prevFocusedSid = ws.slotSessionIds[ws.focusedSlotIndex] ?? null;
      const focusCandidate = preferredFocusSessionId && surviving.includes(preferredFocusSessionId) ? preferredFocusSessionId : prevFocusedSid && surviving.includes(prevFocusedSid) ? prevFocusedSid : null;
      if (curCount <= 1) {
        ws.layoutPreset = "1x1";
        ws.colWeights = [1];
        ws.rowWeights = [1];
        ws.slotSessionIds = [surviving[0] ?? null];
        ws.focusedSlotIndex = 0;
        ws.zoomedSlotIndex = null;
        ws.collapsedSlots = [];
        return;
      }
      const targetPreset = smallestPresetForSessionCount(surviving.length, ws.layoutPreset);
      if (targetPreset !== ws.layoutPreset || surviving.length === 0) {
        const nextDef = LAYOUT_PRESET_MAP[targetPreset];
        const nextCount = nextDef.cols * nextDef.rows;
        ws.layoutPreset = targetPreset;
        ws.colWeights = equalWeights(nextDef.cols);
        ws.rowWeights = equalWeights(nextDef.rows);
        ws.slotSessionIds = Array.from({ length: nextCount }, (_, i) => surviving[i] ?? null);
        ws.zoomedSlotIndex = null;
        ws.collapsedSlots = [];
        if (focusCandidate && ws.slotSessionIds.includes(focusCandidate)) {
          ws.focusedSlotIndex = ws.slotSessionIds.indexOf(focusCandidate);
        } else {
          ws.focusedSlotIndex = 0;
        }
        return;
      }
      if (ws.zoomedSlotIndex !== null && !ws.slotSessionIds[ws.zoomedSlotIndex]) {
        ws.zoomedSlotIndex = null;
      }
      if (!ws.slotSessionIds[ws.focusedSlotIndex]) {
        const firstOccupied = ws.slotSessionIds.findIndex((sid) => Boolean(sid && state.tabs.has(sid)));
        ws.focusedSlotIndex = firstOccupied >= 0 ? firstOccupied : 0;
        ws.collapsedSlots = ws.collapsedSlots.filter((i) => i !== ws.focusedSlotIndex);
      }
    }
    function resetLiveStateToSingleEmpty() {
      state.layoutPreset = "1x1";
      state.colWeights = [1];
      state.rowWeights = [1];
      state.slotSessionIds = [null];
      state.focusedSlotIndex = 0;
      state.zoomedSlotIndex = null;
      state.collapsedSlots.clear();
    }
    function sanitizeLoadedWorkspace(raw, seenWorkspaceIds, seenSessionIds) {
      if (!raw || typeof raw !== "object") return null;
      const rec = raw;
      const preset = isLayoutPresetId(rec.layoutPreset) ? rec.layoutPreset : "1x1";
      const def = LAYOUT_PRESET_MAP[preset];
      const count = def.cols * def.rows;
      let id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : "";
      if (!id || seenWorkspaceIds.has(id)) {
        id = `ws-${state.nextWorkspaceSeq++}`;
        while (seenWorkspaceIds.has(id)) {
          id = `ws-${state.nextWorkspaceSeq++}`;
        }
      } else {
        const m = /^ws-(\d+)$/.exec(id);
        if (m) {
          const parsedNum = Number.parseInt(m[1], 10);
          if (Number.isFinite(parsedNum) && parsedNum >= state.nextWorkspaceSeq) {
            state.nextWorkspaceSeq = parsedNum + 1;
          }
        }
      }
      seenWorkspaceIds.add(id);
      const rawSlots = Array.isArray(rec.slotSessionIds) ? rec.slotSessionIds : [];
      const slotSessionIds = Array.from({ length: count }, (_, i) => {
        const val = rawSlots[i];
        if (typeof val === "string" && val.trim() && !seenSessionIds.has(val)) {
          seenSessionIds.add(val);
          return val;
        }
        return null;
      });
      const colWeights = normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT);
      const rowWeights = normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT);
      const focusedSlotIndex = clampNumber(
        typeof rec.focusedSlotIndex === "number" && Number.isFinite(rec.focusedSlotIndex) ? Math.floor(rec.focusedSlotIndex) : 0,
        0,
        Math.max(0, count - 1)
      );
      const zoomedSlotIndex = count > 1 && typeof rec.zoomedSlotIndex === "number" && Number.isInteger(rec.zoomedSlotIndex) && rec.zoomedSlotIndex >= 0 && rec.zoomedSlotIndex < count ? rec.zoomedSlotIndex : null;
      const collapsedSet = /* @__PURE__ */ new Set();
      if (count > 1 && Array.isArray(rec.collapsedSlots)) {
        for (const item of rec.collapsedSlots) {
          if (typeof item === "number" && Number.isInteger(item) && item >= 0 && item < count) {
            collapsedSet.add(item);
          }
        }
      }
      if (collapsedSet.size >= count) collapsedSet.clear();
      const customName = sanitizeCustomName(rec.customName);
      return {
        id,
        ...customName ? { customName } : {},
        layoutPreset: preset,
        slotSessionIds,
        focusedSlotIndex,
        zoomedSlotIndex,
        collapsedSlots: [...collapsedSet].sort((a, b) => a - b),
        colWeights,
        rowWeights
      };
    }
    function loadPersistedLayout() {
      try {
        const raw = localStorage.getItem(STORAGE_LAYOUT_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object") return;
        const rec = parsed;
        if (rec.version === 2 && Array.isArray(rec.workspaces)) {
          const seenWorkspaceIds = /* @__PURE__ */ new Set();
          const seenSessionIds2 = /* @__PURE__ */ new Set();
          const loaded = [];
          for (const item of rec.workspaces) {
            const ws = sanitizeLoadedWorkspace(item, seenWorkspaceIds, seenSessionIds2);
            if (ws) loaded.push(ws);
          }
          state.workspaces = loaded;
          state.legacyHydratePending = false;
          if (loaded.length > 0) {
            const wantedActive = typeof rec.activeWorkspaceId === "string" ? rec.activeWorkspaceId : null;
            const activeWs = wantedActive && loaded.find((w) => w.id === wantedActive) || loaded[0];
            loadWorkspaceIntoState(activeWs);
          } else {
            state.activeWorkspaceId = null;
            resetLiveStateToSingleEmpty();
          }
          return;
        }
        const preset = isLayoutPresetId(rec.preset) ? rec.preset : "1x1";
        const def = LAYOUT_PRESET_MAP[preset];
        const count = def.cols * def.rows;
        const rawSlots = Array.isArray(rec.slotSessionIds) ? rec.slotSessionIds : [];
        const seenSessionIds = /* @__PURE__ */ new Set();
        const slotSessionIds = Array.from({ length: count }, (_, i) => {
          const val = rawSlots[i];
          if (typeof val === "string" && val.trim() && !seenSessionIds.has(val)) {
            seenSessionIds.add(val);
            return val;
          }
          return null;
        });
        const migrated = {
          id: `ws-${state.nextWorkspaceSeq++}`,
          layoutPreset: preset,
          slotSessionIds,
          focusedSlotIndex: 0,
          zoomedSlotIndex: null,
          collapsedSlots: [],
          colWeights: normalizeWeights(rec.colWeights, def.cols, MIN_COL_WEIGHT),
          rowWeights: normalizeWeights(rec.rowWeights, def.rows, MIN_ROW_WEIGHT)
        };
        state.workspaces = [migrated];
        state.legacyHydratePending = slotSessionIds.every((s) => !s);
        loadWorkspaceIntoState(migrated);
      } catch {
        state.workspaces = [];
        state.activeWorkspaceId = null;
        state.legacyHydratePending = false;
        resetLiveStateToSingleEmpty();
      }
    }
    function persistLayout() {
      try {
        if (state.activeWorkspaceId) {
          syncActiveWorkspaceFromState();
        }
        const payload = {
          version: 2,
          activeWorkspaceId: state.activeWorkspaceId,
          workspaces: state.workspaces.map((ws) => ({
            id: ws.id,
            ...ws.customName ? { customName: ws.customName } : {},
            layoutPreset: ws.layoutPreset,
            slotSessionIds: [...ws.slotSessionIds],
            focusedSlotIndex: ws.focusedSlotIndex,
            zoomedSlotIndex: ws.zoomedSlotIndex,
            collapsedSlots: [...ws.collapsedSlots],
            colWeights: ws.colWeights.map((w) => Number(w.toFixed(6))),
            rowWeights: ws.rowWeights.map((w) => Number(w.toFixed(6)))
          }))
        };
        localStorage.setItem(STORAGE_LAYOUT_KEY, JSON.stringify(payload));
      } catch {
      }
      actions.saveWorkspaceSnapshot?.();
    }
    function isSessionInGrid(id) {
      if (!id) return false;
      return state.slotSessionIds.includes(id);
    }
    function isColumnCollapsed(col) {
      const def = currentPresetDef();
      if (def.cols <= 1 || state.zoomedSlotIndex !== null) return false;
      for (let r = 0; r < def.rows; r++) {
        if (!state.collapsedSlots.has(r * def.cols + col)) return false;
      }
      return true;
    }
    function isRowCollapsed(row) {
      const def = currentPresetDef();
      if (def.rows <= 1 || state.zoomedSlotIndex !== null) return false;
      for (let c = 0; c < def.cols; c++) {
        if (!state.collapsedSlots.has(row * def.cols + c)) return false;
      }
      return true;
    }
    function canCollapseSlot(slotIdx) {
      if (!isMultiPane() || state.zoomedSlotIndex !== null) return false;
      if (state.collapsedSlots.has(slotIdx)) return false;
      return slotCount() - state.collapsedSlots.size > 1;
    }
    function isTabDisplayed(id) {
      if (!id) return false;
      if (!isMultiPane()) {
        return state.slotSessionIds[0] === id;
      }
      if (state.zoomedSlotIndex !== null) {
        return state.slotSessionIds[state.zoomedSlotIndex] === id;
      }
      for (let i = 0; i < state.slotSessionIds.length; i++) {
        if (state.slotSessionIds[i] === id && !state.collapsedSlots.has(i)) {
          return true;
        }
      }
      return false;
    }
    function displayedSessionIds() {
      if (!isMultiPane()) {
        const sid = state.slotSessionIds[0];
        return sid && state.tabs.has(sid) ? [sid] : [];
      }
      if (state.zoomedSlotIndex !== null) {
        const sid = state.slotSessionIds[state.zoomedSlotIndex];
        return sid && state.tabs.has(sid) ? [sid] : [];
      }
      const ids = [];
      const seen = /* @__PURE__ */ new Set();
      for (let i = 0; i < state.slotSessionIds.length; i++) {
        if (state.collapsedSlots.has(i)) continue;
        const sid = state.slotSessionIds[i];
        if (sid && state.tabs.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          ids.push(sid);
        }
      }
      return ids;
    }
    function unassignedSessionIds() {
      const assigned = /* @__PURE__ */ new Set();
      for (const sid of state.slotSessionIds) {
        if (sid) assigned.add(sid);
      }
      return state.sessionsOrder.filter((sid) => state.tabs.has(sid) && !assigned.has(sid));
    }
    function getFocusedSessionIdForPreview() {
      const targetId = isMultiPane() ? state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? state.activeSessionId : state.activeSessionId ?? state.slotSessionIds[0] ?? null;
      return targetId && state.tabs.has(targetId) ? targetId : null;
    }
    function scrollFocusedToBottomForPreview() {
      const targetId = getFocusedSessionIdForPreview();
      const tab = targetId ? state.tabs.get(targetId) : null;
      if (!tab || tab.disposed) return;
      if (actions.isNativeRendererActive()) {
        actions.sendNativeTerminalAction({
          slotId: actions.getFocusedNativeSlotId() ?? void 0,
          sessionId: tab.id,
          action: "scroll_to_bottom"
        });
        return;
      }
      pinTabToBottom(tab);
    }
    function estimateCharCell() {
      const fallback = {
        width: state.currentTermFontSize * 0.6,
        height: Math.ceil(state.currentTermFontSize * TERM_LINE_HEIGHT)
      };
      try {
        const canvas = document.createElement("canvas");
        const ctx2d = canvas.getContext("2d");
        if (!ctx2d) return fallback;
        ctx2d.font = `${state.currentTermFontSize}px ${TERM_FONT_FAMILY}`;
        const measured = ctx2d.measureText("MMMMMMMMMM").width / 10;
        const width = measured > 4 && measured < 24 ? measured : fallback.width;
        return { width, height: fallback.height };
      } catch {
        return fallback;
      }
    }
    function estimateSize(targetSlotIndex) {
      const def = currentPresetDef();
      const isExplicitSlot = typeof targetSlotIndex === "number" || state.pendingTargetSlotIndex !== null;
      const multi = def.cols * def.rows > 1 && isExplicitSlot;
      const resolvedSlot = clampNumber(
        targetSlotIndex ?? state.pendingTargetSlotIndex ?? state.focusedSlotIndex,
        0,
        Math.max(0, def.cols * def.rows - 1)
      );
      if (!multi && !(def.cols * def.rows > 1)) {
        const active = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        if (active && !active.disposed && active.term && active.paneEl.offsetWidth >= 40 && active.paneEl.offsetHeight >= 40) {
          const proposed = active.fitAddon?.proposeDimensions();
          if (proposed && Number.isFinite(proposed.cols) && Number.isFinite(proposed.rows) && proposed.cols >= 20 && proposed.rows >= 8) {
            return {
              cols: Math.max(20, Math.min(300, Math.floor(proposed.cols))),
              rows: Math.max(8, Math.min(120, Math.floor(proposed.rows)))
            };
          }
          if (active.term.cols >= 20 && active.term.rows >= 8) {
            return { cols: active.term.cols, rows: active.term.rows };
          }
        }
      } else if (multi) {
        const slotNode = state.zoomedSlotIndex !== null ? state.slotNodes[state.zoomedSlotIndex] : state.slotNodes[resolvedSlot];
        if (slotNode && !slotNode.slotEl.hidden && slotNode.bodyEl.clientWidth >= 60 && slotNode.bodyEl.clientHeight >= 40) {
          const cell2 = estimateCharCell();
          const innerW2 = Math.max(80, slotNode.bodyEl.clientWidth - TERM_MULTIPANE_PAD_X);
          const innerH2 = Math.max(60, slotNode.bodyEl.clientHeight - TERM_MULTIPANE_PAD_Y);
          return {
            cols: Math.max(20, Math.min(300, Math.floor(innerW2 / cell2.width))),
            rows: Math.max(6, Math.min(120, Math.floor(innerH2 / cell2.height)))
          };
        }
      }
      let stageW = dom.stageEl.clientWidth;
      let stageH = dom.stageEl.clientHeight;
      if (stageW < 40 || stageH < 40) {
        const mainEl = dom.root.closest(".workspace-main") || null;
        const mainWidth = mainEl?.clientWidth || window.innerWidth || 1e3;
        stageW = Math.max(320, mainWidth);
        stageH = Math.max(240, (window.innerHeight || 720) - TERM_CHROME_HEIGHT);
      }
      const cell = estimateCharCell();
      const rightSafetyPx = Math.max(10, Math.ceil(cell.width) + 2);
      if (multi && state.zoomedSlotIndex === null) {
        const colIdx = resolvedSlot % def.cols;
        const rowIdx = Math.floor(resolvedSlot / def.cols);
        const colFrac = state.colWeights[colIdx] ?? 1 / def.cols;
        const rowFrac = state.rowWeights[rowIdx] ?? 1 / def.rows;
        const availW = Math.max(120, stageW - Math.max(0, def.cols - 1));
        const availH = Math.max(120, stageH - Math.max(0, def.rows - 1));
        const slotW = Math.max(MIN_PANE_WIDTH_PX, availW * colFrac);
        const slotH = Math.max(MIN_PANE_HEIGHT_PX, availH * rowFrac);
        const innerW2 = Math.max(80, slotW - TERM_MULTIPANE_PAD_X - rightSafetyPx);
        const innerH2 = Math.max(60, slotH - TERM_SLOT_HEAD_HEIGHT - TERM_MULTIPANE_PAD_Y);
        return {
          cols: Math.max(20, Math.min(300, Math.floor(innerW2 / cell.width))),
          rows: Math.max(6, Math.min(120, Math.floor(innerH2 / cell.height)))
        };
      }
      const padX = multi ? TERM_MULTIPANE_PAD_X : TERM_PANE_PAD_X;
      const padY = multi ? TERM_SLOT_HEAD_HEIGHT + TERM_MULTIPANE_PAD_Y : TERM_PANE_PAD_Y;
      const innerW = Math.max(160, stageW - padX - rightSafetyPx);
      const innerH = Math.max(120, stageH - padY);
      const cols = Math.max(40, Math.min(300, Math.floor(innerW / cell.width)));
      const rows = Math.max(12, Math.min(120, Math.floor(innerH / cell.height)));
      return { cols, rows };
    }
    function isTerminalAtBottom(term, toleranceLines = 2) {
      const buf = term?.buffer?.active;
      if (!buf) return true;
      return buf.baseY - buf.viewportY <= toleranceLines;
    }
    function isGeometrySuspended() {
      return dom.stageEl.dataset.resizing === "true" || dom.workspaceBodyEl?.dataset.previewAnimating === "true" || dom.workspaceBodyEl?.dataset.previewResizing === "true";
    }
    function captureDisplayedBottomState(forceFocusedBottom = false) {
      const focusedId = getFocusedSessionIdForPreview();
      for (const sid of displayedSessionIds()) {
        const tab = state.tabs.get(sid);
        if (!tab || tab.disposed || !tab.term) continue;
        const atBottom = isTerminalAtBottom(tab.term, 2);
        tab.wasAtBottomBeforeGeometry = atBottom || forceFocusedBottom && sid === focusedId;
        if (!tab.wasAtBottomBeforeGeometry && tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== dom.parkingEl) {
          const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
          if (viewportEl) {
            tab.savedScrollTop = viewportEl.scrollTop;
          }
        } else if (tab.wasAtBottomBeforeGeometry) {
          tab.savedScrollTop = null;
        }
      }
    }
    function syncScrollToBottomButton(tab, opts = {}) {
      if (!tab || tab.disposed) return;
      if (opts.clearNewOutput) {
        tab.scrollToBottomHasNewOutput = false;
      }
      const nativeActive = actions.isNativeRendererActive();
      const buf = tab.term?.buffer?.active;
      const isAlternate = buf?.type === "alternate";
      const atBottom = !buf || isTerminalAtBottom(tab.term, 2);
      if (nativeActive || !isAlternate && atBottom) {
        tab.scrollToBottomHasNewOutput = false;
      }
      const shouldShow = Boolean(!nativeActive && tab.term && !isAlternate && !atBottom);
      const hasNewOutput = shouldShow && tab.scrollToBottomHasNewOutput;
      if (tab.scrollToBottomVisible === shouldShow && tab.scrollToBottomRenderedNewOutput === hasNewOutput) {
        return;
      }
      tab.scrollToBottomVisible = shouldShow;
      tab.scrollToBottomRenderedNewOutput = hasNewOutput;
      const btn = tab.scrollToBottomBtn;
      btn.hidden = !shouldShow;
      btn.dataset.visible = String(shouldShow);
      btn.dataset.newOutput = String(hasNewOutput);
      const labelText = hasNewOutput ? "有新输出" : "回到底部";
      if (tab.scrollToBottomLabelEl.textContent !== labelText) {
        tab.scrollToBottomLabelEl.textContent = labelText;
      }
      const ariaLabel = hasNewOutput ? "有新输出，点击回到底部" : "回到底部";
      btn.setAttribute("aria-label", ariaLabel);
      btn.title = ariaLabel;
    }
    function pinTabToBottom(tab) {
      if (!tab || tab.disposed || !tab.term) return;
      tab.term.scrollToBottom();
      const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
      if (viewportEl) {
        const maxScrollTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
        if (maxScrollTop - viewportEl.scrollTop > 1) {
          viewportEl.scrollTop = maxScrollTop;
        }
      }
      syncScrollToBottomButton(tab, { clearNewOutput: true });
    }
    function applyPostGeometryPinAndFit(forceResize, forceFocusedBottom = false) {
      if (!state.isPageVisible) return;
      if (actions.isNativeRendererActive()) {
        actions.scheduleNativeLayoutSync({ immediate: true });
        return;
      }
      const focusedId = getFocusedSessionIdForPreview();
      const now = performance.now();
      const restoreScrollList = [];
      for (const sid of displayedSessionIds()) {
        const tab = state.tabs.get(sid);
        if (!tab || tab.disposed || !tab.term) continue;
        const shouldPin = tab.wasAtBottomBeforeGeometry || forceFocusedBottom && sid === focusedId || tab.savedScrollTop === null && isTerminalAtBottom(tab.term, 2);
        const savedTop = tab.savedScrollTop;
        tab.wasAtBottomBeforeGeometry = false;
        tab.savedScrollTop = null;
        if (shouldPin) {
          tab.pinBottomUntil = Math.max(tab.pinBottomUntil, now + PIN_BOTTOM_WINDOW_MS);
        } else if (savedTop !== null) {
          restoreScrollList.push({ tab, scrollTop: savedTop });
        }
      }
      fitVisibleTabs(forceResize, true);
      const restoreSavedScroll = () => {
        const ts = performance.now();
        for (const { tab, scrollTop } of restoreScrollList) {
          if (tab.disposed || !tab.term || tab.pinBottomUntil > ts) continue;
          const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
          if (viewportEl) {
            viewportEl.scrollTop = scrollTop;
          }
          const core = tab.term._core;
          core?.viewport?.syncScrollArea?.(true);
        }
      };
      const pinDisplayed = () => {
        const ts = performance.now();
        for (const sid of displayedSessionIds()) {
          const tab = state.tabs.get(sid);
          if (tab && !tab.disposed && tab.term && tab.pinBottomUntil > ts) {
            pinTabToBottom(tab);
          }
        }
      };
      const syncDisplayedScrollButtons = () => {
        for (const sid of displayedSessionIds()) {
          const tab = state.tabs.get(sid);
          if (tab && !tab.disposed) {
            syncScrollToBottomButton(tab);
          }
        }
      };
      pinDisplayed();
      restoreSavedScroll();
      syncDisplayedScrollButtons();
      requestAnimationFrame(() => {
        pinDisplayed();
        restoreSavedScroll();
        syncDisplayedScrollButtons();
      });
    }
    function fitTab(tab, sendResize = true, forceResize = false, opts = {}) {
      if (actions.isNativeRendererActive()) {
        actions.scheduleNativeLayoutSync();
        return;
      }
      if (!tab || tab.disposed || !tab.fitAddon || !tab.term || !tab.paneEl || !tab.paneInnerEl) return;
      if (tab.awaitingReplay) return;
      if (!state.isPageVisible || !isTabDisplayed(tab.id)) return;
      if (isGeometrySuspended()) return;
      if (tab.paneEl.offsetWidth < 40 || tab.paneEl.offsetHeight < 40) return;
      try {
        const innerRect = tab.paneInnerEl.getBoundingClientRect();
        if (innerRect.width < 40 || innerRect.height < 40) return;
        const shouldRedraw = Boolean(opts.redraw || tab.pendingRedrawOnFit) && tab.session.status === "running";
        if (!forceResize && !shouldRedraw && tab.lastInnerWidth > 0 && tab.lastInnerHeight > 0 && tab.lastFontSize === state.currentTermFontSize && Math.abs(innerRect.width - tab.lastInnerWidth) < 1 && Math.abs(innerRect.height - tab.lastInnerHeight) < 1 && tab.lastCols === tab.term.cols && tab.lastRows === tab.term.rows) {
          syncScrollToBottomButton(tab);
          return;
        }
        const proposed = tab.fitAddon.proposeDimensions();
        if (!proposed || !Number.isFinite(proposed.cols) || !Number.isFinite(proposed.rows)) return;
        let cols = Math.max(2, Math.floor(proposed.cols));
        const rows = Math.max(1, Math.floor(proposed.rows));
        const screenEl = tab.paneInnerEl.querySelector(".xterm-screen");
        const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
        const scrollbarWidth = viewportEl ? Math.max(0, viewportEl.offsetWidth - viewportEl.clientWidth) : 0;
        let exactCellWidth = 0;
        if (screenEl && tab.term.cols > 0) {
          const currentScreenWidth = screenEl.getBoundingClientRect().width;
          if (currentScreenWidth > 0) {
            exactCellWidth = currentScreenWidth / tab.term.cols;
          }
        }
        if (exactCellWidth <= 0) {
          exactCellWidth = estimateCharCell().width;
        }
        const rightSafetyPx = Math.max(10, Math.ceil(exactCellWidth) + 2) + scrollbarWidth;
        if (innerRect.width > rightSafetyPx && exactCellWidth > 0) {
          const maxFitCols = Math.max(2, Math.floor((innerRect.width - rightSafetyPx) / exactCellWidth));
          if (cols > maxFitCols) cols = maxFitCols;
        }
        const wasAtBottom = tab.wasAtBottomBeforeGeometry || tab.pinBottomUntil > performance.now() || isTerminalAtBottom(tab.term, 2);
        let didResize = false;
        if (tab.term.cols !== cols || tab.term.rows !== rows) {
          tab.term.resize(cols, rows);
          didResize = true;
        }
        if (screenEl && innerRect.width > rightSafetyPx) {
          for (let guard = 0; guard < 6 && cols > 2; guard++) {
            const screenRect = screenEl.getBoundingClientRect();
            if (screenRect.width <= 0 || screenRect.right <= innerRect.right - rightSafetyPx) {
              break;
            }
            cols -= 1;
            tab.term.resize(cols, rows);
            didResize = true;
          }
        }
        tab.lastInnerWidth = innerRect.width;
        tab.lastInnerHeight = innerRect.height;
        tab.lastFontSize = state.currentTermFontSize;
        if (didResize && wasAtBottom) {
          tab.pinBottomUntil = Math.max(tab.pinBottomUntil, performance.now() + PIN_BOTTOM_WINDOW_MS);
          pinTabToBottom(tab);
          requestAnimationFrame(() => {
            if (!tab.disposed && tab.term && tab.pinBottomUntil > performance.now()) {
              pinTabToBottom(tab);
            }
          });
        }
        const finalCols = tab.term.cols;
        const finalRows = tab.term.rows;
        const sizeChanged = finalCols !== tab.lastCols || finalRows !== tab.lastRows;
        if (sendResize && finalCols > 0 && finalRows > 0 && (forceResize || sizeChanged || shouldRedraw)) {
          const payload = shouldRedraw ? { type: "resize", cols: finalCols, rows: finalRows, redraw: true } : { type: "resize", cols: finalCols, rows: finalRows };
          if (actions.sendWsJson(tab, payload)) {
            tab.lastCols = finalCols;
            tab.lastRows = finalRows;
            tab.pendingRedrawOnFit = false;
          } else if (state.api && !state.remoteMode && !tab.hostDisconnected) {
            tab.lastCols = finalCols;
            tab.lastRows = finalRows;
            void state.api(
              apiPathForHost(
                tab.hostId,
                `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/resize`
              ),
              {
                cols: finalCols,
                rows: finalRows
              }
            ).catch(() => {
              if (tab.lastCols === finalCols && tab.lastRows === finalRows) {
                tab.lastCols = 0;
                tab.lastRows = 0;
              }
            });
          }
        }
        syncScrollToBottomButton(tab);
      } catch {
      }
    }
    function fitVisibleTabs(forceResize = false, sendResize = true) {
      if (actions.isNativeRendererActive()) {
        actions.scheduleNativeLayoutSync();
        return;
      }
      if (!state.isPageVisible || isGeometrySuspended()) return;
      for (const sid of displayedSessionIds()) {
        const tab = state.tabs.get(sid);
        if (tab) fitTab(tab, sendResize, forceResize);
      }
    }
    function scheduleFitVisible() {
      if (actions.isNativeRendererActive()) {
        actions.scheduleNativeLayoutSync();
        return;
      }
      if (isGeometrySuspended()) return;
      window.clearTimeout(state.resizeDebounceTimer);
      state.resizeDebounceTimer = window.setTimeout(() => {
        if (!isGeometrySuspended()) {
          fitVisibleTabs(false, true);
        }
      }, 70);
    }
    loadPersistedLayout();
    actions.createWorkspaceTab = createWorkspaceTab;
    actions.workspaceSessionIds = workspaceSessionIds;
    actions.findWorkspaceBySessionId = findWorkspaceBySessionId;
    actions.syncActiveWorkspaceFromState = syncActiveWorkspaceFromState;
    actions.loadWorkspaceIntoState = loadWorkspaceIntoState;
    actions.compactWorkspaceLayout = compactWorkspaceLayout;
    actions.currentPresetDef = currentPresetDef;
    actions.isMultiPane = isMultiPane;
    actions.slotCount = slotCount;
    actions.hasCustomWeights = hasCustomWeights;
    actions.loadPersistedLayout = loadPersistedLayout;
    actions.persistLayout = persistLayout;
    actions.isSessionInGrid = isSessionInGrid;
    actions.isColumnCollapsed = isColumnCollapsed;
    actions.isRowCollapsed = isRowCollapsed;
    actions.canCollapseSlot = canCollapseSlot;
    actions.isTabDisplayed = isTabDisplayed;
    actions.displayedSessionIds = displayedSessionIds;
    actions.unassignedSessionIds = unassignedSessionIds;
    actions.estimateCharCell = estimateCharCell;
    actions.estimateSize = estimateSize;
    actions.isTerminalAtBottom = isTerminalAtBottom;
    actions.isGeometrySuspended = isGeometrySuspended;
    actions.captureDisplayedBottomState = captureDisplayedBottomState;
    actions.pinTabToBottom = pinTabToBottom;
    actions.syncScrollToBottomButton = syncScrollToBottomButton;
    actions.applyPostGeometryPinAndFit = applyPostGeometryPinAndFit;
    actions.fitTab = fitTab;
    actions.fitVisibleTabs = fitVisibleTabs;
    actions.scheduleFitVisible = scheduleFitVisible;
    actions.getFocusedSessionIdForPreview = getFocusedSessionIdForPreview;
    actions.scrollFocusedToBottomForPreview = scrollFocusedToBottomForPreview;
  }

  // terminal/links.ts
  var TERMINAL_WEB_LINK_RE = /(https?|HTTPS?):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;
  function openTerminalExternalUrl(uri) {
    const trimmed = String(uri || "").trim();
    if (!/^https?:\/\//i.test(trimmed)) return;
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "open-external-url", url: trimmed }, "*");
    } else {
      window.open(trimmed, "_blank", "noopener,noreferrer");
    }
  }
  function isXtermMouseTrackingActive(term) {
    const core = term._core;
    if (core?.coreMouseService?.areMouseEventsActive) return true;
    if (term.modes?.mouseTrackingMode && term.modes.mouseTrackingMode !== "none") return true;
    return Boolean(term.element?.classList.contains("enable-mouse-events"));
  }
  function getBufferCoordsFromMouseEvent(term, paneInnerEl, ev) {
    const active = term.buffer?.active;
    if (!active || term.cols <= 0 || term.rows <= 0) return null;
    const core = term._core;
    const screenEl = core?.screenElement ?? paneInnerEl.querySelector(".xterm-screen");
    if (!screenEl) return null;
    const coords = core?._mouseService?.getCoords?.(ev, screenEl, term.cols, term.rows);
    let col0;
    let row0;
    if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
      col0 = Math.max(0, Math.min(term.cols - 1, coords[0] - 1));
      row0 = Math.max(0, Math.min(term.rows - 1, coords[1] - 1));
    } else {
      const rect = screenEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      col0 = Math.max(0, Math.min(term.cols - 1, Math.floor((ev.clientX - rect.left) / rect.width * term.cols)));
      row0 = Math.max(0, Math.min(term.rows - 1, Math.floor((ev.clientY - rect.top) / rect.height * term.rows)));
    }
    return { col: col0, bufferRow: active.viewportY + row0 };
  }
  function translateWrappedLine2(active, lineIdx, isFinal) {
    const line = active.getLine(lineIdx);
    if (!line) return "";
    if (isFinal) return line.translateToString(true);
    const nextLine = active.getLine(lineIdx + 1);
    if (nextLine?.isWrapped && line.length > 0) {
      const cell = active.getNullCell();
      line.getCell(line.length - 1, cell);
      if (cell.getChars() === "") {
        nextLine.getCell(0, cell);
        if (cell.getWidth() === 2) {
          return line.translateToString(false, 0, line.length - 1);
        }
      }
    }
    return line.translateToString(false);
  }
  function mapJoinedOffsetToBufferPos(term, startLine, startCol, offset, wrapAtLineEnd = false) {
    const active = term.buffer?.active;
    if (!active) return [-1, -1];
    const cell = active.getNullCell();
    let lineIdx = startLine;
    let col = startCol;
    let remaining = offset;
    while (remaining > 0) {
      const line = active.getLine(lineIdx);
      if (!line) return [-1, -1];
      for (let x = col; x < line.length; x++) {
        line.getCell(x, cell);
        const chars = cell.getChars();
        const width = cell.getWidth();
        if (width) {
          remaining -= chars.length || 1;
          if (x === line.length - 1 && chars === "") {
            const nextLine = active.getLine(lineIdx + 1);
            if (nextLine && nextLine.isWrapped) {
              nextLine.getCell(0, cell);
              if (cell.getWidth() === 2) remaining += 1;
            }
          }
        }
        if (remaining < 0) return [lineIdx, x];
        if (remaining === 0) {
          const nextCol = x + (width || 1);
          if (wrapAtLineEnd) {
            if (nextCol >= line.length) {
              if (active.getLine(lineIdx + 1)) {
                return [lineIdx + 1, 0];
              }
            } else if (nextCol === line.length - 1) {
              line.getCell(nextCol, cell);
              if (cell.getChars() === "") {
                const nextLine = active.getLine(lineIdx + 1);
                if (nextLine && nextLine.isWrapped) {
                  nextLine.getCell(0, cell);
                  if (cell.getWidth() === 2) {
                    return [lineIdx + 1, 0];
                  }
                }
              }
            }
          }
          return [lineIdx, nextCol];
        }
      }
      lineIdx += 1;
      col = 0;
    }
    return [lineIdx, col];
  }
  function isCellInRange(row, col, sRow, sCol, eRow, eCol) {
    if (row < sRow || row > eRow) return false;
    if (row === sRow && col < sCol) return false;
    if (row === eRow && col >= eCol) return false;
    return true;
  }
  function resolveTerminalLinkAtPointer(term, paneInnerEl, ev) {
    const pos = getBufferCoordsFromMouseEvent(term, paneInnerEl, ev);
    if (!pos) return null;
    const { col, bufferRow } = pos;
    const core = term._core;
    const active = term.buffer?.active;
    const rawLine = core?._bufferService?.buffer?.lines?.get?.(bufferRow);
    const cellData = active?.getNullCell?.();
    if (rawLine?.loadCell && cellData) {
      rawLine.loadCell(col, cellData);
      const urlId = cellData.hasExtendedAttrs?.() ? cellData.extended?.urlId : 0;
      if (urlId) {
        const uri = core?._oscLinkService?.getLinkData?.(urlId)?.uri?.trim();
        if (uri) {
          if (/^https?:\/\//i.test(uri)) {
            return { kind: "url", target: uri };
          }
          if (/^file:/i.test(uri)) {
            const localPath = decodeLocalFileUri(uri);
            return localPath ? { kind: "file", target: localPath } : null;
          }
        }
      }
    }
    const curLine = active?.getLine(bufferRow);
    if (!active || !curLine) return null;
    const lines = [];
    let startLine = bufferRow;
    const nextAfterCur = active.getLine(bufferRow + 1);
    const curHasWrappedNext = Boolean(nextAfterCur?.isWrapped);
    const curText = translateWrappedLine2(active, bufferRow, !curHasWrappedNext);
    if (curLine.isWrapped && curText[0] !== " ") {
      let up = bufferRow;
      let budget2 = 0;
      let prev = active.getLine(--up);
      while (prev && budget2 < 2048) {
        const s = translateWrappedLine2(active, up, false);
        budget2 += s.length;
        lines.push(s);
        startLine = up;
        if (!prev.isWrapped || s.includes(" ")) break;
        prev = active.getLine(--up);
      }
      lines.reverse();
    }
    lines.push(curText);
    let down = bufferRow + 1;
    let budget = 0;
    let next = active.getLine(down);
    while (next && next.isWrapped && budget < 2048) {
      const nextAfter = active.getLine(down + 1);
      const isFinal = !(nextAfter && nextAfter.isWrapped);
      const s = translateWrappedLine2(active, down, isFinal);
      budget += s.length;
      lines.push(s);
      if (s.includes(" ")) break;
      down += 1;
      next = nextAfter;
    }
    const joined = lines.join("");
    TERMINAL_WEB_LINK_RE.lastIndex = 0;
    let urlMatch;
    while ((urlMatch = TERMINAL_WEB_LINK_RE.exec(joined)) !== null) {
      const uri = urlMatch[0];
      const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, urlMatch.index, true);
      const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, uri.length, false);
      if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
        return { kind: "url", target: uri };
      }
    }
    for (const item of detectTerminalFilePaths(joined)) {
      const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, item.index, true);
      const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, item.length, false);
      if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
        return { kind: "file", target: item.path };
      }
    }
    return null;
  }
  function attachMouseTrackingLinkHandler(opts) {
    const { term, paneInnerEl, isMac, isDisposed, onFocusTerminal, onOpenUrl, onOpenFile, signal } = opts;
    let pendingCmdLink = null;
    let activeMouseUpHandler = null;
    const clearActiveMouseUp = () => {
      if (activeMouseUpHandler) {
        window.removeEventListener("mouseup", activeMouseUpHandler, true);
        activeMouseUpHandler = null;
      }
    };
    paneInnerEl.addEventListener("mousedown", (ev) => {
      clearActiveMouseUp();
      pendingCmdLink = null;
      if (ev.button !== 0 || ev.altKey) return;
      const isModClick = isMac ? ev.metaKey && !ev.ctrlKey : ev.ctrlKey && !ev.metaKey;
      if (!isModClick || !isXtermMouseTrackingActive(term)) return;
      const resolved = resolveTerminalLinkAtPointer(term, paneInnerEl, ev);
      if (!resolved) return;
      ev.preventDefault();
      ev.stopPropagation();
      onFocusTerminal();
      pendingCmdLink = { kind: resolved.kind, target: resolved.target, x: ev.clientX, y: ev.clientY };
      const onMouseUp = (upEv) => {
        clearActiveMouseUp();
        const pending = pendingCmdLink;
        pendingCmdLink = null;
        if (!pending || isDisposed()) return;
        if (Math.hypot(upEv.clientX - pending.x, upEv.clientY - pending.y) > 6) return;
        upEv.preventDefault();
        upEv.stopPropagation();
        if (pending.kind === "url") {
          onOpenUrl(pending.target);
        } else {
          onOpenFile(pending.target);
        }
      };
      activeMouseUpHandler = onMouseUp;
      window.addEventListener("mouseup", onMouseUp, { capture: true, signal });
    }, { capture: true, signal });
  }

  // terminal/native-bridge.ts
  var NATIVE_RENDERER_STORAGE_KEY = "modelcat_terminal_renderer_v1";
  var ALLOWED_NATIVE_HOST_ORIGINS = /* @__PURE__ */ new Set([
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "null"
  ]);
  var SHORTCUT_ACTIONS = /* @__PURE__ */ new Set([
    "new_terminal_tab",
    "quick_launch",
    "jump_palette",
    "clear_terminal",
    "toggle_zoom",
    "split_right",
    "split_down",
    "zoom_in",
    "zoom_out",
    "zoom_reset",
    "prev_tab",
    "next_tab"
  ]);
  function roundCoord(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.round(value * 100) / 100;
  }
  function normalizeRendererPref(raw) {
    if (raw === "native" || raw === "web") return raw;
    return null;
  }
  function readStoredRendererPref() {
    try {
      const stored = localStorage.getItem(NATIVE_RENDERER_STORAGE_KEY);
      if (stored === "web") return "web";
      if (stored === "native") return "native";
    } catch {
    }
    return "native";
  }
  function writeStoredRendererPref(pref) {
    try {
      localStorage.setItem(NATIVE_RENDERER_STORAGE_KEY, pref);
    } catch {
    }
  }
  function decodeBase64ToBytes(rawBase64) {
    const cleaned = rawBase64.replace(/^data:[^;]+;base64,/i, "").replace(/[\t\n\f\r ]+/g, "");
    if (!cleaned) return null;
    try {
      const binary = atob(cleaned);
      const buf = new ArrayBuffer(binary.length);
      const bytes = new Uint8Array(buf);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    } catch {
      return null;
    }
  }
  function parseSlotIndex(rawSlotId, rawSlotIndex) {
    if (typeof rawSlotIndex === "number" && Number.isInteger(rawSlotIndex) && rawSlotIndex >= 0) {
      return rawSlotIndex;
    }
    if (typeof rawSlotId === "number" && Number.isInteger(rawSlotId) && rawSlotId >= 0) {
      return rawSlotId;
    }
    if (typeof rawSlotId === "string") {
      const trimmed = rawSlotId.trim();
      const prefixed = /^slot-(\d+)$/.exec(trimmed);
      if (prefixed) return Number.parseInt(prefixed[1], 10);
      if (/^\d+$/.test(trimmed)) return Number.parseInt(trimmed, 10);
    }
    return -1;
  }
  function hasOpenPopoverElement() {
    try {
      return Boolean(document.querySelector("[popover]:popover-open"));
    } catch {
      return false;
    }
  }
  function registerNativeBridge(ctx) {
    const { dom, state, actions } = ctx;
    const qlCardEl = dom.qlOverlayEl?.querySelector(".term-ql-card") ?? null;
    const jpCardEl = dom.jumpPaletteEl?.querySelector(".term-jp-card") ?? null;
    let nativeSupported = false;
    let rendererPref = readStoredRendererPref();
    let nativeActive = false;
    let syncRafId = 0;
    let pendingForceSync = false;
    let lastSentSyncKey = "";
    let sessionActivitySyncTimer = 0;
    const observedSlotBodies = /* @__PURE__ */ new Set();
    let slotResizeObserver = null;
    function postToParent(message) {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === "function") {
        window.parent.postMessage(message, "*");
      }
    }
    function isNativeTerminalSupported() {
      return nativeSupported;
    }
    function getNativeRendererPreference() {
      return nativeSupported ? rendererPref : "web";
    }
    function isNativeRendererActive() {
      return nativeSupported && rendererPref === "native" && !state.remoteMode;
    }
    function getFocusedNativeSlotIndex() {
      if (!actions.isMultiPane()) return 0;
      if (state.zoomedSlotIndex !== null) return state.zoomedSlotIndex;
      return state.focusedSlotIndex;
    }
    function getFocusedNativeSlotId() {
      const idx = getFocusedNativeSlotIndex();
      const sid = state.slotSessionIds[idx] ?? null;
      if (!sid || !state.tabs.has(sid)) return null;
      return `slot-${idx}`;
    }
    function measureFloatingCutout(el) {
      if (!el || el.hidden) return null;
      const rect = el.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
        return null;
      }
      const padLeft = 10;
      const padRight = 10;
      const padTop = 6;
      const padBottom = 16;
      const x = roundCoord(Math.max(0, rect.left - padLeft));
      const y = roundCoord(Math.max(0, rect.top - padTop));
      const width = roundCoord(Math.max(0, rect.right + padRight - x));
      const height = roundCoord(Math.max(0, rect.bottom + padBottom - y));
      if (width < 4 || height < 4) return null;
      return { x, y, width, height, radius: 12 };
    }
    function measureModalCutout(el, radius = 12) {
      if (!el || el.hidden) return null;
      const rect = el.getBoundingClientRect();
      if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
        return null;
      }
      const x = Math.max(0, Math.floor(rect.left));
      const y = Math.max(0, Math.floor(rect.top));
      const width = Math.max(0, Math.ceil(rect.right) - x);
      const height = Math.max(0, Math.ceil(rect.bottom) - y);
      if (width < 4 || height < 4) return null;
      return { x, y, width, height, radius };
    }
    function hasUnmeasuredFloatingOverlay() {
      if (state.layoutMenuOpen && !measureFloatingCutout(dom.layoutMenuEl)) return true;
      if (state.newShellMenuOpen && !measureFloatingCutout(dom.newShellMenuEl)) return true;
      if (state.proxyPopoverOpen && !measureFloatingCutout(dom.proxyPopoverEl)) return true;
      if (state.quickLaunchOpen && !measureModalCutout(qlCardEl, 12)) return true;
      if (state.jumpPaletteOpen && !measureModalCutout(jpCardEl, 12)) return true;
      return false;
    }
    function collectOverlayCutouts() {
      const cutouts = [];
      if (state.layoutMenuOpen) {
        const c = measureFloatingCutout(dom.layoutMenuEl);
        if (c) cutouts.push(c);
      }
      if (state.newShellMenuOpen) {
        const c = measureFloatingCutout(dom.newShellMenuEl);
        if (c) cutouts.push(c);
      }
      if (state.proxyPopoverOpen) {
        const c = measureFloatingCutout(dom.proxyPopoverEl);
        if (c) cutouts.push(c);
      }
      if (state.quickLaunchOpen) {
        const card = measureModalCutout(qlCardEl, 12);
        if (card) cutouts.push(card);
        if (dom.qlModelPanel && !dom.qlModelPanel.hidden) {
          const panel = measureModalCutout(dom.qlModelPanel, 10);
          if (panel) cutouts.push(panel);
        }
      }
      if (state.jumpPaletteOpen) {
        const card = measureModalCutout(jpCardEl, 12);
        if (card) cutouts.push(card);
      }
      return cutouts;
    }
    function isNativeOverlayBlocked() {
      return Boolean(
        !state.isPageVisible || document.hidden || document.documentElement.dataset.windowHidden === "true" || state.remoteMode || hasUnmeasuredFloatingOverlay() || state.previewController?.isLightboxOpen() || state.previewController?.isFullscreenOpen?.() || document.querySelector("dialog[open]") || dom.stageEl.dataset.imageDrop === "true" || hasOpenPopoverElement()
      );
    }
    function collectVisibleNativeSlots() {
      if (state.sessionsOrder.length === 0 || dom.stageEl.hidden) {
        return [];
      }
      const multi = actions.isMultiPane();
      const focusedSlotIdx = getFocusedNativeSlotIndex();
      const slots = [];
      for (const node of state.slotNodes) {
        if (!multi && node.index !== 0) continue;
        if (node.slotEl.hidden) continue;
        if (multi) {
          if (state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== node.index) continue;
          if (state.zoomedSlotIndex === null && state.collapsedSlots.has(node.index)) continue;
        }
        const sessionId = state.slotSessionIds[node.index] ?? null;
        if (!sessionId) continue;
        const tab = state.tabs.get(sessionId);
        if (!tab || tab.disposed || tab.hostDisconnected) continue;
        let rect = node.bodyEl.getBoundingClientRect();
        if (rect.width < 4 || rect.height < 4) {
          rect = tab.paneInnerEl.getBoundingClientRect();
        }
        if (rect.width < 4 || rect.height < 4) continue;
        slots.push({
          slotId: `slot-${node.index}`,
          hostId: tab.hostId,
          sessionId: tab.remoteSessionId,
          x: roundCoord(Math.max(0, rect.left)),
          y: roundCoord(Math.max(0, rect.top)),
          width: roundCoord(rect.width),
          height: roundCoord(rect.height),
          focused: node.index === focusedSlotIdx,
          visible: true
        });
      }
      return slots;
    }
    function collectActiveNativeSessions() {
      const refs = [];
      for (const tabKey of state.sessionsOrder) {
        const tab = state.tabs.get(tabKey);
        if (!tab || tab.disposed) continue;
        refs.push({
          hostId: tab.hostId,
          sessionId: tab.remoteSessionId
        });
      }
      return refs;
    }
    function collectNativeShortcutBindings() {
      const bindings = [];
      const cfg = state.shortcutsConfig?.bindings;
      if (!cfg) return bindings;
      for (const action of SHORTCUT_ACTION_IDS) {
        const b = cfg[action];
        if (!b || typeof b.key !== "string" || !b.key.trim()) continue;
        bindings.push({
          action,
          key: b.key.trim(),
          cmd: state.isMac ? Boolean(b.mod) : false,
          ctrl: state.isMac ? Boolean(b.ctrl) : Boolean(b.mod || b.ctrl),
          alt: Boolean(b.alt),
          shift: Boolean(b.shift)
        });
      }
      return bindings;
    }
    function flushNativeLayoutSync(force = false) {
      if (!isNativeRendererActive()) return;
      actions.ensureInlineRenameAlive?.();
      const overlayBlocked = isNativeOverlayBlocked();
      const overlayDimmed = !overlayBlocked && (state.quickLaunchOpen || state.jumpPaletteOpen);
      const overlayCutouts = overlayBlocked ? [] : collectOverlayCutouts();
      const liveResizing = Boolean(
        dom.workspaceBodyEl?.dataset.previewResizing === "true" || dom.stageEl.dataset.resizing === "true"
      );
      const payload = {
        enabled: true,
        overlayBlocked,
        overlayDimmed,
        suspendFocus: Boolean(state.inlineRenameActive),
        overlayCutouts,
        theme: isDarkThemeActive() ? "dark" : "light",
        fontSize: state.currentTermFontSize,
        liveResizing,
        slots: collectVisibleNativeSlots(),
        activeSessionIds: [...state.sessionsOrder],
        activeSessions: collectActiveNativeSessions(),
        shortcuts: collectNativeShortcutBindings()
      };
      const key = JSON.stringify(payload);
      if (!force && key === lastSentSyncKey) return;
      lastSentSyncKey = key;
      postToParent({ type: "native-terminal-sync", payload });
    }
    function scheduleNativeLayoutSync(opts = {}) {
      if (!isNativeRendererActive()) return;
      const blocked = isNativeOverlayBlocked();
      if (blocked || opts.immediate) {
        if (syncRafId) {
          cancelAnimationFrame(syncRafId);
          syncRafId = 0;
        }
        const force = Boolean(opts.force) || pendingForceSync;
        pendingForceSync = false;
        flushNativeLayoutSync(force);
        return;
      }
      if (opts.force) {
        pendingForceSync = true;
      }
      if (!syncRafId) {
        syncRafId = requestAnimationFrame(() => {
          syncRafId = 0;
          const force = pendingForceSync;
          pendingForceSync = false;
          flushNativeLayoutSync(force);
        });
      }
    }
    function focusNativeSlot(slotIdx) {
      actions.ensureInlineRenameAlive?.();
      if (!isNativeRendererActive() || isNativeOverlayBlocked() || state.inlineRenameActive || state.quickLaunchOpen || state.jumpPaletteOpen || collectOverlayCutouts().length > 0) return;
      if (slotIdx < 0 || slotIdx >= state.slotSessionIds.length) return;
      const sid = state.slotSessionIds[slotIdx];
      const tab = sid ? state.tabs.get(sid) : null;
      if (!tab) return;
      postToParent({
        type: "native-terminal-focus",
        slotId: `slot-${slotIdx}`,
        hostId: tab.hostId,
        sessionId: tab.remoteSessionId
      });
    }
    function sendNativeTerminalAction(payload) {
      if (!isNativeRendererActive()) return false;
      let outgoing = payload;
      if (payload.sessionId) {
        const tab = state.tabs.get(payload.sessionId);
        if (tab) {
          outgoing = {
            ...payload,
            hostId: tab.hostId,
            sessionId: tab.remoteSessionId
          };
        } else if (!payload.hostId) {
          const parsed = parseTabKey(payload.sessionId);
          outgoing = {
            ...payload,
            hostId: parsed.hostId,
            sessionId: parsed.sessionId
          };
        }
      }
      postToParent({
        type: "native-terminal-action",
        payload: outgoing
      });
      return true;
    }
    function detachNativeTerminals() {
      if (syncRafId) {
        cancelAnimationFrame(syncRafId);
        syncRafId = 0;
      }
      pendingForceSync = false;
      lastSentSyncKey = "";
      postToParent({ type: "native-terminal-detach-all" });
    }
    function observeNativeSlotBodies() {
      if (!slotResizeObserver) return;
      const activeBodies = new Set(state.slotNodes.map((n) => n.bodyEl));
      for (const el of Array.from(observedSlotBodies)) {
        if (!activeBodies.has(el)) {
          slotResizeObserver.unobserve(el);
          observedSlotBodies.delete(el);
        }
      }
      for (const el of activeBodies) {
        if (!observedSlotBodies.has(el)) {
          slotResizeObserver.observe(el);
          observedSlotBodies.add(el);
        }
      }
    }
    function reconcileNativeRendererMode() {
      const nextActive = isNativeRendererActive();
      if (nextActive) {
        dom.stageEl.dataset.nativeRenderer = "true";
        dom.root.dataset.nativeRenderer = "true";
        if (document.body) document.body.dataset.nativeTerminal = "true";
      } else {
        delete dom.stageEl.dataset.nativeRenderer;
        delete dom.root.dataset.nativeRenderer;
        if (document.body) delete document.body.dataset.nativeTerminal;
      }
      actions.syncAttentionToastPlacement?.();
      actions.renderLayoutMenuState?.();
      actions.syncWebFpsHud?.();
      if (nextActive === nativeActive) {
        if (nextActive) {
          observeNativeSlotBodies();
          scheduleNativeLayoutSync({ immediate: true });
        }
        return;
      }
      nativeActive = nextActive;
      for (const tab of state.tabs.values()) {
        actions.syncScrollToBottomButton?.(tab, nextActive ? { clearNewOutput: true } : void 0);
      }
      if (nextActive) {
        window.clearTimeout(state.resizeDebounceTimer);
        state.resizeDebounceTimer = 0;
        actions.syncTabStreams();
        observeNativeSlotBodies();
        scheduleNativeLayoutSync({ immediate: true, force: true });
        if (state.isPageVisible && !isNativeOverlayBlocked()) {
          const focusedIdx = getFocusedNativeSlotIndex();
          if (state.slotSessionIds[focusedIdx]) {
            focusNativeSlot(focusedIdx);
          }
        }
      } else {
        detachNativeTerminals();
        actions.syncTabStreams();
        if (state.isPageVisible) {
          requestAnimationFrame(() => {
            actions.fitVisibleTabs(true, true);
            if (state.activeSessionId && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
              actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
          });
        }
      }
    }
    function setNativeTerminalCapability(supported, incomingPref, incomingShowFpsHud) {
      nativeSupported = Boolean(supported);
      const normalized = normalizeRendererPref(incomingPref);
      if (normalized) {
        rendererPref = normalized;
        writeStoredRendererPref(normalized);
      }
      if (typeof incomingShowFpsHud === "boolean") {
        actions.setTerminalFpsHudEnabled?.(incomingShowFpsHud);
      }
      reconcileNativeRendererMode();
    }
    function setNativeRendererPreference(rawPref, opts = {}) {
      const next = normalizeRendererPref(rawPref);
      if (!next) return;
      rendererPref = next;
      writeStoredRendererPref(next);
      if (opts.notifyHost !== false) {
        postToParent({
          type: "native-terminal-renderer-pref",
          renderer: next
        });
      }
      reconcileNativeRendererMode();
    }
    function scheduleSessionActivitySync() {
      if (sessionActivitySyncTimer) return;
      sessionActivitySyncTimer = window.setTimeout(() => {
        sessionActivitySyncTimer = 0;
        void actions.syncSessionsFromServer(true);
      }, 200);
    }
    function resolveEventTabKey(ev) {
      const rawSessionId = typeof ev.sessionId === "string" ? ev.sessionId : typeof ev.session_id === "string" ? ev.session_id : "";
      if (!rawSessionId) return "";
      const rawHost = ev.hostId ?? ev.host_id;
      if (typeof rawHost === "string" && rawHost.trim()) {
        const key = makeTabKey(normalizeHostId(rawHost), rawSessionId);
        if (state.tabs.has(key)) return key;
        return key;
      }
      if (state.tabs.has(rawSessionId)) return rawSessionId;
      for (const tab of state.tabs.values()) {
        if (tab.remoteSessionId === rawSessionId) return tab.id;
      }
      return rawSessionId;
    }
    function handleNativeTerminalEvent(rawEvent) {
      if (!rawEvent || typeof rawEvent !== "object") return;
      const ev = rawEvent;
      const eventType = String(ev.type ?? ev.kind ?? "").trim();
      if (!eventType) return;
      switch (eventType) {
        case "slot_focused": {
          actions.closeLayoutMenu(false);
          actions.closeNewShellMenu(false);
          actions.closeProxyPopover(false);
          let slotIdx = parseSlotIndex(ev.slotId ?? ev.slot_id, ev.slotIndex ?? ev.slot_index);
          const resolvedTabKey = resolveEventTabKey(ev);
          if (slotIdx < 0 && resolvedTabKey) {
            slotIdx = state.slotSessionIds.indexOf(resolvedTabKey);
          }
          if (slotIdx >= 0 && slotIdx < actions.slotCount()) {
            actions.focusSlot(slotIdx, false);
          }
          const ackId = resolvedTabKey || (slotIdx >= 0 ? state.slotSessionIds[slotIdx] : null);
          if (ackId) {
            actions.acknowledgeSession(ackId);
          }
          return;
        }
        case "open_url": {
          const url = typeof ev.url === "string" ? ev.url : "";
          if (url) openTerminalExternalUrl(url);
          return;
        }
        case "open_file": {
          const filePath = typeof ev.path === "string" ? ev.path : typeof ev.filePath === "string" ? ev.filePath : typeof ev.file_path === "string" ? ev.file_path : "";
          if (!filePath) return;
          const resolvedTabKey = resolveEventTabKey(ev) || null;
          const resolvedSessionId = resolvedTabKey ?? actions.getFocusedSessionIdForPreview();
          const tab = resolvedSessionId ? state.tabs.get(resolvedSessionId) : null;
          void state.previewController?.openFilePath(filePath, tab?.session.cwd ?? null, {
            sessionId: resolvedSessionId,
            returnTab: "artifacts",
            recordArtifact: true
          });
          return;
        }
        case "shortcut": {
          const action = String(ev.action ?? ev.shortcut ?? "").trim();
          if (!action) return;
          const sessionId = resolveEventTabKey(ev) || void 0;
          if (action === "close_tab" || action === "close_pane" || action === "close_session") {
            if (!actions.closeTopOpenGuestDialog() && !actions.closeTransientOverlay()) {
              actions.closeFocusedSession();
            }
            return;
          }
          if (action === "new_tab") {
            actions.executeShortcutAction("new_terminal_tab", { sourceSessionId: sessionId });
            return;
          }
          if (action.startsWith("tab_number:")) {
            const tabIndex = Number.parseInt(action.slice("tab_number:".length), 10);
            if (Number.isInteger(tabIndex)) {
              actions.switchToTabByNumber(tabIndex);
            }
            return;
          }
          if (action === "tab_number" || action === "switch_tab_n") {
            const rawIdx = ev.tabIndex ?? ev.tab_index ?? ev.number ?? ev.index;
            const tabIndex = typeof rawIdx === "number" ? rawIdx : Number(rawIdx);
            if (Number.isInteger(tabIndex)) {
              actions.switchToTabByNumber(tabIndex);
            }
            return;
          }
          if (action.startsWith("pane_dir:")) {
            const rawDir = action.slice("pane_dir:".length).trim();
            if (rawDir === "left" || rawDir === "right" || rawDir === "up" || rawDir === "down") {
              actions.focusPaneInDirection(rawDir);
            }
            return;
          }
          if (action === "pane_dir" || action === "focus_pane_dir") {
            const rawDir = String(ev.dir ?? ev.direction ?? "").trim();
            if (rawDir === "left" || rawDir === "right" || rawDir === "up" || rawDir === "down") {
              actions.focusPaneInDirection(rawDir);
            }
            return;
          }
          if (action === "toggle_fps_hud") {
            actions.toggleTerminalFpsHud?.({ notifyHost: true });
            return;
          }
          if (action === "find") {
            const slotId = getFocusedNativeSlotId();
            sendNativeTerminalAction({
              slotId: slotId ?? void 0,
              sessionId: sessionId ?? actions.getFocusedSessionIdForPreview() ?? void 0,
              action: "find"
            });
            return;
          }
          if (SHORTCUT_ACTIONS.has(action)) {
            actions.executeShortcutAction(action, { sourceSessionId: sessionId });
          }
          return;
        }
        case "paste_image": {
          const targetTabKey = resolveEventTabKey(ev) || actions.getFocusedSessionIdForPreview() || null;
          const rawBase64 = typeof ev.base64 === "string" ? ev.base64 : typeof ev.pngBase64 === "string" ? ev.pngBase64 : typeof ev.dataBase64 === "string" ? ev.dataBase64 : typeof ev.data_base64 === "string" ? ev.data_base64 : "";
          if (rawBase64) {
            const bytes = decodeBase64ToBytes(rawBase64);
            if (!bytes || bytes.byteLength === 0) {
              state.notify("剪贴板图片解码失败", "error");
              return;
            }
            const rawMime = typeof ev.mime === "string" ? ev.mime.trim().toLowerCase() : "";
            const mime = rawMime.startsWith("image/") ? rawMime : "image/png";
            const rawName = typeof ev.fileName === "string" ? ev.fileName.trim() : typeof ev.file_name === "string" ? ev.file_name.trim() : "";
            const fileName = rawName || "clipboard-image.png";
            const file = new File([bytes], fileName, { type: mime });
            void state.previewController?.handleClipboardImageFile(file, { sessionId: targetTabKey });
            return;
          }
          const filePath = typeof ev.filePath === "string" ? ev.filePath.trim() : typeof ev.file_path === "string" ? ev.file_path.trim() : "";
          const alreadySent = Boolean(ev.alreadySent ?? ev.already_sent);
          if (filePath) {
            const targetHostId = targetTabKey ? parseTabKey(targetTabKey).hostId : normalizeHostId(ev.hostId ?? ev.host_id);
            if (alreadySent || targetHostId === "local") {
              return;
            }
            state.notify("远端主机无法直接读取本机临时图片路径，请拖入图片上传");
          }
          return;
        }
        case "paste_peek_action": {
          const action = typeof ev.action === "string" ? ev.action.trim().toLowerCase() : "";
          if (!action) return;
          const resolvedTabKey = resolveEventTabKey(ev) || null;
          const rawPeekId = ev.peekId ?? ev.peek_id;
          const peekId = typeof rawPeekId === "number" && Number.isFinite(rawPeekId) ? rawPeekId : void 0;
          state.previewController?.handleNativePastePeekAction?.(action, resolvedTabKey, peekId);
          return;
        }
        case "session_activity": {
          const resolvedTabKey = resolveEventTabKey(ev) || null;
          scheduleSessionActivitySync();
          state.previewController?.onNativeSessionActivity?.(resolvedTabKey);
          return;
        }
      }
    }
    if (typeof ResizeObserver !== "undefined") {
      slotResizeObserver = new ResizeObserver(() => {
        if (isNativeRendererActive()) {
          scheduleNativeLayoutSync();
        }
      });
      slotResizeObserver.observe(dom.stageEl);
      if (dom.layoutMenuEl) slotResizeObserver.observe(dom.layoutMenuEl);
      if (dom.newShellMenuEl) slotResizeObserver.observe(dom.newShellMenuEl);
      if (dom.proxyPopoverEl) slotResizeObserver.observe(dom.proxyPopoverEl);
      if (qlCardEl) slotResizeObserver.observe(qlCardEl);
      if (dom.qlModelPanel) slotResizeObserver.observe(dom.qlModelPanel);
      if (jpCardEl) slotResizeObserver.observe(jpCardEl);
    }
    if (typeof MutationObserver === "function") {
      const lightboxEl = document.getElementById("term-image-lightbox");
      if (lightboxEl) {
        new MutationObserver(() => {
          if (isNativeRendererActive()) {
            scheduleNativeLayoutSync({ immediate: true });
          }
        }).observe(lightboxEl, {
          attributes: true,
          attributeFilter: ["hidden"]
        });
      }
      const fileFullscreenEl = document.getElementById("term-file-fullscreen");
      if (fileFullscreenEl) {
        new MutationObserver(() => {
          if (isNativeRendererActive()) {
            scheduleNativeLayoutSync({ immediate: true });
          }
        }).observe(fileFullscreenEl, {
          attributes: true,
          attributeFilter: ["hidden"]
        });
      }
      if (document.body) {
        new MutationObserver((records) => {
          if (!isNativeRendererActive()) return;
          for (const rec of records) {
            if (rec.target instanceof HTMLDialogElement) {
              scheduleNativeLayoutSync({ immediate: true });
              return;
            }
          }
        }).observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["open"]
        });
      }
      new MutationObserver(() => {
        if (isNativeRendererActive()) {
          scheduleNativeLayoutSync({ immediate: true });
        }
      }).observe(dom.stageEl, {
        attributes: true,
        attributeFilter: ["data-image-drop"]
      });
    }
    window.addEventListener("resize", () => {
      if (isNativeRendererActive()) {
        scheduleNativeLayoutSync();
      }
    });
    window.addEventListener("message", (event) => {
      const isEmbeddedFrame = window.self !== window.top;
      if (isEmbeddedFrame) {
        if (event.source !== window.parent) return;
      } else if (event.source !== window && event.source !== window.parent) {
        return;
      }
      const originAllowed = ALLOWED_NATIVE_HOST_ORIGINS.has(event.origin) || event.origin === window.location.origin;
      if (!originAllowed) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "native-terminal-capability") {
        setNativeTerminalCapability(
          Boolean(msg.supported),
          normalizeRendererPref(msg.renderer) ?? void 0,
          typeof msg.showFpsHud === "boolean" ? msg.showFpsHud : void 0
        );
      } else if (msg.type === "native-terminal-renderer") {
        const next = normalizeRendererPref(msg.renderer);
        if (next) {
          setNativeRendererPreference(next, { notifyHost: false });
        }
      } else if (msg.type === "terminal-fps-hud") {
        actions.setTerminalFpsHudEnabled?.(Boolean(msg.enabled));
      } else if (msg.type === "native-terminal-event") {
        handleNativeTerminalEvent(msg.event);
      }
    });
    actions.isNativeTerminalSupported = isNativeTerminalSupported;
    actions.getNativeRendererPreference = getNativeRendererPreference;
    actions.isNativeRendererActive = isNativeRendererActive;
    actions.getFocusedNativeSlotId = getFocusedNativeSlotId;
    actions.isNativeOverlayBlocked = isNativeOverlayBlocked;
    actions.setNativeTerminalCapability = setNativeTerminalCapability;
    actions.setNativeRendererPreference = setNativeRendererPreference;
    actions.reconcileNativeRendererMode = reconcileNativeRendererMode;
    actions.observeNativeSlotBodies = observeNativeSlotBodies;
    actions.scheduleNativeLayoutSync = scheduleNativeLayoutSync;
    actions.focusNativeSlot = focusNativeSlot;
    actions.sendNativeTerminalAction = sendNativeTerminalAction;
    actions.detachNativeTerminals = detachNativeTerminals;
    actions.handleNativeTerminalEvent = handleNativeTerminalEvent;
  }

  // terminal/proxy-popover.ts
  function registerProxyPopover(ctx) {
    const { dom, state, actions } = ctx;
    function closeProxyPopover(restoreFocus = false) {
      if (!state.proxyPopoverOpen) return;
      state.proxyPopoverOpen = false;
      state.proxyPopoverSeq += 1;
      state.proxyPopoverLoading = false;
      const anchor = state.proxyPopoverAnchor;
      state.proxyPopoverSessionId = null;
      state.proxyPopoverAnchor = null;
      if (anchor) {
        anchor.setAttribute("aria-expanded", "false");
      }
      if (dom.proxyPopoverEl) {
        dom.proxyPopoverEl.hidden = true;
        dom.proxyPopoverEl.replaceChildren();
      }
      actions.scheduleNativeLayoutSync({ immediate: true });
      if (restoreFocus && anchor && document.contains(anchor)) {
        anchor.focus({ preventScroll: true });
      }
    }
    function positionProxyPopover() {
      if (!state.proxyPopoverOpen || !dom.proxyPopoverEl || !state.proxyPopoverAnchor) return;
      const rect = state.proxyPopoverAnchor.getBoundingClientRect();
      const margin = 8;
      const popRect = dom.proxyPopoverEl.getBoundingClientRect();
      const width = popRect.width || 248;
      const height = popRect.height || 120;
      let left = rect.left;
      if (left + width > window.innerWidth - margin) {
        left = Math.max(margin, rect.right - width);
      }
      left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
      let top = rect.bottom + 6;
      if (top + height > window.innerHeight - margin && rect.top - height - 6 >= margin) {
        top = rect.top - height - 6;
      }
      dom.proxyPopoverEl.style.left = `${Math.round(left)}px`;
      dom.proxyPopoverEl.style.top = `${Math.round(top)}px`;
    }
    function proxyUnavailableHint(status) {
      const reason = String(status?.egress_reason || "").trim().toLowerCase();
      if (reason === "quota_exhausted") {
        return "固定出口流量已用尽，请先在「固定出口」处理";
      }
      if (reason === "seat_expired") {
        return "固定出口已到期，请先在「固定出口」续费";
      }
      if (reason === "node_offline") {
        return "固定出口节点暂不可用，请先在「固定出口」检查";
      }
      return "固定出口未就绪，请先在「固定出口」启用";
    }
    function renderProxyPopover() {
      if (!state.proxyPopoverOpen || !dom.proxyPopoverEl || !state.proxyPopoverSessionId) return;
      const sid = state.proxyPopoverSessionId;
      const tab = state.tabs.get(sid);
      if (!tab) {
        closeProxyPopover(false);
        return;
      }
      const s = tab.session;
      const directLabel = tab.hostId === LOCAL_HOST_ID ? "本机直连" : "远端直连";
      dom.proxyPopoverEl.replaceChildren();
      const titleEl = document.createElement("div");
      titleEl.className = "term-proxy-popover-title";
      if (s.proxy_enabled) {
        const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : "";
        titleEl.textContent = region ? `当前会话：${region} 固定出口` : "当前会话：固定出口";
      } else {
        titleEl.textContent = `当前会话：${directLabel}`;
      }
      const noteEl = document.createElement("p");
      noteEl.className = "term-proxy-popover-note";
      noteEl.textContent = "仅重启当前终端会话，不影响其他终端";
      const actionsEl = document.createElement("div");
      actionsEl.className = "term-proxy-popover-actions";
      if (s.proxy_enabled) {
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "primary term-proxy-popover-btn";
        switchBtn.dataset.proxySwitchAction = "direct";
        switchBtn.textContent = `切换为${directLabel}并重启`;
        switchBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeProxyPopover(false);
          void actions.restartSession(sid, null, { proxyEnabled: false });
        });
        actionsEl.append(switchBtn);
      } else if (state.proxyPopoverLoading && !state.cachedProxyStatus) {
        const hintEl = document.createElement("p");
        hintEl.className = "term-proxy-popover-hint";
        hintEl.textContent = "正在检查固定出口状态…";
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "primary term-proxy-popover-btn";
        switchBtn.textContent = "切换为固定出口并重启";
        switchBtn.disabled = true;
        actionsEl.append(hintEl, switchBtn);
      } else if (isProxyStatusAvailable(state.cachedProxyStatus)) {
        const switchBtn = document.createElement("button");
        switchBtn.type = "button";
        switchBtn.className = "primary term-proxy-popover-btn";
        switchBtn.dataset.proxySwitchAction = "proxy";
        switchBtn.textContent = "切换为固定出口并重启";
        switchBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeProxyPopover(false);
          void actions.restartSession(sid, null, { proxyEnabled: true });
        });
        actionsEl.append(switchBtn);
      } else {
        const hintEl = document.createElement("p");
        hintEl.className = "term-proxy-popover-hint";
        hintEl.textContent = proxyUnavailableHint(state.cachedProxyStatus);
        const settingsLink = document.createElement("button");
        settingsLink.type = "button";
        settingsLink.className = "egress-inline-link term-proxy-popover-link";
        settingsLink.textContent = "前往设置 ›";
        settingsLink.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeProxyPopover(false);
          state.callbacks.openEgress?.();
        });
        actionsEl.append(hintEl, settingsLink);
      }
      dom.proxyPopoverEl.append(titleEl, noteEl, actionsEl);
      positionProxyPopover();
      actions.scheduleNativeLayoutSync({ immediate: true });
    }
    function openProxyPopover(sessionId, anchor) {
      if (state.remoteMode || !dom.proxyPopoverEl) return;
      if (!state.tabs.has(sessionId)) return;
      if (state.proxyPopoverOpen && state.proxyPopoverSessionId === sessionId && state.proxyPopoverAnchor === anchor) {
        closeProxyPopover(true);
        return;
      }
      actions.closeLayoutMenu(false);
      actions.closeNewShellMenu?.(false);
      if (state.proxyPopoverOpen && state.proxyPopoverAnchor && state.proxyPopoverAnchor !== anchor) {
        state.proxyPopoverAnchor.setAttribute("aria-expanded", "false");
      }
      state.proxyPopoverOpen = true;
      state.proxyPopoverSessionId = sessionId;
      state.proxyPopoverAnchor = anchor;
      const seq = ++state.proxyPopoverSeq;
      anchor.setAttribute("aria-expanded", "true");
      dom.proxyPopoverEl.hidden = false;
      const tab = state.tabs.get(sessionId);
      const needsStatusProbe = Boolean(tab && !tab.session.proxy_enabled && state.api);
      if (needsStatusProbe) {
        state.cachedProxyStatus = null;
      }
      state.proxyPopoverLoading = needsStatusProbe;
      renderProxyPopover();
      if (needsStatusProbe && tab && state.api) {
        void state.api(apiPathForHost(tab.hostId, "/api/terminal/proxy-status")).then((status) => {
          if (seq !== state.proxyPopoverSeq || !state.proxyPopoverOpen) return;
          state.cachedProxyStatus = status || null;
          state.proxyPopoverLoading = false;
          renderProxyPopover();
        }).catch(() => {
          if (seq !== state.proxyPopoverSeq || !state.proxyPopoverOpen) return;
          state.cachedProxyStatus = null;
          state.proxyPopoverLoading = false;
          renderProxyPopover();
        });
      }
    }
    document.addEventListener("click", (ev) => {
      if (!state.proxyPopoverOpen) return;
      const target = ev.target instanceof Node ? ev.target : null;
      if (target && (dom.proxyPopoverEl?.contains(target) || state.proxyPopoverAnchor?.contains(target))) {
        return;
      }
      closeProxyPopover(false);
    });
    const infoProxyBadgeEl = dom.infoProxyBadgeEl;
    infoProxyBadgeEl?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (state.activeSessionId) {
        openProxyPopover(state.activeSessionId, infoProxyBadgeEl);
      }
    });
    actions.openProxyPopover = openProxyPopover;
    actions.closeProxyPopover = closeProxyPopover;
  }

  // terminal/clipboard.ts
  var MAX_TERMINAL_CLIPBOARD_BYTES = 1024 * 1024;
  var MAX_OSC52_BASE64_CHARS = Math.ceil(MAX_TERMINAL_CLIPBOARD_BYTES / 3) * 4;
  var MAX_OSC52_RAW_PAYLOAD_CHARS = MAX_OSC52_BASE64_CHARS + 256 * 1024;
  var VALID_OSC52_TARGET_RE = /^[cps0-7]*$/;
  var STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
  function isSupportedOsc52Target(target) {
    if (target === "") return true;
    return VALID_OSC52_TARGET_RE.test(target) && target.includes("c");
  }
  function parseOsc52ClipboardWrite(data) {
    if (typeof data !== "string") return null;
    const sepIdx = data.indexOf(";");
    if (sepIdx === -1) return null;
    const target = data.slice(0, sepIdx);
    if (!isSupportedOsc52Target(target)) return null;
    const rawPayload = data.slice(sepIdx + 1);
    if (rawPayload.length === 0 || rawPayload.length > MAX_OSC52_RAW_PAYLOAD_CHARS) return null;
    const cleaned = rawPayload.replace(/[\t\n\f\r ]+/g, "");
    if (!cleaned || cleaned === "?") return null;
    if (cleaned.length > MAX_OSC52_BASE64_CHARS) return null;
    if (cleaned.length % 4 !== 0 || !STRICT_BASE64_RE.test(cleaned)) return null;
    const padding = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
    const expectedByteLen = cleaned.length / 4 * 3 - padding;
    if (expectedByteLen <= 0 || expectedByteLen > MAX_TERMINAL_CLIPBOARD_BYTES) return null;
    let binary;
    try {
      binary = globalThis.atob(cleaned);
    } catch {
      return null;
    }
    if (binary.length === 0 || binary.length > MAX_TERMINAL_CLIPBOARD_BYTES) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    if (!text || text.length > MAX_TERMINAL_CLIPBOARD_BYTES || utf8ByteLength(text) > MAX_TERMINAL_CLIPBOARD_BYTES) {
      return null;
    }
    return text;
  }
  function writeTerminalClipboard(text) {
    if (typeof text !== "string" || text.length === 0) return false;
    if (text.length > MAX_TERMINAL_CLIPBOARD_BYTES || utf8ByteLength(text) > MAX_TERMINAL_CLIPBOARD_BYTES) {
      return false;
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "terminal-clipboard-write", text }, "*");
      return true;
    }
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {
      });
      return true;
    }
    return false;
  }
  function registerOsc52ClipboardHandler(term, canWrite) {
    return term.parser?.registerOscHandler?.(52, (data) => {
      if (!canWrite()) return true;
      const text = parseOsc52ClipboardWrite(data);
      if (text !== null) {
        writeTerminalClipboard(text);
      }
      return true;
    });
  }

  // terminal/unicode.ts
  var TERMINAL_UNICODE_VERSION = "15-emoji";
  var KIND_NORMAL = 0;
  var KIND_KEYCAP_BASE = 1;
  var KIND_KEYCAP_VS16 = 2;
  var KIND_EMOJI_TEXT = 3;
  var KIND_EMOJI_MOD_BASE_TEXT = 4;
  var KIND_EMOJI_BASE = 5;
  var KIND_EMOJI_MOD_BASE = 6;
  var KIND_EMOJI_MODIFIER = 7;
  var KIND_REGIONAL_INDICATOR = 8;
  var KIND_EMOJI_ZWJ = 9;
  var MAX_CACHE_ENTRIES = 16384;
  var RE_EMOJI_PRESENTATION = new RegExp("^\\p{Emoji_Presentation}$", "u");
  var RE_EXTENDED_PICTOGRAPHIC = new RegExp("^\\p{Extended_Pictographic}$", "u");
  var RE_EMOJI_MODIFIER_BASE = new RegExp("^\\p{Emoji_Modifier_Base}$", "u");
  var RE_ZERO_WIDTH_FALLBACK = /^[\p{Mn}\p{Me}\p{Cf}]$/u;
  function extractWidth(props) {
    return props >> 1 & 3;
  }
  function extractCharKind(props) {
    return props >> 3;
  }
  function createPropertyValue(charKind, width, shouldJoin = false) {
    return (charKind & 16777215) << 3 | (width & 3) << 1 | (shouldJoin ? 1 : 0);
  }
  var PROP_ZERO = createPropertyValue(KIND_NORMAL, 0, false);
  var PROP_ASCII_1 = createPropertyValue(KIND_NORMAL, 1, false);
  var PROP_KEYCAP_BASE = createPropertyValue(KIND_KEYCAP_BASE, 1, false);
  function fallbackBaseWcwidth(cp) {
    if (cp < 32 || cp >= 127 && cp < 160) return 0;
    if (cp < 127) return 1;
    if (cp >= 4352 && cp <= 4447 || cp === 9001 || cp === 9002 || cp >= 11904 && cp <= 42191 && cp !== 12351 || cp >= 44032 && cp <= 55203 || cp >= 63744 && cp <= 64255 || cp >= 65040 && cp <= 65049 || cp >= 65072 && cp <= 65135 || cp >= 65280 && cp <= 65376 || cp >= 65504 && cp <= 65510 || cp >= 131072 && cp <= 196605 || cp >= 196608 && cp <= 262141) {
      return 2;
    }
    if (cp >= 55296 && cp <= 57343) return 1;
    if (cp <= 1114111 && RE_ZERO_WIDTH_FALLBACK.test(String.fromCodePoint(cp))) {
      return 0;
    }
    return 1;
  }
  function isEmojiJoinSourceKind(kind) {
    return kind === KIND_EMOJI_BASE || kind === KIND_EMOJI_MOD_BASE || kind === KIND_EMOJI_TEXT || kind === KIND_EMOJI_MOD_BASE_TEXT;
  }
  function createTerminalUnicodeProvider(baseProvider) {
    const safeBase = baseProvider && baseProvider.version !== TERMINAL_UNICODE_VERSION ? baseProvider : null;
    const cache = /* @__PURE__ */ new Map();
    function classify(cp) {
      const cached = cache.get(cp);
      if (cached !== void 0) return cached;
      let packed;
      if (cp < 0 || cp > 1114111 || cp >= 55296 && cp <= 57343) {
        packed = KIND_NORMAL << 2 | 1;
      } else {
        const rawBaseWidth = safeBase ? safeBase.wcwidth(cp) : fallbackBaseWcwidth(cp);
        const baseWidth = rawBaseWidth === 0 ? 0 : rawBaseWidth === 2 ? 2 : 1;
        if (baseWidth === 0) {
          packed = KIND_NORMAL << 2 | 0;
        } else if (cp >= 127462 && cp <= 127487) {
          packed = KIND_REGIONAL_INDICATOR << 2 | 2;
        } else if (cp >= 127995 && cp <= 127999) {
          packed = KIND_EMOJI_MODIFIER << 2 | 2;
        } else if (cp >= 19968 && cp <= 40959) {
          packed = KIND_NORMAL << 2 | 2;
        } else {
          const ch = String.fromCodePoint(cp);
          if (RE_EMOJI_PRESENTATION.test(ch)) {
            const kind = RE_EMOJI_MODIFIER_BASE.test(ch) ? KIND_EMOJI_MOD_BASE : KIND_EMOJI_BASE;
            packed = kind << 2 | 2;
          } else if (RE_EXTENDED_PICTOGRAPHIC.test(ch)) {
            if (baseWidth === 2) {
              packed = KIND_EMOJI_BASE << 2 | 2;
            } else {
              const kind = RE_EMOJI_MODIFIER_BASE.test(ch) ? KIND_EMOJI_MOD_BASE_TEXT : KIND_EMOJI_TEXT;
              packed = kind << 2 | 1;
            }
          } else {
            packed = KIND_NORMAL << 2 | baseWidth;
          }
        }
      }
      if (cache.size >= MAX_CACHE_ENTRIES) {
        cache.clear();
      }
      cache.set(cp, packed);
      return packed;
    }
    return {
      version: TERMINAL_UNICODE_VERSION,
      wcwidth(codepoint) {
        if (codepoint < 32) return 0;
        if (codepoint < 127) return 1;
        if (codepoint < 160) return 0;
        return classify(codepoint) & 3;
      },
      charProperties(codepoint, preceding) {
        if (codepoint < 127) {
          if (codepoint < 32) return PROP_ZERO;
          if (codepoint >= 48 && codepoint <= 57 || codepoint === 35 || codepoint === 42) {
            return PROP_KEYCAP_BASE;
          }
          return PROP_ASCII_1;
        }
        if (codepoint < 160) {
          return PROP_ZERO;
        }
        const entry = classify(codepoint);
        const baseWidth = entry & 3;
        const kind = entry >> 2;
        if (preceding === 0) {
          return createPropertyValue(kind, baseWidth, false);
        }
        const prevWidth = extractWidth(preceding);
        const prevKind = extractCharKind(preceding);
        if (baseWidth === 0) {
          if (prevWidth === 0) {
            return PROP_ZERO;
          }
          if (codepoint === 65039) {
            if (prevKind === KIND_EMOJI_TEXT || prevKind === KIND_EMOJI_MOD_BASE_TEXT) {
              return createPropertyValue(KIND_EMOJI_BASE, 2, true);
            }
            if (prevKind === KIND_KEYCAP_BASE) {
              return createPropertyValue(KIND_KEYCAP_VS16, prevWidth, true);
            }
            if (prevKind === KIND_EMOJI_BASE || prevKind === KIND_EMOJI_MOD_BASE) {
              return createPropertyValue(prevKind, prevWidth, true);
            }
            return createPropertyValue(KIND_NORMAL, prevWidth, true);
          }
          if (codepoint === 8419) {
            if (prevKind === KIND_KEYCAP_VS16 || prevKind === KIND_KEYCAP_BASE) {
              return createPropertyValue(KIND_EMOJI_BASE, 2, true);
            }
            return createPropertyValue(KIND_NORMAL, prevWidth, true);
          }
          if (codepoint === 8205) {
            if (isEmojiJoinSourceKind(prevKind)) {
              return createPropertyValue(KIND_EMOJI_ZWJ, prevWidth, true);
            }
            return createPropertyValue(KIND_NORMAL, prevWidth, true);
          }
          if (codepoint === 65038) {
            return createPropertyValue(KIND_NORMAL, prevWidth, true);
          }
          const preservedKind = prevKind === KIND_EMOJI_BASE || prevKind === KIND_EMOJI_MOD_BASE ? prevKind : KIND_NORMAL;
          return createPropertyValue(preservedKind, prevWidth, true);
        }
        if (prevKind === KIND_EMOJI_ZWJ && prevWidth > 0 && isEmojiJoinSourceKind(kind)) {
          const nextKind = kind === KIND_EMOJI_MOD_BASE || kind === KIND_EMOJI_MOD_BASE_TEXT ? KIND_EMOJI_MOD_BASE : KIND_EMOJI_BASE;
          return createPropertyValue(nextKind, Math.max(prevWidth, 2), true);
        }
        if (kind === KIND_EMOJI_MODIFIER && prevWidth > 0 && (prevKind === KIND_EMOJI_MOD_BASE || prevKind === KIND_EMOJI_MOD_BASE_TEXT)) {
          return createPropertyValue(KIND_EMOJI_BASE, Math.max(prevWidth, 2), true);
        }
        if (kind === KIND_REGIONAL_INDICATOR && prevKind === KIND_REGIONAL_INDICATOR && prevWidth === 2) {
          return createPropertyValue(KIND_NORMAL, 2, true);
        }
        return createPropertyValue(kind, baseWidth, false);
      }
    };
  }
  var sharedXtermUnicodeProvider = null;
  function activateTerminalUnicodeProvider(term) {
    const unicode = term.unicode;
    if (!unicode) return false;
    if (unicode.activeVersion === TERMINAL_UNICODE_VERSION) return true;
    if (!sharedXtermUnicodeProvider) {
      const core = term._core;
      const v6 = core?.unicodeService?._providers?.["6"] ?? (core?.unicodeService?._activeProvider?.version === "6" ? core.unicodeService._activeProvider : null);
      if (v6) {
        sharedXtermUnicodeProvider = createTerminalUnicodeProvider(v6);
      }
    }
    const provider = sharedXtermUnicodeProvider ?? createTerminalUnicodeProvider(null);
    unicode.register(provider);
    unicode.activeVersion = provider.version;
    return true;
  }

  // terminal/ws.ts
  var GATEKEEPER_HINT_ANSI = "\r\n\x1B[33m提示：进程可能被 macOS 安全机制（Gatekeeper）拦截。若系统弹窗提示「无法验证开发者」，请前往「系统设置 → 隐私与安全性」点击「仍要打开」，或在系统终端先运行一次确认放行后再重试。\x1B[0m\r\n";
  var KITTY_KEYBOARD_ENABLE_RE = /\x1b\[(?:>[1-9]\d*u|\?u|>4;[12]m)/;
  var SCROLL_BOTTOM_ICON_SVG = '<svg class="term-scroll-bottom-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 3.25v9.5m0 0-3.75-3.75M8 12.75l3.75-3.75"/></svg>';
  var REPLAY_READY_FALLBACK_MS = 1500;
  var REPLAY_DONE_FALLBACK_MS = 3e3;
  var REPLAY_DONE_FALLBACK_MAX_MS = 12e3;
  var MAX_WRITE_BATCH_BYTES = 128 * 1024;
  var MAX_INFLIGHT_WRITE_BYTES = 256 * 1024;
  var MAX_PENDING_WRITE_BYTES = 8 * 1024 * 1024;
  var ARTIFACT_SCAN_WINDOW_MS = 250;
  var ARTIFACT_SCAN_FLOOD_BYTES = 64 * 1024;
  var SETTLE_SYNC_THROTTLE_MS = 100;
  function replayDoneFallbackMs(replayBytes) {
    if (!Number.isFinite(replayBytes) || replayBytes <= 0) return REPLAY_DONE_FALLBACK_MS;
    const scaled = REPLAY_DONE_FALLBACK_MS + Math.ceil(replayBytes / 32768) * 1e3;
    return Math.min(REPLAY_DONE_FALLBACK_MAX_MS, scaled);
  }
  function validSessionDims(cols, rows) {
    const c = typeof cols === "number" && Number.isFinite(cols) ? Math.floor(cols) : 0;
    const r = typeof rows === "number" && Number.isFinite(rows) ? Math.floor(rows) : 0;
    if (c >= 20 && c <= 500 && r >= 5 && r <= 200) {
      return { cols: c, rows: r };
    }
    return null;
  }
  function registerWsController(ctx) {
    const { dom, state, actions } = ctx;
    function resolveInitialTerminalDims(session) {
      const fromSession = validSessionDims(session.cols, session.rows);
      if (fromSession) return fromSession;
      const est = actions.estimateSize();
      return {
        cols: Math.max(20, Math.min(500, Math.floor(est.cols || 120))),
        rows: Math.max(5, Math.min(200, Math.floor(est.rows || 36)))
      };
    }
    function alignTermToServerDims(tab, cols, rows) {
      if (!tab.term) return;
      const dims = validSessionDims(cols, rows);
      if (!dims) return;
      if (tab.term.cols !== dims.cols || tab.term.rows !== dims.rows) {
        tab.term.resize(dims.cols, dims.rows);
      }
      tab.lastCols = dims.cols;
      tab.lastRows = dims.rows;
    }
    function clearReplayFallback(tab) {
      if (tab.replayFallbackTimer) {
        window.clearTimeout(tab.replayFallbackTimer);
        tab.replayFallbackTimer = 0;
      }
    }
    function cancelPendingReplay(tab) {
      clearReplayFallback(tab);
      tab.replaySeq += 1;
      tab.awaitingReplay = false;
      tab.replayHadBytes = false;
      tab.pendingRedrawOnFit = false;
    }
    function finishReplayAndFit(tab, expectedSeq, requestRedraw) {
      if (tab.disposed || state.remoteMode || actions.isNativeRendererActive() || tab.replaySeq !== expectedSeq) return;
      const postFitSeq = ++tab.replaySeq;
      clearReplayFallback(tab);
      tab.awaitingReplay = false;
      tab.replayHadBytes = false;
      tab.lastInnerWidth = 0;
      tab.lastInnerHeight = 0;
      const wantRedraw = requestRedraw && tab.session.status === "running";
      if (wantRedraw) {
        tab.pendingRedrawOnFit = true;
      }
      if (state.isPageVisible && actions.isTabDisplayed(tab.id)) {
        tab.pinBottomUntil = Math.max(tab.pinBottomUntil, performance.now() + PIN_BOTTOM_WINDOW_MS);
        actions.fitTab(tab, true, true, { redraw: wantRedraw });
        actions.pinTabToBottom(tab);
        requestAnimationFrame(() => {
          if (!tab.disposed && !state.remoteMode && tab.term && tab.replaySeq === postFitSeq) {
            actions.fitTab(tab, true, false);
            if (tab.pinBottomUntil > performance.now()) {
              actions.pinTabToBottom(tab);
            }
          }
        });
      } else {
        actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
      }
    }
    function armReplayFallback(tab, expectedWs, expectedSeq, delayMs) {
      clearReplayFallback(tab);
      tab.replayFallbackTimer = window.setTimeout(() => {
        tab.replayFallbackTimer = 0;
        if (tab.disposed || tab.ws !== expectedWs || tab.replaySeq !== expectedSeq) return;
        if (tab.awaitingReplay) {
          finishReplayAndFit(tab, expectedSeq, tab.replayHadBytes || tab.outputBytes > 0);
        }
      }, delayMs);
    }
    function scheduleOutputSettleSync() {
      if (!state.api || state.remoteMode) return;
      const now = performance.now();
      if (state.settleBlockedSyncTimer && state.settleDoneSyncTimer && now - state.lastSettleScheduleAt < SETTLE_SYNC_THROTTLE_MS) {
        return;
      }
      state.lastSettleScheduleAt = now;
      window.clearTimeout(state.settleBlockedSyncTimer);
      state.settleBlockedSyncTimer = window.setTimeout(() => {
        state.settleBlockedSyncTimer = 0;
        void actions.syncSessionsFromServer(true);
      }, 420);
      window.clearTimeout(state.settleDoneSyncTimer);
      state.settleDoneSyncTimer = window.setTimeout(() => {
        state.settleDoneSyncTimer = 0;
        void actions.syncSessionsFromServer(true);
      }, 1900);
    }
    function cancelWriteFlush(tab) {
      if (!tab.writeFlushHandle) return;
      if (tab.writeFlushUsesTimeout) {
        window.clearTimeout(tab.writeFlushHandle);
      } else {
        window.cancelAnimationFrame(tab.writeFlushHandle);
      }
      tab.writeFlushHandle = 0;
      tab.writeFlushUsesTimeout = false;
    }
    function clearPendingWrites(tab) {
      cancelWriteFlush(tab);
      tab.writeEpoch += 1;
      tab.pendingWriteChunks.length = 0;
      tab.pendingWriteBytes = 0;
      tab.inFlightWriteBytes = 0;
      tab.writeDrainWaiters.length = 0;
    }
    function dequeueWriteBatch(tab) {
      if (tab.pendingWriteChunks.length === 0) return null;
      const first = tab.pendingWriteChunks[0];
      if (first.bytes.length > MAX_WRITE_BATCH_BYTES) {
        const slice = first.bytes.subarray(0, MAX_WRITE_BATCH_BYTES);
        first.bytes = first.bytes.subarray(MAX_WRITE_BATCH_BYTES);
        tab.pendingWriteBytes = Math.max(0, tab.pendingWriteBytes - slice.length);
        return { bytes: slice, hasVisible: first.hasVisible };
      }
      if (tab.pendingWriteChunks.length === 1) {
        tab.pendingWriteChunks.shift();
        tab.pendingWriteBytes = 0;
        return first;
      }
      let batchLen = 0;
      let takeCount = 0;
      let hasVisible = false;
      while (takeCount < tab.pendingWriteChunks.length) {
        const item = tab.pendingWriteChunks[takeCount];
        if (takeCount > 0 && batchLen + item.bytes.length > MAX_WRITE_BATCH_BYTES) {
          break;
        }
        batchLen += item.bytes.length;
        if (item.hasVisible) hasVisible = true;
        takeCount += 1;
      }
      const taken = tab.pendingWriteChunks.splice(0, takeCount);
      tab.pendingWriteBytes = Math.max(0, tab.pendingWriteBytes - batchLen);
      if (taken.length === 1) {
        return taken[0];
      }
      const merged = new Uint8Array(batchLen);
      let offset = 0;
      for (const item of taken) {
        merged.set(item.bytes, offset);
        offset += item.bytes.length;
      }
      return { bytes: merged, hasVisible };
    }
    function scheduleWriteFlush(tab) {
      if (tab.disposed || !tab.term || tab.writeFlushHandle) return;
      if (tab.pendingWriteChunks.length === 0 && tab.writeDrainWaiters.length === 0) return;
      if (tab.pendingWriteChunks.length > 0 && tab.inFlightWriteBytes >= MAX_INFLIGHT_WRITE_BYTES) return;
      if (document.hidden || !state.isPageVisible) {
        tab.writeFlushUsesTimeout = true;
        tab.writeFlushHandle = window.setTimeout(() => {
          tab.writeFlushHandle = 0;
          tab.writeFlushUsesTimeout = false;
          flushPendingWrites(tab);
        }, 0);
      } else {
        tab.writeFlushUsesTimeout = false;
        tab.writeFlushHandle = window.requestAnimationFrame(() => {
          tab.writeFlushHandle = 0;
          tab.writeFlushUsesTimeout = false;
          flushPendingWrites(tab);
        });
      }
    }
    function flushWriteDrainWaiters(tab) {
      if (tab.disposed || !tab.term || tab.pendingWriteChunks.length > 0 || tab.writeDrainWaiters.length === 0) {
        return;
      }
      const waiters = tab.writeDrainWaiters.splice(0, tab.writeDrainWaiters.length);
      const epoch = tab.writeEpoch;
      tab.term.write("", () => {
        if (tab.disposed || tab.writeEpoch !== epoch) return;
        for (const fn of waiters) {
          fn();
        }
      });
    }
    function flushPendingWrites(tab) {
      if (tab.disposed || !tab.term) return;
      if (tab.pendingWriteChunks.length === 0) {
        flushWriteDrainWaiters(tab);
        return;
      }
      if (tab.inFlightWriteBytes >= MAX_INFLIGHT_WRITE_BYTES) return;
      const batch = dequeueWriteBatch(tab);
      if (!batch) {
        flushWriteDrainWaiters(tab);
        return;
      }
      const beforeBuf = tab.term.buffer?.active;
      const beforeBaseY = beforeBuf?.baseY ?? 0;
      const beforeViewportY = beforeBuf?.viewportY ?? 0;
      const wasNotAtBottomBeforeWrite = Boolean(
        !tab.awaitingReplay && tab.pinBottomUntil <= performance.now() && beforeBuf && beforeBuf.type !== "alternate" && beforeBaseY > beforeViewportY
      );
      const batchLen = batch.bytes.length;
      const hasVisibleOutput = batch.hasVisible;
      const epoch = tab.writeEpoch;
      tab.inFlightWriteBytes += batchLen;
      tab.term.write(batch.bytes, () => {
        if (tab.disposed || !tab.term || tab.writeEpoch !== epoch) return;
        tab.inFlightWriteBytes = Math.max(0, tab.inFlightWriteBytes - batchLen);
        if (tab.pinBottomUntil > performance.now()) {
          actions.pinTabToBottom(tab);
        }
        const afterBuf = tab.term.buffer?.active;
        const isNormalAfter = afterBuf?.type !== "alternate";
        const scrolledUpAfter = Boolean(
          afterBuf && isNormalAfter && !actions.isTerminalAtBottom(tab.term, 2)
        );
        if (wasNotAtBottomBeforeWrite && scrolledUpAfter && !tab.awaitingReplay && tab.pinBottomUntil <= performance.now() && (hasVisibleOutput || (afterBuf ? afterBuf.baseY > beforeBaseY : false))) {
          tab.scrollToBottomHasNewOutput = true;
        }
        actions.syncScrollToBottomButton(tab);
        if (tab.pendingWriteChunks.length > 0) {
          scheduleWriteFlush(tab);
        } else if (tab.writeDrainWaiters.length > 0) {
          flushWriteDrainWaiters(tab);
        }
      });
      if (tab.pendingWriteChunks.length === 0 && tab.writeDrainWaiters.length > 0) {
        flushWriteDrainWaiters(tab);
      } else if (tab.pendingWriteChunks.length > 0 && tab.inFlightWriteBytes < MAX_INFLIGHT_WRITE_BYTES) {
        scheduleWriteFlush(tab);
      }
    }
    function afterQueuedWritesFlushed(tab, cb) {
      if (tab.disposed) return;
      if (!tab.term) {
        cb();
        return;
      }
      if (tab.pendingWriteChunks.length === 0) {
        const epoch = tab.writeEpoch;
        tab.term.write("", () => {
          if (!tab.disposed && tab.writeEpoch === epoch) cb();
        });
        return;
      }
      tab.writeDrainWaiters.push(cb);
      if (tab.inFlightWriteBytes < MAX_INFLIGHT_WRITE_BYTES) {
        scheduleWriteFlush(tab);
      }
    }
    function sendWsJson(tab, payload) {
      if (tab?.ws && tab.ws.readyState === WebSocket.OPEN) {
        try {
          tab.ws.send(JSON.stringify(payload));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    }
    function flushPendingInput(tab) {
      if (!tab?.pendingInput?.length) return true;
      while (tab.pendingInput.length > 0) {
        const nextChunk = tab.pendingInput[0];
        if (!sendWsJson(tab, { type: "input", data: nextChunk })) return false;
        tab.pendingInput.shift();
        tab.pendingInputBytes = Math.max(0, tab.pendingInputBytes - utf8ByteLength(nextChunk));
      }
      return true;
    }
    function isLikelyGatekeeperKill(tab, exitCode) {
      const toolKind = String(tab.session.tool_kind || "").trim().toLowerCase();
      if (!toolKind || toolKind === "shell") return false;
      if (exitCode !== 137 && exitCode !== 9 && exitCode !== -9) return false;
      return tab.outputBytes <= 2048;
    }
    function writeExitNotice(tab, exitCode) {
      if (tab.exitNoticeShown || !tab.term) return;
      tab.exitNoticeShown = true;
      const codeLabel = exitCode == null ? "未知" : String(exitCode);
      const onNoticeWritten = () => {
        if (!tab.disposed) actions.syncScrollToBottomButton(tab);
      };
      if (isLikelyGatekeeperKill(tab, exitCode)) {
        tab.term.write(`\r
\x1B[90m[进程已退出 退出码 ${codeLabel}]\x1B[0m\r
`);
        tab.term.write(GATEKEEPER_HINT_ANSI, onNoticeWritten);
      } else {
        tab.term.write(`\r
\x1B[90m[进程已退出 退出码 ${codeLabel}]\x1B[0m\r
`, onNoticeWritten);
      }
    }
    function sendTerminalInputChunk(entry, chunk) {
      if (!chunk || entry.disposed) return;
      if (!isTerminalProtocolReport(chunk)) {
        const curState = effectiveAgentState(entry.session);
        if (curState === "done") {
          actions.acknowledgeSession(entry.id);
        } else if (curState === "blocked") {
          const nextLocal = chunk.includes("\r") || chunk.includes("\n") ? "working" : "idle";
          entry.session.agent_state = nextLocal;
          state.prevAgentStates.set(entry.id, nextLocal);
          if (state.attentionToastSessionId === entry.id) {
            actions.hideAttentionToast();
          }
          actions.renderSlotHeaders();
          actions.renderTabBar();
          actions.renderInfoBar();
          actions.emitBadgeUpdate();
        }
      }
      if (flushPendingInput(entry) && sendWsJson(entry, { type: "input", data: chunk })) return;
      if (entry.session.status !== "running" || entry.disposed) return;
      if (entry.pendingInputOverflow) return;
      const byteLen = utf8ByteLength(chunk);
      if (entry.pendingInput.length < 64 && entry.pendingInputBytes + byteLen <= 16384) {
        entry.pendingInput.push(chunk);
        entry.pendingInputBytes += byteLen;
        if (!state.remoteMode && (state.activeSessionId === entry.id || actions.isTabDisplayed(entry.id))) {
          actions.setBanner("终端连接中…");
        }
      } else {
        entry.pendingInput.length = 0;
        entry.pendingInputBytes = 0;
        entry.pendingInputOverflow = true;
        actions.setBanner("终端连接中，超长输入未发送，请待连接恢复后重试", "error");
      }
    }
    function shouldStreamTab(tab) {
      return Boolean(
        tab && !tab.disposed && !tab.hostDisconnected && !state.remoteMode && tab.session.status === "running" && !actions.isNativeRendererActive()
      );
    }
    function syncTabHostDisconnectNotice(tab) {
      if (tab.disposed) return;
      const noticeEl = tab.hostDisconnectNoticeEl;
      const textEl = tab.hostDisconnectTextEl;
      const btnEl = tab.hostDisconnectBtnEl;
      if (!tab.hostDisconnected || tab.hostId === LOCAL_HOST_ID) {
        noticeEl.hidden = true;
        delete tab.paneEl.dataset.hostDisconnected;
        btnEl.disabled = false;
        return;
      }
      const host = actions.getHostById(tab.hostId);
      const compactLabel = actions.getCompactHostLabel(tab.hostId);
      const isConnecting = Boolean(host?.connecting);
      noticeEl.hidden = false;
      tab.paneEl.dataset.hostDisconnected = "true";
      noticeEl.dataset.connecting = String(isConnecting);
      if (isConnecting) {
        textEl.textContent = `正在重连 ${compactLabel}…`;
        btnEl.textContent = "重连中…";
        btnEl.disabled = true;
      } else {
        textEl.textContent = `${compactLabel} 连接已断开`;
        btnEl.textContent = `重连 ${compactLabel}`;
        btnEl.disabled = false;
      }
    }
    function showReconnectBanner(tab) {
      if (!dom.statusBannerEl || !state.isPageVisible) return;
      if (state.activeSessionId !== tab.id && !actions.isTabDisplayed(tab.id)) return;
      window.clearTimeout(state.bannerTimer);
      dom.statusBannerEl.replaceChildren();
      dom.statusBannerEl.hidden = false;
      dom.statusBannerEl.dataset.tone = "error";
      dom.statusBannerEl.append(document.createTextNode("终端连接已中断"));
      const retryBtn = document.createElement("button");
      retryBtn.type = "button";
      retryBtn.className = "egress-inline-link";
      retryBtn.textContent = "重新连接";
      retryBtn.addEventListener("click", () => {
        if (tab.disposed || tab.session.status !== "running") return;
        tab.reconnectAttempts = 0;
        tab.disconnected = false;
        tab.suspended = false;
        actions.setBanner("");
        void connectTabWs(tab);
      });
      dom.statusBannerEl.append(" ", retryBtn);
    }
    function suspendTabWs(tab) {
      window.clearTimeout(tab.wsConnectTimer);
      tab.wsConnectTimer = 0;
      window.clearTimeout(tab.reconnectTimer);
      tab.reconnectTimer = 0;
      window.clearTimeout(tab.stableOpenTimer);
      tab.stableOpenTimer = 0;
      cancelPendingReplay(tab);
      clearPendingWrites(tab);
      tab.suspended = true;
      if (tab.ws) {
        const ws = tab.ws;
        tab.ws = null;
        try {
          ws.close();
        } catch {
        }
      }
    }
    function syncTabStreams() {
      for (const tab of state.tabs.values()) {
        if (shouldStreamTab(tab)) {
          tab.suspended = false;
          if (tab.disconnected) {
            showReconnectBanner(tab);
          } else if (!tab.ws && !tab.connecting && !tab.reconnectTimer) {
            void connectTabWs(tab);
          }
        } else if (tab.ws || tab.reconnectTimer || tab.stableOpenTimer || tab.awaitingReplay || tab.replayFallbackTimer || tab.pendingRedrawOnFit) {
          suspendTabWs(tab);
        }
      }
    }
    function scheduleReconnect(tab) {
      if (!tab || tab.disposed || tab.suspended || tab.session.status !== "running") return;
      if (!shouldStreamTab(tab)) {
        tab.suspended = true;
        return;
      }
      if (tab.reconnectTimer) return;
      if (tab.reconnectAttempts >= 5) {
        tab.disconnected = true;
        showReconnectBanner(tab);
        return;
      }
      tab.reconnectAttempts += 1;
      const delay = Math.min(4e3, 350 * Math.pow(2, tab.reconnectAttempts - 1));
      tab.reconnectTimer = window.setTimeout(() => {
        tab.reconnectTimer = 0;
        if (!shouldStreamTab(tab) || tab.disconnected) return;
        void connectTabWs(tab);
      }, delay);
    }
    function feedTabOutputForArtifacts(tab, chunkText) {
      if (!chunkText || tab.disposed) return;
      tab.outputLineBuf += chunkText;
      if (tab.outputLineBuf.length > 16384) {
        tab.outputLineBuf = tab.outputLineBuf.slice(-8192);
      }
      const parts = tab.outputLineBuf.split(/\r?\n|\r/);
      if (parts.length > 1) {
        const cwd = tab.session.cwd ?? null;
        for (let i = 0; i < parts.length - 1; i++) {
          const stripped = stripAnsiForPathScan(parts[i]).trim();
          if (stripped) {
            state.previewController?.recordTerminalOutputLine(tab.id, stripped, cwd);
          }
        }
        tab.outputLineBuf = parts[parts.length - 1] ?? "";
      }
      window.clearTimeout(tab.outputLineFlushTimer);
      if (tab.outputLineBuf) {
        tab.outputLineFlushTimer = window.setTimeout(() => {
          tab.outputLineFlushTimer = 0;
          if (tab.disposed || !tab.outputLineBuf) return;
          const stripped = stripAnsiForPathScan(tab.outputLineBuf).trim();
          tab.outputLineBuf = "";
          if (stripped) {
            state.previewController?.recordTerminalOutputLine(tab.id, stripped, tab.session.cwd ?? null);
          }
        }, 240);
      }
    }
    function resetTabOutputScanner(tab) {
      window.clearTimeout(tab.outputLineFlushTimer);
      tab.outputLineFlushTimer = 0;
      tab.outputLineBuf = "";
      tab.outputDecoder = new TextDecoder("utf-8", { fatal: false });
      tab.artifactScanWindowStart = 0;
      tab.artifactScanWindowBytes = 0;
    }
    async function connectTabWs(tab) {
      if (!state.api || tab.disposed || tab.connecting || !shouldStreamTab(tab)) return;
      if (tab.ws && (tab.ws.readyState === WebSocket.OPEN || tab.ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      window.clearTimeout(tab.wsConnectTimer);
      tab.wsConnectTimer = 0;
      window.clearTimeout(tab.reconnectTimer);
      tab.reconnectTimer = 0;
      window.clearTimeout(tab.stableOpenTimer);
      tab.stableOpenTimer = 0;
      clearReplayFallback(tab);
      tab.replaySeq += 1;
      tab.awaitingReplay = true;
      tab.replayHadBytes = false;
      tab.suspended = false;
      tab.connecting = true;
      try {
        const ticketEndpoint = tab.hostId === LOCAL_HOST_ID ? `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/ticket` : apiPathForHost(tab.hostId, `/api/terminal/sessions/${encodeURIComponent(tab.remoteSessionId)}/ws-ticket`);
        const ticketResp = await state.api(ticketEndpoint, {});
        if (tab.disposed || !shouldStreamTab(tab)) {
          cancelPendingReplay(tab);
          return;
        }
        const ticket = ticketResp?.ticket;
        if (!ticket) throw new Error("未能获取终端连接凭据");
        const ws = new WebSocket(
          wsUrlForHostSession(tab.hostId, tab.remoteSessionId, ticket)
        );
        ws.binaryType = "arraybuffer";
        tab.ws = ws;
        tab.wsConnectTimer = window.setTimeout(() => {
          tab.wsConnectTimer = 0;
          if (tab.disposed || tab.ws !== ws) return;
          if (ws.readyState === WebSocket.CONNECTING) {
            tab.ws = null;
            cancelPendingReplay(tab);
            try {
              ws.close();
            } catch {
            }
            if (!tab.suspended) {
              scheduleReconnect(tab);
            }
          }
        }, WS_CONNECT_TIMEOUT_MS);
        ws.addEventListener("open", () => {
          window.clearTimeout(tab.wsConnectTimer);
          tab.wsConnectTimer = 0;
          if (tab.disposed || !shouldStreamTab(tab) || tab.ws !== ws) {
            ws.close();
            return;
          }
          const openReplaySeq = ++tab.replaySeq;
          tab.awaitingReplay = true;
          tab.replayHadBytes = false;
          if (tab.hasConnectedOnce && tab.term) {
            clearPendingWrites(tab);
            tab.term.reset();
            actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
            alignTermToServerDims(tab, tab.session.cols, tab.session.rows);
            tab.outputBytes = 0;
            resetTabOutputScanner(tab);
            tab.exitNoticeShown = false;
          }
          tab.hasConnectedOnce = true;
          tab.disconnected = false;
          tab.pendingInputOverflow = false;
          if (!state.remoteMode && state.activeSessionId === tab.id && (dom.statusBannerEl?.dataset.tone === "error" || dom.statusBannerEl?.textContent === "终端连接中…")) {
            actions.setBanner("");
          }
          window.clearTimeout(tab.stableOpenTimer);
          tab.stableOpenTimer = window.setTimeout(() => {
            tab.stableOpenTimer = 0;
            if (!tab.disposed && tab.ws === ws && ws.readyState === WebSocket.OPEN) {
              tab.reconnectAttempts = 0;
            }
          }, 4e3);
          flushPendingInput(tab);
          armReplayFallback(tab, ws, openReplaySeq, REPLAY_READY_FALLBACK_MS);
        });
        ws.addEventListener("message", (event) => {
          if (tab.disposed || tab.ws !== ws) return;
          if (event.data instanceof ArrayBuffer) {
            const bytes = new Uint8Array(event.data);
            if (bytes.length > 0) {
              tab.outputBytes += bytes.length;
              scheduleOutputSettleSync();
              if (tab.pendingWriteBytes + bytes.length > MAX_PENDING_WRITE_BYTES) {
                clearPendingWrites(tab);
                resetTabOutputScanner(tab);
                tab.reconnectAttempts = 0;
                try {
                  ws.close();
                } catch {
                }
                return;
              }
              const nowMs = performance.now();
              if (nowMs - tab.artifactScanWindowStart >= ARTIFACT_SCAN_WINDOW_MS) {
                tab.artifactScanWindowStart = nowMs;
                tab.artifactScanWindowBytes = 0;
              }
              tab.artifactScanWindowBytes += bytes.length;
              const isFlooding = tab.artifactScanWindowBytes > ARTIFACT_SCAN_FLOOD_BYTES;
              let hasVisibleOutput = isFlooding;
              if (!isFlooding) {
                const decoded = tab.outputDecoder.decode(bytes, { stream: true });
                if (decoded) {
                  if (!tab.kittyKeyboardActive && KITTY_KEYBOARD_ENABLE_RE.test(decoded)) {
                    tab.kittyKeyboardActive = true;
                  }
                  feedTabOutputForArtifacts(tab, decoded);
                  hasVisibleOutput = stripAnsiForPathScan(decoded).trim().length > 0;
                }
              } else {
                if (tab.outputLineBuf) {
                  tab.outputLineBuf = "";
                  window.clearTimeout(tab.outputLineFlushTimer);
                  tab.outputLineFlushTimer = 0;
                }
                if (!tab.kittyKeyboardActive && bytes.length <= 8192) {
                  const decoded = tab.outputDecoder.decode(bytes, { stream: true });
                  if (decoded && KITTY_KEYBOARD_ENABLE_RE.test(decoded)) {
                    tab.kittyKeyboardActive = true;
                  }
                }
              }
              if (tab.term) {
                tab.pendingWriteChunks.push({ bytes, hasVisible: hasVisibleOutput });
                tab.pendingWriteBytes += bytes.length;
                if (tab.inFlightWriteBytes === 0 && !tab.writeFlushHandle && tab.pendingWriteChunks.length === 1 && bytes.length <= MAX_WRITE_BATCH_BYTES) {
                  flushPendingWrites(tab);
                } else {
                  scheduleWriteFlush(tab);
                }
              }
              if (!state.isPageVisible || !actions.isWindowVisible() || !actions.isTabDisplayed(tab.id)) {
                if (!tab.unread) {
                  tab.unread = true;
                  actions.renderTabBar();
                  actions.renderSlotHeaders();
                  actions.emitBadgeUpdate();
                }
              }
            }
            return;
          }
          if (typeof event.data === "string") {
            let msg = null;
            try {
              msg = JSON.parse(event.data);
            } catch {
              return;
            }
            if (msg?.type === "reset") {
              const resetSeq = ++tab.replaySeq;
              tab.outputBytes = 0;
              resetTabOutputScanner(tab);
              clearPendingWrites(tab);
              tab.exitNoticeShown = false;
              tab.term?.reset();
              actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
              const resetDims = validSessionDims(msg.cols, msg.rows);
              if (resetDims) {
                tab.session.cols = resetDims.cols;
                tab.session.rows = resetDims.rows;
              }
              alignTermToServerDims(tab, msg.cols ?? tab.session.cols, msg.rows ?? tab.session.rows);
              const replayBytes = typeof msg.replay_bytes === "number" && Number.isFinite(msg.replay_bytes) ? msg.replay_bytes : -1;
              if (replayBytes > 0) {
                tab.awaitingReplay = true;
                tab.replayHadBytes = true;
                armReplayFallback(tab, ws, resetSeq, replayDoneFallbackMs(replayBytes));
              } else {
                finishReplayAndFit(tab, resetSeq, false);
              }
            } else if (msg?.type === "ready" && msg.session) {
              const readySeq = ++tab.replaySeq;
              tab.session = {
                ...tab.session,
                ...msg.session,
                id: tab.id,
                host_id: tab.hostId,
                remote_session_id: tab.remoteSessionId
              };
              if (typeof msg.session.kitty_keyboard_active === "boolean") {
                tab.kittyKeyboardActive = msg.session.kitty_keyboard_active;
              }
              const readyDims = validSessionDims(
                msg.cols ?? msg.session.cols,
                msg.rows ?? msg.session.rows
              );
              if (readyDims) {
                tab.session.cols = readyDims.cols;
                tab.session.rows = readyDims.rows;
              }
              alignTermToServerDims(
                tab,
                msg.cols ?? msg.session.cols,
                msg.rows ?? msg.session.rows
              );
              actions.renderTabBar();
              actions.renderSlotHeaders();
              if (state.activeSessionId === tab.id) {
                actions.renderInfoBar();
              }
              const replayBytes = typeof msg.replay_bytes === "number" && Number.isFinite(msg.replay_bytes) ? msg.replay_bytes : -1;
              if (replayBytes > 0) {
                tab.awaitingReplay = true;
                tab.replayHadBytes = true;
                armReplayFallback(tab, ws, readySeq, replayDoneFallbackMs(replayBytes));
              } else {
                finishReplayAndFit(tab, readySeq, false);
              }
            } else if (msg?.type === "replay_done") {
              if (!tab.awaitingReplay) return;
              const doneSeq = tab.replaySeq;
              const shouldRedraw = tab.replayHadBytes || tab.outputBytes > 0;
              afterQueuedWritesFlushed(tab, () => {
                finishReplayAndFit(tab, doneSeq, shouldRedraw);
              });
            } else if (msg?.type === "exit") {
              tab.session.status = "exited";
              tab.session.agent_state = "exited";
              tab.session.exit_code = msg.code ?? null;
              tab.pendingRedrawOnFit = false;
              state.prevAgentStates.set(tab.id, "exited");
              const exitCode = msg.code ?? null;
              if (tab.awaitingReplay) {
                const exitSeq = tab.replaySeq;
                afterQueuedWritesFlushed(tab, () => {
                  finishReplayAndFit(tab, exitSeq, false);
                  writeExitNotice(tab, exitCode);
                });
              } else if (tab.pendingWriteChunks.length > 0) {
                afterQueuedWritesFlushed(tab, () => {
                  writeExitNotice(tab, exitCode);
                });
              } else {
                writeExitNotice(tab, exitCode);
              }
              actions.renderTabBar();
              actions.renderSlotHeaders();
              actions.emitBadgeUpdate();
              if (state.activeSessionId === tab.id) actions.renderInfoBar();
              if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
            } else if (msg?.type === "error" && msg.message) {
              if (tab.disposed || !actions.isTabDisplayed(tab.id) && state.activeSessionId !== tab.id) return;
              const text = String(msg.message).trim();
              if (!text) return;
              if (tab.session.status === "exited" && text === "终端会话已关闭") return;
              actions.setBanner(text, "error");
            }
          }
        });
        ws.addEventListener("close", () => {
          window.clearTimeout(tab.wsConnectTimer);
          tab.wsConnectTimer = 0;
          window.clearTimeout(tab.stableOpenTimer);
          tab.stableOpenTimer = 0;
          cancelPendingReplay(tab);
          if (tab.ws === ws) tab.ws = null;
          if (tab.disposed || tab.suspended) return;
          scheduleReconnect(tab);
        });
      } catch (err) {
        const errInfo = asApiError(err);
        cancelPendingReplay(tab);
        if (!tab.disposed && !tab.suspended && errInfo.status !== 404 && errInfo.status !== 403) {
          if (!state.remoteMode && (state.activeSessionId === tab.id || actions.isTabDisplayed(tab.id))) {
            actions.setBanner("终端连接失败，正在重试：" + errorMessage(err), "error");
          }
          scheduleReconnect(tab);
        }
      } finally {
        tab.connecting = false;
      }
    }
    function ensureTab(session, opts = {}) {
      const existing = state.tabs.get(session.id);
      if (existing) {
        existing.session = { ...existing.session, ...session };
        if (typeof session.kitty_keyboard_active === "boolean") {
          existing.kittyKeyboardActive = session.kitty_keyboard_active;
        }
        if (session.unread_since && (!state.isPageVisible || !actions.isTabDisplayed(session.id))) {
          existing.unread = true;
        }
        if (existing.session.status === "exited") {
          if (existing.awaitingReplay || existing.pendingRedrawOnFit || existing.replayFallbackTimer) {
            cancelPendingReplay(existing);
          }
          if (!existing.exitNoticeShown) {
            writeExitNotice(existing, existing.session.exit_code ?? null);
          }
        }
        return existing;
      }
      const paneEl = document.createElement("div");
      paneEl.className = "term-pane";
      paneEl.dataset.sessionId = session.id;
      paneEl.hidden = true;
      const paneInnerEl = document.createElement("div");
      paneInnerEl.className = "term-pane-inner";
      const hostDisconnectNoticeEl = document.createElement("div");
      hostDisconnectNoticeEl.className = "term-host-disconnect-notice";
      hostDisconnectNoticeEl.setAttribute("role", "status");
      hostDisconnectNoticeEl.hidden = true;
      const hostDisconnectDotEl = document.createElement("span");
      hostDisconnectDotEl.className = "term-host-disconnect-dot";
      hostDisconnectDotEl.setAttribute("aria-hidden", "true");
      const hostDisconnectTextEl = document.createElement("span");
      hostDisconnectTextEl.className = "term-host-disconnect-text";
      const hostDisconnectBtnEl = document.createElement("button");
      hostDisconnectBtnEl.type = "button";
      hostDisconnectBtnEl.className = "quiet-button term-host-disconnect-btn";
      hostDisconnectNoticeEl.append(hostDisconnectDotEl, hostDisconnectTextEl, hostDisconnectBtnEl);
      const scrollToBottomBtn = document.createElement("button");
      scrollToBottomBtn.type = "button";
      scrollToBottomBtn.className = "term-scroll-bottom-btn";
      scrollToBottomBtn.dataset.visible = "false";
      scrollToBottomBtn.dataset.newOutput = "false";
      scrollToBottomBtn.setAttribute("aria-label", "回到底部");
      scrollToBottomBtn.title = "回到底部";
      scrollToBottomBtn.hidden = true;
      const scrollToBottomDotEl = document.createElement("span");
      scrollToBottomDotEl.className = "term-scroll-bottom-dot";
      scrollToBottomDotEl.setAttribute("aria-hidden", "true");
      const scrollToBottomIconWrap = document.createElement("span");
      scrollToBottomIconWrap.className = "term-scroll-bottom-icon-wrap";
      scrollToBottomIconWrap.setAttribute("aria-hidden", "true");
      scrollToBottomIconWrap.innerHTML = SCROLL_BOTTOM_ICON_SVG;
      const scrollToBottomLabelEl = document.createElement("span");
      scrollToBottomLabelEl.className = "term-scroll-bottom-label";
      scrollToBottomLabelEl.textContent = "回到底部";
      scrollToBottomBtn.append(scrollToBottomDotEl, scrollToBottomIconWrap, scrollToBottomLabelEl);
      paneEl.append(hostDisconnectNoticeEl, paneInnerEl, scrollToBottomBtn);
      dom.parkingEl.append(paneEl);
      const TerminalCtor = window.Terminal;
      const FitAddonCtor = window.FitAddon?.FitAddon;
      const WebLinksCtor = window.WebLinksAddon?.WebLinksAddon;
      const initDims = resolveInitialTerminalDims(session);
      const term = TerminalCtor ? new TerminalCtor({
        allowProposedApi: true,
        cols: initDims.cols,
        rows: initDims.rows,
        fontFamily: TERM_FONT_FAMILY,
        fontSize: state.currentTermFontSize,
        lineHeight: TERM_LINE_HEIGHT,
        cursorBlink: true,
        scrollback: 5e3,
        macOptionIsMeta: false,
        theme: xtermTheme(),
        linkHandler: {
          activate: (_event, uri) => {
            openTerminalExternalUrl(uri);
          }
        }
      }) : null;
      let fitAddon = null;
      if (term) {
        activateTerminalUnicodeProvider(term);
        if (FitAddonCtor) {
          fitAddon = new FitAddonCtor();
          term.loadAddon(fitAddon);
        }
        if (WebLinksCtor) {
          const linksAddon = new WebLinksCtor((_event, uri) => {
            openTerminalExternalUrl(uri);
          });
          term.loadAddon(linksAddon);
        }
        term.open(paneInnerEl);
      }
      const parsedKey = parseTabKey(session.id);
      const hostId = normalizeHostId(session.host_id ?? parsedKey.hostId);
      const remoteSessionId = session.remote_session_id || parsedKey.sessionId;
      const initialHost = hostId !== LOCAL_HOST_ID ? actions.getHostById(hostId) : void 0;
      const initialHostDisconnected = Boolean(
        initialHost && !initialHost.connected && initialHost.disconnectReason === "dropped"
      );
      const entry = {
        id: session.id,
        hostId,
        remoteSessionId,
        session: {
          ...session,
          id: session.id,
          host_id: hostId,
          remote_session_id: remoteSessionId
        },
        paneEl,
        paneInnerEl,
        hostDisconnectNoticeEl,
        hostDisconnectTextEl,
        hostDisconnectBtnEl,
        hostDisconnected: initialHostDisconnected,
        scrollToBottomBtn,
        scrollToBottomLabelEl,
        scrollToBottomVisible: false,
        scrollToBottomHasNewOutput: false,
        scrollToBottomRenderedNewOutput: false,
        term,
        fitAddon,
        ws: null,
        wsConnectTimer: 0,
        connecting: false,
        hasConnectedOnce: false,
        suspended: false,
        disconnected: false,
        reconnectTimer: 0,
        stableOpenTimer: 0,
        reconnectAttempts: 0,
        imeController: null,
        cleanupListeners: null,
        pendingInput: [],
        pendingInputBytes: 0,
        pendingInputOverflow: false,
        lastCols: 0,
        lastRows: 0,
        lastInnerWidth: 0,
        lastInnerHeight: 0,
        lastFontSize: 0,
        awaitingReplay: session.status === "running" && !state.remoteMode && !actions.isNativeRendererActive(),
        replayHadBytes: false,
        pendingRedrawOnFit: false,
        replayFallbackTimer: 0,
        replaySeq: 0,
        kittyKeyboardActive: Boolean(session.kitty_keyboard_active),
        pinBottomUntil: 0,
        wasAtBottomBeforeGeometry: false,
        savedScrollTop: null,
        outputBytes: 0,
        outputDecoder: new TextDecoder("utf-8", { fatal: false }),
        outputLineBuf: "",
        outputLineFlushTimer: 0,
        pendingWriteChunks: [],
        pendingWriteBytes: 0,
        inFlightWriteBytes: 0,
        writeFlushHandle: 0,
        writeFlushUsesTimeout: false,
        writeEpoch: 0,
        writeDrainWaiters: [],
        artifactScanWindowStart: 0,
        artifactScanWindowBytes: 0,
        exitNoticeShown: false,
        unread: Boolean(session.unread_since) && (!state.isPageVisible || !actions.isTabDisplayed(session.id)),
        disposed: false
      };
      if (term) {
        const tabListenersAbort = new AbortController();
        const tabSignal = tabListenersAbort.signal;
        const disposables = [];
        disposables.push(
          registerOsc52ClipboardHandler(
            term,
            () => !entry.disposed && state.isPageVisible && actions.isWindowVisible() && actions.isTabDisplayed(entry.id)
          )
        );
        entry.cleanupListeners = () => {
          tabListenersAbort.abort();
          for (const disposable of disposables) {
            try {
              disposable?.dispose();
            } catch {
            }
          }
        };
        scrollToBottomBtn.addEventListener("mousedown", (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
        }, { signal: tabSignal });
        scrollToBottomBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (entry.disposed || !entry.term) return;
          const slotIdx = state.slotSessionIds.indexOf(entry.id);
          if (slotIdx >= 0 && (slotIdx !== state.focusedSlotIndex || state.activeSessionId !== entry.id)) {
            actions.focusSlot(slotIdx, false);
          }
          actions.acknowledgeSession(entry.id);
          entry.savedScrollTop = null;
          actions.pinTabToBottom(entry);
          actions.focusTerminalEntry(entry);
        }, { signal: tabSignal });
        term.attachCustomKeyEventHandler?.((ev) => {
          if (ev.type === "keydown" && ev.metaKey && ev.altKey && ev.shiftKey && !ev.ctrlKey && ev.code === "KeyI") {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
              void actions.flushImeTrace("shortcut", true);
            }
            return false;
          }
          if (ev.type === "keydown" && isToggleFpsHudShortcut(ev, state.isMac)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
              actions.toggleTerminalFpsHud?.({ notifyHost: true });
            }
            return false;
          }
          if (ev.type === "keydown" || ev.type === "keypress") {
            if (entry.imeController && !entry.imeController.handleCustomKeyEvent(ev)) {
              return false;
            }
          }
          if (ev.type !== "keydown") return true;
          const key = ev.key.toLowerCase();
          if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.code === "KeyW" || key === "w")) {
            if (ev.repeat) {
              ev.preventDefault();
              ev.stopPropagation();
              return false;
            }
            if (actions.closeTopOpenGuestDialog() || actions.closeTransientOverlay() || actions.closeFocusedSession()) {
              ev.preventDefault();
              ev.stopPropagation();
            }
            return false;
          }
          if (ev.isComposing || ev.keyCode === 229) return true;
          if (ev.key === "Enter" && ev.shiftKey && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
            ev.preventDefault();
            ev.stopPropagation();
            const useCsiU = entry.session.tool_kind !== "shell" || entry.kittyKeyboardActive;
            sendTerminalInputChunk(entry, useCsiU ? "\x1B[13;2u" : "\x1B\r");
            return false;
          }
          if (ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey) {
            if (key === "c" && term.hasSelection()) {
              const sel = term.getSelection();
              if (sel) {
                writeTerminalClipboard(sel);
              }
              return false;
            }
            if (key === "v") {
              return false;
            }
          }
          if (state.previewController?.isLightboxOpen()) {
            const matchedAction2 = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
            if (matchedAction2 === "zoom_in" || matchedAction2 === "zoom_out" || matchedAction2 === "zoom_reset") {
              ev.preventDefault();
              ev.stopPropagation();
              if (!ev.repeat) {
                state.previewController.zoomLightbox(
                  matchedAction2 === "zoom_in" ? "in" : matchedAction2 === "zoom_out" ? "out" : "reset"
                );
              }
              return false;
            }
            if (matchPaneDirectionShortcut(ev, state.isMac) !== null || matchTabNumberShortcut(ev, state.isMac) !== null || matchedAction2 !== null) {
              ev.preventDefault();
              ev.stopPropagation();
              return false;
            }
          }
          const paneDir = matchPaneDirectionShortcut(ev, state.isMac);
          if (paneDir !== null) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
              actions.focusPaneInDirection(paneDir);
            }
            return false;
          }
          const tabNum = matchTabNumberShortcut(ev, state.isMac);
          if (tabNum !== null) {
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
              actions.switchToTabByNumber(tabNum);
            }
            return false;
          }
          const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
          if (matchedAction) {
            if (matchedAction === "toggle_zoom" && !actions.isMultiPane()) {
              return true;
            }
            if (matchedAction === "clear_terminal" && (state.quickLaunchOpen || state.jumpPaletteOpen)) {
              return true;
            }
            ev.preventDefault();
            ev.stopPropagation();
            if (!ev.repeat) {
              actions.executeShortcutAction(matchedAction, { sourceSessionId: session.id });
            }
            return false;
          }
          return true;
        });
        const cancelBottomPin = () => {
          entry.pinBottomUntil = 0;
          entry.wasAtBottomBeforeGeometry = false;
        };
        paneInnerEl.addEventListener("wheel", (ev) => {
          if (ev.deltaY < 0) cancelBottomPin();
        }, { passive: true, capture: true, signal: tabSignal });
        paneInnerEl.addEventListener("keydown", (ev) => {
          if (ev.key === "PageUp" || ev.key === "Home" && ev.shiftKey) {
            cancelBottomPin();
          }
        }, { capture: true, signal: tabSignal });
        const viewportEl = paneInnerEl.querySelector(".xterm-viewport");
        viewportEl?.addEventListener("pointerdown", (ev) => {
          const rect = viewportEl.getBoundingClientRect();
          const scrollbarWidth = Math.max(16, viewportEl.offsetWidth - viewportEl.clientWidth);
          if (ev.clientX >= rect.right - scrollbarWidth && ev.clientX <= rect.right) {
            cancelBottomPin();
          }
        }, { capture: true, passive: true, signal: tabSignal });
        let pinScrolling = false;
        const enforceBottomPinIfNeeded = () => {
          if (pinScrolling || entry.disposed) return;
          const lockDuringGeometry = actions.isGeometrySuspended() && entry.wasAtBottomBeforeGeometry;
          const lockAfterGeometry = entry.pinBottomUntil > performance.now();
          if (!lockDuringGeometry && !lockAfterGeometry) return;
          const maxScrollTop = viewportEl ? Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight) : 0;
          const driftedViewport = Boolean(viewportEl && maxScrollTop - viewportEl.scrollTop > 2);
          if (!actions.isTerminalAtBottom(term, 1) || driftedViewport) {
            pinScrolling = true;
            try {
              actions.pinTabToBottom(entry);
            } finally {
              pinScrolling = false;
            }
          }
        };
        const handleScrollTransition = () => {
          enforceBottomPinIfNeeded();
          actions.syncScrollToBottomButton(entry);
        };
        disposables.push(term.onScroll?.(handleScrollTransition));
        disposables.push(term.onLineFeed?.(() => {
          actions.syncScrollToBottomButton(entry);
        }));
        disposables.push(term.buffer?.onBufferChange?.(() => {
          actions.syncScrollToBottomButton(entry);
        }));
        viewportEl?.addEventListener("scroll", handleScrollTransition, { passive: true, signal: tabSignal });
        attachMouseTrackingLinkHandler({
          term,
          paneInnerEl,
          isMac: state.isMac,
          isDisposed: () => entry.disposed,
          onFocusTerminal: () => actions.focusTerminalEntry(entry),
          onOpenUrl: (uri) => openTerminalExternalUrl(uri),
          onOpenFile: (filePath) => {
            void state.previewController?.openFilePath(filePath, entry.session.cwd ?? null, {
              sessionId: entry.id,
              returnTab: "artifacts",
              recordArtifact: true
            });
          },
          signal: tabSignal
        });
        paneEl.addEventListener("pointerdown", (ev) => {
          if (ev.target instanceof Element && ev.target.closest('button, a, input, select, textarea, [role="button"]')) {
            return;
          }
          const targetInXterm = ev.target instanceof Element && Boolean(ev.target.closest(".xterm"));
          const slotIdx = state.slotSessionIds.indexOf(entry.id);
          if (slotIdx >= 0 && (slotIdx !== state.focusedSlotIndex || state.activeSessionId !== entry.id)) {
            actions.focusSlot(slotIdx, false);
          }
          actions.acknowledgeSession(entry.id);
          if (targetInXterm) {
            if (!document.hasFocus()) {
              actions.requestGuestFrameFocus();
              requestAnimationFrame(() => {
                if (!entry.disposed && state.isPageVisible && state.activeSessionId === entry.id) {
                  entry.term?.focus();
                }
              });
            }
            return;
          }
          actions.focusTerminalEntry(entry);
        }, { signal: tabSignal });
        term.registerLinkProvider?.(
          createTerminalFileLinkProvider(term, (rawPath) => {
            void state.previewController?.openFilePath(rawPath, entry.session.cwd ?? null, {
              sessionId: entry.id,
              returnTab: "artifacts",
              recordArtifact: true
            });
          })
        );
        entry.imeController = attachTerminalImeController({
          term,
          paneInnerEl,
          isDisposed: () => entry.disposed,
          sendInput: (chunk) => sendTerminalInputChunk(entry, chunk),
          requestGuestFrameFocus: () => actions.requestGuestFrameFocus(),
          requestNativeImeReset: (stage, reason) => {
            if (window.parent && window.parent !== window) {
              window.parent.postMessage({ type: "reset-ime-context", stage, reason }, "*");
            }
          },
          uploadImeTrace: (payload) => {
            void actions.uploadImeTrace(payload);
          }
        });
      }
      hostDisconnectBtnEl.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (entry.disposed || entry.hostId === LOCAL_HOST_ID) return;
        const compactLabel = actions.getCompactHostLabel(entry.hostId);
        hostDisconnectBtnEl.disabled = true;
        hostDisconnectBtnEl.textContent = "重连中…";
        hostDisconnectTextEl.textContent = `正在重连 ${compactLabel}…`;
        hostDisconnectNoticeEl.dataset.connecting = "true";
        void actions.ensureHostConnected(entry.hostId).then((res) => {
          if (entry.disposed) return;
          if (res.ok) {
            entry.hostDisconnected = false;
            entry.disconnected = false;
            entry.reconnectAttempts = 0;
            syncTabHostDisconnectNotice(entry);
            actions.renderTabBar();
            actions.renderSlotHeaders();
            actions.renderInfoBar();
            actions.syncTabStreams();
            actions.scheduleNativeLayoutSync({ immediate: true, force: true });
            void actions.syncSessionsFromServer(false);
          } else {
            syncTabHostDisconnectNotice(entry);
            if (res.error) {
              hostDisconnectTextEl.textContent = `${compactLabel} 重连失败：${res.error}`;
            }
          }
        });
      });
      state.tabs.set(session.id, entry);
      syncTabHostDisconnectNotice(entry);
      if (entry.session.status === "exited") {
        writeExitNotice(entry, entry.session.exit_code ?? null);
      } else if (!opts.deferConnect && shouldStreamTab(entry)) {
        void connectTabWs(entry);
      }
      return entry;
    }
    function disposeTab(id) {
      const tab = state.tabs.get(id);
      if (!tab) return;
      tab.disposed = true;
      actions.detachTabWebFpsHud?.(id);
      window.clearTimeout(tab.wsConnectTimer);
      tab.wsConnectTimer = 0;
      window.clearTimeout(tab.reconnectTimer);
      window.clearTimeout(tab.stableOpenTimer);
      window.clearTimeout(tab.outputLineFlushTimer);
      cancelPendingReplay(tab);
      clearPendingWrites(tab);
      tab.outputLineFlushTimer = 0;
      tab.outputLineBuf = "";
      tab.imeController?.dispose();
      tab.imeController = null;
      tab.cleanupListeners?.();
      tab.cleanupListeners = null;
      if (tab.ws) {
        try {
          tab.ws.close();
        } catch {
        }
        tab.ws = null;
      }
      try {
        tab.term?.dispose();
      } catch {
      }
      tab.paneEl?.remove();
      state.tabs.delete(id);
      state.prevAgentStates.delete(id);
      if (state.attentionToastSessionId === id) {
        actions.hideAttentionToast();
      }
      state.previewController?.onSessionClosed(id);
    }
    actions.scheduleOutputSettleSync = scheduleOutputSettleSync;
    actions.flushPendingInput = flushPendingInput;
    actions.sendWsJson = sendWsJson;
    actions.sendTerminalInputChunk = sendTerminalInputChunk;
    actions.ensureTab = ensureTab;
    actions.syncTabHostDisconnectNotice = syncTabHostDisconnectNotice;
    actions.showReconnectBanner = showReconnectBanner;
    actions.suspendTabWs = suspendTabWs;
    actions.syncTabStreams = syncTabStreams;
    actions.connectTabWs = connectTabWs;
    actions.disposeTab = disposeTab;
  }

  // terminal/slots.ts
  function createSlotNode(ctx, index, col, row) {
    const { state, actions } = ctx;
    const slotEl = document.createElement("div");
    slotEl.className = "term-slot";
    slotEl.dataset.slotIndex = String(index);
    slotEl.dataset.focused = "false";
    slotEl.dataset.empty = "true";
    const headEl = document.createElement("div");
    headEl.className = "term-slot-head";
    headEl.draggable = true;
    const metaEl = document.createElement("div");
    metaEl.className = "term-slot-meta";
    const dotEl = document.createElement("span");
    dotEl.className = "term-slot-dot";
    dotEl.setAttribute("aria-hidden", "true");
    const hostBadgeEl = document.createElement("span");
    hostBadgeEl.className = "term-host-badge term-slot-host-badge";
    hostBadgeEl.hidden = true;
    const titleEl = document.createElement("span");
    titleEl.className = "term-slot-title";
    const statePillEl = document.createElement("span");
    statePillEl.className = "term-state-pill term-slot-state";
    statePillEl.hidden = true;
    const proxyEl = document.createElement("button");
    proxyEl.type = "button";
    proxyEl.className = "term-slot-proxy";
    proxyEl.setAttribute("aria-haspopup", "dialog");
    proxyEl.setAttribute("aria-expanded", "false");
    proxyEl.setAttribute("aria-controls", "term-proxy-popover");
    proxyEl.hidden = true;
    metaEl.append(dotEl, hostBadgeEl, titleEl, statePillEl, proxyEl);
    const actionsEl = document.createElement("div");
    actionsEl.className = "term-slot-actions";
    const collapseBtn = document.createElement("button");
    collapseBtn.type = "button";
    collapseBtn.className = "quiet-button term-slot-btn term-slot-btn-collapse";
    collapseBtn.dataset.slotAction = "collapse";
    collapseBtn.title = "折叠窗格";
    collapseBtn.setAttribute("aria-label", "折叠窗格");
    collapseBtn.innerHTML = SLOT_ICONS.collapse;
    const zoomBtn = document.createElement("button");
    zoomBtn.type = "button";
    zoomBtn.className = "quiet-button term-slot-btn";
    zoomBtn.dataset.slotAction = "zoom";
    zoomBtn.setAttribute("aria-pressed", "false");
    zoomBtn.title = "全屏此终端 (⌘⇧↩)";
    zoomBtn.setAttribute("aria-label", "全屏此终端");
    zoomBtn.innerHTML = SLOT_ICONS.expand;
    const restartBtnSlot = document.createElement("button");
    restartBtnSlot.type = "button";
    restartBtnSlot.className = "quiet-button term-slot-btn";
    restartBtnSlot.dataset.slotAction = "restart";
    restartBtnSlot.title = "重启会话";
    restartBtnSlot.setAttribute("aria-label", "重启会话");
    restartBtnSlot.innerHTML = SLOT_ICONS.restart;
    const clearBtnSlot = document.createElement("button");
    clearBtnSlot.type = "button";
    clearBtnSlot.className = "quiet-button term-slot-btn";
    clearBtnSlot.dataset.slotAction = "clear";
    clearBtnSlot.title = "清屏";
    clearBtnSlot.setAttribute("aria-label", "清屏");
    clearBtnSlot.innerHTML = SLOT_ICONS.clear;
    const closeBtnSlot = document.createElement("button");
    closeBtnSlot.type = "button";
    closeBtnSlot.className = "quiet-button term-slot-btn term-slot-btn-close";
    closeBtnSlot.dataset.slotAction = "close";
    closeBtnSlot.title = "关闭会话 (⌘W)";
    closeBtnSlot.setAttribute("aria-label", "关闭会话");
    closeBtnSlot.innerHTML = SLOT_ICONS.close;
    actionsEl.append(collapseBtn, zoomBtn, restartBtnSlot, clearBtnSlot, closeBtnSlot);
    headEl.append(metaEl, actionsEl);
    const railBtn = document.createElement("button");
    railBtn.type = "button";
    railBtn.className = "term-slot-rail";
    railBtn.dataset.slotAction = "expand-rail";
    railBtn.hidden = true;
    const railChevronEl = document.createElement("span");
    railChevronEl.className = "term-slot-rail-chevron";
    railChevronEl.setAttribute("aria-hidden", "true");
    railChevronEl.innerHTML = SLOT_ICONS.chevronRight;
    const railDotEl = document.createElement("span");
    railDotEl.className = "term-slot-rail-dot";
    railDotEl.setAttribute("aria-hidden", "true");
    const railTitleEl = document.createElement("span");
    railTitleEl.className = "term-slot-rail-title";
    railBtn.append(railChevronEl, railDotEl, railTitleEl);
    const bodyEl = document.createElement("div");
    bodyEl.className = "term-slot-body";
    const emptySlotEl = document.createElement("div");
    emptySlotEl.className = "term-slot-empty";
    const emptyHint = document.createElement("p");
    emptyHint.className = "term-slot-empty-label";
    emptyHint.textContent = "空闲窗格";
    const emptyHostPickerEl = document.createElement("div");
    emptyHostPickerEl.className = "term-host-picker term-host-picker-compact term-slot-empty-host-picker";
    emptyHostPickerEl.setAttribute("role", "group");
    emptyHostPickerEl.setAttribute("aria-label", "窗格新建终端主机");
    emptyHostPickerEl.hidden = true;
    const emptyActions = document.createElement("div");
    emptyActions.className = "term-slot-empty-actions";
    const emptyNewBtn = document.createElement("button");
    emptyNewBtn.type = "button";
    emptyNewBtn.className = "quiet-button term-slot-empty-btn";
    emptyNewBtn.dataset.slotEmptyAction = "new-shell";
    emptyNewBtn.innerHTML = `${SLOT_ICONS.plus}<span>新建空白终端</span>`;
    const emptyLauncherBtnSlot = document.createElement("button");
    emptyLauncherBtnSlot.type = "button";
    emptyLauncherBtnSlot.className = "quiet-button term-slot-empty-btn";
    emptyLauncherBtnSlot.dataset.slotEmptyAction = "launcher";
    emptyLauncherBtnSlot.innerHTML = `${SLOT_ICONS.play}<span>启动 AI 工具</span>`;
    emptyActions.append(emptyLauncherBtnSlot, emptyNewBtn);
    const emptyAttachWrapEl = document.createElement("div");
    emptyAttachWrapEl.className = "term-slot-attach-list";
    emptyAttachWrapEl.hidden = true;
    emptySlotEl.append(emptyHint, emptyHostPickerEl, emptyActions, emptyAttachWrapEl);
    bodyEl.append(emptySlotEl);
    slotEl.append(railBtn, headEl, bodyEl);
    const node = {
      index,
      col,
      row,
      slotEl,
      headEl,
      metaEl,
      actionsEl,
      dotEl,
      hostBadgeEl,
      titleEl,
      statePillEl,
      proxyEl,
      collapseBtn,
      zoomBtn,
      restartBtn: restartBtnSlot,
      clearBtn: clearBtnSlot,
      closeBtn: closeBtnSlot,
      railBtn,
      railChevronEl,
      railDotEl,
      railTitleEl,
      bodyEl,
      emptyEl: emptySlotEl,
      emptyHostPickerEl,
      emptyNewBtn,
      emptyLauncherBtn: emptyLauncherBtnSlot,
      emptyAttachWrapEl,
      mountedSessionId: null
    };
    slotEl.addEventListener("pointerdown", (ev) => {
      if (!actions.isMultiPane() || state.collapsedSlots.has(node.index)) return;
      const target = ev.target instanceof Element ? ev.target : null;
      const isInteractive = Boolean(target?.closest('button, a, input, select, textarea, [role="button"]'));
      const isTitleOrRename = Boolean(target?.closest(".term-slot-title, .term-inline-rename"));
      const targetInXterm = Boolean(target?.closest(".xterm"));
      const sid = state.slotSessionIds[node.index] ?? null;
      if (!targetInXterm || node.index !== state.focusedSlotIndex || state.activeSessionId !== sid) {
        actions.focusSlot(node.index, !isInteractive && !isTitleOrRename && !targetInXterm);
      }
      if (!isInteractive && sid) {
        actions.acknowledgeSession(sid);
      }
    });
    titleEl.addEventListener("dblclick", (ev) => {
      const sid = state.slotSessionIds[node.index];
      if (!sid || !state.tabs.has(sid)) return;
      ev.stopPropagation();
      ev.preventDefault();
      const resolved = actions.resolveSessionDisplayTitle(sid);
      actions.beginInlineRename({
        hiddenTargetEl: titleEl,
        draggableAncestorEl: headEl,
        mountParentEl: metaEl,
        insertBeforeEl: titleEl.nextSibling,
        targetSessionId: sid,
        slotIndex: node.index,
        initialValue: actions.getSessionCustomName(sid) ?? "",
        placeholder: resolved.primary,
        ariaLabel: "重命名会话",
        onCommit: (nextName) => {
          actions.setSessionCustomName(sid, nextName);
        }
      });
    });
    headEl.addEventListener("dblclick", (ev) => {
      if (ev.target instanceof Element && ev.target.closest("button, a, input, select, .term-slot-title, .term-inline-rename")) {
        return;
      }
      ev.preventDefault();
      actions.toggleZoomForSlot(node.index);
    });
    proxyEl.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const sid = state.slotSessionIds[node.index];
      if (sid) actions.openProxyPopover(sid, proxyEl);
    });
    collapseBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.collapseSlot(node.index);
    });
    railBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.expandSlot(node.index, true);
    });
    zoomBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.toggleZoomForSlot(node.index);
    });
    restartBtnSlot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const sid = state.slotSessionIds[node.index];
      if (sid) void actions.restartSession(sid, restartBtnSlot);
    });
    clearBtnSlot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const sid = state.slotSessionIds[node.index];
      if (!sid) return;
      actions.focusSlot(node.index, true);
      if (actions.isNativeRendererActive()) {
        actions.sendNativeTerminalAction({
          slotId: `slot-${node.index}`,
          sessionId: sid,
          action: "clear"
        });
        actions.focusNativeSlot(node.index);
        return;
      }
      const tab = state.tabs.get(sid);
      tab?.term?.clear();
      actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
      actions.focusTerminalEntry(tab);
    });
    closeBtnSlot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const sid = state.slotSessionIds[node.index];
      if (sid) {
        void actions.closeSession(sid);
      } else {
        actions.collapseEmptySlot(node.index);
      }
    });
    emptyNewBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.focusSlot(node.index, false);
      void actions.createShellSession(node.index);
    });
    emptyLauncherBtnSlot.addEventListener("click", (ev) => {
      ev.stopPropagation();
      actions.focusSlot(node.index, false);
      actions.openQuickLaunch(node.index, emptyLauncherBtnSlot);
    });
    headEl.addEventListener("dragstart", (ev) => {
      if (ev.target instanceof Element && ev.target.closest("button, a, input, select")) {
        ev.preventDefault();
        return;
      }
      state.draggingSlotIndex = node.index;
      slotEl.dataset.dragging = "true";
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "move";
        try {
          ev.dataTransfer.setData(TERM_SLOT_DRAG_MIME, String(node.index));
        } catch {
        }
      }
    });
    headEl.addEventListener("dragend", () => {
      state.draggingSlotIndex = null;
      for (const other of state.slotNodes) {
        delete other.slotEl.dataset.dragging;
        delete other.slotEl.dataset.dragOver;
      }
    });
    slotEl.addEventListener("dragover", (ev) => {
      const types = Array.from(ev.dataTransfer?.types || []);
      const isSlotDrag = state.draggingSlotIndex !== null || types.includes(TERM_SLOT_DRAG_MIME);
      if (!isSlotDrag || state.draggingSlotIndex === node.index) return;
      ev.preventDefault();
      if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
      slotEl.dataset.dragOver = "true";
    });
    slotEl.addEventListener("dragleave", (ev) => {
      if (!slotEl.contains(ev.relatedTarget)) {
        delete slotEl.dataset.dragOver;
      }
    });
    slotEl.addEventListener("drop", (ev) => {
      const dt = ev.dataTransfer;
      const types = Array.from(dt?.types || []);
      const hasSlotMime = types.includes(TERM_SLOT_DRAG_MIME);
      if (state.draggingSlotIndex === null && !hasSlotMime) {
        return;
      }
      ev.preventDefault();
      let sourceIdx = state.draggingSlotIndex;
      if (sourceIdx === null && dt) {
        const raw = dt.getData(TERM_SLOT_DRAG_MIME).trim();
        if (/^\d+$/.test(raw)) {
          sourceIdx = Number.parseInt(raw, 10);
        }
      }
      state.draggingSlotIndex = null;
      for (const other of state.slotNodes) {
        delete other.slotEl.dataset.dragging;
        delete other.slotEl.dataset.dragOver;
      }
      if (sourceIdx !== null && sourceIdx !== node.index && sourceIdx >= 0 && sourceIdx < state.slotSessionIds.length) {
        actions.swapSlots(sourceIdx, node.index);
      }
    });
    return node;
  }
  function renderEmptySlotAttachOptions(ctx, node, unassigned) {
    const { state, actions } = ctx;
    if (unassigned.length === 0) {
      node.emptyAttachWrapEl.hidden = true;
      node.emptyAttachWrapEl.dataset.sig = "";
      node.emptyAttachWrapEl.replaceChildren();
      return;
    }
    const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
    const sig = unassigned.map((id) => {
      const t = state.tabs.get(id);
      const resolved = actions.resolveSessionDisplayTitle(id, duplicateOrdinals);
      return `${id}:${t?.hostId || ""}:${t ? actions.getHostLabel(t.hostId) : ""}:${resolved.primary}:${resolved.secondary}:${resolved.ordinal}`;
    }).join("|");
    if (node.emptyAttachWrapEl.dataset.sig === sig && !node.emptyAttachWrapEl.hidden) {
      return;
    }
    node.emptyAttachWrapEl.dataset.sig = sig;
    node.emptyAttachWrapEl.hidden = false;
    const frag = document.createDocumentFragment();
    const attachLabel = document.createElement("span");
    attachLabel.className = "term-slot-attach-label";
    attachLabel.textContent = "移入已有会话";
    frag.append(attachLabel);
    const quickIds = unassigned.slice(0, 3);
    for (const sid of quickIds) {
      const t = state.tabs.get(sid);
      if (!t) continue;
      const resolved = actions.resolveSessionDisplayTitle(sid, duplicateOrdinals);
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = "quiet-button term-slot-attach-pill";
      pill.dataset.slotAttachSession = sid;
      const showHost = actions.shouldShowHostBadge(t.hostId);
      const fullHostLabel = showHost ? actions.getHostLabel(t.hostId) : "";
      const compactHostLabel = showHost ? actions.getCompactHostLabel(t.hostId) : "";
      pill.title = `移入此窗格：${fullHostLabel ? `[${fullHostLabel}] ` : ""}${resolved.fullText}`;
      if (showHost) {
        const hostBadge = document.createElement("span");
        hostBadge.className = "term-host-badge term-slot-attach-host";
        hostBadge.dataset.hostKind = t.hostId === LOCAL_HOST_ID ? "local" : "ssh";
        hostBadge.textContent = compactHostLabel;
        hostBadge.title = actions.getHostBadgeTitle(t.hostId);
        pill.append(hostBadge);
      }
      const toolSpan = document.createElement("span");
      toolSpan.className = "term-slot-attach-tool";
      toolSpan.textContent = resolved.primary;
      pill.append(toolSpan);
      if (resolved.secondary) {
        const dirSpan = document.createElement("span");
        dirSpan.className = "term-slot-attach-dir";
        dirSpan.textContent = resolved.secondary;
        pill.append(dirSpan);
      }
      if (resolved.ordinal) {
        const ordSpan = document.createElement("span");
        ordSpan.className = "term-title-ordinal";
        ordSpan.textContent = resolved.ordinal;
        pill.append(ordSpan);
      }
      pill.addEventListener("click", (ev) => {
        ev.stopPropagation();
        actions.assignSessionToSlot(node.index, sid, true);
      });
      frag.append(pill);
    }
    if (unassigned.length > 3) {
      const select = document.createElement("select");
      select.className = "term-slot-attach-select";
      select.setAttribute("aria-label", "移入已有会话到此窗格");
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = `移入其他会话 (${unassigned.length})`;
      select.append(placeholder);
      for (const sid of unassigned) {
        const t = state.tabs.get(sid);
        if (!t) continue;
        const resolved = actions.resolveSessionDisplayTitle(sid, duplicateOrdinals);
        const opt = document.createElement("option");
        opt.value = sid;
        const hostPrefix = actions.shouldShowHostBadge(t.hostId) ? `[${actions.getHostLabel(t.hostId)}] ` : "";
        opt.textContent = `${hostPrefix}${resolved.fullText}`;
        select.append(opt);
      }
      select.addEventListener("change", () => {
        const picked = select.value;
        select.value = "";
        if (picked && state.tabs.has(picked)) {
          actions.assignSessionToSlot(node.index, picked, true);
        }
      });
      frag.append(select);
    }
    node.emptyAttachWrapEl.replaceChildren(frag);
  }
  function renderSlotHeaders(ctx) {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) return;
    const activeRename = actions.getActiveInlineRenameTarget?.();
    if (activeRename && activeRename.slotIndex !== void 0) {
      const renamedSlotSid = state.slotSessionIds[activeRename.slotIndex] ?? null;
      if (!renamedSlotSid || renamedSlotSid !== activeRename.targetSessionId) {
        actions.cancelInlineRename(false);
      }
    }
    const unassigned = actions.unassignedSessionIds();
    const def = actions.currentPresetDef();
    const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
    const distinctOccupiedHostIds = /* @__PURE__ */ new Set();
    for (const sid of state.slotSessionIds) {
      if (!sid) continue;
      const occupiedTab = state.tabs.get(sid);
      if (occupiedTab) distinctOccupiedHostIds.add(occupiedTab.hostId);
    }
    for (const node of state.slotNodes) {
      const sid = state.slotSessionIds[node.index] ?? null;
      const tab = sid ? state.tabs.get(sid) : null;
      const isFocused = node.index === state.focusedSlotIndex;
      const isZoomed = state.zoomedSlotIndex === node.index;
      const isCollapsed = state.zoomedSlotIndex === null && state.collapsedSlots.has(node.index);
      const isVerticalRail = actions.isColumnCollapsed(node.col);
      node.slotEl.dataset.focused = String(isFocused);
      node.slotEl.dataset.empty = String(!tab);
      node.slotEl.dataset.zoomedSlot = String(isZoomed);
      node.slotEl.dataset.collapsed = String(isCollapsed);
      if (isCollapsed) {
        node.slotEl.dataset.collapseOrientation = isVerticalRail ? "vertical" : "horizontal";
      } else {
        delete node.slotEl.dataset.collapseOrientation;
      }
      node.railBtn.hidden = !isCollapsed;
      const canCollapse = actions.canCollapseSlot(node.index);
      node.collapseBtn.hidden = isZoomed || !canCollapse;
      node.collapseBtn.disabled = !canCollapse;
      node.zoomBtn.setAttribute("aria-pressed", String(isZoomed));
      const zoomShortcutText = formatShortcutBinding(state.shortcutsConfig.bindings.toggle_zoom, state.isMac);
      node.zoomBtn.title = isZoomed ? `还原分屏 (${zoomShortcutText})` : `全屏此终端 (${zoomShortcutText})`;
      node.zoomBtn.setAttribute("aria-label", isZoomed ? "还原分屏" : "全屏此终端");
      const desiredZoomIcon = isZoomed ? SLOT_ICONS.restore : SLOT_ICONS.expand;
      if (node.zoomBtn.dataset.iconState !== (isZoomed ? "restore" : "expand")) {
        node.zoomBtn.dataset.iconState = isZoomed ? "restore" : "expand";
        node.zoomBtn.innerHTML = desiredZoomIcon;
      }
      const desiredChevronKey = isVerticalRail ? node.col === def.cols - 1 ? "left" : "right" : node.row === def.rows - 1 ? "up" : "down";
      if (node.railChevronEl.dataset.dir !== desiredChevronKey) {
        node.railChevronEl.dataset.dir = desiredChevronKey;
        node.railChevronEl.innerHTML = desiredChevronKey === "left" ? SLOT_ICONS.chevronLeft : desiredChevronKey === "right" ? SLOT_ICONS.chevronRight : desiredChevronKey === "up" ? SLOT_ICONS.chevronUp : SLOT_ICONS.chevronDown;
      }
      if (tab) {
        const s = tab.session;
        const agentState = effectiveAgentState(s);
        const isExited = agentState === "exited";
        const statusAttr = isExited ? "exited" : tab.unread ? "unread" : "running";
        node.slotEl.dataset.status = statusAttr;
        node.slotEl.dataset.agentState = agentState;
        node.slotEl.dataset.hostId = tab.hostId;
        if (tab.hostDisconnected) {
          node.slotEl.dataset.hostDisconnected = "true";
        } else {
          delete node.slotEl.dataset.hostDisconnected;
        }
        node.headEl.dataset.agentState = agentState;
        node.dotEl.title = tab.hostDisconnected ? `${actions.getHostLabel(tab.hostId)} 连接已断开` : agentStateLabel(agentState);
        const hostEligible = actions.shouldShowHostBadge(tab.hostId);
        const showSlotHostBadge = distinctOccupiedHostIds.size > 1 && hostEligible || Boolean(tab.hostDisconnected);
        const hostLabel = hostEligible || tab.hostDisconnected ? actions.getHostLabel(tab.hostId) : "";
        const compactHostLabel = showSlotHostBadge ? actions.getCompactHostLabel(tab.hostId) : "";
        const hostBadgeTitle = showSlotHostBadge ? actions.getHostBadgeTitle(tab.hostId) : "";
        if (showSlotHostBadge) {
          node.hostBadgeEl.hidden = false;
          node.hostBadgeEl.dataset.hostKind = tab.hostId === LOCAL_HOST_ID ? "local" : "ssh";
          if (node.hostBadgeEl.textContent !== compactHostLabel) {
            node.hostBadgeEl.textContent = compactHostLabel;
          }
          if (node.hostBadgeEl.title !== hostBadgeTitle) {
            node.hostBadgeEl.title = hostBadgeTitle;
          }
        } else {
          node.hostBadgeEl.hidden = true;
          node.hostBadgeEl.title = "";
          delete node.hostBadgeEl.dataset.hostKind;
        }
        const resolved = actions.resolveSessionDisplayTitle(tab.id, duplicateOrdinals);
        const titleKey = `${resolved.source}\0${resolved.primary}\0${resolved.secondary}\0${resolved.ordinal}`;
        node.titleEl.dataset.titleSource = resolved.source;
        if (node.titleEl.dataset.titleKey !== titleKey) {
          node.titleEl.dataset.titleKey = titleKey;
          const primaryEl = document.createElement("span");
          primaryEl.className = "term-slot-tool";
          primaryEl.textContent = resolved.primary;
          const children = [primaryEl];
          if (resolved.secondary) {
            const secEl = document.createElement("span");
            secEl.className = "term-slot-dir";
            secEl.textContent = resolved.secondary;
            children.push(secEl);
          }
          if (resolved.ordinal) {
            const ordEl = document.createElement("span");
            ordEl.className = "term-title-ordinal";
            ordEl.textContent = resolved.ordinal;
            children.push(ordEl);
          }
          node.titleEl.replaceChildren(...children);
        }
        if (node.titleEl.title !== "双击重命名会话") {
          node.titleEl.title = "双击重命名会话";
        }
        const pillText = agentState === "working" ? "" : agentStatePillText(agentState);
        if (pillText) {
          node.statePillEl.hidden = false;
          node.statePillEl.dataset.agentState = agentState;
          if (node.statePillEl.textContent !== pillText) {
            node.statePillEl.textContent = pillText;
          }
          node.statePillEl.title = s.last_line ? `${agentStateLabel(agentState)}：${s.last_line}` : agentStateLabel(agentState);
        } else {
          node.statePillEl.hidden = true;
          delete node.statePillEl.dataset.agentState;
        }
        const hostPrefix = hostLabel ? `[${hostLabel}] ` : "";
        const tooltipLines = [`${hostPrefix}${resolved.fullText} (${agentStateLabel(agentState)})`];
        if (s.cwd && !resolved.fullText.includes(s.cwd)) tooltipLines.push(s.cwd);
        if (s.last_line) tooltipLines.push(s.last_line);
        tooltipLines.push("双击标题可重命名会话");
        const tooltip = tooltipLines.join("\n");
        if (node.metaEl.title !== tooltip) node.metaEl.title = tooltip;
        const isRemoteHost = tab.hostId !== LOCAL_HOST_ID;
        const badge = formatProxyBadge(s, true, { isRemoteHost });
        node.proxyEl.hidden = false;
        node.proxyEl.dataset.mode = badge.mode;
        node.proxyEl.disabled = state.remoteMode;
        if (badge.mode === "proxy") {
          if (node.proxyEl.parentElement !== node.metaEl) {
            node.metaEl.append(node.proxyEl);
          }
          if (node.proxyEl.className !== "term-slot-proxy") {
            node.proxyEl.className = "term-slot-proxy";
          }
          if (node.proxyEl.dataset.renderKind !== "pill" || node.proxyEl.textContent !== badge.text) {
            node.proxyEl.dataset.renderKind = "pill";
            node.proxyEl.textContent = badge.text;
          }
          if (node.proxyEl.title !== badge.title) node.proxyEl.title = badge.title;
          const ariaLabel = `网络模式：${badge.text}`;
          if (node.proxyEl.getAttribute("aria-label") !== ariaLabel) {
            node.proxyEl.setAttribute("aria-label", ariaLabel);
          }
        } else {
          if (node.proxyEl.parentElement !== node.actionsEl) {
            node.actionsEl.insertBefore(node.proxyEl, node.collapseBtn);
          }
          if (node.proxyEl.className !== "quiet-button term-slot-btn term-slot-proxy") {
            node.proxyEl.className = "quiet-button term-slot-btn term-slot-proxy";
          }
          if (node.proxyEl.dataset.renderKind !== "icon") {
            node.proxyEl.dataset.renderKind = "icon";
            node.proxyEl.innerHTML = SLOT_ICONS.globe;
          }
          const directLabel = isRemoteHost ? "远端直连" : "本机直连";
          const directTitle = `${directLabel}（点击切换为固定出口）`;
          const directAria = `网络模式：${directLabel}`;
          if (node.proxyEl.title !== directTitle) node.proxyEl.title = directTitle;
          if (node.proxyEl.getAttribute("aria-label") !== directAria) {
            node.proxyEl.setAttribute("aria-label", directAria);
          }
        }
        node.restartBtn.hidden = false;
        node.clearBtn.hidden = false;
        node.closeBtn.hidden = false;
        node.closeBtn.title = "关闭会话 (⌘W)";
        node.closeBtn.setAttribute("aria-label", "关闭会话");
        node.emptyEl.hidden = true;
        const railLabel = resolved.source === "default" ? resolved.fullText : resolved.primary;
        if (node.railTitleEl.textContent !== railLabel) {
          node.railTitleEl.textContent = railLabel;
        }
        node.railBtn.title = `展开 ${hostPrefix}${railLabel}（${agentStateLabel(agentState)}）`;
        node.railBtn.setAttribute("aria-label", `展开窗格 ${railLabel}`);
      } else {
        node.slotEl.dataset.status = "empty";
        delete node.slotEl.dataset.agentState;
        delete node.slotEl.dataset.hostId;
        delete node.slotEl.dataset.hostDisconnected;
        delete node.headEl.dataset.agentState;
        node.dotEl.title = "";
        node.hostBadgeEl.hidden = true;
        node.hostBadgeEl.title = "";
        delete node.hostBadgeEl.dataset.hostKind;
        node.statePillEl.hidden = true;
        delete node.statePillEl.dataset.agentState;
        delete node.titleEl.dataset.titleSource;
        node.titleEl.title = "";
        if (node.titleEl.dataset.titleKey !== "__empty__") {
          node.titleEl.dataset.titleKey = "__empty__";
          const emptyTitleEl = document.createElement("span");
          emptyTitleEl.className = "term-slot-dir";
          emptyTitleEl.textContent = `窗格 ${node.index + 1}`;
          node.titleEl.replaceChildren(emptyTitleEl);
        }
        node.metaEl.title = `窗格 ${node.index + 1}`;
        node.proxyEl.hidden = true;
        node.restartBtn.hidden = true;
        node.clearBtn.hidden = true;
        node.closeBtn.hidden = false;
        node.closeBtn.title = "关闭空闲窗格 (⌘W)";
        node.closeBtn.setAttribute("aria-label", "关闭空闲窗格");
        node.emptyEl.hidden = false;
        node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell;
        node.emptyLauncherBtn.disabled = state.remoteMode;
        const emptyRailLabel = `窗格 ${node.index + 1}`;
        if (node.railTitleEl.textContent !== emptyRailLabel) {
          node.railTitleEl.textContent = emptyRailLabel;
        }
        node.railBtn.title = `展开 ${emptyRailLabel}`;
        node.railBtn.setAttribute("aria-label", `展开${emptyRailLabel}`);
        renderEmptySlotAttachOptions(ctx, node, unassigned);
      }
    }
    actions.renderHostPickers();
  }
  function parkTabPane(ctx, tab) {
    const { dom, actions } = ctx;
    if (tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== dom.parkingEl) {
      const atBottom = actions.isTerminalAtBottom(tab.term, 2);
      tab.wasAtBottomBeforeGeometry = atBottom;
      if (atBottom) {
        tab.savedScrollTop = null;
      } else {
        const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
        if (viewportEl) {
          tab.savedScrollTop = viewportEl.scrollTop;
        }
      }
    }
    if (tab.paneEl.parentElement !== dom.parkingEl) {
      dom.parkingEl.append(tab.paneEl);
    }
    tab.paneEl.hidden = true;
  }
  function mountTabPaneIntoSlot(tab, bodyEl) {
    const wasHidden = tab.paneEl.hidden || tab.paneEl.parentElement !== bodyEl;
    if (tab.paneEl.isConnected && !tab.paneEl.hidden && tab.paneEl.parentElement !== null && tab.paneEl.parentElement !== bodyEl) {
      const buf = tab.term?.buffer?.active;
      const atBottom = !buf || buf.baseY - buf.viewportY <= 2;
      tab.wasAtBottomBeforeGeometry = atBottom;
      if (atBottom) {
        tab.savedScrollTop = null;
      } else {
        const prevViewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
        if (prevViewportEl) {
          tab.savedScrollTop = prevViewportEl.scrollTop;
        }
      }
    }
    if (tab.paneEl.parentElement !== bodyEl) {
      bodyEl.append(tab.paneEl);
    }
    tab.paneEl.hidden = false;
    if (wasHidden) {
      const core = tab.term?._core;
      core?.viewport?.syncScrollArea?.(true);
      const viewportEl = tab.paneInnerEl.querySelector(".xterm-viewport");
      const buf = tab.term?.buffer?.active;
      const termAtBottom = !buf || buf.baseY - buf.viewportY <= 2;
      const shouldBeAtBottom = tab.wasAtBottomBeforeGeometry || tab.pinBottomUntil > performance.now() || tab.savedScrollTop === null && termAtBottom;
      if (shouldBeAtBottom) {
        tab.term?.scrollToBottom();
        if (viewportEl) {
          viewportEl.scrollTop = viewportEl.scrollHeight;
        }
      } else if (viewportEl && tab.savedScrollTop !== null) {
        viewportEl.scrollTop = tab.savedScrollTop;
      }
      core?.viewport?.syncScrollArea?.(true);
    }
  }
  function collapseSlot(ctx, slotIdx) {
    const { state, actions } = ctx;
    if (!actions.canCollapseSlot(slotIdx)) return;
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    state.collapsedSlots.add(slotIdx);
    if (state.focusedSlotIndex === slotIdx) {
      const count = actions.slotCount();
      let nextFocus = null;
      for (let i = 0; i < count; i++) {
        if (!state.collapsedSlots.has(i) && state.slotSessionIds[i] && state.tabs.has(state.slotSessionIds[i])) {
          nextFocus = i;
          break;
        }
      }
      if (nextFocus === null) {
        for (let i = 0; i < count; i++) {
          if (!state.collapsedSlots.has(i)) {
            nextFocus = i;
            break;
          }
        }
      }
      if (nextFocus !== null) {
        state.focusedSlotIndex = nextFocus;
      }
    }
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.reconcileStageLayout();
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.emitBadgeUpdate();
    if (state.isPageVisible) {
      requestAnimationFrame(() => {
        actions.applyPostGeometryPinAndFit(true, false);
        if (state.activeSessionId) {
          actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
      });
    }
  }
  function expandSlot(ctx, slotIdx, focusTerm = true) {
    const { state, actions } = ctx;
    if (!state.collapsedSlots.has(slotIdx)) return;
    actions.captureDisplayedBottomState(false);
    state.collapsedSlots.delete(slotIdx);
    state.focusedSlotIndex = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.reconcileStageLayout();
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.scrollActiveTabIntoView();
    actions.emitBadgeUpdate();
    actions.dismissAttentionToastIfDisplayed();
    if (state.isPageVisible) {
      requestAnimationFrame(() => {
        actions.applyPostGeometryPinAndFit(true, false);
        if (focusTerm && state.activeSessionId) {
          actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
      });
    }
  }
  function focusSlot(ctx, slotIdx, focusTerm = true) {
    const { state, actions } = ctx;
    const count = actions.slotCount();
    if (slotIdx < 0 || slotIdx >= count) return;
    if (state.collapsedSlots.has(slotIdx)) {
      expandSlot(ctx, slotIdx, focusTerm);
      return;
    }
    state.focusedSlotIndex = slotIdx;
    const sid = state.slotSessionIds[slotIdx] ?? null;
    state.activeSessionId = sid && state.tabs.has(sid) ? sid : null;
    if (state.activeSessionId) {
      const tab = state.tabs.get(state.activeSessionId);
      if (tab && state.isPageVisible && tab.unread) {
        tab.unread = false;
      }
    }
    actions.syncActiveWorkspaceFromState();
    renderSlotHeaders(ctx);
    actions.renderTabBar();
    actions.renderInfoBar();
    actions.scrollActiveTabIntoView();
    actions.emitBadgeUpdate();
    actions.dismissAttentionToastIfDisplayed();
    const focusedCwd = state.activeSessionId ? state.tabs.get(state.activeSessionId)?.session.cwd ?? null : null;
    state.previewController?.onFocusedSessionChanged(state.activeSessionId, focusedCwd);
    actions.scheduleNativeLayoutSync();
    if (focusTerm && state.activeSessionId && state.isPageVisible) {
      if (actions.isNativeRendererActive()) {
        actions.focusNativeSlot(slotIdx);
      } else {
        actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
      }
    }
  }
  function swapSlots(ctx, indexA, indexB) {
    const { state, actions } = ctx;
    if (indexA === indexB) return;
    if (indexA < 0 || indexB < 0 || indexA >= state.slotSessionIds.length || indexB >= state.slotSessionIds.length) {
      return;
    }
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    const temp = state.slotSessionIds[indexA];
    state.slotSessionIds[indexA] = state.slotSessionIds[indexB];
    state.slotSessionIds[indexB] = temp;
    if (state.focusedSlotIndex === indexA) state.focusedSlotIndex = indexB;
    else if (state.focusedSlotIndex === indexB) state.focusedSlotIndex = indexA;
    if (state.zoomedSlotIndex === indexA) state.zoomedSlotIndex = indexB;
    else if (state.zoomedSlotIndex === indexB) state.zoomedSlotIndex = indexA;
    const aCollapsed = state.collapsedSlots.has(indexA);
    const bCollapsed = state.collapsedSlots.has(indexB);
    if (aCollapsed !== bCollapsed) {
      if (bCollapsed) state.collapsedSlots.add(indexA);
      else state.collapsedSlots.delete(indexA);
      if (aCollapsed) state.collapsedSlots.add(indexB);
      else state.collapsedSlots.delete(indexB);
    }
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.commitLayoutAndRefresh(true, true);
  }
  function setZoomedSlot(ctx, slotIdx) {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) {
      state.zoomedSlotIndex = null;
      return;
    }
    actions.cancelInlineRename(false);
    actions.captureDisplayedBottomState(false);
    if (slotIdx === null) {
      state.zoomedSlotIndex = null;
    } else {
      state.collapsedSlots.clear();
      const clamped = clampNumber(slotIdx, 0, Math.max(0, actions.slotCount() - 1));
      state.zoomedSlotIndex = clamped;
      state.focusedSlotIndex = clamped;
    }
    actions.syncActiveFromFocusedSlot();
    actions.syncActiveWorkspaceFromState();
    actions.persistLayout();
    actions.commitLayoutAndRefresh(true, true);
  }
  function toggleZoomForSlot(ctx, slotIdx) {
    const { state, actions } = ctx;
    if (!actions.isMultiPane()) return;
    if (state.zoomedSlotIndex === slotIdx) {
      setZoomedSlot(ctx, null);
    } else {
      setZoomedSlot(ctx, slotIdx);
    }
  }

  // terminal/grid.ts
  function registerGrid(ctx) {
    const { dom, state, actions } = ctx;
    const boundApplyGridTrackTemplates = () => applyGridTrackTemplates(ctx);
    const boundResetWeightsToEqual = () => resetWeightsToEqual(ctx);
    const boundRenderSlotHeaders = () => renderSlotHeaders(ctx);
    const boundCollapseSlot = (slotIdx) => collapseSlot(ctx, slotIdx);
    const boundExpandSlot = (slotIdx, focusTerm = true) => expandSlot(ctx, slotIdx, focusTerm);
    const boundFocusSlot = (slotIdx, focusTerm = true) => focusSlot(ctx, slotIdx, focusTerm);
    const boundSwapSlots = (indexA, indexB) => swapSlots(ctx, indexA, indexB);
    const boundSetZoomedSlot = (slotIdx) => setZoomedSlot(ctx, slotIdx);
    const boundToggleZoomForSlot = (slotIdx) => toggleZoomForSlot(ctx, slotIdx);
    function ensureGridSkeleton() {
      const def = actions.currentPresetDef();
      const targetCount = def.cols * def.rows;
      const dimsChanged = state.builtGridCols !== def.cols || state.builtGridRows !== def.rows;
      if (!dimsChanged && state.slotNodes.length === targetCount) {
        return;
      }
      const available = [...state.slotNodes];
      const nextSlots = Array.from({ length: targetCount }, () => null);
      const claimed = /* @__PURE__ */ new Set();
      for (let i = 0; i < targetCount; i++) {
        const desiredSid = state.slotSessionIds[i] ?? null;
        if (!desiredSid) continue;
        const match = available.find((n) => !claimed.has(n) && n.mountedSessionId === desiredSid);
        if (match) {
          nextSlots[i] = match;
          claimed.add(match);
        }
      }
      const unclaimed = available.filter((n) => !claimed.has(n));
      const newFrag = document.createDocumentFragment();
      const finalizedSlots = [];
      for (let i = 0; i < targetCount; i++) {
        const col = i % def.cols;
        const row = Math.floor(i / def.cols);
        let node = nextSlots[i] ?? unclaimed.shift() ?? null;
        if (!node) {
          node = createSlotNode(ctx, i, col, row);
          newFrag.append(node.slotEl);
        } else {
          node.index = i;
          node.col = col;
          node.row = row;
          node.slotEl.dataset.slotIndex = String(i);
        }
        finalizedSlots.push(node);
      }
      for (const removedNode of unclaimed) {
        if (actions.isInlineRenameInside?.(removedNode.slotEl)) {
          actions.cancelInlineRename(false);
        }
        for (const child of Array.from(removedNode.bodyEl.children)) {
          if (child instanceof HTMLElement && child.classList.contains("term-pane")) {
            const sid = child.dataset.sessionId;
            const tab = sid ? state.tabs.get(sid) : null;
            if (tab) {
              parkTabPane(ctx, tab);
            } else {
              dom.parkingEl.append(child);
              child.hidden = true;
            }
          }
        }
        removedNode.mountedSessionId = null;
        removedNode.slotEl.remove();
      }
      state.slotNodes = finalizedSlots;
      if (newFrag.childNodes.length > 0) {
        dom.stageEl.append(newFrag);
      }
      if (dimsChanged) {
        rebuildGridSplitters(ctx, def.cols, def.rows);
      }
      actions.observeNativeSlotBodies();
    }
    function reconcileStageLayout() {
      const multi = actions.isMultiPane();
      const hasSessions = state.sessionsOrder.length > 0;
      dom.stageEl.dataset.layout = state.layoutPreset;
      dom.stageEl.dataset.multipane = String(multi);
      dom.stageEl.dataset.layoutMode = multi ? "multi" : "single";
      dom.stageEl.dataset.zoomed = String(multi && state.zoomedSlotIndex !== null);
      if (dom.zoomRestoreBtn) {
        dom.zoomRestoreBtn.hidden = !(hasSessions && multi && state.zoomedSlotIndex !== null);
      }
      ensureGridSkeleton();
      boundApplyGridTrackTemplates();
      if (!multi) {
        const singleNode = state.slotNodes[0];
        const singleId = state.slotSessionIds[0] && state.tabs.has(state.slotSessionIds[0]) ? state.slotSessionIds[0] : null;
        for (const [sid, tab] of state.tabs.entries()) {
          if (sid !== singleId) {
            parkTabPane(ctx, tab);
          }
        }
        if (singleNode) {
          if (actions.isInlineRenameInside?.(singleNode.headEl)) {
            actions.cancelInlineRename(false);
          }
          singleNode.slotEl.hidden = false;
          singleNode.slotEl.style.gridColumn = "1";
          singleNode.slotEl.style.gridRow = "1";
          singleNode.slotEl.style.width = "100%";
          singleNode.slotEl.style.height = "100%";
          singleNode.headEl.hidden = true;
          singleNode.railBtn.hidden = true;
          singleNode.slotEl.dataset.focused = "true";
          singleNode.slotEl.dataset.empty = String(!singleId);
          singleNode.slotEl.dataset.collapsed = "false";
          singleNode.slotEl.dataset.zoomedSlot = "false";
          delete singleNode.slotEl.dataset.collapseOrientation;
          if (singleId) {
            const tab = state.tabs.get(singleId);
            if (tab) {
              mountTabPaneIntoSlot(tab, singleNode.bodyEl);
              actions.syncScrollToBottomButton(tab);
              singleNode.mountedSessionId = singleId;
              singleNode.emptyEl.hidden = true;
            } else {
              singleNode.mountedSessionId = null;
              singleNode.emptyEl.hidden = false;
            }
          } else {
            singleNode.mountedSessionId = null;
            singleNode.emptyEl.hidden = false;
          }
        }
        actions.scheduleNativeLayoutSync();
        actions.syncWebFpsHud?.();
        return;
      }
      const desiredBySlot = /* @__PURE__ */ new Map();
      const assignedSet = /* @__PURE__ */ new Set();
      for (let i = 0; i < state.slotNodes.length; i++) {
        const rawId = state.slotSessionIds[i] ?? null;
        const validId = rawId && state.tabs.has(rawId) && !assignedSet.has(rawId) ? rawId : null;
        if (validId) assignedSet.add(validId);
        desiredBySlot.set(i, validId);
      }
      for (const [sid, tab] of state.tabs.entries()) {
        if (!assignedSet.has(sid)) {
          parkTabPane(ctx, tab);
        }
      }
      for (const node of state.slotNodes) {
        const targetId = desiredBySlot.get(node.index) ?? null;
        const isZoomedOut = state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== node.index;
        node.slotEl.hidden = isZoomedOut;
        node.slotEl.style.removeProperty("width");
        node.slotEl.style.removeProperty("height");
        node.headEl.hidden = false;
        if (state.zoomedSlotIndex !== null && state.zoomedSlotIndex === node.index) {
          node.slotEl.style.gridColumn = "1";
          node.slotEl.style.gridRow = "1";
        } else {
          node.slotEl.style.gridColumn = String(node.col * 2 + 1);
          node.slotEl.style.gridRow = String(node.row * 2 + 1);
        }
        if (targetId) {
          const tab = state.tabs.get(targetId);
          if (tab) {
            mountTabPaneIntoSlot(tab, node.bodyEl);
            actions.syncScrollToBottomButton(tab);
            node.mountedSessionId = targetId;
          }
        } else {
          node.mountedSessionId = null;
        }
      }
      for (const sNode of state.splitterNodes) {
        sNode.el.hidden = state.zoomedSlotIndex !== null;
      }
      boundRenderSlotHeaders();
      actions.scheduleNativeLayoutSync();
      actions.syncWebFpsHud?.();
    }
    function syncActiveFromFocusedSlot() {
      const count = actions.slotCount();
      state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, Math.max(0, count - 1));
      if (state.zoomedSlotIndex !== null && (state.zoomedSlotIndex < 0 || state.zoomedSlotIndex >= count || !actions.isMultiPane())) {
        state.zoomedSlotIndex = null;
      }
      const focusedSid = state.slotSessionIds[state.focusedSlotIndex] ?? null;
      state.activeSessionId = focusedSid && state.tabs.has(focusedSid) ? focusedSid : null;
      const activeCwd = state.activeSessionId ? state.tabs.get(state.activeSessionId)?.session.cwd ?? null : null;
      state.previewController?.onFocusedSessionChanged(state.activeSessionId, activeCwd);
    }
    function assignSessionToSlot(slotIdx, sessionId, focusTerm = true) {
      if (!state.tabs.has(sessionId)) return;
      actions.captureDisplayedBottomState(false);
      actions.syncActiveWorkspaceFromState();
      const count = actions.slotCount();
      const target = clampNumber(slotIdx, 0, Math.max(0, count - 1));
      for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
        const otherWs = state.workspaces[wIdx];
        if (otherWs.id === state.activeWorkspaceId) continue;
        let removed = false;
        for (let i = 0; i < otherWs.slotSessionIds.length; i++) {
          if (otherWs.slotSessionIds[i] === sessionId) {
            otherWs.slotSessionIds[i] = null;
            removed = true;
          }
        }
        if (removed) {
          actions.compactWorkspaceLayout(otherWs);
          if (actions.workspaceSessionIds(otherWs).length === 0) {
            state.workspaces.splice(wIdx, 1);
          }
        }
      }
      for (let i = 0; i < state.slotSessionIds.length; i++) {
        if (i !== target && state.slotSessionIds[i] === sessionId) {
          state.slotSessionIds[i] = null;
        }
      }
      state.slotSessionIds[target] = sessionId;
      state.pendingTargetSlotIndex = null;
      state.collapsedSlots.delete(target);
      state.focusedSlotIndex = target;
      if (state.zoomedSlotIndex !== null) {
        state.zoomedSlotIndex = target;
      }
      syncActiveFromFocusedSlot();
      actions.syncActiveWorkspaceFromState();
      actions.persistLayout();
      commitLayoutAndRefresh(focusTerm, true);
    }
    function collapseSplitLayoutToFit(opts = {}) {
      if (!actions.isMultiPane()) return false;
      const surviving = [];
      const seen = /* @__PURE__ */ new Set();
      for (const sid of state.slotSessionIds) {
        if (sid && state.tabs.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          surviving.push(sid);
        }
      }
      const targetPreset = smallestPresetForSessionCount(surviving.length, state.layoutPreset);
      if (targetPreset === state.layoutPreset && surviving.length > 0) {
        return false;
      }
      actions.captureDisplayedBottomState(false);
      const nextDef = LAYOUT_PRESET_MAP[targetPreset];
      const nextCount = nextDef.cols * nextDef.rows;
      state.layoutPreset = targetPreset;
      state.colWeights = equalWeights(nextDef.cols);
      state.rowWeights = equalWeights(nextDef.rows);
      state.zoomedSlotIndex = null;
      state.collapsedSlots.clear();
      state.pendingTargetSlotIndex = null;
      const nextSlots = Array.from({ length: nextCount }, (_, i) => surviving[i] ?? null);
      state.slotSessionIds = nextSlots;
      const prefId = opts.preferredFocusSessionId;
      if (prefId && nextSlots.includes(prefId)) {
        state.focusedSlotIndex = nextSlots.indexOf(prefId);
      } else if (surviving.length > 0) {
        const fallbackIdx = typeof opts.fallbackSlotIdx === "number" ? opts.fallbackSlotIdx : 0;
        state.focusedSlotIndex = clampNumber(fallbackIdx, 0, surviving.length - 1);
      } else {
        state.focusedSlotIndex = 0;
      }
      syncActiveFromFocusedSlot();
      actions.syncActiveWorkspaceFromState();
      actions.persistLayout();
      actions.renderLayoutMenuState();
      commitLayoutAndRefresh(opts.focusTerm ?? state.isPageVisible, true);
      return true;
    }
    function collapseEmptySlot(emptySlotIdx) {
      if (!actions.isMultiPane()) return false;
      if (emptySlotIdx < 0 || emptySlotIdx >= state.slotSessionIds.length) return false;
      if (state.slotSessionIds[emptySlotIdx]) return false;
      const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
      if (collapseSplitLayoutToFit({
        preferredFocusSessionId: prevFocusedSession,
        fallbackSlotIdx: Math.max(0, emptySlotIdx - 1),
        focusTerm: state.isPageVisible
      })) {
        return true;
      }
      let nearestIdx = -1;
      for (let offset = 1; offset < state.slotSessionIds.length; offset++) {
        const left = emptySlotIdx - offset;
        if (left >= 0 && state.slotSessionIds[left] && !state.collapsedSlots.has(left)) {
          nearestIdx = left;
          break;
        }
        const right = emptySlotIdx + offset;
        if (right < state.slotSessionIds.length && state.slotSessionIds[right] && !state.collapsedSlots.has(right)) {
          nearestIdx = right;
          break;
        }
      }
      if (nearestIdx < 0) {
        nearestIdx = state.slotSessionIds.findIndex((sid) => Boolean(sid && state.tabs.has(sid)));
      }
      if (nearestIdx >= 0) {
        boundFocusSlot(nearestIdx, true);
        return true;
      }
      return false;
    }
    function switchLayoutPreset(nextPreset, _opts = {}) {
      actions.cancelInlineRename(false);
      actions.closeProxyPopover(false);
      actions.closeNewShellMenu?.(false);
      if (nextPreset === state.layoutPreset) {
        actions.closeLayoutMenu(false);
        return;
      }
      actions.captureDisplayedBottomState(false);
      actions.syncActiveWorkspaceFromState();
      const prevSlots = [...state.slotSessionIds];
      const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
      const nextDef = LAYOUT_PRESET_MAP[nextPreset];
      const nextCount = nextDef.cols * nextDef.rows;
      state.layoutPreset = nextPreset;
      state.colWeights = equalWeights(nextDef.cols);
      state.rowWeights = equalWeights(nextDef.rows);
      state.zoomedSlotIndex = null;
      state.collapsedSlots.clear();
      state.pendingTargetSlotIndex = null;
      const nextSlots = Array.from({ length: nextCount }, () => null);
      if (nextCount === 1) {
        const chosen = prevFocusedSession && state.tabs.has(prevFocusedSession) ? prevFocusedSession : prevSlots.find((sid) => sid && state.tabs.has(sid)) || null;
        nextSlots[0] = chosen;
        state.focusedSlotIndex = 0;
      } else if (nextCount >= prevSlots.length) {
        const used = /* @__PURE__ */ new Set();
        for (let i = 0; i < prevSlots.length; i++) {
          const sid = prevSlots[i];
          if (sid && state.tabs.has(sid) && !used.has(sid)) {
            nextSlots[i] = sid;
            used.add(sid);
          }
        }
        if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
          state.focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
        } else {
          state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, nextCount - 1);
        }
      } else {
        const used = /* @__PURE__ */ new Set();
        for (let i = 0; i < nextCount; i++) {
          const sid = prevSlots[i];
          if (sid && state.tabs.has(sid) && !used.has(sid)) {
            nextSlots[i] = sid;
            used.add(sid);
          }
        }
        if (prevFocusedSession && state.tabs.has(prevFocusedSession) && !nextSlots.includes(prevFocusedSession)) {
          const emptyIdx = nextSlots.indexOf(null);
          const targetIdx = emptyIdx >= 0 ? emptyIdx : nextCount - 1;
          nextSlots[targetIdx] = prevFocusedSession;
          state.focusedSlotIndex = targetIdx;
        } else if (prevFocusedSession && nextSlots.includes(prevFocusedSession)) {
          state.focusedSlotIndex = nextSlots.indexOf(prevFocusedSession);
        } else {
          state.focusedSlotIndex = clampNumber(state.focusedSlotIndex, 0, nextCount - 1);
        }
      }
      const keptSet = new Set(nextSlots.filter((sid) => Boolean(sid)));
      const displaced = [];
      const seenDisplaced = /* @__PURE__ */ new Set();
      for (const sid of prevSlots) {
        if (sid && state.tabs.has(sid) && !keptSet.has(sid) && !seenDisplaced.has(sid)) {
          seenDisplaced.add(sid);
          displaced.push(sid);
        }
      }
      if (displaced.length > 0) {
        const activeIdx = state.workspaces.findIndex((w) => w.id === state.activeWorkspaceId);
        const insertAt = activeIdx >= 0 ? activeIdx + 1 : state.workspaces.length;
        const popped = displaced.map((sid) => actions.createWorkspaceTab(sid));
        state.workspaces.splice(insertAt, 0, ...popped);
      }
      state.slotSessionIds = nextSlots;
      syncActiveFromFocusedSlot();
      actions.syncActiveWorkspaceFromState();
      actions.persistLayout();
      actions.renderLayoutMenuState();
      actions.closeLayoutMenu(false);
      commitLayoutAndRefresh(true, true);
    }
    function activateWorkspace(workspaceId, opts = {}) {
      const targetWs = state.workspaces.find((w) => w.id === workspaceId);
      if (!targetWs) return;
      const focus = opts.focus !== false;
      actions.cancelInlineRename(false);
      actions.closeProxyPopover(false);
      actions.closeLayoutMenu(false);
      actions.closeNewShellMenu?.(false);
      if (workspaceId === state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
        syncActiveFromFocusedSlot();
        if (state.isPageVisible) {
          for (const sid of actions.displayedSessionIds()) {
            const tab = state.tabs.get(sid);
            if (tab?.unread) tab.unread = false;
          }
        }
        boundRenderSlotHeaders();
        actions.renderTabBar();
        actions.renderInfoBar();
        actions.scrollActiveTabIntoView();
        actions.emitBadgeUpdate();
        actions.dismissAttentionToastIfDisplayed();
        if (focus && state.isPageVisible && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
          if (state.activeSessionId) {
            actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
          } else if (actions.isMultiPane()) {
            const node = state.slotNodes[state.focusedSlotIndex];
            if (node && !state.slotSessionIds[state.focusedSlotIndex] && !node.emptyLauncherBtn.disabled) {
              actions.requestGuestFrameFocus();
              node.emptyLauncherBtn.focus({ preventScroll: true });
            }
          }
        }
        return;
      }
      if (state.activeWorkspaceId && state.workspaces.some((w) => w.id === state.activeWorkspaceId)) {
        actions.captureDisplayedBottomState(false);
        actions.syncActiveWorkspaceFromState();
      }
      actions.loadWorkspaceIntoState(targetWs);
      state.pendingTargetSlotIndex = null;
      syncActiveFromFocusedSlot();
      actions.persistLayout();
      commitLayoutAndRefresh(focus, opts.forceResize ?? false);
      actions.dismissAttentionToastIfDisplayed();
    }
    function reorderWorkspaces(sourceWorkspaceId, targetWorkspaceId, placeAfter) {
      if (!sourceWorkspaceId || !targetWorkspaceId || sourceWorkspaceId === targetWorkspaceId) return;
      const fromIdx = state.workspaces.findIndex((w) => w.id === sourceWorkspaceId);
      if (fromIdx < 0) return;
      if (!state.workspaces.some((w) => w.id === targetWorkspaceId)) return;
      const [moved] = state.workspaces.splice(fromIdx, 1);
      let insertIdx = state.workspaces.findIndex((w) => w.id === targetWorkspaceId);
      if (insertIdx < 0) {
        state.workspaces.push(moved);
      } else {
        if (placeAfter) insertIdx += 1;
        state.workspaces.splice(insertIdx, 0, moved);
      }
      actions.persistLayout();
      actions.renderTabBar();
      actions.scrollActiveTabIntoView();
    }
    function commitLayoutAndRefresh(focusTerm, forceResize = false) {
      if (state.isPageVisible) {
        for (const sid of actions.displayedSessionIds()) {
          const tab = state.tabs.get(sid);
          if (tab?.unread) tab.unread = false;
        }
      }
      reconcileStageLayout();
      actions.dismissAttentionToastIfDisplayed();
      actions.renderTabBar();
      actions.renderInfoBar();
      actions.renderEmptyState();
      actions.renderLayoutMenuState();
      actions.scrollActiveTabIntoView();
      actions.emitBadgeUpdate();
      actions.syncTabStreams();
      const active = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
      const bannerText = dom.statusBannerEl?.textContent || "";
      const isConnectionBanner = bannerText.startsWith("终端连接已中断") || bannerText.startsWith("终端连接失败") || bannerText.startsWith("终端连接中");
      if (active) {
        if (active.disconnected && state.isPageVisible) {
          actions.showReconnectBanner(active);
        } else if (!active.disconnected && !state.remoteMode && dom.statusBannerEl?.dataset.tone === "error" && isConnectionBanner) {
          actions.setBanner("");
        }
      } else if (!state.remoteMode && dom.statusBannerEl?.dataset.tone === "error" && isConnectionBanner && actions.displayedSessionIds().length === 0) {
        actions.setBanner("");
      }
      if (state.isPageVisible) {
        requestAnimationFrame(() => {
          actions.scrollActiveTabIntoView();
          actions.applyPostGeometryPinAndFit(forceResize, false);
          if (focusTerm && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
            if (active && state.activeSessionId === active.id) {
              actions.focusTerminalEntry(active);
            } else if (!active && actions.isMultiPane()) {
              const node = state.slotNodes[state.focusedSlotIndex];
              if (node && !state.slotSessionIds[state.focusedSlotIndex] && !node.emptyLauncherBtn.disabled) {
                actions.requestGuestFrameFocus();
                node.emptyLauncherBtn.focus({ preventScroll: true });
              }
            }
          }
        });
      }
    }
    function focusPaneInDirection(dir) {
      if (!state.isPageVisible || !actions.isMultiPane() || state.zoomedSlotIndex !== null) return;
      const def = actions.currentPresetDef();
      const curIdx = clampNumber(state.focusedSlotIndex, 0, Math.max(0, actions.slotCount() - 1));
      const curCol = curIdx % def.cols;
      const curRow = Math.floor(curIdx / def.cols);
      const dc = dir === "left" ? -1 : dir === "right" ? 1 : 0;
      const dr = dir === "up" ? -1 : dir === "down" ? 1 : 0;
      let target = null;
      if (dc !== 0) {
        for (let c = curCol + dc; c >= 0 && c < def.cols; c += dc) {
          const direct = curRow * def.cols + c;
          if (!state.collapsedSlots.has(direct)) {
            target = direct;
            break;
          }
          for (let r = 0; r < def.rows; r++) {
            const alt = r * def.cols + c;
            if (!state.collapsedSlots.has(alt)) {
              target = alt;
              break;
            }
          }
          if (target !== null) break;
        }
      } else if (dr !== 0) {
        for (let r = curRow + dr; r >= 0 && r < def.rows; r += dr) {
          const direct = r * def.cols + curCol;
          if (!state.collapsedSlots.has(direct)) {
            target = direct;
            break;
          }
          for (let c = 0; c < def.cols; c++) {
            const alt = r * def.cols + c;
            if (!state.collapsedSlots.has(alt)) {
              target = alt;
              break;
            }
          }
          if (target !== null) break;
        }
      }
      if (target !== null && target !== state.focusedSlotIndex) {
        boundFocusSlot(target, true);
        const sid = state.slotSessionIds[target];
        if (sid) actions.acknowledgeSession(sid);
      }
    }
    function splitTerminal(direction) {
      if (!state.isPageVisible || state.remoteMode) return;
      if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
      if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
      if (state.zoomedSlotIndex !== null) {
        boundSetZoomedSlot(null);
      }
      const nextPreset = direction === "right" ? state.layoutPreset === "1x1" ? "1x2" : state.layoutPreset === "2x1" ? "2x2" : state.layoutPreset === "2x2" ? "2x3" : null : state.layoutPreset === "1x1" ? "2x1" : state.layoutPreset === "1x2" ? "2x2" : state.layoutPreset === "2x3" ? "3x3" : null;
      if (nextPreset) {
        const prevCount = actions.slotCount();
        switchLayoutPreset(nextPreset, { autoFillBackground: false });
        const count = actions.slotCount();
        let targetSlot = -1;
        for (let i = prevCount; i < count; i++) {
          if (!state.slotSessionIds[i]) {
            targetSlot = i;
            break;
          }
        }
        if (targetSlot < 0) {
          for (let i = 0; i < count; i++) {
            if (!state.slotSessionIds[i]) {
              targetSlot = i;
              break;
            }
          }
        }
        if (targetSlot < 0) {
          targetSlot = Math.min(prevCount, count - 1);
        }
        const hasSession = Boolean(state.slotSessionIds[targetSlot]);
        boundFocusSlot(targetSlot, hasSession);
        if (!hasSession) {
          requestAnimationFrame(() => {
            const node = state.slotNodes[targetSlot];
            if (node && !state.slotSessionIds[targetSlot] && !node.emptyLauncherBtn.disabled && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
              actions.requestGuestFrameFocus();
              node.emptyLauncherBtn.focus({ preventScroll: true });
            }
          });
        }
        return;
      }
      const emptyIdx = state.slotSessionIds.findIndex((sid) => !sid);
      if (emptyIdx >= 0) {
        boundFocusSlot(emptyIdx, false);
        requestAnimationFrame(() => {
          const node = state.slotNodes[emptyIdx];
          if (node && !state.slotSessionIds[emptyIdx] && !node.emptyLauncherBtn.disabled) {
            actions.requestGuestFrameFocus();
            node.emptyLauncherBtn.focus({ preventScroll: true });
          }
        });
        return;
      }
      focusPaneInDirection(direction);
    }
    actions.activateWorkspace = activateWorkspace;
    actions.reorderWorkspaces = reorderWorkspaces;
    actions.applyGridTrackTemplates = boundApplyGridTrackTemplates;
    actions.resetWeightsToEqual = boundResetWeightsToEqual;
    actions.ensureGridSkeleton = ensureGridSkeleton;
    actions.renderSlotHeaders = boundRenderSlotHeaders;
    actions.reconcileStageLayout = reconcileStageLayout;
    actions.syncActiveFromFocusedSlot = syncActiveFromFocusedSlot;
    actions.collapseSlot = boundCollapseSlot;
    actions.expandSlot = boundExpandSlot;
    actions.focusSlot = boundFocusSlot;
    actions.assignSessionToSlot = assignSessionToSlot;
    actions.swapSlots = boundSwapSlots;
    actions.setZoomedSlot = boundSetZoomedSlot;
    actions.toggleZoomForSlot = boundToggleZoomForSlot;
    actions.collapseSplitLayoutToFit = collapseSplitLayoutToFit;
    actions.collapseEmptySlot = collapseEmptySlot;
    actions.switchLayoutPreset = switchLayoutPreset;
    actions.commitLayoutAndRefresh = commitLayoutAndRefresh;
    actions.focusPaneInDirection = focusPaneInDirection;
    actions.splitTerminal = splitTerminal;
  }

  // terminal/tabbar.ts
  function registerTabBar(ctx) {
    const { dom, state, actions } = ctx;
    let tabOverflowRaf = 0;
    function updateTabListOverflow() {
      const el = dom.tabListEl;
      if (!el) return;
      const overflowLeft = el.scrollLeft > 2;
      const overflowRight = el.scrollWidth - el.clientWidth - el.scrollLeft > 2;
      if (overflowLeft) el.dataset.overflowLeft = "true";
      else delete el.dataset.overflowLeft;
      if (overflowRight) el.dataset.overflowRight = "true";
      else delete el.dataset.overflowRight;
    }
    function scheduleTabListOverflowSync() {
      if (tabOverflowRaf) return;
      tabOverflowRaf = requestAnimationFrame(() => {
        tabOverflowRaf = 0;
        updateTabListOverflow();
      });
    }
    if (dom.tabListEl) {
      dom.tabListEl.addEventListener("scroll", updateTabListOverflow, { passive: true });
      if (typeof ResizeObserver !== "undefined") {
        const tabListResizeObserver = new ResizeObserver(() => {
          updateTabListOverflow();
        });
        tabListResizeObserver.observe(dom.tabListEl);
      }
    }
    function scrollActiveTabIntoView() {
      if (!state.activeWorkspaceId || !dom.tabListEl || !state.isPageVisible) return;
      const activeTabEl = dom.tabListEl.querySelector(
        `.term-tab[data-workspace-id="${CSS.escape(state.activeWorkspaceId)}"]`
      );
      activeTabEl?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
      scheduleTabListOverflowSync();
    }
    function selectSession(id, focusTerm = true) {
      if (state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
      }
      if (!id || !state.tabs.has(id)) {
        const fallbackWs = (state.activeWorkspaceId ? state.workspaces.find((w) => w.id === state.activeWorkspaceId) : null) || state.workspaces[0] || null;
        if (fallbackWs) {
          actions.activateWorkspace(fallbackWs.id, { focus: focusTerm });
        } else {
          actions.syncActiveFromFocusedSlot();
          actions.commitLayoutAndRefresh(focusTerm, false);
        }
        return;
      }
      let ownerWs = actions.findWorkspaceBySessionId(id);
      if (!ownerWs) {
        ownerWs = actions.createWorkspaceTab(id);
        state.workspaces.push(ownerWs);
      }
      const slotIdx = Math.max(0, ownerWs.slotSessionIds.indexOf(id));
      if (ownerWs.id === state.activeWorkspaceId) {
        const wasCollapsed = state.collapsedSlots.has(slotIdx);
        const wasZoomedElsewhere = state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== slotIdx;
        if (wasCollapsed) {
          state.collapsedSlots.delete(slotIdx);
        }
        if (wasZoomedElsewhere) {
          state.zoomedSlotIndex = null;
        }
        state.focusedSlotIndex = slotIdx;
        actions.syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        if (wasCollapsed || wasZoomedElsewhere) {
          actions.persistLayout();
          actions.commitLayoutAndRefresh(focusTerm, true);
        } else {
          actions.focusSlot(slotIdx, focusTerm);
        }
        return;
      }
      ownerWs.focusedSlotIndex = slotIdx;
      ownerWs.collapsedSlots = ownerWs.collapsedSlots.filter((idx) => idx !== slotIdx);
      if (ownerWs.zoomedSlotIndex !== null && ownerWs.zoomedSlotIndex !== slotIdx) {
        ownerWs.zoomedSlotIndex = null;
      }
      actions.activateWorkspace(ownerWs.id, { focus: focusTerm });
    }
    function renderEmptyState() {
      const hasSessions = state.sessionsOrder.length > 0;
      const restoring = state.restoringSnapshot;
      if (dom.tabBarEl) dom.tabBarEl.hidden = !hasSessions;
      if (dom.emptyEl) {
        dom.emptyEl.hidden = hasSessions;
        if (restoring) dom.emptyEl.dataset.restoring = "true";
        else delete dom.emptyEl.dataset.restoring;
      }
      if (dom.emptyStatusEl) {
        const nextStatus = restoring ? "正在恢复上次会话…" : "直接启动 AI 开发工具，或新建终端。";
        if (dom.emptyStatusEl.textContent !== nextStatus) {
          dom.emptyStatusEl.textContent = nextStatus;
        }
      }
      if (dom.quickLaunchBtn) {
        dom.quickLaunchBtn.disabled = state.remoteMode || restoring;
      }
      if (dom.newShellBtn) {
        dom.newShellBtn.disabled = state.remoteMode || state.creatingShell || restoring;
      }
      if (dom.emptyLauncherBtn) {
        dom.emptyLauncherBtn.disabled = state.remoteMode || restoring;
      }
      if (dom.emptyNewShellBtn) {
        dom.emptyNewShellBtn.disabled = state.remoteMode || state.creatingShell || restoring;
      }
      for (const node of state.slotNodes) {
        node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell || restoring;
        node.emptyLauncherBtn.disabled = state.remoteMode || restoring;
      }
      if (dom.emptyRestoreBtn) {
        const restorableCount = !restoring && !state.remoteMode && !hasSessions ? actions.countRestorableSnapshotSessions?.() ?? 0 : 0;
        dom.emptyRestoreBtn.hidden = restorableCount === 0;
        dom.emptyRestoreBtn.disabled = restoring || state.remoteMode;
        if (restorableCount > 0) {
          const labelText = `恢复上次会话 (${restorableCount})`;
          const labelEl = dom.emptyRestoreBtn.querySelector(".term-empty-restore-label");
          if (labelEl) {
            if (labelEl.textContent !== labelText) labelEl.textContent = labelText;
          } else {
            dom.emptyRestoreBtn.textContent = labelText;
          }
        }
      }
      if (dom.infoBarEl) dom.infoBarEl.hidden = !hasSessions || actions.isMultiPane();
      if (dom.workspaceBodyEl) dom.workspaceBodyEl.hidden = !hasSessions;
      dom.stageEl.hidden = !hasSessions;
      if (!hasSessions) {
        state.collapsedSlots.clear();
        closeLayoutMenu(false);
        closeNewShellMenu(false);
      }
      actions.renderHostPickers();
      state.previewController?.syncHasSessions(hasSessions);
      actions.syncPolling();
      actions.scheduleNativeLayoutSync();
    }
    function clearWorkspaceTabDragCues() {
      if (!dom.tabListEl) return;
      for (const child of Array.from(dom.tabListEl.children)) {
        if (child instanceof HTMLElement) {
          delete child.dataset.dragging;
          delete child.dataset.dragOver;
        }
      }
    }
    function renderTabBar() {
      if (!dom.tabListEl) return;
      if (state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
      }
      const tabListEl = dom.tabListEl;
      const existingByWsId = /* @__PURE__ */ new Map();
      for (const child of Array.from(tabListEl.children)) {
        if (child instanceof HTMLElement) {
          const wid = child.dataset.workspaceId;
          if (wid) existingByWsId.set(wid, child);
        }
      }
      const validWsIds = new Set(state.workspaces.map((w) => w.id));
      for (const [wid, el] of existingByWsId.entries()) {
        if (!validWsIds.has(wid)) {
          if (actions.isInlineRenameInside?.(el)) {
            actions.cancelInlineRename(false);
          }
          el.remove();
          existingByWsId.delete(wid);
        }
      }
      let prevNode = null;
      const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
      for (const ws of state.workspaces) {
        const wsId = ws.id;
        const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
        const wsSlotCount = def.cols * def.rows;
        const isWsMulti = wsSlotCount > 1;
        const isActive = wsId === state.activeWorkspaceId;
        const occupied = [];
        for (let i = 0; i < ws.slotSessionIds.length; i++) {
          const sid = ws.slotSessionIds[i];
          if (!sid) continue;
          const tab = state.tabs.get(sid);
          if (!tab) continue;
          occupied.push({
            slotIdx: i,
            sid,
            tab,
            agentState: effectiveAgentState(tab.session)
          });
        }
        let bestAgentState = "idle";
        if (occupied.length > 0) {
          bestAgentState = occupied[0].agentState;
          let bestRank = agentStatePriority(bestAgentState);
          for (let i = 1; i < occupied.length; i++) {
            const rank = agentStatePriority(occupied[i].agentState);
            if (rank < bestRank) {
              bestRank = rank;
              bestAgentState = occupied[i].agentState;
            }
          }
        }
        const focusedSlotSid = ws.slotSessionIds[ws.focusedSlotIndex] ?? null;
        const focusedEntry = (focusedSlotSid ? occupied.find((e) => e.sid === focusedSlotSid) : null) ?? occupied[0] ?? null;
        const hasUnread = occupied.some((e) => e.tab.unread && (!isActive || !actions.isTabDisplayed(e.sid)));
        const hasDisconnectedHost = occupied.some((e) => e.tab.hostDisconnected);
        const isAllExited = occupied.length > 0 && bestAgentState === "exited";
        const statusAttr = isAllExited ? "exited" : hasUnread ? "unread" : "running";
        let pillState = null;
        if (!isWsMulti) {
          if (bestAgentState === "blocked" || bestAgentState === "done" || bestAgentState === "exited") {
            pillState = bestAgentState;
          }
        } else if (!isActive) {
          if (bestAgentState === "blocked" || bestAgentState === "done" || bestAgentState === "exited") {
            pillState = bestAgentState;
          }
        } else {
          for (const entry of occupied) {
            if (actions.isTabDisplayed(entry.sid)) continue;
            if (entry.agentState === "blocked") {
              pillState = "blocked";
              break;
            }
            if (entry.agentState === "done") {
              pillState = "done";
            }
          }
        }
        let tabTitle;
        if (!isWsMulti) {
          if (focusedEntry) {
            const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
            tabTitle = {
              kind: "single",
              source: resolved.source,
              primary: resolved.primary,
              secondary: resolved.secondary,
              ordinal: resolved.ordinal,
              key: `single\0${resolved.source}\0${resolved.primary}\0${resolved.secondary}\0${resolved.ordinal}`,
              plain: resolved.fullText
            };
          } else {
            tabTitle = {
              kind: "single",
              source: "default",
              primary: "新工作区",
              secondary: "",
              ordinal: "",
              key: "single\0default\0新工作区\0\0",
              plain: "新工作区"
            };
          }
        } else if (ws.customName) {
          tabTitle = {
            kind: "single",
            source: "custom",
            primary: ws.customName,
            secondary: "",
            ordinal: "",
            key: `ws-custom\0${ws.customName}`,
            plain: ws.customName
          };
        } else {
          const resolvedByEntry = occupied.map((e) => ({
            entry: e,
            resolved: actions.resolveSessionDisplayTitle(e.sid, duplicateOrdinals)
          }));
          if (resolvedByEntry.length === 2 && resolvedByEntry[0].resolved.compact && resolvedByEntry[1].resolved.compact && resolvedByEntry[0].resolved.compact !== resolvedByEntry[1].resolved.compact) {
            const left = resolvedByEntry[0].resolved.compact;
            const right = resolvedByEntry[1].resolved.compact;
            tabTitle = {
              kind: "pair",
              left,
              right,
              key: `pair\0${left}\0${right}`,
              plain: `${left} / ${right}`
            };
          } else if (focusedEntry) {
            const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
            tabTitle = {
              kind: "single",
              source: resolved.source,
              primary: resolved.primary,
              secondary: resolved.secondary,
              ordinal: "",
              key: `multi-focus\0${resolved.source}\0${resolved.primary}\0${resolved.secondary}`,
              plain: resolved.secondary ? `${resolved.primary} ${resolved.secondary}` : resolved.primary
            };
          } else {
            tabTitle = {
              kind: "single",
              source: "default",
              primary: "新工作区",
              secondary: "",
              ordinal: "",
              key: "single\0default\0新工作区\0\0",
              plain: "新工作区"
            };
          }
        }
        const distinctHostIds = /* @__PURE__ */ new Set();
        for (const entry of occupied) {
          distinctHostIds.add(entry.tab.hostId);
        }
        const showHostBadge = occupied.some((e) => actions.shouldShowHostBadge(e.tab.hostId));
        let hostBadgeText = "";
        let hostBadgeTitle = "";
        let hostBadgeKind = "local";
        if (showHostBadge) {
          if (distinctHostIds.size > 1) {
            hostBadgeText = "多主机";
            hostBadgeKind = "mixed";
            const hostList = Array.from(distinctHostIds).map((id) => actions.getHostBadgeTitle(id)).join(", ");
            hostBadgeTitle = `多主机：${hostList}`;
          } else if (focusedEntry) {
            hostBadgeText = actions.getCompactHostLabel(focusedEntry.tab.hostId);
            hostBadgeTitle = actions.getHostBadgeTitle(focusedEntry.tab.hostId);
            hostBadgeKind = focusedEntry.tab.hostId === LOCAL_HOST_ID ? "local" : "ssh";
          }
        }
        const tooltipParts = [];
        if (!isWsMulti && focusedEntry) {
          const s = focusedEntry.tab.session;
          const resolved = actions.resolveSessionDisplayTitle(focusedEntry.sid, duplicateOrdinals);
          const hostPrefix = showHostBadge ? `[${actions.getHostLabel(focusedEntry.tab.hostId)}] ` : "";
          tooltipParts.push(`${hostPrefix}${resolved.fullText} (${agentStateLabel(bestAgentState)})`);
          if (s.cwd && !resolved.fullText.includes(s.cwd)) tooltipParts.push(s.cwd);
          if (s.last_line) tooltipParts.push(s.last_line);
          tooltipParts.push("双击标题可重命名会话");
        } else if (isWsMulti) {
          const wsHeader = ws.customName ? `${ws.customName} — ${wsSlotCount} 栏工作区 (${occupied.length}/${wsSlotCount})` : `${wsSlotCount} 栏工作区 (${occupied.length}/${wsSlotCount})`;
          tooltipParts.push(wsHeader);
          for (const entry of occupied) {
            const resolved = actions.resolveSessionDisplayTitle(entry.sid, duplicateOrdinals);
            const hostPrefix = showHostBadge ? `[${actions.getHostLabel(entry.tab.hostId)}] ` : "";
            tooltipParts.push(`${hostPrefix}${resolved.fullText} (${agentStateLabel(entry.agentState)})`);
          }
          tooltipParts.push("双击标题可重命名工作区");
        } else {
          tooltipParts.push("新工作区");
        }
        const tooltip = tooltipParts.join("\n");
        let item = existingByWsId.get(wsId);
        if (!item) {
          item = document.createElement("div");
          item.className = "term-tab";
          item.dataset.workspaceId = wsId;
          item.setAttribute("role", "presentation");
          item.draggable = true;
          const mainBtn2 = document.createElement("button");
          mainBtn2.type = "button";
          mainBtn2.className = "term-tab-main";
          mainBtn2.setAttribute("role", "tab");
          const dot = document.createElement("span");
          dot.className = "term-tab-dot";
          dot.setAttribute("aria-hidden", "true");
          const hostBadge = document.createElement("span");
          hostBadge.className = "term-host-badge term-tab-host-badge";
          hostBadge.hidden = true;
          const titleSpan2 = document.createElement("span");
          titleSpan2.className = "term-tab-title";
          titleSpan2.addEventListener("dblclick", (ev) => {
            ev.stopPropagation();
            ev.preventDefault();
            const liveWs = state.workspaces.find((w) => w.id === wsId);
            if (!liveWs) return;
            const liveDef = LAYOUT_PRESET_MAP[liveWs.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
            const liveMulti = liveDef.cols * liveDef.rows > 1;
            const liveCloseBtn = item.querySelector(".term-tab-close");
            if (!liveMulti) {
              const sid = liveWs.slotSessionIds[0] ?? null;
              if (!sid || !state.tabs.has(sid)) return;
              const resolved = actions.resolveSessionDisplayTitle(sid);
              actions.beginInlineRename({
                hiddenTargetEl: mainBtn2,
                draggableAncestorEl: item,
                mountParentEl: item,
                insertBeforeEl: liveCloseBtn,
                wrapClassName: "term-tab-rename-wrap",
                withLeadingDot: true,
                targetSessionId: sid,
                targetWorkspaceId: wsId,
                initialValue: actions.getSessionCustomName(sid) ?? "",
                placeholder: resolved.primary,
                ariaLabel: "重命名会话",
                onCommit: (nextName) => {
                  actions.setSessionCustomName(sid, nextName);
                }
              });
            } else {
              const currentTitle = titleSpan2.textContent?.trim() || `${liveDef.cols * liveDef.rows} 栏工作区`;
              actions.beginInlineRename({
                hiddenTargetEl: mainBtn2,
                draggableAncestorEl: item,
                mountParentEl: item,
                insertBeforeEl: liveCloseBtn,
                wrapClassName: "term-tab-rename-wrap",
                withLeadingDot: true,
                targetWorkspaceId: wsId,
                initialValue: liveWs.customName ?? "",
                placeholder: currentTitle,
                ariaLabel: "重命名工作区",
                onCommit: (nextName) => {
                  actions.setWorkspaceCustomName(wsId, nextName);
                }
              });
            }
          });
          const splitBadge2 = document.createElement("span");
          splitBadge2.className = "term-tab-split-badge";
          splitBadge2.hidden = true;
          const tabStatePill2 = document.createElement("span");
          tabStatePill2.className = "term-state-pill term-tab-state";
          tabStatePill2.hidden = true;
          mainBtn2.append(dot, hostBadge, titleSpan2, splitBadge2, tabStatePill2);
          mainBtn2.addEventListener("click", (ev) => {
            const suppressFocus = ev.detail >= 2 || state.inlineRenameActive;
            actions.activateWorkspace(wsId, { focus: !suppressFocus });
            if (state.activeSessionId) {
              actions.acknowledgeSession(state.activeSessionId);
            }
          });
          mainBtn2.addEventListener("keydown", (event) => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            if (state.workspaces.length < 2) return;
            event.preventDefault();
            const curIdx = state.workspaces.findIndex((w) => w.id === wsId);
            if (curIdx < 0) return;
            let targetIdx = curIdx;
            if (event.key === "ArrowRight") targetIdx = (curIdx + 1) % state.workspaces.length;
            else if (event.key === "ArrowLeft") targetIdx = (curIdx - 1 + state.workspaces.length) % state.workspaces.length;
            else if (event.key === "Home") targetIdx = 0;
            else if (event.key === "End") targetIdx = state.workspaces.length - 1;
            const targetWs = state.workspaces[targetIdx];
            if (targetWs) {
              actions.activateWorkspace(targetWs.id, { focus: false });
              if (state.activeSessionId) {
                actions.acknowledgeSession(state.activeSessionId);
              }
              const nextBtn = tabListEl.querySelector(
                `.term-tab[data-workspace-id="${CSS.escape(targetWs.id)}"] .term-tab-main`
              );
              nextBtn?.focus();
            }
          });
          const closeTabBtn2 = document.createElement("button");
          closeTabBtn2.type = "button";
          closeTabBtn2.className = "term-tab-close";
          closeTabBtn2.title = "关闭工作区";
          closeTabBtn2.textContent = "×";
          closeTabBtn2.addEventListener("click", (event) => {
            event.stopPropagation();
            void actions.closeWorkspace(wsId);
          });
          item.addEventListener("dragstart", (ev) => {
            if (ev.target instanceof Element && ev.target.closest(".term-tab-close")) {
              ev.preventDefault();
              return;
            }
            state.draggingWorkspaceId = wsId;
            item.dataset.dragging = "true";
            if (ev.dataTransfer) {
              ev.dataTransfer.effectAllowed = "move";
              try {
                ev.dataTransfer.setData(TERM_WORKSPACE_TAB_DRAG_MIME, wsId);
              } catch {
              }
            }
          });
          item.addEventListener("dragend", () => {
            state.draggingWorkspaceId = null;
            clearWorkspaceTabDragCues();
          });
          item.addEventListener("dragover", (ev) => {
            const types = Array.from(ev.dataTransfer?.types || []);
            const isWsDrag = state.draggingWorkspaceId !== null || types.includes(TERM_WORKSPACE_TAB_DRAG_MIME);
            if (!isWsDrag || state.draggingWorkspaceId === wsId) return;
            ev.preventDefault();
            if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
            const rect = item.getBoundingClientRect();
            const placeAfter = ev.clientX > rect.left + rect.width / 2;
            item.dataset.dragOver = placeAfter ? "after" : "before";
          });
          item.addEventListener("dragleave", (ev) => {
            if (!item.contains(ev.relatedTarget)) {
              delete item.dataset.dragOver;
            }
          });
          item.addEventListener("drop", (ev) => {
            const dt = ev.dataTransfer;
            const types = Array.from(dt?.types || []);
            const hasMime = types.includes(TERM_WORKSPACE_TAB_DRAG_MIME);
            if (state.draggingWorkspaceId === null && !hasMime) return;
            ev.preventDefault();
            let sourceId = state.draggingWorkspaceId;
            if (!sourceId && dt) {
              sourceId = dt.getData(TERM_WORKSPACE_TAB_DRAG_MIME).trim() || null;
            }
            const rect = item.getBoundingClientRect();
            const placeAfter = ev.clientX > rect.left + rect.width / 2;
            state.draggingWorkspaceId = null;
            clearWorkspaceTabDragCues();
            if (sourceId && sourceId !== wsId) {
              actions.reorderWorkspaces(sourceId, wsId, placeAfter);
            }
          });
          item.append(mainBtn2, closeTabBtn2);
        }
        item.dataset.active = String(isActive);
        item.dataset.multipane = String(isWsMulti);
        item.dataset.status = statusAttr;
        item.dataset.agentState = bestAgentState;
        if (hasDisconnectedHost) {
          item.dataset.hostDisconnected = "true";
        } else {
          delete item.dataset.hostDisconnected;
        }
        if (focusedEntry) {
          item.dataset.sessionId = focusedEntry.sid;
          item.dataset.hostId = focusedEntry.tab.hostId;
        } else {
          delete item.dataset.sessionId;
          delete item.dataset.hostId;
        }
        const mainBtn = item.querySelector(".term-tab-main");
        const dotSpan = item.querySelector(".term-tab-dot");
        const hostBadgeSpan = item.querySelector(".term-tab-host-badge");
        const titleSpan = item.querySelector(".term-tab-title");
        const splitBadge = item.querySelector(".term-tab-split-badge");
        const tabStatePill = item.querySelector(".term-tab-state");
        const closeTabBtn = item.querySelector(".term-tab-close");
        if (dotSpan) {
          dotSpan.title = occupied.length > 0 ? agentStateLabel(bestAgentState) : "";
        }
        if (hostBadgeSpan) {
          if (hostBadgeText) {
            hostBadgeSpan.hidden = false;
            hostBadgeSpan.dataset.hostKind = hostBadgeKind;
            if (hostBadgeSpan.textContent !== hostBadgeText) {
              hostBadgeSpan.textContent = hostBadgeText;
            }
            if (hostBadgeSpan.title !== hostBadgeTitle) {
              hostBadgeSpan.title = hostBadgeTitle;
            }
          } else {
            hostBadgeSpan.hidden = true;
            hostBadgeSpan.title = "";
            delete hostBadgeSpan.dataset.hostKind;
          }
        }
        if (splitBadge) {
          if (isWsMulti) {
            const badgeText = `${wsSlotCount} 栏`;
            splitBadge.hidden = false;
            if (splitBadge.textContent !== badgeText) splitBadge.textContent = badgeText;
          } else {
            splitBadge.hidden = true;
          }
        }
        if (tabStatePill) {
          if (pillState) {
            const label = agentStateLabel(pillState);
            tabStatePill.hidden = false;
            tabStatePill.dataset.agentState = pillState;
            if (tabStatePill.textContent !== label) tabStatePill.textContent = label;
          } else {
            tabStatePill.hidden = true;
            delete tabStatePill.dataset.agentState;
          }
        }
        if (mainBtn) {
          mainBtn.setAttribute("aria-selected", String(isActive));
          mainBtn.tabIndex = isActive ? 0 : -1;
          if (mainBtn.title !== tooltip) mainBtn.title = tooltip;
        }
        if (titleSpan && titleSpan.dataset.titleKey !== tabTitle.key) {
          titleSpan.dataset.titleKey = tabTitle.key;
          if (tabTitle.kind === "pair") {
            titleSpan.dataset.titleSource = "pair";
            const leftEl = document.createElement("span");
            leftEl.className = "term-tab-pair-item";
            leftEl.textContent = tabTitle.left;
            const sepEl = document.createElement("span");
            sepEl.className = "term-tab-pair-sep";
            sepEl.textContent = " / ";
            const rightEl = document.createElement("span");
            rightEl.className = "term-tab-pair-item";
            rightEl.textContent = tabTitle.right;
            titleSpan.replaceChildren(leftEl, sepEl, rightEl);
          } else {
            titleSpan.dataset.titleSource = tabTitle.source;
            const primaryEl = document.createElement("span");
            primaryEl.className = "term-tab-tool";
            primaryEl.textContent = tabTitle.primary;
            const children = [primaryEl];
            if (tabTitle.secondary) {
              const secEl = document.createElement("span");
              secEl.className = "term-tab-dir";
              secEl.textContent = tabTitle.secondary;
              children.push(secEl);
            }
            if (tabTitle.ordinal) {
              const ordEl = document.createElement("span");
              ordEl.className = "term-title-ordinal";
              ordEl.textContent = tabTitle.ordinal;
              children.push(ordEl);
            }
            titleSpan.replaceChildren(...children);
          }
        }
        if (closeTabBtn) {
          const closeTitle = isWsMulti ? "关闭工作区" : "关闭会话";
          const closeLabel = isWsMulti ? `关闭工作区（${wsSlotCount} 栏）` : `关闭 ${tabTitle.plain}`;
          if (closeTabBtn.title !== closeTitle) closeTabBtn.title = closeTitle;
          if (closeTabBtn.getAttribute("aria-label") !== closeLabel) {
            closeTabBtn.setAttribute("aria-label", closeLabel);
          }
        }
        const expectedNext = prevNode ? prevNode.nextElementSibling : tabListEl.firstElementChild;
        if (item !== expectedNext) {
          tabListEl.insertBefore(item, expectedNext || null);
        }
        prevNode = item;
      }
      updateTabListOverflow();
      scheduleTabListOverflowSync();
    }
    function renderInfoBar() {
      if (actions.isMultiPane()) return;
      const tab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
      if (!tab) return;
      const s = tab.session;
      if (dom.infoStatePillEl) {
        dom.infoStatePillEl.hidden = true;
        dom.infoStatePillEl.textContent = "";
        delete dom.infoStatePillEl.dataset.agentState;
      }
      if (dom.infoBarEl) {
        if (tab.hostDisconnected) {
          dom.infoBarEl.dataset.hostDisconnected = "true";
        } else {
          delete dom.infoBarEl.dataset.hostDisconnected;
        }
      }
      if (dom.infoHostBadgeEl) {
        const showBadge = actions.shouldShowHostBadge(tab.hostId);
        const hostGroupEl = dom.infoHostGroupEl || (dom.infoHostBadgeEl.parentElement?.classList.contains("term-info-host-group") ? dom.infoHostBadgeEl.parentElement : null);
        if (showBadge) {
          const label = actions.getCompactHostLabel(tab.hostId);
          const badgeTitle = actions.getHostBadgeTitle(tab.hostId);
          if (hostGroupEl) hostGroupEl.hidden = false;
          dom.infoHostBadgeEl.hidden = false;
          dom.infoHostBadgeEl.dataset.hostKind = tab.hostId === LOCAL_HOST_ID ? "local" : "ssh";
          dom.infoHostBadgeEl.dataset.hostId = tab.hostId;
          if (tab.hostDisconnected) {
            dom.infoHostBadgeEl.dataset.hostDisconnected = "true";
          } else {
            delete dom.infoHostBadgeEl.dataset.hostDisconnected;
          }
          if (dom.infoHostBadgeEl.textContent !== label) {
            dom.infoHostBadgeEl.textContent = label;
          }
          if (dom.infoHostBadgeEl.title !== badgeTitle) {
            dom.infoHostBadgeEl.title = badgeTitle;
          }
        } else {
          if (hostGroupEl) hostGroupEl.hidden = true;
          dom.infoHostBadgeEl.hidden = true;
          dom.infoHostBadgeEl.title = "";
          delete dom.infoHostBadgeEl.dataset.hostKind;
          delete dom.infoHostBadgeEl.dataset.hostId;
          delete dom.infoHostBadgeEl.dataset.hostDisconnected;
        }
      }
      if (dom.infoCwdEl) {
        dom.infoCwdEl.textContent = s.cwd || "—";
        dom.infoCwdEl.title = s.cwd || "";
      }
      if (dom.infoProxyBadgeEl) {
        const badge = formatProxyBadge(s, false, { isRemoteHost: tab.hostId !== LOCAL_HOST_ID });
        dom.infoProxyBadgeEl.textContent = badge.text;
        dom.infoProxyBadgeEl.dataset.mode = badge.mode;
        dom.infoProxyBadgeEl.title = badge.title;
        dom.infoProxyBadgeEl.disabled = state.remoteMode;
      }
    }
    function renderLayoutMenuState() {
      const def = actions.currentPresetDef();
      if (dom.layoutBtn) {
        if (dom.layoutBtn.dataset.preset !== def.id) {
          dom.layoutBtn.dataset.preset = def.id;
          dom.layoutBtn.innerHTML = presetGridSvg(def.cols, def.rows);
        }
        dom.layoutBtn.dataset.active = String(def.cols * def.rows > 1);
        dom.layoutBtn.title = `分屏布局（当前：${def.label}）`;
        dom.layoutBtn.setAttribute("aria-label", `分屏布局，当前为${def.label}`);
      }
      for (const [id, btn] of state.layoutOptionButtons.entries()) {
        const selected = id === state.layoutPreset;
        btn.setAttribute("aria-checked", String(selected));
        btn.dataset.selected = String(selected);
      }
      if (state.layoutResetBtn) {
        state.layoutResetBtn.disabled = !actions.hasCustomWeights();
      }
      const nativeSupported = actions.isNativeTerminalSupported();
      const activeRenderer = actions.getNativeRendererPreference();
      if (state.rendererMenuSepEl) state.rendererMenuSepEl.hidden = !nativeSupported;
      if (state.rendererMenuHeadingEl) state.rendererMenuHeadingEl.hidden = !nativeSupported;
      for (const [mode, btn] of state.rendererOptionButtons.entries()) {
        btn.hidden = !nativeSupported;
        const selected = mode === activeRenderer;
        btn.setAttribute("aria-checked", String(selected));
        btn.dataset.selected = String(selected);
      }
      if (state.fpsHudMenuBtn) {
        const fpsEnabled = actions.isTerminalFpsHudEnabled?.() ?? false;
        state.fpsHudMenuBtn.setAttribute("aria-checked", String(fpsEnabled));
        state.fpsHudMenuBtn.dataset.active = String(fpsEnabled);
        state.fpsHudMenuBtn.dataset.selected = String(fpsEnabled);
      }
    }
    function buildLayoutMenu() {
      if (!dom.layoutMenuEl) return;
      state.layoutOptionButtons.clear();
      state.rendererOptionButtons.clear();
      const frag = document.createDocumentFragment();
      for (const preset of LAYOUT_PRESETS) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "term-layout-option";
        item.setAttribute("role", "menuitemradio");
        item.setAttribute("aria-checked", "false");
        item.dataset.layoutPreset = preset.id;
        item.innerHTML = `<span class="term-layout-option-icon" aria-hidden="true">${presetGridSvg(preset.cols, preset.rows)}</span><span class="term-layout-option-label">${preset.label}</span><span class="term-layout-option-dim">${preset.dimText}</span><span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
        item.addEventListener("click", () => {
          actions.switchLayoutPreset(preset.id);
        });
        state.layoutOptionButtons.set(preset.id, item);
        frag.append(item);
      }
      const sep = document.createElement("div");
      sep.className = "term-layout-menu-sep";
      sep.setAttribute("role", "separator");
      frag.append(sep);
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.id = "term-layout-reset";
      resetBtn.className = "term-layout-option term-layout-reset";
      resetBtn.setAttribute("role", "menuitem");
      resetBtn.textContent = "重置比例";
      resetBtn.disabled = true;
      resetBtn.addEventListener("click", () => {
        actions.resetWeightsToEqual();
        closeLayoutMenu(false);
      });
      state.layoutResetBtn = resetBtn;
      frag.append(resetBtn);
      const rendererSep = document.createElement("div");
      rendererSep.id = "term-renderer-menu-sep";
      rendererSep.className = "term-layout-menu-sep";
      rendererSep.setAttribute("role", "separator");
      rendererSep.hidden = true;
      state.rendererMenuSepEl = rendererSep;
      frag.append(rendererSep);
      const rendererHeading = document.createElement("div");
      rendererHeading.id = "term-renderer-menu-heading";
      rendererHeading.className = "term-layout-menu-heading";
      rendererHeading.textContent = "终端渲染引擎";
      rendererHeading.hidden = true;
      state.rendererMenuHeadingEl = rendererHeading;
      frag.append(rendererHeading);
      const rendererChoices = [
        { id: "native", label: "原生高性能（推荐）" },
        { id: "web", label: "网页兼容模式" }
      ];
      for (const choice of rendererChoices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = `term-renderer-opt-${choice.id}`;
        btn.className = "term-layout-option term-renderer-option";
        btn.setAttribute("role", "menuitemradio");
        btn.setAttribute("aria-checked", "false");
        btn.dataset.nativeRendererOption = choice.id;
        btn.hidden = true;
        btn.innerHTML = `<span class="term-layout-option-label">${choice.label}</span><span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
        btn.addEventListener("click", () => {
          actions.setNativeRendererPreference(choice.id, { notifyHost: true });
          closeLayoutMenu(false);
        });
        state.rendererOptionButtons.set(choice.id, btn);
        frag.append(btn);
      }
      const fpsSep = document.createElement("div");
      fpsSep.id = "term-fps-hud-menu-sep";
      fpsSep.className = "term-layout-menu-sep";
      fpsSep.setAttribute("role", "separator");
      frag.append(fpsSep);
      const fpsBtn = document.createElement("button");
      fpsBtn.type = "button";
      fpsBtn.id = "term-fps-hud-toggle";
      fpsBtn.className = "term-layout-option term-fps-hud-option";
      fpsBtn.setAttribute("role", "menuitemcheckbox");
      fpsBtn.setAttribute("aria-checked", "false");
      fpsBtn.dataset.active = "false";
      fpsBtn.dataset.selected = "false";
      const fpsShortcutHint = state.isMac ? "⌘⌥F" : "Ctrl+Alt+F";
      fpsBtn.innerHTML = `<span class="term-layout-option-label">显示刷新帧率</span><span class="term-layout-option-dim">${fpsShortcutHint}</span><span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
      fpsBtn.addEventListener("click", () => {
        actions.toggleTerminalFpsHud?.({ notifyHost: true });
        closeLayoutMenu(false);
      });
      state.fpsHudMenuBtn = fpsBtn;
      frag.append(fpsBtn);
      dom.layoutMenuEl.replaceChildren(frag);
      renderLayoutMenuState();
    }
    function openLayoutMenu() {
      if (!dom.layoutMenuEl || !dom.layoutBtn) return;
      closeNewShellMenu(false);
      actions.closeProxyPopover?.(false);
      state.layoutMenuOpen = true;
      renderLayoutMenuState();
      dom.layoutMenuEl.hidden = false;
      dom.layoutBtn.setAttribute("aria-expanded", "true");
      actions.scheduleNativeLayoutSync({ immediate: true });
    }
    function closeLayoutMenu(restoreFocus = false) {
      if (!state.layoutMenuOpen) return;
      state.layoutMenuOpen = false;
      if (dom.layoutMenuEl) dom.layoutMenuEl.hidden = true;
      if (dom.layoutBtn) {
        dom.layoutBtn.setAttribute("aria-expanded", "false");
        if (restoreFocus) dom.layoutBtn.focus();
      }
      actions.scheduleNativeLayoutSync({ immediate: true });
    }
    function renderNewShellMenu() {
      const multiHost = actions.isMultiHostAvailable();
      if (dom.newShellBtn) {
        if (multiHost) {
          dom.newShellBtn.setAttribute("aria-haspopup", "menu");
          dom.newShellBtn.setAttribute("aria-expanded", String(state.newShellMenuOpen));
        } else {
          dom.newShellBtn.removeAttribute("aria-haspopup");
          dom.newShellBtn.setAttribute("aria-expanded", "false");
        }
      }
      if (!multiHost && state.newShellMenuOpen) {
        closeNewShellMenu(false);
      }
      if (!dom.newShellMenuEl) return;
      if (!multiHost) {
        dom.newShellMenuEl.replaceChildren();
        dom.newShellMenuEl.hidden = true;
        return;
      }
      const frag = document.createDocumentFragment();
      const heading = document.createElement("div");
      heading.className = "term-layout-menu-heading";
      heading.textContent = "新建终端";
      frag.append(heading);
      const hostsWrap = document.createElement("div");
      hostsWrap.className = "term-new-shell-menu-hosts";
      for (const host of state.hosts) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "term-layout-option term-new-shell-option";
        btn.setAttribute("role", "menuitem");
        btn.dataset.hostId = host.id;
        btn.dataset.hostKind = host.kind;
        btn.dataset.connected = String(host.connected);
        btn.dataset.connecting = String(Boolean(host.connecting));
        btn.disabled = state.remoteMode || state.restoringSnapshot || Boolean(host.connecting);
        const dot = document.createElement("span");
        dot.className = "term-host-picker-dot term-new-shell-dot";
        dot.dataset.tone = host.connecting ? "connecting" : host.connected ? "online" : "idle";
        dot.setAttribute("aria-hidden", "true");
        const label = document.createElement("span");
        label.className = "term-layout-option-label term-new-shell-option-label";
        label.textContent = actions.getCompactHostLabel(host.id);
        const status = document.createElement("span");
        status.className = "term-layout-option-dim term-new-shell-option-status";
        if (host.kind === "ssh") {
          status.textContent = host.connecting ? "连接中" : host.connected ? "已连接" : "未连接";
          status.dataset.tone = host.connecting ? "connecting" : host.connected ? "online" : "idle";
        }
        btn.title = host.kind === "local" ? "在本机新建终端" : host.connected ? `在 ${host.label}（${host.sshTarget || host.id}）新建终端` : `连接并在 ${host.label}（${host.sshTarget || host.id}）新建终端`;
        btn.append(dot, label);
        if (status.textContent) btn.append(status);
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          closeNewShellMenu(false);
          actions.setSelectedTargetHostId(host.id);
          void actions.createShellSession(void 0, { newWorkspace: true, hostId: host.id });
        });
        hostsWrap.append(btn);
      }
      frag.append(hostsWrap);
      const sep = document.createElement("div");
      sep.className = "term-layout-menu-sep";
      sep.setAttribute("role", "separator");
      frag.append(sep);
      const qlBtn = document.createElement("button");
      qlBtn.type = "button";
      qlBtn.className = "term-layout-option term-new-shell-ql-action";
      qlBtn.setAttribute("role", "menuitem");
      qlBtn.dataset.action = "quick-launch";
      qlBtn.disabled = state.remoteMode || state.restoringSnapshot;
      qlBtn.innerHTML = `<span class="term-layout-option-icon" aria-hidden="true">${SLOT_ICONS.play}</span><span class="term-layout-option-label">启动 AI 工具…</span>`;
      qlBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        closeNewShellMenu(false);
        actions.openQuickLaunch(null, dom.newShellBtn, { newWorkspace: true });
      });
      frag.append(qlBtn);
      dom.newShellMenuEl.replaceChildren(frag);
      if (state.newShellMenuOpen && !dom.newShellMenuEl.hidden) {
        actions.scheduleNativeLayoutSync({ immediate: true });
      }
    }
    function openNewShellMenu() {
      if (!dom.newShellMenuEl || !dom.newShellBtn || !actions.isMultiHostAvailable()) return;
      closeLayoutMenu(false);
      actions.closeProxyPopover?.(false);
      state.newShellMenuOpen = true;
      renderNewShellMenu();
      dom.newShellMenuEl.hidden = false;
      dom.newShellBtn.setAttribute("aria-expanded", "true");
      actions.scheduleNativeLayoutSync({ immediate: true });
    }
    function closeNewShellMenu(restoreFocus = false) {
      if (!state.newShellMenuOpen) return;
      state.newShellMenuOpen = false;
      if (dom.newShellMenuEl) dom.newShellMenuEl.hidden = true;
      if (dom.newShellBtn) {
        dom.newShellBtn.setAttribute("aria-expanded", "false");
        if (restoreFocus) dom.newShellBtn.focus();
      }
      actions.scheduleNativeLayoutSync({ immediate: true });
    }
    dom.layoutBtn?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (state.layoutMenuOpen) closeLayoutMenu(false);
      else openLayoutMenu();
    });
    dom.zoomRestoreBtn?.addEventListener("click", () => {
      actions.setZoomedSlot(null);
    });
    actions.scrollActiveTabIntoView = scrollActiveTabIntoView;
    actions.selectSession = selectSession;
    actions.renderEmptyState = renderEmptyState;
    actions.renderTabBar = renderTabBar;
    actions.renderInfoBar = renderInfoBar;
    actions.buildLayoutMenu = buildLayoutMenu;
    actions.renderLayoutMenuState = renderLayoutMenuState;
    actions.openLayoutMenu = openLayoutMenu;
    actions.closeLayoutMenu = closeLayoutMenu;
    actions.renderNewShellMenu = renderNewShellMenu;
    actions.openNewShellMenu = openNewShellMenu;
    actions.closeNewShellMenu = closeNewShellMenu;
  }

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

  // terminal/quick-launch.ts
  var REMOTE_QL_TOOL_META = {
    agy: {
      label: "Antigravity",
      cliBin: "agy",
      installCmd: "npm i -g @google/antigravity",
      skipPermTitle: "跳过命令执行和文件修改确认"
    },
    codex: {
      label: "Codex",
      cliBin: "codex",
      installCmd: "npm i -g @openai/codex",
      skipPermTitle: "以完全自动模式启动 Codex"
    },
    claude: {
      label: "Claude Code",
      cliBin: "claude",
      installCmd: "npm i -g @anthropic-ai/claude-code",
      skipPermTitle: "跳过 Claude Code 权限确认"
    }
  };
  var STORAGE_REMOTE_QL_DIRS_KEY = "modelcat_remote_ql_dirs_v1";
  var REMOTE_QL_MAX_RECENT_DIRS = 6;
  var REMOTE_DIR_FILTER_MIN_ENTRIES = 6;
  function normalizeRemoteDir(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim();
    if (!trimmed) return "";
    if (trimmed === "/") return "/";
    const stripped = trimmed.replace(/\/+$/, "");
    return stripped || "/";
  }
  function readPersistedRemoteDirsMap() {
    try {
      const raw = window.localStorage.getItem(STORAGE_REMOTE_QL_DIRS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
      const result = {};
      for (const [hostId, list] of Object.entries(parsed)) {
        if (!hostId || !Array.isArray(list)) continue;
        const cleaned = [];
        for (const item of list) {
          const norm = normalizeRemoteDir(item);
          if (norm && !cleaned.includes(norm)) {
            cleaned.push(norm);
            if (cleaned.length >= REMOTE_QL_MAX_RECENT_DIRS) break;
          }
        }
        if (cleaned.length) {
          result[hostId] = cleaned;
        }
      }
      return result;
    } catch {
      return {};
    }
  }
  function loadPersistedRemoteDirs(hostId) {
    if (!hostId) return [];
    const map = readPersistedRemoteDirsMap();
    return map[hostId] ? [...map[hostId]] : [];
  }
  function savePersistedRemoteDir(hostId, rawDir) {
    const clean = normalizeRemoteDir(rawDir);
    if (!hostId || !clean) return loadPersistedRemoteDirs(hostId);
    const map = readPersistedRemoteDirsMap();
    const existing = map[hostId] || [];
    const next = [clean, ...existing.filter((d) => d !== clean)].slice(0, REMOTE_QL_MAX_RECENT_DIRS);
    map[hostId] = next;
    try {
      window.localStorage.setItem(STORAGE_REMOTE_QL_DIRS_KEY, JSON.stringify(map));
    } catch {
    }
    return next;
  }
  function mergeRemoteRecentDirs(...lists) {
    const merged = [];
    for (const list of lists) {
      for (const raw of list) {
        const norm = normalizeRemoteDir(raw);
        if (!norm || merged.includes(norm)) continue;
        merged.push(norm);
        if (merged.length >= REMOTE_QL_MAX_RECENT_DIRS) {
          return merged;
        }
      }
    }
    return merged;
  }
  function createRemoteDirFolderIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "term-ql-rdir-item-icon");
    const path = document.createElementNS(ns, "path");
    path.setAttribute(
      "d",
      "M2.25 4.25A1.25 1.25 0 0 1 3.5 3h2.85c.35 0 .68.15.92.41l.76.84c.24.26.57.41.92.41h3.55a1.25 1.25 0 0 1 1.25 1.25v5.84A1.25 1.25 0 0 1 12.5 13h-9a1.25 1.25 0 0 1-1.25-1.25V4.25Z"
    );
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.3");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }
  function flatRemoteModelMatchesTool(modelId, tool, explicitProvider = "") {
    const clean = modelId.replace(/^models\//, "").trim().toLowerCase();
    const prov = explicitProvider.trim().toLowerCase();
    if (!clean) return false;
    if (clean.startsWith("ollama/") || prov.includes("ollama")) {
      return tool === "codex";
    }
    if (tool === "agy") {
      return clean.includes("gemini") || prov.includes("gemini") || prov.includes("antigravity") || prov.includes("google");
    }
    if (tool === "codex") {
      return /(^|\/)(gpt-|codex|o[134](-|$))/.test(clean) || prov.includes("openai") || prov.includes("codex");
    }
    if (tool === "claude") {
      return clean.includes("claude") || prov.includes("claude") || prov.includes("anthropic");
    }
    return false;
  }
  function classifyRemoteModelGroup(id, explicitGroup) {
    const cleanExplicit = String(explicitGroup || "").trim();
    if (cleanExplicit) return cleanExplicit;
    const lower = id.toLowerCase();
    if (lower.includes("gemini")) return "Gemini / Antigravity";
    if (lower.includes("claude")) return "Claude";
    if (/(^|\/)(gpt-|codex|o[134](-|$))/.test(lower)) return "OpenAI / Codex";
    return "远端可用模型";
  }
  function remoteModelGroupPriority(groupLabel, tool) {
    if (groupLabel === "远端直连模型") return 0;
    if (groupLabel === "云端自用") return 1;
    if (groupLabel === "云端计费") return 2;
    if (groupLabel === "指定账号") return 3;
    const lower = groupLabel.toLowerCase();
    if (tool === "agy" && (lower.includes("gemini") || lower.includes("antigravity"))) return 4;
    if (tool === "codex" && (lower.includes("codex") || lower.includes("openai"))) return 4;
    if (tool === "claude" && lower.includes("claude")) return 4;
    if (groupLabel === "本地模型 (Ollama)") return 6;
    if (groupLabel === "远端可用模型") return 7;
    return 5;
  }
  function buildRemotePickerGroups(remote, hostLabel) {
    const snapshot = remote.statusSnapshot;
    if (!snapshot) return { pickerGroups: [], allItems: [] };
    const groupsMap = /* @__PURE__ */ new Map();
    const seenValues = /* @__PURE__ */ new Set();
    const seenNames = /* @__PURE__ */ new Set();
    const pushItem = (groupLabel, item) => {
      const valKey = item.value.trim();
      const nameKey = item.displayName.trim().toLowerCase();
      if (!valKey || seenValues.has(valKey)) return;
      seenValues.add(valKey);
      if (nameKey) seenNames.add(nameKey);
      const list = groupsMap.get(groupLabel) || [];
      list.push(item);
      groupsMap.set(groupLabel, list);
    };
    const hasStructuredSources = Array.isArray(snapshot.connections) && snapshot.connections.length > 0 || Boolean(snapshot.claude_api && Array.isArray(snapshot.claude_api.models) && snapshot.claude_api.models.length > 0);
    if (hasStructuredSources) {
      const structured = buildModelGroups(snapshot, remote.activeTool);
      for (const item of structured.pooledItems) {
        pushItem("远端直连模型", {
          value: item.value,
          displayName: item.displayName,
          sourceBadge: item.sourceBadge || hostLabel,
          groupLabel: "远端直连模型",
          searchExtra: item.searchExtra,
          isAuto: false
        });
      }
      for (const item of structured.catSelfFreeItems) {
        pushItem("云端自用", {
          value: item.value,
          displayName: item.displayName,
          sourceBadge: item.sourceBadge || "自用",
          badgeTone: "free",
          groupLabel: "云端自用",
          isAuto: false
        });
      }
      for (const item of structured.catPaidItems) {
        pushItem("云端计费", {
          value: item.value,
          displayName: item.displayName,
          sourceBadge: item.sourceBadge || "按量",
          badgeTone: "paid",
          groupLabel: "云端计费",
          isAuto: false
        });
      }
      for (const item of structured.pinnedItems) {
        pushItem("指定账号", {
          value: item.value,
          displayName: item.displayName,
          sourceBadge: item.sourceBadge || hostLabel,
          groupLabel: "指定账号",
          isAuto: false
        });
      }
    } else {
      const ingestFlatList = (list, fallbackGroup) => {
        if (!Array.isArray(list)) return;
        for (const raw of list) {
          if (typeof raw === "string") {
            const rawId = raw.trim();
            if (!rawId || isNonChatUtilityModel(rawId)) continue;
            const displayName = rawId.replace(/^models\//, "").trim() || rawId;
            if (!flatRemoteModelMatchesTool(displayName, remote.activeTool, fallbackGroup)) continue;
            if (seenValues.has(rawId) || seenNames.has(displayName.toLowerCase())) continue;
            const groupLabel = classifyRemoteModelGroup(displayName, fallbackGroup);
            pushItem(groupLabel, {
              value: displayName,
              displayName,
              sourceBadge: hostLabel,
              groupLabel,
              isAuto: false
            });
            continue;
          }
          if (raw && typeof raw === "object") {
            const rawId = String(raw.id || raw.name || "").trim();
            if (!rawId || isNonChatUtilityModel(rawId)) continue;
            const displayName = String(raw.display_name || raw.name || rawId).replace(/^models\//, "").trim() || rawId;
            const explicitGroup = String(raw.provider || raw.source || fallbackGroup || "").trim();
            if (!flatRemoteModelMatchesTool(displayName, remote.activeTool, explicitGroup)) continue;
            if (seenValues.has(rawId) || seenNames.has(displayName.toLowerCase())) continue;
            const groupLabel = classifyRemoteModelGroup(displayName, explicitGroup);
            pushItem(groupLabel, {
              value: rawId,
              displayName,
              sourceBadge: String(raw.source || hostLabel).trim() || hostLabel,
              groupLabel,
              isAuto: false
            });
          }
        }
      };
      ingestFlatList(snapshot.available_models);
      ingestFlatList(snapshot.local_models);
      if (remote.activeTool === "codex") {
        ingestFlatList(snapshot.ollama_models, "本地模型 (Ollama)");
      }
      ingestFlatList(snapshot.models);
      ingestFlatList(snapshot.pool?.models);
    }
    const pickerGroups = Array.from(groupsMap.entries()).sort(([a], [b]) => {
      const pa = remoteModelGroupPriority(a, remote.activeTool);
      const pb = remoteModelGroupPriority(b, remote.activeTool);
      if (pa !== pb) return pa - pb;
      return a.localeCompare(b, "zh-CN");
    }).map(([label, items]) => ({
      id: label,
      label,
      items
    }));
    const allItems = pickerGroups.flatMap((g) => g.items);
    return { pickerGroups, allItems };
  }
  function registerQuickLaunch(ctx) {
    const { dom, state, actions } = ctx;
    const remoteQlByHost = /* @__PURE__ */ new Map();
    const rdir = {
      open: false,
      hostId: "",
      connecting: false,
      loading: false,
      currentDir: "",
      parentDir: null,
      entries: [],
      errorText: "",
      lastRequestedDir: "",
      abort: null,
      seq: 0
    };
    const qlCardEl = dom.qlOverlayEl?.querySelector(".term-ql-card") ?? null;
    function isRemoteTargetHost() {
      return actions.getSelectedTargetHostId() !== LOCAL_HOST_ID;
    }
    function getOpenSessionDirsForHost(hostId) {
      const dirs = [];
      for (const sid of state.sessionsOrder) {
        const tab = state.tabs.get(sid);
        if (tab && tab.hostId === hostId && tab.session.cwd) {
          const norm = normalizeRemoteDir(tab.session.cwd);
          if (norm && !dirs.includes(norm)) {
            dirs.push(norm);
          }
        }
      }
      return dirs;
    }
    function syncRemoteRecentDirs(remote) {
      const persisted = loadPersistedRemoteDirs(remote.hostId);
      const sessionDirs = getOpenSessionDirsForHost(remote.hostId);
      const homeList = remote.homeDir ? [remote.homeDir] : [];
      remote.recentDirs = mergeRemoteRecentDirs(
        persisted,
        sessionDirs,
        remote.launcherDirs,
        homeList
      );
      if (!remote.projectDir.trim() && remote.recentDirs.length > 0) {
        remote.projectDir = remote.recentDirs[0];
      }
    }
    function getOrCreateRemoteQl(hostId) {
      let entry = remoteQlByHost.get(hostId);
      if (!entry) {
        entry = {
          hostId,
          loading: false,
          loadSeq: 0,
          launching: false,
          activeTool: "agy",
          projectDir: "",
          homeDir: "",
          launcherDirs: [],
          selectedModelByTool: {},
          skipPermissions: false,
          errorText: "",
          statusSnapshot: null,
          cliStatus: {},
          recentDirs: []
        };
        remoteQlByHost.set(hostId, entry);
      }
      syncRemoteRecentDirs(entry);
      return entry;
    }
    function buildRemoteQuickLaunchState(hostId) {
      const remote = getOrCreateRemoteQl(hostId);
      const toolMeta = REMOTE_QL_TOOL_META[remote.activeTool];
      const cli = remote.cliStatus[remote.activeTool];
      const cliMissing = Boolean(cli && !cli.installed);
      const hostLabel = actions.getHostLabel(hostId);
      const compactHostLabel = actions.getCompactHostLabel(hostId);
      const hostInfo = actions.getHostById(hostId);
      const { pickerGroups, allItems } = buildRemotePickerGroups(remote, compactHostLabel);
      const rawSelectedModel = remote.selectedModelByTool[remote.activeTool] || "";
      const selectedModelObj = rawSelectedModel ? allItems.find((m) => m.value === rawSelectedModel) || null : null;
      const autoLabel = `自动（使用 ${toolMeta.label} 默认模型）`;
      const autoItem = {
        value: "",
        displayName: autoLabel,
        sourceBadge: compactHostLabel,
        groupLabel: "",
        isAuto: true
      };
      const dirReady = Boolean(remote.projectDir.trim());
      const canLaunch = !remote.loading && !remote.launching && !cliMissing && dirReady && Boolean(hostInfo?.connected);
      let disabledReason = "";
      if (remote.loading) disabledReason = `正在连接并读取 ${hostLabel} 配置…`;
      else if (!hostInfo?.connected) disabledReason = `${hostLabel} 尚未连接`;
      else if (cliMissing) disabledReason = `${hostLabel} 未检测到 ${toolMeta.cliBin}`;
      else if (!dirReady) disabledReason = "请先输入或浏览远端主机目录";
      return {
        activeTool: remote.activeTool,
        toolLabel: toolMeta.label,
        projectDir: remote.projectDir,
        recentDirs: remote.recentDirs,
        canPickDir: true,
        isRemote: false,
        hasUsableAccount: true,
        hasAnyToolAccount: true,
        launching: remote.launching,
        canLaunch,
        disabledReason,
        skipPermissions: remote.skipPermissions,
        skipPermissionsTitle: toolMeta.skipPermTitle,
        cliMissing,
        cliMissingText: cliMissing ? `${hostLabel} 未检测到 ${toolMeta.cliBin} 命令` : "",
        cliInstallCommand: cli?.installCommand || toolMeta.installCmd,
        errorText: remote.errorText,
        errorCode: "",
        errorEgressReason: "",
        selectedModel: selectedModelObj ? selectedModelObj.value : "",
        selectedModelDisplay: selectedModelObj ? selectedModelObj.displayName : autoLabel,
        selectedModelBadge: selectedModelObj ? selectedModelObj.sourceBadge : compactHostLabel,
        selectedModelBadgeTone: selectedModelObj?.badgeTone,
        selectedModelIsAuto: !selectedModelObj,
        selectedModelStale: false,
        pickerAutoItem: autoItem,
        pickerGroups
      };
    }
    async function loadRemoteQuickLaunchInfo(hostId, opts = {}) {
      if (!state.api) return;
      const remote = getOrCreateRemoteQl(hostId);
      const seq = ++remote.loadSeq;
      const showLoading = opts.showLoading !== false;
      if (showLoading) {
        remote.loading = true;
        remote.errorText = "";
        if (actions.getSelectedTargetHostId() === hostId) {
          renderQuickLaunch();
        }
      }
      try {
        const connected = await actions.ensureHostConnected(hostId);
        if (remote.loadSeq !== seq) return;
        if (!connected.ok) {
          remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(hostId)}`;
          return;
        }
        const [termRes, statusRes, filesRes] = await Promise.allSettled([
          state.api(apiPathForHost(hostId, "/api/launcher/terminals")),
          state.api(apiPathForHost(hostId, "/api/status")),
          state.api(apiPathForHost(hostId, "/api/terminal/files?limit=1"))
        ]);
        if (remote.loadSeq !== seq) return;
        if (termRes.status === "fulfilled" && termRes.value) {
          const rawMap = termRes.value.cli_tools || termRes.value.cli || termRes.value.tools || {};
          for (const tid of ["agy", "codex", "claude"]) {
            const info = rawMap[tid];
            if (info && typeof info.installed === "boolean") {
              remote.cliStatus[tid] = {
                installed: info.installed,
                installCommand: info.install_command
              };
            }
          }
          const launcherDirs = [];
          const lastDir = normalizeRemoteDir(termRes.value.last_project_dir);
          if (lastDir) launcherDirs.push(lastDir);
          if (Array.isArray(termRes.value.recent_projects)) {
            for (const item of termRes.value.recent_projects) {
              const norm = normalizeRemoteDir(item);
              if (norm && !launcherDirs.includes(norm)) {
                launcherDirs.push(norm);
              }
            }
          }
          remote.launcherDirs = launcherDirs;
        }
        if (statusRes.status === "fulfilled" && statusRes.value) {
          remote.statusSnapshot = statusRes.value;
        }
        if (filesRes.status === "fulfilled" && filesRes.value?.dir) {
          const dir = normalizeRemoteDir(filesRes.value.dir);
          if (dir) {
            remote.homeDir = dir;
          }
        }
        syncRemoteRecentDirs(remote);
      } finally {
        if (remote.loadSeq === seq) {
          remote.loading = false;
          if (actions.getSelectedTargetHostId() === hostId) {
            renderQuickLaunch();
          }
        }
      }
    }
    function isQlRemoteDirPickerOpen() {
      return rdir.open && Boolean(dom.qlRemoteDirEl && !dom.qlRemoteDirEl.hidden);
    }
    function renderRemoteDirPicker() {
      if (!dom.qlRemoteDirEl) return;
      const isOpen = rdir.open;
      dom.qlRemoteDirEl.hidden = !isOpen;
      if (qlCardEl) {
        if (isOpen) qlCardEl.dataset.dirPickerOpen = "true";
        else delete qlCardEl.dataset.dirPickerOpen;
      }
      if (dom.qlChooseDirBtn && isRemoteTargetHost()) {
        dom.qlChooseDirBtn.setAttribute("aria-expanded", String(isOpen));
      }
      if (!isOpen) return;
      const remote = getOrCreateRemoteQl(rdir.hostId);
      const busy = rdir.connecting || rdir.loading;
      const displayPath = rdir.currentDir || "—";
      if (dom.qlRemoteDirPathEl) {
        let bdi = dom.qlRemoteDirPathEl.querySelector("bdi");
        if (!bdi) {
          bdi = document.createElement("bdi");
          dom.qlRemoteDirPathEl.replaceChildren(bdi);
        }
        bdi.textContent = displayPath;
        dom.qlRemoteDirPathEl.title = rdir.currentDir || "";
      }
      if (dom.qlRemoteDirUpBtn) {
        dom.qlRemoteDirUpBtn.disabled = busy || !rdir.parentDir;
      }
      if (dom.qlRemoteDirHomeBtn) {
        const atHome = Boolean(remote.homeDir) && rdir.currentDir === remote.homeDir;
        dom.qlRemoteDirHomeBtn.setAttribute("aria-pressed", String(atHome));
        dom.qlRemoteDirHomeBtn.disabled = busy;
      }
      if (dom.qlRemoteDirRefreshBtn) {
        dom.qlRemoteDirRefreshBtn.disabled = busy;
      }
      if (dom.qlRemoteDirSelectBtn) {
        dom.qlRemoteDirSelectBtn.disabled = busy || !rdir.currentDir;
      }
      const filterQuery = (dom.qlRemoteDirFilterInput?.value || "").trim().toLowerCase();
      if (dom.qlRemoteDirFilterInput) {
        const shouldShowFilter = !busy && (rdir.entries.length >= REMOTE_DIR_FILTER_MIN_ENTRIES || filterQuery.length > 0);
        dom.qlRemoteDirFilterInput.hidden = !shouldShowFilter;
        dom.qlRemoteDirFilterInput.disabled = busy;
      }
      if (dom.qlRemoteDirErrorEl) {
        dom.qlRemoteDirErrorEl.replaceChildren();
        const err = rdir.errorText.trim();
        dom.qlRemoteDirErrorEl.hidden = !err;
        if (err) {
          const span = document.createElement("span");
          span.textContent = err;
          const retryBtn = document.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "egress-inline-link term-ql-retry-btn";
          retryBtn.textContent = "重试";
          retryBtn.addEventListener("click", () => {
            void loadRemoteDir(rdir.lastRequestedDir, { fallbackHome: false });
          });
          dom.qlRemoteDirErrorEl.append(span, retryBtn);
        }
      }
      if (!dom.qlRemoteDirListEl) return;
      dom.qlRemoteDirListEl.replaceChildren();
      if (rdir.connecting) {
        const empty = document.createElement("div");
        empty.className = "term-ql-rdir-empty";
        empty.textContent = `正在连接 ${actions.getHostLabel(rdir.hostId)}…`;
        dom.qlRemoteDirListEl.append(empty);
        if (dom.qlRemoteDirCountEl) dom.qlRemoteDirCountEl.textContent = "";
        return;
      }
      if (rdir.loading) {
        const empty = document.createElement("div");
        empty.className = "term-ql-rdir-empty";
        empty.textContent = "正在读取远端目录…";
        dom.qlRemoteDirListEl.append(empty);
        if (dom.qlRemoteDirCountEl) dom.qlRemoteDirCountEl.textContent = "";
        return;
      }
      const filtered = filterQuery ? rdir.entries.filter((entry) => entry.name.toLowerCase().includes(filterQuery)) : rdir.entries;
      if (dom.qlRemoteDirCountEl) {
        if (!rdir.entries.length) {
          dom.qlRemoteDirCountEl.textContent = "0 个子目录";
        } else if (filterQuery) {
          dom.qlRemoteDirCountEl.textContent = `匹配 ${filtered.length} / ${rdir.entries.length} 个子目录`;
        } else {
          dom.qlRemoteDirCountEl.textContent = `${rdir.entries.length} 个子目录`;
        }
      }
      if (!filtered.length) {
        const empty = document.createElement("div");
        empty.className = "term-ql-rdir-empty";
        empty.textContent = filterQuery ? "没有匹配的子目录" : "当前目录没有子目录";
        dom.qlRemoteDirListEl.append(empty);
        return;
      }
      const frag = document.createDocumentFragment();
      for (const entry of filtered) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "term-ql-rdir-item";
        item.setAttribute("role", "option");
        item.dataset.path = entry.path;
        item.title = entry.path;
        const main = document.createElement("span");
        main.className = "term-ql-rdir-item-main";
        const nameEl = document.createElement("span");
        nameEl.className = "term-ql-rdir-item-name";
        nameEl.textContent = entry.name;
        main.append(createRemoteDirFolderIcon(), nameEl);
        const chevron = document.createElement("span");
        chevron.className = "term-ql-rdir-item-chevron";
        chevron.setAttribute("aria-hidden", "true");
        chevron.textContent = "›";
        item.append(main, chevron);
        item.addEventListener("click", () => {
          void loadRemoteDir(entry.path, { fallbackHome: false });
        });
        frag.append(item);
      }
      dom.qlRemoteDirListEl.append(frag);
    }
    function closeQlRemoteDirPicker(restoreFocus = false) {
      const wasOpen = rdir.open;
      if (rdir.abort) {
        rdir.abort.abort();
        rdir.abort = null;
      }
      rdir.seq += 1;
      rdir.open = false;
      rdir.hostId = "";
      rdir.connecting = false;
      rdir.loading = false;
      rdir.currentDir = "";
      rdir.parentDir = null;
      rdir.entries = [];
      rdir.errorText = "";
      rdir.lastRequestedDir = "";
      if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = "";
      renderRemoteDirPicker();
      if (wasOpen && state.quickLaunchOpen) {
        actions.scheduleNativeLayoutSync?.({ immediate: true });
      }
      if (wasOpen && restoreFocus && dom.qlChooseDirBtn && !dom.qlChooseDirBtn.disabled) {
        dom.qlChooseDirBtn.focus({ preventScroll: true });
      }
    }
    async function loadRemoteDir(dirPath, opts = {}) {
      if (!state.api || !rdir.open || !rdir.hostId) return;
      if (rdir.abort) {
        rdir.abort.abort();
        rdir.abort = null;
      }
      const hostId = rdir.hostId;
      const seq = ++rdir.seq;
      const controller = new AbortController();
      rdir.abort = controller;
      rdir.loading = true;
      rdir.errorText = "";
      rdir.lastRequestedDir = dirPath;
      renderRemoteDirPicker();
      try {
        const qs = new URLSearchParams({ limit: "500" });
        const trimmed = dirPath.trim();
        if (trimmed) qs.set("dir", trimmed);
        const data = await state.api(
          `${apiPathForHost(hostId, "/api/terminal/files")}?${qs.toString()}`,
          void 0,
          controller.signal
        );
        if (controller.signal.aborted || seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) {
          return;
        }
        const resolvedDir = normalizeRemoteDir(data?.dir) || normalizeRemoteDir(trimmed);
        rdir.currentDir = resolvedDir;
        const remote = getOrCreateRemoteQl(hostId);
        if (!trimmed && resolvedDir) {
          remote.homeDir = resolvedDir;
          syncRemoteRecentDirs(remote);
        }
        const parent = normalizeRemoteDir(data?.parent);
        rdir.parentDir = parent && parent !== resolvedDir ? parent : null;
        const rawEntries = Array.isArray(data?.entries) ? data.entries : [];
        rdir.entries = rawEntries.filter((entry) => {
          if (!entry || typeof entry !== "object") return false;
          const isDir = entry.kind === "dir" || entry.is_dir === true;
          return isDir && typeof entry.name === "string" && entry.name.trim().length > 0 && typeof entry.path === "string" && entry.path.trim().length > 0;
        }).map((entry) => ({
          name: String(entry.name),
          path: normalizeRemoteDir(entry.path)
        })).sort((a, b) => a.name.localeCompare(b.name, void 0, { numeric: true, sensitivity: "base" }));
        if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = "";
        rdir.loading = false;
        renderRemoteDirPicker();
      } catch (err) {
        if (controller.signal.aborted || seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) {
          return;
        }
        if (opts.fallbackHome && dirPath.trim()) {
          rdir.abort = null;
          rdir.loading = false;
          await loadRemoteDir("", { fallbackHome: false });
          return;
        }
        rdir.loading = false;
        const msg = err instanceof Error ? err.message : String(err || "未知错误");
        rdir.errorText = `无法读取目录：${msg}`;
        renderRemoteDirPicker();
      } finally {
        if (rdir.abort === controller) {
          rdir.abort = null;
        }
      }
    }
    async function openOrToggleRemoteDirPicker() {
      const hostId = actions.getSelectedTargetHostId();
      if (hostId === LOCAL_HOST_ID || !dom.qlRemoteDirEl) return;
      if (rdir.open && rdir.hostId === hostId) {
        closeQlRemoteDirPicker(true);
        return;
      }
      closeQlModelPicker(false);
      if (rdir.abort) {
        rdir.abort.abort();
        rdir.abort = null;
      }
      const seq = ++rdir.seq;
      rdir.open = true;
      rdir.hostId = hostId;
      rdir.connecting = false;
      rdir.loading = false;
      rdir.currentDir = "";
      rdir.parentDir = null;
      rdir.entries = [];
      rdir.errorText = "";
      rdir.lastRequestedDir = "";
      if (dom.qlRemoteDirFilterInput) dom.qlRemoteDirFilterInput.value = "";
      const remote = getOrCreateRemoteQl(hostId);
      const hostInfo = actions.getHostById(hostId);
      if (!hostInfo?.connected) {
        rdir.connecting = true;
        renderRemoteDirPicker();
        actions.scheduleNativeLayoutSync?.({ immediate: true });
        const connected = await actions.ensureHostConnected(hostId);
        if (seq !== rdir.seq || !rdir.open || rdir.hostId !== hostId) return;
        rdir.connecting = false;
        if (!connected.ok) {
          remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(hostId)}`;
          closeQlRemoteDirPicker(false);
          renderQuickLaunch();
          return;
        }
        remote.errorText = "";
        if (!remote.statusSnapshot) {
          void loadRemoteQuickLaunchInfo(hostId, { showLoading: false });
        }
        renderQuickLaunch();
      }
      const initialDir = remote.projectDir.trim() || remote.homeDir || "";
      await loadRemoteDir(initialDir, { fallbackHome: true });
      if (state.quickLaunchOpen) {
        actions.scheduleNativeLayoutSync?.({ immediate: true });
      }
    }
    function selectCurrentRemoteDir() {
      if (!rdir.open || !rdir.hostId || rdir.loading || rdir.connecting || !rdir.currentDir) return;
      const hostId = rdir.hostId;
      const chosenDir = normalizeRemoteDir(rdir.currentDir);
      if (!chosenDir) return;
      const remote = getOrCreateRemoteQl(hostId);
      remote.projectDir = chosenDir;
      remote.errorText = "";
      savePersistedRemoteDir(hostId, chosenDir);
      syncRemoteRecentDirs(remote);
      state.qlLastRecentSig = "";
      closeQlRemoteDirPicker(false);
      renderQuickLaunch();
    }
    function isQlModelPickerOpen() {
      return Boolean(dom.qlModelPanel && !dom.qlModelPanel.hidden);
    }
    function qlModelPickerOptions() {
      if (!dom.qlModelResults) return [];
      return [...dom.qlModelResults.querySelectorAll(".launcher-model-option")];
    }
    function setQlModelActiveIndex(nextIndex, scrollIntoView = true) {
      if (!dom.qlModelSearch) return;
      const options = qlModelPickerOptions();
      if (!options.length) {
        state.qlModelActiveIndex = -1;
        dom.qlModelSearch.removeAttribute("aria-activedescendant");
        return;
      }
      const clamped = (nextIndex % options.length + options.length) % options.length;
      state.qlModelActiveIndex = clamped;
      for (let i = 0; i < options.length; i++) {
        options[i].toggleAttribute("data-active", i === clamped);
      }
      const activeOption = options[clamped];
      dom.qlModelSearch.setAttribute("aria-activedescendant", activeOption.id);
      if (scrollIntoView) activeOption.scrollIntoView({ block: "nearest" });
    }
    function sizeQlModelPickerPanel() {
      if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelResults || dom.qlModelPanel.hidden) return;
      const triggerRect = dom.qlModelTrigger.getBoundingClientRect();
      const rootRect = dom.root.getBoundingClientRect();
      const topBound = rootRect.height > 0 ? rootRect.top : 0;
      const bottomBound = rootRect.height > 0 ? rootRect.bottom : window.innerHeight || document.documentElement.clientHeight || 0;
      if (!bottomBound || !triggerRect.top && !triggerRect.bottom) return;
      const spaceBelow = Math.floor(bottomBound - triggerRect.bottom - 12);
      const spaceAbove = Math.floor(triggerRect.top - topBound - 12);
      const openAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      dom.qlModelPanel.dataset.placement = openAbove ? "top" : "bottom";
      const availableSpace = openAbove ? spaceAbove : spaceBelow;
      const chromeHeight = 64;
      const maxHeight = Math.max(96, Math.min(320, availableSpace - chromeHeight));
      dom.qlModelResults.style.maxHeight = maxHeight + "px";
      if (state.quickLaunchOpen) {
        actions.scheduleNativeLayoutSync?.();
      }
    }
    function closeQlModelPicker(restoreFocus = false) {
      if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelResults || !dom.qlModelSearch) return;
      const wasOpen = !dom.qlModelPanel.hidden;
      dom.qlModelPanel.hidden = true;
      delete dom.qlModelPanel.dataset.placement;
      dom.qlModelResults.style.maxHeight = "";
      dom.qlModelTrigger.setAttribute("aria-expanded", "false");
      dom.qlModelSearch.removeAttribute("aria-activedescendant");
      state.qlModelActiveIndex = -1;
      if (wasOpen && state.quickLaunchOpen) {
        actions.scheduleNativeLayoutSync?.({ immediate: true });
      }
      if (wasOpen && restoreFocus && !dom.qlModelTrigger.disabled) {
        dom.qlModelTrigger.focus({ preventScroll: true });
      }
    }
    function renderQlModelOption(item, optionSeq, isSelected) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.tabIndex = -1;
      btn.className = "launcher-model-option";
      btn.id = "term-ql-model-opt-" + optionSeq;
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
    function refreshQlModelPicker(preferSelected = false) {
      if (!dom.qlModelPanel || !dom.qlModelSearch || !dom.qlModelResults || dom.qlModelPanel.hidden || !state.qlLastState) return;
      const qlState = state.qlLastState;
      const prevActiveBtn = preferSelected ? null : qlModelPickerOptions()[state.qlModelActiveIndex] ?? null;
      const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== void 0);
      const prevActiveVal = hasPrevActive ? prevActiveBtn?.dataset.value ?? "" : "";
      const rawQuery = dom.qlModelSearch.value.trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
      const selectedVal = qlState.selectedModelStale && !qlState.selectedModel ? null : qlState.selectedModel;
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
      if (qlState.pickerAutoItem && matchesTokens(qlState.pickerAutoItem)) {
        const isSelected = selectedVal === "";
        if (isSelected) selectedOptionIndex = optionSeq;
        if (hasPrevActive && prevActiveVal === "") preservedActiveIndex = optionSeq;
        const autoWrap = document.createElement("div");
        autoWrap.className = "launcher-model-group launcher-model-group-auto";
        autoWrap.append(renderQlModelOption(qlState.pickerAutoItem, optionSeq, isSelected));
        optionSeq += 1;
        content.append(autoWrap);
      }
      for (const groupSpec of qlState.pickerGroups) {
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
          groupEl.append(renderQlModelOption(item, optionSeq, isSelected));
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
      dom.qlModelResults.replaceChildren(content);
      sizeQlModelPickerPanel();
      if (!optionSeq) {
        setQlModelActiveIndex(-1, false);
        return;
      }
      const targetIdx = preservedActiveIndex >= 0 ? preservedActiveIndex : (preferSelected || !tokens.length) && selectedOptionIndex >= 0 ? selectedOptionIndex : 0;
      setQlModelActiveIndex(targetIdx, preferSelected);
    }
    function openQlModelPicker() {
      if (!dom.qlModelPanel || !dom.qlModelTrigger || !dom.qlModelSearch || dom.qlModelTrigger.disabled) return;
      if (!dom.qlModelPanel.hidden) {
        closeQlModelPicker(true);
        return;
      }
      closeQlRemoteDirPicker(false);
      dom.qlModelSearch.value = "";
      dom.qlModelPanel.hidden = false;
      dom.qlModelTrigger.setAttribute("aria-expanded", "true");
      refreshQlModelPicker(true);
      actions.scheduleNativeLayoutSync?.({ immediate: true });
      dom.qlModelSearch.focus({ preventScroll: true });
    }
    function selectQlModelValue(value) {
      if (isRemoteTargetHost()) {
        const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
        remote.selectedModelByTool[remote.activeTool] = value;
        closeQlModelPicker(true);
        renderQuickLaunch();
        return;
      }
      window.modelcatLauncher?.setQuickLaunchModel?.(value);
      closeQlModelPicker(true);
      renderQuickLaunch();
    }
    function normalizeDirForChipMatch(value) {
      const clean = String(value || "").trim();
      if (!clean) return "";
      return clean === "/" ? "/" : clean.replace(/\/+$/, "");
    }
    function renderQlRecentDirs(qlState) {
      if (!dom.qlRecentDirsEl) return;
      const recent = qlState.recentDirs.slice(0, REMOTE_QL_MAX_RECENT_DIRS);
      const current = normalizeDirForChipMatch(qlState.projectDir);
      const sig = JSON.stringify([current, recent, qlState.launching]);
      if (sig === state.qlLastRecentSig) return;
      state.qlLastRecentSig = sig;
      dom.qlRecentDirsEl.replaceChildren();
      if (!recent.length) {
        dom.qlRecentDirsEl.hidden = true;
        return;
      }
      dom.qlRecentDirsEl.hidden = false;
      for (const dir of recent) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "recent-chip";
        chip.textContent = pathBasename(dir);
        chip.title = dir;
        chip.disabled = qlState.launching;
        const norm = normalizeDirForChipMatch(dir);
        chip.setAttribute("aria-pressed", String(Boolean(current) && norm === current));
        chip.addEventListener("click", () => {
          if (isRemoteTargetHost()) {
            const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
            remote.projectDir = dir;
            remote.errorText = "";
            renderQuickLaunch();
            return;
          }
          window.modelcatLauncher?.setQuickLaunchProjectDir?.(dir, { immediate: true });
        });
        dom.qlRecentDirsEl.append(chip);
      }
    }
    function renderQlError(qlState) {
      if (!dom.qlErrorEl) return;
      const message = qlState.errorText || (!qlState.hasUsableAccount && !qlState.isRemote ? qlState.disabledReason : "");
      dom.qlErrorEl.replaceChildren();
      dom.qlErrorEl.hidden = !message;
      if (!message) return;
      const textSpan = document.createElement("span");
      textSpan.textContent = message;
      dom.qlErrorEl.append(textSpan);
      const targetHostId = actions.getSelectedTargetHostId();
      if (targetHostId !== LOCAL_HOST_ID && qlState.errorText) {
        const hostInfo = actions.getHostById(targetHostId);
        const remote = getOrCreateRemoteQl(targetHostId);
        if (!hostInfo?.connected && !remote.loading) {
          const retryBtn = document.createElement("button");
          retryBtn.type = "button";
          retryBtn.className = "egress-inline-link term-ql-retry-btn";
          retryBtn.textContent = "重试连接";
          retryBtn.addEventListener("click", () => {
            void loadRemoteQuickLaunchInfo(targetHostId);
          });
          dom.qlErrorEl.append(retryBtn);
        }
      }
      const reason = String(qlState.errorEgressReason || "").trim().toLowerCase();
      const isProxyError = qlState.errorCode === "proxy_unavailable" || Boolean(reason) || message.includes("固定出口");
      if (isProxyError) {
        if ((reason === "quota_exhausted" || reason === "seat_expired") && typeof state.callbacks.getCatEgressUrl === "function") {
          const link = document.createElement("a");
          link.className = "egress-inline-link";
          link.href = state.callbacks.getCatEgressUrl();
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = "续费 / 加油包 ↗";
          dom.qlErrorEl.append(link);
        } else if (typeof state.callbacks.openEgress === "function") {
          const link = document.createElement("button");
          link.type = "button";
          link.className = "egress-inline-link";
          link.textContent = "前往固定出口 →";
          link.addEventListener("click", () => {
            closeQuickLaunch(false);
            state.callbacks.openEgress?.();
          });
          dom.qlErrorEl.append(link);
        }
      }
    }
    function renderQuickLaunch() {
      if (!state.quickLaunchOpen || !dom.qlOverlayEl) return;
      actions.renderHostPickers();
      const targetHostId = actions.getSelectedTargetHostId();
      const isRemoteTarget = targetHostId !== LOCAL_HOST_ID;
      let qlState;
      if (isRemoteTarget) {
        qlState = buildRemoteQuickLaunchState(targetHostId);
      } else {
        const launcher = window.modelcatLauncher;
        if (!launcher?.getQuickLaunchState) return;
        qlState = launcher.getQuickLaunchState();
      }
      state.qlLastState = qlState;
      if (dom.qlTitleEl) {
        const hostSuffix = actions.shouldShowHostBadge(targetHostId) ? `（${actions.getHostLabel(targetHostId)}）` : "";
        const titleText = !state.quickLaunchNewWorkspace && state.quickLaunchTargetSlotIndex !== null && actions.isMultiPane() ? `在窗格 ${state.quickLaunchTargetSlotIndex + 1} 启动工具${hostSuffix}` : `启动工具${hostSuffix}`;
        if (dom.qlTitleEl.textContent !== titleText) dom.qlTitleEl.textContent = titleText;
      }
      if (dom.qlToolsEl) {
        for (const btn of dom.qlToolsEl.querySelectorAll("button[data-ql-tool]")) {
          const toolId = btn.dataset.qlTool;
          btn.setAttribute("aria-pressed", String(toolId === qlState.activeTool));
          btn.disabled = qlState.launching;
        }
      }
      if (dom.qlDirInput) {
        if (dom.qlDirInput.value !== qlState.projectDir) {
          dom.qlDirInput.value = qlState.projectDir;
        }
        dom.qlDirInput.placeholder = isRemoteTarget || state.isSshHost ? "/Users/you/workspace/my-project（远端主机目录）" : "/Users/you/workspace/my-project";
        dom.qlDirInput.disabled = qlState.launching;
      }
      if (dom.qlChooseDirBtn) {
        dom.qlChooseDirBtn.hidden = !qlState.canPickDir;
        dom.qlChooseDirBtn.disabled = qlState.launching || state.qlDirPicking;
        if (isRemoteTarget) {
          dom.qlChooseDirBtn.setAttribute("aria-expanded", String(isQlRemoteDirPickerOpen()));
        } else {
          dom.qlChooseDirBtn.removeAttribute("aria-expanded");
        }
      }
      if (rdir.open && (!isRemoteTarget || rdir.hostId !== targetHostId)) {
        closeQlRemoteDirPicker(false);
      }
      renderQlRecentDirs(qlState);
      if (dom.qlModelTrigger && dom.qlModelNameEl && dom.qlModelSourceEl) {
        dom.qlModelTrigger.disabled = qlState.launching;
        dom.qlModelNameEl.textContent = qlState.selectedModelDisplay;
        if (qlState.selectedModelIsAuto) dom.qlModelNameEl.dataset.auto = "true";
        else delete dom.qlModelNameEl.dataset.auto;
        if (qlState.selectedModelStale) dom.qlModelTrigger.dataset.stale = "true";
        else delete dom.qlModelTrigger.dataset.stale;
        if (qlState.selectedModelBadge) {
          dom.qlModelSourceEl.textContent = qlState.selectedModelBadge;
          dom.qlModelSourceEl.hidden = false;
          if (qlState.selectedModelBadgeTone) dom.qlModelSourceEl.dataset.tone = qlState.selectedModelBadgeTone;
          else delete dom.qlModelSourceEl.dataset.tone;
          dom.qlModelTrigger.title = qlState.selectedModelDisplay + " " + qlState.selectedModelBadge;
        } else {
          dom.qlModelSourceEl.textContent = "";
          dom.qlModelSourceEl.hidden = true;
          delete dom.qlModelSourceEl.dataset.tone;
          dom.qlModelTrigger.title = qlState.selectedModelDisplay;
        }
      }
      if (isQlModelPickerOpen()) {
        refreshQlModelPicker(false);
      }
      if (dom.qlCliMissingEl && dom.qlCliMissingText) {
        dom.qlCliMissingEl.hidden = !qlState.cliMissing;
        if (qlState.cliMissing) {
          dom.qlCliMissingText.textContent = qlState.cliMissingText;
          if (dom.qlCliInstallBtn) {
            const nextCmd = qlState.cliInstallCommand || "";
            if (dom.qlCliInstallBtn.dataset.installCmd !== nextCmd) {
              window.clearTimeout(state.qlCliCopyTimer);
              delete dom.qlCliInstallBtn.dataset.copied;
              dom.qlCliInstallBtn.dataset.installCmd = nextCmd;
            }
            dom.qlCliInstallBtn.hidden = !nextCmd;
            dom.qlCliInstallBtn.title = nextCmd;
            if (dom.qlCliInstallBtn.dataset.copied !== "true") {
              dom.qlCliInstallBtn.replaceChildren(document.createTextNode("复制安装命令"));
              window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, "copy");
            }
          }
        }
      }
      renderQlError(qlState);
      if (dom.qlSkipPermissionsBox) {
        dom.qlSkipPermissionsBox.dataset.active = qlState.skipPermissions ? "true" : "false";
        dom.qlSkipPermissionsBox.title = qlState.skipPermissionsTitle;
      }
      if (dom.qlSkipPermissionsToggle) {
        dom.qlSkipPermissionsToggle.checked = qlState.skipPermissions;
        dom.qlSkipPermissionsToggle.disabled = qlState.launching;
      }
      if (dom.qlOpenLauncherBtn) {
        dom.qlOpenLauncherBtn.hidden = isRemoteTarget;
        dom.qlOpenLauncherBtn.disabled = qlState.launching;
      }
      if (dom.qlCancelBtn) {
        dom.qlCancelBtn.disabled = qlState.launching;
      }
      if (dom.qlSubmitBtn) {
        dom.qlSubmitBtn.disabled = !qlState.canLaunch;
        dom.qlSubmitBtn.title = qlState.disabledReason || "";
        const nextBtnText = qlState.launching ? `正在启动 ${qlState.toolLabel}…` : `启动 ${qlState.toolLabel}`;
        if (nextBtnText !== state.qlLastSubmitText || !dom.qlSubmitBtn.querySelector(".glyph")) {
          state.qlLastSubmitText = nextBtnText;
          dom.qlSubmitBtn.replaceChildren(document.createTextNode(nextBtnText));
          window.modelcatVisuals?.setIcon?.(dom.qlSubmitBtn, "play");
        }
      }
    }
    function resolveToolbarQuickLaunchSlot() {
      if (!actions.isMultiPane() || state.sessionsOrder.length === 0) return null;
      if (state.zoomedSlotIndex !== null) {
        return !state.slotSessionIds[state.zoomedSlotIndex] ? state.zoomedSlotIndex : null;
      }
      if (!state.slotSessionIds[state.focusedSlotIndex]) {
        return state.focusedSlotIndex;
      }
      const firstEmpty = state.slotSessionIds.findIndex((sid) => !sid);
      return firstEmpty >= 0 ? firstEmpty : null;
    }
    function openQuickLaunch(targetSlotIndex = null, triggerEl = null, opts = {}) {
      if (state.restoringSnapshot) return;
      const newWorkspace = Boolean(opts.newWorkspace);
      if (state.remoteMode || !dom.qlOverlayEl || !window.modelcatLauncher?.getQuickLaunchState) {
        if (!newWorkspace && typeof targetSlotIndex === "number") {
          state.pendingTargetSlotIndex = targetSlotIndex;
        } else {
          state.pendingTargetSlotIndex = null;
        }
        state.callbacks.openLauncher?.();
        return;
      }
      actions.closeLayoutMenu(false);
      actions.closeNewShellMenu?.(false);
      actions.closeProxyPopover?.(false);
      const validSlot = !newWorkspace && typeof targetSlotIndex === "number" && actions.isMultiPane() && targetSlotIndex >= 0 && targetSlotIndex < actions.slotCount() ? targetSlotIndex : null;
      state.quickLaunchNewWorkspace = newWorkspace;
      state.quickLaunchTargetSlotIndex = validSlot;
      state.quickLaunchTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      if (state.jumpPaletteOpen) {
        actions.closeJumpPalette(false);
      }
      closeQlModelPicker(false);
      closeQlRemoteDirPicker(false);
      state.quickLaunchOpen = true;
      state.qlLastRecentSig = "";
      state.qlUnsubscribe?.();
      state.qlUnsubscribe = window.modelcatLauncher.subscribeQuickLaunch(() => {
        if (!isRemoteTargetHost()) {
          renderQuickLaunch();
        }
      });
      window.modelcatLauncher.prepareQuickLaunch();
      if (isRemoteTargetHost()) {
        void loadRemoteQuickLaunchInfo(actions.getSelectedTargetHostId());
      }
      renderQuickLaunch();
      dom.qlOverlayEl.hidden = false;
      actions.scheduleNativeLayoutSync({ immediate: true });
      requestAnimationFrame(() => {
        if (!state.quickLaunchOpen) return;
        if (dom.qlDirInput && !dom.qlDirInput.value.trim()) {
          dom.qlDirInput.focus({ preventScroll: true });
        } else if (dom.qlSubmitBtn && !dom.qlSubmitBtn.disabled) {
          dom.qlSubmitBtn.focus({ preventScroll: true });
        } else if (dom.qlCloseBtn) {
          dom.qlCloseBtn.focus({ preventScroll: true });
        }
      });
    }
    function closeQuickLaunch(restoreFocus = false) {
      if (!state.quickLaunchOpen) return;
      state.quickLaunchOpen = false;
      closeQlModelPicker(false);
      closeQlRemoteDirPicker(false);
      state.quickLaunchTargetSlotIndex = null;
      state.quickLaunchNewWorkspace = false;
      state.qlUnsubscribe?.();
      state.qlUnsubscribe = null;
      state.qlLastState = null;
      if (dom.qlOverlayEl) dom.qlOverlayEl.hidden = true;
      actions.scheduleNativeLayoutSync({ immediate: true });
      const returnFocusTo = state.quickLaunchTriggerEl;
      state.quickLaunchTriggerEl = null;
      if (restoreFocus && state.isPageVisible) {
        if (returnFocusTo && returnFocusTo.isConnected && !returnFocusTo.hidden && returnFocusTo.offsetParent !== null) {
          actions.requestGuestFrameFocus();
          returnFocusTo.focus({ preventScroll: true });
        } else if (state.activeSessionId) {
          actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
      }
    }
    function onQuickLaunchHostChanged() {
      if (!state.quickLaunchOpen) return;
      closeQlModelPicker(false);
      closeQlRemoteDirPicker(false);
      state.qlLastRecentSig = "";
      if (isRemoteTargetHost()) {
        void loadRemoteQuickLaunchInfo(actions.getSelectedTargetHostId());
      } else {
        renderQuickLaunch();
      }
    }
    async function submitQuickLaunch() {
      if (!state.quickLaunchOpen) return;
      const targetHostId = actions.getSelectedTargetHostId();
      const targetSlot = state.quickLaunchNewWorkspace ? null : state.quickLaunchTargetSlotIndex;
      if (targetSlot === null) {
        state.pendingTargetSlotIndex = null;
      }
      if (targetHostId !== LOCAL_HOST_ID) {
        if (!state.api) return;
        const remote = getOrCreateRemoteQl(targetHostId);
        if (remote.launching || remote.loading) return;
        const dir = remote.projectDir.trim();
        if (!dir) {
          remote.errorText = "请先输入远端主机目录";
          renderQuickLaunch();
          return;
        }
        remote.launching = true;
        remote.errorText = "";
        renderQuickLaunch();
        try {
          const connected = await actions.ensureHostConnected(targetHostId);
          if (!connected.ok) {
            remote.errorText = connected.error || `无法连接 ${actions.getHostLabel(targetHostId)}`;
            return;
          }
          const est = actions.estimateSize(targetSlot ?? void 0);
          const validatedModelId = buildRemoteQuickLaunchState(targetHostId).selectedModel || null;
          let useProxy = false;
          if (state.terminalDefaultProxy) {
            try {
              const proxyStatus = await state.api(
                apiPathForHost(targetHostId, "/api/terminal/proxy-status")
              );
              useProxy = isProxyStatusRunning(proxyStatus);
            } catch {
              useProxy = false;
            }
          }
          const createEndpoint = apiPathForHost(targetHostId, "/api/terminal/sessions");
          let created;
          try {
            created = await state.api(createEndpoint, {
              tool: remote.activeTool,
              cwd: dir,
              model_id: validatedModelId,
              cross_pool_auto: false,
              proxy_enabled: useProxy,
              skip_permissions: remote.skipPermissions,
              cols: est.cols,
              rows: est.rows
            });
          } catch (proxyErr) {
            if (useProxy && isProxyUnavailableError(proxyErr)) {
              created = await state.api(createEndpoint, {
                tool: remote.activeTool,
                cwd: dir,
                model_id: validatedModelId,
                cross_pool_auto: false,
                proxy_enabled: false,
                skip_permissions: remote.skipPermissions,
                cols: est.cols,
                rows: est.rows
              });
              state.notify("固定出口暂不可用，已使用远端直连打开终端");
            } else {
              throw proxyErr;
            }
          }
          savePersistedRemoteDir(targetHostId, dir);
          syncRemoteRecentDirs(remote);
          const sessionPayload = {
            ...created,
            hostId: targetHostId,
            remoteSessionId: created.id
          };
          actions.attachSession(sessionPayload, targetSlot ?? void 0, {
            hostId: targetHostId,
            newWorkspace: state.quickLaunchNewWorkspace
          });
          closeQuickLaunch(false);
          const attachedTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
          if (attachedTab) {
            actions.focusTerminalEntry(attachedTab);
          }
        } catch (err) {
          remote.errorText = "启动失败：" + (err instanceof Error ? err.message : String(err));
        } finally {
          remote.launching = false;
          renderQuickLaunch();
        }
        return;
      }
      const launcher = window.modelcatLauncher;
      if (!launcher?.launchEmbeddedFromQuickLaunch) return;
      const result = await launcher.launchEmbeddedFromQuickLaunch({ targetSlotIndex: targetSlot });
      if (result.ok) {
        closeQuickLaunch(false);
        const attachedId = result.session?.id ?? state.activeSessionId;
        const attachedTab = attachedId ? state.tabs.get(attachedId) : null;
        if (attachedTab) {
          actions.focusTerminalEntry(attachedTab);
          requestAnimationFrame(() => {
            if (!state.quickLaunchOpen && !state.jumpPaletteOpen) {
              actions.focusTerminalEntry(attachedTab);
            }
          });
        }
      } else {
        renderQuickLaunch();
      }
    }
    async function copyQlCliInstallCommand() {
      const cmd = state.qlLastState?.cliInstallCommand || "";
      if (!cmd || !dom.qlCliInstallBtn) return;
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(cmd);
          copied = true;
        } catch {
          copied = false;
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
        state.notify("复制失败，请手动执行：" + cmd);
        return;
      }
      state.notify("已复制安装命令：" + cmd);
      window.clearTimeout(state.qlCliCopyTimer);
      dom.qlCliInstallBtn.dataset.copied = "true";
      dom.qlCliInstallBtn.replaceChildren(document.createTextNode("已复制"));
      window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, "check");
      state.qlCliCopyTimer = window.setTimeout(() => {
        if (!dom.qlCliInstallBtn) return;
        delete dom.qlCliInstallBtn.dataset.copied;
        dom.qlCliInstallBtn.replaceChildren(document.createTextNode("复制安装命令"));
        window.modelcatVisuals?.setIcon?.(dom.qlCliInstallBtn, "copy");
      }, 2e3);
    }
    dom.qlBackdropEl?.addEventListener("click", () => {
      closeQuickLaunch(true);
    });
    dom.qlCloseBtn?.addEventListener("click", () => {
      closeQuickLaunch(true);
    });
    dom.qlCancelBtn?.addEventListener("click", () => {
      closeQuickLaunch(true);
    });
    dom.qlOpenLauncherBtn?.addEventListener("click", () => {
      const slot = state.quickLaunchNewWorkspace ? null : state.quickLaunchTargetSlotIndex;
      closeQuickLaunch(false);
      state.pendingTargetSlotIndex = slot;
      state.callbacks.openLauncher?.();
    });
    dom.qlSubmitBtn?.addEventListener("click", () => {
      void submitQuickLaunch();
    });
    if (dom.qlToolsEl) {
      for (const btn of dom.qlToolsEl.querySelectorAll("button[data-ql-tool]")) {
        btn.addEventListener("click", () => {
          const rawTool = btn.dataset.qlTool;
          if (rawTool === "agy" || rawTool === "codex" || rawTool === "claude") {
            closeQlModelPicker(false);
            if (isRemoteTargetHost()) {
              const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
              remote.activeTool = rawTool;
              remote.errorText = "";
              renderQuickLaunch();
              return;
            }
            window.modelcatLauncher?.setQuickLaunchTool?.(rawTool);
          }
        });
      }
    }
    dom.qlDirInput?.addEventListener("input", () => {
      if (dom.qlDirInput) {
        if (isRemoteTargetHost()) {
          const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
          remote.projectDir = dom.qlDirInput.value;
          renderQuickLaunch();
          return;
        }
        window.modelcatLauncher?.setQuickLaunchProjectDir?.(dom.qlDirInput.value);
      }
    });
    dom.qlDirInput?.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && !isQlModelPickerOpen() && dom.qlDirInput) {
        event.preventDefault();
        if (isRemoteTargetHost()) {
          const currentRemote = buildRemoteQuickLaunchState(actions.getSelectedTargetHostId());
          if (currentRemote.canLaunch) {
            void submitQuickLaunch();
          }
          return;
        }
        const currentState = window.modelcatLauncher?.getQuickLaunchState?.();
        if (currentState?.canLaunch) {
          void submitQuickLaunch();
        } else {
          window.modelcatLauncher?.setQuickLaunchProjectDir?.(dom.qlDirInput.value, { immediate: true });
        }
      }
    });
    dom.qlChooseDirBtn?.addEventListener("click", () => {
      if (!dom.qlChooseDirBtn) return;
      if (isRemoteTargetHost()) {
        void openOrToggleRemoteDirPicker();
        return;
      }
      if (state.qlDirPicking) return;
      state.qlDirPicking = true;
      dom.qlChooseDirBtn.disabled = true;
      void Promise.resolve(window.modelcatLauncher?.pickQuickLaunchDir?.()).catch(() => null).finally(() => {
        state.qlDirPicking = false;
        if (dom.qlChooseDirBtn) {
          dom.qlChooseDirBtn.disabled = Boolean(state.qlLastState?.launching);
        }
      });
    });
    dom.qlRemoteDirUpBtn?.addEventListener("click", () => {
      if (!rdir.parentDir || rdir.loading || rdir.connecting) return;
      void loadRemoteDir(rdir.parentDir, { fallbackHome: false });
    });
    dom.qlRemoteDirHomeBtn?.addEventListener("click", () => {
      if (rdir.loading || rdir.connecting) return;
      void loadRemoteDir("", { fallbackHome: false });
    });
    dom.qlRemoteDirRefreshBtn?.addEventListener("click", () => {
      if (rdir.loading || rdir.connecting) return;
      void loadRemoteDir(rdir.currentDir || rdir.lastRequestedDir, { fallbackHome: false });
    });
    dom.qlRemoteDirCloseBtn?.addEventListener("click", () => {
      closeQlRemoteDirPicker(true);
    });
    dom.qlRemoteDirSelectBtn?.addEventListener("click", () => {
      selectCurrentRemoteDir();
    });
    dom.qlRemoteDirFilterInput?.addEventListener("input", () => {
      renderRemoteDirPicker();
    });
    dom.qlSkipPermissionsToggle?.addEventListener("change", () => {
      if (dom.qlSkipPermissionsToggle) {
        if (isRemoteTargetHost()) {
          const remote = getOrCreateRemoteQl(actions.getSelectedTargetHostId());
          remote.skipPermissions = Boolean(dom.qlSkipPermissionsToggle.checked);
          renderQuickLaunch();
          return;
        }
        window.modelcatLauncher?.setQuickLaunchSkipPermissions?.(Boolean(dom.qlSkipPermissionsToggle.checked));
      }
    });
    dom.qlCliInstallBtn?.addEventListener("click", () => {
      void copyQlCliInstallCommand();
    });
    const preventQlModelPickerBlurWhileOpen = (event) => {
      if (isQlModelPickerOpen()) event.preventDefault();
    };
    dom.qlModelTrigger?.addEventListener("mousedown", preventQlModelPickerBlurWhileOpen);
    dom.qlModelLabel?.addEventListener("mousedown", preventQlModelPickerBlurWhileOpen);
    dom.qlModelTrigger?.addEventListener("click", () => openQlModelPicker());
    dom.qlModelSearch?.addEventListener("input", () => refreshQlModelPicker(false));
    dom.qlModelResults?.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".launcher-model-option");
      if (!item || item.dataset.value === void 0) return;
      selectQlModelValue(item.dataset.value);
    });
    dom.qlModelResults?.addEventListener("pointermove", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const item = target?.closest(".launcher-model-option");
      if (!item) return;
      const idx = qlModelPickerOptions().indexOf(item);
      if (idx >= 0 && idx !== state.qlModelActiveIndex) {
        setQlModelActiveIndex(idx, false);
      }
    });
    dom.qlModelPanel?.addEventListener("keydown", (event) => {
      if (!dom.qlModelPanel || dom.qlModelPanel.hidden || event.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setQlModelActiveIndex(state.qlModelActiveIndex + 1, true);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setQlModelActiveIndex(state.qlModelActiveIndex < 0 ? 0 : state.qlModelActiveIndex - 1, true);
        return;
      }
      if (event.key === "Home" && (event.target !== dom.qlModelSearch || !dom.qlModelSearch?.value)) {
        event.preventDefault();
        setQlModelActiveIndex(0, true);
        return;
      }
      if (event.key === "End" && (event.target !== dom.qlModelSearch || !dom.qlModelSearch?.value)) {
        event.preventDefault();
        const opts = qlModelPickerOptions();
        if (opts.length) setQlModelActiveIndex(opts.length - 1, true);
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const opts = qlModelPickerOptions();
        const picked = opts[state.qlModelActiveIndex] || opts[0];
        if (picked && picked.dataset.value !== void 0) {
          selectQlModelValue(picked.dataset.value);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeQlModelPicker(true);
      }
    });
    dom.qlModelPickerWrap?.addEventListener("focusout", (event) => {
      if (!isQlModelPickerOpen() || !dom.qlModelPickerWrap) return;
      const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
      if (next && !dom.qlModelPickerWrap.contains(next) && !dom.qlModelLabel?.contains(next)) {
        closeQlModelPicker(false);
      }
    });
    window.addEventListener("resize", () => {
      if (state.quickLaunchOpen && isQlModelPickerOpen()) sizeQlModelPickerPanel();
    });
    actions.isQlModelPickerOpen = isQlModelPickerOpen;
    actions.closeQlModelPicker = closeQlModelPicker;
    actions.isQlRemoteDirPickerOpen = isQlRemoteDirPickerOpen;
    actions.closeQlRemoteDirPicker = closeQlRemoteDirPicker;
    actions.renderQuickLaunch = renderQuickLaunch;
    actions.onQuickLaunchHostChanged = onQuickLaunchHostChanged;
    actions.resolveToolbarQuickLaunchSlot = resolveToolbarQuickLaunchSlot;
    actions.openQuickLaunch = openQuickLaunch;
    actions.closeQuickLaunch = closeQuickLaunch;
  }

  // terminal/jump-palette.ts
  function registerJumpPalette(ctx) {
    const { dom, state, actions } = ctx;
    const originalToastParent = dom.attentionToastEl?.parentNode ?? null;
    const originalToastNextSibling = dom.attentionToastEl?.nextSibling ?? null;
    function syncAttentionToastPlacement() {
      const toastEl = dom.attentionToastEl;
      if (!toastEl) return;
      const insertTarget = dom.workspaceBodyEl && dom.workspaceBodyEl.parentElement === dom.root ? dom.workspaceBodyEl : dom.stageEl.parentElement === dom.root ? dom.stageEl : null;
      const shouldDockNative = Boolean(
        state.isPageVisible && actions.isNativeRendererActive?.() && insertTarget
      );
      const wasDocked = toastEl.dataset.docked === "native-bar";
      if (shouldDockNative && insertTarget) {
        if (toastEl.parentNode !== dom.root || toastEl.nextSibling !== insertTarget) {
          dom.root.insertBefore(toastEl, insertTarget);
        }
        toastEl.dataset.docked = "native-bar";
        if (!toastEl.hidden && !wasDocked) {
          actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
      } else {
        if (originalToastParent && originalToastParent.isConnected && toastEl.parentNode !== originalToastParent) {
          const refNode = originalToastNextSibling && originalToastNextSibling.parentNode === originalToastParent ? originalToastNextSibling : null;
          originalToastParent.insertBefore(toastEl, refNode);
        }
        delete toastEl.dataset.docked;
        if (!toastEl.hidden && wasDocked) {
          actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
      }
    }
    function hideAttentionToast() {
      window.clearTimeout(state.attentionToastTimer);
      state.attentionToastTimer = 0;
      state.attentionToastSessionId = null;
      if (dom.attentionToastEl) {
        const wasVisibleDocked = !dom.attentionToastEl.hidden && dom.attentionToastEl.dataset.docked === "native-bar";
        dom.attentionToastEl.hidden = true;
        dom.attentionToastEl.replaceChildren();
        delete dom.attentionToastEl.dataset.tone;
        delete dom.attentionToastEl.dataset.sessionId;
        if (wasVisibleDocked) {
          actions.scheduleNativeLayoutSync?.({ immediate: true });
        }
      }
    }
    function dismissAttentionToastIfDisplayed() {
      const toastSid = state.attentionToastSessionId;
      if (!toastSid || !dom.attentionToastEl || dom.attentionToastEl.hidden) return;
      if (!state.isPageVisible || !actions.isWindowVisible()) return;
      if (!actions.isTabDisplayed(toastSid)) return;
      const tone = dom.attentionToastEl.dataset.tone;
      if (tone === "blocked" && state.activeSessionId !== toastSid) {
        return;
      }
      hideAttentionToast();
    }
    function acknowledgeSession(sessionId) {
      const tab = state.tabs.get(sessionId);
      if (!tab || tab.disposed) return;
      let mutated = false;
      if (tab.unread) {
        tab.unread = false;
        mutated = true;
      }
      const curState = effectiveAgentState(tab.session);
      if (curState === "done") {
        tab.session.agent_state = "idle";
        tab.session.unread_since = null;
        state.prevAgentStates.set(sessionId, "idle");
        mutated = true;
        if (state.attentionToastSessionId === sessionId) {
          hideAttentionToast();
        }
        if (state.api && !state.remoteMode) {
          const ackSeq = ++state.sessionListSeq;
          const hostId = tab.hostId;
          const remoteSid = tab.remoteSessionId;
          void state.api(
            apiPathForHost(hostId, `/api/terminal/sessions/${encodeURIComponent(remoteSid)}/ack`),
            {}
          ).then((res) => {
            if (res?.session && ackSeq === state.sessionListSeq) {
              const latest = state.tabs.get(sessionId);
              if (latest && !latest.disposed) {
                latest.session = {
                  ...latest.session,
                  ...res.session,
                  id: latest.id,
                  host_id: latest.hostId,
                  remote_session_id: latest.remoteSessionId
                };
              }
            }
          }).catch(() => {
          });
        }
      } else if (state.attentionToastSessionId === sessionId) {
        dismissAttentionToastIfDisplayed();
      }
      if (mutated) {
        actions.renderSlotHeaders();
        actions.renderTabBar();
        actions.renderInfoBar();
        actions.emitBadgeUpdate();
        if (state.jumpPaletteOpen) {
          renderJumpPaletteList(false);
        }
      }
    }
    function jumpToSession(sessionId) {
      if (!state.tabs.has(sessionId)) return;
      if (state.jumpPaletteOpen) {
        closeJumpPalette(false);
      }
      if (state.attentionToastSessionId === sessionId) {
        hideAttentionToast();
      }
      if (!state.isPageVisible) {
        state.callbacks.openTerminalPage?.();
      }
      actions.selectSession(sessionId, true);
      acknowledgeSession(sessionId);
      requestAnimationFrame(() => {
        actions.focusTerminalEntry(state.tabs.get(sessionId));
      });
    }
    function showAttentionToast(session, kind) {
      const resolvedTitle = actions.resolveSessionDisplayTitle(session.id);
      const toastPrimary = resolvedTitle.ordinal ? `${resolvedTitle.primary} ${resolvedTitle.ordinal}` : resolvedTitle.primary;
      const toastSecondary = resolvedTitle.secondary || pathBasename(session.cwd);
      if (!actions.isWindowVisible() && typeof Notification === "function" && Notification.permission === "granted") {
        try {
          const title = `${toastPrimary} ${agentStateLabel(kind)} (${pathBasename(session.cwd)})`;
          const body = (session.last_line || "").trim() || shortenHomePath(session.cwd);
          const nativeNotice = new Notification(title, {
            body,
            tag: `modelcat-term-${session.id}`
          });
          nativeNotice.onclick = () => {
            window.focus();
            void window.__TAURI__?.window?.getCurrentWindow?.()?.setFocus?.();
            hideAttentionToast();
            jumpToSession(session.id);
            nativeNotice.close();
          };
        } catch {
        }
      }
      if (!dom.attentionToastEl) return;
      const alreadyDisplayed = state.isPageVisible && actions.isTabDisplayed(session.id);
      if (alreadyDisplayed && (kind === "done" || state.activeSessionId === session.id)) {
        if (state.attentionToastSessionId === session.id) {
          hideAttentionToast();
        }
        return;
      }
      window.clearTimeout(state.attentionToastTimer);
      state.attentionToastSessionId = session.id;
      dom.attentionToastEl.dataset.tone = kind;
      dom.attentionToastEl.dataset.sessionId = session.id;
      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "term-toast-main";
      const topRow = document.createElement("span");
      topRow.className = "term-toast-top";
      const dot = document.createElement("span");
      dot.className = "term-toast-dot";
      dot.dataset.agentState = kind;
      dot.setAttribute("aria-hidden", "true");
      const hostId = normalizeHostId(session.host_id ?? state.tabs.get(session.id)?.hostId);
      const showHost = actions.shouldShowHostBadge(hostId);
      let hostBadge = null;
      if (showHost) {
        hostBadge = document.createElement("span");
        hostBadge.className = "term-host-badge term-toast-host-badge";
        hostBadge.dataset.hostKind = hostId === LOCAL_HOST_ID ? "local" : "ssh";
        hostBadge.textContent = actions.getCompactHostLabel(hostId);
        hostBadge.title = actions.getHostBadgeTitle(hostId);
      }
      const toolSpan = document.createElement("span");
      toolSpan.className = "term-toast-tool";
      toolSpan.textContent = toastPrimary;
      const dirSpan = document.createElement("span");
      dirSpan.className = "term-toast-dir";
      dirSpan.textContent = toastSecondary;
      const pillSpan = document.createElement("span");
      pillSpan.className = "term-state-pill";
      pillSpan.dataset.agentState = kind;
      pillSpan.textContent = agentStateLabel(kind);
      const ctaSpan = document.createElement("span");
      ctaSpan.className = "term-toast-cta";
      ctaSpan.textContent = "点击跳转 ›";
      if (hostBadge) {
        topRow.append(dot, hostBadge, toolSpan, dirSpan, pillSpan, ctaSpan);
      } else {
        topRow.append(dot, toolSpan, dirSpan, pillSpan, ctaSpan);
      }
      mainBtn.append(topRow);
      const snippet = (session.last_line || "").trim();
      if (snippet) {
        const lineEl = document.createElement("code");
        lineEl.className = "term-toast-line";
        lineEl.textContent = snippet;
        mainBtn.append(lineEl);
      }
      mainBtn.addEventListener("click", () => {
        const targetId = session.id;
        hideAttentionToast();
        jumpToSession(targetId);
      });
      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "quiet-button icon-button term-toast-close";
      dismissBtn.title = "关闭提示";
      dismissBtn.setAttribute("aria-label", "关闭提示");
      dismissBtn.textContent = "×";
      dismissBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        hideAttentionToast();
        if (kind === "done") {
          acknowledgeSession(session.id);
        }
      });
      dom.attentionToastEl.replaceChildren(mainBtn, dismissBtn);
      syncAttentionToastPlacement();
      dom.attentionToastEl.hidden = false;
      if (dom.attentionToastEl.dataset.docked === "native-bar") {
        actions.scheduleNativeLayoutSync?.({ immediate: true });
      }
      const durationMs = kind === "blocked" ? 12e3 : 8e3;
      state.attentionToastTimer = window.setTimeout(() => {
        if (state.attentionToastSessionId === session.id) {
          hideAttentionToast();
        }
      }, durationMs);
    }
    function setJumpActiveIndex(nextIndex, scroll = true) {
      if (!dom.jumpListEl) return;
      const items = [...dom.jumpListEl.querySelectorAll(".term-jp-item")];
      if (items.length === 0) {
        state.jumpActiveIndex = -1;
        dom.jumpInputEl?.removeAttribute("aria-activedescendant");
        return;
      }
      const wrapped = (nextIndex % items.length + items.length) % items.length;
      state.jumpActiveIndex = wrapped;
      for (let i = 0; i < items.length; i++) {
        const selected = i === wrapped;
        items[i].dataset.active = String(selected);
        items[i].setAttribute("aria-selected", String(selected));
      }
      const activeEl = items[wrapped];
      if (activeEl?.id) {
        dom.jumpInputEl?.setAttribute("aria-activedescendant", activeEl.id);
      }
      if (scroll) {
        activeEl?.scrollIntoView?.({ block: "nearest" });
      }
    }
    function activateJumpEntry(entry) {
      if (!entry) return;
      if (entry.kind === "session") {
        jumpToSession(entry.id);
        return;
      }
      closeJumpPalette(false);
      if (!state.isPageVisible) {
        state.callbacks.openTerminalPage?.();
      }
      if (entry.action === "new-shell") {
        void actions.createShellSession(void 0, { newWorkspace: true });
      } else if (entry.action === "quick-launch") {
        requestAnimationFrame(() => {
          actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.jumpBtn || dom.quickLaunchBtn);
        });
      }
    }
    function renderJumpPaletteList(resetActive = false) {
      if (!state.jumpPaletteOpen || !dom.jumpListEl) return;
      let blockedTotal = 0;
      let doneTotal = 0;
      let workingTotal = 0;
      const allSessions = [];
      for (const id of state.sessionsOrder) {
        const tab = state.tabs.get(id);
        if (!tab) continue;
        const st = effectiveAgentState(tab.session);
        if (st === "blocked") blockedTotal += 1;
        else if (st === "done") doneTotal += 1;
        else if (st === "working") workingTotal += 1;
        allSessions.push({ id, session: tab.session, state: st });
      }
      if (dom.jumpFiltersEl) {
        const countsByFilter = {
          all: allSessions.length,
          blocked: blockedTotal,
          done: doneTotal,
          working: workingTotal
        };
        for (const btn of dom.jumpFiltersEl.querySelectorAll("button[data-jp-filter]")) {
          const fid = btn.dataset.jpFilter || "all";
          btn.setAttribute("aria-pressed", String(fid === state.jumpFilter));
          const countSpan = btn.querySelector(".term-jp-filter-count");
          if (countSpan) {
            countSpan.textContent = String(countsByFilter[fid] ?? 0);
          }
        }
      }
      const rawQuery = (dom.jumpInputEl?.value || "").trim().toLowerCase();
      const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
      const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();
      const matchedSessions = allSessions.filter(({ id, session, state: st }) => {
        if (state.jumpFilter !== "all" && st !== state.jumpFilter) {
          return false;
        }
        if (tokens.length === 0) return true;
        const hostId = normalizeHostId(session.host_id ?? state.tabs.get(id)?.hostId);
        const proxy = formatProxyBadge(session, true, { isRemoteHost: hostId !== LOCAL_HOST_ID }).text;
        const resolved = actions.resolveSessionDisplayTitle(id, duplicateOrdinals);
        const haystack = [
          actions.getHostLabel(hostId),
          actions.getCompactHostLabel(hostId),
          actions.getHostById(hostId)?.sshTarget || "",
          hostId,
          actions.getSessionCustomName(id) || "",
          session.osc_title || "",
          resolved.primary,
          resolved.secondary,
          resolved.ordinal,
          toolBadgeText(session.tool_kind),
          session.tool_kind || "",
          session.title || "",
          session.cwd || "",
          shortenHomePath(session.cwd),
          session.last_line || "",
          agentStateLabel(st),
          st,
          proxy
        ].join(" ").toLowerCase();
        return tokens.every((tok) => haystack.includes(tok));
      });
      matchedSessions.sort((a, b) => {
        const rankDiff = agentStatePriority(a.state) - agentStatePriority(b.state);
        if (rankDiff !== 0) return rankDiff;
        const tsDiff = parseOutputTimestampMs(b.session) - parseOutputTimestampMs(a.session);
        if (tsDiff !== 0) return tsDiff;
        return state.sessionsOrder.indexOf(a.id) - state.sessionsOrder.indexOf(b.id);
      });
      const prevEntry = !resetActive ? state.jumpRenderedEntries[state.jumpActiveIndex] : void 0;
      const entries = matchedSessions.map((item) => ({
        kind: "session",
        id: item.id,
        session: item.session,
        state: item.state
      }));
      if (!state.remoteMode && state.jumpFilter === "all") {
        const quickActions = [
          {
            kind: "action",
            action: "new-shell",
            symbol: "+",
            label: "新建 Shell 终端",
            hint: "在当前工作目录打开新终端会话",
            keywords: "新建 shell 终端 terminal bash zsh new"
          },
          {
            kind: "action",
            action: "quick-launch",
            symbol: "▷",
            label: "启动 AI 工具…",
            hint: "快速在窗格中启动 Antigravity / Codex / Claude Code",
            keywords: "启动 ai 工具 launch agy antigravity codex claude"
          }
        ];
        for (const act of quickActions) {
          if (tokens.length === 0) {
            entries.push(act);
          } else {
            const hay = `${act.label} ${act.hint} ${act.keywords}`.toLowerCase();
            if (tokens.every((tok) => hay.includes(tok))) {
              entries.push(act);
            }
          }
        }
      }
      state.jumpRenderedEntries = entries;
      const frag = document.createDocumentFragment();
      if (entries.length === 0) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "term-jp-empty";
        emptyMsg.textContent = state.jumpFilter === "all" ? "未找到匹配的终端会话或快捷操作" : `当前没有「${agentStateLabel(state.jumpFilter)}」状态的终端会话`;
        frag.append(emptyMsg);
        dom.jumpListEl.replaceChildren(frag);
        setJumpActiveIndex(-1, false);
        actions.scheduleNativeLayoutSync?.();
        return;
      }
      let addedActionDivider = false;
      let preservedIndex = -1;
      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx];
        if (prevEntry && entry.kind === prevEntry.kind && (entry.kind === "session" ? prevEntry.kind === "session" && entry.id === prevEntry.id : prevEntry.kind === "action" && entry.action === prevEntry.action)) {
          preservedIndex = idx;
        }
        if (entry.kind === "action" && !addedActionDivider && matchedSessions.length > 0) {
          addedActionDivider = true;
          const sep = document.createElement("div");
          sep.className = "term-jp-divider";
          sep.setAttribute("role", "separator");
          frag.append(sep);
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.id = `term-jp-opt-${idx}`;
        btn.className = "term-jp-item";
        btn.setAttribute("role", "option");
        btn.setAttribute("aria-selected", "false");
        btn.dataset.jpIndex = String(idx);
        if (entry.kind === "session") {
          const s = entry.session;
          btn.dataset.jpSessionId = entry.id;
          btn.dataset.agentState = entry.state;
          const topRow = document.createElement("div");
          topRow.className = "term-jp-item-top";
          const dot = document.createElement("span");
          dot.className = "term-jp-dot";
          dot.dataset.agentState = entry.state;
          dot.setAttribute("aria-hidden", "true");
          const hostId = normalizeHostId(s.host_id ?? state.tabs.get(entry.id)?.hostId);
          const showHost = actions.shouldShowHostBadge(hostId);
          let hostBadge = null;
          if (showHost) {
            hostBadge = document.createElement("span");
            hostBadge.className = "term-host-badge term-jp-host-badge";
            hostBadge.dataset.hostKind = hostId === LOCAL_HOST_ID ? "local" : "ssh";
            hostBadge.textContent = actions.getCompactHostLabel(hostId);
            hostBadge.title = actions.getHostBadgeTitle(hostId);
          }
          const resolved = actions.resolveSessionDisplayTitle(entry.id, duplicateOrdinals);
          const toolEl = document.createElement("span");
          toolEl.className = "term-jp-tool";
          toolEl.textContent = resolved.ordinal ? `${resolved.primary} ${resolved.ordinal}` : resolved.primary;
          const dirEl = document.createElement("span");
          dirEl.className = "term-jp-dir";
          const shortCwd = shortenHomePath(s.cwd);
          dirEl.textContent = resolved.source === "default" ? shortCwd : `${resolved.secondary} ${shortCwd}`;
          const badgesWrap = document.createElement("span");
          badgesWrap.className = "term-jp-badges";
          const pillText = agentStatePillText(entry.state);
          if (pillText) {
            const statePill = document.createElement("span");
            statePill.className = "term-state-pill";
            statePill.dataset.agentState = entry.state;
            statePill.textContent = pillText;
            badgesWrap.append(statePill);
          }
          const egressInfo = formatProxyBadge(s, true, { isRemoteHost: hostId !== LOCAL_HOST_ID });
          const egressTag = document.createElement("span");
          egressTag.className = "term-jp-egress";
          egressTag.dataset.mode = egressInfo.mode;
          egressTag.textContent = egressInfo.text;
          badgesWrap.append(egressTag);
          if (hostBadge) {
            topRow.append(dot, hostBadge, toolEl, dirEl, badgesWrap);
          } else {
            topRow.append(dot, toolEl, dirEl, badgesWrap);
          }
          const lineRow = document.createElement("code");
          lineRow.className = "term-jp-line";
          const preview = (s.last_line || "").trim();
          if (preview) {
            lineRow.textContent = preview;
          } else {
            lineRow.dataset.placeholder = "true";
            lineRow.textContent = entry.state === "exited" ? "进程已退出" : "就绪，等待输入…";
          }
          btn.append(topRow, lineRow);
        } else {
          btn.dataset.jpAction = entry.action;
          btn.classList.add("term-jp-action-item");
          const topRow = document.createElement("div");
          topRow.className = "term-jp-item-top";
          const sym = document.createElement("span");
          sym.className = "term-jp-action-sym";
          sym.setAttribute("aria-hidden", "true");
          sym.textContent = entry.symbol;
          const labelEl = document.createElement("span");
          labelEl.className = "term-jp-action-label";
          labelEl.textContent = entry.label;
          const hintEl = document.createElement("span");
          hintEl.className = "term-jp-action-hint";
          hintEl.textContent = entry.hint;
          topRow.append(sym, labelEl, hintEl);
          btn.append(topRow);
        }
        btn.addEventListener("pointermove", () => {
          if (state.jumpActiveIndex !== idx) {
            setJumpActiveIndex(idx, false);
          }
        });
        btn.addEventListener("click", () => {
          activateJumpEntry(entry);
        });
        frag.append(btn);
      }
      dom.jumpListEl.replaceChildren(frag);
      const targetIndex = preservedIndex >= 0 ? preservedIndex : 0;
      setJumpActiveIndex(targetIndex, resetActive);
      actions.scheduleNativeLayoutSync?.();
    }
    function openJumpPalette(triggerEl = null) {
      if (state.remoteMode || !dom.jumpPaletteEl) return;
      actions.closeLayoutMenu(false);
      actions.closeNewShellMenu?.(false);
      actions.closeProxyPopover?.(false);
      if (state.quickLaunchOpen) {
        actions.closeQuickLaunch(false);
      }
      state.jumpTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      state.jumpPaletteOpen = true;
      state.jumpFilter = "all";
      state.jumpActiveIndex = 0;
      if (dom.jumpInputEl) {
        dom.jumpInputEl.value = "";
      }
      dom.jumpPaletteEl.hidden = false;
      dom.jumpBtn?.setAttribute("aria-expanded", "true");
      renderJumpPaletteList(true);
      actions.scheduleNativeLayoutSync({ immediate: true });
      dom.jumpInputEl?.focus({ preventScroll: true });
      void actions.syncSessionsFromServer(true);
      requestAnimationFrame(() => {
        if (state.jumpPaletteOpen && dom.jumpInputEl && document.activeElement !== dom.jumpInputEl) {
          dom.jumpInputEl.focus({ preventScroll: true });
        }
      });
    }
    function closeJumpPalette(restoreFocus = false) {
      if (!state.jumpPaletteOpen) return;
      state.jumpPaletteOpen = false;
      state.jumpRenderedEntries = [];
      state.jumpActiveIndex = 0;
      if (dom.jumpPaletteEl) dom.jumpPaletteEl.hidden = true;
      dom.jumpBtn?.setAttribute("aria-expanded", "false");
      dom.jumpInputEl?.removeAttribute("aria-activedescendant");
      actions.scheduleNativeLayoutSync({ immediate: true });
      const returnTo = state.jumpTriggerEl;
      state.jumpTriggerEl = null;
      if (restoreFocus) {
        if (returnTo && returnTo.isConnected && !returnTo.hidden && returnTo.offsetParent !== null) {
          actions.requestGuestFrameFocus();
          returnTo.focus({ preventScroll: true });
        } else if (state.isPageVisible && state.activeSessionId) {
          actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
        }
      }
    }
    function toggleJumpPalette(triggerEl = null) {
      if (state.jumpPaletteOpen) {
        closeJumpPalette(true);
      } else {
        openJumpPalette(triggerEl);
      }
    }
    dom.jumpBtn?.addEventListener("click", () => {
      toggleJumpPalette(dom.jumpBtn);
    });
    dom.jumpBackdropEl?.addEventListener("click", () => {
      closeJumpPalette(true);
    });
    dom.jumpInputEl?.addEventListener("input", () => {
      renderJumpPaletteList(true);
    });
    if (dom.jumpFiltersEl) {
      for (const btn of dom.jumpFiltersEl.querySelectorAll("button[data-jp-filter]")) {
        btn.addEventListener("click", () => {
          const nextFilter = btn.dataset.jpFilter || "all";
          if (nextFilter === "all" || nextFilter === "blocked" || nextFilter === "done" || nextFilter === "working") {
            state.jumpFilter = nextFilter;
            renderJumpPaletteList(true);
            dom.jumpInputEl?.focus({ preventScroll: true });
          }
        });
      }
    }
    dom.jumpPaletteEl?.addEventListener("keydown", (ev) => {
      if (!state.jumpPaletteOpen || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "ArrowDown" || ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === "n") {
        ev.preventDefault();
        ev.stopPropagation();
        setJumpActiveIndex(state.jumpActiveIndex + 1, true);
        return;
      }
      if (ev.key === "ArrowUp") {
        ev.preventDefault();
        ev.stopPropagation();
        setJumpActiveIndex(state.jumpActiveIndex - 1, true);
        return;
      }
      if (ev.key === "Enter") {
        if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute("data-jp-filter")) {
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        const picked = state.jumpRenderedEntries[state.jumpActiveIndex] ?? state.jumpRenderedEntries[0];
        activateJumpEntry(picked);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeJumpPalette(true);
      }
    });
    actions.syncAttentionToastPlacement = syncAttentionToastPlacement;
    actions.hideAttentionToast = hideAttentionToast;
    actions.dismissAttentionToastIfDisplayed = dismissAttentionToastIfDisplayed;
    actions.showAttentionToast = showAttentionToast;
    actions.acknowledgeSession = acknowledgeSession;
    actions.jumpToSession = jumpToSession;
    actions.setJumpActiveIndex = setJumpActiveIndex;
    actions.activateJumpEntry = activateJumpEntry;
    actions.renderJumpPaletteList = renderJumpPaletteList;
    actions.openJumpPalette = openJumpPalette;
    actions.closeJumpPalette = closeJumpPalette;
    actions.toggleJumpPalette = toggleJumpPalette;
  }

  // terminal/sessions.ts
  function registerSessions(ctx) {
    const { dom, state, actions } = ctx;
    function resetAllWorkspacesToEmpty() {
      state.workspaces = [];
      state.activeWorkspaceId = null;
      state.legacyHydratePending = false;
      state.layoutPreset = "1x1";
      state.colWeights = [1];
      state.rowWeights = [1];
      state.zoomedSlotIndex = null;
      state.collapsedSlots.clear();
      state.pendingTargetSlotIndex = null;
      state.slotSessionIds = [null];
      state.focusedSlotIndex = 0;
      state.activeSessionId = null;
    }
    function isWindowVisible() {
      return !document.hidden && document.documentElement.dataset.windowHidden !== "true";
    }
    function stopPolling() {
      if (state.pollTimer) {
        window.clearInterval(state.pollTimer);
        state.pollTimer = 0;
      }
      state.pollIntervalMs = 0;
    }
    function shouldPollBackgroundSessions() {
      return Boolean(state.api) && !state.remoteMode && state.sessionsOrder.length > 0 && !state.isPageVisible && isWindowVisible();
    }
    function shouldPollVisibleSessions() {
      return Boolean(state.api) && !state.remoteMode && state.isPageVisible && isWindowVisible();
    }
    function hasRunningOrWorkingSession() {
      let anyRunning = false;
      let anyWorking = false;
      for (const id of state.sessionsOrder) {
        const tab = state.tabs.get(id);
        if (!tab) continue;
        const st = effectiveAgentState(tab.session);
        if (st !== "exited") anyRunning = true;
        if (st === "working") anyWorking = true;
      }
      return { anyRunning, anyWorking };
    }
    function desiredPollIntervalMs() {
      const { anyRunning, anyWorking } = hasRunningOrWorkingSession();
      if (shouldPollVisibleSessions()) {
        return anyWorking ? 1500 : 3e3;
      }
      if (shouldPollBackgroundSessions()) {
        return anyRunning ? 2500 : 12e3;
      }
      if (Boolean(state.api) && !state.remoteMode && anyRunning && !isWindowVisible() && typeof Notification === "function" && Notification.permission === "granted") {
        return 5e3;
      }
      return 0;
    }
    function syncPolling() {
      const nextInterval = desiredPollIntervalMs();
      if (!nextInterval) {
        stopPolling();
        return;
      }
      if (state.pollTimer && state.pollIntervalMs === nextInterval) {
        return;
      }
      stopPolling();
      state.pollIntervalMs = nextInterval;
      state.pollTimer = window.setInterval(() => {
        if (!desiredPollIntervalMs()) {
          stopPolling();
          return;
        }
        void syncSessionsFromServer(true);
      }, nextInterval);
    }
    function handleVisibilityChange() {
      if (document.hidden || !isWindowVisible()) {
        actions.finishStuckTerminalSelection();
      } else {
        actions.dismissAttentionToastIfDisplayed();
      }
      syncPolling();
      actions.syncTabStreams();
      actions.scheduleNativeLayoutSync({ immediate: true });
      actions.syncWebFpsHud?.();
    }
    function normalizeSessionForHost2(raw, hostId) {
      const normalizedHost = normalizeHostId(hostId);
      const remoteId = raw.remote_session_id || parseTabKey(raw.id).sessionId;
      const tabKey = makeTabKey(normalizedHost, remoteId);
      return {
        ...raw,
        id: tabKey,
        host_id: normalizedHost,
        remote_session_id: remoteId
      };
    }
    async function syncSessionsFromServer(fromPoll = false) {
      if (!state.api || state.remoteMode || state.restoringSnapshot) return;
      const seq = ++state.sessionListSeq;
      try {
        const pollTargets = [LOCAL_HOST_ID];
        const droppedHostIds = /* @__PURE__ */ new Set();
        for (const h of state.hosts) {
          if (h.kind === "ssh") {
            if (h.connected) {
              pollTargets.push(h.id);
            } else if (h.disconnectReason === "dropped") {
              droppedHostIds.add(h.id);
            }
          }
        }
        const results = await Promise.allSettled(
          pollTargets.map(async (hostId) => {
            const data = await state.api(
              apiPathForHost(hostId, "/api/terminal/sessions")
            );
            const rawList = Array.isArray(data?.sessions) ? data.sessions : [];
            return {
              hostId,
              sessions: rawList.filter((s) => Boolean(s?.id)).map((s) => normalizeSessionForHost2(s, hostId))
            };
          })
        );
        if (seq !== state.sessionListSeq) return;
        const succeededHostIds = /* @__PURE__ */ new Set();
        const list = [];
        for (let idx = 0; idx < results.length; idx++) {
          const res = results[idx];
          const hostId = pollTargets[idx];
          if (res.status === "fulfilled") {
            succeededHostIds.add(hostId);
            list.push(...res.value.sessions);
          } else {
            for (const existingId of state.sessionsOrder) {
              const existingTab = state.tabs.get(existingId);
              if (existingTab && existingTab.hostId === hostId) {
                list.push(existingTab.session);
              }
            }
          }
        }
        if (succeededHostIds.size === 0) return;
        for (const existingId of state.sessionsOrder) {
          const existingTab = state.tabs.get(existingId);
          if (existingTab && droppedHostIds.has(existingTab.hostId)) {
            existingTab.hostDisconnected = true;
            actions.syncTabHostDisconnectNotice(existingTab);
            list.push(existingTab.session);
          }
        }
        const prevOrder = state.sessionsOrder;
        let structuralChanged = list.length !== prevOrder.length;
        let metadataChanged = false;
        if (!structuralChanged) {
          for (let i = 0; i < list.length; i++) {
            const s = list[i];
            const prevId = prevOrder[i];
            const existing = prevId ? state.tabs.get(prevId) : void 0;
            if (!s?.id || s.id !== prevId || !existing || existing.session.status !== s.status) {
              structuralChanged = true;
              break;
            }
            if (sessionPollSignature(existing.session) !== sessionPollSignature(s)) {
              metadataChanged = true;
            }
          }
        }
        if (fromPoll && !structuralChanged && !metadataChanged) {
          state.hasSyncedFromServer = true;
          if (state.isPageVisible && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
            actions.maybeAutoRestoreWorkspaceSnapshot?.();
          }
          return;
        }
        const seen = /* @__PURE__ */ new Set();
        const nextOrder = [];
        let toastCandidate = null;
        for (const s of list) {
          if (!s?.id) continue;
          seen.add(s.id);
          nextOrder.push(s.id);
          const prevState = state.prevAgentStates.get(s.id);
          actions.ensureTab(s, { deferConnect: true });
          const nextState = effectiveAgentState(s);
          state.prevAgentStates.set(s.id, nextState);
          if (state.hasSeededInitialAgentStates && prevState !== nextState) {
            const isDisplayedOnPage = state.isPageVisible && actions.isTabDisplayed(s.id);
            const isFocusedByUser = isDisplayedOnPage && isWindowVisible() && state.activeSessionId === s.id;
            if (nextState === "blocked" && !isFocusedByUser) {
              const inApp = !isDisplayedOnPage || state.activeSessionId !== s.id;
              if (!toastCandidate || toastCandidate.kind !== "blocked" || inApp && !toastCandidate.inApp) {
                toastCandidate = { session: s, kind: "blocked", inApp };
              }
            } else if (nextState === "done" && prevState !== void 0 && (s.tool_kind === "agy" || s.tool_kind === "codex" || s.tool_kind === "claude") && (!isDisplayedOnPage || !isWindowVisible()) && toastCandidate?.kind !== "blocked") {
              const inApp = !isDisplayedOnPage;
              if (!toastCandidate || inApp && !toastCandidate.inApp) {
                toastCandidate = { session: s, kind: "done", inApp };
              }
            }
          }
          if (state.attentionToastSessionId === s.id && nextState !== "blocked" && nextState !== "done") {
            actions.hideAttentionToast();
          }
        }
        state.hasSeededInitialAgentStates = true;
        if (fromPoll && !structuralChanged && state.workspaces.length > 0) {
          state.hasSyncedFromServer = true;
          actions.renderTabBar();
          actions.renderSlotHeaders();
          actions.renderInfoBar();
          actions.emitBadgeUpdate();
          if (state.jumpPaletteOpen) {
            actions.renderJumpPaletteList(false);
          }
          if (toastCandidate) {
            actions.showAttentionToast(toastCandidate.session, toastCandidate.kind);
          }
          if (state.isPageVisible && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
            actions.maybeAutoRestoreWorkspaceSnapshot?.();
          }
          return;
        }
        for (const id of [...state.tabs.keys()]) {
          if (!seen.has(id)) {
            actions.disposeTab(id);
          }
        }
        state.sessionsOrder = nextOrder;
        if (state.sessionsOrder.length === 0) {
          state.hasSyncedFromServer = true;
          resetAllWorkspacesToEmpty();
          actions.persistLayout();
          actions.renderLayoutMenuState();
          actions.commitLayoutAndRefresh(false, false);
          actions.maybeAutoRestoreWorkspaceSnapshot?.();
          return;
        }
        if (state.hasSyncedFromServer && state.activeWorkspaceId) {
          actions.syncActiveWorkspaceFromState();
        }
        if (state.legacyHydratePending && state.workspaces.length === 1 && state.workspaces[0].slotSessionIds.every((sid) => !sid)) {
          const ws0 = state.workspaces[0];
          for (let i = 0; i < ws0.slotSessionIds.length && i < state.sessionsOrder.length; i++) {
            ws0.slotSessionIds[i] = state.sessionsOrder[i];
          }
          ws0.focusedSlotIndex = 0;
          state.legacyHydratePending = false;
        }
        const prevActiveWsIdx = state.activeWorkspaceId ? state.workspaces.findIndex((w) => w.id === state.activeWorkspaceId) : -1;
        const assignedAcrossWorkspaces = /* @__PURE__ */ new Set();
        for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
          const ws = state.workspaces[wIdx];
          let removedAny = false;
          for (let i = 0; i < ws.slotSessionIds.length; i++) {
            const sid = ws.slotSessionIds[i];
            if (sid && (!state.tabs.has(sid) || assignedAcrossWorkspaces.has(sid))) {
              ws.slotSessionIds[i] = null;
              removedAny = true;
            } else if (sid) {
              assignedAcrossWorkspaces.add(sid);
            }
          }
          if (removedAny) {
            actions.compactWorkspaceLayout(ws);
          }
          if (actions.workspaceSessionIds(ws).length === 0) {
            state.workspaces.splice(wIdx, 1);
          }
        }
        for (const sid of state.sessionsOrder) {
          if (!assignedAcrossWorkspaces.has(sid) && state.tabs.has(sid)) {
            const ws = actions.createWorkspaceTab(sid);
            state.workspaces.push(ws);
            assignedAcrossWorkspaces.add(sid);
          }
        }
        let activeWs = state.activeWorkspaceId ? state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? null : null;
        if (!activeWs && state.workspaces.length > 0) {
          const fallbackIdx = prevActiveWsIdx >= 0 ? Math.min(prevActiveWsIdx, state.workspaces.length - 1) : 0;
          activeWs = state.workspaces[Math.max(0, fallbackIdx)] || state.workspaces[0];
        }
        if (activeWs) {
          actions.loadWorkspaceIntoState(activeWs);
        } else {
          resetAllWorkspacesToEmpty();
        }
        state.hasSyncedFromServer = true;
        actions.syncActiveFromFocusedSlot();
        actions.persistLayout();
        actions.renderLayoutMenuState();
        actions.commitLayoutAndRefresh(false, false);
        if (state.jumpPaletteOpen) {
          actions.renderJumpPaletteList(false);
        }
        if (toastCandidate) {
          actions.showAttentionToast(toastCandidate.session, toastCandidate.kind);
        }
        actions.maybeAutoRestoreWorkspaceSnapshot?.();
      } catch {
      }
    }
    function setCreatingShellUi(busy) {
      state.creatingShell = busy;
      const disabled = state.remoteMode || busy || state.restoringSnapshot;
      if (dom.newShellBtn) dom.newShellBtn.disabled = disabled;
      if (dom.quickLaunchBtn) dom.quickLaunchBtn.disabled = state.remoteMode || state.restoringSnapshot;
      if (dom.emptyNewShellBtn) dom.emptyNewShellBtn.disabled = disabled;
      for (const node of state.slotNodes) {
        node.emptyNewBtn.disabled = disabled;
        node.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
      }
    }
    async function createShellSession(targetSlotIndex, opts = {}) {
      if (!state.api || state.creatingShell || state.remoteMode || state.restoringSnapshot) return;
      const explicitSlot = opts.newWorkspace ? void 0 : targetSlotIndex;
      if (opts.newWorkspace) {
        state.pendingTargetSlotIndex = null;
      }
      const targetHostId = normalizeHostId(opts.hostId ?? actions.getSelectedTargetHostId());
      const targetHostLabel = actions.getHostLabel(targetHostId);
      setCreatingShellUi(true);
      actions.setBanner(
        targetHostId === LOCAL_HOST_ID ? "正在打开终端…" : `正在连接 ${targetHostLabel}…`
      );
      try {
        if (targetHostId !== LOCAL_HOST_ID) {
          const conn = await actions.ensureHostConnected(targetHostId);
          if (!conn.ok) {
            throw new Error(conn.error || `无法连接 SSH 主机 ${targetHostLabel}`);
          }
          actions.setBanner(`正在 ${targetHostLabel} 上打开终端…`);
        }
        const focusedTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        const sameHostFocused = focusedTab?.hostId === targetHostId ? focusedTab : null;
        const sameHostFallback = sameHostFocused || (state.slotSessionIds.map((id) => id ? state.tabs.get(id) : null).find((t) => t && t.hostId === targetHostId) ?? null);
        const preferredCwd = sameHostFallback?.session?.cwd || null;
        const initialSize = actions.estimateSize(explicitSlot);
        let useProxy = false;
        if (state.terminalDefaultProxy) {
          try {
            const proxyStatus = await state.api(
              apiPathForHost(targetHostId, "/api/terminal/proxy-status")
            );
            if (targetHostId === LOCAL_HOST_ID) {
              state.cachedProxyStatus = proxyStatus || null;
            }
            useProxy = isProxyStatusRunning(proxyStatus);
          } catch {
            useProxy = false;
          }
        }
        state.sessionListSeq++;
        const createEndpoint = apiPathForHost(targetHostId, "/api/terminal/sessions");
        let rawSession;
        try {
          rawSession = await state.api(createEndpoint, {
            tool: "shell",
            cwd: preferredCwd,
            proxy_enabled: useProxy,
            cols: initialSize.cols,
            rows: initialSize.rows
          });
        } catch (err) {
          if (useProxy && isProxyUnavailableError(err)) {
            rawSession = await state.api(createEndpoint, {
              tool: "shell",
              cwd: preferredCwd,
              proxy_enabled: false,
              cols: initialSize.cols,
              rows: initialSize.rows
            });
            const directLabel = targetHostId === LOCAL_HOST_ID ? "本机直连" : "远端直连";
            state.notify(`固定出口暂不可用，已使用${directLabel}打开终端`);
          } else {
            throw err;
          }
        }
        const session = normalizeSessionForHost2(rawSession, targetHostId);
        if (dom.statusBannerEl?.textContent?.includes("正在")) {
          actions.setBanner("");
        }
        attachSessionIntoSlot(session, explicitSlot, { ...opts, hostId: targetHostId });
      } catch (err) {
        const errInfo = asApiError(err);
        const msg = errorMessage(err);
        actions.setBanner(msg, "error", { code: errInfo.code, egress_reason: errInfo.egress_reason });
        state.notify(msg);
      } finally {
        setCreatingShellUi(false);
        if (dom.statusBannerEl?.textContent?.includes("正在")) {
          actions.setBanner("");
        }
      }
    }
    function attachSessionIntoSlot(session, explicitSlotIndex, opts = {}) {
      if (!session?.id) return;
      state.sessionListSeq++;
      state.legacyHydratePending = false;
      const rawTerm = session;
      const hostId = normalizeHostId(opts.hostId ?? rawTerm.host_id ?? parseTabKey(rawTerm.id).hostId);
      const termSession = normalizeSessionForHost2(rawTerm, hostId);
      if (!state.sessionsOrder.includes(termSession.id)) {
        state.sessionsOrder.push(termSession.id);
      }
      const tab = actions.ensureTab(termSession, { deferConnect: true });
      state.prevAgentStates.set(termSession.id, effectiveAgentState(termSession));
      tab.unread = false;
      tab.disconnected = false;
      tab.reconnectAttempts = 0;
      if (!state.remoteMode && dom.statusBannerEl?.dataset.tone === "error") {
        actions.setBanner("");
      }
      const count = actions.slotCount();
      let targetSlot = null;
      if (!opts.newWorkspace) {
        if (typeof explicitSlotIndex === "number" && actions.isMultiPane() && explicitSlotIndex >= 0 && explicitSlotIndex < count) {
          state.pendingTargetSlotIndex = null;
          const existingInSlot = state.slotSessionIds[explicitSlotIndex];
          if (!existingInSlot || !state.tabs.has(existingInSlot) || existingInSlot === termSession.id) {
            targetSlot = explicitSlotIndex;
          }
        } else if (explicitSlotIndex === void 0 && state.pendingTargetSlotIndex !== null) {
          const pendingSlot = state.pendingTargetSlotIndex;
          state.pendingTargetSlotIndex = null;
          if (actions.isMultiPane() && pendingSlot >= 0 && pendingSlot < count) {
            const existingInSlot = state.slotSessionIds[pendingSlot];
            if (!existingInSlot || !state.tabs.has(existingInSlot) || existingInSlot === termSession.id) {
              targetSlot = pendingSlot;
            }
          }
        }
      } else {
        state.pendingTargetSlotIndex = null;
      }
      if (targetSlot !== null) {
        if (state.activeWorkspaceId) {
          actions.syncActiveWorkspaceFromState();
        }
        const existingSlot = state.slotSessionIds.indexOf(termSession.id);
        if (existingSlot >= 0) {
          state.collapsedSlots.delete(existingSlot);
          state.focusedSlotIndex = existingSlot;
          if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = existingSlot;
        } else {
          state.collapsedSlots.delete(targetSlot);
          state.slotSessionIds[targetSlot] = termSession.id;
          state.focusedSlotIndex = targetSlot;
          if (state.zoomedSlotIndex !== null) state.zoomedSlotIndex = targetSlot;
        }
        actions.syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.commitLayoutAndRefresh(true, true);
        return;
      }
      const existingOwner = actions.findWorkspaceBySessionId(termSession.id);
      if (existingOwner) {
        actions.selectSession(termSession.id, true);
        actions.reconcileStageLayout();
        actions.syncTabStreams();
        return;
      }
      const activeIsSingleEmpty = state.workspaces.length > 0 && state.layoutPreset === "1x1" && state.slotSessionIds.length === 1 && !state.slotSessionIds[0];
      if (activeIsSingleEmpty) {
        state.slotSessionIds = [termSession.id];
        state.focusedSlotIndex = 0;
        actions.syncActiveFromFocusedSlot();
        actions.syncActiveWorkspaceFromState();
        actions.persistLayout();
        actions.commitLayoutAndRefresh(true, true);
        return;
      }
      if (state.activeWorkspaceId && state.workspaces.some((w) => w.id === state.activeWorkspaceId)) {
        actions.syncActiveWorkspaceFromState();
      }
      const nextWs = actions.createWorkspaceTab(termSession.id);
      state.workspaces.push(nextWs);
      actions.activateWorkspace(nextWs.id, { focus: true, forceResize: true });
    }
    function attachSession(session, targetSlotIndex, opts) {
      attachSessionIntoSlot(session, typeof targetSlotIndex === "number" ? targetSlotIndex : void 0, opts);
    }
    function closeTopOpenGuestDialog() {
      const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
      const top = openDialogs.at(-1);
      if (!top) return false;
      const cancelEv = new Event("cancel", { cancelable: true });
      if (top.dispatchEvent(cancelEv) && top.open) {
        top.close();
      }
      state.lastCloseShortcutAt = performance.now();
      return true;
    }
    function closeTransientOverlay() {
      const now = performance.now();
      if (state.inlineRenameActive) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        actions.cancelInlineRename(true);
        return true;
      }
      if (state.previewController?.isFullscreenOpen?.()) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        state.previewController.closeFullscreen?.(true);
        return true;
      }
      if (state.previewController?.isLightboxOpen()) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        state.previewController.closeLightbox(true);
        return true;
      }
      if (state.proxyPopoverOpen) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        actions.closeProxyPopover(true);
        return true;
      }
      if (state.newShellMenuOpen) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        actions.closeNewShellMenu(true);
        return true;
      }
      if (state.jumpPaletteOpen) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        actions.closeJumpPalette(true);
        return true;
      }
      if (state.quickLaunchOpen) {
        if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) return true;
        state.lastCloseShortcutAt = now;
        if (actions.isQlModelPickerOpen()) {
          actions.closeQlModelPicker(true);
        } else if (actions.isQlRemoteDirPickerOpen()) {
          actions.closeQlRemoteDirPicker(true);
        } else {
          actions.closeQuickLaunch(true);
        }
        return true;
      }
      return false;
    }
    function closeFocusedSession() {
      if (closeTransientOverlay()) {
        return true;
      }
      if (!state.isPageVisible) return false;
      const now = performance.now();
      if (now - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS) {
        return true;
      }
      if (state.sessionsOrder.length === 0 && state.workspaces.length === 0) {
        return false;
      }
      const targetId = actions.isMultiPane() ? state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? null : state.activeSessionId && state.tabs.has(state.activeSessionId) ? state.activeSessionId : state.slotSessionIds[0] ?? null;
      state.lastCloseShortcutAt = now;
      if (targetId && state.tabs.has(targetId)) {
        void closeSession(targetId);
        return true;
      }
      if (actions.isMultiPane()) {
        const targetSlot = state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex;
        actions.collapseEmptySlot(targetSlot);
        return true;
      }
      if (state.activeWorkspaceId) {
        void closeWorkspace(state.activeWorkspaceId);
        return true;
      }
      return false;
    }
    async function closeSession(id) {
      if (!state.api || !id || state.closingSessionIds.has(id)) return;
      const closingTab = state.tabs.get(id);
      const parsed = parseTabKey(id);
      const targetHostId = closingTab?.hostId ?? parsed.hostId;
      const remoteId = closingTab?.remoteSessionId ?? parsed.sessionId;
      if (state.proxyPopoverSessionId === id) {
        actions.closeProxyPopover(false);
      }
      state.closingSessionIds.add(id);
      state.sessionListSeq++;
      try {
        await state.api.delete(
          apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteId)}`)
        );
      } catch (err) {
        const errInfo = asApiError(err);
        if (!closingTab?.hostDisconnected && errInfo.status !== 404 && errInfo.status !== 502 && errInfo.status !== 503) {
          const msg = "关闭会话失败：" + errorMessage(err);
          actions.setBanner(msg, "error");
          state.notify(msg);
          state.closingSessionIds.delete(id);
          return;
        }
      }
      state.closingSessionIds.delete(id);
      state.sessionListSeq++;
      if (state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
      }
      const prevFocusedSession = state.slotSessionIds[state.focusedSlotIndex] ?? state.activeSessionId;
      const ownerWs = actions.findWorkspaceBySessionId(id);
      const ownerWsIdx = ownerWs ? state.workspaces.indexOf(ownerWs) : -1;
      actions.disposeTab(id);
      actions.pruneSessionCustomName(id);
      state.sessionsOrder = state.sessionsOrder.filter((sid) => sid !== id);
      for (let wIdx = state.workspaces.length - 1; wIdx >= 0; wIdx--) {
        const ws = state.workspaces[wIdx];
        if (ws === ownerWs) continue;
        let removed = false;
        for (let i = 0; i < ws.slotSessionIds.length; i++) {
          if (ws.slotSessionIds[i] === id) {
            ws.slotSessionIds[i] = null;
            removed = true;
          }
        }
        if (removed) {
          actions.compactWorkspaceLayout(ws);
          if (actions.workspaceSessionIds(ws).length === 0) {
            state.workspaces.splice(wIdx, 1);
          }
        }
      }
      if (!ownerWs) {
        if (state.sessionsOrder.length === 0) {
          actions.clearWorkspaceSnapshot?.();
          resetAllWorkspacesToEmpty();
          actions.persistLayout();
          actions.renderLayoutMenuState();
          actions.commitLayoutAndRefresh(false, false);
        } else {
          actions.persistLayout();
          actions.renderTabBar();
          actions.renderSlotHeaders();
          actions.emitBadgeUpdate();
        }
        return;
      }
      if (ownerWs.id !== state.activeWorkspaceId) {
        for (let i = 0; i < ownerWs.slotSessionIds.length; i++) {
          if (ownerWs.slotSessionIds[i] === id) ownerWs.slotSessionIds[i] = null;
        }
        actions.compactWorkspaceLayout(ownerWs);
        if (actions.workspaceSessionIds(ownerWs).length === 0) {
          const idx = state.workspaces.indexOf(ownerWs);
          if (idx >= 0) state.workspaces.splice(idx, 1);
        }
        actions.persistLayout();
        actions.renderTabBar();
        actions.renderSlotHeaders();
        actions.renderEmptyState();
        actions.emitBadgeUpdate();
        if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
        return;
      }
      if (!actions.isMultiPane()) {
        const curWsIdx = state.workspaces.indexOf(ownerWs);
        if (curWsIdx >= 0) state.workspaces.splice(curWsIdx, 1);
        if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
          if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
          resetAllWorkspacesToEmpty();
          actions.persistLayout();
          actions.renderLayoutMenuState();
          actions.commitLayoutAndRefresh(false, false);
          return;
        }
        const nextWs = state.workspaces[Math.max(0, (curWsIdx >= 0 ? curWsIdx : ownerWsIdx) - 1)] || state.workspaces[0];
        state.activeWorkspaceId = null;
        actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
        return;
      }
      const closedSlotIdx = state.slotSessionIds.indexOf(id);
      if (closedSlotIdx >= 0) {
        state.slotSessionIds[closedSlotIdx] = null;
        if (state.zoomedSlotIndex === closedSlotIdx) {
          state.zoomedSlotIndex = null;
        }
      }
      const remainingInActiveWs = state.slotSessionIds.filter((sid) => Boolean(sid && state.tabs.has(sid)));
      if (remainingInActiveWs.length === 0) {
        const curWsIdx = state.workspaces.indexOf(ownerWs);
        if (curWsIdx >= 0) state.workspaces.splice(curWsIdx, 1);
        if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
          if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
          resetAllWorkspacesToEmpty();
          actions.persistLayout();
          actions.renderLayoutMenuState();
          actions.commitLayoutAndRefresh(false, false);
          return;
        }
        const nextWs = state.workspaces[Math.max(0, (curWsIdx >= 0 ? curWsIdx : ownerWsIdx) - 1)] || state.workspaces[0];
        state.activeWorkspaceId = null;
        actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
        return;
      }
      if (closedSlotIdx >= 0) {
        const preferredFocus = prevFocusedSession && prevFocusedSession !== id && state.tabs.has(prevFocusedSession) ? prevFocusedSession : null;
        if (actions.collapseSplitLayoutToFit({
          preferredFocusSessionId: preferredFocus,
          fallbackSlotIdx: Math.max(0, closedSlotIdx - 1),
          focusTerm: state.isPageVisible
        })) {
          return;
        }
        if (state.focusedSlotIndex === closedSlotIdx && !state.slotSessionIds[state.focusedSlotIndex]) {
          const nearestOpenOccupied = state.slotSessionIds.findIndex(
            (sid, idx) => !state.collapsedSlots.has(idx) && Boolean(sid && state.tabs.has(sid))
          );
          if (nearestOpenOccupied >= 0) {
            state.focusedSlotIndex = nearestOpenOccupied;
          } else {
            const nearestOccupied = state.slotSessionIds.findIndex((sid) => Boolean(sid && state.tabs.has(sid)));
            if (nearestOccupied >= 0) {
              state.collapsedSlots.delete(nearestOccupied);
              state.focusedSlotIndex = nearestOccupied;
            }
          }
        }
      }
      actions.syncActiveFromFocusedSlot();
      actions.syncActiveWorkspaceFromState();
      actions.persistLayout();
      actions.commitLayoutAndRefresh(state.isPageVisible, true);
    }
    async function closeWorkspace(workspaceId) {
      if (!workspaceId || state.closingWorkspaceIds.has(workspaceId)) return;
      if (state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
      }
      const ws = state.workspaces.find((w) => w.id === workspaceId);
      if (!ws) return;
      const wsSids = actions.workspaceSessionIds(ws).filter((sid) => state.tabs.has(sid));
      if (wsSids.some((sid) => state.closingSessionIds.has(sid))) return;
      const targetSids = wsSids;
      if (targetSids.length > 0 && !state.api) return;
      state.closingWorkspaceIds.add(workspaceId);
      try {
        for (const sid of targetSids) {
          if (state.proxyPopoverSessionId === sid) {
            actions.closeProxyPopover(false);
          }
          state.closingSessionIds.add(sid);
        }
        state.sessionListSeq++;
        const deletedIds = /* @__PURE__ */ new Set();
        let firstError = null;
        if (state.api && targetSids.length > 0) {
          await Promise.all(
            targetSids.map(async (sid) => {
              const closingTab = state.tabs.get(sid);
              const parsed = parseTabKey(sid);
              const targetHostId = closingTab?.hostId ?? parsed.hostId;
              const remoteId = closingTab?.remoteSessionId ?? parsed.sessionId;
              try {
                await state.api.delete(
                  apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(remoteId)}`)
                );
                deletedIds.add(sid);
              } catch (err) {
                const errInfo = asApiError(err);
                if (closingTab?.hostDisconnected || errInfo.status === 404 || errInfo.status === 502 || errInfo.status === 503) {
                  deletedIds.add(sid);
                } else if (!firstError) {
                  firstError = err;
                }
              } finally {
                state.closingSessionIds.delete(sid);
              }
            })
          );
        }
        state.sessionListSeq++;
        for (const sid of deletedIds) {
          actions.disposeTab(sid);
          actions.pruneSessionCustomName(sid);
        }
        if (deletedIds.size > 0) {
          state.sessionsOrder = state.sessionsOrder.filter((sid) => !deletedIds.has(sid));
        }
        const wsIdx = state.workspaces.findIndex((w) => w.id === workspaceId);
        const latestWs = wsIdx >= 0 ? state.workspaces[wsIdx] : null;
        if (firstError) {
          const msg = "关闭工作区部分会话失败：" + errorMessage(firstError);
          actions.setBanner(msg, "error");
          state.notify(msg);
          if (latestWs) {
            for (let i = 0; i < latestWs.slotSessionIds.length; i++) {
              const sid = latestWs.slotSessionIds[i];
              if (sid && deletedIds.has(sid)) latestWs.slotSessionIds[i] = null;
            }
            actions.compactWorkspaceLayout(latestWs);
            if (actions.workspaceSessionIds(latestWs).filter((sid) => state.tabs.has(sid)).length === 0) {
              state.workspaces.splice(wsIdx, 1);
            }
          }
          if (workspaceId === state.activeWorkspaceId) {
            const stillActive = state.workspaces.find((w) => w.id === workspaceId);
            if (stillActive) {
              actions.loadWorkspaceIntoState(stillActive);
              actions.syncActiveFromFocusedSlot();
              actions.persistLayout();
              actions.commitLayoutAndRefresh(state.isPageVisible, true);
            } else if (state.workspaces.length > 0) {
              const nextWs = state.workspaces[Math.max(0, wsIdx - 1)] || state.workspaces[0];
              state.activeWorkspaceId = null;
              actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
            } else {
              if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
              resetAllWorkspacesToEmpty();
              actions.persistLayout();
              actions.renderLayoutMenuState();
              actions.commitLayoutAndRefresh(false, false);
            }
          } else {
            actions.persistLayout();
            actions.renderTabBar();
            actions.renderSlotHeaders();
            actions.renderEmptyState();
            actions.emitBadgeUpdate();
            if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
          }
          return;
        }
        if (latestWs) {
          for (let i = 0; i < latestWs.slotSessionIds.length; i++) {
            const sid = latestWs.slotSessionIds[i];
            if (sid && deletedIds.has(sid)) latestWs.slotSessionIds[i] = null;
          }
          const remainingLive = actions.workspaceSessionIds(latestWs).filter((sid) => state.tabs.has(sid));
          if (remainingLive.length === 0) {
            if (wsIdx >= 0) {
              state.workspaces.splice(wsIdx, 1);
            }
          } else {
            actions.compactWorkspaceLayout(latestWs);
            if (workspaceId === state.activeWorkspaceId) {
              actions.loadWorkspaceIntoState(latestWs);
              actions.syncActiveFromFocusedSlot();
              actions.persistLayout();
              actions.commitLayoutAndRefresh(state.isPageVisible, true);
            } else {
              actions.persistLayout();
              actions.renderTabBar();
              actions.renderSlotHeaders();
              actions.renderEmptyState();
              actions.emitBadgeUpdate();
              if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
            }
            return;
          }
        }
        if (workspaceId === state.activeWorkspaceId) {
          state.activeWorkspaceId = null;
          if (state.workspaces.length === 0 || state.sessionsOrder.length === 0) {
            if (state.sessionsOrder.length === 0) actions.clearWorkspaceSnapshot?.();
            resetAllWorkspacesToEmpty();
            actions.persistLayout();
            actions.renderLayoutMenuState();
            actions.commitLayoutAndRefresh(false, false);
            return;
          }
          const nextWs = state.workspaces[Math.max(0, wsIdx - 1)] || state.workspaces[0];
          actions.activateWorkspace(nextWs.id, { focus: state.isPageVisible });
        } else {
          if (state.sessionsOrder.length === 0 && state.workspaces.length === 0) {
            actions.clearWorkspaceSnapshot?.();
            resetAllWorkspacesToEmpty();
            actions.persistLayout();
            actions.renderLayoutMenuState();
            actions.commitLayoutAndRefresh(false, false);
            return;
          }
          actions.persistLayout();
          actions.renderTabBar();
          actions.renderSlotHeaders();
          actions.renderEmptyState();
          actions.emitBadgeUpdate();
          if (state.jumpPaletteOpen) actions.renderJumpPaletteList(false);
        }
      } finally {
        state.closingWorkspaceIds.delete(workspaceId);
      }
    }
    async function restartSession(sessionId, triggerBtn, opts) {
      if (!state.api || !sessionId) return;
      const tab = state.tabs.get(sessionId);
      if (!tab) return;
      if (state.proxyPopoverSessionId === sessionId) {
        actions.closeProxyPopover(false);
      }
      state.sessionListSeq++;
      if (state.activeWorkspaceId) {
        actions.syncActiveWorkspaceFromState();
      }
      const s = tab.session;
      const oldId = tab.id;
      const targetHostId = tab.hostId;
      const oldRemoteId = tab.remoteSessionId;
      const initialOwnerWs = actions.findWorkspaceBySessionId(oldId);
      const initialSlotIdx = initialOwnerWs ? initialOwnerWs.slotSessionIds.indexOf(oldId) : -1;
      const nextProxyEnabled = typeof opts?.proxyEnabled === "boolean" ? opts.proxyEnabled : Boolean(s.proxy_enabled);
      const proxyModeChanged = typeof opts?.proxyEnabled === "boolean" && nextProxyEnabled !== Boolean(s.proxy_enabled);
      if (triggerBtn) triggerBtn.disabled = true;
      if (dom.restartBtn) dom.restartBtn.disabled = true;
      actions.setBanner("");
      try {
        const isSlotInActive = initialOwnerWs?.id === state.activeWorkspaceId && initialSlotIdx >= 0;
        const fallbackSize = actions.estimateSize(isSlotInActive ? initialSlotIdx : void 0);
        const rawCreated = await state.api(
          apiPathForHost(targetHostId, "/api/terminal/sessions"),
          {
            tool: s.tool_kind,
            cwd: s.cwd,
            model_id: s.model_id || null,
            cross_pool_auto: Boolean(s.cross_pool_auto),
            pinned_canonical_id: s.pinned_canonical_id || null,
            proxy_enabled: nextProxyEnabled,
            skip_permissions: Boolean(s.skip_permissions),
            cols: tab.term?.cols || fallbackSize.cols,
            rows: tab.term?.rows || fallbackSize.rows
          }
        );
        const created = normalizeSessionForHost2(rawCreated, targetHostId);
        actions.migrateSessionCustomName(oldId, created.id);
        let oldDeleted = true;
        try {
          await state.api.delete(
            apiPathForHost(targetHostId, `/api/terminal/sessions/${encodeURIComponent(oldRemoteId)}`)
          );
        } catch (delErr) {
          const delInfo = asApiError(delErr);
          if (delInfo.status !== 404 && delInfo.status !== 503) {
            oldDeleted = false;
            actions.setBanner("已启动新会话，但关闭旧会话失败：" + errorMessage(delErr), "error");
          }
        }
        state.sessionListSeq++;
        if (oldDeleted) {
          actions.disposeTab(oldId);
          const idx = state.sessionsOrder.indexOf(oldId);
          if (idx >= 0) state.sessionsOrder.splice(idx, 1, created.id);
          else state.sessionsOrder.push(created.id);
        } else if (!state.sessionsOrder.includes(created.id)) {
          state.sessionsOrder.push(created.id);
        }
        const nextTab = actions.ensureTab(created, { deferConnect: true });
        nextTab.unread = false;
        nextTab.disconnected = false;
        nextTab.reconnectAttempts = 0;
        if (state.activeWorkspaceId) {
          actions.syncActiveWorkspaceFromState();
        }
        const currentOwnerWs = actions.findWorkspaceBySessionId(oldId) ?? initialOwnerWs;
        const currentSlotIdx = currentOwnerWs ? currentOwnerWs.slotSessionIds.indexOf(oldId) : -1;
        const resolvedSlotIdx = currentSlotIdx >= 0 ? currentSlotIdx : initialSlotIdx;
        if (currentOwnerWs && currentOwnerWs.id === state.activeWorkspaceId && resolvedSlotIdx >= 0 && resolvedSlotIdx < state.slotSessionIds.length) {
          state.slotSessionIds[resolvedSlotIdx] = created.id;
          state.focusedSlotIndex = resolvedSlotIdx;
          actions.syncActiveFromFocusedSlot();
          actions.syncActiveWorkspaceFromState();
          actions.persistLayout();
          actions.commitLayoutAndRefresh(true, true);
        } else if (currentOwnerWs && resolvedSlotIdx >= 0 && resolvedSlotIdx < currentOwnerWs.slotSessionIds.length) {
          currentOwnerWs.slotSessionIds[resolvedSlotIdx] = created.id;
          actions.persistLayout();
          actions.renderTabBar();
          actions.emitBadgeUpdate();
          actions.syncTabStreams();
        } else {
          actions.attachSession(created);
        }
        if (proxyModeChanged) {
          const directLabel = targetHostId === LOCAL_HOST_ID ? "本机直连" : "远端直连";
          state.notify(nextProxyEnabled ? "已切换为代理分流并重启当前终端" : `已切换为${directLabel}并重启当前终端`);
        }
      } catch (err) {
        const errInfo = asApiError(err);
        const msg = "重启失败：" + errorMessage(err);
        actions.setBanner(msg, "error", { code: errInfo.code, egress_reason: errInfo.egress_reason });
        state.notify(msg);
      } finally {
        if (triggerBtn) triggerBtn.disabled = false;
        if (dom.restartBtn) dom.restartBtn.disabled = false;
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("modelcat-visibility", handleVisibilityChange);
    window.addEventListener("focus", () => {
      actions.dismissAttentionToastIfDisplayed();
    });
    actions.syncSessionsFromServer = syncSessionsFromServer;
    actions.createShellSession = createShellSession;
    actions.attachSession = attachSession;
    actions.closeTopOpenGuestDialog = closeTopOpenGuestDialog;
    actions.closeTransientOverlay = closeTransientOverlay;
    actions.closeFocusedSession = closeFocusedSession;
    actions.closeSession = closeSession;
    actions.closeWorkspace = closeWorkspace;
    actions.restartSession = restartSession;
    actions.isWindowVisible = isWindowVisible;
    actions.syncPolling = syncPolling;
    actions.handleVisibilityChange = handleVisibilityChange;
  }

  // terminal/snapshot.ts
  var MAX_FUTURE_CLOCK_SKEW_MS = 60 * 60 * 1e3;
  function normalizeTerminalToolKind(raw) {
    if (typeof raw !== "string") return null;
    const normalized = raw.trim().toLowerCase();
    if (normalized === "shell" || normalized === "agy" || normalized === "codex" || normalized === "claude") {
      return normalized;
    }
    return null;
  }
  function isInvalidCwdError(err) {
    const info = asApiError(err);
    if (info.status !== void 0 && info.status !== 400) {
      return false;
    }
    const msg = String(info.message || "").toLowerCase();
    return msg.includes("工作目录") || msg.includes("有效目录") || msg.includes("目录不存在") || msg.includes("directory") || msg.includes("path") || msg.includes("enoent");
  }
  function normalizeSessionForHost(raw, hostId) {
    const normalizedHost = normalizeHostId(hostId);
    const remoteId = raw.remote_session_id || parseTabKey(raw.id).sessionId;
    const tabKey = makeTabKey(normalizedHost, remoteId);
    return {
      ...raw,
      id: tabKey,
      host_id: normalizedHost,
      remote_session_id: remoteId
    };
  }
  function countSnapshotSpecs(snapshot) {
    let count = 0;
    for (const ws of snapshot.workspaces) {
      for (const slot of ws.slots) {
        if (slot) count += 1;
      }
    }
    return count;
  }
  function snapshotHasLocalSession(snapshot) {
    for (const ws of snapshot.workspaces) {
      for (const slot of ws.slots) {
        if (slot && normalizeHostId(slot.hostId) === LOCAL_HOST_ID) {
          return true;
        }
      }
    }
    return false;
  }
  function snapshotHasRemoteSession(snapshot) {
    for (const ws of snapshot.workspaces) {
      for (const slot of ws.slots) {
        if (slot && normalizeHostId(slot.hostId) !== LOCAL_HOST_ID) {
          return true;
        }
      }
    }
    return false;
  }
  function canonicalSpecTabKey(spec) {
    if (!spec.sessionId) return "";
    const hostId = normalizeHostId(spec.hostId);
    const parsed = parseTabKey(spec.sessionId);
    return makeTabKey(hostId, parsed.sessionId);
  }
  function registerSnapshotController(ctx) {
    const { state, actions } = ctx;
    function specMatchesLiveTabKey(spec, liveKey) {
      if (!liveKey || !spec.sessionId) return false;
      if (liveKey === spec.sessionId) return true;
      const canonical = canonicalSpecTabKey(spec);
      return Boolean(canonical && liveKey === canonical);
    }
    function snapshotNeedsReconciliation(snapshot) {
      if (snapshotHasLocalSession(snapshot)) {
        return true;
      }
      for (const ws of snapshot.workspaces) {
        for (const slot of ws.slots) {
          if (!slot) continue;
          if (!slot.sessionId) return true;
          const canonical = canonicalSpecTabKey(slot);
          if (!state.tabs.has(slot.sessionId) && (!canonical || !state.tabs.has(canonical))) {
            return true;
          }
        }
        const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
        if (def.cols * def.rows > 1) {
          const matched = state.workspaces.some((liveWs) => {
            if (liveWs.layoutPreset !== ws.layoutPreset) return false;
            if (liveWs.slotSessionIds.length !== ws.slots.length) return false;
            for (let i = 0; i < ws.slots.length; i++) {
              const spec = ws.slots[i];
              const liveSid = liveWs.slotSessionIds[i] ?? null;
              if (!spec) {
                if (liveSid) return false;
              } else if (!specMatchesLiveTabKey(spec, liveSid)) {
                return false;
              }
            }
            return true;
          });
          if (!matched) {
            return true;
          }
        }
      }
      return false;
    }
    function loadWorkspaceSnapshot() {
      try {
        const raw = localStorage.getItem(STORAGE_SNAPSHOT_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return null;
        }
        const rec = parsed;
        if (rec.version !== 1) return null;
        const savedAt = typeof rec.savedAt === "number" ? rec.savedAt : NaN;
        const now = Date.now();
        if (!Number.isFinite(savedAt) || savedAt <= 0 || now - savedAt > MAX_SNAPSHOT_AGE_MS || savedAt > now + MAX_FUTURE_CLOCK_SKEW_MS) {
          return null;
        }
        if (!Array.isArray(rec.workspaces) || rec.workspaces.length === 0) {
          return null;
        }
        let totalSpecs = 0;
        const rawActiveIndex = typeof rec.activeWorkspaceIndex === "number" && Number.isFinite(rec.activeWorkspaceIndex) ? Math.floor(rec.activeWorkspaceIndex) : 0;
        let mappedActiveIndex = 0;
        const workspaces = [];
        for (let rawIdx = 0; rawIdx < rec.workspaces.length; rawIdx++) {
          if (totalSpecs >= MAX_RESTORE_SESSIONS) break;
          const item = rec.workspaces[rawIdx];
          if (!item || typeof item !== "object" || Array.isArray(item)) continue;
          const wRec = item;
          const layoutPreset = isLayoutPresetId(wRec.layoutPreset) ? wRec.layoutPreset : "1x1";
          const def = LAYOUT_PRESET_MAP[layoutPreset];
          const slotCount = def.cols * def.rows;
          const rawSlots = Array.isArray(wRec.slots) ? wRec.slots : [];
          let wsValidCount = 0;
          const slots = Array.from({ length: slotCount }, (_, i) => {
            if (totalSpecs >= MAX_RESTORE_SESSIONS) return null;
            const rawSpec = rawSlots[i];
            if (!rawSpec || typeof rawSpec !== "object" || Array.isArray(rawSpec)) return null;
            const sRec = rawSpec;
            const toolKind = normalizeTerminalToolKind(sRec.toolKind);
            if (!toolKind) return null;
            const sessionId = typeof sRec.sessionId === "string" ? sRec.sessionId.trim() : "";
            const hostId = normalizeHostId(sRec.hostId);
            const cwd = typeof sRec.cwd === "string" ? sRec.cwd.trim() : "";
            const modelId = typeof sRec.modelId === "string" && sRec.modelId.trim() ? sRec.modelId.trim() : null;
            const pinnedCanonicalId = typeof sRec.pinnedCanonicalId === "string" && sRec.pinnedCanonicalId.trim() ? sRec.pinnedCanonicalId.trim() : null;
            const customName2 = sanitizeCustomName(sRec.customName);
            totalSpecs += 1;
            wsValidCount += 1;
            return {
              sessionId,
              hostId,
              toolKind,
              cwd,
              modelId,
              crossPoolAuto: Boolean(sRec.crossPoolAuto),
              pinnedCanonicalId,
              skipPermissions: Boolean(sRec.skipPermissions),
              proxyEnabled: Boolean(sRec.proxyEnabled),
              ...customName2 ? { customName: customName2 } : {}
            };
          });
          if (wsValidCount === 0) continue;
          const colWeights = normalizeWeights(wRec.colWeights, def.cols, MIN_COL_WEIGHT);
          const rowWeights = normalizeWeights(wRec.rowWeights, def.rows, MIN_ROW_WEIGHT);
          const focusedSlotIndex = clampNumber(
            typeof wRec.focusedSlotIndex === "number" && Number.isFinite(wRec.focusedSlotIndex) ? Math.floor(wRec.focusedSlotIndex) : 0,
            0,
            Math.max(0, slotCount - 1)
          );
          const zoomedSlotIndex = slotCount > 1 && typeof wRec.zoomedSlotIndex === "number" && Number.isInteger(wRec.zoomedSlotIndex) && wRec.zoomedSlotIndex >= 0 && wRec.zoomedSlotIndex < slotCount ? wRec.zoomedSlotIndex : null;
          const collapsedSet = /* @__PURE__ */ new Set();
          if (slotCount > 1 && Array.isArray(wRec.collapsedSlots)) {
            for (const idx of wRec.collapsedSlots) {
              if (typeof idx === "number" && Number.isInteger(idx) && idx >= 0 && idx < slotCount) {
                collapsedSet.add(idx);
              }
            }
          }
          if (collapsedSet.size >= slotCount) collapsedSet.clear();
          const customName = sanitizeCustomName(wRec.customName);
          if (rawIdx === rawActiveIndex) {
            mappedActiveIndex = workspaces.length;
          }
          workspaces.push({
            ...customName ? { customName } : {},
            layoutPreset,
            focusedSlotIndex,
            zoomedSlotIndex,
            collapsedSlots: [...collapsedSet].sort((a, b) => a - b),
            colWeights,
            rowWeights,
            slots
          });
        }
        if (workspaces.length === 0) return null;
        return {
          version: 1,
          savedAt,
          activeWorkspaceIndex: clampNumber(mappedActiveIndex, 0, workspaces.length - 1),
          workspaces
        };
      } catch {
        return null;
      }
    }
    function saveWorkspaceSnapshot() {
      if (state.remoteMode || state.restoringSnapshot || state.sessionsOrder.length === 0) {
        return;
      }
      if (!state.hasReceivedAuthoritativeHostsRoster) {
        const existing = loadWorkspaceSnapshot();
        if (existing && snapshotHasRemoteSession(existing)) {
          return;
        }
      }
      if (!state.hasAttemptedAutoRestore) {
        const allLiveAreRemote = state.sessionsOrder.every((sid) => {
          const tab = state.tabs.get(sid);
          return Boolean(tab && tab.hostId !== LOCAL_HOST_ID);
        });
        if (allLiveAreRemote) {
          const existing = loadWorkspaceSnapshot();
          if (existing && snapshotNeedsReconciliation(existing)) {
            return;
          }
        }
      }
      try {
        if (state.activeWorkspaceId) {
          actions.syncActiveWorkspaceFromState();
        }
        let totalSpecs = 0;
        let activeWorkspaceIndex = 0;
        const entries = [];
        for (const ws of state.workspaces) {
          if (totalSpecs >= MAX_RESTORE_SESSIONS) break;
          const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
          const slotCount = def.cols * def.rows;
          let wsValidCount = 0;
          const slots = Array.from({ length: slotCount }, (_, i) => {
            if (totalSpecs >= MAX_RESTORE_SESSIONS) return null;
            const sid = ws.slotSessionIds[i] ?? null;
            if (!sid) return null;
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed) return null;
            const s = tab.session;
            const toolKind = normalizeTerminalToolKind(s.tool_kind) ?? "shell";
            const customName = actions.getSessionCustomName(sid);
            totalSpecs += 1;
            wsValidCount += 1;
            return {
              sessionId: sid,
              hostId: normalizeHostId(tab.hostId),
              toolKind,
              cwd: typeof s.cwd === "string" ? s.cwd.trim() : "",
              modelId: typeof s.model_id === "string" && s.model_id.trim() ? s.model_id.trim() : null,
              crossPoolAuto: Boolean(s.cross_pool_auto),
              pinnedCanonicalId: typeof s.pinned_canonical_id === "string" && s.pinned_canonical_id.trim() ? s.pinned_canonical_id.trim() : null,
              skipPermissions: Boolean(s.skip_permissions),
              proxyEnabled: Boolean(s.proxy_enabled),
              ...customName ? { customName } : {}
            };
          });
          if (wsValidCount === 0) continue;
          if (ws.id === state.activeWorkspaceId) {
            activeWorkspaceIndex = entries.length;
          }
          entries.push({
            ...ws.customName ? { customName: ws.customName } : {},
            layoutPreset: ws.layoutPreset,
            focusedSlotIndex: clampNumber(ws.focusedSlotIndex, 0, Math.max(0, slotCount - 1)),
            zoomedSlotIndex: slotCount > 1 && typeof ws.zoomedSlotIndex === "number" && ws.zoomedSlotIndex >= 0 && ws.zoomedSlotIndex < slotCount ? ws.zoomedSlotIndex : null,
            collapsedSlots: slotCount > 1 ? [...ws.collapsedSlots].filter((i) => Number.isInteger(i) && i >= 0 && i < slotCount) : [],
            colWeights: ws.colWeights.map((w) => Number(w.toFixed(6))),
            rowWeights: ws.rowWeights.map((w) => Number(w.toFixed(6))),
            slots
          });
        }
        if (entries.length === 0) return;
        const snapshot = {
          version: 1,
          savedAt: Date.now(),
          activeWorkspaceIndex: clampNumber(activeWorkspaceIndex, 0, entries.length - 1),
          workspaces: entries
        };
        localStorage.setItem(STORAGE_SNAPSHOT_KEY, JSON.stringify(snapshot));
      } catch {
      }
    }
    function clearWorkspaceSnapshot() {
      try {
        localStorage.removeItem(STORAGE_SNAPSHOT_KEY);
      } catch {
      }
    }
    function hasRestorableSnapshot() {
      return loadWorkspaceSnapshot() !== null;
    }
    function countRestorableSnapshotSessions() {
      const snapshot = loadWorkspaceSnapshot();
      return snapshot ? countSnapshotSpecs(snapshot) : 0;
    }
    function maybeAutoRestoreWorkspaceSnapshot() {
      if (!state.isPageVisible || !state.hasSyncedFromServer || state.remoteMode || !state.api || state.hasAttemptedAutoRestore || state.restoringSnapshot) {
        return;
      }
      const snapshot = loadWorkspaceSnapshot();
      if (!snapshot) {
        state.hasAttemptedAutoRestore = true;
        return;
      }
      if (snapshotHasRemoteSession(snapshot) && !state.hasReceivedAuthoritativeHostsRoster) {
        if (!state.rosterWaitTimer) {
          state.rosterWaitTimer = window.setTimeout(() => {
            state.rosterWaitTimer = 0;
            if (!state.hasReceivedAuthoritativeHostsRoster) {
              state.hasReceivedAuthoritativeHostsRoster = true;
              maybeAutoRestoreWorkspaceSnapshot();
            }
          }, 1500);
        }
        return;
      }
      if (state.sessionsOrder.length === 0) {
        void restoreWorkspaceSnapshot({ auto: true });
        return;
      }
      const allLiveAreRemote = state.sessionsOrder.every((sid) => {
        const tab = state.tabs.get(sid);
        return Boolean(tab && tab.hostId !== LOCAL_HOST_ID);
      });
      if (allLiveAreRemote && snapshotNeedsReconciliation(snapshot)) {
        void restoreWorkspaceSnapshot({ auto: true });
        return;
      }
      state.hasAttemptedAutoRestore = true;
    }
    async function restoreWorkspaceSnapshot(opts = {}) {
      if (!state.api || state.remoteMode || state.restoringSnapshot) return;
      const isAuto = Boolean(opts.auto);
      if (state.rosterWaitTimer) {
        window.clearTimeout(state.rosterWaitTimer);
        state.rosterWaitTimer = 0;
      }
      const snapshot = loadWorkspaceSnapshot();
      if (!snapshot) {
        if (isAuto) state.hasAttemptedAutoRestore = true;
        actions.renderEmptyState();
        return;
      }
      if (isAuto) {
        if (state.hasAttemptedAutoRestore) return;
        state.hasAttemptedAutoRestore = true;
      }
      state.restoringSnapshot = true;
      state.sessionListSeq++;
      actions.renderEmptyState();
      const remoteConnectCache = /* @__PURE__ */ new Map();
      const remoteLiveSessionsCache = /* @__PURE__ */ new Map();
      const reusedTabKeys = /* @__PURE__ */ new Set();
      const skippedOfflineHosts = /* @__PURE__ */ new Set();
      const skippedDeletedHosts = /* @__PURE__ */ new Set();
      let restoredCount = 0;
      let failedSessions = 0;
      let customNamesChanged = false;
      const baseSize = actions.estimateSize();
      async function getLiveRemoteSessions(hostId) {
        const cached = remoteLiveSessionsCache.get(hostId);
        if (cached) return cached;
        const map = /* @__PURE__ */ new Map();
        try {
          const data = await state.api(
            apiPathForHost(hostId, "/api/terminal/sessions")
          );
          const rawList = Array.isArray(data?.sessions) ? data.sessions : [];
          for (const raw of rawList) {
            if (!raw?.id) continue;
            const normalized = normalizeSessionForHost(raw, hostId);
            map.set(normalized.id, normalized);
          }
        } catch {
          for (const tab of state.tabs.values()) {
            if (!tab.disposed && tab.hostId === hostId) {
              map.set(tab.id, tab.session);
            }
          }
        }
        remoteLiveSessionsCache.set(hostId, map);
        return map;
      }
      async function createSessionFromSpec(hostId, spec, cols, rows) {
        const endpoint = apiPathForHost(hostId, "/api/terminal/sessions");
        let payload = {
          tool: spec.toolKind,
          cwd: spec.cwd || void 0,
          model_id: spec.modelId,
          cross_pool_auto: spec.crossPoolAuto,
          pinned_canonical_id: spec.pinnedCanonicalId,
          skip_permissions: spec.skipPermissions,
          proxy_enabled: spec.proxyEnabled,
          cols,
          rows
        };
        let retriedProxy = false;
        let retriedCwd = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const raw = await state.api(endpoint, payload);
            if (!raw?.id) {
              failedSessions += 1;
              return null;
            }
            restoredCount += 1;
            return normalizeSessionForHost(raw, hostId);
          } catch (err) {
            if (!retriedProxy && payload.proxy_enabled === true && isProxyUnavailableError(err)) {
              retriedProxy = true;
              payload = { ...payload, proxy_enabled: false };
              continue;
            }
            if (!retriedCwd && spec.toolKind === "shell" && typeof payload.cwd === "string" && payload.cwd && isInvalidCwdError(err)) {
              retriedCwd = true;
              payload = { ...payload, cwd: void 0 };
              continue;
            }
            failedSessions += 1;
            return null;
          }
        }
        failedSessions += 1;
        return null;
      }
      async function restoreSingleSpec(spec) {
        const hostId = normalizeHostId(spec.hostId);
        if (hostId !== LOCAL_HOST_ID) {
          const hostInfo = actions.getHostById(hostId);
          if (!hostInfo) {
            skippedDeletedHosts.add(hostId);
            return null;
          }
          let conn = remoteConnectCache.get(hostId);
          if (!conn) {
            conn = await actions.ensureHostConnected(hostId);
            remoteConnectCache.set(hostId, conn);
          }
          if (!conn.ok) {
            skippedOfflineHosts.add(hostId);
            return null;
          }
          const liveMap = await getLiveRemoteSessions(hostId);
          const candidateKeys = [];
          if (spec.sessionId) {
            candidateKeys.push(spec.sessionId);
            const parsed = parseTabKey(spec.sessionId);
            const canonicalKey = makeTabKey(hostId, parsed.sessionId);
            if (canonicalKey !== spec.sessionId) {
              candidateKeys.push(canonicalKey);
            }
          }
          for (const key of candidateKeys) {
            const liveSession = liveMap.get(key);
            if (liveSession && !reusedTabKeys.has(liveSession.id)) {
              reusedTabKeys.add(liveSession.id);
              restoredCount += 1;
              return liveSession;
            }
          }
          return createSessionFromSpec(hostId, spec, baseSize.cols, baseSize.rows);
        }
        if (spec.sessionId && !reusedTabKeys.has(spec.sessionId)) {
          const existingLocal = state.tabs.get(spec.sessionId);
          if (existingLocal && !existingLocal.disposed && existingLocal.hostId === LOCAL_HOST_ID) {
            reusedTabKeys.add(existingLocal.id);
            restoredCount += 1;
            return existingLocal.session;
          }
        }
        return createSessionFromSpec(LOCAL_HOST_ID, spec, baseSize.cols, baseSize.rows);
      }
      try {
        const reconstructed = [];
        let targetActiveWsId = null;
        const assignedIds = /* @__PURE__ */ new Set();
        for (let wsIdx = 0; wsIdx < snapshot.workspaces.length; wsIdx++) {
          const wsEntry = snapshot.workspaces[wsIdx];
          const def = LAYOUT_PRESET_MAP[wsEntry.layoutPreset] || LAYOUT_PRESET_MAP["1x1"];
          const slotCount = def.cols * def.rows;
          const newSlotIds = Array.from({ length: slotCount }, () => null);
          let expectedCount = 0;
          let restoredInWs = 0;
          for (let slotIdx = 0; slotIdx < slotCount; slotIdx++) {
            const spec = wsEntry.slots[slotIdx] ?? null;
            if (!spec) continue;
            expectedCount += 1;
            const session = await restoreSingleSpec(spec);
            if (!session) continue;
            const tab = actions.ensureTab(session, { deferConnect: true });
            tab.unread = false;
            tab.disconnected = false;
            tab.reconnectAttempts = 0;
            state.prevAgentStates.set(session.id, effectiveAgentState(session));
            if (spec.customName) {
              if (spec.sessionId && spec.sessionId !== session.id && !state.tabs.has(spec.sessionId)) {
                state.sessionCustomNames.delete(spec.sessionId);
              }
              state.sessionCustomNames.delete(session.id);
              state.sessionCustomNames.set(session.id, spec.customName);
              customNamesChanged = true;
            }
            newSlotIds[slotIdx] = session.id;
            assignedIds.add(session.id);
            restoredInWs += 1;
          }
          if (restoredInWs === 0) continue;
          const baseWs = actions.createWorkspaceTab(null);
          const ws = {
            id: baseWs.id,
            ...wsEntry.customName ? { customName: wsEntry.customName } : {},
            layoutPreset: wsEntry.layoutPreset,
            slotSessionIds: newSlotIds,
            focusedSlotIndex: clampNumber(wsEntry.focusedSlotIndex, 0, Math.max(0, slotCount - 1)),
            zoomedSlotIndex: wsEntry.zoomedSlotIndex,
            collapsedSlots: [...wsEntry.collapsedSlots],
            colWeights: [...wsEntry.colWeights],
            rowWeights: [...wsEntry.rowWeights]
          };
          if (restoredInWs < expectedCount) {
            actions.compactWorkspaceLayout(ws);
          } else {
            if (ws.zoomedSlotIndex !== null && !ws.slotSessionIds[ws.zoomedSlotIndex]) {
              ws.zoomedSlotIndex = null;
            }
            if (!ws.slotSessionIds[ws.focusedSlotIndex]) {
              const firstOccupied = ws.slotSessionIds.findIndex((sid) => Boolean(sid));
              ws.focusedSlotIndex = firstOccupied >= 0 ? firstOccupied : 0;
              ws.collapsedSlots = ws.collapsedSlots.filter((i) => i !== ws.focusedSlotIndex);
            }
          }
          if (actions.workspaceSessionIds(ws).length === 0) continue;
          reconstructed.push(ws);
          if (wsIdx === snapshot.activeWorkspaceIndex) {
            targetActiveWsId = ws.id;
          }
        }
        if (customNamesChanged) {
          persistSessionCustomNames(state.sessionCustomNames);
        }
        if (reconstructed.length > 0) {
          if (state.activeWorkspaceId) {
            actions.syncActiveWorkspaceFromState();
          }
          const liveWorkspaces = state.workspaces.map((ws) => ({
            ...ws,
            slotSessionIds: [...ws.slotSessionIds],
            collapsedSlots: [...ws.collapsedSlots],
            colWeights: [...ws.colWeights],
            rowWeights: [...ws.rowWeights]
          }));
          const liveSessionIds = [...state.sessionsOrder].filter((sid) => {
            const tab = state.tabs.get(sid);
            return Boolean(tab && !tab.disposed);
          });
          const finalWorkspaces = [...reconstructed];
          for (const prevWs of liveWorkspaces) {
            const remainingSlots = prevWs.slotSessionIds.map((sid) => sid && state.tabs.has(sid) && !assignedIds.has(sid) ? sid : null);
            const remainingIds = remainingSlots.filter((sid) => Boolean(sid));
            if (remainingIds.length === 0) continue;
            const preservedWs = {
              ...prevWs,
              slotSessionIds: remainingSlots
            };
            actions.compactWorkspaceLayout(preservedWs);
            if (actions.workspaceSessionIds(preservedWs).length > 0) {
              for (const sid of actions.workspaceSessionIds(preservedWs)) {
                assignedIds.add(sid);
              }
              finalWorkspaces.push(preservedWs);
            }
          }
          for (const sid of liveSessionIds) {
            if (!assignedIds.has(sid) && state.tabs.has(sid)) {
              finalWorkspaces.push(actions.createWorkspaceTab(sid));
              assignedIds.add(sid);
            }
          }
          const nextOrder = [];
          const orderSeen = /* @__PURE__ */ new Set();
          for (const ws of finalWorkspaces) {
            for (const sid of actions.workspaceSessionIds(ws)) {
              if (!orderSeen.has(sid) && state.tabs.has(sid)) {
                orderSeen.add(sid);
                nextOrder.push(sid);
              }
            }
          }
          state.workspaces = finalWorkspaces;
          state.sessionsOrder = nextOrder;
          state.legacyHydratePending = false;
          state.hasSeededInitialAgentStates = true;
          const activeWs = (targetActiveWsId ? finalWorkspaces.find((w) => w.id === targetActiveWsId) : null) || finalWorkspaces[0];
          actions.loadWorkspaceIntoState(activeWs);
          actions.syncActiveFromFocusedSlot();
          state.restoringSnapshot = false;
          state.sessionListSeq++;
          actions.persistLayout();
          actions.renderLayoutMenuState();
          actions.commitLayoutAndRefresh(state.isPageVisible, true);
        } else {
          state.restoringSnapshot = false;
          actions.renderEmptyState();
        }
        if (restoredCount > 0) {
          const prefix = isAuto ? "已自动恢复" : "已恢复";
          const notes = [];
          if (skippedOfflineHosts.size > 0) {
            notes.push(`${skippedOfflineHosts.size} 个远端主机未连接`);
          }
          if (skippedDeletedHosts.size > 0) {
            notes.push(`${skippedDeletedHosts.size} 个远端主机已移除`);
          }
          if (failedSessions > 0) {
            notes.push(`${failedSessions} 个会话未能恢复`);
          }
          const summary = notes.length > 0 ? `${prefix} ${restoredCount} 个会话（${notes.join("，")}）` : `${prefix} ${restoredCount} 个会话`;
          state.notify(summary);
        } else if (!isAuto) {
          if (skippedOfflineHosts.size > 0) {
            state.notify("远端主机未连接，暂未能恢复上次会话");
          } else {
            state.notify("未能恢复上次会话，请检查目录或工具状态");
          }
        }
      } finally {
        if (state.restoringSnapshot) {
          state.restoringSnapshot = false;
          actions.renderEmptyState();
        }
      }
    }
    actions.saveWorkspaceSnapshot = saveWorkspaceSnapshot;
    actions.clearWorkspaceSnapshot = clearWorkspaceSnapshot;
    actions.loadWorkspaceSnapshot = loadWorkspaceSnapshot;
    actions.hasRestorableSnapshot = hasRestorableSnapshot;
    actions.countRestorableSnapshotSessions = countRestorableSnapshotSessions;
    actions.maybeAutoRestoreWorkspaceSnapshot = maybeAutoRestoreWorkspaceSnapshot;
    actions.restoreWorkspaceSnapshot = restoreWorkspaceSnapshot;
  }

  // terminal/index.ts
  function initTerminal() {
    const byId = (id) => document.getElementById(id);
    const root = byId("terminal-workspace");
    if (!root) return;
    const rawStageEl = byId("term-stage");
    if (!rawStageEl) return;
    const stageEl = rawStageEl;
    const parkingEl = document.createElement("div");
    parkingEl.className = "term-pane-parking";
    parkingEl.hidden = true;
    parkingEl.setAttribute("aria-hidden", "true");
    root.append(parkingEl);
    const jumpPaletteEl = byId("term-jump-palette");
    const qlOverlayEl = byId("term-quick-launch");
    const dom = {
      root,
      stageEl,
      parkingEl,
      tabBarEl: byId("term-tabbar"),
      tabListEl: byId("term-tab-list"),
      jumpBtn: byId("term-jump-btn"),
      quickLaunchBtn: byId("term-quick-launch-btn"),
      newShellSwitcherEl: byId("term-new-shell-switcher"),
      newShellBtn: byId("term-new-shell"),
      newShellMenuEl: byId("term-new-shell-menu"),
      zoomRestoreBtn: byId("term-zoom-restore"),
      layoutSwitcherEl: byId("term-layout-switcher"),
      layoutBtn: byId("term-layout-btn"),
      layoutMenuEl: byId("term-layout-menu"),
      filesBtn: byId("term-files-btn"),
      infoBarEl: byId("term-infobar"),
      infoHostGroupEl: byId("term-info-host-group"),
      infoHostBadgeEl: byId("term-info-host-badge"),
      infoStatePillEl: byId("term-info-state-pill"),
      infoCwdEl: byId("term-info-cwd"),
      infoProxyBadgeEl: byId("term-info-proxy-badge"),
      proxyPopoverEl: byId("term-proxy-popover"),
      restartBtn: byId("term-action-restart"),
      clearBtn: byId("term-action-clear"),
      closeBtn: byId("term-action-close"),
      workspaceBodyEl: byId("term-workspace-body"),
      emptyEl: byId("term-empty"),
      emptyStatusEl: byId("term-empty-status"),
      emptyHostPickerEl: byId("term-empty-host-picker"),
      emptyNewShellBtn: byId("term-empty-new-shell"),
      emptyLauncherBtn: byId("term-empty-open-launcher"),
      emptyRestoreBtn: byId("term-empty-restore"),
      statusBannerEl: byId("term-status-banner"),
      jumpPaletteEl,
      jumpBackdropEl: jumpPaletteEl?.querySelector(".term-jp-backdrop") ?? null,
      jumpInputEl: byId("term-jp-input"),
      jumpFiltersEl: byId("term-jp-filters"),
      jumpListEl: byId("term-jp-list"),
      attentionToastEl: byId("term-attention-toast"),
      qlOverlayEl,
      qlBackdropEl: qlOverlayEl?.querySelector(".term-ql-backdrop") ?? null,
      qlTitleEl: byId("term-ql-title"),
      qlCloseBtn: byId("term-ql-close"),
      qlHostRowEl: byId("term-ql-host-row"),
      qlHostPickerEl: byId("term-ql-host-picker"),
      qlToolsEl: byId("term-ql-tools"),
      qlDirInput: byId("term-ql-dir"),
      qlChooseDirBtn: byId("term-ql-choose-dir"),
      qlRemoteDirEl: byId("term-ql-remote-dir-picker"),
      qlRemoteDirUpBtn: byId("term-ql-rdir-up"),
      qlRemoteDirHomeBtn: byId("term-ql-rdir-home"),
      qlRemoteDirRefreshBtn: byId("term-ql-rdir-refresh"),
      qlRemoteDirCloseBtn: byId("term-ql-rdir-close"),
      qlRemoteDirPathEl: byId("term-ql-rdir-path"),
      qlRemoteDirFilterInput: byId("term-ql-rdir-filter"),
      qlRemoteDirErrorEl: byId("term-ql-rdir-error"),
      qlRemoteDirListEl: byId("term-ql-rdir-list"),
      qlRemoteDirCountEl: byId("term-ql-rdir-count"),
      qlRemoteDirSelectBtn: byId("term-ql-rdir-select"),
      qlRecentDirsEl: byId("term-ql-recent-dirs"),
      qlModelLabel: byId("term-ql-model-label"),
      qlModelPickerWrap: byId("term-ql-model-picker"),
      qlModelTrigger: byId("term-ql-model-trigger"),
      qlModelNameEl: byId("term-ql-model-name"),
      qlModelSourceEl: byId("term-ql-model-source"),
      qlModelPanel: byId("term-ql-model-panel"),
      qlModelSearch: byId("term-ql-model-search"),
      qlModelResults: byId("term-ql-model-results"),
      qlCliMissingEl: byId("term-ql-cli-missing"),
      qlCliMissingText: byId("term-ql-cli-missing-text"),
      qlCliInstallBtn: byId("term-ql-cli-install-btn"),
      qlErrorEl: byId("term-ql-error"),
      qlSkipPermissionsBox: byId("term-ql-skip-permissions-box"),
      qlSkipPermissionsToggle: byId("term-ql-skip-permissions"),
      qlOpenLauncherBtn: byId("term-ql-open-launcher"),
      qlCancelBtn: byId("term-ql-cancel"),
      qlSubmitBtn: byId("term-ql-submit")
    };
    const isMac = isMacPlatform();
    const isSshHost = new URLSearchParams(location.search).get("ssh") === "1";
    const isEmbeddedFrame = window.self !== window.top;
    const state = {
      isMac,
      isSshHost,
      hosts: [
        {
          id: LOCAL_HOST_ID,
          label: "本机",
          kind: "local",
          connected: true
        }
      ],
      activeSidebarHostId: LOCAL_HOST_ID,
      selectedTargetHostId: LOCAL_HOST_ID,
      shortcutsConfig: loadShortcutsConfig(isMac),
      currentTermFontSize: loadTerminalFontSize(),
      api: null,
      notify: () => {
      },
      callbacks: {},
      isPageVisible: false,
      activeSessionId: null,
      sessionsOrder: [],
      tabs: /* @__PURE__ */ new Map(),
      closingSessionIds: /* @__PURE__ */ new Set(),
      closingWorkspaceIds: /* @__PURE__ */ new Set(),
      hasSyncedFromServer: false,
      lastCloseShortcutAt: -Infinity,
      sessionListSeq: 0,
      creatingShell: false,
      remoteMode: false,
      resizeDebounceTimer: 0,
      pollTimer: 0,
      pollIntervalMs: 0,
      bannerTimer: 0,
      layoutPreset: "1x1",
      colWeights: [1],
      rowWeights: [1],
      slotSessionIds: [null],
      focusedSlotIndex: 0,
      zoomedSlotIndex: null,
      collapsedSlots: /* @__PURE__ */ new Set(),
      workspaces: [],
      activeWorkspaceId: null,
      nextWorkspaceSeq: 1,
      legacyHydratePending: false,
      draggingWorkspaceId: null,
      pendingTargetSlotIndex: null,
      layoutMenuOpen: false,
      newShellMenuOpen: false,
      builtGridCols: 0,
      builtGridRows: 0,
      slotNodes: [],
      splitterNodes: [],
      draggingSlotIndex: null,
      layoutResetBtn: null,
      layoutOptionButtons: /* @__PURE__ */ new Map(),
      rendererMenuSepEl: null,
      rendererMenuHeadingEl: null,
      rendererOptionButtons: /* @__PURE__ */ new Map(),
      fpsHudMenuBtn: null,
      previewController: null,
      quickLaunchOpen: false,
      quickLaunchTargetSlotIndex: null,
      quickLaunchNewWorkspace: false,
      quickLaunchTriggerEl: null,
      qlUnsubscribe: null,
      qlModelActiveIndex: -1,
      qlLastRecentSig: "",
      qlLastSubmitText: "",
      qlCliCopyTimer: 0,
      qlLastState: null,
      qlDirPicking: false,
      prevAgentStates: /* @__PURE__ */ new Map(),
      hasSeededInitialAgentStates: false,
      settleBlockedSyncTimer: 0,
      settleDoneSyncTimer: 0,
      lastSettleScheduleAt: 0,
      attentionToastTimer: 0,
      attentionToastSessionId: null,
      jumpPaletteOpen: false,
      jumpFilter: "all",
      jumpActiveIndex: 0,
      jumpRenderedEntries: [],
      jumpTriggerEl: null,
      terminalDefaultProxy: readTerminalDefaultProxyPref(),
      proxyPopoverOpen: false,
      proxyPopoverSessionId: null,
      proxyPopoverAnchor: null,
      proxyPopoverSeq: 0,
      proxyPopoverLoading: false,
      cachedProxyStatus: null,
      lastAppliedDark: null,
      sessionCustomNames: loadSessionCustomNames(),
      inlineRenameActive: false,
      restoringSnapshot: false,
      hasAttemptedAutoRestore: false,
      hasReceivedAuthoritativeHostsRoster: !isEmbeddedFrame || isSshHost,
      rosterWaitTimer: 0
    };
    const actions = {};
    const ctx = { dom, state, actions };
    function syncShortcutTooltips() {
      const jumpLabel = formatShortcutBinding(state.shortcutsConfig.bindings.jump_palette, state.isMac);
      const qlLabel = formatShortcutBinding(state.shortcutsConfig.bindings.quick_launch, state.isMac);
      const newTabLabel = formatShortcutBinding(state.shortcutsConfig.bindings.new_terminal_tab, state.isMac);
      const zoomLabel = formatShortcutBinding(state.shortcutsConfig.bindings.toggle_zoom, state.isMac);
      const clearLabel = formatShortcutBinding(state.shortcutsConfig.bindings.clear_terminal, state.isMac);
      if (dom.jumpBtn) {
        const text = `快速跳转窗格 (${jumpLabel})`;
        dom.jumpBtn.title = text;
        dom.jumpBtn.setAttribute("aria-label", text);
      }
      if (dom.quickLaunchBtn) {
        const text = `启动 AI 工具 (${qlLabel})`;
        dom.quickLaunchBtn.title = text;
        dom.quickLaunchBtn.setAttribute("aria-label", text);
      }
      if (dom.newShellBtn) {
        const text = state.shortcutsConfig.newTabAction === "shell" ? `新建 Shell 会话 (${newTabLabel})` : "新建 Shell 会话";
        dom.newShellBtn.title = text;
        dom.newShellBtn.setAttribute("aria-label", text);
      }
      if (dom.zoomRestoreBtn) {
        dom.zoomRestoreBtn.title = `还原分屏布局 (${zoomLabel})`;
      }
      if (dom.clearBtn) {
        dom.clearBtn.title = `清屏 (${clearLabel})`;
      }
      for (const node of state.slotNodes) {
        const isZoomed = state.zoomedSlotIndex === node.index;
        node.zoomBtn.title = isZoomed ? `还原分屏 (${zoomLabel})` : `全屏此终端 (${zoomLabel})`;
        node.clearBtn.title = `清屏 (${clearLabel})`;
      }
    }
    let mouseDownInTerminal = false;
    let dispatchingSyntheticMouseUp = false;
    function finishStuckTerminalSelection() {
      if (!mouseDownInTerminal) return;
      mouseDownInTerminal = false;
      if (dispatchingSyntheticMouseUp) return;
      dispatchingSyntheticMouseUp = true;
      try {
        document.dispatchEvent(new MouseEvent("mouseup", {
          bubbles: false,
          cancelable: true,
          button: 0,
          buttons: 0
        }));
      } finally {
        dispatchingSyntheticMouseUp = false;
      }
    }
    document.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0 || ev.defaultPrevented) return;
      if (ev.target instanceof Element && ev.target.closest(".term-pane")) {
        mouseDownInTerminal = true;
      }
    }, true);
    document.addEventListener("mousemove", (ev) => {
      if (mouseDownInTerminal && (ev.buttons & 1) === 0) {
        finishStuckTerminalSelection();
      }
    }, true);
    window.addEventListener("mouseup", () => {
      if (!dispatchingSyntheticMouseUp) {
        mouseDownInTerminal = false;
      }
    }, true);
    window.addEventListener("blur", () => {
      finishStuckTerminalSelection();
      actions.closeLayoutMenu?.(false);
      actions.closeNewShellMenu?.(false);
      actions.closeProxyPopover?.(false);
    });
    window.addEventListener("pointercancel", () => {
      finishStuckTerminalSelection();
    });
    function applyThemeToAll() {
      const dark = isDarkThemeActive();
      if (state.lastAppliedDark === dark) return;
      state.lastAppliedDark = dark;
      const theme = xtermTheme();
      for (const tab of state.tabs.values()) {
        if (tab.term) {
          tab.term.options.theme = theme;
        }
      }
      actions.scheduleNativeLayoutSync?.({ immediate: true });
    }
    getColorSchemeMediaQuery().addEventListener?.("change", applyThemeToAll);
    window.addEventListener("modelcat-theme-change", applyThemeToAll);
    if (typeof MutationObserver === "function") {
      new MutationObserver(applyThemeToAll).observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme"]
      });
    }
    function setBanner(message, tone = "", meta = null) {
      if (!dom.statusBannerEl) return;
      const bannerEl = dom.statusBannerEl;
      window.clearTimeout(state.bannerTimer);
      const text = message || "";
      bannerEl.replaceChildren();
      bannerEl.hidden = !text;
      if (tone) bannerEl.dataset.tone = tone;
      else delete bannerEl.dataset.tone;
      if (text) {
        bannerEl.append(document.createTextNode(text));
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
            bannerEl.append(" ", link);
          } else if (typeof state.callbacks.openEgress === "function") {
            const link = document.createElement("button");
            link.type = "button";
            link.className = "egress-inline-link";
            link.textContent = "前往固定出口 →";
            link.addEventListener("click", () => state.callbacks.openEgress?.());
            bannerEl.append(" ", link);
          }
        }
      }
      if (text && tone !== "error") {
        state.bannerTimer = window.setTimeout(() => {
          if (bannerEl.textContent === text) {
            bannerEl.replaceChildren();
            bannerEl.hidden = true;
            delete bannerEl.dataset.tone;
          }
        }, 4500);
      }
    }
    function emitBadgeUpdate() {
      const count = state.sessionsOrder.length;
      let unread = false;
      let blockedCount = 0;
      let doneCount = 0;
      let workingCount = 0;
      for (const id of state.sessionsOrder) {
        const tab = state.tabs.get(id);
        if (!tab) continue;
        if (tab.unread) {
          unread = true;
        }
        const st = effectiveAgentState(tab.session);
        if (st === "blocked") blockedCount += 1;
        else if (st === "done") doneCount += 1;
        else if (st === "working") workingCount += 1;
      }
      if (blockedCount > 0 || doneCount > 0) {
        unread = true;
      }
      const payload = { count, unread, blockedCount, doneCount, workingCount };
      window.modelcatNavigation?.setTerminalBadge?.(payload);
      state.callbacks.onBadgeChange?.(payload);
    }
    function requestGuestFrameFocus() {
      if (document.hasFocus()) return;
      window.focus();
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "focus-guest" }, "*");
      }
    }
    async function uploadImeTrace(payload) {
      if (!state.api || state.remoteMode) return false;
      try {
        await state.api("/api/terminal/ime-trace", payload);
        return true;
      } catch {
        return false;
      }
    }
    async function flushImeTrace(reason = "manual", showBanner = true) {
      const targetId = actions.getFocusedSessionIdForPreview?.() ?? state.activeSessionId;
      const tab = targetId ? state.tabs.get(targetId) : null;
      const snapshot = tab?.imeController?.getSnapshot() ?? {
        hasFocus: document.hasFocus(),
        activeIsTa: false,
        taLen: 0,
        isTextareaComposing: false,
        isXtermComposing: false,
        isXtermSending: false,
        hasVisiblePreedit: false,
        deadStreak: 0,
        recoveryAttempts: 0,
        lastRecoveryStage: 0
      };
      const ok = await uploadImeTrace({
        reason,
        snapshot,
        entries: dumpImeTrace()
      });
      if (showBanner && ok) {
        setBanner("已保存 IME 诊断快照（不含输入内容）");
      }
      return ok;
    }
    function focusTerminalEntry(tab) {
      if (!tab || tab.disposed || !state.isPageVisible || state.inlineRenameActive) return;
      if (actions.isNativeRendererActive?.()) {
        const slotIdx = state.slotSessionIds.indexOf(tab.id);
        if (slotIdx >= 0) {
          actions.focusNativeSlot(slotIdx);
        }
        return;
      }
      requestGuestFrameFocus();
      tab.term?.focus();
    }
    function setTerminalDefaultProxy(enabled) {
      state.terminalDefaultProxy = Boolean(enabled);
      writeTerminalDefaultProxyPref(state.terminalDefaultProxy);
    }
    function switchToTabByNumber(tabIndex) {
      if (state.remoteMode || !Number.isInteger(tabIndex) || tabIndex < 1 || tabIndex > 9) return;
      const targetWs = state.workspaces[tabIndex - 1];
      if (!targetWs) return;
      if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
      if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
      if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
      if (!state.isPageVisible) {
        state.callbacks.openTerminalPage?.();
      }
      actions.activateWorkspace(targetWs.id, { focus: true });
      if (state.activeSessionId) {
        actions.acknowledgeSession(state.activeSessionId);
      }
    }
    function cycleTerminalTab(delta) {
      if (state.remoteMode) return;
      if (state.workspaces.length === 0) return;
      if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
      if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
      if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
      if (!state.isPageVisible) {
        state.callbacks.openTerminalPage?.();
      }
      if (state.workspaces.length === 1) {
        actions.activateWorkspace(state.workspaces[0].id, { focus: true });
        if (state.activeSessionId) {
          actions.acknowledgeSession(state.activeSessionId);
        }
        return;
      }
      const curIdx = state.workspaces.findIndex((w) => w.id === state.activeWorkspaceId);
      const baseIdx = curIdx >= 0 ? curIdx : 0;
      const nextIdx = (baseIdx + delta + state.workspaces.length) % state.workspaces.length;
      const nextWs = state.workspaces[nextIdx];
      if (!nextWs) return;
      actions.activateWorkspace(nextWs.id, { focus: true });
      if (state.activeSessionId) {
        actions.acknowledgeSession(state.activeSessionId);
      }
    }
    function applyTerminalFontSize(rawSize, opts = {}) {
      const next = clampTerminalFontSize(rawSize);
      const changed = next !== state.currentTermFontSize;
      state.currentTermFontSize = next;
      saveTerminalFontSize(next);
      if (opts.broadcast !== false && window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "terminal-font-size", fontSize: next }, "*");
      }
      if (changed) {
        if (actions.isNativeRendererActive?.()) {
          actions.scheduleNativeLayoutSync({ immediate: true, force: true });
        } else {
          actions.captureDisplayedBottomState(false);
          for (const tab of state.tabs.values()) {
            tab.lastInnerWidth = 0;
            tab.lastInnerHeight = 0;
            tab.lastFontSize = 0;
            if (tab.disposed || !tab.term) continue;
            tab.term.options.fontSize = next;
          }
          if (state.isPageVisible) {
            requestAnimationFrame(() => actions.applyPostGeometryPinAndFit(true, false));
          }
        }
      }
      if (opts.announce) {
        state.notify(`终端字号 ${next}px`);
      }
    }
    function executeShortcutAction(action, opts = {}) {
      if (state.remoteMode) return;
      if (state.previewController?.isLightboxOpen()) {
        if (action === "zoom_in") {
          state.previewController.zoomLightbox("in");
        } else if (action === "zoom_out") {
          state.previewController.zoomLightbox("out");
        } else if (action === "zoom_reset") {
          state.previewController.zoomLightbox("reset");
        }
        return;
      }
      if (action === "switch_tab_n") {
        if (typeof opts.tabIndex === "number") {
          switchToTabByNumber(opts.tabIndex);
        }
        return;
      }
      if (action === "focus_pane_dir") {
        if (opts.dir) {
          actions.focusPaneInDirection(opts.dir);
        }
        return;
      }
      switch (action) {
        case "jump_palette":
          actions.toggleJumpPalette();
          return;
        case "new_terminal_tab":
          if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
          if (!state.isPageVisible) state.callbacks.openTerminalPage?.();
          if (state.shortcutsConfig.newTabAction === "quick_launch") {
            if (!state.quickLaunchOpen) {
              actions.openQuickLaunch(null, dom.quickLaunchBtn || dom.newShellBtn, { newWorkspace: true });
            }
          } else {
            if (state.quickLaunchOpen) actions.closeQuickLaunch(false);
            void actions.createShellSession(void 0, { newWorkspace: true });
          }
          return;
        case "quick_launch":
          if (state.jumpPaletteOpen) actions.closeJumpPalette(false);
          if (!state.isPageVisible) state.callbacks.openTerminalPage?.();
          if (!state.quickLaunchOpen) {
            actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.quickLaunchBtn || dom.newShellBtn);
          }
          return;
        case "clear_terminal": {
          if (!state.isPageVisible || state.quickLaunchOpen || state.jumpPaletteOpen) return;
          const targetId = opts.sourceSessionId || (actions.isMultiPane() ? state.slotSessionIds[state.zoomedSlotIndex !== null ? state.zoomedSlotIndex : state.focusedSlotIndex] ?? state.activeSessionId : state.activeSessionId ?? state.slotSessionIds[0] ?? null);
          if (actions.isNativeRendererActive?.()) {
            const slotIdx = targetId ? state.slotSessionIds.indexOf(targetId) : -1;
            actions.sendNativeTerminalAction({
              slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: targetId ?? void 0,
              action: "clear"
            });
            return;
          }
          const tab = targetId ? state.tabs.get(targetId) : null;
          tab?.term?.clear();
          actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
          return;
        }
        case "toggle_zoom": {
          if (!state.isPageVisible || !actions.isMultiPane()) return;
          const slotIdx = opts.sourceSessionId ? state.slotSessionIds.indexOf(opts.sourceSessionId) : state.focusedSlotIndex;
          actions.toggleZoomForSlot(slotIdx >= 0 ? slotIdx : state.focusedSlotIndex);
          return;
        }
        case "split_right":
          actions.splitTerminal("right");
          return;
        case "split_down":
          actions.splitTerminal("down");
          return;
        case "zoom_in":
          if (!state.isPageVisible) return;
          applyTerminalFontSize(state.currentTermFontSize + 1, { broadcast: true, announce: true });
          if (actions.isNativeRendererActive?.()) {
            actions.sendNativeTerminalAction({
              slotId: actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: actions.getFocusedSessionIdForPreview() ?? void 0,
              action: "zoom_in",
              fontSize: state.currentTermFontSize
            });
          }
          return;
        case "zoom_out":
          if (!state.isPageVisible) return;
          applyTerminalFontSize(state.currentTermFontSize - 1, { broadcast: true, announce: true });
          if (actions.isNativeRendererActive?.()) {
            actions.sendNativeTerminalAction({
              slotId: actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: actions.getFocusedSessionIdForPreview() ?? void 0,
              action: "zoom_out",
              fontSize: state.currentTermFontSize
            });
          }
          return;
        case "zoom_reset":
          if (!state.isPageVisible) return;
          applyTerminalFontSize(TERMINAL_FONT_SIZE_DEFAULT, { broadcast: true, announce: true });
          if (actions.isNativeRendererActive?.()) {
            actions.sendNativeTerminalAction({
              slotId: actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: actions.getFocusedSessionIdForPreview() ?? void 0,
              action: "zoom_reset",
              fontSize: state.currentTermFontSize
            });
          }
          return;
        case "prev_tab":
          cycleTerminalTab(-1);
          return;
        case "next_tab":
          cycleTerminalTab(1);
          return;
      }
    }
    function setShortcutsConfig(rawConfig) {
      state.shortcutsConfig = sanitizeShortcutsConfig(rawConfig, state.isMac);
      syncShortcutTooltips();
      actions.scheduleNativeLayoutSync?.({ immediate: true });
    }
    function handleShortcutAction(action, opts) {
      if (document.querySelector("dialog[open]")) return;
      if (state.previewController?.isLightboxOpen()) {
        if (action === "zoom_in") {
          state.previewController.zoomLightbox("in");
        } else if (action === "zoom_out") {
          state.previewController.zoomLightbox("out");
        } else if (action === "zoom_reset") {
          state.previewController.zoomLightbox("reset");
        }
        return;
      }
      if (action === "find") {
        if (state.isPageVisible && actions.isNativeRendererActive?.() && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
          actions.sendNativeTerminalAction({
            slotId: actions.getFocusedNativeSlotId() ?? void 0,
            sessionId: actions.getFocusedSessionIdForPreview() ?? void 0,
            action: "find"
          });
        }
        return;
      }
      const parsedDir = opts?.dir === "left" || opts?.dir === "right" || opts?.dir === "up" || opts?.dir === "down" ? opts.dir : void 0;
      if (action === "new_terminal_tab" || action === "quick_launch" || action === "jump_palette" || action === "clear_terminal" || action === "toggle_zoom" || action === "split_right" || action === "split_down" || action === "zoom_in" || action === "zoom_out" || action === "zoom_reset" || action === "prev_tab" || action === "next_tab" || action === "switch_tab_n" || action === "focus_pane_dir") {
        executeShortcutAction(action, { tabIndex: opts?.tabIndex, dir: parsedDir });
      }
    }
    actions.setBanner = setBanner;
    actions.emitBadgeUpdate = emitBadgeUpdate;
    actions.requestGuestFrameFocus = requestGuestFrameFocus;
    actions.uploadImeTrace = uploadImeTrace;
    actions.flushImeTrace = flushImeTrace;
    actions.focusTerminalEntry = focusTerminalEntry;
    registerImeTraceFlushHandler((reason) => flushImeTrace(reason || "manual", true));
    actions.syncShortcutTooltips = syncShortcutTooltips;
    actions.finishStuckTerminalSelection = finishStuckTerminalSelection;
    actions.applyTerminalFontSize = applyTerminalFontSize;
    actions.executeShortcutAction = executeShortcutAction;
    actions.switchToTabByNumber = switchToTabByNumber;
    actions.cycleTerminalTab = cycleTerminalTab;
    registerHostsController(ctx);
    registerTitlesController(ctx);
    registerNativeBridge(ctx);
    registerFpsHud(ctx);
    registerGeometry(ctx);
    registerProxyPopover(ctx);
    registerWsController(ctx);
    registerGrid(ctx);
    registerTabBar(ctx);
    registerQuickLaunch(ctx);
    registerJumpPalette(ctx);
    registerSessions(ctx);
    registerSnapshotController(ctx);
    actions.buildLayoutMenu();
    document.addEventListener("pointerdown", (ev) => {
      const target = ev.target instanceof Node ? ev.target : null;
      if (state.layoutMenuOpen && (!target || !dom.layoutSwitcherEl?.contains(target))) {
        actions.closeLayoutMenu(false);
      }
      if (state.newShellMenuOpen && (!target || !dom.newShellSwitcherEl?.contains(target))) {
        actions.closeNewShellMenu(false);
      }
      if (state.quickLaunchOpen && actions.isQlModelPickerOpen() && target) {
        if (!dom.qlModelPickerWrap?.contains(target) && !dom.qlModelLabel?.contains(target)) {
          actions.closeQlModelPicker(false);
        }
      }
    });
    document.addEventListener("keydown", (ev) => {
      if (state.isPageVisible && !ev.defaultPrevented && ev.metaKey && ev.altKey && ev.shiftKey && !ev.ctrlKey && ev.code === "KeyI") {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) {
          void flushImeTrace("shortcut", true);
        }
        return;
      }
      if (state.isPageVisible && !ev.defaultPrevented && isToggleFpsHudShortcut(ev, state.isMac)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) {
          actions.toggleTerminalFpsHud?.({ notifyHost: true });
        }
        return;
      }
      const lowerKey = ev.key.toLowerCase();
      if (!ev.defaultPrevented && ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.code === "KeyW" || lowerKey === "w")) {
        if (ev.repeat) {
          if (document.querySelector("dialog[open]") || state.previewController?.isLightboxOpen() || state.previewController?.isFullscreenOpen?.() || state.jumpPaletteOpen || state.quickLaunchOpen || state.isPageVisible && state.sessionsOrder.length > 0) {
            ev.preventDefault();
            ev.stopPropagation();
          }
          return;
        }
        if (actions.closeTopOpenGuestDialog() || actions.closeTransientOverlay() || actions.closeFocusedSession()) {
          ev.preventDefault();
          ev.stopPropagation();
        }
        return;
      }
      if (ev.isComposing || ev.keyCode === 229) return;
      if (state.jumpPaletteOpen && !ev.defaultPrevented && !ev.metaKey && !ev.altKey) {
        if (ev.key === "ArrowDown" || ev.ctrlKey && lowerKey === "n") {
          ev.preventDefault();
          ev.stopPropagation();
          actions.setJumpActiveIndex(state.jumpActiveIndex + 1, true);
          return;
        }
        if (ev.key === "ArrowUp" || ev.ctrlKey && lowerKey === "p") {
          ev.preventDefault();
          ev.stopPropagation();
          actions.setJumpActiveIndex(state.jumpActiveIndex - 1, true);
          return;
        }
        if (ev.key === "Enter" && !ev.ctrlKey) {
          if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute("data-jp-filter")) {
            return;
          }
          ev.preventDefault();
          ev.stopPropagation();
          const picked = state.jumpRenderedEntries[state.jumpActiveIndex] ?? state.jumpRenderedEntries[0];
          actions.activateJumpEntry(picked);
          return;
        }
      }
      if (ev.key === "Escape") {
        if (document.querySelector("dialog[open]")) {
          return;
        }
        if (state.previewController?.isFindOpen?.()) {
          ev.preventDefault();
          ev.stopPropagation();
          state.previewController.closeFind?.(true);
          return;
        }
        if (state.previewController?.isFullscreenOpen?.()) {
          ev.preventDefault();
          ev.stopPropagation();
          state.previewController.closeFullscreen?.(true);
          return;
        }
        if (state.previewController?.isLightboxOpen()) {
          ev.preventDefault();
          ev.stopPropagation();
          state.previewController.closeLightbox(true);
          return;
        }
        if (state.jumpPaletteOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeJumpPalette(true);
          return;
        }
        if (state.quickLaunchOpen && actions.isQlModelPickerOpen()) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeQlModelPicker(true);
          return;
        }
        if (state.quickLaunchOpen && actions.isQlRemoteDirPickerOpen()) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeQlRemoteDirPicker(true);
          return;
        }
        if (state.quickLaunchOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeQuickLaunch(true);
          return;
        }
        if (state.proxyPopoverOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeProxyPopover(true);
          return;
        }
        if (state.layoutMenuOpen) {
          ev.preventDefault();
          actions.closeLayoutMenu(true);
          return;
        }
        if (state.newShellMenuOpen) {
          ev.preventDefault();
          ev.stopPropagation();
          actions.closeNewShellMenu(true);
          return;
        }
        if (state.isPageVisible && actions.isMultiPane() && state.sessionsOrder.length > 0 && state.zoomedSlotIndex === null) {
          const focusedNode = state.slotNodes[state.focusedSlotIndex];
          const focusedSid = state.slotSessionIds[state.focusedSlotIndex] ?? null;
          const targetEl = ev.target instanceof Element ? ev.target : document.activeElement;
          if (!focusedSid && focusedNode && targetEl instanceof Element && focusedNode.emptyEl.contains(targetEl)) {
            ev.preventDefault();
            ev.stopPropagation();
            actions.collapseEmptySlot(state.focusedSlotIndex);
            return;
          }
        }
      }
      if (ev.defaultPrevented || state.remoteMode || document.querySelector("dialog[open]")) {
        return;
      }
      if (state.previewController?.isFullscreenOpen?.()) {
        const matchedAction2 = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
        if (matchPaneDirectionShortcut(ev, state.isMac) !== null || matchTabNumberShortcut(ev, state.isMac) !== null || matchedAction2 !== null) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        return;
      }
      if (state.previewController?.isLightboxOpen()) {
        const matchedAction2 = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
        if (matchedAction2 === "zoom_in" || matchedAction2 === "zoom_out" || matchedAction2 === "zoom_reset") {
          ev.preventDefault();
          ev.stopPropagation();
          if (!ev.repeat) {
            state.previewController.zoomLightbox(
              matchedAction2 === "zoom_in" ? "in" : matchedAction2 === "zoom_out" ? "out" : "reset"
            );
          }
          return;
        }
        if (matchPaneDirectionShortcut(ev, state.isMac) !== null || matchTabNumberShortcut(ev, state.isMac) !== null || matchedAction2 !== null) {
          ev.preventDefault();
          ev.stopPropagation();
          return;
        }
        return;
      }
      const paneDir = matchPaneDirectionShortcut(ev, state.isMac);
      if (paneDir !== null && !isNonXtermEditableElement(document.activeElement)) {
        if (state.isPageVisible && actions.isMultiPane() && state.zoomedSlotIndex === null) {
          ev.preventDefault();
          ev.stopPropagation();
          if (!ev.repeat) actions.focusPaneInDirection(paneDir);
          return;
        }
      }
      if (state.isMac && state.isPageVisible && actions.isNativeRendererActive() && !state.quickLaunchOpen && !state.jumpPaletteOpen && !isNonXtermEditableElement(document.activeElement) && ev.metaKey && !ev.ctrlKey && !ev.altKey && !ev.shiftKey && (ev.code === "KeyF" || lowerKey === "f")) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) {
          actions.sendNativeTerminalAction({
            slotId: actions.getFocusedNativeSlotId() ?? void 0,
            sessionId: actions.getFocusedSessionIdForPreview() ?? void 0,
            action: "find"
          });
        }
        return;
      }
      const matchedAction = matchShortcutAction(ev, state.shortcutsConfig, state.isMac);
      if (matchedAction) {
        if (matchedAction === "jump_palette") {
          ev.preventDefault();
          ev.stopPropagation();
          if (!ev.repeat) executeShortcutAction("jump_palette");
          return;
        }
        if (isNonXtermEditableElement(document.activeElement)) {
          return;
        }
        if (matchedAction === "clear_terminal" && (!state.isPageVisible || state.quickLaunchOpen || state.jumpPaletteOpen)) {
          return;
        }
        if (matchedAction === "toggle_zoom" && (!state.isPageVisible || !actions.isMultiPane() || state.quickLaunchOpen || state.jumpPaletteOpen)) {
          return;
        }
        if ((matchedAction === "split_right" || matchedAction === "split_down" || matchedAction === "zoom_in" || matchedAction === "zoom_out" || matchedAction === "zoom_reset") && !state.isPageVisible) {
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) executeShortcutAction(matchedAction);
        return;
      }
      const tabNum = matchTabNumberShortcut(ev, state.isMac);
      if (tabNum !== null && !isNonXtermEditableElement(document.activeElement)) {
        ev.preventDefault();
        ev.stopPropagation();
        if (!ev.repeat) switchToTabByNumber(tabNum);
      }
    });
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => {
        if (state.isPageVisible && !actions.isGeometrySuspended()) actions.scheduleFitVisible();
      });
      ro.observe(stageEl);
    }
    window.addEventListener("resize", () => {
      if (state.proxyPopoverOpen) actions.closeProxyPopover(false);
      if (state.isPageVisible) actions.scheduleFitVisible();
    });
    const fitVisibleAfterFonts = () => {
      if (!state.isPageVisible) return;
      requestAnimationFrame(() => actions.fitVisibleTabs(false, true));
    };
    if (document.fonts) {
      void document.fonts.ready.then(fitVisibleAfterFonts);
      document.fonts.addEventListener?.("loadingdone", fitVisibleAfterFonts);
    }
    dom.quickLaunchBtn?.addEventListener("click", () => {
      actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.quickLaunchBtn);
    });
    dom.newShellBtn?.addEventListener("click", (ev) => {
      if (actions.isMultiHostAvailable()) {
        ev.stopPropagation();
        if (state.newShellMenuOpen) actions.closeNewShellMenu(false);
        else actions.openNewShellMenu();
        return;
      }
      void actions.createShellSession(void 0, { newWorkspace: true });
    });
    dom.emptyNewShellBtn?.addEventListener("click", () => void actions.createShellSession(void 0, { newWorkspace: true }));
    dom.emptyLauncherBtn?.addEventListener("click", () => {
      actions.openQuickLaunch(null, dom.emptyLauncherBtn, { newWorkspace: true });
    });
    dom.emptyRestoreBtn?.addEventListener("click", () => {
      void actions.restoreWorkspaceSnapshot({ auto: false });
    });
    dom.restartBtn?.addEventListener("click", () => {
      if (state.activeSessionId) void actions.restartSession(state.activeSessionId, dom.restartBtn);
    });
    dom.clearBtn?.addEventListener("click", () => {
      const tab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
      if (actions.isNativeRendererActive()) {
        const slotIdx = tab ? state.slotSessionIds.indexOf(tab.id) : -1;
        actions.sendNativeTerminalAction({
          slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
          sessionId: tab?.id ?? void 0,
          action: "clear"
        });
        focusTerminalEntry(tab);
        return;
      }
      tab?.term?.clear();
      actions.syncScrollToBottomButton(tab, { clearNewOutput: true });
      focusTerminalEntry(tab);
    });
    dom.closeBtn?.addEventListener("click", () => {
      if (state.activeSessionId) void actions.closeSession(state.activeSessionId);
    });
    if (dom.workspaceBodyEl) {
      state.previewController = createTerminalPreviewController({
        root,
        workspaceBodyEl: dom.workspaceBodyEl,
        stageEl,
        toggleBtn: dom.filesBtn,
        getApi: () => state.api,
        notify: (message, kind) => state.notify(message, kind),
        isPageVisible: () => state.isPageVisible,
        isRemoteMode: () => state.remoteMode,
        isQuickLaunchOpen: () => state.quickLaunchOpen || state.jumpPaletteOpen,
        isSlotDragging: () => state.draggingSlotIndex !== null,
        hasSessions: () => state.sessionsOrder.length > 0,
        getFocusedSessionId: actions.getFocusedSessionIdForPreview,
        getFocusedSessionCwd: () => {
          const targetId = actions.getFocusedSessionIdForPreview();
          return targetId ? state.tabs.get(targetId)?.session.cwd ?? null : null;
        },
        getFocusedSessionHostId: () => {
          const targetId = actions.getFocusedSessionIdForPreview();
          return targetId ? state.tabs.get(targetId)?.hostId ?? LOCAL_HOST_ID : LOCAL_HOST_ID;
        },
        getSessionHostId: (sessionId) => {
          if (!sessionId) return LOCAL_HOST_ID;
          const tab = state.tabs.get(sessionId);
          return tab ? tab.hostId : normalizeHostId(LOCAL_HOST_ID);
        },
        getRemoteSessionId: (sessionId) => {
          if (!sessionId) return null;
          const tab = state.tabs.get(sessionId);
          return tab ? tab.remoteSessionId : sessionId;
        },
        getHostLabel: (hostId) => actions.getHostLabel(hostId),
        getCompactHostLabel: (hostId) => actions.getCompactHostLabel(hostId),
        getHostBadgeTitle: (hostId) => actions.getHostBadgeTitle(hostId),
        isMultiHost: () => actions.isMultiHostAvailable(),
        apiPathForHost: (hostId, path) => apiPathForHost(hostId, path),
        focusSlotElement: (target) => {
          if (!(target instanceof Element)) return;
          const slotEl = target.closest(".term-slot");
          if (!slotEl) return;
          const idx = Number(slotEl.dataset.slotIndex);
          if (Number.isInteger(idx) && idx >= 0 && idx < actions.slotCount()) {
            actions.focusSlot(idx, false);
          }
        },
        insertInputToFocused: (data) => {
          if (!data) return false;
          const targetId = actions.getFocusedSessionIdForPreview();
          const tab = targetId ? state.tabs.get(targetId) : null;
          if (!tab || tab.disposed || tab.session.status !== "running") return false;
          if (actions.isNativeRendererActive()) {
            const slotIdx = state.slotSessionIds.indexOf(tab.id);
            return actions.sendNativeTerminalAction({
              slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: tab.id,
              action: "input",
              data
            });
          }
          if (actions.flushPendingInput(tab) && actions.sendWsJson(tab, { type: "input", data })) {
            return true;
          }
          if (tab.pendingInputOverflow) return false;
          const byteLen = utf8ByteLength(data);
          if (tab.pendingInput.length < 64 && tab.pendingInputBytes + byteLen <= 16384) {
            tab.pendingInput.push(data);
            tab.pendingInputBytes += byteLen;
            return true;
          }
          return false;
        },
        pasteTextToFocused: (data) => {
          if (!data) return false;
          const targetId = actions.getFocusedSessionIdForPreview();
          const tab = targetId ? state.tabs.get(targetId) : null;
          if (!tab || tab.disposed || tab.session.status !== "running") return false;
          if (actions.isNativeRendererActive()) {
            const slotIdx = state.slotSessionIds.indexOf(tab.id);
            return actions.sendNativeTerminalAction({
              slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
              sessionId: tab.id,
              action: "paste_text",
              data
            });
          }
          if (tab.term && typeof tab.term.paste === "function") {
            tab.term.paste(data);
            return true;
          }
          if (actions.flushPendingInput(tab) && actions.sendWsJson(tab, { type: "input", data })) {
            return true;
          }
          if (tab.pendingInputOverflow) return false;
          const byteLen = utf8ByteLength(data);
          if (tab.pendingInput.length < 64 && tab.pendingInputBytes + byteLen <= 16384) {
            tab.pendingInput.push(data);
            tab.pendingInputBytes += byteLen;
            return true;
          }
          return false;
        },
        focusActiveTerminal: () => {
          const targetId = actions.getFocusedSessionIdForPreview();
          const tab = targetId ? state.tabs.get(targetId) : null;
          if (!tab || tab.disposed) return;
          if (actions.isNativeRendererActive()) {
            focusTerminalEntry(tab);
            return;
          }
          requestGuestFrameFocus();
          const activeEl = document.activeElement;
          if (activeEl instanceof HTMLTextAreaElement && activeEl.classList.contains("xterm-helper-textarea") && tab.paneEl.contains(activeEl)) {
            return;
          }
          focusTerminalEntry(tab);
        },
        scrollFocusedToBottom: actions.scrollFocusedToBottomForPreview,
        onDrawerGeometryStart: (pinBottom = false) => {
          actions.captureDisplayedBottomState(pinBottom);
          actions.scheduleNativeLayoutSync({ immediate: true });
        },
        onDrawerGeometryChange: (forceResize, pinBottom = false) => {
          if (!state.isPageVisible) return;
          if (actions.isNativeRendererActive()) {
            actions.scheduleNativeLayoutSync({ immediate: true });
            return;
          }
          actions.applyPostGeometryPinAndFit(forceResize, pinBottom);
          actions.scheduleNativeLayoutSync({ immediate: true });
        },
        isNativeRendererActive: () => actions.isNativeRendererActive(),
        showNativePastePeek: (payload) => {
          if (!actions.isNativeRendererActive()) return false;
          const slotIdx = payload.sessionId ? state.slotSessionIds.indexOf(payload.sessionId) : -1;
          return actions.sendNativeTerminalAction({
            slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
            sessionId: payload.sessionId ?? void 0,
            action: "show_paste_peek",
            pastePeek: {
              peekId: payload.peekId,
              imageBase64: payload.imageBase64,
              title: payload.title,
              meta: payload.meta,
              isDark: payload.isDark
            }
          });
        },
        dismissNativePastePeek: (sessionId) => {
          if (!actions.isNativeRendererActive()) return;
          const slotIdx = sessionId ? state.slotSessionIds.indexOf(sessionId) : -1;
          actions.sendNativeTerminalAction({
            slotId: slotIdx >= 0 ? `slot-${slotIdx}` : actions.getFocusedNativeSlotId() ?? void 0,
            sessionId: sessionId ?? void 0,
            action: "dismiss_paste_peek"
          });
        }
      });
    }
    function syncRemoteUi() {
      if (dom.jumpBtn) dom.jumpBtn.disabled = state.remoteMode;
      if (dom.quickLaunchBtn) dom.quickLaunchBtn.disabled = state.remoteMode || state.restoringSnapshot;
      if (dom.newShellBtn) dom.newShellBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
      if (dom.emptyNewShellBtn) dom.emptyNewShellBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
      if (dom.emptyLauncherBtn) dom.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
      if (dom.filesBtn) dom.filesBtn.disabled = state.remoteMode;
      for (const node of state.slotNodes) {
        node.emptyNewBtn.disabled = state.remoteMode || state.creatingShell || state.restoringSnapshot;
        node.emptyLauncherBtn.disabled = state.remoteMode || state.restoringSnapshot;
      }
      actions.renderEmptyState();
      state.previewController?.syncRemoteMode(state.remoteMode);
      if (state.remoteMode) {
        actions.cancelInlineRename(false);
        actions.closeQuickLaunch(false);
        actions.closeJumpPalette(false);
        actions.closeProxyPopover(false);
        actions.closeNewShellMenu(false);
        actions.hideAttentionToast();
        setBanner("内置终端仅在本机可用；远程工作区请从启动器复制命令在本机运行。", "error");
      } else if (dom.statusBannerEl?.textContent?.includes("内置终端仅在本机可用")) {
        setBanner("");
      }
    }
    syncShortcutTooltips();
    window.modelcatTerminal = {
      configure(call, toast, opts = {}) {
        state.api = call;
        if (typeof toast === "function") state.notify = toast;
        state.callbacks = opts || {};
        actions.syncPolling();
        if (!state.remoteMode) {
          void actions.syncSessionsFromServer();
        }
      },
      setRemoteMode(isRemote) {
        const next = state.isSshHost ? false : Boolean(isRemote);
        if (next === state.remoteMode) return;
        state.remoteMode = next;
        syncRemoteUi();
        actions.reconcileNativeRendererMode();
        actions.syncPolling();
        actions.syncTabStreams();
      },
      setHostsRoster(hosts, activeHostId, hostsLoaded) {
        actions.setHostsRoster(hosts, activeHostId, hostsLoaded);
      },
      attachSession: actions.attachSession,
      closeTopOpenGuestDialog: actions.closeTopOpenGuestDialog,
      wasCloseShortcutRecentlyHandled() {
        return performance.now() - state.lastCloseShortcutAt < CLOSE_SHORTCUT_DEDUP_MS;
      },
      closeFocusedSession: actions.closeFocusedSession,
      closeTransientOverlay: actions.closeTransientOverlay,
      openJumpPalette: () => actions.openJumpPalette(),
      toggleJumpPalette: () => actions.toggleJumpPalette(),
      releasePointerSelection: finishStuckTerminalSelection,
      setShortcutsConfig,
      setTerminalDefaultProxy,
      setFontSize: (size, opts) => applyTerminalFontSize(size, { broadcast: opts?.broadcast ?? false, announce: false }),
      handleShortcutAction,
      focusActive() {
        if (!state.isPageVisible) return;
        const targetId = actions.getFocusedSessionIdForPreview();
        const tab = targetId ? state.tabs.get(targetId) : null;
        focusTerminalEntry(tab);
      },
      estimateSize: (targetSlotIndex) => actions.estimateSize(typeof targetSlotIndex === "number" ? targetSlotIndex : void 0),
      applyTheme: applyThemeToAll,
      sync: actions.syncSessionsFromServer,
      isVisible() {
        return state.isPageVisible;
      },
      isNativeRendererActive() {
        return actions.isNativeRendererActive();
      },
      setNativeTerminalCapability(supported, rendererPref, showFpsHud) {
        actions.setNativeTerminalCapability(supported, rendererPref, showFpsHud);
      },
      setNativeRendererPreference(pref, opts) {
        actions.setNativeRendererPreference(pref, opts);
      },
      setTerminalFpsHudEnabled(enabled) {
        actions.setTerminalFpsHudEnabled(enabled);
      },
      handleNativeTerminalEvent(event) {
        actions.handleNativeTerminalEvent(event);
      },
      syncNativeLayout(opts) {
        actions.scheduleNativeLayoutSync(opts);
      },
      onShow() {
        state.isPageVisible = true;
        actions.syncPolling();
        syncRemoteUi();
        if (state.remoteMode) return;
        actions.reconcileStageLayout();
        actions.syncAttentionToastPlacement();
        actions.dismissAttentionToastIfDisplayed();
        actions.syncTabStreams();
        actions.scheduleNativeLayoutSync({ immediate: true, force: true });
        actions.syncWebFpsHud?.();
        const currentTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        if (currentTab && !currentTab.disconnected && dom.statusBannerEl?.dataset.tone === "error") {
          setBanner("");
        }
        if (actions.displayedSessionIds().length > 0) {
          requestAnimationFrame(() => {
            actions.fitVisibleTabs(true, true);
          });
        }
        if (state.hasSyncedFromServer && !state.hasAttemptedAutoRestore && !state.restoringSnapshot) {
          actions.maybeAutoRestoreWorkspaceSnapshot?.();
        }
        void actions.syncSessionsFromServer().then(() => {
          if (state.isPageVisible && state.activeSessionId && !state.quickLaunchOpen && !state.jumpPaletteOpen) {
            focusTerminalEntry(state.tabs.get(state.activeSessionId));
          }
        });
      },
      onHide() {
        finishStuckTerminalSelection();
        cancelActiveSplitterDrag();
        state.isPageVisible = false;
        actions.syncAttentionToastPlacement();
        state.previewController?.onWorkspaceHide();
        actions.scheduleNativeLayoutSync({ immediate: true });
        actions.syncWebFpsHud?.();
        actions.closeQuickLaunch(false);
        actions.closeJumpPalette(false);
        actions.closeProxyPopover(false);
        actions.closeNewShellMenu(false);
        actions.closeLayoutMenu(false);
        actions.cancelInlineRename(false);
        const activeTab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLElement && root.contains(activeEl)) {
          activeTab?.term?.blur?.();
          for (const tab of state.tabs.values()) {
            if (tab !== activeTab) tab.term?.blur?.();
          }
          if (document.activeElement instanceof HTMLElement && root.contains(document.activeElement)) {
            document.activeElement.blur();
          }
        } else {
          activeTab?.term?.blur?.();
          for (const tab of state.tabs.values()) {
            if (tab !== activeTab) tab.term?.blur?.();
          }
        }
        actions.syncPolling();
        actions.syncTabStreams();
      }
    };
  }

  // terminal.ts
  initTerminal();
})();
