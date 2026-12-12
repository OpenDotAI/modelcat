// Strict TypeScript domain contracts for the Connections & Model Trial module.

import type {
  ConnectionItem,
  ConnectionModel,
  ModelChoice,
  RequestRecord,
} from '../types';

export interface SellerApiClient {
  <T = unknown>(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    readResponse?: (response: Response) => Promise<T>
  ): Promise<T>;
  put?<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T>;
  delete?<T = unknown>(path: string, signal?: AbortSignal): Promise<T>;
}

export interface ApiError extends Error {
  code?: string;
  status?: number;
  egress_reason?: string;
}

export type SourceFilter = 'all' | 'cat_platform' | 'subscription' | 'api_key' | 'local';

export type DrawerCategory =
  | ''
  | 'cat_platform'
  | 'agy'
  | 'codex'
  | 'claude'
  | 'official_api'
  | 'custom'
  | 'ollama';

export type PickerGroup = '' | 'root' | 'oauth' | 'api_key';

export type OfficialApiProvider = 'openai' | 'anthropic' | 'gemini';

export type CatKeyMode = 'global' | 'override';

export type EgressMode = 'cat_relay' | 'dedicated_proxy' | 'inherit_workspace' | 'direct';

export type OAuthProvider = 'codex' | 'antigravity' | 'claude';

export interface OfficialApiPreset {
  provider: OfficialApiProvider;
  auth: 'key' | 'gemini_api_key';
  protocol: 'responses' | 'messages' | 'gemini_api_key';
  base: string;
  defaultLabel: string;
  keyPlaceholder: string;
  hint: string;
}

export interface ToolbarActionMeta {
  label: string;
  icon: string;
  category: string;
}

export interface NetworkPolicy {
  mode?: EgressMode | string;
  strict_egress_lock?: boolean;
  proxy_url?: string;
  gateway_url?: string;
  region?: string;
  account_slot?: string;
  ip_probe_url?: string;
}

export interface PoolHealth {
  status?: string;
  auth_failed?: boolean;
  cooldown_until?: number | null;
  retry_after_secs?: number | null;
}

export interface AntigravityMeta {
  email?: string;
  project?: string;
  tier?: string;
  expires_at?: number;
  quota_updated_at?: number | null;
  remaining_fraction?: Record<string, number> | null;
  model_resets?: Record<string, number> | null;
}

export interface QuotaWindowSnapshot {
  primary_used_percent?: number | null;
  primary_reset_at?: number | null;
  secondary_used_percent?: number | null;
  secondary_reset_at?: number | null;
  observed_at?: number | null;
}

export interface ClaudeMeta {
  email?: string;
  org_id?: string;
  tier?: string;
  plan?: string;
  expires_at?: number;
}

export interface ExtendedConnectionModel extends ConnectionModel {
  online?: boolean;
  invoke_model?: string;
  route_scope?: string | null;
  bare_model?: string | null;
  auto_model?: string | null;
}

export interface ExtendedConnectionItem extends ConnectionItem {
  oauth?: boolean;
  source_kind?: string;
  plan?: string;
  cat_key_masked?: string;
  has_cat_key?: boolean;
  has_cat_relay_key?: boolean;
  private_bridge_eligible?: boolean;
  private_bridge_ineligible_reason?: string;
  model_check_failed?: boolean;
  network_policy?: NetworkPolicy | null;
  pool_health?: PoolHealth | null;
  antigravity_meta?: AntigravityMeta | null;
  claude_meta?: ClaudeMeta | null;
  quota_snapshot?: QuotaWindowSnapshot | null;
  models?: ExtendedConnectionModel[];
}

export interface ExtendedRequestRecord extends RequestRecord {
  source_id?: string;
  trace?: string;
  http_status?: number;
}

export interface ConnectionTestResult {
  ok: boolean;
  status?: string;
  egress_ip?: string;
  proxy_latency_ms?: number | null;
  egress_proxy?: string;
  strict_egress_lock?: boolean;
  egress_mode?: string;
  ttft_ms?: number | null;
  total_ms?: number | null;
  http_status?: number | null;
  cooldown_until?: number | null;
  retry_after_secs?: number | null;
  model_tested?: string;
  project?: string;
  error?: string;
}

export interface TestResultEntry {
  result?: ConnectionTestResult;
  error?: string;
  at: number;
}

export interface CatAccountSummary {
  configured?: boolean;
  gateway_url?: string;
  display_name?: string | null;
  balance_ok?: boolean;
  balance_usd?: number | null;
  remaining_usd?: number | null;
  currency?: string;
  unlimited?: boolean;
  preferences_ok?: boolean;
  allow_paid_fallback?: boolean;
  models_synced?: boolean;
}

export interface CatSummaryCacheEntry {
  data: CatAccountSummary | null;
  expiresAt: number;
  pending: boolean;
  seq: number;
}

export interface CatRelayConfig {
  ready?: boolean;
  gateway_url?: string;
  effective_gateway_url?: string;
  api_key_masked?: string;
  token_source?: string;
  has_api_key?: boolean;
}

export interface CatRelayRegionItem {
  id?: string;
  label?: string;
  count?: number;
}

export interface CatRelayRegionsResponse {
  ok?: boolean;
  configured?: boolean;
  enabled?: boolean;
  regions?: CatRelayRegionItem[];
  default_region?: string;
  error?: string;
}

export interface ProtocolInfo {
  badge: string;
  tone: string;
  icon: string;
}

export type ProviderBrandKey = 'openai' | 'anthropic' | 'google' | 'cat' | 'local' | 'custom';

export interface ProviderBrandInfo {
  key: ProviderBrandKey;
  glyph: string;
  label: string;
}

export type QuotaChipTone = 'ok' | 'warn' | 'danger';

export interface QuotaChipInfo {
  id: string;
  label: string;
  pct: number;
  valueText: string;
  tone: QuotaChipTone;
  tooltip: string;
  resetLabel: string;
  compactResetLabel: string;
  resetClockLabel: string;
}

export type TierBadgeTone = 'ultra' | 'pro' | 'free' | 'neutral';

export interface TierBadgeInfo {
  text: string;
  title: string;
  tone: TierBadgeTone;
}

export interface ConnectionScopeInfo {
  label: string;
  scope: string;
  title: string;
}

export interface ProxyChipInfo {
  text: string;
  strict: boolean;
}

export interface PoolHealthInfo {
  label: string;
  state: 'disabled' | 'failed' | 'pending' | 'ok';
  cooldownUntil: number | null;
}

export interface TestStatusMeta {
  label: string;
  state: 'ok' | 'pending' | 'failed';
}

export interface CatModelPriceTag {
  text: string;
  rate?: string;
  kind: 'self-free' | 'market-paid';
}

export interface DeviceAttempt {
  id?: string;
  url?: string;
  callbackController?: AbortController | null;
}

export interface AntigravityAttempt {
  id?: string;
  url?: string;
  redirect_uri?: string;
  loopback_listening?: boolean;
  callbackController?: AbortController | null;
}

export interface ClaudeAttempt {
  id?: string;
  url?: string;
  completeController?: AbortController | null;
}

export interface CodexStartResponse {
  id: string;
  url?: string;
  code?: string;
  interval?: number;
}

export interface CodexPollResult extends ExtendedConnectionItem {
  pending?: boolean;
}

export interface AntigravityStartResponse {
  id: string;
  url?: string;
  redirect_uri?: string;
  loopback_listening?: boolean;
}

export interface AntigravityBrowserInfo {
  authorize_url?: string;
  url?: string;
  redirect_uri?: string;
  proxy_display?: string;
  proxy?: string;
}

export interface AntigravityPollResult extends ExtendedConnectionItem {
  pending?: boolean;
}

export interface AntigravityCallbackResponse {
  connection?: ExtendedConnectionItem;
}

export interface ClaudeStartResponse {
  session_id: string;
  authorize_url: string;
}

export interface ClaudeCompleteResponse {
  connection?: ExtendedConnectionItem;
}

export interface TrialTiming {
  total: number;
  first: number | null;
  perToken: number | null;
  tokens: number | undefined;
  limit: string | null;
  limited: boolean;
  incomplete: boolean;
  incompleteReason: string;
}

export interface TrialPayloadContentPart {
  type?: string;
  text?: string;
}

export interface TrialPayloadOutputItem {
  content?: TrialPayloadContentPart[];
}

export interface TrialPayloadChoice {
  delta?: { content?: string };
  message?: { content?: string };
  finish_reason?: string | null;
}

export interface TrialPayloadCandidate {
  content?: { parts?: Array<{ text?: unknown }> };
  finishReason?: string | null;
}

export interface TrialPayload {
  type?: string;
  status?: string;
  error?: { message?: string };
  response?: TrialPayload;
  usage?: {
    output_tokens?: number;
    completion_tokens?: number;
  };
  usageMetadata?: {
    candidatesTokenCount?: number;
  };
  stop_reason?: string;
  delta?: {
    stop_reason?: string;
    text?: string;
  } | string;
  incomplete_details?: {
    reason?: string;
  };
  choices?: TrialPayloadChoice[];
  candidates?: TrialPayloadCandidate[];
  content?: TrialPayloadContentPart[];
  output_text?: string;
  output?: TrialPayloadOutputItem[];
}

export interface DebugTarget extends Partial<ModelChoice> {
  id: string;
}

export interface LocalClientGuide {
  clientName: string;
  baseUrl: string;
  modelId: string;
}

export interface CatRelayConfigChangeDetail {
  kind: 'config' | 'bridge' | 'binding';
}

export type OpenCatRelaySettingsHandler = (section?: string) => void;
export type CatRelayConfigChangedHandler = (detail?: CatRelayConfigChangeDetail) => void;

export interface ConnectionSavePayload {
  label: string;
  protocol: string;
  base?: string;
  key?: string;
  cat_key_mode?: CatKeyMode;
  network_policy?: NetworkPolicy;
  enabled?: boolean;
}
