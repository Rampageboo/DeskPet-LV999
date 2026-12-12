using System.Text;
using System.Text.Json.Nodes;
using LocalShelf.Services;

namespace LocalShelf.Host;

public sealed record HostOptions(string? DataDir, string DownloadsDir)
{
    public static HostOptions Parse(string[] args)
    {
        string? Value(string name)
        {
            var index = Array.IndexOf(args, name);
            return index >= 0 && index + 1 < args.Length ? args[index + 1] : null;
        }

        var downloads = Value("--downloads")
            ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        return new HostOptions(Value("--data-dir"), downloads);
    }
}

/// <summary>Writes one JSON object per line; safe to call from any thread.</summary>
public sealed class JsonLineWriter(Stream stream)
{
    private readonly StreamWriter _writer = new(stream, new UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
    private readonly object _gate = new();

    public void Write(JsonObject value)
    {
        var line = value.ToJsonString();
        lock (_gate)
        {
            _writer.WriteLine(line);
        }
    }

    public void Event(string name, JsonObject payload)
    {
        payload["event"] = name;
        Write(payload);
    }
}

/// <summary>
/// Sleep until the first change, then coalesce progress notifications for one interval.
/// Quiet shelves never scan the transfer history or wake the engine to check for work.
/// </summary>
public sealed class StatePublisher(LocalShelfRuntime runtime, EngineDispatcher dispatcher, JsonLineWriter output)
{
    private static readonly TimeSpan Interval = TimeSpan.FromMilliseconds(250);
    private readonly CancellationTokenSource _stop = new();
    private readonly SemaphoreSlim _changed = new(0, 1);
    private int _dirty;

    public void MarkDirty()
    {
        if (Interlocked.Exchange(ref _dirty, 1) == 0) _changed.Release();
    }

    public Task<JsonObject> BuildAsync() => dispatcher.InvokeAsync(() => Task.FromResult(Snapshot.Build(runtime)));

    public void Start() => _ = LoopAsync(_stop.Token);

    public void Stop() => _stop.Cancel();

    private async Task LoopAsync(CancellationToken cancellationToken)
    {
        try
        {
            while (!cancellationToken.IsCancellationRequested)
            {
                await _changed.WaitAsync(cancellationToken);
                await Task.Delay(Interval, cancellationToken);
                Interlocked.Exchange(ref _dirty, 0);
                output.Event("state", new JsonObject { ["state"] = await BuildAsync() });
            }
        }
        catch (OperationCanceledException)
        {
        }
    }
}
