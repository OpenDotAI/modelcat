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
