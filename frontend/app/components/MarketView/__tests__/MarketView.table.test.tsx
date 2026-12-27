/**
 * The Market table: every product links to its page, a failed history can be
 * tried again, a phone has a sort control, and opening one row renders one row.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock("../../charts/ChartBundle", () => ({ PriceChart: () => <div data-testid="chart" /> }));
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

import { fetchProductHistoryClient, fetchVolumeMetrics } from "../../../lib/clientMarketData";
import type { Product } from "../../ProductPrices/types";
import { resetLocationSearchForTests } from "../../../lib/locationSearch";
import { ScriptNotLoadedError } from "../../../lib/scriptNotLoaded";
import MarketView from "../MarketView";
import { resetOpenChartsForTests } from "../openCharts";

const fetchHistory = fetchProductHistoryClient as jest.Mock;
const HISTORY = [
  { usd_price: 100, recorded_at: "2026-09-01T04:00:00" },
  { usd_price: 110, recorded_at: "2026-09-02T04:00:00" },
];

// jsdom has neither; StickyHeaderTable and an opened row use them.
let isWide = true;
beforeAll(() => {
  window.matchMedia = (() => ({ matches: isWide, addEventListener() {}, removeEventListener() {} })) as never;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  jest.clearAllMocks();
  resetOpenChartsForTests();
  isWide = true;
  window.history.replaceState(null, "", "/market");
  resetLocationSearchForTests();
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
  const { container } = view(300);
  // Not by role or label: among 300 rows each of those takes a second.
  const [seventh, ninth] = [7, 9].map((id) => container.querySelector(`a[href="/product/${id}"]`)!.closest("tr")!.querySelector("button")!);
  const before = { ...rowRenders };
  const rendered = () => PRODUCTS.map(({ id }) => id).filter((id) => rowRenders[id] !== before[id]);

  await act(async () => fireEvent.click(seventh));
  expect(await screen.findByTestId("chart")).toBeInTheDocument();
  expect(rendered()).toEqual([7]);

  // Another row: the first one stays open. Closing it would move the row that
  // was just pressed up by the height of a chart, often out of sight.
  Object.assign(before, rowRenders);
  await act(async () => fireEvent.click(ninth));
  expect(screen.getAllByTestId("chart")).toHaveLength(2);
  expect(rendered()).toEqual([9]);

  Object.assign(before, rowRenders);
  await act(async () => fireEvent.click(seventh));
  expect(screen.getAllByTestId("chart")).toHaveLength(1);
  expect(ninth).toHaveAttribute("aria-expanded", "true");
  expect(rendered()).toEqual([7]);
});

it("opens the same charts again on Back, at the height they had", async () => {
  const width = jest.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(1000);
  const height = jest.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ height: 381.5 } as DOMRect);
  const first = view();
  await act(async () => fireEvent.click(chartButton(1)));
  await act(async () => fireEvent.click(chartButton(3)));
  await act(async () => fireEvent.click(chartButton(1)));
  first.unmount();
  height.mockRestore();

  fetchHistory.mockClear();
  let answer!: (history: unknown) => void;
  fetchHistory.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  view();
  expect([1, 2, 3].map((id) => chartButton(id).getAttribute("aria-expanded"))).toEqual(["false", "false", "true"]);
  const area = screen.getByText("Loading price history…").closest<HTMLElement>("[data-height-key]")!;
  expect(area.style.minHeight).toBe("381.5px");
  expect(fetchHistory.mock.calls).toEqual([[3, "1Y"]]);
  await act(async () => answer(HISTORY));
  expect(screen.getByTestId("chart")).toBeInTheDocument();
  // What it shows now has a height of its own.
  expect(area.style.minHeight).toBe("");
  width.mockRestore();
});

it("says that a history failed to load, and loads it on another try", async () => {
  fetchHistory.mockRejectedValue(new Error("57014"));
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  expect(screen.getByRole("alert")).toHaveTextContent("Could not load the price history.");

  fetchHistory.mockResolvedValue(HISTORY);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(await screen.findByTestId("chart")).toBeInTheDocument();
});

it("offers a reload when the script behind the history is gone", async () => {
  fetchHistory.mockRejectedValue(new ScriptNotLoadedError(new Error("ChunkLoadError"), true));
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  expect(screen.getByRole("alert")).toHaveTextContent("The price history still could not be loaded.");
  expect(screen.getByRole("button", { name: "Reload the page" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("does not call a product without prices a failure", async () => {
  fetchHistory.mockResolvedValue([]);
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  expect(screen.getByText(/no price history for this product yet/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("says once that the sales figures are missing, and gets them on another try", async () => {
  const fetchVolume = fetchVolumeMetrics as jest.Mock;
  fetchVolume.mockRejectedValueOnce(new Error("57014")).mockRejectedValueOnce(new Error("57014"));
  await act(async () => void render(<MarketView initialProducts={PRODUCTS.slice(0, 3)} initialVolumeMetrics={{}} />));
  expect(screen.getAllByText("The sales figures could not be loaded.")).toHaveLength(1);

  const tryAgain = () => screen.getByRole("button", { name: "Try again" });
  tryAgain().focus();
  await act(async () => fireEvent.click(tryAgain()));
  expect(tryAgain()).toHaveFocus();

  fetchVolume.mockResolvedValueOnce({ 1: { units_sold_30d: 156, units_sold_prior_30d: 3 } });
  await act(async () => fireEvent.click(tryAgain()));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("cell", { name: "156" })).toBeInTheDocument();
  // The button is gone; the next Tab goes on from the list.
  expect(document.activeElement).toContainElement(screen.getByRole("table"));
  expect(document.body).not.toHaveFocus();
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

it.each([[true, 10], [false, 3]])("spans the visible columns with an open chart (wide: %s)", async (wide, span) => {
  isWide = wide;
  view();
  await act(async () => fireEvent.click(chartButton(2)));
  // Wide: #, the key columns and the button. Phone: product, price, button.
  expect((await screen.findByTestId("chart")).closest("td")).toHaveAttribute("colspan", String(span));
  expect(wide ? screen.getAllByRole("columnheader").length : 3).toBe(span);
});

it("names each row by its product, for a screen reader moving down a column", () => {
  view();
  expect(screen.getAllByRole("rowheader")).toHaveLength(3);
  expect(screen.getByRole("rowheader", { name: /^Booster Box ?Set 1 ?Xerneas$/ })).toHaveAttribute("scope", "row");
});

it("reads out how many products a search found", () => {
  jest.useFakeTimers();
  try {
    view();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "set 3" } });
    expect(screen.getByText("Found 1 product")).toBeInTheDocument();
    act(() => void jest.advanceTimersByTime(1000));
    expect(screen.getAllByRole("status").map((status) => status.textContent)).toContain("1 product found");
  } finally {
    jest.useRealTimers();
  }
});

it("points the arrow at a drawdown the way the figures run", () => {
  const products = [40.5, 0.47, 12].map((maxDrawdown, i) => ({
    ...PRODUCTS[i],
    historyMetrics: { cagr: null, maxDrawdown, volatility30d: null, last7Days: [] },
  }));
  render(<MarketView initialProducts={products} />);
  const order = () => screen.getAllByRole("link").map((link) => link.getAttribute("href")!.split("/").at(-1));
  fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "max_drawdown" } });
  // -0.47%, -12.00%, -40.50%
  expect(order()).toEqual(["2", "3", "1"]);
  fireEvent.click(screen.getByRole("button", { name: "Highest first" }));
  expect(order()).toEqual(["1", "3", "2"]);
  expect(screen.getByRole("button", { name: "Lowest first" })).toBeInTheDocument();
});

describe("the query string", () => {
  const order = () => screen.getAllByRole("link").map((link) => link.getAttribute("href")!.split("/").at(-1));
  const openAt = (query: string) => {
    window.history.replaceState(null, "", `/market${query}`);
    resetLocationSearchForTests();
    return view();
  };

  it("keeps the visitor's list, for Back, a reload and a shared link", () => {
    jest.useFakeTimers();
    openAt("?utm_source=news");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Booster" } });
    fireEvent.click(screen.getByRole("button", { name: "Price" }));
    fireEvent.click(screen.getByRole("button", { name: /^Price/ }));
    fireEvent.change(screen.getByLabelText("Min Age"), { target: { value: "1m" } });
    fireEvent.click(screen.getByRole("button", { name: "Show all columns" }));
    act(() => void jest.advanceTimersByTime(300));
    expect(window.location.search).toBe("?utm_source=news&age=1m&q=Booster&sort=price&dir=asc&cols=all");
    expect(order()).toEqual(["1", "2", "3"]);
    jest.useRealTimers();
  });

  it("starts from the URL, and ignores what it does not know", () => {
    const { unmount } = openAt("?q=set+3&sort=product&cols=all");
    expect(order()).toEqual(["3"]);
    expect(screen.getByRole("columnheader", { name: /^Product/ })).toHaveAttribute("aria-sort", "ascending");
    // Its text names what it does next. "Pressed" would say the opposite.
    expect(screen.getByRole("button", { name: "Show key columns" })).not.toHaveAttribute("aria-pressed");
    unmount();

    openAt("?sort=last_7d&dir=up&age=9y&cols=1");
    expect(order()).toHaveLength(3);
    expect(screen.getByLabelText("Sort by")).toHaveValue("release_date");
    expect(screen.getByLabelText("Min Age")).toHaveValue("all");
    expect(screen.getByRole("button", { name: "Highest first" })).toBeInTheDocument();
  });
});
