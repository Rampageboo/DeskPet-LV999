import type { BatteryDevice } from './rules.js';

export interface BatteryReading { devices?: BatteryDevice[]; error?: string; pending?: boolean; at?: number }
export interface BatteryTransport {
  listen: (receive: (reading: BatteryReading) => void) => Promise<() => void>;
  snapshot: () => Promise<BatteryReading>;
}

/** Subscribe before the snapshot so a slow snapshot cannot overwrite a newer event. */
export function watchBattery(transport: BatteryTransport, receive: (reading: BatteryReading) => void) {
  let alive = true;
  let revision = 0;
  let stop: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const fail = (error: unknown) => { if (alive) receive({ error: `无法读取设备电量：${String(error)}`, pending: false }); };
  const connect = () => {
    void transport.listen(reading => { if (alive) { revision++; receive(reading); } }).then(async off => {
      if (!alive) { off(); return; }
      stop = off;
      const before = revision;
      try {
        const snapshot = await transport.snapshot();
        if (alive && revision === before) receive(snapshot);
      } catch (error) { if (revision === before) fail(error); }
    }).catch(error => {
      fail(error);
      if (alive) retry = setTimeout(connect, 5000);
    });
  };
  connect();
  return () => { alive = false; if (retry) clearTimeout(retry); stop?.(); };
}

/** Preserve the last successful reading while a refresh runs or fails. */
export function mergeReading(previous: BatteryReading, next: BatteryReading): BatteryReading {
  return { ...next, devices: next.devices ?? previous.devices, at: next.at ?? previous.at };
}
