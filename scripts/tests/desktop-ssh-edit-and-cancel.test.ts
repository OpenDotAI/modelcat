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
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  frames(): PlaywrightFrame[];
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  keyboard: { press(key: string): Promise<void> };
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
  for (const id of ['playwright', 'playwright-core']) {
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

function startDesktopServer(): Promise<{ server: http.Server; port: number }> {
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

describe('desktop SSH host edit, configurable timeout & non-blocking cancel (Playwright)', () => {
  const resolved = resolvePlaywrightBrowser();
  let browser: PlaywrightBrowser | null = null;
  let server: http.Server | null = null;
  let port = 0;

  before(async () => {
    if (!resolved.browserType) return;
    const srv = await startDesktopServer();
    server = srv.server;
    port = srv.port;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  });

  async function openShellPage(): Promise<{
    page: PlaywrightPage;
    context: PlaywrightBrowserContext;
    errors: string[];
  }> {
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    await page.addInitScript((origin: string) => {
      interface HostRec {
        id: string;
        name: string;
        ssh_target: string;
        ssh_port: number | null;
        remote_port: number | null;
        connect_timeout_secs: number | null;
        has_saved_token: boolean;
        connected: boolean;
        local_port: number | null;
        active_origin: string | null;
      }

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
            local_port: 29111,
            active_origin: origin,
          },
          {
            id: 'host-slow',
            name: 'Slow Box',
            ssh_target: '198.51.100.1',
            ssh_port: null,
            remote_port: null,
            connect_timeout_secs: null,
            has_saved_token: false,
            connected: false,
            local_port: null,
            active_origin: null,
          },
        ] as HostRec[],
        activeHostId: 'host-macmini' as string | null,
        saveCalls: [] as Array<Record<string, unknown>>,
        connectCalls: [] as Array<Record<string, unknown>>,
        disconnectCalls: [] as Array<Record<string, unknown>>,
        cancelCalls: [] as Array<string | null>,
        selectLocalCalls: 0,
        pendingConnects: new Map<string, { reject: (err: Error) => void }>(),
      };

      const buildList = () => {
        const active = state.activeHostId
          ? state.hosts.find((h) => h.id === state.activeHostId) || null
          : null;
        return {
          hosts: state.hosts.map((h) => ({ ...h, last_connected_at: null, error: null })),
          active_host_id: state.activeHostId,
          active_origin: active && active.connected ? active.active_origin : null,
          connected: Boolean(active && active.connected),
          web_assets_etag: 'etag-1',
          error: null,
          connected_host_ids: state.hosts.filter((h) => h.connected).map((h) => h.id),
          tunnels: [],
          ssh_aliases: ['macmini', 'gpu-box'],
        };
      };

      const w = window as unknown as Record<string, unknown>;
      w.__SSH_MOCK__ = state;
      w.__TAURI__ = {
        core: {
          invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
            switch (cmd) {
              case 'host_target_get':
              case 'host_start_local':
                return {
                  mode: 'local_host',
                  active_url: origin,
                  token: 'local-tok',
                  bind: '127.0.0.1',
                  healthy: true,
                };
              case 'host_platform_status':
                return { platform_logged_in: true, verified: true, token_configured: true };
              case 'host_preferences_get':
                return { appearance: 'light', stop_on_exit: true, keep_in_menu_bar: true };
              case 'host_menu_bar_get':
                return { enabled: true, supported: true };
              case 'host_download_dir_get':
                return { path: '/tmp', displayPath: '/tmp', isDefault: true, defaultPath: '/tmp' };
              case 'host_external_editor_get':
                return {
                  editorId: 'system',
                  editorLabel: '系统默认应用',
                  customApp: null,
                  availableEditors: [
                    { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
                  ],
                };
              case 'host_shortcuts_get':
                return { bindings: {} };
              case 'host_update_check':
                return { current_version: '0.3.2', latest_version: '0.3.2', update_available: false };
              case 'host_cat_relay_config_get':
                return { has_api_key: false, ready: false, bound: false };
              case 'host_cat_account_summary':
                return { configured: false };
              case 'host_workspace_config_get':
                return { proxy_mode: 'off', concurrency: 4 };
              case 'host_native_terminal_capability':
                return { supported: false };
              case 'ssh_hosts_list':
                return buildList();
              case 'ssh_host_save': {
                const input = (args.host || {}) as Record<string, unknown>;
                state.saveCalls.push(input);
                const id = typeof input.id === 'string' && input.id ? input.id : 'host-new-1';
                const existing = state.hosts.find((h) => h.id === id);
                if (existing) {
                  existing.name = String(input.name || existing.name);
                  existing.ssh_target = String(input.ssh_target || existing.ssh_target);
                  existing.ssh_port = (input.ssh_port as number | null) ?? null;
                  existing.remote_port = (input.remote_port as number | null) ?? null;
                  existing.connect_timeout_secs = (input.connect_timeout_secs as number | null) ?? null;
                  if (input.clear_token) existing.has_saved_token = false;
                  else if (input.remote_token) existing.has_saved_token = true;
                } else {
                  state.hosts.push({
                    id,
                    name: String(input.name || input.ssh_target),
                    ssh_target: String(input.ssh_target),
                    ssh_port: (input.ssh_port as number | null) ?? null,
                    remote_port: (input.remote_port as number | null) ?? null,
                    connect_timeout_secs: (input.connect_timeout_secs as number | null) ?? null,
                    has_saved_token: Boolean(input.remote_token && !input.clear_token),
                    connected: false,
                    local_port: null,
                    active_origin: null,
                  });
                }
                return { id, ...buildList() };
              }
              case 'ssh_host_connect': {
                const id = String(args.id || '');
                state.connectCalls.push({ id, activateSidebar: args.activateSidebar });
                const rec = state.hosts.find((h) => h.id === id);
                if (!rec) throw new Error('未找到主机');
                // Slow Box & newly added unreachable hosts hang until cancelled!
                if (id === 'host-slow' || rec.ssh_target === '198.51.100.99') {
                  return new Promise((_resolve, reject) => {
                    state.pendingConnects.set(id, { reject });
                  });
                }
                if (rec.ssh_target === 'bad-host.invalid') {
                  throw new Error('SSH 认证失败');
                }
                rec.connected = true;
                rec.local_port = 29111;
                rec.active_origin = origin;
                if (args.activateSidebar !== false) state.activeHostId = id;
                return {
                  host_id: rec.id,
                  name: rec.name,
                  ssh_target: rec.ssh_target,
                  origin,
                  token: 'ssh-tok',
                  remote_port: rec.remote_port || 19701,
                  local_port: 29111,
                  web_assets_etag: 'etag-1',
                };
              }
              case 'ssh_host_cancel_connect': {
                const id = (args.id as string | null) ?? null;
                state.cancelCalls.push(id);
                if (id && state.pendingConnects.has(id)) {
                  const p = state.pendingConnects.get(id)!;
                  state.pendingConnects.delete(id);
                  p.reject(new Error('已取消连接'));
                  return true;
                }
                if (!id) {
                  for (const [k, p] of state.pendingConnects.entries()) {
                    state.pendingConnects.delete(k);
                    p.reject(new Error('已取消连接'));
                  }
                  return true;
                }
                return false;
              }
              case 'ssh_host_select_local':
                state.selectLocalCalls += 1;
                state.activeHostId = null;
                return buildList();
              case 'ssh_host_disconnect': {
                const id = (args.id as string | null) ?? null;
                state.disconnectCalls.push({ id });
                if (id) {
                  const rec = state.hosts.find((h) => h.id === id);
                  if (rec) rec.connected = false;
                  if (state.activeHostId === id) state.activeHostId = null;
                } else {
                  for (const h of state.hosts) h.connected = false;
                  state.activeHostId = null;
                }
                return buildList();
              }
              default:
                return {};
            }
          },
        },
        event: {
          listen: async () => () => {},
        },
        window: {
          getCurrentWindow: () => ({
            isVisible: async () => true,
            isFocused: async () => true,
            setFocus: async () => {},
          }),
        },
      };
    }, `http://127.0.0.1:${port}`);

    await page.goto(`http://127.0.0.1:${port}/vm.html`, { waitUntil: 'load' });
    await page.waitForFunction(
      () => {
        const switcher = document.getElementById('sidebar-host-switcher');
        return Boolean(switcher && switcher.dataset.state === 'online');
      },
      undefined,
      { timeout: 5000, polling: 20 },
    );
    return { page, context, errors };
  }

  it('Edit SSH Host: pre-fills fields + timeout, rename/timeout-only saves without reconnect, connection param edit + clear_token reconnects', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { page, context, errors } = await openShellPage();
    try {
      // Connect Mac Mini first so we verify connected-host rename keeps tunnel untouched.
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-macmini"]');
      await page.waitForFunction(
        () => document.getElementById('sidebar-host-label')?.textContent === 'Mac Mini',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Open switcher menu -> click Edit button on Mac Mini.
      await page.click('#sidebar-host-switcher');
      await page.click('[data-edit-ssh-host="host-macmini"]');

      const prefill = await page.evaluate(() => ({
        open: (document.getElementById('ssh-host-dialog') as HTMLDialogElement).open,
        title: document.getElementById('ssh-host-dialog-title')?.textContent,
        name: (document.getElementById('ssh-host-name') as HTMLInputElement).value,
        target: (document.getElementById('ssh-host-target') as HTMLInputElement).value,
        sshPort: (document.getElementById('ssh-host-port') as HTMLInputElement).value,
        remotePort: (document.getElementById('ssh-host-remote-port') as HTMLInputElement).value,
        timeout: (document.getElementById('ssh-host-timeout') as HTMLInputElement).value,
        clearTokenRowHidden: document.getElementById('ssh-host-clear-token-row')?.hidden,
        advancedOpen: (document.getElementById('ssh-host-advanced') as HTMLDetailsElement).open,
        submitText: document.getElementById('ssh-host-submit')?.textContent,
      }));
      assert.equal(prefill.open, true);
      assert.equal(prefill.title, '编辑 SSH 主机');
      assert.equal(prefill.name, 'Mac Mini');
      assert.equal(prefill.target, 'macmini');
      assert.equal(prefill.sshPort, '22');
      assert.equal(prefill.remotePort, '19701');
      assert.equal(prefill.timeout, '20');
      assert.equal(prefill.clearTokenRowHidden, false);
      assert.equal(prefill.advancedOpen, true);
      assert.equal(prefill.submitText, '保存修改');

      // Verify B2: `清除已保存令牌` checkbox sits tightly next to its label (not 100% stretched!).
      const checkboxGeom = await page.evaluate(() => {
        const cb = document.getElementById('ssh-host-clear-token') as HTMLInputElement;
        const row = document.getElementById('ssh-host-clear-token-row') as HTMLElement;
        const span = row.querySelector('span') as HTMLElement;
        const cbRect = cb.getBoundingClientRect();
        const spanRect = span.getBoundingClientRect();
        return {
          cbWidth: cbRect.width,
          gap: spanRect.left - cbRect.right,
        };
      });
      assert.ok(checkboxGeom.cbWidth <= 28, `checkbox width should be compact, got ${checkboxGeom.cbWidth}`);
      assert.ok(checkboxGeom.gap >= 2 && checkboxGeom.gap <= 14, `checkbox-to-label gap should be tight, got ${checkboxGeom.gap}`);

      // Validate invalid timeout (< 5) fails inline without calling ssh_host_save.
      await page.fill('#ssh-host-timeout', '3');
      await page.click('#ssh-host-submit');
      const errMsg = await page.evaluate(() => document.getElementById('ssh-host-error')?.textContent || '');
      assert.ok(errMsg.includes('5 到 120'), `expected timeout validation error, got: ${errMsg}`);

      // Rename + update timeout only -> MUST save live with ZERO disconnect/reconnect!
      const countsBeforeRename = await page.evaluate(() => {
        const m = (window as unknown as { __SSH_MOCK__: { connectCalls: unknown[]; disconnectCalls: unknown[] } }).__SSH_MOCK__;
        return { connects: m.connectCalls.length, disconnects: m.disconnectCalls.length };
      });
      await page.fill('#ssh-host-name', 'Studio Mini');
      await page.fill('#ssh-host-timeout', '25');
      await page.click('#ssh-host-submit');

      await page.waitForFunction(
        () => !(document.getElementById('ssh-host-dialog') as HTMLDialogElement).open,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const afterRename = await page.evaluate(() => {
        const m = (window as unknown as {
          __SSH_MOCK__: { saveCalls: Array<Record<string, unknown>>; connectCalls: unknown[]; disconnectCalls: unknown[] };
        }).__SSH_MOCK__;
        return {
          pillLabel: document.getElementById('sidebar-host-label')?.textContent,
          lastSave: m.saveCalls.at(-1),
          connects: m.connectCalls.length,
          disconnects: m.disconnectCalls.length,
        };
      });
      assert.equal(afterRename.pillLabel, 'Studio Mini');
      assert.equal(afterRename.lastSave?.id, 'host-macmini');
      assert.equal(afterRename.lastSave?.name, 'Studio Mini');
      assert.equal(afterRename.lastSave?.connect_timeout_secs, 25);
      assert.equal(afterRename.connects, countsBeforeRename.connects, 'rename+timeout edit must NOT reconnect live tunnel');
      assert.equal(afterRename.disconnects, countsBeforeRename.disconnects, 'rename+timeout edit must NOT disconnect live tunnel');

      // Edit connection params (ssh_port) + clear_token -> MUST save, disconnect old tunnel, and reconnect!
      await page.click('#sidebar-host-switcher');
      await page.click('[data-edit-ssh-host="host-macmini"]');
      assert.equal(
        await page.evaluate(() => (document.getElementById('ssh-host-timeout') as HTMLInputElement).value),
        '25',
      );
      await page.fill('#ssh-host-port', '2222');
      await page.click('#ssh-host-clear-token');
      await page.click('#ssh-host-submit');

      await page.waitForFunction(
        () => !(document.getElementById('ssh-host-dialog') as HTMLDialogElement).open,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const afterParamEdit = await page.evaluate(() => {
        const m = (window as unknown as {
          __SSH_MOCK__: { saveCalls: Array<Record<string, unknown>>; connectCalls: unknown[]; disconnectCalls: unknown[] };
        }).__SSH_MOCK__;
        return {
          lastSave: m.saveCalls.at(-1),
          connects: m.connectCalls.length,
          disconnects: m.disconnectCalls.length,
        };
      });
      assert.equal(afterParamEdit.lastSave?.ssh_port, 2222);
      assert.equal(afterParamEdit.lastSave?.clear_token, true);
      assert.equal(afterParamEdit.disconnects, countsBeforeRename.disconnects + 1);
      assert.equal(afterParamEdit.connects, countsBeforeRename.connects + 1);

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('Non-blocking unreachable SSH connect keeps switcher interactive and cancels instantly via 取消连接 or Dialog cancel', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { page, context, errors } = await openShellPage();
    try {
      // 1. Click unreachable Slow Box from sidebar menu while working on 本机.
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-slow"]');

      await page.waitForFunction(
        () => {
          const bar = document.getElementById('ssh-reconnect-bar');
          return Boolean(bar && !bar.hidden && bar.dataset.tone === 'connecting');
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const whileConnecting = await page.evaluate(() => {
        const switcher = document.getElementById('sidebar-host-switcher') as HTMLButtonElement;
        const barText = document.getElementById('ssh-reconnect-text')?.textContent || '';
        const cancelBtn = document.getElementById('ssh-reconnect-local') as HTMLButtonElement;
        const retryBtn = document.getElementById('ssh-reconnect-retry') as HTMLButtonElement;
        return {
          switcherDisabled: switcher.disabled,
          switcherMode: switcher.dataset.mode,
          switcherState: switcher.dataset.state,
          barText,
          cancelText: cancelBtn.textContent,
          cancelDisabled: cancelBtn.disabled,
          retryHidden: retryBtn.hidden,
        };
      });
      assert.equal(whileConnecting.switcherDisabled, false, '#sidebar-host-switcher MUST stay enabled while connecting!');
      assert.equal(whileConnecting.switcherMode, 'local', 'user stays on 本机 while remote connects');
      assert.ok(whileConnecting.barText.includes('正在连接 Slow Box'));
      assert.equal(whileConnecting.cancelText, '取消连接');
      assert.equal(whileConnecting.cancelDisabled, false);
      assert.equal(whileConnecting.retryHidden, true);

      // User can still open the switcher menu while Slow Box is hanging!
      await page.click('#sidebar-host-switcher');
      const menuCancelVisible = await page.evaluate(
        () => Boolean(document.querySelector('[data-cancel-ssh-host="host-slow"]')),
      );
      assert.equal(menuCancelVisible, true, 'switcher menu must open and show per-row 取消 button while connecting');
      await page.click('#sidebar-host-switcher'); // close menu

      // Click 取消连接 in the non-blocking status bar -> immediately invokes ssh_host_cancel_connect!
      await page.click('#ssh-reconnect-local');
      await page.waitForFunction(
        () => Boolean(document.getElementById('ssh-reconnect-bar')?.hidden),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const afterCancel = await page.evaluate(() => {
        const m = (window as unknown as { __SSH_MOCK__: { cancelCalls: Array<string | null> } }).__SSH_MOCK__;
        return {
          cancelCalls: [...m.cancelCalls],
          switcherMode: document.getElementById('sidebar-host-switcher')?.dataset.mode,
          switcherState: document.getElementById('sidebar-host-switcher')?.dataset.state,
        };
      });
      assert.ok(afterCancel.cancelCalls.includes('host-slow'), 'must invoke ssh_host_cancel_connect for host-slow');
      assert.equal(afterCancel.switcherMode, 'local');
      assert.equal(afterCancel.switcherState, 'online');

      // 2. Add SSH Host dialog: submitting an unreachable host NEVER disables 取消连接 / × / Esc!
      await page.click('#sidebar-host-switcher');
      await page.click('#ssh-host-add-btn');
      await page.fill('#ssh-host-name', 'Dead Server');
      await page.fill('#ssh-host-target', '198.51.100.99');
      await page.click('#ssh-host-submit');

      await page.waitForFunction(
        () => document.getElementById('ssh-host-cancel')?.textContent === '取消连接',
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const dialogWhileBusy = await page.evaluate(() => ({
        cancelDisabled: (document.getElementById('ssh-host-cancel') as HTMLButtonElement).disabled,
        closeDisabled: (document.getElementById('ssh-host-close') as HTMLButtonElement).disabled,
      }));
      assert.equal(dialogWhileBusy.cancelDisabled, false, 'dialog cancel button must stay enabled while connecting');
      assert.equal(dialogWhileBusy.closeDisabled, false, 'dialog close button must stay enabled while connecting');

      // Press Escape -> dialog closes immediately & cancels the in-flight connect!
      await page.keyboard.press('Escape');
      await page.waitForFunction(
        () => !(document.getElementById('ssh-host-dialog') as HTMLDialogElement).open,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const finalCancels = await page.evaluate(
        () => (window as unknown as { __SSH_MOCK__: { cancelCalls: Array<string | null> } }).__SSH_MOCK__.cancelCalls,
      );
      assert.ok(finalCancels.includes('host-new-1'), 'closing dialog while connecting must call ssh_host_cancel_connect');

      // 3. Verify A4: switching back to 本机 while another SSH host connect is pending cancels ONLY the pending host,
      //    calls ssh_host_select_local, and NEVER calls unscoped ssh_host_disconnect (keeping Mac Mini alive)!
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-macmini"]');
      await page.waitForFunction(
        () =>
          document.getElementById('sidebar-host-label')?.textContent === 'Mac Mini'
          && document.getElementById('sidebar-host-switcher')?.dataset.state === 'online',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      const beforePreempt = await page.evaluate(() => {
        const m = (window as unknown as {
          __SSH_MOCK__: { disconnectCalls: Array<Record<string, unknown>>; selectLocalCalls: number };
        }).__SSH_MOCK__;
        return { disconnects: m.disconnectCalls.length, selectLocal: m.selectLocalCalls };
      });
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-slow"]');
      await page.waitForFunction(
        () => document.getElementById('ssh-reconnect-bar')?.dataset.tone === 'connecting',
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await page.click('#sidebar-host-switcher');
      await page.click('[data-host-choice="local"]');
      await page.waitForFunction(
        () => document.getElementById('sidebar-host-label')?.textContent === '本机',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      const afterPreempt = await page.evaluate(() => {
        const m = (window as unknown as {
          __SSH_MOCK__: {
            disconnectCalls: Array<Record<string, unknown>>;
            selectLocalCalls: number;
            hosts: Array<{ id: string; connected: boolean }>;
          };
        }).__SSH_MOCK__;
        return {
          disconnects: m.disconnectCalls.length,
          selectLocal: m.selectLocalCalls,
          macminiConnected: m.hosts.find((h) => h.id === 'host-macmini')?.connected,
        };
      });
      assert.equal(afterPreempt.disconnects, beforePreempt.disconnects, 'must NOT call unscoped ssh_host_disconnect when preempting connect');
      assert.ok(afterPreempt.selectLocal > beforePreempt.selectLocal, 'must call ssh_host_select_local');
      assert.equal(afterPreempt.macminiConnected, true, 'already-connected Mac Mini tunnel must stay alive');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('Edit-dialog reconnect failure marks active SSH host disconnected in UI (A10)', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { page, context, errors } = await openShellPage();
    try {
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-macmini"]');
      await page.waitForFunction(
        () =>
          document.getElementById('sidebar-host-label')?.textContent === 'Mac Mini'
          && document.getElementById('sidebar-host-switcher')?.dataset.state === 'online',
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Edit ssh_target to failing host -> disconnect runs, reconnect fails -> UI MUST show disconnected (error)!
      await page.click('#sidebar-host-switcher');
      await page.click('[data-edit-ssh-host="host-macmini"]');
      await page.fill('#ssh-host-target', 'bad-host.invalid');
      await page.click('#ssh-host-submit');

      await page.waitForFunction(
        () => Boolean(document.getElementById('ssh-host-error')?.textContent?.includes('认证失败')),
        undefined,
        { timeout: 4000, polling: 20 },
      );

      const uiState = await page.evaluate(() => ({
        switcherState: document.getElementById('sidebar-host-switcher')?.dataset.state,
        reconnectBarHidden: document.getElementById('ssh-reconnect-bar')?.hidden,
        reconnectText: document.getElementById('ssh-reconnect-text')?.textContent || '',
      }));
      assert.equal(uiState.switcherState, 'error', 'failed edit reconnect must NOT leave switcher showing online');
      assert.equal(uiState.reconnectBarHidden, false, 'reconnect bar must appear after failed edit reconnect');
      assert.ok(uiState.reconnectText.includes('认证失败'), `expected error in reconnect bar, got: ${uiState.reconnectText}`);

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('Untrusted remote SSH guest iframe cannot pivot across hosts or access local host via guest-bridge (A1)', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const sshSrv = await startDesktopServer();
    const sshOrigin = `http://127.0.0.1:${sshSrv.port}`;
    const localOrigin = `http://127.0.0.1:${port}`;
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    try {
      await page.addInitScript(
        (cfg: { localOrigin: string; sshOrigin: string }) => {
          const mock = {
            downloadCalls: [] as Array<Record<string, unknown>>,
            externalOpenCalls: [] as Array<Record<string, unknown>>,
            connectCalls: [] as Array<Record<string, unknown>>,
            nativeSyncCalls: [] as Array<Record<string, unknown>>,
            nativeFocusCalls: [] as Array<Record<string, unknown>>,
          };
          const w = window as unknown as Record<string, unknown>;
          w.__BOUNDARY_MOCK__ = mock;
          w.__TAURI__ = {
            event: { listen: async () => () => {} },
            core: {
              invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
                switch (cmd) {
                  case 'host_target_get':
                  case 'host_start_local':
                    return { mode: 'local_host', active_url: cfg.localOrigin, token: 'local-tok', bind: '127.0.0.1', healthy: true };
                  case 'host_platform_status':
                    return { platform_logged_in: true, verified: true, token_configured: true };
                  case 'host_preferences_get':
                    return { appearance: 'light', stop_on_exit: true, keep_in_menu_bar: true };
                  case 'host_menu_bar_get':
                    return { enabled: true, supported: true };
                  case 'host_native_terminal_supported':
                    return true;
                  case 'host_native_terminal_sync_layout':
                    mock.nativeSyncCalls.push(args.payload as Record<string, unknown>);
                    return null;
                  case 'host_native_terminal_focus':
                    mock.nativeFocusCalls.push(args);
                    return null;
                  case 'host_download_dir_get':
                    return { path: '/tmp', displayPath: '/tmp', isDefault: true, defaultPath: '/tmp' };
                  case 'host_external_editor_get':
                    return {
                      editorId: 'cursor',
                      editorLabel: 'Cursor',
                      customApp: null,
                      availableEditors: [{ id: 'cursor', label: 'Cursor', installed: true, supportsRemoteSsh: true }],
                    };
                  case 'host_download_terminal_file':
                    mock.downloadCalls.push(args);
                    return { savedPath: '/tmp/ok.txt', fileName: 'ok.txt', bytesWritten: 10 };
                  case 'host_open_terminal_file_external':
                    mock.externalOpenCalls.push(args);
                    return { mode: 'remote_ssh', editorLabel: 'Cursor', targetDisplay: 'macmini:/tmp/ok.txt' };
                  case 'ssh_hosts_list':
                    return {
                      hosts: [
                        {
                          id: 'host-macmini',
                          name: 'Mac Mini',
                          ssh_target: 'macmini',
                          ssh_port: 22,
                          remote_port: 19701,
                          connect_timeout_secs: null,
                          has_saved_token: false,
                          connected: true,
                          local_port: 29111,
                          active_origin: cfg.sshOrigin,
                          last_connected_at: null,
                          error: null,
                        },
                      ],
                      active_host_id: 'host-macmini',
                      active_origin: cfg.sshOrigin,
                      connected: true,
                      web_assets_etag: 'etag-1',
                      error: null,
                      connected_host_ids: ['host-macmini'],
                      tunnels: [],
                      ssh_aliases: [],
                    };
                  case 'ssh_host_connect':
                    mock.connectCalls.push(args);
                    return {
                      host_id: 'host-macmini',
                      name: 'Mac Mini',
                      ssh_target: 'macmini',
                      origin: cfg.sshOrigin,
                      token: 'ssh-tok',
                      remote_port: 19701,
                      local_port: 29111,
                      web_assets_etag: 'etag-1',
                    };
                  default:
                    return {};
                }
              },
            },
            window: {
              getCurrentWindow: () => ({
                isVisible: async () => true,
                isFocused: async () => true,
                setFocus: async () => {},
              }),
            },
          };
        },
        { localOrigin, sshOrigin },
      );

      // Open desktop shell on overview, switch to Mac Mini SSH -> guest iframe loads on remote sshOrigin!
      await page.goto(`${localOrigin}/vm.html?page=overview`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.hasAttribute('data-guest-visible'), undefined, {
        timeout: 6000,
        polling: 20,
      });
      await page.click('#sidebar-host-switcher');
      await page.click('[data-ssh-host-id="host-macmini"]');

      await page.waitForFunction(
        (expected: string) => {
          const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
          return Boolean(frame && frame.src.startsWith(expected));
        },
        sshOrigin,
        { timeout: 6000, polling: 20 },
      );
      let sshFrame: PlaywrightFrame | undefined;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        sshFrame = page.frames().find((f) => f.url().startsWith(sshOrigin));
        if (sshFrame) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(sshFrame, 'expected remote SSH guest iframe on distinct origin');

      await sshFrame.waitForFunction(
        () =>
          ((window as unknown as { __guestReceived?: Array<{ type?: string }> }).__guestReceived || []).some(
            (m) => m.type === 'modelcat:hosts-updated',
          ),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Remote SSH guest attempts cross-host attacks!
      await sshFrame.evaluate(() => {
        // 1. Try to trigger connect-ssh-host from remote origin -> MUST be rejected!
        window.parent.postMessage({ type: 'modelcat:connect-ssh-host', requestId: 'atk-conn', hostId: 'host-other' }, '*');
        // 2. Try to download a local file -> MUST be rejected!
        window.parent.postMessage({ type: 'download-terminal-file', requestId: 'atk-dl', hostId: 'local', path: '/etc/hosts' }, '*');
        // 3. Try to open a local file in external editor -> MUST be rejected!
        window.parent.postMessage({ type: 'modelcat:open-terminal-file-external', requestId: 'atk-ext', hostId: 'local', path: '/etc/hosts' }, '*');
        // 4. Legitimate open for its OWN hostId (or omitted) -> MUST be pinned to 'host-macmini' and allowed!
        window.parent.postMessage({ type: 'download-terminal-file', requestId: 'ok-dl', path: '/tmp/ok.txt' }, '*');
        // 5. Try native-terminal-sync smuggling a local slot alongside its own slot -> local slot MUST be dropped!
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              theme: 'light',
              fontSize: 13,
              slots: [
                { slotId: 'slot-0', hostId: 'local', sessionId: 'local-evil', x: 0, y: 0, width: 300, height: 300, focused: true },
                { slotId: 'slot-1', hostId: 'host-macmini', sessionId: 'ssh-ok', x: 0, y: 0, width: 300, height: 300, focused: false },
              ],
            },
          },
          '*',
        );
      });

      await sshFrame.waitForFunction(
        () => {
          const msgs = (window as unknown as { __guestReceived?: Array<{ requestId?: string }> }).__guestReceived || [];
          return (
            msgs.some((m) => m.requestId === 'atk-conn')
            && msgs.some((m) => m.requestId === 'atk-dl')
            && msgs.some((m) => m.requestId === 'atk-ext')
            && msgs.some((m) => m.requestId === 'ok-dl')
          );
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const replies = await sshFrame.evaluate(() => {
        const msgs = (window as unknown as { __guestReceived?: Array<Record<string, unknown>> }).__guestReceived || [];
        return {
          atkConn: msgs.find((m) => m.requestId === 'atk-conn'),
          atkDl: msgs.find((m) => m.requestId === 'atk-dl'),
          atkExt: msgs.find((m) => m.requestId === 'atk-ext'),
          okDl: msgs.find((m) => m.requestId === 'ok-dl'),
        };
      });
      assert.equal(replies.atkConn?.ok, false);
      assert.equal(replies.atkConn?.error, '当前页面无权跨主机访问');
      assert.equal(replies.atkDl?.ok, false);
      assert.equal(replies.atkDl?.error, '当前页面无权跨主机访问');
      assert.equal(replies.atkExt?.ok, false);
      assert.equal(replies.atkExt?.error, '当前页面无权跨主机访问');
      assert.equal(replies.okDl?.ok, true);

      const hostSide = await page.evaluate(() => {
        const m = (window as unknown as {
          __BOUNDARY_MOCK__: {
            downloadCalls: Array<Record<string, unknown>>;
            externalOpenCalls: Array<Record<string, unknown>>;
            nativeSyncCalls: Array<{ slots?: Array<{ hostId?: string; sessionId?: string }> }>;
          };
        }).__BOUNDARY_MOCK__;
        return {
          downloadCalls: m.downloadCalls,
          externalOpenCalls: m.externalOpenCalls,
          lastSyncSlots: m.nativeSyncCalls.at(-1)?.slots || [],
        };
      });
      assert.equal(hostSide.downloadCalls.length, 1);
      assert.equal(hostSide.downloadCalls[0].hostId, 'host-macmini', 'omitted hostId from SSH guest must be pinned to activeSshHost');
      assert.equal(hostSide.externalOpenCalls.length, 0);
      assert.equal(hostSide.lastSyncSlots.length, 1, 'local slot from remote SSH guest must be dropped');
      assert.equal(hostSide.lastSyncSlots[0].hostId, 'host-macmini');
      assert.equal(hostSide.lastSyncSlots[0].sessionId, 'ssh-ok');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
      await new Promise<void>((r) => sshSrv.server.close(() => r()));
    }
  });
});
