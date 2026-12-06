namespace LocalShelf.Features.ClipboardShelf;

public static class ClipboardTransferStorage
{
    public static string CreateImageDestinationBase(string localShelfRoot)
    {
        var temporaryDirectory = Path.Combine(localShelfRoot, "ClipboardTemp");
        Directory.CreateDirectory(temporaryDirectory);
        return Path.Combine(
            temporaryDirectory,
            Guid.NewGuid().ToString("N") + ".png");
    }

    public static bool IsManagedImagePath(string localShelfRoot, string path)
    {
        try
        {
            var root = Path.GetFullPath(
                    Path.Combine(localShelfRoot, "ClipboardTemp"))
                .TrimEnd(
                    Path.DirectorySeparatorChar,
                    Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            return Path.GetFullPath(path)
                .StartsWith(root, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception exception) when (
            exception is ArgumentException
                or NotSupportedException
                or PathTooLongException)
        {
            return false;
        }
    }
}
