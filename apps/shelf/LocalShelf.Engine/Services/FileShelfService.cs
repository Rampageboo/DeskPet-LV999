using System.Collections.ObjectModel;
using System.Security.Cryptography;
using LocalShelf.Features.FolderTransfer;
using LocalShelf.Models;

namespace LocalShelf.Services;

public sealed class FileShelfService
{
    private readonly AppStorage _storage;
    private readonly FolderArchiveService _folderArchives;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public FileShelfService(
        AppStorage storage,
        FolderArchiveService? folderArchives = null)
    {
        _storage = storage;
        _folderArchives = folderArchives ?? new FolderArchiveService();
    }

    public ObservableCollection<SharedFile> Files { get; } = [];

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        var items = await _storage.LoadLibraryAsync(cancellationToken);
        foreach (var item in items.Where(item =>
                     _storage.IsManagedShelfPath(item.StoredPath)
                     && File.Exists(item.StoredPath)))
        {
            Files.Add(item);
        }

        await RemoveExpiredAsync(DateTimeOffset.UtcNow, cancellationToken);
        await _storage.SaveLibraryAsync(Files, cancellationToken);
    }

    public SharedFile? Find(string id) =>
        Files.FirstOrDefault(file => string.Equals(file.Id, id, StringComparison.Ordinal));

    public SharedFile? FindAvailable(string id, DateTimeOffset nowUtc) =>
        Files.FirstOrDefault(file =>
            string.Equals(file.Id, id, StringComparison.Ordinal)
            && nowUtc < file.ExpiresAtUtc);

    public Task<SharedFile> PublishPathAsync(
        string sourcePath,
        ShelfRetentionPeriod retention = ShelfRetentionPolicy.Default,
        CancellationToken cancellationToken = default) =>
        Directory.Exists(sourcePath)
            ? PublishFolderAsync(sourcePath, retention, cancellationToken)
            : PublishAsync(sourcePath, retention, cancellationToken);

    public async Task<SharedFile> PublishAsync(
        string sourcePath,
        ShelfRetentionPeriod retention = ShelfRetentionPolicy.Default,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(sourcePath))
        {
            throw new FileNotFoundException("The selected file no longer exists.", sourcePath);
        }

        _ = ShelfRetentionPolicy.GetDuration(retention);

        await _gate.WaitAsync(cancellationToken);
        string? temporaryPath = null;
        try
        {
            var id = Guid.NewGuid().ToString("N");
            var extension = Path.GetExtension(sourcePath);
            var finalPath = Path.Combine(_storage.ShelfPath, id + extension);
            var tempPath = finalPath + ".snapshot";
            temporaryPath = tempPath;

            string hash = "";
            FileInfo? stableInfo = null;
            for (var attempt = 0; attempt < 3; attempt++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var before = new FileInfo(sourcePath);
                var beforeLength = before.Length;
                var beforeWrite = before.LastWriteTimeUtc;

                using var sha256 = SHA256.Create();
                await using var input = new FileStream(
                    sourcePath,
                    FileMode.Open,
                    FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete,
                    1024 * 1024,
                    FileOptions.Asynchronous | FileOptions.SequentialScan);
                await using var output = new FileStream(
                    tempPath,
                    FileMode.Create,
                    FileAccess.Write,
                    FileShare.None,
                    1024 * 1024,
                    FileOptions.Asynchronous | FileOptions.WriteThrough);

                var buffer = new byte[1024 * 1024];
                int read;
                while ((read = await input.ReadAsync(buffer, cancellationToken)) > 0)
                {
                    sha256.TransformBlock(buffer, 0, read, null, 0);
                    await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
                }

                sha256.TransformFinalBlock([], 0, 0);
                await output.FlushAsync(cancellationToken);

                var after = new FileInfo(sourcePath);
                if (beforeLength == after.Length && beforeWrite == after.LastWriteTimeUtc)
                {
                    hash = Convert.ToHexString(sha256.Hash!).ToLowerInvariant();
                    stableInfo = after;
                    break;
                }

                // The snapshot is still open without sharing; close it before deleting it for the retry.
                await output.DisposeAsync();
                File.Delete(tempPath);
                await Task.Delay(500, cancellationToken);
            }

            if (stableInfo is null)
            {
                throw new IOException("The file is still changing. Save it, wait a moment, and try again.");
            }

            File.Move(tempPath, finalPath, true);
            temporaryPath = null;
            var item = new SharedFile
            {
                Id = id,
                Name = Path.GetFileName(sourcePath),
                StoredPath = finalPath,
                Size = stableInfo.Length,
                Sha256 = hash,
                SharedAtUtc = DateTimeOffset.UtcNow,
                Retention = retention
            };
            Files.Insert(0, item);
            await _storage.SaveLibraryAsync(Files, cancellationToken);
            return item;
        }
        finally
        {
            try
            {
                if (temporaryPath is not null && File.Exists(temporaryPath)) File.Delete(temporaryPath);
            }
            finally { _gate.Release(); }
        }
    }

    public async Task<SharedFile> PublishFolderAsync(
        string sourceDirectory,
        ShelfRetentionPeriod retention = ShelfRetentionPolicy.Default,
        CancellationToken cancellationToken = default)
    {
        if (!Directory.Exists(sourceDirectory))
        {
            throw new DirectoryNotFoundException(
                $"The selected folder no longer exists: {sourceDirectory}");
        }

        _ = ShelfRetentionPolicy.GetDuration(retention);
        await _gate.WaitAsync(cancellationToken);
        string? temporaryPath = null;
        try
        {
            var id = Guid.NewGuid().ToString("N");
            var finalPath = Path.Combine(_storage.ShelfPath, id + ".folder.zip");
            temporaryPath = finalPath + ".snapshot";
            await _folderArchives.CreateArchiveAsync(
                sourceDirectory,
                temporaryPath,
                cancellationToken);

            string hash;
            await using (var verify = new FileStream(
                temporaryPath,
                FileMode.Open,
                FileAccess.Read,
                FileShare.Read,
                1024 * 1024,
                FileOptions.Asynchronous | FileOptions.SequentialScan))
            {
                hash = Convert.ToHexString(
                        await SHA256.HashDataAsync(verify, cancellationToken))
                    .ToLowerInvariant();
            }

            File.Move(temporaryPath, finalPath, true);
            temporaryPath = null;
            var item = new SharedFile
            {
                Id = id,
                Name = new DirectoryInfo(sourceDirectory).Name,
                StoredPath = finalPath,
                Size = new FileInfo(finalPath).Length,
                Sha256 = hash,
                SharedAtUtc = DateTimeOffset.UtcNow,
                Kind = SharedItemKind.Folder,
                Retention = retention
            };
            Files.Insert(0, item);
            await _storage.SaveLibraryAsync(Files, cancellationToken);
            return item;
        }
        finally
        {
            try
            {
                if (temporaryPath is not null && File.Exists(temporaryPath)) File.Delete(temporaryPath);
            }
            finally { _gate.Release(); }
        }
    }

    public async Task RemoveAsync(string id, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var item = Find(id);
            if (item is null)
            {
                return;
            }

            Files.Remove(item);
            await _storage.SaveLibraryAsync(Files, cancellationToken);
            DeleteManagedSnapshot(item);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<IReadOnlyList<SharedFile>> RemoveExpiredAsync(
        DateTimeOffset nowUtc,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var expired = Files
                .Where(item => nowUtc >= item.ExpiresAtUtc)
                .ToArray();
            if (expired.Length == 0)
            {
                return expired;
            }

            foreach (var item in expired)
            {
                Files.Remove(item);
            }

            await _storage.SaveLibraryAsync(Files, cancellationToken);
            foreach (var item in expired)
            {
                DeleteManagedSnapshot(item);
            }

            return expired;
        }
        finally
        {
            _gate.Release();
        }
    }

    private void DeleteManagedSnapshot(SharedFile item)
    {
        if (_storage.IsManagedShelfPath(item.StoredPath)
            && File.Exists(item.StoredPath))
        {
            File.Delete(item.StoredPath);
        }
    }
}
