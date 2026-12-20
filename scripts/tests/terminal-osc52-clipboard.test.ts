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

interface PlaywrightPage {
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  frames(): PlaywrightFrame[];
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

interface TestXtermInstance {
  textarea?: HTMLTextAreaElement;
  buffer?: {
    active?: {
      length: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  selectAll(): void;
  write(data: string | Uint8Array, callback?: () => void): void;
}

interface TestMockSocket {
  readyState: number;
  sent: Array<{ type?: string; data?: string }>;
  dispatchEvent(ev: Event): boolean;
}

interface TerminalHarnessWindow extends Window {
  __testTerms?: TestXtermInstance[];
  __testSockets?: TestMockSocket[];
  __clipboardWrites?: string[];
  __pushPtyText?: (text: string) => Promise<void>;
  __sentPtyInputs?: () => string[];
  __clearSentPtyInputs?: () => void;
  modelcatTerminal?: {
    configure: (
      call: ((url: string, opts?: Record<string, unknown>) => Promise<unknown>) & {
        delete?: (url: string) => Promise<unknown>;
        put?: (url: string, body?: unknown) => Promise<unknown>;
      },
      toast?: (msg: string, tone?: string) => void,
      opts?: Record<string, unknown>,
    ) => void;
    onShow: () => void;
    onHide: () => void;
    sync: (fromPoll?: boolean) => Promise<void>;
    attachSession: (session: Record<string, unknown>) => void;
  };
}

interface ParentWrapperWindow extends Window {
  __parentMessages?: Array<{ type?: string; text?: unknown }>;
}

interface DesktopBridgeWindow extends Window {
  __bridgeMock?: {
    clipboardWrites: string[];
  };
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

const TERMINAL_HARNESS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/vendor/xterm/xterm.css">
<style>
  html, body { margin: 0; padding: 0; background: #111; color: #eee; }
  #terminal-workspace { width: 960px; height: 480px; position: relative; }
  #term-stage { width: 960px; height: 480px; display: grid; }
  .term-pane { width: 100%; height: 100%; display: flex; flex-direction: column; }
  .term-pane-inner { flex: 1 1 auto; width: 100%; height: 440px; position: relative; }
</style>
</head>
<body>
<div id="terminal-workspace">
  <div id="term-workspace-body">
    <div id="term-stage"></div>
  </div>
</div>
<script>
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  } catch {}

  window.__testTerms = [];
  window.__testSockets = [];
  window.__clipboardWrites = [];

  try {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText(text) {
          window.__clipboardWrites.push(String(text));
          return Promise.resolve();
        },
        readText() {
          return Promise.resolve('SECRET_CLIPBOARD_MUST_NEVER_LEAK');
        },
      },
    });
  } catch {}

  class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url) {
      super();
      this.url = url;
      this.binaryType = 'arraybuffer';
      this.readyState = MockWebSocket.CONNECTING;
      this.sent = [];
      window.__testSockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== MockWebSocket.CONNECTING) return;
        this.readyState = MockWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }
    send(raw) {
      try {
        this.sent.push(JSON.parse(String(raw)));
      } catch {
        this.sent.push({ raw: String(raw) });
      }
    }
    close() {
      this.readyState = MockWebSocket.CLOSED;
    }
  }
  window.WebSocket = MockWebSocket;
</script>
<script src="/vendor/xterm/xterm.js"></script>
<script src="/vendor/xterm/addon-fit.js"></script>
<script src="/vendor/xterm/addon-web-links.js"></script>
<script>
  (function wrapTerminalCtor() {
    const OrigTerminal = window.Terminal;
    window.Terminal = new Proxy(OrigTerminal, {
      construct(target, args, newTarget) {
        const inst = Reflect.construct(target, args, newTarget);
        window.__testTerms.push(inst);
        return inst;
      }
    });
  })();
</script>
<script src="/terminal.js"></script>
<script>
  window.__pushPtyText = function(text) {
    const ws = window.__testSockets[window.__testSockets.length - 1];
    const term = window.__testTerms[window.__testTerms.length - 1];
    if (!ws || !term) throw new Error('terminal or websocket not ready');
    const bytes = new TextEncoder().encode(text);
    ws.dispatchEvent(new MessageEvent('message', { data: bytes.buffer }));
    return new Promise((resolve) => term.write('', resolve));
  };
  window.__sentPtyInputs = function() {
    const ws = window.__testSockets[window.__testSockets.length - 1];
    if (!ws) return [];
    return ws.sent.filter((m) => m && m.type === 'input').map((m) => String(m.data ?? ''));
  };
  window.__clearSentPtyInputs = function() {
    const ws = window.__testSockets[window.__testSockets.length - 1];
    if (ws) ws.sent.length = 0;
  };
</script>
</body>
</html>`;

const EMBEDDED_WRAPPER_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;}</style></head>
<body>
<script>
  window.__parentMessages = [];
  window.addEventListener('message', (event) => {
    if (event.data && typeof event.data === 'object') {
      window.__parentMessages.push(event.data);
    }
  });
</script>
<iframe id="guest-frame" src="/__test/terminal-osc52.html"></iframe>
</body>
</html>`;

function createHarnessServer(opts?: { bridgeGuestRoot?: boolean }): http.Server {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (opts?.bridgeGuestRoot && pathname === '/') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end('<!doctype html><html><body>bridge-guest</body></html>');
      return;
    }
    if (pathname === '/__test/terminal-osc52.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(TERMINAL_HARNESS_HTML);
      return;
    }
    if (pathname === '/__test/embedded-wrapper.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(EMBEDDED_WRAPPER_HTML);
      return;
    }
    const relPath = pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(WEB_DIR, relPath);
    if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== WEB_DIR) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404);
      res.end('Not Found');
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

async function initTerminalInFrame(target: PlaywrightPage | PlaywrightFrame): Promise<void> {
  await target.evaluate(async () => {
    const w = window as TerminalHarnessWindow;
    const session = {
      id: 'sess-osc52-1',
      title: 'shell',
      tool_kind: 'shell',
      cwd: '/tmp/modelcat-osc52',
      status: 'running',
      agent_state: 'idle',
      proxy_enabled: false,
      kitty_keyboard_active: false,
    };
    const api = Object.assign(
      async (url: string) => {
        if (url === '/api/terminal/sessions') return { sessions: [session] };
        if (url.endsWith('/ticket')) return { ticket: 'tok-osc52' };
        return {};
      },
      {
        delete: async () => ({}),
        put: async () => ({}),
      },
    );
    w.modelcatTerminal!.configure(api, () => {}, {});
    w.modelcatTerminal!.onShow();
    await w.modelcatTerminal!.sync();
  });
}

const resolved = resolvePlaywrightBrowserType();
const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';

describe('terminal OSC 52 remote clipboard (Playwright WebKit)', () => {
  let server: http.Server | null = null;
  let port = 0;
  let guestServer: http.Server | null = null;
  let guestPort = 0;
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolved.browserType) {
      if (requirePlaywright) {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 but Playwright is unavailable: ${resolved.skipReason}`);
      }
      return;
    }
    server = createHarnessServer();
    port = await listenServer(server);
    guestServer = createHarnessServer({ bridgeGuestRoot: true });
    guestPort = await listenServer(guestServer);
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await closeServer(server);
    await closeServer(guestServer);
  });

  it('decodes OSC 52 BEL & ST UTF-8 writes, blocks ? queries, hidden tabs & invalid/oversized payloads, and bridges Cmd+C in embedded iframe', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1024, height: 600 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/embedded-wrapper.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-osc52.html'));
      assert.ok(guestFrame, 'expected embedded terminal iframe');

      await initTerminalInFrame(guestFrame);
      await page.waitForFunction(() => {
        const iframe = document.getElementById('guest-frame') as HTMLIFrameElement | null;
        const fw = iframe?.contentWindow as TerminalHarnessWindow | null;
        return Boolean(fw?.__testTerms?.length && fw?.__testSockets?.[0]?.readyState === 1);
      });

      const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

      // 1. BEL-terminated OSC 52 (`c` target) with Chinese + emoji + multiline text
      const sampleBel = '你好 ModelCat 🐱\n第二行: copied over SSH!\n\t缩进 OK';
      await guestFrame.evaluate(
        (seq) => (window as TerminalHarnessWindow).__pushPtyText!(seq),
        `\x1b]52;c;${b64(sampleBel)}\x07`,
      );

      // 2. ST-terminated OSC 52 (empty target `""`) with UTF-8 + whitespace-wrapped base64
      const sampleSt = 'ST 结尾 🚀\nLine 2\r\nLine 3';
      const wrappedB64 = b64(sampleSt).replace(/(.{8})/g, '$1\r\n ');
      await guestFrame.evaluate(
        (seq) => (window as TerminalHarnessWindow).__pushPtyText!(seq),
        `\x1b]52;;${wrappedB64}\x1b\\`,
      );

      // 3. Combined valid target (`pc`)
      const samplePc = 'pc-target-ok';
      await guestFrame.evaluate(
        (seq) => (window as TerminalHarnessWindow).__pushPtyText!(seq),
        `\x1b]52;pc;${b64(samplePc)}\x07`,
      );

      // 4. SECURITY: OSC 52 read queries (`?`) must be strictly blocked (no PTY input, no clipboard write)
      await guestFrame.evaluate(() => (window as TerminalHarnessWindow).__clearSentPtyInputs!());
      await guestFrame.evaluate(
        (seq) => (window as TerminalHarnessWindow).__pushPtyText!(seq),
        '\x1b]52;c;?\x07\x1b]52;;?\x1b\\\x1b]52;pc; ? \x07',
      );
      const ptyInputsAfterQuery = await guestFrame.evaluate(
        () => (window as TerminalHarnessWindow).__sentPtyInputs!(),
      );
      assert.deepEqual(ptyInputsAfterQuery, [], 'OSC 52 ? query must NEVER send clipboard contents back to PTY');

      // 5. Rejected payloads: oversized (> 1 MiB), invalid UTF-8 expanding past 1 MiB, malformed base64,
      //    non-clipboard/unknown targets, and empty payload.
      const over1MiB = Buffer.alloc(1024 * 1024 + 1, 0x61).toString('base64');
      const invalidUtf8ExpandingOver1MiB = Buffer.alloc(600 * 1024, 0xff).toString('base64');
      const rejectedSeqs = [
        `\x1b]52;c;${over1MiB}\x07`,
        `\x1b]52;c;${invalidUtf8ExpandingOver1MiB}\x07`,
        '\x1b]52;c;not!valid!base64\x07',
        '\x1b]52;c;abc\x07',
        '\x1b]52;c;====\x07',
        '\x1b]52;c;ab=c\x07',
        '\x1b]52;c;\x07',
        `\x1b]52;p;${b64('primary-only-rejected')}\x07`,
        `\x1b]52;0;${b64('cutbuf-only-rejected')}\x07`,
        `\x1b]52;cx;${b64('unknown-target-rejected')}\x07`,
        `\x1b]52;clipboard;${b64('word-target-rejected')}\x07`,
      ];
      for (const seq of rejectedSeqs) {
        await guestFrame.evaluate(
          (payload) => (window as TerminalHarnessWindow).__pushPtyText!(payload),
          seq,
        );
      }

      // Wait for flow-controlled large (>1 MiB) rejected payloads above to finish draining
      // through ws.ts's 128 KiB/frame write batcher before testing hidden-tab & Cmd+C steps.
      await guestFrame.evaluate(async () => {
        const w = window as TerminalHarnessWindow;
        await w.__pushPtyText!('__REJECTED_DRAINED__\r\n');
        const term = w.__testTerms![0];
        const deadline = performance.now() + 4000;
        while (performance.now() < deadline) {
          const buf = term.buffer?.active;
          let text = '';
          if (buf) {
            for (let y = 0; y < buf.length; y++) {
              const line = buf.getLine(y);
              if (line) text += line.translateToString(true) + '\n';
            }
          }
          if (text.includes('__REJECTED_DRAINED__')) break;
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        }
      });

      // 6. Hidden/background terminal page must NOT write clipboard via OSC 52
      await guestFrame.evaluate(async (seq: string) => {
        const w = window as TerminalHarnessWindow;
        w.modelcatTerminal!.onHide();
        await w.__pushPtyText!(seq);
        await new Promise((r) => setTimeout(r, 40));
        w.modelcatTerminal!.onShow();
      }, `\x1b]52;c;${b64('hidden-tab-blocked')}\x07`);

      // 7. Cmd+C selection copy inside embedded iframe also routes through `terminal-clipboard-write`
      await guestFrame.evaluate(async () => {
        const w = window as TerminalHarnessWindow;
        await w.__pushPtyText!('CMD_C_SELECTED_LINE');
        const term = w.__testTerms![0];
        const deadline = performance.now() + 2000;
        while (performance.now() < deadline) {
          const buf = term.buffer?.active;
          let text = '';
          if (buf) {
            for (let y = 0; y < buf.length; y++) {
              const line = buf.getLine(y);
              if (line) text += line.translateToString(true) + '\n';
            }
          }
          if (text.includes('CMD_C_SELECTED_LINE')) break;
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        }
        term.selectAll();
        const ta = term.textarea!;
        ta.focus();
        ta.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'c',
          code: 'KeyC',
          metaKey: true,
          bubbles: true,
          cancelable: true,
        }));
      });

      await page.waitForFunction(() => {
        const w = window as ParentWrapperWindow;
        return (w.__parentMessages ?? []).filter((m) => m.type === 'terminal-clipboard-write').length >= 4;
      });

      const writes = await page.evaluate(() => {
        const w = window as ParentWrapperWindow;
        return (w.__parentMessages ?? [])
          .filter((m) => m.type === 'terminal-clipboard-write')
          .map((m) => m.text);
      });

      assert.equal(writes.length, 4, `expected exactly 4 clipboard writes, got ${writes.length}: ${JSON.stringify(writes)}`);
      assert.equal(writes[0], sampleBel);
      assert.equal(writes[1], sampleSt);
      assert.equal(writes[2], samplePc);
      assert.ok(String(writes[3]).includes('CMD_C_SELECTED_LINE'), `expected Cmd+C selection text, got ${JSON.stringify(writes[3])}`);
      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('writes to navigator.clipboard in standalone browser mode', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1024, height: 600 } });
    const page = await context.newPage();
    try {
      await page.goto(`http://127.0.0.1:${port}/__test/terminal-osc52.html`, { waitUntil: 'load' });
      await initTerminalInFrame(page);
      await page.waitForFunction(() => {
        const w = window as TerminalHarnessWindow;
        return Boolean(w.__testTerms?.length && w.__testSockets?.[0]?.readyState === 1);
      });
      const text = 'Standalone 独立模式 ✅';
      const encoded = Buffer.from(text, 'utf8').toString('base64');
      await page.evaluate(
        (seq) => (window as TerminalHarnessWindow).__pushPtyText!(seq),
        `\x1b]52;c;${encoded}\x07`,
      );
      const writes = await page.evaluate(() => (window as TerminalHarnessWindow).__clipboardWrites ?? []);
      assert.deepEqual(writes, [text]);
    } finally {
      await context.close();
    }
  });

  it('desktop guest-bridge invokes host_write_clipboard only when guestReady with valid <= 1 MiB text', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    const guestOrigin = `http://127.0.0.1:${guestPort}`;

    try {
      await page.addInitScript((origin: string) => {
        const clipboardWrites: string[] = [];
        (window as DesktopBridgeWindow).__bridgeMock = { clipboardWrites };
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = {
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
                case 'desktop_update_menu_bar_status':
                  return null;
                case 'host_write_clipboard':
                  clipboardWrites.push(String(args?.text ?? ''));
                  return null;
                case 'host_target_get':
                case 'host_start_local':
                  return {
                    mode: 'local_host',
                    active_url: origin,
                    token: 'tok-local',
                    bind: '127.0.0.1:19701',
                    healthy: true,
                  };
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
                case 'ssh_hosts_list':
                  return {
                    hosts: [],
                    active_host_id: null,
                    active_origin: null,
                    connected: false,
                    ssh_aliases: [],
                  };
                default:
                  return null;
              }
            },
          },
        };
      }, guestOrigin);

      await page.goto(`http://127.0.0.1:${port}/vm.html`, { waitUntil: 'load' });
      await page.waitForFunction((expectedOrigin: string) => {
        const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
        return Boolean(frame && frame.src.startsWith(expectedOrigin));
      }, guestOrigin);

      const waitForGuestFrame = async (): Promise<PlaywrightFrame> => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const found = page.frames().find((f) => f.url().startsWith(guestOrigin));
          if (found) return found;
          await new Promise((r) => setTimeout(r, 25));
        }
        throw new Error(`guest iframe with origin ${guestOrigin} did not load`);
      };
      const guestFrame = await waitForGuestFrame();

      // 1. Pre-ready clipboard write must be ignored.
      await guestFrame.evaluate(() => {
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: 'before-ready' }, '*');
      });
      await new Promise((r) => setTimeout(r, 80));
      let writes = await page.evaluate(() => (window as DesktopBridgeWindow).__bridgeMock?.clipboardWrites ?? []);
      assert.deepEqual(writes, [], 'pre-ready terminal-clipboard-write must be ignored');

      // 2. Mark guest ready, then test valid + invalid messages.
      await guestFrame.evaluate(() => {
        window.parent.postMessage({ type: 'workspace-ready', page: 'terminal' }, '*');
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: '' }, '*');
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: 12345 }, '*');
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: 'a'.repeat(1024 * 1024 + 1) }, '*');
        // Multi-byte UTF-8 under 1M chars but over 1 MiB UTF-8 bytes must also be rejected.
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: '中'.repeat(400_000) }, '*');
        window.parent.postMessage({ type: 'terminal-clipboard-write', text: '远端复制成功 🎉\nline2' }, '*');
      });

      await page.waitForFunction(() => {
        const w = window as DesktopBridgeWindow;
        return (w.__bridgeMock?.clipboardWrites.length ?? 0) >= 1;
      });
      // Give any invalid async invokes a chance to settle if a bug existed.
      await new Promise((r) => setTimeout(r, 80));

      writes = await page.evaluate(() => (window as DesktopBridgeWindow).__bridgeMock?.clipboardWrites ?? []);
      assert.deepEqual(writes, ['远端复制成功 🎉\nline2']);
    } finally {
      await context.close();
    }
  });
});
