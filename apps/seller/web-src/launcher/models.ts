import {
    isNonChatUtilityModel,
    stripModelRoutePrefixes,
} from '../connections/helpers';
import type {
    AccountStats,
    CatModelOption,
    CatModelRaw,
    LauncherConnection,
    LauncherContext,
    LauncherModel,
    LauncherSnapshot,
    ModelGroups,
    ModelRouteMeta,
    PinnedModelOption,
    PinnedModelRaw,
    PooledModelAcc,
    PooledModelOption,
    RouteKind,
    SplitRouteResult,
    ToolId,
} from './types';
import {
    compareByReleaseDateThenName,
    formatCatCompactMicrosPrice,
    isCatConn,
    isOAuthConn,
    isOfficialApiConn,
    isPinnedClaudeModel,
    isValidBareModel,
    isValidCatScopeSlug,
    isValidRouteScopePrefix,
    isValidScopeSegment,
    lookupReferenceReleaseDate,
} from './utils';

export function isDirectToolConn(conn: LauncherConnection | null | undefined, tool: ToolId): boolean {
    if (!conn || isCatConn(conn)) return false;
    if (tool === 'agy') {
        return conn.protocol === 'antigravity' || conn.protocol === 'gemini_api_key';
    }
    if (tool === 'codex') {
        return conn.source_kind === 'oauth_codex'
            || conn.protocol === 'responses'
            || conn.protocol === 'chat_completions'
            || conn.protocol === 'ollama';
    }
    if (tool === 'claude') {
        return conn.source_kind === 'oauth_claude' || conn.protocol === 'messages';
    }
    return false;
}

export function catModelMatchesTool(model: LauncherModel | null | undefined, tool: ToolId): boolean {
    const wires = Array.isArray(model?.wires)
        ? model.wires.map(w => String(w || '').toLowerCase()).filter(Boolean)
        : (model?.wire ? [String(model.wire).toLowerCase()] : []);
    const expectedWire = tool === 'agy' ? 'gemini' : (tool === 'codex' ? 'responses' : 'messages');
    if (wires.length > 0) {
        if (wires.includes(expectedWire)) return true;
        if (tool === 'codex' && wires.includes('chat_completions')) return true;
        return false;
    }
    const raw = String(model?.name || model?.invoke_model || '').toLowerCase();
    if (!raw) return false;
    if (tool === 'agy') return raw.includes('gemini');
    if (tool === 'codex') return /(^|\/)(gpt-|codex|o[134](-|$))/.test(raw);
    if (tool === 'claude') return raw.includes('claude');
    return false;
}

function modelWiresLower(model: LauncherModel | null | undefined): string[] {
    return Array.isArray(model?.wires)
        ? model.wires.map(w => String(w || '').toLowerCase()).filter(Boolean)
        : (model?.wire ? [String(model.wire).toLowerCase()] : []);
}

function catCodexDedupKey(model: LauncherModel): string {
    const lane = isCatSelfFree(model) ? 'free' : 'paid';
    const ident = String(model.cli_model || model.invoke_model || model.name || '').trim();
    return `${lane}:${ident}`;
}

function filterCatModelsForTool(models: LauncherModel[] | undefined, tool: ToolId): LauncherModel[] {
    const list = Array.isArray(models) ? models : [];
    const matching = list.filter(
        model =>
            catModelMatchesTool(model, tool)
            && !isNonChatUtilityModel(String(model.invoke_model || model.name || ''))
    );
    if (tool !== 'codex') return matching;
    const nativeResponsesKeys = new Set<string>();
    for (const model of matching) {
        if (isCatModelUsable(model) && modelWiresLower(model).includes('responses')) {
            nativeResponsesKeys.add(catCodexDedupKey(model));
        }
    }
    return matching.filter(model => {
        if (modelWiresLower(model).includes('responses')) return true;
        return !nativeResponsesKeys.has(catCodexDedupKey(model));
    });
}

export function isCatModelUsable(model: LauncherModel | null | undefined): boolean {
    return model?.available !== false && model?.online !== false;
}

export function isCatSelfFree(model: LauncherModel | null | undefined): boolean {
    if (model?.source != null && String(model.source).trim() !== '') {
        return model.source === 'self_free';
    }
    return String(model?.invoke_model || model?.name || '').startsWith('my/');
}

export function getClaudeApiInfo(snapshot: LauncherSnapshot | null): { exists: boolean; active: boolean; models: string[] } {
    const raw = snapshot?.claude_api;
    const models = (raw && !raw.error && Array.isArray(raw.models))
        ? raw.models.map(m => String(m || '').trim()).filter(Boolean)
        : [];
    return {
        exists: models.length > 0,
        active: models.length > 0 && !raw?.paused,
        models,
    };
}

export function resolveModelOptionRoute(
    kind: RouteKind,
    cliModel: string,
    modelObj: LauncherModel | null = null
): ModelRouteMeta {
    const value = String(cliModel || '').trim();
    if (kind === 'local') {
        return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
    }

    const serverScope = String(modelObj?.route_scope || '').trim();
    const serverBare = String(modelObj?.bare_model || '').trim();
    const serverAuto = String(modelObj?.auto_model || '').trim();
    if (serverScope && serverBare && isValidRouteScopePrefix(serverScope) && isValidBareModel(serverBare)) {
        return {
            routeKind: kind,
            scopePrefix: serverScope,
            bareModel: serverBare,
            autoModel: serverAuto && isValidBareModel(serverAuto) ? serverAuto : undefined,
            pinned: true,
        };
    }

    if (kind === 'pin') {
        if (value.startsWith('pin/')) {
            const rest = value.slice(4);
            const slash = rest.indexOf('/');
            if (slash > 0) {
                const slug = rest.slice(0, slash);
                const bare = rest.slice(slash + 1);
                if (isValidScopeSegment(slug) && isValidBareModel(bare)) {
                    return { routeKind: 'pin', scopePrefix: '/r/pin/' + slug, bareModel: bare, pinned: true };
                }
            }
        }
        return { routeKind: 'pin', scopePrefix: '', bareModel: value, pinned: true };
    }

    if (kind === 'cat_my') {
        if (value.startsWith('my/')) {
            const bare = value.slice(3);
            if (isValidBareModel(bare)) {
                return { routeKind: 'cat_my', scopePrefix: '/r/my', bareModel: bare, pinned: true };
            }
        } else if (value.startsWith('cat/')) {
            const rest = value.slice(4);
            const marker = rest.indexOf('/my/');
            if (marker > 0) {
                const slug = rest.slice(0, marker);
                const bare = rest.slice(marker + 4);
                if (isValidCatScopeSlug(slug) && isValidBareModel(bare)) {
                    return { routeKind: 'cat_my', scopePrefix: '/r/cat/' + slug + '/my', bareModel: bare, pinned: true };
                }
            }
        }
        return { routeKind: 'cat_my', scopePrefix: '', bareModel: value, pinned: true };
    }

    if (kind === 'cat_paid') {
        const expectedBare = String(modelObj?.invoke_model || modelObj?.name || '')
            .trim()
            .replace(/^models\//, '');
        if (value.startsWith('cat/')) {
            if (expectedBare && value === 'cat/' + expectedBare && isValidBareModel(expectedBare)) {
                return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: expectedBare, pinned: true };
            }
            if (expectedBare && value.endsWith('/' + expectedBare)) {
                const slug = value.slice(4, value.length - expectedBare.length - 1);
                if (!slug.includes('/') && isValidCatScopeSlug(slug) && isValidBareModel(expectedBare)) {
                    return { routeKind: 'cat_paid', scopePrefix: '/r/cat/' + slug, bareModel: expectedBare, pinned: true };
                }
            }
            const rest = value.slice(4);
            const slash = rest.indexOf('/');
            if (expectedBare && slash > 0) {
                const slug = rest.slice(0, slash);
                const afterSlug = rest.slice(slash + 1);
                if (
                    isValidCatScopeSlug(slug)
                    && afterSlug.startsWith(expectedBare + '-')
                    && isValidBareModel(afterSlug)
                ) {
                    return {
                        routeKind: 'cat_paid',
                        scopePrefix: '/r/cat/' + slug,
                        bareModel: afterSlug,
                        autoModel: isValidBareModel(expectedBare) ? expectedBare : undefined,
                        pinned: true,
                    };
                }
            }
            if (isValidBareModel(rest)) {
                return { routeKind: 'cat_paid', scopePrefix: '/r/cat', bareModel: rest, pinned: true };
            }
        }
        return { routeKind: 'cat_paid', scopePrefix: '', bareModel: value, pinned: true };
    }

    return { routeKind: 'local', scopePrefix: '', bareModel: value, pinned: false };
}

export function isExplicitScopedModelValue(raw: string): boolean {
    return raw.startsWith('my/')
        || raw.startsWith('cat/')
        || raw.startsWith('pin/')
        || raw.startsWith('connection/')
        || raw.startsWith('pool/');
}

export function computeToolStats(snapshot: LauncherSnapshot | null, tool: ToolId): AccountStats {
    const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
    const directAll = connections.filter(conn => isDirectToolConn(conn, tool));
    const directEnabled = directAll.filter(conn => conn.enabled !== false);

    const claudeApi = tool === 'claude'
        ? getClaudeApiInfo(snapshot)
        : { exists: false, active: false, models: [] };

    const catConns = connections.filter(isCatConn);
    const catAllForTool: LauncherConnection[] = [];
    const catEnabledForTool: LauncherConnection[] = [];
    let catSelfFreeCount = 0;
    let catPaidCount = 0;

    for (const conn of catConns) {
        const matching = filterCatModelsForTool(conn.models, tool);
        if (!matching.length) continue;
        catAllForTool.push(conn);
        if (conn.enabled === false) continue;
        const usable = matching.filter(isCatModelUsable);
        if (!usable.length) continue;
        catEnabledForTool.push(conn);
        for (const model of usable) {
            if (isCatSelfFree(model)) catSelfFreeCount += 1;
            else catPaidCount += 1;
        }
    }

    let healthy = 0;
    let cooling = 0;
    let authFailed = 0;
    let oauthCount = 0;
    let officialApiCount = 0;
    let customApiCount = 0;
    let oauthTotalCount = 0;
    let apiTotalCount = 0;

    for (const conn of directAll) {
        if (isOAuthConn(conn)) oauthTotalCount += 1;
        else apiTotalCount += 1;
    }
    if (claudeApi.exists) {
        apiTotalCount += 1;
    }

    for (const conn of directEnabled) {
        if (isOAuthConn(conn)) oauthCount += 1;
        else if (isOfficialApiConn(conn)) officialApiCount += 1;
        else customApiCount += 1;
        const st = conn.pool_health?.status || 'healthy';
        if (st === 'cooldown') cooling += 1;
        else if (st === 'auth_failed') authFailed += 1;
        else healthy += 1;
    }

    if (claudeApi.active) {
        officialApiCount += 1;
        healthy += 1;
    }

    const apiCount = officialApiCount + customApiCount;

    for (const conn of catEnabledForTool) {
        const st = conn.pool_health?.status || 'healthy';
        if (st === 'cooldown') cooling += 1;
        else if (st === 'auth_failed') authFailed += 1;
        else healthy += 1;
    }

    const total = directAll.length + (claudeApi.exists ? 1 : 0) + catAllForTool.length;
    const enabled = directEnabled.length + (claudeApi.active ? 1 : 0) + catEnabledForTool.length;

    return {
        total,
        enabled,
        disabled: total - enabled,
        healthy,
        cooling,
        authFailed,
        issues: cooling + authFailed,
        oauthCount,
        apiCount,
        officialApiCount,
        customApiCount,
        oauthTotalCount,
        apiTotalCount,
        catTotalCount: catAllForTool.length,
        catCount: catEnabledForTool.length,
        catSelfFreeCount,
        catPaidCount,
        hasDirect: directAll.length > 0 || claudeApi.exists,
    };
}

function isCodexNativeResponsesConn(conn: LauncherConnection): boolean {
    return conn.source_kind === 'oauth_codex' || conn.protocol === 'responses';
}

export function buildModelGroups(snapshot: LauncherSnapshot | null, tool: ToolId): ModelGroups {
    const connections = Array.isArray(snapshot?.connections) ? snapshot.connections : [];
    const matchingDirect = connections.filter(conn => conn.enabled !== false && isDirectToolConn(conn, tool));

    const codexNativeResponsesModels = new Set<string>();
    if (tool === 'codex') {
        for (const conn of matchingDirect) {
            if (!isCodexNativeResponsesConn(conn)) continue;
            for (const model of conn.models || []) {
                const rawName = String(model.name || '').trim();
                if (!rawName || isNonChatUtilityModel(rawName)) continue;
                const cliModel = String(model.cli_model || model.id || '').trim();
                if (!cliModel) continue;
                codexNativeResponsesModels.add(rawName);
            }
        }
    }

    const pooledMap = new Map<string, PooledModelAcc>();
    const localAccountCountByModel = new Map<string, number>();
    const releaseDateByDirectName = new Map<string, string>();
    const pinnedCandidates: PinnedModelRaw[] = [];
    const legacyIdMap = new Map<string, string>();

    for (const conn of matchingDirect) {
        const oauth = isOAuthConn(conn);
        const officialApi = isOfficialApiConn(conn);
        const customApi = !oauth && !officialApi;
        const healthStatus = conn.pool_health?.status || 'healthy';
        const healthyConn = healthStatus === 'healthy';
        const nonAuthFailedConn = healthStatus !== 'auth_failed';
        const codexNative = isCodexNativeResponsesConn(conn);
        for (const model of conn.models || []) {
            const rawName = (tool === 'agy'
                ? String(model.name || '').replace(/^models\//, '')
                : String(model.name || '')
            ).trim();
            if (!rawName || isNonChatUtilityModel(rawName)) continue;
            const releaseDate = String(model.release_date || '').trim()
                || lookupReferenceReleaseDate(snapshot, rawName, model.name);
            if (releaseDate) {
                const prevDate = releaseDateByDirectName.get(rawName) || '';
                if (!prevDate || releaseDate > prevDate) {
                    releaseDateByDirectName.set(rawName, releaseDate);
                }
            }
            const legacyId = String(model.id || '').trim();
            const cliModel = String(model.cli_model || legacyId).trim();
            if (!cliModel) continue;
            if (legacyId && legacyId !== cliModel) {
                legacyIdMap.set(legacyId, cliModel);
            }
            localAccountCountByModel.set(rawName, (localAccountCountByModel.get(rawName) || 0) + 1);
            const pinRouteMeta = resolveModelOptionRoute('pin', cliModel, model);

            const skipForCodexPool = tool === 'codex'
                && codexNativeResponsesModels.has(rawName)
                && !codexNative;
            if (!skipForCodexPool) {
                const entry: PooledModelAcc = pooledMap.get(rawName) || {
                    count: 0,
                    hasOAuth: false,
                    hasOfficialApi: false,
                    hasCustomApi: false,
                    hasHealthy: false,
                    hasNonAuthFailed: false,
                    singleLabel: conn.label || '',
                    singleModelId: cliModel,
                    singleRouteMeta: pinRouteMeta,
                };
                entry.count += 1;
                if (oauth) entry.hasOAuth = true;
                if (officialApi) entry.hasOfficialApi = true;
                if (customApi) entry.hasCustomApi = true;
                if (healthyConn) entry.hasHealthy = true;
                if (nonAuthFailedConn) entry.hasNonAuthFailed = true;
                if (entry.count === 1) {
                    entry.singleLabel = conn.label || '';
                    entry.singleModelId = cliModel;
                    entry.singleRouteMeta = pinRouteMeta;
                }
                pooledMap.set(rawName, entry);
            }

            pinnedCandidates.push({
                rawName,
                value: cliModel,
                legacyId,
                connLabel: conn.label || '',
                releaseDate,
                routeMeta: pinRouteMeta,
            });
        }
    }

    const claudeApiModels = new Set<string>();
    if (tool === 'claude') {
        const claudeApi = getClaudeApiInfo(snapshot);
        if (claudeApi.active) {
            for (const rawName of claudeApi.models) {
                if (isNonChatUtilityModel(rawName)) continue;
                claudeApiModels.add(rawName);
                const rd = lookupReferenceReleaseDate(snapshot, rawName);
                if (rd && !(releaseDateByDirectName.get(rawName) || '')) {
                    releaseDateByDirectName.set(rawName, rd);
                }
            }
        }
    }

    const allDirectNames = [...new Set([...pooledMap.keys(), ...claudeApiModels])]
        .sort((a, b) => compareByReleaseDateThenName(
            a,
            releaseDateByDirectName.get(a) || '',
            b,
            releaseDateByDirectName.get(b) || ''
        ));
    const pooledItems: PooledModelOption[] = [];
    const emittedIds = new Set<string>();

    for (const name of allDirectNames) {
        const hasClaudeApi = claudeApiModels.has(name);
        const info = pooledMap.get(name);
        if (hasClaudeApi) {
            pooledItems.push({
                value: name,
                label: name + '（官方 API）',
                displayName: name,
                sourceBadge: '官方 API',
                count: 1,
                hasHealthy: true,
                hasNonAuthFailed: true,
                routeMeta: resolveModelOptionRoute('local', name),
            });
        }
        if (info) {
            if (hasClaudeApi) {
                if (info.count > 1) {
                    pooledItems.push({
                        value: 'pool/' + name,
                        label: name + '（自动轮换 ' + info.count + ' 个账号）',
                        displayName: name,
                        sourceBadge: '多号轮换',
                        searchExtra: '自动轮换 ' + info.count + ' 个账号',
                        count: info.count,
                        hasHealthy: info.hasHealthy,
                        hasNonAuthFailed: info.hasNonAuthFailed,
                        routeMeta: resolveModelOptionRoute('local', 'pool/' + name),
                    });
                } else if (info.singleModelId) {
                    const connTag = info.singleLabel || (info.hasOfficialApi ? '官方 API' : '自定义 API');
                    pooledItems.push({
                        value: info.singleModelId,
                        label: name + '（' + connTag + '）',
                        displayName: name,
                        sourceBadge: connTag,
                        count: 1,
                        hasHealthy: info.hasHealthy,
                        hasNonAuthFailed: info.hasNonAuthFailed,
                        routeMeta: info.singleRouteMeta || resolveModelOptionRoute('pin', info.singleModelId),
                    });
                    emittedIds.add(info.singleModelId);
                }
            } else {
                let sourceBadge = '';
                let searchExtra = '';
                let label = name;
                if (info.count > 1) {
                    sourceBadge = '多号轮换';
                    searchExtra = '自动轮换 ' + info.count + ' 个账号';
                    label = name + '（自动轮换 ' + info.count + ' 个账号）';
                } else if (info.hasOfficialApi && !info.hasOAuth) {
                    sourceBadge = '官方 API';
                    searchExtra = info.singleLabel && info.singleLabel !== '官方 API' ? info.singleLabel : '';
                    label = name + '（官方 API）';
                } else if (info.singleLabel) {
                    sourceBadge = info.singleLabel;
                    label = name + '（' + info.singleLabel + '）';
                } else if (info.hasCustomApi && !info.hasOAuth) {
                    sourceBadge = '自定义 API';
                    label = name + '（自定义 API）';
                }
                pooledItems.push({
                    value: name,
                    label,
                    displayName: name,
                    sourceBadge,
                    searchExtra: searchExtra || undefined,
                    count: info.count,
                    hasHealthy: info.hasHealthy,
                    hasNonAuthFailed: info.hasNonAuthFailed,
                    routeMeta: resolveModelOptionRoute('local', name),
                });
            }
        }
    }

    // Only emit `pin` (指定账号) options when 2+ local accounts serve the same model.
    // For unambiguous single-account models, migrate any previously saved pin/legacy ID to the local model.
    const filteredPinnedItems: PinnedModelOption[] = [];
    for (const candidate of pinnedCandidates) {
        if (emittedIds.has(candidate.value)) continue;
        const localCount = localAccountCountByModel.get(candidate.rawName) || 0;
        if (localCount < 2) {
            legacyIdMap.set(candidate.value, candidate.rawName);
            if (candidate.legacyId) {
                legacyIdMap.set(candidate.legacyId, candidate.rawName);
            }
            continue;
        }
        const sourceBadge = candidate.connLabel || '指定账号';
        filteredPinnedItems.push({
            value: candidate.value,
            label: candidate.rawName + '（' + sourceBadge + ' 指定账号）',
            displayName: candidate.rawName,
            sourceBadge,
            releaseDate: candidate.releaseDate,
            routeMeta: candidate.routeMeta,
        });
    }
    filteredPinnedItems.sort((a, b) => {
        const cmp = compareByReleaseDateThenName(
            a.displayName,
            a.releaseDate || '',
            b.displayName,
            b.releaseDate || ''
        );
        return cmp !== 0 ? cmp : a.sourceBadge.localeCompare(b.sourceBadge);
    });

    // Map active local bare model names so self-loopback `my/<bare>` duplicates can be omitted & migrated.
    const localBareToValue = new Map<string, string>();
    for (const item of pooledItems) {
        const bareKey = stripModelRoutePrefixes(item.displayName).toLowerCase();
        if (bareKey && !localBareToValue.has(bareKey)) {
            localBareToValue.set(bareKey, item.value);
        }
    }

    const catSelfFreeRaw: CatModelRaw[] = [];
    const catPaidRaw: CatModelRaw[] = [];
    const selfFreeNameCounts = new Map<string, number>();
    const paidNameCounts = new Map<string, number>();

    for (const conn of connections) {
        if (!isCatConn(conn) || conn.enabled === false) continue;
        const catHealthy = (conn.pool_health?.status || 'healthy') === 'healthy';
        for (const model of filterCatModelsForTool(conn.models, tool)) {
            if (!isCatModelUsable(model)) continue;
            const legacyId = String(model.id || '').trim();
            const cliModel = String(model.cli_model || legacyId).trim();
            if (!cliModel) continue;
            if (legacyId && legacyId !== cliModel) {
                legacyIdMap.set(legacyId, cliModel);
            }
            const releaseDate = String(model.release_date || '').trim()
                || lookupReferenceReleaseDate(snapshot, model.name, model.invoke_model);
            if (isCatSelfFree(model)) {
                const displayName = String(model.invoke_model || model.name || '').trim();
                if (!displayName) continue;
                const bareKey = stripModelRoutePrefixes(
                    displayName || model.bare_model || cliModel
                ).toLowerCase();
                const localMatch = localBareToValue.get(bareKey);
                if (localMatch) {
                    legacyIdMap.set(cliModel, localMatch);
                    if (legacyId) legacyIdMap.set(legacyId, localMatch);
                    continue;
                }
                selfFreeNameCounts.set(displayName, (selfFreeNameCounts.get(displayName) || 0) + 1);
                catSelfFreeRaw.push({
                    value: cliModel,
                    displayName,
                    connLabel: conn.label || 'CAT 平台',
                    hasHealthy: catHealthy,
                    releaseDate,
                    routeMeta: resolveModelOptionRoute('cat_my', cliModel, model),
                });
            } else {
                const displayName = String(model.name || model.invoke_model || '')
                    .trim()
                    .replace(/^models\//, '');
                if (!displayName) continue;
                paidNameCounts.set(displayName, (paidNameCounts.get(displayName) || 0) + 1);
                catPaidRaw.push({
                    value: cliModel,
                    displayName,
                    connLabel: conn.label || 'CAT 平台',
                    hasHealthy: catHealthy,
                    releaseDate,
                    routeMeta: resolveModelOptionRoute('cat_paid', cliModel, model),
                });
            }
        }
    }

    const catSelfFreeItems: CatModelOption[] = catSelfFreeRaw
        .sort((a, b) => compareByReleaseDateThenName(
            a.displayName,
            a.releaseDate,
            b.displayName,
            b.releaseDate
        ))
        .map(item => {
            const dup = (selfFreeNameCounts.get(item.displayName) || 0) > 1;
            const sourceBadge = dup ? item.connLabel : '自用';
            return {
                value: item.value,
                hasHealthy: item.hasHealthy,
                routeMeta: item.routeMeta,
                displayName: item.displayName,
                sourceBadge,
                badgeTone: 'free',
                searchExtra: '云端自用 自用 不扣余额 my/ 远程访问 ' + item.connLabel,
                label: dup
                    ? item.displayName + '（' + item.connLabel + ' 云端自用）'
                    : item.displayName + '（云端自用）',
            };
        });

    const catPaidItems: CatModelOption[] = catPaidRaw
        .sort((a, b) => compareByReleaseDateThenName(
            a.displayName,
            a.releaseDate,
            b.displayName,
            b.releaseDate
        ))
        .map(item => {
            const dup = (paidNameCounts.get(item.displayName) || 0) > 1;
            const sourceBadge = dup ? item.connLabel : '按量';
            return {
                value: item.value,
                hasHealthy: item.hasHealthy,
                routeMeta: item.routeMeta,
                displayName: item.displayName,
                sourceBadge,
                badgeTone: 'paid',
                searchExtra: '云端计费 按量 cat CAT 平台 按量计费 付费 ' + item.connLabel,
                label: dup
                    ? item.displayName + '（' + item.connLabel + ' 云端计费）'
                    : item.displayName + '（云端计费）',
            };
        });

    return {
        stats: computeToolStats(snapshot, tool),
        pooledItems,
        catSelfFreeItems,
        catPaidItems,
        pinnedItems: filteredPinnedItems,
        legacyIdMap,
    };
}

export function findSelectedCatPaidRate(
    snapshot: LauncherSnapshot | null,
    tool: ToolId,
    selectedValue: string
): string {
    const val = String(selectedValue || '').trim();
    if (!val || !snapshot) return '';
    for (const conn of snapshot.connections || []) {
        if (!isCatConn(conn) || conn.enabled === false) continue;
        for (const model of filterCatModelsForTool(conn.models, tool)) {
            if (!isCatModelUsable(model) || isCatSelfFree(model)) continue;
            const cliModel = String(model.cli_model || model.id || '').trim();
            const legacyId = String(model.id || '').trim();
            if (val !== cliModel && val !== legacyId) continue;
            const cur = model.currency || 'USD';
            const inp = formatCatCompactMicrosPrice(model.ask_input_micros_per_m, cur);
            const out = formatCatCompactMicrosPrice(model.ask_output_micros_per_m, cur);
            if (inp && out) return inp + '/' + out + ' /M';
            return '';
        }
    }
    return '';
}

export function registerModels(ctx: LauncherContext): void {
    const { dom, state, actions } = ctx;

    function isAllAuthFailed(): boolean {
        return state.hasUsableAccount
            && state.latestAccountStats.healthy === 0
            && state.latestAccountStats.cooling === 0
            && state.latestAccountStats.authFailed > 0;
    }

    function isAccountReady(): boolean {
        return state.hasUsableAccount && !isAllAuthFailed();
    }

    function isModelSelectionMissing(): boolean {
        if (!state.hasUsableAccount) return false;
        if (dom.modelSelect.value.trim()) return false;
        return !state.allowEmptyAutoModel || !state.latestAccountStats.hasDirect || state.stalePaidFallback;
    }

    function selectedModelRouteMeta(): ModelRouteMeta | null {
        const opt: HTMLOptionElement | null = dom.modelSelect.selectedOptions?.[0]
            || (dom.modelSelect.options && dom.modelSelect.selectedIndex >= 0
                ? (dom.modelSelect.options[dom.modelSelect.selectedIndex] ?? null)
                : null);
        if (!opt || !opt.dataset?.routeKind) return null;
        const rawKind = opt.dataset.routeKind;
        const routeKind: RouteKind = (
            rawKind === 'pin' || rawKind === 'cat_my' || rawKind === 'cat_paid'
        ) ? rawKind : 'local';
        return {
            routeKind,
            scopePrefix: opt.dataset.scopePrefix || '',
            bareModel: opt.dataset.bareModel || opt.value || '',
            autoModel: opt.dataset.autoModel || undefined,
            pinned: opt.dataset.pinned === '1',
        };
    }

    function isCrossPoolAutoEffective(): boolean {
        if (!state.hasUsableAccount) {
            return false;
        }
        const raw = String(dom.modelSelect.value || '').trim();
        if (isExplicitScopedModelValue(raw)) {
            return false;
        }
        const meta = selectedModelRouteMeta();
        if (
            meta
            && (meta.routeKind === 'cat_my'
                || meta.routeKind === 'cat_paid'
                || meta.routeKind === 'pin'
                || meta.pinned)
        ) {
            return false;
        }
        if (meta && meta.routeKind === 'local' && isPinnedClaudeModel(meta.bareModel || raw)) {
            return false;
        }
        return true;
    }

    function splitRemoteLauncherRouteScope(
        baseOrigin: string,
        model: string,
        routeMeta: ModelRouteMeta | null = null
    ): SplitRouteResult {
        const cleanOrigin = String(baseOrigin || '').replace(/\/+$/, '');
        const trimmed = String(model || '').trim();
        const fallbackPinned = routeMeta && typeof routeMeta === 'object'
            ? Boolean(routeMeta.pinned)
            : isPinnedClaudeModel(trimmed);
        if (!cleanOrigin || state.latestSnapshot?.scoped_route_prefixes !== true) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        const hasReservedScopedPrefix = (v: string): boolean =>
            isPinnedClaudeModel(v) || v.startsWith('pool/') || v.startsWith('connection/');
        const explicitScopeSelected = isExplicitScopedModelValue(trimmed)
            || Boolean(
                routeMeta
                && typeof routeMeta === 'object'
                && (routeMeta.routeKind === 'cat_my'
                    || routeMeta.routeKind === 'cat_paid'
                    || routeMeta.routeKind === 'pin'
                    || routeMeta.pinned)
            );
        if (!explicitScopeSelected && isCrossPoolAutoEffective() && state.latestSnapshot?.auto_route_prefix === true) {
            if (!trimmed) {
                return { baseUrl: cleanOrigin + '/r/auto', model: '', pinned: false };
            }
            if (routeMeta && typeof routeMeta === 'object') {
                const bare = String(routeMeta.autoModel || routeMeta.bareModel || trimmed).trim();
                if (hasReservedScopedPrefix(bare)) {
                    return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
                }
                if (isValidBareModel(bare)) {
                    return { baseUrl: cleanOrigin + '/r/auto', model: bare, pinned: true };
                }
            } else if (isValidBareModel(trimmed) && !hasReservedScopedPrefix(trimmed)) {
                return { baseUrl: cleanOrigin + '/r/auto', model: trimmed, pinned: true };
            }
        }
        if (!trimmed) {
            return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
        }
        if (routeMeta && typeof routeMeta === 'object') {
            const scopePrefix = String(routeMeta.scopePrefix || '').trim();
            const bare = String(routeMeta.bareModel || trimmed).trim();
            if (scopePrefix && isValidRouteScopePrefix(scopePrefix) && isValidBareModel(bare) && !hasReservedScopedPrefix(bare)) {
                return { baseUrl: cleanOrigin + scopePrefix, model: bare, pinned: Boolean(routeMeta.pinned) };
            }
            return { baseUrl: cleanOrigin, model: trimmed, pinned: Boolean(routeMeta.pinned) };
        }
        return { baseUrl: cleanOrigin, model: trimmed, pinned: fallbackPinned };
    }

    actions.isAllAuthFailed = isAllAuthFailed;
    actions.isAccountReady = isAccountReady;
    actions.isModelSelectionMissing = isModelSelectionMissing;
    actions.selectedModelRouteMeta = selectedModelRouteMeta;
    actions.isCrossPoolAutoEffective = isCrossPoolAutoEffective;
    actions.splitRemoteLauncherRouteScope = splitRemoteLauncherRouteScope;
}
