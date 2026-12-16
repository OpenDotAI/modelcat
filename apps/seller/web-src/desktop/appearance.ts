import { byId, invoke } from './dom';
import { sendToGuest } from './guest-bridge';
import { desktopState } from './state';
import type { AppearanceMode } from './types';

const appearanceControl = byId<HTMLFieldSetElement>('appearance');
const appearanceMediaQuery = window.matchMedia('(prefers-color-scheme: dark)');

export function resolveAppearanceTheme(mode: string): 'light' | 'dark' {
    if (mode === 'light' || mode === 'dark') return mode;
    return appearanceMediaQuery.matches ? 'dark' : 'light';
}

export function sendThemeToGuest(): void {
    if (!desktopState.guestReady) return;
    sendToGuest({
        type: 'theme',
        mode: desktopState.savedAppearance,
        theme: resolveAppearanceTheme(desktopState.savedAppearance),
    });
}

export function applyHostAppearance(mode: string): void {
    const clean: AppearanceMode = mode === 'light' || mode === 'dark' ? mode : 'system';
    const resolved = resolveAppearanceTheme(clean);
    document.documentElement.dataset.theme = resolved;
    try { localStorage.setItem('modelcat.appearance', clean); } catch {}
    sendThemeToGuest();
}

export async function updateAppearance(mode?: string): Promise<void> {
    const error = byId('appearance-error');
    if (appearanceControl) appearanceControl.disabled = true;
    if (error) error.hidden = true;
    try {
        desktopState.savedAppearance = await invoke<AppearanceMode>('desktop_appearance', mode ? { mode } : {});
        applyHostAppearance(desktopState.savedAppearance);
    } catch (failure) {
        if (error) {
            error.textContent = String(failure);
            error.hidden = false;
        }
    } finally {
        if (appearanceControl) {
            const radio = appearanceControl.querySelector<HTMLInputElement>('input[value="' + desktopState.savedAppearance + '"]');
            if (radio) radio.checked = true;
            appearanceControl.disabled = false;
        }
    }
}

export function initAppearance(): void {
    appearanceMediaQuery.addEventListener?.('change', () => {
        if (desktopState.savedAppearance === 'system') applyHostAppearance('system');
    });

    if (appearanceControl) {
        appearanceControl.onchange = event => {
            const target = event.target;
            if (target instanceof HTMLInputElement) {
                void updateAppearance(target.value);
            }
        };
    }
}
