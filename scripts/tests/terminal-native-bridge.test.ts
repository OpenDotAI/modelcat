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
  click(selector: string, options?: { timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  addInitScript<A>(fn: (arg: A) => void, arg: A): Promise<void>;
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  setViewportSize(viewportSize: { width: number; height: number }): Promise<void>;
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

interface NativeSlotRect {
  slotId: string;
  sessionId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
}

interface NativeShortcutBinding {
  action: string;
  key: string;
  cmd: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

interface NativeCutoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
  radius?: number;
}

interface NativeSyncPayload {
  enabled: boolean;
  overlayBlocked: boolean;
  overlayDimmed?: boolean;
  overlayCutouts?: NativeCutoutRect[];
  controlBaseUrl?: string;
  controlToken?: string;
  theme: 'dark' | 'light';
  fontSize: number;
  slots: NativeSlotRect[];
  shortcuts?: NativeShortcutBinding[];
}

interface RecordedParentMessage {
  type?: string;
  payload?: NativeSyncPayload & Record<string, unknown>;
  slotId?: string;
  renderer?: string;
  url?: string;
  [key: string]: unknown;
}

interface GuestHarnessWindow extends Window {
  __testSockets?: Array<{ url: string; readyState: number; closed: boolean }>;
  __testSessions?: Array<Record<string, unknown>>;
  __apiCalls?: Array<{ method: string; url: string }>;
  __mockFileContents?: Record<string, { path: string; name: string; kind: string; size: number; truncated: boolean; content: string }>;
  __testQuickLaunchState?: Record<string, unknown>;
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
    onHide: () => void;
    sync: (fromPoll?: boolean) => Promise<void>;
    attachSession: (session: Record<string, unknown>) => void;
    isNativeRendererActive?: () => boolean;
    setNativeTerminalCapability?: (supported: boolean, pref?: 'native' | 'web') => void;
    setNativeRendererPreference?: (pref: 'native' | 'web', opts?: { notifyHost?: boolean }) => void;
    handleNativeTerminalEvent?: (event: unknown) => void;
    handleShortcutAction?: (action: string, opts?: { tabIndex?: number; dir?: string }) => void;
    setShortcutsConfig?: (config: unknown) => void;
    setHostsRoster?: (hosts: unknown, activeHostId?: unknown) => void;
    openJumpPalette?: () => void;
  };
}

interface ParentWrapperWindow extends Window {
  __parentMessages?: RecordedParentMessage[];
  __sendToGuest?: (msg: Record<string, unknown>) => void;
}

interface DesktopNativeMockState {
  supported: boolean;
  syncCalls: NativeSyncPayload[];
  focusCalls: string[];
  actionCalls: Array<Record<string, unknown>>;
  detachAllCalls: number;
  tauriListeners: Record<string, Array<(ev: { payload: unknown }) => void>>;
  sshConnected: boolean;
  sshOrigin: string;
  sshToken: string;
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

function extractRealTerminalMarkup(): string {
  const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
  const startMarker = '<section class="terminal-workspace" id="terminal-workspace"';
  const endMarker = '<div id="term-attention-toast" class="term-attention-toast" role="status" aria-live="polite" hidden></div>';
  const startIdx = indexHtml.indexOf(startMarker);
  const endIdx = indexHtml.indexOf(endMarker);
  assert.ok(startIdx >= 0 && endIdx > startIdx, 'expected terminal markup in apps/seller/web/index.html');
  return indexHtml.slice(startIdx, endIdx + endMarker.length);
}

function buildGuestTerminalHarnessHtml(): string {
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
<body class="workspace embedded" data-active-page="terminal">
<main class="workspace-main">
  <div id="app">
    ${terminalMarkup}
  </div>
</main>
<script>
  try {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
  } catch {}

  window.__testSockets = [];
  window.__apiCalls = [];
  window.__mockFileContents = {};
  window.__testQuickLaunchState = {
    activeTool: 'codex',
    toolLabel: 'Codex',
    projectDir: '/Users/dev/project',
    recentDirs: ['/Users/dev/project'],
    canPickDir: false,
    selectedModel: '',
    selectedModelDisplay: '自动',
    selectedModelBadge: '',
    selectedModelIsAuto: true,
    selectedModelStale: false,
    pickerAutoItem: {
      value: '',
      displayName: '自动',
      sourceBadge: '推荐',
      groupLabel: '',
      isAuto: true,
    },
    pickerGroups: [
      {
        id: 'direct',
        label: '直连模型',
        items: [
          {
            value: 'gpt-5.4',
            displayName: 'GPT-5.4',
            sourceBadge: 'OpenAI',
            groupLabel: '直连模型',
            isAuto: false,
          },
        ],
      },
    ],
    skipPermissions: false,
    skipPermissionsTitle: '',
    cliMissing: false,
    cliMissingText: '',
    cliInstallCommand: '',
    hasUsableAccount: true,
    hasAnyToolAccount: true,
    canLaunch: true,
    launching: false,
    disabledReason: '',
    errorText: '',
    isRemote: false,
  };
  window.modelcatLauncher = {
    getQuickLaunchState: () => window.__testQuickLaunchState,
    prepareQuickLaunch: () => {},
    subscribeQuickLaunch: () => () => {},
    setQuickLaunchTool: () => {},
    setQuickLaunchProjectDir: () => {},
    setQuickLaunchModel: () => {},
    setQuickLaunchSkipPermissions: () => {},
    launchEmbeddedFromQuickLaunch: async () => ({ ok: false }),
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
      this.closed = false;
      window.__testSockets.push(this);
      queueMicrotask(() => {
        if (this.readyState !== MockWebSocket.CONNECTING) return;
        this.readyState = MockWebSocket.OPEN;
        this.dispatchEvent(new Event('open'));
      });
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = MockWebSocket.CLOSED;
      this.dispatchEvent(new Event('close'));
    }
  }
  window.WebSocket = MockWebSocket;
</script>
<script src="/vendor/xterm/xterm.js"></script>
<script src="/vendor/xterm/addon-fit.js"></script>
<script src="/vendor/xterm/addon-web-links.js"></script>
<script src="/terminal.js"></script>
</body>
</html>`;
}

const EMBEDDED_WRAPPER_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;display:block;}</style></head>
<body>
<script>
  window.__parentMessages = [];
  window.addEventListener('message', (event) => {
    if (event.data && typeof event.data === 'object') {
      window.__parentMessages.push(event.data);
    }
  });
  window.__sendToGuest = (msg) => {
    const iframe = document.getElementById('guest-frame');
    iframe.contentWindow.postMessage(msg, window.location.origin);
  };
</script>
<iframe id="guest-frame" src="/__test/terminal-native.html"></iframe>
</body>
</html>`;

const MOCK_DESKTOP_GUEST_HTML = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"></head>
<body>
<script>
  window.__receivedHostMessages = [];
  window.addEventListener('message', (ev) => {
    window.__receivedHostMessages.push(ev.data);
  });
  window.parent.postMessage({ type: 'workspace-ready', page: 'terminal' }, '*');
</script>
</body>
</html>`;

function createTestServer(): http.Server {
  const guestHarnessHtml = buildGuestTerminalHarnessHtml();
  return http.createServer((req, res) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname;
    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (pathname === '/__test/terminal-native.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(guestHarnessHtml);
      return;
    }
    if (pathname === '/__test/embedded-wrapper.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(EMBEDDED_WRAPPER_HTML);
      return;
    }
    if (pathname === '/' || pathname === '/__test/mock-desktop-guest.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(MOCK_DESKTOP_GUEST_HTML);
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

async function setupGuestSessions(frame: PlaywrightFrame): Promise<void> {
  await frame.evaluate(async () => {
    const w = window as GuestHarnessWindow;
    localStorage.clear();
    w.__testSessions = [
      {
        id: 'sess-1',
        title: 'Codex',
        tool_kind: 'codex',
        cwd: '/Users/dev/project-a',
        status: 'running',
        agent_state: 'working',
        proxy_enabled: false,
      },
      {
        id: 'sess-2',
        title: 'Claude',
        tool_kind: 'claude',
        cwd: '/Users/dev/project-b',
        status: 'running',
        agent_state: 'done',
        unread_since: Date.now(),
        proxy_enabled: false,
      },
    ];
    w.__mockFileContents = {
      '/Users/dev/project-a/README.md': {
        path: '/Users/dev/project-a/README.md',
        name: 'README.md',
        kind: 'markdown',
        size: 42,
        truncated: false,
        content: '# ModelCat Native Metal Terminal\n\nPreview OK!',
      },
    };
    const api = Object.assign(
      async (
        url: string,
        _body?: unknown,
        _signal?: AbortSignal,
        readResponse?: (res: Response) => Promise<unknown>,
      ) => {
        w.__apiCalls!.push({ method: 'GET/POST', url });
        if (url === '/api/terminal/sessions') {
          return { sessions: (w.__testSessions || []).map((s) => ({ ...s })) };
        }
        if (url.endsWith('/ticket')) {
          return { ticket: 'tok-native-test' };
        }
        if (url.endsWith('/ack')) {
          const sid = decodeURIComponent(url.split('/')[4] || '');
          const found = (w.__testSessions || []).find((s) => s.id === sid);
          if (found) {
            found.agent_state = 'idle';
            found.unread_since = null;
          }
          return { ok: true, session: found ? { ...found } : undefined };
        }
        if (url === '/api/terminal/proxy-status') {
          return { available: true, ready: true, running: true };
        }
        if (url === '/api/terminal/clipboard-image') {
          return {
            path: '/tmp/clipboard-images/pasted-native.png',
            name: 'pasted-native.png',
            size: 68,
            mime: 'image/png',
          };
        }
        if (url.startsWith('/api/terminal/file-content')) {
          const parsed = new URL(url, 'http://127.0.0.1');
          const filePath = parsed.searchParams.get('path') || '';
          if (filePath.endsWith('.png')) {
            const pngBytes = new Uint8Array([
              137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
              0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196,
              137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0,
              5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174,
              66, 96, 130,
            ]);
            const fakeImgRes = new Response(pngBytes, {
              status: 200,
              headers: {
                'content-type': 'image/png',
                'x-modelcat-file-path': encodeURIComponent(filePath),
                'x-modelcat-file-size': String(pngBytes.byteLength),
              },
            });
            return readResponse ? readResponse(fakeImgRes) : fakeImgRes;
          }
          const data = w.__mockFileContents?.[filePath] ?? {
            path: filePath,
            name: filePath.split('/').pop() || 'file.txt',
            kind: 'text',
            size: 12,
            truncated: false,
            content: 'hello native',
          };
          if (readResponse) {
            const fakeRes = new Response(JSON.stringify(data), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
            return readResponse(fakeRes);
          }
          return data;
        }
        return { ok: true };
      },
      {
        delete: async (url: string) => {
          w.__apiCalls!.push({ method: 'DELETE', url });
          const sid = decodeURIComponent(url.split('/').pop() || '');
          w.__testSessions = (w.__testSessions || []).filter((s) => s.id !== sid);
          return { ok: true };
        },
        put: async () => ({ ok: true }),
      },
    );

    const workspaceEl = document.getElementById('terminal-workspace');
    if (workspaceEl) workspaceEl.hidden = false;
    w.modelcatTerminal!.configure(api, () => {}, {});
    w.modelcatTerminal!.onShow();
    await w.modelcatTerminal!.sync(false);
  });
}

const resolved = resolvePlaywrightBrowserType();
const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';

describe('native Metal terminal WebUI bridge & desktop host coordinator (Playwright WebKit)', () => {
  let server: http.Server | null = null;
  let guestOriginServer: http.Server | null = null;
  let sshOriginServer: http.Server | null = null;
  let port = 0;
  let guestPort = 0;
  let sshPort = 0;
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    if (!resolved.browserType) {
      if (requirePlaywright) {
        throw new Error(`REQUIRE_PLAYWRIGHT=1 but Playwright unavailable: ${resolved.skipReason}`);
      }
      return;
    }
    server = createTestServer();
    guestOriginServer = createTestServer();
    sshOriginServer = createTestServer();
    [port, guestPort, sshPort] = await Promise.all([
      listenServer(server),
      listenServer(guestOriginServer),
      listenServer(sshOriginServer),
    ]);
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    if (browser) {
      await browser.close();
      browser = null;
    }
    await Promise.all([
      closeServer(server),
      closeServer(guestOriginServer),
      closeServer(sshOriginServer),
    ]);
  });

  it('activates native mode, hides .xterm, skips duplicate WS, computes 1x1 & 1x2 rects across drawer/resize, and toggles live to web', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/embedded-wrapper.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-native.html'));
      assert.ok(guestFrame, 'expected guest terminal iframe');

      // Enable native capability BEFORE configuring sessions so zero duplicate WS ever opens!
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-capability',
          supported: true,
        });
      });

      await setupGuestSessions(guestFrame);

      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        return msgs.some(
          (m) =>
            m.type === 'native-terminal-sync'
            && m.payload?.enabled === true
            && m.payload?.overlayBlocked === false
            && (m.payload?.slots?.length ?? 0) === 1,
        );
      });

      const initialState = await guestFrame.evaluate(() => {
        const w = window as GuestHarnessWindow;
        const stage = document.getElementById('term-stage')!;
        const xtermEl = stage.querySelector<HTMLElement>('.xterm');
        const tabItems = [...document.querySelectorAll<HTMLElement>('.term-tab')].map((el) => ({
          sessionId: el.dataset.sessionId || '',
          agentState: el.dataset.agentState || '',
          active: el.dataset.active === 'true',
        }));
        return {
          nativeActive: Boolean(w.modelcatTerminal?.isNativeRendererActive?.()),
          stageNativeAttr: stage.dataset.nativeRenderer || '',
          xtermDisplay: xtermEl ? getComputedStyle(xtermEl).display : 'missing',
          socketsCreated: (w.__testSockets ?? []).length,
          tabItems,
        };
      });

      assert.equal(initialState.nativeActive, true);
      assert.equal(initialState.stageNativeAttr, 'true');
      assert.equal(initialState.xtermDisplay, 'none', '.xterm DOM must be hidden in native mode');
      assert.equal(initialState.socketsCreated, 0, 'native mode must skip duplicate xterm.js WebSocket streaming');
      assert.equal(initialState.tabItems.length, 2, 'tabbar session list must stay alive in native mode');
      assert.equal(initialState.tabItems[0].agentState, 'working');
      assert.equal(initialState.tabItems[1].agentState, 'done');

      // Verify 1x1 slot geometry matches DOM .term-slot-body rect accurately.
      const sync1x1 = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload ?? null;
      });
      assert.ok(sync1x1 && sync1x1.slots.length === 1);
      assert.equal(sync1x1.slots[0].slotId, 'slot-0');
      assert.equal(sync1x1.slots[0].sessionId, 'sess-1');
      assert.equal(sync1x1.slots[0].focused, true);
      assert.ok(sync1x1.slots[0].width > 1000 && sync1x1.slots[0].height > 500);
      const widthBeforeDrawer = sync1x1.slots[0].width;

      // Open preview drawer -> slot width must shrink cleanly.
      await guestFrame.click('#term-files-btn');
      await page.waitForFunction((prevW: number) => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const last = syncs[syncs.length - 1]?.payload;
        return Boolean(last && last.slots[0] && last.slots[0].width < prevW - 200);
      }, widthBeforeDrawer);

      const widthWithDrawer = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload?.slots[0]?.width ?? 0;
      });
      assert.ok(widthWithDrawer > 400 && widthWithDrawer < widthBeforeDrawer - 200);

      // Resize viewport -> slot width updates cleanly.
      await page.setViewportSize({ width: 980, height: 700 });
      await page.waitForFunction((prevW: number) => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const last = syncs[syncs.length - 1]?.payload;
        return Boolean(last && last.slots[0] && last.slots[0].width < prevW - 80);
      }, widthWithDrawer);

      // Close preview drawer -> slot expands back.
      await guestFrame.click('#term-preview-close');
      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const last = syncs[syncs.length - 1]?.payload;
        return Boolean(last && last.slots[0] && last.slots[0].width > 900);
      });

      // Switch to 1x2 layout and attach sess-2 into slot 1 -> verify 2 side-by-side non-overlapping slot rects!
      await page.setViewportSize({ width: 1200, height: 760 });
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('button[data-layout-preset="1x2"]');
      // Attach sess-2 into slot 1 via empty slot attach pill
      await guestFrame.click('.term-slot[data-slot-index="1"] .term-slot-attach-pill[data-slot-attach-session="sess-2"]');

      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const last = syncs[syncs.length - 1]?.payload;
        return Boolean(last && !last.overlayBlocked && last.slots.length === 2);
      });

      const sync1x2 = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload ?? null;
      });
      assert.ok(sync1x2 && sync1x2.slots.length === 2);
      assert.equal(sync1x2.slots[0].slotId, 'slot-0');
      assert.equal(sync1x2.slots[0].sessionId, 'sess-1');
      assert.equal(sync1x2.slots[1].slotId, 'slot-1');
      assert.equal(sync1x2.slots[1].sessionId, 'sess-2');
      assert.ok(
        sync1x2.slots[1].x >= sync1x2.slots[0].x + sync1x2.slots[0].width,
        `expected side-by-side 1x2 slots without overlap: ${JSON.stringify(sync1x2.slots)}`,
      );
      assert.ok(Math.abs(sync1x2.slots[0].width - sync1x2.slots[1].width) < 10);

      // Live 1-click toggle from native -> web via layout menu switcher
      await guestFrame.click('#term-layout-btn');
      const switcherLabels = await guestFrame.evaluate(() => ({
        heading: document.getElementById('term-renderer-menu-heading')?.textContent?.trim() || '',
        nativeText: document.getElementById('term-renderer-opt-native')?.textContent?.trim() || '',
        webText: document.getElementById('term-renderer-opt-web')?.textContent?.trim() || '',
        nativeSelected: document.getElementById('term-renderer-opt-native')?.dataset.selected || '',
      }));
      assert.equal(switcherLabels.heading, '终端渲染引擎');
      assert.equal(switcherLabels.nativeText, '原生高性能（推荐）');
      assert.equal(switcherLabels.webText, '网页兼容模式');
      assert.equal(switcherLabels.nativeSelected, 'true');

      await guestFrame.click('#term-renderer-opt-web');

      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        return msgs.some((m) => m.type === 'native-terminal-detach-all');
      });

      const afterSwitchToWeb = await guestFrame.evaluate(async () => {
        const w = window as GuestHarnessWindow;
        await new Promise((r) => setTimeout(r, 40));
        const stage = document.getElementById('term-stage')!;
        const xtermEl = stage.querySelector<HTMLElement>('.xterm');
        const openSockets = (w.__testSockets ?? []).filter((s) => !s.closed && s.readyState === 1).length;
        return {
          nativeActive: Boolean(w.modelcatTerminal?.isNativeRendererActive?.()),
          stageNativeAttr: stage.dataset.nativeRenderer || '',
          xtermDisplay: xtermEl ? getComputedStyle(xtermEl).display : 'missing',
          openSockets,
          storedPref: localStorage.getItem('modelcat_terminal_renderer_v1'),
          sessionTabsRemaining: document.querySelectorAll('.term-slot[data-empty="false"]').length,
        };
      });

      assert.equal(afterSwitchToWeb.nativeActive, false);
      assert.equal(afterSwitchToWeb.stageNativeAttr, '');
      assert.notEqual(afterSwitchToWeb.xtermDisplay, 'none', '.xterm must be visible again in web mode');
      assert.equal(afterSwitchToWeb.openSockets, 2, 'xterm.js WS must resume for both running sessions');
      assert.equal(afterSwitchToWeb.storedPref, 'web');
      assert.equal(afterSwitchToWeb.sessionTabsRemaining, 2, 'switching renderer must never kill sessions');

      // Switch back to native -> suspends xterm WS & re-syncs native layout
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('#term-renderer-opt-native');

      const afterSwitchBackNative = await guestFrame.evaluate(() => {
        const w = window as GuestHarnessWindow;
        const openSockets = (w.__testSockets ?? []).filter((s) => !s.closed && s.readyState === 1).length;
        return {
          nativeActive: Boolean(w.modelcatTerminal?.isNativeRendererActive?.()),
          openSockets,
          storedPref: localStorage.getItem('modelcat_terminal_renderer_v1'),
        };
      });
      assert.equal(afterSwitchBackNative.nativeActive, true);
      assert.equal(afterSwitchBackNative.openSockets, 0, 'switching back to native must suspend xterm.js WS');
      assert.equal(afterSwitchBackNative.storedPref, 'native');

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('emits local overlayCutouts (overlayBlocked=false) for floating menus/popovers and overlayBlocked=true for full-screen overlays & page hide', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/embedded-wrapper.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-native.html'));
      assert.ok(guestFrame);

      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-capability',
          supported: true,
        });
      });
      await setupGuestSessions(guestFrame);
      // Provide multi-host roster so clicking `+` (#term-new-shell) opens #term-new-shell-menu!
      await guestFrame.evaluate(() => {
        (window as GuestHarnessWindow).modelcatTerminal!.setHostsRoster?.(
          [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'ssh-1', label: 'Mac mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
          ],
          'local',
        );
      });

      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const last = syncs[syncs.length - 1]?.payload;
        return Boolean(last && last.overlayBlocked === false && last.slots.length === 1);
      });

      const waitForOverlayBlocked = async (expected: boolean, label: string): Promise<void> => {
        try {
          await page.waitForFunction(
            (want: boolean) => {
              const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
              const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
              return syncs.length > 0 && Boolean(syncs[syncs.length - 1]?.payload?.overlayBlocked) === want;
            },
            expected,
            { timeout: 1500, polling: 10 },
          );
        } catch {
          const actual = await page.evaluate(() => {
            const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
            const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
            return syncs[syncs.length - 1]?.payload?.overlayBlocked;
          });
          assert.equal(actual, expected, label);
        }
      };

      const waitForCutoutCount = async (expectedCount: number, label: string): Promise<NativeSyncPayload> => {
        try {
          await page.waitForFunction(
            (wantCount: number) => {
              const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
              const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
              const last = syncs[syncs.length - 1]?.payload;
              return Boolean(last && last.overlayBlocked === false && (last.overlayCutouts?.length ?? 0) === wantCount);
            },
            expectedCount,
            { timeout: 1500, polling: 10 },
          );
        } catch {
          const last = await page.evaluate(() => {
            const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
            const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
            return syncs[syncs.length - 1]?.payload ?? null;
          });
          assert.fail(`${label}; latest sync=${JSON.stringify(last)}`);
        }
        return await page.evaluate(() => {
          const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
          const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
          return syncs[syncs.length - 1]!.payload!;
        });
      };

      // 1. Layout menu (#term-layout-menu): keeps overlayBlocked=false and synchronously emits cutout rect!
      const layoutCutoutImmediate = await guestFrame.evaluate(() => {
        const origPost = window.parent.postMessage.bind(window.parent);
        const immediateSyncs: Array<{ overlayBlocked?: boolean; overlayCutouts?: NativeCutoutRect[] }> = [];
        const patched = (msg: unknown, targetOrigin?: string) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'native-terminal-sync') {
            immediateSyncs.push((msg as { payload?: { overlayBlocked?: boolean; overlayCutouts?: NativeCutoutRect[] } }).payload ?? {});
          }
          origPost(msg, targetOrigin || '*');
        };
        window.parent.postMessage = patched as typeof window.parent.postMessage;
        try {
          document.getElementById('term-layout-btn')!.click();
          const menuRect = document.getElementById('term-layout-menu')!.getBoundingClientRect();
          const matched = immediateSyncs.find((p) => p.overlayBlocked === false && (p.overlayCutouts?.length ?? 0) === 1);
          return {
            matched: Boolean(matched),
            cutout: matched?.overlayCutouts?.[0] ?? null,
            menuRect: { left: menuRect.left, top: menuRect.top, width: menuRect.width, height: menuRect.height },
          };
        } finally {
          window.parent.postMessage = origPost;
        }
      });
      assert.equal(layoutCutoutImmediate.matched, true, 'layout menu must synchronously emit overlayBlocked=false with 1 cutout');
      assert.ok(
        layoutCutoutImmediate.cutout
        && layoutCutoutImmediate.cutout.width >= layoutCutoutImmediate.menuRect.width
        && layoutCutoutImmediate.cutout.height >= layoutCutoutImmediate.menuRect.height,
        `expected expanded layout menu cutout, got ${JSON.stringify(layoutCutoutImmediate)}`,
      );
      // Clicking Metal terminal (slot_focused event) must dismiss open #term-layout-menu & clear cutouts!
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { kind: 'slot_focused', slotId: 'slot-0', sessionId: 'sess-1' },
        });
      });
      await waitForCutoutCount(0, 'slot_focused must dismiss layout menu and clear overlayCutouts to []');
      assert.equal(
        await guestFrame.evaluate(() => document.getElementById('term-layout-menu')?.hidden),
        true,
        'layout menu must be hidden after slot_focused',
      );
      // Re-open layout menu and verify guest window blur also dismisses it (e.g. clicking desktop chrome)!
      await guestFrame.click('#term-layout-btn');
      await waitForCutoutCount(1, 're-opening layout menu must emit 1 cutout');
      await guestFrame.evaluate(() => window.dispatchEvent(new Event('blur')));
      await waitForCutoutCount(0, 'guest window blur must dismiss layout menu and clear overlayCutouts to []');
      assert.equal(
        await guestFrame.evaluate(() => document.getElementById('term-layout-menu')?.hidden),
        true,
        'layout menu must be hidden after guest window blur',
      );

      // 1b. New-shell (+) menu (#term-new-shell-menu): keeps overlayBlocked=false & emits cutout!
      await guestFrame.click('#term-new-shell');
      const newShellSync = await waitForCutoutCount(1, 'new-shell menu must emit overlayCutouts without blocking Metal');
      assert.equal(newShellSync.overlayBlocked, false);
      assert.ok((newShellSync.overlayCutouts?.[0]?.width ?? 0) > 80);
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { kind: 'slot_focused', slotId: 'slot-0', sessionId: 'sess-1' },
        });
      });
      await waitForCutoutCount(0, 'slot_focused must dismiss new-shell menu and clear overlayCutouts to []');
      assert.equal(
        await guestFrame.evaluate(() => document.getElementById('term-new-shell-menu')?.hidden),
        true,
        'new-shell menu must be hidden after slot_focused',
      );
      await guestFrame.click('#term-new-shell');
      await waitForCutoutCount(1, 're-opening new-shell menu must emit 1 cutout');
      await guestFrame.evaluate(() => window.dispatchEvent(new Event('blur')));
      await waitForCutoutCount(0, 'guest window blur must dismiss new-shell menu and clear overlayCutouts to []');

      // 2. Proxy popover (#term-proxy-popover): keeps overlayBlocked=false & emits cutout!
      await guestFrame.click('#term-info-proxy-badge');
      const proxySync = await waitForCutoutCount(1, 'proxy popover must emit overlayCutouts without blocking Metal');
      assert.equal(proxySync.overlayBlocked, false);
      assert.ok((proxySync.overlayCutouts?.[0]?.width ?? 0) > 120);
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { kind: 'slot_focused', slotId: 'slot-0', sessionId: 'sess-1' },
        });
      });
      await waitForCutoutCount(0, 'slot_focused must dismiss proxy popover and clear overlayCutouts to []');
      assert.equal(
        await guestFrame.evaluate(() => document.getElementById('term-proxy-popover')?.hidden),
        true,
        'proxy popover must be hidden after slot_focused',
      );
      await guestFrame.click('#term-info-proxy-badge');
      await waitForCutoutCount(1, 're-opening proxy popover must emit 1 cutout');
      await guestFrame.evaluate(() => window.dispatchEvent(new Event('blur')));
      await waitForCutoutCount(0, 'guest window blur must dismiss proxy popover and clear overlayCutouts to []');

      // 3. Quick Launch modal (#term-quick-launch): keeps live dimmed Metal terminal visible
      //    (overlayBlocked=false, overlayDimmed=true) with exact rounded cutout around .term-ql-card
      //    (zero halo), adds #term-ql-model-panel cutout when model dropdown opens, and tracks resizes!
      const qlOpenImmediate = await guestFrame.evaluate(() => {
        const origPost = window.parent.postMessage.bind(window.parent);
        const immediateSyncs: Array<{ overlayBlocked?: boolean; overlayDimmed?: boolean; overlayCutouts?: NativeCutoutRect[] }> = [];
        const patched = (msg: unknown, targetOrigin?: string) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'native-terminal-sync') {
            immediateSyncs.push(
              (msg as { payload?: { overlayBlocked?: boolean; overlayDimmed?: boolean; overlayCutouts?: NativeCutoutRect[] } }).payload ?? {},
            );
          }
          origPost(msg, targetOrigin || '*');
        };
        window.parent.postMessage = patched as typeof window.parent.postMessage;
        try {
          document.getElementById('term-quick-launch-btn')!.click();
          const card = document.querySelector<HTMLElement>('.term-ql-card')!;
          const cardRect = card.getBoundingClientRect();
          const backdropStyle = getComputedStyle(document.querySelector<HTMLElement>('.term-ql-backdrop')!);
          const matched = immediateSyncs.find(
            (p) => p.overlayBlocked === false && p.overlayDimmed === true && (p.overlayCutouts?.length ?? 0) === 1,
          );
          return {
            matched: Boolean(matched),
            anyBlocked: immediateSyncs.some((p) => p.overlayBlocked === true),
            cutout: matched?.overlayCutouts?.[0] ?? null,
            cardRect: { left: cardRect.left, top: cardRect.top, right: cardRect.right, bottom: cardRect.bottom },
            nativeBodyAttr: document.body.dataset.nativeTerminal || '',
            backdropFilter: backdropStyle.backdropFilter || '',
            backdropBg: backdropStyle.backgroundColor || '',
          };
        } finally {
          window.parent.postMessage = origPost;
        }
      });
      assert.equal(qlOpenImmediate.matched, true, 'Quick Launch must synchronously emit overlayBlocked=false, overlayDimmed=true, and 1 card cutout');
      assert.equal(qlOpenImmediate.anyBlocked, false, 'Quick Launch must NOT emit an intermediate overlayBlocked=true frame');
      assert.equal(qlOpenImmediate.nativeBodyAttr, 'true', 'body[data-native-terminal="true"] must be set in native mode');
      assert.equal(qlOpenImmediate.backdropFilter, 'none', '.term-ql-backdrop must disable backdrop-filter in native mode');
      assert.ok(qlOpenImmediate.cutout);
      assert.equal(qlOpenImmediate.cutout.radius, 12);
      assert.equal(qlOpenImmediate.cutout.x, Math.max(0, Math.floor(qlOpenImmediate.cardRect.left)));
      assert.equal(qlOpenImmediate.cutout.y, Math.max(0, Math.floor(qlOpenImmediate.cardRect.top)));
      assert.equal(qlOpenImmediate.cutout.width, Math.ceil(qlOpenImmediate.cardRect.right) - qlOpenImmediate.cutout.x);
      assert.equal(qlOpenImmediate.cutout.height, Math.ceil(qlOpenImmediate.cardRect.bottom) - qlOpenImmediate.cutout.y);

      // Opening model dropdown inside Quick Launch adds #term-ql-model-panel cutout (radius 10)!
      await guestFrame.click('#term-ql-model-trigger');
      const qlWithModelSync = await waitForCutoutCount(2, 'opening #term-ql-model-panel must emit 2 cutouts (card + model panel)');
      assert.equal(qlWithModelSync.overlayBlocked, false);
      assert.equal(qlWithModelSync.overlayDimmed, true);
      assert.equal(qlWithModelSync.overlayCutouts?.[1]?.radius, 10);
      await guestFrame.click('#term-ql-model-trigger');
      const qlAfterModelClose = await waitForCutoutCount(1, 'closing #term-ql-model-panel must restore 1 card cutout');
      assert.equal(qlAfterModelClose.overlayDimmed, true);

      // Dynamic card height change (e.g. error banner shown) must update the card cutout height!
      const heightBeforeBanner = qlAfterModelClose.overlayCutouts![0].height;
      await guestFrame.evaluate(() => {
        const errEl = document.getElementById('term-ql-error')!;
        errEl.textContent = '示例错误提示：目录不可写，请重新选择工作目录以测试卡片高度自适应';
        errEl.hidden = false;
      });
      await page.waitForFunction(
        (prevH: number) => {
          const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
          const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
          const last = syncs[syncs.length - 1]?.payload;
          return Boolean(last && last.overlayDimmed === true && (last.overlayCutouts?.[0]?.height ?? 0) > prevH + 4);
        },
        heightBeforeBanner,
        { timeout: 1500, polling: 10 },
      );

      // Closing Quick Launch clears overlayDimmed & overlayCutouts!
      await guestFrame.click('#term-ql-close');
      const qlClosedSync = await waitForCutoutCount(0, 'closing quick launch must clear cutouts');
      assert.equal(qlClosedSync.overlayBlocked, false);
      assert.equal(qlClosedSync.overlayDimmed, false);

      // 4. Jump Palette modal (#term-jump-palette): keeps live dimmed Metal terminal visible
      //    (overlayBlocked=false, overlayDimmed=true) with exact rounded cutout around .term-jp-card!
      const jpOpenImmediate = await guestFrame.evaluate(() => {
        const origPost = window.parent.postMessage.bind(window.parent);
        const immediateSyncs: Array<{ overlayBlocked?: boolean; overlayDimmed?: boolean; overlayCutouts?: NativeCutoutRect[] }> = [];
        const patched = (msg: unknown, targetOrigin?: string) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'native-terminal-sync') {
            immediateSyncs.push(
              (msg as { payload?: { overlayBlocked?: boolean; overlayDimmed?: boolean; overlayCutouts?: NativeCutoutRect[] } }).payload ?? {},
            );
          }
          origPost(msg, targetOrigin || '*');
        };
        window.parent.postMessage = patched as typeof window.parent.postMessage;
        try {
          document.getElementById('term-jump-btn')!.click();
          const card = document.querySelector<HTMLElement>('.term-jp-card')!;
          const cardRect = card.getBoundingClientRect();
          const backdropStyle = getComputedStyle(document.querySelector<HTMLElement>('.term-jp-backdrop')!);
          const matched = immediateSyncs.find(
            (p) => p.overlayBlocked === false && p.overlayDimmed === true && (p.overlayCutouts?.length ?? 0) === 1,
          );
          return {
            matched: Boolean(matched),
            anyBlocked: immediateSyncs.some((p) => p.overlayBlocked === true),
            cutout: matched?.overlayCutouts?.[0] ?? null,
            cardRect: { left: cardRect.left, top: cardRect.top, right: cardRect.right, bottom: cardRect.bottom },
            backdropFilter: backdropStyle.backdropFilter || '',
            backdropBg: backdropStyle.backgroundColor || '',
          };
        } finally {
          window.parent.postMessage = origPost;
        }
      });
      assert.equal(jpOpenImmediate.matched, true, 'Jump Palette must synchronously emit overlayBlocked=false, overlayDimmed=true, and 1 card cutout');
      assert.equal(jpOpenImmediate.anyBlocked, false, 'Jump Palette must NOT emit an intermediate overlayBlocked=true frame');
      assert.equal(jpOpenImmediate.backdropFilter, 'none', '.term-jp-backdrop must disable backdrop-filter in native mode');
      assert.equal(jpOpenImmediate.backdropBg, 'rgba(0, 0, 0, 0.44)', '.term-jp-backdrop dark dim must match native CoreAnimation scrim');
      assert.ok(jpOpenImmediate.cutout);
      assert.equal(jpOpenImmediate.cutout.radius, 12);
      assert.equal(jpOpenImmediate.cutout.x, Math.max(0, Math.floor(jpOpenImmediate.cardRect.left)));
      assert.equal(jpOpenImmediate.cutout.y, Math.max(0, Math.floor(jpOpenImmediate.cardRect.top)));
      assert.equal(jpOpenImmediate.cutout.width, Math.ceil(jpOpenImmediate.cardRect.right) - jpOpenImmediate.cutout.x);
      assert.equal(jpOpenImmediate.cutout.height, Math.ceil(jpOpenImmediate.cardRect.bottom) - jpOpenImmediate.cutout.y);

      await guestFrame.click('.term-jp-backdrop', { position: { x: 12, y: 12 } });
      const jpClosedSync = await waitForCutoutCount(0, 'closing jump palette via backdrop must clear cutouts');
      assert.equal(jpClosedSync.overlayBlocked, false);
      assert.equal(jpClosedSync.overlayDimmed, false);

      // 5. Real Preview Lightbox (open image via open_file -> click 全屏预览 -> close lightbox)
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'open_file', path: '/Users/dev/project-a/shot.png', sessionId: 'sess-1' },
        });
      });
      await guestFrame.waitForFunction(() =>
        Boolean(document.querySelector('#term-preview-mode-actions button[data-preview-action="fullscreen"]')),
      );
      await guestFrame.click('#term-preview-mode-actions button[data-preview-action="fullscreen"]');
      await waitForOverlayBlocked(true, 'preview lightbox must block native overlay immediately');
      const lightboxSync = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload ?? null;
      });
      assert.equal(lightboxSync?.overlayDimmed, false, 'fullscreen lightbox must have overlayDimmed=false');
      assert.deepEqual(lightboxSync?.overlayCutouts ?? [], [], 'fullscreen lightbox must emit empty overlayCutouts');
      await guestFrame.click('#term-lightbox-close');
      await waitForOverlayBlocked(false, 'closing preview lightbox must unblock native overlay');

      // 5b. Preview File Fullscreen (#term-file-fullscreen) -> overlayBlocked=true
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'open_file', path: '/Users/dev/project-a/README.md', sessionId: 'sess-1' },
        });
      });
      await guestFrame.waitForFunction(() =>
        Boolean(document.querySelector('#term-preview-mode-actions button[data-preview-action="file-fullscreen"]')),
      );
      await guestFrame.click('#term-preview-mode-actions button[data-preview-action="file-fullscreen"]');
      await waitForOverlayBlocked(true, 'file fullscreen overlay must block native overlay immediately');
      await guestFrame.click('#term-fs-close');
      await waitForOverlayBlocked(false, 'closing file fullscreen overlay must unblock native overlay');

      // Also verify open guest <dialog> blocks native overlay immediately
      await guestFrame.evaluate(() => {
        const dlg = document.createElement('dialog');
        dlg.id = 'test-guest-dialog';
        document.body.append(dlg);
        dlg.showModal();
      });
      await waitForOverlayBlocked(true, 'open guest <dialog> must block native overlay immediately');
      await guestFrame.evaluate(() => {
        const dlg = document.getElementById('test-guest-dialog') as HTMLDialogElement | null;
        dlg?.close();
        dlg?.remove();
      });
      await waitForOverlayBlocked(false, 'closing guest <dialog> must unblock native overlay');

      // 6. Page hide (onHide) -> synchronous overlayBlocked=true, onShow -> false
      const hideSyncImmediate = await guestFrame.evaluate(() => {
        const origPost = window.parent.postMessage.bind(window.parent);
        const immediateSyncs: Array<{ overlayBlocked?: boolean }> = [];
        const patched = (msg: unknown, targetOrigin?: string) => {
          if (msg && typeof msg === 'object' && (msg as { type?: string }).type === 'native-terminal-sync') {
            immediateSyncs.push((msg as { payload?: { overlayBlocked?: boolean } }).payload ?? {});
          }
          origPost(msg, targetOrigin || '*');
        };
        window.parent.postMessage = patched as typeof window.parent.postMessage;
        try {
          (window as GuestHarnessWindow).modelcatTerminal!.onHide();
          return immediateSyncs.some((p) => p.overlayBlocked === true);
        } finally {
          window.parent.postMessage = origPost;
        }
      });
      assert.equal(hideSyncImmediate, true, 'onHide must post overlayBlocked=true synchronously without waiting for rAF');
      await waitForOverlayBlocked(true, 'onHide must synchronously block native overlay');
      await guestFrame.evaluate(() => {
        (window as GuestHarnessWindow).modelcatTerminal!.onShow();
      });
      await waitForOverlayBlocked(false, 'onShow must unblock native overlay');

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('handles round-trip host events (slot_focused, open_file, open_url, shortcut) and forwards toolbar actions', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/embedded-wrapper.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-native.html'));
      assert.ok(guestFrame);

      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-capability',
          supported: true,
        });
      });
      await setupGuestSessions(guestFrame);

      // Put sess-1 and sess-2 in a 1x2 split first so we can test slot_focused & pane_dir!
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('button[data-layout-preset="1x2"]');
      await guestFrame.click('.term-slot[data-slot-index="1"] .term-slot-attach-pill[data-slot-attach-session="sess-2"]');

      // 1. slot_focused on slot-0 -> focuses slot 0 without echo ping-pong
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__parentMessages!.length = 0;
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'slot_focused', slotId: 'slot-0', sessionId: 'sess-1' },
        });
      });
      await guestFrame.waitForFunction(() => {
        const s0 = document.querySelector<HTMLElement>('.term-slot[data-slot-index="0"]');
        return s0?.dataset.focused === 'true';
      });
      const focusEchoCount = await page.evaluate(() =>
        ((window as ParentWrapperWindow).__parentMessages ?? []).filter((m) => m.type === 'native-terminal-focus').length,
      );
      assert.equal(focusEchoCount, 0, 'slot_focused must not ping-pong native-terminal-focus back to host');

      // 2. shortcut pane_dir right -> focuses slot 1 & acknowledges sess-2 (done -> idle)
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'shortcut', action: 'pane_dir', dir: 'right' },
        });
      });
      await guestFrame.waitForFunction(() => {
        const s1 = document.querySelector<HTMLElement>('.term-slot[data-slot-index="1"]');
        return s1?.dataset.focused === 'true';
      });

      // 3. open_file event -> opens preview drawer with README.md content!
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'open_file', path: '/Users/dev/project-a/README.md', sessionId: 'sess-1' },
        });
      });
      await guestFrame.waitForFunction(() => {
        const drawer = document.getElementById('term-preview-drawer');
        const fname = document.getElementById('term-preview-filename');
        const content = document.getElementById('term-preview-content');
        return Boolean(
          drawer?.dataset.open === 'true'
          && fname?.textContent === 'README.md'
          && (content?.textContent || '').includes('Preview OK!'),
        );
      });

      // 4. open_url event -> posts open-external-url to parent host
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'open_url', url: 'https://modelcat.example.com/docs' },
        });
      });
      await page.waitForFunction(() =>
        ((window as ParentWrapperWindow).__parentMessages ?? []).some(
          (m) => m.type === 'open-external-url' && m.url === 'https://modelcat.example.com/docs',
        ),
      );

      // 5. Toolbar actions (clear, zoom_in, find) forward native-terminal-action
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__parentMessages!.length = 0;
      });
      await guestFrame.click('.term-slot[data-slot-index="1"] button[data-slot-action="clear"]');
      await guestFrame.evaluate(() => {
        const w = window as GuestHarnessWindow;
        w.modelcatTerminal!.handleShortcutAction!('zoom_in');
        w.modelcatTerminal!.handleShortcutAction!('find');
      });
      const actionsForwarded = await page.evaluate(() =>
        ((window as ParentWrapperWindow).__parentMessages ?? [])
          .filter((m) => m.type === 'native-terminal-action')
          .map((m) => String((m.payload as Record<string, unknown> | undefined)?.action || '')),
      );
      assert.deepEqual(actionsForwarded, ['clear', 'zoom_in', 'find']);

      // 5b. paste_image event with base64 PNG uploads to /api/terminal/clipboard-image & forwards atomic paste_text path without scroll/focus spam!
      // Close the preview drawer first so we verify the no-flash native paste path (drawer closed).
      await guestFrame.click('#term-preview-detail-close');
      await guestFrame.waitForFunction(() => document.getElementById('term-preview-drawer')?.dataset.open === 'false');
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__parentMessages!.length = 0;
        const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGMAAQAABQABDQottAAAAABJRU5ErkJggg==';
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'paste_image', base64: tinyPngBase64, mime: 'image/png', fileName: 'shot.png' },
        });
      });
      await page.waitForFunction(() =>
        ((window as ParentWrapperWindow).__parentMessages ?? []).some(
          (m) =>
            m.type === 'native-terminal-action'
            && (m.payload as Record<string, unknown> | undefined)?.action === 'paste_text'
            && String((m.payload as Record<string, unknown> | undefined)?.data || '').includes('/tmp/clipboard-images/pasted-native.png'),
        ),
      );
      // Wait 2 animation frames to verify no delayed rAF scroll_to_bottom / native-terminal-focus storm fires.
      await guestFrame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const pastePostMessages = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages ?? [];
        return {
          pasteTextCount: msgs.filter(
            (m) => m.type === 'native-terminal-action' && (m.payload as Record<string, unknown> | undefined)?.action === 'paste_text',
          ).length,
          scrollToBottomCount: msgs.filter(
            (m) => m.type === 'native-terminal-action' && (m.payload as Record<string, unknown> | undefined)?.action === 'scroll_to_bottom',
          ).length,
          focusCount: msgs.filter((m) => m.type === 'native-terminal-focus').length,
        };
      });
      assert.equal(pastePostMessages.pasteTextCount, 1, 'paste_image must emit a single atomic paste_text action');
      assert.equal(pastePostMessages.scrollToBottomCount, 0, 'native image paste must NOT emit redundant scroll_to_bottom');
      assert.equal(pastePostMessages.focusCount, 0, 'native image paste must NOT emit redundant native-terminal-focus');

      // 6. shortcut close_tab closes focused session (sess-2) & collapses split cleanly
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'shortcut', action: 'close_tab' },
        });
      });
      await guestFrame.waitForFunction(() => {
        const w = window as GuestHarnessWindow;
        return (w.__testSessions?.length ?? 0) === 1 && w.__testSessions?.[0]?.id === 'sess-1';
      });

      // 7. shortcut tab_number switches workspace tab when 2 workspaces exist
      await guestFrame.evaluate(async () => {
        const w = window as GuestHarnessWindow;
        const s3 = {
          id: 'sess-3',
          title: 'Shell 3',
          tool_kind: 'shell',
          cwd: '/tmp/ws3',
          status: 'running',
          agent_state: 'idle',
          proxy_enabled: false,
        };
        w.__testSessions!.push(s3);
        w.modelcatTerminal!.attachSession(s3);
      });
      await guestFrame.waitForFunction(() => document.querySelectorAll('.term-tab').length === 2);
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__sendToGuest!({
          type: 'native-terminal-event',
          event: { type: 'shortcut', action: 'tab_number', tabIndex: 1 },
        });
      });
      await guestFrame.waitForFunction(() => {
        const firstTab = document.querySelectorAll<HTMLElement>('.term-tab')[0];
        return firstTab?.dataset.active === 'true';
      });

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('desktop host translates slot coordinates, resolves local/SSH tokens, blocks host overlays, forwards events, and syncs Settings toggle', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    const localOrigin = `http://127.0.0.1:${guestPort}`;
    const sshOrigin = `http://127.0.0.1:${sshPort}`;

    try {
      await page.addInitScript(
        (cfg: { localOrigin: string; localPort: number; sshOrigin: string; sshPort: number }) => {
          if (window.self !== window.top) return;
          const mock: DesktopNativeMockState = {
            supported: true,
            syncCalls: [],
            focusCalls: [],
            actionCalls: [],
            detachAllCalls: 0,
            tauriListeners: {},
            sshConnected: false,
            sshOrigin: cfg.sshOrigin,
            sshToken: 'ssh-secret-token',
          };
          (window as unknown as Record<string, unknown>).__DESKTOP_NATIVE_MOCK__ = mock;
          (window as unknown as Record<string, unknown>).__TAURI__ = {
            event: {
              listen: async (name: string, handler: (ev: { payload: unknown }) => void) => {
                if (!mock.tauriListeners[name]) mock.tauriListeners[name] = [];
                mock.tauriListeners[name].push(handler);
                return () => {};
              },
            },
            core: {
              invoke: async (cmd: string, args?: Record<string, unknown>) => {
                switch (cmd) {
                  case 'host_native_terminal_supported':
                    return mock.supported;
                  case 'host_native_terminal_sync_layout':
                    if (args?.payload) mock.syncCalls.push(args.payload as NativeSyncPayload);
                    if ((mock as unknown as { syncDelayMs?: number }).syncDelayMs) {
                      (mock as unknown as { syncInFlightCount?: number }).syncInFlightCount =
                        ((mock as unknown as { syncInFlightCount?: number }).syncInFlightCount || 0) + 1;
                      try {
                        await new Promise((r) => setTimeout(r, (mock as unknown as { syncDelayMs?: number }).syncDelayMs));
                      } finally {
                        (mock as unknown as { syncInFlightCount?: number }).syncInFlightCount =
                          Math.max(0, ((mock as unknown as { syncInFlightCount?: number }).syncInFlightCount || 1) - 1);
                      }
                    }
                    return null;
                  case 'host_native_terminal_focus':
                    mock.focusCalls.push(String(args?.slotId ?? ''));
                    return null;
                  case 'host_native_terminal_action':
                    if (args?.payload) mock.actionCalls.push(args.payload as Record<string, unknown>);
                    return null;
                  case 'host_native_terminal_detach_all':
                    mock.detachAllCalls += 1;
                    return null;
                  case 'desktop_appearance':
                    return 'light';
                  case 'desktop_menu_bar':
                    return { enabled: true, supported: true };
                  case 'desktop_update_menu_bar_status':
                    return null;
                  case 'host_target_get':
                  case 'host_start_local':
                    return {
                      mode: 'local_host',
                      active_url: cfg.localOrigin,
                      token: 'local-secret-token',
                      bind: `127.0.0.1:${cfg.localPort}`,
                      healthy: true,
                    };
                  case 'ssh_hosts_list':
                    return {
                      hosts: [
                        {
                          id: 'ssh-1',
                          name: 'Mac mini',
                          ssh_target: 'macmini',
                          has_saved_token: true,
                          connected: mock.sshConnected,
                          local_port: mock.sshConnected ? cfg.sshPort : null,
                          active_origin: mock.sshConnected ? cfg.sshOrigin : null,
                        },
                      ],
                      active_host_id: mock.sshConnected ? 'ssh-1' : null,
                      active_origin: mock.sshConnected ? cfg.sshOrigin : null,
                      connected: mock.sshConnected,
                      error: null,
                      ssh_aliases: ['macmini'],
                    };
                  case 'ssh_host_connect':
                    mock.sshConnected = true;
                    return {
                      host_id: 'ssh-1',
                      name: 'Mac mini',
                      ssh_target: 'macmini',
                      origin: cfg.sshOrigin,
                      token: mock.sshToken,
                      remote_port: 19701,
                      local_port: cfg.sshPort,
                    };
                  case 'ssh_host_disconnect':
                    mock.sshConnected = false;
                    return { hosts: [], active_host_id: null, active_origin: null, connected: false, ssh_aliases: [] };
                  case 'host_update_check':
                    return { current_version: '0.3.0', latest_version: '0.3.0', update_available: false, can_apply: false, platform_supported: true };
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
                    return null;
                }
              },
            },
          };
        },
        { localOrigin, localPort: guestPort, sshOrigin, sshPort },
      );

      await page.goto(`http://127.0.0.1:${port}/vm.html?page=terminal`, { waitUntil: 'load' });
      await page.waitForFunction(() => document.body.hasAttribute('data-guest-visible'));
      // Wait for docking animation to settle so overlayBlocked can become false.
      await page.waitForFunction(() => Boolean(document.getElementById('docking-overlay')?.hidden), undefined, {
        timeout: 6000,
        polling: 25,
      });

      const localFrame = page.frames().find((f) => f.url().startsWith(localOrigin));
      assert.ok(localFrame, 'expected local guest iframe');

      // Verify host sent native-terminal-capability { supported: true, renderer: 'native', showFpsHud: false } to guest
      const guestReceivedCap = await localFrame.evaluate(() => {
        const msgs = (window as unknown as { __receivedHostMessages: Array<Record<string, unknown>> }).__receivedHostMessages;
        return msgs.find((m) => m.type === 'native-terminal-capability') ?? null;
      });
      assert.deepEqual(guestReceivedCap, {
        type: 'native-terminal-capability',
        supported: true,
        renderer: 'native',
        showFpsHud: false,
      });

      // Guest sends iframe-local slot rect (10, 20, 500, 400) -> host must translate by guest.getBoundingClientRect()
      const guestOffset = await page.evaluate(() => {
        const r = document.getElementById('workspace-frame')!.getBoundingClientRect();
        return { left: r.left, top: r.top };
      });
      assert.ok(guestOffset.left > 100, `expected sidebar offset on guest iframe, got left=${guestOffset.left}`);

      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
      });

      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls.some((c) => c.slots.length === 1 && !c.overlayBlocked);
      });

      const localSync = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls[m.syncCalls.length - 1];
      });
      assert.equal(localSync.controlBaseUrl, localOrigin);
      assert.equal(localSync.controlToken, 'local-secret-token');
      assert.equal(localSync.overlayBlocked, false);
      assert.ok(Math.abs(localSync.slots[0].x - (10 + guestOffset.left)) < 1);
      assert.ok(Math.abs(localSync.slots[0].y - (20 + guestOffset.top)) < 1);

      // Guest sends overlayDimmed=true (e.g. Quick Launch / Jump Palette open):
      // host forwards overlayDimmed=true with overlayBlocked=false and suppresses host_native_terminal_focus!
      await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        m.focusCalls.length = 0;
      });
      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              overlayDimmed: true,
              overlayCutouts: [],
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
        window.parent.postMessage({ type: 'native-terminal-focus', slotId: 'slot-0', sessionId: 'sess-local' }, '*');
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(last && last.overlayBlocked === false && last.overlayDimmed === true);
      });
      const focusCallsWhileDimmed = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.focusCalls.length;
      });
      assert.equal(focusCallsWhileDimmed, 0, 'desktop host must suppress host_native_terminal_focus while overlayDimmed=true');

      // Clear overlayDimmed before continuing
      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              overlayDimmed: false,
              overlayCutouts: [],
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(last && last.overlayBlocked === false && last.overlayDimmed === false);
      });

      // Opening SSH dropdown menu keeps overlayBlocked=false and emits non-empty overlayCutouts
      // containing #sidebar-host-menu's expanded rect; closing it clears overlayCutouts to []!
      await page.click('#sidebar-host-switcher');
      const sshMenuCutoutState = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const latest = m.syncCalls[m.syncCalls.length - 1];
        const menuRect = document.getElementById('sidebar-host-menu')!.getBoundingClientRect();
        return {
          overlayBlocked: latest?.overlayBlocked,
          cutouts: latest?.overlayCutouts ?? [],
          menuRect: { left: menuRect.left, top: menuRect.top, right: menuRect.right, bottom: menuRect.bottom, width: menuRect.width, height: menuRect.height },
        };
      });
      assert.equal(sshMenuCutoutState.overlayBlocked, false, 'opening host SSH switcher menu must NOT blank Native Metal');
      assert.equal(sshMenuCutoutState.cutouts.length, 1, 'opening #sidebar-host-menu must emit 1 host overlayCutout');
      assert.ok(
        sshMenuCutoutState.cutouts[0].x <= sshMenuCutoutState.menuRect.left
        && sshMenuCutoutState.cutouts[0].y <= sshMenuCutoutState.menuRect.top
        && sshMenuCutoutState.cutouts[0].x + sshMenuCutoutState.cutouts[0].width >= sshMenuCutoutState.menuRect.right
        && sshMenuCutoutState.cutouts[0].y + sshMenuCutoutState.cutouts[0].height >= sshMenuCutoutState.menuRect.bottom,
        `expected cutout to cover #sidebar-host-menu rect, got ${JSON.stringify(sshMenuCutoutState)}`,
      );

      // Guest overlayCutouts must be translated by (guestRect.left, guestRect.top) and merged AFTER
      // desktop host cutouts so host chrome (#sidebar-host-menu) always takes priority!
      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              overlayCutouts: [{ x: 30, y: 40, width: 180, height: 120, radius: 12 }],
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(last && !last.overlayBlocked && (last.overlayCutouts?.length ?? 0) === 2);
      });
      const mergedCutouts = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls[m.syncCalls.length - 1]?.overlayCutouts ?? [];
      });
      assert.equal(mergedCutouts.length, 2);
      assert.deepEqual(mergedCutouts[0], sshMenuCutoutState.cutouts[0], 'desktop host cutout must be prioritized ahead of guest cutouts');
      assert.ok(Math.abs(mergedCutouts[1].x - (30 + guestOffset.left)) < 1, 'guest cutout x must be translated by guestRect.left');
      assert.ok(Math.abs(mergedCutouts[1].y - (40 + guestOffset.top)) < 1, 'guest cutout y must be translated by guestRect.top');

      // Flooding 16 guest cutouts must NEVER evict #sidebar-host-menu's desktop host cutout!
      await localFrame.evaluate(() => {
        const flood = Array.from({ length: 16 }, (_, idx) => ({
          x: 20 + idx * 12,
          y: 30 + idx * 6,
          width: 64,
          height: 48,
          radius: 8,
        }));
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              overlayCutouts: flood,
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(last && !last.overlayBlocked && (last.overlayCutouts?.length ?? 0) === 16);
      });
      const floodCutouts = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls[m.syncCalls.length - 1]?.overlayCutouts ?? [];
      });
      assert.equal(floodCutouts.length, 16, 'merged cutouts must still respect MAX_OVERLAY_CUTOUTS=16');
      assert.deepEqual(
        floodCutouts[0],
        sshMenuCutoutState.cutouts[0],
        '16 guest cutouts must NOT evict #sidebar-host-menu desktop host cutout',
      );
      assert.ok(Math.abs(floodCutouts[1].x - (20 + guestOffset.left)) < 1);

      // Clear guest cutouts, then fire native slot_focused -> must automatically dismiss #sidebar-host-menu & clear cutouts!
      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              overlayCutouts: [],
              theme: 'light',
              fontSize: 14,
              slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 20, width: 500, height: 400, focused: true }],
            },
          },
          '*',
        );
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(last && !last.overlayBlocked && (last.overlayCutouts?.length ?? 0) === 1);
      });
      await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        for (const fn of m.tauriListeners['native-terminal-event'] ?? []) {
          fn({ payload: { kind: 'slot_focused', hostId: 'local', slotId: 'slot-0', sessionId: 'sess-local' } });
        }
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        const menu = document.getElementById('sidebar-host-menu');
        return Boolean(
          menu?.hidden
          && last
          && !last.overlayBlocked
          && Array.isArray(last.overlayCutouts)
          && last.overlayCutouts.length === 0,
        );
      });
      // Re-open #sidebar-host-menu for the SSH switch step below
      await page.click('#sidebar-host-switcher');

      // Forward native-terminal-event from Tauri event bus -> guest receives it!
      await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        for (const fn of m.tauriListeners['native-terminal-event'] ?? []) {
          fn({ payload: { type: 'open_url', url: 'https://tauri.example.com' } });
        }
      });
      await localFrame.waitForFunction(() => {
        const msgs = (window as unknown as { __receivedHostMessages: Array<Record<string, unknown>> }).__receivedHostMessages;
        return msgs.some((m) => m.type === 'native-terminal-event');
      });

      // Switch to SSH Remote host while on Terminal page -> Unified Multi-Host Terminal keeps
      // localFrame mounted with ZERO reload/detach, sends modelcat:hosts-updated, and forwards
      // mixed per-slot hostId ('local' + 'ssh-1') to host_native_terminal_sync!
      await page.click('#sidebar-host-menu button[data-ssh-host-id="ssh-1"]');
      await localFrame.waitForFunction(() => {
        const msgs = (window as unknown as { __receivedHostMessages: Array<Record<string, unknown>> }).__receivedHostMessages;
        return msgs.some((m) => m.type === 'modelcat:hosts-updated' && m.activeHostId === 'ssh-1');
      }, undefined, { timeout: 6000, polling: 25 });

      const frameSrcAfterSshConnect = await page.evaluate(() => {
        const frame = document.getElementById('workspace-frame') as HTMLIFrameElement | null;
        return frame?.src || '';
      });
      assert.ok(
        frameSrcAfterSshConnect.startsWith(localOrigin),
        `terminal page must stay on local origin for unified multi-host tabs, got: ${frameSrcAfterSshConnect}`,
      );

      await localFrame.evaluate(() => {
        window.parent.postMessage(
          {
            type: 'native-terminal-sync',
            payload: {
              enabled: true,
              overlayBlocked: false,
              theme: 'dark',
              fontSize: 13,
              slots: [
                { slotId: 'slot-0', hostId: 'local', sessionId: 'sess-local', x: 0, y: 0, width: 300, height: 420, focused: false },
                { slotId: 'slot-1', hostId: 'ssh-1', sessionId: 'sess-ssh', x: 304, y: 0, width: 300, height: 420, focused: true },
              ],
            },
          },
          '*',
        );
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const last = m.syncCalls[m.syncCalls.length - 1];
        return Boolean(
          last
          && last.slots.length === 2
          && (last.slots[0] as unknown as { hostId?: string }).hostId === 'local'
          && (last.slots[1] as unknown as { hostId?: string }).hostId === 'ssh-1',
        );
      });

      // Navigate to Desktop Settings -> 通用: immediately blocks native overlay & renders 终端渲染引擎 switcher!
      await page.evaluate(() => {
        (window as unknown as { modelcatOpenPage?: (dest: string) => void }).modelcatOpenPage?.('settings');
      });
      await page.click('#settings-tab-general');

      const settingsRowState = await page.evaluate(() => {
        const row = document.getElementById('native-terminal-renderer-row')!;
        const title = document.getElementById('native-terminal-renderer-title')!;
        const nativeRadio = document.querySelector<HTMLInputElement>('#native-terminal-renderer input[value="native"]')!;
        const webRadio = document.querySelector<HTMLInputElement>('#native-terminal-renderer input[value="web"]')!;
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return {
          rowHidden: row.hidden,
          titleText: (title.textContent || '').trim(),
          nativeChecked: nativeRadio.checked,
          webChecked: webRadio.checked,
          detachCallsBefore: m.detachAllCalls,
          latestBlocked: m.syncCalls[m.syncCalls.length - 1]?.overlayBlocked,
        };
      });
      assert.equal(settingsRowState.rowHidden, false);
      assert.equal(settingsRowState.titleText, '终端渲染引擎');
      assert.equal(settingsRowState.nativeChecked, true);
      assert.equal(settingsRowState.latestBlocked, true, 'navigating to Settings must block native overlay');

      // Toggle FPS HUD inside collapsed 高级设置 -> persists, notifies guest, and syncs showFpsHud to native host
      await page.click('#host-advanced-panel > summary');
      await page.click('#terminal-fps-hud');
      const afterFpsOn = await page.evaluate(() => {
        const toggle = document.getElementById('terminal-fps-hud') as HTMLInputElement;
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        const latestSync = m.syncCalls[m.syncCalls.length - 1] as (NativeSyncPayload & { showFpsHud?: boolean }) | undefined;
        return {
          checked: toggle.checked,
          stored: localStorage.getItem('modelcat_terminal_fps_hud_v1'),
          latestShowFpsHud: latestSync?.showFpsHud,
        };
      });
      assert.equal(afterFpsOn.checked, true);
      assert.equal(afterFpsOn.stored, 'true');
      assert.equal(afterFpsOn.latestShowFpsHud, true);

      const guestSawFpsOn = await localFrame.evaluate(() => {
        const msgs = (window as unknown as { __receivedHostMessages: Array<Record<string, unknown>> }).__receivedHostMessages;
        return msgs.some((m) => m.type === 'terminal-fps-hud' && m.enabled === true);
      });
      assert.equal(guestSawFpsOn, true);

      // Guest toggles FPS HUD back off (e.g. via layout menu or Cmd+Option+F) -> syncs back to Settings & localStorage
      await localFrame.evaluate(() => {
        window.parent.postMessage({ type: 'terminal-fps-hud-toggle', enabled: false }, '*');
      });
      await page.waitForFunction(() => {
        const toggle = document.getElementById('terminal-fps-hud') as HTMLInputElement | null;
        return Boolean(toggle && !toggle.checked && localStorage.getItem('modelcat_terminal_fps_hud_v1') === 'false');
      });

      // Finding #3: Back-to-back liveResizing=true -> intermediate frames -> liveResizing=false
      // MUST send strictly monotonic `seq` values and coalesce intermediate frames while an IPC
      // is in flight so `liveResizing=false` always arrives strictly last!
      await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState & { syncDelayMs?: number } }).__DESKTOP_NATIVE_MOCK__;
        m.syncCalls.length = 0;
        m.syncDelayMs = 40;
      });
      await localFrame.evaluate(() => {
        const base = {
          enabled: true,
          overlayBlocked: false,
          theme: 'light',
          fontSize: 13,
          slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 10, width: 400, height: 300, focused: true, visible: true }],
        };
        window.parent.postMessage({ type: 'native-terminal-sync', payload: { ...base, liveResizing: true } }, '*');
        window.parent.postMessage({ type: 'native-terminal-sync', payload: { ...base, liveResizing: true, slots: [{ ...base.slots[0], width: 420 }] } }, '*');
        window.parent.postMessage({ type: 'native-terminal-sync', payload: { ...base, liveResizing: true, slots: [{ ...base.slots[0], width: 460 }] } }, '*');
        window.parent.postMessage({ type: 'native-terminal-sync', payload: { ...base, liveResizing: false, slots: [{ ...base.slots[0], width: 480 }] } }, '*');
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState & { syncInFlightCount?: number } }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls.length >= 2
          && (m.syncCalls.at(-1) as NativeSyncPayload & { liveResizing?: boolean })?.liveResizing === false
          && !m.syncInFlightCount;
      });
      const seqCheck = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState & { syncDelayMs?: number } }).__DESKTOP_NATIVE_MOCK__;
        m.syncDelayMs = 0;
        return m.syncCalls.map((c) => ({
          seq: (c as NativeSyncPayload & { seq?: number }).seq,
          liveResizing: (c as NativeSyncPayload & { liveResizing?: boolean }).liveResizing,
          width: c.slots[0]?.width,
        }));
      });
      assert.equal(seqCheck.length, 2, `expected coalesced 2 IPC calls (first in-flight + final settled), got: ${JSON.stringify(seqCheck)}`);
      assert.equal(seqCheck[0].liveResizing, true);
      assert.equal(seqCheck[1].liveResizing, false);
      assert.equal(seqCheck[1].width, 480);
      assert.ok(
        typeof seqCheck[0].seq === 'number' && typeof seqCheck[1].seq === 'number' && seqCheck[1].seq > seqCheck[0].seq,
        `expected strictly increasing seq values, got: ${JSON.stringify(seqCheck)}`,
      );

      // Verify desktop host forwards custom shortcuts in host_native_terminal_sync_layout
      await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        m.syncCalls.length = 0;
      });
      await localFrame.evaluate(() => {
        window.parent.postMessage({
          type: 'native-terminal-sync',
          payload: {
            enabled: true,
            overlayBlocked: false,
            theme: 'dark',
            fontSize: 13,
            slots: [{ slotId: 'slot-0', sessionId: 'sess-local', x: 10, y: 10, width: 400, height: 300, focused: true, visible: true }],
            shortcuts: [
              { action: 'jump_palette', key: 'j', cmd: true, ctrl: false, alt: false, shift: false },
            ],
          },
        }, '*');
      });
      await page.waitForFunction(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return m.syncCalls.some((c) => Array.isArray(c.shortcuts) && c.shortcuts.some((b) => b.action === 'jump_palette' && b.key === 'j'));
      });

      // Toggle to web in Desktop Settings -> detaches native terminals & notifies guest!
      await page.click('#native-terminal-renderer input[value="web"]');
      const afterSettingsToggle = await page.evaluate(() => {
        const m = (window as unknown as { __DESKTOP_NATIVE_MOCK__: DesktopNativeMockState }).__DESKTOP_NATIVE_MOCK__;
        return {
          detachCalls: m.detachAllCalls,
          stored: localStorage.getItem('modelcat_terminal_renderer_v1'),
        };
      });
      assert.ok(afterSettingsToggle.detachCalls > settingsRowState.detachCallsBefore);
      assert.equal(afterSettingsToggle.stored, 'web');

      const guestSawRendererChange = await localFrame.evaluate(() => {
        const msgs = (window as unknown as { __receivedHostMessages: Array<Record<string, unknown>> }).__receivedHostMessages;
        return msgs.some((m) => m.type === 'native-terminal-renderer' && m.renderer === 'web');
      });
      assert.equal(guestSawRendererChange, true);

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });

  it('docks #term-attention-toast cleanly above #term-stage in Native Metal mode and syncs custom shortcutsConfig', async (t) => {
    if (!browser) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

    try {
      await page.goto(`http://127.0.0.1:${port}/__test/embedded-wrapper.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/__test/terminal-native.html'));
      assert.ok(guestFrame, 'expected guest terminal iframe');

      await guestFrame.evaluate(async () => {
        const w = window as GuestHarnessWindow;
        const ws = document.getElementById('terminal-workspace');
        if (ws) ws.hidden = false;
        w.__testSessions = [
          {
            id: 'sess-active',
            title: 'Shell',
            status: 'running',
            tool_kind: 'shell',
            cwd: '/Users/dev/active',
            agent_state: 'idle',
            last_line: '$ ready',
            created_at: Date.now() - 1000,
          },
          {
            id: 'sess-bg',
            title: 'Antigravity',
            status: 'running',
            tool_kind: 'agy',
            cwd: '/Users/dev/bg-repo',
            agent_state: 'working',
            last_line: 'Running tests...',
            created_at: Date.now(),
          },
        ];
        w.modelcatTerminal!.configure(async (url: string) => {
          if (url === '/api/terminal/sessions') {
            return { sessions: w.__testSessions!.map((s) => ({ ...s })) };
          }
          if (url.endsWith('/ack')) return { ok: true };
          return { ok: true };
        });
        w.modelcatTerminal!.onShow();
        await w.modelcatTerminal!.sync();
      });

      // Enable Native Metal renderer via host capability handshake
      await page.evaluate(() => {
        const w = window as ParentWrapperWindow;
        w.__parentMessages = [];
        w.__sendToGuest?.({
          type: 'native-terminal-capability',
          supported: true,
          renderer: 'native',
        });
      });

      await guestFrame.waitForFunction(() => Boolean((window as GuestHarnessWindow).modelcatTerminal?.isNativeRendererActive?.()));

      // Verify custom shortcutsConfig is synced immediately inside native-terminal-sync!
      await page.evaluate(() => {
        (window as ParentWrapperWindow).__parentMessages = [];
      });
      await guestFrame.evaluate(() => {
        const w = window as GuestHarnessWindow;
        w.modelcatTerminal?.setShortcutsConfig?.({
          version: 1,
          newTabAction: 'shell',
          bindings: {
            new_terminal_tab: { mod: true, ctrl: false, alt: false, shift: false, key: 't' },
            quick_launch: { mod: true, ctrl: false, alt: false, shift: true, key: 'n' },
            jump_palette: { mod: true, ctrl: false, alt: false, shift: false, key: 'j' },
            clear_terminal: { mod: true, ctrl: false, alt: false, shift: false, key: 'k' },
            toggle_zoom: { mod: true, ctrl: false, alt: false, shift: true, key: 'Enter' },
            split_right: { mod: true, ctrl: false, alt: false, shift: true, key: 's' },
            split_down: { mod: true, ctrl: false, alt: false, shift: true, key: 'd' },
            zoom_in: { mod: true, ctrl: false, alt: false, shift: false, key: '=' },
            zoom_out: { mod: true, ctrl: false, alt: false, shift: false, key: '-' },
            zoom_reset: { mod: true, ctrl: false, alt: false, shift: false, key: '0' },
            prev_tab: { mod: true, ctrl: false, alt: false, shift: true, key: '[' },
            next_tab: { mod: true, ctrl: false, alt: false, shift: true, key: ']' },
          },
        });
      });

      await page.waitForFunction(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages || [];
        return msgs.some(
          (m) =>
            m.type === 'native-terminal-sync'
            && Array.isArray(m.payload?.shortcuts)
            && m.payload.shortcuts.some((b) => b.action === 'jump_palette' && b.key === 'j' && b.cmd === true),
        );
      });

      const syncedShortcuts = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages || [];
        const lastSync = [...msgs].reverse().find((m) => m.type === 'native-terminal-sync');
        return lastSync?.payload?.shortcuts || [];
      });
      const jpBinding = syncedShortcuts.find((b) => b.action === 'jump_palette');
      const splitRightBinding = syncedShortcuts.find((b) => b.action === 'split_right');
      assert.deepEqual(jpBinding, { action: 'jump_palette', key: 'j', cmd: true, ctrl: false, alt: false, shift: false });
      assert.deepEqual(splitRightBinding, { action: 'split_right', key: 's', cmd: true, ctrl: false, alt: false, shift: true });

      // Transition background session to blocked -> #term-attention-toast appears docked ABOVE #term-stage (zero overlap!)
      await guestFrame.evaluate(async () => {
        const w = window as GuestHarnessWindow;
        w.__testSessions![1] = {
          ...w.__testSessions![1],
          agent_state: 'blocked',
          last_line: 'Allow running rm -rf build/? [y/N]',
        };
        await w.modelcatTerminal!.sync(true);
      });

      await guestFrame.waitForFunction(() => {
        const el = document.getElementById('term-attention-toast');
        return Boolean(el && !el.hidden);
      });

      const nativeToastGeom = await guestFrame.evaluate(() => {
        const toast = document.getElementById('term-attention-toast')!;
        const stage = document.getElementById('term-stage')!;
        const toastRect = toast.getBoundingClientRect();
        const stageRect = stage.getBoundingClientRect();
        return {
          docked: toast.dataset.docked || '',
          tone: toast.dataset.tone || '',
          toastTop: toastRect.top,
          toastBottom: toastRect.bottom,
          toastHeight: toastRect.height,
          stageTop: stageRect.top,
          stageHeight: stageRect.height,
        };
      });
      assert.equal(nativeToastGeom.docked, 'native-bar', 'toast must dock in native-bar mode when Metal is active');
      assert.equal(nativeToastGeom.tone, 'blocked');
      assert.ok(nativeToastGeom.toastHeight >= 24 && nativeToastGeom.toastHeight <= 40, `expected slim banner height, got ${nativeToastGeom.toastHeight}`);
      assert.ok(
        nativeToastGeom.toastBottom <= nativeToastGeom.stageTop + 1,
        `#term-attention-toast must NOT overlap #term-stage in Native Metal mode (toastBottom=${nativeToastGeom.toastBottom} > stageTop=${nativeToastGeom.stageTop})`,
      );

      // Verify latest native-terminal-sync did NOT blank Metal (overlayBlocked remains false) and shifted slot y below toast
      const syncWithToast = await page.evaluate(() => {
        const msgs = (window as ParentWrapperWindow).__parentMessages || [];
        const lastSync = [...msgs].reverse().find((m) => m.type === 'native-terminal-sync');
        return {
          overlayBlocked: lastSync?.payload?.overlayBlocked,
          slotY: lastSync?.payload?.slots?.[0]?.y,
        };
      });
      assert.equal(syncWithToast.overlayBlocked, false, 'docked attention toast must NOT block/blank Native Metal');
      assert.ok(
        typeof syncWithToast.slotY === 'number' && syncWithToast.slotY >= nativeToastGeom.toastBottom - 1,
        `Metal slot y (${syncWithToast.slotY}) must sit below docked toast bottom (${nativeToastGeom.toastBottom})`,
      );

      // Click docked attention toast -> jumps directly to sess-bg and hides toast
      await guestFrame.click('#term-attention-toast .term-toast-main');
      await guestFrame.waitForFunction(() => {
        const toast = document.getElementById('term-attention-toast');
        const activeTab = document.querySelector<HTMLElement>('.term-tab[data-active="true"]');
        return Boolean(toast?.hidden && activeTab?.textContent?.includes('Antigravity'));
      });

      // Switch to Web renderer and verify toast undocks cleanly back to floating mode
      await guestFrame.evaluate(async () => {
        const w = window as GuestHarnessWindow;
        w.modelcatTerminal?.setNativeRendererPreference?.('web', { notifyHost: false });
        w.__testSessions![0] = {
          ...w.__testSessions![0],
          agent_state: 'blocked',
          last_line: 'Confirm deployment to staging? [y/N]',
        };
        await w.modelcatTerminal!.sync(true);
      });
      await guestFrame.waitForFunction(() => {
        const el = document.getElementById('term-attention-toast');
        return Boolean(el && !el.hidden);
      });
      const webToastDocked = await guestFrame.evaluate(() => {
        return document.getElementById('term-attention-toast')?.dataset.docked || '';
      });
      assert.equal(webToastDocked, '', 'Web renderer must keep bottom-right floating toast (not native-bar)');

      assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
    } finally {
      await context.close();
    }
  });
});
