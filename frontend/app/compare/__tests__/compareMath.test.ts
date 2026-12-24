import {
  buildComparisonRows,
  calculateMargin,
  calculateProfit,
  filterComparisonRows,
  getPriceStatus,
  summarizeComparison,
  type ComparisonRow,
} from "../compareMath";
import type { MarketProduct } from "../marketProducts";
import type { ShopifyProduct } from "../shopifyCsv";

const TODAY = Date.UTC(2026, 8, 28);

function shopify(sku: string, price: number | null, cost: number | null, title = sku): ShopifyProduct {
  return { sku, title, shopifyPrice: price, shopifyCost: cost };
}

function market(sku: string, usd: number | null, releaseDate: string | null = null): MarketProduct {
  return { sku, marketPriceUsd: usd, releaseDate };
}

describe("calculateProfit / calculateMargin", () => {
  it("profit is price minus cost, null when either is missing", () => {
    expect(calculateProfit(150, 100)).toBe(50);
    expect(calculateProfit(null, 100)).toBeNull();
    expect(calculateProfit(150, null)).toBeNull();
  });

  it("margin is profit over price as a percent, null at price 0", () => {
    expect(calculateMargin(200, 150)).toBe(25);
    expect(calculateMargin(100, 150)).toBe(-50);
    expect(calculateMargin(0, 10)).toBeNull();
    expect(calculateMargin(100, null)).toBeNull();
  });
});

describe("buildComparisonRows", () => {
  it("joins on sku, converts the market price to CAD and derives every figure", () => {
    const rows = buildComparisonRows(
      { A: shopify("A", 150, 100) },
      { A: market("A", 100, "2026-09-18") },
      1.4,
      TODAY
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.marketPriceCad).toBeCloseTo(140, 10);
    expect(row.difference).toBeCloseTo(10, 10);
    expect(row.differencePct).toBeCloseTo((10 / 140) * 100, 10);
    expect(row.shopifyProfit).toBe(50);
    expect(row.shopifyMargin).toBeCloseTo((50 / 150) * 100, 10);
    expect(row.marketProfit).toBeCloseTo(40, 10);
    expect(row.marketMargin).toBeCloseTo((40 / 140) * 100, 10);
    // 10 whole UTC days since 2026-09-18.
    expect(row.marketProfitPerDay).toBeCloseTo(4, 10);
    expect(row.releaseDateMs).toBe(Date.UTC(2026, 8, 18));
  });

  it("skips skus missing from the market and market items without a price", () => {
    const rows = buildComparisonRows(
      { A: shopify("A", 10, 5), B: shopify("B", 10, 5) },
      { B: market("B", null) },
      1.4,
      TODAY
    );
    expect(rows).toEqual([]);
  });

  it("keeps the CSV order", () => {
    const rows = buildComparisonRows(
      { Z: shopify("Z", 10, 5), A: shopify("A", 10, 5) },
      { A: market("A", 5), Z: market("Z", 5) },
      1.4,
      TODAY
    );
    expect(rows.map((row) => row.sku)).toEqual(["Z", "A"]);
  });

  it("has no profit per day without a release date or on release day", () => {
    const rows = buildComparisonRows(
      { A: shopify("A", 150, 100), B: shopify("B", 150, 100) },
      { A: market("A", 100, null), B: market("B", 100, "2026-09-28") },
      1.4,
      TODAY
    );
    expect(rows.map((row) => row.marketProfitPerDay)).toEqual([null, null]);
  });

  it("leaves cost-derived figures null when the cost is missing", () => {
    const [row] = buildComparisonRows(
      { A: shopify("A", 150, null) },
      { A: market("A", 100, "2026-01-01") },
      1.4,
      TODAY
    );
    expect(row.shopifyProfit).toBeNull();
    expect(row.shopifyMargin).toBeNull();
    expect(row.marketProfit).toBeNull();
    expect(row.marketProfitPerDay).toBeNull();
    expect(row.marketMargin).toBeNull();
    expect(row.difference).toBeCloseTo(10, 10);
  });

  it("has no difference % when the market price is 0", () => {
    const [row] = buildComparisonRows({ A: shopify("A", 10, 5) }, { A: market("A", 0) }, 1.4, TODAY);
    expect(row.difference).toBe(10);
    expect(row.differencePct).toBeNull();
  });
});

describe("getPriceStatus", () => {
  it("is inclusive at the threshold", () => {
    expect(getPriceStatus(-5, 5)).toBe("OK");
    expect(getPriceStatus(5, 5)).toBe("OK");
    expect(getPriceStatus(-5.01, 5)).toBe("Below");
    expect(getPriceStatus(5.01, 5)).toBe("Above");
    expect(getPriceStatus(null, 5)).toBe("N/A");
  });
});

describe("summarizeComparison", () => {
  it("counts buckets and missing costs (missing cost counts even without a status)", () => {
    const base = buildComparisonRows(
      {
        below: shopify("below", 80, 50),
        above: shopify("above", 120, 50),
        ok: shopify("ok", 101, null),
      },
      { below: market("below", 100), above: market("above", 100), ok: market("ok", 100) },
      1,
      TODAY
    );
    const noStatus: ComparisonRow = { ...base[0], sku: "none", differencePct: null, shopifyCost: null };
    expect(summarizeComparison([...base, noStatus], 5)).toEqual({
      total: 4,
      below: 1,
      above: 1,
      ok: 1,
      missingCost: 2,
    });
  });
});

describe("filterComparisonRows", () => {
  const rows = buildComparisonRows(
    { "SV-151-BB": shopify("SV-151-BB", 10, 5, "151 Booster Bundle"), "PE-ETB": shopify("PE-ETB", 10, 5, "Prismatic ETB") },
    { "SV-151-BB": market("SV-151-BB", 5), "PE-ETB": market("PE-ETB", 5) },
    1,
    TODAY
  );

  it("matches sku or title, case-insensitive, trimmed", () => {
    expect(filterComparisonRows(rows, "  prismatic ").map((r) => r.sku)).toEqual(["PE-ETB"]);
    expect(filterComparisonRows(rows, "sv-151").map((r) => r.sku)).toEqual(["SV-151-BB"]);
  });

  it("returns the same array for a blank term", () => {
    expect(filterComparisonRows(rows, "   ")).toBe(rows);
  });
});
