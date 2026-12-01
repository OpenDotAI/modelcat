(() => {
    const byId = id => document.getElementById(id);
    const section = byId('agy-launcher');
    if (!section) return;

    const toolSwitcher = byId('launcher-tool-switcher');
    const projectDirInput = byId('launcher-project-dir');
    const chooseDirBtn = byId('launcher-choose-dir');
    const recentDirsBox = byId('launcher-recent-dirs');
    const modelSelect = byId('launcher-model');
    const modelHint = byId('launcher-model-hint');
    const emptyCta = byId('launcher-empty-cta');
    const emptyText = byId('launcher-empty-text');
    const emptyBtn = byId('launcher-empty-btn');
    const terminalPills = byId('launcher-terminal-pills');
    const refreshTerminalsBtn = byId('launcher-refresh-terminals');
    const previewCode = byId('launcher-preview-code');
    const previewHint = byId('launcher-preview-hint');
    const launchBtn = byId('launcher-launch-btn');
    const copyBtn = byId('launcher-copy-btn');
    const statusEl = byId('launcher-status');

    const STORAGE_TOOL_KEY = 'modelcat.launcher.tool';
    const STORAGE_DIR_KEY = 'modelcat.launcher.projectDir';
    const STORAGE_RECENT_KEY = 'modelcat.launcher.recentDirs';
    const STORAGE_MODEL_PREFIX = 'modelcat.launcher.model.';

    let api = null;
    let notify = () => {};
    let callbacks = {};
    let latestSnapshot = null;

    let activeTool = readStorage(STORAGE_TOOL_KEY) === 'codex' ? 'codex' : 'agy';
    let terminals = [];
    let selectedTerminal = '';
    let terminalsLoaded = false;
    let loadingTerminals = false;
    let modelSignature = '';
    let previewTimer = 0;
    let previewController = null;
    let lastValidPlan = false;
    let launching = false;
    let copying = false;
    let statusTimer = 0;
    let copyTimer = 0;

    const isAgyConn = conn => conn?.protocol === 'antigravity' || conn?.protocol === 'gemini_api_key';
    const isCodexConn = conn => Boolean(conn?.oauth && conn?.protocol !== 'antigravity');

    function toolLabel(tool = activeTool) {
        return tool === 'codex' ? 'Codex' : 'AGY';
    }

    function endpointBase(tool = activeTool) {
        return tool === 'codex' ? '/api/launcher/codex' : '/api/launcher/agy';
    }

    function readStorage(key) {
        try { return localStorage.getItem(key) || ''; } catch { return ''; }
    }

    function writeStorage(key, value) {
        try {
            if (value) localStorage.setItem(key, value);
            else localStorage.removeItem(key);
        } catch { /* Storage unavailable */ }
    }

    function readRecentDirs() {
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_RECENT_KEY) || '[]');
            return Array.isArray(parsed)
                ? parsed.filter(item => typeof item === 'string' && item.trim()).slice(0, 4)
                : [];
        } catch {
            return [];
        }
    }

    function rememberRecentDir(dir) {
        const clean = String(dir || '').trim();
        if (!clean) return;
        const list = [clean, ...readRecentDirs().filter(item => item !== clean)].slice(0, 4);
        writeStorage(STORAGE_RECENT_KEY, JSON.stringify(list));
        renderRecentDirs();
    }

    function pathBasename(dir) {
        const trimmed = dir.replace(/\/+$/, '');
        if (!trimmed) return '/';
        const parts = trimmed.split('/');
        return parts[parts.length - 1] || trimmed;
    }

    function renderRecentDirs() {
        const recent = readRecentDirs();
        const current = projectDirInput.value.trim();
        recentDirsBox.replaceChildren();
        if (!recent.length) {
            recentDirsBox.hidden = true;
            return;
        }
        recentDirsBox.hidden = false;
        const label = document.createElement('span');
        label.className = 'recent-chips-label';
        label.textContent = '最近项目';
        recentDirsBox.append(label);

        for (const dir of recent) {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'recent-chip';
            chip.textContent = pathBasename(dir);
            chip.title = dir;
            chip.setAttribute('aria-pressed', String(dir === current));
            chip.addEventListener('click', () => {
                projectDirInput.value = dir;
                writeStorage(STORAGE_DIR_KEY, dir);
                renderRecentDirs();
                setStatus('');
                void refreshPreview();
            });
            recentDirsBox.append(chip);
        }
    }

    function setStatus(message, state = '') {
        clearTimeout(statusTimer);
        statusEl.textContent = message;
        if (state) statusEl.dataset.state = state;
        else delete statusEl.dataset.state;
        if (message && state !== 'error') {
            statusTimer = setTimeout(() => {
                if (statusEl.textContent === message) {
                    statusEl.textContent = '';
                    delete statusEl.dataset.state;
                }
            }, 5000);
        }
    }

    function terminalDisplayName(id = selectedTerminal) {
        const found = terminals.find(item => item.id === id);
        if (found) return found.name === 'Terminal.app' ? 'Terminal' : found.name;
        if (!id) return '终端';
        return id === 'terminal' ? 'Terminal' : id;
    }

    function updatePrimaryButtonLabel() {
        const term = terminalDisplayName();
        const tool = toolLabel();
        const text = launching ? '正在启动 ' + tool + '…' : '在 ' + term + ' 中启动 ' + tool;
        launchBtn.replaceChildren(document.createTextNode(text));
        window.modelcatVisuals?.setIcon?.(launchBtn, 'play');
    }

    function updateActionButtons() {
        const hasDir = Boolean(projectDirInput.value.trim());
        launchBtn.disabled = !api || !hasDir || !lastValidPlan || launching;
        copyBtn.disabled = !api || !hasDir || !lastValidPlan || copying;
        updatePrimaryButtonLabel();
    }

    function renderTerminalPills() {
        terminalPills.replaceChildren();
        const sorted = [...terminals].sort((a, b) => Number(Boolean(b.available)) - Number(Boolean(a.available)));
        const items = sorted.length
            ? sorted
            : [{ id: 'terminal', name: 'Terminal.app', available: true }];

        const selectedItem = items.find(item => item.id === selectedTerminal);
        if (!selectedItem || !selectedItem.available) {
            const firstAvail = items.find(item => item.available);
            selectedTerminal = firstAvail ? firstAvail.id : items[0].id;
        }

        for (const item of items) {
            const pill = document.createElement('button');
            pill.type = 'button';
            pill.className = 'terminal-pill';
            pill.dataset.terminalId = item.id;
            pill.dataset.available = String(Boolean(item.available));
            pill.disabled = !item.available;
            pill.setAttribute('aria-pressed', String(item.available && item.id === selectedTerminal));
            pill.title = item.available
                ? (item.path ? item.name + ' · ' + item.path : item.name + '（已安装）')
                : item.name + '（未检测到安装）';

            const dot = document.createElement('span');
            dot.className = 'term-dot';
            dot.setAttribute('aria-hidden', 'true');
            const label = document.createElement('span');
            label.textContent = item.name === 'Terminal.app' ? 'Terminal' : item.name;
            pill.append(dot, label);

            if (item.available) {
                pill.addEventListener('click', () => {
                    void selectTerminal(item.id);
                });
            }
            terminalPills.append(pill);
        }
        updatePrimaryButtonLabel();
    }

    async function selectTerminal(id) {
        const entry = terminals.find(item => item.id === id);
        if (!id || id === selectedTerminal || (entry && !entry.available)) return;
        selectedTerminal = id;
        renderTerminalPills();
        if (api) {
            try {
                await api('/api/launcher/terminals/preferred', { terminal: id });
                setStatus('默认终端已设为 ' + terminalDisplayName(id), 'ok');
            } catch (error) {
                setStatus('保存终端偏好失败：' + error.message, 'error');
            }
        }
        if (projectDirInput.value.trim()) schedulePreview(60);
    }

    async function loadTerminals(force = false) {
        if (!api || loadingTerminals) return;
        if (terminalsLoaded && !force) return;
        loadingTerminals = true;
        refreshTerminalsBtn.disabled = true;
        try {
            const data = await api('/api/launcher/terminals');
            terminals = Array.isArray(data?.terminals) ? data.terminals : [];
            const preferredEntry = terminals.find(item => item.id === data?.preferred && item.available);
            const currentEntry = terminals.find(item => item.id === selectedTerminal && item.available);
            if (preferredEntry) {
                selectedTerminal = preferredEntry.id;
            } else if (!currentEntry) {
                const firstInstalled = terminals.find(item => item.available);
                selectedTerminal = firstInstalled ? firstInstalled.id : (terminals[0]?.id || 'terminal');
            }
            renderTerminalPills();
            terminalsLoaded = true;
            if (force) setStatus('已刷新本机终端列表', 'ok');
        } catch (error) {
            if (!terminalsLoaded) {
                terminals = [{ id: 'terminal', name: 'Terminal.app', available: true }];
                selectedTerminal = 'terminal';
                renderTerminalPills();
            }
            if (force) setStatus('检测终端失败：' + error.message, 'error');
        } finally {
            loadingTerminals = false;
            refreshTerminalsBtn.disabled = false;
        }
    }

    function buildPayload() {
        return {
            project_dir: projectDirInput.value.trim(),
            model: modelSelect.value || null,
            terminal: selectedTerminal || null,
            extra_args: [],
        };
    }

    function schedulePreview(delay = 200) {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => { void refreshPreview(); }, delay);
    }

    async function refreshPreview() {
        clearTimeout(previewTimer);
        previewController?.abort();
        previewController = null;

        const dir = projectDirInput.value.trim();
        if (!dir) {
            lastValidPlan = false;
            previewCode.textContent = '输入有效项目目录后自动生成托管启动命令…';
            previewHint.textContent = '零配置入侵 · 自动注入会话级端点与密钥';
            delete previewHint.dataset.state;
            updateActionButtons();
            return;
        }
        if (!api) return;

        const controller = new AbortController();
        previewController = controller;
        previewHint.textContent = '正在生成 ' + toolLabel() + ' 托管命令…';
        delete previewHint.dataset.state;
        try {
            const plan = await api(endpointBase() + '/preview', buildPayload(), controller.signal);
            if (previewController !== controller) return;
            lastValidPlan = true;
            previewCode.textContent = plan.display_command || '';
            previewHint.textContent = '零配置入侵 · 自动注入会话级端点（' + (plan.base_url || location.origin) + '）与密钥（••••）';
            previewHint.dataset.state = 'ok';
            rememberRecentDir(dir);
        } catch (error) {
            if (controller.signal.aborted || previewController !== controller) return;
            lastValidPlan = false;
            const hint = error.status === 404
                ? '当前节点尚未启用 ' + toolLabel() + ' 启动接口，请升级/重启节点后重试'
                : '请确认项目目录存在于本机且为有效文件夹路径';
            previewCode.textContent = '无法生成启动命令：' + error.message;
            previewHint.textContent = hint;
            previewHint.dataset.state = 'error';
        } finally {
            if (previewController === controller) {
                previewController = null;
                updateActionButtons();
            }
        }
    }

    function buildModelGroups(snapshot, tool) {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const predicate = tool === 'codex' ? isCodexConn : isAgyConn;
        const matching = connections.filter(conn => conn.enabled !== false && predicate(conn));

        const pooledCounts = new Map();
        const pinnedItems = [];

        for (const conn of matching) {
            for (const model of conn.models || []) {
                const rawName = String(model.name || '').replace(/^models\//, '').trim();
                if (!rawName) continue;
                pooledCounts.set(rawName, (pooledCounts.get(rawName) || 0) + 1);
                pinnedItems.push({
                    value: model.id,
                    label: rawName + ' · ' + conn.label + '（固定单号）',
                });
            }
        }

        const pooledItems = [...pooledCounts.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([name, count]) => ({
                value: name,
                label: count > 1 ? name + '（多号池 · ' + count + ' 个账号）' : name,
            }));

        return {
            hasAccount: matching.length > 0,
            pooledItems,
            pinnedItems,
        };
    }

    function syncModelsForTool(force = false) {
        const { hasAccount, pooledItems, pinnedItems } = buildModelGroups(latestSnapshot, activeTool);
        const nextSignature = JSON.stringify([activeTool, hasAccount, pooledItems, pinnedItems]);
        if (!force && nextSignature === modelSignature) return;
        modelSignature = nextSignature;

        const storageKey = STORAGE_MODEL_PREFIX + activeTool;
        const previous = force ? '' : modelSelect.value;
        const saved = readStorage(storageKey);
        const allValues = new Set(['']);

        const fragment = document.createDocumentFragment();
        fragment.append(new Option('自动（使用 ' + toolLabel() + ' 默认模型）', ''));

        if (pooledItems.length) {
            const group = document.createElement('optgroup');
            group.label = '多号池路由（推荐 · 429 自动切换）';
            for (const item of pooledItems) {
                allValues.add(item.value);
                group.append(new Option(item.label, item.value));
            }
            fragment.append(group);
        }

        if (pinnedItems.length) {
            const group = document.createElement('optgroup');
            group.label = '固定账号调试（Pinned）';
            for (const item of pinnedItems) {
                allValues.add(item.value);
                group.append(new Option(item.label, item.value));
            }
            fragment.append(group);
        }

        modelSelect.replaceChildren(fragment);

        if (previous && allValues.has(previous)) {
            modelSelect.value = previous;
        } else if (saved && allValues.has(saved)) {
            modelSelect.value = saved;
        } else if (pooledItems.length) {
            modelSelect.value = pooledItems[0].value;
        } else {
            modelSelect.value = '';
        }

        const showEmpty = Boolean(latestSnapshot) && !hasAccount;
        emptyCta.hidden = !showEmpty;
        if (showEmpty) {
            emptyText.textContent = '尚未配置 ' + toolLabel() + ' 账号，添加后可自动池化路由';
            emptyBtn.textContent = '去添加 ' + toolLabel() + ' 账号 →';
        }
        modelHint.textContent = pooledItems.some(i => i.label.includes('多号池'))
            ? '多号池自动故障切换'
            : hasAccount ? '单号托管路由' : '未配置账号';

        if (projectDirInput.value.trim()) {
            schedulePreview(60);
        }
    }

    function summarizePool(connections, predicate) {
        const list = connections.filter(predicate);
        let healthy = 0;
        let cooling = 0;
        let authFailed = 0;
        let disabled = 0;
        let strictLocked = 0;
        const modelSet = new Set();

        for (const conn of list) {
            const st = conn.enabled === false ? 'disabled' : (conn.pool_health?.status || 'healthy');
            if (st === 'healthy') healthy += 1;
            else if (st === 'cooldown') cooling += 1;
            else if (st === 'auth_failed') authFailed += 1;
            else if (st === 'disabled') disabled += 1;
            if (
                conn.enabled !== false &&
                (conn.network_policy?.mode === 'dedicated_proxy' || conn.network_policy?.mode === 'cat_relay') &&
                conn.network_policy?.strict_egress_lock !== false
            ) {
                strictLocked += 1;
            }
            if (conn.enabled !== false) {
                for (const m of conn.models || []) {
                    const name = String(m.name || '').replace(/^models\//, '').trim();
                    if (name) modelSet.add(name);
                }
            }
        }
        return {
            total: list.length,
            healthy,
            cooling,
            authFailed,
            disabled,
            issues: cooling + authFailed,
            models: modelSet.size,
            strictLocked,
        };
    }

    function renderPoolSummary(snapshot) {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const agy = summarizePool(connections, isAgyConn);
        const codex = summarizePool(connections, isCodexConn);

        const applyCard = (prefix, stats, toolName) => {
            const healthyEl = byId('summary-' + prefix + '-healthy');
            const coolingEl = byId('summary-' + prefix + '-cooling');
            const modelsEl = byId('summary-' + prefix + '-models');
            const badgeEl = byId('summary-' + prefix + '-badge');
            const noteEl = byId('summary-' + prefix + '-note');
            const btnEl = byId('summary-' + prefix + '-manage');

            healthyEl.textContent = stats.healthy + ' / ' + stats.total;
            healthyEl.dataset.tone = stats.healthy > 0 ? 'ok' : '';
            coolingEl.textContent = String(stats.issues);
            coolingEl.dataset.tone = stats.issues > 0 ? 'warn' : '';
            modelsEl.textContent = String(stats.models);

            if (stats.total === 0) {
                badgeEl.textContent = '未配置';
                badgeEl.dataset.state = 'idle';
                noteEl.textContent = '点击右侧添加第一个 ' + toolName + ' 账号';
                btnEl.textContent = '+ 添加 ' + toolName + ' 账号';
            } else if (stats.healthy === 0 && stats.issues === 0 && stats.disabled > 0) {
                badgeEl.textContent = '已停用';
                badgeEl.dataset.state = 'idle';
                noteEl.textContent = '所有 ' + toolName + ' 账号已停用，前往模型配置重新启用';
                btnEl.textContent = '管理 / 启用 →';
            } else if (stats.authFailed > 0 && stats.healthy === 0 && stats.cooling === 0) {
                badgeEl.textContent = '需重新授权';
                badgeEl.dataset.state = 'offline';
                noteEl.textContent = '账号授权已失效，前往模型配置重新授权后即可恢复';
                btnEl.textContent = '管理 / 授权 →';
            } else if (stats.issues > 0 && stats.healthy === 0) {
                badgeEl.textContent = stats.authFailed > 0 ? '冷却 / 需授权' : '全部冷却中';
                badgeEl.dataset.state = 'pending';
                noteEl.textContent = '可在账号池点击「测试」查看冷却剩余时间或重新授权';
                btnEl.textContent = '管理 / 测试 →';
            } else if (stats.issues > 0) {
                badgeEl.textContent = stats.healthy + ' 健康 · ' + stats.issues + (stats.authFailed > 0 ? ' 异常' : ' 冷却');
                badgeEl.dataset.state = 'pending';
                noteEl.textContent = '已自动绕过异常账号，剩余健康账号正常提供服务';
                btnEl.textContent = '管理 / 测试 →';
            } else {
                badgeEl.textContent = stats.healthy + ' 健康';
                badgeEl.dataset.state = 'online';
                noteEl.textContent = stats.strictLocked > 0
                    ? stats.strictLocked + ' 个账号已启用严格出口代理锁'
                    : (stats.healthy > 1 ? '多号池就绪，可直接一键启动' : '账号就绪，可直接一键启动');
                btnEl.textContent = '管理 / 测试 →';
            }
        };

        applyCard('agy', agy, 'AGY');
        applyCard('codex', codex, 'Codex');
    }

    function sync(snapshot) {
        latestSnapshot = snapshot;
        renderPoolSummary(snapshot);
        syncModelsForTool(false);
    }

    function setActiveTool(tool) {
        const next = tool === 'codex' ? 'codex' : 'agy';
        if (next === activeTool) return;
        activeTool = next;
        writeStorage(STORAGE_TOOL_KEY, activeTool);
        for (const btn of toolSwitcher.querySelectorAll('button[data-tool]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
        }
        syncModelsForTool(true);
        updatePrimaryButtonLabel();
        if (projectDirInput.value.trim()) {
            void refreshPreview();
        }
    }

    async function copyShellCommand() {
        if (!api || copying) return;
        const dir = projectDirInput.value.trim();
        if (!dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        copying = true;
        updateActionButtons();
        const payload = buildPayload();
        try {
            let copied = false;
            if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
                try {
                    const blobPromise = api(endpointBase() + '/preview', payload).then(plan => {
                        if (!plan?.shell_command) throw new Error('未能生成托管命令');
                        return new Blob([plan.shell_command], { type: 'text/plain' });
                    });
                    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
                    copied = true;
                } catch {
                    // Fallback below
                }
            }
            if (!copied) {
                const plan = await api(endpointBase() + '/preview', payload);
                if (!plan?.shell_command) throw new Error('未能生成托管命令');
                await navigator.clipboard.writeText(plan.shell_command);
            }
            rememberRecentDir(dir);
            const msg = '已复制，可直接粘贴到终端回车';
            setStatus(msg, 'ok');
            clearTimeout(copyTimer);
            copyBtn.dataset.copied = 'true';
            copyBtn.replaceChildren(document.createTextNode(msg));
            window.modelcatVisuals?.setIcon?.(copyBtn, 'check');
            copyTimer = setTimeout(() => {
                delete copyBtn.dataset.copied;
                copyBtn.replaceChildren(document.createTextNode('复制托管命令'));
                window.modelcatVisuals?.setIcon?.(copyBtn, 'copy');
            }, 2200);
        } catch (error) {
            const msg = '复制失败：' + error.message;
            setStatus(msg, 'error');
            notify(msg);
        } finally {
            copying = false;
            updateActionButtons();
        }
    }

    async function launchTerminal() {
        if (!api || launching) return;
        const dir = projectDirInput.value.trim();
        if (!dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        launching = true;
        updateActionButtons();
        setStatus('正在拉起 ' + terminalDisplayName() + ' 并启动 ' + toolLabel() + '…');
        try {
            const result = await api(endpointBase() + '/launch', buildPayload());
            rememberRecentDir(dir);
            const termName = terminalDisplayName(result?.terminal || selectedTerminal);
            const msg = '已在 ' + termName + ' 中启动 ' + toolLabel();
            setStatus(msg, 'ok');
            notify(msg);
        } catch (error) {
            const msg = '启动失败：' + error.message;
            setStatus(msg, 'error');
            notify(msg);
        } finally {
            launching = false;
            updateActionButtons();
        }
    }

    // Event bindings
    for (const btn of toolSwitcher.querySelectorAll('button[data-tool]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
        btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
    }

    emptyBtn.addEventListener('click', () => {
        callbacks.openPool?.(activeTool, activeTool);
    });

    byId('summary-agy-manage')?.addEventListener('click', () => {
        const hasAgy = (latestSnapshot?.connections || []).some(isAgyConn);
        callbacks.openPool?.('agy', hasAgy ? null : 'agy');
    });

    byId('summary-codex-manage')?.addEventListener('click', () => {
        const hasCodex = (latestSnapshot?.connections || []).some(isCodexConn);
        callbacks.openPool?.('codex', hasCodex ? null : 'codex');
    });

    chooseDirBtn.addEventListener('click', async () => {
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            setStatus('仅 ModelCat 桌面应用支持原生目录选择，请直接输入本机绝对路径', 'error');
            projectDirInput.focus();
            return;
        }
        chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(projectDirInput.value.trim() || null);
            if (selected) {
                projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
                rememberRecentDir(selected);
                setStatus('');
                await refreshPreview();
            }
        } catch (error) {
            setStatus(error?.message || String(error), 'error');
        } finally {
            chooseDirBtn.disabled = false;
        }
    });

    projectDirInput.addEventListener('input', () => {
        writeStorage(STORAGE_DIR_KEY, projectDirInput.value.trim());
        renderRecentDirs();
        schedulePreview(240);
    });

    projectDirInput.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            void refreshPreview();
        }
    });

    modelSelect.addEventListener('change', () => {
        writeStorage(STORAGE_MODEL_PREFIX + activeTool, modelSelect.value);
        if (projectDirInput.value.trim()) void refreshPreview();
    });

    refreshTerminalsBtn.addEventListener('click', () => void loadTerminals(true));
    launchBtn.addEventListener('click', () => void launchTerminal());
    copyBtn.addEventListener('click', () => void copyShellCommand());

    const canPickDir = Boolean(window.modelcatNavigation?.canPickProjectDir?.());
    chooseDirBtn.hidden = !canPickDir;

    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) projectDirInput.value = savedDir;
    renderRecentDirs();
    renderTerminalPills();

    window.modelcatLauncher = {
        configure(call, toast, opts = {}) {
            api = call;
            if (typeof toast === 'function') notify = toast;
            callbacks = opts || {};
            updateActionButtons();
        },
        sync,
        onShow() {
            void loadTerminals(false);
            if (projectDirInput.value.trim()) {
                void refreshPreview();
            } else {
                updateActionButtons();
            }
        },
    };
})();
