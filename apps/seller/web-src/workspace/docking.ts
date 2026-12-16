import { $ } from './dom';
import { embedded, pageParams, workspaceState } from './state';

const STANDALONE_DOCKING_MIN_MS = 1400;
const STANDALONE_DOCKING_STEP1_MS = 480;
const STANDALONE_DOCKING_STEP2_HOLD_MS = 440;
const STANDALONE_DOCKING_SETTLE_MS = 400;

let standaloneDockingState: 'idle' | 'active' | 'finishing' | 'settling' = 'idle';
let standaloneDockingStartedAt = 0;
let standaloneDockingStep = 0;
let standaloneDockingStep1Timer = 0;
let standaloneDockingStep2Timer = 0;
let standaloneDockingTimer = 0;

export function clearStandaloneDockingTimers(): void {
    clearTimeout(standaloneDockingStep1Timer);
    clearTimeout(standaloneDockingStep2Timer);
    clearTimeout(standaloneDockingTimer);
    standaloneDockingStep1Timer = 0;
    standaloneDockingStep2Timer = 0;
    standaloneDockingTimer = 0;
}

export function startStandaloneDocking(): void {
    const overlay = $<HTMLElement>('#standalone-docking');
    if (
        !overlay ||
        embedded ||
        !workspaceState.token ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
        return;
    }
    clearStandaloneDockingTimers();
    window.modelcatVisuals?.renderDockingStage?.(overlay, {
        logoSrc: 'modelcat.svg',
        initialStep: '连接本地服务',
    });
    window.modelcatVisuals?.setDockingStep?.(overlay, 0, '连接本地服务');
    standaloneDockingStep = 0;
    standaloneDockingState = 'active';
    standaloneDockingStartedAt = performance.now();
    overlay.hidden = false;
    overlay.dataset.docking = 'active';
    standaloneDockingStep1Timer = window.setTimeout(() => {
        if (standaloneDockingState !== 'active' && standaloneDockingState !== 'finishing') return;
        if (standaloneDockingStep >= 1) return;
        standaloneDockingStep = 1;
        window.modelcatVisuals?.setDockingStep?.(overlay, 1, '加载配置');
    }, STANDALONE_DOCKING_STEP1_MS);
}

export function finishStandaloneDocking(immediate = false): void {
    const overlay = $<HTMLElement>('#standalone-docking');
    if (!overlay || standaloneDockingState === 'idle') return;
    if (immediate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
        clearStandaloneDockingTimers();
        standaloneDockingState = 'idle';
        overlay.dataset.docking = 'idle';
        overlay.hidden = true;
        return;
    }
    if (standaloneDockingState !== 'active') return;
    clearStandaloneDockingTimers();
    standaloneDockingState = 'finishing';
    const elapsed = performance.now() - standaloneDockingStartedAt;
    const remaining = Math.max(0, STANDALONE_DOCKING_MIN_MS - elapsed);
    const step1Delay =
        standaloneDockingStep < 1 ? Math.max(0, STANDALONE_DOCKING_STEP1_MS - elapsed) : -1;
    const minFinish = Math.max(
        remaining,
        STANDALONE_DOCKING_STEP2_HOLD_MS + (step1Delay > 0 ? step1Delay : 0)
    );
    const step2Delay = Math.max(0, minFinish - STANDALONE_DOCKING_STEP2_HOLD_MS);

    if (step1Delay === 0) {
        standaloneDockingStep = 1;
        window.modelcatVisuals?.setDockingStep?.(overlay, 1, '加载配置');
    } else if (step1Delay > 0) {
        standaloneDockingStep1Timer = window.setTimeout(() => {
            if (standaloneDockingState !== 'finishing' || standaloneDockingStep >= 1) return;
            standaloneDockingStep = 1;
            window.modelcatVisuals?.setDockingStep?.(overlay, 1, '加载配置');
        }, step1Delay);
    }

    if (step2Delay === 0) {
        standaloneDockingStep = 2;
        window.modelcatVisuals?.setDockingStep?.(overlay, 2, '已就绪');
    } else {
        standaloneDockingStep2Timer = window.setTimeout(() => {
            if (standaloneDockingState !== 'finishing') return;
            standaloneDockingStep = 2;
            window.modelcatVisuals?.setDockingStep?.(overlay, 2, '已就绪');
        }, step2Delay);
    }

    standaloneDockingTimer = window.setTimeout(() => {
        if (standaloneDockingState !== 'finishing') return;
        standaloneDockingState = 'settling';
        overlay.dataset.docking = 'settling';
        standaloneDockingTimer = window.setTimeout(() => {
            standaloneDockingState = 'idle';
            overlay.dataset.docking = 'idle';
            overlay.hidden = true;
        }, STANDALONE_DOCKING_SETTLE_MS);
    }, minFinish);
}

export function reportWorkspaceReady(ready = false): void {
    if (!embedded || workspaceState.reportedReady) return;
    workspaceState.reportedReady = true;
    let arrival:
        | { left: number; top: number; width: number; height: number; borderColor: string }
        | undefined;
    if (pageParams.get('launch') === '1') {
        pageParams.delete('launch');
        history.replaceState(null, '', location.pathname + '?' + pageParams);
        if (
            ready &&
            workspaceState.currentPage === 'overview' &&
            matchMedia('(prefers-reduced-motion: no-preference)').matches
        ) {
            const core = $('.topology-panel .topology-core');
            if (core) {
                const { left, top, width, height } = core.getBoundingClientRect();
                if (width && height) {
                    arrival = {
                        left,
                        top,
                        width,
                        height,
                        borderColor: getComputedStyle(core).borderColor,
                    };
                    document.body.setAttribute('data-workspace-arriving', '');
                }
            }
        }
    }
    parent.postMessage(
        { type: 'workspace-ready', page: workspaceState.currentPage, arrival },
        '*'
    );
}
