jest.mock("../lib/serverMarketData", () => ({
  getCachedMarketProductSummaries: jest.fn(),
}));

import sitemap from "../sitemap";
import { getCachedMarketProductSummaries } from "../lib/serverMarketData";
import type { Product } from "../components/ProductPrices/types";

const mockSummaries = getCachedMarketProductSummaries as unknown as jest.Mock;

function product(overrides: Partial<Product>): Product {
  return {
    id: 1,
    usd_price: 10,
    url: "https://www.tcgplayer.com/product/1",
    last_updated: "2026-09-20T04:00:00",
    ...overrides,
  } as Product;
}

beforeEach(() => mockSummaries.mockReset());

const entryFor = async (path: string) =>
  (await sitemap()).find((entry) => entry.url === `https://www.pokefin.ca${path}`);

it("lists the public pages and every product, nothing private", async () => {
  mockSummaries.mockResolvedValue([product({ id: 42 }), product({ id: 7 })]);
  expect((await sitemap()).map((entry) => entry.url)).toEqual([
    "https://www.pokefin.ca",
    "https://www.pokefin.ca/prices",
    "https://www.pokefin.ca/market",
    "https://www.pokefin.ca/analytics",
    "https://www.pokefin.ca/box-calculator",
    "https://www.pokefin.ca/compare",
    "https://www.pokefin.ca/privacy",
    "https://www.pokefin.ca/product/42",
    "https://www.pokefin.ca/product/7",
  ]);
});

it("dates a product by its last recorded price, in UTC whatever the server's time zone", async () => {
  mockSummaries.mockResolvedValue([
    product({ id: 42, price_recorded_at: "2026-09-21T04:00:00" }),
    product({ id: 43 }),
    product({ id: 7, last_updated: "not a date", price_recorded_at: null }),
  ]);
  expect((await entryFor("/product/42"))?.lastModified).toEqual(new Date("2026-09-21T04:00:00Z"));
  expect((await entryFor("/product/43"))?.lastModified).toEqual(new Date("2026-09-20T04:00:00Z"));
  expect((await entryFor("/product/7"))?.lastModified).toBeUndefined();
});

it("skips ids that have no page", async () => {
  mockSummaries.mockResolvedValue([product({ id: 0 }), product({ id: 1.5 })]);
  expect((await sitemap()).some((entry) => entry.url.includes("/product/"))).toBe(false);
});

it("fails rather than publish a sitemap without products", async () => {
  mockSummaries.mockRejectedValue(new Error("rpc down"));
  await expect(sitemap()).rejects.toThrow("rpc down");
});
