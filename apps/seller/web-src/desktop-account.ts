import type {} from './types';

interface CodexAccountResult {
    state: string;
}

interface CodexProfile {
    id: string;
    label: string;
}

interface CodexProfilesResult {
    selected?: string | null;
    profiles: CodexProfile[];
}

type DisableableControl =
    | HTMLButtonElement
    | HTMLFieldSetElement
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement;

function isDisableable(el: Element): el is DisableableControl {
    return (
        el instanceof HTMLButtonElement ||
        el instanceof HTMLFieldSetElement ||
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
    );
}

(() => {
    function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
        return document.getElementById(id) as T | null;
    }

    const form = byId<HTMLFormElement>('account-form');
    const account = byId<HTMLElement>('account');
    const proxy = byId<HTMLInputElement>('account-proxy');
    const start = byId<HTMLButtonElement>('account-start');
    const cancel = byId<HTMLButtonElement>('account-cancel');
    const recheck = byId<HTMLButtonElement>('account-recheck');
    const logout = byId<HTMLButtonElement>('account-logout');
    const status = byId<HTMLElement>('account-status');
    const profiles = byId<HTMLSelectElement>('account-profile');
    const addProfile = byId<HTMLButtonElement>('account-add-profile');
    const profileForm = byId<HTMLFormElement>('account-profile-form');
    const profileName = byId<HTMLInputElement>('account-profile-name');
    if (
        !form || !account || !proxy || !start || !cancel || !recheck ||
        !logout || !status || !profiles || !addProfile || !profileForm || !profileName
    ) {
        return;
    }

    const formEl = form;
    const accountEl = account;
    const proxyEl = proxy;
    const startEl = start;
    const cancelEl = cancel;
    const recheckEl = recheck;
    const logoutEl = logout;
    const statusEl = status;
    const profilesEl = profiles;
    const addProfileEl = addProfile;
    const profileFormEl = profileForm;
    const profileNameEl = profileName;

    proxyEl.addEventListener('invalid', () => {
        window.modelcatVisuals?.setPanelOpen(document.querySelector('[aria-controls="login-proxy-fields"]'), true);
    });

    const selectionKey = (): string =>
        'modelcat.account.selection.' + (byId('path-label')?.textContent ?? '');

    const STATE_MESSAGES: Record<string, string> = {
        waiting: '请在弹出的 OpenAI 页面完成授权，登录后会返回 ModelCat。',
        signed_in: '',
        signed_out: ''
    };

    let state = '';
    let busy = false;
    let poll: ReturnType<typeof setTimeout> | undefined;

    function render(message?: string): void {
        const waiting = state === 'waiting';
        const signedIn = state === 'signed_in';
        statusEl.textContent = message || (STATE_MESSAGES[state] ?? '正在检查 Codex 登录状态…');
        statusEl.hidden = !statusEl.textContent;
        window.modelcatVisuals?.stateBadge(
            byId('codex-login-state'),
            signedIn ? 'online' : waiting ? 'pending' : 'idle',
            signedIn ? '已登录' : waiting ? '等待授权' : state === 'signed_out' ? '未登录' : '状态未知'
        );
        startEl.hidden = state !== 'signed_out';
        const loginHint = byId('account-login-hint');
        if (loginHint) loginHint.hidden = startEl.hidden;
        addProfileEl.hidden = waiting || (!signedIn && profilesEl.options.length <= 1);
        cancelEl.hidden = !waiting;
        logoutEl.hidden = !signedIn;
        for (const button of formEl.querySelectorAll<HTMLButtonElement>('button')) button.disabled = busy;
        recheckEl.disabled = busy;
        for (const field of Array.from(profileFormEl.elements)) {
            if (isDisableable(field)) field.disabled = busy || waiting;
        }
        proxyEl.disabled = busy || waiting;
        profilesEl.disabled = addProfileEl.disabled = busy || waiting;
    }

    async function action(name: string): Promise<void> {
        if (busy) return;
        clearTimeout(poll);
        busy = true;
        render(name === 'start' ? '正在打开 OpenAI 授权页…' : undefined);
        let error: string | undefined;
        try {
            const tauri = window.__TAURI__;
            if (!tauri) throw new Error('Tauri runtime unavailable');
            const result = await tauri.core.invoke<CodexAccountResult>('codex_account', {
                action: name,
                proxy: proxyEl.value,
                profileId: profilesEl.value
            });
            state = result.state;
        } catch (failure: unknown) {
            if (name === 'status') state = '';
            error = String(failure);
        } finally {
            busy = false;
            render(error);

            if (state === 'waiting' && !accountEl.hidden) {
                poll = setTimeout(() => {
                    void action('status');
                }, 1500);
            }
        }
    }

    async function loadProfiles(name: string | null): Promise<void> {
        const tauri = window.__TAURI__;
        if (!tauri) throw new Error('Tauri runtime unavailable');
        const result = await tauri.core.invoke<CodexProfilesResult>('codex_profiles', { name });
        const selected = result.selected || localStorage.getItem(selectionKey()) || profilesEl.value;
        profilesEl.replaceChildren(...result.profiles.map(profile => new Option(profile.label, profile.id)));
        profilesEl.value = result.profiles.some(profile => profile.id === selected) ? selected : 'default';
        const fieldWrap = profilesEl.closest<HTMLElement>('.form-field');
        if (fieldWrap) fieldWrap.hidden = result.profiles.length === 1;
        localStorage.setItem(selectionKey(), profilesEl.value);
    }

    profilesEl.onchange = () => {
        localStorage.setItem(selectionKey(), profilesEl.value);
        state = '';
        void action('status');
    };

    function showProfileForm(open: boolean): void {
        profileFormEl.hidden = !open;
        addProfileEl.setAttribute('aria-expanded', String(open));
        if (open) {
            profileNameEl.value = '';
            profileNameEl.focus();
            profileNameEl.select();
        } else {
            profileFormEl.reset();
            profileNameEl.setCustomValidity('');
            addProfileEl.focus();
        }
    }

    addProfileEl.onclick = () => showProfileForm(profileFormEl.hidden);
    const dismissBtn = byId<HTMLButtonElement>('account-dismiss');
    if (dismissBtn) dismissBtn.onclick = () => showProfileForm(false);
    profileNameEl.oninput = () => profileNameEl.setCustomValidity('');
    profileFormEl.onsubmit = async (event: SubmitEvent) => {
        event.preventDefault();
        if (busy || state === 'waiting') return;
        if (!proxyEl.reportValidity()) return;
        const names = new Set(Array.from(profilesEl.options, option => option.text));
        let name = profileNameEl.value.trim();
        if (!name) {
            let number = names.size + 1;
            while (names.has('账号 ' + number)) number++;
            name = '账号 ' + number;
        }
        if (names.has(name)) {
            profileNameEl.setCustomValidity('此备注已使用，请换一个。');
            profileNameEl.reportValidity();
            return;
        }
        busy = true;
        render('正在准备授权…');
        try {
            await loadProfiles(name);
            busy = false;
            showProfileForm(false);
            state = 'signed_out';
            await action('start');
            if (!accountEl.hidden) (state === 'waiting' ? cancelEl : startEl).focus();
        } catch (error: unknown) {
            busy = false;
            render(String(error));
        }
    };

    formEl.onsubmit = (event: SubmitEvent) => {
        event.preventDefault();
        void action('start');
    };
    recheckEl.onclick = () => window.modelcatUpdateAccount?.();
    cancelEl.onclick = () => {
        void action('cancel');
    };
    logoutEl.onclick = () => {
        void action('logout');
    };
    window.modelcatUpdateAccount = () => {
        clearTimeout(poll);
        if (accountEl.hidden || busy) return;
        busy = true;
        render('正在检查账号…');
        loadProfiles(null).then(
            () => {
                busy = false;
                return action('status');
            },
            (error: unknown) => {
                state = '';
                busy = false;
                render(String(error));
            }
        );
    };
})();
