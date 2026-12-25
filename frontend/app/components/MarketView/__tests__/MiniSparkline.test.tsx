import { render } from "@testing-library/react";
import MiniSparkline, { buildSparklinePath } from "../MiniSparkline";

// If MiniSparkline (or anything it imports) ever loads the chart bundle
// again, this factory runs and the test file fails.
jest.mock("../../charts/ChartBundle", () => {
  throw new Error("MiniSparkline must not load Recharts");
});

function parsePoints(points: string): Array<[number, number]> {
  return points.split(" ").map((pair) => pair.split(",").map(Number) as [number, number]);
}

describe("buildSparklinePath", () => {
  it("needs two prices", () => {
    expect(buildSparklinePath(undefined)).toBeNull();
    expect(buildSparklinePath([])).toBeNull();
    expect(buildSparklinePath([10])).toBeNull();
  });

  it("scales a rising series into the 96x40 box, with room for the stroke at every edge", () => {
    const path = buildSparklinePath([10, 15, 20])!;
    expect(path.isUp).toBe(true);
    const points = parsePoints(path.points);
    expect(points).toHaveLength(3);
    expect(points[0]).toEqual([2, 38]);
    expect(points[2]).toEqual([94, 2]);
  });

  it("is the same for any currency scale", () => {
    const usd = buildSparklinePath([10, 12, 9]);
    const cad = buildSparklinePath([13.6, 16.32, 12.24]);
    expect(cad).toEqual(usd);
  });

  it("marks a falling series as down", () => {
    expect(buildSparklinePath([20, 15, 10])!.isUp).toBe(false);
  });

  it("draws a flat series through the middle", () => {
    const points = parsePoints(buildSparklinePath([10, 10, 10])!.points);
    expect(points.map(([, y]) => y)).toEqual([20, 20, 20]);
  });
});

describe("<MiniSparkline>", () => {
  it("draws a gain-coloured polyline", () => {
    const { container } = render(<MiniSparkline prices={[10, 15]} />);
    const line = container.querySelector("polyline");
    expect(line).not.toBeNull();
    expect(line!.getAttribute("stroke")).toBe("#059669");
  });

  it("draws a loss-coloured polyline", () => {
    const { container } = render(<MiniSparkline prices={[15, 10]} />);
    expect(container.querySelector("polyline")!.getAttribute("stroke")).toBe("#e11d48");
  });

  it("shows the skeleton without prices", () => {
    const { container } = render(<MiniSparkline />);
    expect(container.querySelector("polyline")).toBeNull();
    expect(container.querySelector(".animate-pulse")).not.toBeNull();
  });
});
