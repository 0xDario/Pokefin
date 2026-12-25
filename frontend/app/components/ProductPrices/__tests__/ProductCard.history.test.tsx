import { act, fireEvent, render, screen } from "@testing-library/react";
import ProductCard from "../cards/ProductCard";
import { createHistoryLoadingStore } from "../hooks/historyLoadingStore";
import type { PriceHistoryEntry, Product } from "../types";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));
jest.mock("../shared/ProductImage", () => ({ __esModule: true, default: () => null }));
jest.mock("../shared/LazyPriceChart", () => ({
  __esModule: true,
  default: () => <div data-testid="full-chart" />,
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

const HISTORY: PriceHistoryEntry[] = [1, 2, 3].map((day) => ({
  usd_price: 100 + day,
  recorded_at: `2026-09-0${day}T04:00:00`,
}));

const baseProps = {
  chartTimeframe: "3M" as const,
  onLoadChart,
};

describe.each(["flat", "grouped"] as const)("%s card: the full-chart button", (viewMode) => {
  const props = { ...baseProps, viewMode };

  it("keeps its space before there is any history", () => {
    render(<ProductCard {...props} product={makeProduct()} />);
    const button = screen.getByRole("button", { name: "Show full chart" });
    expect(button).toBeDisabled();
    expect(button).toHaveClass("invisible");
  });

  it("says so while the history is loading", () => {
    const store = createHistoryLoadingStore();
    store.start(1);
    render(<ProductCard {...props} product={makeProduct()} historyLoadingStore={store} />);
    const button = screen.getByRole("button", { name: "Loading chart…" });
    expect(button).toBeDisabled();
    expect(button).not.toHaveClass("invisible");
  });

  it("opens and closes the full chart once there is history", () => {
    const { container } = render(
      <ProductCard {...props} product={makeProduct()} history={HISTORY} />
    );
    expect(container.querySelector("polyline")).not.toBeNull();
    const button = screen.getByRole("button", { name: "Show full chart" });
    expect(button).toBeEnabled();
    expect(button).not.toHaveClass("invisible");
    expect(screen.queryByTestId("full-chart")).toBeNull();

    fireEvent.click(button);
    expect(screen.getByTestId("full-chart")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Hide chart" }));
    expect(screen.queryByTestId("full-chart")).toBeNull();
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
    fireEvent.click(screen.getByRole("button", { name: "Load chart again" }));
    expect(onLoadChart.mock.calls).toEqual([[1, "3M"], [7, "3M"]]);

    act(() => store.start(1));
    expect(screen.getByRole("button", { name: "Loading chart…" })).toBeInTheDocument();
    expect(skeleton(container)).not.toBeNull();
  });

  it("does not pass off a shorter range as the one that failed", () => {
    const store = createHistoryLoadingStore();
    render(
      <ProductCard {...baseProps} viewMode={viewMode} product={makeProduct()} history={HISTORY} historyLoadingStore={store} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Show full chart" }));
    act(() => store.fail(1));
    expect(screen.queryByTestId("full-chart")).toBeNull();
    expect(screen.getByRole("button", { name: "Load chart again" })).toBeInTheDocument();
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
