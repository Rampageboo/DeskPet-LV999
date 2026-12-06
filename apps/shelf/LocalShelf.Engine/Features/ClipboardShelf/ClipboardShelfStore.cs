using System.Text.Json;

namespace LocalShelf.Features.ClipboardShelf;

public sealed class ClipboardShelfStore
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true
    };

    private readonly SemaphoreSlim _gate = new(1, 1);

    public ClipboardShelfStore(string localShelfRoot)
    {
        ContentPath = Path.Combine(localShelfRoot, "ClipboardShelf");
        IndexPath = Path.Combine(localShelfRoot, "clipboard-shelf.json");
        Directory.CreateDirectory(ContentPath);
    }

    public string ContentPath { get; }
    public string IndexPath { get; }

    public bool IsManagedContentPath(string path)
    {
        try
        {
            var root = Path.GetFullPath(ContentPath)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            return Path.GetFullPath(path)
                .StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception exception) when (
            exception is ArgumentException
                or NotSupportedException
                or PathTooLongException)
        {
            return false;
        }
    }

    public async Task<List<ClipboardShelfItem>> LoadAsync(
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(IndexPath))
        {
            return [];
        }

        await using var input = File.OpenRead(IndexPath);
        return await JsonSerializer.DeserializeAsync<List<ClipboardShelfItem>>(
                   input,
                   JsonOptions,
                   cancellationToken)
               ?? [];
    }

    public async Task SaveAsync(
        IReadOnlyCollection<ClipboardShelfItem> items,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var temporary = IndexPath + ".tmp";
            await using (var output = new FileStream(
                temporary,
                FileMode.Create,
                FileAccess.Write,
                FileShare.None,
                64 * 1024,
                FileOptions.Asynchronous | FileOptions.WriteThrough))
            {
                await JsonSerializer.SerializeAsync(
                    output,
                    items,
                    JsonOptions,
                    cancellationToken);
                await output.FlushAsync(cancellationToken);
            }

            File.Move(temporary, IndexPath, true);
        }
        finally
        {
            _gate.Release();
        }
    }
}
