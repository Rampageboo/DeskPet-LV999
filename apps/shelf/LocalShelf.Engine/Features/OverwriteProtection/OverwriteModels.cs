using System.Text.Json.Serialization;

namespace LocalShelf.Features.OverwriteProtection;

public enum DestinationConflictKind
{
    Missing,
    Identical,
    Different
}

public sealed record DestinationConflict(
    DestinationConflictKind Kind,
    string? ExistingSha256 = null);

public enum ProtectedCommitResult
{
    Installed,
    IdenticalSkipped,
    ReplacedWithBackup
}

public sealed class ProtectedFileBackup
{
    public required string Id { get; init; }
    public required string OriginalPath { get; init; }
    public required string OriginalFileName { get; init; }
    public required string StoredPath { get; init; }
    public required long Size { get; init; }
    public required string Sha256 { get; init; }
    public required DateTimeOffset CreatedAtUtc { get; init; }

    [JsonIgnore]
    public DateTimeOffset ExpiresAtUtc => CreatedAtUtc.AddDays(7);

    [JsonIgnore]
    public string CreatedDisplay => CreatedAtUtc.ToLocalTime().ToString("g");

    [JsonIgnore]
    public string ExpiresDisplay => ExpiresAtUtc.ToLocalTime().ToString("g");
}
