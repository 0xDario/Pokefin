import { buildVolumeSeries } from "../marketData";
import type { SalesHistoryEntry } from "../../components/ProductPrices/types";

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

describe("buildVolumeSeries (daily timeframes)", () => {
  it("spans first covered day to last, and leaves out the days between that have no figure", () => {
    const sales = [makeSale("2026-07-06", 3), makeSale("2026-07-02", 1)];

    const series = buildVolumeSeries(sales, "7D", REFERENCE_DATE, "2026-07-06T14:00:00");

    // Collection starts 07-02, so the series does too — days before the first
    // collected bucket were never observed and must not draw 0 bars. Nor were
    // 07-03 to 07-05: a day without a sale has a bucket that says 0.
    expect(series).toHaveLength(2);
    expect(series[0]).toEqual({ date: "2026-07-02", volume: 1, isWeekly: false });
    expect(series.find((p) => p.date === "2026-07-02")?.volume).toBe(1);
    expect(series[series.length - 1]).toEqual({
      date: "2026-07-06",
      volume: 3,
      isWeekly: false,
      unfinished: "running",
    });
  });

  it("uses only day rows and excludes rows outside the window", () => {
    const sales = [
      makeSale("2026-06-29", 50, "week"), // weekly row ignored in daily mode
      makeSale("2026-06-28", 9), // one day before the 7D range starts
      makeSale("2026-07-01", null), // quantity could not be read: unknown, not 0
      makeSale("2026-07-02", 0),
      makeSale("2026-07-03", 4),
    ];

    const series = buildVolumeSeries(sales, "7D", REFERENCE_DATE);

    // The 06-28 row predates the 7D window, and the weekly row is ignored in
    // daily mode.
    expect(series).toEqual([
      { date: "2026-07-02", volume: 0, isWeekly: false },
      { date: "2026-07-03", volume: 4, isWeekly: false, unfinished: "past" },
    ]);
  });

  it("keeps bucket_date strings timezone-safe (no UTC-midnight shift)", () => {
    // If bucket_date were parsed via new Date("YYYY-MM-DD"), negative-offset
    // timezones would shift this to the previous day and drop the point.
    const sales = [makeSale("2026-07-04", 2)];

    const series = buildVolumeSeries(sales, "1M", REFERENCE_DATE);

    // A single covered day yields a single point on exactly that date.
    expect(series).toEqual([
      { date: "2026-07-04", volume: 2, isWeekly: false, unfinished: "past" },
    ]);
  });

  it("trims at the newest covered day instead of zero-filling to today", () => {
    // Production shape: the scraper stopped two weeks ago. Zero-filling the
    // uncollected tail rendered as a demand collapse; the series must simply
    // end where collection ended.
    const sales = [
      makeSale("2026-06-20", 5),
      makeSale("2026-06-21", 0),
      makeSale("2026-06-22", 4),
    ];

    const series = buildVolumeSeries(sales, "1M", REFERENCE_DATE);

    expect(series[0].date).toBe("2026-06-20"); // first covered day, not the window start
    expect(series[series.length - 1]).toEqual({
      date: "2026-06-22",
      volume: 4,
      isWeekly: false,
      unfinished: "past",
    });
    expect(series.some((p) => p.date > "2026-06-22")).toBe(false);
  });

  it("tells a day without a sale from a day without a figure", () => {
    // TCGPlayer writes explicit zero buckets, so a no-sales day is real data
    // and must render as a 0 bar. A missing or unreadable day is not a zero:
    // the chart said "0 sold" where Market Pulse said there was no figure.
    const sales = [
      makeSale("2026-07-01", 6),
      makeSale("2026-07-02", 0),
      makeSale("2026-07-04", 3),
      makeSale("2026-07-05", null),
      makeSale("2026-07-06", 1),
    ];

    const series = buildVolumeSeries(sales, "7D", REFERENCE_DATE);

    expect(series.map((p) => p.date)).toEqual([
      "2026-07-01",
      "2026-07-02",
      "2026-07-04",
      "2026-07-06",
    ]);
    expect(series.map((p) => p.volume)).toEqual([6, 0, 3, 1]);
  });

  it("does not fabricate zero bars before collection started", () => {
    // A product whose history begins inside the window: the days before its
    // first bucket were never collected, so they must not render as 0 sales.
    const sales = [makeSale("2026-07-04", 7), makeSale("2026-07-05", 2)];

    const series = buildVolumeSeries(sales, "1M", REFERENCE_DATE);

    expect(series[0].date).toBe("2026-07-04");
    expect(series.some((p) => p.date < "2026-07-04")).toBe(false);
    expect(series).toHaveLength(2);
  });

  it("returns an empty series when nothing in the window is covered", () => {
    expect(buildVolumeSeries([], "1M", REFERENCE_DATE)).toEqual([]);
    expect(buildVolumeSeries([makeSale("2026-07-05", null)], "1M", REFERENCE_DATE)).toEqual([]);
    // Day rows exist, but all of them predate the window.
    expect(
      buildVolumeSeries([makeSale("2026-01-05", 9)], "1M", REFERENCE_DATE)
    ).toEqual([]);
    // 7D with only weekly rows: nothing to render.
    expect(
      buildVolumeSeries([makeSale("2026-06-29", 40, "week")], "7D", REFERENCE_DATE)
    ).toEqual([]);
  });
});

describe("buildVolumeSeries (weekly timeframes)", () => {
  it("buckets by Monday week-start from the window start to the last covered week", () => {
    const sales = [
      makeSale("2026-01-05", 3, "week"),
      makeSale("2026-07-06", 9, "week"),
    ];

    const series = buildVolumeSeries(sales, "6M", REFERENCE_DATE);

    // The 180-day range starts 2026-01-07 (Wed), 180 days back; the week bucket for Monday
    // 2026-01-05 is clamped to the window start so the chart merge keeps it.
    expect(series[0].date).toBe("2026-01-07");
    expect(series[series.length - 1].date).toBe("2026-07-06");
    // The 25 weeks between them have no figures, which is not 0 sold.
    expect(series).toHaveLength(2);
    expect(series.every((p) => p.isWeekly)).toBe(true);
  });

  it("returns an empty series when no week in the range has data", () => {
    expect(buildVolumeSeries([], "6M", REFERENCE_DATE)).toEqual([]);
  });

  it("trims trailing weeks with no data at all", () => {
    // Weekly rows stop three weeks before today.
    const sales = [
      makeSale("2026-06-08", 10, "week"),
      makeSale("2026-06-15", 12, "week"),
    ];

    const series = buildVolumeSeries(sales, "3M", REFERENCE_DATE);

    expect(series[series.length - 1]).toEqual({
      date: "2026-06-15",
      volume: 12,
      isWeekly: true,
      unfinished: "past",
    });
    expect(series.some((p) => p.date > "2026-06-15")).toBe(false);
  });

  it("takes the larger of day-row sum and week row within a week", () => {
    const sales = [
      // Week of 2026-06-22: partial day coverage (7) must not shadow the
      // complete week row (99) — the boundary week of daily coverage.
      makeSale("2026-06-23", 2),
      makeSale("2026-06-24", 5),
      makeSale("2026-06-22", 99, "week"),
      // Week of 2026-06-29: only the week row exists.
      makeSale("2026-06-29", 12, "week"),
      // Week of 2026-06-08: fully-covered day rows exceed a stale week row.
      makeSale("2026-06-08", 4),
      makeSale("2026-06-09", 4),
      makeSale("2026-06-08", 5, "week"),
    ];

    const series = buildVolumeSeries(sales, "1Y", REFERENCE_DATE);

    expect(series.find((p) => p.date === "2026-06-22")?.volume).toBe(99);
    expect(series.find((p) => p.date === "2026-06-29")?.volume).toBe(12);
    expect(series.find((p) => p.date === "2026-06-08")?.volume).toBe(8);
    // A week with no rows at all has no figure.
    expect(series.find((p) => p.date === "2026-06-15")).toBeUndefined();
  });

  it("gives a week no total when one of its days has no figure", () => {
    const days = ["15", "16", "17", "18", "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29"];
    const sales = days.map((day) => makeSale(`2026-06-${day}`, day === "17" ? null : 1));
    const volumes = (rows: SalesHistoryEntry[]) =>
      buildVolumeSeries(rows, "3M", REFERENCE_DATE).map(({ date, volume }) => [date, volume]);

    // The week at the end of collection holds what was sold so far.
    expect(volumes(sales)).toEqual([["2026-06-22", 7], ["2026-06-29", 1]]);
    // TCGplayer's own figure for the week stands in, if there is one.
    expect(volumes([...sales, makeSale("2026-06-15", 9, "week")])).toEqual([
      ["2026-06-15", 9], ["2026-06-22", 7], ["2026-06-29", 1],
    ]);
    expect(volumes([...sales, makeSale("2026-06-15", null, "week")])).toHaveLength(2);
  });

  it("assigns day rows to their Monday-start week", () => {
    // 2026-07-05 is a Sunday: it belongs to the week starting Monday 2026-06-29.
    const sales = [makeSale("2026-07-05", 6)];

    const series = buildVolumeSeries(sales, "6M", REFERENCE_DATE);

    expect(series.find((p) => p.date === "2026-06-29")?.volume).toBe(6);
    // Nothing covers the current week, so the series stops at 2026-06-29
    // rather than emitting a zero bar for it.
    expect(series[series.length - 1].date).toBe("2026-06-29");
    expect(series.find((p) => p.date === "2026-07-06")).toBeUndefined();
  });
});

it("follows the UTC day, like the prices it is drawn with", () => {
  // 9 pm in Toronto on July 5 is July 6 in UTC.
  const series = buildVolumeSeries([makeSale("2026-07-06", 3)], "7D", new Date("2026-07-06T01:00:00Z"), "2026-07-06T00:12:00");
  // The visitor's July 5 has a figure of its own, so this one is not "today".
  expect(series).toEqual([{ date: "2026-07-06", volume: 3, isWeekly: false, unfinished: "checked" }]);
  // What was read on UTC July 5 is still from the visitor's today.
  expect(buildVolumeSeries([makeSale("2026-07-05", 3)], "7D", new Date("2026-07-06T01:00:00Z"), "2026-07-05T20:00:00")).toMatchObject([
    { date: "2026-07-05", unfinished: "running" },
  ]);
});

describe("a day or a week that was not over when its figure was read", () => {
  const daysFrom = (first: string, count: number) =>
    Array.from({ length: count }, (_, i) =>
      makeSale(new Date(Date.parse(first) + i * 86_400_000).toISOString().slice(0, 10), 10));
  /** Read at 14:00 UTC of the newest row's day, unless the test says when. */
  const marks = (sales: SalesHistoryEntry[], range: "7D" | "3M", now: string, readAt = `${sales.at(-1)!.bucket_date}T14:00:00`) =>
    buildVolumeSeries(sales, range, new Date(now), readAt).map(({ date, unfinished }) => [date, unfinished]).slice(-2);

  it("is the running week, also on its first and its last day", () => {
    // Monday June 29 and Sunday July 5.
    expect(marks(daysFrom("2026-06-22", 8), "3M", "2026-06-29T20:00:00Z")).toEqual([
      ["2026-06-22", undefined], ["2026-06-29", "running"],
    ]);
    expect(marks(daysFrom("2026-06-22", 14), "3M", "2026-07-05T20:00:00Z")).toEqual([
      ["2026-06-22", undefined], ["2026-06-29", "running"],
    ]);
  });

  it("is last week until a newer figure comes in", () => {
    // Monday, before the product's visit: Sunday's figure is from Sunday.
    const monday = "2026-07-06T14:00:00Z";
    expect(marks(daysFrom("2026-06-22", 14), "3M", monday).at(-1)).toEqual(["2026-06-29", "past"]);
    expect(marks([...daysFrom("2026-06-22", 14), makeSale("2026-07-06", 0)], "3M", monday)).toEqual([
      ["2026-06-29", undefined], ["2026-07-06", "running"],
    ]);
    // A row whose quantity could not be read shows the visit as well.
    expect(marks([...daysFrom("2026-06-22", 14), makeSale("2026-07-06", null)], "3M", monday).at(-1)).toEqual([
      "2026-06-29", undefined,
    ]);
  });

  it("is only the newest day", () => {
    const sales = daysFrom("2026-07-03", 3);
    expect(marks(sales, "7D", "2026-07-05T20:00:00Z")).toEqual([["2026-07-04", undefined], ["2026-07-05", "running"]]);
    expect(marks(sales, "7D", "2026-07-06T14:00:00Z").at(-1)).toEqual(["2026-07-05", "past"]);
  });

  it("is not a 0 from before today: the scraper writes none for the day of its visit", () => {
    expect(marks([makeSale("2026-07-04", 0), makeSale("2026-07-05", 0)], "7D", "2026-07-06T14:00:00Z", "2026-07-06T13:00:00")).toEqual([
      ["2026-07-04", undefined], ["2026-07-05", undefined],
    ]);
    // A 0 for the day of the visit itself is not a whole day.
    expect(marks([makeSale("2026-07-05", 0)], "7D", "2026-07-06T14:00:00Z")).toEqual([["2026-07-05", "past"]]);
  });

  // Jest runs in Toronto, where 04:00 UTC is midnight in summer and 03:59 the day before.
  it.each([
    ["the next afternoon", "2026-07-05T18:00:00Z"],
    ["the same night", "2026-07-05T03:58:00Z"],
    ["a day later", "2026-07-06T18:00:00Z"],
  ])("is not 'today' when it was read the evening before, seen %s", (_, now) => {
    const sales = [...daysFrom("2026-07-03", 2), makeSale("2026-07-05", 0)];
    expect(marks(sales, "7D", now, "2026-07-05T03:30:00").at(-1)).toEqual(["2026-07-05", "checked"]);
  });

  it("is not 'this week' when it was read on Sunday evening", () => {
    // Monday July 6 in UTC, and still Sunday in Toronto.
    const sales = daysFrom("2026-06-29", 8);
    expect(marks(sales, "3M", "2026-07-06T18:00:00Z", "2026-07-06T03:30:00")).toEqual([
      ["2026-06-29", undefined], ["2026-07-06", "checked"],
    ]);
    // Read on Monday evening, it is.
    expect(marks([...sales, makeSale("2026-07-07", 1)], "3M", "2026-07-07T18:00:00Z", "2026-07-07T03:30:00").at(-1)).toEqual([
      "2026-07-06", "running",
    ]);
  });

  it("does not say 'today' when no price tells when it was read", () => {
    const sales = [makeSale("2026-07-05", 3)];
    for (const readAt of [undefined, "2026-07-03T14:00:00"]) {
      expect(buildVolumeSeries(sales, "7D", new Date("2026-07-05T18:00:00Z"), readAt)).toMatchObject([{ unfinished: "checked" }]);
    }
  });
});
