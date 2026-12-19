import type { XtermTerminal } from '../types';
import { decodeLocalFileUri, detectTerminalFilePaths } from './preview/index';

interface XtermCoreBufferCell {
    hasExtendedAttrs?(): boolean;
    extended?: { urlId?: number };
}

interface XtermCoreBufferLine {
    loadCell?(x: number, cell: XtermCoreBufferCell): void;
}

interface XtermCoreAccess {
    screenElement?: HTMLElement;
    coreMouseService?: { areMouseEventsActive?: boolean };
    _mouseService?: {
        getCoords?(
            ev: MouseEvent,
            element: HTMLElement,
            cols: number,
            rows: number
        ): [number, number] | undefined;
    };
    _bufferService?: {
        buffer?: {
            lines?: { get?(index: number): XtermCoreBufferLine | undefined };
        };
    };
    _oscLinkService?: {
        getLinkData?(linkId: number): { uri?: string } | undefined;
    };
}

export interface ResolvedTerminalLink {
    kind: 'url' | 'file';
    target: string;
}

const TERMINAL_WEB_LINK_RE = /(https?|HTTPS?):\/\/[^\s"'!*(){}|\\^<>`]*[^\s"':,.!?{}|\\^~[\]`()<>]/g;

export function openTerminalExternalUrl(uri: string): void {
    const trimmed = String(uri || '').trim();
    if (!/^https?:\/\//i.test(trimmed)) return;
    if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'open-external-url', url: trimmed }, '*');
    } else {
        window.open(trimmed, '_blank', 'noopener,noreferrer');
    }
}

export function isXtermMouseTrackingActive(term: XtermTerminal): boolean {
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    if (core?.coreMouseService?.areMouseEventsActive) return true;
    if (term.modes?.mouseTrackingMode && term.modes.mouseTrackingMode !== 'none') return true;
    return Boolean(term.element?.classList.contains('enable-mouse-events'));
}

function getBufferCoordsFromMouseEvent(
    term: XtermTerminal,
    paneInnerEl: HTMLElement,
    ev: MouseEvent
): { col: number; bufferRow: number } | null {
    const active = term.buffer?.active;
    if (!active || term.cols <= 0 || term.rows <= 0) return null;
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    const screenEl = core?.screenElement ?? paneInnerEl.querySelector<HTMLElement>('.xterm-screen');
    if (!screenEl) return null;
    const coords = core?._mouseService?.getCoords?.(ev, screenEl, term.cols, term.rows);
    let col0: number;
    let row0: number;
    if (coords && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
        col0 = Math.max(0, Math.min(term.cols - 1, coords[0] - 1));
        row0 = Math.max(0, Math.min(term.rows - 1, coords[1] - 1));
    } else {
        const rect = screenEl.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        col0 = Math.max(0, Math.min(term.cols - 1, Math.floor(((ev.clientX - rect.left) / rect.width) * term.cols)));
        row0 = Math.max(0, Math.min(term.rows - 1, Math.floor(((ev.clientY - rect.top) / rect.height) * term.rows)));
    }
    return { col: col0, bufferRow: active.viewportY + row0 };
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

function mapJoinedOffsetToBufferPos(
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
                        if (cell.getWidth() === 2) remaining += 1;
                    }
                }
            }
            if (remaining < 0) return [lineIdx, x];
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

function isCellInRange(
    row: number,
    col: number,
    sRow: number,
    sCol: number,
    eRow: number,
    eCol: number
): boolean {
    if (row < sRow || row > eRow) return false;
    if (row === sRow && col < sCol) return false;
    if (row === eRow && col >= eCol) return false;
    return true;
}

export function resolveTerminalLinkAtPointer(
    term: XtermTerminal,
    paneInnerEl: HTMLElement,
    ev: MouseEvent
): ResolvedTerminalLink | null {
    const pos = getBufferCoordsFromMouseEvent(term, paneInnerEl, ev);
    if (!pos) return null;
    const { col, bufferRow } = pos;

    // 1. Check OSC 8 hyperlink directly on the clicked cell
    const core = (term as unknown as { _core?: XtermCoreAccess })._core;
    const active = term.buffer?.active;
    const rawLine = core?._bufferService?.buffer?.lines?.get?.(bufferRow);
    // Always allocate a fresh CellData via the public buffer API (`active.getNullCell()`).
    // Never call internal `rawBuf.getNullCell()`: it returns xterm's mutable `_nullCell` singleton
    // without resetting `.content`, so `loadCell()` would corrupt future erased/resized cells.
    const cellData = active?.getNullCell?.() as XtermCoreBufferCell | undefined;
    if (rawLine?.loadCell && cellData) {
        rawLine.loadCell(col, cellData);
        const urlId = cellData.hasExtendedAttrs?.() ? cellData.extended?.urlId : 0;
        if (urlId) {
            const uri = core?._oscLinkService?.getLinkData?.(urlId)?.uri?.trim();
            if (uri) {
                if (/^https?:\/\//i.test(uri)) {
                    return { kind: 'url', target: uri };
                }
                if (/^file:/i.test(uri)) {
                    const localPath = decodeLocalFileUri(uri);
                    return localPath ? { kind: 'file', target: localPath } : null;
                }
            }
        }
    }

    // 2. Gather wrapped buffer lines around bufferRow for plain URL / file path detection
    const curLine = active?.getLine(bufferRow);
    if (!active || !curLine) return null;
    const lines: string[] = [];
    let startLine = bufferRow;
    const nextAfterCur = active.getLine(bufferRow + 1);
    const curHasWrappedNext = Boolean(nextAfterCur?.isWrapped);
    const curText = translateWrappedLine(active, bufferRow, !curHasWrappedNext);
    if (curLine.isWrapped && curText[0] !== ' ') {
        let up = bufferRow;
        let budget = 0;
        let prev = active.getLine(--up);
        while (prev && budget < 2048) {
            const s = translateWrappedLine(active, up, false);
            budget += s.length;
            lines.push(s);
            startLine = up;
            if (!prev.isWrapped || s.includes(' ')) break;
            prev = active.getLine(--up);
        }
        lines.reverse();
    }
    lines.push(curText);
    let down = bufferRow + 1;
    let budget = 0;
    let next = active.getLine(down);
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
    const joined = lines.join('');

    // 2a. Plain http(s):// URLs
    TERMINAL_WEB_LINK_RE.lastIndex = 0;
    let urlMatch: RegExpExecArray | null;
    while ((urlMatch = TERMINAL_WEB_LINK_RE.exec(joined)) !== null) {
        const uri = urlMatch[0];
        const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, urlMatch.index, true);
        const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, uri.length, false);
        if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
            return { kind: 'url', target: uri };
        }
    }

    // 2b. File paths
    for (const item of detectTerminalFilePaths(joined)) {
        const [sRow, sCol] = mapJoinedOffsetToBufferPos(term, startLine, 0, item.index, true);
        const [eRow, eCol] = mapJoinedOffsetToBufferPos(term, sRow, sCol, item.length, false);
        if (sRow >= 0 && eRow >= 0 && isCellInRange(bufferRow, col, sRow, sCol, eRow, eCol)) {
            return { kind: 'file', target: item.path };
        }
    }

    return null;
}

export function attachMouseTrackingLinkHandler(opts: {
    term: XtermTerminal;
    paneInnerEl: HTMLElement;
    isMac: boolean;
    isDisposed: () => boolean;
    onFocusTerminal: () => void;
    onOpenUrl: (uri: string) => void;
    onOpenFile: (path: string) => void;
    signal: AbortSignal;
}): void {
    const { term, paneInnerEl, isMac, isDisposed, onFocusTerminal, onOpenUrl, onOpenFile, signal } = opts;
    // Cmd+Click (macOS) / Ctrl+Click (non-Mac) link activation even when a TUI enables mouse tracking (?1000h..1006h).
    let pendingCmdLink: { kind: 'url' | 'file'; target: string; x: number; y: number } | null = null;
    let activeMouseUpHandler: ((upEv: MouseEvent) => void) | null = null;
    const clearActiveMouseUp = (): void => {
        if (activeMouseUpHandler) {
            window.removeEventListener('mouseup', activeMouseUpHandler, true);
            activeMouseUpHandler = null;
        }
    };
    paneInnerEl.addEventListener('mousedown', (ev: MouseEvent) => {
        clearActiveMouseUp();
        pendingCmdLink = null;
        if (ev.button !== 0 || ev.altKey) return;
        const isModClick = isMac ? (ev.metaKey && !ev.ctrlKey) : (ev.ctrlKey && !ev.metaKey);
        if (!isModClick || !isXtermMouseTrackingActive(term)) return;
        const resolved = resolveTerminalLinkAtPointer(term, paneInnerEl, ev);
        if (!resolved) return;
        ev.preventDefault();
        ev.stopPropagation();
        onFocusTerminal();
        pendingCmdLink = { kind: resolved.kind, target: resolved.target, x: ev.clientX, y: ev.clientY };
        const onMouseUp = (upEv: MouseEvent): void => {
            clearActiveMouseUp();
            const pending = pendingCmdLink;
            pendingCmdLink = null;
            if (!pending || isDisposed()) return;
            if (Math.hypot(upEv.clientX - pending.x, upEv.clientY - pending.y) > 6) return;
            upEv.preventDefault();
            upEv.stopPropagation();
            if (pending.kind === 'url') {
                onOpenUrl(pending.target);
            } else {
                onOpenFile(pending.target);
            }
        };
        activeMouseUpHandler = onMouseUp;
        window.addEventListener('mouseup', onMouseUp, { capture: true, signal });
    }, { capture: true, signal });
}
