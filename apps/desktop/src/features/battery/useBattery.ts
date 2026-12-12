import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { mergeReading, watchBattery, type BatteryReading } from './feed.js';
export type { BatteryReading } from './feed.js';

const native = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
let reading: BatteryReading = native ? { pending: true } : { error: '仅在桌面应用中可用' };
const subscribers = new Set<() => void>();
let disconnect: (() => void) | undefined;
let refreshing: Promise<void> | undefined;

function receive(next: BatteryReading) {
  reading = mergeReading(reading, next);
  for (const notify of subscribers) notify();
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (native && !disconnect) disconnect = watchBattery({
    listen: handler => listen<BatteryReading>('battery://update', event => handler(event.payload)),
    snapshot: () => invoke<BatteryReading>('battery_snapshot'),
  }, receive);
  return () => {
    subscribers.delete(notify);
    if (!subscribers.size) { disconnect?.(); disconnect = undefined; }
  };
}

/** Requests are coalesced; pending lasts until the host finishes reading, not just until IPC returns. */
export function refreshBattery(): Promise<void> {
  if (!native || reading.pending || refreshing) return refreshing ?? Promise.resolve();
  receive({ ...reading, pending: true, error: undefined });
  refreshing = invoke<void>('battery_refresh').catch(error => {
    receive({ error: `无法刷新设备电量：${String(error)}`, pending: false });
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}

/** One subscription per webview, shared by the console, pet and refresh controls. */
export function useBattery(): BatteryReading {
  return useSyncExternalStore(subscribe, () => reading, () => reading);
}
