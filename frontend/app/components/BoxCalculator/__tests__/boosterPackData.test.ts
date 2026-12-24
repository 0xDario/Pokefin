import { buildBoosterPackData } from "../boosterPackData";
import type { Product } from "../../ProductPrices/types";

function makeProduct(id: number, overrides: Partial<Product> = {}): Product {
  return {
    id,
    usd_price: 5,
    url: "",
    last_updated: "2026-08-11T04:00:00",
    variant: null,
    sets: { id, name: `Set ${id}`, code: `S${id}`, release_date: `2026-01-0${id}` },
    product_types: { id: 1, name: "booster_pack", label: "Booster Pack" },
    ...overrides,
  };
}

it("keeps booster packs of known sets only", () => {
  const data = buildBoosterPackData([
    makeProduct(1),
    makeProduct(2, { product_types: { id: 2, name: "booster_box" } }),
    makeProduct(3, { sets: null }),
    makeProduct(4, { sets: { name: "No id", code: "X", release_date: "" } }),
    makeProduct(5, { product_types: null }),
  ]);
  expect(data.prices).toEqual([{ setId: 1, setName: "Set 1", usdPrice: 5, variant: null }]);
  expect(data.sets).toEqual([{ id: 1, name: "Set 1", code: "S1", releaseDate: "2026-01-01" }]);
});

it("lists an unpriced pack with a null price", () => {
  const data = buildBoosterPackData([makeProduct(1, { usd_price: null })]);
  expect(data.prices[0].usdPrice).toBeNull();
  expect(data.sets).toHaveLength(1);
});

it("lists each set once, newest release first", () => {
  const sets = { id: 1, name: "Set 1", code: "S1", release_date: "2026-01-01" };
  const data = buildBoosterPackData([
    makeProduct(1),
    makeProduct(3),
    makeProduct(9, { sets, variant: "Sleeved" }),
    makeProduct(2),
  ]);
  expect(data.sets.map((s) => s.id)).toEqual([3, 2, 1]);
  expect(data.prices).toHaveLength(4);
});

it("names the sets that have products but no booster pack, by name", () => {
  const box = { id: 2, name: "booster_box" };
  const data = buildBoosterPackData([
    makeProduct(4, { product_types: box }),
    makeProduct(3, { product_types: box }),
    // Has a pack as well, listed after its box.
    makeProduct(1, { product_types: box }),
    makeProduct(1),
  ]);
  expect(data.untracked).toEqual([{ id: 3, name: "Set 3" }, { id: 4, name: "Set 4" }]);
});
