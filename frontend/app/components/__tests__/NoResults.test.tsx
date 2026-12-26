import { fireEvent, render, screen } from "@testing-library/react";
import NoResults from "../NoResults";

it("names the search that found nothing, and offers to clear it", () => {
  const onClearFilters = jest.fn();
  render(<NoResults query="zzz" onClearFilters={onClearFilters} />);
  expect(screen.getByRole("status")).toHaveTextContent("No products match “zzz”");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(onClearFilters).toHaveBeenCalledTimes(1);
});

it("moves a keyboard user to the search field, or to Filters where that is folded away", () => {
  render(
    <>
      <button data-filters-toggle>Filters</button>
      <input data-url-key="q" />
      <NoResults query="zzz" onClearFilters={jest.fn()} />
    </>
  );
  const filters = screen.getByRole("button", { name: "Filters" });
  const search = screen.getByRole("textbox");
  const clear = screen.getByRole("button", { name: "Clear filters" });
  // A tap or a click: the phone would open its keyboard.
  fireEvent.click(clear, { detail: 1 });
  expect(document.body).toHaveFocus();
  fireEvent.click(clear);
  expect(filters).toHaveFocus();
  // Not there on a wide screen.
  filters.blur();
  (filters as HTMLButtonElement).disabled = true;
  fireEvent.click(clear);
  expect(search).toHaveFocus();
});

it("blames the filters, not the spelling, when nothing was typed", () => {
  render(<NoResults query="" onClearFilters={jest.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent("No products match these filters");
  expect(screen.queryByText(/spelling/)).toBeNull();
});
