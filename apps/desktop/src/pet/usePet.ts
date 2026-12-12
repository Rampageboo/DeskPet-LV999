import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

const native = '__TAURI_INTERNALS__' in window;

export const defaults = { scale: 100, sleep: 5, badge: true, chat: true, still: false, compatibility: false, retention: '15m', shelfOnDemand: false };
export interface PetStatus {
  visible: boolean;
  lightweight: boolean;
  strip: boolean;
  options: typeof defaults;
  look: { id: string; name: string; frame: string | null; width: number; height: number };
}
type Setting = keyof typeof defaults | 'strip' | 'visible' | 'look' | 'reset' | 'folder';

/** The host owns preferences and broadcasts tray and console changes to both windows. */
export function usePet() {
  const [status, setStatus] = useState<PetStatus | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (!native) return;
    let alive = true, revision = 0;
    const read = () => {
      const id = ++revision;
      void invoke<PetStatus>('pet_status').then(value => {
        if (alive && id === revision) { setStatus(value); setError(''); }
      }).catch(e => { if (alive && id === revision) setError(String(e)); });
    };
    // A show/hide command can return while Windows still reports the previous visibility.
    // Read back on the next IPC turn and when the previously hidden console regains focus.
    const off = listen('pet://status', read);
    void off.then(read).catch(e => { if (alive) setError(String(e)); });
    window.addEventListener('focus', read);
    return () => {
      alive = false;
      window.removeEventListener('focus', read);
      void off.then(stop => stop()).catch(() => {});
    };
  }, []);
  const change = useCallback(async (action: Setting, value: boolean | string | number | null = null) => {
    if (!native || running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await invoke('pet_control', { action, value });
      setStatus(await invoke<PetStatus>('pet_status'));
    }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); running.current = false; }
  }, []);
  return { status, error, busy, change, native };
}
