namespace LocalShelf.Features.FolderTransfer;

public static class TransferPathPolicy
{
    private static readonly HashSet<string> ReservedWindowsNames =
        new(StringComparer.OrdinalIgnoreCase)
        {
            "CON", "PRN", "AUX", "NUL",
            "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
            "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
        };

    public static string CombineSafeLeaf(string parentDirectory, string untrustedName)
    {
        var leaf = ValidateLeafName(untrustedName);
        var parentRoot = Path.GetFullPath(parentDirectory)
            .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        var combined = Path.GetFullPath(Path.Combine(parentRoot, leaf));
        var expectedPrefix = parentRoot + Path.DirectorySeparatorChar;
        if (!combined.StartsWith(expectedPrefix, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidDataException(
                "The other computer supplied an unsafe item name.");
        }

        return combined;
    }

    public static string ValidateLeafName(string untrustedName)
    {
        if (string.IsNullOrWhiteSpace(untrustedName)
            || untrustedName.Length > 255
            || Path.IsPathRooted(untrustedName)
            || untrustedName is "." or ".."
            || !string.Equals(
                Path.GetFileName(untrustedName),
                untrustedName,
                StringComparison.Ordinal)
            || untrustedName.IndexOfAny(
                [Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar]) >= 0
            || untrustedName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
            || untrustedName.EndsWith(' ')
            || untrustedName.EndsWith('.'))
        {
            throw new InvalidDataException(
                "The other computer supplied an unsafe item name.");
        }

        var baseName = Path.GetFileNameWithoutExtension(untrustedName);
        if (ReservedWindowsNames.Contains(baseName))
        {
            throw new InvalidDataException(
                "The other computer supplied a reserved Windows item name.");
        }

        return untrustedName;
    }
}
