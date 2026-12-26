import {
  conversionHint,
  paidPrice,
  purchasePriceIn,
  rateForDay,
  toMoneyView,
  valueOnDay,
  type DailyRates,
} from "../purchaseCurrency";

// Jan 17 and 18, 2026 are a weekend.
const dailyRates: DailyRates = [["2025-07-04", 1.36], ["2026-01-15", 1.3888], ["2026-01-16", 1.39], ["2026-01-19", 1.38]];
const latestRate = { rate: 1.4377, date: "2026-12-23" };
const known = { latestRate, dailyRates };

describe("rateForDay", () => {
  it.each([
    ["the day itself", "2026-01-15", "2026-01-15", 1.3888, "day"],
    ["a weekend: the last business day", "2026-01-18", "2026-01-16", 1.39, "day"],
    ["the first day we know", "2025-07-04", "2025-07-04", 1.36, "day"],
    ["before the first one", "2024-01-01", "2025-07-04", 1.36, "earliest"],
    ["after the last one", "2026-12-22", "2026-01-19", 1.38, "day"],
    ["today: the rate current prices use", "2026-12-24", "2026-12-23", 1.4377, "day"],
  ])("%s", (_label, day, date, rate, basis) => {
    expect(rateForDay(day, known)).toEqual({ date, rate, basis });
  });

  it("uses a newer daily rate for a past day when the tab's own rate is old, but not for today", () => {
    jest.useFakeTimers({ now: new Date("2026-12-23T15:00:00Z") });
    const old = { latestRate: { rate: 1.35, date: "2026-12-21" }, dailyRates: [["2026-12-21", 1.35], ["2026-12-22", 1.4]] as const };
    expect(rateForDay("2026-12-22", old)).toEqual({ rate: 1.4, date: "2026-12-22", basis: "day" });
    expect(rateForDay("2026-12-23", old)).toEqual({ rate: 1.35, date: "2026-12-21", basis: "day" });
    jest.useRealTimers();
  });

  it("falls back to the latest rate and says so, or knows none", () => {
    expect(rateForDay("2026-01-15", { latestRate, dailyRates: [] })).toEqual({ ...latestRate, basis: "latest" });
    expect(rateForDay("2026-01-15", { latestRate: null, dailyRates: [] })).toBeNull();
  });
});

describe("a purchase price", () => {
  const usd = { purchase_price_usd: 300, purchase_date: "2026-01-15" }; // as before migration 0051
  const cad = { ...usd, purchase_price_usd: 93.59879, purchase_currency: "CAD", purchase_price_native: 129.99 } as const;
  const cadView = toMoneyView({ currency: "CAD", exchangeRate: 1.4377, exchangeRateDate: "2026-12-23" }, dailyRates);
  const usdView = toMoneyView({ currency: "USD", exchangeRate: 1.4377, exchangeRateDate: "2026-12-23" }, dailyRates);

  it("is the exact amount in the currency it was paid in", () => {
    expect(purchasePriceIn(cad, cadView)).toEqual({ amount: 129.99, convertedAt: null });
    expect(purchasePriceIn(usd, usdView)).toEqual({ amount: 300, convertedAt: null });
    expect(paidPrice(cad)).toEqual({ amount: 129.99, currency: "CAD" });
    expect(paidPrice(usd)).toEqual({ amount: 300, currency: "USD" });
  });

  it("is converted at the rate of the purchase date in the other one", () => {
    const { amount, convertedAt } = purchasePriceIn(usd, cadView);
    expect(amount).toBe(416.64);
    expect(convertedAt?.date).toBe("2026-01-15");
    expect(purchasePriceIn(cad, usdView).amount).toBe(93.6); // the amount that is printed
  });

  it("is in USD while there is no exchange rate, whatever the visitor chose", () => {
    const view = toMoneyView({ currency: "CAD", exchangeRate: null, exchangeRateDate: null }, []);
    expect(view.currency).toBe("USD");
    expect(purchasePriceIn(cad, view)).toEqual({ amount: 93.6, convertedAt: null });
  });

  it("does not claim that a stored conversion used today's rate", () => {
    expect(purchasePriceIn(cad, { ...usdView, dailyRates: [] })).toEqual({ amount: 93.6, convertedAt: null });
  });

  it("uses the rate of the purchase day also when that was published after the purchase was saved", () => {
    // Saved on Jan 19 in the morning, at the rate of Jan 16.
    const early = { ...cad, purchase_price_usd: 503.597122, purchase_price_native: 700, purchase_date: "2026-01-19" };
    expect(purchasePriceIn(early, usdView)).toMatchObject({ amount: 507.25, convertedAt: { date: "2026-01-19", rate: 1.38 } });
  });

  it("converts a day of the chart at the rate of that day", () => {
    expect(valueOnDay(100, "2026-01-18", cadView)).toBeCloseTo(139, 5);
    expect(valueOnDay(100, "2026-12-24", cadView)).toBeCloseTo(143.77, 5);
    expect(valueOnDay(null, "2026-01-18", cadView)).toBeNull();
    expect(valueOnDay(100, "2026-01-18", usdView)).toBe(100);
  });
});

it("explains a conversion", () => {
  expect(conversionHint(129.99, "CAD", "2026-01-15", known)).toBe("About US$93.60 at the Jan 15, 2026 rate.");
  expect(conversionHint(100, "USD", "2020-05-01", known)).toBe("About C$136.00 at the Jul 4, 2025 rate, the earliest we have.");
  expect(conversionHint(100, "USD", "2026-01-15", { latestRate, dailyRates: [] })).toBe("About C$143.77 at today's rate.");
  expect(conversionHint(100, "USD", "2026-01-15", { latestRate: null, dailyRates: [] })).toBeNull();
});
