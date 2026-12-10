(() => {
    const byId = id => document.getElementById(id);
    const addConnectionBtn = byId('add-connection-btn');
    const typePicker = byId('connection-type-picker');
    const pickerLevel1 = byId('connection-picker-level1');
    const pickerOauth = byId('connection-picker-oauth');
    const pickerApiKey = byId('connection-picker-apikey');
    const backToPickerBtn = byId('connection-back-to-picker');
    const wizard = byId('connection-wizard');
    const wizardTitle = byId('connection-wizard-title');
    const form = byId('connection-form');
    const list = byId('connection-list');
    const sources = document.querySelector('.connection-sources');
    const feedback = byId('connection-feedback');
    const formError = byId('connection-error');

    // Trial drawer elements
    const trial = byId('inference-form');
    const modelSelect = byId('local-model');
    const send = byId('inference-submit');
    const stopTrialBtn = byId('inference-stop');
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
    }, { passive: true });
    reader.addEventListener('pointerdown', () => {
        draggingReader = true;
        lastReaderTop = reader.scrollTop;
    });
    window.addEventListener('pointerup', () => { draggingReader = false; });
    reader.addEventListener('scroll', () => {
        const top = reader.scrollTop;
        if (draggingReader && top < lastReaderTop) followReply = false;
        if (top > lastReaderTop && bottomGap() <= 4) followReply = true;
        lastReaderTop = top;
    }, { passive: true });
    let followFrame = 0;
    function scheduleFollow() {
        if (!followReply || followFrame) return;
        followFrame = requestAnimationFrame(() => {
            followFrame = 0;
            followLatestReply();
        });
    }

    const metrics = byId('trial-metrics');
    const detailsToggle = byId('trial-details-toggle');
    const currentFacts = byId('trial-current-facts');
    const detailsPopover = byId('trial-details-popover');
    function resetTrialDetails() {
        try { detailsPopover.hidePopover(); } catch {}
        byId('trial-current-details').hidden = true;
    }
    function moveComposer(parent) {
        const { selectionStart, selectionEnd, selectionDirection } = promptField;
        parent.append(trial);
        promptField.focus({ preventScroll: true });
        promptField.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    }
    byId('prompt-expand').onclick = () => { editor.showModal(); moveComposer(editor); };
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

    // State
    let connections = [];
    let oauthMarketAllowed = false;
    let source = 'all'; // 'all' | 'cat_platform' | 'subscription' | 'api_key' | 'local'
    let editing = '';
    let drawerCategory = 'cat_platform'; // 'cat_platform' | 'agy' | 'codex' | 'official_api' | 'custom' | 'ollama'
    let pickerReturnGroup = ''; // '' | 'root' | 'oauth' | 'api_key'
    let latest = [];
    let active = [];
    let api;
    let refresh;
    let signature = '';
    let wizardTrigger;
    let testing = false;
    let trialController = null;
    let trialSessionSeq = 0;
    let trialTrace = '';
    let trialRequestId = '';
    let trialModel = '';
    const trialDrawer = byId('model-trial-drawer');
    let trialTrigger;
    let debugTarget;
    const checking = new Set();
    const testingConnections = new Set();
    const testResults = new Map();

    const isAntigravity = c => c?.protocol === 'antigravity';
    const isGeminiKey = c => c?.protocol === 'gemini_api_key';
    const isClaudeOauth = c => Boolean(c?.source_kind === 'oauth_claude' || (c?.oauth && c?.protocol === 'messages'));
    const isCodexOauth = c => Boolean(c?.oauth && c?.protocol !== 'antigravity' && !isClaudeOauth(c));
    const isLocalOllama = c => c?.protocol === 'ollama';
    const isCatPlatform = c => c?.protocol === 'cat_platform';
    const isSubscription = c => !isCatPlatform(c) && !isLocalOllama(c) && (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c));
    const isApiKey = c => !isCatPlatform(c) && !isSubscription(c) && !isLocalOllama(c);
    const isCatModelOnline = m => m?.online !== false && m?.available !== false;

    function visibleConnectionModels(connection) {
        const all = Array.isArray(connection?.models) ? connection.models : [];
        return isCatPlatform(connection) ? all.filter(isCatModelOnline) : all;
    }

    function safeHttpOrigin(raw, fallback) {
        try {
            const parsed = new URL(String(raw || '').trim());
            if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
                return parsed.origin;
            }
        } catch {}
        return fallback;
    }

    function formatMicrosPrice(micros, currency = 'USD') {
        if (!Number.isFinite(micros) || micros < 0) return null;
        const cur = String(currency || 'USD').trim().toUpperCase();
        const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : '');
        const suffix = sym ? '' : (' ' + cur);
        const amount = micros / 1_000_000;
        if (amount === 0) return sym + '0' + suffix;
        const formatted = amount >= 1
            ? amount.toFixed(2).replace(/\.00$/, '')
            : amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
        return sym + formatted + suffix;
    }

    function formatCatModelPriceTag(model) {
        if (model?.source === 'self_free') return { text: '自有免费 · $0 Token（仅流量费）', kind: 'self-free' };
        const cur = model?.currency || 'USD';
        const inp = formatMicrosPrice(model?.ask_input_micros_per_m, cur);
        const out = formatMicrosPrice(model?.ask_output_micros_per_m, cur);
        if (inp && out) return { text: '平台计费 · ' + inp + '/' + out + ' /M', kind: 'market-paid' };
        return { text: '平台计费', kind: 'market-paid' };
    }

    function privateBridgeModelNames(connection) {
        if (!Array.isArray(connection?.models) || !connection.models.length) return [];
        const seen = new Set();
        const out = [];
        for (const model of connection.models) {
            const raw = String(model?.name || model?.model || '').trim();
            const canonical = raw.replace(/^models\//, '');
            if (
                !canonical
                || canonical.length > 128
                || canonical.startsWith('my/')
                || canonical.includes('/')
                || canonical.includes('|')
                || /[\s\x00-\x1f\x7f]/.test(canonical)
            ) {
                continue;
            }
            const invoke = 'my/' + canonical;
            if (seen.has(invoke)) continue;
            seen.add(invoke);
            out.push(invoke);
        }
        return out;
    }

    function displayModelName(connection, model) {
        if (isCatPlatform(connection) && model?.source === 'self_free') {
            return model.invoke_model || model.model || model.name || '';
        }
        return model?.name || model?.model || '';
    }

    function formatCatWireLabel(wire) {
        const map = {
            responses: 'Responses',
            chat_completions: 'Chat',
            messages: 'Messages',
            gemini: 'Gemini',
        };
        return map[String(wire || '').toLowerCase()] || (wire || 'Chat');
    }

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
        return ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
    }

    function formatTimestamp(unixSecs) {
        if (!Number.isFinite(unixSecs) || unixSecs <= 0) return '—';
        return new Date(unixSecs * 1000).toLocaleString('zh-CN');
    }

    function protocolInfo(connection) {
        if (isCatPlatform(connection)) return { badge: 'CAT 平台', tone: 'cat', icon: 'gateway' };
        if (isAntigravity(connection)) return { badge: 'AGY OAuth', tone: 'antigravity', icon: 'shield' };
        if (isGeminiKey(connection)) return { badge: 'Gemini Key', tone: 'gemini', icon: 'key' };
        if (isClaudeOauth(connection)) return { badge: 'Claude OAuth', tone: 'claude', icon: 'sparkle' };
        if (isCodexOauth(connection)) return { badge: 'Codex OAuth', tone: 'oauth', icon: 'terminal' };
        if (connection.protocol === 'ollama') return { badge: 'Ollama', tone: 'local', icon: 'chip' };
        if (connection.protocol === 'messages') return { badge: 'Anthropic', tone: 'cloud', icon: 'cloud' };
        if (connection.protocol === 'responses') return { badge: 'Responses', tone: 'cloud', icon: 'cloud' };
        return { badge: 'OpenAI API', tone: 'cloud', icon: 'cloud' };
    }

    function connectionScopeInfo(connection) {
        if (isCatPlatform(connection)) {
            return {
                label: 'CAT 云端',
                scope: 'local-only',
                title: '通过 CAT 平台调用云端模型，仅用于本机自用'
            };
        }
        let kind = String(connection?.source_kind || '');
        if (!kind) {
            if (isAntigravity(connection)) kind = 'oauth_antigravity';
            else if (isClaudeOauth(connection)) kind = 'oauth_claude';
            else if (isCodexOauth(connection)) kind = 'oauth_codex';
            else if (connection?.protocol === 'ollama') kind = 'ollama';
            else {
                const host = formatHost(connection?.base || '').toLowerCase();
                if (connection?.protocol === 'gemini_api_key' && (!connection?.base || host === 'generativelanguage.googleapis.com')) {
                    kind = 'gemini_api';
                } else if (connection?.protocol === 'messages' && host === 'api.anthropic.com') {
                    kind = 'anthropic_api';
                } else if ((connection?.protocol === 'responses' || connection?.protocol === 'chat_completions') && host === 'api.openai.com') {
                    kind = 'openai_api';
                } else {
                    kind = 'custom_url';
                }
            }
        }
        if (kind === 'openai_api' || kind === 'anthropic_api' || kind === 'gemini_api') {
            return {
                label: '官方 API',
                scope: 'local-only',
                title: '官方 API Key 连接，支持本机调用与本人私有桥接自用'
            };
        }
        return {
            label: '本机自用',
            scope: 'local-only',
            title: kind === 'oauth_codex' || kind === 'oauth_antigravity' || kind === 'oauth_claude'
                ? '个人订阅账号，支持本机调用、CAT 海外防封出口与本人私有桥接'
                : '本地模型或自定义兼容端点，支持本机调用与本人私有桥接'
        };
    }

    const DEFAULT_CAT_GATEWAY_URL = 'https://token.opendot.pro';
    const CAT_REGION_LABELS = {
        kr: '韩国 (KR)',
        sg: '新加坡 (SG)',
        my: '马来西亚 (MY)',
        us: '美国 (US)',
        jp: '日本 (JP)',
        hk: '香港 (HK)',
        tw: '台湾 (TW)',
        eu: '欧洲 (EU)',
        de: '德国 (DE)',
        uk: '英国 (UK)',
        gb: '英国 (GB)',
        nl: '荷兰 (NL)',
        fr: '法国 (FR)',
        ca: '加拿大 (CA)',
        au: '澳大利亚 (AU)',
    };
    const isEmbeddedDesktop = () => typeof embedded !== 'undefined' && Boolean(embedded);
    const settingsPageName = () => isEmbeddedDesktop() ? '「设置」' : '「网络设置」';

    function formatPlanLabel(plan) {
        const raw = String(plan || '').trim();
        if (!raw) return '';
        const map = { free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team', enterprise: 'Enterprise', edu: 'Edu' };
        return map[raw.toLowerCase()] || (raw.charAt(0).toUpperCase() + raw.slice(1));
    }

    const EGRESS_MODE_DESCRIPTIONS = {
        cat_relay: '经 CAT 平台按区域锁定加密出口，不依赖本机代理 / VPN',
        dedicated_proxy: '为当前账号绑定专属代理地址（如独立住宅 IP 或本地代理端口），绝不读取系统代理',
        inherit_workspace: '自动跟随「设置」中的全局代理或本机系统代理；未开启代理时自动直连（适合海外合规区或已开本机代理）',
        direct: '跳过全局工作区代理与系统代理，此账号始终直连上游接口（适合海外节点或无需代理的端点）',
    };

    function formatCatRegion(region) {
        const key = String(region || '').trim().toLowerCase();
        if (!key) return '';
        return CAT_REGION_LABELS[key] || key.toUpperCase();
    }

    function proxyChipInfo(policy) {
        if (!policy || policy.mode === 'inherit_workspace') return { text: '跟随系统', strict: false };
        if (policy.mode === 'direct') return { text: '强制直连', strict: false };
        if (policy.mode === 'cat_relay') {
            const regionLabel = formatCatRegion(policy.region);
            const host = formatHost(policy.gateway_url);
            const strict = policy.strict_egress_lock !== false;
            const text = regionLabel
                ? ('CAT 托管 · ' + regionLabel)
                : host
                    ? ('CAT 托管 · ' + host)
                    : 'CAT 托管 · 默认区域';
            return { text, strict };
        }
        if (policy.mode === 'dedicated_proxy') {
            const addr = policy.proxy_url || '未配置代理';
            const strict = policy.strict_egress_lock !== false;
            return { text: '自定义代理 · ' + addr + (strict ? ' · 严格锁' : ''), strict };
        }
        return { text: '跟随系统', strict: false };
    }

    function poolHealthInfo(connection) {
        const ph = connection.pool_health;
        if (connection.enabled === false || ph?.status === 'disabled') {
            return { label: '已停用', state: 'disabled', cooldownUntil: null };
        }
        if (ph?.status === 'auth_failed' || ph?.auth_failed) {
            return { label: '需重新授权', state: 'failed', cooldownUntil: null };
        }
        if (ph?.status === 'cooldown' || (ph?.cooldown_until && ph.cooldown_until > Math.floor(Date.now() / 1000))) {
            const nowSec = Math.floor(Date.now() / 1000);
            const until = ph.cooldown_until || (nowSec + Math.max(1, ph.retry_after_secs || 1));
            const rem = Math.max(1, until - nowSec);
            return { label: '冷却中 · ' + rem + 's', state: 'pending', cooldownUntil: until };
        }
        return { label: '健康', state: 'ok', cooldownUntil: null };
    }

    function testStatusMeta(status, ok) {
        const map = {
            healthy: { label: '健康', state: 'ok' },
            proxy_misconfigured: { label: '代理配置无效', state: 'failed' },
            proxy_unreachable: { label: '代理不可达', state: 'failed' },
            auth_expired: { label: '需重新授权', state: 'failed' },
            rate_limited: { label: '命中 429 冷却', state: 'pending' },
            upstream_error: { label: '上游错误', state: 'failed' },
        };
        return map[status] || { label: ok ? '健康' : (status || '检测失败'), state: ok ? 'ok' : 'failed' };
    }

    // Live 1s cooldown countdown tick
    setInterval(() => {
        const badges = list.querySelectorAll('[data-cooldown-until]');
        if (!badges.length) return;
        const nowSec = Math.floor(Date.now() / 1000);
        let expiredAny = false;
        for (const badge of badges) {
            const until = Number(badge.dataset.cooldownUntil);
            if (!Number.isFinite(until)) continue;
            const rem = until - nowSec;
            if (rem > 0) {
                badge.textContent = '冷却中 · ' + rem + 's';
            } else {
                badge.textContent = '可重试';
                badge.dataset.state = 'pending';
                delete badge.dataset.cooldownUntil;
                expiredAny = true;
            }
        }
        if (expiredAny) void refresh?.().catch(() => {});
    }, 1000);

    function node(tag, text) {
        return Object.assign(document.createElement(tag), { textContent: text });
    }

    function button(text, handler, icon) {
        const control = node('button', text);
        control.type = 'button';
        if (icon) window.modelcatVisuals.setIcon(control, icon);
        control.addEventListener('click', handler);
        return control;
    }

    let feedbackTimer;
    function confirmChange(message) {
        clearTimeout(feedbackTimer);
        feedback.textContent = message;
        feedback.hidden = !message;
        feedbackTimer = setTimeout(() => {
            if (feedback.textContent === message) {
                feedback.textContent = '';
                feedback.hidden = true;
            }
        }, 4000);
    }

    async function run(control, output, work) {
        control.disabled = true;
        if (output) output.textContent = '';
        try {
            await work();
        } catch (error) {
            if (output) {
                output.textContent = error.message;
                output.hidden = false;
            }
        } finally {
            control.disabled = false;
        }
    }

    function normalizeSource(next) {
        if (next === 'cat' || next === 'cat_platform') return 'cat_platform';
        if (next === 'codex' || next === 'agy' || next === 'subscription') return 'subscription';
        if (next === 'custom' || next === 'api_key') return 'api_key';
        if (next === 'local') return 'local';
        return 'all';
    }

    function showSource(next, focus = false) {
        const normalized = normalizeSource(next);
        const option = sources.querySelector('input[value="' + normalized + '"]');
        if (option) option.checked = true;
        if (source !== normalized) {
            source = normalized;
            renderConnections();
        }
        if (focus && option) option.focus();
    }
    sources.addEventListener('change', event => showSource(event.target.value, false));

    let openModelList = '';
    function setModelList(btn, open) {
        const panel = document.getElementById(btn.getAttribute('aria-controls'));
        if (!panel) return;
        btn.setAttribute('aria-expanded', String(open));
        const modelBtn = btn.closest('.connection-row')?.querySelector('.connection-models-btn');
        if (modelBtn) modelBtn.setAttribute('aria-expanded', String(open));
        panel.hidden = !open;
        panel.inert = !open;
    }

    function updateModelResults() {
        const byConnection = new Map();
        for (const record of latest) {
            if (!record.source_id || !record.status) continue;
            if (!byConnection.has(record.source_id)) byConnection.set(record.source_id, new Map());
            byConnection.get(record.source_id).set(record.model, record);
        }
        for (const cell of list.querySelectorAll('[data-model-result]')) {
            const record = byConnection.get(cell.closest('.connection-row')?.dataset.id)?.get(cell.dataset.modelResult);
            const phase = record?.status;
            const detail = phase === 'ok' ? '成功' : phase === 'cancelled' ? '已取消' : '失败';
            const value = phase ? '最近 ' + detail + (record.duration_ms == null ? '' : ' · ' + duration(record.duration_ms)) : '暂无调用';
            if (cell.textContent !== value) cell.textContent = value;
        }
    }

    function renderDiagnosticsBox(connectionId) {
        if (testingConnections.has(connectionId)) {
            const box = document.createElement('div');
            box.className = 'connection-diagnostics';
            box.dataset.state = 'pending';
            box.append(node('p', '正在通过该账号出口策略执行定向测试（出口 IP · 令牌 · 首字延迟）…'));
            return box;
        }
        const entry = testResults.get(connectionId);
        if (!entry) return null;

        const box = document.createElement('div');
        box.className = 'connection-diagnostics';
        const head = document.createElement('div');
        head.className = 'diagnostics-head';

        const closeBtn = button('收起', () => {
            testResults.delete(connectionId);
            renderConnections();
        });
        closeBtn.className = 'quiet-button diagnostics-close';

        if (entry.error) {
            box.dataset.state = 'failed';
            const badge = node('span', '测试失败');
            badge.className = 'diagnostics-badge';
            badge.dataset.state = 'failed';
            head.append(badge, closeBtn);
            const errText = node('p', entry.error);
            errText.className = 'diagnostics-error';
            box.append(head, errText);
            return box;
        }

        const r = entry.result;
        const meta = testStatusMeta(r.status, r.ok);
        box.dataset.state = meta.state;

        const badge = node('span', (r.ok ? '测试通过 · ' : '检测异常 · ') + meta.label);
        badge.className = 'diagnostics-badge';
        badge.dataset.state = meta.state;

        const timeLabel = node('small', new Date(entry.at).toLocaleTimeString('zh-CN'));
        timeLabel.className = 'muted';
        head.append(badge, timeLabel, closeBtn);

        const grid = document.createElement('dl');
        grid.className = 'diagnostics-grid';

        const items = [];
        if (r.egress_ip) {
            items.push(['出口 IP', r.egress_ip + (r.proxy_latency_ms != null ? ' (' + duration(r.proxy_latency_ms) + ')' : '')]);
        } else if (r.egress_proxy) {
            items.push(['出口代理', r.egress_proxy + (r.strict_egress_lock ? ' · 严格锁' : '')]);
        } else {
            const modeLabel = r.egress_mode === 'direct'
                ? '强制直连'
                : r.egress_mode === 'cat_relay'
                    ? 'CAT 托管'
                    : r.egress_mode === 'dedicated_proxy'
                        ? '自定义代理'
                        : '跟随系统';
            items.push(['出口模式', modeLabel]);
        }
        items.push(['首字延迟 (TTFT)', r.ttft_ms != null ? duration(r.ttft_ms) : (r.total_ms != null ? duration(r.total_ms) : '—')]);
        items.push(['HTTP 状态', r.http_status != null ? 'HTTP ' + r.http_status + ' · ' + meta.label : meta.label]);
        items.push([
            '冷却状态',
            (r.cooldown_until || r.retry_after_secs)
                ? '命中冷却（剩余 ' + (r.retry_after_secs || Math.max(1, r.cooldown_until - Math.floor(Date.now() / 1000))) + 's）'
                : '未命中冷却'
        ]);
        if (r.model_tested) items.push(['测试模型', r.model_tested]);
        if (r.project) items.push(['托管项目', r.project]);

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

    const CAT_SUMMARY_TTL_MS = 60_000;
    const CAT_SUMMARY_ERROR_BACKOFF_MS = 5_000;
    const CAT_AUTO_REFRESH_COOLDOWN_MS = 20_000;
    const catAccountSummaries = new Map();
    const catLastRefreshAt = new Map();
    const catAutoRefreshing = new Set();
    let catSummarySeq = 0;
    let hasSyncedConnections = false;
    let pendingAutoRefreshOnSync = false;

    function catConnectionSignature(conn) {
        if (!conn) return '';
        return JSON.stringify({
            models: Array.isArray(conn.models) ? conn.models : [],
            base: conn.base || '',
            cat_key_mode: conn.cat_key_mode || '',
            cat_key_masked: conn.cat_key_masked || '',
            enabled: conn.enabled !== false,
        });
    }

    async function autoRefreshCatPlatformConnections({ force = false } = {}) {
        if (!api) return false;
        if (!hasSyncedConnections) {
            pendingAutoRefreshOnSync = true;
            return false;
        }
        const targets = connections.filter(conn => isCatPlatform(conn) && conn.enabled !== false);
        if (!targets.length) return false;

        const now = Date.now();
        let anyChanged = false;
        const tasks = [];

        for (const conn of targets) {
            if (checking.has(conn.id) || catAutoRefreshing.has(conn.id)) continue;
            const lastAt = catLastRefreshAt.get(conn.id) || 0;
            if (!force && lastAt && (now - lastAt) < CAT_AUTO_REFRESH_COOLDOWN_MS) continue;

            const prevSig = catConnectionSignature(conn);
            catAutoRefreshing.add(conn.id);
            tasks.push((async () => {
                try {
                    const updated = await api(
                        '/api/connections/' + conn.id + '/refresh',
                        {},
                        typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined
                    );
                    if (updated && catConnectionSignature(updated) !== prevSig) {
                        anyChanged = true;
                    }
                } catch {
                    // Silent background refresh: never spam error toasts on transient offline/network errors.
                } finally {
                    catLastRefreshAt.set(conn.id, Date.now());
                    catAutoRefreshing.delete(conn.id);
                }
            })());
        }

        if (!tasks.length) return false;
        await Promise.all(tasks);

        if (anyChanged) {
            try {
                await refresh?.();
            } catch {}
            try {
                window.modelcatLauncher?.refresh?.();
            } catch {}
        }
        return anyChanged;
    }

    function formatCatBalanceAmount(amount, currency, includeCodeForUsd = false) {
        const cur = String(currency || 'USD').trim().toUpperCase() || 'USD';
        const val = Number(amount);
        if (!Number.isFinite(val)) return '—';
        const rounded = Math.round(val * 100) / 100;
        const normalized = Object.is(rounded, -0) ? 0 : rounded;
        if (cur === 'USD' && !includeCodeForUsd) {
            return (normalized < 0 ? '-$' : '$') + Math.abs(normalized).toLocaleString('en-US', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
            });
        }
        return normalized.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
        }) + ' ' + cur;
    }

    function resolveEffectiveCatBalance(summary) {
        const balanceUsd = typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
            ? summary.balance_usd
            : null;
        const remainingUsd = typeof summary?.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
            ? summary.remaining_usd
            : null;
        if (balanceUsd !== null && remainingUsd !== null) {
            return Math.min(balanceUsd, remainingUsd);
        }
        return balanceUsd !== null ? balanceUsd : remainingUsd;
    }

    function resolveCatPortalBase(rawBase = '') {
        return safeHttpOrigin(
            rawBase || catRelayConfig?.effective_gateway_url || catRelayConfig?.gateway_url,
            DEFAULT_CAT_GATEWAY_URL
        );
    }

    function populateCatSummaryPills(container, summary) {
        if (!container) return;
        container.replaceChildren();
        if (!summary || !summary.configured) return;

        const connId = container.dataset.catSummaryId || '';
        const conn = connId ? connections.find(c => c.id === connId) : null;
        const gatewayBase = resolveCatPortalBase(summary.gateway_url || conn?.base || '');

        if (summary.balance_ok) {
            const balanceUsd = typeof summary.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                ? summary.balance_usd
                : null;
            const remainingUsd = typeof summary.remaining_usd === 'number' && Number.isFinite(summary.remaining_usd)
                ? summary.remaining_usd
                : null;
            const eff = resolveEffectiveCatBalance(summary);
            const currency = String(summary.currency || 'USD').trim() || 'USD';
            if (eff !== null) {
                const pill = node('span', '余额 ' + formatCatBalanceAmount(eff, currency, false));
                pill.className = 'cat-summary-pill';
                pill.dataset.kind = 'balance';
                pill.title = (balanceUsd !== null && remainingUsd !== null && remainingUsd < balanceUsd - 0.005)
                    ? ('CAT 可用额度：' + formatCatBalanceAmount(eff, currency, true)
                        + '（账户余额 ' + formatCatBalanceAmount(balanceUsd, currency, true)
                        + ' · 当前 Key 限额 ' + formatCatBalanceAmount(remainingUsd, currency, true) + '）')
                    : ('CAT 账户可用余额：' + formatCatBalanceAmount(eff, currency, true));
                container.append(pill);
            } else if (summary.unlimited) {
                const pill = node('span', '不限额');
                pill.className = 'cat-summary-pill';
                pill.dataset.kind = 'balance';
                pill.title = 'CAT 账户当前不限额';
                container.append(pill);
            }
        }

        if (summary.preferences_ok && typeof summary.allow_paid_fallback === 'boolean') {
            const allowPaid = summary.allow_paid_fallback;
            const pill = node('span', allowPaid ? '按量计费' : '仅自有模型');
            pill.className = 'cat-summary-pill';
            pill.dataset.kind = allowPaid ? 'fallback-paid' : 'fallback-safe';
            pill.title = allowPaid
                ? '当前允许使用 CAT 平台算力并按实际用量从余额扣费（可在 CAT 控制台「个人信息」中关闭）'
                : '当前仅使用自有私有模型，不会从 CAT 余额扣费（可在 CAT 控制台「个人信息」中开启）';
            container.append(pill);
            if (!allowPaid) {
                const optinLink = document.createElement('a');
                optinLink.className = 'cat-summary-link';
                optinLink.href = gatewayBase + '/market?view=account&tab=profile';
                optinLink.target = '_blank';
                optinLink.rel = 'noopener noreferrer';
                optinLink.textContent = '开启按量计费 ↗';
                optinLink.title = '前往 CAT 控制台「个人中心 → 个人信息」开启按量计费';
                optinLink.addEventListener('click', event => event.stopPropagation());
                container.append(optinLink);
            }
        }
    }

    function clearRenderedCatSummaryPills(connectionId = '') {
        const selector = connectionId
            ? '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]'
            : '.cat-summary-pills';
        for (const el of list.querySelectorAll(selector)) {
            el.replaceChildren();
        }
    }

    function updateRenderedCatSummaryPills(connectionId) {
        const entry = catAccountSummaries.get(connectionId);
        const selector = '.cat-summary-pills[data-cat-summary-id="' + CSS.escape(connectionId) + '"]';
        for (const el of list.querySelectorAll(selector)) {
            populateCatSummaryPills(el, entry?.data || null);
        }
    }

    async function ensureCatAccountSummary(connectionId, force = false) {
        if (!api || !connectionId) return null;
        const conn = connections.find(c => c.id === connectionId);
        if (conn && conn.enabled === false) {
            catAccountSummaries.delete(connectionId);
            clearRenderedCatSummaryPills(connectionId);
            return null;
        }
        const prev = catAccountSummaries.get(connectionId);
        if (!force && prev && (prev.pending || Date.now() < prev.expiresAt)) {
            return prev.data || null;
        }
        const seq = ++catSummarySeq;
        catAccountSummaries.set(connectionId, {
            data: force ? null : (prev?.data || null),
            expiresAt: prev?.expiresAt || 0,
            pending: true,
            seq,
        });
        if (force) clearRenderedCatSummaryPills(connectionId);
        try {
            const data = await api('/api/cat-platform/account-summary?connection_id=' + encodeURIComponent(connectionId));
            const cur = catAccountSummaries.get(connectionId);
            if (!cur || cur.seq !== seq) return data;
            const latestConn = connections.find(c => c.id === connectionId);
            if (latestConn && latestConn.enabled === false) {
                catAccountSummaries.delete(connectionId);
                clearRenderedCatSummaryPills(connectionId);
                return null;
            }
            catAccountSummaries.set(connectionId, {
                data,
                expiresAt: Date.now() + CAT_SUMMARY_TTL_MS,
                pending: false,
                seq,
            });
            updateRenderedCatSummaryPills(connectionId);
            if (data?.models_synced) {
                if (latestConn && isCatPlatform(latestConn) && latestConn.cat_key_mode !== 'override') {
                    catLastRefreshAt.set(connectionId, Date.now());
                }
                void refresh?.().catch(() => {});
            }
            return data;
        } catch {
            const cur = catAccountSummaries.get(connectionId);
            if (cur && cur.seq === seq) {
                catAccountSummaries.set(connectionId, {
                    data: null,
                    expiresAt: Date.now() + CAT_SUMMARY_ERROR_BACKOFF_MS,
                    pending: false,
                    seq,
                });
                clearRenderedCatSummaryPills(connectionId);
            }
            return null;
        }
    }

    async function runConnectionTest(connection, control) {
        if (testingConnections.has(connection.id)) return;
        testingConnections.add(connection.id);
        renderConnections();
        try {
            const result = await api('/api/connections/' + connection.id + '/test', {});
            testResults.set(connection.id, { result, at: Date.now() });
            if (result.ok) {
                confirmChange(connection.label + ' 测试通过' + (result.ttft_ms != null ? ' · TTFT ' + duration(result.ttft_ms) : ''));
            }
            if (isCatPlatform(connection) && connection.enabled !== false) {
                void ensureCatAccountSummary(connection.id, true);
            }
        } catch (error) {
            testResults.set(connection.id, { error: error.message, at: Date.now() });
        } finally {
            testingConnections.delete(connection.id);
            renderConnections();
            void refresh().catch(() => {});
            if (control?.isConnected) control.focus({ preventScroll: true });
        }
    }

    const toolbarActionMeta = {
        all: { label: '添加连接', icon: 'plus', category: 'picker' },
        cat_platform: { label: '添加 CAT 平台', icon: 'plus', category: 'cat_platform' },
        subscription: { label: '添加订阅账号', icon: 'plus', category: 'picker:oauth' },
        api_key: { label: '添加 API Key', icon: 'plus', category: 'picker:api_key' },
        local: { label: '添加本地模型', icon: 'plus', category: 'ollama' },
    };

    function updateToolbarAction() {
        if (!addConnectionBtn) return;
        const meta = toolbarActionMeta[source] || toolbarActionMeta.all;
        addConnectionBtn.textContent = meta.label;
        window.modelcatVisuals.setIcon(addConnectionBtn, meta.icon);
    }

    function updateFilterCounts() {
        const catCount = connections.filter(isCatPlatform).length;
        const subscriptionCount = connections.filter(isSubscription).length;
        const apiKeyCount = connections.filter(isApiKey).length;
        const localCount = connections.filter(isLocalOllama).length;
        const allEl = byId('filter-count-all');
        const catEl = byId('filter-count-cat_platform');
        const subscriptionEl = byId('filter-count-subscription');
        const apiKeyEl = byId('filter-count-api_key');
        const localEl = byId('filter-count-local');
        if (allEl) allEl.textContent = String(connections.length);
        if (catEl) catEl.textContent = String(catCount);
        if (subscriptionEl) subscriptionEl.textContent = String(subscriptionCount);
        if (apiKeyEl) apiKeyEl.textContent = String(apiKeyCount);
        if (localEl) localEl.textContent = String(localCount);
    }

    function renderConnections() {
        updateFilterCounts();
        updateToolbarAction();
        const visible = source === 'all'
            ? connections
            : source === 'cat_platform'
                ? connections.filter(isCatPlatform)
                : source === 'subscription'
                    ? connections.filter(isSubscription)
                    : source === 'api_key'
                        ? connections.filter(isApiKey)
                        : connections.filter(isLocalOllama);

        if (!visible.length) {
            const card = document.createElement('div');
            card.id = 'connections-empty';
            card.className = 'connection-empty-card';
            const title = node('h3', source === 'cat_platform'
                ? '暂无 CAT 平台连接'
                : source === 'subscription'
                    ? '暂无订阅账号'
                    : source === 'api_key'
                        ? '暂无 API Key 连接'
                        : source === 'local'
                            ? '暂无本地模型'
                            : '尚未添加模型连接');
            const desc = node('p', source === 'cat_platform'
                ? '复用全局 CAT API Key，接入平台在售模型与远程私有模型。'
                : source === 'subscription'
                    ? '支持 Codex / Claude / AGY 官方订阅登录，支持 AI 防封专线与多号轮换。'
                    : source === 'api_key'
                        ? '接入 OpenAI / Anthropic / Google 官方端点，或自定义兼容接口。'
                        : source === 'local'
                            ? '接入本机或局域网 Ollama / LM Studio / vLLM，自动发现模型供本机自用。'
                            : '连接 CAT 平台、订阅账号、API Key 或本地模型后，即可在「启动器」一键使用。');
            const actions = document.createElement('div');
            actions.className = 'controls';
            if (source === 'all') {
                const catBtn = button('CAT 平台', () => openAdd('cat_platform', catBtn), 'gateway');
                catBtn.className = 'primary';
                const oauthBtn = button('订阅账号登录', () => openTypePicker(oauthBtn, 'oauth'), 'shield');
                const apiKeyBtn = button('API Key 接入', () => openTypePicker(apiKeyBtn, 'api_key'), 'key');
                const ollamaBtn = button('本地模型', () => openAdd('ollama', ollamaBtn), 'chip');
                actions.append(catBtn, oauthBtn, apiKeyBtn, ollamaBtn);
            } else if (source === 'cat_platform') {
                const btn = button('添加 CAT 平台', () => openAdd('cat_platform', btn), 'gateway');
                btn.className = 'primary';
                actions.append(btn);
            } else if (source === 'subscription') {
                const btn = button('订阅账号登录', () => openTypePicker(btn, 'oauth'), 'shield');
                btn.className = 'primary';
                actions.append(btn);
            } else if (source === 'api_key') {
                const btn = button('API Key 接入', () => openTypePicker(btn, 'api_key'), 'key');
                btn.className = 'primary';
                actions.append(btn);
            } else if (source === 'local') {
                const btn = button('添加本地模型', () => openAdd('ollama', btn), 'chip');
                btn.className = 'primary';
                actions.append(btn);
            }
            card.append(title, desc, actions);
            list.replaceChildren(card);
            return;
        }

        const isRedundantKind = (label, badge) => {
            const a = String(label || '').trim().toLowerCase();
            const b = String(badge || '').trim().toLowerCase();
            if (!a || !b) return true;
            return a === b || a.includes(b);
        };
        const appendMeta = (container, text, opts = {}) => {
            if (!text) return null;
            const el = node('span', text);
            el.className = 'connection-meta-item';
            if (opts.mono) el.dataset.mono = 'true';
            if (opts.strict) el.dataset.lock = 'strict';
            if (opts.title) el.title = opts.title;
            container.append(el);
            return el;
        };

        const hasOauthAction = visible.some(c => Boolean(c.oauth || isClaudeOauth(c)));
        const rows = document.createDocumentFragment();
        for (const connection of visible) {
            const proto = protocolInfo(connection);
            const ph = poolHealthInfo(connection);
            const isChecking = checking.has(connection.id);
            const isTesting = testingConnections.has(connection.id);

            const row = document.createElement('article');
            row.className = 'connection-row';
            row.dataset.id = connection.id;

            const header = document.createElement('div');
            header.className = 'connection-head';

            const main = document.createElement('div');
            main.className = 'connection-main';

            const summary = node('button', '');
            summary.type = 'button';
            summary.className = 'connection-heading';

            const dotWrap = document.createElement('span');
            dotWrap.className = 'connection-dot-wrap';
            const dot = document.createElement('span');
            dot.className = 'status-dot';
            dot.dataset.state = isChecking ? 'pending' : ph.state;
            dotWrap.append(dot);

            const identity = document.createElement('span');
            identity.className = 'connection-identity';

            const caption = document.createElement('span');
            caption.className = 'connection-caption';

            const bridgeActive = !isCatPlatform(connection)
                && connection.enabled !== false
                && Boolean(connection.private_bridge_enabled)
                && connection.private_bridge_eligible !== false;

            const health = node('span', isChecking ? '检测中…' : ph.label);
            health.className = 'connection-health';
            health.dataset.state = isChecking ? 'pending' : ph.state;
            if (ph.cooldownUntil && !isChecking) {
                health.dataset.cooldownUntil = String(ph.cooldownUntil);
                health.title = '冷却至 ' + formatTimestamp(ph.cooldownUntil);
            }

            caption.append(node('strong', connection.label));
            if (!isRedundantKind(connection.label, proto.badge)) {
                const kindText = node('span', proto.badge);
                kindText.className = 'connection-kind';
                caption.append(kindText);
            }
            caption.append(health);

            // Clean muted metadata line separated by middle dots (no boxed pill soup)
            const metaRow = document.createElement('div');
            metaRow.className = 'connection-meta-line';

            if (isCatPlatform(connection)) {
                const host = formatHost(connection.base);
                const keyTooltip = connection.cat_key_mode === 'override'
                    ? ('独立买家 Key' + (connection.cat_key_masked ? ' · ' + connection.cat_key_masked : ''))
                    : ('复用全局 Key' + (connection.cat_key_masked ? ' · ' + connection.cat_key_masked : ''));
                if (host) appendMeta(metaRow, host, { mono: true, title: keyTooltip });
                if (connection.cat_key_mode === 'override') {
                    appendMeta(metaRow, '独立 Key', { title: keyTooltip });
                }
                const summaryPills = document.createElement('span');
                summaryPills.className = 'cat-summary-pills';
                summaryPills.dataset.catSummaryId = connection.id;
                if (connection.enabled === false) {
                    catAccountSummaries.delete(connection.id);
                } else {
                    populateCatSummaryPills(summaryPills, catAccountSummaries.get(connection.id)?.data);
                    void ensureCatAccountSummary(connection.id, false);
                }
                metaRow.append(summaryPills);
            } else if (isAntigravity(connection)) {
                if (connection.antigravity_meta?.email) {
                    appendMeta(metaRow, connection.antigravity_meta.email);
                }
                if (connection.antigravity_meta?.project) {
                    appendMeta(metaRow, connection.antigravity_meta.project, { mono: true });
                }
            } else if (isClaudeOauth(connection)) {
                if (connection.claude_meta?.email) {
                    appendMeta(metaRow, connection.claude_meta.email);
                }
            } else if (isCodexOauth(connection)) {
                const planLabel = formatPlanLabel(connection.plan);
                if (planLabel) {
                    appendMeta(metaRow, planLabel);
                }
            } else {
                const host = formatHost(connection.base);
                if (host) appendMeta(metaRow, host, { mono: true });
            }

            if (connection.protocol !== 'ollama' && !isCatPlatform(connection)) {
                const proxy = proxyChipInfo(connection.network_policy);
                appendMeta(metaRow, proxy.text, { strict: proxy.strict });
            }

            const displayModels = visibleConnectionModels(connection);
            const modelCount = isCatPlatform(connection)
                ? displayModels.length
                : (connection.models?.length || 0);
            const modelCountLabel = modelCount + ' 模型';

            if (bridgeActive) {
                const privateModels = privateBridgeModelNames(connection);
                if (privateModels.length > 0) {
                    const primary = privateModels[0];
                    const extra = privateModels.length - 1;
                    const defaultLabel = '复制 ' + primary;
                    let copyResetTimer = 0;
                    const copyPill = node('button', '');
                    copyPill.type = 'button';
                    copyPill.className = 'meta-chip-private-copy';
                    const copyText = node('span', defaultLabel);
                    copyText.className = 'meta-chip-copy-text';
                    copyPill.append(copyText);
                    window.modelcatVisuals.setIcon(copyPill, 'copy');
                    copyPill.title = extra > 0
                        ? ('点击复制私有调用名 ' + primary + '\n全部私有模型（' + privateModels.length + ' 个）：\n' + privateModels.join('\n'))
                        : ('点击复制私有调用名 ' + primary);
                    copyPill.setAttribute('aria-label', '复制私有模型名 ' + primary);
                    copyPill.addEventListener('click', async event => {
                        event.stopPropagation();
                        const copied = await copyTextWithFallback(primary);
                        if (copied) {
                            clearTimeout(copyResetTimer);
                            copyPill.dataset.copied = 'true';
                            copyText.textContent = '已复制 ' + primary;
                            window.modelcatVisuals.setIcon(copyPill, 'check');
                            confirmChange('已复制私有模型名 ' + primary);
                            copyResetTimer = setTimeout(() => {
                                if (!copyPill.isConnected) return;
                                delete copyPill.dataset.copied;
                                copyText.textContent = defaultLabel;
                                window.modelcatVisuals.setIcon(copyPill, 'copy');
                            }, 2000);
                        } else {
                            confirmChange('复制失败，请手动复制 ' + primary);
                        }
                    });
                    metaRow.append(copyPill);
                }
            }

            const panel = document.createElement('div');
            panel.className = 'connection-reveal';
            panel.id = 'connection-models-' + connection.id;
            panel.hidden = openModelList !== connection.id;
            panel.inert = panel.hidden;
            summary.setAttribute('aria-controls', panel.id);
            summary.setAttribute('aria-expanded', String(!panel.hidden));
            summary.onclick = () => {
                const open = summary.getAttribute('aria-expanded') !== 'true';
                const prev = rowSummary(openModelList);
                if (prev && prev !== summary) setModelList(prev, false);
                openModelList = open ? connection.id : '';
                setModelList(summary, open);
            };

            const modelBtn = node('button', '');
            modelBtn.type = 'button';
            modelBtn.className = 'connection-models-btn';
            modelBtn.setAttribute('aria-controls', panel.id);
            modelBtn.setAttribute('aria-expanded', String(!panel.hidden));
            modelBtn.append(
                Object.assign(node('span', modelCountLabel), { className: 'connection-models-count' }),
                Object.assign(node('span', '▾'), { className: 'connection-models-caret', ariaHidden: 'true' })
            );
            modelBtn.onclick = () => summary.click();

            identity.append(caption);
            summary.append(dotWrap, identity);
            const titleRow = document.createElement('div');
            titleRow.className = 'connection-title-row';
            titleRow.append(summary, modelBtn);
            main.append(titleRow, metaRow);

            const toolbar = document.createElement('div');
            toolbar.className = 'connection-toolbar';

            if (!isCatPlatform(connection)) {
                const bridgeEligible = connection.private_bridge_eligible !== false;
                const bridgeOn = Boolean(connection.private_bridge_enabled) && bridgeEligible;
                const bridgeBtn = button(
                    bridgeOn ? '私有桥接 · 已开' : (bridgeEligible ? '私有桥接' : '私有桥接 · 受限'),
                    () => run(bridgeBtn, feedback, async () => {
                        if (!api?.put) throw new Error('当前客户端不支持私有桥接切换');
                        const nextEnabled = !bridgeOn;
                        await api.put('/api/connections/' + connection.id + '/private-bridge', { enabled: nextEnabled });
                        await refresh();
                        onCatRelayConfigChangedCb?.({ kind: 'bridge' });
                        confirmChange(
                            connection.label + (nextEnabled
                                ? ' 已开启私有桥接（独占通道）'
                                : ' 已关闭私有桥接')
                        );
                    }),
                    'link'
                );
                bridgeBtn.className = 'private-bridge-toggle';
                bridgeBtn.setAttribute('aria-pressed', String(bridgeOn));
                if (!bridgeEligible && !bridgeOn) {
                    bridgeBtn.disabled = true;
                    bridgeBtn.title = connection.private_bridge_ineligible_reason
                        || '此连接指向防回环受限地址，禁止开启私有桥接';
                } else {
                    bridgeBtn.title = '私有桥接（独占通道）：允许通过你的专属端点跨端自用（$0 Token）';
                }
                toolbar.append(bridgeBtn);
            }

            const testBtn = button(isTesting ? '测试中…' : '测试', () => {
                void runConnectionTest(connection, testBtn);
            });
            testBtn.disabled = isTesting;
            testBtn.className = 'connection-test-btn';

            const editBtn = button('编辑', () => openForm(connection, editBtn));
            editBtn.className = 'connection-edit-btn';

            const checkBtn = button('', () => run(checkBtn, feedback, async () => {
                checking.add(connection.id);
                renderConnections();
                try {
                    await api('/api/connections/' + connection.id + '/check', {});
                    if (isCatPlatform(connection)) {
                        catLastRefreshAt.set(connection.id, Date.now());
                    }
                    if (isCatPlatform(connection) && connection.enabled !== false) {
                        void ensureCatAccountSummary(connection.id, true);
                    }
                    await refresh();
                    confirmChange(connection.label + ' 模型列表已刷新');
                } finally {
                    checking.delete(connection.id);
                    renderConnections();
                }
            }), 'refresh');
            checkBtn.className = 'icon-action';
            checkBtn.title = '刷新模型列表';
            checkBtn.setAttribute('aria-label', '刷新模型列表');
            checkBtn.disabled = isChecking;

            const removeBtn = button('', () => {
                const dialog = byId('remove-connection');
                byId('remove-description').textContent = '将移除「' + connection.label + '」及其保存在本机凭据库中的凭据。';
                dialog.returnValue = '';
                dialog.onclose = () => {
                    if (dialog.returnValue !== 'remove') return;
                    void run(removeBtn, feedback, async () => {
                        await api('/api/connections/' + connection.id + '/remove', {});
                        testResults.delete(connection.id);
                        catSummarySeq++;
                        catAccountSummaries.delete(connection.id);
                        catLastRefreshAt.delete(connection.id);
                        catAutoRefreshing.delete(connection.id);
                        clearRenderedCatSummaryPills(connection.id);
                        await refresh();
                        confirmChange('已移除 ' + connection.label);
                    });
                };
                dialog.showModal();
                dialog.querySelector('button[value="cancel"]')?.focus();
            }, 'trash');
            removeBtn.className = 'icon-action remove-action';
            removeBtn.title = '移除账号';
            removeBtn.setAttribute('aria-label', '移除账号');

            if (isClaudeOauth(connection)) {
                const reauthBtn = button('', () => {
                    openForm(connection, reauthBtn);
                    if (!claudeAttempt) void authorizeClaude(true);
                }, 'key');
                reauthBtn.className = 'icon-action';
                reauthBtn.title = '重新授权';
                reauthBtn.setAttribute('aria-label', '重新授权');
                toolbar.append(testBtn, editBtn, checkBtn, reauthBtn, removeBtn);
            } else if (connection.oauth) {
                const renewBtn = button('', () => run(renewBtn, feedback, async () => {
                    await api('/api/connections/' + connection.id + '/refresh', {});
                    await refresh();
                    confirmChange(connection.label + ' 令牌已刷新');
                }), 'key');
                renewBtn.className = 'icon-action';
                renewBtn.title = '刷新 OAuth 令牌';
                renewBtn.setAttribute('aria-label', '刷新 OAuth 令牌');
                toolbar.append(testBtn, editBtn, checkBtn, renewBtn, removeBtn);
            } else if (hasOauthAction) {
                const spacer = document.createElement('span');
                spacer.className = 'icon-action-spacer';
                spacer.setAttribute('aria-hidden', 'true');
                toolbar.append(testBtn, editBtn, checkBtn, spacer, removeBtn);
            } else {
                toolbar.append(testBtn, editBtn, checkBtn, removeBtn);
            }

            header.append(main, toolbar);

            const diagBox = renderDiagnosticsBox(connection.id);

            const content = document.createElement('div');
            content.className = 'connection-expanded';
            const titleEl = node('h4', '可用模型');
            titleEl.className = 'model-list-title';
            content.append(titleEl);
            const createModelEntry = model => {
                const entry = document.createElement('li');
                const info = document.createElement('span');
                info.className = 'model-entry';
                const mainGroup = document.createElement('span');
                mainGroup.className = 'model-entry-main';
                const mName = node('span', displayModelName(connection, model));
                mName.className = 'model-entry-name';
                mainGroup.append(mName);
                if (isCatPlatform(connection)) {
                    const badges = document.createElement('span');
                    badges.className = 'cat-model-badges';
                    const onlinePill = node('span', '在线');
                    onlinePill.className = 'cat-model-badge';
                    onlinePill.dataset.kind = 'online';
                    const priceTag = formatCatModelPriceTag(model);
                    const pricePill = node('span', priceTag.text);
                    pricePill.className = 'cat-model-badge';
                    pricePill.dataset.kind = priceTag.kind;
                    const wirePill = node('span', formatCatWireLabel(model.wire));
                    wirePill.className = 'cat-model-badge';
                    badges.append(onlinePill, pricePill, wirePill);
                    mainGroup.append(badges);
                }
                const mRes = node('small', '');
                mRes.className = 'model-entry-status';
                mRes.dataset.modelResult = model.name;
                info.append(mainGroup, mRes);
                const useModel = button('调试', () => openModelTest(model.id, useModel), 'play');
                useModel.className = 'model-try';
                useModel.dataset.model = model.id;
                if (connection.enabled === false) {
                    useModel.disabled = true;
                    useModel.title = '请先启用此连接';
                }
                entry.append(info, useModel);
                return entry;
            };

            if (isCatPlatform(connection)) {
                const onlineModels = displayModels;
                if (onlineModels.length === 0) {
                    const emptyNote = document.createElement('div');
                    emptyNote.className = 'cat-models-empty-note';
                    const emptyText = node('span', '当前暂无可用的平台模型（平台暂无卖家在售，且未绑定远程私有模型）');
                    const gateway = safeHttpOrigin(
                        connection.base || catRelayConfig?.effective_gateway_url,
                        DEFAULT_CAT_GATEWAY_URL
                    );
                    const consoleLink = node('a', '前往 CAT 控制台查看 ↗');
                    consoleLink.className = 'cat-console-link';
                    consoleLink.href = gateway + '/market?view=buyer&tab=usage';
                    consoleLink.target = '_blank';
                    consoleLink.rel = 'noopener noreferrer';
                    emptyNote.append(emptyText, consoleLink);
                    content.append(emptyNote);
                } else {
                    const modelsList = document.createElement('ul');
                    modelsList.className = 'connection-models-list';
                    for (const model of onlineModels) {
                        modelsList.append(createModelEntry(model));
                    }
                    content.append(modelsList);
                }
            } else {
                const modelsList = document.createElement('ul');
                modelsList.className = 'connection-models-list';
                for (const model of connection.models || []) {
                    modelsList.append(createModelEntry(model));
                }
                content.append(modelsList);
            }
            panel.append(content);

            if (diagBox) row.append(header, diagBox, panel);
            else row.append(header, panel);
            rows.append(row);
        }

        list.replaceChildren(rows);
        updateModelResults();
    }

    function rowSummary(id) {
        if (!id) return null;
        return list.querySelector('[data-id="' + CSS.escape(id) + '"] .connection-heading');
    }

    // =========================================================================
    // SLIDE-OVER DRAWER (ADD / EDIT)
    // =========================================================================
    const authSelect = byId('connection-auth');
    const officialApiProviderGroup = byId('official-api-provider-group');
    const officialApiProviderSegmented = byId('official-api-provider-segmented');
    const officialApiProviderHint = byId('official-api-provider-hint');
    const OFFICIAL_API_PRESETS = {
        openai: {
            provider: 'openai',
            auth: 'key',
            protocol: 'responses',
            base: 'https://api.openai.com/v1',
            defaultLabel: 'OpenAI 官方 API',
            keyPlaceholder: 'sk-...',
            hint: 'OpenAI 官方 Responses 端点（https://api.openai.com/v1），接入后支持本机自用与本人私有桥接。',
        },
        anthropic: {
            provider: 'anthropic',
            auth: 'key',
            protocol: 'messages',
            base: 'https://api.anthropic.com/v1',
            defaultLabel: 'Anthropic 官方 API',
            keyPlaceholder: 'sk-ant-...',
            hint: 'Anthropic 官方 Messages 端点（https://api.anthropic.com/v1），接入后支持本机自用与本人私有桥接。',
        },
        gemini: {
            provider: 'gemini',
            auth: 'gemini_api_key',
            protocol: 'gemini_api_key',
            base: 'https://generativelanguage.googleapis.com',
            defaultLabel: 'Gemini 官方 API',
            keyPlaceholder: 'AIza...',
            hint: 'Google Gemini 官方端点（https://generativelanguage.googleapis.com），接入后支持本机自用与本人私有桥接。',
        },
    };
    const OFFICIAL_API_DEFAULT_LABELS = new Set(Object.values(OFFICIAL_API_PRESETS).map(p => p.defaultLabel));
    let drawerOfficialProvider = 'openai';
    let savingConnection = false;

    async function copyTextWithFallback(text) {
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch {
                // Fall back to execCommand copy below.
            }
        }
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.left = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        try {
            ta.focus();
            ta.select();
            return Boolean(document.execCommand?.('copy'));
        } catch {
            return false;
        } finally {
            ta.remove();
        }
    }
    const agyAuthGroup = byId('agy-auth-group');
    const agyAuthSegmented = byId('agy-auth-segmented');
    const catKeyModeGroup = byId('cat-key-mode-group');
    const catKeyModeSegmented = byId('cat-key-mode-segmented');
    const catKeyModeHint = byId('cat-key-mode-hint');
    let drawerCatKeyMode = 'global';
    const submitConnection = form.querySelector('button[type="submit"]');
    const reauthorize = byId('connection-reauthorize');
    const networkPolicyBox = byId('connection-network-policy');
    const policyCompactBar = byId('policy-compact-bar');
    const policyCompactSummary = byId('policy-compact-summary');
    const policyCompactToggle = byId('policy-compact-toggle');
    const policyCardBody = byId('policy-card-body');
    const policyCollapseBtn = byId('policy-collapse-btn');
    const egressSegmented = byId('egress-mode-segmented');
    const egressModeDesc = byId('egress-mode-desc');
    const egressModeSelect = byId('connection-egress-mode');
    const catRelayFields = byId('connection-cat-relay-fields');
    const drawerCatStatusBar = byId('drawer-cat-status-bar');
    const drawerCatStatusText = byId('drawer-cat-status-text');
    const drawerCatStatusBadge = byId('drawer-cat-status-badge');
    const drawerCatQuickToggle = byId('drawer-cat-quick-toggle');
    const drawerCatRefreshBtn = byId('drawer-cat-refresh-regions');
    const drawerCatOpenSettingsBtn = byId('drawer-cat-open-settings');
    const drawerCatQuickConfig = byId('drawer-cat-quick-config');
    const drawerCatQuickGateway = byId('drawer-cat-quick-gateway');
    const drawerCatQuickKey = byId('drawer-cat-quick-key');
    const drawerCatQuickKeyToggle = byId('drawer-cat-quick-key-toggle');
    const drawerCatQuickSave = byId('drawer-cat-quick-save');
    const drawerCatQuickFeedback = byId('drawer-cat-quick-feedback');
    const catRegionSelect = byId('connection-cat-region');
    const catRegionHint = byId('connection-cat-region-hint');
    const proxyUrlField = byId('connection-proxy-url-field');
    const proxyUrlInput = byId('connection-proxy-url');
    const strictLockRow = byId('connection-strict-lock-row');
    const strictLockInput = byId('connection-strict-lock');
    const ipProbeInput = byId('connection-ip-probe');
    const policyAdvancedDetails = byId('policy-advanced-details');
    const enabledRow = byId('connection-enabled-row');
    const enabledInput = byId('connection-enabled');
    const agySection = byId('connection-antigravity');
    const agyMetaBox = byId('antigravity-saved-meta');
    const agySecretHint = byId('antigravity-secret-hint');
    const agyPendingBox = byId('connection-antigravity-pending');
    const agyFlowHint = byId('agy-flow-hint');
    const agyOpenBrowser = byId('agy-open-browser');
    const agyCopyUrl = byId('agy-copy-url');
    const agyManualToggle = byId('agy-manual-toggle');
    const agyCancelAuth = byId('agy-cancel-auth');
    const agyCallbackInput = byId('agy-callback');
    const agySubmitCallback = byId('agy-submit-callback');
    const agySwitchGemini = byId('antigravity-switch-gemini');
    const codexPendingBox = byId('connection-device-pending');
    const codexManualToggle = byId('codex-manual-toggle');
    const codexCancelAuth = byId('codex-cancel-auth');
    const codexCopyCode = byId('codex-copy-code');
    const claudeSection = byId('connection-claude');
    const claudeMetaBox = byId('claude-saved-meta');
    const claudePendingBox = byId('connection-claude-pending');
    const claudeWaitStatus = byId('claude-wait-status');
    const claudeFlowHint = byId('claude-flow-hint');
    const claudeCopyUrl = byId('claude-copy-url');
    const claudeOpenBrowser = byId('claude-open-browser');
    const claudeCodeInput = byId('claude-code-input');
    const claudeCodeToggle = byId('claude-code-toggle');
    const claudeCancelAuth = byId('claude-cancel-auth');
    const claudeCompleteAuth = byId('claude-complete-auth');

    let deviceAttempt = null;
    let antigravityAttempt = null;
    let claudeAttempt = null;
    let openCatRelaySettingsCb = null;
    let onCatRelayConfigChangedCb = null;

    // Live global CAT relay config & discovered regions state
    let catRelayConfig = null;
    let catRelayRegions = null;
    let catRelayLoading = false;
    let catRelayLoadSeq = 0;
    let catRelayLoaded = false;
    let drawerSavedCatRegion = '';
    let drawerSavedCatGatewayUrl = '';
    let drawerSavedCatAccountSlot = '';
    let drawerSavedStrictLock = null;
    let drawerSavedEgressMode = '';
    let drawerUserPickedRegion = '';
    let editingHasLegacyCatKey = false;
    let drawerCatQuickOpen = false;
    let policyUserExpanded = false;
    let egressModeUserTouched = false;
    let catRelayPrefetched = false;

    function syncPolicyCompactState() {
        if (!policyCompactBar || !policyCardBody || !networkPolicyBox) return;
        const mode = egressModeSelect.value;
        const selectedRegionId = catRegionSelect.value.trim().toLowerCase();
        const regionLabel = selectedRegionId ? formatCatRegion(selectedRegionId) : '';
        const canCollapse = !editing
            && !networkPolicyBox.hidden
            && mode === 'cat_relay'
            && Boolean(catRelayConfig?.ready)
            && Boolean(catRelayRegions?.ok)
            && Boolean(selectedRegionId)
            && !drawerCatQuickOpen;
        if (policyCompactSummary) {
            policyCompactSummary.textContent = '网络出口 · CAT 托管' + (regionLabel ? (' · ' + regionLabel) : '');
        }
        const collapsed = canCollapse && !policyUserExpanded;
        policyCompactBar.hidden = !collapsed;
        policyCardBody.hidden = collapsed;
        if (policyCompactToggle) policyCompactToggle.setAttribute('aria-expanded', String(!collapsed));
        if (policyCollapseBtn) policyCollapseBtn.hidden = !canCollapse;
        if (collapsed) networkPolicyBox.dataset.compact = 'true';
        else delete networkPolicyBox.dataset.compact;
    }

    policyCompactToggle?.addEventListener('click', () => {
        policyUserExpanded = true;
        syncPolicyCompactState();
    });
    policyCollapseBtn?.addEventListener('click', () => {
        policyUserExpanded = false;
        syncPolicyCompactState();
    });

    function defaultEgressModeForOAuthAccount() {
        return catRelayConfig?.ready ? 'cat_relay' : 'inherit_workspace';
    }

    async function prefetchCatRelayReady(upgradeAddForm = false) {
        if (!api) return;
        try {
            const cfg = await api('/api/cat-relay/config');
            catRelayConfig = cfg;
            catRelayPrefetched = true;
            if (
                upgradeAddForm
                && !editing
                && wizard.open
                && (drawerCategory === 'agy' || drawerCategory === 'codex' || drawerCategory === 'claude')
                && !egressModeUserTouched
                && cfg?.ready
                && egressModeSelect.value === 'inherit_workspace'
            ) {
                setEgressMode('cat_relay');
            }
        } catch {
            // Silent best-effort prefetch; inherit_workspace stays safe default.
        }
    }

    function setDrawerCatQuickFeedback(text, tone = '') {
        if (!drawerCatQuickFeedback) return;
        drawerCatQuickFeedback.textContent = text || '';
        if (tone) drawerCatQuickFeedback.dataset.tone = tone;
        else drawerCatQuickFeedback.removeAttribute('data-tone');
    }

    function syncDrawerCatQuickKeyToggle() {
        if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
        const hasValue = drawerCatQuickKey.value.length > 0;
        if (!hasValue && drawerCatQuickKey.type !== 'password') {
            showDrawerCatQuickKey(false);
        }
        drawerCatQuickKeyToggle.hidden = !hasValue;
        drawerCatQuickKeyToggle.disabled = drawerCatQuickKey.disabled || !hasValue;
    }

    function showDrawerCatQuickKey(visible) {
        if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
        const effective = Boolean(visible) && drawerCatQuickKey.value.length > 0;
        drawerCatQuickKey.type = effective ? 'text' : 'password';
        const label = effective ? '隐藏 CAT 鉴权 Key' : '显示 CAT 鉴权 Key';
        drawerCatQuickKeyToggle.title = label;
        drawerCatQuickKeyToggle.setAttribute('aria-label', label);
        drawerCatQuickKeyToggle.setAttribute('aria-pressed', String(effective));
        window.modelcatVisuals.setIcon(drawerCatQuickKeyToggle, effective ? 'eyeOff' : 'eye');
    }
    drawerCatQuickKey?.addEventListener('input', syncDrawerCatQuickKeyToggle);
    drawerCatQuickKeyToggle?.addEventListener('click', () => {
        if (drawerCatQuickKey && !drawerCatQuickKey.disabled && drawerCatQuickKey.value.length > 0) {
            showDrawerCatQuickKey(drawerCatQuickKey.type === 'password');
        }
    });
    syncDrawerCatQuickKeyToggle();

    function setPolicyDisabled(disabled) {
        networkPolicyBox.dataset.disabled = String(Boolean(disabled));
        for (const el of networkPolicyBox.querySelectorAll('input, button, select')) {
            el.disabled = Boolean(disabled);
        }
        if (!disabled) {
            const hasRealRegion = [...catRegionSelect.options].some(opt => !opt.disabled && opt.value);
            catRegionSelect.disabled = !hasRealRegion;
        }
        syncDrawerCatQuickKeyToggle();
    }

    function renderDrawerCatStatusAndRegions() {
        const cfg = catRelayConfig;
        const res = catRelayRegions;

        if (catRelayLoading) {
            drawerCatStatusBar.dataset.state = 'loading';
            drawerCatStatusText.textContent = '正在读取 CAT 配置…';
            drawerCatStatusBar.title = '正在读取全局 CAT 托管配置与在线区域…';
            if (drawerCatStatusBadge) {
                drawerCatStatusBadge.textContent = '';
                drawerCatStatusBadge.hidden = true;
            }
            drawerCatRefreshBtn.hidden = true;
            drawerCatQuickToggle.hidden = true;
            drawerCatOpenSettingsBtn.textContent = '设置';
        } else if (cfg?.ready) {
            const host = formatHost(cfg.effective_gateway_url) || 'token.opendot.pro';
            const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';
            const badgeText = cfg.token_source === 'bound_node'
                ? '已绑定节点'
                : masked || '全局 Key';
            const authFailed = res && res.configured && !res.ok;
            drawerCatStatusBar.dataset.state = authFailed ? 'warn' : 'ready';
            drawerCatStatusText.textContent = authFailed ? (host + ' · 校验失败') : host;
            drawerCatStatusBar.title = '已接入 ' + host + ' · ' + badgeText + (authFailed ? '（校验未通过）' : '');
            if (drawerCatStatusBadge) {
                drawerCatStatusBadge.textContent = badgeText;
                drawerCatStatusBadge.hidden = false;
            }
            drawerCatRefreshBtn.hidden = false;
            drawerCatQuickConfig.hidden = !drawerCatQuickOpen;
            if (authFailed) {
                drawerCatQuickToggle.hidden = false;
                drawerCatQuickToggle.textContent = drawerCatQuickOpen ? '收起' : '修改 Key';
            } else {
                drawerCatQuickToggle.hidden = !drawerCatQuickOpen;
                drawerCatQuickToggle.textContent = '收起';
            }
            drawerCatOpenSettingsBtn.textContent = '设置';
            if (drawerCatQuickGateway && !drawerCatQuickGateway.value.trim()) {
                drawerCatQuickGateway.value = cfg.gateway_url || cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
            }
            if (drawerCatQuickKey) {
                drawerCatQuickKey.placeholder = masked
                    ? ('已配置 · ' + masked + '（留空保持不变）')
                    : '粘贴平台 API Key (sk-...)';
            }
        } else {
            drawerCatStatusBar.dataset.state = 'warn';
            drawerCatStatusText.textContent = '未配置 CAT 凭据';
            drawerCatStatusBar.title = '尚未配置全局 CAT 凭据';
            if (drawerCatStatusBadge) {
                drawerCatStatusBadge.textContent = '';
                drawerCatStatusBadge.hidden = true;
            }
            drawerCatRefreshBtn.hidden = true;
            drawerCatQuickConfig.hidden = !drawerCatQuickOpen;
            drawerCatQuickToggle.hidden = false;
            drawerCatQuickToggle.textContent = drawerCatQuickOpen ? '收起' : '快速配置';
            drawerCatOpenSettingsBtn.textContent = '设置';
            if (!drawerCatQuickGateway.value.trim()) {
                drawerCatQuickGateway.value = cfg?.gateway_url || cfg?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
            }
            if (drawerCatQuickKey) {
                drawerCatQuickKey.placeholder = '粘贴平台 API Key (sk-...)';
            }
        }

        const liveRegions = (res?.ok && res?.enabled && Array.isArray(res.regions)) ? res.regions : [];
        const defaultRegion = String(res?.default_region || '').trim().toLowerCase();
        const savedRegion = drawerSavedCatRegion;
        const picked = drawerUserPickedRegion;

        catRegionSelect.replaceChildren();
        const policyLocked = networkPolicyBox.dataset.disabled === 'true';

        if (liveRegions.length > 0) {
            const liveIds = new Set();
            for (const reg of liveRegions) {
                const id = String(reg.id || '').trim().toLowerCase();
                if (!id || liveIds.has(id)) continue;
                liveIds.add(id);
                const opt = document.createElement('option');
                opt.value = id;
                const labelText = reg.label || formatCatRegion(id);
                const countText = Number.isFinite(reg.count) ? (' · ' + reg.count + ' 条可用') : '';
                const isDef = Boolean(defaultRegion && id === defaultRegion);
                opt.textContent = labelText + countText + (isDef ? ' (默认)' : '');
                catRegionSelect.append(opt);
            }
            if (savedRegion && !liveIds.has(savedRegion)) {
                const lockedOpt = document.createElement('option');
                lockedOpt.value = savedRegion;
                lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用 · 已锁定）';
                catRegionSelect.prepend(lockedOpt);
            }
            const targetVal = (picked && [...catRegionSelect.options].some(o => o.value === picked))
                ? picked
                : (savedRegion && [...catRegionSelect.options].some(o => o.value === savedRegion))
                    ? savedRegion
                    : (defaultRegion && liveIds.has(defaultRegion))
                        ? defaultRegion
                        : catRegionSelect.options[0].value;
            catRegionSelect.value = targetVal;
            catRegionSelect.disabled = policyLocked;
            if (catRegionHint) {
                catRegionHint.textContent = (savedRegion && !liveIds.has(savedRegion))
                    ? '当前账号锁定的区域暂时离线，已保留原锁定区域（也可改选其他在线区域）。'
                    : '严格锁定出口区域；若所选区域不可用将直接中止请求，绝不跨区或直连。';
            }
        } else if (savedRegion) {
            const lockedOpt = document.createElement('option');
            lockedOpt.value = savedRegion;
            lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用 · 已锁定）';
            catRegionSelect.append(lockedOpt);
            catRegionSelect.value = savedRegion;
            catRegionSelect.disabled = policyLocked;
            if (catRegionHint) {
                catRegionHint.textContent = res?.error
                    ? (res.error + '；已保留当前账号原锁定区域。')
                    : '网关暂未返回在线区域，已保留当前账号原锁定区域。';
            }
        } else {
            const placeholder = document.createElement('option');
            placeholder.value = '';
            placeholder.disabled = true;
            placeholder.selected = true;
            if (catRelayLoading) {
                placeholder.textContent = '正在检测在线区域…';
            } else if (!cfg?.ready) {
                placeholder.textContent = '请先配置 CAT 凭据';
            } else {
                placeholder.textContent = '网关暂无可用区域';
            }
            catRegionSelect.append(placeholder);
            catRegionSelect.disabled = true;
            if (catRegionHint) {
                catRegionHint.textContent = catRelayLoading
                    ? '正在向 CAT 网关查询当前在线的出口区域…'
                    : (!cfg?.ready
                        ? '配置全局 CAT 凭据后，将自动列出网关当前实际在线的出口区域。'
                        : (res?.error || 'CAT 网关当前没有在线的托管出口节点，请稍后刷新重试。'));
            }
        }
        syncPolicyCompactState();
    }

    async function loadDrawerCatRelay(force = false) {
        if (!api) return;
        if (catRelayLoading && !force) return;
        if (catRelayLoaded && !force) {
            renderDrawerCatStatusAndRegions();
            return;
        }
        const seq = ++catRelayLoadSeq;
        catRelayLoading = true;
        renderDrawerCatStatusAndRegions();
        try {
            const cfg = await api('/api/cat-relay/config');
            if (seq !== catRelayLoadSeq) return;
            catRelayConfig = cfg;
            if (cfg?.ready) {
                const res = await api('/api/cat-relay/regions');
                if (seq !== catRelayLoadSeq) return;
                catRelayRegions = res;
            } else {
                catRelayRegions = { ok: false, configured: false, regions: [], error: '尚未配置全局 CAT 凭据' };
            }
            catRelayLoaded = true;
        } catch (error) {
            if (seq !== catRelayLoadSeq) return;
            catRelayRegions = { ok: false, configured: Boolean(catRelayConfig?.ready), regions: [], error: error.message };
        } finally {
            if (seq === catRelayLoadSeq) {
                catRelayLoading = false;
                renderDrawerCatStatusAndRegions();
            }
        }
    }

    catRegionSelect.addEventListener('change', () => {
        drawerUserPickedRegion = catRegionSelect.value.trim().toLowerCase();
        if (formError.textContent.includes('出口区域')) formError.textContent = '';
        syncPolicyCompactState();
    });

    drawerCatRefreshBtn?.addEventListener('click', () => {
        void loadDrawerCatRelay(true);
    });

    drawerCatQuickToggle?.addEventListener('click', () => {
        drawerCatQuickOpen = !drawerCatQuickOpen;
        renderDrawerCatStatusAndRegions();
        if (drawerCatQuickOpen) {
            setDrawerCatQuickFeedback('');
            (drawerCatQuickGateway.value.trim() ? drawerCatQuickKey : drawerCatQuickGateway).focus();
        }
    });

    drawerCatOpenSettingsBtn?.addEventListener('click', async () => {
        if (wizard.open) await connectionPanel.close(false);
        openCatRelaySettingsCb?.();
    });

    drawerCatQuickSave?.addEventListener('click', async () => {
        if (!api?.put) return;
        const gw = drawerCatQuickGateway.value.trim();
        const key = drawerCatQuickKey.value.trim();
        if (!key && !catRelayConfig?.ready) {
            setDrawerCatQuickFeedback('请填写平台 API Key', 'error');
            drawerCatQuickKey.focus();
            return;
        }
        drawerCatQuickSave.disabled = true;
        setDrawerCatQuickFeedback('正在保存并验证…');
        try {
            const payload = { gateway_url: gw };
            if (key) payload.api_key = key;
            const updated = await api.put('/api/cat-relay/config', payload);
            catRelayConfig = updated;
            drawerCatQuickKey.value = '';
            showDrawerCatQuickKey(false);
            syncDrawerCatQuickKeyToggle();
            formError.textContent = '';
            drawerCatQuickOpen = true;
            onCatRelayConfigChangedCb?.({ kind: 'config' });
            void refresh?.().catch(() => {});

            if (updated?.ready) {
                const seq = ++catRelayLoadSeq;
                let probeRes = null;
                try {
                    probeRes = await api('/api/cat-relay/regions');
                } catch (probeErr) {
                    probeRes = { ok: false, configured: true, regions: [], error: probeErr.message };
                }
                if (seq === catRelayLoadSeq) {
                    catRelayRegions = probeRes;
                    catRelayLoaded = true;
                    catRelayLoading = false;
                    renderDrawerCatStatusAndRegions();
                }
                if (probeRes?.ok) {
                    const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
                    setDrawerCatQuickFeedback('✓ 已保存并验证通过 · 发现 ' + count + ' 个在线区域', 'ok');
                } else {
                    const reason = probeRes?.error || '无法连通 CAT 网关';
                    setDrawerCatQuickFeedback('已保存，但鉴权校验失败：' + reason, 'error');
                }
            } else {
                catRelayRegions = { ok: false, configured: false, regions: [], error: '尚未配置全局 CAT 凭据' };
                catRelayLoaded = true;
                renderDrawerCatStatusAndRegions();
                setDrawerCatQuickFeedback('已保存网关地址（尚未配置 CAT 鉴权 Key）', 'warn');
            }
        } catch (error) {
            setDrawerCatQuickFeedback('保存失败：' + error.message, 'error');
        } finally {
            drawerCatQuickSave.disabled = false;
        }
    });

    function setEgressMode(mode) {
        const clean = ['cat_relay', 'dedicated_proxy', 'inherit_workspace', 'direct'].includes(mode)
            ? mode
            : 'inherit_workspace';
        egressModeSelect.value = clean;
        for (const btn of egressSegmented.querySelectorAll('button[data-mode]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.mode === clean));
        }
        updateNetworkPolicyFields();
    }

    for (const btn of egressSegmented.querySelectorAll('button[data-mode]')) {
        btn.addEventListener('click', () => {
            egressModeUserTouched = true;
            setEgressMode(btn.dataset.mode);
        });
    }

    function updateNetworkPolicyFields() {
        const showBox = !networkPolicyBox.hidden;
        const mode = egressModeSelect.value;
        const isCatRelay = mode === 'cat_relay';
        const dedicated = mode === 'dedicated_proxy';
        if (egressModeDesc) {
            egressModeDesc.textContent = EGRESS_MODE_DESCRIPTIONS[mode] || '';
        }
        catRelayFields.hidden = !isCatRelay;
        proxyUrlField.hidden = !dedicated;
        proxyUrlInput.required = showBox && dedicated;
        proxyUrlInput.setCustomValidity('');
        strictLockRow.hidden = mode === 'direct' || mode === 'inherit_workspace';
        if (showBox && isCatRelay) {
            void loadDrawerCatRelay(false);
        }
        syncPolicyCompactState();
    }

    proxyUrlInput.addEventListener('input', () => {
        proxyUrlInput.setCustomValidity('');
        if (formError.textContent.includes('代理地址')) formError.textContent = '';
    });
    proxyUrlInput.addEventListener('invalid', () => {
        if (proxyUrlInput.required && !proxyUrlInput.value.trim()) {
            const msg = '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「CAT 托管 / 跟随系统 / 直连」';
            proxyUrlInput.setCustomValidity(msg);
            formError.textContent = msg;
        }
    });

    function validatePolicyBeforeSubmit() {
        if (networkPolicyBox.hidden) return true;
        const mode = egressModeSelect.value;
        if (mode === 'dedicated_proxy' && !proxyUrlInput.value.trim()) {
            const msg = '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「CAT 托管 / 跟随系统 / 直连」';
            formError.textContent = msg;
            proxyUrlInput.focus();
            return false;
        }
        if (mode === 'cat_relay') {
            if (catRelayLoading) {
                formError.textContent = '正在检测 CAT 在线区域，请稍候再试';
                return false;
            }
            if (!catRelayConfig?.ready && !editingHasLegacyCatKey) {
                formError.textContent = '尚未配置全局 CAT 凭据，请先在上方快速配置或前往' + settingsPageName() + '配置';
                drawerCatQuickOpen = true;
                renderDrawerCatStatusAndRegions();
                drawerCatQuickKey.focus();
                return false;
            }
            if (!catRegionSelect.value.trim()) {
                formError.textContent = '当前 CAT 网关暂无可用出口区域，请先检查全局 CAT 配置或点击「刷新」重试';
                return false;
            }
        }
        return true;
    }

    function populateNetworkPolicy(policy, defaultMode = 'inherit_workspace', defaultStrict = true, hasCatRelayKey = false) {
        const mode = policy?.mode || defaultMode;
        egressModeUserTouched = false;
        editingHasLegacyCatKey = Boolean(hasCatRelayKey);
        drawerSavedEgressMode = mode;
        drawerSavedStrictLock = typeof policy?.strict_egress_lock === 'boolean' ? policy.strict_egress_lock : null;
        drawerSavedCatRegion = mode === 'cat_relay' ? String(policy?.region || '').trim().toLowerCase() : '';
        drawerSavedCatGatewayUrl = mode === 'cat_relay' ? String(policy?.gateway_url || '').trim() : '';
        drawerSavedCatAccountSlot = mode === 'cat_relay' ? String(policy?.account_slot || '').trim() : '';
        drawerUserPickedRegion = '';
        drawerCatQuickOpen = false;
        policyUserExpanded = false;
        drawerCatQuickConfig.hidden = true;
        drawerCatQuickKey.value = '';
        showDrawerCatQuickKey(false);
        syncDrawerCatQuickKeyToggle();
        setDrawerCatQuickFeedback('');
        proxyUrlInput.value = mode === 'dedicated_proxy' ? (policy?.proxy_url || '') : '';
        strictLockInput.checked = policy?.strict_egress_lock ?? defaultStrict;
        ipProbeInput.value = policy?.ip_probe_url || '';
        policyAdvancedDetails.open = Boolean(policy?.ip_probe_url);
        setEgressMode(mode);
        if (mode === 'cat_relay') {
            void loadDrawerCatRelay(true);
        }
    }

    function readNetworkPolicy() {
        const mode = egressModeSelect.value || 'inherit_workspace';
        let strictLock;
        if (mode === 'direct') {
            strictLock = (editing && drawerSavedEgressMode === 'direct' && drawerSavedStrictLock !== null)
                ? drawerSavedStrictLock
                : false;
        } else if (mode === 'inherit_workspace') {
            strictLock = (editing && drawerSavedStrictLock !== null)
                ? drawerSavedStrictLock
                : Boolean(strictLockInput.checked);
        } else {
            strictLock = Boolean(strictLockInput.checked);
        }
        const policy = {
            mode,
            strict_egress_lock: strictLock,
        };
        if (mode === 'dedicated_proxy') {
            policy.proxy_url = normalizeProxyUrl(proxyUrlInput.value);
        } else if (mode === 'cat_relay') {
            policy.gateway_url = drawerSavedCatGatewayUrl || '';
            const region = catRegionSelect.value.trim().toLowerCase() || drawerSavedCatRegion;
            if (region) policy.region = region;
            if (drawerSavedCatAccountSlot) policy.account_slot = drawerSavedCatAccountSlot;
        }
        const probe = ipProbeInput.value.trim();
        if (probe) policy.ip_probe_url = probe;
        return policy;
    }

    function applyOfficialProvider(provider) {
        const key = Object.prototype.hasOwnProperty.call(OFFICIAL_API_PRESETS, provider) ? provider : 'openai';
        const preset = OFFICIAL_API_PRESETS[key];
        const providerChanged = key !== drawerOfficialProvider;
        drawerOfficialProvider = key;
        if (officialApiProviderSegmented) {
            for (const btn of officialApiProviderSegmented.querySelectorAll('button[data-official-provider]')) {
                btn.setAttribute('aria-pressed', String(btn.dataset.officialProvider === key));
            }
        }
        authSelect.value = preset.auth;
        form.elements.protocol.value = preset.protocol;
        form.elements.base.value = preset.base;
        if (providerChanged) {
            form.elements.key.value = '';
            showKey(false);
            syncKeyToggle();
        }
        if (!editing) {
            const curLabel = form.elements.label.value.trim();
            if (!curLabel || OFFICIAL_API_DEFAULT_LABELS.has(curLabel)) {
                form.elements.label.value = preset.defaultLabel;
            }
        }
        formError.textContent = '';
        updateProtocol();
    }

    if (officialApiProviderSegmented) {
        for (const btn of officialApiProviderSegmented.querySelectorAll('button[data-official-provider]')) {
            btn.addEventListener('click', () => {
                if (!editing && !savingConnection) {
                    applyOfficialProvider(btn.dataset.officialProvider);
                    form.elements.key?.focus();
                }
            });
        }
    }

    function setAgyAuth(mode) {
        const next = mode === 'gemini_api_key' ? 'gemini_api_key' : 'antigravity';
        authSelect.value = next;
        form.elements.protocol.value = next;
        for (const btn of agyAuthSegmented.querySelectorAll('button[data-auth]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.auth === next));
        }
        agySecretHint.hidden = true;
        formError.textContent = '';
        if (!editing) {
            if (next === 'antigravity' && (!form.elements.label.value.trim() || form.elements.label.value.trim() === 'Gemini-Key-01')) {
                form.elements.label.value = '';
            }
        }
        updateProtocol();
    }

    for (const btn of agyAuthSegmented.querySelectorAll('button[data-auth]')) {
        btn.addEventListener('click', () => {
            if (!editing && !antigravityAttempt) setAgyAuth(btn.dataset.auth);
        });
    }

    function setCatKeyMode(mode) {
        drawerCatKeyMode = mode === 'override' ? 'override' : 'global';
        if (catKeyModeSegmented) {
            for (const btn of catKeyModeSegmented.querySelectorAll('button[data-cat-key-mode]')) {
                btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === drawerCatKeyMode));
            }
        }
        updateProtocol();
    }

    if (catKeyModeSegmented) {
        for (const btn of catKeyModeSegmented.querySelectorAll('button[data-cat-key-mode]')) {
            btn.addEventListener('click', () => setCatKeyMode(btn.dataset.catKeyMode));
        }
    }

    function renderAntigravityMeta(connection) {
        const meta = connection?.antigravity_meta;
        if (!meta) {
            agyMetaBox.hidden = true;
            agyMetaBox.replaceChildren();
            return;
        }
        const rows = [];
        if (meta.email) rows.push(['Google 账号', meta.email]);
        if (meta.project) rows.push(['托管项目', meta.project]);
        if (meta.tier) rows.push(['订阅层级', meta.tier]);
        if (meta.expires_at) rows.push(['令牌过期', formatTimestamp(meta.expires_at)]);
        agyMetaBox.replaceChildren(...rows.map(([k, v]) => {
            const div = document.createElement('div');
            div.append(node('dt', k), node('dd', v));
            return div;
        }));
        agyMetaBox.hidden = rows.length === 0;
    }

    function renderClaudeMeta(connection) {
        if (!claudeMetaBox) return;
        const meta = connection?.claude_meta;
        if (!meta) {
            claudeMetaBox.hidden = true;
            claudeMetaBox.replaceChildren();
            return;
        }
        const rows = [];
        if (meta.email) rows.push(['Claude 账号', meta.email]);
        if (meta.org_id) rows.push(['组织 ID', meta.org_id]);
        if (meta.expires_at) rows.push(['令牌过期', formatTimestamp(meta.expires_at)]);
        claudeMetaBox.replaceChildren(...rows.map(([k, v]) => {
            const div = document.createElement('div');
            div.append(node('dt', k), node('dd', v));
            return div;
        }));
        claudeMetaBox.hidden = rows.length === 0;
    }

    function closeAuthorizationWindow(attempt) {
        if (typeof embedded !== 'undefined' && embedded && attempt?.id) {
            parent.postMessage({ type: 'close-workspace-authorization', attempt: attempt.id }, '*');
        }
    }

    function showSecretField(input, toggleBtn, visible, showLabel, hideLabel) {
        if (!input || !toggleBtn) return;
        input.type = visible ? 'text' : 'password';
        const label = visible ? hideLabel : showLabel;
        toggleBtn.title = label;
        toggleBtn.setAttribute('aria-label', label);
        toggleBtn.setAttribute('aria-pressed', String(Boolean(visible)));
        window.modelcatVisuals.setIcon(toggleBtn, visible ? 'eyeOff' : 'eye');
    }
    const agyCallbackToggle = byId('agy-callback-toggle');
    const codexCallbackInput = byId('codex-callback');
    const codexCallbackToggle = byId('codex-callback-toggle');
    const showAgyCallback = visible => showSecretField(agyCallbackInput, agyCallbackToggle, visible, '显示回调内容', '隐藏回调内容');
    const showCodexCallback = visible => showSecretField(codexCallbackInput, codexCallbackToggle, visible, '显示回调内容', '隐藏回调内容');
    const showClaudeCode = visible => showSecretField(claudeCodeInput, claudeCodeToggle, visible, '显示授权码', '隐藏授权码');
    agyCallbackToggle?.addEventListener('click', () => showAgyCallback(agyCallbackInput.type === 'password'));
    codexCallbackToggle?.addEventListener('click', () => showCodexCallback(codexCallbackInput.type === 'password'));
    claudeCodeToggle?.addEventListener('click', () => showClaudeCode(claudeCodeInput.type === 'password'));

    const codexSubmitCallback = byId('codex-submit-callback');
    const codexPendingHint = byId('codex-pending-hint');
    const agyWindowHint = byId('agy-window-hint');

    function syncOAuthPendingVisibility() {
        const waiting = !codexPendingBox.hidden || !agyPendingBox.hidden || Boolean(claudePendingBox && !claudePendingBox.hidden);
        submitConnection.hidden = waiting;
        if (waiting) reauthorize.hidden = true;
    }

    function cancelDevice() {
        const attempt = deviceAttempt;
        attempt?.callbackController?.abort();
        closeAuthorizationWindow(attempt);
        deviceAttempt = null;
        if (codexSubmitCallback) codexSubmitCallback.disabled = false;
        if (codexCallbackInput) codexCallbackInput.value = '';
        showCodexCallback(false);
        if (codexManualToggle) window.modelcatVisuals.setPanelOpen(codexManualToggle, false);
        byId('codex-wait-status').textContent = '等待 OpenAI 账号授权…';
        byId('codex-login-method').disabled = false;
        setPolicyDisabled(false);
        if (attempt?.id) void api('/api/connections/codex/' + attempt.id + '/cancel', {}).catch(() => {});
        codexPendingBox.hidden = true;
        byId('connection-device-code').textContent = '';
        resetCodexCopyButton();
        form.elements.label.readOnly = false;
        syncOAuthPendingVisibility();
    }

    function cancelAntigravity() {
        const attempt = antigravityAttempt;
        attempt?.callbackController?.abort();
        closeAuthorizationWindow(attempt);
        antigravityAttempt = null;
        if (agySubmitCallback) agySubmitCallback.disabled = false;
        agyCallbackInput.value = '';
        showAgyCallback(false);
        if (agyManualToggle) window.modelcatVisuals.setPanelOpen(agyManualToggle, false);
        byId('agy-wait-status').textContent = '等待 Google 账号授权…';
        agyPendingBox.hidden = true;
        agyFlowHint.textContent = '';
        setPolicyDisabled(false);
        form.elements.label.readOnly = false;
        syncOAuthPendingVisibility();
        if (attempt?.id) void api('/api/connections/antigravity/' + attempt.id + '/cancel', {}).catch(() => {});
    }

    function cancelClaude() {
        const attempt = claudeAttempt;
        attempt?.completeController?.abort();
        closeAuthorizationWindow(attempt);
        claudeAttempt = null;
        if (claudeCompleteAuth) claudeCompleteAuth.disabled = false;
        if (claudeCodeInput) claudeCodeInput.value = '';
        showClaudeCode(false);
        if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
        if (claudePendingBox) claudePendingBox.hidden = true;
        setPolicyDisabled(false);
        form.elements.label.readOnly = false;
        syncOAuthPendingVisibility();
        if (attempt?.id) void api('/api/connections/claude/oauth/cancel', { session_id: attempt.id }).catch(() => {});
    }

    function cancelActiveOAuth() {
        cancelDevice();
        cancelAntigravity();
        cancelClaude();
    }

    codexCancelAuth?.addEventListener('click', () => {
        cancelDevice();
        formError.textContent = '';
        updateProtocol();
        submitConnection?.focus({ preventScroll: true });
    });

    agyCancelAuth?.addEventListener('click', () => {
        cancelAntigravity();
        formError.textContent = '';
        updateProtocol();
        submitConnection?.focus({ preventScroll: true });
    });

    claudeCancelAuth?.addEventListener('click', () => {
        cancelClaude();
        formError.textContent = '';
        updateProtocol();
        submitConnection?.focus({ preventScroll: true });
    });

    let codexCopyTimer = 0;
    function resetCodexCopyButton() {
        clearTimeout(codexCopyTimer);
        codexCopyTimer = 0;
        if (!codexCopyCode) return;
        codexCopyCode.textContent = '复制';
        window.modelcatVisuals.setIcon(codexCopyCode, 'copy');
    }
    function flashCodexCopyButton() {
        if (!codexCopyCode) return;
        clearTimeout(codexCopyTimer);
        codexCopyCode.textContent = '已复制';
        window.modelcatVisuals.setIcon(codexCopyCode, 'check');
        codexCopyTimer = setTimeout(() => {
            codexCopyTimer = 0;
            if (!codexCopyCode) return;
            codexCopyCode.textContent = '复制';
            window.modelcatVisuals.setIcon(codexCopyCode, 'copy');
        }, 2200);
    }

    codexCopyCode?.addEventListener('click', () => {
        const code = byId('connection-device-code')?.textContent?.trim();
        if (!code) return;
        void navigator.clipboard.writeText(code).then(() => {
            flashCodexCopyButton();
            confirmChange('已复制设备码');
        }).catch(error => {
            formError.textContent = '复制失败：' + error.message;
        });
    });

    const openBrowser = byId('codex-open-browser');
    async function launchBrowser(attempt, provider = 'codex') {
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
            channel.port1.onmessage = ({ data }) => {
                clearTimeout(timer);
                channel.port1.close();
                if (data.error) reject(new Error(data.error));
                else resolve();
            };
            parent.postMessage({ type: 'workspace-authorization', attempt: attempt.id, provider }, '*', [channel.port2]);
        });
    }
    openBrowser.onclick = () => {
        if (deviceAttempt) void run(openBrowser, formError, () => launchBrowser(deviceAttempt, 'codex'));
    };

    async function openAntigravityBrowser(attempt) {
        const info = await api('/api/connections/antigravity/' + attempt.id + '/browser');
        const targetUrl = info?.authorize_url || info?.url || attempt.url;
        attempt.url = targetUrl;
        const parts = [];
        parts.push(attempt.loopback_listening
            ? '本地回调监听已就绪（' + (info?.redirect_uri || attempt.redirect_uri || 'http://localhost:51121/oauth-callback') + '）'
            : '本地 51121 端口不可用，请在完成授权后手动粘贴回调地址');
        if (info?.proxy_display || info?.proxy) {
            parts.push('授权与令牌换取均锁定经由 ' + (info.proxy_display || info.proxy));
        }
        agyFlowHint.textContent = parts.join(' · ');
        if (typeof embedded !== 'undefined' && embedded) {
            await launchBrowser(attempt, 'antigravity');
        } else if (targetUrl) {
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
        setAgyAuth('gemini_api_key');
        form.elements.key.focus();
    };

    async function openClaudeBrowser(attempt) {
        if (!attempt?.url) return;
        if (isEmbeddedDesktop()) {
            await launchBrowser(attempt, 'claude');
        } else {
            window.open(attempt.url, '_blank', 'noopener');
        }
    }

    claudeOpenBrowser?.addEventListener('click', () => {
        if (claudeAttempt) void run(claudeOpenBrowser, formError, () => openClaudeBrowser(claudeAttempt));
    });

    claudeCopyUrl?.addEventListener('click', async () => {
        if (!claudeAttempt?.url) return;
        const ok = await copyTextWithFallback(claudeAttempt.url);
        if (ok) confirmChange('已复制 Claude 授权链接');
        else formError.textContent = '复制失败，请手动复制链接';
    });

    async function authorizeClaude(useSavedPolicy = false) {
        const attempt = {};
        claudeAttempt = attempt;
        formError.textContent = '';
        submitConnection.disabled = true;
        reauthorize.disabled = true;
        setPolicyDisabled(true);
        form.elements.label.readOnly = true;
        try {
            const payload = {
                label: form.elements.label.value.trim(),
                connection_id: editing || null,
            };
            if (!useSavedPolicy) {
                payload.network_policy = readNetworkPolicy();
            }
            const flow = await api('/api/connections/claude/oauth/start', payload);
            if (attempt !== claudeAttempt) {
                await api('/api/connections/claude/oauth/cancel', { session_id: flow.session_id }).catch(() => {});
                return;
            }
            attempt.id = flow.session_id;
            attempt.url = flow.authorize_url;
            if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
            if (claudeCompleteAuth) {
                claudeCompleteAuth.textContent = editing ? '完成重新授权' : '完成授权并添加';
                claudeCompleteAuth.disabled = false;
            }
            if (claudeFlowHint) {
                claudeFlowHint.textContent = isEmbeddedDesktop()
                    ? '已尝试在独立浏览器窗口打开 Anthropic 官方授权页；完成授权后，复制页面显示的授权码（code#state）或完整回调链接粘贴到下方。'
                    : '已在新标签页打开 Anthropic 官方授权页；完成授权后，复制页面显示的授权码（code#state）或完整回调链接粘贴到下方。';
            }
            if (claudePendingBox) claudePendingBox.hidden = false;
            syncOAuthPendingVisibility();
            try {
                await openClaudeBrowser(attempt);
            } catch (error) {
                if (attempt === claudeAttempt) {
                    formError.textContent = (error?.message || String(error)) + '（也可点击上方「复制链接」在浏览器中打开）';
                }
            }
            claudeCodeInput?.focus({ preventScroll: true });
        } catch (error) {
            if (attempt === claudeAttempt) {
                formError.textContent = error.message || String(error);
                cancelClaude();
                updateProtocol();
            }
        }
    }

    async function submitClaudeComplete() {
        const attempt = claudeAttempt;
        if (!attempt?.id || !claudeCompleteAuth) return;
        // Never abort an in-flight completion on double-Enter / double-click, which would
        // burn a single-use Anthropic authorization code.
        if (attempt.completeController) return;
        const code = claudeCodeInput?.value?.trim() || '';
        formError.textContent = '';
        if (!code) {
            formError.textContent = '请先粘贴 Claude 授权页返回的授权码（code#state）或回调链接';
            claudeCodeInput?.focus();
            return;
        }
        const controller = new AbortController();
        attempt.completeController = controller;
        const prevText = claudeCompleteAuth.textContent;
        claudeCompleteAuth.disabled = true;
        claudeCompleteAuth.textContent = '正在校验并保存…';
        if (claudeWaitStatus) claudeWaitStatus.textContent = '正在换取 OAuth 令牌并检测可用模型…';
        try {
            const res = await api(
                '/api/connections/claude/oauth/complete',
                { session_id: attempt.id, code },
                controller.signal
            );
            if (attempt !== claudeAttempt || controller.signal.aborted) return;
            const wasEditing = Boolean(editing);
            closeAuthorizationWindow(attempt);
            claudeAttempt = null;
            if (claudeCodeInput) claudeCodeInput.value = '';
            showClaudeCode(false);
            if (claudePendingBox) claudePendingBox.hidden = true;
            setPolicyDisabled(false);
            form.elements.label.readOnly = false;
            syncOAuthPendingVisibility();
            if (res?.connection) showSavedScreen(res.connection, wasEditing);
        } catch (error) {
            if (attempt !== claudeAttempt || controller.signal.aborted || error?.name === 'AbortError') return;
            formError.textContent = error.message || String(error);
            if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
            if (String(error?.message || '').includes('已使用') || String(error?.message || '').includes('已过期')) {
                cancelClaude();
                updateProtocol();
            }
        } finally {
            if (attempt.completeController === controller) attempt.completeController = null;
            if (attempt === claudeAttempt) {
                claudeCompleteAuth.disabled = false;
                claudeCompleteAuth.textContent = prevText;
            }
        }
    }

    claudeCompleteAuth?.addEventListener('click', () => { void submitClaudeComplete(); });
    claudeCodeInput?.addEventListener('keydown', event => {
        if (event.key === 'Enter') {
            event.preventDefault();
            void submitClaudeComplete();
        }
    });

    function showSavedScreen(connection, isReauth) {
        formError.textContent = '';
        agySecretHint.hidden = true;
        connections = [...connections.filter(item => item.id !== connection.id), connection];
        renderConnections();
        form.hidden = true;
        wizardTitle.textContent = isReauth ? '已重新授权' : '账号已添加';
        byId('connection-saved-name').textContent = connection.label;
        byId('connection-saved-models').textContent = connection.model_check_failed
            ? '模型清单获取失败，可在账号卡片点击刷新重试。'
            : '已检测到 ' + (connection.models?.length || 0) + ' 个模型';
        if (isAntigravity(connection)) {
            const parts = ['AGY OAuth'];
            if (connection.antigravity_meta?.email) parts.push(connection.antigravity_meta.email);
            if (connection.antigravity_meta?.project) parts.push(connection.antigravity_meta.project);
            byId('connection-saved-plan').textContent = parts.join(' · ');
        } else if (isClaudeOauth(connection)) {
            const parts = ['Claude OAuth'];
            if (connection.claude_meta?.email) parts.push(connection.claude_meta.email);
            byId('connection-saved-plan').textContent = parts.join(' · ');
        } else {
            const planLabel = formatPlanLabel(connection.plan);
            byId('connection-saved-plan').textContent = planLabel ? 'Codex · ' + planLabel : 'Codex OAuth';
        }
        byId('connection-saved-list').replaceChildren(...(connection.models || []).map(m => node('li', m.name)));
        byId('connection-saved').hidden = false;
        byId('connection-cancel').textContent = '完成';
        wizardTrigger = rowSummary(connection.id) || addConnectionBtn;
        byId('connection-cancel').focus();
        void refresh().catch(() => {});
    }

    function completeAntigravityFlow(attempt, connection) {
        if (attempt !== antigravityAttempt) return;
        closeAuthorizationWindow(attempt);
        const wasEditing = Boolean(editing);
        antigravityAttempt = null;
        agyCallbackInput.value = '';
        showAgyCallback(false);
        if (agyManualToggle) window.modelcatVisuals.setPanelOpen(agyManualToggle, false);
        agyPendingBox.hidden = true;
        agyFlowHint.textContent = '';
        setPolicyDisabled(false);
        form.elements.label.readOnly = false;
        syncOAuthPendingVisibility();
        showSavedScreen(connection, wasEditing);
    }

    async function authorizeAntigravity() {
        const attempt = {};
        antigravityAttempt = attempt;
        formError.textContent = '';
        agySecretHint.hidden = true;
        submitConnection.disabled = true;
        reauthorize.disabled = true;
        setPolicyDisabled(true);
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

            byId('agy-wait-status').textContent = '等待 Google 账号授权…';
            if (agyWindowHint) {
                agyWindowHint.textContent = isEmbeddedDesktop()
                    ? '隔离窗口不含旧浏览器密码或扩展；若提示无通行密钥，点「试试其他方式」即可。'
                    : '已在新标签页打开 Google 授权页，完成授权后返回此窗口等待自动保存。';
            }
            agyPendingBox.hidden = false;
            syncOAuthPendingVisibility();
            if (agyManualToggle) window.modelcatVisuals.setPanelOpen(agyManualToggle, !attempt.loopback_listening);
            byId('agy-wait-status').focus({ preventScroll: true });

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
                    if (attempt === antigravityAttempt) formError.textContent = '节点连接中断，正在重试检查回调…';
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

    agySubmitCallback.onclick = async event => {
        const attempt = antigravityAttempt;
        if (!attempt?.id) return;
        const btn = event.currentTarget;
        const raw = agyCallbackInput.value.trim();
        formError.textContent = '';
        if (!raw) {
            formError.textContent = '请先粘贴回调地址或授权码';
            return;
        }
        attempt.callbackController?.abort();
        const controller = new AbortController();
        attempt.callbackController = controller;
        btn.disabled = true;
        try {
            const body = (raw.includes('://') || raw.includes('state=')) ? { url: raw } : { code: raw };
            const res = await api('/api/connections/antigravity/' + attempt.id + '/callback', body, controller.signal);
            if (attempt !== antigravityAttempt || controller.signal.aborted) return;
            agyCallbackInput.value = '';
            showAgyCallback(false);
            if (res?.connection) completeAntigravityFlow(attempt, res.connection);
        } catch (error) {
            if (attempt !== antigravityAttempt || controller.signal.aborted || error?.name === 'AbortError') return;
            formError.textContent = error.message || String(error);
        } finally {
            if (attempt.callbackController === controller) attempt.callbackController = null;
            if (attempt === antigravityAttempt) btn.disabled = false;
        }
    };

    async function authorizeDevice() {
        const attempt = {};
        deviceAttempt = attempt;
        formError.textContent = '';
        submitConnection.disabled = true;
        reauthorize.disabled = true;
        const browser = form.elements.codexMethod.value === 'browser';
        byId('codex-login-method').disabled = true;
        setPolicyDisabled(true);
        form.elements.label.readOnly = true;
        try {
            const payload = {
                id: editing || null,
                label: form.elements.label.value.trim(),
                browser,
                network_policy: readNetworkPolicy(),
            };
            const flow = await api('/api/connections/codex/start', payload);
            if (attempt !== deviceAttempt) {
                await api('/api/connections/codex/' + flow.id + '/cancel', {}).catch(() => {});
                return;
            }
            attempt.id = flow.id;
            byId('codex-wait-status').textContent = '等待 OpenAI 账号授权…';
            byId('device-code-line').hidden = browser;
            if (codexManualToggle) {
                codexManualToggle.hidden = !browser;
                window.modelcatVisuals.setPanelOpen(codexManualToggle, false);
            }
            attempt.url = browser ? flow.url : 'https://auth.openai.com/codex/device';
            byId('connection-device-code').textContent = flow.code || '';
            resetCodexCopyButton();
            if (codexPendingHint) {
                if (!browser) {
                    codexPendingHint.textContent = isEmbeddedDesktop()
                        ? '设备码已自动复制，请在弹出的授权页中粘贴确认（隔离窗不含旧密码或扩展，若提示无通行密钥请点「试试其他方式」）。'
                        : '设备码已自动复制，请在新打开的 OpenAI 授权页中粘贴确认，完成后返回此窗口等待自动保存。';
                } else {
                    codexPendingHint.textContent = isEmbeddedDesktop()
                        ? '隔离窗口不含旧浏览器密码或扩展；若提示无通行密钥，点「试试其他方式」即可。'
                        : '已在新标签页打开 OpenAI 授权页，完成登录后返回此窗口等待自动保存。';
                }
            }
            codexPendingBox.hidden = false;
            syncOAuthPendingVisibility();
            openBrowser.textContent = browser ? '返回授权窗口 ↗' : '打开 OpenAI 授权页 ↗';
            (browser ? byId('codex-wait-status') : openBrowser).focus({ preventScroll: true });
            if (!browser && flow.code && navigator.clipboard?.writeText) {
                void navigator.clipboard.writeText(flow.code).then(() => {
                    if (attempt === deviceAttempt) flashCodexCopyButton();
                }).catch(() => {});
            }
            try { await launchBrowser(attempt); }
            catch (error) { if (attempt === deviceAttempt) formError.textContent = error.message; }
            while (attempt === deviceAttempt) {
                await new Promise(resolve => setTimeout(resolve, (flow.interval || 2) * 1000));
                if (attempt !== deviceAttempt) return;
                let connection;
                try {
                    connection = await api('/api/connections/codex/' + flow.id + '/poll', {});
                } catch (error) {
                    if (!(error instanceof TypeError)) throw error;
                    if (attempt === deviceAttempt) formError.textContent = '节点连接中断，正在重试查询授权结果…';
                    continue;
                }
                if (attempt !== deviceAttempt || connection.pending) continue;
                closeAuthorizationWindow(attempt);
                deviceAttempt = null;
                if (codexCallbackInput) codexCallbackInput.value = '';
                showCodexCallback(false);
                if (codexManualToggle) window.modelcatVisuals.setPanelOpen(codexManualToggle, false);
                codexPendingBox.hidden = true;
                byId('codex-login-method').disabled = false;
                setPolicyDisabled(false);
                form.elements.label.readOnly = false;
                syncOAuthPendingVisibility();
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
        if (!validatePolicyBeforeSubmit()) return;
        if (!form.reportValidity()) return;
        if (authSelect.value === 'antigravity') {
            if (!antigravityAttempt) void authorizeAntigravity();
        } else if (authSelect.value === 'claude_oauth') {
            if (!claudeAttempt) void authorizeClaude();
        } else if (!deviceAttempt) {
            void authorizeDevice();
        }
    };

    codexSubmitCallback.onclick = async event => {
        const attempt = deviceAttempt;
        if (!attempt?.id) return;
        const btn = event.currentTarget;
        const raw = codexCallbackInput.value.trim();
        formError.textContent = '';
        if (!raw) {
            formError.textContent = '请先粘贴回调地址';
            return;
        }
        attempt.callbackController?.abort();
        const controller = new AbortController();
        attempt.callbackController = controller;
        btn.disabled = true;
        try {
            await api('/api/connections/codex/' + attempt.id + '/callback', { url: raw }, controller.signal);
            if (attempt !== deviceAttempt || controller.signal.aborted) return;
            codexCallbackInput.value = '';
            showCodexCallback(false);
            byId('codex-wait-status').textContent = '已提交回调，正在完成授权…';
            confirmChange('已提交回调，正在完成授权…');
        } catch (error) {
            if (attempt !== deviceAttempt || controller.signal.aborted || error?.name === 'AbortError') return;
            formError.textContent = error.message || String(error);
        } finally {
            if (attempt.callbackController === controller) attempt.callbackController = null;
            if (attempt === deviceAttempt) btn.disabled = false;
        }
    };

    byId('codex-login-method').onchange = updateProtocol;

    function updateProtocol() {
        const catPlatform = authSelect.value === 'cat_platform' || form.elements.protocol.value === 'cat_platform';
        const local = !catPlatform && form.elements.protocol.value === 'ollama';
        const agy = !catPlatform && !local && authSelect.value === 'antigravity';
        const geminiKey = !catPlatform && !local && (authSelect.value === 'gemini_api_key' || form.elements.protocol.value === 'gemini_api_key');
        const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
        const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';
        const customKey = !catPlatform && !local && !agy && !geminiKey && !codexOauth && !claudeOauth;
        const busyOAuth = Boolean(deviceAttempt || antigravityAttempt || claudeAttempt);

        if (catPlatform) form.elements.protocol.value = 'cat_platform';
        else if (agy) form.elements.protocol.value = 'antigravity';
        else if (claudeOauth) form.elements.protocol.value = 'messages';
        else if (geminiKey) form.elements.protocol.value = 'gemini_api_key';

        const officialApi = drawerCategory === 'official_api';
        const officialPreset = OFFICIAL_API_PRESETS[drawerOfficialProvider] || OFFICIAL_API_PRESETS.openai;
        if (officialApiProviderGroup) officialApiProviderGroup.hidden = Boolean(editing) || !officialApi;
        if (officialApiProviderSegmented) {
            for (const btn of officialApiProviderSegmented.querySelectorAll('button[data-official-provider]')) {
                btn.disabled = savingConnection || busyOAuth;
            }
        }
        if (officialApiProviderHint && officialApi) {
            officialApiProviderHint.textContent = officialPreset.hint;
        }
        agyAuthGroup.hidden = Boolean(editing) || drawerCategory !== 'agy';
        if (catKeyModeGroup) catKeyModeGroup.hidden = !catPlatform;
        const catKeysUrl = resolveCatPortalBase(form.elements.base.value.trim()) + '/market?view=buyer&tab=keys';
        const globalCatMissingKey = catPlatform && drawerCatKeyMode === 'global' && !catRelayConfig?.has_api_key;
        if (catKeyModeHint && catPlatform) {
            catKeyModeHint.replaceChildren();
            if (drawerCatKeyMode === 'global') {
                const masked = catRelayConfig?.api_key_masked ? ('（' + catRelayConfig.api_key_masked + '）') : '';
                const settingsLabel = settingsPageName();
                if (catRelayConfig?.has_api_key) {
                    catKeyModeHint.textContent = '将复用' + settingsLabel + '中的全局 CAT Key' + masked + '；仅限已配置的全局 CAT 网关使用。';
                } else {
                    catKeyModeHint.append(
                        document.createTextNode('尚未在' + settingsLabel + '配置全局 CAT API Key，可先绑定或切换为「单独填写买家 Key」。')
                    );
                    const actionsRow = document.createElement('span');
                    actionsRow.className = 'cat-key-hint-actions';
                    if (typeof openCatRelaySettingsCb === 'function') {
                        const bindBtn = document.createElement('button');
                        bindBtn.type = 'button';
                        bindBtn.className = 'egress-inline-link';
                        bindBtn.textContent = '绑定 CAT API Key →';
                        bindBtn.addEventListener('click', async () => {
                            if (wizard.open) await connectionPanel.close(false);
                            openCatRelaySettingsCb?.('cat-relay');
                        });
                        actionsRow.append(bindBtn);
                    }
                    const getKeyLink = document.createElement('a');
                    getKeyLink.className = 'cat-portal-link';
                    getKeyLink.href = catKeysUrl;
                    getKeyLink.target = '_blank';
                    getKeyLink.rel = 'noopener noreferrer';
                    getKeyLink.textContent = '获取 API Key ↗';
                    actionsRow.append(getKeyLink);
                    catKeyModeHint.append(actionsRow);
                }
            } else {
                catKeyModeHint.append(
                    document.createTextNode('加密保存在本机凭据库，仅用于此连接，不会自动改用全局 Key 或节点密钥。 ')
                );
                const getKeyLink = document.createElement('a');
                getKeyLink.className = 'cat-portal-link';
                getKeyLink.href = catKeysUrl;
                getKeyLink.target = '_blank';
                getKeyLink.rel = 'noopener noreferrer';
                getKeyLink.textContent = '获取 API Key ↗';
                catKeyModeHint.append(getKeyLink);
            }
        }
        byId('connection-protocol-label').hidden = !(drawerCategory === 'custom' && (customKey || geminiKey || local));

        const hideBase = codexOauth || agy || claudeOauth;
        byId('connection-base-field').hidden = hideBase;
        form.elements.base.disabled = hideBase;
        form.elements.base.readOnly = officialApi && !editing;
        form.elements.base.required = !hideBase && !geminiKey && !catPlatform;
        const baseNote = byId('connection-base-note');
        if (officialApi) baseNote.textContent = '已锁定官方端点，接入后支持本机自用与本人私有桥接。';
        else if (catPlatform) baseNote.textContent = '留空默认使用全局 CAT 网关地址（' + (catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) + '）';
        else if (geminiKey) baseNote.textContent = '留空默认使用官方地址 https://generativelanguage.googleapis.com';
        else if (local) baseNote.textContent = '例如 http://127.0.0.1:11434（支持 Ollama / LM Studio / vLLM 等本地服务）';
        else baseNote.textContent = '只填主机地址将自动补齐 /v1';

        const hideKey = local || codexOauth || agy || claudeOauth || (catPlatform && drawerCatKeyMode === 'global');
        byId('connection-key-label').hidden = hideKey;
        form.elements.key.disabled = hideKey;
        syncKeyToggle();

        byId('connection-device').hidden = !codexOauth;
        agySection.hidden = !agy;
        if (claudeSection) claudeSection.hidden = !claudeOauth;
        if (!agy) agySecretHint.hidden = true;

        // Export network policy shown for AGY, Gemini Key, Codex OAuth, Claude OAuth, and custom cloud APIs (hidden for Ollama & CAT Platform anti-loop).
        const showPolicy = !local && !catPlatform;
        networkPolicyBox.hidden = !showPolicy;
        setPolicyDisabled(busyOAuth);
        updateNetworkPolicyFields();

        const waitingOAuth = !codexPendingBox.hidden || !agyPendingBox.hidden || Boolean(claudePendingBox && !claudePendingBox.hidden);
        enabledRow.hidden = !editing;
        reauthorize.hidden = !(codexOauth || agy || claudeOauth) || !editing || waitingOAuth;
        reauthorize.disabled = busyOAuth;

        if (catPlatform) {
            submitConnection.textContent = editing ? '检测目录并保存' : '检测目录并添加';
        } else if (agy) {
            submitConnection.textContent = editing ? '保存配置' : '发起 Google OAuth 登录';
        } else if (claudeOauth) {
            submitConnection.textContent = editing ? '保存配置' : '打开 Claude 官方授权页 ↗';
        } else if (codexOauth) {
            submitConnection.textContent = editing
                ? '保存配置'
                : (form.elements.codexMethod.value === 'browser' ? '使用 ChatGPT 登录' : '获取设备码');
        } else if (local) {
            submitConnection.textContent = editing ? '检测并保存' : '检测并添加';
        } else {
            submitConnection.textContent = '测试并保存';
        }
        submitConnection.hidden = waitingOAuth;
        submitConnection.disabled = busyOAuth || savingConnection || globalCatMissingKey;

        const original = connections.find(c => c.id === editing);
        const normalizedBase = form.elements.base.value.trim();
        const sameGeminiBase = geminiKey && (!normalizedBase || normalizedBase === original?.base);
        const defaultCatBase = catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
        const effectiveCatBase = (normalizedBase || defaultCatBase).replace(/\/+$/, '');
        const originalCatBase = String(original?.base || '').replace(/\/+$/, '');
        const canReuseCatKey = catPlatform
            && drawerCatKeyMode === 'override'
            && Boolean(original?.has_cat_key)
            && original?.cat_key_mode === 'override'
            && effectiveCatBase === originalCatBase;
        const canReuse = catPlatform
            ? canReuseCatKey
            : (Boolean(original) && original.protocol === form.elements.protocol.value &&
                (sameGeminiBase || original.base === normalizedBase));
        form.elements.key.required = !hideKey && !canReuse;
        form.elements.key.placeholder = canReuseCatKey
            ? ('已保存（' + (original?.cat_key_masked || '••••') + '），留空保持不变')
            : canReuse
                ? '留空以保留现有密钥'
                : officialApi
                    ? officialPreset.keyPlaceholder
                    : (geminiKey ? 'AIzaSy...' : 'sk-...');
        form.elements.base.placeholder = officialApi
            ? officialPreset.base
            : catPlatform
                ? (catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL)
                : local
                    ? 'http://127.0.0.1:11434'
                    : geminiKey
                        ? 'https://generativelanguage.googleapis.com（可选）'
                        : 'https://api.example.com';
        form.elements.label.placeholder = officialApi
            ? officialPreset.defaultLabel
            : catPlatform
                ? 'CAT 平台'
                : agy ? 'AGY-US-01' : claudeOauth ? 'Claude 账号' : geminiKey ? 'Gemini-Key-01' : codexOauth ? 'Codex-01' : local ? '本地模型' : '自定义接口';

        if (agy && editing) renderAntigravityMeta(original);
        else renderAntigravityMeta(null);
        if (claudeOauth && editing) renderClaudeMeta(original);
        else renderClaudeMeta(null);
    }

    form.elements.protocol.onchange = updateProtocol;
    form.elements.base.oninput = updateProtocol;

    const keyInput = form.elements.key;
    const keyToggle = byId('connection-key-toggle');
    function syncKeyToggle() {
        const input = form.elements.key;
        const toggle = byId('connection-key-toggle');
        if (!input || !toggle) return;
        const hasValue = input.value.length > 0;
        if (!hasValue && input.type !== 'password') {
            showKey(false);
        }
        toggle.hidden = !hasValue;
        toggle.disabled = input.disabled || !hasValue;
    }
    function showKey(visible) {
        const input = form.elements.key;
        const toggle = byId('connection-key-toggle');
        if (!input || !toggle) return;
        const effective = Boolean(visible) && input.value.length > 0;
        input.type = effective ? 'text' : 'password';
        toggle.title = effective ? '隐藏 API Key' : '显示 API Key';
        toggle.setAttribute('aria-label', toggle.title);
        toggle.setAttribute('aria-pressed', String(effective));
        window.modelcatVisuals.setIcon(toggle, effective ? 'eyeOff' : 'eye');
    }
    keyInput.addEventListener('input', syncKeyToggle);
    keyToggle.onclick = () => {
        if (!keyInput.disabled && keyInput.value.length > 0) showKey(keyInput.type === 'password');
    };
    syncKeyToggle();
    form.addEventListener('reset', () => {
        showKey(false);
        if (keyToggle) {
            keyToggle.hidden = true;
            keyToggle.disabled = true;
        }
        queueMicrotask(syncKeyToggle);
        showAgyCallback(false);
        showCodexCallback(false);
        showClaudeCode(false);
        showDrawerCatQuickKey(false);
        syncOAuthPendingVisibility();
    });

    function openWizard(trigger) {
        cancelWaitSave();
        savingConnection = false;
        formSessionSeq++;
        wizardTrigger = trigger;
        byId('connection-saved').hidden = true;
        agySecretHint.hidden = true;
        byId('connection-cancel').textContent = '取消';
        connectionPanel.open();
        feedback.textContent = '';
        feedback.hidden = true;
        formError.textContent = '';
    }

    function pickerGroupForCategory(category) {
        if (category === 'codex' || category === 'claude' || category === 'agy') return 'oauth';
        if (category === 'official_api' || category === 'custom') return 'api_key';
        return 'root';
    }

    function showPickerView(group = 'root', focusSelector = '') {
        const view = (group === 'oauth' || group === 'api_key') ? group : 'root';
        if (pickerLevel1) pickerLevel1.hidden = view !== 'root';
        if (pickerOauth) pickerOauth.hidden = view !== 'oauth';
        if (pickerApiKey) pickerApiKey.hidden = view !== 'api_key';
        if (view === 'oauth') {
            wizardTitle.textContent = '订阅账号登录';
            window.modelcatVisuals.setIcon(wizardTitle, 'shield');
        } else if (view === 'api_key') {
            wizardTitle.textContent = 'API Key 接入';
            window.modelcatVisuals.setIcon(wizardTitle, 'key');
        } else {
            wizardTitle.textContent = '添加连接';
            window.modelcatVisuals.setIcon(wizardTitle, 'plus');
        }
        const activePanel = view === 'oauth' ? pickerOauth : view === 'api_key' ? pickerApiKey : pickerLevel1;
        const focusEl = (focusSelector && activePanel?.querySelector(focusSelector))
            || activePanel?.querySelector('.connection-type-card');
        focusEl?.focus();
    }

    function openTypePicker(trigger = null, group = 'root') {
        cancelActiveOAuth();
        editing = '';
        drawerCategory = '';
        pickerReturnGroup = '';
        form.reset();
        openWizard(trigger || addConnectionBtn);
        if (typePicker) typePicker.hidden = false;
        if (backToPickerBtn) backToPickerBtn.hidden = true;
        form.hidden = true;
        byId('detected-models').hidden = true;
        showPickerView(group);
    }

    function openAdd(category = 'cat_platform', trigger = null, fromPicker = false) {
        if (category === 'picker') {
            openTypePicker(trigger, 'root');
            return;
        }
        if (category === 'picker:oauth') {
            openTypePicker(trigger, 'oauth');
            return;
        }
        if (category === 'picker:api_key') {
            openTypePicker(trigger, 'api_key');
            return;
        }
        cancelActiveOAuth();
        editing = '';
        drawerCategory = category;
        pickerReturnGroup = fromPicker
            ? (typeof fromPicker === 'string' ? fromPicker : pickerGroupForCategory(category))
            : '';
        form.reset();
        openWizard(trigger || addConnectionBtn);
        if (typePicker) typePicker.hidden = true;
        if (backToPickerBtn) backToPickerBtn.hidden = !pickerReturnGroup;
        byId('detected-models').hidden = true;
        form.hidden = false;
        enabledInput.checked = true;

        if (category === 'official_api') {
            wizardTitle.textContent = '添加官方 API Key';
            window.modelcatVisuals.setIcon(wizardTitle, 'key');
            populateNetworkPolicy(null, 'inherit_workspace', true);
            applyOfficialProvider('openai');
            form.elements.key.focus();
            return;
        } else if (category === 'agy') {
            wizardTitle.textContent = '添加 AGY 账号';
            window.modelcatVisuals.setIcon(wizardTitle, 'shield');
            setAgyAuth('antigravity');
            populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
            if (!catRelayPrefetched) void prefetchCatRelayReady(true);
        } else if (category === 'codex') {
            wizardTitle.textContent = '添加 Codex 账号';
            window.modelcatVisuals.setIcon(wizardTitle, 'terminal');
            authSelect.value = 'oauth';
            form.elements.protocol.value = 'responses';
            populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
            updateProtocol();
            if (!catRelayPrefetched) void prefetchCatRelayReady(true);
        } else if (category === 'claude') {
            wizardTitle.textContent = '添加 Claude 账号';
            window.modelcatVisuals.setIcon(wizardTitle, 'sparkle');
            authSelect.value = 'claude_oauth';
            form.elements.protocol.value = 'messages';
            form.elements.label.value = 'Claude 账号';
            populateNetworkPolicy(null, defaultEgressModeForOAuthAccount(), true);
            updateProtocol();
            if (!catRelayPrefetched) void prefetchCatRelayReady(true);
        } else if (category === 'cat_platform') {
            wizardTitle.textContent = '添加 CAT 平台连接';
            window.modelcatVisuals.setIcon(wizardTitle, 'gateway');
            authSelect.value = 'cat_platform';
            form.elements.protocol.value = 'cat_platform';
            form.elements.label.value = 'CAT 平台';
            const initialCatBase = catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
            form.elements.base.value = initialCatBase;
            populateNetworkPolicy(null, 'direct', false);
            setCatKeyMode('global');
            const seq = formSessionSeq;
            void prefetchCatRelayReady(false).then(() => {
                if (wizard.open && !editing && drawerCategory === 'cat_platform' && formSessionSeq === seq) {
                    const currentBase = form.elements.base.value.trim();
                    if ((!currentBase || currentBase === initialCatBase || currentBase === DEFAULT_CAT_GATEWAY_URL)
                        && catRelayConfig?.effective_gateway_url) {
                        form.elements.base.value = catRelayConfig.effective_gateway_url;
                    }
                    updateProtocol();
                }
            });
        } else if (category === 'ollama') {
            wizardTitle.textContent = '添加本地模型';
            window.modelcatVisuals.setIcon(wizardTitle, 'chip');
            authSelect.value = 'key';
            form.elements.protocol.value = 'ollama';
            form.elements.label.value = '本地模型';
            form.elements.base.value = 'http://127.0.0.1:11434';
            populateNetworkPolicy(null, 'direct', false);
            updateProtocol();
        } else {
            wizardTitle.textContent = '添加自定义兼容接口';
            window.modelcatVisuals.setIcon(wizardTitle, 'cloud');
            authSelect.value = 'key';
            form.elements.protocol.value = 'chat_completions';
            populateNetworkPolicy(null, 'inherit_workspace', true);
            updateProtocol();
        }
        form.elements.label.focus();
    }

    function openForm(connection, trigger) {
        cancelActiveOAuth();
        openWizard(trigger);
        pickerReturnGroup = '';
        if (typePicker) typePicker.hidden = true;
        if (backToPickerBtn) backToPickerBtn.hidden = true;
        form.reset();
        editing = connection.id;
        if (isCatPlatform(connection)) {
            drawerCategory = 'cat_platform';
            authSelect.value = 'cat_platform';
            drawerCatKeyMode = connection.cat_key_mode === 'override' ? 'override' : 'global';
            if (catKeyModeSegmented) {
                for (const btn of catKeyModeSegmented.querySelectorAll('button[data-cat-key-mode]')) {
                    btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === drawerCatKeyMode));
                }
            }
        } else if (isAntigravity(connection)) {
            drawerCategory = 'agy';
            authSelect.value = 'antigravity';
        } else if (isGeminiKey(connection)) {
            drawerCategory = 'agy';
            authSelect.value = 'gemini_api_key';
        } else if (isClaudeOauth(connection)) {
            drawerCategory = 'claude';
            authSelect.value = 'claude_oauth';
        } else if (isCodexOauth(connection)) {
            drawerCategory = 'codex';
            authSelect.value = 'oauth';
        } else if (isLocalOllama(connection)) {
            drawerCategory = 'ollama';
            authSelect.value = 'key';
        } else {
            drawerCategory = 'custom';
            authSelect.value = 'key';
        }
        form.elements.label.value = connection.label;
        form.elements.base.value = connection.base || '';
        form.elements.protocol.value = connection.protocol;
        enabledInput.checked = connection.enabled !== false;
        populateNetworkPolicy(
            connection.network_policy,
            isAntigravity(connection) ? 'dedicated_proxy' : 'inherit_workspace',
            true,
            Boolean(connection.has_cat_relay_key)
        );

        const detectedModels = visibleConnectionModels(connection);
        byId('detected-models').hidden = !detectedModels.length;
        if (detectedModels.length) {
            byId('detected-count').textContent = '(' + detectedModels.length + ')';
            byId('detected-list').replaceChildren(...detectedModels.map(m => node('li', displayModelName(connection, m))));
        }
        wizardTitle.textContent = '编辑 · ' + connection.label;
        window.modelcatVisuals.setIcon(wizardTitle, protocolInfo(connection).icon);
        form.hidden = false;
        updateProtocol();
        form.elements.label.focus();
    }

    let waitSaveController = null;
    let formSessionSeq = 0;
    function cancelWaitSave() {
        if (waitSaveController) {
            waitSaveController.abort();
            waitSaveController = null;
        }
        const waitEl = byId('connection-wait');
        if (waitEl) waitEl.hidden = true;
    }

    function abortTrialStream() {
        if (trialController) {
            trialController.abort();
            trialController = null;
        }
    }

    function resetTrialSession() {
        trialSessionSeq++;
        promptField.value = '';
        byId('trial-sent').textContent = '';
        byId('inference-output').textContent = '';
        byId('inference-error').textContent = '';
        byId('trial-limit-note').textContent = '';
        for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
        metrics.hidden = true;
        trialRequestId = '';
        trialTrace = '';
        trialModel = '';
        workbench.dataset.phase = 'idle';
        workbench.removeAttribute('data-has-output');
        resetTrialDetails();
    }

    stopTrialBtn?.addEventListener('click', () => {
        abortTrialStream();
    });

    const trialPanel = window.modelcatDrawer(trialDrawer, byId('model-trial-close'), {
        beforeClose: () => {
            collapseComposer();
            abortTrialStream();
            resetTrialSession();
        },
        afterClose: finishTrial
    });
    const connectionPanel = window.modelcatDrawer(wizard, byId('connection-cancel'), {
        beforeClose: () => {
            formSessionSeq++;
            cancelWaitSave();
            cancelActiveOAuth();
            showKey(false);
            syncKeyToggle();
            showAgyCallback(false);
            showCodexCallback(false);
            showClaudeCode(false);
            showDrawerCatQuickKey(false);
            syncDrawerCatQuickKeyToggle();
        },
        afterClose: finishForm
    });

    function finishTrial(restoreFocus) {
        debugTarget = undefined;
        resetTrialSession();
        if (!modelSelect.value && modelSelect.options.length) modelSelect.selectedIndex = 0;
        updateTrialModel();
        if (restoreFocus && trialTrigger?.isConnected) trialTrigger.focus({ preventScroll: true });
    }

    function finishForm(restoreFocus) {
        const origin = wizardTrigger?.isConnected ? wizardTrigger : (rowSummary(editing) || addConnectionBtn);
        savingConnection = false;
        form.elements.base.readOnly = false;
        form.reset();
        syncKeyToggle();
        syncDrawerCatQuickKeyToggle();
        editing = '';
        pickerReturnGroup = '';
        agySecretHint.hidden = true;
        if (typePicker) typePicker.hidden = true;
        if (pickerLevel1) pickerLevel1.hidden = false;
        if (pickerOauth) pickerOauth.hidden = true;
        if (pickerApiKey) pickerApiKey.hidden = true;
        if (backToPickerBtn) backToPickerBtn.hidden = true;
        if (restoreFocus && origin) origin.focus({ preventScroll: true });
    }

    if (addConnectionBtn) {
        addConnectionBtn.onclick = () => {
            const meta = toolbarActionMeta[source] || toolbarActionMeta.all;
            if (meta.category === 'picker') openTypePicker(addConnectionBtn, 'root');
            else if (meta.category === 'picker:oauth') openTypePicker(addConnectionBtn, 'oauth');
            else if (meta.category === 'picker:api_key') openTypePicker(addConnectionBtn, 'api_key');
            else openAdd(meta.category, addConnectionBtn);
        };
    }
    typePicker?.addEventListener('click', event => {
        if (event.target.closest('[data-picker-back]')) {
            const prevGroup = pickerOauth && !pickerOauth.hidden
                ? 'oauth'
                : (pickerApiKey && !pickerApiKey.hidden ? 'api_key' : '');
            showPickerView('root', prevGroup ? '[data-pick-group="' + prevGroup + '"]' : '');
            return;
        }
        const groupCard = event.target.closest('[data-pick-group]');
        if (groupCard) {
            showPickerView(groupCard.dataset.pickGroup);
            return;
        }
        const card = event.target.closest('[data-pick-category]');
        if (!card) return;
        const cat = card.dataset.pickCategory;
        openAdd(cat, wizardTrigger || addConnectionBtn, pickerGroupForCategory(cat));
    });
    if (backToPickerBtn) {
        backToPickerBtn.onclick = () => openTypePicker(wizardTrigger || addConnectionBtn, pickerReturnGroup || 'root');
    }
    updateToolbarAction();

    const waitNotice = byId('connection-wait');
    const stopWaiting = byId('connection-stop');
    async function saveWhenReachable(endpoint, payload, sessionSeq) {
        cancelWaitSave();
        const controller = new AbortController();
        waitSaveController = controller;
        const { signal } = controller;
        stopWaiting.onclick = () => controller.abort();
        let probe = false;
        try {
            for (;;) {
                if (signal.aborted || sessionSeq !== formSessionSeq) return null;
                try {
                    if (!probe) {
                        const saved = await api(endpoint, payload, signal);
                        if (signal.aborted) return null;
                        return saved;
                    }
                    await api(endpoint + '?probe_only=true', payload, signal);
                    signal.throwIfAborted();
                    if (sessionSeq !== formSessionSeq) return null;
                    waitNotice.hidden = true;
                    probe = false;
                } catch (error) {
                    if (signal.aborted || sessionSeq !== formSessionSeq || error?.name === 'AbortError') return null;
                    if (typeof inDesktop === 'undefined' || !inDesktop || error.code !== 'local_service_unreachable') throw error;
                    probe = true;
                    waitNotice.hidden = false;
                    stopWaiting.disabled = false;
                    await new Promise((resolve, reject) => {
                        const cancel = () => { clearTimeout(timer); reject(signal.reason); };
                        const timer = setTimeout(() => { signal.removeEventListener('abort', cancel); resolve(); }, 2000);
                        signal.addEventListener('abort', cancel, { once: true });
                    });
                }
            }
        } catch (error) {
            if (!signal.aborted && sessionSeq === formSessionSeq && error?.name !== 'AbortError') throw error;
            return null;
        } finally {
            if (waitSaveController === controller) {
                waitSaveController = null;
                stopWaiting.onclick = null;
                waitNotice.hidden = true;
            }
        }
    }

    form.onsubmit = event => {
        event.preventDefault();
        if (deviceAttempt || antigravityAttempt || claudeAttempt || savingConnection) return;
        if (!validatePolicyBeforeSubmit()) return;
        const catPlatform = authSelect.value === 'cat_platform' || form.elements.protocol.value === 'cat_platform';
        const local = !catPlatform && form.elements.protocol.value === 'ollama';
        const agy = !catPlatform && !local && authSelect.value === 'antigravity';
        const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
        const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';

        if (agy && !editing) { void authorizeAntigravity(); return; }
        if (codexOauth && !editing) { void authorizeDevice(); return; }
        if (claudeOauth && !editing) { void authorizeClaude(); return; }

        const sessionSeq = formSessionSeq;
        const wasEditing = Boolean(editing);
        const submit = event.submitter || submitConnection;
        void run(submit, formError, async () => {
            const endpoint = editing ? '/api/connections/' + editing : '/api/connections';
            const label = form.elements.label.value.trim();
            const protocol = catPlatform ? 'cat_platform' : agy ? 'antigravity' : claudeOauth ? 'messages' : authSelect.value === 'gemini_api_key' ? 'gemini_api_key' : form.elements.protocol.value;
            const initialLabel = submit.textContent;
            savingConnection = true;
            updateProtocol();
            submit.textContent = (codexOauth || agy || claudeOauth) ? '正在保存…' : (catPlatform ? '正在读取目录并保存…' : '正在验证并保存…');
            try {
                let value;
                if (catPlatform) {
                    const payload = {
                        label,
                        base: form.elements.base.value.trim(),
                        protocol: 'cat_platform',
                        cat_key_mode: drawerCatKeyMode,
                        key: drawerCatKeyMode === 'override' ? form.elements.key.value : '',
                    };
                    if (editing) payload.enabled = enabledInput.checked;
                    value = await api(endpoint, payload);
                } else if (codexOauth) {
                    const nextPolicy = readNetworkPolicy();
                    const orig = connections.find(c => c.id === editing);
                    const policyChanged = JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy)
                        || (orig?.enabled !== false) !== enabledInput.checked;
                    if (policyChanged) {
                        const codexPayload = {
                            label,
                            protocol: 'responses',
                            network_policy: nextPolicy,
                            enabled: enabledInput.checked,
                        };
                        value = await api(endpoint, codexPayload);
                    } else {
                        value = await api(endpoint + '/rename', { label });
                    }
                } else if (claudeOauth) {
                    const nextPolicy = readNetworkPolicy();
                    const orig = connections.find(c => c.id === editing);
                    const policyChanged = JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy)
                        || (orig?.enabled !== false) !== enabledInput.checked;
                    if (policyChanged) {
                        const claudePayload = {
                            label,
                            protocol: 'messages',
                            network_policy: nextPolicy,
                            enabled: enabledInput.checked,
                        };
                        value = await api(endpoint, claudePayload);
                    } else {
                        value = await api(endpoint + '/rename', { label });
                    }
                } else if (agy) {
                    const agyPayload = {
                        label,
                        protocol: 'antigravity',
                        network_policy: readNetworkPolicy(),
                        enabled: enabledInput.checked,
                    };
                    value = await api(endpoint, agyPayload);
                } else {
                    const payload = {
                        label,
                        base: form.elements.base.value.trim(),
                        protocol,
                        key: local ? '' : form.elements.key.value,
                    };
                    if (!local) {
                        payload.network_policy = readNetworkPolicy();
                    }
                    if (editing) payload.enabled = enabledInput.checked;
                    value = await saveWhenReachable(endpoint, payload, sessionSeq);
                }
                if (!value) return;
                if (value.id) {
                    catSummarySeq++;
                    catAccountSummaries.delete(value.id);
                    clearRenderedCatSummaryPills(value.id);
                }
                const savedVisibleCount = visibleConnectionModels(value).length;
                const savedCountText = isCatPlatform(value) && savedVisibleCount === 0
                    ? '0 个可用'
                    : (savedVisibleCount + ' 个模型');
                if (sessionSeq !== formSessionSeq) {
                    await refresh();
                    confirmChange((wasEditing ? '已保存 ' : '已添加 ') + value.label + ' · ' + savedCountText);
                    return;
                }
                await connectionPanel.close(false);
                await refresh();
                confirmChange((wasEditing ? '已保存 ' : '已添加 ') + value.label + ' · ' + savedCountText);
                (rowSummary(value.id) || addConnectionBtn).focus();
            } finally {
                if (sessionSeq === formSessionSeq) {
                    savingConnection = false;
                    submit.textContent = initialLabel;
                    updateProtocol();
                }
            }
        });
    };

    // =========================================================================
    // SETTINGS MODEL PICKER & INTERACTIVE TRIAL DRAWER
    // =========================================================================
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
            groups.get(src).push({ id: option.value, name: choice?.name || option.label });
        }
        const content = document.createDocumentFragment();
        for (const [src, models] of groups) {
            const group = node('div', '');
            group.setAttribute('role', 'group');
            if (src) group.append(node('strong', src));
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
        pickerSearch.focus({ preventScroll: true });
    };
    pickerSearch.oninput = refreshPicker;
    pickerResults.onclick = event => {
        const item = event.target.closest('button');
        if (!item || modelSelect.disabled) return;
        modelSelect.value = item.dataset.value;
        modelSelect.dispatchEvent(new Event('change'));
        closePicker();
        pickerTrigger.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', event => {
        if (!pickerPanel.hidden && !pickerTrigger.parentElement.contains(event.target)) closePicker();
    });
    pickerTrigger.parentElement.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !pickerPanel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closePicker();
            pickerTrigger.focus({ preventScroll: true });
        }
    });
    pickerTrigger.parentElement.addEventListener('focusout', event => {
        if (pickerPanel.hidden) return;
        const next = event.relatedTarget;
        if (next && !pickerTrigger.parentElement.contains(next)) {
            closePicker();
        }
    });

    const localTest = byId('local-test');
    localTest.onclick = () => openModelTest(modelSelect.value, localTest);

    function openModelTest(id, trigger) {
        if (!id) return;
        if (testing && trialModel !== id) {
            confirmChange('请等待当前回复完成后再切换模型');
            return;
        }
        if (!testing) resetTrialSession();
        debugTarget = { id, ...window.modelcatConnections.choice(id) };
        trialTrigger = trigger;
        updateTrialModel();
        trialPanel.open();
        if (testing) followLatestReply();
        else reader.scrollTop = 0;
        promptField.focus({ preventScroll: true });
    }

    function resolveLocalEndpoint(modelId) {
        const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
        if (!modelId) {
            return { label: '接口地址', url: origin + '/v1' };
        }
        const selectedChoice = window.modelcatConnections.choice(modelId);
        const protocol = String(selectedChoice?.wire || selectedChoice?.protocol || '').toLowerCase();
        if (protocol === 'antigravity' || protocol === 'gemini_api_key' || protocol === 'gemini') {
            return { label: '接口地址 (Gemini)', url: origin + '/v1beta' };
        }
        if (protocol === 'messages' || protocol === 'anthropic') {
            return { label: '接口地址 (Anthropic)', url: origin };
        }
        if (protocol === 'chat_completions' || protocol === 'responses' || protocol === 'ollama' || protocol === 'openai') {
            return { label: '接口地址 (OpenAI)', url: origin + '/v1' };
        }
        const lowerId = String(modelId).toLowerCase();
        if (lowerId.startsWith('claude-') || lowerId.includes('/claude-')) {
            return { label: '接口地址 (Anthropic)', url: origin };
        }
        if (lowerId.startsWith('gemini-') || lowerId.includes('/gemini-')) {
            return { label: '接口地址 (Gemini)', url: origin + '/v1beta' };
        }
        return { label: '接口地址 (OpenAI)', url: origin + '/v1' };
    }

    function updateTrialModel() {
        const id = debugTarget?.id || modelSelect.value;
        const available = !!id && [...modelSelect.options].some(option => option.value === id);
        if (trialModel && trialModel !== id && !testing) {
            byId('inference-output').textContent = '';
            byId('inference-error').textContent = '';
            byId('trial-limit-note').textContent = '';
            trialRequestId = '';
            resetTrialDetails();
            trialModel = '';
            workbench.dataset.phase = 'idle';
            workbench.removeAttribute('data-has-output');
            metrics.hidden = true;
        }
        if (workbench.dataset.phase === 'idle') {
            byId('inference-result-status').textContent = available ? '待发送' : '暂无可用模型';
        }
        workbench.toggleAttribute('data-ready', available);
        const choice = debugTarget || window.modelcatConnections.choice(modelSelect.value);
        byId('destination-model').textContent = choice?.name || modelSelect.selectedOptions[0]?.text || '暂无可用模型';
        byId('destination-source').textContent = choice?.source || '';
        const targetIcon = byId('trial-target-icon');
        if (targetIcon) window.modelcatVisuals?.setIcon?.(targetIcon, choice?.protocol === 'ollama' ? 'chip' : 'models');
        const endpoint = resolveLocalEndpoint(modelSelect.value);
        const apiLabelEl = byId('local-api-label');
        if (apiLabelEl) apiLabelEl.textContent = endpoint.label;
        const apiUrlEl = byId('local-api');
        if (apiUrlEl) apiUrlEl.textContent = endpoint.url;
        const copyAddressBtn = byId('copy-address');
        if (copyAddressBtn) {
            const copyLabel = '复制' + endpoint.label;
            copyAddressBtn.setAttribute('aria-label', copyLabel);
            if (copyAddressBtn.dataset.glyph !== 'check') copyAddressBtn.title = copyLabel;
        }
        const clientId = modelSelect.selectedOptions[0]?.dataset.clientId || modelSelect.value;
        byId('local-model-id').textContent = clientId || '暂无可用模型';
        modelSelect.disabled = !modelSelect.value || testing;
        pickerTrigger.textContent = modelSelect.selectedOptions[0]?.label || '暂无可用模型';
        pickerTrigger.disabled = modelSelect.disabled;
        if (pickerTrigger.disabled) closePicker();
        localTest.disabled = !modelSelect.value;
        byId('local-setup').hidden = !!modelSelect.value;
        send.hidden = testing;
        send.disabled = !available || !promptField.value.trim() || testing;
        if (stopTrialBtn) stopTrialBtn.hidden = !testing;
        byId('copy-model').disabled = !modelSelect.value;
    }

    function updateTrialDetails() {
        if (trialTrace) {
            const current = active.find(r => r.trace === trialTrace) || latest.find(r => r.trace === trialTrace);
            if (current) { trialRequestId = current.id; trialTrace = ''; }
        }
        if (!trialRequestId) return;
        const record = latest.find(r => r.id === trialRequestId) || active.find(r => r.id === trialRequestId);
        const fields = [
            ['请求 ID', record?.id || trialRequestId],
            ['HTTP 状态码', record?.http_status],
            ['输入 Token', record?.input_tokens],
        ];
        currentFacts.replaceChildren();
        for (const [label, value] of fields) {
            if (value == null) continue;
            const row = document.createElement('div');
            row.append(node('dt', label), node('dd', String(value)));
            currentFacts.append(row);
        }
        byId('trial-current-details').hidden = false;
    }

    async function readTrial(response, output, started) {
        let first, last, tokens, limited = false, incomplete = false, incompleteReason = '';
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
            if (value.incomplete_details?.reason) incompleteReason = String(value.incomplete_details.reason);
        }
        function append(text) {
            if (!text) return;
            last = performance.now();
            if (first == null) {
                first = last;
                byId('inference-result-status').textContent = '正在接收回复…';
                output.replaceChildren(document.createTextNode(''));
            }
            output.firstChild.appendData(text);
            scheduleFollow();
        }
        function extractGeminiText(payload) {
            const parts = payload?.candidates?.[0]?.content?.parts;
            return Array.isArray(parts) ? parts.map(p => typeof p?.text === 'string' ? p.text : '').join('') : '';
        }
        function eventData(raw) {
            if (raw === '[DONE]') { terminal = true; return; }
            const event = JSON.parse(raw);
            if (event.error || event.type === 'response.failed') {
                const rawErr = event.error?.message || event.response?.error?.message || '模型返回错误';
                const formatted = window.modelcatFormatApiError ? window.modelcatFormatApiError(rawErr) : rawErr;
                throw Error(formatted);
            }
            const unwrapped = event.response || event;
            metadata(unwrapped);
            if (event.type === 'response.incomplete') {
                incomplete = true;
            }
            const choice = unwrapped.choices?.[0];
            append(choice?.delta?.content || unwrapped.delta?.text || (event.type === 'response.output_text.delta' ? event.delta : '') || extractGeminiText(unwrapped));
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
                    const { value, done } = await stream.read();
                    pending += decoder.decode(value, { stream: !done });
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
            if (unwrapped.status === 'incomplete') incomplete = true;
            output.textContent = unwrapped.choices?.[0]?.message?.content
                || unwrapped.content?.filter(i => i.type === 'text').map(i => i.text).join('\n')
                || unwrapped.output_text
                || unwrapped.output?.flatMap(i => i.content || []).filter(i => i.type === 'output_text').map(i => i.text).join('\n')
                || extractGeminiText(unwrapped)
                || JSON.stringify(value, null, 2);
        }
        return {
            total: performance.now() - started,
            first: first == null ? null : first - started,
            perToken: tokens > 1 && last > first ? (last - first) / (tokens - 1) : null,
            tokens,
            limit,
            limited,
            incomplete,
            incompleteReason,
        };
    }

    modelSelect.addEventListener('change', updateTrialModel);
    promptField.addEventListener('input', () => {
        send.disabled = !workbench.hasAttribute('data-ready') || !promptField.value.trim() || testing;
    });

    trial.onsubmit = event => {
        event.preventDefault();
        if (testing || !workbench.hasAttribute('data-ready') || !promptField.value.trim()) return;
        collapseComposer();
        const output = byId('inference-output');
        const sessionSeq = trialSessionSeq;
        testing = true;
        const controller = new AbortController();
        trialController = controller;
        workbench.dataset.phase = 'sending';
        workbench.removeAttribute('data-has-output');
        trialModel = debugTarget?.id || modelSelect.value;
        const prompt = promptField.value;
        promptField.value = '';
        byId('trial-sent').textContent = prompt;
        followReply = true;
        for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
        metrics.hidden = false;
        byId('trial-limit-note').textContent = '';
        trialTrace = crypto.randomUUID();
        modelSelect.disabled = true;
        trialRequestId = '';
        resetTrialDetails();
        send.hidden = true;
        if (stopTrialBtn) stopTrialBtn.hidden = false;
        const submit = event.submitter || send;
        const resultStatus = byId('inference-result-status');
        const started = performance.now();
        resultStatus.textContent = '等待模型响应…';
        output.textContent = '';
        followLatestReply();
        void run(submit, byId('inference-error'), async () => {
            try {
                const timing = await api('/api/inference/test', { model: trialModel, prompt, trace: trialTrace, stream: true },
                    controller.signal, response => readTrial(response, output, started));
                if (sessionSeq !== trialSessionSeq) return;
                workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
                workbench.dataset.phase = timing.incomplete ? 'failed' : 'done';
                resultStatus.textContent = timing.incomplete
                    ? (timing.limited ? '输出未完成（已达上限）' : '输出未完成')
                    : '已完成';
                byId('trial-limit-note').textContent = timing.limited
                    ? '已达输出上限'
                    : (timing.incomplete && timing.incompleteReason ? '未完成原因：' + timing.incompleteReason : '');
                metrics.querySelector('[data-metric="total"]').textContent = duration(timing.total);
                metrics.querySelector('[data-metric="first"]').textContent = timing.first == null ? '—' : duration(timing.first);
                metrics.querySelector('[data-metric="perToken"]').textContent = timing.perToken == null ? '—' : timing.perToken.toFixed(1) + ' ms';
                metrics.querySelector('[data-metric="output"]').textContent = (timing.tokens ?? '—') + ' / ' + (timing.limit || '默认');
            } catch (error) {
                if (sessionSeq !== trialSessionSeq) return;
                if (controller.signal.aborted || error?.name === 'AbortError') {
                    const hasOutput = Boolean(output.textContent);
                    workbench.toggleAttribute('data-has-output', hasOutput);
                    workbench.dataset.phase = 'stopped';
                    resultStatus.textContent = '已停止生成';
                    if (!promptField.value && !hasOutput) promptField.value = prompt;
                    return;
                }
                workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
                workbench.dataset.phase = 'failed';
                if (!promptField.value && !output.textContent) promptField.value = prompt;
                resultStatus.textContent = output.textContent ? '输出中断' : '请求失败';
                if (error?.message && window.modelcatFormatApiError) {
                    const formatted = window.modelcatFormatApiError(error.message);
                    if (formatted !== error.message) {
                        throw Object.assign(Error(formatted), { code: error.code, status: error.status });
                    }
                }
                throw error;
            } finally {
                if (trialController === controller) trialController = null;
                try { await refresh(); }
                finally {
                    if (sessionSeq === trialSessionSeq) followLatestReply();
                    testing = false;
                    trialTrace = '';
                    send.hidden = false;
                    if (stopTrialBtn) stopTrialBtn.hidden = true;
                }
            }
        }).then(() => {
            updateTrialModel();
            if (sessionSeq === trialSessionSeq) scheduleFollow();
        });
    };

    byId('trace-model-settings').onclick = () => {
        const sourceId = byId('trace-model-settings').dataset.sourceId;
        byId('trace-open-models').click();
        showSource('all', false);
        const connection = rowSummary(sourceId);
        if (!connection) {
            confirmChange('该历史请求的来源连接已移除或未记录');
            return;
        }
        if (connection.getAttribute('aria-expanded') !== 'true') connection.click();
        connection.focus();
    };

    window.modelcatConnections = {
        configure(call, update, opts = {}) {
            api = call;
            refresh = update;
            openCatRelaySettingsCb = typeof opts?.openCatRelaySettings === 'function' ? opts.openCatRelaySettings : null;
            onCatRelayConfigChangedCb = typeof opts?.onCatRelayConfigChanged === 'function' ? opts.onCatRelayConfigChanged : null;
        },
        invalidateCatRelay() {
            catRelayLoaded = false;
            catRelayPrefetched = false;
            catSummarySeq++;
            catAccountSummaries.clear();
            catLastRefreshAt.clear();
            clearRenderedCatSummaryPills();
            for (const conn of connections) {
                if (isCatPlatform(conn) && conn.enabled !== false) void ensureCatAccountSummary(conn.id, true);
            }
            if (wizard.open && egressModeSelect.value === 'cat_relay') {
                void loadDrawerCatRelay(true);
            }
        },
        autoRefreshCatPlatformConnections,
        onShow(opts = {}) {
            void autoRefreshCatPlatformConnections(opts);
        },
        showSource,
        openAdd,
        closePicker,
        refreshPicker,
        dismissEditor() {
            abortTrialStream();
            closePicker();
            collapseComposer();
            if (wizard.open) connectionPanel.close(false);
            if (trialDrawer.open) trialPanel.close(false);
        },
        sync(items, records, opts = {}) {
            hasSyncedConnections = true;
            const nextOauthMarket = Boolean(opts?.oauthMarketAllowed);
            const next = JSON.stringify([nextOauthMarket, items]);
            if (next !== signature) {
                oauthMarketAllowed = nextOauthMarket;
                connections = items;
                renderConnections();
                signature = next;
            }
            latest = records;
            updateModelResults();
            window.modelcatHistory?.update(connections, latest, active);
            updateTrialDetails();
            if (!catRelayPrefetched && api) {
                catRelayPrefetched = true;
                void prefetchCatRelayReady(false);
            }
            if (pendingAutoRefreshOnSync) {
                pendingAutoRefreshOnSync = false;
                void autoRefreshCatPlatformConnections();
            }
        },
        activity(items, recent) {
            active = items;
            const known = new Set(latest.map(record => record.id));
            const updates = new Map(recent.map(record => [record.id, record]));
            latest = latest.map(record => updates.get(record.id) || record);
            latest = [...latest, ...recent.slice().reverse().filter(record => !known.has(record.id))].slice(-1000);
            updateModelResults();
            window.modelcatHistory?.update(connections, latest, active);
            updateTrialDetails();
        },
        selectRequest(id) { trialRequestId = id; updateTrialDetails(); },
        updateTrialModel,
        choice(id) {
            for (const connection of connections) {
                const model = (connection.models || []).find(item => item.id === id);
                if (model) {
                    if (isCatPlatform(connection)) {
                        const shownName = displayModelName(connection, model);
                        const isFree = model.source === 'self_free';
                        let tag = isFree ? '自有免费' : 'CAT 付费';
                        if (!isFree) {
                            const cur = model.currency || 'USD';
                            const inp = formatMicrosPrice(model.ask_input_micros_per_m, cur);
                            const out = formatMicrosPrice(model.ask_output_micros_per_m, cur);
                            if (inp && out) tag = 'CAT 付费 ' + inp + '/' + out;
                        }
                        const cleanLabel = shownName + ' (' + tag + ')';
                        return {
                            name: cleanLabel,
                            source: connection.label,
                            label: cleanLabel,
                            protocol: connection.protocol,
                            wire: model.wire || 'chat_completions',
                            catSource: model.source || 'market_paid',
                            cliModel: model.cli_model || '',
                        };
                    }
                    const connLabel = String(connection.label || '').trim();
                    const cleanLabel = connLabel ? (model.name + ' (' + connLabel + ')') : model.name;
                    return {
                        name: model.name,
                        source: connection.label,
                        label: cleanLabel,
                        protocol: connection.protocol,
                        wire: connection.wire || '',
                        cliModel: model.cli_model || '',
                    };
                }
            }
        },
    };
})();
