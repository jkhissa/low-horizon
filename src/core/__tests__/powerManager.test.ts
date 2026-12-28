import { describe, expect, it, vi } from 'vitest';
import { POWER_PROFILES, PowerManager } from '../PowerManager';

function createMockDocument(initialHidden = false) {
  let hidden = initialHidden;
  const listeners = new Map<string, Set<() => void>>();

  const doc = {
    get hidden() {
      return hidden;
    },
    addEventListener(type: string, cb: () => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: () => void) {
      listeners.get(type)?.delete(cb);
    },
  };

  return {
    doc: doc as unknown as Document,
    setHidden(next: boolean) {
      hidden = next;
      for (const cb of listeners.get('visibilitychange') ?? []) {
        cb();
      }
    },
  };
}

describe('PowerManager', () => {
  it('defines Balanced and Eco profiles matching DESIGN caps', () => {
    expect(POWER_PROFILES.balanced).toEqual({
      mode: 'balanced',
      maxDpr: 1.25,
      targetFps: 60,
      minFrameIntervalMs: 0,
      densityScale: 1.0,
    });
    expect(POWER_PROFILES.eco).toEqual({
      mode: 'eco',
      maxDpr: 1.0,
      targetFps: 30,
      minFrameIntervalMs: 33.33,
      densityScale: 0.6,
    });
  });

  it('enforces exact 30 FPS cadence in Eco mode on a 60 Hz clock', () => {
    const { doc } = createMockDocument(false);
    const pm = new PowerManager('eco', doc);

    let rendered = 0;
    const stepMs = 1000 / 60; // 16.6667ms ticks for 2 seconds (120 ticks)
    for (let i = 0; i < 120; i++) {
      const nowMs = i * stepMs;
      if (pm.shouldRenderFrame(nowMs)) {
        pm.recordFrame(nowMs, 42, 18000);
        rendered++;
      }
    }

    // 120 ticks @ 60Hz -> every 2nd tick renders -> 60 frames in 2s = 30 FPS
    expect(rendered).toBe(60);
    const stats = pm.getStats(1.0, 120, false, 'low-power');
    expect(stats.mode).toBe('eco');
    expect(stats.targetFps).toBe(30);
    expect(stats.measuredFps).toBeGreaterThanOrEqual(29);
    expect(stats.measuredFps).toBeLessThanOrEqual(31);
    expect(stats.drawCalls).toBe(42);
    expect(stats.webglPowerPreference).toBe('low-power');
    pm.dispose();
  });

  it('allows full 60 FPS cadence in Balanced mode', () => {
    const { doc } = createMockDocument(false);
    const pm = new PowerManager('balanced', doc);

    let rendered = 0;
    const stepMs = 1000 / 60;
    for (let i = 0; i < 60; i++) {
      const nowMs = i * stepMs;
      if (pm.shouldRenderFrame(nowMs)) {
        pm.recordFrame(nowMs, 48, 22000);
        rendered++;
      }
    }

    expect(rendered).toBe(60);
    const stats = pm.getStats(1.25, 60, false, 'low-power');
    expect(stats.measuredFps).toBeGreaterThanOrEqual(58);
    expect(stats.measuredFps).toBeLessThanOrEqual(62);
    pm.dispose();
  });

  it('suspends rendering when document becomes hidden and notifies listeners', () => {
    const { doc, setHidden } = createMockDocument(false);
    const pm = new PowerManager('balanced', doc);
    const visSpy = vi.fn();
    const modeSpy = vi.fn();
    pm.onVisibilityChange(visSpy);
    pm.onModeChange(modeSpy);

    expect(pm.isHidden()).toBe(false);
    expect(pm.shouldRenderFrame(100)).toBe(true);

    setHidden(true);
    expect(pm.isHidden()).toBe(true);
    expect(pm.shouldRenderFrame(116)).toBe(false);
    expect(visSpy).toHaveBeenCalledWith(true);

    setHidden(false);
    expect(pm.isHidden()).toBe(false);
    expect(pm.shouldRenderFrame(133)).toBe(true);
    expect(visSpy).toHaveBeenCalledWith(false);

    pm.setMode('eco');
    expect(modeSpy).toHaveBeenCalledWith(POWER_PROFILES.eco);
    pm.dispose();
  });
});
