import { act, fireEvent, render, screen } from "@testing-library/react";

let mockTooMany = false;
jest.mock("../../context/AuthContext", () => ({ useAuth: () => ({ tooManyRequests: mockTooMany }) }));

import SessionUnavailable from "../SessionUnavailable";

it.each([
  [false, "We couldn't confirm that you're signed in. Check your connection and try again."],
  [true, "Too many requests. Please wait a minute and try again."],
])("says what helps (too many requests: %s)", (tooMany, text) => {
  mockTooMany = tooMany;
  render(<SessionUnavailable onRetry={jest.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent(text);
});

it("keeps the keyboard on Try again while it tries, and tries once at a time", async () => {
  let finish = () => {};
  const onRetry = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  render(<SessionUnavailable onRetry={onRetry} />);
  const button = screen.getByRole("button", { name: "Try again" });
  expect(screen.getByRole("main")).toContainElement(button);
  button.focus();
  fireEvent.click(button);
  expect(button).toHaveTextContent("Retrying…");
  expect(button).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button);
  expect(onRetry).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(button).toHaveTextContent("Try again");
  expect(button).toHaveFocus();
});
