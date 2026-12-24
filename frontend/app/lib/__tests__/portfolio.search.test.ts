/** The Add Holding search and the import catalog. */

const mockOrder = jest.fn();
jest.mock("../supabase", () => ({
  supabase: { from: () => ({ select: () => ({ order: mockOrder }) }) },
}));
jest.mock("../clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn().mockResolvedValue([]),
  fetchNewestPricedAtClient: jest.fn().mockResolvedValue(new Map()),
}));

import { getAllProducts, searchProducts } from "../portfolio";

const product = (id: number, set: [string, string, string], type: [string, string], variant: string | null = null) => ({
  id,
  usd_price: 10,
  image_url: null,
  variant,
  sets: { name: set[0], code: set[1], release_date: set[2] },
  product_types: { name: type[0], label: type[1] },
});
const SPARKS: [string, string, string] = ["Surging Sparks", "SSP", "2024-11-08"];
const GO: [string, string, string] = ["Pokémon GO", "PGO", "2022-07-01"];
const RIVALS: [string, string, string] = ["Destined Rivals", "DRI", "2025-05-30"];
const BOX: [string, string] = ["booster_box", "Booster Box"];

const CATALOG = [
  product(1, GO, ["etb", "Elite Trainer Box"]),
  product(2, SPARKS, BOX),
  product(3, SPARKS, ["ex_box", "ex Box"], "Archaludon ex"),
  product(4, RIVALS, BOX),
];

beforeEach(() => mockOrder.mockResolvedValue({ data: CATALOG, error: null }));

const ids = async (query: string) => (await searchProducts(query)).map((p) => p.id);

it.each([
  ["a set name, not only a variant", "surging", [2, 3]],
  ["a set code", "dri", [4]],
  ["a product type, newest set first", "Booster Box", [4, 2]],
  ["words from different fields", "sparks booster box", [2]],
  ["a variant", "archaludon", [3]],
  ["a name typed without its accent", "pokemon go", [1]],
  ["the usual abbreviation", "etb", [1]],
  ["nothing", "charizard", []],
])("finds %s", async (_label, query, expected) => {
  expect(await ids(query)).toEqual(expected);
});

it("needs two characters that are not spaces", async () => {
  expect(await ids(" b ")).toEqual([]);
  expect(await ids("  ")).toEqual([]);
});

it("rejects when the query fails, instead of answering that nothing matches", async () => {
  mockOrder.mockResolvedValue({ data: null, error: { code: "57014", message: "canceling statement" } });
  await expect(searchProducts("surging")).rejects.toThrow("57014: canceling statement");
  await expect(getAllProducts()).rejects.toThrow("57014: canceling statement");
});
