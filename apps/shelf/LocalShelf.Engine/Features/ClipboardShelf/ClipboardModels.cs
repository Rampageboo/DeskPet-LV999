using System.Text.Json.Serialization;
using LocalShelf.Models;

namespace LocalShelf.Features.ClipboardShelf;

public enum ClipboardShelfItemKind
{
    Text,
    Image
}

public sealed class ClipboardShelfItem
{
    public required string Id { get; init; }
    public required ClipboardShelfItemKind Kind { get; init; }
    public required string DisplayName { get; init; }
    public string? Text { get; init; }
    public string? StoredPath { get; init; }
    public long Size { get; init; }
    public string? Sha256 { get; init; }
    public required DateTimeOffset SharedAtUtc { get; init; }
    public ShelfRetentionPeriod Retention { get; init; } = ShelfRetentionPolicy.Default;

    [JsonIgnore]
    public DateTimeOffset ExpiresAtUtc =>
        SharedAtUtc.Add(ShelfRetentionPolicy.GetDuration(Retention));

    [JsonIgnore]
    public string Preview => Kind == ClipboardShelfItemKind.Text
        ? Text ?? ""
        : "PNG image";

    [JsonIgnore]
    public string ExpiresDisplay => ExpiresAtUtc.ToLocalTime().ToString("g");
}

public sealed record RemoteClipboardItem
{
    public required string Id { get; init; }
    public required ClipboardShelfItemKind Kind { get; init; }
    public required string DisplayName { get; init; }
    public string? Text { get; init; }
    public long Size { get; init; }
    public string? Sha256 { get; init; }
    public required DateTimeOffset ExpiresAtUtc { get; init; }

    [JsonIgnore]
    public string Preview => Kind == ClipboardShelfItemKind.Text
        ? Text ?? ""
        : "PNG image";

    [JsonIgnore]
    public string ExpiresDisplay => ExpiresAtUtc.ToLocalTime().ToString("g");
}
