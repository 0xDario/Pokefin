import { moneyAxis } from "../moneyAxis";

const labels = (...values: number[]) => {
  const { ticks, format } = moneyAxis(values, "CAD");
  return ticks.map(format);
};

it("gives a portfolio just above $1,000 labels that differ (bug portfolio-10)", () => {
  expect(labels(1062, 1101)).toEqual(["C$1,040", "C$1,060", "C$1,080", "C$1,100", "C$1,120"]);
});

it("shortens thousands and millions when the steps allow it", () => {
  expect(labels(11_000, 13_900)).toEqual(["C$10k", "C$11k", "C$12k", "C$13k", "C$14k", "C$15k"]);
  expect(labels(60_720, 61_200)).toEqual(["C$60.0k", "C$60.5k", "C$61.0k", "C$61.5k", "C$62.0k"]);
  expect(labels(1_200_000, 1_900_000)).toEqual(["C$1.0M", "C$1.2M", "C$1.4M", "C$1.6M", "C$1.8M", "C$2.0M"]);
});

it("never repeats a label and always contains the values", () => {
  for (let max = 1; max < 1e9; max *= 1.7) {
    for (const share of [0, 0.001, 0.03, 0.4, 1]) {
      const min = max * (1 - share);
      const { ticks, domain, format } = moneyAxis([min, max], "USD");
      const texts = ticks.map(format);
      expect(new Set(texts).size).toBe(texts.length);
      expect(ticks.length).toBeGreaterThanOrEqual(3);
      expect(ticks.length).toBeLessThanOrEqual(8);
      expect(domain[0]).toBeLessThanOrEqual(min);
      expect(domain[1]).toBeGreaterThanOrEqual(max);
      expect(domain[0]).toBeGreaterThanOrEqual(0);
    }
  }
});

it("has room around a single value", () => {
  const { domain } = moneyAxis([120, 120], "USD");
  expect(domain[0]).toBeLessThan(120);
  expect(domain[1]).toBeGreaterThan(120);
});
