import { fireEvent, render, screen } from "@testing-library/react";

let mockPending = false;
jest.mock("next/link", () => ({
  __esModule: true,
  useLinkStatus: () => ({ pending: mockPending }),
}));

import ProductLoadingScreen from "../ProductLoadingScreen";

afterEach(() => {
  mockPending = false;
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
