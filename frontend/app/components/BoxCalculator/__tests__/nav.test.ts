import { formatMoney } from "../../../lib/format";
import { calculateNav, packAmounts, packValueBandsText } from "../nav";
import type { NamedPack } from "../types";

const pack = (setId: number, quantity: number, setName = `Set ${setId}`): NamedPack => ({
  id: `p${setId}`, setId, setName, quantity,
});
const identity = (usd: number) => usd;
const priced = (prices: Record<number, number | null>) => (setId: number) => prices[setId] ?? null;

describe("calculateNav", () => {
  it("has no answer without packs or without a retail price", () => {
    expect(calculateNav([], 0, 100, priced({}), identity)).toBeNull();
    expect(calculateNav([pack(1, 1)], 0, 0, priced({ 1: 4 }), identity)).toBeNull();
    expect(calculateNav([pack(1, 1)], 0, -5, priced({ 1: 4 }), identity)).toBeNull();
  });

  it("has no answer when any pack has no price, rather than counting it as free", () => {
    expect(
      calculateNav([pack(1, 1), pack(2, 1)], 0, 100, priced({ 1: 4, 2: null }), identity)
    ).toBeNull();
  });

  it("values a booster box", () => {
    const nav = calculateNav([pack(1, 36)], 10, 120, priced({ 1: 4 }), identity);
    expect(nav).toMatchObject({
      totalPackValue: 144,
      promoValue: 10,
      nav: 154,
      retailPrice: 120,
      premiumDiscount: -34,
      signal: "buy",
      packBreakdown: [{ setName: "Set 1", quantity: 36, perPackPrice: 4, totalValue: 144 }],
    });
    expect(nav!.premiumDiscountPercent).toBe(-22.1);
  });

  it.each([
    // The percentage that is shown decides: 90.01 is shown as 10.0% below.
    [90, -10, "buy"],
    [90.01, -10, "buy"],
    [90.06, -9.9, "hold"],
    [105, 5, "hold"],
    [105.01, 5, "hold"],
    [105.06, 5.1, "avoid"],
  ])("a box worth 100 that sells for %d is at %d%%: %s", (retail, premiumDiscountPercent, signal) => {
    expect(calculateNav([pack(1, 1)], 0, retail, priced({ 1: 100 }), identity)).toMatchObject({
      premiumDiscountPercent,
      signal,
    });
  });

  it("sees no difference when the amounts are the same to the cent", () => {
    // 5 x 8.54 is 42.699999999999996 in floating point.
    expect(calculateNav([pack(1, 5)], 0, 42.7, priced({ 1: 8.54 }), identity)).toMatchObject({
      nav: 42.7,
      premiumDiscount: 0,
      premiumDiscountPercent: 0,
      signal: "hold",
    });
  });

  it("adds up to the cent, from the pack prices as they are printed", () => {
    const nav = calculateNav([pack(1, 3), pack(2, 7)], 1.1, 50, priced({ 1: 2.337, 2: 3.333 }), identity)!;
    expect(nav.packBreakdown.map((row) => row.perPackPrice)).toEqual([2.34, 3.33]);
    expect(nav.packBreakdown.map((row) => row.totalValue)).toEqual([7.02, 23.31]);
    expect(nav.totalPackValue).toBe(30.33);
    expect(nav.nav).toBe(31.43);
    expect(nav.premiumDiscount).toBe(18.57);
  });

  it("rounds a pack price like formatMoney does", () => {
    for (let cents = 200; cents <= 6000; cents += 1) {
      const { perPack, total } = packAmounts(cents / 100, 1, (usd) => usd * 1.375)!;
      expect(formatMoney(perPack)).toBe(formatMoney((cents / 100) * 1.375));
      expect(total).toBe(perPack);
    }
  });

  it("states the bands it uses", () => {
    expect(packValueBandsText()).toBe(
      "Good Deal: 10% or more below NAV. Overpriced: more than 5% above. Fair Price: anything between."
    );
  });

  it("converts pack prices only: promo and retail are already in the display currency", () => {
    const nav = calculateNav([pack(1, 2)], 10, 20, priced({ 1: 4 }), (usd) => usd * 1.36)!;
    expect(nav.packBreakdown[0].perPackPrice).toBeCloseTo(5.44);
    expect(nav.packBreakdown[0].totalValue).toBeCloseTo(10.88);
    expect(nav.promoValue).toBe(10);
    expect(nav.retailPrice).toBe(20);
    expect(nav.nav).toBeCloseTo(20.88);
  });

  it("does not divide by a value of zero", () => {
    expect(calculateNav([pack(1, 1)], 0, 10, priced({ 1: 0 }), identity)).toMatchObject({
      nav: 0,
      premiumDiscountPercent: 0,
      signal: "hold",
    });
  });
});
