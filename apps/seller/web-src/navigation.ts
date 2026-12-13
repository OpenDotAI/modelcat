import type { ModelcatNavigation, NavPage } from './types';

interface InternalNavPage extends NavPage {
    footer?: boolean;
    legacyVmOnly?: boolean;
}

interface TerminalBadgeOptions {
    count?: number;
    unread?: boolean;
    blockedCount?: number;
    doneCount?: number;
    workingCount?: number;
}

interface ChooseProjectDirMessage {
    error?: unknown;
    path?: string | null;
}

(() => {
    const root = document.documentElement;
    document.addEventListener('pointerdown', () => root.removeAttribute('data-keyboard-navigation'), true);
    document.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.key === 'Tab' || event.key.startsWith('Arrow')) {
            root.setAttribute('data-keyboard-navigation', '');
        }
    }, true);

    const sidebar = document.querySelector<HTMLElement>('.sidebar');
    if (!sidebar) return;
    const host = sidebar.dataset.shell === 'host';
    const searchParams = new URLSearchParams(location.search);
    const desktop = host || searchParams.get('desktop') === '1';
    const isSshHost = searchParams.get('ssh') === '1';

    const pages: InternalNavPage[] = [
        { id: 'overview', group: 'run', label: '概览', icon: 'overview', host: desktop },
        { id: 'requests', group: 'run', label: '请求记录', icon: 'activity' },
        { id: 'models', group: 'models', label: '模型来源', icon: 'models' },
        { id: 'local', group: 'models', label: '启动器', icon: 'play' },
        { id: 'terminal', group: 'models', label: '终端', icon: 'terminal' },
        { id: 'tools', group: 'models', label: '工具管理', icon: 'tools', host: true, legacyVmOnly: true },
        { id: 'egress', group: 'network', label: '固定出口', icon: 'shield', host: desktop },
        { id: 'remote', group: 'network', label: '远程访问', icon: 'network', host: desktop },
        { id: 'account', group: '', label: '账号', icon: 'account', host: true, footer: true, legacyVmOnly: true },
        { id: 'settings', group: '', label: '设置', icon: 'settings', host: true, footer: true },
        { id: 'network', group: '', label: '设置', icon: 'settings', footer: true }
    ];

    const logo = document.createElement('img');
    logo.src = 'modelcat.svg';
    logo.width = logo.height = 36;
    logo.alt = '';
    const brand = document.createElement('div');
    brand.className = 'brand';
    brand.append(logo, 'ModelCat');

    let hostSwitcherWrap: HTMLDivElement | null = null;
    if (host) {
        hostSwitcherWrap = document.createElement('div');
        hostSwitcherWrap.id = 'sidebar-host-switcher-wrap';
        hostSwitcherWrap.className = 'sidebar-host-switcher-wrap';

        const switcherBtn = document.createElement('button');
        switcherBtn.type = 'button';
        switcherBtn.id = 'sidebar-host-switcher';
        switcherBtn.className = 'sidebar-host-switcher';
        switcherBtn.dataset.mode = 'local';
        switcherBtn.dataset.state = 'idle';
        switcherBtn.setAttribute('aria-haspopup', 'menu');
        switcherBtn.setAttribute('aria-expanded', 'false');
        switcherBtn.setAttribute('aria-controls', 'sidebar-host-menu');
        switcherBtn.title = '切换本机或 SSH 远端主机';

        const hostDot = document.createElement('span');
        hostDot.id = 'sidebar-host-dot';
        hostDot.className = 'sidebar-host-dot';
        hostDot.setAttribute('aria-hidden', 'true');

        const hostLabel = document.createElement('span');
        hostLabel.id = 'sidebar-host-label';
        hostLabel.className = 'sidebar-host-label';
        hostLabel.textContent = '本机';

        const hostBadge = document.createElement('span');
        hostBadge.id = 'sidebar-host-badge';
        hostBadge.className = 'sidebar-host-badge';
        hostBadge.textContent = 'SSH';
        hostBadge.hidden = true;

        const hostChevron = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        hostChevron.setAttribute('class', 'sidebar-host-chevron');
        hostChevron.setAttribute('viewBox', '0 0 12 12');
        hostChevron.setAttribute('width', '12');
        hostChevron.setAttribute('height', '12');
        hostChevron.setAttribute('fill', 'none');
        hostChevron.setAttribute('aria-hidden', 'true');
        const chevronPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        chevronPath.setAttribute('d', 'M3 4.5L6 7.5L9 4.5');
        chevronPath.setAttribute('stroke', 'currentColor');
        chevronPath.setAttribute('stroke-width', '1.4');
        chevronPath.setAttribute('stroke-linecap', 'round');
        chevronPath.setAttribute('stroke-linejoin', 'round');
        hostChevron.append(chevronPath);

        switcherBtn.append(hostDot, hostLabel, hostBadge, hostChevron);

        const hostMenu = document.createElement('div');
        hostMenu.id = 'sidebar-host-menu';
        hostMenu.className = 'sidebar-host-menu';
        hostMenu.setAttribute('role', 'menu');
        hostMenu.setAttribute('aria-label', '选择主机');
        hostMenu.hidden = true;

        hostSwitcherWrap.append(switcherBtn, hostMenu);
    }

    const primary = document.createElement('nav');
    primary.className = 'sidebar-primary';
    primary.setAttribute('aria-label', '主导航');
    const footer = document.createElement('nav');
    footer.className = 'sidebar-footer';
    footer.setAttribute('aria-label', desktop ? '账号设置' : '设置');
    if (host) footer.dataset.compactFooter = 'true';

    const groupEntries: ReadonlyArray<readonly [string, string]> = [
        ['run', '运行'],
        ['models', '工作台'],
        ['network', '网络']
    ];
    const groups = new Map<string, HTMLDivElement>(
        groupEntries.map(([id, name]): [string, HTMLDivElement] => {
            const group = document.createElement('div');
            group.className = 'sidebar-group';
            group.setAttribute('role', 'group');
            const label = document.createElement('p');
            label.id = 'nav-' + id;
            label.textContent = name;
            group.setAttribute('aria-labelledby', label.id);
            group.append(label);
            return [id, group];
        })
    );

    const controls = new Map<string, HTMLAnchorElement | HTMLButtonElement>();
    for (const page of pages) {
        if ((!desktop && page.host) || (desktop && page.id === 'network')) continue;
        if (host && page.id === 'settings') {
            const footerRow = document.createElement('div');
            footerRow.className = 'sidebar-footer-row';

            const catPill = document.createElement('button');
            catPill.type = 'button';
            catPill.id = 'sidebar-cat-pill';
            catPill.className = 'sidebar-cat-pill';
            catPill.dataset.state = 'unbound';
            catPill.dataset.interactive = 'true';
            catPill.title = 'CAT 账号未绑定，点击前往绑定';
            catPill.setAttribute('aria-label', 'CAT 账号未绑定，点击前往绑定');

            const dot = document.createElement('span');
            dot.className = 'sidebar-cat-dot';
            dot.setAttribute('aria-hidden', 'true');

            const meta = document.createElement('span');
            meta.className = 'sidebar-cat-meta';
            const label = document.createElement('span');
            label.className = 'sidebar-cat-label';
            label.textContent = 'CAT';
            const value = document.createElement('span');
            value.className = 'sidebar-cat-value';
            value.textContent = '未绑定';
            meta.append(label, value);

            catPill.append(dot, meta);

            const settingsBtn = document.createElement('button');
            settingsBtn.type = 'button';
            settingsBtn.className = 'sidebar-entry sidebar-settings-btn';
            settingsBtn.dataset.icon = page.icon;
            settingsBtn.dataset.navId = page.id;
            settingsBtn.dataset.page = page.id;
            settingsBtn.setAttribute('aria-label', page.label);
            settingsBtn.title = page.label;
            const updateDot = document.createElement('span');
            updateDot.className = 'sidebar-update-dot';
            updateDot.setAttribute('aria-hidden', 'true');
            updateDot.hidden = true;
            settingsBtn.append(updateDot);

            footerRow.append(catPill, settingsBtn);
            footer.append(footerRow);
            controls.set(page.id, settingsBtn);
            continue;
        }
        const forwardsToHost = !host && Boolean(page.host) && page.id !== 'overview';
        let control: HTMLAnchorElement | HTMLButtonElement;
        if (forwardsToHost) {
            const link = document.createElement('a');
            link.href = 'tauri://localhost/vm.html?page=' + page.id;
            control = link;
        } else {
            const button = document.createElement('button');
            button.type = 'button';
            control = button;
        }
        control.className = 'sidebar-entry';
        control.dataset.icon = page.icon;
        control.dataset.navId = page.id;
        control.textContent = page.label;
        if (page.legacyVmOnly) {
            control.dataset.legacyVmOnly = 'true';
            control.hidden = true;
        }
        const parent: HTMLElement = page.footer ? footer : (groups.get(page.group) || primary);
        if (page.group && !parent.parentNode) primary.append(parent);
        parent.append(control);
        controls.set(page.id, control);
    }
    if (hostSwitcherWrap) {
        sidebar.replaceChildren(brand, hostSwitcherWrap, primary, footer);
    } else {
        sidebar.replaceChildren(brand, primary, footer);
    }

    const RETIRED_PAGES = new Set(['seller', 'billing', 'earnings']);

    function pageFor(id?: string | null): NavPage | null {
        if (!id || RETIRED_PAGES.has(String(id).trim().toLowerCase())) return null;
        return pages.find(page => page.id === id) ?? null;
    }

    function resolvePageId(raw?: string | null, fallback = 'overview'): string {
        const cleaned = String(raw || '').replace(/^#/, '').trim().toLowerCase();
        if (!cleaned || RETIRED_PAGES.has(cleaned)) return fallback;
        return pageFor(cleaned)?.id || fallback;
    }

    function select(id: string, focus = false, networkOrigin = 'settings'): void {
        const page = pageFor(id) || pageFor('overview');
        if (!page) return;
        const current = desktop && page.id === 'network' && controls.has(networkOrigin)
            ? networkOrigin
            : page.id;
        for (const [key, control] of controls) {
            if (key === current) control.setAttribute('aria-current', 'page');
            else control.removeAttribute('aria-current');
        }
        const title = document.getElementById('page-title');
        if (title) {
            const heading = page.id === 'egress' ? '固定出口' : page.label;
            if (title.textContent !== heading) title.textContent = heading;
            title.querySelector(':scope > .glyph')?.remove();
            delete title.dataset.glyph;
            if (focus) title.focus({ preventScroll: true });
        }
    }

    function onNavigate(handler: (id: string) => void): void {
        for (const [id, control] of controls) {
            if (control.tagName === 'BUTTON') control.addEventListener('click', () => handler(id));
        }
    }

    function canPickProjectDir(): boolean {
        if (isSshHost) return false;
        return Boolean(window.__TAURI__?.core?.invoke || (desktop && window.parent !== window));
    }

    function chooseProjectDir(initial: string | null = null): Promise<string | null> {
        const normalized = typeof initial === 'string' && initial.trim() ? initial.trim() : null;
        if (window.__TAURI__?.core?.invoke) {
            return window.__TAURI__.core.invoke<string | null>('choose_project_directory', { initial: normalized });
        }
        if (window.parent !== window) {
            return new Promise<string | null>((resolve, reject) => {
                const channel = new MessageChannel();
                channel.port1.onmessage = (event: MessageEvent<ChooseProjectDirMessage | null | undefined>) => {
                    channel.port1.close();
                    if (event.data?.error) reject(new Error(String(event.data.error)));
                    else resolve(event.data?.path ?? null);
                };
                channel.port1.onmessageerror = () => {
                    channel.port1.close();
                    reject(new Error('无法读取桌面目录选择结果'));
                };
                window.parent.postMessage(
                    { type: 'modelcat:choose-project-dir', initial: normalized },
                    '*',
                    [channel.port2]
                );
            });
        }
        return Promise.reject(new Error('仅 ModelCat 桌面应用支持原生目录选择，请手动输入项目路径'));
    }

    function setTerminalBadge(
        countOrOpts: number | TerminalBadgeOptions = {},
        unreadArg = false
    ): void {
        const count = typeof countOrOpts === 'number' ? countOrOpts : (countOrOpts?.count ?? 0);
        const unread = typeof countOrOpts === 'number' ? unreadArg : Boolean(countOrOpts?.unread);
        const blockedCount = typeof countOrOpts === 'number'
            ? 0
            : Math.max(0, Number(countOrOpts?.blockedCount) || 0);
        const doneCount = typeof countOrOpts === 'number'
            ? 0
            : Math.max(0, Number(countOrOpts?.doneCount) || 0);
        const workingCount = typeof countOrOpts === 'number'
            ? 0
            : Math.max(0, Number(countOrOpts?.workingCount) || 0);
        const control = controls.get('terminal');
        if (!control) return;
        let wrap = control.querySelector<HTMLSpanElement>('.sidebar-term-meta');
        const safeCount = Math.max(0, Number(count) || 0);
        const attention: 'blocked' | 'done' | '' = blockedCount > 0
            ? 'blocked'
            : (doneCount > 0 ? 'done' : '');
        const showUnread = Boolean(unread) || attention !== '';
        if (safeCount === 0 && !showUnread) {
            wrap?.remove();
            delete control.dataset.attention;
            control.removeAttribute('title');
            return;
        }
        if (attention === 'blocked') {
            control.dataset.attention = 'blocked';
            control.title = `${safeCount} 个终端会话，${blockedCount} 个待确认`;
        } else if (attention === 'done') {
            control.dataset.attention = 'done';
            control.title = `${safeCount} 个终端会话，${doneCount} 个已完成`;
        } else {
            delete control.dataset.attention;
            if (safeCount > 0) {
                control.title = workingCount > 0
                    ? `${safeCount} 个终端会话，${workingCount} 个运行中`
                    : `${safeCount} 个终端会话`;
            } else {
                control.removeAttribute('title');
            }
        }
        if (!wrap) {
            wrap = document.createElement('span');
            wrap.className = 'sidebar-term-meta';
            control.append(wrap);
        }
        wrap.replaceChildren();
        if (showUnread && (safeCount === 0 || attention === '')) {
            const dot = document.createElement('span');
            dot.className = 'sidebar-term-unread-dot';
            dot.setAttribute('aria-label', '有新输出');
            wrap.append(dot);
        }
        if (safeCount > 0) {
            const pill = document.createElement('span');
            pill.className = 'sidebar-term-count';
            if (attention) {
                pill.dataset.attention = attention;
            }
            pill.textContent = String(safeCount);
            wrap.append(pill);
        }
    }

    window.modelcatChooseProjectDir = chooseProjectDir;
    const navigationApi: ModelcatNavigation = {
        pageFor,
        resolvePageId,
        select,
        onNavigate,
        chooseProjectDir,
        canPickProjectDir,
        setTerminalBadge
    };
    window.modelcatNavigation = navigationApi;
})();
