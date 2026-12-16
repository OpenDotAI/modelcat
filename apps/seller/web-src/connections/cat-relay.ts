// Drawer CAT relay status/regions, egress mode, network policy form fields, and CAT key mode.

import type {
  CatRelayConfig,
  CatRelayRegionsResponse,
  ConnectionsContext,
  EgressMode,
  NetworkPolicy,
} from './types';
import {
  CAT_RELAY_REGIONS_TTL_MS,
  DEFAULT_CAT_GATEWAY_URL,
  EGRESS_MODE_DESCRIPTIONS,
  formatCatRegion,
  formatHost,
  getErrorMessage,
  isEgressMode,
  normalizeProxyUrl,
} from './helpers';

export function registerCatRelay(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    wizard,
    formError,
    catKeyModeSegmented,
    networkPolicyBox,
    policyCompactBar,
    policyCompactSummary,
    policyCompactToggle,
    policyCardBody,
    policyCollapseBtn,
    egressSegmented,
    egressModeDesc,
    egressModeSelect,
    catRelayFields,
    drawerCatStatusBar,
    drawerCatStatusText,
    drawerCatStatusBadge,
    drawerCatQuickToggle,
    drawerCatRefreshBtn,
    drawerCatOpenSettingsBtn,
    drawerCatQuickConfig,
    drawerCatQuickGateway,
    drawerCatQuickKey,
    drawerCatQuickKeyToggle,
    drawerCatQuickSave,
    drawerCatQuickFeedback,
    catRegionSelect,
    catRegionHint,
    proxyUrlField,
    proxyUrlInput,
    strictLockRow,
    strictLockInput,
    ipProbeInput,
    policyAdvancedDetails,
  } = dom;

  function isCatRelayCacheFresh(): boolean {
    return (
      state.catRelayLoaded &&
      Boolean(state.catRelayRegions?.ok) &&
      state.catRelayLoadedAt > 0 &&
      Date.now() - state.catRelayLoadedAt < CAT_RELAY_REGIONS_TTL_MS
    );
  }

  function syncPolicyCompactState(): void {
    if (!policyCompactBar || !policyCardBody || !networkPolicyBox) return;
    const mode = egressModeSelect.value;
    const selectedRegionId = catRegionSelect.value.trim().toLowerCase();
    const regionLabel = selectedRegionId ? formatCatRegion(selectedRegionId) : '';
    const baseEligible =
      !state.editing &&
      !networkPolicyBox.hidden &&
      mode === 'cat_relay' &&
      Boolean(state.catRelayConfig?.ready) &&
      !state.drawerCatQuickOpen;
    const hasResolvedRegion = Boolean(state.catRelayRegions?.ok) && Boolean(selectedRegionId);
    const canCollapse = baseEligible && (hasResolvedRegion || state.catRelayLoading);
    if (policyCompactSummary) {
      if (hasResolvedRegion) {
        policyCompactSummary.textContent =
          '网络出口：固定出口' + (regionLabel ? '（' + regionLabel + '）' : '');
      } else if (state.catRelayLoading) {
        policyCompactSummary.textContent = '网络出口：固定出口（正在读取区域…）';
      } else {
        policyCompactSummary.textContent =
          '网络出口：固定出口' + (regionLabel ? '（' + regionLabel + '）' : '');
      }
    }
    const collapsed = canCollapse && !state.policyUserExpanded;
    policyCompactBar.hidden = !collapsed;
    policyCardBody.hidden = collapsed;
    if (policyCompactToggle) policyCompactToggle.setAttribute('aria-expanded', String(!collapsed));
    if (policyCollapseBtn) policyCollapseBtn.hidden = !canCollapse;
    if (collapsed) networkPolicyBox.dataset.compact = 'true';
    else delete networkPolicyBox.dataset.compact;
  }

  policyCompactToggle?.addEventListener('click', () => {
    state.policyUserExpanded = true;
    syncPolicyCompactState();
  });
  policyCollapseBtn?.addEventListener('click', () => {
    state.policyUserExpanded = false;
    syncPolicyCompactState();
  });

  function defaultEgressModeForOAuthAccount(): EgressMode {
    return state.catRelayConfig?.ready ? 'cat_relay' : 'inherit_workspace';
  }

  async function prefetchCatRelayReady(upgradeAddForm = false): Promise<void> {
    if (!state.api) return;
    if (upgradeAddForm) state.catRelayUpgradeOnPrefetch = true;
    if (state.catRelayPrefetchPromise) return state.catRelayPrefetchPromise;

    const runPrefetch = (async () => {
      const startSeq = state.catRelayLoadSeq;
      try {
        const cfg = await state.api!<CatRelayConfig>('/api/cat-relay/config');
        if (startSeq !== state.catRelayLoadSeq) return;
        state.catRelayConfig = cfg;
        state.catRelayPrefetched = true;
        const wantUpgrade = upgradeAddForm || state.catRelayUpgradeOnPrefetch;
        state.catRelayUpgradeOnPrefetch = false;
        const shouldUpgrade =
          wantUpgrade &&
          !state.editing &&
          wizard.open &&
          (state.drawerCategory === 'agy' ||
            state.drawerCategory === 'codex' ||
            state.drawerCategory === 'claude') &&
          !state.egressModeUserTouched &&
          Boolean(cfg?.ready) &&
          egressModeSelect.value === 'inherit_workspace';

        if (cfg?.ready) {
          const hasValidCache = state.catRelayLoaded && Boolean(state.catRelayRegions?.ok);
          if (isCatRelayCacheFresh()) {
            if (shouldUpgrade) {
              setEgressMode('cat_relay');
            } else if (wizard.open && egressModeSelect.value === 'cat_relay') {
              renderDrawerCatStatusAndRegions();
            }
            return;
          }

          const seq = ++state.catRelayLoadSeq;
          const silentPrefetch = hasValidCache;
          if (!silentPrefetch) {
            state.catRelayLoading = true;
          }
          if (shouldUpgrade) {
            setEgressMode('cat_relay');
          } else if (wizard.open && egressModeSelect.value === 'cat_relay') {
            renderDrawerCatStatusAndRegions();
          }

          try {
            const res = await state.api!<CatRelayRegionsResponse>('/api/cat-relay/regions');
            if (seq !== state.catRelayLoadSeq) return;
            state.catRelayRegions = res;
            state.catRelayLoaded = true;
            state.catRelayLoadedAt = Date.now();
          } catch (error) {
            if (seq !== state.catRelayLoadSeq) return;
            if (!silentPrefetch) {
              state.catRelayRegions = {
                ok: false,
                configured: Boolean(state.catRelayConfig?.ready),
                regions: [],
                error: getErrorMessage(error),
              };
            }
          } finally {
            if (seq === state.catRelayLoadSeq) {
              if (!silentPrefetch) {
                state.catRelayLoading = false;
              }
              if (wizard.open && egressModeSelect.value === 'cat_relay') {
                renderDrawerCatStatusAndRegions();
              }
            }
          }
        } else {
          const seq = ++state.catRelayLoadSeq;
          state.catRelayRegions = {
            ok: false,
            configured: false,
            regions: [],
            error: '尚未配置全局 CAT 凭据',
          };
          state.catRelayLoaded = true;
          state.catRelayLoadedAt = Date.now();
          if (seq === state.catRelayLoadSeq && wizard.open && egressModeSelect.value === 'cat_relay') {
            renderDrawerCatStatusAndRegions();
          }
        }
      } catch {
        // Silent best-effort prefetch; inherit_workspace stays safe default.
      }
    })();

    state.catRelayPrefetchPromise = runPrefetch;
    try {
      await runPrefetch;
    } finally {
      if (state.catRelayPrefetchPromise === runPrefetch) {
        state.catRelayPrefetchPromise = null;
      }
    }
  }

  function setDrawerCatQuickFeedback(text: string, tone = ''): void {
    if (!drawerCatQuickFeedback) return;
    drawerCatQuickFeedback.textContent = text || '';
    if (tone) drawerCatQuickFeedback.dataset.tone = tone;
    else drawerCatQuickFeedback.removeAttribute('data-tone');
  }

  function syncDrawerCatQuickKeyToggle(): void {
    if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
    const hasValue = drawerCatQuickKey.value.length > 0;
    if (!hasValue && drawerCatQuickKey.type !== 'password') {
      showDrawerCatQuickKey(false);
    }
    drawerCatQuickKeyToggle.hidden = !hasValue;
    drawerCatQuickKeyToggle.disabled = drawerCatQuickKey.disabled || !hasValue;
  }

  function showDrawerCatQuickKey(visible: boolean): void {
    if (!drawerCatQuickKey || !drawerCatQuickKeyToggle) return;
    const effective = Boolean(visible) && drawerCatQuickKey.value.length > 0;
    drawerCatQuickKey.type = effective ? 'text' : 'password';
    const label = effective ? '隐藏 CAT API Key' : '显示 CAT API Key';
    drawerCatQuickKeyToggle.title = label;
    drawerCatQuickKeyToggle.setAttribute('aria-label', label);
    drawerCatQuickKeyToggle.setAttribute('aria-pressed', String(effective));
    window.modelcatVisuals?.setIcon(drawerCatQuickKeyToggle, effective ? 'eyeOff' : 'eye');
  }

  drawerCatQuickKey.addEventListener('input', syncDrawerCatQuickKeyToggle);
  drawerCatQuickKeyToggle?.addEventListener('click', () => {
    if (!drawerCatQuickKey.disabled && drawerCatQuickKey.value.length > 0) {
      showDrawerCatQuickKey(drawerCatQuickKey.type === 'password');
    }
  });
  syncDrawerCatQuickKeyToggle();

  function setPolicyDisabled(disabled: boolean): void {
    networkPolicyBox.dataset.disabled = String(Boolean(disabled));
    for (const el of networkPolicyBox.querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLSelectElement
    >('input, button, select')) {
      el.disabled = Boolean(disabled);
    }
    if (!disabled) {
      const hasRealRegion = [...catRegionSelect.options].some((opt) => !opt.disabled && opt.value);
      catRegionSelect.disabled = !hasRealRegion;
    }
    syncDrawerCatQuickKeyToggle();
  }

  function renderDrawerCatStatusAndRegions(): void {
    const cfg = state.catRelayConfig;
    const res = state.catRelayRegions;

    if (state.catRelayLoading) {
      drawerCatStatusBar.dataset.state = 'loading';
      drawerCatStatusText.textContent = '正在读取 CAT 配置…';
      drawerCatStatusBar.title = '正在读取固定出口配置与在线区域…';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = '';
        drawerCatStatusBadge.hidden = true;
      }
      drawerCatRefreshBtn.hidden = true;
      drawerCatQuickToggle.hidden = true;
      drawerCatOpenSettingsBtn.textContent = '设置';
    } else if (cfg?.ready) {
      const host = formatHost(cfg.effective_gateway_url) || 'token.opendot.pro';
      const masked = cfg.api_key_masked ? String(cfg.api_key_masked) : '';
      const badgeText =
        cfg.token_source === 'bound_node' ? '已绑定节点' : masked || '全局 CAT API Key';
      const authFailed = Boolean(res && res.configured && !res.ok);
      drawerCatStatusBar.dataset.state = authFailed ? 'warn' : 'ready';
      drawerCatStatusText.textContent = authFailed ? host + '（校验失败）' : host;
      drawerCatStatusBar.title =
        '已接入 ' + host + '（' + badgeText + (authFailed ? '，校验未通过' : '') + '）';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = badgeText;
        drawerCatStatusBadge.hidden = false;
      }
      drawerCatRefreshBtn.hidden = false;
      drawerCatQuickConfig.hidden = !state.drawerCatQuickOpen;
      if (authFailed) {
        drawerCatQuickToggle.hidden = false;
        drawerCatQuickToggle.textContent = state.drawerCatQuickOpen ? '收起' : '更换 CAT API Key';
      } else {
        drawerCatQuickToggle.hidden = !state.drawerCatQuickOpen;
        drawerCatQuickToggle.textContent = '收起';
      }
      drawerCatOpenSettingsBtn.textContent = '设置';
      if (!drawerCatQuickGateway.value.trim()) {
        drawerCatQuickGateway.value =
          cfg.gateway_url || cfg.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      }
      drawerCatQuickKey.placeholder = masked
        ? '已配置 ' + masked + '（留空保持不变）'
        : '粘贴 CAT API Key (sk-...)';
    } else {
      drawerCatStatusBar.dataset.state = 'warn';
      drawerCatStatusText.textContent = '未配置 CAT 凭据';
      drawerCatStatusBar.title = '尚未配置全局 CAT 凭据';
      if (drawerCatStatusBadge) {
        drawerCatStatusBadge.textContent = '';
        drawerCatStatusBadge.hidden = true;
      }
      drawerCatRefreshBtn.hidden = true;
      drawerCatQuickConfig.hidden = !state.drawerCatQuickOpen;
      drawerCatQuickToggle.hidden = false;
      drawerCatQuickToggle.textContent = state.drawerCatQuickOpen ? '收起' : '快速配置';
      drawerCatOpenSettingsBtn.textContent = '设置';
      if (!drawerCatQuickGateway.value.trim()) {
        drawerCatQuickGateway.value =
          cfg?.gateway_url || cfg?.effective_gateway_url || DEFAULT_CAT_GATEWAY_URL;
      }
      drawerCatQuickKey.placeholder = '粘贴 CAT API Key (sk-...)';
    }

    const liveRegions =
      res?.ok && res?.enabled && Array.isArray(res.regions) ? res.regions : [];
    const defaultRegion = String(res?.default_region || '').trim().toLowerCase();
    const savedRegion = state.drawerSavedCatRegion;
    const picked = state.drawerUserPickedRegion;

    catRegionSelect.replaceChildren();
    const policyLocked = networkPolicyBox.dataset.disabled === 'true';

    if (liveRegions.length > 0) {
      const liveIds = new Set<string>();
      for (const reg of liveRegions) {
        const id = String(reg.id || '').trim().toLowerCase();
        if (!id || liveIds.has(id)) continue;
        liveIds.add(id);
        const opt = document.createElement('option');
        opt.value = id;
        const labelText = reg.label || formatCatRegion(id);
        const hasCount = typeof reg.count === 'number' && Number.isFinite(reg.count);
        const isDef = Boolean(defaultRegion && id === defaultRegion);
        const suffixParts: string[] = [];
        if (hasCount) suffixParts.push(reg.count + ' 条可用');
        if (isDef) suffixParts.push('默认');
        opt.textContent =
          suffixParts.length > 0 ? labelText + '（' + suffixParts.join('，') + '）' : labelText;
        catRegionSelect.append(opt);
      }
      if (savedRegion && !liveIds.has(savedRegion)) {
        const lockedOpt = document.createElement('option');
        lockedOpt.value = savedRegion;
        lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用，已锁定）';
        catRegionSelect.prepend(lockedOpt);
      }
      const targetVal =
        picked && [...catRegionSelect.options].some((o) => o.value === picked)
          ? picked
          : savedRegion && [...catRegionSelect.options].some((o) => o.value === savedRegion)
            ? savedRegion
            : defaultRegion && liveIds.has(defaultRegion)
              ? defaultRegion
              : catRegionSelect.options[0]?.value ?? '';
      catRegionSelect.value = targetVal;
      catRegionSelect.disabled = policyLocked;
      if (catRegionHint) {
        catRegionHint.textContent =
          savedRegion && !liveIds.has(savedRegion)
            ? '当前区域暂时离线，已保留原区域（也可改选其他在线区域）。'
            : '所选区域不可用时，请求将停止，不会切换区域或直连。';
      }
    } else if (savedRegion) {
      const lockedOpt = document.createElement('option');
      lockedOpt.value = savedRegion;
      lockedOpt.textContent = formatCatRegion(savedRegion) + '（当前不可用，已锁定）';
      catRegionSelect.append(lockedOpt);
      catRegionSelect.value = savedRegion;
      catRegionSelect.disabled = policyLocked;
      if (catRegionHint) {
        catRegionHint.textContent = res?.error
          ? res.error + '；已保留原区域。'
          : '网关暂未返回在线区域，已保留原区域。';
      }
    } else {
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.disabled = true;
      placeholder.selected = true;
      if (state.catRelayLoading) {
        placeholder.textContent = '正在检测在线区域…';
      } else if (!cfg?.ready) {
        placeholder.textContent = '请先配置 CAT 凭据';
      } else {
        placeholder.textContent = '网关暂无可用区域';
      }
      catRegionSelect.append(placeholder);
      catRegionSelect.disabled = true;
      if (catRegionHint) {
        catRegionHint.textContent = state.catRelayLoading
          ? '正在查询可用区域…'
          : !cfg?.ready
            ? '配置 CAT 账号后可选择出口区域。'
            : res?.error || '当前没有在线的固定出口节点，请稍后刷新重试。';
      }
    }
    syncPolicyCompactState();
  }

  async function loadDrawerCatRelay(force = false, silent = false): Promise<void> {
    if (!state.api) return;
    const hasValidCache = state.catRelayLoaded && Boolean(state.catRelayRegions?.ok);
    if (!force) {
      if (state.catRelayLoading) {
        renderDrawerCatStatusAndRegions();
        return;
      }
      if (hasValidCache) {
        renderDrawerCatStatusAndRegions();
        if (!isCatRelayCacheFresh()) {
          void loadDrawerCatRelay(true, true);
        }
        return;
      }
    }
    if (silent && state.catRelayLoading) return;
    const effectiveSilent = Boolean(silent && hasValidCache);
    const seq = ++state.catRelayLoadSeq;
    if (!effectiveSilent) {
      state.catRelayLoading = true;
      renderDrawerCatStatusAndRegions();
    }
    try {
      const cfg = await state.api<CatRelayConfig>('/api/cat-relay/config');
      if (seq !== state.catRelayLoadSeq) return;
      state.catRelayConfig = cfg;
      state.catRelayPrefetched = true;
      if (cfg?.ready) {
        const res = await state.api<CatRelayRegionsResponse>('/api/cat-relay/regions');
        if (seq !== state.catRelayLoadSeq) return;
        state.catRelayRegions = res;
      } else {
        state.catRelayRegions = {
          ok: false,
          configured: false,
          regions: [],
          error: '尚未配置全局 CAT 凭据',
        };
      }
      state.catRelayLoaded = true;
      state.catRelayLoadedAt = Date.now();
    } catch (error) {
      if (seq !== state.catRelayLoadSeq) return;
      if (!effectiveSilent) {
        state.catRelayRegions = {
          ok: false,
          configured: Boolean(state.catRelayConfig?.ready),
          regions: [],
          error: getErrorMessage(error),
        };
      }
    } finally {
      if (seq === state.catRelayLoadSeq) {
        if (!effectiveSilent) {
          state.catRelayLoading = false;
        }
        if (!effectiveSilent || (wizard.open && egressModeSelect.value === 'cat_relay')) {
          renderDrawerCatStatusAndRegions();
        }
      }
    }
  }

  catRegionSelect.addEventListener('change', () => {
    state.drawerUserPickedRegion = catRegionSelect.value.trim().toLowerCase();
    if (formError.textContent?.includes('出口区域')) formError.textContent = '';
    syncPolicyCompactState();
  });

  drawerCatRefreshBtn.addEventListener('click', () => {
    state.policyUserExpanded = true;
    void loadDrawerCatRelay(true, false);
  });

  drawerCatQuickToggle.addEventListener('click', () => {
    state.drawerCatQuickOpen = !state.drawerCatQuickOpen;
    renderDrawerCatStatusAndRegions();
    if (state.drawerCatQuickOpen) {
      setDrawerCatQuickFeedback('');
      (drawerCatQuickGateway.value.trim() ? drawerCatQuickKey : drawerCatQuickGateway).focus();
    }
  });

  drawerCatOpenSettingsBtn.addEventListener('click', async () => {
    if (wizard.open) await state.connectionPanel.close(false);
    state.openCatRelaySettingsCb?.();
  });

  drawerCatQuickSave.addEventListener('click', async () => {
    if (!state.api?.put) return;
    const sessionSeq = state.formSessionSeq;
    const gw = drawerCatQuickGateway.value.trim();
    const key = drawerCatQuickKey.value.trim();
    if (!key && !state.catRelayConfig?.ready) {
      setDrawerCatQuickFeedback('请填写 CAT API Key', 'error');
      drawerCatQuickKey.focus();
      return;
    }
    drawerCatQuickSave.disabled = true;
    setDrawerCatQuickFeedback('正在保存并验证…');
    try {
      const payload: { gateway_url: string; api_key?: string } = { gateway_url: gw };
      if (key) payload.api_key = key;
      const updated = await state.api.put<CatRelayConfig>('/api/cat-relay/config', payload);
      state.catRelayConfig = updated;
      state.onCatRelayConfigChangedCb?.({ kind: 'config' });
      void actions.refreshAsync().catch(() => {});
      if (sessionSeq !== state.formSessionSeq) return;
      drawerCatQuickKey.value = '';
      showDrawerCatQuickKey(false);
      syncDrawerCatQuickKeyToggle();
      formError.textContent = '';
      state.drawerCatQuickOpen = true;

      if (updated?.ready) {
        const seq = ++state.catRelayLoadSeq;
        const hasBuyerKey = Boolean(updated.has_api_key || updated.token_source === 'api_key');
        const regionsPromise: Promise<CatRelayRegionsResponse> = state.api<CatRelayRegionsResponse>(
          '/api/cat-relay/regions'
        ).catch((probeErr: unknown): CatRelayRegionsResponse => ({
          ok: false,
          configured: true,
          regions: [],
          error: getErrorMessage(probeErr),
        }));
        if (hasBuyerKey) {
          let summary: {
            configured?: boolean;
            balance_ok?: boolean;
            preferences_ok?: boolean;
            error?: string | null;
          } | null = null;
          try {
            summary = await state.api('/api/cat-platform/account-summary');
          } catch (sumErr: unknown) {
            summary = { configured: false, error: getErrorMessage(sumErr) };
          }
          const probeRes = await regionsPromise;
          if (seq === state.catRelayLoadSeq) {
            state.catRelayRegions = probeRes;
            state.catRelayLoaded = true;
            state.catRelayLoadedAt = Date.now();
            state.catRelayLoading = false;
            if (sessionSeq === state.formSessionSeq) renderDrawerCatStatusAndRegions();
          }
          if (sessionSeq !== state.formSessionSeq) return;
          const buyerVerified = Boolean(
            summary?.configured && (summary.balance_ok || summary.preferences_ok)
          );
          if (buyerVerified) {
            if (probeRes?.ok) {
              const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
              setDrawerCatQuickFeedback('✓ CAT 账号已连接，发现 ' + count + ' 个在线区域', 'ok');
            } else {
              const regionReason = probeRes?.error || '固定出口区域探测暂不可用';
              setDrawerCatQuickFeedback(
                '✓ CAT 账号已连接（固定出口区域暂不可用：' + regionReason + '）',
                'ok'
              );
            }
          } else {
            const reason = summary?.error || '无法验证 CAT API Key，请检查密钥是否有效';
            setDrawerCatQuickFeedback('已保存，但 CAT 账号校验未通过：' + reason, 'error');
          }
        } else {
          const probeRes = await regionsPromise;
          if (seq === state.catRelayLoadSeq) {
            state.catRelayRegions = probeRes;
            state.catRelayLoaded = true;
            state.catRelayLoadedAt = Date.now();
            state.catRelayLoading = false;
            if (sessionSeq === state.formSessionSeq) renderDrawerCatStatusAndRegions();
          }
          if (sessionSeq !== state.formSessionSeq) return;
          if (probeRes?.ok) {
            const count = Array.isArray(probeRes.regions) ? probeRes.regions.length : 0;
            setDrawerCatQuickFeedback('✓ 已保存并验证通过，发现 ' + count + ' 个在线区域', 'ok');
          } else {
            const reason = probeRes?.error || '无法连通 CAT 网关';
            setDrawerCatQuickFeedback('已保存，但账号验证失败：' + reason, 'error');
          }
        }
      } else {
        state.catRelayRegions = {
          ok: false,
          configured: false,
          regions: [],
          error: '尚未配置全局 CAT 凭据',
        };
        state.catRelayLoaded = true;
        state.catRelayLoadedAt = Date.now();
        if (sessionSeq === state.formSessionSeq) {
          renderDrawerCatStatusAndRegions();
          setDrawerCatQuickFeedback('已保存网关地址（尚未配置 CAT API Key）', 'warn');
        }
      }
    } catch (error) {
      if (sessionSeq === state.formSessionSeq) {
        setDrawerCatQuickFeedback('保存失败：' + getErrorMessage(error), 'error');
      }
    } finally {
      if (sessionSeq === state.formSessionSeq) {
        drawerCatQuickSave.disabled = false;
      }
    }
  });

  function setEgressMode(mode: string | undefined): void {
    const clean: EgressMode = isEgressMode(mode) ? mode : 'inherit_workspace';
    egressModeSelect.value = clean;
    for (const btn of egressSegmented.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === clean));
    }
    updateNetworkPolicyFields();
  }

  for (const btn of egressSegmented.querySelectorAll<HTMLButtonElement>('button[data-mode]')) {
    btn.addEventListener('click', () => {
      state.egressModeUserTouched = true;
      setEgressMode(btn.dataset.mode);
    });
  }

  function updateNetworkPolicyFields(): void {
    const showBox = !networkPolicyBox.hidden;
    const mode = egressModeSelect.value;
    const isCatRelay = mode === 'cat_relay';
    const dedicated = mode === 'dedicated_proxy';
    if (egressModeDesc) {
      egressModeDesc.textContent = EGRESS_MODE_DESCRIPTIONS[mode] || '';
    }
    catRelayFields.hidden = !isCatRelay;
    proxyUrlField.hidden = !dedicated;
    proxyUrlInput.required = showBox && dedicated;
    proxyUrlInput.setCustomValidity('');
    strictLockRow.hidden = !dedicated;
    if (showBox && isCatRelay) {
      if (state.catRelayLoaded && state.catRelayRegions?.ok) {
        renderDrawerCatStatusAndRegions();
        if (!isCatRelayCacheFresh()) {
          void loadDrawerCatRelay(true, true);
        }
        return;
      }
      void loadDrawerCatRelay(false, false);
      return;
    }
    syncPolicyCompactState();
  }

  proxyUrlInput.addEventListener('input', () => {
    proxyUrlInput.setCustomValidity('');
    if (formError.textContent?.includes('代理地址')) formError.textContent = '';
  });
  proxyUrlInput.addEventListener('invalid', () => {
    if (proxyUrlInput.required && !proxyUrlInput.value.trim()) {
      const msg =
        '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」';
      proxyUrlInput.setCustomValidity(msg);
      formError.textContent = msg;
    }
  });

  function validatePolicyBeforeSubmit(): boolean {
    if (networkPolicyBox.hidden) return true;
    const mode = egressModeSelect.value;
    if (mode === 'dedicated_proxy' && !proxyUrlInput.value.trim()) {
      const msg =
        '选择「自定义代理」时请填写代理地址（如 socks5://127.0.0.1:10801），或改选「固定出口 / 跟随系统 / 直连」';
      formError.textContent = msg;
      proxyUrlInput.focus();
      return false;
    }
    if (mode === 'cat_relay') {
      if (state.catRelayLoading) {
        formError.textContent = '正在检测 CAT 在线区域，请稍候再试';
        return false;
      }
      if (!state.catRelayConfig?.ready && !state.editingHasLegacyCatKey) {
        formError.textContent =
          '尚未配置全局 CAT 凭据，请先在上方快速配置或前往' +
          actions.settingsPageName() +
          '配置';
        state.drawerCatQuickOpen = true;
        renderDrawerCatStatusAndRegions();
        drawerCatQuickKey.focus();
        return false;
      }
      if (!catRegionSelect.value.trim()) {
        formError.textContent =
          '当前 CAT 网关暂无可用出口区域，请先检查全局 CAT 配置或点击「刷新」重试';
        return false;
      }
    }
    return true;
  }

  function populateNetworkPolicy(
    policy: NetworkPolicy | null | undefined,
    defaultMode: EgressMode = 'inherit_workspace',
    defaultStrict = true,
    hasCatRelayKey = false
  ): void {
    const mode = policy?.mode || defaultMode;
    state.egressModeUserTouched = false;
    state.editingHasLegacyCatKey = Boolean(hasCatRelayKey);
    state.drawerSavedEgressMode = mode;
    state.drawerSavedStrictLock =
      typeof policy?.strict_egress_lock === 'boolean' ? policy.strict_egress_lock : null;
    state.drawerSavedCatRegion =
      mode === 'cat_relay' ? String(policy?.region || '').trim().toLowerCase() : '';
    state.drawerSavedCatGatewayUrl =
      mode === 'cat_relay' ? String(policy?.gateway_url || '').trim() : '';
    state.drawerSavedCatAccountSlot =
      mode === 'cat_relay' ? String(policy?.account_slot || '').trim() : '';
    state.drawerUserPickedRegion = '';
    state.drawerCatQuickOpen = false;
    state.policyUserExpanded = false;
    drawerCatQuickConfig.hidden = true;
    drawerCatQuickKey.value = '';
    showDrawerCatQuickKey(false);
    syncDrawerCatQuickKeyToggle();
    setDrawerCatQuickFeedback('');
    proxyUrlInput.value = mode === 'dedicated_proxy' ? policy?.proxy_url || '' : '';
    strictLockInput.checked = policy?.strict_egress_lock ?? defaultStrict;
    ipProbeInput.value = policy?.ip_probe_url || '';
    policyAdvancedDetails.open = Boolean(policy?.ip_probe_url);
    setEgressMode(mode);
    if (
      mode === 'cat_relay' &&
      networkPolicyBox.hidden &&
      state.catRelayLoaded &&
      state.catRelayRegions?.ok
    ) {
      renderDrawerCatStatusAndRegions();
    }
  }

  function readNetworkPolicy(): NetworkPolicy {
    const mode = egressModeSelect.value || 'inherit_workspace';
    let strictLock: boolean;
    if (mode === 'cat_relay') {
      strictLock = true;
    } else if (mode === 'direct') {
      strictLock =
        state.editing &&
        state.drawerSavedEgressMode === 'direct' &&
        state.drawerSavedStrictLock !== null
          ? state.drawerSavedStrictLock
          : false;
    } else if (mode === 'inherit_workspace') {
      strictLock =
        state.editing && state.drawerSavedStrictLock !== null
          ? state.drawerSavedStrictLock
          : Boolean(strictLockInput.checked);
    } else {
      strictLock = Boolean(strictLockInput.checked);
    }
    const policy: NetworkPolicy = {
      mode,
      strict_egress_lock: strictLock,
    };
    if (mode === 'dedicated_proxy') {
      policy.proxy_url = normalizeProxyUrl(proxyUrlInput.value);
    } else if (mode === 'cat_relay') {
      policy.gateway_url = state.drawerSavedCatGatewayUrl || '';
      const region = catRegionSelect.value.trim().toLowerCase() || state.drawerSavedCatRegion;
      if (region) policy.region = region;
      if (state.drawerSavedCatAccountSlot) policy.account_slot = state.drawerSavedCatAccountSlot;
    }
    const probe = ipProbeInput.value.trim();
    if (probe) policy.ip_probe_url = probe;
    return policy;
  }

  function setCatKeyMode(mode: string | undefined): void {
    state.drawerCatKeyMode = mode === 'override' ? 'override' : 'global';
    if (catKeyModeSegmented) {
      for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
        'button[data-cat-key-mode]'
      )) {
        btn.setAttribute('aria-pressed', String(btn.dataset.catKeyMode === state.drawerCatKeyMode));
      }
    }
    actions.updateProtocol();
  }

  if (catKeyModeSegmented) {
    for (const btn of catKeyModeSegmented.querySelectorAll<HTMLButtonElement>(
      'button[data-cat-key-mode]'
    )) {
      btn.addEventListener('click', () => setCatKeyMode(btn.dataset.catKeyMode));
    }
  }

  actions.isCatRelayCacheFresh = isCatRelayCacheFresh;
  actions.syncPolicyCompactState = syncPolicyCompactState;
  actions.defaultEgressModeForOAuthAccount = defaultEgressModeForOAuthAccount;
  actions.prefetchCatRelayReady = prefetchCatRelayReady;
  actions.setDrawerCatQuickFeedback = setDrawerCatQuickFeedback;
  actions.syncDrawerCatQuickKeyToggle = syncDrawerCatQuickKeyToggle;
  actions.showDrawerCatQuickKey = showDrawerCatQuickKey;
  actions.setPolicyDisabled = setPolicyDisabled;
  actions.renderDrawerCatStatusAndRegions = renderDrawerCatStatusAndRegions;
  actions.loadDrawerCatRelay = loadDrawerCatRelay;
  actions.setEgressMode = setEgressMode;
  actions.updateNetworkPolicyFields = updateNetworkPolicyFields;
  actions.validatePolicyBeforeSubmit = validatePolicyBeforeSubmit;
  actions.populateNetworkPolicy = populateNetworkPolicy;
  actions.readNetworkPolicy = readNetworkPolicy;
  actions.setCatKeyMode = setCatKeyMode;
}
