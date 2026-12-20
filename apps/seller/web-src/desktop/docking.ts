import { dockingOverlay, params } from './dom';
import { syncHostNativeTerminalOverlayState } from './native-terminal';
import { desktopState } from './state';
import type { DockingScope, DockingState } from './types';

const DOCKING_MIN_MS = 1480;
const DOCKING_STEP1_MS = 500;
const DOCKING_STEP2_HOLD_MS = 450;
const DOCKING_SETTLE_MS = 400;

let dockingState: DockingState = 'idle';
let dockingCompleting = false;
let dockingStartedAt = 0;
let dockingStep = 0;
let dockingStep1Timer = 0;
let dockingStep2Timer = 0;
let dockingCompleteTimer = 0;
let dockingSettleTimer = 0;

export function getDockingState(): DockingState {
    return dockingState;
}

export function isDockingAnimating(): boolean {
    return dockingState !== 'idle';
}

export function getDockingStep(): number {
    return dockingStep;
}

export function clearDockingTimers(): void {
    clearTimeout(dockingStep1Timer);
    clearTimeout(dockingStep2Timer);
    clearTimeout(dockingCompleteTimer);
    clearTimeout(dockingSettleTimer);
    dockingStep1Timer = 0;
    dockingStep2Timer = 0;
    dockingCompleteTimer = 0;
    dockingSettleTimer = 0;
}

export function prefersReducedMotion(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function setDockingStep(step: number, label: string): void {
    if (!dockingOverlay) return;
    dockingStep = step;
    window.modelcatVisuals?.setDockingStep?.(dockingOverlay, step, label);
}

export function advanceDockingToRoute(): void {
    if (dockingState !== 'active' || dockingStep >= 1) return;
    const elapsed = performance.now() - dockingStartedAt;
    if (elapsed >= DOCKING_STEP1_MS) {
        clearTimeout(dockingStep1Timer);
        dockingStep1Timer = 0;
        setDockingStep(1, '加载配置');
    }
}

export function beginDocking(scope: DockingScope = 'stage', firstLabel?: string): void {
    if (!dockingOverlay) return;
    clearDockingTimers();
    const initial = firstLabel || (desktopState.targetMode === 'remote_vps' ? '连接远程节点' : '启动本地服务');
    window.modelcatVisuals?.renderDockingStage?.(dockingOverlay, {
        logoSrc: 'modelcat.svg',
        initialStep: initial,
    });
    dockingState = 'active';
    dockingCompleting = false;
    dockingStartedAt = performance.now();
    dockingOverlay.hidden = false;
    dockingOverlay.dataset.dockingScope = scope;
    dockingOverlay.dataset.docking = 'active';
    syncHostNativeTerminalOverlayState(true);
    setDockingStep(0, initial);
    dockingStep1Timer = setTimeout(() => {
        if (dockingState === 'active' && dockingStep < 1) {
            setDockingStep(1, '加载配置');
        }
    }, DOCKING_STEP1_MS);
}

export function cancelDocking(immediate = false): void {
    clearDockingTimers();
    dockingState = 'idle';
    dockingCompleting = false;
    if (!dockingOverlay) return;
    dockingOverlay.dataset.docking = 'idle';
    dockingOverlay.hidden = true;
    if (immediate) dockingOverlay.dataset.dockingScope = 'stage';
    syncHostNativeTerminalOverlayState();
}

export function settleDocking(): void {
    if (!dockingOverlay || dockingState !== 'active') return;
    clearDockingTimers();
    dockingCompleting = false;
    if (prefersReducedMotion()) {
        cancelDocking(true);
        return;
    }
    dockingState = 'settling';
    dockingOverlay.dataset.docking = 'settling';
    syncHostNativeTerminalOverlayState(true);
    dockingSettleTimer = setTimeout(() => {
        dockingState = 'idle';
        if (dockingOverlay) {
            dockingOverlay.dataset.docking = 'idle';
            dockingOverlay.hidden = true;
        }
        syncHostNativeTerminalOverlayState();
    }, DOCKING_SETTLE_MS);
}

export function completeDocking(): void {
    if (dockingState !== 'active' || dockingCompleting) return;
    clearDockingTimers();
    if (prefersReducedMotion()) {
        cancelDocking(true);
        return;
    }
    dockingCompleting = true;
    const elapsed = performance.now() - dockingStartedAt;
    const remaining = Math.max(0, DOCKING_MIN_MS - elapsed);
    const step1Delay = dockingStep < 1 ? Math.max(0, DOCKING_STEP1_MS - elapsed) : -1;
    const minFinish = Math.max(remaining, DOCKING_STEP2_HOLD_MS + (step1Delay > 0 ? step1Delay : 0));
    const step2Delay = Math.max(0, minFinish - DOCKING_STEP2_HOLD_MS);

    if (step1Delay === 0) {
        setDockingStep(1, '加载配置');
    } else if (step1Delay > 0) {
        dockingStep1Timer = setTimeout(() => {
            if (dockingState === 'active' && dockingStep < 1) {
                setDockingStep(1, '加载配置');
            }
        }, step1Delay);
    }

    if (step2Delay === 0) {
        setDockingStep(2, '已就绪');
    } else {
        dockingStep2Timer = setTimeout(() => {
            if (dockingState === 'active') setDockingStep(2, '已就绪');
        }, step2Delay);
    }

    dockingCompleteTimer = setTimeout(settleDocking, minFinish);
}

export function initDocking(): void {
    // Initialize docking stage synchronously so first paint is never blank or jittery.
    if (dockingOverlay) {
        const initialAction = params.get('action');
        const initialPageParam = params.get('page');
        if (initialAction === 'stopped' || initialAction === 'stop' || initialPageParam === 'settings' || initialPageParam === 'egress' || initialPageParam === 'remote') {
            cancelDocking(true);
        } else {
            beginDocking('window', '启动本地服务');
        }
    }
}
