// Connection add/edit slide-over drawer, type picker, detected models list,
// reachability wait loop, and form submission flow.

import type {
  ConnectionSavePayload,
  ConnectionsContext,
  ExtendedConnectionItem,
  ExtendedConnectionModel,
} from './types';
import {
  DEFAULT_CAT_GATEWAY_URL,
  LOCAL_SAVE_POLL_MAX_MS,
  TOOLBAR_ACTION_META,
  asApiError,
  byId,
  copyTextWithFallback,
  displayModelName,
  isAbortError,
  isAntigravity,
  isCatPlatform,
  isClaudeOauth,
  isCodexOauth,
  isGeminiKey,
  isLocalModelConnection,
  isLoopbackBaseUrl,
  matchOfficialApiPreset,
  matchesModelTokens,
  node,
  pickerGroupForCategory,
  protocolInfo,
  requireById,
  tokenizeModelQuery,
  visibleConnectionModels,
} from './helpers';

export function registerDrawerForm(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    addConnectionBtn,
    typePicker,
    pickerLevel1,
    pickerOauth,
    pickerApiKey,
    backToPickerBtn,
    wizard,
    wizardTitle,
    form,
    feedback,
    formError,
    labelInput,
    baseInput,
    protocolSelect,
    keyInput,
    authSelect,
    catKeyModeSegmented,
    submitConnection,
    drawerCatQuickSave,
    enabledInput,
    agySecretHint,
    waitNotice,
    stopWaiting,
    detectedModelsBox,
    detectedCount,
    detectedModelsSearchWrap,
    detectedModelsSearch,
    detectedList,
  } = dom;

  function openWizard(trigger: HTMLElement | null | undefined): void {
    cancelWaitSave();
    state.savingConnection = false;
    state.formSessionSeq++;
    drawerCatQuickSave.disabled = false;
    state.wizardTrigger = trigger;
    requireById('connection-saved').hidden = true;
    agySecretHint.hidden = true;
    requireById('connection-cancel').textContent = '取消';
    state.connectionPanel.open();
    feedback.textContent = '';
    feedback.hidden = true;
    formError.textContent = '';
  }

  function showPickerView(group: string = 'root', focusSelector = ''): void {
    const view: 'root' | 'oauth' | 'api_key' =
      group === 'oauth' || group === 'api_key' ? group : 'root';
    if (pickerLevel1) pickerLevel1.hidden = view !== 'root';
    if (pickerOauth) pickerOauth.hidden = view !== 'oauth';
    if (pickerApiKey) pickerApiKey.hidden = view !== 'api_key';
    if (view === 'oauth') {
      wizardTitle.textContent = '订阅账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'shield');
    } else if (view === 'api_key') {
      wizardTitle.textContent = 'API Key';
      window.modelcatVisuals?.setIcon(wizardTitle, 'key');
    } else {
      wizardTitle.textContent = '添加来源';
      window.modelcatVisuals?.setIcon(wizardTitle, 'plus');
    }
    const activePanel =
      view === 'oauth' ? pickerOauth : view === 'api_key' ? pickerApiKey : pickerLevel1;
    const focusEl =
      (focusSelector && activePanel?.querySelector<HTMLElement>(focusSelector)) ||
      activePanel?.querySelector<HTMLElement>('.connection-type-card');
    actions.focusDrawerField(focusEl ?? null);
  }

  function renderDetectedModels(): void {
    const total = state.detectedModelEntries.length;
    if (!total) {
      detectedModelsBox.hidden = true;
      detectedModelsSearchWrap.hidden = true;
      detectedCount.textContent = '';
      detectedList.replaceChildren();
      return;
    }
    const tokens = tokenizeModelQuery(detectedModelsSearch.value);
    const filtered = tokens.length
      ? state.detectedModelEntries.filter((entry) =>
          matchesModelTokens(tokens, entry.displayName, entry.rawId, entry.rawName, entry.rawModel)
        )
      : state.detectedModelEntries;
    detectedCount.textContent = tokens.length
      ? '(匹配 ' + filtered.length + ' / ' + total + ')'
      : '(' + total + ')';

    if (!filtered.length) {
      const empty = node('li', '未找到匹配的模型');
      empty.className = 'detected-models-empty';
      detectedList.replaceChildren(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of filtered) {
      const row = document.createElement('li');
      row.className = 'detected-model-row';

      const nameEl = node('span', entry.displayName);
      nameEl.className = 'detected-model-name';
      nameEl.title = entry.displayName;

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'quiet-button icon-button detected-model-copy';
      copyBtn.title = '复制模型 ID';
      copyBtn.setAttribute('aria-label', '复制模型 ID ' + entry.displayName);
      window.modelcatVisuals?.setIcon(copyBtn, 'copy');
      copyBtn.addEventListener('click', (event: MouseEvent) => {
        event.preventDefault();
        event.stopPropagation();
        void (async () => {
          const copied = await copyTextWithFallback(entry.displayName);
          if (!copied) {
            actions.confirmChange('复制失败，请手动复制 ' + entry.displayName);
            return;
          }
          const prevTimer = state.detectedCopyTimers.get(copyBtn);
          if (prevTimer) window.clearTimeout(prevTimer);
          copyBtn.dataset.copied = 'true';
          copyBtn.title = '已复制';
          window.modelcatVisuals?.setIcon(copyBtn, 'check');
          actions.confirmChange('已复制模型 ID');
          const timer = window.setTimeout(() => {
            if (!copyBtn.isConnected) return;
            delete copyBtn.dataset.copied;
            copyBtn.title = '复制模型 ID';
            window.modelcatVisuals?.setIcon(copyBtn, 'copy');
          }, 1600);
          state.detectedCopyTimers.set(copyBtn, timer);
        })();
      });

      row.append(nameEl, copyBtn);
      frag.append(row);
    }
    detectedList.replaceChildren(frag);
  }

  function resetDetectedModels(): void {
    state.detectedModelEntries = [];
    state.detectedSearchSuppressNextCancel = false;
    detectedModelsSearch.value = '';
    detectedModelsSearchWrap.hidden = true;
    detectedModelsBox.hidden = true;
    detectedCount.textContent = '';
    detectedList.replaceChildren();
  }

  function populateDetectedModels(
    connection: ExtendedConnectionItem,
    detectedModels: ExtendedConnectionModel[]
  ): void {
    resetDetectedModels();
    if (!detectedModels.length) return;
    state.detectedModelEntries = detectedModels.map((m) => ({
      displayName: displayModelName(connection, m),
      rawId: m.id || '',
      rawName: m.name || '',
      rawModel: m.model || '',
    }));
    detectedModelsSearchWrap.hidden = state.detectedModelEntries.length <= 6;
    detectedModelsBox.hidden = false;
    renderDetectedModels();
  }

  detectedModelsSearch.addEventListener('input', () => renderDetectedModels());
  detectedModelsSearch.addEventListener('search', () => renderDetectedModels());
  detectedModelsSearch.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && detectedModelsSearch.value !== '') {
      state.detectedSearchSuppressNextCancel = true;
      window.setTimeout(() => {
        state.detectedSearchSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      detectedModelsSearch.value = '';
      renderDetectedModels();
    }
  });

  function openTypePicker(
    trigger: HTMLElement | null = null,
    group: 'root' | 'oauth' | 'api_key' = 'root'
  ): void {
    actions.cancelActiveOAuth();
    state.editing = '';
    state.drawerCategory = '';
    state.pickerReturnGroup = '';
    form.reset();
    openWizard(trigger || addConnectionBtn);
    if (typePicker) typePicker.hidden = false;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    form.hidden = true;
    resetDetectedModels();
    showPickerView(group);
  }

  function openAdd(
    category = 'cat_platform',
    trigger: HTMLElement | null = null,
    fromPicker: boolean | string = false
  ): void {
    if (category === 'picker') {
      openTypePicker(trigger, 'root');
      return;
    }
    if (category === 'picker:oauth') {
      openTypePicker(trigger, 'oauth');
      return;
    }
    if (category === 'picker:api_key') {
      openTypePicker(trigger, 'api_key');
      return;
    }
    actions.cancelActiveOAuth();
    state.editing = '';
    state.drawerCategory =
      category === 'cat_platform' ||
      category === 'agy' ||
      category === 'codex' ||
      category === 'claude' ||
      category === 'official_api' ||
      category === 'custom' ||
      category === 'ollama'
        ? category
        : 'custom';
    state.pickerReturnGroup = fromPicker
      ? typeof fromPicker === 'string'
        ? fromPicker === 'oauth' || fromPicker === 'api_key' || fromPicker === 'root'
          ? fromPicker
          : 'root'
        : pickerGroupForCategory(category)
      : '';
    form.hidden = true;
    form.reset();
    if (typePicker) typePicker.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = !state.pickerReturnGroup;
    resetDetectedModels();
    enabledInput.checked = true;
    openWizard(trigger || addConnectionBtn);

    let initialFocus: HTMLElement = labelInput;
    if (category === 'official_api') {
      wizardTitle.textContent = '添加官方 API Key';
      window.modelcatVisuals?.setIcon(wizardTitle, 'key');
      actions.populateNetworkPolicy(null, 'inherit_workspace', true);
      actions.applyOfficialProvider('openai');
      initialFocus = keyInput;
    } else if (category === 'agy') {
      wizardTitle.textContent = '添加 Antigravity 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'shield');
      actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
      actions.setAgyAuth('antigravity');
      if (!state.catRelayPrefetched || !state.catRelayConfig) {
        void actions.prefetchCatRelayReady(true);
      }
    } else if (category === 'codex') {
      wizardTitle.textContent = '添加 Codex 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'terminal');
      authSelect.value = 'oauth';
      protocolSelect.value = 'responses';
      actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
      actions.updateProtocol();
      if (!state.catRelayPrefetched || !state.catRelayConfig) {
        void actions.prefetchCatRelayReady(true);
      }
    } else if (category === 'claude') {
      wizardTitle.textContent = '添加 Claude 账号';
      window.modelcatVisuals?.setIcon(wizardTitle, 'sparkle');
      authSelect.value = 'claude_oauth';
      protocolSelect.value = 'messages';
      labelInput.value = 'Claude 账号';
      actions.populateNetworkPolicy(null, actions.defaultEgressModeForOAuthAccount(), true);
      actions.updateProtocol();
      if (!state.catRelayPrefetched || !state.catRelayConfig) {
        void actions.prefetchCatRelayReady(true);
      }
    } else if (category === 'cat_platform') {
      wizardTitle.textContent = '添加 CAT 平台来源';
      window.modelcatVisuals?.setIcon(wizardTitle, 'gateway');
      authSelect.value = 'cat_platform';
      protocolSelect.value = 'cat_platform';
      labelInput.value = 'CAT 平台';
      const initialCatBase = state.catRelayConfig?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      baseInput.value = initialCatBase;
      actions.populateNetworkPolicy(null, 'direct', false);
      actions.setCatKeyMode('global');
      const seq = state.formSessionSeq;
      void actions.prefetchCatRelayReady(false).then(() => {
        if (
          wizard.open &&
          !state.editing &&
          state.drawerCategory === 'cat_platform' &&
          state.formSessionSeq === seq
        ) {
          const currentBase = baseInput.value.trim();
          if (
            (!currentBase ||
              currentBase === initialCatBase ||
              currentBase === DEFAULT_CAT_GATEWAY_URL) &&
            state.catRelayConfig?.effective_gateway_url
          ) {
            baseInput.value = state.catRelayConfig.effective_gateway_url;
          }
          actions.updateProtocol();
        }
      });
    } else if (category === 'ollama') {
      wizardTitle.textContent = '添加本地模型';
      window.modelcatVisuals?.setIcon(wizardTitle, 'chip');
      authSelect.value = 'key';
      protocolSelect.value = 'ollama';
      labelInput.value = '本地模型';
      baseInput.value = 'http://127.0.0.1:11434';
      actions.populateNetworkPolicy(null, 'direct', false);
      actions.updateProtocol();
    } else {
      wizardTitle.textContent = '添加自定义兼容接口';
      window.modelcatVisuals?.setIcon(wizardTitle, 'cloud');
      authSelect.value = 'key';
      protocolSelect.value = 'chat_completions';
      actions.populateNetworkPolicy(null, 'inherit_workspace', true);
      actions.updateProtocol();
    }
    form.hidden = false;
    actions.focusDrawerField(initialFocus);
  }

  function openForm(connection: ExtendedConnectionItem, trigger: HTMLElement | null): void {
    actions.cancelActiveOAuth();
    form.hidden = true;
    state.pickerReturnGroup = '';
    if (typePicker) typePicker.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    form.reset();
    openWizard(trigger);
    state.editing = connection.id;
    let matchedOfficial: ReturnType<typeof matchOfficialApiPreset> = null;
    if (isCatPlatform(connection)) {
      state.drawerCategory = 'cat_platform';
      authSelect.value = 'cat_platform';
      state.drawerCatKeyMode = connection.cat_key_mode === 'override' ? 'override' : 'global';
      if (catKeyModeSegmented) {
        for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
          'button[data-cat-key-mode]'
        )) {
          btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === state.drawerCatKeyMode));
        }
      }
    } else if (isAntigravity(connection)) {
      state.drawerCategory = 'agy';
      authSelect.value = 'antigravity';
    } else if (isClaudeOauth(connection)) {
      state.drawerCategory = 'claude';
      authSelect.value = 'claude_oauth';
    } else if (isCodexOauth(connection)) {
      state.drawerCategory = 'codex';
      authSelect.value = 'oauth';
    } else if (isLocalModelConnection(connection)) {
      state.drawerCategory = 'ollama';
      authSelect.value = 'key';
    } else if ((matchedOfficial = matchOfficialApiPreset(connection.base, connection.protocol))) {
      state.drawerCategory = 'official_api';
      state.drawerOfficialProvider = matchedOfficial.provider;
      authSelect.value = isGeminiKey(connection) ? 'gemini_api_key' : 'key';
    } else if (isGeminiKey(connection)) {
      state.drawerCategory = 'custom';
      authSelect.value = 'gemini_api_key';
    } else {
      state.drawerCategory = 'custom';
      authSelect.value = 'key';
    }
    labelInput.value = connection.label;
    baseInput.value = connection.base || matchedOfficial?.base || '';
    protocolSelect.value = connection.protocol;
    enabledInput.checked = connection.enabled !== false;
    actions.populateNetworkPolicy(
      connection.network_policy,
      isAntigravity(connection) ? 'dedicated_proxy' : 'inherit_workspace',
      true,
      Boolean(connection.has_cat_relay_key)
    );

    const detectedModels = visibleConnectionModels(connection);
    populateDetectedModels(connection, detectedModels);
    wizardTitle.textContent = '编辑 ' + connection.label;
    window.modelcatVisuals?.setIcon(wizardTitle, protocolInfo(connection).icon);
    actions.updateProtocol();
    form.hidden = false;
    actions.focusDrawerField(labelInput);
  }

  function cancelWaitSave(): void {
    if (state.waitSaveController) {
      state.waitSaveController.abort();
      state.waitSaveController = null;
    }
    const waitEl = byId('connection-wait');
    if (waitEl) waitEl.hidden = true;
  }

  wizard.addEventListener(
    'cancel',
    (event: Event) => {
      if (
        state.detectedSearchSuppressNextCancel ||
        (document.activeElement === detectedModelsSearch && detectedModelsSearch.value !== '')
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        state.detectedSearchSuppressNextCancel = false;
        if (detectedModelsSearch.value !== '') {
          detectedModelsSearch.value = '';
          renderDetectedModels();
        }
      }
    },
    true
  );

  function finishForm(restoreFocus: boolean): void {
    const origin = state.wizardTrigger?.isConnected
      ? state.wizardTrigger
      : actions.rowSummary(state.editing) || addConnectionBtn;
    state.savingConnection = false;
    drawerCatQuickSave.disabled = false;
    baseInput.readOnly = false;
    form.reset();
    resetDetectedModels();
    actions.syncKeyToggle();
    actions.syncDrawerCatQuickKeyToggle();
    state.editing = '';
    state.pickerReturnGroup = '';
    agySecretHint.hidden = true;
    if (typePicker) typePicker.hidden = true;
    if (pickerLevel1) pickerLevel1.hidden = false;
    if (pickerOauth) pickerOauth.hidden = true;
    if (pickerApiKey) pickerApiKey.hidden = true;
    if (backToPickerBtn) backToPickerBtn.hidden = true;
    if (restoreFocus && origin) origin.focus({ preventScroll: true });
  }

  if (addConnectionBtn) {
    addConnectionBtn.onclick = () => {
      const meta = TOOLBAR_ACTION_META[state.source] || TOOLBAR_ACTION_META.all;
      if (meta.category === 'picker') openTypePicker(addConnectionBtn, 'root');
      else if (meta.category === 'picker:oauth') openTypePicker(addConnectionBtn, 'oauth');
      else if (meta.category === 'picker:api_key') openTypePicker(addConnectionBtn, 'api_key');
      else openAdd(meta.category, addConnectionBtn);
    };
  }

  typePicker?.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest('[data-picker-back]')) {
      const prevGroup =
        pickerOauth && !pickerOauth.hidden
          ? 'oauth'
          : pickerApiKey && !pickerApiKey.hidden
            ? 'api_key'
            : '';
      showPickerView('root', prevGroup ? '[data-pick-group="' + prevGroup + '"]' : '');
      return;
    }
    const groupCard = target.closest<HTMLElement>('[data-pick-group]');
    if (groupCard) {
      showPickerView(groupCard.dataset.pickGroup);
      return;
    }
    const card = target.closest<HTMLElement>('[data-pick-category]');
    if (!card) return;
    const cat = card.dataset.pickCategory || '';
    openAdd(cat, state.wizardTrigger || addConnectionBtn, pickerGroupForCategory(cat));
  });

  if (backToPickerBtn) {
    backToPickerBtn.onclick = () =>
      openTypePicker(
        state.wizardTrigger || addConnectionBtn,
        state.pickerReturnGroup === 'oauth' || state.pickerReturnGroup === 'api_key'
          ? state.pickerReturnGroup
          : 'root'
      );
  }

  async function saveWhenReachable(
    endpoint: string,
    payload: ConnectionSavePayload,
    sessionSeq: number
  ): Promise<ExtendedConnectionItem | null> {
    if (!state.api) return null;
    cancelWaitSave();
    const controller = new AbortController();
    state.waitSaveController = controller;
    const { signal } = controller;
    stopWaiting.onclick = () => controller.abort();
    let probe = false;
    let probeAttempt = 0;
    const deadline = Date.now() + LOCAL_SAVE_POLL_MAX_MS;
    try {
      for (;;) {
        if (signal.aborted || sessionSeq !== state.formSessionSeq) return null;
        if (probe && Date.now() >= deadline) {
          throw new Error('等待本地服务超时，请确认服务已启动后重试');
        }
        try {
          if (!probe) {
            const saved = await state.api<ExtendedConnectionItem>(endpoint, payload, signal);
            if (signal.aborted) return null;
            return saved;
          }
          await state.api(endpoint + '?probe_only=true', payload, signal);
          signal.throwIfAborted();
          if (sessionSeq !== state.formSessionSeq) return null;
          waitNotice.hidden = true;
          probe = false;
          probeAttempt = 0;
        } catch (error) {
          if (signal.aborted || sessionSeq !== state.formSessionSeq || isAbortError(error)) {
            return null;
          }
          const apiErr = asApiError(error);
          if (!actions.isInDesktop() || apiErr.code !== 'local_service_unreachable') throw error;
          probe = true;
          probeAttempt += 1;
          if (Date.now() >= deadline) {
            throw new Error('等待本地服务超时，请确认服务已启动后重试');
          }
          waitNotice.hidden = false;
          stopWaiting.disabled = false;
          const backoffMs = Math.min(
            15000,
            Math.round(2000 * Math.pow(1.5, Math.min(probeAttempt - 1, 6)))
          );
          await actions.waitWhileAwake(backoffMs, deadline, signal);
        }
      }
    } catch (error) {
      if (!signal.aborted && sessionSeq === state.formSessionSeq && !isAbortError(error)) {
        throw error;
      }
      return null;
    } finally {
      if (state.waitSaveController === controller) {
        state.waitSaveController = null;
        stopWaiting.onclick = null;
        waitNotice.hidden = true;
      }
    }
  }

  form.onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (
      state.deviceAttempt ||
      state.antigravityAttempt ||
      state.claudeAttempt ||
      state.savingConnection
    ) {
      return;
    }
    if (!actions.validatePolicyBeforeSubmit()) return;
    const catPlatform =
      authSelect.value === 'cat_platform' || protocolSelect.value === 'cat_platform';
    const isOllamaProto = !catPlatform && protocolSelect.value === 'ollama';
    const isLoopback = !catPlatform && isLoopbackBaseUrl(baseInput.value.trim());
    const local = isOllamaProto || (!catPlatform && state.drawerCategory === 'ollama');
    const agy = !catPlatform && !local && authSelect.value === 'antigravity';
    const codexOauth = !catPlatform && !local && authSelect.value === 'oauth';
    const claudeOauth = !catPlatform && !local && authSelect.value === 'claude_oauth';

    if (agy && !state.editing) {
      if (!agySecretHint.hidden) return;
      void actions.authorizeAntigravity();
      return;
    }
    if (codexOauth && !state.editing) {
      void actions.authorizeDevice();
      return;
    }
    if (claudeOauth && !state.editing) {
      void actions.authorizeClaude();
      return;
    }

    const sessionSeq = state.formSessionSeq;
    const wasEditing = Boolean(state.editing);
    const submit =
      event.submitter instanceof HTMLButtonElement ? event.submitter : submitConnection;
    void actions.run(submit, formError, async () => {
      if (!state.api) return;
      const endpoint = state.editing ? '/api/connections/' + state.editing : '/api/connections';
      const label = labelInput.value.trim();
      const protocol = catPlatform
        ? 'cat_platform'
        : agy
          ? 'antigravity'
          : claudeOauth
            ? 'messages'
            : authSelect.value === 'gemini_api_key' && state.drawerCategory !== 'custom'
              ? 'gemini_api_key'
              : protocolSelect.value;
      const initialLabel = submit.textContent;
      state.savingConnection = true;
      actions.updateProtocol();
      submit.textContent =
        codexOauth || agy || claudeOauth
          ? '正在保存…'
          : catPlatform
            ? '正在读取模型并保存…'
            : '正在验证并保存…';
      try {
        let value: ExtendedConnectionItem | null;
        if (catPlatform) {
          const payload: ConnectionSavePayload = {
            label,
            base: baseInput.value.trim(),
            protocol: 'cat_platform',
            cat_key_mode: state.drawerCatKeyMode,
            key: state.drawerCatKeyMode === 'override' ? keyInput.value : '',
          };
          if (state.editing) payload.enabled = enabledInput.checked;
          value = await state.api<ExtendedConnectionItem>(endpoint, payload);
        } else if (codexOauth) {
          const nextPolicy = actions.readNetworkPolicy();
          const orig = state.connections.find((c) => c.id === state.editing);
          const policyChanged =
            JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) ||
            (orig?.enabled !== false) !== enabledInput.checked;
          if (policyChanged) {
            const codexPayload: ConnectionSavePayload = {
              label,
              protocol: 'responses',
              network_policy: nextPolicy,
              enabled: enabledInput.checked,
            };
            value = await state.api<ExtendedConnectionItem>(endpoint, codexPayload);
          } else {
            value = await state.api<ExtendedConnectionItem>(endpoint + '/rename', { label });
          }
        } else if (claudeOauth) {
          const nextPolicy = actions.readNetworkPolicy();
          const orig = state.connections.find((c) => c.id === state.editing);
          const policyChanged =
            JSON.stringify(orig?.network_policy || {}) !== JSON.stringify(nextPolicy) ||
            (orig?.enabled !== false) !== enabledInput.checked;
          if (policyChanged) {
            const claudePayload: ConnectionSavePayload = {
              label,
              protocol: 'messages',
              network_policy: nextPolicy,
              enabled: enabledInput.checked,
            };
            value = await state.api<ExtendedConnectionItem>(endpoint, claudePayload);
          } else {
            value = await state.api<ExtendedConnectionItem>(endpoint + '/rename', { label });
          }
        } else if (agy) {
          const agyPayload: ConnectionSavePayload = {
            label,
            protocol: 'antigravity',
            network_policy: actions.readNetworkPolicy(),
            enabled: enabledInput.checked,
          };
          value = await state.api<ExtendedConnectionItem>(endpoint, agyPayload);
        } else {
          const payload: ConnectionSavePayload = {
            label,
            base: baseInput.value.trim(),
            protocol,
            key: isOllamaProto ? '' : keyInput.value,
          };
          if (!isOllamaProto && !isLoopback) {
            payload.network_policy = actions.readNetworkPolicy();
          }
          if (state.editing) payload.enabled = enabledInput.checked;
          value = await saveWhenReachable(endpoint, payload, sessionSeq);
        }
        if (!value) return;
        if (value.id) {
          state.catSummarySeq++;
          state.catAccountSummaries.delete(value.id);
          actions.clearRenderedCatSummaryPills(value.id);
        }
        const savedVisibleCount = visibleConnectionModels(value).length;
        const savedCountText =
          isCatPlatform(value) && savedVisibleCount === 0
            ? '暂无可用模型'
            : savedVisibleCount + ' 个模型';
        if (sessionSeq !== state.formSessionSeq) {
          await actions.refreshAsync();
          actions.confirmChange(
            (wasEditing ? '已保存 ' : '已添加 ') + value.label + '（' + savedCountText + '）'
          );
          return;
        }
        await state.connectionPanel.close(false);
        await actions.refreshAsync();
        actions.confirmChange(
          (wasEditing ? '已保存 ' : '已添加 ') + value.label + '（' + savedCountText + '）'
        );
        (actions.rowSummary(value.id) || addConnectionBtn)?.focus();
      } finally {
        if (sessionSeq === state.formSessionSeq) {
          state.savingConnection = false;
          submit.textContent = initialLabel;
          actions.updateProtocol();
        }
      }
    });
  };

  actions.renderDetectedModels = renderDetectedModels;
  actions.resetDetectedModels = resetDetectedModels;
  actions.populateDetectedModels = populateDetectedModels;
  actions.openTypePicker = openTypePicker;
  actions.openAdd = openAdd;
  actions.openForm = openForm;
  actions.cancelWaitSave = cancelWaitSave;
  actions.finishForm = finishForm;
}
