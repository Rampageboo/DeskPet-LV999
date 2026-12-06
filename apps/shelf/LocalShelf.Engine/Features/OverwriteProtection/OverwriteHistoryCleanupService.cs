namespace LocalShelf.Features.OverwriteProtection;

public sealed class OverwriteHistoryCleanupService : IAsyncDisposable
{
    private readonly Func<CancellationToken, Task> _cleanup;
    private readonly CancellationTokenSource _shutdown = new();
    private Task? _worker;

    public OverwriteHistoryCleanupService(Func<CancellationToken, Task> cleanup)
    {
        _cleanup = cleanup;
    }

    public void Start()
    {
        _worker ??= RunAsync(_shutdown.Token);
    }

    private async Task RunAsync(CancellationToken cancellationToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(10));
        try
        {
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                try
                {
                    await _cleanup(cancellationToken);
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
                {
                    break;
                }
                catch
                {
                    // A transient locked backup is retried on the next tick.
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
        }
    }

    public async ValueTask DisposeAsync()
    {
        _shutdown.Cancel();
        if (_worker is not null)
        {
            await _worker;
        }

        _shutdown.Dispose();
    }
}
