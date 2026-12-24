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

interface PlaywrightPage {
  addInitScript<A = undefined>(fn: (arg: A) => void, arg?: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  hover(selector: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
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
      skipReason: 'Playwright module not installed (set PLAYWRIGHT_MODULE_PATH or install playwright)',
    };
  }

  const order: Array<PlaywrightBrowserType | undefined> = [pw.webkit, pw.chromium, pw.firefox];
  for (const candidate of order) {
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
    skipReason: 'No Playwright browser binary found on disk (check PLAYWRIGHT_BROWSERS_PATH)',
  };
}

const resolved = resolvePlaywrightBrowserType();
const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';

if (!resolved.browserType && requirePlaywright) {
  throw new Error(`REQUIRE_PLAYWRIGHT=1 but Playwright unavailable: ${resolved.skipReason}`);
}

describe(
  'v0.3.5 Track 3 UI/Visual Polish (Playwright WebKit E2E)',
  { skip: resolved.browserType ? false : (resolved.skipReason ?? 'Playwright unavailable') },
  () => {
    let browser: PlaywrightBrowser;
    let server: http.Server;
    let baseUrl = '';

    const nowSec = Math.floor(Date.now() / 1000);

    const mockConnections = [
      {
        id: 'conn-agy-1',
        label: 'Antigravity',
        protocol: 'antigravity',
        source_kind: 'oauth_antigravity',
        oauth: true,
        enabled: true,
        models: [{ id: 'gemini-4-neon', name: 'gemini-4-neon' }],
      },
      {
        id: 'conn-cat-1',
        label: 'CAT 平台',
        protocol: 'cat_platform',
        enabled: true,
        base: 'https://token.opendot.pro',
        models: [{ id: 'claude-sonnet-4-5', name: 'claude-sonnet-4-5' }],
      },
    ];

    const mockRecords = [
      {
        id: 'req-polish-1',
        at: nowSec - 60,
        model: 'claude-sonnet-4-5',
        source_id: 'conn-cat-1',
        source_label: 'CAT 平台',
        use_kind: 'local',
        status: 'ok',
        http_status: 200,
        duration_ms: 1420,
        input_tokens: 18420,
        output_tokens: 2350,
        cache_tokens: 12500,
        total_tokens: 20770,
        upstream_bytes_in: 64200,
        upstream_bytes_out: 18400,
        endpoint: 'https://token.opendot.pro/v1/messages',
      },
    ];

    before(async () => {
      server = http.createServer((req, res) => {
        const parsed = new URL(req.url || '/', 'http://127.0.0.1');
        const pathname = parsed.pathname;

        if (pathname === '/api/status') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              connections: mockConnections,
              records: mockRecords,
              config: {
                local_api_key: 'mc-test-local-key',
                listen_port: 19701,
                upstream_proxy: 'auto',
                proxy_mode: 'rules',
                concurrency: 4,
              },
              runtime: {
                running: true,
                connection: 'online',
                active: 0,
                version: '0.3.5',
                now: nowSec,
                gw_bytes_in: 412800,
                gw_bytes_out: 196400,
              },
              binding: { node_id: 'node-test-1', gateway_url: 'https://token.opendot.pro' },
              private_bridge_enabled_count: 1,
              local_models: ['gemini-4-neon', 'claude-sonnet-4-5'],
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
              active: 0,
              requests: [],
              recent: mockRecords,
              gateway: { connection: 'online', now: nowSec },
            }),
          );
          return;
        }

        if (pathname.startsWith('/api/traffic/')) {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          // Trailing single zero-cliff sample right at `nowSec` after active traffic
          res.end(
            JSON.stringify({
              now: nowSec,
              samples: [
                { start: nowSec - 90, end: nowSec - 60, rx: 1200, tx: 600 },
                { start: nowSec - 60, end: nowSec - 30, rx: 2400, tx: 900 },
                { start: nowSec - 30, end: nowSec - 5, rx: 1800, tx: 750 },
                { start: nowSec - 5, end: nowSec, rx: 0, tx: 0 },
              ],
              latest: { rx: 1800, tx: 750 },
              totals: { rx: 524288, tx: 262144 },
            }),
          );
          return;
        }

        if (pathname.startsWith('/api/token-usage/')) {
          const step = 60;
          const start = Math.floor(nowSec / step) * step - 240;
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              now: nowSec,
              start,
              end: start + 300,
              step,
              rows: [
                [start, 2, 1200, 400, 300],
                [start + 60, 3, 2400, 800, 600],
                [start + 120, 1, 1800, 600, 400],
                [start + 180, 2, 2200, 700, 500],
                // Current incomplete bucket at start + 240 has 0 tokens
              ],
            }),
          );
          return;
        }

        if (pathname === '/api/request-history') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              items: mockRecords,
              next: null,
              counts: [{ source: 'CAT 平台', count: 1, failed: 0 }],
            }),
          );
          return;
        }

        if (pathname === '/api/cat-relay/config') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ready: true, gateway_url: 'https://token.opendot.pro' }));
          return;
        }

        if (pathname === '/api/cat-relay/regions') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              enabled: true,
              configured: true,
              default_region: 'jp-tokyo',
              regions: [{ id: 'jp-tokyo', label: '日本 · 东京', count: 2 }],
            }),
          );
          return;
        }

        if (pathname === '/api/cat-relay/profile') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              ok: true,
              mode: 'anytls',
              tier: 'dedicated',
              region: 'jp-tokyo',
              singbox_ready: true,
            }),
          );
          return;
        }

        if (pathname === '/api/terminal/proxy-status') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ available: true, running: true, proxy_url: 'http://127.0.0.1:19888' }));
          return;
        }

        if (pathname === '/api/cat-platform/account-summary') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ configured: true, balance_ok: true, balance_usd: 12.5 }));
          return;
        }

        if (pathname === '/api/launcher/terminals' || pathname === '/api/launcher/cli-status') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ terminals: [], agy: { installed: true }, codex: { installed: true }, claude: { installed: true } }));
          return;
        }

        if (pathname.startsWith('/api/ssh-proxy/')) {
          if (pathname.endsWith('/api/terminal/sessions')) {
            res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ sessions: [] }));
            return;
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({}));
          return;
        }

        if (pathname === '/api/terminal/sessions') {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              sessions: Array.from({ length: 8 }, (_, idx) => ({
                id: `sess-${idx + 1}`,
                title: idx === 0 ? 'agy' : `zsh-${idx + 1}`,
                tool_kind: idx === 0 ? 'agy' : 'shell',
                cwd: `/Users/creek/workspace-long-project-name-${idx + 1}`,
                status: 'running',
                agent_state: 'idle',
                proxy_enabled: idx === 0 ? false : true,
                proxy_region: idx === 0 ? null : 'jp-tokyo',
                cols: 100,
                rows: 30,
              })),
            }),
          );
          return;
        }

        if (pathname.endsWith('/ws-ticket')) {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ticket: 'test-ticket' }));
          return;
        }

        const relPath = pathname === '/' ? '/index.html' : pathname;
        const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, '');
        const fullPath = path.join(WEB_DIR, safePath);
        if (fullPath.startsWith(WEB_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const ext = path.extname(fullPath).toLowerCase();
          res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
          fs.createReadStream(fullPath).pipe(res);
          return;
        }
        res.writeHead(404);
        res.end('Not Found');
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      browser = await resolved.browserType!.launch({ headless: true });
    });

    after(async () => {
      await browser?.close();
      await new Promise<void>((resolve) => server?.close(() => resolve()));
    });

    it('Item 1 & 4 & 5: Desktop Host (vm.html) egress error/region/copy, SSH popover width/dedupe, Settings button border & switch colors', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 } });
      const page = await ctx.newPage();

      await page.addInitScript((origin: string) => {
        if (window.self !== window.top) return;
        const getProfileMode = () => sessionStorage.getItem('__test_profile_mode') || 'active';
        const listeners: Record<string, Array<(ev: { payload: unknown }) => void>> = {};
        const sshHosts = [
          {
            id: 'ssh-dup',
            name: 'creek@creek.taild7b423.ts.net',
            ssh_target: 'creek@creek.taild7b423.ts.net',
            ssh_port: 22,
            connected: true,
          },
          {
            id: 'ssh-port',
            name: 'ops@prod.example.com',
            ssh_target: 'ops@prod.example.com',
            ssh_port: 2222,
            connected: false,
          },
          {
            id: 'ssh-alias',
            name: 'Mac Mini',
            ssh_target: 'creek@macmini.local',
            ssh_port: 22,
            connected: false,
          },
        ];
        (window as unknown as Record<string, unknown>).__TAURI__ = {
          core: {
            invoke: async (cmd: string) => {
              switch (cmd) {
                case 'desktop_appearance':
                  return 'light';
                case 'desktop_menu_bar':
                  return { enabled: true, supported: true };
                case 'host_native_terminal_supported':
                  return true;
                case 'desktop_update_menu_bar_status':
                  return null;
                case 'host_target_get':
                case 'host_start_local':
                  return {
                    mode: 'local_host',
                    active_url: origin,
                    token: 'test-token',
                    bind: '127.0.0.1:19701',
                    healthy: true,
                  };
                case 'ssh_hosts_list':
                  return {
                    hosts: sshHosts,
                    active_host_id: null,
                    active_origin: null,
                    connected: false,
                    error: null,
                    ssh_aliases: [],
                  };
                case 'host_cat_relay_config_get':
                  return {
                    has_api_key: true,
                    ready: true,
                    bound: true,
                    gateway_url: 'https://token.opendot.pro',
                    effective_gateway_url: 'https://token.opendot.pro',
                    api_key_masked: 'sk-***1234',
                  };
                case 'host_cat_relay_regions':
                  return {
                    ok: true,
                    enabled: true,
                    configured: true,
                    default_region: 'jp-tokyo',
                    regions: [{ id: 'jp-tokyo', label: '日本 · 东京', count: 2 }],
                  };
                case 'host_cat_relay_profile':
                  if (getProfileMode() === 'error') {
                    return { ok: false, mode: 'error', error: '无法连接出口状态接口' };
                  }
                  return {
                    ok: true,
                    mode: 'anytls',
                    tier: 'dedicated',
                    region: 'jp-tokyo',
                    singbox_ready: true,
                  };
                case 'host_terminal_proxy_status':
                  return { available: true, running: true, proxy_url: 'http://127.0.0.1:19888' };
                case 'host_cat_relay_check':
                  return { ok: true, egress_ip: '203.0.113.10', egress_loc: 'jp-tokyo', latency_ms: 42 };
                case 'host_cat_account_summary':
                  return { configured: true, balance_ok: true, balance_usd: 10.0 };
                case 'host_workspace_config_get':
                  return { concurrency: 4, proxy_mode: 'auto', connections: [] };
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
                case 'host_update_check':
                  return {
                    current_version: '0.3.5',
                    latest_version: '0.3.5',
                    update_available: false,
                    can_apply: false,
                    platform_supported: true,
                  };
                default:
                  return {};
              }
            },
          },
          event: {
            listen: async (name: string, cb: (ev: { payload: unknown }) => void) => {
              (listeners[name] ||= []).push(cb);
              return () => {};
            },
          },
        };
      }, baseUrl);

      await page.goto(`${baseUrl}/vm.html?page=egress`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => {
          const t = document.getElementById('host-egress-title')?.textContent?.trim();
          return Boolean(t && t !== '固定出口');
        },
        undefined,
        { timeout: 6000, polling: 30 },
      );

      // Item 1: Active region localized to '日本 东京' (no JP-TOKYO, no middle dot U+00B7) + unified copy + switch green ON accent
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
          const termSwitch = document.getElementById('host-egress-terminal-default') as HTMLInputElement | null;
          if (termSwitch) termSwitch.checked = true;
        }, theme);
        await new Promise((r) => setTimeout(r, 200));
        const egressSwitchCheck = await page.evaluate(() => {
          const termSwitch = document.getElementById('host-egress-terminal-default') as HTMLInputElement;
          const probe = document.createElement('div');
          probe.style.backgroundColor = 'var(--signal)';
          document.body.append(probe);
          const signalRgb = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return { bg: getComputedStyle(termSwitch).backgroundColor, signalRgb };
        });
        assert.equal(egressSwitchCheck.bg, egressSwitchCheck.signalRgb, `${theme}: egress switch ON must use --signal`);
      }
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'light';
      });
      const activeEgress = await page.evaluate(() => {
        const title = document.getElementById('host-egress-title')?.textContent?.trim() || '';
        const badge = document.getElementById('host-egress-seat-badge')?.textContent?.trim() || '';
        const pills = Array.from(document.querySelectorAll('#host-cat-relay-regions-pills .cat-region-pill'))
          .map((el) => el.textContent?.trim() || '');
        const termDefaultLabel = document.querySelector('label[for="host-egress-terminal-default"]')?.textContent?.trim() || '';
        return { title, badge, pills, termDefaultLabel };
      });
      assert.equal(activeEgress.title, '日本 东京');
      assert.ok(!activeEgress.title.includes('\u00b7'), 'Egress title must not contain middle dot');
      assert.ok(activeEgress.pills.every((p) => !p.includes('\u00b7')), `Region pills must not contain middle dot: ${JSON.stringify(activeEgress.pills)}`);
      assert.equal(activeEgress.termDefaultLabel, '内置终端默认开启固定出口');
      assert.ok(!activeEgress.termDefaultLabel.includes('代理分流'));

      // Item 1: Error state must NOT duplicate '连接异常 [连接异常]'
      await page.evaluate(() => {
        sessionStorage.setItem('__test_profile_mode', 'error');
      });
      await page.goto(`${baseUrl}/vm.html?page=egress`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => document.getElementById('host-egress-seat-badge')?.textContent?.trim() === '连接异常',
        undefined,
        { timeout: 6000, polling: 30 },
      );
      const errEgress = await page.evaluate(() => ({
        title: document.getElementById('host-egress-title')?.textContent?.trim(),
        badge: document.getElementById('host-egress-seat-badge')?.textContent?.trim(),
      }));
      assert.equal(errEgress.title, '固定出口');
      assert.equal(errEgress.badge, '连接异常');

      // Item 4: SSH host switcher popover width & deduplicated subtitle
      await page.click('#sidebar-host-switcher');
      await page.waitForFunction(
        () => !document.getElementById('sidebar-host-menu')?.hidden,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const sshMenuCheck = await page.evaluate(() => {
        const menu = document.getElementById('sidebar-host-menu')!;
        const width = menu.getBoundingClientRect().width;
        const rows = Array.from(menu.querySelectorAll<HTMLButtonElement>('[data-ssh-host-id]')).map((btn) => ({
          id: btn.dataset.sshHostId,
          name: btn.querySelector('.ssh-host-menu-name')?.textContent?.trim() || '',
          sub: btn.querySelector('.ssh-host-menu-sub')?.textContent?.trim() ?? null,
        }));
        return { width, rows };
      });
      assert.ok(sshMenuCheck.width >= 310 && sshMenuCheck.width <= 324, `Expected SSH menu width ~312-320px, got ${sshMenuCheck.width}`);
      assert.deepEqual(sshMenuCheck.rows, [
        { id: 'ssh-dup', name: 'creek@creek.taild7b423.ts.net', sub: null },
        { id: 'ssh-port', name: 'ops@prod.example.com', sub: '端口 2222' },
        { id: 'ssh-alias', name: 'Mac Mini', sub: 'creek@macmini.local' },
      ]);

      // Item 5: Settings -> General: Download Dir '更改' button border + Menu Bar switch green ON accent in Light & Dark
      await page.click('#sidebar-host-switcher'); // close menu
      await page.click('[data-page="settings"]');
      await page.waitForFunction(() => !document.getElementById('settings')?.hidden, undefined, { timeout: 3000 });
      await page.click('#settings-tab-general');
      await page.waitForFunction(() => !document.getElementById('settings-panel-general')?.hidden, undefined, { timeout: 3000 });

      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
          const menuSwitch = document.getElementById('keep-in-menu-bar') as HTMLInputElement;
          menuSwitch.checked = true;
        }, theme);
        // Wait past 140ms CSS transition on theme switch
        await new Promise((r) => setTimeout(r, 200));
        const settingsStyle = await page.evaluate(() => {
          const chooseBtn = document.getElementById('download-dir-choose')!;
          const toggleBtn = document.getElementById('target-mode-toggle')!;
          const menuSwitch = document.getElementById('keep-in-menu-bar') as HTMLInputElement;
          const appearanceFieldset = document.getElementById('appearance')!;
          const rendererFieldset = document.getElementById('native-terminal-renderer')!;
          const appearanceCheckedSpan = appearanceFieldset.querySelector<HTMLElement>('input:checked + span')!;
          const rendererCheckedSpan = rendererFieldset.querySelector<HTMLElement>('input:checked + span')!;
          const probe = document.createElement('div');
          probe.style.backgroundColor = 'var(--signal)';
          document.body.append(probe);
          const signalRgb = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return {
            chooseBg: getComputedStyle(chooseBtn).backgroundColor,
            chooseBorder: getComputedStyle(chooseBtn).borderColor,
            toggleBg: getComputedStyle(toggleBtn).backgroundColor,
            toggleBorder: getComputedStyle(toggleBtn).borderColor,
            menuSwitchBg: getComputedStyle(menuSwitch).backgroundColor,
            signalRgb,
            rendererRowHidden: Boolean(document.getElementById('native-terminal-renderer-row')?.hidden),
            appearanceHeight: Math.round(appearanceFieldset.getBoundingClientRect().height),
            rendererHeight: Math.round(rendererFieldset.getBoundingClientRect().height),
            appearanceRadius: getComputedStyle(appearanceFieldset).borderRadius,
            rendererRadius: getComputedStyle(rendererFieldset).borderRadius,
            appearanceSpanHeight: Math.round(appearanceCheckedSpan.getBoundingClientRect().height),
            rendererSpanHeight: Math.round(rendererCheckedSpan.getBoundingClientRect().height),
            appearanceSpanRadius: getComputedStyle(appearanceCheckedSpan).borderRadius,
            rendererSpanRadius: getComputedStyle(rendererCheckedSpan).borderRadius,
            appearanceSpanBorder: getComputedStyle(appearanceCheckedSpan).borderColor,
            rendererSpanBorder: getComputedStyle(rendererCheckedSpan).borderColor,
            appearanceSpanFontSize: getComputedStyle(appearanceCheckedSpan).fontSize,
            rendererSpanFontSize: getComputedStyle(rendererCheckedSpan).fontSize,
          };
        });
        assert.equal(settingsStyle.chooseBg, settingsStyle.toggleBg, `${theme}: 更改 bg must match 编辑`);
        assert.equal(settingsStyle.chooseBorder, settingsStyle.toggleBorder, `${theme}: 更改 border must match 编辑`);
        assert.notEqual(settingsStyle.chooseBorder, 'rgba(0, 0, 0, 0)', `${theme}: 更改 must have visible border`);
        assert.equal(settingsStyle.menuSwitchBg, settingsStyle.signalRgb, `${theme}: menu-bar switch ON must use --signal`);
        assert.equal(settingsStyle.rendererRowHidden, false, `${theme}: #native-terminal-renderer-row must be visible on macOS`);
        assert.equal(settingsStyle.rendererHeight, settingsStyle.appearanceHeight, `${theme}: #native-terminal-renderer height must match #appearance`);
        assert.equal(settingsStyle.rendererRadius, settingsStyle.appearanceRadius, `${theme}: #native-terminal-renderer border-radius must match #appearance`);
        assert.equal(settingsStyle.rendererSpanHeight, settingsStyle.appearanceSpanHeight, `${theme}: renderer segment height must match appearance segment`);
        assert.equal(settingsStyle.rendererSpanRadius, settingsStyle.appearanceSpanRadius, `${theme}: renderer segment border-radius must match appearance segment`);
        assert.equal(settingsStyle.rendererSpanBorder, settingsStyle.appearanceSpanBorder, `${theme}: renderer checked segment border must match appearance`);
        assert.equal(settingsStyle.rendererSpanFontSize, settingsStyle.appearanceSpanFontSize, `${theme}: renderer segment font-size must match appearance`);
      }

      await ctx.close();
    });

    it('Item 1, 2, 3, 5, 6: Standalone workspace (index.html) overview chart/totals, launcher alignment/pill, drawers, request detail tokens, tabbar fade & + menu', async () => {
      const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 } });
      const page = await ctx.newPage();

      await page.addInitScript(() => {
        sessionStorage.setItem('node-token', 'test-token');
      });

      await page.goto(`${baseUrl}/index.html`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => {
          const app = document.getElementById('app');
          const gwIn = document.getElementById('total-gw-in')?.textContent?.trim();
          const rxPath = document.querySelector('#traffic [data-series="rx"]')?.getAttribute('d');
          return Boolean(app && !app.classList.contains('hidden') && gwIn && gwIn !== '—' && rxPath);
        },
        undefined,
        { timeout: 8000, polling: 30 },
      );

      // Item 6: Overview cumulative traffic table + no vertical cliff plunge to y=125 at right edge
      const overviewCheck = await page.evaluate(() => {
        const gwIn = document.getElementById('total-gw-in')?.textContent?.trim() || '';
        const gwOut = document.getElementById('total-gw-out')?.textContent?.trim() || '';
        const upIn = document.getElementById('total-up-in')?.textContent?.trim() || '';
        const upOut = document.getElementById('total-up-out')?.textContent?.trim() || '';
        const rxPath = document.querySelector('#traffic [data-series="rx"]')?.getAttribute('d') || '';
        const txPath = document.querySelector('#traffic [data-series="tx"]')?.getAttribute('d') || '';
        const lastPair = (d: string) => {
          const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
          return nums.length >= 2 ? { x: nums[nums.length - 2], y: nums[nums.length - 1] } : null;
        };
        return { gwIn, gwOut, upIn, upOut, rxEnd: lastPair(rxPath), txEnd: lastPair(txPath) };
      });
      assert.notEqual(overviewCheck.gwIn, '—');
      assert.notEqual(overviewCheck.gwOut, '—');
      assert.notEqual(overviewCheck.upIn, '—');
      assert.notEqual(overviewCheck.upOut, '—');
      assert.ok(overviewCheck.rxEnd && overviewCheck.rxEnd.y < 120, `Expected RX curve NOT to plunge to y=125 (0), got ${JSON.stringify(overviewCheck.rxEnd)}`);
      assert.ok(overviewCheck.txEnd && overviewCheck.txEnd.y < 120, `Expected TX curve NOT to plunge to y=125 (0), got ${JSON.stringify(overviewCheck.txEnd)}`);

      // Also verify Token Usage view trims incomplete empty trailing bucket (no cliff plunge)
      await page.click('input[name="usage-view"][value="tokens"]');
      await page.waitForFunction(
        () => {
          const legend = document.querySelector('#traffic [data-legend="rx"]')?.textContent?.trim();
          const d = document.querySelector('#traffic [data-series="rx"]')?.getAttribute('d');
          return legend === '输入' && Boolean(d);
        },
        undefined,
        { timeout: 5000, polling: 30 },
      );
      const tokenChartEnd = await page.evaluate(() => {
        const d = document.querySelector('#traffic [data-series="rx"]')?.getAttribute('d') || '';
        const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || [];
        return nums.length >= 2 ? { x: nums[nums.length - 2], y: nums[nums.length - 1] } : null;
      });
      assert.ok(tokenChartEnd && tokenChartEnd.y < 120, `Expected Token Usage curve NOT to plunge to y=125 on incomplete bucket, got ${JSON.stringify(tokenChartEnd)}`);

      // Item 3: Launcher alignment (Light & Dark) + active segmented pill stays white even when hovered
      await page.click('[data-nav-id="local"]');
      await page.waitForFunction(() => !document.getElementById('agy-launcher')?.hidden, undefined, { timeout: 3000 });
      for (const theme of ['light', 'dark'] as const) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.hover('#launcher-tool-switcher button[aria-pressed="true"]');
        // Wait past 120ms CSS transition to verify hover does NOT turn active pill flat grey
        await new Promise((r) => setTimeout(r, 180));
        const launcherMetrics = await page.evaluate(() => {
          const activeBtn = document.querySelector<HTMLButtonElement>('#launcher-tool-switcher button[aria-pressed="true"]')!;
          const badge = activeBtn.querySelector<HTMLElement>('.tool-badge-sub')!;
          const modelLbl = document.getElementById('launcher-model-label')!;
          const termLbl = document.querySelector<HTMLElement>('#launcher-terminal-field label')!;
          const probe = document.createElement('div');
          probe.style.backgroundColor = 'var(--surface)';
          document.body.append(probe);
          const surfaceRgb = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return {
            activeBg: getComputedStyle(activeBtn).backgroundColor,
            activeShadow: getComputedStyle(activeBtn).boxShadow,
            surfaceRgb,
            badgePadding: getComputedStyle(badge).padding,
            modelTop: modelLbl.getBoundingClientRect().top,
            termTop: termLbl.getBoundingClientRect().top,
          };
        });
        assert.equal(launcherMetrics.activeBg, launcherMetrics.surfaceRgb, `${theme}: active tool pill must stay var(--surface) even on hover`);
        assert.notEqual(launcherMetrics.activeShadow, 'none', `${theme}: active tool pill must have subtle shadow`);
        assert.equal(launcherMetrics.badgePadding, '0px', `${theme}: tool-badge-sub must not inherit radio padding`);
        assert.ok(
          Math.abs(launcherMetrics.modelTop - launcherMetrics.termTop) <= 1,
          `${theme}: 模型 (${launcherMetrics.modelTop}) and 终端 (${launcherMetrics.termTop}) labels must align vertically`,
        );
      }

      // Item 5: '+ 添加来源' drawer focuses title (no blue focus ring on CAT 平台) + drawer close buttons harmonized
      await page.evaluate(() => {
        document.documentElement.dataset.theme = 'light';
      });
      await page.click('[data-nav-id="models"]');
      await page.waitForFunction(() => !document.getElementById('models')?.hidden, undefined, { timeout: 3000 });
      await page.click('#add-connection-btn');
      await page.waitForFunction(
        () => (document.getElementById('connection-wizard') as HTMLDialogElement | null)?.open === true,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      // Wait 2 animation frames for focusDrawerField RAF settlement
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const drawerCheck = await page.evaluate(() => {
        const activeId = (document.activeElement as HTMLElement | null)?.id || '';
        const catCard = document.querySelector<HTMLElement>('.connection-type-card[data-pick-category="cat_platform"]')!;
        const cancelBtn = document.getElementById('connection-cancel')!;
        const clientCloseBtn = document.getElementById('client-connect-close')!;
        const detailCloseBtn = document.getElementById('detail-close')!;
        return {
          activeId,
          catCardFocused: document.activeElement === catCard,
          catCardOutline: getComputedStyle(catCard).outlineStyle,
          cancelQuiet: cancelBtn.classList.contains('quiet-button'),
          clientCloseQuiet: clientCloseBtn.classList.contains('quiet-button'),
          detailCloseQuiet: detailCloseBtn.classList.contains('quiet-button'),
        };
      });
      assert.equal(drawerCheck.activeId, 'connection-wizard-title');
      assert.equal(drawerCheck.catCardFocused, false);
      assert.equal(drawerCheck.catCardOutline, 'none');
      assert.equal(drawerCheck.cancelQuiet, true);
      assert.equal(drawerCheck.clientCloseQuiet, true);
      assert.equal(drawerCheck.detailCloseQuiet, true);
      await page.click('#connection-cancel');

      // Item 6: Request Detail token counts formatted with thousands separators
      await page.click('[data-nav-id="requests"]');
      await page.waitForFunction(
        () => document.querySelectorAll('.history-row').length > 0,
        undefined,
        { timeout: 5000, polling: 30 },
      );
      await page.click('.history-row');
      await page.waitForFunction(
        () => (document.getElementById('request-detail') as HTMLDialogElement | null)?.open === true,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const detailTokens = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('#detail-fields > div')).map((div) => [
          div.querySelector('dt')?.textContent?.trim() || '',
          div.querySelector('dd')?.textContent?.trim() || '',
        ]);
        return Object.fromEntries(rows);
      });
      assert.equal(detailTokens['输入 Token'], '18,420');
      assert.equal(detailTokens['输出 Token'], '2,350');
      assert.equal(detailTokens['缓存 Token'], '12,500');
      assert.equal(detailTokens['总计 Token'], '20,770');
      await page.click('#detail-close');

      // Item 1 (standalone egress copy) + Item 2 (tabbar right-edge fade mask, + menu compact host labels) + Proxy Popover copy
      const standaloneChecks = await page.evaluate(() => {
        const egressTermLabel = document.querySelector('label[for="cat-egress-terminal-default"]')?.textContent?.trim() || '';
        return { egressTermLabel };
      });
      assert.equal(standaloneChecks.egressTermLabel, '内置终端默认开启固定出口');

      // Switch to Terminal page to test real overflowing tabbar, + multi-host dropdown, and proxy popover
      await page.click('[data-nav-id="terminal"]');
      await page.waitForFunction(
        () => document.querySelectorAll('#term-tab-list .term-tab').length >= 8,
        undefined,
        { timeout: 6000, polling: 30 },
      );
      await page.evaluate(() => {
        const term = (window as unknown as {
          modelcatTerminal?: { setHostsRoster?: (hosts: unknown, activeId?: string) => void };
        }).modelcatTerminal;
        term?.setHostsRoster?.(
          [
            { id: 'local', kind: 'local', label: '本机', connected: true },
            {
              id: 'ssh-tailscale',
              kind: 'ssh',
              label: 'creek@creek.taild7b423.ts.net',
              sshTarget: 'creek@creek.taild7b423.ts.net',
              connected: true,
            },
          ],
          'local',
        );
      });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      // Item 2: Tabbar detects real horizontal overflow and applies right-edge fade mask
      const tabOverflow = await page.evaluate(() => {
        const tabList = document.getElementById('term-tab-list')!;
        tabList.scrollLeft = 0;
        tabList.dispatchEvent(new Event('scroll'));
        const csInitial = getComputedStyle(tabList);
        const initialOverflowRight = tabList.dataset.overflowRight || '';
        const initialMask = csInitial.maskImage || csInitial.webkitMaskImage || '';

        tabList.scrollLeft = tabList.scrollWidth;
        tabList.dispatchEvent(new Event('scroll'));
        const scrolledOverflowLeft = tabList.dataset.overflowLeft || '';
        const scrolledOverflowRight = tabList.dataset.overflowRight || '';
        return {
          scrollWidth: tabList.scrollWidth,
          clientWidth: tabList.clientWidth,
          initialOverflowRight,
          initialMask,
          scrolledOverflowLeft,
          scrolledOverflowRight,
        };
      });
      assert.ok(tabOverflow.scrollWidth > tabOverflow.clientWidth, 'Expected 8 tabs to overflow tabbar horizontally');
      assert.equal(tabOverflow.initialOverflowRight, 'true');
      assert.ok(tabOverflow.initialMask.includes('linear-gradient'), `Expected linear-gradient fade mask, got ${tabOverflow.initialMask}`);
      assert.equal(tabOverflow.scrolledOverflowLeft, 'true');
      assert.equal(tabOverflow.scrolledOverflowRight, '');

      // Item 2: '+' menu uses compact host label ('creek' instead of 'creek@creek.taild7b423.ts....')
      await page.click('#term-new-shell');
      await page.waitForFunction(
        () => !document.getElementById('term-new-shell-menu')?.hidden,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const newShellMenu = await page.evaluate(() => {
        const sshOpt = document.querySelector<HTMLButtonElement>('#term-new-shell-menu [data-host-id="ssh-tailscale"]');
        return {
          labelText: sshOpt?.querySelector('.term-new-shell-option-label')?.textContent?.trim() || '',
          title: sshOpt?.title || '',
        };
      });
      assert.equal(newShellMenu.labelText, 'creek');
      assert.ok(newShellMenu.title.includes('creek@creek.taild7b423.ts.net'));

      // Item 1: Proxy popover uses unified '固定出口' copy (zero '代理分流')
      await page.click('#term-info-proxy-badge');
      await page.waitForFunction(
        () => {
          const pop = document.getElementById('term-proxy-popover');
          const btn = pop?.querySelector<HTMLButtonElement>('[data-proxy-switch-action="proxy"]');
          return Boolean(pop && !pop.hidden && btn && !btn.disabled);
        },
        undefined,
        { timeout: 4000, polling: 20 },
      );
      const proxyPopoverCopy = await page.evaluate(() => ({
        text: document.getElementById('term-proxy-popover')?.textContent?.trim() || '',
        btnText: document.querySelector('#term-proxy-popover [data-proxy-switch-action="proxy"]')?.textContent?.trim() || '',
      }));
      assert.equal(proxyPopoverCopy.btnText, '切换为固定出口并重启');
      assert.ok(!proxyPopoverCopy.text.includes('代理分流'), `Proxy popover must not contain 代理分流: ${proxyPopoverCopy.text}`);

      await ctx.close();
    });
  },
);
