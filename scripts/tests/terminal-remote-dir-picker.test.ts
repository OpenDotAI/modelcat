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
  fill(selector: string, value: string, options?: { timeout?: number }): Promise<void>;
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
  keyboard: { press(key: string): Promise<void> };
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
  const candidates = [
    ...(process.env.PLAYWRIGHT_MODULE_PATH ? [process.env.PLAYWRIGHT_MODULE_PATH] : []),
    'playwright',
    'playwright-core',
  ];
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
window.__connectOutcome = { ok: true };
window.__connectCalls = [];
window.__hostsRoster = [
  { id: 'local', label: '本机', kind: 'local', connected: true },
  { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
];
window.addEventListener('message', (ev) => {
  const msg = ev.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'modelcat:connect-ssh-host' && msg.requestId) {
    window.__connectCalls.push(msg.hostId);
    const outcome = window.__connectOutcome;
    if (outcome.ok) {
      window.__hostsRoster = window.__hostsRoster.map((h) =>
        h.id === msg.hostId ? { ...h, connected: true, connecting: false, error: undefined } : h
      );
      document.getElementById('guest').contentWindow.postMessage({
        type: 'modelcat:hosts-updated',
        activeHostId: 'local',
        hosts: window.__hostsRoster,
      }, '*');
    }
    document.getElementById('guest').contentWindow.postMessage({
      type: 'modelcat:connect-ssh-host:result',
      requestId: msg.requestId,
      hostId: msg.hostId,
      ok: Boolean(outcome.ok),
      error: outcome.error || undefined,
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
window.Terminal = class FakeTerminal {
  constructor() {
    this.cols = 100;
    this.rows = 30;
    this.options = { fontSize: 13 };
    this.buffer = { active: { baseY: 0, viewportY: 0, getLine: () => null, getNullCell: () => ({ getChars: () => '', getWidth: () => 1 }) } };
  }
  loadAddon() {}
  open(el) { const d = document.createElement('div'); d.className = 'xterm'; el.appendChild(d); }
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
window.WebSocket = class FakeWs {
  constructor() { this.readyState = 1; setTimeout(() => this.onopen && this.onopen(), 5); }
  send() {}
  close() { this.readyState = 3; }
};
window.modelcatVisuals = { setIcon() {} };
window.modelcatLauncher = {
  getQuickLaunchState() {
    return {
      activeTool: 'agy',
      toolLabel: 'Antigravity',
      projectDir: '/Users/creek/local-app',
      recentDirs: ['/Users/creek/local-app'],
      canPickDir: true,
      isRemote: false,
      hasUsableAccount: true,
      hasAnyToolAccount: true,
      launching: false,
      canLaunch: true,
      disabledReason: '',
      skipPermissions: false,
      skipPermissionsTitle: '跳过确认',
      cliMissing: false,
      cliMissingText: '',
      cliInstallCommand: '',
      errorText: '',
      errorCode: '',
      errorEgressReason: '',
      selectedModel: '',
      selectedModelDisplay: '自动（使用 Antigravity 默认模型）',
      selectedModelBadge: '',
      selectedModelIsAuto: true,
      selectedModelStale: false,
      pickerAutoItem: { value: '', displayName: '自动', sourceBadge: '', groupLabel: '', isAuto: true },
      pickerGroups: [],
    };
  },
  subscribeQuickLaunch() { return () => {}; },
  prepareQuickLaunch() {},
  setQuickLaunchTool() {},
  setQuickLaunchProjectDir() {},
  setQuickLaunchModel() {},
  setQuickLaunchSkipPermissions() {},
  pickQuickLaunchDir() { return Promise.resolve(null); },
  launchEmbeddedFromQuickLaunch() { return Promise.resolve({ ok: true }); },
};
</script>
<script src="/terminal.js"></script>
<script>
window.__apiCalls = [];
window.__createdSessions = { local: [], 'host-macmini': [] };
window.__localSessions = [
  { id: 'local-s1', title: 'zsh', tool_kind: 'shell', cwd: '/Users/creek/local-app', status: 'running', agent_state: 'idle', cols: 100, rows: 30 },
];

const remoteFs = {
  '/Users/mini': {
    dir: '/Users/mini',
    parent: '/Users',
    entries: [
      { name: 'workspace', path: '/Users/mini/workspace', kind: 'dir', ext: '', size: 0, modified_ms: 10 },
      { name: 'Documents', path: '/Users/mini/Documents', kind: 'dir', ext: '', size: 0, modified_ms: 8 },
      { name: 'notes.md', path: '/Users/mini/notes.md', kind: 'markdown', ext: 'md', size: 120, modified_ms: 9 },
    ],
  },
  '/Users/mini/workspace': {
    dir: '/Users/mini/workspace',
    parent: '/Users/mini',
    entries: [
      { name: 'my-project', path: '/Users/mini/workspace/my-project', kind: 'dir', ext: '', size: 0, modified_ms: 20 },
      { name: 'lab-demo', path: '/Users/mini/workspace/lab-demo', kind: 'dir', ext: '', size: 0, modified_ms: 15 },
      { name: 'README.md', path: '/Users/mini/workspace/README.md', kind: 'markdown', ext: 'md', size: 80, modified_ms: 12 },
    ],
  },
  '/Users/mini/workspace/my-project': {
    dir: '/Users/mini/workspace/my-project',
    parent: '/Users/mini/workspace',
    entries: [
      { name: 'src', path: '/Users/mini/workspace/my-project/src', kind: 'dir', ext: '', size: 0, modified_ms: 30 },
      { name: 'package.json', path: '/Users/mini/workspace/my-project/package.json', kind: 'text', ext: 'json', size: 300, modified_ms: 25 },
    ],
  },
  '/Users/mini/Documents': {
    dir: '/Users/mini/Documents',
    parent: '/Users/mini',
    entries: [],
  },
};

const mockApi = async (url, body) => {
  window.__apiCalls.push({ method: body !== undefined ? 'POST' : 'GET', url, body });
  if (url === '/api/terminal/sessions' && body === undefined) {
    return { sessions: window.__localSessions };
  }
  if (url === '/api/terminal/sessions' && body !== undefined) {
    const created = { id: 'local-new-' + (window.__createdSessions.local.length + 1), title: 'zsh', tool_kind: 'shell', cwd: '/Users/creek/local-app', status: 'running', agent_state: 'idle', cols: 100, rows: 30 };
    window.__createdSessions.local.push(created);
    window.__localSessions.push(created);
    return created;
  }
  if (url === '/api/ssh-proxy/host-macmini/api/terminal/sessions' && body === undefined) {
    return { sessions: [] };
  }
  if (url === '/api/ssh-proxy/host-macmini/api/terminal/sessions' && body !== undefined) {
    const created = {
      id: 'ssh-new-' + (window.__createdSessions['host-macmini'].length + 1),
      title: body.tool || 'agy',
      tool_kind: body.tool || 'agy',
      cwd: body.cwd || '/Users/mini',
      model_id: body.model_id || null,
      status: 'running',
      agent_state: 'idle',
      cols: 100,
      rows: 30,
    };
    window.__createdSessions['host-macmini'].push(created);
    return created;
  }
  if (url === '/api/ssh-proxy/host-macmini/api/launcher/terminals') {
    return {
      last_project_dir: '/Users/mini/workspace/lab-demo',
      recent_projects: ['/Users/mini/workspace/lab-demo'],
      cli_tools: {
        agy: { installed: true },
        codex: { installed: true },
        claude: { installed: true },
      },
    };
  }
  if (url === '/api/ssh-proxy/host-macmini/api/status') {
    if (window.__remoteStatusMode === 'structured') {
      return {
        version: '0.3.4',
        available_models: [
          'gemini-2.5-pro',
          'gpt-5.3-codex',
          'claude-opus-4-6',
          'ollama/qwen3:8b',
        ],
        local_models: ['gemini-2.5-pro', 'gpt-5.3-codex', 'claude-opus-4-6'],
        ollama_models: ['ollama/qwen3:8b'],
        connections: [
          {
            id: 'conn-agy',
            label: 'Antigravity',
            protocol: 'antigravity',
            enabled: true,
            models: [{ id: 'gemini-2.5-pro', name: 'gemini-2.5-pro', cli_model: 'gemini-2.5-pro' }],
          },
          {
            id: 'conn-codex',
            label: 'Codex OAuth',
            source_kind: 'oauth_codex',
            protocol: 'responses',
            enabled: true,
            models: [{ id: 'gpt-5.3-codex', name: 'gpt-5.3-codex', cli_model: 'gpt-5.3-codex' }],
          },
          {
            id: 'conn-claude',
            label: 'Claude Official',
            protocol: 'messages',
            enabled: true,
            models: [{ id: 'claude-opus-4-6', name: 'claude-opus-4-6', cli_model: 'claude-opus-4-6' }],
          },
          {
            id: 'conn-ollama',
            label: 'Ollama',
            protocol: 'ollama',
            enabled: true,
            models: [{ id: 'ollama/qwen3:8b', name: 'ollama/qwen3:8b', cli_model: 'ollama/qwen3:8b' }],
          },
        ],
      };
    }
    return {
      version: '0.3.4',
      available_models: [
        'gemini-2.5-pro',
        'gemini-2.5-flash',
        'gpt-5.3-codex',
        'claude-opus-4-6',
        'text-embedding-004',
      ],
      local_models: ['gemini-2.5-pro'],
      ollama_models: ['ollama/qwen3:8b'],
      connections: [],
    };
  }
  if (url === '/api/ssh-proxy/host-slow/api/launcher/terminals') {
    await new Promise((r) => setTimeout(r, 120));
    return {
      last_project_dir: '/Users/slow/app',
      recent_projects: ['/Users/slow/app'],
      cli_tools: { agy: { installed: true }, codex: { installed: true }, claude: { installed: true } },
    };
  }
  if (url === '/api/ssh-proxy/host-slow/api/status') {
    await new Promise((r) => setTimeout(r, 120));
    return { version: '0.3.4', available_models: ['gemini-2.5-pro'], connections: [] };
  }
  if (url.startsWith('/api/ssh-proxy/host-slow/api/terminal/files')) {
    return { dir: '/Users/slow', parent: '/Users', entries: [] };
  }
  if (url === '/api/ssh-proxy/host-slow/api/terminal/sessions' && body === undefined) {
    return { sessions: [] };
  }
  if (url.startsWith('/api/ssh-proxy/host-macmini/api/terminal/files')) {
    const parsed = new URL(url, 'http://127.0.0.1');
    const dir = parsed.searchParams.get('dir') || '/Users/mini';
    if (!remoteFs[dir]) {
      throw new Error('目录不存在');
    }
    return remoteFs[dir];
  }
  if (url.endsWith('/ticket') || url.endsWith('/ws-ticket')) {
    return { ticket: 'mock-ticket' };
  }
  if (url.includes('/artifacts')) {
    return { artifacts: [] };
  }
  return {};
};
mockApi.delete = async () => ({ ok: true });

window.modelcatTerminal.configure(mockApi, () => {}, { getAuthToken: () => 'local-auth-token' });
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

describe('Quick Launch remote directory picker, remote model list, connect retry & single/multi-host + menu (Playwright)', () => {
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

  it('auto-fills remote dir, populates remote models from available_models, browses nested dirs & persists recent dirs', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'));
      assert.ok(guest, 'expected guest iframe');

      await guest.waitForFunction(() => document.querySelectorAll('.term-tab').length === 1, undefined, { timeout: 5000, polling: 20 });

      // Single-host mode: clicking + immediately creates a local shell without opening #term-new-shell-menu!
      await guest.click('#term-new-shell');
      await guest.waitForFunction(
        () => ((window as unknown as { __createdSessions: Record<string, unknown[]> }).__createdSessions.local || []).length === 1,
        undefined,
        { timeout: 4000, polling: 20 },
      );
      const singleHostMenuHidden = await guest.evaluate(() => Boolean(document.getElementById('term-new-shell-menu')?.hidden));
      assert.equal(singleHostMenuHidden, true, 'single-host + click must not open host menu');

      // Switch to multi-host roster (本机 + connected Mac Mini).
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

      // Open Quick Launch and switch target host to Mac Mini.
      await guest.click('#term-quick-launch-btn');
      await guest.waitForFunction(() => !document.getElementById('term-quick-launch')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('#term-ql-host-picker [data-host-id="host-macmini"]');

      // Wait for default dir auto-fill from remote launcher + home dir and clickable recent chips + 浏览 button!
      await guest.waitForFunction(
        () => (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value === '/Users/mini/workspace/lab-demo',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      const initialRemoteQl = await guest.evaluate(() => ({
        chooseDirHidden: Boolean(document.getElementById('term-ql-choose-dir')?.hidden),
        chooseDirText: document.getElementById('term-ql-choose-dir')?.textContent?.trim(),
        recentChips: Array.from(document.querySelectorAll('#term-ql-recent-dirs .recent-chip')).map((el) => ({
          text: el.textContent?.trim(),
          title: (el as HTMLElement).title,
        })),
        submitDisabled: (document.getElementById('term-ql-submit') as HTMLButtonElement | null)?.disabled,
      }));
      assert.equal(initialRemoteQl.chooseDirHidden, false, '浏览 button must be visible for remote hosts');
      assert.equal(initialRemoteQl.chooseDirText, '浏览');
      assert.equal(initialRemoteQl.submitDisabled, false);
      assert.deepEqual(
        initialRemoteQl.recentChips.map((c) => c.title),
        ['/Users/mini/workspace/lab-demo', '/Users/mini'],
      );

      // Verify remote model picker is filtered by active tool (legacy flat fallback):
      // Under agy -> ONLY Gemini models (never codex/claude/ollama/embedding)!
      await guest.click('#term-ql-model-trigger');
      await guest.waitForFunction(() => !document.getElementById('term-ql-model-panel')?.hidden, undefined, { timeout: 3000, polling: 20 });
      const agyModelValues = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.ok(agyModelValues.includes('gemini-2.5-pro'), `expected gemini-2.5-pro in ${JSON.stringify(agyModelValues)}`);
      assert.ok(agyModelValues.includes('gemini-2.5-flash'), `expected gemini-2.5-flash in ${JSON.stringify(agyModelValues)}`);
      assert.ok(!agyModelValues.includes('gpt-5.3-codex'), `agy must not leak codex models: ${JSON.stringify(agyModelValues)}`);
      assert.ok(!agyModelValues.includes('claude-opus-4-6'), `agy must not leak claude models: ${JSON.stringify(agyModelValues)}`);
      assert.ok(!agyModelValues.includes('ollama/qwen3:8b'), `agy must not leak ollama models: ${JSON.stringify(agyModelValues)}`);
      assert.ok(!agyModelValues.includes('text-embedding-004'), 'non-chat embedding model must be filtered out');

      // Filter model search and pick gemini-2.5-pro under agy.
      await guest.fill('#term-ql-model-search', '2.5-pro');
      const filteredValues = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.deepEqual(filteredValues, ['gemini-2.5-pro']);
      await guest.click('#term-ql-model-results .launcher-model-option[data-value="gemini-2.5-pro"]');
      const selectedModelName = await guest.evaluate(() => document.getElementById('term-ql-model-name')?.textContent?.trim());
      assert.equal(selectedModelName, 'gemini-2.5-pro');

      // Switching to codex shows codex + ollama models ONLY and resets display to auto (never keeping gemini-2.5-pro)!
      await guest.click('#term-ql-tools button[data-ql-tool="codex"]');
      const codexDisplay = await guest.evaluate(() => document.getElementById('term-ql-model-name')?.textContent?.trim());
      assert.equal(codexDisplay, '自动（使用 Codex 默认模型）', `expected auto model on codex switch, got: ${codexDisplay}`);
      await guest.click('#term-ql-model-trigger');
      await guest.waitForFunction(() => !document.getElementById('term-ql-model-panel')?.hidden, undefined, { timeout: 3000, polling: 20 });
      const codexModelValues = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.ok(codexModelValues.includes('gpt-5.3-codex'), `expected gpt-5.3-codex in ${JSON.stringify(codexModelValues)}`);
      assert.ok(codexModelValues.includes('ollama/qwen3:8b'), `expected ollama model for codex in ${JSON.stringify(codexModelValues)}`);
      assert.ok(!codexModelValues.includes('gemini-2.5-pro'), `codex must not leak gemini: ${JSON.stringify(codexModelValues)}`);
      assert.ok(!codexModelValues.includes('claude-opus-4-6'), `codex must not leak claude: ${JSON.stringify(codexModelValues)}`);
      await guest.click('#term-ql-model-trigger');

      // Switching to claude shows ONLY claude models (zero ollama/gemini/codex)!
      await guest.click('#term-ql-tools button[data-ql-tool="claude"]');
      await guest.click('#term-ql-model-trigger');
      await guest.waitForFunction(() => !document.getElementById('term-ql-model-panel')?.hidden, undefined, { timeout: 3000, polling: 20 });
      const claudeModelValues = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.ok(claudeModelValues.includes('claude-opus-4-6'), `expected claude-opus-4-6 in ${JSON.stringify(claudeModelValues)}`);
      assert.ok(!claudeModelValues.includes('gpt-5.3-codex'), `claude must not leak codex: ${JSON.stringify(claudeModelValues)}`);
      assert.ok(!claudeModelValues.includes('ollama/qwen3:8b'), `claude must not leak ollama: ${JSON.stringify(claudeModelValues)}`);
      await guest.click('#term-ql-model-trigger');

      // Switch back to agy -> remembers gemini-2.5-pro!
      await guest.click('#term-ql-tools button[data-ql-tool="agy"]');
      const rememberedAgyModel = await guest.evaluate(() => document.getElementById('term-ql-model-name')?.textContent?.trim());
      assert.equal(rememberedAgyModel, 'gemini-2.5-pro');

      // Open inline Remote Directory Picker via 浏览 button!
      // Initial dir `/Users/mini/workspace/lab-demo` is not in remoteFs -> automatically falls back to remote $HOME `/Users/mini`!
      await guest.click('#term-ql-choose-dir');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Verify only folders (not notes.md) are listed!
      const homeEntries = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-rdir-list .term-ql-rdir-item')).map((el) => (el as HTMLElement).dataset.path),
      );
      assert.deepEqual(homeEntries, ['/Users/mini/Documents', '/Users/mini/workspace']);

      // Drill down: workspace -> my-project!
      await guest.click('#term-ql-rdir-list .term-ql-rdir-item[data-path="/Users/mini/workspace"]');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini/workspace',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      await guest.click('#term-ql-rdir-list .term-ql-rdir-item[data-path="/Users/mini/workspace/my-project"]');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini/workspace/my-project',
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Navigate ↑ 上级目录 -> back to /Users/mini/workspace, then ~ 主目录 -> /Users/mini, then back into workspace/my-project!
      await guest.click('#term-ql-rdir-up');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini/workspace',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      await guest.click('#term-ql-rdir-home');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      await guest.click('#term-ql-rdir-list .term-ql-rdir-item[data-path="/Users/mini/workspace"]');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini/workspace',
        undefined,
        { timeout: 4000, polling: 20 },
      );
      await guest.click('#term-ql-rdir-list .term-ql-rdir-item[data-path="/Users/mini/workspace/my-project"]');
      await guest.waitForFunction(
        () => document.getElementById('term-ql-rdir-path')?.title === '/Users/mini/workspace/my-project',
        undefined,
        { timeout: 4000, polling: 20 },
      );

      // Click 选择当前目录 -> fills #term-ql-dir, closes picker, persists to localStorage, enables 启动 Antigravity!
      await guest.click('#term-ql-rdir-select');
      const afterPick = await guest.evaluate(() => ({
        pickerHidden: Boolean(document.getElementById('term-ql-remote-dir-picker')?.hidden),
        inputValue: (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value,
        submitDisabled: (document.getElementById('term-ql-submit') as HTMLButtonElement | null)?.disabled,
        persisted: JSON.parse(window.localStorage.getItem('modelcat_remote_ql_dirs_v1') || '{}'),
      }));
      assert.equal(afterPick.pickerHidden, true);
      assert.equal(afterPick.inputValue, '/Users/mini/workspace/my-project');
      assert.equal(afterPick.submitDisabled, false);
      assert.deepEqual(afterPick.persisted['host-macmini'], ['/Users/mini/workspace/my-project']);

      // Press Esc while inline dir picker is open -> closes ONLY dir picker, keeps Quick Launch open!
      await guest.click('#term-ql-choose-dir');
      await guest.waitForFunction(() => !document.getElementById('term-ql-remote-dir-picker')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await page.keyboard.press('Escape');
      const afterEsc = await guest.evaluate(() => ({
        dirPickerHidden: Boolean(document.getElementById('term-ql-remote-dir-picker')?.hidden),
        qlHidden: Boolean(document.getElementById('term-quick-launch')?.hidden),
      }));
      assert.equal(afterEsc.dirPickerHidden, true, 'Esc must close inline remote dir picker first');
      assert.equal(afterEsc.qlHidden, false, 'Esc must keep Quick Launch modal open when dir picker was open');

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('shows inline 重试连接 button on remote connect failure and recovers on retry', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'));
      assert.ok(guest, 'expected guest iframe');

      await guest.waitForFunction(() => document.querySelectorAll('.term-tab').length === 1, undefined, { timeout: 5000, polling: 20 });

      // Configure disconnected Mac Mini whose first connect attempt fails.
      await page.evaluate(() => {
        const w = window as unknown as {
          __connectOutcome: { ok: boolean; error?: string };
          __hostsRoster: Array<Record<string, unknown>>;
          __sendToGuest: (m: Record<string, unknown>) => void;
        };
        w.__connectOutcome = {
          ok: false,
          error: 'SSH 隧道进程意外提前退出（退出码 0），请检查远端 sshd 是否开启 AllowTcpForwarding 或本机 ~/.ssh/config 转发配置',
        };
        w.__hostsRoster = [
          { id: 'local', label: '本机', kind: 'local', connected: true },
          { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: false },
        ];
        w.__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: w.__hostsRoster,
        });
      });

      await guest.click('#term-quick-launch-btn');
      await guest.waitForFunction(() => !document.getElementById('term-quick-launch')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('#term-ql-host-picker [data-host-id="host-macmini"]');

      // Verify error text + inline 重试连接 button appear!
      await guest.waitForFunction(
        () => Boolean(document.querySelector('#term-ql-error .term-ql-retry-btn')),
        undefined,
        { timeout: 4000, polling: 20 },
      );
      const errState = await guest.evaluate(() => ({
        errorText: document.getElementById('term-ql-error')?.textContent?.trim() || '',
        retryText: document.querySelector('#term-ql-error .term-ql-retry-btn')?.textContent?.trim() || '',
        submitDisabled: (document.getElementById('term-ql-submit') as HTMLButtonElement | null)?.disabled,
      }));
      assert.ok(errState.errorText.includes('退出码 0'), `expected exit code 0 message: ${errState.errorText}`);
      assert.equal(errState.retryText, '重试连接');
      assert.equal(errState.submitDisabled, true);

      // Flip next connect attempt to succeed and click 重试连接!
      await page.evaluate(() => {
        (window as unknown as { __connectOutcome: { ok: boolean } }).__connectOutcome = { ok: true };
      });
      await guest.click('#term-ql-error .term-ql-retry-btn');

      // Wait for connection recovery, error clearing, and default directory auto-fill!
      await guest.waitForFunction(
        () =>
          Boolean(document.getElementById('term-ql-error')?.hidden)
          && (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value === '/Users/mini/workspace/lab-demo'
          && !(document.getElementById('term-ql-submit') as HTMLButtonElement | null)?.disabled,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });

  it('prevents cross-tool/Ollama leakage with structured /api/status, guards per-host loadSeq & rdir host switch, closes newShellMenu, and refreshes status after 浏览 connect', async (t) => {
    if (!resolved.browserType) {
      t.skip(resolved.skipReason || 'playwright unavailable');
      return;
    }
    const context = await browser!.newContext({ viewport: { width: 1280, height: 820 } });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
    });

    try {
      await page.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
      const guest = page.frames().find((f) => f.url().includes('/guest.html'));
      assert.ok(guest, 'expected guest iframe');

      await guest.waitForFunction(() => document.querySelectorAll('.term-tab').length === 1, undefined, { timeout: 5000, polling: 20 });

      // Enable structured /api/status mode on Mac Mini (with connections + available_models + ollama_models).
      await guest.evaluate(() => {
        (window as unknown as { __remoteStatusMode: string }).__remoteStatusMode = 'structured';
      });

      // Push 3-host roster: local + connected Mac Mini + connected Slow Host.
      await page.evaluate(() => {
        const w = window as unknown as {
          __hostsRoster: Array<Record<string, unknown>>;
          __sendToGuest: (m: Record<string, unknown>) => void;
        };
        w.__hostsRoster = [
          { id: 'local', label: '本机', kind: 'local', connected: true },
          { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: true },
          { id: 'host-slow', label: 'Slow Box', kind: 'ssh', sshTarget: 'slowbox', connected: true },
        ];
        w.__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: w.__hostsRoster,
        });
      });

      // 1) Finding #8: Open #term-new-shell-menu, then switch layout preset -> menu closes cleanly!
      await guest.click('#term-new-shell');
      await guest.waitForFunction(() => !document.getElementById('term-new-shell-menu')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('#term-info-proxy-badge');
      await guest.waitForFunction(() => Boolean(document.getElementById('term-new-shell-menu')?.hidden), undefined, { timeout: 3000, polling: 20 });

      // Reopen #term-new-shell-menu, click workspace tab -> menu closes cleanly!
      await guest.click('#term-new-shell');
      await guest.waitForFunction(() => !document.getElementById('term-new-shell-menu')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('.term-tab-main');
      await guest.waitForFunction(() => Boolean(document.getElementById('term-new-shell-menu')?.hidden), undefined, { timeout: 3000, polling: 20 });

      // 2) Finding #6 (per-host loadSeq): Open Quick Launch, click Slow Box, immediately switch to Mac Mini before Slow Box resolves,
      //    then switch back to Slow Box -> Slow Box must NOT be stranded in loading=true!
      await guest.click('#term-quick-launch-btn');
      await guest.waitForFunction(() => !document.getElementById('term-quick-launch')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('#term-ql-host-picker [data-host-id="host-slow"]');
      await guest.click('#term-ql-host-picker [data-host-id="host-macmini"]');

      // Wait for Mac Mini structured status to load.
      await guest.waitForFunction(
        () => (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value === '/Users/mini/workspace/lab-demo',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Verify Slow Box finished cleanly in the background (switching back shows submit enabled, never stuck loading).
      await guest.click('#term-ql-host-picker [data-host-id="host-slow"]');
      await guest.waitForFunction(
        () =>
          (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value === '/Users/slow/app'
          && !(document.getElementById('term-ql-submit') as HTMLButtonElement | null)?.disabled,
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // 3) Findings #4 & #5 (structured /api/status): Switch to Mac Mini, verify zero cross-tool/Ollama leakage!
      await guest.click('#term-ql-host-picker [data-host-id="host-macmini"]');
      await guest.waitForFunction(
        () => (document.getElementById('term-ql-dir') as HTMLInputElement | null)?.value === '/Users/mini/workspace/lab-demo',
        undefined,
        { timeout: 5000, polling: 20 },
      );

      // Under agy: ONLY gemini-2.5-pro (no gpt-5.3-codex, claude-opus-4-6, ollama/qwen3:8b)!
      await guest.click('#term-ql-model-trigger');
      await guest.waitForFunction(() => !document.getElementById('term-ql-model-panel')?.hidden, undefined, { timeout: 3000, polling: 20 });
      const structuredAgyModels = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.deepEqual(structuredAgyModels, ['', 'gemini-2.5-pro']);

      // Select gemini-2.5-pro under agy, then switch to claude and submit -> MUST submit model_id: null (NEVER gemini-2.5-pro)!
      await guest.click('#term-ql-model-results .launcher-model-option[data-value="gemini-2.5-pro"]');
      await guest.click('#term-ql-tools button[data-ql-tool="claude"]');
      await guest.click('#term-ql-model-trigger');
      const structuredClaudeModels = await guest.evaluate(() =>
        Array.from(document.querySelectorAll('#term-ql-model-results .launcher-model-option')).map((el) => (el as HTMLElement).dataset.value),
      );
      assert.deepEqual(structuredClaudeModels, ['', 'claude-opus-4-6']);
      await guest.click('#term-ql-model-trigger');

      await guest.click('#term-ql-submit');
      await guest.waitForFunction(
        () => ((window as unknown as { __createdSessions: Record<string, Array<{ tool_kind: string; model_id: string | null }>> }).__createdSessions['host-macmini'] || []).length === 1,
        undefined,
        { timeout: 5000, polling: 20 },
      );
      const launchedSession = await guest.evaluate(
        () => (window as unknown as { __createdSessions: Record<string, Array<{ tool_kind: string; model_id: string | null }>> }).__createdSessions['host-macmini'][0],
      );
      assert.equal(launchedSession.tool_kind, 'claude');
      assert.equal(launchedSession.model_id, null, 'switching tools must NEVER submit stale model ID from another tool');

      // 4) Finding #6 (stale host rdir guard on roster update): Reopen Quick Launch on Mac Mini, open rdir,
      //    then receive hosts-updated switching activeHostId to local -> rdir MUST close immediately!
      await guest.click('#term-quick-launch-btn');
      await guest.waitForFunction(() => !document.getElementById('term-quick-launch')?.hidden, undefined, { timeout: 3000, polling: 20 });
      await guest.click('#term-ql-host-picker [data-host-id="host-macmini"]');
      await guest.click('#term-ql-choose-dir');
      await guest.waitForFunction(() => !document.getElementById('term-ql-remote-dir-picker')?.hidden, undefined, { timeout: 4000, polling: 20 });

      await page.evaluate(() => {
        (window as unknown as { __sendToGuest: (m: Record<string, unknown>) => void }).__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: [{ id: 'local', label: '本机', kind: 'local', connected: true }],
        });
      });
      await guest.waitForFunction(() => Boolean(document.getElementById('term-ql-remote-dir-picker')?.hidden), undefined, { timeout: 3000, polling: 20 });

      // 5) Finding #11 (refresh remote /api/status & /api/launcher/terminals after connecting via 浏览):
      //    Reset to a brand-new disconnected host whose initial auto-connect fails, then recover via 浏览 button!
      await guest.click('#term-ql-close');
      await page.evaluate(() => {
        const w = window as unknown as {
          __connectOutcome: { ok: boolean; error?: string };
          __hostsRoster: Array<Record<string, unknown>>;
          __sendToGuest: (m: Record<string, unknown>) => void;
        };
        w.__connectOutcome = { ok: false, error: '首次连接失败' };
        w.__hostsRoster = [
          { id: 'local', label: '本机', kind: 'local', connected: true },
          { id: 'host-slow', label: 'Slow Box', kind: 'ssh', sshTarget: 'slowbox', connected: false },
        ];
        w.__sendToGuest({
          type: 'modelcat:hosts-updated',
          activeHostId: 'local',
          hosts: w.__hostsRoster,
        });
      });

      // Open fresh page for clean remoteQlByHost state (statusSnapshot === null for host-macmini).
      const page2 = await context.newPage();
      page2.on('pageerror', (err) => errors.push(`page2 pageerror: ${err.message}`));
      try {
        await page2.goto(`http://127.0.0.1:${port}/harness.html`, { waitUntil: 'load' });
        const guest2 = page2.frames().find((f) => f.url().includes('/guest.html'));
        assert.ok(guest2, 'expected guest2 iframe');
        await guest2.waitForFunction(() => document.querySelectorAll('.term-tab').length === 1, undefined, { timeout: 5000, polling: 20 });

        await page2.evaluate(() => {
          const w = window as unknown as {
            __connectOutcome: { ok: boolean; error?: string };
            __hostsRoster: Array<Record<string, unknown>>;
            __sendToGuest: (m: Record<string, unknown>) => void;
          };
          w.__connectOutcome = { ok: false, error: '首次连接失败' };
          w.__hostsRoster = [
            { id: 'local', label: '本机', kind: 'local', connected: true },
            { id: 'host-macmini', label: 'Mac Mini', kind: 'ssh', sshTarget: 'macmini', connected: false },
          ];
          w.__sendToGuest({
            type: 'modelcat:hosts-updated',
            activeHostId: 'local',
            hosts: w.__hostsRoster,
          });
        });

        await guest2.click('#term-quick-launch-btn');
        await guest2.waitForFunction(() => !document.getElementById('term-quick-launch')?.hidden, undefined, { timeout: 3000, polling: 20 });
        await guest2.click('#term-ql-host-picker [data-host-id="host-macmini"]');
        await guest2.waitForFunction(() => Boolean(document.querySelector('#term-ql-error .term-ql-retry-btn')), undefined, { timeout: 4000, polling: 20 });

        // Now flip connect to succeed and click 浏览 directly!
        await page2.evaluate(() => {
          (window as unknown as { __connectOutcome: { ok: boolean } }).__connectOutcome = { ok: true };
        });
        await guest2.click('#term-ql-choose-dir');

        // rdir opens & loads remote $HOME while background refresh ALSO fetches /api/status + /api/launcher/terminals!
        await guest2.waitForFunction(
          () =>
            !document.getElementById('term-ql-remote-dir-picker')?.hidden
            && document.getElementById('term-ql-rdir-path')?.title === '/Users/mini',
          undefined,
          { timeout: 5000, polling: 20 },
        );
        await guest2.waitForFunction(
          () => {
            const calls = (window as unknown as { __apiCalls: Array<{ url: string }> }).__apiCalls;
            return calls.some((c) => c.url === '/api/ssh-proxy/host-macmini/api/status')
              && calls.some((c) => c.url === '/api/ssh-proxy/host-macmini/api/launcher/terminals');
          },
          undefined,
          { timeout: 5000, polling: 20 },
        );
        // Confirm rdir stayed open throughout the background refresh!
        const rdirStillOpen = await guest2.evaluate(() => !document.getElementById('term-ql-remote-dir-picker')?.hidden);
        assert.equal(rdirStillOpen, true, 'background status refresh after 浏览 connect must keep rdir open');
      } finally {
        await page2.close();
      }

      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      await context.close();
    }
  });
});
