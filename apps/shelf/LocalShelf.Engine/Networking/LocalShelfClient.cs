using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Models;
using LocalShelf.Services;

namespace LocalShelf.Networking;

public sealed class LocalShelfClient
{
    private static readonly TimeSpan ConnectTimeout = TimeSpan.FromSeconds(10);
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private readonly DiagnosticLog? _diagnostics;

    public LocalShelfClient(DiagnosticLog? diagnostics = null)
    {
        _diagnostics = diagnostics;
    }

    public async Task<WireResponse> PairAsync(
        RemoteDevice remote,
        AppState localState,
        string code,
        string tokenForTarget,
        string localFingerprint,
        CancellationToken cancellationToken)
    {
        try
        {
            using var client = await ConnectAsync(remote, cancellationToken);
            await WireProtocol.WriteAsync(client.Stream, new WireRequest
            {
                Command = "pair",
                Code = code,
                DeviceId = localState.DeviceId,
                DeviceName = localState.DeviceName,
                TokenForTarget = tokenForTarget,
                CertificateFingerprint = localFingerprint
            }, cancellationToken);
            return await WireProtocol.ReadAsync<WireResponse>(
                client.Stream,
                cancellationToken);
        }
        catch (Exception exception)
        {
            if (_diagnostics is not null)
            {
                await _diagnostics.WriteAsync(
                    "client-pair",
                    exception,
                    CancellationToken.None);
            }

            throw new IOException(
                "The secure connection to the other computer failed. " +
                "Open Settings > Diagnostics to view the LocalShelf log.",
                exception);
        }
    }

    public async Task<IReadOnlyList<RemoteFile>> ListAsync(
        RemoteDevice remote,
        string token,
        CancellationToken cancellationToken)
    {
        using var client = await ConnectAsync(remote, cancellationToken);
        await WireProtocol.WriteAsync(client.Stream, new WireRequest
        {
            Command = "list",
            Token = token
        }, cancellationToken);
        var response = await WireProtocol.ReadAsync<WireResponse>(client.Stream, cancellationToken);
        if (!response.Ok)
        {
            throw new InvalidOperationException(response.Error ?? "The remote shelf could not be read.");
        }

        if (response.Payload is not JsonElement payload)
        {
            return [];
        }

        return payload.Deserialize<RemoteFile[]>(JsonOptions) ?? [];
    }

    public async Task<string> DownloadToVerifiedTemporaryAsync(
        RemoteDevice remote,
        RemoteFile file,
        string token,
        string destinationPath,
        IProgress<(long Bytes, double BytesPerSecond)> progress,
        CancellationToken cancellationToken) =>
        await DownloadToVerifiedTemporaryAsync(
            "pull",
            file.Id,
            file.Size,
            file.Sha256,
            remote,
            token,
            destinationPath,
            progress,
            cancellationToken);

    public async Task<IReadOnlyList<RemoteClipboardItem>> ListClipboardAsync(
        RemoteDevice remote,
        string token,
        CancellationToken cancellationToken)
    {
        using var client = await ConnectAsync(remote, cancellationToken);
        await WireProtocol.WriteAsync(client.Stream, new WireRequest
        {
            Command = "clipboard-list",
            Token = token
        }, cancellationToken);
        var response = await WireProtocol.ReadAsync<WireResponse>(
            client.Stream,
            cancellationToken);
        if (!response.Ok)
        {
            throw new InvalidOperationException(
                response.Error ?? "The remote clipboard shelf could not be read.");
        }

        return response.Payload is JsonElement payload
            ? payload.Deserialize<RemoteClipboardItem[]>(JsonOptions) ?? []
            : [];
    }

    public Task<string> DownloadClipboardImageAsync(
        RemoteDevice remote,
        RemoteClipboardItem item,
        string token,
        string destinationPath,
        IProgress<(long Bytes, double BytesPerSecond)> progress,
        CancellationToken cancellationToken) =>
        DownloadToVerifiedTemporaryAsync(
            "clipboard-pull",
            item.Id,
            item.Size,
            item.Sha256
            ?? throw new InvalidDataException("Clipboard image has no SHA-256."),
            remote,
            token,
            destinationPath,
            progress,
            cancellationToken);

    private async Task<string> DownloadToVerifiedTemporaryAsync(
        string command,
        string itemId,
        long itemSize,
        string itemSha256,
        RemoteDevice remote,
        string token,
        string destinationPath,
        IProgress<(long Bytes, double BytesPerSecond)> progress,
        CancellationToken cancellationToken)
    {
        TransferContract.ValidateMetadata(itemSize, itemSha256);

        var partPath = destinationPath + ".localshelf.part";
        var offset = File.Exists(partPath) ? new FileInfo(partPath).Length : 0;
        if (offset > itemSize)
        {
            File.Delete(partPath);
            offset = 0;
        }

        using var client = await ConnectAsync(remote, cancellationToken);
        await WireProtocol.WriteAsync(client.Stream, new WireRequest
        {
            Command = command,
            Token = token,
            FileId = itemId,
            Offset = offset
        }, cancellationToken);
        var response = await WireProtocol.ReadAsync<WireResponse>(client.Stream, cancellationToken);
        if (!response.Ok)
        {
            throw new InvalidOperationException(response.Error ?? "The file could not be downloaded.");
        }

        TransferContract.ValidateResponseLength(
            itemSize,
            offset,
            response.RemainingBytes);

        await using (var output = new FileStream(
            partPath,
            FileMode.Append,
            FileAccess.Write,
            FileShare.None,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.WriteThrough))
        {
            var buffer = new byte[1024 * 1024];
            var remaining = response.RemainingBytes;
            var totalReceived = offset;
            var intervalBytes = 0L;
            var stopwatch = Stopwatch.StartNew();
            while (remaining > 0)
            {
                var requested = (int)Math.Min(buffer.Length, remaining);
                var read = await client.Stream.ReadAsync(buffer.AsMemory(0, requested), cancellationToken);
                if (read == 0)
                {
                    throw new EndOfStreamException("The source computer disconnected.");
                }

                await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
                remaining -= read;
                totalReceived += read;
                intervalBytes += read;
                if (stopwatch.ElapsedMilliseconds >= 250)
                {
                    var speed = intervalBytes / stopwatch.Elapsed.TotalSeconds;
                    progress.Report((totalReceived, speed));
                    intervalBytes = 0;
                    stopwatch.Restart();
                }
            }

            await output.FlushAsync(cancellationToken);
            progress.Report((totalReceived, 0));
        }

        if (new FileInfo(partPath).Length != itemSize)
        {
            throw new InvalidDataException(
                "The downloaded file length does not match the shared item.");
        }

        string actualHash;
        await using (var verifyStream = new FileStream(
            partPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan))
        {
            actualHash = Convert.ToHexString(
                    await SHA256.HashDataAsync(verifyStream, cancellationToken))
                .ToLowerInvariant();
        }

        if (!string.Equals(actualHash, itemSha256, StringComparison.OrdinalIgnoreCase))
        {
            File.Delete(partPath);
            throw new InvalidDataException("Integrity verification failed. The partial download was removed.");
        }

        return partPath;
    }

    private static async Task<ConnectedClient> ConnectAsync(
        RemoteDevice remote,
        CancellationToken cancellationToken)
    {
        if (remote.Port is < IPEndPoint.MinPort or > IPEndPoint.MaxPort
            || string.IsNullOrWhiteSpace(remote.Address)
            || string.IsNullOrWhiteSpace(remote.CertificateFingerprint)
            || !IsSha256(NormalizeFingerprint(remote.CertificateFingerprint)))
        {
            throw new InvalidDataException("The remote device endpoint is invalid.");
        }

        using var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken);
        connectTimeout.CancelAfter(ConnectTimeout);
        var tcp = new TcpClient();
        await tcp.ConnectAsync(
            remote.Address,
            remote.Port,
            connectTimeout.Token);
        var expectedFingerprint = NormalizeFingerprint(remote.CertificateFingerprint);
        var ssl = new SslStream(tcp.GetStream(), false, (_, certificate, _, _) =>
        {
            if (certificate is null)
            {
                return false;
            }

            using var remoteCertificate = new X509Certificate2(certificate);
            var actual = NormalizeFingerprint(
                remoteCertificate.GetCertHashString(HashAlgorithmName.SHA256));
            return string.Equals(actual, expectedFingerprint, StringComparison.Ordinal);
        });

        try
        {
            await ssl.AuthenticateAsClientAsync(new SslClientAuthenticationOptions
            {
                TargetHost = "LocalShelf",
                EnabledSslProtocols = SslProtocols.None,
                CertificateRevocationCheckMode = X509RevocationMode.NoCheck
            }, connectTimeout.Token);
            return new ConnectedClient(tcp, ssl);
        }
        catch
        {
            await ssl.DisposeAsync();
            tcp.Dispose();
            throw;
        }
    }

    private static string NormalizeFingerprint(string fingerprint) =>
        fingerprint.Replace(":", "", StringComparison.Ordinal).ToUpperInvariant();

    private static bool IsSha256(string value) =>
        value.Length == 64
        && value.All(character =>
            character is >= '0' and <= '9'
                or >= 'a' and <= 'f'
                or >= 'A' and <= 'F');

    private sealed class ConnectedClient(TcpClient tcp, SslStream stream) : IDisposable
    {
        public SslStream Stream { get; } = stream;

        public void Dispose()
        {
            Stream.Dispose();
            tcp.Dispose();
        }
    }
}
