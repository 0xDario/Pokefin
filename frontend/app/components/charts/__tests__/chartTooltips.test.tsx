// The tooltips never render Recharts parts; stub the module so importing the
// chart files does not pull Recharts into jsdom.
jest.mock("recharts", () => ({ Rectangle: ({ fillOpacity }: { fillOpacity: number }) => <i>{fillOpacity}</i> }));

import { render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AllocationTooltip, toAllocation } from "../AllocationChartImpl";
import { describeValues } from "../describeValues";
import { PortfolioTooltip, chartValue, nameDays } from "../PortfolioChartImpl";
import { PriceDot, PriceTooltip, SalesBar } from "../../PriceChart";
import { calculatePortfolioSummary } from "../../../lib/portfolio";
import type { MoneyView } from "../../../lib/purchaseCurrency";
import { utcDateKey } from "../../../lib/validation";
import type { HoldingWithProduct } from "../../Portfolio/types";

describe("AllocationTooltip", () => {
  const payload = [{ payload: { name: "151", value: 1234.5, percentage: 42.25, color: "#000" } }];

  it("renders nothing while nothing is hovered", () => {
    const { container } = render(<AllocationTooltip active={false} payload={payload} currency="CAD" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the slice's name, value and share", () => {
    render(<AllocationTooltip active payload={payload} currency="CAD" />);
    expect(screen.getByText("151")).toBeInTheDocument();
    expect(screen.getByText("C$1,234.50")).toBeInTheDocument();
    expect(screen.getByText("42.3%")).toBeInTheDocument();
  });
});

describe("toAllocation", () => {
  const groups = (count: number) => new Map(Array.from({ length: count }, (_, i) => [`Set ${i}`, (i * 7) % 15 + 1]));

  it("gives the largest sets their own colours, whatever their order", () => {
    // The first and the eleventh set used to get the same blue.
    const ten = [...groups(10).keys()].map((name): [string, number] => [name, 1]);
    const items = toAllocation(new Map([...ten, ["Big", 90]]), "set");
    expect(items[0]).toMatchObject({ name: "Big", percentage: 90 });
    expect(new Set(items.map((item) => item.color)).size).toBe(items.length);
  });

  it("puts the rest in one slice, so that the shares add up", () => {
    const items = toAllocation(groups(14), "set");
    expect(items).toHaveLength(7);
    expect(items.at(-1)!.name).toBe("8 other sets");
    expect(items.reduce((sum, item) => sum + item.percentage, 0)).toBeCloseTo(100);
    expect(toAllocation(groups(7), "type").at(-1)!.name).toBe("1 other type");
    expect(toAllocation(groups(6), "set").at(-1)!.name).toMatch(/^Set/);
  });
});

describe("chartValue", () => {
  const today = utcDateKey();
  const view: MoneyView = {
    currency: "CAD",
    latestRate: { rate: 1.4377, date: today },
    dailyRates: [["2025-07-04", 1.36]],
  };
  const holding = (id: number, quantity: number, usd_price: number | null) =>
    ({ id, product_id: id, quantity, purchase_price_usd: 1, purchase_date: "2026-01-15", products: { usd_price } }) as HoldingWithProduct;
  // Seven at US$60.01 are C$86.28 each and C$603.96 together. The total of US$420.07 is C$603.93.
  const summary = calculatePortfolioSummary([holding(1, 7, 60.01), holding(2, 3, null)], view);
  const point = { date: today, value: 420.07, priced_products: 1, held_products: 2 };

  it("is the Total Value of the page for today", () => {
    expect(summary.total_current_value).toBe(603.96);
    expect(chartValue(point, view, summary)).toBe(603.96);
  });

  it("converts the total of a past day at the rate of that day", () => {
    expect(chartValue({ ...point, date: "2025-07-04" }, view, summary)).toBeCloseTo(571.3, 2);
  });

  it("does not take a Total Value of other products", () => {
    expect(chartValue({ ...point, priced_products: 2 }, view, summary)).toBeCloseTo(603.93, 2);
    expect(chartValue({ ...point, value: null, priced_products: 0 }, view, summary)).toBeNull();
  });
});

describe("nameDays", () => {
  const points = ["2026-12-24", "2026-12-25", "2026-12-26", "2026-12-27"].map((date, i) => ({ date, value: i }));
  const named = (today: string, data = points) => nameDays(data, today).map(({ point, day }) => [day, point.value]);

  it("ends on the visitor's today, with the value of today, while UTC is a day ahead", () => {
    expect(named("2026-12-26")).toEqual([["2026-12-24", 0], ["2026-12-25", 1], ["2026-12-26", 3]]);
    expect(named("2026-12-26", points.slice(-1))).toEqual([["2026-12-26", 3]]);
  });

  it("leaves the days alone during the rest of the day, and east of UTC", () => {
    const all = points.map(({ date, value }) => [date, value]);
    expect(named("2026-12-27")).toEqual(all);
    expect(named("2026-12-28")).toEqual(all);
    expect(named("2026-12-28", [])).toEqual([]);
  });
});

describe("PortfolioTooltip", () => {
  it("names the exchange rate it used", () => {
    const rate = { rate: 1.3888, date: "2026-01-15", basis: "day" };
    render(<PortfolioTooltip active currency="CAD" payload={[{ value: 1500, payload: { rate } }]} />);
    expect(screen.getByText("at the Jan 15, 2026 rate")).toBeInTheDocument();
  });


  it("renders nothing for a day without a value", () => {
    const { container } = render(<PortfolioTooltip active payload={[{ value: null }]} currency="USD" />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the day, the value and how much of the portfolio was priced", () => {
    render(
      <PortfolioTooltip
        active
        label="Sep 25"
        currency="USD"
        payload={[{ value: 1500, payload: { isPartial: true, pricedProducts: 2, heldProducts: 3 } }]}
      />
    );
    expect(screen.getByText("Sep 25")).toBeInTheDocument();
    expect(screen.getByText("US$1,500.00")).toBeInTheDocument();
    expect(screen.getByText(/2 of 3/)).toBeInTheDocument();
  });

  it("is read out from a live region outside the chart, days without a price too", () => {
    const region = document.body.appendChild(document.createElement("p"));
    const day = (value: number | null) => (
      <PortfolioTooltip active label="Sep 25" currency="USD" announceIn={region}
        payload={[{ value, payload: { isPartial: value !== null, pricedProducts: 2, heldProducts: 3 } }]} />
    );
    const { rerender } = render(day(1500));
    expect(region).toHaveTextContent("Sep 25: US$1,500.00, 2 of 3 products priced");
    rerender(day(null));
    expect(region).toHaveTextContent("Sep 25: no price");
    region.remove();
  });

  it("does not mention coverage when every product is priced", () => {
    render(<PortfolioTooltip active currency="USD" payload={[{ value: 1500, payload: { isPartial: false } }]} />);
    expect(screen.queryByText(/products priced/)).not.toBeInTheDocument();
  });
});

it("describes the line in words", () => {
  const days = ["2026-09-01", "2026-09-02", "2026-09-03", "2026-09-04"].map((date) => ({ date, value: 1 }));
  expect(describeValues(days, [null, 20, 10, 15], "CAD")).toBe(
    "From C$20.00 on Sep 2, 2026 to C$15.00 on Sep 4, 2026. Lowest C$10.00 on Sep 3, 2026, highest C$20.00 on Sep 2, 2026. The left and right arrow keys go from day to day."
  );
  expect(describeValues(days, [null, null, null, 15], "CAD")).toBe("C$15.00 on Sep 4, 2026.");
  expect(describeValues(days, [null, null, null, null], "CAD")).toBe("");
});

describe("PriceTooltip", () => {
  const payload = [
    { dataKey: "volume", value: 7 },
    { dataKey: "price", value: 12.5, payload: { volume: 7, volumeIsWeekly: true } },
  ];

  it("shows the price, not the first entry, and the sales", () => {
    render(<PriceTooltip active payload={payload} currency="USD" hasVolume />);
    expect(screen.getByText("US$12.50")).toBeInTheDocument();
    expect(screen.getByText("7 sold (week)")).toBeInTheDocument();
  });

  it("leaves the sales out when the chart has no bars", () => {
    render(<PriceTooltip active payload={payload} currency="USD" hasVolume={false} />);
    expect(screen.getByText("US$12.50")).toBeInTheDocument();
    expect(screen.queryByText(/sold/)).not.toBeInTheDocument();
  });

  it("puts what it shows into a region that is read out, days without a price too", () => {
    const region = document.body.appendChild(document.createElement("p"));
    const tooltip = (entries: typeof payload) => (
      <PriceTooltip active label="2026-09-26" payload={entries} currency="USD" hasVolume announceIn={region} />
    );
    const { rerender } = render(tooltip(payload));
    expect(region).toHaveTextContent("Sep 26, 2026: US$12.50, 7 sold (week)");
    rerender(tooltip([{ dataKey: "price", value: null as unknown as number }]));
    expect(region).toHaveTextContent("Sep 26, 2026: no price");
    region.remove();
  });

  it("renders nothing for a day without a price", () => {
    const { container } = render(
      <PriceTooltip active payload={[{ dataKey: "price", value: null }]} currency="USD" hasVolume />
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe("PriceTooltip on a day that is not like the others", () => {
  const show = (price: number | null, point: object) => {
    const region = document.body.appendChild(document.createElement("p"));
    render(
      <PriceTooltip active label="2026-12-27" payload={[{ dataKey: "price", value: price, payload: point }]}
        currency="CAD" hasVolume announceIn={region} />
    );
    const announced = region.textContent;
    region.remove();
    return announced;
  };

  it("says which day a carried price is from", () => {
    expect(show(8.17, { name: "2026-12-26", carriedFrom: "2026-12-25" })).toBe("Dec 26, 2026: C$8.17, last price, from Dec 25");
    expect(screen.getByText("last price, from Dec 25")).toBeInTheDocument();
  });

  it("names the newest price by the visitor's own clock, not by its UTC day", () => {
    // Jest runs in Toronto.
    expect(show(92.19, { name: "2026-12-26", recordedAt: "2026-12-27T00:12:00" })).toBe(
      "Dec 26, 2026, 7:12 PM EST: C$92.19"
    );
    expect(screen.queryByText(/Dec 27/)).toBeNull();
  });

  it.each([
    [{ volume: 4, volumeUnfinished: "running" }, "4 sold so far today"],
    [{ volume: 1234, volumeIsWeekly: true, volumeUnfinished: "running" }, "1,234 sold so far this week"],
    [{ volume: 0, volumeUnfinished: "checked" }, "0 sold so far when last checked"],
    [{ volume: 26, volumeIsWeekly: true, volumeUnfinished: "checked" }, "26 sold so far when last checked"],
    [{ volume: 4, volumeUnfinished: "past" }, "4 sold in part of that day"],
    [{ volume: 26, volumeIsWeekly: true, volumeUnfinished: "past" }, "26 sold in part of that week"],
  ])("says that a figure is not complete (%#)", (point, text) => {
    expect(show(10, point)).toBe(`Dec 27, 2026: C$10.00, ${text}`);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("still says what was sold on a day without a price", () => {
    expect(show(null, { volume: 3 })).toBe("Dec 27, 2026: no price, 3 sold");
    expect(screen.getByText("No price")).toBeInTheDocument();
    expect(screen.getByText("3 sold")).toBeInTheDocument();
  });
});

it("draws the bar of an unfinished day or week lighter", () => {
  const opacity = (volumeUnfinished?: string) => {
    const bar = { payload: { volumeUnfinished } } as unknown as React.ComponentProps<typeof SalesBar>;
    const { container, unmount } = render(<SalesBar {...bar} />);
    const value = Number(container.textContent);
    unmount();
    return value;
  };
  expect(opacity("running")).toBeLessThan(opacity());
  expect(opacity("past")).toBe(opacity("running"));
  expect(opacity("checked")).toBe(opacity("running"));
});

describe("PriceDot", () => {
  const dots = (hasDot: boolean) =>
    render(
      <svg>
        <PriceDot cx={1} cy={2} payload={{ hasDot }} />
      </svg>
    ).container.querySelectorAll("circle");

  it("draws a dot only where the chart asks for one", () => {
    expect(dots(false)).toHaveLength(0);
    expect(dots(true)).toHaveLength(1);
  });
});
