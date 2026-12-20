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
  click(selector: string): Promise<void>;
  screenshot(options?: { path?: string; fullPage?: boolean }): Promise<Buffer>;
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

interface TestXtermInstance {
  cols: number;
  rows: number;
  buffer: {
    active: {
      type: 'normal' | 'alternate';
      baseY: number;
      viewportY: number;
    };
  };
  write(data: string | Uint8Array, callback?: () => void): void;
  scrollLines(amount: number): void;
  scrollToTop(): void;
  scrollToBottom(): void;
  focus(): void;
  blur(): void;
}

interface TestTermRecord {
  term: TestXtermInstance;
  ctorOpts: Record<string, unknown>;
}

interface TestMockSocket {
  url: string;
  readyState: number;
  sent: Array<{ type?: string; cols?: number; rows?: number; redraw?: boolean; data?: string }>;
  dispatchEvent(ev: Event): boolean;
  __sendJson(obj: Record<string, unknown>): void;
  __sendBytes(text: string): void;
}

interface TerminalScrollWindow extends Window {
  __testTermRecords?: TestTermRecord[];
  __testSockets?: TestMockSocket[];
  __socketSessionId?: (ws: TestMockSocket) => string;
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
    attachSession: (session: Record<string, unknown>, targetSlotIndex?: number | null) => void;
    applyTheme: (theme?: string, mode?: string) => void;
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

function buildScrollbackLines(count: number, prefix = 'line'): string {
  let out = '';
  for (let i = 1; i <= count; i++) {
    out += `${prefix} ${String(i).padStart(3, '0')}: ModelCat embedded terminal scrollback sample output\r\n`;
  }
  return out;
}

function buildHarnessHtml(theme: 'light' | 'dark'): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/vendor/xterm/xterm.css">
<link rel="stylesheet" href="/workspace.css">
<style>
  html, body { width: 100%; height: 100%; margin: 0; padding: 0; }
  .workspace-main { width: 100%; height: 100%; display: flex; flex-direction: column; }
  #app { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; }
</style>
</head>
<body data-active-page="terminal">
<main class="workspace-main">
  <div id="app">
    <section id="terminal-workspace" class="terminal-workspace">
      <div id="term-tabbar" class="term-tabbar">
        <div id="term-tab-list" class="term-tab-list"></div>
        <div class="term-tabbar-actions"></div>
      </div>
      <div id="term-workspace-body" class="term-workspace-body">
        <div id="term-stage" class="term-stage"></div>
      </div>
    </section>
  </div>
</main>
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
    if (pathname === '/__test/scroll-bottom.html') {
      const theme = parsed.searchParams.get('theme') === 'light' ? 'light' : 'dark';
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buildHarnessHtml(theme));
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

describe('terminal floating jump-to-bottom button (Playwright WebKit)', () => {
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

  it('stays hidden at bottom, appears when scrolled up, switches to new-output without yanking scroll, and jumps & focuses on click (Light & Dark)', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const screenshotDir = process.env.SCROLL_BOTTOM_SCREENSHOT_DIR || '';

    for (const theme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ viewport: { width: 1080, height: 640 } });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
      });

      try {
        await page.goto(`http://127.0.0.1:${port}/__test/scroll-bottom.html?theme=${theme}`, {
          waitUntil: 'load',
        });

        const session = {
          id: `sess-scroll-${theme}`,
          title: 'Shell workspace',
          tool_kind: 'shell',
          cwd: '/Users/dev/project',
          status: 'running',
          agent_state: 'idle',
          proxy_enabled: false,
          cols: 100,
          rows: 26,
        };

        await page.evaluate(async (s) => {
          const w = window as TerminalScrollWindow;
          const api = Object.assign(
            async (url: string) => {
              if (url === '/api/terminal/sessions') return { sessions: [s] };
              if (url.endsWith('/ticket')) return { ticket: 'tok-scroll-1' };
              return {};
            },
            { delete: async () => ({}), put: async () => ({}) },
          );
          w.modelcatTerminal!.configure(api, () => {}, {});
          w.modelcatTerminal!.onShow();
          await w.modelcatTerminal!.sync();
        }, session);

        await page.waitForFunction(() => {
          const w = window as TerminalScrollWindow;
          return (w.__testTermRecords?.length ?? 0) === 1 && w.__testSockets?.[0]?.readyState === 1;
        });

        // Deliver initial ready + replay with enough scrollback lines.
        const initialHistory = buildScrollbackLines(90, 'history');
        await page.evaluate(
          async ({ s, text }) => {
            const w = window as TerminalScrollWindow;
            const ws = w.__testSockets![0];
            const byteLen = new TextEncoder().encode(text).byteLength;
            ws.__sendJson({ type: 'ready', session: s, replay_bytes: byteLen, truncated: false });
            ws.__sendBytes(text);
            ws.__sendJson({ type: 'replay_done' });
            await w.__waitTermFlush!(0);
            await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          },
          { s: session, text: initialHistory },
        );

        // 1. At bottom on initial load -> button MUST be hidden.
        const initialState = await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;
          return {
            baseY: term.buffer.active.baseY,
            viewportY: term.buffer.active.viewportY,
            hidden: btn.hidden,
            visibleAttr: btn.dataset.visible,
            newOutputAttr: btn.dataset.newOutput,
          };
        });
        assert.ok(initialState.baseY > 20, `expected scrollback history (baseY=${initialState.baseY})`);
        assert.equal(initialState.baseY - initialState.viewportY, 0, 'terminal should start at bottom');
        assert.equal(initialState.hidden, true, 'button must be hidden at bottom on initial load');
        assert.equal(initialState.visibleAttr, 'false');
        assert.equal(initialState.newOutputAttr, 'false');

        // 2. Scroll up via .xterm-viewport DOM scroll (canceling post-replay pin via wheel event first).
        await page.evaluate(async () => {
          const paneInner = document.querySelector<HTMLElement>('.term-pane-inner')!;
          paneInner.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
          const vp = document.querySelector<HTMLElement>('.xterm-viewport')!;
          vp.scrollTop = 0;
          vp.dispatchEvent(new Event('scroll'));
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        });

        await page.waitForFunction(() => {
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn');
          return Boolean(btn && !btn.hidden && btn.dataset.visible === 'true');
        });

        const scrolledUpState = await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const pane = document.querySelector<HTMLElement>('.term-pane')!;
          const btn = pane.querySelector<HTMLButtonElement>('.term-scroll-bottom-btn')!;
          const dot = btn.querySelector<HTMLElement>('.term-scroll-bottom-dot')!;
          const paneRect = pane.getBoundingClientRect();
          const btnRect = btn.getBoundingClientRect();
          return {
            baseY: term.buffer.active.baseY,
            viewportY: term.buffer.active.viewportY,
            hidden: btn.hidden,
            newOutput: btn.dataset.newOutput,
            label: btn.textContent?.trim(),
            dotDisplay: getComputedStyle(dot).display,
            btnRect: {
              left: btnRect.left,
              right: btnRect.right,
              top: btnRect.top,
              bottom: btnRect.bottom,
              width: btnRect.width,
              height: btnRect.height,
            },
            paneRect: {
              left: paneRect.left,
              right: paneRect.right,
              top: paneRect.top,
              bottom: paneRect.bottom,
            },
          };
        });
        assert.ok(scrolledUpState.baseY - scrolledUpState.viewportY > 2, 'should be scrolled above bottom');
        assert.equal(scrolledUpState.hidden, false);
        assert.equal(scrolledUpState.newOutput, 'false');
        assert.equal(scrolledUpState.label, '回到底部');
        assert.equal(scrolledUpState.dotDisplay, 'none', 'accent dot must be hidden before new output');
        assert.ok(scrolledUpState.btnRect.width > 50 && scrolledUpState.btnRect.height >= 24);
        assert.ok(
          scrolledUpState.btnRect.right < scrolledUpState.paneRect.right - 20
            && scrolledUpState.btnRect.bottom < scrolledUpState.paneRect.bottom - 10,
          `button must sit cleanly inside bottom-right of pane with scrollbar clearance: ${JSON.stringify(scrolledUpState)}`,
        );

        if (screenshotDir) {
          await page.evaluate(() => new Promise((r) => setTimeout(r, 180)));
          await page.screenshot({ path: path.join(screenshotDir, `scroll-bottom-${theme}-default.png`) });
        }

        // 2b. Pure OSC title update while scrolled up must NOT falsely mark new output.
        await page.evaluate(async () => {
          const w = window as TerminalScrollWindow;
          w.__testSockets![0].__sendBytes('\x1b]0;ModelCat Title Update\x07');
          await w.__waitTermFlush!(0);
        });
        const afterOsc = await page.evaluate(() => {
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;
          return { newOutput: btn.dataset.newOutput, label: btn.textContent?.trim() };
        });
        assert.equal(afterOsc.newOutput, 'false', 'pure OSC title sequence should not trigger new-output indicator');
        assert.equal(afterOsc.label, '回到底部');

        // 3. New visible output arrives while scrolled up -> switches to new-output state WITHOUT yanking scroll!
        const viewportYBeforeOutput = scrolledUpState.viewportY;
        await page.evaluate(async () => {
          const w = window as TerminalScrollWindow;
          w.__testSockets![0].__sendBytes('fresh line 1: build succeeded\r\nfresh line 2: ready\r\n');
          await w.__waitTermFlush!(0);
        });

        const newOutputState = await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;
          const dot = btn.querySelector<HTMLElement>('.term-scroll-bottom-dot')!;
          return {
            baseY: term.buffer.active.baseY,
            viewportY: term.buffer.active.viewportY,
            hidden: btn.hidden,
            newOutput: btn.dataset.newOutput,
            label: btn.textContent?.trim(),
            dotDisplay: getComputedStyle(dot).display,
          };
        });
        assert.equal(newOutputState.viewportY, viewportYBeforeOutput, 'new output must NOT yank scroll position');
        assert.ok(newOutputState.baseY > scrolledUpState.baseY, 'baseY should grow with new output');
        assert.equal(newOutputState.hidden, false);
        assert.equal(newOutputState.newOutput, 'true');
        assert.equal(newOutputState.label, '有新输出');
        assert.notEqual(newOutputState.dotDisplay, 'none', 'accent dot must be visible for new output');

        if (screenshotDir) {
          await page.evaluate(() => new Promise((r) => setTimeout(r, 180)));
          await page.screenshot({ path: path.join(screenshotDir, `scroll-bottom-${theme}-new-output.png`) });
        }

        // 4. Blur terminal first, then click the button -> jumps to bottom, hides button, focuses xterm!
        await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          w.__testTermRecords![0].term.blur();
          (document.activeElement as HTMLElement | null)?.blur?.();
        });
        await page.click('.term-pane .term-scroll-bottom-btn');

        const afterClick = await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const pane = document.querySelector<HTMLElement>('.term-pane')!;
          const btn = pane.querySelector<HTMLButtonElement>('.term-scroll-bottom-btn')!;
          const textarea = pane.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea');
          return {
            baseY: term.buffer.active.baseY,
            viewportY: term.buffer.active.viewportY,
            hidden: btn.hidden,
            visibleAttr: btn.dataset.visible,
            newOutputAttr: btn.dataset.newOutput,
            focusedXterm: Boolean(textarea && document.activeElement === textarea),
          };
        });
        assert.equal(afterClick.baseY - afterClick.viewportY, 0, 'clicking button must jump terminal to bottom');
        assert.equal(afterClick.hidden, true, 'button must hide after jumping to bottom');
        assert.equal(afterClick.visibleAttr, 'false');
        assert.equal(afterClick.newOutputAttr, 'false');
        assert.equal(afterClick.focusedXterm, true, 'clicking button must return keyboard focus to xterm');

        // Wait one frame for the click's viewport scrollTop sync event to settle before synthetic scrollLines().
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(undefined))));

        // 5. Scroll up within tolerance (<= 2 lines) stays hidden; > 2 lines shows again.
        const thresholdCheck = await page.evaluate(async () => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;
          term.scrollLines(-2);
          const atTwoLines = { hidden: btn.hidden, delta: term.buffer.active.baseY - term.buffer.active.viewportY };
          term.scrollLines(-1);
          const atThreeLines = { hidden: btn.hidden, delta: term.buffer.active.baseY - term.buffer.active.viewportY };
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
          return { atTwoLines, atThreeLines };
        });
        assert.equal(thresholdCheck.atTwoLines.delta, 2);
        assert.equal(thresholdCheck.atTwoLines.hidden, true, 'button must remain hidden within 2 lines of bottom');
        assert.equal(thresholdCheck.atThreeLines.delta, 3);
        assert.equal(thresholdCheck.atThreeLines.hidden, false, 'button must appear once > 2 lines above bottom');

        // 6. Alternate screen buffer (\x1b[?1049h) hides button; returning (\x1b[?1049l) restores state accurately!
        const altScreenCheck = await page.evaluate(async () => {
          const w = window as TerminalScrollWindow;
          const term = w.__testTermRecords![0].term;
          const ws = w.__testSockets![0];
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;

          // Enter alternate screen while normal buffer is scrolled up.
          ws.__sendBytes('\x1b[?1049h\x1b[2J\x1b[HAlternate TUI screen\r\n');
          await w.__waitTermFlush!(0);
          const inAlt = {
            type: term.buffer.active.type,
            hidden: btn.hidden,
            newOutput: btn.dataset.newOutput,
          };

          // More output in alternate screen must keep button hidden.
          ws.__sendBytes('TUI redraw line\r\n');
          await w.__waitTermFlush!(0);
          const inAltAfterOutput = {
            type: term.buffer.active.type,
            hidden: btn.hidden,
            newOutput: btn.dataset.newOutput,
          };

          // Exit alternate screen -> normal buffer is still scrolled up -> button returns!
          ws.__sendBytes('\x1b[?1049l');
          await w.__waitTermFlush!(0);
          const backToNormal = {
            type: term.buffer.active.type,
            delta: term.buffer.active.baseY - term.buffer.active.viewportY,
            hidden: btn.hidden,
          };

          return { inAlt, inAltAfterOutput, backToNormal };
        });
        assert.equal(altScreenCheck.inAlt.type, 'alternate');
        assert.equal(altScreenCheck.inAlt.hidden, true, 'button must hide in alternate screen buffer');
        assert.equal(altScreenCheck.inAltAfterOutput.hidden, true, 'button must stay hidden on alternate screen output');
        assert.equal(altScreenCheck.backToNormal.type, 'normal');
        assert.ok(altScreenCheck.backToNormal.delta > 2);
        assert.equal(altScreenCheck.backToNormal.hidden, false, 'button must restore when returning to scrolled-up normal buffer');

        // 7. Clear terminal shortcut hides button immediately.
        await page.evaluate(() => {
          const w = window as TerminalScrollWindow;
          w.modelcatTerminal!.handleShortcutAction?.('clear_terminal');
        });
        const afterClear = await page.evaluate(() => {
          const btn = document.querySelector<HTMLButtonElement>('.term-pane .term-scroll-bottom-btn')!;
          return { hidden: btn.hidden, newOutput: btn.dataset.newOutput };
        });
        assert.equal(afterClear.hidden, true, 'clear_terminal must hide button');
        assert.equal(afterClear.newOutput, 'false');

        assert.deepEqual(errors, [], `unexpected browser errors in ${theme} theme: ${errors.join('; ')}`);
      } finally {
        await context.close();
      }
    }
  });

  it('tracks independent per-pane jump-to-bottom buttons in multi-pane split layouts and resets cleanly on WS reset', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const screenshotDir = process.env.SCROLL_BOTTOM_SCREENSHOT_DIR || '';
    const context = await browser.newContext({ viewport: { width: 1120, height: 640 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/scroll-bottom.html?theme=dark`, {
        waitUntil: 'load',
      });

      const sessA = {
        id: 'sess-pane-a',
        title: 'Claude repo-a',
        tool_kind: 'claude',
        cwd: '/Users/dev/repo-a',
        status: 'running',
        agent_state: 'working',
        proxy_enabled: false,
        cols: 60,
        rows: 26,
      };
      const sessB = {
        id: 'sess-pane-b',
        title: 'Shell repo-b',
        tool_kind: 'shell',
        cwd: '/Users/dev/repo-b',
        status: 'running',
        agent_state: 'idle',
        proxy_enabled: false,
        cols: 60,
        rows: 26,
      };

      await page.evaluate(
        async ({ a, b }) => {
          const w = window as TerminalScrollWindow;
          let createdSecond = false;
          const api = Object.assign(
            async (url: string, body?: Record<string, unknown>) => {
              if (url === '/api/terminal/sessions' && body && body.tool === 'shell') {
                createdSecond = true;
                return b;
              }
              if (url === '/api/terminal/sessions') {
                return { sessions: createdSecond ? [a, b] : [a] };
              }
              if (url.endsWith('/ticket')) return { ticket: 'tok-multi' };
              return {};
            },
            { delete: async () => ({}), put: async () => ({}) },
          );
          w.modelcatTerminal!.configure(api, () => {}, {});
          w.modelcatTerminal!.onShow();
          await w.modelcatTerminal!.sync();
          // Split right -> creates 1x2 layout with sessA on left, then attach sessB into slot 1.
          w.modelcatTerminal!.handleShortcutAction?.('split_right');
          createdSecond = true;
          w.modelcatTerminal!.attachSession(b, 1);
        },
        { a: sessA, b: sessB },
      );

      await page.waitForFunction(() => {
        const w = window as TerminalScrollWindow;
        return (
          (w.__testTermRecords?.length ?? 0) === 2
          && (w.__testSockets?.length ?? 0) === 2
          && w.__testSockets!.every((s) => s.readyState === 1)
        );
      });

      // Populate scrollback in both panes.
      const histA = buildScrollbackLines(80, 'pane-a');
      const histB = buildScrollbackLines(80, 'pane-b');
      await page.evaluate(
        async ({ a, b, textA, textB }) => {
          const w = window as TerminalScrollWindow;
          const wsA = w.__testSockets!.find((s) => w.__socketSessionId!(s) === a.id)!;
          const wsB = w.__testSockets!.find((s) => w.__socketSessionId!(s) === b.id)!;
          wsA.__sendJson({ type: 'ready', session: a, replay_bytes: new TextEncoder().encode(textA).byteLength });
          wsA.__sendBytes(textA);
          wsA.__sendJson({ type: 'replay_done' });
          wsB.__sendJson({ type: 'ready', session: b, replay_bytes: new TextEncoder().encode(textB).byteLength });
          wsB.__sendBytes(textB);
          wsB.__sendJson({ type: 'replay_done' });
          await w.__waitTermFlush!(0);
          await w.__waitTermFlush!(1);
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        },
        { a: sessA, b: sessB, textA: histA, textB: histB },
      );

      // Scroll pane A up and deliver new output to pane A; keep pane B at bottom.
      await page.evaluate(async () => {
        const w = window as TerminalScrollWindow;
        const paneA = document.querySelector<HTMLElement>('.term-pane[data-session-id="sess-pane-a"]')!;
        paneA.querySelector('.term-pane-inner')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        w.__testTermRecords![0].term.scrollToTop();
        const wsA = w.__testSockets!.find((s) => w.__socketSessionId!(s) === 'sess-pane-a')!;
        wsA.__sendBytes('pane-a brand new streamed line!\r\n');
        await w.__waitTermFlush!(0);
      });

      const onlyPaneA = await page.evaluate(() => {
        const btnA = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-a"] .term-scroll-bottom-btn')!;
        const btnB = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-b"] .term-scroll-bottom-btn')!;
        return {
          aHidden: btnA.hidden,
          aNewOutput: btnA.dataset.newOutput,
          aLabel: btnA.textContent?.trim(),
          bHidden: btnB.hidden,
        };
      });
      assert.equal(onlyPaneA.aHidden, false, 'pane A button must be visible');
      assert.equal(onlyPaneA.aNewOutput, 'true', 'pane A button must indicate new output');
      assert.equal(onlyPaneA.aLabel, '有新输出');
      assert.equal(onlyPaneA.bHidden, true, 'pane B button must stay hidden while at bottom');

      // Now scroll pane B up as well (no new output yet) -> pane A shows 有新输出, pane B shows 回到底部!
      await page.evaluate(async () => {
        const w = window as TerminalScrollWindow;
        const paneB = document.querySelector<HTMLElement>('.term-pane[data-session-id="sess-pane-b"]')!;
        paneB.querySelector('.term-pane-inner')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        w.__testTermRecords![1].term.scrollToTop();
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
      });

      if (screenshotDir) {
        await page.evaluate(() => new Promise((r) => setTimeout(r, 180)));
        await page.screenshot({ path: path.join(screenshotDir, 'scroll-bottom-multipane-dark.png') });
      }

      // Click pane A's button -> ONLY pane A jumps to bottom; pane B stays scrolled up!
      await page.click('.term-pane[data-session-id="sess-pane-a"] .term-scroll-bottom-btn');
      const afterClickA = await page.evaluate(() => {
        const w = window as TerminalScrollWindow;
        const termA = w.__testTermRecords![0].term;
        const termB = w.__testTermRecords![1].term;
        const btnA = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-a"] .term-scroll-bottom-btn')!;
        const btnB = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-b"] .term-scroll-bottom-btn')!;
        return {
          aDelta: termA.buffer.active.baseY - termA.buffer.active.viewportY,
          bDelta: termB.buffer.active.baseY - termB.buffer.active.viewportY,
          aHidden: btnA.hidden,
          bHidden: btnB.hidden,
          bLabel: btnB.textContent?.trim(),
        };
      });
      assert.equal(afterClickA.aDelta, 0, 'pane A must be at bottom after click');
      assert.equal(afterClickA.aHidden, true, 'pane A button must hide after click');
      assert.ok(afterClickA.bDelta > 2, 'pane B must remain scrolled up');
      assert.equal(afterClickA.bHidden, false, 'pane B button must remain visible');
      assert.equal(afterClickA.bLabel, '回到底部');

      // Server WS `reset` on pane B must hide pane B's button cleanly.
      await page.evaluate(async () => {
        const w = window as TerminalScrollWindow;
        const wsB = w.__testSockets!.find((s) => w.__socketSessionId!(s) === 'sess-pane-b')!;
        wsB.__sendJson({ type: 'reset', cols: 60, rows: 26, replay_bytes: 0 });
        await w.__waitTermFlush!(1);
      });
      const afterResetB = await page.evaluate(() => {
        const btnB = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-b"] .term-scroll-bottom-btn')!;
        return { hidden: btnB.hidden, newOutput: btnB.dataset.newOutput };
      });
      assert.equal(afterResetB.hidden, true, 'WS reset must hide pane B button');
      assert.equal(afterResetB.newOutput, 'false');

      // Enabling native Metal renderer must force WebUI .term-scroll-bottom-btn hidden
      // (both via JS sync AND CSS data-native-renderer="true") so it never duplicates the native pill.
      const nativeHideState = await page.evaluate(async () => {
        const w = window as TerminalScrollWindow & {
          modelcatTerminal?: {
            setNativeTerminalCapability?: (supported: boolean, pref?: 'native' | 'web') => void;
          };
        };
        const termB = w.__testTermRecords![1].term;
        const paneB = document.querySelector<HTMLElement>('.term-pane[data-session-id="sess-pane-b"]')!;
        const wsB = w.__testSockets!.find((s) => w.__socketSessionId!(s) === 'sess-pane-b')!;
        wsB.__sendBytes(Array.from({ length: 70 }, (_, i) => `native-check-${i}\r\n`).join(''));
        await w.__waitTermFlush!(1);
        paneB.querySelector('.term-pane-inner')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        termB.scrollToTop();
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));

        const btnB = document.querySelector<HTMLButtonElement>('.term-pane[data-session-id="sess-pane-b"] .term-scroll-bottom-btn')!;
        const visibleInWeb = !btnB.hidden && getComputedStyle(btnB).display !== 'none';

        w.modelcatTerminal?.setNativeTerminalCapability?.(true, 'native');
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        const stage = document.getElementById('term-stage')!;
        const hiddenInNative = btnB.hidden && getComputedStyle(btnB).display === 'none';
        // Even if the hidden attribute were manually cleared, CSS data-native-renderer="true" must keep display:none.
        btnB.hidden = false;
        const cssForcesNone = getComputedStyle(btnB).display === 'none';
        btnB.hidden = true;

        return {
          visibleInWeb,
          nativeAttr: stage.dataset.nativeRenderer,
          hiddenInNative,
          cssForcesNone,
        };
      });
      assert.equal(nativeHideState.visibleInWeb, true, 'pill must be visible in Web mode before enabling native');
      assert.equal(nativeHideState.nativeAttr, 'true', 'stage must mark data-native-renderer="true"');
      assert.equal(nativeHideState.hiddenInNative, true, 'WebUI pill must hide when native Metal renderer is active');
      assert.equal(nativeHideState.cssForcesNone, true, 'CSS must force WebUI pill display:none under data-native-renderer="true"');

      assert.deepEqual(errors, [], `unexpected browser errors in multi-pane test: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
});
