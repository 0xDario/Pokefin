import { render } from "@testing-library/react";
import MiniSparkline, { buildSparklinePath } from "../MiniSparkline";
import type { PriceHistoryEntry } from "../../ProductPrices/types";

// If MiniSparkline (or anything it imports) ever loads the chart bundle
// again, this factory runs and the test file fails.
jest.mock("../../charts/ChartBundle", () => {
  throw new Error("MiniSparkline must not load Recharts");
});

function daily(prices: number[]): PriceHistoryEntry[] {
  return prices.map((usd_price, index) => ({
    usd_price,
    recorded_at: `2026-09-${String(index + 1).padStart(2, "0")}T04:00:00`,
  }));
}

function parsePoints(points: string): Array<[number, number]> {
  return points.split(" ").map((pair) => pair.split(",").map(Number) as [number, number]);
}

describe("buildSparklinePath", () => {
  it("needs two distinct days", () => {
    expect(buildSparklinePath(undefined, 7)).toBeNull();
    expect(buildSparklinePath([], 7)).toBeNull();
    expect(buildSparklinePath(daily([10]), 7)).toBeNull();
    expect(
      buildSparklinePath(
        [
          { usd_price: 10, recorded_at: "2026-09-01T01:00:00" },
          { usd_price: 12, recorded_at: "2026-09-01T20:00:00" },
        ],
        7
      )
    ).toBeNull();
  });

  it("scales a rising series into the 96x40 box, with room for the stroke at every edge", () => {
    const path = buildSparklinePath(daily([10, 15, 20]), 7)!;
    expect(path.isUp).toBe(true);
    const points = parsePoints(path.points);
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual([2, 38]);
    expect(points[2]).toEqual([94, 2]);
  });

  it("is the same for any currency scale", () => {
    const usd = buildSparklinePath(daily([10, 12, 9]), 7);
    const cad = buildSparklinePath(daily([13.6, 16.32, 12.24]), 7);
    expect(cad).toEqual(usd);
  });

  it("marks a falling series as down", () => {
    expect(buildSparklinePath(daily([20, 15, 10]), 7)!.isUp).toBe(false);
  });

  it("draws a flat series through the middle", () => {
    const points = parsePoints(buildSparklinePath(daily([10, 10, 10]), 7)!.points);
    expect(points.map(([, y]) => y)).toEqual([20, 20, 20]);
  });

  it("keeps the newest days, whatever order they arrive in", () => {
    // Days 4 to 10 rise from 1; days 1 to 3 would stretch the scale if kept.
    const history = daily([900, 900, 900, 1, 2, 3, 4, 5, 6, 7]);
    const path = buildSparklinePath(history, 7)!;
    const points = parsePoints(path.points);
    expect(points).toHaveLength(7);
    expect(points[0]).toEqual([2, 38]);
    expect(points[6]).toEqual([94, 2]);
    expect(buildSparklinePath([...history].reverse(), 7)).toEqual(path);
  });

  it("uses the first row of a day and skips unusable rows", () => {
    const clean = daily([10, 15, 20]);
    const noisy: PriceHistoryEntry[] = [
      clean[0],
      { usd_price: 999, recorded_at: "2026-09-01T20:00:00" },
      clean[1],
      { usd_price: Number.NaN, recorded_at: "2026-09-02T20:00:00" },
      { usd_price: 5, recorded_at: "not a date" },
      clean[2],
    ];
    expect(buildSparklinePath(noisy, 7)).toEqual(buildSparklinePath(clean, 7));
  });
});

describe("<MiniSparkline>", () => {
  it("draws a gain-coloured polyline", () => {
    const { container } = render(<MiniSparkline history={daily([10, 15])} />);
    const line = container.querySelector("polyline");
    expect(line).not.toBeNull();
    expect(line!.getAttribute("stroke")).toBe("#059669");
  });

  it("draws a loss-coloured polyline", () => {
    const { container } = render(<MiniSparkline history={daily([15, 10])} />);
    expect(container.querySelector("polyline")!.getAttribute("stroke")).toBe("#e11d48");
  });

  it("shows the skeleton without history", () => {
    const { container } = render(<MiniSparkline />);
    expect(container.querySelector("polyline")).toBeNull();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
  });
});
