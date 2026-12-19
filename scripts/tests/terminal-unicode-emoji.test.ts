import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

interface TestXtermCell {
  getChars(): string;
  getWidth(): number;
}

interface TestXtermLine {
  readonly isWrapped: boolean;
  readonly length: number;
  translateToString(trimRight?: boolean, startColumn?: number, endColumn?: number): string;
  getCell(x: number, cell?: TestXtermCell): TestXtermCell | undefined;
}

interface TestXtermInstance {
  cols: number;
  rows: number;
  unicode?: {
    readonly versions: string[];
    activeVersion: string;
  };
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
  reset(): void;
  resize(cols: number, rows: number): void;
  _core?: {
    _linkProviderService?: {
      linkProviders?: Array<{
        provideLinks(
          bufferLineNumber: number,
          callback: (
            links:
              | Array<{
                  range: { start: { x: number; y: number }; end: { x: number; y: number } };
                  text: string;
                  activate(ev: MouseEvent, text: string): void;
                }>
              | undefined,
          ) => void,
        ): void;
      }>;
    };
  };
}

interface TestMockSocket {
  readyState: number;
  dispatchEvent(ev: Event): boolean;
}

interface TestHarnessWindow extends Window {
  __testTerms?: Array<TestXtermInstance>;
  __testSockets?: Array<TestMockSocket>;
  __apiCalls?: Array<{ method: string; url: string }>;
  __pushPtyText?: (text: string) => Promise<void>;
  modelcatTerminal?: {
    configure: (
      call: (url: string, opts?: Record<string, unknown>) => Promise<unknown>,
      toast?: (msg: string, tone?: string) => void,
      opts?: Record<string, unknown>,
    ) => void;
    onShow: () => void;
    attachSession: (session: Record<string, unknown>) => void;
  };
}

interface UnicodeModuleExports {
  TERMINAL_UNICODE_VERSION: string;
  createTerminalUnicodeProvider(baseProvider?: { wcwidth(cp: number): number } | null): {
    readonly version: string;
    wcwidth(cp: number): 0 | 1 | 2;
    charProperties(cp: number, preceding: number): number;
  };
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../apps/seller/web');
const UNICODE_TS_URL = pathToFileURL(
  path.resolve(__dirname, '../../apps/seller/web-src/terminal/unicode.ts'),
).href;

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
  <div id="term-workspace-body">
    <div id="term-stage"></div>
    <div id="term-preview-drawer" data-open="false">
      <div id="term-preview-browser"></div>
      <div id="term-preview-detail" hidden>
        <span id="term-preview-filename"></span>
        <div id="term-preview-subbar"></div>
        <span id="term-preview-meta"></span>
        <div id="term-preview-mode-actions"></div>
        <div id="term-preview-content"></div>
      </div>
    </div>
  </div>
</div>
<script>
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  } catch {}

  window.__testTerms = [];
  window.__testSockets = [];
  window.__apiCalls = [];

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
<script>
  (function () {
    const OrigTerminal = window.Terminal;
    window.Terminal = function WrappedTerminal(opts) {
      const term = new OrigTerminal(opts);
      window.__testTerms.push(term);
      return term;
    };
    window.Terminal.prototype = OrigTerminal.prototype;
  })();
</script>
<script src="/vendor/xterm/addon-fit.js"></script>
<script src="/vendor/xterm/addon-web-links.js"></script>
<script src="/terminal.js"></script>
<script>
  window.__pushPtyText = function (text) {
    return new Promise((resolve) => {
      const term = window.__testTerms[0];
      const ws = window.__testSockets[0];
      const bytes = new TextEncoder().encode(text);
      ws.dispatchEvent(new MessageEvent('message', { data: bytes.buffer }));
      term.write('', () => resolve());
    });
  };
</script>
</body>
</html>`;

const TUI_NARROW_SYMBOLS = [
  // Box drawing
  '─', '│', '╭', '╮', '╰', '╯', '├', '┤', '┬', '┴', '┼',
  // Braille spinners
  '⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏', '⣾', '⣷',
  // Bullets & CLI glyphs (including ⚠ without VS16)
  '●', '○', '•', '·', '▸', '▾', '▶', '❯', '➜', '→', '←', '↑', '↓',
  '✓', '✔', '✗', '✘', '★', '✦', '✳', '✻', '✽', '✢', '✶', '⚠',
];

const WIDE_EMOJI_SAMPLES = [
  '✅', '❌', '🚀', '🔥', '🎉', '💡', '✨', '⭐', '⏳', '🔴', '🟢', '📦', '🔧',
];

describe('terminal Unicode emoji cell-width provider (Playwright WebKit)', () => {
  const resolved = resolvePlaywrightBrowserType();
  const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';

  let server: http.Server | null = null;
  let origin = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolved.browserType) {
      if (requirePlaywright) {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 set but Playwright is unavailable: ${resolved.skipReason}`);
      }
      return;
    }

    server = http.createServer((req, res) => {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname === '/__test/terminal-unicode.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(HARNESS_HTML);
        return;
      }

      const rel = reqUrl.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, rel);
      if (!fullPath.startsWith(WEB_DIR + path.sep) || !fs.existsSync(fullPath)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });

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
    server = null;
  });

  async function openHarnessSession(page: PlaywrightPage, sessionId: string): Promise<void> {
    await page.goto(`${origin}/__test/terminal-unicode.html`, { waitUntil: 'load' });
    await page.evaluate((id) => {
      const w = window as TestHarnessWindow;
      const session = {
        id,
        title: 'Unicode Shell',
        status: 'running',
        tool_kind: 'shell',
        cwd: '/tmp',
        agent_state: 'idle',
        created_at: Date.now(),
      };
      const mockApi = async (url: string): Promise<unknown> => {
        w.__apiCalls!.push({ method: 'GET', url });
        if (url === '/api/terminal/sessions') return { sessions: [session] };
        if (url === `/api/terminal/sessions/${id}/ticket`) return { ticket: `ticket-${id}` };
        if (url.startsWith('/api/terminal/file-content?')) {
          const parsed = new URL(url, 'http://127.0.0.1');
          const filePath = parsed.searchParams.get('path') || '';
          return {
            path: filePath,
            name: filePath.split('/').pop() || 'file',
            kind: 'text',
            size: 16,
            truncated: false,
            content: 'ok\n',
          };
        }
        return {};
      };
      w.modelcatTerminal!.configure(mockApi, () => {}, {});
      w.modelcatTerminal!.onShow();
      w.modelcatTerminal!.attachSession(session);
    }, sessionId);

    await page.waitForFunction(() => {
      const w = window as TestHarnessWindow;
      return (w.__testTerms?.length ?? 0) >= 1 && w.__testSockets?.[0]?.readyState === 1;
    }, undefined, { timeout: 5000 });
  }

  it('unit: provider classifies Emoji_Presentation, VS16, ZWJ, keycaps, Regional Indicators, and TUI symbols accurately', async () => {
    const mod = (await import(UNICODE_TS_URL)) as UnicodeModuleExports;
    const provider = mod.createTerminalUnicodeProvider(null);
    assert.equal(provider.version, mod.TERMINAL_UNICODE_VERSION);

    const extractWidth = (p: number) => (p >> 1) & 3;
    const extractShouldJoin = (p: number) => (p & 1) !== 0;

    for (const ch of WIDE_EMOJI_SAMPLES) {
      const cp = ch.codePointAt(0)!;
      assert.equal(provider.wcwidth(cp), 2, `${ch} (U+${cp.toString(16)}) must have width 2`);
    }

    for (const ch of TUI_NARROW_SYMBOLS) {
      const cp = ch.codePointAt(0)!;
      assert.equal(provider.wcwidth(cp), 1, `TUI symbol ${ch} (U+${cp.toString(16)}) must remain width 1`);
    }

    for (const cp of [0x200d, 0xfe0f, 0xfe0e, 0x0301, 0x20e3]) {
      assert.equal(provider.wcwidth(cp), 0, `U+${cp.toString(16)} must have width 0`);
    }

    // VS16 upgrades ⚠ (U+26A0) and 🛠 (U+1F6E0) from width 1 to width 2 with shouldJoin=true.
    for (const baseCp of [0x26a0, 0x1f6e0, 0x2699, 0x2139]) {
      const p1 = provider.charProperties(baseCp, 0);
      assert.equal(extractWidth(p1), 1);
      assert.equal(extractShouldJoin(p1), false);
      const p2 = provider.charProperties(0xfe0f, p1);
      assert.equal(extractWidth(p2), 2);
      assert.equal(extractShouldJoin(p2), true);
    }

    // Keycap sequence: '1' + U+FE0F + U+20E3 -> width 2.
    const k1 = provider.charProperties(0x31, 0);
    const k2 = provider.charProperties(0xfe0f, k1);
    const k3 = provider.charProperties(0x20e3, k2);
    assert.equal(extractWidth(k1), 1);
    assert.equal(extractWidth(k2), 1);
    assert.equal(extractShouldJoin(k2), true);
    assert.equal(extractWidth(k3), 2);
    assert.equal(extractShouldJoin(k3), true);

    // Regional Indicator pair: 🇺🇸 = U+1F1FA + U+1F1F8 joins into single width-2 cell; 3rd starts new cell.
    const ri1 = provider.charProperties(0x1f1fa, 0);
    const ri2 = provider.charProperties(0x1f1f8, ri1);
    const ri3 = provider.charProperties(0x1f1e8, ri2);
    assert.equal(extractWidth(ri1), 2);
    assert.equal(extractShouldJoin(ri1), false);
    assert.equal(extractWidth(ri2), 2);
    assert.equal(extractShouldJoin(ri2), true);
    assert.equal(extractWidth(ri3), 2);
    assert.equal(extractShouldJoin(ri3), false);
  });

  it('activates custom Unicode provider, lays out ✅第 1 条线已完成： without overlap in WebKit DOM, and persists across reset', async (t) => {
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
      await openHarnessSession(page, 'sess-unicode-1');

      const result = await page.evaluate(async (emojiSamples) => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        const activeVersionBefore = term.unicode?.activeVersion ?? null;
        const versions = term.unicode?.versions ?? [];

        term.resize(80, 20);
        const line1Text = '✅第 1 条线已完成：';
        const line2Text = emojiSamples.join('');
        await w.__pushPtyText!(`\x1b[1;1H${line1Text}\r\n${line2Text}`);

        // Wait two animation frames for xterm DOM renderer to flush spans.
        await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));

        const active = term.buffer.active;
        const cell = active.getNullCell();
        const line0 = active.getLine(0)!;
        const line0Cells: Array<{ col: number; chars: string; width: number }> = [];
        for (let x = 0; x < 20; x++) {
          line0.getCell(x, cell);
          line0Cells.push({ col: x, chars: cell.getChars(), width: cell.getWidth() });
        }

        const line1 = active.getLine(1)!;
        const line1EmojiCells: Array<{ col: number; chars: string; width: number; spacerWidth: number }> = [];
        for (let i = 0; i < emojiSamples.length; i++) {
          const col = i * 2;
          line1.getCell(col, cell);
          const chars = cell.getChars();
          const width = cell.getWidth();
          line1.getCell(col + 1, cell);
          const spacerWidth = cell.getWidth();
          line1EmojiCells.push({ col, chars, width, spacerWidth });
        }

        // Measure actual WebKit DOM geometry of '✅' and '第' in the first rendered row.
        const rowEl = document.querySelector<HTMLElement>('.xterm-rows > div');
        const screenEl = document.querySelector<HTMLElement>('.xterm-screen');
        const cellWidth = screenEl ? screenEl.getBoundingClientRect().width / term.cols : 0;

        function measureCharInRow(row: HTMLElement | null, target: string): {
          left: number;
          right: number;
          spanLeft: number;
          spanRight: number;
          sameSpan: boolean;
          span: Element | null;
        } | null {
          if (!row) return null;
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          let node: Node | null;
          while ((node = walker.nextNode())) {
            const text = node.textContent || '';
            const idx = text.indexOf(target);
            if (idx >= 0) {
              const range = document.createRange();
              range.setStart(node, idx);
              range.setEnd(node, idx + target.length);
              const rect = range.getBoundingClientRect();
              const span = node.parentElement;
              const spanRect = span ? span.getBoundingClientRect() : rect;
              return {
                left: rect.left,
                right: rect.right,
                spanLeft: spanRect.left,
                spanRight: spanRect.right,
                sameSpan: false,
                span,
              };
            }
          }
          return null;
        }

        const checkGeom = measureCharInRow(rowEl, '✅');
        const diGeom = measureCharInRow(rowEl, '第');
        const distinctSpans = Boolean(checkGeom?.span && diGeom?.span && checkGeom.span !== diGeom.span);

        // Verify activeVersion persists across term.reset().
        term.reset();
        const activeVersionAfterReset = term.unicode?.activeVersion ?? null;
        await w.__pushPtyText!('✅第');
        const resetLine = term.buffer.active.getLine(0)!;
        resetLine.getCell(0, cell);
        const resetCol0 = { chars: cell.getChars(), width: cell.getWidth() };
        resetLine.getCell(1, cell);
        const resetCol1 = { chars: cell.getChars(), width: cell.getWidth() };
        resetLine.getCell(2, cell);
        const resetCol2 = { chars: cell.getChars(), width: cell.getWidth() };

        return {
          activeVersionBefore,
          activeVersionAfterReset,
          versions,
          line0Cells,
          line1EmojiCells,
          cellWidth,
          distinctSpans,
          checkGeom: checkGeom
            ? {
                left: checkGeom.left,
                right: checkGeom.right,
                spanLeft: checkGeom.spanLeft,
                spanRight: checkGeom.spanRight,
              }
            : null,
          diGeom: diGeom
            ? {
                left: diGeom.left,
                right: diGeom.right,
                spanLeft: diGeom.spanLeft,
                spanRight: diGeom.spanRight,
              }
            : null,
          resetCol0,
          resetCol1,
          resetCol2,
        };
      }, WIDE_EMOJI_SAMPLES);

      assert.equal(result.activeVersionBefore, '15-emoji', 'custom Unicode provider must be active');
      assert.ok(result.versions.includes('15-emoji'), 'custom Unicode version must be registered');
      assert.equal(result.activeVersionAfterReset, '15-emoji', 'custom Unicode provider must survive term.reset()');

      // Exact buffer cell check for '✅第 1 条线已完成：'
      assert.deepEqual(result.line0Cells.slice(0, 19), [
        { col: 0, chars: '✅', width: 2 },
        { col: 1, chars: '', width: 0 },
        { col: 2, chars: '第', width: 2 },
        { col: 3, chars: '', width: 0 },
        { col: 4, chars: ' ', width: 1 },
        { col: 5, chars: '1', width: 1 },
        { col: 6, chars: ' ', width: 1 },
        { col: 7, chars: '条', width: 2 },
        { col: 8, chars: '', width: 0 },
        { col: 9, chars: '线', width: 2 },
        { col: 10, chars: '', width: 0 },
        { col: 11, chars: '已', width: 2 },
        { col: 12, chars: '', width: 0 },
        { col: 13, chars: '完', width: 2 },
        { col: 14, chars: '', width: 0 },
        { col: 15, chars: '成', width: 2 },
        { col: 16, chars: '', width: 0 },
        { col: 17, chars: '：', width: 2 },
        { col: 18, chars: '', width: 0 },
      ]);

      // All Emoji_Presentation samples occupy 2 cells with spacer.
      for (let i = 0; i < WIDE_EMOJI_SAMPLES.length; i++) {
        assert.deepEqual(result.line1EmojiCells[i], {
          col: i * 2,
          chars: WIDE_EMOJI_SAMPLES[i],
          width: 2,
          spacerWidth: 0,
        });
      }

      // Visual DOM geometry check in WebKit: '第' starts at or after the right edge of '✅' (no overlap)
      // and is offset by ~2 terminal cell widths from '✅'.
      assert.ok(result.checkGeom, 'must find rendered ✅ in DOM');
      assert.ok(result.diGeom, 'must find rendered 第 in DOM');
      assert.ok(result.cellWidth > 0, 'cellWidth must be positive');
      assert.ok(
        result.diGeom.left >= result.checkGeom.right - 0.5,
        `expected 第.left (${result.diGeom.left}) >= ✅.right (${result.checkGeom.right}) without overlap`,
      );
      const advancePx = result.diGeom.left - result.checkGeom.left;
      assert.ok(
        advancePx >= result.cellWidth * 1.8,
        `expected ✅->第 visual advance (${advancePx}px) to span ~2 cells (cellWidth=${result.cellWidth}px)`,
      );
      if (result.distinctSpans) {
        assert.ok(
          result.diGeom.spanLeft >= result.checkGeom.spanRight - 0.5,
          `expected 第 span.left (${result.diGeom.spanLeft}) >= ✅ span.right (${result.checkGeom.spanRight})`,
        );
      }

      // After term.reset(), ✅第 still uses width 2 + spacer.
      assert.deepEqual(result.resetCol0, { chars: '✅', width: 2 });
      assert.deepEqual(result.resetCol1, { chars: '', width: 0 });
      assert.deepEqual(result.resetCol2, { chars: '第', width: 2 });

      assert.deepEqual(consoleErrors, [], 'no console.error');
      assert.deepEqual(pageErrors, [], 'no uncaught pageerror');
      assert.deepEqual(httpErrors, [], 'no HTTP >= 400');
    } finally {
      await context.close();
    }
  });

  it('keeps all TUI chrome symbols width 1 while accurately sizing VS16, keycaps, ZWJ, skin-tone, flags, and line-end wrap', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });

    try {
      await openHarnessSession(page, 'sess-unicode-tui');

      const result = await page.evaluate(async (tuiSymbols) => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        term.resize(80, 20);

        const tuiLine = tuiSymbols.join('');
        // Compound emoji sequences: VS16 (⚠️, 🛠️), keycap (1️⃣), ZWJ (👨‍💻, ❤️‍🔥), skin tone (👍🏽), flags (🇺🇸🇨🇳)
        const compoundLine = '⚠️警🛠️工1️⃣第👨‍💻代❤️‍🔥火👍🏽好🇺🇸🇨🇳A';
        const combiningLine = 'e\u0301x';
        await w.__pushPtyText!(`\x1b[1;1H${tuiLine}\r\n${compoundLine}\r\n${combiningLine}`);

        const active = term.buffer.active;
        const cell = active.getNullCell();

        const l0 = active.getLine(0)!;
        const tuiCells: Array<{ col: number; chars: string; width: number }> = [];
        for (let x = 0; x < tuiSymbols.length; x++) {
          l0.getCell(x, cell);
          tuiCells.push({ col: x, chars: cell.getChars(), width: cell.getWidth() });
        }

        const l1 = active.getLine(1)!;
        const compoundCells: Array<{ col: number; chars: string; width: number }> = [];
        for (let x = 0; x < 31; x++) {
          l1.getCell(x, cell);
          compoundCells.push({ col: x, chars: cell.getChars(), width: cell.getWidth() });
        }

        const l2 = active.getLine(2)!;
        l2.getCell(0, cell);
        const comb0 = { chars: cell.getChars(), width: cell.getWidth() };
        l2.getCell(1, cell);
        const comb1 = { chars: cell.getChars(), width: cell.getWidth() };

        // Line-end wraparound test: ⚠ at col 9 of a 10-col terminal followed by U+FE0F (VS16)
        // must cleanly wrap ⚠️ (width 2) onto line 2 col 0..1, followed by 'A' at col 2.
        term.reset();
        term.resize(10, 10);
        await w.__pushPtyText!('123456789⚠️A');
        const wrapL0 = term.buffer.active.getLine(0)!;
        const wrapL1 = term.buffer.active.getLine(1)!;
        wrapL0.getCell(9, cell);
        const wrapL0Col9 = { chars: cell.getChars(), width: cell.getWidth() };
        wrapL1.getCell(0, cell);
        const wrapL1Col0 = { chars: cell.getChars(), width: cell.getWidth() };
        wrapL1.getCell(1, cell);
        const wrapL1Col1 = { chars: cell.getChars(), width: cell.getWidth() };
        wrapL1.getCell(2, cell);
        const wrapL1Col2 = { chars: cell.getChars(), width: cell.getWidth() };

        return {
          tuiCells,
          compoundCells,
          comb0,
          comb1,
          wrapIsWrapped: wrapL1.isWrapped,
          wrapL0Col9,
          wrapL1Col0,
          wrapL1Col1,
          wrapL1Col2,
        };
      }, TUI_NARROW_SYMBOLS);

      // Every single TUI glyph stays width 1 at its exact 1:1 column index.
      for (let i = 0; i < TUI_NARROW_SYMBOLS.length; i++) {
        assert.deepEqual(
          result.tuiCells[i],
          { col: i, chars: TUI_NARROW_SYMBOLS[i], width: 1 },
          `TUI symbol ${TUI_NARROW_SYMBOLS[i]} must occupy exactly 1 cell`,
        );
      }

      // Compound emoji cell layout: each compound emoji occupies 2 cells, followed cleanly by the next CJK/ASCII char.
      assert.deepEqual(result.compoundCells, [
        { col: 0, chars: '⚠️', width: 2 },
        { col: 1, chars: '', width: 0 },
        { col: 2, chars: '警', width: 2 },
        { col: 3, chars: '', width: 0 },
        { col: 4, chars: '🛠️', width: 2 },
        { col: 5, chars: '', width: 0 },
        { col: 6, chars: '工', width: 2 },
        { col: 7, chars: '', width: 0 },
        { col: 8, chars: '1️⃣', width: 2 },
        { col: 9, chars: '', width: 0 },
        { col: 10, chars: '第', width: 2 },
        { col: 11, chars: '', width: 0 },
        { col: 12, chars: '👨‍💻', width: 2 },
        { col: 13, chars: '', width: 0 },
        { col: 14, chars: '代', width: 2 },
        { col: 15, chars: '', width: 0 },
        { col: 16, chars: '❤️‍🔥', width: 2 },
        { col: 17, chars: '', width: 0 },
        { col: 18, chars: '火', width: 2 },
        { col: 19, chars: '', width: 0 },
        { col: 20, chars: '👍🏽', width: 2 },
        { col: 21, chars: '', width: 0 },
        { col: 22, chars: '好', width: 2 },
        { col: 23, chars: '', width: 0 },
        { col: 24, chars: '🇺🇸', width: 2 },
        { col: 25, chars: '', width: 0 },
        { col: 26, chars: '🇨🇳', width: 2 },
        { col: 27, chars: '', width: 0 },
        { col: 28, chars: 'A', width: 1 },
        { col: 29, chars: '', width: 1 },
        { col: 30, chars: '', width: 1 },
      ]);

      // Combining diacritic stays width 1.
      assert.deepEqual(result.comb0, { chars: 'e\u0301', width: 1 });
      assert.deepEqual(result.comb1, { chars: 'x', width: 1 });

      // Line-end VS16 wraparound does not corrupt cursor math or leave stray cells.
      assert.equal(result.wrapIsWrapped, true);
      assert.deepEqual(result.wrapL0Col9, { chars: '', width: 1 });
      assert.deepEqual(result.wrapL1Col0, { chars: '⚠️', width: 2 });
      assert.deepEqual(result.wrapL1Col1, { chars: '', width: 0 });
      assert.deepEqual(result.wrapL1Col2, { chars: 'A', width: 1 });

      assert.deepEqual(consoleErrors, [], 'no console.error');
      assert.deepEqual(pageErrors, [], 'no uncaught pageerror');
    } finally {
      await context.close();
    }
  });

  it('highlights and clicks file paths accurately after width-2 emojis (BMP, surrogate pair, VS16, and wrapped lines)', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });

    try {
      await openHarnessSession(page, 'sess-unicode-links');

      const targetPath = '/Volumes/Lexar SSD/Dev/modelcat/repo/apps/seller/src/net_policy/client_cache.rs';

      const providerResult = await page.evaluate(async (p) => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        term.resize(100, 20);
        await w.__pushPtyText!(
          `\x1b[1;1H✅ ${p}\r\n🚀 ${p}\r\n⚠️ ${p}\x1b[?1000h\x1b[?1006h`,
        );

        const providers = term._core?._linkProviderService?.linkProviders || [];
        const fileProvider = providers[providers.length - 1];
        const queryLine = (line1Based: number) =>
          new Promise<Array<{ text: string; startX: number; startY: number; endX: number; endY: number }>>(
            (resolve) => {
              fileProvider.provideLinks(line1Based, (links) => {
                resolve(
                  (links || []).map((l) => ({
                    text: l.text,
                    startX: l.range.start.x,
                    startY: l.range.start.y,
                    endX: l.range.end.x,
                    endY: l.range.end.y,
                  })),
                );
              });
            },
          );

        return {
          line1: await queryLine(1),
          line2: await queryLine(2),
          line3: await queryLine(3),
        };
      }, targetPath);

      // Each emoji occupies cols 0..1 (1-based 1..2), space is col 2 (1-based 3), path starts at col 3 (1-based 4).
      for (const [label, links, expectedY] of [
        ['✅ (BMP width-2)', providerResult.line1, 1],
        ['🚀 (surrogate pair width-2)', providerResult.line2, 2],
        ['⚠️ (VS16-promoted width-2)', providerResult.line3, 3],
      ] as const) {
        assert.equal(links.length, 1, `${label}: expected exactly 1 file link`);
        assert.equal(links[0].text, targetPath, `${label}: path text must match`);
        assert.equal(links[0].startX, 4, `${label}: link must start at 1-based col 4 (after 2-col emoji + space)`);
        assert.equal(links[0].startY, expectedY);
        assert.equal(links[0].endX, 3 + targetPath.length, `${label}: link end col must match`);
        assert.equal(links[0].endY, expectedY);
      }

      // Click in mouse-tracking mode: clicking col 0 (on ✅) must NOT trigger file open,
      // while clicking on the path (col 3 and col 20) on each of the 3 emoji lines opens the exact file.
      const getCellClientPoint = async (row0: number, col0: number) =>
        page.evaluate(
          ({ r, c }) => {
            const w = window as TestHarnessWindow;
            const term = w.__testTerms![0];
            const screenEl = document.querySelector<HTMLElement>('.xterm-screen')!;
            const rect = screenEl.getBoundingClientRect();
            return {
              x: rect.left + ((c + 0.5) / term.cols) * rect.width,
              y: rect.top + ((r + 0.5) / term.rows) * rect.height,
            };
          },
          { r: row0, c: col0 },
        );

      const emojiPoint = await getCellClientPoint(0, 0);
      await page.keyboard.down('Meta');
      await page.mouse.click(emojiPoint.x, emojiPoint.y);
      await page.keyboard.up('Meta');

      for (const [row0, col0] of [[0, 3], [1, 18], [2, 30]] as const) {
        const pt = await getCellClientPoint(row0, col0);
        await page.keyboard.down('Meta');
        await page.mouse.click(pt.x, pt.y);
        await page.keyboard.up('Meta');
      }

      await page.waitForFunction(() => {
        const w = window as TestHarnessWindow;
        return (w.__apiCalls || []).filter((c) => c.url.startsWith('/api/terminal/file-content?')).length >= 3;
      }, undefined, { timeout: 5000 });

      const clickedPaths = await page.evaluate(() => {
        const w = window as TestHarnessWindow;
        return (w.__apiCalls || [])
          .filter((c) => c.url.startsWith('/api/terminal/file-content?'))
          .map((c) => new URL(c.url, 'http://127.0.0.1').searchParams.get('path'));
      });
      assert.deepEqual(clickedPaths, [targetPath, targetPath, targetPath]);

      // Wrapped line with emoji before a long spaced path: link spans across wrap accurately.
      const wrappedResult = await page.evaluate(async (p) => {
        const w = window as TestHarnessWindow;
        const term = w.__testTerms![0];
        term.reset();
        term.resize(40, 20);
        await w.__pushPtyText!(`\x1b[1;1H✅ ${p}`);
        const providers = term._core?._linkProviderService?.linkProviders || [];
        const fileProvider = providers[providers.length - 1];
        const queryLine = (line1Based: number) =>
          new Promise<Array<{ text: string; startX: number; startY: number; endX: number; endY: number }>>(
            (resolve) => {
              fileProvider.provideLinks(line1Based, (links) => {
                resolve(
                  (links || []).map((l) => ({
                    text: l.text,
                    startX: l.range.start.x,
                    startY: l.range.start.y,
                    endX: l.range.end.x,
                    endY: l.range.end.y,
                  })),
                );
              });
            },
          );
        return {
          fromLine1: await queryLine(1),
          fromLine2: await queryLine(2),
          fromLine3: await queryLine(3),
        };
      }, targetPath);

      // Prefix '✅ ' takes 3 cells + 79-char path = 82 cells across a 40-col terminal -> lines 1..3, ending at col 2.
      assert.equal(wrappedResult.fromLine1.length, 1);
      assert.equal(wrappedResult.fromLine1[0].text, targetPath);
      assert.equal(wrappedResult.fromLine1[0].startX, 4);
      assert.equal(wrappedResult.fromLine1[0].startY, 1);
      assert.equal(wrappedResult.fromLine1[0].endY, 3);
      assert.equal(wrappedResult.fromLine1[0].endX, 2);
      assert.deepEqual(wrappedResult.fromLine2, wrappedResult.fromLine1);
      assert.deepEqual(wrappedResult.fromLine3, wrappedResult.fromLine1);

      assert.deepEqual(consoleErrors, [], 'no console.error');
      assert.deepEqual(pageErrors, [], 'no uncaught pageerror');
    } finally {
      await context.close();
    }
  });
});
