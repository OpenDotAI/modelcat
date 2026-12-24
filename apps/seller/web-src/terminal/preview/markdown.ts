import { renderHighlightedMarkdownCode } from './highlight';

export function openExternalUrl(href: string): void {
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

type TableAlign = 'left' | 'center' | 'right' | null;

function splitGfmTableRow(rawLine: string): string[] {
    let s = rawLine.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);

    const cells: string[] = [];
    let current = '';
    let inCode = false;
    for (let idx = 0; idx < s.length; idx++) {
        const ch = s[idx];
        if (ch === '\\' && idx + 1 < s.length && s[idx + 1] === '|' && !inCode) {
            current += '|';
            idx += 1;
            continue;
        }
        if (ch === '`') {
            inCode = !inCode;
            current += ch;
            continue;
        }
        if (ch === '|' && !inCode) {
            cells.push(current.trim());
            current = '';
            continue;
        }
        current += ch;
    }
    cells.push(current.trim());
    return cells;
}

function parseGfmTableDelimiterRow(rawLine: string): TableAlign[] | null {
    const trimmed = rawLine.trim();
    if (!trimmed || !trimmed.includes('|')) return null;
    const cells = splitGfmTableRow(trimmed);
    if (cells.length === 0) return null;
    const aligns: TableAlign[] = [];
    for (const cell of cells) {
        if (!/^:?-+:?$/.test(cell)) return null;
        const left = cell.startsWith(':');
        const right = cell.endsWith(':');
        if (left && right) aligns.push('center');
        else if (right) aligns.push('right');
        else if (left) aligns.push('left');
        else aligns.push(null);
    }
    return aligns;
}

function isGfmTableStart(lines: readonly string[], idx: number): TableAlign[] | null {
    if (idx + 1 >= lines.length) return null;
    const headerLine = lines[idx];
    if (!headerLine.includes('|')) return null;
    const aligns = parseGfmTableDelimiterRow(lines[idx + 1]);
    if (!aligns || aligns.length === 0) return null;
    const headers = splitGfmTableRow(headerLine);
    if (headers.length !== aligns.length) return null;
    return aligns;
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

        // Fenced code block (supports ``` or ~~~, optional space before lang, c++/c#/objective-c/info strings)
        const fenceMatch = trimmed.match(/^(`{3,}|~{3,})\s*([^\s`~]*)/);
        if (fenceMatch) {
            const fenceChar = fenceMatch[1][0];
            const fenceLen = fenceMatch[1].length;
            const lang = fenceMatch[2] || '';
            const codeLines: string[] = [];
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
            renderHighlightedMarkdownCode(code, codeLines.join('\n'), lang);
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

        // GFM pipe table
        const tableAligns = isGfmTableStart(lines, i);
        if (tableAligns) {
            const headerCells = splitGfmTableRow(lines[i]);
            const wrap = document.createElement('div');
            wrap.className = 'term-md-table-wrap';
            const table = document.createElement('table');
            table.className = 'term-md-table';

            const thead = document.createElement('thead');
            const headTr = document.createElement('tr');
            for (let col = 0; col < tableAligns.length; col++) {
                const th = document.createElement('th');
                const align = tableAligns[col];
                if (align) th.style.textAlign = align;
                appendInlineMarkdown(th, headerCells[col] ?? '', onOpenRelativeFile);
                headTr.append(th);
            }
            thead.append(headTr);
            table.append(thead);

            const tbody = document.createElement('tbody');
            i += 2;
            while (i < lines.length) {
                const rowLine = lines[i];
                const rowTrimmed = rowLine.trim();
                if (
                    !rowTrimmed
                    || !rowLine.includes('|')
                    || /^\s*(?:#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(rowLine)
                ) {
                    break;
                }
                const cells = splitGfmTableRow(rowLine);
                const tr = document.createElement('tr');
                for (let col = 0; col < tableAligns.length; col++) {
                    const td = document.createElement('td');
                    const align = tableAligns[col];
                    if (align) td.style.textAlign = align;
                    appendInlineMarkdown(td, cells[col] ?? '', onOpenRelativeFile);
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

        // Paragraph
        const paraLines: string[] = [];
        while (
            i < lines.length
            && lines[i].trim() !== ''
            && !/^\s*(?:#{1,4}\s+|```|>\s?|[-*+]\s+|\d+\.\s+|(?:---+|\*\*\*+|___+)$)/.test(lines[i])
            && !isGfmTableStart(lines, i)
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
