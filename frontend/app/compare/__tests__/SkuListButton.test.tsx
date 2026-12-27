import { render, screen } from "@testing-library/react";
import SkuListButton from "../SkuListButton";
import type { MarketProduct } from "../marketProducts";
import { marketProduct } from "../testing/catalogue";

const withSku = marketProduct(1, "DRI", "booster_box");
const newProduct = (id: number): MarketProduct => ({ ...marketProduct(id, "DRI", "etb"), sku: null });
const notice = () => screen.queryByText(/no SKU yet/)?.textContent ?? null;

it("says how many products are missing from the list", () => {
  const { rerender } = render(<SkuListButton products={[withSku, newProduct(2), newProduct(3)]} />);
  expect(notice()).toBe("2 new products have no SKU yet and are not in the list.");
  rerender(<SkuListButton products={[withSku, newProduct(2)]} />);
  expect(notice()).toBe("1 new product has no SKU yet and is not in the list.");
});

it("says nothing when every product has a SKU, or before the products are here", () => {
  const { rerender } = render(<SkuListButton products={[withSku]} />);
  expect(notice()).toBeNull();
  rerender(<SkuListButton products={null} />);
  expect(notice()).toBeNull();
});
