import type {
    ApiCallFn,
    ConnectionItem,
    DrawerController,
    HistoryCallbacks,
    ModelcatHistory,
    RequestRecord
} from './types';

declare const api:
    | ((path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>)
    | undefined;

interface CatAccountSummary {
    configured?: boolean;
    balance_ok?: boolean;
    balance_usd?: number | null;
    remaining_usd?: number | null;
    gateway_url?: string;
}

interface ExtendedHistoryCallbacks extends HistoryCallbacks {
    api?: ApiCallFn;
    getCatSummary?: () => CatAccountSummary | null | undefined;
    getCatGatewayBase?: () => string | null | undefined;
    openWalletSettings?: () => void;
}

interface HistoryCountEntry {
    source: string;
    count?: number | string;
    failed?: number | string;
}

interface HistoryPageResponse {
    items: RequestRecord[];
    counts: HistoryCountEntry[];
    next: string | null;
}

interface HistoryFilter {
    days: string;
    source: string;
    status: string;
}

type DetailFieldSpec = readonly [string, string, Node | string | number | null | undefined, string?];

const STATUS_LABELS: Record<string, string> = {
    ok: '已完成',
    cancelled: '已取消'
};

const FAILURE_LABELS: Record<string, string> = {
    model_route: '连接模型服务',
    model: '模型服务响应'
};

function strVal(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function numVal(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function formatTokenCount(value: unknown): string | null {
    const n =
        typeof value === 'number'
            ? value
            : typeof value === 'string' && value.trim() !== ''
              ? Number(value)
              : NaN;
    return Number.isFinite(n) ? Number(n).toLocaleString('en-US') : null;
}

(() => {
    function el<T extends HTMLElement = HTMLElement>(id: string): T | null {
        return document.getElementById(id) as T | null;
    }

    const dialog = el<HTMLDialogElement>('request-detail');
    const source = el<HTMLSelectElement>('history-source');
    const range = el<HTMLElement>('history-range');
    const status = el<HTMLSelectElement>('history-status');
    const shortcuts = document.querySelectorAll<HTMLButtonElement>('[data-history-status]');
    if (!dialog || !source || !range || !status) return;

    const dialogEl = dialog;
    const sourceEl = source;
    const rangeEl = range;
    const statusEl = status;

    let connections: ConnectionItem[] = [];
    let recent: RequestRecord[] = [];
    let running: RequestRecord[] = [];
    let archive: RequestRecord[] = [];
    let counts: HistoryCountEntry[] = [];
    let detail: RequestRecord | null = null;
    let trigger: HTMLElement | null = null;
    let callbacks: ExtendedHistoryCallbacks = {};
    let recoverySeq = 0;
    let attempted = false;
    let next: string | null = null;
    let loaded = false;
    let busy = false;
    let lastFinished = '';
    let completionRev = 0;
    let dirty = false;
    let lastLoadFailed = false;
    const firstPages = new Map<string, HistoryPageResponse>();
    let pendingRequest: AbortController | null = null;
    let displayedFilter: HistoryFilter | null = null;

    function resolveApiFn(): ((path: string, body?: unknown, signal?: AbortSignal) => Promise<unknown>) | null {
        if (typeof callbacks.api === 'function') return callbacks.api;
        if (typeof api === 'function') return api;
        return null;
    }

    function isLogPanelVisible(): boolean {
        const historyPage = el('history-page');
        const logPanel = el('history-log-panel');
        return Boolean(historyPage && !historyPage.hidden && (!logPanel || !logPanel.hidden));
    }

    const date = new Intl.DateTimeFormat('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });

    function text<K extends keyof HTMLElementTagNameMap>(tag: K, value: string): HTMLElementTagNameMap[K] {
        const node = document.createElement(tag);
        node.textContent = value;
        return node;
    }

    function when(r: RequestRecord): string {
        return r.at ? date.format(r.at * 1000) : '—';
    }

    function origin(r: RequestRecord): string {
        const kind = strVal(r.use_kind);
        if (kind === 'private_self') return '远程访问';
        if (kind === 'public_market') return '历史公开请求';
        if (kind === 'cat_buyer_self_free') return '云端自用（不扣余额）';
        if (kind === 'cat_buyer_market_paid') return '云端计费（按量计费）';
        if (kind === 'local') return '本地调用';
        return r.gateway ? '网关请求' : '本地调用';
    }

    function label(r: RequestRecord): string {
        const sourceId = strVal(r.source_id);
        return (
            strVal(r.source_label) ||
            r.source ||
            connections.find(c => c.id === sourceId)?.label ||
            '未记录来源'
        );
    }

    function state(r: RequestRecord): string {
        if (!r.status) return strVal(r.phase) === 'receiving' ? '正在返回' : '进行中';
        return STATUS_LABELS[String(r.status)] || '失败';
    }

    function duration(r: RequestRecord): string {
        return r.duration_ms == null
            ? '—'
            : r.duration_ms < 1000
                ? r.duration_ms + ' ms'
                : (r.duration_ms / 1000).toFixed(1) + ' 秒';
    }

    function requestStatus(r: RequestRecord): HTMLSpanElement {
        const statusLabel = state(r);
        const result = text('span', statusLabel);
        result.className = 'request-status';
        if (statusLabel === '已完成') result.classList.add('request-ok');
        if (statusLabel === '失败') result.classList.add('request-error');
        if (statusLabel === '已取消') result.classList.add('request-cancelled');
        return result;
    }

    function renderRows(id: string, rows: readonly RequestRecord[]): void {
        const root = el(id);
        if (!root) return;
        const signature = JSON.stringify(
            rows.map(r => [r.id, when(r), r.model, label(r), origin(r), state(r), duration(r)])
        );
        if (root.dataset.signature === signature) return;
        const activeEl = document.activeElement;
        const focused =
            activeEl instanceof HTMLElement && root.contains(activeEl) ? activeEl.dataset.request : undefined;
        root.dataset.signature = signature;
        const buttons = rows.map(r => {
            const b = document.createElement('button');
            b.className = 'history-row';
            b.dataset.request = r.id;
            const name = text('strong', r.model || '未知模型');
            const connection = text('small', label(r));
            const identity = document.createElement('span');
            identity.append(name, connection);
            b.append(
                identity,
                text('span', origin(r)),
                text('time', when(r)),
                requestStatus(r),
                text('span', duration(r)),
                text('span', '›')
            );
            b.onclick = () => open(r, b);
            return b;
        });
        root.replaceChildren(...buttons);
        if (focused) {
            buttons.find(b => b.dataset.request === focused)?.focus({ preventScroll: true });
        }
    }

    const path = el('trace-path');
    if (path) {
        for (const edge of path.querySelectorAll<HTMLElement>('.trace-edge')) {
            edge.onclick = () => el('detail-fields')?.focus();
        }
    }

    function resolveDetailGatewayBase(summary: CatAccountSummary | null | undefined): string {
        const raw = String(
            summary?.gateway_url || callbacks.getCatGatewayBase?.() || 'https://token.opendot.pro'
        )
            .trim()
            .replace(/\/+$/, '');
        return /^https?:\/\//i.test(raw) ? raw : 'https://token.opendot.pro';
    }

    function renderDetailRecovery(r: RequestRecord, summaryOverride?: CatAccountSummary | null): void {
        const box = el('detail-recovery');
        if (!box) return;
        box.replaceChildren();
        const isCatPaid402 = strVal(r.use_kind) === 'cat_buyer_market_paid' && Number(r.http_status) === 402;
        if (!isCatPaid402) {
            box.hidden = true;
            return;
        }
        const sourceId = strVal(r.source_id).trim();
        const sourceConn = sourceId ? connections.find(c => c.id === sourceId) ?? null : null;
        const usesOverrideKey = Boolean(sourceConn && sourceConn.cat_key_mode === 'override');
        const canUseGlobalCache = !usesOverrideKey && (!sourceId || Boolean(sourceConn));
        const summary =
            summaryOverride !== undefined
                ? summaryOverride
                : canUseGlobalCache
                    ? callbacks.getCatSummary?.() ?? null
                    : null;
        const gatewayBase = resolveDetailGatewayBase(
            summary || (sourceConn?.base ? { gateway_url: sourceConn.base } : null)
        );
        const hasValidBalance = Boolean(summary?.configured && summary?.balance_ok);
        const balanceUsd =
            hasValidBalance && typeof summary?.balance_usd === 'number' && Number.isFinite(summary.balance_usd)
                ? summary.balance_usd
                : null;
        const remainingUsd =
            hasValidBalance &&
            typeof summary?.remaining_usd === 'number' &&
            Number.isFinite(summary.remaining_usd)
                ? summary.remaining_usd
                : null;

        const msg = document.createElement('span');
        msg.className = 'detail-recovery-text';
        let actionEl: HTMLAnchorElement | HTMLButtonElement;
        if (balanceUsd !== null && balanceUsd <= 0) {
            msg.textContent = 'CAT 账户余额不足';
            const link = document.createElement('a');
            link.className = 'egress-inline-link';
            link.href = gatewayBase + '/market?view=account&tab=wallet';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = '前往充值 ↗';
            actionEl = link;
        } else if (balanceUsd !== null && balanceUsd > 0 && remainingUsd !== null && remainingUsd <= 0) {
            msg.textContent = '当前 CAT API Key 限额已用尽';
            const link = document.createElement('a');
            link.className = 'egress-inline-link';
            link.href = gatewayBase + '/market?view=buyer&tab=keys';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = '调整 CAT API Key 限额 ↗';
            actionEl = link;
        } else {
            msg.textContent = '请求因余额或限额被拒';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'egress-inline-link';
            button.textContent = '查看 CAT 账户 →';
            button.addEventListener('click', () => {
                detailPanel?.dismiss();
                if (typeof callbacks.openWalletSettings === 'function') {
                    callbacks.openWalletSettings();
                } else {
                    callbacks.openCatWallet?.();
                }
            });
            actionEl = button;
        }
        box.append(msg, actionEl);
        box.hidden = false;

        const apiFn = resolveApiFn();
        if (summaryOverride === undefined && (!hasValidBalance || usesOverrideKey) && apiFn) {
            const seq = ++recoverySeq;
            const reqId = r.id;
            const summaryPath =
                sourceId && sourceConn
                    ? '/api/cat-platform/account-summary?connection_id=' + encodeURIComponent(sourceId)
                    : !sourceId
                        ? '/api/cat-platform/account-summary'
                        : '';
            if (summaryPath) {
                void apiFn(summaryPath)
                    .then(fresh => {
                        if (seq !== recoverySeq || detail?.id !== reqId || !dialogEl.open) return;
                        if (fresh && typeof fresh === 'object') {
                            renderDetailRecovery(r, fresh as CatAccountSummary);
                        }
                    })
                    .catch(() => {});
            }
        }
    }

    function showDetail(r: RequestRecord): void {
        const previous = detail?.id === r.id ? detail : null;
        detail = r;
        const detailModel = el('detail-model');
        if (detailModel) detailModel.textContent = r.model || '未知模型';
        const endpoint = strVal(r.endpoint) || null;
        const failureAt = strVal(r.failure_at);
        const phase = strVal(r.phase);
        const sourceId = strVal(r.source_id);
        const hasRoute = Boolean(endpoint || failureAt || phase || sourceId);
        const diagnosisEl = el('detail-diagnosis');
        if (diagnosisEl) diagnosisEl.hidden = !hasRoute;
        const routeEl = el('detail-route');
        if (routeEl) {
            routeEl.hidden = hasRoute;
            routeEl.textContent = origin(r);
        }
        const useKind = strVal(r.use_kind);
        const isPrivateSelf = useKind === 'private_self';
        const isPublicMarket = useKind === 'public_market';
        const isUnknownGateway = !useKind && Boolean(r.gateway);
        if (hasRoute) {
            const ingressBtn = el<HTMLButtonElement>('trace-ingress');
            const ingressIcon = ingressBtn?.querySelector('[data-icon]') ?? null;
            const ingressLabel = el('trace-ingress-label');
            if (ingressLabel) ingressLabel.textContent = origin(r);
            if (ingressBtn) {
                if (isPrivateSelf) {
                    ingressBtn.dataset.openTab = 'binding-settings';
                    ingressBtn.disabled = false;
                    ingressBtn.removeAttribute('aria-disabled');
                    ingressBtn.title = '前往远程访问';
                } else if (isPublicMarket || isUnknownGateway) {
                    delete ingressBtn.dataset.openTab;
                    ingressBtn.disabled = true;
                    ingressBtn.setAttribute('aria-disabled', 'true');
                    ingressBtn.title = isPublicMarket ? '历史公开请求记录（只读）' : '历史网关请求记录（只读）';
                } else {
                    ingressBtn.dataset.openTab = 'local';
                    ingressBtn.disabled = false;
                    ingressBtn.removeAttribute('aria-disabled');
                    ingressBtn.title = '前往启动器';
                }
            }
            if (ingressIcon) {
                window.modelcatVisuals?.setIcon?.(
                    ingressIcon,
                    isPrivateSelf ? 'shield' : isPublicMarket || isUnknownGateway ? 'gateway' : 'terminal'
                );
            }
            const traceSource = el('trace-source');
            if (traceSource) traceSource.textContent = label(r);
            const traceModelSettings = el('trace-model-settings');
            if (traceModelSettings) traceModelSettings.dataset.sourceId = sourceId;
            if (path) {
                path.dataset.failure = failureAt;
                const prevPhase = previous ? strVal(previous.phase) : '';
                const returning = prevPhase === 'sending' && r.status === 'ok';
                if (!previous || phase !== prevPhase || returning) {
                    path.classList.remove('is-moving');
                    if (phase || returning) {
                        path.dataset.direction = returning || phase === 'receiving' ? 'receive' : 'send';
                        void path.offsetWidth;
                        path.classList.add('is-moving');
                    }
                }
            }
        }
        const httpStatus =
            typeof r.http_status === 'number' || typeof r.http_status === 'string' ? r.http_status : null;
        const cacheTokens =
            numVal(r.cache_tokens) ?? numVal(r.cached_tokens) ?? numVal(r.cache_read_tokens);
        const fields: DetailFieldSpec[] = [
            ['状态', 'activity', requestStatus(r)],
            ['时间', 'clock', r.at ? when(r) : null],
            ['总耗时', 'bolt', r.duration_ms == null ? null : duration(r)],
            ['HTTP', 'gateway', httpStatus],
            ['失败环节', 'network', FAILURE_LABELS[failureAt]],
            ['错误类型', 'info', state(r) === '失败' ? (r.status ?? null) : null],
            ['输入 Token', 'down', formatTokenCount(r.input_tokens)],
            ['输出 Token', 'up', formatTokenCount(r.output_tokens)],
            ['缓存 Token', 'models', formatTokenCount(cacheTokens)],
            ['总计 Token', 'models', formatTokenCount(r.total_tokens)],
            ['服务地址', 'link', endpoint],
            ['请求 ID', 'tag', r.id, 'request-id']
        ];
        const detailFields = el('detail-fields');
        if (detailFields) {
            detailFields.replaceChildren(
                ...fields
                    .filter(([, , value]) => value != null)
                    .map(([name, icon, value, className]) => {
                        const row = document.createElement('div');
                        const term = text('dt', name);
                        window.modelcatVisuals?.setIcon(term, icon);
                        const description = document.createElement('dd');
                        description.append(value instanceof Node ? value : String(value));
                        if (className) {
                            description.className = className;
                            description.title = String(value);
                        }
                        row.append(term, description);
                        return row;
                    })
            );
        }
        renderDetailRecovery(r);
    }

    function open(r: RequestRecord, from: HTMLElement | null): void {
        trigger = from;
        const feedback = el('detail-feedback');
        if (feedback) feedback.textContent = '';
        showDetail(r);
        detailPanel?.open();
        el('request-detail-title')?.focus({ preventScroll: true });
    }

    const detailClose = el<HTMLButtonElement>('detail-close');
    const detailPanel: DrawerController | null =
        detailClose && window.modelcatDrawer
            ? window.modelcatDrawer(dialogEl, detailClose, {
                  afterClose(restoreFocus: boolean) {
                      if (restoreFocus) {
                          const reqId = trigger?.dataset.request;
                          const replacement = reqId
                              ? Array.from(document.querySelectorAll<HTMLButtonElement>('.history-row')).find(
                                    b => b.dataset.request === reqId && b.getClientRects().length > 0
                                )
                              : undefined;
                          const focusTarget = trigger?.isConnected
                              ? trigger
                              : replacement || el('history-refresh');
                          focusTarget?.focus({ preventScroll: true });
                      }
                      trigger = null;
                      detail = null;
                  }
              })
            : null;

    function renderHistory(): void {
        const known = new Set(archive.map(r => r.id));
        const live = running.filter(r => !known.has(r.id));
        const perSource = new Map<string, number>(counts.map(c => [c.source, Number(c.count) || 0]));
        for (const r of live) {
            const key = strVal(r.source_id);
            perSource.set(key, (perSource.get(key) || 0) + 1);
        }
        const names = new Map<string, string>(connections.map(c => [c.id, c.label]));
        for (const key of perSource.keys()) {
            if (!names.has(key)) {
                const matched = recent.find(r => strVal(r.source_id) === key);
                names.set(key, (matched ? strVal(matched.source_label) : '') || key || '未记录来源');
            }
        }
        const options: Array<[string, string]> = [
            ['*', '全部来源'],
            ...Array.from(names, ([id, name]): [string, string] => [id, name + '（' + (perSource.get(id) || 0) + '）'])
        ];
        const signature = JSON.stringify(options);
        if (sourceEl.dataset.signature !== signature) {
            const previous = sourceEl.value;
            sourceEl.replaceChildren(...options.map(([id, name]) => new Option(name, id)));
            sourceEl.value = names.has(previous) ? previous : '*';
            sourceEl.dataset.signature = signature;
        }
        const models = connections.reduce((n, c) => n + (c.models?.length ?? 0), 0);
        const connEl = el('history-connections');
        if (connEl) connEl.textContent = String(connections.length);
        const modelsEl = el('history-models');
        if (modelsEl) modelsEl.textContent = String(models);
        const checkedRange = rangeEl.querySelector<HTMLInputElement>(':checked');
        const periodEl = el('history-period');
        if (periodEl) {
            periodEl.textContent = (checkedRange?.parentElement?.textContent ?? '') + '请求';
        }
        const selectedLive = live.filter(r => sourceEl.value === '*' || sourceEl.value === strVal(r.source_id));
        const selectedCounts = counts.filter(c => sourceEl.value === '*' || sourceEl.value === c.source);
        const activeEl = el('history-active');
        if (activeEl) activeEl.textContent = String(selectedLive.length);
        const totalEl = el('history-total');
        if (totalEl) {
            totalEl.textContent = loaded
                ? String(selectedCounts.reduce((n, c) => n + (Number(c.count) || 0), selectedLive.length))
                : '—';
        }
        const failedEl = el('history-failed');
        if (failedEl) {
            failedEl.textContent = loaded
                ? String(selectedCounts.reduce((n, c) => n + (Number(c.failed) || 0), 0))
                : '—';
        }
        const visible = !statusEl.value || statusEl.value === 'running' ? selectedLive : [];
        const rows = statusEl.value === 'running' ? visible : visible.concat(archive);
        renderRows('history-rows', rows);
        const toolbar = document.querySelector<HTMLElement>('#history-log-panel .history-toolbar');
        const columns = document.querySelector<HTMLElement>('#history-log-panel .history-columns');
        const msgBox = el('history-message');
        if (loaded && msgBox) {
            if (rows.length > 0) {
                if (toolbar) toolbar.hidden = false;
                if (columns) columns.hidden = false;
                msgBox.replaceChildren();
            } else {
                const hasConnections = connections.length > 0;
                const rangeVal = checkedRange?.value || '1';
                const hasActiveFilter =
                    sourceEl.value !== '*' ||
                    statusEl.value !== '' ||
                    rangeVal !== '0';
                if (toolbar) toolbar.hidden = !hasConnections && !hasActiveFilter;
                if (columns) columns.hidden = true;
                const card = document.createElement('div');
                card.className = 'history-empty-card';
                const msgText = text(
                    'p',
                    hasActiveFilter
                        ? '当前筛选下没有调用记录'
                        : !hasConnections
                            ? '添加来源并调用模型后，可在这里查看请求记录。'
                            : '还没有调用记录'
                );
                msgText.className = 'history-empty-title';
                if (hasActiveFilter) {
                    const cta = document.createElement('button');
                    cta.type = 'button';
                    cta.textContent = '清除筛选';
                    cta.onclick = () => {
                        sourceEl.value = '*';
                        statusEl.value = '';
                        const allRange = rangeEl.querySelector<HTMLInputElement>('input[value="0"]');
                        if (allRange) allRange.checked = true;
                        void load();
                    };
                    card.append(msgText, cta);
                } else if (!hasConnections) {
                    const cta = document.createElement('button');
                    cta.type = 'button';
                    cta.className = 'primary';
                    cta.textContent = '添加来源';
                    window.modelcatVisuals?.setIcon?.(cta, 'plus');
                    cta.onclick = () => window.modelcatNavigateTo?.('models', { openAdd: true });
                    card.append(msgText, cta);
                } else {
                    const subText = text(
                        'p',
                        '调用模型后，请求记录会显示在这里。'
                    );
                    subText.className = 'history-empty-sub';
                    card.append(msgText, subText);
                }
                msgBox.replaceChildren(card);
            }
        }
        const moreBtn = el<HTMLButtonElement>('history-more');
        if (moreBtn) moreBtn.hidden = !next || statusEl.value === 'running';
    }

    function displayPage(data: HistoryPageResponse, filter: HistoryFilter, more: boolean): void {
        archive = more ? archive.concat(data.items) : data.items;
        counts = data.counts;
        next = data.next;
        loaded = true;
        displayedFilter = filter;
        renderHistory();
    }

    function syncShortcuts(): void {
        for (const button of shortcuts) {
            button.setAttribute('aria-pressed', String(statusEl.value === button.dataset.historyStatus));
        }
    }

    async function load(more = false, background = false): Promise<void> {
        syncShortcuts();
        const checkedRange = rangeEl.querySelector<HTMLInputElement>(':checked');
        const filter: HistoryFilter = {
            days: checkedRange?.value || '0',
            source: sourceEl.value,
            status: statusEl.value
        };
        if (filter.status === 'running') {
            pendingRequest?.abort();
            pendingRequest = null;
            busy = false;
            attempted = true;
            loaded = true;
            displayedFilter = filter;
            renderHistory();
            return;
        }
        pendingRequest?.abort();
        const request = new AbortController();
        pendingRequest = request;
        const startRev = completionRev;
        busy = true;
        attempted = true;
        const key = JSON.stringify(filter);
        if (!more && !background && !dirty) {
            const cached = firstPages.get(key);
            if (cached) displayPage(cached, filter, false);
        }
        const msgEl = el('history-message');
        if (!loaded && msgEl) msgEl.textContent = '正在读取请求记录…';
        const list = el('history-rows');
        list?.setAttribute('aria-busy', 'true');
        const refresh = el('history-refresh');
        refresh?.classList.remove('history-loading');
        const indicator = setTimeout(() => refresh?.classList.add('history-loading'), 180);
        const moreBtn = el<HTMLButtonElement>('history-more');
        if (moreBtn) moreBtn.disabled = true;
        const days = Number(filter.days);
        const params = new URLSearchParams({
            since: String(days ? Math.floor(Date.now() / 1000) - days * 86400 : 0)
        });
        if (filter.source !== '*') params.set('source', filter.source);
        if (filter.status) params.set('status', filter.status);
        if (more && next) params.set('before', next);
        try {
            const apiFn = resolveApiFn();
            if (!apiFn) throw new Error('API unavailable');
            const data = (await apiFn(
                '/api/request-history?' + params,
                null,
                request.signal
            )) as HistoryPageResponse;
            if (request.signal.aborted) return;
            lastLoadFailed = false;
            if (!more && completionRev === startRev) {
                firstPages.delete(key);
                firstPages.set(key, data);
                if (firstPages.size > 12) {
                    const oldestKey = firstPages.keys().next().value;
                    if (oldestKey !== undefined) firstPages.delete(oldestKey);
                }
            }
            if (completionRev === startRev) {
                dirty = false;
            }
            displayPage(data, filter, more);
        } catch (error: unknown) {
            if (request.signal.aborted) return;
            lastLoadFailed = true;
            if (displayedFilter) {
                const prevRange = rangeEl.querySelector<HTMLInputElement>(
                    'input[value="' + displayedFilter.days + '"]'
                );
                if (prevRange) prevRange.checked = true;
                sourceEl.value = displayedFilter.source;
                statusEl.value = displayedFilter.status;
                syncShortcuts();
            }
            const errMsg = error instanceof Error ? error.message : String(error);
            if (msgEl) msgEl.textContent = '读取失败，请刷新重试。' + errMsg;
        } finally {
            clearTimeout(indicator);
            if (pendingRequest === request) {
                pendingRequest = null;
                busy = false;
                refresh?.classList.remove('history-loading');
                list?.setAttribute('aria-busy', 'false');
                if (moreBtn) moreBtn.disabled = false;
            }
        }
    }

    for (const input of [sourceEl, rangeEl, statusEl]) {
        input.onchange = () => {
            void load();
        };
    }
    for (const button of shortcuts) {
        button.onclick = () => {
            const targetStatus = button.dataset.historyStatus ?? '';
            statusEl.value = statusEl.value === targetStatus ? '' : targetStatus;
            statusEl.dispatchEvent(new Event('change'));
        };
    }
    const moreButton = el<HTMLButtonElement>('history-more');
    if (moreButton) {
        moreButton.onclick = () => {
            void load(true);
        };
    }
    const refreshButton = el<HTMLButtonElement>('history-refresh');
    if (refreshButton) {
        refreshButton.onclick = () => {
            void load();
        };
    }

    const historyApi: ModelcatHistory = {
        configure(opts: HistoryCallbacks = {}) {
            callbacks = { ...callbacks, ...(opts || {}) } as ExtendedHistoryCallbacks;
            if (!busy && isLogPanelVisible() && (!loaded || lastLoadFailed || dirty) && resolveApiFn()) {
                void load(false, loaded);
            }
        },
        load,
        onLogShow() {
            if (!isLogPanelVisible()) return;
            if (!busy && (!attempted || dirty || lastLoadFailed)) {
                void load(false, loaded);
            } else if (!busy) {
                renderHistory();
            }
        },
        dismissDetail: () => {
            detailPanel?.dismiss();
        },
        openRecord(record: RequestRecord) {
            const row = el('history-rows')?.querySelector<HTMLElement>(
                '[data-request="' + CSS.escape(record.id) + '"]'
            );
            open(record, row || el('history-refresh'));
        },
        update(items: ConnectionItem[], records: RequestRecord[], active: RequestRecord[]) {
            const oldRunning = JSON.stringify(running);
            connections = items;
            const ids = new Set(records.map(r => r.id));
            running = active
                .filter(r => !ids.has(r.id))
                .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
            recent = running.concat(records.slice().reverse());
            if (dialogEl.open && detail) {
                const currentDetailId = detail.id;
                const fresh = recent.find(r => r.id === currentDetailId);
                if (fresh && JSON.stringify(detail) !== JSON.stringify(fresh)) showDetail(fresh);
            }
            const latest = records.at(-1)?.id || '';
            if (lastFinished !== latest) {
                completionRev++;
                dirty = true;
                firstPages.clear();
            }
            lastFinished = latest;
            if (isLogPanelVisible()) {
                if (!busy && (!attempted || (loaded && dirty && archive.length <= 50))) {
                    void load(false, loaded);
                } else if (!busy && oldRunning !== JSON.stringify(running)) {
                    renderHistory();
                }
            }
        }
    };
    window.modelcatHistory = historyApi;
})();
