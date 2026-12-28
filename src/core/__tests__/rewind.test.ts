import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { FlightState } from '../../contracts';
import { RewindBuffer } from '../RewindBuffer';

function makeFlightState(z: number, y = 80, speed = 80, roll = -0.2): FlightState {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.05, 0.1, -roll, 'YXZ'));
  return {
    position: { x: 10, y, z },
    velocity: { x: 0, y: 0, z: -speed },
    quaternion: { x: q.x, y: q.y, z: q.z, w: q.w },
    yaw: 0.1,
    pitch: 0.05,
    roll,
    speed,
    throttle: 0.6,
    afterburner: false,
    agl: y - 10,
    skimming: y - 10 <= 25,
  };
}

describe('RewindBuffer', () => {
  it('returns null when empty', () => {
    const buf = new RewindBuffer(10);
    const out = makeFlightState(0);
    expect(buf.size()).toBe(0);
    expect(buf.peekOldest()).toBeNull();
    expect(buf.rewind(out)).toBeNull();
  });

  it('retains the oldest snapshot including quaternion within capacity (~5s @ 60Hz = 300 frames)', () => {
    const buf = new RewindBuffer(300);
    let expectedQ = { x: 0, y: 0, z: 0, w: 1 };
    for (let i = 0; i < 420; i++) {
      const roll = -0.2 + (i % 12) * 0.15;
      const state = makeFlightState(-i * 1.5, 60 + (i % 10), 80, roll);
      if (i === 120) {
        expectedQ = { ...state.quaternion };
      }
      buf.push(state, i / 60, 20 + (i % 5), i * 1.5);
    }

    expect(buf.size()).toBe(300);
    const oldest = buf.peekOldest();
    expect(oldest).not.toBeNull();
    expect(oldest!.position.z).toBeCloseTo(-120 * 1.5, 5);
    expect(oldest!.elapsedSec).toBeCloseTo(120 / 60, 5);
    expect(oldest!.quaternion.x).toBeCloseTo(expectedQ.x, 6);
    expect(oldest!.quaternion.y).toBeCloseTo(expectedQ.y, 6);
    expect(oldest!.quaternion.z).toBeCloseTo(expectedQ.z, 6);
    expect(oldest!.quaternion.w).toBeCloseTo(expectedQ.w, 6);

    const target = makeFlightState(-9999, 1, 10, Math.PI);
    const restored = buf.rewind(target);
    expect(restored).not.toBeNull();
    expect(target.position.z).toBeCloseTo(-120 * 1.5, 5);
    expect(target.position.y).toBeCloseTo(60, 5);
    expect(target.speed).toBe(80);
    expect(target.yaw).toBeCloseTo(0.1, 5);
    expect(target.pitch).toBeCloseTo(0.05, 5);
    expect(target.quaternion.x).toBeCloseTo(expectedQ.x, 6);
    expect(target.quaternion.y).toBeCloseTo(expectedQ.y, 6);
    expect(target.quaternion.z).toBeCloseTo(expectedQ.z, 6);
    expect(target.quaternion.w).toBeCloseTo(expectedQ.w, 6);
    expect(restored!.quaternion.w).toBeCloseTo(expectedQ.w, 6);
    expect(restored!.elapsedSec).toBeCloseTo(2.0, 5);
    expect(restored!.distanceFlownM).toBeCloseTo(180, 5);

    expect(buf.size()).toBe(0);
    expect(buf.peekOldest()).toBeNull();
  });

  it('returns first snapshot when fewer than capacity frames were pushed', () => {
    const buf = new RewindBuffer(300);
    const first = makeFlightState(-10, 75, 40, 0.7);
    buf.push(first, 0.1, 35, 10);
    buf.push(makeFlightState(-20, 40, 42, 1.4), 0.2, 18, 20);
    buf.push(makeFlightState(-30, 15, 45, 2.8), 0.3, 5, 30);

    const out = makeFlightState(-99, 0, 0, 0);
    const snap = buf.rewind(out);
    expect(snap).not.toBeNull();
    expect(out.position.z).toBe(-10);
    expect(out.position.y).toBe(75);
    expect(out.quaternion.z).toBeCloseTo(first.quaternion.z, 6);
    expect(out.skimming).toBe(false);
    expect(snap!.lowestCleanSkimM).toBe(35);
  });
});
