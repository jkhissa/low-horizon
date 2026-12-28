import type {
  PowerManager as IPowerManager,
  PowerMode,
  PowerProfile,
  PowerStats,
} from '../contracts';

export const POWER_PROFILES: Readonly<Record<PowerMode, PowerProfile>> = {
  quality: {
    mode: 'quality',
    maxDpr: 1.5,
    targetFps: 60,
    minFrameIntervalMs: 0,
    densityScale: 1.0,
    shadowsEnabled: true,
    shadowMapSize: 2048,
  },
  balanced: {
    mode: 'balanced',
    maxDpr: 1.25,
    targetFps: 60,
    minFrameIntervalMs: 0,
    densityScale: 0.55,
    shadowsEnabled: false,
    shadowMapSize: 0,
  },
  eco: {
    mode: 'eco',
    maxDpr: 1.0,
    targetFps: 30,
    minFrameIntervalMs: 33.33,
    densityScale: 0.3,
    shadowsEnabled: false,
    shadowMapSize: 0,
  },
};

const FPS_WINDOW_SIZE = 60;
const FRAME_GATE_TOLERANCE_MS = 2.0;

export class PowerManager implements IPowerManager {
  private mode: PowerMode;
  private hidden: boolean;
  private readonly doc: Document | null;
  private readonly visibilityListeners = new Set<(hidden: boolean) => void>();
  private readonly modeListeners = new Set<(profile: PowerProfile) => void>();

  private lastRenderMs = -1;
  private lastDrawCalls = 0;
  private lastTriangles = 0;

  private readonly frameTimes = new Float64Array(FPS_WINDOW_SIZE);
  private frameTimeHead = 0;
  private frameTimeCount = 0;
  private measuredFps = 0;

  private readonly handleVisibilityChange = (): void => {
    if (!this.doc) return;
    const nextHidden = Boolean(this.doc.hidden);
    if (nextHidden !== this.hidden) {
      this.hidden = nextHidden;
      if (this.hidden) {
        this.lastRenderMs = -1;
      }
      for (const cb of this.visibilityListeners) {
        cb(this.hidden);
      }
    }
  };

  constructor(initialMode: PowerMode = 'quality', doc?: Document | null) {
    this.mode = initialMode;
    this.doc = doc !== undefined ? doc : (typeof document !== 'undefined' ? document : null);
    this.hidden = Boolean(this.doc?.hidden);
    if (this.doc) {
      this.doc.addEventListener('visibilitychange', this.handleVisibilityChange);
    }
  }

  public getMode(): PowerMode {
    return this.mode;
  }

  public getProfile(): PowerProfile {
    return POWER_PROFILES[this.mode];
  }

  public setMode(mode: PowerMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.lastRenderMs = -1;
    this.frameTimeHead = 0;
    this.frameTimeCount = 0;
    this.measuredFps = 0;
    const profile = POWER_PROFILES[mode];
    for (const cb of this.modeListeners) {
      cb(profile);
    }
  }

  public isHidden(): boolean {
    return this.hidden;
  }

  public shouldRenderFrame(nowMs: number): boolean {
    if (this.hidden) return false;
    const profile = POWER_PROFILES[this.mode];
    if (profile.minFrameIntervalMs > 0 && this.lastRenderMs >= 0) {
      if (nowMs - this.lastRenderMs < profile.minFrameIntervalMs - FRAME_GATE_TOLERANCE_MS) {
        return false;
      }
    }
    return true;
  }

  public recordFrame(nowMs: number, drawCalls: number, triangles: number): void {
    this.lastRenderMs = nowMs;
    this.lastDrawCalls = drawCalls;
    this.lastTriangles = triangles;

    this.frameTimes[this.frameTimeHead] = nowMs;
    this.frameTimeHead = (this.frameTimeHead + 1) % FPS_WINDOW_SIZE;
    if (this.frameTimeCount < FPS_WINDOW_SIZE) {
      this.frameTimeCount++;
    }

    if (this.frameTimeCount >= 2) {
      const oldestIdx = (this.frameTimeHead - this.frameTimeCount + FPS_WINDOW_SIZE) % FPS_WINDOW_SIZE;
      const oldestMs = this.frameTimes[oldestIdx] ?? nowMs;
      const spanMs = nowMs - oldestMs;
      if (spanMs > 0) {
        this.measuredFps = Math.round(((this.frameTimeCount - 1) * 1000) / spanMs);
      }
    }
  }

  public onVisibilityChange(cb: (hidden: boolean) => void): () => void {
    this.visibilityListeners.add(cb);
    return () => {
      this.visibilityListeners.delete(cb);
    };
  }

  public onModeChange(cb: (profile: PowerProfile) => void): () => void {
    this.modeListeners.add(cb);
    return () => {
      this.modeListeners.delete(cb);
    };
  }

  public getStats(
    dpr: number,
    rafTicks: number,
    suspended: boolean,
    powerPref: string,
  ): PowerStats {
    const profile = POWER_PROFILES[this.mode];
    return {
      mode: this.mode,
      dpr,
      targetFps: profile.targetFps,
      measuredFps: this.measuredFps,
      drawCalls: this.lastDrawCalls,
      triangles: this.lastTriangles,
      rafTicks,
      suspended,
      webglPowerPreference: powerPref,
    };
  }

  public dispose(): void {
    if (this.doc) {
      this.doc.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }
    this.visibilityListeners.clear();
    this.modeListeners.clear();
  }
}
