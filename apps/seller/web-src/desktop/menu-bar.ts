import { byId, invoke } from './dom';
import { desktopState } from './state';
import type { MenuBarPreference } from './types';

const generalTitle = byId('host-general-title');
const menuBarRow = byId('menu-bar-row');
const menuBarToggle = byId<HTMLInputElement>('keep-in-menu-bar');
const menuBarError = byId('menu-bar-error');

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
        if (!supported) {
            if (menuBarRow) menuBarRow.hidden = true;
            if (generalTitle) generalTitle.textContent = '外观';
            return;
        }
        desktopState.savedKeepInMenuBar = Boolean(pref.enabled);
        if (menuBarRow) menuBarRow.hidden = false;
        if (generalTitle) generalTitle.textContent = '外观与窗口';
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
