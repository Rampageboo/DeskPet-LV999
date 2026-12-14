import { nextLoop, pick, variants, type Look, type PetState, type Pick } from './look.js';
import builtins from './builtin-motion.json';

export const builtinLook: Look = { id: '@', name: '内置桌宠', width: 150, height: 140, ...builtins };
export const temporary = (state: PetState) => ['fidget', 'happy', 'poke', 'land', 'hover', 'petting'].includes(state);

type Leg = { from: PetState; to: PetState; frames: string[]; first: number; start: number; duration: number };
interface Sample {
  frame: string;
  next?: number;
  done?: boolean;
  entering?: boolean;
  ahead?: string[];
}

function edge(look: Look, from: PetState, to: PetState): Leg | undefined {
  if (from === to) return;
  const direct = look.transitions?.[from + '>' + to];
  const clip = direct ?? look.transitions?.[to + '>' + from];
  if (!clip) return;
  const frames = direct ? clip.frames : clip.frames.toReversed();
  return { from, to, frames, first: 0, start: 0, duration: frames.length * 1000 / clip.fps };
}

function sampleLeg(leg: Leg, now: number) {
  const count = leg.frames.length - leg.first;
  const ticks = Math.max(1, Math.min(count, Math.ceil(leg.duration * .03)));
  const elapsed = Math.max(0, now - leg.start);
  const tick = Math.min(ticks - 1, Math.floor(elapsed * ticks / leg.duration));
  const index = leg.first + Math.floor(tick * count / ticks);
  return { index, next: (tick + 1) * leg.duration / ticks - elapsed };
}

function redirect(leg: Leg, state: PetState, now: number): Leg {
  const { index } = sampleLeg(leg, now);
  const count = leg.frames.length;
  const period = leg.duration / (count - leg.first);
  const reverse = leg.from !== leg.to && leg.to !== state && (leg.from === state ||
    (leg.from === 'idle' && !(leg.to === 'drag' && state === 'land')));
  const first = reverse ? count - 1 - index : index;
  const result = reverse ? { ...leg, frames: leg.frames.toReversed(), from: leg.to, to: leg.from } : leg;
  return { ...result, first, duration: Math.min(450, (count - first) * period) };
}

// Same timing and interruption policy as the layered Windows player. Only
// URLs/pose names are retained here, never decoded images or a pending action queue.
export class Motion {
  private state: PetState = 'idle';
  private current: Pick;
  private index = 0;
  private start = 0;
  private lead: Leg[] = [];

  constructor(readonly look: Look) {
    this.current = pick(look, 'idle')!;
  }

  private settle(): Leg | undefined {
    const { animation: { frames, fps }, loop } = this.current;
    const i = this.index;
    if (!i || i + 1 === frames.length || (!temporary(this.state) && !loop)) return;
    const part = i <= frames.length / 2 ? frames.slice(0, i + 1).reverse() : frames.slice(i);
    return { from: this.state, to: this.state, frames: part, first: 0, start: 0, duration: Math.min(140, part.length * 1000 / fps) };
  }

  change(state: PetState, now: number, still: boolean): boolean {
    const target = pick(this.look, state);
    if (!target) return false;
    const active = this.lead.find(leg => now < leg.start + leg.duration);
    this.lead = [];
    if (!still && Object.keys(this.look.transitions ?? {}).length) {
      const partial = active ? redirect(active, state, now) : this.settle();
      const from = partial?.to ?? this.state;
      if (partial) this.lead.push(partial);
      if (from !== state) {
        const direct = edge(this.look, from, state);
        const path = direct ? [direct] : [edge(this.look, from, 'idle'), edge(this.look, 'idle', state)];
        for (const leg of path) if (leg) this.lead.push(leg);
      }
      const total = this.lead.reduce((n, leg) => n + leg.duration, 0);
      const limit = state === 'drag' ? 220 : state === 'land' ? 260 : temporary(state) && state !== 'fidget' ? 500 : 8000;
      for (const leg of this.lead) {
        leg.start = now;
        if (total > limit) leg.duration *= limit / total;
        now += leg.duration;
      }
    }
    this.state = state;
    this.current = target;
    this.index = 0;
    this.start = now;
    return true;
  }

  sample(now: number, still: boolean): Sample {
    if (still && this.lead.length) { this.lead = []; this.start = now; }
    const leg = this.lead.find(item => now < item.start + item.duration);
    if (leg) {
      const { index, next } = sampleLeg(leg, now);
      const ahead = leg.frames.slice(index + 1, index + 5);
      if (ahead.length < 4) {
        const nextLeg = this.lead[this.lead.indexOf(leg) + 1];
        ahead.push(...(nextLeg?.frames ?? this.current.animation.frames).slice(0, 4 - ahead.length));
      }
      return { frame: leg.frames[index], next, entering: true, ahead };
    }
    this.lead = [];
    const oneShot = temporary(this.state);
    const frozen = still || this.state === 'sleep';
    const { animation: { fps, frames }, loop } = this.current;
    const elapsed = Math.max(0, now - this.start);
    const duration = frames.length * 1000 / fps;
    const end = frozen ? 600 : loop ? 10_000 : duration;
    if (oneShot && elapsed >= end) {
      this.index = 0;
      return { frame: frames.at(-1)!, done: true };
    }
    if (frozen || (frames.length === 1 && variants(this.look, this.state).length <= 1)) {
      this.index = 0;
      return { frame: frames[0], next: oneShot ? end - elapsed : undefined };
    }
    if (elapsed >= duration && !oneShot) {
      if (!loop) { this.index = frames.length - 1; return { frame: frames[this.index] }; }
      const following = nextLoop(this.look, this.state, this.current);
      // Carry timer overshoot across a loop instead of extending the last frame.
      this.start = following.name === this.current.name ? now - elapsed % duration : now;
      this.current = following;
      if (this.start <= now - duration) this.start = now;
      return this.sample(now, still);
    }
    const phase = elapsed % duration;
    const display = Math.min(fps, oneShot || this.state === 'drag' ? 30 : 24);
    const tick = Math.floor(phase * display / 1000);
    const index = this.index = Math.min(frames.length - 1, Math.floor(tick * fps / display));
    let last = index;
    while (last + 1 < frames.length && frames[last + 1] === frames[index]) last++;
    const until = Math.min(duration, Math.max((tick + 1) * 1000 / display, (last + 1) * 1000 / fps));
    const next = oneShot ? Math.min(until - phase, end - elapsed) : until - phase;
    const ahead = frames.slice(last + 1, last + 5);
    if (loop && ahead.length < 4) ahead.push(...frames.slice(0, 4 - ahead.length));
    return { frame: frames[index], next, ahead };
  }
}
