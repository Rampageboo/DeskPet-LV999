import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { shelfSnapshot, shelfStatus, type ShelfEvent, type ShelfState, type ShelfStatus } from './api.js';
import { connectShelf } from './connection.js';

const native = '__TAURI_INTERNALS__' in window;

/** Live LocalShelf state: an initial snapshot, then pushed updates from the host. */
export function useShelf(onNotice?: (message: string, error: boolean) => void, activate = false) {
  const [status, setStatus] = useState<ShelfStatus>(native ? { state: 'starting' } : { state: 'failed', message: '仅在桌面应用中可用' });
  const [state, setState] = useState<ShelfState | null>(null);
  const notice = useRef(onNotice);
  notice.current = onNotice;
  useEffect(() => {
    if (!native) return;
    return connectShelf({
      listen: callback => listen<ShelfEvent>('shelf://event', ({ payload }) => callback(payload)),
      status: () => shelfStatus(activate),
      snapshot: shelfSnapshot,
    }, { status: setStatus, state: setState, notice: (message, error) => notice.current?.(message, error) });
  }, [activate]);
  return { status, state };
}
