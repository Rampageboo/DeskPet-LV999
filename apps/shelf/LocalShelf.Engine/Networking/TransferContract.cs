namespace LocalShelf.Networking;

public static class TransferContract
{
    public const long MaximumTransferBytes = 512L * 1024 * 1024 * 1024;

    public static void ValidateMetadata(long itemSize, string? sha256)
    {
        if (itemSize < 0 || itemSize > MaximumTransferBytes)
        {
            throw new InvalidDataException("The shared item has an invalid size.");
        }

        if (!IsSha256(sha256))
        {
            throw new InvalidDataException("The shared item has an invalid SHA-256.");
        }
    }

    public static long ValidateResponseLength(
        long itemSize,
        long offset,
        long remainingBytes)
    {
        if (offset < 0 || offset > itemSize)
        {
            throw new InvalidDataException("The partial download has an invalid length.");
        }

        var expectedRemaining = checked(itemSize - offset);
        if (remainingBytes != expectedRemaining)
        {
            throw new InvalidDataException(
                "The source computer returned an invalid transfer length.");
        }

        return expectedRemaining;
    }

    private static bool IsSha256(string? value) =>
        value is { Length: 64 }
        && value.All(character =>
            character is >= '0' and <= '9'
                or >= 'a' and <= 'f'
                or >= 'A' and <= 'F');
}
