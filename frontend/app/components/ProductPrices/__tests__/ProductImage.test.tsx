import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ProductImage from "../shared/ProductImage";

const SRC = "https://abc.supabase.co/storage/v1/object/public/products/42.jpg";

describe("ProductImage in the browser (review F069)", () => {
  it("priority: never shows the placeholder and does not throw", () => {
    // next/image throws in non-production builds on preload + loading="lazy",
    // so this render also proves loading is unset for the priority image.
    render(<ProductImage imageUrl={SRC} productName="Hero" priority />);
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(screen.getByAltText("Hero")).toHaveClass("opacity-100");
  });

  it("priority: visible on a grey shape while it downloads, which goes once it has loaded", async () => {
    render(<ProductImage imageUrl={SRC} productName="Hero" priority />);
    const hero = screen.getByAltText("Hero");
    expect(hero).toHaveClass("opacity-100", "from-slate-200");
    fireEvent.load(hero);
    await waitFor(() => expect(hero).not.toHaveClass("from-slate-200"));
    expect(hero).toHaveClass("opacity-100");
  });

  it("default: hidden behind the pulse until onLoad, then visible", async () => {
    render(<ProductImage imageUrl={SRC} productName="Card" />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.getByAltText("Card")).toHaveClass("opacity-0");
    fireEvent.load(screen.getByAltText("Card"));
    // next/image calls the user onLoad after a resolved promise.
    await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
    expect(screen.getByAltText("Card")).toHaveClass("opacity-100");
  });

  it("thumbnail falls back to the original, then to the placeholder", () => {
    render(<ProductImage imageUrl={SRC} productName="Sibling" preferThumbnail />);
    const thumb = screen.getByAltText("Sibling");
    expect(thumb.getAttribute("src")).toMatch(/42_thumb\.webp$/);
    fireEvent.error(thumb);
    const original = screen.getByAltText("Sibling");
    expect(original.getAttribute("src")).toMatch(/42\.jpg$/);
    fireEvent.error(original);
    expect(screen.getByText("No Image")).toBeInTheDocument();
    // It names a link, as the picture did.
    expect(screen.getByRole("img", { name: "Sibling" })).toBeInTheDocument();
  });
});
