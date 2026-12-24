import { render, screen } from "@testing-library/react";
import ProductSearchSelect from "../shared/ProductSearchSelect";
import type { ProductSearchResult } from "../types";

jest.mock("../hooks", () => ({
  useProductSearch: () => ({
    searchQuery: "",
    setSearchQuery: jest.fn(),
    results: [],
    loading: false,
    error: null,
  }),
}));

function renderSelected(usd_price: number | null) {
  const product: ProductSearchResult = {
    id: 1,
    usd_price,
    image_url: null,
    variant: null,
    sets: { name: "Test Set", code: "TST" },
    product_types: { name: "booster_box", label: "Booster Box" },
  };
  render(<ProductSearchSelect onSelect={jest.fn()} selectedProduct={product} />);
}

describe("ProductSearchSelect price", () => {
  it("groups thousands", () => {
    renderSelected(1649.99);
    expect(screen.getByText("Current: $1,649.99")).toBeInTheDocument();
  });

  it("does not put a dollar sign in front of a missing price", () => {
    renderSelected(null);
    expect(screen.getByText("Current: N/A")).toBeInTheDocument();
  });
});
