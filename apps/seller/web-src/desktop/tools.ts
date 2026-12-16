import { renderToolWorkspaceState } from './lifecycle';

interface VmToolStatus {
    state: string;
    authorized?: boolean;
    autostart?: boolean;
    internet?: boolean;
}

interface VmToolFailure {
    action: string;
    label: string;
    reason: string;
    detail: string;
}

interface VmToolOperation {
    tool: string;
    start: number;
    message: string;
}

interface ToolStartProgressPayload {
    tool: string;
    message: string;
}

const TOOL_STATE_LABELS: Record<string, string> = {
    not_created: '未启动',
    running: '运行中',
    exited: '已停止',
    created: '等待启动',
    restarting: '重启中',
};

const TOOL_PENDING_TEXT: Record<string, string> = {
    authorize: '正在创建工具目录…',
    start: '正在启动工具…',
    stop: '正在停止工具…',
    restart: '正在重启工具…',
};

const TOOL_ACTION_NAMES: Record<string, string> = {
    authorize: '创建目录',
    start: '启动',
    restart: '重启',
    stop: '停止',
    enable: '设置自动启动',
    disable: '设置自动启动',
    online: '设置外网访问',
    offline: '设置外网访问',
};

export function initVmTools(): void {
    const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
        document.getElementById(id) as T | null;
    const picker = byId<HTMLElement>('tool-picker');
    const details = byId<HTMLElement>('tool-details');
    if (!picker || !details) return;

    const currentTool = (): string =>
        picker.querySelector<HTMLInputElement>(':checked')?.value || 'codex';
    const invokeTool = (tool: string, action: string): Promise<string> => {
        const core = window.__TAURI__?.core;
        if (!core) return Promise.reject(new Error('Tauri runtime unavailable'));
        return core.invoke<string>('vm_tool', { tool, action });
    };

    const statuses = new Map<string, VmToolStatus>();
    const failures = new Map<string, VmToolFailure>();
    let workspaceRunning: boolean | undefined;
    let revision = 0;
    let operation: VmToolOperation | null = null;
    let reading = false;

    const badge = (state: string, text: string): void => {
        window.modelcatVisuals?.stateBadge(byId('tool-status'), state, text);
    };

    function elapsed(): void {
        const visible = operation?.tool === currentTool();
        const elapsedEl = byId('tool-elapsed');
        if (!elapsedEl) return;
        elapsedEl.hidden = !visible;
        if (visible && operation) {
            elapsedEl.textContent =
                '已用 ' + Math.floor((Date.now() - operation.start) / 1000) + ' 秒';
        }
    }

    function showStatus(status: VmToolStatus | undefined): void {
        const nameEl = byId('tool-container-name');
        if (nameEl) {
            nameEl.textContent = (currentTool() === 'codex' ? 'Codex' : 'Claude Code') + ' 工具';
        }
        const codexRow = byId('codex-account-row');
        if (codexRow) codexRow.hidden = currentTool() !== 'codex';
        details!.inert = false;
        details!.removeAttribute('aria-busy');

        const running = status?.state === 'running';
        const authBtn = byId<HTMLButtonElement>('authorize');
        const startBtn = byId<HTMLButtonElement>('tool-start');
        const stopBtn = byId<HTMLButtonElement>('stop');
        const restartBtn = byId<HTMLButtonElement>('restart');
        const autostartEl = byId<HTMLInputElement>('autostart');
        const refreshBtn = byId<HTMLButtonElement>('refresh');
        const folderStateEl = byId('tool-folder-state');
        const internetEl = byId<HTMLInputElement>('tool-internet');
        const networkHintEl = byId('tool-network-hint');
        const errorEl = byId('tool-error');

        if (authBtn) authBtn.hidden = !status || Boolean(status.authorized);
        if (startBtn) startBtn.hidden = !status?.authorized || running;
        if (stopBtn) stopBtn.hidden = !running;
        if (restartBtn) restartBtn.hidden = !status?.authorized || status.state === 'not_created';
        if (autostartEl) {
            autostartEl.checked = Boolean(status?.autostart);
            autostartEl.disabled = !status?.authorized;
        }
        if (refreshBtn) refreshBtn.hidden = !workspaceRunning;
        if (folderStateEl) {
            folderStateEl.textContent = status
                ? status.authorized
                    ? '工作区内的 /workspace，可读写'
                    : '在工作区内保存此工具读写的项目文件'
                : workspaceRunning
                  ? '正在读取目录状态'
                  : '启动工作区后可创建专用目录';
        }

        const busy = Boolean(operation);
        for (const id of ['authorize', 'tool-start', 'stop', 'restart']) {
            const btn = byId<HTMLButtonElement>(id);
            if (btn) btn.disabled = busy;
        }
        if (autostartEl) autostartEl.disabled = busy || !status?.authorized;
        if (internetEl) {
            internetEl.checked = status?.internet ?? true;
            internetEl.disabled = busy || !status?.authorized || running;
        }
        if (networkHintEl) {
            networkHintEl.textContent = running
                ? '停止工具后可更改'
                : '关闭后仅可通过 ModelCat 调用模型';
        }
        const failure = failures.get(currentTool());
        if (errorEl) {
            errorEl.hidden = !failure;
            errorEl.textContent = failure
                ? failure.reason || '可在工具日志中查看失败详情。'
                : '';
        }

        if (operation?.tool === currentTool()) {
            badge('pending', operation.message);
        } else if (failure && status && !running) {
            badge('offline', failure.label);
        } else if (status) {
            badge(
                running ? 'online' : status.state === 'restarting' ? 'pending' : 'idle',
                TOOL_STATE_LABELS[status.state] || status.state
            );
        } else if (workspaceRunning) {
            badge('pending', '正在读取工具状态');
        } else {
            renderToolWorkspaceState();
        }
        elapsed();
    }

    function showLogs(logs: string): void {
        const tool = currentTool();
        const name = tool === 'claude' ? 'Claude Code' : 'Codex';
        const titleEl = byId('log-title');
        if (titleEl) titleEl.textContent = name + ' 工具日志';
        const list = byId('tool-events');
        if (!list) return;
        const expanded = new Set(
            [...list.querySelectorAll<HTMLDetailsElement>('details[open]')].map(
                item => item.dataset.key
            )
        );
        list.replaceChildren();

        const append = (parent: HTMLElement, tag: string, text: string): HTMLElement => {
            const element = document.createElement(tag);
            element.textContent = text;
            parent.append(element);
            return element;
        };

        const failure = failures.get(tool);
        if (failure) {
            append(list, 'strong', failure.label);
            append(list, 'pre', failure.detail);
        }

        const groups: Array<{ message: string; version: string | undefined; times: string[] }> = [];
        const versionPattern =
            tool === 'claude'
                ? /^(\d+\.\d+\.\d+(?:[-+][\w.-]+)?) \(Claude Code\)$/
                : /^codex-cli (\d+\.\d+\.\d+(?:[-+][\w.-]+)?)$/;
        for (const line of logs.trimEnd().split('\n')) {
            if (!line && !logs) continue;
            const match = /^(\d{4}-\d\d-\d\dT\S+Z) (.*)$/.exec(line);
            const message = match ? match[2] : line;
            const version = match ? versionPattern.exec(message)?.[1] : undefined;
            const previous = groups[groups.length - 1];
            if (version && previous?.version === version) previous.times.push(match![1]);
            else groups.push({ message, version, times: match ? [match[1]] : [] });
        }

        const local = (stamp: string): string =>
            new Date(stamp.replace(/(\.\d{3})\d+Z$/, '$1Z')).toLocaleString('zh-CN', {
                hour12: false,
            });
        for (const group of groups) {
            const row = document.createElement('div');
            list.append(row);
            if (group.times.length) append(row, 'small', local(group.times[group.times.length - 1]));
            if (group.version) {
                append(row, 'strong', '启动时检查版本：' + name + ' ' + group.version);
                if (group.times.length > 1) {
                    const detailsEl = document.createElement('details');
                    detailsEl.dataset.key = tool + group.times[0];
                    detailsEl.open = expanded.has(detailsEl.dataset.key);
                    row.append(detailsEl);
                    append(detailsEl, 'summary', '查看 ' + group.times.length + ' 次检查时间');
                    append(detailsEl, 'pre', group.times.map(local).join('\n'));
                }
            } else {
                append(row, 'pre', group.message);
            }
        }
        if (!groups.length && !failure) {
            append(list, 'p', workspaceRunning ? '暂无工具日志' : '启动工作区后可查看日志');
        }
    }

    async function refreshTools(): Promise<void> {
        if (!workspaceRunning || operation || reading) return;
        const version = ++revision;
        const tool = currentTool();
        reading = true;
        try {
            const status = JSON.parse(await invokeTool(tool, 'status')) as VmToolStatus;
            if (version !== revision) return;
            statuses.set(tool, status);
            showStatus(status);
            const logs = await invokeTool(tool, 'logs');
            if (version === revision) showLogs(logs);
        } catch (failure) {
            if (version === revision) {
                if (!statuses.has(tool)) badge('offline', '无法读取工具状态');
                showLogs(String(failure));
            }
        } finally {
            if (version === revision) reading = false;
        }
    }

    async function update(action?: string): Promise<void> {
        if (!action) return refreshTools();
        if (!workspaceRunning || operation) return;
        const tool = currentTool();
        revision++;
        reading = false;
        operation = {
            tool,
            start: Date.now(),
            message: TOOL_PENDING_TEXT[action] || '正在保存设置',
        };
        showStatus(statuses.get(tool));
        const timer = window.setInterval(elapsed, 1000);
        try {
            await invokeTool(tool, action);
            if (['start', 'restart'].includes(action) || failures.get(tool)?.action === action) {
                failures.delete(tool);
            }
        } catch (failure) {
            const detail = String(failure);
            const reason = detail.match(
                /(?:(?:工作区|虚拟机)操作 shell 失败：)([^\n]+?)(?:。详细信息：|\n|$)/
            )?.[1];
            failures.set(tool, {
                action,
                label: (TOOL_ACTION_NAMES[action] || action) + '失败',
                reason: reason && /^[\u3400-\u9fff]/.test(reason) ? reason : '',
                detail,
            });
        } finally {
            clearInterval(timer);
            operation = null;
            showStatus(statuses.get(currentTool()));
            showLogs('');
            await refreshTools();
        }
    }

    function selectTool(): void {
        revision++;
        reading = false;
        showStatus(statuses.get(currentTool()));
        showLogs('');
        if (workspaceRunning) void refreshTools();
    }

    void window.__TAURI__?.event?.listen<ToolStartProgressPayload>(
        'tool-start-progress',
        ({ payload }) => {
            if (operation?.tool !== payload.tool) return;
            operation.message = payload.message;
            if (currentTool() === payload.tool) badge('pending', payload.message);
        }
    );

    const internetEl = byId<HTMLInputElement>('tool-internet');
    if (internetEl) {
        internetEl.onchange = event => {
            const target = event.target as HTMLInputElement | null;
            void update(target?.checked ? 'online' : 'offline');
        };
    }
    const manageCodexBtn = byId<HTMLButtonElement>('manage-codex-account');
    if (manageCodexBtn) {
        manageCodexBtn.onclick = event => {
            window.modelcatOpenPage?.('account', event.currentTarget as HTMLElement | null);
        };
    }
    picker.onchange = selectTool;
    document
        .querySelector('[data-open-dialog="tool-log-dialog"]')
        ?.addEventListener('click', () => {
            void refreshTools();
        });
    const refreshBtn = byId<HTMLButtonElement>('refresh');
    if (refreshBtn) refreshBtn.onclick = () => { void update(); };
    const autostartEl = byId<HTMLInputElement>('autostart');
    if (autostartEl) {
        autostartEl.onchange = event => {
            const target = event.target as HTMLInputElement | null;
            void update(target?.checked ? 'enable' : 'disable');
        };
    }
    for (const action of ['authorize', 'start', 'stop', 'restart']) {
        const btn = byId<HTMLButtonElement>(action === 'start' ? 'tool-start' : action);
        if (btn) btn.onclick = () => { void update(action); };
    }

    window.modelcatUpdateTools = (isRunning: boolean): void => {
        if (workspaceRunning === isRunning) {
            if (isRunning) void update();
            return;
        }
        statuses.clear();
        failures.clear();
        workspaceRunning = isRunning;
        selectTool();
    };
}
