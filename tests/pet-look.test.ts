import { describe, expect, it } from 'vitest';
import { chatEvent, currentState, DEFAULT_LINES, line, nextLoop, pick, variants, type Look } from '../apps/desktop/src/pet/look.js';

const anim = (n = 2) => ({ fps: 12, frames: Array.from({ length: n }, (_, i) => `f${i}.png`) });
const look = (names: string[]): Look => ({ id: 't', name: 'T', width: 150, height: 140, animations: Object.fromEntries(names.map(n => [n, anim()])) });

describe('character pack rules', () => {
  it('finds a state and its variants, not other states', () => {
    expect(variants(look(['idle', 'idle-2', 'idle-stretch', 'idler', 'sleep']), 'idle')).toEqual(['idle', 'idle-2', 'idle-stretch']);
  });

  it('picks a random variant and loops only looping states', () => {
    const pack = look(['idle', 'idle-2', 'happy']);
    expect(pick(pack, 'idle', () => 0)?.name).toBe('idle');
    expect(pick(pack, 'idle', () => 0.99)?.name).toBe('idle-2');
    expect(pick(pack, 'idle')?.loop).toBe(true);
    expect(pick(pack, 'happy')?.loop).toBe(false);
  });

  it('keeps a looping variant most of the time', () => {
    const pack = look(['idle', 'idle-2']);
    const current = pick(pack, 'idle', () => 0)!;
    expect(nextLoop(pack, 'idle', current, () => 0.5)).toBe(current);
    expect(nextLoop(pack, 'idle', current, () => 0.99).name).toBe('idle-2');
  });

  it('lets a pack override looping', () => {
    const pack = look(['idle', 'happy']);
    pack.animations.happy.loop = true;
    expect(pick(pack, 'happy')?.loop).toBe(true);
  });

  it('falls back to idle for missing looping states and skips missing one-shots', () => {
    const pack = look(['idle']);
    expect(pick(pack, 'sleep')?.name).toBe('idle');
    expect(pick(pack, 'drag')?.loop).toBe(true);
    expect(pick(pack, 'land')).toBeNull();
    expect(pick(pack, 'fidget')).toBeNull();
  });

  it('shows drag over one-shots, one-shots over the mood', () => {
    expect(currentState('sleepy', 'poke', true)).toBe('drag');
    expect(currentState('sleepy', 'poke', false)).toBe('poke');
    expect(currentState('sleepy', null, false)).toBe('sleep');
    expect(currentState('worried', null, false)).toBe('worried');
    expect(currentState('happy', null, false)).toBe('idle');
  });

  it("says the pack's lines, falls back to the built-in ones, and avoids repeating", () => {
    const pack = { ...look(['idle']), lines: { chat: ['a', 'b'] } };
    expect(line(pack, 'chat', null, () => 0)).toBe('a');
    expect(line(pack, 'chat', 'a', () => 0)).toBe('b');
    expect(line(pack, 'land', null, () => 0)).toBe(DEFAULT_LINES.land[0]);
    expect(line(null, 'greet', null, () => 0)).toBe(DEFAULT_LINES.greet[0]);
    expect(line({ ...pack, lines: { chat: ['only'] } }, 'chat', 'only')).toBe('only');
  });

  it('talks about bedtime late at night', () => {
    expect(chatEvent(23)).toBe('night');
    expect(chatEvent(3)).toBe('night');
    expect(chatEvent(14)).toBe('chat');
  });
});
