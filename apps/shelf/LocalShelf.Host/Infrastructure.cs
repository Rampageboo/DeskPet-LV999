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
/// Pushes state snapshots only when something changed, coalesced to at most one per interval.
/// While a transfer runs, progress (which changes without a StateChanged event) is pushed on the same tick.
/// </summary>
public sealed class StatePublisher(LocalShelfRuntime runtime, EngineDispatcher dispatcher, JsonLineWriter output)
{
    private static readonly TimeSpan Interval = TimeSpan.FromMilliseconds(250);
    private readonly CancellationTokenSource _stop = new();
    private int _dirty;

    public void MarkDirty() => Interlocked.Exchange(ref _dirty, 1);

    public Task<JsonObject> BuildAsync() => dispatcher.InvokeAsync(() => Task.FromResult(Snapshot.Build(runtime)));

    public void Start() => _ = LoopAsync(_stop.Token);

    public void Stop() => _stop.Cancel();

    private async Task LoopAsync(CancellationToken cancellationToken)
    {
        using var timer = new PeriodicTimer(Interval);
        try
        {
            while (await timer.WaitForNextTickAsync(cancellationToken))
            {
                var transferring = await dispatcher.InvokeAsync(() => Task.FromResult(
                    runtime.Transfers.Any(transfer => transfer.Status.StartsWith("Downloading", StringComparison.Ordinal))));
                if (Interlocked.Exchange(ref _dirty, 0) == 1 || transferring)
                {
                    output.Event("state", new JsonObject { ["state"] = await BuildAsync() });
                }
            }
        }
        catch (OperationCanceledException)
        {
        }
    }
}
