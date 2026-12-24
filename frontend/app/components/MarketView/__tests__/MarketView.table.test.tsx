/**
 * The Market table: every product links to its page, a failed history can be
 * tried again, a phone has a sort control, and opening one row renders one row.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";

jest.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: jest.fn() }) }));
jest.mock("next/dynamic", () => () =>
  function Chart() {
    return <div data-testid="chart" />;
  }
);
jest.mock("../../../lib/logger", () => ({ logCaughtError: jest.fn() }));
jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchProductHistoryClient: jest.fn(),
  fetchVolumeMetrics: jest.fn(async () => ({})),
}));
const rowRenders: Record<number, number> = {};
jest.mock("../MarketProductCell", () => {
  const actual = jest.requireActual("../MarketProductCell");
  return {
    ...actual,
    __esModule: true,
    default: (props: { product: { id: number } }) => {
      rowRenders[props.product.id] = (rowRenders[props.product.id] ?? 0) + 1;
      return <actual.default {...props} />;
    },
  };
});

import { fetchProductHistoryClient } from "../../../lib/clientMarketData";
import type { Product } from "../../ProductPrices/types";
import MarketView from "../MarketView";

const fetchHistory = fetchProductHistoryClient as jest.Mock;
const HISTORY = [
  { usd_price: 100, recorded_at: "2026-09-01T04:00:00" },
  { usd_price: 110, recorded_at: "2026-09-02T04:00:00" },
];

// jsdom has no ResizeObserver; StickyHeaderTable uses one.
beforeAll(() => {
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  jest.clearAllMocks();
  fetchHistory.mockResolvedValue(HISTORY);
});

const PRODUCTS: Product[] = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1,
  usd_price: 100 + i,
  url: "https://example.test/product",
  last_updated: "",
  variant: i === 0 ? "Xerneas" : null,
  sets: { name: `Set ${i + 1}`, code: "SET", release_date: "2025-05-30" },
  product_types: { id: 1, name: "booster_box", label: "Booster Box" },
  returns: { "1D": null, "7D": i, "1M": 1, "3M": 2, "6M": 3, "1Y": 4 },
}));

const view = (count = 3) => render(<MarketView initialProducts={PRODUCTS.slice(0, count)} initialVolumeMetrics={{ 1: { units_sold_30d: 9, units_sold_prior_30d: 3 } }} />);
const chartButton = (id: number) => screen.getByRole("button", { name: new RegExp(`^(Show|Hide) price chart: Set ${id} `) });

it("links every product to its page, named by its text", () => {
  view();
  expect(screen.getByRole("link", { name: /^Booster Box ?Set 1 ?Xerneas$/ })).toHaveAttribute("href", "/product/1");
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "/product/1", "/product/2", "/product/3",
  ]);
});

it("renders only the row that is opened, loaded or closed", async () => {
  view(300);
  const before = { ...rowRenders };
  const rendered = () => PRODUCTS.map(({ id }) => id).filter((id) => rowRenders[id] !== before[id]);

  await act(async () => fireEvent.click(chartButton(7)));
  expect(screen.getByTestId("chart")).toBeInTheDocument();
  expect(rendered()).toEqual([7]);

  // Another row: the first one closes.
  await act(async () => fireEvent.click(chartButton(9)));
  expect(rendered()).toEqual([7, 9]);
  await act(async () => fireEvent.click(chartButton(9)));
  expect(screen.queryByTestId("chart")).toBeNull();
  expect(rendered()).toEqual([7, 9]);
});

it("says that a history failed to load, and loads it on another try", async () => {
  fetchHistory.mockRejectedValue(new Error("57014"));
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load the price history.");

  fetchHistory.mockResolvedValue(HISTORY);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("chart")).toBeInTheDocument();
});

it("does not call a product without prices a failure", async () => {
  fetchHistory.mockResolvedValue([]);
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  expect(screen.getByText(/no price history for this product yet/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("sorts from the phone's list too, and shows the figure it sorts by", () => {
  view();
  const phoneFigure = (id: number) =>
    within(chartButton(id).closest("tr")!).getAllByRole("cell").at(-2)!.textContent;
  expect(phoneFigure(1)).toBe("US$100.001M +1.00%");

  fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "return_7d" } });
  const order = () => screen.getAllByRole("link").map((link) => link.getAttribute("href")!.split("/").at(-1));
  expect(order()).toEqual(["3", "2", "1"]);
  expect(phoneFigure(3)).toBe("US$102.007D +2.00%");

  fireEvent.click(screen.getByRole("button", { name: "Highest first" }));
  expect(order()).toEqual(["1", "2", "3"]);
  expect(screen.getByRole("columnheader", { name: /^7D/ })).toHaveAttribute("aria-sort", "ascending");
});
