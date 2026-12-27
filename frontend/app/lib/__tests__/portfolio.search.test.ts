/** The Add Holding search and the import catalog. */

const mockRange = jest.fn();
jest.mock("../supabase", () => ({
  supabase: { from: () => ({ select: () => ({ order: () => ({ range: mockRange }) }) }) },
}));
jest.mock("../clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn().mockResolvedValue([]),
  fetchNewestPricedAtClient: jest.fn().mockResolvedValue(new Map()),
}));

import { fetchMarketProductsClient, fetchNewestPricedAtClient } from "../clientMarketData";
import { getAllProducts, searchProducts } from "../portfolio";

const product = (id: number, set: [string, string, string], type: [string, string], variant: string | null = null) => ({
  id,
  usd_price: 10,
  image_url: null,
  variant,
  active: true,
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

let catalog = CATALOG;
beforeEach(() => {
  catalog = CATALOG;
  // Like the hosted project: at most 1000 rows, and nothing said about the rest.
  mockRange.mockImplementation(async (from: number, to: number) => ({
    data: catalog.slice(from, Math.min(to + 1, from + 1000)),
    error: null,
  }));
});

const ids = async (query: string) => (await searchProducts(query)).products.map((p) => p.id);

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

it("reaches products past the first 1000", async () => {
  const filler = Array.from({ length: 1000 }, (_, i) => product(i + 1, GO, BOX));
  catalog = [...filler, product(1001, SPARKS, BOX)];
  expect(await ids("surging")).toEqual([1001]);
  expect(await getAllProducts()).toHaveLength(1001);
});

it("lists the newest products for a word that fits all of them", async () => {
  const { products, total } = await searchProducts("sealed");
  expect(products.map((p) => p.id)).toEqual([4, 2, 3, 1]);
  expect(total).toBe(4);
});

it("says how many matches there are when it returns only the best", async () => {
  catalog = Array.from({ length: 60 }, (_, i) => product(i + 1, GO, BOX));
  const { products, total } = await searchProducts("pokemon go");
  expect([products.length, total]).toEqual([50, 60]);
});

it("leaves out products the site no longer follows", async () => {
  catalog = [{ ...product(1, SPARKS, BOX), active: false }, product(2, SPARKS, BOX, "Case")];
  expect(await ids("surging sparks")).toEqual([2]);
});

it("still lists products, without a price, when current prices cannot be loaded", async () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  (fetchMarketProductsClient as jest.Mock).mockRejectedValueOnce(new Error("statement timeout"));
  expect((await searchProducts("dri")).products).toEqual([expect.objectContaining({ id: 4, usd_price: null })]);
});

it("does not wait for prices that never come", async () => {
  jest.useFakeTimers();
  (fetchMarketProductsClient as jest.Mock).mockReturnValueOnce(new Promise(() => {}));
  const answer = searchProducts("dri");
  await jest.advanceTimersByTimeAsync(5_000);
  expect((await answer).products).toEqual([expect.objectContaining({ id: 4, usd_price: null })]);
  jest.useRealTimers();
});

it("rejects when the query fails, instead of answering that nothing matches", async () => {
  mockRange.mockResolvedValue({ data: null, error: { code: "57014", message: "canceling statement" } });
  await expect(searchProducts("surging")).rejects.toThrow("57014: canceling statement");
  await expect(getAllProducts()).rejects.toThrow("57014: canceling statement");
});

it("still finds a product whose price could not be read, and says so", async () => {
  (fetchNewestPricedAtClient as jest.Mock).mockRejectedValueOnce(new Error("57014"));
  const { products } = await searchProducts("destined rivals");
  expect(products).toEqual([expect.objectContaining({ id: 4, usd_price: null, price_unavailable: true })]);
});
