(() => {
    const byId = id => document.getElementById(id);
    const add = byId('connection-add');
    const wizard = byId('connection-wizard');
    const wizardTitle = byId('connection-wizard-title');
    const types = byId('connection-types');
    const form = byId('connection-form');
    const list = byId('connection-list');
    const sources = document.querySelector('.connection-sources');
    const trial = byId('inference-form');
    const feedback = byId('connection-feedback');
    const formError = byId('connection-error');
    const modelSelect = byId('local-model');
    const send = byId('inference-submit');
    const workbench = trial.closest('.trial-workbench');
    const promptField = trial.elements.prompt;
    const editor = byId('prompt-editor');
    const exchange = trial.parentElement;
    for (const mascot of workbench.querySelectorAll('[data-trial-cat]')) {
        mascot.append(byId('trial-cat-art').content.cloneNode(true));
    }
    const reader = workbench.querySelector('.trial-reader');
    let followReply = true;
    let draggingReader = false;
    let lastReaderTop = 0;
    function followLatestReply() {
        if (!followReply || !reader.clientHeight) return;
        reader.scrollTop = reader.scrollHeight;
        lastReaderTop = reader.scrollTop;
    }
    function bottomGap() {
        return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
    }
    reader.addEventListener('wheel', event => {
        if (event.ctrlKey) return;
        if (event.deltaY < 0 && reader.scrollTop > 0) followReply = false;
        if (event.deltaMode === 0 && event.deltaY > 0 && event.deltaY >= bottomGap()) followReply = true;
    }, {passive: true});
    reader.addEventListener('keydown', event => {
        if (event.defaultPrevented) return;
        if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey)) {
            if (reader.scrollTop > 0) followReply = false;
        }
        if (event.key === 'End') followReply = true;
    });
    reader.addEventListener('pointerdown', () => {
        draggingReader = true;
        lastReaderTop = reader.scrollTop;
    });
    window.addEventListener('pointerup', () => { draggingReader = false; });
    reader.addEventListener('pointercancel', () => { draggingReader = false; });
    reader.addEventListener('touchmove', () => { followReply = false; }, {passive: true});
    reader.addEventListener('scroll', () => {
        const top = reader.scrollTop;
        if (draggingReader && top < lastReaderTop) followReply = false;
        if (top > lastReaderTop && bottomGap() <= 4) followReply = true;
        lastReaderTop = top;
    }, {passive: true});
    let followFrame = 0;
    function scheduleFollow() {
        if (!followReply || followFrame) return;
        followFrame = requestAnimationFrame(() => {
            followFrame = 0;
            followLatestReply();
        });
    }
    const replyLayout = new ResizeObserver(() => {
        if (workbench.dataset.phase !== 'idle') scheduleFollow();
    });
    for (const element of [reader, ...reader.children]) replyLayout.observe(element);
    const metrics = byId('trial-metrics');
    const statusBar = workbench.querySelector('.trial-status');
    const route = workbench.querySelector('.trial-route');
    new IntersectionObserver(([entry]) => {
        const pinned = entry.rootBounds && entry.boundingClientRect.bottom <= entry.rootBounds.top;
        statusBar.toggleAttribute('data-pinned', Boolean(pinned));
    }, {root: reader, threshold: [0, 0.01]}).observe(route);
    const detailsToggle = byId('trial-details-toggle');
    const currentFacts = byId('trial-current-facts');
    const detailsPopover = byId('trial-details-popover');
    function positionDetails() {
        if (!detailsPopover.matches(':popover-open')) return;
        const button = detailsToggle.getBoundingClientRect();
        const gap = 6;
        const below = window.innerHeight - button.bottom - gap * 2;
        const above = button.top - gap * 2;
        const openAbove = below < detailsPopover.scrollHeight + 2 && above > below;
        detailsPopover.style.maxHeight = Math.max(0, openAbove ? above : below) + 'px';
        const top = openAbove ? button.top - gap - detailsPopover.offsetHeight : button.bottom + gap;
        detailsPopover.style.top = top + 'px';
        detailsPopover.style.left = Math.max(gap, button.right - detailsPopover.offsetWidth) + 'px';
    }
    detailsPopover.addEventListener('toggle', positionDetails);
    reader.addEventListener('scroll', positionDetails, {passive: true});
    window.addEventListener('resize', positionDetails);
    new ResizeObserver(positionDetails).observe(currentFacts);
    function resetTrialDetails() {
        detailsPopover.hidePopover();
        byId('trial-current-details').hidden = true;
    }
    function moveComposer(parent) {
        const {selectionStart, selectionEnd, selectionDirection} = promptField;
        parent.append(trial);
        promptField.focus({preventScroll: true});
        promptField.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    }
    byId('prompt-expand').onclick = () => {
        editor.showModal();
        moveComposer(editor);
    };
    function collapseComposer() {
        if (!editor.open) return;
        editor.close();
        moveComposer(exchange);
    }
    byId('prompt-collapse').onclick = collapseComposer;
    editor.oncancel = event => { event.preventDefault(); collapseComposer(); };
    promptField.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey ||
            event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!event.repeat && !send.disabled) trial.requestSubmit(send);
    });

    let connections = [];
    let source = 'all';
    let editing = '';
    let latest = [];
    let active = [];
    let api;
    let refresh;
    let signature = '';
    let wizardTrigger;
    const drafts = new Map();
    let activeKind;
    let testing = false;
    let trialTrace = '';
    let trialRequestId = '';
    let trialModel = '';
    const trialDrawer = byId('model-trial-drawer');
    let trialTrigger;
    let debugTarget;
    const checking = new Set();
    const testingConnections = new Set();
    const testResults = new Map();

    const isAntigravity = connection => connection?.protocol === 'antigravity';
    const isGeminiKey = connection => connection?.protocol === 'gemini_api_key';
    const isCodexOauth = connection => Boolean(connection?.oauth && connection?.protocol !== 'antigravity');

    function normalizeProxyUrl(raw) {
        const trimmed = String(raw || '').trim();
        if (trimmed.startsWith('socks5://')) return 'socks5h://' + trimmed.slice('socks5://'.length);
        return trimmed;
    }

    function formatHost(base) {
        if (!base) return '';
        try { return new URL(base).host; } catch { return base; }
    }

    function duration(ms) {
        return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' 秒';
    }

    function formatTimestamp(unixSecs) {
        if (!Number.isFinite(unixSecs) || unixSecs <= 0) return '—';
        return new Date(unixSecs * 1000).toLocaleString('zh-CN');
    }

    function noteCheck(connection, ok, started) {
        localStorage.setItem('check.' + connection.id, JSON.stringify({
            base: connection.base, ok, ms: performance.now() - started, at: Date.now()
        }));
    }

    function readCheck(connection) {
        try {
            const result = JSON.parse(localStorage.getItem('check.' + connection.id));
            return result?.base === connection.base ? result : null;
        } catch { return null; }
    }

    function protocolInfo(connection) {
        if (isAntigravity(connection)) return {badge: 'Antigravity', tone: 'antigravity', icon: 'shield'};
        if (isGeminiKey(connection)) return {badge: 'Gemini', tone: 'gemini', icon: 'key'};
        if (isCodexOauth(connection)) return {badge: 'ChatGPT OAuth', tone: 'oauth', icon: 'account'};
        if (connection.protocol === 'ollama') return {badge: 'Ollama', tone: 'local', icon: 'chip'};
        if (connection.protocol === 'messages') return {badge: 'Anthropic', tone: 'cloud', icon: 'cloud'};
        if (connection.protocol === 'responses') return {badge: 'OpenAI Responses', tone: 'cloud', icon: 'cloud'};
        return {badge: 'OpenAI', tone: 'cloud', icon: 'cloud'};
    }

    function proxySummary(policy) {
        if (!policy || policy.mode === 'inherit_workspace') return '代理: 跟随工作区';
        if (policy.mode === 'direct') return '代理: 直连';
        if (policy.mode === 'dedicated_proxy') {
            const addr = policy.proxy_url || '未配置';
            return '独立代理: ' + addr + (policy.strict_egress_lock !== false ? ' · 严格锁' : '');
        }
        return '代理: 跟随工作区';
    }

    function poolHealthInfo(connection) {
        const ph = connection.pool_health;
        if (connection.enabled === false || ph?.status === 'disabled') {
            return {label: '已停用', state: 'disabled', cooldownUntil: null};
        }
        if (ph?.status === 'auth_failed' || ph?.auth_failed) {
            return {label: '需重新授权', state: 'failed', cooldownUntil: null};
        }
        if (ph?.status === 'cooldown' || (ph?.cooldown_until && ph.cooldown_until > Math.floor(Date.now() / 1000))) {
            const nowSec = Math.floor(Date.now() / 1000);
            const until = ph.cooldown_until || (nowSec + Math.max(1, ph.retry_after_secs || 1));
            const rem = Math.max(1, until - nowSec);
            return {label: '冷却中 (剩余 ' + rem + 's)', state: 'pending', cooldownUntil: until};
        }
        return {label: '健康', state: 'ok', cooldownUntil: null};
    }

    function testStatusMeta(status, ok) {
        const map = {
            healthy: {label: '健康', state: 'ok'},
            proxy_misconfigured: {label: '代理配置无效', state: 'failed'},
            proxy_unreachable: {label: '代理不可达', state: 'failed'},
            auth_expired: {label: '需重新授权', state: 'failed'},
            rate_limited: {label: '上游限流 (429)', state: 'pending'},
            upstream_error: {label: '上游错误', state: 'failed'},
        };
        return map[status] || {label: ok ? '健康' : (status || '检测失败'), state: ok ? 'ok' : 'failed'};
    }

    setInterval(() => {
        const badges = list.querySelectorAll('[data-cooldown-until]');
        if (!badges.length) return;
        const nowSec = Math.floor(Date.now() / 1000);
        for (const badge of badges) {
            const until = Number(badge.dataset.cooldownUntil);
            if (!Number.isFinite(until)) continue;
            const rem = until - nowSec;
            if (rem > 0) {
                badge.textContent = '冷却中 (剩余 ' + rem + 's)';
            } else {
                badge.textContent = '健康';
                badge.dataset.state = 'ok';
                delete badge.dataset.cooldownUntil;
            }
        }
    }, 1000);

    function updateModelResults() {
        const byConnection = new Map();
        for (const record of latest) {
            if (!record.source_id || !record.status) continue;
            if (!byConnection.has(record.source_id)) byConnection.set(record.source_id, new Map());
            byConnection.get(record.source_id).set(record.model, record);
        }
        for (const cell of list.querySelectorAll('[data-model-result]')) {
            const record = byConnection.get(cell.closest('.connection-row').dataset.id)?.get(cell.dataset.modelResult);
            const phase = record?.status;
            const detail = phase === 'ok' ? '成功' : phase === 'cancelled' ? '已取消' : '失败';
            const value = phase ? '最近调用' + detail + (record.duration_ms == null ? '' : ' · ' + duration(record.duration_ms)) : '暂无调用记录';
            if (cell.textContent !== value) cell.textContent = value;
        }
    }

    const connectionTypes = [
        {
            id: 'antigravity',
            name: 'Antigravity (Google OAuth)',
            description: 'Google 订阅账号，支持独立代理出口锁与多号池',
            icon: 'shield',
            auth: 'antigravity',
            protocol: 'antigravity',
            source: 'cloud',
        },
        {
            id: 'gemini_api_key',
            name: 'Gemini API Key',
            description: '原生 Gemini /v1beta 协议，支持独立代理与故障切换',
            icon: 'key',
            auth: 'gemini_api_key',
            protocol: 'gemini_api_key',
            source: 'cloud',
        },
        {
            id: 'cloud',
            name: '云端 API / Codex OAuth',
            description: 'OpenAI、Anthropic、ChatGPT OAuth 或自建网关',
            icon: 'cloud',
            auth: 'key',
            protocol: 'chat_completions',
            source: 'cloud',
        },
        {
            id: 'ollama',
            name: '本地服务 (Ollama)',
            description: '连接运行中的 Ollama',
            icon: 'chip',
            auth: 'key',
            protocol: 'ollama',
            source: 'local',
        },
    ];

    function kindForConnection(connection) {
        if (isAntigravity(connection)) return connectionTypes[0];
        if (isGeminiKey(connection)) return connectionTypes[1];
        if (connection.protocol === 'ollama') return connectionTypes[3];
        return connectionTypes[2];
    }

    let feedbackTimer;
    function confirmChange(message) {
        clearTimeout(feedbackTimer);
        feedback.textContent = message;
        feedbackTimer = setTimeout(() => {
            if (feedback.textContent === message) feedback.textContent = '';
        }, 3500);
    }

    function node(tag, text) {
        return Object.assign(document.createElement(tag), {textContent: text});
    }

    function button(text, handler, icon) {
        const control = node('button', text);
        control.type = 'button';
        if (icon) window.modelcatVisuals.setIcon(control, icon);
        control.addEventListener('click', handler);
        return control;
    }

    async function run(control, output, work) {
        control.disabled = true;
        output.textContent = '';
        try {
            await work();
        } catch (error) {
            output.textContent = error.message;
        } finally {
            control.disabled = false;
        }
    }

    function showSource(next, focus = true) {
        const option = sources.querySelector('input[value="' + next + '"]');
        option.checked = true;
        if (source !== next) {
            source = next;
            renderConnections();
        }
        if (focus) option.focus();
    }
    sources.addEventListener('change', event => showSource(event.target.value, false));

    let openModelList = '';
    function setModelList(btn, open) {
        const panel = document.getElementById(btn.getAttribute('aria-controls'));
        const start = panel.getBoundingClientRect().height;
        for (const motion of panel.getAnimations()) motion.cancel();
        btn.setAttribute('aria-expanded', String(open));
        panel.inert = !open;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
            panel.hidden = !open;
            return;
        }
        panel.hidden = false;
        const height = panel.firstElementChild.getBoundingClientRect().height;
        const frames = [{height: start + 'px', easing: 'cubic-bezier(.24,.68,.32,1)'}];
        if (open) frames.push({height: (height + 3) + 'px', offset: .72, easing: 'ease-out'});
        frames.push({height: (open ? height : 0) + 'px'});
        const motion = panel.animate(frames, {duration: open ? 310 : 150, fill: 'both'});
        motion.onfinish = () => {
            if (btn.getAttribute('aria-expanded') === String(open)) panel.hidden = !open;
            motion.cancel();
        };
    }

    function renderDiagnosticsBox(connectionId) {
        if (testingConnections.has(connectionId)) {
            const box = document.createElement('div');
            box.className = 'connection-diagnostics';
            box.dataset.state = 'pending';
            box.append(node('p', '正在通过该账号出口策略执行定向测试…'));
            return box;
        }
        const entry = testResults.get(connectionId);
        if (!entry) return null;

        const box = document.createElement('div');
        box.className = 'connection-diagnostics';
        const head = document.createElement('div');
        head.className = 'diagnostics-head';

        if (entry.error) {
            box.dataset.state = 'failed';
            const badge = node('span', '测试请求失败');
            badge.className = 'diagnostics-badge';
            badge.dataset.state = 'failed';
            const closeBtn = button('收起', () => {
                testResults.delete(connectionId);
                renderConnections();
            });
            closeBtn.className = 'quiet-button diagnostics-close';
            head.append(badge, closeBtn);
            const errText = node('p', entry.error);
            errText.className = 'diagnostics-error';
            box.append(head, errText);
            return box;
        }

        const r = entry.result;
        const meta = testStatusMeta(r.status, r.ok);
        box.dataset.state = meta.state;

        const badge = node('span', (r.ok ? '测试通过 · ' : '测试异常 · ') + meta.label);
        badge.className = 'diagnostics-badge';
        badge.dataset.state = meta.state;

        const timeLabel = node('small', '检测于 ' + new Date(entry.at).toLocaleTimeString('zh-CN'));
        timeLabel.className = 'muted';

        const closeBtn = button('收起', () => {
            testResults.delete(connectionId);
            renderConnections();
        });
        closeBtn.className = 'quiet-button diagnostics-close';
        head.append(badge, timeLabel, closeBtn);

        const grid = document.createElement('dl');
        grid.className = 'diagnostics-grid';
        const items = [];
        const statusDetail = meta.label + (r.http_status != null ? ' (HTTP ' + r.http_status + ')' : '');
        items.push(['状态', statusDetail]);
        if (r.egress_ip) {
            items.push(['出口 IP', r.egress_ip + (r.proxy_latency_ms != null ? ' · ' + duration(r.proxy_latency_ms) : '')]);
        } else if (r.egress_proxy) {
            items.push(['出口代理', r.egress_proxy + (r.strict_egress_lock ? ' · 严格锁' : '')]);
        } else {
            items.push(['出口模式', r.egress_mode === 'direct' ? '直连' : '跟随工作区']);
        }
        if (r.ttft_ms != null || r.total_ms != null) {
            const ttftText = r.ttft_ms != null ? duration(r.ttft_ms) : '—';
            const totalText = r.total_ms != null ? '（总耗时 ' + duration(r.total_ms) + '）' : '';
            items.push(['首字延迟', ttftText + totalText]);
        }
        if (r.model_tested) items.push(['测试模型', r.model_tested]);
        if (r.project) items.push(['托管项目', r.project]);
        if (r.cooldown_until || r.retry_after_secs) {
            const untilStr = r.cooldown_until ? formatTimestamp(r.cooldown_until) : '';
            const remStr = r.retry_after_secs ? '剩余 ' + r.retry_after_secs + 's' : '';
            items.push(['冷却状态', [untilStr, remStr].filter(Boolean).join(' · ')]);
        }

        for (const [label, value] of items) {
            const cell = document.createElement('div');
            cell.append(node('dt', label), node('dd', value));
            grid.append(cell);
        }

        box.append(head, grid);
        if (r.error) {
            const errText = node('p', r.error);
            errText.className = 'diagnostics-error';
            box.append(errText);
        }
        return box;
    }

    async function runConnectionTest(connection, control) {
        if (testingConnections.has(connection.id)) return;
        testingConnections.add(connection.id);
        renderConnections();
        try {
            const result = await api('/api/connections/' + connection.id + '/test', {});
            testResults.set(connection.id, {result, at: Date.now()});
            if (result.ok) {
                confirmChange(connection.label + ' 测试通过' + (result.ttft_ms != null ? ' · TTFT ' + duration(result.ttft_ms) : ''));
            }
        } catch (error) {
            testResults.set(connection.id, {error: error.message, at: Date.now()});
        } finally {
            testingConnections.delete(connection.id);
            renderConnections();
            void refresh().catch(() => {});
            if (control?.isConnected) control.focus({preventScroll: true});
        }
    }

    function renderConnections() {
        const visible = source === 'all' ? connections : connections.filter(connection =>
            (connection.protocol === 'ollama' ? 'local' : 'cloud') === source
        );
        if (!visible.length) {
            const message = {
                all: '添加 Antigravity OAuth、Gemini API Key、云端 API 或本地服务，即可开始调用模型。',
                cloud: '暂无云端模型连接。',
                local: '暂无本地模型连接。'
            };
            const empty = node('p', message[source]);
            empty.className = 'connection-empty';
            list.replaceChildren(empty);
            return;
        }

        const rows = document.createDocumentFragment();
        for (const connection of visible) {
            const proto = protocolInfo(connection);
            const row = document.createElement('article');
            row.className = 'connection-row';
            row.dataset.id = connection.id;
            const header = document.createElement('div');
            header.className = 'connection-head';
            header.dataset.panelRow = '';
            const summary = node('button', '');
            summary.type = 'button';
            summary.className = 'connection-heading';
            const mark = node('span', '');
            mark.className = 'connection-mark';
            window.modelcatVisuals.setIcon(mark, proto.icon);
            const identity = node('span', '');
            identity.className = 'connection-identity';
            const caption = node('span', '');
            caption.className = 'connection-caption';

            const protoPill = node('span', proto.badge);
            protoPill.className = 'connection-pill';
            protoPill.dataset.tone = proto.tone;

            const ph = poolHealthInfo(connection);
            const health = node('small', checking.has(connection.id) ? '检测中…' : ph.label);
            health.className = 'connection-health';
            health.dataset.state = checking.has(connection.id) ? 'pending' : ph.state;
            if (ph.cooldownUntil && !checking.has(connection.id)) {
                health.dataset.cooldownUntil = String(ph.cooldownUntil);
                health.title = '冷却至 ' + formatTimestamp(ph.cooldownUntil);
            } else {
                const previous = readCheck(connection);
                if (previous) {
                    health.title = '上次检测：' + new Date(previous.at).toLocaleString() + ' · ' + duration(previous.ms);
                }
            }

            caption.append(node('strong', connection.label), protoPill, health);

            const metaParts = [];
            if (isAntigravity(connection)) {
                const email = connection.antigravity_meta?.email;
                const tier = connection.antigravity_meta?.tier || connection.plan;
                metaParts.push(email || 'Google OAuth');
                if (tier) metaParts.push(tier);
                if (connection.antigravity_meta?.project) {
                    metaParts.push('项目: ' + connection.antigravity_meta.project);
                }
            } else if (isCodexOauth(connection)) {
                metaParts.push(connection.plan ? 'ChatGPT · ' + connection.plan : 'ChatGPT OAuth');
            } else {
                const host = formatHost(connection.base);
                if (host) metaParts.push(host);
            }
            metaParts.push(connection.models.length + ' 个模型');
            if (connection.protocol !== 'ollama') {
                metaParts.push(proxySummary(connection.network_policy));
            }
            const metaLine = node('small', metaParts.join(' · '));
            metaLine.className = 'connection-meta';
            identity.append(caption, metaLine);
            summary.append(mark, identity);

            const content = document.createElement('div');
            content.className = 'connection-expanded';
            const panel = document.createElement('div');
            panel.className = 'connection-reveal';
            panel.id = 'connection-models-' + connection.id;
            panel.hidden = openModelList !== connection.id;
            summary.setAttribute('aria-controls', panel.id);
            summary.setAttribute('aria-expanded', String(!panel.hidden));
            summary.onclick = () => {
                const open = summary.getAttribute('aria-expanded') !== 'true';
                const previous = rowSummary(openModelList);
                if (previous && previous !== summary) setModelList(previous, false);
                openModelList = open ? connection.id : '';
                setModelList(summary, open);
            };

            const toolbar = document.createElement('div');
            toolbar.className = 'connection-toolbar';
            const testBtn = button(testingConnections.has(connection.id) ? '测试中…' : '测试连接', () => {
                void runConnectionTest(connection, testBtn);
            }, 'bolt');
            testBtn.disabled = testingConnections.has(connection.id);
            testBtn.className = 'connection-test-btn';

            const check = button('重新检测', () => run(check, feedback, async () => {
                checking.add(connection.id);
                health.textContent = '检测中…';
                const started = performance.now();
                try {
                    await api('/api/connections/' + connection.id + '/check', {});
                    noteCheck(connection, true, started);
                } catch (error) {
                    checking.delete(connection.id);
                    noteCheck(connection, false, started);
                    renderConnections();
                    rowSummary(connection.id)?.focus({preventScroll: true});
                    throw error;
                }
                checking.delete(connection.id);
                await refresh();
                renderConnections();
                rowSummary(connection.id)?.focus({preventScroll: true});
            }), 'refresh');

            const remove = button('移除连接', () => {
                const dialog = byId('remove-connection');
                byId('remove-description').textContent = '将移除「' + connection.label + '」及其保存在本机的凭据。';
                dialog.returnValue = '';
                dialog.onclose = () => {
                    if (dialog.returnValue !== 'remove') return;
                    void run(remove, feedback, async () => {
                        await api('/api/connections/' + connection.id + '/remove', {});
                        localStorage.removeItem('check.' + connection.id);
                        testResults.delete(connection.id);
                        await refresh();
                        add.focus({preventScroll: true});
                        confirmChange('已移除 ' + connection.label);
                    });
                };
                dialog.showModal();
            }, 'trash');

            const edit = button('编辑', () => openForm(connection, edit), 'settings');
            edit.setAttribute('aria-label', '编辑连接');
            check.disabled = checking.has(connection.id);
            remove.lastChild.remove();
            remove.title = '移除连接';
            remove.setAttribute('aria-label', '移除连接');
            remove.className = 'remove-action';

            if (connection.oauth) {
                const renew = button('刷新令牌', () => run(renew, feedback, async () => {
                    await api('/api/connections/' + connection.id + '/refresh', {});
                    await refresh();
                    confirmChange('令牌已刷新');
                }), 'refresh');
                toolbar.append(testBtn, edit, check, renew, remove);
            } else {
                toolbar.append(testBtn, edit, check, remove);
            }

            header.append(summary, toolbar);

            const diagBox = renderDiagnosticsBox(connection.id);

            const label = node('h3', '可用模型');
            label.className = 'model-list-title';
            content.append(label);
            const models = document.createElement('ul');
            models.setAttribute('aria-label', '可用模型');
            for (const model of connection.models) {
                const entry = document.createElement('li');
                const name = node('span', model.name);
                const info = node('span', '');
                info.className = 'model-entry';
                const result = node('small', '');
                result.dataset.modelResult = model.name;
                info.append(name, result);
                const useModel = button('调试', () => openModelTest(model.id, useModel), 'play');
                useModel.className = 'model-try';
                useModel.dataset.model = model.id;
                useModel.setAttribute('aria-haspopup', 'dialog');
                useModel.setAttribute('aria-label', '调试 ' + model.name);
                entry.append(info, useModel);
                models.append(entry);
            }
            content.append(models);
            panel.append(content);
            if (diagBox) row.append(header, diagBox, panel);
            else row.append(header, panel);
            rows.append(row);
        }
        list.replaceChildren(rows);
        updateModelResults();
    }

    function rowSummary(id) {
        return list.querySelector('[data-id="' + CSS.escape(id) + '"] .connection-heading');
    }

    const pickerTrigger = byId('model-picker-trigger');
    const pickerPanel = byId('model-picker-panel');
    const pickerSearch = byId('model-picker-search');
    const pickerResults = byId('model-picker-results');

    function refreshPicker() {
        if (pickerPanel.hidden) return;
        const query = pickerSearch.value.trim().toLowerCase();
        const groups = new Map();
        for (const option of modelSelect.options) {
            if (!option.value || !option.label.toLowerCase().includes(query)) continue;
            const choice = window.modelcatConnections.choice(option.value);
            const src = choice?.source || '';
            if (!groups.has(src)) groups.set(src, []);
            groups.get(src).push({id: option.value, name: choice?.name || option.label});
        }
        const content = document.createDocumentFragment();
        for (const [src, models] of groups) {
            const group = node('div', '');
            group.setAttribute('role', 'group');
            if (src) {
                group.setAttribute('aria-label', src);
                group.append(node('strong', src));
            }
            for (const model of models) {
                const item = node('button', model.name);
                item.type = 'button';
                item.dataset.value = model.id;
                item.setAttribute('aria-pressed', String(model.id === modelSelect.value));
                group.append(item);
            }
            content.append(group);
        }
        if (!groups.size) content.append(node('p', '没有匹配的模型'));
        pickerResults.replaceChildren(content);
        pickerResults.scrollTop = 0;
    }

    function closePicker() {
        pickerPanel.hidden = true;
        pickerTrigger.setAttribute('aria-expanded', 'false');
    }
    pickerTrigger.onclick = () => {
        if (!pickerPanel.hidden) { closePicker(); return; }
        pickerSearch.value = '';
        pickerPanel.hidden = false;
        pickerTrigger.setAttribute('aria-expanded', 'true');
        refreshPicker();
        pickerSearch.focus({preventScroll: true});
    };
    pickerSearch.oninput = refreshPicker;
    pickerResults.onclick = event => {
        const item = event.target.closest('button');
        if (!item || modelSelect.disabled) return;
        modelSelect.value = item.dataset.value;
        modelSelect.dispatchEvent(new Event('change'));
        closePicker();
        pickerTrigger.focus({preventScroll: true});
    };
    pickerPanel.onkeydown = event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closePicker();
            pickerTrigger.focus();
        } else if (event.key === 'Enter' && event.target === pickerSearch) {
            event.preventDefault();
            pickerResults.querySelector('button')?.click();
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const items = [pickerSearch, ...pickerResults.querySelectorAll('button')];
            const step = event.key === 'ArrowDown' ? 1 : -1;
            items[(items.indexOf(event.target) + step + items.length) % items.length].focus();
        }
    };
    const pickerRoot = pickerTrigger.parentElement;
    pickerRoot.addEventListener('focusout', event => {
        if (event.relatedTarget && !pickerRoot.contains(event.relatedTarget)) closePicker();
    });
    document.addEventListener('pointerdown', event => {
        if (!pickerPanel.hidden && !pickerRoot.contains(event.target)) closePicker();
    });

    const localTest = byId('local-test');
    localTest.onclick = () => openModelTest(modelSelect.value, localTest);
    function openModelTest(id, trigger) {
        if (!id) return;
        if (testing && trialModel !== id) {
            confirmChange('请等待当前模型返回后再切换模型');
            return;
        }
        debugTarget = {id, ...window.modelcatConnections.choice(id)};
        trialTrigger = trigger;
        updateTrialModel();
        trialPanel.open();
        if (testing) followLatestReply();
        else reader.scrollTop = 0;
        promptField.focus({preventScroll: true});
    }

    function updateTrialModel() {
        const id = debugTarget?.id || modelSelect.value;
        const available = !!id && [...modelSelect.options].some(option => option.value === id);
        if (trialModel && trialModel !== id && !testing) {
            byId('inference-output').textContent = '';
            byId('inference-error').textContent = '';
            trialRequestId = '';
            resetTrialDetails();
            trialModel = '';
            workbench.dataset.phase = 'idle';
            metrics.hidden = true;
        }
        if (workbench.dataset.phase === 'idle') {
            byId('inference-result-status').textContent = available ? '待发送' : debugTarget ? '此模型已不可用' : '暂无可用模型';
        }
        workbench.toggleAttribute('data-ready', available);
        const choice = debugTarget || window.modelcatConnections.choice(modelSelect.value);
        const protocol = choice?.protocol;
        byId('destination-model').textContent = choice?.name || modelSelect.selectedOptions[0]?.text || '暂无可用模型';
        byId('destination-source').textContent = choice?.source || '';
        window.modelcatVisuals.setIcon(byId('trial-target-icon'), protocol === 'ollama' || modelSelect.value.startsWith('ollama/') ? 'chip' : 'models');
        const clientId = modelSelect.selectedOptions[0]?.dataset.clientId || modelSelect.value;
        byId('local-model-id').textContent = clientId || '暂无可用模型';
        byId('local-model-id').title = clientId;
        modelSelect.disabled = !modelSelect.value || testing;
        pickerTrigger.textContent = modelSelect.selectedOptions[0]?.label || '暂无可用模型';
        pickerTrigger.disabled = modelSelect.disabled;
        if (pickerTrigger.disabled) closePicker();
        localTest.disabled = !modelSelect.value;
        byId('local-setup').hidden = !!modelSelect.value;
        send.disabled = !available || !trial.elements.prompt.value.trim() || testing;
        byId('copy-model').disabled = !modelSelect.value;
    }

    function updateTrialDetails() {
        if (trialTrace) {
            const current = active.find(r => r.trace === trialTrace) || latest.find(r => r.trace === trialTrace);
            if (current) {
                trialRequestId = current.id;
                trialTrace = '';
            }
        }
        if (!trialRequestId) return;
        const record = latest.find(r => r.id === trialRequestId) || active.find(r => r.id === trialRequestId);
        renderFacts(currentFacts, record || {id: trialRequestId});
        byId('trial-current-details').hidden = false;
    }

    function renderFacts(facts, selectedRequest) {
        if (!selectedRequest) {
            if (facts.childElementCount) facts.replaceChildren();
            delete facts.dataset.record;
            return;
        }
        const fields = [
            ['请求 ID', selectedRequest.id],
            ['HTTP 状态码', selectedRequest.http_status],
            ['输入 Token', selectedRequest.input_tokens],
        ];
        const sig = JSON.stringify(fields);
        if (facts.dataset.record === sig) return;
        facts.dataset.record = sig;
        facts.replaceChildren();
        for (const [label, value] of fields) {
            if (value == null) continue;
            const line = document.createElement('div');
            const detail = node('dd', value);
            if (label === '请求 ID') {
                detail.className = 'request-id-value';
                detail.title = value;
            }
            line.append(node('dt', label), detail);
            facts.append(line);
        }
    }

    const auth = byId('connection-auth');
    const submitConnection = form.querySelector('button[type="submit"]');
    const reauthorize = byId('connection-reauthorize');
    const networkPolicyBox = byId('connection-network-policy');
    const egressModeSelect = byId('connection-egress-mode');
    const proxyUrlField = byId('connection-proxy-url-field');
    const proxyUrlInput = byId('connection-proxy-url');
    const strictLockInput = byId('connection-strict-lock');
    const ipProbeInput = byId('connection-ip-probe');
    const enabledRow = byId('connection-enabled-row');
    const enabledInput = byId('connection-enabled');
    const agySection = byId('connection-antigravity');
    const agyMetaBox = byId('antigravity-saved-meta');
    const agySecretHint = byId('antigravity-secret-hint');
    const agyPendingBox = byId('connection-antigravity-pending');
    const agyFlowHint = byId('agy-flow-hint');
    const agyOpenBrowser = byId('agy-open-browser');
    const agyCopyUrl = byId('agy-copy-url');
    const agyCallbackInput = byId('agy-callback');
    const agySubmitCallback = byId('agy-submit-callback');
    const agySwitchGemini = byId('antigravity-switch-gemini');

    let deviceAttempt = null;
    let antigravityAttempt = null;

    function updateNetworkPolicyFields() {
        const showBox = !networkPolicyBox.hidden;
        const dedicated = egressModeSelect.value === 'dedicated_proxy';
        proxyUrlField.hidden = !dedicated;
        proxyUrlInput.required = showBox && dedicated;
    }

    function populateNetworkPolicy(policy, defaultMode = 'inherit_workspace', defaultStrict = true) {
        const mode = policy?.mode || defaultMode;
        egressModeSelect.value = mode;
        proxyUrlInput.value = mode === 'dedicated_proxy' ? (policy?.proxy_url || '') : '';
        strictLockInput.checked = policy?.strict_egress_lock ?? defaultStrict;
        ipProbeInput.value = policy?.ip_probe_url || '';
        updateNetworkPolicyFields();
    }

    function readNetworkPolicy() {
        const mode = egressModeSelect.value || 'inherit_workspace';
        const policy = {
            mode,
            strict_egress_lock: Boolean(strictLockInput.checked),
        };
        if (mode === 'dedicated_proxy') {
            policy.proxy_url = normalizeProxyUrl(proxyUrlInput.value);
        }
        const probe = ipProbeInput.value.trim();
        if (probe) policy.ip_probe_url = probe;
        return policy;
    }

    egressModeSelect.addEventListener('change', updateNetworkPolicyFields);

    function renderAntigravityMeta(connection) {
        const meta = connection?.antigravity_meta;
        if (!meta) {
            agyMetaBox.hidden = true;
            agyMetaBox.replaceChildren();
            return;
        }
        const rows = [];
        if (meta.email) rows.push(['Google 账号', meta.email]);
        if (meta.project) rows.push(['托管项目 (Cached)', meta.project]);
        if (meta.tier) rows.push(['订阅层级', meta.tier]);
        if (meta.expires_at) rows.push(['令牌过期时间', formatTimestamp(meta.expires_at)]);
        agyMetaBox.replaceChildren(...rows.map(([k, v]) => {
            const div = document.createElement('div');
            div.append(node('dt', k), node('dd', v));
            return div;
        }));
        agyMetaBox.hidden = rows.length === 0;
    }

    function closeAuthorizationWindow(attempt) {
        if (typeof embedded !== 'undefined' && embedded && attempt?.id) {
            parent.postMessage({type: 'close-workspace-authorization', attempt: attempt.id}, '*');
        }
    }

    function cancelDevice() {
        const attempt = deviceAttempt;
        closeAuthorizationWindow(attempt);
        deviceAttempt = null;
        byId('codex-callback').value = '';
        byId('codex-login-method').disabled = false;
        if (attempt?.id) void api('/api/connections/codex/' + attempt.id + '/cancel', {}).catch(() => {});
        byId('connection-device-pending').hidden = true;
        byId('connection-device-code').textContent = '';
        form.elements.label.readOnly = false;
    }

    function cancelAntigravity() {
        const attempt = antigravityAttempt;
        antigravityAttempt = null;
        agyCallbackInput.value = '';
        agyPendingBox.hidden = true;
        agyFlowHint.textContent = '';
        networkPolicyBox.disabled = false;
        form.elements.label.readOnly = false;
        if (attempt?.id) void api('/api/connections/antigravity/' + attempt.id + '/cancel', {}).catch(() => {});
    }

    function cancelActiveOAuth() {
        cancelDevice();
        cancelAntigravity();
    }

    const openBrowser = byId('codex-open-browser');
    async function launchBrowser(attempt) {
        if (typeof embedded === 'undefined' || !embedded) {
            window.open(attempt.url, '_blank', 'noopener');
            return;
        }
        const channel = new MessageChannel();
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                channel.port1.close();
                reject(new Error('打开浏览器超时，请重试'));
            }, 30000);
            channel.port1.onmessage = ({data}) => {
                clearTimeout(timer);
                channel.port1.close();
                if (data.error) reject(new Error(data.error));
                else resolve();
            };
            parent.postMessage({type: 'workspace-authorization', attempt: attempt.id}, '*', [channel.port2]);
        });
    }
    openBrowser.onclick = () => {
        if (deviceAttempt) void run(openBrowser, formError, () => launchBrowser(deviceAttempt));
    };

    async function openAntigravityBrowser(attempt) {
        const info = await api('/api/connections/antigravity/' + attempt.id + '/browser');
        const targetUrl = info?.url || attempt.url;
        attempt.url = targetUrl;
        const parts = [];
        parts.push(attempt.loopback_listening
            ? '本地回调监听已就绪 (' + (info?.redirect_uri || attempt.redirect_uri || 'http://localhost:51121/oauth-callback') + ')'
            : '本地 51121 端口不可用，请在完成授权后手动粘贴回调地址');
        if (info?.proxy) parts.push('令牌换取将锁定经由代理 ' + info.proxy);
        agyFlowHint.textContent = parts.join(' · ');
        if (targetUrl) {
            window.open(targetUrl, '_blank', 'noopener');
        }
    }

    agyOpenBrowser.onclick = () => {
        if (antigravityAttempt) void run(agyOpenBrowser, formError, () => openAntigravityBrowser(antigravityAttempt));
    };

    agyCopyUrl.onclick = () => {
        if (!antigravityAttempt?.url) return;
        void navigator.clipboard.writeText(antigravityAttempt.url).then(() => {
            confirmChange('已复制 Google 授权链接');
        }).catch(error => {
            formError.textContent = '复制失败：' + error.message;
        });
    };

    agySwitchGemini.onclick = () => {
        agySecretHint.hidden = true;
        formError.textContent = '';
        auth.value = 'gemini_api_key';
        form.elements.protocol.value = 'gemini_api_key';
        if (!form.elements.label.value.trim() || form.elements.label.value.trim() === 'Antigravity') {
            form.elements.label.value = 'Gemini API';
        }
        updateProtocol();
        form.elements.key.focus();
    };

    function showSavedScreen(connection, isReauth) {
        formError.textContent = '';
        agySecretHint.hidden = true;
        if (source === 'local') showSource('cloud', false);
        connections = [...connections.filter(item => item.id !== connection.id), connection];
        renderConnections();
        form.hidden = true;
        byId('connection-back').hidden = true;
        wizardTitle.textContent = isReauth ? '已重新授权' : '连接已保存';
        byId('connection-saved-name').textContent = connection.label;
        byId('connection-saved-models').textContent = connection.model_check_failed
            ? '模型清单获取失败，可在连接列表中重新检测。'
            : '已检测到 ' + connection.models.length + ' 个模型';
        if (isAntigravity(connection)) {
            const parts = ['Antigravity'];
            if (connection.antigravity_meta?.email) parts.push(connection.antigravity_meta.email);
            if (connection.antigravity_meta?.project) parts.push('项目 ' + connection.antigravity_meta.project);
            byId('connection-saved-plan').textContent = parts.join(' · ');
        } else {
            byId('connection-saved-plan').textContent = connection.plan ? 'ChatGPT · ' + connection.plan : 'ChatGPT OAuth';
        }
        byId('connection-saved-list').replaceChildren(...connection.models.map(m => node('li', m.name)));
        byId('connection-saved').hidden = false;
        byId('connection-cancel').textContent = '完成';
        wizardTrigger = rowSummary(connection.id) || add;
        byId('connection-cancel').focus();
        void refresh().catch(() => {});
    }

    function completeAntigravityFlow(attempt, connection) {
        if (attempt !== antigravityAttempt) return;
        const wasEditing = Boolean(editing);
        antigravityAttempt = null;
        agyCallbackInput.value = '';
        agyPendingBox.hidden = true;
        networkPolicyBox.disabled = false;
        form.elements.label.readOnly = false;
        showSavedScreen(connection, wasEditing);
    }

    async function authorizeAntigravity() {
        const attempt = {};
        antigravityAttempt = attempt;
        formError.textContent = '';
        agySecretHint.hidden = true;
        submitConnection.disabled = true;
        reauthorize.disabled = true;
        auth.disabled = true;
        networkPolicyBox.disabled = true;
        form.elements.label.readOnly = true;
        try {
            const payload = {
                id: editing || null,
                label: form.elements.label.value.trim(),
                network_policy: readNetworkPolicy(),
            };
            const flow = await api('/api/connections/antigravity/start', payload);
            if (attempt !== antigravityAttempt) {
                await api('/api/connections/antigravity/' + flow.id + '/cancel', {}).catch(() => {});
                return;
            }
            attempt.id = flow.id;
            attempt.url = flow.url;
            attempt.redirect_uri = flow.redirect_uri;
            attempt.loopback_listening = Boolean(flow.loopback_listening);

            agyPendingBox.hidden = false;
            window.modelcatVisuals.setPanelOpen(byId('agy-manual').querySelector('button'), !attempt.loopback_listening);
            byId('agy-wait-status').focus({preventScroll: true});

            try {
                await openAntigravityBrowser(attempt);
            } catch (error) {
                if (attempt === antigravityAttempt) formError.textContent = error.message;
            }

            while (attempt === antigravityAttempt) {
                await new Promise(resolve => setTimeout(resolve, 1500));
                if (attempt !== antigravityAttempt) return;
                let result;
                try {
                    result = await api('/api/connections/antigravity/' + flow.id + '/poll', {});
                } catch (error) {
                    if (!(error instanceof TypeError)) throw error;
                    if (attempt === antigravityAttempt) formError.textContent = '本地节点连接中断，正在重试检查回调状态…';
                    continue;
                }
                if (attempt !== antigravityAttempt || result.pending) continue;
                completeAntigravityFlow(attempt, result);
                return;
            }
        } catch (error) {
            if (attempt === antigravityAttempt) {
                const msg = error.message || String(error);
                if (msg.includes('ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY')) {
                    agySecretHint.hidden = false;
                    formError.textContent = '';
                } else {
                    formError.textContent = msg;
                }
            }
        } finally {
            if (attempt === antigravityAttempt) {
                cancelAntigravity();
                updateProtocol();
            }
        }
    }

    agySubmitCallback.onclick = event => run(event.currentTarget, formError, async () => {
        const attempt = antigravityAttempt;
        if (!attempt?.id) return;
        const raw = agyCallbackInput.value.trim();
        if (!raw) throw new Error('请先粘贴回调地址或授权码');
        const body = (raw.includes('://') || raw.includes('state=')) ? {url: raw} : {code: raw};
        const res = await api('/api/connections/antigravity/' + attempt.id + '/callback', body);
        agyCallbackInput.value = '';
        if (res?.connection) {
            completeAntigravityFlow(attempt, res.connection);
        }
    });

    async function authorizeDevice() {
        const attempt = {};
        deviceAttempt = attempt;
        formError.textContent = '';
        submitConnection.disabled = true;
        reauthorize.disabled = true;
        const browser = form.elements.codexMethod.value === 'browser';
        byId('codex-login-method').disabled = true;
        auth.disabled = true;
        form.elements.label.readOnly = true;
        try {
            const flow = await api('/api/connections/codex/start', {id: editing || null, label: form.elements.label.value, browser});
            if (attempt !== deviceAttempt) {
                await api('/api/connections/codex/' + flow.id + '/cancel', {});
                return;
            }
            attempt.id = flow.id;
            byId('device-code-line').hidden = browser;
            byId('codex-manual').hidden = !browser;
            window.modelcatVisuals.setPanelOpen(byId('codex-manual').querySelector('button'), false);
            attempt.url = browser ? flow.url : 'https://auth.openai.com/codex/device';
            byId('connection-device-code').textContent = flow.code || '';
            byId('connection-device-pending').hidden = false;
            openBrowser.firstChild.textContent = browser ? '返回授权窗口 ' : '打开授权页 ';
            (browser ? byId('codex-wait-status') : openBrowser).focus({preventScroll: true});
            if (browser) {
                try { await launchBrowser(attempt); }
                catch (error) { if (attempt === deviceAttempt) formError.textContent = error.message; }
            }
            while (attempt === deviceAttempt) {
                await new Promise(resolve => setTimeout(resolve, flow.interval * 1000));
                if (attempt !== deviceAttempt) return;
                let connection;
                try {
                    connection = await api('/api/connections/codex/' + flow.id + '/poll', {});
                } catch (error) {
                    if (!(error instanceof TypeError)) throw error;
                    if (attempt === deviceAttempt) formError.textContent = '工作区连接中断，正在重试查询授权结果…';
                    continue;
                }
                if (attempt !== deviceAttempt || connection.pending) continue;
                closeAuthorizationWindow(attempt);
                deviceAttempt = null;
                showSavedScreen(connection, Boolean(editing));
                return;
            }
        } catch (error) {
            if (attempt === deviceAttempt) formError.textContent = error.message;
        } finally {
            if (attempt === deviceAttempt) {
                cancelDevice();
                updateProtocol();
            }
        }
    }

    reauthorize.onclick = () => {
        if (!form.reportValidity()) return;
        if (auth.value === 'antigravity') {
            if (!antigravityAttempt) void authorizeAntigravity();
        } else if (!deviceAttempt) {
            void authorizeDevice();
        }
    };

    byId('codex-submit-callback').onclick = event => run(event.currentTarget, formError, async () => {
        if (!deviceAttempt?.id) return;
        await api('/api/connections/codex/' + deviceAttempt.id + '/callback', {url: byId('codex-callback').value});
        byId('codex-callback').value = '';
    });

    byId('codex-login-method').onchange = updateProtocol;

    auth.onchange = () => {
        agySecretHint.hidden = true;
        formError.textContent = '';
        if (auth.value === 'antigravity') {
            form.elements.protocol.value = 'antigravity';
            if (!form.elements.label.value) form.elements.label.value = 'Antigravity';
            if (!editing) {
                egressModeSelect.value = 'dedicated_proxy';
                strictLockInput.checked = true;
            }
        } else if (auth.value === 'gemini_api_key') {
            form.elements.protocol.value = 'gemini_api_key';
            if (!form.elements.label.value) form.elements.label.value = 'Gemini API';
            if (!editing && egressModeSelect.value === 'dedicated_proxy' && !proxyUrlInput.value.trim()) {
                egressModeSelect.value = 'inherit_workspace';
            }
        } else if (auth.value === 'oauth') {
            if (form.elements.protocol.value === 'antigravity' || form.elements.protocol.value === 'gemini_api_key') {
                form.elements.protocol.value = 'responses';
            }
            if (!form.elements.label.value) form.elements.label.value = 'ChatGPT / Codex';
        } else {
            if (form.elements.protocol.value === 'antigravity' || form.elements.protocol.value === 'gemini_api_key') {
                form.elements.protocol.value = 'chat_completions';
            }
        }
        updateProtocol();
    };

    function updateProtocol() {
        const local = form.elements.protocol.value === 'ollama';
        const agy = !local && auth.value === 'antigravity';
        const geminiKey = !local && auth.value === 'gemini_api_key';
        const codexOauth = !local && auth.value === 'oauth';
        const genericKey = !local && !agy && !geminiKey && !codexOauth;
        const busyOAuth = Boolean(deviceAttempt || antigravityAttempt);

        if (agy) form.elements.protocol.value = 'antigravity';
        else if (geminiKey) form.elements.protocol.value = 'gemini_api_key';

        auth.disabled = Boolean(editing || busyOAuth);
        byId('connection-auth-field').hidden = local;

        const hideBase = codexOauth || agy;
        byId('connection-base-field').hidden = hideBase;
        form.elements.base.disabled = hideBase;
        form.elements.base.required = !hideBase && !geminiKey;

        byId('connection-protocol-label').hidden = !genericKey;
        const hideKey = local || codexOauth || agy;
        byId('connection-key-label').hidden = hideKey;
        form.elements.key.disabled = hideKey;

        byId('connection-device').hidden = !codexOauth;
        agySection.hidden = !agy;
        if (!agy) agySecretHint.hidden = true;

        const showPolicy = !local && !codexOauth;
        networkPolicyBox.hidden = !showPolicy;
        networkPolicyBox.disabled = Boolean(antigravityAttempt);
        updateNetworkPolicyFields();

        enabledRow.hidden = !editing || codexOauth;

        reauthorize.hidden = !(codexOauth || agy) || !editing;
        reauthorize.disabled = busyOAuth;

        if (agy) {
            submitConnection.textContent = editing ? '保存配置' : '发起 Google OAuth 登录';
        } else if (codexOauth) {
            submitConnection.textContent = editing ? '保存' : form.elements.codexMethod.value === 'browser' ? '使用 ChatGPT 登录' : '获取设备码';
        } else {
            submitConnection.textContent = '测试并保存';
        }
        submitConnection.disabled = busyOAuth;

        const endpointsEl = byId('connection-endpoints');
        if (agy || geminiKey) {
            const geminiRoutes = [
                ['Gemini 原生生成', '/v1beta/models/{model}:generateContent'],
                ['Gemini 流式生成', '/v1beta/models/{model}:streamGenerateContent?alt=sse'],
                ['Gemini 模型列表', '/v1beta/models'],
            ];
            endpointsEl.replaceChildren(...geminiRoutes.map(([name, path]) => {
                const line = node('div', '');
                line.append(node('dt', name), node('dd', path));
                return line;
            }));
        } else {
            const routes = {
                chat_completions: ['OpenAI Chat Completions', 'chat/completions'],
                responses: ['OpenAI Responses', 'responses'],
                messages: ['Anthropic Messages', 'messages'],
            };
            const selectedRoute = routes[codexOauth ? 'responses' : form.elements.protocol.value] || routes.chat_completions;
            const activeRoutes = local ? [routes.chat_completions, routes.messages] : [selectedRoute];
            endpointsEl.replaceChildren(...activeRoutes.map(([name, resource]) => {
                const line = node('div', '');
                line.append(node('dt', name), node('dd', '/v1/' + resource));
                return line;
            }));
        }

        const original = connections.find(connection => connection.id === editing);
        const normalizedBase = form.elements.base.value.trim();
        const sameGeminiBase = geminiKey && (!normalizedBase || normalizedBase === original?.base);
        const canReuse = Boolean(original) && original.protocol === form.elements.protocol.value &&
            (sameGeminiBase || original.base === normalizedBase);
        form.elements.key.required = !hideKey && !canReuse;
        form.elements.key.placeholder = canReuse ? '留空以保留现有密钥' : (geminiKey ? 'AIzaSy...' : '');
        byId('connection-base-help').hidden = local || geminiKey;
        form.elements.base.placeholder = local
            ? 'http://192.168.1.20:11434'
            : geminiKey
                ? 'https://generativelanguage.googleapis.com（留空使用官方地址）'
                : 'https://api.example.com';

        const namePlaceholder = agy ? 'AGY-US-01' : geminiKey ? 'Gemini-Key-01' : local ? '本地 Ollama' : '团队网关';
        form.elements.label.placeholder = namePlaceholder;
        if (agy && editing) renderAntigravityMeta(original);
        else renderAntigravityMeta(null);
    }

    const baseHelp = byId('connection-base-help');
    baseHelp.onfocusin = baseHelp.onpointerenter = () => delete baseHelp.dataset.dismissed;
    baseHelp.querySelector('button').onclick = event => {
        delete baseHelp.dataset.dismissed;
        event.currentTarget.focus();
    };
    wizard.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !baseHelp.hidden && !baseHelp.hasAttribute('data-dismissed') &&
            baseHelp.matches(':hover, :focus-within')) {
            baseHelp.dataset.dismissed = '';
            event.preventDefault();
        }
    });
    const keyInput = form.elements.key;
    const keyToggle = byId('connection-key-toggle');
    function showKey(visible) {
        keyInput.type = visible ? 'text' : 'password';
        keyToggle.title = visible ? '隐藏 API Key' : '显示 API Key';
        keyToggle.setAttribute('aria-label', keyToggle.title);
        window.modelcatVisuals.setIcon(keyToggle, visible ? 'eyeOff' : 'eye');
    }
    keyToggle.onclick = () => showKey(keyInput.type === 'password');
    form.addEventListener('reset', () => showKey(false));

    function openWizard(trigger) {
        wizardTrigger = trigger;
        byId('connection-saved').hidden = true;
        agySecretHint.hidden = true;
        byId('connection-cancel').textContent = '取消';
        connectionPanel.open();
        add.setAttribute('aria-expanded', 'true');
        feedback.textContent = '';
        formError.textContent = '';
    }

    function chooseType() {
        form.hidden = true;
        types.hidden = false;
        byId('connection-back').hidden = true;
        formError.textContent = '';
        agySecretHint.hidden = true;
        wizardTitle.textContent = '添加连接';
        window.modelcatVisuals.setIcon(wizardTitle, 'link');
        for (const card of types.children) {
            card.hidden = source !== 'all' && card.dataset.source !== source;
        }
        wizardTitle.focus();
    }

    function showForm(kind) {
        activeKind = kind;
        const saved = connections.find(connection => connection.id === editing);
        byId('detected-models').hidden = !saved;
        if (saved) {
            byId('detected-count').textContent = saved.models.length + ' 个';
            byId('detected-list').replaceChildren(...saved.models.map(model => node('li', model.name)));
        }
        wizardTitle.textContent = editing ? '编辑 ' + form.elements.label.value : kind.name;
        window.modelcatVisuals.setIcon(wizardTitle, kind.icon);
        types.hidden = true;
        form.hidden = false;
        byId('connection-back').hidden = Boolean(editing);
        updateProtocol();
        form.elements.label.focus();
    }

    function openForm(connection, trigger) {
        openWizard(trigger);
        form.reset();
        editing = connection.id;
        if (isAntigravity(connection)) {
            auth.value = 'antigravity';
        } else if (isGeminiKey(connection)) {
            auth.value = 'gemini_api_key';
        } else if (isCodexOauth(connection)) {
            auth.value = 'oauth';
        } else {
            auth.value = 'key';
        }
        form.elements.label.value = connection.label;
        form.elements.base.value = connection.base || '';
        form.elements.protocol.value = connection.protocol;
        enabledInput.checked = connection.enabled !== false;
        populateNetworkPolicy(
            connection.network_policy,
            isAntigravity(connection) ? 'dedicated_proxy' : 'inherit_workspace',
            true
        );
        showForm(kindForConnection(connection));
    }

    const trialPanel = window.modelcatDrawer(trialDrawer, byId('model-trial-close'), {
        beforeClose: () => detailsPopover.hidePopover(),
        afterClose: finishTrial
    });
    const connectionPanel = window.modelcatDrawer(wizard, byId('connection-cancel'), {
        beforeClose: () => { cancelActiveOAuth(); showKey(false); },
        afterClose: finishForm
    });

    function finishTrial(restoreFocus) {
        debugTarget = undefined;
        if (!modelSelect.value && modelSelect.options.length) modelSelect.selectedIndex = 0;
        updateTrialModel();
        if (restoreFocus) {
            const trigger = trialTrigger.isConnected ? trialTrigger :
                [...list.querySelectorAll('.model-try')].find(item => item.dataset.model === trialTrigger.dataset.model);
            (trigger || add).focus({preventScroll: true});
        }
    }
    function finishForm(restoreFocus) {
        const origin = wizardTrigger?.isConnected ? wizardTrigger : (rowSummary(editing) || add);
        form.reset();
        drafts.clear();
        editing = '';
        agySecretHint.hidden = true;
        add.setAttribute('aria-expanded', 'false');
        if (restoreFocus) origin.focus({preventScroll: true});
    }

    function snapshotDraft() {
        return {
            label: form.elements.label.value,
            auth: auth.value,
            base: form.elements.base.value,
            protocol: form.elements.protocol.value,
            key: form.elements.key.value,
            egressMode: egressModeSelect.value,
            proxyUrl: proxyUrlInput.value,
            strictEgressLock: strictLockInput.checked,
            ipProbeUrl: ipProbeInput.value,
        };
    }

    function openDraft(kind) {
        form.reset();
        auth.value = kind.auth;
        form.elements.protocol.value = kind.protocol;
        enabledInput.checked = true;
        populateNetworkPolicy(
            null,
            kind.id === 'antigravity' ? 'dedicated_proxy' : 'inherit_workspace',
            true
        );
        const savedDraft = drafts.get(kind);
        if (savedDraft) {
            form.elements.label.value = savedDraft.label;
            auth.value = savedDraft.auth;
            form.elements.base.value = savedDraft.base;
            form.elements.protocol.value = savedDraft.protocol;
            form.elements.key.value = savedDraft.key;
            egressModeSelect.value = savedDraft.egressMode;
            proxyUrlInput.value = savedDraft.proxyUrl;
            strictLockInput.checked = savedDraft.strictEgressLock;
            ipProbeInput.value = savedDraft.ipProbeUrl;
        }
        showForm(kind);
    }

    for (const kind of connectionTypes) {
        const card = button('', () => openDraft(kind), kind.icon);
        card.dataset.source = kind.source;
        const label = node('span', '');
        label.append(node('strong', kind.name), node('small', kind.description));
        card.append(label);
        types.append(card);
    }

    form.elements.protocol.onchange = () => {
        if (form.elements.protocol.value === 'gemini_api_key') auth.value = 'gemini_api_key';
        updateProtocol();
    };
    form.elements.base.oninput = updateProtocol;

    add.onclick = () => {
        if (wizard.open && !editing) { connectionPanel.close(); return; }
        editing = '';
        form.reset();
        openWizard(add);
        if (source === 'local') {
            openDraft(connectionTypes[3]);
            return;
        }
        chooseType();
    };

    byId('connection-back').onclick = () => {
        cancelActiveOAuth();
        if (activeKind) drafts.set(activeKind, snapshotDraft());
        chooseType();
        const index = connectionTypes.indexOf(activeKind);
        if (index >= 0) types.children[index]?.focus({preventScroll: true});
    };

    const waitNotice = byId('connection-wait');
    const stopWaiting = byId('connection-stop');
    async function saveWhenReachable(endpoint, payload) {
        const controller = new AbortController();
        const {signal} = controller;
        stopWaiting.onclick = () => controller.abort();
        let probe = false;
        try {
            for (;;) {
                try {
                    if (!probe) return await api(endpoint, payload);
                    await api(endpoint + '?probe_only=true', payload, signal);
                    signal.throwIfAborted();
                    waitNotice.hidden = true;
                    probe = false;
                } catch (error) {
                    if (typeof inDesktop === 'undefined' || !inDesktop || error.code !== 'local_service_unreachable') throw error;
                    probe = true;
                    waitNotice.hidden = false;
                    stopWaiting.disabled = false;
                    await new Promise((resolve, reject) => {
                        const cancel = () => {
                            clearTimeout(timer);
                            reject(signal.reason);
                        };
                        const timer = setTimeout(() => {
                            signal.removeEventListener('abort', cancel);
                            resolve();
                        }, 2000);
                        signal.addEventListener('abort', cancel, {once: true});
                    });
                }
            }
        } catch (error) {
            if (!signal.aborted) throw error;
            return null;
        } finally {
            stopWaiting.onclick = null;
            waitNotice.hidden = true;
        }
    }

    form.onsubmit = event => {
        event.preventDefault();
        if (deviceAttempt || antigravityAttempt) return;
        const local = form.elements.protocol.value === 'ollama';
        const agy = !local && auth.value === 'antigravity';
        const codexOauth = !local && auth.value === 'oauth';

        if (agy && !editing) {
            void authorizeAntigravity();
            return;
        }
        if (codexOauth && !editing) {
            void authorizeDevice();
            return;
        }

        const submit = event.submitter || submitConnection;
        void run(submit, formError, async () => {
            const endpoint = editing ? '/api/connections/' + editing : '/api/connections';
            const controls = [...wizard.querySelectorAll('input, select, button:not([type="submit"]), summary'), add];
            const label = form.elements.label.value.trim();
            const protocol = agy ? 'antigravity' : auth.value === 'gemini_api_key' ? 'gemini_api_key' : form.elements.protocol.value;
            const initialLabel = submit.textContent;
            controls.forEach(control => control.disabled = true);
            submit.textContent = (codexOauth || agy) ? '正在保存…' : '正在测试…';
            try {
                const started = performance.now();
                let value;
                if (codexOauth) {
                    value = await api(endpoint + '/rename', {label});
                } else if (agy) {
                    value = await api(endpoint, {
                        label,
                        protocol: 'antigravity',
                        network_policy: readNetworkPolicy(),
                        enabled: enabledInput.checked,
                    });
                } else {
                    const payload = {
                        label,
                        base: form.elements.base.value.trim(),
                        protocol,
                        key: local ? '' : form.elements.key.value,
                    };
                    if (!local) payload.network_policy = readNetworkPolicy();
                    if (editing) payload.enabled = enabledInput.checked;
                    value = await saveWhenReachable(endpoint, payload);
                }
                if (!value) return;
                if (!codexOauth && !agy) noteCheck(value, true, started);
                const wasEditing = Boolean(editing);
                const savedSource = protocol === 'ollama' ? 'local' : 'cloud';
                if (source !== 'all' && source !== savedSource) showSource(savedSource, false);
                await connectionPanel.close(false);
                await refresh();
                confirmChange((wasEditing ? '已保存 ' : '已添加 ') + value.label + ' · ' + value.models.length + ' 个模型');
                (rowSummary(value.id) || add).focus();
            } finally {
                controls.forEach(control => control.disabled = false);
                submit.textContent = initialLabel;
                updateProtocol();
            }
        });
    };

    async function readTrial(response, output, started) {
        let first, last, tokens, limited = false;
        let terminal = false;
        const limit = response.headers.get('x-modelcat-output-limit');
        function metadata(value) {
            tokens = value.usage?.output_tokens
                ?? value.usage?.completion_tokens
                ?? value.usageMetadata?.candidatesTokenCount
                ?? tokens;
            limited ||= value.stop_reason === 'max_tokens'
                || value.delta?.stop_reason === 'max_tokens'
                || value.choices?.[0]?.finish_reason === 'length'
                || value.incomplete_details?.reason === 'max_output_tokens'
                || value.candidates?.[0]?.finishReason === 'MAX_TOKENS';
        }
        function append(text) {
            if (!text) return;
            last = performance.now();
            if (first == null) {
                first = last;
                workbench.setAttribute('data-receiving', '');
                byId('inference-result-status').textContent = '正在接收回复…';
                output.replaceChildren(document.createTextNode(''));
            }
            output.firstChild.appendData(text);
            scheduleFollow();
        }
        function extractGeminiText(payload) {
            const parts = payload?.candidates?.[0]?.content?.parts;
            if (!Array.isArray(parts)) return '';
            return parts.map(part => typeof part?.text === 'string' ? part.text : '').join('');
        }
        function eventData(raw) {
            if (raw === '[DONE]') { terminal = true; return; }
            const event = JSON.parse(raw);
            if (event.error || event.type === 'response.failed') throw Error(event.error?.message || event.response?.error?.message || '模型返回错误');
            const unwrapped = event.response || event;
            metadata(unwrapped);
            const choice = unwrapped.choices?.[0];
            const geminiText = extractGeminiText(unwrapped);
            append(choice?.delta?.content || unwrapped.delta?.text || (event.type === 'response.output_text.delta' ? event.delta : '') || geminiText);
            terminal ||= Boolean(choice?.finish_reason)
                || Boolean(unwrapped.candidates?.[0]?.finishReason)
                || ['message_stop', 'response.completed', 'response.incomplete'].includes(event.type);
        }
        if (response.headers.get('content-type')?.includes('text/event-stream')) {
            const stream = response.body.getReader();
            const decoder = new TextDecoder();
            let pending = '';
            let data = [];
            function line(value) {
                if (value.startsWith('data:')) data.push(value.slice(5).trimStart());
                if (!value && data.length) { eventData(data.join('\n')); data = []; }
            }
            try {
                for (;;) {
                    const {value, done} = await stream.read();
                    pending += decoder.decode(value, {stream: !done});
                    const lines = pending.split(/\r?\n/);
                    pending = lines.pop();
                    for (const entry of lines) line(entry);
                    if (done) break;
                }
                line(pending);
                line('');
                if (!terminal) throw Error('回复流提前结束');
            } finally {
                await stream.cancel().catch(() => {});
                stream.releaseLock();
            }
        } else {
            const value = await response.json();
            const unwrapped = value.response || value;
            metadata(unwrapped);
            output.textContent = unwrapped.choices?.[0]?.message?.content
                || unwrapped.content?.filter(item => item.type === 'text').map(item => item.text).join('\n')
                || unwrapped.output_text
                || unwrapped.output?.flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('\n')
                || extractGeminiText(unwrapped)
                || JSON.stringify(value, null, 2);
        }
        return {
            total: performance.now() - started,
            first: first == null ? null : first - started,
            perToken: tokens > 1 && last > first ? (last - first) / (tokens - 1) : null,
            tokens,
            limit,
            limited
        };
    }

    modelSelect.addEventListener('change', updateTrialModel);
    trial.elements.prompt.addEventListener('input', () => {
        send.disabled = !workbench.hasAttribute('data-ready') || !promptField.value.trim() || testing;
    });
    trial.onsubmit = event => {
        event.preventDefault();
        if (testing || !workbench.hasAttribute('data-ready')) return;
        if (!promptField.value.trim()) return;
        collapseComposer();
        const output = byId('inference-output');
        testing = true;
        workbench.dataset.phase = 'sending';
        trialModel = debugTarget?.id || modelSelect.value;
        const prompt = promptField.value;
        promptField.value = '';
        const shortcuts = trial.querySelector('.prompt-shortcuts');
        const readyHint = shortcuts.textContent;
        shortcuts.textContent = '可起草下一条，回复后可发送';
        promptField.focus({preventScroll: true});
        byId('trial-sent').textContent = prompt;
        followReply = true;
        for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
        metrics.hidden = false;
        byId('trial-limit-note').textContent = '';
        byId('trial-reply-name').lastChild.textContent = byId('destination-model').textContent;
        trialTrace = crypto.randomUUID();
        modelSelect.disabled = true;
        trialRequestId = '';
        resetTrialDetails();
        const submit = event.submitter;
        const oldText = submit.lastChild.textContent;
        submit.lastChild.textContent = '等待回复';
        const resultStatus = byId('inference-result-status');
        const started = performance.now();
        resultStatus.textContent = '等待模型响应…';
        output.textContent = '';
        followLatestReply();
        void run(submit, byId('inference-error'), async () => {
            try {
                const timing = await api('/api/inference/test', {model: trialModel, prompt, trace: trialTrace, stream: true},
                    undefined, response => readTrial(response, output, started));
                workbench.dataset.phase = 'done';
                resultStatus.textContent = '';
                byId('trial-limit-note').textContent = timing.limited ? '已达输出上限' : '';
                metrics.querySelector('[data-metric="total"]').textContent = duration(timing.total);
                metrics.querySelector('[data-metric="first"]').textContent = timing.first == null ? '—' : duration(timing.first);
                metrics.querySelector('[data-metric="perToken"]').textContent = timing.perToken == null ? '—' : timing.perToken.toFixed(1) + ' ms';
                metrics.querySelector('[data-metric="output"]').textContent = (timing.tokens ?? '—') + ' / ' + (timing.limit || '服务默认');
            } catch (error) {
                workbench.dataset.phase = 'failed';
                if (!promptField.value) promptField.value = prompt;
                resultStatus.textContent = '请求失败';
                output.textContent = '';
                throw error;
            } finally {
                workbench.removeAttribute('data-receiving');
                try {
                    await refresh();
                } finally {
                    followLatestReply();
                    testing = false;
                    trialTrace = '';
                    shortcuts.textContent = readyHint;
                    submit.lastChild.textContent = oldText;
                }
            }
        }).then(() => {
            updateTrialModel();
            scheduleFollow();
        });
    };
    byId('trace-model-settings').onclick = () => {
        const sourceId = byId('trace-model-settings').dataset.sourceId;
        byId('trace-open-models').click();
        const connection = rowSummary(sourceId);
        if (connection && connection.getAttribute('aria-expanded') !== 'true') connection.click();
        connection?.focus();
    };

    window.modelcatConnections = {
        configure(call, update) { api = call; refresh = update; },
        showSource,
        closePicker,
        refreshPicker,
        dismissEditor() {
            closePicker();
            collapseComposer();
            if (wizard.open && !add.disabled) connectionPanel.close(false);
            if (trialDrawer.open) trialPanel.close(false);
        },
        sync(items, records) {
            const next = JSON.stringify(items);
            if (next !== signature) {
                connections = items;
                renderConnections();
                signature = next;
            }
            latest = records;
            updateModelResults();
            modelcatHistory.update(connections, latest, active);
            updateTrialDetails();
        },
        activity(items, recent) {
            active = items;
            const known = new Set(latest.map(record => record.id));
            const updates = new Map(recent.map(record => [record.id, record]));
            latest = latest.map(record => updates.get(record.id) || record);
            latest = [...latest, ...recent.slice().reverse().filter(record => !known.has(record.id))].slice(-1000);
            updateModelResults();
            modelcatHistory.update(connections, latest, active);
            updateTrialDetails();
        },
        selectRequest(id) { trialRequestId = id; updateTrialDetails(); },
        updateTrialModel,
        choice(id) {
            for (const connection of connections) {
                const model = connection.models.find(item => item.id === id);
                if (model) return {name: model.name, source: connection.label, label: model.name + ' · ' + connection.label, protocol: connection.protocol};
            }
        },
    };
})();
