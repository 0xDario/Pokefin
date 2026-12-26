import { readFileSync } from "fs";
import { join } from "path";
import {
  ANNUALISATION_FACTOR,
  DAYS_PER_YEAR,
  PRODUCT_VOLATILITY_LOOKBACK_POINTS,
  RETURN_WINDOW_DAYS,
  SET_FALLBACK_LONG_WINDOW_DAYS,
  SET_FALLBACK_SHORT_WINDOW_DAYS,
  cagrPercent,
  dateKeyUtcMs,
  daysSinceUtcMs,
  isUpcomingRelease,
  getHistoryMetrics,
  getMaxDrawdownPercent,
  getRangePrices,
  getReturnPercent,
  getTrackedGrowth,
  getVolatilityPercent,
  maxDrawdownPercent,
  percentChange,
  perDay,
  rangePoints,
  releaseDateUtcMs,
  returnAnchorToleranceDays,
  toDailyPoints,
  volatilityPercent,
  type HistoryRow,
} from "../marketMath";

function makeHistory(
  entries: Array<{ recordedAt: string; usdPrice: number }>
): HistoryRow[] {
  return entries.map((entry) => ({
    recorded_at: entry.recordedAt,
    usd_price: entry.usdPrice,
  }));
}

describe("getReturnPercent", () => {
  it("uses the newest point as current price for ascending history", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-01T00:00:00Z", usdPrice: 100 },
      { recordedAt: "2026-02-03T00:00:00Z", usdPrice: 110 },
      { recordedAt: "2026-02-08T00:00:00Z", usdPrice: 130 },
      { recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 },
    ]);

    expect(
      getReturnPercent(history, 7, new Date("2026-02-10T12:00:00Z"))
    ).toBeCloseTo(27.2727, 3);
  });

  it("returns null when latest data is older than the requested window", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-01T00:00:00Z", usdPrice: 100 },
      { recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 },
    ]);

    expect(getReturnPercent(history, 7, new Date("2026-02-20T00:00:00Z"))).toBeNull();
  });

  it("returns null when there is not enough history", () => {
    const history = makeHistory([{ recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 }]);
    expect(getReturnPercent(history, 7, new Date("2026-02-10T12:00:00Z"))).toBeNull();
  });

  it("returns null when the past price is 0", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-01T00:00:00Z", usdPrice: 0 },
      { recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 },
    ]);
    expect(getReturnPercent(history, 7, new Date("2026-02-10T12:00:00Z"))).toBeNull();
  });

  // Same limits as migration 0054: exactly the day before for 1D, 7 days for
  // 7D and 1M, 14 for the rest.
  it.each([
    [1, "2026-09-29", 50],
    [1, "2026-09-28", null],
    [7, "2026-09-16", 50],
    [7, "2026-09-15", null],
    [30, "2026-08-24", 50],
    [30, "2026-08-23", null],
    [90, "2026-06-18", 50],
    [90, "2026-06-17", null],
    [365, "2025-09-16", 50],
    [365, "2025-09-15", null],
  ])("measures a %i-day return from %s only if that is close enough", (days, day, expected) => {
    const history = makeHistory([
      { recordedAt: `${day}T04:00:00Z`, usdPrice: 100 },
      { recordedAt: "2026-09-30T04:00:00Z", usdPrice: 150 },
    ]);
    const result = getReturnPercent(history, days, new Date("2026-09-30T12:00:00Z"));
    if (expected === null) expect(result).toBeNull();
    else expect(result).toBeCloseTo(expected, 6);
  });
});

describe("a 1D return", () => {
  const history = makeHistory([
    { recordedAt: "2026-09-28T04:00:00", usdPrice: 100 },
    { recordedAt: "2026-09-29T04:00:00", usdPrice: 110 },
  ]);

  it("compares today with yesterday", () => {
    expect(getReturnPercent(history, 1, new Date("2026-09-29T12:00:00Z"))).toBeCloseTo(10, 6);
  });

  it("is blank until today has a price, not a flat 0%", () => {
    expect(getReturnPercent(history, 1, new Date("2026-09-30T00:30:00Z"))).toBeNull();
  });
});

describe("rangePoints", () => {
  const days = (...keys: string[]) => keys.map((dateKey, index) => ({ dateKey, price: index + 1 }));
  const now = new Date("2026-09-30T12:00:00Z");
  const keysOf = (keys: string[], range: number) => {
    const { points, fromStart } = rangePoints(days(...keys), range, now);
    return { keys: points.map((point) => point.dateKey), fromStart };
  };

  it("starts with the price in force on the first day", () => {
    expect(keysOf(["2026-09-22", "2026-09-23", "2026-09-24", "2026-09-30"], 7)).toEqual({
      keys: ["2026-09-23", "2026-09-24", "2026-09-30"],
      fromStart: true,
    });
    // Nothing recorded on the 23rd: the price of the 21st still counted then.
    expect(keysOf(["2026-09-20", "2026-09-21", "2026-09-24"], 7)).toEqual({
      keys: ["2026-09-21", "2026-09-24"],
      fromStart: true,
    });
  });

  it("starts with the first price inside when the one before is too old, or there is none", () => {
    expect(keysOf(["2026-09-15", "2026-09-26"], 7)).toEqual({ keys: ["2026-09-26"], fromStart: false });
    expect(keysOf(["2026-09-26", "2026-09-27"], 7)).toEqual({
      keys: ["2026-09-26", "2026-09-27"],
      fromStart: false,
    });
    expect(keysOf([], 7)).toEqual({ keys: [], fromStart: false });
  });

  it("gives a sparkline the same first and last price as the return", () => {
    const history = makeHistory([
      { recordedAt: "2026-09-21T04:00:00", usdPrice: 90 },
      { recordedAt: "2026-09-23T04:00:00", usdPrice: 120 },
      { recordedAt: "2026-09-24T04:00:00", usdPrice: 100 },
      { recordedAt: "2026-09-30T04:00:00", usdPrice: 110 },
    ]);
    expect(getRangePrices(history, 7, now)).toEqual([120, 100, 110]);
    expect(getReturnPercent(history, 7, now)).toBeLessThan(0);
  });
});

describe("offset-less recorded_at is UTC (F122)", () => {
  it("gives the same return for Z and offset-less spellings", () => {
    const ref = new Date("2026-02-10T12:00:00Z");
    const rows = [
      ["2026-02-01T00:00:00", 100],
      ["2026-02-03T00:00:00", 110],
      ["2026-02-08T00:00:00", 130],
      ["2026-02-10T00:00:00", 140],
    ] as const;
    const withZ = makeHistory(rows.map(([r, p]) => ({ recordedAt: `${r}Z`, usdPrice: p })));
    const bare = makeHistory(rows.map(([r, p]) => ({ recordedAt: r, usdPrice: p })));
    const spaced = makeHistory(
      rows.map(([r, p]) => ({ recordedAt: r.replace("T", " "), usdPrice: p }))
    );
    const expected = getReturnPercent(withZ, 7, ref);
    expect(expected).toBeCloseTo(27.2727, 3);
    expect(getReturnPercent(bare, 7, ref)).toBeCloseTo(expected!, 10);
    expect(getReturnPercent(spaced, 7, ref)).toBeCloseTo(expected!, 10);
  });

  it("picks the UTC row at the window edge in every zone", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-01T01:00:00", usdPrice: 100 },
      { recordedAt: "2026-02-03T01:00:00", usdPrice: 110 },
      { recordedAt: "2026-02-10T01:00:00", usdPrice: 132 },
    ]);
    expect(
      getReturnPercent(history, 7, new Date("2026-02-10T02:00:00Z"))
    ).toBeCloseTo(20, 10);
  });

  it("anchors on the UTC calendar day like the RPC, not on now minus 7x24h", () => {
    // 02:00 UTC, before the day's 04:00 UTC scrape. The RPC's anchor is the
    // newest row with day <= 2026-02-03, i.e. the 02-03 04:00 row: (132-110)/110.
    // An instant comparison (now - 7 days = 02-03T02:00Z) rejected that row and
    // used the 02-02 row instead (32%), disagreeing with the server.
    const history = makeHistory([
      { recordedAt: "2026-02-02T04:00:00", usdPrice: 100 },
      { recordedAt: "2026-02-03T04:00:00", usdPrice: 110 },
      { recordedAt: "2026-02-10T01:00:00", usdPrice: 132 },
    ]);
    expect(
      getReturnPercent(history, 7, new Date("2026-02-10T02:00:00Z"))
    ).toBeCloseTo(20, 10);
  });

  it("finds no 7D anchor the RPC does not have (east-of-UTC regression)", () => {
    // Seven daily rows at 04:00 UTC, 2026-09-24 .. 2026-09-30, evaluated at
    // 2026-09-30T20:00Z. Target day 2026-09-23: no row on or before it, so the
    // RPC and this function both give null.
    const history = makeHistory(
      ["24", "25", "26", "27", "28", "29", "30"].map((d, i) => ({
        recordedAt: `2026-09-${d}T04:00:00`,
        usdPrice: 100 + i,
      }))
    );
    expect(
      getReturnPercent(history, 7, new Date("2026-09-30T20:00:00Z"))
    ).toBeNull();
  });

  it("growth is the same for Z and offset-less spellings", () => {
    const a = makeHistory([
      { recordedAt: "2025-02-10T04:00:00Z", usdPrice: 100 },
      { recordedAt: "2026-02-10T04:00:00Z", usdPrice: 121 },
    ]);
    const b = makeHistory([
      { recordedAt: "2025-02-10 04:00:00", usdPrice: 100 },
      { recordedAt: "2026-02-10T04:00:00", usdPrice: 121 },
    ]);
    expect(getTrackedGrowth(b[0], b)).toEqual(getTrackedGrowth(a[0], a));
  });
});

describe("CAGR", () => {
  const DAY = 86_400_000;

  it("is the yearly rate over a year or more", () => {
    expect(cagrPercent(100, 121, 0, 365 * DAY)).toBeCloseTo(21, 10);
    expect(cagrPercent(100, 121, 0, 730 * DAY)).toBeCloseTo(10, 10);
  });

  it("is never extrapolated from less than a year", () => {
    // 4 days at +4% a day used to print +165311103.62%.
    expect(cagrPercent(100, 117, 0, 4 * DAY)).toBeNull();
    expect(cagrPercent(100, 121, 0, 364 * DAY)).toBeNull();
  });

  it("is null for a non-positive price or span", () => {
    expect(cagrPercent(0, 10, 0, 400 * DAY)).toBeNull();
    expect(cagrPercent(10, 0, 0, 400 * DAY)).toBeNull();
    expect(cagrPercent(10, 20, 1000, 1000)).toBeNull();
    expect(cagrPercent(10, 20, null, 400 * DAY)).toBeNull();
  });
});

describe("growth since the first recorded price", () => {
  const last = makeHistory([{ recordedAt: "2026-02-10T00:10:00", usdPrice: 121 }]);

  it("gives a yearly rate from the 365th day, whatever the hour of the scrape", () => {
    const [first] = makeHistory([{ recordedAt: "2025-02-10T23:50:00", usdPrice: 100 }]);
    expect(getTrackedGrowth(first, last)).toEqual({
      since: "2025-02-10",
      changePercent: expect.closeTo(21, 10),
      cagr: expect.closeTo(21, 10),
    });
  });

  it("gives only the plain change and its start before that", () => {
    const [first] = makeHistory([{ recordedAt: "2025-12-24T04:00:00", usdPrice: 100 }]);
    expect(getTrackedGrowth(first, last)).toEqual({
      since: "2025-12-24",
      changePercent: expect.closeTo(21, 10),
      cagr: null,
    });
  });

  it("needs two different days", () => {
    expect(getTrackedGrowth(last[0], last)).toBeNull();
    expect(getTrackedGrowth(null, last)).toBeNull();
    expect(getTrackedGrowth(last[0], [])).toBeNull();
  });
});

describe("percentChange and perDay", () => {
  it("percentChange is null from a non-positive base", () => {
    expect(percentChange(100, 90)).toBeCloseTo(-10, 10);
    expect(percentChange(0, 90)).toBeNull();
  });

  it("perDay needs a positive day count", () => {
    expect(perDay(100, 4)).toBe(25);
    expect(perDay(100, 0)).toBeNull();
    expect(perDay(null, 4)).toBeNull();
    expect(perDay(100, null)).toBeNull();
  });
});

describe("toDailyPoints", () => {
  it("keeps the first reading of each UTC day, oldest first", () => {
    const history = makeHistory([
      { recordedAt: "2026-03-01T01:00:00", usdPrice: 10 },
      { recordedAt: "2026-03-01T20:00:00", usdPrice: 11 },
      { recordedAt: "2026-03-02 05:00:00", usdPrice: 12 },
      { recordedAt: "not a date", usdPrice: 99 },
    ]);
    expect(toDailyPoints(history)).toEqual([
      { dateKey: "2026-03-01", price: 10 },
      { dateKey: "2026-03-02", price: 12 },
    ]);
  });

  it("sorts the days when the history is not in order", () => {
    const history = makeHistory(
      [3, 1, 2].map((day) => ({ recordedAt: `2026-03-0${day}T00:00:00`, usdPrice: day }))
    );
    expect(toDailyPoints(history).map((p) => p.price)).toEqual([1, 2, 3]);
  });
});

describe("max drawdown", () => {
  it("is the largest fall from a running peak, as a positive percent", () => {
    expect(maxDrawdownPercent([100, 120, 90, 110, 60, 130])).toBeCloseTo(50, 10);
  });

  it("is 0 for a series that never fell and null below 2 points", () => {
    expect(maxDrawdownPercent([1, 2, 3])).toBe(0);
    expect(maxDrawdownPercent([5])).toBeNull();
  });

  it("skips a zero peak instead of dividing by it", () => {
    expect(maxDrawdownPercent([0, 0, 10, 5])).toBeCloseTo(50, 10);
  });

  it("covers the same days as the return, so a longer range never has a smaller one", () => {
    const now = new Date("2026-03-31T12:00:00Z");
    const history = makeHistory([
      { recordedAt: "2025-03-01T00:00:00", usdPrice: 1000 }, // too old for any range
      { recordedAt: "2026-03-22T00:00:00", usdPrice: 200 },
      { recordedAt: "2026-03-23T00:00:00", usdPrice: 100 },
      // The 24th is missing: a 7D range starts from the 23rd's price.
      { recordedAt: "2026-03-25T00:00:00", usdPrice: 80 },
      { recordedAt: "2026-03-31T00:00:00", usdPrice: 120 },
    ]);
    expect(getMaxDrawdownPercent(history, 7, now)).toBeCloseTo(20, 10);
    expect(getMaxDrawdownPercent(history, 30, now)).toBeCloseTo(60, 10);
    expect(getHistoryMetrics(history, history[0], now).maxDrawdown).toBeCloseTo(60, 10);
  });
});

describe("volatility", () => {
  // Changes +10%, -10%, +10%: mean 10/3, population variance 800/9.
  const prices = [100, 110, 99, 108.9];
  const daily = Math.sqrt(800 / 9);

  it("daily is the population std-dev of daily % changes (the /stats and SQL unit)", () => {
    expect(volatilityPercent(prices, "daily")).toBeCloseTo(daily, 10);
  });

  it("annualised is daily times sqrt(365) (the /market and product page unit)", () => {
    expect(volatilityPercent(prices, "annualised")).toBeCloseTo(daily * Math.sqrt(365), 8);
  });

  it("needs 3 prices and 2 usable changes", () => {
    expect(volatilityPercent([100, 110], "daily")).toBeNull();
    expect(volatilityPercent([0, 0, 100], "daily")).toBeNull();
  });

  it("uses only the newest lookbackPoints daily prices", () => {
    const history = makeHistory(
      [500, 1, 100, 110, 99, 108.9].map((usdPrice, index) => ({
        recordedAt: `2026-03-0${index + 1}T00:00:00`,
        usdPrice,
      }))
    );
    expect(
      getVolatilityPercent(history, { lookbackPoints: 4, unit: "daily" })
    ).toBeCloseTo(daily, 10);
  });
});

describe("dates", () => {
  it("parses a release date key without the runtime zone", () => {
    expect(releaseDateUtcMs("2026-03-27")).toBe(Date.UTC(2026, 2, 27));
    expect(releaseDateUtcMs("2026-03-27T00:00:00")).toBe(Date.UTC(2026, 2, 27));
    expect(releaseDateUtcMs("2026-03-27 10:00:00")).toBe(Date.UTC(2026, 2, 27));
    expect(releaseDateUtcMs("27/03/2026")).toBeNull();
    expect(releaseDateUtcMs(null)).toBeNull();
    expect(dateKeyUtcMs("2026-13-01")).toBeNull();
  });

  it("counts whole UTC days since a start, never negative", () => {
    const today = Date.UTC(2026, 2, 30);
    expect(daysSinceUtcMs(Date.UTC(2026, 2, 27), today)).toBe(3);
    expect(daysSinceUtcMs(today, today)).toBe(0);
    expect(daysSinceUtcMs(null, today)).toBeNull();
  });

  it("has no days since a release that is still to come", () => {
    const today = Date.UTC(2026, 2, 30);
    expect(daysSinceUtcMs(Date.UTC(2026, 3, 2), today)).toBeNull();
    expect(isUpcomingRelease("2026-04-02", Date.UTC(2026, 3, 1))).toBe(true);
    expect(isUpcomingRelease("2026-04-02T00:00:00", Date.UTC(2026, 3, 1))).toBe(true);
    expect(isUpcomingRelease("2026-04-01", Date.UTC(2026, 3, 1))).toBe(false);
    expect(isUpcomingRelease("", today)).toBe(false);
    expect(isUpcomingRelease(null, today)).toBe(false);
  });
});

// /methodology and metricDefinitions.ts (WP24) print these. A change here is
// a change to numbers on the site and needs a methodology version bump.
describe("exported windows and factors", () => {
  it("hold the numbers the site has always used", () => {
    expect(DAYS_PER_YEAR).toBe(365);
    expect(ANNUALISATION_FACTOR).toBe(Math.sqrt(365));
    expect(PRODUCT_VOLATILITY_LOOKBACK_POINTS).toBe(30);
    expect(SET_FALLBACK_SHORT_WINDOW_DAYS).toBe(90);
    expect(SET_FALLBACK_LONG_WINDOW_DAYS).toBe(365);
    expect(RETURN_WINDOW_DAYS).toEqual({ "1D": 1, "7D": 7, "1M": 30, "3M": 90, "6M": 180, "1Y": 365 });
  });

  it("annualised volatility is daily volatility times ANNUALISATION_FACTOR", () => {
    const prices = [100, 110, 99, 108.9];
    expect(volatilityPercent(prices, "annualised")).toBeCloseTo(
      volatilityPercent(prices, "daily")! * ANNUALISATION_FACTOR,
      10
    );
  });

  it("the set fallback windows equal the SQL windows they stand in for", () => {
    // From frontend/app/lib/__tests__ up four levels is the repo root.
    const sql = readFileSync(
      join(__dirname, "../../../../migrations/0054_market_return_windows.sql"),
      "utf8"
    ).replace(/\s+/g, " ");
    expect(sql).toContain(`h.recorded_at >= current_date - ${SET_FALLBACK_SHORT_WINDOW_DAYS} WINDOW w AS`);
    // The 1-year range starts at the anchor of the 1-year return, else inside it.
    const lastDay = SET_FALLBACK_LONG_WINDOW_DAYS - 1;
    const oldest = SET_FALLBACK_LONG_WINDOW_DAYS + returnAnchorToleranceDays(SET_FALLBACK_LONG_WINDOW_DAYS);
    expect(sql).toContain(
      `a.recorded_at < current_date - ${lastDay} AND a.recorded_at >= current_date - ${oldest} ` +
        `ORDER BY a.recorded_at DESC LIMIT 1 ), current_date - ${lastDay}) WINDOW w AS`
    );
  });
});
