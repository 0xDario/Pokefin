import { act, fireEvent, render, screen } from "@testing-library/react";
import SessionUnavailable from "../SessionUnavailable";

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
