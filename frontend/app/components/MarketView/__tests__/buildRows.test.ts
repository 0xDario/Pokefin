import { buildMarketRow, buildMarketRows, getReleaseMs } from "../buildRows";
import type { PriceHistoryEntry, Product, ProductVolumeMetrics } from "../../ProductPrices/types";

const TODAY = Date.UTC(2026, 8, 25); // 2026-09-25, 90 days after 2026-06-27
const identity = (usd: number) => usd;

const history: PriceHistoryEntry[] = [
  { usd_price: 100, recorded_at: "2026-06-27T00:00:00Z" },
  { usd_price: 80, recorded_at: "2026-07-27T00:00:00Z" },
  { usd_price: 120, recorded_at: "2026-09-25T00:00:00Z" },
];

function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 1, usd_price: 120, url: "https://example.com/p/1",
    last_updated: "2026-09-25T00:00:00Z", price_recorded_at: "2026-09-25T00:00:00Z",
    sets: { name: "Test Set", code: "TS", release_date: "2026-06-27" },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns: null,
    ...overrides,
  };
}

const volume: ProductVolumeMetrics = {
  product_id: 1, units_sold_7d: null, units_sold_30d: 30, units_sold_prior_30d: 20,
  transaction_count_30d: null, active_listings: null, total_quantity_available: null,
  lowest_listing_price: null, listings_snapshot_date: null,
};

beforeEach(() => jest.useFakeTimers({ now: new Date("2026-09-25T12:00:00Z") }));
afterEach(() => jest.useRealTimers());

const NO_RETURNS = { "7D": null, "1M": null, "3M": null, "6M": null, "1Y": null };
const serverReturns = { "1D": null, "7D": 5, "1M": null, "3M": -3, "6M": null, "1Y": null };

describe("buildMarketRow", () => {
  it("derives every figure of a priced product", () => {
    const row = buildMarketRow(makeProduct(), history, volume, identity, TODAY);
    // No server returns, so they are measured from the history: 100 to 120 for
    // 3M. The last price before the 7D and 1M start is 60 days old, too old to
    // call the change since then a one-week or one-month return.
    expect(row.returns).toEqual({ ...NO_RETURNS, "3M": 20 });
    expect(row.releaseMs).toBe(Date.UTC(2026, 5, 27));
    expect(row.daysSinceRelease).toBe(90);
    expect(row.price).toBe(120);
    expect(row.pricePerDay).toBeCloseTo(120 / 90);
    expect(row.cagr).toBeCloseTo((Math.pow(1.2, 365 / 90) - 1) * 100);
    expect(row.maxDrawdown).toBeCloseTo(20);
    expect(row.volatility30d).toBeCloseTo(35 * Math.sqrt(365));
    expect(row.unitsSold30d).toBe(30);
    expect(row.volumeTrend).toBeCloseTo(50);
  });

  it("keeps a return the server withheld blank, even when the history could fill it", () => {
    const row = buildMarketRow(makeProduct({ returns: serverReturns }), history, volume, identity, TODAY);
    expect(row.returns).toEqual({ ...NO_RETURNS, "7D": 5, "3M": -3 });
  });

  it("converts prices but not percentages", () => {
    const row = buildMarketRow(makeProduct(), history, volume, (usd) => usd * 1.5, TODAY);
    expect(row.price).toBe(180);
    expect(row.pricePerDay).toBe(2);
    expect(row.returns["3M"]).toBeCloseTo(20);
  });

  it("measures nothing up to today for a product without a current price", () => {
    const row = buildMarketRow(
      makeProduct({ usd_price: null, returns: serverReturns }),
      history,
      volume,
      identity,
      TODAY
    );
    expect(row.returns).toEqual(NO_RETURNS);
    expect(row.price).toBeNull();
    expect(row.pricePerDay).toBeNull();
    expect(row.cagr).toBeNull();
    // These describe the recorded series, not a move up to today.
    expect(row.maxDrawdown).toBeCloseTo(20);
    expect(row.volatility30d).not.toBeNull();
  });

  it("uses the server's history figures before and after the chart loads the history", () => {
    const historyMetrics = { cagr: 12.5, maxDrawdown: 30, volatility30d: null };
    for (const loaded of [undefined, history]) {
      const row = buildMarketRow(makeProduct({ historyMetrics }), loaded, volume, identity, TODAY);
      expect(row).toMatchObject(historyMetrics);
    }
    const stale = buildMarketRow(
      makeProduct({ usd_price: null, historyMetrics }), undefined, volume, identity, TODAY
    );
    expect(stale).toMatchObject({ cagr: null, maxDrawdown: 30 });
  });

  it("has no sales figures without volume data", () => {
    const row = buildMarketRow(makeProduct(), history, undefined, identity, TODAY);
    expect(row.unitsSold30d).toBeNull();
    expect(row.volumeTrend).toBeNull();
  });

  it.each([
    ["", null, null],
    ["2026-09-25", 0, null], // released today
    ["2026-12-01", 0, null], // not released yet
  ])("release date %p gives %p days and %p per day", (release_date, days, perDay) => {
    const product = makeProduct({ sets: { name: "Test Set", code: "TS", release_date } });
    const row = buildMarketRow(product, history, volume, identity, TODAY);
    expect(row.daysSinceRelease).toBe(days);
    expect(row.pricePerDay).toBe(perDay);
    if (release_date === "") expect(row.releaseMs).toBeNull();
  });
});

describe("getReleaseMs", () => {
  it("reads the date part of a timestamp and refuses anything else", () => {
    expect(getReleaseMs("2026-06-27T00:00:00+00:00")).toBe(Date.UTC(2026, 5, 27));
    expect(getReleaseMs("2026-06-27 10:00:00")).toBe(Date.UTC(2026, 5, 27));
    expect(getReleaseMs("June 27")).toBeNull();
    expect(getReleaseMs(null)).toBeNull();
    expect(getReleaseMs(undefined)).toBeNull();
  });
});

describe("buildMarketRows", () => {
  it("keeps the order and matches history and volume by product id", () => {
    const first = makeProduct();
    const second = makeProduct({ id: 2 });
    const rows = buildMarketRows([first, second], { 1: history }, { 1: volume }, identity, TODAY);
    expect(rows.map((row) => row.product)).toEqual([first, second]);
    expect(rows[0].history).toBe(history);
    expect(rows[0].unitsSold30d).toBe(30);
    expect(rows[1].history).toBeUndefined();
    expect(rows[1].unitsSold30d).toBeNull();
  });
});
