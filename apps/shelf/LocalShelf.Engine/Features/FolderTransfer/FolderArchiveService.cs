using System.IO.Compression;

namespace LocalShelf.Features.FolderTransfer;

public sealed class FolderArchiveService
{
    public const int MaximumArchiveEntries = 100_000;
    public const long MaximumExpandedBytes = 512L * 1024 * 1024 * 1024;
    public const long MaximumEntryBytes = 128L * 1024 * 1024 * 1024;
    public const int MaximumPathDepth = 64;
    public const double MaximumCompressionRatio = 500;

    public async Task CreateArchiveAsync(
        string sourceDirectory,
        string destinationArchive,
        CancellationToken cancellationToken = default)
    {
        if (!Directory.Exists(sourceDirectory))
        {
            throw new DirectoryNotFoundException(
                $"The selected folder no longer exists: {sourceDirectory}");
        }

        var sourceRoot = Path.GetFullPath(sourceDirectory);
        await using var output = new FileStream(
            destinationArchive,
            FileMode.Create,
            FileAccess.Write,
            FileShare.None,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.WriteThrough);
        using var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true);
        var enumerationOptions = new EnumerationOptions
        {
            RecurseSubdirectories = true,
            IgnoreInaccessible = false,
            AttributesToSkip = FileAttributes.ReparsePoint
        };

        foreach (var directory in Directory.EnumerateDirectories(
                     sourceRoot,
                     "*",
                     enumerationOptions))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var relative = NormalizeEntryName(
                Path.GetRelativePath(sourceRoot, directory)) + "/";
            archive.CreateEntry(relative);
        }

        foreach (var filePath in Directory.EnumerateFiles(
                     sourceRoot,
                     "*",
                     enumerationOptions))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var relative = NormalizeEntryName(
                Path.GetRelativePath(sourceRoot, filePath));
            var entry = archive.CreateEntry(relative, CompressionLevel.Fastest);
            await using var input = new FileStream(
                filePath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete,
                1024 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);
            await using var entryOutput = entry.Open();
            await input.CopyToAsync(entryOutput, cancellationToken);
        }

        archive.Dispose();
        await output.FlushAsync(cancellationToken);
    }

    public async Task ExtractArchiveAsync(
        string archivePath,
        string destinationDirectory,
        CancellationToken cancellationToken = default)
    {
        var destinationRoot = Path.GetFullPath(destinationDirectory);
        var stagingRoot = CreateOwnedStagingDirectory(destinationRoot);
        var ownsStagingRoot = true;
        try
        {
            var canonicalStagingRoot = Path.GetFullPath(stagingRoot)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            await using var input = new FileStream(
                archivePath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                1024 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan);
            using var archive = new ZipArchive(input, ZipArchiveMode.Read);
            ValidateArchiveBudget(archive);
            var expandedBytes = 0L;
            foreach (var entry in archive.Entries)
            {
                cancellationToken.ThrowIfCancellationRequested();
                ValidateEntryPathDepth(entry.FullName);
                var targetPath = Path.GetFullPath(
                    Path.Combine(stagingRoot, entry.FullName));
                if (!targetPath.StartsWith(
                        canonicalStagingRoot,
                        StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException(
                        "The folder archive contains an unsafe path.");
                }

                if (string.IsNullOrEmpty(entry.Name))
                {
                    Directory.CreateDirectory(targetPath);
                    continue;
                }

                Directory.CreateDirectory(
                    Path.GetDirectoryName(targetPath)
                    ?? throw new InvalidDataException("Invalid archive entry."));
                await using var entryInput = entry.Open();
                await using var output = new FileStream(
                    targetPath,
                    FileMode.CreateNew,
                    FileAccess.Write,
                    FileShare.None,
                    1024 * 1024,
                    FileOptions.Asynchronous | FileOptions.WriteThrough);
                var written = await CopyEntryWithLimitAsync(
                    entryInput,
                    output,
                    entry.Length,
                    cancellationToken);
                expandedBytes = checked(expandedBytes + written);
                if (expandedBytes > MaximumExpandedBytes)
                {
                    throw new InvalidDataException(
                        "The folder archive expands beyond the allowed size.");
                }

                await output.FlushAsync(cancellationToken);
            }

            if (Directory.Exists(destinationRoot))
            {
                throw new IOException(
                    "The destination folder appeared during extraction.");
            }

            await MoveDirectoryWithRetryAsync(
                stagingRoot,
                destinationRoot,
                cancellationToken);
            ownsStagingRoot = false;
        }
        catch
        {
            if (ownsStagingRoot && Directory.Exists(stagingRoot))
            {
                Directory.Delete(stagingRoot, recursive: true);
            }

            throw;
        }
        finally
        {
            if (File.Exists(archivePath))
            {
                File.Delete(archivePath);
            }
        }
    }

    private static string CreateOwnedStagingDirectory(string destinationRoot)
    {
        var parent = Path.GetDirectoryName(destinationRoot)
            ?? throw new InvalidDataException("The destination folder has no parent.");
        var leaf = Path.GetFileName(destinationRoot);
        for (var attempt = 0; attempt < 8; attempt++)
        {
            var candidate = Path.Combine(
                parent,
                $".{leaf}.localshelf-{Guid.NewGuid():N}.tmp");
            if (Directory.Exists(candidate) || File.Exists(candidate))
            {
                continue;
            }

            Directory.CreateDirectory(candidate);
            return candidate;
        }

        throw new IOException("A unique LocalShelf staging directory could not be created.");
    }

    private static void ValidateArchiveBudget(ZipArchive archive)
    {
        if (archive.Entries.Count > MaximumArchiveEntries)
        {
            throw new InvalidDataException(
                "The folder archive contains too many entries.");
        }

        var expandedBytes = 0L;
        foreach (var entry in archive.Entries)
        {
            if (entry.Length < 0 || entry.Length > MaximumEntryBytes)
            {
                throw new InvalidDataException(
                    "A folder archive entry is too large.");
            }

            expandedBytes = checked(expandedBytes + entry.Length);
            if (expandedBytes > MaximumExpandedBytes)
            {
                throw new InvalidDataException(
                    "The folder archive expands beyond the allowed size.");
            }

            if ((entry.Length > 0 && entry.CompressedLength == 0)
                || (entry.CompressedLength > 0
                    && (double)entry.Length / entry.CompressedLength
                        > MaximumCompressionRatio))
            {
                throw new InvalidDataException(
                    "The folder archive has an unsafe compression ratio.");
            }
        }
    }

    private static void ValidateEntryPathDepth(string entryName)
    {
        var depth = entryName.Split(
                ['/', '\\'],
                StringSplitOptions.RemoveEmptyEntries)
            .Length;
        if (depth > MaximumPathDepth)
        {
            throw new InvalidDataException(
                "The folder archive contains a path that is too deep.");
        }
    }

    private static async Task<long> CopyEntryWithLimitAsync(
        Stream input,
        Stream output,
        long expectedLength,
        CancellationToken cancellationToken)
    {
        var buffer = new byte[1024 * 1024];
        var written = 0L;
        while (true)
        {
            var read = await input.ReadAsync(buffer, cancellationToken);
            if (read == 0)
            {
                break;
            }

            written = checked(written + read);
            if (written > expectedLength || written > MaximumEntryBytes)
            {
                throw new InvalidDataException(
                    "A folder archive entry exceeded its declared size.");
            }

            await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
        }

        if (written != expectedLength)
        {
            throw new InvalidDataException(
                "A folder archive entry did not match its declared size.");
        }

        return written;
    }

    private static async Task MoveDirectoryWithRetryAsync(
        string sourceDirectory,
        string destinationDirectory,
        CancellationToken cancellationToken)
    {
        var delays = new[]
        {
            TimeSpan.FromMilliseconds(100),
            TimeSpan.FromMilliseconds(250),
            TimeSpan.FromMilliseconds(500)
        };

        for (var attempt = 0; ; attempt++)
        {
            try
            {
                Directory.Move(sourceDirectory, destinationDirectory);
                return;
            }
            catch (Exception exception) when (
                exception is IOException or UnauthorizedAccessException
                && attempt < delays.Length
                && Directory.Exists(sourceDirectory)
                && !Directory.Exists(destinationDirectory))
            {
                await Task.Delay(delays[attempt], cancellationToken);
            }
        }
    }

    public static string GetAvailableFolderPath(string destinationDirectory)
    {
        if (!Directory.Exists(destinationDirectory)
            && !File.Exists(destinationDirectory))
        {
            return destinationDirectory;
        }

        var parent = Path.GetDirectoryName(destinationDirectory) ?? "";
        var name = Path.GetFileName(destinationDirectory);
        for (var suffix = 1; suffix < int.MaxValue; suffix++)
        {
            var candidate = Path.Combine(parent, $"{name} ({suffix})");
            if (!Directory.Exists(candidate) && !File.Exists(candidate))
            {
                return candidate;
            }
        }

        throw new IOException("No available folder name could be created.");
    }

    private static string NormalizeEntryName(string relativePath) =>
        relativePath.Replace(Path.DirectorySeparatorChar, '/');
}
