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

interface PlaywrightKeyboard {
  down(key: string): Promise<void>;
  up(key: string): Promise<void>;
}

interface PlaywrightMouse {
  click(x: number, y: number, options?: { button?: 'left' | 'right' | 'middle' }): Promise<void>;
}

interface PlaywrightPage {
  keyboard: PlaywrightKeyboard;
  mouse: PlaywrightMouse;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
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

interface TestHarnessWindow extends Window {
  __testTerms?: Array<TestXtermInstance>;
  __testSockets?: Array<TestMockSocket>;
  __openedUrls?: string[];
  __pushPtyText?: (text: string) => Promise<void>;
  modelcatTerminal?: {
    configure: (
      call: (url: string, opts?: Record<string, unknown>) => Promise<unknown>,
      toast?: (msg: string, tone?: string) => void,
      opts?: Record<string, unknown>,
    ) => void;
    onShow: () => void;
    onHide: () => void;
    sync: (fromPoll?: boolean) => Promise<void>;
    attachSession: (session: Record<string, unknown>) => void;
  };
}

interface TestMockSocket {
  readyState: number;
  dispatchEvent(ev: Event): boolean;
}

interface TestXtermCell {
  getChars(): string;
  getWidth(): number;
}

interface TestXtermLine {
  readonly length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell(x: number, cell?: TestXtermCell): TestXtermCell | undefined;
}

interface TestXtermInstance {
  cols: number;
  rows: number;
  buffer: {
    active: {
      viewportY: number;
      baseY: number;
      length: number;
      getLine(y: number): TestXtermLine | undefined;
      getNullCell(): TestXtermCell;
    };
  };
  write(data: string | Uint8Array, callback?: () => void): void;
  resize(cols: number, rows: number): void;
  _core?: {
    _bufferService?: {
      buffer?: {
        getNullCell?(): TestXtermCell;
      };
    };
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

const HARNESS_HTML = `<!doctype html>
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
  <div id="term-stage"></div>
  <div id="term-attention-toast" class="term-attention-toast" hidden></div>
</div>
<script>
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  } catch {}

  window.__testTerms = [];
  window.__testSockets = [];
  window.__openedUrls = [];

  window.open = function(url) {
    window.__openedUrls.push(String(url || ''));
    return null;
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
      window.__testSockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== MockWebSocket.CONNECTING) return;
        this.readyState = MockWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }
    send() {}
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
</script>
</body>
</html>`;

function createTerminalHarnessServer(): http.Server {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/__test/terminal-links.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(HARNESS_HTML);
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

const resolved = resolvePlaywrightBrowserType();

describe('terminal Cmd+Click link resolution does not corrupt xterm _nullCell (Playwright)', () => {
  let browser: PlaywrightBrowser | null = null;
  let server: http.Server | null = null;
  let origin = '';

  before(async () => {
    if (!resolved.browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 set, but ${resolved.skipReason}`);
      }
      return;
    }
    server = createTerminalHarnessServer();
    const port = await listenServer(server);
    origin = `http://127.0.0.1:${port}`;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await closeServer(server);
  });

  it('resolves OSC 8 and plain URLs on Cmd+Click while keeping erased and resized cells blank', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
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

    try {
      await page.goto(`${origin}/__test/terminal-links.html`, { waitUntil: 'load' });

      await page.evaluate(() => {
        const w = window as TestHarnessWindow;
        assertExists(w.modelcatTerminal, 'modelcatTerminal global must be loaded');
        const session = {
          id: 'sess-1',
          title: 'Test Shell',
          status: 'running',
          tool_kind: 'shell',
          cwd: '/tmp',
          agent_state: 'idle',
          created_at: Date.now(),
        };
        const mockApi = async (url: string): Promise<unknown> => {
          if (url === '/api/terminal/sessions') {
            return { sessions: [session] };
          }
          if (url === '/api/terminal/sessions/sess-1/ticket') {
            return { ticket: 'test-ticket-1' };
          }
          return {};
        };
        w.modelcatTerminal.configure(mockApi, () => {}, {});
        w.modelcatTerminal.onShow();
        w.modelcatTerminal.attachSession(session);

        function assertExists<T>(v: T | undefined, msg: string): asserts v is T {
          if (!v) throw new Error(msg);
        }
      });

      await page.waitForFunction(() => {
        const w = window as TestHarnessWindow;
        const screen = document.querySelector('.xterm-screen');
        if (!screen) return false;
        const rect = screen.getBoundingClientRect();
        return (
          (w.__testTerms?.length ?? 0) >= 1 &&
          (w.__testSockets?.length ?? 0) >= 1 &&
          w.__testSockets?.[0]?.readyState === 1 &&
          rect.width > 100 &&
          rect.height > 100
        );
      }, undefined, { timeout: 10000 });

      // Enable mouse tracking (?1000h + ?1006h) so attachMouseTrackingLinkHandler intercepts Cmd+Click,
      // and write:
      //   Row 0: OSC 8 hyperlink whose visible label ("click-s-link") differs from target URL
      //          and contains 's' at col 6 (proving OSC 8 cellData lookup is used, not plain regex).
      //   Row 1: Plain URL ("https://plain.example.com/docs") with 's' at col 4.
      //   Row 2: Plain characters ("0123456789abcdefghij") to test partial erases (EL 0 / ECH).
      await page.evaluate(async () => {
        const w = window as TestHarnessWindow;
        await w.__pushPtyText!(
          '\x1b[?1000h\x1b[?1006h' +
          '\x1b[1;1H\x1b]8;;https://osc8.example.com/path\x07click-s-link\x1b]8;;\x07   plain s\r\n' +
          'https://plain.example.com/docs\r\n' +
          '0123456789abcdefghij',
        );
      });

      const getCellClientPoint = async (row: number, col: number): Promise<{ x: number; y: number }> => {
        return page.evaluate(({ r, c }) => {
          const w = window as TestHarnessWindow;
          const term = w.__testTerms![0];
          const screen = document.querySelector('.xterm-screen');
          if (!screen) throw new Error('.xterm-screen missing');
          const rect = screen.getBoundingClientRect();
          const cellW = rect.width / term.cols;
          const cellH = rect.height / term.rows;
          return {
            x: rect.left + (c + 0.5) * cellW,
            y: rect.top + (r + 0.5) * cellH,
          };
        }, { r: row, c: col });
      };

      // Cmd+Click on 's' (col 6) inside the OSC 8 hyperlink on row 0.
      const oscPoint = await getCellClientPoint(0, 6);
      await page.keyboard.down('Meta');
      await page.mouse.click(oscPoint.x, oscPoint.y);
      await page.keyboard.up('Meta');

      // Cmd+Click on 's' (col 4) inside the plain URL on row 1.
      const plainPoint = await getCellClientPoint(1, 4);
      await page.keyboard.down('Meta');
      await page.mouse.click(plainPoint.x, plainPoint.y);
      await page.keyboard.up('Meta');

      const afterClicks = await page.evaluate(() => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        const internalNullChar = term._core?._bufferService?.buffer?.getNullCell?.()?.getChars?.() ?? null;
        return {
          openedUrls: [...(w.__openedUrls ?? [])],
          internalNullChar,
        };
      });

      assert.deepEqual(
        afterClicks.openedUrls,
        ['https://osc8.example.com/path', 'https://plain.example.com/docs'],
        'Cmd+Click must still resolve both OSC 8 hyperlinks and plain URLs',
      );
      assert.equal(
        afterClicks.internalNullChar,
        '',
        'xterm internal _nullCell must remain empty after Cmd+Click link resolution',
      );

      // Trigger eraseInLine (\x1b[2K and \x1b[K) and eraseChars (\x1b[10X) — all copy xterm's _nullCell.
      await page.evaluate(async () => {
        const w = window as TestHarnessWindow;
        await w.__pushPtyText!(
          '\x1b[2;1H\x1b[2K' + // Erase entire row 1 (1-based row 2)
          '\x1b[3;6H\x1b[K' +  // Erase row 2 from col 5 to end of line
          '\x1b[3;1H\x1b[4X',  // Erase 4 chars at row 2, col 0..3
        );
      });

      const afterLineErase = await page.evaluate(() => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        const active = term.buffer.active;
        const row1 = active.getLine(active.viewportY + 1);
        const row2 = active.getLine(active.viewportY + 2);
        const cell = active.getNullCell();
        const collectNonBlank = (line: TestXtermLine | undefined, startCol: number, endCol: number): string[] => {
          const bad: string[] = [];
          if (!line) return ['<missing line>'];
          for (let c = startCol; c < endCol; c++) {
            line.getCell(c, cell);
            const ch = cell.getChars();
            if (ch !== '' && ch !== ' ') bad.push(`col${c}:${JSON.stringify(ch)}`);
          }
          return bad;
        };
        return {
          row1Bad: collectNonBlank(row1, 0, term.cols),
          row2PrefixBad: collectNonBlank(row2, 0, 4),
          row2KeptChar: row2?.getCell(4, cell)?.getChars() ?? null,
          row2SuffixBad: collectNonBlank(row2, 5, term.cols),
        };
      });

      assert.deepEqual(afterLineErase.row1Bad, [], 'EL 2 (\\x1b[2K) erased cells must stay blank, never "s"');
      assert.deepEqual(afterLineErase.row2PrefixBad, [], 'ECH (\\x1b[4X) erased cells must stay blank, never "s"');
      assert.equal(afterLineErase.row2KeptChar, '4', 'unerased cell at row 2 col 4 should remain intact');
      assert.deepEqual(afterLineErase.row2SuffixBad, [], 'EL 0 (\\x1b[K) erased cells must stay blank, never "s"');

      // Trigger eraseInDisplay (\x1b[2J, Ctrl+L) and terminal resize — both fill new/erased cells from _nullCell.
      const afterDisplayEraseAndResize = await page.evaluate(async () => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        await w.__pushPtyText!('\x1b[2J\x1b[H');
        const origCols = term.cols;
        const origRows = term.rows;
        term.resize(origCols + 16, origRows + 4);
        const active = term.buffer.active;
        const cell = active.getNullCell();
        const polluted: string[] = [];
        for (let r = 0; r < term.rows; r++) {
          const line = active.getLine(active.viewportY + r);
          if (!line) continue;
          for (let c = 0; c < term.cols; c++) {
            line.getCell(c, cell);
            const ch = cell.getChars();
            if (ch !== '' && ch !== ' ') {
              polluted.push(`r${r}c${c}:${JSON.stringify(ch)}`);
              if (polluted.length >= 10) break;
            }
          }
          if (polluted.length >= 10) break;
        }
        return { polluted, cols: term.cols, rows: term.rows };
      });

      assert.deepEqual(
        afterDisplayEraseAndResize.polluted,
        [],
        'ED 2 (\\x1b[2J) and terminal resize must produce only blank cells, never "s"',
      );

      assert.deepEqual(consoleErrors, [], 'no console.error during terminal link test');
      assert.deepEqual(pageErrors, [], 'no uncaught pageerror during terminal link test');
      assert.deepEqual(httpErrors, [], 'no HTTP >= 400 responses during terminal link test');
    } finally {
      await context.close();
    }
  });

  it('suppresses in-app done toast for already-displayed tab and auto-dismisses on return/focus', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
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

    try {
      await page.goto(`${origin}/__test/terminal-links.html`, { waitUntil: 'load' });

      const result = await page.evaluate(async () => {
        const w = window as TestHarnessWindow;
        if (!w.modelcatTerminal) throw new Error('modelcatTerminal global missing');
        const toastEl = document.getElementById('term-attention-toast');
        if (!toastEl) throw new Error('term-attention-toast missing');

        const sessions = [
          {
            id: 'sess-agy',
            title: 'Antigravity',
            status: 'running',
            tool_kind: 'agy',
            cwd: '/Users/creek',
            agent_state: 'working',
            last_line: 'Generating · 0m07s',
            created_at: Date.now(),
          },
          {
            id: 'sess-other',
            title: 'Shell',
            status: 'running',
            tool_kind: 'shell',
            cwd: '/tmp',
            agent_state: 'idle',
            last_line: 'creek@mac %',
            created_at: Date.now() + 1,
          },
        ];

        const mockApi = async (url: string): Promise<unknown> => {
          if (url === '/api/terminal/sessions') {
            return { sessions: sessions.map((s) => ({ ...s })) };
          }
          if (url.endsWith('/ticket')) {
            return { ticket: 'test-ticket' };
          }
          return { ok: true };
        };

        w.modelcatTerminal.configure(mockApi, () => {}, {});
        w.modelcatTerminal.onShow();
        await w.modelcatTerminal.sync(false);
        w.modelcatTerminal.attachSession({ ...sessions[0] });

        // 1) Window hidden while sess-agy is already displayed: working -> done must NOT show in-app toast.
        document.documentElement.dataset.windowHidden = 'true';
        window.dispatchEvent(new Event('modelcat-visibility'));
        sessions[0].agent_state = 'done';
        sessions[0].last_line = 'Done! All checks passed.';
        await w.modelcatTerminal.sync(true);
        const hiddenWhenWindowHidden = toastEl.hidden;

        // Restore window visibility and reset sess-agy back to working.
        document.documentElement.dataset.windowHidden = 'false';
        window.dispatchEvent(new Event('modelcat-visibility'));
        sessions[0].agent_state = 'working';
        sessions[0].last_line = 'Generating · 0m09s';
        await w.modelcatTerminal.sync(true);

        // 2) User switches away from Terminal page (onHide): working -> done DOES show toast,
        //    and returning via onShow() immediately auto-dismisses it!
        w.modelcatTerminal.onHide();
        sessions[0].agent_state = 'done';
        sessions[0].last_line = 'Build complete.';
        await w.modelcatTerminal.sync(true);
        const shownWhileOnOtherPage = !toastEl.hidden && toastEl.dataset.sessionId === 'sess-agy';

        w.modelcatTerminal.onShow();
        const dismissedOnReturnToPage = toastEl.hidden;

        // 3) User switches to another tab (sess-other): sess-agy working -> done shows toast,
        //    and switching back to sess-agy immediately auto-dismisses it!
        sessions[0].agent_state = 'working';
        sessions[0].last_line = 'Running tests...';
        await w.modelcatTerminal.sync(true);
        w.modelcatTerminal.attachSession({ ...sessions[1] });
        sessions[0].agent_state = 'done';
        sessions[0].last_line = 'All tests passed.';
        await w.modelcatTerminal.sync(true);
        const shownWhileOnOtherTab = !toastEl.hidden && toastEl.dataset.sessionId === 'sess-agy';

        w.modelcatTerminal.attachSession({ ...sessions[0] });
        const dismissedOnSwitchToTab = toastEl.hidden && toastEl.dataset.sessionId === undefined;

        // 4) Hidden window + two sessions finishing in the same poll: displayed sess-agy must NOT
        //    shadow background sess-other-ai's in-app toast!
        sessions.push({
          id: 'sess-bg-claude',
          title: 'Claude',
          status: 'running',
          tool_kind: 'claude',
          cwd: '/tmp/bg',
          agent_state: 'working',
          last_line: 'Working · 4s',
          created_at: Date.now() + 2,
        });
        sessions[0].agent_state = 'working';
        sessions[0].last_line = 'Generating · 0m10s';
        await w.modelcatTerminal.sync(false);
        w.modelcatTerminal.attachSession({ ...sessions[0] });
        document.documentElement.dataset.windowHidden = 'true';
        window.dispatchEvent(new Event('modelcat-visibility'));
        sessions[2].agent_state = 'done';
        sessions[2].last_line = 'Background task finished.';
        sessions[0].agent_state = 'done';
        sessions[0].last_line = 'Displayed task finished.';
        await w.modelcatTerminal.sync(true);
        const bgToastNotShadowed = !toastEl.hidden && toastEl.dataset.sessionId === 'sess-bg-claude';

        // Restoring window visibility while still on sess-agy keeps bg toast; switching to sess-bg-claude dismisses it.
        document.documentElement.dataset.windowHidden = 'false';
        window.dispatchEvent(new Event('modelcat-visibility'));
        const bgToastStaysWhileOnOtherTab = !toastEl.hidden && toastEl.dataset.sessionId === 'sess-bg-claude';
        w.modelcatTerminal.attachSession({ ...sessions[2] });
        const bgToastDismissedOnFocus = toastEl.hidden && toastEl.dataset.sessionId === undefined;

        return {
          hiddenWhenWindowHidden,
          shownWhileOnOtherPage,
          dismissedOnReturnToPage,
          shownWhileOnOtherTab,
          dismissedOnSwitchToTab,
          bgToastNotShadowed,
          bgToastStaysWhileOnOtherTab,
          bgToastDismissedOnFocus,
        };
      });

      assert.equal(
        result.hiddenWhenWindowHidden,
        true,
        'in-app done toast must NOT appear for already-displayed tab when window is hidden',
      );
      assert.equal(
        result.shownWhileOnOtherPage,
        true,
        'in-app done toast should show when user is on another ModelCat page',
      );
      assert.equal(
        result.dismissedOnReturnToPage,
        true,
        'in-app done toast must auto-dismiss when returning to the terminal page displaying that tab',
      );
      assert.equal(
        result.shownWhileOnOtherTab,
        true,
        'in-app done toast should show when another terminal tab is active',
      );
      assert.equal(
        result.dismissedOnSwitchToTab,
        true,
        'in-app done toast must auto-dismiss and clear sessionId when switching back to that terminal tab',
      );
      assert.equal(
        result.bgToastNotShadowed,
        true,
        'displayed done session while window hidden must not shadow a background done session in-app toast',
      );
      assert.equal(
        result.bgToastStaysWhileOnOtherTab,
        true,
        'background session toast must remain visible until user actually views that background tab',
      );
      assert.equal(
        result.bgToastDismissedOnFocus,
        true,
        'background session toast must dismiss as soon as user switches to it',
      );

      assert.deepEqual(consoleErrors, [], 'no console.error during attention toast test');
      assert.deepEqual(pageErrors, [], 'no uncaught pageerror during attention toast test');
      assert.deepEqual(httpErrors, [], 'no HTTP >= 400 responses during attention toast test');
    } finally {
      await context.close();
    }
  });
});
