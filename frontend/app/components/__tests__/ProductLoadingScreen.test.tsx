import { act, fireEvent, render, screen } from "@testing-library/react";

let mockPending = false;
jest.mock("next/link", () => ({
  __esModule: true,
  useLinkStatus: () => ({ pending: mockPending }),
}));

import ProductLoadingScreen from "../ProductLoadingScreen";

afterEach(() => {
  mockPending = false;
  jest.useRealTimers();
});

it("shows nothing while the link has not been clicked", () => {
  render(<ProductLoadingScreen />);
  expect(screen.queryByText("Loading product…")).toBeNull();
});

it("covers the page while the product is on its way, and does not start over when tapped", () => {
  mockPending = true;
  const onLinkClick = jest.fn();
  const { container, rerender } = render(
    <div onClick={onLinkClick}>
      <ProductLoadingScreen />
    </div>
  );
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("Loading product…");
  expect(container).not.toContainElement(status);
  fireEvent.click(status);
  expect(onLinkClick).not.toHaveBeenCalled();
  expect(document.documentElement).toHaveAttribute("data-pf-scroll-lock");

  mockPending = false;
  rerender(<div onClick={onLinkClick}><ProductLoadingScreen key="again" /></div>);
  expect(screen.queryByRole("status")).toBeNull();
  expect(document.documentElement).not.toHaveAttribute("data-pf-scroll-lock");
});

it("puts what it covers out of reach, and gives it back when the product does not come", () => {
  jest.useFakeTimers();
  const page = () => (
    <>
      <main>
        <a href="#product">
          Booster Box <ProductLoadingScreen />
        </a>
      </main>
      <footer>
        <p>Privacy</p>
      </footer>
    </>
  );
  const { rerender } = render(page());
  const link = screen.getByRole("link");
  const covered = [screen.getByRole("main"), screen.getByRole("contentinfo")];
  link.focus();
  mockPending = true;
  rerender(page());
  // A product that is there at once shows no screen.
  for (const part of covered) expect(part.inert).toBeFalsy();
  act(() => jest.advanceTimersByTime(120));
  for (const part of covered) expect(part.inert).toBe(true);

  // Which takes the focus away in a browser.
  link.blur();
  mockPending = false;
  rerender(page());
  for (const part of covered) expect(part.inert).toBe(false);
  expect(link).toHaveFocus();
});
