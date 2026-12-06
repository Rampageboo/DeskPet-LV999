using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
using LocalShelf.Models;

namespace LocalShelf.Services;

public sealed class AppStorage
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        WriteIndented = true
    };

    private readonly SemaphoreSlim _gate = new(1, 1);

    public AppStorage(string? rootPath = null)
    {
        RootPath = rootPath ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "LocalShelf");
        ShelfPath = Path.Combine(RootPath, "Shelf");
        StatePath = Path.Combine(RootPath, "state.json");
        LibraryPath = Path.Combine(RootPath, "library.json");
        Directory.CreateDirectory(ShelfPath);
    }

    public string RootPath { get; }
    public string ShelfPath { get; }
    public string StatePath { get; }
    public string LibraryPath { get; }

    public bool IsManagedShelfPath(string path)
    {
        try
        {
            var shelfRoot = Path.GetFullPath(ShelfPath)
                .TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar)
                + Path.DirectorySeparatorChar;
            var candidate = Path.GetFullPath(path);
            return candidate.StartsWith(shelfRoot, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception exception) when (
            exception is ArgumentException
                or NotSupportedException
                or PathTooLongException)
        {
            return false;
        }
    }

    public async Task<AppState> LoadStateAsync(CancellationToken cancellationToken = default)
    {
        AppState state;
        if (File.Exists(StatePath))
        {
            await using var input = File.OpenRead(StatePath);
            state = await JsonSerializer.DeserializeAsync<AppState>(input, JsonOptions, cancellationToken)
                ?? new AppState();
        }
        else
        {
            state = new AppState();
        }

        if (string.IsNullOrWhiteSpace(state.CertificatePfxBase64))
        {
            var password = Convert.ToHexString(RandomNumberGenerator.GetBytes(24));
            using var rsa = RSA.Create(2048);
            var request = new CertificateRequest(
                $"CN=LocalShelf-{state.DeviceId}",
                rsa,
                HashAlgorithmName.SHA256,
                RSASignaturePadding.Pkcs1);
            request.CertificateExtensions.Add(
                new X509BasicConstraintsExtension(false, false, 0, true));
            request.CertificateExtensions.Add(
                new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature, true));
            request.CertificateExtensions.Add(
                new X509SubjectKeyIdentifierExtension(request.PublicKey, false));

            using var certificate = request.CreateSelfSigned(
                DateTimeOffset.UtcNow.AddDays(-1),
                DateTimeOffset.UtcNow.AddYears(10));
            state.CertificatePassword = password;
            state.CertificatePfxBase64 = Convert.ToBase64String(
                certificate.Export(X509ContentType.Pfx, password));
            await SaveStateAsync(state, cancellationToken);
        }

        return state;
    }

    public X509Certificate2 LoadCertificate(AppState state) =>
        new(
            Convert.FromBase64String(state.CertificatePfxBase64),
            state.CertificatePassword,
            X509KeyStorageFlags.Exportable
            | X509KeyStorageFlags.UserKeySet
            | X509KeyStorageFlags.PersistKeySet);

    public async Task SaveStateAsync(AppState state, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            await WriteAtomicAsync(StatePath, state, cancellationToken);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task UpdateStateAsync(
        AppState state,
        Action<AppState> update,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            update(state);
            await WriteAtomicAsync(StatePath, state, cancellationToken);
        }
        finally
        {
            _gate.Release();
        }
    }

    public async Task<List<SharedFile>> LoadLibraryAsync(CancellationToken cancellationToken = default)
    {
        if (!File.Exists(LibraryPath))
        {
            return [];
        }

        await using var input = File.OpenRead(LibraryPath);
        return await JsonSerializer.DeserializeAsync<List<SharedFile>>(input, JsonOptions, cancellationToken)
            ?? [];
    }

    public async Task SaveLibraryAsync(
        IReadOnlyCollection<SharedFile> files,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            await WriteAtomicAsync(LibraryPath, files, cancellationToken);
        }
        finally
        {
            _gate.Release();
        }
    }

    private static async Task WriteAtomicAsync<T>(
        string destination,
        T value,
        CancellationToken cancellationToken)
    {
        var temp = destination + ".tmp";
        await using (var output = new FileStream(
            temp,
            FileMode.Create,
            FileAccess.Write,
            FileShare.None,
            64 * 1024,
            FileOptions.Asynchronous | FileOptions.WriteThrough))
        {
            await JsonSerializer.SerializeAsync(output, value, JsonOptions, cancellationToken);
            await output.FlushAsync(cancellationToken);
        }

        await MoveAtomicWithRetryAsync(temp, destination, cancellationToken);
    }

    private static async Task MoveAtomicWithRetryAsync(
        string source,
        string destination,
        CancellationToken cancellationToken)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                File.Move(source, destination, true);
                return;
            }
            catch (Exception exception) when (
                attempt < 4
                && exception is IOException or UnauthorizedAccessException)
            {
                await Task.Delay(TimeSpan.FromMilliseconds(50 * (attempt + 1)),
                    cancellationToken);
            }
        }
    }
}
