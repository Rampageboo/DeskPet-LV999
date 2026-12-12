using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using LocalShelf.Host;
using LocalShelf.Services;

// Protocol (one JSON object per line):
//   in : {"id":1,"method":"publish","params":{...}}
//   out: {"id":1,"result":{...}} | {"id":1,"error":"message"}
//   out: {"event":"ready"|"state"|"notice"|"fatal", ...}
// The host exits when stdin closes, so it never outlives the desktop app.

var options = HostOptions.Parse(args);
var output = new JsonLineWriter(Console.OpenStandardOutput());

// Same mutex as standalone LocalShelf for the shared default data directory: the two must never run together.
var mutexName = options.DataDir is null
    ? @"Local\LocalShelf.Desktop.SingleInstance"
    : @"Local\LocalShelf.Host." + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(Path.GetFullPath(options.DataDir))))[..16];
using var instance = new Mutex(initiallyOwned: true, mutexName, out var isFirstInstance);
if (!isFirstInstance)
{
    output.Event("fatal", new JsonObject { ["code"] = "already_running", ["message"] = "LocalShelf is already running. Quit the standalone LocalShelf app first." });
    return 2;
}

using var dispatcher = new EngineDispatcher();
var runtime = new LocalShelfRuntime(dispatcher, options.DataDir);
var publisher = new StatePublisher(runtime, dispatcher, output);
var commands = new ShelfCommands(runtime, dispatcher, output, options);
runtime.Notice += message => output.Event("notice", new JsonObject { ["message"] = message });
runtime.ErrorNotice += message => output.Event("notice", new JsonObject { ["message"] = message, ["error"] = true });
runtime.StateChanged += publisher.MarkDirty;

try
{
    await dispatcher.InvokeAsync(() => runtime.InitializeAsync());
}
catch (Exception exception)
{
    output.Event("fatal", new JsonObject { ["code"] = "start_failed", ["message"] = exception.Message });
    return 1;
}

output.Event("ready", new JsonObject { ["state"] = await publisher.BuildAsync() });
publisher.Start();

using var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
var inflight = new List<Task>();
while (await input.ReadLineAsync() is { } line)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    JsonObject request;
    try
    {
        request = JsonNode.Parse(line) as JsonObject ?? throw new JsonException("Expected an object.");
    }
    catch (JsonException)
    {
        output.Event("notice", new JsonObject { ["message"] = "已忽略格式错误的请求。", ["error"] = true });
        continue;
    }
    inflight.RemoveAll(task => task.IsCompleted);
    inflight.Add(commands.HandleAsync(request));
}

// Parent closed stdin: finish answering, then shut the engine down cleanly.
await Task.WhenAll(inflight);
publisher.Stop();
await dispatcher.InvokeAsync(async () => await runtime.DisposeAsync());
return 0;
