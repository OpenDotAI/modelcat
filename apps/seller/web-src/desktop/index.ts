import { initAppearance, updateAppearance } from './appearance';
import { initHostDownloadDir, loadHostDownloadDir } from './downloads';
import { initHostExternalEditor, loadHostExternalEditor } from './external-editor';
import { initMenuBar, updateMenuBar } from './menu-bar';
import {
    forwardNativeTerminalEventToGuest,
    initNativeTerminalHost,
    probeNativeTerminalSupport,
    syncHostNativeTerminalOverlayState,
} from './native-terminal';
import { initCatAccount, resetCatAccountCache } from './cat-account';
import { initCatSidebarPill } from './cat-sidebar-pill';
import { initCatRelay, resetCatRelayCache } from './cat-relay';
import { initDocking } from './docking';
import { initEgress, resetEgressCache } from './egress';
import {
    applyHostVisibilityChange,
    initGuestBridge,
    skipWorkspaceArrival,
    visibilityState,
} from './guest-bridge';
import { initHostTarget } from './host-target';
import {
    initLifecycle,
    restore,
    showStartupStage,
    showWorkspaceStopping,
} from './lifecycle';
import { handleRetiredHostHash, initNavigation } from './navigation';
import { initRemoteAccess, resetRemoteAccessCache } from './remote-access';
import { initShortcuts } from './shortcuts';
import { closeSshHostMenu, initSshHosts, refreshSshHosts } from './ssh-hosts';
import { desktopState } from './state';
import { initVmTools } from './tools';
import {
    initUpdater,
    isHostPassiveUpdateChecked,
    loadHostUpdateStatus,
    markHostPassiveUpdateChecked,
} from './updater';
import { initWorkspaceConfig, resetWorkspaceConfigCache } from './workspace-config';

export function resetHostNodeCaches(): void {
    resetCatRelayCache();
    resetEgressCache();
    resetCatAccountCache();
    resetRemoteAccessCache();
    resetWorkspaceConfigCache();
}

export function initDesktop(): void {
    initDocking();
    initNavigation();
    initHostTarget();
    initShortcuts();
    initGuestBridge();
    initAppearance();
    initHostDownloadDir();
    initHostExternalEditor();
    initMenuBar();
    initNativeTerminalHost();
    initLifecycle();
    initCatRelay();
    initEgress();
    initCatAccount();
    initCatSidebarPill();
    initRemoteAccess();
    initWorkspaceConfig();
    initUpdater();
    initSshHosts();
    initVmTools();

    const tauriApi = window.__TAURI__;
    if (tauriApi?.core?.invoke) {
        void updateAppearance();
        void loadHostDownloadDir();
        void loadHostExternalEditor();
        void updateMenuBar();
        void probeNativeTerminalSupport();
        void refreshSshHosts();
        const tauriEvent = tauriApi.event;
        const listeners = tauriEvent
            ? Promise.all([
                  tauriEvent.listen('tauri://blur', skipWorkspaceArrival),
                  tauriEvent.listen<unknown>('native-terminal-event', event => {
                      const payload = event.payload;
                      if (payload && typeof payload === 'object') {
                          const rec = payload as Record<string, unknown>;
                          const kind = String(rec.kind ?? rec.type ?? '').trim();
                          if (kind === 'slot_focused' && desktopState.sshMenuOpen) {
                              closeSshHostMenu(false);
                          }
                      }
                      forwardNativeTerminalEventToGuest(payload);
                  }),
                  tauriEvent.listen<boolean | { visible?: boolean; focused?: boolean }>(
                      'desktop-window-visibility',
                      event => {
                          const payload = event.payload;
                          if (typeof payload === 'boolean') {
                              visibilityState.hostWindowVisible = payload;
                              visibilityState.hostWindowFocused = payload;
                          } else if (payload && typeof payload === 'object') {
                              visibilityState.hostWindowVisible = payload.visible !== false;
                              visibilityState.hostWindowFocused = visibilityState.hostWindowVisible && payload.focused !== false;
                          } else {
                              visibilityState.hostWindowVisible = true;
                              visibilityState.hostWindowFocused = true;
                          }
                          applyHostVisibilityChange();
                      }
                  ),
                  tauriEvent.listen('desktop-native-modal-closed', () => {
                      syncHostNativeTerminalOverlayState();
                  }),
                  tauriEvent.listen('workspace-stopping', showWorkspaceStopping),
                  tauriEvent.listen<string>('workspace-start-progress', event => {
                      if (desktopState.starting && !desktopState.handingOff) showStartupStage(event.payload);
                  }),
              ])
            : Promise.resolve([]);
        listeners.catch(() => {}).then(restore).then(handleRetiredHostHash);
        setTimeout(() => {
            if (isHostPassiveUpdateChecked() || !navigator.onLine) return;
            markHostPassiveUpdateChecked();
            void loadHostUpdateStatus(false);
        }, 3000);
    }
}
