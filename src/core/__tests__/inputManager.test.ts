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

  function fire(type: string, evt: Record<string, unknown>) {
    for (const cb of listeners.get(type) ?? []) {
      cb(evt);
    }
  }

  return { win: win as unknown as Window, fireKey, fireBlur, fire };
}

function createMockCanvas() {
  const listeners = new Map<string, Set<(e: unknown) => void>>();
  const canvas = {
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

  function fire(type: string, evt: Record<string, unknown>) {
    for (const cb of listeners.get(type) ?? []) {
      cb(evt);
    }
  }

  return { canvas: canvas as unknown as HTMLCanvasElement, fire };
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

  it('handles left/right mouse drag orbit, wheel zoom, V key, and dblclick reset when orbit is active', () => {
    const { win, fireKey, fire: fireWin } = createMockWindow();
    const { canvas, fire: fireCanvas } = createMockCanvas();
    const input = new InputManager();
    input.attach(win);

    let active = true;
    const drags: Array<[number, number]> = [];
    const zooms: number[] = [];
    let resets = 0;

    input.attachCanvas(canvas, {
      onDrag: (dyaw, dpitch) => drags.push([dyaw, dpitch]),
      onZoom: (dy) => zooms.push(dy),
      onReset: () => resets++,
      isOrbitActive: () => active,
    });

    // Left-button drag
    fireCanvas('pointerdown', { button: 0, pointerId: 1, clientX: 100, clientY: 100, preventDefault: vi.fn() });
    fireWin('pointermove', { pointerId: 1, clientX: 140, clientY: 120 });
    fireWin('pointerup', { pointerId: 1 });
    // Move after release is ignored
    fireWin('pointermove', { pointerId: 1, clientX: 200, clientY: 200 });

    // Right-button drag + contextmenu suppression
    const ctxEvt = { preventDefault: vi.fn() };
    fireCanvas('contextmenu', ctxEvt);
    expect(ctxEvt.preventDefault).toHaveBeenCalledTimes(1);
    fireCanvas('pointerdown', { button: 2, pointerId: 2, clientX: 200, clientY: 200, preventDefault: vi.fn() });
    fireWin('pointermove', { pointerId: 2, clientX: 180, clientY: 190 });
    fireWin('pointerup', { pointerId: 2 });

    expect(drags.length).toBe(2);
    expect(drags[0]![0]).toBeLessThan(0); // +dx -> negative yaw delta
    expect(drags[0]![1]).toBeGreaterThan(0); // +dy -> positive pitch delta
    expect(drags[1]![0]).toBeGreaterThan(0);

    // Wheel zoom
    const wheelEvt = { deltaY: 120, preventDefault: vi.fn() };
    fireCanvas('wheel', wheelEvt);
    expect(wheelEvt.preventDefault).toHaveBeenCalledTimes(1);
    expect(zooms).toEqual([120]);

    // V key & double-click reset
    fireKey('keydown', 'KeyV', false);
    fireKey('keydown', 'KeyV', true); // repeat ignored
    fireCanvas('dblclick', { preventDefault: vi.fn() });
    expect(resets).toBe(2);

    // When orbit is inactive (e.g. Hangar/Cockpit/Paused), pointer/wheel/V/dblclick do not trigger orbit
    active = false;
    fireCanvas('pointerdown', { button: 0, pointerId: 3, clientX: 10, clientY: 10, preventDefault: vi.fn() });
    fireWin('pointermove', { pointerId: 3, clientX: 60, clientY: 60 });
    fireCanvas('wheel', { deltaY: -100, preventDefault: vi.fn() });
    fireKey('keydown', 'KeyV', false);
    fireCanvas('dblclick', { preventDefault: vi.fn() });
    expect(drags.length).toBe(2);
    expect(zooms.length).toBe(1);
    expect(resets).toBe(2);

    input.detach();
  });
});
