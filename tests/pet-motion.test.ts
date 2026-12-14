import { describe, expect, it } from 'vitest';
import { Motion, builtinLook } from '../apps/desktop/src/pet/motion.js';
import type { Look } from '../apps/desktop/src/pet/look.js';

const clip = (...frames: string[]) => ({ fps: 10, frames });
function pack(): Look {
  return {
    id: 'test', name: 'Test', width: 150, height: 140,
    animations: {
      idle: clip('home'), sleep: clip('asleep'), drag: clip('held'), land: clip('bounce'),
      worried: clip('low'), poke: clip('tap'), happy: clip('smile', 'cheer'),
    },
    transitions: {
      'idle>sleep': clip('down1', 'down2', 'down3', 'down4'), 'sleep>idle': clip('up1', 'up2'),
      'idle>worried': clip('brow1', 'brow2'), 'idle>drag': clip('lift1', 'lift2'),
      'drag>land': clip('fall1', 'fall2'),
    },
  };
}

describe('desktop and library motion', () => {
  it('reverses a half-finished nod from the displayed pose and sleeps without polling', () => {
    const player = new Motion(pack());
    player.change('sleep', 0, false);
    expect(player.sample(115, false).frame).toBe('down2');
    player.change('idle', 120, false);
    expect(player.sample(120, false).frame).toBe('down2');
    expect(player.sample(225, false).frame).toBe('down1');
    expect(player.sample(320, false)).toEqual({ frame: 'home' });
    player.change('sleep', 400, false);
    expect(player.sample(810, false)).toEqual({ frame: 'asleep' });
    player.change('idle', 900, false);
    expect(player.sample(900, false).frame).toBe('up1');
    player.change('poke', 1010, false);
    expect(player.sample(1010, false).frame).toBe('up2');
    expect(player.sample(1111, false).frame).toBe('tap');
    expect(player.sample(1220, false).done).toBe(true);
  });

  it('finishes the lift before an early release and routes back to the live mood', () => {
    const player = new Motion(pack());
    player.change('worried', 0, false);
    expect(player.sample(201, false).frame).toBe('low');
    player.change('happy', 250, false);
    expect(player.sample(250, false).frame).toBe('brow2');
    expect(player.sample(455, false).frame).toBe('smile');
    player.change('drag', 500, false);
    expect(player.sample(500, false).frame).toBe('lift1');
    player.change('land', 610, false);
    expect(player.sample(610, false).frame).toBe('lift2');
    expect(player.sample(702, false).frame).toBe('fall1');
    expect(player.sample(871, false).frame).toBe('bounce');
    expect(player.sample(980, false).done).toBe(true);
    player.change('worried', 980, false);
    expect(player.sample(980, false).frame).toBe('brow1');
    expect(player.sample(1180, false)).toEqual({ frame: 'low' });
    player.change('sleep', 1200, false);
    expect(player.sample(1200, false).frame).toBe('brow2');
    expect(player.sample(1400, false).frame).toBe('down1');
    expect(player.sample(1450, true)).toEqual({ frame: 'asleep' });
    expect(player.sample(1500, false)).toEqual({ frame: 'asleep' });
  });

  it('holds non-looping base poses and times out looping inserts in legacy packs', () => {
    const view = pack();
    delete view.transitions;
    view.animations.idle = { ...clip('a', 'b'), loop: false };
    view.animations.happy.loop = true;
    const player = new Motion(view);
    player.change('idle', 0, false);
    expect(player.sample(250, false)).toEqual({ frame: 'b' });
    player.change('happy', 500, false);
    expect(player.sample(10480, false).done).toBeFalsy();
    expect(player.sample(10500, false).done).toBe(true);
    expect(player.change('fidget', 11000, false)).toBe(false);
  });

  it('has a stable pose for every built-in state and no ongoing animation in reduced motion', () => {
    const player = new Motion(builtinLook);
    player.change('sleep', 0, true);
    expect(player.sample(0, true)).toEqual({ frame: 'sleep' });
    player.change('poke', 500, true);
    expect(player.sample(500, true).next).toBe(600);
    expect(player.sample(1100, true).done).toBe(true);
    expect(player.change('hover', 1200, true)).toBe(true);
    expect(player.sample(1200, true).frame).toBe('peek');
    expect(player.change('petting', 1300, true)).toBe(true);
    expect(player.sample(1300, true).frame).toBe('happy');
    expect(player.sample(1900, true).done).toBe(true);
  });

  it('maintains a 24 fps loop through timer overshoot and decodes across the seam', () => {
    const view = pack();
    const frames = Array.from({ length:24 }, (_, i) => 'frame' + i);
    view.animations.idle = { fps:24, frames };
    const player = new Motion(view);
    player.change('idle', 0, false);
    expect(player.sample(43, false).frame).toBe('frame1');
    expect(player.sample(970, false).ahead).toEqual(frames.slice(0,4));
    expect(player.sample(1015, false).frame).toBe('frame0');
    expect(player.sample(1045, false).frame).toBe('frame1');
    player.change('sleep', 1100, false);
    expect(player.sample(1450, false).ahead).toContain('asleep');
  });
});
