import { atAskedAddress, endLeaving, isLeaving, startLeaving } from "../leaving";
import { onRouterTransitionStart } from "../../../instrumentation-client";

const goTo = (address: string) => window.history.replaceState(null, "", address);
beforeEach(() => {
  endLeaving();
  goTo("/prices?q=box");
});

it("is told by Next when a navigation starts", () => {
  expect(isLeaving()).toBe(false);
  onRouterTransitionStart("/product/3", "push");
  expect(isLeaving()).toBe(true);
  expect(atAskedAddress()).toBeNull();
  goTo("/product/3");
  expect(atAskedAddress()).toMatchObject({ opensAtTop: true });
});

it("gives up a page that never came", () => {
  startLeaving("/market");
  const now = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
  expect(isLeaving()).toBe(false);
  now.mockRestore();
});

it.each([["/prices", true], ["/prices?q=box", false], ["/prices#top", false]])(
  "knows whether %s opens at the top",
  (href, opensAtTop) => {
    startLeaving(href);
    goTo(href);
    expect(atAskedAddress()).toMatchObject({ opensAtTop });
  }
);
