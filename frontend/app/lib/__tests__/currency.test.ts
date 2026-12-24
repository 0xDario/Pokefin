import {
  businessDaysBetween,
  convertAmount,
  convertUsd,
  formatUsd,
  isExchangeRateStale,
  toExchangeRateSnapshot,
} from "../currency";
import { formatDateOnly } from "../format";

describe("convertUsd and formatUsd", () => {
  it("converts to CAD with the rate, and leaves USD alone", () => {
    expect(convertUsd(100, "CAD", 1.38)).toBeCloseTo(138);
    expect(convertUsd(100, "USD", 1.38)).toBe(100);
    expect(convertUsd(0, "CAD", 1.38)).toBe(0);
  });

  it("always says which dollar it is", () => {
    expect(formatUsd(170.07, "USD", 1.4377)).toBe("US$170.07");
    expect(formatUsd(170.07, "CAD", 1.4377)).toBe("C$244.51");
    expect(formatUsd(-5, "USD", null, { signed: true })).toBe("-US$5.00");
  });

  it("never invents a rate: CAD without one is unknown", () => {
    expect(convertUsd(100, "CAD", null)).toBeNull();
    expect(formatUsd(100, "CAD", null)).toBe("--");
    expect(formatUsd(100, "USD", null)).toBe("US$100.00");
  });

  it.each([null, undefined, Number.NaN])("prints a missing price (%p) as --", (missing) => {
    expect(formatUsd(missing, "CAD", 1.38)).toBe("--");
    expect(formatUsd(missing, "USD", 1.38)).toBe("--");
  });
});

describe("convertAmount", () => {
  it("converts a typed amount to cents, both ways", () => {
    expect(convertAmount(39.99, "CAD", "USD", 1.4377)).toBe(27.82);
    expect(convertAmount(39.99, "USD", "CAD", 1.4377)).toBe(57.49);
    expect(convertAmount(39.99, "CAD", "CAD", 1.4377)).toBe(39.99);
  });

  it("does not guess without a rate", () => {
    expect(convertAmount(39.99, "CAD", "USD", null)).toBeNull();
    expect(convertAmount(39.99, "USD", "USD", null)).toBe(39.99);
    expect(convertAmount(0, "CAD", "USD", null)).toBe(0);
  });
});

describe("toExchangeRateSnapshot", () => {
  it("needs a positive rate and its date", () => {
    expect(toExchangeRateSnapshot({ usd_to_cad: 1.4, recorded_at: "2026-09-25" })).toEqual({
      rate: 1.4,
      date: "2026-09-25",
    });
    for (const usd_to_cad of [null, 0, -1, "1.4", Number.NaN]) {
      expect(() => toExchangeRateSnapshot({ usd_to_cad, recorded_at: "2026-09-25" })).toThrow();
    }
    expect(() => toExchangeRateSnapshot({ usd_to_cad: 1.4, recorded_at: null })).toThrow();
    expect(() => toExchangeRateSnapshot({ usd_to_cad: 1.4, recorded_at: "soon" })).toThrow();
    expect(() => toExchangeRateSnapshot(null)).toThrow();
  });

  it("keeps the bank's day, which is stored as midnight without a zone", () => {
    // Read as an instant, both are Dec 20 in Toronto.
    for (const recorded_at of ["2026-12-21T00:00:00", "2026-12-21 00:00:00+00"]) {
      const { date } = toExchangeRateSnapshot({ usd_to_cad: 1.4377, recorded_at });
      expect(date).toBe("2026-12-21");
      expect(formatDateOnly(date)).toBe("Dec 21, 2026");
    }
  });
});

describe("rate age", () => {
  it("counts weekdays only", () => {
    // 2026-09-25 is a Friday.
    expect(businessDaysBetween("2026-09-25", "2026-09-28")).toBe(1);
    expect(businessDaysBetween("2026-09-25", "2026-10-02")).toBe(5);
    expect(businessDaysBetween("2026-09-25", "2026-09-25")).toBe(0);
    expect(businessDaysBetween("nonsense", "2026-09-25")).toBe(0);
  });

  it("is stale after more than four business days", () => {
    const at = (day: string) => new Date(`${day}T12:00:00Z`);
    expect(isExchangeRateStale("2026-09-25T04:00:00", at("2026-10-01"))).toBe(false);
    expect(isExchangeRateStale("2026-09-25T04:00:00", at("2026-10-02"))).toBe(true);
    expect(isExchangeRateStale(null, at("2026-10-02"))).toBe(false);
  });
});
