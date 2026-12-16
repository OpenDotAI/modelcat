// Local Client Integration slide-over drawer (#local-client-connect-drawer),
// scoped model picker, masked gateway key reveal, and copy helpers.

import type {
  ConnectionsContext,
  SourceFilter,
  TrialPickerItem,
} from './types';
import {
  CLIENT_CONNECT_LAST_MODEL_PREFIX,
  SOURCE_FILTER_LABELS,
  byId,
  compareModelsByReleaseDate,
  copyTextWithFallback,
  getErrorMessage,
  readStorageItem,
  resolveLocalClientGuide,
  writeStorageItem,
} from './helpers';

export function registerClientConnect(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    openClientConnectBtn,
    addConnectionBtn,
    clientConnectDrawer,
    clientConnectCloseBtn,
    clientConnectScopeBar,
    clientConnectScopeLabel,
    clientConnectShowAllBtn,
    clientConnectEmpty,
    clientConnectEmptyText,
    clientConnectResetScopeBtn,
    clientConnectAddSourceBtn,
    clientConnectContent,
    clientConnectPickerWrap,
    clientConnectModelTrigger,
    clientConnectTriggerName,
    clientConnectTriggerSource,
    clientConnectPickerPanel,
    clientConnectPickerSearch,
    clientConnectPickerResults,
    clientConnectClientName,
    clientConnectBaseUrl,
    clientConnectGatewayKey,
    clientConnectCopyUrlBtn,
    clientConnectCopyModelBtn,
    clientConnectToggleKeyBtn,
    clientConnectCopyKeyBtn,
  } = dom;

  function maskClientConnectKey(): void {
    if (state.clientConnectKeyRequest) {
      state.clientConnectKeyRequest.abort();
      state.clientConnectKeyRequest = null;
    }
    state.clientConnectKeyRevealed = false;
    clientConnectGatewayKey.textContent = '••••••••';
    clientConnectGatewayKey.setAttribute('aria-label', '本地网关密钥，已隐藏');
    clientConnectToggleKeyBtn.disabled = false;
    clientConnectToggleKeyBtn.setAttribute('aria-pressed', 'false');
    clientConnectToggleKeyBtn.setAttribute('aria-label', '显示本地网关密钥');
    clientConnectToggleKeyBtn.title = '显示本地网关密钥';
    window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, 'eye');
  }

  function closeClientConnectPicker(restoreFocus = false): void {
    const wasOpen = !clientConnectPickerPanel.hidden;
    clientConnectPickerPanel.hidden = true;
    clientConnectPickerResults.style.maxHeight = '';
    clientConnectModelTrigger.setAttribute('aria-expanded', 'false');
    clientConnectPickerSearch.removeAttribute('aria-activedescendant');
    state.clientConnectPickerActiveIndex = -1;
    if (wasOpen && restoreFocus && !clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  }

  clientConnectDrawer.addEventListener(
    'cancel',
    (event: Event) => {
      if (!clientConnectPickerPanel.hidden || state.clientConnectPickerSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        state.clientConnectPickerSuppressNextCancel = false;
        if (!clientConnectPickerPanel.hidden) closeClientConnectPicker(true);
      }
    },
    true
  );

  function modelsForClientConnectScope(scope: SourceFilter): string[] {
    const filtered =
      scope === 'all'
        ? state.localModels.slice()
        : state.localModels.filter((modelId) => {
            const choice = actions.choiceForModel(modelId);
            return choice?.sourceFilter === scope;
          });
    filtered.sort((a, b) => {
      const ca = actions.choiceForModel(a);
      const cb = actions.choiceForModel(b);
      return compareModelsByReleaseDate(
        ca?.releaseDate,
        cb?.releaseDate,
        ca?.rawName || ca?.name || a,
        cb?.rawName || cb?.name || b
      );
    });
    return filtered;
  }

  function clientConnectPickerOptions(): HTMLButtonElement[] {
    return [
      ...clientConnectPickerResults.querySelectorAll<HTMLButtonElement>('.trial-model-option'),
    ];
  }

  function setClientConnectPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
    const options = clientConnectPickerOptions();
    if (!options.length) {
      state.clientConnectPickerActiveIndex = -1;
      clientConnectPickerSearch.removeAttribute('aria-activedescendant');
      return;
    }
    const clamped = ((nextIndex % options.length) + options.length) % options.length;
    state.clientConnectPickerActiveIndex = clamped;
    for (let i = 0; i < options.length; i++) {
      options[i].toggleAttribute('data-active', i === clamped);
    }
    const activeOption = options[clamped];
    clientConnectPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
    if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
  }

  function sizeClientConnectPickerPanel(): void {
    if (clientConnectPickerPanel.hidden) return;
    const drawerBottom = clientConnectDrawer.getBoundingClientRect().bottom;
    const resultsTop = clientConnectPickerResults.getBoundingClientRect().top;
    if (!drawerBottom || !resultsTop) return;
    const available = Math.floor(drawerBottom - resultsTop - 22);
    const maxHeight = Math.max(96, Math.min(320, available));
    clientConnectPickerResults.style.maxHeight = maxHeight + 'px';
  }

  function refreshClientConnectPicker(preferSelected = false): void {
    if (clientConnectPickerPanel.hidden) return;
    const previousActiveId = preferSelected
      ? ''
      : clientConnectPickerOptions()[state.clientConnectPickerActiveIndex]?.dataset.value || '';
    const rawQuery = clientConnectPickerSearch.value.trim().toLowerCase();
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
    const groups = new Map<string, TrialPickerItem[]>();
    for (const modelId of scopedModels) {
      const choice = actions.choiceForModel(modelId);
      const rawName = choice?.rawName || choice?.name || modelId;
      const src = choice?.source || '可用模型';
      const badgeText = choice?.badgeText || '';
      const clientId = actions.fallbackClientIdForModel(modelId, choice);
      const labelText = choice?.label || modelId;
      const catHint =
        choice?.catSource === 'self_free'
          ? '云端自用（不扣余额）'
          : choice?.catSource
            ? '云端计费（按量计费）'
            : '';
      if (tokens.length) {
        const haystack = [modelId, clientId, labelText, rawName, src, badgeText, catHint]
          .join(' ')
          .toLowerCase();
        if (!tokens.every((token) => haystack.includes(token))) continue;
      }
      let listForSrc = groups.get(src);
      if (!listForSrc) {
        listForSrc = [];
        groups.set(src, listForSrc);
      }
      listForSrc.push({
        id: modelId,
        rawName,
        source: src,
        badgeText,
        badgeTone: choice?.badgeTone,
      });
    }

    const content = document.createDocumentFragment();
    let optionSeq = 0;
    let selectedOptionIndex = -1;
    let preservedActiveIndex = -1;
    for (const [src, models] of groups) {
      models.sort((a, b) => {
        const ca = actions.choiceForModel(a.id);
        const cb = actions.choiceForModel(b.id);
        return compareModelsByReleaseDate(ca?.releaseDate, cb?.releaseDate, a.rawName, b.rawName);
      });
      const group = document.createElement('div');
      group.className = 'trial-model-group';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', src);

      const head = document.createElement('div');
      head.className = 'trial-model-group-head';
      const title = document.createElement('span');
      title.textContent = src;
      const count = document.createElement('span');
      count.className = 'trial-model-group-count';
      count.textContent = String(models.length);
      head.append(title, count);
      group.append(head);

      for (const model of models) {
        const isSelected = model.id === state.clientConnectSelectedModel;
        if (isSelected) selectedOptionIndex = optionSeq;
        if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
        const item = document.createElement('button');
        item.type = 'button';
        item.tabIndex = -1;
        item.className = 'trial-model-option';
        item.id = 'client-connect-opt-' + optionSeq;
        item.setAttribute('role', 'option');
        item.dataset.value = model.id;
        item.setAttribute('aria-selected', String(isSelected));
        optionSeq++;

        const nameEl = document.createElement('span');
        nameEl.className = 'trial-model-option-name';
        nameEl.textContent = model.rawName;

        const metaEl = document.createElement('span');
        metaEl.className = 'trial-model-option-meta';
        if (model.badgeText) {
          const badgeEl = document.createElement('span');
          badgeEl.className = 'trial-model-badge';
          if (model.badgeTone) badgeEl.dataset.tone = model.badgeTone;
          badgeEl.textContent = model.badgeText;
          metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'trial-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        item.append(nameEl, metaEl);
        group.append(item);
      }
      content.append(group);
    }
    if (!groups.size) {
      const empty = document.createElement('p');
      empty.className = 'trial-model-empty';
      empty.textContent = '没有匹配的模型';
      content.append(empty);
    }
    clientConnectPickerResults.replaceChildren(content);
    sizeClientConnectPickerPanel();
    if (!optionSeq) {
      setClientConnectPickerActiveIndex(-1, false);
      return;
    }
    const targetIdx =
      preservedActiveIndex >= 0
        ? preservedActiveIndex
        : (preferSelected || !tokens.length) && selectedOptionIndex >= 0
          ? selectedOptionIndex
          : 0;
    setClientConnectPickerActiveIndex(targetIdx, preferSelected);
  }

  function renderClientConnectDrawer(): void {
    const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
    const hasAnyOverall = state.localModels.length > 0;
    const isFiltered = state.clientConnectScope !== 'all';

    clientConnectScopeBar.hidden = !isFiltered;
    if (isFiltered) {
      clientConnectScopeLabel.textContent =
        '当前范围：' +
        (SOURCE_FILTER_LABELS[state.clientConnectScope] || state.clientConnectScope);
      clientConnectShowAllBtn.hidden = !(hasAnyOverall && scopedModels.length > 0);
    } else {
      clientConnectScopeLabel.textContent = '';
      clientConnectShowAllBtn.hidden = true;
    }

    if (!scopedModels.length) {
      state.clientConnectSelectedModel = '';
      state.clientConnectGuideModelId = '';
      clientConnectCopyModelBtn.dataset.modelId = '';
      closeClientConnectPicker(false);
      clientConnectContent.hidden = true;
      clientConnectEmpty.hidden = false;
      clientConnectEmptyText.textContent = isFiltered
        ? '当前筛选下没有可接入的模型'
        : '尚未添加可用的模型来源';
      clientConnectResetScopeBtn.hidden = !(isFiltered && hasAnyOverall);
      clientConnectAddSourceBtn.hidden = hasAnyOverall;
      return;
    }

    clientConnectEmpty.hidden = true;
    clientConnectContent.hidden = false;

    if (
      !state.clientConnectSelectedModel ||
      !scopedModels.includes(state.clientConnectSelectedModel)
    ) {
      const saved = readStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + state.clientConnectScope);
      if (saved && scopedModels.includes(saved)) {
        state.clientConnectSelectedModel = saved;
      } else {
        const preferredOwn =
          scopedModels.find((id) => actions.choiceForModel(id)?.sourceFilter !== 'cat_platform') ??
          scopedModels.find((id) => actions.choiceForModel(id)?.catSource !== 'market_paid');
        state.clientConnectSelectedModel = preferredOwn ?? scopedModels[0];
      }
    }

    const modelId = state.clientConnectSelectedModel;
    const choice = actions.choiceForModel(modelId);
    const shownName = choice?.rawName || choice?.name || modelId;
    const srcText = choice?.source || '';

    const origin = location.origin.replace(/\/+$/, '') + (window.MODELCAT_BASE_PATH || '');
    const guide = resolveLocalClientGuide(
      modelId,
      choice,
      origin,
      state.scopedRoutePrefixes,
      actions.fallbackClientIdForModel(modelId, choice)
    );
    const displayedModelId = guide.modelId || shownName;
    state.clientConnectGuideModelId = guide.modelId || '';
    clientConnectCopyModelBtn.dataset.modelId = state.clientConnectGuideModelId;

    clientConnectModelTrigger.disabled = false;
    clientConnectTriggerName.textContent = displayedModelId;
    clientConnectTriggerSource.textContent = srcText;
    clientConnectTriggerSource.hidden = !srcText;
    clientConnectModelTrigger.title = srcText ? displayedModelId + ' ' + srcText : displayedModelId;

    clientConnectClientName.textContent = guide.clientName;
    clientConnectBaseUrl.textContent = guide.baseUrl;
    clientConnectCopyUrlBtn.disabled = !guide.baseUrl;
    clientConnectCopyModelBtn.disabled = !state.clientConnectGuideModelId;
    clientConnectToggleKeyBtn.disabled = false;
    clientConnectCopyKeyBtn.disabled = false;

    if (!clientConnectPickerPanel.hidden) refreshClientConnectPicker(false);
  }

  function selectClientConnectModel(id: string): void {
    const scopedModels = modelsForClientConnectScope(state.clientConnectScope);
    if (!id || !scopedModels.includes(id)) return;
    state.clientConnectSelectedModel = id;
    writeStorageItem(CLIENT_CONNECT_LAST_MODEL_PREFIX + state.clientConnectScope, id);
    renderClientConnectDrawer();
    closeClientConnectPicker(true);
  }

  function openClientConnectPicker(): void {
    if (clientConnectModelTrigger.disabled) return;
    if (!clientConnectPickerPanel.hidden) {
      closeClientConnectPicker(true);
      return;
    }
    clientConnectPickerSearch.value = '';
    clientConnectPickerPanel.hidden = false;
    clientConnectModelTrigger.setAttribute('aria-expanded', 'true');
    refreshClientConnectPicker(true);
    clientConnectPickerSearch.focus({ preventScroll: true });
  }

  function openClientConnect(trigger: HTMLElement | null = null): void {
    state.clientConnectTrigger = trigger || openClientConnectBtn;
    state.clientConnectScope = state.source;
    state.clientConnectSelectedModel = '';
    maskClientConnectKey();
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    state.clientConnectPanel.open();
    const titleEl = byId('client-connect-title');
    if (titleEl) {
      titleEl.focus({ preventScroll: true });
    } else if (!clientConnectResetScopeBtn.hidden) {
      clientConnectResetScopeBtn.focus({ preventScroll: true });
    } else if (!clientConnectAddSourceBtn.hidden) {
      clientConnectAddSourceBtn.focus({ preventScroll: true });
    } else {
      clientConnectCloseBtn.focus({ preventScroll: true });
    }
  }

  async function copyClientConnectValue(
    btn: HTMLButtonElement,
    getText: () => Promise<string> | string,
    toastLabel: string
  ): Promise<void> {
    try {
      const value = await getText();
      if (!value) return;
      const ok = await copyTextWithFallback(value);
      if (!ok) throw new Error('剪贴板不可用');
      const prevTimer = state.clientConnectCopyTimers.get(btn);
      if (prevTimer) window.clearTimeout(prevTimer);
      window.modelcatVisuals?.setIcon(btn, 'check');
      btn.title = '已复制';
      actions.confirmChange('已复制' + toastLabel);
      const restoreTitle = btn.getAttribute('aria-label') || toastLabel;
      state.clientConnectCopyTimers.set(
        btn,
        window.setTimeout(() => {
          window.modelcatVisuals?.setIcon(btn, 'copy');
          btn.title = restoreTitle;
        }, 1500)
      );
    } catch (error) {
      actions.confirmChange('复制失败：' + getErrorMessage(error));
    }
  }

  openClientConnectBtn?.addEventListener('click', () => {
    openClientConnect(openClientConnectBtn);
  });
  clientConnectShowAllBtn.onclick = () => {
    state.clientConnectScope = 'all';
    state.clientConnectSelectedModel = '';
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    if (!clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  };
  clientConnectResetScopeBtn.onclick = () => {
    state.clientConnectScope = 'all';
    state.clientConnectSelectedModel = '';
    closeClientConnectPicker(false);
    renderClientConnectDrawer();
    if (!clientConnectModelTrigger.disabled) {
      clientConnectModelTrigger.focus({ preventScroll: true });
    }
  };
  clientConnectAddSourceBtn.onclick = async () => {
    await state.clientConnectPanel.close(false);
    actions.openAdd('picker', addConnectionBtn);
  };
  const clientConnectModelField = clientConnectPickerWrap.closest<HTMLElement>(
    '.client-connect-model-field'
  );
  const clientConnectModelLabel = clientConnectModelField?.querySelector<HTMLLabelElement>(
    'label[for="client-connect-model-trigger"]'
  );
  const preventClientConnectPickerBlurWhileOpen = (event: MouseEvent): void => {
    if (!clientConnectPickerPanel.hidden) event.preventDefault();
  };
  clientConnectModelTrigger.addEventListener('mousedown', preventClientConnectPickerBlurWhileOpen);
  clientConnectModelLabel?.addEventListener('mousedown', preventClientConnectPickerBlurWhileOpen);
  clientConnectModelTrigger.onclick = openClientConnectPicker;
  clientConnectPickerSearch.oninput = () => refreshClientConnectPicker(false);
  clientConnectPickerResults.onclick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item || !item.dataset.value) return;
    selectClientConnectModel(item.dataset.value);
  };
  clientConnectPickerResults.addEventListener('pointermove', (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item) return;
    const idx = clientConnectPickerOptions().indexOf(item);
    if (idx >= 0 && idx !== state.clientConnectPickerActiveIndex) {
      setClientConnectPickerActiveIndex(idx, false);
    }
  });
  clientConnectPickerPanel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (clientConnectPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setClientConnectPickerActiveIndex(state.clientConnectPickerActiveIndex + 1, true);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setClientConnectPickerActiveIndex(
        state.clientConnectPickerActiveIndex < 0 ? 0 : state.clientConnectPickerActiveIndex - 1,
        true
      );
      return;
    }
    if (
      event.key === 'Home' &&
      (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)
    ) {
      event.preventDefault();
      setClientConnectPickerActiveIndex(0, true);
      return;
    }
    if (
      event.key === 'End' &&
      (event.target !== clientConnectPickerSearch || !clientConnectPickerSearch.value)
    ) {
      event.preventDefault();
      const opts = clientConnectPickerOptions();
      if (opts.length) setClientConnectPickerActiveIndex(opts.length - 1, true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const opts = clientConnectPickerOptions();
      const picked = opts[state.clientConnectPickerActiveIndex] || opts[0];
      if (picked?.dataset.value) selectClientConnectModel(picked.dataset.value);
    }
  });
  clientConnectDrawer.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && !clientConnectPickerPanel.hidden) {
      state.clientConnectPickerSuppressNextCancel = true;
      setTimeout(() => {
        state.clientConnectPickerSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      closeClientConnectPicker(true);
    }
  });
  clientConnectDrawer.addEventListener('keyup', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      state.clientConnectPickerSuppressNextCancel = false;
    }
  });
  clientConnectDrawer.addEventListener('pointerdown', (event: PointerEvent) => {
    if (clientConnectPickerPanel.hidden) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target) return;
    if (clientConnectPickerWrap.contains(target) || clientConnectModelLabel?.contains(target)) {
      return;
    }
    closeClientConnectPicker(false);
  });
  clientConnectPickerWrap.addEventListener('focusout', (event: FocusEvent) => {
    if (clientConnectPickerPanel.hidden) return;
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (next && !clientConnectPickerWrap.contains(next) && !clientConnectModelLabel?.contains(next)) {
      closeClientConnectPicker(false);
    }
  });
  window.addEventListener('resize', () => {
    if (!clientConnectPickerPanel.hidden) sizeClientConnectPickerPanel();
  });

  clientConnectCopyUrlBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyUrlBtn,
      () => clientConnectBaseUrl.textContent || '',
      '客户端基础地址'
    );
  clientConnectCopyModelBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyModelBtn,
      () => state.clientConnectGuideModelId,
      '模型 ID'
    );
  clientConnectCopyKeyBtn.onclick = () =>
    void copyClientConnectValue(
      clientConnectCopyKeyBtn,
      async () => {
        if (!state.api) throw new Error('节点尚未就绪');
        const result = await state.api<{ key: string }>('/api/local-key');
        return result.key;
      },
      '本地网关密钥'
    );
  clientConnectToggleKeyBtn.onclick = async () => {
    if (state.clientConnectKeyRevealed) {
      maskClientConnectKey();
      return;
    }
    if (!state.api) return;
    const request = new AbortController();
    state.clientConnectKeyRequest = request;
    clientConnectToggleKeyBtn.disabled = true;
    try {
      const { key } = await state.api<{ key: string }>(
        '/api/local-key',
        undefined,
        request.signal
      );
      if (request.signal.aborted) return;
      state.clientConnectKeyRevealed = true;
      clientConnectGatewayKey.textContent = key;
      clientConnectGatewayKey.removeAttribute('aria-label');
      clientConnectToggleKeyBtn.setAttribute('aria-pressed', 'true');
      clientConnectToggleKeyBtn.setAttribute('aria-label', '隐藏本地网关密钥');
      clientConnectToggleKeyBtn.title = '隐藏本地网关密钥';
      window.modelcatVisuals?.setIcon(clientConnectToggleKeyBtn, 'eyeOff');
    } catch (error) {
      if (!request.signal.aborted) {
        actions.confirmChange('读取本地网关密钥失败：' + getErrorMessage(error));
      }
    } finally {
      if (state.clientConnectKeyRequest === request) {
        state.clientConnectKeyRequest = null;
        clientConnectToggleKeyBtn.disabled = false;
      }
    }
  };
  window.addEventListener('pagehide', maskClientConnectKey);

  actions.maskClientConnectKey = maskClientConnectKey;
  actions.closeClientConnectPicker = closeClientConnectPicker;
  actions.renderClientConnectDrawer = renderClientConnectDrawer;
  actions.openClientConnect = openClientConnect;
}
