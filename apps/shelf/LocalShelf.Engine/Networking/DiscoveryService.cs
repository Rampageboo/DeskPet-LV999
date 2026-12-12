using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json;
using LocalShelf.Models;

namespace LocalShelf.Networking;

public sealed class DiscoveryMessage
{
    public required string DeviceId { get; init; }
    public required string DeviceName { get; init; }
    public required int Port { get; init; }
    public required string CertificateFingerprint { get; init; }
}

public sealed class DiscoveryService : IAsyncDisposable
{
    private const int DiscoveryPort = 43620;
    private const int MaximumAdvertisementBytes = 4096;
    private const int MaximumObservedDevices = 256;
    private static readonly TimeSpan ObservationLifetime = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan MinimumNotificationInterval =
        TimeSpan.FromMilliseconds(250);
    private static readonly IPAddress MulticastAddress = IPAddress.Parse("239.255.43.62");
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    private readonly DiscoveryMessage _local;
    private readonly byte[] _announcement;
    private IPEndPoint[] _destinations = [];
    private int _networkGeneration;
    private int _cachedGeneration = -1;
    private long _addressRefresh;
    private readonly CancellationTokenSource _shutdown = new();
    private readonly SemaphoreSlim _sendGate = new(1, 1);
    private readonly object _observationGate = new();
    private readonly Dictionary<string, DateTimeOffset> _observations = [];
    private UdpClient? _receiver;
    private UdpClient? _sender;
    private Task? _receiveTask;
    private Task? _announceTask;

    public DiscoveryService(DiscoveryMessage local)
    {
        _local = local;
        _announcement = JsonSerializer.SerializeToUtf8Bytes(local, JsonOptions);
    }

    private void NetworkChanged(object? sender, EventArgs e) => Interlocked.Increment(ref _networkGeneration);

    public event Action<RemoteDevice>? DeviceSeen;

    public void Start()
    {
        _receiver = new UdpClient(AddressFamily.InterNetwork);
        _receiver.Client.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, true);
        _receiver.ExclusiveAddressUse = false;
        _receiver.Client.Bind(new IPEndPoint(IPAddress.Any, DiscoveryPort));
        try
        {
            _receiver.JoinMulticastGroup(MulticastAddress);
        }
        catch (SocketException)
        {
            // Some VPN and Wi-Fi adapters reject multicast membership.
            // Directed IPv4 broadcast remains available as a discovery fallback.
        }

        _sender = new UdpClient(AddressFamily.InterNetwork);
        _sender.EnableBroadcast = true;
        _sender.MulticastLoopback = true;
        _sender.Ttl = 1;

        NetworkChange.NetworkAddressChanged += NetworkChanged;
        _receiveTask = ReceiveLoopAsync(_shutdown.Token);
        _announceTask = AnnounceLoopAsync(_shutdown.Token);
    }

    private async Task AnnounceLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                await AnnounceNowAsync(cancellationToken);
                await Task.Delay(TimeSpan.FromSeconds(2), cancellationToken);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                await Task.Delay(TimeSpan.FromSeconds(3), cancellationToken);
            }
        }
    }

    public async Task AnnounceNowAsync(CancellationToken cancellationToken = default)
    {
        if (_sender is null)
        {
            return;
        }

        await _sendGate.WaitAsync(cancellationToken);
        try
        {
            // Preserve the two-second discovery cadence without enumerating all
            // adapters on every packet. A network change invalidates the cache immediately.
            var generation = Volatile.Read(ref _networkGeneration);
            if (generation != _cachedGeneration || Environment.TickCount64 >= _addressRefresh)
            {
                _destinations = GetAnnouncementAddresses().Select(ip => new IPEndPoint(ip, DiscoveryPort)).ToArray();
                _cachedGeneration = generation;
                _addressRefresh = Environment.TickCount64 + 60_000;
            }
            foreach (var destination in _destinations)
            {
                try
                {
                    await _sender.SendAsync(
                        _announcement,
                        destination,
                        cancellationToken);
                }
                catch (SocketException)
                {
                    // One adapter can fail while another valid LAN adapter succeeds.
                }
            }
        }
        finally
        {
            _sendGate.Release();
        }
    }

    internal static IReadOnlyList<IPAddress> GetAnnouncementAddresses()
    {
        var addresses = new HashSet<IPAddress>
        {
            MulticastAddress,
            IPAddress.Broadcast
        };

        foreach (var networkInterface in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (networkInterface.OperationalStatus != OperationalStatus.Up ||
                networkInterface.NetworkInterfaceType is NetworkInterfaceType.Loopback
                    or NetworkInterfaceType.Tunnel)
            {
                continue;
            }

            foreach (var unicast in networkInterface.GetIPProperties().UnicastAddresses)
            {
                if (unicast.Address.AddressFamily != AddressFamily.InterNetwork ||
                    unicast.IPv4Mask is null)
                {
                    continue;
                }

                var addressBytes = unicast.Address.GetAddressBytes();
                var maskBytes = unicast.IPv4Mask.GetAddressBytes();
                var broadcastBytes = new byte[4];
                for (var index = 0; index < broadcastBytes.Length; index++)
                {
                    broadcastBytes[index] = (byte)(addressBytes[index] | ~maskBytes[index]);
                }

                addresses.Add(new IPAddress(broadcastBytes));
            }
        }

        return addresses.ToArray();
    }

    private async Task ReceiveLoopAsync(CancellationToken cancellationToken)
    {
        while (!cancellationToken.IsCancellationRequested)
        {
            try
            {
                var result = await _receiver!.ReceiveAsync(cancellationToken);
                if (result.Buffer.Length > MaximumAdvertisementBytes)
                {
                    continue;
                }

                var message = JsonSerializer.Deserialize<DiscoveryMessage>(result.Buffer, JsonOptions);
                var nowUtc = DateTimeOffset.UtcNow;
                if (!IsValidAdvertisement(message)
                    || message!.DeviceId == _local.DeviceId
                    || !ShouldNotify(message.DeviceId, nowUtc))
                {
                    continue;
                }

                DeviceSeen?.Invoke(new RemoteDevice
                {
                    Id = message.DeviceId,
                    Name = message.DeviceName,
                    Address = result.RemoteEndPoint.Address.ToString(),
                    Port = message.Port,
                    CertificateFingerprint = message.CertificateFingerprint,
                    LastSeenUtc = nowUtc,
                    IsOnline = true
                });
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch
            {
                await Task.Delay(500, cancellationToken);
            }
        }
    }

    private bool ShouldNotify(string deviceId, DateTimeOffset nowUtc)
    {
        lock (_observationGate)
        {
            foreach (var stale in _observations
                         .Where(pair => nowUtc - pair.Value >= ObservationLifetime)
                         .Select(pair => pair.Key)
                         .ToArray())
            {
                _observations.Remove(stale);
            }

            if (_observations.TryGetValue(deviceId, out var lastSeen)
                && nowUtc - lastSeen < MinimumNotificationInterval)
            {
                return false;
            }

            if (!_observations.ContainsKey(deviceId)
                && _observations.Count >= MaximumObservedDevices)
            {
                return false;
            }

            _observations[deviceId] = nowUtc;
            return true;
        }
    }

    private static bool IsValidAdvertisement(DiscoveryMessage? message)
    {
        if (message is null
            || message.DeviceId is not { Length: 32 }
            || !Guid.TryParseExact(message.DeviceId, "N", out _)
            || message.DeviceName is not { Length: > 0 and <= 128 }
            || message.DeviceName.Any(char.IsControl)
            || message.CertificateFingerprint is not { Length: > 0 and <= 128 }
            || message.Port is < IPEndPoint.MinPort or > IPEndPoint.MaxPort)
        {
            return false;
        }

        var fingerprint = message.CertificateFingerprint
            .Replace(":", "", StringComparison.Ordinal);
        return fingerprint.Length == 64
            && fingerprint.All(character =>
                character is >= '0' and <= '9'
                    or >= 'a' and <= 'f'
                    or >= 'A' and <= 'F');
    }

    public async ValueTask DisposeAsync()
    {
        NetworkChange.NetworkAddressChanged -= NetworkChanged;
        _shutdown.Cancel();
        _receiver?.Dispose();
        _sender?.Dispose();
        if (_receiveTask is not null)
        {
            await IgnoreCancellationAsync(_receiveTask);
        }

        if (_announceTask is not null)
        {
            await IgnoreCancellationAsync(_announceTask);
        }

        _shutdown.Dispose();
        _sendGate.Dispose();
    }

    private static async Task IgnoreCancellationAsync(Task task)
    {
        try
        {
            await task;
        }
        catch (OperationCanceledException)
        {
        }
    }
}
