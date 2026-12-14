// Character-pack rules shared by the pet: which animation plays for a state. Pure, so it is unit-tested.
// Format and state table: docs/plans/2026-12-08-pet-character-pack.md.
import lines from './lines.json';

export type PetState = 'idle' | 'fidget' | 'sleep' | 'happy' | 'worried' | 'poke' | 'drag' | 'land' | 'hover' | 'petting';

export interface Animation { fps: number; frames: string[]; loop?: boolean }
/** A character pack as the host serves it (`pet_look`); null means the built-in placeholder. */
export interface Look {
  id: string; name: string; width: number; height: number;
  animations: Record<string, Animation>;
  transitions?: Record<string, Animation>;
  lines?: Partial<Record<LineEvent, string[]>>;
}

/** Moments the pet may say something about. A pack's `lines` replaces these words per event. */
export type LineEvent = 'greet' | 'chat' | 'night' | 'happy' | 'petting' | 'drag' | 'land' | 'wake' | 'sleep';
export const DEFAULT_LINES: Record<LineEvent, string[]> = lines;

/** Something to say for `event`: the pack's words if it has any, else the built-in ones; avoids repeating `last`. */
export function line(look: Look | null, event: LineEvent, last?: string | null, random: () => number = Math.random): string | null {
  const own = look?.lines?.[event];
  const list = own?.length ? own : DEFAULT_LINES[event];
  const choices = list.length > 1 && last ? list.filter(t => t !== last) : list;
  return choices.length ? choices[Math.min(choices.length - 1, Math.floor(random() * choices.length))] : null;
}

/** Idle chatter late at night is about bedtime. */
export const chatEvent = (hour: number): LineEvent => (hour >= 23 || hour < 5 ? 'night' : 'chat');

/** States that repeat until something changes them; the others play once. */
const LOOPING: ReadonlySet<PetState> = new Set(['idle', 'sleep', 'worried', 'drag']);
/** Missing looping states show idle instead; missing one-shots are skipped. */
const FALLBACK: Partial<Record<PetState, PetState>> = { sleep: 'idle', worried: 'idle', drag: 'idle' };

/** Animation names for a state: `idle`, `idle-2`, `idle-stretch`, … */
export function variants(look: Look, state: PetState): string[] {
  return Object.keys(look.animations).filter(name => name === state || name.startsWith(`${state}-`)).sort();
}

export interface Pick { name: string; animation: Animation; loop: boolean }

/** The animation to play for `state`, a random variant when there are several; null when nothing should play. */
export function pick(look: Look, state: PetState, random: () => number = Math.random): Pick | null {
  const names = variants(look, state);
  if (!names.length) {
    const fallback = FALLBACK[state];
    return fallback ? pick(look, fallback, random) : null;
  }
  const name = names[Math.min(names.length - 1, Math.floor(random() * names.length))];
  const animation = look.animations[name];
  return { name, animation, loop: animation.loop ?? LOOPING.has(state) };
}

/** A looping state keeps its variant for a few loops (switching poses every loop looks jumpy). */
const KEEP_VARIANT = 0.7;

/** After a loop ends: the same animation again, or now and then another variant of the state. */
export function nextLoop(look: Look, state: PetState, current: Pick, random: () => number = Math.random): Pick {
  return random() < KEEP_VARIANT ? current : pick(look, state, random) ?? current;
}

/** The state to show: dragging wins, then a one-shot in progress, then the mood. */
export function currentState(mood: 'idle' | 'happy' | 'sleepy' | 'worried', oneShot: PetState | null, dragging: boolean): PetState {
  if (dragging) return 'drag';
  if (oneShot) return oneShot;
  return mood === 'sleepy' ? 'sleep' : mood === 'worried' ? 'worried' : 'idle';
}
