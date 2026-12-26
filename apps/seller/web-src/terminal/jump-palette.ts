import type { TerminalAgentState } from '../types';
import { apiPathForHost, LOCAL_HOST_ID, normalizeHostId } from './hosts';
import type {
    JumpFilterId,
    JumpPaletteEntry,
    TerminalContext,
    TerminalSession,
} from './types';
import {
    agentStateLabel,
    agentStatePillText,
    agentStatePriority,
    effectiveAgentState,
    formatProxyBadge,
    parseOutputTimestampMs,
    pathBasename,
    shortenHomePath,
    toolBadgeText,
} from './utils';

export function registerJumpPalette(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;
    const originalToastParent = dom.attentionToastEl?.parentNode ?? null;
    const originalToastNextSibling = dom.attentionToastEl?.nextSibling ?? null;

    function syncAttentionToastPlacement(): void {
        const toastEl = dom.attentionToastEl;
        if (!toastEl) return;
        const insertTarget =
            dom.workspaceBodyEl && dom.workspaceBodyEl.parentElement === dom.root
                ? dom.workspaceBodyEl
                : (dom.stageEl.parentElement === dom.root ? dom.stageEl : null);
        const shouldDockNative = Boolean(
            state.isPageVisible
            && actions.isNativeRendererActive?.()
            && insertTarget
        );
        const wasDocked = toastEl.dataset.docked === 'native-bar';
        if (shouldDockNative && insertTarget) {
            if (toastEl.parentNode !== dom.root || toastEl.nextSibling !== insertTarget) {
                dom.root.insertBefore(toastEl, insertTarget);
            }
            toastEl.dataset.docked = 'native-bar';
            if (!toastEl.hidden && !wasDocked) {
                actions.scheduleNativeLayoutSync?.({ immediate: true });
            }
        } else {
            if (originalToastParent && originalToastParent.isConnected && toastEl.parentNode !== originalToastParent) {
                const refNode = originalToastNextSibling && originalToastNextSibling.parentNode === originalToastParent
                    ? originalToastNextSibling
                    : null;
                originalToastParent.insertBefore(toastEl, refNode);
            }
            delete toastEl.dataset.docked;
            if (!toastEl.hidden && wasDocked) {
                actions.scheduleNativeLayoutSync?.({ immediate: true });
            }
        }
    }

    function hideAttentionToast(): void {
        window.clearTimeout(state.attentionToastTimer);
        state.attentionToastTimer = 0;
        state.attentionToastSessionId = null;
        if (dom.attentionToastEl) {
            const wasVisibleDocked = !dom.attentionToastEl.hidden && dom.attentionToastEl.dataset.docked === 'native-bar';
            dom.attentionToastEl.hidden = true;
            dom.attentionToastEl.replaceChildren();
            delete dom.attentionToastEl.dataset.tone;
            delete dom.attentionToastEl.dataset.sessionId;
            if (wasVisibleDocked) {
                actions.scheduleNativeLayoutSync?.({ immediate: true });
            }
        }
    }

    function dismissAttentionToastIfDisplayed(): void {
        const toastSid = state.attentionToastSessionId;
        if (!toastSid || !dom.attentionToastEl || dom.attentionToastEl.hidden) return;
        if (!state.isPageVisible || !actions.isWindowVisible()) return;
        if (!actions.isTabDisplayed(toastSid)) return;
        const tone = dom.attentionToastEl.dataset.tone;
        if (tone === 'blocked' && state.activeSessionId !== toastSid) {
            return;
        }
        hideAttentionToast();
    }

    function acknowledgeSession(sessionId: string): void {
        const tab = state.tabs.get(sessionId);
        if (!tab || tab.disposed) return;
        let mutated = false;
        if (tab.unread) {
            tab.unread = false;
            mutated = true;
        }
        const curState = effectiveAgentState(tab.session);
        if (curState === 'done') {
            tab.session.agent_state = 'idle';
            tab.session.unread_since = null;
            state.prevAgentStates.set(sessionId, 'idle');
            mutated = true;
            if (state.attentionToastSessionId === sessionId) {
                hideAttentionToast();
            }
            if (state.api && !state.remoteMode) {
                const ackSeq = ++state.sessionListSeq;
                const hostId = tab.hostId;
                const remoteSid = tab.remoteSessionId;
                void state.api<{ ok?: boolean; session?: TerminalSession }>(
                    apiPathForHost(hostId, `/api/terminal/sessions/${encodeURIComponent(remoteSid)}/ack`),
                    {}
                )
                    .then(res => {
                        if (res?.session && ackSeq === state.sessionListSeq) {
                            const latest = state.tabs.get(sessionId);
                            if (latest && !latest.disposed) {
                                latest.session = {
                                    ...latest.session,
                                    ...res.session,
                                    id: latest.id,
                                    host_id: latest.hostId,
                                    remote_session_id: latest.remoteSessionId,
                                };
                            }
                        }
                    })
                    .catch(() => {});
            }
        } else if (state.attentionToastSessionId === sessionId) {
            dismissAttentionToastIfDisplayed();
        }
        if (mutated) {
            actions.renderSlotHeaders();
            actions.renderTabBar();
            actions.renderInfoBar();
            actions.emitBadgeUpdate();
            if (state.jumpPaletteOpen) {
                renderJumpPaletteList(false);
            }
        }
    }

    function jumpToSession(sessionId: string): void {
        if (!state.tabs.has(sessionId)) return;
        if (state.jumpPaletteOpen) {
            closeJumpPalette(false);
        }
        if (state.attentionToastSessionId === sessionId) {
            hideAttentionToast();
        }
        if (!state.isPageVisible) {
            state.callbacks.openTerminalPage?.();
        }
        actions.selectSession(sessionId, true);
        acknowledgeSession(sessionId);
        requestAnimationFrame(() => {
            actions.focusTerminalEntry(state.tabs.get(sessionId));
        });
    }

    function showAttentionToast(session: TerminalSession, kind: 'blocked' | 'done'): void {
        const resolvedTitle = actions.resolveSessionDisplayTitle(session.id);
        const toastPrimary = resolvedTitle.ordinal
            ? `${resolvedTitle.primary} ${resolvedTitle.ordinal}`
            : resolvedTitle.primary;
        const toastSecondary = resolvedTitle.secondary || pathBasename(session.cwd);

        if (
            !actions.isWindowVisible()
            && typeof Notification === 'function'
            && Notification.permission === 'granted'
        ) {
            try {
                const title = `${toastPrimary} ${agentStateLabel(kind)} (${pathBasename(session.cwd)})`;
                const body = (session.last_line || '').trim() || shortenHomePath(session.cwd);
                const nativeNotice = new Notification(title, {
                    body,
                    tag: `modelcat-term-${session.id}`,
                });
                nativeNotice.onclick = () => {
                    window.focus();
                    void window.__TAURI__?.window?.getCurrentWindow?.()?.setFocus?.();
                    hideAttentionToast();
                    jumpToSession(session.id);
                    nativeNotice.close();
                };
            } catch {
                // Ignore restricted Notification environments
            }
        }

        if (!dom.attentionToastEl) return;
        // Never render an in-app "click to jump" toast on top of the exact terminal tab that is
        // already displayed (even when the window was hidden and only OS Notification should fire).
        const alreadyDisplayed = state.isPageVisible && actions.isTabDisplayed(session.id);
        if (
            alreadyDisplayed
            && (kind === 'done' || state.activeSessionId === session.id)
        ) {
            if (state.attentionToastSessionId === session.id) {
                hideAttentionToast();
            }
            return;
        }
        window.clearTimeout(state.attentionToastTimer);
        state.attentionToastSessionId = session.id;
        dom.attentionToastEl.dataset.tone = kind;
        dom.attentionToastEl.dataset.sessionId = session.id;

        const mainBtn = document.createElement('button');
        mainBtn.type = 'button';
        mainBtn.className = 'term-toast-main';

        const topRow = document.createElement('span');
        topRow.className = 'term-toast-top';

        const dot = document.createElement('span');
        dot.className = 'term-toast-dot';
        dot.dataset.agentState = kind;
        dot.setAttribute('aria-hidden', 'true');

        const hostId = normalizeHostId(session.host_id ?? state.tabs.get(session.id)?.hostId);
        const showHost = actions.shouldShowHostBadge(hostId);
        let hostBadge: HTMLSpanElement | null = null;
        if (showHost) {
            hostBadge = document.createElement('span');
            hostBadge.className = 'term-host-badge term-toast-host-badge';
            hostBadge.dataset.hostKind = hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
            hostBadge.textContent = actions.getCompactHostLabel(hostId);
            hostBadge.title = actions.getHostBadgeTitle(hostId);
        }

        const toolSpan = document.createElement('span');
        toolSpan.className = 'term-toast-tool';
        toolSpan.textContent = toastPrimary;

        const dirSpan = document.createElement('span');
        dirSpan.className = 'term-toast-dir';
        dirSpan.textContent = toastSecondary;

        const pillSpan = document.createElement('span');
        pillSpan.className = 'term-state-pill';
        pillSpan.dataset.agentState = kind;
        pillSpan.textContent = agentStateLabel(kind);

        const ctaSpan = document.createElement('span');
        ctaSpan.className = 'term-toast-cta';
        ctaSpan.textContent = '点击跳转 ›';

        if (hostBadge) {
            topRow.append(dot, hostBadge, toolSpan, dirSpan, pillSpan, ctaSpan);
        } else {
            topRow.append(dot, toolSpan, dirSpan, pillSpan, ctaSpan);
        }
        mainBtn.append(topRow);

        const snippet = (session.last_line || '').trim();
        if (snippet) {
            const lineEl = document.createElement('code');
            lineEl.className = 'term-toast-line';
            lineEl.textContent = snippet;
            mainBtn.append(lineEl);
        }

        mainBtn.addEventListener('click', () => {
            const targetId = session.id;
            hideAttentionToast();
            jumpToSession(targetId);
        });

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'quiet-button icon-button term-toast-close';
        dismissBtn.title = '关闭提示';
        dismissBtn.setAttribute('aria-label', '关闭提示');
        dismissBtn.textContent = '×';
        dismissBtn.addEventListener('click', ev => {
            ev.stopPropagation();
            hideAttentionToast();
            if (kind === 'done') {
                acknowledgeSession(session.id);
            }
        });

        dom.attentionToastEl.replaceChildren(mainBtn, dismissBtn);
        syncAttentionToastPlacement();
        dom.attentionToastEl.hidden = false;
        if (dom.attentionToastEl.dataset.docked === 'native-bar') {
            actions.scheduleNativeLayoutSync?.({ immediate: true });
        }

        const durationMs = kind === 'blocked' ? 12000 : 8000;
        state.attentionToastTimer = window.setTimeout(() => {
            if (state.attentionToastSessionId === session.id) {
                hideAttentionToast();
            }
        }, durationMs);
    }

    function setJumpActiveIndex(nextIndex: number, scroll = true): void {
        if (!dom.jumpListEl) return;
        const items = [...dom.jumpListEl.querySelectorAll<HTMLButtonElement>('.term-jp-item')];
        if (items.length === 0) {
            state.jumpActiveIndex = -1;
            dom.jumpInputEl?.removeAttribute('aria-activedescendant');
            return;
        }
        const wrapped = ((nextIndex % items.length) + items.length) % items.length;
        state.jumpActiveIndex = wrapped;
        for (let i = 0; i < items.length; i++) {
            const selected = i === wrapped;
            items[i].dataset.active = String(selected);
            items[i].setAttribute('aria-selected', String(selected));
        }
        const activeEl = items[wrapped];
        if (activeEl?.id) {
            dom.jumpInputEl?.setAttribute('aria-activedescendant', activeEl.id);
        }
        if (scroll) {
            activeEl?.scrollIntoView?.({ block: 'nearest' });
        }
    }

    function activateJumpEntry(entry: JumpPaletteEntry | undefined): void {
        if (!entry) return;
        if (entry.kind === 'session') {
            jumpToSession(entry.id);
            return;
        }
        closeJumpPalette(false);
        if (!state.isPageVisible) {
            state.callbacks.openTerminalPage?.();
        }
        if (entry.action === 'new-shell') {
            void actions.createShellSession(undefined, { newWorkspace: true });
        } else if (entry.action === 'quick-launch') {
            requestAnimationFrame(() => {
                actions.openQuickLaunch(actions.resolveToolbarQuickLaunchSlot(), dom.jumpBtn || dom.quickLaunchBtn);
            });
        }
    }

    function renderJumpPaletteList(resetActive = false): void {
        if (!state.jumpPaletteOpen || !dom.jumpListEl) return;

        let blockedTotal = 0;
        let doneTotal = 0;
        let workingTotal = 0;
        const allSessions: Array<{ id: string; session: TerminalSession; state: TerminalAgentState }> = [];

        for (const id of state.sessionsOrder) {
            const tab = state.tabs.get(id);
            if (!tab) continue;
            const st = effectiveAgentState(tab.session);
            if (st === 'blocked') blockedTotal += 1;
            else if (st === 'done') doneTotal += 1;
            else if (st === 'working') workingTotal += 1;
            allSessions.push({ id, session: tab.session, state: st });
        }

        if (dom.jumpFiltersEl) {
            const countsByFilter: Record<JumpFilterId, number> = {
                all: allSessions.length,
                blocked: blockedTotal,
                done: doneTotal,
                working: workingTotal,
            };
            for (const btn of dom.jumpFiltersEl.querySelectorAll<HTMLButtonElement>('button[data-jp-filter]')) {
                const fid = (btn.dataset.jpFilter || 'all') as JumpFilterId;
                btn.setAttribute('aria-pressed', String(fid === state.jumpFilter));
                const countSpan = btn.querySelector<HTMLElement>('.term-jp-filter-count');
                if (countSpan) {
                    countSpan.textContent = String(countsByFilter[fid] ?? 0);
                }
            }
        }

        const rawQuery = (dom.jumpInputEl?.value || '').trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
        const duplicateOrdinals = actions.computeLiveDuplicateOrdinals();

        const matchedSessions = allSessions.filter(({ id, session, state: st }) => {
            if (state.jumpFilter !== 'all' && st !== state.jumpFilter) {
                return false;
            }
            if (tokens.length === 0) return true;
            const hostId = normalizeHostId(session.host_id ?? state.tabs.get(id)?.hostId);
            const proxy = formatProxyBadge(session, true, { isRemoteHost: hostId !== LOCAL_HOST_ID }).text;
            const resolved = actions.resolveSessionDisplayTitle(id, duplicateOrdinals);
            const haystack = [
                actions.getHostLabel(hostId),
                actions.getCompactHostLabel(hostId),
                actions.getHostById(hostId)?.sshTarget || '',
                hostId,
                actions.getSessionCustomName(id) || '',
                session.osc_title || '',
                resolved.primary,
                resolved.secondary,
                resolved.ordinal,
                toolBadgeText(session.tool_kind),
                session.tool_kind || '',
                session.title || '',
                session.cwd || '',
                shortenHomePath(session.cwd),
                session.last_line || '',
                agentStateLabel(st),
                st,
                proxy,
            ]
                .join(' ')
                .toLowerCase();
            return tokens.every(tok => haystack.includes(tok));
        });

        // Attention-first ordering: blocked -> done -> working -> idle -> exited
        matchedSessions.sort((a, b) => {
            const rankDiff = agentStatePriority(a.state) - agentStatePriority(b.state);
            if (rankDiff !== 0) return rankDiff;
            const tsDiff = parseOutputTimestampMs(b.session) - parseOutputTimestampMs(a.session);
            if (tsDiff !== 0) return tsDiff;
            return state.sessionsOrder.indexOf(a.id) - state.sessionsOrder.indexOf(b.id);
        });

        const prevEntry = !resetActive ? state.jumpRenderedEntries[state.jumpActiveIndex] : undefined;
        const entries: JumpPaletteEntry[] = matchedSessions.map(item => ({
            kind: 'session',
            id: item.id,
            session: item.session,
            state: item.state,
        }));

        if (!state.remoteMode && state.jumpFilter === 'all') {
            const quickActions: Array<Extract<JumpPaletteEntry, { kind: 'action' }>> = [
                {
                    kind: 'action',
                    action: 'new-shell',
                    symbol: '+',
                    label: '新建 Shell 终端',
                    hint: '在当前工作目录打开新终端会话',
                    keywords: '新建 shell 终端 terminal bash zsh new',
                },
                {
                    kind: 'action',
                    action: 'quick-launch',
                    symbol: '▷',
                    label: '启动 AI 工具…',
                    hint: '快速在窗格中启动 Antigravity / Codex / Claude Code',
                    keywords: '启动 ai 工具 launch agy antigravity codex claude',
                },
            ];
            for (const act of quickActions) {
                if (tokens.length === 0) {
                    entries.push(act);
                } else {
                    const hay = `${act.label} ${act.hint} ${act.keywords}`.toLowerCase();
                    if (tokens.every(tok => hay.includes(tok))) {
                        entries.push(act);
                    }
                }
            }
        }

        state.jumpRenderedEntries = entries;
        const frag = document.createDocumentFragment();

        if (entries.length === 0) {
            const emptyMsg = document.createElement('p');
            emptyMsg.className = 'term-jp-empty';
            emptyMsg.textContent = state.jumpFilter === 'all'
                ? '未找到匹配的终端会话或快捷操作'
                : `当前没有「${agentStateLabel(state.jumpFilter)}」状态的终端会话`;
            frag.append(emptyMsg);
            dom.jumpListEl.replaceChildren(frag);
            setJumpActiveIndex(-1, false);
            actions.scheduleNativeLayoutSync?.();
            return;
        }

        let addedActionDivider = false;
        let preservedIndex = -1;

        for (let idx = 0; idx < entries.length; idx++) {
            const entry = entries[idx];
            if (
                prevEntry
                && entry.kind === prevEntry.kind
                && (entry.kind === 'session'
                    ? (prevEntry.kind === 'session' && entry.id === prevEntry.id)
                    : (prevEntry.kind === 'action' && entry.action === prevEntry.action))
            ) {
                preservedIndex = idx;
            }

            if (entry.kind === 'action' && !addedActionDivider && matchedSessions.length > 0) {
                addedActionDivider = true;
                const sep = document.createElement('div');
                sep.className = 'term-jp-divider';
                sep.setAttribute('role', 'separator');
                frag.append(sep);
            }

            const btn = document.createElement('button');
            btn.type = 'button';
            btn.id = `term-jp-opt-${idx}`;
            btn.className = 'term-jp-item';
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', 'false');
            btn.dataset.jpIndex = String(idx);

            if (entry.kind === 'session') {
                const s = entry.session;
                btn.dataset.jpSessionId = entry.id;
                btn.dataset.agentState = entry.state;

                const topRow = document.createElement('div');
                topRow.className = 'term-jp-item-top';

                const dot = document.createElement('span');
                dot.className = 'term-jp-dot';
                dot.dataset.agentState = entry.state;
                dot.setAttribute('aria-hidden', 'true');

                const hostId = normalizeHostId(s.host_id ?? state.tabs.get(entry.id)?.hostId);
                const showHost = actions.shouldShowHostBadge(hostId);
                let hostBadge: HTMLSpanElement | null = null;
                if (showHost) {
                    hostBadge = document.createElement('span');
                    hostBadge.className = 'term-host-badge term-jp-host-badge';
                    hostBadge.dataset.hostKind = hostId === LOCAL_HOST_ID ? 'local' : 'ssh';
                    hostBadge.textContent = actions.getCompactHostLabel(hostId);
                    hostBadge.title = actions.getHostBadgeTitle(hostId);
                }

                const resolved = actions.resolveSessionDisplayTitle(entry.id, duplicateOrdinals);
                const toolEl = document.createElement('span');
                toolEl.className = 'term-jp-tool';
                toolEl.textContent = resolved.ordinal
                    ? `${resolved.primary} ${resolved.ordinal}`
                    : resolved.primary;

                const dirEl = document.createElement('span');
                dirEl.className = 'term-jp-dir';
                const shortCwd = shortenHomePath(s.cwd);
                dirEl.textContent = resolved.source === 'default'
                    ? shortCwd
                    : `${resolved.secondary} ${shortCwd}`;

                const badgesWrap = document.createElement('span');
                badgesWrap.className = 'term-jp-badges';

                const pillText = agentStatePillText(entry.state);
                if (pillText) {
                    const statePill = document.createElement('span');
                    statePill.className = 'term-state-pill';
                    statePill.dataset.agentState = entry.state;
                    statePill.textContent = pillText;
                    badgesWrap.append(statePill);
                }

                const egressInfo = formatProxyBadge(s, true, { isRemoteHost: hostId !== LOCAL_HOST_ID });
                const egressTag = document.createElement('span');
                egressTag.className = 'term-jp-egress';
                egressTag.dataset.mode = egressInfo.mode;
                egressTag.textContent = egressInfo.text;
                badgesWrap.append(egressTag);

                if (hostBadge) {
                    topRow.append(dot, hostBadge, toolEl, dirEl, badgesWrap);
                } else {
                    topRow.append(dot, toolEl, dirEl, badgesWrap);
                }

                const lineRow = document.createElement('code');
                lineRow.className = 'term-jp-line';
                const preview = (s.last_line || '').trim();
                if (preview) {
                    lineRow.textContent = preview;
                } else {
                    lineRow.dataset.placeholder = 'true';
                    lineRow.textContent = entry.state === 'exited' ? '进程已退出' : '就绪，等待输入…';
                }

                btn.append(topRow, lineRow);
            } else {
                btn.dataset.jpAction = entry.action;
                btn.classList.add('term-jp-action-item');

                const topRow = document.createElement('div');
                topRow.className = 'term-jp-item-top';

                const sym = document.createElement('span');
                sym.className = 'term-jp-action-sym';
                sym.setAttribute('aria-hidden', 'true');
                sym.textContent = entry.symbol;

                const labelEl = document.createElement('span');
                labelEl.className = 'term-jp-action-label';
                labelEl.textContent = entry.label;

                const hintEl = document.createElement('span');
                hintEl.className = 'term-jp-action-hint';
                hintEl.textContent = entry.hint;

                topRow.append(sym, labelEl, hintEl);
                btn.append(topRow);
            }

            btn.addEventListener('pointermove', () => {
                if (state.jumpActiveIndex !== idx) {
                    setJumpActiveIndex(idx, false);
                }
            });
            btn.addEventListener('click', () => {
                activateJumpEntry(entry);
            });

            frag.append(btn);
        }

        dom.jumpListEl.replaceChildren(frag);
        const targetIndex = preservedIndex >= 0 ? preservedIndex : 0;
        setJumpActiveIndex(targetIndex, resetActive);
        actions.scheduleNativeLayoutSync?.();
    }

    function openJumpPalette(triggerEl: HTMLElement | null = null): void {
        if (state.remoteMode || !dom.jumpPaletteEl) return;
        actions.closeLayoutMenu(false);
        actions.closeNewShellMenu?.(false);
        actions.closeProxyPopover?.(false);
        if (state.quickLaunchOpen) {
            actions.closeQuickLaunch(false);
        }
        state.jumpTriggerEl = triggerEl || (document.activeElement instanceof HTMLElement ? document.activeElement : null);
        state.jumpPaletteOpen = true;
        state.jumpFilter = 'all';
        state.jumpActiveIndex = 0;
        if (dom.jumpInputEl) {
            dom.jumpInputEl.value = '';
        }
        dom.jumpPaletteEl.hidden = false;
        dom.jumpBtn?.setAttribute('aria-expanded', 'true');
        renderJumpPaletteList(true);
        actions.scheduleNativeLayoutSync({ immediate: true });
        dom.jumpInputEl?.focus({ preventScroll: true });
        void actions.syncSessionsFromServer(true);
        requestAnimationFrame(() => {
            if (state.jumpPaletteOpen && dom.jumpInputEl && document.activeElement !== dom.jumpInputEl) {
                dom.jumpInputEl.focus({ preventScroll: true });
            }
        });
    }

    function closeJumpPalette(restoreFocus = false): void {
        if (!state.jumpPaletteOpen) return;
        state.jumpPaletteOpen = false;
        state.jumpRenderedEntries = [];
        state.jumpActiveIndex = 0;
        if (dom.jumpPaletteEl) dom.jumpPaletteEl.hidden = true;
        dom.jumpBtn?.setAttribute('aria-expanded', 'false');
        dom.jumpInputEl?.removeAttribute('aria-activedescendant');
        actions.scheduleNativeLayoutSync({ immediate: true });

        const returnTo = state.jumpTriggerEl;
        state.jumpTriggerEl = null;
        if (restoreFocus) {
            if (
                returnTo
                && returnTo.isConnected
                && !returnTo.hidden
                && returnTo.offsetParent !== null
            ) {
                actions.requestGuestFrameFocus();
                returnTo.focus({ preventScroll: true });
            } else if (state.isPageVisible && state.activeSessionId) {
                actions.focusTerminalEntry(state.tabs.get(state.activeSessionId));
            }
        }
    }

    function toggleJumpPalette(triggerEl: HTMLElement | null = null): void {
        if (state.jumpPaletteOpen) {
            closeJumpPalette(true);
        } else {
            openJumpPalette(triggerEl);
        }
    }

    dom.jumpBtn?.addEventListener('click', () => {
        toggleJumpPalette(dom.jumpBtn);
    });
    dom.jumpBackdropEl?.addEventListener('click', () => {
        closeJumpPalette(true);
    });
    dom.jumpInputEl?.addEventListener('input', () => {
        renderJumpPaletteList(true);
    });
    if (dom.jumpFiltersEl) {
        for (const btn of dom.jumpFiltersEl.querySelectorAll<HTMLButtonElement>('button[data-jp-filter]')) {
            btn.addEventListener('click', () => {
                const nextFilter = (btn.dataset.jpFilter || 'all') as JumpFilterId;
                if (
                    nextFilter === 'all'
                    || nextFilter === 'blocked'
                    || nextFilter === 'done'
                    || nextFilter === 'working'
                ) {
                    state.jumpFilter = nextFilter;
                    renderJumpPaletteList(true);
                    dom.jumpInputEl?.focus({ preventScroll: true });
                }
            });
        }
    }
    dom.jumpPaletteEl?.addEventListener('keydown', (ev: KeyboardEvent) => {
        if (!state.jumpPaletteOpen || ev.isComposing || ev.keyCode === 229) return;
        if (ev.key === 'ArrowDown' || (ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'n')) {
            ev.preventDefault();
            ev.stopPropagation();
            setJumpActiveIndex(state.jumpActiveIndex + 1, true);
            return;
        }
        if (ev.key === 'ArrowUp') {
            ev.preventDefault();
            ev.stopPropagation();
            setJumpActiveIndex(state.jumpActiveIndex - 1, true);
            return;
        }
        if (ev.key === 'Enter') {
            if (ev.target instanceof HTMLButtonElement && ev.target.hasAttribute('data-jp-filter')) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            const picked = state.jumpRenderedEntries[state.jumpActiveIndex] ?? state.jumpRenderedEntries[0];
            activateJumpEntry(picked);
            return;
        }
        if (ev.key === 'Escape') {
            ev.preventDefault();
            ev.stopPropagation();
            closeJumpPalette(true);
        }
    });

    actions.syncAttentionToastPlacement = syncAttentionToastPlacement;
    actions.hideAttentionToast = hideAttentionToast;
    actions.dismissAttentionToastIfDisplayed = dismissAttentionToastIfDisplayed;
    actions.showAttentionToast = showAttentionToast;
    actions.acknowledgeSession = acknowledgeSession;
    actions.jumpToSession = jumpToSession;
    actions.setJumpActiveIndex = setJumpActiveIndex;
    actions.activateJumpEntry = activateJumpEntry;
    actions.renderJumpPaletteList = renderJumpPaletteList;
    actions.openJumpPalette = openJumpPalette;
    actions.closeJumpPalette = closeJumpPalette;
    actions.toggleJumpPalette = toggleJumpPalette;
}
