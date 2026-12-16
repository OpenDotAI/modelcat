// Trial model catalog lookup, local catalog sync, and searchable in-drawer model picker.

import type { ModelChoice } from '../types';
import type { ConnectionsContext, TrialPickerItem } from './types';
import {
  TRIAL_LAST_MODEL_KEY,
  compareModelsByReleaseDate,
  displayModelName,
  formatMicrosPrice,
  isCatPlatform,
  isNonChatUtilityModel,
  readStorageItem,
  sourceFilterForConnection,
  writeStorageItem,
} from './helpers';

export function registerTrialPicker(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    trialDrawer,
    promptField,
    detailsPopover,
    trialPickerWrap,
    trialModelBar,
    trialPickerTrigger,
    trialPickerName,
    trialPickerSource,
    trialPickerPanel,
    trialPickerSearch,
    trialPickerResults,
    trialDestinationTrigger,
    clientConnectDrawer,
  } = dom;

  function closeTrialPicker(restoreFocus = false): void {
    const wasOpen = !trialPickerPanel.hidden;
    trialPickerPanel.hidden = true;
    trialPickerResults.style.maxHeight = '';
    trialPickerTrigger.setAttribute('aria-expanded', 'false');
    trialDestinationTrigger.setAttribute('aria-expanded', 'false');
    trialPickerSearch.removeAttribute('aria-activedescendant');
    state.trialPickerActiveIndex = -1;
    const opener = state.trialPickerOpener;
    state.trialPickerOpener = null;
    if (wasOpen && restoreFocus) {
      const target =
        opener && opener.isConnected && !opener.disabled ? opener : trialPickerTrigger;
      if (!target.disabled) target.focus({ preventScroll: true });
    }
  }

  function fallbackClientIdForModel(modelId: string, choice?: Partial<ModelChoice>): string {
    const publicByRoute = new Map(
      Object.entries(state.localAliases).map(([name, route]) => [route, name])
    );
    const pooledNames = new Set(
      Object.entries(state.localAliases)
        .filter(([name, route]) => route === 'pool/' + name)
        .map(([name]) => name)
    );
    if (choice?.protocol === 'cat_platform') {
      return choice.cliModel || modelId;
    }
    return (
      publicByRoute.get(modelId) ||
      (choice?.name && pooledNames.has(choice.name) ? choice.name : choice?.cliModel || modelId)
    );
  }

  function choiceForModel(id: string): ModelChoice | undefined {
    for (const connection of state.connections) {
      const model = (connection.models || []).find((item) => item.id === id);
      if (model) {
        const filterBucket = sourceFilterForConnection(connection);
        if (isCatPlatform(connection)) {
          const shownName = displayModelName(connection, model);
          const isFree = model.source === 'self_free';
          let tag = isFree ? '自用' : 'CAT 付费';
          if (!isFree) {
            const cur = model.currency || 'USD';
            const inp = formatMicrosPrice(model.ask_input_micros_per_m, cur);
            const out = formatMicrosPrice(model.ask_output_micros_per_m, cur);
            if (inp && out) tag = 'CAT 付费 ' + inp + '/' + out;
          }
          const cleanLabel = shownName + ' (' + tag + ')';
          return {
            name: cleanLabel,
            rawName: shownName,
            source: connection.label,
            label: cleanLabel,
            protocol: connection.protocol,
            wire: model.wire || '',
            catSource: model.source || 'market_paid',
            badgeText: tag,
            badgeTone: isFree ? 'free' : 'paid',
            cliModel: model.cli_model || '',
            connectionId: connection.id,
            sourceFilter: filterBucket,
            routeScope: model.route_scope || '',
            bareModel: model.bare_model || '',
            releaseDate: model.release_date || '',
          };
        }
        const connLabel = String(connection.label || '').trim();
        const cleanLabel = connLabel ? model.name + ' (' + connLabel + ')' : model.name;
        return {
          name: model.name,
          rawName: model.name,
          source: connection.label,
          label: cleanLabel,
          protocol: connection.protocol,
          wire: connection.wire || '',
          cliModel: model.cli_model || '',
          connectionId: connection.id,
          sourceFilter: filterBucket,
          routeScope: model.route_scope || '',
          bareModel: model.bare_model || '',
          releaseDate: model.release_date || '',
        };
      }
    }
    return undefined;
  }

  function hasSelectableTrialModels(): boolean {
    return state.localModels.length > 0;
  }

  function resolveTrialSelectedModel(): string {
    if (state.trialSelectedModel && state.localModels.includes(state.trialSelectedModel)) {
      return state.trialSelectedModel;
    }
    const saved = readStorageItem(TRIAL_LAST_MODEL_KEY);
    if (saved && state.localModels.includes(saved)) {
      state.trialSelectedModel = saved;
      return saved;
    }
    const fallback = state.localModels[0] || '';
    state.trialSelectedModel = fallback;
    return fallback;
  }

  function activeTrialModelId(): string {
    if (state.debugTarget?.id && (state.testing || state.localModels.includes(state.debugTarget.id))) {
      return state.debugTarget.id;
    }
    return resolveTrialSelectedModel();
  }

  function trialPickerOptions(): HTMLButtonElement[] {
    return [...trialPickerResults.querySelectorAll<HTMLButtonElement>('.trial-model-option')];
  }

  function setTrialPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
    const options = trialPickerOptions();
    if (!options.length) {
      state.trialPickerActiveIndex = -1;
      trialPickerSearch.removeAttribute('aria-activedescendant');
      return;
    }
    const clamped = ((nextIndex % options.length) + options.length) % options.length;
    state.trialPickerActiveIndex = clamped;
    for (let i = 0; i < options.length; i++) {
      options[i].toggleAttribute('data-active', i === clamped);
    }
    const activeOption = options[clamped];
    trialPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
    if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
  }

  function sizeTrialPickerPanel(): void {
    if (trialPickerPanel.hidden) return;
    const drawerBottom = trialDrawer.getBoundingClientRect().bottom;
    const resultsTop = trialPickerResults.getBoundingClientRect().top;
    if (!drawerBottom || !resultsTop) return;
    const available = Math.floor(drawerBottom - resultsTop - 22);
    const maxHeight = Math.max(96, Math.min(336, available));
    trialPickerResults.style.maxHeight = maxHeight + 'px';
  }

  function refreshTrialPicker(preferSelected = false): void {
    if (trialPickerPanel.hidden) return;
    const previousActiveId = preferSelected
      ? ''
      : trialPickerOptions()[state.trialPickerActiveIndex]?.dataset.value || '';
    const rawQuery = trialPickerSearch.value.trim().toLowerCase();
    const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
    const selectedId = activeTrialModelId();
    const groups = new Map<string, TrialPickerItem[]>();
    for (const modelId of state.localModels) {
      if (!modelId) continue;
      const choice = choiceForModel(modelId);
      const rawName = choice?.rawName || choice?.name || modelId;
      const src = choice?.source || '可用模型';
      const badgeText = choice?.badgeText || '';
      const clientId = fallbackClientIdForModel(modelId, choice);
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
        const ca = choiceForModel(a.id);
        const cb = choiceForModel(b.id);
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
        const isSelected = model.id === selectedId;
        if (isSelected) selectedOptionIndex = optionSeq;
        if (previousActiveId && model.id === previousActiveId) preservedActiveIndex = optionSeq;
        const item = document.createElement('button');
        item.type = 'button';
        item.tabIndex = -1;
        item.className = 'trial-model-option';
        item.id = 'trial-model-opt-' + optionSeq;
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
    trialPickerResults.replaceChildren(content);
    sizeTrialPickerPanel();
    if (!optionSeq) {
      setTrialPickerActiveIndex(-1, false);
      return;
    }
    const targetIdx =
      preservedActiveIndex >= 0
        ? preservedActiveIndex
        : (preferSelected || !tokens.length) && selectedOptionIndex >= 0
          ? selectedOptionIndex
          : 0;
    setTrialPickerActiveIndex(targetIdx, preferSelected);
  }

  function openTrialPicker(opener: HTMLButtonElement): void {
    if (state.testing || !hasSelectableTrialModels()) return;
    if (actions.isTrialDetailsPopoverOpen()) {
      try {
        detailsPopover.hidePopover();
      } catch {
        // Ignore if already closed.
      }
    }
    if (!trialPickerPanel.hidden) {
      closeTrialPicker(true);
      return;
    }
    state.trialPickerOpener = opener;
    trialPickerSearch.value = '';
    trialPickerPanel.hidden = false;
    trialPickerTrigger.setAttribute('aria-expanded', 'true');
    trialDestinationTrigger.setAttribute('aria-expanded', 'true');
    refreshTrialPicker(true);
    trialPickerSearch.focus({ preventScroll: true });
  }

  function selectTrialModel(id: string): void {
    if (state.testing || !id) return;
    if (!state.localModels.includes(id)) return;
    state.trialSelectedModel = id;
    writeStorageItem(TRIAL_LAST_MODEL_KEY, id);
    state.debugTarget = { id, ...choiceForModel(id) };
    actions.updateTrialModel();
    closeTrialPicker(false);
    promptField.focus({ preventScroll: true });
  }

  function syncTrialPickerTrigger(
    id: string,
    choice: ModelChoice | Partial<ModelChoice> | undefined,
    hasAnyModel: boolean
  ): void {
    const disabled = state.testing || !hasAnyModel;
    trialPickerTrigger.disabled = disabled;
    trialDestinationTrigger.disabled = disabled;
    if (disabled) closeTrialPicker(false);
    if (!hasAnyModel) {
      trialPickerName.textContent = '暂无可用模型';
      trialPickerSource.textContent = '';
      trialPickerSource.hidden = true;
      trialPickerTrigger.title = '暂无可用模型';
      trialDestinationTrigger.title = '';
      return;
    }
    const shownName = choice?.rawName || choice?.name || id || '选择模型';
    const srcText = choice?.source || '';
    trialPickerName.textContent = shownName;
    trialPickerSource.textContent = srcText;
    trialPickerSource.hidden = !srcText;
    trialPickerTrigger.title = srcText ? shownName + ' ' + srcText : shownName;
    trialDestinationTrigger.title = disabled ? '' : '点击切换调试模型';
  }

  const trialModelLabel = trialModelBar.querySelector<HTMLLabelElement>(
    'label[for="trial-model-picker-trigger"]'
  );
  const preventTrialPickerBlurWhileOpen = (event: MouseEvent): void => {
    if (!trialPickerPanel.hidden) event.preventDefault();
  };
  trialPickerTrigger.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialModelLabel?.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialDestinationTrigger.addEventListener('mousedown', preventTrialPickerBlurWhileOpen);
  trialPickerTrigger.onclick = () => openTrialPicker(trialPickerTrigger);
  trialDestinationTrigger.onclick = () => openTrialPicker(trialDestinationTrigger);
  trialPickerSearch.oninput = () => refreshTrialPicker(false);
  trialPickerResults.onclick = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item || !item.dataset.value) return;
    selectTrialModel(item.dataset.value);
  };
  trialPickerResults.addEventListener('pointermove', (event: PointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLButtonElement>('.trial-model-option');
    if (!item) return;
    const idx = trialPickerOptions().indexOf(item);
    if (idx >= 0 && idx !== state.trialPickerActiveIndex) {
      setTrialPickerActiveIndex(idx, false);
    }
  });
  trialPickerPanel.addEventListener('keydown', (event: KeyboardEvent) => {
    if (trialPickerPanel.hidden || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setTrialPickerActiveIndex(state.trialPickerActiveIndex + 1, true);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setTrialPickerActiveIndex(
        state.trialPickerActiveIndex < 0 ? 0 : state.trialPickerActiveIndex - 1,
        true
      );
      return;
    }
    if (event.key === 'Home' && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
      event.preventDefault();
      setTrialPickerActiveIndex(0, true);
      return;
    }
    if (event.key === 'End' && (event.target !== trialPickerSearch || !trialPickerSearch.value)) {
      event.preventDefault();
      const opts = trialPickerOptions();
      if (opts.length) setTrialPickerActiveIndex(opts.length - 1, true);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      const opts = trialPickerOptions();
      const picked = opts[state.trialPickerActiveIndex] || opts[0];
      if (picked?.dataset.value) selectTrialModel(picked.dataset.value);
    }
  });
  trialDrawer.addEventListener('pointerdown', (event: PointerEvent) => {
    if (trialPickerPanel.hidden) return;
    const target = event.target instanceof Node ? event.target : null;
    if (!target) return;
    if (trialModelBar.contains(target) || trialDestinationTrigger.contains(target)) return;
    closeTrialPicker(false);
  });
  trialPickerWrap.addEventListener('focusout', (event: FocusEvent) => {
    if (trialPickerPanel.hidden) return;
    const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (next && !trialModelBar.contains(next) && !trialDestinationTrigger.contains(next)) {
      closeTrialPicker(false);
    }
  });

  function rebuildLocalModels(): void {
    state.localModels = state.rawLocalModels.filter((id) => {
      if (!id) return false;
      const choice = choiceForModel(id);
      return !isNonChatUtilityModel(id) && !isNonChatUtilityModel(choice?.rawName || '');
    });
  }

  function syncLocalCatalog(
    models: string[],
    aliases: Record<string, string> = {},
    opts: { scopedRoutePrefixes?: boolean } = {}
  ): void {
    state.rawLocalModels = Array.isArray(models) ? models.filter(Boolean) : [];
    rebuildLocalModels();
    state.localAliases = aliases && typeof aliases === 'object' ? aliases : {};
    if (typeof opts?.scopedRoutePrefixes === 'boolean') {
      state.scopedRoutePrefixes = opts.scopedRoutePrefixes;
    }
    actions.updateTrialModel();
    if (clientConnectDrawer.open) {
      actions.renderClientConnectDrawer();
    }
  }

  actions.closeTrialPicker = closeTrialPicker;
  actions.fallbackClientIdForModel = fallbackClientIdForModel;
  actions.choiceForModel = choiceForModel;
  actions.hasSelectableTrialModels = hasSelectableTrialModels;
  actions.resolveTrialSelectedModel = resolveTrialSelectedModel;
  actions.activeTrialModelId = activeTrialModelId;
  actions.sizeTrialPickerPanel = sizeTrialPickerPanel;
  actions.refreshTrialPicker = refreshTrialPicker;
  actions.openTrialPicker = openTrialPicker;
  actions.selectTrialModel = selectTrialModel;
  actions.syncTrialPickerTrigger = syncTrialPickerTrigger;
  actions.rebuildLocalModels = rebuildLocalModels;
  actions.syncLocalCatalog = syncLocalCatalog;
}
