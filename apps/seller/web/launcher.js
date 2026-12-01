(() => {
    const byId = id => document.getElementById(id);
    const section = byId('agy-launcher');
    if (!section) return;

    const projectDirInput = byId('launcher-project-dir');
    const chooseDirBtn = byId('launcher-choose-dir');
    const modelSelect = byId('launcher-model');
    const terminalSelect = byId('launcher-terminal');
    const refreshTerminalsBtn = byId('launcher-refresh-terminals');
    const previewCode = byId('launcher-preview-code');
    const previewHint = byId('launcher-preview-hint');
    const launchBtn = byId('launcher-launch-btn');
    const copyBtn = byId('launcher-copy-btn');
    const statusEl = byId('launcher-status');

    const STORAGE_DIR_KEY = 'modelcat.launcher.projectDir';
    const STORAGE_MODEL_KEY = 'modelcat.launcher.model';

    let api;
    let notify = () => {};
    let terminals = [];
    let terminalsLoaded = false;
    let loadingTerminals = false;
    let modelSignature = '';
    let previewTimer = 0;
    let previewController = null;
    let lastValidPlan = false;
    let launching = false;
    let copying = false;
    let statusTimer = 0;
    let copyIconTimer = 0;

    function readStorage(key) {
        try { return localStorage.getItem(key) || ''; } catch { return ''; }
    }

    function writeStorage(key, value) {
        try {
            if (value) localStorage.setItem(key, value);
            else localStorage.removeItem(key);
        } catch { /* Storage may be unavailable. */ }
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

    function updateActionButtons() {
        const hasDir = Boolean(projectDirInput.value.trim());
        launchBtn.disabled = !api || !hasDir || !lastValidPlan || launching;
        copyBtn.disabled = !api || !hasDir || !lastValidPlan || copying;
    }

    function terminalDisplayName(id) {
        const found = terminals.find(item => item.id === id);
        return found ? found.name : (id || '默认终端');
    }

    function renderTerminals(list, preferred) {
        terminals = Array.isArray(list) ? list : [];
        const previous = terminalSelect.value;
        terminalSelect.replaceChildren();
        if (!terminals.length) {
            terminalSelect.append(new Option('Terminal.app (默认)', 'terminal'));
            terminalSelect.value = 'terminal';
            return;
        }
        for (const item of terminals) {
            const label = item.available ? item.name + ' (已安装)' : item.name + ' (未检测到)';
            const option = new Option(label, item.id);
            if (!item.available) option.dataset.unavailable = 'true';
            terminalSelect.append(option);
        }
        if (preferred && terminals.some(item => item.id === preferred)) {
            terminalSelect.value = preferred;
        } else if (previous && terminals.some(item => item.id === previous)) {
            terminalSelect.value = previous;
        } else {
            const firstInstalled = terminals.find(item => item.available);
            terminalSelect.value = firstInstalled ? firstInstalled.id : terminals[0].id;
        }
    }

    async function loadTerminals(force = false) {
        if (!api || loadingTerminals) return;
        if (terminalsLoaded && !force) return;
        loadingTerminals = true;
        refreshTerminalsBtn.disabled = true;
        try {
            const data = await api('/api/launcher/terminals');
            renderTerminals(data.terminals, data.preferred);
            terminalsLoaded = true;
            if (force) setStatus('已刷新本机终端列表', 'ok');
        } catch (error) {
            if (!terminalsLoaded) {
                terminalSelect.replaceChildren(new Option('检测失败（将使用默认终端）', ''));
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
            terminal: terminalSelect.value || null,
            extra_args: [],
        };
    }

    function schedulePreview(delay = 220) {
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
            previewCode.textContent = '输入有效项目目录后自动生成托管启动命令预览…';
            previewHint.textContent = 'API Key 已脱敏显示，复制或启动时自动注入真实密钥';
            delete previewHint.dataset.state;
            updateActionButtons();
            return;
        }
        if (!api) return;

        const controller = new AbortController();
        previewController = controller;
        previewHint.textContent = '正在生成托管启动命令预览…';
        delete previewHint.dataset.state;
        try {
            const plan = await api('/api/launcher/agy/preview', buildPayload(), controller.signal);
            if (previewController !== controller) return;
            lastValidPlan = true;
            previewCode.textContent = plan.display_command || '';
            previewHint.textContent = 'API Key 已脱敏（••••）· 代理端点 ' + (plan.base_url || location.origin) + ' · 不修改全局 settings.json';
            previewHint.dataset.state = 'ok';
        } catch (error) {
            if (controller.signal.aborted || previewController !== controller) return;
            lastValidPlan = false;
            previewCode.textContent = '无法生成启动命令：' + error.message;
            previewHint.textContent = '请确认项目目录存在于本机且为有效文件夹路径';
            previewHint.dataset.state = 'error';
        } finally {
            if (previewController === controller) {
                previewController = null;
                updateActionButtons();
            }
        }
    }

    function buildModelGroups(snapshot) {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const localAliases = snapshot?.local_aliases || {};
        const localModels = Array.isArray(snapshot?.local_models) ? snapshot.local_models : [];

        const isGeminiFamily = conn => conn.protocol === 'antigravity' || conn.protocol === 'gemini_api_key';
        const pooledCounts = new Map();
        const pinnedGemini = [];

        for (const conn of connections) {
            if (conn.enabled === false || !isGeminiFamily(conn)) continue;
            for (const model of conn.models || []) {
                const rawName = String(model.name || '').replace(/^models\//, '').trim();
                if (!rawName) continue;
                pooledCounts.set(rawName, (pooledCounts.get(rawName) || 0) + 1);
                pinnedGemini.push({
                    value: model.id,
                    label: rawName + ' · ' + conn.label + '（固定连接）',
                });
            }
        }

        for (const [alias, target] of Object.entries(localAliases)) {
            if (typeof target === 'string' && target.startsWith('pool/') && !pooledCounts.has(alias)) {
                pooledCounts.set(alias, 2);
            }
        }

        const pooledItems = [...pooledCounts.entries()]
            .sort((a, b) => a[0].localeCompare(b[0]))
            .map(([name, count]) => ({
                value: name,
                label: count > 1 ? name + '（多号池 · ' + count + ' 个连接）' : name + '（池化路由）',
            }));

        const fallbackItems = [];
        if (!pooledItems.length && !pinnedGemini.length) {
            const choice = window.modelcatConnections?.choice;
            for (const id of localModels) {
                const info = choice?.(id);
                fallbackItems.push({
                    value: id,
                    label: info?.label || id,
                });
            }
        }

        return { pooledItems, pinnedGemini, fallbackItems };
    }

    function sync(snapshot) {
        const { pooledItems, pinnedGemini, fallbackItems } = buildModelGroups(snapshot);
        const nextSignature = JSON.stringify([pooledItems, pinnedGemini, fallbackItems]);
        if (nextSignature === modelSignature) return;
        modelSignature = nextSignature;

        const previous = modelSelect.value;
        const saved = readStorage(STORAGE_MODEL_KEY);
        const allValues = new Set(['']);

        const fragment = document.createDocumentFragment();
        fragment.append(new Option('自动（使用 AGY 默认模型）', ''));

        if (pooledItems.length) {
            const group = document.createElement('optgroup');
            group.label = '多号池模型（推荐 · 自动故障切换）';
            for (const item of pooledItems) {
                allValues.add(item.value);
                group.append(new Option(item.label, item.value));
            }
            fragment.append(group);
        }

        if (pinnedGemini.length) {
            const group = document.createElement('optgroup');
            group.label = '固定连接模型（Pinned 单号调试）';
            for (const item of pinnedGemini) {
                allValues.add(item.value);
                group.append(new Option(item.label, item.value));
            }
            fragment.append(group);
        }

        if (fallbackItems.length) {
            const group = document.createElement('optgroup');
            group.label = '其他已配置模型';
            for (const item of fallbackItems) {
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

        if (projectDirInput.value.trim()) {
            schedulePreview(80);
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
                    const blobPromise = api('/api/launcher/agy/preview', payload).then(plan => {
                        if (!plan?.shell_command) throw new Error('未能生成托管命令');
                        return new Blob([plan.shell_command], { type: 'text/plain' });
                    });
                    await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blobPromise })]);
                    copied = true;
                } catch {
                    // Fallback to direct writeText below.
                }
            }
            if (!copied) {
                const plan = await api('/api/launcher/agy/preview', payload);
                if (!plan?.shell_command) throw new Error('未能生成托管命令');
                await navigator.clipboard.writeText(plan.shell_command);
            }
            const msg = '已复制（可直接粘贴到 cmux 分屏回车）';
            setStatus(msg, 'ok');
            notify(msg);
            if (window.modelcatVisuals?.setIcon) {
                clearTimeout(copyIconTimer);
                window.modelcatVisuals.setIcon(copyBtn, 'check');
                copyIconTimer = setTimeout(() => {
                    window.modelcatVisuals.setIcon(copyBtn, 'copy');
                }, 1800);
            }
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
        setStatus('正在拉起终端并启动 AGY…');
        try {
            const result = await api('/api/launcher/agy/launch', buildPayload());
            const termName = terminalDisplayName(result?.terminal || terminalSelect.value);
            const msg = '已在 ' + termName + ' 中启动 AGY';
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

    chooseDirBtn.addEventListener('click', async () => {
        const nav = window.modelcatNavigation;
        if (typeof nav?.chooseProjectDir !== 'function' || !nav?.canPickProjectDir?.()) {
            setStatus('仅 ModelCat 桌面应用支持原生目录选择，请直接粘贴本机项目绝对路径', 'error');
            projectDirInput.focus();
            return;
        }
        chooseDirBtn.disabled = true;
        try {
            const selected = await nav.chooseProjectDir(projectDirInput.value.trim() || null);
            if (selected) {
                projectDirInput.value = selected;
                writeStorage(STORAGE_DIR_KEY, selected);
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
        schedulePreview(240);
    });

    projectDirInput.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            void refreshPreview();
        }
    });

    modelSelect.addEventListener('change', () => {
        writeStorage(STORAGE_MODEL_KEY, modelSelect.value);
        if (projectDirInput.value.trim()) void refreshPreview();
    });

    terminalSelect.addEventListener('change', async () => {
        const selected = terminalSelect.value;
        if (api && selected) {
            try {
                await api('/api/launcher/terminals/preferred', { terminal: selected });
                setStatus('已保存顺手终端：' + terminalDisplayName(selected), 'ok');
            } catch (error) {
                setStatus('保存顺手终端失败：' + error.message, 'error');
            }
        }
        if (projectDirInput.value.trim()) schedulePreview(80);
    });

    refreshTerminalsBtn.addEventListener('click', () => {
        void loadTerminals(true);
    });

    launchBtn.addEventListener('click', () => {
        void launchTerminal();
    });

    copyBtn.addEventListener('click', () => {
        void copyShellCommand();
    });

    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) {
        projectDirInput.value = savedDir;
    }

    window.modelcatLauncher = {
        configure(call, toast) {
            api = call;
            if (typeof toast === 'function') notify = toast;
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
