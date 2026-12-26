import { act, render, screen } from "@testing-library/react";
import ResultCount from "../ResultCount";

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));

it("reads out a new count once the visitor stops typing", () => {
  const { rerender } = render(<ResultCount count={327} />);
  const status = screen.getByRole("status");
  wait(5000);
  // The count the page opened with is no news.
  expect(status).toBeEmptyDOMElement();

  rerender(<ResultCount count={40} />);
  expect(screen.getByText("Found 40 products")).toBeInTheDocument();
  wait(400);
  rerender(<ResultCount count={6} />);
  expect(screen.getByText("Found 6 products")).toBeInTheDocument();
  wait(700);
  expect(status).toBeEmptyDOMElement();
  wait(100);
  expect(status).toHaveTextContent(/^6 products found$/);

  rerender(<ResultCount count={1} />);
  wait(800);
  expect(status).toHaveTextContent(/^1 product found$/);
});

it("leaves an empty result to the message about it, and reads out the way back", () => {
  const { rerender } = render(<ResultCount count={327} />);
  rerender(<ResultCount count={0} />);
  wait(800);
  expect(screen.getByText("Found 0 products")).toBeInTheDocument();
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
  rerender(<ResultCount count={327} />);
  wait(800);
  expect(screen.getByRole("status")).toHaveTextContent("327 products found");
});
