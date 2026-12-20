import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface FrameScheduler {
  now: () => number;
  requestFrame: (cb: () => void) => number;
  cancelFrame: (id: number) => void;
}

interface SlidingWindowFpsCounterInstance {
  recordFrame(nowMs: number): void;
  getFps(nowMs: number): number;
  reset(): void;
}

interface CoalescedFrameFpsTrackerInstance {
  notifyRender(): void;
  getFps(nowMs?: number): number;
  format(nowMs?: number): string;
  reset(): void;
}

interface ShortcutKeyLike {
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  code?: string;
  key?: string;
}

interface FpsHudModule {
  TERMINAL_FPS_HUD_STORAGE_KEY: string;
  DEFAULT_FPS_WINDOW_MS: number;
  formatWebFpsHudText(fps: number): string;
  isToggleFpsHudShortcut(ev: ShortcutKeyLike, isMac: boolean): boolean;
  SlidingWindowFpsCounter: new (windowMs?: number) => SlidingWindowFpsCounterInstance;
  CoalescedFrameFpsTracker: new (
    scheduler: FrameScheduler,
    windowMs?: number,
  ) => CoalescedFrameFpsTrackerInstance;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const FPS_HUD_TS_URL = pathToFileURL(
  path.resolve(REPO_ROOT, 'apps/seller/web-src/terminal/fps-hud.ts'),
).href;

async function loadFpsHudModule(): Promise<FpsHudModule> {
  return (await import(FPS_HUD_TS_URL)) as FpsHudModule;
}

describe('Terminal Refresh FPS HUD', () => {
  it('computes exact sliding-window FPS and falls back to 0 when idle', async () => {
    const { SlidingWindowFpsCounter } = await loadFpsHudModule();
    const counter = new SlidingWindowFpsCounter(1000);

    assert.equal(counter.getFps(0), 0);

    // 60 frames spaced across [1000, 1984) -> all inside [984, 1984]
    for (let i = 0; i < 60; i++) {
      counter.recordFrame(1000 + i * 16.4);
    }
    assert.equal(counter.getFps(1999), 60);

    // Half a second later: frames before 1500ms expire
    const midFps = counter.getFps(2500);
    assert.ok(midFps > 0 && midFps < 60, `expected partial window decay, got ${midFps}`);

    // > 1s after the last frame -> idle fallback to 0
    assert.equal(counter.getFps(3000), 0);

    // Compaction path after >128 frames
    for (let i = 0; i < 200; i++) {
      counter.recordFrame(4000 + i * 20);
    }
    // Window [7000, 8000] covers i = 150..199 (50 frames)
    assert.equal(counter.getFps(8000), 50);

    counter.reset();
    assert.equal(counter.getFps(8000), 0);
  });

  it('coalesces multiple onRender notifications within one animation frame into a single frame', async () => {
    const { CoalescedFrameFpsTracker } = await loadFpsHudModule();

    let nowMs = 1000;
    let nextRafId = 1;
    const rafQueue = new Map<number, () => void>();
    const cancelledIds: number[] = [];

    const scheduler: FrameScheduler = {
      now: () => nowMs,
      requestFrame: cb => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelFrame: id => {
        cancelledIds.push(id);
        rafQueue.delete(id);
      },
    };

    const flushRaf = (): void => {
      const callbacks = Array.from(rafQueue.values());
      rafQueue.clear();
      for (const cb of callbacks) cb();
    };

    const tracker = new CoalescedFrameFpsTracker(scheduler, 1000);
    assert.equal(tracker.getFps(), 0);
    assert.equal(tracker.format(), '网页 0 FPS');

    // Simulate 8 partial-row xterm onRender fires in a single frame
    for (let i = 0; i < 8; i++) {
      tracker.notifyRender();
    }
    assert.equal(rafQueue.size, 1, 'must schedule only one rAF per frame');
    assert.equal(tracker.getFps(), 0, 'frame is only counted when rAF commits');

    nowMs = 1016;
    flushRaf();
    assert.equal(tracker.getFps(), 1, '8 partial renders in 1 frame must count as 1 FPS');
    assert.equal(tracker.format(), '网页 1 FPS');

    // Simulate 47 more distinct frames over the next ~950ms (total 48 FPS)
    for (let f = 0; f < 47; f++) {
      nowMs += 20;
      tracker.notifyRender();
      tracker.notifyRender();
      flushRaf();
    }
    assert.equal(tracker.getFps(), 48);
    assert.equal(tracker.format(), '网页 48 FPS');

    // Idle for > 1s -> drops back to 0 FPS
    nowMs += 1050;
    assert.equal(tracker.getFps(), 0);
    assert.equal(tracker.format(), '网页 0 FPS');

    // Pending rAF is cancelled cleanly on reset()
    tracker.notifyRender();
    assert.equal(rafQueue.size, 1);
    tracker.reset();
    assert.equal(rafQueue.size, 0);
    assert.equal(cancelledIds.length, 1);
    assert.equal(tracker.getFps(), 0);
  });

  it('formats Web FPS HUD labels cleanly and never contains middle dot (·)', async () => {
    const { formatWebFpsHudText, TERMINAL_FPS_HUD_STORAGE_KEY } = await loadFpsHudModule();

    assert.equal(TERMINAL_FPS_HUD_STORAGE_KEY, 'modelcat_terminal_fps_hud_v1');

    const samples = [-5, 0, 1, 23.6, 48, 60, 120, Number.NaN, Number.POSITIVE_INFINITY];
    for (const sample of samples) {
      const text = formatWebFpsHudText(sample);
      assert.ok(!text.includes('·'), `HUD text must never contain middle dot: ${text}`);
      assert.match(text, /^网页 \d+ FPS$/);
    }
    assert.equal(formatWebFpsHudText(0), '网页 0 FPS');
    assert.equal(formatWebFpsHudText(48), '网页 48 FPS');
    assert.equal(formatWebFpsHudText(Number.NaN), '网页 0 FPS');
  });

  it('matches Cmd+Option+F on macOS (including Option-key dead/glyph chars) and Ctrl+Alt+F on non-mac', async () => {
    const { isToggleFpsHudShortcut } = await loadFpsHudModule();

    assert.equal(
      isToggleFpsHudShortcut(
        { metaKey: true, altKey: true, ctrlKey: false, shiftKey: false, code: 'KeyF', key: 'ƒ' },
        true,
      ),
      true,
    );
    assert.equal(
      isToggleFpsHudShortcut(
        { metaKey: true, altKey: true, ctrlKey: false, shiftKey: false, code: '', key: 'F' },
        true,
      ),
      true,
    );
    // Cmd+F (search) must NOT match
    assert.equal(
      isToggleFpsHudShortcut(
        { metaKey: true, altKey: false, ctrlKey: false, shiftKey: false, code: 'KeyF', key: 'f' },
        true,
      ),
      false,
    );
    // Ctrl+Alt+F must NOT match on macOS, MUST match on non-mac
    assert.equal(
      isToggleFpsHudShortcut(
        { metaKey: false, altKey: true, ctrlKey: true, shiftKey: false, code: 'KeyF', key: 'f' },
        true,
      ),
      false,
    );
    assert.equal(
      isToggleFpsHudShortcut(
        { metaKey: false, altKey: true, ctrlKey: true, shiftKey: false, code: 'KeyF', key: 'f' },
        false,
      ),
      true,
    );
  });

  it('keeps settings copy, native HUD formats, and built bundles free of middle dots and wired properly', () => {
    const vmHtml = fs.readFileSync(path.resolve(REPO_ROOT, 'apps/seller/web/vm.html'), 'utf8');
    const advStart = vmHtml.indexOf('id="host-advanced-panel"');
    assert.ok(advStart >= 0, 'vm.html must contain #host-advanced-panel');
    const advSection = vmHtml.slice(advStart, vmHtml.indexOf('</details>', advStart));
    assert.ok(advSection.includes('id="terminal-fps-hud"'), 'toggle must live inside #host-advanced-panel');
    assert.ok(advSection.includes('显示终端刷新帧率（FPS）'));
    assert.ok(advSection.includes('调试选项：开启后在终端右上角显示实时刷新帧率，便于观察渲染流畅度。'));
    assert.ok(advSection.includes('<hr class="settings-divider">'));
    assert.ok(!advSection.includes('·'), 'advanced settings FPS copy must never contain middle dot');

    const metalViewObjc = fs.readFileSync(
      path.resolve(REPO_ROOT, 'apps/seller/src/native_terminal/macos/metal_terminal_view.m'),
      'utf8',
    );
    assert.ok(metalViewObjc.includes('原生 %lu/%ld FPS %.1fms'));
    assert.ok(metalViewObjc.includes('原生 0/%ld FPS'));
    assert.ok(metalViewObjc.includes('原生 %lu FPS %.1fms'));
    assert.ok(metalViewObjc.includes('原生 0 FPS'));
    assert.ok(metalViewObjc.includes('toggle_fps_hud'));
    const fpsFormatLines = metalViewObjc
      .split('\n')
      .filter(line => line.includes('FPS'));
    assert.ok(fpsFormatLines.length > 0);
    for (const line of fpsFormatLines) {
      assert.ok(!line.includes('·'), `Objective-C FPS line must never contain middle dot: ${line}`);
    }

    const desktopBundle = fs.readFileSync(path.resolve(REPO_ROOT, 'apps/seller/web/desktop.js'), 'utf8');
    const terminalBundle = fs.readFileSync(path.resolve(REPO_ROOT, 'apps/seller/web/terminal.js'), 'utf8');
    const cssBundle = fs.readFileSync(path.resolve(REPO_ROOT, 'apps/seller/web/workspace.css'), 'utf8');
    assert.ok(desktopBundle.includes('modelcat_terminal_fps_hud_v1'));
    assert.ok(desktopBundle.includes('terminal-fps-hud'));
    assert.ok(desktopBundle.includes('terminal-fps-hud-toggle'));
    assert.ok(terminalBundle.includes('terminal-fps-hud'));
    assert.ok(terminalBundle.includes('term-fps-hud-toggle'));
    assert.ok(terminalBundle.includes('显示刷新帧率'));
    assert.ok(terminalBundle.includes('⌘⌥F'));
    assert.ok(terminalBundle.includes('toggle_fps_hud'));
    assert.ok(cssBundle.includes('.term-fps-hud'));
  });
});
