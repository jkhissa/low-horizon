import type { AircraftId, AudioEngine, AudioFlightParams, SurfaceType } from '../contracts';

type AudioContextCtor = typeof AudioContext;

export interface WebAudioEngineOptions {
  /** Optional factory override for deterministic unit tests. */
  createContext?: () => AudioContext | null;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function getDefaultAudioContextCtor(): AudioContextCtor | null {
  const g = globalThis as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return g.AudioContext ?? g.webkitAudioContext ?? null;
}

/**
 * Procedural 100% offline Web Audio engine for Low Horizon (v1.1).
 * - Lazily creates & unlocks AudioContext on user gesture (never throws if blocked).
 * - MiG-29 realistic relaxing jet soundscape:
 *   1. Broadband jet roar (filtered pink noise, 160-520 Hz BP + 560-820 Hz LP)
 *   2. Deep sub-bass thrust rumble (filtered brown noise 68-140 Hz + pure sine sub 46-90 Hz)
 *   3. Gentle canopy airflow wind (filtered pink noise 380-860 Hz)
 *   4. Subtle distant sine-only turbine hum (145-290 Hz, LP 360 Hz, gain <= 0.024)
 *   5. Warm resonant afterburner swell (brown noise 110 Hz BP + 240 Hz LP)
 *   All routed through a master warmth low-pass shelf (3800 Hz, Q = 0.5).
 * - An-2 warm radial piston chug (22-48 Hz AM pulse) + pink-noise gentle wind.
 * - Soft pink-noise low-altitude surface-skim whoosh (<= 25 m AGL).
 * - Arrival harmonic triad chime & soft low-passed crash thud.
 * - Smooth mute ramping & immediate AudioContext suspend on pause/hidden tab.
 */
export class WebAudioEngine implements AudioEngine {
  private readonly createContextFn: () => AudioContext | null;
  private ctx: AudioContext | null = null;
  private initialized = false;
  private disposed = false;

  private profile: AircraftId = 'mig29';
  private muted = false;
  private paused = false;

  // Master & bus nodes
  private masterGain: GainNode | null = null;
  private flightBusGain: GainNode | null = null;

  // MiG-29 warm broadband jet synth nodes
  private jetBusGain: GainNode | null = null;
  // Layer 1: Broadband jet roar (pink noise)
  private jetRoarBandpass: BiquadFilterNode | null = null;
  private jetRoarLowpass: BiquadFilterNode | null = null;
  private jetRoarGain: GainNode | null = null;
  // Layer 2: Deep low-end thrust rumble (brown noise + pure sine sub)
  private jetRumbleFilter: BiquadFilterNode | null = null;
  private jetRumbleGain: GainNode | null = null;
  private jetSubOsc: OscillatorNode | null = null;
  private jetSubGain: GainNode | null = null;
  // Layer 3: Gentle airflow / canopy wind (pink noise)
  private jetWindFilter: BiquadFilterNode | null = null;
  private jetWindGain: GainNode | null = null;
  // Layer 4: Subtle distant sine-only turbine hum (gain <= 0.024)
  private jetTurbineOsc: OscillatorNode | null = null;
  private jetTurbineGain: GainNode | null = null;
  // Layer 5: Warm resonant afterburner swell (brown noise)
  private jetAbGain: GainNode | null = null;

  // An-2 radial piston synth nodes
  private propBusGain: GainNode | null = null;
  private propBaseOsc: OscillatorNode | null = null;
  private propHarmOsc: OscillatorNode | null = null;
  private propPulseLfo: OscillatorNode | null = null;
  private propPulseDepth: GainNode | null = null;
  private propModGain: GainNode | null = null;
  private propFilter: BiquadFilterNode | null = null;
  private propWindFilter: BiquadFilterNode | null = null;
  private propWindGain: GainNode | null = null;

  // Shared looping pink & brown noise sources + low-altitude skim layer
  private pinkNoiseSource: AudioBufferSourceNode | null = null;
  private brownNoiseSource: AudioBufferSourceNode | null = null;
  private skimFilter: BiquadFilterNode | null = null;
  private skimGain: GainNode | null = null;

  // Keep references to started continuous oscillators for clean disposal
  private oscillators: OscillatorNode[] = [];

  constructor(options: WebAudioEngineOptions = {}) {
    this.createContextFn =
      options.createContext ??
      (() => {
        const Ctor = getDefaultAudioContextCtor();
        if (!Ctor) return null;
        try {
          return new Ctor();
        } catch {
          return null;
        }
      });
  }

  unlock(): void {
    if (this.disposed) return;

    if (!this.ctx) {
      try {
        this.ctx = this.createContextFn();
      } catch {
        this.ctx = null;
      }
      if (!this.ctx) return;
    }

    if (!this.initialized) {
      this.buildGraph(this.ctx);
    }

    if (!this.paused && this.ctx.state === 'suspended') {
      try {
        const res = this.ctx.resume();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            // Silently ignore autoplay policy blocks.
          });
        }
      } catch {
        // Ignore synchronous resume errors.
      }
    }
  }

  setAircraftProfile(id: AircraftId): void {
    this.profile = id;
    if (!this.ctx || !this.initialized) return;
    this.applyProfileGains(this.ctx.currentTime);
  }

  updateFlight(params: Readonly<AudioFlightParams>): void {
    if (this.disposed || !this.ctx || !this.initialized || this.paused) return;

    const now = this.ctx.currentTime;
    const speedNorm = clamp(params.speedNorm, 0, 1.5);
    const throttle = clamp(params.throttle, 0, 1);
    const agl = Math.max(0, params.agl);
    const bankFactor = clamp(params.bankAbsRad / 1.1, 0, 1);

    // Ensure flight bus is active when receiving flight telemetry
    if (this.flightBusGain) {
      this.setTarget(this.flightBusGain.gain, 1.0, now, 0.08);
    }

    if (this.profile === 'mig29') {
      // 1. Broadband Jet Roar (pink noise, 160-520 Hz bandpass + 560-820 Hz warm lowpass)
      const roarCenter = clamp(160 + throttle * 240 + speedNorm * 90, 160, 520);
      const roarRollOff = clamp(560 + throttle * 260, 560, 820);
      const roarGain = clamp(0.14 + throttle * 0.14, 0.14, 0.28);
      if (this.jetRoarBandpass) {
        this.setTarget(this.jetRoarBandpass.frequency, roarCenter, now, 0.09);
      }
      if (this.jetRoarLowpass) {
        this.setTarget(this.jetRoarLowpass.frequency, roarRollOff, now, 0.09);
      }
      if (this.jetRoarGain) {
        this.setTarget(this.jetRoarGain.gain, roarGain, now, 0.09);
      }

      // 2. Deep Low-End Thrust Rumble (brown noise 68-140 Hz + pure sine sub 46-90 Hz)
      const rumbleCutoff = clamp(68 + throttle * 42 + (params.afterburner ? 30 : 0), 68, 140);
      const rumbleGain = clamp(0.18 + throttle * 0.16, 0.18, 0.34);
      const subFreq = clamp(46 + throttle * 28 + (params.afterburner ? 16 : 0), 46, 90);
      const subGain = clamp(0.04 + throttle * 0.06, 0.04, 0.10);
      if (this.jetRumbleFilter) {
        this.setTarget(this.jetRumbleFilter.frequency, rumbleCutoff, now, 0.08);
      }
      if (this.jetRumbleGain) {
        this.setTarget(this.jetRumbleGain.gain, rumbleGain, now, 0.08);
      }
      if (this.jetSubOsc) {
        this.setTarget(this.jetSubOsc.frequency, subFreq, now, 0.08);
      }
      if (this.jetSubGain) {
        this.setTarget(this.jetSubGain.gain, subGain, now, 0.08);
      }

      // 3. Gentle Airflow / Canopy Wind (pink noise 380-860 Hz)
      const windFreq = clamp(380 + speedNorm * 320 + bankFactor * 120, 380, 860);
      const windGain = clamp(0.02 + speedNorm * 0.055, 0.02, 0.105);
      if (this.jetWindFilter) {
        this.setTarget(this.jetWindFilter.frequency, windFreq, now, 0.1);
      }
      if (this.jetWindGain) {
        this.setTarget(this.jetWindGain.gain, windGain, now, 0.1);
      }

      // 4. Subtle Distant Sine-Only Turbine Hum (145-290 Hz, LP 360 Hz, gain <= 0.024)
      const turbineFreq = clamp(145 + throttle * 110 + speedNorm * 20, 145, 290);
      const turbineGain = clamp(0.008 + throttle * 0.016, 0.008, 0.024);
      if (this.jetTurbineOsc) {
        this.setTarget(this.jetTurbineOsc.frequency, turbineFreq, now, 0.09);
      }
      if (this.jetTurbineGain) {
        this.setTarget(this.jetTurbineGain.gain, turbineGain, now, 0.09);
      }

      // 5. Warm Resonant Afterburner Swell (smooth 0.18 s ramp)
      const abTarget = params.afterburner ? 0.24 : 0;
      if (this.jetAbGain) {
        this.setTarget(this.jetAbGain.gain, abTarget, now, 0.18);
      }
    } else {
      // An-2: Rhythmic radial piston chug (22-48 Hz pulse) + warm harmonic + pink-noise wind
      const pulseHz = 22 + throttle * 20 + speedNorm * 6;
      const baseFreq = 52 + throttle * 24 + speedNorm * 8;
      if (this.propPulseLfo) {
        this.setTarget(this.propPulseLfo.frequency, clamp(pulseHz, 20, 50), now, 0.06);
      }
      if (this.propBaseOsc) {
        this.setTarget(this.propBaseOsc.frequency, baseFreq, now, 0.06);
      }
      if (this.propHarmOsc) {
        this.setTarget(this.propHarmOsc.frequency, baseFreq * 2.0 + 6, now, 0.06);
      }
      if (this.propFilter) {
        this.setTarget(this.propFilter.frequency, 220 + throttle * 240, now, 0.08);
      }
      if (this.propPulseDepth) {
        this.setTarget(this.propPulseDepth.gain, 0.07 + throttle * 0.06, now, 0.08);
      }
      if (this.propModGain) {
        this.setTarget(this.propModGain.gain, 0.14 + throttle * 0.09, now, 0.08);
      }
      if (this.propWindFilter) {
        this.setTarget(this.propWindFilter.frequency, 360 + speedNorm * 420 + bankFactor * 140, now, 0.1);
      }
      if (this.propWindGain) {
        this.setTarget(this.propWindGain.gain, 0.015 + speedNorm * 0.045, now, 0.1);
      }
    }

    // Smooth pink-noise surface-skim aerodynamic whoosh (520-1050 Hz BP, max gain 0.11)
    const skimNorm = clamp((25 - agl) / 23, 0, 1);
    const surfaceBase = this.getSkimCutoff(params.surface);
    if (this.skimFilter) {
      const skimFreq = clamp(surfaceBase + speedNorm * 200, 520, 1050);
      this.setTarget(this.skimFilter.frequency, skimFreq, now, 0.08);
    }
    if (this.skimGain) {
      const targetSkimGain = clamp(skimNorm * skimNorm * (0.075 + speedNorm * 0.03), 0, 0.11);
      this.setTarget(this.skimGain.gain, targetSkimGain, now, 0.08);
    }
  }

  playArrivalChime(): void {
    if (this.disposed) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Softly fade down continuous engine bus during arrival celebration
    if (this.flightBusGain) {
      this.setTarget(this.flightBusGain.gain, 0.25, now, 0.4);
    }

    // Calm major-9th harmonic triad chime (C5, E5, G5, D6)
    const freqs = [523.25, 659.25, 783.99, 1174.66];
    freqs.forEach((freq, i) => {
      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = i === 3 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, now + i * 0.09);

        const start = now + i * 0.09;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(i === 3 ? 0.06 : 0.11, start + 0.04);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.65);

        osc.connect(gain);
        gain.connect(this.masterGain!);
        osc.start(start);
        osc.stop(start + 1.75);
      } catch {
        // Ignore transient Web Audio errors in restricted environments.
      }
    });
  }

  playCrashThud(): void {
    if (this.disposed) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;

    const ctx = this.ctx;
    const now = ctx.currentTime;

    // Quiet continuous engines on crash
    if (this.flightBusGain) {
      this.setTarget(this.flightBusGain.gain, 0.0001, now, 0.05);
    }

    try {
      // Soft non-jarring low-passed sub thud
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(118, now);
      osc.frequency.exponentialRampToValueAtTime(34, now + 0.34);

      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(220, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.32, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.42);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.45);

      // Brief muted impact puff (warm brown noise)
      const puffBuffer = this.createBrownNoiseBuffer(ctx, 0.3);
      const puff = ctx.createBufferSource();
      puff.buffer = puffBuffer;
      const puffFilter = ctx.createBiquadFilter();
      puffFilter.type = 'lowpass';
      puffFilter.frequency.setValueAtTime(320, now);
      puffFilter.frequency.exponentialRampToValueAtTime(85, now + 0.28);

      const puffGain = ctx.createGain();
      puffGain.gain.setValueAtTime(0.18, now);
      puffGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);

      puff.connect(puffFilter);
      puffFilter.connect(puffGain);
      puffGain.connect(this.masterGain);
      puff.start(now);
      puff.stop(now + 0.3);
    } catch {
      // Ignore transient Web Audio errors.
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.setTarget(this.masterGain.gain, muted ? 0 : 0.72, now, 0.04);
  }

  isMuted(): boolean {
    return this.muted;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!this.ctx || this.disposed) return;

    try {
      if (paused) {
        if (this.ctx.state === 'running') {
          const res = this.ctx.suspend();
          if (res && typeof res.catch === 'function') {
            res.catch(() => {});
          }
        }
      } else if (this.ctx.state === 'suspended') {
        const res = this.ctx.resume();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      }
    } catch {
      // Ignore suspend/resume errors.
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const osc of this.oscillators) {
      try {
        osc.stop();
        osc.disconnect();
      } catch {
        // Already stopped.
      }
    }
    this.oscillators = [];

    for (const src of [this.pinkNoiseSource, this.brownNoiseSource]) {
      if (src) {
        try {
          src.stop();
          src.disconnect();
        } catch {
          // Already stopped.
        }
      }
    }
    this.pinkNoiseSource = null;
    this.brownNoiseSource = null;

    if (this.ctx) {
      try {
        const res = this.ctx.close();
        if (res && typeof res.catch === 'function') {
          res.catch(() => {});
        }
      } catch {
        // Ignore close errors.
      }
      this.ctx = null;
    }

    this.initialized = false;
  }

  private buildGraph(ctx: AudioContext): void {
    try {
      const now = ctx.currentTime;

      const master = ctx.createGain();
      master.gain.setValueAtTime(this.muted ? 0 : 0.72, now);
      master.connect(ctx.destination);
      this.masterGain = master;

      const flightBus = ctx.createGain();
      // Start silent until updateFlight is called (e.g., quiet in Hangar)
      flightBus.gain.setValueAtTime(0.0001, now);
      flightBus.connect(master);
      this.flightBusGain = flightBus;

      // Two deterministic 3.0 s noise buffers: silky pink (-3 dB/oct) & deep brown (-6 dB/oct)
      const pinkBuf = this.createPinkNoiseBuffer(ctx, 3.0);
      const pinkSrc = ctx.createBufferSource();
      pinkSrc.buffer = pinkBuf;
      pinkSrc.loop = true;
      this.pinkNoiseSource = pinkSrc;

      const brownBuf = this.createBrownNoiseBuffer(ctx, 3.0);
      const brownSrc = ctx.createBufferSource();
      brownSrc.buffer = brownBuf;
      brownSrc.loop = true;
      this.brownNoiseSource = brownSrc;

      // ---- MiG-29 Relaxing Warm Broadband Jet Graph ----
      const jetBus = ctx.createGain();
      jetBus.gain.setValueAtTime(this.profile === 'mig29' ? 1 : 0, now);

      // Master warmth low-pass shelf rolls off any harsh air/hiss above 3.8 kHz
      const jetWarmthFilter = ctx.createBiquadFilter();
      jetWarmthFilter.type = 'lowpass';
      jetWarmthFilter.frequency.setValueAtTime(3800, now);
      jetWarmthFilter.Q.setValueAtTime(0.5, now);

      jetBus.connect(jetWarmthFilter);
      jetWarmthFilter.connect(flightBus);
      this.jetBusGain = jetBus;

      // Layer 1: Broadband Jet Roar (pink noise -> 160-520 Hz BP -> 560-820 Hz LP)
      const jetRoarBandpass = ctx.createBiquadFilter();
      jetRoarBandpass.type = 'bandpass';
      jetRoarBandpass.frequency.setValueAtTime(320, now);
      jetRoarBandpass.Q.setValueAtTime(0.62, now);

      const jetRoarLowpass = ctx.createBiquadFilter();
      jetRoarLowpass.type = 'lowpass';
      jetRoarLowpass.frequency.setValueAtTime(690, now);
      jetRoarLowpass.Q.setValueAtTime(0.5, now);

      const jetRoarGain = ctx.createGain();
      jetRoarGain.gain.setValueAtTime(0.21, now);

      pinkSrc.connect(jetRoarBandpass);
      jetRoarBandpass.connect(jetRoarLowpass);
      jetRoarLowpass.connect(jetRoarGain);
      jetRoarGain.connect(jetBus);

      // Layer 2: Deep Low-End Thrust Rumble (brown noise 68-140 Hz + pure sine sub 46-90 Hz)
      const jetRumbleFilter = ctx.createBiquadFilter();
      jetRumbleFilter.type = 'lowpass';
      jetRumbleFilter.frequency.setValueAtTime(90, now);
      jetRumbleFilter.Q.setValueAtTime(0.75, now);

      const jetRumbleGain = ctx.createGain();
      jetRumbleGain.gain.setValueAtTime(0.26, now);

      brownSrc.connect(jetRumbleFilter);
      jetRumbleFilter.connect(jetRumbleGain);
      jetRumbleGain.connect(jetBus);

      const jetSubOsc = ctx.createOscillator();
      jetSubOsc.type = 'sine';
      jetSubOsc.frequency.setValueAtTime(60, now);

      const jetSubGain = ctx.createGain();
      jetSubGain.gain.setValueAtTime(0.07, now);

      jetSubOsc.connect(jetSubGain);
      jetSubGain.connect(jetBus);

      // Layer 3: Gentle Airflow / Canopy Wind (pink noise 380-860 Hz)
      const jetWindFilter = ctx.createBiquadFilter();
      jetWindFilter.type = 'bandpass';
      jetWindFilter.frequency.setValueAtTime(620, now);
      jetWindFilter.Q.setValueAtTime(0.55, now);

      const jetWindGain = ctx.createGain();
      jetWindGain.gain.setValueAtTime(0.055, now);

      pinkSrc.connect(jetWindFilter);
      jetWindFilter.connect(jetWindGain);
      jetWindGain.connect(jetBus);

      // Layer 4: Subtle Distant Sine-Only Turbine Hum (never sawtooth, gain <= 0.024)
      const jetTurbineOsc = ctx.createOscillator();
      jetTurbineOsc.type = 'sine';
      jetTurbineOsc.frequency.setValueAtTime(205, now);

      const jetTurbineFilter = ctx.createBiquadFilter();
      jetTurbineFilter.type = 'lowpass';
      jetTurbineFilter.frequency.setValueAtTime(360, now);
      jetTurbineFilter.Q.setValueAtTime(0.5, now);

      const jetTurbineGain = ctx.createGain();
      jetTurbineGain.gain.setValueAtTime(0.016, now);

      jetTurbineOsc.connect(jetTurbineFilter);
      jetTurbineFilter.connect(jetTurbineGain);
      jetTurbineGain.connect(jetBus);

      // Layer 5: Warm Resonant Afterburner Swell (brown noise 110 Hz BP -> 240 Hz LP)
      const jetAbBandpass = ctx.createBiquadFilter();
      jetAbBandpass.type = 'bandpass';
      jetAbBandpass.frequency.setValueAtTime(110, now);
      jetAbBandpass.Q.setValueAtTime(1.0, now);

      const jetAbLowpass = ctx.createBiquadFilter();
      jetAbLowpass.type = 'lowpass';
      jetAbLowpass.frequency.setValueAtTime(240, now);
      jetAbLowpass.Q.setValueAtTime(0.6, now);

      const jetAbGain = ctx.createGain();
      jetAbGain.gain.setValueAtTime(0, now);

      brownSrc.connect(jetAbBandpass);
      jetAbBandpass.connect(jetAbLowpass);
      jetAbLowpass.connect(jetAbGain);
      jetAbGain.connect(jetBus);

      this.jetRoarBandpass = jetRoarBandpass;
      this.jetRoarLowpass = jetRoarLowpass;
      this.jetRoarGain = jetRoarGain;
      this.jetRumbleFilter = jetRumbleFilter;
      this.jetRumbleGain = jetRumbleGain;
      this.jetSubOsc = jetSubOsc;
      this.jetSubGain = jetSubGain;
      this.jetWindFilter = jetWindFilter;
      this.jetWindGain = jetWindGain;
      this.jetTurbineOsc = jetTurbineOsc;
      this.jetTurbineGain = jetTurbineGain;
      this.jetAbGain = jetAbGain;

      // ---- An-2 Radial Piston Graph ----
      const propBus = ctx.createGain();
      propBus.gain.setValueAtTime(this.profile === 'an2' ? 1 : 0, now);
      propBus.connect(flightBus);
      this.propBusGain = propBus;

      const propBaseOsc = ctx.createOscillator();
      propBaseOsc.type = 'sawtooth';
      propBaseOsc.frequency.setValueAtTime(62, now);

      const propHarmOsc = ctx.createOscillator();
      propHarmOsc.type = 'triangle';
      propHarmOsc.frequency.setValueAtTime(118, now);

      const propFilter = ctx.createBiquadFilter();
      propFilter.type = 'lowpass';
      propFilter.frequency.setValueAtTime(320, now);
      propFilter.Q.setValueAtTime(1.8, now);

      const propModGain = ctx.createGain();
      propModGain.gain.setValueAtTime(0.18, now);

      // AM LFO creates the rhythmic radial-engine chug
      const propPulseLfo = ctx.createOscillator();
      propPulseLfo.type = 'sine';
      propPulseLfo.frequency.setValueAtTime(32, now);

      const propPulseDepth = ctx.createGain();
      propPulseDepth.gain.setValueAtTime(0.09, now);

      propPulseLfo.connect(propPulseDepth);
      propPulseDepth.connect(propModGain.gain);

      propBaseOsc.connect(propFilter);
      propHarmOsc.connect(propFilter);
      propFilter.connect(propModGain);
      propModGain.connect(propBus);

      // Warm pink-noise slipstream wind for An-2
      const propWindFilter = ctx.createBiquadFilter();
      propWindFilter.type = 'bandpass';
      propWindFilter.frequency.setValueAtTime(480, now);
      propWindFilter.Q.setValueAtTime(0.7, now);

      const propWindGain = ctx.createGain();
      propWindGain.gain.setValueAtTime(0.03, now);

      pinkSrc.connect(propWindFilter);
      propWindFilter.connect(propWindGain);
      propWindGain.connect(propBus);

      this.propBaseOsc = propBaseOsc;
      this.propHarmOsc = propHarmOsc;
      this.propPulseLfo = propPulseLfo;
      this.propPulseDepth = propPulseDepth;
      this.propModGain = propModGain;
      this.propFilter = propFilter;
      this.propWindFilter = propWindFilter;
      this.propWindGain = propWindGain;

      // ---- Smooth Pink-Noise Surface Skim Layer (520-1050 Hz BP, max gain 0.11) ----
      const skimFilter = ctx.createBiquadFilter();
      skimFilter.type = 'bandpass';
      skimFilter.frequency.setValueAtTime(680, now);
      skimFilter.Q.setValueAtTime(0.7, now);

      const skimGain = ctx.createGain();
      skimGain.gain.setValueAtTime(0, now);

      pinkSrc.connect(skimFilter);
      skimFilter.connect(skimGain);
      skimGain.connect(flightBus);

      this.skimFilter = skimFilter;
      this.skimGain = skimGain;

      // Start all continuous oscillators & looping pink/brown noise sources
      this.oscillators = [
        jetSubOsc,
        jetTurbineOsc,
        propBaseOsc,
        propHarmOsc,
        propPulseLfo,
      ];
      for (const osc of this.oscillators) {
        osc.start(now);
      }
      pinkSrc.start(now);
      brownSrc.start(now);

      this.initialized = true;
    } catch {
      this.initialized = false;
    }
  }

  private applyProfileGains(now: number): void {
    const isJet = this.profile === 'mig29';
    if (this.jetBusGain) {
      this.setTarget(this.jetBusGain.gain, isJet ? 1 : 0, now, 0.08);
    }
    if (this.propBusGain) {
      this.setTarget(this.propBusGain.gain, isJet ? 0 : 1, now, 0.08);
    }
  }

  private getSkimCutoff(surface: SurfaceType): number {
    switch (surface) {
      case 'water':
        return 640;
      case 'ice':
      case 'snow':
        return 720;
      case 'sand':
        return 580;
      default:
        return 520;
    }
  }

  /**
   * Deterministic -3 dB/oct Paul Kellet 7-pole pink noise buffer with click-free loop seam.
   */
  private createPinkNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let seed = 0x51a7b3c9;
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    const nextPink = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const white = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const out = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
      return out;
    };

    // Warm up filter state
    for (let i = 0; i < 1024; i++) nextPink();

    let peak = 0.0001;
    for (let i = 0; i < length; i++) {
      const sample = nextPink();
      data[i] = sample;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
    }

    // Smooth crossfade at loop seam (512 samples) so looping never clicks
    const seam = Math.min(512, Math.floor(length / 4));
    for (let i = 0; i < seam; i++) {
      const t = i / seam;
      const tailIdx = length - seam + i;
      data[tailIdx] = data[tailIdx]! * (1 - t) + data[i]! * t;
    }

    const scale = 0.85 / peak;
    for (let i = 0; i < length; i++) {
      data[i] = clamp(data[i]! * scale, -1, 1);
    }
    return buffer;
  }

  /**
   * Deterministic -6 dB/oct leaky-integrator brown noise buffer for deep chest rumble.
   */
  private createBrownNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);

    let seed = 0x2f6e2b1d;
    let y = 0;

    const nextBrown = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      const white = ((seed >>> 0) / 0xffffffff) * 2 - 1;
      y = 0.985 * y + 0.06 * white;
      return y;
    };

    // Warm up integrator state
    for (let i = 0; i < 1024; i++) nextBrown();

    let peak = 0.0001;
    for (let i = 0; i < length; i++) {
      const sample = nextBrown();
      data[i] = sample;
      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
    }

    // Smooth crossfade at loop seam (512 samples)
    const seam = Math.min(512, Math.floor(length / 4));
    for (let i = 0; i < seam; i++) {
      const t = i / seam;
      const tailIdx = length - seam + i;
      data[tailIdx] = data[tailIdx]! * (1 - t) + data[i]! * t;
    }

    const scale = 0.85 / peak;
    for (let i = 0; i < length; i++) {
      data[i] = clamp(data[i]! * scale, -1, 1);
    }
    return buffer;
  }

  private setTarget(param: AudioParam, value: number, startTime: number, timeConstant: number): void {
    if (typeof param.setTargetAtTime === 'function') {
      param.setTargetAtTime(value, startTime, timeConstant);
    } else if (typeof param.setValueAtTime === 'function') {
      param.setValueAtTime(value, startTime);
    } else {
      param.value = value;
    }
  }
}
