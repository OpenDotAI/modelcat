(() => {
    const root = document.documentElement;
    document.addEventListener('pointerdown', () => root.removeAttribute('data-keyboard-navigation'), true);
    document.addEventListener('keydown', event => {
        if (event.key === 'Tab' || event.key.startsWith('Arrow')) {
            root.setAttribute('data-keyboard-navigation', '');
        }
    }, true);

    const sidebar = document.querySelector('.sidebar');
    if (!sidebar) return;
    const host = sidebar.dataset.shell === 'host';
    const desktop = host || new URLSearchParams(location.search).get('desktop') === '1';

    const pages = [
        { id: 'local', label: '启动台', icon: 'play' },
        { id: 'models', label: '账号池', icon: 'models' },
        { id: 'requests', label: '请求记录', icon: 'activity' },
        { id: 'settings', label: '设置', icon: 'settings', host: desktop, footer: true },
        // Hidden internal / advanced sub-pages (never shown in primary sidebar)
        { id: 'network', label: '节点与网络设置', icon: 'network', hidden: true, navHighlight: 'settings' },
        { id: 'seller', label: 'CAT 平台接单', icon: 'seller', hidden: true, navHighlight: 'settings' },
        { id: 'billing', label: '收益与账单', icon: 'billing', hidden: true, navHighlight: 'settings' },
        { id: 'overview', label: '启动台', icon: 'play', hidden: true, navHighlight: 'local' },
        { id: 'tools', label: '旧版虚拟机工具', icon: 'tools', host: true, hidden: true, navHighlight: 'settings' },
        { id: 'account', label: '旧版平台账号', icon: 'account', host: true, hidden: true, navHighlight: 'settings' }
    ];

    const logo = document.createElement('img');
    logo.src = host ? 'modelcat.svg' : '/modelcat.svg';
    logo.width = logo.height = 24;
    logo.alt = '';

    const brand = document.createElement('div');
    brand.className = 'brand';
    const brandName = document.createElement('span');
    brandName.textContent = 'ModelCat';
    brand.append(logo, brandName);

    const primary = document.createElement('nav');
    primary.className = 'sidebar-primary';
    primary.setAttribute('aria-label', '主导航');

    const footer = document.createElement('nav');
    footer.className = 'sidebar-footer';
    footer.setAttribute('aria-label', '设置');

    const controls = new Map();
    for (const page of pages) {
        if (page.hidden) continue;
        const forwardsToHost = !host && page.host;
        const control = document.createElement(forwardsToHost ? 'a' : 'button');
        if (forwardsToHost) control.href = 'tauri://localhost/vm.html?page=' + page.id;
        else control.type = 'button';
        control.className = 'sidebar-entry';
        control.dataset.icon = page.icon;
        control.dataset.navId = page.id;
        control.textContent = page.label;
        (page.footer ? footer : primary).append(control);
        controls.set(page.id, control);
    }

    sidebar.replaceChildren(brand, primary, footer);

    function pageFor(id) {
        return pages.find(page => page.id === id) || null;
    }

    function select(id, focus = false, networkOrigin = 'settings') {
        const page = pageFor(id) || pageFor('local');
        const highlightId = page.id === 'network' && desktop && controls.has(networkOrigin)
            ? networkOrigin
            : (page.navHighlight || page.id);
        for (const [key, control] of controls) {
            if (key === highlightId) control.setAttribute('aria-current', 'page');
            else control.removeAttribute('aria-current');
        }
        const title = document.getElementById('page-title');
        if (title) {
            if (title.textContent !== page.label) title.textContent = page.label;
            window.modelcatVisuals?.setIcon?.(title, page.icon);
            if (focus) title.focus({ preventScroll: true });
        }
    }

    function onNavigate(handler) {
        for (const [id, control] of controls) {
            if (control.tagName === 'BUTTON') {
                control.addEventListener('click', () => handler(id));
            }
        }
    }

    function canPickProjectDir() {
        return Boolean(window.__TAURI__?.core?.invoke || (desktop && window.parent !== window));
    }

    function chooseProjectDir(initial = null) {
        const normalized = typeof initial === 'string' && initial.trim() ? initial.trim() : null;
        if (window.__TAURI__?.core?.invoke) {
            return window.__TAURI__.core.invoke('choose_project_directory', { initial: normalized });
        }
        if (window.parent !== window) {
            return new Promise((resolve, reject) => {
                const channel = new MessageChannel();
                channel.port1.onmessage = event => {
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

    window.modelcatChooseProjectDir = chooseProjectDir;
    window.modelcatNavigation = { pageFor, select, onNavigate, chooseProjectDir, canPickProjectDir };
})();
