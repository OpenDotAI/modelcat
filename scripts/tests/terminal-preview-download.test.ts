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
  click(selector: string, options?: { timeout?: number }): Promise<void>;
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

interface RecordedParentMessage {
  type?: string;
  requestId?: string;
  path?: string;
  cwd?: string | null;
  suggestedName?: string;
  [key: string]: unknown;
}

interface PreviewTestGuestWindow extends Window {
  __apiCalls?: Array<{ method: string; url: string }>;
  __mockFileContents?: Record<
    string,
    { path: string; name: string; kind: string; size: number; truncated: boolean; content: string | null }
  >;
  __mockFilesDir?: Array<{
    name: string;
    path: string;
    kind: string;
    ext: string;
    size: number;
    modified_ms: number;
  }>;
  __downloadAnchorClicks?: Array<{ download: string; href: string }>;
  __alertCalls?: number;
  modelcatLauncher?: Record<string, unknown>;
  modelcatTerminal?: {
    configure: (
      call: ((url: string, body?: unknown, signal?: AbortSignal, readResponse?: (res: Response) => Promise<unknown>) => Promise<unknown>) & {
        delete?: (url: string) => Promise<unknown>;
        put?: (url: string, body?: unknown) => Promise<unknown>;
      },
      toast?: (msg: string, tone?: string) => void,
      opts?: Record<string, unknown>,
    ) => void;
    onShow: () => void;
    sync: (fromPoll?: boolean) => Promise<void>;
    attachSession: (session: Record<string, unknown>) => void;
  };
}

interface ParentHarnessWindow extends Window {
  __parentMessages?: RecordedParentMessage[];
  __sendToGuest?: (msg: Record<string, unknown>) => void;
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
      // Try next browser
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

function extractRealTerminalMarkup(): string {
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const startMarker = '<section class="terminal-workspace" id="terminal-workspace"';
  const endMarker = '<div id="term-attention-toast" class="term-attention-toast" role="status" aria-live="polite" hidden></div>';
  const startIdx = indexHtml.indexOf(startMarker);
  const endIdx = indexHtml.indexOf(endMarker);
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'expected terminal markup in apps/seller/web/index.html');
  return indexHtml.slice(startIdx, endIdx + endMarker.length) + '\n</section>';
}

function buildPreviewGuestHtml(embedded: boolean): string {
  const terminalMarkup = extractRealTerminalMarkup();
  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/vendor/xterm/xterm.css">
<link rel="stylesheet" href="/workspace.css">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  .workspace-main { width: 100%; height: 100%; }
  #app { width: 100%; height: 100%; }
</style>
</head>
<body class="workspace${embedded ? ' embedded' : ''}" data-active-page="terminal">
<main class="workspace-main">
  <div id="app">
    ${terminalMarkup}
  </div>
</main>
<script>
  window.__apiCalls = [];
  window.__downloadAnchorClicks = [];
  window.__alertCalls = 0;
  window.alert = () => { window.__alertCalls += 1; };
  window.__mockFilesDir = [
    {
      name: 'ModelCat-Preview-arm64.dmg',
      path: '/Users/dev/project/dist/ModelCat-Preview-arm64.dmg',
      kind: 'binary',
      ext: 'dmg',
      size: 4096,
      modified_ms: Date.now()
    },
    {
      name: 'notes.md',
      path: '/Users/dev/project/notes.md',
      kind: 'markdown',
      ext: 'md',
      size: 64,
      modified_ms: Date.now() - 1000
    }
  ];
  window.__mockFileContents = {
    '/Users/dev/project/dist/ModelCat-Preview-arm64.dmg': {
      path: '/Users/dev/project/dist/ModelCat-Preview-arm64.dmg',
      name: 'ModelCat-Preview-arm64.dmg',
      kind: 'binary',
      size: 4096,
      truncated: false,
      content: null
    },
    '/Users/dev/project/notes.md': {
      path: '/Users/dev/project/notes.md',
      name: 'notes.md',
      kind: 'markdown',
      size: 64,
      truncated: false,
      content: '# Release Notes\\n\\nReady to download.'
    }
  };
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.hasAttribute('download')) {
      window.__downloadAnchorClicks.push({
        download: this.getAttribute('download') || '',
        href: this.getAttribute('href') || ''
      });
      return;
    }
    return origAnchorClick.call(this);
  };
  class MockWebSocket extends EventTarget {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor() {
      super();
      this.readyState = MockWebSocket.CONNECTING;
      queueMicrotask(() => {
        this.readyState = MockWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }
    send() {}
    close() { this.readyState = MockWebSocket.CLOSED; }
  }
  window.WebSocket = MockWebSocket;
</script>
<script src="/vendor/xterm/xterm.js"></script>
<script src="/vendor/xterm/addon-fit.js"></script>
<script src="/vendor/xterm/addon-unicode11.js"></script>
<script src="/vendor/xterm/addon-search.js"></script>
<script src="/terminal.js"></script>
<script>
  const session = {
    id: 'sess-dl-1',
    title: 'zsh',
    kind: 'shell',
    cwd: '/Users/dev/project',
    status: 'running',
    cols: 120,
    rows: 36,
    created_at: Date.now()
  };
  async function api(url, body, _signal, readResponse) {
    const method = body ? 'POST' : 'GET';
    window.__apiCalls.push({ method, url });
    const parsed = new URL(url, location.origin);
    if (parsed.pathname === '/api/terminal/sessions') {
      return { sessions: [session] };
    }
    if (parsed.pathname === '/api/terminal/files') {
      return {
        dir: '/Users/dev/project',
        parent: '/Users/dev',
        entries: window.__mockFilesDir
      };
    }
    if (parsed.pathname === '/api/terminal/file-content') {
      const p = parsed.searchParams.get('path') || '';
      const entry = window.__mockFileContents[p];
      if (!entry) throw new Error('文件不存在');
      if (readResponse) {
        const res = new Response(JSON.stringify(entry), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
        return readResponse(res);
      }
      return entry;
    }
    if (parsed.pathname === '/api/terminal/files/download') {
      const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x11, 0x22]);
      const res = new Response(bytes, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream' }
      });
      return readResponse ? readResponse(res) : res.blob();
    }
    if (parsed.pathname.endsWith('/ticket')) {
      return { ticket: 'mock-ticket' };
    }
    return {};
  }
  api.put = async () => ({});
  api.delete = async () => ({});

  document.getElementById('terminal-workspace').hidden = false;
  window.modelcatTerminal.configure(api, () => {}, { isRemote: false });
  window.modelcatTerminal.onShow();
  window.modelcatTerminal.attachSession(session);
  void window.modelcatTerminal.sync(false);
</script>
</body>
</html>`;
}

function buildParentWrapperHtml(guestSrc: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<iframe id="guest" src="${guestSrc}"></iframe>
<script>
  window.__parentMessages = [];
  const iframe = document.getElementById('guest');
  window.addEventListener('message', (event) => {
    if (event.source !== iframe.contentWindow) return;
    window.__parentMessages.push(event.data);
  });
  window.__sendToGuest = (msg) => {
    iframe.contentWindow.postMessage(msg, '*');
  };
</script>
</body>
</html>`;
}

function createHarnessServer(): http.Server {
  return http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const parsed = new URL(rawUrl, 'http://127.0.0.1');
    const pathname = parsed.pathname;

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/harness-parent.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buildParentWrapperHtml('/harness-guest-desktop.html?desktop=1&embedded=1'));
      return;
    }
    if (pathname === '/harness-guest-desktop.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buildPreviewGuestHtml(true));
      return;
    }
    if (pathname === '/harness-guest-browser.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buildPreviewGuestHtml(false));
      return;
    }
    if (pathname === '/mock-guest-shell' || pathname === '/mock-guest-shell/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body><script>
        window.__guestReceived = [];
        window.addEventListener('message', (ev) => { window.__guestReceived.push(ev.data); });
        window.parent.postMessage({ type: 'workspace-ready', page: 'terminal' }, '*');
      </script></body></html>`);
      return;
    }

    const relPath = pathname === '/' ? 'vm.html' : pathname.replace(/^\/+/, '');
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

describe('terminal preview one-click download & desktop download-dir setting (Playwright)', () => {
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
    server = createHarnessServer();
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

  it('desktop guest preview drawer downloads binary & markdown files with double-click guard, inline status, Finder reveal, and error banner', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => {
          const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
          return Boolean(iframe?.contentDocument?.getElementById('term-files-btn'));
        },
        undefined,
        { timeout: 8000, polling: 20 },
      );

      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest-desktop.html'));
      assert.ok(guestFrame, 'desktop guest iframe must be present');

      // Open preview drawer -> Workspace tab -> open binary .dmg file
      await guestFrame.click('#term-files-btn');
      await guestFrame.click('#term-preview-tab-workspace');
      await guestFrame.waitForFunction(
        () => {
          const rows = document.querySelectorAll('.term-preview-row');
          return rows.length >= 2;
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      await guestFrame.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.term-preview-row'));
        const dmgRow = rows.find((r) => r.textContent?.includes('ModelCat-Preview-arm64.dmg'));
        dmgRow?.click();
      });

      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector('.term-preview-binary-card')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const beforeClick = await guestFrame.evaluate(() => {
        const headerBtn = document.getElementById('term-preview-download') as HTMLButtonElement | null;
        const cardBtn = document.querySelector<HTMLButtonElement>('[data-preview-action="download"]');
        return {
          headerText: headerBtn?.textContent?.trim(),
          headerDisabled: headerBtn?.disabled,
          cardText: cardBtn?.textContent?.trim(),
          cardDisabled: cardBtn?.disabled,
        };
      });
      assert.equal(beforeClick.headerText, '下载');
      assert.equal(beforeClick.headerDisabled, false);
      assert.equal(beforeClick.cardText, '下载到本地');
      assert.equal(beforeClick.cardDisabled, false);

      // Click binary card download button and attempt immediate double-click
      await guestFrame.click('[data-preview-action="download"]');
      await guestFrame.evaluate(() => {
        (document.getElementById('term-preview-download') as HTMLButtonElement | null)?.click();
      });

      await page.waitForFunction(
        () => {
          const w = window as unknown as ParentHarnessWindow;
          return (w.__parentMessages || []).some((m) => m?.type === 'download-terminal-file');
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const inFlight = await guestFrame.evaluate(() => {
        const headerBtn = document.getElementById('term-preview-download') as HTMLButtonElement | null;
        const cardBtn = document.querySelector<HTMLButtonElement>('[data-preview-action="download"]');
        return {
          headerText: headerBtn?.textContent?.trim(),
          headerDisabled: headerBtn?.disabled,
          cardText: cardBtn?.textContent?.trim(),
          cardDisabled: cardBtn?.disabled,
        };
      });
      assert.equal(inFlight.headerText, '下载中…');
      assert.equal(inFlight.headerDisabled, true);
      assert.equal(inFlight.cardText, '下载中…');
      assert.equal(inFlight.cardDisabled, true);

      const dlMessages = await page.evaluate(() => {
        const w = window as unknown as ParentHarnessWindow;
        return (w.__parentMessages || []).filter((m) => m?.type === 'download-terminal-file');
      });
      assert.equal(dlMessages.length, 1, 'double-click while downloading must not fire duplicate download');
      const req1 = dlMessages[0]!;
      assert.equal(req1.path, '/Users/dev/project/dist/ModelCat-Preview-arm64.dmg');
      assert.equal(req1.suggestedName, 'ModelCat-Preview-arm64.dmg');

      // Simulate host completing silent direct download with conflict-free auto-numbered name
      await page.evaluate((requestId: string) => {
        const w = window as unknown as ParentHarnessWindow;
        w.__sendToGuest?.({
          type: 'download-terminal-file-result',
          requestId,
          ok: true,
          savedPath: '/Users/dev/Downloads/ModelCat-Preview-arm64 (1).dmg',
          fileName: 'ModelCat-Preview-arm64 (1).dmg',
          bytesWritten: 4096,
        });
      }, String(req1.requestId));

      await guestFrame.waitForFunction(
        () => {
          const bar = document.getElementById('term-preview-download-status');
          return Boolean(bar && !bar.hidden && bar.textContent?.includes('已下载到'));
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const afterSuccess = await guestFrame.evaluate(() => {
        const bar = document.getElementById('term-preview-download-status');
        const headerBtn = document.getElementById('term-preview-download') as HTMLButtonElement | null;
        const revealBtn = document.querySelector<HTMLButtonElement>('[data-preview-action="reveal-in-finder"]');
        return {
          tone: bar?.dataset.tone,
          text: bar?.querySelector('.term-preview-download-status-text')?.textContent?.trim(),
          headerText: headerBtn?.textContent?.trim(),
          headerDisabled: headerBtn?.disabled,
          revealText: revealBtn?.textContent?.trim(),
        };
      });
      assert.equal(afterSuccess.tone, 'ok');
      assert.equal(afterSuccess.text, '已下载到 ModelCat-Preview-arm64 (1).dmg');
      assert.equal(afterSuccess.headerText, '下载');
      assert.equal(afterSuccess.headerDisabled, false);
      assert.equal(afterSuccess.revealText, '在访达中显示');

      // Click "在访达中显示" -> posts reveal-local-file
      await guestFrame.click('[data-preview-action="reveal-in-finder"]');
      await page.waitForFunction(
        () => {
          const w = window as unknown as ParentHarnessWindow;
          return (w.__parentMessages || []).some((m) => m?.type === 'reveal-local-file');
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
      const revealMsg = await page.evaluate(() => {
        const w = window as unknown as ParentHarnessWindow;
        return (w.__parentMessages || []).find((m) => m?.type === 'reveal-local-file');
      });
      assert.equal(revealMsg?.path, '/Users/dev/Downloads/ModelCat-Preview-arm64 (1).dmg');

      // Switch to markdown preview -> verify header Download works & shows inline error cleanly
      await guestFrame.click('#term-preview-back');
      await guestFrame.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.term-preview-row'));
        const mdRow = rows.find((r) => r.textContent?.includes('notes.md'));
        mdRow?.click();
      });
      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector('.term-preview-markdown')),
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('#term-preview-download');

      await page.waitForFunction(
        () => {
          const w = window as unknown as ParentHarnessWindow;
          return (w.__parentMessages || []).filter((m) => m?.type === 'download-terminal-file').length === 2;
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );
      const req2 = await page.evaluate(() => {
        const w = window as unknown as ParentHarnessWindow;
        return (w.__parentMessages || []).filter((m) => m?.type === 'download-terminal-file')[1];
      });
      assert.equal(req2?.path, '/Users/dev/project/notes.md');

      await page.evaluate((requestId: string) => {
        const w = window as unknown as ParentHarnessWindow;
        w.__sendToGuest?.({
          type: 'download-terminal-file-result',
          requestId,
          ok: false,
          error: '磁盘空间不足',
        });
      }, String(req2?.requestId));

      await guestFrame.waitForFunction(
        () => {
          const bar = document.getElementById('term-preview-download-status');
          return Boolean(bar && !bar.hidden && bar.dataset.tone === 'error');
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const errState = await guestFrame.evaluate(() => {
        const w = window as unknown as PreviewTestGuestWindow;
        const bar = document.getElementById('term-preview-download-status');
        return {
          text: bar?.querySelector('.term-preview-download-status-text')?.textContent?.trim(),
          alertCalls: w.__alertCalls || 0,
        };
      });
      assert.equal(errState.text, '下载失败：磁盘空间不足');
      assert.equal(errState.alertCalls, 0, 'must never call window.alert()');
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('standalone browser preview downloads directly via /api/terminal/files/download with blob anchor', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-guest-browser.html`, { waitUntil: 'load' });
      await page.click('#term-files-btn');
      await page.click('#term-preview-tab-workspace');
      await page.waitForFunction(
        () => document.querySelectorAll('.term-preview-row').length >= 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll<HTMLButtonElement>('.term-preview-row'));
        rows.find((r) => r.textContent?.includes('ModelCat-Preview-arm64.dmg'))?.click();
      });
      await page.waitForFunction(
        () => Boolean(document.querySelector('.term-preview-binary-card')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      await page.click('[data-preview-action="download"]');
      await page.waitForFunction(
        () => {
          const w = window as unknown as PreviewTestGuestWindow;
          return (w.__downloadAnchorClicks || []).length === 1;
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const browserResult = await page.evaluate(() => {
        const w = window as unknown as PreviewTestGuestWindow;
        const bar = document.getElementById('term-preview-download-status');
        return {
          anchors: w.__downloadAnchorClicks || [],
          downloadApiCalls: (w.__apiCalls || []).filter((c) => c.url.startsWith('/api/terminal/files/download')),
          statusText: bar?.querySelector('.term-preview-download-status-text')?.textContent?.trim(),
          hasRevealBtn: Boolean(bar?.querySelector('[data-preview-action="reveal-in-finder"]')),
        };
      });
      assert.equal(browserResult.downloadApiCalls.length, 1);
      assert.equal(browserResult.anchors[0]?.download, 'ModelCat-Preview-arm64.dmg');
      assert.ok(browserResult.anchors[0]?.href.startsWith('blob:'));
      assert.equal(browserResult.statusText, '已下载到 ModelCat-Preview-arm64.dmg');
      assert.equal(browserResult.hasRevealBtn, false, 'standalone browser must not show Finder reveal button');
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('desktop Settings -> 通用「下载目录」displays default path, chooses custom dir, handles cancel, resets, and bridges guest downloads in Light & Dark themes', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    for (const theme of ['light', 'dark'] as const) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      const consoleErrors: string[] = [];
      const pageErrors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

      try {
        await page.addInitScript(
          (cfg: { origin: string; theme: 'light' | 'dark' }) => {
            if (window.self !== window.top) return;
            const state = {
              downloadDir: {
                path: '/Users/dev/Downloads',
                displayPath: '~/Downloads',
                isDefault: true,
                defaultPath: '/Users/dev/Downloads',
              },
              choosePlan: [
                {
                  path: '/Volumes/Lexar SSD/Downloads',
                  displayPath: '/Volumes/Lexar SSD/Downloads',
                  isDefault: false,
                  defaultPath: '/Users/dev/Downloads',
                },
                null,
              ] as Array<Record<string, unknown> | null>,
              chooseCalls: 0,
              resetCalls: 0,
              downloadCalls: [] as Array<Record<string, unknown>>,
              revealCalls: [] as string[],
            };
            (window as unknown as Record<string, unknown>).__DOWNLOAD_MOCK__ = state;
            (window as unknown as Record<string, unknown>).__TAURI__ = {
              event: { listen: async () => () => {} },
              core: {
                invoke: async (cmd: string, args?: Record<string, unknown>) => {
                  switch (cmd) {
                    case 'desktop_appearance':
                      return cfg.theme;
                    case 'desktop_menu_bar':
                      return { enabled: true, supported: true };
                    case 'desktop_update_menu_bar_status':
                      return null;
                    case 'host_native_terminal_supported':
                      return false;
                    case 'host_download_dir_get':
                      return state.downloadDir;
                    case 'host_download_dir_choose': {
                      state.chooseCalls += 1;
                      const next = state.choosePlan.shift() ?? null;
                      if (next) {
                        state.downloadDir = next as typeof state.downloadDir;
                      }
                      return next;
                    }
                    case 'host_download_dir_reset': {
                      state.resetCalls += 1;
                      state.downloadDir = {
                        path: '/Users/dev/Downloads',
                        displayPath: '~/Downloads',
                        isDefault: true,
                        defaultPath: '/Users/dev/Downloads',
                      };
                      return state.downloadDir;
                    }
                    case 'host_download_terminal_file': {
                      state.downloadCalls.push(args || {});
                      return {
                        savedPath: `${state.downloadDir.path}/build (1).tar.gz`,
                        fileName: 'build (1).tar.gz',
                        bytesWritten: 12345,
                      };
                    }
                    case 'host_reveal_in_finder': {
                      state.revealCalls.push(String(args?.path ?? ''));
                      return null;
                    }
                    case 'host_target_get':
                    case 'host_start_local':
                      return {
                        mode: 'local_host',
                        active_url: `${cfg.origin}/mock-guest-shell/`,
                        token: 'test-token',
                        bind: '127.0.0.1:19701',
                        healthy: true,
                      };
                    case 'ssh_hosts_list':
                      return {
                        hosts: [],
                        active_host_id: null,
                        active_origin: null,
                        connected: false,
                        error: null,
                        ssh_aliases: [],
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
                    case 'host_external_editor_get':
                      return {
                        editorId: 'system',
                        editorLabel: '系统默认应用',
                        customApp: null,
                        availableEditors: [
                          { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
                        ],
                      };
                    default:
                      throw new Error(`Unexpected Tauri invoke in download-dir test: ${cmd}`);
                  }
                },
              },
            };
          },
          { origin, theme },
        );

        await page.goto(`${origin}/vm.html?page=settings`, { waitUntil: 'load' });
        await page.waitForFunction(
          () => {
            const tab = document.getElementById('settings-tab-general');
            const panel = document.getElementById('settings');
            return Boolean(tab && panel && !panel.hidden);
          },
          undefined,
          { timeout: 6000, polling: 20 },
        );
        await page.click('#settings-tab-general');
        await page.waitForFunction(
          () => {
            const choose = document.getElementById('download-dir-choose') as HTMLButtonElement | null;
            return Boolean(choose && !choose.disabled);
          },
          undefined,
          { timeout: 6000, polling: 20 },
        );

        const initial = await page.evaluate(() => {
          const panel = document.getElementById('host-downloads-panel');
          const pathEl = document.getElementById('download-dir-path');
          const choose = document.getElementById('download-dir-choose') as HTMLButtonElement | null;
          const reset = document.getElementById('download-dir-reset') as HTMLButtonElement | null;
          const err = document.getElementById('download-dir-error');
          return {
            theme: document.documentElement.dataset.theme,
            pathText: pathEl?.textContent?.trim(),
            pathTitle: pathEl?.title,
            chooseDisabled: choose?.disabled,
            resetHidden: reset?.hidden,
            errHidden: err?.hidden,
            overflowX: panel ? panel.scrollWidth > panel.clientWidth + 1 : false,
          };
        });
        assert.equal(initial.theme, theme);
        assert.equal(initial.pathText, '~/Downloads');
        assert.equal(initial.pathTitle, '/Users/dev/Downloads');
        assert.equal(initial.chooseDisabled, false);
        assert.equal(initial.resetHidden, true, '恢复默认 must be hidden when already default');
        assert.equal(initial.errHidden, true);
        assert.equal(initial.overflowX, false, `downloads panel must not overflow horizontally in ${theme} theme`);

        // Click 更改 -> switches to custom directory & reveals 恢复默认
        await page.click('#download-dir-choose');
        await page.waitForFunction(
          () => document.getElementById('download-dir-path')?.textContent?.trim() === '/Volumes/Lexar SSD/Downloads',
          undefined,
          { timeout: 5000, polling: 20 },
        );
        const afterChoose = await page.evaluate(() => {
          const reset = document.getElementById('download-dir-reset') as HTMLButtonElement | null;
          return {
            resetHidden: reset?.hidden,
            resetDisabled: reset?.disabled,
          };
        });
        assert.equal(afterChoose.resetHidden, false);
        assert.equal(afterChoose.resetDisabled, false);

        // Click 更改 and cancel -> stays on custom directory with no error
        await page.click('#download-dir-choose');
        await page.waitForFunction(
          () => {
            const choose = document.getElementById('download-dir-choose') as HTMLButtonElement | null;
            const mock = (window as unknown as { __DOWNLOAD_MOCK__?: { chooseCalls: number } }).__DOWNLOAD_MOCK__;
            return Boolean(choose && !choose.disabled && mock && mock.chooseCalls === 2);
          },
          undefined,
          { timeout: 5000, polling: 20 },
        );
        const afterCancel = await page.evaluate(() => ({
          pathText: document.getElementById('download-dir-path')?.textContent?.trim(),
          errHidden: document.getElementById('download-dir-error')?.hidden,
        }));
        assert.equal(afterCancel.pathText, '/Volumes/Lexar SSD/Downloads');
        assert.equal(afterCancel.errHidden, true);

        // Click 恢复默认 -> restores ~/Downloads & hides 恢复默认
        await page.click('#download-dir-reset');
        await page.waitForFunction(
          () => document.getElementById('download-dir-path')?.textContent?.trim() === '~/Downloads',
          undefined,
          { timeout: 5000, polling: 20 },
        );
        const afterReset = await page.evaluate(() => ({
          resetHidden: (document.getElementById('download-dir-reset') as HTMLButtonElement | null)?.hidden,
        }));
        assert.equal(afterReset.resetHidden, true);

        assert.deepEqual(consoleErrors, [], `unexpected console errors in ${theme} theme`);
        assert.deepEqual(pageErrors, [], `unexpected page errors in ${theme} theme`);
      } finally {
        await context.close();
      }
    }
  });

  it('desktop host guest-bridge routes download-terminal-file and reveal-local-file to Tauri commands and replies with result', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.addInitScript(
        (cfg: { origin: string }) => {
          if (window.self !== window.top) return;
          const state = {
            downloadCalls: [] as Array<Record<string, unknown>>,
            revealCalls: [] as string[],
          };
          (window as unknown as Record<string, unknown>).__BRIDGE_DL_MOCK__ = state;
          (window as unknown as Record<string, unknown>).__TAURI__ = {
            event: { listen: async () => () => {} },
            core: {
              invoke: async (cmd: string, args?: Record<string, unknown>) => {
                switch (cmd) {
                  case 'desktop_appearance':
                    return 'dark';
                  case 'desktop_menu_bar':
                    return { enabled: true, supported: true };
                  case 'desktop_update_menu_bar_status':
                    return null;
                  case 'host_native_terminal_supported':
                    return false;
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
                  case 'host_download_terminal_file':
                    state.downloadCalls.push(args || {});
                    return {
                      savedPath: '/Users/dev/Downloads/build (1).tar.gz',
                      fileName: 'build (1).tar.gz',
                      bytesWritten: 12345,
                    };
                  case 'host_reveal_in_finder':
                    state.revealCalls.push(String(args?.path ?? ''));
                    return null;
                  case 'host_target_get':
                  case 'host_start_local':
                    return {
                      mode: 'local_host',
                      active_url: `${cfg.origin}/mock-guest-shell/`,
                      token: 'test-token',
                      bind: '127.0.0.1:19701',
                      healthy: true,
                    };
                  case 'ssh_hosts_list':
                    return {
                      hosts: [],
                      active_host_id: null,
                      active_origin: null,
                      connected: false,
                      error: null,
                      ssh_aliases: [],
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
                  default:
                    throw new Error(`Unexpected Tauri invoke in bridge download test: ${cmd}`);
                }
              },
            },
          };
        },
        { origin },
      );

      await page.goto(`${origin}/vm.html?page=terminal`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => document.body.hasAttribute('data-guest-visible'),
        undefined,
        { timeout: 8000, polling: 20 },
      );

      const guestFrame = page.frames().find((f) => f.url().includes('/mock-guest-shell/'));
      assert.ok(guestFrame, 'mock guest iframe must load inside vm.html');

      await guestFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'download-terminal-file',
            requestId: 'req-bridge-1',
            path: '/home/ubuntu/build.tar.gz',
            cwd: '/home/ubuntu',
            suggestedName: 'build.tar.gz',
          },
          '*',
        );
      });

      await guestFrame.waitForFunction(
        () => {
          const received = (window as unknown as { __guestReceived?: Array<Record<string, unknown>> }).__guestReceived || [];
          return received.some((m) => m?.type === 'download-terminal-file-result' && m?.requestId === 'req-bridge-1');
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const reply = await guestFrame.evaluate(() => {
        const received = (window as unknown as { __guestReceived?: Array<Record<string, unknown>> }).__guestReceived || [];
        return received.find((m) => m?.type === 'download-terminal-file-result' && m?.requestId === 'req-bridge-1');
      });
      assert.equal(reply?.ok, true);
      assert.equal(reply?.savedPath, '/Users/dev/Downloads/build (1).tar.gz');
      assert.equal(reply?.fileName, 'build (1).tar.gz');
      assert.equal(reply?.bytesWritten, 12345);

      await guestFrame.evaluate(() => {
        window.parent.postMessage(
          { type: 'reveal-local-file', path: '/Users/dev/Downloads/build (1).tar.gz' },
          '*',
        );
      });

      await page.waitForFunction(
        () => {
          const mock = (window as unknown as { __BRIDGE_DL_MOCK__?: { revealCalls: string[] } }).__BRIDGE_DL_MOCK__;
          return Boolean(mock && mock.revealCalls.length === 1);
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const mockCalls = await page.evaluate(() => {
        return (window as unknown as {
          __BRIDGE_DL_MOCK__?: { downloadCalls: Array<Record<string, unknown>>; revealCalls: string[] };
        }).__BRIDGE_DL_MOCK__;
      });
      assert.equal(mockCalls?.downloadCalls.length, 1);
      assert.equal(mockCalls?.downloadCalls[0]?.path, '/home/ubuntu/build.tar.gz');
      assert.equal(mockCalls?.downloadCalls[0]?.cwd, '/home/ubuntu');
      assert.equal(mockCalls?.downloadCalls[0]?.suggestedName, 'build.tar.gz');
      assert.deepEqual(mockCalls?.revealCalls, ['/Users/dev/Downloads/build (1).tar.gz']);
      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
});
