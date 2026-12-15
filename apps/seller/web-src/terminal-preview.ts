import type {
    ApiCallFn,
    NotifyFn,
    XtermBufferLine,
    XtermLink,
    XtermLinkProvider,
    XtermTerminal,
} from './types';
import {
    detectRichPreviewKind,
    renderHtmlRichPreview,
    renderJsonRichPreview,
} from './terminal-rich-preview';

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

interface TerminalFilesListResponse {
    dir: string;
    parent: string | null;
    entries: TerminalFileEntry[];
}

interface TerminalFileJsonResponse {
    path: string;
    name: string;
    kind: 'markdown' | 'text' | 'binary';
    size: number;
    truncated: boolean;
    content: string | null;
}

interface TerminalClipboardImageResponse {
    path: string;
    name: string;
    size: number;
    mime: string;
}

interface TerminalFileStatItem {
    input: string;
    path: string;
    name: string;
    size: number;
    is_image: boolean;
}

interface TerminalFilesStatResponse {
    existing?: TerminalFileStatItem[];
}

type LoadedPreviewPayload =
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
    focusSlotElement: (target: EventTarget | null) => void;
    insertInputToFocused: (data: string) => boolean;
    focusActiveTerminal: () => void;
    scrollFocusedToBottom: () => void;
    onDrawerGeometryStart: (pinBottom?: boolean) => void;
    onDrawerGeometryChange: (forceResize: boolean, pinBottom?: boolean) => void;
}

export interface TerminalPreviewController {
    isOpen: () => boolean;
    isLightboxOpen: () => boolean;
    closeLightbox: (restoreFocus?: boolean) => boolean;
    zoomLightbox: (mode: 'in' | 'out' | 'reset') => boolean;
    open: (opts?: { forceRefresh?: boolean }) => void;
    close: (restoreFocus?: boolean) => void;
    toggle: () => void;
    openFilePath: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) => Promise<void>;
    onFocusedSessionChanged: (sessionId: string | null, cwd: string | null) => void;
    onSessionClosed: (sessionId: string) => void;
    recordTerminalOutputLine: (sessionId: string, strippedLine: string, cwd: string | null) => void;
    syncRemoteMode: (isRemote: boolean) => void;
    syncHasSessions: (hasSessions: boolean) => void;
    onWorkspaceHide: () => void;
    handleClipboardImageFile: (file: File) => Promise<void>;
}

const STORAGE_PREVIEW_WIDTH_KEY = 'modelcat.terminal.previewWidth';
const MIN_PREVIEW_WIDTH_PX = 280;
const MAX_PREVIEW_WIDTH_PX = 920;
const MIN_STAGE_WIDTH_PX = 240;
const LIGHTBOX_MIN_SCALE = 0.1;
const LIGHTBOX_MAX_SCALE = 4.0;
const LIGHTBOX_ZOOM_STOPS = [0.1, 0.15, 0.25, 0.33, 0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4] as const;
const MAX_CLIPBOARD_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_ARTIFACTS_PER_SESSION = 50;
const DRAWER_TRANSITION_FALLBACK_MS = 220;
const MAX_PATH_SCAN_LINE_LEN = 512;
const ARTIFACT_STAT_DEBOUNCE_MS = 300;
const ARTIFACT_STAT_MAX_BATCH = 32;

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

function basenameOf(rawPath: string): string {
    const clean = rawPath.replace(/\/+$/, '');
    if (!clean) return '/';
    const idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(idx + 1) || '/' : clean;
}

function dirnameOf(rawPath: string): string {
    const clean = rawPath.replace(/\/+$/, '');
    const idx = clean.lastIndexOf('/');
    if (idx <= 0) return '/';
    return clean.slice(0, idx);
}

function extensionOf(name: string): string {
    const base = basenameOf(name);
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
}

function kindForPath(rawPath: string): PreviewFileKind {
    const ext = extensionOf(rawPath);
    if (IMAGE_EXTENSIONS.has(ext)) return 'image';
    if (ext === 'md' || ext === 'mdx') return 'markdown';
    if (ext === 'pdf') return 'binary';
    if (ext && PREVIEWABLE_EXTENSIONS.has(ext)) return 'text';
    return 'binary';
}

function isClipboardImagePath(rawPath: string): boolean {
    return /(?:^|\/)clipboard-images\//i.test(rawPath);
}

function normalizePosixPath(rawPath: string): string {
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

function resolveArtifactPath(rawPath: string, cwd: string | null): string {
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

function shortenHomeForDisplay(rawPath: string): string {
    const clean = rawPath.trim();
    if (!clean) return '';
    return clean.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
}

function formatArtifactLocation(item: SessionArtifactItem, focusedCwd: string | null): string {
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

function isNoisyOutputArtifactPath(cleaned: string): boolean {
    if (!cleaned) return true;
    if (/(?:^|\/)(?:\.git|node_modules)\//i.test(cleaned)) return true;
    if (/(?:^|\/)target\/(?:debug|release)\//i.test(cleaned)) return true;
    const base = basenameOf(cleaned);
    if (/^\d+(?:\.\d+)+\.[A-Za-z0-9]+$/.test(base)) return true;
    return false;
}

function errorMessageOf(err: unknown): string {
    if (err && typeof err === 'object' && 'message' in err) {
        const msg = (err as { message?: unknown }).message;
        if (typeof msg === 'string' && msg.trim()) return msg;
    }
    return String(err);
}

function isAbortError(err: unknown): boolean {
    return Boolean(
        err
        && typeof err === 'object'
        && 'name' in err
        && (err as { name?: unknown }).name === 'AbortError'
    );
}

function stripTrailingPunctuationAndLocation(token: string): string {
    let clean = token.replace(/[.,;!?)\]}'"`>]+$/g, '');
    // Strip optional :line or :line:col suffix from compiler/grep output (e.g. src/app.ts:42:10)
    const locMatch = clean.match(/^(.*\.[A-Za-z0-9]{1,12}):\d+(?::\d+)?$/);
    if (locMatch && locMatch[1]) {
        clean = locMatch[1];
    }
    return clean;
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

interface DetectedPathMatch {
    index: number;
    length: number;
    path: string;
}

export function detectTerminalFilePaths(lineText: string): DetectedPathMatch[] {
    if (!lineText) return [];
    const scanText = lineText.length > MAX_PATH_SCAN_LINE_LEN
        ? lineText.slice(0, MAX_PATH_SCAN_LINE_LEN)
        : lineText;
    const matches: DetectedPathMatch[] = [];
    // Linear O(N) delimiter tokenization avoids catastrophic backtracking on long output lines
    // and skips full http(s):// URL tokens cleanly so web links are never hijacked as file paths.
    const chunkRe = /[^\s"'`<>()[\]{}|,;\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]+/g;
    let cm: RegExpExecArray | null;
    while ((cm = chunkRe.exec(scanText)) !== null) {
        const rawToken = cm[0];
        if (!rawToken || rawToken.includes('://') || !rawToken.includes('.')) continue;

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
        const before = scanText.slice(Math.max(0, index - 24), index);
        const path = isPreviewablePathCandidate(candidate, before);
        if (!path) continue;
        matches.push({
            index,
            length: path.length,
            path,
        });
    }
    return matches;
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
    const currentText = current.translateToString(true);

    if (current.isWrapped && currentText[0] !== ' ') {
        let up = zeroBasedLine;
        let budget = 0;
        let prev: XtermBufferLine | undefined;
        while ((prev = active.getLine(--up)) && budget < 2048) {
            const s = prev.translateToString(true);
            budget += s.length;
            lines.push(s);
            startLine = up;
            if (!prev.isWrapped || s.includes(' ')) break;
        }
        lines.reverse();
    }

    lines.push(currentText);
    let down = zeroBasedLine;
    let budget = 0;
    let next: XtermBufferLine | undefined;
    while ((next = active.getLine(++down)) && next.isWrapped && budget < 2048) {
        const s = next.translateToString(true);
        budget += s.length;
        lines.push(s);
        if (s.includes(' ')) break;
    }

    return { lines, startLine };
}

function mapStringIndexToBufferPos(
    term: XtermTerminal,
    startLine: number,
    startCol: number,
    offset: number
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
            if (cell.getWidth()) {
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
                return [lineIdx, x + 1];
            }
        }
        lineIdx += 1;
        col = 0;
    }
    return [lineIdx, col];
}

export function createTerminalFileLinkProvider(
    term: XtermTerminal,
    onActivatePath: (path: string) => void
): XtermLinkProvider {
    return {
        provideLinks(bufferLineNumber: number, callback: (links: XtermLink[] | undefined) => void): void {
            const zeroBasedLine = bufferLineNumber - 1;
            const { lines, startLine } = getWindowedBufferLines(term, zeroBasedLine);
            if (!lines.length) {
                callback(undefined);
                return;
            }
            const joined = lines.join('');
            const found = detectTerminalFilePaths(joined);
            if (!found.length) {
                callback(undefined);
                return;
            }
            const links: XtermLink[] = [];
            for (const item of found) {
                const [sLine, sCol] = mapStringIndexToBufferPos(term, startLine, 0, item.index);
                const [eLine, eCol] = mapStringIndexToBufferPos(term, sLine, sCol, item.length);
                if (sLine < 0 || sCol < 0 || eLine < 0 || eCol <= 0) continue;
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
            callback(links.length ? links : undefined);
        },
    };
}

function openExternalUrl(href: string): void {
    if (!/^https?:\/\//i.test(href)) return;
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'open-external-url', url: href }, '*');
    } else {
        window.open(href, '_blank', 'noopener,noreferrer');
    }
}

function appendInlineMarkdown(
    container: HTMLElement,
    text: string,
    onOpenRelativeFile?: (path: string) => void
): void {
    // Tokenize inline code, markdown links (supporting single-level balanced parens), bold, and italic safely without innerHTML.
    const tokenRe = /`([^`\n]+)`|\[([^\]\n]+)\]\(((?:\([^)\s]*\)|[^)\s])+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
    let cursor = 0;
    let m: RegExpExecArray | null;

    while ((m = tokenRe.exec(text)) !== null) {
        if (m.index > cursor) {
            container.append(document.createTextNode(text.slice(cursor, m.index)));
        }
        if (m[1] !== undefined) {
            const code = document.createElement('code');
            code.className = 'term-md-inline-code';
            code.textContent = m[1];
            container.append(code);
        } else if (m[2] !== undefined && m[3] !== undefined) {
            const label = m[2];
            const href = m[3].trim();
            if (/^https?:\/\//i.test(href)) {
                const a = document.createElement('a');
                a.className = 'term-md-link';
                a.href = href;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.textContent = label;
                a.addEventListener('click', (ev: MouseEvent) => {
                    ev.preventDefault();
                    openExternalUrl(href);
                });
                container.append(a);
            } else if (
                onOpenRelativeFile
                && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)
                && !href.startsWith('#')
            ) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'term-md-file-link';
                btn.textContent = label;
                btn.title = href;
                btn.addEventListener('click', () => onOpenRelativeFile(href));
                container.append(btn);
            } else {
                container.append(document.createTextNode(label));
            }
        } else if (m[4] !== undefined) {
            const strong = document.createElement('strong');
            strong.textContent = m[4];
            container.append(strong);
        } else if (m[5] !== undefined) {
            const em = document.createElement('em');
            em.textContent = m[5];
            container.append(em);
        }
        cursor = m.index + m[0].length;
    }

    if (cursor < text.length) {
        container.append(document.createTextNode(text.slice(cursor)));
    }
}

export function renderSafeMarkdown(
    source: string,
    onOpenRelativeFile?: (path: string) => void
): DocumentFragment {
    const frag = document.createDocumentFragment();
    const normalized = source.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();

        if (!trimmed) {
            i += 1;
            continue;
        }

        // Fenced code block
        const fenceMatch = trimmed.match(/^```([A-Za-z0-9_+-]*)/);
        if (fenceMatch) {
            const lang = fenceMatch[1] || '';
            const codeLines: string[] = [];
            i += 1;
            while (i < lines.length && !lines[i].trim().startsWith('```')) {
                codeLines.push(lines[i]);
                i += 1;
            }
            if (i < lines.length) i += 1;
            const wrap = document.createElement('div');
            wrap.className = 'term-md-code-block';
            if (lang) {
                const badge = document.createElement('div');
                badge.className = 'term-md-code-lang';
                badge.textContent = lang;
                wrap.append(badge);
            }
            const pre = document.createElement('pre');
            pre.className = 'term-md-pre';
            const code = document.createElement('code');
            code.textContent = codeLines.join('\n');
            pre.append(code);
            wrap.append(pre);
            frag.append(wrap);
            continue;
        }

        // Headings h1 - h4
        const headingMatch = line.match(/^\s*(#{1,4})\s+(.+?)\s*#*\s*$/);
        if (headingMatch) {
            const level = Math.min(4, Math.max(1, headingMatch[1].length));
            const tag = (`h${level}`) as 'h1' | 'h2' | 'h3' | 'h4';
            const h = document.createElement(tag);
            h.className = `term-md-h term-md-h${level}`;
            appendInlineMarkdown(h, headingMatch[2], onOpenRelativeFile);
            frag.append(h);
            i += 1;
            continue;
        }

        // Horizontal rule
        if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
            const hr = document.createElement('hr');
            hr.className = 'term-md-hr';
            frag.append(hr);
            i += 1;
            continue;
        }

        // Blockquote
        if (/^\s*>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
                i += 1;
            }
            const bq = document.createElement('blockquote');
            bq.className = 'term-md-quote';
            appendInlineMarkdown(bq, quoteLines.join(' '), onOpenRelativeFile);
            frag.append(bq);
            continue;
        }

        // Unordered list
        if (/^\s*[-*+]\s+/.test(line)) {
            const ul = document.createElement('ul');
            ul.className = 'term-md-list';
            while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
                const li = document.createElement('li');
                appendInlineMarkdown(li, lines[i].replace(/^\s*[-*+]\s+/, ''), onOpenRelativeFile);
                ul.append(li);
                i += 1;
            }
            frag.append(ul);
            continue;
        }

        // Ordered list
        if (/^\s*\d+\.\s+/.test(line)) {
            const ol = document.createElement('ol');
            ol.className = 'term-md-list term-md-ol';
            while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
                const li = document.createElement('li');
                appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ''), onOpenRelativeFile);
                ol.append(li);
                i += 1;
            }
            frag.append(ol);
            continue;
        }

        // Paragraph
        const paraLines: string[] = [];
        while (
            i < lines.length
            && lines[i].trim() !== ''
            && !/^\s*(?:#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(lines[i])
        ) {
            paraLines.push(lines[i].trim());
            i += 1;
        }
        const p = document.createElement('p');
        p.className = 'term-md-p';
        appendInlineMarkdown(p, paraLines.join(' '), onOpenRelativeFile);
        frag.append(p);
    }

    return frag;
}

function hasImageExtension(nameOrPath: string): boolean {
    const trimmed = nameOrPath.trim().replace(/^['"]|['"]$/g, '');
    if (!trimmed || trimmed.includes('\n') || trimmed.includes('\r')) return false;
    const withoutQuery = trimmed.split(/[?#]/, 1)[0] || '';
    const ext = extensionOf(withoutQuery);
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
}

function isNonImageFileEntry(file: File): boolean {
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

function isImageFileCandidate(file: File): boolean {
    if (isNonImageFileEntry(file)) {
        return false;
    }
    if (file.type && file.type.toLowerCase().startsWith('image/')) {
        return true;
    }
    const ext = extensionOf(file.name || '');
    return Boolean(ext && IMAGE_EXTENSIONS.has(ext));
}

function extractClipboardImageFile(clipboardData: DataTransfer | null): File | null {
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
        if (!hasImageExtension(plainText)) {
            return null;
        }
        if (imageFile.name && !hasImageExtension(imageFile.name)) {
            return null;
        }
    }

    return imageFile;
}

function copyTextFallback(text: string): Promise<void> {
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

export function createTerminalPreviewController(host: TerminalPreviewHost): TerminalPreviewController {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;

    const resizerEl = byId<HTMLDivElement>('term-preview-resizer');
    const drawerEl = byId<HTMLElement>('term-preview-drawer');
    const browserViewEl = byId<HTMLDivElement>('term-preview-browser');
    const detailViewEl = byId<HTMLDivElement>('term-preview-detail');

    const artifactsTabBtn = byId<HTMLButtonElement>('term-preview-tab-artifacts');
    const artifactsCountEl = byId<HTMLSpanElement>('term-preview-artifacts-count');
    const workspaceTabBtn = byId<HTMLButtonElement>('term-preview-tab-workspace');
    const workspaceBarEl = byId<HTMLDivElement>('term-preview-workspace-bar');

    const upBtn = byId<HTMLButtonElement>('term-preview-up');
    const homeBtn = byId<HTMLButtonElement>('term-preview-home');
    const refreshBtn = byId<HTMLButtonElement>('term-preview-refresh');
    const dirEl = byId<HTMLElement>('term-preview-dir');
    const closeBrowserBtn = byId<HTMLButtonElement>('term-preview-close');
    const filterAllBtn = byId<HTMLButtonElement>('term-preview-filter-all');
    const filterImagesBtn = byId<HTMLButtonElement>('term-preview-filter-images');
    const searchInput = byId<HTMLInputElement>('term-preview-search');
    const listEl = byId<HTMLDivElement>('term-preview-list');

    const backBtn = byId<HTMLButtonElement>('term-preview-back');
    const filenameEl = byId<HTMLSpanElement>('term-preview-filename');
    const insertBtn = byId<HTMLButtonElement>('term-preview-insert');
    const copyBtn = byId<HTMLButtonElement>('term-preview-copy');
    const closeDetailBtn = byId<HTMLButtonElement>('term-preview-detail-close');
    const subbarEl = byId<HTMLDivElement>('term-preview-subbar');
    const metaEl = byId<HTMLSpanElement>('term-preview-meta');
    const modeActionsEl = byId<HTMLDivElement>('term-preview-mode-actions');
    const contentEl = byId<HTMLDivElement>('term-preview-content');

    const lightboxEl = byId<HTMLDivElement>('term-image-lightbox');
    const lightboxFilenameEl = byId<HTMLSpanElement>('term-lightbox-filename');
    const lightboxDimsEl = byId<HTMLSpanElement>('term-lightbox-dims');
    const lightboxZoomOutBtn = byId<HTMLButtonElement>('term-lightbox-zoom-out');
    const lightboxZoomPctBtn = byId<HTMLButtonElement>('term-lightbox-zoom-pct');
    const lightboxZoomInBtn = byId<HTMLButtonElement>('term-lightbox-zoom-in');
    const lightboxFitBtn = byId<HTMLButtonElement>('term-lightbox-fit');
    const lightboxCloseBtn = byId<HTMLButtonElement>('term-lightbox-close');
    const lightboxViewportEl = byId<HTMLDivElement>('term-lightbox-viewport');
    const lightboxImgEl = byId<HTMLImageElement>('term-lightbox-img');

    let lightboxOpen = false;
    let lightboxZoomMode: 'fit' | 'scale' = 'fit';
    let lightboxScale = 1;
    let lightboxNaturalWidth = 0;
    let lightboxNaturalHeight = 0;
    let lightboxLastPanEndAt = 0;
    let cancelActiveResize: (() => void) | null = null;

    if (lightboxFitBtn) {
        lightboxFitBtn.textContent = '适应屏幕';
        lightboxFitBtn.title = '适应屏幕 (⌘0)';
        lightboxFitBtn.setAttribute('aria-label', '适应屏幕');
    }
    if (lightboxZoomPctBtn) {
        lightboxZoomPctBtn.title = '点击适应屏幕 (⌘0)';
        lightboxZoomPctBtn.setAttribute('aria-label', '当前缩放比例，点击适应屏幕');
    }

    let drawerOpen = false;
    let viewMode: 'browser' | 'detail' = 'browser';
    let browserTab: PreviewBrowserTab = 'artifacts';
    let detailReturnTab: PreviewBrowserTab = 'artifacts';
    let filterMode: 'all' | 'images' = 'all';
    let followSessionCwd = true;
    let currentDir = '';
    let parentDir: string | null = null;
    let dirEntries: TerminalFileEntry[] = [];
    let browserLoading = false;
    let browserError = '';
    let browserSeq = 0;
    let browserAbort: AbortController | null = null;

    const sessionArtifacts = new Map<string, SessionArtifactItem[]>();
    const sessionObjectUrls = new Map<string, Set<string>>();

    let currentFilePath = '';
    let currentFileName = '';
    let currentDetailSessionId: string | null = null;
    let activeImageObjectUrl: string | null = null;
    let activeImageSessionId: string | null = null;
    let markdownRawMode = false;
    let textWrapMode = true;
    let detailSeq = 0;
    let detailAbort: AbortController | null = null;
    let copyResetTimer = 0;
    let uploadingImage = false;
    let persistedWidthPx: number | null = null;
    let transitionTimer = 0;
    let transitionGen = 0;
    let transitionActive = false;
    let pendingTransitionPinBottom = false;
    let pendingCloseReset = false;

    function loadPersistedWidth(): void {
        try {
            const raw = localStorage.getItem(STORAGE_PREVIEW_WIDTH_KEY);
            if (!raw) return;
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= MIN_PREVIEW_WIDTH_PX && parsed <= MAX_PREVIEW_WIDTH_PX) {
                persistedWidthPx = Math.round(parsed);
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function savePersistedWidth(widthPx: number | null): void {
        persistedWidthPx = widthPx;
        try {
            if (widthPx === null) {
                localStorage.removeItem(STORAGE_PREVIEW_WIDTH_KEY);
            } else {
                localStorage.setItem(STORAGE_PREVIEW_WIDTH_KEY, String(Math.round(widthPx)));
            }
        } catch {
            // Ignore storage restrictions
        }
    }

    function clampPreviewWidth(rawWidth: number): number {
        const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1000;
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

    function computeDrawerWidthPx(): number {
        if (persistedWidthPx !== null) {
            return clampPreviewWidth(persistedWidthPx);
        }
        const bodyWidth = host.workspaceBodyEl.clientWidth || host.root.clientWidth || 1000;
        return clampPreviewWidth(Math.round(bodyWidth * 0.34));
    }

    function applyDrawerWidth(): void {
        if (!drawerEl) return;
        const widthPx = computeDrawerWidthPx();
        drawerEl.style.setProperty('--term-preview-width', `${widthPx}px`);
    }

    loadPersistedWidth();
    applyDrawerWidth();

    function registerSessionObjectUrl(sessionId: string | null, url: string): void {
        if (!sessionId) return;
        let urls = sessionObjectUrls.get(sessionId);
        if (!urls) {
            urls = new Set<string>();
            sessionObjectUrls.set(sessionId, urls);
        }
        urls.add(url);
    }

    function revokeActiveImageUrl(): void {
        if (activeImageObjectUrl) {
            if (activeImageSessionId) {
                sessionObjectUrls.get(activeImageSessionId)?.delete(activeImageObjectUrl);
            }
            try {
                URL.revokeObjectURL(activeImageObjectUrl);
            } catch {
                // Ignore revoke errors
            }
            activeImageObjectUrl = null;
            activeImageSessionId = null;
        }
    }

    function revokeSessionObjectUrls(sessionId: string): void {
        const urls = sessionObjectUrls.get(sessionId);
        if (urls) {
            for (const url of urls) {
                try {
                    URL.revokeObjectURL(url);
                } catch {
                    // Ignore revoke errors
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

    function setContentMode(mode: string | null): void {
        if (!contentEl) return;
        if (mode) {
            contentEl.dataset.contentMode = mode;
        } else {
            delete contentEl.dataset.contentMode;
        }
        delete contentEl.dataset.pannable;
        delete contentEl.dataset.panning;
    }

    function attachGrabToPan(
        scrollerEl: HTMLElement | null,
        isEnabled: () => boolean,
        onPanEnd: (ts: number) => void
    ): void {
        if (!scrollerEl) return;
        let pointerId: number | null = null;
        let startX = 0;
        let startY = 0;
        let startScrollLeft = 0;
        let startScrollTop = 0;
        let moved = false;

        const finishPan = (ev?: PointerEvent): void => {
            if (pointerId === null) return;
            if (ev && ev.pointerId !== pointerId) return;
            const activeId = pointerId;
            pointerId = null;
            delete scrollerEl.dataset.panning;
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', finishPan);
            window.removeEventListener('pointercancel', finishPan);
            try {
                if (scrollerEl.hasPointerCapture?.(activeId)) {
                    scrollerEl.releasePointerCapture(activeId);
                }
            } catch {
                // Ignore capture release error
            }
            if (moved) {
                onPanEnd(performance.now());
            }
            moved = false;
        };

        const onPointerMove = (moveEv: PointerEvent): void => {
            if (pointerId === null || moveEv.pointerId !== pointerId) return;
            const dx = moveEv.clientX - startX;
            const dy = moveEv.clientY - startY;
            if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
                moved = true;
                scrollerEl.dataset.panning = 'true';
                try {
                    scrollerEl.setPointerCapture(pointerId);
                } catch {
                    // Synthetic pointer events may not support capture
                }
            }
            if (moved) {
                scrollerEl.scrollLeft = startScrollLeft - dx;
                scrollerEl.scrollTop = startScrollTop - dy;
            }
        };

        scrollerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
            if (ev.button !== 0 || !isEnabled()) return;
            const target = ev.target instanceof Element ? ev.target : null;
            if (target?.closest('button, a, input, select, textarea')) return;
            pointerId = ev.pointerId;
            startX = ev.clientX;
            startY = ev.clientY;
            startScrollLeft = scrollerEl.scrollLeft;
            startScrollTop = scrollerEl.scrollTop;
            moved = false;
            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', finishPan);
            window.addEventListener('pointercancel', finishPan);
        });
    }

    function computeLightboxFitScale(): number {
        if (!lightboxViewportEl || lightboxNaturalWidth <= 0 || lightboxNaturalHeight <= 0) {
            return 1;
        }
        const availW = Math.max(1, lightboxViewportEl.clientWidth - 48);
        const availH = Math.max(1, lightboxViewportEl.clientHeight - 48);
        const ratio = Math.min(availW / lightboxNaturalWidth, availH / lightboxNaturalHeight, 1);
        return Math.max(LIGHTBOX_MIN_SCALE, Math.min(1, ratio));
    }

    function computeLightboxMinScale(): number {
        return Math.max(LIGHTBOX_MIN_SCALE, Math.min(0.25, computeLightboxFitScale()));
    }

    function isLightboxPannable(): boolean {
        if (!lightboxOpen || lightboxZoomMode !== 'scale' || !lightboxViewportEl) {
            return false;
        }
        const fitScale = computeLightboxFitScale();
        if (lightboxScale <= fitScale + 0.005) {
            return false;
        }
        return (
            lightboxViewportEl.scrollWidth > lightboxViewportEl.clientWidth + 2
            || lightboxViewportEl.scrollHeight > lightboxViewportEl.clientHeight + 2
        );
    }

    function applyLightboxZoom(resetScroll = false): void {
        if (!lightboxViewportEl || !lightboxImgEl) return;
        lightboxViewportEl.dataset.zoomMode = lightboxZoomMode;
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();

        if (lightboxZoomMode === 'fit') {
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
            if (lightboxFitBtn) lightboxFitBtn.setAttribute('aria-pressed', 'true');
            const fitPct = Math.round(fitScale * 100);
            if (lightboxZoomPctBtn) {
                lightboxZoomPctBtn.textContent = `${fitPct}%`;
                lightboxZoomPctBtn.title = '适应屏幕 (⌘0)';
            }
            if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = fitScale <= minScale + 0.001;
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
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
        }
        const canPan = clamped > fitScale + 0.005 && overflowsViewport;
        if (canPan) {
            lightboxViewportEl.dataset.pannable = 'true';
        } else {
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
        }
        if (lightboxFitBtn) lightboxFitBtn.setAttribute('aria-pressed', 'false');
        if (lightboxZoomPctBtn) {
            lightboxZoomPctBtn.textContent = `${Math.round(clamped * 100)}%`;
            lightboxZoomPctBtn.title = '点击适应屏幕 (⌘0)';
        }
        if (lightboxZoomOutBtn) lightboxZoomOutBtn.disabled = clamped <= minScale + 0.001;
        if (lightboxZoomInBtn) lightboxZoomInBtn.disabled = clamped >= LIGHTBOX_MAX_SCALE - 0.001;
        if (resetScroll) {
            lightboxViewportEl.scrollLeft = 0;
            lightboxViewportEl.scrollTop = 0;
        }
    }

    function stepLightboxZoom(direction: 1 | -1): void {
        if (!lightboxOpen) return;
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();
        const current = lightboxZoomMode === 'fit' ? fitScale : lightboxScale;
        let nextScale: number;
        if (direction > 0) {
            const found = LIGHTBOX_ZOOM_STOPS.find(stop => stop > current + 0.02);
            nextScale = found ?? LIGHTBOX_MAX_SCALE;
        } else {
            const reversed = [...LIGHTBOX_ZOOM_STOPS].reverse();
            const found = reversed.find(stop => stop < current - 0.02);
            nextScale = Math.max(minScale, found ?? minScale);
        }
        lightboxZoomMode = 'scale';
        lightboxScale = nextScale;
        applyLightboxZoom(false);
    }

    function zoomLightbox(mode: 'in' | 'out' | 'reset'): boolean {
        if (!lightboxOpen) return false;
        if (mode === 'in') {
            stepLightboxZoom(1);
            return true;
        }
        if (mode === 'out') {
            stepLightboxZoom(-1);
            return true;
        }
        lightboxZoomMode = 'fit';
        lightboxScale = 1;
        applyLightboxZoom(true);
        return true;
    }

    function openImageLightbox(srcUrl: string, fileName: string, natW: number, natH: number): void {
        if (!lightboxEl || !lightboxImgEl || !lightboxViewportEl) return;
        lightboxNaturalWidth = natW > 0 ? natW : 0;
        lightboxNaturalHeight = natH > 0 ? natH : 0;
        lightboxImgEl.src = srcUrl;
        lightboxImgEl.alt = fileName;
        if (lightboxFilenameEl) {
            lightboxFilenameEl.textContent = fileName;
            lightboxFilenameEl.title = currentFilePath || fileName;
        }
        if (lightboxDimsEl) {
            lightboxDimsEl.textContent =
                lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0
                    ? `${lightboxNaturalWidth} × ${lightboxNaturalHeight}`
                    : '';
            lightboxDimsEl.hidden = !(lightboxNaturalWidth > 0 && lightboxNaturalHeight > 0);
        }
        lightboxZoomMode = 'fit';
        lightboxScale = 1;
        lightboxOpen = true;
        lightboxEl.hidden = false;
        applyLightboxZoom(true);
        lightboxCloseBtn?.focus({ preventScroll: true });
    }

    function closeLightbox(restoreFocus = false): boolean {
        if (!lightboxOpen) return false;
        lightboxOpen = false;
        if (lightboxEl) lightboxEl.hidden = true;
        if (lightboxViewportEl) {
            delete lightboxViewportEl.dataset.pannable;
            delete lightboxViewportEl.dataset.panning;
        }
        if (lightboxImgEl) {
            lightboxImgEl.removeAttribute('src');
            lightboxImgEl.style.removeProperty('width');
            lightboxImgEl.style.removeProperty('height');
        }
        if (restoreFocus && host.isPageVisible()) {
            host.focusActiveTerminal();
        }
        return true;
    }

    function resetDetailState(): void {
        closeLightbox(false);
        detailAbort?.abort();
        detailSeq += 1;
        revokeActiveImageUrl();
        currentDetailSessionId = null;
        setDetailHeader('', '');
        setContentMode(null);
        if (contentEl) contentEl.replaceChildren();
        if (modeActionsEl) modeActionsEl.replaceChildren();
        setMetaItems([]);
        setViewMode('browser');
    }

    function syncToggleButton(): void {
        if (!host.toggleBtn) return;
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        host.toggleBtn.setAttribute('aria-pressed', String(visible));
        host.toggleBtn.dataset.active = String(visible);
        host.toggleBtn.disabled = host.isRemoteMode();
    }

    function finishDrawerTransition(expectedGen: number): void {
        if (!transitionActive || expectedGen !== transitionGen) return;
        transitionActive = false;
        window.clearTimeout(transitionTimer);
        transitionTimer = 0;
        const pinBottom = pendingTransitionPinBottom;
        pendingTransitionPinBottom = false;
        const shouldReset = pendingCloseReset && !drawerOpen;
        pendingCloseReset = false;
        delete host.workspaceBodyEl.dataset.previewAnimating;
        if (shouldReset) {
            resetDetailState();
        }
        host.onDrawerGeometryChange(true, pinBottom);
    }

    function scheduleDrawerTransitionCompletion(pinBottom: boolean): void {
        transitionGen += 1;
        transitionActive = true;
        const gen = transitionGen;
        pendingTransitionPinBottom = pendingTransitionPinBottom || pinBottom;
        window.clearTimeout(transitionTimer);
        transitionTimer = window.setTimeout(() => {
            finishDrawerTransition(gen);
        }, DRAWER_TRANSITION_FALLBACK_MS);
    }

    if (drawerEl) {
        drawerEl.addEventListener('transitionend', (ev: TransitionEvent) => {
            if (ev.target !== drawerEl) return;
            if (ev.propertyName !== 'width' && ev.propertyName !== 'flex-basis') return;
            finishDrawerTransition(transitionGen);
        });
    }

    function syncDrawerVisibility(
        forceResize: boolean,
        opts?: { pinBottom?: boolean; immediateCleanup?: boolean }
    ): void {
        const wasVisible = host.workspaceBodyEl.dataset.previewOpen === 'true';
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        const visibilityChanged = visible !== wasVisible;
        const pinBottom = Boolean(opts?.pinBottom);
        const shouldAnimate = visibilityChanged && !opts?.immediateCleanup;

        if (shouldAnimate) {
            host.onDrawerGeometryStart(pinBottom);
            host.workspaceBodyEl.dataset.previewAnimating = 'true';
        }
        if (visible) {
            pendingCloseReset = false;
            applyDrawerWidth();
        } else if (opts?.immediateCleanup) {
            pendingCloseReset = false;
            revokeActiveImageUrl();
        }
        if (drawerEl) {
            drawerEl.dataset.open = String(visible);
            if (visible) {
                drawerEl.removeAttribute('aria-hidden');
                drawerEl.removeAttribute('inert');
            } else {
                drawerEl.setAttribute('aria-hidden', 'true');
                drawerEl.setAttribute('inert', '');
            }
        }
        if (resizerEl) {
            resizerEl.dataset.open = String(visible);
            resizerEl.tabIndex = visible ? 0 : -1;
            if (visible) {
                resizerEl.removeAttribute('aria-hidden');
            } else {
                resizerEl.setAttribute('aria-hidden', 'true');
            }
        }
        host.workspaceBodyEl.dataset.previewOpen = String(visible);
        syncToggleButton();
        if (shouldAnimate) {
            scheduleDrawerTransitionCompletion(pinBottom);
        } else {
            delete host.workspaceBodyEl.dataset.previewAnimating;
            if (visibilityChanged && forceResize) {
                host.onDrawerGeometryChange(forceResize, pinBottom);
            } else if (pinBottom) {
                host.scrollFocusedToBottom();
            }
        }
    }

    function setViewMode(next: 'browser' | 'detail'): void {
        viewMode = next;
        if (browserViewEl) browserViewEl.hidden = next !== 'browser';
        if (detailViewEl) detailViewEl.hidden = next !== 'detail';
        if (next === 'browser') {
            revokeActiveImageUrl();
            setContentMode(null);
        }
    }

    function iconNameForKind(kind: PreviewFileKind): string {
        if (kind === 'dir') return 'folder';
        if (kind === 'image') return 'image';
        if (kind === 'markdown') return 'draft';
        if (kind === 'text') return 'log';
        return 'file';
    }

    function getFocusedArtifacts(): SessionArtifactItem[] {
        const sid = host.getFocusedSessionId();
        if (!sid) return [];
        return sessionArtifacts.get(sid) ?? [];
    }

    function syncArtifactsCountBadge(): void {
        if (!artifactsCountEl) return;
        const count = getFocusedArtifacts().length;
        if (count > 0) {
            artifactsCountEl.textContent = count > 99 ? '99+' : String(count);
            artifactsCountEl.hidden = false;
        } else {
            artifactsCountEl.textContent = '';
            artifactsCountEl.hidden = true;
        }
    }

    function updateArtifactDimensions(sessionId: string | null, filePath: string, width: number, height: number): void {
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
        if (changed && viewMode === 'browser' && browserTab === 'artifacts' && host.getFocusedSessionId() === sessionId) {
            renderArtifactsList();
        }
    }

    function upsertSessionArtifact(
        sessionId: string,
        entry: {
            path: string;
            baseCwd: string | null;
            name?: string;
            source: SessionArtifactSource;
            size?: number;
            width?: number;
            height?: number;
            previewBlob?: Blob;
        }
    ): void {
        if (!sessionId || !entry.path.trim()) return;
        const resolvedPath = resolveArtifactPath(entry.path, entry.baseCwd);
        if (!resolvedPath) return;

        const isClip = isClipboardImagePath(resolvedPath);
        const effectiveSource: SessionArtifactSource = isClip ? 'pasted' : entry.source;
        const id = resolvedPath;
        const name = entry.name?.trim() || basenameOf(resolvedPath);
        const kind = kindForPath(resolvedPath);

        let list = sessionArtifacts.get(sessionId);
        if (!list) {
            list = [];
            sessionArtifacts.set(sessionId, list);
        }

        const existingIdx = list.findIndex(item =>
            item.id === id
            || (item.source === 'pasted' && entry.source === 'output' && item.name === name)
            || (isClip && isClipboardImagePath(item.path) && item.name === name)
        );
        if (existingIdx >= 0) {
            const existing = list[existingIdx];
            if (existing.source === 'pasted' && entry.source === 'output') {
                // Keep pasted artifact intact when PTY echoes its path back to terminal output.
                return;
            }
            const merged: SessionArtifactItem = {
                ...existing,
                path: existing.source === 'pasted' ? existing.path : resolvedPath,
                baseCwd: entry.baseCwd ?? existing.baseCwd,
                name: name || existing.name,
                kind,
                source: existing.source === 'pasted' || effectiveSource === 'pasted' ? 'pasted' : 'output',
                size: entry.size ?? existing.size,
                width: entry.width ?? existing.width,
                height: entry.height ?? existing.height,
                previewBlob: entry.previewBlob ?? existing.previewBlob,
                createdAt: Date.now(),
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
                createdAt: Date.now(),
            });
            while (list.length > MAX_ARTIFACTS_PER_SESSION) {
                const evicted = list.pop();
                if (evicted) {
                    evicted.previewBlob = undefined;
                }
            }
        }

        if (host.getFocusedSessionId() === sessionId) {
            syncArtifactsCountBadge();
            if (drawerOpen && viewMode === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        }
    }

    function insertPathToFocusedTerminal(filePath: string): void {
        if (!filePath) return;
        const escaped = shellEscapePath(filePath);
        if (host.insertInputToFocused(`${escaped} `)) {
            host.focusActiveTerminal();
            host.scrollFocusedToBottom();
            host.notify('已将路径插入终端');
        } else {
            host.notify('当前没有可输入的运行中终端会话', 'error');
        }
    }

    function syncBrowserModeUi(): void {
        if (browserViewEl) {
            browserViewEl.dataset.browserTab = browserTab;
        }
        if (artifactsTabBtn) {
            artifactsTabBtn.setAttribute('aria-pressed', String(browserTab === 'artifacts'));
        }
        if (workspaceTabBtn) {
            workspaceTabBtn.setAttribute('aria-pressed', String(browserTab === 'workspace'));
        }
        if (workspaceBarEl) {
            workspaceBarEl.hidden = browserTab !== 'workspace';
        }
        if (listEl) {
            listEl.setAttribute('aria-label', browserTab === 'artifacts' ? '会话产物列表' : '目录文件列表');
        }
        syncArtifactsCountBadge();
    }

    function setBrowserTab(next: PreviewBrowserTab, opts?: { forceLoadWorkspace?: boolean }): void {
        browserTab = next;
        syncBrowserModeUi();
        if (next === 'artifacts') {
            renderArtifactsList();
        } else {
            const target = followSessionCwd
                ? (host.getFocusedSessionCwd() || currentDir)
                : (currentDir || host.getFocusedSessionCwd() || '');
            if (opts?.forceLoadWorkspace || !dirEntries.length || !currentDir || (followSessionCwd && target && target !== currentDir)) {
                void loadDirectory(target);
            } else {
                renderWorkspaceList();
            }
        }
    }

    function renderArtifactsList(): void {
        if (!listEl) return;
        syncBrowserModeUi();
        listEl.replaceChildren();

        const focusedSessionId = host.getFocusedSessionId();
        const focusedCwd = host.getFocusedSessionCwd();
        const items = focusedSessionId ? (sessionArtifacts.get(focusedSessionId) ?? []) : [];

        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'term-preview-state term-preview-artifacts-empty';

            const iconWrap = document.createElement('div');
            iconWrap.className = 'term-preview-artifacts-empty-icon';
            iconWrap.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconWrap, 'image');

            const hint = document.createElement('p');
            hint.textContent = '粘贴截图（⌘V）或终端输出文件后，会显示在这里';

            const browseBtn = document.createElement('button');
            browseBtn.type = 'button';
            browseBtn.className = 'quiet-button term-preview-switch-workspace-btn';
            browseBtn.textContent = '浏览工作目录';
            browseBtn.addEventListener('click', () => {
                setBrowserTab('workspace', { forceLoadWorkspace: !dirEntries.length });
            });

            empty.append(iconWrap, hint, browseBtn);
            listEl.append(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'term-preview-artifact-row';
            row.setAttribute('role', 'listitem');
            row.dataset.kind = item.kind;
            row.dataset.source = item.source;
            row.dataset.path = item.path;

            const mainBtn = document.createElement('button');
            mainBtn.type = 'button';
            mainBtn.className = 'term-preview-artifact-main';
            mainBtn.title = item.source === 'pasted' ? item.name : shortenHomeForDisplay(item.path);

            const iconSpan = document.createElement('span');
            iconSpan.className = 'term-preview-row-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(item.kind));

            const bodySpan = document.createElement('span');
            bodySpan.className = 'term-preview-artifact-body';

            const topSpan = document.createElement('span');
            topSpan.className = 'term-preview-artifact-top';

            const nameSpan = document.createElement('span');
            nameSpan.className = 'term-preview-row-name';
            nameSpan.textContent = item.name;

            const sourceTag = document.createElement('span');
            sourceTag.className = 'term-preview-source-tag';
            sourceTag.dataset.source = item.source;
            sourceTag.textContent = item.source === 'pasted' ? '粘贴截图' : '终端输出';

            topSpan.append(nameSpan, sourceTag);

            const subSpan = document.createElement('span');
            subSpan.className = 'term-preview-artifact-sub';
            if (item.source === 'pasted') {
                if (item.width && item.height) {
                    const dimSpan = document.createElement('span');
                    dimSpan.textContent = `${item.width} × ${item.height}`;
                    subSpan.append(dimSpan);
                }
                if (item.size && item.size > 0) {
                    const sizeSpan = document.createElement('span');
                    sizeSpan.textContent = formatFileSize(item.size);
                    subSpan.append(sizeSpan);
                }
                if (subSpan.childElementCount === 0) {
                    const fallbackSpan = document.createElement('span');
                    fallbackSpan.textContent = '剪贴板图片';
                    subSpan.append(fallbackSpan);
                }
            } else {
                const locText = formatArtifactLocation(item, focusedCwd);
                if (locText) {
                    const locSpan = document.createElement('span');
                    locSpan.className = 'term-preview-artifact-sub-text';
                    locSpan.textContent = locText;
                    subSpan.append(locSpan);
                }
                if (item.size && item.size > 0) {
                    const sizeSpan = document.createElement('span');
                    sizeSpan.textContent = formatFileSize(item.size);
                    subSpan.append(sizeSpan);
                }
            }

            bodySpan.append(topSpan, subSpan);
            mainBtn.append(iconSpan, bodySpan);
            mainBtn.addEventListener('click', () => {
                detailReturnTab = 'artifacts';
                if (item.source === 'pasted' && item.previewBlob) {
                    showLocalImagePreview(
                        {
                            path: item.path,
                            name: item.name,
                            size: item.size ?? item.previewBlob.size,
                            mime: item.previewBlob.type || 'image/png',
                        },
                        item.previewBlob,
                        { sessionId: focusedSessionId, pinBottom: false }
                    );
                } else {
                    void loadFilePreview(item.path, item.baseCwd, {
                        sessionId: focusedSessionId,
                        returnTab: 'artifacts',
                        recordArtifact: false,
                    });
                }
            });

            const quickInsertBtn = document.createElement('button');
            quickInsertBtn.type = 'button';
            quickInsertBtn.className = 'quiet-button term-preview-row-insert';
            quickInsertBtn.textContent = '插入路径';
            quickInsertBtn.title = '将路径插入当前终端';
            quickInsertBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                insertPathToFocusedTerminal(item.path);
            });

            row.append(mainBtn, quickInsertBtn);
            frag.append(row);
        }
        listEl.append(frag);
    }

    function renderWorkspaceList(): void {
        if (!listEl) return;
        syncBrowserModeUi();
        if (browserTab !== 'workspace') return;
        if (dirEl) {
            dirEl.textContent = currentDir || '—';
            dirEl.title = currentDir || '';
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
            filterAllBtn.setAttribute('aria-pressed', String(filterMode === 'all'));
        }
        if (filterImagesBtn) {
            filterImagesBtn.setAttribute('aria-pressed', String(filterMode === 'images'));
        }

        listEl.replaceChildren();

        if (browserLoading && dirEntries.length === 0) {
            const loading = document.createElement('div');
            loading.className = 'term-preview-state';
            loading.textContent = '正在加载目录…';
            listEl.append(loading);
            return;
        }

        if (browserError) {
            const errBox = document.createElement('div');
            errBox.className = 'term-preview-state term-preview-state-error';
            const msg = document.createElement('p');
            msg.textContent = browserError;
            const retry = document.createElement('button');
            retry.type = 'button';
            retry.className = 'quiet-button term-preview-retry-btn';
            retry.textContent = '重试';
            retry.addEventListener('click', () => void loadDirectory(currentDir || host.getFocusedSessionCwd() || ''));
            errBox.append(msg, retry);
            listEl.append(errBox);
            return;
        }

        const query = (searchInput?.value || '').trim().toLowerCase();
        const filtered = dirEntries.filter(entry => {
            if (filterMode === 'images' && entry.kind !== 'image' && entry.kind !== 'dir') {
                return false;
            }
            if (query && !entry.name.toLowerCase().includes(query)) {
                return false;
            }
            return true;
        });

        if (!filtered.length) {
            const empty = document.createElement('div');
            empty.className = 'term-preview-state';
            empty.textContent = query
                ? '没有匹配的文件'
                : (filterMode === 'images' ? '当前目录暂无图片' : '当前目录为空');
            listEl.append(empty);
            return;
        }

        const frag = document.createDocumentFragment();
        for (const entry of filtered) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'term-preview-row';
            item.setAttribute('role', 'listitem');
            item.dataset.kind = entry.kind;
            item.dataset.path = entry.path;
            item.title = entry.path;

            const iconSpan = document.createElement('span');
            iconSpan.className = 'term-preview-row-icon';
            iconSpan.setAttribute('aria-hidden', 'true');
            window.modelcatVisuals?.setIcon?.(iconSpan, iconNameForKind(entry.kind));

            const nameSpan = document.createElement('span');
            nameSpan.className = 'term-preview-row-name';
            nameSpan.textContent = entry.name;

            const sizeSpan = document.createElement('span');
            sizeSpan.className = 'term-preview-row-size';
            sizeSpan.textContent = entry.kind === 'dir' ? '目录' : formatFileSize(entry.size);

            item.append(iconSpan, nameSpan, sizeSpan);
            item.addEventListener('click', () => {
                if (entry.kind === 'dir') {
                    followSessionCwd = false;
                    void loadDirectory(entry.path);
                } else {
                    void loadFilePreview(entry.path, currentDir, {
                        sessionId: host.getFocusedSessionId(),
                        returnTab: 'workspace',
                        recordArtifact: false,
                    });
                }
            });
            frag.append(item);
        }
        listEl.append(frag);
    }

    function renderBrowserList(): void {
        if (browserTab === 'artifacts') {
            renderArtifactsList();
        } else {
            renderWorkspaceList();
        }
    }

    async function loadDirectory(targetDir: string): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode()) return;

        browserAbort?.abort();
        const controller = new AbortController();
        browserAbort = controller;
        const seq = ++browserSeq;
        browserLoading = true;
        browserError = '';
        if (browserTab === 'workspace') renderWorkspaceList();

        const qs = new URLSearchParams();
        if (targetDir.trim()) qs.set('dir', targetDir.trim());
        qs.set('limit', '250');

        try {
            const res = await api<TerminalFilesListResponse>(
                `/api/terminal/files?${qs.toString()}`,
                undefined,
                controller.signal
            );
            if (seq !== browserSeq) return;
            currentDir = res.dir || targetDir;
            parentDir = res.parent ?? null;
            dirEntries = Array.isArray(res.entries) ? res.entries : [];
            browserLoading = false;
            browserError = '';
            if (browserTab === 'workspace') renderWorkspaceList();
        } catch (err: unknown) {
            if (seq !== browserSeq || isAbortError(err)) return;
            browserLoading = false;
            browserError = errorMessageOf(err);
            if (browserTab === 'workspace') renderWorkspaceList();
        }
    }

    function setDetailHeader(filePath: string, fileName: string): void {
        currentFilePath = filePath;
        currentFileName = fileName || basenameOf(filePath);
        if (filenameEl) {
            filenameEl.textContent = currentFileName;
            filenameEl.title = isClipboardImagePath(filePath) ? currentFileName : filePath;
        }
        if (backBtn) {
            backBtn.title = detailReturnTab === 'artifacts' ? '返回会话产物' : '返回工作目录';
        }
        if (insertBtn) insertBtn.disabled = !filePath;
        if (copyBtn) copyBtn.disabled = !filePath;
    }

    function setMetaItems(items: string[]): void {
        if (!metaEl || !subbarEl) return;
        metaEl.replaceChildren();
        for (const text of items) {
            if (!text) continue;
            const span = document.createElement('span');
            span.className = 'term-preview-meta-item';
            span.textContent = text;
            metaEl.append(span);
        }
        subbarEl.hidden = items.length === 0 && (!modeActionsEl || modeActionsEl.childElementCount === 0);
    }

    function renderImagePreview(
        filePath: string,
        fileName: string,
        size: number,
        blob: Blob,
        sessionId: string | null = currentDetailSessionId
    ): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        revokeActiveImageUrl();
        const objUrl = URL.createObjectURL(blob);
        activeImageObjectUrl = objUrl;
        activeImageSessionId = sessionId;
        registerSessionObjectUrl(sessionId, objUrl);

        setDetailHeader(filePath, fileName);
        modeActionsEl.replaceChildren();
        setContentMode('image-fit');

        const fullscreenBtn = document.createElement('button');
        fullscreenBtn.type = 'button';
        fullscreenBtn.className = 'quiet-button term-preview-mode-btn';
        fullscreenBtn.dataset.previewAction = 'fullscreen';
        fullscreenBtn.textContent = '全屏预览';
        fullscreenBtn.title = '全屏预览图片（也可双击图片）';
        modeActionsEl.append(fullscreenBtn);

        const canvas = document.createElement('div');
        canvas.className = 'term-preview-image-canvas';
        canvas.dataset.zoom = 'fit';

        const img = document.createElement('img');
        img.className = 'term-preview-img';
        img.alt = fileName;
        img.title = '双击全屏预览';
        img.decoding = 'async';
        img.draggable = false;
        img.src = objUrl;

        const openCurrentInLightbox = (): void => {
            openImageLightbox(objUrl, fileName, img.naturalWidth, img.naturalHeight);
        };

        const markLoaded = (): void => {
            requestAnimationFrame(() => {
                img.classList.add('is-loaded');
            });
        };

        fullscreenBtn.addEventListener('click', openCurrentInLightbox);
        img.addEventListener('dblclick', (ev: MouseEvent) => {
            ev.preventDefault();
            ev.stopPropagation();
            openCurrentInLightbox();
        });
        img.addEventListener('load', () => {
            markLoaded();
            const w = img.naturalWidth;
            const h = img.naturalHeight;
            const metaItems: string[] = [];
            if (w > 0 && h > 0) {
                metaItems.push(`${w} × ${h}`);
                updateArtifactDimensions(sessionId, filePath, w, h);
            }
            if (size > 0) metaItems.push(formatFileSize(size));
            setMetaItems(metaItems);
        });
        img.addEventListener('error', () => {
            img.classList.add('is-loaded');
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

    function renderMarkdownPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        markdownRawMode = false;
        setContentMode(null);
        setDetailHeader(data.path, data.name);
        modeActionsEl.replaceChildren();

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'quiet-button term-preview-mode-btn';
        toggleBtn.textContent = '原文';
        modeActionsEl.append(toggleBtn);

        const metaItems = ['Markdown', formatFileSize(data.size)];
        if (data.truncated) metaItems.push('已截断');
        setMetaItems(metaItems);
        subbarEl.hidden = false;

        const baseDir = dirnameOf(data.path);
        const renderBody = (): void => {
            contentEl.replaceChildren();
            if (data.truncated) {
                const notice = document.createElement('div');
                notice.className = 'term-preview-truncated';
                notice.textContent = '文件超过 512 KiB，仅展示前 512 KiB 内容';
                contentEl.append(notice);
            }
            if (markdownRawMode) {
                const pre = document.createElement('pre');
                pre.className = 'term-preview-code';
                pre.dataset.wrap = 'true';
                pre.textContent = data.content ?? '';
                contentEl.append(pre);
            } else {
                const article = document.createElement('article');
                article.className = 'term-preview-markdown';
                article.append(
                    renderSafeMarkdown(data.content ?? '', relPath => {
                        void loadFilePreview(relPath, baseDir, {
                            sessionId: currentDetailSessionId ?? host.getFocusedSessionId(),
                            returnTab: detailReturnTab,
                            recordArtifact: false,
                        });
                    })
                );
                contentEl.append(article);
            }
            toggleBtn.textContent = markdownRawMode ? '预览' : '原文';
            toggleBtn.setAttribute('aria-pressed', String(markdownRawMode));
        };

        toggleBtn.addEventListener('click', () => {
            markdownRawMode = !markdownRawMode;
            renderBody();
        });
        renderBody();
    }

    function renderTextPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        setContentMode(null);
        setDetailHeader(data.path, data.name);
        modeActionsEl.replaceChildren();

        const wrapBtn = document.createElement('button');
        wrapBtn.type = 'button';
        wrapBtn.className = 'quiet-button term-preview-mode-btn';
        modeActionsEl.append(wrapBtn);

        const ext = extensionOf(data.name).toUpperCase();
        const metaItems: string[] = [];
        if (ext) metaItems.push(ext);
        metaItems.push(formatFileSize(data.size));
        if (data.truncated) metaItems.push('已截断');
        setMetaItems(metaItems);
        subbarEl.hidden = false;

        contentEl.replaceChildren();
        if (data.truncated) {
            const notice = document.createElement('div');
            notice.className = 'term-preview-truncated';
            notice.textContent = '文件超过 512 KiB，仅展示前 512 KiB 内容';
            contentEl.append(notice);
        }

        const pre = document.createElement('pre');
        pre.className = 'term-preview-code';
        pre.textContent = data.content ?? '';
        contentEl.append(pre);

        const syncWrap = (): void => {
            pre.dataset.wrap = String(textWrapMode);
            wrapBtn.textContent = textWrapMode ? '取消换行' : '自动换行';
            wrapBtn.setAttribute('aria-pressed', String(textWrapMode));
        };
        wrapBtn.addEventListener('click', () => {
            textWrapMode = !textWrapMode;
            syncWrap();
        });
        syncWrap();
    }

    function renderBinaryPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        setContentMode(null);
        setDetailHeader(data.path, data.name);
        modeActionsEl.replaceChildren();
        setMetaItems(['二进制文件', formatFileSize(data.size)]);
        subbarEl.hidden = false;

        const card = document.createElement('div');
        card.className = 'term-preview-binary-card';

        const iconWrap = document.createElement('div');
        iconWrap.className = 'term-preview-binary-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        window.modelcatVisuals?.setIcon?.(iconWrap, 'file');

        const title = document.createElement('p');
        title.className = 'term-preview-binary-title';
        title.textContent = data.name;

        const desc = document.createElement('p');
        desc.className = 'term-preview-binary-desc';
        desc.textContent = '暂不支持直接预览此二进制文件';

        const actions = document.createElement('div');
        actions.className = 'term-preview-binary-actions';

        const insertAction = document.createElement('button');
        insertAction.type = 'button';
        insertAction.className = 'quiet-button term-preview-action-btn';
        insertAction.textContent = '插入路径';
        insertAction.addEventListener('click', () => insertCurrentPath());

        const copyAction = document.createElement('button');
        copyAction.type = 'button';
        copyAction.className = 'quiet-button term-preview-action-btn';
        copyAction.textContent = '复制路径';
        copyAction.addEventListener('click', () => void copyCurrentPath());

        actions.append(insertAction, copyAction);
        card.append(iconWrap, title, desc, actions);
        contentEl.replaceChildren(card);
    }

    async function loadFilePreview(
        rawPath: string,
        baseCwd?: string | null,
        opts?: OpenFilePreviewOptions
    ): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode()) return;

        const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
        const isClip = isClipboardImagePath(rawPath);
        detailReturnTab = isClip ? 'artifacts' : (opts?.returnTab ?? 'artifacts');
        currentDetailSessionId = sessionId;

        if (opts?.recordArtifact !== false && sessionId && detailReturnTab === 'artifacts') {
            upsertSessionArtifact(sessionId, {
                path: rawPath,
                baseCwd: baseCwd ?? host.getFocusedSessionCwd(),
                source: isClip ? 'pasted' : 'output',
            });
        }

        if (!drawerOpen) {
            drawerOpen = true;
            syncDrawerVisibility(true);
        }
        setViewMode('detail');
        revokeActiveImageUrl();
        detailAbort?.abort();
        const controller = new AbortController();
        detailAbort = controller;
        const seq = ++detailSeq;

        setContentMode(null);
        setDetailHeader(rawPath, basenameOf(rawPath));
        if (modeActionsEl) modeActionsEl.replaceChildren();
        if (subbarEl) subbarEl.hidden = true;
        if (contentEl) {
            const loading = document.createElement('div');
            loading.className = 'term-preview-state';
            loading.textContent = '正在加载预览…';
            contentEl.replaceChildren(loading);
        }

        const qs = new URLSearchParams();
        qs.set('path', rawPath);
        const cwd = baseCwd ?? host.getFocusedSessionCwd() ?? currentDir;
        if (cwd) qs.set('cwd', cwd);

        try {
            const payload = await api<LoadedPreviewPayload>(
                `/api/terminal/file-content?${qs.toString()}`,
                undefined,
                controller.signal,
                async (response: Response): Promise<LoadedPreviewPayload> => {
                    const contentType = (response.headers.get('content-type') || '').toLowerCase();
                    if (contentType.startsWith('image/')) {
                        const blob = await response.blob();
                        const rawHeaderPath = response.headers.get('x-modelcat-file-path') || '';
                        let resolvedPath = rawPath;
                        if (rawHeaderPath) {
                            try {
                                resolvedPath = decodeURIComponent(rawHeaderPath);
                            } catch {
                                resolvedPath = rawHeaderPath;
                            }
                        }
                        const headerSize = Number(response.headers.get('x-modelcat-file-size') || '');
                        const size = Number.isFinite(headerSize) && headerSize >= 0 ? headerSize : blob.size;
                        return {
                            mode: 'image',
                            path: resolvedPath,
                            name: basenameOf(resolvedPath),
                            size,
                            mime: contentType,
                            blob,
                        };
                    }
                    const jsonData = (await response.json()) as TerminalFileJsonResponse;
                    return { mode: 'json', data: jsonData };
                }
            );

            if (seq !== detailSeq) return;

            if (payload.mode === 'image') {
                if (isClipboardImagePath(payload.path)) {
                    detailReturnTab = 'artifacts';
                }
                renderImagePreview(payload.path, payload.name, payload.size, payload.blob, sessionId);
            } else if (payload.data.kind === 'markdown') {
                renderMarkdownPreview(payload.data);
            } else if (payload.data.kind === 'text') {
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
                        setTextWrapMode: (next: boolean) => {
                            textWrapMode = next;
                        },
                    };
                    if (richKind === 'html') {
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
        } catch (err: unknown) {
            if (seq !== detailSeq || isAbortError(err)) return;
            if (contentEl) {
                const errBox = document.createElement('div');
                errBox.className = 'term-preview-state term-preview-state-error';
                const msg = document.createElement('p');
                msg.textContent = errorMessageOf(err);
                const back = document.createElement('button');
                back.type = 'button';
                back.className = 'quiet-button term-preview-retry-btn';
                back.textContent = '返回列表';
                back.addEventListener('click', () => returnToBrowser());
                errBox.append(msg, back);
                contentEl.replaceChildren(errBox);
            }
        }
    }

    function returnToBrowser(): void {
        detailAbort?.abort();
        setViewMode('browser');
        setBrowserTab(detailReturnTab);
    }

    function insertCurrentPath(): void {
        if (!currentFilePath) return;
        insertPathToFocusedTerminal(currentFilePath);
    }

    async function copyCurrentPath(): Promise<void> {
        if (!currentFilePath) return;
        try {
            await copyTextFallback(currentFilePath);
            if (copyBtn) {
                window.clearTimeout(copyResetTimer);
                copyBtn.textContent = '已复制';
                copyResetTimer = window.setTimeout(() => {
                    if (copyBtn) copyBtn.textContent = '复制路径';
                }, 1600);
            }
            host.notify('已复制文件路径');
        } catch {
            host.notify('复制文件路径失败', 'error');
        }
    }

    function openDrawer(opts?: { forceRefresh?: boolean }): void {
        if (host.isRemoteMode() || !host.hasSessions()) return;
        const wasOpen = drawerOpen;
        drawerOpen = true;
        if (!wasOpen) {
            syncDrawerVisibility(true);
        }
        if (viewMode === 'browser') {
            syncBrowserModeUi();
            if (browserTab === 'artifacts') {
                renderArtifactsList();
            } else {
                const target = followSessionCwd
                    ? (host.getFocusedSessionCwd() || currentDir)
                    : (currentDir || host.getFocusedSessionCwd() || '');
                if (!wasOpen || opts?.forceRefresh || target !== currentDir || !dirEntries.length) {
                    void loadDirectory(target);
                } else {
                    renderWorkspaceList();
                }
            }
        }
    }

    function closeDrawer(restoreFocus = false): void {
        cancelActiveResize?.();
        closeLightbox(false);
        if (!drawerOpen) return;
        drawerOpen = false;
        browserAbort?.abort();
        detailAbort?.abort();
        pendingCloseReset = true;
        syncDrawerVisibility(true);
        if (restoreFocus) {
            host.focusActiveTerminal();
        }
    }

    function toggleDrawer(): void {
        if (drawerOpen) {
            closeDrawer(true);
        } else {
            setViewMode('browser');
            openDrawer({ forceRefresh: true });
        }
    }

    function isFocusInsidePreviewInteractive(): boolean {
        const active = document.activeElement;
        if (!(active instanceof HTMLElement) || !drawerEl || !drawerEl.contains(active)) {
            return false;
        }
        return (
            active.tagName === 'INPUT'
            || active.tagName === 'TEXTAREA'
            || active.tagName === 'SELECT'
            || active.isContentEditable
        );
    }

    function refocusTerminalIfAppropriate(): void {
        if (!host.isPageVisible() || host.isQuickLaunchOpen()) return;
        if (isFocusInsidePreviewInteractive()) return;
        host.focusActiveTerminal();
    }

    function showLocalImagePreview(
        saved: TerminalClipboardImageResponse,
        blob: Blob,
        opts?: { sessionId?: string | null; pinBottom?: boolean }
    ): void {
        detailAbort?.abort();
        detailSeq += 1;
        detailReturnTab = 'artifacts';
        const sessionId = opts?.sessionId ?? host.getFocusedSessionId();
        currentDetailSessionId = sessionId;
        const pinBottom = Boolean(opts?.pinBottom);

        if (!drawerOpen) {
            drawerOpen = true;
            syncDrawerVisibility(true, { pinBottom });
        } else if (pinBottom) {
            host.scrollFocusedToBottom();
            requestAnimationFrame(() => {
                host.scrollFocusedToBottom();
            });
        }
        setViewMode('detail');
        renderImagePreview(
            saved.path,
            saved.name || basenameOf(saved.path),
            Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size,
            blob,
            sessionId
        );
    }

    async function handleClipboardImageFile(file: File): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode() || !host.hasSessions()) return;
        if (uploadingImage) return;
        if (file.size <= 0) {
            host.notify('剪贴板图片内容为空', 'error');
            refocusTerminalIfAppropriate();
            return;
        }
        if (file.size > MAX_CLIPBOARD_IMAGE_BYTES) {
            host.notify('图片超过 15 MiB 限制，无法粘贴保存', 'error');
            refocusTerminalIfAppropriate();
            return;
        }
        uploadingImage = true;
        const targetSessionId = host.getFocusedSessionId();
        const targetSessionCwd = host.getFocusedSessionCwd();
        refocusTerminalIfAppropriate();
        try {
            const rawMime = (file.type || '').trim().toLowerCase();
            const uploadBody: Blob = (rawMime.startsWith('image/') || rawMime === 'application/octet-stream')
                ? file
                : file.slice(0, file.size, 'application/octet-stream');
            const saved = await api<TerminalClipboardImageResponse>('/api/terminal/clipboard-image', uploadBody);
            if (saved.path) {
                const escaped = shellEscapePath(saved.path);
                const finalSize = Number.isFinite(saved.size) && saved.size > 0 ? saved.size : file.size;
                if (targetSessionId) {
                    upsertSessionArtifact(targetSessionId, {
                        path: saved.path,
                        baseCwd: targetSessionCwd,
                        name: saved.name || basenameOf(saved.path),
                        source: 'pasted',
                        size: finalSize,
                        previewBlob: file,
                    });
                }
                host.insertInputToFocused(`${escaped} `);
                host.scrollFocusedToBottom();
                refocusTerminalIfAppropriate();
                host.notify('已保存截图并填入路径');
                showLocalImagePreview(saved, file, { sessionId: targetSessionId, pinBottom: true });
                host.scrollFocusedToBottom();
                refocusTerminalIfAppropriate();
                requestAnimationFrame(() => {
                    host.scrollFocusedToBottom();
                    refocusTerminalIfAppropriate();
                    requestAnimationFrame(() => {
                        host.scrollFocusedToBottom();
                        refocusTerminalIfAppropriate();
                    });
                });
            }
        } catch (err: unknown) {
            host.notify(`保存截图失败：${errorMessageOf(err)}`, 'error');
        } finally {
            uploadingImage = false;
            refocusTerminalIfAppropriate();
        }
    }

    // --- Event Wiring ---
    host.toggleBtn?.addEventListener('click', () => toggleDrawer());
    closeBrowserBtn?.addEventListener('click', () => closeDrawer(true));
    closeDetailBtn?.addEventListener('click', () => closeDrawer(true));
    backBtn?.addEventListener('click', () => returnToBrowser());
    insertBtn?.addEventListener('click', () => insertCurrentPath());
    copyBtn?.addEventListener('click', () => void copyCurrentPath());

    artifactsTabBtn?.addEventListener('click', () => {
        setBrowserTab('artifacts');
    });
    workspaceTabBtn?.addEventListener('click', () => {
        setBrowserTab('workspace');
    });

    upBtn?.addEventListener('click', () => {
        if (!parentDir) return;
        followSessionCwd = false;
        void loadDirectory(parentDir);
    });
    homeBtn?.addEventListener('click', () => {
        const focusedCwd = host.getFocusedSessionCwd();
        if (!focusedCwd) return;
        followSessionCwd = true;
        void loadDirectory(focusedCwd);
    });
    refreshBtn?.addEventListener('click', () => {
        const target = currentDir || host.getFocusedSessionCwd() || '';
        void loadDirectory(target);
    });
    filterAllBtn?.addEventListener('click', () => {
        filterMode = 'all';
        renderWorkspaceList();
    });
    filterImagesBtn?.addEventListener('click', () => {
        filterMode = 'images';
        renderWorkspaceList();
    });
    searchInput?.addEventListener('input', () => {
        renderWorkspaceList();
    });

    window.addEventListener('resize', () => {
        if (drawerOpen) {
            applyDrawerWidth();
        }
        if (lightboxOpen) {
            applyLightboxZoom(false);
        }
    });

    attachGrabToPan(
        lightboxViewportEl,
        () => isLightboxPannable(),
        ts => {
            lightboxLastPanEndAt = ts;
        }
    );

    lightboxImgEl?.addEventListener('load', () => {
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

    lightboxZoomOutBtn?.addEventListener('click', () => stepLightboxZoom(-1));
    lightboxZoomInBtn?.addEventListener('click', () => stepLightboxZoom(1));
    lightboxZoomPctBtn?.addEventListener('click', () => {
        zoomLightbox('reset');
    });
    lightboxFitBtn?.addEventListener('click', () => {
        zoomLightbox('reset');
    });
    lightboxCloseBtn?.addEventListener('click', () => {
        closeLightbox(true);
    });
    lightboxViewportEl?.addEventListener('click', (ev: MouseEvent) => {
        if (!lightboxOpen) return;
        if (performance.now() - lightboxLastPanEndAt < 200) return;
        if (ev.target === lightboxImgEl) return;
        closeLightbox(true);
    });
    lightboxEl?.addEventListener('wheel', (ev: WheelEvent) => {
        if (!lightboxOpen) return;
        const isModifierZoom = ev.ctrlKey || ev.metaKey;
        const isUnpannedWheelZoom = !isLightboxPannable()
            && Math.abs(ev.deltaY) >= 4
            && Math.abs(ev.deltaY) >= Math.abs(ev.deltaX);
        if (!isModifierZoom && !isUnpannedWheelZoom) return;
        ev.preventDefault();
        const fitScale = computeLightboxFitScale();
        const minScale = computeLightboxMinScale();
        const current = lightboxZoomMode === 'fit' ? fitScale : lightboxScale;
        const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
        lightboxZoomMode = 'scale';
        lightboxScale = Math.max(minScale, Math.min(LIGHTBOX_MAX_SCALE, current * factor));
        applyLightboxZoom(false);
    }, { passive: false });

    syncBrowserModeUi();

    // --- Drawer Resizer Drag + Keyboard ---
    if (resizerEl && drawerEl) {
        let activeDragPointerId: number | null = null;
        let dragStartX = 0;
        let dragStartWidth = 0;

        const onWindowPointerMove = (ev: PointerEvent): void => {
            if (activeDragPointerId === null || ev.pointerId !== activeDragPointerId) return;
            ev.preventDefault();
            const deltaX = dragStartX - ev.clientX;
            const nextWidth = clampPreviewWidth(dragStartWidth + deltaX);
            savePersistedWidth(nextWidth);
            drawerEl.style.setProperty('--term-preview-width', `${nextWidth}px`);
        };

        const finishDrag = (ev?: PointerEvent): void => {
            if (activeDragPointerId === null) return;
            if (ev && ev.pointerId !== activeDragPointerId) return;
            const releasedPointerId = activeDragPointerId;
            activeDragPointerId = null;
            resizerEl.dataset.dragging = 'false';
            host.workspaceBodyEl.dataset.previewResizing = 'false';
            window.removeEventListener('pointermove', onWindowPointerMove);
            window.removeEventListener('pointerup', finishDrag);
            window.removeEventListener('pointercancel', finishDrag);
            window.removeEventListener('blur', onWindowBlur);
            try {
                if (resizerEl.hasPointerCapture?.(releasedPointerId)) {
                    resizerEl.releasePointerCapture(releasedPointerId);
                }
            } catch {
                // Ignore release error
            }
            host.onDrawerGeometryChange(true);
        };

        const onWindowBlur = (): void => {
            finishDrag();
        };

        cancelActiveResize = () => {
            finishDrag();
        };

        resizerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
            if (ev.button !== 0 || !drawerOpen) return;
            ev.preventDefault();
            if (activeDragPointerId !== null) {
                finishDrag();
            }
            host.onDrawerGeometryStart(false);
            activeDragPointerId = ev.pointerId;
            dragStartX = ev.clientX;
            dragStartWidth = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            resizerEl.dataset.dragging = 'true';
            host.workspaceBodyEl.dataset.previewResizing = 'true';
            window.addEventListener('pointermove', onWindowPointerMove);
            window.addEventListener('pointerup', finishDrag);
            window.addEventListener('pointercancel', finishDrag);
            window.addEventListener('blur', onWindowBlur);
            try {
                resizerEl.setPointerCapture(ev.pointerId);
            } catch {
                // Ignore capture error; window fallback listeners handle drag lifecycle
            }
        });

        resizerEl.addEventListener('pointermove', onWindowPointerMove);
        resizerEl.addEventListener('pointerup', finishDrag);
        resizerEl.addEventListener('pointercancel', finishDrag);
        resizerEl.addEventListener('lostpointercapture', finishDrag);

        resizerEl.addEventListener('dblclick', () => {
            if (!drawerOpen) return;
            host.onDrawerGeometryStart(false);
            savePersistedWidth(null);
            applyDrawerWidth();
            host.onDrawerGeometryChange(true);
        });

        resizerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (!drawerOpen) return;
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
            ev.preventDefault();
            host.onDrawerGeometryStart(false);
            const current = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            const delta = ev.key === 'ArrowLeft' ? 24 : -24;
            const nextWidth = clampPreviewWidth(current + delta);
            savePersistedWidth(nextWidth);
            drawerEl.style.setProperty('--term-preview-width', `${nextWidth}px`);
            host.onDrawerGeometryChange(true);
        });
    }

    // --- Capture-Phase Cmd+V Clipboard Image Paste ---
    host.root.addEventListener('paste', (ev: ClipboardEvent) => {
        if (!host.isPageVisible() || host.isRemoteMode() || host.isQuickLaunchOpen() || !host.hasSessions()) {
            return;
        }
        const target = ev.target;
        if (target instanceof HTMLElement) {
            // Allow normal paste in search/form inputs outside xterm's hidden textarea.
            if (
                (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
                && !target.classList.contains('xterm-helper-textarea')
                && !target.closest('.xterm')
            ) {
                return;
            }
        }
        const imageFile = extractClipboardImageFile(ev.clipboardData);
        if (!imageFile) {
            if (
                target instanceof HTMLTextAreaElement
                && target.classList.contains('xterm-helper-textarea')
            ) {
                window.setTimeout(() => {
                    if (target.isConnected) {
                        target.value = '';
                    }
                }, 0);
            }
            return;
        }

        ev.preventDefault();
        ev.stopPropagation();
        void handleClipboardImageFile(imageFile);
    }, true);

    // --- Drag-and-Drop Image onto Terminal Stage ---
    let fileDragDepth = 0;

    function hasExternalFileTransfer(ev: DragEvent): boolean {
        if (host.isSlotDragging()) return false;
        const dt = ev.dataTransfer;
        if (!dt) return false;
        const types = Array.from(dt.types || []);
        if (types.includes('application/x-modelcat-term-slot')) return false;
        return types.includes('Files');
    }

    function clearStageDropHighlight(): void {
        fileDragDepth = 0;
        delete host.stageEl.dataset.imageDrop;
    }

    host.stageEl.addEventListener('dragenter', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        ev.preventDefault();
        fileDragDepth += 1;
        host.stageEl.dataset.imageDrop = 'true';
    });

    host.stageEl.addEventListener('dragover', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
        host.stageEl.dataset.imageDrop = 'true';
    });

    host.stageEl.addEventListener('dragleave', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev)) return;
        fileDragDepth = Math.max(0, fileDragDepth - 1);
        if (fileDragDepth === 0) {
            delete host.stageEl.dataset.imageDrop;
        }
    });

    host.stageEl.addEventListener('drop', (ev: DragEvent) => {
        if (!hasExternalFileTransfer(ev) || host.isRemoteMode() || !host.hasSessions()) return;
        clearStageDropHighlight();
        const files = ev.dataTransfer?.files;
        if (!files || files.length === 0) return;
        let imageFile: File | null = null;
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
        void handleClipboardImageFile(imageFile);
    });

    interface PendingArtifactBatch {
        cwd: string | null;
        paths: Set<string>;
        timer: number;
    }

    const pendingArtifactBatches = new Map<string, PendingArtifactBatch>();
    const closedSessionIds = new Set<string>();

    function hasMatchingPastedArtifact(sessionId: string, candidatePath: string): boolean {
        const list = sessionArtifacts.get(sessionId);
        if (!list || list.length === 0) return false;
        const base = basenameOf(candidatePath);
        if (!base) return false;
        const isBare = !candidatePath.includes('/');
        const isClip = isClipboardImagePath(candidatePath);
        return list.some(item =>
            item.source === 'pasted'
            && item.name === base
            && (isBare || isClip || item.path === candidatePath)
        );
    }

    function hasExistingArtifact(sessionId: string, candidatePath: string, cwd: string | null): boolean {
        const list = sessionArtifacts.get(sessionId);
        if (!list || list.length === 0) return false;
        const resolved = resolveArtifactPath(candidatePath, cwd);
        return list.some(item => item.id === resolved || item.path === resolved);
    }

    async function flushArtifactStatBatch(sessionId: string): Promise<void> {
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
            const resp = await api<TerminalFilesStatResponse>('/api/terminal/files-stat', {
                paths,
                cwd,
            });
            if (closedSessionIds.has(sessionId)) return;
            const existing = Array.isArray(resp?.existing) ? resp.existing : [];
            for (const item of existing) {
                if (!item?.path) continue;
                if (hasMatchingPastedArtifact(sessionId, item.path)) continue;
                upsertSessionArtifact(sessionId, {
                    path: item.path,
                    baseCwd: cwd,
                    name: item.name || basenameOf(item.path),
                    source: 'output',
                    size: typeof item.size === 'number' ? item.size : undefined,
                });
            }
        } catch {
            // Silently ignore transient stat errors; never insert unverified ghost artifacts.
        }
    }

    return {
        isOpen: () => drawerOpen && host.hasSessions() && !host.isRemoteMode(),
        isLightboxOpen: () => lightboxOpen,
        closeLightbox,
        zoomLightbox,
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        openFilePath: (rawPath: string, baseCwd?: string | null, opts?: OpenFilePreviewOptions) =>
            loadFilePreview(rawPath, baseCwd, opts),
        onFocusedSessionChanged(_sessionId: string | null, cwd: string | null): void {
            syncArtifactsCountBadge();
            if (!drawerOpen || viewMode !== 'browser') return;
            if (browserTab === 'artifacts') {
                renderArtifactsList();
                return;
            }
            if (followSessionCwd && cwd && cwd !== currentDir) {
                void loadDirectory(cwd);
            }
        },
        onSessionClosed(sessionId: string): void {
            closedSessionIds.add(sessionId);
            const batch = pendingArtifactBatches.get(sessionId);
            if (batch) {
                window.clearTimeout(batch.timer);
                pendingArtifactBatches.delete(sessionId);
            }
            const viewingClosedSession = currentDetailSessionId === sessionId && viewMode === 'detail';
            revokeSessionObjectUrls(sessionId);
            const list = sessionArtifacts.get(sessionId);
            if (list) {
                for (const item of list) {
                    item.previewBlob = undefined;
                }
                sessionArtifacts.delete(sessionId);
            }
            if (viewingClosedSession) {
                resetDetailState();
            }
            syncArtifactsCountBadge();
            if (drawerOpen && viewMode === 'browser' && browserTab === 'artifacts') {
                renderArtifactsList();
            }
        },
        recordTerminalOutputLine(sessionId: string, strippedLine: string, cwd: string | null): void {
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
                    batch = { cwd, paths: new Set<string>(), timer: 0 };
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
        },
        syncRemoteMode(isRemote: boolean): void {
            if (isRemote && drawerOpen) {
                drawerOpen = false;
                browserAbort?.abort();
                resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: true });
        },
        syncHasSessions(hasSessions: boolean): void {
            if (!hasSessions) {
                browserAbort?.abort();
                resetDetailState();
            }
            syncDrawerVisibility(false, { immediateCleanup: !hasSessions });
            if (hasSessions && drawerOpen && !host.isRemoteMode() && viewMode === 'browser') {
                if (browserTab === 'artifacts') {
                    renderArtifactsList();
                } else if (!dirEntries.length) {
                    const target = followSessionCwd
                        ? (host.getFocusedSessionCwd() || currentDir)
                        : (currentDir || host.getFocusedSessionCwd() || '');
                    void loadDirectory(target);
                }
            }
        },
        onWorkspaceHide(): void {
            cancelActiveResize?.();
            closeLightbox(false);
            clearStageDropHighlight();
            browserAbort?.abort();
            detailAbort?.abort();
        },
        handleClipboardImageFile,
    };
}
