import { describe, expect, it } from 'vitest';
import { Strokes } from '../apps/desktop/src/pet/gestures.js';

describe('unpressed pointer strokes', () => {
  it('ignores a fly-by and jitter, then recognizes two changes of direction', () => {
    const s = new Strokes();
    for (const [index, x] of [1, 12, 52, 50, 52, 48, 53, 36, 28].entries()) {
      expect(s.move(x, 10, 160, index * 20)).toBe(false);
    }
    expect(s.move(54, 10, 160, 200)).toBe(true);
    for (const x of [20, 60, 20, 60]) expect(s.move(x, 10, 160, 300)).toBe(false);
  });

  it('scales to large and small pets, drops stale samples, and resets on leave or press', () => {
    const s = new Strokes();
    for (const y of [5, 22, 5, 22]) expect(s.move(18, y, 480, 10)).toBe(false);
    for (const y of [5, 45, 5]) expect(s.move(18, y, 480, 900)).toBe(false);
    s.reset();
    expect(s.move(18, 45, 480, 920)).toBe(false);
    for (const y of [5, 17, 5]) expect(s.move(18, y, 70, 1800)).toBe(false);
    expect(s.move(18, 17, 70, 1900)).toBe(true);
  });
});
