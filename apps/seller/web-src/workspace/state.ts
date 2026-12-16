import type {
    BindingCertificateData,
    CatAccountSummaryPayload,
    CatEgressProfile,
    CatLocalBridgeState,
    CatRelayConfig,
    CatRelayRegionsResponse,
    LastGoodCatSummary,
    RuntimeHealth,
    SoftwareUpdateReport,
    StandaloneEgressProxyStatus,
    TrafficData,
    WorkspaceConfig,
    WorkspaceNodeSnapshot,
} from './types';

export const pageParams = new URLSearchParams(location.search);
export const inDesktop = pageParams.get('desktop') === '1';
export const embedded = inDesktop && pageParams.get('embedded') === '1' && parent !== window;
export const isSshHost = pageParams.get('ssh') === '1';

export interface WorkspaceState {
    token: string;
    config: WorkspaceConfig | null;
    reportedReady: boolean;
    workspaceRouteHidden: boolean;
    hostWindowHidden: boolean;
    hostWindowBlurred: boolean;
    workspaceHidden: boolean;
    workspaceBlurred: boolean;
    currentPage: string | undefined;
    requestsView: 'log' | 'usage';

    runtimeHealth: RuntimeHealth;
    nodeSnapshot: WorkspaceNodeSnapshot | null;

    statsCache: Map<string, TrafficData>;
    statsPending: AbortController | null;
    statsKey: string | null;
    statsOwner: string | undefined;
    activeRequests: number | null;
    recentRequestCount: number;
    subscriberActive: boolean;
    activityPending: boolean;

    settingsDirty: boolean;
    settingsSaving: boolean;
    configEditBase: string | null;
    configEditSaving: boolean;
    lastOverviewCatSyncAt: number;

    catRelaySettingsState: CatRelayConfig | null;
    catRelaySettingsDirty: boolean;
    catRelaySettingsBusy: boolean;
    catRelayLoadSeq: number;
    catRelayLoading: boolean;
    catRelayLoaded: boolean;
    catRelayConfigFingerprint: string;

    catEgressRegionsState: CatRelayRegionsResponse | null;
    catEgressRegionsSeq: number;
    catEgressRegionsAt: number;
    catEgressProfile: CatEgressProfile | null;
    catEgressProfileSeq: number;
    catEgressProfileInFlight: boolean;
    catEgressProfileAt: number;
    catEgressLastCheckText: string;
    catEgressLastCheckParts: string[];
    catEgressLastCheckTone: string;
    catEgressCheckSeq: number;
    catEgressChecking: boolean;
    catEgressLastCheckAt: number;
    catEgressLastCheckRegion: string;
    catEgressLastCheckFingerprint: string;
    catEgressPollTimer: number;
    catEgressPollInFlight: boolean;
    catEgressPrewarmToken: string;
    catEgressPrewarmSeq: number;
    catEgressPrewarmInFlight: boolean;
    catEgressProxyStatus: StandaloneEgressProxyStatus | null;
    catEgressProxySeq: number;
    catEgressProxyInFlight: boolean;
    catEgressProxyAt: number;
    catEgressProxyWarmupTimer: number;
    catEgressProxyWarmupAttempts: number;

    catAccountSummary: CatAccountSummaryPayload | null;
    lastGoodCatSummary: LastGoodCatSummary | null;
    catSummaryStaleSyncedAt: number;
    catSummaryStaleReason: string;
    catLocalBridgeState: CatLocalBridgeState | null;
    catAccountSummarySeq: number;
    catAccountSummaryBusy: boolean;
    catPrivateBridgeBusy: boolean;
    catNodeBindingBusy: boolean;
    catNodeBindingMode: '' | 'file' | 'paste';
    catNodeBindingCandidate: BindingCertificateData | null;
    catNodeUnbindArmed: boolean;
    catNodeUnbindTimer: number;

    softwareUpdateReport: SoftwareUpdateReport | null;
    softwareUpdateChecking: boolean;
    softwareUpdateApplying: boolean;
    softwareUpdateConfirming: boolean;
    softwareUpdateAppliedVersion: string | null;
    softwarePassiveUpdateChecked: boolean;

    activityPollTimer: number;
    trafficPollTimer: number;
}

export const workspaceState: WorkspaceState = {
    token: sessionStorage.getItem('node-token') || '',
    config: null,
    reportedReady: false,
    workspaceRouteHidden: false,
    hostWindowHidden: false,
    hostWindowBlurred: false,
    workspaceHidden: false,
    workspaceBlurred: false,
    currentPage: undefined,
    requestsView: 'log',

    runtimeHealth: {},
    nodeSnapshot: null,

    statsCache: new Map<string, TrafficData>(),
    statsPending: null,
    statsKey: null,
    statsOwner: undefined,
    activeRequests: null,
    recentRequestCount: 0,
    subscriberActive: false,
    activityPending: false,

    settingsDirty: false,
    settingsSaving: false,
    configEditBase: null,
    configEditSaving: false,
    lastOverviewCatSyncAt: 0,

    catRelaySettingsState: null,
    catRelaySettingsDirty: false,
    catRelaySettingsBusy: false,
    catRelayLoadSeq: 0,
    catRelayLoading: false,
    catRelayLoaded: false,
    catRelayConfigFingerprint: '',

    catEgressRegionsState: null,
    catEgressRegionsSeq: 0,
    catEgressRegionsAt: 0,
    catEgressProfile: null,
    catEgressProfileSeq: 0,
    catEgressProfileInFlight: false,
    catEgressProfileAt: 0,
    catEgressLastCheckText: '',
    catEgressLastCheckParts: [],
    catEgressLastCheckTone: '',
    catEgressCheckSeq: 0,
    catEgressChecking: false,
    catEgressLastCheckAt: 0,
    catEgressLastCheckRegion: '',
    catEgressLastCheckFingerprint: '',
    catEgressPollTimer: 0,
    catEgressPollInFlight: false,
    catEgressPrewarmToken: '',
    catEgressPrewarmSeq: 0,
    catEgressPrewarmInFlight: false,
    catEgressProxyStatus: null,
    catEgressProxySeq: 0,
    catEgressProxyInFlight: false,
    catEgressProxyAt: 0,
    catEgressProxyWarmupTimer: 0,
    catEgressProxyWarmupAttempts: 0,

    catAccountSummary: null,
    lastGoodCatSummary: null,
    catSummaryStaleSyncedAt: 0,
    catSummaryStaleReason: '',
    catLocalBridgeState: null,
    catAccountSummarySeq: 0,
    catAccountSummaryBusy: false,
    catPrivateBridgeBusy: false,
    catNodeBindingBusy: false,
    catNodeBindingMode: '',
    catNodeBindingCandidate: null,
    catNodeUnbindArmed: false,
    catNodeUnbindTimer: 0,

    softwareUpdateReport: null,
    softwareUpdateChecking: false,
    softwareUpdateApplying: false,
    softwareUpdateConfirming: false,
    softwareUpdateAppliedVersion: null,
    softwarePassiveUpdateChecked: false,

    activityPollTimer: 0,
    trafficPollTimer: 0,
};

export const gatewayNames: Record<string, string> = {
    unbound: '未开启',
    connecting: '连接中',
    reconnecting: '连接中',
    online: '已连接',
    drained: '未开启',
};

export function isSshTarget(): boolean {
    return isSshHost || workspaceState.runtimeHealth?.target_mode === 'ssh_host';
}

export function isRemoteTarget(): boolean {
    if (isSshTarget()) return false;
    if (
        workspaceState.runtimeHealth?.target_mode === 'remote_vps' ||
        workspaceState.runtimeHealth?.target_mode === 'legacy_vm'
    ) {
        return true;
    }
    if (workspaceState.nodeSnapshot?.vm_workspace === true) return true;
    const host = location.hostname;
    if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) return true;
    return false;
}
