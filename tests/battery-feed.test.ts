import { describe, expect, it, vi } from 'vitest';
import { mergeReading, watchBattery, type BatteryReading } from '../apps/desktop/src/features/battery/feed.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

describe('battery event lifecycle', () => {
  it('subscribes before reading and ignores snapshots overtaken by events', async () => {
    const snapshot = deferred<BatteryReading>();
    let event!: (reading: BatteryReading) => void;
    const receive = vi.fn();
    const off = vi.fn();
    const stop = watchBattery({ listen: async handler => { event = handler; return off; }, snapshot: () => snapshot.promise }, receive);
    await flush();
    event({ devices: [], at: 20 });
    snapshot.resolve({ devices: [], at: 10 });
    await flush();
    expect(receive).toHaveBeenCalledExactlyOnceWith({ devices: [], at: 20 });
    stop();
    event({ at: 30 });
    expect(receive).toHaveBeenCalledTimes(1);
    expect(off).toHaveBeenCalledTimes(1);
  });

  it('cleans up a listener that resolves after unmount without fetching a snapshot', async () => {
    const listener = deferred<() => void>();
    const off = vi.fn();
    const snapshot = vi.fn(async () => ({ devices: [] }));
    const receive = vi.fn();
    const stop = watchBattery({ listen: () => listener.promise, snapshot }, receive);
    stop();
    listener.resolve(off);
    await flush();
    expect(off).toHaveBeenCalledTimes(1);
    expect(snapshot).not.toHaveBeenCalled();
    expect(receive).not.toHaveBeenCalled();
  });

  it('reports listener/snapshot failures instead of leaving loading unresolved', async () => {
    for (const listenerFails of [false, true]) {
      const receive = vi.fn();
      const stop = watchBattery({
        listen: () => listenerFails ? Promise.reject('listener unavailable') : Promise.resolve(() => undefined),
        snapshot: () => Promise.reject('snapshot unavailable'),
      }, receive);
      await flush();
      expect(receive).toHaveBeenCalledWith({ pending: false, error: expect.stringContaining('unavailable') });
      stop();
    }
  });

  it('keeps the last successful data during refresh and failures, and clears errors on recovery', () => {
    const last = { devices: [], at: 10 };
    expect(mergeReading(last, { pending: true })).toEqual({ ...last, pending: true });
    const failed = mergeReading(last, { pending: false, error: 'offline' });
    expect(failed).toEqual({ ...last, pending: false, error: 'offline' });
    expect(mergeReading(failed, { devices: [], at: 20, pending: false })).toEqual({ devices: [], at: 20, pending: false });
  });

  it('reconnects after a listener failure and cancels retries on unmount', async () => {
    vi.useFakeTimers();
    try {
      const off = vi.fn();
      const listen = vi.fn().mockRejectedValueOnce('offline').mockResolvedValue(off);
      const receive = vi.fn();
      const stop = watchBattery({ listen, snapshot: async () => ({ devices: [], at: 20 }) }, receive);
      await flush();
      await vi.advanceTimersByTimeAsync(5000);
      expect(listen).toHaveBeenCalledTimes(2);
      expect(receive).toHaveBeenLastCalledWith({ devices: [], at: 20 });
      stop();
      expect(off).toHaveBeenCalledTimes(1);
      const failedListen = vi.fn().mockRejectedValue('offline');
      const cancel = watchBattery({ listen: failedListen, snapshot: async () => ({}) }, vi.fn());
      await flush();
      cancel();
      await vi.advanceTimersByTimeAsync(10000);
      expect(failedListen).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});
