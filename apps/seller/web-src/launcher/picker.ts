import type {
    AccountStats,
    LauncherContext,
    LauncherPickerGroup,
    LauncherPickerItem,
    ModelOptionLike,
    PooledModelOption,
} from './types';
import {
    AUTO_MODEL_SENTINEL,
    STORAGE_MODEL_PREFIX,
    isCatConn,
    readStorage,
} from './utils';
import {
    buildModelGroups,
    findSelectedCatPaidRate,
} from './models';

export function registerPicker(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function renderModelHintLine(stats: AccountStats, _pooledItems: PooledModelOption[]): void {
        dom.modelHint.replaceChildren();
        const manageLink = document.createElement('button');
        manageLink.type = 'button';
        manageLink.className = 'launcher-pool-link';
        manageLink.textContent = '管理来源 ›';
        manageLink.addEventListener('click', () => {
            actions.openModelConfig(false);
        });

        let warnTone: 'warn' | 'error' | null = null;
        let warnText = '';
        if (!state.latestSnapshot || stats.total === 0) {
            warnTone = 'warn';
            warnText = '未配置模型';
        } else if (state.stalePaidFallback) {
            warnTone = 'warn';
            warnText = '原模型离线';
        } else if (stats.enabled === 0) {
            warnTone = 'warn';
            warnText = '来源已停用';
        } else if (stats.healthy === 0 && stats.authFailed > 0 && stats.cooling === 0) {
            warnTone = 'error';
            warnText = '需重新授权';
        } else if (stats.healthy === 0 && stats.issues > 0) {
            warnTone = 'warn';
            warnText = '来源离线';
        } else if (stats.issues > 0) {
            warnTone = 'warn';
            warnText = stats.issues + ' 个异常';
        }

        if (warnTone && warnText) {
            const badge = document.createElement('span');
            badge.className = 'launcher-pool-badge';
            badge.dataset.tone = warnTone;
            badge.textContent = warnText;
            dom.modelHint.append(badge);
        }

        const paidRate = !state.stalePaidFallback
            ? findSelectedCatPaidRate(state.latestSnapshot, state.activeTool, dom.modelSelect.value)
            : '';
        if (paidRate) {
            const rateEl = document.createElement('span');
            rateEl.className = 'launcher-rate-pill';
            rateEl.textContent = paidRate;
            rateEl.title = 'CAT 平台按量计费单价（输入 / 输出 每百万 Token）';
            dom.modelHint.append(rateEl);
        }

        dom.modelHint.append(manageLink);
    }

    function syncEmptyCatShortcut(showEmpty: boolean): void {
        if (!dom.emptyCatBtn) return;
        if (!showEmpty) {
            dom.emptyCatBtn.hidden = true;
            return;
        }
        const hasCatConn = (state.latestSnapshot?.connections || []).some(isCatConn);
        const catBound = Boolean(state.callbacks.hasCatBuyerKey?.()) || hasCatConn;
        dom.emptyCatBtn.hidden = state.hasAnyToolAccount
            || catBound
            || typeof state.callbacks.openCatKeySettings !== 'function';
    }

    function modelPickerOptions(): HTMLButtonElement[] {
        if (!dom.modelPickerResults) return [];
        return [...dom.modelPickerResults.querySelectorAll<HTMLButtonElement>('.launcher-model-option')];
    }

    function setModelPickerActiveIndex(nextIndex: number, scrollIntoView = true): void {
        if (!dom.modelPickerSearch) return;
        const options = modelPickerOptions();
        if (!options.length) {
            state.modelPickerActiveIndex = -1;
            dom.modelPickerSearch.removeAttribute('aria-activedescendant');
            return;
        }
        const clamped = ((nextIndex % options.length) + options.length) % options.length;
        state.modelPickerActiveIndex = clamped;
        for (let i = 0; i < options.length; i++) {
            options[i].toggleAttribute('data-active', i === clamped);
        }
        const activeOption = options[clamped];
        dom.modelPickerSearch.setAttribute('aria-activedescendant', activeOption.id);
        if (scrollIntoView) activeOption.scrollIntoView({ block: 'nearest' });
    }

    function sizeModelPickerPanel(): void {
        if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerResults || dom.modelPickerPanel.hidden) return;
        const triggerRect = dom.modelPickerTrigger.getBoundingClientRect();
        const viewportH = window.innerHeight || document.documentElement.clientHeight || 0;
        if (!viewportH || (!triggerRect.top && !triggerRect.bottom)) return;
        const spaceBelow = Math.floor(viewportH - triggerRect.bottom - 16);
        const spaceAbove = Math.floor(triggerRect.top - 16);
        const openAbove = spaceBelow < 200 && spaceAbove > spaceBelow;
        dom.modelPickerPanel.dataset.placement = openAbove ? 'top' : 'bottom';
        const availableSpace = openAbove ? spaceAbove : spaceBelow;
        const chromeHeight = 56;
        const maxHeight = Math.max(96, Math.min(420, availableSpace - chromeHeight));
        dom.modelPickerResults.style.maxHeight = maxHeight + 'px';
    }

    function closeModelPicker(restoreFocus = false): void {
        if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerResults || !dom.modelPickerSearch) return;
        const wasOpen = !dom.modelPickerPanel.hidden;
        dom.modelPickerPanel.hidden = true;
        delete dom.modelPickerPanel.dataset.placement;
        dom.modelPickerResults.style.maxHeight = '';
        dom.modelPickerTrigger.setAttribute('aria-expanded', 'false');
        dom.modelPickerSearch.removeAttribute('aria-activedescendant');
        state.modelPickerActiveIndex = -1;
        if (wasOpen && restoreFocus && !dom.modelPickerTrigger.disabled) {
            dom.modelPickerTrigger.focus({ preventScroll: true });
        }
    }

    function syncModelPickerTrigger(): void {
        if (!dom.modelPickerTrigger || !dom.modelPickerTriggerName || !dom.modelPickerTriggerSource) return;
        const currentVal = dom.modelSelect.value;
        if (state.stalePaidFallback && !currentVal) {
            dom.modelPickerTriggerName.textContent = '原模型已离线，请重新选择';
            dom.modelPickerTriggerName.dataset.auto = 'true';
            dom.modelPickerTriggerSource.textContent = '';
            dom.modelPickerTriggerSource.hidden = true;
            delete dom.modelPickerTriggerSource.dataset.tone;
            dom.modelPickerTrigger.dataset.stale = 'true';
            dom.modelPickerTrigger.title = '原模型已离线，请重新选择';
            return;
        }
        delete dom.modelPickerTrigger.dataset.stale;
        const item = state.pickerItemsByValue.get(currentVal);
        if (item) {
            dom.modelPickerTriggerName.textContent = item.displayName;
            if (item.isAuto) {
                dom.modelPickerTriggerName.dataset.auto = 'true';
            } else {
                delete dom.modelPickerTriggerName.dataset.auto;
            }
            if (item.sourceBadge) {
                dom.modelPickerTriggerSource.textContent = item.sourceBadge;
                dom.modelPickerTriggerSource.hidden = false;
                if (item.badgeTone) dom.modelPickerTriggerSource.dataset.tone = item.badgeTone;
                else delete dom.modelPickerTriggerSource.dataset.tone;
                dom.modelPickerTrigger.title = item.displayName + ' ' + item.sourceBadge;
            } else {
                dom.modelPickerTriggerSource.textContent = '';
                dom.modelPickerTriggerSource.hidden = true;
                delete dom.modelPickerTriggerSource.dataset.tone;
                dom.modelPickerTrigger.title = item.displayName;
            }
            return;
        }
        const autoLabel = '自动（使用 ' + actions.toolLabel() + ' 默认模型）';
        dom.modelPickerTriggerName.textContent = currentVal || autoLabel;
        if (!currentVal) dom.modelPickerTriggerName.dataset.auto = 'true';
        else delete dom.modelPickerTriggerName.dataset.auto;
        dom.modelPickerTriggerSource.textContent = '';
        dom.modelPickerTriggerSource.hidden = true;
        delete dom.modelPickerTriggerSource.dataset.tone;
        dom.modelPickerTrigger.title = currentVal || autoLabel;
    }

    function renderModelPickerOption(
        item: LauncherPickerItem,
        optionSeq: number,
        isSelected: boolean
    ): HTMLButtonElement {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.tabIndex = -1;
        btn.className = 'launcher-model-option';
        btn.id = 'launcher-model-opt-' + optionSeq;
        btn.setAttribute('role', 'option');
        btn.dataset.value = item.value;
        if (item.isAuto) btn.dataset.auto = 'true';
        btn.setAttribute('aria-selected', String(isSelected));

        const nameEl = document.createElement('span');
        nameEl.className = 'launcher-model-option-name';
        if (item.isAuto) nameEl.dataset.auto = 'true';
        nameEl.textContent = item.displayName;

        const metaEl = document.createElement('span');
        metaEl.className = 'launcher-model-option-meta';
        if (item.sourceBadge) {
            const badgeEl = document.createElement('span');
            badgeEl.className = 'launcher-model-badge';
            if (item.badgeTone) badgeEl.dataset.tone = item.badgeTone;
            badgeEl.textContent = item.sourceBadge;
            metaEl.append(badgeEl);
        }
        const checkEl = document.createElement('span');
        checkEl.className = 'launcher-model-check';
        checkEl.setAttribute('aria-hidden', 'true');
        if (isSelected) checkEl.textContent = '✓';
        metaEl.append(checkEl);

        btn.append(nameEl, metaEl);
        return btn;
    }

    function refreshModelPicker(preferSelected = false): void {
        if (!dom.modelPickerPanel || !dom.modelPickerSearch || !dom.modelPickerResults || dom.modelPickerPanel.hidden) return;
        const prevActiveBtn = preferSelected ? null : (modelPickerOptions()[state.modelPickerActiveIndex] ?? null);
        const hasPrevActive = Boolean(prevActiveBtn && prevActiveBtn.dataset.value !== undefined);
        const prevActiveVal = hasPrevActive ? (prevActiveBtn?.dataset.value ?? '') : '';
        const rawQuery = dom.modelPickerSearch.value.trim().toLowerCase();
        const tokens = rawQuery ? rawQuery.split(/\s+/).filter(Boolean) : [];
        const selectedVal = state.stalePaidFallback && !dom.modelSelect.value ? null : dom.modelSelect.value;

        const matchesTokens = (item: LauncherPickerItem): boolean => {
            if (!tokens.length) return true;
            const haystack = [
                item.displayName,
                item.value,
                item.sourceBadge,
                item.groupLabel,
                item.searchExtra || '',
            ]
                .filter(Boolean)
                .join(' ')
                .toLowerCase();
            return tokens.every(token => haystack.includes(token));
        };

        const content = document.createDocumentFragment();
        let optionSeq = 0;
        let selectedOptionIndex = -1;
        let preservedActiveIndex = -1;

        if (state.pickerAutoItem && matchesTokens(state.pickerAutoItem)) {
            const isSelected = selectedVal === '';
            if (isSelected) selectedOptionIndex = optionSeq;
            if (hasPrevActive && prevActiveVal === '') preservedActiveIndex = optionSeq;
            const autoWrap = document.createElement('div');
            autoWrap.className = 'launcher-model-group launcher-model-group-auto';
            autoWrap.append(renderModelPickerOption(state.pickerAutoItem, optionSeq, isSelected));
            optionSeq += 1;
            content.append(autoWrap);
        }

        for (const groupSpec of state.pickerGroups) {
            const matched = groupSpec.items.filter(matchesTokens);
            if (!matched.length) continue;
            const groupEl = document.createElement('div');
            groupEl.className = 'launcher-model-group';
            groupEl.setAttribute('role', 'group');
            groupEl.setAttribute('aria-label', groupSpec.label);

            const head = document.createElement('div');
            head.className = 'launcher-model-group-head';
            const title = document.createElement('span');
            title.textContent = groupSpec.label;
            const count = document.createElement('span');
            count.className = 'launcher-model-group-count';
            count.textContent = String(matched.length);
            head.append(title, count);
            groupEl.append(head);

            for (const item of matched) {
                const isSelected = selectedVal === item.value;
                if (isSelected) selectedOptionIndex = optionSeq;
                if (hasPrevActive && prevActiveVal === item.value) preservedActiveIndex = optionSeq;
                groupEl.append(renderModelPickerOption(item, optionSeq, isSelected));
                optionSeq += 1;
            }
            content.append(groupEl);
        }

        if (!optionSeq) {
            const empty = document.createElement('p');
            empty.className = 'launcher-model-empty';
            empty.textContent = '未找到匹配的模型';
            content.append(empty);
        }

        dom.modelPickerResults.replaceChildren(content);
        sizeModelPickerPanel();
        if (!optionSeq) {
            setModelPickerActiveIndex(-1, false);
            return;
        }
        const targetIdx = preservedActiveIndex >= 0
            ? preservedActiveIndex
            : ((preferSelected || !tokens.length) && selectedOptionIndex >= 0
                ? selectedOptionIndex
                : 0);
        setModelPickerActiveIndex(targetIdx, preferSelected);
    }

    function openModelPicker(): void {
        if (!dom.modelPickerPanel || !dom.modelPickerTrigger || !dom.modelPickerSearch || dom.modelPickerTrigger.disabled) return;
        if (!dom.modelPickerPanel.hidden) {
            closeModelPicker(true);
            return;
        }
        dom.modelPickerSearch.value = '';
        dom.modelPickerPanel.hidden = false;
        dom.modelPickerTrigger.setAttribute('aria-expanded', 'true');
        refreshModelPicker(true);
        dom.modelPickerSearch.focus({ preventScroll: true });
    }

    function handleModelSelectionChanged(): void {
        if (dom.modelSelect.value.trim()) {
            state.stalePaidFallback = false;
            const staleOpt = dom.modelSelect.querySelector('option[data-stale-placeholder="true"]');
            if (staleOpt) staleOpt.remove();
        }
        syncModelPickerTrigger();
        renderModelHintLine(state.latestAccountStats, state.latestPooledItems);
        state.userPickedModelTools.add(state.activeTool);
        const persistedVal = dom.modelSelect.value || (state.allowEmptyAutoModel ? AUTO_MODEL_SENTINEL : '');
        actions.persistLauncherPrefs({
            tool: state.activeTool,
            model: persistedVal,
            last_tool: state.activeTool,
        });
        actions.invalidatePlan();
        if (actions.isRemoteTarget() || dom.projectDirInput.value.trim()) void actions.refreshPreview();
    }

    function selectModelPickerValue(nextVal: string): void {
        dom.modelSelect.value = nextVal;
        handleModelSelectionChanged();
        closeModelPicker(true);
    }

    function syncModelsForTool(force = false): void {
        const {
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
            legacyIdMap,
        } = buildModelGroups(state.latestSnapshot, state.activeTool);
        state.latestAccountStats = stats;
        state.latestPooledItems = pooledItems;
        state.hasAnyToolAccount = stats.total > 0;
        state.hasUsableAccount = stats.enabled > 0;

        const nextSignature = JSON.stringify([
            state.activeTool,
            stats,
            pooledItems,
            catSelfFreeItems,
            catPaidItems,
            pinnedItems,
        ]);
        if (!force && nextSignature === state.modelSignature) {
            syncEmptyCatShortcut(Boolean(state.latestSnapshot) && !state.hasUsableAccount);
            syncModelPickerTrigger();
            renderModelHintLine(stats, pooledItems);
            actions.updateActionButtons();
            return;
        }
        state.modelSignature = nextSignature;

        const storageKey = STORAGE_MODEL_PREFIX + state.activeTool;
        const previous = force ? null : dom.modelSelect.value;
        const saved = state.rememberedModels[state.activeTool] || readStorage(storageKey);
        const hadPriorSelection = Boolean(previous) || Boolean(saved);
        const allValues = new Set<string>();
        const hasCatModels = catSelfFreeItems.length > 0 || catPaidItems.length > 0;
        const includeAuto = pooledItems.length > 0 || !hasCatModels;
        state.allowEmptyAutoModel = includeAuto;
        state.stalePaidFallback = false;

        const makeModelOption = (item: ModelOptionLike): HTMLOptionElement => {
            const opt = new Option(item.label, item.value);
            if (item.routeMeta) {
                opt.dataset.routeKind = item.routeMeta.routeKind || 'local';
                opt.dataset.scopePrefix = item.routeMeta.scopePrefix || '';
                opt.dataset.bareModel = item.routeMeta.bareModel || item.value;
                if (item.routeMeta.autoModel) opt.dataset.autoModel = item.routeMeta.autoModel;
                opt.dataset.pinned = item.routeMeta.pinned ? '1' : '0';
            }
            return opt;
        };

        const nextPickerGroups: LauncherPickerGroup[] = [];
        const nextItemsByValue = new Map<string, LauncherPickerItem>();
        const autoLabel = '自动（使用 ' + actions.toolLabel() + ' 默认模型）';

        const fragment = document.createDocumentFragment();
        if (includeAuto) {
            allValues.add('');
            fragment.append(new Option(autoLabel, ''));
            const autoItem: LauncherPickerItem = {
                value: '',
                displayName: autoLabel,
                sourceBadge: '',
                groupLabel: '',
                searchExtra: '自动 auto default ' + actions.toolLabel(),
                isAuto: true,
            };
            state.pickerAutoItem = autoItem;
            nextItemsByValue.set('', autoItem);
        } else {
            state.pickerAutoItem = null;
        }

        if (pooledItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = pooledItems.some(i => i.count > 1)
                ? '本机（自动切换）'
                : '本机';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of pooledItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (catSelfFreeItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '云端自用';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of catSelfFreeItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    badgeTone: item.badgeTone,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (catPaidItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '云端计费';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of catPaidItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    badgeTone: item.badgeTone,
                    groupLabel,
                    searchExtra: item.searchExtra,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        if (pinnedItems.length) {
            const group = document.createElement('optgroup');
            const groupLabel = '指定账号';
            group.label = groupLabel;
            const pickerItems: LauncherPickerItem[] = [];
            for (const item of pinnedItems) {
                allValues.add(item.value);
                group.append(makeModelOption(item));
                const pickerItem: LauncherPickerItem = {
                    value: item.value,
                    displayName: item.displayName,
                    sourceBadge: item.sourceBadge,
                    groupLabel,
                    searchExtra: '指定账号 pin ' + item.sourceBadge,
                };
                pickerItems.push(pickerItem);
                nextItemsByValue.set(item.value, pickerItem);
            }
            nextPickerGroups.push({ label: groupLabel, items: pickerItems });
            fragment.append(group);
        }

        state.pickerGroups = nextPickerGroups;
        state.pickerItemsByValue = nextItemsByValue;
        dom.modelSelect.replaceChildren(fragment);

        const firstHealthyPooled = pooledItems.find(item => item.hasHealthy);
        const firstHealthyCatSelfFree = catSelfFreeItems.find(item => item.hasHealthy) || catSelfFreeItems[0];
        const firstFallbackPooled = pooledItems.find(item => item.hasNonAuthFailed) || pooledItems[0];
        const migratedPrevious = previous && !allValues.has(previous)
            ? (legacyIdMap.get(previous) || previous)
            : previous;
        const migratedSaved = saved && saved !== AUTO_MODEL_SENTINEL && !allValues.has(saved)
            ? (legacyIdMap.get(saved) || saved)
            : saved;
        if (migratedPrevious && allValues.has(migratedPrevious)) {
            dom.modelSelect.value = migratedPrevious;
            if (migratedPrevious !== previous) {
                actions.persistLauncherPrefs({ tool: state.activeTool, model: migratedPrevious });
            }
        } else if (saved === AUTO_MODEL_SENTINEL && includeAuto && allValues.has('')) {
            dom.modelSelect.value = '';
        } else if (migratedSaved && migratedSaved !== AUTO_MODEL_SENTINEL && allValues.has(migratedSaved)) {
            dom.modelSelect.value = migratedSaved;
            if (migratedSaved !== saved) {
                actions.persistLauncherPrefs({ tool: state.activeTool, model: migratedSaved });
            }
        } else if (firstHealthyPooled) {
            dom.modelSelect.value = firstHealthyPooled.value;
        } else if (firstHealthyCatSelfFree) {
            dom.modelSelect.value = firstHealthyCatSelfFree.value;
        } else if (firstFallbackPooled) {
            dom.modelSelect.value = firstFallbackPooled.value;
        } else if (pinnedItems.length) {
            dom.modelSelect.value = pinnedItems[0].value;
        } else if (catPaidItems.length) {
            if (hadPriorSelection) {
                const placeholder = new Option('原模型已离线，请重新选择', '');
                placeholder.disabled = true;
                placeholder.dataset.stalePlaceholder = 'true';
                dom.modelSelect.insertBefore(placeholder, dom.modelSelect.firstChild);
                dom.modelSelect.value = '';
                state.stalePaidFallback = true;
            } else {
                const firstHealthyCatPaid = catPaidItems.find(item => item.hasHealthy) || catPaidItems[0];
                if (firstHealthyCatPaid) {
                    dom.modelSelect.value = firstHealthyCatPaid.value;
                }
            }
        } else {
            dom.modelSelect.value = '';
        }

        const showEmpty = Boolean(state.latestSnapshot) && !state.hasUsableAccount;
        dom.emptyCta.hidden = !showEmpty;
        if (showEmpty) {
            if (state.hasAnyToolAccount) {
                dom.emptyText.textContent = actions.toolLabel() + ' 的来源已停用或暂停，启用后即可启动';
                dom.emptyBtn.textContent = '启用来源 →';
            } else if (state.activeTool === 'claude') {
                dom.emptyText.textContent = '暂无可用于 Claude Code 的模型';
                dom.emptyBtn.textContent = '添加来源 →';
            } else if (state.activeTool === 'codex') {
                dom.emptyText.textContent = '暂无可用于 Codex 的模型';
                dom.emptyBtn.textContent = '添加来源 →';
            } else {
                dom.emptyText.textContent = '暂无可用于 Antigravity 的模型';
                dom.emptyBtn.textContent = '添加来源 →';
            }
        }
        syncEmptyCatShortcut(showEmpty);
        syncModelPickerTrigger();
        if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) {
            refreshModelPicker(false);
        }
        renderModelHintLine(stats, pooledItems);
        actions.updateActionButtons();

        if (actions.isRemoteTarget()) {
            void actions.refreshPreview({ preserveValid: true });
        } else if (dom.projectDirInput.value.trim()) {
            if (!state.lastValidPlan && !state.previewLoading) {
                void actions.refreshPreview({ preserveValid: true });
            } else if (state.lastPreviewPayloadKey !== actions.currentPreviewKey()) {
                actions.schedulePreview(60, { preserveValid: true });
            }
        }
    }

    dom.modelSelect.addEventListener('change', () => {
        handleModelSelectionChanged();
    });

    const preventModelPickerBlurWhileOpen = (event: MouseEvent): void => {
        if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) event.preventDefault();
    };
    dom.modelPickerTrigger?.addEventListener('mousedown', preventModelPickerBlurWhileOpen);
    dom.modelLabel?.addEventListener('mousedown', preventModelPickerBlurWhileOpen);
    dom.modelPickerTrigger?.addEventListener('click', () => openModelPicker());
    dom.modelPickerSearch?.addEventListener('input', () => refreshModelPicker(false));
    dom.modelPickerResults?.addEventListener('click', (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item || item.dataset.value === undefined) return;
        selectModelPickerValue(item.dataset.value);
    });
    dom.modelPickerResults?.addEventListener('pointermove', (event: PointerEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        const item = target?.closest<HTMLButtonElement>('.launcher-model-option');
        if (!item) return;
        const idx = modelPickerOptions().indexOf(item);
        if (idx >= 0 && idx !== state.modelPickerActiveIndex) {
            setModelPickerActiveIndex(idx, false);
        }
    });
    dom.modelPickerPanel?.addEventListener('keydown', (event: KeyboardEvent) => {
        if (dom.modelPickerPanel!.hidden || event.isComposing || event.keyCode === 229) return;
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setModelPickerActiveIndex(state.modelPickerActiveIndex + 1, true);
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setModelPickerActiveIndex(
                state.modelPickerActiveIndex < 0 ? 0 : state.modelPickerActiveIndex - 1,
                true
            );
            return;
        }
        if (event.key === 'Home' && (event.target !== dom.modelPickerSearch || !dom.modelPickerSearch?.value)) {
            event.preventDefault();
            setModelPickerActiveIndex(0, true);
            return;
        }
        if (event.key === 'End' && (event.target !== dom.modelPickerSearch || !dom.modelPickerSearch?.value)) {
            event.preventDefault();
            const opts = modelPickerOptions();
            if (opts.length) setModelPickerActiveIndex(opts.length - 1, true);
            return;
        }
        if (event.key === 'Enter') {
            event.preventDefault();
            const opts = modelPickerOptions();
            const picked = opts[state.modelPickerActiveIndex] || opts[0];
            if (picked && picked.dataset.value !== undefined) {
                selectModelPickerValue(picked.dataset.value);
            }
            return;
        }
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeModelPicker(true);
        }
    });
    document.addEventListener('keydown', (event: KeyboardEvent) => {
        if (event.isComposing || event.keyCode === 229) return;
        if (event.key === 'Escape' && dom.modelPickerPanel && !dom.modelPickerPanel.hidden) {
            event.preventDefault();
            event.stopPropagation();
            closeModelPicker(true);
        }
    });
    document.addEventListener('pointerdown', (event: PointerEvent) => {
        if (!dom.modelPickerPanel || dom.modelPickerPanel.hidden) return;
        const target = event.target instanceof Node ? event.target : null;
        if (!target) return;
        if (dom.modelPickerWrap?.contains(target) || dom.modelLabel?.contains(target)) return;
        closeModelPicker(false);
    });
    dom.modelPickerWrap?.addEventListener('focusout', (event: FocusEvent) => {
        if (!dom.modelPickerPanel || dom.modelPickerPanel.hidden) return;
        const next = event.relatedTarget instanceof Node ? event.relatedTarget : null;
        if (next && !dom.modelPickerWrap!.contains(next) && !dom.modelLabel?.contains(next)) {
            closeModelPicker(false);
        }
    });
    window.addEventListener('resize', () => {
        if (dom.modelPickerPanel && !dom.modelPickerPanel.hidden) sizeModelPickerPanel();
    });

    actions.renderModelHintLine = renderModelHintLine;
    actions.syncEmptyCatShortcut = syncEmptyCatShortcut;
    actions.closeModelPicker = closeModelPicker;
    actions.syncModelPickerTrigger = syncModelPickerTrigger;
    actions.handleModelSelectionChanged = handleModelSelectionChanged;
    actions.syncModelsForTool = syncModelsForTool;
}
