import { fireEvent, render, screen } from "@testing-library/react";
import ErrorPage from "../error";

afterEach(() => jest.restoreAllMocks());

// Next renders a new error page when a retry fails, often after loading the page from the start.
it("asks the server again, and says so when that did not help", () => {
  const retry = jest.fn();
  const first = render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We could not load this page.");
  expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
  first.unmount();

  const second = render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We still could not load this page.");
  second.unmount();

  // An error on the page an hour later starts over.
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
  render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We could not load this page.");
});
