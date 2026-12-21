export const MAX_FIND_MATCHES = 2000;

export interface PreviewFindOptions {
    getSearchRoot: () => HTMLElement | null;
    onOpenChange?: (open: boolean) => void;
    onCloseFocus?: () => void;
}

export interface PreviewFindController {
    barEl: HTMLDivElement;
    isOpen: () => boolean;
    isSupported: () => boolean;
    setSupported: (supported: boolean) => void;
    open: () => void;
    close: (restoreFocus?: boolean) => boolean;
    reset: () => void;
    refresh: () => void;
    next: () => void;
    prev: () => void;
}

interface TextSegment {
    node: Text;
    start: number;
    end: number;
}

interface MatchSlice {
    start: number;
    end: number;
    matchId: number;
}

const EXCLUDED_SELECTOR = '.term-code-ln, .term-preview-truncated, script, style, iframe, [aria-hidden="true"]';
const BLOCK_BOUNDARY_SELECTOR = '.term-code-src, p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, .term-json-row, .term-json-string-block';

function findBlockGroupKey(node: Text, root: HTMLElement): Element {
    const parent = node.parentElement;
    if (!parent) return root;
    const block = parent.closest(BLOCK_BOUNDARY_SELECTOR);
    if (block && root.contains(block)) {
        return block;
    }
    return root;
}

export function clearFindHighlights(root: HTMLElement | null): void {
    if (!root) return;
    const marks = root.querySelectorAll('mark.term-find-hit');
    if (marks.length === 0) return;
    const touchedParents = new Set<Node>();
    for (let i = 0; i < marks.length; i++) {
        const mark = marks[i];
        const parent = mark.parentNode;
        if (!parent) continue;
        touchedParents.add(parent);
        const text = document.createTextNode(mark.textContent ?? '');
        parent.replaceChild(text, mark);
    }
    for (const parent of touchedParents) {
        parent.normalize();
    }
}

export function createPreviewFindController(opts: PreviewFindOptions): PreviewFindController {
    const barEl = document.createElement('div');
    barEl.className = 'term-preview-find-bar';
    barEl.setAttribute('role', 'search');
    barEl.setAttribute('aria-label', '在文件中查找');
    barEl.hidden = true;

    const inputEl = document.createElement('input');
    inputEl.type = 'search';
    inputEl.className = 'term-preview-find-input';
    inputEl.placeholder = '在文件中查找…';
    inputEl.setAttribute('aria-label', '在文件中查找');
    inputEl.autocomplete = 'off';
    inputEl.spellcheck = false;

    const caseBtn = document.createElement('button');
    caseBtn.type = 'button';
    caseBtn.className = 'quiet-button term-preview-find-btn term-preview-find-case';
    caseBtn.textContent = 'Aa';
    caseBtn.title = '区分大小写';
    caseBtn.setAttribute('aria-label', '区分大小写');
    caseBtn.setAttribute('aria-pressed', 'false');

    const countEl = document.createElement('span');
    countEl.className = 'term-preview-find-count';
    countEl.setAttribute('aria-live', 'polite');

    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'quiet-button term-preview-find-btn';
    prevBtn.dataset.findNav = 'prev';
    prevBtn.textContent = '↑';
    prevBtn.title = '上一个匹配 (Shift+Enter)';
    prevBtn.setAttribute('aria-label', '上一个匹配');
    prevBtn.disabled = true;

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'quiet-button term-preview-find-btn';
    nextBtn.dataset.findNav = 'next';
    nextBtn.textContent = '↓';
    nextBtn.title = '下一个匹配 (Enter)';
    nextBtn.setAttribute('aria-label', '下一个匹配');
    nextBtn.disabled = true;

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'quiet-button term-preview-find-btn term-preview-find-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭查找 (Esc)';
    closeBtn.setAttribute('aria-label', '关闭查找');

    barEl.append(inputEl, caseBtn, countEl, prevBtn, nextBtn, closeBtn);

    let openState = false;
    let supported = false;
    let caseSensitive = false;
    let debounceTimer = 0;
    let matchGroups: HTMLElement[][] = [];
    let currentIndex = -1;
    let capped = false;

    function cancelDebounce(): void {
        if (debounceTimer) {
            window.clearTimeout(debounceTimer);
            debounceTimer = 0;
        }
    }

    function updateCounterUi(): void {
        const query = inputEl.value;
        const total = matchGroups.length;
        const hasMatches = total > 0;
        prevBtn.disabled = !hasMatches;
        nextBtn.disabled = !hasMatches;

        if (!query) {
            countEl.textContent = '';
            delete countEl.dataset.empty;
            return;
        }
        if (!hasMatches) {
            countEl.textContent = '无匹配';
            countEl.dataset.empty = 'true';
            return;
        }
        delete countEl.dataset.empty;
        const displayIdx = currentIndex >= 0 ? currentIndex + 1 : 1;
        countEl.textContent = `${displayIdx} / ${total}${capped ? '+' : ''}`;
    }

    function setCurrentMatch(nextIdx: number, scroll = true): void {
        if (currentIndex >= 0 && currentIndex < matchGroups.length) {
            for (const el of matchGroups[currentIndex]) {
                el.classList.remove('is-current');
            }
        }
        if (matchGroups.length === 0) {
            currentIndex = -1;
            updateCounterUi();
            return;
        }
        const normalized = ((nextIdx % matchGroups.length) + matchGroups.length) % matchGroups.length;
        currentIndex = normalized;
        const activeGroup = matchGroups[currentIndex];
        for (const el of activeGroup) {
            el.classList.add('is-current');
        }
        if (scroll && activeGroup[0]) {
            try {
                activeGroup[0].scrollIntoView({ block: 'center', inline: 'nearest' });
            } catch {
                // Ignore scroll errors in non-layout environments
            }
        }
        updateCounterUi();
    }

    function runSearch(scrollToFirst = true): void {
        cancelDebounce();
        const root = opts.getSearchRoot();
        clearFindHighlights(root);
        matchGroups = [];
        currentIndex = -1;
        capped = false;

        const query = inputEl.value;
        if (!openState || !supported || !root || !query) {
            updateCounterUi();
            return;
        }

        const needle = caseSensitive ? query : query.toLowerCase();
        if (!needle) {
            updateCounterUi();
            return;
        }

        // Collect eligible text nodes grouped by their block container so matches spanning
        // adjacent syntax token <span> elements (e.g. "func main") highlight cleanly.
        const groups = new Map<Element, Text[]>();
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node: Node): number {
                if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
                const parent = node.parentElement;
                if (!parent || parent.closest(EXCLUDED_SELECTOR)) {
                    return NodeFilter.FILTER_REJECT;
                }
                return NodeFilter.FILTER_ACCEPT;
            },
        });

        let walked: Node | null;
        while ((walked = walker.nextNode()) !== null) {
            const textNode = walked as Text;
            const key = findBlockGroupKey(textNode, root);
            let list = groups.get(key);
            if (!list) {
                list = [];
                groups.set(key, list);
            }
            list.push(textNode);
        }

        let totalMatches = 0;

        for (const textNodes of groups.values()) {
            if (capped) break;
            const segments: TextSegment[] = [];
            let combined = '';
            for (let i = 0; i < textNodes.length; i++) {
                const node = textNodes[i];
                const val = node.nodeValue ?? '';
                if (!val) continue;
                const start = combined.length;
                combined += val;
                segments.push({ node, start, end: combined.length });
            }
            if (!combined) continue;

            const haystack = caseSensitive ? combined : combined.toLowerCase();
            const blockMatches: Array<{ start: number; end: number; matchId: number }> = [];
            let searchFrom = 0;
            while (searchFrom <= haystack.length - needle.length) {
                const found = haystack.indexOf(needle, searchFrom);
                if (found < 0) break;
                if (totalMatches >= MAX_FIND_MATCHES) {
                    capped = true;
                    break;
                }
                const matchId = totalMatches;
                totalMatches += 1;
                blockMatches.push({ start: found, end: found + needle.length, matchId });
                matchGroups.push([]);
                searchFrom = found + needle.length;
            }
            if (blockMatches.length === 0) continue;

            // Map overlapping slices onto each text node and wrap in <mark>.
            for (let s = 0; s < segments.length; s++) {
                const seg = segments[s];
                const slices: MatchSlice[] = [];
                for (let m = 0; m < blockMatches.length; m++) {
                    const bm = blockMatches[m];
                    if (bm.end <= seg.start) continue;
                    if (bm.start >= seg.end) break;
                    slices.push({
                        start: Math.max(bm.start, seg.start) - seg.start,
                        end: Math.min(bm.end, seg.end) - seg.start,
                        matchId: bm.matchId,
                    });
                }
                if (slices.length === 0) continue;
                const parent = seg.node.parentNode;
                if (!parent) continue;
                const raw = seg.node.nodeValue ?? '';
                const frag = document.createDocumentFragment();
                let cursor = 0;
                for (let k = 0; k < slices.length; k++) {
                    const sl = slices[k];
                    if (sl.start > cursor) {
                        frag.append(document.createTextNode(raw.slice(cursor, sl.start)));
                    }
                    const mark = document.createElement('mark');
                    mark.className = 'term-find-hit';
                    mark.dataset.findIdx = String(sl.matchId);
                    mark.textContent = raw.slice(sl.start, sl.end);
                    matchGroups[sl.matchId].push(mark);
                    frag.append(mark);
                    cursor = sl.end;
                }
                if (cursor < raw.length) {
                    frag.append(document.createTextNode(raw.slice(cursor)));
                }
                parent.replaceChild(frag, seg.node);
            }
        }

        if (matchGroups.length > 0) {
            setCurrentMatch(0, scrollToFirst);
        } else {
            updateCounterUi();
        }
    }

    function scheduleSearch(): void {
        cancelDebounce();
        debounceTimer = window.setTimeout(() => {
            debounceTimer = 0;
            runSearch(true);
        }, 50);
    }

    function open(): void {
        if (!supported) return;
        const wasOpen = openState;
        openState = true;
        barEl.hidden = false;
        if (!wasOpen) {
            opts.onOpenChange?.(true);
        }
        if (inputEl.value) {
            runSearch(true);
        } else {
            updateCounterUi();
        }
        inputEl.focus({ preventScroll: true });
        inputEl.select();
    }

    function close(restoreFocus = false): boolean {
        cancelDebounce();
        const wasOpen = openState;
        openState = false;
        barEl.hidden = true;
        clearFindHighlights(opts.getSearchRoot());
        matchGroups = [];
        currentIndex = -1;
        capped = false;
        updateCounterUi();
        if (wasOpen) {
            opts.onOpenChange?.(false);
            if (restoreFocus) {
                opts.onCloseFocus?.();
            }
        }
        return wasOpen;
    }

    function reset(): void {
        inputEl.value = '';
        close(false);
    }

    function next(): void {
        if (!openState || !supported) return;
        if (debounceTimer) {
            runSearch(true);
            return;
        }
        if (matchGroups.length === 0) return;
        setCurrentMatch(currentIndex + 1, true);
    }

    function prev(): void {
        if (!openState || !supported) return;
        if (debounceTimer) {
            runSearch(true);
            return;
        }
        if (matchGroups.length === 0) return;
        setCurrentMatch(currentIndex - 1, true);
    }

    function setSupported(nextSupported: boolean): void {
        supported = nextSupported;
        if (!supported && openState) {
            close(false);
        }
    }

    function refresh(): void {
        if (openState && supported && inputEl.value) {
            runSearch(false);
        }
    }

    inputEl.addEventListener('input', () => scheduleSearch());
    inputEl.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'Enter') {
            ev.preventDefault();
            ev.stopPropagation();
            if (ev.shiftKey) {
                prev();
            } else {
                next();
            }
            return;
        }
        if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            close(true);
        }
    });

    caseBtn.addEventListener('click', () => {
        caseSensitive = !caseSensitive;
        caseBtn.setAttribute('aria-pressed', String(caseSensitive));
        runSearch(true);
        inputEl.focus({ preventScroll: true });
    });

    prevBtn.addEventListener('click', () => prev());
    nextBtn.addEventListener('click', () => next());
    closeBtn.addEventListener('click', () => close(true));

    return {
        barEl,
        isOpen: () => openState,
        isSupported: () => supported,
        setSupported,
        open,
        close,
        reset,
        refresh,
        next,
        prev,
    };
}
