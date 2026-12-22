import type { NotifyFn } from '../../types';
import { renderHighlightedCodeView } from './highlight';

export type RichPreviewKind = 'html' | 'json' | 'jsonl';

export interface RichPreviewData {
    path: string;
    name: string;
    size: number;
    truncated: boolean;
    content: string | null;
}

export interface RichPreviewRenderContext {
    contentEl: HTMLElement;
    modeActionsEl: HTMLElement;
    subbarEl: HTMLElement;
    setContentMode: (mode: string | null) => void;
    setMetaItems: (items: string[]) => void;
    formatFileSize: (bytes: number) => string;
    copyText: (text: string) => Promise<void>;
    notify: NotifyFn;
    getTextWrapMode: () => boolean;
    setTextWrapMode: (next: boolean) => void;
    onBodyRendered?: (opts: { findSupported: boolean; fullscreenSupported: boolean }) => void;
}

const MAX_TREE_NODES = 3000;
const MAX_TREE_DEPTH = 32;
const LONG_STRING_CHAR_LIMIT = 240;
const LONG_STRING_PREVIEW_LINES = 5;
const DEFAULT_AUTO_EXPAND_DEPTH = 2;

function extensionOf(nameOrPath: string): string {
    const clean = nameOrPath.replace(/\/+$/, '');
    const slash = clean.lastIndexOf('/');
    const base = slash >= 0 ? clean.slice(slash + 1) : clean;
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
}

export function detectRichPreviewKind(nameOrPath: string): RichPreviewKind | null {
    const ext = extensionOf(nameOrPath);
    if (ext === 'html' || ext === 'htm') return 'html';
    if (ext === 'json') return 'json';
    if (ext === 'jsonl') return 'jsonl';
    return null;
}

function createBanner(text: string, tone: 'info' | 'warn' = 'info'): HTMLDivElement {
    const el = document.createElement('div');
    el.className = 'term-preview-truncated';
    if (tone === 'warn') {
        el.dataset.tone = 'warn';
    }
    el.textContent = text;
    return el;
}

function createModeButton(label: string, title?: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiet-button term-preview-mode-btn';
    btn.textContent = label;
    if (title) btn.title = title;
    return btn;
}

function createSegmentedPair(
    leftLabel: string,
    rightLabel: string,
    initialActive: 'left' | 'right',
    onSelect: (side: 'left' | 'right') => void
): {
    group: HTMLDivElement;
    leftBtn: HTMLButtonElement;
    rightBtn: HTMLButtonElement;
    setActive: (side: 'left' | 'right') => void;
} {
    const group = document.createElement('div');
    group.className = 'term-preview-mode-group';
    group.setAttribute('role', 'group');

    const leftBtn = document.createElement('button');
    leftBtn.type = 'button';
    leftBtn.className = 'term-preview-mode-seg';
    leftBtn.textContent = leftLabel;

    const rightBtn = document.createElement('button');
    rightBtn.type = 'button';
    rightBtn.className = 'term-preview-mode-seg';
    rightBtn.textContent = rightLabel;

    const setActive = (side: 'left' | 'right'): void => {
        leftBtn.setAttribute('aria-pressed', String(side === 'left'));
        rightBtn.setAttribute('aria-pressed', String(side === 'right'));
    };

    leftBtn.addEventListener('click', () => {
        setActive('left');
        onSelect('left');
    });
    rightBtn.addEventListener('click', () => {
        setActive('right');
        onSelect('right');
    });

    setActive(initialActive);
    group.append(leftBtn, rightBtn);
    return { group, leftBtn, rightBtn, setActive };
}

function createSourceCodeView(
    rawText: string,
    filename: string,
    langHint: string,
    ctx: RichPreviewRenderContext
): { el: HTMLDivElement; wrapBtn: HTMLButtonElement } {
    const highlighted = renderHighlightedCodeView(rawText, {
        filename,
        langHint,
        wrap: ctx.getTextWrapMode(),
    });
    const el = highlighted.el;

    const wrapBtn = createModeButton('');
    const syncWrap = (): void => {
        const wrap = ctx.getTextWrapMode();
        el.dataset.wrap = String(wrap);
        wrapBtn.textContent = wrap ? '取消换行' : '自动换行';
        wrapBtn.setAttribute('aria-pressed', String(wrap));
    };
    wrapBtn.addEventListener('click', () => {
        ctx.setTextWrapMode(!ctx.getTextWrapMode());
        syncWrap();
    });
    syncWrap();

    return { el, wrapBtn };
}

// ============================================================================
// HTML Sandboxed Preview (.html / .htm)
// ============================================================================

const HTML_PREVIEW_CSP_META =
    '<meta http-equiv="Content-Security-Policy" content="frame-src \'none\'; child-src \'none\'; form-action \'none\';">';

function findUncommentedTagEnd(html: string, tagRegex: RegExp): number {
    let pos = 0;
    while (pos < html.length) {
        const commentIdx = html.indexOf('<!--', pos);
        const slice = commentIdx >= 0 ? html.slice(pos, commentIdx) : html.slice(pos);
        const match = tagRegex.exec(slice);
        if (match) {
            return pos + match.index + match[0].length;
        }
        if (commentIdx < 0) break;
        const commentEnd = html.indexOf('-->', commentIdx + 4);
        if (commentEnd < 0) break;
        pos = commentEnd + 3;
    }
    return -1;
}

export function injectHtmlPreviewCsp(rawHtml: string): string {
    // Only search for <head>/<html>/<!doctype> before any <body/<script/<style tag so
    // literal strings inside inline scripts can never trick the insertion point.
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

export function renderHtmlRichPreview(
    data: RichPreviewData,
    ctx: RichPreviewRenderContext
): void {
    const rawHtml = data.content ?? '';
    let viewMode: 'preview' | 'source' = 'preview';

    const metaItems = ['HTML', ctx.formatFileSize(data.size)];
    if (data.truncated) metaItems.push('已截断');
    ctx.setMetaItems(metaItems);
    ctx.subbarEl.hidden = false;

    const renderBody = (): void => {
        ctx.modeActionsEl.replaceChildren();
        ctx.contentEl.replaceChildren();

        const seg = createSegmentedPair(
            '预览',
            '源码',
            viewMode === 'preview' ? 'left' : 'right',
            side => {
                const next = side === 'left' ? 'preview' : 'source';
                if (next !== viewMode) {
                    viewMode = next;
                    renderBody();
                }
            }
        );

        if (data.truncated) {
            ctx.contentEl.append(createBanner('文件较大已截断，预览内容可能不完整'));
        }

        if (viewMode === 'preview') {
            ctx.setContentMode('html-preview');
            ctx.modeActionsEl.append(seg.group);

            const wrap = document.createElement('div');
            wrap.className = 'term-preview-html-frame-wrap';

            const iframe = document.createElement('iframe');
            iframe.className = 'term-preview-html-frame';
            // Strictly opaque null-origin sandbox: allow scripts/CSS/SVG/Canvas,
            // zero access to host DOM, cookies, storage, top navigation, or popups.
            // Inject CSP blocking nested iframes and form submissions.
            iframe.setAttribute('sandbox', 'allow-scripts');
            iframe.setAttribute('referrerpolicy', 'no-referrer');
            iframe.setAttribute('title', data.name || 'HTML 预览');
            iframe.srcdoc = injectHtmlPreviewCsp(rawHtml);

            wrap.append(iframe);
            ctx.contentEl.append(wrap);
            ctx.onBodyRendered?.({ findSupported: false, fullscreenSupported: true });
        } else {
            ctx.setContentMode(null);
            const { el, wrapBtn } = createSourceCodeView(rawHtml, data.name || data.path, 'html', ctx);
            ctx.modeActionsEl.append(wrapBtn, seg.group);
            ctx.contentEl.append(el);
            ctx.onBodyRendered?.({ findSupported: true, fullscreenSupported: true });
        }
    };

    renderBody();
}

// ============================================================================
// JSON / JSONL Collapsible Syntax-Highlighted Tree Viewer
// ============================================================================

interface CollapsibleController {
    depth: number;
    setCollapsed: (collapsed: boolean) => void;
}

interface TreeBuildBudget {
    count: number;
    limitReached: boolean;
    controllers: CollapsibleController[];
    onLimitReached?: () => void;
}

interface JsonlLineEntry {
    lineNumber: number;
    raw: string;
    valid: boolean;
    value?: unknown;
}

function isPlainContainer(value: unknown): value is Record<string, unknown> | unknown[] {
    return value !== null && typeof value === 'object';
}

function summarizeContainerCount(value: Record<string, unknown> | unknown[]): {
    open: string;
    close: string;
    count: number;
    badgeText: string;
} {
    if (Array.isArray(value)) {
        return {
            open: '[',
            close: ']',
            count: value.length,
            badgeText: `[ ${value.length} 项 ]`,
        };
    }
    const keys = Object.keys(value);
    return {
        open: '{',
        close: '}',
        count: keys.length,
        badgeText: `{ ${keys.length} 项 }`,
    };
}

function buildTruncatedStringPreview(normalized: string): {
    preview: string;
    needsExpand: boolean;
} {
    const lines = normalized.split('\n');
    let clipped = normalized;
    let needsExpand = false;

    if (lines.length > LONG_STRING_PREVIEW_LINES) {
        clipped = lines.slice(0, LONG_STRING_PREVIEW_LINES).join('\n');
        needsExpand = true;
    }
    if (clipped.length > LONG_STRING_CHAR_LIMIT) {
        clipped = clipped.slice(0, LONG_STRING_CHAR_LIMIT).trimEnd();
        needsExpand = true;
    }
    return { preview: clipped, needsExpand };
}

function createPunct(text: string): HTMLSpanElement {
    const span = document.createElement('span');
    span.className = 'term-json-punct';
    span.textContent = text;
    return span;
}

function createCollapsibleTextBlock(normalized: string, extraTextClass?: string): HTMLElement {
    const { preview, needsExpand } = buildTruncatedStringPreview(normalized);

    const wrap = document.createElement('div');
    wrap.className = 'term-json-string-block';

    const textEl = document.createElement('div');
    textEl.className = extraTextClass ? `term-json-multiline ${extraTextClass}` : 'term-json-multiline';
    textEl.textContent = needsExpand ? `${preview}…` : normalized;
    wrap.append(textEl);

    if (needsExpand) {
        let expanded = false;
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'term-json-string-toggle';
        const charCountLabel = normalized.length.toLocaleString('en-US');
        toggleBtn.textContent = `展开全文 (${charCountLabel} 字符)`;
        toggleBtn.setAttribute('aria-expanded', 'false');

        toggleBtn.addEventListener('click', () => {
            expanded = !expanded;
            textEl.textContent = expanded ? normalized : `${preview}…`;
            toggleBtn.textContent = expanded ? '收起文本' : `展开全文 (${charCountLabel} 字符)`;
            toggleBtn.setAttribute('aria-expanded', String(expanded));
            wrap.dataset.expanded = String(expanded);
        });

        wrap.append(toggleBtn);
    }

    return wrap;
}

function createStringValueNode(raw: string): HTMLElement {
    const hasNewlines = raw.includes('\n') || raw.includes('\r');
    const isLong = raw.length > LONG_STRING_CHAR_LIMIT;

    if (!hasNewlines && !isLong) {
        const span = document.createElement('span');
        span.className = 'term-json-string';
        span.textContent = JSON.stringify(raw);
        return span;
    }

    const normalized = raw.replace(/\r\n?/g, '\n');
    return createCollapsibleTextBlock(normalized);
}

function createPrimitiveValueNode(value: unknown): HTMLElement {
    if (typeof value === 'string') {
        return createStringValueNode(value);
    }
    const span = document.createElement('span');
    if (typeof value === 'number') {
        span.className = 'term-json-number';
        span.textContent = String(value);
    } else if (typeof value === 'boolean') {
        span.className = 'term-json-boolean';
        span.textContent = value ? 'true' : 'false';
    } else if (value === null) {
        span.className = 'term-json-null';
        span.textContent = 'null';
    } else {
        span.className = 'term-json-null';
        span.textContent = String(value);
    }
    return span;
}

function createKeySpan(key: string): HTMLSpanElement {
    const keySpan = document.createElement('span');
    keySpan.className = 'term-json-key';
    keySpan.textContent = JSON.stringify(key);
    return keySpan;
}

function buildJsonTreeNode(
    value: unknown,
    depth: number,
    budget: TreeBuildBudget,
    opts?: {
        keyName?: string;
        indexLabel?: string;
        trailingComma?: boolean;
        defaultCollapsed?: boolean;
    }
): HTMLElement {
    budget.count += 1;

    const trailing = opts?.trailingComma ?? false;

    const appendPrefix = (header: HTMLElement): void => {
        if (opts?.indexLabel) {
            const idxBadge = document.createElement('span');
            idxBadge.className = 'term-json-line-index';
            idxBadge.textContent = opts.indexLabel;
            header.append(idxBadge);
        }
        if (opts?.keyName !== undefined) {
            header.append(createKeySpan(opts.keyName), createPunct(': '));
        }
    };

    if (!isPlainContainer(value)) {
        const row = document.createElement('div');
        row.className = 'term-json-row';

        const spacer = document.createElement('span');
        spacer.className = 'term-json-caret-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        row.append(spacer);

        const content = document.createElement('div');
        content.className = 'term-json-leaf';
        appendPrefix(content);
        content.append(createPrimitiveValueNode(value));
        if (trailing) content.append(createPunct(','));
        row.append(content);
        return row;
    }

    const summary = summarizeContainerCount(value);

    // Empty container or max depth fallback: render inline without toggle caret.
    if (summary.count === 0 || depth >= MAX_TREE_DEPTH) {
        const row = document.createElement('div');
        row.className = 'term-json-row';

        const spacer = document.createElement('span');
        spacer.className = 'term-json-caret-spacer';
        spacer.setAttribute('aria-hidden', 'true');
        row.append(spacer);

        const content = document.createElement('div');
        content.className = 'term-json-leaf';
        appendPrefix(content);
        if (summary.count === 0) {
            content.append(createPunct(`${summary.open}${summary.close}`));
        } else {
            const badge = document.createElement('span');
            badge.className = 'term-json-badge';
            badge.textContent = summary.badgeText;
            badge.title = '嵌套层级较深，请切换源码查看完整结构';
            content.append(badge);
        }
        if (trailing) content.append(createPunct(','));
        row.append(content);
        return row;
    }

    const nodeEl = document.createElement('div');
    nodeEl.className = 'term-json-node';

    const headerRow = document.createElement('div');
    headerRow.className = 'term-json-row term-json-branch-head';

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'term-json-toggle';
    toggleBtn.setAttribute('aria-label', '展开或折叠节点');

    const caretSpan = document.createElement('span');
    caretSpan.className = 'term-json-caret';
    caretSpan.setAttribute('aria-hidden', 'true');
    caretSpan.textContent = '▾';
    toggleBtn.append(caretSpan);

    headerRow.append(toggleBtn);

    const headContent = document.createElement('div');
    headContent.className = 'term-json-head-content';
    appendPrefix(headContent);

    const openBrace = createPunct(summary.open);
    const collapsedBadge = document.createElement('button');
    collapsedBadge.type = 'button';
    collapsedBadge.className = 'term-json-badge term-json-badge-btn';
    collapsedBadge.textContent = summary.badgeText;
    collapsedBadge.title = '点击展开';

    const collapsedComma = trailing ? createPunct(',') : null;

    headContent.append(openBrace, collapsedBadge);
    if (collapsedComma) headContent.append(collapsedComma);
    headerRow.append(headContent);

    const childrenEl = document.createElement('div');
    childrenEl.className = 'term-json-children';

    const closeRow = document.createElement('div');
    closeRow.className = 'term-json-row term-json-close-row';
    const closeSpacer = document.createElement('span');
    closeSpacer.className = 'term-json-caret-spacer';
    closeSpacer.setAttribute('aria-hidden', 'true');
    closeRow.append(closeSpacer, createPunct(trailing ? `${summary.close},` : summary.close));

    const initialCollapsed = opts?.defaultCollapsed ?? (depth >= DEFAULT_AUTO_EXPAND_DEPTH);
    let collapsed = initialCollapsed;
    let childrenBuilt = false;

    const ensureChildrenBuilt = (): void => {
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
                        trailingComma: i < value.length - 1,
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
                        trailingComma: i < entries.length - 1,
                    })
                );
            }
        }
        childrenEl.append(childFrag);
        if (budget.limitReached) {
            budget.onLimitReached?.();
        }
    };

    const applyCollapsed = (next: boolean): void => {
        if (!next) {
            ensureChildrenBuilt();
        }
        collapsed = next;
        nodeEl.dataset.collapsed = String(collapsed);
        toggleBtn.setAttribute('aria-expanded', String(!collapsed));
        caretSpan.textContent = collapsed ? '▸' : '▾';
        openBrace.hidden = collapsed;
        collapsedBadge.hidden = !collapsed;
        if (collapsedComma) collapsedComma.hidden = !collapsed;
        childrenEl.hidden = collapsed;
        closeRow.hidden = collapsed;
    };

    toggleBtn.addEventListener('click', () => applyCollapsed(!collapsed));
    collapsedBadge.addEventListener('click', () => applyCollapsed(false));

    budget.controllers.push({
        depth,
        setCollapsed: applyCollapsed,
    });
    applyCollapsed(initialCollapsed);

    nodeEl.append(headerRow, childrenEl, closeRow);
    return nodeEl;
}

function parseJsonlEntries(rawText: string): JsonlLineEntry[] {
    const normalized = rawText.replace(/\r\n?/g, '\n');
    const lines = normalized.split('\n');
    const entries: JsonlLineEntry[] = [];
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (!line.trim()) continue;
        try {
            const value: unknown = JSON.parse(line);
            entries.push({
                lineNumber: entries.length + 1,
                raw: line,
                valid: true,
                value,
            });
        } catch {
            entries.push({
                lineNumber: entries.length + 1,
                raw: line,
                valid: false,
            });
        }
    }
    return entries;
}

function buildPrettyJsonForCopy(
    kind: 'json' | 'jsonl',
    rawText: string,
    parsedSingle: { ok: true; value: unknown } | { ok: false },
    jsonlEntries: JsonlLineEntry[]
): string {
    if (kind === 'json') {
        if (parsedSingle.ok) {
            return JSON.stringify(parsedSingle.value, null, 2);
        }
        return rawText;
    }
    if (!jsonlEntries.length) return rawText;
    return jsonlEntries
        .map(entry => (entry.valid ? JSON.stringify(entry.value, null, 2) : entry.raw))
        .join('\n\n');
}

function summarizeRootMeta(value: unknown): string {
    if (Array.isArray(value)) return `${value.length} 项`;
    if (value !== null && typeof value === 'object') {
        return `${Object.keys(value).length} 个字段`;
    }
    return '';
}

export function renderJsonRichPreview(
    data: RichPreviewData,
    kind: 'json' | 'jsonl',
    ctx: RichPreviewRenderContext
): void {
    const rawText = data.content ?? '';

    let parsedSingle: { ok: true; value: unknown } | { ok: false; error: string } = {
        ok: false,
        error: '',
    };
    let jsonlEntries: JsonlLineEntry[] = [];
    let hasFormattedView = false;

    if (kind === 'json') {
        try {
            const parsed: unknown = JSON.parse(rawText);
            parsedSingle = { ok: true, value: parsed };
            hasFormattedView = true;
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            parsedSingle = { ok: false, error: msg };
            hasFormattedView = false;
        }
    } else {
        jsonlEntries = parseJsonlEntries(rawText);
        hasFormattedView = jsonlEntries.length > 0;
    }

    let viewMode: 'formatted' | 'source' = hasFormattedView ? 'formatted' : 'source';
    let copyTimer = 0;

    const metaItems: string[] = [kind === 'jsonl' ? 'JSONL' : 'JSON'];
    if (kind === 'json' && parsedSingle.ok) {
        const summary = summarizeRootMeta(parsedSingle.value);
        if (summary) metaItems.push(summary);
    } else if (kind === 'jsonl') {
        metaItems.push(`${jsonlEntries.length} 条记录`);
    }
    metaItems.push(ctx.formatFileSize(data.size));
    if (data.truncated) metaItems.push('已截断');
    ctx.setMetaItems(metaItems);
    ctx.subbarEl.hidden = false;

    const renderBody = (): void => {
        ctx.modeActionsEl.replaceChildren();
        ctx.contentEl.replaceChildren();
        ctx.setContentMode(null);

        const copyFormattedBtn = createModeButton('复制格式化', '复制格式化后的 JSON 内容');
        copyFormattedBtn.addEventListener('click', () => {
            const formatted = buildPrettyJsonForCopy(
                kind,
                rawText,
                parsedSingle.ok ? parsedSingle : { ok: false },
                jsonlEntries
            );
            void ctx.copyText(formatted).then(
                () => {
                    window.clearTimeout(copyTimer);
                    copyFormattedBtn.textContent = '已复制';
                    copyTimer = window.setTimeout(() => {
                        if (copyFormattedBtn.isConnected) {
                            copyFormattedBtn.textContent = '复制格式化';
                        }
                    }, 1600);
                    ctx.notify('已复制格式化 JSON');
                },
                () => {
                    ctx.notify('复制失败', 'error');
                }
            );
        });

        const seg = hasFormattedView
            ? createSegmentedPair(
                '格式化',
                '源码',
                viewMode === 'formatted' ? 'left' : 'right',
                side => {
                    const next = side === 'left' ? 'formatted' : 'source';
                    if (next !== viewMode) {
                        viewMode = next;
                        renderBody();
                    }
                }
            )
            : null;

        if (data.truncated) {
            const msg = kind === 'json' && !parsedSingle.ok
                ? '文件较大已截断，无法完整解析 JSON，已切换为源码视图'
                : '文件较大已截断，预览内容可能不完整';
            ctx.contentEl.append(createBanner(msg));
        } else if (kind === 'json' && !parsedSingle.ok && rawText.trim().length > 0) {
            const shortErr = parsedSingle.error ? `（${parsedSingle.error.slice(0, 120)}）` : '';
            ctx.contentEl.append(createBanner(`JSON 格式解析失败，已回退为源码视图${shortErr}`, 'warn'));
        }

        if (viewMode === 'formatted' && hasFormattedView) {
            let limitNoticeEl: HTMLDivElement | null = null;
            let treeAppended = false;
            const showLimitNotice = (): void => {
                if (limitNoticeEl || !treeAppended) return;
                limitNoticeEl = createBanner(
                    `已达到结构化预览上限（${MAX_TREE_NODES.toLocaleString('en-US')} 项），其余内容可切换至源码视图查看`
                );
                limitNoticeEl.classList.add('term-json-limit-notice');
                ctx.contentEl.append(limitNoticeEl);
            };

            const budget: TreeBuildBudget = {
                count: 0,
                limitReached: false,
                controllers: [],
                onLimitReached: showLimitNotice,
            };

            const treeEl = document.createElement('div');
            treeEl.className = 'term-json-tree';
            treeEl.setAttribute('role', 'tree');

            if (kind === 'json' && parsedSingle.ok) {
                treeEl.append(
                    buildJsonTreeNode(parsedSingle.value, 0, budget, {
                        defaultCollapsed: false,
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
                    const entryWrap = document.createElement('div');
                    entryWrap.className = 'term-jsonl-entry';

                    if (entry.valid) {
                        entryWrap.append(
                            buildJsonTreeNode(entry.value, 0, budget, {
                                indexLabel: `#${entry.lineNumber}`,
                                defaultCollapsed: !autoExpandEntries,
                            })
                        );
                    } else {
                        budget.count += 1;
                        const invalidRow = document.createElement('div');
                        invalidRow.className = 'term-json-row term-jsonl-invalid-row';

                        const spacer = document.createElement('span');
                        spacer.className = 'term-json-caret-spacer';
                        spacer.setAttribute('aria-hidden', 'true');

                        const idxBadge = document.createElement('span');
                        idxBadge.className = 'term-json-line-index';
                        idxBadge.textContent = `#${entry.lineNumber}`;

                        const rawTag = document.createElement('span');
                        rawTag.className = 'term-jsonl-raw-tag';
                        rawTag.textContent = '原文';

                        const normalizedRaw = entry.raw.replace(/\r\n?/g, '\n');
                        const isLongRaw = normalizedRaw.length > LONG_STRING_CHAR_LIMIT
                            || normalizedRaw.split('\n').length > LONG_STRING_PREVIEW_LINES;
                        let rawEl: HTMLElement;
                        if (isLongRaw) {
                            rawEl = createCollapsibleTextBlock(normalizedRaw, 'term-jsonl-raw-text');
                        } else {
                            const rawSpan = document.createElement('span');
                            rawSpan.className = 'term-jsonl-raw-text';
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

            const expandAllBtn = createModeButton('展开全部', '展开所有折叠节点');
            const collapseAllBtn = createModeButton('折叠全部', '折叠所有可折叠节点');

            const hasCollapsible = budget.controllers.length > 0;
            expandAllBtn.disabled = !hasCollapsible;
            collapseAllBtn.disabled = !hasCollapsible;

            expandAllBtn.addEventListener('click', () => {
                for (let i = 0; i < budget.controllers.length; i++) {
                    budget.controllers[i].setCollapsed(false);
                }
                if (budget.limitReached) {
                    showLimitNotice();
                }
            });
            collapseAllBtn.addEventListener('click', () => {
                if (kind === 'jsonl') {
                    for (const ctrl of budget.controllers) {
                        ctrl.setCollapsed(true);
                    }
                    return;
                }
                const hasNested = budget.controllers.some(ctrl => ctrl.depth >= 1);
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
            const { el, wrapBtn } = createSourceCodeView(rawText, data.name || data.path, 'json', ctx);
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
