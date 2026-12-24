import { render } from "@testing-library/react";
import ProductCard from "../cards/ProductCard";
import type { Product } from "../types";
import { getCardHeights, rememberCardHeights } from "../utils/cardHeights";

// ProductCard's links are IntentLinks, which read the App Router.
jest.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: jest.fn() }) }));

jest.mock("../shared/ProductImage", () => ({ __esModule: true, default: () => null }));

const setPageWidth = (width: number) =>
  Object.defineProperty(document.documentElement, "clientWidth", { value: width, configurable: true });

/** A page with one element per card; jsdom does no layout, so heights are given. */
function page(heights: Record<string, number>): HTMLElement {
  const root = document.createElement("div");
  for (const [key, height] of Object.entries(heights)) {
    const card = document.createElement("div");
    card.dataset.heightKey = key;
    card.getBoundingClientRect = () => ({ height }) as DOMRect;
    root.append(card);
  }
  return root;
}

const entries = () => Object.fromEntries(getCardHeights());

beforeAll(() => {
  globalThis.IntersectionObserver = class {
    observe() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  setPageWidth(0);
});

it("knows nothing before a visit", () => {
  setPageWidth(1000);
  expect(entries()).toEqual({});
});

it("keeps exact heights, also those of the other views, and ignores hidden cards", () => {
  setPageWidth(1000);
  rememberCardHeights(page({ "set:1": 260.5, "set:2": 300 }));
  rememberCardHeights(page({ "set:2": 280, "flat:1": 550, "flat:2": 0 }));
  expect(entries()).toEqual({ "set:1": 260.5, "set:2": 280, "flat:1": 550 });
  // React state: a new object would render every card again.
  expect(getCardHeights()).toBe(getCardHeights());
});

it("does not use heights from another page width", () => {
  setPageWidth(1000);
  rememberCardHeights(page({ "set:1": 260 }));
  setPageWidth(400);
  expect(entries()).toEqual({});
  rememberCardHeights(page({ "set:2": 455 }));
  expect(entries()).toEqual({ "set:2": 455 });
});

it("gives a card the height of its own layout", () => {
  const product: Product = {
    id: 1,
    usd_price: 100,
    url: "https://example.test/product",
    last_updated: "2026-09-25T04:00:00",
    sets: { name: "Test Set", code: "TST", release_date: "2026-01-01" },
    product_types: { id: 1, name: "booster_box", label: "Booster Box" },
    returns: null,
  };
  const height = (props: Pick<React.ComponentProps<typeof ProductCard>, "viewMode" | "showSetAsPrimary" | "cardHeights">) => {
    const { container } = render(
      <ProductCard
        product={product}
        chartTimeframe="3M"
        selectedCurrency="USD"
        exchangeRate={1.36}
        formatPrice={String}
        onLoadChart={() => {}}
        {...props}
      />
    );
    return (container.firstChild as HTMLElement).style.getPropertyValue("--pf-card-height");
  };
  const cardHeights = new Map([["flat:1", 550.5], ["set:1", 260], ["type:1", 290], ["set:2", 1]]);
  expect(height({ viewMode: "flat", cardHeights })).toBe("550.5px");
  expect(height({ viewMode: "grouped", cardHeights })).toBe("260px");
  expect(height({ viewMode: "type_grouped", showSetAsPrimary: true, cardHeights })).toBe("290px");
  // Unknown: the average from globals.css applies.
  expect(height({ viewMode: "flat", cardHeights: new Map() })).toBe("");
  expect(height({ viewMode: "flat" })).toBe("");
});
