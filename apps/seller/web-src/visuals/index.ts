import type { ModelcatVisuals } from '../types';
import { hydrateIcons, setIcon, stateBadge } from './icons';
import { createTopologyController, renderDockingStage, setDockingStep } from './topology';
import { createChartsController } from './charts';

function setPanelOpen(button: Element | null, open: boolean): void {
    if (!(button instanceof HTMLElement)) return;
    const panelId = button.getAttribute('aria-controls');
    const panel = panelId ? document.getElementById(panelId) : null;
    if (panel) panel.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.textContent = (open ? button.dataset.panelClose : button.dataset.panelLabel) ?? '';
}

function closeAllTooltips(except: HTMLElement | null = null): void {
    document.querySelectorAll<HTMLElement>('[data-tooltip][data-tip-open="true"]').forEach(el => {
        if (el !== except) delete el.dataset.tipOpen;
    });
}

function attachGlobalVisualEvents(): void {
    document.addEventListener('click', (event: MouseEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const row = target.closest('[data-panel-row]');
        if (row && !target.closest('button, a, input, label, select, textarea')) {
            const toggle = row.querySelector<HTMLButtonElement>('button[aria-expanded]:not([hidden]):enabled');
            if (toggle) {
                toggle.focus({ preventScroll: true });
                toggle.click();
                return;
            }
        }
        const action = target.closest<HTMLElement>('[data-panel-label]');
        if (action) setPanelOpen(action, action.getAttribute('aria-expanded') !== 'true');
        const trigger = target.closest<HTMLElement>('[data-open-dialog]');
        if (trigger?.dataset.openDialog) {
            const targetDialog = document.getElementById(trigger.dataset.openDialog);
            if (targetDialog instanceof HTMLDialogElement) targetDialog.showModal();
        }
        const close = target.closest<HTMLElement>('[data-close-dialog]');
        if (close) close.closest('dialog')?.close();
    });

    document.addEventListener('click', event => {
        const target = event.target instanceof Element ? event.target : null;
        const tipTrigger = target?.closest<HTMLElement>('[data-tooltip]') ?? null;
        if (!tipTrigger || !tipTrigger.dataset.tooltip) {
            closeAllTooltips(null);
            return;
        }
        const willOpen = tipTrigger.dataset.tipOpen !== 'true';
        closeAllTooltips(willOpen ? tipTrigger : null);
        if (willOpen) {
            tipTrigger.dataset.tipOpen = 'true';
        } else {
            delete tipTrigger.dataset.tipOpen;
            tipTrigger.blur();
        }
    });

    document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            closeAllTooltips(null);
            if (document.activeElement instanceof HTMLElement && document.activeElement.closest('[data-tooltip]')) {
                document.activeElement.blur();
            }
            return;
        }
        if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof Element) {
            const tipTrigger = event.target.closest<HTMLElement>('[data-tooltip][role="button"]');
            if (tipTrigger && tipTrigger.dataset.tooltip) {
                event.preventDefault();
                const willOpen = tipTrigger.dataset.tipOpen !== 'true';
                closeAllTooltips(willOpen ? tipTrigger : null);
                if (willOpen) tipTrigger.dataset.tipOpen = 'true';
                else delete tipTrigger.dataset.tipOpen;
            }
        }
    });
}

export function initVisuals(): void {
    hydrateIcons();
    const topology = createTopologyController();
    const charts = createChartsController();
    attachGlobalVisualEvents();

    const visualsApi: ModelcatVisuals = {
        setPanelOpen,
        setIcon,
        stateBadge,
        topologyState: topology.topologyState,
        syncTopologyVisibility: topology.syncTopologyVisibility,
        renderCharts: charts.renderCharts,
        flowState: topology.flowState,
        gatewayTraffic: charts.gatewayTraffic,
        renderDockingStage,
        setDockingStep
    };
    window.modelcatVisuals = visualsApi;
}
