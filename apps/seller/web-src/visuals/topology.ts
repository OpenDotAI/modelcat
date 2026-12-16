import type { NodeSnapshot } from '../types';
import { icon } from './icons';

export interface TopologyStateInput {
    workspace?: string;
    models?: string;
    gateway?: string;
    active?: number;
    recentCount?: number;
    gatewayUrl?: string;
    agentRunning?: boolean;
    subscriberActive?: boolean;
    hasCloud?: boolean;
    hasLocal?: boolean;
    egressReady?: boolean;
    egressState?: string;
    egressRegion?: string;
    vmWorkspace?: boolean;
}

export interface TopologyController {
    topologyState: (
        input: TopologyStateInput | NodeSnapshot | null | undefined,
        _options?: Record<string, unknown>
    ) => void;
    syncTopologyVisibility: () => void;
    flowState: (id: string, state?: string, label?: string) => void;
}

const WORKSPACE_NODES: Record<string, readonly [number, number]> = {
    agent: [134, 48],
    gateway: [134, 148],
    remoteBadge: [199.5, 130],
    egress: [400.5, 66],
    cloud: [466, 48],
    localModel: [466, 148]
};

const WORKSPACE_PORTS: Record<
    string,
    readonly [readonly [number, number], readonly [number, number]]
> = {
    agent: [
        [134, 48],
        [265, 84]
    ],
    gateway: [
        [134, 148],
        [265, 112]
    ],
    cloud: [
        [466, 48],
        [335, 84]
    ],
    localModel: [
        [466, 148],
        [335, 112]
    ]
};

function buildWorkspaceWireDefs(): string {
    return `
            <defs>
                <linearGradient id="mc-wire-online-in" x1="134" y1="0" x2="265" y2="0" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="var(--circuit-on)" stop-opacity="0.56"/>
                    <stop offset="56%" stop-color="var(--circuit-on)" stop-opacity="0.82"/>
                    <stop offset="100%" stop-color="var(--circuit-on)" stop-opacity="0.96"/>
                </linearGradient>
                <linearGradient id="mc-wire-online-out" x1="335" y1="0" x2="466" y2="0" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="var(--circuit-on)" stop-opacity="0.96"/>
                    <stop offset="44%" stop-color="var(--circuit-on)" stop-opacity="0.82"/>
                    <stop offset="100%" stop-color="var(--circuit-on)" stop-opacity="0.56"/>
                </linearGradient>
                <linearGradient id="mc-wire-pending-in" x1="134" y1="0" x2="265" y2="0" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="var(--circuit-pending)" stop-opacity="0.56"/>
                    <stop offset="56%" stop-color="var(--circuit-pending)" stop-opacity="0.82"/>
                    <stop offset="100%" stop-color="var(--circuit-pending)" stop-opacity="0.96"/>
                </linearGradient>
                <linearGradient id="mc-wire-pending-out" x1="335" y1="0" x2="466" y2="0" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="var(--circuit-pending)" stop-opacity="0.96"/>
                    <stop offset="44%" stop-color="var(--circuit-pending)" stop-opacity="0.82"/>
                    <stop offset="100%" stop-color="var(--circuit-pending)" stop-opacity="0.56"/>
                </linearGradient>
            </defs>`;
}

export function renderDockingStage(container: HTMLElement | null, opts: Record<string, unknown> = {}): void {
    if (!container || container.dataset.dockingBuilt === '1') return;
    const logoSrc = typeof opts.logoSrc === 'string' ? opts.logoSrc : 'modelcat.svg';
    const initialStep = typeof opts.initialStep === 'string' ? opts.initialStep : '启动本地服务';
    container.dataset.dockingBuilt = '1';
    const cx = 480;
    const cy = 302;
    const rays: string[] = [];
    for (let i = 0; i < 28; i++) {
        const jitter = ((i * 37) % 11) - 5.5;
        const deg = (i * (360 / 28) + jitter + 360) % 360;
        const angle = (deg * Math.PI) / 180;
        const inTelemetryCone = deg > 60 && deg < 120;
        const rOut = 365 + ((i * 53) % 135);
        const rIn = inTelemetryCone ? 168 + ((i * 23) % 26) : 104 + ((i * 29) % 40);
        const x1 = (cx + rOut * Math.cos(angle)).toFixed(1);
        const y1 = (cy + rOut * Math.sin(angle)).toFixed(1);
        const x2 = (cx + rIn * Math.cos(angle)).toFixed(1);
        const y2 = (cy + rIn * Math.sin(angle)).toFixed(1);
        const tier = i % 3 === 0 ? 'near' : i % 3 === 1 ? 'mid' : 'far';
        const dur = (2.15 + ((i * 19) % 11) * 0.11).toFixed(2);
        const delay = (-((i * 0.37) % 2.8)).toFixed(2);
        rays.push(
            `<line class="warp-ray warp-ray--${tier}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" pathLength="100" style="--ray-dur:${dur}s;--ray-delay:${delay}s"/>`
        );
    }
    const microStars = (
        [
            [118, 92, 1.05],
            [216, 148, 0.85],
            [336, 76, 1.15],
            [642, 84, 1.0],
            [758, 126, 0.9],
            [848, 188, 1.1],
            [812, 342, 0.85],
            [872, 476, 1.0],
            [734, 514, 1.15],
            [612, 558, 0.85],
            [352, 548, 1.05],
            [224, 496, 0.9],
            [112, 444, 1.1],
            [154, 316, 0.8],
            [86, 212, 0.95],
            [696, 232, 0.85]
        ] as const
    )
        .map(([x, y, r]) => `<circle class="warp-star" cx="${x}" cy="${y}" r="${r}"/>`)
        .join('');

    const dialOuterTicks: string[] = [];
    for (let deg = 0; deg < 360; deg += 10) {
        const rad = (deg * Math.PI) / 180;
        const isCardinal = deg % 90 === 0;
        const isMajor = deg % 30 === 0;
        const r1 = 110;
        const r2 = isCardinal ? 103.2 : isMajor ? 105.6 : 107.6;
        const x1 = (140 + r1 * Math.cos(rad)).toFixed(2);
        const y1 = (140 + r1 * Math.sin(rad)).toFixed(2);
        const x2 = (140 + r2 * Math.cos(rad)).toFixed(2);
        const y2 = (140 + r2 * Math.sin(rad)).toFixed(2);
        const cls = isCardinal
            ? 'dial-tick dial-tick--cardinal'
            : isMajor
                ? 'dial-tick dial-tick--major'
                : 'dial-tick';
        dialOuterTicks.push(`<line class="${cls}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`);
    }

    const dialInnerNotches = [0, 90, 180, 270]
        .map(deg => {
            const rad = (deg * Math.PI) / 180;
            const x1 = (140 + 82 * Math.cos(rad)).toFixed(2);
            const y1 = (140 + 82 * Math.sin(rad)).toFixed(2);
            const x2 = (140 + 76.5 * Math.cos(rad)).toFixed(2);
            const y2 = (140 + 76.5 * Math.sin(rad)).toFixed(2);
            return `<line class="dial-tick dial-tick--cardinal" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
        })
        .join('');

    const dialInnerBeads = [45, 135, 225, 315]
        .map(deg => {
            const rad = (deg * Math.PI) / 180;
            const x = (140 + 82 * Math.cos(rad)).toFixed(2);
            const y = (140 + 82 * Math.sin(rad)).toFixed(2);
            return `<circle class="dial-bead" cx="${x}" cy="${y}" r="1.45"/>`;
        })
        .join('');

    const gradId = 'docking-horizon-arc-' + Math.random().toString(36).slice(2, 7);
    container.innerHTML = `
            <svg class="docking-warp" viewBox="0 0 960 640" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
                <g class="docking-warp-field">
                    ${rays.join('')}
                    ${microStars}
                    <path class="warp-datum" d="M214 148h4m-2-2v4M756 126h4m-2-2v4M732 514h4m-2-2v4M222 496h4m-2-2v4"/>
                </g>
            </svg>
            <div class="docking-center">
                <div class="docking-astrolabe" aria-hidden="true">
                    <span class="docking-horizon-glow"></span>
                    <svg class="docking-dial" viewBox="0 0 280 280" focusable="false">
                        <defs>
                            <linearGradient id="${gradId}" x1="0%" y1="0%" x2="100%" y2="100%">
                                <stop offset="0%" stop-color="#f59e0b" stop-opacity="0"/>
                                <stop offset="34%" stop-color="#f59e0b" stop-opacity="0.68"/>
                                <stop offset="62%" stop-color="#e86a3a" stop-opacity="0.92"/>
                                <stop offset="86%" stop-color="#f59e0b" stop-opacity="0.22"/>
                                <stop offset="100%" stop-color="#f59e0b" stop-opacity="0"/>
                            </linearGradient>
                        </defs>
                        <g class="dial-frame">
                            <line x1="140" y1="11" x2="140" y2="18"/>
                            <line x1="140" y1="262" x2="140" y2="269"/>
                            <line x1="11" y1="140" x2="18" y2="140"/>
                            <line x1="262" y1="140" x2="269" y2="140"/>
                        </g>
                        <g class="docking-ring-outer">
                            <circle class="dial-ring dial-ring--outer" cx="140" cy="140" r="110"/>
                            <circle class="dial-arc dial-arc--outer" cx="140" cy="140" r="110"/>
                            ${dialOuterTicks.join('')}
                        </g>
                        <g class="docking-ring-inner">
                            <circle class="dial-ring dial-ring--inner" cx="140" cy="140" r="82"/>
                            ${dialInnerNotches}
                            ${dialInnerBeads}
                        </g>
                        <g class="docking-horizon-ring">
                            <circle class="dial-ring dial-ring--horizon" cx="140" cy="140" r="59"/>
                            <circle class="dial-horizon-crescent" cx="140" cy="140" r="59" stroke="url(#${gradId})"/>
                        </g>
                    </svg>
                    <div class="docking-core">
                        <img src="${logoSrc}" alt="">
                    </div>
                </div>
                <div class="docking-telemetry" role="status" aria-live="polite">
                    <div class="docking-steps" aria-hidden="true">
                        <span data-docking-step="0" data-state="active"></span>
                        <span data-docking-step="1" data-state="pending"></span>
                        <span data-docking-step="2" data-state="pending"></span>
                    </div>
                    <p class="docking-status-text" data-docking-text>${initialStep}</p>
                </div>
            </div>`;
}

export function setDockingStep(container: HTMLElement | null, stepIndex: number, label?: string): void {
    if (!container) return;
    const clamped = Math.max(0, Math.min(2, Number(stepIndex) || 0));
    container.dataset.dockingStep = String(clamped);
    for (const dot of container.querySelectorAll<HTMLElement>('[data-docking-step]')) {
        const idx = Number(dot.dataset.dockingStep);
        dot.dataset.state = idx < clamped ? 'done' : idx === clamped ? 'active' : 'pending';
    }
    const textEl = container.querySelector<HTMLElement>('[data-docking-text]');
    if (textEl && label && textEl.textContent !== label) {
        textEl.textContent = label;
        if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
            textEl.animate(
                [
                    { opacity: 0.35, transform: 'translateY(3px)' },
                    { opacity: 1, transform: 'none' }
                ],
                { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' }
            );
        }
    }
}

export function flowState(id: string, state?: string, label?: string): void {
    const target = document.getElementById(id);
    if (!target) return;
    target.textContent = label ?? '';
    const item = target.closest('li');
    if (item) item.dataset.state = state ?? '';
}

export function createTopologyController(): TopologyController {
    const topology = document.querySelector<HTMLElement>('[data-topology]');
    const workspaceDiagram = topology?.dataset.topology === 'workspace';
    let syncTopologyVisibilityImpl: (() => void) | null = null;

    function syncTopologyVisibility(): void {
        if (syncTopologyVisibilityImpl) {
            syncTopologyVisibilityImpl();
            return;
        }
        if (!topology) return;
        const hostHidden = document.documentElement.dataset.windowHidden === 'true';
        if (document.hidden || hostHidden || topology.closest('[hidden]')) {
            topology.dataset.visible = 'false';
        }
    }

    const diagramWidth = workspaceDiagram ? 600 : 450;
    const diagramHeight = workspaceDiagram ? 196 : 248;

    function topologyNode(name: string, symbol: string, label: string, action?: string): string {
        const tag = action ? 'button' : 'div';
        const attributes = action ? ` type="button" title="${action}" aria-label="${label}，${action}"` : '';
        const coords = WORKSPACE_NODES[name];
        if (workspaceDiagram && coords) {
            const side = name === 'cloud' || name === 'localModel' ? 'right' : 'left';
            const position = ` style="--node-x:${((coords[0] / diagramWidth) * 100).toFixed(4)}%;--node-y:${((coords[1] / diagramHeight) * 100).toFixed(4)}%"`;
            return `<${tag} class="topology-node topology-pill" data-node="${name}" data-side="${side}"${position}${attributes}>
                <span class="topology-pill-icon" aria-hidden="true">${icon(symbol)}</span><span class="topology-pill-label">${label}</span></${tag}>`;
        }
        return `<${tag} class="topology-node" data-node="${name}"${attributes}>
            <span class="topology-tile">${icon(symbol)}</span><span>${label}</span></${tag}>`;
    }

    function topologyWireBadge(
        name: string,
        badgeKind: 'remote' | 'egress',
        symbol: string,
        label: string,
        action: string
    ): string {
        const coords = WORKSPACE_NODES[name];
        const position = workspaceDiagram && coords
            ? ` style="--node-x:${((coords[0] / diagramWidth) * 100).toFixed(4)}%;--node-y:${((coords[1] / diagramHeight) * 100).toFixed(4)}%"`
            : '';
        return `<button type="button" class="topology-node topology-wire-badge" data-node="${name}" data-badge="${badgeKind}"${position} title="${action}" aria-label="${label}，${action}">
            <span class="topology-wire-badge-icon" aria-hidden="true">${icon(symbol)}</span><span class="topology-wire-badge-label">${label}</span></button>`;
    }

    const routes: Record<string, string> = workspaceDiagram
        ? {
              agent: 'M134 48C199.5 48 199.5 84 265 84',
              gateway: 'M134 148C199.5 148 199.5 112 265 112',
              cloud: 'M335 84C400.5 84 400.5 48 466 48',
              localModel: 'M335 112C400.5 112 400.5 148 466 148'
          }
        : {
              cloud: 'M70 66H104C140 66 117 104 155 104H225',
              localModel: 'M70 182H104C140 182 117 144 155 144H225',
              agent: 'M225 104H295C333 104 310 66 346 66H380',
              bridge: 'M225 144H295C333 144 310 182 346 182H380'
          };

    if (topology) {
        const logoAttr = topology.dataset.logo ?? '';
        topology.innerHTML = `
            <svg class="topology-wires" viewBox="0 0 ${diagramWidth} ${diagramHeight}" preserveAspectRatio="none" aria-hidden="true">
                ${
                    workspaceDiagram
                        ? buildWorkspaceWireDefs()
                        : `<ellipse class="orbit" cx="225" cy="124" rx="81" ry="74"/>
                       <ellipse class="orbit orbit-outer" cx="225" cy="124" rx="112" ry="101"/>
                       <path class="topology-guides" d="M103 124H347M225 14V234"/>`
                }
                ${Object.entries(routes)
                    .map(([name, coordinates]) => {
                        const ports = workspaceDiagram ? WORKSPACE_PORTS[name] : undefined;
                        const portDots = ports
                            ? `<circle class="route-port route-port--end" cx="${ports[0][0]}" cy="${ports[0][1]}" r="2.2"/>
                        <circle class="route-port route-port--hub" cx="${ports[1][0]}" cy="${ports[1][1]}" r="2.2"/>`
                            : '';
                        return `
                    <g data-wire="${name}">
                        <path class="route-track" d="${coordinates}" pathLength="100"/>
                        <path class="route-trail" d="${coordinates}" pathLength="100"/>
                        <path class="route-light" d="${coordinates}" pathLength="100"/>
                        ${portDots}
                    </g>`;
                    })
                    .join('')}
            </svg>
            <div class="topology-core"${workspaceDiagram ? ' style="--core-x:50%;--core-y:50%"' : ''}>
                ${
                    workspaceDiagram
                        ? `<a class="stop-workspace" href="tauri://localhost/vm.html?action=stop" aria-label="停止工作区" title="停止工作区">
                    <img src="${logoAttr}" alt="">${icon('stop')}
                    <span class="topology-core-caption" aria-hidden="true">停止工作区</span>
                </a>`
                        : `<img src="${logoAttr}" alt="">`
                }
            </div>
            ${
                workspaceDiagram
                    ? topologyNode('agent', 'terminal', '本机 CLI', '打开启动器') +
                      topologyNode('gateway', 'mac', '我的其他设备', '管理远程访问') +
                      topologyWireBadge('remoteBadge', 'remote', 'lock', '远程访问', '前往远程访问') +
                      topologyWireBadge('egress', 'egress', 'shield', '固定出口', '管理固定出口') +
                      topologyNode('cloud', 'cloud', '云端模型', '管理云端模型来源') +
                      topologyNode('localModel', 'chip', '本地模型', '管理本地模型来源')
                    : ['cloud', 'chip', 'terminal', 'shield']
                          .map(
                              symbol =>
                                  `<span class="intro-node topology-tile" data-symbol="${symbol}" aria-hidden="true">${icon(symbol)}</span>`
                          )
                          .join('')
            }`;
        let topologyIntersecting = false;
        const applyTopologyVisibility = (): void => {
            if (!topology) return;
            const hostHidden = document.documentElement.dataset.windowHidden === 'true';
            const visible =
                topologyIntersecting && !document.hidden && !hostHidden && !topology.closest('[hidden]');
            topology.dataset.visible = String(visible);
        };
        const observer = new IntersectionObserver(([entry]) => {
            if (entry) {
                topologyIntersecting = entry.isIntersecting;
                applyTopologyVisibility();
            }
        });
        observer.observe(topology);
        document.addEventListener('visibilitychange', applyTopologyVisibility);
        syncTopologyVisibilityImpl = applyTopologyVisibility;
    }

    function topologyState(
        input: TopologyStateInput | NodeSnapshot | null | undefined,
        _options?: Record<string, unknown>
    ): void {
        if (!workspaceDiagram || !topology || !input) return;
        const raw = input as Record<string, unknown>;
        const workspace = typeof raw.workspace === 'string' ? raw.workspace : 'idle';
        const models = typeof raw.models === 'string' ? raw.models : 'idle';
        const gateway = typeof raw.gateway === 'string' ? raw.gateway : 'idle';
        const active = typeof raw.active === 'number' ? raw.active : 0;
        const recentCount = typeof raw.recentCount === 'number' ? raw.recentCount : 0;
        const gatewayUrl = typeof raw.gatewayUrl === 'string' ? raw.gatewayUrl : undefined;
        const agentRunning = Boolean(raw.agentRunning);
        const subscriberActive = Boolean(raw.subscriberActive);
        const hasCloud = Boolean(raw.hasCloud);
        const hasLocal = Boolean(raw.hasLocal);
        const egressReady = Boolean(raw.egressReady);
        const rawEgressState = typeof raw.egressState === 'string' ? raw.egressState : '';
        const egressState = rawEgressState || (egressReady ? 'online' : 'idle');
        const rawRegion = typeof raw.egressRegion === 'string' ? raw.egressRegion.trim().toUpperCase() : '';
        const egressRegion = /^[A-Z]{2,4}$/.test(rawRegion) ? rawRegion : '';
        const vmWorkspace = Boolean(raw.vmWorkspace);

        topology.dataset.workspace = workspace;
        const isOnline = workspace === 'online';
        const isActive = isOnline && active > 0;
        const isWarm = isOnline && !isActive && recentCount > 0;
        const activityLevel = !isOnline ? 'offline' : isActive ? 'active' : isWarm ? 'warm' : 'idle';
        const flowSpeed = isActive ? '1.35s' : isWarm ? '2.6s' : '4.8s';
        topology.dataset.active = String(isActive);
        topology.dataset.activity = activityLevel;
        topology.dataset.gateway = gateway === 'online' ? (isActive ? 'active' : 'ok') : gateway;
        topology.dataset.remoteActive = String(subscriberActive);
        topology.dataset.egress = egressState === 'online' ? 'ok' : egressState;
        topology.style.setProperty('--flow-speed', flowSpeed);
        const states: Record<string, string> = workspaceDiagram
            ? {
                  agent: agentRunning ? 'online' : 'idle',
                  gateway,
                  remoteBadge: gateway,
                  cloud: hasCloud ? 'online' : 'idle',
                  localModel: hasLocal ? 'online' : 'idle',
                  egress: egressState
              }
            : { client: workspace, vm: workspace, models, gateway };
        if (workspaceDiagram) {
            const agentTile = topology.querySelector<HTMLElement>('[data-node="agent"]');
            const agentLabel = vmWorkspace ? '工作区 CLI' : '本机 CLI';
            const agentAction = vmWorkspace ? '打开工具管理' : '打开启动器';
            if (agentTile) {
                const labelEl = agentTile.querySelector<HTMLElement>('.topology-pill-label');
                if (labelEl && labelEl.textContent !== agentLabel) {
                    labelEl.textContent = agentLabel;
                }
                agentTile.title = agentAction;
                agentTile.setAttribute('aria-label', `${agentLabel}，${agentAction}`);
            }

            let host = '';
            try {
                if (gatewayUrl) host = new URL(gatewayUrl).host;
            } catch {
                // ignore invalid URL
            }

            const gatewayPill = topology.querySelector<HTMLElement>('[data-node="gateway"]');
            if (gatewayPill) {
                const gatewayTitle = host ? `前往远程访问（${host}）` : '管理远程访问';
                gatewayPill.title = gatewayTitle;
                gatewayPill.setAttribute('aria-label', `我的其他设备，${gatewayTitle}`);
            }

            const remoteBadge = topology.querySelector<HTMLElement>('[data-node="remoteBadge"]');
            if (remoteBadge) {
                const remoteLabel = '远程访问';
                const labelEl = remoteBadge.querySelector<HTMLElement>('.topology-wire-badge-label');
                if (labelEl && labelEl.textContent !== remoteLabel) {
                    labelEl.textContent = remoteLabel;
                }
                const remoteTitle = host ? `前往远程访问（${host}）` : '前往远程访问';
                remoteBadge.title = remoteTitle;
                remoteBadge.setAttribute(
                    'aria-label',
                    host ? `${remoteLabel}（${host}），前往远程访问` : `${remoteLabel}，前往远程访问`
                );
            }

            const egressBadge = topology.querySelector<HTMLElement>('[data-node="egress"]');
            const egressLabel = egressState === 'online' && egressRegion ? `${egressRegion} 出口` : '固定出口';
            if (egressBadge) {
                const labelEl = egressBadge.querySelector<HTMLElement>('.topology-wire-badge-label');
                if (labelEl && labelEl.textContent !== egressLabel) {
                    labelEl.textContent = egressLabel;
                }
                const egressTitle =
                    egressState === 'online'
                        ? egressRegion
                            ? `固定出口（${egressRegion}），管理固定出口`
                            : '固定出口已就绪，管理固定出口'
                        : egressState === 'pending'
                            ? '固定出口连接中，查看固定出口'
                            : '固定出口未启用，前往开启';
                egressBadge.title = egressTitle;
                egressBadge.setAttribute('aria-label', `${egressLabel}，${egressTitle}`);
            }

            topology.setAttribute(
                'aria-label',
                `${agentLabel}与我的其他设备通过 ModelCat 调用云端模型（${hasCloud ? '已配置' : '未配置'}${egressState === 'online' ? `，${egressLabel}已就绪` : ''}）和本地模型（${hasLocal ? '已配置' : '未配置'}）。`
            );
        }
        for (const [node, state] of Object.entries(states)) {
            const tile = topology.querySelector<HTMLElement>('[data-node="' + node + '"]');
            const wire = topology.querySelector<SVGElement>('[data-wire="' + node + '"]');
            if (tile && tile.dataset.state !== state) tile.dataset.state = state;
            if (wire && wire.dataset.state !== state) wire.dataset.state = state;
        }
    }

    return {
        topologyState,
        syncTopologyVisibility,
        flowState
    };
}
