// Constants, connection predicates, DOM/storage/clipboard utils, stream parser,
// and backwards-compatible re-exports from ./model-utils and ./formatters.

import type {
  ApiError,
  EgressMode,
  ExtendedConnectionItem,
  OfficialApiPreset,
  OfficialApiProvider,
  PickerGroup,
  SourceFilter,
  ToolbarActionMeta,
  TrialPayload,
  TrialTiming,
} from './types';

export * from './model-utils';
export * from './formatters';

export const DEFAULT_CAT_GATEWAY_URL = 'https://token.opendot.pro';

export const CAT_SUMMARY_TTL_MS = 60_000;
export const CAT_SUMMARY_ERROR_BACKOFF_MS = 5_000;
export const CAT_AUTO_REFRESH_COOLDOWN_MS = 20_000;
export const CAT_RELAY_REGIONS_TTL_MS = 60_000;
export const OAUTH_POLL_MAX_MS = 10 * 60 * 1000;
export const LOCAL_SAVE_POLL_MAX_MS = 10 * 60 * 1000;
export const TRIAL_LAST_MODEL_KEY = 'modelcat.trial.lastModel';
export const CLIENT_CONNECT_LAST_MODEL_PREFIX = 'modelcat.clientConnect.lastModel.';

export const EGRESS_MODE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  cat_relay: '使用所选区域的固定出口，无需本机代理。',
  dedicated_proxy: '为此来源单独设置代理地址，不使用系统代理。',
  inherit_workspace: '跟随「设置」中的默认代理；未设置时直接连接。',
  direct: '不使用任何代理，直接连接模型服务。',
};

export const TOOLBAR_ACTION_META: Readonly<Record<SourceFilter, ToolbarActionMeta>> = {
  all: { label: '添加来源', icon: 'plus', category: 'picker' },
  cat_platform: { label: '添加 CAT 平台', icon: 'plus', category: 'cat_platform' },
  subscription: { label: '添加订阅账号', icon: 'plus', category: 'picker:oauth' },
  api_key: { label: '添加 API Key', icon: 'plus', category: 'picker:api_key' },
  local: { label: '添加本地模型', icon: 'plus', category: 'ollama' },
};

export const SOURCE_FILTER_LABELS: Readonly<Record<SourceFilter, string>> = {
  all: '全部来源',
  cat_platform: 'CAT 平台',
  subscription: '订阅账号',
  api_key: 'API Key',
  local: '本地模型',
};

export const OFFICIAL_API_PRESETS: Readonly<Record<OfficialApiProvider, OfficialApiPreset>> = {
  openai: {
    provider: 'openai',
    auth: 'key',
    protocol: 'responses',
    base: 'https://api.openai.com/v1',
    defaultLabel: 'OpenAI 官方 API',
    keyPlaceholder: 'sk-...',
    hint: 'OpenAI 官方 Responses 端点（https://api.openai.com/v1），可在本机调用或映射到 CAT。',
  },
  anthropic: {
    provider: 'anthropic',
    auth: 'key',
    protocol: 'messages',
    base: 'https://api.anthropic.com/v1',
    defaultLabel: 'Anthropic 官方 API',
    keyPlaceholder: 'sk-ant-...',
    hint: 'Anthropic 官方 Messages 端点（https://api.anthropic.com/v1），可在本机调用或映射到 CAT。',
  },
  gemini: {
    provider: 'gemini',
    auth: 'gemini_api_key',
    protocol: 'gemini_api_key',
    base: 'https://generativelanguage.googleapis.com',
    defaultLabel: 'Gemini 官方 API',
    keyPlaceholder: 'AIza...',
    hint: 'Google Gemini 官方端点（https://generativelanguage.googleapis.com），可在本机调用或映射到 CAT。',
  },
};

export const OFFICIAL_API_DEFAULT_LABELS: ReadonlySet<string> = new Set(
  Object.values(OFFICIAL_API_PRESETS).map((p) => p.defaultLabel)
);

export function matchOfficialApiPreset(
  base: string | null | undefined,
  protocol?: string | null
): OfficialApiPreset | null {
  const normalized = String(base || '').trim().replace(/\/+$/, '').toLowerCase();
  if (!normalized) {
    return protocol === 'gemini_api_key' ? OFFICIAL_API_PRESETS.gemini : null;
  }
  try {
    const parsed = new URL(normalized);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.replace(/\/+$/, '').toLowerCase();
    if (
      host === 'generativelanguage.googleapis.com' &&
      (path === '' || path === '/v1' || path === '/v1beta')
    ) {
      return OFFICIAL_API_PRESETS.gemini;
    }
    if (host === 'api.openai.com' && (path === '' || path === '/v1')) {
      return OFFICIAL_API_PRESETS.openai;
    }
    if (host === 'api.anthropic.com' && (path === '' || path === '/v1')) {
      return OFFICIAL_API_PRESETS.anthropic;
    }
  } catch {
    // ignore malformed URL
  }
  return null;
}

export function isAntigravity(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'antigravity';
}

export function isGeminiKey(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'gemini_api_key';
}

export function isClaudeOauth(c: ExtendedConnectionItem | null | undefined): boolean {
  return Boolean(c?.source_kind === 'oauth_claude' || (c?.oauth && c?.protocol === 'messages'));
}

export function isCodexOauth(c: ExtendedConnectionItem | null | undefined): boolean {
  return Boolean(c?.oauth && c?.protocol !== 'antigravity' && !isClaudeOauth(c));
}

export function isLoopbackBaseUrl(base: string | undefined | null): boolean {
  const raw = String(base || '').trim();
  if (!raw) return false;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  const host = parsed.hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  return (
    host === '127.0.0.1' ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1'
  );
}

export function isLocalOllama(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'ollama';
}

export function isCatPlatform(c: ExtendedConnectionItem | null | undefined): boolean {
  return c?.protocol === 'cat_platform';
}

export function isLocalModelConnection(c: ExtendedConnectionItem | null | undefined): boolean {
  if (!c) return false;
  if (c.protocol === 'ollama') return true;
  if (isCatPlatform(c)) return false;
  if (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c)) return false;
  return isLoopbackBaseUrl(c.base);
}

export function isSubscription(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isLocalModelConnection(c) && (isAntigravity(c) || isCodexOauth(c) || isClaudeOauth(c));
}

export function isApiKey(c: ExtendedConnectionItem | null | undefined): boolean {
  return !isCatPlatform(c) && !isSubscription(c) && !isLocalModelConnection(c);
}

export function sourceFilterForConnection(
  c: ExtendedConnectionItem | null | undefined
): Exclude<SourceFilter, 'all'> {
  if (isCatPlatform(c)) return 'cat_platform';
  if (isSubscription(c)) return 'subscription';
  if (isLocalModelConnection(c)) return 'local';
  return 'api_key';
}

export function normalizeSource(next: string | null | undefined): SourceFilter {
  if (next === 'cat' || next === 'cat_platform') return 'cat_platform';
  if (next === 'codex' || next === 'agy' || next === 'subscription') return 'subscription';
  if (next === 'custom' || next === 'api_key') return 'api_key';
  if (next === 'local') return 'local';
  return 'all';
}

export function pickerGroupForCategory(category: string | undefined): PickerGroup {
  if (category === 'codex' || category === 'claude' || category === 'agy') return 'oauth';
  if (category === 'official_api' || category === 'custom') return 'api_key';
  return 'root';
}

export function isOfficialApiProvider(value: string | undefined): value is OfficialApiProvider {
  return value === 'openai' || value === 'anthropic' || value === 'gemini';
}

export function isEgressMode(value: string | undefined): value is EgressMode {
  return (
    value === 'cat_relay' ||
    value === 'dedicated_proxy' ||
    value === 'inherit_workspace' ||
    value === 'direct'
  );
}

export function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const msg = (error as { message?: unknown }).message;
    if (typeof msg === 'string') return msg;
  }
  return String(error);
}

export function asApiError(error: unknown): ApiError {
  if (error instanceof Error) return error as ApiError;
  return new Error(getErrorMessage(error)) as ApiError;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function requireById<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required element #${id}`);
  return el as T;
}

export function requireQuery<T extends Element = HTMLElement>(
  root: ParentNode,
  selector: string
): T {
  const el = root.querySelector(selector);
  if (!el) throw new Error(`Missing required element matching ${selector}`);
  return el as T;
}

export function requireValue<T>(value: T | null, label: string): T {
  if (value === null) throw new Error(`Missing required ${label}`);
  return value;
}

export function node<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

export function button(
  text: string,
  handler: (event: MouseEvent) => void,
  icon?: string
): HTMLButtonElement {
  const control = node('button', text);
  control.type = 'button';
  if (icon) window.modelcatVisuals?.setIcon(control, icon);
  control.addEventListener('click', handler);
  return control;
}

export function readStorageItem(key: string): string {
  try {
    return localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

export function writeStorageItem(key: string, value: string): void {
  if (!value) return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Ignore storage failures in private/restricted webviews.
  }
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall back to execCommand copy below.
    }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.top = '-9999px';
  ta.style.left = '-9999px';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  try {
    ta.focus();
    ta.select();
    return Boolean(document.execCommand?.('copy'));
  } catch {
    return false;
  } finally {
    ta.remove();
  }
}

export async function readTrialResponse(
  response: Response,
  output: HTMLElement,
  started: number,
  onFirstChunk: () => void,
  onChunk: () => void
): Promise<TrialTiming> {
  let first: number | undefined;
  let last: number | undefined;
  let tokens: number | undefined;
  let limited = false;
  let incomplete = false;
  let incompleteReason = '';
  let terminal = false;
  const limit = response.headers.get('x-modelcat-output-limit');

  function metadata(value: TrialPayload): void {
    tokens =
      value.usage?.output_tokens ??
      value.usage?.completion_tokens ??
      value.usageMetadata?.candidatesTokenCount ??
      tokens;
    const deltaStopReason =
      typeof value.delta === 'object' && value.delta !== null ? value.delta.stop_reason : undefined;
    limited ||=
      value.stop_reason === 'max_tokens' ||
      deltaStopReason === 'max_tokens' ||
      value.choices?.[0]?.finish_reason === 'length' ||
      value.incomplete_details?.reason === 'max_output_tokens' ||
      value.candidates?.[0]?.finishReason === 'MAX_TOKENS';
    if (value.incomplete_details?.reason) {
      incompleteReason = String(value.incomplete_details.reason);
    }
  }

  function append(text: string): void {
    if (!text) return;
    last = performance.now();
    if (first == null) {
      first = last;
      onFirstChunk();
      output.replaceChildren(document.createTextNode(''));
    }
    const textNode = output.firstChild;
    if (textNode instanceof Text) {
      textNode.appendData(text);
    } else {
      output.append(document.createTextNode(text));
    }
    onChunk();
  }

  function extractGeminiText(payload: TrialPayload | undefined): string {
    const parts = payload?.candidates?.[0]?.content?.parts;
    return Array.isArray(parts)
      ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';
  }

  function eventData(raw: string): void {
    if (raw === '[DONE]') {
      terminal = true;
      return;
    }
    const event = JSON.parse(raw) as TrialPayload;
    if (event.error || event.type === 'response.failed') {
      const rawErr = event.error?.message || event.response?.error?.message || '模型返回错误';
      const formatted = window.modelcatFormatApiError
        ? window.modelcatFormatApiError(rawErr)
        : rawErr;
      throw new Error(formatted);
    }
    const unwrapped = event.response || event;
    metadata(unwrapped);
    if (event.type === 'response.incomplete') {
      incomplete = true;
    }
    const choice = unwrapped.choices?.[0];
    const unwrappedDeltaText =
      typeof unwrapped.delta === 'object' && unwrapped.delta !== null ? unwrapped.delta.text : '';
    const outputTextDelta =
      event.type === 'response.output_text.delta' && typeof event.delta === 'string'
        ? event.delta
        : '';
    append(
      choice?.delta?.content ||
        unwrappedDeltaText ||
        outputTextDelta ||
        extractGeminiText(unwrapped)
    );
    terminal ||=
      Boolean(choice?.finish_reason) ||
      Boolean(unwrapped.candidates?.[0]?.finishReason) ||
      (typeof event.type === 'string' &&
        ['message_stop', 'response.completed', 'response.incomplete'].includes(event.type));
  }

  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    if (!response.body) {
      throw new Error('回复流不可用');
    }
    const stream = response.body.getReader();
    const decoder = new TextDecoder();
    let pending = '';
    let data: string[] = [];
    const line = (value: string): void => {
      if (value.startsWith('data:')) data.push(value.slice(5).trimStart());
      if (!value && data.length) {
        eventData(data.join('\n'));
        data = [];
      }
    };
    try {
      for (;;) {
        const { value, done } = await stream.read();
        pending += decoder.decode(value, { stream: !done });
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() ?? '';
        for (const entry of lines) line(entry);
        if (done) break;
      }
      line(pending);
      line('');
      if (!terminal) throw new Error('回复流提前结束');
    } finally {
      await stream.cancel().catch(() => {});
      stream.releaseLock();
    }
  } else {
    const value = (await response.json()) as TrialPayload;
    const unwrapped = value.response || value;
    metadata(unwrapped);
    if (unwrapped.status === 'incomplete') incomplete = true;
    output.textContent =
      unwrapped.choices?.[0]?.message?.content ||
      unwrapped.content
        ?.filter((i) => i.type === 'text')
        .map((i) => i.text ?? '')
        .join('\n') ||
      unwrapped.output_text ||
      unwrapped.output
        ?.flatMap((i) => i.content || [])
        .filter((i) => i.type === 'output_text')
        .map((i) => i.text ?? '')
        .join('\n') ||
      extractGeminiText(unwrapped) ||
      JSON.stringify(value, null, 2);
  }

  return {
    total: performance.now() - started,
    first: first == null ? null : first - started,
    perToken:
      tokens !== undefined && tokens > 1 && last !== undefined && first !== undefined && last > first
        ? (last - first) / (tokens - 1)
        : null,
    tokens,
    limit,
    limited,
    incomplete,
    incompleteReason,
  };
}
