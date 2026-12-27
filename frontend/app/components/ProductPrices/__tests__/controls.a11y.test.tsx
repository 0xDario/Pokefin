import { fireEvent, render, screen, within } from "@testing-library/react";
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
  render(<CurrencySelector />);
  const group = screen.getByRole("group", { name: "Currency" });
  expect(within(group).getByRole("button", { name: /USD/ })).toBeInTheDocument();
  expect(within(group).getByRole("button", { name: /CAD/ })).toBeInTheDocument();
});

it("names the chart ranges once, without a label that points at nothing", () => {
  const { container } = render(<ChartTimeframeButtons selected="1M" onChange={noop} />);
  expect(screen.getByRole("radiogroup", { name: "Chart timeframe" })).toBeInTheDocument();
  expect(container.querySelector("label")).toBeNull();
});

it("moves the choice of the chart range with the arrow keys, as one Tab stop", () => {
  const onChange = jest.fn();
  const { rerender } = render(<ChartTimeframeButtons selected="3M" onChange={onChange} />);
  const radio = (name: string) => screen.getByRole("radio", { name });
  expect(screen.getAllByRole("radio").filter((el) => el.tabIndex === 0)).toEqual([radio("3M")]);
  // False: the page does not scroll away.
  expect(fireEvent.keyDown(radio("3M"), { key: "ArrowRight" })).toBe(false);
  expect(onChange).toHaveBeenLastCalledWith("6M");
  expect(radio("6M")).toHaveFocus();
  rerender(<ChartTimeframeButtons selected="6M" onChange={onChange} />);
  expect(screen.getAllByRole("radio").filter((el) => el.tabIndex === 0)).toEqual([radio("6M")]);
  fireEvent.keyDown(radio("6M"), { key: "End" });
  expect(onChange).toHaveBeenLastCalledWith("1Y");
  expect(fireEvent.keyDown(radio("1Y"), { key: "Tab" })).toBe(true);
});

it.each(["altKey", "ctrlKey", "metaKey"])("leaves the browser its shortcuts with %s, such as Back", (modifier) => {
  const onChange = jest.fn();
  render(<ChartTimeframeButtons selected="6M" onChange={onChange} />);
  // True: the browser gets the key.
  expect(fireEvent.keyDown(screen.getByRole("radio", { name: "6M" }), { key: "ArrowLeft", [modifier]: true })).toBe(true);
  expect(onChange).not.toHaveBeenCalled();
});

it("names the sort and view buttons as groups", () => {
  render(
    <SortControls sortKey="price" sortDirection="desc"
      chartTimeframe="7D" viewMode="flat" onSortChange={noop} onViewModeChange={noop} />
  );
  expect(within(screen.getByRole("group", { name: "Sort by" })).getAllByRole("button")).toHaveLength(4);
  expect(within(screen.getByRole("group", { name: "View" })).getAllByRole("button")).toHaveLength(3);
});

it("names the search field", () => {
  const { rerender } = render(<SearchInput value="" onChange={noop} onEnter={noop} />);
  expect(screen.getByRole("textbox", { name: "Search products" })).toBeInTheDocument();
  rerender(<SearchInput value="" onChange={noop} onEnter={noop} ariaLabel="Find a set" />);
  expect(screen.getByRole("textbox", { name: "Find a set" })).toBeInTheDocument();
});
