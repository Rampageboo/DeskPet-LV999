namespace LocalShelf.Models;

public sealed class WorkspaceDefinition
{
    public required string WorkspaceId { get; init; }
    public required string DisplayName { get; init; }
    public required string LocalRootPath { get; init; }
    public DateTimeOffset CreatedAtUtc { get; init; } = DateTimeOffset.UtcNow;
}

public sealed class WorkspaceMapping
{
    public required string WorkspaceId { get; init; }
    public required string RemoteDeviceId { get; init; }
    public required string LocalRootPath { get; init; }
    public DateTimeOffset ConfirmedAtUtc { get; init; } = DateTimeOffset.UtcNow;
}

public enum PullConflictChoice
{
    OverwriteWithProtection,
    KeepBoth,
    Cancel
}
