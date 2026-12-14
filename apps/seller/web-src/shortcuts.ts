// Shared terminal keyboard shortcuts model, validation, formatting, and persistence.

export type NewTabAction = 'shell' | 'quick_launch';

export type ShortcutActionId =
    | 'new_terminal_tab'
    | 'quick_launch'
    | 'jump_palette'
    | 'clear_terminal'
    | 'toggle_zoom'
    | 'prev_tab'
    | 'next_tab';

export type ShortcutDispatchAction = ShortcutActionId | 'switch_tab_n';

export interface ShortcutBinding {
    /** Primary shortcut modifier: Command (⌘) on macOS, Ctrl on Windows/Linux. */
    mod: boolean;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    /** Canonical key name: lowercase ascii ('a'-'z', '0'-'9', '[', ']', etc.) or named key ('Enter', 'Space', 'F1'..'F12', etc.). */
    key: string;
}

export interface ShortcutsConfig {
    version: 1;
    newTabAction: NewTabAction;
    bindings: Record<ShortcutActionId, ShortcutBinding>;
}

export interface ShortcutActionMeta {
    id: ShortcutActionId;
    label: string;
    description: string;
}

export interface BuiltInShortcutMeta {
    id: 'close_pane' | 'switch_tab_n';
    label: string;
    description: string;
    macKeys: readonly string[];
    otherKeys: readonly string[];
}

export type ShortcutValidationResult =
    | { ok: true }
    | { ok: false; reason: string };

export const SHORTCUTS_STORAGE_KEY = 'modelcat.shortcuts.v1';

export const SHORTCUT_ACTION_IDS: readonly ShortcutActionId[] = [
    'new_terminal_tab',
    'quick_launch',
    'jump_palette',
    'clear_terminal',
    'toggle_zoom',
    'prev_tab',
    'next_tab',
];

export const SHORTCUT_ACTION_META: readonly ShortcutActionMeta[] = [
    {
        id: 'new_terminal_tab',
        label: '新建终端标签页',
        description: '按上方偏好新建 Shell 终端或打开 AI 工具启动面板',
    },
    {
        id: 'quick_launch',
        label: '终端内启动 AI 工具',
        description: '打开 AI 工具快捷启动面板',
    },
    {
        id: 'jump_palette',
        label: '速跳与状态筛选',
        description: '打开终端速跳面板并按状态快速切换会话',
    },
    {
        id: 'clear_terminal',
        label: '清空终端屏幕',
        description: '清空当前聚焦终端的屏幕输出',
    },
    {
        id: 'toggle_zoom',
        label: '放大或还原当前窗格',
        description: '在分屏模式下放大当前窗格或恢复网格布局',
    },
    {
        id: 'prev_tab',
        label: '上一个终端标签页',
        description: '切换到前一个已打开的终端会话',
    },
    {
        id: 'next_tab',
        label: '下一个终端标签页',
        description: '切换到下一个已打开的终端会话',
    },
];

export const BUILTIN_SHORTCUT_META: readonly BuiltInShortcutMeta[] = [
    {
        id: 'close_pane',
        label: '关闭弹窗或当前窗格',
        description: '依次关闭弹窗、浮层、当前终端窗格，无窗格时隐藏窗口',
        macKeys: ['⌘', 'W'],
        otherKeys: ['Ctrl', 'W'],
    },
    {
        id: 'switch_tab_n',
        label: '切换到第 1–9 个标签页',
        description: '直接聚焦对应序号的终端会话',
        macKeys: ['⌘', '1–9'],
        otherKeys: ['Ctrl', '1–9'],
    },
];

export function isMacPlatform(): boolean {
    if (typeof navigator === 'undefined') return true;
    const platform = navigator.platform || navigator.userAgent || '';
    return /mac/i.test(platform);
}

export function getDefaultBinding(actionId: ShortcutActionId, isMac = isMacPlatform()): ShortcutBinding {
    if (isMac) {
        switch (actionId) {
            case 'new_terminal_tab':
                return { mod: true, ctrl: false, alt: false, shift: false, key: 't' };
            case 'quick_launch':
                return { mod: true, ctrl: false, alt: false, shift: true, key: 'n' };
            case 'jump_palette':
                return { mod: true, ctrl: false, alt: false, shift: false, key: 'p' };
            case 'clear_terminal':
                return { mod: true, ctrl: false, alt: false, shift: false, key: 'k' };
            case 'toggle_zoom':
                return { mod: true, ctrl: false, alt: false, shift: true, key: 'Enter' };
            case 'prev_tab':
                return { mod: true, ctrl: false, alt: false, shift: true, key: '[' };
            case 'next_tab':
                return { mod: true, ctrl: false, alt: false, shift: true, key: ']' };
        }
    }
    switch (actionId) {
        case 'new_terminal_tab':
            return { mod: true, ctrl: false, alt: false, shift: true, key: 't' };
        case 'quick_launch':
            return { mod: true, ctrl: false, alt: false, shift: true, key: 'n' };
        case 'jump_palette':
            return { mod: true, ctrl: false, alt: false, shift: true, key: 'p' };
        case 'clear_terminal':
            return { mod: true, ctrl: false, alt: false, shift: true, key: 'k' };
        case 'toggle_zoom':
            return { mod: true, ctrl: false, alt: false, shift: true, key: 'Enter' };
        case 'prev_tab':
            return { mod: true, ctrl: false, alt: false, shift: true, key: '[' };
        case 'next_tab':
            return { mod: true, ctrl: false, alt: false, shift: true, key: ']' };
    }
}

export function getDefaultShortcutsConfig(isMac = isMacPlatform()): ShortcutsConfig {
    return {
        version: 1,
        newTabAction: 'shell',
        bindings: {
            new_terminal_tab: getDefaultBinding('new_terminal_tab', isMac),
            quick_launch: getDefaultBinding('quick_launch', isMac),
            jump_palette: getDefaultBinding('jump_palette', isMac),
            clear_terminal: getDefaultBinding('clear_terminal', isMac),
            toggle_zoom: getDefaultBinding('toggle_zoom', isMac),
            prev_tab: getDefaultBinding('prev_tab', isMac),
            next_tab: getDefaultBinding('next_tab', isMac),
        },
    };
}

export function cloneShortcutsConfig(config: ShortcutsConfig): ShortcutsConfig {
    return {
        version: 1,
        newTabAction: config.newTabAction,
        bindings: {
            new_terminal_tab: { ...config.bindings.new_terminal_tab },
            quick_launch: { ...config.bindings.quick_launch },
            jump_palette: { ...config.bindings.jump_palette },
            clear_terminal: { ...config.bindings.clear_terminal },
            toggle_zoom: { ...config.bindings.toggle_zoom },
            prev_tab: { ...config.bindings.prev_tab },
            next_tab: { ...config.bindings.next_tab },
        },
    };
}

const IGNORED_KEYS = new Set([
    'Meta',
    'Control',
    'Alt',
    'Shift',
    'CapsLock',
    'NumLock',
    'ScrollLock',
    'OS',
    'Fn',
    'FnLock',
    'Dead',
    'Process',
    'Unidentified',
    'Compose',
]);

const CODE_TO_KEY: Readonly<Record<string, string>> = {
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Slash: '/',
    Comma: ',',
    Period: '.',
    Semicolon: ';',
    Quote: '\'',
    Minus: '-',
    Equal: '=',
    Backquote: '`',
    Enter: 'Enter',
    NumpadEnter: 'Enter',
    Space: 'Space',
    Tab: 'Tab',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Escape: 'Escape',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
};

const SHIFTED_SYMBOL_TO_BASE: Readonly<Record<string, string>> = {
    '{': '[',
    '}': ']',
    '|': '\\',
    '?': '/',
    '<': ',',
    '>': '.',
    ':': ';',
    '"': '\'',
    '_': '-',
    '+': '=',
    '~': '`',
    '!': '1',
    '@': '2',
    '#': '3',
    '$': '4',
    '%': '5',
    '^': '6',
    '&': '7',
    '*': '8',
    '(': '9',
    ')': '0',
};

const NAMED_KEYS = new Set([
    'Enter',
    'Space',
    'Tab',
    'Backspace',
    'Delete',
    'Escape',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'PageUp',
    'PageDown',
]);

export function normalizeStoredKey(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed === ' ') return 'Space';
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

export function normalizeEventKey(ev: KeyboardEvent): string | null {
    if (IGNORED_KEYS.has(ev.key)) return null;
    const code = typeof ev.code === 'string' ? ev.code : '';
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

    const key = typeof ev.key === 'string' ? ev.key : '';
    if (!key || IGNORED_KEYS.has(key)) return null;
    if (key === ' ') return 'Space';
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

export function bindingFromKeyboardEvent(
    ev: KeyboardEvent,
    isMac = isMacPlatform()
): ShortcutBinding | null {
    const key = normalizeEventKey(ev);
    if (!key) return null;
    if (isMac) {
        return {
            mod: Boolean(ev.metaKey),
            ctrl: Boolean(ev.ctrlKey),
            alt: Boolean(ev.altKey),
            shift: Boolean(ev.shiftKey),
            key,
        };
    }
    return {
        mod: Boolean(ev.ctrlKey),
        ctrl: false,
        alt: Boolean(ev.altKey),
        shift: Boolean(ev.shiftKey),
        key,
    };
}

export function bindingsEqual(a: ShortcutBinding, b: ShortcutBinding): boolean {
    return (
        a.mod === b.mod
        && a.ctrl === b.ctrl
        && a.alt === b.alt
        && a.shift === b.shift
        && a.key === b.key
    );
}

export function isBindingDefault(
    actionId: ShortcutActionId,
    binding: ShortcutBinding,
    isMac = isMacPlatform()
): boolean {
    return bindingsEqual(binding, getDefaultBinding(actionId, isMac));
}

export function isConfigDefault(config: ShortcutsConfig, isMac = isMacPlatform()): boolean {
    if (config.newTabAction !== 'shell') return false;
    for (const id of SHORTCUT_ACTION_IDS) {
        if (!isBindingDefault(id, config.bindings[id], isMac)) {
            return false;
        }
    }
    return true;
}

const RESERVED_SINGLE_MOD_KEYS: Readonly<Record<string, string>> = {
    q: '退出应用',
    w: '内置关闭窗格快捷键',
    c: '系统复制',
    v: '系统粘贴',
    x: '系统剪切',
    a: '系统全选',
    z: '系统撤销',
    h: '隐藏应用',
    m: '最小化窗口',
    ',': '打开设置',
    Tab: '系统切换窗口',
    Escape: '系统取消操作',
};

export function validateShortcutBinding(
    binding: ShortcutBinding,
    isMac = isMacPlatform()
): ShortcutValidationResult {
    const key = normalizeStoredKey(binding.key);
    if (!key) {
        return { ok: false, reason: '暂不支持该按键作为快捷键' };
    }

    if (key === 'Escape' && !binding.mod && !binding.ctrl && !binding.alt && !binding.shift) {
        return { ok: false, reason: '不能使用单独的 Escape 键' };
    }

    if (isMac) {
        if (!binding.mod) {
            if (binding.ctrl) {
                return { ok: false, reason: '为避免拦截终端控制键（如 Ctrl+C / Ctrl+R），快捷键需包含 ⌘' };
            }
            if (binding.alt) {
                return { ok: false, reason: '为避免影响终端字符与光标操作，快捷键需包含 ⌘' };
            }
            return { ok: false, reason: '自定义快捷键需包含 ⌘ 修饰键' };
        }
        if (binding.mod && !binding.ctrl && !binding.alt && !binding.shift) {
            const reservedLabel = RESERVED_SINGLE_MOD_KEYS[key];
            if (reservedLabel) {
                return {
                    ok: false,
                    reason: `${formatShortcutBinding(binding, true)} 为${reservedLabel}保留快捷键，无法绑定`,
                };
            }
            if (/^[1-9]$/.test(key)) {
                return {
                    ok: false,
                    reason: '⌘1–⌘9 已保留用于直接切换第 1–9 个终端标签页',
                };
            }
        }
        if (binding.mod && binding.shift && !binding.ctrl && !binding.alt && key === 'z') {
            return { ok: false, reason: '⌘⇧Z 为系统重做快捷键，无法绑定' };
        }
        return { ok: true };
    }

    // Non-macOS safety rules
    const hasCtrl = binding.mod || binding.ctrl;
    if (!hasCtrl && !binding.alt) {
        return { ok: false, reason: '自定义快捷键需包含 Ctrl+Shift 或 Alt 修饰键' };
    }
    if (hasCtrl && !binding.shift && !binding.alt) {
        return { ok: false, reason: '为避免拦截终端控制键（如 Ctrl+C / Ctrl+R），请同时配合 Shift 或 Alt' };
    }
    if (hasCtrl && !binding.alt && !binding.shift && /^[1-9]$/.test(key)) {
        return { ok: false, reason: 'Ctrl+1–9 已保留用于切换终端标签页' };
    }
    return { ok: true };
}

export function findShortcutConflict(
    config: ShortcutsConfig,
    targetActionId: ShortcutActionId,
    candidate: ShortcutBinding
): ShortcutActionMeta | null {
    for (const meta of SHORTCUT_ACTION_META) {
        if (meta.id === targetActionId) continue;
        if (bindingsEqual(config.bindings[meta.id], candidate)) {
            return meta;
        }
    }
    return null;
}

export function sanitizeShortcutsConfig(raw: unknown, isMac = isMacPlatform()): ShortcutsConfig {
    const defaults = getDefaultShortcutsConfig(isMac);
    if (!raw || typeof raw !== 'object') {
        return defaults;
    }
    const obj = raw as Record<string, unknown>;
    const newTabAction: NewTabAction = obj.newTabAction === 'quick_launch' ? 'quick_launch' : 'shell';
    const rawBindings = obj.bindings && typeof obj.bindings === 'object'
        ? (obj.bindings as Record<string, unknown>)
        : {};

    const bindings: Record<ShortcutActionId, ShortcutBinding> = { ...defaults.bindings };
    const seen = new Set<string>();

    const keySig = (b: ShortcutBinding): string =>
        `${b.mod ? 1 : 0}:${b.ctrl ? 1 : 0}:${b.alt ? 1 : 0}:${b.shift ? 1 : 0}:${b.key}`;

    // First pass: accept valid custom bindings that do not collide with each other
    const customAccepted = new Set<ShortcutActionId>();
    for (const id of SHORTCUT_ACTION_IDS) {
        const entry = rawBindings[id];
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const key = normalizeStoredKey(rec.key);
        if (!key) continue;
        const candidate: ShortcutBinding = {
            mod: Boolean(rec.mod),
            ctrl: isMac ? Boolean(rec.ctrl) : false,
            alt: Boolean(rec.alt),
            shift: Boolean(rec.shift),
            key,
        };
        if (!validateShortcutBinding(candidate, isMac).ok) continue;
        const sig = keySig(candidate);
        if (seen.has(sig)) continue;
        seen.add(sig);
        bindings[id] = candidate;
        customAccepted.add(id);
    }

    // Second pass: ensure defaults for untouched actions do not collide with accepted custom bindings
    for (const id of SHORTCUT_ACTION_IDS) {
        if (customAccepted.has(id)) continue;
        const def = defaults.bindings[id];
        const sig = keySig(def);
        if (!seen.has(sig)) {
            seen.add(sig);
            bindings[id] = def;
        } else {
            // Rare corrupted storage where another action stole this default without swapping; reset all to defaults.
            return {
                version: 1,
                newTabAction,
                bindings: defaults.bindings,
            };
        }
    }

    return {
        version: 1,
        newTabAction,
        bindings,
    };
}

export function loadShortcutsConfig(isMac = isMacPlatform()): ShortcutsConfig {
    try {
        const raw = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
        if (!raw) return getDefaultShortcutsConfig(isMac);
        return sanitizeShortcutsConfig(JSON.parse(raw), isMac);
    } catch {
        return getDefaultShortcutsConfig(isMac);
    }
}

export function saveShortcutsConfig(config: ShortcutsConfig): void {
    try {
        localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(config));
    } catch {
        // Ignore storage quota / private mode failures
    }
}

export function isPlainTerminalControlEvent(ev: KeyboardEvent): boolean {
    return Boolean(ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey);
}

export function matchesShortcutBinding(
    ev: KeyboardEvent,
    binding: ShortcutBinding,
    isMac = isMacPlatform()
): boolean {
    if (isPlainTerminalControlEvent(ev)) return false;
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) return false;
    const eventKey = normalizeEventKey(ev);
    if (!eventKey || eventKey !== binding.key) return false;

    if (isMac) {
        return (
            Boolean(ev.metaKey) === binding.mod
            && Boolean(ev.ctrlKey) === binding.ctrl
            && Boolean(ev.altKey) === binding.alt
            && Boolean(ev.shiftKey) === binding.shift
        );
    }
    const expectsCtrl = binding.mod || binding.ctrl;
    return (
        !ev.metaKey
        && Boolean(ev.ctrlKey) === expectsCtrl
        && Boolean(ev.altKey) === binding.alt
        && Boolean(ev.shiftKey) === binding.shift
    );
}

export function matchShortcutAction(
    ev: KeyboardEvent,
    config: ShortcutsConfig,
    isMac = isMacPlatform()
): ShortcutActionId | null {
    if (isPlainTerminalControlEvent(ev)) return null;
    if (!ev.metaKey && !ev.ctrlKey && !ev.altKey) return null;
    for (const id of SHORTCUT_ACTION_IDS) {
        if (matchesShortcutBinding(ev, config.bindings[id], isMac)) {
            return id;
        }
    }
    return null;
}

export function matchTabNumberShortcut(ev: KeyboardEvent, isMac = isMacPlatform()): number | null {
    if (isMac) {
        if (!ev.metaKey || ev.ctrlKey || ev.altKey || ev.shiftKey) return null;
    } else {
        if (!ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return null;
    }
    const key = normalizeEventKey(ev);
    if (!key || !/^[1-9]$/.test(key)) return null;
    return Number(key);
}

function formatKeyCap(key: string, isMac: boolean): string {
    switch (key) {
        case 'Enter':
            return isMac ? '↩' : 'Enter';
        case 'Backspace':
            return isMac ? '⌫' : 'Backspace';
        case 'Delete':
            return isMac ? '⌦' : 'Del';
        case 'Tab':
            return isMac ? '⇥' : 'Tab';
        case 'Space':
            return 'Space';
        case 'ArrowUp':
            return '↑';
        case 'ArrowDown':
            return '↓';
        case 'ArrowLeft':
            return '←';
        case 'ArrowRight':
            return '→';
        default:
            return key.length === 1 ? key.toUpperCase() : key;
    }
}

export function formatShortcutTokens(binding: ShortcutBinding, isMac = isMacPlatform()): string[] {
    const tokens: string[] = [];
    if (isMac) {
        if (binding.mod) tokens.push('⌘');
        if (binding.ctrl) tokens.push('⌃');
        if (binding.alt) tokens.push('⌥');
        if (binding.shift) tokens.push('⇧');
    } else {
        if (binding.mod || binding.ctrl) tokens.push('Ctrl');
        if (binding.alt) tokens.push('Alt');
        if (binding.shift) tokens.push('Shift');
    }
    tokens.push(formatKeyCap(binding.key, isMac));
    return tokens;
}

export function formatShortcutBinding(binding: ShortcutBinding, isMac = isMacPlatform()): string {
    const tokens = formatShortcutTokens(binding, isMac);
    return isMac ? tokens.join('') : tokens.join('+');
}
