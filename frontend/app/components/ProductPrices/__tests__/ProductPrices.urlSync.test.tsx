/**
 * URL <-> state sync of the /prices container (F012, F016, F054).
 *
 * ProductCard is replaced by a stub: these tests are about which products are
 * shown and what the URL says, not about card rendering.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import type { Product, ProductVolumeMetrics } from "../types";

// The App Router's committed query, as LocationSearchSignal sees it. Tests
// that simulate a Next.js navigation call reportRouterSearch() directly.
let mockRouterSearch = "";
jest.mock("next/navigation", () => ({
  // Only LocationSearchSignal calls this. ProductPrices itself must not.
  useSearchParams: () => new URLSearchParams(mockRouterSearch),
  useRouter: () => {
    throw new Error("ProductPrices must not use the App Router for URL sync");
  },
}));

jest.mock("../cards/ProductCard", () => ({
  __esModule: true,
  default: ({ product }: { product: Product }) => (
    <div data-testid="card">{product.sets?.name}</div>
  ),
}));

jest.mock("../../CardRinkPromo", () => ({
  __esModule: true,
  default: () => null,
}));

jest.mock("../../../lib/clientMarketData", () => ({
  fetchMarketProductsClient: jest.fn().mockResolvedValue([]),
  fetchProductHistoryClient: jest.fn().mockResolvedValue([]),
  fetchVolumeMetrics: jest.fn().mockResolvedValue({}),
}));

jest.mock("../../../lib/exchangeRate", () => ({
  fetchLatestExchangeRateClient: jest.fn().mockResolvedValue({ rate: 1.36, date: null }),
}));

import ProductPrices from "../index";
import {
  reportRouterSearch,
  resetLocationSearchForTests,
} from "../../../lib/locationSearch";

function makeProduct(id: number, setName: string, generation: string, typeLabel: string): Product {
  return {
    id,
    usd_price: 100 + id,
    url: "https://example.test/product",
    last_updated: "2026-07-01T00:00:00",
    sets: {
      name: setName,
      code: setName.slice(0, 3).toUpperCase(),
      release_date: `2026-0${id}-01`,
      generations: { id, name: generation },
    },
    product_types: { id, name: typeLabel.toLowerCase().replace(/ /g, "_"), label: typeLabel },
  };
}

const PRODUCTS: Product[] = [
  makeProduct(1, "Alpha Set", "Gen One", "Booster Box"),
  makeProduct(2, "Beta Set", "Gen Two", "Elite Trainer Box"),
];

// Non-empty on purpose: useVolumeMetrics treats {} as "no server data" and
// starts a client fetch whose late state update would log act() warnings.
const VOLUME: Record<number, ProductVolumeMetrics> = {
  1: {
    product_id: 1,
    units_sold_7d: 1,
    units_sold_30d: 4,
    units_sold_prior_30d: 3,
    transaction_count_30d: 4,
    active_listings: 10,
    total_quantity_available: 12,
    lowest_listing_price: 99,
    listings_snapshot_date: "2026-07-01",
  },
};

function Page() {
  return (
    <ProductPrices
      initialProducts={PRODUCTS}
      initialExchangeRate={1.36}
      initialVolumeMetrics={VOLUME}
    />
  );
}

const cardNames = () => screen.queryAllByTestId("card").map((el) => el.textContent);
const searchBox = () => screen.getByPlaceholderText(/^Search by name/);
const generationSelect = () =>
  screen.getByRole("option", { name: "All Generations" }).closest("select") as HTMLSelectElement;

beforeEach(() => {
  window.history.replaceState(null, "", "/prices");
  resetLocationSearchForTests();
  mockRouterSearch = "";
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

describe("server render (F012)", () => {
  it("renders the controls and every card with defaults, whatever the URL says", () => {
    window.history.replaceState(null, "", "/prices?q=beta&view=flat");
    const html = renderToString(<Page />);
    expect(html).toContain("All Generations");
    expect(html).toContain("Alpha Set");
    expect(html).toContain("Beta Set");
    expect(html).toMatch(/Found <!-- -->2<!-- --> products/);
  });
});

describe("hydration", () => {
  it("hydrates without a mismatch, then applies the URL's filters", async () => {
    window.history.replaceState(null, "", "/prices?q=beta");
    // Server HTML is rendered from the server snapshot (""), i.e. defaults.
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Page />);
    document.body.appendChild(container);
    const errors = jest.spyOn(console, "error").mockImplementation(() => {});
    const recoverable = jest.fn();

    let root: Root | undefined;
    await act(async () => {
      root = hydrateRoot(container, <Page />, { onRecoverableError: recoverable });
    });
    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    expect(cardNames()).toEqual(["Beta Set"]);
    expect((searchBox() as HTMLInputElement).value).toBe("beta");
    // Adopting the URL must not rewrite it.
    expect(window.location.search).toBe("?q=beta");

    errors.mockRestore();
    act(() => root?.unmount());
    container.remove();
  });
});

describe("state -> URL (F016)", () => {
  it("writes the search to the URL once, 250 ms after the last keystroke, via replaceState", () => {
    render(<Page />);
    const replaceSpy = jest.spyOn(window.history, "replaceState");

    fireEvent.change(searchBox(), { target: { value: "a" } });
    fireEvent.change(searchBox(), { target: { value: "al" } });
    fireEvent.change(searchBox(), { target: { value: "alp" } });
    act(() => {
      jest.advanceTimersByTime(249);
    });
    expect(replaceSpy).not.toHaveBeenCalled();
    act(() => {
      jest.advanceTimersByTime(1);
    });

    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy).toHaveBeenCalledWith(null, "", "/prices?q=alp");
    expect(cardNames()).toEqual(["Alpha Set"]);
    replaceSpy.mockRestore();
  });

  it("does not touch the URL on mount, even for a non-canonical query", () => {
    window.history.replaceState(null, "", "/prices?q=beta&gen=Gen+Two&utm_source=news");
    const replaceSpy = jest.spyOn(window.history, "replaceState");
    render(<Page />);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(replaceSpy).not.toHaveBeenCalled();
    replaceSpy.mockRestore();
  });

  it("keeps query keys it does not own", () => {
    window.history.replaceState(null, "", "/prices?utm_source=news");
    render(<Page />);
    fireEvent.change(generationSelect(), { target: { value: "Gen One" } });
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(window.location.search).toBe("?utm_source=news&gen=Gen+One");
  });

  it("removes the owned key when a value goes back to its default", () => {
    window.history.replaceState(null, "", "/prices?gen=Gen+One");
    render(<Page />);
    fireEvent.change(generationSelect(), { target: { value: "all" } });
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(window.location.pathname + window.location.search).toBe("/prices");
  });
});

describe("URL -> state (F054)", () => {
  it("resets the filters when a same-page link navigates to plain /prices", () => {
    window.history.replaceState(null, "", "/prices?gen=Gen+Two");
    render(<Page />);
    expect(cardNames()).toEqual(["Beta Set"]);

    // What the header "Prices" <Link> does: Next.js pushes the URL without a
    // DOM event, then LocationSearchSignal reports the router's new query.
    act(() => {
      window.history.pushState({ __NA: true }, "", "/prices");
      reportRouterSearch("");
    });

    expect(cardNames()).toEqual(["Beta Set", "Alpha Set"]);
    expect(generationSelect().value).toBe("all");
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    // The old filter must not be written back.
    expect(window.location.search).toBe("");
  });

  it("follows back/forward (popstate)", () => {
    render(<Page />);
    act(() => {
      window.history.pushState({ __NA: true }, "", "/prices?q=alpha");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(cardNames()).toEqual(["Alpha Set"]);
    expect((searchBox() as HTMLInputElement).value).toBe("alpha");
  });

  it("drops a pending write when the URL changes before it fires", () => {
    render(<Page />);
    fireEvent.change(searchBox(), { target: { value: "alp" } });
    act(() => {
      window.history.pushState({ __NA: true }, "", "/prices?gen=Gen+Two");
      reportRouterSearch("gen=Gen+Two");
    });
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(window.location.search).toBe("?gen=Gen+Two");
    expect((searchBox() as HTMLInputElement).value).toBe("");
    expect(cardNames()).toEqual(["Beta Set"]);
  });

  it("does not reset the search when the App Router echoes an older write late", () => {
    render(<Page />);
    fireEvent.change(searchBox(), { target: { value: "al" } });
    act(() => {
      jest.advanceTimersByTime(250);
    });
    fireEvent.change(searchBox(), { target: { value: "alp" } });
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(window.location.search).toBe("?q=alp");

    // Next.js commits the restore for "?q=al" only now, after "?q=alp" was
    // written, and its HistoryUpdater puts "?q=al" back in the address bar.
    act(() => {
      window.history.replaceState({ __NA: true }, "", "/prices?q=al");
      reportRouterSearch("q=al");
    });
    expect((searchBox() as HTMLInputElement).value).toBe("alp");

    // A re-render while the address bar is behind must not pick it up either.
    fireEvent.change(searchBox(), { target: { value: "alph" } });
    expect((searchBox() as HTMLInputElement).value).toBe("alph");
    expect(cardNames()).toEqual(["Alpha Set"]);

    // The later restores arrive; the next write still lands.
    act(() => {
      window.history.replaceState({ __NA: true }, "", "/prices?q=alp");
      reportRouterSearch("q=alp");
    });
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(window.location.search).toBe("?q=alph");
    expect((searchBox() as HTMLInputElement).value).toBe("alph");
  });
});
