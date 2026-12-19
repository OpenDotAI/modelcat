import { byId, invoke } from './dom';
import { desktopState } from './state';
import type { MenuBarPreference } from './types';

const generalTitle = byId('host-general-title');
const menuBarRow = byId('menu-bar-row');
const menuBarToggle = byId<HTMLInputElement>('keep-in-menu-bar');
const menuBarError = byId('menu-bar-error');

let menuBarSupported = false;
let menuBarEgressActive = false;
let lastSentMenuBarStatusKey = '';
const menuBarTerminalCounts = {
    count: 0,
    blockedCount: 0,
    workingCount: 0,
    doneCount: 0,
};

export function syncMenuBarStatus(): void {
    if (!menuBarSupported || !window.__TAURI__?.core?.invoke) return;
    const ssh = desktopState.activeSshHost;
    const running = ssh
        ? !ssh.disconnected
        : Boolean(desktopState.running && !desktopState.bootFailed && !desktopState.stopping);
    const sshHostName = ssh ? ssh.name : null;
    const remoteLabel = !ssh && desktopState.targetMode === 'remote_vps'
        ? (desktopState.targetInfo?.remote_label?.trim() || '远程 VPS')
        : null;
    const payload = {
        running,
        ssh_host_name: sshHostName,
        remote_label: remoteLabel,
        terminal_count: menuBarTerminalCounts.count,
        terminal_blocked_count: menuBarTerminalCounts.blockedCount,
        terminal_working_count: menuBarTerminalCounts.workingCount,
        terminal_done_count: menuBarTerminalCounts.doneCount,
        egress_active: menuBarEgressActive,
    };
    const key = JSON.stringify(payload);
    if (key === lastSentMenuBarStatusKey) return;
    lastSentMenuBarStatusKey = key;
    void invoke('desktop_update_menu_bar_status', { status: payload }).catch(() => {});
}

export function updateMenuBarTerminalCounts(opts: {
    count?: number;
    blockedCount?: number;
    workingCount?: number;
    doneCount?: number;
}): void {
    menuBarTerminalCounts.count = Math.max(0, Number(opts.count || 0) || 0);
    menuBarTerminalCounts.blockedCount = Math.max(0, Number(opts.blockedCount || 0) || 0);
    menuBarTerminalCounts.workingCount = Math.max(0, Number(opts.workingCount || 0) || 0);
    menuBarTerminalCounts.doneCount = Math.max(0, Number(opts.doneCount || 0) || 0);
    syncMenuBarStatus();
}

export function setMenuBarEgressActive(active: boolean): void {
    const next = Boolean(active);
    if (menuBarEgressActive === next) return;
    menuBarEgressActive = next;
    syncMenuBarStatus();
}

export async function updateMenuBar(enabled?: boolean): Promise<void> {
    if (!menuBarToggle) return;
    menuBarToggle.disabled = true;
    if (menuBarError) menuBarError.hidden = true;
    let supported = true;
    try {
        const pref = await invoke<MenuBarPreference>(
            'desktop_menu_bar',
            typeof enabled === 'boolean' ? { enabled } : {},
        );
        supported = Boolean(pref.supported);
        menuBarSupported = supported;
        if (!supported) {
            if (menuBarRow) menuBarRow.hidden = true;
            if (generalTitle) generalTitle.textContent = '外观';
            return;
        }
        desktopState.savedKeepInMenuBar = Boolean(pref.enabled);
        if (menuBarRow) menuBarRow.hidden = false;
        if (generalTitle) generalTitle.textContent = '外观与窗口';
        lastSentMenuBarStatusKey = '';
        syncMenuBarStatus();
    } catch (failure) {
        if (menuBarError) {
            menuBarError.textContent = String(failure);
            menuBarError.hidden = false;
        }
    } finally {
        if (supported) {
            menuBarToggle.checked = desktopState.savedKeepInMenuBar;
            menuBarToggle.disabled = false;
        }
    }
}

export function initMenuBar(): void {
    if (menuBarToggle) {
        menuBarToggle.onchange = () => {
            void updateMenuBar(menuBarToggle.checked);
        };
    }
}
