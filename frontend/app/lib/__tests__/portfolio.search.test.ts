const eq = jest.fn();
jest.mock("../supabase", () => ({ supabase: { from: () => ({ select: () => ({ eq }) }) } }));
jest.mock("../clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn(),
  fetchNewestPricedAtClient: jest.fn(),
}));

import { fetchMarketProductsClient } from "../clientMarketData";
import { searchProducts } from "../portfolio";

const catalogMock = fetchMarketProductsClient as jest.Mock;
const set = { name: "Evolving Skies", code: "EVS", era_number: "SWSH7", release_date: "2021-08-27" };
const BOX = { id: 290, usd_price: 2271.72, sets: set, product_types: { name: "booster_box", label: "Booster Box" } };
const ETB = { id: 200, usd_price: null, variant: "Umbreon", sets: set, product_types: { name: "etb", label: "Elite Trainer Box" } };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("finds a product that has no variant by its set and type", async () => {
  catalogMock.mockResolvedValue([ETB, BOX]);
  expect(await searchProducts("evolving skies booster box")).toEqual([
    expect.objectContaining({ id: 290, usd_price: 2271.72, variant: null, image_url: null }),
  ]);
  expect(eq).not.toHaveBeenCalled();
});

it("still lists products, without prices, when the priced catalogue is unavailable", async () => {
  catalogMock.mockRejectedValue(new Error("statement timeout"));
  eq.mockResolvedValue({ data: [ETB, BOX], error: null });
  const results = await searchProducts("evs");
  expect(results.map((r) => [r.id, r.usd_price])).toEqual([[290, null], [200, null]]);
});

it("reports a failure instead of claiming there are no products", async () => {
  catalogMock.mockRejectedValue(new Error("offline"));
  eq.mockResolvedValue({ data: null, error: { code: "57014", message: "canceling statement" } });
  await expect(searchProducts("evs")).rejects.toThrow("Could not load the product list. Please try again.");
});

it("does not search for blanks or a single letter", async () => {
  expect(await searchProducts(" e ")).toEqual([]);
  expect(catalogMock).not.toHaveBeenCalled();
});
