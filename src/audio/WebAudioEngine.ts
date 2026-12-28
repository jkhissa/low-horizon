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
 * Procedural 100% offline Web Audio engine for Low Horizon.
 * - Lazily creates & unlocks AudioContext on user gesture (never throws if blocked).
 * - Distinct continuous synth graphs for MiG-29 (jet turbine + airflow + afterburner rumble)
 *   and An-2 (low-frequency AM radial piston chug + warm harmonic + gentle wind).
 * - Low-altitude surface-skim wind-rush layer (<= 25 m AGL).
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

  // MiG-29 jet synth nodes
  private jetBusGain: GainNode | null = null;
  private jetTurbineOsc: OscillatorNode | null = null;
  private jetTurbineHarmOsc: OscillatorNode | null = null;
  private jetTurbineFilter: BiquadFilterNode | null = null;
  private jetTurbineGain: GainNode | null = null;
  private jetAirflowFilter: BiquadFilterNode | null = null;
  private jetAirflowGain: GainNode | null = null;
  private jetRumbleOsc: OscillatorNode | null = null;
  private jetRumbleFilter: BiquadFilterNode | null = null;
  private jetRumbleGain: GainNode | null = null;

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

  // Shared noise & low-altitude skim layer
  private noiseSource: AudioBufferSourceNode | null = null;
  private skimFilter: BiquadFilterNode | null = null;
  private skimGain: GainNode | null = null;

  // Keep references to started sources for clean disposal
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
      // MiG-29: Turbine 120-340 Hz + harmonic + bandpass airflow hiss + afterburner sub-rumble 55-110 Hz
      const turbineFreq = 120 + throttle * 165 + speedNorm * 40 + (params.afterburner ? 25 : 0);
      if (this.jetTurbineOsc) {
        this.setTarget(this.jetTurbineOsc.frequency, turbineFreq, now, 0.06);
      }
      if (this.jetTurbineHarmOsc) {
        this.setTarget(this.jetTurbineHarmOsc.frequency, turbineFreq * 2.01, now, 0.06);
      }
      if (this.jetTurbineFilter) {
        this.setTarget(this.jetTurbineFilter.frequency, 450 + throttle * 950 + speedNorm * 420, now, 0.08);
      }
      if (this.jetTurbineGain) {
        this.setTarget(this.jetTurbineGain.gain, 0.07 + throttle * 0.11, now, 0.08);
      }

      // High-speed airflow hiss
      if (this.jetAirflowFilter) {
        this.setTarget(this.jetAirflowFilter.frequency, 900 + speedNorm * 1400 + bankFactor * 450, now, 0.08);
      }
      if (this.jetAirflowGain) {
        this.setTarget(this.jetAirflowGain.gain, 0.025 + speedNorm * 0.085 + bankFactor * 0.03, now, 0.08);
      }

      // Resonant thrust / afterburner rumble (55-110 Hz)
      const rumbleFreq = 55 + throttle * 35 + (params.afterburner ? 20 : 0);
      const rumbleGain = params.afterburner
        ? 0.22 + (throttle - 0.85) * 0.4
        : Math.max(0, (throttle - 0.45) * 0.16);
      if (this.jetRumbleOsc) {
        this.setTarget(this.jetRumbleOsc.frequency, rumbleFreq, now, 0.06);
      }
      if (this.jetRumbleFilter) {
        this.setTarget(this.jetRumbleFilter.frequency, params.afterburner ? 260 : 160, now, 0.08);
      }
      if (this.jetRumbleGain) {
        this.setTarget(this.jetRumbleGain.gain, clamp(rumbleGain, 0, 0.28), now, 0.08);
      }
    } else {
      // An-2: Rhythmic radial piston chug (22-48 Hz pulse) + warm 110 Hz harmonic + gentle wind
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
        this.setTarget(this.propWindFilter.frequency, 380 + speedNorm * 450 + bankFactor * 160, now, 0.1);
      }
      if (this.propWindGain) {
        this.setTarget(this.propWindGain.gain, 0.015 + speedNorm * 0.045, now, 0.1);
      }
    }

    // Surface-skim high-pass wind-rush boost smoothly ramping from agl = 25 m -> 2 m
    const skimNorm = clamp((25 - agl) / 23, 0, 1);
    const surfaceBright = this.getSkimCutoff(params.surface);
    if (this.skimFilter) {
      this.setTarget(this.skimFilter.frequency, surfaceBright + speedNorm * 350, now, 0.07);
    }
    if (this.skimGain) {
      const targetSkimGain = skimNorm * skimNorm * (0.11 + speedNorm * 0.07);
      this.setTarget(this.skimGain.gain, targetSkimGain, now, 0.07);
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

      // Brief muted impact puff (filtered noise)
      const puffBuffer = this.createNoiseBuffer(ctx, 0.3);
      const puff = ctx.createBufferSource();
      puff.buffer = puffBuffer;
      const puffFilter = ctx.createBiquadFilter();
      puffFilter.type = 'lowpass';
      puffFilter.frequency.setValueAtTime(380, now);
      puffFilter.frequency.exponentialRampToValueAtTime(95, now + 0.28);

      const puffGain = ctx.createGain();
      puffGain.gain.setValueAtTime(0.16, now);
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

    if (this.noiseSource) {
      try {
        this.noiseSource.stop();
        this.noiseSource.disconnect();
      } catch {
        // Already stopped.
      }
      this.noiseSource = null;
    }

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

      // Shared looping white noise buffer (2 seconds)
      const noiseBuf = this.createNoiseBuffer(ctx, 2.0);
      const noiseSrc = ctx.createBufferSource();
      noiseSrc.buffer = noiseBuf;
      noiseSrc.loop = true;
      this.noiseSource = noiseSrc;

      // ---- MiG-29 Jet Graph ----
      const jetBus = ctx.createGain();
      jetBus.gain.setValueAtTime(this.profile === 'mig29' ? 1 : 0, now);
      jetBus.connect(flightBus);
      this.jetBusGain = jetBus;

      const jetTurbineOsc = ctx.createOscillator();
      jetTurbineOsc.type = 'sawtooth';
      jetTurbineOsc.frequency.setValueAtTime(195, now);

      const jetTurbineHarmOsc = ctx.createOscillator();
      jetTurbineHarmOsc.type = 'triangle';
      jetTurbineHarmOsc.frequency.setValueAtTime(392, now);

      const jetTurbineFilter = ctx.createBiquadFilter();
      jetTurbineFilter.type = 'bandpass';
      jetTurbineFilter.frequency.setValueAtTime(850, now);
      jetTurbineFilter.Q.setValueAtTime(1.4, now);

      const jetTurbineGain = ctx.createGain();
      jetTurbineGain.gain.setValueAtTime(0.11, now);

      jetTurbineOsc.connect(jetTurbineFilter);
      jetTurbineHarmOsc.connect(jetTurbineFilter);
      jetTurbineFilter.connect(jetTurbineGain);
      jetTurbineGain.connect(jetBus);

      const jetAirflowFilter = ctx.createBiquadFilter();
      jetAirflowFilter.type = 'bandpass';
      jetAirflowFilter.frequency.setValueAtTime(1600, now);
      jetAirflowFilter.Q.setValueAtTime(0.9, now);

      const jetAirflowGain = ctx.createGain();
      jetAirflowGain.gain.setValueAtTime(0.06, now);

      noiseSrc.connect(jetAirflowFilter);
      jetAirflowFilter.connect(jetAirflowGain);
      jetAirflowGain.connect(jetBus);

      const jetRumbleOsc = ctx.createOscillator();
      jetRumbleOsc.type = 'sawtooth';
      jetRumbleOsc.frequency.setValueAtTime(72, now);

      const jetRumbleFilter = ctx.createBiquadFilter();
      jetRumbleFilter.type = 'lowpass';
      jetRumbleFilter.frequency.setValueAtTime(180, now);

      const jetRumbleGain = ctx.createGain();
      jetRumbleGain.gain.setValueAtTime(0.05, now);

      jetRumbleOsc.connect(jetRumbleFilter);
      jetRumbleFilter.connect(jetRumbleGain);
      jetRumbleGain.connect(jetBus);

      this.jetTurbineOsc = jetTurbineOsc;
      this.jetTurbineHarmOsc = jetTurbineHarmOsc;
      this.jetTurbineFilter = jetTurbineFilter;
      this.jetTurbineGain = jetTurbineGain;
      this.jetAirflowFilter = jetAirflowFilter;
      this.jetAirflowGain = jetAirflowGain;
      this.jetRumbleOsc = jetRumbleOsc;
      this.jetRumbleFilter = jetRumbleFilter;
      this.jetRumbleGain = jetRumbleGain;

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

      const propWindFilter = ctx.createBiquadFilter();
      propWindFilter.type = 'bandpass';
      propWindFilter.frequency.setValueAtTime(520, now);
      propWindFilter.Q.setValueAtTime(0.8, now);

      const propWindGain = ctx.createGain();
      propWindGain.gain.setValueAtTime(0.03, now);

      noiseSrc.connect(propWindFilter);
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

      // ---- Surface Skim Wind-Rush Layer ----
      const skimFilter = ctx.createBiquadFilter();
      skimFilter.type = 'highpass';
      skimFilter.frequency.setValueAtTime(1250, now);
      skimFilter.Q.setValueAtTime(0.7, now);

      const skimGain = ctx.createGain();
      skimGain.gain.setValueAtTime(0, now);

      noiseSrc.connect(skimFilter);
      skimFilter.connect(skimGain);
      skimGain.connect(flightBus);

      this.skimFilter = skimFilter;
      this.skimGain = skimGain;

      // Start all continuous oscillators & looping noise
      this.oscillators = [
        jetTurbineOsc,
        jetTurbineHarmOsc,
        jetRumbleOsc,
        propBaseOsc,
        propHarmOsc,
        propPulseLfo,
      ];
      for (const osc of this.oscillators) {
        osc.start(now);
      }
      noiseSrc.start(now);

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
        return 1450;
      case 'ice':
      case 'snow':
        return 1750;
      case 'sand':
        return 1150;
      default:
        return 1000;
    }
  }

  private createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const sampleRate = ctx.sampleRate || 44100;
    const length = Math.max(1, Math.floor(sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    // Deterministic xorshift32 noise so audio buffer creation is fast and reproducible
    let seed = 0x51a7b3c9;
    for (let i = 0; i < length; i++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      data[i] = ((seed >>> 0) / 0xffffffff) * 2 - 1;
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
