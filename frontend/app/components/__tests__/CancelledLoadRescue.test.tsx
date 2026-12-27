import { render } from "@testing-library/react";
import { endLeaving, startLeaving } from "../../lib/leaving";
import CancelledLoadRescue, { giveBackUnlessLeft } from "../CancelledLoadRescue";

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
  endLeaving();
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

it("gives the page back when it is still here a while after the question, also when no browser says so", () => {
  render(<CancelledLoadRescue />);
  giveBackUnlessLeft();
  jest.advanceTimersByTime(3900);
  expect(returned).not.toHaveBeenCalled();
  // Asked again, and the time starts anew.
  giveBackUnlessLeft();
  jest.advanceTimersByTime(3900);
  expect(returned).not.toHaveBeenCalled();
  jest.runAllTimers();
  expect(returned.mock.calls).toEqual([[true]]);
});

it("gives it back once when the browser does say so", () => {
  const { cancel } = open();
  giveBackUnlessLeft();
  cancel();
  jest.runAllTimers();
  expect(returned).toHaveBeenCalledTimes(1);
});

it("leaves a page alone that was left", () => {
  giveBackUnlessLeft();
  jest.advanceTimersByTime(1000);
  window.dispatchEvent(new Event("pagehide"));
  jest.runAllTimers();
  expect(returned).not.toHaveBeenCalled();
});

it.each([
  ["after a tab that was to be closed", null],
  ["after a product that did not come", "/product/1"],
])("leaves the answer to a later press alone, %s", (_when, lost) => {
  if (lost) startLeaving(lost);
  giveBackUnlessLeft();
  jest.advanceTimersByTime(3700);
  startLeaving("/product/2");
  jest.runAllTimers();
  expect(returned).not.toHaveBeenCalled();
});

it("gives the page back after a second press on the link that is stuck", () => {
  startLeaving("/product/1");
  giveBackUnlessLeft();
  jest.advanceTimersByTime(1000);
  startLeaving("/product/1");
  jest.runAllTimers();
  expect(returned).toHaveBeenCalledTimes(1);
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
