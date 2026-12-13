#!/usr/bin/env node
/**
 * Loopback proxy and fake OAuth issuer for the ModelCat development preview.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import { isMainModule } from './lib/fs-utils.ts';

const ISSUER_HOST = 'claude-oauth.fixture.invalid';
const REDIRECT_HOST = 'claude-redirect.fixture.invalid';
const CALLBACK_RE =
  /^http:\/\/127\.0\.0\.1:19701\/oauth-preview\/[a-f0-9]{32}\/callback$/;
const MAX_BODY_BYTES = 262_144;

interface PreviewGrant {
  readonly client_id: string;
  readonly response_type: string;
  readonly code_challenge_method: string;
  readonly state: string;
  readonly code_challenge: string;
  readonly redirect_uri: string;
  readonly code: string;
  ticket?: string;
}

interface TokenResponse {
  readonly access_token: string;
  readonly refresh_token: string;
  readonly expires_in: number;
}

interface ProxyState {
  grant: PreviewGrant | null;
  accessToken: string | null;
  refreshToken: string | null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
}

function tokenUrlSafe(byteLength: number): string {
  return randomBytes(byteLength).toString('base64url');
}

function sendBody(
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string,
): void {
  const data = Buffer.from(body, 'utf8');
  res.writeHead(status, {
    'Content-Type': contentType,
    'Content-Length': String(data.length),
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(data);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  sendBody(res, status, 'application/json', JSON.stringify(payload));
}

function sendRedirect(res: ServerResponse, location: string): void {
  res.writeHead(303, {
    Location: location,
    'Content-Length': '0',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end();
}

function parseProxyTarget(rawUrl: string | undefined): URL | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.protocol === 'http:' &&
      (parsed.host === ISSUER_HOST || parsed.host === REDIRECT_HOST)
    ) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function recordEvent(event: string): void {
  process.stdout.write(`${event}\n`);
}

function readBoundedBody(
  req: IncomingMessage,
  expectedLength: number,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const merged = Buffer.concat(chunks);
      if (merged.length !== expectedLength) {
        reject(new Error('Content-Length mismatch'));
        return;
      }
      resolve(merged);
    });
    req.on('error', reject);
  });
}

function issueToken(
  state: ProxyState,
  kind: unknown,
  body: Record<string, unknown>,
): TokenResponse | null {
  if (kind === 'authorization_code') {
    const grant = state.grant;
    const verifier = body.code_verifier;
    const proof =
      typeof verifier === 'string'
        ? createHash('sha256').update(verifier, 'utf8').digest('base64url')
        : null;
    if (
      grant === null ||
      grant.ticket !== undefined ||
      proof !== grant.code_challenge ||
      body.code !== grant.code ||
      body.state !== grant.state ||
      body.redirect_uri !== grant.redirect_uri
    ) {
      return null;
    }
    state.grant = null;
  } else if (
    kind !== 'refresh_token' ||
    state.refreshToken === null ||
    body.refresh_token !== state.refreshToken
  ) {
    return null;
  }

  state.accessToken = `preview-access-${tokenUrlSafe(24)}`;
  state.refreshToken = `preview-refresh-${tokenUrlSafe(24)}`;
  return {
    access_token: state.accessToken,
    refresh_token: state.refreshToken,
    expires_in: 300,
  };
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

function handleInference(
  state: ProxyState,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  payload: Record<string, unknown>,
): void {
  const accessToken = state.accessToken;
  const authHeader =
    typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  if (!accessToken || !safeEqualUtf8(authHeader, `Bearer ${accessToken}`)) {
    sendJson(res, 401, { error: 'invalid_token' });
    return;
  }
  if (payload.model !== 'claude-oauth-preview') {
    sendJson(res, 400, { error: 'invalid_model' });
    return;
  }
  if (pathname.endsWith('/count_tokens')) {
    sendJson(res, 200, { input_tokens: 16 });
    return;
  }

  recordEvent('node token-backed inference');
  const answer = 'ModelCat OAuth preview OK.';
  if (payload.stream !== true) {
    sendJson(res, 200, {
      id: 'msg_modelcat_oauth_preview',
      type: 'message',
      role: 'assistant',
      model: 'claude-oauth-preview',
      content: [{ type: 'text', text: answer }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 16, output_tokens: 8 },
    });
    return;
  }

  const baseMessage = {
    id: 'msg_modelcat_oauth_preview',
    type: 'message',
    role: 'assistant',
    model: 'claude-oauth-preview',
    content: [],
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 16, output_tokens: 0 },
  };
  const events: ReadonlyArray<{ readonly type: string } & Record<string, unknown>> = [
    { type: 'message_start', message: baseMessage },
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: answer },
    },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 8 },
    },
    { type: 'message_stop' },
  ];
  const stream = events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('');
  sendBody(res, 200, 'text/event-stream', stream);
}

export function createOAuthPreviewProxyServer(): http.Server {
  const state: ProxyState = {
    grant: null,
    accessToken: null,
    refreshToken: null,
  };

  const server = http.createServer((req, res) => {
    const url = parseProxyTarget(req.url);

    if (req.method === 'GET') {
      if (url === null) {
        sendJson(res, 404, { error: 'unknown_target' });
        return;
      }

      if (url.host === REDIRECT_HOST) {
        const ticket = url.searchParams.get('ticket');
        const grant = state.grant;
        if (
          url.pathname === '/complete' &&
          grant !== null &&
          grant.ticket !== undefined &&
          ticket === grant.ticket
        ) {
          delete grant.ticket;
          recordEvent('browser redirect');
          const responseParams = new URLSearchParams({
            state: grant.state,
            code: grant.code,
          });
          sendRedirect(res, `${grant.redirect_uri}?${responseParams.toString()}`);
          return;
        }
        sendJson(res, 400, { error: 'invalid_redirect' });
        return;
      }

      if (url.pathname === '/ready') {
        sendJson(res, 200, { ready: true });
        return;
      }

      const clientId = url.searchParams.get('client_id') ?? '';
      const responseType = url.searchParams.get('response_type') ?? '';
      const codeChallengeMethod =
        url.searchParams.get('code_challenge_method') ?? '';
      const oauthState = url.searchParams.get('state') ?? '';
      const codeChallenge = url.searchParams.get('code_challenge') ?? '';
      const redirectUri = url.searchParams.get('redirect_uri') ?? '';

      if (
        (url.pathname !== '/authorize' && url.pathname !== '/approve') ||
        clientId !== 'modelcat-oauth-preview' ||
        responseType !== 'code' ||
        codeChallengeMethod !== 'S256' ||
        !oauthState ||
        !codeChallenge ||
        !CALLBACK_RE.test(redirectUri)
      ) {
        sendJson(res, 400, { error: 'invalid_authorization' });
        return;
      }

      if (url.pathname === '/authorize') {
        recordEvent('browser authorization');
        const hiddenParams: ReadonlyArray<readonly [string, string]> = [
          ['client_id', clientId],
          ['response_type', responseType],
          ['code_challenge_method', codeChallengeMethod],
          ['state', oauthState],
          ['code_challenge', codeChallenge],
          ['redirect_uri', redirectUri],
        ];
        const fields = hiddenParams
          .map(
            ([key, val]) =>
              `<input type="hidden" name="${key}" value="${escapeHtml(val)}">`,
          )
          .join('');
        sendBody(
          res,
          200,
          'text/html; charset=utf-8',
          '<!doctype html><html lang="zh-CN"><meta charset="utf-8">' +
            '<meta name="viewport" content="width=device-width, initial-scale=1">' +
            '<title>Claude 模拟授权</title>' +
            '<style>html{color-scheme:light dark;font:16px system-ui}' +
            'main{max-width:34rem;margin:5rem auto;padding:1.25rem}' +
            'h1{font-size:1.5rem}button{font:inherit;padding:.4rem .8rem}</style>' +
            `<main><h1>Claude 模拟授权</h1><form action="/approve" method="get">${fields}` +
            '<button type="submit">确认模拟授权</button></form></main></html>',
        );
        return;
      }

      const code = tokenUrlSafe(24);
      const ticket = tokenUrlSafe(24);
      state.grant = {
        client_id: clientId,
        response_type: responseType,
        code_challenge_method: codeChallengeMethod,
        state: oauthState,
        code_challenge: codeChallenge,
        redirect_uri: redirectUri,
        code,
        ticket,
      };
      recordEvent('browser approval');
      const ticketParams = new URLSearchParams({ ticket });
      sendRedirect(
        res,
        `http://${REDIRECT_HOST}/complete?${ticketParams.toString()}`,
      );
      return;
    }

    if (req.method === 'POST') {
      const lengthHeader = req.headers['content-length'] ?? '';
      const length =
        typeof lengthHeader === 'string' && /^\d+$/.test(lengthHeader)
          ? Number.parseInt(lengthHeader, 10)
          : -1;
      if (
        url === null ||
        url.host !== ISSUER_HOST ||
        length < 0 ||
        length > MAX_BODY_BYTES
      ) {
        sendJson(res, 400, { error: 'invalid_request' });
        return;
      }

      void readBoundedBody(req, length)
        .then((raw) => {
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw.toString('utf8'));
          } catch {
            sendJson(res, 400, { error: 'invalid_request' });
            return;
          }
          if (
            typeof parsed !== 'object' ||
            parsed === null ||
            Array.isArray(parsed)
          ) {
            sendJson(res, 400, { error: 'invalid_request' });
            return;
          }
          const body = parsed as Record<string, unknown>;

          if (
            url.pathname === '/v1/messages' ||
            url.pathname === '/v1/messages/count_tokens'
          ) {
            handleInference(state, req, res, url.pathname, body);
            return;
          }

          if (
            url.pathname !== '/token' ||
            body.client_id !== 'modelcat-oauth-preview'
          ) {
            sendJson(res, 400, { error: 'invalid_client' });
            return;
          }

          const kind = body.grant_type;
          const tokens = issueToken(state, kind, body);
          if (tokens === null) {
            sendJson(res, 400, { error: 'invalid_grant' });
            return;
          }
          recordEvent(
            kind === 'authorization_code'
              ? 'node token exchange'
              : 'node token refresh',
          );
          sendJson(res, 200, tokens);
        })
        .catch(() => {
          if (!res.headersSent) {
            sendJson(res, 400, { error: 'invalid_request' });
          }
        });
      return;
    }

    sendJson(res, 405, { error: 'method_not_allowed' });
  });

  server.requestTimeout = 5000;
  return server;
}

if (isMainModule(import.meta.url)) {
  const port = Number.parseInt(process.env.MODELCAT_OAUTH_PREVIEW_PORT ?? '18779', 10);
  const server = createOAuthPreviewProxyServer();
  server.listen(port, '127.0.0.1');
}
