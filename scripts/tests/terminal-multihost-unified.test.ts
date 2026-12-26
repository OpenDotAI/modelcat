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
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' }): Promise<unknown>;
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
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.resolve(__dirname, '../../apps/seller/web');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function resolvePlaywrightBrowser(): { browserType: PlaywrightBrowserType | null; skipReason?: string } {
  const require = createRequire(import.meta.url);
  let mod: PlaywrightModule | null = null;
  const candidates: string[] = [];
  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    candidates.push(process.env.PLAYWRIGHT_MODULE_PATH);
  }
  candidates.push('playwright', 'playwright-core');
  for (const id of candidates) {
    try {
      mod = require(id) as PlaywrightModule;
      break;
    } catch {
      // Try next package
    }
  }
  if (!mod) return { browserType: null, skipReason: 'playwright package not installed' };
  for (const candidate of [mod.webkit, mod.chromium]) {
    if (!candidate) continue;
    try {
      const execPath = candidate.executablePath();
      if (execPath && fs.existsSync(execPath)) {
        return { browserType: candidate };
      }
    } catch {
      // Try next browser
    }
  }
  return { browserType: null, skipReason: 'no Playwright browser binary installed' };
}

function startHarnessServer(): Promise<{ server: http.Server; port: number }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
      if (urlObj.pathname === '/harness.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body,iframe{margin:0;padding:0;width:100%;height:100%;border:0;}</style></head>
<body>
<iframe id="guest" src="/guest.html?desktop=1&embedded=1"></iframe>
<script>
window.__parentMessages = [];
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  window.__parentMessages.push(msg);
  if (msg.type === 'download-terminal-file' && msg.requestId) {
    document.getElementById('guest').contentWindow.postMessage({
      type: 'download-terminal-file-result',
      requestId: msg.requestId,
      ok: true,
      savedPath: '/Users/test/Downloads/' + (msg.suggestedName || 'file.txt'),
      fileName: msg.suggestedName || 'file.txt',
      bytesWritten: 64,
    }, '*');
  }
});
window.__sendToGuest = (msg) => {
  document.getElementById('guest').contentWindow.postMessage(msg, '*');
};
</script>
</body>
</html>`);
        return;
      }

      if (urlObj.pathname === '/guest.html') {
        const indexHtml = fs.readFileSync(path.join(WEB_DIR, 'index.html'), 'utf8');
        const termStart = indexHtml.indexOf('<section class="terminal-workspace" id="terminal-workspace"');
        const termEnd = indexHtml.indexOf('</main>', termStart);
        const terminalSection = indexHtml.slice(termStart, termEnd).replace(' hidden>', '>');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="utf-8">
<link rel="stylesheet" href="/workspace.css">
<style>html,body{margin:0;padding:0;width:100%;height:100%;} #terminal-workspace{display:flex;flex-direction:column;height:100vh;}</style>
</head>
<body class="workspace embedded" data-page="terminal">
<main class="workspace-main">${terminalSection}</main>
<script>
// Minimal xterm stub so WebKit tests run fast and deterministically without PTY sockets.
window.Terminal = class FakeTerminal {
  constructor() {
    this.cols = 100;
    this.rows = 30;
    this.options = { fontSize: 13 };
    this.buffer = { active: { baseY: 0, viewportY: 0, getLine: () => null, getNullCell: () => ({ getChars: () => '', getWidth: () => 1 }) } };
  }
  loadAddon() {}
  open(el) {
    const div = document.createElement('div');
    div.className = 'xterm';
    el.appendChild(div);
  }
  onData() { return { dispose() {} }; }
  onScroll() { return { dispose() {} }; }
  onTitleChange() { return { dispose() {} }; }
  attachCustomKeyEventHandler() {}
  registerLinkProvider() { return { dispose() {} }; }
  write(_data, cb) { if (cb) cb(); }
  clear() {}
  focus() {}
  scrollToBottom() {}
  dispose() {}
};
window.FitAddon = { FitAddon: class { fit() {} proposeDimensions() { return { cols: 100, rows: 30 }; } } };
window.__wsUrls = [];
window.WebSocket = class FakeWs {
  constructor(url) { window.__wsUrls.push(String(url)); this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 5); }
  send() {}
  close() { this.readyState = 3; }
};
window.modelcatVisuals = { setIcon() {} };
</script>
<script src="/terminal.js"></script>
<script>
window.__apiCalls = [];
window.__createdSessions = { local: [], 'host-macmini': [] };
window.__localSessions = [
  {
    id: 'local-s1',
    title: 'zsh',
    tool_kind: 'shell',
    cwd: '/Users/creek/local-project',
    status: 'running',
    agent_state: 'idle',
    cols: 100,
    rows: 30,
  },
];
window.__sshSessions = [
  {
    id: 'ssh-s1',
    title: 'agy',
    tool_kind: 'agy',
    cwd: '/Users/mini/remote-project',
    status: 'running',
    agent_state: 'working',
    cols: 100,
    rows: 30,
  },
];
window.__tailscaleSessions = [
  {
    id: 'ts-s1',
    title: 'agy',
    tool_kind: 'agy',
    cwd: '/Users/creek',
    status: 'running',
    agent_state: 'idle',
    cols: 100,
    rows: 30,
  },
];
window.__ipSessions = [
  {
    id: 'ip-s1',
    title: 'zsh',
    tool_kind: 'shell',
    cwd: '/home/ubuntu/app',
    status: 'running',
    agent_state: 'idle',
    cols: 100,
    rows: 30,
  },
];

const mockApi = async (url, body) => {
  window.__apiCalls.push({ method: body !== undefined ? 'POST' : 'GET', url });
  if (url === '/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__localSessions };
  }
  if (url === '/api/ssh-proxy/host-macmini/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__sshSessions };
  }
  if (url === '/api/ssh-proxy/host-tailscale/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__tailscaleSessions };
  }
  if (url === '/api/ssh-proxy/host-ip/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__ipSessions };
  }
  if (url === '/api/terminal/sessions' && body !== undefined) {
    const created = {
      id: 'local-new-' + (window.__createdSessions.local.length + 1),
      title: 'zsh',
      tool_kind: body.tool || 'shell',
      cwd: body.cwd || '/Users/creek/local-project',
      status: 'running',
      agent_state: 'idle',
      cols: 100,
      rows: 30,
    };
    window.__createdSessions.local.push(created);
    window.__localSessions.push(created);
    return created;
  }
  if (url === '/api/ssh-proxy/host-macmini/api/terminal/sessions' && body !== undefined) {
    const created = {
      id: 'ssh-new-' + (window.__createdSessions['host-macmini'].length + 1),
      title: 'zsh',
      tool_kind: body.tool || 'shell',
      cwd: body.cwd || '/Users/mini/remote-project',
      status: 'running',
      agent_state: 'idle',
      cols: 100,
      rows: 30,
    };
    window.__createdSessions['host-macmini'].push(created);
    window.__sshSessions.push(created);
    return created;
  }
  if (url.endsWith('/ticket') || url.endsWith('/ws-ticket')) {
    return { ticket: 'mock-ticket' };
  }
  if (url.endsWith('/api/terminal/clipboard-image')) {
    return { path: '/tmp/pasted.png', name: 'pasted.png', size: 8, mime: 'image/png' };
  }
  if (url.startsWith('/api/terminal/files?')) {
    return {
      dir: '/Users/creek/local-project',
      parent: '/Users/creek',
      entries: [
        { name: 'local-readme.md', path: '/Users/creek/local-project/local-readme.md', kind: 'markdown', ext: 'md', size: 120, modified_ms: 1 },
      ],
    };
  }
  if (url.startsWith('/api/ssh-proxy/host-macmini/api/terminal/files?')) {
    return {
      dir: '/Users/mini/remote-project',
      parent: '/Users/mini',
      entries: [
        { name: 'remote-report.md', path: '/Users/mini/remote-project/remote-report.md', kind: 'markdown', ext: 'md', size: 240, modified_ms: 1 },
      ],
    };
  }
  if (url.startsWith('/api/terminal/file-content?')) {
    return {
      mode: 'json',
      data: {
        path: '/Users/creek/local-project/local-readme.md',
        name: 'local-readme.md',
        kind: 'markdown',
        size: 120,
        truncated: false,
        content: '# Local Readme',
      },
    };
  }
  if (url.startsWith('/api/ssh-proxy/host-macmini/api/terminal/file-content?')) {
    return {
      mode: 'json',
      data: {
        path: '/Users/mini/remote-project/remote-report.md',
        name: 'remote-report.md',
        kind: 'markdown',
        size: 240,
        truncated: false,
        content: '# Remote Mac Mini Report',
      },
    };
  }
  if (url.includes('/artifacts')) {
    return { artifacts: [] };
  }
  return {};
};
mockApi.delete = async (url) => {
  window.__apiCalls.push({ method: 'DELETE', url });
  return { ok: true };
};

window.modelcatTerminal.configure(mockApi, () => {}, {
  getAuthToken: () => 'local-auth-token',
});
window.modelcatTerminal.onShow();
</script>
</body>
</html>`);
        return;
      }

      const rel = urlObj.pathname.replace(/^\/+/, '');
      const fullPath = path.resolve(WEB_DIR, rel);
      if (!fullPath.startsWith(WEB_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(fullPath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: (server.address() as AddressInfo).port });
    });
  });
}

describe('unified multi-host terminal: mixed tabs, cross-host split panes & host-aware preview drawer (Playwright)', () => {
  const resolved = resolvePlaywrightBrowser();
  let browser: PlaywrightBrowser | null = null;
  let server: http.Server | null = null;
  let port = 0;

  before(async () => {
    if (!resolved.browserType) return;
    const srv = await startHarnessServer();
    server = srv.server;
    port = srv.port;
    browser = await resolved.browserType.launch({ headless: true });
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  });

  it('mixes Local + SSH tabs, splits across hosts, routes Preview Drawer & downloads by focused pane, and creates tabs on selected host', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser!.newContext({ viewport: { width: 1360, height: 840 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');

      // Send multi-host roster (本机 + connected Mac Mini) from parent desktop shell!
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
          ],
        });
      });

      // Wait for BOTH local and SSH sessions to appear in the unified tab bar!
      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const initialUi = await guestFrame.evaluate(() => {
        const inlineToolbarPicker = document.getElementById('term-host-picker');
        const previewInsertBtn = document.getElementById('term-preview-insert');
        const tabBadges = Array.from(document.querySelectorAll('.term-tab .term-tab-host-badge')).map((el) => ({
          text: el.textContent?.trim(),
          kind: (el as HTMLElement).dataset.hostKind,
          hidden: (el as HTMLElement).hidden,
        }));
        return {
          hasInlineToolbarPicker: Boolean(inlineToolbarPicker),
          hasPreviewInsertBtn: Boolean(previewInsertBtn),
          newShellHasPopup: document.getElementById('term-new-shell')?.getAttribute('aria-haspopup'),
          tabBadges,
        };
      });

      assert.equal(initialUi.hasInlineToolbarPicker, false, 'top-right inline host pills must be removed');
      assert.equal(initialUi.hasPreviewInsertBtn, false, 'preview detail header insert button must be removed');
      assert.equal(initialUi.newShellHasPopup, 'menu', 'multi-host + button must expose host menu');
      assert.deepEqual(
        initialUi.tabBadges.map((b) => [b.text, b.kind, b.hidden]),
        [
          ['本机', 'local', false],
          ['Mac Mini', 'ssh', false],
        ],
      );

      // Switch to 1x2 split layout and move Mac Mini SSH session into Slot 1 via the empty-slot attach pill -> cross-host split pane!
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('[data-layout-preset="1x2"]');
      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('.term-slot[data-slot-index="1"] [data-slot-attach-session="ssh:host-macmini:ssh-s1"]');
      // Focus Slot 0 (Local) first so we verify Local -> SSH transition in Preview Drawer below.
      await guestFrame.click('.term-slot[data-slot-index="0"] .term-slot-head');

      // Verify both panes render distinct host badges (Slot 0 = 本机, Slot 1 = Mac Mini) and tab shows 多主机!
      const splitUi = await guestFrame.evaluate(() => {
        const slotBadges = Array.from(document.querySelectorAll('.term-slot .term-slot-host-badge')).map((el) => ({
          text: el.textContent?.trim(),
          kind: (el as HTMLElement).dataset.hostKind,
          hidden: (el as HTMLElement).hidden,
        }));
        const activeTabBadge = document.querySelector('.term-tab[data-active="true"] .term-tab-host-badge');
        return {
          slotBadges,
          activeTabBadgeText: activeTabBadge?.textContent?.trim(),
          activeTabBadgeKind: (activeTabBadge as HTMLElement | null)?.dataset.hostKind,
        };
      });
      assert.deepEqual(
        splitUi.slotBadges.map((b) => [b.text, b.kind, b.hidden]),
        [
          ['本机', 'local', false],
          ['Mac Mini', 'ssh', false],
        ],
      );
      assert.equal(splitUi.activeTabBadgeText, '多主机');
      assert.equal(splitUi.activeTabBadgeKind, 'mixed');

      // Open Preview Drawer and switch to 工作目录 -> Slot 0 (本机) is focused!
      await guestFrame.click('#term-files-btn');
      await guestFrame.click('#term-preview-tab-workspace');
      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector('.term-preview-row[data-path="/Users/creek/local-project/local-readme.md"]')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const localPreview = await guestFrame.evaluate(() => ({
        hostBadge: document.getElementById('term-preview-host-badge')?.textContent?.trim(),
        hostKind: document.getElementById('term-preview-host-badge')?.dataset.hostKind,
      }));
      assert.equal(localPreview.hostBadge, '本机');
      assert.equal(localPreview.hostKind, 'local');

      // Open Local file detail & click Download -> must post hostId='local'!
      await guestFrame.click('.term-preview-row[data-path="/Users/creek/local-project/local-readme.md"]');
      await guestFrame.waitForFunction(
        () => document.getElementById('term-preview-filename')?.textContent === 'local-readme.md',
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('#term-preview-download');
      await guestFrame.waitForFunction(
        () => Boolean(document.getElementById('term-preview-download-status')?.textContent?.includes('local-readme.md')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Now focus Slot 1 (Mac Mini SSH) -> Preview Drawer MUST reset stale Local detail,
      // flip host badge to Mac Mini, and load /api/ssh-proxy/host-macmini/api/terminal/files!
      await guestFrame.click('.term-slot[data-slot-index="1"] .term-slot-head');
      await guestFrame.waitForFunction(
        () => Boolean(document.querySelector('.term-preview-row[data-path="/Users/mini/remote-project/remote-report.md"]')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const sshPreview = await guestFrame.evaluate(() => ({
        hostBadge: document.getElementById('term-preview-host-badge')?.textContent?.trim(),
        hostKind: document.getElementById('term-preview-host-badge')?.dataset.hostKind,
      }));
      assert.equal(sshPreview.hostBadge, 'Mac Mini');
      assert.equal(sshPreview.hostKind, 'ssh');

      // Open Mac Mini file detail & click Download -> must post hostId='host-macmini'!
      await guestFrame.click('.term-preview-row[data-path="/Users/mini/remote-project/remote-report.md"]');
      await guestFrame.waitForFunction(
        () => document.getElementById('term-preview-filename')?.textContent === 'remote-report.md',
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guestFrame.click('#term-preview-download');
      await guestFrame.waitForFunction(
        () => Boolean(document.getElementById('term-preview-download-status')?.textContent?.includes('remote-report.md')),
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const downloadMessages = await page.evaluate(() =>
        ((window as unknown as { __parentMessages: Array<Record<string, unknown>> }).__parentMessages || []).filter(
          (m) => m.type === 'download-terminal-file',
        ),
      );
      assert.equal(downloadMessages.length, 2);
      assert.equal(downloadMessages[0].hostId, 'local');
      assert.equal(downloadMessages[0].path, '/Users/creek/local-project/local-readme.md');
      assert.equal(downloadMessages[1].hostId, 'host-macmini');
      assert.equal(downloadMessages[1].path, '/Users/mini/remote-project/remote-report.md');

      // Click + (#term-new-shell) -> opens multi-host dropdown menu; click Mac Mini -> POSTs to /api/ssh-proxy/host-macmini/api/terminal/sessions!
      await guestFrame.click('#term-new-shell');
      await guestFrame.waitForFunction(
        () => {
          const menu = document.getElementById('term-new-shell-menu');
          return Boolean(menu && !menu.hidden);
        },
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const menuItems = await guestFrame.evaluate(() =>
        Array.from(document.querySelectorAll('#term-new-shell-menu [role="menuitem"]')).map((el) => ({
          hostId: (el as HTMLElement).dataset.hostId || null,
          action: (el as HTMLElement).dataset.action || null,
          text: el.textContent?.trim(),
        })),
      );
      assert.equal(menuItems.length, 3);
      assert.equal(menuItems[0].hostId, 'local');
      assert.equal(menuItems[1].hostId, 'host-macmini');
      assert.equal(menuItems[2].action, 'quick-launch');

      await guestFrame.click('#term-new-shell-menu [data-host-id="host-macmini"]');
      await guestFrame.waitForFunction(
        () => ((window as unknown as { __createdSessions: Record<string, unknown[]> }).__createdSessions['host-macmini'] || []).length === 1,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Verify SSH proxy WebSocket URLs use single-use ?ticket= via /ws-ticket and NEVER expose ?token=!
      const wsCheck = await guestFrame.evaluate(() => {
        const w = window as unknown as {
          __wsUrls: string[];
          __apiCalls: Array<{ method: string; url: string }>;
        };
        return {
          wsUrls: [...w.__wsUrls],
          wsTicketCalls: w.__apiCalls.filter((c) => c.url.includes('/ws-ticket')),
        };
      });
      assert.ok(wsCheck.wsTicketCalls.length >= 1, 'SSH tabs must mint scoped proxy WS tickets via /ws-ticket');
      const sshWsUrls = wsCheck.wsUrls.filter((u) => u.includes('/api/ssh-proxy/host-macmini/'));
      assert.ok(sshWsUrls.length >= 1, 'expected SSH proxy WebSocket connections');
      for (const u of sshWsUrls) {
        assert.ok(u.includes('ticket=mock-ticket'), `SSH WS URL must carry ?ticket=: ${u}`);
        assert.ok(!u.includes('token='), `SSH WS URL must NEVER expose ?token=: ${u}`);
      }

      // Verify native paste_image with explicit hostId='host-macmini' routes upload to SSH host even when a local tab is active!
      await guestFrame.click('.term-tab:first-child');
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'native-terminal-event',
          event: {
            kind: 'paste_image',
            hostId: 'host-macmini',
            sessionId: 'ssh-s1',
            base64: 'iVBORw0KGgo=',
            mime: 'image/png',
            fileName: 'remote-shot.png',
          },
        });
      });
      await guestFrame.waitForFunction(
        () =>
          ((window as unknown as { __apiCalls: Array<{ url: string }> }).__apiCalls || []).some(
            (c) => c.url === '/api/ssh-proxy/host-macmini/api/terminal/clipboard-image',
          ),
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Verify Light & Dark theme toggle causes zero console/runtime errors.
      await guestFrame.evaluate(() => {
        document.documentElement.dataset.theme = 'dark';
      });
      await guestFrame.evaluate(() => {
        document.documentElement.dataset.theme = 'light';
      });

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('compacts long Tailscale/FQDN host badges cleanly with inline-block ellipsis, full tooltips, quiet info bar prefix, and remote direct egress copy', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser!.newContext({ viewport: { width: 1360, height: 840 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
      const guestFrame = page.frames().find((f) => f.url().includes('/guest.html'));
      assert.ok(guestFrame, 'expected guest iframe');

      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            {
              id: 'host-tailscale',
              label: 'creek@creek.taild7b423.ts.net',
              kind: 'ssh',
              sshTarget: 'creek@creek.taild7b423.ts.net',
              connected: true,
            },
            { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
            {
              id: 'host-ip',
              label: 'ubuntu@10.0.0.5',
              kind: 'ssh',
              sshTarget: 'ubuntu@10.0.0.5',
              connected: true,
            },
          ],
        });
      });

      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 4,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const tabBadgeInfo = await guestFrame.evaluate(() => {
        return Array.from(document.querySelectorAll('.term-tab')).map((tab) => {
          const badge = tab.querySelector('.term-tab-host-badge') as HTMLElement | null;
          const style = badge ? getComputedStyle(badge) : null;
          return {
            hostId: (tab as HTMLElement).dataset.hostId,
            text: badge?.textContent?.trim(),
            title: badge?.title,
            kind: badge?.dataset.hostKind,
            display: style?.display,
            textOverflow: style?.textOverflow,
            overflowX: style?.overflowX,
            borderTopWidth: style?.borderTopWidth,
          };
        });
      });

      assert.deepEqual(
        tabBadgeInfo.map((b) => [b.hostId, b.text, b.title, b.kind]),
        [
          ['local', '本机', '本机', 'local'],
          ['host-tailscale', 'creek', 'creek@creek.taild7b423.ts.net', 'ssh'],
          ['host-macmini', 'Mac Mini', 'Mac Mini (macmini)', 'ssh'],
          ['host-ip', '10.0.0.5', 'ubuntu@10.0.0.5', 'ssh'],
        ],
      );
      for (const b of tabBadgeInfo) {
        assert.ok(
          b.display === 'block' || b.display === 'inline-block',
          `tab host badge must use non-flex blockified inline-block for ellipsis (got ${b.display}): ${b.hostId}`,
        );
        assert.equal(b.textOverflow, 'ellipsis');
        assert.equal(b.overflowX, 'hidden');
        assert.equal(b.borderTopWidth, '0px', 'host micro-tag must have no harsh border');
      }

      // Local active tab: Info Bar shows 本机 + 本机直连 with transparent quiet prefix
      const localInfoBar = await guestFrame.evaluate(() => {
        const hostEl = document.getElementById('term-info-host-badge') as HTMLElement | null;
        const proxyEl = document.getElementById('term-info-proxy-badge') as HTMLElement | null;
        const style = hostEl ? getComputedStyle(hostEl) : null;
        return {
          hostText: hostEl?.textContent?.trim(),
          hostTitle: hostEl?.title,
          hostBg: style?.backgroundColor,
          hostBorder: style?.borderTopWidth,
          proxyText: proxyEl?.textContent?.trim(),
        };
      });
      assert.equal(localInfoBar.hostText, '本机');
      assert.equal(localInfoBar.hostTitle, '本机');
      assert.equal(localInfoBar.hostBg, 'rgba(0, 0, 0, 0)');
      assert.equal(localInfoBar.hostBorder, '0px');
      assert.equal(localInfoBar.proxyText, '本机直连');

      // Switch to Tailscale SSH tab -> Info Bar must show quiet `creek` prefix (with full title) & `远端直连` (NOT `本机直连`)
      await guestFrame.click('.term-tab[data-host-id="host-tailscale"] .term-tab-main');
      await guestFrame.waitForFunction(
        () => document.getElementById('term-info-host-badge')?.textContent?.trim() === 'creek',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const sshInfoBarLight = await guestFrame.evaluate(() => {
        const hostEl = document.getElementById('term-info-host-badge') as HTMLElement | null;
        const proxyEl = document.getElementById('term-info-proxy-badge') as HTMLElement | null;
        const style = hostEl ? getComputedStyle(hostEl) : null;
        return {
          hostText: hostEl?.textContent?.trim(),
          hostTitle: hostEl?.title,
          hostBg: style?.backgroundColor,
          hostBorder: style?.borderTopWidth,
          proxyText: proxyEl?.textContent?.trim(),
          proxyTitle: proxyEl?.title,
        };
      });
      assert.equal(sshInfoBarLight.hostText, 'creek');
      assert.equal(sshInfoBarLight.hostTitle, 'creek@creek.taild7b423.ts.net');
      assert.equal(sshInfoBarLight.hostBg, 'rgba(0, 0, 0, 0)');
      assert.equal(sshInfoBarLight.hostBorder, '0px');
      assert.equal(sshInfoBarLight.proxyText, '远端直连');
      assert.ok(sshInfoBarLight.proxyTitle?.includes('远端直连'));
      assert.ok(!sshInfoBarLight.proxyTitle?.includes('本机直连'));

      // Dark theme must keep Info Bar host prefix completely borderless & transparent!
      const sshInfoBarDark = await guestFrame.evaluate(() => {
        document.documentElement.dataset.theme = 'dark';
        const hostEl = document.getElementById('term-info-host-badge') as HTMLElement | null;
        const style = hostEl ? getComputedStyle(hostEl) : null;
        return {
          hostBg: style?.backgroundColor,
          hostBorder: style?.borderTopWidth,
        };
      });
      assert.equal(sshInfoBarDark.hostBg, 'rgba(0, 0, 0, 0)', 'dark mode info bar host prefix must stay transparent');
      assert.equal(sshInfoBarDark.hostBorder, '0px');

      // Switch to 1x2 split: single-host SSH split deduplicates per-slot host badge (shown once on Tab)
      // and renders direct-mode egress as a crisp icon button inside .term-slot-actions with 远端直连 tooltip/aria-label!
      await guestFrame.click('#term-layout-btn');
      await guestFrame.click('[data-layout-preset="1x2"]');
      await guestFrame.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      const slot0Info = await guestFrame.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]');
        const badge = slot0?.querySelector('.term-slot-host-badge') as HTMLElement | null;
        const proxy = slot0?.querySelector('.term-slot-proxy') as HTMLElement | null;
        const actions = slot0?.querySelector('.term-slot-actions') as HTMLElement | null;
        const activeTabBadge = document.querySelector('.term-tab[data-active="true"] .term-tab-host-badge') as HTMLElement | null;
        return {
          hostBadgeHidden: badge?.hidden ?? null,
          tabHostText: activeTabBadge?.textContent?.trim(),
          tabHostHidden: activeTabBadge?.hidden ?? null,
          proxyMode: proxy?.dataset.mode,
          proxyTitle: proxy?.title,
          proxyAriaLabel: proxy?.getAttribute('aria-label'),
          proxyInActions: Boolean(proxy && actions?.contains(proxy)),
        };
      });
      assert.equal(slot0Info.hostBadgeHidden, true);
      assert.equal(slot0Info.tabHostText, 'creek');
      assert.equal(slot0Info.tabHostHidden, false);
      assert.equal(slot0Info.proxyMode, 'direct');
      assert.ok(slot0Info.proxyTitle?.includes('远端直连'));
      assert.ok(!slot0Info.proxyTitle?.includes('本机直连'));
      assert.ok(slot0Info.proxyAriaLabel?.includes('远端直连'));
      assert.equal(slot0Info.proxyInActions, true);

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });
});
