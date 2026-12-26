import {
  getDaysOfSupply,
  getDaysOnSale30d,
  getFreshUsdPrice,
  getLatestPriceRecordedAt,
  isListingsSnapshotFresh,
  isPriceFresh,
  getPriorUnitsSold30d,
  getPulseMissingReason,
  getPulseSignal,
  getUnitsSoldWindow,
  getVolumeTrendPercent,
  getVolumeWindowAnchorKey,
  PULSE_SIGNAL_META,
} from "../marketPulse";
import type {
  PriceHistoryEntry,
  SalesHistoryEntry,
} from "../../components/ProductPrices/types";

function makeSale(
  bucketDate: string,
  quantitySold: number | null,
  granularity: "day" | "week" = "day"
): SalesHistoryEntry {
  return {
    bucket_date: bucketDate,
    granularity,
    quantity_sold: quantitySold,
    transaction_count: null,
    low_sale_price: null,
    high_sale_price: null,
    market_price: null,
  };
}

// Monday, July 6 2026. Local noon is the same UTC day in every zone CI uses.
const REFERENCE_DATE = new Date(2026, 6, 6, 12, 0, 0);

describe("getVolumeTrendPercent", () => {
  it("computes percent change vs the prior window", () => {
    expect(getVolumeTrendPercent(30, 20)).toBeCloseTo(50, 6);
    expect(getVolumeTrendPercent(10, 20)).toBeCloseTo(-50, 6);
  });

  it("returns null when prior is null or zero", () => {
    expect(getVolumeTrendPercent(30, null)).toBeNull();
    expect(getVolumeTrendPercent(30, 0)).toBeNull();
  });

  it("returns null when current is null", () => {
    expect(getVolumeTrendPercent(null, 20)).toBeNull();
  });
});

describe("isListingsSnapshotFresh", () => {
  it("accepts today and the recent past", () => {
    expect(isListingsSnapshotFresh("2026-07-06", REFERENCE_DATE)).toBe(true);
    expect(isListingsSnapshotFresh("2026-07-03", REFERENCE_DATE)).toBe(true);
  });

  it("rejects a snapshot past the tolerance", () => {
    // 4 days old: collection has clearly stalled, so the depth on screen is
    // describing a market that no longer exists.
    expect(isListingsSnapshotFresh("2026-07-02", REFERENCE_DATE)).toBe(false);
    expect(isListingsSnapshotFresh("2026-06-20", REFERENCE_DATE)).toBe(false);
  });

  it("treats a missing snapshot as not fresh", () => {
    expect(isListingsSnapshotFresh(null, REFERENCE_DATE)).toBe(false);
    expect(isListingsSnapshotFresh(undefined, REFERENCE_DATE)).toBe(false);
  });
});

// Noon UTC on July 6 2026, constructed as a UTC date rather than a local one:
// recorded_at carries no offset and its date part is a UTC date key, so the
// price guard compares in UTC on both sides. Building the reference locally
// would make these assertions pass or fail depending on the runner's zone.
const PRICE_REFERENCE_DATE = new Date(Date.UTC(2026, 6, 6, 12, 0, 0));

function makePriceEntry(recordedAt: string): PriceHistoryEntry {
  return { usd_price: 100, recorded_at: recordedAt };
}

describe("isPriceFresh", () => {
  it("accepts today and everything inside the tolerance", () => {
    expect(isPriceFresh("2026-07-06T08:15:00", PRICE_REFERENCE_DATE)).toBe(true);
    expect(isPriceFresh("2026-07-01T08:15:00", PRICE_REFERENCE_DATE)).toBe(true);
    // Exactly 14 days back is the oldest price still allowed to render.
    expect(isPriceFresh("2026-06-22T00:00:01", PRICE_REFERENCE_DATE)).toBe(true);
  });

  it("rejects a price past the tolerance", () => {
    // One day beyond the boundary: 15 days with nothing recorded is no longer
    // a run of missed scrapes, it is a product that cannot be priced.
    expect(isPriceFresh("2026-06-21T23:59:59", PRICE_REFERENCE_DATE)).toBe(false);
    expect(isPriceFresh("2026-05-08T10:00:00", PRICE_REFERENCE_DATE)).toBe(false);
  });

  it("rejects the two production products with dead TCGPlayer SKUs", () => {
    // Both still carry a non-null usd_price that rendered as current before
    // this guard: id 415 at $1,649.99 and id 42 at $449.95.
    const today = new Date(Date.UTC(2026, 7, 11, 12, 0, 0));
    expect(isPriceFresh("2026-06-17T04:12:33", today)).toBe(false);
    expect(isPriceFresh("2026-05-08T04:07:55", today)).toBe(false);
  });

  it("reads both PostgREST timestamp spellings", () => {
    expect(isPriceFresh("2026-07-06 08:15:00", PRICE_REFERENCE_DATE)).toBe(true);
    expect(isPriceFresh("2026-07-06T08:15:00Z", PRICE_REFERENCE_DATE)).toBe(true);
    expect(isPriceFresh("2026-07-06", PRICE_REFERENCE_DATE)).toBe(true);
  });

  it("treats a missing or unparseable timestamp as not fresh", () => {
    expect(isPriceFresh(null, PRICE_REFERENCE_DATE)).toBe(false);
    expect(isPriceFresh(undefined, PRICE_REFERENCE_DATE)).toBe(false);
    expect(isPriceFresh("", PRICE_REFERENCE_DATE)).toBe(false);
    expect(isPriceFresh("last tuesday", PRICE_REFERENCE_DATE)).toBe(false);
  });
});

describe("getLatestPriceRecordedAt", () => {
  it("returns the newest entry regardless of array order", () => {
    const history = [
      makePriceEntry("2026-07-01T09:00:00"),
      makePriceEntry("2026-07-06T09:00:00"),
      makePriceEntry("2026-07-03T09:00:00"),
    ];
    expect(getLatestPriceRecordedAt(history)).toBe("2026-07-06T09:00:00");
  });

  it("returns null for an empty or missing history", () => {
    expect(getLatestPriceRecordedAt([])).toBeNull();
    expect(getLatestPriceRecordedAt(null)).toBeNull();
    expect(getLatestPriceRecordedAt(undefined)).toBeNull();
  });

  it("skips entries whose timestamp is unusable", () => {
    const history = [
      makePriceEntry("2026-07-01T09:00:00"),
      makePriceEntry("whenever"),
    ];
    expect(getLatestPriceRecordedAt(history)).toBe("2026-07-01T09:00:00");
  });
});

describe("getFreshUsdPrice", () => {
  it("returns the price when it was recorded recently enough", () => {
    expect(
      getFreshUsdPrice(449.95, "2026-07-05T09:00:00", PRICE_REFERENCE_DATE)
    ).toBe(449.95);
  });

  it("withholds a price whose newest recording is stale", () => {
    // The value is not wrong, it is old — and null is what callers turn into
    // "--", the same treatment stale volume and listings data get.
    expect(
      getFreshUsdPrice(1649.99, "2026-06-17T09:00:00", PRICE_REFERENCE_DATE)
    ).toBeNull();
  });

  it("withholds a price with no recording at all", () => {
    expect(getFreshUsdPrice(449.95, null, PRICE_REFERENCE_DATE)).toBeNull();
  });

  it("returns null for a missing price even when the timestamp is fresh", () => {
    expect(
      getFreshUsdPrice(null, "2026-07-06T09:00:00", PRICE_REFERENCE_DATE)
    ).toBeNull();
    expect(
      getFreshUsdPrice(undefined, "2026-07-06T09:00:00", PRICE_REFERENCE_DATE)
    ).toBeNull();
    expect(
      getFreshUsdPrice(Number.NaN, "2026-07-06T09:00:00", PRICE_REFERENCE_DATE)
    ).toBeNull();
  });

  it("passes a zero price through rather than treating it as missing", () => {
    // Guards the null check against sliding back to a falsy one, which would
    // make 0 and "unknown" indistinguishable.
    expect(
      getFreshUsdPrice(0, "2026-07-06T09:00:00", PRICE_REFERENCE_DATE)
    ).toBe(0);
  });
});

describe("getDaysOfSupply", () => {
  it("divides available quantity by the daily sales rate", () => {
    // 60 units at 30 sold/30d = 1/day -> 60 days of supply.
    expect(getDaysOfSupply(60, 30, 30)).toBeCloseTo(60, 6);
    // 10 units at 60 sold/30d = 2/day -> 5 days.
    expect(getDaysOfSupply(10, 60, 30)).toBeCloseTo(5, 6);
  });

  it("uses the days a new product has been on sale", () => {
    // 38 units in 10 days, not in 30: 115 days of supply, not 346.
    expect(getDaysOfSupply(438, 38, 10)).toBeCloseTo(115.26, 2);
    expect(getDaysOfSupply(70, 7, 7)).toBeCloseTo(70, 6);
    expect(getDaysOfSupply(70, 6, 6)).toBeNull();
    expect(getDaysOfSupply(70, 6, 0)).toBeNull();
  });

  it("returns null for null inputs or zero sales", () => {
    expect(getDaysOfSupply(null, 30, 30)).toBeNull();
    expect(getDaysOfSupply(60, null, 30)).toBeNull();
    expect(getDaysOfSupply(60, 0, 30)).toBeNull();
  });
});

describe("getDaysOnSale30d", () => {
  const TODAY_MS = Date.UTC(2026, 6, 6);
  const today = new Date(TODAY_MS + 12 * 3_600_000);
  const dayKey = (daysAgo: number) => new Date(TODAY_MS - daysAgo * 86_400_000).toISOString().slice(0, 10);
  /** A figure for every day from `from` days ago up to today's partial one. */
  const daily = (from: number, unitsOn: (daysAgo: number) => number | null = () => 4) =>
    Array.from({ length: from + 1 }, (_, i) => makeSale(dayKey(from - i), unitsOn(from - i)));

  it.each<[string, SalesHistoryEntry[], string | null, number]>([
    ["an old product", daily(60), "2024-01-01", 30],
    ["an old product that rarely sells", daily(60, (d) => (d === 3 ? 1 : 0)), "2024-01-01", 30],
    ["a release 10 days ago, no rows before it", daily(10), dayKey(10), 10],
    ["a release 10 days ago, zeros before it", daily(60, (d) => (d > 10 ? 0 : 4)), dayKey(10), 10],
    ["a release 10 days ago that sold nothing at first", daily(60, (d) => (d > 4 ? 0 : 4)), dayKey(10), 10],
    ["presales in the 5 days before a release 10 days ago", daily(60, (d) => (d > 15 ? 0 : 4)), dayKey(10), 15],
    ["presales from before the window", daily(60, (d) => (d > 40 ? 0 : 4)), dayKey(10), 30],
    ["presales of a set that is not out yet", daily(60, (d) => (d > 9 ? 0 : 4)), dayKey(-5), 9],
    ["figures that begin after the release", daily(12), "2024-01-01", 12],
    ["no release date", daily(12, () => 0), null, 12],
    ["release day", daily(0), dayKey(0), 0],
    ["no figures", [], dayKey(10), 0],
  ])("counts the days behind the 30-day total: %s", (_name, sales, releaseDate, days) => {
    expect(getDaysOnSale30d(sales, releaseDate, today)).toBe(days);
  });

  it("leaves out unread days and week rows", () => {
    const sales = [...daily(20, (d) => (d === 5 ? null : 4)), makeSale(dayKey(28), 30, "week")];
    expect(getDaysOnSale30d(sales, "2024-01-01", today)).toBe(19);
  });
});

describe("getUnitsSoldWindow", () => {
  it("sums day rows inside the trailing window", () => {
    // Contiguous: TCGPlayer writes an explicit zero bucket on a no-sale day,
    // so a fully-collected window has a row for every date.
    const sales = [
      makeSale("2026-06-29", 4),
      makeSale("2026-06-30", 2),
      makeSale("2026-07-01", 0),
      makeSale("2026-07-02", 0),
      makeSale("2026-07-03", 0),
      makeSale("2026-07-04", 0),
      makeSale("2026-07-05", 3),
      // Today's partial bucket: outside the window, which ends yesterday.
      makeSale("2026-07-06", 50),
      // Outside a 7-day window ending 2026-07-05 (starts 2026-06-29).
      makeSale("2026-06-28", 100),
    ];

    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBe(9);
  });

  it("applies offsetDays to shift the window into the past", () => {
    // Prior 30d window: 2026-05-07 .. 2026-06-05 (anchor 2026-07-05). Fill it
    // contiguously with 1/day, so the expected sum is exactly 30.
    const sales = [makeSale("2026-07-06", 3)];
    for (let d = new Date(2026, 4, 7); d <= new Date(2026, 5, 5); d.setDate(d.getDate() + 1)) {
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      sales.push(makeSale(key, 1));
    }

    expect(getUnitsSoldWindow(sales, 30, 30, REFERENCE_DATE)).toBe(30);
  });

  it("ignores week rows", () => {
    const sales = [
      makeSale("2026-07-05", 2),
      // Today's partial bucket: it sets the anchor (2026-07-05) and is outside the window.
      makeSale("2026-07-06", 1),
      makeSale("2026-07-05", 50, "week"),
    ];

    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBe(2);
  });

  it("returns null when no day rows exist at all", () => {
    expect(getUnitsSoldWindow([], 7, 0, REFERENCE_DATE)).toBeNull();
    expect(
      getUnitsSoldWindow([makeSale("2026-07-06", 12, "week")], 7, 0, REFERENCE_DATE)
    ).toBeNull();
  });

  it("returns null (not 0) when day rows exist but none fall in the window", () => {
    // An absent day bucket means "no data collected" — TCGPlayer writes
    // explicit zero buckets — so this must never read as "nothing sold".
    const sales = [makeSale("2026-01-01", 8)];
    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBeNull();
  });

  it("returns null when daily collection stopped before the window ended", () => {
    // Production state: the scraper's newest day bucket lags the window end by
    // more than the 2-day tolerance, so the 7d sum would silently undercount.
    const sales = [
      makeSale("2026-06-30", 5),
      makeSale("2026-07-01", 4),
      makeSale("2026-07-02", 6),
    ];

    // 7D window is 2026-06-30..2026-07-06; newest bucket 2026-07-02 < 07-04.
    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBeNull();
  });

  it("tolerates a bucket lagging today by up to two days", () => {
    const sales = [
      makeSale("2026-07-01", 4),
      makeSale("2026-07-02", 0),
      makeSale("2026-07-03", 0),
      makeSale("2026-07-04", 6),
    ];

    // 2026-07-04 is the partial bucket of the last visit, two days ago: still
    // fresh, but the window ends the day before it (2026-07-03).
    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBe(4);
  });

  it("returns null when a day is missing from the middle of the window", () => {
    // A skipped API bucket or a partial upsert. Summing the rest would
    // silently understate the window, so report unknown instead.
    const sales = [
      makeSale("2026-07-01", 4),
      // 2026-07-02 never collected
      makeSale("2026-07-03", 5),
      makeSale("2026-07-04", 6),
    ];

    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBeNull();
  });

  it("treats a null quantity as a hole, not a zero", () => {
    // parse_daily_sales_buckets writes NULL for a malformed/negative value.
    // Counting it as 0 would understate the window while looking complete.
    const sales = [
      makeSale("2026-07-01", 4),
      makeSale("2026-07-02", null),
      makeSale("2026-07-03", 5),
      makeSale("2026-07-04", 6),
    ];

    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBeNull();
  });

  it("does not let null-quantity buckets fake freshness", () => {
    // Usable data ends 2026-06-28 (8 days before the reference date), but the
    // trailing buckets were collected with an unparseable quantity. Letting
    // those dates advance the freshness marker published a stale partial sum.
    const sales = [
      makeSale("2026-06-26", 3),
      makeSale("2026-06-27", 3),
      makeSale("2026-06-28", 3),
      makeSale("2026-07-04", null),
      makeSale("2026-07-05", null),
      makeSale("2026-07-06", null),
    ];

    expect(getUnitsSoldWindow(sales, 30, 0, REFERENCE_DATE)).toBeNull();
  });

  it("still reports a lifetime total for a product younger than the window", () => {
    // Only three days of history: there is deliberately no "window start must
    // be covered" condition, so this is a real 3-day total, not null.
    const sales = [
      makeSale("2026-07-03", 2),
      makeSale("2026-07-04", 3),
      makeSale("2026-07-05", 4),
      // Today's partial bucket: outside the window, which ends yesterday.
      makeSale("2026-07-06", 1),
    ];

    expect(getUnitsSoldWindow(sales, 30, 0, REFERENCE_DATE)).toBe(9);
  });

  it("measures staleness against the window end, not today", () => {
    // Prior-30d window ends 2026-06-05. Day rows stop at 2026-07-06, which is
    // fresh relative to that window end, so the sum is trustworthy.
    const sales = [makeSale("2026-06-05", 7), makeSale("2026-07-06", 3)];

    expect(getUnitsSoldWindow(sales, 30, 30, REFERENCE_DATE)).toBe(7);
  });
});

describe("getPriorUnitsSold30d", () => {
  // Prior-30d window for REFERENCE_DATE (2026-07-06, anchor 2026-07-05):
  // 2026-05-07..2026-06-05.
  // Weekly fallback window: bucket_date in 2026-05-03..2026-05-30.

  /** `count` consecutive day rows of `quantity` ending on this day. */
  function dayRowsEnding(end: Date, count: number, quantity: number) {
    const rows: SalesHistoryEntry[] = [];
    for (let back = count - 1; back >= 0; back -= 1) {
      const d = new Date(end.getFullYear(), end.getMonth(), end.getDate() - back);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
        2,
        "0"
      )}-${String(d.getDate()).padStart(2, "0")}`;
      rows.push(makeSale(key, quantity));
    }
    return rows;
  }
  /** The prior window's last `count` days. */
  const priorWindowDayRows = (count: number, quantity: number) =>
    dayRowsEnding(new Date(2026, 5, 5), count, quantity);
  /** A complete current window and today's partial bucket: without them there is no trend. */
  const currentWindow = [...dayRowsEnding(new Date(2026, 6, 5), 30, 1), makeSale("2026-07-06", 1)];

  it("falls back to scaled week rows when day rows don't cover the window", () => {
    const sales = [
      // Day rows exist only for the last 30 days (launch state).
      ...currentWindow,
      // Four backfilled Monday week buckets inside the fallback window.
      makeSale("2026-05-04", 7, "week"),
      makeSale("2026-05-11", 7, "week"),
      makeSale("2026-05-18", 7, "week"),
      makeSale("2026-05-25", 7, "week"),
      // Outside the fallback window: ignored.
      makeSale("2026-06-01", 100, "week"),
      makeSale("2026-04-27", 100, "week"),
    ];

    // No day coverage of the prior window -> round(28 * 30/28) = 30.
    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBe(30);
  });

  it("prefers the exact day sum once daily rows cover the whole window", () => {
    const sales = [
      // 30 of 30 prior-window days covered, summing to exactly 30.
      ...priorWindowDayRows(30, 1),
      ...currentWindow,
      // Week rows summing to 56 -> scaled 60. The old GREATEST rule would
      // have returned 60 and inflated the trend denominator; coverage is
      // complete, so the exact daily sum must win.
      makeSale("2026-05-04", 14, "week"),
      makeSale("2026-05-11", 14, "week"),
      makeSale("2026-05-18", 14, "week"),
      makeSale("2026-05-25", 14, "week"),
    ];

    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBe(30);
  });

  it("accepts 28 of 30 covered days as complete enough", () => {
    const sales = [
      ...priorWindowDayRows(28, 1),
      ...currentWindow,
      makeSale("2026-05-04", 14, "week"),
      makeSale("2026-05-11", 14, "week"),
      makeSale("2026-05-18", 14, "week"),
      makeSale("2026-05-25", 14, "week"),
    ];

    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBe(28);
  });

  it("uses the weekly estimate when daily coverage is partial", () => {
    const sales = [
      // Only 10 of 30 days covered, but summing high (100). A partial daily
      // sum must not beat the weekly estimate just because it is larger.
      ...priorWindowDayRows(10, 10),
      ...currentWindow,
      makeSale("2026-05-04", 7, "week"),
      makeSale("2026-05-11", 7, "week"),
      makeSale("2026-05-18", 7, "week"),
      makeSale("2026-05-25", 7, "week"),
    ];

    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBe(30);
  });

  it("gives no baseline from a partial window", () => {
    // A set released 48 days ago has sales for 18 of the prior 30 days. Set
    // against a full month, falling sales would read as growth.
    const sales = [...priorWindowDayRows(18, 10), ...currentWindow];
    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBeNull();
  });

  it("gives no baseline while the current window is incomplete", () => {
    const sales = [
      ...priorWindowDayRows(30, 1),
      // Collection stopped and began again: 20 days of the last 30.
      ...dayRowsEnding(new Date(2026, 6, 6), 21, 1),
    ];
    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBeNull();
  });

  it("gives no baseline when the prior window starts before the release", () => {
    // TCGplayer can return zeros from before the release: complete, and nothing sold.
    const days = [...priorWindowDayRows(30, 1), ...currentWindow];
    expect(getPriorUnitsSold30d(days, REFERENCE_DATE, "2026-05-07")).toBe(30);
    expect(getPriorUnitsSold30d(days, REFERENCE_DATE, "2026-05-08")).toBeNull();

    // The weekly estimate reaches further back, to 2026-05-03.
    const weeks = [4, 11, 18, 25].map((d) => makeSale(`2026-05-${String(d).padStart(2, "0")}`, 7, "week"));
    expect(getPriorUnitsSold30d([...weeks, ...currentWindow], REFERENCE_DATE, "2026-05-03")).toBe(30);
    expect(getPriorUnitsSold30d([...weeks, ...currentWindow], REFERENCE_DATE, "2026-05-07")).toBeNull();
  });

  it("requires all four weekly buckets before scaling the fallback", () => {
    // The 28-day fallback range spans exactly four Mondays and the sum is
    // scaled 30/28 on that basis; scaling three would understate the trend
    // denominator and inflate the trend.
    const threeOfFour = [
      ...currentWindow,
      makeSale("2026-05-04", 7, "week"),
      makeSale("2026-05-11", 7, "week"),
      makeSale("2026-05-18", 7, "week"),
    ];
    expect(getPriorUnitsSold30d(threeOfFour, REFERENCE_DATE)).toBeNull();

    const fourOfFour = [...threeOfFour, makeSale("2026-05-25", 7, "week")];
    expect(getPriorUnitsSold30d(fourOfFour, REFERENCE_DATE)).toBe(30);
  });

  it("ignores a weekly bucket whose quantity failed to parse", () => {
    const sales = [
      ...currentWindow,
      makeSale("2026-05-04", 7, "week"),
      makeSale("2026-05-11", 7, "week"),
      makeSale("2026-05-18", 7, "week"),
      makeSale("2026-05-25", null, "week"),
    ];
    expect(getPriorUnitsSold30d(sales, REFERENCE_DATE)).toBeNull();
  });

  it("returns null when neither source has data", () => {
    expect(getPriorUnitsSold30d([], REFERENCE_DATE)).toBeNull();
    expect(
      getPriorUnitsSold30d([...currentWindow, makeSale("2026-06-01", 5, "week")], REFERENCE_DATE)
    ).toBeNull();
  });
});

describe("volume windows end on the last complete day (review N02)", () => {
  /**
   * Steady demand of 10 units a day, last collected `lag` days ago. As in
   * production, the newest bucket is the partial day of that last visit
   * (4 units so far) and every older bucket was corrected to its full 10.
   */
  function steadySales(lag: number): SalesHistoryEntry[] {
    const rows: SalesHistoryEntry[] = [];
    for (let back = 75; back >= lag; back -= 1) {
      const key = new Date(Date.UTC(2026, 6, 6 - back)).toISOString().slice(0, 10);
      rows.push(makeSale(key, back === lag ? 4 : 10));
    }
    return rows;
  }

  it.each([0, 1, 2, 3])("steady demand last collected %i day(s) ago gives a full week and a 0%% trend", (lag) => {
    const sales = steadySales(lag);
    const units30d = getUnitsSoldWindow(sales, 30, 0, REFERENCE_DATE);
    const prior = getPriorUnitsSold30d(sales, REFERENCE_DATE);
    expect(getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE)).toBe(70);
    expect(units30d).toBe(300);
    expect(prior).toBe(300);
    expect(getVolumeTrendPercent(units30d, prior)).toBe(0);
  });

  it("still withholds a window once collection is more than 3 days behind", () => {
    expect(getUnitsSoldWindow(steadySales(4), 7, 0, REFERENCE_DATE)).toBeNull();
  });

  it("anchors on the day before the newest bucket, never later than yesterday", () => {
    expect(getVolumeWindowAnchorKey(steadySales(0), REFERENCE_DATE)).toBe("2026-07-05");
    expect(getVolumeWindowAnchorKey(steadySales(1), REFERENCE_DATE)).toBe("2026-07-04");
    expect(getVolumeWindowAnchorKey(steadySales(3), REFERENCE_DATE)).toBe("2026-07-02");
    expect(getVolumeWindowAnchorKey(steadySales(5), REFERENCE_DATE)).toBe("2026-07-05"); // stale
    expect(getVolumeWindowAnchorKey([], REFERENCE_DATE)).toBe("2026-07-05");
    // A bucket dated after today (a clock ahead of ours) never moves the end past yesterday.
    expect(getVolumeWindowAnchorKey([makeSale("2026-07-08", 4)], REFERENCE_DATE)).toBe("2026-07-05");
  });

  // A hole at either end of a window was summed over, while the same hole one
  // day further in was not.
  const withoutDay = (key: string) =>
    steadySales(0).map((row) => (row.bucket_date === key ? { ...row, quantity_sold: null } : row));
  const figures = (sales: SalesHistoryEntry[]) => [
    getUnitsSoldWindow(sales, 7, 0, REFERENCE_DATE),
    getUnitsSoldWindow(sales, 30, 0, REFERENCE_DATE),
    getPriorUnitsSold30d(sales, REFERENCE_DATE),
  ];

  it.each([
    ["the last day of every window", "2026-07-05", [null, null, null]],
    ["the day before it", "2026-07-04", [null, null, null]],
    ["the first of the 7 days", "2026-06-29", [null, null, null]],
    ["the day before the 7 days", "2026-06-28", [70, null, null]],
    ["the first of the 30 days", "2026-06-06", [70, null, null]],
    ["the last of the 30 days before", "2026-06-05", [70, 300, null]],
    ["the first of the 30 days before", "2026-05-07", [70, 300, null]],
    ["a day before all of them", "2026-05-06", [70, 300, 300]],
  ])("gives no total over a hole on %s", (_name, key, expected) => {
    expect(figures(withoutDay(key))).toEqual(expected);
    expect(figures(steadySales(0).filter((row) => row.bucket_date !== key))).toEqual(expected);
  });

  it("has no complete day while the only bucket is the partial one", () => {
    expect(figures([makeSale("2026-07-06", 4)])).toEqual([null, null, null]);
  });

  it("counts UTC days, like the SQL", () => {
    // 9 pm in Toronto on July 5 is July 6 in UTC.
    expect(getVolumeWindowAnchorKey(steadySales(0), new Date("2026-07-06T01:00:00Z"))).toBe("2026-07-05");
  });
});

describe("getPulseMissingReason", () => {
  const sales = [makeSale("2026-07-01", 3), makeSale("2026-07-06", 3)];
  const all = {
    hasPrice: true, priceReturn30d: 5, unitsSold30d: 42, unitsSoldPrior30d: 40,
    salesHistory: sales, releaseDate: "2025-06-01", referenceDate: REFERENCE_DATE,
  };
  const noTotals = { unitsSold30d: null, unitsSoldPrior30d: null };

  it("is null when both inputs exist", () => {
    expect(getPulseMissingReason(all)).toBeNull();
  });

  it.each([
    ["no price", { hasPrice: false, priceReturn30d: null }, /current price/, /sales/],
    ["a product priced for 20 days", { priceReturn30d: null }, /price from a month ago/, /sales/],
    ["no sales data", { ...noTotals, salesHistory: [] }, /^There are no recent sales figures\.$/, /price/],
    ["sales data that stopped", { ...noTotals, salesHistory: [makeSale("2026-07-01", 3)] }, /^There are no recent sales figures\.$/, /price/],
    ["release day, with today's figure only", { ...noTotals, salesHistory: [makeSale("2026-07-06", 3)], releaseDate: "2026-07-06" }, /^The first full day of sales is not over yet, so there are no sales totals\.$/, /Some days|recent/],
    ["the day after, not visited since", { ...noTotals, salesHistory: [makeSale("2026-07-05", 3)], releaseDate: "2026-07-05" }, /^The first full day of sales is not over yet/, /Some days|recent/],
    ["a day without sales data", noTotals, /^Some days of the last 30 have no sales figures, so there is no 30-day total\.$/, /recent/],
    ["sales data that could not be read", { ...noTotals, salesHistory: null }, /^The sales figures could not be loaded\. Try again in a few minutes\.$/, /recent/],
    ["a new product", { unitsSoldPrior30d: null, releaseDate: "2026-05-22" }, /two full 30-day periods.*so far/, /price/],
    ["presales of a set that is not out yet", { unitsSoldPrior30d: null, releaseDate: "2026-07-20" }, /two full 30-day periods.*so far/, /price/],
    ["an old product with a hole", { unitsSoldPrior30d: null }, /two full 30-day periods.*some of those days have none/, /so far/],
    ["nothing sold before", { unitsSoldPrior30d: 0 }, /Nothing sold in the 30 days before/, /price/],
  ])("names what is missing: %s", (_name, missing, expected, notBlamed) => {
    const reason = getPulseMissingReason({ ...all, ...missing });
    expect(reason).toMatch(expected);
    expect(reason).not.toMatch(notBlamed);
  });

  it("names both when both are missing", () => {
    const reason = getPulseMissingReason({ ...all, hasPrice: false, priceReturn30d: null, unitsSold30d: 0, unitsSoldPrior30d: 0 });
    expect(reason).toMatch(/current price.*Nothing sold/);
  });
});

describe("getPulseSignal", () => {
  it("classifies each price/volume quadrant", () => {
    expect(getPulseSignal(2, 20)).toBe("demand_surge");
    expect(getPulseSignal(5, -25)).toBe("thin_supply");
    expect(getPulseSignal(-3, 40)).toBe("distribution");
    expect(getPulseSignal(-2, -20)).toBe("cooling");
  });

  it("says stable only when neither passed its threshold", () => {
    expect(getPulseSignal(0, 0)).toBe("stable");
    expect(getPulseSignal(-1.99, 19.99)).toBe("stable");
    expect(getPulseSignal(1.99, -19.99)).toBe("stable");
  });

  it("names the one side that moved", () => {
    expect(getPulseSignal(11.43, -15.38)).toBe("price_up");
    expect(getPulseSignal(-11.03, 0)).toBe("price_down");
    expect(getPulseSignal(1.99, 255.56)).toBe("sales_up");
    expect(getPulseSignal(-1, -20)).toBe("sales_down");
  });

  it("returns null for null inputs", () => {
    expect(getPulseSignal(null, 50)).toBeNull();
    expect(getPulseSignal(5, null)).toBeNull();
    expect(getPulseSignal(null, null)).toBeNull();
  });
});

describe("PULSE_SIGNAL_META", () => {
  it("has label, description, and tone for every signal", () => {
    expect(PULSE_SIGNAL_META.demand_surge.label).toBe("Demand surge");
    expect(PULSE_SIGNAL_META.demand_surge.tone).toBe("gain");
    expect(PULSE_SIGNAL_META.thin_supply.label).toBe("Thin supply");
    expect(PULSE_SIGNAL_META.distribution.label).toBe("Distribution");
    expect(PULSE_SIGNAL_META.cooling.label).toBe("Cooling off");
    expect(PULSE_SIGNAL_META.price_up.label).toBe("Price up, sales steady");
    expect(PULSE_SIGNAL_META.price_down.label).toBe("Price down, sales steady");
    expect(PULSE_SIGNAL_META.sales_up.label).toBe("Sales up, price steady");
    expect(PULSE_SIGNAL_META.sales_down.label).toBe("Sales down, price steady");
    expect(PULSE_SIGNAL_META.stable.description).toBe(
      "In a month the price moved less than 2% and sales less than 20%."
    );

    for (const meta of Object.values(PULSE_SIGNAL_META)) {
      expect(meta.label.length).toBeGreaterThan(0);
      expect(meta.description.length).toBeGreaterThan(0);
      expect(["gain", "loss", "warn", "neutral"]).toContain(meta.tone);
    }
  });
});
