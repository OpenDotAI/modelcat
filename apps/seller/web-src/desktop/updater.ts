import { byId, invoke } from './dom';
import type { HostUpdateApplyResponse, HostUpdateReport } from './types';

let hostUpdateReport: HostUpdateReport | null = null;
let hostUpdateChecking = false;
let hostUpdateApplying = false;
let hostUpdateConfirming = false;
let hostUpdateAppliedVersion: string | null = null;
let hostPassiveUpdateChecked = false;

export function formatVersionLabel(ver: unknown): string {
    const clean = String(ver || '').trim();
    if (!clean) return '未知版本';
    return clean.startsWith('v') || clean.startsWith('V') ? clean : ('v' + clean);
}

export function setHostUpdateBadge(visible: boolean): void {
    const navBtn = document.querySelector<HTMLElement>('.sidebar-entry[data-nav-id="settings"]');
    const updateTabBtn = document.querySelector<HTMLElement>('#settings-tabs [data-settings-tab="update"]');
    for (const el of [navBtn, updateTabBtn]) {
        if (!el) continue;
        if (visible) el.dataset.updateBadge = 'true';
        else delete el.dataset.updateBadge;
    }
    if (navBtn) {
        const dot = navBtn.querySelector<HTMLElement>('.sidebar-update-dot');
        if (dot) dot.hidden = !visible;
        const label = visible ? '设置（有新版本可用）' : '设置';
        navBtn.title = label;
        navBtn.setAttribute('aria-label', label);
    }
}

function appendReleaseInlineCode(parent: Node & ParentNode, text: string): void {
    const source = String(text || '');
    const codeRe = /`([^`]+)`/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = codeRe.exec(source)) !== null) {
        if (match.index > cursor) {
            parent.append(document.createTextNode(source.slice(cursor, match.index)));
        }
        const code = document.createElement('code');
        code.textContent = match[1];
        parent.append(code);
        cursor = codeRe.lastIndex;
    }
    if (cursor < source.length) {
        parent.append(document.createTextNode(source.slice(cursor)));
    }
}

function appendReleaseInlineMarkdown(parent: Node & ParentNode, text: string): void {
    const source = String(text || '');
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let cursor = 0;
    let match: RegExpExecArray | null;
    while ((match = tokenRe.exec(source)) !== null) {
        if (match.index > cursor) {
            parent.append(document.createTextNode(source.slice(cursor, match.index)));
        }
        const token = match[0];
        if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
            const strong = document.createElement('strong');
            appendReleaseInlineCode(strong, token.slice(2, -2));
            parent.append(strong);
        } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
            const code = document.createElement('code');
            code.textContent = token.slice(1, -1);
            parent.append(code);
        } else {
            parent.append(document.createTextNode(token));
        }
        cursor = tokenRe.lastIndex;
    }
    if (cursor < source.length) {
        parent.append(document.createTextNode(source.slice(cursor)));
    }
}

export function renderReleaseNotes(el: HTMLElement | null, rawText: string | null | undefined): void {
    if (!el) return;
    el.replaceChildren();
    const cleaned = String(rawText || '').replace(/\r\n?/g, '\n').trim();
    if (!cleaned) return;

    const fragment = document.createDocumentFragment();
    let currentList: HTMLUListElement | null = null;
    const flushList = (): void => {
        if (currentList) {
            fragment.append(currentList);
            currentList = null;
        }
    };

    for (const rawLine of cleaned.split('\n')) {
        const line = rawLine.trim();
        if (!line) {
            flushList();
            continue;
        }
        if (/^#\s+ModelCat\s+updates\b/i.test(line)) {
            flushList();
            continue;
        }
        const headingMatch = line.match(/^#{1,4}\s+(.+)$/);
        if (headingMatch) {
            flushList();
            const heading = document.createElement('h3');
            heading.className = 'update-notes-heading';
            heading.textContent = headingMatch[1].trim();
            fragment.append(heading);
            continue;
        }
        const itemMatch = line.match(/^[-*•]\s+(.+)$/);
        if (itemMatch) {
            if (!currentList) {
                currentList = document.createElement('ul');
                currentList.className = 'update-notes-list';
            }
            const li = document.createElement('li');
            appendReleaseInlineMarkdown(li, itemMatch[1].trim());
            currentList.append(li);
            continue;
        }
        flushList();
        const p = document.createElement('p');
        p.className = 'update-notes-paragraph';
        appendReleaseInlineMarkdown(p, line);
        fragment.append(p);
    }
    flushList();
    el.append(fragment);
}

export function resetHostUpdateConfirm(): void {
    hostUpdateConfirming = false;
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const cancelBtn = byId<HTMLButtonElement>('apply-update-cancel');
    const confirmNote = byId('apply-update-confirm-note');
    if (applyBtn) {
        applyBtn.dataset.confirming = 'false';
        applyBtn.textContent = '立即更新';
    }
    if (cancelBtn) cancelBtn.hidden = true;
    if (confirmNote) {
        confirmNote.textContent = '';
        confirmNote.hidden = true;
    }
}

export function renderHostUpdateReport(report: HostUpdateReport | null): void {
    hostUpdateReport = report;
    const pill = byId('update-version-pill');
    const statusLine = byId('update-status');
    const availBox = byId('update-available');
    const latestBadge = byId('update-latest-badge');
    const notesBox = byId('update-notes');
    const reasonEl = byId('update-reason');
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const checkBtn = byId<HTMLButtonElement>('check-update-btn');

    if (pill && report?.current_version) {
        pill.textContent = formatVersionLabel(report.current_version);
    }

    if (checkBtn) checkBtn.disabled = hostUpdateChecking || hostUpdateApplying;

    if (!report) return;

    if (report.error) {
        setHostUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = String(report.error);
            statusLine.dataset.tone = 'error';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
        return;
    }

    if (hostUpdateAppliedVersion && report.latest_version === hostUpdateAppliedVersion) {
        setHostUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = '已更新至 ' + formatVersionLabel(hostUpdateAppliedVersion) + '，重启应用后生效。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        if (applyBtn) applyBtn.disabled = true;
        resetHostUpdateConfirm();
        return;
    }

    setHostUpdateBadge(Boolean(report.update_available));

    if (report.update_available && report.latest_version) {
        const latestLabel = formatVersionLabel(report.latest_version);
        if (statusLine) {
            statusLine.textContent = '发现官方签名新版本 ' + latestLabel + '，校验通过后可自动替换安装。';
            statusLine.dataset.tone = 'warn';
        }
        if (latestBadge) latestBadge.textContent = latestLabel;
        if (notesBox) renderReleaseNotes(notesBox, report.notes);
        if (availBox) availBox.hidden = false;

        const canApply = report.can_apply === true;
        if (reasonEl) {
            if (!canApply && report.cannot_apply_reason) {
                reasonEl.textContent = String(report.cannot_apply_reason);
                reasonEl.hidden = false;
            } else {
                reasonEl.textContent = '';
                reasonEl.hidden = true;
            }
        }
        if (applyBtn) {
            applyBtn.disabled = hostUpdateApplying || hostUpdateChecking || !canApply;
            if (!hostUpdateConfirming) {
                applyBtn.dataset.confirming = 'false';
                applyBtn.textContent = '立即更新';
            }
        }
    } else if (report.platform_supported === false) {
        if (statusLine) {
            statusLine.textContent = '当前平台（' + String(report.target || '未知') + '）暂未发布更新包。';
            statusLine.dataset.tone = 'warn';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
    } else {
        if (statusLine) {
            statusLine.textContent = '当前已是最新版本（' + formatVersionLabel(report.current_version) + '）。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        resetHostUpdateConfirm();
    }
}

export async function loadHostUpdateStatus(force = false): Promise<boolean> {
    if (!window.__TAURI__?.core?.invoke || hostUpdateChecking || hostUpdateApplying) return false;
    if (!force && hostUpdateReport && !hostUpdateReport.error) {
        renderHostUpdateReport(hostUpdateReport);
        return true;
    }
    hostUpdateChecking = true;
    resetHostUpdateConfirm();
    const checkBtn = byId<HTMLButtonElement>('check-update-btn');
    const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
    const statusLine = byId('update-status');
    if (checkBtn) checkBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    if (statusLine && (force || !hostUpdateReport)) {
        statusLine.textContent = '正在检查更新…';
        delete statusLine.dataset.tone;
    }
    let succeeded = false;
    try {
        const report = await invoke<HostUpdateReport>('host_update_check', { force: Boolean(force) });
        succeeded = true;
        if (hostUpdateAppliedVersion && report?.latest_version && report.latest_version !== hostUpdateAppliedVersion) {
            hostUpdateAppliedVersion = null;
        }
        hostUpdateChecking = false;
        renderHostUpdateReport(report);
    } catch (error) {
        if (statusLine) {
            statusLine.textContent = '检查更新失败：' + String(error);
            statusLine.dataset.tone = 'error';
        }
    } finally {
        hostUpdateChecking = false;
        if (checkBtn) checkBtn.disabled = hostUpdateApplying;
        if (!succeeded && applyBtn) {
            applyBtn.disabled = hostUpdateApplying || !hostUpdateReport?.can_apply || Boolean(hostUpdateAppliedVersion);
        }
    }
    return succeeded;
}

export function isHostPassiveUpdateChecked(): boolean {
    return hostPassiveUpdateChecked;
}

export function markHostPassiveUpdateChecked(): void {
    hostPassiveUpdateChecked = true;
}

export function initUpdater(): void {
    byId('check-update-btn')?.addEventListener('click', () => {
        void loadHostUpdateStatus(true);
    });

    byId('apply-update-cancel')?.addEventListener('click', () => {
        resetHostUpdateConfirm();
    });

    byId('apply-update-btn')?.addEventListener('click', async () => {
        if (hostUpdateApplying || hostUpdateChecking || hostUpdateAppliedVersion || !hostUpdateReport?.update_available || !hostUpdateReport?.can_apply) {
            return;
        }
        const applyBtn = byId<HTMLButtonElement>('apply-update-btn');
        const cancelBtn = byId<HTMLButtonElement>('apply-update-cancel');
        const confirmNote = byId('apply-update-confirm-note');
        const checkBtn = byId<HTMLButtonElement>('check-update-btn');
        const statusLine = byId('update-status');
        const latestLabel = formatVersionLabel(hostUpdateReport.latest_version);
        const isMacApp = hostUpdateReport.install_kind === 'macos-app';

        if (!hostUpdateConfirming) {
            hostUpdateConfirming = true;
            if (cancelBtn) cancelBtn.hidden = false;
            if (applyBtn) {
                applyBtn.dataset.confirming = 'true';
                applyBtn.textContent = isMacApp ? '确认更新并重启' : '确认更新';
            }
            if (confirmNote) {
                confirmNote.textContent = isMacApp
                    ? ('安装 ' + latestLabel + ' 后将自动重启 ModelCat')
                    : ('将下载校验并安装 ' + latestLabel);
                confirmNote.hidden = false;
            }
            return;
        }

        hostUpdateApplying = true;
        hostUpdateConfirming = false;
        if (applyBtn) {
            applyBtn.disabled = true;
            applyBtn.dataset.confirming = 'false';
            applyBtn.textContent = '正在下载并安装…';
        }
        if (cancelBtn) cancelBtn.hidden = true;
        if (confirmNote) {
            confirmNote.textContent = '';
            confirmNote.hidden = true;
        }
        if (checkBtn) checkBtn.disabled = true;
        if (statusLine) {
            statusLine.textContent = '正在下载更新包并校验数字签名，请稍候…';
            statusLine.dataset.tone = 'warn';
        }

        try {
            const res = await invoke<HostUpdateApplyResponse>('host_update_apply', {
                expectedVersion: hostUpdateReport.latest_version || null,
                expectedSha256: hostUpdateReport.asset_sha256 || null,
            });
            setHostUpdateBadge(false);
            if (statusLine) {
                statusLine.textContent = String(res?.message || ('已更新至 ' + latestLabel + '，重启应用后生效'));
                statusLine.dataset.tone = 'ok';
            }
            if (res?.restarting) {
                if (applyBtn) applyBtn.textContent = '正在重启…';
            } else {
                hostUpdateApplying = false;
                hostUpdateAppliedVersion = res?.version || hostUpdateReport.latest_version || null;
                if (checkBtn) checkBtn.disabled = false;
                if (applyBtn) {
                    applyBtn.disabled = true;
                    applyBtn.textContent = '已更新，待重启';
                }
                const updateAvailable = byId('update-available');
                if (updateAvailable) updateAvailable.hidden = true;
            }
        } catch (error) {
            hostUpdateApplying = false;
            const errText = String(error);
            if (errText.includes('最新版本已变更为')) {
                if (checkBtn) checkBtn.disabled = false;
                resetHostUpdateConfirm();
                const refreshed = await loadHostUpdateStatus(true);
                if (refreshed && statusLine && hostUpdateReport?.update_available && !hostUpdateReport.error) {
                    statusLine.textContent = '已发现更新版本，请再次点击「立即更新」确认安装';
                    statusLine.dataset.tone = 'warn';
                }
                return;
            }
            if (statusLine) {
                statusLine.textContent = '更新失败：' + errText;
                statusLine.dataset.tone = 'error';
            }
            if (checkBtn) checkBtn.disabled = false;
            resetHostUpdateConfirm();
            if (applyBtn) applyBtn.disabled = !hostUpdateReport?.can_apply;
        }
    });
}
