import type {
    CatAccountSummary,
    ConnectionItem,
    NodeSnapshot,
    NonChatModelFilters,
    RequestRecord,
} from '../types';

export interface RuntimeHealth {
    target_mode?: string;
    ssh_host_name?: string;
    vm_running?: boolean | null;
    node_running?: boolean | null;
    agent_running?: boolean | null;
    docker_ready?: boolean | null;
    issue?: string;
    [key: string]: unknown;
}

export interface NodeBindingInfo {
    node_id?: string;
    gateway_url?: string;
    [key: string]: unknown;
}

export interface NodeRuntimeInfo {
    connection: string;
    active: number;
    now?: number;
    last_error?: string | null;
    retry_at?: number | null;
    connecting_since?: number | null;
    [key: string]: unknown;
}

export interface WarmupConfig {
    enabled?: boolean;
    hours?: number[];
    [key: string]: unknown;
}

export interface WarmupLastResult {
    message?: string;
    [key: string]: unknown;
}

export interface WarmupStatus {
    enabled?: boolean;
    hours?: number[];
    running?: boolean;
    last_run_at?: number | null;
    last_result?: WarmupLastResult | null;
    [key: string]: unknown;
}

export interface WorkspaceConfig extends Record<string, unknown> {
    upstream_proxy?: string;
    concurrency?: number;
    proxy_mode?: string;
    claude_api_direct?: boolean;
    private_bridge_paused?: boolean;
    cat_relay?: {
        gateway_url?: string;
        [key: string]: unknown;
    };
    warmup?: WarmupConfig;
}

export interface WorkspaceConnectionItem extends ConnectionItem {
    private_bridge_eligible?: boolean;
    source_kind?: string;
    oauth?: unknown;
    network_policy?: {
        mode?: string;
        [key: string]: unknown;
    };
}

export interface WorkspaceNodeSnapshot extends NodeSnapshot {
    config: WorkspaceConfig;
    runtime: NodeRuntimeInfo;
    binding?: NodeBindingInfo | null;
    connections?: WorkspaceConnectionItem[];
    records?: RequestRecord[];
    ollama_models?: string[];
    local_models?: string[];
    local_aliases?: Record<string, string>;
    scoped_route_prefixes?: boolean;
    vm_workspace?: boolean;
    private_bridge_enabled_count?: number;
    warmup_status?: WarmupStatus;
    non_chat_filters?: NonChatModelFilters | null;
}

export interface ActivityRequestRecord extends RequestRecord {
    gateway?: unknown;
}

export interface ActivityResponse {
    active: number;
    requests?: ActivityRequestRecord[];
    recent?: RequestRecord[];
    gateway?: Partial<NodeRuntimeInfo> | null;
}

export interface TrafficSample {
    rx: number;
    tx: number;
    [key: string]: unknown;
}

export interface TrafficData {
    samples: TrafficSample[];
    axisLimit?: number;
    totals?: { rx: number; tx: number };
    [key: string]: unknown;
}

export interface CatRelayConfig {
    ready?: boolean;
    has_api_key?: boolean;
    token_source?: string;
    api_key_masked?: string | null;
    gateway_url?: string | null;
    effective_gateway_url?: string | null;
    bound?: boolean;
    bound_gateway?: string | null;
    bound_gateway_url?: string | null;
    bound_node_id?: string | null;
    private_bridge_paused?: boolean;
    private_bridge_enabled_count?: number;
    [key: string]: unknown;
}

export interface CatRelayRegion {
    id: string;
    label?: string;
    [key: string]: unknown;
}

export interface CatRelayRegionsResponse {
    ok?: boolean;
    configured?: boolean;
    enabled?: boolean;
    default_region?: string | null;
    regions?: CatRelayRegion[];
    error?: string;
    [key: string]: unknown;
}

export interface CatEgressProfile {
    ok?: boolean;
    mode?: string;
    tier?: string;
    region?: string | null;
    singbox_ready?: boolean;
    quota_bytes?: number | string | null;
    bonus_quota_bytes?: number | string | null;
    used_bytes?: number | string | null;
    bandwidth_mbps?: number | string | null;
    expires_at?: string | null;
    error_code?: string | null;
    error?: string | null;
    tun_conflict?: string | null;
    [key: string]: unknown;
}

export interface CatEgressCheckResponse {
    ok?: boolean;
    mode?: string;
    egress_ip?: string;
    egress_loc?: string;
    latency_ms?: number | string;
    tun_conflict?: string;
    error?: string;
    [key: string]: unknown;
}

export interface StandaloneEgressProxyStatus {
    proxy_url?: string | null;
    starting?: boolean;
    _error?: boolean;
    [key: string]: unknown;
}

export interface CatSuspendedEgressInfo {
    kind: 'no_seat' | 'quota' | 'expired' | 'offline' | 'suspended';
    badge: string;
    badgeTone: string;
    dotTone: string;
    alertTone: string;
    defaultMessage: string;
    actionLabel: string;
}

export interface CatEgressTrafficModel {
    usageText: string;
    pctText: string;
    metaParts: string[];
    tone: 'ok' | 'warn' | 'danger';
    clampedPct: number;
    visualPct: number;
    breakdownTitle: string;
    expiringSoon: boolean;
    needsRenewal: boolean;
}

export interface CatAccountSummaryPayload extends CatAccountSummary {
    used_usd?: number | null;
    total_recharged_usd?: number | null;
    self_free_count?: number;
    market_paid_count?: number;
    balance_auth_failed?: boolean;
    error?: string | null;
    bound?: boolean;
    bound_node_id?: string | null;
    bound_gateway_url?: string | null;
    bound_gateway?: string | null;
    private_bridge_paused?: boolean;
    private_bridge_enabled_count?: number;
    local_bridge_bound?: boolean;
    local_bridge_paused?: boolean;
    local_bridge_node_id?: string | null;
    [key: string]: unknown;
}

export interface CatLocalBridgeState {
    bound: boolean;
    bound_node_id: string | null;
    bound_gateway_url: string | null;
    private_bridge_paused: boolean;
    private_bridge_enabled_count: number;
}

export interface LastGoodCatSummary {
    keyMask: string;
    gateway: string;
    summary: CatAccountSummaryPayload;
    syncedAt: number;
}

export interface BindingCertificateData {
    gateway_url: string;
    node_id: string;
    node_secret: string;
    gateway_public_key: string;
    currency: string;
    [key: string]: unknown;
}

export type ParsedBindingCertificate =
    | { ok: true; data: BindingCertificateData; preview: string; empty?: false; error?: '' }
    | { ok: false; empty: boolean; error: string };

export interface SoftwareUpdateReport {
    current_version?: string;
    latest_version?: string;
    update_available?: boolean;
    platform_supported?: boolean;
    target?: string;
    notes?: string;
    can_apply?: boolean;
    cannot_apply_reason?: string;
    asset_sha256?: string;
    error?: string;
    [key: string]: unknown;
}

export interface SoftwareUpdateApplyResponse {
    message?: string;
    version?: string;
    [key: string]: unknown;
}

export interface GuestOrigin {
    page: string | undefined;
    scroll: number;
    triggerId: string | undefined;
    node: string | undefined;
}

export interface CatSaveStatusAction {
    label: string;
    href?: string;
    className?: string;
    onClick?: () => void;
}

export interface WorkspaceApiError extends Error {
    code: string;
    egress_reason: string;
    status: number;
}

export interface WarmupRunResponse {
    result?: WarmupLastResult;
    last_result?: WarmupLastResult;
    [key: string]: unknown;
}
