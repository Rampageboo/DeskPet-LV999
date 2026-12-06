using System.Collections.ObjectModel;
using System.Security.Cryptography;
using LocalShelf.Models;

namespace LocalShelf.Features.ClipboardShelf;

public sealed class ClipboardShelfService
{
    private readonly ClipboardShelfStore _store;
    private readonly SemaphoreSlim _gate = new(1, 1);

    public ClipboardShelfService(ClipboardShelfStore store)
    {
        _store = store;
    }

    public ObservableCollection<ClipboardShelfItem> Items { get; } = [];

    public async Task InitializeAsync(CancellationToken cancellationToken = default)
    {
        var items = await _store.LoadAsync(cancellationToken);
        foreach (var item in items.Where(item =>
                     item.Kind == ClipboardShelfItemKind.Text
                     || item.StoredPath is not null
                     && _store.IsManagedContentPath(item.StoredPath)
                     && File.Exists(item.StoredPath)))
        {
            Items.Add(item);
        }

        await RemoveExpiredAsync(DateTimeOffset.UtcNow, cancellationToken);
        await _store.SaveAsync(Items, cancellationToken);
    }

    public ClipboardShelfItem? FindAvailable(string id, DateTimeOffset nowUtc) =>
        Items.FirstOrDefault(item =>
            string.Equals(item.Id, id, StringComparison.Ordinal)
            && nowUtc < item.ExpiresAtUtc);

    public async Task<ClipboardShelfItem> PublishTextAsync(
        string text,
        ShelfRetentionPeriod retention,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            throw new ArgumentException("Clipboard text is empty.", nameof(text));
        }

        if (text.Length > 256 * 1024)
        {
            throw new ArgumentException(
                "Clipboard text must be 256 KB or smaller.",
                nameof(text));
        }

        _ = ShelfRetentionPolicy.GetDuration(retention);
        var item = new ClipboardShelfItem
        {
            Id = Guid.NewGuid().ToString("N"),
            Kind = ClipboardShelfItemKind.Text,
            DisplayName = "Text snippet",
            Text = text,
            Size = System.Text.Encoding.UTF8.GetByteCount(text),
            SharedAtUtc = DateTimeOffset.UtcNow,
            Retention = retention
        };
        await AddAsync(item, cancellationToken);
        return item;
    }

    public async Task<ClipboardShelfItem> PublishImageAsync(
        string sourcePngPath,
        ShelfRetentionPeriod retention,
        CancellationToken cancellationToken = default)
    {
        if (!File.Exists(sourcePngPath))
        {
            throw new FileNotFoundException("Clipboard image is missing.", sourcePngPath);
        }

        _ = ShelfRetentionPolicy.GetDuration(retention);
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var id = Guid.NewGuid().ToString("N");
            var storedPath = Path.Combine(_store.ContentPath, id + ".png");
            File.Copy(sourcePngPath, storedPath, false);
            string hash;
            await using (var input = File.OpenRead(storedPath))
            {
                hash = Convert.ToHexString(
                        await SHA256.HashDataAsync(input, cancellationToken))
                    .ToLowerInvariant();
            }

            var item = new ClipboardShelfItem
            {
                Id = id,
                Kind = ClipboardShelfItemKind.Image,
                DisplayName = "Clipboard image",
                StoredPath = storedPath,
                Size = new FileInfo(storedPath).Length,
                Sha256 = hash,
                SharedAtUtc = DateTimeOffset.UtcNow,
                Retention = retention
            };
            Items.Insert(0, item);
            await _store.SaveAsync(Items, cancellationToken);
            return item;
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<IReadOnlyList<ClipboardShelfItem>> RemoveExpiredAsync(
        DateTimeOffset nowUtc,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var expired = Items
                .Where(item => nowUtc >= item.ExpiresAtUtc)
                .ToArray();
            if (expired.Length == 0)
            {
                return expired;
            }

            foreach (var item in expired)
            {
                Items.Remove(item);
            }

            await _store.SaveAsync(Items, cancellationToken);
            foreach (var item in expired)
            {
                DeleteManagedContent(item);
            }

            return expired;
        }
        finally
        {
            _gate.Release();
        }
    }

    private async Task AddAsync(
        ClipboardShelfItem item,
        CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            Items.Insert(0, item);
            await _store.SaveAsync(Items, cancellationToken);
        }
        finally
        {
            _gate.Release();
        }
    }

    private void DeleteManagedContent(ClipboardShelfItem item)
    {
        if (item.StoredPath is not null
            && _store.IsManagedContentPath(item.StoredPath)
            && File.Exists(item.StoredPath))
        {
            File.Delete(item.StoredPath);
        }
    }
}
