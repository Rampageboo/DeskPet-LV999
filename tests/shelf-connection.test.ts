import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectShelf } from '../apps/desktop/src/features/shelf/connection.js';
import type { ShelfEvent, ShelfState, ShelfStatus } from '../apps/desktop/src/features/shelf/api.js';

const snapshot = (name: string): ShelfState => ({
  device: { name, fingerprint: '', pairCode: '123456', pairCodeExpiresAt: '' },
  shelf: [], devices: [], clipboard: [], transfers: [], history: [],
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  return { promise: new Promise<T>(done => { resolve = done; }), resolve: (value: T) => resolve(value) };
};

function fixture() {
  let receive!: (event: ShelfEvent) => void;
  const unlisten = vi.fn();
  const bridge = {
    listen: vi.fn(async (callback: (event: ShelfEvent) => void): Promise<() => void> => { receive = callback; return unlisten; }),
    status: vi.fn(async (): Promise<ShelfStatus> => ({ state: 'ready' })),
    snapshot: vi.fn(async () => snapshot('initial')),
  };
  const receiver = { status: vi.fn(), state: vi.fn(), notice: vi.fn() };
  return { bridge, receiver, unlisten, emit: (event: ShelfEvent) => receive(event), connect: () => connectShelf(bridge, receiver) };
}

describe('LocalShelf connection recovery', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('leaves an on-demand shelf asleep until the host reports an activation', async () => {
    const f=fixture();
    f.bridge.status.mockResolvedValue({ state:'idle' });
    const stop=f.connect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.bridge.status).toHaveBeenCalledTimes(1);
    expect(f.bridge.snapshot).not.toHaveBeenCalled();
    f.emit({event:'ready',state:snapshot('drop')});
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('drop'));
    expect(f.receiver.status).toHaveBeenLastCalledWith({state:'ready'});
    stop();
  });

  it('subscribes before asking for the initial snapshot and polls startup until ready', async () => {
    const f = fixture();
    const subscription = deferred<() => void>();
    f.bridge.listen.mockReturnValueOnce(subscription.promise);
    f.bridge.status.mockResolvedValueOnce({ state: 'starting' });
    const stop = f.connect();
    expect(f.bridge.status).not.toHaveBeenCalled();
    subscription.resolve(f.unlisten);
    await vi.advanceTimersByTimeAsync(0);
    expect(f.receiver.status).toHaveBeenLastCalledWith({ state: 'starting' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('initial'));
    stop();
  });

  it('keeps a newer pushed state when an older snapshot finishes later', async () => {
    const f = fixture();
    const oldSnapshot = deferred<ShelfState>();
    f.bridge.snapshot.mockReturnValueOnce(oldSnapshot.promise);
    const stop = f.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.emit({ event: 'state', state: snapshot('newer') });
    oldSnapshot.resolve(snapshot('older'));
    await vi.advanceTimersByTimeAsync(0);
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('newer'));
    stop();
  });

  it('does not let an earlier status request erase a fatal event', async () => {
    const f = fixture();
    const status = deferred<ShelfStatus>();
    f.bridge.status.mockReturnValueOnce(status.promise);
    const stop = f.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.emit({ event: 'fatal', code: 'already_running', message: 'busy' });
    status.resolve({ state: 'ready' });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.receiver.status).toHaveBeenLastCalledWith({ state: 'failed', code: 'already_running', message: 'busy' });
    expect(f.bridge.snapshot).not.toHaveBeenCalled();
    stop();
  });

  it('clears disconnected state and recovers after a failed status request', async () => {
    const f = fixture();
    const stop = f.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.bridge.status.mockRejectedValueOnce(new Error('bridge unavailable'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.receiver.state).toHaveBeenLastCalledWith(null);
    expect(f.receiver.status).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'failed' }));
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('initial'));
    f.emit({ event: 'stopped', status: { state: 'stopped' } });
    expect(f.receiver.state).toHaveBeenLastCalledWith(null);
    expect(f.receiver.status).toHaveBeenLastCalledWith({ state: 'stopped' });
    stop();
  });

  it('refreshes idle snapshots so missed events and expiring pair codes recover', async () => {
    const f = fixture();
    const stop = f.connect();
    await vi.advanceTimersByTimeAsync(0);
    f.bridge.snapshot.mockResolvedValueOnce(snapshot('updated while idle'));
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('updated while idle'));
    stop();
  });

  it('retries a rejected event subscription and preserves error notices', async () => {
    const f = fixture();
    f.bridge.listen.mockRejectedValueOnce(new Error('not ready'));
    const stop = f.connect();
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.bridge.listen).toHaveBeenCalledTimes(2);
    expect(f.receiver.state).toHaveBeenLastCalledWith(snapshot('initial'));
    f.emit({ event: 'notice', message: '无法共享', error: true });
    expect(f.receiver.notice).toHaveBeenCalledWith('无法共享', true);
    stop();
    f.emit({ event: 'notice', message: 'late' });
    expect(f.receiver.notice).toHaveBeenCalledTimes(1);
  });

  it('removes a late subscription after unmount without fetching or updating state', async () => {
    const f = fixture();
    const subscription = deferred<() => void>();
    f.bridge.listen.mockReturnValueOnce(subscription.promise);
    const stop = f.connect();
    stop(); subscription.resolve(f.unlisten);
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.unlisten).toHaveBeenCalledOnce();
    expect(f.bridge.status).not.toHaveBeenCalled();
    expect(f.receiver.state).not.toHaveBeenCalled();
  });
});
