import type { Product } from "../../ProductPrices/types";
import { getShownChange, getTopMovers } from "../topMovers";

const make = (id: number, change: number | null, type = "Elite Trainer Box"): Product => ({
  id,
  usd_price: 100,
  url: "",
  last_updated: "2026-01-01T00:00:00Z",
  product_types: { id: 1, name: type, label: type },
  returns: { "1D": null, "7D": change, "1M": null, "3M": null, "6M": null, "1Y": null },
});
const ids = (list: Product[]) => list.map((product) => product.id);
const movers = (products: Product[]) => {
  const { gainers, losers } = getTopMovers(products);
  return [ids(gainers), ids(losers)];
};

it("lists the three biggest moves each way, biggest first", () => {
  const products = [1, 5, 3, 4, -1, -9, -2, -3].map((change, id) => make(id, change));
  expect(movers(products)).toEqual([[1, 3, 2], [5, 7, 6]]);
});

it("never lists one product as both a gainer and a loser", () => {
  expect(movers([make(1, 2), make(2, 1)])).toEqual([[1, 2], []]);
  expect(movers([make(1, -2), make(2, 1)])).toEqual([[2], [1]]);
});

it("leaves out what did not move, has no change, or is a booster pack", () => {
  const products = [
    make(1, 0),
    make(2, null),
    make(3, 0.04),
    make(4, -0.04),
    make(5, 30, "Booster Pack"),
    make(6, 30, "sleeved_booster_pack"),
  ];
  expect(movers(products)).toEqual([[], []]);
});

it("rounds the change to the decimal the card prints", () => {
  expect(getShownChange(make(1, 6.03))).toBe(6);
  expect(getShownChange(make(1, -0.06))).toBe(-0.1);
  expect(getShownChange(make(1, null))).toBeNull();
});
