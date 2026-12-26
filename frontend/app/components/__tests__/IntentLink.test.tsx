import { act, fireEvent, render, screen } from "@testing-library/react";
import type { MouseEvent as ReactMouseEvent } from "react";
import { pointer } from "../../lib/testing/pointer";
import IntentLink, { INTENT_DWELL_MS, resetIntentPrefetchForTests } from "../IntentLink";

const mockPrefetch = jest.fn();
jest.mock("next/navigation", () => ({
  useRouter: () => ({ prefetch: mockPrefetch, push: jest.fn(), replace: jest.fn() }),
}));

const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

type Handlers = { onPointerEnter?: () => void; onClick?: (event: ReactMouseEvent) => void };

function renderLink(props: Handlers = {}) {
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
  pointer("pointerover", renderLink());
  wait(INTENT_DWELL_MS - 1);
  expect(mockPrefetch).not.toHaveBeenCalled();
  wait(1);
  expect(mockPrefetch.mock.calls).toEqual([["/product/7"]]);
});

it("ignores a pointer that only passes over it", () => {
  const link = renderLink();
  pointer("pointerover", link);
  wait(40);
  pointer("pointerout", link);
  wait(200);
  expect(mockPrefetch).not.toHaveBeenCalled();
});

it("prefetches a link only once", () => {
  const link = renderLink();
  for (let i = 0; i < 2; i += 1) {
    pointer("pointerover", link);
    wait(200);
    pointer("pointerout", link);
  }
  expect(mockPrefetch).toHaveBeenCalledTimes(1);
});

// The click would come before the answer, and an answer that is lost would
// leave an empty page.
it("does not prefetch for a finger, a press, the keyboard focus, or a click that has come already", () => {
  const link = renderLink({ onClick: (event) => event.preventDefault() });
  pointer("pointerover", link, "touch");
  pointer("pointerdown", link, "touch");
  fireEvent.focus(link);
  wait(1000);
  pointer("pointerover", link);
  wait(40);
  pointer("pointerdown", link);
  fireEvent.click(link);
  wait(1000);
  expect(mockPrefetch).not.toHaveBeenCalled();
});

it("still runs the caller's own handlers", () => {
  const onPointerEnter = jest.fn();
  const onClick = jest.fn((event: ReactMouseEvent) => event.preventDefault());
  const link = renderLink({ onPointerEnter, onClick });
  pointer("pointerover", link);
  fireEvent.click(link);
  expect(onPointerEnter).toHaveBeenCalledTimes(1);
  expect(onClick).toHaveBeenCalledTimes(1);
});
