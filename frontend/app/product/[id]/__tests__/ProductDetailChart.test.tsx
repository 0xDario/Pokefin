import { fireEvent, render, screen } from "@testing-library/react";

jest.mock("next/dynamic", () => () =>
  function Chart({ range }: { range: string }) {
    return <p>{`Chart ${range}`}</p>;
  }
);

import ProductDetailChart from "../ProductDetailChart";

const HISTORY = [1, 2].map((d) => ({ usd_price: d, recorded_at: `2026-09-0${d}T04:00:00` }));
const radio = (name: string) => screen.getByRole("radio", { name });

it("moves through the ranges with the arrow keys, as one Tab stop", () => {
  render(<ProductDetailChart history={HISTORY} maxDrawdown1Y={null} priceWithheld={false} />);
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });
  radio("3M").focus();

  for (const [key, range] of [
    ["ArrowRight", "6M"], ["ArrowDown", "1Y"], ["ArrowRight", "7D"], ["ArrowLeft", "1Y"], ["Home", "7D"], ["End", "1Y"], ["ArrowUp", "6M"],
  ]) {
    press(key);
    expect(radio(range)).toHaveFocus();
    expect(radio(range)).toBeChecked();
    expect(screen.getByText(`Chart ${range}`)).toBeInTheDocument();
    expect(screen.getAllByRole("radio").filter((el) => el.tabIndex === 0)).toEqual([radio(range)]);
  }
  press("a");
  expect(radio("6M")).toBeChecked();
});
