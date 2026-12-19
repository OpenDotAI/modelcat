import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

interface PlaywrightClock {
  install(options?: { time?: number | string | Date }): Promise<void>;
  pauseAt(time: number | string | Date): Promise<void>;
  runFor(ticks: number | string): Promise<void>;
}

interface PlaywrightFrame {
  url(): string;
  waitForSelector(selector: string, options?: { timeout?: number }): Promise<unknown>;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
}

interface PlaywrightConsoleMessage {
  type(): string;
  text(): string;
}

interface PlaywrightResponse {
  status(): number;
  url(): string;
}

interface PlaywrightPage {
  clock: PlaywrightClock;
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
  frames(): PlaywrightFrame[];
  on(event: 'console', listener: (msg: PlaywrightConsoleMessage) => void): void;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  on(event: 'response', listener: (res: PlaywrightResponse) => void): void;
  on(event: 'popup', listener: (popup: PlaywrightPage) => void): void;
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

interface DesktopUiSnapshot {
  guestVisible: boolean;
  guestCssVisibility: string;
  guestInert: boolean;
  guestSrc: string;
  reconnectHidden: boolean;
  reconnectText: string;
  reconnectRetryDisabled: boolean;
  reconnectLocalDisabled: boolean;
  switcherMode: string;
  switcherState: string;
  switcherLabel: string;
  switcherDisabled: boolean;
  dockingState: string;
  dockingHidden: boolean;
  sshHostsListCalls: number;
  sshConnectCalls: number;
  externalOpenUrls: string[];
  disconnectPending: boolean;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../apps/seller/web');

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
      // Try next resolution path.
    }
  }

  if (!pw) {
    return {
      browserType: null,
      skipReason: 'playwright module not installed (set NODE_PATH or PLAYWRIGHT_MODULE_PATH to run browser tests)',
    };
  }

  const preferred = (process.env.PLAYWRIGHT_BROWSER || '').trim().toLowerCase();
  const order: Array<PlaywrightBrowserType | undefined> =
    preferred === 'chromium'
      ? [pw.chromium, pw.webkit, pw.firefox]
      : preferred === 'firefox'
        ? [pw.firefox, pw.webkit, pw.chromium]
        : [pw.webkit, pw.chromium, pw.firefox];

  for (const candidate of order) {
    if (!candidate) continue;
    try {
      const execPath = candidate.executablePath();
      if (execPath && fs.existsSync(execPath)) {
        return { browserType: candidate, skipReason: null };
      }
    } catch {
      // Try next browser engine.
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
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function createDesktopShellServer(): http.Server {
  return http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    const relPath = pathname === '/' ? 'vm.html' : pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(WEB_DIR, relPath);
    if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== WEB_DIR) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

function createMockGuestServer(
  autoReady: boolean,
  markerId: string,
  onDocumentRequest?: (url: string) => void,
): http.Server {
  return http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const pathname = new URL(rawUrl, 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    onDocumentRequest?.(rawUrl);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>${markerId}</title>
<body>
<div id="${markerId}">${markerId}</div>
<script>
window.__guestToken = '';
window.__guestSearch = location.search;
(function () {
  var frag = new URLSearchParams(location.hash.slice(1));
  if (frag.has('token')) {
    window.__guestToken = frag.get('token') || '';
    history.replaceState(null, '', location.pathname + location.search);
  }
})();
window.__receivedHostMessages = [];
window.addEventListener('message', function (ev) {
  window.__receivedHostMessages.push(ev.data);
});
window.__sendWorkspaceReady = function (pageOverride) {
  var page = pageOverride || new URLSearchParams(location.search).get('page') || 'overview';
  window.parent.postMessage({ type: 'workspace-ready', page: page }, '*');
};
${autoReady ? 'window.__sendWorkspaceReady();' : '// Held until test explicitly releases workspace-ready.'}
</script>
</body>
</html>`);
  });
}

interface Harness {
  page: PlaywrightPage;
  context: PlaywrightBrowserContext;
  consoleErrors: string[];
  pageErrors: string[];
  httpErrors: string[];
  popupUrls: string[];
  sshDocumentRequests: string[];
  snapshot(): Promise<DesktopUiSnapshot>;
  connectMacMini(): Promise<PlaywrightFrame>;
  releaseSshWorkspaceReady(frame: PlaywrightFrame): Promise<void>;
  setSshListState(state: { connected: boolean; active_host_id: string | null; error: string | null }): Promise<void>;
  setNextSshToken(token: string): Promise<void>;
  setHoldDisconnect(hold: boolean): Promise<void>;
  resolveDisconnect(): Promise<void>;
  assertNoErrors(): void;
  cleanup(): Promise<void>;
}

const resolved = resolvePlaywrightBrowserType();

describe('desktop shell SSH guest weak-network & race guards (Playwright)', () => {
  let browser: PlaywrightBrowser | null = null;
  let shellServer: http.Server | null = null;
  let localGuestServer: http.Server | null = null;
  let sshGuestServer: http.Server | null = null;
  let shellOrigin = '';
  let localGuestPort = 0;
  let sshGuestPort = 0;
  let activeSshDocumentRequests: string[] = [];

  before(async () => {
    if (!resolved.browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 set, but ${resolved.skipReason}`);
      }
      return;
    }

    shellServer = createDesktopShellServer();
    localGuestServer = createMockGuestServer(true, 'local-guest-marker');
    sshGuestServer = createMockGuestServer(false, 'ssh-guest-marker', (reqUrl) => {
      activeSshDocumentRequests.push(reqUrl);
    });

    const [shellPort, localPort, sshPort] = await Promise.all([
      listenServer(shellServer),
      listenServer(localGuestServer),
      listenServer(sshGuestServer),
    ]);

    shellOrigin = `http://127.0.0.1:${shellPort}`;
    localGuestPort = localPort;
    sshGuestPort = sshPort;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await Promise.all([
      closeServer(shellServer),
      closeServer(localGuestServer),
      closeServer(sshGuestServer),
    ]);
  });

  async function createHarness(): Promise<Harness> {
    assert.ok(browser, 'browser must be initialized');
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    const popupUrls: string[] = [];
    const sshDocumentRequests: string[] = [];
    activeSshDocumentRequests = sshDocumentRequests;

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        httpErrors.push(`${res.status()} ${res.url()}`);
      }
    });
    page.on('popup', (popup) => {
      popupUrls.push(popup.frames()[0]?.url() || 'popup');
      void popup.close();
    });

    const localOrigin = `http://127.0.0.1:${localGuestPort}`;
    const sshOrigin = `http://127.0.0.1:${sshGuestPort}`;

    await page.addInitScript(
      (cfg: { localOrigin: string; localPort: number; sshOrigin: string; sshPort: number }) => {
        if (window.self !== window.top) return;

        const hostDef = {
          id: 'host-macmini',
          name: 'Mac mini',
          ssh_target: 'macmini',
          ssh_port: 22,
          remote_port: 19701,
          has_saved_token: true,
          last_connected_at: null,
        };

        const mock = {
          sshConnected: false,
          sshActiveHostId: null as string | null,
          sshListError: null as string | null,
          sshToken: 'ssh-test-token',
          sshHostsListCalls: 0,
          sshConnectCalls: 0,
          externalOpenUrls: [] as string[],
          holdDisconnect: false,
          disconnectPending: false,
          resolveDisconnectFn: null as (() => void) | null,
        };

        window.open = ((url?: string | URL) => {
          mock.externalOpenUrls.push(String(url ?? ''));
          return null;
        }) as typeof window.open;

        function buildSshList() {
          return {
            hosts: [
              {
                ...hostDef,
                connected: mock.sshConnected,
                local_port: mock.sshConnected ? cfg.sshPort : null,
                active_origin: mock.sshConnected ? cfg.sshOrigin : null,
              },
            ],
            active_host_id: mock.sshActiveHostId,
            active_origin: mock.sshConnected ? cfg.sshOrigin : null,
            connected: mock.sshConnected,
            error: mock.sshListError,
            ssh_aliases: ['macmini'],
          };
        }

        function localTargetView() {
          return {
            mode: 'local_host',
            active_url: cfg.localOrigin,
            token: 'local-test-token',
            bind: `127.0.0.1:${cfg.localPort}`,
            healthy: true,
          };
        }

        (window as unknown as Record<string, unknown>).__TEST_TAURI__ = mock;
        (window as unknown as Record<string, unknown>).__TAURI__ = {
          event: {
            listen: async () => () => {},
          },
          core: {
            invoke: async (cmd: string, args?: Record<string, unknown>) => {
              switch (cmd) {
                case 'desktop_appearance':
                  return 'light';
                case 'desktop_menu_bar':
                  return { enabled: true, supported: true };
                case 'host_open_external_url':
                  mock.externalOpenUrls.push(String(args?.url ?? ''));
                  return null;
                case 'host_target_get':
                case 'host_start_local':
                  return localTargetView();
                case 'ssh_hosts_list':
                  mock.sshHostsListCalls += 1;
                  return buildSshList();
                case 'ssh_host_connect':
                  mock.sshConnectCalls += 1;
                  mock.sshConnected = true;
                  mock.sshActiveHostId = hostDef.id;
                  mock.sshListError = null;
                  return {
                    host_id: hostDef.id,
                    name: hostDef.name,
                    ssh_target: hostDef.ssh_target,
                    origin: cfg.sshOrigin,
                    token: mock.sshToken,
                    remote_port: 19701,
                    local_port: cfg.sshPort,
                  };
                case 'ssh_host_disconnect':
                  if (mock.holdDisconnect) {
                    mock.disconnectPending = true;
                    return new Promise((resolve) => {
                      mock.resolveDisconnectFn = () => {
                        mock.sshConnected = false;
                        mock.sshActiveHostId = null;
                        mock.sshListError = null;
                        mock.disconnectPending = false;
                        mock.resolveDisconnectFn = null;
                        resolve(buildSshList());
                      };
                    });
                  }
                  mock.sshConnected = false;
                  mock.sshActiveHostId = null;
                  mock.sshListError = null;
                  return buildSshList();
                case 'host_update_check':
                  return {
                    current_version: '0.2.2',
                    latest_version: '0.2.2',
                    update_available: false,
                    can_apply: false,
                    platform_supported: true,
                  };
                case 'host_cat_relay_config_get':
                  return { has_api_key: false, ready: false, bound: false };
                case 'host_cat_account_summary':
                  return { configured: false, bound: false };
                case 'host_cat_relay_profile':
                  return { ok: false, error_code: 'not_configured', singbox_ready: false };
                case 'host_terminal_proxy_status':
                  return { proxy_url: null, starting: false };
                case 'host_workspace_config_get':
                  return { proxy_mode: 'auto', concurrency: 2, connections: [] };
                case 'host_cat_relay_regions':
                  return { ok: false, configured: false, regions: [] };
                default:
                  throw new Error(`Unexpected Tauri invoke command in test mock: ${cmd}`);
              }
            },
          },
        };
      },
      { localOrigin, localPort: localGuestPort, sshOrigin, sshPort: sshGuestPort },
    );

    const baseTime = 1_700_000_000_000;
    await page.clock.install({ time: baseTime });
    await page.goto(`${shellOrigin}/vm.html`, { waitUntil: 'load' });

    // Wait for initial local guest boot and settle docking + 3s passive update check.
    await page.waitForFunction(
      () => document.body.hasAttribute('data-guest-visible'),
      undefined,
      { timeout: 5000, polling: 20 },
    );
    await page.clock.runFor(3500);
    await page.waitForFunction(
      () => {
        const docking = document.getElementById('docking-overlay');
        const switcher = document.getElementById('sidebar-host-switcher');
        return Boolean(
          docking?.hidden &&
            switcher?.dataset.mode === 'local' &&
            switcher?.dataset.state === 'online',
        );
      },
      undefined,
      { timeout: 5000, polling: 20 },
    );

    // Freeze fake clock so every scenario advances time deterministically from exact t=0.
    await page.clock.pauseAt(baseTime + 10_000);

    async function snapshot(): Promise<DesktopUiSnapshot> {
      return page.evaluate(() => {
        const guest = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
        const bar = document.getElementById('ssh-reconnect-bar');
        const barText = document.getElementById('ssh-reconnect-text');
        const retryBtn = document.getElementById('ssh-reconnect-retry') as HTMLButtonElement | null;
        const localBtn = document.getElementById('ssh-reconnect-local') as HTMLButtonElement | null;
        const switcher = document.getElementById('sidebar-host-switcher') as HTMLButtonElement | null;
        const label = document.getElementById('sidebar-host-label');
        const docking = document.getElementById('docking-overlay');
        const mock = (
          window as unknown as {
            __TEST_TAURI__: {
              sshHostsListCalls: number;
              sshConnectCalls: number;
              externalOpenUrls: string[];
              disconnectPending: boolean;
            };
          }
        ).__TEST_TAURI__;
        return {
          guestVisible: document.body.hasAttribute('data-guest-visible'),
          guestCssVisibility: guest ? getComputedStyle(guest).visibility : '',
          guestInert: Boolean(guest?.inert),
          guestSrc: guest?.getAttribute('src') || '',
          reconnectHidden: Boolean(bar?.hidden),
          reconnectText: (barText?.textContent || '').trim(),
          reconnectRetryDisabled: Boolean(retryBtn?.disabled),
          reconnectLocalDisabled: Boolean(localBtn?.disabled),
          switcherMode: switcher?.dataset.mode || '',
          switcherState: switcher?.dataset.state || '',
          switcherLabel: (label?.textContent || '').trim(),
          switcherDisabled: Boolean(switcher?.disabled),
          dockingState: docking?.dataset.docking || '',
          dockingHidden: Boolean(docking?.hidden),
          sshHostsListCalls: mock.sshHostsListCalls,
          sshConnectCalls: mock.sshConnectCalls,
          externalOpenUrls: [...mock.externalOpenUrls],
          disconnectPending: mock.disconnectPending,
        };
      });
    }

    async function connectMacMini(): Promise<PlaywrightFrame> {
      await page.click('#sidebar-host-switcher');
      await page.click('#sidebar-host-menu button[data-ssh-host-id="host-macmini"]');

      await page.waitForFunction(
        (expectedOrigin: string) => {
          const switcher = document.getElementById('sidebar-host-switcher') as HTMLButtonElement | null;
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(
            switcher &&
              !switcher.disabled &&
              switcher.dataset.mode === 'ssh' &&
              switcher.dataset.state === 'online' &&
              frame?.src.startsWith(expectedOrigin),
          );
        },
        sshOrigin,
        { timeout: 5000, polling: 20 },
      );

      let sshFrame: PlaywrightFrame | undefined;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        sshFrame = page.frames().find((f) => f.url().startsWith(sshOrigin));
        if (sshFrame) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(sshFrame, `expected child iframe for ${sshOrigin}`);
      await sshFrame.waitForSelector('#ssh-guest-marker', { timeout: 5000 });
      return sshFrame;
    }

    async function releaseSshWorkspaceReady(frame: PlaywrightFrame): Promise<void> {
      await frame.evaluate(() => {
        (window as unknown as { __sendWorkspaceReady: () => void }).__sendWorkspaceReady();
      });
      // Allow cross-origin postMessage + microtasks to flush.
      await new Promise((r) => setTimeout(r, 30));
    }

    async function setSshListState(state: {
      connected: boolean;
      active_host_id: string | null;
      error: string | null;
    }): Promise<void> {
      await page.evaluate((next) => {
        const mock = (
          window as unknown as {
            __TEST_TAURI__: {
              sshConnected: boolean;
              sshActiveHostId: string | null;
              sshListError: string | null;
            };
          }
        ).__TEST_TAURI__;
        mock.sshConnected = next.connected;
        mock.sshActiveHostId = next.active_host_id;
        mock.sshListError = next.error;
      }, state);
    }

    async function setNextSshToken(token: string): Promise<void> {
      await page.evaluate((nextToken) => {
        (window as unknown as { __TEST_TAURI__: { sshToken: string } }).__TEST_TAURI__.sshToken = nextToken;
      }, token);
    }

    async function setHoldDisconnect(hold: boolean): Promise<void> {
      await page.evaluate((value) => {
        (window as unknown as { __TEST_TAURI__: { holdDisconnect: boolean } }).__TEST_TAURI__.holdDisconnect = value;
      }, hold);
    }

    async function resolveDisconnect(): Promise<void> {
      await page.evaluate(() => {
        const mock = (window as unknown as { __TEST_TAURI__: { resolveDisconnectFn: (() => void) | null } })
          .__TEST_TAURI__;
        if (!mock.resolveDisconnectFn) {
          throw new Error('resolveDisconnectFn is not pending');
        }
        mock.resolveDisconnectFn();
      });
      await new Promise((r) => setTimeout(r, 30));
    }

    function assertNoErrors(): void {
      assert.deepEqual(consoleErrors, [], `unexpected console.error: ${consoleErrors.join(' | ')}`);
      assert.deepEqual(pageErrors, [], `unexpected pageerror: ${pageErrors.join(' | ')}`);
      assert.deepEqual(httpErrors, [], `unexpected HTTP >=400 responses: ${httpErrors.join(' | ')}`);
      assert.deepEqual(popupUrls, [], `unexpected popup windows: ${popupUrls.join(' | ')}`);
    }

    async function cleanup(): Promise<void> {
      await page.close();
      await context.close();
    }

    return {
      page,
      context,
      consoleErrors,
      pageErrors,
      httpErrors,
      popupUrls,
      sshDocumentRequests,
      snapshot,
      connectMacMini,
      releaseSshWorkspaceReady,
      setSshListState,
      setNextSshToken,
      setHoldDisconnect,
      resolveDisconnect,
      assertNoErrors,
      cleanup,
    };
  }

  it('Scenario 1: slow SSH load > 10s, < 30s succeeds without timeout', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const sshFrame = await h.connectMacMini();

      // Hold workspace-ready for 15s (past old 10s timeout, under new 30s timeout).
      await h.page.clock.runFor(15_000);
      const at15s = await h.snapshot();
      assert.equal(at15s.reconnectHidden, true, 'reconnect bar must stay hidden at 15s');
      assert.equal(at15s.switcherMode, 'ssh');
      assert.equal(at15s.switcherState, 'online');
      assert.equal(at15s.switcherLabel, 'Mac mini');
      assert.equal(at15s.guestVisible, false, 'guest remains hidden while workspace-ready is held');

      // Release workspace-ready from the SSH guest iframe.
      await h.releaseSshWorkspaceReady(sshFrame);
      await h.page.clock.runFor(2000);

      const readySnap = await h.snapshot();
      assert.equal(readySnap.guestVisible, true, 'body[data-guest-visible] must be set');
      assert.equal(readySnap.guestCssVisibility, 'visible', 'guest iframe must be visually visible');
      assert.equal(readySnap.guestInert, false, 'guest iframe must not be inert');
      assert.equal(readySnap.reconnectHidden, true, 'reconnect bar must stay hidden after ready');
      assert.equal(readySnap.switcherMode, 'ssh');
      assert.equal(readySnap.switcherState, 'online');
      assert.equal(readySnap.switcherLabel, 'Mac mini');

      // Advance past original 30s deadline to prove guestLoadTimer was cleared.
      await h.page.clock.runFor(20_000);
      const after35s = await h.snapshot();
      assert.equal(after35s.reconnectHidden, true, 'cleared load timer must not fire after ready');
      assert.equal(after35s.guestVisible, true);
      assert.equal(after35s.switcherState, 'online');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 2: slow SSH load > 30s times out, then late workspace-ready auto-recovers', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const sshFrame = await h.connectMacMini();

      // Hold workspace-ready past the 30s SSH load timeout.
      await h.page.clock.runFor(31_000);
      const timedOut = await h.snapshot();
      assert.equal(timedOut.reconnectHidden, false, '#ssh-reconnect-bar must be visible at 31s');
      assert.match(
        timedOut.reconnectText,
        /SSH 远端页面响应超时，请重新连接或切回本机。/,
        `unexpected timeout text: ${timedOut.reconnectText}`,
      );
      assert.equal(timedOut.switcherMode, 'ssh');
      assert.equal(timedOut.switcherState, 'error');
      assert.equal(timedOut.switcherLabel, 'Mac mini');
      assert.equal(timedOut.guestVisible, false);
      assert.equal(timedOut.dockingHidden, true, 'docking overlay must be cancelled on 30s timeout');
      assert.equal(timedOut.dockingState, 'idle');

      const callsBeforeRecover = timedOut.sshHostsListCalls;

      // Release late workspace-ready from the matching activeSshHost.origin.
      await h.releaseSshWorkspaceReady(sshFrame);
      await h.page.waitForFunction(
        (prevCalls: number) => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshHostsListCalls: number } }).__TEST_TAURI__;
          return mock.sshHostsListCalls > prevCalls;
        },
        callsBeforeRecover,
        { timeout: 3000, polling: 20 },
      );

      const recovered = await h.snapshot();
      assert.equal(recovered.reconnectHidden, true, '#ssh-reconnect-bar must hide automatically on late ready');
      assert.equal(recovered.switcherMode, 'ssh');
      assert.equal(recovered.switcherState, 'online');
      assert.equal(recovered.switcherLabel, 'Mac mini');
      assert.equal(recovered.guestVisible, true, 'guest iframe must become visible on late ready');
      assert.equal(recovered.guestCssVisibility, 'visible');
      assert.equal(recovered.guestInert, false);
      assert.equal(
        recovered.sshHostsListCalls,
        callsBeforeRecover + 1,
        'immediate ssh_hosts_list health check must fire on late recovery',
      );

      // Periodic 5s SSH health polling must also be active again after recovery.
      await h.page.clock.runFor(5_000);
      const afterRecoveryPoll = await h.snapshot();
      assert.equal(
        afterRecoveryPoll.sshHostsListCalls,
        callsBeforeRecover + 2,
        'periodic 5s ssh_hosts_list health poll must resume after late recovery',
      );

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 3: genuine SSH tunnel death before 30s is not clobbered by timeout & ignores late workspace-ready', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const sshFrame = await h.connectMacMini();

      // Simulate genuine SSH tunnel death picked up by the 5s health poll.
      await h.setSshListState({
        connected: false,
        active_host_id: null,
        error: 'SSH 隧道已断开',
      });
      await h.page.clock.runFor(5_000);
      await h.page.waitForFunction(
        () => {
          const bar = document.getElementById('ssh-reconnect-bar');
          return Boolean(bar && !bar.hidden);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const at5s = await h.snapshot();
      assert.equal(at5s.reconnectHidden, false);
      assert.match(at5s.reconnectText, /SSH 隧道已断开/);
      assert.equal(at5s.switcherState, 'error');
      assert.equal(at5s.guestVisible, false);

      // Advance clock past 35s total: the cleared load timer must NOT overwrite the tunnel-death error,
      // and health polling must remain stopped.
      const callsAtTunnelDeath = at5s.sshHostsListCalls;
      await h.page.clock.runFor(31_000);
      const at36s = await h.snapshot();
      assert.equal(at36s.reconnectHidden, false);
      assert.match(at36s.reconnectText, /SSH 隧道已断开/);
      assert.doesNotMatch(at36s.reconnectText, /响应超时/);
      assert.equal(at36s.switcherState, 'error');
      assert.equal(
        at36s.sshHostsListCalls,
        callsAtTunnelDeath,
        'health poll must stay stopped after tunnel death',
      );

      // Stray workspace-ready from the iframe must be ignored when loadTimedOut === false.
      await h.releaseSshWorkspaceReady(sshFrame);
      const afterStray = await h.snapshot();
      assert.equal(afterStray.reconnectHidden, false, 'reconnect bar must remain visible after stray ready');
      assert.match(afterStray.reconnectText, /SSH 隧道已断开/);
      assert.equal(afterStray.guestVisible, false, 'data-guest-visible must remain false after stray ready');
      assert.equal(afterStray.switcherState, 'error');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 4: 切回本机 during sshBusy ignores stray workspace-ready & leaks no health poll', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const sshFrame = await h.connectMacMini();

      // Trigger the 30s load timeout so #ssh-reconnect-local is visible.
      await h.page.clock.runFor(31_000);
      const timedOut = await h.snapshot();
      assert.equal(timedOut.reconnectHidden, false);
      assert.match(timedOut.reconnectText, /SSH 远端页面响应超时，请重新连接或切回本机。/);

      // Hold ssh_host_disconnect pending so desktopState.sshBusy remains true.
      await h.setHoldDisconnect(true);
      await h.page.click('#ssh-reconnect-local');

      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { disconnectPending: boolean } }).__TEST_TAURI__;
          return mock.disconnectPending === true;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const whileBusy = await h.snapshot();
      assert.equal(whileBusy.switcherState, 'connecting', 'switcher must reflect sshBusy while disconnecting');
      assert.equal(whileBusy.switcherDisabled, true);
      assert.equal(whileBusy.reconnectLocalDisabled, true);
      assert.equal(whileBusy.guestVisible, false);

      // Post stray workspace-ready from the SSH iframe while ssh_host_disconnect is in flight.
      const callsWhileBusy = whileBusy.sshHostsListCalls;
      await h.releaseSshWorkspaceReady(sshFrame);
      const afterStrayDuringBusy = await h.snapshot();
      assert.equal(afterStrayDuringBusy.switcherState, 'connecting', 'stray ready must not flip switcher to online');
      assert.equal(afterStrayDuringBusy.guestVisible, false, 'stray ready must not reveal SSH guest during sshBusy');
      assert.equal(afterStrayDuringBusy.reconnectHidden, false);
      assert.equal(
        afterStrayDuringBusy.sshHostsListCalls,
        callsWhileBusy,
        'stray ready during sshBusy must not trigger ssh_hosts_list',
      );

      // Resolve ssh_host_disconnect and verify clean return to local host.
      await h.resolveDisconnect();
      await h.page.waitForFunction(
        () => {
          const switcher = document.getElementById('sidebar-host-switcher');
          const bar = document.getElementById('ssh-reconnect-bar');
          return Boolean(
            switcher?.dataset.mode === 'local' &&
              switcher?.dataset.state === 'online' &&
              bar?.hidden &&
              document.body.hasAttribute('data-guest-visible'),
          );
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await h.page.clock.runFor(2000);

      const backLocal = await h.snapshot();
      assert.equal(backLocal.switcherMode, 'local');
      assert.equal(backLocal.switcherLabel, '本机');
      assert.equal(backLocal.switcherState, 'online');
      assert.equal(backLocal.reconnectHidden, true);
      assert.equal(backLocal.guestVisible, true);
      assert.equal(backLocal.guestCssVisibility, 'visible');

      const pollsBeforeWait = backLocal.sshHostsListCalls;
      await h.page.clock.runFor(15_000);
      const afterWait = await h.snapshot();
      assert.equal(
        afterWait.sshHostsListCalls,
        pollsBeforeWait,
        'returning to local host must not leak any ssh_hosts_list health poll timers',
      );

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 5: remote restarted -> click reconnect reloads same deterministic origin in-frame with zero external opens', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      await h.setNextSshToken('ssh-token-before-restart');
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      const initialSnap = await h.snapshot();
      assert.equal(initialSnap.guestVisible, true);
      assert.equal(initialSnap.switcherMode, 'ssh');
      assert.equal(initialSnap.switcherState, 'online');
      assert.equal(h.sshDocumentRequests.length, 1, 'expected initial SSH document load');
      const initialToken = await initialFrame.evaluate(
        () => (window as unknown as { __guestToken: string }).__guestToken,
      );
      assert.equal(initialToken, 'ssh-token-before-restart');

      // Simulate remote ModelCat restart / tunnel drop detected by the 5s health poll.
      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });
      await h.page.clock.runFor(5_000);
      await h.page.waitForFunction(
        () => {
          const bar = document.getElementById('ssh-reconnect-bar');
          return Boolean(bar && !bar.hidden);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Remote ModelCat is back up with a rotated control token on the SAME deterministic local origin.
      await h.setNextSshToken('ssh-token-after-restart');
      const reqsBeforeRetry = h.sshDocumentRequests.length;
      await h.page.click('#ssh-reconnect-retry');

      // Wait until the iframe actually performs a SECOND full HTTP document reload (not a fragment-only hashchange).
      await h.page.waitForFunction(
        (prevConnects: number) => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls > prevConnects;
        },
        initialSnap.sshConnectCalls,
        { timeout: 5000, polling: 20 },
      );
      const reloadDeadline = Date.now() + 5000;
      while (Date.now() < reloadDeadline && h.sshDocumentRequests.length <= reqsBeforeRetry) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(
        h.sshDocumentRequests.length,
        reqsBeforeRetry + 1,
        'clicking reconnect on the same deterministic origin must trigger a fresh document reload',
      );
      assert.notEqual(
        h.sshDocumentRequests[h.sshDocumentRequests.length - 1],
        h.sshDocumentRequests[reqsBeforeRetry - 1],
        'reloaded SSH URL must include a fresh reload nonce query parameter',
      );

      // Find the reloaded SSH frame and confirm it received the rotated token cleanly inside the frame.
      let reloadedFrame: PlaywrightFrame | undefined;
      const frameDeadline = Date.now() + 5000;
      while (Date.now() < frameDeadline) {
        reloadedFrame = h.page.frames().find((f) => f.url().startsWith(`http://127.0.0.1:${sshGuestPort}`));
        if (reloadedFrame) {
          const tok = await reloadedFrame
            .evaluate(() => (window as unknown as { __guestToken?: string }).__guestToken || '')
            .catch(() => '');
          if (tok === 'ssh-token-after-restart') break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(reloadedFrame, 'expected reloaded SSH guest iframe');
      const reloadedToken = await reloadedFrame.evaluate(
        () => (window as unknown as { __guestToken: string }).__guestToken,
      );
      assert.equal(reloadedToken, 'ssh-token-after-restart');

      await h.releaseSshWorkspaceReady(reloadedFrame);
      await h.page.clock.runFor(2000);

      const reconnectedSnap = await h.snapshot();
      assert.equal(reconnectedSnap.guestVisible, true, 'guest iframe must be visible after reconnect');
      assert.equal(reconnectedSnap.guestCssVisibility, 'visible');
      assert.equal(reconnectedSnap.guestInert, false);
      assert.equal(reconnectedSnap.reconnectHidden, true, '#ssh-reconnect-bar must hide after reconnect');
      assert.equal(reconnectedSnap.switcherMode, 'ssh');
      assert.equal(reconnectedSnap.switcherState, 'online');
      assert.equal(reconnectedSnap.switcherLabel, 'Mac mini');
      assert.deepEqual(
        reconnectedSnap.externalOpenUrls,
        [],
        `reconnect must NEVER invoke external browser opens: ${reconnectedSnap.externalOpenUrls.join(', ')}`,
      );

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });
});
