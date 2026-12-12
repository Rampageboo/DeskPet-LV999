import type { ShelfEvent, ShelfState, ShelfStatus } from './api.js';

interface Bridge {
  listen: (callback: (event: ShelfEvent) => void) => Promise<() => void>;
  status: () => Promise<ShelfStatus>;
  snapshot: () => Promise<ShelfState>;
}
interface Receiver {
  status: (status: ShelfStatus) => void;
  state: (state: ShelfState | null) => void;
  notice: (message: string, error: boolean) => void;
}

/** Subscribe before reading. A pushed state always wins over an older pending snapshot/status request. */
export function connectShelf(bridge: Bridge, receiver: Receiver): () => void {
  let alive = true;
  let revision = 0;
  let stop: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const receive = (event: ShelfEvent) => {
    if (!alive) return;
    if (event.event === 'notice') { receiver.notice(event.message, !!event.error); return; }
    revision++;
    if (event.event === 'ready' || event.event === 'state') {
      receiver.state(event.state);
      receiver.status({ state: 'ready' });
    } else if (event.event === 'fatal' || event.event === 'stopped') {
      receiver.state(null);
      receiver.status(event.event === 'fatal' ? { state: 'failed', code: event.code, message: event.message } : event.status);
    }
  };

  const check = async () => {
    let delay = 5000;
    const requestedAt = revision;
    try {
      const status = await bridge.status();
      if (!alive || requestedAt !== revision) return;
      // The first drop or explicit visit wakes an on-demand shelf.
      delay = status.state === 'idle' ? 0 : status.state === 'starting' ? 1000 : 10000;
      receiver.status(status);
      if (status.state !== 'ready') {
        receiver.state(null);
      } else {
        // Also refresh while idle: pairing codes rotate on snapshot reads, and a missed event must heal.
        const snapshot = await bridge.snapshot();
        if (!alive || requestedAt !== revision) return;
        receiver.state(snapshot);
      }
    } catch {
      if (alive && requestedAt === revision) {
        receiver.state(null);
        receiver.status({ state: 'failed', message: '暂时无法连接 LocalShelf，正在自动重试…' });
      }
    } finally {
      if (alive && delay) retry = setTimeout(() => void check(), delay);
    }
  };

  const subscribe = async () => {
    try {
      const unlisten = await bridge.listen(receive);
      if (!alive) { unlisten(); return; }
      stop = unlisten;
      void check();
    } catch {
      if (!alive) return;
      receiver.status({ state: 'failed', message: '暂时无法接收 LocalShelf 更新，正在自动重连…' });
      retry = setTimeout(() => void subscribe(), 5000);
    }
  };
  void subscribe();
  return () => { alive = false; clearTimeout(retry); stop?.(); };
}
