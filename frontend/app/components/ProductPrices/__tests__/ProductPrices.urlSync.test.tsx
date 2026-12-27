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

import ProductPrices from "../index";
import { rememberCardHeights } from "../utils/cardHeights";
import { CurrencySwitch } from "../controls/CurrencySelector";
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
      initialVolumeMetrics={VOLUME}
    />
  );
}

const cardNames = () => screen.queryAllByTestId("card").map((el) => el.textContent);
const searchBox = () => screen.getByPlaceholderText(/^Name, set/);
const generationSelect = () =>
  screen.getByRole("option", { name: "All Generations" }).closest("select") as HTMLSelectElement;

/** Clicks a link as <Link> handles it: `navigate` runs instead of the browser's own navigation. */
function clickLink(href: string, navigate: () => void) {
  const link = document.createElement("a");
  link.href = href;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    navigate();
  });
  document.body.appendChild(link);
  act(() => link.click());
  link.remove();
}

beforeEach(() => {
  window.history.replaceState(null, "", "/prices");
  resetLocationSearchForTests();
  mockRouterSearch = "";
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

/** Hydrates /prices as a browser does: `url` is only known on the client. */
async function hydrate(url: string, beforeHydration: (container: HTMLElement) => void = () => {}) {
  // jsdom has a window during renderToString; a server has no URL to read.
  window.history.replaceState(null, "", "/prices");
  const container = document.createElement("div");
  container.innerHTML = renderToString(<Page />);
  document.body.appendChild(container);
  window.history.replaceState(null, "", url);
  resetLocationSearchForTests();
  mockRouterSearch = new URLSearchParams(window.location.search).toString();
  beforeHydration(container);

  const errors = jest.spyOn(console, "error").mockImplementation(() => {});
  const recoverable = jest.fn();
  let root: Root | undefined;
  await act(async () => {
    root = hydrateRoot(container, <Page />, { onRecoverableError: recoverable });
  });
  // One task at a time, with React's work in between, as in a browser.
  for (let i = 0; i < 10; i += 1) {
    await act(async () => {
      jest.advanceTimersToNextTimer();
    });
  }
  expect(recoverable).not.toHaveBeenCalled();
  expect(errors).not.toHaveBeenCalled();
  errors.mockRestore();
  return () => {
    act(() => root?.unmount());
    container.remove();
  };
}

const setValue = (element: HTMLInputElement | HTMLSelectElement, value: string) => {
  element.value = value;
};

describe("hydration", () => {
  it("hydrates without a mismatch, then applies the URL's filters", async () => {
    const cleanup = await hydrate("/prices?q=beta");
    expect(cardNames()).toEqual(["Beta Set"]);
    expect((searchBox() as HTMLInputElement).value).toBe("beta");
    // Adopting the URL must not rewrite it.
    expect(window.location.search).toBe("?q=beta");
    cleanup();
  });

  it("replaces the prerendered cards of a filtered URL instead of hydrating them", async () => {
    let prerendered: Element[] = [];
    const cleanup = await hydrate("/prices?gen=Gen+Two", (container) => {
      prerendered = Array.from(container.querySelectorAll('[data-testid="card"]'));
      expect(prerendered).toHaveLength(2);
    });
    expect(cardNames()).toEqual(["Beta Set"]);
    for (const card of prerendered) expect(card.isConnected).toBe(false);
    cleanup();
  });

  it("keeps the prerendered cards when the URL has no filters of ours", async () => {
    let prerendered: Element[] = [];
    const cleanup = await hydrate("/prices?utm_source=news", (container) => {
      prerendered = Array.from(container.querySelectorAll('[data-testid="card"]'));
    });
    expect(screen.queryAllByTestId("card")).toEqual(prerendered);
    cleanup();
  });

  it("keeps what was entered before hydration, on top of the URL", async () => {
    // %20, not +: the App Router and URLSearchParams both write "+".
    const cleanup = await hydrate("/prices?utm_source=a%20b&chart=1Y&q=alpha", () => {
      setValue(searchBox() as HTMLInputElement, "beta");
      setValue(generationSelect(), "Gen Two");
    });
    expect((searchBox() as HTMLInputElement).value).toBe("beta");
    expect(generationSelect().value).toBe("Gen Two");
    expect(cardNames()).toEqual(["Beta Set"]);
    expect(window.location.search).toBe("?utm_source=a+b&gen=Gen+Two&q=beta&chart=1Y");
    cleanup();
  });

  it("follows the buttons clicked before hydration, the last one of each group", async () => {
    const cleanup = await hydrate("/prices?gen=Gen+Two", (container) => {
      // innerHTML does not run scripts; a browser does.
      const script = container.querySelector("script") as HTMLScriptElement;
      new Function("document", script.textContent ?? "")({ currentScript: script });
      // Nothing reacts, so the visitor taps again. That must not undo the first tap.
      for (const name of [/^Filters/, /^Filters/, "Price", "Price", "Flat", "By Type"]) {
        fireEvent.click(screen.getByRole("button", { name }));
      }
      fireEvent.click(screen.getByRole("radio", { name: "1Y" }));
    });
    expect(screen.getByRole("button", { name: /^Filters/ })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Price ↓" })).toHaveAttribute("aria-pressed", "true");
    expect(window.location.search).toBe("?gen=Gen+Two&sort=price&view=type_grouped&chart=1Y");
    cleanup();
  });
});

describe("the number of products", () => {
  it("is read out once the visitor stops typing, but not when the page opens", async () => {
    jest.useFakeTimers();
    const cleanup = await hydrate("/prices");
    const announced = screen.getByRole("status");
    const wait = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
    await wait(2000);
    expect(announced).toBeEmptyDOMElement();
    for (const text of ["b", "be", "bet", "beta"]) {
      fireEvent.change(searchBox(), { target: { value: text } });
      await wait(150);
      expect(announced).toBeEmptyDOMElement();
    }
    await wait(800);
    expect(announced).toHaveTextContent("1 product found");
    // The message about an empty result speaks for itself.
    fireEvent.change(searchBox(), { target: { value: "zzz" } });
    await wait(1000);
    expect(announced).toBeEmptyDOMElement();
    cleanup();
    jest.useRealTimers();
  });
});

describe("the display currency", () => {
  it("is the site's preference: an old ?currency= link sets it once and leaves the URL", async () => {
    const cleanup = await hydrate("/prices?utm_source=news&currency=USD&q=beta");
    expect(window.localStorage.getItem("pokefin.currency")).toBe("USD");
    expect(window.location.search).toBe("?utm_source=news&q=beta");
    expect(cardNames()).toEqual(["Beta Set"]);
    cleanup();
  });

  it("is not written to the URL", () => {
    render(
      <>
        {/* As in the header. */}
        <CurrencySwitch />
        <Page />
      </>
    );
    fireEvent.click(screen.getByRole("button", { name: /CAD/ }));
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(window.localStorage.getItem("pokefin.currency")).toBe("CAD");
    expect(window.location.search).toBe("");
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

  it("clears a filter the URL does not have yet when a link to plain /prices is clicked", () => {
    render(<Page />);
    fireEvent.change(generationSelect(), { target: { value: "Gen Two" } });
    expect(cardNames()).toEqual(["Beta Set"]);

    // The router's query is "" before and after, so it reports nothing.
    clickLink("/prices", () => {
      // Written before the router sees the click, so Back has the filter.
      expect(window.location.search).toBe("?gen=Gen+Two");
      window.history.pushState({ __NA: true }, "", "/prices");
    });

    expect(cardNames()).toEqual(["Beta Set", "Alpha Set"]);
    expect(generationSelect().value).toBe("all");
    act(() => {
      jest.advanceTimersByTime(1000);
    });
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

describe("no results (F093)", () => {
  const settle = () => act(async () => { jest.advanceTimersByTime(300); });

  it("says that nothing matched, and brings everything back on request", async () => {
    window.history.replaceState(null, "", "/prices?utm_source=news&chart=1Y");
    resetLocationSearchForTests();
    render(<Page />);
    fireEvent.change(generationSelect(), { target: { value: "Gen Two" } });
    fireEvent.change(searchBox(), { target: { value: "zzzz" } });
    await settle();
    expect(cardNames()).toEqual([]);
    expect(screen.getByText("No products match “zzzz”")).toBeInTheDocument();
    expect(window.location.search).toBe("?utm_source=news&gen=Gen+Two&q=zzzz&chart=1Y");

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await settle();
    expect(cardNames()).toHaveLength(2);
    expect(searchBox()).toHaveValue("");
    expect(generationSelect()).toHaveValue("all");
    expect(screen.queryByText(/No products match/)).toBeNull();
    // Only the filters go; the chart range is not one.
    expect(window.location.search).toBe("?utm_source=news&chart=1Y");
  });

  it("does not blame the filters when there is no catalog at all", async () => {
    render(<ProductPrices initialProducts={[]} initialVolumeMetrics={VOLUME} />);
    await settle();
    expect(screen.queryByText("Loading products…")).toBeNull();
    expect(screen.queryByText(/No products match/)).toBeNull();
  });
});

it("on Back, leaves the scroll position to the browser until the cards are in place", () => {
  jest.useFakeTimers();
  try {
    const { container, unmount } = render(<Page />);
    const anchor = (root: HTMLElement) => (root.firstChild as HTMLElement).style.getPropertyValue("overflow-anchor");
    expect(anchor(container)).toBe("");
    // jsdom does no layout, so the card of the last visit is given.
    const visited = document.createElement("div");
    visited.innerHTML = '<div data-height-key="set:1"></div>';
    (visited.firstChild as HTMLElement).getBoundingClientRect = () => ({ height: 260 }) as DOMRect;
    unmount();
    rememberCardHeights(visited);

    const back = render(<Page />);
    expect(anchor(back.container)).toBe("none");
    act(() => jest.advanceTimersByTime(1000));
    expect(anchor(back.container)).toBe("");
  } finally {
    jest.useRealTimers();
  }
});
