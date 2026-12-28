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

function createMockAudioContext() {
  const oscillators: Array<{
    type: OscillatorType;
    frequency: FakeAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];
  const gains: Array<{
    gain: FakeAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const filters: Array<{
    type: BiquadFilterType;
    frequency: FakeAudioParam;
    Q: FakeAudioParam;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const bufferSources: Array<{
    buffer: AudioBuffer | null;
    loop: boolean;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  }> = [];

  const ctx = {
    state: 'suspended' as AudioContextState,
    currentTime: 1.5,
    sampleRate: 44100,
    destination: {},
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
      const node = {
        gain: makeFakeParam(1),
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gains.push(node);
      return node;
    }),
    createOscillator: vi.fn(() => {
      const node = {
        type: 'sine' as OscillatorType,
        frequency: makeFakeParam(440),
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(node);
      return node;
    }),
    createBiquadFilter: vi.fn(() => {
      const node = {
        type: 'lowpass' as BiquadFilterType,
        frequency: makeFakeParam(1000),
        Q: makeFakeParam(1),
        connect: vi.fn(),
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
      const node = {
        buffer: null as AudioBuffer | null,
        loop: false,
        connect: vi.fn(),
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

  it('lazily initializes graph on unlock, resumes context, and modulates jet vs prop profiles', () => {
    const mock = createMockAudioContext();
    const createContext = vi.fn(() => mock.ctx);
    const engine = new WebAudioEngine({ createContext });

    // Lazy: no context created in constructor
    expect(createContext).not.toHaveBeenCalled();

    engine.unlock();
    expect(createContext).toHaveBeenCalledTimes(1);
    expect(mock.raw.resume).toHaveBeenCalledTimes(1);
    expect(mock.oscillators.length).toBeGreaterThanOrEqual(6);
    expect(mock.bufferSources.length).toBe(1);
    expect(mock.bufferSources[0]?.loop).toBe(true);

    // MiG-29 afterburner modulation
    engine.setAircraftProfile('mig29');
    engine.updateFlight({
      ...sampleFlight,
      throttle: 0.95,
      afterburner: true,
      agl: 8,
      surface: 'water',
    });

    // Jet bus (index 2) = 1, prop bus (index 6) = 0
    const jetBus = mock.gains[2];
    const propBus = mock.gains[6];
    expect(jetBus?.gain.value).toBe(1);
    expect(propBus?.gain.value).toBe(0);

    // Skim gain (last continuous gain node, index 10) increases below 25m AGL
    const skimGain = mock.gains[10];
    expect(skimGain?.gain.value).toBeGreaterThan(0.05);

    // High altitude clears skim gain to 0
    engine.updateFlight({ ...sampleFlight, agl: 60 });
    expect(skimGain?.gain.value).toBe(0);

    // Switch to An-2 radial piston profile
    engine.setAircraftProfile('an2');
    engine.updateFlight({ ...sampleFlight, throttle: 0.58, afterburner: false, agl: 35 });
    expect(jetBus?.gain.value).toBe(0);
    expect(propBus?.gain.value).toBe(1);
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

    // Dispose stops oscillators and closes context
    engine.dispose();
    expect(mock.raw.close).toHaveBeenCalledTimes(1);
    for (const osc of mock.oscillators) {
      expect(osc.stop).toHaveBeenCalled();
    }
  });
});
