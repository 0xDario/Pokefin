/**
 * PriceChart after WP18 (F073, F005): the currency toggle must not re-read the
 * history, the figures above the chart must not change with the currency (they
 * are percentages), and a CSS height class must replace the
 * JS height so phones do not render twice.
 */
type AxisProps = { domain: [number, number]; ticks: number[]; tickFormatter: (tick: number) => string; width: number };

jest.mock("recharts", () => {
  const Empty = () => null;
  const Container = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="responsive-container">{children}</div>
  );
  return {
    ResponsiveContainer: Container,
    ComposedChart: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    Area: Empty,
    Bar: Empty,
    Line: Empty,
    XAxis: Empty,
    YAxis: ({ domain, ticks, tickFormatter, width }: AxisProps) => (
      <ol data-testid="price-axis" data-width={width} data-domain={domain.join()} data-ticks={ticks.join()}>
        {ticks.map((tick) => (
          <li key={tick}>{tickFormatter(tick)}</li>
        ))}
      </ol>
    ),
    Tooltip: Empty,
    CartesianGrid: Empty,
    ReferenceLine: Empty,
  };
});

jest.mock("../../lib/marketMath", () => {
  const actual = jest.requireActual("../../lib/marketMath");
  return { ...actual, toDailyPoints: jest.fn(actual.toDailyPoints) };
});

import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import PriceChart from "../PriceChart";
import CurrencySelector from "../ProductPrices/controls/CurrencySelector";
import { toDailyPoints } from "../../lib/marketMath";
import { currencyWrapper } from "../../lib/testing/currency";

function isoDaysAgo(days: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days));
  return `${d.toISOString().split("T")[0]}T09:00:00`;
}

// 40 days: 100 at the start of the 1M range, 120 for a while, then 90.
// Return 100 -> 90 = -10%, max drawdown 120 -> 90 = 25%, in any zone.
const DATA = [
  { usd_price: 150, recorded_at: isoDaysAgo(40) },
  { usd_price: 100, recorded_at: isoDaysAgo(30) },
  { usd_price: 120, recorded_at: isoDaysAgo(10) },
  { usd_price: 90, recorded_at: isoDaysAgo(2) },
];

describe("PriceChart memoisation and chips", () => {
  beforeEach(() => {
    (toDailyPoints as jest.Mock).mockClear();
  });

  it("shows the return and the drawdown of the range", () => {
    render(<PriceChart data={DATA} range="1M" />);
    expect(screen.getByText("1M return: -10.00%")).toBeInTheDocument();
    expect(screen.getByText("Max DD 1M: -25.00%")).toBeInTheDocument();
  });

  it("does not read the history again or change the figures on a currency toggle", () => {
    render(
      <>
        <PriceChart data={DATA} range="1M" />
        <CurrencySelector />
      </>,
      { wrapper: currencyWrapper("USD", 1.5) }
    );
    const readsAfterMount = (toDailyPoints as jest.Mock).mock.calls.length;
    expect(readsAfterMount).toBeGreaterThan(0);

    const tick = () => screen.getByTestId("price-axis").firstChild!.textContent;
    expect(tick()).toMatch(/^US\$/);
    fireEvent.click(screen.getByRole("button", { name: /CAD/ }));
    expect(tick()).toMatch(/^C\$/);

    expect((toDailyPoints as jest.Mock).mock.calls.length).toBe(readsAfterMount);
    expect(screen.getByText("1M return: -10.00%")).toBeInTheDocument();
    expect(screen.getByText("Max DD 1M: -25.00%")).toBeInTheDocument();
  });

  it("uses the height class instead of an inline height when given", () => {
    render(
      <PriceChart
        data={[{ usd_price: 449.95, recorded_at: isoDaysAgo(95) }]}
        range="7D"
        heightClassName="h-[150px] md:h-[200px]"
      />
    );
    const box = screen.getByText("No prices recorded in this period");
    expect(box).toHaveClass("h-[150px]");
    expect(box.style.height).toBe("");
  });

  it("sizes only the plot wrapper, so the chip row does not eat the plot height", () => {
    render(<PriceChart data={DATA} range="1M" heightClassName="h-[150px] md:h-[200px]" />);
    const wrapper = screen.getByTestId("responsive-container").parentElement!;
    expect(wrapper).toHaveClass("h-[150px]");
    expect(wrapper.style.height).toBe("");
    expect(wrapper).not.toContainElement(screen.getByText("1M return: -10.00%"));
  });
});

describe("PriceChart price axis", () => {
  const axis = () => screen.getByTestId("price-axis");
  const labels = () => Array.from(axis().children, (tick) => tick.textContent);
  function renderPrices(prices: number[], currency: "USD" | "CAD" = "USD") {
    const data = prices.map((usd_price, i) => ({ usd_price, recorded_at: isoDaysAgo(prices.length - 1 - i) }));
    return render(<PriceChart data={data} range="7D" />, { wrapper: currencyWrapper(currency, 1.38) });
  }

  it.each([
    ["a pack that barely moves", [5.9, 5.95, 5.93]],
    ["a one-cent move", [8.17, 8.17, 8.18]],
    ["a flat price", [8.17, 8.17, 8.17]],
    ["a cheap product", [0.05, 0.06, 0.05]],
    ["a narrow range on a dearer product", [33.1, 34.2, 33.6]],
    ["a narrow range above a thousand", [1234.5, 1236.1, 1235]],
    ["a wide range", [449.95, 520, 610]],
    ["steps between one and five dollars", [4.2, 6.7, 5.1]],
    ["a sealed case", [28_400, 31_950, 30_100]],
  ])("puts true labels on round, even steps for %s", (_name, prices) => {
    for (const [currency, rate] of [["USD", 1], ["CAD", 1.38]] as const) {
      const { unmount } = renderPrices(prices, currency);
      const ticks = axis().dataset.ticks!.split(",").map(Number);
      expect(ticks.length).toBeGreaterThanOrEqual(4);
      expect(ticks.length).toBeLessThanOrEqual(8);
      // Each label says exactly where its line is.
      expect(labels().map((label) => Number(label!.replace(/[^\d.]/g, "")))).toEqual(ticks);
      const steps = ticks.slice(1).map((tick, i) => Math.round((tick - ticks[i]) * 100));
      expect(new Set(steps).size).toBe(1);
      expect(String(steps[0])).toMatch(/^(1|2|25|5)0*$/);
      expect(ticks[0] * 100 % steps[0]).toBeCloseTo(0);
      // And no price is outside.
      const [low, high] = axis().dataset.domain!.split(",").map(Number);
      expect(low).toBeLessThanOrEqual(Math.min(...prices) * rate);
      expect(high).toBeGreaterThanOrEqual(Math.max(...prices) * rate);
      unmount();
    }
  });

  it("gives a pack between C$5.79 and C$9.30 lines a dollar apart", () => {
    renderPrices([5.79, 9.3, 9.16]);
    expect(labels()).toEqual(["US$6", "US$7", "US$8", "US$9"]);
  });

  it("shows cents only when the steps need them", () => {
    const { unmount } = renderPrices([449.95, 520, 610]);
    expect(labels().every((label) => /^US\$\d+$/.test(label!))).toBe(true);
    expect(axis()).toHaveAttribute("data-width", "56");
    unmount();
    renderPrices([5.9, 5.95, 5.93]);
    expect(labels().every((label) => /^US\$\d+\.\d\d$/.test(label!))).toBe(true);
    expect(axis()).toHaveAttribute("data-width", "56");
  });

  it("makes room for a long label", () => {
    renderPrices([1234.5, 1236.1, 1235], "CAD");
    expect(labels()[0]).toMatch(/^C\$1,\d{3}\.\d\d$/);
    expect(Number(axis().dataset.width)).toBeGreaterThan(64);
  });
});
