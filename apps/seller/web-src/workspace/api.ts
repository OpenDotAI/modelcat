import type { ApiCallFn } from '../types';
import { formatFriendlyApiError } from './dom';
import { isRemoteTarget, workspaceState } from './state';
import type { WorkspaceApiError } from './types';

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(handler: () => void): void {
    unauthorizedHandler = handler;
}

export async function apiRequest<T = unknown>(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    readResponse?: (response: Response) => Promise<T>
): Promise<T> {
    const hasBody = body !== undefined && body !== null && method !== 'GET' && method !== 'HEAD';
    const isBinaryBody =
        hasBody &&
        (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body));
    const contentType = isBinaryBody
        ? body instanceof Blob && body.type
            ? body.type
            : 'application/octet-stream'
        : 'application/json';
    const url = window.modelcatApiUrl ? window.modelcatApiUrl(path) : path;
    const response = await fetch(url, {
        signal,
        method,
        headers: {
            Authorization: 'Bearer ' + workspaceState.token,
            ...(hasBody ? { 'Content-Type': contentType } : {}),
        },
        body: hasBody
            ? isBinaryBody
                ? (body as BodyInit)
                : JSON.stringify(body)
            : undefined,
    });

    if (response.status === 401 && path === '/api/status') {
        unauthorizedHandler?.();
        throw Error(isRemoteTarget() ? '节点管理密钥无效' : '本地管理密钥无效');
    }

    const requestId = response.headers.get('x-modelcat-request-id');
    if (requestId && path === '/api/inference/test') {
        window.modelcatConnections?.selectRequest(requestId);
    }

    if (response.ok && readResponse) {
        return readResponse(response);
    }

    let payload: Record<string, unknown> = {};
    try {
        payload = (await response.json()) as Record<string, unknown>;
    } catch {}

    if (!response.ok) {
        const errField = payload.error;
        const errObj =
            typeof errField === 'object' && errField !== null
                ? (errField as Record<string, unknown>)
                : null;
        const rawMessage =
            errObj?.message ||
            (typeof errField === 'string' ? errField : '') ||
            '请求失败（HTTP ' + response.status + '）';
        const apiError = Object.assign(Error(formatFriendlyApiError(rawMessage)), {
            code: String(payload.code || errObj?.code || ''),
            egress_reason: String(payload.egress_reason || errObj?.egress_reason || ''),
            status: response.status,
        }) as WorkspaceApiError;
        throw apiError;
    }

    return payload as T;
}

function apiImpl<T = unknown>(
    path: string,
    body?: unknown,
    signal?: AbortSignal,
    readResponse?: (response: Response) => Promise<T>
): Promise<T> {
    return apiRequest<T>(body ? 'POST' : 'GET', path, body, signal, readResponse);
}

export const api: ApiCallFn = Object.assign(apiImpl, {
    put<T = unknown>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
        return apiRequest<T>('PUT', path, body, signal);
    },
    delete<T = unknown>(path: string, signal?: AbortSignal): Promise<T> {
        return apiRequest<T>('DELETE', path, undefined, signal);
    },
});
