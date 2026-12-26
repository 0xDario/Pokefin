import {
  CURRENCY_SYMBOL,
  DISPLAY_TIME_ZONE,
  formatDateOnly,
  formatInteger,
  formatLocalTimestamp,
  formatMoney,
  formatMonthDay,
  formatRecordedDate,
  formatRecordedTime,
  formatSignedPercent,
  formatTimestamp,
  parseRecordedAt,
  recordedAtDateKey,
  roundToCents,
} from "../format";

// Every expected string below is a constant. CI runs this file under UTC,
// America/Vancouver and Asia/Tokyo (see .github/workflows/ci.yml), so a pass
// in all three proves the output does not depend on the runtime zone.

describe("test harness", () => {
  it("runs in the zone the command asked for", () => {
    // jest.config.js defaults TZ to a zone behind UTC, so it is always set.
    const tz = process.env.TZ;
    expect(tz).toBeTruthy();
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(tz);
  });
});

describe("formatDateOnly", () => {
  it.each([
    ["2026-09-26", "Sep 26, 2026"],
    ["2026-01-05", "Jan 5, 2026"],
    ["2026-09-26T04:12:00", "Sep 26, 2026"],
    ["2026-09-26 04:12:00", "Sep 26, 2026"],
    ["2026-12-31T23:59:59Z", "Dec 31, 2026"],
    ["2026-01-01", "Jan 1, 2026"],
    ["2026-03-01", "Mar 1, 2026"],
    ["2026-05-08 23:59:59.123", "May 8, 2026"],
  ])("%s -> %s", (input, expected) => {
    expect(formatDateOnly(input)).toBe(expected);
  });

  it("does not shift the day west of UTC (F007 regression)", () => {
    // The old code printed 9/25/2026 for this under America/Vancouver.
    expect(formatDateOnly("2026-09-26")).toContain("26");
  });

  it.each([null, undefined, "", "garbage", "2026-13-01", "2026-00-10", "2026-9-16", "2026-09-160", "26/09/2026"])(
    "falls back for %p",
    (input) => {
      expect(formatDateOnly(input as string | null | undefined)).toBe("Unknown");
      expect(formatDateOnly(input as string | null | undefined, "--")).toBe("--");
    }
  );
});

describe("formatMonthDay", () => {
  it("drops the year", () => {
    expect(formatMonthDay("2026-01-05")).toBe("Jan 5");
    expect(formatMonthDay("bad")).toBe("");
  });
});

describe("parseRecordedAt", () => {
  const expectedMs = Date.UTC(2026, 8, 25, 4, 12, 0);

  it.each([
    "2026-09-25T04:12:00",
    "2026-09-25 04:12:00",
    "2026-09-25T04:12:00Z",
    "2026-09-25T04:12:00+00:00",
    "2026-09-25T04:12:00+00",
    "2026-09-25T04:12:00+0000",
    "2026-09-25T00:12:00-04:00",
    "2026-09-25T04:12:00.000000",
  ])("reads %s as 04:12 UTC", (raw) => {
    expect(parseRecordedAt(raw).getTime()).toBe(expectedMs);
  });

  it("keeps milliseconds and drops the rest of a microsecond fraction", () => {
    expect(parseRecordedAt("2026-09-25T04:12:00.123456").toISOString()).toBe(
      "2026-09-25T04:12:00.123Z"
    );
  });

  it("reads a date-only value as UTC midnight", () => {
    expect(parseRecordedAt("2026-09-25").toISOString()).toBe("2026-09-25T00:00:00.000Z");
  });

  it.each([null, undefined, "", "garbage", "25/09/2026 04:12"])(
    "returns an Invalid Date for %p",
    (raw) => {
      expect(Number.isNaN(parseRecordedAt(raw as string | null | undefined).getTime())).toBe(true);
    }
  );

  it("recordedAtDateKey is the UTC day, even late in the UTC evening", () => {
    // Tokyo and Vancouver readers used to get 2026-09-26 / 2026-09-25 here
    // depending on their zone; the UTC day is 2026-09-25.
    expect(recordedAtDateKey("2026-09-25T23:30:00")).toBe("2026-09-25");
    expect(recordedAtDateKey("2026-09-25T00:30:00")).toBe("2026-09-25");
    expect(recordedAtDateKey("nope")).toBeNull();
  });
});

describe("formatRecordedDate and formatRecordedTime", () => {
  it("print the two halves of formatTimestamp", () => {
    for (const instant of ["2026-05-08T00:25:54", "2026-09-25 04:12:00", "2027-01-01T04:59:59Z"]) {
      expect(`${formatRecordedDate(instant)}, ${formatRecordedTime(instant)}`).toBe(
        formatTimestamp(instant)
      );
    }
    expect(formatRecordedDate("2027-01-01T04:59:59")).toBe("Dec 31, 2026");
    expect(formatRecordedDate("2026-05-08T00:25:54", { withYear: false })).toBe("May 7");
    expect(formatRecordedTime("2026-05-08T00:25:54")).toBe("8:25 PM EDT");
  });

  it("leaves a value that is only a date alone", () => {
    expect(formatRecordedDate("2026-05-08")).toBe("May 8, 2026");
    expect(formatRecordedDate("2026-05-08", { withYear: false })).toBe("May 8");
  });

  it("uses the fallback for missing or unparseable values", () => {
    expect(formatRecordedDate(null)).toBe("Unknown");
    expect(formatRecordedDate("nope", { fallback: "--" })).toBe("--");
    expect(formatRecordedDate(new Date(Number.NaN))).toBe("Unknown");
    expect(formatRecordedTime(undefined)).toBe("");
    expect(formatRecordedTime("nope", "--")).toBe("--");
  });
});

describe("formatLocalTimestamp", () => {
  // The only string here that follows the runtime's zone, which is why it is
  // for the browser alone. 00:12 UTC on December 27:
  const expected: Record<string, string> = {
    "America/Toronto": "Dec 26, 2026, 7:12 PM EST",
    "Asia/Tokyo": "Dec 27, 2026, 9:12 AM GMT+9",
    UTC: "Dec 27, 2026, 12:12 AM UTC",
  };

  it("names an instant by the visitor's own clock", () => {
    // British Columbia keeps daylight time all year from 2026, which not every ICU knows.
    const text = formatLocalTimestamp("2026-12-27T00:12:00");
    if (process.env.TZ === "America/Vancouver") expect(text).toMatch(/^Dec 26, 2026, [45]:12 PM P[SD]T$/);
    else expect(text).toBe(expected[process.env.TZ!]);
    expect(formatLocalTimestamp("not a date")).toBe("Unknown");
  });
});

describe("formatTimestamp", () => {
  it("shows Eastern time with its abbreviation", () => {
    expect(DISPLAY_TIME_ZONE).toBe("America/Toronto");
    expect(formatTimestamp("2026-09-25 04:12:00")).toBe("Sep 25, 2026, 12:12 AM EDT");
    expect(formatTimestamp("2026-01-15T05:00:00")).toBe("Jan 15, 2026, 12:00 AM EST");
    expect(formatTimestamp("2026-07-01T16:30:00Z")).toBe("Jul 1, 2026, 12:30 PM EDT");
    expect(formatTimestamp(new Date(Date.UTC(2026, 6, 1, 3, 5)))).toBe(
      "Jun 30, 2026, 11:05 PM EDT"
    );
  });

  it("handles the DST changes", () => {
    // 2026-03-08 07:00Z is 03:00 EDT (clocks jumped 02:00 -> 03:00).
    expect(formatTimestamp("2026-03-08T07:00:00Z")).toBe("Mar 8, 2026, 3:00 AM EDT");
    // 2026-11-01 06:30Z is 01:30 EST (second pass through 01:xx).
    expect(formatTimestamp("2026-11-01T06:30:00Z")).toBe("Nov 1, 2026, 1:30 AM EST");
  });

  it("can drop the year", () => {
    expect(formatTimestamp("2026-09-25T04:12:00.123456", { withYear: false })).toBe(
      "Sep 25, 12:12 AM EDT"
    );
  });

  it("falls back for missing or bad input", () => {
    expect(formatTimestamp(null)).toBe("Unknown");
    expect(formatTimestamp("")).toBe("Unknown");
    expect(formatTimestamp("nope", { fallback: "--" })).toBe("--");
    expect(formatTimestamp(new Date(Number.NaN))).toBe("Unknown");
  });

  it("contains only ASCII (no U+202F from ICU)", () => {
    expect(formatTimestamp("2026-09-25T16:12:00Z")).toMatch(/^[\x20-\x7e]+$/);
  });
});

describe("formatMoney", () => {
  it.each<[number, "USD" | "CAD", string]>([
    [1649.99, "USD", "US$1,649.99"],
    [1649.99, "CAD", "C$1,649.99"],
    [1234567.891, "USD", "US$1,234,567.89"],
    [0, "USD", "US$0.00"],
    [0.005, "USD", "US$0.01"],
    [-100, "USD", "-US$100.00"],
    [-5, "CAD", "-C$5.00"],
    [-0.001, "USD", "US$0.00"],
  ])("%p %s -> %s", (value, currency, expected) => {
    expect(formatMoney(value, currency)).toBe(expected);
  });

  it("signed prefixes + on gains, and nothing on what prints as zero", () => {
    expect(formatMoney(100, "USD", { signed: true })).toBe("+US$100.00");
    expect(formatMoney(0, "USD", { signed: true })).toBe("US$0.00");
    expect(formatMoney(0.004, "CAD", { signed: true })).toBe("C$0.00");
    expect(formatMoney(-0.004, "CAD", { signed: true })).toBe("C$0.00");
    expect(formatMoney(-5, "CAD", { signed: true })).toBe("-C$5.00");
  });

  it("supports whole-number axis ticks", () => {
    expect(formatMoney(1649.6, "USD", { decimals: 0 })).toBe("US$1,650");
  });

  it.each([null, undefined, Number.NaN, Number.POSITIVE_INFINITY])(
    "returns the missing marker for %p",
    (value) => {
      expect(formatMoney(value as number | null | undefined)).toBe("--");
      expect(formatMoney(value as number | null | undefined, "USD", { missing: "N/A" })).toBe("N/A");
    }
  );

  it("uses the site symbols", () => {
    expect(CURRENCY_SYMBOL).toEqual({ USD: "US$", CAD: "C$" });
  });
});

describe("roundToCents", () => {
  it("is the amount formatMoney prints", () => {
    // 1.005 and 4.015 lie just below the half cent as binary numbers.
    for (const value of [1.005, 4.015, -4.015, 0.004, -0.004, 1e-7, 2.92 * 1.375, 170.07 * 1.4339, 1e9 + 0.125]) {
      expect(formatMoney(roundToCents(value))).toBe(formatMoney(value));
      expect(roundToCents(value)).toBe(Number(roundToCents(value).toFixed(2)));
    }
    for (let i = 0; i < 5000; i += 1) {
      const value = (i / 1000) * 1.375;
      expect(formatMoney(roundToCents(value))).toBe(formatMoney(value));
    }
  });

  it("has no negative zero", () => {
    expect(roundToCents(-0.001)).toBe(0);
  });
});

describe("formatInteger", () => {
  it("groups thousands", () => {
    expect(formatInteger(1234)).toBe("1,234");
    expect(formatInteger(999)).toBe("999");
  });
});

describe("formatSignedPercent", () => {
  it.each([
    [3.456, "+3.46%"],
    [-3.456, "-3.46%"],
    [0, "0.00%"],
    [-0.0021, "0.00%"],
    [0.004, "0.00%"],
    [-0.005, "-0.01%"],
  ])("%d reads %s", (value, text) => {
    expect(formatSignedPercent(value)).toBe(text);
  });
});
