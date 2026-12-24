import { fireEvent, render, screen } from "@testing-library/react";
import NoResults from "../NoResults";

it("names the search that found nothing, and offers to clear it", () => {
  const onClearFilters = jest.fn();
  render(<NoResults query="zzz" onClearFilters={onClearFilters} />);
  expect(screen.getByRole("status")).toHaveTextContent("No products match “zzz”");
  fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
  expect(onClearFilters).toHaveBeenCalledTimes(1);
});

it("blames the filters, not the spelling, when nothing was typed", () => {
  render(<NoResults query="" onClearFilters={jest.fn()} />);
  expect(screen.getByRole("status")).toHaveTextContent("No products match these filters");
  expect(screen.queryByText(/spelling/)).toBeNull();
});
