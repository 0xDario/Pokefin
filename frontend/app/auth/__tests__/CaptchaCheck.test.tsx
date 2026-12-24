import { act, fireEvent, render, screen } from "@testing-library/react";

type Props = {
  options?: { size?: string };
  onSuccess: (t: string) => void;
  onError: () => void;
  onBeforeInteractive: () => void;
  scriptOptions: { id: string; onError: () => void };
};
let widget: Props;
let mounts = 0;
jest.mock("@marsidev/react-turnstile", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  return {
    Turnstile: (props: Props) => {
      React.useEffect(() => { mounts += 1; }, []);
      React.useEffect(() => { widget = props; });
      return null;
    },
  };
});

import CaptchaCheck, { CAPTCHA_PATIENCE_MS } from "../CaptchaCheck";

const onToken = jest.fn();
beforeEach(() => {
  jest.useFakeTimers();
  onToken.mockReset();
  mounts = 0;
});
afterEach(() => jest.useRealTimers());

const wait = (ms: number) => act(() => { jest.advanceTimersByTime(ms); });

it.each([
  [224, "compact"],
  [299, "compact"],
  [300, undefined],
])("asks for a box that fits a space of %i px", (width, size) => {
  const space = jest.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
  render(<CaptchaCheck onToken={onToken} />);
  expect(widget.options?.size).toBe(size);
  space.mockRestore();
});

it("says nothing when the check passes at once", () => {
  render(<CaptchaCheck onToken={onToken} />);
  act(() => widget.onSuccess("t1"));
  wait(60_000);
  expect(onToken).toHaveBeenLastCalledWith("t1");
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("explains the wait, then offers a way out when nothing answers", () => {
  render(<CaptchaCheck onToken={onToken} />);
  wait(2_000);
  expect(screen.getByRole("status")).toHaveTextContent("Checking");
  wait(CAPTCHA_PATIENCE_MS);
  expect(screen.getByRole("alert")).toHaveTextContent("could not load");
});

it("does not hurry a visitor who has to click something", () => {
  render(<CaptchaCheck onToken={onToken} />);
  act(() => widget.onBeforeInteractive());
  wait(CAPTCHA_PATIENCE_MS * 5);
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each([
  ["the script is blocked", () => widget.scriptOptions.onError()],
  ["the check reports an error", () => widget.onError()],
])("can be tried again when %s", (_name, fail) => {
  const script = document.createElement("script");
  script.id = "cf-turnstile-script";
  document.head.append(script);
  render(<CaptchaCheck onToken={onToken} />);
  act(fail);
  expect(screen.getByRole("alert")).toHaveTextContent("ad blocker");
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(screen.queryByRole("alert")).toBeNull();
  // Only without its tag is the script requested again.
  expect(document.getElementById("cf-turnstile-script")).toBeNull();
  expect(mounts).toBe(2);
  act(() => widget.onSuccess("t2"));
  expect(onToken).toHaveBeenLastCalledWith("t2");
});
