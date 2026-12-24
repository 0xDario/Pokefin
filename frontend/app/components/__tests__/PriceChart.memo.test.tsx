/**
 * PriceChart after WP18 (F073, F005): the currency toggle must not re-parse
 * the history, the investor chips must not change with the currency (they are
 * percentages of the charted series), and a CSS height class must replace the
 * JS height so phones do not render twice.
 */
jest.mock("recharts", () => {
  const Empty = () => null;
  const Container = ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="responsive-container">{children}</div>
  );
  return {
    ResponsiveContainer: Container,
    ComposedChart: Empty,
    Area: Empty,
    Bar: Empty,
    Line: Empty,
    XAxis: Empty,
    YAxis: Empty,
    Tooltip: Empty,
    CartesianGrid: Empty,
    ReferenceLine: Empty,
  };
});

jest.mock("../../lib/format", () => {
  const actual = jest.requireActual("../../lib/format");
  return { ...actual, parseRecordedAt: jest.fn(actual.parseRecordedAt) };
});

import React from "react";
import { render, screen } from "@testing-library/react";
import PriceChart from "../PriceChart";
import { parseRecordedAt } from "../../lib/format";

function isoDaysAgo(days: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days));
  return `${d.toISOString().split("T")[0]}T09:00:00`;
}

// 1M window, no downsampling: 100 for ~10 days, 120 for ~8, then 90.
// ROI 100 -> 90 = -10%, max drawdown 120 -> 90 = 25%, in any zone.
const DATA = [
  { usd_price: 100, recorded_at: isoDaysAgo(20) },
  { usd_price: 120, recorded_at: isoDaysAgo(10) },
  { usd_price: 90, recorded_at: isoDaysAgo(2) },
];

describe("PriceChart memoisation and chips", () => {
  beforeEach(() => {
    (parseRecordedAt as jest.Mock).mockClear();
  });

  it("shows range ROI and drawdown of the charted series", () => {
    render(<PriceChart data={DATA} range="1M" />);
    expect(screen.getByText("ROI: -10.00%")).toBeInTheDocument();
    expect(screen.getByText("Max DD: -25.00%")).toBeInTheDocument();
  });

  it("does not re-parse the history or change the chips on a currency toggle", () => {
    const { rerender } = render(<PriceChart data={DATA} range="1M" currency="USD" />);
    const parsesAfterMount = (parseRecordedAt as jest.Mock).mock.calls.length;
    expect(parsesAfterMount).toBeGreaterThan(0);

    rerender(<PriceChart data={DATA} range="1M" currency="CAD" exchangeRate={1.5} />);

    expect((parseRecordedAt as jest.Mock).mock.calls.length).toBe(parsesAfterMount);
    expect(screen.getByText("ROI: -10.00%")).toBeInTheDocument();
    expect(screen.getByText("Max DD: -25.00%")).toBeInTheDocument();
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
    expect(wrapper).not.toContainElement(screen.getByText("ROI: -10.00%"));
  });
});
