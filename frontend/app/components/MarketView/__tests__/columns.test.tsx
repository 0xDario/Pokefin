import { render } from "@testing-library/react";
import type { Product } from "../../ProductPrices/types";
import { buildMarketRow } from "../buildRows";
import { KEY_COLUMNS, MARKET_COLUMNS, SORTABLE_COLUMNS, columnById } from "../columns";

jest.mock("../MarketProductCell", () => ({
  __esModule: true,
  default: () => null,
  productTypeName: () => "Booster Box",
}));

const money = { currency: "USD" as const, formatPrice: () => "US$1.00" };
const product: Product = {
  id: 1,
  usd_price: 100,
  url: "",
  last_updated: "",
  sets: { name: "Set", code: "SET", release_date: "2026-01-01" },
  returns: { "1D": null, "7D": -0.001, "1M": 5, "3M": -4, "6M": null, "1Y": null },
  historyMetrics: { cagr: null, maxDrawdown: 12.5, volatility30d: 16.88, last7Days: [] },
};
const row = buildMarketRow(product, undefined, undefined, (usd) => usd, Date.UTC(2026, 3, 11));
const cell = (id: string) => render(<>{columnById(id).render(row, money)}</>).container.firstElementChild!;

it("opens name-like and lower-is-better columns ascending, the rest descending", () => {
  const ascending = SORTABLE_COLUMNS.filter(({ sort }) => sort!.first === "asc").map(({ id }) => id);
  expect(ascending).toEqual(["product", "set", "days_since_release", "volatility_30d"]);
});

it("sorts a drawdown by the negative figure it shows, the smallest fall first", () => {
  const { value, first } = columnById("max_drawdown").sort!;
  expect(first).toBe("desc");
  expect(value(row)).toBe(-12.5);
  expect(value({ ...row, maxDrawdown: null })).toBeNull();
});

it("gives every column its own name", () => {
  // "Vol 30D" (volatility) used to stand beside "Vol (30d)" (units sold).
  const labels = MARKET_COLUMNS.map(({ label }) => label);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels.filter((label) => /\bvol\b/i.test(label))).toEqual([]);
});

it("names every figure a phone row can show", () => {
  for (const { id, phoneLabel } of SORTABLE_COLUMNS) {
    const shownAnyway = ["product", "set", "price", "release_date"].includes(id);
    expect([id, phoneLabel === undefined]).toEqual([id, shownAnyway]);
  }
  expect(KEY_COLUMNS.map(({ id }) => id)).toEqual([
    "product", "set", "price", "return_7d", "return_1m", "return_3m", "vol_30d", "vol_trend",
  ]);
});

it("shows volatility as a size and a drawdown as a loss", () => {
  expect(cell("volatility_30d")).toHaveTextContent(/^16\.88%$/);
  expect(cell("volatility_30d").className).not.toMatch(/gain|loss/);
  expect(cell("max_drawdown")).toHaveTextContent("-12.50%");
  expect(cell("max_drawdown").className).toMatch(/loss/);
});

it("shows a change that rounds to nothing as a neutral 0.00%", () => {
  expect(cell("return_7d")).toHaveTextContent(/^0\.00%$/);
  expect(cell("return_7d").className).not.toMatch(/gain|loss/);
  expect(cell("return_6m")).toHaveTextContent("--");
});

it("groups the thousands of what was sold", () => {
  const { container } = render(<>{columnById("vol_30d").render({ ...row, unitsSold30d: 33800 }, money)}</>);
  expect(container).toHaveTextContent(/^33,800$/);
});
