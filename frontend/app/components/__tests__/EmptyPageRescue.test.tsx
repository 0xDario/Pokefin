import { act, fireEvent, render, screen } from "@testing-library/react";
import EmptyPageRescue from "../EmptyPageRescue";

let mockPathname = "/market";
jest.mock("next/navigation", () => ({ usePathname: () => mockPathname }));
jest.mock("../ProductLoadingScreen", () => ({ ProductOutlineScreen: () => <p>outline</p> }));

const reload = jest.fn();
const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

/** The site after a navigation to `pathname`, with or without a page in it. */
function Site({ page }: { page: boolean }) {
  return (
    <>
      <EmptyPageRescue reload={reload} />
      {page && <main>Page</main>}
    </>
  );
}

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  reload.mockClear();
  mockPathname = "/market";
});

it("loads the page in full when a click ends on an empty one, and shows the outline of a product meanwhile", () => {
  const { rerender, container } = render(<Site page />);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  expect(reload).not.toHaveBeenCalled();
  wait(300);
  expect(reload).toHaveBeenCalledTimes(1);
  expect(container).toHaveTextContent("outline");
  wait(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

it("leaves a page alone that is there, also one that takes a moment", () => {
  const { rerender } = render(<Site page />);
  mockPathname = "/prices";
  rerender(<Site page />);
  wait(10_000);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(200);
  rerender(<Site page />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});

it("only judges the last of several quick clicks", () => {
  const { rerender } = render(<Site page />);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(200);
  mockPathname = "/prices";
  rerender(<Site page />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});

/** What a browser reports for a page that is back, and CancelledLoadRescue for a load that was stopped. */
const stopLoad = () => act(() => {
  window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
});

it("says that the page did not load when the visitor stays, and offers two ways to it", () => {
  const { rerender, container } = render(<Site page />);
  mockPathname = "/product/7";
  window.history.replaceState(null, "", "/product/7?from=set");
  rerender(<Site page={false} />);
  wait(300);
  stopLoad();
  expect(container).not.toHaveTextContent("outline");
  expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("This page has not loaded");
  expect(screen.getByRole("link", { name: "Open in a new tab" })).toHaveAttribute("href", `${window.location.origin}/product/7?from=set`);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reload).toHaveBeenCalledTimes(2);
});

it.each([["told of it", true], ["not told of it, as in Safari", false]])(
  "forgets a load that was stopped on the next page, %s",
  (_, told) => {
    const { rerender, container } = render(<Site page />);
    mockPathname = "/product/7";
    rerender(<Site page={false} />);
    wait(300);
    if (told) stopLoad();
    mockPathname = "/product/8";
    rerender(<Site page />);
    wait(10_000);
    stopLoad();
    expect(container.textContent).toBe("Page");
    expect(reload).toHaveBeenCalledTimes(1);
    // Back, and the page is still empty.
    mockPathname = "/product/7";
    rerender(<Site page={false} />);
    wait(300);
    expect(reload).toHaveBeenCalledTimes(2);
  }
);

it("checks an empty page again after a short look at another one", () => {
  const { rerender } = render(<Site page />);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(300);
  mockPathname = "/product/8";
  rerender(<Site page />);
  wait(100);
  mockPathname = "/product/7";
  rerender(<Site page={false} />);
  wait(300);
  expect(reload).toHaveBeenCalledTimes(2);
});

it("never reloads a page that came from the server, so it cannot go round in circles", () => {
  render(<Site page={false} />);
  wait(10_000);
  expect(reload).not.toHaveBeenCalled();
});
