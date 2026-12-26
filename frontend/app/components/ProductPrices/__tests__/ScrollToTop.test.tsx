import { fireEvent, render, screen } from "@testing-library/react";
import ScrollToTop from "../shared/ScrollToTop";

const setScrollY = (value: number) =>
  Object.defineProperty(window, "scrollY", { value, configurable: true });

afterEach(() => setScrollY(0));

it("is out of reach while it is faded out, and usable once the page is scrolled", () => {
  render(<ScrollToTop />);
  const button = screen.getByRole("button", { name: "Scroll to top" });
  expect(button).toHaveAttribute("inert");
  // aria-hidden would leave an unnamed stop in the tab order.
  expect(button).not.toHaveAttribute("aria-hidden");

  setScrollY(400);
  fireEvent.scroll(window);
  expect(button).not.toHaveAttribute("inert");
});

it.each([
  [false, "smooth"],
  [true, "auto"],
])("takes the keyboard to the top as well (reduced motion: %s)", (reduced, behavior) => {
  window.matchMedia = jest.fn().mockReturnValue({ matches: reduced });
  window.scrollTo = jest.fn();
  setScrollY(400);
  render(
    <main>
      <h1>Price Catalog</h1>
      <ScrollToTop />
    </main>
  );
  fireEvent.click(screen.getByRole("button", { name: "Scroll to top" }));
  expect(window.scrollTo).toHaveBeenCalledWith({ top: 0, behavior });
  expect(screen.getByRole("heading")).toHaveFocus();
});
