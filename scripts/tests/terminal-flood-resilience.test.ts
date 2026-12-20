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

interface TestXtermInstance {
  cols: number;
  rows: number;
  buffer: {
    active: {
      length: number;
      getLine(y: number): { translateToString(trimRight?: boolean): string } | undefined;
    };
  };
  write(data: string | Uint8Array, callback?: () => void): void;
}

interface TestTermRecord {
  term: TestXtermInstance;
  writeCalls: number;
  maxWriteBytes: number;
}

interface TestMockSocket {
  url: string;
  readyState: number;
  sent: Array<{ type?: string; cols?: number; rows?: number; redraw?: boolean; data?: string }>;
  closed: boolean;
  __sendJson(obj: Record<string, unknown>): void;
  __sendBytes(text: string): void;
  __sendRawBytes(buf: Uint8Array): void;
}

interface TerminalFloodWindow extends Window {
  __testTermRecords?: TestTermRecord[];
  __testSockets?: TestMockSocket[];
  __setTimeoutCalls?: number;
  __clearTimeoutCalls?: number;
  __resetTimerCounters?: () => void;
  __readBufferText?: (termIdx: number) => string;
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
      // Try next candidate.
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
      // Ignore unavailable browser binaries.
    }
  }
  return {
    browserType: null,
    skipReason: 'no installed Playwright browser binary found (set PLAYWRIGHT_BROWSERS_PATH)',
  };
}

function buildHarnessHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Terminal Flood Resilience Harness</title>
  <link rel="stylesheet" href="/vendor/xterm/xterm.css" />
  <link rel="stylesheet" href="/workspace.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #141618; color: #e8eaed; }
    #terminal-workspace { display: flex; flex-direction: column; width: 100%; height: 100%; }
    .term-workspace-body { flex: 1; min-height: 0; display: flex; position: relative; }
    #term-stage { flex: 1; min-width: 0; min-height: 0; position: relative; }
  </style>
</head>
<body>
<section id="terminal-workspace" class="page active">
  <div id="term-tabbar" class="term-tabbar">
    <div id="term-tab-list" class="term-tab-list" role="tablist"></div>
    <div class="term-tabbar-actions">
      <button id="term-jump-btn" type="button"></button>
      <div id="term-layout-switcher">
        <button id="term-layout-btn" type="button"></button>
        <div id="term-layout-menu" hidden></div>
      </div>
      <button id="term-files-btn" type="button"></button>
      <button id="term-quick-launch-btn" type="button"></button>
      <button id="term-new-shell-btn" type="button"></button>
    </div>
  </div>
  <div id="term-info-bar" class="term-info-bar">
    <span id="term-info-state"></span>
    <span id="term-info-cwd"></span>
    <button id="term-info-proxy" type="button"></button>
    <button id="term-restart-btn" type="button"></button>
    <button id="term-clear-btn" type="button"></button>
    <button id="term-close-btn" type="button"></button>
  </div>
  <div id="term-status-banner" hidden></div>
  <div id="term-workspace-body" class="term-workspace-body">
    <div id="term-stage" class="term-stage"></div>
    <div id="term-empty" hidden>
      <button id="term-empty-new-shell" type="button"></button>
      <button id="term-empty-open-launcher" type="button"></button>
    </div>
  </div>
</section>
<script>
  window.__testTermRecords = [];
  window.__testSockets = [];
  window.__setTimeoutCalls = 0;
  window.__clearTimeoutCalls = 0;
  window.__resetTimerCounters = function() {
    window.__setTimeoutCalls = 0;
    window.__clearTimeoutCalls = 0;
  };
  const origSetTimeout = window.setTimeout.bind(window);
  const origClearTimeout = window.clearTimeout.bind(window);
  window.setTimeout = function(...args) {
    window.__setTimeoutCalls += 1;
    return origSetTimeout(...args);
  };
  window.clearTimeout = function(...args) {
    window.__clearTimeoutCalls += 1;
    return origClearTimeout(...args);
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
      this.closed = false;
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
      if (this.readyState === MockWebSocket.CLOSED) return;
      this.readyState = MockWebSocket.CLOSED;
      this.closed = true;
      this.dispatchEvent(new Event('close'));
    }
    __sendJson(obj) {
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(obj) }));
    }
    __sendBytes(text) {
      const bytes = new TextEncoder().encode(text);
      this.__sendRawBytes(bytes);
    }
    __sendRawBytes(bytes) {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.dispatchEvent(new MessageEvent('message', { data: copy.buffer }));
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
        const rec = { term: inst, writeCalls: 0, maxWriteBytes: 0 };
        const origWrite = inst.write.bind(inst);
        inst.write = function(data, cb) {
          const len = typeof data === 'string' ? data.length : (data ? data.byteLength : 0);
          if (len > 0) {
            rec.writeCalls += 1;
            if (len > rec.maxWriteBytes) rec.maxWriteBytes = len;
          }
          return origWrite(data, cb);
        };
        window.__testTermRecords.push(rec);
        return inst;
      }
    });
  })();
</script>
<script src="/terminal.js"></script>
<script>
  window.__readBufferText = function(termIdx) {
    const rec = window.__testTermRecords[termIdx];
    if (!rec) return '';
    const buf = rec.term.buffer.active;
    const lines = [];
    for (let y = 0; y < buf.length; y++) {
      const line = buf.getLine(y);
      if (line) lines.push(line.translateToString(true));
    }
    return lines.join('\\n');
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
    if (pathname === '/__test/flood.html') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buildHarnessHtml());
      return;
    }
    const relPath = pathname.replace(/^\/+/, '');
    const fullPath = path.resolve(WEB_DIR, relPath);
    if (!fullPath.startsWith(WEB_DIR + path.sep) && fullPath !== WEB_DIR) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
      res.writeHead(404);
      res.end('not found');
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

const resolvedPw = resolvePlaywrightBrowserType();

describe('web terminal flood resilience (write batching, replay_done ordering, settle-sync throttle)', () => {
  let server: http.Server | null = null;
  let baseUrl = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolvedPw.browserType) return;
    server = createHarnessServer();
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await resolvedPw.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  it('batches rapid flood chunks under 128 KiB, throttles settle timers, and preserves replay_done ordering', {
    skip: resolvedPw.skipReason ?? false,
  }, async () => {
    const context = await browser!.newContext({ viewport: { width: 1000, height: 640 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    try {
      await page.goto(`${baseUrl}/__test/flood.html`, { waitUntil: 'load' });
      const session = {
        id: 'sess-flood-1',
        title: 'zsh',
        tool_kind: 'shell',
        cwd: '/tmp',
        status: 'running',
        agent_state: 'idle',
        cols: 100,
        rows: 30,
      };

      await page.evaluate(async (s) => {
        const w = window as TerminalFloodWindow;
        const api = Object.assign(
          async (url: string) => {
            if (url === '/api/terminal/sessions') return { sessions: [s] };
            if (url.includes('/ticket')) return { ticket: 'tok-flood' };
            if (url.includes('/artifacts')) return { artifacts: [] };
            return {};
          },
          {
            delete: async () => ({}),
            put: async () => ({}),
          },
        );
        w.modelcatTerminal!.configure(api, () => {});
        w.modelcatTerminal!.onShow();
        await w.modelcatTerminal!.sync(false);
      }, session);

      await page.waitForFunction(() => {
        const w = window as TerminalFloodWindow;
        return (w.__testSockets?.length ?? 0) >= 1 && w.__testSockets![0].readyState === 1;
      });

      // 1) Large multi-chunk replay (> 128 KiB) followed immediately by `replay_done`:
      //    all chunks must be batched <= 128 KiB and finish parsing BEFORE `replay_done` sends resize!
      await page.evaluate((s) => {
        const w = window as TerminalFloodWindow;
        const ws = w.__testSockets![0];
        const chunk = new TextEncoder().encode('R'.repeat(60) + '\r\n'.repeat(1));
        const bigChunk = new Uint8Array(4096);
        for (let off = 0; off + chunk.length <= bigChunk.length; off += chunk.length) {
          bigChunk.set(chunk, off);
        }
        const totalChunks = 48; // 192 KiB > 128 KiB single batch cap
        ws.__sendJson({
          type: 'ready',
          session: s,
          cols: 100,
          rows: 30,
          replay_bytes: totalChunks * bigChunk.length + 32,
        });
        for (let i = 0; i < totalChunks; i++) {
          ws.__sendRawBytes(bigChunk);
        }
        ws.__sendBytes('REPLAY_TAIL_MARKER\r\n');
        ws.__sendJson({ type: 'replay_done' });
      }, session);

      await page.waitForFunction(() => {
        const w = window as TerminalFloodWindow;
        const ws = w.__testSockets![0];
        const hasResize = ws.sent.some((m) => m.type === 'resize');
        const text = w.__readBufferText!(0);
        return hasResize && text.includes('REPLAY_TAIL_MARKER');
      }, undefined, { timeout: 5000 });

      const afterReplay = await page.evaluate(() => {
        const w = window as TerminalFloodWindow;
        const rec = w.__testTermRecords![0];
        return {
          writeCalls: rec.writeCalls,
          maxWriteBytes: rec.maxWriteBytes,
        };
      });
      assert.ok(
        afterReplay.maxWriteBytes <= 128 * 1024,
        `each xterm.write batch must stay <= 128 KiB (got ${afterReplay.maxWriteBytes})`,
      );
      assert.ok(
        afterReplay.writeCalls < 49,
        `49 replay chunks must coalesce into far fewer xterm.write calls (got ${afterReplay.writeCalls})`,
      );

      // 2) Sustained live flood (100 x 4 KiB chunks = 400 KiB in one burst):
      //    must coalesce writes AND throttle settle-sync timer churn (far fewer than 200 setTimeout calls!).
      const floodStats = await page.evaluate(async () => {
        const w = window as TerminalFloodWindow;
        const ws = w.__testSockets![0];
        const rec = w.__testTermRecords![0];
        rec.writeCalls = 0;
        rec.maxWriteBytes = 0;
        w.__resetTimerCounters!();

        const payload = new TextEncoder().encode('y\r\n'.repeat(1365)); // ~4095 bytes
        for (let i = 0; i < 100; i++) {
          ws.__sendRawBytes(payload);
        }
        ws.__sendBytes('FLOOD_END_MARKER\r\n');

        const deadline = performance.now() + 4000;
        while (performance.now() < deadline) {
          if (w.__readBufferText!(0).includes('FLOOD_END_MARKER')) break;
          await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        }

        return {
          writeCalls: rec.writeCalls,
          maxWriteBytes: rec.maxWriteBytes,
          setTimeoutCalls: w.__setTimeoutCalls ?? 0,
          clearTimeoutCalls: w.__clearTimeoutCalls ?? 0,
          hasEndMarker: w.__readBufferText!(0).includes('FLOOD_END_MARKER'),
        };
      });

      assert.equal(floodStats.hasEndMarker, true, 'final marker after 400 KiB flood must render');
      assert.ok(
        floodStats.maxWriteBytes <= 128 * 1024,
        `flood batches must stay <= 128 KiB (got ${floodStats.maxWriteBytes})`,
      );
      assert.ok(
        floodStats.writeCalls <= 20,
        `101 flood chunks should coalesce into <= 20 xterm.write calls (got ${floodStats.writeCalls})`,
      );
      assert.ok(
        floodStats.setTimeoutCalls < 30,
        `scheduleOutputSettleSync must not churn timers per flood chunk (got ${floodStats.setTimeoutCalls} setTimeout calls)`,
      );
      assert.deepEqual(pageErrors, [], 'must have zero uncaught page errors');
    } finally {
      await page.close();
      await context.close();
    }
  });
});
