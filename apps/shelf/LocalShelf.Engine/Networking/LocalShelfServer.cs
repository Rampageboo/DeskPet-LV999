using System.Collections.Concurrent;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Models;
using LocalShelf.Services;

namespace LocalShelf.Networking;

public sealed class LocalShelfServer : IAsyncDisposable
{
    private const int MaximumConcurrentConnections = 32;
    private const int MaximumConnectionsPerAddress = 8;
    private static readonly TimeSpan TlsHandshakeTimeout = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan RequestReadTimeout = TimeSpan.FromSeconds(15);

    private readonly AppState _state;
    private readonly AppStorage _storage;
    private readonly FileShelfService _shelf;
    private readonly ClipboardShelfService? _clipboard;
    private readonly X509Certificate2 _certificate;
    private readonly Func<string> _getPairCode;
    private readonly Action? _onPairSucceeded;
    private readonly DiagnosticLog? _diagnostics;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly SemaphoreSlim _stateGate = new(1, 1);
    private readonly SemaphoreSlim _connectionSlots =
        new(MaximumConcurrentConnections, MaximumConcurrentConnections);
    private readonly object _connectionCountGate = new();
    private readonly Dictionary<IPAddress, int> _connectionsByAddress = [];
    private readonly ConcurrentDictionary<int, Task> _clientTasks = [];
    private readonly PairingAttemptLimiter _pairingAttempts = new();
    private int _nextClientTaskId;
    private TcpListener? _listener;
    private Task? _acceptTask;

    public LocalShelfServer(
        AppState state,
        AppStorage storage,
        FileShelfService shelf,
        X509Certificate2 certificate,
        Func<string> getPairCode,
        Action? onPairSucceeded = null,
        ClipboardShelfService? clipboard = null,
        DiagnosticLog? diagnostics = null)
    {
        _state = state;
        _storage = storage;
        _shelf = shelf;
        _certificate = certificate;
        _getPairCode = getPairCode;
        _onPairSucceeded = onPairSucceeded;
        _clipboard = clipboard;
        _diagnostics = diagnostics;
    }

    public int Port { get; private set; }

    public void Start(int preferredPort = 43621)
    {
        try
        {
            _listener = new TcpListener(IPAddress.Any, preferredPort);
            _listener.Start();
        }
        catch (SocketException)
        {
            _listener = new TcpListener(IPAddress.Any, 0);
            _listener.Start();
        }

        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _acceptTask = AcceptLoopAsync(_shutdown.Token);
    }

    private async Task AcceptLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                var client = await _listener!.AcceptTcpClientAsync(cancellationToken);
                var remoteAddress =
                    (client.Client.RemoteEndPoint as IPEndPoint)?.Address
                    ?? IPAddress.None;
                if (!TryAcquireConnection(remoteAddress))
                {
                    client.Dispose();
                    continue;
                }

                var taskId = Interlocked.Increment(ref _nextClientTaskId);
                var task = HandleClientAndReleaseAsync(
                    client,
                    remoteAddress,
                    cancellationToken);
                _clientTasks[taskId] = task;
                _ = task.ContinueWith(
                    completedTask =>
                    {
                        _clientTasks.TryRemove(taskId, out _);
                        _ = completedTask.Exception;
                    },
                    CancellationToken.None,
                    TaskContinuationOptions.ExecuteSynchronously,
                    TaskScheduler.Default);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                await Task.Delay(250, cancellationToken);
            }
        }
    }

    private async Task HandleClientAndReleaseAsync(
        TcpClient client,
        IPAddress remoteAddress,
        CancellationToken cancellationToken)
    {
        try
        {
            await HandleClientAsync(client, remoteAddress, cancellationToken);
        }
        finally
        {
            ReleaseConnection(remoteAddress);
        }
    }

    private async Task HandleClientAsync(
        TcpClient client,
        IPAddress remoteAddress,
        CancellationToken cancellationToken)
    {
        using (client)
        await using (var ssl = new SslStream(client.GetStream(), false))
        {
            var authenticated = false;
            try
            {
                using var handshakeTimeout =
                    CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                handshakeTimeout.CancelAfter(TlsHandshakeTimeout);
                await ssl.AuthenticateAsServerAsync(new SslServerAuthenticationOptions
                {
                    ServerCertificate = _certificate,
                    EnabledSslProtocols = SslProtocols.None,
                    ClientCertificateRequired = false,
                    CertificateRevocationCheckMode = X509RevocationMode.NoCheck
                }, handshakeTimeout.Token);
                authenticated = true;

                using var requestTimeout =
                    CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                requestTimeout.CancelAfter(RequestReadTimeout);
                var request = await WireProtocol.ReadAsync<WireRequest>(
                    ssl,
                    requestTimeout.Token);
                switch (request.Command)
                {
                    case "pair":
                        await HandlePairAsync(
                            ssl,
                            request,
                            remoteAddress,
                            cancellationToken);
                        break;
                    case "list":
                        await HandleListAsync(ssl, request, cancellationToken);
                        break;
                    case "pull":
                        await HandlePullAsync(ssl, request, cancellationToken);
                        break;
                    case "clipboard-list":
                        await HandleClipboardListAsync(ssl, request, cancellationToken);
                        break;
                    case "clipboard-pull":
                        await HandleClipboardPullAsync(ssl, request, cancellationToken);
                        break;
                    default:
                        await WireProtocol.WriteAsync(
                            ssl,
                            new WireResponse { Ok = false, Error = "Unknown command." },
                            cancellationToken);
                        break;
                }
            }
            catch (Exception exception) when (
                exception is not OperationCanceledException
                || !cancellationToken.IsCancellationRequested)
            {
                if (_diagnostics is not null)
                {
                    await _diagnostics.WriteAsync(
                        authenticated ? "server-request" : "server-tls",
                        exception,
                        CancellationToken.None);
                }

                if (authenticated)
                {
                    await TryWriteFailureAsync(ssl, cancellationToken);
                }
            }
        }
    }

    private static async Task TryWriteFailureAsync(
        SslStream ssl,
        CancellationToken cancellationToken)
    {
        try
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse
                {
                    Ok = false,
                    Error = "The other computer could not finish the request. " +
                            "Open Settings > Diagnostics to view the LocalShelf log."
                },
                cancellationToken);
        }
        catch
        {
            // The connection may already be gone.
        }
    }

    private async Task HandlePairAsync(
        SslStream ssl,
        WireRequest request,
        IPAddress remoteAddress,
        CancellationToken cancellationToken)
    {
        var nowUtc = DateTimeOffset.UtcNow;
        if (!_pairingAttempts.CanAttempt(remoteAddress, nowUtc, out _))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse
                {
                    Ok = false,
                    Error = "Too many pairing attempts. Wait two minutes and try again."
                },
                cancellationToken);
            return;
        }

        if (!IsValidPairRequest(request)
            || !SecureEquals(request.Code!, _getPairCode()))
        {
            _pairingAttempts.RecordFailure(remoteAddress, nowUtc);

            await Task.Delay(TimeSpan.FromMilliseconds(300), cancellationToken);
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "The pairing code is invalid or expired." },
                cancellationToken);
            return;
        }

        _pairingAttempts.RecordSuccess(remoteAddress);
        var tokenForRequester = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        await _stateGate.WaitAsync(cancellationToken);
        try
        {
            await _storage.UpdateStateAsync(
                _state,
                state =>
                {
                    state.PairedDevices.RemoveAll(
                        device => device.DeviceId == request.DeviceId);
                    state.PairedDevices.Add(new PairedDevice
                    {
                        DeviceId = request.DeviceId!,
                        DeviceName = request.DeviceName!,
                        TokenToRemote = request.TokenForTarget!,
                        TokenFromRemote = tokenForRequester,
                        CertificateFingerprint =
                            NormalizeFingerprint(request.CertificateFingerprint!)
                    });
                },
                cancellationToken);
        }
        finally
        {
            _stateGate.Release();
        }

        await WireProtocol.WriteAsync(ssl, new WireResponse
        {
            Ok = true,
            DeviceId = _state.DeviceId,
            DeviceName = _state.DeviceName,
            CertificateFingerprint = NormalizeFingerprint(_certificate.GetCertHashString(HashAlgorithmName.SHA256)),
            AccessToken = tokenForRequester
        }, cancellationToken);
        _onPairSucceeded?.Invoke();
    }

    private async Task HandleListAsync(
        SslStream ssl,
        WireRequest request,
        CancellationToken cancellationToken)
    {
        if (!IsAuthorized(request.Token))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "This device is not paired." },
                cancellationToken);
            return;
        }

        var nowUtc = DateTimeOffset.UtcNow;
        var files = _shelf.Files
            .Where(file => nowUtc < file.ExpiresAtUtc)
            .Select(file => new RemoteFile
            {
                Id = file.Id,
                Name = file.Name,
                Size = file.Size,
                Sha256 = file.Sha256,
                SharedAtUtc = file.SharedAtUtc,
                ExpiresAtUtc = file.ExpiresAtUtc,
                Kind = file.Kind,
                WorkspaceId = file.WorkspaceId,
                RelativePath = file.RelativePath
            })
            .ToArray();
        await WireProtocol.WriteAsync(
            ssl,
            new WireResponse { Ok = true, Payload = files },
            cancellationToken);
    }

    private async Task HandlePullAsync(
        SslStream ssl,
        WireRequest request,
        CancellationToken cancellationToken)
    {
        if (!IsAuthorized(request.Token))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "This device is not paired." },
                cancellationToken);
            return;
        }

        var file = request.FileId is null
            ? null
            : _shelf.FindAvailable(request.FileId, DateTimeOffset.UtcNow);
        if (file is null || !File.Exists(file.StoredPath))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "The file is no longer available." },
                cancellationToken);
            return;
        }

        var offset = Math.Clamp(request.Offset, 0, file.Size);
        await WireProtocol.WriteAsync(
            ssl,
            new WireResponse { Ok = true, RemainingBytes = file.Size - offset },
            cancellationToken);

        await using var input = new FileStream(
            file.StoredPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read | FileShare.Delete,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        input.Seek(offset, SeekOrigin.Begin);
        await CopyExactlyAsync(
            input,
            ssl,
            file.Size - offset,
            cancellationToken);
        await ssl.FlushAsync(cancellationToken);
    }

    private async Task HandleClipboardListAsync(
        SslStream ssl,
        WireRequest request,
        CancellationToken cancellationToken)
    {
        if (!IsAuthorized(request.Token))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "This device is not paired." },
                cancellationToken);
            return;
        }

        var nowUtc = DateTimeOffset.UtcNow;
        var items = _clipboard?.Items
            .Where(item => nowUtc < item.ExpiresAtUtc)
            .Select(item => new RemoteClipboardItem
            {
                Id = item.Id,
                Kind = item.Kind,
                DisplayName = item.DisplayName,
                Text = item.Text,
                Size = item.Size,
                Sha256 = item.Sha256,
                ExpiresAtUtc = item.ExpiresAtUtc
            })
            .ToArray()
            ?? [];
        await WireProtocol.WriteAsync(
            ssl,
            new WireResponse { Ok = true, Payload = items },
            cancellationToken);
    }

    private async Task HandleClipboardPullAsync(
        SslStream ssl,
        WireRequest request,
        CancellationToken cancellationToken)
    {
        if (!IsAuthorized(request.Token))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse { Ok = false, Error = "This device is not paired." },
                cancellationToken);
            return;
        }

        var item = request.FileId is null
            ? null
            : _clipboard?.FindAvailable(request.FileId, DateTimeOffset.UtcNow);
        if (item is null
            || item.Kind != ClipboardShelfItemKind.Image
            || item.StoredPath is null
            || !File.Exists(item.StoredPath))
        {
            await WireProtocol.WriteAsync(
                ssl,
                new WireResponse
                {
                    Ok = false,
                    Error = "The clipboard image is no longer available."
                },
                cancellationToken);
            return;
        }

        var offset = Math.Clamp(request.Offset, 0, item.Size);
        await WireProtocol.WriteAsync(
            ssl,
            new WireResponse { Ok = true, RemainingBytes = item.Size - offset },
            cancellationToken);
        await using var input = new FileStream(
            item.StoredPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read | FileShare.Delete,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        input.Seek(offset, SeekOrigin.Begin);
        await CopyExactlyAsync(
            input,
            ssl,
            item.Size - offset,
            cancellationToken);
        await ssl.FlushAsync(cancellationToken);
    }

    private static async Task CopyExactlyAsync(
        Stream source,
        Stream destination,
        long byteCount,
        CancellationToken cancellationToken)
    {
        if (byteCount < 0 || byteCount > TransferContract.MaximumTransferBytes)
        {
            throw new InvalidDataException("The stored item has an invalid size.");
        }

        var buffer = new byte[1024 * 1024];
        var remaining = byteCount;
        while (remaining > 0)
        {
            var read = await source.ReadAsync(
                buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining)),
                cancellationToken);
            if (read == 0)
            {
                throw new EndOfStreamException(
                    "The stored item ended before its advertised size.");
            }

            await destination.WriteAsync(
                buffer.AsMemory(0, read),
                cancellationToken);
            remaining -= read;
        }
    }

    private bool IsAuthorized(string? token)
    {
        if (string.IsNullOrWhiteSpace(token))
        {
            return false;
        }

        var candidate = System.Text.Encoding.UTF8.GetBytes(token);
        return _state.PairedDevices.Any(device =>
        {
            var expected = System.Text.Encoding.UTF8.GetBytes(device.TokenFromRemote);
            return candidate.Length == expected.Length
                && CryptographicOperations.FixedTimeEquals(candidate, expected);
        });
    }

    private static string NormalizeFingerprint(string fingerprint) =>
        fingerprint.Replace(":", "", StringComparison.Ordinal).ToUpperInvariant();

    private static bool IsValidPairRequest(WireRequest request) =>
        request.Code is { Length: 6 }
        && request.Code.All(char.IsDigit)
        && request.DeviceId is not null
        && Guid.TryParseExact(request.DeviceId, "N", out _)
        && request.DeviceName is { Length: > 0 and <= 128 }
        && !string.IsNullOrWhiteSpace(request.DeviceName)
        && !request.DeviceName.Any(char.IsControl)
        && request.TokenForTarget is not null
        && IsHex(request.TokenForTarget, 64)
        && request.CertificateFingerprint is not null
        && IsHex(NormalizeFingerprint(request.CertificateFingerprint), 64);

    private static bool SecureEquals(string candidate, string expected)
    {
        var candidateBytes = System.Text.Encoding.ASCII.GetBytes(candidate);
        var expectedBytes = System.Text.Encoding.ASCII.GetBytes(expected);
        return candidateBytes.Length == expectedBytes.Length
            && CryptographicOperations.FixedTimeEquals(candidateBytes, expectedBytes);
    }

    private static bool IsHex(string value, int expectedLength) =>
        value.Length == expectedLength
        && value.All(character =>
            character is >= '0' and <= '9'
                or >= 'a' and <= 'f'
                or >= 'A' and <= 'F');

    private bool TryAcquireConnection(IPAddress address)
    {
        if (!_connectionSlots.Wait(0))
        {
            return false;
        }

        lock (_connectionCountGate)
        {
            _connectionsByAddress.TryGetValue(address, out var current);
            if (current < MaximumConnectionsPerAddress)
            {
                _connectionsByAddress[address] = current + 1;
                return true;
            }
        }

        _connectionSlots.Release();
        return false;
    }

    private void ReleaseConnection(IPAddress address)
    {
        ReleaseAddress(address);
        _connectionSlots.Release();
    }

    private void ReleaseAddress(IPAddress address)
    {
        lock (_connectionCountGate)
        {
            if (!_connectionsByAddress.TryGetValue(address, out var current))
            {
                return;
            }

            if (current <= 1)
            {
                _connectionsByAddress.Remove(address);
            }
            else
            {
                _connectionsByAddress[address] = current - 1;
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        _shutdown.Cancel();
        _listener?.Stop();
        if (_acceptTask is not null)
        {
            try
            {
                await _acceptTask;
            }
            catch (OperationCanceledException)
            {
            }
        }

        var clientTasks = _clientTasks.Values.ToArray();
        if (clientTasks.Length > 0)
        {
            try
            {
                await Task.WhenAll(clientTasks);
            }
            catch (OperationCanceledException) when (_shutdown.IsCancellationRequested)
            {
            }
        }

        _certificate.Dispose();
        _shutdown.Dispose();
        _stateGate.Dispose();
        _connectionSlots.Dispose();
    }
}
