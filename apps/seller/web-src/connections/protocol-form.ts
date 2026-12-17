// Official API presets, Antigravity auth toggle, protocol field synchronization,
// API key reveal toggle, and drawer focus helpers.

import type { ConnectionsContext, OfficialApiProvider } from './types';
import {
  DEFAULT_CAT_GATEWAY_URL,
  OFFICIAL_API_DEFAULT_LABELS,
  OFFICIAL_API_PRESETS,
  byId,
  isAntigravity,
  isCatPlatform,
  isClaudeOauth,
  isCodexOauth,
  isLoopbackBaseUrl,
  isOfficialApiProvider,
  matchOfficialApiPreset,
  requireById,
} from './helpers';

export function registerProtocolForm(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    wizard,
    form,
    formError,
    labelInput,
    baseInput,
    protocolSelect,
    keyInput,
    codexMethodRadios,
    authSelect,
    officialApiProviderGroup,
    officialApiProviderSegmented,
    officialApiProviderHint,
    agyAuthGroup,
    agyAuthSegmented,
    catKeyModeGroup,
    catKeyModeHint,
    submitConnection,
    reauthorize,
    keyToggle,
    networkPolicyBox,
    enabledRow,
    agySection,
    agySecretHint,
    agyPendingBox,
    codexPendingBox,
    claudeSection,
    claudePendingBox,
  } = dom;

  function applyOfficialProvider(provider: string | undefined): void {
    const key: OfficialApiProvider = isOfficialApiProvider(provider) ? provider : 'openai';
    const preset = OFFICIAL_API_PRESETS[key];
    const providerChanged = key !== state.drawerOfficialProvider;
    state.drawerOfficialProvider = key;
    if (officialApiProviderSegmented) {
      for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-official-provider]'
      )) {
        btn.setAttribute('aria-pressed', String(btn.dataset.officialProvider === key));
      }
    }
    authSelect.value = preset.auth;
    protocolSelect.value = preset.protocol;
    baseInput.value = preset.base;
    if (providerChanged) {
      keyInput.value = '';
      showKey(false);
      syncKeyToggle();
    }
    if (!state.editing) {
      const curLabel = labelInput.value.trim();
      if (!curLabel || OFFICIAL_API_DEFAULT_LABELS.has(curLabel)) {
        labelInput.value = preset.defaultLabel;
      }
    }
    formError.textContent = '';
    updateProtocol();
  }

  if (officialApiProviderSegmented) {
    for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
      'button[data-official-provider]'
    )) {
      btn.addEventListener('click', () => {
        if (!state.editing && !state.savingConnection) {
          applyOfficialProvider(btn.dataset.officialProvider);
          focusDrawerField(keyInput);
        }
      });
    }
  }

  function setAgyAuth(mode: string | undefined): void {
    const next = mode === 'gemini_api_key' ? 'gemini_api_key' : 'antigravity';
    authSelect.value = next;
    protocolSelect.value = next;
    for (const btn of agyAuthSegmented.querySelectorAll<HTMLButtonElement>('button[data-auth]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.auth === next));
    }
    agySecretHint.hidden = true;
    formError.textContent = '';
    if (!state.editing) {
      if (
        next === 'antigravity' &&
        (!labelInput.value.trim() || labelInput.value.trim() === 'Gemini-Key-01')
      ) {
        labelInput.value = '';
      }
    }
    updateProtocol();
  }

  for (const btn of agyAuthSegmented.querySelectorAll<HTMLButtonElement>('button[data-auth]')) {
    btn.addEventListener('click', () => {
      if (!state.editing && !state.antigravityAttempt) setAgyAuth(btn.dataset.auth);
    });
  }

  function syncProtocolSelectOptions(localMode: boolean): void {
    const localLabels: Record<string, string> = {
      ollama: 'Ollama',
      responses: 'OpenAI Responses（Codex 可用）',
      messages: 'Anthropic Messages（Claude Code 可用）',
      chat_completions: 'OpenAI 兼容（Chat Completions）',
    };
    const standardLabels: Record<string, string> = {
      chat_completions: 'OpenAI Chat Completions',
      responses: 'OpenAI Responses',
      messages: 'Anthropic Messages',
      gemini_api_key: 'Google Gemini API (v1beta)',
      antigravity: 'Google Antigravity (OAuth)',
      cat_platform: 'CAT 平台（多协议）',
      ollama: 'Ollama (本机 / 内网)',
    };
    const localAllowed = new Set(['ollama', 'responses', 'messages', 'chat_completions']);
    for (const opt of Array.from(protocolSelect.options)) {
      const val = opt.value;
      if (localMode) {
        const allowed = localAllowed.has(val);
        opt.hidden = !allowed;
        opt.disabled = !allowed;
        if (localLabels[val]) opt.textContent = localLabels[val];
      } else {
        const alwaysHidden = val === 'antigravity' || val === 'cat_platform';
        opt.hidden = alwaysHidden;
        opt.disabled = alwaysHidden;
        if (standardLabels[val]) opt.textContent = standardLabels[val];
      }
    }
  }

  function updateProtocol(): void {
    const catPlatform =
      authSelect.value === 'cat_platform' || protocolSelect.value === 'cat_platform';
    const isOllamaProto = !catPlatform && protocolSelect.value === 'ollama';
    const isLocalDrawer = !catPlatform && state.drawerCategory === 'ollama';
    const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
    const local = isOllamaProto || isLocalDrawer;
    const agy = !catPlatform && !local && authSelect.value === 'antigravity';
    const geminiKey =
      !catPlatform &&
      !local &&
      (state.drawerCategory === 'custom'
        ? protocolSelect.value === 'gemini_api_key'
        : authSelect.value === 'gemini_api_key' || protocolSelect.value === 'gemini_api_key');
    const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
    const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';
    const customKey =
      !catPlatform && !local && !agy && !geminiKey && !codexOauth && !claudeOauth;
    const busyOAuth = Boolean(state.deviceAttempt || state.antigravityAttempt || state.claudeAttempt);

    if (catPlatform) protocolSelect.value = 'cat_platform';
    else if (agy) protocolSelect.value = 'antigravity';
    else if (claudeOauth) protocolSelect.value = 'messages';
    else if (geminiKey) protocolSelect.value = 'gemini_api_key';

    syncProtocolSelectOptions(isLocalDrawer);

    const officialApi = state.drawerCategory === 'official_api';
    const officialPreset =
      OFFICIAL_API_PRESETS[state.drawerOfficialProvider] || OFFICIAL_API_PRESETS.openai;
    if (officialApiProviderGroup) {
      officialApiProviderGroup.hidden = Boolean(state.editing) || !officialApi;
    }
    if (officialApiProviderSegmented) {
      for (const btn of officialApiProviderSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-official-provider]'
      )) {
        btn.disabled = state.savingConnection || busyOAuth;
      }
    }
    if (officialApiProviderHint && officialApi) {
      officialApiProviderHint.textContent = officialPreset.hint;
    }
    agyAuthGroup.hidden = Boolean(state.editing) || state.drawerCategory !== 'agy';
    if (catKeyModeGroup) catKeyModeGroup.hidden = !catPlatform;
    const catKeysUrl =
      actions.resolveCatPortalBase(baseInput.value.trim()) + '/market?view=buyer&tab=keys';
    const globalCatMissingKey =
      catPlatform && state.drawerCatKeyMode === 'global' && !state.catRelayConfig?.has_api_key;
    if (catKeyModeHint && catPlatform) {
      catKeyModeHint.replaceChildren();
      if (state.drawerCatKeyMode === 'global') {
        const masked = state.catRelayConfig?.api_key_masked
          ? '（' + state.catRelayConfig.api_key_masked + '）'
          : '';
        const settingsLabel = actions.settingsPageName();
        if (state.catRelayConfig?.has_api_key) {
          catKeyModeHint.textContent =
            '将使用' +
            settingsLabel +
            '中的全局 CAT API Key' +
            masked +
            '；仅限已配置的全局 CAT 网关使用。';
        } else {
          catKeyModeHint.append(
            document.createTextNode(
              '尚未在' +
                settingsLabel +
                '配置全局 CAT API Key，可先绑定或切换为「单独填写 CAT API Key」。'
            )
          );
          const actionsRow = document.createElement('span');
          actionsRow.className = 'cat-key-hint-actions';
          if (typeof state.openCatRelaySettingsCb === 'function') {
            const bindBtn = document.createElement('button');
            bindBtn.type = 'button';
            bindBtn.className = 'egress-inline-link';
            bindBtn.textContent = '绑定 CAT API Key →';
            bindBtn.addEventListener('click', async () => {
              if (wizard.open) await state.connectionPanel.close(false);
              state.openCatRelaySettingsCb?.('cat-relay');
            });
            actionsRow.append(bindBtn);
          }
          const getKeyLink = document.createElement('a');
          getKeyLink.className = 'cat-portal-link';
          getKeyLink.href = catKeysUrl;
          getKeyLink.target = '_blank';
          getKeyLink.rel = 'noopener noreferrer';
          getKeyLink.textContent = '获取 CAT API Key ↗';
          actionsRow.append(getKeyLink);
          catKeyModeHint.append(actionsRow);
        }
      } else {
        catKeyModeHint.append(
          document.createTextNode(
            '密钥加密保存在本机，仅用于此来源，不会自动改用全局 CAT API Key。 '
          )
        );
        const getKeyLink = document.createElement('a');
        getKeyLink.className = 'cat-portal-link';
        getKeyLink.href = catKeysUrl;
        getKeyLink.target = '_blank';
        getKeyLink.rel = 'noopener noreferrer';
        getKeyLink.textContent = '获取 CAT API Key ↗';
        catKeyModeHint.append(getKeyLink);
      }
    }
    requireById('connection-protocol-label').hidden = !(
      (state.drawerCategory === 'custom' && (customKey || geminiKey || isOllamaProto)) ||
      isLocalDrawer
    );

    const original = state.editing
      ? state.connections.find((c) => c.id === state.editing)
      : undefined;
    const lockedOfficialBase =
      officialApi ||
      (Boolean(original) &&
        !catPlatform &&
        !local &&
        Boolean(matchOfficialApiPreset(original?.base, original?.protocol)));
    const hideBase = codexOauth || agy || claudeOauth;
    requireById('connection-base-field').hidden = hideBase;
    baseInput.disabled = hideBase;
    baseInput.readOnly = lockedOfficialBase;
    baseInput.required = !hideBase && !geminiKey && !catPlatform;
    const baseLabelEl = byId('connection-base-label');
    if (baseLabelEl) {
      const nextBaseLabel = '服务地址';
      if (baseLabelEl.textContent?.trim() !== nextBaseLabel) {
        baseLabelEl.textContent = nextBaseLabel;
        window.modelcatVisuals?.setIcon(baseLabelEl, 'link');
      }
    }
    const baseNote = requireById('connection-base-note');
    if (lockedOfficialBase) baseNote.textContent = '已锁定官方端点，可在本机调用或映射到 CAT。';
    else if (catPlatform)
      baseNote.textContent =
        '留空默认使用全局 CAT 网关地址（' +
        (state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL) +
        '）';
    else if (geminiKey)
      baseNote.textContent = '留空默认使用官方地址 https://generativelanguage.googleapis.com';
    else if (isOllamaProto)
      baseNote.textContent = '例如 http://127.0.0.1:11434（Ollama 默认端口）';
    else if (isLocalDrawer)
      baseNote.textContent =
        '例如 http://127.0.0.1:8000/v1（支持 lbe serve / LM Studio / llama.cpp / vLLM / MLX 等本机服务）';
    else baseNote.textContent = '只填主机地址将自动补齐 /v1';

    const originalHasReusableKey =
      Boolean(original) &&
      original?.has_key !== false &&
      original?.protocol !== 'ollama' &&
      !isCatPlatform(original) &&
      !isAntigravity(original) &&
      !isCodexOauth(original) &&
      !isClaudeOauth(original);

    const keyFieldLabel = requireById('connection-key-label').querySelector<HTMLLabelElement>(
      'label'
    );
    if (keyFieldLabel) {
      const nextKeyLabel = catPlatform
        ? 'CAT API Key'
        : isLoopback && !originalHasReusableKey
          ? 'API Key（可选）'
          : 'API Key';
      if (keyFieldLabel.textContent?.trim() !== nextKeyLabel) {
        keyFieldLabel.textContent = nextKeyLabel;
        window.modelcatVisuals?.setIcon(keyFieldLabel, 'key');
      }
    }
    const hideKey =
      isOllamaProto ||
      codexOauth ||
      agy ||
      claudeOauth ||
      (catPlatform && state.drawerCatKeyMode === 'global');
    requireById('connection-key-label').hidden = hideKey;
    keyInput.disabled = hideKey;
    syncKeyToggle();

    requireById('connection-device').hidden = !codexOauth;
    agySection.hidden = !agy;
    if (claudeSection) claudeSection.hidden = !claudeOauth;
    if (!agy) agySecretHint.hidden = true;

    // Export network policy shown for cloud APIs and OAuth (hidden for Ollama, loopback local services, and CAT Platform anti-loop).
    const showPolicy = !isOllamaProto && !isLoopback && !catPlatform;
    networkPolicyBox.hidden = !showPolicy;
    actions.setPolicyDisabled(busyOAuth);
    actions.updateNetworkPolicyFields();

    const waitingOAuth =
      !codexPendingBox.hidden ||
      !agyPendingBox.hidden ||
      Boolean(claudePendingBox && !claudePendingBox.hidden);
    const agyOAuthUnconfigured = agy && !agySecretHint.hidden;
    const agySecretBlocked = !state.editing && agyOAuthUnconfigured;
    enabledRow.hidden = !state.editing;
    reauthorize.hidden = !(codexOauth || agy || claudeOauth) || !state.editing || waitingOAuth;
    reauthorize.disabled = busyOAuth || agyOAuthUnconfigured;

    if (catPlatform) {
      submitConnection.textContent = state.editing ? '读取模型并保存' : '读取模型并添加';
    } else if (agy) {
      submitConnection.textContent = state.editing ? '保存配置' : '发起 Google OAuth 登录';
    } else if (claudeOauth) {
      submitConnection.textContent = state.editing ? '保存配置' : '打开 Claude 官方授权页 ↗';
    } else if (codexOauth) {
      submitConnection.textContent = state.editing
        ? '保存配置'
        : codexMethodRadios.value === 'browser'
          ? '使用 ChatGPT 登录'
          : '获取设备码';
    } else if (local) {
      submitConnection.textContent = state.editing ? '检测并保存' : '检测并添加';
    } else {
      submitConnection.textContent = '测试并保存';
    }
    submitConnection.hidden = waitingOAuth || agySecretBlocked;
    submitConnection.disabled =
      busyOAuth || state.savingConnection || globalCatMissingKey || agySecretBlocked;

    const stripTrailingSlash = (value: string): string => value.replace(/\/+$/, '');
    const normalizedBase = baseInput.value.trim();
    const normalizedBaseTrimmed = stripTrailingSlash(normalizedBase);
    const originalBaseTrimmed = stripTrailingSlash(String(original?.base || ''));
    const sameBase = Boolean(originalBaseTrimmed) && normalizedBaseTrimmed === originalBaseTrimmed;
    const sameGeminiBase =
      geminiKey &&
      (!normalizedBase
        ? !originalBaseTrimmed || originalBaseTrimmed === OFFICIAL_API_PRESETS.gemini.base
        : sameBase ||
          (!originalBaseTrimmed && normalizedBaseTrimmed === OFFICIAL_API_PRESETS.gemini.base));
    const defaultCatBase = state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
    const effectiveCatBase = stripTrailingSlash(normalizedBase || defaultCatBase);
    const canReuseCatKey =
      catPlatform &&
      state.drawerCatKeyMode === 'override' &&
      Boolean(original?.has_cat_key) &&
      original?.cat_key_mode === 'override' &&
      effectiveCatBase === originalBaseTrimmed;
    const canReuse = catPlatform
      ? canReuseCatKey
      : originalHasReusableKey && (sameGeminiBase || sameBase);
    const keyOptionalForLoopback = isOllamaProto || isLoopback;
    keyInput.required = !hideKey && !canReuse && !keyOptionalForLoopback;
    keyInput.placeholder = canReuseCatKey
      ? '已保存（' + (original?.cat_key_masked || '••••') + '），留空保持不变'
      : canReuse
        ? '留空以保留现有密钥'
        : catPlatform
          ? '粘贴 CAT API Key'
          : officialApi
            ? officialPreset.keyPlaceholder
            : geminiKey
              ? 'AIzaSy...'
              : isLoopback
                ? '本机回环服务无需鉴权时可留空'
                : 'sk-...';
    baseInput.placeholder = officialApi
      ? officialPreset.base
      : catPlatform
        ? state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL
        : isOllamaProto
          ? 'http://127.0.0.1:11434'
          : isLocalDrawer
            ? 'http://127.0.0.1:8000/v1'
            : geminiKey
              ? 'https://generativelanguage.googleapis.com（可选）'
              : 'https://api.example.com';
    labelInput.placeholder = officialApi
      ? officialPreset.defaultLabel
      : catPlatform
        ? 'CAT 平台'
        : agy
          ? 'Antigravity-US-01'
          : claudeOauth
            ? 'Claude 账号'
            : geminiKey
              ? 'Gemini-Key-01'
              : codexOauth
                ? 'Codex-01'
                : local
                  ? '本地模型'
                  : '自定义接口';

    if (agy && state.editing) actions.renderAntigravityMeta(original);
    else actions.renderAntigravityMeta(null);
    if (claudeOauth && state.editing) actions.renderClaudeMeta(original);
    else actions.renderClaudeMeta(null);
  }

  protocolSelect.onchange = () => {
    if (state.drawerCategory === 'custom') {
      authSelect.value = protocolSelect.value === 'gemini_api_key' ? 'gemini_api_key' : 'key';
    }
    if (state.drawerCategory === 'ollama' && !state.editing) {
      const curBase = baseInput.value.trim();
      if (protocolSelect.value === 'ollama' && !curBase) {
        baseInput.value = 'http://127.0.0.1:11434';
      } else if (protocolSelect.value !== 'ollama' && curBase === 'http://127.0.0.1:11434') {
        baseInput.value = '';
      }
    }
    updateProtocol();
  };
  baseInput.oninput = updateProtocol;

  function syncKeyToggle(): void {
    const toggle = byId<HTMLButtonElement>('connection-key-toggle');
    if (!toggle) return;
    const hasValue = keyInput.value.length > 0;
    if (!hasValue && keyInput.type !== 'password') {
      showKey(false);
    }
    toggle.hidden = !hasValue;
    toggle.disabled = keyInput.disabled || !hasValue;
  }

  function showKey(visible: boolean): void {
    const toggle = byId<HTMLButtonElement>('connection-key-toggle');
    if (!toggle) return;
    const effective = Boolean(visible) && keyInput.value.length > 0;
    keyInput.type = effective ? 'text' : 'password';
    const keyLabelName = authSelect.value === 'cat_platform' ? 'CAT API Key' : 'API Key';
    toggle.title = effective ? '隐藏 ' + keyLabelName : '显示 ' + keyLabelName;
    toggle.setAttribute('aria-label', toggle.title);
    toggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(toggle, effective ? 'eyeOff' : 'eye');
  }

  function isControlDisabled(el: HTMLElement): boolean {
    if (
      el instanceof HTMLInputElement ||
      el instanceof HTMLTextAreaElement ||
      el instanceof HTMLSelectElement ||
      el instanceof HTMLButtonElement
    ) {
      return el.disabled;
    }
    return false;
  }

  function focusDrawerField(el: HTMLElement | null): void {
    if (!el || isControlDisabled(el)) return;
    window.focus();
    el.focus();
    requestAnimationFrame(() => {
      if (wizard.open && el.isConnected && !isControlDisabled(el) && document.activeElement !== el) {
        window.focus();
        el.focus();
      }
    });
  }

  keyInput.addEventListener('input', syncKeyToggle);
  keyInput.addEventListener('pointerdown', () => {
    if (!document.hasFocus()) window.focus();
  });
  form.addEventListener(
    'pointerdown',
    (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        if (!document.hasFocus()) window.focus();
      }
    },
    true
  );
  if (keyToggle) {
    keyToggle.onclick = () => {
      if (!keyInput.disabled && keyInput.value.length > 0) showKey(keyInput.type === 'password');
    };
  }
  syncKeyToggle();
  form.addEventListener('reset', () => {
    showKey(false);
    if (keyToggle) {
      keyToggle.hidden = true;
      keyToggle.disabled = true;
    }
    queueMicrotask(syncKeyToggle);
    actions.showAgyCallback(false);
    actions.showCodexCallback(false);
    actions.showClaudeCode(false);
    actions.showDrawerCatQuickKey(false);
    actions.syncOAuthPendingVisibility();
  });

  actions.applyOfficialProvider = applyOfficialProvider;
  actions.setAgyAuth = setAgyAuth;
  actions.updateProtocol = updateProtocol;
  actions.syncKeyToggle = syncKeyToggle;
  actions.showKey = showKey;
  actions.focusDrawerField = focusDrawerField;
}
