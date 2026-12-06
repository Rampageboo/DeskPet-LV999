using System.Buffers.Binary;
using System.IO;
using System.Text.Json;

namespace LocalShelf.Networking;

public sealed class WireRequest
{
    public required string Command { get; init; }
    public string? Token { get; init; }
    public string? Code { get; init; }
    public string? DeviceId { get; init; }
    public string? DeviceName { get; init; }
    public string? CertificateFingerprint { get; init; }
    public string? TokenForTarget { get; init; }
    public string? FileId { get; init; }
    public long Offset { get; init; }
}

public sealed class WireResponse
{
    public bool Ok { get; init; }
    public string? Error { get; init; }
    public string? DeviceId { get; init; }
    public string? DeviceName { get; init; }
    public string? CertificateFingerprint { get; init; }
    public string? AccessToken { get; init; }
    public long RemainingBytes { get; init; }
    public object? Payload { get; init; }
}

public static class WireProtocol
{
    private const int MaxMessageBytes = 1024 * 1024;
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase
    };

    public static async Task WriteAsync<T>(
        Stream stream,
        T value,
        CancellationToken cancellationToken = default)
    {
        var payload = JsonSerializer.SerializeToUtf8Bytes(value, Options);
        if (payload.Length > MaxMessageBytes)
        {
            throw new InvalidDataException("Protocol message is too large.");
        }

        var header = new byte[4];
        BinaryPrimitives.WriteInt32BigEndian(header, payload.Length);
        await stream.WriteAsync(header, cancellationToken);
        await stream.WriteAsync(payload, cancellationToken);
        await stream.FlushAsync(cancellationToken);
    }

    public static async Task<T> ReadAsync<T>(
        Stream stream,
        CancellationToken cancellationToken = default)
    {
        var header = new byte[4];
        await ReadExactlyAsync(stream, header, cancellationToken);
        var length = BinaryPrimitives.ReadInt32BigEndian(header);
        if (length <= 0 || length > MaxMessageBytes)
        {
            throw new InvalidDataException("Invalid protocol message length.");
        }

        var payload = new byte[length];
        await ReadExactlyAsync(stream, payload, cancellationToken);
        return JsonSerializer.Deserialize<T>(payload, Options)
            ?? throw new InvalidDataException("Protocol message could not be decoded.");
    }

    private static async Task ReadExactlyAsync(
        Stream stream,
        Memory<byte> buffer,
        CancellationToken cancellationToken)
    {
        var offset = 0;
        while (offset < buffer.Length)
        {
            var read = await stream.ReadAsync(buffer[offset..], cancellationToken);
            if (read == 0)
            {
                throw new EndOfStreamException();
            }

            offset += read;
        }
    }
}
