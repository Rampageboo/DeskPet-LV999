import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { shelfSnapshot, shelfStatus, type ShelfEvent, type ShelfState, type ShelfStatus } from './api.js';

const native = '__TAURI_INTERNALS__' in window;

/** Live LocalShelf state: an initial snapshot, then pushed updates from the host. */
export function useShelf(onNotice?: (message: string, error: boolean) => void) {
  const [status, setStatus] = useState<ShelfStatus>(native ? { state: 'starting' } : { state: 'failed', message: '仅在桌面应用中可用' });
  const [state, setState] = useState<ShelfState | null>(null);
  const notice = useRef(onNotice);
  notice.current = onNotice;
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const unlisten = listen<ShelfEvent>('shelf://event', ({ payload }) => {
      switch (payload.event) {
        case 'ready': case 'state': setState(payload.state); setStatus({ state: 'ready' }); break;
        case 'notice': notice.current?.(payload.message, !!payload.error); break;
        case 'fatal': setStatus({ state: 'failed', code: payload.code, message: payload.message }); break;
        case 'stopped': setStatus(payload.status); break;
      }
    });
    // The ready event can fire before this window subscribes; ask until the engine has settled either way.
    let retry: number | undefined;
    const check = () => void shelfStatus().then(value => {
      if (!alive) return;
      setStatus(current => (current.state === 'ready' && value.state === 'ready' ? current : value));
      if (value.state === 'ready') void shelfSnapshot().then(snapshot => { if (alive) setState(snapshot); }).catch(() => {});
      else if (value.state === 'starting') retry = window.setTimeout(check, 1000);
    });
    check();
    return () => { alive = false; window.clearTimeout(retry); void unlisten.then(stop => stop()); };
  }, []);
  return { status, state };
}
