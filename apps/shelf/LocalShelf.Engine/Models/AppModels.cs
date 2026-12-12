using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.CompilerServices;
using System.Text.Json.Serialization;
using LocalShelf.Features.ClipboardShelf;

namespace LocalShelf.Models;

public abstract class ObservableModel : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;

    protected bool Set<T>(ref T field, T value, [CallerMemberName] string? propertyName = null)
    {
        if (EqualityComparer<T>.Default.Equals(field, value))
        {
            return false;
        }

        field = value;
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
        return true;
    }

    protected void Notify([CallerMemberName] string? propertyName = null) =>
        PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(propertyName));
}

public sealed class SharedFile : ObservableModel
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required string StoredPath { get; init; }
    public required long Size { get; init; }
    public required string Sha256 { get; init; }
    public required DateTimeOffset SharedAtUtc { get; init; }
    public SharedItemKind Kind { get; init; } = SharedItemKind.File;
    public ShelfRetentionPeriod Retention { get; init; } = ShelfRetentionPolicy.Default;
    public string? WorkspaceId { get; init; }
    public string? RelativePath { get; init; }

    [JsonIgnore]
    public DateTimeOffset ExpiresAtUtc =>
        SharedAtUtc.Add(ShelfRetentionPolicy.GetDuration(Retention));

    [JsonIgnore]
    public bool IsExpired => DateTimeOffset.UtcNow >= ExpiresAtUtc;

    [JsonIgnore]
    public string DisplaySize => FormatBytes(Size);

    [JsonIgnore]
    public string SharedDisplay => SharedAtUtc.ToLocalTime().ToString("g");

    [JsonIgnore]
    public string ExpiresDisplay => ExpiresAtUtc.ToLocalTime().ToString("g");

    public static string FormatBytes(long bytes)
    {
        string[] suffixes = ["B", "KB", "MB", "GB", "TB"];
        double value = bytes;
        var suffix = 0;
        while (value >= 1024 && suffix < suffixes.Length - 1)
        {
            value /= 1024;
            suffix++;
        }

        return suffix == 0 ? $"{value:0} {suffixes[suffix]}" : $"{value:0.##} {suffixes[suffix]}";
    }
}

public sealed record RemoteFile
{
    public required string Id { get; init; }
    public required string Name { get; init; }
    public required long Size { get; init; }
    public required string Sha256 { get; init; }
    public required DateTimeOffset SharedAtUtc { get; init; }
    public required DateTimeOffset ExpiresAtUtc { get; init; }
    public SharedItemKind Kind { get; init; } = SharedItemKind.File;
    public string? WorkspaceId { get; init; }
    public string? RelativePath { get; init; }

    [JsonIgnore]
    public string DisplaySize => SharedFile.FormatBytes(Size);

    [JsonIgnore]
    public string SharedDisplay => SharedAtUtc.ToLocalTime().ToString("g");

    [JsonIgnore]
    public string ExpiresDisplay => ExpiresAtUtc.ToLocalTime().ToString("g");
}

public sealed class RemoteDevice : ObservableModel
{
    private bool _isOnline;
    private bool _isPaired;
    private string _status = "Discovering";

    public required string Id { get; init; }
    public required string Name { get; set; }
    public required string Address { get; set; }
    public required int Port { get; set; }
    public required string CertificateFingerprint { get; set; }
    public DateTimeOffset LastSeenUtc { get; set; }
    public ObservableCollection<RemoteFile> Files { get; } = [];
    public ObservableCollection<RemoteClipboardItem> ClipboardItems { get; } = [];

    public bool IsOnline
    {
        get => _isOnline;
        set => Set(ref _isOnline, value);
    }

    public bool IsPaired
    {
        get => _isPaired;
        set => Set(ref _isPaired, value);
    }

    public string Status
    {
        get => _status;
        set => Set(ref _status, value);
    }
}

public sealed class TransferItem : ObservableModel
{
    private double _progress;
    private string _status = "Starting";
    private long _bytesTransferred;
    private double _bytesPerSecond;

    public required string Id { get; init; }
    public required string FileName { get; init; }
    public required string DeviceName { get; init; }
    public required long TotalBytes { get; init; }

    public double Progress
    {
        get => _progress;
        set
        {
            if (Set(ref _progress, value))
            {
                Notify(nameof(ProgressPercent));
            }
        }
    }

    public int ProgressPercent => (int)Math.Round(Progress * 100);

    public string Status
    {
        get => _status;
        set => Set(ref _status, value);
    }

    public long BytesTransferred
    {
        get => _bytesTransferred;
        set
        {
            if (Set(ref _bytesTransferred, value))
            {
                Notify(nameof(TransferredDisplay));
            }
        }
    }

    public double BytesPerSecond
    {
        get => _bytesPerSecond;
        set
        {
            if (Set(ref _bytesPerSecond, value))
            {
                Notify(nameof(SpeedDisplay));
            }
        }
    }

    public string TransferredDisplay =>
        $"{SharedFile.FormatBytes(BytesTransferred)} / {SharedFile.FormatBytes(TotalBytes)}";

    public string SpeedDisplay =>
        BytesPerSecond <= 0 ? "—" : $"{SharedFile.FormatBytes((long)BytesPerSecond)}/s";
}

public sealed class AppState
{
    public string DeviceId { get; set; } = Guid.NewGuid().ToString("N");
    public string DeviceName { get; set; } = Environment.MachineName;
    public string CertificatePfxBase64 { get; set; } = "";
    public string CertificatePassword { get; set; } = "";
    public List<PairedDevice> PairedDevices { get; set; } = [];
}

public sealed class PairedDevice
{
    public required string DeviceId { get; set; }
    public required string DeviceName { get; set; }
    public required string TokenToRemote { get; set; }
    public required string TokenFromRemote { get; set; }
    public required string CertificateFingerprint { get; set; }
    public DateTimeOffset PairedAtUtc { get; set; } = DateTimeOffset.UtcNow;
}
