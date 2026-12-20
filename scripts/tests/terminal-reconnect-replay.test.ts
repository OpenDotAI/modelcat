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
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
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

interface TestBufferLine {
  translateToString(trimRight?: boolean): string;
}

interface TestXtermInstance {
  cols: number;
  rows: number;
  buffer: {
    active: {
      length: number;
      getLine(y: number): TestBufferLine | undefined;
    };
  };
  write(data: string | Uint8Array, callback?: () => void): void;
}

interface TestTermRecord {
  term: TestXtermInstance;
  ctorOpts: Record<string, unknown>;
}

interface TestMockSocket {
  url: string;
  readyState: number;
  sent: Array<{ type?: string; cols?: number; rows?: number; redraw?: boolean; data?: string }>;
  openedWhileParked: boolean;
  dispatchEvent(ev: Event): boolean;
  __sendJson(obj: Record<string, unknown>): void;
  __sendBytes(text: string): void;
}

interface TerminalReconnectWindow extends Window {
  __testTermRecords?: TestTermRecord[];
  __testSockets?: TestMockSocket[];
  __socketSessionId?: (ws: TestMockSocket) => string;
  __readBufferLines?: (termIdx: number) => string[];
  __waitTermFlush?: (termIdx: number) => Promise<void>;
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
    handleShortcutAction?: (action: string, opts?: { tabIndex?: number }) => void;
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
      skipReason: 'playwright module not installed (set PLAYWRIGHT_MODULE_PATH to run browser tests)',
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
      // Try next engine.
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

/**
 * Generates an Ink-style differential redraw stream (like `agy` / `claude`) whose status lines
 * are ~102 columns wide. At 120+ columns each frame occupies 3 rows (cursor-up 2 lines overwrites
 * cleanly); at xterm's default 80 columns the 102-char status line wraps onto 2 rows, making
 * `\x1b[2A` 1 row too short and causing every timer tick (40s, 52s, 59s, 1m 3s, 1m 33s, 1m 37s)
 * to stack visibly as corrupted lines.
 */
function buildWideInkDifferentialStream(targetWidth = 102): string {
  const ticks = ['40s', '52s', '59s', '1m 3s', '1m 33s', '1m 37s'];
  const basePrefix = '● Reading file /Volumes/Lexar-SSD/Dev/modelcat/apps/seller/src/embedded_terminal/session.rs ';
  const padLen = Math.max(4, targetWidth - basePrefix.length - 10);
  const filler = '.'.repeat(padLen);

  let out = '';
  for (let i = 0; i < ticks.length; i++) {
    const line1 = `${basePrefix}${filler} ${ticks[i]}`;
    const line2 = '  Use /model to switch models · esc to cancel';
    const line3 = '  > ';
    if (i === 0) {
      out += `${line1}\r\n${line2}\r\n${line3}`;
    } else {
      // Ink differential block erase for a 3-row block (valid ONLY when line1 does not wrap!).
      out += `\r\x1b[2K\x1b[1A\x1b[2K\x1b[1A\x1b[2K${line1}\r\n${line2}\r\n${line3}`;
    }
  }
  return out;
}

function buildHarnessHtml(stageWidthPx: number): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/vendor/xterm/xterm.css">
<style>
  html, body { margin: 0; padding: 0; background: #141618; color: #eee; }
  #terminal-workspace { width: ${stageWidthPx}px; height: 520px; position: relative; }
  #term-tabbar { height: 32px; display: flex; }
  #term-tab-list { display: flex; gap: 4px; }
  #term-workspace-body { width: ${stageWidthPx}px; height: 488px; }
  #term-stage { width: ${stageWidthPx}px; height: 488px; display: grid; }
  .term-pane { width: 100%; height: 100%; display: flex; flex-direction: column; }
  .term-pane-inner { flex: 1 1 auto; width: 100%; height: 460px; position: relative; }
</style>
</head>
<body>
<div id="terminal-workspace">
  <div id="term-tabbar"><div id="term-tab-list"></div></div>
  <div id="term-workspace-body">
    <div id="term-stage"></div>
  </div>
</div>
<script>
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  } catch {}
  localStorage.clear();

  window.__testTermRecords = [];
  window.__testSockets = [];
  window.__socketSessionId = function(ws) {
    const m = /\\/sessions\\/([^/]+)\\/ws/.exec(ws.url);
    return m ? decodeURIComponent(m[1]) : '';
  };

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
      const sid = window.__socketSessionId(this);
      const pane = sid ? document.querySelector('.term-pane[data-session-id="' + sid + '"]') : null;
      this.openedWhileParked = Boolean(pane && pane.closest('.term-pane-parking'));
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
    __sendJson(obj) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(obj) }));
    }
    __sendBytes(text) {
      const bytes = new TextEncoder().encode(text);
      this.dispatchEvent(new MessageEvent('message', { data: bytes.buffer }));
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
        window.__testTermRecords.push({ term: inst, ctorOpts: args[0] || {} });
        return inst;
      }
    });
  })();
</script>
<script src="/terminal.js"></script>
<script>
  window.__readBufferLines = function(termIdx) {
    const rec = window.__testTermRecords[termIdx];
    if (!rec) return [];
    const buf = rec.term.buffer.active;
    const lines = [];
    for (let y = 0; y < buf.length; y++) {
      const line = buf.getLine(y);
      if (!line) continue;
      const text = line.translateToString(true);
      if (text.trim()) lines.push(text);
    }
    return lines;
  };
  window.__waitTermFlush = function(termIdx) {
    const rec = window.__testTermRecords[termIdx];
    if (!rec) return Promise.resolve();
    return new Promise((resolve) => rec.term.write('', resolve));
  };
</script>
</body>
</html>`;
}

function createHarnessServer(): http.Server {
  return http.createServer((req, res) => {
    const parsed = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = parsed.pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/__test/reconnect.html') {
      const w = Number(parsed.searchParams.get('w') || '1060');
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buildHarnessHtml(Number.isFinite(w) && w >= 400 ? w : 1060));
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

const resolved = resolvePlaywrightBrowserType();
const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';

describe('terminal reconnect & scrollback replay geometry (Playwright WebKit)', () => {
  let server: http.Server | null = null;
  let port = 0;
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
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await closeServer(server);
  });

  it('initializes xterm at live PTY cols/rows, mounts before WS connect, replays wide Ink frames without stacking, and requests redraw after replay_done', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/reconnect.html?w=1080`, { waitUntil: 'load' });
      const inkStream = buildWideInkDifferentialStream(102);

      const session = {
        id: 'sess-agy-remote',
        title: 'Antigravity repo',
        tool_kind: 'agy',
        cwd: '/Users/remote/repo',
        status: 'running',
        agent_state: 'working',
        proxy_enabled: false,
        kitty_keyboard_active: true,
        cols: 120,
        rows: 30,
      };

      await page.evaluate(async (s) => {
        const w = window as TerminalReconnectWindow;
        const api = Object.assign(
          async (url: string) => {
            if (url === '/api/terminal/sessions') return { sessions: [s] };
            if (url.endsWith('/ticket')) return { ticket: 'tok-agy-1' };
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
      }, session);

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        return (w.__testTermRecords?.length ?? 0) === 1 && w.__testSockets?.[0]?.readyState === 1;
      });

      // Verify ctor received exact PTY cols/rows (NOT 80x24) and pane was mounted before WS opened!
      const preReplay = await page.evaluate(() => {
        const w = window as TerminalReconnectWindow;
        const rec = w.__testTermRecords![0];
        const ws = w.__testSockets![0];
        return {
          ctorCols: rec.ctorOpts.cols,
          ctorRows: rec.ctorOpts.rows,
          termCols: rec.term.cols,
          termRows: rec.term.rows,
          openedWhileParked: ws.openedWhileParked,
          sentBeforeReady: ws.sent.slice(),
        };
      });
      assert.equal(preReplay.ctorCols, 120, 'Terminal must initialize with session.cols (120), not default 80');
      assert.equal(preReplay.ctorRows, 30, 'Terminal must initialize with session.rows (30), not default 24');
      assert.equal(preReplay.openedWhileParked, false, 'active pane must be mounted before WebSocket opens');
      assert.deepEqual(
        preReplay.sentBeforeReady.filter((m) => m.type === 'resize'),
        [],
        'must NOT send premature resize before ready + scrollback replay completes',
      );

      // Deliver server `ready` + wide Ink scrollback + `replay_done`.
      await page.evaluate(
        async ({ s, stream }) => {
          const w = window as TerminalReconnectWindow;
          const ws = w.__testSockets![0];
          const byteLen = new TextEncoder().encode(stream).byteLength;
          ws.__sendJson({ type: 'ready', session: s, replay_bytes: byteLen, truncated: false });
          // Even if an animation frame ticks between ready and replay_done, resize must wait!
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
          ws.__sendBytes(stream);
          ws.__sendJson({ type: 'replay_done' });
          await w.__waitTermFlush!(0);
        },
        { s: session, stream: inkStream },
      );

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        return (w.__testSockets?.[0]?.sent ?? []).some((m) => m.type === 'resize' && m.redraw === true);
      });

      const afterReplay = await page.evaluate(() => {
        const w = window as TerminalReconnectWindow;
        const ws = w.__testSockets![0];
        return {
          lines: w.__readBufferLines!(0),
          resizes: ws.sent.filter((m) => m.type === 'resize'),
        };
      });

      const joined = afterReplay.lines.join('\n');
      assert.ok(joined.includes('1m 37s'), `expected final tick 1m 37s in buffer, got:\n${joined}`);
      for (const staleTick of ['40s', '52s', '59s', '1m 3s', '1m 33s']) {
        assert.ok(
          !joined.includes(staleTick),
          `stale Ink timer tick "${staleTick}" must NOT stack in buffer, got:\n${joined}`,
        );
      }
      assert.ok(
        afterReplay.resizes.some((m) => m.redraw === true && (m.cols ?? 0) >= 20 && (m.rows ?? 0) >= 5),
        `expected post-replay resize with redraw=true, got: ${JSON.stringify(afterReplay.resizes)}`,
      );
      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('replays 130-col scrollback BEFORE fitting to a narrower viewport, and handles server reset resync cleanly', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
    const page = await context.newPage();

    try {
      // Stage is 720px wide (~82 cols), whereas remote PTY was running at 130x30!
      await page.goto(`http://127.0.0.1:${port}/__test/reconnect.html?w=720`, { waitUntil: 'load' });
      const wideStream = buildWideInkDifferentialStream(115);

      const session = {
        id: 'sess-agy-narrow-vp',
        title: 'Antigravity narrow',
        tool_kind: 'agy',
        cwd: '/Users/remote/repo',
        status: 'running',
        agent_state: 'working',
        proxy_enabled: false,
        kitty_keyboard_active: true,
        cols: 130,
        rows: 30,
      };

      await page.evaluate(async (s) => {
        const w = window as TerminalReconnectWindow;
        const api = Object.assign(
          async (url: string) => {
            if (url === '/api/terminal/sessions') return { sessions: [s] };
            if (url.endsWith('/ticket')) return { ticket: 'tok-narrow' };
            return {};
          },
          { delete: async () => ({}), put: async () => ({}) },
        );
        w.modelcatTerminal!.configure(api, () => {}, {});
        w.modelcatTerminal!.onShow();
        await w.modelcatTerminal!.sync();
      }, session);

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        return w.__testSockets?.[0]?.readyState === 1;
      });

      const colsDuringReplay = await page.evaluate(
        async ({ s, stream }) => {
          const w = window as TerminalReconnectWindow;
          const ws = w.__testSockets![0];
          const term = w.__testTermRecords![0].term;
          const byteLen = new TextEncoder().encode(stream).byteLength;
          ws.__sendJson({ type: 'ready', session: s, replay_bytes: byteLen, truncated: false });
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
          const colsBeforeBytes = term.cols;
          ws.__sendBytes(stream);
          ws.__sendJson({ type: 'replay_done' });
          await w.__waitTermFlush!(0);
          return colsBeforeBytes;
        },
        { s: session, stream: wideStream },
      );
      assert.equal(colsDuringReplay, 130, 'xterm must stay at 130 cols while replaying 130-col scrollback');

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        const term = w.__testTermRecords?.[0]?.term;
        return Boolean(term && term.cols < 110);
      });

      const postNarrowFit = await page.evaluate(() => {
        const w = window as TerminalReconnectWindow;
        return {
          cols: w.__testTermRecords![0].term.cols,
          lines: w.__readBufferLines!(0),
        };
      });
      assert.ok(postNarrowFit.cols < 110, `expected xterm to fit narrower viewport after replay_done, got ${postNarrowFit.cols}`);
      const joined1 = postNarrowFit.lines.join('\n');
      assert.ok(joined1.includes('1m 37s'), `expected final tick after reflow, got:\n${joined1}`);
      for (const staleTick of ['40s', '52s', '59s', '1m 3s', '1m 33s']) {
        assert.ok(!joined1.includes(staleTick), `stale tick "${staleTick}" leaked during narrow viewport reconnect:\n${joined1}`);
      }

      // Now simulate a lagged broadcast `reset` from server where PTY is 125x28!
      const resetStream = buildWideInkDifferentialStream(112);
      const resetCheck = await page.evaluate(async (stream: string) => {
        const w = window as TerminalReconnectWindow;
        const ws = w.__testSockets![0];
        const term = w.__testTermRecords![0].term;
        ws.sent.length = 0;
        const byteLen = new TextEncoder().encode(stream).byteLength;
        ws.__sendJson({ type: 'reset', cols: 125, rows: 28, replay_bytes: byteLen, truncated: true });
        const colsRightAfterReset = term.cols;
        const rowsRightAfterReset = term.rows;
        ws.__sendBytes(stream);
        ws.__sendJson({ type: 'replay_done' });
        await w.__waitTermFlush!(0);
        return {
          colsRightAfterReset,
          rowsRightAfterReset,
          lines: w.__readBufferLines!(0),
          resizes: ws.sent.filter((m) => m.type === 'resize'),
        };
      }, resetStream);

      assert.equal(resetCheck.colsRightAfterReset, 125, 'reset must align xterm to server cols before replay');
      assert.equal(resetCheck.rowsRightAfterReset, 28, 'reset must align xterm to server rows before replay');
      const joinedReset = resetCheck.lines.join('\n');
      assert.ok(joinedReset.includes('1m 37s'), `expected 1m 37s after reset resync, got:\n${joinedReset}`);
      for (const staleTick of ['40s', '52s', '59s', '1m 3s', '1m 33s']) {
        assert.ok(!joinedReset.includes(staleTick), `stale tick "${staleTick}" leaked after reset resync:\n${joinedReset}`);
      }
      assert.ok(
        resetCheck.resizes.some((m) => m.redraw === true),
        `expected post-reset resize with redraw=true, got: ${JSON.stringify(resetCheck.resizes)}`,
      );
    } finally {
      await context.close();
    }
  });

  it('replays background tab at PTY dimensions and defers redraw nudge until tab becomes displayed', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 700 } });
    const page = await context.newPage();

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/reconnect.html?w=1080`, { waitUntil: 'load' });
      const bgInkStream = buildWideInkDifferentialStream(104);

      const sessions = [
        {
          id: 'sess-shell-front',
          title: 'Shell front',
          tool_kind: 'shell',
          cwd: '/Users/remote',
          status: 'running',
          agent_state: 'idle',
          proxy_enabled: false,
          kitty_keyboard_active: false,
          cols: 110,
          rows: 30,
        },
        {
          id: 'sess-agy-bg',
          title: 'Antigravity bg',
          tool_kind: 'agy',
          cwd: '/Users/remote/repo',
          status: 'running',
          agent_state: 'working',
          proxy_enabled: false,
          kitty_keyboard_active: true,
          cols: 120,
          rows: 30,
        },
      ];

      await page.evaluate(async (list) => {
        const w = window as TerminalReconnectWindow;
        const api = Object.assign(
          async (url: string) => {
            if (url === '/api/terminal/sessions') return { sessions: list };
            if (url.endsWith('/ticket')) return { ticket: 'tok-bg' };
            return {};
          },
          { delete: async () => ({}), put: async () => ({}) },
        );
        w.modelcatTerminal!.configure(api, () => {}, {});
        w.modelcatTerminal!.onShow();
        await w.modelcatTerminal!.sync();
      }, sessions);

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        return (w.__testSockets?.length ?? 0) === 2 && w.__testSockets!.every((s) => s.readyState === 1);
      });

      // Replay background agy tab while shell tab is active.
      const bgBeforeSwitch = await page.evaluate(
        async ({ list, stream }) => {
          const w = window as TerminalReconnectWindow;
          const bgWs = w.__testSockets!.find((s) => w.__socketSessionId!(s) === 'sess-agy-bg')!;
          const byteLen = new TextEncoder().encode(stream).byteLength;
          bgWs.__sendJson({ type: 'ready', session: list[1], replay_bytes: byteLen, truncated: false });
          bgWs.__sendBytes(stream);
          bgWs.__sendJson({ type: 'replay_done' });
          await w.__waitTermFlush!(1);
          return {
            lines: w.__readBufferLines!(1),
            resizesWhileHidden: bgWs.sent.filter((m) => m.type === 'resize'),
          };
        },
        { list: sessions, stream: bgInkStream },
      );

      assert.equal(bgBeforeSwitch.resizesWhileHidden.length, 0, 'hidden background tab must not send resize while parked');
      const bgJoined = bgBeforeSwitch.lines.join('\n');
      assert.ok(bgJoined.includes('1m 37s'), `expected clean background replay with 1m 37s, got:\n${bgJoined}`);
      for (const staleTick of ['40s', '52s', '59s', '1m 3s', '1m 33s']) {
        assert.ok(!bgJoined.includes(staleTick), `background tab stacked stale tick "${staleTick}":\n${bgJoined}`);
      }

      // Now switch to tab 2 (the background agy tab) -> pending redraw nudge fires!
      await page.evaluate(() => {
        const w = window as TerminalReconnectWindow;
        w.modelcatTerminal!.handleShortcutAction?.('switch_tab_n', { tabIndex: 2 });
      });

      await page.waitForFunction(() => {
        const w = window as TerminalReconnectWindow;
        const bgWs = w.__testSockets?.find((s) => w.__socketSessionId!(s) === 'sess-agy-bg');
        return Boolean(bgWs?.sent.some((m) => m.type === 'resize' && m.redraw === true));
      });
    } finally {
      await context.close();
    }
  });
});
