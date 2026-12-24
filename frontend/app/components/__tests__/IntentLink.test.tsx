import { act, fireEvent, render, screen } from "@testing-library/react";
import IntentLink, { INTENT_DWELL_MS, resetIntentPrefetchForTests } from "../IntentLink";

const mockPrefetch = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: mockPrefetch, push: jest.fn(), replace: jest.fn() }),
}));

const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

function renderLink(props: { onMouseEnter?: () => void } = {}) {
  render(
    <IntentLink href="/product/7" className="card" data-anchor-link="" {...props}>
      Seven
    </IntentLink>
  );
  return screen.getByRole("link", { name: "Seven" });
}

beforeAll(() => jest.useFakeTimers());
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  jest.clearAllMocks();
  resetIntentPrefetchForTests();
});

it("renders a plain link and fetches nothing by itself", () => {
  const link = renderLink();
  wait(1000);
  expect(link.tagName).toBe("A");
  expect(link).toHaveAttribute("href", "/product/7");
  expect(link).toHaveClass("card");
  expect(link).toHaveAttribute("data-anchor-link");
  expect(mockPrefetch).not.toHaveBeenCalled();
});

it("prefetches once the pointer has rested on it", () => {
  fireEvent.mouseEnter(renderLink());
  wait(INTENT_DWELL_MS - 1);
  expect(mockPrefetch).not.toHaveBeenCalled();
  wait(1);
  expect(mockPrefetch.mock.calls).toEqual([["/product/7"]]);
});

it("ignores a pointer that only passes over it", () => {
  const link = renderLink();
  fireEvent.mouseEnter(link);
  wait(40);
  fireEvent.mouseLeave(link);
  wait(200);
  expect(mockPrefetch).not.toHaveBeenCalled();
});

it.each([
  ["focus", fireEvent.focus],
  ["press", fireEvent.pointerDown],
])("prefetches at once on %s, and only once", (_label, trigger) => {
  const link = renderLink();
  trigger(link);
  expect(mockPrefetch.mock.calls).toEqual([["/product/7"]]);

  fireEvent.mouseEnter(link);
  wait(200);
  fireEvent.focus(link);
  fireEvent.pointerDown(link);
  expect(mockPrefetch).toHaveBeenCalledTimes(1);
});

it("still runs the caller's own handler", () => {
  const onMouseEnter = jest.fn();
  fireEvent.mouseEnter(renderLink({ onMouseEnter }));
  expect(onMouseEnter).toHaveBeenCalledTimes(1);
});
