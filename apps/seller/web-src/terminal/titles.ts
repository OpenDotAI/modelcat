import {
    MAX_SESSION_CUSTOM_NAME_LEN,
    MAX_STORED_SESSION_NAMES,
    STORAGE_SESSION_NAMES_KEY,
    type InlineRenameOptions,
    type ResolvedSessionDisplayTitle,
    type TerminalContext,
} from './types';
import { pathBasename, toolBadgeText } from './utils';

const OSC_TITLE_MAX_CHARS = 64;

function stripControlChars(raw: string): string {
    let out = '';
    for (const ch of raw) {
        const code = ch.codePointAt(0) ?? 0;
        if (code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
            if (ch === '\t' || ch === '\n' || ch === '\r') {
                out += ' ';
            }
            continue;
        }
        out += ch;
    }
    return out;
}

export function sanitizeCustomName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = stripControlChars(raw).replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    const capped = Array.from(cleaned).slice(0, MAX_SESSION_CUSTOM_NAME_LEN).join('').trim();
    return capped || null;
}

export function normalizeOscTitle(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const cleaned = stripControlChars(raw).replace(/\s+/g, ' ').trim();
    if (!cleaned) return null;
    const capped = Array.from(cleaned).slice(0, OSC_TITLE_MAX_CHARS).join('').trim();
    return capped.length >= 2 ? capped : null;
}

export function loadSessionCustomNames(): Map<string, string> {
    const map = new Map<string, string>();
    try {
        const raw = localStorage.getItem(STORAGE_SESSION_NAMES_KEY);
        if (!raw) return map;
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return map;
        }
        for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
            const cleanKey = key.trim();
            if (!cleanKey) continue;
            const cleanVal = sanitizeCustomName(val);
            if (!cleanVal) continue;
            map.set(cleanKey, cleanVal);
            if (map.size >= MAX_STORED_SESSION_NAMES) break;
        }
    } catch {
        // Ignore storage read or JSON parse errors
    }
    return map;
}

export function persistSessionCustomNames(map: Map<string, string>): void {
    try {
        while (map.size > MAX_STORED_SESSION_NAMES) {
            const oldestKey = map.keys().next().value;
            if (oldestKey === undefined) break;
            map.delete(oldestKey);
        }
        const obj: Record<string, string> = {};
        for (const [k, v] of map.entries()) {
            obj[k] = v;
        }
        localStorage.setItem(STORAGE_SESSION_NAMES_KEY, JSON.stringify(obj));
    } catch {
        // Ignore storage write errors
    }
}

export function registerTitlesController(ctx: TerminalContext): void {
    const { state, actions } = ctx;
    let activeRenameCancel: ((restoreFocus: boolean) => void) | null = null;

    function getSessionCustomName(tabKey: string): string | null {
        if (!tabKey) return null;
        return state.sessionCustomNames.get(tabKey) ?? null;
    }

    function setSessionCustomName(tabKey: string, name: string | null): void {
        if (!tabKey) return;
        const sanitized = sanitizeCustomName(name);
        const prev = state.sessionCustomNames.get(tabKey) ?? null;
        if (sanitized === prev) return;
        if (sanitized) {
            state.sessionCustomNames.delete(tabKey);
            state.sessionCustomNames.set(tabKey, sanitized);
        } else {
            state.sessionCustomNames.delete(tabKey);
        }
        persistSessionCustomNames(state.sessionCustomNames);
        actions.renderSlotHeaders();
        actions.renderTabBar();
        actions.renderInfoBar();
        if (state.jumpPaletteOpen) {
            actions.renderJumpPaletteList(false);
        }
    }

    function migrateSessionCustomName(oldTabKey: string, newTabKey: string): void {
        if (!oldTabKey || !newTabKey || oldTabKey === newTabKey) return;
        const existing = state.sessionCustomNames.get(oldTabKey);
        if (!existing) return;
        state.sessionCustomNames.delete(oldTabKey);
        state.sessionCustomNames.delete(newTabKey);
        state.sessionCustomNames.set(newTabKey, existing);
        persistSessionCustomNames(state.sessionCustomNames);
    }

    function pruneSessionCustomName(tabKey: string): void {
        if (!tabKey) return;
        if (!state.sessionCustomNames.delete(tabKey)) return;
        persistSessionCustomNames(state.sessionCustomNames);
    }

    function setWorkspaceCustomName(workspaceId: string, name: string | null): void {
        if (!workspaceId) return;
        const ws = state.workspaces.find(w => w.id === workspaceId);
        if (!ws) return;
        const sanitized = sanitizeCustomName(name);
        const prev = ws.customName ?? null;
        if (sanitized === prev) return;
        if (sanitized) {
            ws.customName = sanitized;
        } else {
            delete ws.customName;
        }
        actions.persistLayout();
        actions.renderTabBar();
    }

    function computeLiveDuplicateOrdinals(): Map<string, number> {
        const groups = new Map<string, string[]>();
        for (const sid of state.sessionsOrder) {
            const tab = state.tabs.get(sid);
            if (!tab || tab.disposed) continue;
            if (state.sessionCustomNames.has(sid)) continue;
            if (normalizeOscTitle(tab.session.osc_title)) continue;
            const key = `${tab.hostId}::${tab.session.tool_kind || 'shell'}::${pathBasename(tab.session.cwd)}`;
            let list = groups.get(key);
            if (!list) {
                list = [];
                groups.set(key, list);
            }
            list.push(sid);
        }
        const ordinals = new Map<string, number>();
        for (const list of groups.values()) {
            if (list.length < 2) continue;
            for (let i = 0; i < list.length; i++) {
                ordinals.set(list[i], i + 1);
            }
        }
        return ordinals;
    }

    function resolveSessionDisplayTitle(
        tabKey: string,
        duplicateOrdinals?: ReadonlyMap<string, number>
    ): ResolvedSessionDisplayTitle {
        const tab = state.tabs.get(tabKey);
        if (!tab) {
            return {
                primary: 'Shell',
                secondary: '',
                ordinal: '',
                source: 'default',
                compact: 'Shell',
                fullText: 'Shell',
            };
        }
        const s = tab.session;
        const toolName = toolBadgeText(s.tool_kind);
        const dirName = pathBasename(s.cwd);
        const cwdLabel = (s.cwd || '').trim() || dirName;

        const customName = state.sessionCustomNames.get(tabKey);
        if (customName) {
            return {
                primary: customName,
                secondary: toolName,
                ordinal: '',
                source: 'custom',
                compact: customName,
                fullText: cwdLabel ? `${customName} — ${toolName} (${cwdLabel})` : `${customName} — ${toolName}`,
            };
        }

        const oscTitle = normalizeOscTitle(s.osc_title);
        if (oscTitle) {
            return {
                primary: oscTitle,
                secondary: toolName,
                ordinal: '',
                source: 'osc',
                compact: oscTitle,
                fullText: cwdLabel ? `${oscTitle} — ${toolName} (${cwdLabel})` : `${oscTitle} — ${toolName}`,
            };
        }

        const ordinals = duplicateOrdinals ?? computeLiveDuplicateOrdinals();
        const dupNum = ordinals.get(tabKey);
        const ordinal = dupNum !== undefined ? `#${dupNum}` : '';
        const compact = dirName && dirName !== '/' ? dirName : toolName;
        const baseText = dirName ? `${toolName} ${dirName}` : toolName;
        return {
            primary: toolName,
            secondary: dirName,
            ordinal,
            source: 'default',
            compact,
            fullText: ordinal ? `${baseText} ${ordinal}` : baseText,
        };
    }

    function cancelInlineRename(restoreFocus = false): boolean {
        if (!activeRenameCancel) return false;
        const fn = activeRenameCancel;
        fn(restoreFocus);
        return true;
    }

    function beginInlineRename(opts: InlineRenameOptions): void {
        if (activeRenameCancel) {
            activeRenameCancel(false);
        }

        const {
            hiddenTargetEl,
            draggableAncestorEl,
            mountParentEl,
            insertBeforeEl,
            wrapClassName,
            withLeadingDot,
            initialValue,
            placeholder,
            ariaLabel,
            onCommit,
        } = opts;

        const prevDraggable = draggableAncestorEl ? draggableAncestorEl.draggable : false;
        if (draggableAncestorEl) {
            draggableAncestorEl.draggable = false;
            draggableAncestorEl.dataset.renaming = 'true';
        }
        hiddenTargetEl.hidden = true;

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'term-inline-rename';
        input.maxLength = MAX_SESSION_CUSTOM_NAME_LEN;
        input.value = initialValue;
        input.placeholder = placeholder;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.setAttribute('aria-label', ariaLabel);

        let mountedEl: HTMLElement = input;
        if (wrapClassName) {
            const wrap = document.createElement('span');
            wrap.className = wrapClassName;
            if (withLeadingDot) {
                const dot = document.createElement('span');
                dot.className = 'term-tab-dot';
                dot.setAttribute('aria-hidden', 'true');
                wrap.append(dot);
            }
            wrap.append(input);
            mountedEl = wrap;
        }

        if (insertBeforeEl && insertBeforeEl.parentNode === mountParentEl) {
            mountParentEl.insertBefore(mountedEl, insertBeforeEl);
        } else {
            mountParentEl.append(mountedEl);
        }

        state.inlineRenameActive = true;
        if (actions.isNativeRendererActive()) {
            actions.sendNativeTerminalAction({ action: 'unfocus' });
            actions.scheduleNativeLayoutSync({ immediate: true });
        }
        actions.requestGuestFrameFocus();

        let finished = false;
        const finish = (commit: boolean, restoreTerminalFocus: boolean): void => {
            if (finished) return;
            finished = true;
            if (activeRenameCancel === cancelFn) {
                activeRenameCancel = null;
            }
            mountedEl.remove();
            hiddenTargetEl.hidden = false;
            if (draggableAncestorEl) {
                draggableAncestorEl.draggable = prevDraggable;
                delete draggableAncestorEl.dataset.renaming;
            }
            state.inlineRenameActive = false;
            if (commit) {
                const nextName = sanitizeCustomName(input.value);
                onCommit(nextName);
            }
            if (actions.isNativeRendererActive()) {
                actions.scheduleNativeLayoutSync({ immediate: true });
            }
            if (restoreTerminalFocus && state.isPageVisible && state.activeSessionId) {
                actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
        };

        const cancelFn = (restoreFocus: boolean): void => {
            finish(false, restoreFocus);
        };
        activeRenameCancel = cancelFn;

        const stopPointerEvent = (ev: Event): void => {
            ev.stopPropagation();
        };
        input.addEventListener('pointerdown', stopPointerEvent);
        input.addEventListener('mousedown', stopPointerEvent);
        input.addEventListener('click', stopPointerEvent);
        input.addEventListener('dblclick', stopPointerEvent);

        input.addEventListener('keydown', (ev: KeyboardEvent) => {
            if (ev.isComposing || ev.keyCode === 229) return;
            if (ev.key === 'Enter' || ev.key === 'Tab') {
                ev.preventDefault();
                ev.stopPropagation();
                finish(true, true);
                return;
            }
            if (ev.key === 'Escape') {
                ev.preventDefault();
                ev.stopPropagation();
                finish(false, true);
                return;
            }
            ev.stopPropagation();
        });

        input.addEventListener('blur', (ev: FocusEvent) => {
            const related = ev.relatedTarget instanceof HTMLElement ? ev.relatedTarget : null;
            const clickedOtherInteractive = Boolean(
                related?.closest('button, a, input, select, textarea, [tabindex]')
            );
            finish(true, !clickedOtherInteractive);
        });

        input.focus({ preventScroll: true });
        input.select();
    }

    actions.getSessionCustomName = getSessionCustomName;
    actions.setSessionCustomName = setSessionCustomName;
    actions.migrateSessionCustomName = migrateSessionCustomName;
    actions.pruneSessionCustomName = pruneSessionCustomName;
    actions.setWorkspaceCustomName = setWorkspaceCustomName;
    actions.computeLiveDuplicateOrdinals = computeLiveDuplicateOrdinals;
    actions.resolveSessionDisplayTitle = resolveSessionDisplayTitle;
    actions.beginInlineRename = beginInlineRename;
    actions.cancelInlineRename = cancelInlineRename;
}
