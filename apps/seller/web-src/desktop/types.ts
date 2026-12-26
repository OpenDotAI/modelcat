import type { NavPage } from '../types';

export type DockingState = 'idle' | 'active' | 'settling';
export type DockingScope = 'stage' | 'window';
export type TargetModeKind = 'local_host' | 'remote_vps' | 'legacy_vm';
export type SettingsTab = 'cat' | 'general' | 'shortcuts' | 'update';
export type AppearanceMode = 'system' | 'light' | 'dark';

export interface MenuBarPreference {
    enabled: boolean;
    supported: boolean;
}

export interface HostDownloadDirInfo {
    path: string;
    displayPath: string;
    isDefault: boolean;
    defaultPath: string;
}

export interface HostDownloadFileResult {
    savedPath: string;
    fileName: string;
    bytesWritten: number;
}

export interface HostExternalEditorOption {
    id: string;
    label: string;
    installed: boolean;
    supportsRemoteSsh: boolean;
}

export interface HostExternalEditorInfo {
    editorId: string;
    editorLabel: string;
    customApp?: string | null;
    availableEditors: HostExternalEditorOption[];
}

export interface HostOpenExternalFileResult {
    mode: string;
    editorLabel: string;
    targetDisplay: string;
}
export type HostProxyMode = 'auto' | 'off' | 'custom';
export type RefreshButtonState = 'idle' | 'spinning' | 'done' | 'error';
export type BindingPanelMode = '' | 'file' | 'paste';
export type VmLimitKey = 'cpus' | 'memory_gib' | 'disk_gib';

export interface DesktopNavigationApi {
    pageFor(id: string | null | undefined): NavPage | null | undefined;
    resolvePageId?(id: string, fallback?: string): string;
    select(id: string, focus?: boolean, networkOrigin?: string): void;
    onNavigate(handler: (destination: string) => void): void;
    setTerminalBadge?(opts?: {
        count?: number;
        unread?: boolean;
        blockedCount?: number;
        doneCount?: number;
        workingCount?: number;
    }): void;
}

export interface NavigationOrigin {
    page: string;
    scroll: number;
    trigger?: HTMLElement | null;
}

export interface OpenPageOptions {
    section?: string;
}

export interface OpenSettingsTabOptions {
    focusTab?: boolean;
    preserveScroll?: boolean;
}

export interface RuntimeHealth {
    vm_running?: boolean;
    node_running?: boolean;
    target_mode?: string;
    [key: string]: unknown;
}

export interface HostTargetView {
    mode: TargetModeKind;
    active_url?: string | null;
    token?: string | null;
    bind?: string | null;
    remote_url?: string | null;
    remote_label?: string | null;
    has_remote_token?: boolean;
    healthy?: boolean;
    [key: string]: unknown;
}

export type HostTargetSetMode =
    | { mode: 'local_host'; bind: string }
    | { mode: 'remote_vps'; base_url: string; label: string | null };

export interface WorkspaceArrivalTarget {
    left: number;
    top: number;
    width: number;
    height: number;
    borderColor: string;
}

export interface WorkspaceArrivalHandle {
    cleanup(): void;
    finishEarly(): void;
}

export interface GuestMessage {
    type?: string;
    initial?: unknown;
    requestId?: unknown;
    attempt?: unknown;
    provider?: unknown;
    page?: string;
    arrival?: WorkspaceArrivalTarget;
    kind?: string;
    count?: number;
    unread?: boolean;
    blockedCount?: number;
    doneCount?: number;
    workingCount?: number;
    focus?: boolean;
    restore?: NavigationOrigin;
    origin?: NavigationOrigin;
    traceReturn?: boolean;
    section?: string;
    action?: string;
    handled?: boolean;
    stage?: number;
    reason?: string;
    text?: unknown;
    payload?: unknown;
    slotId?: unknown;
    hostId?: unknown;
    sessionId?: unknown;
    activateSidebar?: unknown;
    renderer?: unknown;
    path?: unknown;
    cwd?: unknown;
    suggestedName?: unknown;
    [key: string]: unknown;
}

export interface VmLimits {
    cpus: number;
    memory_gib: number;
    disk_gib: number;
}

export interface VmResourcesResponse {
    limits: VmLimits;
    current: VmLimits;
    max_cpu: number;
    max_memory: number;
    min_disk: number;
}

export interface HostLocalCatBridgeInput {
    bound?: boolean;
    bound_node_id?: string | null;
    bound_node_name?: string | null;
    bound_gateway_url?: string | null;
    bound_gateway?: string | null;
    runtime_connection?: string | null;
    private_bridge_paused?: boolean;
    private_bridge_enabled_count?: number;
    private_bridge_model_count?: number;
    private_bridge_sample_model?: string | null;
    private_bridge_sample_wire?: string | null;
}

export interface HostLocalCatBridgeState {
    bound: boolean;
    bound_node_id: string | null;
    bound_node_name: string | null;
    bound_gateway_url: string | null;
    runtime_connection: string;
    private_bridge_paused: boolean;
    private_bridge_enabled_count: number;
    private_bridge_model_count: number;
    private_bridge_sample_model: string | null;
    private_bridge_sample_wire: string | null;
}

export interface HostBridgeQuickBindResponse {
    ok: boolean;
    node_id?: string | null;
    node_name?: string | null;
    gateway_url?: string | null;
    currency?: string | null;
    reused?: boolean;
}

export interface HostCatRelayConfig extends HostLocalCatBridgeInput {
    gateway_url?: string | null;
    effective_gateway_url?: string | null;
    token_source?: string | null;
    api_key_masked?: string | null;
    has_api_key?: boolean;
    has_quick_bind_credential?: boolean;
    ready?: boolean;
    [key: string]: unknown;
}

export interface HostCatSaveAction {
    label: string;
    href?: string;
    className?: string;
    onClick?: () => void;
}

export interface HostEgressRegion {
    id: string;
    label?: string | null;
    [key: string]: unknown;
}

export interface HostCatRelayRegionsResponse {
    ok: boolean;
    configured?: boolean;
    enabled?: boolean;
    default_region?: string | null;
    regions?: HostEgressRegion[];
    error?: string | null;
    [key: string]: unknown;
}

export interface HostEgressProfile {
    ok?: boolean;
    mode?: string | null;
    region?: string | null;
    tier?: string | null;
    error?: string | null;
    error_code?: string | null;
    singbox_ready?: boolean;
    tun_conflict?: string | null;
    quota_bytes?: number | string | null;
    bonus_quota_bytes?: number | string | null;
    used_bytes?: number | string | null;
    bandwidth_mbps?: number | string | null;
    expires_at?: string | null;
    [key: string]: unknown;
}

export interface HostCatRelayCheckResult {
    ok?: boolean;
    mode?: string | null;
    error?: string | null;
    error_code?: string | null;
    tun_conflict?: string | null;
    egress_ip?: string | null;
    egress_loc?: string | null;
    latency_ms?: number | string | null;
    [key: string]: unknown;
}

export interface HostTerminalProxyStatus {
    proxy_url?: string | null;
    starting?: boolean;
    _error?: boolean;
    [key: string]: unknown;
}

export interface SuspendedEgressClassification {
    kind: 'no_seat' | 'quota' | 'expired' | 'offline' | 'suspended';
    badge: string;
    badgeTone: string;
    dotTone: string;
    alertTone: string;
    defaultMessage: string;
    actionLabel: string;
}

export interface EgressExpiryState {
    expiringSoon: boolean;
    expired: boolean;
    diffMs: number;
}

export interface EgressTrafficModel {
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

export interface HostCatAccountSummary extends HostLocalCatBridgeInput {
    configured?: boolean;
    gateway_url?: string | null;
    effective_gateway_url?: string | null;
    display_name?: string | null;
    currency?: string | null;
    balance_ok?: boolean;
    balance_auth_failed?: boolean;
    balance_usd?: number | null;
    remaining_usd?: number | null;
    unlimited?: boolean;
    total_recharged_usd?: number | null;
    used_usd?: number | null;
    preferences_ok?: boolean;
    allow_paid_fallback?: boolean;
    self_free_count?: number;
    market_paid_count?: number;
    error?: string | null;
    [key: string]: unknown;
}

export interface NodeBindingCertificate {
    gateway_url: string;
    node_id: string;
    node_secret: string;
    gateway_public_key: string;
    currency: string;
    [key: string]: unknown;
}

export type ParsedBindingCertificateResult =
    | { ok: true; empty?: false; data: NodeBindingCertificate; preview: string }
    | { ok: false; empty: boolean; error: string };

export interface HostWorkspaceConnection {
    private_bridge_enabled?: boolean;
    [key: string]: unknown;
}

export interface HostWorkspaceConfig {
    upstream_proxy?: string | null;
    proxy_mode?: string | null;
    concurrency?: number | null;
    cat_relay?: unknown;
    connections?: HostWorkspaceConnection[];
    [key: string]: unknown;
}

export interface ConcurrencyValidationResult {
    ok: boolean;
    dirty: boolean;
    value: number;
    error: string;
}

export interface HostUpdateReport {
    current_version?: string | null;
    latest_version?: string | null;
    update_available?: boolean;
    can_apply?: boolean;
    cannot_apply_reason?: string | null;
    platform_supported?: boolean;
    target?: string | null;
    notes?: string | null;
    install_kind?: string | null;
    asset_sha256?: string | null;
    error?: string | null;
    [key: string]: unknown;
}

export interface HostUpdateApplyResponse {
    message?: string | null;
    restarting?: boolean;
    version?: string | null;
    [key: string]: unknown;
}

export interface SshTunnelStatus {
    host_id?: string | null;
    active_host_id: string | null;
    connected: boolean;
    origin?: string | null;
    local_port?: number | null;
    web_assets_etag?: string | null;
    error?: string | null;
}

export interface SshHostView {
    id: string;
    name: string;
    ssh_target: string;
    ssh_port?: number | null;
    remote_port?: number | null;
    connect_timeout_secs?: number | null;
    has_saved_token: boolean;
    last_connected_at?: string | null;
    connected: boolean;
    local_port?: number | null;
    active_origin?: string | null;
    error?: string | null;
}

export interface SshHostsListResponse {
    hosts: SshHostView[];
    active_host_id: string | null;
    active_origin: string | null;
    connected: boolean;
    web_assets_etag?: string | null;
    error?: string | null;
    connected_host_ids?: string[];
    tunnels?: SshTunnelStatus[];
    ssh_aliases: string[];
}

export interface TerminalHostInfo {
    id: string;
    label: string;
    kind: 'local' | 'ssh';
    sshTarget?: string;
    connected: boolean;
    connecting?: boolean;
    error?: string;
    disconnectReason?: 'explicit' | 'dropped';
}

export interface SshHostSaveInput {
    id?: string | null;
    name: string;
    ssh_target: string;
    ssh_port?: number | null;
    remote_port?: number | null;
    connect_timeout_secs?: number | null;
    remote_token?: string | null;
    clear_token?: boolean;
}

export interface SshHostSaveResponse extends SshHostsListResponse {
    id: string;
}

export interface SshConnectResult {
    host_id: string;
    name: string;
    ssh_target: string;
    origin: string;
    token: string;
    remote_port: number;
    local_port: number;
    web_assets_etag?: string | null;
}

export interface ActiveSshHostState {
    host_id: string;
    name: string;
    ssh_target: string;
    origin: string;
    token: string;
    remote_port: number;
    local_port: number;
    web_assets_etag?: string | null;
    disconnected: boolean;
    loadTimedOut?: boolean;
    error: string;
}

export interface SshSwitchError {
    hostId: string;
    hostName: string;
    message: string;
}

export type SshAutoReconnectStatus =
    | 'idle'
    | 'scheduled'
    | 'waiting_online'
    | 'paused_hidden'
    | 'exhausted'
    | 'non_retryable';

export interface HostRemoteClientGuide {
    clientName: string;
    endpointLabel: string;
    endpointUrl: string;
}

export interface CachedCatSummaryEntry {
    targetKey: string;
    gateway: string;
    keyMask: string;
    summary: HostCatAccountSummary;
    syncedAt: number;
}

export interface NativeTerminalCutoutRect {
    x: number;
    y: number;
    width: number;
    height: number;
    radius?: number;
}
