import { calculateNav } from "../nav";
import type { PackEntry } from "../types";

const pack = (setId: number, quantity: number, setName = `Set ${setId}`): PackEntry => ({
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
    expect(nav!.premiumDiscountPercent).toBeCloseTo(-22.0779, 4);
  });

  it.each([
    [90, "buy"], // exactly 10% below
    [90.01, "hold"],
    [105, "hold"], // exactly 5% above
    [105.01, "avoid"],
  ])("a box worth 100 that sells for %d is a %s", (retail, signal) => {
    expect(calculateNav([pack(1, 1)], 0, retail, priced({ 1: 100 }), identity)!.signal).toBe(signal);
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
