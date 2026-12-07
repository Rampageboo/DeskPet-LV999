namespace LocalShelf.Models;

public enum ShelfRetentionPeriod
{
    FiveMinutes = 5,
    FifteenMinutes = 15,
    OneDay = 1440
}

public static class ShelfRetentionPolicy
{
    public const ShelfRetentionPeriod Default = ShelfRetentionPeriod.FifteenMinutes;

    public static IReadOnlyList<ShelfRetentionPeriod> Allowed { get; } =
    [
        ShelfRetentionPeriod.FiveMinutes,
        ShelfRetentionPeriod.FifteenMinutes,
        ShelfRetentionPeriod.OneDay
    ];

    public static TimeSpan GetDuration(ShelfRetentionPeriod period) =>
        period switch
        {
            ShelfRetentionPeriod.FiveMinutes => TimeSpan.FromMinutes(5),
            ShelfRetentionPeriod.FifteenMinutes => TimeSpan.FromMinutes(15),
            ShelfRetentionPeriod.OneDay => TimeSpan.FromDays(1),
            _ => throw new ArgumentOutOfRangeException(
                nameof(period),
                period,
                "Shelf retention must be 5 minutes, 15 minutes, or 1 day.")
        };

    public static string GetDisplayName(ShelfRetentionPeriod period) =>
        period switch
        {
            ShelfRetentionPeriod.FiveMinutes => "5 minutes",
            ShelfRetentionPeriod.FifteenMinutes => "15 minutes",
            ShelfRetentionPeriod.OneDay => "1 day",
            _ => throw new ArgumentOutOfRangeException(nameof(period), period, null)
        };
}
