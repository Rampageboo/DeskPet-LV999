import { useEffect, useRef, useState } from 'react';
import type { Look, PetState } from './look.js';
import { Creature, type Mood } from './Creature.js';
import { builtinLook, Motion } from './motion.js';
import builtin from './builtin-motion.json';

const poses: Record<string, { image?: string; mood?: string; lift?: number }> = builtin.poses;

/** The grid never mounts a player. Only a visible desktop or open detail view owns one. */
export function Sprite({ look, pet = '', state, replay = 0, still, visible, onDone, onFailure, onArrive }: {
  look: Look; pet?: string; state: PetState; replay?: number; still: boolean; visible: boolean;
  onDone: () => void; onFailure: () => void; onArrive?: () => void;
}) {
  const [pose, setPose] = useState('idle');
  const slot = useRef<HTMLDivElement>(null);
  const player = useRef<Motion | null>(null);
  const cb = useRef({ onDone, onFailure, onArrive });
  cb.current = { onDone, onFailure, onArrive };
  const local = look !== builtinLook;

  useEffect(() => {
    if (!visible) { player.current = null; return; }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (player.current?.look !== look) player.current = new Motion(look);
    const motion = player.current;
    let timer: number | undefined;
    let alive = true, arrived = false, requested = '';
    const buffer = new Map<string, HTMLImageElement>();
    const preload = (src: string) => {
      let image = buffer.get(src);
      if (!image) {
        image = new Image();
        image.className = 'sprite';
        image.alt = look.name;
        image.draggable = false;
        image.src = src;
        buffer.set(src, image);
      }
      return image;
    };
    const draw = (src: string, ahead: string[]) => {
      // Swap in the already loaded node. Keep the previous frame during I/O,
      // including token-protected no-store preview URLs.
      requested = src;
      for (const key of buffer.keys()) if (key !== src && !ahead.includes(key)) buffer.delete(key);
      const image = preload(src);
      const show = () => {
        if (!alive || requested !== src || !slot.current) return;
        if (!image.naturalWidth) { cb.current.onFailure(); return; }
        if (slot.current.firstChild !== image) slot.current.replaceChildren(image);
      };
      if (image.complete) show();
      else { image.onload = show; image.onerror = show; }
      for (const url of ahead) {
        if (buffer.has(url)) continue;
        // Decode before the swap, including the start of the next loop.
        // A speculative failure is retried/handled only if the frame is used.
        void preload(url).decode().catch(() => {});
      }
    };
    const step = () => {
      const now = performance.now();
      const sample = motion.sample(now, still || media.matches);
      if (sample.done) { cb.current.onDone(); return; }
      if (local) draw(sample.frame, sample.ahead ?? []);
      else setPose(sample.frame);
      if (!sample.entering && !arrived) { arrived = true; cb.current.onArrive?.(); }
      if (sample.next !== undefined) timer = window.setTimeout(step, Math.max(1, Math.ceil(now + sample.next - performance.now())));
    };
    const restart = () => {
      window.clearTimeout(timer);
      if (motion.change(state, performance.now(), still || media.matches)) step();
      else cb.current.onDone();
    };
    restart();
    media.addEventListener('change', restart);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      buffer.clear();
      media.removeEventListener('change', restart);
    };
  }, [look, state, still, visible, replay, local]);

  if (!visible) return null;
  if (local) return <div ref={slot} style={{ display: 'contents' }}/>;
  const image = poses[pose].image ?? pose;
  const lift = poses[pose].lift ?? 0;
  return <div style={{ height: '100%', transform: lift ? 'translateY(-' + (100 * lift / look.height) + '%)' : undefined }}>
    <Creature pet={pet} mood={poses[image].mood as Mood} pose={image} still={still || pose !== 'idle' || state !== 'idle'}/>
  </div>;
}
