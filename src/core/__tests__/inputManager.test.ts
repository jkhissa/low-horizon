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

describe('InputManager (GTA San Andreas controls)', () => {
  it('maps Shift/ArrowUp to nose up (+1) and Ctrl/ArrowDown to nose down (-1), respecting invertPitch', () => {
    const { win, fireKey } = createMockWindow();
    const input = new InputManager();
    input.attach(win);

    const out: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 };

    fireKey('keydown', 'ShiftLeft');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(-1);
    fireKey('keyup', 'ShiftLeft');

    fireKey('keydown', 'ControlRight');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(-1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(1);
    fireKey('keyup', 'ControlRight');

    fireKey('keydown', 'ArrowUp');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(-1);
    fireKey('keyup', 'ArrowUp');

    fireKey('keydown', 'ArrowDown');
    input.sampleFlightInput(false, out);
    expect(out.pitch).toBe(-1);
    input.sampleFlightInput(true, out);
    expect(out.pitch).toBe(1);
    fireKey('keyup', 'ArrowDown');

    input.detach();
  });

  it('maps W/S to throttle, A/D and Left/Right to roll, and Q/E to yaw/rudder', () => {
    const { win, fireKey } = createMockWindow();
    const input = new InputManager();
    input.attach(win);

    const out: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 };

    fireKey('keydown', 'KeyW');
    input.sampleFlightInput(false, out);
    expect(out.throttleDelta).toBe(1);
    expect(out.pitch).toBe(0);
    fireKey('keyup', 'KeyW');

    fireKey('keydown', 'KeyS');
    input.sampleFlightInput(false, out);
    expect(out.throttleDelta).toBe(-1);
    fireKey('keyup', 'KeyS');

    fireKey('keydown', 'KeyA');
    input.sampleFlightInput(false, out);
    expect(out.roll).toBe(-1);
    fireKey('keyup', 'KeyA');

    fireKey('keydown', 'ArrowRight');
    input.sampleFlightInput(false, out);
    expect(out.roll).toBe(1);
    fireKey('keyup', 'ArrowRight');

    fireKey('keydown', 'KeyQ');
    input.sampleFlightInput(false, out);
    expect(out.yaw).toBe(-1);
    fireKey('keyup', 'KeyQ');

    fireKey('keydown', 'KeyE');
    input.sampleFlightInput(false, out);
    expect(out.yaw).toBe(1);
    fireKey('keyup', 'KeyE');

    input.detach();
  });

  it('clears all keys including Shift/Ctrl on blur and fires discrete actions without repeat', () => {
    const { win, fireKey, fireBlur } = createMockWindow();
    const input = new InputManager();
    input.attach(win);

    const actions: string[] = [];
    input.onAction((a) => actions.push(a));

    const out: FlightInput = { pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 };

    fireKey('keydown', 'KeyD');
    fireKey('keydown', 'KeyW');
    fireKey('keydown', 'ShiftLeft');
    fireKey('keydown', 'KeyE');
    input.sampleFlightInput(false, out);
    expect(out).toEqual({ pitch: 1, roll: 1, yaw: 1, throttleDelta: 1 });

    fireBlur();
    input.sampleFlightInput(false, out);
    expect(out).toEqual({ pitch: 0, roll: 0, yaw: 0, throttleDelta: 0 });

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
