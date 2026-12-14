import type {
    ApiCallFn,
    NotifyFn,
    XtermBufferLine,
    XtermLink,
    XtermLinkProvider,
    XtermTerminal,
} from './types';

export type PreviewFileKind = 'dir' | 'image' | 'markdown' | 'text' | 'binary';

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
    getFocusedSessionCwd: () => string | null;
    focusSlotElement: (target: EventTarget | null) => void;
    insertInputToFocused: (data: string) => boolean;
    focusActiveTerminal: () => void;
    onDrawerGeometryChange: (forceResize: boolean) => void;
    onDrawerGeometryDrag: () => void;
}

export interface TerminalPreviewController {
    isOpen: () => boolean;
    open: (opts?: { forceRefresh?: boolean }) => void;
    close: (restoreFocus?: boolean) => void;
    toggle: () => void;
    openFilePath: (rawPath: string, baseCwd?: string | null) => Promise<void>;
    onFocusedSessionChanged: (cwd: string | null) => void;
    syncRemoteMode: (isRemote: boolean) => void;
    syncHasSessions: (hasSessions: boolean) => void;
    onWorkspaceHide: () => void;
    handleClipboardImageFile: (file: File) => Promise<void>;
}

const STORAGE_PREVIEW_WIDTH_KEY = 'modelcat.terminal.previewWidth';
const MIN_PREVIEW_WIDTH_PX = 280;
const MAX_PREVIEW_WIDTH_PX = 520;
const MIN_STAGE_WIDTH_PX = 240;
const MAX_CLIPBOARD_IMAGE_BYTES = 15 * 1024 * 1024;

const PREVIEWABLE_EXTENSIONS = new Set([
    'png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'bmp', 'ico',
    'md', 'mdx',
    'txt', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml',
    'rs', 'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs',
    'go', 'py', 'sh', 'bash', 'zsh', 'css', 'scss', 'html', 'htm',
    'csv', 'tsv', 'diff', 'patch', 'xml', 'sql',
    'c', 'h', 'cc', 'cpp', 'hpp', 'java', 'kt', 'swift', 'rb', 'php', 'lua',
    'ini', 'cfg', 'conf', 'env', 'lock', 'proto', 'graphql', 'vue', 'svelte',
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
    const matches: DetectedPathMatch[] = [];
    // Matches absolute paths, ~/ paths, relative paths, or bare filenames with extension
    const tokenRe = /(?:~\/|\/(?:Users|Volumes|tmp|var|private|opt|etc|home|root)\/|\.\.?\/|[A-Za-z0-9._-]+\/)?[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*\.[A-Za-z0-9]{1,12}(?::\d+(?::\d+)?)?/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(lineText)) !== null) {
        const raw = m[0];
        const before = lineText.slice(Math.max(0, m.index - 24), m.index);
        const path = isPreviewablePathCandidate(raw, before);
        if (!path) continue;
        matches.push({
            index: m.index,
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

    let drawerOpen = false;
    let viewMode: 'browser' | 'detail' = 'browser';
    let filterMode: 'all' | 'images' = 'all';
    let followSessionCwd = true;
    let currentDir = '';
    let parentDir: string | null = null;
    let dirEntries: TerminalFileEntry[] = [];
    let browserLoading = false;
    let browserError = '';
    let browserSeq = 0;
    let browserAbort: AbortController | null = null;

    let currentFilePath = '';
    let currentFileName = '';
    let activeImageObjectUrl: string | null = null;
    let imageZoomActual = false;
    let markdownRawMode = false;
    let textWrapMode = true;
    let detailSeq = 0;
    let detailAbort: AbortController | null = null;
    let copyResetTimer = 0;
    let uploadingImage = false;
    let persistedWidthPx: number | null = null;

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
            Math.min(MAX_PREVIEW_WIDTH_PX, Math.floor(bodyWidth - MIN_STAGE_WIDTH_PX))
        );
        return Math.max(MIN_PREVIEW_WIDTH_PX, Math.min(maxAllowed, Math.round(rawWidth)));
    }

    function applyDrawerWidth(): void {
        if (!drawerEl) return;
        if (persistedWidthPx !== null) {
            const clamped = clampPreviewWidth(persistedWidthPx);
            drawerEl.style.setProperty('--term-preview-width', `${clamped}px`);
        } else {
            drawerEl.style.removeProperty('--term-preview-width');
        }
    }

    loadPersistedWidth();
    applyDrawerWidth();

    function revokeActiveImageUrl(): void {
        if (activeImageObjectUrl) {
            try {
                URL.revokeObjectURL(activeImageObjectUrl);
            } catch {
                // Ignore revoke errors
            }
            activeImageObjectUrl = null;
        }
    }

    function resetDetailState(): void {
        detailAbort?.abort();
        detailSeq += 1;
        revokeActiveImageUrl();
        imageZoomActual = false;
        setDetailHeader('', '');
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

    function syncDrawerVisibility(forceResize: boolean): void {
        const visible = drawerOpen && host.hasSessions() && !host.isRemoteMode();
        if (drawerEl) drawerEl.hidden = !visible;
        if (resizerEl) resizerEl.hidden = !visible;
        host.workspaceBodyEl.dataset.previewOpen = String(visible);
        if (visible) {
            applyDrawerWidth();
        } else {
            revokeActiveImageUrl();
        }
        syncToggleButton();
        host.onDrawerGeometryChange(forceResize);
    }

    function setViewMode(next: 'browser' | 'detail'): void {
        viewMode = next;
        if (browserViewEl) browserViewEl.hidden = next !== 'browser';
        if (detailViewEl) detailViewEl.hidden = next !== 'detail';
        if (next === 'browser') {
            revokeActiveImageUrl();
        }
    }

    function iconNameForKind(kind: PreviewFileKind): string {
        if (kind === 'dir') return 'folder';
        if (kind === 'image') return 'image';
        if (kind === 'markdown') return 'draft';
        if (kind === 'text') return 'log';
        return 'file';
    }

    function renderBrowserList(): void {
        if (!listEl) return;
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
                    void loadFilePreview(entry.path);
                }
            });
            frag.append(item);
        }
        listEl.append(frag);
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
        renderBrowserList();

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
            renderBrowserList();
        } catch (err: unknown) {
            if (seq !== browserSeq || isAbortError(err)) return;
            browserLoading = false;
            browserError = errorMessageOf(err);
            renderBrowserList();
        }
    }

    function setDetailHeader(filePath: string, fileName: string): void {
        currentFilePath = filePath;
        currentFileName = fileName || basenameOf(filePath);
        if (filenameEl) {
            filenameEl.textContent = currentFileName;
            filenameEl.title = filePath;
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
        blob: Blob
    ): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        revokeActiveImageUrl();
        const objUrl = URL.createObjectURL(blob);
        activeImageObjectUrl = objUrl;
        imageZoomActual = false;

        setDetailHeader(filePath, fileName);
        modeActionsEl.replaceChildren();

        const zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'quiet-button term-preview-mode-btn';
        zoomBtn.textContent = '原尺寸';
        zoomBtn.title = '切换原尺寸与适配显示';
        modeActionsEl.append(zoomBtn);

        const canvas = document.createElement('div');
        canvas.className = 'term-preview-image-canvas';
        canvas.dataset.zoom = 'fit';

        const img = document.createElement('img');
        img.className = 'term-preview-img';
        img.alt = fileName;
        img.decoding = 'async';
        img.src = objUrl;

        const updateZoomUi = (): void => {
            canvas.dataset.zoom = imageZoomActual ? 'actual' : 'fit';
            zoomBtn.textContent = imageZoomActual ? '适配' : '原尺寸';
            zoomBtn.setAttribute('aria-pressed', String(imageZoomActual));
        };
        const toggleZoom = (): void => {
            imageZoomActual = !imageZoomActual;
            updateZoomUi();
        };

        zoomBtn.addEventListener('click', toggleZoom);
        img.addEventListener('click', toggleZoom);
        img.addEventListener('load', () => {
            const w = img.naturalWidth;
            const h = img.naturalHeight;
            const metaItems: string[] = [];
            if (w > 0 && h > 0) metaItems.push(`${w} × ${h}`);
            if (size > 0) metaItems.push(formatFileSize(size));
            setMetaItems(metaItems);
        });
        img.addEventListener('error', () => {
            setMetaItems(size > 0 ? [formatFileSize(size)] : []);
        });

        setMetaItems(size > 0 ? [formatFileSize(size)] : []);
        subbarEl.hidden = false;
        canvas.append(img);
        contentEl.replaceChildren(canvas);
    }

    function renderMarkdownPreview(data: TerminalFileJsonResponse): void {
        if (!contentEl || !modeActionsEl || !subbarEl) return;
        markdownRawMode = false;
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
                        void loadFilePreview(relPath, baseDir);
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

    async function loadFilePreview(rawPath: string, baseCwd?: string | null): Promise<void> {
        const api = host.getApi();
        if (!api || host.isRemoteMode()) return;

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
                renderImagePreview(payload.path, payload.name, payload.size, payload.blob);
            } else if (payload.data.kind === 'markdown') {
                renderMarkdownPreview(payload.data);
            } else if (payload.data.kind === 'text') {
                renderTextPreview(payload.data);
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
        const target = currentDir || host.getFocusedSessionCwd() || '';
        if (!dirEntries.length || !currentDir) {
            void loadDirectory(target);
        } else {
            renderBrowserList();
        }
    }

    function insertCurrentPath(): void {
        if (!currentFilePath) return;
        const escaped = shellEscapePath(currentFilePath);
        if (host.insertInputToFocused(`${escaped} `)) {
            host.focusActiveTerminal();
            host.notify('已将路径插入终端');
        } else {
            host.notify('当前没有可输入的运行中终端会话', 'error');
        }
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
            const target = followSessionCwd
                ? (host.getFocusedSessionCwd() || currentDir)
                : (currentDir || host.getFocusedSessionCwd() || '');
            if (!wasOpen || opts?.forceRefresh || target !== currentDir || !dirEntries.length) {
                void loadDirectory(target);
            }
        }
    }

    function closeDrawer(restoreFocus = false): void {
        if (!drawerOpen) return;
        drawerOpen = false;
        browserAbort?.abort();
        resetDetailState();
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

    function showLocalImagePreview(saved: TerminalClipboardImageResponse, blob: Blob): void {
        detailAbort?.abort();
        detailSeq += 1;
        if (!drawerOpen) {
            drawerOpen = true;
            syncDrawerVisibility(true);
        }
        setViewMode('detail');
        renderImagePreview(
            saved.path,
            saved.name || basenameOf(saved.path),
            Number.isFinite(saved.size) && saved.size > 0 ? saved.size : blob.size,
            blob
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
        refocusTerminalIfAppropriate();
        try {
            const rawMime = (file.type || '').trim().toLowerCase();
            const uploadBody: Blob = (rawMime.startsWith('image/') || rawMime === 'application/octet-stream')
                ? file
                : file.slice(0, file.size, 'application/octet-stream');
            const saved = await api<TerminalClipboardImageResponse>('/api/terminal/clipboard-image', uploadBody);
            if (saved.path) {
                const escaped = shellEscapePath(saved.path);
                host.insertInputToFocused(`${escaped} `);
                refocusTerminalIfAppropriate();
                host.notify('已保存截图并填入路径');
                showLocalImagePreview(saved, file);
                refocusTerminalIfAppropriate();
                requestAnimationFrame(() => {
                    refocusTerminalIfAppropriate();
                    requestAnimationFrame(() => {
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
        renderBrowserList();
    });
    filterImagesBtn?.addEventListener('click', () => {
        filterMode = 'images';
        renderBrowserList();
    });
    searchInput?.addEventListener('input', () => {
        renderBrowserList();
    });

    // --- Drawer Resizer Drag + Keyboard ---
    if (resizerEl && drawerEl) {
        let activeDragPointerId: number | null = null;
        let dragStartX = 0;
        let dragStartWidth = 0;

        const finishDrag = (ev?: PointerEvent): void => {
            if (activeDragPointerId === null) return;
            if (ev && ev.pointerId !== activeDragPointerId) return;
            activeDragPointerId = null;
            resizerEl.dataset.dragging = 'false';
            host.workspaceBodyEl.dataset.previewResizing = 'false';
            if (ev) {
                try {
                    resizerEl.releasePointerCapture(ev.pointerId);
                } catch {
                    // Ignore release error
                }
            }
            host.onDrawerGeometryChange(true);
        };

        resizerEl.addEventListener('pointerdown', (ev: PointerEvent) => {
            if (ev.button !== 0 || !drawerOpen) return;
            ev.preventDefault();
            activeDragPointerId = ev.pointerId;
            dragStartX = ev.clientX;
            dragStartWidth = drawerEl.getBoundingClientRect().width || persistedWidthPx || 360;
            resizerEl.dataset.dragging = 'true';
            host.workspaceBodyEl.dataset.previewResizing = 'true';
            try {
                resizerEl.setPointerCapture(ev.pointerId);
            } catch {
                // Ignore capture error
            }
        });

        resizerEl.addEventListener('pointermove', (ev: PointerEvent) => {
            if (activeDragPointerId === null || ev.pointerId !== activeDragPointerId) return;
            ev.preventDefault();
            const deltaX = dragStartX - ev.clientX;
            const nextWidth = clampPreviewWidth(dragStartWidth + deltaX);
            savePersistedWidth(nextWidth);
            drawerEl.style.setProperty('--term-preview-width', `${nextWidth}px`);
            host.onDrawerGeometryDrag();
        });

        resizerEl.addEventListener('pointerup', finishDrag);
        resizerEl.addEventListener('pointercancel', finishDrag);

        resizerEl.addEventListener('dblclick', () => {
            savePersistedWidth(null);
            applyDrawerWidth();
            host.onDrawerGeometryChange(true);
        });

        resizerEl.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
            ev.preventDefault();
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
        if (!imageFile) return;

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

    return {
        isOpen: () => drawerOpen && host.hasSessions() && !host.isRemoteMode(),
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        openFilePath: (rawPath: string, baseCwd?: string | null) => loadFilePreview(rawPath, baseCwd),
        onFocusedSessionChanged(cwd: string | null): void {
            if (!drawerOpen || !followSessionCwd || viewMode !== 'browser') return;
            if (cwd && cwd !== currentDir) {
                void loadDirectory(cwd);
            }
        },
        syncRemoteMode(isRemote: boolean): void {
            if (isRemote && drawerOpen) {
                drawerOpen = false;
                browserAbort?.abort();
                resetDetailState();
            }
            syncDrawerVisibility(false);
        },
        syncHasSessions(hasSessions: boolean): void {
            if (!hasSessions) {
                browserAbort?.abort();
                resetDetailState();
            }
            syncDrawerVisibility(false);
            if (hasSessions && drawerOpen && !host.isRemoteMode() && viewMode === 'browser' && !dirEntries.length) {
                const target = followSessionCwd
                    ? (host.getFocusedSessionCwd() || currentDir)
                    : (currentDir || host.getFocusedSessionCwd() || '');
                void loadDirectory(target);
            }
        },
        onWorkspaceHide(): void {
            clearStageDropHighlight();
            browserAbort?.abort();
            detailAbort?.abort();
        },
        handleClipboardImageFile,
    };
}
