import { LOCAL_HOST_ID, apiPathForHost } from './hosts';
import type { TerminalContext, TerminalProxyStatus } from './types';
import { isProxyStatusAvailable } from './utils';

export function registerProxyPopover(ctx: TerminalContext): void {
    const { dom, state, actions } = ctx;

    function closeProxyPopover(restoreFocus = false): void {
        if (!state.proxyPopoverOpen) return;
        state.proxyPopoverOpen = false;
        state.proxyPopoverSeq += 1;
        state.proxyPopoverLoading = false;
        const anchor = state.proxyPopoverAnchor;
        state.proxyPopoverSessionId = null;
        state.proxyPopoverAnchor = null;
        if (anchor) {
            anchor.setAttribute('aria-expanded', 'false');
        }
        if (dom.proxyPopoverEl) {
            dom.proxyPopoverEl.hidden = true;
            dom.proxyPopoverEl.replaceChildren();
        }
        actions.scheduleNativeLayoutSync({ immediate: true });
        if (restoreFocus && anchor && document.contains(anchor)) {
            anchor.focus({ preventScroll: true });
        }
    }

    function positionProxyPopover(): void {
        if (!state.proxyPopoverOpen || !dom.proxyPopoverEl || !state.proxyPopoverAnchor) return;
        const rect = state.proxyPopoverAnchor.getBoundingClientRect();
        const margin = 8;
        const popRect = dom.proxyPopoverEl.getBoundingClientRect();
        const width = popRect.width || 248;
        const height = popRect.height || 120;
        let left = rect.left;
        if (left + width > window.innerWidth - margin) {
            left = Math.max(margin, rect.right - width);
        }
        left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
        let top = rect.bottom + 6;
        if (top + height > window.innerHeight - margin && rect.top - height - 6 >= margin) {
            top = rect.top - height - 6;
        }
        dom.proxyPopoverEl.style.left = `${Math.round(left)}px`;
        dom.proxyPopoverEl.style.top = `${Math.round(top)}px`;
    }

    function proxyUnavailableHint(status: TerminalProxyStatus | null): string {
        const reason = String(status?.egress_reason || '').trim().toLowerCase();
        if (reason === 'quota_exhausted') {
            return '固定出口流量已用尽，请先在「固定出口」处理';
        }
        if (reason === 'seat_expired') {
            return '固定出口已到期，请先在「固定出口」续费';
        }
        if (reason === 'node_offline') {
            return '固定出口节点暂不可用，请先在「固定出口」检查';
        }
        return '固定出口未就绪，请先在「固定出口」启用';
    }

    function renderProxyPopover(): void {
        if (!state.proxyPopoverOpen || !dom.proxyPopoverEl || !state.proxyPopoverSessionId) return;
        const sid = state.proxyPopoverSessionId;
        const tab = state.tabs.get(sid);
        if (!tab) {
            closeProxyPopover(false);
            return;
        }
        const s = tab.session;
        const directLabel = tab.hostId === LOCAL_HOST_ID ? '本机直连' : '远端直连';
        dom.proxyPopoverEl.replaceChildren();

        const titleEl = document.createElement('div');
        titleEl.className = 'term-proxy-popover-title';
        if (s.proxy_enabled) {
            const region = s.proxy_region ? String(s.proxy_region).trim().toUpperCase() : '';
            titleEl.textContent = region
                ? `当前会话：${region} 代理分流`
                : '当前会话：固定出口代理分流';
        } else {
            titleEl.textContent = `当前会话：${directLabel}`;
        }

        const noteEl = document.createElement('p');
        noteEl.className = 'term-proxy-popover-note';
        noteEl.textContent = '仅重启当前终端会话，不影响其他终端';

        const actionsEl = document.createElement('div');
        actionsEl.className = 'term-proxy-popover-actions';

        if (s.proxy_enabled) {
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.dataset.proxySwitchAction = 'direct';
            switchBtn.textContent = `切换为${directLabel}并重启`;
            switchBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                void actions.restartSession(sid, null, { proxyEnabled: false });
            });
            actionsEl.append(switchBtn);
        } else if (state.proxyPopoverLoading && !state.cachedProxyStatus) {
            const hintEl = document.createElement('p');
            hintEl.className = 'term-proxy-popover-hint';
            hintEl.textContent = '正在检查固定出口状态…';
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.textContent = '切换为代理分流并重启';
            switchBtn.disabled = true;
            actionsEl.append(hintEl, switchBtn);
        } else if (isProxyStatusAvailable(state.cachedProxyStatus)) {
            const switchBtn = document.createElement('button');
            switchBtn.type = 'button';
            switchBtn.className = 'primary term-proxy-popover-btn';
            switchBtn.dataset.proxySwitchAction = 'proxy';
            switchBtn.textContent = '切换为代理分流并重启';
            switchBtn.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                void actions.restartSession(sid, null, { proxyEnabled: true });
            });
            actionsEl.append(switchBtn);
        } else {
            const hintEl = document.createElement('p');
            hintEl.className = 'term-proxy-popover-hint';
            hintEl.textContent = proxyUnavailableHint(state.cachedProxyStatus);
            const settingsLink = document.createElement('button');
            settingsLink.type = 'button';
            settingsLink.className = 'egress-inline-link term-proxy-popover-link';
            settingsLink.textContent = '前往设置 ›';
            settingsLink.addEventListener('click', ev => {
                ev.stopPropagation();
                closeProxyPopover(false);
                state.callbacks.openEgress?.();
            });
            actionsEl.append(hintEl, settingsLink);
        }

        dom.proxyPopoverEl.append(titleEl, noteEl, actionsEl);
        positionProxyPopover();
    }

    function openProxyPopover(sessionId: string, anchor: HTMLButtonElement): void {
        if (state.remoteMode || !dom.proxyPopoverEl) return;
        if (!state.tabs.has(sessionId)) return;
        if (state.proxyPopoverOpen && state.proxyPopoverSessionId === sessionId && state.proxyPopoverAnchor === anchor) {
            closeProxyPopover(true);
            return;
        }
        actions.closeLayoutMenu(false);
        actions.closeNewShellMenu?.(false);
        if (state.proxyPopoverOpen && state.proxyPopoverAnchor && state.proxyPopoverAnchor !== anchor) {
            state.proxyPopoverAnchor.setAttribute('aria-expanded', 'false');
        }
        state.proxyPopoverOpen = true;
        actions.scheduleNativeLayoutSync({ immediate: true });
        state.proxyPopoverSessionId = sessionId;
        state.proxyPopoverAnchor = anchor;
        const seq = ++state.proxyPopoverSeq;
        anchor.setAttribute('aria-expanded', 'true');
        dom.proxyPopoverEl.hidden = false;

        const tab = state.tabs.get(sessionId);
        const needsStatusProbe = Boolean(tab && !tab.session.proxy_enabled && state.api);
        if (needsStatusProbe) {
            state.cachedProxyStatus = null;
        }
        state.proxyPopoverLoading = needsStatusProbe;
        renderProxyPopover();

        if (needsStatusProbe && tab && state.api) {
            void state.api<TerminalProxyStatus>(apiPathForHost(tab.hostId, '/api/terminal/proxy-status'))
                .then(status => {
                    if (seq !== state.proxyPopoverSeq || !state.proxyPopoverOpen) return;
                    state.cachedProxyStatus = status || null;
                    state.proxyPopoverLoading = false;
                    renderProxyPopover();
                })
                .catch(() => {
                    if (seq !== state.proxyPopoverSeq || !state.proxyPopoverOpen) return;
                    state.cachedProxyStatus = null;
                    state.proxyPopoverLoading = false;
                    renderProxyPopover();
                });
        }
    }

    document.addEventListener('click', ev => {
        if (!state.proxyPopoverOpen) return;
        const target = ev.target instanceof Node ? ev.target : null;
        if (target && (dom.proxyPopoverEl?.contains(target) || state.proxyPopoverAnchor?.contains(target))) {
            return;
        }
        closeProxyPopover(false);
    });

    const infoProxyBadgeEl = dom.infoProxyBadgeEl;
    infoProxyBadgeEl?.addEventListener('click', ev => {
        ev.stopPropagation();
        if (state.activeSessionId) {
            openProxyPopover(state.activeSessionId, infoProxyBadgeEl);
        }
    });

    actions.openProxyPopover = openProxyPopover;
    actions.closeProxyPopover = closeProxyPopover;
}
