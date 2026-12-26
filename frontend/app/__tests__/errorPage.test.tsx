import { fireEvent, render, screen } from "@testing-library/react";
import ErrorPage from "../error";

afterEach(() => {
  jest.restoreAllMocks();
  sessionStorage.clear();
});

// Next renders a new error page when a retry fails, often after loading the page from the start.
it("asks the server again, and says so when that did not help", () => {
  const retry = jest.fn();
  const first = render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We could not load this page.");
  expect(screen.getByRole("button", { name: "Try again" })).not.toHaveFocus();
  expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
  first.unmount();

  const second = render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We still could not load this page.");
  expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
  second.unmount();

  // An error on the page an hour later starts over.
  jest.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
  render(<ErrorPage error={new Error("down")} retry={retry} />);
  expect(screen.getByRole("status")).toHaveTextContent("We could not load this page.");
});

// React keeps the failure, so asking the server again would show this page again.
it("loads the page from the start at the first press when a script did not load", () => {
  // What jsdom says when asked to load a page.
  const reload = jest.spyOn(console, "error").mockImplementation(() => {});
  const retry = jest.fn();
  const error = Object.assign(new Error("Failed to load chunk /_next/static/chunks/a.js"), { name: "ChunkLoadError" });
  render(<ErrorPage error={error} retry={retry} />);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(retry).not.toHaveBeenCalled();
  expect(String(reload.mock.calls[0]?.[0])).toMatch(/navigation/);
});
