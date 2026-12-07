using System.Text;

namespace LocalShelf.Services;

public sealed class DiagnosticLog
{
    private const long MaxLogBytes = 2 * 1024 * 1024;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public DiagnosticLog(string rootPath)
    {
        var logDirectory = System.IO.Path.Combine(rootPath, "Logs");
        Directory.CreateDirectory(logDirectory);
        Path = System.IO.Path.Combine(logDirectory, "localshelf.log");
    }

    public string Path { get; }

    public async Task WriteAsync(
        string area,
        Exception exception,
        CancellationToken cancellationToken = default)
    {
        try
        {
            await _gate.WaitAsync(cancellationToken);
            try
            {
                RotateIfNeeded();
                var entry = new StringBuilder()
                    .Append(DateTimeOffset.UtcNow.ToString("O"))
                    .Append(" [")
                    .Append(area)
                    .Append("] ")
                    .AppendLine(exception.ToString())
                    .ToString();
                await File.AppendAllTextAsync(Path, entry, cancellationToken);
            }
            finally
            {
                _gate.Release();
            }
        }
        catch
        {
            // Diagnostics must never interrupt networking or application shutdown.
        }
    }

    private void RotateIfNeeded()
    {
        if (!File.Exists(Path) || new FileInfo(Path).Length < MaxLogBytes)
        {
            return;
        }

        File.Move(Path, Path + ".previous", true);
    }
}
