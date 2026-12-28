import { describe, expect, it, vi } from 'vitest';
import type { AudioFlightParams } from '../../contracts';
import { WebAudioEngine, createAudioEngine } from '../index';

interface FakeAudioParam {
  value: number;
  setValueAtTime: ReturnType<typeof vi.fn>;
  setTargetAtTime: ReturnType<typeof vi.fn>;
  linearRampToValueAtTime: ReturnType<typeof vi.fn>;
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
}

function makeFakeParam(initial = 0): FakeAudioParam {
  const param: FakeAudioParam = {
    value: initial,
    setValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    setTargetAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    linearRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
    exponentialRampToValueAtTime: vi.fn((v: number) => {
      param.value = v;
    }),
  };
  return param;
}

interface MockNode {
  kind: 'osc' | 'gain' | 'filter' | 'bufferSource';
  connectedTo: unknown[];
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

function createMockAudioContext() {
  const oscillators: Array<
    MockNode & {
      kind: 'osc';
      type: OscillatorType;
      frequency: FakeAudioParam;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }
  > = [];
  const gains: Array<
    MockNode & {
      kind: 'gain';
      gain: FakeAudioParam;
    }
  > = [];
  const filters: Array<
    MockNode & {
      kind: 'filter';
      type: BiquadFilterType;
      frequency: FakeAudioParam;
      Q: FakeAudioParam;
    }
  > = [];
  const bufferSources: Array<
    MockNode & {
      kind: 'bufferSource';
      buffer: AudioBuffer | null;
      loop: boolean;
      start: ReturnType<typeof vi.fn>;
      stop: ReturnType<typeof vi.fn>;
    }
  > = [];

  const ctx = {
    state: 'suspended' as AudioContextState,
    currentTime: 1.5,
    sampleRate: 44100,
    destination: { kind: 'destination' },
    resume: vi.fn(async () => {
      ctx.state = 'running';
    }),
    suspend: vi.fn(async () => {
      ctx.state = 'suspended';
    }),
    close: vi.fn(async () => {
      ctx.state = 'closed';
    }),
    createGain: vi.fn(() => {
      const connectedTo: unknown[] = [];
      const node = {
        kind: 'gain' as const,
        gain: makeFakeParam(1),
        connectedTo,
        connect: vi.fn((dest: unknown) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createOscillator: vi.fn(() => {
      const connectedTo: unknown[] = [];
      const node = {
        kind: 'osc' as const,
        type: 'sine' as OscillatorType,
        frequency: makeFakeParam(440),
        connectedTo,
        connect: vi.fn((dest: unknown) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => {
      const connectedTo: unknown[] = [];
      const node = {
        kind: 'filter' as const,
        type: 'lowpass' as BiquadFilterType,
        frequency: makeFakeParam(1000),
        Q: makeFakeParam(1),
        connectedTo,
        connect: vi.fn((dest: unknown) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
      };
      filters.push(node);
      return node;
    }),
    createBuffer: vi.fn((channels: number, length: number, sampleRate: number) => {
      const data = new Float32Array(length);
      return {
        numberOfChannels: channels,
        length,
        sampleRate,
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    }),
    createBufferSource: vi.fn(() => {
      const connectedTo: unknown[] = [];
      const node = {
        kind: 'bufferSource' as const,
        buffer: null as AudioBuffer | null,
        loop: false,
        connectedTo,
        connect: vi.fn((dest: unknown) => {
          connectedTo.push(dest);
          return dest;
        }),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      bufferSources.push(node);
      return node;
    }),
  };

  return { ctx: ctx as unknown as AudioContext, raw: ctx, oscillators, gains, filters, bufferSources };
}

/** Measures normalized average sample-to-sample step (rougher/brighter noise -> higher ratio). */
function highFreqRoughness(samples: Float32Array): number {
  let diffEnergy = 0;
  let totalEnergy = 0;
  for (let i = 1; i < samples.length; i++) {
    const cur = samples[i]!;
    const d = cur - samples[i - 1]!;
    diffEnergy += d * d;
    totalEnergy += cur * cur;
  }
  return totalEnergy > 0 ? diffEnergy / totalEnergy : 0;
}

const sampleFlight: AudioFlightParams = {
  speedNorm: 0.9,
  throttle: 0.65,
  afterburner: false,
  agl: 50,
  surface: 'ground',
  bankAbsRad: 0.25,
};

describe('WebAudioEngine', () => {
  it('fails silently when Web Audio API is unavailable (headless/autoplay-blocked)', () => {
    const engine = createAudioEngine({ createContext: () => null });
    expect(() => engine.unlock()).not.toThrow();
    expect(() => engine.setAircraftProfile('an2')).not.toThrow();
    expect(() => engine.updateFlight(sampleFlight)).not.toThrow();
    expect(() => engine.playArrivalChime()).not.toThrow();
    expect(() => engine.playCrashThud()).not.toThrow();
    expect(() => engine.setMuted(true)).not.toThrow();
    expect(engine.isMuted()).toBe(true);
    expect(() => engine.setPaused(true)).not.toThrow();
    expect(() => engine.dispose()).not.toThrow();
  });

  it('builds deterministic 3.0s pink & brown noise buffers and warm relaxing MiG-29 DSP graph', () => {
    const mock = createMockAudioContext();
    const createContext = vi.fn(() => mock.ctx);
    const engine = new WebAudioEngine({ createContext });

    // Lazy: no context created in constructor
    expect(createContext).not.toHaveBeenCalled();

    engine.unlock();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mock.raw.resume).toHaveBeenCalledTimes(1);

    // Two 3.0s looping noise sources: pink and brown
    expect(mock.bufferSources.length).toBe(2);
    const [pinkSrc, brownSrc] = mock.bufferSources;
    expect(pinkSrc?.loop).toBe(true);
    expect(brownSrc?.loop).toBe(true);
    expect(pinkSrc?.buffer?.length).toBe(44100 * 3);
    expect(brownSrc?.buffer?.length).toBe(44100 * 3);

    // Verify brown noise has deeper spectral roll-off than pink noise (both normalized within [-1, 1])
    const pinkData = pinkSrc!.buffer!.getChannelData(0);
    const brownData = brownSrc!.buffer!.getChannelData(0);
    const pinkRough = highFreqRoughness(pinkData);
    const brownRough = highFreqRoughness(brownData);
    expect(brownRough).toBeLessThan(pinkRough);
    expect(pinkRough).toBeLessThan(0.5);

    // MiG-29 oscillators (first two created: jetSubOsc and jetTurbineOsc) must be sine-only (no shrill sawtooth)
    const jetBus = mock.gains[2]!;
    const jetOscs = mock.oscillators.filter((osc) => {
      // Trace 1 or 2 hops to see if this oscillator feeds jetBus
      const hops = [...osc.connectedTo];
      for (const n of hops) {
        if (n === jetBus) return true;
        const asNode = n as Partial<MockNode>;
        if (asNode?.connectedTo) {
          for (const next of asNode.connectedTo) {
            if (next === jetBus) return true;
            const n2 = next as Partial<MockNode>;
            if (n2?.connectedTo?.includes(jetBus)) return true;
          }
        }
      }
      return false;
    });
    expect(jetOscs.length).toBe(2);
    for (const osc of jetOscs) {
      expect(osc.type).toBe('sine');
    }

    // Exercise full-throttle + afterburner + high-speed MiG-29 flight
    engine.setAircraftProfile('mig29');
    engine.updateFlight({
      speedNorm: 1.45,
      throttle: 1.0,
      afterburner: true,
      agl: 8,
      surface: 'water',
      bankAbsRad: 0.9,
    });

    // Check MiG-29 filter cutoffs and Q values:
    // filters[0] = warmth LP (3800 Hz), [1] = roar BP, [2] = roar LP, [3] = rumble LP,
    // [4] = wind BP, [5] = turbine LP, [6] = AB BP, [7] = AB LP
    const warmthFilter = mock.filters[0]!;
    const roarBp = mock.filters[1]!;
    const roarLp = mock.filters[2]!;
    const rumbleLp = mock.filters[3]!;
    const windBp = mock.filters[4]!;
    const turbineLp = mock.filters[5]!;
    const abBp = mock.filters[6]!;
    const abLp = mock.filters[7]!;

    expect(warmthFilter.type).toBe('lowpass');
    expect(warmthFilter.frequency.value).toBeLessThanOrEqual(3800);

    expect(roarBp.type).toBe('bandpass');
    expect(roarBp.frequency.value).toBeGreaterThanOrEqual(160);
    expect(roarBp.frequency.value).toBeLessThanOrEqual(520);
    expect(roarBp.Q.value).toBeLessThanOrEqual(1.0);

    expect(roarLp.type).toBe('lowpass');
    expect(roarLp.frequency.value).toBeLessThanOrEqual(900);
    expect(roarLp.frequency.value).toBeGreaterThanOrEqual(560);

    expect(rumbleLp.type).toBe('lowpass');
    expect(rumbleLp.frequency.value).toBeGreaterThanOrEqual(68);
    expect(rumbleLp.frequency.value).toBeLessThanOrEqual(140);

    expect(windBp.type).toBe('bandpass');
    expect(windBp.frequency.value).toBeLessThanOrEqual(900);

    expect(turbineLp.type).toBe('lowpass');
    expect(turbineLp.frequency.value).toBeLessThanOrEqual(360);

    expect(abBp.type).toBe('bandpass');
    expect(abLp.type).toBe('lowpass');
    expect(abLp.frequency.value).toBeLessThanOrEqual(240);

    // Subtle distant sine turbine hum gain MUST remain <= 0.024 even at max throttle/speed
    // gains order: [0] master, [1] flightBus, [2] jetBus, [3] roarGain, [4] rumbleGain,
    // [5] subGain, [6] windGain, [7] turbineGain, [8] abGain, [9] propBus, ...
    const turbineGain = mock.gains[7]!;
    const abGain = mock.gains[8]!;
    expect(turbineGain.gain.value).toBeGreaterThan(0);
    expect(turbineGain.gain.value).toBeLessThanOrEqual(0.024);
    expect(abGain.gain.value).toBeCloseTo(0.24, 3);

    // Disengaging afterburner returns afterburner swell to 0
    engine.updateFlight({ ...sampleFlight, throttle: 0.5, afterburner: false, agl: 60 });
    expect(abGain.gain.value).toBe(0);
    expect(turbineGain.gain.value).toBeLessThanOrEqual(0.024);
  });

  it('uses smooth pink-noise bandpass skim layer and switches cleanly to An-2 radial profile', () => {
    const mock = createMockAudioContext();
    const engine = new WebAudioEngine({ createContext: () => mock.ctx });
    engine.unlock();

    const jetBus = mock.gains[2]!;
    const propBus = mock.gains[9]!;
    const skimFilter = mock.filters[mock.filters.length - 1]!;
    const skimGain = mock.gains[mock.gains.length - 1]!;

    expect(skimFilter.type).toBe('bandpass');

    // Low altitude skim (< 25 m AGL)
    engine.setAircraftProfile('mig29');
    engine.updateFlight({ ...sampleFlight, agl: 6, surface: 'water', speedNorm: 1.1 });
    expect(jetBus.gain.value).toBe(1);
    expect(propBus.gain.value).toBe(0);
    expect(skimFilter.frequency.value).toBeGreaterThanOrEqual(520);
    expect(skimFilter.frequency.value).toBeLessThanOrEqual(1050);
    expect(skimGain.gain.value).toBeGreaterThan(0.05);
    expect(skimGain.gain.value).toBeLessThanOrEqual(0.11);

    // High altitude clears skim gain to 0
    engine.updateFlight({ ...sampleFlight, agl: 65 });
    expect(skimGain.gain.value).toBe(0);

    // Switch to An-2 radial piston profile
    engine.setAircraftProfile('an2');
    engine.updateFlight({ ...sampleFlight, throttle: 0.58, afterburner: false, agl: 35 });
    expect(jetBus.gain.value).toBe(0);
    expect(propBus.gain.value).toBe(1);
  });

  it('plays arrival chime and crash thud SFX nodes cleanly', () => {
    const mock = createMockAudioContext();
    const engine = new WebAudioEngine({ createContext: () => mock.ctx });
    engine.unlock();

    const baseOscCount = mock.oscillators.length;
    engine.playArrivalChime();
    // 4-note major-9th harmonic chime
    expect(mock.oscillators.length).toBe(baseOscCount + 4);

    const beforeCrashOsc = mock.oscillators.length;
    const beforeCrashBuf = mock.bufferSources.length;
    engine.playCrashThud();
    expect(mock.oscillators.length).toBe(beforeCrashOsc + 1);
    expect(mock.bufferSources.length).toBe(beforeCrashBuf + 1);
  });

  it('mutes master gain, suspends immediately on pause, and closes cleanly on dispose', () => {
    const mock = createMockAudioContext();
    const engine = new WebAudioEngine({ createContext: () => mock.ctx });
    engine.unlock();

    const masterGain = mock.gains[0];
    expect(engine.isMuted()).toBe(false);

    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    expect(masterGain?.gain.value).toBe(0);

    engine.setMuted(false);
    expect(engine.isMuted()).toBe(false);
    expect(masterGain?.gain.value).toBeGreaterThan(0.5);

    // Simulate running state then pause -> suspend
    mock.raw.state = 'running';
    engine.setPaused(true);
    expect(mock.raw.suspend).toHaveBeenCalledTimes(1);

    // Resume on unpause
    mock.raw.state = 'suspended';
    engine.setPaused(false);
    expect(mock.raw.resume).toHaveBeenCalledTimes(2);

    // Dispose stops oscillators, both looping noise sources, and closes context
    engine.dispose();
    expect(mock.raw.close).toHaveBeenCalledTimes(1);
    for (const osc of mock.oscillators) {
      expect(osc.stop).toHaveBeenCalled();
    }
    for (const src of mock.bufferSources) {
      expect(src.stop).toHaveBeenCalled();
    }
  });
});
