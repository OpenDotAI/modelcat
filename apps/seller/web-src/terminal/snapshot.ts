import { apiPathForHost, LOCAL_HOST_ID, makeTabKey, normalizeHostId, parseTabKey } from './hosts';
import { persistSessionCustomNames, sanitizeCustomName } from './titles';
import {
    LAYOUT_PRESET_MAP,
    MAX_RESTORE_SESSIONS,
    MAX_SNAPSHOT_AGE_MS,
    MIN_COL_WEIGHT,
    MIN_ROW_WEIGHT,
    STORAGE_SNAPSHOT_KEY,
    type LayoutPresetId,
    type PersistedSessionSpec,
    type PersistedWorkspaceEntry,
    type PersistedWorkspaceSnapshot,
    type TerminalContext,
    type TerminalSession,
    type TerminalSessionsListResponse,
    type TerminalToolKind,
    type WorkspaceTab,
} from './types';
import {
    asApiError,
    clampNumber,
    effectiveAgentState,
    isLayoutPresetId,
    isProxyUnavailableError,
    normalizeWeights,
} from './utils';

const MAX_FUTURE_CLOCK_SKEW_MS = 60 * 60 * 1000;

export function normalizeTerminalToolKind(raw: unknown): TerminalToolKind | null {
    if (typeof raw !== 'string') return null;
    const normalized = raw.trim().toLowerCase();
    if (
        normalized === 'shell'
        || normalized === 'agy'
        || normalized === 'codex'
        || normalized === 'claude'
    ) {
        return normalized;
    }
    return null;
}

function isInvalidCwdError(err: unknown): boolean {
    const info = asApiError(err);
    if (info.status !== undefined && info.status !== 400) {
        return false;
    }
    const msg = String(info.message || '').toLowerCase();
    return (
        msg.includes('工作目录')
        || msg.includes('有效目录')
        || msg.includes('目录不存在')
        || msg.includes('directory')
        || msg.includes('path')
        || msg.includes('enoent')
    );
}

function normalizeSessionForHost(raw: TerminalSession, hostId: string): TerminalSession {
    const normalizedHost = normalizeHostId(hostId);
    const remoteId = raw.remote_session_id || parseTabKey(raw.id).sessionId;
    const tabKey = makeTabKey(normalizedHost, remoteId);
    return {
        ...raw,
        id: tabKey,
        host_id: normalizedHost,
        remote_session_id: remoteId,
    };
}

function countSnapshotSpecs(snapshot: PersistedWorkspaceSnapshot): number {
    let count = 0;
    for (const ws of snapshot.workspaces) {
        for (const slot of ws.slots) {
            if (slot) count += 1;
        }
    }
    return count;
}

function snapshotHasLocalSession(snapshot: PersistedWorkspaceSnapshot): boolean {
    for (const ws of snapshot.workspaces) {
        for (const slot of ws.slots) {
            if (slot && normalizeHostId(slot.hostId) === LOCAL_HOST_ID) {
                return true;
            }
        }
    }
    return false;
}

function snapshotHasRemoteSession(snapshot: PersistedWorkspaceSnapshot): boolean {
    for (const ws of snapshot.workspaces) {
        for (const slot of ws.slots) {
            if (slot && normalizeHostId(slot.hostId) !== LOCAL_HOST_ID) {
                return true;
            }
        }
    }
    return false;
}

function canonicalSpecTabKey(spec: PersistedSessionSpec): string {
    if (!spec.sessionId) return '';
    const hostId = normalizeHostId(spec.hostId);
    const parsed = parseTabKey(spec.sessionId);
    return makeTabKey(hostId, parsed.sessionId);
}

export function registerSnapshotController(ctx: TerminalContext): void {
    const { state, actions } = ctx;

    function specMatchesLiveTabKey(spec: PersistedSessionSpec, liveKey: string | null | undefined): boolean {
        if (!liveKey || !spec.sessionId) return false;
        if (liveKey === spec.sessionId) return true;
        const canonical = canonicalSpecTabKey(spec);
        return Boolean(canonical && liveKey === canonical);
    }

    function snapshotNeedsReconciliation(snapshot: PersistedWorkspaceSnapshot): boolean {
        if (snapshotHasLocalSession(snapshot)) {
            return true;
        }
        for (const ws of snapshot.workspaces) {
            for (const slot of ws.slots) {
                if (!slot) continue;
                if (!slot.sessionId) return true;
                const canonical = canonicalSpecTabKey(slot);
                if (!state.tabs.has(slot.sessionId) && (!canonical || !state.tabs.has(canonical))) {
                    return true;
                }
            }
            const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
            if (def.cols * def.rows > 1) {
                const matched = state.workspaces.some(liveWs => {
                    if (liveWs.layoutPreset !== ws.layoutPreset) return false;
                    if (liveWs.slotSessionIds.length !== ws.slots.length) return false;
                    for (let i = 0; i < ws.slots.length; i++) {
                        const spec = ws.slots[i];
                        const liveSid = liveWs.slotSessionIds[i] ?? null;
                        if (!spec) {
                            if (liveSid) return false;
                        } else if (!specMatchesLiveTabKey(spec, liveSid)) {
                            return false;
                        }
                    }
                    return true;
                });
                if (!matched) {
                    return true;
                }
            }
        }
        return false;
    }

    function loadWorkspaceSnapshot(): PersistedWorkspaceSnapshot | null {
        try {
            const raw = localStorage.getItem(STORAGE_SNAPSHOT_KEY);
            if (!raw) return null;
            const parsed: unknown = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                return null;
            }
            const rec = parsed as Record<string, unknown>;
            if (rec.version !== 1) return null;
            const savedAt = typeof rec.savedAt === 'number' ? rec.savedAt : NaN;
            const now = Date.now();
            if (
                !Number.isFinite(savedAt)
                || savedAt <= 0
                || now - savedAt > MAX_SNAPSHOT_AGE_MS
                || savedAt > now + MAX_FUTURE_CLOCK_SKEW_MS
            ) {
                return null;
            }
            if (!Array.isArray(rec.workspaces) || rec.workspaces.length === 0) {
                return null;
            }

            let totalSpecs = 0;
            const rawActiveIndex = typeof rec.activeWorkspaceIndex === 'number' && Number.isFinite(rec.activeWorkspaceIndex)
                ? Math.floor(rec.activeWorkspaceIndex)
                : 0;
            let mappedActiveIndex = 0;
            const workspaces: PersistedWorkspaceEntry[] = [];

            for (let rawIdx = 0; rawIdx < rec.workspaces.length; rawIdx++) {
                if (totalSpecs >= MAX_RESTORE_SESSIONS) break;
                const item = rec.workspaces[rawIdx];
                if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
                const wRec = item as Record<string, unknown>;
                const layoutPreset: LayoutPresetId = isLayoutPresetId(wRec.layoutPreset)
                    ? wRec.layoutPreset
                    : '1x1';
                const def = LAYOUT_PRESET_MAP[layoutPreset];
                const slotCount = def.cols * def.rows;
                const rawSlots = Array.isArray(wRec.slots) ? wRec.slots : [];

                let wsValidCount = 0;
                const slots: Array<PersistedSessionSpec | null> = Array.from({ length: slotCount }, (_, i) => {
                    if (totalSpecs >= MAX_RESTORE_SESSIONS) return null;
                    const rawSpec = rawSlots[i];
                    if (!rawSpec || typeof rawSpec !== 'object' || Array.isArray(rawSpec)) return null;
                    const sRec = rawSpec as Record<string, unknown>;
                    const toolKind = normalizeTerminalToolKind(sRec.toolKind);
                    if (!toolKind) return null;
                    const sessionId = typeof sRec.sessionId === 'string' ? sRec.sessionId.trim() : '';
                    const hostId = normalizeHostId(sRec.hostId);
                    const cwd = typeof sRec.cwd === 'string' ? sRec.cwd.trim() : '';
                    const modelId = typeof sRec.modelId === 'string' && sRec.modelId.trim()
                        ? sRec.modelId.trim()
                        : null;
                    const pinnedCanonicalId = typeof sRec.pinnedCanonicalId === 'string' && sRec.pinnedCanonicalId.trim()
                        ? sRec.pinnedCanonicalId.trim()
                        : null;
                    const customName = sanitizeCustomName(sRec.customName);
                    totalSpecs += 1;
                    wsValidCount += 1;
                    return {
                        sessionId,
                        hostId,
                        toolKind,
                        cwd,
                        modelId,
                        crossPoolAuto: Boolean(sRec.crossPoolAuto),
                        pinnedCanonicalId,
                        skipPermissions: Boolean(sRec.skipPermissions),
                        proxyEnabled: Boolean(sRec.proxyEnabled),
                        ...(customName ? { customName } : {}),
                    };
                });

                if (wsValidCount === 0) continue;

                const colWeights = normalizeWeights(wRec.colWeights, def.cols, MIN_COL_WEIGHT);
                const rowWeights = normalizeWeights(wRec.rowWeights, def.rows, MIN_ROW_WEIGHT);
                const focusedSlotIndex = clampNumber(
                    typeof wRec.focusedSlotIndex === 'number' && Number.isFinite(wRec.focusedSlotIndex)
                        ? Math.floor(wRec.focusedSlotIndex)
                        : 0,
                    0,
                    Math.max(0, slotCount - 1)
                );
                const zoomedSlotIndex = (
                    slotCount > 1
                    && typeof wRec.zoomedSlotIndex === 'number'
                    && Number.isInteger(wRec.zoomedSlotIndex)
                    && wRec.zoomedSlotIndex >= 0
                    && wRec.zoomedSlotIndex < slotCount
                ) ? wRec.zoomedSlotIndex : null;

                const collapsedSet = new Set<number>();
                if (slotCount > 1 && Array.isArray(wRec.collapsedSlots)) {
                    for (const idx of wRec.collapsedSlots) {
                        if (typeof idx === 'number' && Number.isInteger(idx) && idx >= 0 && idx < slotCount) {
                            collapsedSet.add(idx);
                        }
                    }
                }
                if (collapsedSet.size >= slotCount) collapsedSet.clear();

                const customName = sanitizeCustomName(wRec.customName);
                if (rawIdx === rawActiveIndex) {
                    mappedActiveIndex = workspaces.length;
                }
                workspaces.push({
                    ...(customName ? { customName } : {}),
                    layoutPreset,
                    focusedSlotIndex,
                    zoomedSlotIndex,
                    collapsedSlots: [...collapsedSet].sort((a, b) => a - b),
                    colWeights,
                    rowWeights,
                    slots,
                });
            }

            if (workspaces.length === 0) return null;

            return {
                version: 1,
                savedAt,
                activeWorkspaceIndex: clampNumber(mappedActiveIndex, 0, workspaces.length - 1),
                workspaces,
            };
        } catch {
            return null;
        }
    }

    function saveWorkspaceSnapshot(): void {
        if (state.remoteMode || state.restoringSnapshot || state.sessionsOrder.length === 0) {
            return;
        }
        // Before the Desktop shell delivers the authoritative SSH hosts roster on cold boot,
        // never clobber an existing snapshot containing remote SSH sessions.
        if (!state.hasReceivedAuthoritativeHostsRoster) {
            const existing = loadWorkspaceSnapshot();
            if (existing && snapshotHasRemoteSession(existing)) {
                return;
            }
        }
        // Before initial auto-restore has run (e.g. one Desktop SSH host auto-reconnected while
        // Terminal page is still hidden on startup), never overwrite a snapshot that still needs
        // local sessions, missing remote sessions, or split layouts reconciled!
        if (!state.hasAttemptedAutoRestore) {
            const allLiveAreRemote = state.sessionsOrder.every(sid => {
                const tab = state.tabs.get(sid);
                return Boolean(tab && tab.hostId !== LOCAL_HOST_ID);
            });
            if (allLiveAreRemote) {
                const existing = loadWorkspaceSnapshot();
                if (existing && snapshotNeedsReconciliation(existing)) {
                    return;
                }
            }
        }
        try {
            if (state.activeWorkspaceId) {
                actions.syncActiveWorkspaceFromState();
            }
            let totalSpecs = 0;
            let activeWorkspaceIndex = 0;
            const entries: PersistedWorkspaceEntry[] = [];

            for (const ws of state.workspaces) {
                if (totalSpecs >= MAX_RESTORE_SESSIONS) break;
                const def = LAYOUT_PRESET_MAP[ws.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
                const slotCount = def.cols * def.rows;
                let wsValidCount = 0;

                const slots: Array<PersistedSessionSpec | null> = Array.from({ length: slotCount }, (_, i) => {
                    if (totalSpecs >= MAX_RESTORE_SESSIONS) return null;
                    const sid = ws.slotSessionIds[i] ?? null;
                    if (!sid) return null;
                    const tab = state.tabs.get(sid);
                    if (!tab || tab.disposed) return null;
                    const s = tab.session;
                    const toolKind = normalizeTerminalToolKind(s.tool_kind) ?? 'shell';
                    const customName = actions.getSessionCustomName(sid);
                    totalSpecs += 1;
                    wsValidCount += 1;
                    return {
                        sessionId: sid,
                        hostId: normalizeHostId(tab.hostId),
                        toolKind,
                        cwd: typeof s.cwd === 'string' ? s.cwd.trim() : '',
                        modelId: typeof s.model_id === 'string' && s.model_id.trim() ? s.model_id.trim() : null,
                        crossPoolAuto: Boolean(s.cross_pool_auto),
                        pinnedCanonicalId: typeof s.pinned_canonical_id === 'string' && s.pinned_canonical_id.trim()
                            ? s.pinned_canonical_id.trim()
                            : null,
                        skipPermissions: Boolean(s.skip_permissions),
                        proxyEnabled: Boolean(s.proxy_enabled),
                        ...(customName ? { customName } : {}),
                    };
                });

                if (wsValidCount === 0) continue;
                if (ws.id === state.activeWorkspaceId) {
                    activeWorkspaceIndex = entries.length;
                }
                entries.push({
                    ...(ws.customName ? { customName: ws.customName } : {}),
                    layoutPreset: ws.layoutPreset,
                    focusedSlotIndex: clampNumber(ws.focusedSlotIndex, 0, Math.max(0, slotCount - 1)),
                    zoomedSlotIndex: (
                        slotCount > 1
                        && typeof ws.zoomedSlotIndex === 'number'
                        && ws.zoomedSlotIndex >= 0
                        && ws.zoomedSlotIndex < slotCount
                    ) ? ws.zoomedSlotIndex : null,
                    collapsedSlots: slotCount > 1
                        ? [...ws.collapsedSlots].filter(i => Number.isInteger(i) && i >= 0 && i < slotCount)
                        : [],
                    colWeights: ws.colWeights.map(w => Number(w.toFixed(6))),
                    rowWeights: ws.rowWeights.map(w => Number(w.toFixed(6))),
                    slots,
                });
            }

            if (entries.length === 0) return;

            const snapshot: PersistedWorkspaceSnapshot = {
                version: 1,
                savedAt: Date.now(),
                activeWorkspaceIndex: clampNumber(activeWorkspaceIndex, 0, entries.length - 1),
                workspaces: entries,
            };
            localStorage.setItem(STORAGE_SNAPSHOT_KEY, JSON.stringify(snapshot));
        } catch {
            // Ignore storage quota or private mode errors
        }
    }

    function clearWorkspaceSnapshot(): void {
        try {
            localStorage.removeItem(STORAGE_SNAPSHOT_KEY);
        } catch {
            // Ignore storage errors
        }
    }

    function hasRestorableSnapshot(): boolean {
        return loadWorkspaceSnapshot() !== null;
    }

    function countRestorableSnapshotSessions(): number {
        const snapshot = loadWorkspaceSnapshot();
        return snapshot ? countSnapshotSpecs(snapshot) : 0;
    }

    function maybeAutoRestoreWorkspaceSnapshot(): void {
        if (
            !state.isPageVisible
            || !state.hasSyncedFromServer
            || state.remoteMode
            || !state.api
            || state.hasAttemptedAutoRestore
            || state.restoringSnapshot
        ) {
            return;
        }
        const snapshot = loadWorkspaceSnapshot();
        if (!snapshot) {
            state.hasAttemptedAutoRestore = true;
            return;
        }

        // Wait for the authoritative SSH hosts roster from Desktop before auto-restoring any
        // snapshot that references remote SSH sessions, with a 1500ms fallback for standalone harnesses.
        if (snapshotHasRemoteSession(snapshot) && !state.hasReceivedAuthoritativeHostsRoster) {
            if (!state.rosterWaitTimer) {
                state.rosterWaitTimer = window.setTimeout(() => {
                    state.rosterWaitTimer = 0;
                    if (!state.hasReceivedAuthoritativeHostsRoster) {
                        state.hasReceivedAuthoritativeHostsRoster = true;
                        maybeAutoRestoreWorkspaceSnapshot();
                    }
                }, 1500);
            }
            return;
        }

        if (state.sessionsOrder.length === 0) {
            void restoreWorkspaceSnapshot({ auto: true });
            return;
        }

        // If every currently live session belongs to a remote SSH host (e.g. one or more Desktop
        // SSH hosts auto-reconnected before the user opened Terminal) while the snapshot still has
        // missing local sessions, missing remote sessions, or unmatched split layouts, reconcile
        // them cleanly while reusing all already-live remote sessions without duplicates.
        const allLiveAreRemote = state.sessionsOrder.every(sid => {
            const tab = state.tabs.get(sid);
            return Boolean(tab && tab.hostId !== LOCAL_HOST_ID);
        });
        if (allLiveAreRemote && snapshotNeedsReconciliation(snapshot)) {
            void restoreWorkspaceSnapshot({ auto: true });
            return;
        }

        // Local sessions are already alive (e.g. WebUI reload while backend stayed up) or all
        // remote sessions and split layouts already match: leave untouched.
        state.hasAttemptedAutoRestore = true;
    }

    async function restoreWorkspaceSnapshot(opts: { auto?: boolean } = {}): Promise<void> {
        if (!state.api || state.remoteMode || state.restoringSnapshot) return;
        const isAuto = Boolean(opts.auto);
        if (state.rosterWaitTimer) {
            window.clearTimeout(state.rosterWaitTimer);
            state.rosterWaitTimer = 0;
        }
        const snapshot = loadWorkspaceSnapshot();
        if (!snapshot) {
            if (isAuto) state.hasAttemptedAutoRestore = true;
            actions.renderEmptyState();
            return;
        }
        if (isAuto) {
            if (state.hasAttemptedAutoRestore) return;
            state.hasAttemptedAutoRestore = true;
        }

        state.restoringSnapshot = true;
        state.sessionListSeq++;
        actions.renderEmptyState();

        const remoteConnectCache = new Map<string, { ok: boolean; error?: string }>();
        const remoteLiveSessionsCache = new Map<string, Map<string, TerminalSession>>();
        const reusedTabKeys = new Set<string>();
        const skippedOfflineHosts = new Set<string>();
        const skippedDeletedHosts = new Set<string>();
        let restoredCount = 0;
        let failedSessions = 0;
        let customNamesChanged = false;

        const baseSize = actions.estimateSize();

        async function getLiveRemoteSessions(hostId: string): Promise<Map<string, TerminalSession>> {
            const cached = remoteLiveSessionsCache.get(hostId);
            if (cached) return cached;
            const map = new Map<string, TerminalSession>();
            try {
                const data = await state.api!<TerminalSessionsListResponse>(
                    apiPathForHost(hostId, '/api/terminal/sessions')
                );
                const rawList = Array.isArray(data?.sessions) ? data.sessions : [];
                for (const raw of rawList) {
                    if (!raw?.id) continue;
                    const normalized = normalizeSessionForHost(raw, hostId);
                    map.set(normalized.id, normalized);
                }
            } catch {
                // Fall back to any already-known live tabs on this host.
                for (const tab of state.tabs.values()) {
                    if (!tab.disposed && tab.hostId === hostId) {
                        map.set(tab.id, tab.session);
                    }
                }
            }
            remoteLiveSessionsCache.set(hostId, map);
            return map;
        }

        async function createSessionFromSpec(
            hostId: string,
            spec: PersistedSessionSpec,
            cols: number,
            rows: number
        ): Promise<TerminalSession | null> {
            const endpoint = apiPathForHost(hostId, '/api/terminal/sessions');
            let payload: Record<string, unknown> = {
                tool: spec.toolKind,
                cwd: spec.cwd || undefined,
                model_id: spec.modelId,
                cross_pool_auto: spec.crossPoolAuto,
                pinned_canonical_id: spec.pinnedCanonicalId,
                skip_permissions: spec.skipPermissions,
                proxy_enabled: spec.proxyEnabled,
                cols,
                rows,
            };
            let retriedProxy = false;
            let retriedCwd = false;

            for (let attempt = 0; attempt < 3; attempt++) {
                try {
                    const raw = await state.api!<TerminalSession>(endpoint, payload);
                    if (!raw?.id) {
                        failedSessions += 1;
                        return null;
                    }
                    restoredCount += 1;
                    return normalizeSessionForHost(raw, hostId);
                } catch (err: unknown) {
                    if (!retriedProxy && payload.proxy_enabled === true && isProxyUnavailableError(err)) {
                        retriedProxy = true;
                        payload = { ...payload, proxy_enabled: false };
                        continue;
                    }
                    if (!retriedCwd && spec.toolKind === 'shell' && typeof payload.cwd === 'string' && payload.cwd && isInvalidCwdError(err)) {
                        retriedCwd = true;
                        payload = { ...payload, cwd: undefined };
                        continue;
                    }
                    failedSessions += 1;
                    return null;
                }
            }
            failedSessions += 1;
            return null;
        }

        async function restoreSingleSpec(spec: PersistedSessionSpec): Promise<TerminalSession | null> {
            const hostId = normalizeHostId(spec.hostId);
            if (hostId !== LOCAL_HOST_ID) {
                const hostInfo = actions.getHostById(hostId);
                if (!hostInfo) {
                    skippedDeletedHosts.add(hostId);
                    return null;
                }
                let conn = remoteConnectCache.get(hostId);
                if (!conn) {
                    conn = await actions.ensureHostConnected(hostId);
                    remoteConnectCache.set(hostId, conn);
                }
                if (!conn.ok) {
                    skippedOfflineHosts.add(hostId);
                    return null;
                }
                const liveMap = await getLiveRemoteSessions(hostId);
                const candidateKeys: string[] = [];
                if (spec.sessionId) {
                    candidateKeys.push(spec.sessionId);
                    const parsed = parseTabKey(spec.sessionId);
                    const canonicalKey = makeTabKey(hostId, parsed.sessionId);
                    if (canonicalKey !== spec.sessionId) {
                        candidateKeys.push(canonicalKey);
                    }
                }
                for (const key of candidateKeys) {
                    const liveSession = liveMap.get(key);
                    if (liveSession && !reusedTabKeys.has(liveSession.id)) {
                        reusedTabKeys.add(liveSession.id);
                        restoredCount += 1;
                        return liveSession;
                    }
                }
                return createSessionFromSpec(hostId, spec, baseSize.cols, baseSize.rows);
            }

            if (spec.sessionId && !reusedTabKeys.has(spec.sessionId)) {
                const existingLocal = state.tabs.get(spec.sessionId);
                if (existingLocal && !existingLocal.disposed && existingLocal.hostId === LOCAL_HOST_ID) {
                    reusedTabKeys.add(existingLocal.id);
                    restoredCount += 1;
                    return existingLocal.session;
                }
            }
            return createSessionFromSpec(LOCAL_HOST_ID, spec, baseSize.cols, baseSize.rows);
        }

        try {
            const reconstructed: WorkspaceTab[] = [];
            let targetActiveWsId: string | null = null;
            const assignedIds = new Set<string>();

            for (let wsIdx = 0; wsIdx < snapshot.workspaces.length; wsIdx++) {
                const wsEntry = snapshot.workspaces[wsIdx];
                const def = LAYOUT_PRESET_MAP[wsEntry.layoutPreset] || LAYOUT_PRESET_MAP['1x1'];
                const slotCount = def.cols * def.rows;
                const newSlotIds: Array<string | null> = Array.from({ length: slotCount }, () => null);
                let expectedCount = 0;
                let restoredInWs = 0;

                for (let slotIdx = 0; slotIdx < slotCount; slotIdx++) {
                    const spec = wsEntry.slots[slotIdx] ?? null;
                    if (!spec) continue;
                    expectedCount += 1;
                    const session = await restoreSingleSpec(spec);
                    if (!session) continue;

                    const tab = actions.ensureTab(session, { deferConnect: true });
                    tab.unread = false;
                    tab.disconnected = false;
                    tab.reconnectAttempts = 0;
                    state.prevAgentStates.set(session.id, effectiveAgentState(session));

                    if (spec.customName) {
                        if (spec.sessionId && spec.sessionId !== session.id && !state.tabs.has(spec.sessionId)) {
                            state.sessionCustomNames.delete(spec.sessionId);
                        }
                        state.sessionCustomNames.delete(session.id);
                        state.sessionCustomNames.set(session.id, spec.customName);
                        customNamesChanged = true;
                    }

                    newSlotIds[slotIdx] = session.id;
                    assignedIds.add(session.id);
                    restoredInWs += 1;
                }

                if (restoredInWs === 0) continue;

                const baseWs = actions.createWorkspaceTab(null);
                const ws: WorkspaceTab = {
                    id: baseWs.id,
                    ...(wsEntry.customName ? { customName: wsEntry.customName } : {}),
                    layoutPreset: wsEntry.layoutPreset,
                    slotSessionIds: newSlotIds,
                    focusedSlotIndex: clampNumber(wsEntry.focusedSlotIndex, 0, Math.max(0, slotCount - 1)),
                    zoomedSlotIndex: wsEntry.zoomedSlotIndex,
                    collapsedSlots: [...wsEntry.collapsedSlots],
                    colWeights: [...wsEntry.colWeights],
                    rowWeights: [...wsEntry.rowWeights],
                };

                if (restoredInWs < expectedCount) {
                    actions.compactWorkspaceLayout(ws);
                } else {
                    if (ws.zoomedSlotIndex !== null && !ws.slotSessionIds[ws.zoomedSlotIndex]) {
                        ws.zoomedSlotIndex = null;
                    }
                    if (!ws.slotSessionIds[ws.focusedSlotIndex]) {
                        const firstOccupied = ws.slotSessionIds.findIndex(sid => Boolean(sid));
                        ws.focusedSlotIndex = firstOccupied >= 0 ? firstOccupied : 0;
                        ws.collapsedSlots = ws.collapsedSlots.filter(i => i !== ws.focusedSlotIndex);
                    }
                }

                if (actions.workspaceSessionIds(ws).length === 0) continue;
                reconstructed.push(ws);
                if (wsIdx === snapshot.activeWorkspaceIndex) {
                    targetActiveWsId = ws.id;
                }
            }

            if (customNamesChanged) {
                persistSessionCustomNames(state.sessionCustomNames);
            }

            if (reconstructed.length > 0) {
                // Re-read live workspaces/sessions AFTER the async restore loop so any externally
                // attached session arriving mid-restore is preserved cleanly and never dropped.
                if (state.activeWorkspaceId) {
                    actions.syncActiveWorkspaceFromState();
                }
                const liveWorkspaces = state.workspaces.map(ws => ({
                    ...ws,
                    slotSessionIds: [...ws.slotSessionIds],
                    collapsedSlots: [...ws.collapsedSlots],
                    colWeights: [...ws.colWeights],
                    rowWeights: [...ws.rowWeights],
                }));
                const liveSessionIds = [...state.sessionsOrder].filter(sid => {
                    const tab = state.tabs.get(sid);
                    return Boolean(tab && !tab.disposed);
                });

                // Keep any unrelated live workspaces/sessions intact after reconstructed workspaces.
                const finalWorkspaces: WorkspaceTab[] = [...reconstructed];
                for (const prevWs of liveWorkspaces) {
                    const remainingSlots = prevWs.slotSessionIds.map(sid => (
                        sid && state.tabs.has(sid) && !assignedIds.has(sid) ? sid : null
                    ));
                    const remainingIds = remainingSlots.filter((sid): sid is string => Boolean(sid));
                    if (remainingIds.length === 0) continue;
                    const preservedWs: WorkspaceTab = {
                        ...prevWs,
                        slotSessionIds: remainingSlots,
                    };
                    actions.compactWorkspaceLayout(preservedWs);
                    if (actions.workspaceSessionIds(preservedWs).length > 0) {
                        for (const sid of actions.workspaceSessionIds(preservedWs)) {
                            assignedIds.add(sid);
                        }
                        finalWorkspaces.push(preservedWs);
                    }
                }
                for (const sid of liveSessionIds) {
                    if (!assignedIds.has(sid) && state.tabs.has(sid)) {
                        finalWorkspaces.push(actions.createWorkspaceTab(sid));
                        assignedIds.add(sid);
                    }
                }

                // Also append any newly discovered live remote sessions on connected hosts that weren't in the snapshot.
                const nextOrder: string[] = [];
                const orderSeen = new Set<string>();
                for (const ws of finalWorkspaces) {
                    for (const sid of actions.workspaceSessionIds(ws)) {
                        if (!orderSeen.has(sid) && state.tabs.has(sid)) {
                            orderSeen.add(sid);
                            nextOrder.push(sid);
                        }
                    }
                }

                state.workspaces = finalWorkspaces;
                state.sessionsOrder = nextOrder;
                state.legacyHydratePending = false;
                state.hasSeededInitialAgentStates = true;

                const activeWs = (targetActiveWsId
                    ? finalWorkspaces.find(w => w.id === targetActiveWsId)
                    : null) || finalWorkspaces[0];
                actions.loadWorkspaceIntoState(activeWs);
                actions.syncActiveFromFocusedSlot();

                state.restoringSnapshot = false;
                state.sessionListSeq++;
                actions.persistLayout();
                actions.renderLayoutMenuState();
                actions.commitLayoutAndRefresh(state.isPageVisible, true);
            } else {
                state.restoringSnapshot = false;
                actions.renderEmptyState();
            }

            if (restoredCount > 0) {
                const prefix = isAuto ? '已自动恢复' : '已恢复';
                const notes: string[] = [];
                if (skippedOfflineHosts.size > 0) {
                    notes.push(`${skippedOfflineHosts.size} 个远端主机未连接`);
                }
                if (skippedDeletedHosts.size > 0) {
                    notes.push(`${skippedDeletedHosts.size} 个远端主机已移除`);
                }
                if (failedSessions > 0) {
                    notes.push(`${failedSessions} 个会话未能恢复`);
                }
                const summary = notes.length > 0
                    ? `${prefix} ${restoredCount} 个会话（${notes.join('，')}）`
                    : `${prefix} ${restoredCount} 个会话`;
                state.notify(summary);
            } else if (!isAuto) {
                if (skippedOfflineHosts.size > 0) {
                    state.notify('远端主机未连接，暂未能恢复上次会话');
                } else {
                    state.notify('未能恢复上次会话，请检查目录或工具状态');
                }
            }
        } finally {
            if (state.restoringSnapshot) {
                state.restoringSnapshot = false;
                actions.renderEmptyState();
            }
        }
    }

    actions.saveWorkspaceSnapshot = saveWorkspaceSnapshot;
    actions.clearWorkspaceSnapshot = clearWorkspaceSnapshot;
    actions.loadWorkspaceSnapshot = loadWorkspaceSnapshot;
    actions.hasRestorableSnapshot = hasRestorableSnapshot;
    actions.countRestorableSnapshotSessions = countRestorableSnapshotSessions;
    actions.maybeAutoRestoreWorkspaceSnapshot = maybeAutoRestoreWorkspaceSnapshot;
    actions.restoreWorkspaceSnapshot = restoreWorkspaceSnapshot;
}
