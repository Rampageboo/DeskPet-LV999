import { useEffect, useRef, useState } from 'react';
import { pick, type Look, type PetState } from './look.js';

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Plays the pack's animation for `state`. One-shots call `onDone` when they finish (or at once if the pack lacks them). */
export function Sprite({ look, state, onDone }: { look: Look; state: PetState; onDone: () => void }) {
  const [frame, setFrame] = useState<string | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  // Keep every frame decoded so switching animations never flashes.
  useEffect(() => {
    const images = Object.values(look.animations).flatMap(a => a.frames).map(src => { const image = new Image(); image.src = src; return image; });
    return () => { images.length = 0; };
  }, [look]);

  useEffect(() => {
    let current = pick(look, state);
    if (!current) { done.current(); return; }
    const still = reducedMotion();
    let index = 0;
    let timer: number | undefined;
    const step = () => {
      if (!current) return;
      setFrame(current.animation.frames[index]);
      if (still) { if (!current.loop) timer = window.setTimeout(() => done.current(), 600); return; }
      index += 1;
      if (index >= current.animation.frames.length) {
        if (!current.loop) { timer = window.setTimeout(() => done.current(), 1000 / current.animation.fps); return; }
        // Each loop may switch to another variant of the same state.
        index = 0;
        current = pick(look, state) ?? current;
      }
      timer = window.setTimeout(step, 1000 / current.animation.fps);
    };
    step();
    return () => window.clearTimeout(timer);
  }, [look, state]);

  return frame ? <img className="sprite" src={frame} alt={look.name} draggable={false} /> : null;
}
