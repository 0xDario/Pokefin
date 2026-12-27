import { render } from "@testing-library/react";
import CancelledLoadRescue from "../CancelledLoadRescue";

const returned = jest.fn();
const onPageShow = (event: PageTransitionEvent) => returned(event.persisted);

beforeEach(() => {
  jest.useFakeTimers();
  returned.mockClear();
  window.addEventListener("pageshow", onPageShow);
});
afterEach(() => {
  window.removeEventListener("pageshow", onPageShow);
  Reflect.deleteProperty(window, "navigation");
  jest.useRealTimers();
});

function open() {
  const navigation = new EventTarget();
  Object.defineProperty(window, "navigation", { value: navigation, configurable: true });
  const view = render(<CancelledLoadRescue />);
  return { ...view, cancel: () => navigation.dispatchEvent(new Event("navigateerror")) };
}

it("tells Next that the page is back when the visitor stopped it from being left", () => {
  const { cancel } = open();
  cancel();
  // Next can be in the middle of changing the address.
  expect(returned).not.toHaveBeenCalled();
  cancel();
  jest.runAllTimers();
  expect(returned.mock.calls).toEqual([[true]]);
});

it("stops with the page, and does without the Navigation API", () => {
  const { cancel, unmount } = open();
  cancel();
  unmount();
  cancel();
  jest.runAllTimers();
  Reflect.deleteProperty(window, "navigation");
  render(<CancelledLoadRescue />);
  expect(returned).not.toHaveBeenCalled();
});
