/**
 * @jest-environment node
 *
 * The prerendered HTML of /prices (F012). In Node, so that there is no window,
 * as on the server.
 */
import { renderToString } from "react-dom/server";
import type { Product } from "../types";

jest.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ prefetch: jest.fn(), push: jest.fn(), replace: jest.fn() }),
}));
jest.mock("../../../lib/clientMarketData", () => ({}));
jest.mock("../../../lib/exchangeRate", () => ({}));

import ProductPrices from "../index";

const PRODUCTS = ["Alpha Set", "Beta Set"].map((name, index): Product => ({
  id: index + 1,
  usd_price: 100,
  url: "https://example.test/product",
  last_updated: "2026-07-01T00:00:00",
  sets: {
    name,
    code: name.slice(0, 3).toUpperCase(),
    release_date: "2026-01-01",
    generations: { id: 1, name: "Gen One" },
  },
  product_types: { id: 1, name: "booster_box", label: "Booster Box" },
}));

it("has the controls and every card", () => {
  const html = renderToString(<ProductPrices initialProducts={PRODUCTS} initialExchangeRate={1.36} />);
  expect(html).toContain("All Generations");
  expect(html).toContain('href="/product/1"');
  expect(html).toContain('href="/product/2"');
  expect(html).toMatch(/Found <!-- -->2<!-- --> products/);
});

it("hides the unfiltered results before they are painted when the URL has filters", () => {
  const html = renderToString(<ProductPrices initialProducts={PRODUCTS} initialExchangeRate={1.36} />);
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g));
  const script = scripts.find(([, code]) => code.includes("data-url-pending"))?.[1] ?? "";
  expect(html.indexOf(script)).toBeLessThan(html.indexOf("Found"));

  const hides = (search: string) => {
    const setAttribute = jest.fn();
    new Function("document", "location", script)(
      { currentScript: { parentElement: { setAttribute } } },
      { search }
    );
    return setAttribute.mock.calls.length > 0;
  };
  expect(hides("?q=evolving")).toBe(true);
  expect(hides("?utm_source=news&currency=USD")).toBe(true);
  expect(hides("")).toBe(false);
  expect(hides("?utm_source=news")).toBe(false);
});
