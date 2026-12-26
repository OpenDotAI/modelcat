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
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  frames(): Array<{
    url(): string;
    evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
    click(selector: string, options?: { timeout?: number }): Promise<void>;
    waitForFunction<A = undefined>(
      fn: (arg: A) => unknown,
      arg?: A,
      options?: { timeout?: number; polling?: number | 'raf' },
    ): Promise<unknown>;
  }>;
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

interface RecordedParentMessage {
  type?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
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
      skipReason: 'playwright module not installed (set PLAYWRIGHT_MODULE_PATH to run browser tests)',
    };
  }
  const order = [pw.webkit, pw.chromium, pw.firefox];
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
  return { browserType: null, skipReason: 'no installed Playwright browser binary found' };
}

function buildTerminalSectionMarkup(): string {
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const startMarker = '<section class="terminal-workspace" id="terminal-workspace"';
  const endMarker = '<div id="term-attention-toast" class="term-attention-toast" role="status" aria-live="polite" hidden></div>';
  const start = indexHtml.indexOf(startMarker);
  const end = indexHtml.indexOf(endMarker, start);
  if (start < 0 || end < 0) {
    throw new Error('Could not locate #terminal-workspace section in apps/seller/web/index.html');
  }
  return indexHtml
    .slice(start, end + endMarker.length)
    .replace(
      '<section class="terminal-workspace" id="terminal-workspace" data-tab-pane="terminal" aria-label="内置多标签终端" hidden>',
      '<section class="terminal-workspace" id="terminal-workspace" data-tab-pane="terminal" aria-label="内置多标签终端">',
    );
}

function buildNativePeekParentHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Native Paste Peek Harness</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="guest" src="/guest-native.html"></iframe>
  <script>
    window.__parentMessages = [];
    window.addEventListener('message', (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        window.__parentMessages.push(ev.data);
      }
    });
    window.__sendToGuest = (msg) => {
      document.getElementById('guest').contentWindow.postMessage(msg, '*');
    };
  </script>
</body>
</html>`;
}

function buildGuestNativeHtml(terminalSectionHtml: string): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <link rel="stylesheet" href="/vendor/xterm/xterm.css" />
  <link rel="stylesheet" href="/workspace.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    .workspace-main { width: 100%; height: 100%; display: flex; flex-direction: column; }
    #app { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; width: 100%; height: 100%; }
  </style>
</head>
<body class="workspace embedded" data-active-page="terminal">
  <main class="workspace-main">
    <div id="app">
      ${terminalSectionHtml}
    </div>
  </main>
  <script src="/vendor/xterm/xterm.js"></script>
  <script src="/vendor/xterm/addon-fit.js"></script>
  <script>
    try { Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true }); } catch {}
    localStorage.clear();
    window.__testSockets = [];
    window.__testSessions = [];
    window.__uploadResolvers = [];
    window.__uploadHistory = [];
    window.__deferUploads = false;

    class MockWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url) {
        super();
        this.url = String(url);
        this.readyState = MockWebSocket.OPEN;
        this.binaryType = 'arraybuffer';
        this.sent = [];
        window.__testSockets.push(this);
        queueMicrotask(() => {
          this.dispatchEvent(new Event('open'));
          if (typeof this.onopen === 'function') this.onopen(new Event('open'));
        });
      }
      send(data) {
        try { this.sent.push(JSON.parse(String(data))); } catch { this.sent.push({ raw: String(data) }); }
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
    }
    window.WebSocket = MockWebSocket;
  </script>
  <script src="/terminal.js"></script>
  <script>
    let uploadSeq = 0;
    const mockApi = async (url, body) => {
      if (url === '/api/terminal/sessions') return { sessions: window.__testSessions };
      if (url.endsWith('/ticket')) return { ticket: 'mock-ticket' };
      if (url === '/api/terminal/proxy/status') return { available: false, running: false, ready: false };
      if (url === '/api/terminal/clipboard-image') {
        const idx = ++uploadSeq;
        window.__uploadHistory.push({ idx, size: body ? body.size : 0 });
        if (window.__deferUploads) {
          await new Promise((resolve) => window.__uploadResolvers.push(resolve));
        }
        return {
          path: '/tmp/clipboard-images/paste-' + idx + '.png',
          name: 'paste-' + idx + '.png',
          size: body ? body.size : 68,
          mime: 'image/png',
        };
      }
      if (url.startsWith('/api/terminal/files/list')) return { dir: '/tmp', parent: '/', entries: [] };
      if (url === '/api/terminal/files/stat') return { existing: [] };
      return {};
    };
    mockApi.delete = async () => ({ ok: true });
    mockApi.put = async () => ({ ok: true });

    window.modelcatTerminal.configure(mockApi, () => {}, {});
    window.modelcatTerminal.onShow();
  </script>
</body>
</html>`;
}

function buildWebScrollSwitchHtml(terminalSectionHtml: string): string {
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <link rel="stylesheet" href="/vendor/xterm/xterm.css" />
  <link rel="stylesheet" href="/workspace.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    .workspace-main { width: 100%; height: 100%; display: flex; flex-direction: column; }
    #app { flex: 1 1 0; min-height: 0; display: flex; flex-direction: column; width: 100%; height: 100%; }
  </style>
</head>
<body data-active-page="terminal">
  <main class="workspace-main">
    <div id="app">
      ${terminalSectionHtml}
    </div>
  </main>
  <script src="/vendor/xterm/xterm.js"></script>
  <script src="/vendor/xterm/addon-fit.js"></script>
  <script>
    try { Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true }); } catch {}
    localStorage.clear();
    window.__testTermRecords = [];
    window.__testSockets = [];
    window.__testSessions = [];

    const RealTerminal = window.Terminal;
    window.Terminal = function WrappedTerminal(opts) {
      const term = new RealTerminal(opts);
      window.__testTermRecords.push({ term });
      return term;
    };
    Object.setPrototypeOf(window.Terminal, RealTerminal);

    class MockWebSocket extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url) {
        super();
        this.url = String(url);
        this.readyState = MockWebSocket.OPEN;
        this.binaryType = 'arraybuffer';
        this.sent = [];
        window.__testSockets.push(this);
        queueMicrotask(() => {
          this.dispatchEvent(new Event('open'));
          if (typeof this.onopen === 'function') this.onopen(new Event('open'));
        });
      }
      send(data) {
        try { this.sent.push(JSON.parse(String(data))); } catch { this.sent.push({ raw: String(data) }); }
      }
      close() {
        this.readyState = MockWebSocket.CLOSED;
      }
      __sendJson(obj) {
        const ev = new MessageEvent('message', { data: JSON.stringify(obj) });
        this.dispatchEvent(ev);
        if (typeof this.onmessage === 'function') this.onmessage(ev);
      }
      __sendBytes(text) {
        const bytes = new TextEncoder().encode(text);
        const ev = new MessageEvent('message', { data: bytes.buffer });
        this.dispatchEvent(ev);
        if (typeof this.onmessage === 'function') this.onmessage(ev);
      }
    }
    window.WebSocket = MockWebSocket;

    window.__waitTermFlush = (idx) => new Promise((resolve) => {
      window.__testTermRecords[idx].term.write('', resolve);
    });
  </script>
  <script src="/terminal.js"></script>
  <script>
    const mockApi = async (url) => {
      if (url === '/api/terminal/sessions') return { sessions: window.__testSessions };
      if (url.endsWith('/ticket')) return { ticket: 'mock-ticket' };
      if (url === '/api/terminal/proxy/status') return { available: false, running: false, ready: false };
      if (url === '/api/terminal/files/stat') return { existing: [] };
      return {};
    };
    mockApi.delete = async () => ({ ok: true });
    mockApi.put = async () => ({ ok: true });
    window.modelcatTerminal.configure(mockApi, () => {}, {});
    window.modelcatTerminal.onShow();
  </script>
</body>
</html>`;
}

describe('paste-peek queue, native paste-peek bridge, and instant web tab switching (Playwright)', () => {
  const resolved = resolvePlaywrightBrowserType();
  let server: http.Server | null = null;
  let origin = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolved.browserType) return;
    const terminalSectionHtml = buildTerminalSectionMarkup();
    const parentHtml = buildNativePeekParentHtml();
    const guestNativeHtml = buildGuestNativeHtml(terminalSectionHtml);
    const webScrollHtml = buildWebScrollSwitchHtml(terminalSectionHtml);

    server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/parent-native.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(parentHtml);
        return;
      }
      if (reqPath === '/guest-native.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(guestNativeHtml);
        return;
      }
      if (reqPath === '/web-scroll-switch.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(webScrollHtml);
        return;
      }
      const cleanRel = reqPath.replace(/^\/+/, '');
      const filePath = path.resolve(WEB_DIR, cleanRel);
      if (!filePath.startsWith(WEB_DIR) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    origin = `http://127.0.0.1:${addr.port}`;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  });

  it('queues consecutive image pastes serially instead of dropping them & dispatches native paste-peek lifecycle', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`${origin}/parent-native.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/guest-native.html'));
      assert.ok(guestFrame, 'guest iframe must be loaded');

      // Attach two sessions and activate native renderer
      await guestFrame.evaluate(async () => {
        const w = window as unknown as {
          __testSessions: Array<Record<string, unknown>>;
          modelcatTerminal: {
            attachSession: (s: Record<string, unknown>, slot?: number | null, opts?: { newWorkspace?: boolean }) => void;
            setNativeTerminalCapability: (supported: boolean, pref?: 'native' | 'web') => void;
          };
        };
        const s1 = { id: 'sess-1', title: 'Shell 1', tool_kind: 'shell', cwd: '/tmp/a', status: 'running', agent_state: 'idle', proxy_enabled: false };
        const s2 = { id: 'sess-2', title: 'Shell 2', tool_kind: 'shell', cwd: '/tmp/b', status: 'running', agent_state: 'idle', proxy_enabled: false };
        w.__testSessions.push(s1, s2);
        w.modelcatTerminal.attachSession(s1, null, { newWorkspace: true });
        w.modelcatTerminal.attachSession(s2, null, { newWorkspace: true });
        w.modelcatTerminal.setNativeTerminalCapability(true, 'native');
      });

      // Verify activeSessionIds includes both sessions in native-terminal-sync!
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some(
          (m) =>
            m.type === 'native-terminal-sync'
            && Array.isArray(m.payload?.activeSessionIds)
            && (m.payload?.activeSessionIds as string[]).length === 2,
        );
      });

      // Enable deferred uploads and fire 3 consecutive paste_image events while upload #1 is in-flight!
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages.length = 0;
      });
      await guestFrame.evaluate(() => {
        (window as unknown as { __deferUploads: boolean }).__deferUploads = true;
      });
      await page.evaluate(() => {
        const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        const send = (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest;
        send({ type: 'native-terminal-event', event: { kind: 'paste_image', base64: tinyPng, mime: 'image/png', fileName: 'shot-1.png' } });
        send({ type: 'native-terminal-event', event: { kind: 'paste_image', base64: tinyPng, mime: 'image/png', fileName: 'shot-2.png' } });
        send({ type: 'native-terminal-event', event: { kind: 'paste_image', base64: tinyPng, mime: 'image/png', fileName: 'shot-3.png' } });
      });

      // Only upload #1 should be in-flight while #2 and #3 wait serially in the queue.
      await guestFrame.waitForFunction(() => (window as unknown as { __uploadResolvers: unknown[] }).__uploadResolvers.length === 1);
      const inFlightAfterBurst = await guestFrame.evaluate(() => (window as unknown as { __uploadHistory: unknown[] }).__uploadHistory.length);
      assert.equal(inFlightAfterBurst, 1, 'uploads must run serially (1 in flight while 2 queued)');

      // Release all 3 uploads one by one and verify none were dropped!
      for (let step = 1; step <= 3; step++) {
        await guestFrame.evaluate(() => {
          const resolvers = (window as unknown as { __uploadResolvers: Array<() => void> }).__uploadResolvers;
          const next = resolvers.shift();
          if (next) next();
        });
        if (step < 3) {
          await guestFrame.waitForFunction(
            (expected: number) => (window as unknown as { __uploadHistory: unknown[] }).__uploadHistory.length === expected,
            step + 1,
          );
        }
      }

      // Wait for all 3 `paste_text` actions and the native `show_paste_peek` action for paste-3.png!
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        const pastes = msgs.filter((m) => m.type === 'native-terminal-action' && m.payload?.action === 'paste_text');
        const peeks = msgs.filter(
          (m) =>
            m.type === 'native-terminal-action'
            && m.payload?.action === 'show_paste_peek'
            && (m.payload?.pastePeek as Record<string, unknown> | undefined)?.title === 'paste-3.png',
        );
        return pastes.length === 3 && peeks.length >= 1;
      });

      const pasteBurstMetrics = await page.evaluate(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return {
          pasteTextCount: msgs.filter((m) => m.type === 'native-terminal-action' && m.payload?.action === 'paste_text').length,
          scrollToBottomCount: msgs.filter((m) => m.type === 'native-terminal-action' && m.payload?.action === 'scroll_to_bottom').length,
          focusCount: msgs.filter((m) => m.type === 'native-terminal-focus').length,
        };
      });
      assert.equal(pasteBurstMetrics.pasteTextCount, 3, 'all 3 pasted image paths must use atomic paste_text');
      assert.equal(pasteBurstMetrics.scrollToBottomCount, 0, 'native image paste must NOT spam redundant scroll_to_bottom');
      assert.equal(pasteBurstMetrics.focusCount, 0, 'native image paste must NOT spam redundant native-terminal-focus');

      const nativePeekMsg = await page.evaluate(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs
          .filter((m) => m.type === 'native-terminal-action' && m.payload?.action === 'show_paste_peek')
          .pop();
      });
      const peekPayload = nativePeekMsg?.payload?.pastePeek as Record<string, unknown>;
      assert.equal(peekPayload?.title, 'paste-3.png');
      assert.equal(typeof peekPayload?.peekId, 'number');
      assert.ok((peekPayload?.peekId as number) > 0, 'peekId must be positive');
      assert.equal(typeof peekPayload?.imageBase64, 'string');
      assert.ok((peekPayload?.imageBase64 as string).length > 20);
      assert.ok(String(peekPayload?.meta || '').includes('1 × 1'), `expected dimensions in meta, got: ${peekPayload?.meta}`);
      assert.equal(peekPayload?.isDark, true);

      // HTML #term-paste-peek must NOT be mounted in DOM when native renderer is active
      const hasDomPeek = await guestFrame.evaluate(() => Boolean(document.getElementById('term-paste-peek')));
      assert.equal(hasDomPeek, false, 'HTML #term-paste-peek should not mount when native card handles it');

      // 0) Stale paste_peek_action from an older peekId must be ignored and MUST NOT clear active card!
      const activePeekId = peekPayload.peekId as number;
      await page.evaluate((staleId: number) => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'paste_peek_action', action: 'dismiss', sessionId: 'sess-2', peekId: staleId },
        });
      }, activePeekId - 1 > 0 ? activePeekId - 1 : 999999);

      // 1) Native paste_peek_action 'fullscreen' with matching peekId opens lightbox & blocks native overlay!
      await page.evaluate((peekId: number) => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages.length = 0;
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'paste_peek_action', action: 'fullscreen', sessionId: 'sess-2', peekId },
        });
      }, activePeekId);
      await guestFrame.waitForFunction(() => {
        const lb = document.getElementById('term-image-lightbox');
        return Boolean(lb && !lb.hidden);
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some((m) => m.type === 'native-terminal-sync' && m.payload?.overlayBlocked === true);
      });
      // Close lightbox
      await guestFrame.click('#term-lightbox-close');
      await guestFrame.waitForFunction(() => {
        const lb = document.getElementById('term-image-lightbox');
        return Boolean(lb && lb.hidden);
      });

      // 2) Paste again -> native paste_peek_action 'drawer' opens right-hand preview drawer!
      await guestFrame.evaluate(() => {
        (window as unknown as { __deferUploads: boolean }).__deferUploads = false;
      });
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages.length = 0;
        const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'paste_image', base64: tinyPng, mime: 'image/png', fileName: 'shot-4.png' },
        });
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some((m) => m.type === 'native-terminal-action' && m.payload?.action === 'show_paste_peek');
      });
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'paste_peek_action', action: 'drawer', sessionId: 'sess-2' },
        });
      });
      await guestFrame.waitForFunction(() => {
        const body = document.getElementById('term-workspace-body');
        return body?.dataset.previewOpen === 'true';
      });

      // 3) Close drawer, paste again, then switch to sess-1 -> sends dismiss_paste_peek!
      await guestFrame.click('#term-preview-detail-close');
      await guestFrame.waitForFunction(() => {
        const body = document.getElementById('term-workspace-body');
        return body?.dataset.previewOpen === 'false';
      });
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages.length = 0;
        const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'paste_image', base64: tinyPng, mime: 'image/png', fileName: 'shot-5.png' },
        });
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some((m) => m.type === 'native-terminal-action' && m.payload?.action === 'show_paste_peek');
      });

      // Switch tab to tab 1 (sess-1)
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: { kind: 'shortcut', action: 'tab_number', tabIndex: 1 },
        });
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some((m) => m.type === 'native-terminal-action' && m.payload?.action === 'dismiss_paste_peek');
      });

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('extractClipboardImageFile accepts screenshots, Finder image files, and single http(s) URLs while rejecting Finder non-image icons & rich text', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`${origin}/guest-native.html`, { waitUntil: 'load' });
      const results = await page.evaluate(async () => {
        const w = window as unknown as {
          __testSessions: Array<Record<string, unknown>>;
          __uploadHistory: Array<{ idx: number; size: number }>;
          modelcatTerminal: {
            attachSession: (s: Record<string, unknown>) => void;
          };
        };
        const s1 = { id: 'sess-clip', title: 'Clip', tool_kind: 'shell', cwd: '/tmp', status: 'running', agent_state: 'idle', proxy_enabled: false };
        w.__testSessions.push(s1);
        w.modelcatTerminal.attachSession(s1);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const root = document.getElementById('terminal-workspace')!;
        const pngBytes = new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
          0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
          0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
        ]);

        const firePaste = async (file: File, plainText: string): Promise<boolean> => {
          const beforeCount = w.__uploadHistory.length;
          const ev = new Event('paste', { bubbles: true, cancelable: true }) as Event & {
            clipboardData?: unknown;
          };
          Object.defineProperty(ev, 'clipboardData', {
            value: {
              files: [file],
              items: [{ kind: 'file', type: file.type, getAsFile: () => file }],
              getData: (type: string) => (type === 'text/plain' ? plainText : ''),
            },
          });
          root.dispatchEvent(ev);
          await new Promise((r) => setTimeout(r, 25));
          return w.__uploadHistory.length > beforeCount;
        };

        return {
          screenshotNoText: await firePaste(new File([pngBytes], 'image.png', { type: 'image/png' }), ''),
          finderImageFile: await firePaste(new File([pngBytes], 'Screen Shot 2026.png', { type: 'image/png' }), 'Screen Shot 2026.png'),
          finderHashImageFile: await firePaste(new File([pngBytes], 'issue#42.png', { type: 'image/png' }), 'issue#42.png'),
          browserSingleUrl: await firePaste(new File([pngBytes], '', { type: 'image/png' }), 'https://cdn.example.com/img?id=42'),
          browserSingleUrlNamed: await firePaste(new File([pngBytes], 'pic.webp', { type: 'image/webp' }), 'http://cdn.example.com/view'),
          finderPdfIconRejected: await firePaste(new File([pngBytes], 'image.png', { type: 'image/png' }), 'notes.pdf'),
          finderZipIconRejected: await firePaste(new File([pngBytes], 'image.png', { type: 'image/png' }), 'archive.zip'),
          richTextRejected: await firePaste(new File([pngBytes], 'image.png', { type: 'image/png' }), 'Hello world from Notion'),
          multilineUrlsRejected: await firePaste(new File([pngBytes], 'image.png', { type: 'image/png' }), 'https://a.com/1\nhttps://b.com/2'),
        };
      });

      assert.equal(results.screenshotNoText, true, 'screenshot PNG without text must upload');
      assert.equal(results.finderImageFile, true, 'Finder image file copy must upload');
      assert.equal(results.finderHashImageFile, true, 'Finder image filename containing # must upload');
      assert.equal(results.browserSingleUrl, true, 'browser/chat image with single https URL must upload');
      assert.equal(results.browserSingleUrlNamed, true, 'named image with single http URL must upload');
      assert.equal(results.finderPdfIconRejected, false, 'Finder notes.pdf synthesized icon must be rejected');
      assert.equal(results.finderZipIconRejected, false, 'Finder archive.zip synthesized icon must be rejected');
      assert.equal(results.richTextRejected, false, 'rich multi-word text copy must be rejected');
      assert.equal(results.multilineUrlsRejected, false, 'multi-line URLs copy must be rejected');
      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('restores web xterm.js scroll synchronously on tab switch without flashing scrollTop = 0', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1024, height: 700 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`${origin}/web-scroll-switch.html`, { waitUntil: 'load' });

      // Create two 1x1 workspace tabs with plenty of scrollback
      const setup = await page.evaluate(async () => {
        const w = window as unknown as {
          __testSessions: Array<Record<string, unknown>>;
          __testSockets: Array<{
            url: string;
            sent: Array<{ type?: string; redraw?: boolean }>;
            __sendJson: (o: Record<string, unknown>) => void;
            __sendBytes: (t: string) => void;
          }>;
          __testTermRecords: Array<{ term: { buffer: { active: { baseY: number; viewportY: number } }; scrollLines: (n: number) => void } }>;
          __waitTermFlush: (idx: number) => Promise<void>;
          modelcatTerminal: {
            attachSession: (s: Record<string, unknown>, slot?: number | null, opts?: { newWorkspace?: boolean }) => void;
          };
        };
        const sA = { id: 'tab-a', title: 'Tab A', tool_kind: 'shell', cwd: '/tmp/a', status: 'running', agent_state: 'idle', proxy_enabled: false };
        const sB = { id: 'tab-b', title: 'Tab B', tool_kind: 'shell', cwd: '/tmp/b', status: 'running', agent_state: 'idle', proxy_enabled: false };
        w.__testSessions.push(sA, sB);
        w.modelcatTerminal.attachSession(sA, null, { newWorkspace: true });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const wsA = w.__testSockets.find((s) => s.url.includes('tab-a'))!;
        wsA.__sendJson({ type: 'ready', cols: 80, rows: 24, replay_bytes: 100 });
        wsA.__sendBytes(Array.from({ length: 140 }, (_, i) => `tab-a-line-${i + 1}\r\n`).join(''));
        wsA.__sendJson({ type: 'replay_done' });
        await w.__waitTermFlush(0);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        // Attach Tab B (becomes active) and fill with 140 lines
        w.modelcatTerminal.attachSession(sB, null, { newWorkspace: true });
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const wsB = w.__testSockets.find((s) => s.url.includes('tab-b'))!;
        wsB.__sendJson({ type: 'ready', cols: 80, rows: 24, replay_bytes: 100 });
        wsB.__sendBytes(Array.from({ length: 140 }, (_, i) => `tab-b-line-${i + 1}\r\n`).join(''));
        wsB.__sendJson({ type: 'replay_done' });
        await w.__waitTermFlush(1);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        // Scroll Tab B up into history (away from bottom, non-zero scrollTop)
        const vpB = document.querySelector<HTMLElement>('.term-pane[data-session-id="tab-b"] .xterm-viewport')!;
        w.__testTermRecords[1].term.scrollLines(-40);
        await new Promise((r) => requestAnimationFrame(() => r(undefined)));
        const bHistoryScrollTop = vpB.scrollTop;

        // Clear recorded WS messages so we can verify switching tabs sends ZERO redraw resize bounces
        wsA.sent.length = 0;
        wsB.sent.length = 0;

        // Also stream background output into parked Tab A while Tab B is active!
        wsA.__sendBytes(Array.from({ length: 30 }, (_, i) => `tab-a-bg-${i + 1}\r\n`).join(''));
        await w.__waitTermFlush(0);

        // Click Tab A and SYNCHRONOUSLY inspect Tab A's scrollTop BEFORE any rAF!
        const tabs = document.querySelectorAll<HTMLButtonElement>('.term-tab .term-tab-main');
        tabs[0].click();
        const vpA = document.querySelector<HTMLElement>('.term-pane[data-session-id="tab-a"] .xterm-viewport')!;
        const syncA = {
          scrollTop: vpA.scrollTop,
          maxScrollTop: Math.max(0, vpA.scrollHeight - vpA.clientHeight),
          baseY: w.__testTermRecords[0].term.buffer.active.baseY,
          viewportY: w.__testTermRecords[0].term.buffer.active.viewportY,
        };
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        // Click Tab B and SYNCHRONOUSLY inspect Tab B's scrollTop BEFORE any rAF!
        tabs[1].click();
        const syncB = {
          scrollTop: vpB.scrollTop,
          expectedHistoryTop: bHistoryScrollTop,
        };
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

        const redrawMessages = [
          ...wsA.sent.filter((m) => m.type === 'resize' && m.redraw === true),
          ...wsB.sent.filter((m) => m.type === 'resize' && m.redraw === true),
        ];

        return { syncA, syncB, redrawCount: redrawMessages.length };
      });

      assert.ok(setup.syncA.maxScrollTop > 100, `Tab A must have scrollable history: ${JSON.stringify(setup.syncA)}`);
      assert.ok(
        setup.syncA.maxScrollTop - setup.syncA.scrollTop <= 4,
        `Tab A must synchronously restore to bottom with zero flash to 0: ${JSON.stringify(setup.syncA)}`,
      );
      assert.equal(setup.syncA.baseY - setup.syncA.viewportY, 0, 'Tab A buffer must be at bottom synchronously');

      assert.ok(setup.syncB.expectedHistoryTop > 20, `Tab B should be scrolled up into history: ${JSON.stringify(setup.syncB)}`);
      assert.ok(
        Math.abs(setup.syncB.scrollTop - setup.syncB.expectedHistoryTop) <= 4,
        `Tab B must synchronously restore history scrollTop without flashing 0: ${JSON.stringify(setup.syncB)}`,
      );
      assert.equal(setup.redrawCount, 0, 'Switching tabs of identical size must NOT send PTY redraw resize');
      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
});
