import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface PathsModule {
  stripFileLocationSuffix(rawPath: string): string;
  sanitizePreviewFilePath(rawPath: string): string;
  decodeLocalFileUri(rawUri: string): string | null;
  detectTerminalFilePaths(lineText: string): Array<{ index: number; length: number; path: string }>;
}

interface PlaywrightConsoleMessage {
  type(): string;
  text(): string;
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

interface RecordedParentMessage {
  type?: string;
  payload?: Record<string, unknown>;
  [key: string]: unknown;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const WEB_DIR = path.resolve(REPO_ROOT, 'apps/seller/web');
const PATHS_TS_URL = pathToFileURL(
  path.resolve(REPO_ROOT, 'apps/seller/web-src/terminal/preview/paths.ts'),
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
      // Try next candidate
    }
  }
  if (!pw) {
    return {
      browserType: null,
      skipReason: 'playwright module not installed',
    };
  }
  for (const candidate of [pw.webkit, pw.chromium, pw.firefox]) {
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

function buildParentHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>Artifacts & Live Resize Harness</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    iframe { width: 100%; height: 100%; border: 0; display: block; }
  </style>
</head>
<body>
  <iframe id="guest" src="/guest-artifacts.html"></iframe>
  <script>
    window.__parentMessages = [];
    window.addEventListener('message', (ev) => {
      if (ev.data && typeof ev.data === 'object') {
        window.__parentMessages.push(ev.data);
      }
    });
  </script>
</body>
</html>`;
}

function buildGuestHtml(): string {
  const sectionMarkup = buildTerminalSectionMarkup();
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Guest Artifacts & Live Resize</title>
  <link rel="stylesheet" href="/workspace.css" />
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; }
    .workspace-main, #app, #terminal-workspace { width: 100%; height: 100%; }
  </style>
</head>
<body class="workspace embedded" data-active-page="terminal">
  <main class="workspace-main"><div id="app">${sectionMarkup}</div></main>
  <script>
    window.__apiCalls = [];
    window.__artifactsMode = 'ok';
    window.__serverArtifactsBySession = {
      'sess-a': {
        session_id: 'sess-a',
        cwd: '/Users/dev/project',
        artifacts: [
          {
            path: 'trustlayer/docs/plans/spec.md',
            name: 'spec.md',
            base_cwd: '/Users/dev/project',
            source: 'output',
            kind: 'markdown',
          },
          {
            path: '/Users/dev/project/classification/dal/internal/modelhttp/limit.go#L35-L56',
            name: 'limit.go',
            base_cwd: '/Users/dev/project',
            source: 'output',
            kind: 'text',
          },
          {
            path: '/Users/dev/.modelcat/clipboard-images/clip-1.png',
            name: 'clip-1.png',
            base_cwd: '/Users/dev/project',
            source: 'output',
            kind: 'image',
          },
          {
            path: 'trustlayer/docs/plans/spec.md',
            name: 'spec.md',
            base_cwd: '/Users/dev/project',
            source: 'output',
            kind: 'markdown',
          },
        ],
      },
      'sess-b': {
        session_id: 'sess-b',
        cwd: '/Users/dev/project-b',
        artifacts: [
          {
            path: 'src/window.lua:10-20',
            name: 'window.lua',
            base_cwd: '/Users/dev/project-b',
            source: 'output',
            kind: 'text',
          },
        ],
      },
    };
    window.__sessions = [
      {
        id: 'sess-a',
        title: 'Shell A',
        tool: 'shell',
        tool_label: 'Shell',
        cwd: '/Users/dev/project',
        status: 'running',
        agent_state: 'idle',
      },
      {
        id: 'sess-b',
        title: 'Shell B',
        tool: 'shell',
        tool_label: 'Shell',
        cwd: '/Users/dev/project-b',
        status: 'running',
        agent_state: 'idle',
      },
    ];
    window.modelcatVisuals = { setIcon: () => {} };
    window.Terminal = class FakeTerminal {
      constructor() {
        this.cols = 80;
        this.rows = 24;
        this.options = {};
        this.element = null;
        this.buffer = { active: { baseY: 0, viewportY: 0, length: 1, getLine: () => null } };
      }
      loadAddon() {}
      open(container) {
        this.element = document.createElement('div');
        this.element.className = 'xterm';
        container.appendChild(this.element);
      }
      onData() { return { dispose() {} }; }
      onBinary() { return { dispose() {} }; }
      onScroll() { return { dispose() {} }; }
      onRender() { return { dispose() {} }; }
      attachCustomKeyEventHandler() {}
      registerLinkProvider() { return { dispose() {} }; }
      focus() {}
      scrollToBottom() {}
      clear() {}
      dispose() {}
    };
    window.FitAddon = { FitAddon: class { fit() {} } };
    window.WebLinksAddon = { WebLinksAddon: class {} };
  </script>
  <script src="/terminal.js"></script>
  <script>
    const mockApi = async (apiPath, body, signal, customHandler) => {
      window.__apiCalls.push({ path: apiPath, body });
      if (apiPath === '/api/terminal/sessions') {
        return { sessions: window.__sessions };
      }
      if (apiPath === '/api/terminal/proxy-status') {
        return { available: false, running: false, ready: false };
      }
      if (apiPath === '/api/terminal/clipboard-image') {
        return {
          path: '/Users/dev/.modelcat/clipboard-images/clip-1.png',
          name: 'clip-1.png',
          size: 4096,
          mime: 'image/png',
        };
      }
      const artMatch = /^\\/api\\/terminal\\/sessions\\/([^/]+)\\/artifacts$/.exec(apiPath);
      if (artMatch) {
        if (window.__artifactsMode === '404') {
          const err = new Error('Not Found');
          err.status = 404;
          throw err;
        }
        const sid = decodeURIComponent(artMatch[1]);
        return window.__serverArtifactsBySession[sid] || { session_id: sid, cwd: '/Users/dev/project', artifacts: [] };
      }
      if (apiPath.startsWith('/api/terminal/file-content?')) {
        const u = new URL(apiPath, location.origin);
        const requestedPath = u.searchParams.get('path') || '';
        const jsonPayload = {
          path: requestedPath,
          name: requestedPath.split('/').pop() || requestedPath,
          kind: 'text',
          size: 42,
          truncated: false,
          content: 'package modelhttp\\n',
        };
        if (typeof customHandler === 'function') {
          const fakeResp = new Response(JSON.stringify(jsonPayload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
          return customHandler(fakeResp);
        }
        return jsonPayload;
      }
      return { ok: true };
    };

    window.modelcatTerminal.configure(mockApi, () => {}, {});
    window.modelcatTerminal.onShow();
  </script>
</body>
</html>`;
}

describe('Preview path anchor sanitization (unit)', () => {
  it('strips :line-range and #L-range suffixes while preserving directory hashes and prose anchors', async () => {
    const mod = (await import(PATHS_TS_URL)) as PathsModule;

    assert.equal(mod.stripFileLocationSuffix('src/limit.go:35'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go:35:10'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go:35-56'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go:35:10-56:20'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#L35'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#L35-L56'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#L35C1-L56C20'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#L35:10'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#L35:10-L56:20'), 'src/limit.go');
    assert.equal(mod.stripFileLocationSuffix('src/limit.go#35-56'), 'src/limit.go');

    // Legitimate `#` in directory names and non-line anchors must stay intact!
    assert.equal(
      mod.stripFileLocationSuffix('/Users/me/issue#42/shot.png'),
      '/Users/me/issue#42/shot.png',
    );
    assert.equal(
      mod.stripFileLocationSuffix('/Users/me/issue#42/limit.go#L35-L56'),
      '/Users/me/issue#42/limit.go',
    );
    assert.equal(mod.stripFileLocationSuffix('README.md#overview'), 'README.md#overview');

    // decodeLocalFileUri + sanitizePreviewFilePath (including percent-encoded `#` in filenames!)
    assert.equal(
      mod.decodeLocalFileUri('file:///tmp/ticket%2342#L10'),
      '/tmp/ticket#42',
    );
    assert.equal(
      mod.decodeLocalFileUri('file:///Users/bytedance/proj/limit.go?foo=bar#L35-L56'),
      '/Users/bytedance/proj/limit.go',
    );
    assert.equal(
      mod.decodeLocalFileUri('file:///Users/bytedance/proj/limit.go:35-56'),
      '/Users/bytedance/proj/limit.go',
    );
    assert.equal(
      mod.decodeLocalFileUri('file:///Users/bytedance/proj/limit.go:35:10-56:20'),
      '/Users/bytedance/proj/limit.go',
    );
    assert.equal(
      mod.sanitizePreviewFilePath('file:///Users/bytedance/proj/limit.go#L35-L56'),
      '/Users/bytedance/proj/limit.go',
    );
    assert.equal(
      mod.sanitizePreviewFilePath('classification/dal/internal/modelhttp/limit.go#L35-L56'),
      'classification/dal/internal/modelhttp/limit.go',
    );
    assert.equal(
      mod.sanitizePreviewFilePath('classification/dal/internal/modelhttp/limit.go:35-56'),
      'classification/dal/internal/modelhttp/limit.go',
    );

    const detected = mod.detectTerminalFilePaths(
      '已有的：classification/dal/internal/modelhttp/limit.go:35-56、classification/dal/model_limiter/window.lua#L10-L20） src/main.rs:42:10:',
    );
    assert.deepEqual(
      detected.map(m => m.path),
      [
        'classification/dal/internal/modelhttp/limit.go',
        'classification/dal/model_limiter/window.lua',
        'src/main.rs',
      ],
    );
  });
});

describe('Server artifacts sync, defensive anchor stripping & drawer liveResizing (Playwright)', () => {
  const { browserType, skipReason } = resolvePlaywrightBrowserType();
  let server: http.Server | null = null;
  let baseUrl = '';
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!browserType) return;
    server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      if (reqPath === '/parent.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(buildParentHtml());
        return;
      }
      if (reqPath === '/guest-artifacts.html') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(buildGuestHtml());
        return;
      }
      const safeRel = path.normalize(reqPath).replace(/^\/+/, '');
      const fullPath = path.join(WEB_DIR, safeRel);
      if (fullPath.startsWith(WEB_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, { 'content-type': MIME_TYPES[ext] || 'application/octet-stream' });
        res.end(fs.readFileSync(fullPath));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>(resolve => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    browser = await browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  });

  it('merges server artifacts while preserving pasted blobs, falls back on 404, sanitizes #L/:ranges, and sends liveResizing during drag', async t => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', err => errors.push(err.message));

    try {
      await page.goto(`${baseUrl}/parent.html`, { waitUntil: 'load' });
      await page.waitForFunction(() => {
        const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
        return Boolean(iframe?.contentWindow && document.querySelectorAll('iframe').length === 1);
      });
      const guestFrame = page.frames().find(f => f.url().includes('/guest-artifacts.html'));
      assert.ok(guestFrame, 'expected guest iframe');

      await page.evaluate(() => {
        const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
        iframe?.contentWindow?.postMessage(
          { type: 'native-terminal-capability', supported: true, renderer: 'native' },
          location.origin,
        );
      });

      await guestFrame.waitForFunction(() =>
        document.querySelectorAll('.term-tab .term-tab-main').length === 2,
      );

      // 1) Simulate pasting a screenshot onto sess-a so we have a local `pasted` artifact with previewBlob.
      await page.evaluate(() => {
        const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
        const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
        iframe?.contentWindow?.postMessage(
          {
            type: 'native-terminal-event',
            event: {
              type: 'paste_image',
              sessionId: 'sess-a',
              base64: tinyPng,
              mime: 'image/png',
              fileName: 'clip-1.png',
            },
          },
          location.origin,
        );
      });
      await guestFrame.waitForFunction(() => {
        const calls = (window as unknown as { __apiCalls: Array<{ path: string }> }).__apiCalls;
        return calls.some(c => c.path === '/api/terminal/clipboard-image');
      });

      // 2) Open preview drawer -> fetches GET /api/terminal/sessions/sess-a/artifacts and merges cleanly!
      await guestFrame.click('#term-files-btn');
      await guestFrame.waitForFunction(() => {
        const rows = document.querySelectorAll('#term-preview-list .term-preview-artifact-row');
        return rows.length === 3;
      });

      const mergedRows = await guestFrame.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('#term-preview-list .term-preview-artifact-row')).map(el => ({
          path: el.dataset.path,
          source: el.dataset.source,
          kind: el.dataset.kind,
        })),
      );
      // clip-1.png MUST stay `pasted` (never downgraded or duplicated by server output!),
      // spec.md deduplicated, limit.go#L35-L56 sanitized to limit.go!
      assert.deepEqual(mergedRows, [
        { path: '/Users/dev/.modelcat/clipboard-images/clip-1.png', source: 'pasted', kind: 'image' },
        { path: '/Users/dev/project/trustlayer/docs/plans/spec.md', source: 'output', kind: 'markdown' },
        { path: '/Users/dev/project/classification/dal/internal/modelhttp/limit.go', source: 'output', kind: 'text' },
      ]);

      // 3) Switch focused tab to sess-b while drawer is open -> fetches sess-b/artifacts!
      await guestFrame.evaluate(() => {
        const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.term-tab .term-tab-main'));
        tabs[1]?.click();
      });
      await guestFrame.waitForFunction(() => {
        const rows = Array.from(document.querySelectorAll<HTMLElement>('#term-preview-list .term-preview-artifact-row'));
        return rows.length === 1 && rows[0].dataset.path === '/Users/dev/project-b/src/window.lua';
      });

      // 4) 404 fallback on older SSH servers must not throw or wipe existing local artifacts!
      await guestFrame.evaluate(() => {
        (window as unknown as { __artifactsMode: string }).__artifactsMode = '404';
      });
      await page.evaluate(() => {
        const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
        iframe?.contentWindow?.postMessage(
          {
            type: 'native-terminal-event',
            event: { type: 'session_activity', sessionId: 'sess-b' },
          },
          location.origin,
        );
      });
      await new Promise(resolve => setTimeout(resolve, 600));
      const rowsAfter404 = await guestFrame.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('#term-preview-list .term-preview-artifact-row')).map(
          el => el.dataset.path,
        ),
      );
      assert.deepEqual(rowsAfter404, ['/Users/dev/project-b/src/window.lua']);

      // 5) Opening file with `#L35-L56` or `:35-56` via open_file sanitizes BEFORE calling /api/terminal/file-content!
      await page.evaluate(() => {
        const iframe = document.getElementById('guest') as HTMLIFrameElement | null;
        iframe?.contentWindow?.postMessage(
          {
            type: 'native-terminal-event',
            event: {
              type: 'open_file',
              sessionId: 'sess-b',
              path: 'classification/dal/internal/modelhttp/limit.go#L35-L56',
            },
          },
          location.origin,
        );
      });
      await guestFrame.waitForFunction(() => {
        const fnEl = document.getElementById('term-preview-filename');
        return fnEl?.textContent === 'limit.go';
      });
      const fileContentCalls = await guestFrame.evaluate(() =>
        (window as unknown as { __apiCalls: Array<{ path: string }> }).__apiCalls
          .map(c => c.path)
          .filter(p => p.startsWith('/api/terminal/file-content?')),
      );
      assert.ok(fileContentCalls.length >= 1);
      const lastUrl = new URL(fileContentCalls[fileContentCalls.length - 1], 'http://127.0.0.1');
      assert.equal(lastUrl.searchParams.get('path'), 'classification/dal/internal/modelhttp/limit.go');

      // 6) Dragging drawer resizer emits liveResizing: true during drag and liveResizing: false on release!
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages = [];
      });
      await guestFrame.evaluate(() => {
        const resizer = document.getElementById('term-preview-resizer');
        if (!resizer) throw new Error('missing #term-preview-resizer');
        const rect = resizer.getBoundingClientRect();
        resizer.dispatchEvent(
          new PointerEvent('pointerdown', {
            bubbles: true,
            cancelable: true,
            button: 0,
            pointerId: 7,
            clientX: rect.left + 2,
            clientY: rect.top + 40,
          }),
        );
        window.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            clientX: rect.left - 48,
            clientY: rect.top + 40,
          }),
        );
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some(m => m.type === 'native-terminal-sync' && m.payload?.liveResizing === true);
      });

      await guestFrame.evaluate(() => {
        window.dispatchEvent(
          new PointerEvent('pointerup', {
            bubbles: true,
            cancelable: true,
            pointerId: 7,
            clientX: 600,
            clientY: 200,
          }),
        );
      });
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        const syncs = msgs.filter(m => m.type === 'native-terminal-sync');
        return syncs.length > 0 && syncs[syncs.length - 1].payload?.liveResizing === false;
      });

      // 7) Native drawer close & re-open syncs exact geometry synchronously on Frame 0
      //    without previewAnimating, enter CSS animation, or a racing native-terminal-focus IPC.
      const closedSnapshot = await guestFrame.evaluate(() => {
        const drawer = document.getElementById('term-preview-drawer');
        const browserView = document.getElementById('term-preview-browser');
        const body = document.getElementById('term-workspace-body');
        const animName = browserView ? getComputedStyle(browserView).animationName : '';
        const openWidth = document.querySelector<HTMLElement>('.term-slot-body')?.getBoundingClientRect().width ?? 0;
        const closeBtn = document.getElementById('term-preview-detail-close') as HTMLButtonElement | null;
        return {
          open: drawer?.dataset.open,
          animName,
          openWidth,
          hasCloseBtn: Boolean(closeBtn),
          previewAnimatingBefore: body?.dataset.previewAnimating ?? null,
        };
      });
      assert.equal(closedSnapshot.open, 'true');
      assert.equal(closedSnapshot.animName, 'none', 'drawer children must not have enter fade animation');
      assert.equal(closedSnapshot.previewAnimatingBefore, null);

      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages = [];
      });
      const syncCloseCheck = await guestFrame.evaluate(() => {
        const body = document.getElementById('term-workspace-body');
        const closeBtn = document.getElementById('term-preview-detail-close') as HTMLButtonElement | null;
        closeBtn?.click();
        return {
          previewOpen: body?.dataset.previewOpen ?? null,
          previewAnimating: body?.dataset.previewAnimating ?? null,
          stageWidthAfterClose: document.querySelector<HTMLElement>('.term-slot-body')?.getBoundingClientRect().width ?? 0,
        };
      });
      assert.equal(syncCloseCheck.previewOpen, 'false');
      assert.equal(syncCloseCheck.previewAnimating, null, 'native drawer close must not set previewAnimating');
      assert.ok(
        syncCloseCheck.stageWidthAfterClose > closedSnapshot.openWidth + 150,
        'stage width must expand immediately after closing drawer',
      );
      await page.waitForFunction((expectedMinWidth: number) => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some(m => {
          if (m.type !== 'native-terminal-sync') return false;
          const slots = m.payload?.slots as Array<{ width?: number; focused?: boolean }> | undefined;
          return Boolean(slots && slots[0] && (slots[0].width ?? 0) >= expectedMinWidth && slots[0].focused === true);
        });
      }, syncCloseCheck.stageWidthAfterClose - 2);

      const closeMessages = await page.evaluate(() =>
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages.map(m => ({
          type: m.type,
          slots: m.payload?.slots,
        })),
      );
      assert.equal(
        closeMessages.filter(m => m.type === 'native-terminal-focus').length,
        0,
        'closing drawer in native mode must NOT send a separate racing native-terminal-focus IPC',
      );

      // Re-opening drawer must emit a single native-terminal-sync at the shrunk width (never stale wide width).
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages = [];
      });
      const syncOpenCheck = await guestFrame.evaluate(() => {
        const body = document.getElementById('term-workspace-body');
        document.getElementById('term-files-btn')?.click();
        return {
          previewOpen: body?.dataset.previewOpen ?? null,
          previewAnimating: body?.dataset.previewAnimating ?? null,
          stageWidthAfterOpen: document.querySelector<HTMLElement>('.term-slot-body')?.getBoundingClientRect().width ?? 0,
        };
      });
      assert.equal(syncOpenCheck.previewOpen, 'true');
      assert.equal(syncOpenCheck.previewAnimating, null, 'native drawer open must not set previewAnimating');
      assert.ok(
        syncOpenCheck.stageWidthAfterOpen < syncCloseCheck.stageWidthAfterClose - 150,
        'stage width must shrink immediately after opening drawer',
      );
      await page.waitForFunction(() => {
        const msgs = (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages;
        return msgs.some(m => m.type === 'native-terminal-sync');
      });
      const openSyncWidths = await page.evaluate(() =>
        (window as unknown as { __parentMessages: RecordedParentMessage[] }).__parentMessages
          .filter(m => m.type === 'native-terminal-sync')
          .map(m => ((m.payload?.slots as Array<{ width?: number }> | undefined)?.[0]?.width ?? 0)),
      );
      assert.ok(openSyncWidths.length >= 1);
      for (const w of openSyncWidths) {
        assert.ok(
          Math.abs(w - syncOpenCheck.stageWidthAfterOpen) <= 2,
          `expected every open sync width (${w}) to match shrunk stage width (${syncOpenCheck.stageWidthAfterOpen}) with zero stale-width frame`,
        );
      }

      assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
});
