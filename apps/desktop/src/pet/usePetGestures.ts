import { useCallback, useEffect, useRef, useState, type PointerEvent } from 'react';
import { Strokes } from './gestures.js';
import type { Reaction } from './Reaction.js';
import timing from './interaction.json';

/** Only crossings and recognized gestures affect React. Pointer samples
 * never refresh the battery, move the window or reset the sleep timer. */
export function usePetGestures(enabled: boolean, size: number, onReact: (event: Reaction) => boolean) {
  const react = useRef(onReact);
  react.current = onReact;
  const strokes = useRef<Strokes | null>(null);
  const timers = useRef<number[]>([]);
  const sequence = useRef(0);
  const [peek, setPeek] = useState(false);
  const [mark, setMark] = useState<{ kind: Reaction; id: number }>();
  const clear = useCallback(() => {
    timers.current.forEach(id => window.clearTimeout(id));
    timers.current = [];
    strokes.current?.reset();
  }, []);
  const leave = useCallback(() => {
    clear();
    setPeek(false);
    setMark(m => m?.kind === 'hover' ? undefined : m);
  }, [clear]);
  useEffect(() => {
    if (!enabled) { leave(); setMark(undefined); }
    return clear;
  }, [enabled, leave, clear]);
  useEffect(() => {
    if (!mark) return;
    const id = window.setTimeout(() => setMark(undefined), timing.markMs);
    return () => window.clearTimeout(id);
  }, [mark]);

  function respond(kind: Reaction) {
    if (kind !== 'hover') leave();
    if (react.current(kind)) setMark({ kind, id: ++sequence.current });
  }
  function move(e: PointerEvent) {
    if (!enabled || e.buttons || !e.isPrimary || e.pointerType === 'touch') return;
    strokes.current ??= new Strokes();
    if (strokes.current.move(e.clientX, e.clientY, size, performance.now())) respond('petting');
  }
  function enter(e: PointerEvent) {
    if (!enabled || e.buttons || !e.isPrimary || e.pointerType === 'touch') return;
    leave();
    move(e);
    timers.current = [
      window.setTimeout(() => respond('hover'), timing.hoverMs),
      window.setTimeout(() => setPeek(true), timing.batteryDelayMs),
      window.setTimeout(() => setPeek(false), timing.batteryDelayMs + timing.batteryShowMs),
    ];
  }
  return { enter, move, leave, respond, mark, peek };
}
