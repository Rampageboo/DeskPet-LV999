using System.Collections.Concurrent;
using System.Collections.ObjectModel;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Features.FolderTransfer;
using LocalShelf.Features.OverwriteProtection;
using LocalShelf.Features.ShelfRetention;
using LocalShelf.Models;
using LocalShelf.Networking;

namespace LocalShelf.Services;

public sealed class LocalShelfRuntime : IAsyncDisposable
{
    private const int MaximumUnpairedDevices = 128;
    private readonly AppStorage _storage;
    private readonly LocalShelfClient _client;
    private readonly DiagnosticLog _diagnostics;
    private readonly FolderArchiveService _folderArchives = new();
    private readonly OverwriteProtectionCoordinator _overwriteProtection;
    private readonly ClipboardShelfCoordinator _clipboardShelf;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly SemaphoreSlim _refreshGate = new(1, 1);
    private readonly ConcurrentDictionary<string, byte> _endpointVerifications = [];
    private AppState _state = new();
    private X509Certificate2? _certificate;
    private FileShelfService? _shelf;
    private LocalShelfServer? _server;
    private DiscoveryService? _discovery;
    private ShelfExpirationService? _expiration;
    private Task? _refreshTask;
    private string _pairCode = "";
    private DateTimeOffset _pairCodeExpiresUtc;

    private readonly EngineDispatcher? _dispatcher;

    /// <param name="dispatcher">Thread that owns engine state; null runs callbacks inline (single-threaded tests).</param>
    /// <param name="rootPath">Data directory; null uses %LOCALAPPDATA%\LocalShelf, shared with standalone LocalShelf.</param>
    public LocalShelfRuntime(EngineDispatcher? dispatcher = null, string? rootPath = null)
    {
        _dispatcher = dispatcher;
        _storage = new AppStorage(rootPath);
        _diagnostics = new DiagnosticLog(_storage.RootPath);
        _client = new LocalShelfClient(_diagnostics);
        _overwriteProtection = new OverwriteProtectionCoordinator(
            _storage.RootPath,
            action => OnUiAsync(action),
            () => StateChanged?.Invoke());
        _clipboardShelf = new ClipboardShelfCoordinator(
            _storage.RootPath,
            action => OnUiAsync(action),
            () => StateChanged?.Invoke());
    }

    public ObservableCollection<SharedFile> MyFiles =>
        _shelf?.Files ?? throw new InvalidOperationException("Runtime is not initialized.");

    public ObservableCollection<RemoteDevice> Devices { get; } = [];
    public ObservableCollection<TransferItem> Transfers { get; } = [];
    public ObservableCollection<ProtectedFileBackup> OverwriteHistory =>
        OverwriteProtection.History;
    public OverwriteProtectionCoordinator OverwriteProtection => _overwriteProtection;
    public ClipboardShelfCoordinator ClipboardShelf => _clipboardShelf;

    public string DeviceName => _state.DeviceName;
    public string PairCode => GetPairCode();
    public DateTimeOffset PairCodeExpiresUtc => _pairCodeExpiresUtc;
    public string CertificateFingerprint { get; private set; } = "";

    public event Action? StateChanged;
    public event Action<string>? Notice;
    public event Action<string>? ErrorNotice;

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        _state = await _storage.LoadStateAsync(cancellationToken);
        _certificate = _storage.LoadCertificate(_state);
        CertificateFingerprint = NormalizeFingerprint(
            _certificate.GetCertHashString(HashAlgorithmName.SHA256));
        _shelf = new FileShelfService(_storage);
        await _shelf.InitializeAsync(cancellationToken);
        await ClipboardShelf.InitializeAsync(cancellationToken);
        await _overwriteProtection.InitializeAsync(cancellationToken);
        _expiration = new ShelfExpirationService(CleanupExpiredSnapshotsAsync);
        _expiration.Start();
        GeneratePairCode();

        if (File.Exists(Path.Combine(AppContext.BaseDirectory, "ui-preview.flag")))
        {
            return;
        }

        _server = new LocalShelfServer(
            _state,
            _storage,
            _shelf,
            _certificate,
            GetPairCode,
            GeneratePairCode,
            clipboard: ClipboardShelf.Service,
            diagnostics: _diagnostics);
        _server.Start();

        _discovery = new DiscoveryService(new DiscoveryMessage
        {
            DeviceId = _state.DeviceId,
            DeviceName = _state.DeviceName,
            Port = _server.Port,
            CertificateFingerprint = CertificateFingerprint
        });
        _discovery.DeviceSeen += OnDeviceSeen;
        _discovery.Start();
        _refreshTask = RefreshLoopAsync(_shutdown.Token);
    }

    public async Task PublishAsync(
        IEnumerable<string> sourcePaths,
        ShelfRetentionPeriod retention,
        CancellationToken cancellationToken = default)
    {
        foreach (var sourcePath in sourcePaths)
        {
            try
            {
                var item = await _shelf!.PublishPathAsync(
                    sourcePath,
                    retention,
                    cancellationToken);
                var duration = retention switch
                {
                    ShelfRetentionPeriod.FiveMinutes => "5 分钟",
                    ShelfRetentionPeriod.OneDay => "1 天",
                    _ => "15 分钟"
                };
                Notice?.Invoke($"{item.Name} 已共享，保留 {duration}。");
                StateChanged?.Invoke();
            }
            catch (Exception exception)
            {
                ErrorNotice?.Invoke($"无法共享 {Path.GetFileName(sourcePath)}：{exception.Message}");
            }
        }
    }

    public async Task RemoveShareAsync(string fileId, CancellationToken cancellationToken = default)
    {
        await _shelf!.RemoveAsync(fileId, cancellationToken);
        StateChanged?.Invoke();
    }

    public async Task<RemoteDevice> PairAsync(
        RemoteDevice remote,
        string code,
        CancellationToken cancellationToken = default)
    {
        code = new string(code.Where(char.IsDigit).ToArray());
        if (code.Length != 6)
        {
            throw new ArgumentException("Enter the six-digit code shown on the other computer.");
        }

        if (!Devices.Contains(remote) || !remote.IsOnline || remote.IsPaired)
        {
            throw new InvalidOperationException(
                "The selected computer is no longer ready to pair. Refresh and choose it again.");
        }

        var tokenForTarget = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var response = await _client.PairAsync(
            remote,
            _state,
            code,
            tokenForTarget,
            CertificateFingerprint,
            cancellationToken);
        if (!response.Ok
            || string.IsNullOrWhiteSpace(response.AccessToken)
            || response.DeviceId != remote.Id)
        {
            throw new InvalidOperationException(
                response.Error ?? "The pairing response did not match the selected computer.");
        }

        await _storage.UpdateStateAsync(
            _state,
            state =>
            {
                state.PairedDevices.RemoveAll(
                    device => device.DeviceId == remote.Id);
                state.PairedDevices.Add(new PairedDevice
                {
                    DeviceId = remote.Id,
                    DeviceName = response.DeviceName ?? remote.Name,
                    TokenToRemote = response.AccessToken,
                    TokenFromRemote = tokenForTarget,
                    CertificateFingerprint = remote.CertificateFingerprint
                });
            },
            cancellationToken);
        remote.IsPaired = true;
        remote.Status = "Paired";
        GeneratePairCode();
        await RefreshDeviceFilesAsync(remote, cancellationToken);
        StateChanged?.Invoke();
        Notice?.Invoke($"已与 {remote.Name} 配对。");
        return remote;
    }

    public async Task PullAsync(
        RemoteDevice remote,
        RemoteFile file,
        string destinationPath,
        bool overwriteApproved,
        string? approvedExistingSha256 = null,
        CancellationToken cancellationToken = default)
    {
        var pairing = FindPairing(remote.Id)
            ?? throw new InvalidOperationException("Pair this device before pulling files.");
        var transfer = new TransferItem
        {
            Id = Guid.NewGuid().ToString("N"),
            FileName = file.Name,
            DeviceName = remote.Name,
            TotalBytes = file.Size,
            Status = "Downloading"
        };
        await OnUiAsync(() => Transfers.Insert(0, transfer));
        StateChanged?.Invoke();

        var progress = new Progress<(long Bytes, double BytesPerSecond)>(value =>
        {
            transfer.BytesTransferred = value.Bytes;
            transfer.BytesPerSecond = value.BytesPerSecond;
            transfer.Progress = file.Size == 0 ? 1 : (double)value.Bytes / file.Size;
            StateChanged?.Invoke();
        });

        try
        {
            var verifiedTemporaryPath = await _client.DownloadToVerifiedTemporaryAsync(
                remote,
                file,
                pairing.TokenToRemote,
                destinationPath,
                progress,
                cancellationToken);
            var commitResult = await OverwriteProtection.CommitAsync(
                verifiedTemporaryPath,
                destinationPath,
                file.Sha256,
                overwriteApproved,
                approvedExistingSha256,
                cancellationToken);
            transfer.BytesTransferred = file.Size;
            transfer.Progress = 1;
            transfer.Status = commitResult switch
            {
                ProtectedCommitResult.IdenticalSkipped => "Already present",
                ProtectedCommitResult.ReplacedWithBackup => "Protected overwrite",
                _ => "Verified"
            };
            Notice?.Invoke(commitResult switch
            {
                ProtectedCommitResult.IdenticalSkipped =>
                    $"{file.Name} 已存在，内容校验一致，无需重复保存。",
                ProtectedCommitResult.ReplacedWithBackup =>
                    $"{file.Name} 已替换，旧版本已保护 7 天。",
                _ => $"{file.Name} 已下载并完成校验。"
            });
        }
        catch
        {
            transfer.Status = "Failed";
            throw;
        }
        finally
        {
            StateChanged?.Invoke();
        }
    }

    public async Task PullFolderAsync(
        RemoteDevice remote,
        RemoteFile folder,
        string destinationDirectory,
        CancellationToken cancellationToken = default)
    {
        if (folder.Kind != SharedItemKind.Folder)
        {
            throw new ArgumentException("The selected shelf item is not a folder.");
        }

        var pairing = FindPairing(remote.Id)
            ?? throw new InvalidOperationException("Pair this device before pulling files.");
        var transfer = new TransferItem
        {
            Id = Guid.NewGuid().ToString("N"),
            FileName = folder.Name,
            DeviceName = remote.Name,
            TotalBytes = folder.Size,
            Status = "Downloading folder"
        };
        await OnUiAsync(() => Transfers.Insert(0, transfer));
        StateChanged?.Invoke();
        var progress = new Progress<(long Bytes, double BytesPerSecond)>(value =>
        {
            transfer.BytesTransferred = value.Bytes;
            transfer.BytesPerSecond = value.BytesPerSecond;
            transfer.Progress = folder.Size == 0 ? 1 : (double)value.Bytes / folder.Size;
            StateChanged?.Invoke();
        });

        var incomingPath = Path.Combine(_storage.RootPath, "Incoming");
        Directory.CreateDirectory(incomingPath);
        var archiveBase = Path.Combine(
            incomingPath,
            Guid.NewGuid().ToString("N") + ".folder.zip");
        try
        {
            var verifiedArchive = await _client.DownloadToVerifiedTemporaryAsync(
                remote,
                folder,
                pairing.TokenToRemote,
                archiveBase,
                progress,
                cancellationToken);
            await _folderArchives.ExtractArchiveAsync(
                verifiedArchive,
                destinationDirectory,
                cancellationToken);
            transfer.BytesTransferred = folder.Size;
            transfer.Progress = 1;
            transfer.Status = "Verified";
            Notice?.Invoke($"{folder.Name} 已下载、校验并解压。");
        }
        catch
        {
            transfer.Status = "Failed";
            throw;
        }
        finally
        {
            StateChanged?.Invoke();
        }
    }

    public async Task<string> DownloadClipboardImageAsync(
        RemoteDevice remote,
        RemoteClipboardItem item,
        CancellationToken cancellationToken = default)
    {
        var pairing = FindPairing(remote.Id)
            ?? throw new InvalidOperationException("Pair this device before copying.");
        var destinationBase = ClipboardTransferStorage.CreateImageDestinationBase(
            _storage.RootPath);
        return await _client.DownloadClipboardImageAsync(
            remote,
            item,
            pairing.TokenToRemote,
            destinationBase,
            new Progress<(long Bytes, double BytesPerSecond)>(),
            cancellationToken);
    }

    public async Task RefreshNowAsync(CancellationToken cancellationToken = default)
    {
        if (_discovery is not null)
        {
            await _discovery.AnnounceNowAsync(cancellationToken);
        }

        foreach (var device in Devices.Where(device => device.IsPaired).ToArray())
        {
            await RefreshDeviceFilesAsync(device, cancellationToken);
        }
    }

    private void OnDeviceSeen(RemoteDevice seen)
    {
        var pairing = FindPairing(seen.Id);
        if (pairing is not null)
        {
            if (string.Equals(
                    NormalizeFingerprint(pairing.CertificateFingerprint),
                    NormalizeFingerprint(seen.CertificateFingerprint),
                    StringComparison.Ordinal))
            {
                var existing = Devices.FirstOrDefault(device => device.Id == seen.Id);
                if (PairedEndpointRefreshPolicy.RequiresVerification(existing, seen))
                {
                    _ = VerifyPairedEndpointAsync(seen, pairing, _shutdown.Token);
                }
            }

            return;
        }

        _ = OnUiAsync(() =>
        {
            var existing = Devices.FirstOrDefault(device => device.Id == seen.Id);
            if (existing is null)
            {
                var unpaired = Devices
                    .Where(device => !device.IsPaired)
                    .OrderBy(device => device.LastSeenUtc)
                    .ToArray();
                if (unpaired.Length >= MaximumUnpairedDevices)
                {
                    Devices.Remove(unpaired[0]);
                }

                seen.IsPaired = false;
                seen.Status = "Ready to pair";
                Devices.Add(seen);
            }
            else
            {
                // A heartbeat refreshes liveness without republishing every file and clipboard item.
                existing.LastSeenUtc = seen.LastSeenUtc;
                if (existing.IsOnline && !existing.IsPaired && existing.Status == "Ready to pair"
                    && existing.Name == seen.Name && existing.Address == seen.Address && existing.Port == seen.Port
                    && existing.CertificateFingerprint == seen.CertificateFingerprint) return;
                existing.Name = seen.Name;
                existing.Address = seen.Address;
                existing.Port = seen.Port;
                existing.CertificateFingerprint = seen.CertificateFingerprint;
                existing.IsOnline = true;
                existing.IsPaired = false;
                existing.Status = "Ready to pair";
            }

            StateChanged?.Invoke();
        });
    }

    private async Task VerifyPairedEndpointAsync(
        RemoteDevice observed,
        PairedDevice pairing,
        CancellationToken cancellationToken)
    {
        var verificationKey = $"{observed.Id}|{observed.Address}|{observed.Port}";
        if (!_endpointVerifications.TryAdd(verificationKey, 0))
        {
            return;
        }

        try
        {
            var candidate = new RemoteDevice
            {
                Id = observed.Id,
                Name = pairing.DeviceName,
                Address = observed.Address,
                Port = observed.Port,
                CertificateFingerprint = pairing.CertificateFingerprint,
                LastSeenUtc = observed.LastSeenUtc,
                IsPaired = true
            };
            var files = await _client.ListAsync(
                candidate,
                pairing.TokenToRemote,
                cancellationToken);
            IReadOnlyList<RemoteClipboardItem> clipboardItems = [];
            try
            {
                clipboardItems = await _client.ListClipboardAsync(
                    candidate,
                    pairing.TokenToRemote,
                    cancellationToken);
            }
            catch
            {
                // An older paired peer may not expose Clipboard Shelf yet.
            }

            await OnUiAsync(() =>
            {
                var device = Devices.FirstOrDefault(item => item.Id == observed.Id);
                if (device is null)
                {
                    device = candidate;
                    Devices.Add(device);
                }
                else
                {
                    device.Name = pairing.DeviceName;
                    device.Address = observed.Address;
                    device.Port = observed.Port;
                    device.CertificateFingerprint = pairing.CertificateFingerprint;
                    device.LastSeenUtc = DateTimeOffset.UtcNow;
                    device.IsPaired = true;
                }

                device.Files.Clear();
                foreach (var file in files)
                {
                    device.Files.Add(file);
                }

                device.ClipboardItems.Clear();
                foreach (var item in clipboardItems)
                {
                    device.ClipboardItems.Add(item);
                }

                device.IsOnline = true;
                device.Status = "Online";
                StateChanged?.Invoke();
            });
        }
        catch when (!cancellationToken.IsCancellationRequested)
        {
            // The advertised endpoint is not promoted unless it proves the pinned identity.
        }
        finally
        {
            _endpointVerifications.TryRemove(verificationKey, out _);
        }
    }

    private async Task RefreshLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                await Task.Delay(TimeSpan.FromSeconds(3), cancellationToken);
                var now = DateTimeOffset.UtcNow;
                await OnUiAsync(() =>
                {
                    var stateChanged = false;
                    foreach (var device in Devices.Where(device => !device.IsPaired))
                    {
                        var isOnline = now - device.LastSeenUtc < TimeSpan.FromSeconds(8);
                        if (device.IsOnline != isOnline)
                        {
                            device.IsOnline = isOnline;
                            stateChanged = true;
                        }

                        if (!isOnline
                            && !string.Equals(
                                device.Status,
                                "Offline",
                                StringComparison.Ordinal))
                        {
                            device.Status = "Offline";
                            stateChanged = true;
                        }
                    }

                    if (stateChanged)
                    {
                        StateChanged?.Invoke();
                    }
                });

                foreach (var device in Devices.Where(device => device.IsPaired).ToArray())
                {
                    await RefreshDeviceFilesAsync(device, cancellationToken);
                }
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                // Individual device errors are represented by its status and retried next cycle.
            }
        }
    }

    private async Task RefreshDeviceFilesAsync(
        RemoteDevice device,
        CancellationToken cancellationToken)
    {
        var pairing = FindPairing(device.Id);
        if (pairing is null || !await _refreshGate.WaitAsync(0, cancellationToken))
        {
            return;
        }

        try
        {
            var files = await _client.ListAsync(device, pairing.TokenToRemote, cancellationToken);
            IReadOnlyList<RemoteClipboardItem> clipboardItems = [];
            try
            {
                clipboardItems = await _client.ListClipboardAsync(
                    device,
                    pairing.TokenToRemote,
                    cancellationToken);
            }
            catch
            {
                // Clipboard Shelf was added after the original file protocol.
                // Keep file browsing available while the other device is upgraded.
            }

            await OnUiAsync(() =>
            {
                device.LastSeenUtc = DateTimeOffset.UtcNow;
                if (device.IsOnline && device.Status == "Online"
                    && device.Files.SequenceEqual(files) && device.ClipboardItems.SequenceEqual(clipboardItems)) return;
                device.Files.Clear();
                foreach (var file in files)
                {
                    device.Files.Add(file);
                }

                device.ClipboardItems.Clear();
                foreach (var item in clipboardItems)
                {
                    device.ClipboardItems.Add(item);
                }

                device.Status = "Online";
                device.IsOnline = true;
                StateChanged?.Invoke();
            });
        }
        catch
        {
            await OnUiAsync(() =>
            {
                if (!device.IsOnline && device.Status == "Connection failed") return;
                device.IsOnline = false;
                device.Status = "Connection failed";
                StateChanged?.Invoke();
            });
        }
        finally
        {
            _refreshGate.Release();
        }
    }

    private PairedDevice? FindPairing(string remoteId) =>
        _state.PairedDevices.FirstOrDefault(device => device.DeviceId == remoteId);

    private async Task CleanupExpiredSnapshotsAsync(CancellationToken cancellationToken)
    {
        IReadOnlyList<SharedFile> expired = [];
        await OnUiAsync(async () =>
        {
            expired = await _shelf!.RemoveExpiredAsync(
                DateTimeOffset.UtcNow,
                cancellationToken);
        });

        if (expired.Count == 0)
        {
            return;
        }

        Notice?.Invoke(expired.Count == 1
            ? $"{expired[0].Name} 的共享已到期，原文件保持完整。"
            : $"{expired.Count} 项共享已到期，原文件保持完整。");
        StateChanged?.Invoke();
    }

    private string GetPairCode()
    {
        if (DateTimeOffset.UtcNow >= _pairCodeExpiresUtc)
        {
            GeneratePairCode();
        }

        return _pairCode;
    }

    private void GeneratePairCode()
    {
        _pairCode = RandomNumberGenerator.GetInt32(0, 1_000_000).ToString("D6");
        _pairCodeExpiresUtc = DateTimeOffset.UtcNow.AddMinutes(5);
        StateChanged?.Invoke();
    }

    private Task OnUiAsync(Action action) =>
        _dispatcher is null ? RunInline(action) : _dispatcher.InvokeAsync(action);

    private Task OnUiAsync(Func<Task> action) =>
        _dispatcher is null ? action() : _dispatcher.InvokeAsync(action);

    private static Task RunInline(Action action)
    {
        action();
        return Task.CompletedTask;
    }

    private static string NormalizeFingerprint(string fingerprint) =>
        fingerprint.Replace(":", "", StringComparison.Ordinal).ToUpperInvariant();

    public async ValueTask DisposeAsync()
    {
        _shutdown.Cancel();
        if (_expiration is not null)
        {
            await _expiration.DisposeAsync();
        }

        await OverwriteProtection.DisposeAsync();
        await ClipboardShelf.DisposeAsync();

        if (_refreshTask is not null)
        {
            try
            {
                await _refreshTask;
            }
            catch (OperationCanceledException)
            {
            }
        }

        if (_discovery is not null)
        {
            await _discovery.DisposeAsync();
        }

        if (_server is not null)
        {
            await _server.DisposeAsync();
        }

        _refreshGate.Dispose();
        _shutdown.Dispose();
    }
}
