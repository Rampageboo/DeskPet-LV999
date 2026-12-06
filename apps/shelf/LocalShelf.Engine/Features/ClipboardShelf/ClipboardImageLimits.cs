using System.Buffers.Binary;

namespace LocalShelf.Features.ClipboardShelf;

public static class ClipboardImageLimits
{
    public const int MaximumDimension = 16_384;
    public const long MaximumPixels = 64L * 1024 * 1024;
    public const long MaximumEncodedBytes = 256L * 1024 * 1024;

    private static readonly byte[] PngSignature =
        [137, 80, 78, 71, 13, 10, 26, 10];

    public static void ValidateDimensions(int width, int height)
    {
        if (width <= 0
            || height <= 0
            || width > MaximumDimension
            || height > MaximumDimension
            || (long)width * height > MaximumPixels)
        {
            throw new InvalidDataException(
                "The clipboard image dimensions are too large.");
        }
    }

    public static void ValidatePngFile(string pngPath)
    {
        var info = new FileInfo(pngPath);
        if (!info.Exists || info.Length is < 24 or > MaximumEncodedBytes)
        {
            throw new InvalidDataException(
                "The clipboard PNG has an invalid encoded size.");
        }

        Span<byte> header = stackalloc byte[24];
        using var input = new FileStream(
            pngPath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read);
        input.ReadExactly(header);
        if (!header[..8].SequenceEqual(PngSignature)
            || BinaryPrimitives.ReadUInt32BigEndian(header[8..12]) != 13
            || !header[12..16].SequenceEqual("IHDR"u8))
        {
            throw new InvalidDataException(
                "The clipboard image is not a valid PNG.");
        }

        var width = BinaryPrimitives.ReadUInt32BigEndian(header[16..20]);
        var height = BinaryPrimitives.ReadUInt32BigEndian(header[20..24]);
        if (width > int.MaxValue || height > int.MaxValue)
        {
            throw new InvalidDataException(
                "The clipboard image dimensions are too large.");
        }

        ValidateDimensions((int)width, (int)height);
    }
}
