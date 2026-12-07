using System.Collections.ObjectModel;
using LocalShelf.Models;

namespace LocalShelf.Features.ClipboardShelf;

public sealed class ClipboardShelfCoordinator : IAsyncDisposable
{
    private readonly Func<Func<Task>, Task> _dispatch;
    private readonly Action _changed;
    private readonly CancellationTokenSource _shutdown = new();
    private Task? _cleanupWorker;

    public ClipboardShelfCoordinator(
        string localShelfRoot,
        Func<Func<Task>, Task> dispatch,
        Action changed)
    {
        Service = new ClipboardShelfService(
            new ClipboardShelfStore(localShelfRoot));
        _dispatch = dispatch;
        _changed = changed;
    }

    public ClipboardShelfService Service { get; }

    public ObservableCollection<ClipboardShelfItem> Items => Service.Items;

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        await Service.InitializeAsync(cancellationToken);
        _cleanupWorker = CleanupLoopAsync(_shutdown.Token);
    }

    public async Task ShareTextAsync(
        string text,
        ShelfRetentionPeriod retention,
        CancellationToken cancellationToken = default)
    {
        await Service.PublishTextAsync(text, retention, cancellationToken);
        _changed();
    }

    public async Task ShareImageAsync(
        string pngPath,
        ShelfRetentionPeriod retention,
        CancellationToken cancellationToken = default)
    {
        await Service.PublishImageAsync(pngPath, retention, cancellationToken);
        _changed();
    }

    private async Task CleanupLoopAsync(CancellationToken cancellationToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(10));
        try
        {
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                try
                {
                    IReadOnlyList<ClipboardShelfItem> expired = [];
                    await _dispatch(async () =>
                    {
                        expired = await Service.RemoveExpiredAsync(
                            DateTimeOffset.UtcNow,
                            cancellationToken);
                    });
                    if (expired.Count > 0)
                    {
                        _changed();
                    }
                }
                catch (OperationCanceledException) when (
                    cancellationToken.IsCancellationRequested)
                {
                    break;
                }
                catch
                {
                    // Retried on the next cleanup tick.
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
        if (_cleanupWorker is not null)
        {
            await _cleanupWorker;
        }

        _shutdown.Dispose();
    }
}
