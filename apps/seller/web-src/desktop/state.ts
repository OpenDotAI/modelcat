import { navigation } from './dom';
import type {
    ActiveSshHostState,
    AppearanceMode,
    HostTargetView,
    HostWorkspaceConfig,
    RuntimeHealth,
    SshHostView,
    SshSwitchError,
    TargetModeKind,
    WorkspaceArrivalHandle,
} from './types';

export interface DesktopState {
    guestOrigin: string;
    guestReady: boolean;
    guestLoadTimer: number;
    runtimeHealth: RuntimeHealth | undefined;
    targetMode: TargetModeKind;
    targetInfo: HostTargetView | null;
    switchingTarget: boolean;
    bootFailed: boolean;
    directory: string;
    verified: boolean;
    ready: boolean;
    running: boolean;
    busy: boolean;
    opening: boolean;
    starting: boolean;
    stageTimer: number | undefined;
    stageShownAt: number;
    stopping: boolean;
    startFailed: boolean;
    handingOff: boolean;
    allowArrivalMotion: boolean;
    workspaceArrival: WorkspaceArrivalHandle | undefined;
    verifying: boolean;
    verificationFailed: boolean;
    verificationInterrupted: boolean;
    savedStopOnExit: boolean;
    savedAppearance: AppearanceMode;
    savedKeepInMenuBar: boolean;
    sshHosts: SshHostView[];
    sshAliases: string[];
    activeSshHost: ActiveSshHostState | null;
    sshSwitchError: SshSwitchError | null;
    sshBusy: boolean;
    sshMenuOpen: boolean;
    hostWorkspaceConfig: HostWorkspaceConfig | null;
}

export const desktopState: DesktopState = {
    guestOrigin: '',
    guestReady: false,
    guestLoadTimer: 0,
    runtimeHealth: undefined,
    targetMode: 'local_host',
    targetInfo: null,
    switchingTarget: false,
    bootFailed: false,
    directory: '',
    verified: false,
    ready: false,
    running: false,
    busy: true,
    opening: false,
    starting: false,
    stageTimer: undefined,
    stageShownAt: -Infinity,
    stopping: false,
    startFailed: false,
    handingOff: false,
    allowArrivalMotion: false,
    workspaceArrival: undefined,
    verifying: false,
    verificationFailed: false,
    verificationInterrupted: false,
    savedStopOnExit: true,
    savedAppearance: 'system',
    savedKeepInMenuBar: true,
    sshHosts: [],
    sshAliases: [],
    activeSshHost: null,
    sshSwitchError: null,
    sshBusy: false,
    sshMenuOpen: false,
    hostWorkspaceConfig: null,
};

export const isLegacyVm = (): boolean => desktopState.targetMode === 'legacy_vm';
export const isLocalHost = (): boolean => desktopState.targetMode === 'local_host';

export function usesGuest(destination: string): boolean {
    const meta = navigation.pageFor(destination);
    if (!meta) return false;
    return desktopState.running && !desktopState.stopping && (destination === 'overview' || !meta.host);
}

export function resetDesktopViewportScroll(): void {
    const stageEl = document.querySelector<HTMLElement>('.desktop-stage');
    if (stageEl && stageEl.scrollTop !== 0) {
        stageEl.scrollTop = 0;
    }
    if (window.scrollX !== 0 || window.scrollY !== 0) {
        window.scrollTo(0, 0);
    }
    if (document.documentElement.scrollTop !== 0) {
        document.documentElement.scrollTop = 0;
    }
}
