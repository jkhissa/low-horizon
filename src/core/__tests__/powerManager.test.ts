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

describe('PowerManager (3-tier Quality / Balanced / Eco)', () => {
  it('defines Quality (default), Balanced, and Eco profiles matching DESIGN_V2', () => {
    expect(POWER_PROFILES.quality).toEqual({
      mode: 'quality',
      maxDpr: 1.5,
      targetFps: 60,
      minFrameIntervalMs: 0,
      densityScale: 1.0,
      shadowsEnabled: true,
      shadowMapSize: 2048,
    });
    expect(POWER_PROFILES.balanced).toEqual({
      mode: 'balanced',
      maxDpr: 1.25,
      targetFps: 60,
      minFrameIntervalMs: 0,
      densityScale: 0.55,
      shadowsEnabled: false,
      shadowMapSize: 0,
    });
    expect(POWER_PROFILES.eco).toEqual({
      mode: 'eco',
      maxDpr: 1.0,
      targetFps: 30,
      minFrameIntervalMs: 33.33,
      densityScale: 0.3,
      shadowsEnabled: false,
      shadowMapSize: 0,
    });

    const { doc } = createMockDocument(false);
    const pm = new PowerManager(undefined, doc);
    expect(pm.getMode()).toBe('quality');
    expect(pm.getProfile()).toEqual(POWER_PROFILES.quality);
    pm.dispose();
  });

  it('enforces exact 30 FPS cadence in Eco mode on a 60 Hz clock', () => {
    const { doc } = createMockDocument(false);
    const pm = new PowerManager('eco', doc);

    let rendered = 0;
    const stepMs = 1000 / 60;
    for (let i = 0; i < 120; i++) {
      const nowMs = i * stepMs;
      if (pm.shouldRenderFrame(nowMs)) {
        pm.recordFrame(nowMs, 42, 18000);
        rendered++;
      }
    }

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

  it('allows full 60 FPS cadence in Quality and Balanced modes', () => {
    const { doc } = createMockDocument(false);
    for (const mode of ['quality', 'balanced'] as const) {
      const pm = new PowerManager(mode, doc);
      let rendered = 0;
      const stepMs = 1000 / 60;
      for (let i = 0; i < 60; i++) {
        const nowMs = i * stepMs;
        if (pm.shouldRenderFrame(nowMs)) {
          pm.recordFrame(nowMs, 64, 120000);
          rendered++;
        }
      }
      expect(rendered).toBe(60);
      const stats = pm.getStats(POWER_PROFILES[mode].maxDpr, 60, false, 'high-performance');
      expect(stats.mode).toBe(mode);
      expect(stats.measuredFps).toBeGreaterThanOrEqual(58);
      expect(stats.measuredFps).toBeLessThanOrEqual(62);
      pm.dispose();
    }
  });

  it('suspends rendering when document becomes hidden and notifies listeners', () => {
    const { doc, setHidden } = createMockDocument(false);
    const pm = new PowerManager('quality', doc);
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

    pm.setMode('balanced');
    expect(modeSpy).toHaveBeenCalledWith(POWER_PROFILES.balanced);
    pm.setMode('eco');
    expect(modeSpy).toHaveBeenCalledWith(POWER_PROFILES.eco);
    pm.dispose();
  });
});
