import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { BatteryDevice } from './rules.js';

/** The host polls once a minute for every window; this mirrors its latest reading. */
export interface BatteryReading { devices?: BatteryDevice[]; error?: string; pending?: boolean; at?: number }

const native = '__TAURI_INTERNALS__' in window;

export const refreshBattery = () => native ? invoke('battery_refresh') : Promise.resolve();

export function useBattery(): BatteryReading {
  const [reading, setReading] = useState<BatteryReading>(native ? { pending: true } : { error: '仅在桌面应用中可用' });
  useEffect(() => {
    if (!native) return;
    let alive = true;
    const unlisten = listen<BatteryReading>('battery://update', event => setReading(event.payload));
    void invoke<BatteryReading>('battery_snapshot').then(value => { if (alive && !value.pending) setReading(value); });
    return () => { alive = false; void unlisten.then(stop => stop()); };
  }, []);
  return reading;
}
