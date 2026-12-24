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

interface PlaywrightFrame {
  url(): string;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  fill?(selector: string, value: string): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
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
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../apps/seller/web');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function resolvePlaywrightBrowser(): { browserType: PlaywrightBrowserType | null; skipReason?: string } {
  const require = createRequire(import.meta.url);
  let mod: PlaywrightModule | null = null;
  const candidates: string[] = [];
  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_MODULE_PATH);
  }
  candidates.push('playwright', 'playwright-core');
  for (const id of candidates) {
    try {
      mod = require(id) as PlaywrightModule;
      break;
    } catch {
      // Try next
    }
  }
  if (!mod) return { browserType: null, skipReason: 'playwright package not installed' };
  for (const candidate of [mod.webkit, mod.chromium]) {
    if (!candidate) continue;
    try {
      const execPath = candidate.executablePath();
      if (execPath && fs.existsSync(execPath)) {
        return { browserType: candidate };
      }
    } catch {
      // Try next
    }
  }
  return { browserType: null, skipReason: 'no Playwright browser binary installed' };
}

function startHarnessServer(): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');

      // 1) Connections embedded OAuth harness
      if (urlObj.pathname === '/connections-harness.html') {
        const mode = urlObj.searchParams.get('mode') || 'configured';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;}</style></head>
<body>
<iframe id="guest" src="/connections-guest.html?desktop=1&embedded=1&mode=${encodeURIComponent(mode)}"></iframe>
<script>
window.__authRequests = [];
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'workspace-authorization') {
    window.__authRequests.push({
      attempt: msg.attempt,
      provider: msg.provider,
      hasPort: Boolean(ev.ports && ev.ports[0]),
    });
    if (ev.ports && ev.ports[0]) {
      ev.ports[0].postMessage({});
    }
  }
});
</script>
</body>
</html>`);
        return;
      }

      if (urlObj.pathname === '/connections-guest.html') {
        const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
        const bodyStart = indexHtml.indexOf('<body');
        const bodyOpenEnd = indexHtml.indexOf('>', bodyStart) + 1;
        const scriptStart = indexHtml.indexOf('<script src="drawer.js', bodyOpenEnd);
        const bodyMarkup = indexHtml.slice(bodyOpenEnd, scriptStart);
        const mode = urlObj.searchParams.get('mode') || 'configured';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/workspace.css">
</head>
<body class="workspace embedded desktop">
${bodyMarkup}
<script>
const appEl = document.getElementById('app');
if (appEl) appEl.classList.remove('hidden');
document.querySelectorAll('[data-tab-pane="models"]').forEach((el) => { el.hidden = false; });
window.__windowOpenCalls = [];
window.open = function(url) {
  window.__windowOpenCalls.push(String(url || ''));
  return null;
};
window.modelcatVisuals = {
  setIcon() {},
  stateBadge() {},
  setPanelOpen() {},
};
</script>
<script src="/drawer.js"></script>
<script src="/connections.js"></script>
<script>
const apiFn = async function(path, body) {
  if (path === '/api/connections/codex/start') {
    return {
      id: 'codex-attempt-77',
      url: 'https://auth.openai.example/authorize',
      code: 'ABCD-1234',
      interval: 60,
    };
  }
  if (path === '/api/connections/codex/codex-attempt-77') {
    return { pending: true };
  }
  if (path === '/api/cat-relay/config') {
    return { configured: false, has_api_key: false };
  }
  if (path === '/api/cat-relay/regions') {
    return { ok: false, regions: [] };
  }
  return {};
};
apiFn.put = async () => ({});
apiFn.delete = async () => ({});

const mode = ${JSON.stringify(mode)};
if (mode === 'configured') {
  window.modelcatConnections.configure(apiFn, () => {}, {
    embedded: true,
    inDesktop: true,
  });
} else {
  // Verify clean fallback from URL (?desktop=1&embedded=1) + iframe parent !== window
  window.modelcatConnections.configure(apiFn, () => {});
}
window.modelcatConnections.sync([], []);
window.__connectionsReady = true;
</script>
</body>
</html>`);
        return;
      }

      // 2) Unified Terminal harness for Items 2, 4, 5, 6
      if (urlObj.pathname === '/terminal-harness.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;}</style></head>
<body>
<iframe id="guest" src="/terminal-guest.html?desktop=1&embedded=1"></iframe>
<script>
window.__parentMessages = [];
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  window.__parentMessages.push(msg);
});
window.__sendToGuest = (msg) => {
  document.getElementById('guest').contentWindow.postMessage(msg, '*');
};
</script>
</body>
</html>`);
        return;
      }

      if (urlObj.pathname === '/terminal-guest.html') {
        const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
        const termStart = indexHtml.indexOf('<section class="terminal-workspace" id="terminal-workspace"');
        const termEnd = indexHtml.indexOf('</main>', termStart);
        const terminalSection = indexHtml.slice(termStart, termEnd).replace(' hidden>', '>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/workspace.css">
<style>html,body{margin:0;padding:0;width:100%;height:100%;} #terminal-workspace{display:flex;flex-direction:column;height:100vh;}</style>
</head>
<body class="workspace embedded" data-page="terminal">
<main class="workspace-main">${terminalSection}</main>
<script>
window.Terminal = class FakeTerminal {
  constructor() {
    this.cols = 100;
    this.rows = 30;
    this.options = { fontSize: 13 };
    this.buffer = { active: { baseY: 0, viewportY: 0, getLine: () => null, getNullCell: () => ({ getChars: () => '', getWidth: () => 1 }) } };
  }
  loadAddon() {}
  open(el) {
    const xtermEl = document.createElement('div');
    xtermEl.className = 'xterm';
    xtermEl.style.width = '100%';
    xtermEl.style.height = '100%';
    el.appendChild(xtermEl);
  }
  resize(c, r) { this.cols = c; this.rows = r; }
  write(_data, cb) { if (cb) cb(); }
  reset() {}
  clear() {}
  focus() {}
  scrollToBottom() {}
  hasSelection() { return false; }
  getSelection() { return ''; }
  onData() { return { dispose() {} }; }
  onTitleChange() { return { dispose() {} }; }
  attachCustomKeyEventHandler() {}
  registerLinkProvider() { return { dispose() {} }; }
  onScroll() { return { dispose() {} }; }
  onLineFeed() { return { dispose() {} }; }
  dispose() {}
};
window.FitAddon = {
  FitAddon: class {
    fit() {}
    proposeDimensions() {
      return {
        cols: window.__nextCols || 112,
        rows: window.__nextRows || 34,
      };
    }
  },
};
window.WebSocket = class FallbackResizeStubWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  constructor() {
    this.readyState = 0;
    this._listeners = {};
    // Fire open -> ready(replay_bytes: 0) -> close so tab exits awaitingReplay and enters WS-closed state
    // (making fitTab exercise the HTTP fallback resize path cleanly!).
    setTimeout(() => {
      if (this.readyState === 3) return;
      this.readyState = 1;
      this._emit('open', {});
      this._emit('message', { data: JSON.stringify({ type: 'ready', session: { status: 'running' }, replay_bytes: 0 }) });
      setTimeout(() => {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this._emit('close', {});
      }, 15);
    }, 10);
  }
  addEventListener(type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  }
  _emit(type, ev) {
    for (const fn of (this._listeners[type] || [])) fn(ev);
  }
  send() {}
  close() { this.readyState = 3; }
};
window.modelcatVisuals = { setIcon() {}, stateBadge() {} };
window.modelcatLauncher = {
  getQuickLaunchState() {
    return {
      activeTool: 'agy',
      toolLabel: 'Antigravity',
      projectDir: '/Users/local/app',
      recentDirs: ['/Users/local/app'],
      canPickDir: true,
      selectedModel: '',
      selectedModelDisplay: '自动（本机）',
      selectedModelBadge: '',
      selectedModelIsAuto: true,
      selectedModelStale: false,
      pickerAutoItem: { value: '', displayName: '自动（本机）', sourceBadge: '', groupLabel: '', isAuto: true },
      pickerGroups: [],
      skipPermissions: false,
      skipPermissionsTitle: '跳过确认',
      cliMissing: false,
      cliMissingText: '',
      cliInstallCommand: '',
      hasUsableAccount: true,
      hasAnyToolAccount: true,
      canLaunch: true,
      launching: false,
      disabledReason: '',
      errorText: '',
      isRemote: false,
    };
  },
  prepareQuickLaunch() {},
  subscribeQuickLaunch() { return () => {}; },
};
</script>
<script src="/terminal.js"></script>
<script>
window.__apiCalls = [];
window.__toasts = [];
window.__mockProxyStatus = { running: true, available: true, ready: true };
window.__failProxyCreateOnce = false;
window.__sessionsByHost = {
  local: [
    { id: 'local-1', title: 'Shell local', tool_kind: 'shell', cwd: '/Users/dev/local-app', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
  'host-macmini': [
    { id: 'remote-1', title: 'Claude remote', tool_kind: 'claude', cwd: '/home/creek/gpu-job', status: 'running', agent_state: 'working', proxy_enabled: false },
  ],
  'host-tailscale': [
    { id: 'ts-1', title: 'Shell ts', tool_kind: 'shell', cwd: '/home/creek/ts-proj', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
  'host-ipv6-1': [
    { id: 'v6-1', title: 'Shell v6-1', tool_kind: 'shell', cwd: '/srv/v6-1', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
  'host-ipv6-2': [
    { id: 'v6-2', title: 'Shell v6-2', tool_kind: 'shell', cwd: '/srv/v6-2', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
  'host-ipv6-3': [
    { id: 'v6-3', title: 'Shell v6-3', tool_kind: 'shell', cwd: '/srv/v6-3', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
  'host-long': [
    { id: 'long-1', title: 'Shell long', tool_kind: 'shell', cwd: '/srv/very-long-workspace-dir', status: 'running', agent_state: 'idle', proxy_enabled: false },
  ],
};

async function mockApi(path, body) {
  window.__apiCalls.push({ method: body !== undefined ? 'POST' : 'GET', path, body });
  if (path === '/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__sessionsByHost.local || [] };
  }
  const sshSessionsMatch = /^\\/api\\/ssh-proxy\\/([^/]+)\\/api\\/terminal\\/sessions$/.exec(path);
  if (sshSessionsMatch) {
    const hid = decodeURIComponent(sshSessionsMatch[1]);
    if (body === undefined) {
      return { sessions: window.__sessionsByHost[hid] || [] };
    }
    if (body && body.proxy_enabled && window.__failProxyCreateOnce) {
      window.__failProxyCreateOnce = false;
      const err = new Error('proxy unavailable');
      err.code = 'proxy_unavailable';
      err.status = 503;
      throw err;
    }
    const created = {
      id: 'created-' + hid + '-' + Date.now(),
      title: body.tool || 'shell',
      tool_kind: body.tool || 'shell',
      cwd: body.cwd || '/srv',
      status: 'running',
      agent_state: 'idle',
      proxy_enabled: Boolean(body.proxy_enabled),
    };
    window.__sessionsByHost[hid] = [...(window.__sessionsByHost[hid] || []), created];
    return created;
  }
  if (/\\/api\\/terminal\\/proxy-status$/.test(path)) {
    return window.__mockProxyStatus;
  }
  if (/\\/api\\/launcher\\/terminals$/.test(path)) {
    return {
      cli_tools: {
        agy: { installed: true },
        codex: { installed: true },
        claude: { installed: true },
      },
      last_project_dir: '/home/creek/remote-proj',
      recent_projects: ['/home/creek/remote-proj'],
    };
  }
  if (/\\/api\\/status$/.test(path)) {
    return {
      available_models: ['gemini-2.5-pro'],
    };
  }
  if (/\\/api\\/terminal\\/files/.test(path)) {
    return {
      dir: '/home/creek/remote-proj',
      parent: '/home/creek',
      entries: [
        { name: 'src', path: '/home/creek/remote-proj/src', kind: 'dir', is_dir: true },
      ],
    };
  }
  if (/\\/resize$/.test(path)) {
    return { ok: true };
  }
  if (/\\/ticket$|\\/ws-ticket$/.test(path)) {
    return { ticket: 'stub-ticket' };
  }
  return {};
}
mockApi.put = async (path, body) => {
  window.__apiCalls.push({ method: 'PUT', path, body });
  return {};
};
mockApi.delete = async (path) => {
  window.__apiCalls.push({ method: 'DELETE', path });
  return {};
};

window.modelcatTerminal.configure(mockApi, (msg) => window.__toasts.push(String(msg || '')), {});
window.modelcatTerminal.onShow();
window.__terminalReady = true;
</script>
</body>
</html>`);
        return;
      }

      const relPath = urlObj.pathname.replace(/^\/+/, '');
      const fullPath = path.join(WEB_DIR, relPath);
      if (fullPath.startsWith(WEB_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('Not Found');
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
    server.on('error', reject);
  });
}

describe('v0.3.5 Track 1: SSH & Desktop Reliability E2E', () => {
  const { browserType, skipReason } = resolvePlaywrightBrowser();
  let server: http.Server;
  let port = 0;
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    const started = await startHarnessServer();
    server = started.server;
    port = started.port;
    if (browserType) {
      browser = await browserType.launch({ headless: true });
    }
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('Item 1: connections.js inside embedded desktop guest (?desktop=1&embedded=1) posts workspace-authorization instead of window.open (configured + URL fallback)', async (t) => {
    if (!browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        assert.fail(`Playwright required: ${skipReason}`);
      }
      t.skip(skipReason || 'playwright unavailable');
      return;
    }

    for (const mode of ['configured', 'fallback']) {
      const context = await browser!.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      try {
        await page.goto(`http://127.0.0.1:${port}/connections-harness.html?mode=${mode}`, {
          waitUntil: 'load',
        });
        const guestFrame = page.frames().find((f) => f.url().includes('/connections-guest.html'));
        assert.ok(guestFrame, `expected connections guest iframe (${mode})`);

        await guestFrame.waitForFunction(
          () => Boolean((window as unknown as { __connectionsReady?: boolean }).__connectionsReady),
          undefined,
          { timeout: 5000, polling: 20 },
        );

        // Open Codex OAuth wizard, fill label, and submit the form to start OAuth flow.
        await guestFrame.evaluate(() => {
          (window as unknown as { modelcatConnections: { openAdd: (kind: string) => void } })
            .modelcatConnections.openAdd('codex');
          const form = document.getElementById('connection-form') as HTMLFormElement | null;
          const labelInput = form?.elements.namedItem('label') as HTMLInputElement | null;
          if (labelInput) labelInput.value = 'Codex Desktop Test';
        });
        await guestFrame.click('#connection-form button[type="submit"]');

        await guestFrame.waitForFunction(
          () => {
            const box = document.getElementById('connection-device-pending');
            return Boolean(box && !box.hidden);
          },
          undefined,
          { timeout: 5000, polling: 20 },
        );

        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              const check = () => {
                const reqs = (window as unknown as { __authRequests?: unknown[] }).__authRequests || [];
                if (reqs.length > 0) resolve();
                else setTimeout(check, 20);
              };
              check();
            }),
        );

        const authRequests = await page.evaluate(
          () =>
            (window as unknown as {
              __authRequests: Array<{ attempt: string; provider: string; hasPort: boolean }>;
            }).__authRequests,
        );
        const windowOpenCalls = await guestFrame.evaluate(
          () => (window as unknown as { __windowOpenCalls: string[] }).__windowOpenCalls,
        );

        assert.equal(authRequests.length, 1, `expected 1 workspace-authorization postMessage (${mode})`);
        assert.equal(authRequests[0].attempt, 'codex-attempt-77');
        assert.equal(authRequests[0].provider, 'codex');
        assert.equal(authRequests[0].hasPort, true, 'must attach MessageChannel port2');
        assert.deepEqual(
          windowOpenCalls,
          [],
          `embedded desktop guest must NEVER fall back to window.open (${mode})`,
        );
        assert.deepEqual(errors, []);
      } finally {
        await page.close();
        await context.close();
      }
    }
  });

  it('Item 2 & 4: involuntary SSH drop preserves 1x2 split + remote tab with one-click reconnect, explicit disconnect cleans up, and SSH HTTP fallback resize routes via ssh-proxy', async (t) => {
    if (!browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        assert.fail(`Playwright required: ${skipReason}`);
      }
      t.skip(skipReason || 'playwright unavailable');
      return;
    }

    const context = await browser!.newContext({ viewport: { width: 1360, height: 840 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/terminal-harness.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/terminal-guest.html'));
      assert.ok(guestFrame, 'expected terminal guest iframe');

      await guestFrame.waitForFunction(
        () => Boolean((window as unknown as { __terminalReady?: boolean }).__terminalReady),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Push Local + Mac Mini connected hosts -> 2 sessions discovered.
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
          ],
        });
      });

      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Switch to 1x2 split and move Mac Mini session into slot 1 so Local + SSH share a 1x2 split!
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('[data-layout-preset="1x2"]');
      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('.term-slot[data-slot-index="1"] [data-slot-attach-session="ssh:host-macmini:remote-1"]');
      await guestFrame.waitForFunction(
        () =>
          document.querySelector('.term-slot[data-slot-index="1"]')?.getAttribute('data-host-id') ===
          'host-macmini',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Item 4: Wait briefly for stub WS to finish initial ready+close so tab exits awaitingReplay
      // with WS closed, then resize viewport -> HTTP fallback MUST call /api/ssh-proxy/host-macmini/api/terminal/sessions/remote-1/resize!
      await new Promise((r) => setTimeout(r, 80));
      await guestFrame.evaluate(() => {
        (window as unknown as { __apiCalls: unknown[] }).__apiCalls = [];
        (window as unknown as { __nextCols: number; __nextRows: number }).__nextCols = 96;
        (window as unknown as { __nextCols: number; __nextRows: number }).__nextRows = 28;
      });
      await page.setViewportSize({ width: 1200, height: 780 });
      await guestFrame.waitForFunction(
        () => {
          const calls = (window as unknown as { __apiCalls: Array<{ path: string }> }).__apiCalls;
          return calls.some((c) => c.path.includes('/resize'));
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const resizePaths = await guestFrame.evaluate(() =>
        (window as unknown as { __apiCalls: Array<{ path: string }> }).__apiCalls
          .map((c) => c.path)
          .filter((p) => p.includes('/resize')),
      );
      assert.ok(
        resizePaths.includes('/api/ssh-proxy/host-macmini/api/terminal/sessions/remote-1/resize'),
        `SSH fallback resize must route through ssh-proxy with remoteSessionId (got: ${JSON.stringify(resizePaths)})`,
      );
      assert.ok(
        !resizePaths.some((p) => p.includes('ssh%3A')),
        `resize path must NEVER pass composite ssh: tab key to local endpoint (got: ${JSON.stringify(resizePaths)})`,
      );

      // Item 2a: Involuntary SSH drop (disconnectReason: 'dropped') -> MUST preserve 1x2 split + remote tab + inline reconnect notice!
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: unknown[] }).__parentMessages = [];
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            {
              id: 'host-macmini',
              label: 'Mac Mini',
              kind: 'ssh',
              sshTarget: 'macmini',
              connected: false,
              disconnectReason: 'dropped',
            },
          ],
        });
      });

      await guestFrame.waitForFunction(
        () =>
          document
            .querySelector('.term-slot[data-slot-index="1"]')
            ?.getAttribute('data-host-disconnected') === 'true',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const droppedState = await guestFrame.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]');
        const slot1 = document.querySelector('.term-slot[data-slot-index="1"]');
        const notice = slot1?.querySelector('.term-host-disconnect-notice') as HTMLElement | null;
        const text = notice?.querySelector('.term-host-disconnect-text')?.textContent?.trim() || '';
        const btn = notice?.querySelector('.term-host-disconnect-btn') as HTMLButtonElement | null;
        return {
          slotCount: document.querySelectorAll('.term-slot').length,
          slot0Host: slot0?.getAttribute('data-host-id'),
          slot1Host: slot1?.getAttribute('data-host-id'),
          slot1Disconnected: slot1?.getAttribute('data-host-disconnected'),
          noticeHidden: notice?.hidden ?? true,
          noticeText: text,
          btnText: btn?.textContent?.trim() || '',
        };
      });

      assert.equal(droppedState.slotCount, 2, '1x2 split layout MUST be preserved on involuntary drop');
      assert.equal(droppedState.slot0Host, 'local');
      assert.equal(droppedState.slot1Host, 'host-macmini');
      assert.equal(droppedState.slot1Disconnected, 'true');
      assert.equal(droppedState.noticeHidden, false, 'inline reconnect notice must be visible');
      assert.ok(droppedState.noticeText.includes('Mac Mini'), `unexpected notice text: ${droppedState.noticeText}`);
      assert.ok(!droppedState.noticeText.includes('·'), 'notice text must not contain U+00B7');
      assert.equal(droppedState.btnText, '重连 Mac Mini');

      // Click one-click reconnect button -> must post modelcat:connect-ssh-host with activateSidebar: false!
      await guestFrame.click('.term-slot[data-slot-index="1"] .term-host-disconnect-btn');

      const connectMsg = await page.evaluate(
        () =>
          new Promise<Record<string, unknown>>((resolve) => {
            const check = () => {
              const msgs = (window as unknown as { __parentMessages: Array<Record<string, unknown>> })
                .__parentMessages;
              const found = msgs.find((m) => m.type === 'modelcat:connect-ssh-host');
              if (found) resolve(found);
              else setTimeout(check, 20);
            };
            check();
          }),
      );
      assert.equal(connectMsg.hostId, 'host-macmini');
      assert.equal(connectMsg.activateSidebar, false);

      // Complete reconnect -> notice hides and 1x2 split remains intact!
      await page.evaluate((reqId) => {
        const send = (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest;
        send({
          type: 'modelcat:connect-ssh-host:result',
          requestId: reqId,
          hostId: 'host-macmini',
          ok: true,
        });
        send({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
          ],
        });
      }, connectMsg.requestId);

      await guestFrame.waitForFunction(
        () =>
          !document
            .querySelector('.term-slot[data-slot-index="1"]')
            ?.hasAttribute('data-host-disconnected'),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Item 2b: Explicit disconnect (disconnectReason: 'explicit') -> MUST dispose remote tab and collapse 1x2 split cleanly!
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            {
              id: 'host-macmini',
              label: 'Mac Mini',
              kind: 'ssh',
              sshTarget: 'macmini',
              connected: false,
              disconnectReason: 'explicit',
            },
          ],
        });
      });

      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 1,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const afterExplicit = await guestFrame.evaluate(() => ({
        tabCount: document.querySelectorAll('.term-tab').length,
        remainingHostId: document.querySelector('.term-tab')?.getAttribute('data-host-id'),
      }));
      assert.equal(afterExplicit.tabCount, 1);
      assert.equal(afterExplicit.remainingHostId, 'local');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('Item 5 & 6: Remote Quick Launch polish (proxy-status, compact badge, hidden full-launcher, no duplicate cancel) + IPv6 host labels & unclipped Info Bar colon', async (t) => {
    if (!browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        assert.fail(`Playwright required: ${skipReason}`);
      }
      t.skip(skipReason || 'playwright unavailable');
      return;
    }

    const context = await browser!.newContext({ viewport: { width: 1360, height: 840 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/terminal-harness.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/terminal-guest.html'));
      assert.ok(guestFrame, 'expected terminal guest iframe');

      await guestFrame.waitForFunction(
        () => Boolean((window as unknown as { __terminalReady?: boolean }).__terminalReady),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Enable terminalDefaultProxy so Item 5 tests proxy-status probing on remote AI launch!
      await guestFrame.evaluate(() => {
        (window as unknown as { modelcatTerminal: { setTerminalDefaultProxy: (v: boolean) => void } })
          .modelcatTerminal.setTerminalDefaultProxy(true);
      });

      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            {
              id: 'host-tailscale',
              label: 'creek@creek.taild7b423.ts.net',
              kind: 'ssh',
              sshTarget: 'creek@creek.taild7b423.ts.net',
              connected: true,
            },
            { id: 'host-ipv6-1', label: '[::1]:22', kind: 'ssh', sshTarget: '[::1]:22', connected: true },
            {
              id: 'host-ipv6-2',
              label: 'user@[2001:db8::1]:2222',
              kind: 'ssh',
              sshTarget: 'user@[2001:db8::1]:2222',
              connected: true,
            },
            {
              id: 'host-ipv6-3',
              label: '::ffff:192.0.2.1',
              kind: 'ssh',
              sshTarget: '::ffff:192.0.2.1',
              connected: true,
            },
            {
              id: 'host-long',
              label: 'Production GPU Cluster Super Long Hostname',
              kind: 'ssh',
              sshTarget: 'prod-gpu',
              connected: true,
            },
          ],
        });
      });

      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 6,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Item 6a: Verify IPv6 compact host badges stay intact!
      const badges = await guestFrame.evaluate(() =>
        Array.from(document.querySelectorAll('.term-tab')).map((el) => ({
          hostId: (el as HTMLElement).dataset.hostId,
          text: el.querySelector('.term-tab-host-badge')?.textContent?.trim(),
        })),
      );
      const badgeMap = Object.fromEntries(badges.map((b) => [b.hostId, b.text]));
      assert.equal(badgeMap['host-tailscale'], 'creek');
      assert.equal(badgeMap['host-ipv6-1'], '::1');
      assert.equal(badgeMap['host-ipv6-2'], '2001:db8::1');
      assert.equal(badgeMap['host-ipv6-3'], '::ffff:192.0.2.1');

      // Item 6b: Switch to super-long host tab and verify Info Bar colon `:` is OUTSIDE overflow:hidden & never clipped!
      await guestFrame.click('.term-tab[data-host-id="host-long"] .term-tab-main');
      await guestFrame.waitForFunction(
        () =>
          document.getElementById('term-info-host-badge')?.textContent?.trim() ===
          'Production GPU Cluster Super Long Hostname',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const colonGeometry = await guestFrame.evaluate(() => {
        const group = document.getElementById('term-info-host-group') as HTMLElement | null;
        const badge = document.getElementById('term-info-host-badge') as HTMLElement | null;
        const sep = group?.querySelector('.term-info-host-sep') as HTMLElement | null;
        const badgeRect = badge?.getBoundingClientRect();
        const sepRect = sep?.getBoundingClientRect();
        return {
          groupHidden: group?.hidden ?? true,
          badgeTruncated: Boolean(badge && badge.scrollWidth > badge.clientWidth),
          sepText: sep?.textContent,
          sepWidth: sepRect?.width ?? 0,
          sepLeft: sepRect?.left ?? 0,
          badgeRight: badgeRect?.right ?? 0,
          afterContent: badge ? getComputedStyle(badge, '::after').content : '',
        };
      });
      assert.equal(colonGeometry.groupHidden, false);
      assert.equal(colonGeometry.badgeTruncated, true, 'long host badge should truncate with ellipsis');
      assert.equal(colonGeometry.sepText, ':');
      assert.ok(colonGeometry.sepWidth > 0, 'sibling colon separator must have visible non-zero width');
      assert.ok(
        colonGeometry.sepLeft >= colonGeometry.badgeRight - 0.5,
        'colon separator must render cleanly outside the truncated badge box',
      );
      assert.ok(
        colonGeometry.afterContent === 'none' || colonGeometry.afterContent === '',
        '::after pseudo-element must be removed from truncated .term-info-host-badge',
      );

      // Item 5: Open Quick Launch and test Local vs Remote SSH host polish!
      await guestFrame.click('#term-quick-launch-btn');
      await guestFrame.waitForFunction(
        () => {
          const ql = document.getElementById('term-quick-launch');
          return Boolean(ql && !ql.hidden);
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // On Local: 完整启动器 button is visible.
      const localFullHidden = await guestFrame.evaluate(
        () => Boolean((document.getElementById('term-ql-open-launcher') as HTMLElement | null)?.hidden),
      );
      assert.equal(localFullHidden, false, 'full launcher link must stay visible when targeting Local');

      // Switch target host in Quick Launch to Tailscale SSH host (`creek@creek.taild7b423.ts.net`).
      await guestFrame.click('#term-ql-host-picker [data-host-id="host-tailscale"]');
      await guestFrame.waitForFunction(
        () => document.getElementById('term-ql-model-source')?.textContent?.trim() === 'creek',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const remoteQlUi = await guestFrame.evaluate(() => ({
        modelBadge: document.getElementById('term-ql-model-source')?.textContent?.trim(),
        fullLauncherHidden: Boolean(
          (document.getElementById('term-ql-open-launcher') as HTMLElement | null)?.hidden,
        ),
        redundantCancelExists: Boolean(document.getElementById('term-ql-rdir-cancel')),
      }));
      assert.equal(remoteQlUi.modelBadge, 'creek', 'remote model picker source badge must use compact host label');
      assert.equal(remoteQlUi.fullLauncherHidden, true, '完整启动器 link must be hidden when targeting SSH host');
      assert.equal(
        remoteQlUi.redundantCancelExists,
        false,
        'redundant bottom 取消 button inside remote dir picker must be removed',
      );

      // Open remote dir picker and confirm top-right × closes it cleanly.
      await guestFrame.click('#term-ql-choose-dir');
      await guestFrame.waitForFunction(
        () => {
          const el = document.getElementById('term-ql-remote-dir-picker');
          return Boolean(el && !el.hidden);
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('#term-ql-rdir-close');
      await guestFrame.waitForFunction(
        () => Boolean(document.getElementById('term-ql-remote-dir-picker')?.hidden),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Submit remote Quick Launch with terminalDefaultProxy=true -> must probe remote proxy-status and send proxy_enabled: true!
      await guestFrame.evaluate(() => {
        (window as unknown as { __apiCalls: unknown[] }).__apiCalls = [];
      });
      await guestFrame.click('#term-ql-submit');
      await guestFrame.waitForFunction(
        () => Boolean(document.getElementById('term-quick-launch')?.hidden),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const launchCalls = await guestFrame.evaluate(
        () =>
          (window as unknown as { __apiCalls: Array<{ method: string; path: string; body?: Record<string, unknown> }> })
            .__apiCalls,
      );
      assert.ok(
        launchCalls.some((c) => c.path === '/api/ssh-proxy/host-tailscale/api/terminal/proxy-status'),
        `expected remote proxy-status probe (got: ${JSON.stringify(launchCalls)})`,
      );
      const createCall = launchCalls.find(
        (c) => c.method === 'POST' && c.path === '/api/ssh-proxy/host-tailscale/api/terminal/sessions',
      );
      assert.ok(createCall, 'expected POST to remote /api/terminal/sessions');
      assert.equal(
        createCall.body?.proxy_enabled,
        true,
        'remote Quick Launch must honor terminalDefaultProxy when remote proxy is running',
      );

      // Test graceful fallback to 远端直连 when proxy_unavailable is returned on remote Quick Launch.
      await guestFrame.evaluate(() => {
        (window as unknown as { __apiCalls: unknown[] }).__apiCalls = [];
        (window as unknown as { __toasts: string[] }).__toasts = [];
        (window as unknown as { __failProxyCreateOnce: boolean }).__failProxyCreateOnce = true;
      });
      await guestFrame.click('#term-quick-launch-btn');
      await guestFrame.waitForFunction(
        () => !document.getElementById('term-quick-launch')?.hidden,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('#term-ql-submit');
      await guestFrame.waitForFunction(
        () => Boolean(document.getElementById('term-quick-launch')?.hidden),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const fallbackResult = await guestFrame.evaluate(() => ({
        posts: (window as unknown as { __apiCalls: Array<{ method: string; path: string; body?: Record<string, unknown> }> })
          .__apiCalls.filter(
            (c) => c.method === 'POST' && c.path === '/api/ssh-proxy/host-tailscale/api/terminal/sessions',
          ),
        toasts: (window as unknown as { __toasts: string[] }).__toasts,
      }));
      assert.equal(fallbackResult.posts.length, 2, 'must retry with proxy_enabled:false after proxy_unavailable');
      assert.equal(fallbackResult.posts[0].body?.proxy_enabled, true);
      assert.equal(fallbackResult.posts[1].body?.proxy_enabled, false);
      assert.ok(
        fallbackResult.toasts.some((msg) => msg.includes('远端直连')),
        `fallback toast must mention 远端直连 (got: ${JSON.stringify(fallbackResult.toasts)})`,
      );
      assert.ok(
        !fallbackResult.toasts.some((msg) => msg.includes('本机直连')),
        `remote fallback toast must NEVER mention 本机直连 (got: ${JSON.stringify(fallbackResult.toasts)})`,
      );

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });
});
