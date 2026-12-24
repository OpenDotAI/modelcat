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

interface PlaywrightKeyboard {
  press(key: string): Promise<void>;
}

interface PlaywrightFrame {
  url(): string;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  keyboard: PlaywrightKeyboard;
  addInitScript<A>(fn: (arg: A) => void, arg?: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  selectOption(selector: string, value: string, options?: { timeout?: number }): Promise<string[]>;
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

const SAMPLE_FILES: Record<
  string,
  { path: string; name: string; kind: 'text' | 'markdown'; size: number; truncated: boolean; content: string }
> = {
  '/Users/dev/project/main.go': {
    path: '/Users/dev/project/main.go',
    name: 'main.go',
    kind: 'text',
    size: 260,
    truncated: false,
    content: [
      'package main',
      '',
      'import "fmt"',
      '',
      '// Alpha beta alpha comment',
      'func main() {',
      '\tmsg := "hello Alpha"',
      '\tfmt.Println(msg, 42)',
      '}',
    ].join('\n'),
  },
  '/Users/dev/project/app.ts': {
    path: '/Users/dev/project/app.ts',
    name: 'app.ts',
    kind: 'text',
    size: 240,
    truncated: false,
    content: [
      '/* multi-line',
      '   block comment */',
      'export interface Config { host: string; port: number }',
      'export function connect(cfg: Config): boolean {',
      '  const url = `https://${cfg.host}:${cfg.port}`;',
      '  return Boolean(url);',
      '}',
    ].join('\n'),
  },
  '/Users/dev/project/lib.rs': {
    path: '/Users/dev/project/lib.rs',
    name: 'lib.rs',
    kind: 'text',
    size: 220,
    truncated: false,
    content: [
      '#[derive(Debug)]',
      'pub struct Node<\'a> {',
      '    pub name: &\'a str,',
      '}',
      'pub fn greet(n: &Node) -> String {',
      '    format!("hi {}", n.name)',
      '}',
    ].join('\n'),
  },
  '/Users/dev/project/train.py': {
    path: '/Users/dev/project/train.py',
    name: 'train.py',
    kind: 'text',
    size: 200,
    truncated: false,
    content: [
      '@dataclass',
      'class Runner:',
      '    """Multi-line',
      '    docstring"""',
      '    def run(self, steps: int = 10):',
      '        return steps * 2',
    ].join('\n'),
  },
  '/Users/dev/project/config.yaml': {
    path: '/Users/dev/project/config.yaml',
    name: 'config.yaml',
    kind: 'text',
    size: 160,
    truncated: false,
    content: [
      '# Service configuration',
      'service:',
      '  name: "modelcat"',
      '  enabled: true',
      '  replicas: 3',
    ].join('\n'),
  },
  '/Users/dev/project/fix.diff': {
    path: '/Users/dev/project/fix.diff',
    name: 'fix.diff',
    kind: 'text',
    size: 210,
    truncated: false,
    content: [
      'diff --git a/main.go b/main.go',
      '--- a/main.go',
      '+++ b/main.go',
      '@@ -1,3 +1,3 @@',
      '-oldLine()',
      '+newLine()',
      ' unchanged()',
    ].join('\n'),
  },
  '/Users/dev/project/data.json': {
    path: '/Users/dev/project/data.json',
    name: 'data.json',
    kind: 'text',
    size: 320,
    truncated: false,
    content: JSON.stringify(
      {
        service: 'modelcat',
        port: 19701,
        hosts: [
          { id: 'local', connected: true },
          { id: 'macmini', connected: true },
        ],
      },
      null,
      2,
    ),
  },
  '/Users/dev/project/README.md': {
    path: '/Users/dev/project/README.md',
    name: 'README.md',
    kind: 'markdown',
    size: 560,
    truncated: false,
    content: [
      '# ModelCat Preview',
      '',
      '| 字段 | 类型 | 说明 |',
      '| :--- | :---: | ---: |',
      '| `hostId` | **string** | 128 |',
      '| `port` | number | 19701 |',
      '',
      '| ColumnA | ColumnB | ColumnC | ColumnD | ColumnE | ColumnF |',
      '| --- | --- | --- | --- | --- | --- |',
      '| very-long-cell-value-alpha-001 | very-long-cell-value-beta-002 | very-long-cell-value-gamma-003 | very-long-cell-value-delta-004 | very-long-cell-value-epsilon-005 | very-long-cell-value-zeta-006 |',
      '',
      '```rust',
      'fn main() {',
      '    println!("ready");',
      '}',
      '```',
      '',
      '``` go',
      'func run() string {',
      '    return "ok"',
      '}',
      '```',
      '',
      '~~~c#',
      'public class App { string name = "cat"; }',
      '~~~',
    ].join('\n'),
  },
};

function buildPreviewGuestHtml(theme: 'light' | 'dark'): string {
  const terminalMarkup = extractRealTerminalMarkup();
  const dirEntries = Object.values(SAMPLE_FILES).map((f) => ({
    name: f.name,
    path: f.path,
    kind: f.kind,
    ext: f.name.split('.').pop() || '',
    size: f.size,
    modified_ms: Date.now(),
  }));
  return `<!doctype html>
<html lang="zh-CN" data-theme="${theme}">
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
<body class="workspace embedded" data-active-page="terminal">
<main class="workspace-main">
  <div id="app">
    ${terminalMarkup}
  </div>
</main>
<script>
  window.__toasts = [];
  window.__alertCalls = 0;
  window.alert = () => { window.__alertCalls += 1; };
  window.__mockFilesDir = ${JSON.stringify(dirEntries)};
  window.__mockFileContents = ${JSON.stringify(SAMPLE_FILES)};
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
    id: 'sess-enh-1',
    title: 'zsh',
    kind: 'shell',
    cwd: '/Users/dev/project',
    status: 'running',
    cols: 120,
    rows: 36,
    created_at: Date.now()
  };
  async function api(url, _body, _signal, readResponse) {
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
    if (parsed.pathname.endsWith('/ticket')) {
      return { ticket: 'mock-ticket' };
    }
    return {};
  }
  api.put = async () => ({});
  api.delete = async () => ({});

  document.getElementById('terminal-workspace').hidden = false;
  window.modelcatTerminal.configure(
    api,
    (msg, tone) => { window.__toasts.push({ msg: String(msg), tone: tone || 'info' }); },
    { isRemote: false }
  );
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
      const theme = parsed.searchParams.get('theme') === 'light' ? 'light' : 'dark';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buildParentWrapperHtml(`/harness-guest.html?desktop=1&embedded=1&theme=${theme}`));
      return;
    }
    if (pathname === '/harness-guest.html') {
      const theme = parsed.searchParams.get('theme') === 'light' ? 'light' : 'dark';
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(buildPreviewGuestHtml(theme));
      return;
    }
    if (pathname === '/mock-guest-shell/' || pathname === '/mock-guest-shell') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(`<!doctype html><html><body><script>
        window.__guestReceived = [];
        window.addEventListener('message', (ev) => {
          window.__guestReceived.push(ev.data);
        });
        window.parent.postMessage({ type: 'workspace-ready', page: 'terminal' }, '*');
      </script></body></html>`);
      return;
    }

    const rel = pathname.replace(/^\/+/, '');
    const filePath = path.resolve(WEB_DIR, rel);
    if (!filePath.startsWith(WEB_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

async function openWorkspaceFileInGuest(guestFrame: PlaywrightFrame, fileName: string): Promise<void> {
  const drawerOpen = await guestFrame.evaluate(
    () => document.getElementById('term-preview-drawer')?.dataset.open === 'true',
  );
  if (!drawerOpen) {
    await guestFrame.click('#term-files-btn');
    await guestFrame.waitForFunction(
      () => document.getElementById('term-preview-drawer')?.dataset.open === 'true',
      undefined,
      { timeout: 5000, polling: 20 },
    );
  }
  const inDetail = await guestFrame.evaluate(
    () => !document.getElementById('term-preview-detail')?.hidden,
  );
  if (inDetail) {
    await guestFrame.click('#term-preview-back');
    await guestFrame.waitForFunction(
      () => !document.getElementById('term-preview-browser')?.hidden,
      undefined,
      { timeout: 5000, polling: 20 },
    );
  }
  await guestFrame.click('#term-preview-tab-workspace');
  await guestFrame.waitForFunction(
    (name: string) =>
      Array.from(document.querySelectorAll('#term-preview-list .term-preview-row-name')).some(
        (el) => el.textContent?.trim() === name,
      ),
    fileName,
    { timeout: 5000, polling: 20 },
  );
  await guestFrame.evaluate((name: string) => {
    const row = Array.from(document.querySelectorAll('#term-preview-list .term-preview-row')).find(
      (el) => el.querySelector('.term-preview-row-name')?.textContent?.trim() === name,
    ) as HTMLElement | undefined;
    row?.click();
  }, fileName);
  await guestFrame.waitForFunction(
    (name: string) =>
      !document.getElementById('term-preview-detail')?.hidden &&
      document.getElementById('term-preview-filename')?.textContent?.trim() === name,
    fileName,
    { timeout: 5000, polling: 20 },
  );
}

describe('Terminal Preview Enhancements E2E (Syntax Highlighting, Find, Fullscreen, External Editor)', () => {
  const resolved = resolvePlaywrightBrowserType();
  let server: http.Server | null = null;
  let origin = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    server = createHarnessServer();
    const port = await listenServer(server);
    origin = `http://127.0.0.1:${port}`;
    if (resolved.browserType) {
      browser = await resolved.browserType.launch({ headless: true });
    }
  });

  after(async () => {
    if (browser) await browser.close();
    await closeServer(server);
  });

  it('renders syntax highlighting and non-selectable line numbers across Go/TS/Rust/Python/YAML/Diff/Markdown', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html?theme=dark`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')), undefined, {
        timeout: 6000,
        polling: 20,
      });

      const expectations: Array<{ file: string; lang: string; tokens: string[]; minLines: number }> = [
        { file: 'main.go', lang: 'go', tokens: ['tok-kw', 'tok-str', 'tok-cmt', 'tok-fn', 'tok-num'], minLines: 9 },
        { file: 'app.ts', lang: 'typescript', tokens: ['tok-cmt', 'tok-kw', 'tok-type', 'tok-fn', 'tok-str'], minLines: 7 },
        { file: 'lib.rs', lang: 'rust', tokens: ['tok-meta', 'tok-kw', 'tok-type', 'tok-fn', 'tok-str'], minLines: 7 },
        { file: 'train.py', lang: 'python', tokens: ['tok-meta', 'tok-kw', 'tok-str', 'tok-fn', 'tok-num'], minLines: 6 },
        { file: 'config.yaml', lang: 'yaml', tokens: ['tok-cmt', 'tok-prop', 'tok-str', 'tok-kw', 'tok-num'], minLines: 5 },
        { file: 'fix.diff', lang: 'diff', tokens: ['tok-diff-hdr', 'tok-diff-add', 'tok-diff-del'], minLines: 7 },
      ];

      for (const spec of expectations) {
        await openWorkspaceFileInGuest(guestFrame, spec.file);
        const info: {
          lang: string;
          wrap: string;
          lineCount: number;
          lnCount: number;
          firstLnText: string;
          userSelect: string;
          foundTokens: string[];
        } = await guestFrame.evaluate((expectedTokens: string[]) => {
          const viewer = document.querySelector<HTMLElement>('#term-preview-content .term-code-viewer');
          const lines = document.querySelectorAll('#term-preview-content .term-code-line');
          const lns = document.querySelectorAll('#term-preview-content .term-code-ln');
          const firstLn = lns[0] as HTMLElement | undefined;
          const lnStyle = firstLn ? getComputedStyle(firstLn) : null;
          const userSelect = lnStyle?.userSelect || lnStyle?.webkitUserSelect || '';
          const foundTokens = expectedTokens.filter((cls) => Boolean(viewer?.querySelector(`.${cls}`)));
          return {
            lang: viewer?.dataset.lang || '',
            wrap: viewer?.dataset.wrap || '',
            lineCount: lines.length,
            lnCount: lns.length,
            firstLnText: firstLn?.textContent || '',
            userSelect,
            foundTokens,
          };
        }, spec.tokens);

        assert.equal(info.lang, spec.lang, `expected language ${spec.lang} for ${spec.file}`);
        assert.equal(info.lineCount, spec.minLines, `expected ${spec.minLines} lines for ${spec.file}`);
        assert.equal(info.lnCount, spec.minLines);
        assert.equal(info.firstLnText, '1');
        assert.equal(info.userSelect, 'none', `line numbers must have user-select: none for ${spec.file}`);
        assert.deepEqual(info.foundTokens, spec.tokens, `missing syntax tokens in ${spec.file}`);
      }

      // Verify Markdown fenced code block also receives syntax highlighting
      await openWorkspaceFileInGuest(guestFrame, 'README.md');
      const mdCodeTokens = await guestFrame.evaluate(() => ({
        hasKw: Boolean(document.querySelector('#term-preview-content .term-md-pre .tok-kw')),
        hasStr: Boolean(document.querySelector('#term-preview-content .term-md-pre .tok-str')),
      }));
      assert.equal(mdCodeTokens.hasKw, true, 'Markdown fenced Rust block should highlight keywords');
      assert.equal(mdCodeTokens.hasStr, true, 'Markdown fenced Rust block should highlight strings');
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('supports in-file find via button and Cmd/Ctrl+F, cross-token match, case toggle, navigation, and clean Esc teardown', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html?theme=light`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')), undefined, {
        timeout: 6000,
        polling: 20,
      });

      await openWorkspaceFileInGuest(guestFrame, 'main.go');
      const initialTokenCount = await guestFrame.evaluate(
        () => document.querySelectorAll('#term-preview-content .term-code-viewer [class^="tok-"]').length,
      );
      assert.ok(initialTokenCount >= 6);

      // 1) Open find via toolbar button
      await guestFrame.click('#term-preview-mode-actions button[data-preview-action="find"]');
      await guestFrame.waitForFunction(
        () => {
          const bar = document.querySelector<HTMLElement>('.term-preview-find-bar');
          return Boolean(bar && !bar.hidden);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Search "alpha" (case-insensitive -> 3 hits in main.go: "Alpha", "alpha", "Alpha")
      await guestFrame.fill('.term-preview-find-input', 'alpha');
      await guestFrame.waitForFunction(
        () => document.querySelector('.term-preview-find-count')?.textContent?.trim() === '1 / 3',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Press Enter -> advances to 2 / 3, Shift+Enter -> back to 1 / 3
      await page.keyboard.press('Enter');
      await guestFrame.waitForFunction(
        () => document.querySelector('.term-preview-find-count')?.textContent?.trim() === '2 / 3',
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await page.keyboard.press('Shift+Enter');
      await guestFrame.waitForFunction(
        () => document.querySelector('.term-preview-find-count')?.textContent?.trim() === '1 / 3',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Toggle case sensitivity Aa -> "alpha" matches only 1 lowercase hit
      await guestFrame.click('.term-preview-find-case');
      await guestFrame.waitForFunction(
        () => document.querySelector('.term-preview-find-count')?.textContent?.trim() === '1 / 1',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Cross-token match: "func main" spans .tok-kw and .tok-fn
      await guestFrame.fill('.term-preview-find-input', 'func main');
      await guestFrame.waitForFunction(
        () => document.querySelector('.term-preview-find-count')?.textContent?.trim() === '1 / 1',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Press Esc -> closes find bar, clears all <mark> elements, preserves syntax tokens!
      await page.keyboard.press('Escape');
      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector<HTMLElement>('.term-preview-find-bar')?.hidden),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const afterClose = await guestFrame.evaluate(() => ({
        marks: document.querySelectorAll('#term-preview-content mark.term-find-hit').length,
        tokens: document.querySelectorAll('#term-preview-content .term-code-viewer [class^="tok-"]').length,
      }));
      assert.equal(afterClose.marks, 0, 'Esc must clear all find highlight marks');
      assert.equal(afterClose.tokens, initialTokenCount, 'Esc must preserve all syntax tokens intact');

      // 2) Re-open find via Ctrl+F / Meta+F while focus is inside preview content
      await guestFrame.click('#term-preview-content');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyF' : 'Control+KeyF');
      await guestFrame.waitForFunction(
        () => {
          const bar = document.querySelector<HTMLElement>('.term-preview-find-bar');
          const input = document.querySelector<HTMLInputElement>('.term-preview-find-input');
          return Boolean(bar && !bar.hidden && document.activeElement === input);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('opens fullscreen file preview with native Metal overlayBlocked sync, supports find/wrap inside fullscreen, and restores cleanly on Esc', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html?theme=dark`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')), undefined, {
        timeout: 6000,
        polling: 20,
      });

      // Enable native terminal mode so native-terminal-sync messages are emitted
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-capability',
          supported: true,
          renderer: 'native',
        });
      });
      await page.waitForFunction(
        () =>
          ((window as unknown as { __parentMessages?: Array<{ type?: string }> }).__parentMessages || []).some(
            (m) => m.type === 'native-terminal-sync',
          ),
        undefined,
        { timeout: 4000, polling: 20 },
      );

      await openWorkspaceFileInGuest(guestFrame, 'app.ts');

      // Open fullscreen preview
      await guestFrame.click('#term-preview-mode-actions button[data-preview-action="file-fullscreen"]');
      await guestFrame.waitForFunction(
        () => {
          const fs = document.getElementById('term-file-fullscreen');
          return Boolean(fs && !fs.hidden && fs.querySelector('.term-code-viewer'));
        },
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Verify native-terminal-sync reported overlayBlocked: true
      await page.waitForFunction(
        () => {
          const msgs = ((window as unknown as {
            __parentMessages?: Array<{ type?: string; payload?: { overlayBlocked?: boolean } }>;
          }).__parentMessages || []).filter((m) => m.type === 'native-terminal-sync');
          return msgs.length > 0 && msgs[msgs.length - 1].payload?.overlayBlocked === true;
        },
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Trigger Cmd/Ctrl+F inside fullscreen -> find bar opens inside #term-fs-find-host
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+KeyF' : 'Control+KeyF');
      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector('#term-fs-find-host .term-preview-find-bar:not([hidden])')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guestFrame.fill('#term-fs-find-host .term-preview-find-input', 'Config');
      await guestFrame.waitForFunction(
        () => document.querySelector('#term-fs-find-host .term-preview-find-count')?.textContent?.trim() === '1 / 2',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Toggle wrap inside fullscreen
      const wrapBefore = await guestFrame.evaluate(
        () => document.querySelector<HTMLElement>('#term-file-fullscreen .term-code-viewer')?.dataset.wrap,
      );
      await guestFrame.evaluate(() => {
        const btn = Array.from(document.querySelectorAll<HTMLButtonElement>('#term-fs-mode-actions button')).find(
          (b) => b.textContent?.includes('换行'),
        );
        btn?.click();
      });
      const wrapAfter = await guestFrame.evaluate(
        () => document.querySelector<HTMLElement>('#term-file-fullscreen .term-code-viewer')?.dataset.wrap,
      );
      assert.notEqual(wrapAfter, wrapBefore, 'wrap toggle must work inside fullscreen');

      // First Esc closes find bar while keeping fullscreen open
      await page.keyboard.press('Escape');
      await guestFrame.waitForFunction(
        () =>
          Boolean(document.querySelector<HTMLElement>('#term-fs-find-host .term-preview-find-bar')?.hidden) &&
          !document.getElementById('term-file-fullscreen')?.hidden,
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Second Esc closes fullscreen and restores content to drawer + overlayBlocked: false
      await page.keyboard.press('Escape');
      await guestFrame.waitForFunction(
        () =>
          Boolean(document.getElementById('term-file-fullscreen')?.hidden) &&
          Boolean(document.querySelector('#term-preview-content .term-code-viewer')),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      await page.waitForFunction(
        () => {
          const msgs = ((window as unknown as {
            __parentMessages?: Array<{ type?: string; payload?: { overlayBlocked?: boolean } }>;
          }).__parentMessages || []).filter((m) => m.type === 'native-terminal-sync');
          return msgs.length > 0 && msgs[msgs.length - 1].payload?.overlayBlocked === false;
        },
        undefined,
        { timeout: 4000, polling: 20 },
      );
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('posts modelcat:open-terminal-file-external from preview detail and handles success/error toasts', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html?theme=dark`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')), undefined, {
        timeout: 6000,
        polling: 20,
      });

      // Broadcast external editor info from host
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:external-editor-info',
          editorId: 'cursor',
          editorLabel: 'Cursor',
        });
      });

      await openWorkspaceFileInGuest(guestFrame, 'main.go');
      const btnState = await guestFrame.evaluate(() => {
        const btn = document.getElementById('term-preview-open-external') as HTMLButtonElement | null;
        return { hidden: btn?.hidden, disabled: btn?.disabled, title: btn?.title };
      });
      assert.equal(btnState.hidden, false);
      assert.equal(btnState.disabled, false);
      assert.equal(btnState.title, '使用 Cursor 打开');

      // Click 外部打开 -> verify postMessage to parent and success toast
      await guestFrame.click('#term-preview-open-external');
      await page.waitForFunction(
        () =>
          ((window as unknown as { __parentMessages?: Array<{ type?: string }> }).__parentMessages || []).some(
            (m) => m.type === 'modelcat:open-terminal-file-external',
          ),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const reqMsg = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages?: Array<Record<string, unknown>>;
        }).__parentMessages || [];
        return msgs.find((m) => m.type === 'modelcat:open-terminal-file-external') || null;
      });
      assert.ok(reqMsg);
      assert.equal(reqMsg.path, '/Users/dev/project/main.go');
      assert.equal(reqMsg.cwd, '/Users/dev/project');

      await page.evaluate((requestId: unknown) => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:open-terminal-file-external-result',
          requestId,
          ok: true,
          mode: 'local',
          editorLabel: 'Cursor',
          targetDisplay: '/Users/dev/project/main.go',
        });
      }, reqMsg.requestId);

      await guestFrame.waitForFunction(
        () =>
          ((window as unknown as { __toasts?: Array<{ msg: string; tone: string }> }).__toasts || []).some((t) =>
            t.msg.includes('Cursor') && t.msg.includes('main.go'),
          ),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Click again and simulate error response
      await guestFrame.click('#term-preview-open-external');
      await page.waitForFunction(
        () =>
          ((window as unknown as { __parentMessages?: Array<{ type?: string }> }).__parentMessages || []).filter(
            (m) => m.type === 'modelcat:open-terminal-file-external',
          ).length === 2,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const secondReq = await page.evaluate(() => {
        const msgs = ((window as unknown as {
          __parentMessages?: Array<Record<string, unknown>>;
        }).__parentMessages || []).filter((m) => m.type === 'modelcat:open-terminal-file-external');
        return msgs[1];
      });
      await page.evaluate((requestId: unknown) => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:open-terminal-file-external-result',
          requestId,
          ok: false,
          error: '未找到应用「Cursor」',
        });
      }, secondReq.requestId);

      await guestFrame.waitForFunction(
        () =>
          ((window as unknown as { __toasts?: Array<{ msg: string; tone: string }> }).__toasts || []).some(
            (t) => t.tone === 'error' && t.msg.includes('未找到应用'),
          ),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('desktop Settings -> General external editor dropdown loads presets, persists preset/custom selection, and routes guest-bridge open calls', async (t) => {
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
            const availableEditors = [
              { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
              { id: 'cursor', label: 'Cursor', installed: true, supportsRemoteSsh: true },
              { id: 'vscode', label: 'VS Code', installed: false, supportsRemoteSsh: true },
              { id: 'antigravity', label: 'Antigravity', installed: true, supportsRemoteSsh: true },
              { id: 'zed', label: 'Zed', installed: false, supportsRemoteSsh: true },
              { id: 'custom', label: '自定义应用', installed: true, supportsRemoteSsh: false },
            ];
            const state = {
              editorId: 'system',
              editorLabel: '系统默认应用',
              customApp: null as string | null,
              setCalls: [] as Array<Record<string, unknown>>,
              openCalls: [] as Array<Record<string, unknown>>,
            };
            (window as unknown as Record<string, unknown>).__EDITOR_MOCK__ = state;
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
                      return {
                        path: '/Users/dev/Downloads',
                        displayPath: '~/Downloads',
                        isDefault: true,
                        defaultPath: '/Users/dev/Downloads',
                      };
                    case 'host_external_editor_get':
                      return {
                        editorId: state.editorId,
                        editorLabel: state.editorLabel,
                        customApp: state.customApp,
                        availableEditors,
                      };
                    case 'host_external_editor_set': {
                      state.setCalls.push(args || {});
                      const id = String(args?.editorId || 'system');
                      const customApp = args?.customApp ? String(args.customApp) : null;
                      state.editorId = id;
                      state.customApp = customApp;
                      state.editorLabel =
                        id === 'custom' && customApp
                          ? customApp
                          : availableEditors.find((e) => e.id === id)?.label || '系统默认应用';
                      return {
                        editorId: state.editorId,
                        editorLabel: state.editorLabel,
                        customApp: state.customApp,
                        availableEditors,
                      };
                    }
                    case 'host_open_terminal_file_external':
                      state.openCalls.push(args || {});
                      return {
                        mode: 'local',
                        editorLabel: state.editorLabel,
                        targetDisplay: String(args?.path || ''),
                      };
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
                        current_version: '0.3.2',
                        latest_version: '0.3.2',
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
                      throw new Error(`Unexpected Tauri invoke: ${cmd}`);
                  }
                },
              },
            };
          },
          { origin, theme },
        );

        await page.goto(`${origin}/vm.html?page=settings`, { waitUntil: 'load' });
        await page.waitForFunction(
          () => Boolean(document.getElementById('settings-tab-general')),
          undefined,
          { timeout: 6000, polling: 20 },
        );
        await page.click('#settings-tab-general');
        await page.waitForFunction(
          () => {
            const sel = document.getElementById('external-editor-select') as HTMLSelectElement | null;
            return Boolean(sel && !sel.disabled && sel.options.length >= 6);
          },
          undefined,
          { timeout: 6000, polling: 20 },
        );

        const initial = await page.evaluate(() => {
          const panel = document.getElementById('host-downloads-panel');
          const sel = document.getElementById('external-editor-select') as HTMLSelectElement;
          const labels = Array.from(sel.options).map((o) => o.textContent || '');
          return {
            value: sel.value,
            labels,
            hasMiddleDot: labels.some((l) => l.includes('·')),
            customHidden: document.getElementById('external-editor-custom-row')?.hidden,
            overflowX: panel ? panel.scrollWidth > panel.clientWidth + 1 : false,
          };
        });
        assert.equal(initial.value, 'system');
        assert.equal(initial.hasMiddleDot, false, 'labels must never contain middle dot');
        assert.ok(initial.labels.includes('Cursor（已安装）'));
        assert.ok(initial.labels.includes('VS Code'));
        assert.equal(initial.customHidden, true);
        assert.equal(initial.overflowX, false);

        // Select Cursor preset -> persists immediately
        await page.selectOption('#external-editor-select', 'cursor');
        await page.waitForFunction(
          () => {
            const mock = (window as unknown as { __EDITOR_MOCK__?: { editorId: string } }).__EDITOR_MOCK__;
            return mock?.editorId === 'cursor';
          },
          undefined,
          { timeout: 4000, polling: 20 },
        );

        // Select Custom -> shows custom input row, enter "Windsurf" and save
        await page.selectOption('#external-editor-select', 'custom');
        await page.waitForFunction(
          () => document.getElementById('external-editor-custom-row')?.hidden === false,
          undefined,
          { timeout: 3000, polling: 20 },
        );
        await page.fill('#external-editor-custom-input', 'Windsurf');
        await page.click('#external-editor-custom-save');
        await page.waitForFunction(
          () => {
            const mock = (window as unknown as {
              __EDITOR_MOCK__?: { editorId: string; customApp: string | null };
            }).__EDITOR_MOCK__;
            return mock?.editorId === 'custom' && mock?.customApp === 'Windsurf';
          },
          undefined,
          { timeout: 4000, polling: 20 },
        );

        assert.deepEqual(consoleErrors, [], `unexpected console errors in ${theme} theme`);
        assert.deepEqual(pageErrors, [], `unexpected page errors in ${theme} theme`);
      } finally {
        await context.close();
      }
    }
  });

  it('desktop guest-bridge routes modelcat:open-terminal-file-external to host_open_terminal_file_external and replies to guest', async (t) => {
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
            openCalls: [] as Array<Record<string, unknown>>,
          };
          (window as unknown as Record<string, unknown>).__EXT_BRIDGE_MOCK__ = state;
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
                      editorId: 'cursor',
                      editorLabel: 'Cursor',
                      customApp: null,
                      availableEditors: [
                        { id: 'system', label: '系统默认应用', installed: true, supportsRemoteSsh: false },
                        { id: 'cursor', label: 'Cursor', installed: true, supportsRemoteSsh: true },
                      ],
                    };
                  case 'host_open_terminal_file_external':
                    state.openCalls.push(args || {});
                    return {
                      mode: 'remote_ssh',
                      editorLabel: 'Cursor',
                      targetDisplay: 'dev@box:/srv/app/main.go',
                    };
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
                      current_version: '0.3.2',
                      latest_version: '0.3.2',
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
                    throw new Error(`Unexpected Tauri invoke in ext bridge test: ${cmd}`);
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

      const guestFrame = page.frames().find((f) => f.url().includes('/mock-guest-shell'));
      assert.ok(guestFrame, 'expected mock guest iframe');

      // Wait for host to broadcast modelcat:external-editor-info after workspace-ready
      await guestFrame.waitForFunction(
        () =>
          ((window as unknown as { __guestReceived?: Array<{ type?: string }> }).__guestReceived || []).some(
            (m) => m.type === 'modelcat:external-editor-info',
          ),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Post open-terminal-file-external from guest to host
      await guestFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'modelcat:open-terminal-file-external',
            requestId: 'ext-req-99',
            path: '/srv/app/main.go',
            cwd: '/srv/app',
            hostId: 'ssh-host-1',
          },
          '*',
        );
      });

      await guestFrame.waitForFunction(
        () =>
          ((window as unknown as { __guestReceived?: Array<{ type?: string; requestId?: string }> }).__guestReceived || []).some(
            (m) => m.type === 'modelcat:open-terminal-file-external-result' && m.requestId === 'ext-req-99',
          ),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const bridgeResult = await page.evaluate(() => {
        const mock = (window as unknown as {
          __EXT_BRIDGE_MOCK__?: { openCalls: Array<Record<string, unknown>> };
        }).__EXT_BRIDGE_MOCK__;
        return mock?.openCalls || [];
      });
      assert.equal(bridgeResult.length, 1);
      assert.equal(bridgeResult[0].path, '/srv/app/main.go');
      assert.equal(bridgeResult[0].cwd, '/srv/app');
      assert.equal(bridgeResult[0].hostId, 'ssh-host-1');

      const guestReply = await guestFrame.evaluate(() => {
        const msgs = (window as unknown as {
          __guestReceived?: Array<Record<string, unknown>>;
        }).__guestReceived || [];
        return msgs.find((m) => m.type === 'modelcat:open-terminal-file-external-result') || null;
      });
      assert.ok(guestReply);
      assert.equal(guestReply.ok, true);
      assert.equal(guestReply.mode, 'remote_ssh');
      assert.equal(guestReply.editorLabel, 'Cursor');

      assert.deepEqual(consoleErrors, []);
      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });

  it('renders GFM pipe tables cleanly and wraps JSON subbar actions without clipping 全屏 at 360px drawer width', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message || String(err)));

    try {
      await page.goto(`${origin}/harness-parent.html?theme=dark`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/harness-guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('.term-tab')), undefined, {
        timeout: 6000,
        polling: 20,
      });

      // Open README.md -> verify GFM pipe table rendered as real <table> with alignments & inline markup!
      await openWorkspaceFileInGuest(guestFrame, 'README.md');
      const tableCheck = await guestFrame.evaluate(() => {
        const table = document.querySelector('.term-preview-markdown table.term-md-table');
        const headers = Array.from(table?.querySelectorAll('thead th') || []).map((el) => ({
          text: el.textContent?.trim(),
          align: (el as HTMLElement).style.textAlign,
        }));
        const rows = Array.from(table?.querySelectorAll('tbody tr') || []).map((tr) =>
          Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim()),
        );
        const hasInlineCode = Boolean(table?.querySelector('tbody code.term-md-inline-code'));
        const hasBold = Boolean(table?.querySelector('tbody strong'));
        return { found: Boolean(table), headers, rows, hasInlineCode, hasBold };
      });
      assert.equal(tableCheck.found, true, 'GFM pipe table must render as <table>');
      assert.equal(tableCheck.headers.length, 3);
      assert.equal(tableCheck.headers[0].align, 'left');
      assert.equal(tableCheck.headers[1].align, 'center');
      assert.equal(tableCheck.headers[2].align, 'right');
      assert.equal(tableCheck.rows.length, 2);
      assert.equal(tableCheck.hasInlineCode, true);
      assert.equal(tableCheck.hasBold, true);

      // Narrow drawer to 360px and open data.json -> verify compact JSON subbar fits in <= 2 rows & 全屏 is NOT clipped!
      await guestFrame.evaluate(() => {
        const drawer = document.getElementById('term-preview-drawer');
        if (drawer) drawer.style.setProperty('--term-preview-width', '360px');
      });
      await guestFrame.click('#term-preview-back');
      await openWorkspaceFileInGuest(guestFrame, 'data.json');
      const jsonLayout = await guestFrame.evaluate(() => {
        const drawer = document.getElementById('term-preview-drawer')!;
        const drawerRect = drawer.getBoundingClientRect();
        const fsBtn = document.querySelector<HTMLButtonElement>('button[data-preview-action="file-fullscreen"]')!;
        const fsRect = fsBtn.getBoundingClientRect();
        const filenameRect = document.getElementById('term-preview-filename')!.getBoundingClientRect();
        const subbar = document.getElementById('term-preview-subbar')!;
        const actionBtns = Array.from(subbar.querySelectorAll<HTMLButtonElement>('#term-preview-mode-actions button'));
        const actionLabels = actionBtns.map((b) => (b.textContent || '').trim());
        const actionRows = new Set(actionBtns.map((b) => Math.round(b.getBoundingClientRect().top / 8)));
        const subbarHeight = subbar.getBoundingClientRect().height;
        return {
          drawerRight: drawerRect.right,
          fsRight: fsRect.right,
          fsWidth: fsRect.width,
          filenameWidth: filenameRect.width,
          actionLabels,
          actionRowCount: actionRows.size,
          subbarHeight,
        };
      });
      assert.ok(jsonLayout.fsWidth > 20, '全屏 button must be visible');
      assert.ok(
        jsonLayout.fsRight <= jsonLayout.drawerRight + 1,
        `全屏 button must not clip past drawer edge (${jsonLayout.fsRight} > ${jsonLayout.drawerRight})`,
      );
      assert.ok(
        jsonLayout.filenameWidth >= 100,
        `filename should have generous breathing room at 360px, got ${jsonLayout.filenameWidth}px`,
      );
      assert.ok(jsonLayout.actionLabels.includes('展开'), `expected compact 展开 label, got ${JSON.stringify(jsonLayout.actionLabels)}`);
      assert.ok(jsonLayout.actionLabels.includes('折叠'), `expected compact 折叠 label, got ${JSON.stringify(jsonLayout.actionLabels)}`);
      assert.ok(jsonLayout.actionLabels.includes('复制 JSON'), `expected compact 复制 JSON label, got ${JSON.stringify(jsonLayout.actionLabels)}`);
      assert.ok(
        jsonLayout.actionRowCount <= 1,
        `all JSON action controls should fit on 1 action row (<=2 total subbar rows) at 360px, got ${jsonLayout.actionRowCount} action rows (height=${jsonLayout.subbarHeight}px)`,
      );

      // Verify Markdown fenced code blocks (including ` ``` go` & `~~~c#`) render syntax highlight spans + wide table scrolls
      await guestFrame.click('#term-preview-back');
      await openWorkspaceFileInGuest(guestFrame, 'README.md');
      const mdCheck = await guestFrame.evaluate(() => {
        const blocks = Array.from(document.querySelectorAll<HTMLElement>('#term-preview-content .term-md-code-block'));
        const blockStats = blocks.map((b) => ({
          lang: (b.querySelector('.term-md-code-lang')?.textContent || '').trim(),
          kwCount: b.querySelectorAll('.tok-kw').length,
          strCount: b.querySelectorAll('.tok-str').length,
        }));
        const wraps = Array.from(document.querySelectorAll<HTMLElement>('#term-preview-content .term-md-table-wrap'));
        const wideWrap = wraps[1];
        const wideStyle = wideWrap ? getComputedStyle(wideWrap) : null;
        return {
          blockStats,
          wideScrollable: wideWrap ? wideWrap.scrollWidth > wideWrap.clientWidth : false,
          wideOverflowX: wideStyle?.overflowX || '',
          wideBgAttachment: wideStyle?.backgroundAttachment || '',
        };
      });
      assert.equal(mdCheck.blockStats.length, 3, `expected 3 fenced blocks, got ${JSON.stringify(mdCheck.blockStats)}`);
      for (const b of mdCheck.blockStats) {
        assert.ok(b.kwCount > 0, `expected .tok-kw in markdown fenced block (${b.lang})`);
        assert.ok(b.strCount > 0, `expected .tok-str in markdown fenced block (${b.lang})`);
      }
      assert.equal(mdCheck.wideScrollable, true, 'wide GFM table must overflow horizontally inside .term-md-table-wrap');
      assert.equal(mdCheck.wideOverflowX, 'auto');
      assert.ok(mdCheck.wideBgAttachment.includes('local') && mdCheck.wideBgAttachment.includes('scroll'));

      // Verify active Find match inside .tok-cmt muted comment has explicit high-contrast text color (#1c1917) in Dark & Light
      await guestFrame.click('#term-preview-back');
      await openWorkspaceFileInGuest(guestFrame, 'main.go');
      await guestFrame.click('#term-preview-mode-actions button[data-preview-action="find"]');
      await guestFrame.fill('.term-preview-find-input', 'beta');
      await guestFrame.waitForFunction(() => Boolean(document.querySelector('mark.term-find-hit.is-current')));
      const darkFindColors = await guestFrame.evaluate(() => {
        const hit = document.querySelector<HTMLElement>('mark.term-find-hit.is-current')!;
        const cs = getComputedStyle(hit);
        return {
          insideComment: Boolean(hit.closest('.tok-cmt')),
          color: cs.color,
          bg: cs.backgroundColor,
        };
      });
      assert.equal(darkFindColors.insideComment, true, 'expected match inside .tok-cmt');
      assert.equal(darkFindColors.color, 'rgb(28, 25, 23)', `dark active find match must force #1c1917 contrast color, got ${darkFindColors.color}`);

      await guestFrame.evaluate(() => {
        document.documentElement.setAttribute('data-theme', 'light');
      });
      const lightFindColors = await guestFrame.evaluate(() => {
        const hit = document.querySelector<HTMLElement>('mark.term-find-hit.is-current')!;
        const cs = getComputedStyle(hit);
        return { color: cs.color, bg: cs.backgroundColor };
      });
      assert.equal(lightFindColors.color, 'rgb(28, 25, 23)', `light active find match must force #1c1917 contrast color, got ${lightFindColors.color}`);

      assert.deepEqual(pageErrors, []);
    } finally {
      await context.close();
    }
  });
});
