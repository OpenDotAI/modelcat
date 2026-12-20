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
}

interface PlaywrightPage {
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

interface ImeTraceEntryLike {
  t: number;
  ev: string;
  kc: number;
  kind: string;
  it: string;
  len: number;
  taLen: number;
  flags: number;
  action: string;
}

interface TestXtermCompositionHelper {
  _isComposing?: boolean;
  _isSendingComposition?: boolean;
  _compositionView?: HTMLElement;
  _compositionPosition?: { start: number; end: number };
  _dataAlreadySent?: string;
}

interface TestXtermInstance {
  textarea?: HTMLTextAreaElement;
  _core?: {
    _compositionHelper?: TestXtermCompositionHelper;
    _keyDownSeen?: boolean;
    _keyPressHandled?: boolean;
  };
  focus(): void;
}

interface TestMockSocket {
  readyState: number;
  sent: Array<{ type?: string; data?: string }>;
  dispatchEvent(ev: Event): boolean;
}

interface ImeHarnessWindow extends Window {
  __testTerms?: TestXtermInstance[];
  __testSockets?: TestMockSocket[];
  __sentPtyInputs?: () => string[];
  __clearSentPtyInputs?: () => void;
  __modelcatImeTrace?: {
    dump: () => ImeTraceEntryLike[];
    clear: () => void;
    flush: (reason?: string) => Promise<boolean> | void;
  };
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

interface ParentHarnessWindow extends Window {
  __parentMessages?: Array<{
    type?: string;
    stage?: number;
    reason?: string;
    activeIsTaAtPost?: boolean;
  }>;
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
        this.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ type: 'ready', cols: 80, rows: 24, replay_bytes: 0, truncated: false }),
        }));
        this.dispatchEvent(new MessageEvent('message', {
          data: JSON.stringify({ type: 'replay_done' }),
        }));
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

const PARENT_IFRAME_HARNESS_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><style>html, body, iframe { margin:0; padding:0; width:100%; height:100%; border:0; }</style></head>
<body>
<iframe id="guest-frame" src="/harness"></iframe>
<script>
  window.__parentMessages = [];
  window.addEventListener('message', (ev) => {
    const iframe = document.getElementById('guest-frame');
    let activeIsTaAtPost = false;
    try {
      const cw = iframe && iframe.contentWindow;
      const term = cw && cw.__testTerms && cw.__testTerms[cw.__testTerms.length - 1];
      activeIsTaAtPost = Boolean(term && term.textarea && cw.document.activeElement === term.textarea);
    } catch {}
    if (ev.data && typeof ev.data === 'object') {
      window.__parentMessages.push({
        type: ev.data.type,
        stage: ev.data.stage,
        reason: ev.data.reason,
        activeIsTaAtPost,
      });
    }
  });
</script>
</body>
</html>`;

function createHarnessServer(): http.Server {
  return http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const pathname = decodeURIComponent(rawUrl.split('?')[0] || '/');
    if (pathname === '/harness') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(TERMINAL_HARNESS_HTML);
      return;
    }
    if (pathname === '/parent') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PARENT_IFRAME_HARNESS_HTML);
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const filePath = path.resolve(WEB_DIR, rel);
    if (!filePath.startsWith(WEB_DIR + path.sep) && filePath !== WEB_DIR) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function bootTerminalInTarget(target: PlaywrightPage | PlaywrightFrame): Promise<void> {
  await target.evaluate(async () => {
    const w = window as unknown as ImeHarnessWindow;
    const session = {
      id: 'sess-ime-1',
      title: 'agy',
      tool_kind: 'agy',
      status: 'running',
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      agent_state: 'idle',
      created_at_ms: Date.now(),
      updated_at_ms: Date.now(),
    };
    const api = Object.assign(
      async (url: string) => {
        if (url.endsWith('/ticket')) return { ticket: 'tok-ime' };
        if (url === '/api/terminal/sessions') return { sessions: [session] };
        if (url.includes('/api/terminal/ime-trace')) return { ok: true };
        return { ok: true };
      },
      {
        delete: async () => ({ ok: true }),
        put: async () => ({ ok: true }),
      },
    );
    w.modelcatTerminal!.configure(api, () => {}, {});
    w.modelcatTerminal!.onShow();
    await w.modelcatTerminal!.sync(false);
    const term = w.__testTerms![w.__testTerms!.length - 1]!;
    term.focus();
    w.__modelcatImeTrace?.clear();
    w.__clearSentPtyInputs?.();
  });
}

async function openHarnessPage(
  browser: PlaywrightBrowser,
  baseUrl: string,
): Promise<{ context: PlaywrightBrowserContext; page: PlaywrightPage; errors: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  await page.goto(`${baseUrl}/harness`, { waitUntil: 'load' });
  await bootTerminalInTarget(page);
  await page.waitForFunction(() => {
    const w = window as unknown as ImeHarnessWindow;
    return Boolean(w.__testTerms && w.__testTerms.length > 0 && w.__testSockets && w.__testSockets.length > 0);
  });
  return { context, page, errors };
}

describe('terminal WeType / WKWebView IME regression suite (Playwright WebKit)', () => {
  const resolved = resolvePlaywrightBrowserType();
  let server: http.Server | null = null;
  let baseUrl = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolved.browserType) {
      if (process.env.REQUIRE_PLAYWRIGHT === '1') {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 but ${resolved.skipReason}`);
      }
      return;
    }
    server = createHarnessServer();
    const port = await listenServer(server);
    baseUrl = `http://127.0.0.1:${port}`;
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

  it('Bug 1 (f=67): heals orphaned WebKit composition on first Enter(kc=229) without double-emitting 63 stale chars', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;
        const helper = term._core!._compositionHelper!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        // 1. Start composition with 63 chars in textarea (matches live trace ta=63/64).
        const staleText = '这是一段已经发送过的很长的中文测试文本用于复现微信输入法回车无法发送的问题总共六十三个字符啦啦啦啦啦啦啦啦啦啦啦啦啦啦啦啦啦啦啦';
        ta.focus();
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = staleText;
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: staleText }));
        await new Promise((r) => setTimeout(r, 10));

        // 2. Non-229 Backspace hits xterm._compositionHelper.keydown() -> calls _finalizeComposition(false)
        //    which hides .composition-view and sets helper._isComposing=false while WebKit stays in native
        //    composition (isTextareaComposing=true -> exact f=67 desync state!).
        ta.dispatchEvent(makeKey('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, isComposing: false }));
        const isXtermComposingAfterDesync = Boolean(helper._isComposing);
        const viewActiveAfterDesync = Boolean(helper._compositionView?.classList.contains('active'));

        // Clear PTY log and trace from the setup step; keep stale 63 chars in ta.value.
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        // Simulate WebKit synchronously firing compositionend (even with stale ev.data) when ta.value is cleared.
        const origValDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
        let syntheticCeCount = 0;
        Object.defineProperty(ta, 'value', {
          configurable: true,
          get() {
            return origValDesc.get!.call(this);
          },
          set(v: string) {
            const prev = origValDesc.get!.call(this);
            origValDesc.set!.call(this, v);
            if (prev.length > 0 && v === '') {
              syntheticCeCount += 1;
              this.dispatchEvent(new CompositionEvent('compositionend', { data: prev }));
            }
          },
        });

        // 3. User presses Enter (kc=229, isComposing=true) in f=67 state.
        const enterEv = makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
        ta.dispatchEvent(enterEv);
        // Wait past xterm's setTimeout(0) _finalizeComposition flush AND Pillar C's 45ms timer.
        await new Promise((r) => setTimeout(r, 70));

        // Restore descriptor.
        delete (ta as unknown as Record<string, unknown>).value;

        return {
          isXtermComposingAfterDesync,
          viewActiveAfterDesync,
          syntheticCeCount,
          enterPrevented: enterEv.defaultPrevented,
          ptyInputs: w.__sentPtyInputs!(),
          taValueAfter: ta.value,
          activeIsTa: document.activeElement === ta,
          isXtermSendingAfter: Boolean(helper._isSendingComposition),
          traceActions: w.__modelcatImeTrace!.dump().map((e) => e.action),
        };
      });

      assert.equal(result.isXtermComposingAfterDesync, false);
      assert.equal(result.viewActiveAfterDesync, false);
      assert.equal(result.syntheticCeCount, 1);
      assert.equal(result.enterPrevented, true);
      assert.deepEqual(result.ptyInputs, ['\r'], 'must emit ONLY \\r on first Enter with zero double-emit of 63 stale chars');
      assert.equal(result.taValueAfter, '');
      assert.equal(result.activeIsTa, true);
      assert.equal(result.isXtermSendingAfter, false);
      assert.ok(result.traceActions.includes('heal-orphaned'), `expected heal-orphaned in ${JSON.stringify(result.traceActions)}`);
      assert.ok(!result.traceActions.includes('dead-key'), `unexpected dead-key in ${JSON.stringify(result.traceActions)}`);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Bug 1b: heals f=67 on Space(kc=229) and heals empty >300ms zombie composition on Enter(kc=229)', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        // Case A: f=67 with empty ta.value + Space(kc=229, isComposing=true)
        // Enter real f=67 via visible preedit + Backspace finalization, then empty ta.value.
        ta.focus();
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = 'ni';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'ni' }));
        await new Promise((r) => setTimeout(r, 10));
        ta.dispatchEvent(makeKey('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, isComposing: false }));
        ta.value = '';
        w.__clearSentPtyInputs!();
        ta.dispatchEvent(makeKey('keydown', { key: ' ', code: 'Space', keyCode: 229, isComposing: true }));
        await new Promise((r) => setTimeout(r, 20));
        const spaceInputs = w.__sentPtyInputs!().slice();
        const activeAfterSpace = document.activeElement === ta;

        // Case B: Empty zombie composition (compstart with no preedit text, idle >300ms) + Enter(kc=229)
        w.__clearSentPtyInputs!();
        ta.value = '';
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        await new Promise((r) => setTimeout(r, 340));
        ta.dispatchEvent(makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true }));
        await new Promise((r) => setTimeout(r, 20));
        const zombieEnterInputs = w.__sentPtyInputs!().slice();
        const activeAfterZombie = document.activeElement === ta;

        return { spaceInputs, activeAfterSpace, zombieEnterInputs, activeAfterZombie };
      });

      assert.deepEqual(result.spaceInputs, [' ']);
      assert.equal(result.activeAfterSpace, true);
      assert.deepEqual(result.zombieEnterInputs, ['\r']);
      assert.equal(result.activeAfterZombie, true);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Bug 2: Rule B5 heals leaked composition with stale .composition-view.active BEFORE Rule B2 on first Enter(kc=13 and kc=229)', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;
        const helper = term._core!._compositionHelper!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        // Case A: Leaked composition with active visible preedit + Shift toggle -> real Enter(kc=13, !isComposing)
        ta.focus();
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = 'ni';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'ni' }));
        await new Promise((r) => setTimeout(r, 20));
        ta.dispatchEvent(makeKey('keydown', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, isComposing: false }));
        ta.dispatchEvent(makeKey('keyup', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, isComposing: false }));
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        ta.dispatchEvent(makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false }));
        await new Promise((r) => setTimeout(r, 60));
        const kc13Inputs = w.__sentPtyInputs!().slice();
        const kc13Actions = w.__modelcatImeTrace!.dump().map((e) => e.action);
        const viewStillActive = Boolean(helper._compositionView?.classList.contains('active'));

        // Case B: Leaked composition + Shift -> Enter(kc=229, !isComposing) must heal AND directly emit \r
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = 'hao';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'hao' }));
        await new Promise((r) => setTimeout(r, 20));
        ta.dispatchEvent(makeKey('keydown', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, isComposing: false }));
        ta.dispatchEvent(makeKey('keyup', { key: 'Shift', code: 'ShiftLeft', keyCode: 16, isComposing: false }));
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        ta.dispatchEvent(makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: false }));
        await new Promise((r) => setTimeout(r, 60));
        const kc229Inputs = w.__sentPtyInputs!().slice();
        const kc229Actions = w.__modelcatImeTrace!.dump().map((e) => e.action);

        return { kc13Inputs, kc13Actions, viewStillActive, kc229Inputs, kc229Actions };
      });

      assert.deepEqual(result.kc13Inputs, ['\r'], 'real Enter(kc=13) must emit \\r on first press, never trapped by Rule B2');
      assert.equal(result.viewStillActive, false);
      assert.ok(result.kc13Actions.includes('heal-leaked'));
      assert.ok(!result.kc13Actions.includes('mid-comp-veto'));
      assert.ok(!result.kc13Actions.includes('dead-key'));

      assert.deepEqual(result.kc229Inputs, ['\r'], 'leaked Enter(kc=229, !isComposing) must heal and directly emit \\r');
      assert.ok(result.kc229Actions.includes('heal-leaked'));
      assert.ok(!result.kc229Actions.includes('dead-key'));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Bug 3 & non-regression: normal WebKit WeType Pinyin (compupdate before keydown 229) produces zero false dead-key & clean single Chinese commit', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        ta.focus();
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        // WebKit WeType event order: compstart/compupdate fires synchronously BEFORE keydown(229).
        const steps: Array<[string, string]> = [
          ['KeyN', 'n'],
          ['KeyI', 'ni'],
          ['KeyH', "ni'h"],
          ['KeyA', "ni'ha"],
          ['KeyO', "ni'hao"],
        ];
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        for (const [code, preedit] of steps) {
          ta.value = preedit;
          ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: preedit }));
          ta.dispatchEvent(makeKey('keydown', { key: 'Process', code, keyCode: 229, isComposing: true }));
          // Space keystrokes > DEAD_KEY_CHECK_MS (45ms) so any false positive timer would definitely fire.
          await new Promise((r) => setTimeout(r, 65));
        }

        // Genuine mid-composition Enter must still be vetoed WITHOUT preventDefault so WeType can commit.
        const midEnter = makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
        ta.dispatchEvent(midEnter);
        const midEnterPrevented = midEnter.defaultPrevented;
        const ptyBeforeCommit = w.__sentPtyInputs!().slice();

        // Bare Meta during composition must be vetoed without finalizing xterm composition.
        ta.dispatchEvent(makeKey('keydown', { key: 'Meta', code: 'MetaLeft', keyCode: 91, isComposing: true }));
        const stillXtermComposingAfterMeta = Boolean(term._core!._compositionHelper!._isComposing);

        // Commit "你好" via WebKit #165004 order: compositionend -> trailing confirming Space(kc=229) -> echo insertText
        ta.value = '你好';
        ta.dispatchEvent(new CompositionEvent('compositionend', { data: '你好' }));
        const confirmSpace = makeKey('keydown', { key: ' ', code: 'Space', keyCode: 229, isComposing: false });
        ta.dispatchEvent(confirmSpace);
        const echoInput = new InputEvent('input', {
          inputType: 'insertText',
          data: '你好',
          isComposing: false,
          bubbles: true,
          cancelable: true,
          composed: true,
        });
        ta.dispatchEvent(echoInput);
        await new Promise((r) => setTimeout(r, 80));

        return {
          midEnterPrevented,
          ptyBeforeCommit,
          stillXtermComposingAfterMeta,
          confirmSpacePrevented: confirmSpace.defaultPrevented,
          ptyAfterCommit: w.__sentPtyInputs!().slice(),
          traceActions: w.__modelcatImeTrace!.dump().map((e) => e.action),
        };
      });

      assert.equal(result.midEnterPrevented, false, 'mid-comp Enter must NOT preventDefault so macOS IME still commits');
      assert.deepEqual(result.ptyBeforeCommit, []);
      assert.equal(result.stillXtermComposingAfterMeta, true, 'bare Meta during composition must not desync xterm');
      assert.equal(result.confirmSpacePrevented, true, 'WebKit #165004 trailing Space must be prevented');
      assert.deepEqual(result.ptyAfterCommit, ['你好'], 'must commit Chinese once with zero extra space or duplicate chars');
      assert.ok(result.traceActions.includes('mid-comp-veto'));
      assert.ok(result.traceActions.includes('meta-veto'));
      assert.ok(result.traceActions.includes('post-ce-veto'));
      assert.ok(!result.traceActions.includes('dead-key'), `normal Pinyin must produce zero false dead-key: ${JSON.stringify(result.traceActions)}`);
      assert.ok(!result.traceActions.includes('recover-s1'));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Bug 4a: English letters in f=67 orphaned composition or spurious isComposing=true insertText deliver immediately without drops', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        // Enter f=67 desync with stale Chinese text in ta.value.
        ta.focus();
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = '旧中文内容';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: '旧中文内容' }));
        await new Promise((r) => setTimeout(r, 10));
        ta.dispatchEvent(makeKey('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, isComposing: false }));
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        // Simulate WebKit firing synthetic compositionend ONCE when an active native composition's ta.value is cleared.
        const origValDesc = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
        let nativeComposing = true;
        Object.defineProperty(ta, 'value', {
          configurable: true,
          get() {
            return origValDesc.get!.call(this);
          },
          set(v: string) {
            const prev = origValDesc.get!.call(this);
            origValDesc.set!.call(this, v);
            if (nativeComposing && prev.length > 0 && v === '') {
              nativeComposing = false;
              this.dispatchEvent(new CompositionEvent('compositionend', { data: prev }));
            }
          },
        });

        // Rapidly type English "abc" in WeType English sub-mode (kc=229 + insertText with isComposing=true).
        for (const [ch, code] of [['a', 'KeyA'], ['b', 'KeyB'], ['c', 'KeyC']] as const) {
          ta.dispatchEvent(makeKey('keydown', { key: ch, code, keyCode: 229, isComposing: true }));
          origValDesc.set!.call(ta, origValDesc.get!.call(ta) + ch);
          ta.dispatchEvent(new InputEvent('input', {
            inputType: 'insertText',
            data: ch,
            isComposing: true,
            bubbles: true,
            cancelable: true,
            composed: true,
          }));
        }
        await new Promise((r) => setTimeout(r, 70));
        delete (ta as unknown as Record<string, unknown>).value;

        // Also verify spurious inputEv.isComposing=true on insertText when NOT composing at all (WeType English sub-mode).
        const afterOrphaned = w.__sentPtyInputs!().join('');
        w.__clearSentPtyInputs!();
        for (const [ch, code] of [['x', 'KeyX'], ['y', 'KeyY'], ['z', 'KeyZ']] as const) {
          ta.dispatchEvent(makeKey('keydown', { key: ch, code, keyCode: 229, isComposing: true }));
          ta.value += ch;
          ta.dispatchEvent(new InputEvent('input', {
            inputType: 'insertText',
            data: ch,
            isComposing: true,
            bubbles: true,
            cancelable: true,
            composed: true,
          }));
        }
        await new Promise((r) => setTimeout(r, 70));
        const afterSpurious = w.__sentPtyInputs!().join('');
        const traceActions = w.__modelcatImeTrace!.dump().map((e) => e.action);

        return { afterOrphaned, afterSpurious, traceActions };
      });

      assert.equal(result.afterOrphaned, 'abc', 'English letters in f=67 must heal and emit without dropping b/c or double-emitting stale Chinese');
      assert.equal(result.afterSpurious, 'xyz', 'WeType English sub-mode insertText with spurious isComposing=true must emit');
      assert.ok(result.traceActions.includes('heal-orphaned'));
      assert.ok(!result.traceActions.includes('dead-key'));
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Bug 4b & 3b: dead English keys (even mutating ta.value) & dead Enter(kc=13) trigger desktop Stage 1 (preserving focus) -> fast Stage 2 escalation', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1024, height: 640 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    try {
      await page.goto(`${baseUrl}/parent`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness'));
      assert.ok(guestFrame, 'guest iframe must be loaded');
      await bootTerminalInTarget(guestFrame);

      const result = await guestFrame.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        ta.focus();
        w.__clearSentPtyInputs!();
        w.__modelcatImeTrace!.clear();

        // Dead English key 1 & 2 (kc=229, zero PTY bytes; mutate ta.value after xterm's 0ms
        // _handleAnyTextareaChanges tick so zero PTY bytes are emitted while ta.value still changes).
        ta.dispatchEvent(makeKey('keydown', { key: 'a', code: 'KeyA', keyCode: 229, isComposing: false }));
        await new Promise((r) => setTimeout(r, 15));
        ta.value = 'a'; // silent mutation with zero emittedSeq and zero compSeq must STILL count as dead-key!
        await new Promise((r) => setTimeout(r, 55));
        ta.dispatchEvent(makeKey('keydown', { key: 'b', code: 'KeyB', keyCode: 229, isComposing: false }));
        await new Promise((r) => setTimeout(r, 70));
        const activeAfterS1 = document.activeElement === ta;

        // Wait 380ms (< old 1500ms cooldown!) and send 2 more dead keys -> fast Stage 2 escalation!
        await new Promise((r) => setTimeout(r, 380));
        ta.dispatchEvent(makeKey('keydown', { key: 'c', code: 'KeyC', keyCode: 229, isComposing: false }));
        await new Promise((r) => setTimeout(r, 60));
        ta.dispatchEvent(makeKey('keydown', { key: 'd', code: 'KeyD', keyCode: 229, isComposing: false }));
        await new Promise((r) => setTimeout(r, 70));

        // Verify dead Enter(kc=13) is also monitored by Pillar C (block xterm on term.element so
        // paneInnerEl's Pillar C capture listener still sees Enter while xterm never emits \r).
        const ptyInputsDuringDeadKeys = w.__sentPtyInputs!().slice();
        const traceBeforeEnter = w.__modelcatImeTrace!.dump().map((e) => e.action);
        const termEl = ta.closest('.xterm')!;
        const swallowEnter = (ev: Event) => {
          if ((ev as KeyboardEvent).keyCode === 13) ev.stopPropagation();
        };
        termEl.addEventListener('keydown', swallowEnter, { capture: true });
        ta.dispatchEvent(makeKey('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, isComposing: false }));
        termEl.removeEventListener('keydown', swallowEnter, { capture: true });
        await new Promise((r) => setTimeout(r, 65));
        const traceAll = w.__modelcatImeTrace!.dump();
        const deadEnterEntry = traceAll.find((e) => e.action === 'dead-key' && e.kc === 13 && e.kind === 'enter');

        return {
          activeAfterS1,
          ptyInputsDuringDeadKeys,
          traceBeforeEnter,
          traceDetailed: w.__modelcatImeTrace!.dump(),
          hasDeadEnter13: Boolean(deadEnterEntry),
        };
      });

      const parentMessages = await page.evaluate(() => {
        const pw = window as unknown as ParentHarnessWindow;
        return (pw.__parentMessages || []).filter((m) => m.type === 'reset-ime-context');
      });

      assert.deepEqual(result.ptyInputsDuringDeadKeys, []);
      assert.equal(result.activeAfterS1, true, 'in desktop guest iframe, textarea must stay focused during Stage 1 native reset');
      assert.ok(result.traceBeforeEnter.includes('recover-s1'), `expected recover-s1 in ${JSON.stringify(result.traceBeforeEnter)}`);
      assert.ok(result.traceBeforeEnter.includes('recover-s2'), `expected fast recover-s2 in ${JSON.stringify(result.traceBeforeEnter)} (detailed=${JSON.stringify(result.traceDetailed)}, parentMessages=${JSON.stringify(parentMessages)})`);
      assert.equal(parentMessages.length, 2, `expected Stage 1 and Stage 2 reset-ime-context messages, got ${JSON.stringify(parentMessages)}`);
      assert.equal(parentMessages[0]?.stage, 1);
      assert.equal(parentMessages[0]?.activeIsTaAtPost, true, 'textarea must still be focused when Stage 1 postMessage reaches host');
      assert.equal(parentMessages[1]?.stage, 2);
      assert.equal(result.hasDeadEnter13, true, 'swallowed Enter(kc=13) must be monitored by Pillar C');
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });

  it('Adversarial regressions: dedupes trailing insertText after Rule B6 Space emit & preserves live Chinese compositionupdate after xterm desync', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const { context, page, errors } = await openHarnessPage(browser, baseUrl);
    try {
      const result = await page.evaluate(async () => {
        const w = window as unknown as ImeHarnessWindow;
        const term = w.__testTerms![w.__testTerms!.length - 1]!;
        const ta = term.textarea!;
        const helper = term._core!._compositionHelper!;

        const makeKey = (type: string, init: Record<string, unknown>) => {
          const ev = new KeyboardEvent(type, {
            key: String(init.key ?? ''),
            code: String(init.code ?? ''),
            shiftKey: Boolean(init.shiftKey),
            bubbles: true,
            cancelable: true,
            composed: true,
          });
          Object.defineProperty(ev, 'keyCode', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'which', { value: Number(init.keyCode ?? 0) });
          Object.defineProperty(ev, 'isComposing', { value: Boolean(init.isComposing) });
          return ev;
        };

        // Case A: Rule B6 Space direct-emit followed immediately by native insertText(' ') must emit ONE space, not two.
        ta.focus();
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = '测试';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: '测试' }));
        await new Promise((r) => setTimeout(r, 10));
        ta.dispatchEvent(makeKey('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, isComposing: false }));
        w.__clearSentPtyInputs!();
        ta.dispatchEvent(makeKey('keydown', { key: ' ', code: 'Space', keyCode: 229, isComposing: true }));
        ta.value = ' ';
        ta.dispatchEvent(new InputEvent('input', {
          inputType: 'insertText',
          data: ' ',
          isComposing: false,
          bubbles: true,
          cancelable: true,
          composed: true,
        }));
        await new Promise((r) => setTimeout(r, 40));
        const spaceDedupInputs = w.__sentPtyInputs!().slice();

        // Case B: After xterm drops _isComposing on non-229 Backspace, continuing Chinese compositionupdate('ni')
        // re-syncs xterm helper instead of Rule B6 wiping ta.value on keydown(229).
        ta.value = '';
        ta.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
        ta.value = 'nih';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'nih' }));
        await new Promise((r) => setTimeout(r, 10));
        ta.dispatchEvent(makeKey('keydown', { key: 'Backspace', code: 'Backspace', keyCode: 8, isComposing: false }));
        w.__clearSentPtyInputs!();
        // WebKit continues live Pinyin composition with compositionupdate('ni') -> keydown(229)
        ta.value = 'ni';
        ta.dispatchEvent(new CompositionEvent('compositionupdate', { data: 'ni' }));
        ta.dispatchEvent(makeKey('keydown', { key: 'Process', code: 'KeyI', keyCode: 229, isComposing: true }));
        const taValAfterContinue = ta.value;
        const xtermResynced = Boolean(helper._isComposing);
        // Shift+Meta during composition must also be vetoed without desyncing xterm.
        ta.dispatchEvent(makeKey('keydown', { key: 'Meta', code: 'MetaLeft', keyCode: 91, shiftKey: true, isComposing: true }));
        const stillComposingAfterShiftMeta = Boolean(helper._isComposing);
        // Commit '你' cleanly.
        ta.value = '你';
        ta.dispatchEvent(new CompositionEvent('compositionend', { data: '你' }));
        await new Promise((r) => setTimeout(r, 40));
        const continuedCommitInputs = w.__sentPtyInputs!().slice();

        return {
          spaceDedupInputs,
          taValAfterContinue,
          xtermResynced,
          stillComposingAfterShiftMeta,
          continuedCommitInputs,
        };
      });

      assert.deepEqual(result.spaceDedupInputs, [' '], 'trailing insertText(" ") after Rule B6 direct Space emit must be deduped');
      assert.equal(result.taValAfterContinue, 'ni', 'live compositionupdate after xterm desync must not be wiped by Rule B6');
      assert.equal(result.xtermResynced, true);
      assert.equal(result.stillComposingAfterShiftMeta, true);
      assert.deepEqual(result.continuedCommitInputs, ['你']);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  });
});
