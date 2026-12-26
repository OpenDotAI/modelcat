import type {
    ApiCallFn,
    NotifyFn,
    XtermBufferLine,
    XtermLink,
    XtermLinkProvider,
    XtermTerminal,
} from '../../types';

export type PreviewFileKind = 'dir' | 'image' | 'markdown' | 'text' | 'binary';
export type PreviewBrowserTab = 'artifacts' | 'workspace';
export type SessionArtifactSource = 'pasted' | 'output';

export interface SessionArtifactItem {
    id: string;
    path: string;
    baseCwd: string | null;
    name: string;
    kind: PreviewFileKind;
    source: SessionArtifactSource;
    size?: number;
    width?: number;
    height?: number;
    previewBlob?: Blob;
    createdAt: number;
}

export interface OpenFilePreviewOptions {
    sessionId?: string | null;
    returnTab?: PreviewBrowserTab;
    recordArtifact?: boolean;
}

export interface TerminalFileEntry {
    name: string;
    path: string;
    kind: PreviewFileKind;
    ext: string;
    size: number;
    modified_ms: number;
}

export interface TerminalFilesListResponse {
    dir: string;
    parent: string | null;
    entries: TerminalFileEntry[];
}

export interface TerminalFileJsonResponse {
    path: string;
    name: string;
    kind: 'markdown' | 'text' | 'binary';
    size: number;
    truncated: boolean;
    content: string | null;
    lang?: string | null;
}

export interface TerminalClipboardImageResponse {
    path: string;
    name: string;
    size: number;
    mime: string;
}

export interface TerminalFileStatItem {
    input: string;
    path: string;
    name: string;
    size: number;
    is_image: boolean;
}

export interface TerminalFilesStatResponse {
    existing?: TerminalFileStatItem[];
}

export interface ServerSessionArtifactRecord {
    path: string;
    name?: string;
    base_cwd?: string | null;
    source?: string;
    kind?: string;
}

export interface TerminalSessionArtifactsResponse {
    session_id?: string;
    cwd?: string | null;
    artifacts?: ServerSessionArtifactRecord[];
}

export type LoadedPreviewPayload =
    | {
        mode: 'image';
        path: string;
        name: string;
        size: number;
        mime: string;
        blob: Blob;
    }
    | {
        mode: 'json';
        data: TerminalFileJsonResponse;
    };

export interface TerminalPreviewHost {
    root: HTMLElement;
    workspaceBodyEl: HTMLElement;
    stageEl: HTMLElement;
    toggleBtn: HTMLButtonElement | null;
    getApi: () => ApiCallFn | null;
    notify: NotifyFn;
    isPageVisible: () => boolean;
    isRemoteMode: () => boolean;
    isQuickLaunchOpen: () => boolean;
    isSlotDragging: () => boolean;
    hasSessions: () => boolean;
    getFocusedSessionId: () => string | null;
    getFocusedSessionCwd: () => string | null;
    getFocusedSessionHostId?: () => string;
    getSessionHostId?: (sessionId: string | null) => string;
    getRemoteSessionId?: (sessionId: string | null) => string | null;
    getHostLabel?: (hostId: string) => string;
    getCompactHostLabel?: (hostId: string) => string;
    getHostBadgeTitle?: (hostId: string) => string;
    isMultiHost?: () => boolean;
    apiPathForHost?: (hostId: string, path: string) => string;
    focusSlotElement: (target: EventTarget | null) => void;
    insertInputToFocused: (data: string) => boolean;
    pasteTextToFocused?: (data: string) => boolean;
    focusActiveTerminal: () => void;
    scrollFocusedToBottom: () => void;
    onDrawerGeometryStart: (pinBottom?: boolean) => void;
    onDrawerGeometryChange: (forceResize: boolean, pinBottom?: boolean) => void;
    isNativeRendererActive?: () => boolean;
    showNativePastePeek?: (payload: {
        peekId: number;
        sessionId: string | null;
        imageBase64: string;
        title: string;
        meta: string;
        isDark: boolean;
    }) => boolean;
    dismissNativePastePeek?: (sessionId?: string | null) => void;
}

export interface TerminalPreviewController {
    isOpen: () => boolean;
    isLightboxOpen: () => boolean;
    closeLightbox: (restoreFocus?: boolean) => boolean;
    zoomLightbox: (mode: 'in' | 'out' | 'reset') => boolean;
    isFullscreenOpen?: () => boolean;
    closeFullscreen?: (restoreFocus?: boolean) => boolean;
    isFindOpen?: () => boolean;
    closeFind?: (restoreFocus?: boolean) => boolean;
    openFind?: () => void;
    open: (opts?: { forceRefresh?: boolean }) => void;
    close: (restoreFocus?: boolean) => void;
    toggle: () => void;
    openFilePath: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) => Promise<void>;
    onFocusedSessionChanged: (sessionId: string | null, cwd: string | null) => void;
    onHostsUpdated?: () => void;
    onSessionClosed: (sessionId: string) => void;
    recordTerminalOutputLine: (sessionId: string, strippedLine: string, cwd: string | null) => void;
    onNativeSessionActivity?: (sessionId?: string | null) => void;
    syncRemoteMode: (isRemote: boolean) => void;
    syncHasSessions: (hasSessions: boolean) => void;
    onWorkspaceHide: () => void;
    handleClipboardImageFile: (file: File, opts?: { sessionId?: string | null }) => Promise<void>;
    handleNativePastePeekAction?: (action: string, sessionId?: string | null, peekId?: number) => void;
}

export interface DetectedPathMatch {
    index: number;
    length: number;
    path: string;
}

export const STORAGE_PREVIEW_WIDTH_KEY = 'modelcat.terminal.previewWidth';
export const MIN_PREVIEW_WIDTH_PX = 280;
export const MAX_PREVIEW_WIDTH_PX = 920;
export const MIN_STAGE_WIDTH_PX = 240;
export const MAX_CLIPBOARD_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_ARTIFACTS_PER_SESSION = 50;
export const MAX_PATH_SCAN_LINE_LEN = 512;
export const ARTIFACT_STAT_DEBOUNCE_MS = 300;
export const ARTIFACT_STAT_MAX_BATCH = 32;

const PREVIEWABLE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico',
    'md', 'mdx',
    'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml',
    'rs', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'go', 'py', 'sh', 'bash', 'zsh', 'css', 'scss', 'html', 'htm',
    'csv', 'tsv', 'diff', 'patch', 'xml', 'sql',
    'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'swift', 'rb', 'php', 'lua',
    'ini', 'cfg', 'conf', 'env', 'lock', 'proto', 'graphql', 'vue', 'svelte',
    'pdf',
]);

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico']);

const ABSOLUTE_PATH_PREFIXES = [
    '/Users/',
    '/Volumes/',
    '/tmp/',
    '/var/',
    '/private/',
    '/opt/',
    '/etc/',
    '/home/',
    '/root/',
    '~/',
];

export function formatFileSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.floor(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function shellEscapePath(rawPath: string): string {
    if (!rawPath) return "''";
    if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(rawPath)) {
        return rawPath;
    }
    return `'${rawPath.replace(/'/g, `'\\''`)}'`;
}

export function basenameOf(rawPath: string): string {
    const clean = rawPath.replace(/\/+$/, '');
    if (!clean) return '/';
    const idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(idx + 1) || '/' : clean;
}

export function dirnameOf(rawPath: string): string {
    const clean = rawPath.replace(/\/+$/, '');
    const idx = clean.lastIndexOf('/');
    if (idx <= 0) return '/';
    return clean.slice(0, idx);
}

export function extensionOf(name: string): string {
    const base = basenameOf(name);
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
}

export function kindForPath(rawPath: string): PreviewFileKind {
    const ext = extensionOf(rawPath);
    if (IMAGE_EXTENSIONS.has(ext)) return 'image';
    if (ext === 'md' || ext === 'mdx') return 'markdown';
    if (ext === 'pdf') return 'binary';
    if (ext && PREVIEWABLE_EXTENSIONS.has(ext)) return 'text';
    return 'binary';
}

export function iconNameForKind(kind: PreviewFileKind): string {
    if (kind === 'dir') return 'folder';
    if (kind === 'image') return 'image';
    if (kind === 'markdown') return 'draft';
    if (kind === 'text') return 'log';
    return 'file';
}

export function isClipboardImagePath(rawPath: string): boolean {
    return /(?:^|\/)clipboard-images\//i.test(rawPath);
}

export function normalizePosixPath(rawPath: string): string {
    const isAbs = rawPath.startsWith('/');
    const parts = rawPath.split('/');
    const stack: string[] = [];
    for (const part of parts) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (stack.length > 0 && stack[stack.length - 1] !== '..') {
                stack.pop();
            } else if (!isAbs) {
                stack.push('..');
            }
        } else {
            stack.push(part);
        }
    }
    if (isAbs) {
        return '/' + stack.join('/');
    }
    return stack.join('/');
}

export function resolveArtifactPath(rawPath: string, cwd: string | null): string {
    const trimmed = rawPath.trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/')) {
        return normalizePosixPath(trimmed);
    }
    if (trimmed.startsWith('~/')) {
        const rest = normalizePosixPath(trimmed.slice(2));
        return rest ? `~/${rest}` : '~/';
    }
    if (cwd && cwd.startsWith('/')) {
        const base = cwd.replace(/\/+$/, '');
        return normalizePosixPath(`${base}/${trimmed}`);
    }
    return normalizePosixPath(trimmed);
}

export function shortenHomeForDisplay(rawPath: string): string {
    const clean = rawPath.trim();
    if (!clean) return '';
    return clean.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

export function formatArtifactLocation(item: SessionArtifactItem, focusedCwd: string | null): string {
    if (item.source === 'pasted' || isClipboardImagePath(item.path)) {
        return '';
    }
    const cleanPath = item.path.replace(/\/+$/, '');
    const cleanCwd = (focusedCwd || item.baseCwd || '').replace(/\/+$/, '');
    if (cleanCwd && cleanPath.startsWith(`${cleanCwd}/`)) {
        const rel = cleanPath.slice(cleanCwd.length + 1);
        if (!rel.includes('/')) {
            return '当前目录';
        }
        return rel;
    }
    return shortenHomeForDisplay(cleanPath);
}

const ANSI_OSC_RE = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g;
const ANSI_CSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SINGLE_RE = /\x1b[@-Z\\-_]/g;
const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

export function stripAnsiForPathScan(raw: string): string {
    if (!raw) return '';
    return raw
        .replace(ANSI_OSC_RE, '')
        .replace(ANSI_CSI_RE, '')
        .replace(ANSI_SINGLE_RE, '')
        .replace(CONTROL_CHARS_RE, '');
}

export function isNoisyOutputArtifactPath(cleaned: string): boolean {
    if (!cleaned) return true;
    if (/(?:^|\/)(?:\.git|node_modules)\//i.test(cleaned)) return true;
    if (/(?:^|\/)target\/(?:debug|release)\//i.test(cleaned)) return true;
    const base = basenameOf(cleaned);
    if (/^\d+(?:\.\d+)+\.[A-Za-z0-9]+$/.test(base)) return true;
    return false;
}

export function errorMessageOf(err: unknown): string {
    if (err && typeof err === 'object' && 'message' in err) {
        const msg = (err as { message?: unknown }).message;
        if (typeof msg === 'string' && msg.trim()) return msg;
    }
    return String(err);
}

export function isAbortError(err: unknown): boolean {
    return Boolean(
        err
        && typeof err === 'object'
        && 'name' in err
        && (err as { name?: unknown }).name === 'AbortError'
    );
}

function stripColonLocationSuffix(rawPath: string): string {
    const trimmed = String(rawPath || '').trim();
    if (!trimmed) return '';
    const lastSlash = trimmed.lastIndexOf('/');
    const dirPart = lastSlash >= 0 ? trimmed.slice(0, lastSlash + 1) : '';
    let base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
    // Strip trailing :line, :line:col, :line-end, :line:col-end:col, :line:col-end, :line-end:col
    base = base.replace(/^(.+?):\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, '$1');
    return dirPart + base;
}

export function stripFileLocationSuffix(rawPath: string): string {
    const trimmed = String(rawPath || '').trim();
    if (!trimmed) return '';
    const lastSlash = trimmed.lastIndexOf('/');
    const dirPart = lastSlash >= 0 ? trimmed.slice(0, lastSlash + 1) : '';
    let base = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
    // Strip trailing line/column anchor after filename only (never touching directory names like /issue#42/shot.png)
    // Supports #L35, #L35-L56, #L35C1, #L35C1-L56C20, #L35:10, #L35:10-L56:20, #35, #35-56 (leaves prose anchors like #overview intact)
    base = base.replace(/^(.+?)#(?:[Ll]\d+(?:[Cc:]\d+)?(?:-[Ll]?\d+(?:[Cc:]\d+)?)?|\d+(?:-\d+)?)$/, '$1');
    return stripColonLocationSuffix(dirPart + base);
}

export function sanitizePreviewFilePath(rawPath: string): string {
    const trimmed = String(rawPath || '').trim();
    if (!trimmed) return '';
    if (/^file:\/\//i.test(trimmed)) {
        const decoded = decodeLocalFileUri(trimmed);
        if (decoded) return decoded;
    }
    return stripFileLocationSuffix(trimmed);
}

function stripTrailingPunctuationAndLocation(token: string): string {
    const clean = token.replace(/[.,;:!?)\]}'"`>\u3001\u3002\uff0c\uff1b\uff09\u3011\u300b]+$/g, '');
    return stripFileLocationSuffix(clean);
}

function isPreviewablePathCandidate(rawToken: string, textBefore: string): string | null {
    if (!rawToken || rawToken.includes('://')) return null;
    if (/[A-Za-z0-9_@:]$/.test(textBefore)) return null;
    if (/https?:\/\/[^\s]*$/i.test(textBefore)) return null;

    const cleaned = stripTrailingPunctuationAndLocation(rawToken);
    if (!cleaned || cleaned.length < 3 || cleaned.length > 512) return null;

    const ext = extensionOf(cleaned);
    if (!ext || !PREVIEWABLE_EXTENSIONS.has(ext)) return null;

    const hasAbsPrefix = ABSOLUTE_PATH_PREFIXES.some(prefix => cleaned.startsWith(prefix));
    const isRelPrefix = cleaned.startsWith('./') || cleaned.startsWith('../');
    const hasSlash = cleaned.includes('/');

    if (hasAbsPrefix || isRelPrefix) {
        return cleaned;
    }
    if (hasSlash) {
        // Avoid matching version/date-like strings or protocol fragments
        if (/^\d+\/\d+/.test(cleaned)) return null;
        return cleaned;
    }
    // Bare filename like screenshot.png, README.md, config.json, server.log
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*\.[A-Za-z0-9]{1,10}$/.test(cleaned)) {
        return cleaned;
    }
    return null;
}

export function decodeLocalFileUri(rawUri: string): string | null {
    const trimmed = String(rawUri || '').trim();
    if (!/^file:\/\//i.test(trimmed)) return null;
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'file:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (host !== '' && host !== 'localhost') return null;
    if (!parsed.pathname || !parsed.pathname.startsWith('/')) return null;

    let decoded: string;
    try {
        decoded = decodeURIComponent(parsed.pathname);
    } catch {
        return null;
    }
    if (!decoded || decoded.includes('\0') || !decoded.startsWith('/')) {
        return null;
    }
    // URL.pathname already excluded real `#fragment` and `?query`; only strip `:line[:col]`
    // after percent-decoding so percent-encoded literal `#42` (e.g. `ticket%2342`) stays intact.
    decoded = stripColonLocationSuffix(decoded);
    const normalized = normalizePosixPath(decoded);
    if (!normalized || normalized === '/') return null;
    return normalized;
}

const SPACED_QUOTED_PATH_RE = /(["'])((?:\/(?:Users|Volumes|tmp|var|private|opt|etc|home|root)\/|~\/)[^"'\r\n\x00-\x1f]{2,510}?)\1/g;
const SPACED_VOLUME_PATH_RE = /\/Volumes\/[A-Z0-9\u4e00-\u9fff][A-Za-z0-9._+-]*(?: [A-Z0-9\u4e00-\u9fff][A-Za-z0-9._+-]*){1,3}\/[^\s"'`<>()[\]{}|,;\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g;

export function detectTerminalFilePaths(lineText: string): DetectedPathMatch[] {
    if (!lineText) return [];
    const scanText = lineText.length > MAX_PATH_SCAN_LINE_LEN
        ? lineText.slice(0, MAX_PATH_SCAN_LINE_LEN)
        : lineText;
    const matches: DetectedPathMatch[] = [];
    const occupiedRanges: Array<[number, number]> = [];
    const overlapsOccupied = (start: number, end: number): boolean =>
        occupiedRanges.some(([s, e]) => start < e && s < end);

    // 1a. Quoted absolute paths containing spaces (e.g. "/Volumes/Lexar SSD/Dev/file.rs")
    SPACED_QUOTED_PATH_RE.lastIndex = 0;
    let qm: RegExpExecArray | null;
    while ((qm = SPACED_QUOTED_PATH_RE.exec(scanText)) !== null) {
        const inner = qm[2];
        if (!inner || !inner.includes(' ') || !inner.includes('.') || inner.includes('://')) continue;
        const cleaned = stripTrailingPunctuationAndLocation(inner);
        const ext = extensionOf(cleaned);
        if (!cleaned || !ext || !PREVIEWABLE_EXTENSIONS.has(ext)) continue;
        const start = qm.index + 1;
        const end = start + cleaned.length;
        if (overlapsOccupied(start, end)) continue;
        occupiedRanges.push([start, end]);
        matches.push({ index: start, length: cleaned.length, path: cleaned });
    }

    // 1b. Unquoted macOS /Volumes/<TitleCase Volume Name>/... paths (e.g. /Volumes/Lexar SSD/Dev/file.rs)
    SPACED_VOLUME_PATH_RE.lastIndex = 0;
    let vm: RegExpExecArray | null;
    while ((vm = SPACED_VOLUME_PATH_RE.exec(scanText)) !== null) {
        const raw = vm[0];
        if (!raw || !raw.includes('.')) continue;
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

    // 2. Linear O(N) delimiter tokenization avoids catastrophic backtracking on long output lines
    // and skips full http(s):// URL tokens cleanly so web links are never hijacked as file paths.
    const chunkRe = /[^\s"'`<>()[\]{}|,;\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g;
    let cm: RegExpExecArray | null;
    while ((cm = chunkRe.exec(scanText)) !== null) {
        const rawToken = cm[0];
        if (!rawToken) continue;
        if (/^file:\/\//i.test(rawToken)) {
            const stripped = rawToken.replace(/[.,;:!?)\]}'"`>]+$/g, '');
            const decoded = decodeLocalFileUri(stripped);
            if (decoded && !overlapsOccupied(cm.index, cm.index + stripped.length)) {
                matches.push({
                    index: cm.index,
                    length: stripped.length,
                    path: decoded,
                });
            }
            continue;
        }
        if (rawToken.includes('://') || !rawToken.includes('.')) continue;

        let startOffset = 0;
        const eqIdx = rawToken.lastIndexOf('=');
        if (eqIdx >= 0 && eqIdx + 1 < rawToken.length) {
            startOffset = eqIdx + 1;
        }
        while (startOffset < rawToken.length && ':='.includes(rawToken[startOffset])) {
            startOffset += 1;
        }
        const candidate = startOffset > 0 ? rawToken.slice(startOffset) : rawToken;
        if (candidate.length < 3 || candidate.length > 512 || !candidate.includes('.')) continue;

        const index = cm.index + startOffset;
        if (overlapsOccupied(index, index + candidate.length)) continue;
        const before = scanText.slice(Math.max(0, index - 24), index);
        const path = isPreviewablePathCandidate(candidate, before);
        if (!path) continue;
        if (overlapsOccupied(index, index + path.length)) continue;
        matches.push({
            index,
            length: path.length,
            path,
        });
    }
    matches.sort((a, b) => a.index - b.index);
    return matches;
}

function translateWrappedLine(
    active: NonNullable<XtermTerminal['buffer']>['active'],
    lineIdx: number,
    isFinal: boolean
): string {
    const line = active.getLine(lineIdx);
    if (!line) return '';
    if (isFinal) return line.translateToString(true);
    const nextLine = active.getLine(lineIdx + 1);
    if (nextLine?.isWrapped && line.length > 0) {
        const cell = active.getNullCell();
        line.getCell(line.length - 1, cell);
        if (cell.getChars() === '') {
            nextLine.getCell(0, cell);
            if (cell.getWidth() === 2) {
                return line.translateToString(false, 0, line.length - 1);
            }
        }
    }
    return line.translateToString(false);
}

function getWindowedBufferLines(
    term: XtermTerminal,
    zeroBasedLine: number
): { lines: string[]; startLine: number } {
    const active = term.buffer?.active;
    if (!active) return { lines: [], startLine: zeroBasedLine };
    const current: XtermBufferLine | undefined = active.getLine(zeroBasedLine);
    if (!current) return { lines: [], startLine: zeroBasedLine };

    const lines: string[] = [];
    let startLine = zeroBasedLine;
    const nextAfterCurrent = active.getLine(zeroBasedLine + 1);
    const currentHasWrappedNext = Boolean(nextAfterCurrent?.isWrapped);
    const currentText = translateWrappedLine(active, zeroBasedLine, !currentHasWrappedNext);

    if (current.isWrapped && currentText[0] !== ' ') {
        let up = zeroBasedLine;
        let budget = 0;
        let prev: XtermBufferLine | undefined;
        while ((prev = active.getLine(--up)) && budget < 2048) {
            const s = translateWrappedLine(active, up, false);
            budget += s.length;
            lines.push(s);
            startLine = up;
            if (!prev.isWrapped || s.includes(' ')) break;
        }
        lines.reverse();
    }

    lines.push(currentText);
    let down = zeroBasedLine + 1;
    let budget = 0;
    let next: XtermBufferLine | undefined = active.getLine(down);
    while (next && next.isWrapped && budget < 2048) {
        const nextAfter = active.getLine(down + 1);
        const isFinal = !(nextAfter && nextAfter.isWrapped);
        const s = translateWrappedLine(active, down, isFinal);
        budget += s.length;
        lines.push(s);
        if (s.includes(' ')) break;
        down += 1;
        next = nextAfter;
    }

    return { lines, startLine };
}

function mapStringIndexToBufferPos(
    term: XtermTerminal,
    startLine: number,
    startCol: number,
    offset: number,
    wrapAtLineEnd = false
): [number, number] {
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
                if (x === line.length - 1 && chars === '') {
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
                        if (cell.getChars() === '') {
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

interface XtermCoreOscCell {
    hasExtendedAttrs?(): boolean;
    extended?: { urlId?: number };
    getChars?(): string;
    getWidth?(): number;
}

interface XtermCoreOscLine {
    readonly length?: number;
    getTrimmedLength?(): number;
    loadCell?(x: number, cell: XtermCoreOscCell): void;
}

interface XtermCoreOscAccess {
    _bufferService?: {
        buffer?: {
            lines?: { get?(index: number): XtermCoreOscLine | undefined };
        };
    };
    _oscLinkService?: {
        getLinkData?(linkId: number): { uri?: string } | undefined;
    };
}

interface Osc8LinkSpan {
    startLine: number;
    startCol: number;
    endLine: number;
    endCol: number;
    urlId: number;
    uri: string;
}

function compareBufferPos(lineA: number, colA: number, lineB: number, colB: number): number {
    return lineA !== lineB ? lineA - lineB : colA - colB;
}

function rangesOverlap(
    aStartLine: number,
    aStartCol: number,
    aEndLine: number,
    aEndCol: number,
    bStartLine: number,
    bStartCol: number,
    bEndLine: number,
    bEndCol: number
): boolean {
    return (
        compareBufferPos(aStartLine, aStartCol, bEndLine, bEndCol) <= 0
        && compareBufferPos(bStartLine, bStartCol, aEndLine, aEndCol) <= 0
    );
}

function collectOsc8SpansInWrappedGroup(
    term: XtermTerminal,
    zeroBasedLine: number
): Osc8LinkSpan[] {
    const active = term.buffer?.active;
    if (!active || !active.getLine(zeroBasedLine)) return [];
    const core = (term as unknown as { _core?: XtermCoreOscAccess })._core;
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

    // Always allocate fresh CellData via the public buffer API (`active.getNullCell()`).
    // Never call internal `rawBuf.getNullCell()` which mutates xterm's `_nullCell` singleton.
    const cell = active.getNullCell() as unknown as XtermCoreOscCell;
    const peekCell = active.getNullCell() as unknown as XtermCoreOscCell;
    const spans: Osc8LinkSpan[] = [];
    let current: {
        urlId: number;
        startLine: number;
        startCol: number;
        endLine: number;
        endCol: number;
    } | null = null;

    const flushCurrent = (): void => {
        if (!current) return;
        const uri = oscLinkService.getLinkData?.(current.urlId)?.uri?.trim() || '';
        spans.push({
            startLine: current.startLine,
            startCol: current.startCol,
            endLine: current.endLine,
            endCol: current.endCol,
            urlId: current.urlId,
            uri,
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
        const maxCol = isWrappedToNext
            ? pubLine.length
            : Math.min(pubLine.length, rawLine.getTrimmedLength?.() ?? pubLine.length);

        for (let col = 0; col < maxCol; col++) {
            rawLine.loadCell(col, cell);
            if (isWrappedToNext && col === pubLine.length - 1 && cell.getChars?.() === '') {
                const nextRawLine = rawLines.get(lineIdx + 1);
                if (nextRawLine?.loadCell) {
                    nextRawLine.loadCell(0, peekCell);
                    if (peekCell.getWidth?.() === 2) {
                        continue;
                    }
                }
            }
            const urlId = cell.hasExtendedAttrs?.() ? (cell.extended?.urlId ?? 0) : 0;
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
                        endCol: cellEndCol,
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

export function createTerminalFileLinkProvider(
    term: XtermTerminal,
    onActivatePath: (path: string) => void
): XtermLinkProvider {
    return {
        provideLinks(bufferLineNumber: number, callback: (links: XtermLink[] | undefined) => void): void {
            const zeroBasedLine = bufferLineNumber - 1;
            const links: XtermLink[] = [];
            const oscSpans = collectOsc8SpansInWrappedGroup(term, zeroBasedLine);
            for (const span of oscSpans) {
                if (span.startLine > zeroBasedLine || span.endLine < zeroBasedLine) continue;
                const decodedPath = decodeLocalFileUri(span.uri);
                if (!decodedPath) continue;
                links.push({
                    range: {
                        start: { x: span.startCol + 1, y: span.startLine + 1 },
                        end: { x: span.endCol + 1, y: span.endLine + 1 },
                    },
                    text: decodedPath,
                    activate(_event: MouseEvent, text: string): void {
                        onActivatePath(text || decodedPath);
                    },
                });
            }

            const { lines, startLine } = getWindowedBufferLines(term, zeroBasedLine);
            if (lines.length) {
                const joined = lines.join('');
                const found = detectTerminalFilePaths(joined);
                for (const item of found) {
                    const [sLine, sCol] = mapStringIndexToBufferPos(term, startLine, 0, item.index, true);
                    const [eLine, eCol] = mapStringIndexToBufferPos(term, sLine, sCol, item.length, false);
                    if (sLine < 0 || sCol < 0 || eLine < 0 || eCol <= 0) continue;
                    const overlapsOsc = oscSpans.some(span =>
                        rangesOverlap(sLine, sCol, eLine, eCol - 1, span.startLine, span.startCol, span.endLine, span.endCol)
                    );
                    if (overlapsOsc) continue;
                    links.push({
                        range: {
                            start: { x: sCol + 1, y: sLine + 1 },
                            end: { x: eCol, y: eLine + 1 },
                        },
                        text: item.path,
                        activate(_event: MouseEvent, text: string): void {
                            onActivatePath(text || item.path);
                        },
                    });
                }
            }
            callback(links.length ? links : undefined);
        },
    };
}

export function hasImageExtension(nameOrPath: string): boolean {
    const trimmed = nameOrPath.trim().replace(/^['"]|['"]$/g, '');
    if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return false;
    const isUrl = /^(?:https?|file):\/\//i.test(trimmed);
    const candidate = isUrl ? (trimmed.split(/[?#]/, 1)[0] || '') : trimmed;
    const ext = extensionOf(candidate);
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
}

export function isSingleHttpUrl(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed || /\s/.test(trimmed)) return false;
    return /^https?:\/\/[^\s]+$/i.test(trimmed);
}

export function isNonImageFileEntry(file: File): boolean {
    const type = (file.type || '').trim().toLowerCase();
    if (type && !type.startsWith('image/')) {
        return true;
    }
    const name = (file.name || '').trim();
    if (name) {
        const ext = extensionOf(name);
        if (ext && !IMAGE_EXTENSIONS.has(ext)) {
            return true;
        }
    }
    return false;
}

export function isImageFileCandidate(file: File): boolean {
    if (isNonImageFileEntry(file)) {
        return false;
    }
    if (file.type && file.type.toLowerCase().startsWith('image/')) {
        return true;
    }
    const ext = extensionOf(file.name || '');
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
}

export function extractClipboardImageFile(clipboardData: DataTransfer | null): File | null {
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

    let imageFile: File | null = null;
    const items = clipboardData.items;
    if (items && items.length > 0) {
        for (let i = 0; i < items.length; i++) {
            const item = items[i];
            if (!item || item.kind !== 'file') continue;
            const itemType = (item.type || '').trim().toLowerCase();
            const candidate = item.getAsFile();
            if (!candidate) continue;
            if (isNonImageFileEntry(candidate)) {
                return null;
            }
            if (!imageFile && (itemType.startsWith('image/') || isImageFileCandidate(candidate))) {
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

    const plainText = (clipboardData.getData('text/plain') || '').trim();
    if (plainText) {
        // Guard against macOS Finder non-image file copies (e.g. notes.pdf, archive.zip, README.md)
        // and rich-text copies where the OS synthesizes a file-icon PNG alongside text/plain.
        // Allow image filenames (Finder image copies) and single http(s):// image URLs
        // (browser/chat Copy Image populating both image/* and the source URL).
        if (!hasImageExtension(plainText) && !isSingleHttpUrl(plainText)) {
            return null;
        }
        if (imageFile.name && !hasImageExtension(imageFile.name)) {
            return null;
        }
    }

    return imageFile;
}

export function copyTextFallback(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
        return navigator.clipboard.writeText(text);
    }
    return new Promise((resolve, reject) => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        document.body.append(ta);
        ta.select();
        try {
            const ok = document.execCommand('copy');
            ta.remove();
            if (ok) resolve();
            else reject(new Error('复制失败'));
        } catch (err) {
            ta.remove();
            reject(err);
        }
    });
}
