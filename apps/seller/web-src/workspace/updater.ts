import { api } from './api';
import { $, getErrorMessage } from './dom';
import { embedded, workspaceState } from './state';
import type { SoftwareUpdateApplyResponse, SoftwareUpdateReport } from './types';

export function formatUpdateVersion(ver: unknown): string {
    const clean = String(ver || '').trim();
    if (!clean) return '未知版本';
    return clean.startsWith('v') || clean.startsWith('V') ? clean : 'v' + clean;
}

export function setSoftwareUpdateBadge(visible: boolean): void {
    const navBtn = document.querySelector<HTMLElement>('.sidebar-entry[data-nav-id="network"]');
    if (!navBtn) return;
    if (visible) navBtn.dataset.updateBadge = 'true';
    else delete navBtn.dataset.updateBadge;
    const label = visible ? '设置（有新版本可用）' : '设置';
    navBtn.title = label;
    navBtn.setAttribute('aria-label', label);
}

export function resetSoftwareUpdateConfirm(): void {
    workspaceState.softwareUpdateConfirming = false;
    const applyBtn = $<HTMLButtonElement>('#apply-update-btn');
    const cancelBtn = $<HTMLButtonElement>('#apply-update-cancel');
    if (applyBtn) {
        applyBtn.dataset.confirming = 'false';
        applyBtn.textContent = '立即更新';
    }
    if (cancelBtn) cancelBtn.hidden = true;
}

export function renderSoftwareUpdateReport(report: SoftwareUpdateReport | null): void {
    workspaceState.softwareUpdateReport = report;
    const pill = $<HTMLElement>('#update-version-pill');
    const statusLine = $<HTMLElement>('#update-status');
    const availBox = $<HTMLElement>('#update-available');
    const latestBadge = $<HTMLElement>('#update-latest-badge');
    const notesBox = $<HTMLElement>('#update-notes');
    const reasonEl = $<HTMLElement>('#update-reason');
    const applyBtn = $<HTMLButtonElement>('#apply-update-btn');
    const checkBtn = $<HTMLButtonElement>('#check-update-btn');

    if (pill && report?.current_version) {
        pill.textContent = formatUpdateVersion(report.current_version);
    }
    if (checkBtn) {
        checkBtn.disabled =
            workspaceState.softwareUpdateChecking || workspaceState.softwareUpdateApplying;
    }
    if (!report) return;

    if (report.error) {
        setSoftwareUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent = String(report.error);
            statusLine.dataset.tone = 'error';
        }
        if (availBox) availBox.hidden = true;
        resetSoftwareUpdateConfirm();
        return;
    }

    if (
        workspaceState.softwareUpdateAppliedVersion &&
        report.latest_version === workspaceState.softwareUpdateAppliedVersion
    ) {
        setSoftwareUpdateBadge(false);
        if (statusLine) {
            statusLine.textContent =
                '已更新至 ' +
                formatUpdateVersion(workspaceState.softwareUpdateAppliedVersion) +
                '，重启服务后生效。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        if (applyBtn) applyBtn.disabled = true;
        resetSoftwareUpdateConfirm();
        return;
    }

    setSoftwareUpdateBadge(Boolean(report.update_available));

    if (report.update_available && report.latest_version) {
        const latestLabel = formatUpdateVersion(report.latest_version);
        if (statusLine) {
            statusLine.textContent =
                '发现官方签名新版本 ' + latestLabel + '，校验通过后可自动替换安装。';
            statusLine.dataset.tone = 'warn';
        }
        if (latestBadge) latestBadge.textContent = latestLabel;
        if (notesBox) notesBox.textContent = String(report.notes || '').trim();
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
            applyBtn.disabled =
                workspaceState.softwareUpdateApplying ||
                workspaceState.softwareUpdateChecking ||
                !canApply;
            if (!workspaceState.softwareUpdateConfirming) {
                applyBtn.dataset.confirming = 'false';
                applyBtn.textContent = '立即更新';
            }
        }
    } else if (report.platform_supported === false) {
        if (statusLine) {
            statusLine.textContent =
                '当前平台（' + String(report.target || '未知') + '）暂未发布更新包。';
            statusLine.dataset.tone = 'warn';
        }
        if (availBox) availBox.hidden = true;
        resetSoftwareUpdateConfirm();
    } else {
        if (statusLine) {
            statusLine.textContent =
                '当前已是最新版本（' + formatUpdateVersion(report.current_version) + '）。';
            statusLine.dataset.tone = 'ok';
        }
        if (availBox) availBox.hidden = true;
        resetSoftwareUpdateConfirm();
    }
}

export async function loadSoftwareUpdateStatus(force = false): Promise<void> {
    if (
        embedded ||
        !workspaceState.token ||
        workspaceState.softwareUpdateChecking ||
        workspaceState.softwareUpdateApplying
    ) {
        return;
    }
    if (
        !force &&
        workspaceState.softwareUpdateReport &&
        !workspaceState.softwareUpdateReport.error
    ) {
        renderSoftwareUpdateReport(workspaceState.softwareUpdateReport);
        return;
    }
    workspaceState.softwareUpdateChecking = true;
    resetSoftwareUpdateConfirm();
    const checkBtn = $<HTMLButtonElement>('#check-update-btn');
    const applyBtn = $<HTMLButtonElement>('#apply-update-btn');
    const statusLine = $<HTMLElement>('#update-status');
    if (checkBtn) checkBtn.disabled = true;
    if (applyBtn) applyBtn.disabled = true;
    if (statusLine && (force || !workspaceState.softwareUpdateReport)) {
        statusLine.textContent = '正在检查更新…';
        delete statusLine.dataset.tone;
    }
    let succeeded = false;
    try {
        const path = force ? '/api/update/check?force=true' : '/api/update/check';
        const report = await api<SoftwareUpdateReport>(path);
        succeeded = true;
        if (
            workspaceState.softwareUpdateAppliedVersion &&
            report?.latest_version &&
            report.latest_version !== workspaceState.softwareUpdateAppliedVersion
        ) {
            workspaceState.softwareUpdateAppliedVersion = null;
        }
        workspaceState.softwareUpdateChecking = false;
        renderSoftwareUpdateReport(report);
    } catch (error) {
        if (statusLine) {
            statusLine.textContent = '检查更新失败：' + getErrorMessage(error);
            statusLine.dataset.tone = 'error';
        }
    } finally {
        workspaceState.softwareUpdateChecking = false;
        if (checkBtn) checkBtn.disabled = workspaceState.softwareUpdateApplying;
        if (!succeeded && applyBtn) {
            applyBtn.disabled =
                workspaceState.softwareUpdateApplying ||
                !workspaceState.softwareUpdateReport?.can_apply ||
                Boolean(workspaceState.softwareUpdateAppliedVersion);
        }
    }
}

export function initUpdaterListeners(): void {
    $('#check-update-btn')?.addEventListener('click', () => {
        void loadSoftwareUpdateStatus(true);
    });

    $('#apply-update-cancel')?.addEventListener('click', () => {
        resetSoftwareUpdateConfirm();
    });

    $('#apply-update-btn')?.addEventListener('click', async () => {
        if (
            embedded ||
            !workspaceState.token ||
            workspaceState.softwareUpdateApplying ||
            workspaceState.softwareUpdateChecking ||
            workspaceState.softwareUpdateAppliedVersion ||
            !workspaceState.softwareUpdateReport?.update_available ||
            !workspaceState.softwareUpdateReport?.can_apply
        ) {
            return;
        }
        const applyBtn = $<HTMLButtonElement>('#apply-update-btn');
        const cancelBtn = $<HTMLButtonElement>('#apply-update-cancel');
        const checkBtn = $<HTMLButtonElement>('#check-update-btn');
        const statusLine = $<HTMLElement>('#update-status');
        const latestLabel = formatUpdateVersion(
            workspaceState.softwareUpdateReport.latest_version
        );

        if (!workspaceState.softwareUpdateConfirming) {
            workspaceState.softwareUpdateConfirming = true;
            if (applyBtn) {
                applyBtn.dataset.confirming = 'true';
                applyBtn.textContent = '确认更新至 ' + latestLabel + '？';
            }
            if (cancelBtn) cancelBtn.hidden = false;
            return;
        }

        workspaceState.softwareUpdateApplying = true;
        workspaceState.softwareUpdateConfirming = false;
        if (applyBtn) {
            applyBtn.disabled = true;
            applyBtn.dataset.confirming = 'false';
            applyBtn.textContent = '正在下载并安装…';
        }
        if (cancelBtn) cancelBtn.hidden = true;
        if (checkBtn) checkBtn.disabled = true;
        if (statusLine) {
            statusLine.textContent = '正在下载更新包并校验数字签名，请稍候…';
            statusLine.dataset.tone = 'warn';
        }

        try {
            const res = await api<SoftwareUpdateApplyResponse>('/api/update/apply', {
                expected_version: workspaceState.softwareUpdateReport.latest_version || null,
                expected_sha256: workspaceState.softwareUpdateReport.asset_sha256 || null,
            });
            setSoftwareUpdateBadge(false);
            if (statusLine) {
                statusLine.textContent = String(
                    res?.message || '已更新至 ' + latestLabel + '，重启服务后生效'
                );
                statusLine.dataset.tone = 'ok';
            }
            workspaceState.softwareUpdateApplying = false;
            workspaceState.softwareUpdateAppliedVersion =
                res?.version || workspaceState.softwareUpdateReport.latest_version || null;
            if (checkBtn) checkBtn.disabled = false;
            if (applyBtn) {
                applyBtn.disabled = true;
                applyBtn.textContent = '已更新，待重启';
            }
            const availBox = $<HTMLElement>('#update-available');
            if (availBox) availBox.hidden = true;
        } catch (error) {
            workspaceState.softwareUpdateApplying = false;
            if (statusLine) {
                statusLine.textContent = '更新失败：' + getErrorMessage(error);
                statusLine.dataset.tone = 'error';
            }
            if (checkBtn) checkBtn.disabled = false;
            resetSoftwareUpdateConfirm();
            if (applyBtn) applyBtn.disabled = !workspaceState.softwareUpdateReport?.can_apply;
        }
    });
}
