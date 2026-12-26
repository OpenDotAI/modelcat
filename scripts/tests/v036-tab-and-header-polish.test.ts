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
  type(text: string): Promise<void>;
}

interface PlaywrightFrame {
  url(): string;
  evaluate<R, A = unknown>(fn: (arg: A) => R, arg?: A): Promise<R>;
  click(selector: string, options?: { timeout?: number }): Promise<void>;
  dblclick(selector: string, options?: { timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
  waitForFunction<A = undefined>(
    fn: (arg: A) => unknown,
    arg?: A,
    options?: { timeout?: number; polling?: number | 'raf' },
  ): Promise<unknown>;
}

interface PlaywrightPage {
  keyboard: PlaywrightKeyboard;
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
<body class="workspace embedded" data-active-page="terminal">
<main class="workspace-main">${terminalSection}</main>
<script>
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
  blur() {}
  scrollToBottom() {}
  dispose() {}
};
window.FitAddon = { FitAddon: class { fit() {} proposeDimensions() { return { cols: 100, rows: 30 }; } } };
window.WebSocket = class FakeWs {
  constructor() { this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 5); }
  send() {}
  close() { this.readyState = 3; }
};
window.modelcatVisuals = { setIcon() {} };
</script>
<script src="/terminal.js"></script>
<script>
window.__restartSeq = 0;
window.__localSessions = [
  {
    id: 'local-agy-1',
    title: 'Antigravity',
    tool_kind: 'agy',
    cwd: '/Users/creek',
    status: 'running',
    agent_state: 'working',
    proxy_enabled: false,
    cols: 100,
    rows: 30,
  },
  {
    id: 'local-agy-2',
    title: 'Antigravity',
    tool_kind: 'agy',
    cwd: '/Users/creek',
    status: 'running',
    agent_state: 'idle',
    proxy_enabled: true,
    proxy_region: 'us',
    cols: 100,
    rows: 30,
  },
];
window.__sshSessions = [
  {
    id: 'ssh-mini-1',
    title: 'Claude Code',
    tool_kind: 'claude',
    cwd: '/Users/mini/backend',
    status: 'running',
    agent_state: 'blocked',
    last_line: 'Approve tool call? [y/n]',
    proxy_enabled: false,
    cols: 100,
    rows: 30,
  },
];

const mockApi = async (url, body) => {
  if (url === '/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__localSessions };
  }
  if (url === '/api/ssh-proxy/host-macmini/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__sshSessions };
  }
  if (url === '/api/terminal/sessions' && body !== undefined) {
    window.__restartSeq += 1;
    const created = {
      id: 'local-restarted-' + window.__restartSeq,
      title: body.tool || 'agy',
      tool_kind: body.tool || 'agy',
      cwd: body.cwd || '/Users/creek',
      status: 'running',
      agent_state: 'idle',
      proxy_enabled: Boolean(body.proxy_enabled),
      proxy_region: body.proxy_enabled ? 'us' : null,
      cols: 100,
      rows: 30,
    };
    window.__localSessions.push(created);
    return created;
  }
  if (url.endsWith('/ws-ticket')) {
    return { ticket: 'tok-test' };
  }
  if (url.endsWith('/proxy-status')) {
    return { available: true, running: true, region: 'us', tier: 'shared', note: 'OK' };
  }
  if (url.endsWith('/ack')) {
    return { ok: true };
  }
  return {};
};
mockApi.delete = async (url) => {
  const m = /\\/api\\/terminal\\/sessions\\/([^/]+)$/.exec(url);
  if (m) {
    const id = decodeURIComponent(m[1]);
    window.__localSessions = window.__localSessions.filter((s) => s.id !== id);
    window.__sshSessions = window.__sshSessions.filter((s) => s.id !== id);
  }
  return { ok: true };
};
mockApi.put = async () => ({ ok: true });

window.modelcatTerminal.configure(mockApi, () => {}, {});
window.modelcatTerminal.setHostsRoster(
  [
    { id: 'local', label: '本机', kind: 'local', connected: true },
    { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'mini@10.0.0.8', connected: true },
  ],
  'local',
);
window.modelcatTerminal.onShow();
</script>
</body>
</html>`);
        return;
      }

      const relPath = urlObj.pathname.replace(/^\/+/, '');
      const fullPath = path.join(WEB_DIR, relPath);
      if (fullPath.startsWith(WEB_DIR) && fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
        const ext = path.extname(fullPath);
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({ server, port: addr.port });
    });
  });
}

describe('v0.3.6 Terminal Tab & Split-Pane Header Redesign (WebKit E2E)', () => {
  const { browserType, skipReason } = resolvePlaywrightBrowser();
  const requirePlaywright = process.env.REQUIRE_PLAYWRIGHT === '1';
  let server: http.Server;
  let port = 0;
  let browser: PlaywrightBrowser | null = null;

  before(async () => {
    const started = await startHarnessServer();
    server = started.server;
    port = started.port;
    if (browserType) {
      browser = await browserType.launch({ headless: true });
    } else if (requirePlaywright) {
      throw new Error(`REQUIRE_PLAYWRIGHT=1 but Playwright unavailable: ${skipReason}`);
    }
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await new Promise<void>((r) => server.close(() => r()));
  });

  it('deduplicates same-host split badges, removes [运行中] pill, styles idle/working dots, and moves direct egress to icon', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'networkidle' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'))!;
      assert.ok(guest, 'guest frame must load');

      await guest.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 3,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // 1. Auto-disambiguation (#1 / #2) on two unrenamed same-host same-dir Antigravity tabs
      //    + 1x1 Info Bar keeps readable text button (`本机直连`)
      const initial1x1 = await guest.evaluate(() => {
        const tabs = Array.from(document.querySelectorAll('.term-tab')).map((el) => ({
          sid: (el as HTMLElement).dataset.sessionId,
          title: el.querySelector('.term-tab-title')?.textContent?.trim(),
          ordinal: el.querySelector('.term-title-ordinal')?.textContent?.trim() ?? null,
          agentState: (el as HTMLElement).dataset.agentState,
        }));
        const infoProxy = document.getElementById('term-info-proxy-badge') as HTMLElement | null;
        return {
          tabs,
          infoProxyText: infoProxy?.textContent?.trim(),
          infoProxyMode: infoProxy?.dataset.mode,
        };
      });
      assert.equal(initial1x1.tabs[0]?.ordinal, '#1');
      assert.equal(initial1x1.tabs[1]?.ordinal, '#2');
      assert.equal(initial1x1.tabs[2]?.ordinal, null);
      assert.equal(initial1x1.infoProxyText, '本机直连');
      assert.equal(initial1x1.infoProxyMode, 'direct');

      // 2. Split into 1x2 and attach local-agy-2 into slot 1 -> SAME-HOST split!
      await guest.click('#term-layout-btn');
      await guest.click('[data-layout-preset="1x2"]');
      await guest.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guest.click('.term-slot[data-slot-index="1"] [data-slot-attach-session="local-agy-2"]');

      const sameHostSplit = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const slot1 = document.querySelector('.term-slot[data-slot-index="1"]') as HTMLElement;
        const s0Dot = slot0.querySelector('.term-slot-dot') as HTMLElement;
        const s1Dot = slot1.querySelector('.term-slot-dot') as HTMLElement;
        const s0Proxy = slot0.querySelector('.term-slot-proxy') as HTMLElement;
        const s1Proxy = slot1.querySelector('.term-slot-proxy') as HTMLElement;
        const activeTab = document.querySelector('.term-tab[data-active="true"]') as HTMLElement;
        return {
          s0HostHidden: (slot0.querySelector('.term-slot-host-badge') as HTMLElement).hidden,
          s1HostHidden: (slot1.querySelector('.term-slot-host-badge') as HTMLElement).hidden,
          s0MetaTitle: (slot0.querySelector('.term-slot-meta') as HTMLElement).title,
          tabHostText: activeTab.querySelector('.term-tab-host-badge')?.textContent?.trim(),
          tabHostHidden: (activeTab.querySelector('.term-tab-host-badge') as HTMLElement).hidden,
          tabTitle: activeTab.querySelector('.term-tab-title')?.textContent?.trim(),
          tabSplitBadge: activeTab.querySelector('.term-tab-split-badge')?.textContent?.trim(),
          s0StatePillHidden: (slot0.querySelector('.term-slot-state') as HTMLElement).hidden,
          s1StatePillHidden: (slot1.querySelector('.term-slot-state') as HTMLElement).hidden,
          s0DotBg: getComputedStyle(s0Dot).backgroundColor,
          s0DotShadow: getComputedStyle(s0Dot).boxShadow,
          s1DotBg: getComputedStyle(s1Dot).backgroundColor,
          s1DotShadow: getComputedStyle(s1Dot).boxShadow,
          s0Ordinal: slot0.querySelector('.term-title-ordinal')?.textContent?.trim(),
          s1Ordinal: slot1.querySelector('.term-title-ordinal')?.textContent?.trim(),
          s0ProxyMode: s0Proxy.dataset.mode,
          s0ProxyInActions: Boolean(slot0.querySelector('.term-slot-actions')?.contains(s0Proxy)),
          s0ProxyHasSvg: Boolean(s0Proxy.querySelector('svg')),
          s0ProxyTitle: s0Proxy.title,
          s0ProxyAria: s0Proxy.getAttribute('aria-label'),
          s1ProxyMode: s1Proxy.dataset.mode,
          s1ProxyInMeta: Boolean(slot1.querySelector('.term-slot-meta')?.contains(s1Proxy)),
          s1ProxyText: s1Proxy.textContent?.trim(),
        };
      });

      // Same-host split hides per-slot host badge & shows once on Tab
      assert.equal(sameHostSplit.s0HostHidden, true);
      assert.equal(sameHostSplit.s1HostHidden, true);
      assert.ok(sameHostSplit.s0MetaTitle.includes('[本机]'), 'slot tooltip must still preserve host name');
      assert.ok(!sameHostSplit.s0MetaTitle.includes('\u00b7'), 'tooltip must never contain U+00B7 middle dot');
      assert.equal(sameHostSplit.tabHostHidden, false);
      assert.equal(sameHostSplit.tabHostText, '本机');
      // Two unrenamed panes in the same dir never duplicate as `creek / creek`
      assert.ok(!sameHostSplit.tabTitle?.includes('/'), `same-dir panes must not duplicate: ${sameHostSplit.tabTitle}`);
      assert.equal(sameHostSplit.tabSplitBadge, '2 栏');

      // Slot header hides [运行中] pill for working AND idle
      assert.equal(sameHostSplit.s0StatePillHidden, true, 'working session must hide [运行中] pill in slot header');
      assert.equal(sameHostSplit.s1StatePillHidden, true);
      assert.equal(sameHostSplit.s0Ordinal, '#1');
      assert.equal(sameHostSplit.s1Ordinal, '#2');

      // Working dot (solid + outer halo) vs Idle dot (transparent + inset hollow ring)
      assert.notEqual(sameHostSplit.s0DotBg, 'rgba(0, 0, 0, 0)', 'working dot must be solid');
      assert.equal(sameHostSplit.s1DotBg, 'rgba(0, 0, 0, 0)', 'idle dot must be hollow transparent center');
      assert.ok(sameHostSplit.s1DotShadow.includes('inset'), `idle dot must use inset ring: ${sameHostSplit.s1DotShadow}`);
      assert.ok(!sameHostSplit.s0DotShadow.includes('inset') && sameHostSplit.s0DotShadow !== 'none', `working dot must have outer halo: ${sameHostSplit.s0DotShadow}`);

      // Direct mode moves into .term-slot-actions as SVG icon; proxy mode stays green pill in .term-slot-meta
      assert.equal(sameHostSplit.s0ProxyMode, 'direct');
      assert.equal(sameHostSplit.s0ProxyInActions, true);
      assert.equal(sameHostSplit.s0ProxyHasSvg, true);
      assert.ok(sameHostSplit.s0ProxyTitle.includes('本机直连'));
      assert.ok(sameHostSplit.s0ProxyAria?.includes('本机直连'));
      assert.equal(sameHostSplit.s1ProxyMode, 'proxy');
      assert.equal(sameHostSplit.s1ProxyInMeta, true);
      assert.equal(sameHostSplit.s1ProxyText, 'US 固定出口');

      // 3. Open Cmd+P Jump Palette -> still shows `运行中` pill for working session!
      await guest.click('#term-jump-btn');
      await guest.waitForFunction(
        () => !document.getElementById('term-jump-palette')?.hidden,
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const jumpInfo = await guest.evaluate(() => {
        const workingItem = document.querySelector('.term-jp-item[data-jp-session-id="local-agy-1"]');
        const blockedItem = document.querySelector('.term-jp-item[data-jp-session-id="ssh:host-macmini:ssh-mini-1"]');
        return {
          workingPill: workingItem?.querySelector('.term-state-pill')?.textContent?.trim(),
          blockedPill: blockedItem?.querySelector('.term-state-pill')?.textContent?.trim(),
        };
      });
      assert.equal(jumpInfo.workingPill, '运行中');
      assert.equal(jumpInfo.blockedPill, '待确认');
      await page.keyboard.press('Escape');

      // 4. Test OSC title override: setting osc_title on local-agy-2 overrides default title & clears #1 on local-agy-1!
      await guest.evaluate(async () => {
        const w = window as unknown as {
          __localSessions: Array<{ id: string; osc_title?: string | null }>;
          modelcatTerminal: { sync: () => Promise<void> };
        };
        w.__localSessions[1].osc_title = 'Fix auth middleware';
        await w.modelcatTerminal.sync();
      });
      const oscState = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const slot1 = document.querySelector('.term-slot[data-slot-index="1"]') as HTMLElement;
        return {
          s0Ordinal: slot0.querySelector('.term-title-ordinal')?.textContent?.trim() ?? null,
          s1Primary: slot1.querySelector('.term-slot-tool')?.textContent?.trim(),
          s1Secondary: slot1.querySelector('.term-slot-dir')?.textContent?.trim(),
          s1Source: (slot1.querySelector('.term-slot-title') as HTMLElement).dataset.titleSource,
          tabTitle: document.querySelector('.term-tab[data-active="true"] .term-tab-title')?.textContent?.trim(),
        };
      });
      assert.equal(oscState.s0Ordinal, null, 'session 1 must drop #1 once session 2 has a distinct osc_title');
      assert.equal(oscState.s1Primary, 'Fix auth middleware');
      assert.equal(oscState.s1Secondary, 'Antigravity');
      assert.equal(oscState.s1Source, 'osc');
      assert.equal(oscState.tabTitle, 'creek / Fix auth middleware');

      // 5. Switch to 2x2 and attach SSH blocked session into slot 2 -> mixed-host reveals per-slot host badges + [待确认] pill!
      await guest.click('#term-layout-btn');
      await guest.click('[data-layout-preset="2x2"]');
      await guest.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 4,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guest.click('.term-slot[data-slot-index="2"] [data-slot-attach-session="ssh:host-macmini:ssh-mini-1"]');

      const mixedHost = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const slot2 = document.querySelector('.term-slot[data-slot-index="2"]') as HTMLElement;
        const tabHost = document.querySelector('.term-tab[data-active="true"] .term-tab-host-badge') as HTMLElement;
        return {
          s0HostHidden: (slot0.querySelector('.term-slot-host-badge') as HTMLElement).hidden,
          s0HostText: slot0.querySelector('.term-slot-host-badge')?.textContent?.trim(),
          s2HostHidden: (slot2.querySelector('.term-slot-host-badge') as HTMLElement).hidden,
          s2HostText: slot2.querySelector('.term-slot-host-badge')?.textContent?.trim(),
          s2StatePillHidden: (slot2.querySelector('.term-slot-state') as HTMLElement).hidden,
          s2StatePillText: slot2.querySelector('.term-slot-state')?.textContent?.trim(),
          tabHostText: tabHost.textContent?.trim(),
          tabHostKind: tabHost.dataset.hostKind,
          tabSplitBadge: document.querySelector('.term-tab[data-active="true"] .term-tab-split-badge')?.textContent?.trim(),
        };
      });
      assert.equal(mixedHost.s0HostHidden, false);
      assert.equal(mixedHost.s0HostText, '本机');
      assert.equal(mixedHost.s2HostHidden, false);
      assert.equal(mixedHost.s2HostText, 'Mac Mini');
      assert.equal(mixedHost.s2StatePillHidden, false);
      assert.equal(mixedHost.s2StatePillText, '待确认');
      assert.equal(mixedHost.tabHostText, '多主机');
      assert.equal(mixedHost.tabHostKind, 'mixed');
      assert.equal(mixedHost.tabSplitBadge, '4 栏');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('supports safe double-click inline rename without Zoom/Metal-flash, combines 2-pane Tab title, and migrates name across restartSession', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'networkidle' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'))!;
      assert.ok(guest, 'guest frame must load');

      await guest.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 3,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Enable Native Metal bridge capability so we verify suspendFocus & unfocus without overlayBlocked!
      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: unknown) => void }).__sendToGuest({
          type: 'native-terminal-capability',
          supported: true,
          renderer: 'native',
        });
      });

      // Set up 1x2 split with local-agy-1 and local-agy-2
      await guest.click('#term-layout-btn');
      await guest.click('[data-layout-preset="1x2"]');
      await guest.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guest.click('.term-slot[data-slot-index="1"] [data-slot-attach-session="local-agy-2"]');

      // Clear previous parent messages before starting inline rename
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: unknown[] }).__parentMessages.length = 0;
      });

      // Double-click slot 0 title -> opens inline rename WITHOUT triggering Zoom!
      await guest.dblclick('.term-slot[data-slot-index="0"] .term-slot-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-slot[data-slot-index="0"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const duringRename = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const head0 = slot0.querySelector('.term-slot-head') as HTMLElement;
        const input = slot0.querySelector('input.term-inline-rename') as HTMLInputElement;
        return {
          zoomedSlot: slot0.dataset.zoomedSlot,
          headDraggable: head0.draggable,
          focused: document.activeElement === input,
        };
      });
      assert.equal(duringRename.zoomedSlot, 'false', 'double-clicking title must NOT trigger Zoom');
      assert.equal(duringRename.headDraggable, false, 'head draggable must be disabled while editing');
      assert.equal(duringRename.focused, true);

      const nativeDuringRename = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const unfocusAction = msgs.find(
          (m) => m.type === 'native-terminal-action' && m.payload?.action === 'unfocus',
        );
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        const lastSync = syncs[syncs.length - 1]?.payload;
        return {
          hasUnfocusAction: Boolean(unfocusAction),
          suspendFocus: lastSync?.suspendFocus,
          overlayBlocked: lastSync?.overlayBlocked,
        };
      });
      assert.equal(nativeDuringRename.hasUnfocusAction, true, 'must send native unfocus action');
      assert.equal(nativeDuringRename.suspendFocus, true, 'must set suspendFocus=true while renaming');
      assert.equal(nativeDuringRename.overlayBlocked, false, 'inline rename must NEVER set overlayBlocked=true (zero flash!)');

      // Type "焕搭" and press Enter
      await guest.fill('.term-slot[data-slot-index="0"] input.term-inline-rename', '焕搭');
      await page.keyboard.press('Enter');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Rename slot 1 to "ModelCat"
      await guest.dblclick('.term-slot[data-slot-index="1"] .term-slot-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-slot[data-slot-index="1"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.fill('.term-slot[data-slot-index="1"] input.term-inline-rename', 'ModelCat');
      await page.keyboard.press('Enter');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const afterRename = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const slot1 = document.querySelector('.term-slot[data-slot-index="1"]') as HTMLElement;
        const head0 = slot0.querySelector('.term-slot-head') as HTMLElement;
        const activeTab = document.querySelector('.term-tab[data-active="true"]') as HTMLElement;
        const storedNames = JSON.parse(localStorage.getItem('modelcat.terminal.sessionNames.v1') || '{}');
        return {
          headDraggableRestored: head0.draggable,
          s0Primary: slot0.querySelector('.term-slot-tool')?.textContent?.trim(),
          s0Secondary: slot0.querySelector('.term-slot-dir')?.textContent?.trim(),
          s1Primary: slot1.querySelector('.term-slot-tool')?.textContent?.trim(),
          tabTitle: activeTab.querySelector('.term-tab-title')?.textContent?.trim(),
          tabSplitBadge: activeTab.querySelector('.term-tab-split-badge')?.textContent?.trim(),
          storedNames,
        };
      });
      assert.equal(afterRename.headDraggableRestored, true);
      assert.equal(afterRename.s0Primary, '焕搭');
      assert.equal(afterRename.s0Secondary, 'Antigravity');
      assert.equal(afterRename.s1Primary, 'ModelCat');
      assert.equal(afterRename.tabTitle, '焕搭 / ModelCat');
      assert.equal(afterRename.tabSplitBadge, '2 栏');
      assert.equal(afterRename.storedNames['local-agy-1'], '焕搭');
      assert.equal(afterRename.storedNames['local-agy-2'], 'ModelCat');

      // Native sync must clear suspendFocus back to false after commit
      const nativeAfterRename = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload?.suspendFocus;
      });
      assert.equal(nativeAfterRename, false);

      // Restart slot 0 -> new session ID `local-restarted-1` MUST inherit custom name "焕搭"!
      await guest.click('.term-slot[data-slot-index="0"] [data-slot-action="restart"]');
      await guest.waitForFunction(
        () => {
          const names = JSON.parse(localStorage.getItem('modelcat.terminal.sessionNames.v1') || '{}');
          return names['local-restarted-1'] === '焕搭';
        },
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const afterRestart = await guest.evaluate(() => {
        const slot0 = document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement;
        const activeTab = document.querySelector('.term-tab[data-active="true"]') as HTMLElement;
        const storedNames = JSON.parse(localStorage.getItem('modelcat.terminal.sessionNames.v1') || '{}');
        return {
          s0Primary: slot0.querySelector('.term-slot-tool')?.textContent?.trim(),
          tabTitle: activeTab.querySelector('.term-tab-title')?.textContent?.trim(),
          oldKeyRemoved: !('local-agy-1' in storedNames),
          newKeyValue: storedNames['local-restarted-1'],
        };
      });
      assert.equal(afterRestart.s0Primary, '焕搭');
      assert.equal(afterRestart.tabTitle, '焕搭 / ModelCat');
      assert.equal(afterRestart.oldKeyRemoved, true);
      assert.equal(afterRestart.newKeyValue, '焕搭');

      // Double-click empty area of .term-slot-head STILL toggles Zoom!
      const headWidth = await guest.evaluate(() => {
        const head0 = document.querySelector('.term-slot[data-slot-index="0"] .term-slot-head') as HTMLElement;
        const meta = head0.querySelector('.term-slot-meta') as HTMLElement;
        const titleRect = head0.querySelector('.term-slot-title')!.getBoundingClientRect();
        const actionsRect = head0.querySelector('.term-slot-actions')!.getBoundingClientRect();
        const headRect = head0.getBoundingClientRect();
        // Pick midpoint between title right edge and actions left edge (empty meta area)
        const emptyX = Math.max(titleRect.right + 12, (titleRect.right + actionsRect.left) / 2) - headRect.left;
        return { emptyX, headWidth: headRect.width, hasRoom: actionsRect.left - titleRect.right > 20, metaTag: meta.tagName };
      });
      assert.equal(headWidth.hasRoom, true);
      await guest.dblclick('.term-slot[data-slot-index="0"] .term-slot-head', {
        position: { x: Math.round(headWidth.emptyX), y: 13 },
      });
      await guest.waitForFunction(
        () => (document.querySelector('.term-slot[data-slot-index="0"]') as HTMLElement)?.dataset.zoomedSlot === 'true',
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Restore Zoom, then test renaming the multi-pane workspace tab via double-click on .term-tab-title
      await guest.click('.term-slot[data-slot-index="0"] [data-slot-action="zoom"]');
      await guest.dblclick('.term-tab[data-active="true"] .term-tab-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-tab[data-active="true"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.fill('.term-tab[data-active="true"] input.term-inline-rename', '核心研发');
      await page.keyboard.press('Enter');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      const wsRenamed = await guest.evaluate(() => {
        const activeTab = document.querySelector('.term-tab[data-active="true"]') as HTMLElement;
        const layout = JSON.parse(localStorage.getItem('modelcat.terminal.layout.v1') || '{}');
        const activeWs = (layout.workspaces || []).find((w: { id: string }) => w.id === layout.activeWorkspaceId);
        return {
          tabTitle: activeTab.querySelector('.term-tab-title')?.textContent?.trim(),
          tabSplitBadge: activeTab.querySelector('.term-tab-split-badge')?.textContent?.trim(),
          persistedCustomName: activeWs?.customName,
        };
      });
      assert.equal(wsRenamed.tabTitle, '核心研发');
      assert.equal(wsRenamed.tabSplitBadge, '2 栏');
      assert.equal(wsRenamed.persistedCustomName, '核心研发');

      // Clearing workspace custom name reverts cleanly back to `焕搭 / ModelCat`
      await guest.dblclick('.term-tab[data-active="true"] .term-tab-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-tab[data-active="true"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.fill('.term-tab[data-active="true"] input.term-inline-rename', '');
      await page.keyboard.press('Enter');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const wsReverted = await guest.evaluate(() =>
        document.querySelector('.term-tab[data-active="true"] .term-tab-title')?.textContent?.trim(),
      );
      assert.equal(wsReverted, '焕搭 / ModelCat');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('hardens inline rename lifecycle: zero focus race on dblclick, Cmd+W cancels cleanly, layout/tab transitions never stick suspendFocus, BiDi chars stripped, and 19px slot input height', async (t) => {
    if (!browser) {
      t.skip(skipReason || 'Playwright unavailable');
      return;
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 760 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'networkidle' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'))!;
      assert.ok(guest, 'guest frame must load');

      await guest.waitForFunction(
        () => document.querySelectorAll('.term-tab').length === 3,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: unknown) => void }).__sendToGuest({
          type: 'native-terminal-capability',
          supported: true,
          renderer: 'native',
        });
      });

      // Set up 1x2 split with local-agy-1 and local-agy-2
      await guest.click('#term-layout-btn');
      await guest.click('[data-layout-preset="1x2"]');
      await guest.waitForFunction(
        () => document.querySelectorAll('.term-slot').length === 2,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      await guest.click('.term-slot[data-slot-index="1"] [data-slot-attach-session="local-agy-2"]');
      // Let commitLayoutAndRefresh's post-attach rAF settle before measuring dblclick messages
      await guest.evaluate(
        () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
      );

      // Clear parent messages and double-click inactive slot 0 title -> must NOT emit native-terminal-focus!
      await page.evaluate(() => {
        (window as unknown as { __parentMessages: unknown[] }).__parentMessages.length = 0;
      });
      await guest.dblclick('.term-slot[data-slot-index="0"] .term-slot-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-slot[data-slot-index="0"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );

      // Verify Visual Minor #1: slot inline rename input height is 19px and fontSize is 11.5px
      const inputStyle = await guest.evaluate(() => {
        const input = document.querySelector('.term-slot[data-slot-index="0"] input.term-inline-rename') as HTMLInputElement;
        const cs = getComputedStyle(input);
        return { height: cs.height, fontSize: cs.fontSize };
      });
      assert.equal(inputStyle.height, '19px', 'slot inline rename height must be 19px');
      assert.equal(inputStyle.fontSize, '11.5px', 'slot inline rename fontSize must be 11.5px');

      const focusRaceCheck = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const focusMsgs = msgs.filter((m) => m.type === 'native-terminal-focus');
        const unfocusMsgs = msgs.filter(
          (m) => m.type === 'native-terminal-action' && m.payload?.action === 'unfocus',
        );
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return {
          focusCount: focusMsgs.length,
          unfocusCount: unfocusMsgs.length,
          lastSuspendFocus: syncs[syncs.length - 1]?.payload?.suspendFocus,
        };
      });
      assert.equal(focusRaceCheck.focusCount, 0, 'double-clicking slot title must not fire native-terminal-focus');
      assert.ok(focusRaceCheck.unfocusCount >= 1, 'must send native unfocus action');
      assert.equal(focusRaceCheck.lastSuspendFocus, true);

      // Finding #6: Pressing Meta+w inside inline rename cancels rename WITHOUT closing the session!
      await guest.fill('.term-slot[data-slot-index="0"] input.term-inline-rename', 'should-not-commit');
      await page.keyboard.press('Meta+w');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const afterCmdW = await guest.evaluate(() => ({
        slot0Primary: document.querySelector('.term-slot[data-slot-index="0"] .term-slot-tool')?.textContent?.trim(),
        tabCount: document.querySelectorAll('.term-tab').length,
        slotCount: document.querySelectorAll('.term-slot').length,
      }));
      assert.notEqual(afterCmdW.slot0Primary, 'should-not-commit', 'Cmd+W must cancel without committing');
      assert.equal(afterCmdW.slotCount, 2, 'Cmd+W during rename must NOT close the terminal session');
      assert.equal(afterCmdW.tabCount, 2, 'Cmd+W during rename must NOT close any workspace tab');

      const suspendAfterCmdW = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload?.suspendFocus;
      });
      assert.equal(suspendAfterCmdW, false, 'suspendFocus must reset to false after Cmd+W cancel');

      // Finding #4: BiDi override & zero-width chars are stripped in custom names
      await guest.dblclick('.term-slot[data-slot-index="0"] .term-slot-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-slot[data-slot-index="0"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.fill('.term-slot[data-slot-index="0"] input.term-inline-rename', '\u202EBuild\u200B\tTask\uFEFF');
      await page.keyboard.press('Enter');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const sanitizedName = await guest.evaluate(() =>
        document.querySelector('.term-slot[data-slot-index="0"] .term-slot-tool')?.textContent?.trim(),
      );
      assert.equal(sanitizedName, 'Build Task');

      // Finding #1: Switching layout preset (1x2 -> 1x1) while renaming cancels rename & clears suspendFocus!
      await guest.dblclick('.term-slot[data-slot-index="0"] .term-slot-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-slot[data-slot-index="0"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.click('#term-layout-btn');
      await guest.click('[data-layout-preset="1x1"]');
      await guest.waitForFunction(
        () => !document.querySelector('input.term-inline-rename'),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      const suspendAfterLayoutSwitch = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload?.suspendFocus;
      });
      assert.equal(suspendAfterLayoutSwitch, false, 'switching layout preset must clear suspendFocus');

      // Finding #1 liveness guard: if active rename input is forcefully disconnected, next syncNativeLayout auto-heals suspendFocus!
      await guest.dblclick('.term-tab[data-active="true"] .term-tab-title');
      await guest.waitForFunction(
        () => Boolean(document.querySelector('.term-tab[data-active="true"] input.term-inline-rename')),
        undefined,
        { timeout: 3000, polling: 20 },
      );
      await guest.evaluate(() => {
        const wrap = document.querySelector('.term-tab-rename-wrap');
        wrap?.remove();
        (window as unknown as {
          modelcatTerminal: { syncNativeLayout: (opts?: { immediate?: boolean; force?: boolean }) => void };
        }).modelcatTerminal.syncNativeLayout({ immediate: true, force: true });
      });
      const suspendAfterOrphanHeal = await page.evaluate(() => {
        const msgs = (window as unknown as {
          __parentMessages: Array<{ type: string; payload?: Record<string, unknown> }>;
        }).__parentMessages;
        const syncs = msgs.filter((m) => m.type === 'native-terminal-sync');
        return syncs[syncs.length - 1]?.payload?.suspendFocus;
      });
      assert.equal(suspendAfterOrphanHeal, false, 'ensureInlineRenameAlive must auto-heal disconnected rename input');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });
});
