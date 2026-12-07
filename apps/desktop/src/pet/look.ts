// Character-pack rules shared by the pet: which animation plays for a state. Pure, so it is unit-tested.
// Format and state table: docs/plans/2026-12-08-pet-character-pack.md.

export type PetState = 'idle' | 'fidget' | 'sleep' | 'happy' | 'worried' | 'poke' | 'drag' | 'land';

export interface Animation { fps: number; frames: string[]; loop?: boolean }
/** A character pack as the host serves it (`pet_look`); null means the built-in placeholder. */
export interface Look { id: string; name: string; width: number; height: number; animations: Record<string, Animation> }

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

/** The state to show: dragging wins, then a one-shot in progress, then the mood. */
export function currentState(mood: 'idle' | 'happy' | 'sleepy' | 'worried', oneShot: PetState | null, dragging: boolean): PetState {
  if (dragging) return 'drag';
  if (oneShot) return oneShot;
  return mood === 'sleepy' ? 'sleep' : mood === 'worried' ? 'worried' : 'idle';
}
