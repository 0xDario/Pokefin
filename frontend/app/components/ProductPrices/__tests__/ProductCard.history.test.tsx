import { act, fireEvent, render, screen } from "@testing-library/react";
import ProductCard from "../cards/ProductCard";
import { createHistoryLoadingStore } from "../hooks/historyLoadingStore";
import { resetOpenChartsForTests } from "../utils/openCharts";
import type { ChartTimeframe, PriceHistoryEntry, Product } from "../types";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));
jest.mock("../shared/ProductImage", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/LazyPriceChart", () => ({
  __esModule: true,
  default: ({ data, range, onDrawn }: { data: { usd_price: number }[]; range: string; onDrawn?: () => void }) => (
    <button data-testid="full-chart" data-end={data.at(-1)?.usd_price} onClick={onDrawn}>{range}</button>
  ),
}));

type ObserverRecord = { callback: IntersectionObserverCallback; elements: Element[] };
let observers: ObserverRecord[] = [];

class MockIntersectionObserver {
  private record: ObserverRecord;
  constructor(callback: IntersectionObserverCallback) {
    this.record = { callback, elements: [] };
    observers.push(this.record);
  }
  observe(element: Element) {
    this.record.elements.push(element);
  }
  unobserve() {}
  disconnect() {
    this.record.elements = [];
  }
  takeRecords() {
    return [];
  }
}

function setNearViewport(isIntersecting: boolean) {
  act(() => {
    for (const record of observers) {
      for (const element of record.elements) {
        record.callback(
          [{ isIntersecting, target: element } as unknown as IntersectionObserverEntry],
          {} as IntersectionObserver
        );
      }
    }
  });
}

const onLoadChart = jest.fn();

beforeEach(() => {
  observers = [];
  onLoadChart.mockReset();
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver =
    MockIntersectionObserver;
});

function makeProduct(id = 1): Product {
  return {
    id,
    usd_price: 100,
    url: "https://example.test/product",
    last_updated: "2026-09-25T04:00:00",
    sets: { name: `Test Set ${id}`, code: "TST", release_date: "2026-01-01" },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns: null,
  };
}

/** One price for each number of days ago, oldest first. */
function pricesFrom(...days: [daysAgo: number, usd: number][]): PriceHistoryEntry[] {
  return days.map(([daysAgo, usd]) => ({
    usd_price: usd,
    recorded_at: `${new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10)}T04:00:00`,
  }));
}

const HISTORY = pricesFrom([2, 101], [1, 102], [0, 103]);

const baseProps = {
  chartTimeframe: "3M" as const,
  onLoadChart,
};

describe.each(["flat", "grouped"] as const)("%s card: the full-chart button", (viewMode) => {
  const props = { ...baseProps, viewMode };

  it("keeps its space before there is any history", () => {
    render(<ProductCard {...props} product={makeProduct()} />);
    const button = screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("invisible");
  });

  it("says so while the history is loading", () => {
    const store = createHistoryLoadingStore();
    store.start(1);
    render(<ProductCard {...props} product={makeProduct()} historyLoadingStore={store} />);
    const button = screen.getByRole("button", { name: /^Loading chart…: Test Set 1 Booster Box$/ });
    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).not.toHaveClass("invisible");
  });

  it("opens and closes the full chart once there is history", () => {
    const { container } = render(
      <ProductCard {...props} product={makeProduct()} history={HISTORY} />
    );
    expect(container.querySelector("polyline")).not.toBeNull();
    const button = screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ });
    expect(button).toBeEnabled();
    expect(button).not.toHaveClass("invisible");
    expect(screen.queryByTestId("full-chart")).toBeNull();

    fireEvent.click(button);
    expect(screen.getByTestId("full-chart")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Hide chart: Test Set 1 Booster Box$/ }));
    expect(screen.queryByTestId("full-chart")).toBeNull();
  });

  it("ends the chart, the line and the returns at the price of the card, also when a newer one is loaded", () => {
    const history = pricesFrom([7, 80], [1, 100], [0, 120]);
    const card = (usd_price: number, { recorded_at }: PriceHistoryEntry) => (
      <ProductCard
        {...props}
        product={{ ...makeProduct(), usd_price, price_recorded_at: recorded_at }}
        history={history}
        chartTimeframe="7D"
      />
    );
    const { container, rerender } = render(card(100, history[1]));
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart/ }));
    const points = () => container.querySelector("polyline")!.getAttribute("points")!.trim().split(/\s+/).length;
    expect(points()).toBe(2);
    expect(screen.getByTestId("full-chart")).toHaveAttribute("data-end", "100");
    expect(container).toHaveTextContent("7D: +25.00%");

    // The page stays open and takes the newer price.
    rerender(card(120, history[2]));
    expect(points()).toBe(3);
    expect(screen.getByTestId("full-chart")).toHaveAttribute("data-end", "120");
    expect(container).toHaveTextContent("7D: +50.00%");
  });

  it.each(["prices", "home"] as const)("is open again when the visitor comes back to it on %s, until it is closed", (page) => {
    resetOpenChartsForTests();
    const card = <ProductCard {...props} product={makeProduct()} history={HISTORY} page={page} />;
    const first = render(card);
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart/ }));
    first.unmount();

    // Back: the history is not there yet, and neither is the chart. The card has
    // the height it had, so the cards below it do not move twice.
    const cardHeights = new Map([[`${page === "home" ? "home" : viewMode === "flat" ? "flat" : "set"}:1`, 640]]);
    const back = render(
      <ProductCard {...props} product={makeProduct()} cardHeights={cardHeights} page={page} />
    );
    expect(back.container.firstChild).toHaveStyle({ minHeight: "640px" });
    back.rerender(
      <ProductCard {...props} product={makeProduct()} cardHeights={cardHeights} history={HISTORY} page={page} />
    );
    // Still a grey box, which can be lower than the chart was.
    expect(back.container.firstChild).toHaveStyle({ minHeight: "640px" });
    fireEvent.click(screen.getByTestId("full-chart"));
    expect((back.container.firstChild as HTMLElement).style.minHeight).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /^Hide chart/ }));
    back.unmount();

    const again = render(card);
    expect(screen.queryByTestId("full-chart")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart/ }));
    again.unmount();
    // The same product on the other page has a chart of its own.
    render(<ProductCard {...props} product={makeProduct()} history={HISTORY} page={page === "home" ? "prices" : "home"} />);
    expect(screen.queryByTestId("full-chart")).toBeNull();
  });

  it("keeps no room for a chart that did not come back", () => {
    resetOpenChartsForTests();
    const card = <ProductCard {...props} product={makeProduct()} history={HISTORY} page="prices" />;
    const first = render(card);
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart/ }));
    first.unmount();
    const store = createHistoryLoadingStore();
    store.start(1);
    const cardHeights = new Map([[`${viewMode === "flat" ? "flat" : "set"}:1`, 640]]);
    const { container } = render(
      <ProductCard {...props} product={makeProduct()} cardHeights={cardHeights} historyLoadingStore={store} page="prices" />
    );
    expect(container.firstChild).toHaveStyle({ minHeight: "640px" });
    act(() => {
      store.fail(1);
      store.finish(1);
    });
    expect(screen.getByRole("button", { name: /^Load chart again/ })).toBeInTheDocument();
    expect((container.firstChild as HTMLElement).style.minHeight).toBe("");
  });

  it("marks its root for the catalog grid's content-visibility rule", () => {
    const { container } = render(<ProductCard {...props} product={makeProduct()} />);
    expect(container.firstChild).toHaveClass(`pf-card-${viewMode}`);
  });
});

describe.each(["flat", "grouped"] as const)("%s card: when the history cannot be read", (viewMode) => {
  const skeleton = (root: HTMLElement) => root.querySelector(".animate-pulse");

  it("says so instead of pulsing for ever, and one press retries every card that failed", () => {
    const store = createHistoryLoadingStore();
    for (const id of [1, 7]) {
      store.start(id);
      store.fail(id);
      store.finish(id);
    }
    const { container } = render(
      <ProductCard {...baseProps} viewMode={viewMode} product={makeProduct()} historyLoadingStore={store} />
    );
    expect(skeleton(container)).toBeNull();
    expect(screen.getByText("Chart did not load")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: /^Load chart again: Test Set 1 Booster Box$/ });
    button.focus();
    fireEvent.click(button);
    expect(onLoadChart.mock.calls).toEqual([[1, "3M"], [7, "3M"]]);

    act(() => store.start(1));
    // The same button, so that the keyboard stays on it. It does nothing now.
    expect(screen.getByRole("button", { name: /^Loading chart…/ })).toBe(button);
    expect(button).toHaveFocus();
    fireEvent.click(button);
    expect(onLoadChart).toHaveBeenCalledTimes(2);
    expect(skeleton(container)).not.toBeNull();
  });

  it("does not pass off a shorter range as the one that failed", () => {
    const store = createHistoryLoadingStore();
    const card = (range: ChartTimeframe) => (
      <ProductCard {...baseProps} viewMode={viewMode} chartTimeframe={range} product={makeProduct()} history={HISTORY} historyDays={90} historyLoadingStore={store} />
    );
    const { container, rerender } = render(card("3M"));
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ }));
    rerender(card("1Y"));
    act(() => {
      store.start(1);
      store.fail(1);
      store.finish(1);
    });
    expect(screen.queryByTestId("full-chart")).toBeNull();
    expect(container.querySelector("polyline")).toBeNull();
    expect(screen.getByText("Chart did not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Load chart again: Test Set 1 Booster Box$/ })).toBeInTheDocument();

    // Back to the range that is here.
    rerender(card("3M"));
    expect(screen.getByTestId("full-chart")).toBeVisible();
    expect(screen.queryByText("Chart did not load")).toBeNull();
  });

  // price_recorded_at: null when the product never had a price, a date when its
  // price is too old, left out when it has one.
  it.each([
    ["a product that never had a price", { usd_price: null, price_recorded_at: null }, [], "No chart yet"],
    [
      "a product last priced before the picked range",
      { usd_price: null, price_recorded_at: "2026-05-08T04:00:00" },
      [],
      "No prices in this range",
    ],
    ["a product with one day of prices", {}, HISTORY.slice(0, 1), "Only one price in this range"],
  ])("has an answer for %s", (_name, product, history, text) => {
    const { container } = render(
      <ProductCard {...baseProps} viewMode={viewMode} product={{ ...makeProduct(), ...product }} history={history} />
    );
    expect(skeleton(container)).toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe.each(["flat", "grouped"] as const)("%s card: another range is picked", (viewMode) => {
  const skeleton = (root: HTMLElement) => root.querySelector("svg.animate-pulse");
  const EMPTY = "No prices in this range";

  function setup(product: Partial<Product> = {}) {
    const store = createHistoryLoadingStore();
    const card = (range: ChartTimeframe, history: PriceHistoryEntry[], historyDays: number) => (
      <ProductCard
        {...baseProps}
        viewMode={viewMode}
        chartTimeframe={range}
        product={{ ...makeProduct(), ...product }}
        history={history}
        historyDays={historyDays}
        historyLoadingStore={store}
      />
    );
    return { store, card };
  }

  it("does not call a longer range empty while it loads, or when it did not load", () => {
    const { store, card } = setup({ usd_price: null, price_recorded_at: "2026-05-08T04:00:00" });
    const { container, rerender } = render(card("7D", [], 7));
    expect(screen.getByText(EMPTY)).toBeInTheDocument();

    rerender(card("1Y", [], 7));
    act(() => store.start(1));
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(skeleton(container)).not.toBeNull();
    expect(screen.getByRole("button", { name: /^Loading chart…/ })).toHaveAttribute("aria-disabled", "true");

    act(() => {
      store.fail(1);
      store.finish(1);
    });
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.getByText("Chart did not load")).toBeInTheDocument();

    rerender(card("1Y", pricesFrom([300, 50], [240, 60]), 365));
    expect(container.querySelector("polyline")).not.toBeNull();
  });

  it("draws only the picked range of a longer history", () => {
    const { card } = setup();
    // Up over the year, down since the price a 7D return starts from.
    const year = pricesFrom([300, 50], [100, 90], [8, 120], [7, 119], [3, 112], [0, 110]);
    const { container, rerender } = render(card("1Y", year, 365));
    const line = () => {
      const polyline = container.querySelector("polyline")!;
      return [polyline.getAttribute("points")!.split(" ").length, polyline.getAttribute("stroke")];
    };
    expect(line()).toEqual([6, "#059669"]);
    rerender(card("7D", year, 365));
    expect(line()).toEqual([3, "#e11d48"]);
  });

  it.each([
    ["the last price is from before the range", pricesFrom([12, 90], [9, 91]), EMPTY],
    ["the only price in it follows a long gap", pricesFrom([60, 90], [2, 91]), "Only one price in this range"],
  ])("does not make a line of a range when %s", (_name, history, text) => {
    const { card } = setup();
    const { container, rerender } = render(card("1Y", history, 365));
    expect(container.querySelector("polyline")).not.toBeNull();
    rerender(card("7D", history, 365));
    expect(container.querySelector("polyline")).toBeNull();
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("says that a shorter range is empty, and leaves an open chart open", () => {
    const { card } = setup({ usd_price: null, price_recorded_at: "2026-05-08T04:00:00" });
    const old = pricesFrom([300, 50], [240, 60]);
    const { container, rerender } = render(card("1Y", old, 365));
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ }));
    rerender(card("7D", old, 365));
    expect(container.querySelector("polyline")).toBeNull();
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(screen.getByTestId("full-chart")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Hide chart: Test Set 1 Booster Box$/ }));
    expect(screen.queryByTestId("full-chart")).toBeNull();
    expect(screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ })).toHaveClass("invisible");
  });

  it("does not show the shorter chart as the longer one, neither at first nor on a retry", () => {
    const { store, card } = setup();
    const { rerender } = render(card("3M", HISTORY, 90));
    fireEvent.click(screen.getByRole("button", { name: /^Show full chart: Test Set 1 Booster Box$/ }));
    expect(screen.getByTestId("full-chart").closest(".invisible")).toBeNull();

    const expectPending = () => {
      expect(screen.getByRole("button", { name: /^Loading chart…/ })).toHaveAttribute("aria-disabled", "true");
      // Still there, unseen, so that the card keeps its height.
      expect(screen.getByTestId("full-chart").closest(".invisible")).not.toBeNull();
      expect(screen.getByTestId("full-chart")).toHaveTextContent("3M");
    };
    // Also before the request has started.
    rerender(card("1Y", HISTORY, 90));
    expectPending();
    act(() => store.start(1));
    expectPending();

    act(() => {
      store.fail(1);
      store.finish(1);
    });
    fireEvent.click(screen.getByRole("button", { name: /^Load chart again: Test Set 1 Booster Box$/ }));
    act(() => store.start(1));
    expectPending();

    act(() => store.finish(1));
    rerender(card("1Y", HISTORY, 365));
    expect(screen.getByRole("button", { name: /^Hide chart: Test Set 1 Booster Box$/ })).toBeEnabled();
    expect(screen.getByTestId("full-chart").closest(".invisible")).toBeNull();
    expect(screen.getByTestId("full-chart")).toHaveTextContent("1Y");
  });

  it("is not loading when only a range that is no longer picked is on its way", () => {
    const { store, card } = setup({ usd_price: null, price_recorded_at: "2026-05-08T04:00:00" });
    render(card("7D", [], 7));
    act(() => store.start(1));
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Loading chart…: Test Set 1 Booster Box$/ })).toBeNull();
  });
});

it("shows a load on the affected card only", () => {
  const store = createHistoryLoadingStore();
  render(
    <>
      {[1, 2].map((id) => (
        <ProductCard
          key={id}
          {...baseProps}
          viewMode="flat"
          product={makeProduct(id)}
          historyLoadingStore={store}
        />
      ))}
    </>
  );
  act(() => store.start(1));

  const [first, second] = screen.getAllByRole("button");
  expect(first).toHaveTextContent("Loading chart…");
  expect(second).toHaveTextContent("Show full chart");
  expect(second).toHaveClass("invisible");
});

it("loads near the viewport only, with one observer for the card's lifetime", () => {
  const product = makeProduct();
  const { rerender } = render(<ProductCard {...baseProps} viewMode="flat" product={product} />);
  expect(onLoadChart).not.toHaveBeenCalled();

  setNearViewport(true);
  expect(onLoadChart.mock.calls).toEqual([[1, "3M"]]);

  rerender(<ProductCard {...baseProps} viewMode="flat" product={product} chartTimeframe="1Y" />);
  expect(onLoadChart.mock.calls).toEqual([[1, "3M"], [1, "1Y"]]);

  // Scrolled away: a timeframe change waits until the card comes back.
  setNearViewport(false);
  rerender(<ProductCard {...baseProps} viewMode="flat" product={product} chartTimeframe="6M" />);
  expect(onLoadChart).toHaveBeenCalledTimes(2);

  setNearViewport(true);
  expect(onLoadChart).toHaveBeenLastCalledWith(1, "6M");
  expect(onLoadChart).toHaveBeenCalledTimes(3);
  expect(observers).toHaveLength(1);
});
