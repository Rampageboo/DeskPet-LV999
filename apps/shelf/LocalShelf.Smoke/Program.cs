using System.Buffers.Binary;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.IO.Compression;
using LocalShelf.Features.ClipboardShelf;
using LocalShelf.Features.FolderTransfer;
using LocalShelf.Features.OverwriteProtection;
using LocalShelf.Models;
using LocalShelf.Networking;
using LocalShelf.Services;

return await RunAsync();

static async Task<int> RunAsync()
{
    try
    {
        var root = Path.Combine(
            Directory.GetCurrentDirectory(),
            "artifacts",
            "smoke",
            Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);

        var storageA = new AppStorage(Path.Combine(root, "device-a"));
        var storageB = new AppStorage(Path.Combine(root, "device-b"));
        var stateA = await storageA.LoadStateAsync();
        var stateB = await storageB.LoadStateAsync();
        using var certificateA = storageA.LoadCertificate(stateA);
        var certificateB = storageB.LoadCertificate(stateB);
        var shelfB = new FileShelfService(storageB);
        await shelfB.InitializeAsync();
        var clipboardB = new ClipboardShelfService(
            new ClipboardShelfStore(storageB.RootPath));
        await clipboardB.InitializeAsync();

        var sourcePath = Path.Combine(root, "scene.blend");
        var sourceBytes = RandomNumberGenerator.GetBytes(3 * 1024 * 1024 + 173);
        await File.WriteAllBytesAsync(sourcePath, sourceBytes);
        var published = await shelfB.PublishAsync(sourcePath);
        Ensure(published.Retention == ShelfRetentionPeriod.FifteenMinutes,
            "The default shelf retention is not 15 minutes.");
        Ensure(ShelfRetentionPolicy.Allowed.SequenceEqual(
                new[]
                {
                    ShelfRetentionPeriod.FiveMinutes,
                    ShelfRetentionPeriod.FifteenMinutes,
                    ShelfRetentionPeriod.OneDay
                }),
            "Shelf retention options are not limited to 5 minutes, 15 minutes, and 1 day.");

        await File.WriteAllTextAsync(sourcePath, "The working file changed after publishing.");
        var snapshotBytes = await File.ReadAllBytesAsync(published.StoredPath);
        Ensure(snapshotBytes.SequenceEqual(sourceBytes),
            "Published snapshot changed with the source file.");

        var expiringSourcePath = Path.Combine(root, "temporary-note.txt");
        await File.WriteAllTextAsync(expiringSourcePath, "The original must survive expiry.");
        var expiring = await shelfB.PublishAsync(
            expiringSourcePath,
            ShelfRetentionPeriod.FiveMinutes);
        var expired = await shelfB.RemoveExpiredAsync(
            expiring.SharedAtUtc.AddMinutes(6));
        Ensure(expired.Any(item => item.Id == expiring.Id),
            "Expired snapshot was not removed from the shelf.");
        Ensure(!File.Exists(expiring.StoredPath),
            "Expired LocalShelf snapshot was not deleted.");
        Ensure(File.Exists(expiringSourcePath),
            "Expiry deleted the user's original file.");

        var protectedOutsidePath = Path.Combine(root, "outside-shelf.txt");
        await File.WriteAllTextAsync(protectedOutsidePath, "Never delete this file.");
        var unsafeLibraryEntry = new SharedFile
        {
            Id = Guid.NewGuid().ToString("N"),
            Name = Path.GetFileName(protectedOutsidePath),
            StoredPath = protectedOutsidePath,
            Size = new FileInfo(protectedOutsidePath).Length,
            Sha256 = "",
            SharedAtUtc = DateTimeOffset.UtcNow.AddDays(-1),
            Retention = ShelfRetentionPeriod.FiveMinutes
        };
        shelfB.Files.Add(unsafeLibraryEntry);
        await shelfB.RemoveExpiredAsync(DateTimeOffset.UtcNow);
        Ensure(File.Exists(protectedOutsidePath),
            "Cleanup deleted a file outside LocalShelf's managed shelf directory.");

        var sourceFolder = Path.Combine(root, "ProjectFolder");
        var nestedFolder = Path.Combine(sourceFolder, "Models");
        var emptyFolder = Path.Combine(sourceFolder, "Empty");
        Directory.CreateDirectory(nestedFolder);
        Directory.CreateDirectory(emptyFolder);
        await File.WriteAllTextAsync(
            Path.Combine(nestedFolder, "scene.blend"),
            "nested folder snapshot");
        var publishedFolder = await shelfB.PublishFolderAsync(
            sourceFolder,
            ShelfRetentionPeriod.FifteenMinutes);
        Ensure(publishedFolder.Kind == SharedItemKind.Folder,
            "Published folder was not marked as a folder.");

        var clipboardText = await clipboardB.PublishTextAsync(
            "clipboard hello",
            ShelfRetentionPeriod.FifteenMinutes);
        var clipboardImageSource = Path.Combine(root, "clipboard-source.png");
        var clipboardImageBytes = Convert.FromBase64String(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=");
        await File.WriteAllBytesAsync(clipboardImageSource, clipboardImageBytes);
        ClipboardImageLimits.ValidatePngFile(clipboardImageSource);
        var clipboardImage = await clipboardB.PublishImageAsync(
            clipboardImageSource,
            ShelfRetentionPeriod.FifteenMinutes);

        const string pairingCode = "482731";
        await using var server = new LocalShelfServer(
            stateB,
            storageB,
            shelfB,
            certificateB,
            () => pairingCode,
            clipboard: clipboardB);
        server.Start(44621);

        var remote = new RemoteDevice
        {
            Id = stateB.DeviceId,
            Name = stateB.DeviceName,
            Address = "127.0.0.1",
            Port = server.Port,
            CertificateFingerprint = certificateB.GetCertHashString(HashAlgorithmName.SHA256),
            LastSeenUtc = DateTimeOffset.UtcNow,
            IsOnline = true
        };
        var client = new LocalShelfClient();
        var overwriteProtection = new OverwriteProtectionService(
            new OverwriteHistoryStore(storageA.RootPath));
        await overwriteProtection.InitializeAsync();

        using (var connectionCertificate = storageB.LoadCertificate(stateB))
        await using (var connectionServer = new LocalShelfServer(
                         stateB,
                         storageB,
                         shelfB,
                         connectionCertificate,
                         () => pairingCode,
                         clipboard: clipboardB))
        {
            connectionServer.Start(0);
            var idleConnections = new List<TcpClient>();
            try
            {
                for (var index = 0; index < 12; index++)
                {
                    var idleClient = new TcpClient();
                    await idleClient.ConnectAsync(
                        "127.0.0.1",
                        connectionServer.Port);
                    idleConnections.Add(idleClient);
                }

                await Task.Delay(250);
                var promptlyClosed = 0;
                foreach (var idleClient in idleConnections.Skip(8))
                {
                    using var readTimeout =
                        new CancellationTokenSource(TimeSpan.FromSeconds(1));
                    try
                    {
                        var read = await idleClient.GetStream().ReadAsync(
                            new byte[1],
                            readTimeout.Token);
                        if (read == 0)
                        {
                            promptlyClosed++;
                        }
                    }
                    catch (IOException)
                    {
                        promptlyClosed++;
                    }
                    catch (OperationCanceledException)
                    {
                        // A retained connection did not satisfy the prompt-close check.
                    }
                }

                Ensure(promptlyClosed == 4,
                    "The server did not enforce its per-address connection limit.");
            }
            finally
            {
                foreach (var idleClient in idleConnections)
                {
                    idleClient.Dispose();
                }
            }
        }

        using (var limiterCertificate = storageB.LoadCertificate(stateB))
        await using (var limiterServer = new LocalShelfServer(
                         stateB,
                         storageB,
                         shelfB,
                         limiterCertificate,
                         () => pairingCode,
                         clipboard: clipboardB))
        {
            limiterServer.Start(0);
            var limiterRemote = new RemoteDevice
            {
                Id = stateB.DeviceId,
                Name = stateB.DeviceName,
                Address = "127.0.0.1",
                Port = limiterServer.Port,
                CertificateFingerprint = limiterCertificate.GetCertHashString(
                    HashAlgorithmName.SHA256),
                LastSeenUtc = DateTimeOffset.UtcNow,
                IsOnline = true
            };
            WireResponse? limitedResponse = null;
            for (var attempt = 0; attempt < 6; attempt++)
            {
                limitedResponse = await client.PairAsync(
                    limiterRemote,
                    stateA,
                    "000000",
                    Convert.ToHexString(RandomNumberGenerator.GetBytes(32)),
                    certificateA.GetCertHashString(HashAlgorithmName.SHA256),
                    CancellationToken.None);
            }

            Ensure(
                limitedResponse is { Ok: false }
                && limitedResponse.Error?.Contains(
                    "Too many pairing attempts",
                    StringComparison.OrdinalIgnoreCase) == true,
                "Pairing attempts were not rate limited.");
        }

        var tokenForTarget = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var response = await client.PairAsync(
            remote,
            stateA,
            pairingCode,
            tokenForTarget,
            certificateA.GetCertHashString(HashAlgorithmName.SHA256),
            CancellationToken.None);
        Ensure(response.Ok && !string.IsNullOrWhiteSpace(response.AccessToken),
            response.Error ?? "Pairing failed.");
        Ensure(
            stateB.PairedDevices.Any(device => device.DeviceId == stateA.DeviceId),
            "The receiving computer did not persist the inbound pairing.");

        var remoteFiles = await client.ListAsync(
            remote,
            response.AccessToken!,
            CancellationToken.None);
        var remoteFile = remoteFiles.Single(file => file.Id == published.Id);
        var remoteFolder = remoteFiles.Single(file => file.Id == publishedFolder.Id);

        var destination = Path.Combine(root, "pulled-scene.blend");
        var partPath = destination + ".localshelf.part";
        await File.WriteAllBytesAsync(partPath, sourceBytes[..(128 * 1024)]);
        var progress = new Progress<(long Bytes, double BytesPerSecond)>(_ => { });
        var verifiedTemporaryPath = await client.DownloadToVerifiedTemporaryAsync(
            remote,
            remoteFile,
            response.AccessToken!,
            destination,
            progress,
            CancellationToken.None);
        var initialCommit = await overwriteProtection.CommitVerifiedDownloadAsync(
            verifiedTemporaryPath,
            destination,
            remoteFile.Sha256,
            overwriteApproved: false);
        Ensure(initialCommit == ProtectedCommitResult.Installed,
            "Initial verified download was not installed.");

        var pulledBytes = await File.ReadAllBytesAsync(destination);
        Ensure(pulledBytes.SequenceEqual(sourceBytes),
            "Pulled file does not match the published snapshot.");
        Ensure(!File.Exists(partPath), "Partial file was not finalized.");

        var folderArchiveBase = Path.Combine(root, "pulled-folder.zip");
        var verifiedFolderArchive = await client.DownloadToVerifiedTemporaryAsync(
            remote,
            remoteFolder,
            response.AccessToken!,
            folderArchiveBase,
            progress,
            CancellationToken.None);
        var pulledFolder = Path.Combine(root, "PulledProjectFolder");
        var folderArchives = new FolderArchiveService();
        await folderArchives.ExtractArchiveAsync(
            verifiedFolderArchive,
            pulledFolder);
        Ensure(File.Exists(Path.Combine(pulledFolder, "Models", "scene.blend")),
            "Nested file was not restored from the folder snapshot.");
        Ensure(Directory.Exists(Path.Combine(pulledFolder, "Empty")),
            "Empty directory was not preserved in the folder snapshot.");
        Ensure(File.Exists(Path.Combine(nestedFolder, "scene.blend")),
            "Folder Pull modified the source folder.");
        var safeFolderDestination = TransferPathPolicy.CombineSafeLeaf(
            root,
            "Safe Project");
        Ensure(
            safeFolderDestination == Path.Combine(root, "Safe Project"),
            "A valid remote folder leaf was not preserved.");
        var unsafeFolderNameRejected = false;
        try
        {
            TransferPathPolicy.CombineSafeLeaf(root, @"..\outside");
        }
        catch (InvalidDataException)
        {
            unsafeFolderNameRejected = true;
        }
        Ensure(unsafeFolderNameRejected,
            "Remote folder traversal was not rejected before destination selection.");

        var remoteClipboard = await client.ListClipboardAsync(
            remote,
            response.AccessToken!,
            CancellationToken.None);
        Ensure(remoteClipboard.Single(item => item.Id == clipboardText.Id).Text
               == "clipboard hello",
            "Remote clipboard text was not listed.");
        var remoteImage = remoteClipboard.Single(item => item.Id == clipboardImage.Id);
        var clipboardImageBase = Path.Combine(root, "pulled-clipboard.png");
        var verifiedClipboardImage = await client.DownloadClipboardImageAsync(
            remote,
            remoteImage,
            response.AccessToken!,
            clipboardImageBase,
            progress,
            CancellationToken.None);
        Ensure((await File.ReadAllBytesAsync(verifiedClipboardImage))
                .SequenceEqual(clipboardImageBytes),
            "Remote clipboard image did not match its snapshot.");
        File.Delete(verifiedClipboardImage);
        var managedClipboardDestination =
            ClipboardTransferStorage.CreateImageDestinationBase(storageA.RootPath);
        Ensure(
            ClipboardTransferStorage.IsManagedImagePath(
                storageA.RootPath,
                managedClipboardDestination)
            && !managedClipboardDestination.Contains(
                @"..\peer-controlled",
                StringComparison.Ordinal),
            "Clipboard transfer did not generate a local managed filename.");
        await clipboardB.RemoveExpiredAsync(DateTimeOffset.UtcNow.AddDays(2));
        Ensure(File.Exists(clipboardImageSource),
            "Clipboard expiry deleted the source image.");

        var maliciousArchive = Path.Combine(root, "malicious.zip");
        using (var zip = ZipFile.Open(maliciousArchive, ZipArchiveMode.Create))
        {
            var entry = zip.CreateEntry("../outside.txt");
            await using var writer = new StreamWriter(entry.Open());
            await writer.WriteAsync("unsafe");
        }

        var maliciousRejected = false;
        try
        {
            await folderArchives.ExtractArchiveAsync(
                maliciousArchive,
                Path.Combine(root, "UnsafeExtract"));
        }
        catch (InvalidDataException)
        {
            maliciousRejected = true;
        }
        Ensure(maliciousRejected && !File.Exists(Path.Combine(root, "outside.txt")),
            "Folder extraction did not reject path traversal.");

        var legacyDestination = Path.Combine(root, "LegacyStagingDestination");
        var legacyStagingPath = legacyDestination + ".localshelf.extracting";
        Directory.CreateDirectory(legacyStagingPath);
        var legacySentinel = Path.Combine(legacyStagingPath, "keep.txt");
        await File.WriteAllTextAsync(legacySentinel, "keep");
        var ordinaryArchive = Path.Combine(root, "ordinary-folder.zip");
        using (var zip = ZipFile.Open(ordinaryArchive, ZipArchiveMode.Create))
        {
            var entry = zip.CreateEntry("file.txt");
            await using var writer = new StreamWriter(entry.Open());
            await writer.WriteAsync("ordinary");
        }
        await folderArchives.ExtractArchiveAsync(
            ordinaryArchive,
            legacyDestination);
        Ensure(
            File.Exists(legacySentinel)
            && File.Exists(Path.Combine(legacyDestination, "file.txt")),
            "Folder extraction deleted a pre-existing legacy staging directory.");

        var highRatioArchive = Path.Combine(root, "high-ratio.zip");
        using (var zip = ZipFile.Open(highRatioArchive, ZipArchiveMode.Create))
        {
            var entry = zip.CreateEntry(
                "expanded.bin",
                CompressionLevel.SmallestSize);
            await using var output = entry.Open();
            await output.WriteAsync(new byte[8 * 1024 * 1024]);
        }
        var highRatioRejected = false;
        try
        {
            await folderArchives.ExtractArchiveAsync(
                highRatioArchive,
                Path.Combine(root, "HighRatioDestination"));
        }
        catch (InvalidDataException)
        {
            highRatioRejected = true;
        }
        Ensure(highRatioRejected,
            "Folder extraction did not reject unsafe archive expansion.");

        var transferLengthRejected = false;
        try
        {
            TransferContract.ValidateResponseLength(1, 0, 8 * 1024 * 1024);
        }
        catch (InvalidDataException)
        {
            transferLengthRejected = true;
        }
        Ensure(transferLengthRejected,
            "Transfer length validation accepted bytes beyond the advertised item size.");

        var oversizedPngPath = Path.Combine(root, "oversized.png");
        var pngHeader = new byte[24];
        new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }
            .CopyTo(pngHeader, 0);
        BinaryPrimitives.WriteUInt32BigEndian(pngHeader.AsSpan(8, 4), 13);
        "IHDR"u8.CopyTo(pngHeader.AsSpan(12, 4));
        BinaryPrimitives.WriteUInt32BigEndian(pngHeader.AsSpan(16, 4), 100_000);
        BinaryPrimitives.WriteUInt32BigEndian(pngHeader.AsSpan(20, 4), 100_000);
        await File.WriteAllBytesAsync(oversizedPngPath, pngHeader);
        var oversizedPngRejected = false;
        try
        {
            ClipboardImageLimits.ValidatePngFile(oversizedPngPath);
        }
        catch (InvalidDataException)
        {
            oversizedPngRejected = true;
        }
        Ensure(oversizedPngRejected,
            "Clipboard image validation accepted unsafe decoded dimensions.");

        var sameHashConflict = await overwriteProtection.AnalyzeAsync(
            destination,
            remoteFile.Sha256);
        Ensure(sameHashConflict.Kind == DestinationConflictKind.Identical,
            "Same-hash destination was not detected.");
        var sameHashTemporaryPath = destination + ".localshelf.part";
        await File.WriteAllBytesAsync(sameHashTemporaryPath, sourceBytes);
        var sameHashCommit = await overwriteProtection.CommitVerifiedDownloadAsync(
            sameHashTemporaryPath,
            destination,
            remoteFile.Sha256,
            overwriteApproved: false);
        Ensure(sameHashCommit == ProtectedCommitResult.IdenticalSkipped,
            "Same-hash file was not skipped.");
        Ensure(overwriteProtection.History.Count == 0,
            "Same-hash file incorrectly created an overwrite backup.");

        var previousDestinationBytes = RandomNumberGenerator.GetBytes(128 * 1024 + 7);
        await File.WriteAllBytesAsync(destination, previousDestinationBytes);
        var approvedConflict = await overwriteProtection.AnalyzeAsync(
            destination,
            remoteFile.Sha256);
        var replacementTemporaryPath = destination + ".localshelf.part";
        await File.WriteAllBytesAsync(replacementTemporaryPath, sourceBytes);
        var protectedCommit = await overwriteProtection.CommitVerifiedDownloadAsync(
            replacementTemporaryPath,
            destination,
            remoteFile.Sha256,
            overwriteApproved: true,
            approvedExistingSha256: approvedConflict.ExistingSha256);
        Ensure(protectedCommit == ProtectedCommitResult.ReplacedWithBackup,
            "Different-hash overwrite did not create a protected version.");
        var protectedVersion = overwriteProtection.History.Single();
        Ensure((await File.ReadAllBytesAsync(protectedVersion.StoredPath))
                .SequenceEqual(previousDestinationBytes),
            "Protected version does not contain the replaced file.");
        Ensure((await File.ReadAllBytesAsync(destination)).SequenceEqual(sourceBytes),
            "Verified replacement was not installed.");

        var restoreCollisionPath = destination + ".localshelf.restore";
        await File.WriteAllTextAsync(
            restoreCollisionPath,
            "This unrelated file must survive restore.");
        await overwriteProtection.RestoreAsync(protectedVersion.Id);
        Ensure((await File.ReadAllBytesAsync(destination))
                .SequenceEqual(previousDestinationBytes),
            "Manual restore did not restore the protected version.");
        Ensure(overwriteProtection.History.Count == 2,
            "Restore did not protect the file it replaced.");
        Ensure(
            await File.ReadAllTextAsync(restoreCollisionPath)
                == "This unrelated file must survive restore.",
            "Restore overwrote a pre-existing neighboring sidecar file.");

        var raceDestination = Path.Combine(root, "race-destination.txt");
        await File.WriteAllTextAsync(raceDestination, "approved version");
        var raceIncomingBytes = RandomNumberGenerator.GetBytes(1024);
        var raceIncomingHash = Convert.ToHexString(
                SHA256.HashData(raceIncomingBytes))
            .ToLowerInvariant();
        var raceApproval = await overwriteProtection.AnalyzeAsync(
            raceDestination,
            raceIncomingHash);
        await File.WriteAllTextAsync(raceDestination, "changed after approval");
        var raceTemporary = Path.Combine(root, "race-download.part");
        await File.WriteAllBytesAsync(raceTemporary, raceIncomingBytes);
        var staleApprovalRejected = false;
        try
        {
            await overwriteProtection.CommitVerifiedDownloadAsync(
                raceTemporary,
                raceDestination,
                raceIncomingHash,
                overwriteApproved: true,
                approvedExistingSha256: raceApproval.ExistingSha256);
        }
        catch (IOException)
        {
            staleApprovalRejected = true;
        }
        Ensure(
            staleApprovalRejected
            && await File.ReadAllTextAsync(raceDestination)
                == "changed after approval",
            "A stale overwrite approval replaced a file that changed.");
        File.Delete(raceTemporary);

        var manualDelete = overwriteProtection.History[0];
        var manualDeletePath = manualDelete.StoredPath;
        await overwriteProtection.DeleteBackupAsync(manualDelete.Id);
        Ensure(!File.Exists(manualDeletePath),
            "Manual cleanup did not delete the managed backup.");
        Ensure((await File.ReadAllBytesAsync(destination))
                .SequenceEqual(previousDestinationBytes),
            "Manual history cleanup modified the user's current file.");

        var historyPaths = overwriteProtection.History
            .Select(item => item.StoredPath)
            .ToArray();
        await overwriteProtection.RemoveExpiredAsync(
            DateTimeOffset.UtcNow.AddDays(8));
        Ensure(overwriteProtection.History.Count == 0,
            "Seven-day overwrite history was not cleaned.");
        Ensure(historyPaths.All(path => !File.Exists(path)),
            "Expired managed overwrite backup was not deleted.");
        Ensure((await File.ReadAllBytesAsync(destination))
                .SequenceEqual(previousDestinationBytes),
            "History cleanup modified the user's current file.");

        var outsideHistoryPath = Path.Combine(root, "outside-history.txt");
        await File.WriteAllTextAsync(outsideHistoryPath, "Never delete history outsider.");
        overwriteProtection.History.Add(new ProtectedFileBackup
        {
            Id = Guid.NewGuid().ToString("N"),
            OriginalPath = destination,
            OriginalFileName = Path.GetFileName(destination),
            StoredPath = outsideHistoryPath,
            Size = new FileInfo(outsideHistoryPath).Length,
            Sha256 = "",
            CreatedAtUtc = DateTimeOffset.UtcNow.AddDays(-8)
        });
        await overwriteProtection.RemoveExpiredAsync(DateTimeOffset.UtcNow);
        Ensure(File.Exists(outsideHistoryPath),
            "History cleanup deleted a file outside its managed directory.");

        var keepBothBase = Path.Combine(root, "scene-copy.blend");
        await File.WriteAllTextAsync(keepBothBase, "occupied");
        var keepBothPath = OverwriteProtectionCoordinator.GetAvailableCopyPath(
            keepBothBase);
        Ensure(keepBothPath.EndsWith("scene-copy (1).blend", StringComparison.Ordinal),
            "Keep-both naming did not create the expected numbered path.");

        var announcementAddresses = DiscoveryService.GetAnnouncementAddresses();
        Ensure(announcementAddresses.Any(address => address.Equals(System.Net.IPAddress.Broadcast)),
            "Discovery did not include the IPv4 broadcast fallback.");
        Ensure(announcementAddresses.Any(address => address.ToString() == "239.255.43.62"),
            "Discovery did not include the multicast address.");

        var observedPairedDevice = new RemoteDevice
        {
            Id = stateA.DeviceId,
            Name = stateA.DeviceName,
            Address = "192.0.2.10",
            Port = 43621,
            CertificateFingerprint = certificateA.GetCertHashString(
                HashAlgorithmName.SHA256),
            LastSeenUtc = DateTimeOffset.UtcNow,
            IsOnline = true,
            IsPaired = true
        };
        var receivingSideCard = new RemoteDevice
        {
            Id = stateA.DeviceId,
            Name = stateA.DeviceName,
            Address = observedPairedDevice.Address,
            Port = observedPairedDevice.Port,
            CertificateFingerprint = observedPairedDevice.CertificateFingerprint,
            LastSeenUtc = DateTimeOffset.UtcNow,
            IsOnline = true,
            IsPaired = false
        };
        Ensure(
            PairedEndpointRefreshPolicy.RequiresVerification(
                receivingSideCard,
                observedPairedDevice),
            "The receiving computer did not promote an existing device card after pairing.");
        receivingSideCard.IsPaired = true;
        receivingSideCard.IsOnline = false;
        Ensure(
            PairedEndpointRefreshPolicy.RequiresVerification(
                receivingSideCard,
                observedPairedDevice),
            "An offline paired device was not scheduled for secure reconnection.");
        receivingSideCard.IsOnline = true;
        Ensure(
            !PairedEndpointRefreshPolicy.RequiresVerification(
                receivingSideCard,
                observedPairedDevice),
            "An unchanged verified endpoint was scheduled for redundant verification.");

        Console.WriteLine(
            $"PASS snapshot={published.Size} bytes, files={remoteFiles.Count}, " +
            $"download={pulledBytes.Length} bytes, tls=ok, resume=ok, sha256=ok, " +
            "retention=5m|15m|1d, expiry=ok, original=safe, " +
            "samehash=skip, overwrite=protected, restore=ok, history7d=ok, " +
            "folder=ok, folderpath=bounded, zipslip=blocked, zipbomb=blocked, " +
            "clipboard=text|image|bounded, pairing=rate-limited, transfer=bounded, " +
            "connections=bounded, restore-sidecar=safe, overwrite-race=blocked, " +
            "discovery=multicast|broadcast, paired-refresh=receiver|offline");
        return 0;
    }
    catch (Exception exception)
    {
        Console.Error.WriteLine("FAIL " + exception);
        return 1;
    }
}

static void Ensure(bool condition, string message)
{
    if (!condition)
    {
        throw new InvalidOperationException(message);
    }
}
