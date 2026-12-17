import { compareModelsByPriority } from '../connections/helpers';
import type {
    AccountStats,
    ApiErrorLike,
    CliInstallSpec,
    EmbeddedProxyStatus,
    LauncherConnection,
    LauncherSnapshot,
    TerminalEntry,
    ToolId,
} from './types';

export const STORAGE_TOOL_KEY = 'modelcat.launcher.tool';
export const STORAGE_DIR_KEY = 'modelcat.launcher.projectDir';
export const STORAGE_RECENT_KEY = 'modelcat.launcher.recentDirs';
export const STORAGE_MODEL_PREFIX = 'modelcat.launcher.model.';
export const STORAGE_TERMINAL_DEFAULT_PROXY_KEY = 'modelcat.terminal.defaultProxy';
export const LEGACY_STORAGE_USE_FIXED_EGRESS_KEY = 'modelcat.launcher.useFixedEgress';
export const LEGACY_STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
export const STORAGE_SKIP_PERMISSIONS_KEY = 'modelcat.launcher.skipPermissions';
export const SKIP_PERMISSIONS_TITLE = '跳过工具权限确认，直接执行命令与文件修改（默认关闭）';
export const AUTO_MODEL_SENTINEL = '__auto__';
export const EMBEDDED_TERMINAL_ID = 'embedded';
export const EMBEDDED_TERMINAL_ENTRY: TerminalEntry = {
    id: EMBEDDED_TERMINAL_ID,
    name: '内置终端',
    available: true,
    embedded: true,
};
export const VALID_TOOLS: readonly ToolId[] = ['agy', 'codex', 'claude'];
export const CLI_TOOL_SPECS: Readonly<Record<ToolId, CliInstallSpec>> = {
    agy: {
        bin: 'agy',
        missingText: '本机未检测到 agy 命令，请先安装 Antigravity CLI 或改用其他客户端接入',
        installCommand: null,
        showClientConnect: true,
    },
    codex: {
        bin: 'codex',
        missingText: '本机未检测到 codex 命令',
        installCommand: 'npm i -g @openai/codex',
        showClientConnect: false,
    },
    claude: {
        bin: 'claude',
        missingText: '本机未检测到 claude 命令',
        installCommand: 'npm i -g @anthropic-ai/claude-code',
        showClientConnect: false,
    },
};

export function createEmptyAccountStats(): AccountStats {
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
        hasDirect: false,
    };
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

export function normalizeToolId(raw: unknown): ToolId | '' {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'claude_code') return 'claude';
    return (VALID_TOOLS as readonly string[]).includes(clean) ? (clean as ToolId) : '';
}

export function readStorage(key: string): string {
    try { return localStorage.getItem(key) || ''; } catch { return ''; }
}

export function writeStorage(key: string, value: string): void {
    try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
    } catch { /* Storage unavailable */ }
}

export function readTerminalDefaultProxyPref(): boolean {
    const raw = readStorage(STORAGE_TERMINAL_DEFAULT_PROXY_KEY).trim().toLowerCase();
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
    const legacyUse = readStorage(LEGACY_STORAGE_USE_FIXED_EGRESS_KEY).trim().toLowerCase();
    if (legacyUse === '1' || legacyUse === 'true') return true;
    if (legacyUse === '0' || legacyUse === 'false') return false;
    const legacyEmb = readStorage(LEGACY_STORAGE_EMBEDDED_PROXY_KEY).trim().toLowerCase();
    return legacyEmb === '1' || legacyEmb === 'true';
}

export function normalizeDirForStorage(raw: unknown): string {
    const clean = String(raw || '').trim();
    if (!clean) return '';
    if (clean === '/') return '/';
    const stripped = clean.replace(/\/+$/, '');
    return stripped || '/';
}

export function normalizeDirForMatch(value: unknown): string {
    const clean = String(value || '').trim();
    if (!clean) return '';
    return clean === '/' ? '/' : clean.replace(/\/+$/, '');
}

export function readRecentDirs(limit = 4): string[] {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_RECENT_KEY) || '[]');
        if (!Array.isArray(parsed)) return [];
        const seen = new Set<string>();
        const out: string[] = [];
        const maxItems = Math.max(1, limit);
        for (const item of parsed) {
            if (typeof item !== 'string') continue;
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

export function pathBasename(dir: string): string {
    const trimmed = dir.replace(/\/+$/, '');
    if (!trimmed) return '/';
    const parts = trimmed.split('/');
    return parts[parts.length - 1] || trimmed;
}

export function shellQuote(arg: unknown): string {
    return "'" + String(arg).replace(/'/g, "'\\''") + "'";
}

export function tomlEscapeBasic(value: unknown): string {
    return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function isPinnedClaudeModel(model: string): boolean {
    return model.startsWith('connection/')
        || model.startsWith('cat/')
        || model.startsWith('my/')
        || model.startsWith('pin/');
}

export function isValidScopeSegment(seg: string): boolean {
    return Boolean(seg)
        && seg.length <= 128
        && seg !== '.'
        && seg !== '..'
        && !seg.includes('..')
        && /^[A-Za-z0-9._-]+$/.test(seg);
}

export function isValidCatScopeSlug(seg: string): boolean {
    return isValidScopeSegment(seg)
        && !['my', 'cat', 'pin', 'pool', 'connection', 'models', 'v1', 'v1beta', 'r'].includes(seg);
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

export function isValidBareModel(bare: string): boolean {
    const clean = String(bare || '').trim();
    return Boolean(clean)
        && clean !== '.'
        && clean !== '..'
        && !clean.startsWith('/')
        && !clean.split('/').some(seg => !seg || seg === '.' || seg === '..');
}

export function isCatConn(conn: LauncherConnection | null | undefined): boolean {
    return conn?.protocol === 'cat_platform';
}

export function isOAuthConn(conn: LauncherConnection | null | undefined): boolean {
    return Boolean(
        conn?.oauth
        || conn?.protocol === 'antigravity'
        || conn?.source_kind === 'oauth_codex'
        || conn?.source_kind === 'oauth_antigravity'
        || conn?.source_kind === 'oauth_claude'
    );
}

export function isOfficialApiConn(conn: LauncherConnection | null | undefined): boolean {
    return !isOAuthConn(conn) && (
        conn?.source_kind === 'openai_api'
        || conn?.source_kind === 'anthropic_api'
        || conn?.source_kind === 'gemini_api'
    );
}

export function formatCatCompactMicrosPrice(
    micros: number | null | undefined,
    currency = 'USD'
): string | null {
    if (typeof micros !== 'number' || !Number.isFinite(micros) || micros < 0) return null;
    const cur = String(currency || 'USD').trim().toUpperCase();
    const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : '');
    const suffix = sym ? '' : (' ' + cur);
    const amount = micros / 1_000_000;
    if (amount === 0) return sym + '0' + suffix;
    const formatted = amount >= 1
        ? amount.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
        : amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
    return sym + formatted + suffix;
}

export function lookupReferenceReleaseDate(
    snapshot: LauncherSnapshot | null,
    ...candidates: Array<string | undefined | null>
): string {
    const prices = snapshot?.reference_prices?.prices;
    if (!prices) return '';
    for (const raw of candidates) {
        const trimmed = String(raw || '').trim();
        if (!trimmed) continue;
        const bare = trimmed.replace(/^(?:my|models)\//i, '');
        const direct = prices[trimmed]?.release_date || prices[bare]?.release_date;
        if (direct) return String(direct).trim();
    }
    return '';
}

export function compareByReleaseDateThenName(
    aName: string,
    aDate: string,
    bName: string,
    bDate: string
): number {
    return compareModelsByPriority(aName, aDate, bName, bDate);
}

export function isProxyStatusRunning(status: EmbeddedProxyStatus | null): boolean {
    if (!status) return false;
    const reason = String(status.egress_reason || '').trim().toLowerCase();
    const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
    return status.running === true && !hasPolicyBlock;
}

export function isProxyUnavailableApiError(error: unknown): boolean {
    const err = asApiError(error);
    return err.code === 'proxy_unavailable' || Boolean(err.egress_reason);
}

export const AGY_CUSTOM_MODEL_URI_PREFIX = 'gemini-api://modelcat/models/';

export function isAgyBuiltinGeminiModel(model: string): boolean {
    const m = model.trim();
    if (m.startsWith('gemini-4-neon') || m.startsWith('gemini-4-hydrogen')) {
        const suffix = m.startsWith('gemini-4-neon')
            ? m.slice('gemini-4-neon'.length)
            : m.slice('gemini-4-hydrogen'.length);
        return suffix === '' || suffix === '-low' || suffix === '-medium' || suffix === '-high' || suffix === '-xhigh';
    }
    for (const base of ['gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.7-flash', 'gemini-3.6-flash']) {
        if (m.startsWith(base)) {
            const suffix = m.slice(base.length);
            return suffix === '' || suffix === '-low' || suffix === '-medium' || suffix === '-high';
        }
    }
    if (m.startsWith('gemini-3.1-pro')) {
        const suffix = m.slice('gemini-3.1-pro'.length);
        return suffix === '' || suffix === '-low' || suffix === '-high';
    }
    return false;
}

function isSafeAgyModelSlug(slug: string): boolean {
    if (!slug) return false;
    if (/\s/.test(slug) || slug.includes('://')) return false;
    if (/[?#\\%:]/.test(slug)) return false;
    return !slug.split('/').some(seg => !seg || seg === '.' || seg === '..');
}

export function formatAgyCliModelArg(model: string): string {
    const trimmed = model.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith(AGY_CUSTOM_MODEL_URI_PREFIX)) {
        const rest = trimmed.slice(AGY_CUSTOM_MODEL_URI_PREFIX.length);
        return isSafeAgyModelSlug(rest) ? trimmed : '';
    }
    if (isAgyBuiltinGeminiModel(trimmed)) {
        return trimmed;
    }
    if (!isSafeAgyModelSlug(trimmed)) {
        return '';
    }
    return AGY_CUSTOM_MODEL_URI_PREFIX + trimmed;
}
