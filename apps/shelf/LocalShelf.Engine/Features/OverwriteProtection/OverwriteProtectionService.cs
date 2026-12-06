using System.Collections.ObjectModel;
using System.Security.Cryptography;

namespace LocalShelf.Features.OverwriteProtection;

public sealed class OverwriteProtectionService
{
    private readonly OverwriteHistoryStore _store;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public OverwriteProtectionService(OverwriteHistoryStore store)
    {
        _store = store;
    }

    public ObservableCollection<ProtectedFileBackup> History { get; } = [];

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        var backups = await _store.LoadAsync(cancellationToken);
        foreach (var backup in backups.Where(backup =>
                     _store.IsManagedBackupPath(backup.StoredPath)
                     && File.Exists(backup.StoredPath)))
        {
            History.Add(backup);
        }

        await RemoveExpiredAsync(DateTimeOffset.UtcNow, cancellationToken);
        await _store.SaveAsync(History, cancellationToken);
    }

    public async Task<DestinationConflict> AnalyzeAsync(
        string destinationPath,
        string incomingSha256,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(destinationPath))
        {
            return new DestinationConflict(DestinationConflictKind.Missing);
        }

        var currentHash = await ComputeHashAsync(destinationPath, cancellationToken);
        return string.Equals(
            currentHash,
            incomingSha256,
            StringComparison.OrdinalIgnoreCase)
            ? new DestinationConflict(DestinationConflictKind.Identical, currentHash)
            : new DestinationConflict(DestinationConflictKind.Different, currentHash);
    }

    public async Task<ProtectedCommitResult> CommitVerifiedDownloadAsync(
        string verifiedTemporaryPath,
        string destinationPath,
        string incomingSha256,
        bool overwriteApproved,
        string? approvedExistingSha256 = null,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(verifiedTemporaryPath))
        {
            throw new FileNotFoundException(
                "The verified temporary download is missing.",
                verifiedTemporaryPath);
        }

        await _gate.WaitAsync(cancellationToken);
        try
        {
            var conflict = await AnalyzeAsync(
                destinationPath,
                incomingSha256,
                cancellationToken);
            if (conflict.Kind == DestinationConflictKind.Identical)
            {
                File.Delete(verifiedTemporaryPath);
                return ProtectedCommitResult.IdenticalSkipped;
            }

            if (conflict.Kind == DestinationConflictKind.Missing)
            {
                File.Move(verifiedTemporaryPath, destinationPath, false);
                return ProtectedCommitResult.Installed;
            }

            if (!overwriteApproved)
            {
                throw new IOException(
                    "A different file appeared at the destination. Pull again to approve a protected overwrite.");
            }

            if (string.IsNullOrWhiteSpace(approvedExistingSha256)
                || !string.Equals(
                    conflict.ExistingSha256,
                    approvedExistingSha256,
                    StringComparison.OrdinalIgnoreCase))
            {
                throw new IOException(
                    "The destination changed after overwrite approval. Pull again to review the current file.");
            }

            await ReplaceWithProtectedBackupAsync(
                verifiedTemporaryPath,
                destinationPath,
                approvedExistingSha256,
                cancellationToken);
            return ProtectedCommitResult.ReplacedWithBackup;
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task RestoreAsync(
        string backupId,
        CancellationToken cancellationToken = default)
    {
        var backup = History.FirstOrDefault(item => item.Id == backupId)
            ?? throw new InvalidOperationException("That protected version no longer exists.");
        if (!_store.IsManagedBackupPath(backup.StoredPath)
            || !File.Exists(backup.StoredPath))
        {
            throw new FileNotFoundException("The protected version file is missing.");
        }

        var restoreDirectory = Path.GetDirectoryName(backup.OriginalPath)
            ?? throw new InvalidDataException(
                "The original file path has no parent directory.");
        var restoreTemporaryPath = Path.Combine(
            restoreDirectory,
            $".localshelf-restore-{Guid.NewGuid():N}.tmp");
        File.Copy(backup.StoredPath, restoreTemporaryPath, overwrite: false);
        try
        {
            var restoredHash = await ComputeHashAsync(
                restoreTemporaryPath,
                cancellationToken);
            if (!string.Equals(
                    restoredHash,
                    backup.Sha256,
                    StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException(
                    "Protected version integrity verification failed.");
            }

            var currentConflict = await AnalyzeAsync(
                backup.OriginalPath,
                backup.Sha256,
                cancellationToken);
            await CommitVerifiedDownloadAsync(
                restoreTemporaryPath,
                backup.OriginalPath,
                backup.Sha256,
                overwriteApproved: true,
                approvedExistingSha256: currentConflict.ExistingSha256,
                cancellationToken: cancellationToken);
        }
        finally
        {
            if (File.Exists(restoreTemporaryPath))
            {
                File.Delete(restoreTemporaryPath);
            }
        }
    }

    public async Task DeleteBackupAsync(
        string backupId,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var backup = History.FirstOrDefault(item => item.Id == backupId);
            if (backup is null)
            {
                return;
            }

            History.Remove(backup);
            await _store.SaveAsync(History, cancellationToken);
            DeleteManagedBackup(backup);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<IReadOnlyList<ProtectedFileBackup>> RemoveExpiredAsync(
        DateTimeOffset nowUtc,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var expired = History
                .Where(item => nowUtc >= item.ExpiresAtUtc)
                .ToArray();
            if (expired.Length == 0)
            {
                return expired;
            }

            foreach (var backup in expired)
            {
                History.Remove(backup);
            }

            await _store.SaveAsync(History, cancellationToken);
            foreach (var backup in expired)
            {
                DeleteManagedBackup(backup);
            }

            return expired;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task ReplaceWithProtectedBackupAsync(
        string verifiedTemporaryPath,
        string destinationPath,
        string approvedExistingSha256,
        CancellationToken cancellationToken)
    {
        var id = Guid.NewGuid().ToString("N");
        var extension = Path.GetExtension(destinationPath);
        var storedPath = Path.Combine(_store.RootPath, id + extension);
        var managedTemporaryPath = storedPath + ".snapshot";
        var destinationDirectory = Path.GetDirectoryName(destinationPath)
            ?? throw new InvalidDataException(
                "The destination file has no parent directory.");
        var localBackupPath = Path.Combine(
            destinationDirectory,
            $".localshelf-backup-{Guid.NewGuid():N}.tmp");
        ProtectedFileBackup? backup = null;
        var replacementInstalled = false;
        try
        {
            File.Replace(
                verifiedTemporaryPath,
                destinationPath,
                localBackupPath,
                ignoreMetadataErrors: true);
            replacementInstalled = true;

            var localBackupHash = await ComputeHashAsync(
                localBackupPath,
                cancellationToken);
            if (!string.Equals(
                    localBackupHash,
                    approvedExistingSha256,
                    StringComparison.OrdinalIgnoreCase))
            {
                throw new IOException(
                    "The destination changed during protected replacement. The replacement was rolled back.");
            }

            await CopyFileAsync(
                localBackupPath,
                managedTemporaryPath,
                cancellationToken);
            var managedBackupHash = await ComputeHashAsync(
                managedTemporaryPath,
                cancellationToken);
            if (!string.Equals(
                    managedBackupHash,
                    approvedExistingSha256,
                    StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidDataException(
                    "The protected version failed integrity verification.");
            }

            File.Move(managedTemporaryPath, storedPath, overwrite: false);
            var info = new FileInfo(storedPath);
            backup = new ProtectedFileBackup
            {
                Id = id,
                OriginalPath = Path.GetFullPath(destinationPath),
                OriginalFileName = Path.GetFileName(destinationPath),
                StoredPath = storedPath,
                Size = info.Length,
                Sha256 = managedBackupHash,
                CreatedAtUtc = DateTimeOffset.UtcNow
            };
            History.Insert(0, backup);
            await _store.SaveAsync(History, cancellationToken);
            replacementInstalled = false;
            TryDeleteFile(localBackupPath);
        }
        catch
        {
            if (backup is not null)
            {
                History.Remove(backup);
            }

            if (replacementInstalled && File.Exists(localBackupPath))
            {
                File.Replace(
                    localBackupPath,
                    destinationPath,
                    verifiedTemporaryPath,
                    ignoreMetadataErrors: true);
            }

            if (File.Exists(managedTemporaryPath))
            {
                File.Delete(managedTemporaryPath);
            }

            if (File.Exists(storedPath))
            {
                File.Delete(storedPath);
            }

            throw;
        }
    }

    private static async Task CopyFileAsync(
        string sourcePath,
        string destinationPath,
        CancellationToken cancellationToken)
    {
        await using var input = new FileStream(
            sourcePath,
            FileMode.Open,
            FileAccess.Read,
            FileShare.Read,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        await using var output = new FileStream(
            destinationPath,
            FileMode.CreateNew,
            FileAccess.Write,
            FileShare.None,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.WriteThrough);
        await input.CopyToAsync(output, cancellationToken);
        await output.FlushAsync(cancellationToken);
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch (IOException)
        {
        }
        catch (UnauthorizedAccessException)
        {
        }
    }

    private void DeleteManagedBackup(ProtectedFileBackup backup)
    {
        if (_store.IsManagedBackupPath(backup.StoredPath)
            && File.Exists(backup.StoredPath))
        {
            File.Delete(backup.StoredPath);
        }
    }

    private static async Task<string> ComputeHashAsync(
        string path,
        CancellationToken cancellationToken)
    {
        await using var stream = new FileStream(
            path,
            FileMode.Open,
            FileAccess.Read,
            FileShare.ReadWrite | FileShare.Delete,
            1024 * 1024,
            FileOptions.Asynchronous | FileOptions.SequentialScan);
        return Convert.ToHexString(
                await SHA256.HashDataAsync(stream, cancellationToken))
            .ToLowerInvariant();
    }
}
