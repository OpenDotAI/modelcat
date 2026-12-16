// Model Trial drawer, auto-follow scrolling, details popover positioning,
// prompt composer expand/collapse, and streaming inference execution.

import type { ConnectionsContext } from './types';
import {
  TRIAL_LAST_MODEL_KEY,
  asApiError,
  byId,
  duration,
  isAbortError,
  node,
  readTrialResponse,
  requireById,
  writeStorageItem,
} from './helpers';

export function registerTrial(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    trialDrawer,
    trial,
    send,
    stopTrialBtn,
    workbench,
    promptField,
    editor,
    exchange,
    reader,
    metrics,
    currentFacts,
    detailsToggle,
    detailsPopover,
    currentDetails,
    trialPickerPanel,
  } = dom;

  const trialCatArt = requireById<HTMLTemplateElement>('trial-cat-art');
  for (const mascot of workbench.querySelectorAll('[data-trial-cat]')) {
    mascot.append(trialCatArt.content.cloneNode(true));
  }

  function followLatestReply(): void {
    if (!state.followReply || !reader.clientHeight) return;
    reader.scrollTop = reader.scrollHeight;
    state.lastReaderTop = reader.scrollTop;
  }

  function bottomGap(): number {
    return reader.scrollHeight - reader.clientHeight - reader.scrollTop;
  }

  reader.addEventListener(
    'wheel',
    (event: WheelEvent) => {
      if (event.ctrlKey) return;
      if (event.deltaY < 0 && reader.scrollTop > 0) state.followReply = false;
      if (event.deltaMode === 0 && event.deltaY > 0 && event.deltaY >= bottomGap()) {
        state.followReply = true;
      }
    },
    { passive: true }
  );
  reader.addEventListener('pointerdown', () => {
    state.draggingReader = true;
    state.lastReaderTop = reader.scrollTop;
  });
  window.addEventListener('pointerup', () => {
    state.draggingReader = false;
  });
  reader.addEventListener(
    'scroll',
    () => {
      const top = reader.scrollTop;
      if (state.draggingReader && top < state.lastReaderTop) state.followReply = false;
      if (top > state.lastReaderTop && bottomGap() <= 4) state.followReply = true;
      state.lastReaderTop = top;
      if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
    },
    { passive: true }
  );

  function scheduleFollow(): void {
    if (!state.followReply || state.followFrame) return;
    state.followFrame = requestAnimationFrame(() => {
      state.followFrame = 0;
      followLatestReply();
    });
  }

  function toggleNewState(event: Event): string {
    return 'newState' in event && typeof event.newState === 'string' ? event.newState : '';
  }

  function isTrialDetailsPopoverOpen(): boolean {
    try {
      return detailsPopover.matches(':popover-open');
    } catch {
      return false;
    }
  }

  function clearTrialDetailsPopoverPosition(): void {
    detailsPopover.style.left = '';
    detailsPopover.style.top = '';
    detailsPopover.style.right = '';
    detailsPopover.style.bottom = '';
    detailsPopover.style.width = '';
  }

  function positionTrialDetailsPopover(force = false): void {
    if (!force && !isTrialDetailsPopoverOpen()) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (!vw || !vh) return;
    const toggleRect = detailsToggle.getBoundingClientRect();
    const drawerRect = trialDrawer.getBoundingClientRect();
    const hasDrawerBounds = drawerRect.width > 0 && drawerRect.height > 0;
    const boundLeft = hasDrawerBounds ? Math.max(12, drawerRect.left + 16) : 12;
    const boundRight = hasDrawerBounds ? Math.min(vw - 12, drawerRect.right - 16) : vw - 12;
    const popWidth = Math.min(
      384,
      Math.max(240, hasDrawerBounds ? drawerRect.width - 32 : vw - 24),
      Math.max(160, boundRight - boundLeft),
      vw - 24
    );
    detailsPopover.style.width = `${Math.round(popWidth)}px`;
    detailsPopover.style.right = 'auto';
    detailsPopover.style.bottom = 'auto';

    const measuredRect = detailsPopover.getBoundingClientRect();
    const popHeight = Math.min(
      measuredRect.height || detailsPopover.offsetHeight || 160,
      Math.max(120, vh - 24)
    );

    const anchorRight = Math.min(
      toggleRect.width > 0 ? toggleRect.right : boundRight,
      boundRight
    );
    const left = Math.max(
      boundLeft,
      Math.max(12, Math.min(anchorRight - popWidth, boundRight - popWidth))
    );

    let top = (toggleRect.height > 0 ? toggleRect.bottom : 12) + 8;
    if (top + popHeight > vh - 12) {
      const aboveTop = (toggleRect.height > 0 ? toggleRect.top : vh - 12) - popHeight - 8;
      top = aboveTop >= 12 ? aboveTop : Math.max(12, vh - popHeight - 12);
    }
    top = Math.max(12, Math.min(top, Math.max(12, vh - popHeight - 12)));

    detailsPopover.style.left = `${Math.round(left)}px`;
    detailsPopover.style.top = `${Math.round(top)}px`;
  }

  detailsPopover.addEventListener('beforetoggle', (event: Event) => {
    if (toggleNewState(event) === 'open') {
      positionTrialDetailsPopover(true);
      requestAnimationFrame(() => positionTrialDetailsPopover());
    }
  });
  detailsPopover.addEventListener('toggle', (event: Event) => {
    const nextState = toggleNewState(event);
    if (nextState === 'open') {
      positionTrialDetailsPopover();
      requestAnimationFrame(() => positionTrialDetailsPopover());
    } else if (nextState === 'closed') {
      clearTrialDetailsPopoverPosition();
    }
  });

  function resetTrialDetails(): void {
    try {
      detailsPopover.hidePopover();
    } catch {
      // Popover may already be hidden or unsupported.
    }
    clearTrialDetailsPopoverPosition();
    currentDetails.hidden = true;
  }

  function moveComposer(parentEl: HTMLElement): void {
    const { selectionStart, selectionEnd, selectionDirection } = promptField;
    parentEl.append(trial);
    promptField.focus({ preventScroll: true });
    promptField.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
  }

  requireById<HTMLButtonElement>('prompt-expand').onclick = () => {
    editor.showModal();
    moveComposer(editor);
  };

  function collapseComposer(): void {
    if (!editor.open) return;
    editor.close();
    moveComposer(exchange);
  }

  requireById<HTMLButtonElement>('prompt-collapse').onclick = collapseComposer;
  editor.oncancel = (event: Event) => {
    event.preventDefault();
    collapseComposer();
  };
  promptField.addEventListener('keydown', (event: KeyboardEvent) => {
    if (
      event.key !== 'Enter' ||
      event.shiftKey ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229
    ) {
      return;
    }
    event.preventDefault();
    if (!event.repeat && !send.disabled) trial.requestSubmit(send);
  });

  function abortTrialStream(): void {
    if (state.trialController) {
      state.trialController.abort();
      state.trialController = null;
    }
  }

  function resetTrialSession(): void {
    state.trialSessionSeq++;
    promptField.value = '';
    requireById('trial-sent').textContent = '';
    requireById('inference-output').textContent = '';
    requireById('inference-error').textContent = '';
    requireById('trial-limit-note').textContent = '';
    for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
    metrics.hidden = true;
    state.trialRequestId = '';
    state.trialTrace = '';
    state.trialModel = '';
    workbench.dataset.phase = 'idle';
    workbench.removeAttribute('data-has-output');
    resetTrialDetails();
  }

  stopTrialBtn?.addEventListener('click', () => {
    abortTrialStream();
  });

  trialDrawer.addEventListener(
    'cancel',
    (event: Event) => {
      if (isTrialDetailsPopoverOpen() || state.trialDetailsSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        state.trialDetailsSuppressNextCancel = false;
        if (isTrialDetailsPopoverOpen()) {
          try {
            detailsPopover.hidePopover();
          } catch {
            // Popover may already be hidden.
          }
          detailsToggle.focus({ preventScroll: true });
        }
        return;
      }
      if (!trialPickerPanel.hidden || state.trialPickerSuppressNextCancel) {
        event.preventDefault();
        event.stopImmediatePropagation();
        state.trialPickerSuppressNextCancel = false;
        if (!trialPickerPanel.hidden) actions.closeTrialPicker(true);
      }
    },
    true
  );

  trialDrawer.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Escape' && isTrialDetailsPopoverOpen()) {
      state.trialDetailsSuppressNextCancel = true;
      setTimeout(() => {
        state.trialDetailsSuppressNextCancel = false;
      }, 0);
      return;
    }
    if (event.key === 'Escape' && !trialPickerPanel.hidden) {
      state.trialPickerSuppressNextCancel = true;
      setTimeout(() => {
        state.trialPickerSuppressNextCancel = false;
      }, 0);
      event.preventDefault();
      event.stopPropagation();
      actions.closeTrialPicker(true);
    }
  });
  trialDrawer.addEventListener('keyup', (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      state.trialPickerSuppressNextCancel = false;
      state.trialDetailsSuppressNextCancel = false;
    }
  });
  window.addEventListener('resize', () => {
    if (!trialPickerPanel.hidden) actions.sizeTrialPickerPanel();
    if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
  });

  function finishTrial(restoreFocus: boolean): void {
    state.debugTarget = undefined;
    resetTrialSession();
    updateTrialModel();
    if (restoreFocus && state.trialTrigger?.isConnected) {
      state.trialTrigger.focus({ preventScroll: true });
    }
  }

  function openModelTest(id: string, trigger: HTMLElement | null): void {
    const resolvedId = id || actions.resolveTrialSelectedModel();
    if (!resolvedId) {
      actions.confirmChange('暂无可调试的模型，请先添加模型来源');
      return;
    }
    if (state.testing && state.trialModel !== resolvedId) {
      actions.confirmChange('请等待当前回复完成后再切换模型');
      return;
    }
    if (!state.testing) resetTrialSession();
    state.trialSelectedModel = resolvedId;
    writeStorageItem(TRIAL_LAST_MODEL_KEY, resolvedId);
    state.debugTarget = { id: resolvedId, ...actions.choiceForModel(resolvedId) };
    state.trialTrigger = trigger;
    updateTrialModel();
    state.trialPanel.open();
    if (state.testing) followLatestReply();
    else reader.scrollTop = 0;
    promptField.focus({ preventScroll: true });
  }

  function openTrial(trigger: HTMLElement | null = null, modelId = ''): void {
    openModelTest(modelId || actions.resolveTrialSelectedModel(), trigger);
  }

  function updateTrialModel(_modelId?: string): void {
    if (!state.testing && state.debugTarget && !state.localModels.includes(state.debugTarget.id)) {
      const nextId = actions.resolveTrialSelectedModel();
      state.debugTarget = nextId ? { id: nextId, ...actions.choiceForModel(nextId) } : undefined;
    }
    const id = actions.activeTrialModelId();
    const hasAnyModel = actions.hasSelectableTrialModels();
    const available = !!id && state.localModels.includes(id);
    if (state.trialModel && state.trialModel !== id && !state.testing) {
      requireById('trial-sent').textContent = '';
      requireById('inference-output').textContent = '';
      requireById('inference-error').textContent = '';
      requireById('trial-limit-note').textContent = '';
      state.trialRequestId = '';
      resetTrialDetails();
      state.trialModel = '';
      workbench.dataset.phase = 'idle';
      workbench.removeAttribute('data-has-output');
      metrics.hidden = true;
    }
    if (workbench.dataset.phase === 'idle') {
      requireById('inference-result-status').textContent = available ? '待发送' : '暂无可用模型';
    }
    workbench.toggleAttribute('data-ready', available);
    const choice = actions.choiceForModel(id) || state.debugTarget;
    const destinationModelEl = requireById('destination-model');
    const cleanDestinationModel =
      choice?.rawName ||
      choice?.name ||
      actions.fallbackClientIdForModel(id, choice) ||
      '暂无可用模型';
    destinationModelEl.textContent = cleanDestinationModel;
    destinationModelEl.title = cleanDestinationModel;
    requireById('destination-source').textContent = choice?.source || '';
    const targetIcon = byId('trial-target-icon');
    if (targetIcon) {
      window.modelcatVisuals?.setIcon?.(
        targetIcon,
        choice?.sourceFilter === 'local' ? 'chip' : 'models'
      );
    }
    actions.syncTrialPickerTrigger(id, choice, hasAnyModel);
    if (!trialPickerPanel.hidden) actions.refreshTrialPicker(false);
    send.hidden = state.testing;
    send.disabled = !available || !promptField.value.trim() || state.testing;
    if (stopTrialBtn) stopTrialBtn.hidden = !state.testing;
  }

  function updateTrialDetails(): void {
    if (state.trialTrace) {
      const current =
        state.active.find((r) => r.trace === state.trialTrace) ||
        state.latest.find((r) => r.trace === state.trialTrace);
      if (current) {
        state.trialRequestId = current.id;
        state.trialTrace = '';
      }
    }
    if (!state.trialRequestId) return;
    const record =
      state.latest.find((r) => r.id === state.trialRequestId) ||
      state.active.find((r) => r.id === state.trialRequestId);
    const fields: Array<[string, string | number | undefined]> = [
      ['请求 ID', record?.id || state.trialRequestId],
      ['HTTP 状态码', record?.http_status],
      ['输入 Token', record?.input_tokens],
    ];
    currentFacts.replaceChildren();
    for (const [label, value] of fields) {
      if (value == null) continue;
      const row = document.createElement('div');
      row.append(node('dt', label), node('dd', String(value)));
      currentFacts.append(row);
    }
    currentDetails.hidden = false;
    if (isTrialDetailsPopoverOpen()) positionTrialDetailsPopover();
  }

  promptField.addEventListener('input', () => {
    send.disabled = !workbench.hasAttribute('data-ready') || !promptField.value.trim() || state.testing;
  });

  trial.onsubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (state.testing || !workbench.hasAttribute('data-ready') || !promptField.value.trim()) return;
    collapseComposer();
    const output = requireById<HTMLPreElement>('inference-output');
    const sessionSeq = state.trialSessionSeq;
    state.testing = true;
    const controller = new AbortController();
    state.trialController = controller;
    workbench.dataset.phase = 'sending';
    workbench.removeAttribute('data-has-output');
    state.trialModel = actions.activeTrialModelId();
    const prompt = promptField.value;
    promptField.value = '';
    requireById('trial-sent').textContent = prompt;
    state.followReply = true;
    for (const value of metrics.querySelectorAll('[data-metric]')) value.textContent = '';
    metrics.hidden = false;
    requireById('trial-limit-note').textContent = '';
    state.trialTrace = crypto.randomUUID();
    actions.syncTrialPickerTrigger(
      state.trialModel,
      actions.choiceForModel(state.trialModel) || state.debugTarget,
      actions.hasSelectableTrialModels()
    );
    state.trialRequestId = '';
    resetTrialDetails();
    send.hidden = true;
    if (stopTrialBtn) stopTrialBtn.hidden = false;
    const submit = event.submitter instanceof HTMLButtonElement ? event.submitter : send;
    const resultStatus = requireById('inference-result-status');
    const started = performance.now();
    resultStatus.textContent = '等待模型响应…';
    output.textContent = '';
    followLatestReply();
    void actions
      .run(submit, byId('inference-error'), async () => {
        if (!state.api) return;
        try {
          const timing = await state.api(
            '/api/inference/test',
            { model: state.trialModel, prompt, trace: state.trialTrace, stream: true },
            controller.signal,
            (response) =>
              readTrialResponse(
                response,
                output,
                started,
                () => {
                  resultStatus.textContent = '正在接收回复…';
                },
                scheduleFollow
              )
          );
          if (sessionSeq !== state.trialSessionSeq) return;
          workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
          workbench.dataset.phase = timing.incomplete ? 'failed' : 'done';
          resultStatus.textContent = timing.incomplete
            ? timing.limited
              ? '输出未完成（已达上限）'
              : '输出未完成'
            : '已完成';
          requireById('trial-limit-note').textContent = timing.limited
            ? '已达输出上限'
            : timing.incomplete && timing.incompleteReason
              ? '未完成原因：' + timing.incompleteReason
              : '';
          const totalEl = metrics.querySelector<HTMLElement>('[data-metric="total"]');
          const firstEl = metrics.querySelector<HTMLElement>('[data-metric="first"]');
          const perTokenEl = metrics.querySelector<HTMLElement>('[data-metric="perToken"]');
          const outputEl = metrics.querySelector<HTMLElement>('[data-metric="output"]');
          if (totalEl) totalEl.textContent = duration(timing.total);
          if (firstEl) firstEl.textContent = timing.first == null ? '—' : duration(timing.first);
          if (perTokenEl) {
            perTokenEl.textContent =
              timing.perToken == null ? '—' : timing.perToken.toFixed(1) + ' ms';
          }
          if (outputEl) {
            outputEl.textContent = (timing.tokens ?? '—') + ' / ' + (timing.limit || '默认');
          }
        } catch (error) {
          if (sessionSeq !== state.trialSessionSeq) return;
          if (controller.signal.aborted || isAbortError(error)) {
            const hasOutput = Boolean(output.textContent);
            workbench.toggleAttribute('data-has-output', hasOutput);
            workbench.dataset.phase = 'stopped';
            resultStatus.textContent = '已停止生成';
            if (!promptField.value && !hasOutput) promptField.value = prompt;
            return;
          }
          workbench.toggleAttribute('data-has-output', Boolean(output.textContent));
          workbench.dataset.phase = 'failed';
          if (!promptField.value && !output.textContent) promptField.value = prompt;
          resultStatus.textContent = output.textContent ? '输出中断' : '请求失败';
          const apiErr = asApiError(error);
          if (apiErr.message && window.modelcatFormatApiError) {
            const formatted = window.modelcatFormatApiError(apiErr.message);
            if (formatted !== apiErr.message) {
              throw Object.assign(new Error(formatted), {
                code: apiErr.code,
                status: apiErr.status,
              });
            }
          }
          throw error;
        } finally {
          if (state.trialController === controller) state.trialController = null;
          try {
            await actions.refreshAsync();
          } finally {
            if (sessionSeq === state.trialSessionSeq) followLatestReply();
            state.testing = false;
            state.trialTrace = '';
            send.hidden = false;
            if (stopTrialBtn) stopTrialBtn.hidden = true;
          }
        }
      })
      .then(() => {
        updateTrialModel();
        if (sessionSeq === state.trialSessionSeq) scheduleFollow();
      });
  };

  actions.followLatestReply = followLatestReply;
  actions.scheduleFollow = scheduleFollow;
  actions.isTrialDetailsPopoverOpen = isTrialDetailsPopoverOpen;
  actions.positionTrialDetailsPopover = positionTrialDetailsPopover;
  actions.resetTrialDetails = resetTrialDetails;
  actions.collapseComposer = collapseComposer;
  actions.abortTrialStream = abortTrialStream;
  actions.resetTrialSession = resetTrialSession;
  actions.finishTrial = finishTrial;
  actions.openModelTest = openModelTest;
  actions.openTrial = openTrial;
  actions.updateTrialModel = updateTrialModel;
  actions.updateTrialDetails = updateTrialDetails;
}
