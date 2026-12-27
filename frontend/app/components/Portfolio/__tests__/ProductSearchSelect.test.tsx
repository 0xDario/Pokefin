import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ProductSearchResult } from "../types";

const mockResults: ProductSearchResult[] = [
  { id: 1, usd_price: 100, image_url: null, variant: null, sets: { name: "151", code: "MEW" }, product_types: { name: "booster_box", label: "Booster Box" } },
  { id: 2, usd_price: null, image_url: null, variant: null, sets: { name: "Obsidian Flames", code: "OBF" }, product_types: { name: "etb", label: "Elite Trainer Box" } },
];

const mockRetry = jest.fn();
let mockError: string | null = null;
let mockTotal = 2;

// The factory runs lazily; it may reference mock-prefixed bindings only.
// jest.requireActual, not require(): @typescript-eslint/no-require-imports is
// an error in this repo and test files are linted.
jest.mock("../hooks", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    usePortfolioData: jest.fn(),
    useProductSearch: () => {
      const [searchQuery, setSearchQuery] = React.useState("");
      return {
        searchQuery,
        setSearchQuery,
        results: searchQuery.length >= 2 && !mockError ? mockResults : [],
        total: mockTotal,
        loading: false,
        error: mockError,
        retry: mockRetry,
      };
    },
  };
});

jest.mock("../../../lib/portfolio", () => ({ loadPrices: jest.fn() }));

import { loadPrices } from "../../../lib/portfolio";
import ProductSearchSelect from "../shared/ProductSearchSelect";

function Harness({ onSelectSpy, onSubmit }: { onSelectSpy: jest.Mock; onSubmit: jest.Mock }) {
  const [selected, setSelected] = useState<ProductSearchResult | null>(null);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      <label id="lbl" htmlFor="inp">Product</label>
      <ProductSearchSelect
        inputId="inp"
        labelId="lbl"
        selectedProduct={selected}
        onSelect={(p) => { onSelectSpy(p); setSelected(p); }}
      />
    </form>
  );
}

const combobox = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Product" });
const press = (key: string) => fireEvent.keyDown(combobox(), { key });
/** The option the input points at, as a screen reader would find it. */
const highlighted = () => {
  const id = combobox().getAttribute("aria-activedescendant");
  return id === null ? null : document.getElementById(id);
};

function setup(query?: string) {
  const onSelectSpy = jest.fn();
  const onSubmit = jest.fn();
  render(<Harness onSelectSpy={onSelectSpy} onSubmit={onSubmit} />);
  if (query !== undefined) fireEvent.change(combobox(), { target: { value: query } });
  return { onSelectSpy, onSubmit };
}

describe("ProductSearchSelect price", () => {
  const renderSelected = (usd_price: number | null) =>
    render(<ProductSearchSelect onSelect={jest.fn()} selectedProduct={{ ...mockResults[0], usd_price }} />);

  it("groups thousands", () => {
    renderSelected(1649.99);
    expect(screen.getByText("US$1,649.99").closest("p")).toHaveTextContent("Current: US$1,649.99");
  });

  it("does not put a dollar sign in front of a missing price", () => {
    renderSelected(null);
    expect(screen.getByText("No price available")).toBeInTheDocument();
  });
});

it.each([" a", "a ", "  "])("does not announce a result for %j, which is not searched for", (query) => {
  setup(query);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

describe("ProductSearchSelect after a failed search", () => {
  beforeEach(() => {
    mockError = "Search failed. Please try again.";
    mockRetry.mockClear();
  });
  afterEach(() => {
    mockError = null;
  });

  it("says so instead of claiming there is no such product", () => {
    setup("ob");
    expect(screen.queryByText("No products found")).toBeNull();
    expect(screen.getByText(mockError!)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Search failed. Please try again. Press Enter to search again.");
  });

  it("searches again on Try again, and on Enter without submitting the form", () => {
    const { onSubmit } = setup("ob");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(mockRetry).toHaveBeenCalledTimes(1);
    expect(press("Enter")).toBe(false);
    expect(mockRetry).toHaveBeenCalledTimes(2);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("ProductSearchSelect combobox", () => {
  it("is a named, collapsed combobox and does not open on focus", () => {
    setup();
    combobox().focus();
    expect(combobox()).toHaveAttribute("aria-expanded", "false");
    expect(combobox()).toHaveAttribute("aria-autocomplete", "list");
    expect(combobox()).toHaveAttribute("aria-controls");
    expect(screen.queryByText("Type at least 2 characters to search.")).toBeNull();
  });

  it("lists and announces the results without choosing one", () => {
    setup("ob");
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getAllByRole("option")).toHaveLength(2);
    expect(combobox()).toHaveAttribute("aria-expanded", "true");
    expect(combobox().getAttribute("aria-controls")).toBe(listbox.id);
    expect(highlighted()).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(/^2 products found/);
  });

  it("says when there are more matches than it lists", () => {
    mockTotal = 63;
    setup("ob");
    mockTotal = 2;
    const notice = "These are the best 2 of 63 matches. Add a word to narrow them down.";
    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(notice);
  });

  it("moves through the results with the arrow keys and wraps", () => {
    setup("ob");
    const [first, second] = screen.getAllByRole("option");
    press("ArrowDown");
    expect(highlighted()).toBe(first);
    expect(first).toHaveAttribute("aria-selected", "true");
    press("ArrowDown");
    expect(highlighted()).toBe(second);
    expect(first).toHaveAttribute("aria-selected", "false");
    press("ArrowDown");
    expect(highlighted()).toBe(first);
    press("ArrowUp");
    expect(highlighted()).toBe(second);
  });

  it("starts without a highlight again when the text changes", () => {
    setup("ob");
    press("ArrowDown");
    fireEvent.change(combobox(), { target: { value: "obs" } });
    expect(highlighted()).toBeNull();
  });

  it("picks with Enter without submitting, and hands focus to the control that replaced it", () => {
    const { onSelectSpy, onSubmit } = setup("ob");
    press("ArrowDown");
    press("ArrowDown");
    expect(press("Enter")).toBe(false);
    expect(onSelectSpy).toHaveBeenCalledWith(mockResults[1]);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("group", { name: "Product" })).toBeInTheDocument();

    const clear = screen.getByRole("button", { name: /^Clear selected product/ });
    expect(clear).toHaveFocus();
    fireEvent.click(clear);
    expect(onSelectSpy).toHaveBeenLastCalledWith(null);
    expect(combobox()).toHaveFocus();
  });

  it("uses Escape for the list, then the text, and only then leaves it to the dialog", () => {
    setup("ob");
    expect(press("Escape")).toBe(false);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(combobox()).toHaveValue("ob");
    expect(press("Escape")).toBe(false);
    expect(combobox()).toHaveValue("");
    expect(press("Escape")).toBe(true);
  });

  it("picks with the mouse", () => {
    const { onSelectSpy } = setup("ob");
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(onSelectSpy).toHaveBeenCalledWith(mockResults[0]);
  });
});

describe("a price that did not load", () => {
  const product = { ...mockResults[0], usd_price: null, price_unavailable: true };
  const show = (selectedProduct: ProductSearchResult, onSelect = jest.fn()) => {
    const view = render(<ProductSearchSelect selectedProduct={selectedProduct} onSelect={onSelect} />);
    return { ...view, onSelect };
  };
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("is not called a missing one, and is filled in when it arrives", async () => {
    (loadPrices as jest.Mock).mockResolvedValueOnce([product]).mockResolvedValue([mockResults[0]]);
    const { onSelect } = show(product);
    expect(screen.getByText("Price not loaded")).toBeInTheDocument();
    await act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(loadPrices).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => jest.advanceTimersByTimeAsync(5_000));
    expect(onSelect).toHaveBeenCalledWith(mockResults[0]);
  });

  it("is not asked for when there is none, or after the field is gone", async () => {
    (loadPrices as jest.Mock).mockReset();
    show(mockResults[1]).unmount();
    show(product).unmount();
    await act(async () => jest.advanceTimersByTimeAsync(60_000));
    expect(loadPrices).not.toHaveBeenCalled();
  });
});
