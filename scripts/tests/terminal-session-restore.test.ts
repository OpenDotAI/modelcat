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
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  addInitScript<A>(fn: (arg: A) => void, arg?: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  frames(): PlaywrightFrame[];
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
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
      // Try next package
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
      // Try next browser
    }
  }
  return { browserType: null, skipReason: 'no Playwright browser binary installed' };
}

function startHarnessServer(): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');

      if (urlObj.pathname === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, name: 'channel-node' }));
        return;
      }

      if (urlObj.pathname === '/' && urlObj.searchParams.get('embedded') === '1') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body><script>
          window.__guestReceived = [];
          window.addEventListener('message', (ev) => {
            if (ev.data && typeof ev.data === 'object') {
              window.__guestReceived.push(ev.data);
              if (ev.data.type === 'page') {
                window.parent.postMessage({ type: 'page-ready', page: ev.data.page }, '*');
              }
            }
          });
          window.parent.postMessage({ type: 'workspace-ready', initial: 'overview' }, '*');
        </script></body></html>`);
        return;
      }

      if (urlObj.pathname === '/harness.html') {
        const scenario = urlObj.searchParams.get('scenario') || 'default';
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;}</style></head>
<body>
<iframe id="guest" src="/guest.html?desktop=1&embedded=1&scenario=${encodeURIComponent(scenario)}"></iframe>
<script>
window.__parentMessages = [];
window.__connectBehavior = { 'host-creek': 'ok' };
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  window.__parentMessages.push(msg);
  if (msg.type === 'modelcat:connect-ssh-host' && msg.requestId) {
    const mode = window.__connectBehavior[msg.hostId] || 'ok';
    setTimeout(() => {
      if (mode === 'ok') {
        document.getElementById('guest').contentWindow.postMessage({
          type: 'modelcat:connect-ssh-host:result',
          requestId: msg.requestId,
          hostId: msg.hostId,
          ok: true,
        }, '*');
      } else {
        document.getElementById('guest').contentWindow.postMessage({
          type: 'modelcat:connect-ssh-host:result',
          requestId: msg.requestId,
          hostId: msg.hostId,
          ok: false,
          error: 'SSH 连接失败（主机离线）',
        }, '*');
      }
    }, 15);
  }
});
window.__sendToGuest = (msg) => {
  document.getElementById('guest').contentWindow.postMessage(msg, '*');
};
</script>
</body>
</html>`);
        return;
      }

      if (urlObj.pathname === '/guest.html') {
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
    const div = document.createElement('div');
    div.className = 'xterm';
    el.appendChild(div);
  }
  onData() { return { dispose() {} }; }
  onScroll() { return { dispose() {} }; }
  onTitleChange() { return { dispose() {} }; }
  attachCustomKeyEventHandler() {}
  registerLinkProvider() { return { dispose() {} }; }
  write(_data, cb) { if (cb) cb(); }
  clear() {}
  focus() {}
  scrollToBottom() {}
  dispose() {}
};
window.FitAddon = { FitAddon: class { fit() {} proposeDimensions() { return { cols: 100, rows: 30 }; } } };
window.WebSocket = class FakeWs {
  constructor() { this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 5); }
  send() {}
  close() { this.readyState = 3; }
};
window.modelcatVisuals = { setIcon() {} };
window.modelcatLauncher = {
  getQuickLaunchState() {
    return {
      activeTool: 'agy',
      toolLabel: 'Antigravity',
      projectDir: '/Users/dev/app',
      recentDirs: ['/Users/dev/app'],
      canPickDir: false,
      isRemote: false,
      hasUsableAccount: true,
      hasAnyToolAccount: true,
      launching: false,
      canLaunch: true,
      disabledReason: '',
      skipPermissions: false,
      skipPermissionsTitle: '',
      cliMissing: false,
      cliMissingText: '',
      cliInstallCommand: '',
      errorText: '',
      errorCode: '',
      errorEgressReason: '',
      selectedModel: '',
      selectedModelDisplay: '自动（使用 Antigravity 默认模型）',
      selectedModelBadge: '',
      selectedModelIsAuto: true,
      selectedModelStale: false,
      pickerAutoItem: { value: '', displayName: '自动（使用 Antigravity 默认模型）', sourceBadge: '', groupLabel: '', isAuto: true },
      pickerGroups: [],
    };
  },
  subscribeQuickLaunch() { return () => {}; },
  prepareQuickLaunch() {},
  setQuickLaunchTool() {},
  setQuickLaunchModel() {},
  setQuickLaunchProjectDir() {},
  setQuickLaunchSkipPermissions() {},
  launchQuick() { return Promise.resolve({ ok: true }); },
};
</script>
<script src="/terminal.js"></script>
<script>
window.__apiCalls = [];
window.__notifications = [];
window.__localSessions = [];
window.__remoteSessionsByHost = { 'host-creek': [] };
window.__nextSessionSeq = 1;
window.__failProxyOnce = false;
window.__failMissingCwd = '/Users/dev/deleted-dir';

const mockApi = async (url, body) => {
  window.__apiCalls.push({ method: body !== undefined ? 'POST' : 'GET', url, body });

  // Local list
  if (url === '/api/terminal/sessions' && body === undefined) {
    return { sessions: [...window.__localSessions] };
  }
  // Remote list
  const remoteListMatch = /^\\/api\\/ssh-proxy\\/([^/]+)\\/api\\/terminal\\/sessions$/.exec(url);
  if (remoteListMatch && body === undefined) {
    const hid = decodeURIComponent(remoteListMatch[1]);
    return { sessions: [...(window.__remoteSessionsByHost[hid] || [])] };
  }
  // Local create
  if (url === '/api/terminal/sessions' && body !== undefined) {
    if (window.__failProxyOnce && body.proxy_enabled === true) {
      window.__failProxyOnce = false;
      const err = new Error('固定出口未就绪');
      err.status = 503;
      err.code = 'proxy_unavailable';
      throw err;
    }
    if (body.cwd && body.cwd === window.__failMissingCwd) {
      const err = new Error('工作目录不存在：' + body.cwd);
      err.status = 400;
      throw err;
    }
    const created = {
      id: 'local-new-' + (window.__nextSessionSeq++),
      title: body.tool || 'shell',
      tool_kind: body.tool || 'shell',
      cwd: body.cwd || '/Users/dev',
      model_id: body.model_id ?? null,
      cross_pool_auto: Boolean(body.cross_pool_auto),
      pinned_canonical_id: body.pinned_canonical_id ?? null,
      skip_permissions: Boolean(body.skip_permissions),
      proxy_enabled: Boolean(body.proxy_enabled),
      status: 'running',
      agent_state: 'idle',
      cols: body.cols || 100,
      rows: body.rows || 30,
    };
    window.__localSessions.push(created);
    return created;
  }
  // Remote create
  if (remoteListMatch && body !== undefined) {
    const hid = decodeURIComponent(remoteListMatch[1]);
    const created = {
      id: 'remote-new-' + (window.__nextSessionSeq++),
      title: body.tool || 'shell',
      tool_kind: body.tool || 'shell',
      cwd: body.cwd || '/Users/creek',
      model_id: body.model_id ?? null,
      cross_pool_auto: Boolean(body.cross_pool_auto),
      pinned_canonical_id: body.pinned_canonical_id ?? null,
      skip_permissions: Boolean(body.skip_permissions),
      proxy_enabled: Boolean(body.proxy_enabled),
      status: 'running',
      agent_state: 'idle',
      cols: body.cols || 100,
      rows: body.rows || 30,
    };
    window.__remoteSessionsByHost[hid] = window.__remoteSessionsByHost[hid] || [];
    window.__remoteSessionsByHost[hid].push(created);
    return created;
  }
  // Remote Quick Launch metadata endpoints
  if (/^\\/api\\/ssh-proxy\\/[^/]+\\/api\\/launcher\\/terminals$/.test(url)) {
    return {
      cli_tools: {
        agy: { installed: true },
        codex: { installed: true },
        claude: { installed: true },
      },
      last_project_dir: '/Users/creek/project',
      recent_projects: ['/Users/creek/project'],
    };
  }
  if (/^\\/api\\/ssh-proxy\\/[^/]+\\/api\\/status$/.test(url)) {
    return {
      connections: [],
      available_models: [
        { id: 'gemini-2.5-pro', display_name: 'Gemini 2.5 Pro', source: 'creek' },
      ],
    };
  }
  if (/^\\/api\\/ssh-proxy\\/[^/]+\\/api\\/terminal\\/files/.test(url)) {
    return { dir: '/Users/creek', parent: '/Users', entries: [] };
  }
  if (url.includes('/ws-ticket')) {
    return { ticket: 'tok-test' };
  }
  if (url.includes('/proxy-status')) {
    return { available: false, running: false };
  }
  return {};
};
mockApi.delete = async (url) => {
  window.__apiCalls.push({ method: 'DELETE', url });
  const localDel = /^\\/api\\/terminal\\/sessions\\/([^/]+)$/.exec(url);
  if (localDel) {
    const id = decodeURIComponent(localDel[1]);
    window.__localSessions = window.__localSessions.filter((s) => s.id !== id);
    return { ok: true };
  }
  const remoteDel = /^\\/api\\/ssh-proxy\\/([^/]+)\\/api\\/terminal\\/sessions\\/([^/]+)$/.exec(url);
  if (remoteDel) {
    const hid = decodeURIComponent(remoteDel[1]);
    const sid = decodeURIComponent(remoteDel[2]);
    window.__remoteSessionsByHost[hid] = (window.__remoteSessionsByHost[hid] || []).filter((s) => s.id !== sid);
    return { ok: true };
  }
  return { ok: true };
};
mockApi.put = async (url, body) => {
  window.__apiCalls.push({ method: 'PUT', url, body });
  return { ok: true };
};

window.__mockApi = mockApi;
window.__toast = (msg) => {
  window.__notifications.push(String(msg));
};
</script>
</body>
</html>`);
        return;
      }

      const rel = urlObj.pathname === '/' ? 'vm.html' : urlObj.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, rel);
      if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

describe('terminal session restore, SSH startup auto-reconnect & remote QL copy (Playwright)', () => {
  const resolved = resolvePlaywrightBrowser();
  let browser: PlaywrightBrowser | null = null;
  let server: http.Server | null = null;
  let port = 0;

  before(async () => {
    if (!resolved.browserType) return;
    const srv = await startHarnessServer();
    server = srv.server;
    port = srv.port;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  });

  async function openTerminalHarness(context: PlaywrightBrowserContext): Promise<{
    page: PlaywrightPage;
    frame: PlaywrightFrame;
    errors: string[];
  }> {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
    const frame = page.frames().find((f) => f.url().includes('/guest.html'));
    assert.ok(frame, 'guest frame should be present');
    return { page, frame, errors };
  }

  it('auto-restores multi-tab + 1x2 split + custom names + mixed Local & Remote SSH snapshot with proxy/cwd fallback and live remote reuse', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      // Seed pre-existing layout v2 & custom session names in origin storage BEFORE initTerminal() boots in Phase 1.
      const seedPage = await context.newPage();
      await seedPage.goto(`http://127.0.0.1:${port}/guest.html?desktop=1&embedded=1`, { waitUntil: 'domcontentloaded' });
      await seedPage.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.layout.v1',
          JSON.stringify({
            version: 2,
            activeWorkspaceId: 'ws-1',
            workspaces: [
              {
                id: 'ws-1',
                customName: '联调工作区',
                layoutPreset: '1x2',
                slotSessionIds: ['local-agy-1', 'ssh:host-creek:remote-live-1'],
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [0.65, 0.35],
                rowWeights: [1],
              },
              {
                id: 'ws-2',
                layoutPreset: '1x1',
                slotSessionIds: ['local-shell-2'],
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [1],
                rowWeights: [1],
              },
              {
                id: 'ws-3',
                layoutPreset: '1x1',
                slotSessionIds: ['ssh:host-creek:remote-dead-2'],
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [1],
                rowWeights: [1],
              },
            ],
          }),
        );
        localStorage.setItem(
          'modelcat.terminal.sessionNames.v1',
          JSON.stringify({
            'local-agy-1': '前端助手',
            'ssh:host-creek:remote-live-1': '远端守护',
          }),
        );
      });
      await seedPage.close();

      // Phase 1: Populate a rich multi-workspace + split + custom-named + mixed Local/SSH workspace
      // and verify snapshot persistence into localStorage.
      const run1 = await openTerminalHarness(context);
      await run1.frame.evaluate(async () => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [
          {
            id: 'local-agy-1',
            title: 'agy',
            tool_kind: 'agy',
            cwd: '/Users/dev/frontend',
            model_id: 'cat/gemini-pro',
            cross_pool_auto: false,
            pinned_canonical_id: 'cat:acc1:gemini-pro',
            skip_permissions: true,
            proxy_enabled: true,
            status: 'running',
            agent_state: 'idle',
            cols: 100,
            rows: 30,
          },
          {
            id: 'local-shell-2',
            title: 'zsh',
            tool_kind: 'shell',
            cwd: '/Users/dev/deleted-dir',
            proxy_enabled: false,
            status: 'running',
            agent_state: 'idle',
            cols: 100,
            rows: 30,
          },
        ];
        w.__remoteSessionsByHost = {
          'host-creek': [
            {
              id: 'remote-live-1',
              title: 'agy',
              tool_kind: 'agy',
              cwd: '/Users/creek/api',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'working',
              cols: 100,
              rows: 30,
            },
            {
              id: 'remote-dead-2',
              title: 'codex',
              tool_kind: 'codex',
              cwd: '/Users/creek/worker',
              model_id: 'gpt-5-codex',
              skip_permissions: true,
              proxy_enabled: false,
              status: 'running',
              agent_state: 'idle',
              cols: 100,
              rows: 30,
            },
          ],
        };

        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string) => void;
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: true },
          ],
          'local',
        );
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await run1.frame.waitForFunction(() => {
        const raw = localStorage.getItem('modelcat.terminal.snapshot.v1');
        if (!raw) return false;
        const snap = JSON.parse(raw);
        return snap.workspaces?.length === 3 && snap.workspaces[0]?.slots?.[0]?.customName === '前端助手';
      }, undefined, { timeout: 5000 });

      // Wait a tick for persistLayout from our live state.
      const savedSnap = await run1.frame.evaluate(() =>
        JSON.parse(localStorage.getItem('modelcat.terminal.snapshot.v1') || 'null'),
      );
      assert.equal(savedSnap.version, 1);
      assert.equal(savedSnap.activeWorkspaceIndex, 0);
      assert.equal(savedSnap.workspaces.length, 3);
      assert.equal(savedSnap.workspaces[0].layoutPreset, '1x2');
      assert.equal(savedSnap.workspaces[0].customName, '联调工作区');
      assert.deepEqual(savedSnap.workspaces[0].colWeights, [0.65, 0.35]);
      assert.equal(savedSnap.workspaces[0].slots[0].toolKind, 'agy');
      assert.equal(savedSnap.workspaces[0].slots[0].modelId, 'cat/gemini-pro');
      assert.equal(savedSnap.workspaces[0].slots[0].pinnedCanonicalId, 'cat:acc1:gemini-pro');
      assert.equal(savedSnap.workspaces[0].slots[0].skipPermissions, true);
      assert.equal(savedSnap.workspaces[0].slots[0].proxyEnabled, true);
      assert.equal(savedSnap.workspaces[0].slots[1].sessionId, 'ssh:host-creek:remote-live-1');
      assert.equal(savedSnap.workspaces[0].slots[1].customName, '远端守护');
      await run1.page.close();

      // Phase 2: Simulate app restart in same BrowserContext (localStorage preserved!):
      // - Local backend returns []
      // - Remote host-creek starts disconnected, then connects via ensureHostConnected
      // - Remote host-creek still has `remote-live-1` alive, while `remote-dead-2` is gone
      // - Local proxy fails once (fallback to proxy_enabled: false)
      // - Local shell saved cwd `/Users/dev/deleted-dir` returns 400 (fallback to home dir cwd: undefined)
      const run2 = await openTerminalHarness(context);
      await run2.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__failProxyOnce = true;
        w.__remoteSessionsByHost = {
          'host-creek': [
            {
              id: 'remote-live-1',
              title: 'agy',
              tool_kind: 'agy',
              cwd: '/Users/creek/api',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'working',
              cols: 100,
              rows: 30,
            },
          ],
        };
        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string) => void;
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: false },
          ],
          'local',
        );
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await run2.frame.waitForFunction(() => {
        return document.querySelectorAll('#term-tab-list .term-tab').length === 3;
      }, undefined, { timeout: 6000 });

      const result = await run2.frame.evaluate(() => {
        const w = window as unknown as {
          __apiCalls: Array<{ method: string; url: string; body?: Record<string, unknown> }>;
          __notifications: string[];
        };
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('#term-tab-list .term-tab')).map((el) => ({
          active: el.dataset.active,
          multipane: el.dataset.multipane,
          title: el.querySelector('.term-tab-title')?.textContent?.trim() || '',
        }));
        const slotTitles = Array.from(document.querySelectorAll<HTMLElement>('#term-stage .term-slot-title')).map(
          (el) => el.textContent?.trim() || '',
        );
        const layout = JSON.parse(localStorage.getItem('modelcat.terminal.layout.v1') || 'null');
        const snap = JSON.parse(localStorage.getItem('modelcat.terminal.snapshot.v1') || 'null');
        return {
          tabs,
          slotTitles,
          layout,
          snap,
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
          notifications: w.__notifications,
        };
      });

      assert.equal(run2.errors.length, 0, `unexpected errors: ${run2.errors.join('; ')}`);
      assert.equal(result.tabs.length, 3);
      assert.equal(result.tabs[0].active, 'true');
      assert.equal(result.tabs[0].multipane, 'true');
      assert.equal(result.tabs[0].title, '联调工作区');

      // Custom session names preserved in 1x2 split slot headers!
      assert.ok(result.slotTitles[0].includes('前端助手'), `expected 前端助手 in slot 0, got: ${result.slotTitles[0]}`);
      assert.ok(result.slotTitles[1].includes('远端守护'), `expected 远端守护 in slot 1, got: ${result.slotTitles[1]}`);

      // Split weights preserved!
      assert.ok(Math.abs(result.layout.workspaces[0].colWeights[0] - 0.65) < 0.01);
      assert.ok(Math.abs(result.layout.workspaces[0].colWeights[1] - 0.35) < 0.01);

      // Local agy: 1st attempt with proxy_enabled: true -> 503 proxy_unavailable -> retried with proxy_enabled: false!
      const localAgyPosts = result.posts.filter(
        (p) => p.url === '/api/terminal/sessions' && p.body?.tool === 'agy',
      );
      assert.equal(localAgyPosts.length, 2);
      assert.equal(localAgyPosts[0].body?.proxy_enabled, true);
      assert.equal(localAgyPosts[0].body?.cwd, '/Users/dev/frontend');
      assert.equal(localAgyPosts[0].body?.model_id, 'cat/gemini-pro');
      assert.equal(localAgyPosts[0].body?.pinned_canonical_id, 'cat:acc1:gemini-pro');
      assert.equal(localAgyPosts[0].body?.skip_permissions, true);
      assert.equal(localAgyPosts[1].body?.proxy_enabled, false);

      // Local shell: 1st attempt with deleted cwd -> 400 -> retried with cwd: undefined!
      const localShellPosts = result.posts.filter(
        (p) => p.url === '/api/terminal/sessions' && p.body?.tool === 'shell',
      );
      assert.equal(localShellPosts.length, 2);
      assert.equal(localShellPosts[0].body?.cwd, '/Users/dev/deleted-dir');
      assert.equal(localShellPosts[1].body?.cwd, undefined);

      // Remote host-creek: live remote-live-1 REUSED (ZERO POST for agy!), dead remote-dead-2 recreated (1 POST for codex)!
      const remotePosts = result.posts.filter((p) => p.url === '/api/ssh-proxy/host-creek/api/terminal/sessions');
      assert.equal(remotePosts.length, 1);
      assert.equal(remotePosts[0].body?.tool, 'codex');
      assert.equal(remotePosts[0].body?.cwd, '/Users/creek/worker');
      assert.equal(remotePosts[0].body?.model_id, 'gpt-5-codex');
      assert.equal(remotePosts[0].body?.skip_permissions, true);
      assert.equal(result.layout.workspaces[0].slotSessionIds[1], 'ssh:host-creek:remote-live-1');

      // Toast summary shown and contains NO U+00B7 middle dot
      assert.ok(
        result.notifications.some((n) => n.includes('已自动恢复 4 个会话')),
        `expected restore toast, got: ${JSON.stringify(result.notifications)}`,
      );
      for (const n of result.notifications) {
        assert.ok(!n.includes('\u00b7'), `toast must not contain middle dot: ${n}`);
      }

      await run2.page.close();
    } finally {
      await context.close();
    }
  });

  it('restores missing local sessions and preserves 1x2 split when remote SSH already reconnected before Terminal is shown', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const seedPage = await context.newPage();
      await seedPage.goto(`http://127.0.0.1:${port}/guest.html?desktop=1&embedded=1`, { waitUntil: 'domcontentloaded' });
      await seedPage.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.snapshot.v1',
          JSON.stringify({
            version: 1,
            savedAt: Date.now(),
            activeWorkspaceIndex: 0,
            workspaces: [
              {
                customName: '混合双屏',
                layoutPreset: '1x2',
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [0.6, 0.4],
                rowWeights: [1],
                slots: [
                  {
                    sessionId: 'old-local-agy',
                    hostId: 'local',
                    toolKind: 'agy',
                    cwd: '/Users/dev/frontend',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '本机前段',
                  },
                  {
                    sessionId: 'ssh:host-creek:remote-already-live',
                    hostId: 'host-creek',
                    toolKind: 'agy',
                    cwd: '/Users/creek/api',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '远端服务',
                  },
                ],
              },
            ],
          }),
        );
      });
      await seedPage.close();

      const run = await openTerminalHarness(context);
      await run.frame.evaluate(async () => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__remoteSessionsByHost = {
          'host-creek': [
            {
              id: 'remote-already-live',
              title: 'agy',
              tool_kind: 'agy',
              cwd: '/Users/creek/api',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'working',
              cols: 100,
              rows: 30,
            },
          ],
        };
        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string) => void;
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        // Host already connected BEFORE user navigates to Terminal (configure runs while hidden!)
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: true },
          ],
          'local',
        );
        term.configure(w.__mockApi, w.__toast);
      });

      // Wait briefly so initial background sync populates the live remote session while page is still hidden
      await new Promise((r) => setTimeout(r, 150));

      // Now user clicks 终端 (onShow)!
      await run.frame.evaluate(() => {
        const term = (window as unknown as { modelcatTerminal: { onShow: () => void } }).modelcatTerminal;
        term.onShow();
      });

      await run.frame.waitForFunction(() => {
        const tab = document.querySelector<HTMLElement>('#term-tab-list .term-tab');
        const slots = document.querySelectorAll('#term-stage .term-slot');
        return Boolean(tab && tab.dataset.multipane === 'true' && slots.length === 2);
      }, undefined, { timeout: 5000 });

      const summary = await run.frame.evaluate(() => {
        const w = window as unknown as {
          __apiCalls: Array<{ method: string; url: string; body?: Record<string, unknown> }>;
        };
        const tabs = Array.from(document.querySelectorAll<HTMLElement>('#term-tab-list .term-tab'));
        const slot0Title = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="0"] .term-slot-title')?.textContent?.trim() || '';
        const slot1Title = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="1"] .term-slot-title')?.textContent?.trim() || '';
        return {
          tabCount: tabs.length,
          tabTitle: tabs[0]?.querySelector('.term-tab-title')?.textContent?.trim() || '',
          slotTitles: [slot0Title, slot1Title],
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
        };
      });

      assert.equal(run.errors.length, 0, `unexpected errors: ${run.errors.join('; ')}`);
      assert.equal(summary.tabCount, 1);
      assert.equal(summary.tabTitle, '混合双屏');
      assert.ok(summary.slotTitles[0].includes('本机前段'));
      assert.ok(summary.slotTitles[1].includes('远端服务'));
      // Only 1 session creation POST (for local agy); ZERO duplicate POST for remote-already-live!
      const sessionPosts = summary.posts.filter((p) => p.url.endsWith('/api/terminal/sessions'));
      assert.equal(sessionPosts.length, 1);
      assert.equal(sessionPosts[0].url, '/api/terminal/sessions');
      assert.equal(sessionPosts[0].body?.tool, 'agy');

      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('shows manual #term-empty-restore button when auto-restore fails on offline remote host and retries on click', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const run = await openTerminalHarness(context);
      await run.page.evaluate(() => {
        (window as unknown as { __connectBehavior: Record<string, string> }).__connectBehavior = {
          'host-creek': 'fail',
        };
      });

      await run.frame.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.snapshot.v1',
          JSON.stringify({
            version: 1,
            savedAt: Date.now(),
            activeWorkspaceIndex: 0,
            workspaces: [
              {
                layoutPreset: '1x1',
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [1],
                rowWeights: [1],
                slots: [
                  {
                    sessionId: 'ssh:host-creek:offline-1',
                    hostId: 'host-creek',
                    toolKind: 'agy',
                    cwd: '/Users/creek/proj',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                  },
                ],
              },
            ],
          }),
        );

        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__remoteSessionsByHost = { 'host-creek': [] };
        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string) => void;
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: false },
          ],
          'local',
        );
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      // Auto-restore fails because host-creek is offline -> #term-empty-restore becomes visible!
      await run.frame.waitForFunction(() => {
        const btn = document.getElementById('term-empty-restore') as HTMLButtonElement | null;
        return Boolean(btn && !btn.hidden && btn.textContent?.includes('恢复上次会话 (1)'));
      }, undefined, { timeout: 5000 });

      // Now bring host-creek online and click #term-empty-restore!
      await run.page.evaluate(() => {
        (window as unknown as { __connectBehavior: Record<string, string> }).__connectBehavior = {
          'host-creek': 'ok',
        };
      });
      await run.frame.click('#term-empty-restore');

      await run.frame.waitForFunction(() => {
        return document.querySelectorAll('#term-tab-list .term-tab').length === 1;
      }, undefined, { timeout: 5000 });

      assert.equal(run.errors.length, 0, `unexpected errors: ${run.errors.join('; ')}`);
      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('clears snapshot when user explicitly closes last tab so restart does NOT resurrect closed tabs', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const run1 = await openTerminalHarness(context);
      await run1.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [
          {
            id: 'local-only-1',
            title: 'zsh',
            tool_kind: 'shell',
            cwd: '/Users/dev/app',
            proxy_enabled: false,
            status: 'running',
            agent_state: 'idle',
            cols: 100,
            rows: 30,
          },
        ];
        const term = (window as unknown as {
          modelcatTerminal: {
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await run1.frame.waitForFunction(
        () => Boolean(localStorage.getItem('modelcat.terminal.snapshot.v1')),
        undefined,
        { timeout: 4000 },
      );

      // Explicitly close the last remaining tab!
      await run1.frame.click('#term-action-close');
      await run1.frame.waitForFunction(() => {
        const empty = document.getElementById('term-empty');
        return Boolean(empty && !empty.hidden);
      }, undefined, { timeout: 4000 });

      const snapAfterClose = await run1.frame.evaluate(() => ({
        snapshot: localStorage.getItem('modelcat.terminal.snapshot.v1'),
        restoreBtnHidden: (document.getElementById('term-empty-restore') as HTMLButtonElement | null)?.hidden,
      }));
      assert.equal(snapAfterClose.snapshot, null);
      assert.equal(snapAfterClose.restoreBtnHidden, true);
      await run1.page.close();

      // Restart with empty local backend -> must NOT resurrect anything!
      const run2 = await openTerminalHarness(context);
      await run2.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        const term = (window as unknown as {
          modelcatTerminal: {
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await new Promise((r) => setTimeout(r, 200));
      const run2State = await run2.frame.evaluate(() => {
        const w = window as unknown as { __apiCalls: Array<{ method: string; url: string }> };
        return {
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
          tabCount: document.querySelectorAll('#term-tab-list .term-tab').length,
          emptyHidden: document.getElementById('term-empty')?.hidden,
        };
      });
      assert.equal(run2State.posts.length, 0);
      assert.equal(run2State.tabCount, 0);
      assert.equal(run2State.emptyHidden, false);
      await run2.page.close();
    } finally {
      await context.close();
    }
  });

  it('ignores snapshots older than 7 days', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const run = await openTerminalHarness(context);
      await run.frame.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.snapshot.v1',
          JSON.stringify({
            version: 1,
            savedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
            activeWorkspaceIndex: 0,
            workspaces: [
              {
                layoutPreset: '1x1',
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [1],
                rowWeights: [1],
                slots: [
                  {
                    sessionId: 'old-local-1',
                    hostId: 'local',
                    toolKind: 'shell',
                    cwd: '/Users/dev',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                  },
                ],
              },
            ],
          }),
        );
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        const term = (window as unknown as {
          modelcatTerminal: {
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await new Promise((r) => setTimeout(r, 200));
      const state = await run.frame.evaluate(() => {
        const w = window as unknown as { __apiCalls: Array<{ method: string; url: string }> };
        return {
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
          tabCount: document.querySelectorAll('#term-tab-list .term-tab').length,
          restoreBtnHidden: (document.getElementById('term-empty-restore') as HTMLButtonElement | null)?.hidden,
        };
      });
      assert.equal(state.posts.length, 0);
      assert.equal(state.tabCount, 0);
      assert.equal(state.restoreBtnHidden, true);
      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('persists connected Desktop SSH hosts, auto-reconnects on startup, and forgets on explicit disconnect', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const origin = `http://127.0.0.1:${port}`;

      const mountDesktopShell = async (initialConnected: boolean) => {
        const page = await context.newPage();
        const errors: string[] = [];
        page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
        page.on('console', (msg) => {
          if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
        });

        await page.addInitScript(
          ({ baseOrigin, startConnected }: { baseOrigin: string; startConnected: boolean }) => {
            const state = {
              hosts: [
                {
                  id: 'host-macmini',
                  name: 'Mac Mini',
                  ssh_target: 'macmini',
                  ssh_port: 22,
                  remote_port: 19701,
                  connect_timeout_secs: 20,
                  has_saved_token: true,
                  connected: startConnected,
                  local_port: startConnected ? 29701 : null,
                  active_origin: startConnected ? baseOrigin : null,
                },
              ],
              activeHostId: null as string | null,
              invokes: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
            };
            (window as unknown as Record<string, unknown>).__sshMockState = state;

            const listPayload = () => {
              const active = state.hosts.find((h) => h.id === state.activeHostId) || null;
              return {
                hosts: state.hosts.map((h) => ({ ...h })),
                ssh_aliases: ['macmini'],
                active_host_id: state.activeHostId,
                connected: Boolean(active?.connected),
                error: null,
              };
            };

            (window as unknown as Record<string, unknown>).__TAURI__ = {
              core: {
                invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
                  state.invokes.push({ cmd, args });
                  switch (cmd) {
                    case 'appearance_get':
                      return { mode: 'system', effective: 'light' };
                    case 'download_dir_get':
                      return { path: '/tmp', is_default: true };
                    case 'external_editor_get':
                      return { selected: 'auto', candidates: [] };
                    case 'menu_bar_state_get':
                      return { enabled: true };
                    case 'native_terminal_capability':
                      return { supported: false, renderer: 'web', show_fps_hud: false };
                    case 'host_target_get':
                    case 'host_start_local':
                      return {
                        mode: 'local_host',
                        active_url: baseOrigin,
                        api_token: 'tok-local',
                        healthy: true,
                      };
                    case 'ssh_hosts_list':
                    case 'ssh_host_probe_all':
                      return listPayload();
                    case 'ssh_host_connect': {
                      const id = String(args.id || '');
                      const h = state.hosts.find((x) => x.id === id);
                      if (!h) throw new Error('unknown host');
                      h.connected = true;
                      h.local_port = 29701;
                      h.active_origin = baseOrigin;
                      if (args.activateSidebar !== false) {
                        state.activeHostId = h.id;
                      }
                      return {
                        host_id: h.id,
                        name: h.name,
                        ssh_target: h.ssh_target,
                        origin: baseOrigin,
                        token: 'tok-ssh',
                        remote_port: 19701,
                        local_port: 29701,
                      };
                    }
                    case 'ssh_host_disconnect': {
                      const id = String(args.id || '');
                      const h = state.hosts.find((x) => x.id === id);
                      if (h) {
                        h.connected = false;
                        h.local_port = null;
                        h.active_origin = null;
                      }
                      if (state.activeHostId === id) {
                        state.activeHostId = null;
                      }
                      return listPayload();
                    }
                    case 'ssh_host_select_local':
                      state.activeHostId = null;
                      return listPayload();
                    case 'ssh_host_cancel_connect':
                      return true;
                    case 'host_cat_relay_config_get':
                      return { configured: false };
                    case 'host_workspace_config_get':
                      return {};
                    case 'host_update_status_get':
                      return { current_version: '0.3.7', update_available: false };
                    default:
                      return {};
                  }
                },
              },
              event: {
                listen: async () => () => {},
              },
            };
          },
          { baseOrigin: origin, startConnected: initialConnected },
        );

        await page.goto(`${origin}/vm.html`, { waitUntil: 'load' });
        return { page, errors };
      };

      // Launch 1: host-macmini starts disconnected; user clicks host menu and connects it.
      const shell1 = await mountDesktopShell(false);
      await shell1.page.click('#sidebar-host-switcher');
      await shell1.page.click('[data-ssh-host-id="host-macmini"]');
      await shell1.page.waitForFunction(() => {
        const raw = localStorage.getItem('modelcat.ssh.autoconnect.v1');
        return Boolean(raw && JSON.parse(raw).includes('host-macmini'));
      }, undefined, { timeout: 5000 });
      assert.equal(shell1.errors.length, 0, `shell1 errors: ${shell1.errors.join('; ')}`);
      await shell1.page.close();

      // Launch 2: simulate desktop restart (host-macmini starts disconnected in backend,
      // but localStorage has modelcat.ssh.autoconnect.v1 = ["host-macmini"]).
      const shell2 = await mountDesktopShell(false);
      await shell2.page.waitForFunction(() => {
        const st = (window as unknown as {
          __sshMockState: {
            hosts: Array<{ id: string; connected: boolean }>;
            invokes: Array<{ cmd: string; args: Record<string, unknown> }>;
          };
        }).__sshMockState;
        return st.hosts[0]?.connected === true
          && st.invokes.some((i) => i.cmd === 'ssh_host_connect' && i.args.id === 'host-macmini' && i.args.activateSidebar === false);
      }, undefined, { timeout: 5000 });

      const autoConnectCalls = await shell2.page.evaluate(() => {
        const st = (window as unknown as {
          __sshMockState: { invokes: Array<{ cmd: string; args: Record<string, unknown> }> };
        }).__sshMockState;
        return st.invokes.filter((i) => i.cmd === 'ssh_host_connect');
      });
      assert.equal(autoConnectCalls.length, 1);
      assert.equal(autoConnectCalls[0].args.activateSidebar, false);

      // User explicitly disconnects host-macmini via sidebar host menu -> forgotten!
      await shell2.page.click('#sidebar-host-switcher');
      await shell2.page.click('[data-disconnect-ssh-host="host-macmini"]');
      await shell2.page.waitForFunction(() => {
        const raw = localStorage.getItem('modelcat.ssh.autoconnect.v1');
        return !raw || !JSON.parse(raw).includes('host-macmini');
      }, undefined, { timeout: 5000 });
      assert.equal(shell2.errors.length, 0, `shell2 errors: ${shell2.errors.join('; ')}`);
      await shell2.page.close();

      // Launch 3: simulate another restart after explicit disconnect -> must NOT auto-connect!
      const shell3 = await mountDesktopShell(false);
      await new Promise((r) => setTimeout(r, 250));
      const launch3Connects = await shell3.page.evaluate(() => {
        const st = (window as unknown as {
          __sshMockState: { invokes: Array<{ cmd: string; args: Record<string, unknown> }> };
        }).__sshMockState;
        return st.invokes.filter((i) => i.cmd === 'ssh_host_connect');
      });
      assert.equal(launch3Connects.length, 0);
      assert.equal(shell3.errors.length, 0, `shell3 errors: ${shell3.errors.join('; ')}`);
      await shell3.page.close();
    } finally {
      await context.close();
    }
  });

  it('unifies Remote Quick Launch auto-model label to match local Quick Launch wording', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const run = await openTerminalHarness(context);
      await run.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__remoteSessionsByHost = { 'host-creek': [] };
        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string) => void;
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: true },
          ],
          'host-creek',
        );
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      await run.frame.click('#term-empty-open-launcher');
      await run.frame.waitForFunction(() => {
        const el = document.getElementById('term-ql-model-name');
        return el?.textContent?.trim() === '自动（使用 Antigravity 默认模型）';
      }, undefined, { timeout: 5000 });

      // Open model picker and check auto item label too
      await run.frame.click('#term-ql-model-trigger');
      const agyPickerAuto = await run.frame.evaluate(() => {
        const autoEl = document.querySelector('#term-ql-model-results [data-auto="true"]');
        return autoEl?.textContent?.trim() || '';
      });
      assert.ok(agyPickerAuto.includes('自动（使用 Antigravity 默认模型）'), `got: ${agyPickerAuto}`);
      assert.ok(!agyPickerAuto.includes('自动选择（远端推荐）'));

      // Close picker & check Codex and Claude Code labels
      await run.frame.click('#term-ql-model-trigger');
      await run.frame.click('#term-ql-tools [data-ql-tool="codex"]');
      const codexLabel = await run.frame.evaluate(
        () => document.getElementById('term-ql-model-name')?.textContent?.trim() || '',
      );
      assert.equal(codexLabel, '自动（使用 Codex 默认模型）');

      await run.frame.click('#term-ql-tools [data-ql-tool="claude"]');
      const claudeLabel = await run.frame.evaluate(
        () => document.getElementById('term-ql-model-name')?.textContent?.trim() || '',
      );
      assert.equal(claudeLabel, '自动（使用 Claude Code 默认模型）');

      assert.equal(run.errors.length, 0, `unexpected errors: ${run.errors.join('; ')}`);
      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('defers auto-restore on embedded cold boot until authoritative modelcat:hosts-updated (hostsLoaded: true) arrives', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const seedPage = await context.newPage();
      await seedPage.goto(`http://127.0.0.1:${port}/guest.html?desktop=1&embedded=1`, { waitUntil: 'domcontentloaded' });
      await seedPage.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.snapshot.v1',
          JSON.stringify({
            version: 1,
            savedAt: Date.now(),
            activeWorkspaceIndex: 0,
            workspaces: [
              {
                customName: '冷启动双屏',
                layoutPreset: '1x2',
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [0.55, 0.45],
                rowWeights: [1],
                slots: [
                  {
                    sessionId: 'cold-local-agy',
                    hostId: 'local',
                    toolKind: 'agy',
                    cwd: '/Users/dev/app',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '本机冷启',
                  },
                  {
                    sessionId: 'ssh:host-creek:cold-remote-live',
                    hostId: 'host-creek',
                    toolKind: 'codex',
                    cwd: '/Users/creek/svc',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '远端冷启',
                  },
                ],
              },
            ],
          }),
        );
      });
      await seedPage.close();

      const run = await openTerminalHarness(context);
      await run.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__remoteSessionsByHost = {
          'host-creek': [
            {
              id: 'cold-remote-live',
              title: 'codex',
              tool_kind: 'codex',
              cwd: '/Users/creek/svc',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'idle',
              cols: 100,
              rows: 30,
            },
          ],
        };
        const term = (window as unknown as {
          modelcatTerminal: {
            configure: (api: unknown, toast: unknown) => void;
            onShow: () => void;
          };
        }).modelcatTerminal;
        term.configure(w.__mockApi, w.__toast);
        term.onShow();
      });

      // Desktop sends an initial non-authoritative hosts-updated before ssh_hosts_list resolves.
      await run.page.evaluate(() => {
        (window as unknown as { __sendToGuest: (msg: unknown) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          hosts: [{ id: 'local', label: '本机', kind: 'local', connected: true }],
          activeHostId: 'local',
          hostsLoaded: false,
        });
      });

      await new Promise((r) => setTimeout(r, 180));

      const beforeAuthoritative = await run.frame.evaluate(() => {
        const w = window as unknown as { __apiCalls: Array<{ method: string; url: string }> };
        const snap = JSON.parse(localStorage.getItem('modelcat.terminal.snapshot.v1') || 'null');
        return {
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
          tabCount: document.querySelectorAll('#term-tab-list .term-tab').length,
          snapSlotCount: snap?.workspaces?.[0]?.slots?.filter(Boolean).length ?? 0,
        };
      });
      assert.equal(beforeAuthoritative.posts.length, 0, 'should defer auto-restore until authoritative roster arrives');
      assert.equal(beforeAuthoritative.tabCount, 0);
      assert.equal(beforeAuthoritative.snapSlotCount, 2, 'must not clobber SSH specs while waiting for roster');

      // Now Desktop finishes refreshSshHosts() and sends hostsLoaded: true with host-creek!
      await run.page.evaluate(() => {
        (window as unknown as { __sendToGuest: (msg: unknown) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-creek', label: 'Creek', kind: 'ssh', sshTarget: 'creek', connected: false },
          ],
          activeHostId: 'local',
          hostsLoaded: true,
        });
      });

      await run.frame.waitForFunction(() => {
        const tab = document.querySelector<HTMLElement>('#term-tab-list .term-tab');
        const slots = document.querySelectorAll('#term-stage .term-slot');
        return Boolean(tab && tab.dataset.multipane === 'true' && slots.length === 2);
      }, undefined, { timeout: 5000 });

      const afterAuthoritative = await run.frame.evaluate(() => {
        const w = window as unknown as { __apiCalls: Array<{ method: string; url: string; body?: Record<string, unknown> }> };
        const slot0 = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="0"] .term-slot-title')?.textContent?.trim() || '';
        const slot1 = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="1"] .term-slot-title')?.textContent?.trim() || '';
        return {
          slotTitles: [slot0, slot1],
          posts: w.__apiCalls.filter((c) => c.method === 'POST'),
        };
      });
      assert.equal(run.errors.length, 0, `unexpected errors: ${run.errors.join('; ')}`);
      assert.ok(afterAuthoritative.slotTitles[0].includes('本机冷启'));
      assert.ok(afterAuthoritative.slotTitles[1].includes('远端冷启'));
      // 1 local POST (agy), 0 remote POST (live remote session reused!)
      const sessionPosts = afterAuthoritative.posts.filter((p) => p.url.endsWith('/api/terminal/sessions'));
      assert.equal(sessionPosts.length, 1);
      assert.equal(sessionPosts[0].url, '/api/terminal/sessions');
      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('protects and reconciles remote-only multi-host snapshot when Host A reconnects before Host B and before Terminal is shown', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    try {
      const seedPage = await context.newPage();
      await seedPage.goto(`http://127.0.0.1:${port}/guest.html?desktop=1&embedded=1`, { waitUntil: 'domcontentloaded' });
      await seedPage.evaluate(() => {
        localStorage.setItem(
          'modelcat.terminal.snapshot.v1',
          JSON.stringify({
            version: 1,
            savedAt: Date.now(),
            activeWorkspaceIndex: 0,
            workspaces: [
              {
                customName: '双远端集群',
                layoutPreset: '1x2',
                focusedSlotIndex: 0,
                zoomedSlotIndex: null,
                collapsedSlots: [],
                colWeights: [0.5, 0.5],
                rowWeights: [1],
                slots: [
                  {
                    sessionId: 'ssh:host-a:remote-a-1',
                    hostId: 'host-a',
                    toolKind: 'agy',
                    cwd: '/srv/a',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '节点A',
                  },
                  {
                    sessionId: 'ssh:host-b:remote-b-1',
                    hostId: 'host-b',
                    toolKind: 'codex',
                    cwd: '/srv/b',
                    modelId: null,
                    crossPoolAuto: false,
                    pinnedCanonicalId: null,
                    skipPermissions: false,
                    proxyEnabled: false,
                    customName: '节点B',
                  },
                ],
              },
            ],
          }),
        );
      });
      await seedPage.close();

      const run = await openTerminalHarness(context);
      await run.page.evaluate(() => {
        (window as unknown as { __connectBehavior: Record<string, string> }).__connectBehavior = {
          'host-a': 'ok',
          'host-b': 'ok',
        };
      });

      await run.frame.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        w.__localSessions = [];
        w.__remoteSessionsByHost = {
          'host-a': [
            {
              id: 'remote-a-1',
              title: 'agy',
              tool_kind: 'agy',
              cwd: '/srv/a',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'idle',
              cols: 100,
              rows: 30,
            },
          ],
          'host-b': [
            {
              id: 'remote-b-1',
              title: 'codex',
              tool_kind: 'codex',
              cwd: '/srv/b',
              proxy_enabled: false,
              status: 'running',
              agent_state: 'working',
              cols: 100,
              rows: 30,
            },
          ],
        };
        const term = (window as unknown as {
          modelcatTerminal: {
            setHostsRoster: (hosts: unknown[], active?: string, loaded?: boolean) => void;
            configure: (api: unknown, toast: unknown) => void;
          };
        }).modelcatTerminal;
        // Host A connected first while Host B is still disconnected and Terminal is hidden!
        term.setHostsRoster(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-a', label: 'Host A', kind: 'ssh', sshTarget: 'host-a', connected: true },
            { id: 'host-b', label: 'Host B', kind: 'ssh', sshTarget: 'host-b', connected: false },
          ],
          'local',
          true,
        );
        term.configure(w.__mockApi, w.__toast);
      });

      // Wait for hidden background sync of Host A to complete and verify snapshot was NOT clobbered!
      await new Promise((r) => setTimeout(r, 180));
      const snapWhileHidden = await run.frame.evaluate(() =>
        JSON.parse(localStorage.getItem('modelcat.terminal.snapshot.v1') || 'null'),
      );
      assert.equal(snapWhileHidden?.workspaces?.length, 1);
      assert.equal(snapWhileHidden?.workspaces?.[0]?.layoutPreset, '1x2');
      assert.equal(snapWhileHidden?.workspaces?.[0]?.slots?.[1]?.hostId, 'host-b');

      // Now open Terminal -> should reconcile Host B and restore 1x2 split reusing BOTH live sessions!
      await run.frame.evaluate(() => {
        (window as unknown as { modelcatTerminal: { onShow: () => void } }).modelcatTerminal.onShow();
      });

      await run.frame.waitForFunction(() => {
        const tab = document.querySelector<HTMLElement>('#term-tab-list .term-tab');
        const slots = document.querySelectorAll('#term-stage .term-slot');
        return Boolean(tab && tab.dataset.multipane === 'true' && slots.length === 2);
      }, undefined, { timeout: 5000 });

      const summary = await run.frame.evaluate(() => {
        const w = window as unknown as { __apiCalls: Array<{ method: string; url: string }> };
        const tabTitle = document.querySelector<HTMLElement>('#term-tab-list .term-tab .term-tab-title')?.textContent?.trim() || '';
        const slot0 = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="0"] .term-slot-title')?.textContent?.trim() || '';
        const slot1 = document.querySelector<HTMLElement>('#term-stage .term-slot[data-slot-index="1"] .term-slot-title')?.textContent?.trim() || '';
        return {
          tabTitle,
          slotTitles: [slot0, slot1],
          sessionPosts: w.__apiCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/api/terminal/sessions')),
        };
      });
      assert.equal(run.errors.length, 0, `unexpected errors: ${run.errors.join('; ')}`);
      assert.equal(summary.tabTitle, '双远端集群');
      assert.ok(summary.slotTitles[0].includes('节点A'));
      assert.ok(summary.slotTitles[1].includes('节点B'));
      assert.equal(summary.sessionPosts.length, 0, 'both live remote sessions should be reused without duplicate POSTs');
      await run.page.close();
    } finally {
      await context.close();
    }
  });

  it('ignores stale in-flight ssh_hosts_list returning connected: true while disconnectSshHost is in flight', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    try {
      const origin = `http://127.0.0.1:${port}`;
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      await page.addInitScript(({ baseOrigin }: { baseOrigin: string }) => {
        localStorage.setItem('modelcat.ssh.autoconnect.v1', JSON.stringify(['host-macmini']));
        const state = {
          hosts: [
            {
              id: 'host-macmini',
              name: 'Mac Mini',
              ssh_target: 'macmini',
              ssh_port: 22,
              remote_port: 19701,
              connect_timeout_secs: 20,
              has_saved_token: true,
              connected: true,
              local_port: 29701 as number | null,
              active_origin: baseOrigin as string | null,
            },
          ],
          activeHostId: null as string | null,
          invokes: [] as Array<{ cmd: string; args: Record<string, unknown> }>,
          deferNextList: false,
          deferNextDisconnect: false,
          releaseStaleList: null as null | (() => void),
          releaseDisconnect: null as null | (() => void),
        };
        (window as unknown as Record<string, unknown>).__raceState = state;

        const listPayload = (connectedOverride?: boolean) => ({
          hosts: state.hosts.map((h) => ({
            ...h,
            ...(connectedOverride !== undefined ? { connected: connectedOverride } : {}),
          })),
          ssh_aliases: ['macmini'],
          active_host_id: state.activeHostId,
          connected: false,
          error: null,
        });

        (window as unknown as Record<string, unknown>).__TAURI__ = {
          core: {
            invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
              state.invokes.push({ cmd, args });
              switch (cmd) {
                case 'appearance_get':
                  return { mode: 'system', effective: 'light' };
                case 'download_dir_get':
                  return { path: '/tmp', is_default: true };
                case 'external_editor_get':
                  return { selected: 'auto', candidates: [] };
                case 'menu_bar_state_get':
                  return { enabled: true };
                case 'native_terminal_capability':
                  return { supported: false, renderer: 'web', show_fps_hud: false };
                case 'host_target_get':
                case 'host_start_local':
                  return { mode: 'local_host', active_url: baseOrigin, api_token: 'tok-local', healthy: true };
                case 'ssh_hosts_list':
                case 'ssh_host_probe_all': {
                  if (state.deferNextList) {
                    state.deferNextList = false;
                    const stalePayload = listPayload(true);
                    return await new Promise((resolve) => {
                      state.releaseStaleList = () => resolve(stalePayload);
                    });
                  }
                  return listPayload();
                }
                case 'ssh_host_disconnect': {
                  const id = String(args.id || '');
                  const finish = () => {
                    const h = state.hosts.find((x) => x.id === id);
                    if (h) {
                      h.connected = false;
                      h.local_port = null;
                      h.active_origin = null;
                    }
                    return listPayload();
                  };
                  if (state.deferNextDisconnect) {
                    state.deferNextDisconnect = false;
                    return await new Promise((resolve) => {
                      state.releaseDisconnect = () => resolve(finish());
                    });
                  }
                  return finish();
                }
                case 'ssh_host_connect':
                  return {
                    host_id: 'host-macmini',
                    name: 'Mac Mini',
                    ssh_target: 'macmini',
                    origin: baseOrigin,
                    token: 'tok-ssh',
                    remote_port: 19701,
                    local_port: 29701,
                  };
                case 'host_cat_relay_config_get':
                  return { configured: false };
                case 'host_workspace_config_get':
                  return {};
                case 'host_update_status_get':
                  return { current_version: '0.3.7', update_available: false };
                default:
                  return {};
              }
            },
          },
          event: { listen: async () => () => {} },
        };
      }, { baseOrigin: origin });

      await page.goto(`${origin}/vm.html`, { waitUntil: 'load' });
      await page.waitForFunction(() => {
        const st = (window as unknown as { __raceState: { invokes: Array<{ cmd: string }> } }).__raceState;
        return st.invokes.some((i) => i.cmd === 'ssh_hosts_list');
      }, undefined, { timeout: 5000 });

      // Arm stale ssh_hosts_list AND deferred disconnect, then open menu (triggers refreshSshHosts)
      // and click Disconnect so both are in flight concurrently!
      await page.evaluate(() => {
        const st = (window as unknown as {
          __raceState: { deferNextList: boolean; deferNextDisconnect: boolean };
        }).__raceState;
        st.deferNextList = true;
        st.deferNextDisconnect = true;
      });
      await page.click('#sidebar-host-switcher');
      await page.click('[data-disconnect-ssh-host="host-macmini"]');

      await page.waitForFunction(() => {
        const st = (window as unknown as {
          __raceState: { releaseStaleList: unknown; releaseDisconnect: unknown };
        }).__raceState;
        return Boolean(st.releaseStaleList && st.releaseDisconnect);
      }, undefined, { timeout: 5000 });

      // Resolve the STALE connected:true list FIRST while disconnect is still in flight!
      await page.evaluate(() => {
        const st = (window as unknown as { __raceState: { releaseStaleList: (() => void) | null } }).__raceState;
        st.releaseStaleList?.();
      });
      await new Promise((r) => setTimeout(r, 80));

      // Now resolve disconnect!
      await page.evaluate(() => {
        const st = (window as unknown as { __raceState: { releaseDisconnect: (() => void) | null } }).__raceState;
        st.releaseDisconnect?.();
      });
      await new Promise((r) => setTimeout(r, 150));

      const afterRace = await page.evaluate(() => {
        const st = (window as unknown as {
          __raceState: { invokes: Array<{ cmd: string; args: Record<string, unknown> }> };
        }).__raceState;
        const autoConnect = JSON.parse(localStorage.getItem('modelcat.ssh.autoconnect.v1') || '[]');
        return {
          autoConnect,
          connectCalls: st.invokes.filter((i) => i.cmd === 'ssh_host_connect'),
          disconnectCalls: st.invokes.filter((i) => i.cmd === 'ssh_host_disconnect' && i.args.id === 'host-macmini'),
        };
      });

      assert.equal(errors.length, 0, `unexpected errors: ${errors.join('; ')}`);
      assert.equal(afterRace.disconnectCalls.length, 1);
      assert.equal(afterRace.connectCalls.length, 0, 'stale list must never trigger auto-reconnect after explicit disconnect');
      assert.ok(
        !afterRace.autoConnect.includes('host-macmini'),
        `stale list must not re-add host-macmini to autoconnect: ${JSON.stringify(afterRace.autoConnect)}`,
      );
      await page.close();
    } finally {
      await context.close();
    }
  });
});
