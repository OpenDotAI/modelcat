import type { RequestRecord } from '../types';
import type { WorkspaceNodeSnapshot } from './types';

export function $<T extends Element = HTMLElement>(selector: string): T | null {
    return document.querySelector<T>(selector);
}

const noticeTimers = new WeakMap<HTMLElement, number>();

export function notify(message: string, target: HTMLElement | null = $('#notice')): void {
    if (!target) return;
    const prevTimer = noticeTimers.get(target);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    target.textContent = message;
    noticeTimers.set(
        target,
        window.setTimeout(() => {
            if (target.textContent === message) target.textContent = '';
        }, 7000)
    );
}

export function formatFriendlyApiError(raw: unknown): string {
    const text = String(raw || '').trim();
    if (!text) return text;
    if (/no online channel with available capacity/i.test(text)) {
        return '当前暂无卖家在线提供该模型，请稍后再试或切换其他来源';
    }
    return text;
}

export function healthText(value: boolean | null | undefined, up: string, down: string): string {
    return value == null ? '未知' : value ? up : down;
}

export function countRecentRequests(
    records: RequestRecord[] | undefined,
    nowSec: number = Math.floor(Date.now() / 1000)
): number {
    if (!Array.isArray(records) || !records.length) return 0;
    const cutoff = nowSec - 120;
    let count = 0;
    for (const record of records) {
        if (record && typeof record.at === 'number' && record.at >= cutoff) count++;
    }
    return count;
}

export function countBridgedModels(snapshot: WorkspaceNodeSnapshot | null): number {
    let total = 0;
    for (const conn of snapshot?.connections || []) {
        if (conn?.enabled !== false && conn?.private_bridge_enabled && conn?.private_bridge_eligible !== false) {
            total += Array.isArray(conn.models) ? conn.models.length : 0;
        }
    }
    return total;
}

const copyButtonTimers = new WeakMap<HTMLButtonElement, number>();

export async function copyButtonText(button: HTMLButtonElement | null, text: string): Promise<void> {
    if (!button || !text) return;
    let copied = false;
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            copied = true;
        } catch {
            copied = false;
        }
    }
    if (!copied) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            copied = document.execCommand('copy');
            ta.remove();
        } catch {
            copied = false;
        }
    }
    if (!copied) {
        notify('复制失败，请手动复制');
        return;
    }
    const prevTimer = copyButtonTimers.get(button);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    const prevTitle = button.dataset.origTitle ?? button.title ?? '复制';
    button.dataset.origTitle = prevTitle;
    window.modelcatVisuals?.setIcon(button, 'check');
    button.dataset.copied = 'true';
    button.title = '已复制';
    copyButtonTimers.set(
        button,
        window.setTimeout(() => {
            window.modelcatVisuals?.setIcon(button, 'copy');
            delete button.dataset.copied;
            button.title = prevTitle;
        }, 1600)
    );
}

export function getErrorMessage(error: unknown): string {
    if (error instanceof Error) return error.message;
    if (typeof error === 'object' && error !== null && 'message' in error) {
        return String((error as { message?: unknown }).message ?? '');
    }
    return String(error ?? '');
}
