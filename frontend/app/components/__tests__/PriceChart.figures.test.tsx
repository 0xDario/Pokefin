/**
 * The figures and the marker of PriceChart agree with the rest of the page:
 * one return per product and range, a drawdown from the daily prices, the UTC
 * calendar, and a label that says so when the period is another one.
 */
type Point = { day: string; price: number | null; trend: number | null; volume?: number };
let drawn: Point[] = [];
let markers: string[] = [];

jest.mock("recharts", () => {
  const Empty = () => null;
  return {
    ResponsiveContainer: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
    ComposedChart: ({ children, data }: { children?: React.ReactNode; data: Point[] }) => {
      drawn = data;
      return <>{children}</>;
    },
    ReferenceLine: ({ x }: { x: string }) => {
      markers.push(x);
      return null;
    },
    Area: Empty, Bar: Empty, Line: Empty, XAxis: Empty, YAxis: Empty, Tooltip: Empty, CartesianGrid: Empty,
  };
});

import React from "react";
import { render, screen } from "@testing-library/react";
import PriceChart from "../PriceChart";
import { getMaxDrawdownPercent, getReturnPercent, RETURN_WINDOW_DAYS } from "../../lib/marketMath";
import { formatSignedPercent } from "../../lib/format";

const NOW = new Date("2026-12-24T12:00:00Z");
const day = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * 86_400_000).toISOString().slice(0, 10);
const RANGES = ["7D", "1M", "3M", "6M", "1Y"] as const;

/** A year and a half of daily prices with a wave, a peak and a fall that few thinned points would hit. */
const HISTORY = Array.from({ length: 550 }, (_, i) => {
  const daysAgo = 549 - i;
  const spike = daysAgo === 38 ? 40 : daysAgo === 33 ? -30 : 0;
  return { usd_price: 100 + 10 * Math.sin(daysAgo / 9) + daysAgo / 50 + spike, recorded_at: `${day(daysAgo)}T04:00:00` };
});

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ["performance"] });
  drawn = [];
  markers = [];
});
afterEach(() => jest.useRealTimers());

const figure = (label: string | RegExp) => {
  const text = screen.getByText(label).textContent!;
  return text.slice(text.lastIndexOf(":") + 2);
};

it.each(RANGES)("shows the return and drawdown of the daily prices on %s", (range) => {
  render(<PriceChart data={HISTORY} range={range} />);
  const days = RETURN_WINDOW_DAYS[range];
  expect(figure(`${range} return: ${formatSignedPercent(getReturnPercent(HISTORY, days, NOW)!)}`)).toBeTruthy();
  expect(figure(new RegExp(`^Max DD ${range}: `))).toBe(formatSignedPercent(-getMaxDrawdownPercent(HISTORY, days, NOW)!));
  expect(screen.queryByText(/CAGR/)).toBeNull();
  // And draws from the price it starts at to today's.
  expect(drawn[0]).toMatchObject({ day: day(days), price: HISTORY[549 - days].usd_price });
  expect(drawn.at(-1)).toMatchObject({ day: day(0), price: HISTORY[549].usd_price });
});

it("never shows a smaller drawdown on a longer range", () => {
  const drawdowns = RANGES.map((range) => {
    const { unmount } = render(<PriceChart data={HISTORY} range={range} />);
    const value = Math.abs(parseFloat(figure(/^Max DD/)));
    unmount();
    return value;
  });
  expect(drawdowns).toEqual([...drawdowns].sort((a, b) => a - b));
});

it("draws the peak and the low behind the drawdown on a thinned range", () => {
  render(<PriceChart data={HISTORY} range="1Y" />);
  expect(drawn.length).toBeLessThan(70);
  expect(drawn.map((point) => point.day)).toEqual(expect.arrayContaining([day(38), day(33)]));
});

it("repeats the figures printed beside it", () => {
  const returns = { "1D": null, "7D": 0.42, "1M": 1, "3M": 2, "6M": 3, "1Y": -0.22 };
  render(<PriceChart data={HISTORY} range="1Y" returns={returns} maxDrawdown1Y={22.27} />);
  expect(figure(/^1Y return/)).toBe("-0.22%");
  expect(figure(/^Max DD 1Y/)).toBe("-22.27%");
});

it("names the period when the product is younger than the range", () => {
  const young = HISTORY.slice(-49);
  render(
    <PriceChart
      data={young}
      range="3M"
      returns={{ "1D": 0, "7D": 1, "1M": 2, "3M": null, "6M": null, "1Y": null }}
    />
  );
  expect(screen.queryByText(/^3M/)).toBeNull();
  expect(figure(/^Return since Nov 6, 2026: /)).toBe(
    formatSignedPercent((young[48].usd_price / young[0].usd_price - 1) * 100)
  );
  expect(figure(/^Max DD since Nov 6, 2026: /)).toMatch(/^-/);
  expect(screen.getByText("Only 48d of data")).toBeInTheDocument();
});

it("shows no change up to now while the price is withheld", () => {
  render(<PriceChart data={HISTORY} range="7D" returns={null} priceWithheld />);
  expect(screen.queryByText(/return/i)).toBeNull();
  expect(screen.getByText(/^Max DD 7D/)).toBeInTheDocument();
});

describe("the release marker", () => {
  it.each(RANGES.flatMap((range) => [0, 1, 2, 3, 4, 5, 6].map((shift) => [range, shift] as const)))(
    "is on %s whatever day the points fall on (%i)",
    (range, shift) => {
      const release = day(Math.min(RETURN_WINDOW_DAYS[range] - 7, 100) + shift);
      render(<PriceChart data={HISTORY} range={range} releaseDate={release} />);
      expect(markers).toContain(release);
      expect(drawn.map((point) => point.day)).toContain(release);
    }
  );

  it("is left out when the release is outside the range", () => {
    render(<PriceChart data={HISTORY} range="1M" releaseDate={day(60)} />);
    expect(markers).toEqual([]);
  });
});

it("puts prices on their UTC day and keeps the newest one", () => {
  // Both fall on December 23 in Toronto. By local day the second was dropped,
  // and the chart ended at 100 below a headline of 120.10.
  render(
    <PriceChart
      data={[
        { usd_price: 90, recorded_at: "2026-12-17T05:30:00" },
        { usd_price: 100, recorded_at: "2026-12-23T05:30:00" },
        { usd_price: 120.1, recorded_at: "2026-12-24T04:00:00" },
      ]}
      range="7D"
    />
  );
  expect(drawn.slice(-2)).toMatchObject([
    { day: "2026-12-23", price: 100 },
    { day: "2026-12-24", price: 120.1 },
  ]);
});

it("starts the trend line again after a gap, without the prices before it", () => {
  // No price for 45 days, then a quarter lower.
  const history = HISTORY.flatMap((row, index) => {
    const daysAgo = 549 - index;
    return daysAgo >= 47 && daysAgo < 92 ? [] : [{ ...row, usd_price: daysAgo < 47 ? 75 : 100 }];
  });
  render(<PriceChart data={history} range="6M" />);
  const after = drawn.filter((point) => point.day >= day(46));
  expect(drawn.some((point) => point.price === null)).toBe(true);
  expect(after.length).toBeGreaterThan(10);
  expect(after.map((point) => point.trend)).toEqual(after.map(() => 75));
});

it("draws no sales bar on a day without a figure", () => {
  const daily = (daysAgo: number, quantity_sold: number | null) => ({
    ...weeklySales(1, 0)[0], granularity: "day" as const, bucket_date: day(daysAgo), quantity_sold,
  });
  render(<PriceChart data={HISTORY} range="1M" salesHistory={[daily(9, 3), daily(8, 0), daily(6, null), daily(5, 2)]} />);
  const sold = (daysAgo: number) => drawn.find((point) => point.day === day(daysAgo))!.volume;
  expect([9, 8, 7, 6, 5, 4].map(sold)).toEqual([3, 0, undefined, undefined, 2, undefined]);
});

/** The same number of units in each week, by Monday: 2026-12-21 and the ones before it. */
const weeklySales = (weeks: number, quantity_sold: number) =>
  Array.from({ length: weeks }, (_, week) => ({
    bucket_date: new Date(Date.UTC(2026, 11, 21 - 7 * week)).toISOString().slice(0, 10),
    granularity: "week" as const,
    quantity_sold,
    transaction_count: null, low_sale_price: null, high_sale_price: null, market_price: null,
  }));

it("keeps every unit sold when it draws fewer points", () => {
  render(<PriceChart data={HISTORY} range="3M" salesHistory={weeklySales(13, 5)} releaseDate={day(45)} />);
  expect(drawn.reduce((sum, point) => sum + (point.volume ?? 0), 0)).toBe(65);
});

it.each((["3M", "6M", "1Y"] as const).flatMap((range) => [0, 1, 2, 3, 4, 5, 6].map((later) => [range, later] as const)))(
  "draws one bar for each week on %s, whatever day today is (%i)",
  (range, later) => {
    jest.setSystemTime(NOW.getTime() + later * 86_400_000);
    render(<PriceChart data={HISTORY} range={range} salesHistory={weeklySales(53, 10)} releaseDate={day(100 - later)} />);
    const bars = drawn.flatMap(({ volume }) => (volume === undefined ? [] : [volume]));
    expect(new Set(bars)).toEqual(new Set([10]));
    expect(bars.length).toBeGreaterThanOrEqual({ "3M": 12, "6M": 25, "1Y": 52 }[range]);
  }
);
