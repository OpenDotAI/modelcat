import type { DesktopNavigationApi } from './types';

export const byId = <T extends HTMLElement = HTMLElement>(id: string): T | null =>
    document.getElementById(id) as T | null;

export const invoke = <T = unknown>(command: string, args?: Record<string, unknown>): Promise<T> => {
    const tauri = window.__TAURI__;
    if (!tauri?.core?.invoke) {
        return Promise.reject(new Error('Tauri runtime unavailable'));
    }
    return tauri.core.invoke<T>(command, args);
};

export const navigation = window.modelcatNavigation as unknown as DesktopNavigationApi;
export const status = byId('status');
export const toggle = byId<HTMLInputElement>('stop-on-exit');
export const guest = byId<HTMLIFrameElement>('workspace-frame');
export const dockingOverlay = byId('docking-overlay');
export const params = new URLSearchParams(location.search);
export const stage = document.querySelector<HTMLElement>('.desktop-stage');

export function isHostEditableElement(el: Element | null): boolean {
    if (!el || !(el instanceof HTMLElement)) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
