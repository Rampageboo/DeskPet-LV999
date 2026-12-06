using System.Collections.Concurrent;

namespace LocalShelf.Services;

/// <summary>
/// One thread that owns all engine state, replacing the WPF UI thread the engine was written against.
/// Network callbacks and host commands marshal onto it, so observable collections are never mutated concurrently.
/// Awaits inside queued work resume on the same thread through this synchronization context.
/// </summary>
public sealed class EngineDispatcher : SynchronizationContext, IDisposable
{
    private readonly BlockingCollection<(SendOrPostCallback Callback, object? State)> _queue = new();
    private readonly Thread _thread;

    public EngineDispatcher()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = "LocalShelf engine" };
        _thread.Start();
    }

    public bool CheckAccess() => Thread.CurrentThread == _thread;

    public override void Post(SendOrPostCallback callback, object? state)
    {
        if (!_queue.IsAddingCompleted)
        {
            _queue.Add((callback, state));
        }
    }

    public override void Send(SendOrPostCallback callback, object? state) =>
        throw new NotSupportedException("Use InvokeAsync; synchronous sends could deadlock the engine thread.");

    public override SynchronizationContext CreateCopy() => this;

    public Task InvokeAsync(Action action) => InvokeAsync(() => { action(); return Task.CompletedTask; });

    public Task InvokeAsync(Func<Task> action) => InvokeAsync(async () => { await action(); return true; });

    public Task<T> InvokeAsync<T>(Func<Task<T>> action)
    {
        if (CheckAccess())
        {
            return action();
        }

        var completion = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        Post(async _ =>
        {
            try
            {
                completion.SetResult(await action());
            }
            catch (Exception exception)
            {
                completion.SetException(exception);
            }
        }, null);
        return completion.Task;
    }

    private void Run()
    {
        SetSynchronizationContext(this);
        foreach (var (callback, state) in _queue.GetConsumingEnumerable())
        {
            callback(state);
        }
    }

    public void Dispose() => _queue.CompleteAdding();
}
