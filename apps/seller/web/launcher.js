(() => {
    const byId = id => document.getElementById(id);
    const section = byId('agy-launcher');
    if (!section) return;

    const toolSwitcher = byId('launcher-tool-switcher');
    const remoteNotice = byId('launcher-remote-notice');
    const projectDirInput = byId('launcher-project-dir');
    const chooseDirBtn = byId('launcher-choose-dir');
    const recentDirsBox = byId('launcher-recent-dirs');
    const modelSelect = byId('launcher-model');
    const modelHint = byId('launcher-model-hint');
    const emptyCta = byId('launcher-empty-cta');
    const emptyText = byId('launcher-empty-text');
    const emptyBtn = byId('launcher-empty-btn');
    const emptyCatBtn = byId('launcher-empty-cat-btn');
    const terminalField = byId('launcher-terminal-field');
    const terminalSelect = byId('launcher-terminal-select');
    const refreshTerminalsBtn = byId('launcher-refresh-terminals');
    const embeddedProxyBox = byId('launcher-embedded-proxy-box');
    const embeddedProxyToggle = byId('launcher-embedded-proxy');
    const embeddedProxyBadge = byId('launcher-embedded-proxy-badge');
    const readinessStrip = byId('launcher-readiness');
    const readinessErrorEl = byId('launcher-readiness-error');
    const readinessAccountBtn = byId('readiness-account');
    const readinessAccountValue = byId('readiness-account-value');
    const readinessDirBtn = byId('readiness-dir');
    const readinessDirValue = byId('readiness-dir-value');
    const readinessTerminalBtn = byId('readiness-terminal');
    const readinessTerminalValue = byId('readiness-terminal-value');
    const readinessConn1 = byId('readiness-conn-1');
    const readinessConn2 = byId('readiness-conn-2');
    const cmdStrip = byId('launcher-cmd-strip');
    const cmdBar = byId('launcher-cmd-bar');
    const previewCode = byId('launcher-preview-code');
    const inlineCopyBtn = byId('launcher-inline-copy');
    const expandBtn = byId('launcher-cmd-expand');
    const launchBtn = byId('launcher-launch-btn');
    const copyBtn = byId('launcher-copy-btn');
    const statusEl = byId('launcher-status');

    const STORAGE_TOOL_KEY = 'modelcat.launcher.tool';
    const STORAGE_DIR_KEY = 'modelcat.launcher.projectDir';
    const STORAGE_RECENT_KEY = 'modelcat.launcher.recentDirs';
    const STORAGE_MODEL_PREFIX = 'modelcat.launcher.model.';
    const STORAGE_EMBEDDED_PROXY_KEY = 'modelcat.launcher.embeddedProxy';
    const AUTO_MODEL_SENTINEL = '__auto__';
    const EMBEDDED_TERMINAL_ID = 'embedded';
    const EMBEDDED_TERMINAL_ENTRY = {
        id: EMBEDDED_TERMINAL_ID,
        name: '内置终端',
        available: true,
        embedded: true,
    };
    const VALID_TOOLS = ['agy', 'codex', 'claude'];

    function normalizeToolId(raw) {
        const clean = String(raw || '').trim().toLowerCase();
        if (clean === 'claude_code') return 'claude';
        return VALID_TOOLS.includes(clean) ? clean : '';
    }

    let api = null;
    let notify = () => {};
    let callbacks = {};
    let latestSnapshot = null;
    let hostTargetMode = '';

    const storedTool = normalizeToolId(readStorage(STORAGE_TOOL_KEY));
    let activeTool = storedTool || 'agy';
    let userPickedTool = Boolean(storedTool);
    let userInteractedTool = false;
    const userPickedModelTools = new Set();
    let userToggledEmbeddedProxy = false;
    const rememberedModels = {};
    for (const t of VALID_TOOLS) {
        const localSaved = readStorage(STORAGE_MODEL_PREFIX + t);
        if (localSaved) rememberedModels[t] = localSaved;
    }
    const storedEmbeddedProxyRaw = readStorage(STORAGE_EMBEDDED_PROXY_KEY);
    let rememberedEmbeddedProxy = storedEmbeddedProxyRaw === 'true'
        ? true
        : (storedEmbeddedProxyRaw === 'false' ? false : null);
    let smartDefaultApplied = false;
    let terminals = [EMBEDDED_TERMINAL_ENTRY];
    let selectedTerminal = EMBEDDED_TERMINAL_ID;
    let terminalsLoaded = false;
    let terminalsError = '';
    let loadingTerminals = false;
    let embeddedProxyStatus = null;
    let modelSignature = '';
    let previewTimer = 0;
    let previewController = null;
    let previewLoading = false;
    let previewError = '';
    let previewErrorIsDir = false;
    let lastValidPlan = false;
    let hasUsableAccount = false;
    let hasAnyToolAccount = false;
    let allowEmptyAutoModel = true;
    let stalePaidFallback = false;
    let latestAccountStats = {
        total: 0,
        enabled: 0,
        disabled: 0,
        healthy: 0,
        cooling: 0,
        authFailed: 0,
        issues: 0,
        oauthCount: 0,
        apiCount: 0,
        officialApiCount: 0,
        customApiCount: 0,
        oauthTotalCount: 0,
        apiTotalCount: 0,
        catTotalCount: 0,
        catCount: 0,
        catSelfFreeCount: 0,
        catPaidCount: 0,
        hasDirect: false,
    };
    let latestPooledItems = [];
    let cmdExpanded = false;
    let launching = false;
    let copying = false;
    let statusTimer = 0;
    let copyTimer = 0;

    const isCatConn = conn => conn?.protocol === 'cat_platform';
    const isOAuthConn = conn => Boolean(
        conn?.oauth
        || conn?.protocol === 'antigravity'
        || conn?.source_kind === 'oauth_codex'
        || conn?.source_kind === 'oauth_antigravity'
        || conn?.source_kind === 'oauth_claude'
    );
    const isOfficialApiConn = conn => !isOAuthConn(conn) && (
        conn?.source_kind === 'openai_api'
        || conn?.source_kind === 'anthropic_api'
        || conn?.source_kind === 'gemini_api'
    );

    function isDirectToolConn(conn, tool) {
        if (!conn || isCatConn(conn)) return false;
        if (tool === 'agy') {
            return conn.protocol === 'antigravity' || conn.protocol === 'gemini_api_key';
        }
        if (tool === 'codex') {
            return conn.source_kind === 'oauth_codex' || conn.protocol === 'responses';
        }
        if (tool === 'claude') {
            return conn.source_kind === 'oauth_claude' || conn.protocol === 'messages';
        }
        return false;
    }

    function catModelMatchesTool(model, tool) {
        const wires = Array.isArray(model?.wires)
            ? model.wires.map(w => String(w || '').toLowerCase()).filter(Boolean)
            : (model?.wire ? [String(model.wire).toLowerCase()] : []);
        const expectedWire = tool === 'agy' ? 'gemini' : (tool === 'codex' ? 'responses' : 'messages');
        if (wires.length > 0) return wires.includes(expectedWire);
        const raw = String(model?.name || model?.invoke_model || '').toLowerCase();
        if (!raw) return false;
        if (tool === 'agy') return raw.includes('gemini');
        if (tool === 'codex') return /(^|\/)(gpt-|codex|o[134](-|$))/.test(raw);
        if (tool === 'claude') return raw.includes('claude');
        return false;
    }

    function isCatModelUsable(model) {
        return model?.available !== false && model?.online !== false;
    }

    function isCatSelfFree(model) {
        if (model?.source != null && String(model.source).trim() !== '') {
            return model.source === 'self_free';
        }
        return String(model?.invoke_model || model?.name || '').startsWith('my/');
    }

    function getClaudeApiInfo(snapshot) {
        const raw = snapshot?.claude_api;
        const models = (raw && !raw.error && Array.isArray(raw.models))
            ? raw.models.map(m => String(m || '').trim()).filter(Boolean)
            : [];
        return {
            exists: models.length > 0,
            active: models.length > 0 && !raw.paused,
            models,
        };
    }

    function isAllAuthFailed() {
        return hasUsableAccount
            && latestAccountStats.healthy === 0
            && latestAccountStats.cooling === 0
            && latestAccountStats.authFailed > 0;
    }

    function isAccountReady() {
        return hasUsableAccount && !isAllAuthFailed();
    }

    function isModelSelectionMissing() {
        if (!hasUsableAccount) return false;
        if (modelSelect.value.trim()) return false;
        return !allowEmptyAutoModel || !latestAccountStats.hasDirect || stalePaidFallback;
    }

    function isRemoteTarget() {
        if (hostTargetMode === 'remote_vps' || hostTargetMode === 'legacy_vm') return true;
        if (latestSnapshot?.vm_workspace === true) return true;
        const host = location.hostname;
        if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return true;
        return false;
    }

    function toolLabel(tool = activeTool) {
        if (tool === 'codex') return 'Codex';
        if (tool === 'claude') return 'Claude Code';
        return 'AGY';
    }

    function endpointBase(tool = activeTool) {
        if (tool === 'codex') return '/api/launcher/codex';
        if (tool === 'claude') return '/api/launcher/claude';
        return '/api/launcher/agy';
    }

    function openModelConfig(forAdd = false) {
        if (forAdd) {
            callbacks.openPool?.('all', 'picker');
            return;
        }
        let filter = 'all';
        if (activeTool === 'codex') {
            const oauthOnly = latestAccountStats.enabled > 0
                ? (latestAccountStats.oauthCount > 0 && latestAccountStats.apiCount === 0 && latestAccountStats.catCount === 0)
                : (latestAccountStats.oauthTotalCount > 0 && latestAccountStats.apiTotalCount === 0 && latestAccountStats.catTotalCount === 0);
            filter = oauthOnly ? 'subscription' : 'all';
        } else if (activeTool === 'agy') {
            const directOnly = latestAccountStats.enabled > 0
                ? (latestAccountStats.hasDirect && latestAccountStats.catCount === 0)
                : (latestAccountStats.hasDirect && latestAccountStats.catTotalCount === 0);
            filter = directOnly ? 'subscription' : 'all';
        }
        callbacks.openPool?.(filter, null);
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

    function normalizeDirForStorage(raw) {
        const clean = String(raw || '').trim();
        if (!clean) return '';
        if (clean === '/') return '/';
        const stripped = clean.replace(/\/+$/, '');
        return stripped || '/';
    }

    function readRecentDirs() {
        try {
            const parsed = JSON.parse(localStorage.getItem(STORAGE_RECENT_KEY) || '[]');
            if (!Array.isArray(parsed)) return [];
            const seen = new Set();
            const out = [];
            for (const item of parsed) {
                if (typeof item !== 'string') continue;
                const norm = normalizeDirForStorage(item);
                if (!norm || seen.has(norm)) continue;
                seen.add(norm);
                out.push(norm);
                if (out.length >= 4) break;
            }
            return out;
        } catch {
            return [];
        }
    }

    let persistDirTimer = null;

    function persistProjectDirToBackend(dir, { recordRecent = false } = {}) {
        const clean = normalizeDirForStorage(dir);
        writeStorage(STORAGE_DIR_KEY, clean);
        if (!api || isRemoteTarget()) return;
        clearTimeout(persistDirTimer);
        persistDirTimer = setTimeout(() => {
            void api('/api/launcher/project-dir', {
                project_dir: clean,
                record_recent: Boolean(recordRecent),
            }).catch(() => {});
        }, 120);
    }

    function persistLauncherPrefs(patch = {}) {
        const payload = {};
        if (patch.tool) {
            const normTool = normalizeToolId(patch.tool);
            if (normTool && typeof patch.model === 'string') {
                const cleanModel = patch.model.trim();
                rememberedModels[normTool] = cleanModel;
                writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
                payload.tool = normTool;
                payload.model = cleanModel;
            }
        }
        if (patch.last_tool) {
            const normLast = normalizeToolId(patch.last_tool);
            if (normLast) {
                writeStorage(STORAGE_TOOL_KEY, normLast);
                payload.last_tool = normLast;
            }
        }
        if (typeof patch.embedded_proxy === 'boolean') {
            rememberedEmbeddedProxy = patch.embedded_proxy;
            writeStorage(STORAGE_EMBEDDED_PROXY_KEY, patch.embedded_proxy ? 'true' : 'false');
            payload.embedded_proxy = patch.embedded_proxy;
        }
        if (!api || isRemoteTarget() || Object.keys(payload).length === 0) return;
        void api('/api/launcher/preferences', payload).catch(() => {});
    }

    function rememberRecentDir(dir, syncBackend = true) {
        const clean = normalizeDirForStorage(dir);
        if (!clean) return;
        const list = [clean, ...readRecentDirs().filter(item => normalizeDirForStorage(item) !== clean)].slice(0, 6);
        writeStorage(STORAGE_RECENT_KEY, JSON.stringify(list));
        writeStorage(STORAGE_DIR_KEY, clean);
        renderRecentDirs();
        if (syncBackend) persistProjectDirToBackend(clean, { recordRecent: true });
    }

    function pathBasename(dir) {
        const trimmed = dir.replace(/\/+$/, '');
        if (!trimmed) return '/';
        const parts = trimmed.split('/');
        return parts[parts.length - 1] || trimmed;
    }

    function shellQuote(arg) {
        return "'" + String(arg).replace(/'/g, "'\\''") + "'";
    }

    function tomlEscapeBasic(value) {
        return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    }

    function isPinnedClaudeModel(model) {
        return model.startsWith('connection/')
            || model.startsWith('cat/')
            || model.startsWith('my/')
            || model.startsWith('pin/');
    }

    function isValidScopeSegment(seg) {
        return Boolean(seg)
            && seg.length <= 128
            && seg !== '.'
            && seg !== '..'
            && !seg.includes('..')
            && /^[A-Za-z0-9._-]+$/.test(seg);
    }

    function isValidCatScopeSlug(seg) {
        return isValidScopeSegment(seg)
            && !['my', 'cat', 'pin', 'pool', 'connection', 'models', 'v1', 'v1beta', 'r'].includes(seg);
    }

    function isValidRouteScopePrefix(prefix) {
        const clean = String(prefix || '').trim();
        if (clean === '/r/my' || clean === '/r/cat') return true;
        if (clean.startsWith('/r/pin/')) {
            const slug = clean.slice('/r/pin/'.length);
            return !slug.includes('/') && isValidScopeSegment(slug);
        }
        if (clean.startsWith('/r/cat/')) {
            const rest = clean.slice('/r/cat/'.length);
            if (rest.endsWith('/my')) {
                const slug = rest.slice(0, -3);
                return !slug.includes('/') && isValidCatScopeSlug(slug);
            }
            return !rest.includes('/') && isValidCatScopeSlug(rest);
        }
        return false;
    }

    function isValidBareModel(bare) {
        const clean = String(bare || '').trim();
        return Boolean(clean)
            && clean !== '.'
            && clean !== '..'
            && !clean.startsWith('/')
            && !clean.split('/').some(seg => !seg || seg === '.' || seg === '..');
    }

    function resolveModelOptionRoute(kind, cliModel, modelObj = null) {
        const value = String(cliModel || '').trim();
        if (kind === 'local') {
            return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
        }

        const serverScope = String(modelObj?.route_scope || '').trim();
        const serverBare = String(modelObj?.bare_model || '').trim();
        if (serverScope && serverBare && isValidRouteScopePrefix(serverScope) && isValidBareModel(serverBare)) {
            return { routeKind: kind, scopePrefix: serverScope, bareModel: serverBare, pinned: true };
        }

        if (kind === 'pin') {
            if (value.startsWith('pin/')) {
                const rest = value.slice(4);
                const slash = rest.indexOf('/');
                if (slash > 0) {
                    const slug = rest.slice(0, slash);
                    const bare = rest.slice(slash + 1);
                    if (isValidScopeSegment(slug) && isValidBareModel(bare)) {
                        return { routeKind: 'pin', scopePrefix: '/r/pin/' + slug, bareModel: bare, pinned: true };
                    }
                }
            }
            return { routeKind: 'pin', scopePrefix: '', bareModel: value, pinned: true };
        }

        if (kind === 'cat_my') {
            if (value.startsWith('my/')) {
                const bare = value.slice(3);
                if (isValidBareModel(bare)) {
                    return { routeKind: 'cat_my', scopePrefix: '/r/my', bareModel: bare, pinned: true };
                }
            } else if (value.startsWith('cat/')) {
                const rest = value.slice(4);
                const marker = rest.indexOf('/my/');
                if (marker > 0) {
                    const slug = rest.slice(0, marker);
                    const bare = rest.slice(marker + 4);
                    if (isValidCatScopeSlug(slug) && isValidBareModel(bare)) {
                        return { routeKind: 'cat_my', scopePrefix: '/r/cat/' + slug + '/my', bareModel: bare, pinned: true };
                    }
                }
            }
            return { routeKind: 'cat_my', scopePrefix: '', bareModel: value, pinned: true };
        }

        if (kind === 'cat_paid') {
            const expectedBare = String(modelObj?.invoke_model || modelObj?.name || '')
                .trim()
                .replace(/^models\//, '');
            if (value.startsWith('cat/')) {
                if (expectedBare && value === 'cat/' + expectedBare && isValidBareModel(expectedBare)) {
                    return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: expectedBare, pinned: true };
                }
                if (expectedBare && value.endsWith('/' + expectedBare)) {
                    const slug = value.slice(4, value.length - expectedBare.length - 1);
                    if (!slug.includes('/') && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
                        return { routeKind: 'cat_paid', scopePrefix: '/r/cat/' + slug, bareModel: expectedBare, pinned: true };
                    }
                }
                const rest = value.slice(4);
                const slash = rest.indexOf('/');
                if (expectedBare && slash > 0) {
                    const slug = rest.slice(0, slash);
                    const afterSlug = rest.slice(slash + 1);
                    if (
                        isValidCatScopeSlug(slug)
                        && afterSlug.startsWith(expectedBare + '-')
                        && isValidBareModel(afterSlug)
                    ) {
                        return { routeKind: 'cat_paid', scopePrefix: '/r/cat/' + slug, bareModel: afterSlug, pinned: true };
                    }
                }
                if (isValidBareModel(rest)) {
                    return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: rest, pinned: true };
                }
            }
            return { routeKind: 'cat_paid', scopePrefix: '', bareModel: value, pinned: true };
        }

        return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
    }

    const STORAGE_CROSS_POOL_AUTO_KEY = 'modelcat.launcher.crossPoolAuto';
    let crossPoolAutoEnabled = readStorage(STORAGE_CROSS_POOL_AUTO_KEY) !== '0';
    let crossPoolBox = null;
    let crossPoolToggle = null;

    function hasMultiPoolForCurrentTool() {
        const st = latestAccountStats;
        if (!st) return false;
        const hasDirectOwned = (st.oauthCount || 0) > 0 || (st.apiCount || 0) > 0;
        const hasSelfFree = (st.catSelfFreeCount || 0) > 0;
        const hasCatPaid = (st.catPaidCount || 0) > 0;
        return ((hasDirectOwned || hasSelfFree) && hasCatPaid) || (hasDirectOwned && hasSelfFree);
    }

    function isCrossPoolAutoEffective() {
        if (!crossPoolAutoEnabled || !hasUsableAccount || !hasMultiPoolForCurrentTool()) {
            return false;
        }
        const raw = String(modelSelect?.value || '').trim();
        if (raw.startsWith('connection/') || raw.startsWith('pool/')) {
            return false;
        }
        const meta = selectedModelRouteMeta();
        if (meta && meta.routeKind === 'local' && isPinnedClaudeModel(meta.bareModel || raw)) {
            return false;
        }
        return true;
    }

    function ensureCrossPoolToggleMounted() {
        if (crossPoolBox && crossPoolToggle) return;
        const ctaRow = launchBtn?.closest('.launcher-cta-row');
        if (!ctaRow) return;
        let toggleGroup = ctaRow.querySelector('.launcher-cta-toggles');
        if (!toggleGroup) {
            toggleGroup = document.createElement('div');
            toggleGroup.className = 'launcher-cta-toggles';
            toggleGroup.style.display = 'inline-flex';
            toggleGroup.style.alignItems = 'center';
            toggleGroup.style.gap = '8px';
            toggleGroup.style.flexWrap = 'wrap';
            toggleGroup.style.marginLeft = 'auto';
            ctaRow.append(toggleGroup);
        }

        const label = document.createElement('label');
        label.id = 'launcher-cross-pool-box';
        label.className = 'launcher-proxy-inline';
        label.style.marginLeft = '0';
        label.htmlFor = 'launcher-cross-pool-toggle';
        label.title = '开启后会话内 /model 可自由切自有与 CAT 付费（自有优先，429 绝不自动扣费）；关闭则锁定当前单池/单账号';
        label.hidden = true;

        const input = document.createElement('input');
        input.id = 'launcher-cross-pool-toggle';
        input.type = 'checkbox';
        input.setAttribute('switch', '');
        input.setAttribute('role', 'switch');
        input.setAttribute('aria-label', '会话内自由切模型');
        input.checked = crossPoolAutoEnabled;

        const text = document.createElement('span');
        text.textContent = '自由切模型';

        label.append(input, text);
        toggleGroup.append(label);

        if (embeddedProxyBox && embeddedProxyBox.parentElement !== toggleGroup) {
            embeddedProxyBox.style.marginLeft = '0';
            toggleGroup.append(embeddedProxyBox);
        }

        input.addEventListener('change', () => {
            crossPoolAutoEnabled = Boolean(input.checked);
            writeStorage(STORAGE_CROSS_POOL_AUTO_KEY, crossPoolAutoEnabled ? '1' : '0');
            renderCrossPoolAutoUi();
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                void refreshPreview({ preserveValid: true });
            }
        });

        crossPoolBox = label;
        crossPoolToggle = input;
    }

    function renderCrossPoolAutoUi() {
        ensureCrossPoolToggleMounted();
        const showToggle = Boolean(hasUsableAccount && hasMultiPoolForCurrentTool());
        if (crossPoolBox) crossPoolBox.hidden = !showToggle;
        if (crossPoolToggle) crossPoolToggle.checked = crossPoolAutoEnabled;

        if (!modelHint) return;
        const existingNote = modelHint.querySelector('[data-cross-pool-note="true"]');
        if (isCrossPoolAutoEffective()) {
            const note = existingNote || document.createElement('span');
            note.dataset.crossPoolNote = 'true';
            note.className = 'launcher-cross-pool-note';
            note.textContent = '会话内 /model 自由切（自有优先）';
            note.title = '会话内 /model 可自由切自有与 CAT 付费（自有优先，429 绝不自动扣费）';
            note.style.fontSize = '11.5px';
            note.style.color = 'var(--muted)';
            note.style.whiteSpace = 'nowrap';
            if (!existingNote) {
                const manageLink = modelHint.querySelector('.launcher-pool-link');
                if (manageLink) modelHint.insertBefore(note, manageLink);
                else modelHint.append(note);
            }
        } else if (existingNote) {
            existingNote.remove();
        }
    }

    function splitRemoteLauncherRouteScope(baseOrigin, model, routeMeta = null) {
        const cleanOrigin = String(baseOrigin || '').replace(/\/+$/, '');
        const trimmed = String(model || '').trim();
        const fallbackPinned = routeMeta && typeof routeMeta === 'object'
            ? Boolean(routeMeta.pinned)
            : isPinnedClaudeModel(trimmed);
        if (!cleanOrigin || latestSnapshot?.scoped_route_prefixes !== true) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        if (isCrossPoolAutoEffective() && latestSnapshot?.auto_route_prefix === true) {
            if (!trimmed) {
                return { baseUrl: cleanOrigin + '/r/auto', model: '', pinned: false };
            }
            if (trimmed.startsWith('connection/') || trimmed.startsWith('pool/')) {
                return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
            }
            if (routeMeta && typeof routeMeta === 'object') {
                const bare = String(routeMeta.bareModel || trimmed).trim();
                if (routeMeta.routeKind === 'local' && isPinnedClaudeModel(bare)) {
                    return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
                }
                const pinHelpers = routeMeta.routeKind !== 'cat_paid';
                if (isValidBareModel(bare)) {
                    return { baseUrl: cleanOrigin + '/r/auto', model: bare, pinned: pinHelpers };
                }
            } else if (isValidBareModel(trimmed) && !isPinnedClaudeModel(trimmed)) {
                return { baseUrl: cleanOrigin + '/r/auto', model: trimmed, pinned: true };
            }
        }
        if (!trimmed) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        if (routeMeta && typeof routeMeta === 'object') {
            const scopePrefix = String(routeMeta.scopePrefix || '').trim();
            const bare = String(routeMeta.bareModel || trimmed).trim();
            if (scopePrefix && isValidRouteScopePrefix(scopePrefix) && isValidBareModel(bare)) {
                return { baseUrl: cleanOrigin + scopePrefix, model: bare, pinned: Boolean(routeMeta.pinned) };
            }
            return { baseUrl: cleanOrigin, model: trimmed, pinned: Boolean(routeMeta.pinned) };
        }
        return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
    }

    function selectedModelRouteMeta() {
        const opt = modelSelect?.selectedOptions?.[0]
            || (modelSelect?.options && modelSelect.selectedIndex >= 0 ? modelSelect.options[modelSelect.selectedIndex] : null);
        if (!opt || !opt.dataset?.routeKind) return null;
        return {
            routeKind: opt.dataset.routeKind,
            scopePrefix: opt.dataset.scopePrefix || '',
            bareModel: opt.dataset.bareModel || opt.value || '',
            pinned: opt.dataset.pinned === '1',
        };
    }

    function buildRemoteShellCommand(apiKey) {
        const dir = projectDirInput.value.trim();
        const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
        const rawModel = modelSelect.value.trim();
        const { baseUrl: scopedOrigin, model, pinned } = splitRemoteLauncherRouteScope(
            origin,
            rawModel,
            selectedModelRouteMeta()
        );
        const parts = [];
        if (dir) parts.push('cd ' + shellQuote(dir) + ' &&');
        if (activeTool === 'codex') {
            const baseUrl = scopedOrigin + '/v1';
            const providerTable = 'model_providers.modelcat={ name="ModelCat", base_url="'
                + tomlEscapeBasic(baseUrl)
                + '", env_key="MODELCAT_API_KEY", wire_api="responses" }';
            const cmd = [
                'MODELCAT_API_KEY=' + shellQuote(apiKey),
                'codex',
                '-c', shellQuote('model_provider="modelcat"'),
                '-c', shellQuote(providerTable),
            ];
            if (model) cmd.push('-m', shellQuote(model));
            parts.push(cmd.join(' '));
        } else if (activeTool === 'claude') {
            const cmd = [
                'env', '-u', 'ANTHROPIC_API_KEY',
                'ANTHROPIC_AUTH_TOKEN=' + shellQuote(apiKey),
                'ANTHROPIC_BASE_URL=' + shellQuote(scopedOrigin),
            ];
            if (model) {
                if (pinned) {
                    cmd.push('ANTHROPIC_DEFAULT_HAIKU_MODEL=' + shellQuote(model));
                }
                cmd.push('ANTHROPIC_MODEL=' + shellQuote(model));
                if (pinned) {
                    cmd.push('ANTHROPIC_SMALL_FAST_MODEL=' + shellQuote(model));
                }
            }
            cmd.push('CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=' + shellQuote('1'));
            cmd.push('claude');
            if (model) cmd.push('--model', shellQuote(model));
            parts.push(cmd.join(' '));
        } else {
            const settings = { model_provider: 'gemini' };
            if (model) settings.model = model;
            const cmd = [
                'GEMINI_API_KEY=' + shellQuote(apiKey),
                'GOOGLE_GEMINI_BASE_URL=' + shellQuote(scopedOrigin),
                'agy',
                '--settings', shellQuote(JSON.stringify(settings)),
            ];
            parts.push(cmd.join(' '));
        }
        return parts.join(' ');
    }

    function isDirectoryPreviewError(error) {
        if (!error || error.status === 404) return false;
        const msg = String(error.message || error || '').toLowerCase();
        return msg.includes('project_dir')
            || msg.includes('not a directory')
            || msg.includes('does not exist')
            || msg.includes('no such file')
            || msg.includes('目录')
            || msg.includes('路径');
    }

    function invalidatePlan() {
        lastValidPlan = false;
        previewError = '';
        previewErrorIsDir = false;
        updateActionButtons();
    }

    function setCmdExpanded(expanded) {
        cmdExpanded = Boolean(expanded);
        if (cmdBar) cmdBar.dataset.expanded = String(cmdExpanded);
        if (expandBtn) {
            expandBtn.textContent = cmdExpanded ? '收起' : '展开';
            expandBtn.setAttribute('aria-expanded', String(cmdExpanded));
        }
    }

    function setReadinessNode(btn, valueEl, state, valueText, titleText) {
        if (!btn) return;
        btn.dataset.state = state;
        if (valueEl) valueEl.textContent = valueText;
        btn.title = titleText || '';
    }

    function renderReadinessAndCommandBar() {
        const remote = isRemoteTarget();
        const dir = projectDirInput.value.trim();
        const hasDir = Boolean(dir);
        const terminalReady = hasDetectedAvailableTerminal();
        const hasCommand = Boolean(previewCode?.textContent?.trim());

        const allAuthFailed = isAllAuthFailed();

        // Node 1: 模型来源
        if (!latestSnapshot) {
            setReadinessNode(readinessAccountBtn, readinessAccountValue, 'todo', '检查中', '正在读取模型来源');
        } else if (allAuthFailed) {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'error',
                '需要重新授权',
                '所有已启用的 ' + toolLabel() + ' 来源均需重新授权，点击管理上游连接'
            );
        } else if (hasUsableAccount) {
            let readyText = latestAccountStats.enabled + ' 个可用';
            let readyTitle = '已启用 ' + latestAccountStats.enabled + ' 个 ' + toolLabel() + ' 模型来源，点击管理';
            if (latestAccountStats.oauthCount === 0 && latestAccountStats.apiCount === 0 && latestAccountStats.catCount > 0) {
                readyText = latestAccountStats.catSelfFreeCount > 0 ? 'CAT 私有可用' : 'CAT 平台可用';
                readyTitle = '已就绪 CAT 平台 ' + toolLabel() + ' 模型，点击管理连接';
            } else if (latestAccountStats.oauthCount === 0 && latestAccountStats.apiCount > 0 && latestAccountStats.catCount === 0) {
                if (latestAccountStats.officialApiCount > 0 && latestAccountStats.customApiCount === 0) {
                    readyText = latestAccountStats.officialApiCount > 1
                        ? (latestAccountStats.officialApiCount + ' 个官方 API 可用')
                        : '官方 API 已就绪';
                } else if (latestAccountStats.customApiCount > 0 && latestAccountStats.officialApiCount === 0) {
                    readyText = latestAccountStats.customApiCount > 1
                        ? (latestAccountStats.customApiCount + ' 个自定义 API 可用')
                        : '自定义 API 已就绪';
                } else {
                    readyText = latestAccountStats.apiCount + ' 个 API 可用';
                }
                readyTitle = '已启用 ' + latestAccountStats.apiCount + ' 个 ' + toolLabel() + ' API 来源，点击管理';
            }
            setReadinessNode(readinessAccountBtn, readinessAccountValue, 'ready', readyText, readyTitle);
        } else if (hasAnyToolAccount) {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'warn',
                '已停用',
                '所有 ' + toolLabel() + ' 模型来源已停用或暂停，点击前往启用'
            );
        } else {
            setReadinessNode(
                readinessAccountBtn,
                readinessAccountValue,
                'warn',
                '未配置',
                '尚未配置 ' + toolLabel() + ' 模型来源，点击前往添加'
            );
        }

        // Node 2: 项目目录
        if (remote) {
            setReadinessNode(
                readinessDirBtn,
                readinessDirValue,
                'ready',
                hasDir ? pathBasename(dir) : '可选目录',
                hasDir ? dir : '远程模式目录可选，点击输入本机项目路径'
            );
        } else if (hasDir && lastValidPlan) {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'ready', pathBasename(dir), dir);
        } else if (hasDir && previewLoading) {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'todo', '校验中…', dir);
        } else if (hasDir && previewError) {
            if (previewErrorIsDir) {
                setReadinessNode(readinessDirBtn, readinessDirValue, 'error', '目录无效', previewError);
            } else {
                setReadinessNode(readinessDirBtn, readinessDirValue, 'warn', pathBasename(dir), previewError);
            }
        } else {
            setReadinessNode(readinessDirBtn, readinessDirValue, 'todo', '选择目录', '点击选择或输入项目目录');
        }

        // Node 3: 终端
        if (remote) {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'ready', '本机执行', '远程节点模式：复制命令后在本机终端运行');
        } else if (terminalReady) {
            const termName = terminalDisplayName();
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'ready', termName, '当前终端：' + termName);
        } else if (loadingTerminals && !terminalsLoaded) {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'todo', '检测中…', '正在检测本机终端');
        } else {
            setReadinessNode(readinessTerminalBtn, readinessTerminalValue, 'warn', '未检测到', terminalsError || '未检测到可用本机终端，点击刷新重试');
        }

        if (readinessConn1) readinessConn1.dataset.done = String(readinessAccountBtn?.dataset.state === 'ready');
        if (readinessConn2) readinessConn2.dataset.done = String(readinessDirBtn?.dataset.state === 'ready');

        const accountReady = isAccountReady();
        const modelMissing = isModelSelectionMissing();
        const readyForTerminalBar = remote
            ? (accountReady && !modelMissing && hasCommand)
            : (accountReady && !modelMissing && hasDir && lastValidPlan && terminalReady && hasCommand);
        const hideReadiness = readyForTerminalBar
            || (!remote && !latestSnapshot && !previewError)
            || (!remote && previewLoading && accountReady && !modelMissing && hasDir && terminalReady && !previewError);

        if (readinessStrip) readinessStrip.hidden = hideReadiness;
        if (cmdStrip) cmdStrip.hidden = !(remote && readyForTerminalBar);
        if (!readyForTerminalBar && cmdExpanded) setCmdExpanded(false);
        if (readinessErrorEl) {
            const errText = (!readyForTerminalBar && !remote && previewError) ? previewError : '';
            readinessErrorEl.textContent = errText;
            readinessErrorEl.hidden = !errText;
        }
        if (inlineCopyBtn) inlineCopyBtn.disabled = copyBtn.disabled;
    }

    function normalizeDirForMatch(value) {
        const clean = String(value || '').trim();
        if (!clean) return '';
        return clean === '/' ? '/' : clean.replace(/\/+$/, '');
    }

    function renderRecentDirs() {
        const recent = readRecentDirs();
        const current = normalizeDirForMatch(projectDirInput.value);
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
            const normalizedDir = normalizeDirForMatch(dir);
            chip.setAttribute('aria-pressed', String(Boolean(current) && normalizedDir === current));
            chip.addEventListener('click', () => {
                projectDirInput.value = dir;
                rememberRecentDir(dir, true);
                setStatus('');
                invalidatePlan();
                void refreshPreview();
            });
            recentDirsBox.append(chip);
        }
    }

    function setStatus(message, state = '', meta = null) {
        clearTimeout(statusTimer);
        const text = message || '';
        statusEl.replaceChildren();
        if (text) {
            statusEl.append(document.createTextNode(text));
            const reason = String(meta?.egress_reason || '').trim().toLowerCase();
            const isProxyError = meta?.code === 'proxy_unavailable'
                || Boolean(reason)
                || text.includes('防封专线');
            if (isProxyError) {
                if ((reason === 'quota_exhausted' || reason === 'seat_expired')
                    && typeof callbacks.getCatEgressUrl === 'function') {
                    const link = document.createElement('a');
                    link.className = 'egress-inline-link';
                    link.href = callbacks.getCatEgressUrl();
                    link.target = '_blank';
                    link.rel = 'noopener noreferrer';
                    link.textContent = '续费 / 加油包 ↗';
                    statusEl.append(' ', link);
                } else if (typeof callbacks.openEgress === 'function') {
                    const link = document.createElement('button');
                    link.type = 'button';
                    link.className = 'egress-inline-link';
                    link.textContent = '前往防封专线 →';
                    link.addEventListener('click', () => callbacks.openEgress());
                    statusEl.append(' ', link);
                }
            }
        }
        if (state) statusEl.dataset.state = state;
        else delete statusEl.dataset.state;
        if (text && state !== 'error') {
            statusTimer = setTimeout(() => {
                if (statusEl.textContent === text) {
                    statusEl.replaceChildren();
                    delete statusEl.dataset.state;
                }
            }, 5000);
        }
    }

    function isEmbeddedTerminalSelected() {
        return selectedTerminal === EMBEDDED_TERMINAL_ID;
    }

    function hasDetectedAvailableTerminal() {
        if (isEmbeddedTerminalSelected()) return true;
        return terminalsLoaded && terminals.some(item => item.available && item.id === selectedTerminal);
    }

    function terminalDisplayName(id = selectedTerminal) {
        if (id === EMBEDDED_TERMINAL_ID) return '内置终端';
        const found = terminals.find(item => item.id === id);
        if (found) return found.name === 'Terminal.app' ? 'Terminal' : found.name;
        return '';
    }

    function updatePrimaryButtonLabel() {
        const tool = toolLabel();
        const term = hasDetectedAvailableTerminal() ? terminalDisplayName() : '';
        let text;
        if (launching) {
            text = '正在启动 ' + tool + '…';
        } else if (isRemoteTarget()) {
            text = '仅本机支持启动 ' + tool;
        } else if (isEmbeddedTerminalSelected()) {
            text = '启动 ' + tool;
        } else if (term) {
            text = '在 ' + term + ' 中启动 ' + tool;
        } else {
            text = '启动 ' + tool;
        }
        launchBtn.replaceChildren(document.createTextNode(text));
        window.modelcatVisuals?.setIcon?.(launchBtn, 'play');
    }

    function renderEmbeddedProxyUi() {
        const available = Boolean(embeddedProxyStatus?.available);
        const reason = String(embeddedProxyStatus?.egress_reason || '').trim().toLowerCase();
        const hasPolicyBlock = Boolean(reason && reason !== 'unconfigured');
        const userWantsProxy = Boolean(
            (userToggledEmbeddedProxy && embeddedProxyToggle?.checked)
            || (!userToggledEmbeddedProxy && rememberedEmbeddedProxy === true)
        );
        const show = !isRemoteTarget() && isEmbeddedTerminalSelected() && (available || hasPolicyBlock || userWantsProxy);
        if (embeddedProxyBox) embeddedProxyBox.hidden = !show;
        if (embeddedProxyToggle) {
            if (!show) {
                embeddedProxyToggle.checked = false;
            } else if (!userToggledEmbeddedProxy && typeof rememberedEmbeddedProxy === 'boolean') {
                embeddedProxyToggle.checked = rememberedEmbeddedProxy;
            }
        }
        if (!embeddedProxyBadge) return;
        if (!show || !embeddedProxyStatus) {
            embeddedProxyBadge.hidden = true;
            return;
        }
        if (!available && hasPolicyBlock) {
            const blockLabel = reason === 'quota_exhausted'
                ? '流量已用尽'
                : reason === 'seat_expired'
                    ? '已到期'
                    : reason === 'node_offline'
                        ? '节点不可用'
                        : '不可用';
            embeddedProxyBadge.hidden = false;
            embeddedProxyBadge.textContent = blockLabel;
            embeddedProxyBadge.dataset.state = 'warn';
            embeddedProxyBadge.title = embeddedProxyStatus.note || '';
            return;
        }
        const tier = String(embeddedProxyStatus.tier || '').toLowerCase();
        const tierText = tier === 'dedicated' ? '独享' : (tier === 'shared' ? '共享' : '');
        const regionText = embeddedProxyStatus.region ? String(embeddedProxyStatus.region).toUpperCase() : '';
        const detail = [regionText, tierText].filter(Boolean).join(' · ');
        if (detail) {
            embeddedProxyBadge.hidden = false;
            embeddedProxyBadge.textContent = detail;
            embeddedProxyBadge.dataset.state = 'ready';
        } else {
            embeddedProxyBadge.hidden = true;
        }
        embeddedProxyBadge.title = embeddedProxyStatus.note || '';
    }

    async function refreshEmbeddedProxyStatus() {
        if (!api || isRemoteTarget()) return;
        try {
            embeddedProxyStatus = await api('/api/terminal/proxy-status');
        } catch {
            embeddedProxyStatus = null;
        }
        renderEmbeddedProxyUi();
    }

    function updateRemoteModeUi() {
        const remote = isRemoteTarget();
        if (remoteNotice) remoteNotice.hidden = !remote;
        if (terminalField) terminalField.hidden = remote;
        if (copyBtn) copyBtn.hidden = false;
        renderEmbeddedProxyUi();
        const canPickDir = Boolean(window.modelcatNavigation?.canPickProjectDir?.());
        chooseDirBtn.hidden = !canPickDir;
        projectDirInput.placeholder = remote
            ? '可选：输入本机项目目录（用于本机终端 cd，不会发送到远程节点）'
            : '/Users/you/workspace/my-project';
    }

    function updateActionButtons() {
        updateRemoteModeUi();
        const remote = isRemoteTarget();
        const hasDir = Boolean(projectDirInput.value.trim());
        const terminalReady = hasDetectedAvailableTerminal();
        const allAuthFailed = isAllAuthFailed();
        const accountReady = isAccountReady();
        const modelMissing = isModelSelectionMissing();
        const modelMissingReason = stalePaidFallback
            ? '原已选模型当前离线，请手动确认目标模型'
            : '请先手动选择目标模型';

        if (remote) {
            launchBtn.disabled = true;
            launchBtn.title = '当前连接远程节点：请点击「复制命令」并在本机终端运行';
            copyBtn.disabled = !api || !accountReady || modelMissing || copying;
            copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!hasUsableAccount
                    ? ('请先配置可用的 ' + toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : '复制命令到本机终端运行'));
        } else {
            launchBtn.disabled = !api || !accountReady || modelMissing || !hasDir || !lastValidPlan || !terminalReady || launching;
            if (allAuthFailed) {
                launchBtn.title = '所有已启用模型来源均需重新授权';
            } else if (!hasUsableAccount) {
                launchBtn.title = '请先配置并启用至少一个 ' + toolLabel() + ' 模型来源';
            } else if (modelMissing) {
                launchBtn.title = modelMissingReason;
            } else if (!terminalReady) {
                launchBtn.title = terminalsError || '尚未检测到可用终端，请点击刷新重试';
            } else if (!hasDir) {
                launchBtn.title = '请先输入或选择项目目录';
            } else if (!lastValidPlan) {
                launchBtn.title = '请等待启动命令校验通过';
            } else {
                launchBtn.title = '';
            }
            copyBtn.disabled = !api || !accountReady || modelMissing || !hasDir || !lastValidPlan || copying;
            copyBtn.title = allAuthFailed
                ? '所有已启用模型来源均需重新授权'
                : (!hasUsableAccount
                    ? ('请先配置可用的 ' + toolLabel() + ' 模型来源')
                    : (modelMissing ? modelMissingReason : ''));
        }
        updatePrimaryButtonLabel();
        renderCrossPoolAutoUi();
        renderReadinessAndCommandBar();
    }

    function renderTerminalPills() {
        if (!terminalSelect) return;
        const externalAvailable = terminals.filter(item => item.id !== EMBEDDED_TERMINAL_ID && item.available);
        const ordered = [EMBEDDED_TERMINAL_ENTRY, ...externalAvailable];

        const selectedItem = ordered.find(item => item.id === selectedTerminal);
        if (!selectedItem || !selectedItem.available) {
            selectedTerminal = EMBEDDED_TERMINAL_ID;
        }

        terminalSelect.replaceChildren();
        for (const item of ordered) {
            const opt = document.createElement('option');
            opt.value = item.id;
            if (item.id === EMBEDDED_TERMINAL_ID) {
                opt.textContent = '内置终端';
            } else {
                const name = item.name === 'Terminal.app' ? 'Terminal' : item.name;
                opt.textContent = name;
            }
            terminalSelect.append(opt);
        }
        terminalSelect.value = selectedTerminal;
        updateActionButtons();
    }

    async function selectTerminal(id) {
        const entry = id === EMBEDDED_TERMINAL_ID
            ? EMBEDDED_TERMINAL_ENTRY
            : terminals.find(item => item.id === id);
        if (!id || id === selectedTerminal || (entry && !entry.available)) return;
        selectedTerminal = id;
        renderTerminalPills();
        if (id === EMBEDDED_TERMINAL_ID) {
            void refreshEmbeddedProxyStatus();
        }
        if (api) {
            try {
                await api('/api/launcher/terminals/preferred', { terminal: id });
            } catch (error) {
                setStatus('保存终端偏好失败：' + error.message, 'error');
            }
        }
        if (!isRemoteTarget() && projectDirInput.value.trim()) {
            invalidatePlan();
            schedulePreview(60);
        }
    }

    async function loadTerminals(force = false) {
        if (!api || loadingTerminals || isRemoteTarget()) return;
        if (terminalsLoaded && !force) return;
        loadingTerminals = true;
        terminalsError = '';
        refreshTerminalsBtn.disabled = true;
        renderTerminalPills();
        try {
            const data = await api('/api/launcher/terminals');
            const detected = Array.isArray(data?.terminals) ? data.terminals : [];
            terminals = [EMBEDDED_TERMINAL_ENTRY, ...detected];
            const pref = data?.preferred;
            if (pref === EMBEDDED_TERMINAL_ID) {
                selectedTerminal = EMBEDDED_TERMINAL_ID;
            } else {
                const preferredEntry = detected.find(item => item.id === pref && item.available);
                if (preferredEntry) {
                    selectedTerminal = preferredEntry.id;
                } else if (selectedTerminal !== EMBEDDED_TERMINAL_ID) {
                    const currentEntry = detected.find(item => item.id === selectedTerminal && item.available);
                    if (!currentEntry) selectedTerminal = EMBEDDED_TERMINAL_ID;
                }
            }
            terminalsLoaded = true;
            terminalsError = '';
            // Hydrate remembered project directory & recent chips from durable backend settings.
            const backendRecent = Array.isArray(data?.recent_projects)
                ? Array.from(new Set(data.recent_projects.filter(item => typeof item === 'string').map(normalizeDirForStorage).filter(Boolean)))
                : [];
            if (backendRecent.length) {
                const merged = [...backendRecent, ...readRecentDirs().filter(d => !backendRecent.includes(normalizeDirForStorage(d)))].slice(0, 6);
                writeStorage(STORAGE_RECENT_KEY, JSON.stringify(merged));
            }
            const backendDir = typeof data?.last_project_dir === 'string' ? normalizeDirForStorage(data.last_project_dir) : '';
            if (!projectDirInput.value.trim() && backendDir) {
                projectDirInput.value = backendDir;
                writeStorage(STORAGE_DIR_KEY, backendDir);
                renderRecentDirs();
                invalidatePlan();
                schedulePreview(40);
            } else {
                renderRecentDirs();
            }
            // Hydrate durable per-tool model selection, last active tool & embedded proxy preference.
            let hydratedToolOrModel = false;
            if (data?.last_models && typeof data.last_models === 'object') {
                for (const [rawTool, rawModel] of Object.entries(data.last_models)) {
                    const normTool = normalizeToolId(rawTool);
                    if (!normTool || typeof rawModel !== 'string') continue;
                    const cleanModel = rawModel.trim();
                    if (!cleanModel) continue;
                    if (!userPickedModelTools.has(normTool)) {
                        if (rememberedModels[normTool] !== cleanModel) {
                            rememberedModels[normTool] = cleanModel;
                            if (normTool === activeTool) hydratedToolOrModel = true;
                        }
                        writeStorage(STORAGE_MODEL_PREFIX + normTool, cleanModel);
                    }
                }
            }
            const backendTool = normalizeToolId(data?.last_tool);
            if (backendTool && !userInteractedTool) {
                userPickedTool = true;
                writeStorage(STORAGE_TOOL_KEY, backendTool);
                if (backendTool !== activeTool) {
                    activeTool = backendTool;
                    for (const btn of toolSwitcher.querySelectorAll('button[data-tool]')) {
                        btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
                    }
                    hydratedToolOrModel = true;
                }
            }
            if (typeof data?.embedded_proxy === 'boolean' && !userToggledEmbeddedProxy) {
                rememberedEmbeddedProxy = data.embedded_proxy;
                writeStorage(STORAGE_EMBEDDED_PROXY_KEY, data.embedded_proxy ? 'true' : 'false');
            }
            renderTerminalPills();
            if (hydratedToolOrModel && latestSnapshot) {
                invalidatePlan();
                syncModelsForTool(true);
                if (projectDirInput.value.trim()) {
                    schedulePreview(40);
                }
            }
            if (force) setStatus('已刷新本机终端列表', 'ok');
        } catch (error) {
            terminalsError = '检测外部终端失败：' + error.message;
            if (!terminalsLoaded) {
                terminals = [EMBEDDED_TERMINAL_ENTRY];
                selectedTerminal = EMBEDDED_TERMINAL_ID;
            }
            renderTerminalPills();
            setStatus(terminalsError, 'error');
        } finally {
            loadingTerminals = false;
            refreshTerminalsBtn.disabled = false;
        }
    }

    function buildPayload() {
        return {
            project_dir: projectDirInput.value.trim(),
            model: modelSelect.value || null,
            terminal: (selectedTerminal && selectedTerminal !== EMBEDDED_TERMINAL_ID) ? selectedTerminal : null,
            extra_args: [],
            cross_pool_auto: isCrossPoolAutoEffective(),
        };
    }

    function schedulePreview(delay = 200) {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(() => { void refreshPreview(); }, delay);
    }

    async function refreshPreview({ rememberOnSuccess = false, preserveValid = false } = {}) {
        clearTimeout(previewTimer);
        previewController?.abort();
        previewController = null;
        previewLoading = false;
        previewError = '';
        previewErrorIsDir = false;

        if (isModelSelectionMissing()) {
            lastValidPlan = false;
            previewCode.textContent = '';
            updateActionButtons();
            return;
        }

        if (isRemoteTarget()) {
            lastValidPlan = isAccountReady();
            previewCode.textContent = buildRemoteShellCommand('••••');
            updateActionButtons();
            return;
        }

        const dir = projectDirInput.value.trim();
        if (!dir) {
            lastValidPlan = false;
            previewCode.textContent = '';
            updateActionButtons();
            return;
        }
        if (!api) return;

        const keepValid = Boolean(preserveValid && lastValidPlan);
        const controller = new AbortController();
        previewController = controller;
        previewLoading = true;
        if (!keepValid) {
            lastValidPlan = false;
        }
        updateActionButtons();
        try {
            const plan = await api(endpointBase() + '/preview', buildPayload(), controller.signal);
            if (previewController !== controller) return;
            previewLoading = false;
            previewError = '';
            previewErrorIsDir = false;
            lastValidPlan = true;
            previewCode.textContent = plan.display_command || '';
            if (rememberOnSuccess && normalizeDirForStorage(projectDirInput.value) === normalizeDirForStorage(dir)) {
                rememberRecentDir(dir);
            }
        } catch (error) {
            if (controller.signal.aborted || previewController !== controller) return;
            previewLoading = false;
            lastValidPlan = false;
            previewCode.textContent = '';
            previewErrorIsDir = isDirectoryPreviewError(error);
            previewError = error.status === 404
                ? '当前节点尚未启用 ' + toolLabel() + ' 启动接口，请升级/重启节点后重试'
                : '无法生成启动命令：' + error.message;
        } finally {
            if (previewController === controller) {
                previewController = null;
                previewLoading = false;
                updateActionButtons();
            }
        }
    }

    function computeToolStats(snapshot, tool) {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const directAll = connections.filter(conn => isDirectToolConn(conn, tool));
        const directEnabled = directAll.filter(conn => conn.enabled !== false);

        const claudeApi = tool === 'claude'
            ? getClaudeApiInfo(snapshot)
            : { exists: false, active: false, models: [] };

        const catConns = connections.filter(isCatConn);
        const catAllForTool = [];
        const catEnabledForTool = [];
        let catSelfFreeCount = 0;
        let catPaidCount = 0;

        for (const conn of catConns) {
            const matching = (conn.models || []).filter(model => catModelMatchesTool(model, tool));
            if (!matching.length) continue;
            catAllForTool.push(conn);
            if (conn.enabled === false) continue;
            const usable = matching.filter(isCatModelUsable);
            if (!usable.length) continue;
            catEnabledForTool.push(conn);
            for (const model of usable) {
                if (isCatSelfFree(model)) catSelfFreeCount += 1;
                else catPaidCount += 1;
            }
        }

        let healthy = 0;
        let cooling = 0;
        let authFailed = 0;
        let oauthCount = 0;
        let officialApiCount = 0;
        let customApiCount = 0;
        let oauthTotalCount = 0;
        let apiTotalCount = 0;

        for (const conn of directAll) {
            if (isOAuthConn(conn)) oauthTotalCount += 1;
            else apiTotalCount += 1;
        }
        if (claudeApi.exists) {
            apiTotalCount += 1;
        }

        for (const conn of directEnabled) {
            if (isOAuthConn(conn)) oauthCount += 1;
            else if (isOfficialApiConn(conn)) officialApiCount += 1;
            else customApiCount += 1;
            const st = conn.pool_health?.status || 'healthy';
            if (st === 'cooldown') cooling += 1;
            else if (st === 'auth_failed') authFailed += 1;
            else healthy += 1;
        }

        if (claudeApi.active) {
            officialApiCount += 1;
            healthy += 1;
        }

        const apiCount = officialApiCount + customApiCount;

        for (const conn of catEnabledForTool) {
            const st = conn.pool_health?.status || 'healthy';
            if (st === 'cooldown') cooling += 1;
            else if (st === 'auth_failed') authFailed += 1;
            else healthy += 1;
        }

        const total = directAll.length + (claudeApi.exists ? 1 : 0) + catAllForTool.length;
        const enabled = directEnabled.length + (claudeApi.active ? 1 : 0) + catEnabledForTool.length;

        return {
            total,
            enabled,
            disabled: total - enabled,
            healthy,
            cooling,
            authFailed,
            issues: cooling + authFailed,
            oauthCount,
            apiCount,
            officialApiCount,
            customApiCount,
            oauthTotalCount,
            apiTotalCount,
            catTotalCount: catAllForTool.length,
            catCount: catEnabledForTool.length,
            catSelfFreeCount,
            catPaidCount,
            hasDirect: directAll.length > 0 || claudeApi.exists,
        };
    }

    function buildModelGroups(snapshot, tool) {
        const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
        const matchingDirect = connections.filter(conn => conn.enabled !== false && isDirectToolConn(conn, tool));

        const pooledMap = new Map();
        const pinnedItems = [];
        const legacyIdMap = new Map();

        for (const conn of matchingDirect) {
            const oauth = isOAuthConn(conn);
            const officialApi = isOfficialApiConn(conn);
            const customApi = !oauth && !officialApi;
            const healthStatus = conn.pool_health?.status || 'healthy';
            const healthyConn = healthStatus === 'healthy';
            const nonAuthFailedConn = healthStatus !== 'auth_failed';
            for (const model of conn.models || []) {
                const rawName = (tool === 'agy'
                    ? String(model.name || '').replace(/^models\//, '')
                    : String(model.name || '')
                ).trim();
                if (!rawName) continue;
                const legacyId = String(model.id || '').trim();
                const cliModel = String(model.cli_model || legacyId).trim();
                if (!cliModel) continue;
                if (legacyId && legacyId !== cliModel) {
                    legacyIdMap.set(legacyId, cliModel);
                }
                const entry = pooledMap.get(rawName) || {
                    count: 0,
                    hasOAuth: false,
                    hasOfficialApi: false,
                    hasCustomApi: false,
                    hasHealthy: false,
                    hasNonAuthFailed: false,
                    singleLabel: conn.label || '',
                    singleModelId: cliModel,
                    singleRouteMeta: resolveModelOptionRoute('pin', cliModel, model),
                };
                entry.count += 1;
                if (oauth) entry.hasOAuth = true;
                if (officialApi) entry.hasOfficialApi = true;
                if (customApi) entry.hasCustomApi = true;
                if (healthyConn) entry.hasHealthy = true;
                if (nonAuthFailedConn) entry.hasNonAuthFailed = true;
                const pinRouteMeta = resolveModelOptionRoute('pin', cliModel, model);
                if (entry.count === 1) {
                    entry.singleLabel = conn.label || '';
                    entry.singleModelId = cliModel;
                    entry.singleRouteMeta = pinRouteMeta;
                }
                pooledMap.set(rawName, entry);

                pinnedItems.push({
                    value: cliModel,
                    label: rawName + ' · ' + conn.label + '（固定单号）',
                    routeMeta: pinRouteMeta,
                });
            }
        }

        const claudeApiModels = new Set();
        if (tool === 'claude') {
            const claudeApi = getClaudeApiInfo(snapshot);
            if (claudeApi.active) {
                for (const rawName of claudeApi.models) {
                    claudeApiModels.add(rawName);
                }
            }
        }

        const allDirectNames = [...new Set([...pooledMap.keys(), ...claudeApiModels])]
            .sort((a, b) => a.localeCompare(b));
        const pooledItems = [];
        const emittedIds = new Set();

        for (const name of allDirectNames) {
            const hasClaudeApi = claudeApiModels.has(name);
            const info = pooledMap.get(name);
            if (hasClaudeApi) {
                pooledItems.push({
                    value: name,
                    label: name + ' · 官方 API',
                    count: 1,
                    hasHealthy: true,
                    hasNonAuthFailed: true,
                    routeMeta: resolveModelOptionRoute('local', name),
                });
            }
            if (info) {
                if (hasClaudeApi) {
                    if (info.count > 1) {
                        pooledItems.push({
                            value: 'pool/' + name,
                            label: name + '（多号池 · ' + info.count + ' 个账号）',
                            count: info.count,
                            hasHealthy: info.hasHealthy,
                            hasNonAuthFailed: info.hasNonAuthFailed,
                            routeMeta: resolveModelOptionRoute('local', 'pool/' + name),
                        });
                    } else if (info.singleModelId) {
                        const connTag = info.singleLabel || (info.hasOfficialApi ? '官方 API 连接' : '自定义 API');
                        pooledItems.push({
                            value: info.singleModelId,
                            label: name + ' · ' + connTag,
                            count: 1,
                            hasHealthy: info.hasHealthy,
                            hasNonAuthFailed: info.hasNonAuthFailed,
                            routeMeta: info.singleRouteMeta || resolveModelOptionRoute('pin', info.singleModelId),
                        });
                        emittedIds.add(info.singleModelId);
                    }
                } else {
                    let label = name;
                    if (info.count > 1) {
                        label = name + '（多号池 · ' + info.count + ' 个账号）';
                    } else if (info.hasOfficialApi && !info.hasOAuth) {
                        label = name + ' · 官方 API';
                    } else if (info.hasCustomApi && !info.hasOAuth) {
                        label = name + ' · ' + (info.singleLabel || '自定义 API');
                    }
                    pooledItems.push({
                        value: name,
                        label,
                        count: info.count,
                        hasHealthy: info.hasHealthy,
                        hasNonAuthFailed: info.hasNonAuthFailed,
                        routeMeta: resolveModelOptionRoute('local', name),
                    });
                }
            }
        }

        const filteredPinnedItems = emittedIds.size > 0
            ? pinnedItems.filter(item => !emittedIds.has(item.value))
            : pinnedItems;

        const catSelfFreeRaw = [];
        const catPaidRaw = [];
        const selfFreeNameCounts = new Map();
        const paidNameCounts = new Map();

        for (const conn of connections) {
            if (!isCatConn(conn) || conn.enabled === false) continue;
            const catHealthy = (conn.pool_health?.status || 'healthy') === 'healthy';
            for (const model of conn.models || []) {
                if (!catModelMatchesTool(model, tool) || !isCatModelUsable(model)) continue;
                const legacyId = String(model.id || '').trim();
                const cliModel = String(model.cli_model || legacyId).trim();
                if (!cliModel) continue;
                if (legacyId && legacyId !== cliModel) {
                    legacyIdMap.set(legacyId, cliModel);
                }
                if (isCatSelfFree(model)) {
                    const displayName = String(model.invoke_model || model.name || '').trim();
                    if (!displayName) continue;
                    selfFreeNameCounts.set(displayName, (selfFreeNameCounts.get(displayName) || 0) + 1);
                    catSelfFreeRaw.push({
                        value: cliModel,
                        displayName,
                        connLabel: conn.label || 'CAT 平台',
                        hasHealthy: catHealthy,
                        routeMeta: resolveModelOptionRoute('cat_my', cliModel, model),
                    });
                } else {
                    const displayName = String(model.name || model.invoke_model || '').trim();
                    if (!displayName) continue;
                    paidNameCounts.set(displayName, (paidNameCounts.get(displayName) || 0) + 1);
                    catPaidRaw.push({
                        value: cliModel,
                        displayName,
                        connLabel: conn.label || 'CAT 平台',
                        hasHealthy: catHealthy,
                        routeMeta: resolveModelOptionRoute('cat_paid', cliModel, model),
                    });
                }
            }
        }

        const catSelfFreeItems = catSelfFreeRaw
            .sort((a, b) => a.displayName.localeCompare(b.displayName))
            .map(item => {
                const dup = (selfFreeNameCounts.get(item.displayName) || 0) > 1;
                return {
                    value: item.value,
                    hasHealthy: item.hasHealthy,
                    routeMeta: item.routeMeta,
                    label: dup
                        ? item.displayName + ' · ' + item.connLabel + '（CAT 私有 · $0）'
                        : item.displayName + '（CAT 私有 · $0）',
                };
            });

        const catPaidItems = catPaidRaw
            .sort((a, b) => a.displayName.localeCompare(b.displayName))
            .map(item => {
                const dup = (paidNameCounts.get(item.displayName) || 0) > 1;
                return {
                    value: item.value,
                    hasHealthy: item.hasHealthy,
                    routeMeta: item.routeMeta,
                    label: dup
                        ? item.displayName + ' · ' + item.connLabel + '（CAT 平台）'
                        : item.displayName + '（CAT 平台）',
                };
            });

        return {
            stats: computeToolStats(snapshot, tool),
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems: filteredPinnedItems,
            legacyIdMap,
        };
    }

    function formatCatCompactMicrosPrice(micros, currency = 'USD') {
        if (!Number.isFinite(micros) || micros < 0) return null;
        const cur = String(currency || 'USD').trim().toUpperCase();
        const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : '');
        const suffix = sym ? '' : (' ' + cur);
        const amount = micros / 1_000_000;
        if (amount === 0) return sym + '0' + suffix;
        const formatted = amount >= 1
            ? amount.toFixed(2).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1')
            : amount.toFixed(6).replace(/0+$/, '').replace(/\.$/, '');
        return sym + formatted + suffix;
    }

    function findSelectedCatPaidRate(snapshot, tool, selectedValue) {
        const val = String(selectedValue || '').trim();
        if (!val || !snapshot) return '';
        for (const conn of snapshot.connections || []) {
            if (!isCatConn(conn) || conn.enabled === false) continue;
            for (const model of conn.models || []) {
                if (!catModelMatchesTool(model, tool) || !isCatModelUsable(model) || isCatSelfFree(model)) continue;
                const cliModel = String(model.cli_model || model.id || '').trim();
                const legacyId = String(model.id || '').trim();
                if (val !== cliModel && val !== legacyId) continue;
                const cur = model.currency || 'USD';
                const inp = formatCatCompactMicrosPrice(model.ask_input_micros_per_m, cur);
                const out = formatCatCompactMicrosPrice(model.ask_output_micros_per_m, cur);
                if (inp && out) return inp + '/' + out + ' /M';
                return '';
            }
        }
        return '';
    }

    function renderModelHintLine(stats, pooledItems) {
        modelHint.replaceChildren();
        if (!latestSnapshot || stats.total === 0) {
            modelHint.textContent = '未配置模型来源';
            return;
        }
        const badge = document.createElement('span');
        badge.className = 'launcher-pool-badge';
        if (stalePaidFallback) {
            badge.dataset.tone = 'warn';
            badge.textContent = '原已选模型当前离线，请手动确认目标模型';
        } else if (stats.enabled === 0) {
            badge.dataset.tone = 'idle';
            badge.textContent = stats.total + ' 个已停用';
        } else if (stats.healthy === 0 && stats.authFailed > 0 && stats.cooling === 0) {
            badge.dataset.tone = 'error';
            badge.textContent = '需重新授权';
        } else if (stats.healthy === 0 && stats.issues > 0) {
            badge.dataset.tone = 'warn';
            badge.textContent = stats.issues + ' 异常 / 冷却';
        } else if (stats.issues > 0) {
            badge.dataset.tone = 'warn';
            badge.textContent = stats.healthy + ' 可用 · ' + stats.issues + (stats.authFailed > 0 ? ' 异常' : ' 冷却');
        } else if (pooledItems.some(i => i.count > 1)) {
            badge.dataset.tone = 'ok';
            badge.textContent = stats.healthy + ' 健康 · 多号池切换';
        } else if (stats.catCount > 0 && stats.oauthCount === 0 && stats.apiCount === 0) {
            badge.dataset.tone = 'ok';
            badge.textContent = stats.catSelfFreeCount > 0 ? 'CAT 私有 $0 就绪' : 'CAT 平台就绪';
        } else if (stats.catCount > 0) {
            badge.dataset.tone = 'ok';
            badge.textContent = stats.healthy + ' 来源就绪（含 CAT）';
        } else if (stats.apiCount > 0 && stats.oauthCount === 0) {
            badge.dataset.tone = 'ok';
            if (stats.officialApiCount > 0 && stats.customApiCount === 0) {
                badge.textContent = stats.officialApiCount > 1
                    ? (stats.officialApiCount + ' 个官方 API 就绪')
                    : '官方 API 就绪';
            } else if (stats.customApiCount > 0 && stats.officialApiCount === 0) {
                badge.textContent = stats.customApiCount > 1
                    ? (stats.customApiCount + ' 个自定义 API 就绪')
                    : '自定义 API 就绪';
            } else {
                badge.textContent = stats.apiCount + ' 个 API 就绪';
            }
        } else {
            badge.dataset.tone = 'ok';
            badge.textContent = stats.healthy + ' 个可用账号';
        }

        const manageLink = document.createElement('button');
        manageLink.type = 'button';
        manageLink.className = 'launcher-pool-link';
        manageLink.textContent = '管理连接 ›';
        manageLink.addEventListener('click', () => {
            openModelConfig(false);
        });

        const paidRate = !stalePaidFallback ? findSelectedCatPaidRate(latestSnapshot, activeTool, modelSelect.value) : '';
        if (paidRate) {
            const rateEl = document.createElement('span');
            rateEl.className = 'launcher-rate-pill';
            rateEl.textContent = paidRate;
            rateEl.title = 'CAT 平台按量计费单价（输入 / 输出 每百万 Token）';
            modelHint.append(badge, rateEl, manageLink);
        } else {
            modelHint.append(badge, manageLink);
        }
    }

    function syncEmptyCatShortcut(showEmpty) {
        if (!emptyCatBtn) return;
        if (!showEmpty) {
            emptyCatBtn.hidden = true;
            return;
        }
        const hasCatConn = (latestSnapshot?.connections || []).some(isCatConn);
        const catBound = Boolean(callbacks.hasCatBuyerKey?.()) || hasCatConn;
        emptyCatBtn.hidden = hasAnyToolAccount || catBound || typeof callbacks.openCatKeySettings !== 'function';
    }

    function syncModelsForTool(force = false) {
        const {
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
            legacyIdMap,
        } = buildModelGroups(latestSnapshot, activeTool);
        latestAccountStats = stats;
        latestPooledItems = pooledItems;
        hasAnyToolAccount = stats.total > 0;
        hasUsableAccount = stats.enabled > 0;

        const nextSignature = JSON.stringify([
            activeTool,
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
        ]);
        if (!force && nextSignature === modelSignature) {
            syncEmptyCatShortcut(Boolean(latestSnapshot) && !hasUsableAccount);
            renderModelHintLine(stats, pooledItems);
            updateActionButtons();
            return;
        }
        modelSignature = nextSignature;

        const storageKey = STORAGE_MODEL_PREFIX + activeTool;
        const previous = force ? null : modelSelect.value;
        const saved = rememberedModels[activeTool] || readStorage(storageKey);
        const hadPriorSelection = Boolean(previous) || Boolean(saved);
        const allValues = new Set();
        const hasCatModels = catSelfFreeItems.length > 0 || catPaidItems.length > 0;
        const includeAuto = pooledItems.length > 0 || !hasCatModels;
        allowEmptyAutoModel = includeAuto;
        stalePaidFallback = false;

        const makeModelOption = item => {
            const opt = new Option(item.label, item.value);
            if (item.routeMeta) {
                opt.dataset.routeKind = item.routeMeta.routeKind || 'local';
                opt.dataset.scopePrefix = item.routeMeta.scopePrefix || '';
                opt.dataset.bareModel = item.routeMeta.bareModel || item.value;
                opt.dataset.pinned = item.routeMeta.pinned ? '1' : '0';
            }
            return opt;
        };

        const fragment = document.createDocumentFragment();
        if (includeAuto) {
            allValues.add('');
            fragment.append(new Option('自动（使用 ' + toolLabel() + ' 默认模型）', ''));
        }

        if (pooledItems.length) {
            const group = document.createElement('optgroup');
            group.label = pooledItems.some(i => i.count > 1)
                ? '本地号池 / 官方 API（推荐 · 429 自动切换）'
                : '本地号池 / 官方 API';
            for (const item of pooledItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
            }
            fragment.append(group);
        }

        if (catSelfFreeItems.length) {
            const group = document.createElement('optgroup');
            group.label = 'CAT 私有桥接（$0 Token）';
            for (const item of catSelfFreeItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
            }
            fragment.append(group);
        }

        if (catPaidItems.length) {
            const group = document.createElement('optgroup');
            group.label = 'CAT 平台市场（按量计费）';
            for (const item of catPaidItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
            }
            fragment.append(group);
        }

        if (pinnedItems.length) {
            const group = document.createElement('optgroup');
            group.label = '固定账号调试（Pinned）';
            for (const item of pinnedItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
            }
            fragment.append(group);
        }

        modelSelect.replaceChildren(fragment);

        const firstHealthyPooled = pooledItems.find(item => item.hasHealthy);
        const firstHealthyCatSelfFree = catSelfFreeItems.find(item => item.hasHealthy) || catSelfFreeItems[0];
        const firstFallbackPooled = pooledItems.find(item => item.hasNonAuthFailed) || pooledItems[0];
        const migratedPrevious = previous && !allValues.has(previous)
            ? (legacyIdMap.get(previous) || previous)
            : previous;
        const migratedSaved = saved && saved !== AUTO_MODEL_SENTINEL && !allValues.has(saved)
            ? (legacyIdMap.get(saved) || saved)
            : saved;
        if (migratedPrevious && allValues.has(migratedPrevious)) {
            modelSelect.value = migratedPrevious;
            if (migratedPrevious !== previous) {
                persistLauncherPrefs({ tool: activeTool, model: migratedPrevious });
            }
        } else if (saved === AUTO_MODEL_SENTINEL && includeAuto && allValues.has('')) {
            modelSelect.value = '';
        } else if (migratedSaved && migratedSaved !== AUTO_MODEL_SENTINEL && allValues.has(migratedSaved)) {
            modelSelect.value = migratedSaved;
            if (migratedSaved !== saved) {
                persistLauncherPrefs({ tool: activeTool, model: migratedSaved });
            }
        } else if (firstHealthyPooled) {
            modelSelect.value = firstHealthyPooled.value;
        } else if (firstHealthyCatSelfFree) {
            modelSelect.value = firstHealthyCatSelfFree.value;
        } else if (firstFallbackPooled) {
            modelSelect.value = firstFallbackPooled.value;
        } else if (pinnedItems.length) {
            modelSelect.value = pinnedItems[0].value;
        } else if (catPaidItems.length) {
            if (hadPriorSelection) {
                const placeholder = new Option('原已选模型当前离线，请手动确认目标模型', '');
                placeholder.disabled = true;
                placeholder.dataset.stalePlaceholder = 'true';
                modelSelect.insertBefore(placeholder, modelSelect.firstChild);
                modelSelect.value = '';
                stalePaidFallback = true;
            } else {
                const firstHealthyCatPaid = catPaidItems.find(item => item.hasHealthy) || catPaidItems[0];
                modelSelect.value = firstHealthyCatPaid.value;
            }
        } else {
            modelSelect.value = '';
        }

        const showEmpty = Boolean(latestSnapshot) && !hasUsableAccount;
        emptyCta.hidden = !showEmpty;
        if (showEmpty) {
            if (hasAnyToolAccount) {
                emptyText.textContent = '所有 ' + toolLabel() + ' 模型来源已停用或暂停，前往上游连接重新启用后即可启动';
                emptyBtn.textContent = '去启用连接 →';
            } else if (activeTool === 'claude') {
                emptyText.textContent = '尚未配置 Claude / CAT 平台模型';
                emptyBtn.textContent = '去添加连接 →';
            } else if (activeTool === 'codex') {
                emptyText.textContent = '尚未配置 Codex / OpenAI API / CAT 平台模型';
                emptyBtn.textContent = '去添加连接 →';
            } else {
                emptyText.textContent = '尚未配置 AGY / Gemini API / CAT 平台模型';
                emptyBtn.textContent = '去添加连接 →';
            }
        }
        syncEmptyCatShortcut(showEmpty);
        renderModelHintLine(stats, pooledItems);
        updateActionButtons();

        if (isRemoteTarget()) {
            void refreshPreview();
        } else if (projectDirInput.value.trim()) {
            schedulePreview(60);
        }
    }

    function sync(snapshot) {
        const wasRemote = isRemoteTarget();
        latestSnapshot = snapshot;
        if (!smartDefaultApplied && !userPickedTool && snapshot) {
            const strictlyHealthyTool = VALID_TOOLS.find(tool => computeToolStats(snapshot, tool).healthy > 0);
            const readyTool = strictlyHealthyTool || VALID_TOOLS.find(tool => {
                const st = computeToolStats(snapshot, tool);
                return st.enabled > 0 && !(st.healthy === 0 && st.cooling === 0 && st.authFailed > 0);
            });
            if (readyTool) {
                smartDefaultApplied = true;
                if (readyTool !== activeTool) {
                    setActiveTool(readyTool, { persist: false });
                    return;
                }
            }
        }
        syncModelsForTool(false);
        if (wasRemote !== isRemoteTarget()) {
            void refreshPreview();
        }
    }

    function setActiveTool(tool, opts = {}) {
        const next = normalizeToolId(tool) || 'agy';
        if (opts.persist !== false) {
            persistLauncherPrefs({ last_tool: next });
        }
        if (next === activeTool) return;
        activeTool = next;
        for (const btn of toolSwitcher.querySelectorAll('button[data-tool]')) {
            btn.setAttribute('aria-pressed', String(btn.dataset.tool === activeTool));
        }
        invalidatePlan();
        syncModelsForTool(true);
        if (isRemoteTarget() || projectDirInput.value.trim()) {
            void refreshPreview();
        }
    }

    async function copyShellCommand() {
        if (!api || copying) return;
        if (!isAccountReady()) {
            setStatus(
                isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (isModelSelectionMissing()) {
            setStatus(
                stalePaidFallback ? '原已选模型当前离线，请手动确认目标模型' : '请先手动选择目标模型',
                'error'
            );
            modelSelect.focus();
            return;
        }
        const remote = isRemoteTarget();
        const dir = projectDirInput.value.trim();
        if (!remote && !dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        copying = true;
        updateActionButtons();
        const payload = buildPayload();
        try {
            let copied = false;
            if (remote) {
                const { key } = await api('/api/local-key');
                if (!key) throw new Error('无法读取节点密钥');
                const command = buildRemoteShellCommand(key);
                await navigator.clipboard.writeText(command);
                copied = true;
            } else {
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
            }
            if (dir) rememberRecentDir(dir);
            const msg = '已复制，可直接粘贴到终端回车';
            setStatus(msg, 'ok');
            clearTimeout(copyTimer);
            copyBtn.dataset.copied = 'true';
            copyBtn.replaceChildren(document.createTextNode('已复制'));
            window.modelcatVisuals?.setIcon?.(copyBtn, 'check');
            if (inlineCopyBtn) {
                inlineCopyBtn.dataset.copied = 'true';
                window.modelcatVisuals?.setIcon?.(inlineCopyBtn, 'check');
            }
            copyTimer = setTimeout(() => {
                delete copyBtn.dataset.copied;
                copyBtn.replaceChildren(document.createTextNode('复制命令'));
                window.modelcatVisuals?.setIcon?.(copyBtn, 'copy');
                if (inlineCopyBtn) {
                    delete inlineCopyBtn.dataset.copied;
                    window.modelcatVisuals?.setIcon?.(inlineCopyBtn, 'copy');
                }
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
        if (!api || launching || isRemoteTarget()) return;
        if (!isAccountReady()) {
            setStatus(
                isAllAuthFailed()
                    ? '所有已启用模型来源均需重新授权'
                    : ('请先配置并启用至少一个 ' + toolLabel() + ' 模型来源'),
                'error'
            );
            return;
        }
        if (isModelSelectionMissing()) {
            setStatus(
                stalePaidFallback ? '原已选模型当前离线，请手动确认目标模型' : '请先手动选择目标模型',
                'error'
            );
            modelSelect.focus();
            return;
        }
        if (!hasDetectedAvailableTerminal()) {
            setStatus(terminalsError || '未检测到可用本机终端，请点击刷新重试', 'error');
            return;
        }
        const dir = projectDirInput.value.trim();
        if (!dir) {
            setStatus('请先输入项目目录', 'error');
            projectDirInput.focus();
            return;
        }
        launching = true;
        updateActionButtons();
        if (isEmbeddedTerminalSelected()) {
            setStatus('正在内置终端中启动 ' + toolLabel() + '…');
            try {
                const session = await api('/api/terminal/sessions', {
                    tool: activeTool,
                    cwd: dir,
                    model_id: modelSelect.value || null,
                    cross_pool_auto: isCrossPoolAutoEffective(),
                    proxy_enabled: Boolean(embeddedProxyToggle?.checked),
                    cols: 120,
                    rows: 36,
                });
                rememberRecentDir(dir);
                persistLauncherPrefs({
                    tool: activeTool,
                    model: modelSelect.value || (allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : ''),
                    last_tool: activeTool,
                    embedded_proxy: Boolean(embeddedProxyToggle?.checked),
                });
                const msg = '已在内置终端中启动 ' + toolLabel();
                setStatus(msg, 'ok');
                callbacks.openEmbeddedTerminal?.(session);
            } catch (error) {
                const msg = '启动失败：' + error.message;
                setStatus(msg, 'error', { code: error?.code, egress_reason: error?.egress_reason });
                notify(msg);
            } finally {
                launching = false;
                updateActionButtons();
            }
            return;
        }
        setStatus('正在向 ' + terminalDisplayName() + ' 发送 ' + toolLabel() + ' 启动命令…');
        try {
            const result = await api(endpointBase() + '/launch', buildPayload());
            rememberRecentDir(dir);
            persistLauncherPrefs({
                tool: activeTool,
                model: modelSelect.value || (allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : ''),
                last_tool: activeTool,
            });
            const termName = terminalDisplayName(result?.terminal || selectedTerminal) || '终端';
            const msg = '已向 ' + termName + ' 发送 ' + toolLabel() + ' 启动命令';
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
        btn.addEventListener('click', () => {
            userPickedTool = true;
            userInteractedTool = true;
            setActiveTool(btn.dataset.tool, { persist: true });
        });
    }

    emptyBtn.addEventListener('click', () => {
        openModelConfig(!hasAnyToolAccount);
    });

    emptyCatBtn?.addEventListener('click', () => {
        callbacks.openCatKeySettings?.();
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
                invalidatePlan();
                await refreshPreview();
            }
        } catch (error) {
            setStatus(error?.message || String(error), 'error');
        } finally {
            chooseDirBtn.disabled = false;
        }
    });

    projectDirInput.addEventListener('input', () => {
        if (previewController) {
            previewController.abort();
            previewController = null;
        }
        persistProjectDirToBackend(projectDirInput.value.trim(), { recordRecent: false });
        renderRecentDirs();
        invalidatePlan();
        schedulePreview(240);
    });

    projectDirInput.addEventListener('blur', () => {
        const clean = normalizeDirForStorage(projectDirInput.value);
        persistProjectDirToBackend(clean, { recordRecent: false });
    });

    projectDirInput.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault();
            void refreshPreview({ rememberOnSuccess: true });
        }
    });

    modelSelect.addEventListener('change', () => {
        if (modelSelect.value.trim()) {
            stalePaidFallback = false;
            const staleOpt = modelSelect.querySelector('option[data-stale-placeholder="true"]');
            if (staleOpt) staleOpt.remove();
        }
        renderModelHintLine(latestAccountStats, latestPooledItems);
        userPickedModelTools.add(activeTool);
        const persistedVal = modelSelect.value || (allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : '');
        persistLauncherPrefs({
            tool: activeTool,
            model: persistedVal,
            last_tool: activeTool,
        });
        invalidatePlan();
        if (isRemoteTarget() || projectDirInput.value.trim()) void refreshPreview();
    });

    embeddedProxyToggle?.addEventListener('change', () => {
        userToggledEmbeddedProxy = true;
        persistLauncherPrefs({ embedded_proxy: Boolean(embeddedProxyToggle.checked) });
    });

    terminalSelect?.addEventListener('change', () => {
        void selectTerminal(terminalSelect.value);
    });

    refreshTerminalsBtn.addEventListener('click', () => void loadTerminals(true));
    launchBtn.addEventListener('click', () => void launchTerminal());
    copyBtn.addEventListener('click', () => void copyShellCommand());
    inlineCopyBtn?.addEventListener('click', () => void copyShellCommand());
    expandBtn?.addEventListener('click', () => setCmdExpanded(!cmdExpanded));

    readinessAccountBtn?.addEventListener('click', () => {
        openModelConfig(!hasAnyToolAccount);
    });
    readinessDirBtn?.addEventListener('click', () => {
        const canPick = Boolean(window.modelcatNavigation?.canPickProjectDir?.()) && !chooseDirBtn.hidden;
        if (canPick) {
            chooseDirBtn.click();
        } else {
            projectDirInput.focus();
            projectDirInput.select();
        }
    });
    readinessTerminalBtn?.addEventListener('click', () => {
        if (isRemoteTarget()) {
            copyBtn.focus();
            return;
        }
        if (!hasDetectedAvailableTerminal()) {
            void loadTerminals(true);
            return;
        }
        terminalSelect?.focus();
    });

    const savedDir = readStorage(STORAGE_DIR_KEY);
    if (savedDir) projectDirInput.value = savedDir;
    renderRecentDirs();
    renderTerminalPills();
    updateActionButtons();

    window.modelcatLauncher = {
        configure(call, toast, opts = {}) {
            api = call;
            if (typeof toast === 'function') notify = toast;
            callbacks = opts || {};
            updateActionButtons();
        },
        setHostMode(mode) {
            const next = String(mode || '');
            if (next === hostTargetMode) return;
            hostTargetMode = next;
            invalidatePlan();
            updateActionButtons();
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                void refreshPreview();
            }
        },
        sync,
        refresh() {
            if (latestSnapshot) sync(latestSnapshot);
            updateActionButtons();
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                void refreshPreview({ preserveValid: true });
            }
        },
        onShow() {
            updateActionButtons();
            if (!isRemoteTarget()) {
                void loadTerminals(false);
                void refreshEmbeddedProxyStatus();
            }
            if (isRemoteTarget() || projectDirInput.value.trim()) {
                void refreshPreview({ preserveValid: true });
            }
            void window.modelcatConnections?.autoRefreshCatPlatformConnections?.();
        },
    };
})();
