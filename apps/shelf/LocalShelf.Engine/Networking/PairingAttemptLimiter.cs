using System.Net;

namespace LocalShelf.Networking;

internal sealed class PairingAttemptLimiter
{
    private const int MaximumFailures = 5;
    private static readonly TimeSpan FailureWindow = TimeSpan.FromMinutes(1);
    private static readonly TimeSpan LockoutDuration = TimeSpan.FromMinutes(2);

    private readonly object _gate = new();
    private readonly Dictionary<IPAddress, AttemptState> _states = [];

    public bool CanAttempt(
        IPAddress address,
        DateTimeOffset nowUtc,
        out TimeSpan retryAfter)
    {
        lock (_gate)
        {
            if (!_states.TryGetValue(address, out var state))
            {
                retryAfter = TimeSpan.Zero;
                return true;
            }

            if (state.BlockedUntilUtc > nowUtc)
            {
                retryAfter = state.BlockedUntilUtc - nowUtc;
                return false;
            }

            if (nowUtc - state.WindowStartedUtc >= FailureWindow)
            {
                _states.Remove(address);
            }

            retryAfter = TimeSpan.Zero;
            return true;
        }
    }

    public void RecordFailure(IPAddress address, DateTimeOffset nowUtc)
    {
        lock (_gate)
        {
            if (!_states.TryGetValue(address, out var state)
                || nowUtc - state.WindowStartedUtc >= FailureWindow)
            {
                state = new AttemptState(nowUtc, 0, DateTimeOffset.MinValue);
            }

            var failures = state.Failures + 1;
            var blockedUntil = failures >= MaximumFailures
                ? nowUtc.Add(LockoutDuration)
                : DateTimeOffset.MinValue;
            _states[address] = state with
            {
                Failures = failures,
                BlockedUntilUtc = blockedUntil
            };
        }
    }

    public void RecordSuccess(IPAddress address)
    {
        lock (_gate)
        {
            _states.Remove(address);
        }
    }

    private sealed record AttemptState(
        DateTimeOffset WindowStartedUtc,
        int Failures,
        DateTimeOffset BlockedUntilUtc);
}
