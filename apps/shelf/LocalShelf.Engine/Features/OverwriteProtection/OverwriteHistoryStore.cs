using System.Text.Json;

namespace LocalShelf.Features.OverwriteProtection;

public sealed class OverwriteHistoryStore
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true
    };

    private readonly SemaphoreSlim _gate = new(1, 1);

    public OverwriteHistoryStore(string localShelfRoot)
    {
        RootPath = Path.Combine(localShelfRoot, "OverwriteHistory");
        IndexPath = Path.Combine(localShelfRoot, "overwrite-history.json");
        Directory.CreateDirectory(RootPath);
    }

    public string RootPath { get; }

    public string IndexPath { get; }

    public bool IsManagedBackupPath(string path)
    {
        try
        {
            var historyRoot = Path.GetFullPath(RootPath)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            var candidate = Path.GetFullPath(path);
            return candidate.StartsWith(historyRoot, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception exception) when (
            exception is ArgumentException
                or NotSupportedException
                or PathTooLongException)
        {
            return false;
        }
    }

    public async Task<List<ProtectedFileBackup>> LoadAsync(
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(IndexPath))
        {
            return [];
        }

        await using var input = File.OpenRead(IndexPath);
        return await JsonSerializer.DeserializeAsync<List<ProtectedFileBackup>>(
                   input,
                   JsonOptions,
                   cancellationToken)
               ?? [];
    }

    public async Task SaveAsync(
        IReadOnlyCollection<ProtectedFileBackup> backups,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var temporaryPath = IndexPath + ".tmp";
            await using (var output = new FileStream(
                temporaryPath,
                FileMode.Create,
                FileAccess.Write,
                FileShare.None,
                64 * 1024,
                FileOptions.Asynchronous | FileOptions.WriteThrough))
            {
                await JsonSerializer.SerializeAsync(
                    output,
                    backups,
                    JsonOptions,
                    cancellationToken);
                await output.FlushAsync(cancellationToken);
            }

            await MoveAtomicWithRetryAsync(
                temporaryPath,
                IndexPath,
                cancellationToken);
        }
        finally
        {
            _gate.Release();
        }
    }

    private static async Task MoveAtomicWithRetryAsync(
        string source,
        string destination,
        CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                File.Move(source, destination, true);
                return;
            }
            catch (Exception exception) when (
                attempt < 4
                && exception is IOException or UnauthorizedAccessException)
            {
                await Task.Delay(TimeSpan.FromMilliseconds(50 * (attempt + 1)),
                    cancellationToken);
            }
        }
    }
}
