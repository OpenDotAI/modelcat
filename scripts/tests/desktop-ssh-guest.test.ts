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
  reconnectRetryText: string;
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
  sshDisconnectCalls: number;
  externalOpenUrls: string[];
  disconnectPending: boolean;
  connectPending: boolean;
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
  setSshConnectBehavior(behavior: { stickyError?: string | null; queuedErrors?: string[] }): Promise<void>;
  setOnline(online: boolean, dispatchEvent?: boolean): Promise<void>;
  emitTauriEvent(eventName: string, payload: unknown): Promise<void>;
  setHoldDisconnect(hold: boolean): Promise<void>;
  resolveDisconnect(): Promise<void>;
  setHoldConnect(hold: boolean): Promise<void>;
  resolveConnect(error?: string): Promise<void>;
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
          online: true,
          sshConnected: false,
          sshActiveHostId: null as string | null,
          sshListError: null as string | null,
          sshWebAssetsEtag: null as string | null,
          sshToken: 'ssh-test-token',
          sshConnectStickyError: null as string | null,
          sshConnectErrorQueue: [] as string[],
          sshHostsListCalls: 0,
          sshHostProbeAllCalls: 0,
          sshConnectCalls: 0,
          sshBackgroundConnectCalls: 0,
          sshDisconnectCalls: 0,
          sshCancelConnectCalls: [] as string[],
          sshDisconnectHostIds: [] as string[],
          extraHosts: [] as Array<Record<string, unknown>>,
          hideMainWindowCalls: 0,
          externalOpenUrls: [] as string[],
          holdDisconnect: false,
          disconnectPending: false,
          resolveDisconnectFn: null as (() => void) | null,
          holdConnect: false,
          connectPending: false,
          resolveConnectFn: null as ((err?: string) => void) | null,
          tauriEventListeners: {} as Record<string, Array<(event: { payload: unknown }) => void>>,
        };

        Object.defineProperty(window.navigator, 'onLine', {
          configurable: true,
          get: () => mock.online,
        });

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
              ...mock.extraHosts,
            ],
            active_host_id: mock.sshActiveHostId,
            active_origin: mock.sshConnected ? cfg.sshOrigin : null,
            connected: mock.sshConnected,
            web_assets_etag: mock.sshConnected ? mock.sshWebAssetsEtag : null,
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
            listen: async (eventName: string, handler: (event: { payload: unknown }) => void) => {
              if (!mock.tauriEventListeners[eventName]) {
                mock.tauriEventListeners[eventName] = [];
              }
              mock.tauriEventListeners[eventName].push(handler);
              return () => {
                const list = mock.tauriEventListeners[eventName];
                if (!list) return;
                const idx = list.indexOf(handler);
                if (idx >= 0) list.splice(idx, 1);
              };
            },
          },
          core: {
            invoke: async (cmd: string, args?: Record<string, unknown>) => {
              switch (cmd) {
                case 'desktop_appearance':
                  return 'light';
                case 'desktop_menu_bar':
                  return { enabled: true, supported: true };
                case 'desktop_update_menu_bar_status':
                  return null;
                case 'hide_main_window':
                  mock.hideMainWindowCalls += 1;
                  return null;
                case 'host_open_external_url':
                  mock.externalOpenUrls.push(String(args?.url ?? ''));
                  return null;
                case 'host_target_get':
                case 'host_start_local':
                  return localTargetView();
                case 'ssh_hosts_list':
                  mock.sshHostsListCalls += 1;
                  return buildSshList();
                case 'ssh_host_probe_all':
                  mock.sshHostProbeAllCalls += 1;
                  return buildSshList();
                case 'ssh_host_connect':
                  mock.sshConnectCalls += 1;
                  if (args?.activateSidebar === false) {
                    mock.sshBackgroundConnectCalls += 1;
                  }
                  if (mock.holdConnect) {
                    mock.connectPending = true;
                    return new Promise((resolve, reject) => {
                      mock.resolveConnectFn = (err?: string) => {
                        mock.connectPending = false;
                        mock.resolveConnectFn = null;
                        if (err) {
                          reject(err);
                          return;
                        }
                        mock.sshConnected = true;
                        if (args?.activateSidebar !== false) {
                          mock.sshActiveHostId = hostDef.id;
                        }
                        mock.sshListError = null;
                        resolve({
                          host_id: hostDef.id,
                          name: hostDef.name,
                          ssh_target: hostDef.ssh_target,
                          origin: cfg.sshOrigin,
                          token: mock.sshToken,
                          remote_port: 19701,
                          local_port: cfg.sshPort,
                        });
                      };
                    });
                  }
                  if (mock.sshConnectErrorQueue.length > 0) {
                    const nextErr = mock.sshConnectErrorQueue.shift()!;
                    throw nextErr;
                  }
                  if (mock.sshConnectStickyError) {
                    throw mock.sshConnectStickyError;
                  }
                  mock.sshConnected = true;
                  if (args?.activateSidebar !== false) {
                    mock.sshActiveHostId = hostDef.id;
                  }
                  mock.sshListError = null;
                  return {
                    host_id: hostDef.id,
                    name: hostDef.name,
                    ssh_target: hostDef.ssh_target,
                    origin: cfg.sshOrigin,
                    token: mock.sshToken,
                    remote_port: 19701,
                    local_port: cfg.sshPort,
                    web_assets_etag: mock.sshWebAssetsEtag,
                  };
                case 'ssh_host_cancel_connect':
                  mock.sshCancelConnectCalls.push(String(args?.id ?? ''));
                  return true;
                case 'ssh_host_select_local':
                  mock.sshActiveHostId = null;
                  return buildSshList();
                case 'ssh_host_disconnect':
                  mock.sshDisconnectCalls += 1;
                  mock.sshDisconnectHostIds.push(String(args?.id ?? ''));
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
                case 'host_download_dir_get':
                  return {
                    path: '/Users/dev/Downloads',
                    displayPath: '~/Downloads',
                    isDefault: true,
                    defaultPath: '/Users/dev/Downloads',
                  };
                case 'host_external_editor_get':
                  return {
                    editorId: 'system',
                    editorLabel: '系统默认应用',
                    customApp: null,
                    availableEditors: [
                      { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
                    ],
                  };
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
              sshDisconnectCalls: number;
              externalOpenUrls: string[];
              disconnectPending: boolean;
              connectPending: boolean;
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
          reconnectRetryText: (retryBtn?.textContent || '').trim(),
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
          sshDisconnectCalls: mock.sshDisconnectCalls,
          externalOpenUrls: [...mock.externalOpenUrls],
          disconnectPending: mock.disconnectPending,
          connectPending: mock.connectPending,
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

    async function setSshConnectBehavior(behavior: {
      stickyError?: string | null;
      queuedErrors?: string[];
    }): Promise<void> {
      await page.evaluate((next) => {
        const mock = (
          window as unknown as {
            __TEST_TAURI__: {
              sshConnectStickyError: string | null;
              sshConnectErrorQueue: string[];
            };
          }
        ).__TEST_TAURI__;
        if (next.stickyError !== undefined) {
          mock.sshConnectStickyError = next.stickyError;
        }
        if (next.queuedErrors !== undefined) {
          mock.sshConnectErrorQueue = [...next.queuedErrors];
        }
      }, behavior);
    }

    async function setOnline(online: boolean, dispatchEvent = true): Promise<void> {
      await page.evaluate(
        ({ nextOnline, shouldDispatch }) => {
          const mock = (window as unknown as { __TEST_TAURI__: { online: boolean } }).__TEST_TAURI__;
          mock.online = nextOnline;
          if (shouldDispatch) {
            window.dispatchEvent(new Event(nextOnline ? 'online' : 'offline'));
          }
        },
        { nextOnline: online, shouldDispatch: dispatchEvent },
      );
      await new Promise((r) => setTimeout(r, 20));
    }

    async function emitTauriEvent(eventName: string, payload: unknown): Promise<void> {
      await page.evaluate(
        ({ name, data }) => {
          const mock = (
            window as unknown as {
              __TEST_TAURI__: {
                tauriEventListeners: Record<string, Array<(event: { payload: unknown }) => void>>;
              };
            }
          ).__TEST_TAURI__;
          const listeners = mock.tauriEventListeners[name] || [];
          for (const listener of listeners) {
            listener({ payload: data });
          }
        },
        { name: eventName, data: payload },
      );
      await new Promise((r) => setTimeout(r, 20));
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

    async function setHoldConnect(hold: boolean): Promise<void> {
      await page.evaluate((value) => {
        (window as unknown as { __TEST_TAURI__: { holdConnect: boolean } }).__TEST_TAURI__.holdConnect = value;
      }, hold);
    }

    async function resolveConnect(error?: string): Promise<void> {
      await page.evaluate((errMsg) => {
        const mock = (window as unknown as { __TEST_TAURI__: { resolveConnectFn: ((err?: string) => void) | null } })
          .__TEST_TAURI__;
        if (!mock.resolveConnectFn) {
          throw new Error('resolveConnectFn is not pending');
        }
        mock.resolveConnectFn(errMsg);
      }, error);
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
      setSshConnectBehavior,
      setOnline,
      emitTauriEvent,
      setHoldDisconnect,
      resolveDisconnect,
      setHoldConnect,
      resolveConnect,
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

      // Simulate genuine SSH tunnel death picked up by the 5s health poll (and tunnel remains unreachable).
      await h.setSshConnectBehavior({ stickyError: 'SSH 隧道已断开' });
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

  it('Scenario 6: offline tunnel drop waits for network recovery, then window online auto-reconnects', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      await h.setNextSshToken('ssh-token-before-offline');
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      const initialSnap = await h.snapshot();
      assert.equal(initialSnap.guestVisible, true);
      assert.equal(initialSnap.sshConnectCalls, 1);

      // Go offline before the tunnel drop is reported by the 5s health poll.
      await h.setOnline(false, true);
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

      const offlineSnap = await h.snapshot();
      assert.equal(offlineSnap.reconnectHidden, false);
      assert.equal(offlineSnap.reconnectText, 'Mac mini：网络已断开，恢复后将自动重连');
      assert.equal(offlineSnap.switcherState, 'error');
      assert.equal(offlineSnap.sshConnectCalls, 1);

      // Advancing clock 30s while offline must trigger ZERO auto-reconnect attempts.
      await h.page.clock.runFor(30_000);
      const stillOffline = await h.snapshot();
      assert.equal(stillOffline.sshConnectCalls, 1, 'offline state must not hammer ssh_host_connect');
      assert.equal(stillOffline.reconnectText, 'Mac mini：网络已断开，恢复后将自动重连');

      // Network recovers -> window online triggers automatic reconnect after 500ms settle delay.
      await h.setNextSshToken('ssh-token-after-online');
      await h.setOnline(true, true);
      await h.page.clock.runFor(600);
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls === 2;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      let reloadedFrame: PlaywrightFrame | undefined;
      const frameDeadline = Date.now() + 5000;
      while (Date.now() < frameDeadline) {
        reloadedFrame = h.page.frames().find((f) => f.url().startsWith(`http://127.0.0.1:${sshGuestPort}`));
        if (reloadedFrame) {
          const tok = await reloadedFrame
            .evaluate(() => (window as unknown as { __guestToken?: string }).__guestToken || '')
            .catch(() => '');
          if (tok === 'ssh-token-after-online') break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(reloadedFrame, 'expected reloaded SSH guest iframe after online auto-reconnect');
      await h.releaseSshWorkspaceReady(reloadedFrame);
      await h.page.clock.runFor(2000);

      const recoveredSnap = await h.snapshot();
      assert.equal(recoveredSnap.sshConnectCalls, 2);
      assert.equal(recoveredSnap.switcherMode, 'ssh');
      assert.equal(recoveredSnap.switcherState, 'online');
      assert.equal(recoveredSnap.reconnectHidden, true);
      assert.equal(recoveredSnap.guestVisible, true);
      assert.equal(recoveredSnap.guestCssVisibility, 'visible');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 7: transient failure backs off exponentially (2s -> 5s) and succeeds on retry 2', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // First automatic retry fails with a transient timeout error; second retry succeeds.
      await h.setSshConnectBehavior({
        queuedErrors: ['SSH 连接 macmini 超时，请检查网络连通性或主机地址'],
      });
      await h.setNextSshToken('ssh-token-retry-2');
      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });

      // Health poll fires at t=5000ms (3500ms from now) -> marks disconnected and schedules retry 1 at +2000ms (t=7000ms).
      await h.page.clock.runFor(3_600);
      const afterDrop = await h.snapshot();
      assert.equal(afterDrop.reconnectHidden, false);
      assert.equal(afterDrop.reconnectText, 'Mac mini：SSH 隧道已断开（将自动重连…）');
      assert.equal(afterDrop.reconnectRetryText, '立即重连');
      assert.equal(afterDrop.sshConnectCalls, 1);

      // At t=6800ms (1800ms after disconnect), retry 1 must not have fired yet.
      await h.page.clock.runFor(1_700);
      assert.equal((await h.snapshot()).sshConnectCalls, 1, 'retry 1 must wait for 2s initial backoff');

      // Advance past t=7000ms -> retry 1 fires and rejects with transient timeout error, scheduling retry 2 at +5000ms.
      await h.page.clock.runFor(400);
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls === 2;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const afterRetry1 = await h.snapshot();
      assert.equal(afterRetry1.sshConnectCalls, 2);
      assert.equal(afterRetry1.reconnectHidden, false);
      assert.equal(
        afterRetry1.reconnectText,
        'Mac mini：SSH 连接 macmini 超时，请检查网络连通性或主机地址（将自动重连…）',
      );
      assert.equal(afterRetry1.reconnectRetryText, '立即重连');
      assert.equal(afterRetry1.switcherState, 'error');

      // 4.5s later (< 5s backoff), retry 2 must NOT have fired yet.
      await h.page.clock.runFor(4_500);
      assert.equal((await h.snapshot()).sshConnectCalls, 2, 'retry 2 must wait for 5s exponential backoff');

      // Advance past 5s backoff -> retry 2 fires and succeeds!
      await h.page.clock.runFor(700);
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls === 3;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      let reloadedFrame: PlaywrightFrame | undefined;
      const frameDeadline = Date.now() + 5000;
      while (Date.now() < frameDeadline) {
        reloadedFrame = h.page.frames().find((f) => f.url().startsWith(`http://127.0.0.1:${sshGuestPort}`));
        if (reloadedFrame) {
          const tok = await reloadedFrame
            .evaluate(() => (window as unknown as { __guestToken?: string }).__guestToken || '')
            .catch(() => '');
          if (tok === 'ssh-token-retry-2') break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(reloadedFrame, 'expected reloaded SSH guest iframe after retry 2');
      await h.releaseSshWorkspaceReady(reloadedFrame);
      await h.page.clock.runFor(2000);

      const recoveredSnap = await h.snapshot();
      assert.equal(recoveredSnap.sshConnectCalls, 3);
      assert.equal(recoveredSnap.switcherMode, 'ssh');
      assert.equal(recoveredSnap.switcherState, 'online');
      assert.equal(recoveredSnap.reconnectHidden, true);
      assert.equal(recoveredSnap.guestVisible, true);
      assert.equal(recoveredSnap.guestCssVisibility, 'visible');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 8: permanent auth error stops further automatic retries', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      const authError =
        'SSH 认证失败，请确认已为 macmini 配置免密公钥或 ssh-agent（可在终端先测试 ssh macmini）';
      await h.setSshConnectBehavior({ stickyError: authError });
      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });

      // Health poll triggers disconnect at t=5000ms, retry 1 fires at t=7000ms and fails with auth error.
      await h.page.clock.runFor(6_000);
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls === 2;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const afterAuthFailure = await h.snapshot();
      assert.equal(afterAuthFailure.sshConnectCalls, 2);
      assert.equal(afterAuthFailure.reconnectHidden, false);
      assert.equal(afterAuthFailure.reconnectText, `Mac mini：${authError}`);
      assert.doesNotMatch(afterAuthFailure.reconnectText, /将自动重连/);
      assert.equal(afterAuthFailure.reconnectRetryText, '重新连接');
      assert.equal(afterAuthFailure.switcherState, 'error');

      // Advancing clock 60s and even firing online must trigger ZERO further auto-reconnect attempts.
      await h.page.clock.runFor(60_000);
      await h.setOnline(true, true);
      await h.page.clock.runFor(5_000);
      const afterWait = await h.snapshot();
      assert.equal(afterWait.sshConnectCalls, 2, 'permanent auth error must never auto-retry again');
      assert.equal(afterWait.reconnectText, `Mac mini：${authError}`);
      assert.equal(afterWait.reconnectRetryText, '重新连接');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 9: manual 切回本机 cancels pending auto-reconnect timer with zero stray connects', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });

      // Health poll detects tunnel drop at t=5000ms and schedules 2s backoff timer (for t=7000ms).
      await h.page.clock.runFor(3_600);
      const pendingSnap = await h.snapshot();
      assert.equal(pendingSnap.reconnectHidden, false);
      assert.equal(pendingSnap.reconnectText, 'Mac mini：SSH 隧道已断开（将自动重连…）');
      assert.equal(pendingSnap.sshConnectCalls, 1);

      // User clicks 切回本机 before the 2s timer fires.
      await h.page.click('#ssh-reconnect-local');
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
      assert.equal(backLocal.switcherState, 'online');
      assert.equal(backLocal.reconnectHidden, true);
      assert.equal(backLocal.guestVisible, true);
      assert.equal(backLocal.sshConnectCalls, 1);
      const listCallsAtLocal = backLocal.sshHostsListCalls;

      // Advance clock 60s -> ZERO stray ssh_host_connect or ssh_hosts_list calls.
      await h.page.clock.runFor(60_000);
      const after60s = await h.snapshot();
      assert.equal(after60s.sshConnectCalls, 1, 'pending auto-reconnect timer must be cancelled on 切回本机');
      assert.equal(after60s.sshHostsListCalls, listCallsAtLocal);
      assert.equal(after60s.switcherMode, 'local');
      assert.equal(after60s.switcherState, 'online');
      assert.equal(after60s.guestVisible, true);

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 10: hidden window pauses auto-reconnect, wake triggers immediate retry, and 5 failures exhaust cleanly', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      await h.setSshConnectBehavior({ stickyError: 'SSH 连接被拒绝（macmini），请确认远端已开启 SSH 服务且端口正确' });
      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });

      // Health poll detects drop at t=5000ms and schedules 2s backoff timer.
      await h.page.clock.runFor(3_600);
      assert.equal((await h.snapshot()).sshConnectCalls, 1);

      // Hide window (menu bar / lid sleep): pauses auto-reconnect timer so 60s hidden makes 0 attempts.
      await h.emitTauriEvent('desktop-window-visibility', { visible: false, focused: false });
      await h.page.clock.runFor(60_000);
      assert.equal((await h.snapshot()).sshConnectCalls, 1, 'hidden window must pause auto-reconnect retries');

      // Wake / reopen window -> immediately triggers retry 1 (attempt 0 -> 1).
      await h.emitTauriEvent('desktop-window-visibility', { visible: true, focused: true });
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __TEST_TAURI__: { sshConnectCalls: number } }).__TEST_TAURI__;
          return mock.sshConnectCalls === 2;
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Remaining 4 backoff attempts: 5s + 10s + 20s + 30s = 65s -> total 5 auto attempts (sshConnectCalls: 1 + 5 = 6).
      await h.page.clock.runFor(66_000);
      const exhaustedSnap = await h.snapshot();
      assert.equal(exhaustedSnap.sshConnectCalls, 6, 'expected exact 5 automatic retry attempts before exhaustion');
      assert.equal(exhaustedSnap.reconnectHidden, false);
      assert.match(exhaustedSnap.reconnectText, /自动重连未成功，请点击重新连接/);
      assert.equal(exhaustedSnap.reconnectRetryText, '重新连接');

      // Another 60s must trigger 0 further automatic attempts.
      await h.page.clock.runFor(60_000);
      assert.equal((await h.snapshot()).sshConnectCalls, 6, 'exhausted state must stop automatic retries');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 11: clicking #ssh-reconnect-retry while offline fails fast with 0 ssh_host_connect calls', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Drop tunnel while online -> reconnect bar appears.
      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });
      await h.page.clock.runFor(3_600);
      const dropped = await h.snapshot();
      assert.equal(dropped.reconnectHidden, false);
      assert.equal(dropped.sshConnectCalls, 1);

      // Go offline and click manual retry -> MUST fail fast with 0 ssh_host_connect IPC calls and zero sshBusy lock.
      await h.setOnline(false, true);
      await h.page.click('#ssh-reconnect-retry');
      await new Promise((r) => setTimeout(r, 30));

      const afterOfflineRetry = await h.snapshot();
      assert.equal(afterOfflineRetry.sshConnectCalls, 1, 'offline manual retry must make 0 ssh_host_connect IPC calls');
      assert.equal(afterOfflineRetry.switcherDisabled, false, 'offline fail-fast must not lock sshBusy');
      assert.equal(afterOfflineRetry.reconnectRetryDisabled, false);
      assert.equal(afterOfflineRetry.reconnectLocalDisabled, false);
      assert.equal(afterOfflineRetry.reconnectHidden, false);
      assert.equal(afterOfflineRetry.reconnectText, 'Mac mini：网络已断开，恢复后将自动重连');
      assert.equal(afterOfflineRetry.switcherState, 'error');

      // Advancing 30s while offline still triggers 0 connect attempts.
      await h.page.clock.runFor(30_000);
      assert.equal((await h.snapshot()).sshConnectCalls, 1);

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 12: clicking 切回本机 while ssh_host_connect is hung switches immediately and ignores stale resolve/reject', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      // Part A: stale ssh_host_connect resolves AFTER user clicked 切回本机 -> must not hijack UI and must reap tunnel.
      const frameA = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(frameA);
      await h.page.clock.runFor(1500);

      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });
      await h.page.clock.runFor(3_600);
      assert.equal((await h.snapshot()).reconnectHidden, false);

      await h.setHoldConnect(true);
      await h.page.click('#ssh-reconnect-retry');
      await h.page.waitForFunction(
        () => (window as unknown as { __TEST_TAURI__: { connectPending: boolean } }).__TEST_TAURI__.connectPending,
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const whileConnecting = await h.snapshot();
      assert.equal(whileConnecting.connectPending, true);
      assert.equal(whileConnecting.reconnectRetryDisabled, true);
      assert.equal(whileConnecting.reconnectLocalDisabled, false, '切回本机 must remain clickable while ssh_host_connect is pending');

      // Preempt in-flight connect by clicking 切回本机 immediately.
      await h.page.click('#ssh-reconnect-local');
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

      const backLocalA = await h.snapshot();
      assert.equal(backLocalA.switcherMode, 'local');
      assert.equal(backLocalA.switcherState, 'online');
      assert.equal(backLocalA.reconnectHidden, true);
      assert.equal(backLocalA.guestVisible, true);
      assert.equal(backLocalA.connectPending, true, 'local switch completed without waiting for hung ssh_host_connect');
      const disconnectsBeforeStaleResolve = backLocalA.sshDisconnectCalls;

      // Now let the stale ssh_host_connect resolve -> UI must stay on local host and reap orphaned tunnel.
      await h.resolveConnect();
      await h.page.clock.runFor(1000);

      const afterStaleResolve = await h.snapshot();
      assert.equal(afterStaleResolve.switcherMode, 'local', 'stale connect resolve must NOT hijack UI back to SSH');
      assert.equal(afterStaleResolve.switcherState, 'online');
      assert.equal(afterStaleResolve.reconnectHidden, true);
      assert.equal(afterStaleResolve.guestVisible, true);
      assert.ok(
        afterStaleResolve.guestSrc.startsWith(`http://127.0.0.1:${localGuestPort}`),
        `expected local guest origin after stale resolve, got: ${afterStaleResolve.guestSrc}`,
      );
      assert.equal(
        afterStaleResolve.sshDisconnectCalls,
        disconnectsBeforeStaleResolve + 1,
        'stale connect resolve must invoke ssh_host_disconnect to reap orphaned tunnel',
      );

      // Part B: stale ssh_host_connect rejects AFTER user clicked 切回本机 -> must not show error or hijack UI.
      await h.setHoldConnect(false);
      const frameB = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(frameB);
      await h.page.clock.runFor(1500);

      await h.setSshListState({
        connected: false,
        active_host_id: 'host-macmini',
        error: 'SSH 隧道已断开',
      });
      await h.page.clock.runFor(3_600);
      assert.equal((await h.snapshot()).reconnectHidden, false);

      await h.setHoldConnect(true);
      await h.page.click('#ssh-reconnect-retry');
      await h.page.waitForFunction(
        () => (window as unknown as { __TEST_TAURI__: { connectPending: boolean } }).__TEST_TAURI__.connectPending,
        undefined,
        { timeout: 3000, polling: 20 },
      );

      assert.equal((await h.snapshot()).reconnectLocalDisabled, false);
      await h.page.click('#ssh-reconnect-local');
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

      await h.resolveConnect('SSH 连接 macmini 超时');
      await h.page.clock.runFor(5_000);

      const afterStaleReject = await h.snapshot();
      assert.equal(afterStaleReject.switcherMode, 'local', 'stale connect reject must NOT affect local host state');
      assert.equal(afterStaleReject.switcherState, 'online');
      assert.equal(afterStaleReject.reconnectHidden, true, 'stale connect reject must NOT reopen reconnect bar');
      assert.equal(afterStaleReject.guestVisible, true);

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 13: SSH remote web_assets_etag upgrade auto-reloads guest iframe preserving page, while same-version poll does not reload', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      await h.page.evaluate(() => {
        const mock = (window as unknown as { __TEST_TAURI__: { sshWebAssetsEtag: string | null } }).__TEST_TAURI__;
        mock.sshWebAssetsEtag = 'aaaaaaaaaaaaaaaa';
      });

      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Navigate to an SSH management page ('models') so we verify reload preserves the active SSH guest page
      // ('terminal' intentionally routes to local origin to support unified Local + SSH multi-host tabs).
      await h.page.click('[data-nav-id="models"]');
      await h.page.clock.runFor(200);

      const beforeSnap = await h.snapshot();
      const beforeUrl = new URL(beforeSnap.guestSrc);
      const rBefore = beforeUrl.searchParams.get('r');

      // Same-version poll (5s) -> must NOT reload guest iframe.
      await h.page.clock.runFor(5_200);
      assert.equal((await h.snapshot()).guestSrc, beforeSnap.guestSrc, 'same web_assets_etag must not reload guest');

      // Transient null etag during daemon restart -> must NOT reload or disconnect.
      await h.page.evaluate(() => {
        const mock = (window as unknown as { __TEST_TAURI__: { sshWebAssetsEtag: string | null } }).__TEST_TAURI__;
        mock.sshWebAssetsEtag = null;
      });
      await h.page.clock.runFor(5_200);
      assert.equal((await h.snapshot()).guestSrc, beforeSnap.guestSrc, 'transient null etag must not reload guest');

      // Remote daemon upgraded -> new non-empty web_assets_etag triggers clean reload preserving page=models.
      await h.page.evaluate(() => {
        const mock = (window as unknown as { __TEST_TAURI__: { sshWebAssetsEtag: string | null } }).__TEST_TAURI__;
        mock.sshWebAssetsEtag = 'bbbbbbbbbbbbbbbb';
      });
      await h.page.clock.runFor(5_200);

      await h.page.waitForFunction(
        (prevSrc: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(frame && frame.src && frame.src !== prevSrc);
        },
        beforeSnap.guestSrc,
        { timeout: 5000, polling: 20 },
      );

      const reloadedSnap = await h.snapshot();
      const reloadedUrl = new URL(reloadedSnap.guestSrc);
      assert.equal(reloadedUrl.searchParams.get('page'), 'models', 'reload must preserve current page');
      assert.notEqual(reloadedUrl.searchParams.get('r'), rBefore, 'reload must bump r= cache-buster');

      let reloadedFrame: PlaywrightFrame | undefined;
      const frameDeadline = Date.now() + 5000;
      while (Date.now() < frameDeadline) {
        reloadedFrame = h.page.frames().find((f) => {
          try {
            const u = new URL(f.url());
            return u.origin === `http://127.0.0.1:${sshGuestPort}` && u.searchParams.get('r') === reloadedUrl.searchParams.get('r');
          } catch {
            return false;
          }
        });
        if (reloadedFrame) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(reloadedFrame, 'expected reloaded SSH guest iframe with bumped r=');
      await h.releaseSshWorkspaceReady(reloadedFrame);
      await h.page.clock.runFor(10_500);
      assert.equal(
        (await h.snapshot()).guestSrc,
        reloadedSnap.guestSrc,
        'subsequent polls with the new web_assets_etag must not reload again',
      );

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 14: host Cmd+W with Chinese IME keyCode=229 routes shortcut-close-terminal to guest without hiding window', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      await h.page.click('[data-nav-id="terminal"]');
      await h.page.clock.runFor(400);

      // Terminal page intentionally hosts on local origin for unified multi-host tabs; find active terminal frame.
      let terminalFrame: PlaywrightFrame | undefined;
      const frameDeadline = Date.now() + 5000;
      while (Date.now() < frameDeadline) {
        terminalFrame = h.page.frames().find((f) => {
          try {
            const u = new URL(f.url());
            return u.origin === `http://127.0.0.1:${localGuestPort}` && u.searchParams.get('page') === 'terminal';
          } catch {
            return false;
          }
        });
        if (terminalFrame) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(terminalFrame, 'expected active local unified terminal guest iframe');
      await h.page.clock.runFor(1500);

      // Install a listener inside the active terminal guest iframe to capture shortcut-close-terminal and reply handled:true.
      await terminalFrame.evaluate(() => {
        const w = window as unknown as { __closeRequests?: unknown[] };
        w.__closeRequests = [];
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'shortcut-close-terminal') {
            w.__closeRequests!.push(ev.data.requestId);
            window.parent.postMessage(
              { type: 'shortcut-close-terminal-result', requestId: ev.data.requestId, handled: true },
              '*',
            );
          }
        });
      });

      const prevented = await h.page.evaluate(() => {
        const ev = new KeyboardEvent('keydown', {
          key: 'Process',
          code: 'KeyW',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        });
        Object.defineProperty(ev, 'keyCode', { value: 229 });
        Object.defineProperty(ev, 'isComposing', { value: true });
        document.dispatchEvent(ev);
        return ev.defaultPrevented;
      });
      assert.equal(prevented, true, 'host Cmd+W with IME keyCode=229 must preventDefault');

      await h.page.clock.runFor(800);

      const closeRequests = await terminalFrame.evaluate(
        () => (window as unknown as { __closeRequests?: unknown[] }).__closeRequests || [],
      );
      const hideCalls = await h.page.evaluate(
        () => (window as unknown as { __TEST_TAURI__: { hideMainWindowCalls: number } }).__TEST_TAURI__.hideMainWindowCalls,
      );
      assert.equal(closeRequests.length, 1, 'host must forward shortcut-close-terminal to guest');
      assert.equal(hideCalls, 0, 'handled guest close must not hide main window');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 15 (Trap 3a): disconnected SSH host on Local unified terminal must NEVER show Local Overview when clicking Overview', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Navigate to Terminal -> desktop loads Local unified terminal origin while Mac mini stays active in sidebar.
      const localOrigin = `http://127.0.0.1:${localGuestPort}`;
      await h.page.click('[data-nav-id="terminal"]');
      await h.page.clock.runFor(400);
      await h.page.waitForFunction(
        (expectedOrigin: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(frame && frame.src && new URL(frame.src).origin === expectedOrigin);
        },
        localOrigin,
        { timeout: 5000, polling: 20 },
      );
      await h.page.clock.runFor(600);

      // Simulate Mac mini SSH tunnel dying involuntarily.
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: { sshConnected: boolean; sshListError: string | null; sshConnectStickyError: string | null };
        }).__TEST_TAURI__;
        mock.sshConnected = false;
        mock.sshListError = 'SSH 隧道已断开';
        mock.sshConnectStickyError = '网络不可达';
      });
      await h.page.clock.runFor(5200);

      // Wait for reconnect bar to appear while activeSshHost is disconnected.
      await h.page.waitForFunction(
        () => {
          const bar = document.getElementById('ssh-reconnect-bar');
          return Boolean(bar && !bar.hidden);
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Now click Overview under the disconnected Mac mini sidebar header!
      // Trap 3a regression would reuse the Local iframe and display Local Overview under Mac mini's header.
      await h.page.click('[data-nav-id="overview"]');
      await h.page.clock.runFor(400);

      const afterOverview = await h.snapshot();
      assert.equal(
        afterOverview.guestVisible,
        false,
        'disconnected SSH host must NOT display Local Overview guest iframe',
      );
      assert.equal(
        afterOverview.guestSrc,
        '',
        'guest iframe src must be cleared when switching away from Local terminal on a disconnected SSH host',
      );
      assert.equal(afterOverview.reconnectHidden, false, 'SSH reconnect bar must stay visible');
      assert.equal(afterOverview.switcherMode, 'ssh');
      assert.equal(afterOverview.switcherState, 'error');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 16 (Trap 3b): SSH Launcher posting {type:page, page:terminal} switches iframe back to Local unified terminal origin and forwards pending session attach', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Ensure we are on SSH Launcher (`local`) hosted on the SSH guest origin.
      const localOrigin = `http://127.0.0.1:${localGuestPort}`;
      const sshOrigin = `http://127.0.0.1:${sshGuestPort}`;
      await h.page.click('[data-nav-id="local"]');
      await h.page.clock.runFor(400);

      let sshLauncherFrame: PlaywrightFrame | undefined;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        sshLauncherFrame = h.page.frames().find((f) => {
          try {
            return new URL(f.url()).origin === sshOrigin;
          } catch {
            return false;
          }
        });
        if (sshLauncherFrame) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.ok(sshLauncherFrame, 'expected SSH Launcher frame on sshOrigin');

      // Simulate SSH Launcher opening embedded terminal by posting { type: 'page', page: 'terminal', session } to parent!
      await sshLauncherFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'page',
            page: 'terminal',
            session: {
              id: 'ssh-launched-42',
              tool: 'claude',
              cwd: '/srv/project',
              status: 'running',
            },
          },
          '*',
        );
      });

      // Host must NOT stay on sshOrigin; it must switch the guest iframe to localOrigin?page=terminal!
      await h.page.waitForFunction(
        (expectedOrigin: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          if (!frame || !frame.src) return false;
          try {
            const u = new URL(frame.src);
            return u.origin === expectedOrigin && u.searchParams.get('page') === 'terminal';
          } catch {
            return false;
          }
        },
        localOrigin,
        { timeout: 5000, polling: 20 },
      );

      // Verify sidebar still shows Mac mini while guest is on Local unified terminal origin.
      const snap = await h.snapshot();
      assert.equal(new URL(snap.guestSrc).origin, localOrigin);
      assert.equal(new URL(snap.guestSrc).searchParams.get('page'), 'terminal');
      assert.equal(snap.switcherMode, 'ssh');
      assert.equal(snap.switcherLabel, 'Mac mini');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 17: background SSH tunnel wake probe (ssh_host_probe_all) detects drop, emits disconnectReason:dropped, and auto-reconnects in background', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Go to Terminal (Local origin) then switch sidebar back to Local WITHOUT disconnecting Mac mini!
      const localOrigin = `http://127.0.0.1:${localGuestPort}`;
      await h.page.click('[data-nav-id="terminal"]');
      await h.page.clock.runFor(400);
      await h.page.waitForFunction(
        (expectedOrigin: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(frame && frame.src && new URL(frame.src).origin === expectedOrigin);
        },
        localOrigin,
        { timeout: 5000, polling: 20 },
      );
      await h.page.clock.runFor(600);

      await h.page.click('#sidebar-host-switcher');
      await h.page.click('[data-host-choice="local"]');
      await h.page.clock.runFor(400);

      // Capture modelcat:hosts-updated messages received by the Local unified terminal iframe.
      const localFrame = h.page.frames().find((f) => {
        try {
          return new URL(f.url()).origin === localOrigin;
        } catch {
          return false;
        }
      });
      assert.ok(localFrame, 'expected Local unified terminal iframe');
      await localFrame.evaluate(() => {
        const w = window as unknown as { __hostUpdates?: unknown[] };
        w.__hostUpdates = [];
        window.addEventListener('message', (ev) => {
          if (ev.data && ev.data.type === 'modelcat:hosts-updated') {
            w.__hostUpdates!.push(ev.data);
          }
        });
      });

      // Simulate sleep/wake where Mac mini background tunnel died during sleep:
      // 1) Set sshConnected = false (will be reported by ssh_host_probe_all on wake).
      // 2) Dispatch online event (simulating network wake) while activeSshHost is null!
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshListError: string | null;
            sshHostProbeAllCalls: number;
            sshBackgroundConnectCalls: number;
          };
        }).__TEST_TAURI__;
        mock.sshConnected = false;
        mock.sshListError = 'SSH 隧道健康检查超时或已断开';
        mock.sshHostProbeAllCalls = 0;
        mock.sshBackgroundConnectCalls = 0;
        window.dispatchEvent(new Event('online'));
      });

      await h.page.clock.runFor(200);

      const afterProbe = await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: { sshHostProbeAllCalls: number; sshBackgroundConnectCalls: number };
        }).__TEST_TAURI__;
        return {
          probeAllCalls: mock.sshHostProbeAllCalls,
          bgConnectCalls: mock.sshBackgroundConnectCalls,
        };
      });
      assert.ok(
        afterProbe.probeAllCalls >= 1,
        `expected ssh_host_probe_all to run on online wake even when sidebar is on Local (got ${afterProbe.probeAllCalls})`,
      );

      // Guest must receive disconnectReason: 'dropped' (NOT 'explicit')!
      const droppedUpdate = await localFrame.evaluate(() => {
        const updates = ((window as unknown as { __hostUpdates?: Array<{ hosts: Array<Record<string, unknown>> }> }).__hostUpdates || []);
        for (const u of updates) {
          const mac = u.hosts?.find((x) => x.id === 'host-macmini');
          if (mac && mac.connected === false) return mac;
        }
        return null;
      });
      assert.ok(droppedUpdate, 'expected hosts-updated with Mac mini connected=false');
      assert.equal(droppedUpdate.disconnectReason, 'dropped');

      // Advance clock past first background backoff (2000ms) -> background auto-reconnect must fire!
      await h.page.clock.runFor(2500);

      const afterReconnect = await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: { sshConnected: boolean; sshActiveHostId: string | null; sshBackgroundConnectCalls: number };
        }).__TEST_TAURI__;
        return {
          sshConnected: mock.sshConnected,
          sshActiveHostId: mock.sshActiveHostId,
          bgConnectCalls: mock.sshBackgroundConnectCalls,
        };
      });
      assert.ok(
        afterReconnect.bgConnectCalls >= 1,
        `expected background auto-reconnect with activateSidebar:false (got ${afterReconnect.bgConnectCalls})`,
      );
      assert.equal(afterReconnect.sshConnected, true, 'background tunnel must be restored');
      assert.equal(afterReconnect.sshActiveHostId, null, 'background reconnect must NOT hijack sidebar away from Local');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 18 (Finding #1): foreground SSH auto-reconnect continues retrying even while another background SSH tunnel is live', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Add a second live background SSH tunnel while active host (host-macmini) drops and fails 1st retry.
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshListError: string | null;
            sshConnectErrorQueue: string[];
            extraHosts: Array<Record<string, unknown>>;
          };
        }).__TEST_TAURI__;
        mock.extraHosts = [
          {
            id: 'host-bg-live',
            name: 'BG Live Server',
            ssh_target: 'ops@bg-live.local',
            ssh_port: 22,
            remote_port: 19701,
            has_saved_token: true,
            last_connected_at: null,
            connected: true,
            local_port: 29999,
            active_origin: 'http://127.0.0.1:29999',
          },
        ];
        mock.sshConnected = false;
        mock.sshListError = 'SSH 隧道已断开';
        // First auto-reconnect fails transiently, second succeeds!
        mock.sshConnectErrorQueue = ['temporary network timeout'];
      });

      // Health poll detects active host drop -> schedules 1st auto-reconnect at +2000ms.
      await h.page.clock.runFor(5200);
      assert.equal((await h.snapshot()).sshConnectCalls, 1, 'initial connect count before auto-reconnect');

      // Advance past 1st backoff (2000ms) -> 1st retry fires and fails, MUST schedule 2nd retry despite host-bg-live being connected!
      await h.page.clock.runFor(2200);
      assert.equal((await h.snapshot()).sshConnectCalls, 2, '1st foreground auto-reconnect should fire');

      // Advance past 2nd backoff (5000ms) -> 2nd retry fires and succeeds!
      await h.page.clock.runFor(5200);
      const afterSecondRetry = await h.snapshot();
      const mockConnected = await h.page.evaluate(
        () => (window as unknown as { __TEST_TAURI__: { sshConnected: boolean } }).__TEST_TAURI__.sshConnected,
      );
      assert.equal(afterSecondRetry.sshConnectCalls, 3, '2nd foreground auto-reconnect must NOT stall when background tunnel exists');
      assert.equal(mockConnected, true, 'foreground SSH host must recover on 2nd auto-reconnect');
      assert.equal(afterSecondRetry.switcherState, 'online', 'switcher must show online after foreground recovery');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 19 (Finding #2): explicit disconnect/delete during in-flight background SSH reconnect cancels and reaps late-resolving tunnel', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Move to Local terminal keeping Mac mini connected in background, then drop Mac mini so background reconnect starts.
      const localOrigin = `http://127.0.0.1:${localGuestPort}`;
      await h.page.click('[data-nav-id="terminal"]');
      await h.page.clock.runFor(400);
      await h.page.waitForFunction(
        (expectedOrigin: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(frame && frame.src && new URL(frame.src).origin === expectedOrigin);
        },
        localOrigin,
        { timeout: 5000, polling: 20 },
      );
      await h.page.clock.runFor(600);
      await h.page.click('#sidebar-host-switcher');
      await h.page.click('[data-host-choice="local"]');
      await h.page.clock.runFor(400);

      // Drop Mac mini and hold the upcoming background ssh_host_connect in flight!
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshListError: string | null;
            holdConnect: boolean;
            sshCancelConnectCalls: string[];
            sshDisconnectHostIds: string[];
          };
        }).__TEST_TAURI__;
        mock.sshConnected = false;
        mock.sshListError = 'SSH 隧道已断开';
        mock.holdConnect = true;
        mock.sshCancelConnectCalls = [];
        mock.sshDisconnectHostIds = [];
        window.dispatchEvent(new Event('online'));
      });
      await h.page.clock.runFor(200);
      // Advance past 2000ms backoff so connectSshHostInBackground enters in-flight state!
      await h.page.clock.runFor(2300);

      const pendingState = await h.page.evaluate(() => {
        const mock = (window as unknown as { __TEST_TAURI__: { connectPending: boolean } }).__TEST_TAURI__;
        return { connectPending: mock.connectPending };
      });
      assert.equal(pendingState.connectPending, true, 'background ssh_host_connect must be in flight');

      // While background reconnect is in flight, user opens host menu and clicks 取消 (cancel) / or deletes host!
      // Test explicit delete via menu arm + confirm while background connect is still in flight.
      await h.page.click('#sidebar-host-switcher');
      await h.page.waitForFunction(
        () => !document.getElementById('sidebar-host-menu')?.hidden,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      // Verify Cancel button is shown and clicking delete (or cancel) triggers ssh_host_cancel_connect!
      await h.page.click('[data-cancel-ssh-host="host-macmini"]');
      await h.page.clock.runFor(100);

      // Now simulate the cancelled backend ssh_host_connect racing and resolving late!
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: { resolveConnectFn: ((err?: string) => void) | null };
        }).__TEST_TAURI__;
        mock.resolveConnectFn?.();
      });
      await h.page.clock.runFor(200);

      const afterRace = await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshCancelConnectCalls: string[];
            sshDisconnectHostIds: string[];
          };
        }).__TEST_TAURI__;
        return {
          sshConnected: mock.sshConnected,
          cancelCalls: [...mock.sshCancelConnectCalls],
          disconnectHostIds: [...mock.sshDisconnectHostIds],
        };
      });
      assert.ok(
        afterRace.cancelCalls.includes('host-macmini'),
        `must invoke ssh_host_cancel_connect for host-macmini (got ${JSON.stringify(afterRace.cancelCalls)})`,
      );
      assert.ok(
        afterRace.disconnectHostIds.includes('host-macmini'),
        `late-resolving cancelled background connect must immediately reap via ssh_host_disconnect (got ${JSON.stringify(afterRace.disconnectHostIds)})`,
      );
      assert.equal(afterRace.sshConnected, false, 'reaped background tunnel must stay disconnected');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('Scenario 20 (Finding #3): non-destructive switch from dropped active SSH host to Local hands off auto-reconnect to background', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const h = await createHarness();
    try {
      const initialFrame = await h.connectMacMini();
      await h.releaseSshWorkspaceReady(initialFrame);
      await h.page.clock.runFor(1500);

      // Drop active SSH host Mac mini.
      await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshListError: string | null;
            sshBackgroundConnectCalls: number;
          };
        }).__TEST_TAURI__;
        mock.sshConnected = false;
        mock.sshListError = 'SSH 隧道已断开';
        mock.sshBackgroundConnectCalls = 0;
      });
      // Let health poll detect the drop (populates droppedHostIds + schedules foreground auto-reconnect).
      await h.page.clock.runFor(5200);
      assert.equal((await h.snapshot()).sshConnectCalls, 1);

      // Non-destructively switch sidebar to Local via host switcher menu (disconnectActive: false).
      await h.page.click('#sidebar-host-switcher');
      await h.page.click('[data-host-choice="local"]');
      await h.page.clock.runFor(400);

      // Advance clock past background reconnect backoff (2000ms) -> background auto-reconnect MUST fire and restore Mac mini!
      await h.page.clock.runFor(2500);

      const afterHandoff = await h.page.evaluate(() => {
        const mock = (window as unknown as {
          __TEST_TAURI__: {
            sshConnected: boolean;
            sshActiveHostId: string | null;
            sshBackgroundConnectCalls: number;
          };
        }).__TEST_TAURI__;
        return {
          sshConnected: mock.sshConnected,
          sshActiveHostId: mock.sshActiveHostId,
          bgConnectCalls: mock.sshBackgroundConnectCalls,
        };
      });
      assert.ok(
        afterHandoff.bgConnectCalls >= 1,
        `non-destructive switch to Local must schedule background reconnect for dropped active host (got ${afterHandoff.bgConnectCalls})`,
      );
      assert.equal(afterHandoff.sshConnected, true, 'dropped host must recover in background after switching to Local');
      assert.equal(afterHandoff.sshActiveHostId, null, 'background recovery must keep sidebar on Local');

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });
});
