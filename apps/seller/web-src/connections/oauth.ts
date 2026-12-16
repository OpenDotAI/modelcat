// Claude, Antigravity, and Codex OAuth flows, meta rendering, secret reveal,
// cancel/browser/poll/callback handling, and post-auth saved screen.

import type {
  AntigravityAttempt,
  AntigravityBrowserInfo,
  AntigravityCallbackResponse,
  AntigravityPollResult,
  AntigravityStartResponse,
  ClaudeAttempt,
  ClaudeCompleteResponse,
  ClaudeStartResponse,
  CodexPollResult,
  CodexStartResponse,
  ConnectionsContext,
  DeviceAttempt,
  ExtendedConnectionItem,
  NetworkPolicy,
  OAuthProvider,
} from './types';
import {
  OAUTH_POLL_MAX_MS,
  byId,
  copyTextWithFallback,
  formatAntigravityTier,
  formatPlanLabel,
  getErrorMessage,
  isAbortError,
  isAntigravity,
  isClaudeOauth,
  node,
  requireById,
  summarizeConnectionQuota,
} from './helpers';

export function registerOAuth(ctx: ConnectionsContext): void {
  const { dom, state, actions } = ctx;
  const {
    addConnectionBtn,
    wizardTitle,
    form,
    formError,
    labelInput,
    keyInput,
    codexMethodRadios,
    authSelect,
    submitConnection,
    reauthorize,
    agyMetaBox,
    agySecretHint,
    agyPendingBox,
    agyFlowHint,
    agyOpenBrowser,
    agyCopyUrl,
    agyManualToggle,
    agyCancelAuth,
    agyCallbackInput,
    agyCallbackToggle,
    agySubmitCallback,
    agySwitchGemini,
    agyWindowHint,
    codexPendingBox,
    codexManualToggle,
    codexCancelAuth,
    codexCopyCode,
    codexCallbackInput,
    codexCallbackToggle,
    codexSubmitCallback,
    codexPendingHint,
    openBrowser,
    claudeMetaBox,
    claudePendingBox,
    claudeWaitStatus,
    claudeFlowHint,
    claudeCopyUrl,
    claudeOpenBrowser,
    claudeCodeInput,
    claudeCodeToggle,
    claudeCancelAuth,
    claudeCompleteAuth,
  } = dom;

  function renderAntigravityMeta(connection: ExtendedConnectionItem | null | undefined): void {
    const meta = connection?.antigravity_meta;
    if (!meta) {
      agyMetaBox.hidden = true;
      agyMetaBox.replaceChildren();
      return;
    }
    const rows: Array<[string, string]> = [];
    if (meta.email) rows.push(['Google 账号', meta.email]);
    if (meta.project) rows.push(['托管项目', meta.project]);
    const formattedTier = formatAntigravityTier(meta.tier);
    if (formattedTier) rows.push(['订阅层级', formattedTier]);
    if (connection) {
      const quotaChips = summarizeConnectionQuota(connection);
      if (quotaChips.length > 0) {
        const quotaSummary = quotaChips
          .map((chip) =>
            chip.resetLabel
              ? chip.label + ' ' + chip.valueText + '（' + chip.resetLabel + '后重置）'
              : chip.label + ' ' + chip.valueText
          )
          .join('、');
        rows.push(['剩余额度', quotaSummary]);
      }
    }
    agyMetaBox.replaceChildren(
      ...rows.map(([k, v]) => {
        const div = document.createElement('div');
        div.append(node('dt', k), node('dd', v));
        return div;
      })
    );
    agyMetaBox.hidden = rows.length === 0;
  }

  function renderClaudeMeta(connection: ExtendedConnectionItem | null | undefined): void {
    if (!claudeMetaBox) return;
    const meta = connection?.claude_meta;
    if (!meta) {
      claudeMetaBox.hidden = true;
      claudeMetaBox.replaceChildren();
      return;
    }
    const rows: Array<[string, string]> = [];
    if (meta.email) rows.push(['Claude 账号', meta.email]);
    if (meta.org_id) rows.push(['组织 ID', meta.org_id]);
    claudeMetaBox.replaceChildren(
      ...rows.map(([k, v]) => {
        const div = document.createElement('div');
        div.append(node('dt', k), node('dd', v));
        return div;
      })
    );
    claudeMetaBox.hidden = rows.length === 0;
  }

  function closeAuthorizationWindow(
    attempt: { id?: string } | null | undefined
  ): void {
    if (actions.isEmbeddedDesktop() && attempt?.id) {
      parent.postMessage({ type: 'close-workspace-authorization', attempt: attempt.id }, '*');
    }
  }

  function showSecretField(
    input: HTMLInputElement | null,
    toggleBtn: HTMLButtonElement | null,
    visible: boolean,
    showLabel: string,
    hideLabel: string
  ): void {
    if (!input || !toggleBtn) return;
    input.type = visible ? 'text' : 'password';
    const label = visible ? hideLabel : showLabel;
    toggleBtn.title = label;
    toggleBtn.setAttribute('aria-label', label);
    toggleBtn.setAttribute('aria-pressed', String(Boolean(visible)));
    window.modelcatVisuals?.setIcon(toggleBtn, visible ? 'eyeOff' : 'eye');
  }

  const showAgyCallback = (visible: boolean): void =>
    showSecretField(agyCallbackInput, agyCallbackToggle, visible, '显示回调内容', '隐藏回调内容');
  const showCodexCallback = (visible: boolean): void =>
    showSecretField(
      codexCallbackInput,
      codexCallbackToggle,
      visible,
      '显示回调内容',
      '隐藏回调内容'
    );
  const showClaudeCode = (visible: boolean): void =>
    showSecretField(claudeCodeInput, claudeCodeToggle, visible, '显示授权码', '隐藏授权码');

  agyCallbackToggle?.addEventListener('click', () =>
    showAgyCallback(agyCallbackInput.type === 'password')
  );
  codexCallbackToggle?.addEventListener('click', () => {
    if (codexCallbackInput) showCodexCallback(codexCallbackInput.type === 'password');
  });
  claudeCodeToggle?.addEventListener('click', () => {
    if (claudeCodeInput) showClaudeCode(claudeCodeInput.type === 'password');
  });

  function syncOAuthPendingVisibility(): void {
    const waiting =
      !codexPendingBox.hidden ||
      !agyPendingBox.hidden ||
      Boolean(claudePendingBox && !claudePendingBox.hidden);
    const agySecretBlocked =
      !state.editing && authSelect.value === 'antigravity' && !agySecretHint.hidden;
    submitConnection.hidden = waiting || agySecretBlocked;
    if (waiting) reauthorize.hidden = true;
  }

  function resetCodexCopyButton(): void {
    window.clearTimeout(state.codexCopyTimer);
    state.codexCopyTimer = 0;
    if (!codexCopyCode) return;
    codexCopyCode.textContent = '复制';
    window.modelcatVisuals?.setIcon(codexCopyCode, 'copy');
  }

  function flashCodexCopyButton(): void {
    if (!codexCopyCode) return;
    window.clearTimeout(state.codexCopyTimer);
    codexCopyCode.textContent = '已复制';
    window.modelcatVisuals?.setIcon(codexCopyCode, 'check');
    state.codexCopyTimer = window.setTimeout(() => {
      state.codexCopyTimer = 0;
      if (!codexCopyCode) return;
      codexCopyCode.textContent = '复制';
      window.modelcatVisuals?.setIcon(codexCopyCode, 'copy');
    }, 2200);
  }

  function cancelDevice(): void {
    const attempt = state.deviceAttempt;
    attempt?.callbackController?.abort();
    closeAuthorizationWindow(attempt);
    state.deviceAttempt = null;
    if (codexSubmitCallback) codexSubmitCallback.disabled = false;
    if (codexCallbackInput) codexCallbackInput.value = '';
    showCodexCallback(false);
    if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
    requireById('codex-wait-status').textContent = '等待 OpenAI 账号授权…';
    requireById<HTMLFieldSetElement>('codex-login-method').disabled = false;
    actions.setPolicyDisabled(false);
    if (attempt?.id && state.api) {
      void state.api('/api/connections/codex/' + attempt.id + '/cancel', {}).catch(() => {});
    }
    codexPendingBox.hidden = true;
    requireById('connection-device-code').textContent = '';
    resetCodexCopyButton();
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
  }

  function cancelAntigravity(): void {
    const attempt = state.antigravityAttempt;
    attempt?.callbackController?.abort();
    closeAuthorizationWindow(attempt);
    state.antigravityAttempt = null;
    if (agySubmitCallback) agySubmitCallback.disabled = false;
    agyCallbackInput.value = '';
    showAgyCallback(false);
    if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
    requireById('agy-wait-status').textContent = '等待 Google 账号授权…';
    agyPendingBox.hidden = true;
    agyFlowHint.textContent = '';
    actions.setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    if (attempt?.id && state.api) {
      void state.api('/api/connections/antigravity/' + attempt.id + '/cancel', {}).catch(() => {});
    }
  }

  function cancelClaude(): void {
    const attempt = state.claudeAttempt;
    attempt?.completeController?.abort();
    closeAuthorizationWindow(attempt);
    state.claudeAttempt = null;
    if (claudeCompleteAuth) claudeCompleteAuth.disabled = false;
    if (claudeCodeInput) claudeCodeInput.value = '';
    showClaudeCode(false);
    if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
    if (claudePendingBox) claudePendingBox.hidden = true;
    actions.setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    if (attempt?.id && state.api) {
      void state.api('/api/connections/claude/oauth/cancel', { session_id: attempt.id }).catch(
        () => {}
      );
    }
  }

  function cancelActiveOAuth(): void {
    cancelDevice();
    cancelAntigravity();
    cancelClaude();
  }

  codexCancelAuth?.addEventListener('click', () => {
    cancelDevice();
    formError.textContent = '';
    actions.updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  agyCancelAuth?.addEventListener('click', () => {
    cancelAntigravity();
    formError.textContent = '';
    actions.updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  claudeCancelAuth?.addEventListener('click', () => {
    cancelClaude();
    formError.textContent = '';
    actions.updateProtocol();
    submitConnection.focus({ preventScroll: true });
  });

  codexCopyCode?.addEventListener('click', () => {
    const code = byId('connection-device-code')?.textContent?.trim();
    if (!code) return;
    void navigator.clipboard
      .writeText(code)
      .then(() => {
        flashCodexCopyButton();
        actions.confirmChange('已复制设备码');
      })
      .catch((error) => {
        formError.textContent = '复制失败：' + getErrorMessage(error);
      });
  });

  async function launchBrowser(
    attempt: { id?: string; url?: string },
    provider: OAuthProvider = 'codex'
  ): Promise<void> {
    if (!actions.isEmbeddedDesktop()) {
      if (attempt.url) window.open(attempt.url, '_blank', 'noopener');
      return;
    }
    const channel = new MessageChannel();
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        channel.port1.close();
        reject(new Error('打开浏览器超时，请重试'));
      }, 30000);
      channel.port1.onmessage = ({ data }: MessageEvent<{ error?: string }>) => {
        window.clearTimeout(timer);
        channel.port1.close();
        if (data?.error) reject(new Error(data.error));
        else resolve();
      };
      parent.postMessage(
        { type: 'workspace-authorization', attempt: attempt.id, provider },
        '*',
        [channel.port2]
      );
    });
  }

  openBrowser.onclick = () => {
    const attempt = state.deviceAttempt;
    if (attempt) void actions.run(openBrowser, formError, () => launchBrowser(attempt, 'codex'));
  };

  async function openAntigravityBrowser(attempt: AntigravityAttempt): Promise<void> {
    if (!state.api || !attempt.id) return;
    const info = await state.api<AntigravityBrowserInfo>(
      '/api/connections/antigravity/' + attempt.id + '/browser'
    );
    const targetUrl = info?.authorize_url || info?.url || attempt.url;
    attempt.url = targetUrl;
    const parts: string[] = [];
    parts.push(
      attempt.loopback_listening
        ? '等待浏览器返回（' +
            (info?.redirect_uri || attempt.redirect_uri || 'http://localhost:51121/oauth-callback') +
            '）'
        : '本地 51121 端口不可用，请在完成授权后手动粘贴回调地址'
    );
    if (info?.proxy_display || info?.proxy) {
      parts.push('授权使用 ' + (info.proxy_display || info.proxy));
    }
    agyFlowHint.textContent = parts.join('；');
    if (actions.isEmbeddedDesktop()) {
      await launchBrowser(attempt, 'antigravity');
    } else if (targetUrl) {
      window.open(targetUrl, '_blank', 'noopener');
    }
  }

  agyOpenBrowser.onclick = () => {
    const attempt = state.antigravityAttempt;
    if (attempt) void actions.run(agyOpenBrowser, formError, () => openAntigravityBrowser(attempt));
  };

  agyCopyUrl.onclick = () => {
    if (!state.antigravityAttempt?.url) return;
    void navigator.clipboard
      .writeText(state.antigravityAttempt.url)
      .then(() => {
        actions.confirmChange('已复制 Google 授权链接');
      })
      .catch((error) => {
        formError.textContent = '复制失败：' + getErrorMessage(error);
      });
  };

  agySwitchGemini.onclick = () => {
    actions.setAgyAuth('gemini_api_key');
    actions.focusDrawerField(keyInput);
  };

  async function openClaudeBrowser(attempt: ClaudeAttempt): Promise<void> {
    if (!attempt?.url) return;
    if (actions.isEmbeddedDesktop()) {
      await launchBrowser(attempt, 'claude');
    } else {
      window.open(attempt.url, '_blank', 'noopener');
    }
  }

  claudeOpenBrowser?.addEventListener('click', () => {
    const attempt = state.claudeAttempt;
    if (attempt && claudeOpenBrowser) {
      void actions.run(claudeOpenBrowser, formError, () => openClaudeBrowser(attempt));
    }
  });

  claudeCopyUrl?.addEventListener('click', async () => {
    if (!state.claudeAttempt?.url) return;
    const ok = await copyTextWithFallback(state.claudeAttempt.url);
    if (ok) actions.confirmChange('已复制 Claude 授权链接');
    else formError.textContent = '复制失败，请手动复制链接';
  });

  async function authorizeClaude(useSavedPolicy = false): Promise<void> {
    if (!state.api) return;
    const attempt: ClaudeAttempt = {};
    state.claudeAttempt = attempt;
    formError.textContent = '';
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    actions.setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload: {
        label: string;
        connection_id: string | null;
        network_policy?: NetworkPolicy;
      } = {
        label: labelInput.value.trim(),
        connection_id: state.editing || null,
      };
      if (!useSavedPolicy) {
        payload.network_policy = actions.readNetworkPolicy();
      }
      const flow = await state.api<ClaudeStartResponse>(
        '/api/connections/claude/oauth/start',
        payload
      );
      if (attempt !== state.claudeAttempt) {
        await state.api('/api/connections/claude/oauth/cancel', {
          session_id: flow.session_id,
        }).catch(() => {});
        return;
      }
      attempt.id = flow.session_id;
      attempt.url = flow.authorize_url;
      if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
      if (claudeCompleteAuth) {
        claudeCompleteAuth.textContent = state.editing ? '完成重新授权' : '完成授权并添加';
        claudeCompleteAuth.disabled = false;
      }
      if (claudeFlowHint) {
        claudeFlowHint.textContent = actions.isEmbeddedDesktop()
          ? '授权后，在下方粘贴授权码或完整回调链接。'
          : '已在新标签页打开 Anthropic 授权页，授权后在下方粘贴授权码或完整回调链接。';
      }
      if (claudePendingBox) claudePendingBox.hidden = false;
      syncOAuthPendingVisibility();
      try {
        await openClaudeBrowser(attempt);
      } catch (error) {
        if (attempt === state.claudeAttempt) {
          formError.textContent =
            getErrorMessage(error) + '（也可点击上方「复制链接」在浏览器中打开）';
        }
      }
      claudeCodeInput?.focus({ preventScroll: true });
    } catch (error) {
      if (attempt === state.claudeAttempt) {
        formError.textContent = getErrorMessage(error);
        cancelClaude();
        actions.updateProtocol();
      }
    }
  }

  async function submitClaudeComplete(): Promise<void> {
    const attempt = state.claudeAttempt;
    if (!state.api || !attempt?.id || !claudeCompleteAuth) return;
    // Never abort an in-flight completion on double-Enter / double-click, which would
    // burn a single-use Anthropic authorization code.
    if (attempt.completeController) return;
    const code = claudeCodeInput?.value?.trim() || '';
    formError.textContent = '';
    if (!code) {
      formError.textContent = '请先粘贴 Claude 授权页返回的授权码（code#state）或回调链接';
      claudeCodeInput?.focus();
      return;
    }
    const controller = new AbortController();
    attempt.completeController = controller;
    const prevText = claudeCompleteAuth.textContent;
    claudeCompleteAuth.disabled = true;
    claudeCompleteAuth.textContent = '正在校验并保存…';
    if (claudeWaitStatus) claudeWaitStatus.textContent = '正在完成授权并读取模型…';
    try {
      const res = await state.api<ClaudeCompleteResponse>(
        '/api/connections/claude/oauth/complete',
        { session_id: attempt.id, code },
        controller.signal
      );
      if (attempt !== state.claudeAttempt || controller.signal.aborted) return;
      const wasEditing = Boolean(state.editing);
      closeAuthorizationWindow(attempt);
      state.claudeAttempt = null;
      if (claudeCodeInput) claudeCodeInput.value = '';
      showClaudeCode(false);
      if (claudePendingBox) claudePendingBox.hidden = true;
      actions.setPolicyDisabled(false);
      labelInput.readOnly = false;
      syncOAuthPendingVisibility();
      if (res?.connection) showSavedScreen(res.connection, wasEditing);
    } catch (error) {
      if (attempt !== state.claudeAttempt || controller.signal.aborted || isAbortError(error)) return;
      const msg = getErrorMessage(error);
      formError.textContent = msg;
      if (claudeWaitStatus) claudeWaitStatus.textContent = '等待粘贴 Claude 授权码…';
      if (msg.includes('已使用') || msg.includes('已过期')) {
        cancelClaude();
        actions.updateProtocol();
      }
    } finally {
      if (attempt.completeController === controller) attempt.completeController = null;
      if (attempt === state.claudeAttempt) {
        claudeCompleteAuth.disabled = false;
        claudeCompleteAuth.textContent = prevText;
      }
    }
  }

  claudeCompleteAuth?.addEventListener('click', () => {
    void submitClaudeComplete();
  });
  claudeCodeInput?.addEventListener('keydown', (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      void submitClaudeComplete();
    }
  });

  function showSavedScreen(connection: ExtendedConnectionItem, isReauth: boolean): void {
    formError.textContent = '';
    agySecretHint.hidden = true;
    state.connections = [
      ...state.connections.filter((item) => item.id !== connection.id),
      connection,
    ];
    actions.renderConnections();
    form.hidden = true;
    wizardTitle.textContent = isReauth ? '已重新授权' : '账号已添加';
    requireById('connection-saved-name').textContent = connection.label;
    requireById('connection-saved-models').textContent = connection.model_check_failed
      ? '模型清单获取失败，可在账号卡片点击刷新重试。'
      : '已检测到 ' + (connection.models?.length || 0) + ' 个模型';
    if (isAntigravity(connection)) {
      const parts = ['Antigravity OAuth'];
      if (connection.antigravity_meta?.email) parts.push(connection.antigravity_meta.email);
      if (connection.antigravity_meta?.project) parts.push(connection.antigravity_meta.project);
      requireById('connection-saved-plan').textContent = parts.join(' ');
    } else if (isClaudeOauth(connection)) {
      const parts = ['Claude OAuth'];
      if (connection.claude_meta?.email) parts.push(connection.claude_meta.email);
      requireById('connection-saved-plan').textContent = parts.join(' ');
    } else {
      const planLabel = formatPlanLabel(connection.plan);
      requireById('connection-saved-plan').textContent = planLabel
        ? 'Codex ' + planLabel
        : 'Codex OAuth';
    }
    requireById('connection-saved-list').replaceChildren(
      ...(connection.models || []).map((m) => node('li', m.name))
    );
    requireById('connection-saved').hidden = false;
    const cancelBtn = requireById<HTMLButtonElement>('connection-cancel');
    cancelBtn.textContent = '完成';
    state.wizardTrigger = actions.rowSummary(connection.id) || addConnectionBtn;
    cancelBtn.focus();
    void actions.refreshAsync().catch(() => {});
  }

  function completeAntigravityFlow(
    attempt: AntigravityAttempt,
    connection: ExtendedConnectionItem
  ): void {
    if (attempt !== state.antigravityAttempt) return;
    closeAuthorizationWindow(attempt);
    const wasEditing = Boolean(state.editing);
    state.antigravityAttempt = null;
    agyCallbackInput.value = '';
    showAgyCallback(false);
    if (agyManualToggle) window.modelcatVisuals?.setPanelOpen(agyManualToggle, false);
    agyPendingBox.hidden = true;
    agyFlowHint.textContent = '';
    actions.setPolicyDisabled(false);
    labelInput.readOnly = false;
    syncOAuthPendingVisibility();
    showSavedScreen(connection, wasEditing);
  }

  async function authorizeAntigravity(): Promise<void> {
    if (!state.api) return;
    const attempt: AntigravityAttempt = {};
    state.antigravityAttempt = attempt;
    formError.textContent = '';
    agySecretHint.hidden = true;
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    actions.setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload = {
        id: state.editing || null,
        label: labelInput.value.trim(),
        network_policy: actions.readNetworkPolicy(),
      };
      const flow = await state.api<AntigravityStartResponse>(
        '/api/connections/antigravity/start',
        payload
      );
      if (attempt !== state.antigravityAttempt) {
        await state.api('/api/connections/antigravity/' + flow.id + '/cancel', {}).catch(() => {});
        return;
      }
      attempt.id = flow.id;
      attempt.url = flow.url;
      attempt.redirect_uri = flow.redirect_uri;
      attempt.loopback_listening = Boolean(flow.loopback_listening);

      const waitStatusEl = requireById('agy-wait-status');
      waitStatusEl.textContent = '等待 Google 账号授权…';
      if (agyWindowHint) {
        agyWindowHint.textContent = actions.isEmbeddedDesktop()
          ? '隔离窗口不含旧浏览器密码或扩展；若提示无通行密钥，点「试试其他方式」即可。'
          : '已在新标签页打开 Google 授权页，完成授权后返回此窗口等待自动保存。';
      }
      agyPendingBox.hidden = false;
      syncOAuthPendingVisibility();
      if (agyManualToggle) {
        window.modelcatVisuals?.setPanelOpen(agyManualToggle, !attempt.loopback_listening);
      }
      waitStatusEl.focus({ preventScroll: true });

      try {
        await openAntigravityBrowser(attempt);
      } catch (error) {
        if (attempt === state.antigravityAttempt) formError.textContent = getErrorMessage(error);
      }

      const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
      let netFailures = 0;
      while (attempt === state.antigravityAttempt) {
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        const waitMs =
          netFailures > 0 ? Math.min(15000, 1500 * Math.pow(2, netFailures - 1)) : 1500;
        await actions.waitWhileAwake(waitMs, pollDeadline);
        if (attempt !== state.antigravityAttempt) return;
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        let result: AntigravityPollResult;
        try {
          result = await state.api<AntigravityPollResult>(
            '/api/connections/antigravity/' + flow.id + '/poll',
            {}
          );
          netFailures = 0;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          netFailures += 1;
          if (attempt === state.antigravityAttempt) {
            formError.textContent = '节点连接中断，正在重试检查回调…';
          }
          continue;
        }
        if (attempt !== state.antigravityAttempt || result.pending) continue;
        completeAntigravityFlow(attempt, result);
        return;
      }
    } catch (error) {
      if (attempt === state.antigravityAttempt) {
        const msg = getErrorMessage(error);
        if (
          msg.includes('暂不支持 Google OAuth 直接登录') ||
          msg.includes('无法使用 Antigravity 登录') ||
          msg.includes('ASALE_OAUTH_CLIENT_SECRET_ANTIGRAVITY')
        ) {
          agySecretHint.hidden = false;
          formError.textContent = '';
        } else {
          formError.textContent = msg;
        }
      }
    } finally {
      if (attempt === state.antigravityAttempt) {
        cancelAntigravity();
        actions.updateProtocol();
      }
    }
  }

  agySubmitCallback.onclick = async (event: MouseEvent) => {
    const attempt = state.antigravityAttempt;
    if (!state.api || !attempt?.id) return;
    const btn =
      event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : agySubmitCallback;
    const raw = agyCallbackInput.value.trim();
    formError.textContent = '';
    if (!raw) {
      formError.textContent = '请先粘贴回调地址或授权码';
      return;
    }
    attempt.callbackController?.abort();
    const controller = new AbortController();
    attempt.callbackController = controller;
    btn.disabled = true;
    try {
      const body = raw.includes('://') || raw.includes('state=') ? { url: raw } : { code: raw };
      const res = await state.api<AntigravityCallbackResponse>(
        '/api/connections/antigravity/' + attempt.id + '/callback',
        body,
        controller.signal
      );
      if (attempt !== state.antigravityAttempt || controller.signal.aborted) return;
      agyCallbackInput.value = '';
      showAgyCallback(false);
      if (res?.connection) completeAntigravityFlow(attempt, res.connection);
    } catch (error) {
      if (attempt !== state.antigravityAttempt || controller.signal.aborted || isAbortError(error)) {
        return;
      }
      formError.textContent = getErrorMessage(error);
    } finally {
      if (attempt.callbackController === controller) attempt.callbackController = null;
      if (attempt === state.antigravityAttempt) btn.disabled = false;
    }
  };

  async function authorizeDevice(): Promise<void> {
    if (!state.api) return;
    const attempt: DeviceAttempt = {};
    state.deviceAttempt = attempt;
    formError.textContent = '';
    submitConnection.disabled = true;
    reauthorize.disabled = true;
    const browser = codexMethodRadios.value === 'browser';
    requireById<HTMLFieldSetElement>('codex-login-method').disabled = true;
    actions.setPolicyDisabled(true);
    labelInput.readOnly = true;
    try {
      const payload = {
        id: state.editing || null,
        label: labelInput.value.trim(),
        browser,
        network_policy: actions.readNetworkPolicy(),
      };
      const flow = await state.api<CodexStartResponse>('/api/connections/codex/start', payload);
      if (attempt !== state.deviceAttempt) {
        await state.api('/api/connections/codex/' + flow.id + '/cancel', {}).catch(() => {});
        return;
      }
      attempt.id = flow.id;
      const waitStatusEl = requireById('codex-wait-status');
      waitStatusEl.textContent = '等待 OpenAI 账号授权…';
      requireById('device-code-line').hidden = browser;
      if (codexManualToggle) {
        codexManualToggle.hidden = !browser;
        window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
      }
      attempt.url = browser ? flow.url : 'https://auth.openai.com/codex/device';
      requireById('connection-device-code').textContent = flow.code || '';
      resetCodexCopyButton();
      if (codexPendingHint) {
        if (!browser) {
          codexPendingHint.textContent = actions.isEmbeddedDesktop()
            ? '设备码已复制，请在授权页粘贴并确认。无法使用通行密钥时，选择「试试其他方式」。'
            : '设备码已复制，请在授权页粘贴并确认，完成后将自动保存。';
        } else {
          codexPendingHint.textContent = actions.isEmbeddedDesktop()
            ? '无法使用通行密钥时，选择「试试其他方式」。'
            : '已在新标签页打开 OpenAI 授权页，登录后将自动保存。';
        }
      }
      codexPendingBox.hidden = false;
      syncOAuthPendingVisibility();
      openBrowser.textContent = browser ? '返回授权窗口 ↗' : '打开 OpenAI 授权页 ↗';
      (browser ? waitStatusEl : openBrowser).focus({ preventScroll: true });
      if (!browser && flow.code && navigator.clipboard?.writeText) {
        void navigator.clipboard
          .writeText(flow.code)
          .then(() => {
            if (attempt === state.deviceAttempt) flashCodexCopyButton();
          })
          .catch(() => {});
      }
      try {
        await launchBrowser(attempt);
      } catch (error) {
        if (attempt === state.deviceAttempt) formError.textContent = getErrorMessage(error);
      }
      const pollDeadline = Date.now() + OAUTH_POLL_MAX_MS;
      const baseIntervalMs = Math.max(1500, (flow.interval || 2) * 1000);
      let netFailures = 0;
      while (attempt === state.deviceAttempt) {
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        const waitMs =
          netFailures > 0
            ? Math.min(15000, baseIntervalMs * Math.pow(2, netFailures - 1))
            : baseIntervalMs;
        await actions.waitWhileAwake(waitMs, pollDeadline);
        if (attempt !== state.deviceAttempt) return;
        if (Date.now() >= pollDeadline) {
          throw new Error('授权等待已超时，请重新发起授权');
        }
        let connection: CodexPollResult;
        try {
          connection = await state.api<CodexPollResult>(
            '/api/connections/codex/' + flow.id + '/poll',
            {}
          );
          netFailures = 0;
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          netFailures += 1;
          if (attempt === state.deviceAttempt) {
            formError.textContent = '节点连接中断，正在重试查询授权结果…';
          }
          continue;
        }
        if (attempt !== state.deviceAttempt || connection.pending) continue;
        closeAuthorizationWindow(attempt);
        state.deviceAttempt = null;
        if (codexCallbackInput) codexCallbackInput.value = '';
        showCodexCallback(false);
        if (codexManualToggle) window.modelcatVisuals?.setPanelOpen(codexManualToggle, false);
        codexPendingBox.hidden = true;
        requireById<HTMLFieldSetElement>('codex-login-method').disabled = false;
        actions.setPolicyDisabled(false);
        labelInput.readOnly = false;
        syncOAuthPendingVisibility();
        showSavedScreen(connection, Boolean(state.editing));
        return;
      }
    } catch (error) {
      if (attempt === state.deviceAttempt) formError.textContent = getErrorMessage(error);
    } finally {
      if (attempt === state.deviceAttempt) {
        cancelDevice();
        actions.updateProtocol();
      }
    }
  }

  reauthorize.onclick = () => {
    if (!actions.validatePolicyBeforeSubmit()) return;
    if (!form.reportValidity()) return;
    if (authSelect.value === 'antigravity') {
      if (!state.antigravityAttempt) void authorizeAntigravity();
    } else if (authSelect.value === 'claude_oauth') {
      if (!state.claudeAttempt) void authorizeClaude();
    } else if (!state.deviceAttempt) {
      void authorizeDevice();
    }
  };

  if (codexSubmitCallback) {
    codexSubmitCallback.onclick = async (event: MouseEvent) => {
      const attempt = state.deviceAttempt;
      if (!state.api || !attempt?.id || !codexCallbackInput) return;
      const btn =
        event.currentTarget instanceof HTMLButtonElement
          ? event.currentTarget
          : codexSubmitCallback;
      const raw = codexCallbackInput.value.trim();
      formError.textContent = '';
      if (!raw) {
        formError.textContent = '请先粘贴回调地址';
        return;
      }
      attempt.callbackController?.abort();
      const controller = new AbortController();
      attempt.callbackController = controller;
      btn.disabled = true;
      try {
        await state.api(
          '/api/connections/codex/' + attempt.id + '/callback',
          { url: raw },
          controller.signal
        );
        if (attempt !== state.deviceAttempt || controller.signal.aborted) return;
        codexCallbackInput.value = '';
        showCodexCallback(false);
        requireById('codex-wait-status').textContent = '已提交回调，正在完成授权…';
        actions.confirmChange('已提交回调，正在完成授权…');
      } catch (error) {
        if (attempt !== state.deviceAttempt || controller.signal.aborted || isAbortError(error)) {
          return;
        }
        formError.textContent = getErrorMessage(error);
      } finally {
        if (attempt.callbackController === controller) attempt.callbackController = null;
        if (attempt === state.deviceAttempt) btn.disabled = false;
      }
    };
  }

  requireById<HTMLFieldSetElement>('codex-login-method').onchange = () => actions.updateProtocol();

  actions.renderAntigravityMeta = renderAntigravityMeta;
  actions.renderClaudeMeta = renderClaudeMeta;
  actions.showAgyCallback = showAgyCallback;
  actions.showCodexCallback = showCodexCallback;
  actions.showClaudeCode = showClaudeCode;
  actions.syncOAuthPendingVisibility = syncOAuthPendingVisibility;
  actions.cancelDevice = cancelDevice;
  actions.cancelAntigravity = cancelAntigravity;
  actions.cancelClaude = cancelClaude;
  actions.cancelActiveOAuth = cancelActiveOAuth;
  actions.authorizeClaude = authorizeClaude;
  actions.authorizeAntigravity = authorizeAntigravity;
  actions.authorizeDevice = authorizeDevice;
  actions.showSavedScreen = showSavedScreen;
}
