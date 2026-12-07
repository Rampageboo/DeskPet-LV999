using System.Collections.ObjectModel;

namespace LocalShelf.Features.OverwriteProtection;

public sealed class OverwriteProtectionCoordinator : IAsyncDisposable
{
    private readonly OverwriteProtectionService _service;
    private readonly Func<Func<Task>, Task> _dispatch;
    private readonly Action _historyChanged;
    private OverwriteHistoryCleanupService? _cleanup;

    public OverwriteProtectionCoordinator(
        string localShelfRoot,
        Func<Func<Task>, Task> dispatch,
        Action historyChanged)
    {
        _service = new OverwriteProtectionService(
            new OverwriteHistoryStore(localShelfRoot));
        _dispatch = dispatch;
        _historyChanged = historyChanged;
    }

    public ObservableCollection<ProtectedFileBackup> History => _service.History;

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        await _service.InitializeAsync(cancellationToken);
        _cleanup = new OverwriteHistoryCleanupService(CleanupAsync);
        _cleanup.Start();
    }

    public Task<DestinationConflict> AnalyzeAsync(
        string destinationPath,
        string incomingSha256,
        CancellationToken cancellationToken = default) =>
        _service.AnalyzeAsync(destinationPath, incomingSha256, cancellationToken);

    public Task<ProtectedCommitResult> CommitAsync(
        string verifiedTemporaryPath,
        string destinationPath,
        string incomingSha256,
        bool overwriteApproved,
        string? approvedExistingSha256 = null,
        CancellationToken cancellationToken = default) =>
        _service.CommitVerifiedDownloadAsync(
            verifiedTemporaryPath,
            destinationPath,
            incomingSha256,
            overwriteApproved,
            approvedExistingSha256,
            cancellationToken);

    public async Task RestoreAsync(
        string backupId,
        CancellationToken cancellationToken = default)
    {
        await _service.RestoreAsync(backupId, cancellationToken);
        _historyChanged();
    }

    public async Task DeleteAsync(
        string backupId,
        CancellationToken cancellationToken = default)
    {
        await _service.DeleteBackupAsync(backupId, cancellationToken);
        _historyChanged();
    }

    public static string GetAvailableCopyPath(string destinationPath)
    {
        if (!File.Exists(destinationPath))
        {
            return destinationPath;
        }

        var directory = Path.GetDirectoryName(destinationPath) ?? "";
        var name = Path.GetFileNameWithoutExtension(destinationPath);
        var extension = Path.GetExtension(destinationPath);
        for (var suffix = 1; suffix < int.MaxValue; suffix++)
        {
            var candidate = Path.Combine(directory, $"{name} ({suffix}){extension}");
            if (!File.Exists(candidate))
            {
                return candidate;
            }
        }

        throw new IOException("No available file name could be created.");
    }

    private async Task CleanupAsync(CancellationToken cancellationToken)
    {
        IReadOnlyList<ProtectedFileBackup> expired = [];
        await _dispatch(async () =>
        {
            expired = await _service.RemoveExpiredAsync(
                DateTimeOffset.UtcNow,
                cancellationToken);
        });

        if (expired.Count > 0)
        {
            _historyChanged();
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (_cleanup is not null)
        {
            await _cleanup.DisposeAsync();
        }
    }
}
