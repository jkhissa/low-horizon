import { describe, expect, it } from 'vitest';
import { fbm2D, fbm2D01, mulberry32, ridge2D, SeededRNG } from '../prng';

describe('prng & deterministic noise', () => {
  it('mulberry32 produces identical sequences for identical seeds', () => {
    const a = mulberry32(104729);
    const b = mulberry32(104729);
    const c = mulberry32(224737);

    const seqA = Array.from({ length: 50 }, () => a());
    const seqB = Array.from({ length: 50 }, () => b());
    const seqC = Array.from({ length: 50 }, () => c());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('SeededRNG shuffleInPlace is deterministic and preserves all items', () => {
    const base = Array.from({ length: 40 }, (_, i) => i);
    const copyA = base.slice();
    const copyB = base.slice();

    new SeededRNG(350377).shuffleInPlace(copyA);
    new SeededRNG(350377).shuffleInPlace(copyB);

    expect(copyA).toEqual(copyB);
    expect(copyA).not.toEqual(base);
    expect(copyA.slice().sort((x, y) => x - y)).toEqual(base);
  });

  it('fbm2D, fbm2D01, and ridge2D are deterministic and bounded', () => {
    for (let i = -5; i <= 5; i++) {
      const x = i * 137.3;
      const z = -i * 412.7;
      const f1 = fbm2D(x, z, 42, 4);
      const f2 = fbm2D(x, z, 42, 4);
      expect(f1).toBe(f2);
      expect(f1).toBeGreaterThanOrEqual(-1.1);
      expect(f1).toBeLessThanOrEqual(1.1);

      const f01 = fbm2D01(x, z, 42, 4);
      expect(f01).toBeGreaterThanOrEqual(0);
      expect(f01).toBeLessThanOrEqual(1);

      const r1 = ridge2D(x, z, 42, 3);
      const r2 = ridge2D(x, z, 42, 3);
      expect(r1).toBe(r2);
      expect(r1).toBeGreaterThanOrEqual(0);
      expect(r1).toBeLessThanOrEqual(1);
    }
  });
});
