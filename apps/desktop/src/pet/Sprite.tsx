import { useEffect, useRef, useState } from 'react';
import { nextLoop, pick, variants, type Look, type PetState } from './look.js';

/** Keep a short look-ahead buffer instead of decoding every animation in a pack at startup. */
export function Sprite({ look, state, still, visible, onDone, onFailure }: {
  look: Look; state: PetState; still: boolean; visible: boolean; onDone: () => void; onFailure: () => void;
}) {
  const [frame, setFrame] = useState<string | null>(null);
  const done = useRef(onDone);
  done.current = onDone;
  const failed = useRef(onFailure);
  failed.current = onFailure;

  useEffect(() => {
    if (!visible) return;
    let current = pick(look, state);
    if (!current) { done.current(); return; }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    let index = 0;
    let timer: number | undefined;
    const buffer = new Map<string, HTMLImageElement>();
    const step = () => {
      if (!current) return;
      const { frames, fps } = current.animation;
      setFrame(frames[index]);
      if (still || media.matches || state === 'sleep') {
        buffer.clear();
        if (!current.loop) timer = window.setTimeout(() => done.current(), 600);
        return;
      }
      // A single looping image (including a self-animated GIF) doesn't need
      // a JS timer unless the pack supplies alternatives for this state.
      if (current.loop && frames.length === 1 && variants(look, state).length <= 1) return;
      const ahead = frames.slice(index, index + 5);
      for (const src of buffer.keys()) if (!ahead.includes(src)) buffer.delete(src);
      for (const src of ahead) {
        if (buffer.has(src)) continue;
        const image = new Image();
        image.src = src;
        buffer.set(src, image);
      }
      index += 1;
      if (index >= frames.length) {
        if (!current.loop) { timer = window.setTimeout(() => done.current(), 1000 / fps); return; }
        index = 0;
        current = nextLoop(look, state, current);
      }
      timer = window.setTimeout(step, 1000 / fps);
    };
    const restart = () => { window.clearTimeout(timer); index = 0; step(); };
    step();
    media.addEventListener('change', restart);
    return () => { window.clearTimeout(timer); media.removeEventListener('change', restart); };
  }, [look, state, still, visible]);

  return visible && frame ? <img className="sprite" src={frame} alt={look.name} draggable={false} onError={() => failed.current()} /> : null;
}
