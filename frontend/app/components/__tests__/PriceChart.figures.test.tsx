/**
 * The figures and the marker of PriceChart agree with the rest of the page:
 * one return per product and range, a drawdown from the daily prices, the UTC
 * calendar, and a label that says so when the period is another one.
 */
type Point = {
  day: string; name: string; price: number | null; trend: number | null; carriedFrom?: string; recordedAt?: string;
  hasDot: boolean; volume?: number; volumeUnfinished?: string;
};
import React from "react";

let drawn: Point[] = [];
let axisLabels: string[] = [];
let priceTicks: number[] = [];
let priceScale: { domain: number[]; allowDataOverflow?: boolean };
let markers: string[] = [];
let markerAnchor: string | undefined;
let chartWidth = 1000;

jest.mock("recharts", () => {
  const Empty = () => null;
  return {
    ResponsiveContainer: ({ children, onResize }: { children?: React.ReactNode; onResize: (width: number) => void }) => {
      React.useEffect(() => onResize(chartWidth));
      return <>{children}</>;
    },
    ComposedChart: ({ children, data }: { children?: React.ReactNode; data: Point[] }) => {
      drawn = data;
      return <>{children}</>;
    },
    ReferenceLine: ({ x, label }: { x: string; label: { textAnchor: string } }) => {
      markers.push(x);
      markerAnchor = label.textAnchor;
      return null;
    },
    XAxis: ({ tickFormatter }: { tickFormatter: (day: string) => string }) => {
      axisLabels = drawn.map(({ day }) => tickFormatter(day));
      return null;
    },
    YAxis: ({ yAxisId, ticks, domain, allowDataOverflow }: { yAxisId?: string; ticks: number[] } & typeof priceScale) => {
      if (!yAxisId) [priceTicks, priceScale] = [ticks, { domain, allowDataOverflow }];
      return null;
    },
    Area: Empty, Bar: Empty, Line: Empty, Tooltip: Empty, CartesianGrid: Empty,
  };
});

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
  chartWidth = 1000;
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

it("tells the two ends of a year apart, also where the full date has no room", () => {
  const { rerender } = render(<PriceChart data={HISTORY} range="1Y" />);
  expect([axisLabels[0], axisLabels.at(-1)]).toEqual(["Dec 24, 2025", "Dec 23, 2026"]);
  chartWidth = 330;
  rerender(<PriceChart data={[...HISTORY]} range="1Y" />);
  expect([axisLabels[0], axisLabels.at(-1)]).toEqual(["Dec 2025", "Dec 2026"]);
  rerender(<PriceChart data={HISTORY} range="6M" />);
  expect(axisLabels.at(-1)).toBe("Dec 23");
});

it.each(RANGES)("ends the name of a release two days ago at its line, inside the chart, on %s", (range) => {
  render(<PriceChart data={HISTORY} range={range} releaseDate={day(range === "7D" ? 1 : 2)} />);
  expect(markerAnchor).toBe("end");
});

it("centres the name of an earlier release on its line", () => {
  render(<PriceChart data={HISTORY} range="1M" releaseDate={day(15)} />);
  expect(markerAnchor).toBe("middle");
});

describe("in the evening, when it is tomorrow in UTC", () => {
  // Jest runs in Toronto: 8:30 pm on Saturday, December 26.
  const EVENING = new Date("2026-12-27T01:30:00Z");
  const EARLIER = ["20", "21", "22", "23", "24", "25"].map((date, i) => ({
    usd_price: 8 + i / 10, recorded_at: `2026-12-${date}T20:31:00`,
  }));
  beforeEach(() => jest.setSystemTime(EVENING));

  it("ends the line at the newest price and the axis at the visitor's today", () => {
    render(<PriceChart data={EARLIER} range="7D" />);
    expect(drawn.slice(-2)).toMatchObject([
      { day: "2026-12-25", price: 8.5, hasDot: true },
      { day: "2026-12-26", price: null, hasDot: false },
    ]);
    expect(axisLabels.at(-1)).toBe("Dec 26");
    expect(screen.queryByText("No recent prices")).toBeNull();
    expect(screen.getByText(/ to US\$8\.50 on Dec 25, 2026\./)).toBeInTheDocument();
  });

  it("keeps a price of this evening, under the visitor's day", () => {
    const data = [
      ...EARLIER,
      { usd_price: 9, recorded_at: "2026-12-26T09:00:00" },
      { usd_price: 9.5, recorded_at: "2026-12-27T00:12:00" },
    ];
    render(<PriceChart data={data} range="7D" />);
    expect(drawn.slice(-2)).toMatchObject([
      { name: "2026-12-26", price: 9 },
      { name: "2026-12-26", price: 9.5, recordedAt: "2026-12-27T00:12:00" },
    ]);
    // Two prices of one day, and the axis names it once.
    expect(axisLabels.slice(-3)).toEqual(["Dec 25", "", "Dec 26"]);
    expect(screen.getByText(/ to US\$9\.50 on Dec 26, 2026\./)).toBeInTheDocument();
  });

  it.each(RANGES)("still shows what was sold since midnight UTC without a price, on %s", (range) => {
    render(<PriceChart data={EARLIER} range={range} salesHistory={[daily("2026-12-26", 7), daily("2026-12-27", 2)]} />);
    expect(drawn.reduce((sum, { volume = 0 }) => sum + volume, 0)).toBe(9);
    expect(drawn.every(({ name }) => name <= "2026-12-26")).toBe(true);
    // On the longer ranges a day is not drawn at its real width.
    expect(axisLabels.at(-1)).toBe({ "7D": "Dec 26", "1M": "Dec 26", "3M": "Dec 25", "6M": "Dec 25", "1Y": "Dec 25, 2026" }[range]);
  });
});

it.each([["1M", 1], ["3M", 1], ["6M", 2], ["1Y", 6]] as const)(
  "leaves no gap at the end of %s that is wider than the days without a price",
  (range, daysAgo) => {
    const { unmount } = render(<PriceChart data={HISTORY.slice(0, -daysAgo)} range={range} />);
    expect(drawn.at(-1)!.day).toBe(range === "1M" ? day(0) : day(daysAgo));
    unmount();
    // Longer ago than the points are apart, it shows.
    render(<PriceChart data={HISTORY.slice(0, -8)} range={range} />);
    expect(drawn.at(-1)).toMatchObject({ day: day(0), price: null });
  }
);

it("marks a day between two prices as carried and gives it no dot", () => {
  render(
    <PriceChart
      data={[8, 4, 1].map((daysAgo) => ({ usd_price: daysAgo, recorded_at: `${day(daysAgo)}T04:00:00` }))}
      range="7D"
    />
  );
  expect(drawn.map(({ price, carriedFrom, hasDot }) => [price, carriedFrom, hasDot])).toEqual([
    [8, day(8), false], [8, day(8), false], [8, day(8), false],
    [4, undefined, true], [4, day(4), false], [4, day(4), false],
    [1, undefined, true], [null, undefined, false],
  ]);
});

it.each(["3M", "1Y"] as const)("draws the newest price on %s, also when no regular point falls on its day", (range) => {
  for (const daysAgo of [1, 2, 3, 4, 5, 6]) {
    const { unmount } = render(<PriceChart data={HISTORY.slice(0, -daysAgo)} range={range} />);
    expect(drawn.filter(({ price }) => price !== null).at(-1)).toMatchObject({ day: day(daysAgo), price: HISTORY[549 - daysAgo].usd_price });
    unmount();
  }
});

it("shows a price as a dot where the line has nothing to join it to", () => {
  render(<PriceChart data={[70, 5].map((daysAgo) => ({ usd_price: 10, recorded_at: `${day(daysAgo)}T04:00:00` }))} range="1M" />);
  expect(drawn.filter(({ hasDot }) => hasDot).map((point) => point.day)).toEqual([day(5)]);
  render(<PriceChart data={HISTORY} range="1M" />);
  expect(drawn.some(({ hasDot }) => hasDot)).toBe(false);
});

const daily = (bucket_date: string, quantity_sold: number) => ({
  ...weeklySales(1, 0)[0], granularity: "day" as const, bucket_date, quantity_sold,
});

it.each(["1M", "3M", "6M", "1Y"] as const)("marks only the unfinished bar on %s, wherever it is drawn", (range) => {
  // Thursday morning in Toronto. The bar of the week that began on Monday moves to the next point.
  const sales = Array.from({ length: 30 }, (_, i) => daily(day(29 - i), 10));
  const readThisMorning = [...HISTORY.slice(0, -1), { ...HISTORY[549], recorded_at: `${day(0)}T10:00:00` }];
  render(<PriceChart data={readThisMorning} range={range} salesHistory={sales} />);
  const bars = drawn.filter(({ volume }) => volume !== undefined);
  expect(bars.map(({ volumeUnfinished }) => volumeUnfinished)).toEqual([...bars.slice(1).map(() => undefined), "running"]);
  expect(bars.at(-1)!.volume).toBe(range === "1M" ? 10 : 40);
});

it("names its lines and bars above the plot, and in the text for screen readers", () => {
  const { rerender, container } = render(<PriceChart data={HISTORY} range="3M" salesHistory={weeklySales(13, 5)} />);
  const key = () => container.querySelector('[aria-hidden="true"]')!.textContent;
  expect(key()).toBe("Price20-day averageUnits sold");
  expect(screen.getByText(/The dashed line is the 20-day average\. The bars show the units sold each week\. The last bar: 5 sold so far this week\./)).toHaveClass("sr-only");

  rerender(<PriceChart data={HISTORY} range="1Y" />);
  expect(key()).toBe("Price14-week average");
  expect(screen.getByText(/The dashed line is the 14-week average\.$/)).toHaveClass("sr-only");
});

it.each([["7D", 3], ["1M", 5], ["3M", 20], ["6M", 42], ["1Y", 98]] as const)(
  "averages days on %s, not the points it happens to draw",
  (range, days) => {
    render(<PriceChart data={HISTORY} range={range} releaseDate={day(20)} />);
    const prices = HISTORY.slice(-days).map((row) => row.usd_price);
    expect(drawn.at(-1)!.trend).toBeCloseTo(prices.reduce((sum, price) => sum + price, 0) / days, 6);
  }
);

it.each(["7D", "1M"] as const)("does not call what was read the evening before 'today' on %s", (range) => {
  // 04:00 UTC is 11 pm of December 23 in Toronto. It is the morning of the 24th now.
  render(<PriceChart data={HISTORY} range={range} salesHistory={[daily(day(1), 5), daily(day(0), 0)]} />);
  expect(drawn.at(-1)).toMatchObject({ name: "2026-12-23", volume: 0, volumeUnfinished: "checked" });
  expect(screen.getByText(/The last bar: 0 sold so far when last checked\./)).toHaveClass("sr-only");
});

describe("the average of a product with a short history", () => {
  const key = (container: HTMLElement) => container.querySelector('div[aria-hidden="true"]')!.textContent;

  it.each([["1Y", 50], ["6M", 41], ["3M", 19], ["1M", 4], ["7D", 2]] as const)(
    "does not have the name of more days than there are on %s",
    (range, days) => {
      const { container } = render(<PriceChart data={HISTORY.slice(-days)} range={range} />);
      expect(key(container)).toBe("PriceAverage so far");
      expect(screen.getByText(/The dashed line is the average so far\.$/)).toHaveClass("sr-only");
      // Which is what it is: all prices up to the last one.
      const prices = HISTORY.slice(-days).map((row) => row.usd_price);
      expect(drawn.at(-1)!.trend).toBeCloseTo(prices.reduce((sum, price) => sum + price, 0) / days, 6);
    }
  );

  it.each([["1Y", 98, "14-week"], ["6M", 42, "6-week"], ["3M", 20, "20-day"]] as const)(
    "has its name from the day it averages that many on %s",
    (range, days, name) => {
      const { container } = render(<PriceChart data={HISTORY.slice(-days)} range={range} />);
      expect(key(container)).toBe(`Price${name} average`);
    }
  );
});

it.each([["7D", 3], ["1M", 5], ["3M", 20], ["6M", 42], ["1Y", 98]] as const)(
  "averages the days before the range too at the left end of %s",
  (range, days) => {
    render(<PriceChart data={HISTORY} range={range} />);
    const first = 549 - RETURN_WINDOW_DAYS[range];
    const prices = HISTORY.slice(first - days + 1, first + 1).map((row) => row.usd_price);
    expect(drawn[0].trend).toBeCloseTo(prices.reduce((sum, price) => sum + price, 0) / days, 6);
  }
);

it("makes up no price scale when there are only sales", () => {
  render(<PriceChart data={HISTORY.slice(0, -95)} range="7D" salesHistory={[daily(day(1), 4)]} />);
  expect(priceTicks).toEqual([]);
  expect(screen.getByText("No recent prices")).toBeInTheDocument();
});

describe("the price scale", () => {
  const drawWithPriceBefore = (range: (typeof RANGES)[number], factor: number) => {
    const dayBefore = 550 - RETURN_WINDOW_DAYS[range] - 2;
    const wrong = { ...HISTORY[dayBefore], usd_price: HISTORY[dayBefore].usd_price * factor };
    return render(<PriceChart data={HISTORY.with(dayBefore, wrong)} range={range} />);
  };
  /** Of the height of the plot. */
  const priceLineShare = () => {
    const prices = drawn.map(({ price }) => price!);
    const [min, max] = priceScale.domain;
    return (Math.max(...prices) - Math.min(...prices)) / (max - min);
  };

  it.each(RANGES)("leaves the prices of %s a third of the height, whatever was recorded on the day before", (range) => {
    for (const factor of [0.1, 0.9, 1.1, 3.4, 100]) {
      const { unmount } = drawWithPriceBefore(range, factor);
      expect(priceLineShare()).toBeGreaterThan(0.33);
      unmount();
    }
    // Without this Recharts widens the scale by itself.
    expect(priceScale.allowDataOverflow).toBe(true);
  });

  it.each(["7D", "1M"] as const)("cuts off an average that one wrong price before %s has pulled away", (range) => {
    drawWithPriceBefore(range, 3.4);
    expect(priceLineShare()).toBeCloseTo(1 / 1.2);
    expect(drawn[0].trend).toBeGreaterThan(priceScale.domain[1]);
  });

  it("shows the whole average after a real rise just before the week", () => {
    const week = [249.8, 253.2, 254.4, 255.1, 255.9, 256.4, 255.1, 255.6, 255.6, 255];
    render(<PriceChart data={[...HISTORY.slice(0, 540), ...week.map((usd_price, i) => ({ ...HISTORY[540 + i], usd_price }))]} range="7D" />);
    const averages = drawn.map(({ trend }) => trend!);
    expect(averages[0]).toBeLessThan(254);
    expect(priceScale.domain[0]).toBeLessThan(Math.min(...averages));
  });
});
