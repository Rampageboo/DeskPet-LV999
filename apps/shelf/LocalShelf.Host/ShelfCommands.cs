using System.Text.Json.Nodes;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Features.FolderTransfer;
using LocalShelf.Features.OverwriteProtection;
using LocalShelf.Models;
using LocalShelf.Services;

namespace LocalShelf.Host;

/// <summary>
/// Maps protocol methods onto the engine. Everything runs on the engine thread. Long operations
/// (publishing large files, pulls) return at once; their outcome arrives as state and notice events.
/// </summary>
public sealed class ShelfCommands(LocalShelfRuntime runtime, EngineDispatcher dispatcher, JsonLineWriter output, HostOptions options)
{
    public async Task HandleAsync(JsonObject request)
    {
        var id = request["id"]?.DeepClone();
        JsonObject response;
        try
        {
            var method = request["method"]?.GetValue<string>() ?? throw new ArgumentException("请求缺少操作名称。");
            var parameters = request["params"] is null ? new JsonObject()
                : request["params"] as JsonObject ?? throw new ArgumentException("请求参数必须是对象。");
            var result = await dispatcher.InvokeAsync(() => DispatchAsync(method, parameters));
            response = new JsonObject { ["id"] = id, ["result"] = result };
        }
        catch (Exception exception)
        {
            response = new JsonObject { ["id"] = id, ["error"] = exception.Message };
        }

        output.Write(response);
    }

    private Task<JsonNode?> DispatchAsync(string method, JsonObject p) => method switch
    {
        "snapshot" => Ok(Snapshot.Build(runtime)),
        "publish" => Publish(p),
        "unshare" => Done(runtime.RemoveShareAsync(Text(p, "id"))),
        "pair" => Pair(p),
        "refresh" => Done(runtime.RefreshNowAsync()),
        "plan_pull" => PlanPull(p),
        "pull" => Pull(p),
        "share_text" => Done(runtime.ClipboardShelf.ShareTextAsync(Text(p, "text"), Retention.Parse(Optional(p, "retention")))),
        "remote_clipboard" => RemoteClipboard(p),
        "restore_backup" => Done(runtime.OverwriteProtection.RestoreAsync(Text(p, "id"))),
        "delete_backup" => Done(runtime.OverwriteProtection.DeleteAsync(Text(p, "id"))),
        _ => throw new ArgumentException($"Unknown method {method}."),
    };

    private Task<JsonNode?> Publish(JsonObject p)
    {
        var paths = (p["paths"] as JsonArray ?? []).Select(node => node?.GetValue<string>()).OfType<string>().ToArray();
        if (paths.Length == 0) throw new ArgumentException("请至少选择一个文件或文件夹。");
        var missing = paths.FirstOrDefault(path => !File.Exists(path) && !Directory.Exists(path));
        if (missing is not null) throw new FileNotFoundException($"{Path.GetFileName(missing)} 已不存在，请重新选择。");
        // Snapshotting copies and hashes the files; the result arrives as a notice and a state update.
        Background(runtime.PublishAsync(paths, Retention.Parse(Optional(p, "retention"))));
        return Ok(new JsonObject { ["started"] = paths.Length });
    }

    private async Task<JsonNode?> Pair(JsonObject p)
    {
        var device = Device(p);
        var paired = await runtime.PairAsync(device, Text(p, "code"));
        return new JsonObject { ["deviceId"] = paired.Id, ["name"] = paired.Name };
    }

    /// <summary>Where a pull would land and whether something different is already there.</summary>
    private async Task<JsonNode?> PlanPull(JsonObject p)
    {
        var (_, file) = RemoteItem(p);
        var directory = Optional(p, "directory") ?? options.DownloadsDir;
        var target = TransferPathPolicy.CombineSafeLeaf(directory, file.Name);
        if (file.Kind == SharedItemKind.Folder)
        {
            return new JsonObject { ["kind"] = "folder", ["destination"] = FolderArchiveService.GetAvailableFolderPath(target), ["conflict"] = "none" };
        }

        var conflict = await runtime.OverwriteProtection.AnalyzeAsync(target, file.Sha256);
        return new JsonObject
        {
            ["kind"] = "file",
            ["destination"] = target,
            ["conflict"] = conflict.Kind switch
            {
                DestinationConflictKind.Identical => "identical",
                DestinationConflictKind.Different => "different",
                _ => "none",
            },
            ["existingSha256"] = conflict.ExistingSha256,
            ["keepBothPath"] = OverwriteProtectionCoordinator.GetAvailableCopyPath(target),
        };
    }

    private Task<JsonNode?> Pull(JsonObject p)
    {
        var mode = Optional(p, "mode") ?? "new";
        if (mode is not ("new" or "overwrite" or "keep_both")) throw new ArgumentException("不支持此文件冲突处理方式。");
        var (device, file) = RemoteItem(p);
        var destination = Path.GetFullPath(Text(p, "destination"));
        Directory.CreateDirectory(Path.GetDirectoryName(destination)!);
        if (file.Kind == SharedItemKind.Folder)
        {
            Background(runtime.PullFolderAsync(device, file, destination));
            return Ok(new JsonObject { ["destination"] = destination });
        }

        var overwrite = mode == "overwrite";
        if (mode == "keep_both") destination = OverwriteProtectionCoordinator.GetAvailableCopyPath(destination);
        // An overwrite is approved only for the exact file the user saw; a changed file is rejected by the engine.
        Background(runtime.PullAsync(device, file, destination, overwrite, overwrite ? Text(p, "existingSha256") : null));
        return Ok(new JsonObject { ["destination"] = destination });
    }

    private async Task<JsonNode?> RemoteClipboard(JsonObject p)
    {
        var device = PairedDevice(p);
        var itemId = Text(p, "itemId");
        var item = device.ClipboardItems.FirstOrDefault(entry => entry.Id == itemId)
            ?? throw new InvalidOperationException("That clipboard item is no longer on the other computer's shelf.");
        if (item.ExpiresAtUtc <= DateTimeOffset.UtcNow) throw new InvalidOperationException("这条剪贴板内容已过期，请刷新后重试。");
        if (item.Kind == ClipboardShelfItemKind.Text)
        {
            return new JsonObject { ["kind"] = "text", ["text"] = item.Text ?? "" };
        }

        var path = await runtime.DownloadClipboardImageAsync(device, item);
        return new JsonObject { ["kind"] = "image", ["path"] = path };
    }

    private void Background(Task task) => _ = task.ContinueWith(
        failed => output.Event("notice", new JsonObject { ["message"] = failed.Exception?.GetBaseException().Message ?? "Operation failed.", ["error"] = true }),
        TaskContinuationOptions.OnlyOnFaulted);

    private RemoteDevice Device(JsonObject p)
    {
        var id = Text(p, "deviceId");
        return runtime.Devices.FirstOrDefault(device => device.Id == id)
            ?? throw new InvalidOperationException("That computer is no longer visible. Refresh and try again.");
    }

    private (RemoteDevice Device, RemoteFile File) RemoteItem(JsonObject p)
    {
        var device = PairedDevice(p);
        var fileId = Text(p, "fileId");
        var file = device.Files.FirstOrDefault(entry => entry.Id == fileId)
            ?? throw new InvalidOperationException("That item is no longer on the other computer's shelf.");
        if (file.ExpiresAtUtc <= DateTimeOffset.UtcNow) throw new InvalidOperationException("这个共享文件已过期，请刷新文件架。");
        return (device, file);
    }

    private RemoteDevice PairedDevice(JsonObject p)
    {
        var device = Device(p);
        if (!device.IsPaired) throw new InvalidOperationException("请先与这台电脑配对。");
        if (!device.IsOnline) throw new InvalidOperationException("对方电脑已离线，请等待重新连接后重试。");
        return device;
    }

    private static string Text(JsonObject p, string name) =>
        Optional(p, name) ?? throw new ArgumentException($"Missing {name}.");

    private static string? Optional(JsonObject p, string name) => p[name]?.GetValue<string>();

    private static Task<JsonNode?> Ok(JsonNode? value) => Task.FromResult(value);

    private static async Task<JsonNode?> Done(Task task)
    {
        await task;
        return new JsonObject { ["ok"] = true };
    }
}
