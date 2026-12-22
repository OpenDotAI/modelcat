import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

interface PlaywrightConsoleMessage {
  type(): string;
  text(): string;
}

interface PlaywrightMouse {
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  down(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
  up(options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
}

interface PlaywrightFrame {
  url(): string;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  mouse: PlaywrightMouse;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  screenshot(options: { path: string; fullPage?: boolean }): Promise<Buffer>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  frames(): PlaywrightFrame[];
  on(event: 'console', listener: (msg: PlaywrightConsoleMessage) => void): void;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  close(): Promise<void>;
}

interface PlaywrightBrowserContext {
  newPage(): Promise<PlaywrightPage>;
  close(): Promise<void>;
}

interface PlaywrightBrowser {
  newContext(options?: { viewport?: { width: number; height: number } }): Promise<PlaywrightBrowserContext>;
  close(): Promise<void>;
}

interface PlaywrightBrowserType {
  name(): string;
  executablePath(): string;
  launch(options?: { headless?: boolean }): Promise<PlaywrightBrowser>;
}

interface PlaywrightModule {
  chromium?: PlaywrightBrowserType;
  webkit?: PlaywrightBrowserType;
  firefox?: PlaywrightBrowserType;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../apps/seller/web');
const SCREENSHOT_DIR = (process.env.V034_SCREENSHOT_DIR || '').trim();

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

function resolvePlaywrightBrowserType(): {
  browserType: PlaywrightBrowserType | null;
  skipReason: string | null;
} {
  let pw: PlaywrightModule | null = null;
  const req = createRequire(import.meta.url);
  const candidates: Array<() => PlaywrightModule> = [];

  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    const customPath = process.env.PLAYWRIGHT_MODULE_PATH;
    candidates.push(() => req(customPath) as PlaywrightModule);
  }
  candidates.push(() => req('playwright') as PlaywrightModule);

  for (const load of candidates) {
    try {
      const mod = load();
      if (mod && (mod.webkit || mod.chromium || mod.firefox)) {
        pw = mod;
        break;
      }
    } catch {
      // Try next candidate
    }
  }
  if (!pw) {
    return {
      browserType: null,
      skipReason: 'playwright module not installed (set NODE_PATH or PLAYWRIGHT_MODULE_PATH)',
    };
  }
  for (const candidate of [pw.webkit, pw.chromium, pw.firefox]) {
    if (!candidate) continue;
    try {
      const exe = candidate.executablePath();
      if (exe && fs.existsSync(exe)) {
        return { browserType: candidate, skipReason: null };
      }
    } catch {
      // Try next browser
    }
  }
  return {
    browserType: null,
    skipReason: 'no installed Playwright browser binary found (check PLAYWRIGHT_BROWSERS_PATH)',
  };
}

function listenServer(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      if (!addr) {
        reject(new Error('server failed to bind ephemeral port'));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server | null): Promise<void> {
  if (!server) return Promise.resolve();
  return new Promise((resolve) => server.close(() => resolve()));
}

async function maybeScreenshot(page: PlaywrightPage, filename: string): Promise<void> {
  if (!SCREENSHOT_DIR) return;
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, filename) });
}

function extractTerminalSectionMarkup(): string {
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const startMarker = '<section class="terminal-workspace" id="terminal-workspace"';
  const endMarker =
    '<div id="term-attention-toast" class="term-attention-toast" role="status" aria-live="polite" hidden></div>';
  const startIdx = indexHtml.indexOf(startMarker);
  const endIdx = indexHtml.indexOf(endMarker, startIdx);
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'expected #terminal-workspace markup in index.html');
  return indexHtml.slice(startIdx, endIdx + endMarker.length) + '\n</section>';
}

/**
 * Generates a realistic ~34 KB self-contained HTML architecture diagram file
 * (mirroring access_governance_platform_arch.html: style + SVG + wide 1680x945 canvas + script).
 */
function buildRealistic34KbArchDiagramHtml(): string {
  const layers = [
    { title: 'Access Control Plane', color: '#2563eb', bg: '#eff6ff', nodes: ['Identity Broker', 'Policy Engine', 'Token Mint', 'Audit Bus', 'Session Guard', 'Approval Queue'] },
    { title: 'Data Governance Plane', color: '#0f766e', bg: '#f0fdfa', nodes: ['Catalog Index', 'Lineage Graph', 'PII Classifier', 'Row Masking', 'Schema Registry', 'Retention Worker'] },
    { title: 'Runtime Enforcement', color: '#7c3aed', bg: '#f5f3ff', nodes: ['Envoy Sidecar', 'OPA Evaluator', 'SQL Rewrite Proxy', 'S3 Presign Gate', 'Rate Limiter', 'Telemetry Sink'] },
    { title: 'Storage & Audit Vault', color: '#b45309', bg: '#fffbeb', nodes: ['Immutable Ledger', 'ClickHouse Metrics', 'PostgreSQL Meta', 'Redis Policy Cache', 'Object Archive', 'SIEM Forwarder'] },
  ];

  const svgCards: string[] = [];
  const detailRows: string[] = [];
  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    const y = 96 + li * 195;
    svgCards.push(
      `<g class="layer-band" data-layer="${li}">` +
      `<rect x="36" y="${y}" width="1608" height="168" rx="14" fill="${layer.bg}" stroke="${layer.color}" stroke-width="1.5"/>` +
      `<text x="58" y="${y + 32}" font-size="18" font-weight="700" fill="${layer.color}">${layer.title}</text>`
    );
    for (let ni = 0; ni < layer.nodes.length; ni++) {
      const x = 58 + ni * 260;
      svgCards.push(
        `<rect x="${x}" y="${y + 52}" width="236" height="94" rx="10" fill="#ffffff" stroke="${layer.color}" stroke-opacity="0.45" stroke-width="1.2"/>` +
        `<text x="${x + 16}" y="${y + 84}" font-size="15" font-weight="600" fill="#0f172a">${layer.nodes[ni]}</text>` +
        `<text x="${x + 16}" y="${y + 110}" font-size="12" fill="#475569">SLA 99.99% | mTLS | Zero-Trust</text>` +
        `<text x="${x + 16}" y="${y + 130}" font-size="11" fill="${layer.color}">Healthy - Active Node ${li + 1}.${ni + 1}</text>`
      );
    }
    svgCards.push('</g>');
  }

  // Pad with realistic architecture documentation metadata blocks to reach ~34 KB.
  for (let i = 1; i <= 130; i++) {
    detailRows.push(
      `<tr><td>POL-${String(i).padStart(4, '0')}</td>` +
      `<td>governance.domain_${i % 7}.dataset_${i}</td>` +
      `<td>RBAC + ABAC Row-Level Policy Enforcement Rule #${i}</td>` +
      `<td>Enforced (p99 &lt; ${(1.2 + (i % 9) * 0.3).toFixed(1)}ms)</td></tr>`
    );
  }

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Access Governance Platform Architecture</title>
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #f8fafc; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif; }
  .canvas { width: 1680px; min-height: 945px; padding: 20px 24px 32px; background: linear-gradient(180deg, #ffffff 0%, #f8fafc 100%); }
  .hero { display: flex; align-items: center; justify-content: space-between; padding: 14px 20px; border-radius: 12px; background: #0f172a; color: #f8fafc; margin-bottom: 16px; }
  .hero h1 { margin: 0; font-size: 20px; letter-spacing: 0.2px; }
  .hero-badge { padding: 4px 10px; border-radius: 999px; background: #1d4ed8; color: #ffffff; font-size: 12px; font-weight: 600; }
  .arch-svg { display: block; width: 1632px; height: 860px; border-radius: 12px; background: #ffffff; border: 1px solid #cbd5e1; }
  .policy-table { width: 100%; border-collapse: collapse; margin-top: 18px; font-size: 12px; background: #ffffff; }
  .policy-table th, .policy-table td { padding: 6px 10px; border: 1px solid #e2e8f0; text-align: left; }
  .policy-table th { background: #f1f5f9; font-weight: 600; }
</style>
</head>
<body>
  <div class="canvas" id="arch-canvas">
    <header class="hero">
      <h1>Access Governance Platform Architecture</h1>
      <span class="hero-badge" id="runtime-badge">Initializing...</span>
    </header>
    <svg class="arch-svg" viewBox="0 0 1680 880" xmlns="http://www.w3.org/2000/svg">
      <text x="36" y="48" font-size="22" font-weight="700" fill="#0f172a">Unified Multi-Plane Governance Topology</text>
      <text x="36" y="74" font-size="13" fill="#475569">Real-time authorization, lineage tracking, and immutable audit enforcement</text>
      ${svgCards.join('\n      ')}
    </svg>
    <table class="policy-table">
      <thead><tr><th>Policy ID</th><th>Resource Scope</th><th>Description</th><th>Status</th></tr></thead>
      <tbody>
        ${detailRows.join('\n        ')}
      </tbody>
    </table>
  </div>
  <script>
    (function () {
      var badge = document.getElementById('runtime-badge');
      var bands = document.querySelectorAll('.layer-band').length;
      if (badge) {
        badge.textContent = 'LIVE DIAGRAM - ' + bands + ' PLANES VERIFIED';
      }
      document.documentElement.dataset.archRendered = 'true';
    })();
  </script>
</body>
</html>`;
  assert.ok(Buffer.byteLength(html, 'utf8') > 30_000, `expected >30 KB HTML, got ${Buffer.byteLength(html, 'utf8')}`);
  return html;
}

function buildTerminalTestGuestHtml(archHtml: string): string {
  const terminalMarkup = extractTerminalSectionMarkup();
  const sampleFiles = {
    '/Users/dev/project/access_governance_platform_arch.html': {
      path: '/Users/dev/project/access_governance_platform_arch.html',
      name: 'access_governance_platform_arch.html',
      kind: 'text',
      size: Buffer.byteLength(archHtml, 'utf8'),
      truncated: false,
      content: archHtml,
    },
  };
  const dirEntries = [
    {
      name: 'access_governance_platform_arch.html',
      path: '/Users/dev/project/access_governance_platform_arch.html',
      kind: 'text',
      ext: 'html',
      size: Buffer.byteLength(archHtml, 'utf8'),
      modified_ms: Date.now(),
    },
  ];
  return `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8" />
<link rel="stylesheet" href="/vendor/xterm/xterm.css" />
<link rel="stylesheet" href="/workspace.css" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  .workspace-main, #app, #terminal-workspace { width: 100%; height: 100%; }
</style>
</head>
<body class="workspace embedded" data-active-page="terminal">
<main class="workspace-main">
  <div id="app">
    ${terminalMarkup}
  </div>
</main>
<script>
  window.__wsResizes = [];
  window.__wsOpenedCount = 0;
  window.__mockFilesDir = ${JSON.stringify(dirEntries).replace(/</g, '\\u003c')};
  window.__mockFileContents = ${JSON.stringify(sampleFiles).replace(/</g, '\\u003c')};
  class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      super();
      this.readyState = MockWebSocket.CONNECTING;
      queueMicrotask(() => {
        this.readyState = MockWebSocket.OPEN;
        window.__wsOpenedCount += 1;
        this.dispatchEvent(new Event('open'));
        this.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ type: 'ready', cols: 100, rows: 30, replay_bytes: 0 })
        }));
        this.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ type: 'replay_done' })
        }));
      });
    }
    send(raw) {
      try {
        const msg = JSON.parse(String(raw));
        if (msg && msg.type === 'resize') {
          window.__wsResizes.push({ cols: msg.cols, rows: msg.rows, at: performance.now() });
        }
      } catch {}
    }
    close() { this.readyState = MockWebSocket.CLOSED; }
  }
  window.WebSocket = MockWebSocket;
</script>
<script src="/vendor/xterm/xterm.js"></script>
<script src="/vendor/xterm/addon-fit.js"></script>
<script src="/vendor/xterm/addon-web-links.js"></script>
<script src="/terminal.js"></script>
<script>
  const sessions = [
    {
      id: 'sess-left',
      title: 'Antigravity',
      tool_kind: 'antigravity',
      cwd: '/Users/dev/project',
      status: 'running',
      cols: 100,
      rows: 30,
      created_at: Date.now() - 1000,
    },
    {
      id: 'sess-right',
      title: 'Shell',
      tool_kind: 'shell',
      cwd: '/Users/dev/project',
      status: 'running',
      cols: 100,
      rows: 30,
      created_at: Date.now(),
    },
  ];
  async function api(url, _body, _signal, readResponse) {
    const parsed = new URL(url, location.origin);
    if (parsed.pathname === '/api/terminal/sessions') {
      return { sessions };
    }
    if (parsed.pathname === '/api/terminal/files') {
      return { dir: '/Users/dev/project', parent: '/Users/dev', entries: window.__mockFilesDir };
    }
    if (parsed.pathname === '/api/terminal/file-content') {
      const p = parsed.searchParams.get('path') || '';
      const entry = window.__mockFileContents[p];
      if (!entry) throw new Error('文件不存在');
      if (readResponse) {
        const res = new Response(JSON.stringify(entry), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
        return readResponse(res);
      }
      return entry;
    }
    if (parsed.pathname.endsWith('/ticket')) {
      return { ticket: 'mock-ticket' };
    }
    return {};
  }
  api.put = async () => ({});
  api.delete = async () => ({});

  document.getElementById('terminal-workspace').hidden = false;
  window.modelcatTerminal.configure(api, () => {}, { isRemote: false });
  window.modelcatTerminal.onShow();
  window.modelcatTerminal.attachSession(sessions[0]);
  void window.modelcatTerminal.sync(false);
</script>
</body>
</html>`;
}

function buildTerminalParentHtml(guestPath: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<iframe id="guest" src="${guestPath}"></iframe>
<script>
  window.__parentMessages = [];
  const iframe = document.getElementById('guest');
  window.addEventListener('message', (event) => {
    if (event.source !== iframe.contentWindow) return;
    if (event.data && typeof event.data === 'object') {
      window.__parentMessages.push(event.data);
    }
  });
  window.__sendToGuest = (msg) => {
    iframe.contentWindow.postMessage(msg, '*');
  };
</script>
</body>
</html>`;
}

describe('v0.3.4 core bugs & UX regressions (WebKit E2E)', () => {
  const { browserType, skipReason } = resolvePlaywrightBrowserType();
  const requirePw = process.env.REQUIRE_PLAYWRIGHT === '1';

  let server: http.Server | null = null;
  let baseUrl = '';
  let browser: PlaywrightBrowser | null = null;
  let mockIncludeOllama = false;
  let historyApiCalls = 0;

  const archDiagramHtml = buildRealistic34KbArchDiagramHtml();

  before(async () => {
    if (!browserType) {
      if (requirePw) {
        throw new Error(`Playwright required but unavailable: ${skipReason}`);
      }
      return;
    }

    const terminalGuestHtml = buildTerminalTestGuestHtml(archDiagramHtml);
    const terminalParentHtml = buildTerminalParentHtml('/__test/terminal-guest.html');

    const baseConnections = [
      {
        id: 'conn-cat-1',
        label: 'CAT 平台',
        protocol: 'cat_platform',
        base: 'https://token.opendot.pro/v1',
        enabled: true,
        has_key: true,
        models: ['claude-sonnet-4-5', 'gpt-5.4'],
        status: 'ok',
      },
      {
        id: 'conn-agy-1',
        label: 'Antigravity',
        protocol: 'antigravity',
        oauth: true,
        enabled: true,
        models: ['gemini-4-neon', 'claude-opus-4-6'],
        status: 'ok',
      },
      {
        id: 'conn-local-apikey-1',
        label: 'Local vLLM Key',
        protocol: 'chat_completions',
        base: 'http://127.0.0.1:8000/v1',
        enabled: true,
        has_key: true,
        models: ['qwen3-coder-32b'],
        status: 'ok',
      },
    ];

    const ollamaConnection = {
      id: 'conn-ollama-1',
      label: 'Ollama 本机',
      protocol: 'ollama',
      base: 'http://127.0.0.1:11434',
      enabled: true,
      has_key: false,
      models: ['llama3.3:latest', 'qwen2.5-coder:14b'],
      status: 'ok',
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const sampleHistoryItems = [
      {
        id: 'req-101',
        at: nowSec - 45,
        model: 'gemini-4-neon',
        source_id: 'conn-agy-1',
        source_label: 'Antigravity',
        use_kind: 'local',
        status: 'ok',
        http_status: 200,
        duration_ms: 842,
        input_tokens: 1820,
        output_tokens: 614,
        endpoint: 'http://127.0.0.1:19701/v1/messages',
      },
      {
        id: 'req-102',
        at: nowSec - 180,
        model: 'claude-sonnet-4-5',
        source_id: 'conn-cat-1',
        source_label: 'CAT 平台',
        use_kind: 'cat_buyer_market_paid',
        status: 'ok',
        http_status: 200,
        duration_ms: 1450,
        input_tokens: 3420,
        output_tokens: 910,
        endpoint: 'https://token.opendot.pro/v1/messages',
      },
    ];

    server = http.createServer((req, res) => {
      const parsed = new URL(req.url || '/', 'http://127.0.0.1');
      const pathname = parsed.pathname;

      if (pathname === '/__test/terminal-parent.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(terminalParentHtml);
        return;
      }
      if (pathname === '/__test/terminal-guest.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(terminalGuestHtml);
        return;
      }

      // Mock Seller API endpoints for full workspace tests (Bug #6 & UX #7)
      if (pathname === '/api/status') {
        const connections = mockIncludeOllama
          ? [...baseConnections, ollamaConnection]
          : [...baseConnections];
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            connections,
            records: sampleHistoryItems,
            config: {
              local_api_key: 'mc-test-local-key',
              listen_port: 19701,
              upstream_proxy: 'auto',
              proxy_mode: 'rules',
              concurrency: 4,
            },
            runtime: {
              running: true,
              version: '0.3.3',
              now: nowSec,
            },
            local_api: 'http://127.0.0.1:19701/v1',
            local_api_key: 'mc-test-local-key',
          }),
        );
        return;
      }

      if (pathname === '/api/activity') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            active: [
              {
                id: 'req-live-1',
                at: nowSec - 2,
                model: 'gemini-4-neon',
                source_id: 'conn-agy-1',
                source_label: 'Antigravity',
                use_kind: 'local',
                phase: 'receiving',
              },
            ],
            records: sampleHistoryItems,
          }),
        );
        return;
      }

      if (pathname === '/api/request-history') {
        historyApiCalls += 1;
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(
          JSON.stringify({
            items: sampleHistoryItems,
            counts: [
              { source: 'conn-agy-1', count: 12, failed: 0 },
              { source: 'conn-cat-1', count: 8, failed: 1 },
            ],
            next: null,
          }),
        );
        return;
      }

      if (pathname === '/api/traffic') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ points: [], totals: { up_in: 0, up_out: 0 } }));
        return;
      }

      if (pathname.startsWith('/api/cat-platform/account-summary')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ configured: true, balance_ok: true, balance_usd: 12.5, remaining_usd: 12.5 }));
        return;
      }

      if (pathname.startsWith('/api/')) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, sessions: [], items: [] }));
        return;
      }

      const relPath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, relPath);
      if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });

    const port = await listenServer(server);
    baseUrl = `http://127.0.0.1:${port}`;
    browser = await browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) await browser.close();
    await closeServer(server);
  });

  it('Bug #5: 1x2 splitter drags smoothly past 50% (20% -> 78%) with liveResizing=true and single resize on release', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 780 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await page.goto(`${baseUrl}/__test/terminal-parent.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-guest.html'));
      assert.ok(guestFrame, 'expected terminal guest iframe');

      await guestFrame.waitForFunction(() => document.querySelectorAll('.term-slot').length >= 1);

      // Enable Native Metal renderer bridge capability first.
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: unknown) => void }).__sendToGuest({
          type: 'native-terminal-capability',
          supported: true,
          renderer: 'native',
        });
      });

      await guestFrame.waitForFunction(
        () => document.getElementById('term-stage')?.dataset.nativeRenderer === 'true',
      );

      // Switch to 1x2 split layout via the layout menu.
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('[data-layout-preset="1x2"]');

      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2 && document.querySelector('.term-splitter-col') !== null,
      );

      // Wait for post-1x2 layout sync RAF to settle before recording splitter-drag messages.
      await guestFrame.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: unknown[] }).__parentMessages = [];
      });

      const metricsBefore = await guestFrame.evaluate(() => {
        const stage = document.getElementById('term-stage')!;
        const splitter = document.querySelector<HTMLElement>('.term-splitter-col')!;
        const slots = Array.from(document.querySelectorAll<HTMLElement>('.term-slot'));
        return {
          stage: stage.getBoundingClientRect().toJSON(),
          splitter: splitter.getBoundingClientRect().toJSON(),
          slot0: slots[0].getBoundingClientRect().toJSON(),
          slot1: slots[1].getBoundingClientRect().toJSON(),
        };
      });

      const initialRatio = metricsBefore.slot0.width / metricsBefore.stage.width;
      assert.ok(
        initialRatio > 0.45 && initialRatio < 0.55,
        `expected initial 1x2 left pane ~50%, got ${(initialRatio * 100).toFixed(1)}%`,
      );

      const startX = metricsBefore.splitter.left + metricsBefore.splitter.width / 2;
      const startY = metricsBefore.splitter.top + metricsBefore.splitter.height / 2;

      // Press pointer down on splitter and verify liveResizing=true fires IMMEDIATELY.
      await page.mouse.move(startX, startY);
      await page.mouse.down();

      const afterDown = await page.evaluate(() => {
        const msgs = (window as unknown as { __parentMessages: Array<{ type?: string; payload?: Record<string, unknown> }> }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return {
          count: syncs.length,
          lastLiveResizing: syncs.at(-1)?.payload?.liveResizing,
        };
      });
      assert.ok(afterDown.count >= 1, 'pointerdown must immediately emit native-terminal-sync');
      assert.equal(afterDown.lastLiveResizing, true, 'pointerdown sync must set liveResizing=true immediately');

      // Drag left to ~22%, then ALL the way right to ~78% (well past 50%!).
      const targetLeftX = metricsBefore.stage.left + metricsBefore.stage.width * 0.22;
      const targetRightX = metricsBefore.stage.left + metricsBefore.stage.width * 0.78;
      await page.mouse.move(targetLeftX, startY, { steps: 6 });
      await page.mouse.move(targetRightX, startY, { steps: 12 });

      const duringDrag = await page.evaluate(() => {
        const msgs = (window as unknown as { __parentMessages: Array<{ type?: string; payload?: Record<string, unknown> }> }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return {
          syncCount: syncs.length,
          allLiveResizingTrue: syncs.length > 0 && syncs.every((s) => s.payload?.liveResizing === true),
        };
      });
      assert.equal(duringDrag.allLiveResizingTrue, true, 'every sync during splitter drag must keep liveResizing=true');

      // Release pointer and verify ONE final liveResizing=false sync.
      await page.mouse.up();

      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: Array<{ type?: string; payload?: Record<string, unknown> }> }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs.at(-1)?.payload?.liveResizing === false;
      });

      const metricsAfter = await guestFrame.evaluate(() => {
        const stage = document.getElementById('term-stage')!;
        const slots = Array.from(document.querySelectorAll<HTMLElement>('.term-slot'));
        const splitter = document.querySelector<HTMLElement>('.term-splitter-col')!;
        return {
          stage: stage.getBoundingClientRect().toJSON(),
          splitter: splitter.getBoundingClientRect().toJSON(),
          slot0: slots[0].getBoundingClientRect().toJSON(),
          slot1: slots[1].getBoundingClientRect().toJSON(),
          resizingAttr: stage.dataset.resizing ?? null,
        };
      });

      const finalRatio = metricsAfter.slot0.width / metricsAfter.stage.width;
      assert.ok(
        finalRatio >= 0.74 && finalRatio <= 0.82,
        `expected dragged left pane ~78% (well past 50%!), got ${(finalRatio * 100).toFixed(1)}%`,
      );
      assert.equal(metricsAfter.resizingAttr, null, 'resizing dataset must clear on pointerup');

      // Also verify Web mode drags smoothly past 50% with ZERO intermediate WS resize & 1 resize on release.
      await guestFrame.evaluate(() => {
        (window as unknown as { __wsOpenedCount: number }).__wsOpenedCount = 0;
      });
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: unknown) => void }).__sendToGuest({
          type: 'native-terminal-renderer',
          renderer: 'web',
        });
      });
      await guestFrame.waitForFunction(
        () =>
          !document.getElementById('term-stage')?.dataset.nativeRenderer &&
          (window as unknown as { __wsOpenedCount: number }).__wsOpenedCount >= 1,
      );
      await guestFrame.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );
      await guestFrame.evaluate(() => {
        (window as unknown as { __wsResizes: unknown[] }).__wsResizes = [];
      });

      const webSplitX = metricsAfter.splitter.left + metricsAfter.splitter.width / 2;
      const webTargetX = metricsAfter.stage.left + metricsAfter.stage.width * 0.72;
      await page.mouse.move(webSplitX, startY);
      await page.mouse.down();
      await page.mouse.move(webTargetX, startY, { steps: 8 });
      const resizesMidDrag = await guestFrame.evaluate(
        () => (window as unknown as { __wsResizes: unknown[] }).__wsResizes.length,
      );
      assert.equal(resizesMidDrag, 0, 'Web mode must send ZERO PTY resize frames while dragging splitter');
      await page.mouse.up();
      await guestFrame.waitForFunction(
        () => (window as unknown as { __wsResizes: unknown[] }).__wsResizes.length >= 1,
      );
      const resizesAfterRelease = await guestFrame.evaluate(
        () => (window as unknown as { __wsResizes: unknown[] }).__wsResizes.length,
      );
      assert.equal(resizesAfterRelease, 1, 'Web mode must send exactly ONE PTY resize on splitter release');

      // Finding #9: Re-entrant pointerdown cancels prior drag cleanly AND pointermove with buttons === 0 recovers!
      await guestFrame.evaluate(() => {
        const splitter = document.querySelector<HTMLElement>('.term-splitter-col')!;
        const rect = splitter.getBoundingClientRect();
        // Start first drag
        splitter.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            pointerId: 11,
            clientX: rect.left + 1,
            clientY: rect.top + 40,
          }),
        );
        // Start re-entrant second drag without pointerup on the first
        splitter.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            buttons: 1,
            pointerId: 12,
            clientX: rect.left + 1,
            clientY: rect.top + 40,
          }),
        );
      });
      const draggingBeforeRecovery = await guestFrame.evaluate(
        () => document.getElementById('term-stage')?.dataset.resizing ?? null,
      );
      assert.equal(draggingBeforeRecovery, 'true');

      // Dispatch pointermove with buttons: 0 (missed pointerup recovery) -> must immediately finish drag!
      await guestFrame.evaluate(() => {
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            cancelable: true,
            buttons: 0,
            pointerId: 12,
            clientX: 400,
            clientY: 200,
          }),
        );
      });
      const afterButtonsZeroRecovery = await guestFrame.evaluate(() => ({
        stageResizing: document.getElementById('term-stage')?.dataset.resizing ?? null,
        docResizing: document.documentElement.dataset.termResizing ?? null,
      }));
      assert.equal(afterButtonsZeroRecovery.stageResizing, null, 'buttons===0 pointermove must clear stage resizing');
      assert.equal(afterButtonsZeroRecovery.docResizing, null, 'buttons===0 pointermove must clear document resizing');

      await maybeScreenshot(page, '01-split-pane-dragged-72pct.png');
      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('Bug #6 & UX #7: Request History loads cleanly without API unavailable AND empty local Ollama tab stays hidden until present', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }

    mockIncludeOllama = false;
    historyApiCalls = 0;

    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      // 1) Navigate directly to Request History (?page=requests#token=...)
      await page.goto(`${baseUrl}/?page=requests#token=test-token`, { waitUntil: 'load' });

      await page.waitForFunction(() => {
        const docking = document.getElementById('standalone-docking');
        const rows = document.querySelectorAll('#history-rows .history-row');
        return Boolean((!docking || docking.hidden) && rows.length >= 2);
      });

      const historyCheck = await page.evaluate(() => {
        const msg = (document.getElementById('history-message')?.textContent || '').trim();
        const rows = Array.from(document.querySelectorAll<HTMLElement>('#history-rows .history-row')).map(
          (r) => r.textContent?.trim() || '',
        );
        const total = document.getElementById('history-total')?.textContent?.trim();
        const active = document.getElementById('history-active')?.textContent?.trim();
        const conns = document.getElementById('history-connections')?.textContent?.trim();
        return { msg, rows, total, active, conns };
      });

      assert.equal(historyCheck.msg, '', `expected zero error message, got: ${historyCheck.msg}`);
      assert.ok(!historyCheck.msg.includes('API unavailable'), 'must never show API unavailable');
      assert.ok(historyApiCalls >= 1, 'expected /api/request-history API call');
      assert.ok(historyCheck.rows.length >= 2, `expected >= 2 history rows, got ${historyCheck.rows.length}`);
      assert.ok(
        historyCheck.rows.some((r) => r.includes('gemini-4-neon')),
        'expected gemini-4-neon history row',
      );
      assert.ok(
        historyCheck.rows.some((r) => r.includes('claude-sonnet-4-5')),
        'expected claude-sonnet-4-5 history row',
      );
      assert.equal(historyCheck.conns, '3');
      assert.ok(
        historyCheck.total === '20' || historyCheck.total === '21',
        `expected history total 20 or 21, got ${historyCheck.total}`,
      );

      await maybeScreenshot(page, '02-request-history-loaded.png');

      // 2) Switch to Models (模型来源) when Ollama count == 0 -> local tab MUST be hidden!
      await page.click('[data-nav-id="models"]');
      await page.waitForFunction(() => {
        const panel = document.querySelector<HTMLElement>('[data-tab-pane="models"]');
        return Boolean(panel && !panel.hidden && document.querySelectorAll('.connection-row').length === 3);
      });

      const noOllamaTabs = await page.evaluate(() => {
        const labels = Array.from(document.querySelectorAll<HTMLLabelElement>('.connection-sources label'));
        const localInput = document.querySelector<HTMLInputElement>('.connection-sources input[value="local"]');
        const localLabel = localInput?.closest('label') ?? null;
        return {
          visibleLabels: labels
            .filter((l) => !l.hidden && l.getBoundingClientRect().width > 0)
            .map((l) => l.textContent?.replace(/\s+/g, ' ').trim()),
          localHidden: Boolean(localLabel?.hidden),
          localWidth: localLabel ? localLabel.getBoundingClientRect().width : -1,
        };
      });

      assert.equal(noOllamaTabs.localHidden, true, 'empty local/Ollama tab must be hidden when count == 0');
      assert.equal(noOllamaTabs.localWidth, 0, 'hidden local/Ollama tab must occupy 0px');
      assert.ok(
        noOllamaTabs.visibleLabels.every((text) => !text?.includes('本地模型') && !text?.includes('Ollama')),
        `expected no local/Ollama tab visible when count=0, got: ${JSON.stringify(noOllamaTabs.visibleLabels)}`,
      );

      // Attempting to select 'local' while empty must cleanly fall back to 'all'.
      const fallbackRadio = await page.evaluate(() => {
        (window as unknown as { modelcatConnections?: { showSource: (s: string) => void } })
          .modelcatConnections?.showSource('local');
        return document.querySelector<HTMLInputElement>('.connection-sources input:checked')?.value;
      });
      assert.equal(fallbackRadio, 'all', 'showSource("local") with 0 local models must fall back to "all"');

      await maybeScreenshot(page, '03-models-no-empty-local-tab.png');

      // 3) Now simulate Ollama detected (count == 1) -> tab appears labeled "Ollama 1"!
      mockIncludeOllama = true;
      await page.evaluate(async () => {
        const res = await fetch('/api/status');
        const snap = await res.json();
        (window as unknown as {
          modelcatConnections?: { sync: (c: unknown[], r: unknown[], opts?: unknown) => void };
        }).modelcatConnections?.sync(snap.connections || [], snap.records || [], {});
      });

      await page.waitForFunction(() => {
        const localLabel = document
          .querySelector<HTMLInputElement>('.connection-sources input[value="local"]')
          ?.closest('label');
        return Boolean(localLabel && !localLabel.hidden && localLabel.getBoundingClientRect().width > 0);
      });

      const withOllamaTabs = await page.evaluate(() => {
        const localLabel = document
          .querySelector<HTMLInputElement>('.connection-sources input[value="local"]')
          ?.closest('label');
        return {
          text: localLabel?.textContent?.replace(/\s+/g, ' ').trim() || '',
          hidden: Boolean(localLabel?.hidden),
          width: localLabel ? localLabel.getBoundingClientRect().width : 0,
        };
      });

      assert.equal(withOllamaTabs.hidden, false);
      assert.ok(withOllamaTabs.width > 30);
      assert.equal(withOllamaTabs.text, 'Ollama 1', `expected tab text "Ollama 1", got "${withOllamaTabs.text}"`);

      await maybeScreenshot(page, '04-models-ollama-tab-visible.png');

      // 4) Switch back from Models -> Request History to verify repeated navigation never errors.
      await page.click('[data-nav-id="requests"]');
      await page.waitForFunction(() => {
        const panel = document.querySelector<HTMLElement>('[data-tab-pane="requests"]');
        return Boolean(panel && !panel.hidden && document.querySelectorAll('#history-rows .history-row').length >= 2);
      });
      const msgAfterReturn = await page.evaluate(
        () => (document.getElementById('history-message')?.textContent || '').trim(),
      );
      assert.equal(msgAfterReturn, '');

      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('Bug #8: 34 KB HTML architecture diagram renders visibly in both Preview Drawer and Fullscreen', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await page.goto(`${baseUrl}/__test/terminal-parent.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-guest.html'));
      assert.ok(guestFrame, 'expected terminal guest iframe');

      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')));

      // Open Files drawer -> switch to Workspace tab -> click access_governance_platform_arch.html
      await guestFrame.click('#term-files-btn');
      await guestFrame.waitForFunction(
        () => document.getElementById('term-preview-drawer')?.dataset.open === 'true',
      );
      await guestFrame.click('#term-preview-tab-workspace');
      await guestFrame.waitForFunction(
        () => document.querySelectorAll('#term-preview-list .term-preview-row').length >= 1,
      );
      await guestFrame.click('#term-preview-list .term-preview-row');

      await guestFrame.waitForFunction(() => {
        const iframe = document.querySelector<HTMLIFrameElement>('.term-preview-html-frame');
        return Boolean(iframe && iframe.getBoundingClientRect().height > 200);
      });

      const drawerFrameInfo = await guestFrame.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>('.term-preview-html-frame')!;
        const rect = iframe.getBoundingClientRect();
        return {
          sandbox: iframe.getAttribute('sandbox'),
          referrerPolicy: iframe.getAttribute('referrerpolicy'),
          srcdocLen: iframe.srcdoc.length,
          hasCspMeta: iframe.srcdoc.includes(
            `<meta http-equiv="Content-Security-Policy" content="frame-src 'none'; child-src 'none'; form-action 'none';">`,
          ),
          width: rect.width,
          height: rect.height,
        };
      });

      assert.equal(drawerFrameInfo.sandbox, 'allow-scripts');
      assert.equal(drawerFrameInfo.referrerPolicy, 'no-referrer');
      assert.equal(drawerFrameInfo.hasCspMeta, true, 'HTML preview srcdoc must inject frame-src/child-src/form-action none CSP');
      assert.ok(drawerFrameInfo.srcdocLen > 30_000, `expected >30KB srcdoc, got ${drawerFrameInfo.srcdocLen}`);
      assert.ok(drawerFrameInfo.width > 240, `expected iframe width > 240, got ${drawerFrameInfo.width}`);
      assert.ok(drawerFrameInfo.height > 300, `expected iframe height > 300, got ${drawerFrameInfo.height}`);

      // Verify the sandboxed srcdoc frame actually parsed DOM + executed its inline <script>!
      await page.waitForFunction(() => true);
      const srcdocFrame = page.frames().find((f) => f.url() === 'about:srcdoc');
      assert.ok(srcdocFrame, 'expected sandboxed about:srcdoc preview frame');
      await srcdocFrame.waitForFunction(
        () => document.documentElement.dataset.archRendered === 'true',
      );
      const drawerInner = await srcdocFrame.evaluate(() => ({
        heading: document.querySelector('h1')?.textContent?.trim() || '',
        badge: document.getElementById('runtime-badge')?.textContent?.trim() || '',
        svgRects: document.querySelectorAll('svg rect').length,
        tableRows: document.querySelectorAll('.policy-table tbody tr').length,
      }));
      assert.equal(drawerInner.heading, 'Access Governance Platform Architecture');
      assert.equal(drawerInner.badge, 'LIVE DIAGRAM - 4 PLANES VERIFIED');
      assert.ok(drawerInner.svgRects >= 28, `expected >=28 SVG rects, got ${drawerInner.svgRects}`);
      assert.equal(drawerInner.tableRows, 130);

      // Wait for 140ms drawer-enter CSS animation to finish so screenshot shows full opacity.
      await guestFrame.evaluate(() => new Promise<void>((r) => setTimeout(r, 200)));
      await maybeScreenshot(page, '05-html-preview-drawer.png');

      // Open Fullscreen preview and verify the diagram renders visibly at fullscreen dimensions!
      await guestFrame.click('[data-preview-action="file-fullscreen"]');
      await guestFrame.waitForFunction(() => {
        const fsEl = document.getElementById('term-file-fullscreen');
        const iframe = fsEl?.querySelector<HTMLIFrameElement>('.term-preview-html-frame');
        return Boolean(fsEl && !fsEl.hidden && iframe && iframe.getBoundingClientRect().width > 900);
      });

      const fsRect = await guestFrame.evaluate(() => {
        const iframe = document.querySelector<HTMLIFrameElement>('#term-file-fullscreen .term-preview-html-frame')!;
        return iframe.getBoundingClientRect().toJSON();
      });
      assert.ok(fsRect.width > 900, `expected fullscreen iframe width > 900, got ${fsRect.width}`);
      assert.ok(fsRect.height > 500, `expected fullscreen iframe height > 500, got ${fsRect.height}`);

      // Wait for reparented srcdoc iframe to finish rendering in fullscreen too.
      const fsSrcdocFrame = page.frames().find((f) => f.url() === 'about:srcdoc');
      assert.ok(fsSrcdocFrame, 'expected about:srcdoc frame in fullscreen');
      await fsSrcdocFrame.waitForFunction(
        () => document.documentElement.dataset.archRendered === 'true',
      );

      await maybeScreenshot(page, '06-html-preview-fullscreen.png');
      assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
});
