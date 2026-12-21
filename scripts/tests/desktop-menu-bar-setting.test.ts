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

interface PlaywrightResponse {
  status(): number;
  url(): string;
}

interface PlaywrightFrame {
  url(): string;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
}

interface PlaywrightLocator {
  screenshot(options: { path: string }): Promise<unknown>;
}

interface PlaywrightPage {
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
  locator(selector: string): PlaywrightLocator;
  screenshot(options: { path: string }): Promise<unknown>;
  on(event: 'console', listener: (msg: PlaywrightConsoleMessage) => void): void;
  on(event: 'pageerror', listener: (err: Error) => void): void;
  on(event: 'response', listener: (res: PlaywrightResponse) => void): void;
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

interface MenuBarUiSnapshot {
  theme: string;
  generalTitle: string;
  rowHidden: boolean;
  rowDisplay: string;
  labelText: string;
  hintText: string;
  checked: boolean;
  disabled: boolean;
  errorHidden: boolean;
  errorText: string;
  switchWidth: number;
  switchHeight: number;
  switchBg: string;
  switchThumbBg: string;
  metaRight: number;
  switchLeft: number;
  panelOverflowX: boolean;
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

function createMockGuestServer(): http.Server {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(`<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<body>
<script>
window.parent.postMessage({ type: 'workspace-ready', page: 'overview' }, '*');
</script>
</body>
</html>`);
  });
}

const resolved = resolvePlaywrightBrowserType();

describe('desktop menu bar residency setting (Playwright)', () => {
  let browser: PlaywrightBrowser | null = null;
  let shellServer: http.Server | null = null;
  let guestServer: http.Server | null = null;
  let shellOrigin = '';
  let guestOrigin = '';
  let guestPort = 0;

  before(async () => {
    if (!resolved.browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 set, but ${resolved.skipReason}`);
      }
      return;
    }

    shellServer = createDesktopShellServer();
    guestServer = createMockGuestServer();
    const [shellPort, localPort] = await Promise.all([
      listenServer(shellServer),
      listenServer(guestServer),
    ]);
    shellOrigin = `http://127.0.0.1:${shellPort}`;
    guestPort = localPort;
    guestOrigin = `http://127.0.0.1:${localPort}`;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await Promise.all([closeServer(shellServer), closeServer(guestServer)]);
  });

  async function openSettingsGeneral(opts?: {
    initialEnabled?: boolean;
    supported?: boolean;
    initialAppearance?: 'light' | 'dark';
    failNextSave?: boolean;
  }) {
    assert.ok(browser, 'browser must be initialized');
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const httpErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    page.on('response', (res) => {
      if (res.status() >= 400) httpErrors.push(`${res.status()} ${res.url()}`);
    });

    await page.addInitScript(
      (cfg: {
        guestOrigin: string;
        guestPort: number;
        initialEnabled: boolean;
        supported: boolean;
        initialAppearance: 'light' | 'dark';
        failNextSave: boolean;
      }) => {
        if (window.self !== window.top) return;

        // Persist across page reloads within the same context via sessionStorage.
        const savedEnabledRaw = sessionStorage.getItem('__test_menu_bar_enabled');
        const savedAppearanceRaw = sessionStorage.getItem('__test_appearance');
        const state = {
          enabled: savedEnabledRaw === null ? cfg.initialEnabled : savedEnabledRaw === 'true',
          supported: cfg.supported,
          appearance: (savedAppearanceRaw as 'light' | 'dark' | null) ?? cfg.initialAppearance,
          failNextSave: cfg.failNextSave,
          calls: [] as Array<{ enabled?: boolean }>,
          statusUpdates: [] as Array<Record<string, unknown>>,
          updateCheckForces: [] as boolean[],
        };

        (window as unknown as Record<string, unknown>).__MENU_BAR_MOCK__ = state;
        (window as unknown as Record<string, unknown>).__TAURI__ = {
          event: { listen: async () => () => {} },
          core: {
            invoke: async (cmd: string, args?: Record<string, unknown>) => {
              switch (cmd) {
                case 'desktop_appearance': {
                  const mode = args?.mode;
                  if (mode === 'light' || mode === 'dark' || mode === 'system') {
                    state.appearance = mode === 'dark' ? 'dark' : 'light';
                    sessionStorage.setItem('__test_appearance', state.appearance);
                  }
                  return state.appearance;
                }
                case 'desktop_menu_bar': {
                  const enabled = args?.enabled;
                  state.calls.push(typeof enabled === 'boolean' ? { enabled } : {});
                  if (typeof enabled === 'boolean') {
                    if (state.failNextSave) {
                      state.failNextSave = false;
                      throw '无法保存窗口偏好：磁盘只读';
                    }
                    state.enabled = enabled;
                    sessionStorage.setItem('__test_menu_bar_enabled', String(enabled));
                  }
                  return { enabled: state.enabled, supported: state.supported };
                }
                case 'desktop_update_menu_bar_status': {
                  if (args?.status && typeof args.status === 'object') {
                    state.statusUpdates.push(args.status as Record<string, unknown>);
                  }
                  return null;
                }
                case 'host_target_get':
                case 'host_start_local':
                  return {
                    mode: 'local_host',
                    active_url: cfg.guestOrigin,
                    token: 'test-token',
                    bind: `127.0.0.1:${cfg.guestPort}`,
                    healthy: true,
                  };
                case 'ssh_hosts_list':
                  return {
                    hosts: [],
                    active_host_id: null,
                    active_origin: null,
                    connected: false,
                    error: null,
                    ssh_aliases: [],
                  };
                case 'host_update_check':
                  state.updateCheckForces.push(Boolean(args?.force));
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
                  throw new Error(`Unexpected Tauri invoke in menu-bar test: ${cmd}`);
              }
            },
          },
        };
      },
      {
        guestOrigin,
        guestPort,
        initialEnabled: opts?.initialEnabled ?? true,
        supported: opts?.supported ?? true,
        initialAppearance: opts?.initialAppearance ?? 'light',
        failNextSave: opts?.failNextSave ?? false,
      },
    );

    async function navigateToGeneralSettings() {
      await page.goto(`${shellOrigin}/vm.html?page=settings`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => {
          const tab = document.getElementById('settings-tab-general');
          const panel = document.getElementById('settings');
          return Boolean(tab && panel && !panel.hidden);
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await page.click('#settings-tab-general');
      await page.waitForFunction(
        () => {
          const panel = document.getElementById('settings-panel-general');
          const toggle = document.getElementById('keep-in-menu-bar') as HTMLInputElement | null;
          const row = document.getElementById('menu-bar-row');
          return Boolean(panel && !panel.hidden && toggle && (!toggle.disabled || row?.hidden));
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
    }

    await navigateToGeneralSettings();

    async function snapshot(): Promise<MenuBarUiSnapshot> {
      return page.evaluate(() => {
        const panel = document.getElementById('host-general-panel')!;
        const title = document.getElementById('host-general-title')!;
        const row = document.getElementById('menu-bar-row')!;
        const label = row.querySelector<HTMLLabelElement>('label[for="keep-in-menu-bar"]')!;
        const hint = document.getElementById('keep-in-menu-bar-hint')!;
        const meta = row.querySelector<HTMLElement>('.settings-row-meta')!;
        const toggle = document.getElementById('keep-in-menu-bar') as HTMLInputElement;
        const error = document.getElementById('menu-bar-error')!;
        const toggleRect = toggle.getBoundingClientRect();
        const metaRect = meta.getBoundingClientRect();
        return {
          theme: document.documentElement.dataset.theme || '',
          generalTitle: (title.textContent || '').trim(),
          rowHidden: row.hidden,
          rowDisplay: getComputedStyle(row).display,
          labelText: (label.textContent || '').trim(),
          hintText: (hint.textContent || '').trim(),
          checked: toggle.checked,
          disabled: toggle.disabled,
          errorHidden: error.hidden,
          errorText: (error.textContent || '').trim(),
          switchWidth: Math.round(toggleRect.width),
          switchHeight: Math.round(toggleRect.height),
          switchBg: getComputedStyle(toggle).backgroundColor,
          switchThumbBg: getComputedStyle(toggle, '::before').backgroundColor,
          metaRight: Math.round(metaRect.right),
          switchLeft: Math.round(toggleRect.left),
          panelOverflowX: panel.scrollWidth > panel.clientWidth + 1,
        };
      });
    }

    async function mockCalls(): Promise<Array<{ enabled?: boolean }>> {
      return page.evaluate(
        () =>
          (window as unknown as { __MENU_BAR_MOCK__: { calls: Array<{ enabled?: boolean }> } })
            .__MENU_BAR_MOCK__.calls,
      );
    }

    function assertNoErrors() {
      assert.deepEqual(consoleErrors, [], `unexpected console.error: ${consoleErrors.join(' | ')}`);
      assert.deepEqual(pageErrors, [], `unexpected pageerror: ${pageErrors.join(' | ')}`);
      assert.deepEqual(httpErrors, [], `unexpected HTTP >=400: ${httpErrors.join(' | ')}`);
    }

    async function cleanup() {
      await page.close();
      await context.close();
    }

    return { page, navigateToGeneralSettings, snapshot, mockCalls, assertNoErrors, cleanup };
  }

  it('renders checked by default, persists toggle across reload, and renders cleanly in Light & Dark themes', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    const h = await openSettingsGeneral({ initialEnabled: true, supported: true, initialAppearance: 'light' });
    try {
      const initial = await h.snapshot();
      assert.equal(initial.theme, 'light');
      assert.equal(initial.generalTitle, '外观与窗口');
      assert.equal(initial.rowHidden, false);
      assert.equal(initial.rowDisplay, 'flex');
      assert.equal(initial.labelText, '关闭窗口后常驻菜单栏');
      assert.equal(
        initial.hintText,
        '关闭窗口时隐藏到菜单栏，终端和服务继续在后台运行；关闭此选项则窗口关闭后保留在程序坞。',
      );
      assert.ok(!initial.hintText.includes('·'), 'helper copy must not contain decorative middle dots');
      assert.equal(initial.checked, true, 'must default to checked (ON)');
      assert.equal(initial.disabled, false);
      assert.equal(initial.errorHidden, true);
      assert.equal(initial.switchWidth, 38);
      assert.equal(initial.switchHeight, 22);
      assert.ok(initial.switchLeft > initial.metaRight, 'switch must sit cleanly to the right of copy');
      assert.equal(initial.panelOverflowX, false, 'panel must not overflow horizontally in Light theme');

      const shotDir = process.env.MENU_BAR_SCREENSHOT_DIR;
      if (shotDir) {
        fs.mkdirSync(shotDir, { recursive: true });
        await h.page.locator('#host-general-panel').screenshot({
          path: path.join(shotDir, 'menu-bar-light-on.png'),
        });
      }

      // Toggle OFF and confirm desktop_menu_bar({ enabled: false }) is invoked and track color updates.
      await h.page.click('#keep-in-menu-bar');
      await h.page.waitForFunction(
        (prevBg: string) => {
          const el = document.getElementById('keep-in-menu-bar') as HTMLInputElement | null;
          return Boolean(
            el && !el.disabled && !el.checked && getComputedStyle(el).backgroundColor !== prevBg,
          );
        },
        initial.switchBg,
        { timeout: 3000, polling: 20 },
      );
      await new Promise((r) => setTimeout(r, 200));

      const toggledOff = await h.snapshot();
      assert.equal(toggledOff.checked, false);
      assert.notEqual(
        toggledOff.switchBg,
        initial.switchBg,
        'unchecked switch track must be visually distinct from checked state in Light theme',
      );
      assert.deepEqual(await h.mockCalls(), [{}, { enabled: false }]);

      if (shotDir) {
        await h.page.locator('#host-general-panel').screenshot({
          path: path.join(shotDir, 'menu-bar-light-off.png'),
        });
      }

      // Reload page to verify persisted OFF state survives restart.
      await h.navigateToGeneralSettings();
      const afterReload = await h.snapshot();
      assert.equal(afterReload.checked, false, 'toggled OFF state must persist across reload');

      // Switch to Dark theme and verify layout + checked/unchecked contrast.
      await h.page.click('#appearance input[value="dark"]');
      await h.page.waitForFunction(
        () => {
          const fs = document.getElementById('appearance') as HTMLFieldSetElement | null;
          return Boolean(document.documentElement.dataset.theme === 'dark' && fs && !fs.disabled);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await new Promise((r) => setTimeout(r, 200));

      const darkOff = await h.snapshot();
      assert.equal(darkOff.theme, 'dark');
      assert.equal(darkOff.checked, false);
      assert.equal(darkOff.switchWidth, 38);
      assert.equal(darkOff.switchHeight, 22);
      assert.ok(darkOff.switchLeft > darkOff.metaRight);
      assert.equal(darkOff.panelOverflowX, false, 'panel must not overflow horizontally in Dark theme');

      if (shotDir) {
        await h.page.locator('#host-general-panel').screenshot({
          path: path.join(shotDir, 'menu-bar-dark-off.png'),
        });
      }

      // Toggle back ON in Dark theme.
      await h.page.click('#keep-in-menu-bar');
      await h.page.waitForFunction(
        (prevBg: string) => {
          const el = document.getElementById('keep-in-menu-bar') as HTMLInputElement | null;
          return Boolean(
            el && !el.disabled && el.checked && getComputedStyle(el).backgroundColor !== prevBg,
          );
        },
        darkOff.switchBg,
        { timeout: 3000, polling: 20 },
      );
      await new Promise((r) => setTimeout(r, 200));

      const darkOn = await h.snapshot();
      assert.equal(darkOn.theme, 'dark');
      assert.equal(darkOn.checked, true);
      assert.notEqual(
        darkOn.switchBg,
        darkOff.switchBg,
        'checked switch track must be visually distinct from unchecked state in Dark theme',
      );
      assert.notEqual(
        darkOn.switchThumbBg,
        darkOn.switchBg,
        'checked switch thumb must contrast with track in Dark theme',
      );
      assert.equal(
        darkOn.switchThumbBg,
        'rgb(32, 32, 32)',
        'checked switch thumb must use --on-accent dark color in Dark theme',
      );

      if (shotDir) {
        await h.page.locator('#host-general-panel').screenshot({
          path: path.join(shotDir, 'menu-bar-dark-on.png'),
        });
      }

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('reverts switch and surfaces inline error when persistence fails', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    const h = await openSettingsGeneral({
      initialEnabled: true,
      supported: true,
      failNextSave: true,
    });
    try {
      await h.page.click('#keep-in-menu-bar');
      await h.page.waitForFunction(
        () => {
          const el = document.getElementById('keep-in-menu-bar') as HTMLInputElement | null;
          const err = document.getElementById('menu-bar-error');
          return Boolean(el && !el.disabled && err && !err.hidden);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const snap = await h.snapshot();
      assert.equal(snap.checked, true, 'switch must revert to last saved value on save error');
      assert.equal(snap.errorHidden, false);
      assert.match(snap.errorText, /无法保存窗口偏好/);
      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('hides the menu bar setting row on non-macOS platforms', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    const h = await openSettingsGeneral({ supported: false });
    try {
      const snap = await h.snapshot();
      assert.equal(snap.rowHidden, true);
      assert.equal(snap.rowDisplay, 'none');
      assert.equal(snap.generalTitle, '外观');
      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });

  it('syncs runtime/terminal status to menu bar and routes check-updates cleanly', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    const h = await openSettingsGeneral({ initialEnabled: true, supported: true });
    try {
      // Wait for initial running=true menu bar status sync.
      await h.page.waitForFunction(
        () => {
          const mock = (window as unknown as { __MENU_BAR_MOCK__: { statusUpdates: Array<{ running?: boolean }> } })
            .__MENU_BAR_MOCK__;
          return mock.statusUpdates.some((s) => s.running === true);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Menu bar "打开终端" routes via window.modelcatOpenPage('terminal') -> loads guest iframe.
      await h.page.evaluate(() => {
        (window as unknown as { modelcatOpenPage?: (dest: string, sec?: string) => void }).modelcatOpenPage?.(
          'terminal',
        );
      });
      await h.page.waitForFunction(
        () => document.body.hasAttribute('data-guest-visible'),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Post a real terminal-badge postMessage from the guest iframe -> menu bar status receives exact counts.
      const guestOrigin = `http://127.0.0.1:${guestPort}`;
      const guestFrame = h.page.frames().find((f) => f.url().startsWith(guestOrigin));
      assert.ok(guestFrame, `expected guest iframe for ${guestOrigin}`);
      await guestFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'terminal-badge',
            count: 3,
            unread: true,
            blockedCount: 1,
            workingCount: 1,
            doneCount: 1,
          },
          '*',
        );
      });

      await h.page.waitForFunction(
        () => {
          const mock = (
            window as unknown as {
              __MENU_BAR_MOCK__: { statusUpdates: Array<{ terminal_blocked_count?: number }> };
            }
          ).__MENU_BAR_MOCK__;
          return mock.statusUpdates.some((s) => s.terminal_blocked_count === 1);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const latestStatus = await h.page.evaluate(() => {
        const mock = (
          window as unknown as {
            __MENU_BAR_MOCK__: { statusUpdates: Array<Record<string, unknown>> };
          }
        ).__MENU_BAR_MOCK__;
        return mock.statusUpdates[mock.statusUpdates.length - 1];
      });
      assert.equal(latestStatus.running, true);
      assert.equal(latestStatus.ssh_host_name, null);
      assert.equal(latestStatus.terminal_count, 3);
      assert.equal(latestStatus.terminal_blocked_count, 1);
      assert.equal(latestStatus.terminal_working_count, 1);
      assert.equal(latestStatus.terminal_done_count, 1);

      // Menu bar "检查更新…" invokes window.modelcatOpenPage('settings', 'check-updates') -> opens Update tab & forces check.
      await h.page.evaluate(() => {
        (window as unknown as { modelcatOpenPage?: (dest: string, sec?: string) => void }).modelcatOpenPage?.(
          'settings',
          'check-updates',
        );
      });
      await h.page.waitForFunction(
        () => {
          const panel = document.querySelector<HTMLElement>('[data-settings-panel="update"]');
          const mock = (window as unknown as { __MENU_BAR_MOCK__: { updateCheckForces: boolean[] } })
            .__MENU_BAR_MOCK__;
          return Boolean(panel && !panel.hidden && mock.updateCheckForces.includes(true));
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      h.assertNoErrors();
    } finally {
      await h.cleanup();
    }
  });
});
