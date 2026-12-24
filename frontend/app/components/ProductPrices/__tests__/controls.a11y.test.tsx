import { render, screen, within } from "@testing-library/react";
import AgeFilter from "../controls/AgeFilter";
import ChartTimeframeButtons from "../controls/ChartTimeframeButtons";
import CurrencySelector from "../controls/CurrencySelector";
import GenerationFilter from "../controls/GenerationFilter";
import ProductTypeFilter from "../controls/ProductTypeFilter";
import SearchInput from "../controls/SearchInput";
import SortControls from "../controls/SortControls";

const noop = () => {};
const generation = <GenerationFilter selectedGeneration="all" availableGenerations={["SV"]} onChange={noop} />;

it.each([
  ["Generation", generation],
  ["Product Type", <ProductTypeFilter key="t" selectedProductType="all" availableProductTypes={[]} onChange={noop} />],
  ["Min Age", <AgeFilter key="a" selectedAgeFilter="all" options={[{ label: "All", value: "all" }]} onChange={noop} />],
])("the %s label names its select", (name, element) => {
  render(element);
  expect(screen.getByLabelText(name)).toBe(screen.getByRole("combobox"));
});

it("gives two filters on one page different ids", () => {
  render(
    <>
      {generation}
      {generation}
    </>
  );
  const [a, b] = screen.getAllByRole("combobox");
  expect(a.id).not.toBe("");
  expect(a.id).not.toBe(b.id);
});

it("names the currency buttons as a group", () => {
  render(<CurrencySelector selectedCurrency="USD" exchangeRate={1.36} exchangeRateLoading={false} onChange={noop} />);
  const group = screen.getByRole("group", { name: "Currency" });
  expect(within(group).getByRole("button", { name: /USD/ })).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: /CAD/ })).toBeInTheDocument();
});

it("names the chart ranges once, without a label that points at nothing", () => {
  const { container } = render(<ChartTimeframeButtons selected="1M" onChange={noop} />);
  expect(screen.getByRole("radiogroup", { name: "Chart timeframe" })).toBeInTheDocument();
  expect(container.querySelector("label")).toBeNull();
});

it("names the sort and view buttons as groups", () => {
  render(
    <SortControls sortKey="price" sortDirection="desc" viewMode="flat" onSortChange={noop} onViewModeChange={noop} />
  );
  expect(within(screen.getByRole("group", { name: "Sort by" })).getAllByRole("button")).toHaveLength(3);
  expect(within(screen.getByRole("group", { name: "View" })).getAllByRole("button")).toHaveLength(3);
});

it("names the search field", () => {
  const { rerender } = render(<SearchInput value="" onChange={noop} />);
  expect(screen.getByRole("textbox", { name: "Search products" })).toBeInTheDocument();
  rerender(<SearchInput value="" onChange={noop} ariaLabel="Find a set" />);
  expect(screen.getByRole("textbox", { name: "Find a set" })).toBeInTheDocument();
});
