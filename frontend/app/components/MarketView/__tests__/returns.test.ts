import { getCagrPercent, getReturnPercent } from "../returns";
import type { PriceHistoryEntry } from "../../ProductPrices/types";

const identityConvert = (usdPrice: number) => usdPrice;

function makeHistory(
  entries: Array<{ recordedAt: string; usdPrice: number }>
): PriceHistoryEntry[] {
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

    const result = getReturnPercent(
      history,
      7,
      identityConvert,
      new Date("2026-02-10T12:00:00Z")
    );

    expect(result).toBeCloseTo(27.2727, 3);
  });

  it("returns null when latest data is older than the requested window", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-01T00:00:00Z", usdPrice: 100 },
      { recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 },
    ]);

    const result = getReturnPercent(
      history,
      7,
      identityConvert,
      new Date("2026-02-20T00:00:00Z")
    );

    expect(result).toBeNull();
  });

  it("returns null when there is not enough history", () => {
    const history = makeHistory([
      { recordedAt: "2026-02-10T00:00:00Z", usdPrice: 140 },
    ]);

    const result = getReturnPercent(
      history,
      7,
      identityConvert,
      new Date("2026-02-10T12:00:00Z")
    );

    expect(result).toBeNull();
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
    const spaced = makeHistory(rows.map(([r, p]) => ({ recordedAt: r.replace("T", " "), usdPrice: p })));
    const expected = getReturnPercent(withZ, 7, identityConvert, ref);
    expect(expected).toBeCloseTo(27.2727, 3);
    expect(getReturnPercent(bare, 7, identityConvert, ref)).toBeCloseTo(expected!, 10);
    expect(getReturnPercent(spaced, 7, identityConvert, ref)).toBeCloseTo(expected!, 10);
  });

  it("picks the UTC row at the window edge in every zone", () => {
    // Target day = UTC date of 2026-02-10T02:00Z minus 7 days = 2026-02-03.
    // The 02-03 01:00 UTC row is on the target day and must be the past
    // point: (132-110)/110. Read as local time in America/Vancouver it became
    // 09:00Z, fell outside, and the 02-01 row was used instead (32%).
    const history = makeHistory([
      { recordedAt: "2026-02-01T01:00:00", usdPrice: 100 },
      { recordedAt: "2026-02-03T01:00:00", usdPrice: 110 },
      { recordedAt: "2026-02-10T01:00:00", usdPrice: 132 },
    ]);
    expect(
      getReturnPercent(history, 7, identityConvert, new Date("2026-02-10T02:00:00Z"))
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
      getReturnPercent(history, 7, identityConvert, new Date("2026-02-10T02:00:00Z"))
    ).toBeCloseTo(20, 10);
  });

  it("finds no 7D anchor the RPC does not have (east-of-UTC regression)", () => {
    // Seven daily rows at 04:00 UTC, 2026-09-24 .. 2026-09-30, evaluated at
    // 2026-09-30T20:00Z. Target day 2026-09-23: no row on or before it, so the
    // RPC and this fallback both give null. The old code under TZ=Asia/Tokyo
    // read 2026-09-24T04:00 as 19:00Z on 09-23 and returned a number.
    const history = makeHistory(
      ["24", "25", "26", "27", "28", "29", "30"].map((d, i) => ({
        recordedAt: `2026-09-${d}T04:00:00`,
        usdPrice: 100 + i,
      }))
    );
    expect(
      getReturnPercent(history, 7, identityConvert, new Date("2026-09-30T20:00:00Z"))
    ).toBeNull();
  });

  it("CAGR is the same for Z and offset-less spellings", () => {
    const a = makeHistory([
      { recordedAt: "2025-02-10T04:00:00Z", usdPrice: 100 },
      { recordedAt: "2026-02-10T04:00:00Z", usdPrice: 121 },
    ]);
    const b = makeHistory([
      { recordedAt: "2025-02-10 04:00:00", usdPrice: 100 },
      { recordedAt: "2026-02-10T04:00:00", usdPrice: 121 },
    ]);
    expect(getCagrPercent(b, identityConvert)).toBeCloseTo(getCagrPercent(a, identityConvert)!, 10);
  });
});
