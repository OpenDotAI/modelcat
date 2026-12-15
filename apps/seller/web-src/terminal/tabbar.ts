import {
    LAYOUT_PRESETS,
    SLOT_ICONS,
    type TerminalContext,
} from './types';
import {
    agentStateLabel,
    clampNumber,
    effectiveAgentState,
    formatProxyBadge,
    pathBasename,
    presetGridSvg,
    toolBadgeText,
} from './utils';

export function registerTabBar(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function scrollActiveTabIntoView(): void {
        if (!state.activeSessionId || !dom.tabListEl || !state.isPageVisible) return;
        const activeTabEl = dom.tabListEl.querySelector<HTMLElement>(
            `.term-tab[data-session-id="${CSS.escape(state.activeSessionId)}"]`
        );
        activeTabEl?.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
    }

    function selectSession(id: string | null, focusTerm = true): void {
        if (!actions.isMultiPane()) {
            const chosen = id && state.tabs.has(id) ? id : (state.sessionsOrder[0] || null);
            state.slotSessionIds = [chosen];
            state.focusedSlotIndex = 0;
            actions.syncActiveFromFocusedSlot();
            actions.commitLayoutAndRefresh(focusTerm, false);
            return;
        }

        if (id && state.tabs.has(id)) {
            const existingIdx = state.slotSessionIds.indexOf(id);
            if (existingIdx >= 0) {
                state.collapsedSlots.delete(existingIdx);
                state.focusedSlotIndex = existingIdx;
                if (state.zoomedSlotIndex !== null && state.zoomedSlotIndex !== existingIdx) {
                    state.zoomedSlotIndex = existingIdx;
                }
            } else {
                const targetIdx = state.zoomedSlotIndex !== null
                    ? state.zoomedSlotIndex
                    : clampNumber(state.focusedSlotIndex, 0, Math.max(0, actions.slotCount() - 1));
                state.collapsedSlots.delete(targetIdx);
                state.slotSessionIds[targetIdx] = id;
                state.focusedSlotIndex = targetIdx;
            }
        } else if (state.sessionsOrder.length > 0 && state.slotSessionIds.every(s => !s || !state.tabs.has(s))) {
            // Initial hydration of an empty multi-pane grid when sessions exist
            for (let i = 0; i < state.slotSessionIds.length && i < state.sessionsOrder.length; i++) {
                state.slotSessionIds[i] = state.sessionsOrder[i];
            }
            state.focusedSlotIndex = 0;
        }

        actions.syncActiveFromFocusedSlot();
        actions.commitLayoutAndRefresh(focusTerm, false);
    }

    function renderEmptyState(): void {
        const hasSessions = state.sessionsOrder.length > 0;
        if (dom.tabBarEl) dom.tabBarEl.hidden = !hasSessions;
        if (dom.emptyEl) dom.emptyEl.hidden = hasSessions;
        if (dom.infoBarEl) dom.infoBarEl.hidden = !hasSessions || actions.isMultiPane();
        if (dom.workspaceBodyEl) dom.workspaceBodyEl.hidden = !hasSessions;
        dom.stageEl.hidden = !hasSessions;
        if (!hasSessions) {
            state.collapsedSlots.clear();
            closeLayoutMenu(false);
        }
        state.previewController?.syncHasSessions(hasSessions);
        actions.syncPolling();
    }

    function renderTabBar(): void {
        if (!dom.tabListEl) return;
        const tabListEl = dom.tabListEl;
        const existingById = new Map<string, HTMLElement>();
        for (const child of Array.from(tabListEl.children)) {
            if (child instanceof HTMLElement) {
                const sid = child.dataset.sessionId;
                if (sid) existingById.set(sid, child);
            }
        }
        const activeIds = new Set(state.sessionsOrder);
        for (const [sid, el] of existingById.entries()) {
            if (!activeIds.has(sid)) {
                el.remove();
                existingById.delete(sid);
            }
        }

        const multi = actions.isMultiPane();
        const visibleSet = new Set<string>();
        if (multi) {
            for (const sid of state.slotSessionIds) {
                if (sid) visibleSet.add(sid);
            }
        }

        let prevNode: HTMLElement | null = null;
        for (const id of state.sessionsOrder) {
            const tab = state.tabs.get(id);
            if (!tab) continue;
            const s = tab.session;
            const isActive = id === state.activeSessionId;
            const isVisibleInGrid = multi && visibleSet.has(id);
            const isDisplayedInPane = multi && actions.isTabDisplayed(id);
            const agentState = effectiveAgentState(s);
            const isExited = agentState === 'exited';
            const dirName = pathBasename(s.cwd);
            const toolName = toolBadgeText(s.tool_kind);
            const titleKey = dirName ? `${toolName}\u0000${dirName}` : toolName;
            const tooltipParts = [`${s.title || toolName} (${agentStateLabel(agentState)})`];
            if (s.cwd) tooltipParts.push(s.cwd);
            if (s.last_line) tooltipParts.push(s.last_line);
            const tooltip = tooltipParts.join('\n');
            const statusAttr = isExited ? 'exited' : (tab.unread ? 'unread' : 'running');

            let item = existingById.get(id);
            if (!item) {
                item = document.createElement('div');
                item.className = 'term-tab';
                item.dataset.sessionId = id;
                item.setAttribute('role', 'presentation');

                const mainBtn = document.createElement('button');
                mainBtn.type = 'button';
                mainBtn.className = 'term-tab-main';
                mainBtn.setAttribute('role', 'tab');

                const dot = document.createElement('span');
                dot.className = 'term-tab-dot';
                dot.setAttribute('aria-hidden', 'true');

                const titleSpan = document.createElement('span');
                titleSpan.className = 'term-tab-title';

                const tabStatePill = document.createElement('span');
                tabStatePill.className = 'term-state-pill term-tab-state';
                tabStatePill.hidden = true;

                mainBtn.append(dot, titleSpan, tabStatePill);
                mainBtn.addEventListener('click', () => {
                    selectSession(id, true);
                    actions.acknowledgeSession(id);
                });
                mainBtn.addEventListener('keydown', (event: KeyboardEvent) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    if (state.sessionsOrder.length < 2) return;
                    event.preventDefault();
                    const curIdx = state.sessionsOrder.indexOf(id);
                    if (curIdx < 0) return;
                    let targetIdx = curIdx;
                    if (event.key === 'ArrowRight') targetIdx = (curIdx + 1) % state.sessionsOrder.length;
                    else if (event.key === 'ArrowLeft') targetIdx = (curIdx - 1 + state.sessionsOrder.length) % state.sessionsOrder.length;
                    else if (event.key === 'Home') targetIdx = 0;
                    else if (event.key === 'End') targetIdx = state.sessionsOrder.length - 1;
                    const targetId = state.sessionsOrder[targetIdx];
                    if (targetId) {
                        selectSession(targetId, false);
                        actions.acknowledgeSession(targetId);
                        const nextBtn = tabListEl.querySelector<HTMLButtonElement>(
                            `.term-tab[data-session-id="${CSS.escape(targetId)}"] .term-tab-main`
                        );
                        nextBtn?.focus();
                    }
                });

                const closeTabBtn = document.createElement('button');
                closeTabBtn.type = 'button';
                closeTabBtn.className = 'term-tab-close';
                closeTabBtn.title = '关闭会话';
                closeTabBtn.textContent = '×';
                closeTabBtn.addEventListener('click', (event: MouseEvent) => {
                    event.stopPropagation();
                    void actions.closeSession(id);
                });

                item.append(mainBtn, closeTabBtn);
            }

            item.dataset.active = String(isActive);
            item.dataset.visibleInGrid = String(isVisibleInGrid);
            item.dataset.status = statusAttr;
            item.dataset.agentState = agentState;
            const mainBtn = item.querySelector<HTMLButtonElement>('.term-tab-main');
            const dotSpan = item.querySelector<HTMLSpanElement>('.term-tab-dot');
            const titleSpan = item.querySelector<HTMLSpanElement>('.term-tab-title');
            const tabStatePill = item.querySelector<HTMLSpanElement>('.term-tab-state');
            const closeTabBtn = item.querySelector<HTMLButtonElement>('.term-tab-close');
            if (dotSpan) {
                dotSpan.title = agentStateLabel(agentState);
            }
            if (tabStatePill) {
                // In multi-pane mode, panes currently visible on screen already render
                // their own status pill in `.term-slot-head`, so omit the duplicate pill
                // from the top tab bar. Keep it in single-pane mode or for hidden/background tabs.
                const showTabPill =
                    !isDisplayedInPane &&
                    (agentState === 'blocked' || agentState === 'done' || agentState === 'exited');
                if (showTabPill) {
                    const label = agentStateLabel(agentState);
                    tabStatePill.hidden = false;
                    tabStatePill.dataset.agentState = agentState;
                    if (tabStatePill.textContent !== label) tabStatePill.textContent = label;
                } else {
                    tabStatePill.hidden = true;
                    delete tabStatePill.dataset.agentState;
                }
            }
            if (mainBtn) {
                mainBtn.setAttribute('aria-selected', String(isActive));
                mainBtn.tabIndex = isActive ? 0 : -1;
                if (mainBtn.title !== tooltip) mainBtn.title = tooltip;
            }
            if (titleSpan && titleSpan.dataset.titleKey !== titleKey) {
                titleSpan.dataset.titleKey = titleKey;
                const toolEl = document.createElement('span');
                toolEl.className = 'term-tab-tool';
                toolEl.textContent = toolName;
                if (dirName) {
                    const dirEl = document.createElement('span');
                    dirEl.className = 'term-tab-dir';
                    dirEl.textContent = dirName;
                    titleSpan.replaceChildren(toolEl, dirEl);
                } else {
                    titleSpan.replaceChildren(toolEl);
                }
            }
            if (closeTabBtn) {
                const closeLabel = `关闭 ${s.title || toolBadgeText(s.tool_kind)}`;
                if (closeTabBtn.getAttribute('aria-label') !== closeLabel) {
                    closeTabBtn.setAttribute('aria-label', closeLabel);
                }
            }

            const expectedNext: Element | null = prevNode
                ? prevNode.nextElementSibling
                : tabListEl.firstElementChild;
            if (item !== expectedNext) {
                tabListEl.insertBefore(item, expectedNext || null);
            }
            prevNode = item;
        }
    }

    function renderInfoBar(): void {
        if (actions.isMultiPane()) return;
        const tab = state.activeSessionId ? state.tabs.get(state.activeSessionId) : null;
        if (!tab) return;
        const s = tab.session;

        // Single-pane mode already renders the status pill on `.term-tab` right above `#term-infobar`;
        // keep `#term-info-state-pill` hidden so `[已完成]` / `[待确认]` never duplicates.
        if (dom.infoStatePillEl) {
            dom.infoStatePillEl.hidden = true;
            dom.infoStatePillEl.textContent = '';
            delete dom.infoStatePillEl.dataset.agentState;
        }
        if (dom.infoCwdEl) {
            dom.infoCwdEl.textContent = s.cwd || '—';
            dom.infoCwdEl.title = s.cwd || '';
        }
        if (dom.infoProxyBadgeEl) {
            const badge = formatProxyBadge(s, false);
            dom.infoProxyBadgeEl.textContent = badge.text;
            dom.infoProxyBadgeEl.dataset.mode = badge.mode;
            dom.infoProxyBadgeEl.title = badge.title;
            dom.infoProxyBadgeEl.disabled = state.remoteMode;
        }
    }

    function renderLayoutMenuState(): void {
        const def = actions.currentPresetDef();
        if (dom.layoutBtn) {
            if (dom.layoutBtn.dataset.preset !== def.id) {
                dom.layoutBtn.dataset.preset = def.id;
                dom.layoutBtn.innerHTML = presetGridSvg(def.cols, def.rows);
            }
            dom.layoutBtn.dataset.active = String(def.cols * def.rows > 1);
            dom.layoutBtn.title = `分屏布局（当前：${def.label}）`;
            dom.layoutBtn.setAttribute('aria-label', `分屏布局，当前为${def.label}`);
        }
        for (const [id, btn] of state.layoutOptionButtons.entries()) {
            const selected = id === state.layoutPreset;
            btn.setAttribute('aria-checked', String(selected));
            btn.dataset.selected = String(selected);
        }
        if (state.layoutResetBtn) {
            state.layoutResetBtn.disabled = !actions.hasCustomWeights();
        }
    }

    function buildLayoutMenu(): void {
        if (!dom.layoutMenuEl) return;
        state.layoutOptionButtons.clear();
        const frag = document.createDocumentFragment();

        for (const preset of LAYOUT_PRESETS) {
            const item = document.createElement('button');
            item.type = 'button';
            item.className = 'term-layout-option';
            item.setAttribute('role', 'menuitemradio');
            item.setAttribute('aria-checked', 'false');
            item.dataset.layoutPreset = preset.id;
            item.innerHTML =
                `<span class="term-layout-option-icon" aria-hidden="true">${presetGridSvg(preset.cols, preset.rows)}</span>` +
                `<span class="term-layout-option-label">${preset.label}</span>` +
                `<span class="term-layout-option-dim">${preset.dimText}</span>` +
                `<span class="term-layout-option-check" aria-hidden="true">${SLOT_ICONS.check}</span>`;
            item.addEventListener('click', () => {
                actions.switchLayoutPreset(preset.id);
            });
            state.layoutOptionButtons.set(preset.id, item);
            frag.append(item);
        }

        const sep = document.createElement('div');
        sep.className = 'term-layout-menu-sep';
        sep.setAttribute('role', 'separator');
        frag.append(sep);

        const resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.id = 'term-layout-reset';
        resetBtn.className = 'term-layout-option term-layout-reset';
        resetBtn.setAttribute('role', 'menuitem');
        resetBtn.textContent = '重置比例';
        resetBtn.disabled = true;
        resetBtn.addEventListener('click', () => {
            actions.resetWeightsToEqual();
            closeLayoutMenu(false);
        });
        state.layoutResetBtn = resetBtn;
        frag.append(resetBtn);

        dom.layoutMenuEl.replaceChildren(frag);
        renderLayoutMenuState();
    }

    function openLayoutMenu(): void {
        if (!dom.layoutMenuEl || !dom.layoutBtn) return;
        state.layoutMenuOpen = true;
        renderLayoutMenuState();
        dom.layoutMenuEl.hidden = false;
        dom.layoutBtn.setAttribute('aria-expanded', 'true');
    }

    function closeLayoutMenu(restoreFocus = false): void {
        if (!state.layoutMenuOpen) return;
        state.layoutMenuOpen = false;
        if (dom.layoutMenuEl) dom.layoutMenuEl.hidden = true;
        if (dom.layoutBtn) {
            dom.layoutBtn.setAttribute('aria-expanded', 'false');
            if (restoreFocus) dom.layoutBtn.focus();
        }
    }

    dom.layoutBtn?.addEventListener('click', ev => {
        ev.stopPropagation();
        if (state.layoutMenuOpen) closeLayoutMenu(false);
        else openLayoutMenu();
    });

    dom.zoomRestoreBtn?.addEventListener('click', () => {
        actions.setZoomedSlot(null);
    });

    actions.scrollActiveTabIntoView = scrollActiveTabIntoView;
    actions.selectSession = selectSession;
    actions.renderEmptyState = renderEmptyState;
    actions.renderTabBar = renderTabBar;
    actions.renderInfoBar = renderInfoBar;
    actions.buildLayoutMenu = buildLayoutMenu;
    actions.renderLayoutMenuState = renderLayoutMenuState;
    actions.openLayoutMenu = openLayoutMenu;
    actions.closeLayoutMenu = closeLayoutMenu;
}
