namespace LocalShelf.Features.ShelfRetention;

public sealed class ShelfExpirationService : IAsyncDisposable
{
    private readonly Func<CancellationToken, Task> _cleanup;
    private readonly TimeSpan _checkInterval;
    private readonly CancellationTokenSource _shutdown = new();
    private Task? _worker;

    public ShelfExpirationService(
        Func<CancellationToken, Task> cleanup,
        TimeSpan? checkInterval = null)
    {
        _cleanup = cleanup;
        _checkInterval = checkInterval ?? TimeSpan.FromSeconds(10);
    }

    public void Start()
    {
        if (_worker is not null)
        {
            throw new InvalidOperationException("Shelf expiration service is already running.");
        }

        _worker = RunAsync(_shutdown.Token);
    }

    private async Task RunAsync(CancellationToken cancellationToken)
    {
        using var timer = new PeriodicTimer(_checkInterval);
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
                    // A transient locked file is retried on the next tick.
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
