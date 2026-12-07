using System.Text.Json.Nodes;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Models;
using LocalShelf.Services;

namespace LocalShelf.Host;

/// <summary>The UI-facing view of engine state. Must run on the engine thread.</summary>
public static class Snapshot
{
    public static JsonObject Build(LocalShelfRuntime runtime) => new()
    {
        ["device"] = new JsonObject
        {
            ["name"] = runtime.DeviceName,
            ["fingerprint"] = runtime.CertificateFingerprint,
            ["pairCode"] = runtime.PairCode,
            ["pairCodeExpiresAt"] = runtime.PairCodeExpiresUtc,
        },
        ["shelf"] = Array(runtime.MyFiles, file => new JsonObject
        {
            ["id"] = file.Id, ["name"] = file.Name, ["kind"] = Kind(file.Kind), ["size"] = file.Size,
            ["sharedAt"] = file.SharedAtUtc, ["expiresAt"] = file.ExpiresAtUtc, ["retention"] = Retention.Name(file.Retention),
        }),
        ["clipboard"] = Array(runtime.ClipboardShelf.Items, Clip),
        ["devices"] = Array(runtime.Devices, device => new JsonObject
        {
            ["id"] = device.Id, ["name"] = device.Name, ["status"] = device.Status,
            ["online"] = device.IsOnline, ["paired"] = device.IsPaired, ["fingerprint"] = device.CertificateFingerprint,
            ["files"] = Array(device.Files, file => new JsonObject
            {
                ["id"] = file.Id, ["name"] = file.Name, ["kind"] = Kind(file.Kind), ["size"] = file.Size,
                ["sharedAt"] = file.SharedAtUtc, ["expiresAt"] = file.ExpiresAtUtc,
            }),
            ["clipboard"] = Array(device.ClipboardItems, item => new JsonObject
            {
                ["id"] = item.Id, ["kind"] = ClipKind(item.Kind), ["name"] = item.DisplayName,
                ["preview"] = item.Preview, ["size"] = item.Size, ["expiresAt"] = item.ExpiresAtUtc,
            }),
        }),
        ["transfers"] = Array(runtime.Transfers, transfer => new JsonObject
        {
            ["id"] = transfer.Id, ["name"] = transfer.FileName, ["device"] = transfer.DeviceName,
            ["total"] = transfer.TotalBytes, ["done"] = transfer.BytesTransferred, ["progress"] = transfer.Progress,
            ["speed"] = transfer.BytesPerSecond, ["status"] = transfer.Status,
        }),
        ["history"] = Array(runtime.OverwriteHistory, backup => new JsonObject
        {
            ["id"] = backup.Id, ["name"] = backup.OriginalFileName, ["originalPath"] = backup.OriginalPath,
            ["size"] = backup.Size, ["createdAt"] = backup.CreatedAtUtc, ["expiresAt"] = backup.ExpiresAtUtc,
        }),
    };

    private static JsonObject Clip(ClipboardShelfItem item) => new()
    {
        ["id"] = item.Id, ["kind"] = ClipKind(item.Kind), ["name"] = item.DisplayName,
        ["preview"] = item.Preview, ["size"] = item.Size, ["expiresAt"] = item.ExpiresAtUtc,
    };

    private static JsonArray Array<T>(IEnumerable<T> items, Func<T, JsonObject> map) => new(items.Select(item => (JsonNode)map(item)).ToArray());

    private static string Kind(SharedItemKind kind) => kind == SharedItemKind.Folder ? "folder" : "file";

    private static string ClipKind(ClipboardShelfItemKind kind) => kind == ClipboardShelfItemKind.Text ? "text" : "image";
}

public static class Retention
{
    public static string Name(ShelfRetentionPeriod period) => period switch
    {
        ShelfRetentionPeriod.FiveMinutes => "5m",
        ShelfRetentionPeriod.OneDay => "1d",
        _ => "15m",
    };

    public static ShelfRetentionPeriod Parse(string? name) => name switch
    {
        "5m" => ShelfRetentionPeriod.FiveMinutes,
        "1d" => ShelfRetentionPeriod.OneDay,
        null or "15m" => ShelfRetentionPeriod.FifteenMinutes,
        _ => throw new ArgumentException("Retention must be 5m, 15m or 1d."),
    };
}
