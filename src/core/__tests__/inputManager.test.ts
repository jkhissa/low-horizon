import { describe, expect, it, vi } from 'vitest';
import type { FlightInput } from '../../contracts';
import { InputManager } from '../InputManager';

function createMockWindow() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const win = {
    addEventListener(type: string, cb: (e: unknown) => void) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(cb);
    },
    removeEventListener(type: string, cb: (e: unknown) => void) {
      listeners.get(type)?.delete(cb);
    },
  };

  function fireKey(type: 'keydown' | 'keyup', code: string, repeat = false) {
    const evt = {
      code,
      repeat,
      target: { tagName: 'BODY' },
      preventDefault: vi.fn(),
    };
    for (const cb of listeners.get(type) ?? []) {
      cb(evt);
    }
    return evt;
  }

  function fireBlur() {
    for (const cb of listeners.get('blur') ?? []) {
      cb({});
    }
  }

  return { win: win as unknown as Window, fireKey, fireBlur };
}

describe('InputManager', () => {
  it('maps W/ArrowUp to nose up (+1) by default and flips when invertPitch is true', () => {
    const { win, fireKey } = createMockWindow();
    const input = new InputManager();
    input.attach(win);

    const out: FlightInput = { pitch: 0, roll: 0, throttleDelta: 0 };

    fireKey('keydown', 'KeyW');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(-1);
    fireKey('keyup', 'KeyW');

    fireKey('keydown', 'ArrowDown');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(-1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(1);
    fireKey('keyup', 'ArrowDown');

    input.detach();
  });

  it('samples roll, throttle, blur reset, and discrete actions without repeat fire', () => {
    const { win, fireKey, fireBlur } = createMockWindow();
    const input = new InputManager();
    input.attach(win);

    const actions: string[] = [];
    input.onAction((a) => actions.push(a));

    const out: FlightInput = { pitch: 0, roll: 0, throttleDelta: 0 };

    fireKey('keydown', 'KeyD');
    fireKey('keydown', 'ShiftLeft');
    input.sampleFlightInput(false, out);
    expect(out.roll).toBe(1);
    expect(out.throttleDelta).toBe(1);

    fireBlur();
    input.sampleFlightInput(false, out);
    expect(out.roll).toBe(0);
    expect(out.throttleDelta).toBe(0);

    fireKey('keydown', 'KeyC', false);
    fireKey('keydown', 'KeyC', true); // repeat ignored
    fireKey('keydown', 'KeyM', false);
    fireKey('keydown', 'Escape', false);
    fireKey('keydown', 'KeyR', false);
    fireKey('keydown', 'Space', false);

    expect(actions).toEqual(['toggleCamera', 'toggleMute', 'togglePause', 'restart', 'rewind']);
    input.detach();
  });
});
