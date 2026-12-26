import type { TerminalAgentState } from '../types';
import {
    LAYOUT_PRESET_MAP,
    LEGACY_STORAGE_EMBEDDED_PROXY_KEY,
    LEGACY_STORAGE_USE_FIXED_EGRESS_KEY,
    STORAGE_TERMINAL_DEFAULT_PROXY_KEY,
    type ApiErrorLike,
    type LayoutPresetId,
    type TerminalProxyStatus,
    type TerminalSession,
    type XtermTheme,
} from './types';

export function isLayoutPresetId(value: unknown): value is LayoutPresetId {
    return typeof value === 'string' && Object.prototype.hasOwnProperty.call(LAYOUT_PRESET_MAP, value);
}

export function smallestPresetForSessionCount(occupiedCount: number, current: LayoutPresetId): LayoutPresetId {
    if (occupiedCount <= 1) return '1x1';
    if (occupiedCount <= 2) return current === '2x1' ? '2x1' : '1x2';
    if (occupiedCount <= 4) return '2x2';
    if (occupiedCount <= 6) return '2x3';
    return '3x3';
}

export function equalWeights(count: number): number[] {
    const safeCount = Math.max(1, Math.floor(count));
    const unit = 1 / safeCount;
    return Array.from({ length: safeCount }, () => unit);
}

export function normalizeWeights(raw: unknown, count: number, minWeight: number): number[] {
    const safeCount = Math.max(1, Math.floor(count));
    if (safeCount === 1) return [1];
    if (!Array.isArray(raw) || raw.length !== safeCount) {
        return equalWeights(safeCount);
    }
    const nums = raw.map(v => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : NaN));
    if (nums.some(v => !Number.isFinite(v))) {
        return equalWeights(safeCount);
    }
    const sum = nums.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(sum) || sum <= 0) {
        return equalWeights(safeCount);
    }
    const normalized = nums.map(v => v / sum);
    const maxMin = Math.min(minWeight, 1 / (safeCount + 0.5));
    const clamped = normalized.map(v => Math.max(maxMin, v));
    const clampedSum = clamped.reduce((acc, v) => acc + v, 0);
    if (!Number.isFinite(clampedSum) || clampedSum <= 0) {
        return equalWeights(safeCount);
    }
    return clamped.map(v => v / clampedSum);
}

export function clampNumber(value: number, min: number, max: number): number {
    if (max < min) return min;
    return Math.min(max, Math.max(min, value));
}

export function presetGridSvg(cols: number, rows: number): string {
    const x = 2;
    const y = 2.5;
    const w = 14;
    const h = 13;
    const lines: string[] = [];
    for (let c = 1; c < cols; c++) {
        const lx = (x + (w * c) / cols).toFixed(2);
        lines.push(`<line x1="${lx}" y1="${y}" x2="${lx}" y2="${y + h}"/>`);
    }
    for (let r = 1; r < rows; r++) {
        const ly = (y + (h * r) / rows).toFixed(2);
        lines.push(`<line x1="${x}" y1="${ly}" x2="${x + w}" y2="${ly}"/>`);
    }
    return (
        '<svg class="term-layout-glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">' +
        `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2"/>` +
        lines.join('') +
        '</svg>'
    );
}

export function asApiError(err: unknown): ApiErrorLike {
    if (err && typeof err === 'object') {
        return err as ApiErrorLike;
    }
    return { message: String(err) };
}

export function errorMessage(err: unknown): string {
    const info = asApiError(err);
    return info.message || String(err);
}

const colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');

export function getColorSchemeMediaQuery(): MediaQueryList {
    return colorSchemeQuery;
}

export function isDarkThemeActive(): boolean {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === 'dark') return true;
    if (explicit === 'light') return false;
    return colorSchemeQuery.matches;
}

export function xtermTheme(): XtermTheme {
    if (isDarkThemeActive()) {
        return {
            background: '#141618',
            foreground: '#e7e9eb',
            cursor: '#efede8',
            cursorAccent: '#141618',
            selectionBackground: 'rgba(137, 174, 222, 0.30)',
            black: '#24272b',
            red: '#f08b82',
            green: '#7bca9c',
            yellow: '#e4bc72',
            blue: '#89add2',
            magenta: '#cfa2e6',
            cyan: '#7ac7d1',
            white: '#d9d8d4',
            brightBlack: '#767b82',
            brightRed: '#f5a8a1',
            brightGreen: '#99d9b4',
            brightYellow: '#edd093',
            brightBlue: '#a8c6e6',
            brightMagenta: '#dfbcef',
            brightCyan: '#9ad8e0',
            brightWhite: '#f5f4f1',
        };
    }
    return {
        background: '#f8f9fa',
        foreground: '#23272c',
        cursor: '#292825',
        cursorAccent: '#f8f9fa',
        selectionBackground: 'rgba(52, 93, 145, 0.20)',
        black: '#23272c',
        red: '#ae3933',
        green: '#286947',
        yellow: '#86580e',
        blue: '#285c99',
        magenta: '#7a457e',
        cyan: '#216773',
        white: '#d6d4ce',
        brightBlack: '#606772',
        brightRed: '#c64b44',
        brightGreen: '#338058',
        brightYellow: '#9f6b17',
        brightBlue: '#3970b2',
        brightMagenta: '#935898',
        brightCyan: '#2c808e',
        brightWhite: '#ffffff',
    };
}

export function toolBadgeText(toolKind: string | undefined): string {
    if (toolKind === 'codex') return 'Codex';
    if (toolKind === 'claude') return 'Claude';
    if (toolKind === 'agy') return 'Antigravity';
    return 'Shell';
}

export function pathBasename(dir: string | undefined): string {
    const clean = String(dir || '').replace(/\/+$/, '');
    if (!clean) return '/';
    const parts = clean.split('/');
    return parts[parts.length - 1] || clean;
}

export function shortenHomePath(dir: string | undefined): string {
    const raw = String(dir || '').trim();
    if (!raw) return '—';
    const replaced = raw.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
    return replaced || raw;
}

export function effectiveAgentState(s: TerminalSession): TerminalAgentState {
    const statusLower = String(s.status || '').trim().toLowerCase();
    const rawState = String(s.agent_state || '').trim().toLowerCase();
    if (statusLower === 'exited' || rawState === 'exited') return 'exited';
    if (rawState === 'blocked') return 'blocked';
    if (rawState === 'working') return 'working';
    if (rawState === 'done') return 'done';
    if (rawState === 'idle') return 'idle';
    return s.unread_since ? 'done' : 'idle';
}

export function agentStateLabel(state: TerminalAgentState): string {
    switch (state) {
        case 'blocked':
            return '待确认';
        case 'working':
            return '运行中';
        case 'done':
            return '已完成';
        case 'exited':
            return '已退出';
        case 'idle':
        default:
            return '空闲';
    }
}

export function agentStatePillText(state: TerminalAgentState): string {
    switch (state) {
        case 'blocked':
            return '待确认';
        case 'done':
            return '已完成';
        case 'working':
            return '运行中';
        case 'exited':
            return '已退出';
        case 'idle':
        default:
            return '';
    }
}

export function agentStatePriority(state: TerminalAgentState): number {
    switch (state) {
        case 'blocked':
            return 0;
        case 'done':
            return 1;
        case 'working':
            return 2;
        case 'idle':
            return 3;
        case 'exited':
        default:
            return 4;
    }
}

export function formatProxyBadge(
    s: TerminalSession,
    _compact = false,
    opts?: { isRemoteHost?: boolean }
): { text: string; mode: 'proxy' | 'direct'; title: string } {
    const directLabel = opts?.isRemoteHost ? '远端直连' : '本机直连';
    if (s.proxy_enabled) {
        const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : '';
        const text = region ? `${region} 固定出口` : '固定出口';
        const title = `当前会话已开启固定出口（AI 与研发白名单域名走固定出口），点击可切换为${directLabel}并重启`;
        return { text, mode: 'proxy', title };
    }
    return {
        text: directLabel,
        mode: 'direct',
        title: `当前会话为${directLabel}，点击可切换为固定出口并重启`,
    };
}

export function isTerminalProtocolReport(chunk: string): boolean {
    if (!chunk || chunk.charCodeAt(0) !== 0x1b) return false;
    if (chunk === '\x1b[I' || chunk === '\x1b[O' || chunk === '\x1b[0n') return true;
    if (/^\x1b\[<\d+;\d+;\d+[Mm]$/.test(chunk)) return true;
    if (/^\x1b\[[?>]?\d+(?:;\d+)*[Rc]$/.test(chunk)) return true;
    if (/^\x1b\[\??\d+(?:;\d+)*\$y$/.test(chunk)) return true;
    if (/^\x1b\](?:4|10|11|12);[^\x07\x1b]*(?:\x07|\x1b\\)$/.test(chunk)) return true;
    return false;
}

export function wsUrlForSession(id: string, ticket: string): string {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = window.MODELCAT_BASE_PATH || '';
    return `${proto}//${location.host}${basePath}/api/terminal/sessions/${encodeURIComponent(id)}/ws?ticket=${encodeURIComponent(ticket)}`;
}

const utf8Encoder = typeof TextEncoder === 'function' ? new TextEncoder() : null;

export function utf8ByteLength(str: string): number {
    return utf8Encoder ? utf8Encoder.encode(str).length : str.length;
}

export function readTerminalDefaultProxyPref(): boolean {
    try {
        const raw = (localStorage.getItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY) || '').trim().toLowerCase();
        if (raw === '1' || raw === 'true') return true;
        if (raw === '0' || raw === 'false') return false;
        const legacyUse = (localStorage.getItem(LEGACY_STORAGE_USE_FIXED_EGRESS_KEY) || '').trim().toLowerCase();
        if (legacyUse === '1' || legacyUse === 'true') return true;
        if (legacyUse === '0' || legacyUse === 'false') return false;
        const legacyEmb = (localStorage.getItem(LEGACY_STORAGE_EMBEDDED_PROXY_KEY) || '').trim().toLowerCase();
        return legacyEmb === '1' || legacyEmb === 'true';
    } catch {
        return false;
    }
}

export function writeTerminalDefaultProxyPref(enabled: boolean): void {
    try {
        localStorage.setItem(STORAGE_TERMINAL_DEFAULT_PROXY_KEY, enabled ? '1' : '0');
    } catch {
        // Ignore storage write failures
    }
}

export function isProxyStatusAvailable(status: TerminalProxyStatus | null): boolean {
    if (!status) return false;
    const available = Boolean(status.available || status.ready);
    const reason = String(status.egress_reason || '').trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
    return available && !hasPolicyBlock;
}

export function isProxyStatusRunning(status: TerminalProxyStatus | null): boolean {
    if (!status) return false;
    const reason = String(status.egress_reason || '').trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
    return status.running === true && !hasPolicyBlock;
}

export function isProxyUnavailableError(err: unknown): boolean {
    const info = asApiError(err);
    return info.code === 'proxy_unavailable' || Boolean(info.egress_reason);
}

export function parseOutputTimestampMs(s: TerminalSession): number {
    if (!s.last_output_at) return 0;
    const parsed = Date.parse(s.last_output_at);
    return Number.isFinite(parsed) ? parsed : 0;
}

export function isNonXtermEditableElement(el: Element | null): boolean {
    if (!el) return false;
    if (el.closest('.xterm')) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
        return true;
    }
    return Boolean(el instanceof HTMLElement && el.isContentEditable);
}

export function sessionPollSignature(s: TerminalSession): string {
    return [
        s.id,
        s.status ?? '',
        s.agent_state ?? '',
        s.last_line ?? '',
        s.exit_code ?? '',
        s.title ?? '',
        s.osc_title ?? '',
        s.unread_since ?? '',
        s.last_output_at ?? '',
        s.kitty_keyboard_active ? '1' : '0',
        s.proxy_enabled ? '1' : '0',
        s.proxy_region ?? '',
        s.proxy_tier ?? '',
    ].join('\u001f');
}
