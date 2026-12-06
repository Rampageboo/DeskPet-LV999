using LocalShelf.Models;

namespace LocalShelf.Networking;

public static class PairedEndpointRefreshPolicy
{
    public static bool RequiresVerification(
        RemoteDevice? current,
        RemoteDevice observed) =>
        current is null
        || !current.IsPaired
        || !current.IsOnline
        || !string.Equals(
            current.Address,
            observed.Address,
            StringComparison.Ordinal)
        || current.Port != observed.Port;
}
