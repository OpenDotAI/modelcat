// Generated from apps/seller/web-src/ — DO NOT EDIT DIRECTLY.

"use strict";
(() => {
  // desktop/dom.ts
  var byId = (id) => document.getElementById(id);
  var invoke = (command, args) => {
    const tauri = window.__TAURI__;
    if (!tauri?.core?.invoke) {
      return Promise.reject(new Error("Tauri runtime unavailable"));
    }
    return tauri.core.invoke(command, args);
  };
  var navigation = window.modelcatNavigation;
  var status = byId("status");
  var toggle = byId("stop-on-exit");
  var guest = byId("workspace-frame");
  var dockingOverlay = byId("docking-overlay");
  var params = new URLSearchParams(location.search);
  var stage = document.querySelector(".desktop-stage");
  function isHostEditableElement(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
  }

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
  var SHORTCUT_ACTION_META = [
    {
      id: "new_terminal_tab",
      label: "新建终端标签页",
      description: "按上方偏好新建 Shell 终端或打开 AI 工具启动面板"
    },
    {
      id: "quick_launch",
      label: "终端内启动 AI 工具",
      description: "打开 AI 工具快捷启动面板"
    },
    {
      id: "jump_palette",
      label: "速跳与状态筛选",
      description: "打开终端速跳面板并按状态快速切换会话"
    },
    {
      id: "clear_terminal",
      label: "清空终端屏幕",
      description: "清空当前聚焦终端的屏幕输出"
    },
    {
      id: "toggle_zoom",
      label: "放大或还原当前窗格",
      description: "在分屏模式下放大当前窗格或恢复网格布局"
    },
    {
      id: "split_right",
      label: "向右分栏",
      description: "扩展为左右分栏并聚焦右侧新窗格"
    },
    {
      id: "split_down",
      label: "向下分栏",
      description: "扩展为上下分栏并聚焦下方新窗格"
    },
    {
      id: "zoom_in",
      label: "放大终端字号",
      description: "增大所有终端窗格的显示字号（10 至 22 像素）"
    },
    {
      id: "zoom_out",
      label: "缩小终端字号",
      description: "减小所有终端窗格的显示字号（10 至 22 像素）"
    },
    {
      id: "zoom_reset",
      label: "重置终端字号",
      description: "恢复终端默认显示字号（13 像素）"
    },
    {
      id: "prev_tab",
      label: "上一个终端标签页",
      description: "切换到前一个已打开的终端会话"
    },
    {
      id: "next_tab",
      label: "下一个终端标签页",
      description: "切换到下一个已打开的终端会话"
    }
  ];
  var BUILTIN_SHORTCUT_META = [
    {
      id: "close_pane",
      label: "关闭弹窗或当前窗格",
      description: "依次关闭弹窗、浮层、当前终端窗格，无窗格时隐藏窗口",
      macKeys: ["⌘", "W"],
      otherKeys: ["Ctrl", "W"]
    },
    {
      id: "switch_tab_n",
      label: "切换到第 1–9 个标签页",
      description: "直接聚焦对应序号的终端会话",
      macKeys: ["⌘", "1–9"],
      otherKeys: ["Ctrl", "1–9"]
    },
    {
      id: "focus_pane_dir",
      label: "按方向切换窗格焦点",
      description: "在分屏网格中向左右或上下移动当前聚焦窗格",
      macKeys: ["⌘", "⌥", "←/→/↑/↓"],
      otherKeys: ["Ctrl", "Alt", "←/→/↑/↓"]
    }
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
  function cloneShortcutsConfig(config) {
    return {
      version: 1,
      newTabAction: config.newTabAction,
      bindings: {
        new_terminal_tab: { ...config.bindings.new_terminal_tab },
        quick_launch: { ...config.bindings.quick_launch },
        jump_palette: { ...config.bindings.jump_palette },
        clear_terminal: { ...config.bindings.clear_terminal },
        toggle_zoom: { ...config.bindings.toggle_zoom },
        split_right: { ...config.bindings.split_right },
        split_down: { ...config.bindings.split_down },
        zoom_in: { ...config.bindings.zoom_in },
        zoom_out: { ...config.bindings.zoom_out },
        zoom_reset: { ...config.bindings.zoom_reset },
        prev_tab: { ...config.bindings.prev_tab },
        next_tab: { ...config.bindings.next_tab }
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
  function bindingFromKeyboardEvent(ev, isMac = isMacPlatform()) {
    const key = normalizeEventKey(ev);
    if (!key) return null;
    if (isMac) {
      return {
        mod: Boolean(ev.metaKey),
        ctrl: Boolean(ev.ctrlKey),
        alt: Boolean(ev.altKey),
        shift: Boolean(ev.shiftKey),
        key
      };
    }
    return {
      mod: Boolean(ev.ctrlKey),
      ctrl: false,
      alt: Boolean(ev.altKey),
      shift: Boolean(ev.shiftKey),
      key
    };
  }
  function bindingsEqual(a, b) {
    return a.mod === b.mod && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.key === b.key;
  }
  function isBindingDefault(actionId, binding, isMac = isMacPlatform()) {
    return bindingsEqual(binding, getDefaultBinding(actionId, isMac));
  }
  function isConfigDefault(config, isMac = isMacPlatform()) {
    if (config.newTabAction !== "shell") return false;
    for (const id of SHORTCUT_ACTION_IDS) {
      if (!isBindingDefault(id, config.bindings[id], isMac)) {
        return false;
      }
    }
    return true;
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
  function findShortcutConflict(config, targetActionId, candidate) {
    for (const meta of SHORTCUT_ACTION_META) {
      if (meta.id === targetActionId) continue;
      if (bindingsEqual(config.bindings[meta.id], candidate)) {
        return meta;
      }
    }
    return null;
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
  function saveShortcutsConfig(config) {
    try {
      localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(config));
    } catch {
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

  // desktop/state.ts
  var desktopState = {
    guestOrigin: "",
    guestReady: false,
    guestLoadTimer: 0,
    runtimeHealth: void 0,
    targetMode: "local_host",
    targetInfo: null,
    switchingTarget: false,
    bootFailed: false,
    directory: "",
    verified: false,
    ready: false,
    running: false,
    busy: true,
    opening: false,
    starting: false,
    stageTimer: void 0,
    stageShownAt: -Infinity,
    stopping: false,
    startFailed: false,
    handingOff: false,
    allowArrivalMotion: false,
    workspaceArrival: void 0,
    verifying: false,
    verificationFailed: false,
    verificationInterrupted: false,
    savedStopOnExit: true,
    savedAppearance: "system",
    savedKeepInMenuBar: true,
    sshHosts: [],
    sshAliases: [],
    activeSshHost: null,
    sshSwitchError: null,
    sshBusy: false,
    sshMenuOpen: false,
    hostWorkspaceConfig: null
  };
  var isLegacyVm = () => desktopState.targetMode === "legacy_vm";
  var isLocalHost = () => desktopState.targetMode === "local_host";
  function usesGuest(destination) {
    const meta = navigation.pageFor(destination);
    if (!meta) return false;
    return desktopState.running && !desktopState.stopping && (destination === "overview" || !meta.host);
  }
  function resetDesktopViewportScroll() {
    const stageEl = document.querySelector(".desktop-stage");
    if (stageEl && stageEl.scrollTop !== 0) {
      stageEl.scrollTop = 0;
    }
    if (window.scrollX !== 0 || window.scrollY !== 0) {
      window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollTop !== 0) {
      document.documentElement.scrollTop = 0;
    }
  }

  // desktop/menu-bar.ts
  var generalTitle = byId("host-general-title");
  var menuBarRow = byId("menu-bar-row");
  var menuBarToggle = byId("keep-in-menu-bar");
  var menuBarError = byId("menu-bar-error");
  var menuBarSupported = false;
  var menuBarEgressActive = false;
  var lastSentMenuBarStatusKey = "";
  var menuBarTerminalCounts = {
    count: 0,
    blockedCount: 0,
    workingCount: 0,
    doneCount: 0
  };
  function syncMenuBarStatus() {
    if (!menuBarSupported || !window.__TAURI__?.core?.invoke) return;
    const ssh = desktopState.activeSshHost;
    const running = ssh ? !ssh.disconnected : Boolean(desktopState.running && !desktopState.bootFailed && !desktopState.stopping);
    const sshHostName = ssh ? ssh.name : null;
    const remoteLabel = !ssh && desktopState.targetMode === "remote_vps" ? desktopState.targetInfo?.remote_label?.trim() || "远程 VPS" : null;
    const payload = {
      running,
      ssh_host_name: sshHostName,
      remote_label: remoteLabel,
      terminal_count: menuBarTerminalCounts.count,
      terminal_blocked_count: menuBarTerminalCounts.blockedCount,
      terminal_working_count: menuBarTerminalCounts.workingCount,
      terminal_done_count: menuBarTerminalCounts.doneCount,
      egress_active: menuBarEgressActive
    };
    const key = JSON.stringify(payload);
    if (key === lastSentMenuBarStatusKey) return;
    lastSentMenuBarStatusKey = key;
    void invoke("desktop_update_menu_bar_status", { status: payload }).catch(() => {
    });
  }
  function updateMenuBarTerminalCounts(opts) {
    menuBarTerminalCounts.count = Math.max(0, Number(opts.count || 0) || 0);
    menuBarTerminalCounts.blockedCount = Math.max(0, Number(opts.blockedCount || 0) || 0);
    menuBarTerminalCounts.workingCount = Math.max(0, Number(opts.workingCount || 0) || 0);
    menuBarTerminalCounts.doneCount = Math.max(0, Number(opts.doneCount || 0) || 0);
    syncMenuBarStatus();
  }
  function setMenuBarEgressActive(active) {
    const next = Boolean(active);
    if (menuBarEgressActive === next) return;
    menuBarEgressActive = next;
    syncMenuBarStatus();
  }
  async function updateMenuBar(enabled) {
    if (!menuBarToggle) return;
    menuBarToggle.disabled = true;
    if (menuBarError) menuBarError.hidden = true;
    let supported = true;
    try {
      const pref = await invoke(
        "desktop_menu_bar",
        typeof enabled === "boolean" ? { enabled } : {}
      );
      supported = Boolean(pref.supported);
      menuBarSupported = supported;
      if (!supported) {
        if (menuBarRow) menuBarRow.hidden = true;
        if (generalTitle) generalTitle.textContent = "外观";
        return;
      }
      desktopState.savedKeepInMenuBar = Boolean(pref.enabled);
      if (menuBarRow) menuBarRow.hidden = false;
      if (generalTitle) generalTitle.textContent = "外观与窗口";
      lastSentMenuBarStatusKey = "";
      syncMenuBarStatus();
    } catch (failure) {
      if (menuBarError) {
        menuBarError.textContent = String(failure);
        menuBarError.hidden = false;
      }
    } finally {
      if (supported) {
        menuBarToggle.checked = desktopState.savedKeepInMenuBar;
        menuBarToggle.disabled = false;
      }
    }
  }
  function initMenuBar() {
    if (menuBarToggle) {
      menuBarToggle.onchange = () => {
        void updateMenuBar(menuBarToggle.checked);
      };
    }
  }

  // desktop/egress.ts
  var HOST_EGRESS_POLL_INTERVAL_MS = 3e4;
  var EGRESS_AUTO_CHECK_TTL_MS = 6e4;
  var EGRESS_PREWARM_TTL_MS = 6e4;
  var egressState = {
    profile: null,
    regions: null,
    proxyStatus: null,
    proxySeq: 0,
    proxyInFlight: false,
    proxyWarmupAttempts: 0,
    prewarmTargetKey: "",
    prewarmSeq: 0,
    prewarmInFlight: false,
    profileAt: 0,
    regionsAt: 0,
    proxyAt: 0,
    lastCheckRegion: "",
    lastCheckFingerprint: "",
    configFingerprint: "",
    profileSeq: 0,
    checkSeq: 0,
    checking: false
  };
  var hostEgressProxyCopyTimer = 0;
  var hostEgressProxyWarmupTimer = 0;
  var hostEgressPollTimer = 0;
  var hostEgressPollInFlight = false;
  var hostEgressLastCheckText = "";
  var hostEgressLastCheckParts = [];
  var hostEgressLastCheckTone = "";
  var hostEgressLastCheckAt = 0;
  var hostEgressCheckFeedbackTimer = 0;
  function resetHostEgressPrewarmCache() {
    egressState.prewarmTargetKey = "";
    egressState.prewarmSeq++;
    egressState.prewarmInFlight = false;
    egressState.profileAt = 0;
    egressState.regionsAt = 0;
    egressState.proxyAt = 0;
  }
  function isHostEgressProfileFresh() {
    return egressState.profile !== null && egressState.profileAt > 0 && Date.now() - egressState.profileAt < EGRESS_PREWARM_TTL_MS;
  }
  function isHostEgressRegionsFresh() {
    return egressState.regions !== null && egressState.regionsAt > 0 && Date.now() - egressState.regionsAt < EGRESS_PREWARM_TTL_MS;
  }
  function isHostEgressProxyFresh() {
    if (egressState.proxyAt <= 0) return false;
    if (!isLocalHost()) return true;
    return !egressState.proxyStatus?.starting && Date.now() - egressState.proxyAt < EGRESS_PREWARM_TTL_MS;
  }
  function isHostEgressPrewarmFresh() {
    const relay = getHostCatRelayState();
    if (!isHostCatRelayOnline() || !isHostCatRelayLoaded() || !relay) return false;
    if (egressState.prewarmTargetKey !== hostCatRelayTargetKey()) return false;
    if (!isHostEgressProfileFresh() || !isHostEgressProxyFresh()) return false;
    if (relay.ready && !isHostEgressRegionsFresh()) return false;
    return true;
  }
  function isHostEgressCheckFresh() {
    return Boolean(hostEgressLastCheckText) && hostEgressLastCheckTone === "ok" && hostEgressLastCheckAt > 0 && Date.now() - hostEgressLastCheckAt < EGRESS_AUTO_CHECK_TTL_MS && resolveHostEgressRegionKey() === egressState.lastCheckRegion && hostEgressCheckFingerprint() === egressState.lastCheckFingerprint;
  }
  function setHostProxyCopyButtonAvailable(copyBtn, available) {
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
  function hostEgressCheckFingerprint(cfg = getHostCatRelayState()) {
    return [
      hostCatRelayTargetKey(),
      String(cfg?.effective_gateway_url || cfg?.gateway_url || "").trim(),
      String(cfg?.token_source || "").trim(),
      String(cfg?.api_key_masked || "").trim(),
      String(cfg?.bound_node_id || "").trim(),
      cfg?.ready ? "1" : "0"
    ].join("|");
  }
  function clearHostEgressCheckState() {
    egressState.checkSeq++;
    egressState.checking = false;
    hostEgressLastCheckAt = 0;
    egressState.lastCheckRegion = "";
    egressState.lastCheckFingerprint = "";
    setHostEgressCheckButtonState("idle");
    setHostEgressCheckLine("");
    updateHostEgressCheckButton();
  }
  function stopHostEgressPoll() {
    if (hostEgressPollTimer) {
      clearInterval(hostEgressPollTimer);
      hostEgressPollTimer = 0;
    }
  }
  function shouldPollHostEgress() {
    return getCurrentPage() === "egress" && isHostVisible() && isHostCatRelayOnline() && Boolean(getHostCatRelayState()?.ready) && !isHostCatRelayBusy();
  }
  async function pollHostEgressProfileOnce() {
    if (hostEgressPollInFlight || !shouldPollHostEgress() || isHostCatRelayLoading()) return;
    const gw = (getHostCatRelayState()?.gateway_url || "").trim();
    hostEgressPollInFlight = true;
    try {
      await probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: true });
    } finally {
      hostEgressPollInFlight = false;
    }
  }
  function syncHostEgressPoll() {
    if (!shouldPollHostEgress()) {
      stopHostEgressPoll();
      return;
    }
    if (!hostEgressPollTimer) {
      hostEgressPollTimer = setInterval(() => {
        if (!shouldPollHostEgress()) {
          stopHostEgressPoll();
          return;
        }
        void pollHostEgressProfileOnce();
      }, HOST_EGRESS_POLL_INTERVAL_MS);
    }
  }
  function setHostEgressCheckButtonState(state = "idle") {
    clearTimeout(hostEgressCheckFeedbackTimer);
    hostEgressCheckFeedbackTimer = 0;
    const btn = byId("host-egress-seat-check-btn");
    if (!btn) return;
    btn.classList.remove("is-spinning", "is-done", "is-error");
    let label = "重新检测出口";
    let iconName = "refresh";
    if (state === "spinning") {
      btn.classList.add("is-spinning");
      label = "正在检测出口…";
      iconName = "refresh";
    } else if (state === "done") {
      btn.classList.add("is-done");
      label = "出口检测完成，点击重新检测";
      iconName = "check";
      hostEgressCheckFeedbackTimer = setTimeout(() => {
        setHostEgressCheckButtonState("idle");
      }, 1400);
    } else if (state === "error") {
      btn.classList.add("is-error");
      label = "出口检测失败，点击重试";
      iconName = "refresh";
      hostEgressCheckFeedbackTimer = setTimeout(() => {
        setHostEgressCheckButtonState("idle");
      }, 2e3);
    }
    btn.title = label;
    btn.setAttribute("aria-label", label);
    window.modelcatVisuals?.setIcon(btn, iconName);
  }
  function resolveActiveStandardEgressRegionLabel() {
    const res = egressState.regions;
    if (!res?.ok || !res.enabled || !Array.isArray(res.regions) || res.regions.length === 0) {
      return "";
    }
    const defaultId = String(res.default_region || "").trim();
    const matched = defaultId ? res.regions.find((r) => r && r.id === defaultId) : null;
    const chosen = matched || res.regions[0];
    return formatRegionPillLabel(chosen);
  }
  function updateHostEgressCheckButton() {
    const btn = byId("host-egress-seat-check-btn");
    if (!btn) return;
    const online = isHostCatRelayOnline();
    const isReady = Boolean(getHostCatRelayState()?.ready);
    const mode = egressState.profile?.mode || "";
    const disabled = !online || isHostCatRelayBusy() || egressState.checking || !isReady || mode === "unconfigured";
    btn.disabled = disabled;
  }
  function setHostEgressConflictNote(conflict) {
    const el = byId("host-egress-seat-conflict");
    if (!el) return;
    const text = typeof conflict === "string" ? conflict.trim() : "";
    if (!text) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    const ifaces = text.match(/utun\d+/g);
    if (ifaces && ifaces.length) {
      const unique = [...new Set(ifaces)].join(", ");
      el.textContent = `当前使用本地代理模式，不受本机其他 VPN/代理虚拟网卡 (${unique}) 影响；仅在未来开启系统级接管时需先关闭。`;
    } else {
      el.textContent = "当前使用本地代理模式，不受本机其他 VPN/代理虚拟网卡影响；仅在未来开启系统级接管时需先关闭。";
    }
    el.hidden = false;
  }
  function setHostEgressCheckLine(textOrParts, tone = "") {
    const parts = Array.isArray(textOrParts) ? textOrParts.map((item) => String(item || "").trim()).filter(Boolean) : [];
    hostEgressLastCheckParts = parts;
    hostEgressLastCheckText = Array.isArray(textOrParts) ? parts.join(" ") : String(textOrParts || "").trim();
    hostEgressLastCheckTone = tone || "";
    const el = byId("host-egress-seat-check");
    if (!el) return;
    if (!hostEgressLastCheckText) {
      const mode = egressState.profile?.mode || "idle";
      const canCheck = mode === "anytls" || mode === "wss_relay";
      el.textContent = canCheck ? egressState.checking ? "正在检测出口…" : "待检测" : "—";
      el.dataset.tone = "muted";
      return;
    }
    if (hostEgressLastCheckParts.length > 0) {
      renderEgressMetaItems(el, hostEgressLastCheckParts);
    } else {
      el.textContent = hostEgressLastCheckText;
    }
    if (hostEgressLastCheckTone) el.dataset.tone = hostEgressLastCheckTone;
    else el.removeAttribute("data-tone");
  }
  function setHostEgressAlert(text = "", showGotoCat = false, tone = "muted", { actionLabel = "", actionHref = "" } = {}) {
    const bar = byId("host-egress-alert-bar");
    const summary = byId("host-egress-seat-summary");
    const gotoCat = byId("host-egress-goto-cat");
    const actionLink = byId("host-egress-action-link");
    const clean = String(text || "").trim();
    const cleanAction = String(actionLabel || "").trim();
    if (summary) summary.textContent = clean;
    if (gotoCat) gotoCat.hidden = !showGotoCat;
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
      bar.hidden = !clean && !showGotoCat && !(cleanAction && actionHref);
    }
  }
  function syncHostAnyTlsReadinessBanner(profile) {
    const dotEl = byId("host-egress-status-dot");
    const badge = byId("host-egress-seat-badge");
    if (!badge) return;
    const isReady = profile.singbox_ready !== false;
    const fallbackActive = !isReady && Boolean(egressState.proxyStatus?.proxy_url?.trim());
    const tierBase = resolveEgressTierBadgeBase(profile.tier);
    if (dotEl) dotEl.dataset.tone = isReady ? "ok" : "warn";
    badge.dataset.tone = isReady ? "ok" : "warn";
    badge.textContent = isReady ? tierBase : fallbackActive ? tierBase + "（备用通道）" : tierBase + "（未就绪）";
    setHostEgressAlert(
      isReady ? "" : fallbackActive ? "当前已通过备用通道保持固定出口连接；如需启用内置加速引擎，请更新或重新安装客户端" : "未检测到内置出口引擎，请更新或重新安装客户端后再试",
      false,
      "warn"
    );
  }
  function renderHostEgressProfile(profile) {
    const panel = byId("host-egress-panel");
    const card = byId("host-egress-seat-card");
    const titleEl = byId("host-egress-title");
    const dotEl = byId("host-egress-status-dot");
    const badge = byId("host-egress-seat-badge");
    const manageLink = byId("host-egress-manage-link");
    const telemetryWrap = byId("host-egress-telemetry-wrap");
    const telemetryEl = byId("host-egress-telemetry");
    const telemetryAction = byId("host-egress-telemetry-action");
    if (!card || !badge) return;
    egressState.profile = profile || null;
    setMenuBarEgressActive(Boolean(egressState.profile?.ok || egressState.proxyStatus?.proxy_url));
    const egressUrl = resolveHostCatEgressUrl();
    if (!profile) {
      if (panel) panel.dataset.mode = "idle";
      card.dataset.mode = "idle";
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
      renderHostEgressTraffic(null);
      setHostEgressAlert("配置 CAT API Key 后自动启用固定出口", true, "muted");
      clearHostEgressCheckState();
      setHostEgressConflictNote("");
      updateHostEgressCheckButton();
      sendEgressProfileToGuest();
      return;
    }
    const mode = String(profile.mode || (profile.ok ? "wss_relay" : "error"));
    if (panel) panel.dataset.mode = mode;
    card.dataset.mode = mode;
    if (manageLink) {
      manageLink.href = egressUrl;
      manageLink.textContent = mode === "wss_relay" ? "查看出口方案 ↗" : "管理 ↗";
    }
    const knownRegions = egressState.regions?.regions;
    let telemetryParts = [];
    if (mode === "anytls") {
      const tierBase = resolveEgressTierBadgeBase(profile.tier);
      const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || tierBase;
      if (titleEl) titleEl.textContent = regionLabel;
      telemetryParts = formatEgressTelemetrySummary(profile);
      syncHostAnyTlsReadinessBanner(profile);
    } else if (mode === "suspended") {
      const info = classifySuspendedEgress(profile.error_code);
      const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || "固定出口";
      if (titleEl) titleEl.textContent = info.kind === "no_seat" ? "固定出口" : regionLabel;
      if (dotEl) dotEl.dataset.tone = info.dotTone;
      badge.dataset.tone = info.badgeTone;
      badge.textContent = info.badge;
      const alertMsg = info.kind === "no_seat" ? info.defaultMessage : profile.error || info.defaultMessage;
      setHostEgressAlert(alertMsg, false, info.alertTone, {
        actionLabel: info.actionLabel,
        actionHref: egressUrl
      });
    } else if (mode === "offline") {
      const regionLabel = formatEgressRegionLabel(profile.region, knownRegions) || "固定出口";
      if (titleEl) titleEl.textContent = regionLabel;
      if (dotEl) dotEl.dataset.tone = "error";
      badge.dataset.tone = "error";
      badge.textContent = "节点不可用";
      setHostEgressAlert(profile.error || "专属出口节点当前不可达，已阻断直连以保持固定出口", false, "error");
    } else if (mode === "wss_relay") {
      const activeRegion = resolveActiveStandardEgressRegionLabel();
      if (titleEl) titleEl.textContent = activeRegion || "标准出口";
      if (dotEl) dotEl.dataset.tone = "ok";
      badge.dataset.tone = "info";
      badge.textContent = "标准出口";
      setHostEgressAlert("", false);
    } else if (mode === "unconfigured") {
      if (titleEl) titleEl.textContent = "固定出口";
      if (dotEl) dotEl.dataset.tone = "idle";
      badge.dataset.tone = "idle";
      badge.textContent = "未连接";
      setHostEgressAlert("配置 CAT API Key 后自动启用固定出口", true, "muted");
    } else {
      if (titleEl) titleEl.textContent = "固定出口";
      if (dotEl) dotEl.dataset.tone = "error";
      badge.dataset.tone = "error";
      badge.textContent = "连接异常";
      setHostEgressAlert(profile.error || "暂时无法读取固定出口状态", false, "error");
    }
    const trafficVisible = renderHostEgressTraffic(profile);
    const expiryState = computeEgressExpiryState(profile.expires_at);
    const showLegacyTelemetry = !trafficVisible && telemetryParts.length > 0;
    const showLegacyRenewal = showLegacyTelemetry && mode === "anytls" && expiryState.expiringSoon;
    if (telemetryWrap) telemetryWrap.hidden = !showLegacyTelemetry;
    if (telemetryEl) {
      if (showLegacyTelemetry) {
        renderEgressMetaItems(telemetryEl, telemetryParts);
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
    if (mode !== "anytls" && mode !== "wss_relay") {
      clearHostEgressCheckState();
    } else if (!hostEgressLastCheckText) {
      setHostEgressCheckLine("");
    }
    setHostEgressConflictNote(profile.tun_conflict || "");
    updateHostEgressCheckButton();
    sendEgressProfileToGuest();
  }
  async function probeHostCatRelayProfile(explicitGateway = "", { silent = false, fresh = false, preserveOnError = false } = {}) {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = getHostCatRelayLoadSeq();
    const profileSeq = ++egressState.profileSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = () => loadSeq === getHostCatRelayLoadSeq() && profileSeq === egressState.profileSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey;
    if (!silent && !egressState.profile) {
      const badge = byId("host-egress-seat-badge");
      if (badge) {
        badge.dataset.tone = "idle";
        badge.textContent = "读取中…";
      }
      if (!hostEgressLastCheckText) {
        setHostEgressCheckLine("");
      }
    }
    try {
      const gw = explicitGateway.trim();
      const args = {};
      if (gw) args.gatewayUrl = gw;
      if (fresh) args.fresh = true;
      const res = await invoke("host_cat_relay_profile", args);
      if (!isCurrent()) return null;
      if (preserveOnError && !res?.ok && res?.mode === "error" && egressState.profile?.ok) {
        return egressState.profile;
      }
      if (res && (res.ok || res.mode === "suspended" || res.mode === "offline" || res.mode === "unconfigured")) {
        egressState.profileAt = Date.now();
      }
      renderHostEgressProfile(res);
      return res;
    } catch (error) {
      if (!isCurrent()) return null;
      if (preserveOnError && egressState.profile?.ok) {
        return egressState.profile;
      }
      const errProfile = { ok: false, mode: "error", error: String(error) };
      renderHostEgressProfile(errProfile);
      return errProfile;
    }
  }
  function resolveHostEgressRegionKey() {
    return String(egressState.profile?.region || egressState.regions?.default_region || "").trim().toLowerCase();
  }
  function maybeAutoProbeHostEgress({ force = false, allowBackground = false } = {}) {
    if (!allowBackground && getCurrentPage() !== "egress") return;
    if (!isHostCatRelayOnline() || isHostCatRelayBusy() || egressState.checking) return;
    if (!getHostCatRelayState()?.ready) return;
    const mode = egressState.profile?.mode || "";
    if (mode !== "anytls" && mode !== "wss_relay") return;
    const pendingKey = byId("host-cat-relay-key-input")?.value.trim() || "";
    if (pendingKey) return;
    const activeRegion = resolveHostEgressRegionKey();
    const activeFingerprint = hostEgressCheckFingerprint();
    const fresh = isHostEgressCheckFresh();
    if (!force && fresh) return;
    if (!fresh && (egressState.lastCheckRegion && activeRegion !== egressState.lastCheckRegion || egressState.lastCheckFingerprint && activeFingerprint !== egressState.lastCheckFingerprint)) {
      clearHostEgressCheckState();
    }
    void runHostCatRelayCheck({ silent: true, skipPrefetch: true });
  }
  async function runHostCatRelayCheck({ silent = false, skipPrefetch = false } = {}) {
    if (!isHostCatRelayOnline() || isHostCatRelayBusy() || egressState.checking) return;
    const pendingKey = byId("host-cat-relay-key-input")?.value.trim() || "";
    if (pendingKey) {
      if (silent) return;
      if (getCurrentPage() !== "settings") {
        void openPage("settings", true, void 0, { section: "cat-relay" });
      } else {
        openSettingsTab("cat");
      }
      setHostCatRelaySaveStatus("请先点击「保存配置」保存新 CAT API Key 后再检测出口", "warn");
      byId("host-cat-relay-save-btn")?.focus();
      return;
    }
    const loadSeq = getHostCatRelayLoadSeq();
    const checkSeq = ++egressState.checkSeq;
    const targetKey = hostCatRelayTargetKey();
    let startFingerprint = hostEgressCheckFingerprint();
    const isCurrent = () => loadSeq === getHostCatRelayLoadSeq() && checkSeq === egressState.checkSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey && hostEgressCheckFingerprint() === startFingerprint;
    egressState.checking = true;
    setHostEgressCheckButtonState("spinning");
    updateHostEgressCheckButton();
    if (!hostEgressLastCheckText) {
      setHostEgressCheckLine("正在检测出口…", "muted");
    }
    let outcome = "idle";
    let completedCurrent = false;
    try {
      const gw = (getHostCatRelayState()?.gateway_url || "").trim();
      if (!skipPrefetch) {
        await Promise.all([
          probeHostCatRelayRegions(gw, { preservePillsWhileLoading: true }),
          probeHostCatRelayProfile(gw, { silent: true, fresh: true, preserveOnError: Boolean(egressState.profile?.ok) })
        ]);
        if (loadSeq !== getHostCatRelayLoadSeq() || checkSeq !== egressState.checkSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
          return;
        }
        startFingerprint = hostEgressCheckFingerprint();
      }
      const args = {};
      const region = String(egressState.profile?.region || "").trim();
      if (region) args.region = region;
      if (gw) args.gatewayUrl = gw;
      const res = await invoke("host_cat_relay_check", args);
      if (!isCurrent()) return;
      completedCurrent = true;
      if (res?.tun_conflict) setHostEgressConflictNote(res.tun_conflict);
      if (res?.ok) {
        const loc = formatEgressRegionLabel(res.egress_loc, egressState.regions?.regions) || String(res.egress_loc || "");
        const latency = Number.isFinite(Number(res.latency_ms)) ? Math.round(Number(res.latency_ms)) + " ms" : "";
        const parts = [res.egress_ip || "", loc, latency].filter(Boolean);
        hostEgressLastCheckAt = Date.now();
        egressState.lastCheckRegion = resolveHostEgressRegionKey();
        egressState.lastCheckFingerprint = startFingerprint;
        setHostEgressCheckLine(parts.length ? parts : "固定出口连通正常", "ok");
        outcome = silent ? "idle" : "done";
      } else {
        if (res?.mode === "suspended" || res?.mode === "offline") {
          renderHostEgressProfile({ ...egressState.profile || {}, ...res });
        }
        hostEgressLastCheckAt = 0;
        egressState.lastCheckFingerprint = "";
        setHostEgressCheckLine("检测未通过：" + (res?.error || "无法连通固定出口节点"), "error");
        outcome = "error";
      }
    } catch (error) {
      if (!isCurrent()) return;
      completedCurrent = true;
      hostEgressLastCheckAt = 0;
      egressState.lastCheckFingerprint = "";
      setHostEgressCheckLine("检测失败：" + String(error), "error");
      outcome = "error";
    } finally {
      if (checkSeq === egressState.checkSeq) {
        egressState.checking = false;
        if (!completedCurrent && hostEgressLastCheckText === "正在检测出口…") {
          setHostEgressCheckLine("");
        }
        updateHostEgressCheckButton();
        setHostEgressCheckButtonState(outcome);
        if (!completedCurrent && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey && isHostCatRelayLoaded() && !isHostCatRelayLoading() && getCurrentPage() === "egress") {
          maybeAutoProbeHostEgress();
        } else if (completedCurrent && isHostCatRelayOnline() && (!isHostEgressProxyFresh() || !silent) && !egressState.proxyInFlight) {
          void probeHostTerminalProxyStatus();
        }
      }
    }
  }
  function setHostProxyStateBadge(tone, text) {
    const badge = byId("host-egress-proxy-badge");
    if (!badge) return;
    badge.dataset.tone = tone;
    const textEl = badge.querySelector(".egress-proxy-state-text");
    if (textEl) textEl.textContent = text;
    else badge.textContent = text;
  }
  function clearHostEgressProxyWarmupTimer() {
    clearTimeout(hostEgressProxyWarmupTimer);
    hostEgressProxyWarmupTimer = 0;
  }
  function resetHostEgressProxyOffline() {
    clearTimeout(hostEgressProxyCopyTimer);
    hostEgressProxyCopyTimer = 0;
    clearHostEgressProxyWarmupTimer();
    egressState.proxyWarmupAttempts = 0;
    const panel = byId("host-egress-panel");
    const urlEl = byId("host-egress-proxy-url");
    const copyBtn = byId("host-egress-proxy-copy");
    if (panel) panel.dataset.offline = "true";
    setHostProxyStateBadge("idle", "未启动");
    if (urlEl) {
      urlEl.textContent = "";
      urlEl.hidden = true;
    }
    if (copyBtn) {
      setHostProxyCopyButtonAvailable(copyBtn, false);
      window.modelcatVisuals?.setIcon(copyBtn, "copy");
    }
  }
  function renderHostEgressProxyStatus(proxyStatus) {
    egressState.proxyStatus = proxyStatus || null;
    setMenuBarEgressActive(Boolean(egressState.profile?.ok || egressState.proxyStatus?.proxy_url));
    const panel = byId("host-egress-panel");
    const urlEl = byId("host-egress-proxy-url");
    const copyBtn = byId("host-egress-proxy-copy");
    if (!panel) return;
    const online = isHostCatRelayOnline();
    panel.dataset.offline = String(!online);
    if (!online) {
      resetHostEgressProxyOffline();
      return;
    }
    if (!isLocalHost()) {
      clearHostEgressProxyWarmupTimer();
      setHostProxyStateBadge("muted", desktopState.targetMode === "remote_vps" ? "远程节点" : "工作区模式");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setHostProxyCopyButtonAvailable(copyBtn, false);
      return;
    }
    if (proxyStatus?._error) {
      clearHostEgressProxyWarmupTimer();
      setHostProxyStateBadge("warn", "暂不可用");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setHostProxyCopyButtonAvailable(copyBtn, false);
      return;
    }
    const proxyUrl = typeof proxyStatus?.proxy_url === "string" ? proxyStatus.proxy_url.trim() : "";
    const isStarting = Boolean(proxyStatus?.starting);
    if (proxyUrl) {
      clearHostEgressProxyWarmupTimer();
      egressState.proxyWarmupAttempts = 0;
      setHostProxyStateBadge("ok", "运行中");
      if (urlEl) {
        urlEl.textContent = proxyUrl;
        urlEl.hidden = false;
      }
      setHostProxyCopyButtonAvailable(copyBtn, true);
    } else if (isStarting) {
      setHostProxyStateBadge("info", "启动中");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setHostProxyCopyButtonAvailable(copyBtn, false);
      const maxAttempts = getCurrentPage() === "egress" ? 10 : 6;
      if (isHostVisible() && egressState.proxyWarmupAttempts < maxAttempts && !hostEgressProxyWarmupTimer) {
        const delayMs = Math.min(2500, 1200 + egressState.proxyWarmupAttempts * 300);
        egressState.proxyWarmupAttempts += 1;
        hostEgressProxyWarmupTimer = setTimeout(() => {
          hostEgressProxyWarmupTimer = 0;
          if (isHostVisible() && isHostCatRelayOnline() && isLocalHost()) {
            void probeHostTerminalProxyStatus();
          }
        }, delayMs);
      }
    } else {
      clearHostEgressProxyWarmupTimer();
      setHostProxyStateBadge("idle", "未启动");
      if (urlEl) {
        urlEl.textContent = "";
        urlEl.hidden = true;
      }
      setHostProxyCopyButtonAvailable(copyBtn, false);
    }
    if (egressState.profile?.mode === "anytls" && egressState.profile.singbox_ready === false) {
      syncHostAnyTlsReadinessBanner(egressState.profile);
    }
  }
  async function probeHostTerminalProxyStatus() {
    if (!isHostCatRelayOnline()) {
      resetHostEgressProxyOffline();
      return null;
    }
    if (!isLocalHost()) {
      egressState.proxyAt = Date.now();
      renderHostEgressProxyStatus(null);
      return null;
    }
    const loadSeq = getHostCatRelayLoadSeq();
    const proxySeq = ++egressState.proxySeq;
    const targetKey = hostCatRelayTargetKey();
    egressState.proxyInFlight = true;
    try {
      const res = await invoke("host_terminal_proxy_status");
      if (loadSeq !== getHostCatRelayLoadSeq() || proxySeq !== egressState.proxySeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
        return null;
      }
      const proxyUrl = typeof res?.proxy_url === "string" ? res.proxy_url.trim() : "";
      egressState.proxyAt = !res?.starting || Boolean(proxyUrl) ? Date.now() : 0;
      renderHostEgressProxyStatus(res);
      return res;
    } catch {
      if (loadSeq !== getHostCatRelayLoadSeq() || proxySeq !== egressState.proxySeq) return null;
      egressState.proxyAt = 0;
      renderHostEgressProxyStatus({ _error: true });
      return null;
    } finally {
      if (proxySeq === egressState.proxySeq) {
        egressState.proxyInFlight = false;
      }
    }
  }
  byId("host-egress-proxy-copy")?.addEventListener("click", async (event) => {
    const btn = event.currentTarget;
    const urlText = byId("host-egress-proxy-url")?.textContent?.trim() || "";
    if (!btn || !urlText || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(urlText);
      clearTimeout(hostEgressProxyCopyTimer);
      window.modelcatVisuals?.setIcon(btn, "check");
      btn.dataset.copied = "true";
      btn.title = "已复制";
      hostEgressProxyCopyTimer = setTimeout(() => {
        window.modelcatVisuals?.setIcon(btn, "copy");
        delete btn.dataset.copied;
        btn.title = "复制";
      }, 1500);
    } catch {
    }
  });
  function resetEgressCache() {
    egressState.profileSeq++;
    egressState.checkSeq++;
    egressState.checking = false;
    setHostEgressCheckButtonState("idle");
    egressState.proxySeq++;
    egressState.proxyInFlight = false;
    egressState.profile = null;
    egressState.regions = null;
    egressState.proxyStatus = null;
    setMenuBarEgressActive(false);
    stopHostEgressPoll();
    resetHostEgressProxyOffline();
    resetHostEgressPrewarmCache();
    clearHostEgressCheckState();
    egressState.configFingerprint = "";
  }
  function initEgress() {
    byId("host-egress-seat-check-btn")?.addEventListener("click", () => {
      void runHostCatRelayCheck();
    });
    byId("host-egress-goto-cat")?.addEventListener("click", (event) => {
      rememberOrigin(hostOrigin(event.currentTarget));
      void openPage("settings", true, void 0, { section: "cat-relay" });
    });
    byId("host-egress-goto-models")?.addEventListener("click", () => {
      void openPage("models", true);
    });
  }

  // desktop/remote-access.ts
  var remoteAccessState = {
    localBridge: null,
    privateBridgeMutationSeq: 0,
    privateBridgeBusy: false,
    quickBindBusy: false,
    bindingBusy: false,
    bindingOpSeq: 0,
    bindingMode: "",
    bindingCandidate: null,
    manualOpen: false,
    unbindArmed: false,
    unbindTimer: 0,
    connectPollTimer: 0,
    endpointCopyTimer: 0,
    sampleCopyTimer: 0
  };
  function clearHostRemoteConnectPoll() {
    clearTimeout(remoteAccessState.connectPollTimer);
    remoteAccessState.connectPollTimer = 0;
  }
  function resolveHostRemoteCatPrivateUrl(gatewayUrl) {
    return normalizeCatGatewayUrl(gatewayUrl) + "/market?view=buyer&tab=private";
  }
  function resolveHostRemoteClientGuide(sampleModel, gatewayOrigin, sampleWire) {
    const bare = String(sampleModel || "").trim().replace(/^my\//i, "").trim().toLowerCase();
    if (!bare || bare.includes("<")) {
      return {
        clientName: "对应模型的原生客户端",
        endpointLabel: "CAT 接口地址",
        endpointUrl: gatewayOrigin + "/v1"
      };
    }
    const wire = String(sampleWire || "").trim().toLowerCase();
    if (wire === "gemini") {
      return {
        clientName: "Antigravity / Gemini 原生客户端",
        endpointLabel: "CAT 接口地址（Gemini）",
        endpointUrl: gatewayOrigin
      };
    }
    if (wire === "messages") {
      return {
        clientName: "Claude Code（Anthropic 原生客户端）",
        endpointLabel: "CAT 接口地址（Anthropic）",
        endpointUrl: gatewayOrigin
      };
    }
    if (wire === "responses") {
      return {
        clientName: "Codex（OpenAI 原生客户端）",
        endpointLabel: "CAT 接口地址（OpenAI）",
        endpointUrl: gatewayOrigin + "/v1"
      };
    }
    if (wire === "chat_completions") {
      return {
        clientName: "OpenAI 兼容客户端",
        endpointLabel: "CAT 接口地址（OpenAI 兼容）",
        endpointUrl: gatewayOrigin + "/v1"
      };
    }
    if (bare.startsWith("gemini") || bare.startsWith("antigravity") || bare.startsWith("agy") || bare.includes("gemini")) {
      return {
        clientName: "Gemini CLI（Gemini 原生客户端）",
        endpointLabel: "CAT 接口地址（Gemini）",
        endpointUrl: gatewayOrigin
      };
    }
    if (bare.startsWith("claude") || bare.includes("claude")) {
      return {
        clientName: "Claude Code（Anthropic 原生客户端）",
        endpointLabel: "CAT 接口地址（Anthropic）",
        endpointUrl: gatewayOrigin
      };
    }
    if (bare.startsWith("gpt") || bare.startsWith("o1") || bare.startsWith("o3") || bare.startsWith("o4") || bare.startsWith("codex") || bare.startsWith("chatgpt")) {
      return {
        clientName: "Codex（OpenAI 原生客户端）",
        endpointLabel: "CAT 接口地址（OpenAI）",
        endpointUrl: gatewayOrigin + "/v1"
      };
    }
    return {
      clientName: "对应模型的原生客户端",
      endpointLabel: "CAT 接口地址（OpenAI 兼容）",
      endpointUrl: gatewayOrigin + "/v1"
    };
  }
  function disarmHostNodeUnbind() {
    clearTimeout(remoteAccessState.unbindTimer);
    remoteAccessState.unbindTimer = 0;
    remoteAccessState.unbindArmed = false;
    const unbindBtn = byId("host-node-binding-unbind");
    if (unbindBtn) {
      unbindBtn.removeAttribute("data-armed");
      unbindBtn.textContent = "解绑";
    }
    const hint = byId("host-node-binding-unbind-hint");
    if (hint) {
      hint.textContent = "";
      hint.removeAttribute("data-tone");
      hint.hidden = true;
    }
  }
  function hostBindingRebindWarning(candidate, currentLocal) {
    if (!candidate || !currentLocal?.bound) return "";
    const configCount = Array.isArray(desktopState.hostWorkspaceConfig?.connections) ? desktopState.hostWorkspaceConfig.connections.filter((c) => c?.private_bridge_enabled).length : 0;
    const count = Math.max(Number(currentLocal.private_bridge_enabled_count || 0), configCount);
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
  function renderHostLocalCatBridgeState(local) {
    if (!local) return;
    remoteAccessState.localBridge = {
      bound: Boolean(local.bound),
      bound_node_id: local.bound_node_id || null,
      bound_node_name: local.bound_node_name || null,
      bound_gateway_url: local.bound_gateway_url || local.bound_gateway || null,
      runtime_connection: String(local.runtime_connection || "").trim(),
      private_bridge_paused: Boolean(local.private_bridge_paused),
      private_bridge_enabled_count: Number(local.private_bridge_enabled_count || 0),
      private_bridge_model_count: Number(local.private_bridge_model_count || 0),
      private_bridge_sample_model: local.private_bridge_sample_model || null,
      private_bridge_sample_wire: local.private_bridge_sample_wire || null
    };
    renderHostRemoteAccessCard();
    syncHostCatAccountControlsDisabled();
  }
  function setHostRemoteStatusPill(badge, tone, text, liveDot = false) {
    if (!badge) return;
    badge.dataset.tone = tone;
    badge.dataset.live = liveDot ? "true" : "false";
    badge.textContent = text;
  }
  function scheduleHostRemoteConnectPoll(delayMs = 2e3) {
    clearHostRemoteConnectPoll();
    if (!isHostVisible() || !isHostCatRelayOnline() || !remoteAccessState.localBridge?.bound || remoteAccessState.localBridge.private_bridge_paused) {
      return;
    }
    if (getCurrentPage() !== "remote") return;
    const targetKey = hostCatRelayTargetKey();
    const loadSeq = getHostCatRelayLoadSeq();
    const effectiveDelay = isHostFocused() ? delayMs : Math.max(delayMs, 12e3);
    remoteAccessState.connectPollTimer = setTimeout(() => {
      remoteAccessState.connectPollTimer = 0;
      if (!isHostVisible() || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) {
        return;
      }
      if (getCurrentPage() !== "remote") return;
      void invoke("host_cat_relay_config_get").then((cfg) => {
        if (hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq() || !isHostCatRelayOnline()) {
          return;
        }
        renderHostLocalCatBridgeState(cfg);
      }).catch(() => {
        if (hostCatRelayTargetKey() === targetKey && loadSeq === getHostCatRelayLoadSeq() && isHostCatRelayOnline() && getCurrentPage() === "remote") {
          scheduleHostRemoteConnectPoll(3500);
        }
      });
    }, effectiveDelay);
  }
  function hasHostRemoteQuickBindCredential() {
    return Boolean(
      catAccountState.summary?.configured || hasHostCatBuyerKey() || getHostCatRelayState()?.has_quick_bind_credential
    );
  }
  function renderHostRemoteAccessCard() {
    const card = byId("host-cat-bridge-card");
    const remoteBadge = byId("host-remote-access-badge");
    const stateUnboundCat = byId("host-remote-state-unbound-cat");
    const stateReady = byId("host-remote-state-ready");
    const stateActive = byId("host-remote-state-active");
    const readyDesc = byId("host-remote-ready-desc");
    const deviceNameEl = byId("host-remote-device-name");
    const mappedCountEl = byId("host-remote-mapped-count");
    const openModelsBtn = byId("host-remote-open-models");
    const pauseBtn = byId("host-remote-pause-btn");
    const usageCard = byId("host-remote-usage-card");
    const clientNameEl = byId("host-remote-client-name");
    const endpointLabel = byId("host-remote-endpoint-label");
    const endpointCode = byId("host-remote-endpoint-code");
    const sampleModelCode = byId("host-remote-sample-model-code");
    const privatePortalLink = byId("host-remote-cat-private-link");
    const manualToggle = byId("host-remote-manual-toggle");
    const manualDrawer = byId("host-remote-manual-drawer");
    const bound = Boolean(remoteAccessState.localBridge?.bound);
    const catConfigured = hasHostRemoteQuickBindCredential();
    const paused = Boolean(remoteAccessState.localBridge?.private_bridge_paused);
    const runtimeConn = remoteAccessState.localBridge?.runtime_connection || "";
    const modelCount = Math.max(0, Number(remoteAccessState.localBridge?.private_bridge_model_count || 0));
    const enabledCount = Math.max(0, Number(remoteAccessState.localBridge?.private_bridge_enabled_count || 0));
    const gatewayOrigin = normalizeCatGatewayUrl(
      remoteAccessState.localBridge?.bound_gateway_url || catAccountState.summary?.gateway_url || getHostCatRelayState()?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL
    );
    if (bound) {
      if (card) card.dataset.state = "active";
      if (stateUnboundCat) stateUnboundCat.hidden = true;
      if (stateReady) stateReady.hidden = true;
      if (stateActive) stateActive.hidden = false;
      if (usageCard) usageCard.hidden = false;
      if (paused) {
        setHostRemoteStatusPill(remoteBadge, "warn", "已暂停", true);
        clearHostRemoteConnectPoll();
      } else if (runtimeConn === "online" || runtimeConn === "connected") {
        setHostRemoteStatusPill(remoteBadge, "ok", "已连接", true);
        scheduleHostRemoteConnectPoll(1e4);
      } else {
        setHostRemoteStatusPill(remoteBadge, "warn", "连接中", true);
        scheduleHostRemoteConnectPoll(2e3);
      }
      if (deviceNameEl) {
        deviceNameEl.textContent = remoteAccessState.localBridge?.bound_node_name || remoteAccessState.localBridge?.bound_node_id || "本机设备";
      }
      if (mappedCountEl) {
        if (paused) {
          if (modelCount > 0) {
            mappedCountEl.textContent = "已映射 " + modelCount + " 个模型";
            if (openModelsBtn) openModelsBtn.hidden = true;
          } else if (enabledCount > 0) {
            mappedCountEl.textContent = "已映射 " + enabledCount + " 个来源";
            if (openModelsBtn) openModelsBtn.hidden = true;
          } else {
            mappedCountEl.textContent = "尚未映射来源";
            if (openModelsBtn) openModelsBtn.hidden = false;
          }
        } else if (modelCount > 0) {
          mappedCountEl.textContent = "已映射 " + modelCount + " 个模型";
          if (openModelsBtn) openModelsBtn.hidden = true;
        } else if (enabledCount > 0) {
          mappedCountEl.textContent = "已映射 " + enabledCount + " 个来源";
          if (openModelsBtn) openModelsBtn.hidden = true;
        } else {
          mappedCountEl.textContent = "尚未映射来源";
          if (openModelsBtn) openModelsBtn.hidden = false;
        }
      }
      if (pauseBtn) {
        pauseBtn.textContent = paused ? "恢复" : "暂停";
      }
      const sampleModel = remoteAccessState.localBridge?.private_bridge_sample_model || "my/<模型名>";
      const sampleWire = remoteAccessState.localBridge?.private_bridge_sample_wire || null;
      const guide = resolveHostRemoteClientGuide(sampleModel, gatewayOrigin, sampleWire);
      if (clientNameEl) {
        clientNameEl.textContent = guide.clientName;
      }
      if (endpointLabel) {
        endpointLabel.textContent = guide.endpointLabel;
      }
      if (endpointCode) {
        endpointCode.textContent = guide.endpointUrl;
      }
      if (sampleModelCode) {
        sampleModelCode.textContent = sampleModel;
      }
      if (privatePortalLink) {
        privatePortalLink.href = resolveHostRemoteCatPrivateUrl(gatewayOrigin);
      }
    } else if (catConfigured) {
      clearHostRemoteConnectPoll();
      if (card) card.dataset.state = "ready";
      if (stateUnboundCat) stateUnboundCat.hidden = true;
      if (stateReady) stateReady.hidden = false;
      if (stateActive) stateActive.hidden = true;
      if (usageCard) usageCard.hidden = true;
      setHostRemoteStatusPill(remoteBadge, "idle", "未开启", false);
      if (readyDesc) {
        const displayName = typeof catAccountState.summary?.display_name === "string" ? catAccountState.summary.display_name.trim() : "";
        readyDesc.textContent = displayName ? "开启后，可将本机模型映射到你的 CAT 账号（" + displayName + "），在其他设备调用，不扣 CAT 余额。" : "开启后，可将本机模型映射到其他设备调用，不扣 CAT 余额。";
      }
    } else {
      clearHostRemoteConnectPoll();
      if (card) card.dataset.state = "unbound-cat";
      if (stateUnboundCat) stateUnboundCat.hidden = false;
      if (stateReady) stateReady.hidden = true;
      if (stateActive) stateActive.hidden = true;
      if (usageCard) usageCard.hidden = true;
      setHostRemoteStatusPill(remoteBadge, "idle", "未开启", false);
    }
    if (manualToggle) {
      manualToggle.setAttribute("aria-expanded", String(remoteAccessState.manualOpen));
      manualToggle.textContent = remoteAccessState.manualOpen ? "收起手动配置" : bound ? "高级：手动更换绑定配置" : "高级：手动导入绑定配置";
    }
    if (manualDrawer) {
      manualDrawer.hidden = !remoteAccessState.manualOpen;
    }
  }
  function parseBindingCertificateJson(rawText) {
    const trimmed = String(rawText || "").trim();
    if (!trimmed) return { ok: false, empty: true, error: "" };
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      return { ok: false, empty: false, error: "JSON 格式有误，请粘贴完整的节点绑定配置 JSON。" };
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { ok: false, empty: false, error: "节点绑定配置必须是 JSON 对象。" };
    }
    const obj = data;
    const required = ["gateway_url", "node_id", "node_secret", "gateway_public_key", "currency"];
    if (!required.every((k) => typeof obj[k] === "string" && obj[k].trim())) {
      return { ok: false, empty: false, error: "绑定配置不完整，请从 CAT 控制台重新复制。" };
    }
    const cert = obj;
    return {
      ok: true,
      data: cert,
      preview: [cert.gateway_url.trim(), cert.node_id.trim(), cert.currency.trim()].filter(Boolean).join(" / ")
    };
  }
  function setHostBindingPreview(text, tone = "") {
    const el = byId("host-node-binding-preview");
    if (!el) return;
    el.textContent = String(text || "").trim();
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute("data-tone");
  }
  function syncHostCatAccountControlsDisabled() {
    const card = byId("host-cat-account-card");
    const bridgeCard = byId("host-cat-bridge-card");
    const usageCard = byId("host-remote-usage-card");
    const online = isHostCatRelayOnline();
    if (card) card.dataset.offline = String(!online);
    if (bridgeCard) bridgeCard.dataset.offline = String(!online);
    if (usageCard) usageCard.dataset.offline = String(!online);
    if (!card && !bridgeCard) return;
    const refreshBtn = byId("host-cat-account-refresh");
    const configured = Boolean(catAccountState.summary?.configured || hasHostCatBuyerKey());
    if (refreshBtn) {
      refreshBtn.hidden = !online || !configured;
      refreshBtn.disabled = !online || catAccountState.busy || !configured;
    }
    const bound = Boolean(remoteAccessState.localBridge?.bound);
    const anyRemoteBusy = remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || remoteAccessState.privateBridgeBusy;
    const goBindCatBtn = byId("host-remote-go-bind-cat");
    if (goBindCatBtn) {
      goBindCatBtn.disabled = !online;
    }
    const quickBindBtn = byId("host-remote-quick-bind");
    const quickBindReady = hasHostRemoteQuickBindCredential();
    if (quickBindBtn) {
      quickBindBtn.disabled = !online || anyRemoteBusy || bound || !quickBindReady;
      quickBindBtn.classList.toggle("is-loading", remoteAccessState.quickBindBusy);
      const labelEl = quickBindBtn.querySelector(".btn-label");
      if (labelEl) {
        labelEl.textContent = remoteAccessState.quickBindBusy ? "正在开启…" : "开启远程访问";
      }
    }
    const pauseBtn = byId("host-remote-pause-btn");
    if (pauseBtn) {
      pauseBtn.disabled = !online || anyRemoteBusy || !bound;
    }
    const unbindBtn = byId("host-node-binding-unbind");
    if (unbindBtn) {
      if ((!online || !bound) && remoteAccessState.unbindArmed) disarmHostNodeUnbind();
      unbindBtn.disabled = !online || anyRemoteBusy || !bound;
      unbindBtn.title = remoteAccessState.unbindArmed ? "再次点击确认解绑远程访问" : "解绑远程访问并清除本机绑定";
    }
    const manualToggle = byId("host-remote-manual-toggle");
    if (manualToggle) {
      manualToggle.disabled = !online || remoteAccessState.quickBindBusy;
    }
    const importBtn = byId("host-node-binding-import");
    const pasteBtn = byId("host-node-binding-paste-btn");
    if (importBtn) {
      importBtn.disabled = !online || anyRemoteBusy;
    }
    if (pasteBtn) {
      pasteBtn.disabled = !online || anyRemoteBusy;
    }
    const confirmBtn = byId("host-node-binding-confirm");
    const cancelBtn = byId("host-node-binding-cancel");
    const textarea = byId("host-node-binding-textarea");
    if (confirmBtn) confirmBtn.disabled = !online || anyRemoteBusy || !remoteAccessState.bindingCandidate;
    if (cancelBtn) cancelBtn.disabled = remoteAccessState.bindingBusy;
    if (textarea) textarea.disabled = !online || anyRemoteBusy;
  }
  function closeHostBindingPanel() {
    disarmHostNodeUnbind();
    remoteAccessState.bindingMode = "";
    remoteAccessState.bindingCandidate = null;
    const panel = byId("host-node-binding-panel");
    const textarea = byId("host-node-binding-textarea");
    const fileInput = byId("host-node-binding-file");
    if (panel) panel.hidden = true;
    if (textarea) {
      textarea.value = "";
      textarea.hidden = true;
      textarea.removeAttribute("aria-invalid");
    }
    if (fileInput) fileInput.value = "";
    setHostBindingPreview("");
    syncHostCatAccountControlsDisabled();
  }
  async function copyHostRemoteCode(btn, codeId, getTimer, setTimer) {
    const text = byId(codeId)?.textContent?.trim() || "";
    if (!btn || !text || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(text);
      clearTimeout(getTimer());
      window.modelcatVisuals?.setIcon(btn, "check");
      btn.dataset.copied = "true";
      btn.title = "已复制";
      setTimer(setTimeout(() => {
        window.modelcatVisuals?.setIcon(btn, "copy");
        delete btn.dataset.copied;
        btn.title = "复制";
      }, 1500));
    } catch {
    }
  }
  function resetRemoteAccessCache() {
    remoteAccessState.localBridge = null;
    remoteAccessState.privateBridgeMutationSeq++;
    remoteAccessState.privateBridgeBusy = false;
    remoteAccessState.quickBindBusy = false;
    clearHostRemoteConnectPoll();
    remoteAccessState.bindingOpSeq++;
    remoteAccessState.bindingBusy = false;
    remoteAccessState.manualOpen = false;
    closeHostBindingPanel();
  }
  function initRemoteAccess() {
    byId("host-remote-go-bind-cat")?.addEventListener("click", (event) => {
      rememberOrigin(hostOrigin(event.currentTarget));
      void openPage("settings", true, void 0, { section: "cat-relay" });
    });
    byId("host-remote-open-models")?.addEventListener("click", () => {
      void openPage("models", true);
    });
    byId("host-remote-quick-bind")?.addEventListener("click", async () => {
      if (!isHostCatRelayOnline() || remoteAccessState.quickBindBusy || remoteAccessState.bindingBusy || remoteAccessState.privateBridgeBusy || remoteAccessState.localBridge?.bound) {
        return;
      }
      const targetKey = hostCatRelayTargetKey();
      const opSeq = ++remoteAccessState.bindingOpSeq;
      remoteAccessState.quickBindBusy = true;
      closeHostBindingPanel();
      setHostCatAccountStatus("");
      syncHostCatAccountControlsDisabled();
      try {
        const res = await invoke("host_bridge_quick_bind", {});
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
          return;
        }
        remoteAccessState.manualOpen = false;
        remoteAccessState.localBridge = {
          bound: true,
          bound_node_id: res?.node_id || null,
          bound_node_name: res?.node_name || null,
          bound_gateway_url: res?.gateway_url || catAccountState.summary?.gateway_url || null,
          runtime_connection: "connecting",
          private_bridge_paused: false,
          private_bridge_enabled_count: remoteAccessState.localBridge?.private_bridge_enabled_count || 0,
          private_bridge_model_count: remoteAccessState.localBridge?.private_bridge_model_count || 0,
          private_bridge_sample_model: remoteAccessState.localBridge?.private_bridge_sample_model || null,
          private_bridge_sample_wire: remoteAccessState.localBridge?.private_bridge_sample_wire || null
        };
        renderHostRemoteAccessCard();
        setHostCatAccountStatus(res?.reused ? "✓ 已重新连接远程访问" : "✓ 已开启远程访问", "ok");
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "binding" });
        await loadHostCatRelaySettings(true);
        scheduleHostRemoteConnectPoll(1200);
      } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
        const msg = String(error || "").trim();
        setHostCatAccountStatus(msg || "开启远程访问失败，请检查网络或 CAT 账号配置后重试", "error");
      } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
          remoteAccessState.quickBindBusy = false;
          syncHostCatAccountControlsDisabled();
        }
      }
    });
    byId("host-remote-pause-btn")?.addEventListener("click", async () => {
      if (!isHostCatRelayOnline() || remoteAccessState.privateBridgeBusy || remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || !remoteAccessState.localBridge?.bound) {
        return;
      }
      disarmHostNodeUnbind();
      const nextPaused = !remoteAccessState.localBridge.private_bridge_paused;
      const targetKey = hostCatRelayTargetKey();
      const mutationSeq = ++remoteAccessState.privateBridgeMutationSeq;
      remoteAccessState.privateBridgeBusy = true;
      syncHostCatAccountControlsDisabled();
      setHostCatAccountStatus(nextPaused ? "正在暂停远程访问…" : "正在恢复远程访问…");
      try {
        await invoke("host_private_bridge_pause", { paused: nextPaused });
        if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== remoteAccessState.privateBridgeMutationSeq || !isHostCatRelayOnline()) {
          return;
        }
        if (remoteAccessState.localBridge) {
          renderHostLocalCatBridgeState({ ...remoteAccessState.localBridge, private_bridge_paused: nextPaused });
        }
        if (catAccountState.summary) {
          catAccountState.summary = { ...catAccountState.summary, private_bridge_paused: nextPaused };
          renderHostCatAccountSummary(catAccountState.summary);
        }
        setHostCatAccountStatus(nextPaused ? "✓ 已暂停远程访问" : "✓ 已恢复远程访问", "ok");
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "bridge" });
        void loadHostCatAccountSummary();
      } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || mutationSeq !== remoteAccessState.privateBridgeMutationSeq) return;
        setHostCatAccountStatus("切换远程访问状态失败：" + String(error), "error");
        void invoke("host_cat_relay_config_get").then((cfg) => {
          if (hostCatRelayTargetKey() === targetKey && mutationSeq === remoteAccessState.privateBridgeMutationSeq && isHostCatRelayOnline()) {
            renderHostLocalCatBridgeState(cfg);
          }
        }).catch(() => {
        });
        void loadHostCatAccountSummary();
      } finally {
        if (hostCatRelayTargetKey() === targetKey && mutationSeq === remoteAccessState.privateBridgeMutationSeq) {
          remoteAccessState.privateBridgeBusy = false;
          syncHostCatAccountControlsDisabled();
        }
      }
    });
    byId("host-remote-manual-toggle")?.addEventListener("click", () => {
      if (!isHostCatRelayOnline() || remoteAccessState.quickBindBusy) return;
      disarmHostNodeUnbind();
      remoteAccessState.manualOpen = !remoteAccessState.manualOpen;
      if (!remoteAccessState.manualOpen) {
        closeHostBindingPanel();
      }
      renderHostRemoteAccessCard();
      syncHostCatAccountControlsDisabled();
    });
    byId("host-remote-endpoint-copy")?.addEventListener("click", (event) => {
      void copyHostRemoteCode(
        event.currentTarget,
        "host-remote-endpoint-code",
        () => remoteAccessState.endpointCopyTimer,
        (id) => {
          remoteAccessState.endpointCopyTimer = id;
        }
      );
    });
    byId("host-remote-sample-model-copy")?.addEventListener("click", (event) => {
      void copyHostRemoteCode(
        event.currentTarget,
        "host-remote-sample-model-code",
        () => remoteAccessState.sampleCopyTimer,
        (id) => {
          remoteAccessState.sampleCopyTimer = id;
        }
      );
    });
    byId("host-node-binding-import")?.addEventListener("click", () => {
      if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy) return;
      disarmHostNodeUnbind();
      byId("host-node-binding-file")?.click();
    });
    byId("host-node-binding-file")?.addEventListener("change", async (event) => {
      const input = event.currentTarget;
      const file = input?.files?.[0];
      if (!input || !file) return;
      const targetKey = hostCatRelayTargetKey();
      const loadSeq = getHostCatRelayLoadSeq();
      remoteAccessState.bindingMode = "file";
      remoteAccessState.bindingCandidate = null;
      const panel = byId("host-node-binding-panel");
      const textarea = byId("host-node-binding-textarea");
      if (panel) panel.hidden = false;
      if (textarea) {
        textarea.hidden = true;
        textarea.value = "";
      }
      setHostBindingPreview("正在读取 " + file.name + "…");
      syncHostCatAccountControlsDisabled();
      try {
        const text = await file.text();
        if (input.files?.[0] !== file || hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) return;
        const parsed = parseBindingCertificateJson(text);
        if (parsed.ok) {
          remoteAccessState.bindingCandidate = parsed.data;
          const warn = hostBindingRebindWarning(parsed.data, remoteAccessState.localBridge);
          setHostBindingPreview(
            "待绑定文件：" + file.name + "（" + parsed.preview + "）" + (warn ? "；" + warn : ""),
            warn ? "warn" : "ok"
          );
        } else {
          setHostBindingPreview(parsed.error || "文件格式有误，请重新选择节点绑定 JSON。", "error");
        }
      } catch {
        if (hostCatRelayTargetKey() !== targetKey || loadSeq !== getHostCatRelayLoadSeq()) return;
        setHostBindingPreview("无法读取绑定文件，请重试。", "error");
      }
      syncHostCatAccountControlsDisabled();
    });
    byId("host-node-binding-paste-btn")?.addEventListener("click", () => {
      if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy) return;
      disarmHostNodeUnbind();
      const panel = byId("host-node-binding-panel");
      const textarea = byId("host-node-binding-textarea");
      if (!panel || !textarea) return;
      if (!panel.hidden && remoteAccessState.bindingMode === "paste") {
        closeHostBindingPanel();
        return;
      }
      remoteAccessState.bindingMode = "paste";
      remoteAccessState.bindingCandidate = null;
      const fileInput = byId("host-node-binding-file");
      if (fileInput) fileInput.value = "";
      panel.hidden = false;
      textarea.hidden = false;
      textarea.value = "";
      textarea.removeAttribute("aria-invalid");
      setHostBindingPreview("请粘贴从 CAT 控制台复制的节点绑定 JSON，校验通过后点击「确认绑定」。");
      syncHostCatAccountControlsDisabled();
      textarea.focus();
    });
    byId("host-node-binding-textarea")?.addEventListener("input", (event) => {
      const textarea = event.currentTarget;
      if (!textarea) return;
      const parsed = parseBindingCertificateJson(textarea.value);
      if (parsed.ok) {
        remoteAccessState.bindingCandidate = parsed.data;
        textarea.removeAttribute("aria-invalid");
        const warn = hostBindingRebindWarning(parsed.data, remoteAccessState.localBridge);
        setHostBindingPreview(
          "校验通过：" + parsed.preview + (warn ? "；" + warn : ""),
          warn ? "warn" : "ok"
        );
      } else if (parsed.empty) {
        remoteAccessState.bindingCandidate = null;
        textarea.removeAttribute("aria-invalid");
        setHostBindingPreview("请粘贴从 CAT 控制台复制的节点绑定 JSON。");
      } else {
        remoteAccessState.bindingCandidate = null;
        textarea.setAttribute("aria-invalid", "true");
        setHostBindingPreview(parsed.error, "error");
      }
      syncHostCatAccountControlsDisabled();
    });
    byId("host-node-binding-cancel")?.addEventListener("click", () => {
      closeHostBindingPanel();
    });
    byId("host-node-binding-confirm")?.addEventListener("click", async () => {
      if (!remoteAccessState.bindingCandidate || remoteAccessState.bindingBusy || !isHostCatRelayOnline()) return;
      const targetKey = hostCatRelayTargetKey();
      const opSeq = ++remoteAccessState.bindingOpSeq;
      remoteAccessState.bindingBusy = true;
      setHostBindingPreview("正在绑定节点…");
      syncHostCatAccountControlsDisabled();
      try {
        await invoke("host_bind_node", { binding: remoteAccessState.bindingCandidate });
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
          return;
        }
        closeHostBindingPanel();
        remoteAccessState.manualOpen = false;
        setHostCatAccountStatus("✓ 节点绑定已更新", "ok");
        clearLastGoodCatSummary();
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "binding" });
        await loadHostCatRelaySettings(true);
        scheduleHostRemoteConnectPoll(1200);
      } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
        const msg = String(error || "");
        setHostBindingPreview(
          msg.includes("drain active requests") || msg.includes("等待当前请求完成") ? "请等待当前进行中的请求完成后再重新绑定。" : "绑定失败：" + (msg || "请核对绑定配置后重试。"),
          "error"
        );
      } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
          remoteAccessState.bindingBusy = false;
          syncHostCatAccountControlsDisabled();
        }
      }
    });
    byId("host-node-binding-unbind")?.addEventListener("click", async () => {
      if (!isHostCatRelayOnline() || remoteAccessState.bindingBusy || remoteAccessState.quickBindBusy || remoteAccessState.privateBridgeBusy || !remoteAccessState.localBridge?.bound) return;
      const unbindBtn = byId("host-node-binding-unbind");
      const hint = byId("host-node-binding-unbind-hint");
      if (!remoteAccessState.unbindArmed) {
        closeHostBindingPanel();
        remoteAccessState.unbindArmed = true;
        if (unbindBtn) {
          unbindBtn.dataset.armed = "true";
          unbindBtn.textContent = "再次点击确认解绑";
        }
        const configCount = Array.isArray(desktopState.hostWorkspaceConfig?.connections) ? desktopState.hostWorkspaceConfig.connections.filter((c) => c?.private_bridge_enabled).length : 0;
        const bridgeCount = Math.max(Number(remoteAccessState.localBridge?.private_bridge_enabled_count || 0), configCount);
        if (hint) {
          hint.textContent = bridgeCount > 0 ? "解绑将关闭远程访问，并取消 " + bridgeCount + " 个模型来源的映射。" : "解绑将关闭远程访问，并取消已保存的模型来源映射。";
          hint.dataset.tone = "warn";
          hint.hidden = false;
        }
        clearTimeout(remoteAccessState.unbindTimer);
        remoteAccessState.unbindTimer = setTimeout(() => {
          disarmHostNodeUnbind();
          syncHostCatAccountControlsDisabled();
        }, 6e3);
        syncHostCatAccountControlsDisabled();
        return;
      }
      const targetKey = hostCatRelayTargetKey();
      const opSeq = ++remoteAccessState.bindingOpSeq;
      disarmHostNodeUnbind();
      clearHostRemoteConnectPoll();
      remoteAccessState.bindingBusy = true;
      setHostCatAccountStatus("正在解绑远程访问…");
      syncHostCatAccountControlsDisabled();
      try {
        await invoke("host_node_unbind");
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq || !isHostCatRelayOnline()) {
          return;
        }
        remoteAccessState.manualOpen = false;
        remoteAccessState.localBridge = {
          bound: false,
          bound_node_id: null,
          bound_node_name: null,
          bound_gateway_url: null,
          runtime_connection: "unbound",
          private_bridge_paused: Boolean(remoteAccessState.localBridge?.private_bridge_paused),
          private_bridge_enabled_count: 0,
          private_bridge_model_count: 0,
          private_bridge_sample_model: null,
          private_bridge_sample_wire: null
        };
        renderHostLocalCatBridgeState(remoteAccessState.localBridge);
        setHostCatAccountStatus("✓ 已解绑远程访问", "ok");
        clearLastGoodCatSummary();
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "binding" });
        await loadHostCatRelaySettings(true);
      } catch (error) {
        if (hostCatRelayTargetKey() !== targetKey || opSeq !== remoteAccessState.bindingOpSeq) return;
        const msg = String(error || "");
        setHostCatAccountStatus(
          msg.includes("drain active requests") || msg.includes("等待当前请求完成") ? "请等待当前进行中的请求完成后再解绑远程访问。" : "解绑失败：" + (msg || "请稍后重试"),
          "error"
        );
      } finally {
        if (hostCatRelayTargetKey() === targetKey && opSeq === remoteAccessState.bindingOpSeq) {
          remoteAccessState.bindingBusy = false;
          syncHostCatAccountControlsDisabled();
        }
      }
    });
  }

  // desktop/cat-sidebar-pill.ts
  function formatHostCatBalanceAmount(amount, currency) {
    const cur = String(currency || "USD").trim().toUpperCase() || "USD";
    const val = Number(amount);
    if (!Number.isFinite(val)) return "—";
    const scaledCents = val * 100;
    const rounded = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(rounded, -0) ? 0 : rounded;
    const sign = normalized < 0 ? "-" : "";
    const formatted = Math.abs(normalized).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
    if (cur === "USD") return sign + "$" + formatted;
    if (cur === "CNY" || cur === "RMB") return sign + "¥" + formatted;
    return sign + formatted + " " + cur;
  }
  function formatCompactCatBalance(amount, currency) {
    const cur = String(currency || "USD").trim().toUpperCase() || "USD";
    const val = Number(amount);
    if (!Number.isFinite(val)) return "—";
    const scaledCents = val * 100;
    const roundedCents = Number.isFinite(scaledCents) ? Math.round(scaledCents) / 100 : val;
    const normalized = Object.is(roundedCents, -0) ? 0 : roundedCents;
    const sign = normalized < 0 ? "-" : "";
    const abs = Math.abs(normalized);
    let body;
    if (abs < 1e3) {
      body = abs.toFixed(2);
    } else {
      const units = [
        { threshold: 1e12, suffix: "T" },
        { threshold: 1e9, suffix: "B" },
        { threshold: 1e6, suffix: "M" },
        { threshold: 1e3, suffix: "K" }
      ];
      let idx = units.findIndex((u) => abs >= u.threshold);
      if (idx < 0) idx = units.length - 1;
      const decimalsFor = (scaledVal) => scaledVal < 10 ? 2 : scaledVal < 100 ? 1 : 0;
      const roundUnit = (value, threshold, decimals2) => {
        const factor = Math.pow(10, decimals2);
        return Math.round(value / (threshold / factor)) / factor;
      };
      let decimals = decimalsFor(abs / units[idx].threshold);
      let rounded = roundUnit(abs, units[idx].threshold, decimals);
      while (rounded >= 1e3 && idx > 0) {
        idx -= 1;
        decimals = decimalsFor(abs / units[idx].threshold);
        rounded = roundUnit(abs, units[idx].threshold, decimals);
      }
      if (rounded >= 1e3 && idx === 0) {
        body = "999T+";
      } else {
        const nextDecimals = decimalsFor(rounded);
        if (nextDecimals !== decimals) {
          decimals = nextDecimals;
          rounded = roundUnit(abs, units[idx].threshold, decimals);
        }
        if (rounded >= 1e3 && idx > 0) {
          idx -= 1;
          decimals = 2;
          rounded = 1;
        }
        body = rounded >= 1e3 && idx === 0 ? "999T+" : rounded.toFixed(decimals) + units[idx].suffix;
      }
    }
    if (cur === "USD") return sign + "$" + body;
    if (cur === "CNY" || cur === "RMB") return sign + "¥" + body;
    return sign + body + " " + cur;
  }
  function resolveHostCatGatewayBase(gatewayUrl = "") {
    const candidates = [
      gatewayUrl,
      catAccountState.summary?.gateway_url,
      getHostCatRelayState()?.effective_gateway_url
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
  function resolveHostCatPortalUrl(gatewayUrl = "") {
    return resolveHostCatGatewayBase(gatewayUrl) + "/market?view=account&tab=wallet";
  }
  function resolveHostCatKeysUrl(gatewayUrl = "") {
    return resolveHostCatGatewayBase(gatewayUrl) + "/market?view=buyer&tab=keys";
  }
  function resolveHostCatEgressUrl(gatewayUrl = "") {
    return resolveHostCatGatewayBase(gatewayUrl) + "/market?view=buyer&tab=egress";
  }
  function resolveHostCatProfileUrl(gatewayUrl = "") {
    return resolveHostCatGatewayBase(gatewayUrl) + "/market?view=account&tab=profile";
  }
  function updateHostCatPortalLinks(gatewayUrl = "") {
    const portalLink = byId("host-cat-account-portal-link");
    if (portalLink) {
      portalLink.href = resolveHostCatPortalUrl(gatewayUrl);
      portalLink.hidden = false;
    }
    const getKeyLink = byId("host-cat-get-key-link");
    if (getKeyLink) {
      getKeyLink.href = resolveHostCatKeysUrl(gatewayUrl);
    }
    const egressUrl = resolveHostCatEgressUrl(gatewayUrl);
    for (const id of ["host-egress-manage-link", "host-egress-traffic-action", "host-egress-telemetry-action"]) {
      const link = byId(id);
      if (link) link.href = egressUrl;
    }
    const alertActionLink = byId("host-egress-action-link");
    if (alertActionLink && !alertActionLink.hidden) {
      alertActionLink.href = egressUrl;
    }
    const optinLink = byId("host-cat-billing-optin-link");
    if (optinLink) {
      optinLink.href = resolveHostCatProfileUrl(gatewayUrl);
    }
  }
  function renderSidebarCatPill() {
    const pill = byId("sidebar-cat-pill");
    if (!pill) return;
    const labelEl = pill.querySelector(".sidebar-cat-label");
    const valueEl = pill.querySelector(".sidebar-cat-value");
    const footerEl = pill.closest(".sidebar-footer");
    const online = isHostCatRelayOnline();
    const isCatSettingsActive = getCurrentPage() === "settings" && getActiveSettingsTab() === "cat" && online;
    if (isCatSettingsActive) {
      pill.dataset.active = "true";
      if (footerEl) footerEl.dataset.catActive = "true";
    } else {
      delete pill.dataset.active;
      if (footerEl) delete footerEl.dataset.catActive;
    }
    const setInteractive = (interactive) => {
      pill.dataset.interactive = interactive ? "true" : "false";
      if (interactive) {
        pill.removeAttribute("aria-disabled");
        pill.tabIndex = 0;
      } else {
        pill.setAttribute("aria-disabled", "true");
        pill.tabIndex = -1;
      }
    };
    const setIdentity = (rawDisplayName) => {
      const cleanName = typeof rawDisplayName === "string" ? rawDisplayName.trim() : "";
      if (labelEl) {
        labelEl.textContent = cleanName || "CAT";
      }
      return cleanName;
    };
    setIdentity("");
    delete pill.dataset.stale;
    if (!online) {
      pill.dataset.state = "offline";
      setInteractive(false);
      if (valueEl) valueEl.textContent = "未启动";
      pill.title = "CAT 账号（工作区未启动）";
      pill.setAttribute("aria-label", "CAT 账号（工作区未启动）");
      return;
    }
    const summary = catAccountState.summary;
    const staleSyncedAt = getHostCatSummaryStaleSyncedAt();
    const staleReason = getHostCatSummaryStaleReason();
    if (summary?.configured) {
      const displayName = setIdentity(summary.display_name);
      const currency = String(summary.currency || "USD").trim() || "USD";
      if (summary.balance_ok) {
        const balanceUsd = typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
        const remainingUsd = typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
        const eff = resolveEffectiveCatBalance(summary);
        if (eff !== null) {
          const compact = formatCompactCatBalance(eff, currency);
          const exact = formatHostCatBalanceAmount(eff, currency);
          const staleSuffix = staleSyncedAt > 0 ? `
上次同步于 ${formatCatSyncedTimeHHMM(staleSyncedAt)}，刚才刷新失败（${staleReason || "刷新超时"}），点击重试` : "";
          const detailLabel = balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 5e-3 ? (displayName ? displayName + "\n" : "") + "CAT 可用额度：" + exact + "（账户余额 " + formatHostCatBalanceAmount(balanceUsd, currency) + "，当前 CAT API Key 限额 " + formatHostCatBalanceAmount(remainingUsd, currency) + "），点击查看与充值" + staleSuffix : (displayName ? displayName + "  可用余额 " + exact + "，点击查看与充值" : "CAT 账号可用余额：" + exact + "，点击查看与充值") + staleSuffix;
          pill.dataset.state = "connected";
          if (staleSyncedAt > 0) pill.dataset.stale = "true";
          else delete pill.dataset.stale;
          setInteractive(true);
          if (valueEl) valueEl.textContent = compact;
          pill.title = detailLabel;
          pill.setAttribute("aria-label", detailLabel);
          return;
        }
        if (summary.unlimited) {
          const staleSuffix = staleSyncedAt > 0 ? `
上次同步于 ${formatCatSyncedTimeHHMM(staleSyncedAt)}，刚才刷新失败（${staleReason || "刷新超时"}），点击重试` : "";
          const detailLabel = (displayName ? displayName + "  可用余额不限额，点击查看设置" : "CAT 账号可用余额：不限额，点击查看设置") + staleSuffix;
          pill.dataset.state = "connected";
          if (staleSyncedAt > 0) pill.dataset.stale = "true";
          else delete pill.dataset.stale;
          setInteractive(true);
          if (valueEl) valueEl.textContent = "不限额";
          pill.title = detailLabel;
          pill.setAttribute("aria-label", detailLabel);
          return;
        }
      }
      const warnLabel = displayName ? displayName + "  余额暂不可用，点击查看设置" : "CAT 账号余额暂不可用，点击查看设置";
      pill.dataset.state = "warn";
      setInteractive(true);
      if (valueEl) valueEl.textContent = "暂不可用";
      pill.title = warnLabel;
      pill.setAttribute("aria-label", warnLabel);
      return;
    }
    if (catAccountState.state === "error" && hasHostCatBuyerKey()) {
      const warnLabel = "CAT 账号余额暂不可用，点击查看设置";
      pill.dataset.state = "warn";
      setInteractive(true);
      if (valueEl) valueEl.textContent = "暂不可用";
      pill.title = warnLabel;
      pill.setAttribute("aria-label", warnLabel);
      return;
    }
    if (hasHostCatBuyerKey() && (catAccountState.state === "loading" || catAccountState.busy)) {
      pill.dataset.state = "syncing";
      setInteractive(true);
      if (valueEl) valueEl.textContent = "同步中";
      pill.title = "CAT 账号已连接，正在同步余额，点击查看";
      pill.setAttribute("aria-label", "CAT 账号已连接，正在同步余额，点击查看");
      return;
    }
    if (hasHostCatBuyerKey() && !summary) {
      const warnLabel = "CAT 账号余额暂不可用，点击查看设置";
      pill.dataset.state = "warn";
      setInteractive(true);
      if (valueEl) valueEl.textContent = "暂不可用";
      pill.title = warnLabel;
      pill.setAttribute("aria-label", warnLabel);
      return;
    }
    pill.dataset.state = "unbound";
    setInteractive(true);
    if (valueEl) valueEl.textContent = "未绑定";
    pill.title = "CAT 账号未绑定，点击前往绑定";
    pill.setAttribute("aria-label", "CAT 账号未绑定，点击前往绑定");
  }
  function initCatSidebarPill() {
    byId("sidebar-cat-pill")?.addEventListener("click", (event) => {
      const pill = event.currentTarget;
      if (pill?.dataset.interactive !== "true" || pill?.dataset.state === "offline") return;
      const section = pill.dataset.state === "unbound" ? "cat-relay" : "cat-wallet";
      if (getCurrentPage() !== "settings") {
        rememberOrigin(hostOrigin(pill));
        void openPage("settings", true, void 0, { section });
      } else {
        openSettingsTab("cat");
        focusSettingsSection(section);
      }
    });
  }

  // desktop/cat-account.ts
  var catAccountState = {
    summary: null,
    state: "idle",
    refreshSpinning: false,
    seq: 0,
    busy: false,
    inFlightTargetKey: ""
  };
  var hostCatRefreshFeedbackTimer = 0;
  var hostCatAccountRetryTimer = 0;
  var hostCatAccountRetryCount = 0;
  function setHostCatAccountStatus(text, tone = "") {
    const el = byId("host-cat-account-status");
    if (!el) return;
    const clean = String(text || "").trim();
    el.textContent = clean;
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute("data-tone");
    el.hidden = !clean;
  }
  function setHostCatRefreshButtonState(state = "idle") {
    clearTimeout(hostCatRefreshFeedbackTimer);
    hostCatRefreshFeedbackTimer = 0;
    const btn = byId("host-cat-account-refresh");
    if (!btn) return;
    btn.classList.remove("is-spinning", "is-done", "is-error");
    const labelEl = btn.querySelector(".btn-label");
    let label = "刷新状态";
    let iconName = "refresh";
    if (state === "spinning") {
      btn.classList.add("is-spinning");
      label = "刷新中…";
      iconName = "refresh";
    } else if (state === "done") {
      btn.classList.add("is-done");
      label = "已更新";
      iconName = "check";
      hostCatRefreshFeedbackTimer = setTimeout(() => {
        setHostCatRefreshButtonState("idle");
      }, 1800);
    } else if (state === "error") {
      btn.classList.add("is-error");
      label = "刷新失败";
      iconName = "refresh";
      hostCatRefreshFeedbackTimer = setTimeout(() => {
        setHostCatRefreshButtonState("idle");
      }, 2400);
    }
    if (labelEl) {
      labelEl.textContent = label;
    } else {
      const span = document.createElement("span");
      span.className = "btn-label";
      span.textContent = label;
      btn.replaceChildren(span);
    }
    window.modelcatVisuals?.setIcon(btn, iconName);
  }
  function setHostCatWalletCollapsed(collapsed, emptyText = "") {
    const emptyEl = byId("host-cat-wallet-empty");
    const metricsEl = byId("host-cat-wallet-metrics");
    const modelStatsEl = byId("host-cat-model-stats");
    const subhint = byId("host-cat-account-subhint");
    if (emptyEl) {
      if (emptyText) emptyEl.textContent = emptyText;
      emptyEl.hidden = !collapsed;
    }
    if (metricsEl) metricsEl.hidden = Boolean(collapsed);
    if (collapsed) {
      if (modelStatsEl) modelStatsEl.hidden = true;
      if (subhint) {
        subhint.textContent = "";
        subhint.hidden = true;
      }
    }
  }
  function resetHostCatAccountWalletDom(balanceText = "尚未读取", subhintText = "", collapseEmpty = false) {
    const accountNameEl = byId("host-cat-account-name");
    const balanceEl = byId("host-cat-account-balance");
    const rechargedEl = byId("host-cat-wallet-recharged");
    const usedEl = byId("host-cat-wallet-used");
    const selfFreeEl = byId("host-cat-self-free-count");
    const marketPaidEl = byId("host-cat-market-paid-count");
    const modelStatsEl = byId("host-cat-model-stats");
    const pillEl = byId("host-cat-account-fallback-pill");
    const optinLink = byId("host-cat-billing-optin-link");
    const subhint = byId("host-cat-account-subhint");
    if (accountNameEl) {
      accountNameEl.textContent = "";
      accountNameEl.hidden = true;
    }
    if (balanceEl) {
      balanceEl.textContent = balanceText;
      balanceEl.dataset.tone = "muted";
    }
    if (rechargedEl) rechargedEl.textContent = "—";
    if (usedEl) usedEl.textContent = "—";
    if (selfFreeEl) selfFreeEl.textContent = "—";
    if (marketPaidEl) marketPaidEl.textContent = "—";
    if (modelStatsEl) modelStatsEl.hidden = true;
    if (pillEl) {
      pillEl.replaceChildren();
      pillEl.removeAttribute("title");
      delete pillEl.dataset.tooltip;
      delete pillEl.dataset.tipOpen;
      pillEl.removeAttribute("aria-label");
      pillEl.hidden = true;
    }
    if (optinLink) optinLink.hidden = true;
    if (subhint) {
      subhint.textContent = collapseEmpty ? "" : subhintText || "";
      subhint.hidden = collapseEmpty || !subhintText;
    }
    setHostCatWalletCollapsed(collapseEmpty, subhintText || "配置 CAT API Key 后可同步可用余额与消费记录");
    updateHostCatPortalLinks();
  }
  function clearHostCatAccountRetry(resetCount = false) {
    if (hostCatAccountRetryTimer) {
      clearTimeout(hostCatAccountRetryTimer);
      hostCatAccountRetryTimer = 0;
    }
    if (resetCount) {
      hostCatAccountRetryCount = 0;
    }
  }
  var lastGoodCatSummary = null;
  var hostCatSummaryStaleSyncedAt = 0;
  var hostCatSummaryStaleReason = "";
  function getHostCatSummaryStaleSyncedAt() {
    return hostCatSummaryStaleSyncedAt;
  }
  function getHostCatSummaryStaleReason() {
    return hostCatSummaryStaleReason;
  }
  function clearLastGoodCatSummary() {
    lastGoodCatSummary = null;
    hostCatSummaryStaleSyncedAt = 0;
    hostCatSummaryStaleReason = "";
  }
  function formatCatSyncedTimeHHMM(ts) {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${hh}:${mm}`;
  }
  function resolveCurrentHostCatGateway(summary) {
    return normalizeCatSummaryGateway(summary) || String(getHostCatRelayState()?.effective_gateway_url || getHostCatRelayState()?.gateway_url || "").trim().replace(/\/+$/, "").toLowerCase();
  }
  function getValidLastGoodCatSummary(incoming) {
    if (!lastGoodCatSummary) return null;
    if (lastGoodCatSummary.targetKey !== hostCatRelayTargetKey()) return null;
    const currentKeyMask = String(getHostCatRelayState()?.api_key_masked || "").trim();
    if (lastGoodCatSummary.keyMask && currentKeyMask && lastGoodCatSummary.keyMask !== currentKeyMask) {
      return null;
    }
    const incomingGw = resolveCurrentHostCatGateway(incoming);
    if (lastGoodCatSummary.gateway && incomingGw && lastGoodCatSummary.gateway !== incomingGw) {
      return null;
    }
    return lastGoodCatSummary;
  }
  function normalizeCatSummaryGateway(summary) {
    const raw = typeof summary?.gateway_url === "string" && summary.gateway_url.trim() ? summary.gateway_url : typeof summary?.effective_gateway_url === "string" ? summary.effective_gateway_url : "";
    return raw.trim().replace(/\/+$/, "").toLowerCase();
  }
  function isCatAccountAuthFailure(summary) {
    if (!summary) return false;
    if (summary.balance_auth_failed === true) return true;
    const err = typeof summary.error === "string" ? summary.error : "";
    return /\b(401|403)\b|unauthoriz|forbidden|invalid.*key|api\s*key\s*无效|密钥无效|已停用|认证失败/i.test(err);
  }
  function applyCatSummarySwr(incoming, staleError) {
    if (incoming && !incoming.configured) {
      clearLastGoodCatSummary();
      return incoming;
    }
    if (incoming && isCatAccountAuthFailure(incoming)) {
      clearLastGoodCatSummary();
      return incoming;
    }
    if (incoming && incoming.configured && incoming.balance_ok === true) {
      lastGoodCatSummary = {
        targetKey: hostCatRelayTargetKey(),
        keyMask: String(getHostCatRelayState()?.api_key_masked || "").trim(),
        gateway: resolveCurrentHostCatGateway(incoming),
        summary: { ...incoming },
        syncedAt: Date.now()
      };
      hostCatSummaryStaleSyncedAt = 0;
      hostCatSummaryStaleReason = "";
      return incoming;
    }
    const isTransientFailure = Boolean(
      incoming && incoming.configured && !incoming.balance_ok && !isCatAccountAuthFailure(incoming) || !incoming && hasHostCatBuyerKey()
    );
    if (isTransientFailure) {
      const cached = getValidLastGoodCatSummary(incoming ?? null);
      if (cached) {
        hostCatSummaryStaleSyncedAt = cached.syncedAt;
        hostCatSummaryStaleReason = (staleError || (typeof incoming?.error === "string" ? incoming.error : "") || "刷新超时").trim();
        const merged = {
          ...cached.summary,
          ...incoming ? {
            gateway_url: incoming.gateway_url || cached.summary.gateway_url,
            effective_gateway_url: incoming.effective_gateway_url || cached.summary.effective_gateway_url,
            local_bridge_bound: incoming.local_bridge_bound ?? cached.summary.local_bridge_bound,
            local_bridge_paused: incoming.local_bridge_paused ?? cached.summary.local_bridge_paused,
            local_bridge_node_id: incoming.local_bridge_node_id ?? cached.summary.local_bridge_node_id,
            ...incoming.preferences_ok ? {
              preferences_ok: true,
              allow_paid_fallback: incoming.allow_paid_fallback,
              self_free_count: incoming.self_free_count,
              market_paid_count: incoming.market_paid_count
            } : {},
            display_name: typeof incoming.display_name === "string" && incoming.display_name.trim() ? incoming.display_name : cached.summary.display_name
          } : {},
          configured: true,
          balance_ok: cached.summary.balance_ok,
          balance_usd: cached.summary.balance_usd,
          remaining_usd: cached.summary.remaining_usd,
          used_usd: cached.summary.used_usd,
          total_recharged_usd: cached.summary.total_recharged_usd,
          unlimited: cached.summary.unlimited,
          currency: cached.summary.currency || incoming?.currency
        };
        return merged;
      }
    }
    hostCatSummaryStaleSyncedAt = 0;
    hostCatSummaryStaleReason = "";
    if (incoming && incoming.configured && incoming.preferences_ok) {
      lastGoodCatSummary = {
        targetKey: hostCatRelayTargetKey(),
        keyMask: String(getHostCatRelayState()?.api_key_masked || "").trim(),
        gateway: resolveCurrentHostCatGateway(incoming),
        summary: { ...incoming },
        syncedAt: Date.now()
      };
    }
    return incoming ?? null;
  }
  function scheduleHostCatAccountQuietRetry(targetKey, loadSeq) {
    clearHostCatAccountRetry(false);
    if (hostCatAccountRetryCount >= 1) return;
    if (!isHostVisible() || !isHostCatRelayOnline()) return;
    hostCatAccountRetryCount++;
    hostCatAccountRetryTimer = setTimeout(() => {
      hostCatAccountRetryTimer = 0;
      if (!isHostVisible() || !isHostCatRelayOnline()) return;
      if (getHostCatRelayLoadSeq() !== loadSeq || hostCatRelayTargetKey() !== targetKey) return;
      if (catAccountState.busy) return;
      if (catAccountState.summary?.balance_ok === true) return;
      void loadHostCatAccountSummary({ isQuietRetry: true });
    }, 5e3);
  }
  function resetHostCatAccountCardOffline() {
    clearHostRemoteConnectPoll();
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    catAccountState.seq++;
    catAccountState.summary = null;
    catAccountState.state = "idle";
    catAccountState.refreshSpinning = false;
    remoteAccessState.localBridge = null;
    catAccountState.busy = false;
    catAccountState.inFlightTargetKey = "";
    setHostCatRefreshButtonState("idle");
    remoteAccessState.privateBridgeMutationSeq++;
    remoteAccessState.privateBridgeBusy = false;
    remoteAccessState.quickBindBusy = false;
    remoteAccessState.bindingOpSeq++;
    remoteAccessState.bindingBusy = false;
    remoteAccessState.manualOpen = false;
    closeHostBindingPanel();
    resetHostCatAccountWalletDom("工作区未启动", "启动工作区后可同步可用余额与消费记录", true);
    renderHostRemoteAccessCard();
    setHostCatAccountStatus("");
    syncHostCatAccountControlsDisabled();
    renderSidebarCatPill();
  }
  function createCatPillInfoIcon() {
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
  function renderHostCatAccountSummary(summary, opts) {
    const effectiveSummary = applyCatSummarySwr(summary, opts?.staleError);
    catAccountState.summary = effectiveSummary;
    summary = effectiveSummary;
    const accountNameEl = byId("host-cat-account-name");
    const balanceEl = byId("host-cat-account-balance");
    const rechargedEl = byId("host-cat-wallet-recharged");
    const usedEl = byId("host-cat-wallet-used");
    const modelStatsEl = byId("host-cat-model-stats");
    const selfFreeEl = byId("host-cat-self-free-count");
    const marketPaidEl = byId("host-cat-market-paid-count");
    const pillEl = byId("host-cat-account-fallback-pill");
    const optinLink = byId("host-cat-billing-optin-link");
    const subhint = byId("host-cat-account-subhint");
    if (!summary) {
      if (accountNameEl) {
        accountNameEl.textContent = "";
        accountNameEl.hidden = true;
      }
      setHostCatWalletCollapsed(false);
      if (balanceEl) {
        balanceEl.textContent = "无法读取";
        balanceEl.dataset.tone = "muted";
      }
      if (rechargedEl) rechargedEl.textContent = "—";
      if (usedEl) usedEl.textContent = "—";
      if (modelStatsEl) modelStatsEl.hidden = true;
      if (pillEl) pillEl.hidden = true;
      if (optinLink) optinLink.hidden = true;
      if (subhint) {
        subhint.textContent = remoteAccessState.localBridge ? "暂时无法同步 CAT 远程账户余额，本地远程访问控制仍可正常使用。" : "暂时无法读取 CAT 账户状态，请点击「刷新状态」重试。";
        subhint.hidden = false;
      }
      updateHostCatPortalLinks();
      renderHostRemoteAccessCard();
      syncHostCatAccountControlsDisabled();
      renderSidebarCatPill();
      return;
    }
    const currency = String(summary.currency || "USD").trim() || "USD";
    const gw = String(summary.gateway_url || "").trim().replace(/\/+$/, "");
    updateHostCatPortalLinks((getHostCatRelayDirty() ? byId("host-cat-relay-gateway-input")?.value?.trim() : "") || gw);
    if (!summary.configured) {
      if (accountNameEl) {
        accountNameEl.textContent = "";
        accountNameEl.hidden = true;
      }
      setHostCatWalletCollapsed(true, "配置 CAT API Key 后可同步可用余额与消费记录");
      if (pillEl) {
        pillEl.replaceChildren();
        pillEl.removeAttribute("title");
        delete pillEl.dataset.tooltip;
        delete pillEl.dataset.tipOpen;
        pillEl.removeAttribute("aria-label");
        pillEl.hidden = true;
      }
      if (optinLink) optinLink.hidden = true;
      renderHostLocalCatBridgeState(summary);
      renderSidebarCatPill();
      return;
    }
    setHostCatWalletCollapsed(false);
    if (summary.balance_ok || summary.preferences_ok) {
      const saveStatusEl = byId("host-cat-relay-save-status");
      if (saveStatusEl && (saveStatusEl.dataset.tone === "error" || saveStatusEl.classList.contains("is-error"))) {
        setHostCatRelaySaveStatus("");
      }
    }
    if (accountNameEl) {
      const cleanDisplayName = typeof summary.display_name === "string" ? summary.display_name.trim() : "";
      accountNameEl.textContent = cleanDisplayName;
      accountNameEl.hidden = !cleanDisplayName;
      if (cleanDisplayName) {
        accountNameEl.title = "CAT 账号：" + cleanDisplayName;
      } else {
        accountNameEl.removeAttribute("title");
      }
    }
    if (balanceEl) {
      if (summary.balance_ok) {
        const eff = resolveEffectiveCatBalance(summary);
        if (eff !== null) {
          balanceEl.textContent = formatHostCatBalanceAmount(eff, currency);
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
      rechargedEl.textContent = typeof summary.total_recharged_usd === "number" && Number.isFinite(summary.total_recharged_usd) ? formatHostCatBalanceAmount(summary.total_recharged_usd, currency) : "—";
    }
    if (usedEl) {
      usedEl.textContent = typeof summary.used_usd === "number" && Number.isFinite(summary.used_usd) ? formatHostCatBalanceAmount(summary.used_usd, currency) : "—";
    }
    if (pillEl) {
      if (summary.preferences_ok && summary.allow_paid_fallback === false) {
        const tip = "仅使用自有模型，不扣 CAT 余额（可在 CAT 控制台「个人信息」中开启）";
        pillEl.replaceChildren(document.createTextNode("未开启计费"), createCatPillInfoIcon());
        pillEl.removeAttribute("title");
        pillEl.dataset.tooltip = tip;
        pillEl.setAttribute("aria-label", "未开启计费：" + tip);
        pillEl.dataset.tone = "ok";
        pillEl.hidden = false;
        if (optinLink) {
          optinLink.href = resolveHostCatProfileUrl(gw);
          optinLink.hidden = false;
        }
      } else if (summary.preferences_ok && summary.allow_paid_fallback === true) {
        const tip = "CAT 平台模型按用量计费（可在 CAT 控制台「个人信息」中关闭）";
        pillEl.replaceChildren(document.createTextNode("按量计费中"), createCatPillInfoIcon());
        pillEl.removeAttribute("title");
        pillEl.dataset.tooltip = tip;
        pillEl.setAttribute("aria-label", "按量计费中：" + tip);
        pillEl.dataset.tone = "info";
        pillEl.hidden = false;
        if (optinLink) optinLink.hidden = true;
      } else {
        pillEl.replaceChildren();
        pillEl.removeAttribute("title");
        delete pillEl.dataset.tooltip;
        delete pillEl.dataset.tipOpen;
        pillEl.removeAttribute("aria-label");
        pillEl.hidden = true;
        if (optinLink) optinLink.hidden = true;
      }
    }
    if (modelStatsEl) {
      modelStatsEl.hidden = false;
      if (selfFreeEl) {
        selfFreeEl.textContent = summary.preferences_ok && Number.isFinite(summary.self_free_count) ? String(summary.self_free_count) : "—";
      }
      if (marketPaidEl) {
        marketPaidEl.textContent = summary.preferences_ok && Number.isFinite(summary.market_paid_count) ? String(summary.market_paid_count) : "—";
      }
    }
    if (subhint) {
      const balanceUsd = typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
      const remainingUsd = typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
      const summaryErr = typeof summary.error === "string" ? summary.error.trim() : "";
      if (hostCatSummaryStaleSyncedAt > 0 && summary.balance_ok) {
        const reason = hostCatSummaryStaleReason || "刷新超时";
        subhint.textContent = `上次同步于 ${formatCatSyncedTimeHHMM(hostCatSummaryStaleSyncedAt)}，刚才刷新失败（${reason}），可点击「刷新状态」重试`;
        subhint.dataset.stale = "true";
        subhint.hidden = false;
      } else if (!summary.balance_ok && summaryErr) {
        delete subhint.dataset.stale;
        subhint.textContent = summaryErr;
        subhint.hidden = false;
      } else if (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 5e-3) {
        delete subhint.dataset.stale;
        subhint.textContent = "账户余额 " + formatHostCatBalanceAmount(balanceUsd, currency) + "，当前 CAT API Key 限额 " + formatHostCatBalanceAmount(remainingUsd, currency);
        subhint.hidden = false;
      } else {
        delete subhint.dataset.stale;
        subhint.textContent = "";
        subhint.hidden = true;
      }
    }
    renderHostLocalCatBridgeState(summary);
    renderSidebarCatPill();
  }
  async function loadHostCatAccountSummary({
    feedback = false,
    isQuietRetry = false
  } = {}) {
    if (!isHostCatRelayOnline()) return null;
    const targetKey = hostCatRelayTargetKey();
    if (!feedback && !isQuietRetry && catAccountState.busy && catAccountState.inFlightTargetKey === targetKey) {
      return catAccountState.summary;
    }
    clearHostCatAccountRetry(feedback);
    const seq = ++catAccountState.seq;
    const loadSeq = getHostCatRelayLoadSeq();
    const hadValidBalance = Boolean(catAccountState.summary?.configured && catAccountState.summary?.balance_ok === true);
    catAccountState.busy = true;
    catAccountState.inFlightTargetKey = targetKey;
    catAccountState.state = "loading";
    if (feedback) {
      catAccountState.refreshSpinning = true;
      setHostCatRefreshButtonState("spinning");
    }
    syncHostCatAccountControlsDisabled();
    renderSidebarCatPill();
    let outcome = "idle";
    try {
      const res = await invoke("host_cat_account_summary", {});
      if (seq !== catAccountState.seq || loadSeq !== getHostCatRelayLoadSeq() || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) {
        return null;
      }
      catAccountState.state = res ? "ready" : "error";
      renderHostCatAccountSummary(res);
      if (res?.configured && res.balance_ok === true) {
        clearHostCatAccountRetry(true);
      } else if (res?.configured && res.balance_ok !== true && !hadValidBalance && catAccountState.summary?.balance_ok !== true && !isQuietRetry && !isCatAccountAuthFailure(res)) {
        scheduleHostCatAccountQuietRetry(targetKey, loadSeq);
      } else {
        clearHostCatAccountRetry(false);
      }
      outcome = !res || res.configured && res.balance_ok === false ? "error" : "done";
      return catAccountState.summary ?? res;
    } catch (error) {
      if (seq !== catAccountState.seq) return null;
      clearHostCatAccountRetry(false);
      const errText = error instanceof Error ? error.message : String(error || "刷新超时");
      const cached = hasHostCatBuyerKey() ? getValidLastGoodCatSummary(null) : null;
      if (cached) {
        catAccountState.state = "ready";
        renderHostCatAccountSummary(null, { staleError: errText });
        setHostCatAccountStatus("");
        outcome = "error";
        return catAccountState.summary;
      }
      catAccountState.state = "error";
      renderHostCatAccountSummary(null);
      setHostCatAccountStatus("读取 CAT 账户摘要失败：" + errText, "error");
      outcome = "error";
      return null;
    } finally {
      if (seq === catAccountState.seq) {
        catAccountState.busy = false;
        catAccountState.inFlightTargetKey = "";
        syncHostCatAccountControlsDisabled();
        renderSidebarCatPill();
        if (feedback || catAccountState.refreshSpinning) {
          catAccountState.refreshSpinning = false;
          setHostCatRefreshButtonState(outcome);
        }
      }
    }
  }
  function resetCatAccountCache() {
    setHostCatRefreshButtonState("idle");
    clearHostCatAccountRetry(true);
    clearLastGoodCatSummary();
    catAccountState.seq++;
    catAccountState.summary = null;
    catAccountState.state = "idle";
    catAccountState.refreshSpinning = false;
    catAccountState.busy = false;
    catAccountState.inFlightTargetKey = "";
    resetHostCatAccountWalletDom("尚未读取", "正在同步目标节点的 CAT 余额与路由偏好…");
    setHostCatAccountStatus("");
  }
  function initCatAccount() {
    byId("host-cat-account-refresh")?.addEventListener("click", () => {
      if (!isHostCatRelayOnline() || catAccountState.busy) return;
      clearHostCatAccountRetry(true);
      setHostCatAccountStatus("");
      void loadHostCatAccountSummary({ feedback: true });
    });
  }

  // desktop/egress-format.ts
  function renderEgressMetaItems(el, items) {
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
  var EGRESS_REGION_LABELS = {
    kr: "韩国 (KR)",
    jp: "日本 (JP)",
    us: "美国 (US)",
    sg: "新加坡 (SG)",
    my: "马来西亚 (MY)",
    hk: "香港 (HK)",
    tw: "台湾 (TW)",
    de: "德国 (DE)",
    eu: "欧洲 (EU)",
    uk: "英国 (UK)",
    gb: "英国 (GB)",
    nl: "荷兰 (NL)",
    fr: "法国 (FR)",
    ca: "加拿大 (CA)",
    au: "澳大利亚 (AU)"
  };
  var EGRESS_COUNTRY_NAMES = {
    kr: "韩国",
    jp: "日本",
    us: "美国",
    sg: "新加坡",
    my: "马来西亚",
    hk: "香港",
    tw: "台湾",
    de: "德国",
    eu: "欧洲",
    uk: "英国",
    gb: "英国",
    nl: "荷兰",
    fr: "法国",
    ca: "加拿大",
    au: "澳大利亚"
  };
  var EGRESS_CITY_NAMES = {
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
  function sanitizeRegionDisplayText(raw) {
    return raw.replace(/\s*\u00b7\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  }
  function formatEgressRegionLabel(code, regions) {
    const raw = String(code || "").trim();
    if (!raw) return "";
    const lower = raw.toLowerCase();
    if (Array.isArray(regions) && regions.length > 0) {
      const matched = regions.find((r) => String(r?.id || "").trim().toLowerCase() === lower);
      if (matched) {
        const pillLabel = formatRegionPillLabel(matched);
        if (pillLabel) return pillLabel;
      }
    }
    if (EGRESS_REGION_LABELS[lower]) {
      return EGRESS_REGION_LABELS[lower];
    }
    const compound = lower.match(/^([a-z]{2})[-_](.+)$/);
    if (compound) {
      const country = EGRESS_COUNTRY_NAMES[compound[1]];
      const citySlug = compound[2].replace(/[-_\s]+/g, "");
      const city = EGRESS_CITY_NAMES[citySlug] || EGRESS_CITY_NAMES[compound[2]];
      if (country && city) {
        return country === city ? country : `${country} ${city}`;
      }
    }
    return sanitizeRegionDisplayText(raw).toUpperCase();
  }
  function formatRegionPillLabel(region) {
    const id = String(region?.id || "").trim();
    if (id && EGRESS_REGION_LABELS[id.toLowerCase()]) {
      return EGRESS_REGION_LABELS[id.toLowerCase()];
    }
    const label = sanitizeRegionDisplayText(String(region?.label || ""));
    if (label) {
      return label.replace(/\(([a-z]{2,4})\)/g, (_, code) => "(" + code.toUpperCase() + ")");
    }
    if (id) {
      return formatEgressRegionLabel(id);
    }
    return "";
  }
  function resolveEgressTierBadgeBase(tier) {
    const lower = String(tier || "").trim().toLowerCase();
    if (lower === "shared" || lower === "pool" || lower === "carpool" || lower === "group") {
      return "共享出口";
    }
    return "独享出口";
  }
  function classifySuspendedEgress(code) {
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
  function computeEgressExpiryState(expiresAt) {
    const raw = String(expiresAt || "").trim();
    if (!raw) return { expiringSoon: false, expired: false, diffMs: NaN };
    const expDate = new Date(raw);
    if (Number.isNaN(expDate.getTime())) return { expiringSoon: false, expired: false, diffMs: NaN };
    const diffMs = expDate.getTime() - Date.now();
    return {
      expiringSoon: diffMs > 0 && diffMs <= 72 * 3600 * 1e3,
      expired: diffMs <= 0,
      diffMs
    };
  }
  function formatEgressGiB(bytes) {
    const gib = bytes / (1024 * 1024 * 1024);
    if (gib === 0) return "0";
    if (gib < 0.1) return gib.toFixed(2);
    const rounded = Math.round(gib * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }
  function formatEgressExpiryDate(raw) {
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
  function formatEgressExpirySlashDate(raw) {
    const dashed = formatEgressExpiryDate(raw);
    return dashed ? dashed.replace(/-/g, "/") : "";
  }
  function formatEgressTrafficGiB(bytes, { isTotal = false } = {}) {
    const gib = Math.max(0, Number(bytes) || 0) / (1024 * 1024 * 1024);
    if (gib >= 1e3) return String(Math.round(gib));
    if (isTotal) return gib < 1 ? gib.toFixed(2) : gib.toFixed(1);
    if (gib === 0) return "0.00";
    if (gib < 1) return gib.toFixed(2);
    return gib.toFixed(1);
  }
  function formatEgressTrafficPercent(rawPct) {
    if (!Number.isFinite(rawPct) || rawPct <= 0) return "0%";
    if (rawPct < 0.1) return "<0.1%";
    if (rawPct >= 100) return "100%";
    if (rawPct < 10) return rawPct.toFixed(1) + "%";
    const rounded1 = Math.round(rawPct * 10) / 10;
    return (Number.isInteger(rounded1) ? String(rounded1) : rounded1.toFixed(1)) + "%";
  }
  function formatEgressTrafficMeta(profile) {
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
            const slash = formatEgressExpirySlashDate(expiryRaw);
            if (slash) parts.push(`到期 ${slash}`);
          }
        }
      } else {
        const slash = formatEgressExpirySlashDate(expiryRaw);
        if (slash) parts.push(`到期 ${slash}`);
      }
    }
    return parts;
  }
  function buildEgressTrafficModel(profile) {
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
    const expiryState = computeEgressExpiryState(profile.expires_at);
    const needsRenewal = mode === "anytls" && (rawPct >= 80 || expiryState.expiringSoon);
    const usageText = `${formatEgressTrafficGiB(usedBytes)} / ${formatEgressTrafficGiB(totalQuota, { isTotal: true })} GiB`;
    const pctText = formatEgressTrafficPercent(rawPct);
    const metaParts = formatEgressTrafficMeta(profile);
    const breakdownTitle = validBonus > 0 ? `基础 ${formatEgressTrafficGiB(baseQuota, { isTotal: true })} GiB + 加油包 ${formatEgressTrafficGiB(validBonus, { isTotal: true })} GiB` : "";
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
  function renderHostEgressTraffic(profile, { pending = false } = {}) {
    const row = byId("host-egress-traffic-row");
    const usageEl = byId("host-egress-traffic-usage");
    const pctEl = byId("host-egress-traffic-pct");
    const metaEl = byId("host-egress-traffic-meta");
    const actionEl = byId("host-egress-traffic-action");
    const barEl = byId("host-egress-traffic-bar");
    const fillEl = byId("host-egress-traffic-fill");
    if (!row) return false;
    const model = buildEgressTrafficModel(profile);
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
      if (actionEl) {
        actionEl.hidden = true;
      }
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
      renderEgressMetaItems(metaEl, model.metaParts);
      metaEl.hidden = model.metaParts.length === 0;
      if (model.expiringSoon) metaEl.dataset.tone = "warn";
      else metaEl.removeAttribute("data-tone");
    }
    if (actionEl) {
      actionEl.href = resolveHostCatEgressUrl();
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
  function formatEgressTelemetrySummary(profile) {
    const items = [];
    const baseQuota = Number(profile?.quota_bytes);
    if (Number.isFinite(baseQuota) && baseQuota > 0) {
      const bonusQuota = Number(profile?.bonus_quota_bytes);
      const totalQuota = baseQuota + (Number.isFinite(bonusQuota) && bonusQuota > 0 ? bonusQuota : 0);
      const hasUsed = profile?.used_bytes !== null && profile?.used_bytes !== void 0 && profile?.used_bytes !== "";
      const usedRaw = hasUsed ? Number(profile.used_bytes) : NaN;
      if (Number.isFinite(usedRaw) && usedRaw >= 0) {
        const remaining = Math.max(0, totalQuota - usedRaw);
        items.push(`剩余 ${formatEgressGiB(remaining)} GiB`);
      } else {
        items.push(`额度 ${formatEgressGiB(totalQuota)} GiB`);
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
          const expiry = formatEgressExpiryDate(expiryRaw);
          if (expiry) items.push(`到期 ${expiry}`);
        }
      } else {
        const expiry = formatEgressExpiryDate(expiryRaw);
        if (expiry) items.push(`到期 ${expiry}`);
      }
    }
    return items;
  }

  // desktop/cat-relay-ui.ts
  var DEFAULT_CAT_GATEWAY_URL = "https://token.opendot.pro";
  var hostCatGatewayExpanded = false;
  var hostCatGatewayUserToggled = false;
  function isHostCatGatewayExpanded() {
    return hostCatGatewayExpanded;
  }
  function isHostCatGatewayUserToggled() {
    return hostCatGatewayUserToggled;
  }
  function setHostCatGatewayUserToggled(toggled) {
    hostCatGatewayUserToggled = toggled;
  }
  function setHostCatRelaySaveStatus(text, tone = "", actions = null) {
    const statusEl2 = byId("host-cat-relay-save-status");
    if (!statusEl2) return;
    statusEl2.replaceChildren();
    const clean = String(text || "");
    if (clean) {
      statusEl2.append(document.createTextNode(clean));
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
          statusEl2.append(" ", a);
        } else if (typeof action.onClick === "function") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = action.className || "egress-inline-link host-cat-save-action";
          btn.textContent = action.label;
          btn.addEventListener("click", action.onClick);
          statusEl2.append(" ", btn);
        }
      }
    }
    if (tone) statusEl2.dataset.tone = tone;
    else statusEl2.removeAttribute("data-tone");
  }
  function syncHostCatRelayKeyToggle() {
    const input = byId("host-cat-relay-key-input");
    const toggleBtn = byId("host-cat-relay-key-toggle");
    if (!input || !toggleBtn) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== "password") {
      setHostCatRelayKeyVisible(false);
    }
    toggleBtn.hidden = !hasValue;
    toggleBtn.disabled = input.disabled || !hasValue;
  }
  function setHostCatRelayKeyVisible(visible) {
    const input = byId("host-cat-relay-key-input");
    const toggleBtn = byId("host-cat-relay-key-toggle");
    if (!input || !toggleBtn) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? "text" : "password";
    const label = effective ? "隐藏 CAT API Key" : "显示 CAT API Key";
    toggleBtn.title = label;
    toggleBtn.setAttribute("aria-label", label);
    toggleBtn.setAttribute("aria-pressed", String(effective));
    window.modelcatVisuals?.setIcon(toggleBtn, effective ? "eyeOff" : "eye");
  }
  function normalizeCatGatewayUrl(raw) {
    const trimmed = String(raw || "").trim().replace(/\/+$/, "");
    if (!trimmed) return "";
    try {
      const parsed = new URL(trimmed);
      const path = parsed.pathname.replace(/\/+$/, "");
      return parsed.protocol.toLowerCase() + "//" + parsed.host.toLowerCase() + path;
    } catch {
      return trimmed.toLowerCase();
    }
  }
  function isCustomCatGatewayUrl(raw) {
    const norm = normalizeCatGatewayUrl(raw);
    return Boolean(norm) && norm !== DEFAULT_CAT_GATEWAY_URL;
  }
  function formatCatGatewayHost(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "token.opendot.pro";
    try {
      const parsed = new URL(trimmed);
      const path = parsed.pathname.replace(/\/+$/, "");
      return path ? parsed.host + path : parsed.host;
    } catch {
      return trimmed.replace(/^https?:\/\//i, "").replace(/\/+$/, "") || "token.opendot.pro";
    }
  }
  function setHostCatGatewayExpanded(expanded, { focus = false } = {}) {
    hostCatGatewayExpanded = Boolean(expanded);
    const adv = byId("host-cat-gateway-advanced");
    const toggleBtn = byId("host-cat-gateway-toggle");
    if (adv) adv.hidden = !hostCatGatewayExpanded;
    if (toggleBtn) {
      toggleBtn.setAttribute("aria-expanded", String(hostCatGatewayExpanded));
      toggleBtn.textContent = hostCatGatewayExpanded ? "收起网关 ▴" : "自定义网关 ▾";
    }
    if (focus && hostCatGatewayExpanded) {
      const input = byId("host-cat-relay-gateway-input");
      if (input && !input.disabled) input.focus();
    }
  }
  function renderHostCatGatewaySummary(cfg = getHostCatRelayState()) {
    const summaryEl = byId("host-cat-gateway-summary");
    const readySummaryEl = byId("host-cat-ready-gateway-summary");
    if (!summaryEl && !readySummaryEl) return;
    const draft = (byId("host-cat-relay-gateway-input")?.value || "").trim();
    const saved = (cfg?.gateway_url || "").trim();
    const effective = (cfg?.effective_gateway_url || "").trim();
    const activeUrl = getHostCatRelayDirty() ? draft : saved;
    let text;
    if (isCustomCatGatewayUrl(activeUrl)) {
      text = "网关：" + formatCatGatewayHost(activeUrl) + "（自定义）";
    } else if (cfg?.bound_gateway && isCustomCatGatewayUrl(effective)) {
      text = "网关：" + formatCatGatewayHost(effective) + "（已绑定节点）";
    } else {
      text = "网关：token.opendot.pro（默认）";
    }
    if (summaryEl) summaryEl.textContent = text;
    if (readySummaryEl) readySummaryEl.textContent = text;
  }
  function renderHostCatRelayRegionsPills(res) {
    egressState.regions = res || null;
    const block = byId("host-cat-regions-block");
    const pills = byId("host-cat-relay-regions-pills");
    if (!pills) return;
    pills.replaceChildren();
    if (!res || !res.ok && !res.configured) {
      if (block) block.hidden = true;
      if (egressState.profile?.mode === "wss_relay") renderHostEgressProfile(egressState.profile);
      return;
    }
    if (!res.ok) {
      if (block) block.hidden = false;
      pills.append(Object.assign(document.createElement("span"), {
        className: "cat-region-empty is-error",
        textContent: "节点列表暂不可用"
      }));
      if (egressState.profile?.mode === "wss_relay") renderHostEgressProfile(egressState.profile);
      return;
    }
    const regions = Array.isArray(res.regions) ? res.regions : [];
    if (!res.enabled || regions.length === 0) {
      if (block) block.hidden = false;
      pills.append(Object.assign(document.createElement("span"), {
        className: "cat-region-empty",
        textContent: "暂无在线节点"
      }));
      if (egressState.profile?.mode === "wss_relay") renderHostEgressProfile(egressState.profile);
      return;
    }
    if (block) block.hidden = false;
    for (const region of regions) {
      const isDefault = Boolean(res.default_region && region.id === res.default_region);
      const pill = document.createElement("span");
      pill.className = "cat-region-pill" + (isDefault ? " is-default" : "");
      pill.textContent = formatRegionPillLabel(region);
      pills.append(pill);
    }
    if (egressState.profile?.mode === "wss_relay" || egressState.profile?.mode === "anytls" || egressState.profile?.mode === "suspended" || egressState.profile?.mode === "offline") {
      renderHostEgressProfile(egressState.profile);
    }
  }
  function setHostCatRelayControlsDisabled(disabled) {
    for (const id of [
      "host-cat-relay-gateway-input",
      "host-cat-relay-key-input",
      "host-cat-relay-key-toggle",
      "host-cat-relay-clear-key",
      "host-cat-relay-edit-btn",
      "host-cat-relay-cancel-btn"
    ]) {
      const el = byId(id);
      if (el) el.disabled = Boolean(disabled);
    }
    const saveBtn = byId("host-cat-relay-save-btn");
    if (saveBtn) saveBtn.disabled = Boolean(disabled) || !isHostCatRelayDirty();
    syncHostCatRelayKeyToggle();
    updateHostEgressCheckButton();
  }

  // desktop/cat-relay.ts
  var hostCatRelayState = null;
  var hostCatRelayDirty = false;
  var hostCatRelayEditing = false;
  var hostCatRelayBusy = false;
  var hostCatRelayLoading = false;
  var hostCatRelayLoaded = false;
  var hostCatRelayLoadSeq = 0;
  var hostCatRelayProbeSeq = 0;
  var hostCatRelayWasOnline = false;
  var hostCatClearKeyArmed = false;
  var hostCatClearKeyTimer = 0;
  function getHostCatRelayState() {
    return hostCatRelayState;
  }
  function getHostCatRelayLoadSeq() {
    return hostCatRelayLoadSeq;
  }
  function isHostCatRelayLoading() {
    return hostCatRelayLoading;
  }
  function isHostCatRelayLoaded() {
    return hostCatRelayLoaded;
  }
  function setHostCatRelayLoaded(loaded) {
    hostCatRelayLoaded = loaded;
  }
  function setHostCatRelayDirty(dirty) {
    hostCatRelayDirty = dirty;
  }
  function getHostCatRelayDirty() {
    return hostCatRelayDirty;
  }
  function setHostCatRelayEditing(editing) {
    hostCatRelayEditing = editing;
  }
  function isHostCatRelayBusy() {
    return hostCatRelayBusy;
  }
  function resetCatRelayCache() {
    hostCatRelayLoadSeq++;
    hostCatRelayLoading = false;
    hostCatRelayProbeSeq++;
    hostCatRelayLoaded = false;
    hostCatRelayDirty = false;
    hostCatRelayEditing = false;
    hostCatRelayState = null;
    syncHostCatRelayCollapse();
  }
  function disarmHostCatClearKey() {
    clearTimeout(hostCatClearKeyTimer);
    hostCatClearKeyTimer = 0;
    hostCatClearKeyArmed = false;
    const clearBtn = byId("host-cat-relay-clear-key");
    if (clearBtn) {
      clearBtn.dataset.confirming = "false";
      clearBtn.classList.remove("danger");
      clearBtn.textContent = "清除 CAT API Key";
      clearBtn.title = "清除已保存的全局 CAT API Key";
    }
  }
  function hostCatRelayTargetKey() {
    if (desktopState.activeSshHost) {
      return "ssh_host|" + desktopState.activeSshHost.host_id + "|" + desktopState.activeSshHost.origin;
    }
    return String(desktopState.targetMode || "") + "|" + String(desktopState.targetInfo?.active_url || "");
  }
  function hasHostCatBuyerKey(cfg = hostCatRelayState) {
    return Boolean(cfg?.has_api_key || cfg?.token_source === "global_key");
  }
  function resolveEffectiveCatBalance(summary) {
    const balanceUsd = typeof summary?.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
    const remainingUsd = typeof summary?.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
    if (balanceUsd !== null && remainingUsd !== null) {
      return Math.min(balanceUsd, remainingUsd);
    }
    return balanceUsd !== null ? balanceUsd : remainingUsd;
  }
  function isHostCatRelayOnline() {
    if (desktopState.activeSshHost) return !desktopState.activeSshHost.disconnected;
    if (!desktopState.running || desktopState.stopping || desktopState.bootFailed) return false;
    if (desktopState.targetMode === "remote_vps" && desktopState.targetInfo?.healthy === false) return false;
    return true;
  }
  function isHostCatRelayDirty() {
    if (!hostCatRelayState) return false;
    const gwVal = (byId("host-cat-relay-gateway-input")?.value || "").trim();
    const savedGw = (hostCatRelayState.gateway_url || "").trim();
    const keyVal = (byId("host-cat-relay-key-input")?.value || "").trim();
    return gwVal !== savedGw || Boolean(keyVal);
  }
  function updateHostCatRelaySaveButton() {
    const saveBtn = byId("host-cat-relay-save-btn");
    if (!saveBtn) return;
    const dirty = isHostCatRelayDirty();
    hostCatRelayDirty = dirty;
    saveBtn.disabled = hostCatRelayBusy || !isHostCatRelayOnline() || !dirty;
  }
  function syncHostCatRelayCollapse() {
    const panel = byId("host-cat-relay-panel");
    const readyBar = byId("host-cat-relay-ready-bar");
    const form = byId("host-cat-relay-form");
    const cancelBtn = byId("host-cat-relay-cancel-btn");
    const online = isHostCatRelayOnline();
    const hasBuyerKey = hasHostCatBuyerKey();
    const collapsed = online && hasBuyerKey && !hostCatRelayEditing;
    if (panel) panel.dataset.collapsed = String(collapsed);
    if (readyBar) readyBar.hidden = !collapsed;
    if (form) form.hidden = collapsed;
    if (cancelBtn) cancelBtn.hidden = !hasBuyerKey;
    if (!collapsed && hostCatClearKeyArmed) disarmHostCatClearKey();
  }
  function renderHostCatRelayConfig(cfg) {
    if (!cfg) return;
    hostCatRelayState = cfg;
    if (!hasHostCatBuyerKey(cfg)) hostCatRelayEditing = false;
    const badge = byId("host-cat-relay-status-badge");
    const keyMaskEl = byId("host-cat-relay-key-mask");
    const gatewayInput = byId("host-cat-relay-gateway-input");
    const gatewayHint = byId("host-cat-relay-gateway-hint");
    const keyInput = byId("host-cat-relay-key-input");
    const clearBtn = byId("host-cat-relay-clear-key");
    const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : "";
    if (badge && window.modelcatVisuals) {
      if (hasHostCatBuyerKey(cfg)) {
        window.modelcatVisuals.stateBadge(badge, "online", "已就绪");
        if (keyMaskEl) {
          keyMaskEl.textContent = masked || "全局 CAT API Key";
          keyMaskEl.hidden = false;
        }
      } else if (cfg.token_source === "bound_node") {
        window.modelcatVisuals.stateBadge(badge, "idle", "未配置 CAT API Key");
        if (keyMaskEl) {
          keyMaskEl.textContent = "";
          keyMaskEl.hidden = true;
        }
      } else {
        window.modelcatVisuals.stateBadge(badge, "idle", "未配置");
        if (keyMaskEl) {
          keyMaskEl.textContent = "";
          keyMaskEl.hidden = true;
        }
      }
    }
    if (gatewayInput && !hostCatRelayDirty) {
      gatewayInput.value = cfg.gateway_url || "";
      gatewayInput.placeholder = cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
    }
    if (!hostCatRelayDirty && !isHostCatGatewayUserToggled()) {
      setHostCatGatewayExpanded(isCustomCatGatewayUrl(cfg.gateway_url));
    }
    renderHostCatGatewaySummary(cfg);
    if (gatewayHint) {
      gatewayHint.textContent = cfg.gateway_url ? "当前全局 CAT 网关：" + (cfg.effective_gateway_url || "") : "当前默认使用 " + (cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) + (cfg.bound_gateway ? "（来自已绑定节点）" : "");
    }
    if (keyInput) {
      keyInput.placeholder = cfg.token_source === "global_key" ? "输入新 CAT API Key 以替换（留空保持不变）" : cfg.token_source === "bound_node" ? "已复用绑定节点凭据（可选填新 CAT API Key 覆盖）" : "粘贴 CAT API Key (sk-...)";
    }
    if (clearBtn) {
      clearBtn.hidden = !cfg.has_api_key;
      if (!cfg.has_api_key && hostCatClearKeyArmed) disarmHostCatClearKey();
    }
    syncHostCatRelayCollapse();
    updateHostCatPortalLinks(
      (hostCatRelayDirty ? byId("host-cat-relay-gateway-input")?.value?.trim() : "") || cfg.effective_gateway_url || cfg.gateway_url || ""
    );
    syncHostCatRelayKeyToggle();
    updateHostCatRelaySaveButton();
    if (typeof cfg.private_bridge_paused === "boolean") {
      renderHostLocalCatBridgeState(cfg);
    }
    renderSidebarCatPill();
  }
  async function probeHostCatRelayRegions(explicitGateway = "", { preservePillsWhileLoading = false, preserveOnError = false } = {}) {
    if (!isHostCatRelayOnline()) return null;
    const loadSeq = hostCatRelayLoadSeq;
    const probeSeq = ++hostCatRelayProbeSeq;
    const targetKey = hostCatRelayTargetKey();
    const isCurrent = () => loadSeq === hostCatRelayLoadSeq && probeSeq === hostCatRelayProbeSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey;
    const block = byId("host-cat-regions-block");
    const pills = byId("host-cat-relay-regions-pills");
    const hasRenderedPills = Boolean(pills?.querySelector(".cat-region-pill"));
    if (pills && !preservePillsWhileLoading && !hasRenderedPills) {
      if (block) block.hidden = false;
      pills.replaceChildren(Object.assign(document.createElement("span"), {
        className: "cat-region-empty",
        textContent: "正在获取可用节点…"
      }));
    } else if (pills && block && !hasRenderedPills && pills.children.length === 0) {
      block.hidden = false;
      pills.replaceChildren(Object.assign(document.createElement("span"), {
        className: "cat-region-empty",
        textContent: "—"
      }));
    }
    try {
      const gw = explicitGateway.trim();
      const res = await invoke("host_cat_relay_regions", gw ? { gatewayUrl: gw } : {});
      if (!isCurrent()) return null;
      if (preserveOnError && !res?.ok && egressState.regions?.ok) {
        return egressState.regions;
      }
      if (res && (res.ok || !res.configured)) {
        egressState.regionsAt = Date.now();
      }
      renderHostCatRelayRegionsPills(res);
      return res;
    } catch (error) {
      if (!isCurrent()) return null;
      if (preserveOnError && egressState.regions?.ok) {
        return egressState.regions;
      }
      const errRes = { ok: false, configured: true, error: String(error) };
      renderHostCatRelayRegionsPills(errRes);
      return errRes;
    }
  }
  async function loadHostCatRelaySettings(probeRegions = true, { silent = false, backgroundPrewarm = false } = {}) {
    if (!isHostCatRelayOnline()) return;
    const seq = ++hostCatRelayLoadSeq;
    const targetKey = hostCatRelayTargetKey();
    const prewarmSeq = backgroundPrewarm ? ++egressState.prewarmSeq : 0;
    hostCatRelayLoading = true;
    if (backgroundPrewarm) {
      egressState.prewarmTargetKey = targetKey;
      egressState.prewarmInFlight = true;
    }
    const prevConfigFingerprint = egressState.configFingerprint;
    const prevCheckFingerprint = egressState.lastCheckFingerprint;
    if (probeRegions && !egressState.profile && (getCurrentPage() === "egress" || backgroundPrewarm)) {
      renderHostEgressTraffic(null, { pending: true });
      const regionsBlock = byId("host-cat-regions-block");
      const pills = byId("host-cat-relay-regions-pills");
      if (regionsBlock && pills && pills.children.length === 0) {
        regionsBlock.hidden = false;
        pills.replaceChildren(Object.assign(document.createElement("span"), {
          className: "cat-region-empty",
          textContent: "—"
        }));
      }
    }
    try {
      const cfg = await invoke("host_cat_relay_config_get");
      if (seq !== hostCatRelayLoadSeq || !isHostCatRelayOnline() || hostCatRelayTargetKey() !== targetKey) return;
      renderHostCatRelayConfig(cfg);
      hostCatRelayLoaded = true;
      egressState.prewarmTargetKey = targetKey;
      const nextFingerprint = hostEgressCheckFingerprint(cfg);
      const configChanged = Boolean(prevConfigFingerprint) && prevConfigFingerprint !== nextFingerprint || Boolean(prevCheckFingerprint) && prevCheckFingerprint !== nextFingerprint;
      egressState.configFingerprint = nextFingerprint;
      if (configChanged) {
        clearHostEgressCheckState();
        egressState.profileAt = 0;
        egressState.regionsAt = 0;
      }
      const silentRefresh = Boolean((silent || backgroundPrewarm) && !configChanged && egressState.profile);
      const summaryPromise = loadHostCatAccountSummary();
      const shouldProbeProxy = (getCurrentPage() === "egress" || backgroundPrewarm) && (configChanged || !isHostEgressProxyFresh()) && !egressState.proxyInFlight;
      const proxyPromise = shouldProbeProxy ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus);
      if (probeRegions) {
        if (cfg?.ready) {
          if (!egressState.profile) {
            renderHostEgressTraffic(null, { pending: true });
          }
          const needRegions = configChanged || !isHostEgressRegionsFresh();
          const needProfile = configChanged || !isHostEgressProfileFresh() || getCurrentPage() === "egress" && !backgroundPrewarm && !silentRefresh;
          await Promise.all([
            needRegions ? probeHostCatRelayRegions("", {
              preservePillsWhileLoading: Boolean(egressState.regions) || silentRefresh || backgroundPrewarm,
              preserveOnError: Boolean(egressState.regions?.ok)
            }) : Promise.resolve(egressState.regions),
            needProfile ? probeHostCatRelayProfile("", {
              silent: silentRefresh || backgroundPrewarm || Boolean(egressState.profile),
              fresh: getCurrentPage() === "egress" && !backgroundPrewarm,
              preserveOnError: Boolean(egressState.profile?.ok)
            }) : Promise.resolve(egressState.profile),
            summaryPromise,
            proxyPromise
          ]);
          if (seq === hostCatRelayLoadSeq && isHostCatRelayOnline() && hostCatRelayTargetKey() === targetKey) {
            const activeRegion = resolveHostEgressRegionKey();
            if (egressState.lastCheckRegion && activeRegion !== egressState.lastCheckRegion) {
              clearHostEgressCheckState();
            }
            syncHostEgressPoll();
            if (getCurrentPage() === "egress" || backgroundPrewarm) {
              maybeAutoProbeHostEgress({ allowBackground: backgroundPrewarm });
            }
          }
        } else {
          stopHostEgressPoll();
          renderHostCatRelayRegionsPills({ ok: false, configured: false, error: "尚未配置全局 CAT 凭据" });
          renderHostEgressProfile({ ok: false, mode: "unconfigured", error: "未配置 CAT 网关或 CAT API Key" });
          egressState.profileAt = Date.now();
          egressState.regionsAt = Date.now();
          await Promise.all([summaryPromise, proxyPromise]);
        }
      } else {
        await Promise.all([summaryPromise, proxyPromise]);
      }
    } catch (error) {
      if (seq !== hostCatRelayLoadSeq) return;
      egressState.prewarmTargetKey = "";
      if (!egressState.profile) {
        renderHostEgressTraffic(null);
        const regionsBlock = byId("host-cat-regions-block");
        const pills = byId("host-cat-relay-regions-pills");
        if (regionsBlock && pills && !pills.querySelector(".cat-region-pill")) {
          regionsBlock.hidden = true;
          pills.replaceChildren();
        }
      }
      const badge = byId("host-cat-relay-status-badge");
      if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, "offline", "读取失败");
      const keyMaskErr = byId("host-cat-relay-key-mask");
      if (keyMaskErr) {
        keyMaskErr.textContent = "";
        keyMaskErr.hidden = true;
      }
      if (!backgroundPrewarm) {
        setHostCatRelaySaveStatus(String(error), "error");
        if (getCurrentPage() === "remote") setHostCatAccountStatus("无法读取远程访问状态：" + String(error), "error");
      }
      clearHostCatAccountRetry(false);
      catAccountState.seq++;
      catAccountState.summary = null;
      catAccountState.state = "error";
      resetHostCatAccountWalletDom("无法读取 CAT 账户状态", "暂时无法读取 CAT 账户摘要，请点击「刷新状态」重试。");
      renderSidebarCatPill();
    } finally {
      if (seq === hostCatRelayLoadSeq) hostCatRelayLoading = false;
      if (backgroundPrewarm && prewarmSeq === egressState.prewarmSeq) egressState.prewarmInFlight = false;
    }
  }
  function syncHostCatRelayPanel(forceLoad = false) {
    const form = byId("host-cat-relay-form");
    const offlineStartBtn = byId("host-cat-relay-start-btn");
    if (!form) return;
    const online = isHostCatRelayOnline();
    syncSettingsOfflineBar();
    const egressOfflineText = byId("host-egress-offline")?.querySelector(".muted");
    if (egressOfflineText) {
      egressOfflineText.textContent = desktopState.targetMode === "remote_vps" ? "远程节点暂未连接，请在「设置 → 通用」中检查连接状态" : "启动工作区后可查看固定出口状态";
    }
    const remoteOfflineText = byId("host-remote-offline")?.querySelector(".muted");
    if (remoteOfflineText) {
      remoteOfflineText.textContent = desktopState.targetMode === "remote_vps" ? "远程节点暂未连接，请在「设置 → 通用」中检查连接状态" : "工作区未启动，启动后可管理远程访问";
    }
    for (const startBtnEl of [offlineStartBtn, byId("host-egress-start-btn"), byId("host-remote-start-btn")]) {
      if (!startBtnEl) continue;
      startBtnEl.hidden = online || !isLocalHost();
      startBtnEl.disabled = desktopState.busy || desktopState.starting || desktopState.stopping;
      const label = desktopState.starting ? "正在启动…" : "启动工作区";
      if (startBtnEl.textContent !== label) {
        startBtnEl.replaceChildren(document.createTextNode(label));
        window.modelcatVisuals?.setIcon(startBtnEl, "play");
      }
    }
    form.dataset.offline = String(!online);
    if (!online) {
      hostCatRelayLoadSeq++;
      hostCatRelayLoading = false;
      hostCatRelayProbeSeq++;
      egressState.profileSeq++;
      egressState.proxySeq++;
      egressState.proxyInFlight = false;
      egressState.profile = null;
      egressState.regions = null;
      egressState.proxyStatus = null;
      stopHostEgressPoll();
      resetHostEgressProxyOffline();
      resetHostEgressPrewarmCache();
      egressState.profileSeq++;
      egressState.checkSeq++;
      hostCatRelayWasOnline = false;
      hostCatRelayLoaded = false;
      hostCatRelayDirty = false;
      hostCatRelayEditing = false;
      hostCatRelayState = null;
      egressState.configFingerprint = "";
      egressState.profile = null;
      egressState.regions = null;
      egressState.checking = false;
      setHostEgressCheckButtonState("idle");
      disarmHostCatClearKey();
      setHostCatRelayKeyVisible(false);
      const gwInput = byId("host-cat-relay-gateway-input");
      if (gwInput) {
        gwInput.value = "";
        gwInput.placeholder = DEFAULT_CAT_GATEWAY_URL;
      }
      setHostCatGatewayUserToggled(false);
      setHostCatGatewayExpanded(false);
      renderHostCatGatewaySummary(null);
      const keyInput = byId("host-cat-relay-key-input");
      if (keyInput) {
        keyInput.value = "";
        keyInput.placeholder = "粘贴 CAT API Key (sk-...)";
      }
      syncHostCatRelayCollapse();
      setHostCatRelayControlsDisabled(true);
      const badge = byId("host-cat-relay-status-badge");
      if (badge && window.modelcatVisuals) window.modelcatVisuals.stateBadge(badge, "idle", "工作区未启动");
      const keyMaskOffline = byId("host-cat-relay-key-mask");
      if (keyMaskOffline) {
        keyMaskOffline.textContent = "";
        keyMaskOffline.hidden = true;
      }
      const regionsBlock = byId("host-cat-regions-block");
      if (regionsBlock) regionsBlock.hidden = true;
      const pills = byId("host-cat-relay-regions-pills");
      if (pills) pills.replaceChildren();
      const clearBtn = byId("host-cat-relay-clear-key");
      if (clearBtn) clearBtn.hidden = true;
      const seatPanel = byId("host-egress-panel");
      const seatCard = byId("host-egress-seat-card");
      const seatTitle = byId("host-egress-title");
      const seatDot = byId("host-egress-status-dot");
      const seatBadge = byId("host-egress-seat-badge");
      const manageLink = byId("host-egress-manage-link");
      const telemetryWrap = byId("host-egress-telemetry-wrap");
      const telemetryEl = byId("host-egress-telemetry");
      const telemetryAction = byId("host-egress-telemetry-action");
      if (seatPanel) seatPanel.dataset.mode = "idle";
      if (seatCard) seatCard.dataset.mode = "idle";
      if (seatTitle) seatTitle.textContent = "固定出口";
      if (seatDot) seatDot.dataset.tone = "idle";
      if (seatBadge) {
        seatBadge.dataset.tone = "idle";
        seatBadge.textContent = "未连接";
      }
      if (manageLink) manageLink.textContent = "管理 ↗";
      if (telemetryWrap) telemetryWrap.hidden = true;
      if (telemetryEl) {
        telemetryEl.replaceChildren();
        telemetryEl.removeAttribute("data-tone");
        telemetryEl.hidden = true;
      }
      if (telemetryAction) telemetryAction.hidden = true;
      renderHostEgressTraffic(null);
      setHostEgressAlert("", false);
      clearHostEgressCheckState();
      setHostEgressConflictNote("");
      updateHostEgressCheckButton();
      setHostCatRelaySaveStatus("");
      updateHostCatPortalLinks();
      resetHostCatAccountCardOffline();
      renderSidebarCatPill();
      return;
    }
    setHostCatRelayControlsDisabled(hostCatRelayBusy);
    syncHostCatAccountControlsDisabled();
    const targetKey = hostCatRelayTargetKey();
    let justCameOnline = false;
    if (!hostCatRelayWasOnline) {
      hostCatRelayWasOnline = true;
      hostCatRelayLoaded = false;
      justCameOnline = true;
    }
    if (!hostCatRelayLoading && !hostCatRelayBusy) {
      if (getCurrentPage() === "settings" || getCurrentPage() === "remote") {
        if (forceLoad || !hostCatRelayLoaded) {
          void loadHostCatRelaySettings(true, { silent: hostCatRelayLoaded });
        }
      } else if (getCurrentPage() === "egress") {
        if (!hostCatRelayLoaded) {
          void loadHostCatRelaySettings(true, { silent: false });
        } else if (forceLoad && !isHostEgressPrewarmFresh()) {
          void loadHostCatRelaySettings(true, { silent: true });
        }
      } else if ((justCameOnline || egressState.prewarmTargetKey !== targetKey) && !egressState.prewarmInFlight) {
        void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
      }
    }
    renderSidebarCatPill();
  }
  function initCatRelay() {
    setHostCatGatewayExpanded(false);
    byId("host-cat-relay-key-toggle")?.addEventListener("click", () => {
      const input = byId("host-cat-relay-key-input");
      if (input && !input.disabled && input.value.length > 0) setHostCatRelayKeyVisible(input.type === "password");
    });
    syncHostCatRelayKeyToggle();
    byId("host-cat-gateway-toggle")?.addEventListener("click", () => {
      setHostCatGatewayUserToggled(true);
      const next = !isHostCatGatewayExpanded();
      setHostCatGatewayExpanded(next, { focus: next });
    });
    byId("host-cat-relay-edit-btn")?.addEventListener("click", () => {
      if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
      disarmHostCatClearKey();
      hostCatRelayEditing = true;
      setHostCatRelaySaveStatus("");
      syncHostCatRelayCollapse();
      const keyInput = byId("host-cat-relay-key-input");
      if (keyInput && !keyInput.disabled) keyInput.focus();
    });
    byId("host-cat-relay-cancel-btn")?.addEventListener("click", () => {
      if (hostCatRelayBusy) return;
      const keyInput = byId("host-cat-relay-key-input");
      if (keyInput) keyInput.value = "";
      setHostCatRelayKeyVisible(false);
      syncHostCatRelayKeyToggle();
      const gwInput = byId("host-cat-relay-gateway-input");
      if (gwInput) gwInput.value = hostCatRelayState?.gateway_url || "";
      hostCatRelayDirty = false;
      setHostCatGatewayUserToggled(false);
      setHostCatGatewayExpanded(isCustomCatGatewayUrl(hostCatRelayState?.gateway_url));
      renderHostCatGatewaySummary(hostCatRelayState);
      updateHostCatPortalLinks(hostCatRelayState?.effective_gateway_url || hostCatRelayState?.gateway_url || "");
      setHostCatRelaySaveStatus("");
      hostCatRelayEditing = false;
      updateHostCatRelaySaveButton();
      syncHostCatRelayCollapse();
    });
    byId("host-cat-relay-start-btn")?.addEventListener("click", () => {
      if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });
    byId("host-egress-start-btn")?.addEventListener("click", () => {
      if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });
    byId("host-remote-start-btn")?.addEventListener("click", () => {
      if (isLocalHost() && !desktopState.busy) void startWorkspace();
    });
    byId("host-cat-relay-gateway-input")?.addEventListener("input", () => {
      disarmHostCatClearKey();
      updateHostCatRelaySaveButton();
      renderHostCatGatewaySummary();
      updateHostCatPortalLinks(byId("host-cat-relay-gateway-input")?.value?.trim() || "");
      setHostCatRelaySaveStatus(hostCatRelayDirty ? "有未保存的更改" : "");
    });
    byId("host-cat-relay-key-input")?.addEventListener("input", () => {
      disarmHostCatClearKey();
      syncHostCatRelayKeyToggle();
      updateHostCatRelaySaveButton();
      setHostCatRelaySaveStatus(hostCatRelayDirty ? "有未保存的更改" : "");
    });
    byId("host-cat-relay-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
      disarmHostCatClearKey();
      const gatewayInput = byId("host-cat-relay-gateway-input");
      const keyInput = byId("host-cat-relay-key-input");
      if (!gatewayInput || !keyInput) return;
      const args = {
        gatewayUrl: gatewayInput.value.trim()
      };
      const keyVal = keyInput.value.trim();
      if (keyVal) args.apiKey = keyVal;
      hostCatRelayBusy = true;
      setHostCatRelayControlsDisabled(true);
      setHostCatRelaySaveStatus("正在保存并验证…");
      const reqTargetKey = hostCatRelayTargetKey();
      const reqLoadSeq = hostCatRelayLoadSeq;
      let postSavePrewarm = null;
      try {
        const updated = await invoke("host_cat_relay_config_put", args);
        if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
          return;
        }
        hostCatRelayDirty = false;
        hostCatRelayLoaded = true;
        setHostCatGatewayUserToggled(false);
        if (hasHostCatBuyerKey(updated)) hostCatRelayEditing = false;
        keyInput.value = "";
        setHostCatRelayKeyVisible(false);
        renderHostCatRelayConfig(updated);
        egressState.configFingerprint = hostEgressCheckFingerprint(updated);
        clearHostCatAccountRetry(true);
        clearLastGoodCatSummary();
        catAccountState.summary = null;
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "config" });
        if (updated?.ready) {
          clearHostEgressCheckState();
          resetHostEgressPrewarmCache();
          egressState.prewarmTargetKey = reqTargetKey;
          const hasBuyerKey = hasHostCatBuyerKey(updated);
          const regionsPromise = probeHostCatRelayRegions("", { preservePillsWhileLoading: Boolean(egressState.regions) });
          const profilePromise = probeHostCatRelayProfile("", { silent: Boolean(egressState.profile), fresh: true });
          const proxyPromise = !egressState.proxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus);
          const summaryPromise = loadHostCatAccountSummary();
          if (hasBuyerKey) {
            const summary = await summaryPromise;
            const buyerVerified = Boolean(summary?.configured && (summary.balance_ok || summary.preferences_ok));
            if (buyerVerified && summary) {
              const selfFree = summary.preferences_ok && Number.isFinite(summary.self_free_count) ? Number(summary.self_free_count) : 0;
              const marketPaid = summary.preferences_ok && Number.isFinite(summary.market_paid_count) ? Number(summary.market_paid_count) : 0;
              const totalModels = selfFree + marketPaid;
              const msg = totalModels > 0 ? "✓ CAT 账号已连接，已同步 " + totalModels + " 个可用模型" : "✓ CAT 账号已连接";
              const actions = [
                {
                  label: "前往启动器 →",
                  onClick: () => void openPage("local", true)
                }
              ];
              const balanceUsd = summary.balance_ok && typeof summary.balance_usd === "number" && Number.isFinite(summary.balance_usd) ? summary.balance_usd : null;
              const remainingUsd = summary.balance_ok && typeof summary.remaining_usd === "number" && Number.isFinite(summary.remaining_usd) ? summary.remaining_usd : null;
              if (marketPaid > 0) {
                if (balanceUsd !== null && balanceUsd <= 0) {
                  actions.push({
                    label: "前往充值 ↗",
                    href: resolveHostCatPortalUrl()
                  });
                } else if (balanceUsd !== null && balanceUsd > 0 && remainingUsd !== null && remainingUsd <= 0) {
                  actions.push({
                    label: "调整 CAT API Key 限额 ↗",
                    href: resolveHostCatKeysUrl()
                  });
                }
              }
              setHostCatRelaySaveStatus(msg, "ok", actions);
            } else {
              const reason = summary?.error || "无法验证 CAT API Key，请检查密钥是否有效";
              setHostCatRelaySaveStatus("已保存，但 CAT 账号校验未通过：" + reason, "error");
            }
            postSavePrewarm = Promise.allSettled([regionsPromise, profilePromise, proxyPromise]);
          } else {
            const [probe] = await Promise.all([regionsPromise, profilePromise, summaryPromise, proxyPromise]);
            if (probe?.ok) {
              const count = Array.isArray(probe.regions) ? probe.regions.length : 0;
              setHostCatRelaySaveStatus("✓ 已保存并验证通过，发现 " + count + " 个在线区域", "ok");
            } else {
              const reason = probe?.error || "无法连通 CAT 网关";
              setHostCatRelaySaveStatus("已保存，但账号验证失败：" + reason, "error");
            }
            postSavePrewarm = Promise.resolve();
          }
        } else {
          resetHostEgressPrewarmCache();
          egressState.prewarmTargetKey = reqTargetKey;
          renderHostCatRelayRegionsPills({ ok: false, configured: false, error: "尚未配置全局 CAT 凭据" });
          renderHostEgressProfile({ ok: false, mode: "unconfigured", error: "未配置 CAT 网关或 CAT API Key" });
          egressState.profileAt = Date.now();
          egressState.regionsAt = Date.now();
          await loadHostCatAccountSummary();
          setHostCatRelaySaveStatus("已保存网关地址（尚未配置 CAT API Key）", "warn");
        }
      } catch (error) {
        if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
          setHostCatRelaySaveStatus("保存失败：" + String(error), "error");
        }
      } finally {
        hostCatRelayBusy = false;
        setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
        if (postSavePrewarm) {
          void postSavePrewarm.then(() => {
            if (reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
              maybeAutoProbeHostEgress({ allowBackground: true });
            }
          });
        }
      }
    });
    byId("host-cat-relay-clear-key")?.addEventListener("blur", () => {
      if (hostCatClearKeyArmed) disarmHostCatClearKey();
    });
    window.addEventListener("blur", () => {
      if (hostCatClearKeyArmed) disarmHostCatClearKey();
    });
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && hostCatClearKeyArmed) {
        disarmHostCatClearKey();
      }
    });
    byId("host-cat-relay-clear-key")?.addEventListener("click", async () => {
      if (hostCatRelayBusy || !isHostCatRelayOnline()) return;
      const clearBtn = byId("host-cat-relay-clear-key");
      if (!hostCatClearKeyArmed) {
        hostCatClearKeyArmed = true;
        if (clearBtn) {
          clearBtn.dataset.confirming = "true";
          clearBtn.classList.add("danger");
          clearBtn.textContent = "确认清除 CAT API Key？";
          clearBtn.title = "再次点击立即清除全局 CAT API Key（按 Esc 取消）";
        }
        clearTimeout(hostCatClearKeyTimer);
        hostCatClearKeyTimer = setTimeout(() => {
          disarmHostCatClearKey();
        }, 4e3);
        return;
      }
      disarmHostCatClearKey();
      hostCatRelayBusy = true;
      setHostCatRelayControlsDisabled(true);
      setHostEgressCheckLine("");
      setHostCatRelaySaveStatus("正在清除全局 CAT API Key…");
      const reqTargetKey = hostCatRelayTargetKey();
      const reqLoadSeq = hostCatRelayLoadSeq;
      let postClearShouldCheck = false;
      try {
        const updated = await invoke("host_cat_relay_config_put", { clearApiKey: true });
        if (hostCatRelayTargetKey() !== reqTargetKey || reqLoadSeq !== hostCatRelayLoadSeq || !isHostCatRelayOnline()) {
          return;
        }
        const keyInput = byId("host-cat-relay-key-input");
        if (keyInput) keyInput.value = "";
        setHostCatRelayKeyVisible(false);
        hostCatRelayDirty = false;
        hostCatRelayEditing = false;
        hostCatRelayLoaded = true;
        renderHostCatRelayConfig(updated);
        egressState.configFingerprint = hostEgressCheckFingerprint(updated);
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        clearHostCatAccountRetry(true);
        clearLastGoodCatSummary();
        catAccountState.summary = null;
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "config" });
        if (updated?.ready) {
          egressState.prewarmTargetKey = reqTargetKey;
          setHostCatRelaySaveStatus("已清除全局 CAT API Key，自动复用绑定节点凭据。", "ok");
          await Promise.all([
            probeHostCatRelayRegions("", { preservePillsWhileLoading: Boolean(egressState.regions) }),
            probeHostCatRelayProfile("", { silent: Boolean(egressState.profile), fresh: true }),
            !egressState.proxyInFlight ? probeHostTerminalProxyStatus() : Promise.resolve(egressState.proxyStatus),
            loadHostCatAccountSummary()
          ]);
          postClearShouldCheck = true;
        } else {
          egressState.prewarmTargetKey = reqTargetKey;
          setHostCatRelaySaveStatus("已清除全局 CAT API Key。");
          renderHostCatRelayRegionsPills({ ok: false, configured: false, error: "尚未配置全局 CAT 凭据" });
          renderHostEgressProfile({ ok: false, mode: "unconfigured", error: "未配置 CAT 网关或 CAT API Key" });
          egressState.profileAt = Date.now();
          egressState.regionsAt = Date.now();
          await loadHostCatAccountSummary();
        }
      } catch (error) {
        if (hostCatRelayTargetKey() === reqTargetKey && reqLoadSeq === hostCatRelayLoadSeq) {
          setHostCatRelaySaveStatus("清除失败：" + String(error), "error");
        }
      } finally {
        hostCatRelayBusy = false;
        setHostCatRelayControlsDisabled(!isHostCatRelayOnline());
        if (postClearShouldCheck && reqLoadSeq === hostCatRelayLoadSeq && hostCatRelayTargetKey() === reqTargetKey && isHostCatRelayOnline()) {
          maybeAutoProbeHostEgress({ allowBackground: true });
        }
      }
    });
  }

  // desktop/workspace-config.ts
  var hostWorkspaceConfigLoading = false;
  var hostWorkspaceConfigLoaded = false;
  var hostWorkspaceConfigLoadSeq = 0;
  var hostWorkspaceConfigWasOnline = false;
  var hostProxyDirty = false;
  var hostProxyBusy = false;
  var hostProxyMode = "auto";
  var hostProxySaveDone = false;
  var hostProxySaveFeedbackTimer = 0;
  var hostConcurrencyDirty = false;
  var hostConcurrencyBusy = false;
  var hostConfigJsonBase = null;
  var hostConfigJsonBasePretty = "";
  var hostConfigJsonLatestRaw = null;
  var hostConfigJsonLatestPretty = null;
  var hostConfigConflict = false;
  var hostConfigJsonBusy = false;
  var hostConfigJsonLoading = false;
  var hostConfigEditorSeq = 0;
  function setInlineSettingsStatus(id, text, tone = "") {
    const el = byId(id);
    if (!el) return;
    el.textContent = text || "";
    if (tone) el.dataset.tone = tone;
    else el.removeAttribute("data-tone");
  }
  function normalizedHostProxyValue(raw) {
    const trimmed = String(raw || "").trim();
    return trimmed || "auto";
  }
  function hostProxyModeFromValue(val) {
    const norm = normalizedHostProxyValue(val).toLowerCase();
    if (norm === "auto") return "auto";
    if (norm === "off") return "off";
    return "custom";
  }
  function currentHostProxyValue() {
    if (hostProxyMode === "auto") return "auto";
    if (hostProxyMode === "off") return "off";
    return (byId("host-upstream-proxy")?.value || "").trim();
  }
  function isHostProxyDirty() {
    if (!desktopState.hostWorkspaceConfig) return false;
    const current = currentHostProxyValue();
    const saved = normalizedHostProxyValue(desktopState.hostWorkspaceConfig.upstream_proxy);
    return current !== saved;
  }
  function localizeHostProxyError(raw) {
    const maybeMessage = raw && typeof raw === "object" && "message" in raw ? raw.message : raw;
    const msg = String(maybeMessage ?? "").trim();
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
  function validateHostProxyInput(normalized) {
    if (!normalized || normalized === "auto" || normalized === "off") return "";
    if (!/^(https?|socks5h?):\/\//i.test(normalized)) {
      return "代理地址必须以 http://、https:// 或 socks5:// 开头";
    }
    try {
      const parsed = new URL(normalized);
      if (!parsed.hostname) {
        return "代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）";
      }
    } catch {
      return "代理地址格式无效，请检查主机名与端口（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）";
    }
    return "";
  }
  function validateHostConcurrencyInput() {
    const input = byId("host-max-concurrent");
    if (!input) return { ok: false, dirty: false, value: NaN, error: "" };
    const raw = input.value.trim();
    if (input.validity?.badInput || raw === "") {
      return { ok: false, dirty: false, value: NaN, error: "请输入 1–32 之间的整数" };
    }
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1 || num > 32) {
      return { ok: false, dirty: false, value: num, error: "请输入 1–32 之间的整数" };
    }
    const saved = Number(desktopState.hostWorkspaceConfig?.concurrency ?? 2);
    return { ok: true, dirty: num !== saved, value: num, error: "" };
  }
  function isHostConcurrencyDirty() {
    if (!desktopState.hostWorkspaceConfig) return false;
    const check = validateHostConcurrencyInput();
    return check.ok && check.dirty;
  }
  function setHostProxySaveButtonDone(done) {
    clearTimeout(hostProxySaveFeedbackTimer);
    hostProxySaveFeedbackTimer = 0;
    hostProxySaveDone = Boolean(done);
    const btn = byId("host-upstream-proxy-save");
    if (btn) {
      btn.classList.toggle("is-done", hostProxySaveDone);
      const labelEl = btn.querySelector(".btn-label");
      const text = hostProxySaveDone ? "✓ 已保存" : "保存";
      if (labelEl) labelEl.textContent = text;
      else btn.textContent = text;
    }
    if (hostProxySaveDone) {
      hostProxySaveFeedbackTimer = setTimeout(() => {
        setHostProxySaveButtonDone(false);
      }, 1600);
    }
    updateHostProxyButtons();
  }
  function updateHostProxyButtons() {
    const online = isHostCatRelayOnline();
    const modeGroup = byId("host-upstream-proxy-mode");
    const customRow = byId("host-upstream-proxy-custom-row");
    const input = byId("host-upstream-proxy");
    const saveBtn = byId("host-upstream-proxy-save");
    const form = byId("host-upstream-proxy-form");
    if (form) form.dataset.offline = String(!online);
    const readyToEdit = online && Boolean(desktopState.hostWorkspaceConfig);
    if (modeGroup) {
      for (const btn of modeGroup.querySelectorAll("button[data-proxy-mode]")) {
        btn.setAttribute("aria-pressed", String(btn.dataset.proxyMode === hostProxyMode));
        btn.disabled = !readyToEdit || hostProxyBusy;
      }
    }
    if (customRow) customRow.hidden = hostProxyMode !== "custom";
    if (input) input.disabled = !readyToEdit || hostProxyBusy || hostProxyMode !== "custom";
    hostProxyDirty = readyToEdit && isHostProxyDirty();
    if (saveBtn) saveBtn.disabled = !readyToEdit || hostProxyBusy || !hostProxyDirty;
  }
  function setHostProxyMode(mode, focusInput = false) {
    hostProxyMode = mode === "auto" || mode === "off" || mode === "custom" ? mode : "auto";
    updateHostProxyButtons();
    if (focusInput && hostProxyMode === "custom") {
      byId("host-upstream-proxy")?.focus();
    }
  }
  function updateHostConcurrencyButtons() {
    const online = isHostCatRelayOnline();
    const input = byId("host-max-concurrent");
    const saveBtn = byId("host-max-concurrent-save");
    const form = byId("host-concurrency-form");
    if (form) form.dataset.offline = String(!online);
    if (input) input.disabled = !online || hostConcurrencyBusy;
    hostConcurrencyDirty = online && isHostConcurrencyDirty();
    if (saveBtn) saveBtn.disabled = !online || hostConcurrencyBusy || !hostConcurrencyDirty;
  }
  function renderHostWorkspaceConfig(cfg, forceReset = false) {
    if (!cfg || typeof cfg !== "object") return;
    desktopState.hostWorkspaceConfig = cfg;
    const proxyInput = byId("host-upstream-proxy");
    if (forceReset || !hostProxyDirty) {
      const saved = normalizedHostProxyValue(cfg.upstream_proxy);
      hostProxyMode = hostProxyModeFromValue(saved);
      if (proxyInput) {
        proxyInput.value = hostProxyMode === "custom" ? saved : "";
      }
    }
    const concInput = byId("host-max-concurrent");
    if (concInput && (forceReset || !hostConcurrencyDirty && document.activeElement !== concInput && validateHostConcurrencyInput().ok)) {
      concInput.value = String(cfg.concurrency ?? 2);
      if (forceReset) setInlineSettingsStatus("host-max-concurrent-status", "");
    }
    updateHostProxyButtons();
    updateHostConcurrencyButtons();
  }
  async function loadHostWorkspaceConfig(force = false) {
    if (!isHostCatRelayOnline()) return null;
    if (hostWorkspaceConfigLoading && !force) return null;
    const seq = ++hostWorkspaceConfigLoadSeq;
    hostWorkspaceConfigLoading = true;
    try {
      const isInitialOnlineLoad = !hostWorkspaceConfigLoaded;
      const cfg = await invoke("host_workspace_config_get");
      if (seq !== hostWorkspaceConfigLoadSeq || !isHostCatRelayOnline()) return null;
      hostWorkspaceConfigLoaded = true;
      renderHostWorkspaceConfig(cfg, isInitialOnlineLoad);
      return cfg;
    } catch (error) {
      if (seq !== hostWorkspaceConfigLoadSeq) return null;
      setInlineSettingsStatus("host-upstream-proxy-status", "读取配置失败：" + String(error), "error");
      return null;
    } finally {
      if (seq === hostWorkspaceConfigLoadSeq) hostWorkspaceConfigLoading = false;
    }
  }
  function syncHostWorkspaceConfigPanel(forceLoad = false) {
    const online = isHostCatRelayOnline();
    const jsonOpenBtn = byId("host-open-config-json");
    if (jsonOpenBtn) jsonOpenBtn.disabled = !online;
    if (!online) {
      hostWorkspaceConfigLoadSeq++;
      hostWorkspaceConfigLoading = false;
      hostWorkspaceConfigWasOnline = false;
      hostWorkspaceConfigLoaded = false;
      desktopState.hostWorkspaceConfig = null;
      hostProxyDirty = false;
      setHostProxySaveButtonDone(false);
      hostConcurrencyDirty = false;
      updateHostProxyButtons();
      updateHostConcurrencyButtons();
      setInlineSettingsStatus("host-upstream-proxy-status", "");
      setInlineSettingsStatus("host-max-concurrent-status", "");
      const dialog = byId("host-config-editor");
      if (dialog?.open) {
        const saveBtn = byId("host-config-save");
        if (saveBtn) saveBtn.disabled = true;
        setInlineSettingsStatus("host-config-status", "工作区未启动，暂无法保存配置", "warn");
      }
      return;
    }
    updateHostProxyButtons();
    updateHostConcurrencyButtons();
    if (!hostWorkspaceConfigWasOnline) {
      hostWorkspaceConfigWasOnline = true;
      hostWorkspaceConfigLoaded = false;
    }
    if (getCurrentPage() === "settings" && (forceLoad || !hostWorkspaceConfigLoaded) && !hostWorkspaceConfigLoading) {
      void loadHostWorkspaceConfig(forceLoad);
    }
  }
  function validateHostConfigJson() {
    const field = byId("host-config-json");
    const saveBtn = byId("host-config-save");
    const discardBtn = byId("host-config-discard");
    if (!field || !saveBtn) return null;
    if (hostConfigJsonLoading || hostConfigJsonBusy) {
      saveBtn.disabled = true;
      if (discardBtn) discardBtn.disabled = true;
      return null;
    }
    let parsed;
    try {
      parsed = JSON.parse(field.value);
    } catch (err) {
      field.setAttribute("aria-invalid", "true");
      const msg = err instanceof Error ? err.message : "";
      const detail = msg ? "（" + msg + "）" : "";
      setInlineSettingsStatus("host-config-status", "JSON 格式有误，请检查引号、逗号和括号" + detail, "error");
      saveBtn.disabled = true;
      if (discardBtn) {
        discardBtn.hidden = false;
        discardBtn.disabled = false;
      }
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      field.setAttribute("aria-invalid", "true");
      setInlineSettingsStatus("host-config-status", "根节点必须为 JSON 对象（{ ... }）", "error");
      saveBtn.disabled = true;
      if (discardBtn) {
        discardBtn.hidden = false;
        discardBtn.disabled = false;
      }
      return null;
    }
    const configObj = parsed;
    field.removeAttribute("aria-invalid");
    const serialized = JSON.stringify(configObj);
    const dirty = hostConfigJsonBase !== null && serialized !== hostConfigJsonBase;
    if (discardBtn) {
      discardBtn.hidden = !dirty && !hostConfigConflict;
      discardBtn.disabled = false;
    }
    if (!isHostCatRelayOnline()) {
      saveBtn.disabled = true;
      setInlineSettingsStatus("host-config-status", "工作区未启动，暂无法保存配置", "warn");
      return configObj;
    }
    if (hostConfigConflict) {
      saveBtn.disabled = true;
      setInlineSettingsStatus(
        "host-config-status",
        "配置已发生变化。请先复制要保留的修改，再点击「撤销修改」载入当前配置。",
        "warn"
      );
      return configObj;
    }
    saveBtn.disabled = !dirty;
    setInlineSettingsStatus(
      "host-config-status",
      dirty ? "JSON 格式正确，尚未保存" : "当前无未保存更改",
      dirty ? "warn" : ""
    );
    return configObj;
  }
  function resetWorkspaceConfigCache() {
    hostWorkspaceConfigLoadSeq++;
    hostWorkspaceConfigLoaded = false;
    desktopState.hostWorkspaceConfig = null;
    hostProxyDirty = false;
    setHostProxySaveButtonDone(false);
    hostConcurrencyDirty = false;
  }
  function initWorkspaceConfig() {
    byId("host-upstream-proxy-mode")?.addEventListener("click", (event) => {
      const btn = event.target instanceof Element ? event.target.closest("button[data-proxy-mode]") : null;
      if (!btn || btn.disabled) return;
      if (hostProxySaveDone) setHostProxySaveButtonDone(false);
      setHostProxyMode(btn.dataset.proxyMode, btn.dataset.proxyMode === "custom");
      setInlineSettingsStatus("host-upstream-proxy-status", hostProxyDirty ? "有未保存的更改" : "");
    });
    byId("host-upstream-proxy")?.addEventListener("input", () => {
      if (hostProxySaveDone) setHostProxySaveButtonDone(false);
      updateHostProxyButtons();
      setInlineSettingsStatus("host-upstream-proxy-status", hostProxyDirty ? "有未保存的更改" : "");
    });
    byId("host-upstream-proxy-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (hostProxyBusy || !isHostCatRelayOnline() || !isHostProxyDirty()) return;
      const input = byId("host-upstream-proxy");
      const normalized = currentHostProxyValue();
      if (hostProxyMode === "custom" && !normalized) {
        setInlineSettingsStatus("host-upstream-proxy-status", "请填写代理地址（如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080）", "error");
        input?.focus();
        return;
      }
      const validationErr = validateHostProxyInput(normalized);
      if (validationErr) {
        setInlineSettingsStatus("host-upstream-proxy-status", validationErr, "error");
        input?.focus();
        return;
      }
      hostProxyBusy = true;
      updateHostProxyButtons();
      setInlineSettingsStatus("host-upstream-proxy-status", "正在保存…");
      try {
        const latest = await invoke("host_workspace_config_get").catch(() => desktopState.hostWorkspaceConfig);
        const next = structuredClone(latest || {});
        delete next.cat_relay;
        next.upstream_proxy = normalized;
        if ((normalized === "auto" || normalized === "off") && next.proxy_mode === "global") {
          next.proxy_mode = "rules";
        }
        await invoke("host_workspace_config_put", { payload: next });
        const fresh = await invoke("host_workspace_config_get").catch(() => next);
        hostProxyDirty = false;
        hostWorkspaceConfigLoaded = true;
        renderHostWorkspaceConfig(fresh);
        setInlineSettingsStatus("host-upstream-proxy-status", "");
        setHostProxySaveButtonDone(true);
      } catch (error) {
        setInlineSettingsStatus("host-upstream-proxy-status", "保存失败：" + localizeHostProxyError(error), "error");
      } finally {
        hostProxyBusy = false;
        updateHostProxyButtons();
      }
    });
    byId("host-max-concurrent")?.addEventListener("input", () => {
      updateHostConcurrencyButtons();
      const check = validateHostConcurrencyInput();
      if (!check.ok) {
        setInlineSettingsStatus("host-max-concurrent-status", check.error, "error");
      } else if (hostConcurrencyDirty) {
        setInlineSettingsStatus("host-max-concurrent-status", "有未保存的更改");
      } else {
        setInlineSettingsStatus("host-max-concurrent-status", "");
      }
    });
    byId("host-concurrency-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (hostConcurrencyBusy || !isHostCatRelayOnline()) return;
      const input = byId("host-max-concurrent");
      const check = validateHostConcurrencyInput();
      if (!check.ok) {
        setInlineSettingsStatus("host-max-concurrent-status", check.error || "请输入 1–32 之间的整数", "error");
        input?.focus();
        return;
      }
      if (!check.dirty) return;
      const val = check.value;
      hostConcurrencyBusy = true;
      updateHostConcurrencyButtons();
      setInlineSettingsStatus("host-max-concurrent-status", "正在保存…");
      try {
        const latest = await invoke("host_workspace_config_get").catch(() => desktopState.hostWorkspaceConfig);
        const next = structuredClone(latest || {});
        delete next.cat_relay;
        next.concurrency = val;
        await invoke("host_workspace_config_put", { payload: next });
        const fresh = await invoke("host_workspace_config_get").catch(() => next);
        hostConcurrencyDirty = false;
        hostWorkspaceConfigLoaded = true;
        renderHostWorkspaceConfig(fresh);
        setInlineSettingsStatus("host-max-concurrent-status", "✓ 已保存并发上限（" + val + "）", "ok");
      } catch (error) {
        setInlineSettingsStatus("host-max-concurrent-status", "保存失败：" + String(error), "error");
      } finally {
        hostConcurrencyBusy = false;
        updateHostConcurrencyButtons();
      }
    });
    byId("host-config-editor")?.addEventListener("close", () => {
      hostConfigEditorSeq++;
      hostConfigJsonLoading = false;
    });
    byId("host-open-config-json")?.addEventListener("click", async () => {
      if (!isHostCatRelayOnline()) return;
      const dialog = byId("host-config-editor");
      const field = byId("host-config-json");
      const saveBtn = byId("host-config-save");
      const discardBtn = byId("host-config-discard");
      if (!dialog || !field) return;
      const seq = ++hostConfigEditorSeq;
      hostConfigJsonLoading = true;
      hostConfigConflict = false;
      hostConfigJsonLatestRaw = null;
      hostConfigJsonLatestPretty = null;
      field.readOnly = true;
      field.removeAttribute("aria-invalid");
      field.value = "";
      if (saveBtn) saveBtn.disabled = true;
      if (discardBtn) discardBtn.hidden = true;
      setInlineSettingsStatus("host-config-status", "正在读取完整配置…");
      if (!dialog.open) dialog.showModal();
      try {
        const cfg = await invoke("host_workspace_config_get");
        if (seq !== hostConfigEditorSeq || !dialog.open) return;
        desktopState.hostWorkspaceConfig = cfg;
        hostWorkspaceConfigLoaded = true;
        hostConfigJsonBase = JSON.stringify(cfg);
        hostConfigJsonBasePretty = JSON.stringify(cfg, null, 2);
        field.value = hostConfigJsonBasePretty;
        field.readOnly = false;
        setInlineSettingsStatus("host-config-status", "已加载当前配置");
        field.focus();
      } catch (error) {
        if (seq !== hostConfigEditorSeq || !dialog.open) return;
        setInlineSettingsStatus("host-config-status", "读取失败：" + String(error), "error");
      } finally {
        if (seq === hostConfigEditorSeq) {
          hostConfigJsonLoading = false;
          if (hostConfigJsonBase !== null && saveBtn) saveBtn.disabled = true;
        }
      }
    });
    byId("host-config-json")?.addEventListener("input", () => {
      validateHostConfigJson();
    });
    byId("host-config-discard")?.addEventListener("click", () => {
      const field = byId("host-config-json");
      if (!field || hostConfigJsonBusy) return;
      const wasConflict = hostConfigConflict;
      const targetPretty = hostConfigJsonLatestPretty ?? hostConfigJsonBasePretty;
      hostConfigJsonBase = hostConfigJsonLatestRaw ?? hostConfigJsonBase;
      hostConfigJsonBasePretty = targetPretty;
      hostConfigConflict = false;
      hostConfigJsonLatestRaw = null;
      hostConfigJsonLatestPretty = null;
      field.value = targetPretty;
      field.removeAttribute("aria-invalid");
      validateHostConfigJson();
      setInlineSettingsStatus("host-config-status", wasConflict ? "已载入最新配置" : "已恢复当前配置");
      field.focus();
    });
    byId("host-config-save")?.addEventListener("click", async () => {
      if (hostConfigJsonBusy || hostConfigJsonLoading || hostConfigConflict || !isHostCatRelayOnline()) return;
      const parsed = validateHostConfigJson();
      if (!parsed) {
        byId("host-config-json")?.focus();
        return;
      }
      const field = byId("host-config-json");
      const saveBtn = byId("host-config-save");
      const discardBtn = byId("host-config-discard");
      hostConfigJsonBusy = true;
      if (field) field.readOnly = true;
      if (saveBtn) saveBtn.disabled = true;
      if (discardBtn) discardBtn.disabled = true;
      setInlineSettingsStatus("host-config-status", "正在保存完整配置…");
      try {
        const current = await invoke("host_workspace_config_get");
        if (hostConfigJsonBase !== null && JSON.stringify(current) !== hostConfigJsonBase) {
          desktopState.hostWorkspaceConfig = current;
          hostWorkspaceConfigLoaded = true;
          hostConfigConflict = true;
          hostConfigJsonLatestRaw = JSON.stringify(current);
          hostConfigJsonLatestPretty = JSON.stringify(current, null, 2);
          renderHostWorkspaceConfig(current, false);
          if (discardBtn) discardBtn.hidden = false;
          setInlineSettingsStatus(
            "host-config-status",
            "配置已发生变化。请先复制要保留的修改，再点击「撤销修改」载入当前配置。",
            "warn"
          );
          return;
        }
        await invoke("host_workspace_config_put", { payload: parsed });
        const fresh = await invoke("host_workspace_config_get").catch(() => parsed);
        desktopState.hostWorkspaceConfig = fresh;
        hostWorkspaceConfigLoaded = true;
        hostProxyDirty = false;
        setHostProxySaveButtonDone(false);
        hostConcurrencyDirty = false;
        setHostCatRelayDirty(false);
        setHostCatRelayLoaded(false);
        clearHostEgressCheckState();
        resetHostEgressPrewarmCache();
        renderHostWorkspaceConfig(fresh, true);
        void loadHostCatRelaySettings(true);
        if (desktopState.guestReady) sendToGuest({ type: "cat-relay-changed", kind: "config" });
        hostConfigConflict = false;
        hostConfigJsonLatestRaw = null;
        hostConfigJsonLatestPretty = null;
        hostConfigJsonBase = JSON.stringify(fresh);
        hostConfigJsonBasePretty = JSON.stringify(fresh, null, 2);
        if (field) field.value = hostConfigJsonBasePretty;
        if (discardBtn) discardBtn.hidden = true;
        setInlineSettingsStatus("host-config-status", "配置已保存", "ok");
      } catch (error) {
        setInlineSettingsStatus("host-config-status", "保存失败：" + localizeHostProxyError(error), "error");
      } finally {
        hostConfigJsonBusy = false;
        if (field) field.readOnly = false;
        if (discardBtn) discardBtn.disabled = false;
        if (hostConfigConflict) {
          if (saveBtn) saveBtn.disabled = true;
          if (discardBtn) discardBtn.hidden = false;
        } else if (hostConfigJsonBase !== null) {
          const currentValid = (() => {
            try {
              const obj = JSON.parse(field?.value || "");
              return Boolean(obj) && typeof obj === "object" && !Array.isArray(obj) && JSON.stringify(obj) !== hostConfigJsonBase;
            } catch {
              return false;
            }
          })();
          if (saveBtn) saveBtn.disabled = !currentValid || !isHostCatRelayOnline();
        }
      }
    });
  }

  // desktop/lifecycle.ts
  function render() {
    const sshActive = desktopState.activeSshHost !== null;
    const legacy = !sshActive && isLegacyVm();
    const local = !sshActive && isLocalHost();
    const signIn = legacy && desktopState.ready && !desktopState.verified && getCurrentPage() !== "settings";
    const showWorkspace = !sshActive && desktopState.ready && getCurrentPage() === "overview" && (legacy && desktopState.verified || local && (!desktopState.running || desktopState.stopping || desktopState.starting || desktopState.handingOff));
    const showGuest = desktopState.guestReady && usesGuest(getCurrentPage());
    const waitingForDirectGuest = !legacy && !showWorkspace && (!desktopState.ready || usesGuest(getCurrentPage()) && !desktopState.guestReady && !desktopState.bootFailed && !desktopState.activeSshHost?.disconnected);
    const showDirectOffline = !legacy && !sshActive && desktopState.ready && !showGuest && !waitingForDirectGuest && !showWorkspace && getCurrentPage() !== "settings" && getCurrentPage() !== "egress" && getCurrentPage() !== "remote";
    if (showGuest) {
      resetDesktopViewportScroll();
    }
    document.body.toggleAttribute("data-guest-visible", showGuest);
    if (guest) guest.inert = !showGuest;
    const stageMain = document.querySelector(".desktop-stage > main");
    if (stageMain) stageMain.hidden = showGuest;
    document.body.dataset.entry = !desktopState.ready ? "loading" : signIn ? "login" : desktopState.verified ? "workspace" : "settings";
    renderNavigation();
    syncMenuBarStatus();
    const bootLoader = byId("boot-loader");
    const bootText = byId("boot-loader-text");
    if (bootLoader) {
      bootLoader.hidden = !waitingForDirectGuest || getDockingState() !== "idle";
      if (bootText) {
        bootText.textContent = desktopState.activeSshHost ? "正在连接 SSH 主机 " + desktopState.activeSshHost.name + "…" : desktopState.targetMode === "remote_vps" ? "正在连接远程 ModelCat VPS…" : "正在启动本机工作区…";
      }
    }
    const hostHeading = byId("host-heading");
    if (hostHeading) {
      hostHeading.hidden = showGuest || waitingForDirectGuest || signIn;
    }
    const entryEl = byId("entry");
    if (entryEl) entryEl.hidden = !signIn;
    const platformEl = byId("platform");
    if (platformEl) platformEl.hidden = !signIn;
    const workspaceEl = byId("workspace");
    if (workspaceEl) workspaceEl.hidden = !showWorkspace;
    const backToSignInEl = byId("back-to-sign-in");
    if (backToSignInEl) backToSignInEl.hidden = !legacy || desktopState.verified || getCurrentPage() !== "settings";
    const accountEl = byId("account");
    if (accountEl) accountEl.hidden = !legacy || !desktopState.verified || getCurrentPage() !== "account";
    const platformLogoutBtn = byId("platform-logout");
    if (platformLogoutBtn) platformLogoutBtn.disabled = !legacy || !desktopState.verified || desktopState.busy;
    const egressPane = byId("egress");
    if (egressPane) egressPane.hidden = signIn || getCurrentPage() !== "egress";
    const remotePane = byId("remote");
    if (remotePane) remotePane.hidden = signIn || getCurrentPage() !== "remote";
    const settingsEl = byId("settings");
    if (settingsEl) settingsEl.hidden = getCurrentPage() !== "settings";
    const toolsEl = byId("tools");
    if (toolsEl) toolsEl.hidden = !legacy || !desktopState.verified || getCurrentPage() !== "tools";
    window.vmMonitor?.setVisible(legacy && desktopState.verified && desktopState.running && !desktopState.stopping && getCurrentPage() === "tools");
    const legacyOffline = legacy && desktopState.ready && desktopState.verified && getCurrentPage() !== "overview" && !navigation.pageFor(getCurrentPage())?.host && !showGuest;
    const offlineEl = byId("offline");
    if (offlineEl) offlineEl.hidden = !(showDirectOffline || legacyOffline);
    const feedback = byId(showWorkspace ? "workspace-feedback" : "host-feedback");
    if (status && feedback && status.parentNode !== feedback) feedback.append(status);
    const toolsStart = byId("tools-start-workspace");
    const toolVmState = byId("tool-vm-state");
    if (toolVmState) {
      toolVmState.textContent = !legacy ? "当前为本机模式" : desktopState.starting ? "启动中" : desktopState.stopping ? "停止中" : desktopState.running ? "运行中" : desktopState.ready && !desktopState.busy ? "已停止" : "正在检查…";
    }
    const toolsNetwork = byId("tools-network");
    if (toolsNetwork) {
      toolsNetwork.disabled = desktopState.busy || !desktopState.verified;
      toolsNetwork.textContent = desktopState.running ? "网络设置" : "启动并设置网络";
    }
    if (toolsStart) {
      toolsStart.hidden = !legacy || !desktopState.ready || desktopState.running;
      toolsStart.disabled = desktopState.busy;
      const toolsStartSpan = toolsStart.querySelector("span");
      if (toolsStartSpan) toolsStartSpan.textContent = desktopState.starting ? "正在启动…" : "启动工作区";
    }
    if (legacy && !desktopState.running && getCurrentPage() === "tools") renderToolWorkspaceState();
    window.modelcatVisuals?.stateBadge(
      byId("account-state"),
      !legacy ? "online" : desktopState.verified ? "online" : "idle",
      !legacy ? "本机模式（免平台登录）" : !desktopState.ready ? "正在检查" : desktopState.verified ? "CAT API Key 已验证" : "尚未验证"
    );
    const pathLabel = byId("path-label");
    if (pathLabel) pathLabel.textContent = desktopState.directory || "正在读取";
    const chooseBtn2 = byId("choose");
    if (chooseBtn2) chooseBtn2.disabled = !legacy || desktopState.busy || desktopState.running || !desktopState.verified;
    const storageHint = byId("storage-hint");
    if (storageHint) {
      storageHint.textContent = !legacy ? "" : desktopState.running ? "停止工作区后可以更换目录。" : !desktopState.verified && desktopState.ready ? "验证平台账号后可以选择目录。" : "";
      storageHint.hidden = !storageHint.textContent;
    }
    const start = byId("start");
    const localStopped = local && desktopState.ready && !desktopState.running && !desktopState.busy && !desktopState.stopping && !desktopState.starting && !desktopState.handingOff;
    if (start) {
      start.setAttribute("aria-disabled", String(desktopState.busy || desktopState.handingOff));
      start.dataset.state = desktopState.starting || desktopState.handingOff ? "starting" : desktopState.stopping ? "pending" : localStopped ? "stopped" : desktopState.busy && !desktopState.running ? "checking" : desktopState.running ? "online" : "idle";
      const action = byId("workspace-action");
      const label = desktopState.handingOff ? "正在打开概览" : desktopState.stopping ? "停止中" : desktopState.starting ? "启动中" : desktopState.running ? "打开概览" : desktopState.busy ? "正在检查工作区" : desktopState.startFailed ? "重试启动工作区" : local ? "点击启动工作区" : "启动工作区";
      if (action) {
        action.textContent = label;
        action.hidden = desktopState.handingOff || !(desktopState.starting || desktopState.stopping || localStopped);
      }
      start.setAttribute("aria-label", label);
      start.title = label;
      const overlay = byId("workspace-power");
      if (overlay) {
        overlay.hidden = start.dataset.state !== "idle" && start.dataset.state !== "stopped";
        window.modelcatVisuals?.setIcon(overlay, "power");
      }
    }
    const offlineTitle = byId("offline-title");
    if (offlineTitle) {
      offlineTitle.textContent = !legacy ? desktopState.targetMode === "remote_vps" ? "无法连接到远程 VPS" : desktopState.bootFailed ? "本地节点未就绪" : desktopState.starting ? "工作区正在启动" : desktopState.running ? "正在打开工作区" : "工作区已停止" : desktopState.starting ? "工作区正在启动" : desktopState.running ? "正在打开工作区" : "工作区已停止";
    }
    const offlineDetail = byId("offline-detail");
    if (offlineDetail) {
      offlineDetail.textContent = !legacy ? desktopState.targetMode === "remote_vps" ? "目标地址：" + (desktopState.targetInfo?.active_url || "未配置") + "。请在「设置 → 通用」中检查地址与令牌，或切回本机模式。" : desktopState.bootFailed ? "未能连接到 " + (desktopState.targetInfo?.active_url || "http://127.0.0.1:19701") + "，请在「设置 → 通用」中检查监听地址或重试。" : desktopState.starting || desktopState.running ? "准备就绪后将自动打开此页。" : "启动本机工作区后，即可使用此功能。" : desktopState.starting || desktopState.running ? "准备就绪后将自动打开此页。" : "启动本机工作区后，即可使用此功能。";
    }
    const offlineStart = byId("offline-start");
    if (offlineStart) {
      offlineStart.hidden = !(legacy || local || desktopState.targetMode === "remote_vps" && desktopState.bootFailed);
      offlineStart.disabled = desktopState.busy || desktopState.running && !desktopState.bootFailed && getCurrentPage() !== "tools";
      const offlineStartLabel = desktopState.bootFailed ? "重新连接" : "启动工作区";
      if (offlineStart.textContent !== offlineStartLabel) {
        offlineStart.replaceChildren(document.createTextNode(offlineStartLabel));
        window.modelcatVisuals?.setIcon(offlineStart, desktopState.bootFailed ? "refresh" : "play");
      }
    }
    const offlineSettings = byId("offline-settings");
    if (offlineSettings) offlineSettings.hidden = legacy;
    for (const el of document.querySelectorAll("[data-legacy-vm-only]")) {
      el.hidden = !legacy;
    }
    updateTargetApplyButton();
    syncHostCatRelayPanel();
    syncHostWorkspaceConfigPanel();
    updateConnectivity();
  }
  function renderToolWorkspaceState() {
    const pending = desktopState.busy && !desktopState.startFailed;
    window.modelcatVisuals?.stateBadge(
      byId("tool-status"),
      pending ? "pending" : "offline",
      desktopState.starting ? "工作区启动中" : pending ? "正在检查工作区…" : desktopState.startFailed ? "工作区启动失败" : "工作区已停止"
    );
  }
  function showStartupStage(message) {
    clearTimeout(desktopState.stageTimer);
    const statusEl2 = status;
    if (!statusEl2 || statusEl2.textContent === message) return;
    const show = () => {
      desktopState.stageShownAt = performance.now();
      statusEl2.textContent = message;
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
        statusEl2.animate(
          [{ opacity: 0.45, transform: "translateY(3px)" }, { opacity: 1, transform: "none" }],
          { duration: 160, easing: "ease-out" }
        );
      }
    };
    const delay = desktopState.stageShownAt + 900 - performance.now();
    if (delay > 0) desktopState.stageTimer = setTimeout(show, delay);
    else show();
  }
  async function startWorkspace() {
    if (desktopState.targetMode === "remote_vps") return;
    if (isLegacyVm() && (desktopState.busy || !desktopState.verified)) return;
    if (isLocalHost() && desktopState.busy) return;
    desktopState.busy = true;
    desktopState.starting = true;
    desktopState.allowArrivalMotion = getCurrentPage() === "overview" && !document.hidden && document.hasFocus();
    desktopState.startFailed = false;
    desktopState.bootFailed = false;
    desktopState.stageShownAt = -Infinity;
    const dockDuringStart = getCurrentPage() === "overview" || !navigation.pageFor(getCurrentPage())?.host;
    if (dockDuringStart) beginDocking("stage", "启动本地服务");
    render();
    showStartupStage(isLocalHost() ? "正在启动本机工作区…" : "正在检查工作区…");
    try {
      let url = "";
      if (isLocalHost()) {
        const started = await invoke("host_start_local");
        if (desktopState.stopping) {
          cancelDocking();
          return;
        }
        desktopState.targetInfo = started;
        syncTargetUi(started);
        desktopState.verified = true;
        desktopState.ready = true;
        desktopState.running = true;
        desktopState.runtimeHealth = { vm_running: true, node_running: true };
        url = buildTargetGuestUrl(started);
        if (!url) throw new Error("本机工作区未返回有效访问地址");
      } else {
        url = await invoke("vm_start", { directory: desktopState.directory });
        if (desktopState.stopping) {
          cancelDocking();
          return;
        }
        desktopState.running = true;
      }
      if (getCurrentPage() === "overview" || !navigation.pageFor(getCurrentPage())?.host) {
        desktopState.handingOff = getCurrentPage() === "overview";
        desktopState.guestReady = false;
        if (status) status.textContent = desktopState.handingOff ? "正在打开首页…" : "";
        advanceDockingToRoute();
        loadGuest(url, getCurrentPage(), desktopState.handingOff && desktopState.allowArrivalMotion);
      } else {
        cancelDocking();
        if (status) status.textContent = "";
        if (getCurrentPage() === "tools" && isLegacyVm()) window.modelcatUpdateTools?.(desktopState.running);
      }
    } catch (error) {
      cancelDocking();
      desktopState.handingOff = false;
      desktopState.startFailed = !desktopState.running;
      desktopState.bootFailed = !desktopState.running && isLocalHost();
      if (status) status.textContent = String(error);
    } finally {
      desktopState.busy = desktopState.stopping;
      desktopState.starting = false;
      clearTimeout(desktopState.stageTimer);
      render();
    }
  }
  async function retryRemoteVps() {
    if (desktopState.targetMode !== "remote_vps" || desktopState.busy) return;
    desktopState.busy = true;
    desktopState.bootFailed = false;
    if (status) status.textContent = "正在重新连接远程 VPS…";
    beginDocking("stage", "连接远程节点");
    render();
    try {
      const view = await invoke("host_target_get");
      desktopState.targetInfo = view;
      syncTargetUi(view);
      if (!view?.active_url || view.healthy === false) {
        desktopState.running = false;
        desktopState.bootFailed = true;
        cancelDocking();
        if (status) status.textContent = "无法连接到远程 VPS，请检查地址、服务状态或管理令牌。";
        return;
      }
      desktopState.running = true;
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
      desktopState.runtimeHealth = { vm_running: true, node_running: true };
      if (status) status.textContent = "";
      advanceDockingToRoute();
      loadGuest(buildTargetGuestUrl(view), usesGuest(getCurrentPage()) ? getCurrentPage() : "overview");
    } catch (error) {
      cancelDocking();
      desktopState.running = false;
      desktopState.bootFailed = true;
      if (status) status.textContent = String(error);
    } finally {
      desktopState.busy = false;
      render();
    }
  }
  function getVmLimitInput(form, key) {
    const item = form.elements.namedItem(key);
    return item instanceof HTMLInputElement ? item : null;
  }
  function syncResourceControls() {
    const form = byId("vm-limits");
    if (!form) return;
    for (const button of form.querySelectorAll("[data-step]")) {
      const input = button.parentElement?.querySelector("input");
      if (!input) continue;
      button.disabled = button.dataset.step === "-1" ? input.valueAsNumber <= Number(input.min) : Boolean(input.max) && input.valueAsNumber >= Number(input.max);
    }
    const submitBtn = form.querySelector("[type=submit]");
    if (submitBtn) {
      submitBtn.disabled = ![...form.querySelectorAll("input")].some((input) => input.value !== input.defaultValue) || !form.checkValidity();
    }
  }
  async function loadVmLimits(limits) {
    if (!isLegacyVm()) return;
    const form = byId("vm-limits");
    const feedback = byId("limits-feedback");
    const fields = form?.querySelector("fieldset");
    if (!form || !feedback || !fields) return;
    fields.disabled = true;
    try {
      const data = await invoke("vm_resources", limits ? { limits } : {});
      const saved = data.limits;
      const keys = ["cpus", "memory_gib", "disk_gib"];
      for (const key of keys) {
        const input = getVmLimitInput(form, key);
        if (input) {
          const strVal = String(saved[key]);
          input.defaultValue = strVal;
          input.value = strVal;
        }
      }
      const cpusInput = getVmLimitInput(form, "cpus");
      const memInput = getVmLimitInput(form, "memory_gib");
      const diskInput = getVmLimitInput(form, "disk_gib");
      if (cpusInput) cpusInput.max = String(data.max_cpu);
      if (memInput) memInput.max = String(data.max_memory);
      if (diskInput) diskInput.min = String(data.min_disk);
      const summaryEl = byId("resource-summary");
      if (summaryEl) {
        summaryEl.textContent = saved.cpus + " 核，" + saved.memory_gib + " GiB 内存，" + saved.disk_gib + " GiB 磁盘";
      }
      const pending = keys.some((key) => saved[key] !== data.current[key]);
      feedback.textContent = pending ? "已保存，下次启动生效" : limits ? "资源设置已保存" : "";
      fields.disabled = false;
      syncResourceControls();
    } catch (error) {
      feedback.textContent = String(error);
      const cpusInput = getVmLimitInput(form, "cpus");
      fields.disabled = !cpusInput?.value;
    }
    feedback.hidden = !feedback.textContent;
  }
  async function updateStopOnExit(enabled) {
    if (!isLegacyVm()) return;
    const error = byId("settings-error");
    const retry = byId("exit-retry");
    const feedback = byId("exit-save-status");
    if (toggle) toggle.disabled = true;
    if (retry) retry.hidden = true;
    if (error) error.hidden = true;
    if (feedback) feedback.textContent = enabled === void 0 ? "" : "正在保存运行偏好…";
    try {
      desktopState.savedStopOnExit = await invoke("vm_stop_on_exit", enabled === void 0 ? {} : { enabled });
      if (!isLegacyVm()) return;
      if (toggle) {
        toggle.checked = desktopState.savedStopOnExit;
        toggle.disabled = false;
      }
      if (enabled !== void 0 && feedback) {
        feedback.textContent = desktopState.savedStopOnExit ? "已保存，退出时会关闭工作区。" : "已保存，退出后工作区将继续运行。";
      }
    } catch (failure) {
      if (!isLegacyVm()) return;
      if (feedback) feedback.textContent = "";
      if (error) {
        error.textContent = String(failure);
        error.hidden = false;
      }
      if (toggle) toggle.checked = desktopState.savedStopOnExit;
      if (retry) retry.hidden = false;
    }
  }
  async function restoreLocalHost() {
    const action = params.get("action");
    if (action === "stopped" || action === "stop") {
      params.delete("action");
      const query = params.toString();
      history.replaceState(null, "", location.pathname + (query ? "?" + query : ""));
    }
    if (action === "stopped") {
      cancelDocking(true);
      if (desktopState.targetInfo) {
        desktopState.targetInfo = { ...desktopState.targetInfo, healthy: false };
        syncTargetUi(desktopState.targetInfo);
      }
      desktopState.verified = true;
      desktopState.ready = true;
      desktopState.running = false;
      desktopState.busy = false;
      desktopState.stopping = false;
      desktopState.starting = false;
      desktopState.handingOff = false;
      desktopState.startFailed = false;
      desktopState.bootFailed = false;
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
      if (guest) guest.src = "about:blank";
      desktopState.runtimeHealth = { vm_running: false, node_running: false };
      if (status) status.textContent = params.get("status") || "";
      setCurrentPage("overview");
      savePage();
      render();
      return;
    }
    if (action === "stop") {
      cancelDocking(true);
      desktopState.verified = true;
      desktopState.ready = true;
      desktopState.running = true;
      desktopState.busy = false;
      desktopState.stopping = false;
      setCurrentPage("overview");
      await stopWorkspace();
      return;
    }
    const started = await invoke("host_start_local");
    desktopState.targetInfo = started;
    syncTargetUi(started);
    desktopState.verified = true;
    desktopState.ready = true;
    desktopState.running = true;
    desktopState.busy = false;
    desktopState.stopping = false;
    desktopState.startFailed = false;
    desktopState.bootFailed = false;
    desktopState.runtimeHealth = { vm_running: true, node_running: true };
    if (status) status.textContent = params.get("status") || "";
    const rawHash = (location.hash || "").replace(/^#/, "").trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith("token=") ? rawHash : "";
    const requestedPageRaw = navigation.pageFor(params.get("page"))?.id || "overview";
    const requestedSection = params.get("section") || params.get("tab") || (requestedPageRaw === "settings" ? hashSection : "");
    if (params.has("section") || params.has("tab") || requestedPageRaw === "settings" && hashSection) {
      params.delete("section");
      params.delete("tab");
      const query = params.toString();
      history.replaceState(null, "", location.pathname + (query ? "?" + query : ""));
    }
    setCurrentPage(requestedPageRaw === "tools" ? "local" : requestedPageRaw === "account" ? "overview" : requestedPageRaw === "network" ? "remote" : requestedPageRaw);
    savePage();
    render();
    if (getCurrentPage() === "settings") {
      if (requestedSection) focusSettingsSection(requestedSection);
      else openSettingsTab("cat");
    } else if (getCurrentPage() === "remote" || getCurrentPage() === "egress") {
      syncHostCatRelayPanel(true);
    }
    if (usesGuest(getCurrentPage())) {
      advanceDockingToRoute();
      loadGuest(buildTargetGuestUrl(started), getCurrentPage());
    } else {
      cancelDocking(true);
    }
  }
  async function restoreRemoteVps(target) {
    desktopState.verified = true;
    desktopState.ready = true;
    desktopState.running = Boolean(target.active_url);
    desktopState.busy = false;
    desktopState.stopping = false;
    desktopState.startFailed = false;
    desktopState.bootFailed = !target.active_url;
    desktopState.runtimeHealth = { vm_running: true, node_running: target.healthy !== false };
    if (status) status.textContent = params.get("status") || "";
    const rawHash = (location.hash || "").replace(/^#/, "").trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith("token=") ? rawHash : "";
    const requestedPageRaw = navigation.pageFor(params.get("page"))?.id || "overview";
    const requestedSection = params.get("section") || params.get("tab") || (requestedPageRaw === "settings" ? hashSection : "");
    if (params.has("section") || params.has("tab") || requestedPageRaw === "settings" && hashSection) {
      params.delete("section");
      params.delete("tab");
      const query = params.toString();
      history.replaceState(null, "", location.pathname + (query ? "?" + query : ""));
    }
    if (!target.active_url) {
      cancelDocking(true);
      setCurrentPage("settings");
      savePage();
      render();
      focusSettingsSection("runtime");
      return;
    }
    setCurrentPage(requestedPageRaw === "tools" ? "local" : requestedPageRaw === "account" ? "overview" : requestedPageRaw === "network" ? "remote" : requestedPageRaw);
    savePage();
    render();
    if (getCurrentPage() === "settings") {
      if (requestedSection) focusSettingsSection(requestedSection);
      else openSettingsTab("cat");
    } else if (getCurrentPage() === "remote" || getCurrentPage() === "egress") {
      syncHostCatRelayPanel(true);
    }
    if (usesGuest(getCurrentPage())) {
      advanceDockingToRoute();
      loadGuest(buildTargetGuestUrl(target), getCurrentPage());
    } else {
      cancelDocking(true);
    }
  }
  async function restoreLegacyVm() {
    void updateStopOnExit();
    desktopState.verified = await invoke("vm_platform_verified");
    if (!desktopState.verified) {
      cancelDocking(true);
      const market = new URL("/market", await invoke("vm_platform_gateway"));
      const platformLink = byId("platform-link");
      if (platformLink) platformLink.href = market.href;
      const platformHost = byId("platform-host");
      if (platformHost) platformHost.textContent = market.host;
    }
    desktopState.directory = await invoke(desktopState.verified ? "vm_workspace_directory" : "vm_default_directory");
    desktopState.ready = true;
    desktopState.busy = desktopState.verified;
    if (status) status.textContent = params.get("status") || "";
    const rawHash = (location.hash || "").replace(/^#/, "").trim().toLowerCase();
    const hashSection = rawHash && !rawHash.startsWith("token=") ? rawHash : "";
    const requestedPage = navigation.pageFor(params.get("page"))?.id;
    const requestedSection = params.get("section") || params.get("tab") || (requestedPage === "settings" ? hashSection : "");
    if (params.has("section") || params.has("tab") || requestedPage === "settings" && hashSection) {
      params.delete("section");
      params.delete("tab");
      const query = params.toString();
      history.replaceState(null, "", location.pathname + (query ? "?" + query : ""));
    }
    await openPage(
      requestedPage && requestedPage !== "network" ? requestedPage : "overview",
      false,
      void 0,
      requestedSection ? { section: requestedSection } : null
    );
    if (!desktopState.verified && getCurrentPage() === "overview") byId("key")?.focus();
    if (!desktopState.verified) return;
    desktopState.running = await invoke("vm_attach_workspace", { directory: desktopState.directory });
    desktopState.busy = false;
    render();
    if (!desktopState.running) cancelDocking(true);
    if (desktopState.running) {
      if (params.get("action") === "stop") {
        cancelDocking(true);
        await stopWorkspace();
        return;
      }
      if (getCurrentPage() === "tools") window.modelcatUpdateTools?.(desktopState.running);
      if (getCurrentPage() === "overview" && !params.has("status") || !navigation.pageFor(getCurrentPage())?.host) await openPage(getCurrentPage());
      else cancelDocking(true);
    }
  }
  async function restore() {
    try {
      if (desktopState.activeSshHost === null) {
        await invoke("ssh_host_disconnect").catch(() => {
        });
      }
      const target = await invoke("host_target_get");
      desktopState.targetMode = target?.mode || "local_host";
      desktopState.targetInfo = target;
      syncTargetUi(target);
      if (desktopState.targetMode === "remote_vps" && getDockingState() === "active" && getDockingStep() === 0) {
        setDockingStep(0, "连接远程节点");
      }
      if (desktopState.targetMode === "local_host") {
        await restoreLocalHost();
        return;
      }
      if (desktopState.targetMode === "remote_vps") {
        await restoreRemoteVps(target);
        return;
      }
      await restoreLegacyVm();
    } catch (error) {
      cancelDocking(true);
      desktopState.ready = true;
      desktopState.busy = false;
      desktopState.bootFailed = true;
      if (status) status.textContent = String(error);
      if (!isLegacyVm()) {
        desktopState.verified = true;
        setCurrentPage("settings");
      }
      render();
      if (isLegacyVm() && !desktopState.verified && getCurrentPage() === "overview") {
        const platformStatus = byId("platform-status");
        if (platformStatus) platformStatus.textContent = "暂时无法读取本机的工作区状态，请重新打开 ModelCat。";
      }
    }
  }
  function showWorkspaceStopping() {
    detachAllNativeTerminals();
    cancelDocking(true);
    clearReturnPath();
    desktopState.workspaceArrival?.finishEarly();
    clearTimeout(desktopState.stageTimer);
    desktopState.handingOff = desktopState.starting = false;
    setCurrentPage("overview");
    desktopState.busy = true;
    desktopState.stopping = true;
    if (status) status.textContent = "";
    render();
  }
  async function stopWorkspace() {
    if (desktopState.targetMode === "remote_vps") return;
    if (desktopState.busy || !desktopState.running) return;
    if (isLocalHost()) {
      showWorkspaceStopping();
      if (status) status.textContent = "正在停止本机工作区…";
      try {
        clearGuestLoadTimer();
        const view = await invoke("host_stop_local");
        if (view) {
          desktopState.targetInfo = view;
          syncTargetUi(view);
        }
        desktopState.guestReady = false;
        desktopState.guestOrigin = "";
        if (guest) guest.src = "about:blank";
        desktopState.running = false;
        desktopState.stopping = false;
        desktopState.busy = false;
        desktopState.startFailed = false;
        desktopState.bootFailed = false;
        setCurrentPage("overview");
        desktopState.runtimeHealth = { vm_running: false, node_running: false };
        if (status) status.textContent = "";
        savePage();
        render();
      } catch (error) {
        desktopState.busy = false;
        desktopState.stopping = false;
        if (status) status.textContent = String(error);
        render();
      }
      return;
    }
    showWorkspaceStopping();
    try {
      await invoke("vm_stop");
    } catch (error) {
      desktopState.busy = false;
      desktopState.stopping = false;
      if (status) status.textContent = String(error);
      render();
    }
  }
  function initLifecycle() {
    Object.assign(window, { renderToolWorkspaceState });
    const vmLimitsForm = byId("vm-limits");
    if (vmLimitsForm) {
      vmLimitsForm.oninput = syncResourceControls;
      vmLimitsForm.onclick = (event) => {
        const button = event.target instanceof Element ? event.target.closest("[data-step]") : null;
        if (!button) return;
        const input = button.parentElement?.querySelector("input");
        if (!input) return;
        if (button.dataset.step === "1") input.stepUp();
        else input.stepDown();
        syncResourceControls();
      };
      vmLimitsForm.onsubmit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const cpus = getVmLimitInput(form, "cpus")?.valueAsNumber ?? 0;
        const memory_gib = getVmLimitInput(form, "memory_gib")?.valueAsNumber ?? 0;
        const disk_gib = getVmLimitInput(form, "disk_gib")?.valueAsNumber ?? 0;
        const limits = { cpus, memory_gib, disk_gib };
        void loadVmLimits(limits);
      };
    }
    const startBtn = byId("start");
    if (startBtn) {
      startBtn.onclick = () => {
        if (desktopState.busy || desktopState.handingOff) return;
        if (desktopState.running) void openPage("overview", true);
        else void startWorkspace();
      };
    }
    const offlineStartBtn = byId("offline-start");
    if (offlineStartBtn) {
      offlineStartBtn.onclick = () => {
        if (desktopState.targetMode === "remote_vps") void retryRemoteVps();
        else void startWorkspace();
      };
    }
    const toolsStartWorkspaceBtn = byId("tools-start-workspace");
    if (toolsStartWorkspaceBtn) {
      toolsStartWorkspaceBtn.onclick = () => {
        void startWorkspace();
      };
    }
    const offlineSettingsBtn = byId("offline-settings");
    if (offlineSettingsBtn) {
      offlineSettingsBtn.onclick = () => {
        void openPage("settings", true, void 0, { section: "runtime" });
      };
    }
    const platformLogoutBtn = byId("platform-logout");
    if (platformLogoutBtn) {
      platformLogoutBtn.onclick = async () => {
        if (!isLegacyVm() || desktopState.busy || !desktopState.verified) return;
        desktopState.busy = true;
        desktopState.stopping = true;
        platformLogoutBtn.textContent = desktopState.running ? "正在停止工作区并退出…" : "正在退出…";
        if (status) status.textContent = "";
        render();
        try {
          await invoke("vm_logout_platform");
          location.replace(location.pathname);
        } catch (error) {
          if (status) status.textContent = "退出平台账号失败：" + String(error);
          desktopState.stopping = desktopState.busy = false;
          platformLogoutBtn.textContent = "退出平台账号";
          render();
        }
      };
    }
    const backToSignInBtn = byId("back-to-sign-in");
    if (backToSignInBtn) {
      backToSignInBtn.onclick = () => {
        void openPage("overview", true);
      };
    }
    const toolsNetworkBtn = byId("tools-network");
    if (toolsNetworkBtn) {
      toolsNetworkBtn.onclick = async (event) => {
        const origin = hostOrigin(event.currentTarget);
        if (!desktopState.running && (isLegacyVm() || isLocalHost())) await startWorkspace();
        if (desktopState.running && getCurrentPage() === origin.page) {
          rememberOrigin(origin);
          await openPage("network", true);
        }
      };
    }
    if (toggle) {
      const toggleEl = toggle;
      toggleEl.onchange = () => {
        void updateStopOnExit(toggleEl.checked);
      };
    }
    const exitRetryBtn = byId("exit-retry");
    if (exitRetryBtn) {
      exitRetryBtn.onclick = () => {
        void updateStopOnExit();
      };
    }
    const chooseDirBtn = byId("choose");
    if (chooseDirBtn) {
      chooseDirBtn.onclick = async () => {
        if (!isLegacyVm()) return;
        desktopState.busy = true;
        render();
        try {
          const selected = await invoke("vm_choose_directory", { directory: desktopState.directory });
          if (selected) {
            desktopState.directory = selected;
            if (status) status.textContent = "";
          }
        } catch (error) {
          if (status) status.textContent = String(error);
        } finally {
          desktopState.busy = false;
          render();
        }
      };
    }
    const platformForm = byId("platform-form");
    if (platformForm) {
      platformForm.onsubmit = async (event) => {
        event.preventDefault();
        if (!isLegacyVm() || desktopState.verifying || desktopState.verified) return;
        if (navigator.onLine === false) {
          updateConnectivity();
          return;
        }
        const submit = byId("platform-submit");
        const key = byId("key");
        const feedback = byId("platform-status");
        if (!submit || !key || !feedback) return;
        desktopState.verifying = true;
        desktopState.verificationFailed = false;
        desktopState.verificationInterrupted = false;
        key.readOnly = true;
        key.removeAttribute("aria-invalid");
        submit.disabled = true;
        submit.textContent = "正在验证…";
        feedback.textContent = "";
        try {
          await invoke("vm_verify_platform", { key: key.value });
          key.value = "";
          desktopState.verified = true;
          await openPage("overview", true);
        } catch (error) {
          desktopState.verificationFailed = true;
          const message = String(error);
          feedback.textContent = message;
          if (/拒绝了此 API Key|API Key 格式无效|API Key 验证失败/.test(message)) key.setAttribute("aria-invalid", "true");
        } finally {
          desktopState.verifying = false;
          key.readOnly = false;
          submit.disabled = false;
          submit.textContent = desktopState.verificationFailed ? "重试验证" : "验证并继续";
          updateConnectivity();
          if (desktopState.verificationFailed && getCurrentPage() === "overview") key.focus();
        }
      };
    }
  }

  // desktop/ssh-hosts.ts
  var sshDeleteArmedId = null;
  var sshDeleteArmTimer = 0;
  var sshHealthPollTimer = 0;
  var sshHealthCheckInFlight = false;
  var sshDialogEditingId = null;
  var sshDialogEditingOriginal = null;
  var sshDialogConnectingHostId = null;
  var sshDialogAutoFilledName = "";
  var sshConnectSeq = 0;
  var sshConnectInFlight = false;
  var sshSwitchToLocalInFlight = false;
  var pendingSwitchHost = null;
  var connectingHostIds = /* @__PURE__ */ new Set();
  var backgroundConnectingHostIds = /* @__PURE__ */ new Set();
  var backgroundConnectGen = /* @__PURE__ */ new Map();
  var backgroundConnectInFlight = /* @__PURE__ */ new Map();
  var explicitlyDisconnectedHostIds = /* @__PURE__ */ new Set();
  var droppedHostIds = /* @__PURE__ */ new Set();
  var disconnectingHostIds = /* @__PURE__ */ new Set();
  var deletingHostIds = /* @__PURE__ */ new Set();
  var hasLoadedSshHostsRoster = false;
  var sshHostsListEpoch = 0;
  var SSH_AUTOCONNECT_STORAGE_KEY = "modelcat.ssh.autoconnect.v1";
  var SSH_AUTOCONNECT_MAX_HOSTS = 16;
  var hasTriggeredStartupSshReconnect = false;
  var startupOnlineRetryBound = false;
  function loadPersistedSshAutoConnectIds() {
    try {
      const raw = localStorage.getItem(SSH_AUTOCONNECT_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      const result = [];
      const seen = /* @__PURE__ */ new Set();
      for (const item of parsed) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        result.push(trimmed);
        if (result.length >= SSH_AUTOCONNECT_MAX_HOSTS) break;
      }
      return result;
    } catch {
      return [];
    }
  }
  function savePersistedSshAutoConnectIds(ids) {
    try {
      const clean = [];
      const seen = /* @__PURE__ */ new Set();
      for (const id of ids) {
        const trimmed = typeof id === "string" ? id.trim() : "";
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        clean.push(trimmed);
      }
      const capped = clean.length > SSH_AUTOCONNECT_MAX_HOSTS ? clean.slice(clean.length - SSH_AUTOCONNECT_MAX_HOSTS) : clean;
      localStorage.setItem(SSH_AUTOCONNECT_STORAGE_KEY, JSON.stringify(capped));
    } catch {
    }
  }
  function rememberSshAutoConnectHost(id) {
    const trimmed = typeof id === "string" ? id.trim() : "";
    if (!trimmed) return;
    const current = loadPersistedSshAutoConnectIds();
    const filtered = current.filter((existing) => existing !== trimmed);
    filtered.push(trimmed);
    savePersistedSshAutoConnectIds(filtered);
  }
  function forgetSshAutoConnectHost(id) {
    const trimmed = typeof id === "string" ? id.trim() : "";
    if (!trimmed) return;
    const current = loadPersistedSshAutoConnectIds();
    if (!current.includes(trimmed)) return;
    savePersistedSshAutoConnectIds(current.filter((existing) => existing !== trimmed));
  }
  function pruneSshAutoConnectHosts(validIds) {
    const current = loadPersistedSshAutoConnectIds();
    if (current.length === 0) return;
    const next = current.filter((id) => validIds.has(id));
    if (next.length !== current.length) {
      savePersistedSshAutoConnectIds(next);
    }
  }
  function triggerStartupSshAutoReconnect() {
    if (hasTriggeredStartupSshReconnect) return;
    const persistedIds = loadPersistedSshAutoConnectIds();
    if (persistedIds.length === 0) {
      hasTriggeredStartupSshReconnect = true;
      return;
    }
    if (!isNavigatorOnline()) {
      if (!startupOnlineRetryBound) {
        startupOnlineRetryBound = true;
        window.addEventListener(
          "online",
          () => {
            startupOnlineRetryBound = false;
            triggerStartupSshAutoReconnect();
          },
          { once: true }
        );
      }
      return;
    }
    hasTriggeredStartupSshReconnect = true;
    for (const id of persistedIds) {
      const host = desktopState.sshHosts.find((h) => h.id === id);
      if (!host) continue;
      if (host.connected) continue;
      if (desktopState.activeSshHost?.host_id === id) continue;
      if (explicitlyDisconnectedHostIds.has(id)) continue;
      if (connectingHostIds.has(id) || backgroundConnectingHostIds.has(id)) continue;
      void connectSshHostInBackground(id, { activateSidebar: false, auto: true });
    }
  }
  function bumpBackgroundConnectGen(hostId) {
    const next = (backgroundConnectGen.get(hostId) ?? 0) + 1;
    backgroundConnectGen.set(hostId, next);
    return next;
  }
  var backgroundReconnectTimers = /* @__PURE__ */ new Map();
  var EDIT_HOST_ICON_SVG = '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.3 2.7a1.5 1.5 0 0 1 2.1 2.1L5.6 12.6 2.5 13.5l.9-3.1 7.9-7.7Z"/></svg>';
  var SSH_HEALTH_POLL_MS = 5e3;
  var SSH_ONLINE_SETTLE_DELAY_MS = 500;
  var SSH_AUTO_RECONNECT_BACKOFF_MS = [2e3, 5e3, 1e4, 2e4, 3e4];
  var SSH_GUEST_PAGES = /* @__PURE__ */ new Set(["overview", "requests", "models", "local", "terminal"]);
  var NON_RETRYABLE_SSH_ERROR_PATTERNS = [
    "认证失败",
    "permission denied",
    "authentication failed",
    "publickey",
    "指纹校验失败",
    "host key verification failed"
  ];
  var sshAutoReconnect = {
    timer: 0,
    hostId: null,
    attempts: 0,
    status: "idle",
    pendingOnVisible: false,
    resetAttemptsAfterBusy: false
  };
  function isNavigatorOnline() {
    return typeof navigator === "undefined" || navigator.onLine !== false;
  }
  function isNonRetryableSshError(error) {
    const normalized = (error || "").trim().toLowerCase();
    if (!normalized) return false;
    return NON_RETRYABLE_SSH_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern));
  }
  function clearSshAutoReconnectTimer() {
    clearTimeout(sshAutoReconnect.timer);
    sshAutoReconnect.timer = 0;
  }
  function cancelSshAutoReconnect() {
    clearSshAutoReconnectTimer();
    sshAutoReconnect.hostId = null;
    sshAutoReconnect.attempts = 0;
    sshAutoReconnect.status = "idle";
    sshAutoReconnect.pendingOnVisible = false;
    sshAutoReconnect.resetAttemptsAfterBusy = false;
  }
  function clearBackgroundReconnectTimer(entry) {
    clearTimeout(entry.timer);
    entry.timer = 0;
  }
  function cancelBackgroundSshReconnect(hostId) {
    if (hostId) {
      const entry = backgroundReconnectTimers.get(hostId);
      if (entry) {
        clearBackgroundReconnectTimer(entry);
        backgroundReconnectTimers.delete(hostId);
      }
      return;
    }
    for (const entry of backgroundReconnectTimers.values()) {
      clearBackgroundReconnectTimer(entry);
    }
    backgroundReconnectTimers.clear();
  }
  function scheduleBackgroundSshReconnect(hostId, opts = {}) {
    if (!hostId) return;
    if (desktopState.activeSshHost?.host_id === hostId) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    if (explicitlyDisconnectedHostIds.has(hostId) || !droppedHostIds.has(hostId)) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    const hostRecord = desktopState.sshHosts.find((h) => h.id === hostId);
    if (!hostRecord || hostRecord.connected) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    if (connectingHostIds.has(hostId) || backgroundConnectingHostIds.has(hostId)) {
      const existing = backgroundReconnectTimers.get(hostId);
      if (existing) clearBackgroundReconnectTimer(existing);
      return;
    }
    let entry = backgroundReconnectTimers.get(hostId);
    if (!entry || opts.resetAttempts) {
      if (entry) clearBackgroundReconnectTimer(entry);
      entry = {
        timer: 0,
        attempts: 0,
        status: "idle",
        pendingOnVisible: false
      };
      backgroundReconnectTimers.set(hostId, entry);
    }
    if (isNonRetryableSshError(hostRecord.error || "")) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "non_retryable";
      entry.pendingOnVisible = false;
      return;
    }
    if (!isNavigatorOnline()) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "waiting_online";
      entry.pendingOnVisible = false;
      return;
    }
    if (entry.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "exhausted";
      entry.pendingOnVisible = false;
      return;
    }
    if (!isHostVisible()) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "paused_hidden";
      entry.pendingOnVisible = true;
      return;
    }
    clearBackgroundReconnectTimer(entry);
    const delayMs = opts.delayMs ?? SSH_AUTO_RECONNECT_BACKOFF_MS[entry.attempts];
    entry.status = "scheduled";
    entry.pendingOnVisible = false;
    entry.timer = window.setTimeout(() => {
      const latest = backgroundReconnectTimers.get(hostId);
      if (!latest) return;
      latest.timer = 0;
      void runBackgroundSshReconnectAttempt(hostId);
    }, delayMs);
  }
  async function runBackgroundSshReconnectAttempt(hostId) {
    const entry = backgroundReconnectTimers.get(hostId);
    if (!entry) return;
    if (desktopState.activeSshHost?.host_id === hostId || explicitlyDisconnectedHostIds.has(hostId) || !droppedHostIds.has(hostId)) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    const hostRecord = desktopState.sshHosts.find((h) => h.id === hostId);
    if (!hostRecord || hostRecord.connected) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    if (connectingHostIds.has(hostId) || backgroundConnectingHostIds.has(hostId)) {
      return;
    }
    if (isNonRetryableSshError(hostRecord.error || "")) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "non_retryable";
      return;
    }
    if (!isNavigatorOnline()) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "waiting_online";
      return;
    }
    if (!isHostVisible()) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "paused_hidden";
      entry.pendingOnVisible = true;
      return;
    }
    if (entry.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
      clearBackgroundReconnectTimer(entry);
      entry.status = "exhausted";
      return;
    }
    const res = await connectSshHostInBackground(hostId, { activateSidebar: false, auto: true });
    if (res.ok) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    const latest = backgroundReconnectTimers.get(hostId);
    if (!latest || explicitlyDisconnectedHostIds.has(hostId) || !droppedHostIds.has(hostId)) {
      cancelBackgroundSshReconnect(hostId);
      return;
    }
    latest.attempts += 1;
    if (isNonRetryableSshError(res.error || "")) {
      clearBackgroundReconnectTimer(latest);
      latest.status = "non_retryable";
      return;
    }
    scheduleBackgroundSshReconnect(hostId);
  }
  function scheduleSshAutoReconnect(opts = {}) {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) {
      cancelSshAutoReconnect();
      return;
    }
    if (desktopState.sshBusy) {
      clearSshAutoReconnectTimer();
      return;
    }
    if (sshAutoReconnect.hostId !== active.host_id || opts.resetAttempts) {
      sshAutoReconnect.hostId = active.host_id;
      sshAutoReconnect.attempts = 0;
      sshAutoReconnect.pendingOnVisible = false;
    }
    if (isNonRetryableSshError(active.error)) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "non_retryable";
      sshAutoReconnect.pendingOnVisible = false;
      return;
    }
    if (!isNavigatorOnline()) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "waiting_online";
      sshAutoReconnect.pendingOnVisible = false;
      return;
    }
    if (sshAutoReconnect.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "exhausted";
      sshAutoReconnect.pendingOnVisible = false;
      return;
    }
    if (!isHostVisible()) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "paused_hidden";
      sshAutoReconnect.pendingOnVisible = true;
      return;
    }
    clearSshAutoReconnectTimer();
    const delayMs = opts.delayMs ?? SSH_AUTO_RECONNECT_BACKOFF_MS[sshAutoReconnect.attempts];
    const expectedHostId = active.host_id;
    sshAutoReconnect.status = "scheduled";
    sshAutoReconnect.pendingOnVisible = false;
    sshAutoReconnect.timer = window.setTimeout(() => {
      sshAutoReconnect.timer = 0;
      void runSshAutoReconnectAttempt(expectedHostId);
    }, delayMs);
  }
  async function runSshAutoReconnectAttempt(expectedHostId) {
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected || active.host_id !== expectedHostId) {
      cancelSshAutoReconnect();
      renderSshHostUi();
      return;
    }
    if (desktopState.sshBusy) return;
    if (isNonRetryableSshError(active.error)) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "non_retryable";
      renderSshHostUi();
      return;
    }
    if (!isNavigatorOnline()) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "waiting_online";
      renderSshHostUi();
      return;
    }
    if (!isHostVisible()) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "paused_hidden";
      sshAutoReconnect.pendingOnVisible = true;
      renderSshHostUi();
      return;
    }
    if (sshAutoReconnect.attempts >= SSH_AUTO_RECONNECT_BACKOFF_MS.length) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "exhausted";
      renderSshHostUi();
      return;
    }
    await connectSshHost(expectedHostId, { auto: true });
  }
  function onSshInvoluntaryDisconnect() {
    scheduleSshAutoReconnect({ resetAttempts: true });
  }
  function pauseSshAutoReconnectForHidden() {
    for (const entry of backgroundReconnectTimers.values()) {
      if (entry.status === "scheduled") {
        clearBackgroundReconnectTimer(entry);
        entry.status = "paused_hidden";
        entry.pendingOnVisible = true;
      }
    }
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    if (sshAutoReconnect.status === "scheduled") {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "paused_hidden";
      sshAutoReconnect.pendingOnVisible = true;
      renderSshHostUi();
    }
  }
  function resumeSshAutoReconnectOnVisible() {
    for (const hostId of droppedHostIds) {
      if (desktopState.activeSshHost?.host_id === hostId) continue;
      if (explicitlyDisconnectedHostIds.has(hostId)) continue;
      const entry = backgroundReconnectTimers.get(hostId);
      if (entry && entry.status === "non_retryable") continue;
      scheduleBackgroundSshReconnect(hostId, { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    }
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    if (desktopState.sshBusy) {
      sshAutoReconnect.resetAttemptsAfterBusy = true;
      return;
    }
    if (isNonRetryableSshError(active.error)) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "non_retryable";
      renderSshHostUi();
      return;
    }
    if (!isNavigatorOnline()) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "waiting_online";
      renderSshHostUi();
      return;
    }
    clearSshAutoReconnectTimer();
    sshAutoReconnect.hostId = active.host_id;
    sshAutoReconnect.attempts = 0;
    sshAutoReconnect.pendingOnVisible = false;
    void runSshAutoReconnectAttempt(active.host_id);
  }
  function handleSshNetworkOnline() {
    if (hasAnyConnectedSshTunnel() && isHostVisible() && !desktopState.sshBusy) {
      void probeAllSshTunnelsOnce();
    }
    for (const hostId of droppedHostIds) {
      if (desktopState.activeSshHost?.host_id === hostId) continue;
      if (explicitlyDisconnectedHostIds.has(hostId)) continue;
      if (!isNavigatorOnline()) continue;
      scheduleBackgroundSshReconnect(hostId, { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    }
    const active = desktopState.activeSshHost;
    if (!active) return;
    if (desktopState.sshBusy) {
      sshAutoReconnect.resetAttemptsAfterBusy = true;
      return;
    }
    if (!active.disconnected) {
      return;
    }
    if (isNonRetryableSshError(active.error)) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "non_retryable";
      renderSshHostUi();
      return;
    }
    if (!isNavigatorOnline()) return;
    scheduleSshAutoReconnect({ resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS });
    renderSshHostUi();
  }
  function handleSshNetworkOffline() {
    for (const [hostId, entry] of backgroundReconnectTimers.entries()) {
      clearBackgroundReconnectTimer(entry);
      entry.pendingOnVisible = false;
      const hostRecord = desktopState.sshHosts.find((h) => h.id === hostId);
      if (!isNonRetryableSshError(hostRecord?.error || "")) {
        entry.status = "waiting_online";
      }
    }
    const active = desktopState.activeSshHost;
    if (!active || !active.disconnected) return;
    clearSshAutoReconnectTimer();
    sshAutoReconnect.pendingOnVisible = false;
    if (!isNonRetryableSshError(active.error)) {
      sshAutoReconnect.status = "waiting_online";
    }
    renderSshHostUi();
  }
  function clearSshDeleteArm() {
    clearTimeout(sshDeleteArmTimer);
    sshDeleteArmTimer = 0;
    sshDeleteArmedId = null;
  }
  function isGuestOnLocalOrigin() {
    if (desktopState.targetMode !== "local_host" || !desktopState.guestReady || !desktopState.guestOrigin) {
      return false;
    }
    const localUrl = desktopState.targetInfo?.active_url;
    if (!localUrl) return false;
    try {
      return new URL(localUrl).origin === desktopState.guestOrigin;
    } catch {
      return false;
    }
  }
  function hasAnyConnectedSshTunnel() {
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) return true;
    return desktopState.sshHosts.some((h) => Boolean(h.connected));
  }
  function buildTerminalHostsPayload() {
    const localLabel = desktopState.targetMode === "remote_vps" && desktopState.targetInfo?.remote_label?.trim() ? desktopState.targetInfo.remote_label.trim() : "本机";
    const hosts = [
      {
        id: "local",
        label: localLabel,
        kind: "local",
        connected: desktopState.targetMode === "local_host" ? Boolean(desktopState.running && !desktopState.bootFailed) : Boolean(desktopState.running && !desktopState.bootFailed)
      }
    ];
    for (const h of desktopState.sshHosts) {
      const isActive = desktopState.activeSshHost?.host_id === h.id;
      const isActiveDisconnected = Boolean(isActive && desktopState.activeSshHost?.disconnected);
      const isActiveConnected = Boolean(isActive && !desktopState.activeSshHost?.disconnected);
      const isConnected = isActiveDisconnected ? false : isActiveConnected || Boolean(h.connected);
      let disconnectReason;
      if (!isConnected) {
        if (explicitlyDisconnectedHostIds.has(h.id)) {
          disconnectReason = "explicit";
        } else if (droppedHostIds.has(h.id) || isActiveDisconnected) {
          disconnectReason = "dropped";
        }
      }
      hosts.push({
        id: h.id,
        label: h.name,
        kind: "ssh",
        sshTarget: h.ssh_target,
        connected: isConnected,
        connecting: connectingHostIds.has(h.id) || backgroundConnectingHostIds.has(h.id),
        error: isActiveDisconnected ? desktopState.activeSshHost?.error || h.error || void 0 : h.error || void 0,
        ...disconnectReason ? { disconnectReason } : {}
      });
    }
    const activeHostId = desktopState.activeSshHost?.host_id ?? "local";
    return { hosts, activeHostId };
  }
  function sendHostsUpdatedToGuest() {
    if (!desktopState.guestReady) return;
    const payload = buildTerminalHostsPayload();
    sendToGuest({
      type: "modelcat:hosts-updated",
      hosts: payload.hosts,
      activeHostId: payload.activeHostId,
      hostsLoaded: hasLoadedSshHostsRoster
    });
  }
  function stopSshHealthPoll() {
    clearInterval(sshHealthPollTimer);
    sshHealthPollTimer = 0;
  }
  function startSshHealthPoll() {
    stopSshHealthPoll();
    if (!hasAnyConnectedSshTunnel() || !isHostVisible()) return;
    sshHealthPollTimer = window.setInterval(() => {
      void pollSshTunnelHealthOnce();
    }, SSH_HEALTH_POLL_MS);
  }
  function normalizeWebAssetsEtag(raw) {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    return trimmed ? trimmed : null;
  }
  function applySshHostsList(res) {
    if (!res) return;
    hasLoadedSshHostsRoster = true;
    const prevConnectedIds = /* @__PURE__ */ new Set();
    for (const prev of desktopState.sshHosts) {
      if (prev.connected) prevConnectedIds.add(prev.id);
    }
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
      prevConnectedIds.add(desktopState.activeSshHost.host_id);
    }
    desktopState.sshHosts = Array.isArray(res.hosts) ? res.hosts : [];
    desktopState.sshAliases = Array.isArray(res.ssh_aliases) ? res.ssh_aliases : [];
    const validHostIds = new Set(desktopState.sshHosts.map((h) => h.id));
    pruneSshAutoConnectHosts(validHostIds);
    for (const id of Array.from(droppedHostIds)) {
      if (!validHostIds.has(id)) {
        droppedHostIds.delete(id);
        cancelBackgroundSshReconnect(id);
      }
    }
    for (const id of Array.from(explicitlyDisconnectedHostIds)) {
      if (!validHostIds.has(id)) {
        explicitlyDisconnectedHostIds.delete(id);
      }
    }
    for (const h of desktopState.sshHosts) {
      if (h.connected) {
        if (disconnectingHostIds.has(h.id) || deletingHostIds.has(h.id)) {
          continue;
        }
        if (!explicitlyDisconnectedHostIds.has(h.id)) {
          rememberSshAutoConnectHost(h.id);
        }
        explicitlyDisconnectedHostIds.delete(h.id);
        droppedHostIds.delete(h.id);
        cancelBackgroundSshReconnect(h.id);
      } else if (prevConnectedIds.has(h.id) && !explicitlyDisconnectedHostIds.has(h.id) && !disconnectingHostIds.has(h.id) && !deletingHostIds.has(h.id)) {
        droppedHostIds.add(h.id);
        if (desktopState.activeSshHost?.host_id !== h.id) {
          scheduleBackgroundSshReconnect(h.id, { resetAttempts: true });
        }
      }
    }
    if (desktopState.activeSshHost) {
      const updatedRecord = desktopState.sshHosts.find((h) => h.id === desktopState.activeSshHost?.host_id);
      if (updatedRecord && updatedRecord.name && updatedRecord.name !== desktopState.activeSshHost.name) {
        desktopState.activeSshHost = {
          ...desktopState.activeSshHost,
          name: updatedRecord.name,
          ssh_target: updatedRecord.ssh_target
        };
      }
    }
    if (desktopState.activeSshHost && !desktopState.sshBusy) {
      const stillMatches = res.active_host_id === desktopState.activeSshHost.host_id;
      if (!stillMatches || !res.connected) {
        const wasAlreadyDisconnected = desktopState.activeSshHost.disconnected;
        const nextError = res.error && res.error.trim() ? res.error.trim() : "SSH 隧道已断开";
        if (!explicitlyDisconnectedHostIds.has(desktopState.activeSshHost.host_id)) {
          droppedHostIds.add(desktopState.activeSshHost.host_id);
        }
        desktopState.activeSshHost = {
          ...desktopState.activeSshHost,
          disconnected: true,
          loadTimedOut: false,
          error: nextError
        };
        const hostedOnThisSsh = desktopState.guestOrigin === desktopState.activeSshHost.origin;
        if (hostedOnThisSsh) {
          clearGuestLoadTimer();
          cancelDocking();
          detachAllNativeTerminals();
        }
        if (!hasAnyConnectedSshTunnel()) {
          stopSshHealthPoll();
        }
        if (!wasAlreadyDisconnected) {
          onSshInvoluntaryDisconnect();
        } else if (isNonRetryableSshError(nextError)) {
          scheduleSshAutoReconnect();
        }
        render();
      } else if (!desktopState.activeSshHost.disconnected) {
        const prevEtag = normalizeWebAssetsEtag(desktopState.activeSshHost.web_assets_etag);
        const nextEtag = normalizeWebAssetsEtag(res.web_assets_etag);
        if (!prevEtag && nextEtag) {
          desktopState.activeSshHost = {
            ...desktopState.activeSshHost,
            web_assets_etag: nextEtag
          };
        } else if (prevEtag && nextEtag && prevEtag !== nextEtag) {
          desktopState.activeSshHost = {
            ...desktopState.activeSshHost,
            web_assets_etag: nextEtag,
            loadTimedOut: false,
            error: ""
          };
          if (desktopState.guestOrigin === desktopState.activeSshHost.origin) {
            clearGuestLoadTimer();
            detachAllNativeTerminals();
            desktopState.guestReady = false;
            desktopState.guestOrigin = "";
            if (usesGuest(getCurrentPage()) && getCurrentPage() !== "terminal") {
              render();
              loadGuest(
                buildSshGuestUrl(desktopState.activeSshHost),
                getCurrentPage(),
                false,
                true
              );
            } else if (guest) {
              guest.src = "about:blank";
            }
          }
        }
      }
    }
    if (hasAnyConnectedSshTunnel() && isHostVisible() && !sshHealthPollTimer) {
      startSshHealthPoll();
    } else if (!hasAnyConnectedSshTunnel()) {
      stopSshHealthPoll();
    }
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    const dialog = byId("ssh-host-dialog");
    if (dialog?.open) renderSshAliasChips();
    sendHostsUpdatedToGuest();
  }
  async function refreshSshHosts() {
    if (!window.__TAURI__?.core?.invoke) {
      if (!hasLoadedSshHostsRoster) {
        hasLoadedSshHostsRoster = true;
        sendHostsUpdatedToGuest();
      }
      return null;
    }
    const reqEpoch = sshHostsListEpoch;
    let applied = false;
    try {
      const res = await invoke("ssh_hosts_list");
      if (reqEpoch !== sshHostsListEpoch) {
        return null;
      }
      applySshHostsList(res);
      applied = true;
      if (res && Array.isArray(res.hosts)) {
        triggerStartupSshAutoReconnect();
      }
      return res;
    } catch {
      return null;
    } finally {
      const wasLoaded = hasLoadedSshHostsRoster;
      hasLoadedSshHostsRoster = true;
      if (!wasLoaded && !applied) {
        sendHostsUpdatedToGuest();
      }
    }
  }
  async function pollSshTunnelHealthOnce() {
    if (sshHealthCheckInFlight || desktopState.sshBusy || !hasAnyConnectedSshTunnel() || !isHostVisible()) {
      return;
    }
    sshHealthCheckInFlight = true;
    const reqEpoch = sshHostsListEpoch;
    try {
      const probeAssets = Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
      const res = await invoke("ssh_hosts_list", { probeAssets });
      if (reqEpoch !== sshHostsListEpoch) return;
      applySshHostsList(res);
    } catch {
    } finally {
      sshHealthCheckInFlight = false;
    }
  }
  async function probeAllSshTunnelsOnce() {
    if (sshHealthCheckInFlight || desktopState.sshBusy || !hasAnyConnectedSshTunnel() || !isHostVisible()) {
      return;
    }
    sshHealthCheckInFlight = true;
    const reqEpoch = sshHostsListEpoch;
    try {
      let res = null;
      try {
        res = await invoke("ssh_host_probe_all");
      } catch {
        res = null;
      }
      if (reqEpoch !== sshHostsListEpoch) return;
      if (!res || !Array.isArray(res.hosts)) {
        const probeAssets = Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
        res = await invoke("ssh_hosts_list", { probeAssets });
      }
      if (reqEpoch !== sshHostsListEpoch) return;
      applySshHostsList(res);
    } catch {
    } finally {
      sshHealthCheckInFlight = false;
    }
  }
  async function cancelSshConnect(hostId) {
    const targetId = typeof hostId === "string" && hostId.trim() ? hostId.trim() : null;
    if (!targetId || pendingSwitchHost?.id === targetId) {
      if (pendingSwitchHost || sshConnectInFlight) {
        sshConnectSeq += 1;
        sshConnectInFlight = false;
        pendingSwitchHost = null;
        sshAutoReconnect.resetAttemptsAfterBusy = false;
      }
    }
    if (targetId) {
      bumpBackgroundConnectGen(targetId);
      backgroundConnectInFlight.delete(targetId);
      connectingHostIds.delete(targetId);
      backgroundConnectingHostIds.delete(targetId);
      if (sshDialogConnectingHostId === targetId) {
        sshDialogConnectingHostId = null;
      }
    } else {
      for (const id of backgroundConnectingHostIds) {
        bumpBackgroundConnectGen(id);
      }
      backgroundConnectInFlight.clear();
      connectingHostIds.clear();
      backgroundConnectingHostIds.clear();
      sshDialogConnectingHostId = null;
    }
    desktopState.sshBusy = sshSwitchToLocalInFlight;
    renderSshHostUi();
    if (desktopState.sshMenuOpen) renderSshHostMenu();
    sendHostsUpdatedToGuest();
    try {
      await invoke("ssh_host_cancel_connect", { id: targetId });
    } catch {
    }
  }
  function renderSshHostUi() {
    const switcherBtn = byId("sidebar-host-switcher");
    const labelEl = byId("sidebar-host-label");
    const badgeEl = byId("sidebar-host-badge");
    const isConnectingAny = pendingSwitchHost !== null || connectingHostIds.size > 0;
    if (switcherBtn && labelEl && badgeEl) {
      const isSsh = desktopState.activeSshHost !== null;
      const localName = desktopState.targetMode === "remote_vps" && desktopState.targetInfo?.remote_label?.trim() ? desktopState.targetInfo.remote_label.trim() : "本机";
      const displayName = isSsh ? desktopState.activeSshHost.name : localName;
      const state = sshSwitchToLocalInFlight || isConnectingAny || desktopState.sshBusy ? "connecting" : isSsh ? desktopState.activeSshHost.disconnected ? "error" : "online" : desktopState.running && !desktopState.bootFailed ? "online" : "idle";
      switcherBtn.dataset.mode = isSsh ? "ssh" : "local";
      switcherBtn.dataset.state = state;
      switcherBtn.disabled = sshSwitchToLocalInFlight;
      switcherBtn.setAttribute("aria-expanded", String(desktopState.sshMenuOpen));
      if (labelEl.textContent !== displayName) labelEl.textContent = displayName;
      badgeEl.hidden = !isSsh;
      const tooltip = pendingSwitchHost ? `正在连接 ${pendingSwitchHost.name}… 点击可切换其他主机或取消` : isSsh ? desktopState.activeSshHost.disconnected ? `SSH 连接已断开：${desktopState.activeSshHost.name}（${desktopState.activeSshHost.ssh_target}）` : `当前 SSH 主机：${desktopState.activeSshHost.name}（${desktopState.activeSshHost.ssh_target}），点击切换` : `当前主机：${displayName}，点击切换本机或 SSH 远端主机`;
      switcherBtn.title = tooltip;
      switcherBtn.setAttribute("aria-label", tooltip);
    }
    const reconnectBar = byId("ssh-reconnect-bar");
    const reconnectText = byId("ssh-reconnect-text");
    const reconnectRetry = byId("ssh-reconnect-retry");
    const reconnectLocal = byId("ssh-reconnect-local");
    if (reconnectBar) {
      const showConnecting = Boolean(pendingSwitchHost);
      const showDisconnected = !showConnecting && Boolean(desktopState.activeSshHost && desktopState.activeSshHost.disconnected);
      const showSwitchError = !showConnecting && !showDisconnected && Boolean(desktopState.sshSwitchError);
      const showBar = showConnecting || showDisconnected || showSwitchError;
      reconnectBar.hidden = !showBar;
      if (showConnecting && pendingSwitchHost) {
        const reconnectingDisconnectedActive = Boolean(
          desktopState.activeSshHost && desktopState.activeSshHost.disconnected && desktopState.activeSshHost.host_id === pendingSwitchHost.id
        );
        reconnectBar.dataset.tone = "connecting";
        if (reconnectText) {
          reconnectText.textContent = reconnectingDisconnectedActive ? `正在重连 ${pendingSwitchHost.name}…` : `正在连接 ${pendingSwitchHost.name}…`;
        }
        if (reconnectRetry) {
          reconnectRetry.hidden = !reconnectingDisconnectedActive;
          reconnectRetry.disabled = true;
          reconnectRetry.textContent = "正在重连…";
        }
        if (reconnectLocal) {
          reconnectLocal.disabled = sshSwitchToLocalInFlight;
          reconnectLocal.textContent = reconnectingDisconnectedActive ? "切回本机" : "取消连接";
          reconnectLocal.dataset.action = reconnectingDisconnectedActive ? "switch-local" : "cancel-connect";
        }
      } else if (showDisconnected && desktopState.activeSshHost) {
        delete reconnectBar.dataset.tone;
        const active = desktopState.activeSshHost;
        const baseError = active.error.trim() || "SSH 隧道已断开";
        const nonRetryable = isNonRetryableSshError(baseError);
        const waitingOnline = !nonRetryable && (!isNavigatorOnline() || sshAutoReconnect.status === "waiting_online");
        const scheduled = !nonRetryable && !waitingOnline && (sshAutoReconnect.status === "scheduled" || sshAutoReconnect.status === "paused_hidden");
        const exhausted = !nonRetryable && !waitingOnline && sshAutoReconnect.status === "exhausted";
        if (reconnectText) {
          if (waitingOnline) {
            reconnectText.textContent = `${active.name}：网络已断开，恢复后将自动重连`;
          } else if (exhausted) {
            reconnectText.textContent = `${active.name}：${baseError}（自动重连未成功，请点击重新连接）`;
          } else if (scheduled) {
            reconnectText.textContent = `${active.name}：${baseError}（将自动重连…）`;
          } else {
            reconnectText.textContent = active.error ? `${active.name}：${active.error}` : `SSH 隧道已断开（${active.name}）`;
          }
        }
        if (reconnectRetry) {
          reconnectRetry.hidden = false;
          reconnectRetry.disabled = sshSwitchToLocalInFlight;
          reconnectRetry.textContent = scheduled ? "立即重连" : "重新连接";
        }
        if (reconnectLocal) {
          reconnectLocal.disabled = sshSwitchToLocalInFlight;
          reconnectLocal.textContent = "切回本机";
          delete reconnectLocal.dataset.action;
        }
      } else if (showSwitchError && desktopState.sshSwitchError) {
        delete reconnectBar.dataset.tone;
        const currentLabel = desktopState.activeSshHost ? desktopState.activeSshHost.name : "本机";
        if (reconnectText) {
          reconnectText.textContent = `连接 ${desktopState.sshSwitchError.hostName} 失败（已保持 ${currentLabel} 连接）：${desktopState.sshSwitchError.message}`;
        }
        if (reconnectRetry) {
          reconnectRetry.hidden = false;
          reconnectRetry.disabled = sshSwitchToLocalInFlight;
          reconnectRetry.textContent = "重试连接";
        }
        if (reconnectLocal) {
          reconnectLocal.disabled = false;
          reconnectLocal.textContent = "关闭提示";
          delete reconnectLocal.dataset.action;
        }
      } else {
        delete reconnectBar.dataset.tone;
        if (reconnectRetry) reconnectRetry.hidden = false;
        if (reconnectLocal) delete reconnectLocal.dataset.action;
      }
    }
    syncMenuBarStatus();
  }
  function closeSshHostMenu(restoreFocus = false) {
    if (!desktopState.sshMenuOpen) return;
    desktopState.sshMenuOpen = false;
    clearSshDeleteArm();
    const menu = byId("sidebar-host-menu");
    const trigger = byId("sidebar-host-switcher");
    if (menu) menu.hidden = true;
    if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
      if (restoreFocus) trigger.focus({ preventScroll: true });
    }
    syncHostNativeTerminalOverlayState();
  }
  function renderSshHostMenu() {
    const menu = byId("sidebar-host-menu");
    if (!menu) return;
    menu.replaceChildren();
    const localActive = desktopState.activeSshHost === null;
    const localItem = document.createElement("button");
    localItem.type = "button";
    localItem.className = "ssh-host-menu-item";
    localItem.setAttribute("role", "menuitemradio");
    localItem.setAttribute("aria-checked", String(localActive));
    localItem.dataset.hostChoice = "local";
    if (localActive) localItem.dataset.active = "true";
    const localDot = document.createElement("span");
    localDot.className = "ssh-host-menu-dot";
    localDot.dataset.tone = desktopState.running && !desktopState.bootFailed ? "online" : "idle";
    localDot.setAttribute("aria-hidden", "true");
    const localMeta = document.createElement("span");
    localMeta.className = "ssh-host-menu-meta";
    const localTitle = document.createElement("span");
    localTitle.className = "ssh-host-menu-name";
    localTitle.textContent = "本机";
    const localSub = document.createElement("span");
    localSub.className = "ssh-host-menu-sub";
    localSub.textContent = desktopState.targetMode === "remote_vps" && desktopState.targetInfo?.remote_label?.trim() ? desktopState.targetInfo.remote_label.trim() : "此设备";
    localMeta.append(localTitle, localSub);
    const localCheck = document.createElement("span");
    localCheck.className = "ssh-host-menu-check";
    localCheck.setAttribute("aria-hidden", "true");
    localCheck.textContent = localActive ? "✓" : "";
    localItem.append(localDot, localMeta, localCheck);
    localItem.addEventListener("click", () => {
      closeSshHostMenu();
      if (pendingSwitchHost) {
        void cancelSshConnect(pendingSwitchHost.id);
      }
      if (desktopState.activeSshHost) {
        void switchToLocalHost({ disconnectActive: false });
      }
    });
    menu.append(localItem);
    for (const host of desktopState.sshHosts) {
      const isCurrent = desktopState.activeSshHost?.host_id === host.id;
      const isCurrentDisconnected = isCurrent && Boolean(desktopState.activeSshHost?.disconnected);
      const isTunnelLive = isCurrent ? !desktopState.activeSshHost?.disconnected : Boolean(host.connected);
      const isConnecting = connectingHostIds.has(host.id) || backgroundConnectingHostIds.has(host.id);
      const isArmed = sshDeleteArmedId === host.id;
      const row = document.createElement("div");
      row.className = "ssh-host-menu-row";
      if (isCurrent) row.dataset.active = "true";
      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = "ssh-host-menu-item";
      itemBtn.setAttribute("role", "menuitemradio");
      itemBtn.setAttribute("aria-checked", String(isCurrent));
      itemBtn.dataset.sshHostId = host.id;
      itemBtn.disabled = sshSwitchToLocalInFlight;
      if (isCurrent) itemBtn.dataset.active = "true";
      const dot = document.createElement("span");
      dot.className = "ssh-host-menu-dot";
      dot.dataset.tone = isConnecting ? "connecting" : isTunnelLive ? "online" : isCurrentDisconnected ? "error" : "idle";
      dot.setAttribute("aria-hidden", "true");
      const meta = document.createElement("span");
      meta.className = "ssh-host-menu-meta";
      const nameEl = document.createElement("span");
      nameEl.className = "ssh-host-menu-name";
      nameEl.textContent = host.name;
      meta.append(nameEl);
      const trimmedName = host.name.trim();
      const trimmedTarget = host.ssh_target.trim();
      const hasCustomPort = Boolean(host.ssh_port && host.ssh_port !== 22);
      const sameNameAndTarget = trimmedName === trimmedTarget;
      const subText = isConnecting ? sameNameAndTarget ? "正在连接…" : `正在连接 ${trimmedTarget}…` : sameNameAndTarget ? hasCustomPort ? `端口 ${host.ssh_port}` : "" : hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget;
      if (subText) {
        const subEl = document.createElement("span");
        subEl.className = "ssh-host-menu-sub";
        subEl.textContent = subText;
        meta.append(subEl);
      }
      itemBtn.title = sameNameAndTarget ? hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget : `${trimmedName} (${hasCustomPort ? `${trimmedTarget}:${host.ssh_port}` : trimmedTarget})`;
      const check = document.createElement("span");
      check.className = "ssh-host-menu-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = isCurrent ? "✓" : "";
      itemBtn.append(dot, meta, check);
      itemBtn.addEventListener("click", () => {
        closeSshHostMenu();
        if (!isCurrent || isCurrentDisconnected) {
          void connectSshHost(host.id);
        }
      });
      const rowActions = document.createElement("div");
      rowActions.className = "ssh-host-menu-actions";
      if (isConnecting && !isArmed) {
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "ssh-host-menu-disconnect";
        cancelBtn.dataset.cancelSshHost = host.id;
        cancelBtn.textContent = "取消";
        cancelBtn.title = `取消连接 ${host.name}`;
        cancelBtn.setAttribute("aria-label", `取消连接 ${host.name}`);
        cancelBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          clearSshDeleteArm();
          void cancelSshConnect(host.id);
        });
        rowActions.append(cancelBtn);
      } else if (isTunnelLive && !isArmed) {
        const discBtn = document.createElement("button");
        discBtn.type = "button";
        discBtn.className = "ssh-host-menu-disconnect";
        discBtn.dataset.disconnectSshHost = host.id;
        discBtn.disabled = sshSwitchToLocalInFlight;
        discBtn.textContent = "断开";
        discBtn.title = `断开 ${host.name} 的 SSH 隧道`;
        discBtn.setAttribute("aria-label", `断开 ${host.name}`);
        discBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          clearSshDeleteArm();
          void disconnectSshHost(host.id);
        });
        rowActions.append(discBtn);
      }
      if (!isArmed) {
        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "ssh-host-menu-edit";
        editBtn.dataset.editSshHost = host.id;
        editBtn.disabled = sshSwitchToLocalInFlight;
        editBtn.title = "编辑主机";
        editBtn.setAttribute("aria-label", `编辑 ${host.name}`);
        editBtn.innerHTML = EDIT_HOST_ICON_SVG;
        editBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          closeSshHostMenu();
          openSshHostDialog(host);
        });
        rowActions.append(editBtn);
      }
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = isArmed ? "ssh-host-menu-del armed" : "ssh-host-menu-del";
      delBtn.dataset.deleteSshHost = host.id;
      delBtn.dataset.armed = String(isArmed);
      delBtn.disabled = sshSwitchToLocalInFlight;
      delBtn.textContent = isArmed ? "确认删除" : "×";
      delBtn.title = isArmed ? "再次点击确认删除此 SSH 主机" : "删除 SSH 主机";
      delBtn.setAttribute("aria-label", isArmed ? `确认删除 ${host.name}` : `删除 ${host.name}`);
      delBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        if (sshDeleteArmedId !== host.id) {
          clearSshDeleteArm();
          sshDeleteArmedId = host.id;
          sshDeleteArmTimer = window.setTimeout(() => {
            sshDeleteArmedId = null;
            if (desktopState.sshMenuOpen) renderSshHostMenu();
          }, 4e3);
          renderSshHostMenu();
          return;
        }
        clearSshDeleteArm();
        void deleteSshHost(host.id);
      });
      rowActions.append(delBtn);
      row.append(itemBtn, rowActions);
      menu.append(row);
    }
    const divider = document.createElement("div");
    divider.className = "ssh-host-menu-divider";
    divider.setAttribute("role", "separator");
    menu.append(divider);
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.id = "ssh-host-add-btn";
    addBtn.className = "ssh-host-menu-add";
    addBtn.setAttribute("role", "menuitem");
    addBtn.textContent = "+ 添加 SSH 主机…";
    addBtn.addEventListener("click", () => {
      closeSshHostMenu();
      openSshHostDialog();
    });
    menu.append(addBtn);
    if (desktopState.sshMenuOpen && !menu.hidden) {
      syncHostNativeTerminalOverlayState();
    }
  }
  function openSshHostMenu() {
    const menu = byId("sidebar-host-menu");
    const trigger = byId("sidebar-host-switcher");
    if (!menu || !trigger || sshSwitchToLocalInFlight) return;
    desktopState.sshMenuOpen = true;
    clearSshDeleteArm();
    renderSshHostMenu();
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    syncHostNativeTerminalOverlayState();
    void refreshSshHosts();
  }
  function setSshDialogError(message) {
    const errEl = byId("ssh-host-error");
    if (!errEl) return;
    const clean = message.trim();
    errEl.textContent = clean;
    errEl.hidden = !clean;
  }
  function renderSshAliasChips() {
    const block = byId("ssh-host-aliases-block");
    const container = byId("ssh-host-alias-chips");
    const targetInput = byId("ssh-host-target");
    const nameInput = byId("ssh-host-name");
    if (!block || !container) return;
    if (!desktopState.sshAliases.length) {
      block.hidden = true;
      container.replaceChildren();
      return;
    }
    block.hidden = false;
    const currentTarget = (targetInput?.value || "").trim();
    container.replaceChildren();
    for (const alias of desktopState.sshAliases) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "ssh-alias-chip";
      chip.dataset.sshAlias = alias;
      chip.textContent = alias;
      chip.setAttribute("aria-pressed", String(currentTarget === alias));
      chip.disabled = desktopState.sshBusy;
      chip.addEventListener("click", () => {
        if (targetInput) targetInput.value = alias;
        if (nameInput) {
          const curName = nameInput.value.trim();
          if (!curName || curName === sshDialogAutoFilledName) {
            nameInput.value = alias;
            sshDialogAutoFilledName = alias;
          }
        }
        setSshDialogError("");
        renderSshAliasChips();
        targetInput?.focus({ preventScroll: true });
      });
      container.append(chip);
    }
  }
  function setSshDialogBusy(busyState, busyLabel) {
    const form = byId("ssh-host-form");
    const submitBtn = byId("ssh-host-submit");
    const cancelBtn = byId("ssh-host-cancel");
    const closeBtn = byId("ssh-host-close");
    if (form) {
      for (const el of form.querySelectorAll("input, button")) {
        if (el === cancelBtn || el === closeBtn) continue;
        el.disabled = busyState;
      }
    }
    if (cancelBtn) {
      cancelBtn.disabled = false;
      cancelBtn.textContent = busyState ? "取消连接" : "取消";
    }
    if (closeBtn) closeBtn.disabled = false;
    if (submitBtn) {
      submitBtn.disabled = busyState;
      const idleLabel = sshDialogEditingId ? "保存修改" : "连接并保存";
      submitBtn.textContent = busyState ? busyLabel || "正在建立 SSH 隧道…" : idleLabel;
    }
  }
  function openSshHostDialog(host) {
    const dialog = byId("ssh-host-dialog");
    if (!dialog) return;
    const isEdit = Boolean(host);
    sshDialogEditingId = host ? host.id : null;
    sshDialogEditingOriginal = host ? { ...host } : null;
    sshDialogConnectingHostId = null;
    sshDialogAutoFilledName = "";
    const form = byId("ssh-host-form");
    form?.reset();
    const titleEl = byId("ssh-host-dialog-title");
    if (titleEl) {
      titleEl.textContent = isEdit ? "编辑 SSH 主机" : "添加 SSH 主机";
    }
    const nameInput = byId("ssh-host-name");
    const targetInput = byId("ssh-host-target");
    const portInput = byId("ssh-host-port");
    const remotePortInput = byId("ssh-host-remote-port");
    const timeoutInput = byId("ssh-host-timeout");
    const tokenInput = byId("ssh-host-token");
    const clearTokenRow = byId("ssh-host-clear-token-row");
    const clearTokenInput = byId("ssh-host-clear-token");
    const adv = byId("ssh-host-advanced");
    if (host) {
      if (nameInput) nameInput.value = host.name || "";
      if (targetInput) targetInput.value = host.ssh_target || "";
      if (portInput) portInput.value = host.ssh_port != null ? String(host.ssh_port) : "";
      if (remotePortInput) remotePortInput.value = host.remote_port != null ? String(host.remote_port) : "";
      if (timeoutInput) timeoutInput.value = host.connect_timeout_secs != null ? String(host.connect_timeout_secs) : "";
      if (tokenInput) {
        tokenInput.value = "";
        tokenInput.placeholder = host.has_saved_token ? "已保存令牌（留空保持不变）" : "留空自动读取";
      }
      if (clearTokenRow) clearTokenRow.hidden = !host.has_saved_token;
      if (clearTokenInput) clearTokenInput.checked = false;
      if (adv) {
        adv.open = Boolean(
          host.ssh_port != null || host.remote_port != null || host.connect_timeout_secs != null || host.has_saved_token
        );
      }
    } else {
      if (timeoutInput) timeoutInput.value = "";
      if (tokenInput) {
        tokenInput.value = "";
        tokenInput.placeholder = "留空自动读取";
      }
      if (clearTokenRow) clearTokenRow.hidden = true;
      if (clearTokenInput) clearTokenInput.checked = false;
      if (adv) adv.open = false;
    }
    setSshDialogError("");
    setSshDialogBusy(false);
    renderSshAliasChips();
    if (!dialog.open) dialog.showModal();
    void refreshSshHosts().then(() => {
      if (dialog.open) renderSshAliasChips();
    });
    requestAnimationFrame(() => {
      (isEdit ? nameInput : targetInput)?.focus({ preventScroll: true });
    });
  }
  async function connectSshHostInBackground(id, opts = {}) {
    if (!id) return { ok: false, error: "无效的主机标识" };
    if (opts.activateSidebar) {
      const ok = await connectSshHost(id);
      return ok ? { ok: true } : { ok: false, error: desktopState.sshSwitchError?.message || desktopState.activeSshHost?.error || "连接 SSH 主机失败" };
    }
    if (!isNavigatorOnline()) {
      return { ok: false, error: "当前网络已断开，请恢复网络后重试" };
    }
    if (opts.auto && explicitlyDisconnectedHostIds.has(id)) {
      return { ok: false };
    }
    if (!opts.auto) {
      cancelBackgroundSshReconnect(id);
      explicitlyDisconnectedHostIds.delete(id);
    }
    const existingInFlight = backgroundConnectInFlight.get(id);
    if (existingInFlight) {
      return existingInFlight;
    }
    const gen = bumpBackgroundConnectGen(id);
    backgroundConnectingHostIds.add(id);
    sendHostsUpdatedToGuest();
    let runPromise;
    runPromise = (async () => {
      try {
        await invoke("ssh_host_connect", { id, activateSidebar: false });
        const staleOrRevoked = gen !== backgroundConnectGen.get(id) || explicitlyDisconnectedHostIds.has(id) || disconnectingHostIds.has(id) || deletingHostIds.has(id) || !desktopState.sshHosts.some((h) => h.id === id);
        if (staleOrRevoked) {
          const currentInFlight = backgroundConnectInFlight.get(id);
          const ownedByOtherBg = Boolean(currentInFlight && currentInFlight !== runPromise);
          const ownedByOther = !explicitlyDisconnectedHostIds.has(id) && !disconnectingHostIds.has(id) && !deletingHostIds.has(id) && desktopState.sshHosts.some((h) => h.id === id) && (desktopState.activeSshHost?.host_id === id || connectingHostIds.has(id) || ownedByOtherBg || backgroundConnectingHostIds.has(id) && gen !== backgroundConnectGen.get(id) || desktopState.sshHosts.some((h) => h.id === id && Boolean(h.connected)));
          if (!ownedByOther) {
            void invoke("ssh_host_disconnect", { id }).catch(() => {
            });
          }
          return { ok: false };
        }
        const list = await invoke("ssh_hosts_list");
        if (gen !== backgroundConnectGen.get(id) || explicitlyDisconnectedHostIds.has(id) || disconnectingHostIds.has(id) || deletingHostIds.has(id) || !desktopState.sshHosts.some((h) => h.id === id)) {
          return { ok: false };
        }
        rememberSshAutoConnectHost(id);
        explicitlyDisconnectedHostIds.delete(id);
        droppedHostIds.delete(id);
        cancelBackgroundSshReconnect(id);
        sshHostsListEpoch += 1;
        applySshHostsList(list);
        if (isHostVisible()) {
          startSshHealthPoll();
        }
        return { ok: true };
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error || "无法建立 SSH 隧道");
        return { ok: false, error: msg };
      } finally {
        if (backgroundConnectInFlight.get(id) === runPromise) {
          backgroundConnectInFlight.delete(id);
        }
        if (gen === backgroundConnectGen.get(id)) {
          backgroundConnectingHostIds.delete(id);
        }
        sendHostsUpdatedToGuest();
      }
    })();
    backgroundConnectInFlight.set(id, runPromise);
    return runPromise;
  }
  async function disconnectSshHost(id) {
    if (sshSwitchToLocalInFlight || !id) return;
    sshHostsListEpoch += 1;
    disconnectingHostIds.add(id);
    try {
      clearPendingTerminalAttach();
      bumpBackgroundConnectGen(id);
      backgroundConnectInFlight.delete(id);
      forgetSshAutoConnectHost(id);
      explicitlyDisconnectedHostIds.add(id);
      droppedHostIds.delete(id);
      cancelBackgroundSshReconnect(id);
      if (pendingSwitchHost?.id === id || backgroundConnectingHostIds.has(id)) {
        await cancelSshConnect(id);
      }
      const wasActiveSidebar = desktopState.activeSshHost?.host_id === id;
      const hostedOnThisSsh = Boolean(
        wasActiveSidebar && desktopState.activeSshHost && desktopState.guestOrigin === desktopState.activeSshHost.origin
      );
      if (wasActiveSidebar) {
        cancelSshAutoReconnect();
      }
      closeSshHostMenu();
      renderSshHostUi();
      try {
        const list = await invoke("ssh_host_disconnect", { id });
        if (wasActiveSidebar) {
          desktopState.activeSshHost = null;
        }
        sshHostsListEpoch += 1;
        applySshHostsList(list);
        if (wasActiveSidebar && hostedOnThisSsh) {
          clearGuestLoadTimer();
          detachAllNativeTerminals();
          desktopState.guestReady = false;
          desktopState.guestOrigin = "";
          guest?.removeAttribute("src");
          resetHostNodeCaches();
          if (desktopState.targetMode === "local_host") {
            const started = await invoke("host_start_local");
            desktopState.targetInfo = started;
            syncTargetUi(started);
            desktopState.verified = true;
            desktopState.ready = true;
            desktopState.running = true;
            desktopState.bootFailed = false;
            desktopState.runtimeHealth = { vm_running: true, node_running: true };
            render();
            if (usesGuest(getCurrentPage())) {
              beginDocking("stage", "切回本机");
              loadGuest(buildTargetGuestUrl(started), getCurrentPage(), false, false);
            }
          } else {
            render();
          }
        } else if (wasActiveSidebar) {
          resetHostNodeCaches();
          render();
        }
      } catch (error) {
        const targetHost = desktopState.sshHosts.find((h) => h.id === id);
        desktopState.sshSwitchError = {
          hostId: id,
          hostName: targetHost?.name || targetHost?.ssh_target || "目标主机",
          message: "断开失败：" + String(error)
        };
      }
    } finally {
      disconnectingHostIds.delete(id);
      sshHostsListEpoch += 1;
      if (hasAnyConnectedSshTunnel() && isHostVisible()) {
        startSshHealthPoll();
      } else {
        stopSshHealthPoll();
      }
      renderSshHostUi();
      sendHostsUpdatedToGuest();
    }
  }
  async function connectSshHost(id, opts = {}) {
    if (opts.activateSidebar === false) {
      const res = await connectSshHostInBackground(id, { activateSidebar: false });
      if (!res.ok && opts.fromDialog) {
        throw new Error(res.error || "无法建立 SSH 隧道");
      }
      return res.ok;
    }
    if (sshSwitchToLocalInFlight) return false;
    if (pendingSwitchHost && pendingSwitchHost.id !== id) {
      void cancelSshConnect(pendingSwitchHost.id);
    } else if (pendingSwitchHost && pendingSwitchHost.id === id) {
      return false;
    }
    if (!opts.fromDialog && !isNavigatorOnline()) {
      if (desktopState.activeSshHost && desktopState.activeSshHost.host_id === id) {
        desktopState.activeSshHost = {
          ...desktopState.activeSshHost,
          disconnected: true,
          loadTimedOut: false,
          error: "当前网络已断开，网络恢复后将自动重连"
        };
        clearSshAutoReconnectTimer();
        sshAutoReconnect.hostId = id;
        sshAutoReconnect.status = "waiting_online";
        sshAutoReconnect.pendingOnVisible = false;
        closeSshHostMenu();
        cancelDocking();
        if (!hasAnyConnectedSshTunnel()) stopSshHealthPoll();
        render();
        renderSshHostUi();
        sendHostsUpdatedToGuest();
      } else {
        const targetHost = desktopState.sshHosts.find((h) => h.id === id);
        desktopState.sshSwitchError = {
          hostId: id,
          hostName: targetHost?.name || targetHost?.ssh_target || "目标主机",
          message: "当前网络已断开，请恢复网络后重试"
        };
        closeSshHostMenu();
        renderSshHostUi();
      }
      return false;
    }
    const isAuto = Boolean(opts.auto);
    if (isAuto) {
      clearSshAutoReconnectTimer();
      sshAutoReconnect.status = "idle";
      sshAutoReconnect.pendingOnVisible = false;
    } else {
      cancelSshAutoReconnect();
    }
    bumpBackgroundConnectGen(id);
    backgroundConnectInFlight.delete(id);
    explicitlyDisconnectedHostIds.delete(id);
    cancelBackgroundSshReconnect(id);
    const targetHostMeta = desktopState.sshHosts.find((h) => h.id === id);
    const targetName = targetHostMeta?.name || targetHostMeta?.ssh_target || id;
    const mySeq = ++sshConnectSeq;
    sshHostsListEpoch += 1;
    sshConnectInFlight = true;
    pendingSwitchHost = { id, name: targetName, seq: mySeq };
    connectingHostIds.add(id);
    desktopState.sshSwitchError = null;
    const stayOnLocalTerminal = getCurrentPage() === "terminal" && isGuestOnLocalOrigin();
    stopSshHealthPoll();
    closeSshHostMenu();
    renderSshHostUi();
    sendHostsUpdatedToGuest();
    let scheduleAfterFailure = false;
    let shouldRefreshAfter = false;
    try {
      const res = await invoke("ssh_host_connect", { id, activateSidebar: true });
      if (mySeq !== sshConnectSeq) {
        if (!desktopState.activeSshHost || desktopState.activeSshHost.host_id !== id) {
          void invoke("ssh_host_disconnect", { id }).catch(() => {
          });
        }
        return false;
      }
      cancelSshAutoReconnect();
      rememberSshAutoConnectHost(res.host_id);
      explicitlyDisconnectedHostIds.delete(res.host_id);
      droppedHostIds.delete(res.host_id);
      cancelBackgroundSshReconnect(res.host_id);
      desktopState.sshSwitchError = null;
      desktopState.activeSshHost = {
        host_id: res.host_id,
        name: res.name,
        ssh_target: res.ssh_target,
        origin: res.origin,
        token: res.token,
        remote_port: res.remote_port,
        local_port: res.local_port,
        web_assets_etag: normalizeWebAssetsEtag(res.web_assets_etag),
        disconnected: false,
        loadTimedOut: false,
        error: ""
      };
      desktopState.sshHosts = desktopState.sshHosts.map(
        (h) => h.id === res.host_id ? { ...h, name: res.name, ssh_target: res.ssh_target, connected: true, local_port: res.local_port, active_origin: res.origin, error: null } : h
      );
      resetHostNodeCaches();
      if (stayOnLocalTerminal && getCurrentPage() === "terminal" && isGuestOnLocalOrigin()) {
        desktopState.verified = true;
        desktopState.ready = true;
        desktopState.running = true;
        desktopState.busy = false;
        desktopState.stopping = false;
        desktopState.starting = false;
        desktopState.startFailed = false;
        desktopState.bootFailed = false;
        if (status) status.textContent = "";
        render();
        sendHostsUpdatedToGuest();
        shouldRefreshAfter = true;
        return true;
      }
      clearGuestLoadTimer();
      detachAllNativeTerminals();
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
      guest?.removeAttribute("src");
      navigation.setTerminalBadge?.({ count: 0, unread: false });
      updateMenuBarTerminalCounts({ count: 0, blockedCount: 0, workingCount: 0, doneCount: 0 });
      const targetPage = SSH_GUEST_PAGES.has(getCurrentPage()) ? getCurrentPage() : "terminal";
      setCurrentPage(targetPage);
      desktopState.verified = true;
      desktopState.ready = true;
      desktopState.running = true;
      desktopState.busy = false;
      desktopState.stopping = false;
      desktopState.starting = false;
      desktopState.startFailed = false;
      desktopState.bootFailed = false;
      desktopState.runtimeHealth = {
        vm_running: true,
        node_running: true,
        target_mode: "ssh_host",
        ssh_host_name: res.name,
        ssh_target: res.ssh_target
      };
      if (status) status.textContent = "";
      savePage();
      if (targetPage === "terminal" && desktopState.targetMode === "local_host") {
        const started = desktopState.targetInfo?.active_url ? desktopState.targetInfo : await invoke("host_start_local");
        desktopState.targetInfo = started;
        syncTargetUi(started);
        beginDocking("stage", "打开终端");
        render();
        loadGuest(buildTargetGuestUrl(started), "terminal", false, false);
        shouldRefreshAfter = true;
        return true;
      }
      beginDocking("stage", "连接 " + res.name);
      render();
      loadGuest(buildSshGuestUrl(desktopState.activeSshHost), getCurrentPage(), false, true);
      shouldRefreshAfter = true;
      return true;
    } catch (error) {
      if (mySeq !== sshConnectSeq) {
        return false;
      }
      const msg = String(error || "无法建立 SSH 隧道");
      if (opts.fromDialog) {
        throw new Error(msg);
      }
      if (desktopState.activeSshHost && desktopState.activeSshHost.host_id === id) {
        desktopState.activeSshHost = {
          ...desktopState.activeSshHost,
          disconnected: true,
          loadTimedOut: false,
          error: msg
        };
        sshAutoReconnect.hostId = id;
        if (isAuto) {
          sshAutoReconnect.attempts += 1;
        } else {
          sshAutoReconnect.attempts = 0;
        }
        scheduleAfterFailure = true;
        cancelDocking();
        render();
      } else {
        const targetHost = desktopState.sshHosts.find((h) => h.id === id);
        desktopState.sshSwitchError = {
          hostId: id,
          hostName: targetHost?.name || targetHost?.ssh_target || "目标主机",
          message: msg
        };
      }
      return false;
    } finally {
      connectingHostIds.delete(id);
      sshHostsListEpoch += 1;
      if (mySeq === sshConnectSeq) {
        sshConnectInFlight = false;
        pendingSwitchHost = null;
        const resetAfterBusy = sshAutoReconnect.resetAttemptsAfterBusy;
        sshAutoReconnect.resetAttemptsAfterBusy = false;
        if (hasAnyConnectedSshTunnel()) {
          if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
            cancelSshAutoReconnect();
          }
          startSshHealthPoll();
        } else {
          stopSshHealthPoll();
        }
        if (scheduleAfterFailure) {
          scheduleSshAutoReconnect(
            resetAfterBusy ? { resetAttempts: true, delayMs: SSH_ONLINE_SETTLE_DELAY_MS } : void 0
          );
        }
        renderSshHostUi();
        if (desktopState.sshMenuOpen) renderSshHostMenu();
        sendHostsUpdatedToGuest();
        if (shouldRefreshAfter) {
          void refreshSshHosts();
        }
      }
    }
  }
  async function switchToLocalHost(opts = {}) {
    if (sshSwitchToLocalInFlight) return;
    clearPendingTerminalAttach();
    const preemptingConnect = sshConnectInFlight;
    const pendingCancelId = preemptingConnect ? pendingSwitchHost?.id ?? null : null;
    if (preemptingConnect) {
      sshConnectSeq += 1;
      sshConnectInFlight = false;
      pendingSwitchHost = null;
      if (pendingCancelId) connectingHostIds.delete(pendingCancelId);
      sshAutoReconnect.resetAttemptsAfterBusy = false;
      void invoke("ssh_host_cancel_connect", { id: pendingCancelId }).catch(() => {
      });
    }
    const shouldDisconnect = Boolean(opts.disconnectActive);
    cancelSshAutoReconnect();
    desktopState.sshSwitchError = null;
    closeSshHostMenu();
    if (!desktopState.activeSshHost) {
      renderSshHostUi();
      sendHostsUpdatedToGuest();
      return;
    }
    const activeId = desktopState.activeSshHost.host_id;
    const stayOnLocalTerminal = !shouldDisconnect && getCurrentPage() === "terminal" && isGuestOnLocalOrigin();
    sshSwitchToLocalInFlight = true;
    desktopState.sshBusy = true;
    if (!stayOnLocalTerminal) {
      clearGuestLoadTimer();
      stopSshHealthPoll();
      detachAllNativeTerminals();
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
    }
    renderSshHostUi();
    try {
      if (shouldDisconnect) {
        sshHostsListEpoch += 1;
        disconnectingHostIds.add(activeId);
        forgetSshAutoConnectHost(activeId);
        explicitlyDisconnectedHostIds.add(activeId);
        droppedHostIds.delete(activeId);
        cancelBackgroundSshReconnect(activeId);
        try {
          const list = await invoke("ssh_host_disconnect", { id: activeId });
          desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : desktopState.sshHosts;
          desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
        } catch {
        } finally {
          disconnectingHostIds.delete(activeId);
          sshHostsListEpoch += 1;
        }
      } else {
        try {
          const list = await invoke("ssh_host_select_local");
          desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : desktopState.sshHosts;
          desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
        } catch {
        }
      }
      desktopState.activeSshHost = null;
      cancelSshAutoReconnect();
      resetHostNodeCaches();
      if (!shouldDisconnect && activeId && droppedHostIds.has(activeId)) {
        scheduleBackgroundSshReconnect(activeId, { resetAttempts: false });
      }
      if (stayOnLocalTerminal) {
        desktopState.runtimeHealth = { vm_running: true, node_running: true };
        render();
        sendHostsUpdatedToGuest();
        return;
      }
      clearGuestLoadTimer();
      stopSshHealthPoll();
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
      guest?.removeAttribute("src");
      navigation.setTerminalBadge?.({ count: 0, unread: false });
      updateMenuBarTerminalCounts({ count: 0, blockedCount: 0, workingCount: 0, doneCount: 0 });
      if (desktopState.targetMode === "local_host") {
        try {
          const started = await invoke("host_start_local");
          desktopState.targetInfo = started;
          syncTargetUi(started);
          desktopState.verified = true;
          desktopState.ready = true;
          desktopState.running = true;
          desktopState.bootFailed = false;
          desktopState.runtimeHealth = { vm_running: true, node_running: true };
          render();
          if (usesGuest(getCurrentPage())) {
            beginDocking("stage", "切回本机");
            loadGuest(buildTargetGuestUrl(started), getCurrentPage(), false, false);
          } else {
            syncHostCatRelayPanel(true);
            syncHostWorkspaceConfigPanel(true);
          }
        } catch (error) {
          desktopState.running = false;
          desktopState.bootFailed = true;
          if (status) status.textContent = String(error);
          render();
        }
      } else if (desktopState.targetMode === "remote_vps") {
        const view = await invoke("host_target_get").catch(() => desktopState.targetInfo);
        if (view) {
          desktopState.targetInfo = view;
          syncTargetUi(view);
        }
        desktopState.running = Boolean(desktopState.targetInfo?.active_url) && desktopState.targetInfo?.healthy !== false;
        desktopState.bootFailed = !desktopState.running;
        render();
        if (usesGuest(getCurrentPage()) && desktopState.targetInfo?.active_url) {
          beginDocking("stage", "连接远程节点");
          loadGuest(buildTargetGuestUrl(desktopState.targetInfo), getCurrentPage(), false, false);
        } else {
          syncHostCatRelayPanel(true);
          syncHostWorkspaceConfigPanel(true);
        }
      } else {
        render();
        if (usesGuest(getCurrentPage())) {
          void openPage(getCurrentPage());
        }
      }
    } finally {
      sshSwitchToLocalInFlight = false;
      desktopState.sshBusy = false;
      if (hasAnyConnectedSshTunnel() && isHostVisible()) {
        startSshHealthPoll();
      } else {
        stopSshHealthPoll();
      }
      renderSshHostUi();
      sendHostsUpdatedToGuest();
    }
  }
  async function deleteSshHost(id) {
    if (sshSwitchToLocalInFlight) return;
    sshHostsListEpoch += 1;
    deletingHostIds.add(id);
    let shouldSwitchLocal = false;
    try {
      bumpBackgroundConnectGen(id);
      backgroundConnectInFlight.delete(id);
      forgetSshAutoConnectHost(id);
      explicitlyDisconnectedHostIds.add(id);
      droppedHostIds.delete(id);
      cancelBackgroundSshReconnect(id);
      if (pendingSwitchHost?.id === id || backgroundConnectingHostIds.has(id)) {
        await cancelSshConnect(id);
      }
      const wasActive = desktopState.activeSshHost?.host_id === id;
      if (wasActive) {
        cancelSshAutoReconnect();
      }
      if (desktopState.sshSwitchError?.hostId === id) {
        desktopState.sshSwitchError = null;
      }
      renderSshHostUi();
      if (desktopState.sshMenuOpen) renderSshHostMenu();
      try {
        const list = await invoke("ssh_host_delete", { id });
        desktopState.sshHosts = Array.isArray(list?.hosts) ? list.hosts : [];
        desktopState.sshAliases = Array.isArray(list?.ssh_aliases) ? list.ssh_aliases : desktopState.sshAliases;
        if (wasActive) {
          closeSshHostMenu();
          shouldSwitchLocal = true;
        }
      } catch (error) {
        const targetHost = desktopState.sshHosts.find((h) => h.id === id);
        desktopState.sshSwitchError = {
          hostId: id,
          hostName: targetHost?.name || targetHost?.ssh_target || "目标主机",
          message: "删除失败：" + String(error)
        };
      }
    } finally {
      deletingHostIds.delete(id);
      sshHostsListEpoch += 1;
      renderSshHostUi();
      if (desktopState.sshMenuOpen) renderSshHostMenu();
      sendHostsUpdatedToGuest();
    }
    if (shouldSwitchLocal) {
      await switchToLocalHost({ disconnectActive: false });
    }
  }
  function initSshHosts() {
    window.addEventListener("online", handleSshNetworkOnline);
    window.addEventListener("offline", handleSshNetworkOffline);
    byId("sidebar-host-switcher")?.addEventListener("click", (event) => {
      event.stopPropagation();
      if (desktopState.sshMenuOpen) closeSshHostMenu();
      else openSshHostMenu();
    });
    document.addEventListener("click", (event) => {
      if (!desktopState.sshMenuOpen) return;
      const wrap = byId("sidebar-host-switcher-wrap");
      const target = event.target;
      if (wrap && target instanceof Node && wrap.contains(target)) return;
      closeSshHostMenu();
    });
    byId("ssh-reconnect-retry")?.addEventListener("click", () => {
      if (desktopState.activeSshHost && desktopState.activeSshHost.disconnected) {
        void connectSshHost(desktopState.activeSshHost.host_id);
      } else if (desktopState.sshSwitchError) {
        void connectSshHost(desktopState.sshSwitchError.hostId);
      }
    });
    byId("ssh-reconnect-local")?.addEventListener("click", () => {
      if (desktopState.activeSshHost && desktopState.activeSshHost.disconnected) {
        void switchToLocalHost({ disconnectActive: true });
      } else if (pendingSwitchHost) {
        void cancelSshConnect(pendingSwitchHost.id);
      } else if (desktopState.sshSwitchError) {
        desktopState.sshSwitchError = null;
        renderSshHostUi();
      }
    });
    byId("ssh-host-dialog")?.addEventListener("close", () => {
      if (sshDialogConnectingHostId) {
        const cancelId = sshDialogConnectingHostId;
        sshDialogConnectingHostId = null;
        void cancelSshConnect(cancelId);
      }
      sshDialogEditingId = null;
      sshDialogEditingOriginal = null;
      sshDialogAutoFilledName = "";
      setSshDialogError("");
      setSshDialogBusy(false);
    });
    byId("ssh-host-target")?.addEventListener("input", () => {
      setSshDialogError("");
      renderSshAliasChips();
    });
    byId("ssh-host-token")?.addEventListener("input", () => {
      const tokenInput = byId("ssh-host-token");
      const clearTokenInput = byId("ssh-host-clear-token");
      if (tokenInput?.value.trim() && clearTokenInput?.checked) {
        clearTokenInput.checked = false;
      }
    });
    byId("ssh-host-clear-token")?.addEventListener("change", () => {
      const tokenInput = byId("ssh-host-token");
      const clearTokenInput = byId("ssh-host-clear-token");
      if (clearTokenInput?.checked && tokenInput) {
        tokenInput.value = "";
      }
    });
    byId("ssh-host-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (sshDialogConnectingHostId) return;
      const nameInput = byId("ssh-host-name");
      const targetInput = byId("ssh-host-target");
      const portInput = byId("ssh-host-port");
      const remotePortInput = byId("ssh-host-remote-port");
      const timeoutInput = byId("ssh-host-timeout");
      const tokenInput = byId("ssh-host-token");
      const clearTokenInput = byId("ssh-host-clear-token");
      const sshTarget = (targetInput?.value || "").trim();
      if (!sshTarget) {
        setSshDialogError("请输入 SSH 主机（例如 macmini 或 user@192.168.1.10）");
        targetInput?.focus();
        return;
      }
      if (sshTarget.startsWith("-") || /\s/.test(sshTarget)) {
        setSshDialogError("SSH 主机不能以 - 开头或包含空格");
        targetInput?.focus();
        return;
      }
      const parseOptionalPort = (el, label) => {
        const raw = (el?.value || "").trim();
        if (!raw) return null;
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || String(parsed) !== raw || parsed < 1 || parsed > 65535) {
          throw new Error(`${label}必须为 1 到 65535 之间的整数`);
        }
        return parsed;
      };
      const parseOptionalTimeout = (el) => {
        const raw = (el?.value || "").trim();
        if (!raw) return null;
        const parsed = Number.parseInt(raw, 10);
        if (!Number.isInteger(parsed) || String(parsed) !== raw || parsed < 5 || parsed > 120) {
          throw new Error("连接超时必须为 5 到 120 秒之间的整数");
        }
        return parsed;
      };
      let sshPort = null;
      let remotePort = null;
      let connectTimeoutSecs = null;
      try {
        sshPort = parseOptionalPort(portInput, "SSH 端口");
        remotePort = parseOptionalPort(remotePortInput, "远端 ModelCat 端口");
        connectTimeoutSecs = parseOptionalTimeout(timeoutInput);
      } catch (validationError) {
        setSshDialogError(validationError instanceof Error ? validationError.message : String(validationError));
        return;
      }
      const name = (nameInput?.value || "").trim() || sshTarget;
      const remoteToken = (tokenInput?.value || "").trim() || null;
      const clearToken = Boolean(sshDialogEditingId && clearTokenInput?.checked && !remoteToken);
      const isEditMode = sshDialogEditingId !== null;
      const original = sshDialogEditingOriginal;
      const connectionParamsChanged = !isEditMode || !original || original.ssh_target !== sshTarget || (original.ssh_port ?? null) !== sshPort || (original.remote_port ?? null) !== remotePort || remoteToken !== null || clearToken;
      const wasActiveSidebar = Boolean(
        isEditMode && desktopState.activeSshHost?.host_id === sshDialogEditingId
      );
      const wasConnected = Boolean(
        isEditMode && (wasActiveSidebar && !desktopState.activeSshHost?.disconnected || original?.connected)
      );
      setSshDialogError("");
      setSshDialogBusy(
        true,
        !isEditMode ? "正在建立 SSH 隧道…" : connectionParamsChanged && wasConnected ? "正在保存并重连…" : "正在保存…"
      );
      const dialog = byId("ssh-host-dialog");
      try {
        const payload = {
          id: sshDialogEditingId,
          name,
          ssh_target: sshTarget,
          ssh_port: sshPort,
          remote_port: remotePort,
          connect_timeout_secs: connectTimeoutSecs,
          remote_token: remoteToken,
          clear_token: clearToken
        };
        const saved = await invoke("ssh_host_save", { host: payload });
        sshDialogEditingId = saved.id;
        applySshHostsList(saved);
        if (!isEditMode) {
          sshDialogConnectingHostId = saved.id;
          const ok = await connectSshHost(saved.id, { fromDialog: true, activateSidebar: true });
          if (!ok || !dialog?.open) return;
        } else if (connectionParamsChanged && wasConnected) {
          sshDialogConnectingHostId = saved.id;
          try {
            const disconnectedList = await invoke("ssh_host_disconnect", { id: saved.id });
            applySshHostsList(disconnectedList);
            cancelSshAutoReconnect();
          } catch {
          }
          let ok = false;
          try {
            ok = await connectSshHost(saved.id, { fromDialog: true, activateSidebar: wasActiveSidebar });
          } catch (reconnectErr) {
            const errMsg = reconnectErr instanceof Error ? reconnectErr.message : String(reconnectErr);
            await refreshSshHosts();
            if (wasActiveSidebar && desktopState.activeSshHost?.host_id === saved.id) {
              desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: errMsg
              };
            }
            renderSshHostUi();
            sendHostsUpdatedToGuest();
            throw reconnectErr;
          }
          if (!ok || !dialog?.open) {
            await refreshSshHosts();
            if (wasActiveSidebar && desktopState.activeSshHost?.host_id === saved.id) {
              desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: false,
                error: "已取消重连"
              };
            }
            renderSshHostUi();
            sendHostsUpdatedToGuest();
            return;
          }
        }
        sshDialogConnectingHostId = null;
        sshDialogEditingId = null;
        sshDialogEditingOriginal = null;
        if (dialog?.open) dialog.close();
      } catch (error) {
        if (!dialog?.open) return;
        const msg = error instanceof Error ? error.message : String(error);
        setSshDialogError(msg);
      } finally {
        sshDialogConnectingHostId = null;
        setSshDialogBusy(false);
      }
    });
  }

  // desktop/host-target.ts
  function buildTargetGuestUrl(view) {
    if (!view?.active_url) return "";
    const url = new URL(view.active_url);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    if (view.token) url.hash = "token=" + encodeURIComponent(view.token);
    return url.href;
  }
  function buildSshGuestUrl(host) {
    const url = new URL(host.origin);
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    if (host.token) url.hash = "token=" + encodeURIComponent(host.token);
    return url.href;
  }
  function selectedTargetRadio() {
    const val = byId("target-mode-selector")?.querySelector('input[name="target-mode"]:checked')?.value;
    return val === "remote_vps" ? "remote_vps" : "local_host";
  }
  function syncTargetRemoteTokenToggle() {
    const input = byId("target-remote-token");
    const toggleBtn = byId("target-remote-token-toggle");
    if (!input || !toggleBtn) return;
    const hasValue = input.value.length > 0;
    if (!hasValue && input.type !== "password") {
      setTargetRemoteTokenVisible(false);
    }
    toggleBtn.hidden = !hasValue;
    toggleBtn.disabled = input.disabled || !hasValue;
  }
  function setTargetRemoteTokenVisible(visible) {
    const input = byId("target-remote-token");
    const toggleBtn = byId("target-remote-token-toggle");
    if (!input || !toggleBtn) return;
    const effective = Boolean(visible) && input.value.length > 0;
    input.type = effective ? "text" : "password";
    const label = effective ? "隐藏远程管理令牌" : "显示远程管理令牌";
    toggleBtn.title = label;
    toggleBtn.setAttribute("aria-label", label);
    toggleBtn.setAttribute("aria-pressed", String(effective));
    window.modelcatVisuals?.setIcon(toggleBtn, effective ? "eyeOff" : "eye");
  }
  function isTargetModeDirty() {
    const selected = selectedTargetRadio();
    if (!desktopState.targetInfo) return true;
    const currentMode = desktopState.targetInfo.mode === "remote_vps" ? "remote_vps" : "local_host";
    if (selected !== currentMode) return true;
    if (selected === "local_host") {
      const bind = (byId("target-local-bind")?.value || "").trim() || "127.0.0.1:19701";
      const savedBind = (desktopState.targetInfo.bind || "127.0.0.1:19701").trim();
      return bind !== savedBind;
    }
    const url = (byId("target-remote-url")?.value || "").trim().replace(/\/+$/, "");
    const savedUrl = (desktopState.targetInfo.remote_url || "").trim().replace(/\/+$/, "");
    const label = (byId("target-remote-label")?.value || "").trim();
    const savedLabel = (desktopState.targetInfo.remote_label || "").trim();
    const tokenVal = (byId("target-remote-token")?.value || "").trim();
    if (url !== savedUrl || label !== savedLabel || Boolean(tokenVal)) return true;
    return desktopState.targetInfo.healthy === false;
  }
  function updateTargetApplyButton() {
    const applyBtn = byId("target-mode-apply");
    if (applyBtn) applyBtn.disabled = desktopState.switchingTarget || !isTargetModeDirty();
  }
  function updateTargetFormFields(selected) {
    const localFields = byId("target-local-fields");
    const remoteFields = byId("target-remote-fields");
    if (!localFields || !remoteFields) return;
    const isLocal = selected === "local_host";
    const isRemote = selected === "remote_vps";
    localFields.hidden = !isLocal;
    remoteFields.hidden = !isRemote;
    const localBind = byId("target-local-bind");
    if (localBind) {
      localBind.disabled = !isLocal;
      localBind.required = isLocal;
    }
    const remoteUrl = byId("target-remote-url");
    if (remoteUrl) {
      remoteUrl.disabled = !isRemote;
      remoteUrl.required = isRemote;
    }
    for (const id of ["target-remote-token", "target-remote-label"]) {
      const el = byId(id);
      if (el) el.disabled = !isRemote;
    }
    if (!isRemote) setTargetRemoteTokenVisible(false);
    syncTargetRemoteTokenToggle();
    updateTargetApplyButton();
  }
  function setTargetModeEditorOpen(open) {
    const editor = byId("target-mode-editor");
    const toggleBtn = byId("target-mode-toggle");
    if (!editor || !toggleBtn) return;
    const expanded = Boolean(open);
    editor.hidden = !expanded;
    toggleBtn.setAttribute("aria-expanded", String(expanded));
    if (!expanded) setTargetRemoteTokenVisible(false);
  }
  function syncTargetUi(view) {
    if (!view) return;
    const uiMode = view.mode === "remote_vps" ? "remote_vps" : "local_host";
    const selector = byId("target-mode-selector");
    if (selector) {
      const radio = selector.querySelector('input[value="' + uiMode + '"]');
      if (radio) radio.checked = true;
    }
    const localBind = byId("target-local-bind");
    if (localBind && view.bind) localBind.value = view.bind;
    const remoteUrl = byId("target-remote-url");
    if (remoteUrl && view.remote_url != null) remoteUrl.value = view.remote_url;
    const remoteLabel = byId("target-remote-label");
    if (remoteLabel) remoteLabel.value = view.remote_label || "";
    const remoteToken = byId("target-remote-token");
    if (remoteToken) {
      remoteToken.placeholder = view.has_remote_token ? "已保存管理令牌（留空保持不变）" : "输入远程节点的 control.token";
    }
    updateTargetFormFields(uiMode);
    const badge = byId("target-mode-badge");
    const endpoint = byId("target-mode-endpoint");
    const caption = byId("target-mode-caption");
    if (badge && window.modelcatVisuals) {
      if (view.mode === "local_host") {
        window.modelcatVisuals.stateBadge(
          badge,
          view.healthy ? "online" : "idle",
          view.healthy ? "本机模式" : "本机模式（未启动）"
        );
        if (endpoint) {
          const bind = view.healthy ? view.bind || "127.0.0.1:19701" : "";
          endpoint.textContent = bind;
          endpoint.hidden = !bind;
        }
        if (caption) {
          caption.textContent = view.healthy ? "本地模型网关运行在此 Mac 上" : "本地节点尚未启动，启动工作区后即可使用";
        }
      } else if (view.mode === "remote_vps") {
        window.modelcatVisuals.stateBadge(
          badge,
          view.healthy ? "online" : "pending",
          view.healthy ? "远程节点" : "远程节点（待连接）"
        );
        if (endpoint) {
          const label = (view.remote_label || "").trim();
          endpoint.textContent = label;
          endpoint.hidden = !label;
        }
        if (caption) {
          caption.textContent = view.remote_url ? "当前通过远程管理令牌连接到云端节点（" + view.remote_url + "）" : "当前通过远程管理令牌连接到云端节点";
        }
      } else {
        window.modelcatVisuals.stateBadge(
          badge,
          desktopState.running ? "online" : "idle",
          desktopState.running ? "工作区运行中" : "工作区"
        );
        if (endpoint) {
          endpoint.textContent = "";
          endpoint.hidden = true;
        }
        if (caption) caption.textContent = "独立工作区运行环境";
      }
    }
    for (const el of document.querySelectorAll("[data-legacy-vm-only]")) {
      el.hidden = view.mode !== "legacy_vm";
    }
    if (view.mode !== "legacy_vm") {
      const exitStatus = byId("exit-save-status");
      const settingsError = byId("settings-error");
      const exitRetry = byId("exit-retry");
      if (exitStatus) exitStatus.textContent = "";
      if (settingsError) {
        settingsError.textContent = "";
        settingsError.hidden = true;
      }
      if (exitRetry) exitRetry.hidden = true;
    }
  }
  function updateConnectivity() {
    const offline = navigator.onLine === false;
    const internetStatus = byId("internet-status");
    if (internetStatus) internetStatus.hidden = !isLegacyVm() || !desktopState.verified || !offline;
    if (isLegacyVm() && !desktopState.verified && !desktopState.verifying) {
      const feedback = byId("platform-status");
      if (feedback) {
        if (offline) {
          feedback.textContent = "当前离线。首次验证需要联网，请连接网络后重试。";
          desktopState.verificationInterrupted = true;
        } else if (desktopState.verificationInterrupted) {
          feedback.textContent = "网络已恢复，可以继续验证。";
        } else if (!desktopState.verificationFailed) {
          feedback.textContent = "";
        }
      }
    }
  }
  function initHostTarget() {
    byId("target-remote-token-toggle")?.addEventListener("click", () => {
      const input = byId("target-remote-token");
      if (input && !input.disabled && input.value.length > 0) setTargetRemoteTokenVisible(input.type === "password");
    });
    syncTargetRemoteTokenToggle();
    byId("target-mode-toggle")?.addEventListener("click", () => {
      const editor = byId("target-mode-editor");
      if (!editor) return;
      setTargetModeEditorOpen(editor.hidden);
    });
    byId("target-mode-cancel")?.addEventListener("click", () => {
      setTargetModeEditorOpen(false);
      byId("target-mode-toggle")?.focus({ preventScroll: true });
    });
    byId("target-mode-selector")?.addEventListener("change", () => {
      updateTargetFormFields(selectedTargetRadio());
      const feedback = byId("target-mode-status");
      if (feedback) feedback.textContent = "";
    });
    for (const id of ["target-local-bind", "target-remote-url", "target-remote-token", "target-remote-label"]) {
      byId(id)?.addEventListener("input", () => {
        if (id === "target-remote-token") syncTargetRemoteTokenToggle();
        updateTargetApplyButton();
        const feedback = byId("target-mode-status");
        if (feedback) feedback.textContent = "";
      });
    }
    byId("target-mode-form")?.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (desktopState.switchingTarget || !isTargetModeDirty()) return;
      const feedback = byId("target-mode-status");
      const selected = selectedTargetRadio();
      let mode;
      let remoteToken = null;
      if (selected === "local_host") {
        const bind = (byId("target-local-bind")?.value || "").trim() || "127.0.0.1:19701";
        mode = { mode: "local_host", bind };
      } else {
        const remoteUrlInput = byId("target-remote-url");
        const baseUrl = (remoteUrlInput?.value || "").trim();
        const label = (byId("target-remote-label")?.value || "").trim();
        const tokenInput = (byId("target-remote-token")?.value || "").trim();
        if (!baseUrl) {
          if (feedback) feedback.textContent = "请输入远程 VPS 地址（https://...）";
          remoteUrlInput?.focus();
          return;
        }
        mode = { mode: "remote_vps", base_url: baseUrl, label: label || null };
        remoteToken = tokenInput || null;
      }
      desktopState.switchingTarget = true;
      if (feedback) feedback.textContent = selected === "remote_vps" ? "正在验证并连接远程节点…" : "正在切换连接目标…";
      render();
      try {
        const view = await invoke("host_target_set", { mode, remoteToken });
        const tokenField = byId("target-remote-token");
        if (tokenField) tokenField.value = "";
        setTargetRemoteTokenVisible(false);
        syncTargetRemoteTokenToggle();
        desktopState.guestReady = false;
        desktopState.guestOrigin = "";
        detachAllNativeTerminals();
        guest?.removeAttribute("src");
        desktopState.activeSshHost = null;
        cancelSshAutoReconnect();
        stopSshHealthPoll();
        desktopState.targetMode = view.mode;
        desktopState.targetInfo = view;
        desktopState.bootFailed = false;
        resetHostNodeCaches();
        setTargetModeEditorOpen(false);
        syncTargetUi(view);
        if (view.mode === "local_host") {
          desktopState.verified = true;
          desktopState.ready = true;
          desktopState.running = true;
          desktopState.busy = false;
          desktopState.stopping = false;
          desktopState.startFailed = false;
          desktopState.runtimeHealth = { vm_running: true, node_running: true };
          if (feedback) feedback.textContent = "已切换到本机模式（" + (view.bind || "") + "）";
          setCurrentPage("overview");
          savePage();
          beginDocking("stage", "启动本地服务");
          render();
          loadGuest(buildTargetGuestUrl(view), "overview");
        } else {
          desktopState.verified = true;
          desktopState.ready = true;
          desktopState.running = Boolean(view.active_url) && view.healthy !== false;
          desktopState.busy = false;
          desktopState.stopping = false;
          desktopState.startFailed = false;
          desktopState.bootFailed = Boolean(view.active_url) && view.healthy === false;
          desktopState.runtimeHealth = { vm_running: true, node_running: view.healthy !== false };
          if (feedback) feedback.textContent = "已连接到远程 VPS";
          setCurrentPage("overview");
          savePage();
          if (view.active_url && view.healthy !== false) beginDocking("stage", "连接远程节点");
          render();
          if (view.active_url) loadGuest(buildTargetGuestUrl(view), "overview");
        }
      } catch (error) {
        if (feedback) feedback.textContent = "切换失败：" + String(error);
      } finally {
        desktopState.switchingTarget = false;
        render();
      }
    });
  }

  // desktop/downloads.ts
  var pathEl = byId("download-dir-path");
  var chooseBtn = byId("download-dir-choose");
  var resetBtn = byId("download-dir-reset");
  var errorEl = byId("download-dir-error");
  var downloadDirBusy = false;
  var currentInfo = null;
  function setError(message) {
    if (!errorEl) return;
    if (message) {
      errorEl.textContent = message;
      errorEl.hidden = false;
    } else {
      errorEl.textContent = "";
      errorEl.hidden = true;
    }
  }
  function renderDownloadDir(info) {
    currentInfo = info;
    if (pathEl) {
      if (info) {
        pathEl.textContent = info.displayPath || info.path;
        pathEl.title = info.path;
      } else {
        pathEl.textContent = "~/Downloads";
        pathEl.title = "";
      }
    }
    if (chooseBtn) {
      chooseBtn.disabled = downloadDirBusy;
    }
    if (resetBtn) {
      const isDefault = info ? Boolean(info.isDefault) : true;
      resetBtn.hidden = isDefault;
      resetBtn.disabled = downloadDirBusy || isDefault;
    }
  }
  async function loadHostDownloadDir() {
    if (!pathEl && !chooseBtn) return;
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError("");
    try {
      const info = await invoke("host_download_dir_get");
      downloadDirBusy = false;
      renderDownloadDir(info);
    } catch (failure) {
      downloadDirBusy = false;
      renderDownloadDir(currentInfo);
      setError(String(failure));
    }
  }
  async function chooseDownloadDir() {
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError("");
    try {
      const updated = await invoke("host_download_dir_choose");
      downloadDirBusy = false;
      if (updated) {
        renderDownloadDir(updated);
      } else {
        renderDownloadDir(currentInfo);
      }
    } catch (failure) {
      downloadDirBusy = false;
      renderDownloadDir(currentInfo);
      setError(String(failure));
    }
  }
  async function resetDownloadDir() {
    if (downloadDirBusy || !window.__TAURI__?.core?.invoke) return;
    downloadDirBusy = true;
    if (chooseBtn) chooseBtn.disabled = true;
    if (resetBtn) resetBtn.disabled = true;
    setError("");
    try {
      const updated = await invoke("host_download_dir_reset");
      downloadDirBusy = false;
      renderDownloadDir(updated);
    } catch (failure) {
      downloadDirBusy = false;
      renderDownloadDir(currentInfo);
      setError(String(failure));
    }
  }
  function initHostDownloadDir() {
    chooseBtn?.addEventListener("click", () => {
      void chooseDownloadDir();
    });
    resetBtn?.addEventListener("click", () => {
      void resetDownloadDir();
    });
  }

  // desktop/external-editor.ts
  var selectEl = byId("external-editor-select");
  var customRowEl = byId("external-editor-custom-row");
  var customInputEl = byId("external-editor-custom-input");
  var customSaveBtn = byId("external-editor-custom-save");
  var statusEl = byId("external-editor-status");
  var busy = false;
  var currentInfo2 = null;
  var statusResetTimer = 0;
  function setStatus(message, tone = "error") {
    if (!statusEl) return;
    window.clearTimeout(statusResetTimer);
    statusResetTimer = 0;
    if (!message) {
      statusEl.textContent = "";
      statusEl.hidden = true;
      delete statusEl.dataset.tone;
      return;
    }
    statusEl.textContent = message;
    statusEl.dataset.tone = tone;
    statusEl.hidden = false;
    if (tone === "ok") {
      statusResetTimer = window.setTimeout(() => {
        if (statusEl.dataset.tone === "ok") {
          statusEl.hidden = true;
          statusEl.textContent = "";
        }
      }, 2600);
    }
  }
  function sendExternalEditorInfoToGuest() {
    const editorId = currentInfo2?.editorId || "system";
    const editorLabel = currentInfo2?.editorLabel || "系统默认应用";
    sendToGuest({
      type: "modelcat:external-editor-info",
      editorId,
      editorLabel
    });
  }
  function syncCustomRowVisibility(selectedId) {
    const isCustom = selectedId === "custom";
    if (customRowEl) {
      customRowEl.hidden = !isCustom;
    }
    if (customInputEl) {
      customInputEl.disabled = busy || !isCustom;
    }
    if (customSaveBtn) {
      customSaveBtn.disabled = busy || !isCustom;
    }
  }
  function renderExternalEditor(info) {
    currentInfo2 = info;
    if (selectEl) {
      selectEl.replaceChildren();
      const options = info?.availableEditors ?? [
        { id: "system", label: "系统默认应用", installed: true, supportsRemoteSsh: false }
      ];
      for (const item of options) {
        const option = document.createElement("option");
        option.value = item.id;
        const showInstalledTag = item.id !== "system" && item.id !== "custom" && item.installed;
        option.textContent = showInstalledTag ? `${item.label}（已安装）` : item.label;
        selectEl.append(option);
      }
      selectEl.value = info?.editorId || "system";
      selectEl.disabled = busy || !info;
    }
    if (customInputEl && info?.customApp !== void 0 && info.customApp !== null) {
      if (document.activeElement !== customInputEl) {
        customInputEl.value = info.customApp;
      }
    }
    syncCustomRowVisibility(selectEl?.value || info?.editorId || "system");
  }
  async function loadHostExternalEditor() {
    if (!window.__TAURI__?.core?.invoke) return;
    if (busy) return;
    busy = true;
    if (selectEl) selectEl.disabled = true;
    syncCustomRowVisibility(selectEl?.value || currentInfo2?.editorId || "system");
    setStatus("");
    try {
      const info = await invoke("host_external_editor_get");
      busy = false;
      renderExternalEditor(info);
      sendExternalEditorInfoToGuest();
    } catch (failure) {
      busy = false;
      renderExternalEditor(currentInfo2);
      setStatus(String(failure), "error");
    }
  }
  async function saveExternalEditor(editorId, customApp) {
    if (!window.__TAURI__?.core?.invoke || busy) return;
    busy = true;
    if (selectEl) selectEl.disabled = true;
    syncCustomRowVisibility(editorId);
    setStatus("");
    try {
      const updated = await invoke("host_external_editor_set", {
        editorId,
        customApp
      });
      busy = false;
      renderExternalEditor(updated);
      sendExternalEditorInfoToGuest();
      setStatus(`已切换为「${updated.editorLabel}」`, "ok");
    } catch (failure) {
      busy = false;
      renderExternalEditor(currentInfo2);
      setStatus(String(failure), "error");
    }
  }
  function handleGuestOpenExternalFile(message, replyToSameGuest) {
    const requestId = message.requestId ?? null;
    const rawPath = typeof message.path === "string" ? message.path.trim() : "";
    const rawCwd = typeof message.cwd === "string" && message.cwd.trim() ? message.cwd.trim() : null;
    const rawHostId = typeof message.hostId === "string" && message.hostId.trim() ? message.hostId.trim() : null;
    if (!rawPath) {
      replyToSameGuest({
        type: "modelcat:open-terminal-file-external-result",
        requestId,
        ok: false,
        error: "文件路径为空"
      });
      return;
    }
    invoke("host_open_terminal_file_external", {
      path: rawPath,
      cwd: rawCwd,
      hostId: rawHostId
    }).then(
      (result) => {
        replyToSameGuest({
          type: "modelcat:open-terminal-file-external-result",
          requestId,
          ok: true,
          mode: result?.mode ?? "local",
          editorLabel: result?.editorLabel ?? currentInfo2?.editorLabel ?? "系统默认应用",
          targetDisplay: result?.targetDisplay ?? rawPath
        });
      },
      (error) => {
        replyToSameGuest({
          type: "modelcat:open-terminal-file-external-result",
          requestId,
          ok: false,
          error: String(error)
        });
      }
    );
  }
  function initHostExternalEditor() {
    selectEl?.addEventListener("change", () => {
      const nextId = selectEl.value;
      setStatus("");
      syncCustomRowVisibility(nextId);
      if (nextId === "custom") {
        if (customInputEl) {
          if (!customInputEl.value.trim() && currentInfo2?.customApp) {
            customInputEl.value = currentInfo2.customApp;
          }
          customInputEl.focus({ preventScroll: true });
        }
        return;
      }
      const preservedCustom = customInputEl?.value.trim() || currentInfo2?.customApp || null;
      void saveExternalEditor(nextId, preservedCustom);
    });
    const submitCustom = () => {
      const raw = customInputEl?.value.trim() || "";
      if (!raw) {
        setStatus("请输入应用名称，例如 Windsurf 或 Nova", "error");
        customInputEl?.focus({ preventScroll: true });
        return;
      }
      void saveExternalEditor("custom", raw);
    };
    customSaveBtn?.addEventListener("click", submitCustom);
    customInputEl?.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitCustom();
      }
    });
  }

  // desktop/shortcuts.ts
  var shortcutsState = {
    recordingAction: null,
    terminalDefaultProxy: false,
    terminalFontSize: 13
  };
  var pendingGuestShortcut = null;
  function clearPendingGuestShortcut() {
    if (!pendingGuestShortcut) return;
    window.clearTimeout(pendingGuestShortcut.timer);
    pendingGuestShortcut = null;
  }
  function flushPendingGuestShortcut(readyPage) {
    if (!pendingGuestShortcut || pendingGuestShortcut.targetPage !== readyPage) return false;
    const pending = pendingGuestShortcut;
    clearPendingGuestShortcut();
    focusGuestFrame(() => {
      if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === readyPage) {
        sendToGuest(pending.payload);
      }
    });
    return true;
  }
  var isMacHost = isMacPlatform();
  var hostShortcutsConfig = loadShortcutsConfig(isMacHost);
  var pendingShortcutConflict = null;
  var shortcutFeedbackMessage = "";
  var shortcutFeedbackTone = "info";
  var TERMINAL_DEFAULT_PROXY_STORAGE_KEY = "modelcat.terminal.defaultProxy";
  var LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY = "modelcat.launcher.useFixedEgress";
  var LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY = "modelcat.launcher.embeddedProxy";
  function readHostTerminalDefaultProxy() {
    try {
      const raw = localStorage.getItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY);
      if (raw === "1" || raw === "true") return true;
      if (raw === "0" || raw === "false") return false;
      const legacyUse = localStorage.getItem(LEGACY_LAUNCHER_USE_FIXED_EGRESS_KEY);
      if (legacyUse === "1" || legacyUse === "true") return true;
      if (legacyUse === "0" || legacyUse === "false") return false;
      const legacyEmbedded = localStorage.getItem(LEGACY_LAUNCHER_EMBEDDED_PROXY_KEY);
      if (legacyEmbedded === "1" || legacyEmbedded === "true") return true;
    } catch {
    }
    return false;
  }
  function writeHostTerminalDefaultProxy(enabled) {
    try {
      localStorage.setItem(TERMINAL_DEFAULT_PROXY_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
    }
  }
  function sendTerminalEgressDefaultToGuest() {
    if (!desktopState.guestReady) return;
    sendToGuest({
      type: "terminal-egress-default",
      enabled: shortcutsState.terminalDefaultProxy
    });
  }
  function syncHostTerminalDefaultProxyUi() {
    const toggle2 = byId("host-egress-terminal-default");
    if (toggle2) {
      toggle2.checked = shortcutsState.terminalDefaultProxy;
    }
  }
  function sendShortcutsToGuest() {
    if (!desktopState.guestReady) return;
    sendToGuest({
      type: "shortcuts-config",
      config: hostShortcutsConfig
    });
    sendToGuest({
      type: "terminal-font-size",
      fontSize: shortcutsState.terminalFontSize
    });
  }
  function setShortcutFeedback(message, tone = "info") {
    shortcutFeedbackMessage = message;
    shortcutFeedbackTone = tone;
    const el = byId("host-shortcuts-feedback");
    if (!el) return;
    if (!message) {
      el.hidden = true;
      el.textContent = "";
      delete el.dataset.tone;
      return;
    }
    el.hidden = false;
    el.textContent = message;
    el.dataset.tone = tone;
  }
  function clearPendingShortcutConflict() {
    pendingShortcutConflict = null;
    const banner = byId("host-shortcuts-conflict");
    if (banner) banner.hidden = true;
  }
  function cancelShortcutRecording(clearFeedback = false) {
    const wasRecording = shortcutsState.recordingAction !== null;
    shortcutsState.recordingAction = null;
    clearPendingShortcutConflict();
    if (clearFeedback) setShortcutFeedback("");
    if (wasRecording) renderShortcutsSettings();
  }
  function commitShortcutsConfig(next, feedback = "") {
    hostShortcutsConfig = cloneShortcutsConfig(next);
    saveShortcutsConfig(hostShortcutsConfig);
    sendShortcutsToGuest();
    clearPendingShortcutConflict();
    setShortcutFeedback(feedback, "info");
    renderShortcutsSettings();
  }
  function buildKeycapGroup(tokens) {
    const frag = document.createDocumentFragment();
    for (const token of tokens) {
      const kbd = document.createElement("kbd");
      kbd.className = "shortcut-kbd";
      kbd.textContent = token;
      frag.append(kbd);
    }
    return frag;
  }
  function renderShortcutsSettings() {
    const newTabKbd = byId("host-new-tab-kbd");
    if (newTabKbd) {
      newTabKbd.textContent = formatShortcutBinding(hostShortcutsConfig.bindings.new_terminal_tab, isMacHost);
    }
    const behaviorGroup = byId("host-new-tab-action");
    if (behaviorGroup) {
      for (const btn of behaviorGroup.querySelectorAll("button[data-new-tab-action]")) {
        const selected = btn.dataset.newTabAction === hostShortcutsConfig.newTabAction;
        btn.setAttribute("aria-pressed", String(selected));
      }
    }
    const resetAllBtn = byId("host-shortcuts-reset-all");
    if (resetAllBtn) {
      resetAllBtn.disabled = isConfigDefault(hostShortcutsConfig, isMacHost);
    }
    const conflictBanner = byId("host-shortcuts-conflict");
    const conflictText = byId("host-shortcuts-conflict-text");
    if (conflictBanner && conflictText) {
      if (pendingShortcutConflict) {
        const comboText = formatShortcutBinding(pendingShortcutConflict.binding, isMacHost);
        conflictText.textContent = `「${comboText}」当前已绑定给「${pendingShortcutConflict.conflictLabel}」。确认后将自动互换两者的快捷键。`;
        conflictBanner.hidden = false;
      } else {
        conflictBanner.hidden = true;
        conflictText.textContent = "";
      }
    }
    const listEl = byId("host-shortcuts-list");
    if (listEl) {
      const frag = document.createDocumentFragment();
      for (const meta of SHORTCUT_ACTION_META) {
        const binding = hostShortcutsConfig.bindings[meta.id];
        const isRecording = shortcutsState.recordingAction === meta.id;
        const isDefault = isBindingDefault(meta.id, binding, isMacHost);
        const row = document.createElement("div");
        row.className = "shortcut-row";
        row.setAttribute("role", "listitem");
        row.dataset.shortcutAction = meta.id;
        if (isRecording) row.dataset.recording = "true";
        const info = document.createElement("div");
        info.className = "shortcut-row-meta";
        const title = document.createElement("span");
        title.className = "settings-row-label shortcut-row-label";
        title.textContent = meta.label;
        const desc = document.createElement("small");
        desc.className = "field-hint shortcut-row-desc";
        desc.textContent = meta.description;
        info.append(title, desc);
        const controls = document.createElement("div");
        controls.className = "shortcut-row-controls";
        if (!isDefault && !isRecording) {
          const resetBtn2 = document.createElement("button");
          resetBtn2.type = "button";
          resetBtn2.className = "quiet-button shortcut-reset-btn";
          resetBtn2.dataset.shortcutReset = meta.id;
          resetBtn2.textContent = "重置";
          resetBtn2.setAttribute("aria-label", `重置「${meta.label}」为默认快捷键`);
          controls.append(resetBtn2);
        }
        const keyBtn = document.createElement("button");
        keyBtn.type = "button";
        keyBtn.className = "shortcut-keycap-btn";
        keyBtn.dataset.shortcutRecord = meta.id;
        keyBtn.setAttribute("aria-pressed", String(isRecording));
        if (isRecording) {
          keyBtn.dataset.recording = "true";
          keyBtn.setAttribute("aria-label", `正在为「${meta.label}」录制快捷键，按 Esc 取消`);
          const prompt = document.createElement("span");
          prompt.className = "shortcut-recording-label";
          prompt.textContent = "请按下快捷键…";
          keyBtn.append(prompt);
        } else {
          const formatted = formatShortcutBinding(binding, isMacHost);
          keyBtn.setAttribute("aria-label", `${meta.label}，当前快捷键 ${formatted}，点击修改`);
          keyBtn.title = "点击录制新快捷键";
          keyBtn.append(buildKeycapGroup(formatShortcutTokens(binding, isMacHost)));
        }
        controls.append(keyBtn);
        row.append(info, controls);
        frag.append(row);
      }
      listEl.replaceChildren(frag);
    }
    const builtinListEl = byId("host-shortcuts-builtin-list");
    if (builtinListEl) {
      const frag = document.createDocumentFragment();
      for (const item of BUILTIN_SHORTCUT_META) {
        const row = document.createElement("div");
        row.className = "shortcut-row shortcut-row-builtin";
        row.setAttribute("role", "listitem");
        row.dataset.shortcutBuiltin = item.id;
        const info = document.createElement("div");
        info.className = "shortcut-row-meta";
        const title = document.createElement("span");
        title.className = "settings-row-label shortcut-row-label";
        title.textContent = item.label;
        const desc = document.createElement("small");
        desc.className = "field-hint shortcut-row-desc";
        desc.textContent = item.description;
        info.append(title, desc);
        const controls = document.createElement("div");
        controls.className = "shortcut-row-controls";
        const tag = document.createElement("span");
        tag.className = "shortcut-builtin-tag";
        tag.textContent = "内置";
        const keyGroup = document.createElement("span");
        keyGroup.className = "shortcut-keycap-static";
        keyGroup.append(buildKeycapGroup(isMacHost ? item.macKeys : item.otherKeys));
        controls.append(tag, keyGroup);
        row.append(info, controls);
        frag.append(row);
      }
      builtinListEl.replaceChildren(frag);
    }
    if (shortcutFeedbackMessage) {
      setShortcutFeedback(shortcutFeedbackMessage, shortcutFeedbackTone);
    }
  }
  var closeShortcutSeq = 0;
  var pendingCloseShortcutId = 0;
  var pendingCloseShortcutTimer = 0;
  var lastHostCloseHandledAt = -Infinity;
  var HOST_CLOSE_SHORTCUT_DEDUP_MS = 150;
  var GUEST_CLOSE_SHORTCUT_TIMEOUT_MS = 600;
  function clearPendingCloseShortcut() {
    if (pendingCloseShortcutTimer) {
      clearTimeout(pendingCloseShortcutTimer);
      pendingCloseShortcutTimer = 0;
    }
    pendingCloseShortcutId = 0;
  }
  function invokeHideMainWindow() {
    clearPendingCloseShortcut();
    lastHostCloseHandledAt = performance.now();
    void invoke("hide_main_window").catch(() => {
    });
  }
  function closeTopOpenHostDialog() {
    const openDialogs = Array.from(document.querySelectorAll("dialog[open]"));
    const top = openDialogs.at(-1);
    if (!top) return false;
    const cancelEvent = new Event("cancel", { cancelable: true });
    if (top.dispatchEvent(cancelEvent) && top.open) {
      top.close();
    }
    return true;
  }
  function matchesPendingCloseShortcut(requestId) {
    return requestId === pendingCloseShortcutId;
  }
  function dispatchHostTerminalShortcut(action, tabIndex, dir) {
    if (!desktopState.guestReady || !desktopState.running || desktopState.stopping) return;
    if (desktopState.targetMode === "remote_vps" && !desktopState.activeSshHost) return;
    const payload = { type: "shortcut-action", action };
    if (typeof tabIndex === "number") payload.tabIndex = tabIndex;
    if (dir) payload.dir = dir;
    const needsTerminalPage = action !== "jump_palette" || !usesGuest(getCurrentPage());
    if (needsTerminalPage && getCurrentPage() !== "terminal") {
      clearPendingGuestShortcut();
      const fallbackTimer = window.setTimeout(() => {
        flushPendingGuestShortcut("terminal");
      }, 250);
      pendingGuestShortcut = {
        targetPage: "terminal",
        payload,
        timer: fallbackTimer
      };
      void openPage("terminal", false);
    } else {
      focusGuestFrame(() => {
        sendToGuest(payload);
      });
    }
  }
  function initShortcuts() {
    shortcutsState.terminalDefaultProxy = readHostTerminalDefaultProxy();
    shortcutsState.terminalFontSize = loadTerminalFontSize();
    (() => {
      byId("host-new-tab-action")?.addEventListener("click", (event) => {
        const btn = event.target instanceof Element ? event.target.closest("button[data-new-tab-action]") : null;
        if (!btn) return;
        const nextAction = btn.dataset.newTabAction === "quick_launch" ? "quick_launch" : "shell";
        if (nextAction === hostShortcutsConfig.newTabAction) return;
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        next.newTabAction = nextAction;
        commitShortcutsConfig(next);
      });
      byId("host-shortcuts-list")?.addEventListener("click", (event) => {
        const target = event.target instanceof Element ? event.target : null;
        const resetBtn2 = target?.closest("button[data-shortcut-reset]");
        if (resetBtn2?.dataset.shortcutReset) {
          const actionId = resetBtn2.dataset.shortcutReset;
          const defBinding = getDefaultBinding(actionId, isMacHost);
          const conflict = findShortcutConflict(hostShortcutsConfig, actionId, defBinding);
          const next = cloneShortcutsConfig(hostShortcutsConfig);
          if (conflict) {
            next.bindings[conflict.id] = { ...next.bindings[actionId] };
          }
          next.bindings[actionId] = defBinding;
          shortcutsState.recordingAction = null;
          commitShortcutsConfig(next);
          return;
        }
        const recordBtn = target?.closest("button[data-shortcut-record]");
        if (recordBtn?.dataset.shortcutRecord) {
          const actionId = recordBtn.dataset.shortcutRecord;
          if (shortcutsState.recordingAction === actionId) {
            cancelShortcutRecording(true);
          } else {
            shortcutsState.recordingAction = actionId;
            clearPendingShortcutConflict();
            setShortcutFeedback("请直接按下目标快捷键组合，按 Esc 取消", "info");
            renderShortcutsSettings();
            const activeBtn = byId("host-shortcuts-list")?.querySelector(
              `button[data-shortcut-record="${actionId}"]`
            );
            activeBtn?.focus({ preventScroll: true });
          }
        }
      });
      byId("host-shortcuts-reset-all")?.addEventListener("click", () => {
        shortcutsState.recordingAction = null;
        commitShortcutsConfig(getDefaultShortcutsConfig(isMacHost), "已恢复全部默认快捷键");
      });
      byId("host-shortcuts-conflict-cancel")?.addEventListener("click", () => {
        clearPendingShortcutConflict();
        setShortcutFeedback("");
        renderShortcutsSettings();
      });
      byId("host-shortcuts-conflict-confirm")?.addEventListener("click", () => {
        if (!pendingShortcutConflict) return;
        const { actionId, conflictActionId, binding } = pendingShortcutConflict;
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        const previousBinding = { ...next.bindings[actionId] };
        next.bindings[actionId] = { ...binding };
        next.bindings[conflictActionId] = previousBinding;
        shortcutsState.recordingAction = null;
        commitShortcutsConfig(next, `已更新并互换快捷键（${formatShortcutBinding(binding, isMacHost)}）`);
      });
      document.addEventListener("keydown", (event) => {
        if (!shortcutsState.recordingAction) return;
        if (event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          cancelShortcutRecording(true);
          return;
        }
        const candidate = bindingFromKeyboardEvent(event, isMacHost);
        if (!candidate) {
          return;
        }
        const validation = validateShortcutBinding(candidate, isMacHost);
        if (!validation.ok) {
          setShortcutFeedback(validation.reason, "error");
          return;
        }
        const actionId = shortcutsState.recordingAction;
        if (bindingsEqual(hostShortcutsConfig.bindings[actionId], candidate)) {
          shortcutsState.recordingAction = null;
          clearPendingShortcutConflict();
          setShortcutFeedback("");
          renderShortcutsSettings();
          return;
        }
        const conflict = findShortcutConflict(hostShortcutsConfig, actionId, candidate);
        if (conflict) {
          shortcutsState.recordingAction = null;
          pendingShortcutConflict = {
            actionId,
            conflictActionId: conflict.id,
            conflictLabel: conflict.label,
            binding: candidate
          };
          setShortcutFeedback("");
          renderShortcutsSettings();
          return;
        }
        const next = cloneShortcutsConfig(hostShortcutsConfig);
        next.bindings[actionId] = candidate;
        shortcutsState.recordingAction = null;
        commitShortcutsConfig(next, `已设置为 ${formatShortcutBinding(candidate, isMacHost)}`);
      }, true);
      renderShortcutsSettings();
    })();
    window.modelcatHandleCloseShortcut = () => {
      if (shortcutsState.recordingAction) {
        setShortcutFeedback("⌘W 为内置关闭窗格快捷键，无法绑定", "error");
        return;
      }
      if (pendingCloseShortcutId !== 0) {
        return;
      }
      const now = performance.now();
      if (now - lastHostCloseHandledAt < HOST_CLOSE_SHORTCUT_DEDUP_MS) {
        return;
      }
      if (closeTopOpenHostDialog()) {
        lastHostCloseHandledAt = now;
        return;
      }
      if (usesGuest(getCurrentPage()) && desktopState.guestReady && guest?.contentWindow && desktopState.guestOrigin) {
        clearPendingCloseShortcut();
        lastHostCloseHandledAt = now;
        const requestId = ++closeShortcutSeq;
        pendingCloseShortcutId = requestId;
        pendingCloseShortcutTimer = window.setTimeout(() => {
          if (pendingCloseShortcutId === requestId) {
            invokeHideMainWindow();
          }
        }, GUEST_CLOSE_SHORTCUT_TIMEOUT_MS);
        sendToGuest({ type: "shortcut-close-terminal", requestId });
        return;
      }
      invokeHideMainWindow();
    };
    syncHostTerminalDefaultProxyUi();
    byId("host-egress-terminal-default")?.addEventListener("change", (event) => {
      const input = event.currentTarget;
      shortcutsState.terminalDefaultProxy = Boolean(input.checked);
      writeHostTerminalDefaultProxy(shortcutsState.terminalDefaultProxy);
      sendTerminalEgressDefaultToGuest();
    });
    document.addEventListener("keydown", (event) => {
      if (!event.defaultPrevented && isMacHost && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && (event.code === "KeyW" || event.key.toLowerCase() === "w")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          window.modelcatHandleCloseShortcut?.();
        }
        return;
      }
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (shortcutsState.recordingAction) return;
      if (event.key === "Escape" && desktopState.sshMenuOpen) {
        event.preventDefault();
        closeSshHostMenu(true);
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      if (isHostEditableElement(document.activeElement)) return;
      if (!desktopState.guestReady || !desktopState.running || desktopState.stopping) return;
      if (desktopState.targetMode === "remote_vps" && !desktopState.activeSshHost) return;
      const paneDir = matchPaneDirectionShortcut(event, isMacHost);
      if (paneDir !== null) {
        if (getCurrentPage() !== "terminal") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut("focus_pane_dir", void 0, paneDir);
        return;
      }
      if (getCurrentPage() === "terminal" && (isMacHost && event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey || !isMacHost && event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey) && (event.code === "KeyF" || event.key.toLowerCase() === "f")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) {
          setHostTerminalFpsHudEnabled(!getHostTerminalFpsHudEnabled(), { notifyGuest: true });
        }
        return;
      }
      if (isMacHost && isHostNativeTerminalActive() && getCurrentPage() === "terminal" && event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && (event.code === "KeyF" || event.key.toLowerCase() === "f")) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut("find");
        return;
      }
      const tabNum = matchTabNumberShortcut(event, isMacHost);
      if (tabNum !== null) {
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut("switch_tab_n", tabNum);
        return;
      }
      const matchedAction = matchShortcutAction(event, hostShortcutsConfig, isMacHost);
      if (matchedAction) {
        if ((matchedAction === "clear_terminal" || matchedAction === "toggle_zoom" || matchedAction === "split_right" || matchedAction === "split_down" || matchedAction === "zoom_in" || matchedAction === "zoom_out" || matchedAction === "zoom_reset") && getCurrentPage() !== "terminal") {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) dispatchHostTerminalShortcut(matchedAction);
      }
    });
    window.addEventListener("mouseup", () => {
      if (desktopState.guestReady) sendToGuest({ type: "host-pointer-release" });
    });
    window.addEventListener("pointercancel", () => {
      if (desktopState.guestReady) sendToGuest({ type: "host-pointer-release" });
    });
    window.addEventListener("blur", () => {
      if (desktopState.sshMenuOpen) closeSshHostMenu(false);
      if (shortcutsState.recordingAction) cancelShortcutRecording(false);
      if (desktopState.guestReady) sendToGuest({ type: "host-pointer-release" });
    });
  }

  // desktop/updater.ts
  var hostUpdateReport = null;
  var hostUpdateChecking = false;
  var hostUpdateApplying = false;
  var hostUpdateConfirming = false;
  var hostUpdateAppliedVersion = null;
  var hostPassiveUpdateChecked = false;
  function formatVersionLabel(ver) {
    const clean = String(ver || "").trim();
    if (!clean) return "未知版本";
    return clean.startsWith("v") || clean.startsWith("V") ? clean : "v" + clean;
  }
  function setHostUpdateBadge(visible) {
    const navBtn = document.querySelector('.sidebar-entry[data-nav-id="settings"]');
    const updateTabBtn = document.querySelector('#settings-tabs [data-settings-tab="update"]');
    for (const el of [navBtn, updateTabBtn]) {
      if (!el) continue;
      if (visible) el.dataset.updateBadge = "true";
      else delete el.dataset.updateBadge;
    }
    if (navBtn) {
      const dot = navBtn.querySelector(".sidebar-update-dot");
      if (dot) dot.hidden = !visible;
      const label = visible ? "设置（有新版本可用）" : "设置";
      navBtn.title = label;
      navBtn.setAttribute("aria-label", label);
    }
  }
  function appendReleaseInlineCode(parent, text) {
    const source = String(text || "");
    const codeRe = /`([^`]+)`/g;
    let cursor = 0;
    let match;
    while ((match = codeRe.exec(source)) !== null) {
      if (match.index > cursor) {
        parent.append(document.createTextNode(source.slice(cursor, match.index)));
      }
      const code = document.createElement("code");
      code.textContent = match[1];
      parent.append(code);
      cursor = codeRe.lastIndex;
    }
    if (cursor < source.length) {
      parent.append(document.createTextNode(source.slice(cursor)));
    }
  }
  function appendReleaseInlineMarkdown(parent, text) {
    const source = String(text || "");
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let cursor = 0;
    let match;
    while ((match = tokenRe.exec(source)) !== null) {
      if (match.index > cursor) {
        parent.append(document.createTextNode(source.slice(cursor, match.index)));
      }
      const token = match[0];
      if (token.startsWith("**") && token.endsWith("**") && token.length > 4) {
        const strong = document.createElement("strong");
        appendReleaseInlineCode(strong, token.slice(2, -2));
        parent.append(strong);
      } else if (token.startsWith("`") && token.endsWith("`") && token.length > 2) {
        const code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        parent.append(code);
      } else {
        parent.append(document.createTextNode(token));
      }
      cursor = tokenRe.lastIndex;
    }
    if (cursor < source.length) {
      parent.append(document.createTextNode(source.slice(cursor)));
    }
  }
  function renderReleaseNotes(el, rawText) {
    if (!el) return;
    el.replaceChildren();
    const cleaned = String(rawText || "").replace(/\r\n?/g, "\n").trim();
    if (!cleaned) return;
    const fragment = document.createDocumentFragment();
    let currentList = null;
    const flushList = () => {
      if (currentList) {
        fragment.append(currentList);
        currentList = null;
      }
    };
    for (const rawLine of cleaned.split("\n")) {
      const line = rawLine.trim();
      if (!line) {
        flushList();
        continue;
      }
      if (/^#\s+ModelCat\s+updates\b/i.test(line)) {
        flushList();
        continue;
      }
      const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
      if (headingMatch) {
        flushList();
        const heading = document.createElement("h3");
        heading.className = "update-notes-heading";
        heading.textContent = headingMatch[1].trim();
        fragment.append(heading);
        continue;
      }
      const itemMatch = line.match(/^[-*•]\s+(.+)$/);
      if (itemMatch) {
        if (!currentList) {
          currentList = document.createElement("ul");
          currentList.className = "update-notes-list";
        }
        const li = document.createElement("li");
        appendReleaseInlineMarkdown(li, itemMatch[1].trim());
        currentList.append(li);
        continue;
      }
      flushList();
      const p = document.createElement("p");
      p.className = "update-notes-paragraph";
      appendReleaseInlineMarkdown(p, line);
      fragment.append(p);
    }
    flushList();
    el.append(fragment);
  }
  function resetHostUpdateConfirm() {
    hostUpdateConfirming = false;
    const applyBtn = byId("apply-update-btn");
    const cancelBtn = byId("apply-update-cancel");
    const confirmNote = byId("apply-update-confirm-note");
    if (applyBtn) {
      applyBtn.dataset.confirming = "false";
      applyBtn.textContent = "立即更新";
    }
    if (cancelBtn) cancelBtn.hidden = true;
    if (confirmNote) {
      confirmNote.textContent = "";
      confirmNote.hidden = true;
    }
  }
  function renderHostUpdateReport(report) {
    hostUpdateReport = report;
    const pill = byId("update-version-pill");
    const statusLine = byId("update-status");
    const availBox = byId("update-available");
    const latestBadge = byId("update-latest-badge");
    const notesBox = byId("update-notes");
    const reasonEl = byId("update-reason");
    const applyBtn = byId("apply-update-btn");
    const checkBtn = byId("check-update-btn");
    if (pill && report?.current_version) {
      pill.textContent = formatVersionLabel(report.current_version);
    }
    if (checkBtn) checkBtn.disabled = hostUpdateChecking || hostUpdateApplying;
    if (!report) return;
    if (report.error) {
      setHostUpdateBadge(false);
      if (statusLine) {
        statusLine.textContent = String(report.error);
        statusLine.dataset.tone = "error";
      }
      if (availBox) availBox.hidden = true;
      resetHostUpdateConfirm();
      return;
    }
    if (hostUpdateAppliedVersion && report.latest_version === hostUpdateAppliedVersion) {
      setHostUpdateBadge(false);
      if (statusLine) {
        statusLine.textContent = "已更新至 " + formatVersionLabel(hostUpdateAppliedVersion) + "，重启应用后生效。";
        statusLine.dataset.tone = "ok";
      }
      if (availBox) availBox.hidden = true;
      if (applyBtn) applyBtn.disabled = true;
      resetHostUpdateConfirm();
      return;
    }
    setHostUpdateBadge(Boolean(report.update_available));
    if (report.update_available && report.latest_version) {
      const latestLabel = formatVersionLabel(report.latest_version);
      if (statusLine) {
        statusLine.textContent = "发现官方签名新版本 " + latestLabel + "，校验通过后可自动替换安装。";
        statusLine.dataset.tone = "warn";
      }
      if (latestBadge) latestBadge.textContent = latestLabel;
      if (notesBox) renderReleaseNotes(notesBox, report.notes);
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
        applyBtn.disabled = hostUpdateApplying || hostUpdateChecking || !canApply;
        if (!hostUpdateConfirming) {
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
      resetHostUpdateConfirm();
    } else {
      if (statusLine) {
        statusLine.textContent = "当前已是最新版本（" + formatVersionLabel(report.current_version) + "）。";
        statusLine.dataset.tone = "ok";
      }
      if (availBox) availBox.hidden = true;
      resetHostUpdateConfirm();
    }
  }
  async function loadHostUpdateStatus(force = false) {
    if (!window.__TAURI__?.core?.invoke || hostUpdateChecking || hostUpdateApplying) return false;
    if (!force && hostUpdateReport && !hostUpdateReport.error) {
      renderHostUpdateReport(hostUpdateReport);
      return true;
    }
    hostUpdateChecking = true;
    resetHostUpdateConfirm();
    const checkBtn = byId("check-update-btn");
    const applyBtn = byId("apply-update-btn");
    const statusLine = byId("update-status");
    if (checkBtn) checkBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    if (statusLine && (force || !hostUpdateReport)) {
      statusLine.textContent = "正在检查更新…";
      delete statusLine.dataset.tone;
    }
    let succeeded = false;
    try {
      const report = await invoke("host_update_check", { force: Boolean(force) });
      succeeded = true;
      if (hostUpdateAppliedVersion && report?.latest_version && report.latest_version !== hostUpdateAppliedVersion) {
        hostUpdateAppliedVersion = null;
      }
      hostUpdateChecking = false;
      renderHostUpdateReport(report);
    } catch (error) {
      if (statusLine) {
        statusLine.textContent = "检查更新失败：" + String(error);
        statusLine.dataset.tone = "error";
      }
    } finally {
      hostUpdateChecking = false;
      if (checkBtn) checkBtn.disabled = hostUpdateApplying;
      if (!succeeded && applyBtn) {
        applyBtn.disabled = hostUpdateApplying || !hostUpdateReport?.can_apply || Boolean(hostUpdateAppliedVersion);
      }
    }
    return succeeded;
  }
  function isHostPassiveUpdateChecked() {
    return hostPassiveUpdateChecked;
  }
  function markHostPassiveUpdateChecked() {
    hostPassiveUpdateChecked = true;
  }
  function initUpdater() {
    byId("check-update-btn")?.addEventListener("click", () => {
      void loadHostUpdateStatus(true);
    });
    byId("apply-update-cancel")?.addEventListener("click", () => {
      resetHostUpdateConfirm();
    });
    byId("apply-update-btn")?.addEventListener("click", async () => {
      if (hostUpdateApplying || hostUpdateChecking || hostUpdateAppliedVersion || !hostUpdateReport?.update_available || !hostUpdateReport?.can_apply) {
        return;
      }
      const applyBtn = byId("apply-update-btn");
      const cancelBtn = byId("apply-update-cancel");
      const confirmNote = byId("apply-update-confirm-note");
      const checkBtn = byId("check-update-btn");
      const statusLine = byId("update-status");
      const latestLabel = formatVersionLabel(hostUpdateReport.latest_version);
      const isMacApp = hostUpdateReport.install_kind === "macos-app";
      if (!hostUpdateConfirming) {
        hostUpdateConfirming = true;
        if (cancelBtn) cancelBtn.hidden = false;
        if (applyBtn) {
          applyBtn.dataset.confirming = "true";
          applyBtn.textContent = isMacApp ? "确认更新并重启" : "确认更新";
        }
        if (confirmNote) {
          confirmNote.textContent = isMacApp ? "安装 " + latestLabel + " 后将自动重启 ModelCat" : "将下载校验并安装 " + latestLabel;
          confirmNote.hidden = false;
        }
        return;
      }
      hostUpdateApplying = true;
      hostUpdateConfirming = false;
      if (applyBtn) {
        applyBtn.disabled = true;
        applyBtn.dataset.confirming = "false";
        applyBtn.textContent = "正在下载并安装…";
      }
      if (cancelBtn) cancelBtn.hidden = true;
      if (confirmNote) {
        confirmNote.textContent = "";
        confirmNote.hidden = true;
      }
      if (checkBtn) checkBtn.disabled = true;
      if (statusLine) {
        statusLine.textContent = "正在下载更新包并校验数字签名，请稍候…";
        statusLine.dataset.tone = "warn";
      }
      try {
        const res = await invoke("host_update_apply", {
          expectedVersion: hostUpdateReport.latest_version || null,
          expectedSha256: hostUpdateReport.asset_sha256 || null
        });
        setHostUpdateBadge(false);
        if (statusLine) {
          statusLine.textContent = String(res?.message || "已更新至 " + latestLabel + "，重启应用后生效");
          statusLine.dataset.tone = "ok";
        }
        if (res?.restarting) {
          if (applyBtn) applyBtn.textContent = "正在重启…";
        } else {
          hostUpdateApplying = false;
          hostUpdateAppliedVersion = res?.version || hostUpdateReport.latest_version || null;
          if (checkBtn) checkBtn.disabled = false;
          if (applyBtn) {
            applyBtn.disabled = true;
            applyBtn.textContent = "已更新，待重启";
          }
          const updateAvailable = byId("update-available");
          if (updateAvailable) updateAvailable.hidden = true;
        }
      } catch (error) {
        hostUpdateApplying = false;
        const errText = String(error);
        if (errText.includes("最新版本已变更为")) {
          if (checkBtn) checkBtn.disabled = false;
          resetHostUpdateConfirm();
          const refreshed = await loadHostUpdateStatus(true);
          if (refreshed && statusLine && hostUpdateReport?.update_available && !hostUpdateReport.error) {
            statusLine.textContent = "已发现更新版本，请再次点击「立即更新」确认安装";
            statusLine.dataset.tone = "warn";
          }
          return;
        }
        if (statusLine) {
          statusLine.textContent = "更新失败：" + errText;
          statusLine.dataset.tone = "error";
        }
        if (checkBtn) checkBtn.disabled = false;
        resetHostUpdateConfirm();
        if (applyBtn) applyBtn.disabled = !hostUpdateReport?.can_apply;
      }
    });
  }

  // desktop/navigation.ts
  var page = "overview";
  var openPageSeq = 0;
  var SUBVIEW_RETURN_PAGES = /* @__PURE__ */ new Set(["settings", "network"]);
  var returnPath = [];
  function doesGuestOriginMatchLocal() {
    if (desktopState.targetMode !== "local_host" || !desktopState.guestOrigin) return false;
    const localUrl = desktopState.targetInfo?.active_url;
    if (!localUrl) return false;
    try {
      return new URL(localUrl).origin === desktopState.guestOrigin;
    } catch {
      return false;
    }
  }
  function getActiveSettingsTab() {
    return activeSettingsTab;
  }
  function getCurrentPage() {
    return page;
  }
  function setCurrentPage(next) {
    page = next;
  }
  function clearReturnPath() {
    returnPath.length = 0;
  }
  function popReturnPathIfMatches(dest) {
    if (returnPath.at(-1)?.page === dest) returnPath.pop();
  }
  function rememberOrigin(origin) {
    if (returnPath.length >= 32) returnPath.shift();
    returnPath.push(origin);
  }
  function hostOrigin(trigger) {
    return { page, scroll: stage?.scrollTop ?? 0, trigger };
  }
  function renderNavigation() {
    const origin = returnPath.at(-1);
    const canReturn = SUBVIEW_RETURN_PAGES.has(page);
    const fallbackToSettings = !origin && page === "network";
    const originPage = origin ? navigation.pageFor(origin.page) : fallbackToSettings ? navigation.pageFor("settings") : null;
    const label = originPage ? "返回" + originPage.label : "";
    const span = byId("context-back")?.querySelector("span");
    if (span && span.textContent !== label) span.textContent = label;
    const returnBar = byId("return-bar");
    if (returnBar) returnBar.hidden = !canReturn || !origin && !fallbackToSettings;
    navigation.select(page, false, origin?.page || "settings");
    renderSidebarCatPill();
    renderSshHostUi();
  }
  var SETTINGS_TABS = ["cat", "general", "shortcuts", "update"];
  var activeSettingsTab = "cat";
  function normalizeSettingsTab(raw) {
    const clean = String(raw || "").trim().toLowerCase();
    if (clean === "cat" || clean === "cat-relay" || clean === "cat-wallet" || clean === "cat-key" || clean === "wallet") {
      return "cat";
    }
    if (clean === "general" || clean === "appearance" || clean === "runtime" || clean === "advanced" || clean === "proxy") {
      return "general";
    }
    if (clean === "shortcuts" || clean === "shortcut" || clean === "keybindings" || clean === "keyboard") {
      return "shortcuts";
    }
    if (clean === "update" || clean === "updates" || clean === "check-updates" || clean === "software-update") {
      return "update";
    }
    return "cat";
  }
  function syncSettingsOfflineBar() {
    const online = isHostCatRelayOnline();
    const offlineBar = byId("host-cat-relay-offline");
    if (offlineBar) {
      const needsOnlineNotice = activeSettingsTab === "cat" || activeSettingsTab === "general";
      offlineBar.hidden = online || !needsOnlineNotice;
    }
    const egressOfflineBar = byId("host-egress-offline");
    if (egressOfflineBar) {
      egressOfflineBar.hidden = online;
    }
    const remoteOfflineBar = byId("host-remote-offline");
    if (remoteOfflineBar) {
      remoteOfflineBar.hidden = online;
    }
  }
  function openSettingsTab(tab, options = {}) {
    const opts = options && !(options instanceof HTMLElement) ? options : {};
    const rawClean = String(tab || "").trim().toLowerCase();
    const nextTab = normalizeSettingsTab(rawClean);
    if (nextTab !== activeSettingsTab) {
      disarmHostCatClearKey();
      cancelShortcutRecording(true);
    }
    activeSettingsTab = nextTab;
    const tabsRoot = byId("settings-tabs");
    if (tabsRoot) {
      for (const btn of tabsRoot.querySelectorAll("[data-settings-tab]")) {
        const active = btn.dataset.settingsTab === nextTab;
        btn.setAttribute("aria-selected", String(active));
        btn.tabIndex = active ? 0 : -1;
        if (active && opts.focusTab) {
          btn.focus({ preventScroll: true });
        }
      }
    }
    for (const panel of document.querySelectorAll("[data-settings-panel]")) {
      panel.hidden = panel.dataset.settingsPanel !== nextTab;
    }
    syncSettingsOfflineBar();
    renderSidebarCatPill();
    if (nextTab === "general") {
      void loadHostDownloadDir();
      void loadHostExternalEditor();
    }
    if (nextTab === "shortcuts") {
      renderShortcutsSettings();
    }
    if (nextTab === "update") {
      void loadHostUpdateStatus(rawClean === "check-updates");
    }
    if (!opts.preserveScroll && stage) {
      stage.scrollTop = 0;
    }
    return nextTab;
  }
  function focusSettingsSection(section) {
    if (page !== "settings" || !section) return;
    const clean = String(section).trim().toLowerCase();
    if (clean === "egress") {
      void openPage("egress", true);
      return;
    }
    if (clean === "remote" || clean === "cat-account" || clean === "bridge" || clean === "binding" || clean === "network") {
      void openPage("remote", true);
      return;
    }
    openSettingsTab(clean, { preserveScroll: true });
    requestAnimationFrame(() => {
      if (page !== "settings") return;
      const behavior = prefersReducedMotion() ? "auto" : "smooth";
      if (clean === "cat-relay" || clean === "cat-key") {
        if (!hasHostCatBuyerKey()) {
          setHostCatRelayEditing(false);
          syncHostCatRelayCollapse();
        }
        const panel = byId("host-cat-relay-panel");
        panel?.scrollIntoView({ behavior, block: "start" });
        const form = byId("host-cat-relay-form");
        const editBtn = byId("host-cat-relay-edit-btn");
        const keyInput = byId("host-cat-relay-key-input");
        const gwAdv = byId("host-cat-gateway-advanced");
        const gwInput = byId("host-cat-relay-gateway-input");
        const targetEl = form && form.hidden ? editBtn && !editBtn.disabled ? editBtn : null : keyInput && !keyInput.disabled ? keyInput : gwInput && !gwInput.disabled && (!gwAdv || !gwAdv.hidden) ? gwInput : null;
        targetEl?.focus({ preventScroll: true });
      } else if (clean === "cat-wallet" || clean === "wallet") {
        if (!hasHostCatBuyerKey() && !catAccountState.summary?.configured) {
          setHostCatRelayEditing(true);
          syncHostCatRelayCollapse();
          const panel = byId("host-cat-relay-panel");
          panel?.scrollIntoView({ behavior, block: "start" });
          const keyInput = byId("host-cat-relay-key-input");
          if (keyInput && !keyInput.disabled) {
            keyInput.focus({ preventScroll: true });
          }
        } else {
          const card = byId("host-cat-account-card");
          card?.scrollIntoView({ behavior, block: "start" });
          const refreshBtn = byId("host-cat-account-refresh");
          const portalLink = byId("host-cat-account-portal-link");
          const targetEl = refreshBtn && !refreshBtn.hidden && !refreshBtn.disabled ? refreshBtn : portalLink && !portalLink.hidden ? portalLink : null;
          targetEl?.focus({ preventScroll: true });
        }
      } else if (clean === "egress") {
        void openPage("egress", true);
        return;
      } else if (clean === "remote" || clean === "cat-account" || clean === "bridge" || clean === "binding" || clean === "network") {
        void openPage("remote", true);
        return;
      } else if (clean === "proxy") {
        const panel = byId("host-upstream-proxy-panel");
        panel?.scrollIntoView({ behavior, block: "start" });
      } else if (clean === "runtime") {
        setTargetModeEditorOpen(true);
        const panel = byId("host-runtime-panel");
        panel?.scrollIntoView({ behavior, block: "start" });
      } else if (clean === "update" || clean === "updates" || clean === "check-updates" || clean === "software-update") {
        void loadHostUpdateStatus(clean === "check-updates");
        if (stage) stage.scrollTop = 0;
      } else {
        if (stage) stage.scrollTop = 0;
      }
    });
  }
  function savePage() {
    if (params.get("page") !== page && (page !== "overview" || params.has("page"))) {
      params.set("page", page);
      history.replaceState(null, "", location.pathname + "?" + params);
    }
  }
  async function openPage(destination, moveFocus = false, restoreOrigin, options = null) {
    destination = navigation.resolvePageId ? navigation.resolvePageId(destination, "overview") : destination;
    if (destination === "settings" && options?.section) {
      const cleanSec = String(options.section).trim().toLowerCase();
      if (cleanSec === "egress") {
        destination = "egress";
        options = null;
      } else if (cleanSec === "remote" || cleanSec === "cat-account" || cleanSec === "bridge" || cleanSec === "binding" || cleanSec === "network") {
        destination = "remote";
        options = null;
      }
    }
    if (!isLegacyVm() && destination === "network") destination = "remote";
    if (isLegacyVm() && !desktopState.verified && destination !== "settings") destination = "overview";
    if (!isLegacyVm() && destination === "tools") destination = "local";
    if (!isLegacyVm() && destination === "account") destination = "overview";
    const next = navigation.pageFor(destination);
    if (!next) return;
    if (desktopState.stopping || !desktopState.running && destination === "network") return;
    const previous = page;
    if (previous === "settings" && destination !== "settings") {
      setTargetRemoteTokenVisible(false);
      setHostCatRelayKeyVisible(false);
      disarmHostCatClearKey();
      cancelShortcutRecording(true);
      const configDialog = byId("host-config-editor");
      if (configDialog?.open) configDialog.close();
    }
    if (previous === "remote" && destination !== "remote") {
      clearHostRemoteConnectPoll();
      closeHostBindingPanel();
      disarmHostNodeUnbind();
    }
    if (previous === "egress" && destination !== "egress") {
      clearHostEgressProxyWarmupTimer();
      stopHostEgressPoll();
    }
    if (destination !== "terminal") clearPendingTerminalAttach();
    if (destination !== "overview") skipWorkspaceArrival();
    if (destination === "settings" || destination === "egress" || destination === "remote") cancelDocking();
    if (desktopState.guestReady && usesGuest(previous) && !usesGuest(destination)) sendToGuest({ type: "workspace-hidden" });
    page = destination;
    syncHostNativeTerminalOverlayState(page !== "terminal");
    if (previous !== page || usesGuest(page)) {
      resetDesktopViewportScroll();
    }
    if (!SUBVIEW_RETURN_PAGES.has(page)) {
      returnPath.length = 0;
    }
    savePage();
    const myOpenSeq = ++openPageSeq;
    const wantsLocalForTerminal = page === "terminal" && desktopState.targetMode === "local_host";
    const wantsActiveSshOrigin = !wantsLocalForTerminal && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
    const originMatchesDesired = wantsLocalForTerminal ? doesGuestOriginMatchLocal() : wantsActiveSshOrigin ? desktopState.guestOrigin === desktopState.activeSshHost?.origin : !desktopState.activeSshHost;
    if (usesGuest(page) && desktopState.guestReady && originMatchesDesired) {
      if (!document.body.hasAttribute("data-guest-visible")) {
        render();
      } else {
        if (guest) guest.inert = false;
        renderNavigation();
      }
      const serializableRestore = restoreOrigin ? {
        page: restoreOrigin.page,
        scroll: restoreOrigin.scroll,
        ..."triggerId" in restoreOrigin ? { triggerId: restoreOrigin.triggerId } : {},
        ..."node" in restoreOrigin ? { node: restoreOrigin.node } : {}
      } : void 0;
      sendToGuest({ type: "page", page, focus: moveFocus, restore: serializableRestore });
      return;
    }
    if (usesGuest(page) && desktopState.guestOrigin && !originMatchesDesired) {
      clearGuestLoadTimer();
      detachAllNativeTerminals();
      desktopState.guestReady = false;
      desktopState.guestOrigin = "";
      guest?.removeAttribute("src");
    }
    render();
    if (usesGuest(page)) {
      if (desktopState.opening || desktopState.guestOrigin) return;
      if (wantsActiveSshOrigin && desktopState.activeSshHost) {
        loadGuest(buildSshGuestUrl(desktopState.activeSshHost), usesGuest(page) ? page : destination, false, true);
        return;
      }
      if (desktopState.activeSshHost && !wantsLocalForTerminal) {
        return;
      }
      desktopState.opening = true;
      try {
        let url = "";
        if (desktopState.targetMode === "local_host") {
          const started = desktopState.targetInfo?.active_url && desktopState.targetInfo?.healthy !== false ? desktopState.targetInfo : await invoke("host_start_local");
          desktopState.targetInfo = started;
          syncTargetUi(started);
          url = buildTargetGuestUrl(started);
        } else if (desktopState.targetMode === "remote_vps") {
          const view = desktopState.targetInfo?.active_url ? desktopState.targetInfo : await invoke("host_target_get");
          desktopState.targetInfo = view;
          syncTargetUi(view);
          url = buildTargetGuestUrl(view);
        } else {
          url = await invoke("vm_open");
        }
        const stillWantsLocalForTerminal = page === "terminal" && desktopState.targetMode === "local_host";
        const stillWantsActiveSshOrigin = !stillWantsLocalForTerminal && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
        if (myOpenSeq !== openPageSeq || !usesGuest(page) || stillWantsActiveSshOrigin !== wantsActiveSshOrigin || desktopState.activeSshHost && !stillWantsLocalForTerminal) {
          return;
        }
        if (url) {
          loadGuest(url, usesGuest(page) ? page : destination);
          return;
        }
        desktopState.running = false;
        desktopState.bootFailed = true;
        render();
      } catch (error) {
        if (myOpenSeq !== openPageSeq) return;
        desktopState.bootFailed = true;
        if (status) status.textContent = String(error);
        render();
      } finally {
        desktopState.opening = false;
      }
    }
    if (page === "tools" && isLegacyVm()) {
      window.modelcatUpdateTools?.(desktopState.running);
      void loadVmLimits();
    }
    if (page === "egress") {
      syncHostCatRelayPanel(true);
      syncHostEgressPoll();
      if (isHostCatRelayOnline() && !egressState.proxyInFlight) {
        if (egressState.proxyStatus?.starting) {
          egressState.proxyWarmupAttempts = 0;
          clearHostEgressProxyWarmupTimer();
          void probeHostTerminalProxyStatus();
        } else if (!isHostEgressProxyFresh() && !isHostCatRelayLoading()) {
          void probeHostTerminalProxyStatus();
        }
      }
      if (isHostCatRelayLoaded() && !isHostCatRelayLoading()) {
        maybeAutoProbeHostEgress();
      }
    }
    if (page === "remote") {
      syncHostCatRelayPanel(true);
    }
    if (page === "settings") {
      const requestedSection = options?.section || activeSettingsTab || "cat";
      openSettingsTab(requestedSection, { preserveScroll: Boolean(options?.section) });
      syncHostCatRelayPanel(true);
      syncHostWorkspaceConfigPanel(true);
      if (String(requestedSection).trim().toLowerCase() !== "check-updates") {
        void loadHostUpdateStatus(false);
      }
    }
    if (isLegacyVm() && (page === "account" || previous === "account")) window.modelcatUpdateAccount?.();
    if (page === "settings" && options?.section) {
      focusSettingsSection(options.section);
    } else if (moveFocus) {
      if (usesGuest(page) && desktopState.guestReady) {
        if (restoreOrigin?.trigger) {
          restoreOrigin.trigger.focus({ preventScroll: true });
        } else {
          focusGuestFrame();
        }
      } else if (!usesGuest(page)) {
        const target = restoreOrigin?.trigger || byId(desktopState.verified || page === "settings" || page === "egress" || page === "remote" ? "page-title" : "key");
        target?.focus({ preventScroll: true });
        if (stage) stage.scrollTop = restoreOrigin?.scroll || 0;
      }
    }
  }
  function handleRetiredHostHash() {
    const rawHash = (location.hash || "").replace(/^#/, "").trim().toLowerCase();
    if (!rawHash || rawHash.startsWith("token=")) return;
    if (["seller", "billing", "earnings"].includes(rawHash)) {
      history.replaceState(null, "", location.pathname + location.search);
      void openPage("overview", false);
      return;
    }
    if (["settings#network", "network", "bridge", "binding", "cat-account"].includes(rawHash)) {
      history.replaceState(null, "", location.pathname + location.search);
      void openPage("remote", false);
      return;
    }
    if (rawHash === "proxy") {
      history.replaceState(null, "", location.pathname + location.search);
      void openPage("settings", false, void 0, { section: "proxy" });
      return;
    }
    const resolved = navigation.pageFor(rawHash);
    if (resolved) {
      history.replaceState(null, "", location.pathname + location.search);
      void openPage(resolved.id, false);
    }
  }
  function initNavigation() {
    window.openSettingsTab = openSettingsTab;
    const contextBackBtn = byId("context-back");
    if (contextBackBtn) {
      contextBackBtn.onclick = () => {
        const origin = returnPath.pop();
        if (origin) void openPage(origin.page, true, origin);
        else if (page === "network") void openPage("settings", true);
      };
    }
    (() => {
      const tabsRoot = byId("settings-tabs");
      if (!tabsRoot) return;
      tabsRoot.addEventListener("click", (event) => {
        const btn = event.target instanceof Element ? event.target.closest("[data-settings-tab]") : null;
        if (!btn?.dataset.settingsTab) return;
        openSettingsTab(btn.dataset.settingsTab);
      });
      tabsRoot.addEventListener("keydown", (event) => {
        const btn = event.target instanceof Element ? event.target.closest("[data-settings-tab]") : null;
        if (!btn?.dataset.settingsTab) return;
        const idx = SETTINGS_TABS.indexOf(btn.dataset.settingsTab);
        if (idx === -1) return;
        let nextIdx = -1;
        if (event.key === "ArrowRight") nextIdx = (idx + 1) % SETTINGS_TABS.length;
        else if (event.key === "ArrowLeft") nextIdx = (idx - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length;
        else if (event.key === "Home") nextIdx = 0;
        else if (event.key === "End") nextIdx = SETTINGS_TABS.length - 1;
        if (nextIdx === -1) return;
        event.preventDefault();
        openSettingsTab(SETTINGS_TABS[nextIdx], { focusTab: true });
      });
    })();
    window.modelcatOpenPage = (destination, sectionOrTrigger, maybeTrigger) => {
      const resolved = navigation.resolvePageId ? navigation.resolvePageId(destination, "overview") : destination;
      if (typeof sectionOrTrigger === "string" && sectionOrTrigger.trim()) {
        const section = sectionOrTrigger.trim();
        const cleanSec = section.toLowerCase();
        const effectiveDest = resolved === "settings" && cleanSec === "egress" ? "egress" : resolved === "settings" && (cleanSec === "remote" || cleanSec === "cat-account" || cleanSec === "bridge" || cleanSec === "binding" || cleanSec === "network") ? "remote" : resolved;
        if (SUBVIEW_RETURN_PAGES.has(effectiveDest) && effectiveDest !== page) {
          rememberOrigin(hostOrigin(maybeTrigger));
        }
        return openPage(destination, true, void 0, { section });
      }
      if (SUBVIEW_RETURN_PAGES.has(resolved) && resolved !== page) {
        rememberOrigin(hostOrigin(sectionOrTrigger instanceof HTMLElement ? sectionOrTrigger : null));
      }
      return openPage(destination, true);
    };
    navigation.onNavigate((destination) => {
      returnPath.length = 0;
      void openPage(destination, true);
    });
    window.addEventListener("hashchange", handleRetiredHostHash);
    window.addEventListener("online", updateConnectivity);
    window.addEventListener("offline", updateConnectivity);
  }

  // desktop/native-terminal.ts
  var NATIVE_RENDERER_STORAGE_KEY = "modelcat_terminal_renderer_v1";
  var TERMINAL_FPS_HUD_STORAGE_KEY = "modelcat_terminal_fps_hud_v1";
  var nativeTerminalSupported = false;
  var hostRendererPref = "native";
  var hostShowFpsHud = false;
  var lastGuestSync = null;
  var lastSentSyncKey = "";
  var syncSeq = 0;
  var syncInFlight = false;
  var pendingSyncPayload = null;
  var pendingDetachAll = false;
  var hostOverlayObserver = null;
  var hostGuestResizeObserver = null;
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
  function readStoredFpsHudPref() {
    try {
      return localStorage.getItem(TERMINAL_FPS_HUD_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  }
  function writeStoredFpsHudPref(enabled) {
    try {
      localStorage.setItem(TERMINAL_FPS_HUD_STORAGE_KEY, enabled ? "true" : "false");
    } catch {
    }
  }
  function isHostNativeTerminalActive() {
    return nativeTerminalSupported && hostRendererPref === "native";
  }
  function getHostTerminalFpsHudEnabled() {
    return hostShowFpsHud;
  }
  function syncHostTerminalFpsHudUi() {
    const toggle2 = byId("terminal-fps-hud");
    if (toggle2) {
      toggle2.checked = hostShowFpsHud;
      toggle2.disabled = false;
    }
  }
  function syncHostTerminalRendererUi() {
    const row = byId("native-terminal-renderer-row");
    const fieldset = byId("native-terminal-renderer");
    if (row) {
      row.hidden = !nativeTerminalSupported;
    }
    if (fieldset) {
      fieldset.disabled = !nativeTerminalSupported;
      const radio = fieldset.querySelector(
        `input[name="native-terminal-renderer"][value="${hostRendererPref}"]`
      );
      if (radio) radio.checked = true;
    }
  }
  function sendNativeTerminalCapabilityToGuest() {
    if (!desktopState.guestReady) return;
    sendToGuest({
      type: "native-terminal-capability",
      supported: nativeTerminalSupported,
      renderer: nativeTerminalSupported ? hostRendererPref : "web",
      showFpsHud: hostShowFpsHud
    });
  }
  var MAX_OVERLAY_CUTOUTS = 16;
  function collectHostOverlayCutouts() {
    if (!desktopState.sshMenuOpen) return [];
    const menu = byId("sidebar-host-menu");
    if (!menu || menu.hidden) return [];
    const rect = menu.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width < 4 || rect.height < 4) {
      return [];
    }
    const padLeft = 10;
    const padRight = 14;
    const padTop = 6;
    const padBottom = 18;
    const x = roundCoord(Math.max(0, rect.left - padLeft));
    const y = roundCoord(Math.max(0, rect.top - padTop));
    const width = roundCoord(Math.max(0, rect.right + padRight - x));
    const height = roundCoord(Math.max(0, rect.bottom + padBottom - y));
    if (width < 4 || height < 4) return [];
    return [{ x, y, width, height, radius: 12 }];
  }
  function translateAndMergeOverlayCutouts(guestCutouts) {
    const merged = [];
    for (const hostCutout of collectHostOverlayCutouts()) {
      if (merged.length >= MAX_OVERLAY_CUTOUTS) break;
      merged.push(hostCutout);
    }
    if (guestCutouts && guestCutouts.length > 0 && merged.length < MAX_OVERLAY_CUTOUTS) {
      const guestRect = guest?.getBoundingClientRect();
      const offsetX = guestRect && Number.isFinite(guestRect.left) ? guestRect.left : 0;
      const offsetY = guestRect && Number.isFinite(guestRect.top) ? guestRect.top : 0;
      for (const item of guestCutouts) {
        if (merged.length >= MAX_OVERLAY_CUTOUTS) break;
        const rawX = Number(item.x);
        const rawY = Number(item.y);
        const rawW = Number(item.width);
        const rawH = Number(item.height);
        if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawW) || !Number.isFinite(rawH)) {
          continue;
        }
        const width = roundCoord(Math.max(0, rawW));
        const height = roundCoord(Math.max(0, rawH));
        if (width < 4 || height < 4) continue;
        const rawRadius = Number(item.radius);
        const radius = Number.isFinite(rawRadius) ? roundCoord(Math.max(0, Math.min(24, rawRadius))) : 0;
        merged.push({
          x: roundCoord(Math.max(0, rawX + offsetX)),
          y: roundCoord(Math.max(0, rawY + offsetY)),
          width,
          height,
          ...radius > 0 ? { radius } : {}
        });
      }
    }
    return merged;
  }
  function computeHostOverlayBlocked(guestBlocked = false) {
    const activeSshDisconnectedAndHostingGuest = Boolean(
      desktopState.activeSshHost?.disconnected && desktopState.guestOrigin === desktopState.activeSshHost.origin
    );
    const unmeasuredSshMenu = desktopState.sshMenuOpen && collectHostOverlayCutouts().length === 0;
    return Boolean(
      guestBlocked || !desktopState.guestReady || getCurrentPage() !== "terminal" || !usesGuest(getCurrentPage()) || !isHostVisible() || unmeasuredSshMenu || Boolean(document.querySelector("dialog[open]")) || getDockingState() !== "idle" || Boolean(desktopState.workspaceArrival) || desktopState.sshBusy || desktopState.stopping || activeSshDisconnectedAndHostingGuest
    );
  }
  function resolveActiveControlTarget() {
    if (desktopState.activeSshHost && !desktopState.activeSshHost.disconnected) {
      return {
        controlBaseUrl: desktopState.activeSshHost.origin || "",
        controlToken: desktopState.activeSshHost.token || ""
      };
    }
    return {
      controlBaseUrl: desktopState.targetInfo?.active_url || desktopState.guestOrigin || "",
      controlToken: desktopState.targetInfo?.token || ""
    };
  }
  function translateSlotsToDesktopViewport(slots) {
    const guestRect = guest?.getBoundingClientRect();
    const offsetX = guestRect && Number.isFinite(guestRect.left) ? guestRect.left : 0;
    const offsetY = guestRect && Number.isFinite(guestRect.top) ? guestRect.top : 0;
    const translated = [];
    for (const slot of slots) {
      const width = roundCoord(Math.max(0, Number(slot.width) || 0));
      const height = roundCoord(Math.max(0, Number(slot.height) || 0));
      if (width < 4 || height < 4) continue;
      translated.push({
        slotId: String(slot.slotId || ""),
        ...typeof slot.hostId === "string" && slot.hostId.trim() ? { hostId: slot.hostId.trim() } : {},
        sessionId: String(slot.sessionId || ""),
        x: roundCoord(Math.max(0, (Number(slot.x) || 0) + offsetX)),
        y: roundCoord(Math.max(0, (Number(slot.y) || 0) + offsetY)),
        width,
        height,
        focused: Boolean(slot.focused),
        visible: slot.visible !== false
      });
    }
    return translated;
  }
  function parseGuestSyncData(raw) {
    if (!raw || typeof raw !== "object") return null;
    const rec = raw;
    const rawSlots = Array.isArray(rec.slots) ? rec.slots : [];
    const slots = [];
    for (const item of rawSlots) {
      if (!item || typeof item !== "object") continue;
      const s = item;
      const slotId = typeof s.slotId === "string" ? s.slotId : "";
      const sessionId = typeof s.sessionId === "string" ? s.sessionId : "";
      const hostId = typeof s.hostId === "string" && s.hostId.trim() ? s.hostId.trim() : void 0;
      if (!slotId || !sessionId) continue;
      slots.push({
        slotId,
        ...hostId ? { hostId } : {},
        sessionId,
        x: Number(s.x) || 0,
        y: Number(s.y) || 0,
        width: Number(s.width) || 0,
        height: Number(s.height) || 0,
        focused: Boolean(s.focused),
        visible: s.visible !== false
      });
    }
    const theme = rec.theme === "light" || rec.theme === "dark" ? rec.theme : resolveAppearanceTheme(desktopState.savedAppearance);
    const fontSize = typeof rec.fontSize === "number" && Number.isFinite(rec.fontSize) ? rec.fontSize : shortcutsState.terminalFontSize;
    let activeSessionIds;
    if (Array.isArray(rec.activeSessionIds)) {
      const seen = /* @__PURE__ */ new Set();
      activeSessionIds = [];
      for (const item of rec.activeSessionIds) {
        if (typeof item === "string" && item && !seen.has(item)) {
          seen.add(item);
          activeSessionIds.push(item);
        }
      }
    }
    let activeSessions;
    if (Array.isArray(rec.activeSessions)) {
      activeSessions = [];
      for (const item of rec.activeSessions) {
        if (!item || typeof item !== "object") continue;
        const ref = item;
        const sid = typeof ref.sessionId === "string" ? ref.sessionId.trim() : "";
        if (!sid) continue;
        const hid = typeof ref.hostId === "string" && ref.hostId.trim() ? ref.hostId.trim() : void 0;
        activeSessions.push({ ...hid ? { hostId: hid } : {}, sessionId: sid });
      }
    }
    let shortcuts;
    if (Array.isArray(rec.shortcuts)) {
      shortcuts = [];
      for (const item of rec.shortcuts) {
        if (!item || typeof item !== "object") continue;
        const b = item;
        const action = typeof b.action === "string" ? b.action.trim() : "";
        const key = typeof b.key === "string" ? b.key.trim() : "";
        if (!action || !key) continue;
        shortcuts.push({
          action,
          key,
          cmd: Boolean(b.cmd),
          ctrl: Boolean(b.ctrl),
          alt: Boolean(b.alt),
          shift: Boolean(b.shift)
        });
      }
    }
    let overlayCutouts;
    if (Array.isArray(rec.overlayCutouts)) {
      overlayCutouts = [];
      for (const item of rec.overlayCutouts) {
        if (overlayCutouts.length >= MAX_OVERLAY_CUTOUTS) break;
        if (!item || typeof item !== "object") continue;
        const c = item;
        const x = Number(c.x);
        const y = Number(c.y);
        const width = Number(c.width);
        const height = Number(c.height);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
          continue;
        }
        if (x < 0 || y < 0 || width < 4 || height < 4) continue;
        const rawRadius = Number(c.radius);
        const radius = Number.isFinite(rawRadius) ? Math.max(0, Math.min(24, rawRadius)) : 0;
        overlayCutouts.push({
          x: roundCoord(x),
          y: roundCoord(y),
          width: roundCoord(width),
          height: roundCoord(height),
          ...radius > 0 ? { radius: roundCoord(radius) } : {}
        });
      }
    }
    return {
      enabled: rec.enabled !== false,
      overlayBlocked: Boolean(rec.overlayBlocked),
      overlayDimmed: Boolean(rec.overlayDimmed),
      suspendFocus: Boolean(rec.suspendFocus),
      ...overlayCutouts !== void 0 ? { overlayCutouts } : {},
      theme,
      fontSize,
      liveResizing: Boolean(rec.liveResizing),
      slots,
      ...activeSessionIds !== void 0 ? { activeSessionIds } : {},
      ...activeSessions !== void 0 ? { activeSessions } : {},
      ...shortcuts !== void 0 ? { shortcuts } : {}
    };
  }
  function flushSyncQueue() {
    if (syncInFlight) return;
    const nextDetach = pendingDetachAll && !pendingSyncPayload;
    const nextPayload = pendingSyncPayload;
    if (!nextDetach && !nextPayload) return;
    syncInFlight = true;
    if (nextPayload) {
      pendingSyncPayload = null;
      pendingDetachAll = false;
      void invoke("host_native_terminal_sync_layout", { payload: nextPayload }).catch(() => {
      }).finally(() => {
        syncInFlight = false;
        flushSyncQueue();
      });
      return;
    }
    pendingDetachAll = false;
    void invoke("host_native_terminal_detach_all").catch(() => {
    }).finally(() => {
      syncInFlight = false;
      flushSyncQueue();
    });
  }
  function dispatchSyncPayload(payload, force = false) {
    if (!nativeTerminalSupported) return;
    const key = JSON.stringify(payload);
    if (!force && key === lastSentSyncKey) return;
    lastSentSyncKey = key;
    syncSeq += 1;
    pendingDetachAll = false;
    pendingSyncPayload = {
      ...payload,
      seq: syncSeq
    };
    flushSyncQueue();
  }
  function handleGuestNativeTerminalSync(rawPayload) {
    const parsed = parseGuestSyncData(rawPayload);
    if (!parsed) return;
    lastGuestSync = parsed;
    if (!nativeTerminalSupported) return;
    const { controlBaseUrl, controlToken } = resolveActiveControlTarget();
    const overlayBlocked = computeHostOverlayBlocked(parsed.overlayBlocked);
    const overlayDimmed = !overlayBlocked && Boolean(parsed.overlayDimmed);
    const overlayCutouts = overlayBlocked ? [] : translateAndMergeOverlayCutouts(parsed.overlayCutouts);
    const payload = {
      enabled: parsed.enabled && hostRendererPref === "native",
      overlayBlocked,
      overlayDimmed,
      suspendFocus: Boolean(parsed.suspendFocus),
      overlayCutouts,
      controlBaseUrl,
      controlToken,
      theme: parsed.theme,
      fontSize: parsed.fontSize,
      showFpsHud: hostShowFpsHud,
      liveResizing: Boolean(parsed.liveResizing),
      slots: translateSlotsToDesktopViewport(parsed.slots),
      ...parsed.activeSessionIds !== void 0 ? { activeSessionIds: parsed.activeSessionIds } : {},
      ...parsed.activeSessions !== void 0 ? { activeSessions: parsed.activeSessions } : {},
      ...parsed.shortcuts !== void 0 ? { shortcuts: parsed.shortcuts } : {}
    };
    dispatchSyncPayload(payload);
  }
  function syncHostNativeTerminalOverlayState(forceBlock = false) {
    if (!nativeTerminalSupported) return;
    const overlayBlocked = forceBlock || computeHostOverlayBlocked(Boolean(lastGuestSync?.overlayBlocked));
    if (!lastGuestSync) {
      if (!overlayBlocked) return;
      const { controlBaseUrl: controlBaseUrl2, controlToken: controlToken2 } = resolveActiveControlTarget();
      dispatchSyncPayload({
        enabled: hostRendererPref === "native",
        overlayBlocked: true,
        overlayDimmed: false,
        overlayCutouts: [],
        controlBaseUrl: controlBaseUrl2,
        controlToken: controlToken2,
        theme: resolveAppearanceTheme(desktopState.savedAppearance),
        fontSize: shortcutsState.terminalFontSize,
        showFpsHud: hostShowFpsHud,
        liveResizing: false,
        slots: []
      });
      return;
    }
    const { controlBaseUrl, controlToken } = resolveActiveControlTarget();
    const overlayCutouts = overlayBlocked ? [] : translateAndMergeOverlayCutouts(lastGuestSync.overlayCutouts);
    const overlayDimmed = !overlayBlocked && Boolean(lastGuestSync.overlayDimmed);
    dispatchSyncPayload({
      enabled: lastGuestSync.enabled && hostRendererPref === "native",
      overlayBlocked,
      overlayDimmed,
      suspendFocus: Boolean(lastGuestSync.suspendFocus),
      overlayCutouts,
      controlBaseUrl,
      controlToken,
      theme: lastGuestSync.theme,
      fontSize: lastGuestSync.fontSize,
      showFpsHud: hostShowFpsHud,
      liveResizing: Boolean(lastGuestSync.liveResizing),
      slots: translateSlotsToDesktopViewport(lastGuestSync.slots),
      ...lastGuestSync.activeSessionIds !== void 0 ? { activeSessionIds: lastGuestSync.activeSessionIds } : {},
      ...lastGuestSync.activeSessions !== void 0 ? { activeSessions: lastGuestSync.activeSessions } : {},
      ...lastGuestSync.shortcuts !== void 0 ? { shortcuts: lastGuestSync.shortcuts } : {}
    }, !overlayBlocked && !overlayDimmed && overlayCutouts.length === 0 && !lastGuestSync.suspendFocus);
  }
  function handleGuestNativeTerminalFocus(slotId, opts = {}) {
    if (!nativeTerminalSupported || !slotId) return;
    if (computeHostOverlayBlocked(false)) return;
    if (lastGuestSync?.suspendFocus || lastGuestSync?.overlayDimmed) return;
    if (translateAndMergeOverlayCutouts(lastGuestSync?.overlayCutouts).length > 0) return;
    void invoke("host_native_terminal_focus", {
      slotId,
      ...opts.hostId ? { hostId: opts.hostId } : {},
      ...opts.sessionId ? { sessionId: opts.sessionId } : {}
    }).catch(() => {
    });
  }
  function handleGuestNativeTerminalAction(payload) {
    if (!nativeTerminalSupported || !payload || typeof payload !== "object") return;
    void invoke("host_native_terminal_action", { payload }).catch(() => {
    });
  }
  function detachAllNativeTerminals() {
    lastGuestSync = null;
    lastSentSyncKey = "";
    pendingSyncPayload = null;
    if (!nativeTerminalSupported) return;
    pendingDetachAll = true;
    flushSyncQueue();
  }
  function setHostTerminalRendererPref(rawPref, opts = {}) {
    const next = normalizeRendererPref(rawPref);
    if (!next) return;
    const changed = next !== hostRendererPref;
    hostRendererPref = next;
    writeStoredRendererPref(next);
    syncHostTerminalRendererUi();
    if (next === "web") {
      detachAllNativeTerminals();
    }
    if (opts.notifyGuest !== false && desktopState.guestReady && (changed || next === "web")) {
      sendToGuest({
        type: "native-terminal-renderer",
        renderer: next
      });
    }
  }
  function setHostTerminalFpsHudEnabled(rawEnabled, opts = {}) {
    const next = Boolean(rawEnabled);
    hostShowFpsHud = next;
    writeStoredFpsHudPref(next);
    syncHostTerminalFpsHudUi();
    if (opts.notifyGuest !== false && desktopState.guestReady) {
      sendToGuest({
        type: "terminal-fps-hud",
        enabled: next
      });
    }
    if (nativeTerminalSupported && hostRendererPref === "native" && lastGuestSync) {
      syncHostNativeTerminalOverlayState();
    }
  }
  function forwardNativeTerminalEventToGuest(payload) {
    if (!desktopState.guestReady || !payload || typeof payload !== "object") return;
    sendToGuest({
      type: "native-terminal-event",
      event: payload
    });
  }
  async function probeNativeTerminalSupport() {
    if (!window.__TAURI__?.core?.invoke) {
      nativeTerminalSupported = false;
      syncHostTerminalRendererUi();
      return false;
    }
    try {
      nativeTerminalSupported = Boolean(await invoke("host_native_terminal_supported"));
    } catch {
      nativeTerminalSupported = false;
    }
    syncHostTerminalRendererUi();
    if (desktopState.guestReady) {
      sendNativeTerminalCapabilityToGuest();
    }
    return nativeTerminalSupported;
  }
  function initNativeTerminalHost() {
    hostRendererPref = readStoredRendererPref();
    hostShowFpsHud = readStoredFpsHudPref();
    syncHostTerminalRendererUi();
    syncHostTerminalFpsHudUi();
    const fieldset = byId("native-terminal-renderer");
    if (fieldset) {
      fieldset.addEventListener("change", (event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement && target.checked) {
          setHostTerminalRendererPref(target.value, { notifyGuest: true });
        }
      });
    }
    const fpsToggle = byId("terminal-fps-hud");
    if (fpsToggle) {
      fpsToggle.addEventListener("change", () => {
        setHostTerminalFpsHudEnabled(fpsToggle.checked, { notifyGuest: true });
      });
    }
    if (typeof MutationObserver === "function" && document.body && !hostOverlayObserver) {
      hostOverlayObserver = new MutationObserver((records) => {
        for (const record of records) {
          if (record.target instanceof HTMLDialogElement || record.target instanceof HTMLElement && (record.target.id === "ssh-reconnect-bar" || record.target.id === "return-bar")) {
            syncHostNativeTerminalOverlayState();
            break;
          }
        }
      });
      hostOverlayObserver.observe(document.body, {
        subtree: true,
        attributes: true,
        attributeFilter: ["open", "hidden"]
      });
    }
    if (typeof ResizeObserver === "function" && guest && !hostGuestResizeObserver) {
      hostGuestResizeObserver = new ResizeObserver(() => {
        if (nativeTerminalSupported && lastGuestSync) {
          syncHostNativeTerminalOverlayState();
        }
      });
      hostGuestResizeObserver.observe(guest);
      const hostMenu = byId("sidebar-host-menu");
      if (hostMenu) hostGuestResizeObserver.observe(hostMenu);
    }
    window.addEventListener("resize", () => {
      if (nativeTerminalSupported && lastGuestSync) {
        syncHostNativeTerminalOverlayState();
      }
    });
  }

  // desktop/docking.ts
  var DOCKING_MIN_MS = 1480;
  var DOCKING_STEP1_MS = 500;
  var DOCKING_STEP2_HOLD_MS = 450;
  var DOCKING_SETTLE_MS = 400;
  var dockingState = "idle";
  var dockingCompleting = false;
  var dockingStartedAt = 0;
  var dockingStep = 0;
  var dockingStep1Timer = 0;
  var dockingStep2Timer = 0;
  var dockingCompleteTimer = 0;
  var dockingSettleTimer = 0;
  function getDockingState() {
    return dockingState;
  }
  function getDockingStep() {
    return dockingStep;
  }
  function clearDockingTimers() {
    clearTimeout(dockingStep1Timer);
    clearTimeout(dockingStep2Timer);
    clearTimeout(dockingCompleteTimer);
    clearTimeout(dockingSettleTimer);
    dockingStep1Timer = 0;
    dockingStep2Timer = 0;
    dockingCompleteTimer = 0;
    dockingSettleTimer = 0;
  }
  function prefersReducedMotion() {
    return matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  function setDockingStep(step, label) {
    if (!dockingOverlay) return;
    dockingStep = step;
    window.modelcatVisuals?.setDockingStep?.(dockingOverlay, step, label);
  }
  function advanceDockingToRoute() {
    if (dockingState !== "active" || dockingStep >= 1) return;
    const elapsed = performance.now() - dockingStartedAt;
    if (elapsed >= DOCKING_STEP1_MS) {
      clearTimeout(dockingStep1Timer);
      dockingStep1Timer = 0;
      setDockingStep(1, "加载配置");
    }
  }
  function beginDocking(scope = "stage", firstLabel) {
    if (!dockingOverlay) return;
    clearDockingTimers();
    const initial = firstLabel || (desktopState.targetMode === "remote_vps" ? "连接远程节点" : "启动本地服务");
    window.modelcatVisuals?.renderDockingStage?.(dockingOverlay, {
      logoSrc: "modelcat.svg",
      initialStep: initial
    });
    dockingState = "active";
    dockingCompleting = false;
    dockingStartedAt = performance.now();
    dockingOverlay.hidden = false;
    dockingOverlay.dataset.dockingScope = scope;
    dockingOverlay.dataset.docking = "active";
    syncHostNativeTerminalOverlayState(true);
    setDockingStep(0, initial);
    dockingStep1Timer = setTimeout(() => {
      if (dockingState === "active" && dockingStep < 1) {
        setDockingStep(1, "加载配置");
      }
    }, DOCKING_STEP1_MS);
  }
  function cancelDocking(immediate = false) {
    clearDockingTimers();
    dockingState = "idle";
    dockingCompleting = false;
    if (!dockingOverlay) return;
    dockingOverlay.dataset.docking = "idle";
    dockingOverlay.hidden = true;
    if (immediate) dockingOverlay.dataset.dockingScope = "stage";
    syncHostNativeTerminalOverlayState();
  }
  function settleDocking() {
    if (!dockingOverlay || dockingState !== "active") return;
    clearDockingTimers();
    dockingCompleting = false;
    if (prefersReducedMotion()) {
      cancelDocking(true);
      return;
    }
    dockingState = "settling";
    dockingOverlay.dataset.docking = "settling";
    syncHostNativeTerminalOverlayState(true);
    dockingSettleTimer = setTimeout(() => {
      dockingState = "idle";
      if (dockingOverlay) {
        dockingOverlay.dataset.docking = "idle";
        dockingOverlay.hidden = true;
      }
      syncHostNativeTerminalOverlayState();
    }, DOCKING_SETTLE_MS);
  }
  function completeDocking() {
    if (dockingState !== "active" || dockingCompleting) return;
    clearDockingTimers();
    if (prefersReducedMotion()) {
      cancelDocking(true);
      return;
    }
    dockingCompleting = true;
    const elapsed = performance.now() - dockingStartedAt;
    const remaining = Math.max(0, DOCKING_MIN_MS - elapsed);
    const step1Delay = dockingStep < 1 ? Math.max(0, DOCKING_STEP1_MS - elapsed) : -1;
    const minFinish = Math.max(remaining, DOCKING_STEP2_HOLD_MS + (step1Delay > 0 ? step1Delay : 0));
    const step2Delay = Math.max(0, minFinish - DOCKING_STEP2_HOLD_MS);
    if (step1Delay === 0) {
      setDockingStep(1, "加载配置");
    } else if (step1Delay > 0) {
      dockingStep1Timer = setTimeout(() => {
        if (dockingState === "active" && dockingStep < 1) {
          setDockingStep(1, "加载配置");
        }
      }, step1Delay);
    }
    if (step2Delay === 0) {
      setDockingStep(2, "已就绪");
    } else {
      dockingStep2Timer = setTimeout(() => {
        if (dockingState === "active") setDockingStep(2, "已就绪");
      }, step2Delay);
    }
    dockingCompleteTimer = setTimeout(settleDocking, minFinish);
  }
  function initDocking() {
    if (dockingOverlay) {
      const initialAction = params.get("action");
      const initialPageParam = params.get("page");
      if (initialAction === "stopped" || initialAction === "stop" || initialPageParam === "settings" || initialPageParam === "egress" || initialPageParam === "remote") {
        cancelDocking(true);
      } else {
        beginDocking("window", "启动本地服务");
      }
    }
  }

  // desktop/guest-bridge.ts
  var LOCAL_GUEST_LOAD_TIMEOUT_MS = 1e4;
  var SSH_GUEST_LOAD_TIMEOUT_MS = 3e4;
  var MAX_TERMINAL_CLIPBOARD_BYTES = 1024 * 1024;
  var CROSS_HOST_FORBIDDEN_ERROR = "当前页面无权跨主机访问";
  var clipboardUtf8Encoder = new TextEncoder();
  function authorizeGuestHostId(rawHostId) {
    if (isGuestOnLocalOrigin()) {
      return { ok: true, hostId: rawHostId };
    }
    const pinnedSshId = desktopState.activeSshHost?.host_id?.trim() || "";
    if (pinnedSshId) {
      if (rawHostId !== null) {
        if (rawHostId.toLowerCase() === "local" || rawHostId !== pinnedSshId) {
          return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
        }
      }
      return { ok: true, hostId: pinnedSshId };
    }
    if (desktopState.targetMode === "local_host") {
      return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
    }
    if (rawHostId !== null && rawHostId.toLowerCase() !== "local") {
      return { ok: false, error: CROSS_HOST_FORBIDDEN_ERROR };
    }
    return { ok: true, hostId: null };
  }
  function sanitizeUntrustedNativeTerminalSyncPayload(rawPayload) {
    if (isGuestOnLocalOrigin()) return rawPayload;
    if (!rawPayload || typeof rawPayload !== "object") return null;
    const pinnedSshId = desktopState.activeSshHost?.host_id?.trim() || "";
    if (!pinnedSshId && desktopState.targetMode === "local_host") {
      return null;
    }
    const rec = rawPayload;
    const isAllowedHost = (rawHost) => {
      const trimmed = typeof rawHost === "string" ? rawHost.trim() : "";
      if (pinnedSshId) {
        if (!trimmed) return true;
        return trimmed.toLowerCase() !== "local" && trimmed === pinnedSshId;
      }
      return !trimmed || trimmed.toLowerCase() === "local";
    };
    const nextSlots = [];
    if (Array.isArray(rec.slots)) {
      for (const item of rec.slots) {
        if (!item || typeof item !== "object") continue;
        const slot = item;
        if (!isAllowedHost(slot.hostId)) continue;
        nextSlots.push(pinnedSshId ? { ...slot, hostId: pinnedSshId } : { ...slot, hostId: void 0 });
      }
    }
    let nextActiveSessions;
    if (Array.isArray(rec.activeSessions)) {
      nextActiveSessions = [];
      for (const item of rec.activeSessions) {
        if (!item || typeof item !== "object") continue;
        const ref = item;
        if (!isAllowedHost(ref.hostId)) continue;
        nextActiveSessions.push(pinnedSshId ? { ...ref, hostId: pinnedSshId } : { ...ref, hostId: void 0 });
      }
    }
    let nextActiveSessionIds;
    if (Array.isArray(rec.activeSessionIds)) {
      nextActiveSessionIds = [];
      for (const item of rec.activeSessionIds) {
        if (typeof item !== "string" || !item.trim()) continue;
        const raw = item.trim();
        if (pinnedSshId) {
          if (raw.startsWith("ssh:")) {
            const rest = raw.slice(4);
            const sep = rest.indexOf(":");
            if (sep <= 0) continue;
            const hid = rest.slice(0, sep);
            const sid = rest.slice(sep + 1);
            if (hid !== pinnedSshId || !sid) continue;
            nextActiveSessionIds.push(raw);
          } else {
            nextActiveSessionIds.push(`ssh:${pinnedSshId}:${raw}`);
          }
        } else if (!raw.startsWith("ssh:")) {
          nextActiveSessionIds.push(raw);
        }
      }
    }
    return {
      ...rec,
      slots: nextSlots,
      ...nextActiveSessions !== void 0 ? { activeSessions: nextActiveSessions } : {},
      ...nextActiveSessionIds !== void 0 ? { activeSessionIds: nextActiveSessionIds } : {}
    };
  }
  var guestLoadSeq = 0;
  var pendingTerminalAttach = null;
  function clearPendingTerminalAttach() {
    pendingTerminalAttach = null;
  }
  var visibilityState = {
    hostWindowVisible: !document.hidden,
    hostWindowFocused: typeof document.hasFocus === "function" ? document.hasFocus() : true
  };
  function clearGuestLoadTimer() {
    clearTimeout(desktopState.guestLoadTimer);
    desktopState.guestLoadTimer = 0;
  }
  function loadGuest(url, destination, fromLaunch = false, sshMode = false) {
    if (!url || !guest) return;
    if (destination !== "terminal") {
      pendingTerminalAttach = null;
    }
    clearGuestLoadTimer();
    guestLoadSeq += 1;
    const target = new URL(url);
    if (!target.pathname.endsWith("/")) target.pathname += "/";
    desktopState.guestOrigin = target.origin;
    target.searchParams.set("desktop", "1");
    target.searchParams.set("embedded", "1");
    if (sshMode) target.searchParams.set("ssh", "1");
    target.searchParams.set("page", destination);
    target.searchParams.set("theme", resolveAppearanceTheme(desktopState.savedAppearance));
    if (fromLaunch) target.searchParams.set("launch", "1");
    target.searchParams.set("r", String(guestLoadSeq));
    guest.src = target.href;
    if (!isLegacyVm() || sshMode) {
      const expectedOrigin = desktopState.guestOrigin;
      const timeoutMs = sshMode ? SSH_GUEST_LOAD_TIMEOUT_MS : LOCAL_GUEST_LOAD_TIMEOUT_MS;
      desktopState.guestLoadTimer = setTimeout(() => {
        if (!desktopState.guestReady && desktopState.guestOrigin === expectedOrigin && (!isLegacyVm() || sshMode)) {
          if (sshMode) {
            if (desktopState.activeSshHost && !desktopState.sshBusy && !desktopState.activeSshHost.disconnected && desktopState.activeSshHost.origin === expectedOrigin) {
              desktopState.activeSshHost = {
                ...desktopState.activeSshHost,
                disconnected: true,
                loadTimedOut: true,
                error: "SSH 远端页面响应超时，请重新连接或切回本机。"
              };
              cancelDocking();
              stopSshHealthPoll();
              onSshInvoluntaryDisconnect();
              renderSshHostUi();
              render();
            }
            return;
          }
          desktopState.bootFailed = true;
          desktopState.handingOff = false;
          desktopState.running = false;
          desktopState.guestOrigin = "";
          if (guest) guest.src = "about:blank";
          cancelDocking();
          if (status) {
            status.textContent = desktopState.targetMode === "remote_vps" ? "连接远程 VPS 超时，请检查远程地址、HTTPS 证书或管理令牌。" : "本地工作区页面响应超时，请点击「重新连接」重试或检查本地监听地址。";
          }
          render();
        }
      }, timeoutMs);
    }
  }
  function sendToGuest(message) {
    if (!guest?.contentWindow || !desktopState.guestOrigin) return;
    guest.contentWindow.postMessage(message, desktopState.guestOrigin);
  }
  function focusGuestFrame(onFocused) {
    if (!guest || !desktopState.guestReady || !usesGuest(getCurrentPage())) return;
    if (!document.body.hasAttribute("data-guest-visible")) {
      document.body.toggleAttribute("data-guest-visible", true);
    }
    guest.inert = false;
    const stageMain = document.querySelector(".desktop-stage > main");
    if (stageMain) stageMain.hidden = true;
    if (isHostNativeTerminalActive() && getCurrentPage() === "terminal" && !computeHostOverlayBlocked()) {
      onFocused?.();
      return;
    }
    requestAnimationFrame(() => {
      if (!guest || !desktopState.guestReady || !usesGuest(getCurrentPage())) return;
      guest.inert = false;
      if (isHostNativeTerminalActive() && getCurrentPage() === "terminal" && !computeHostOverlayBlocked()) {
        onFocused?.();
        return;
      }
      guest.focus({ preventScroll: true });
      try {
        guest.contentWindow?.focus?.();
      } catch {
      }
      onFocused?.();
    });
  }
  function sendEgressProfileToGuest() {
    if (!desktopState.guestReady) return;
    const p = egressState.profile;
    const overviewProfile = p ? {
      ok: Boolean(p.ok),
      mode: p.mode || null,
      region: p.region || null,
      tier: p.tier || null,
      error_code: p.error_code || null,
      singbox_ready: p.singbox_ready !== false
    } : null;
    sendToGuest({
      type: "egress-profile",
      profile: overviewProfile
    });
  }
  function sendRuntimeToGuest() {
    if (!desktopState.guestReady) return;
    if (desktopState.activeSshHost) {
      sendToGuest({
        type: "runtime",
        health: {
          ...desktopState.runtimeHealth || {},
          target_mode: "ssh_host",
          ssh_host_name: desktopState.activeSshHost.name,
          ssh_target: desktopState.activeSshHost.ssh_target
        }
      });
      return;
    }
    sendToGuest({
      type: "runtime",
      health: { ...desktopState.runtimeHealth || {}, target_mode: desktopState.targetMode }
    });
  }
  function skipWorkspaceArrival() {
    desktopState.allowArrivalMotion = false;
    desktopState.workspaceArrival?.finishEarly();
  }
  var lastEffectiveHostVisible = visibilityState.hostWindowVisible;
  var lastEffectiveHostFocused = visibilityState.hostWindowVisible && visibilityState.hostWindowFocused;
  function isHostVisible() {
    return visibilityState.hostWindowVisible && !document.hidden;
  }
  function isHostFocused() {
    return isHostVisible() && visibilityState.hostWindowFocused;
  }
  function syncHostTopologyVisibility(visible, blurred) {
    document.documentElement.dataset.windowHidden = visible ? "false" : "true";
    document.documentElement.dataset.windowBlurred = visible && blurred ? "true" : "false";
    document.querySelectorAll(".topology").forEach((el) => {
      if (!visible || el.closest("[hidden]")) {
        el.dataset.visible = "false";
      }
    });
    window.modelcatVisuals?.syncTopologyVisibility?.();
  }
  function applyHostVisibilityChange() {
    const effectiveVisible = isHostVisible();
    const effectiveFocused = isHostFocused();
    const effectiveBlurred = effectiveVisible && !effectiveFocused;
    if (effectiveVisible === lastEffectiveHostVisible && effectiveFocused === lastEffectiveHostFocused) return;
    const wasVisible = lastEffectiveHostVisible;
    const wasFocused = lastEffectiveHostFocused;
    lastEffectiveHostVisible = effectiveVisible;
    lastEffectiveHostFocused = effectiveFocused;
    syncHostTopologyVisibility(effectiveVisible, effectiveBlurred);
    if (desktopState.guestReady) {
      sendToGuest({ type: "visibility", hidden: !effectiveVisible, blurred: effectiveBlurred });
    }
    syncHostNativeTerminalOverlayState(!effectiveVisible);
    if (!effectiveVisible) {
      skipWorkspaceArrival();
      stopHostEgressPoll();
      stopSshHealthPoll();
      pauseSshAutoReconnectForHidden();
      clearHostEgressProxyWarmupTimer();
      clearHostRemoteConnectPoll();
      clearHostCatAccountRetry(false);
      window.vmMonitor?.setVisible(false);
    } else if (!wasVisible) {
      window.vmMonitor?.setVisible(isLegacyVm() && desktopState.verified && desktopState.running && !desktopState.stopping && getCurrentPage() === "tools");
      syncHostEgressPoll();
      if (hasAnyConnectedSshTunnel()) {
        void probeAllSshTunnelsOnce();
        startSshHealthPoll();
      }
      resumeSshAutoReconnectOnVisible();
      if (shouldPollHostEgress()) void pollHostEgressProfileOnce();
      if (getCurrentPage() === "remote" && isHostCatRelayOnline() && remoteAccessState.localBridge?.bound && !remoteAccessState.localBridge.private_bridge_paused) {
        scheduleHostRemoteConnectPoll(effectiveFocused ? 300 : 12e3);
      }
    } else if (!wasFocused && effectiveFocused) {
      if (getCurrentPage() === "remote" && isHostCatRelayOnline() && remoteAccessState.localBridge?.bound && !remoteAccessState.localBridge.private_bridge_paused) {
        scheduleHostRemoteConnectPoll(500);
      }
    } else if (wasFocused && !effectiveFocused) {
      skipWorkspaceArrival();
    }
  }
  function animateWorkspaceArrival(target) {
    const start = byId("start");
    const core = start?.querySelector(".topology-core");
    if (!start || !core || !guest) return false;
    const bounds = core.getBoundingClientRect();
    if (!bounds.width || !bounds.height || !target.width || !target.height) return false;
    const focus = document.activeElement === start;
    const frame = guest.getBoundingClientRect();
    const x = frame.left + target.left - bounds.left;
    const y = frame.top + target.top - bounds.top;
    const scale = target.width / bounds.width;
    const fromBorder = getComputedStyle(core).borderColor;
    const movingCore = core.cloneNode(false);
    const coreImg = core.querySelector("img");
    if (coreImg) movingCore.append(coreImg.cloneNode());
    Object.assign(movingCore.style, { left: bounds.left + "px", top: bounds.top + "px", width: bounds.width + "px" });
    movingCore.classList.add("workspace-moving-core");
    document.body.append(movingCore);
    const move = movingCore.animate([
      { transform: "translate(0, 0) scale(1)", borderColor: fromBorder },
      { transform: "translate(" + x + "px, " + y + "px) scale(" + scale + ")", borderColor: target.borderColor }
    ], { duration: 620, easing: "cubic-bezier(.45, 0, .22, 1)", fill: "both" });
    let revealTimeout;
    const complete = (moveFocus = false) => {
      if (revealTimeout !== void 0) return;
      sendToGuest({ type: "arrival-complete", focus: focus && moveFocus });
      revealTimeout = setTimeout(cleanup, 500);
    };
    const cleanup = () => {
      clearTimeout(revealTimeout);
      window.removeEventListener("resize", finishEarly);
      desktopState.workspaceArrival = void 0;
      move.cancel();
      movingCore.remove();
      syncHostNativeTerminalOverlayState();
    };
    const finishEarly = () => {
      complete();
      cleanup();
    };
    window.addEventListener("resize", finishEarly);
    desktopState.workspaceArrival = { cleanup, finishEarly };
    syncHostNativeTerminalOverlayState(true);
    move.finished.then(() => complete(getCurrentPage() === "overview"), () => {
    });
    return true;
  }
  function initGuestBridge() {
    window.addEventListener("blur", () => {
      skipWorkspaceArrival();
      if (!window.__TAURI__?.event) {
        visibilityState.hostWindowFocused = false;
        applyHostVisibilityChange();
      }
    });
    window.addEventListener("focus", () => {
      if (!window.__TAURI__?.event) {
        visibilityState.hostWindowFocused = true;
        applyHostVisibilityChange();
      }
      if (desktopState.guestReady && usesGuest(getCurrentPage())) sendToGuest({ type: "window-focus" });
    });
    document.addEventListener("visibilitychange", applyHostVisibilityChange);
    window.addEventListener("modelcat-runtime", (event) => {
      desktopState.runtimeHealth = event.detail;
      sendRuntimeToGuest();
    });
    window.addEventListener("message", (event) => {
      if (!guest || event.source !== guest.contentWindow || event.origin !== desktopState.guestOrigin) return;
      const message = event.data;
      if (message?.type === "guest-pointerdown" || message?.type === "guest-escape") {
        if (desktopState.sshMenuOpen) closeSshHostMenu(message.type === "guest-escape");
        return;
      }
      if (message?.type === "modelcat:choose-project-dir") {
        const initial = typeof message.initial === "string" && message.initial.trim() ? message.initial.trim() : null;
        const port = event.ports[0];
        invoke("choose_project_directory", { initial }).then(
          (selected) => {
            const payload = { path: selected ?? null };
            if (port) port.postMessage(payload);
            else sendToGuest({ type: "modelcat:choose-project-dir:result", requestId: message.requestId ?? null, ...payload });
          },
          (error) => {
            const payload = { path: null, error: String(error) };
            if (port) port.postMessage(payload);
            else sendToGuest({ type: "modelcat:choose-project-dir:result", requestId: message.requestId ?? null, ...payload });
          }
        ).finally(() => port?.close());
        return;
      }
      if (desktopState.guestReady && message?.type === "workspace-authorization" && event.ports[0]) {
        const port = event.ports[0];
        invoke("workspace_authorization", {
          attempt: message.attempt,
          provider: typeof message.provider === "string" ? message.provider : null
        }).then(() => port.postMessage({}), (error) => port.postMessage({ error: String(error) })).finally(() => port.close());
      } else if (desktopState.guestReady && message?.type === "close-workspace-authorization") {
        void invoke("close_workspace_authorization", { attempt: message.attempt }).catch(() => {
        });
      } else if (message?.type === "workspace-ready") {
        if (desktopState.sshBusy) return;
        if (desktopState.activeSshHost?.disconnected) {
          if (!desktopState.activeSshHost.loadTimedOut || desktopState.activeSshHost.origin !== event.origin) {
            return;
          }
          desktopState.activeSshHost = {
            ...desktopState.activeSshHost,
            disconnected: false,
            loadTimedOut: false,
            error: ""
          };
          cancelSshAutoReconnect();
          renderSshHostUi();
          startSshHealthPoll();
          void pollSshTunnelHealthOnce();
        }
        clearGuestLoadTimer();
        desktopState.guestReady = true;
        desktopState.bootFailed = false;
        sendThemeToGuest();
        sendRuntimeToGuest();
        sendEgressProfileToGuest();
        sendShortcutsToGuest();
        sendTerminalEgressDefaultToGuest();
        sendNativeTerminalCapabilityToGuest();
        sendHostsUpdatedToGuest();
        sendExternalEditorInfoToGuest();
        sendToGuest({
          type: "visibility",
          hidden: !isHostVisible(),
          blurred: isHostVisible() && !isHostFocused()
        });
        if (usesGuest(getCurrentPage()) && message.page !== getCurrentPage()) {
          sendToGuest({ type: "page", page: getCurrentPage() });
        } else if (getCurrentPage() === "terminal" && pendingTerminalAttach) {
          const pending = pendingTerminalAttach;
          pendingTerminalAttach = null;
          sendToGuest({
            type: "attach-session",
            session: pending.session,
            ...pending.hostId ? { hostId: pending.hostId } : {}
          });
        }
        const dockingActive = getDockingState() === "active";
        const moving = !dockingActive && desktopState.handingOff && desktopState.allowArrivalMotion && !document.hidden && document.hasFocus() && getCurrentPage() === "overview" && Boolean(message.arrival) && animateWorkspaceArrival(message.arrival);
        desktopState.allowArrivalMotion = false;
        if (message.arrival && !moving) sendToGuest({ type: "arrival-complete" });
        if (desktopState.handingOff && status) status.textContent = "";
        desktopState.handingOff = false;
        render();
        if (usesGuest(getCurrentPage()) && desktopState.guestReady) {
          focusGuestFrame();
        }
        if (dockingActive) completeDocking();
      } else if (desktopState.guestReady && message?.type === "cat-relay-changed") {
        const kind = message.kind || "config";
        if (kind === "bridge" || kind === "binding") {
          if (isHostCatRelayOnline()) {
            if (kind === "binding") {
              clearHostEgressCheckState();
              resetHostEgressPrewarmCache();
              if (getCurrentPage() === "settings" || getCurrentPage() === "egress" || getCurrentPage() === "remote") {
                void loadHostCatRelaySettings(true);
              } else {
                void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
              }
            } else if (getCurrentPage() === "settings" || getCurrentPage() === "egress" || getCurrentPage() === "remote") {
              const targetKey = hostCatRelayTargetKey();
              const loadSeq = getHostCatRelayLoadSeq();
              void invoke("host_cat_relay_config_get").then((cfg) => {
                if (hostCatRelayTargetKey() === targetKey && loadSeq === getHostCatRelayLoadSeq() && isHostCatRelayOnline()) {
                  renderHostLocalCatBridgeState(cfg);
                }
              }).catch(() => {
              });
              void loadHostCatAccountSummary();
            } else {
              void loadHostCatAccountSummary();
            }
          }
        } else {
          setHostCatRelayLoaded(false);
          setHostCatRelayDirty(false);
          clearHostCatAccountRetry(true);
          clearLastGoodCatSummary();
          catAccountState.summary = null;
          clearHostEgressCheckState();
          resetHostEgressPrewarmCache();
          if (isHostCatRelayOnline()) {
            if (getCurrentPage() === "settings" || getCurrentPage() === "egress" || getCurrentPage() === "remote") {
              void loadHostCatRelaySettings(true);
            } else {
              void loadHostCatRelaySettings(true, { silent: true, backgroundPrewarm: true });
            }
          }
        }
      } else if (desktopState.guestReady && message?.type === "shortcut-close-terminal-result") {
        if (!matchesPendingCloseShortcut(message.requestId)) return;
        const handled = Boolean(message.handled);
        clearPendingCloseShortcut();
        if (!handled) {
          invokeHideMainWindow();
        }
      } else if (desktopState.guestReady && message?.type === "modelcat:connect-ssh-host") {
        const hostId = typeof message.hostId === "string" ? message.hostId.trim() : "";
        const activateSidebar = message.activateSidebar === true;
        const requestId = message.requestId ?? null;
        const originAtReq = desktopState.guestOrigin;
        const loadSeqAtReq = guestLoadSeq;
        const reply = (payload) => {
          if (!desktopState.guestReady || desktopState.guestOrigin !== originAtReq || guestLoadSeq !== loadSeqAtReq) {
            return;
          }
          sendToGuest(payload);
        };
        if (!isGuestOnLocalOrigin()) {
          reply({
            type: "modelcat:connect-ssh-host:result",
            requestId,
            hostId,
            ok: false,
            error: CROSS_HOST_FORBIDDEN_ERROR
          });
          return;
        }
        if (!hostId) {
          reply({
            type: "modelcat:connect-ssh-host:result",
            requestId,
            hostId,
            ok: false,
            error: "无效的主机标识"
          });
          return;
        }
        void connectSshHostInBackground(hostId, { activateSidebar }).then((result) => {
          reply({
            type: "modelcat:connect-ssh-host:result",
            requestId,
            hostId,
            ok: result.ok,
            error: result.error
          });
        });
      } else if (desktopState.guestReady && message?.type === "native-terminal-sync") {
        const safePayload = sanitizeUntrustedNativeTerminalSyncPayload(message.payload ?? message);
        if (safePayload !== null) {
          handleGuestNativeTerminalSync(safePayload);
        }
      } else if (desktopState.guestReady && message?.type === "native-terminal-focus") {
        if (typeof message.slotId === "string") {
          const rawHostId = typeof message.hostId === "string" && message.hostId.trim() ? message.hostId.trim() : null;
          const auth = authorizeGuestHostId(rawHostId);
          if (!auth.ok) return;
          handleGuestNativeTerminalFocus(message.slotId, {
            hostId: auth.hostId ?? void 0,
            sessionId: typeof message.sessionId === "string" && message.sessionId.trim() ? message.sessionId.trim() : void 0
          });
        }
      } else if (desktopState.guestReady && message?.type === "native-terminal-action") {
        const rawAction = message.payload ?? message;
        if (!rawAction || typeof rawAction !== "object") return;
        const rec = rawAction;
        const rawHostId = typeof rec.hostId === "string" && rec.hostId.trim() ? rec.hostId.trim() : null;
        const auth = authorizeGuestHostId(rawHostId);
        if (!auth.ok) return;
        handleGuestNativeTerminalAction(
          isGuestOnLocalOrigin() ? rawAction : { ...rec, ...auth.hostId ? { hostId: auth.hostId } : { hostId: void 0 } }
        );
      } else if (desktopState.guestReady && message?.type === "native-terminal-detach-all") {
        detachAllNativeTerminals();
      } else if (desktopState.guestReady && message?.type === "native-terminal-renderer-pref") {
        setHostTerminalRendererPref(message.renderer, { notifyGuest: false });
      } else if (desktopState.guestReady && (message?.type === "terminal-fps-hud-toggle" || message?.type === "terminal-fps-hud-pref")) {
        setHostTerminalFpsHudEnabled(Boolean(message.enabled), { notifyGuest: false });
      } else if (desktopState.guestReady && message?.type === "terminal-font-size") {
        shortcutsState.terminalFontSize = clampTerminalFontSize(message.fontSize);
        saveTerminalFontSize(shortcutsState.terminalFontSize);
      } else if (desktopState.guestReady && message?.type === "terminal-badge") {
        const counts = {
          count: Number(message.count || 0),
          blockedCount: Number(message.blockedCount || 0),
          doneCount: Number(message.doneCount || 0),
          workingCount: Number(message.workingCount || 0)
        };
        navigation.setTerminalBadge?.({
          ...counts,
          unread: Boolean(message.unread)
        });
        updateMenuBarTerminalCounts(counts);
      } else if (desktopState.guestReady && message?.type === "open-external-url" && typeof message.url === "string") {
        const trimmedUrl = message.url.trim();
        if (/^https?:\/\//i.test(trimmedUrl)) {
          void invoke("host_open_external_url", { url: trimmedUrl }).catch(() => {
          });
        }
      } else if (desktopState.guestReady && message?.type === "download-terminal-file") {
        const requestId = message.requestId ?? null;
        const originAtReq = desktopState.guestOrigin;
        const loadSeqAtReq = guestLoadSeq;
        const replyToSameGuest = (payload) => {
          if (!desktopState.guestReady || desktopState.guestOrigin !== originAtReq || guestLoadSeq !== loadSeqAtReq) {
            return;
          }
          sendToGuest(payload);
        };
        const rawPath = typeof message.path === "string" ? message.path.trim() : "";
        const rawCwd = typeof message.cwd === "string" && message.cwd.trim() ? message.cwd.trim() : null;
        const suggestedName = typeof message.suggestedName === "string" && message.suggestedName.trim() ? message.suggestedName.trim() : null;
        const rawHostId = typeof message.hostId === "string" && message.hostId.trim() ? message.hostId.trim() : null;
        const auth = authorizeGuestHostId(rawHostId);
        if (!auth.ok) {
          replyToSameGuest({
            type: "download-terminal-file-result",
            requestId,
            ok: false,
            error: auth.error
          });
          return;
        }
        if (!rawPath) {
          replyToSameGuest({
            type: "download-terminal-file-result",
            requestId,
            ok: false,
            error: "文件路径为空"
          });
          return;
        }
        invoke("host_download_terminal_file", {
          path: rawPath,
          cwd: rawCwd,
          suggestedName,
          hostId: auth.hostId
        }).then(
          (result) => {
            replyToSameGuest({
              type: "download-terminal-file-result",
              requestId,
              ok: true,
              savedPath: result?.savedPath ?? "",
              fileName: result?.fileName ?? "",
              bytesWritten: typeof result?.bytesWritten === "number" ? result.bytesWritten : 0
            });
          },
          (error) => {
            replyToSameGuest({
              type: "download-terminal-file-result",
              requestId,
              ok: false,
              error: String(error)
            });
          }
        );
      } else if (desktopState.guestReady && message?.type === "modelcat:open-terminal-file-external") {
        const originAtReq = desktopState.guestOrigin;
        const loadSeqAtReq = guestLoadSeq;
        const replyToSameGuest = (payload) => {
          if (!desktopState.guestReady || desktopState.guestOrigin !== originAtReq || guestLoadSeq !== loadSeqAtReq) {
            return;
          }
          sendToGuest(payload);
        };
        const rawHostId = typeof message.hostId === "string" && message.hostId.trim() ? message.hostId.trim() : null;
        const auth = authorizeGuestHostId(rawHostId);
        if (!auth.ok) {
          replyToSameGuest({
            type: "modelcat:open-terminal-file-external-result",
            requestId: message.requestId ?? null,
            ok: false,
            error: auth.error
          });
          return;
        }
        handleGuestOpenExternalFile(
          { ...message, hostId: auth.hostId ?? void 0 },
          replyToSameGuest
        );
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === "reveal-local-file") {
        const rawPath = typeof message.path === "string" ? message.path.trim() : "";
        if (rawPath) {
          void invoke("host_reveal_in_finder", { path: rawPath }).catch(() => {
          });
        }
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && isHostVisible() && message?.type === "terminal-clipboard-write" && typeof message.text === "string") {
        const text = message.text;
        if (text.length > 0 && text.length <= MAX_TERMINAL_CLIPBOARD_BYTES) {
          const byteLen = clipboardUtf8Encoder.encode(text).byteLength;
          if (byteLen > 0 && byteLen <= MAX_TERMINAL_CLIPBOARD_BYTES) {
            void invoke("host_write_clipboard", { text }).catch(() => {
              if (navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(text).catch(() => {
                });
              }
            });
          }
        }
      } else if (desktopState.guestReady && message?.type === "focus-guest") {
        if (usesGuest(getCurrentPage()) && getCurrentPage() === "terminal" && !desktopState.sshMenuOpen && !document.querySelector("dialog[open]")) {
          focusGuestFrame();
        }
      } else if (desktopState.guestReady && message?.type === "reset-ime-context") {
        if (usesGuest(getCurrentPage()) && getCurrentPage() === "terminal" && !desktopState.sshMenuOpen && !document.querySelector("dialog[open]")) {
          const cycleResponder = message.stage === 2;
          void invoke("host_reset_ime_context", { cycleResponder }).catch(() => {
          }).finally(() => {
            focusGuestFrame(() => {
              if (desktopState.guestReady && getCurrentPage() === "terminal" && !desktopState.sshMenuOpen && !document.querySelector("dialog[open]")) {
                sendToGuest({ type: "focus", page: "terminal" });
              }
            });
          });
        }
      } else if (desktopState.guestReady && message?.type === "arrival-visible") {
        desktopState.workspaceArrival?.cleanup();
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === "page-ready" && message.page === getCurrentPage()) {
        render();
        syncHostNativeTerminalOverlayState();
        if (message.page === "terminal" && pendingTerminalAttach) {
          const pending = pendingTerminalAttach;
          pendingTerminalAttach = null;
          sendToGuest({
            type: "attach-session",
            session: pending.session,
            ...pending.hostId ? { hostId: pending.hostId } : {}
          });
        }
        const flushedShortcut = flushPendingGuestShortcut(getCurrentPage());
        if (message.focus) {
          const targetPage = getCurrentPage();
          const restore2 = message.restore;
          focusGuestFrame(() => {
            if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === targetPage) {
              sendToGuest({ type: "focus", page: targetPage, restore: restore2 });
            }
          });
        } else if (!flushedShortcut && getCurrentPage() === "terminal") {
          focusGuestFrame(() => {
            if (desktopState.guestReady && usesGuest(getCurrentPage()) && getCurrentPage() === "terminal") {
              sendToGuest({ type: "focus", page: "terminal" });
            }
          });
        }
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === "page") {
        const destination = navigation.pageFor(message.page);
        if (destination?.id === "overview" || destination && !destination.host) {
          if (destination.id !== "overview") skipWorkspaceArrival();
          if (SUBVIEW_RETURN_PAGES.has(destination.id)) {
            if (message.origin?.page === getCurrentPage() && destination.id !== getCurrentPage()) rememberOrigin(message.origin);
          } else {
            clearReturnPath();
          }
          if (message.traceReturn) popReturnPathIfMatches(destination.id);
          const wantsLocalForTerminal = destination.id === "terminal" && desktopState.targetMode === "local_host";
          const wantsActiveSshOrigin = !wantsLocalForTerminal && Boolean(desktopState.activeSshHost && !desktopState.activeSshHost.disconnected);
          const originMatchesDesired = wantsLocalForTerminal ? isGuestOnLocalOrigin() : wantsActiveSshOrigin ? desktopState.guestOrigin === desktopState.activeSshHost?.origin : !desktopState.activeSshHost;
          if (!originMatchesDesired) {
            if (destination.id === "terminal" && message.session && typeof message.session === "object") {
              const sourceHostId = desktopState.activeSshHost?.host_id || void 0;
              pendingTerminalAttach = {
                session: message.session,
                hostId: sourceHostId
              };
            }
            void openPage(destination.id, false);
            return;
          }
          setCurrentPage(destination.id);
          savePage();
          renderNavigation();
          syncHostNativeTerminalOverlayState(destination.id !== "terminal");
        }
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === "navigate-settings") {
        const section = typeof message.section === "string" && message.section ? message.section : "cat-relay";
        const cleanSection = section.trim().toLowerCase();
        if (cleanSection === "egress") {
          void openPage("egress", true);
        } else if (cleanSection === "remote" || cleanSection === "bridge" || cleanSection === "binding" || cleanSection === "cat-account" || cleanSection === "network") {
          void openPage("remote", true);
        } else {
          if (message.origin?.page === getCurrentPage()) rememberOrigin(message.origin);
          void openPage("settings", true, void 0, { section });
        }
      } else if (desktopState.guestReady && usesGuest(getCurrentPage()) && message?.type === "host") {
        if (message.action === "ssh-disconnect") {
          void switchToLocalHost({ disconnectActive: true });
          return;
        }
        if (message.action === "stop") {
          if (desktopState.activeSshHost) {
            void switchToLocalHost({ disconnectActive: true });
          } else if (isLegacyVm() || isLocalHost()) void stopWorkspace();
          else {
            const feedback = byId("target-mode-status");
            if (feedback) feedback.textContent = "远程 VPS 请在服务器端停止，或在此切换回本机模式。";
            void openPage("settings", true, void 0, { section: "runtime" });
          }
        }
        if (message.action === "egress") {
          void openPage("egress", true);
        }
        if (message.action === "remote") {
          void openPage("remote", true);
        }
        if (message.action === "settings") {
          const section = typeof message.section === "string" ? message.section : "";
          const cleanSection = section.trim().toLowerCase();
          if (cleanSection === "egress") {
            void openPage("egress", true);
          } else if (cleanSection === "remote" || cleanSection === "bridge" || cleanSection === "binding" || cleanSection === "cat-account" || cleanSection === "network") {
            void openPage("remote", true);
          } else {
            if (message.origin?.page === getCurrentPage()) rememberOrigin(message.origin);
            void openPage("settings", true, void 0, section ? { section } : null);
          }
        }
        if (message.action === "tools") {
          if (isLegacyVm()) {
            void openPage("tools", true);
          } else {
            void openPage("local", true);
          }
        }
      }
    });
  }

  // desktop/appearance.ts
  var appearanceControl = byId("appearance");
  var appearanceMediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
  function resolveAppearanceTheme(mode) {
    if (mode === "light" || mode === "dark") return mode;
    return appearanceMediaQuery.matches ? "dark" : "light";
  }
  function sendThemeToGuest() {
    if (!desktopState.guestReady) return;
    sendToGuest({
      type: "theme",
      mode: desktopState.savedAppearance,
      theme: resolveAppearanceTheme(desktopState.savedAppearance)
    });
  }
  function applyHostAppearance(mode) {
    const clean = mode === "light" || mode === "dark" ? mode : "system";
    const resolved = resolveAppearanceTheme(clean);
    document.documentElement.dataset.theme = resolved;
    try {
      localStorage.setItem("modelcat.appearance", clean);
    } catch {
    }
    sendThemeToGuest();
  }
  async function updateAppearance(mode) {
    const error = byId("appearance-error");
    if (appearanceControl) appearanceControl.disabled = true;
    if (error) error.hidden = true;
    try {
      desktopState.savedAppearance = await invoke("desktop_appearance", mode ? { mode } : {});
      applyHostAppearance(desktopState.savedAppearance);
    } catch (failure) {
      if (error) {
        error.textContent = String(failure);
        error.hidden = false;
      }
    } finally {
      if (appearanceControl) {
        const radio = appearanceControl.querySelector('input[value="' + desktopState.savedAppearance + '"]');
        if (radio) radio.checked = true;
        appearanceControl.disabled = false;
      }
    }
  }
  function initAppearance() {
    appearanceMediaQuery.addEventListener?.("change", () => {
      if (desktopState.savedAppearance === "system") applyHostAppearance("system");
    });
    if (appearanceControl) {
      appearanceControl.onchange = (event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement) {
          void updateAppearance(target.value);
        }
      };
    }
  }

  // desktop/tools.ts
  var TOOL_STATE_LABELS = {
    not_created: "未启动",
    running: "运行中",
    exited: "已停止",
    created: "等待启动",
    restarting: "重启中"
  };
  var TOOL_PENDING_TEXT = {
    authorize: "正在创建工具目录…",
    start: "正在启动工具…",
    stop: "正在停止工具…",
    restart: "正在重启工具…"
  };
  var TOOL_ACTION_NAMES = {
    authorize: "创建目录",
    start: "启动",
    restart: "重启",
    stop: "停止",
    enable: "设置自动启动",
    disable: "设置自动启动",
    online: "设置外网访问",
    offline: "设置外网访问"
  };
  function initVmTools() {
    const byId2 = (id) => document.getElementById(id);
    const picker = byId2("tool-picker");
    const details = byId2("tool-details");
    if (!picker || !details) return;
    const currentTool = () => picker.querySelector(":checked")?.value || "codex";
    const invokeTool = (tool, action) => {
      const core = window.__TAURI__?.core;
      if (!core) return Promise.reject(new Error("Tauri runtime unavailable"));
      return core.invoke("vm_tool", { tool, action });
    };
    const statuses = /* @__PURE__ */ new Map();
    const failures = /* @__PURE__ */ new Map();
    let workspaceRunning;
    let revision = 0;
    let operation = null;
    let reading = false;
    const badge = (state, text) => {
      window.modelcatVisuals?.stateBadge(byId2("tool-status"), state, text);
    };
    function elapsed() {
      const visible = operation?.tool === currentTool();
      const elapsedEl = byId2("tool-elapsed");
      if (!elapsedEl) return;
      elapsedEl.hidden = !visible;
      if (visible && operation) {
        elapsedEl.textContent = "已用 " + Math.floor((Date.now() - operation.start) / 1e3) + " 秒";
      }
    }
    function showStatus(status2) {
      const nameEl = byId2("tool-container-name");
      if (nameEl) {
        nameEl.textContent = (currentTool() === "codex" ? "Codex" : "Claude Code") + " 工具";
      }
      const codexRow = byId2("codex-account-row");
      if (codexRow) codexRow.hidden = currentTool() !== "codex";
      details.inert = false;
      details.removeAttribute("aria-busy");
      const running = status2?.state === "running";
      const authBtn = byId2("authorize");
      const startBtn = byId2("tool-start");
      const stopBtn = byId2("stop");
      const restartBtn = byId2("restart");
      const autostartEl2 = byId2("autostart");
      const refreshBtn2 = byId2("refresh");
      const folderStateEl = byId2("tool-folder-state");
      const internetEl2 = byId2("tool-internet");
      const networkHintEl = byId2("tool-network-hint");
      const errorEl2 = byId2("tool-error");
      if (authBtn) authBtn.hidden = !status2 || Boolean(status2.authorized);
      if (startBtn) startBtn.hidden = !status2?.authorized || running;
      if (stopBtn) stopBtn.hidden = !running;
      if (restartBtn) restartBtn.hidden = !status2?.authorized || status2.state === "not_created";
      if (autostartEl2) {
        autostartEl2.checked = Boolean(status2?.autostart);
        autostartEl2.disabled = !status2?.authorized;
      }
      if (refreshBtn2) refreshBtn2.hidden = !workspaceRunning;
      if (folderStateEl) {
        folderStateEl.textContent = status2 ? status2.authorized ? "工作区内的 /workspace，可读写" : "在工作区内保存此工具读写的项目文件" : workspaceRunning ? "正在读取目录状态" : "启动工作区后可创建专用目录";
      }
      const busy2 = Boolean(operation);
      for (const id of ["authorize", "tool-start", "stop", "restart"]) {
        const btn = byId2(id);
        if (btn) btn.disabled = busy2;
      }
      if (autostartEl2) autostartEl2.disabled = busy2 || !status2?.authorized;
      if (internetEl2) {
        internetEl2.checked = status2?.internet ?? true;
        internetEl2.disabled = busy2 || !status2?.authorized || running;
      }
      if (networkHintEl) {
        networkHintEl.textContent = running ? "停止工具后可更改" : "关闭后仅可通过 ModelCat 调用模型";
      }
      const failure = failures.get(currentTool());
      if (errorEl2) {
        errorEl2.hidden = !failure;
        errorEl2.textContent = failure ? failure.reason || "可在工具日志中查看失败详情。" : "";
      }
      if (operation?.tool === currentTool()) {
        badge("pending", operation.message);
      } else if (failure && status2 && !running) {
        badge("offline", failure.label);
      } else if (status2) {
        badge(
          running ? "online" : status2.state === "restarting" ? "pending" : "idle",
          TOOL_STATE_LABELS[status2.state] || status2.state
        );
      } else if (workspaceRunning) {
        badge("pending", "正在读取工具状态");
      } else {
        renderToolWorkspaceState();
      }
      elapsed();
    }
    function showLogs(logs) {
      const tool = currentTool();
      const name = tool === "claude" ? "Claude Code" : "Codex";
      const titleEl = byId2("log-title");
      if (titleEl) titleEl.textContent = name + " 工具日志";
      const list = byId2("tool-events");
      if (!list) return;
      const expanded = new Set(
        [...list.querySelectorAll("details[open]")].map(
          (item) => item.dataset.key
        )
      );
      list.replaceChildren();
      const append = (parent, tag, text) => {
        const element = document.createElement(tag);
        element.textContent = text;
        parent.append(element);
        return element;
      };
      const failure = failures.get(tool);
      if (failure) {
        append(list, "strong", failure.label);
        append(list, "pre", failure.detail);
      }
      const groups = [];
      const versionPattern = tool === "claude" ? /^(\d+\.\d+\.\d+(?:[-+][\w.-]+)?) \(Claude Code\)$/ : /^codex-cli (\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/;
      for (const line of logs.trimEnd().split("\n")) {
        if (!line && !logs) continue;
        const match = /^(\d{4}-\d\d-\d\dT\S+Z) (.*)$/.exec(line);
        const message = match ? match[2] : line;
        const version = match ? versionPattern.exec(message)?.[1] : void 0;
        const previous = groups[groups.length - 1];
        if (version && previous?.version === version) previous.times.push(match[1]);
        else groups.push({ message, version, times: match ? [match[1]] : [] });
      }
      const local = (stamp) => new Date(stamp.replace(/(\.\d{3})\d+Z$/, "$1Z")).toLocaleString("zh-CN", {
        hour12: false
      });
      for (const group of groups) {
        const row = document.createElement("div");
        list.append(row);
        if (group.times.length) append(row, "small", local(group.times[group.times.length - 1]));
        if (group.version) {
          append(row, "strong", "启动时检查版本：" + name + " " + group.version);
          if (group.times.length > 1) {
            const detailsEl = document.createElement("details");
            detailsEl.dataset.key = tool + group.times[0];
            detailsEl.open = expanded.has(detailsEl.dataset.key);
            row.append(detailsEl);
            append(detailsEl, "summary", "查看 " + group.times.length + " 次检查时间");
            append(detailsEl, "pre", group.times.map(local).join("\n"));
          }
        } else {
          append(row, "pre", group.message);
        }
      }
      if (!groups.length && !failure) {
        append(list, "p", workspaceRunning ? "暂无工具日志" : "启动工作区后可查看日志");
      }
    }
    async function refreshTools() {
      if (!workspaceRunning || operation || reading) return;
      const version = ++revision;
      const tool = currentTool();
      reading = true;
      try {
        const status2 = JSON.parse(await invokeTool(tool, "status"));
        if (version !== revision) return;
        statuses.set(tool, status2);
        showStatus(status2);
        const logs = await invokeTool(tool, "logs");
        if (version === revision) showLogs(logs);
      } catch (failure) {
        if (version === revision) {
          if (!statuses.has(tool)) badge("offline", "无法读取工具状态");
          showLogs(String(failure));
        }
      } finally {
        if (version === revision) reading = false;
      }
    }
    async function update(action) {
      if (!action) return refreshTools();
      if (!workspaceRunning || operation) return;
      const tool = currentTool();
      revision++;
      reading = false;
      operation = {
        tool,
        start: Date.now(),
        message: TOOL_PENDING_TEXT[action] || "正在保存设置"
      };
      showStatus(statuses.get(tool));
      const timer = window.setInterval(elapsed, 1e3);
      try {
        await invokeTool(tool, action);
        if (["start", "restart"].includes(action) || failures.get(tool)?.action === action) {
          failures.delete(tool);
        }
      } catch (failure) {
        const detail = String(failure);
        const reason = detail.match(
          /(?:(?:工作区|虚拟机)操作 shell 失败：)([^\n]+?)(?:。详细信息：|\n|$)/
        )?.[1];
        failures.set(tool, {
          action,
          label: (TOOL_ACTION_NAMES[action] || action) + "失败",
          reason: reason && /^[\u3400-\u9fff]/.test(reason) ? reason : "",
          detail
        });
      } finally {
        clearInterval(timer);
        operation = null;
        showStatus(statuses.get(currentTool()));
        showLogs("");
        await refreshTools();
      }
    }
    function selectTool() {
      revision++;
      reading = false;
      showStatus(statuses.get(currentTool()));
      showLogs("");
      if (workspaceRunning) void refreshTools();
    }
    void window.__TAURI__?.event?.listen(
      "tool-start-progress",
      ({ payload }) => {
        if (operation?.tool !== payload.tool) return;
        operation.message = payload.message;
        if (currentTool() === payload.tool) badge("pending", payload.message);
      }
    );
    const internetEl = byId2("tool-internet");
    if (internetEl) {
      internetEl.onchange = (event) => {
        const target = event.target;
        void update(target?.checked ? "online" : "offline");
      };
    }
    const manageCodexBtn = byId2("manage-codex-account");
    if (manageCodexBtn) {
      manageCodexBtn.onclick = (event) => {
        window.modelcatOpenPage?.("account", event.currentTarget);
      };
    }
    picker.onchange = selectTool;
    document.querySelector('[data-open-dialog="tool-log-dialog"]')?.addEventListener("click", () => {
      void refreshTools();
    });
    const refreshBtn = byId2("refresh");
    if (refreshBtn) refreshBtn.onclick = () => {
      void update();
    };
    const autostartEl = byId2("autostart");
    if (autostartEl) {
      autostartEl.onchange = (event) => {
        const target = event.target;
        void update(target?.checked ? "enable" : "disable");
      };
    }
    for (const action of ["authorize", "start", "stop", "restart"]) {
      const btn = byId2(action === "start" ? "tool-start" : action);
      if (btn) btn.onclick = () => {
        void update(action);
      };
    }
    window.modelcatUpdateTools = (isRunning) => {
      if (workspaceRunning === isRunning) {
        if (isRunning) void update();
        return;
      }
      statuses.clear();
      failures.clear();
      workspaceRunning = isRunning;
      selectTool();
    };
  }

  // desktop/index.ts
  function resetHostNodeCaches() {
    resetCatRelayCache();
    resetEgressCache();
    resetCatAccountCache();
    resetRemoteAccessCache();
    resetWorkspaceConfigCache();
  }
  function initDesktop() {
    initDocking();
    initNavigation();
    initHostTarget();
    initShortcuts();
    initGuestBridge();
    initAppearance();
    initHostDownloadDir();
    initHostExternalEditor();
    initMenuBar();
    initNativeTerminalHost();
    initLifecycle();
    initCatRelay();
    initEgress();
    initCatAccount();
    initCatSidebarPill();
    initRemoteAccess();
    initWorkspaceConfig();
    initUpdater();
    initSshHosts();
    initVmTools();
    const tauriApi = window.__TAURI__;
    if (tauriApi?.core?.invoke) {
      void updateAppearance();
      void loadHostDownloadDir();
      void loadHostExternalEditor();
      void updateMenuBar();
      void probeNativeTerminalSupport();
      void refreshSshHosts();
      const tauriEvent = tauriApi.event;
      const listeners = tauriEvent ? Promise.all([
        tauriEvent.listen("tauri://blur", skipWorkspaceArrival),
        tauriEvent.listen("native-terminal-event", (event) => {
          const payload = event.payload;
          if (payload && typeof payload === "object") {
            const rec = payload;
            const kind = String(rec.kind ?? rec.type ?? "").trim();
            if (kind === "slot_focused" && desktopState.sshMenuOpen) {
              closeSshHostMenu(false);
            }
          }
          forwardNativeTerminalEventToGuest(payload);
        }),
        tauriEvent.listen(
          "desktop-window-visibility",
          (event) => {
            const payload = event.payload;
            if (typeof payload === "boolean") {
              visibilityState.hostWindowVisible = payload;
              visibilityState.hostWindowFocused = payload;
            } else if (payload && typeof payload === "object") {
              visibilityState.hostWindowVisible = payload.visible !== false;
              visibilityState.hostWindowFocused = visibilityState.hostWindowVisible && payload.focused !== false;
            } else {
              visibilityState.hostWindowVisible = true;
              visibilityState.hostWindowFocused = true;
            }
            applyHostVisibilityChange();
          }
        ),
        tauriEvent.listen("desktop-native-modal-closed", () => {
          syncHostNativeTerminalOverlayState();
        }),
        tauriEvent.listen("workspace-stopping", showWorkspaceStopping),
        tauriEvent.listen("workspace-start-progress", (event) => {
          if (desktopState.starting && !desktopState.handingOff) showStartupStage(event.payload);
        })
      ]) : Promise.resolve([]);
      listeners.catch(() => {
      }).then(restore).then(handleRetiredHostHash);
      setTimeout(() => {
        if (isHostPassiveUpdateChecked() || !navigator.onLine) return;
        markHostPassiveUpdateChecked();
        void loadHostUpdateStatus(false);
      }, 3e3);
    }
  }

  // desktop.ts
  initDesktop();
})();
