import { atAskedAddress, endLeaving, isLeaving, keepPlaces, placeMissed, rememberPlace, startLeaving } from "../leaving";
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

describe("the place on a page that was left", () => {
  const LIST = 160_000;
  const PRODUCT = 3_800;
  const page = (href: string, height: number) => {
    goTo(href);
    Object.defineProperty(document.documentElement, "scrollHeight", { value: height, configurable: true });
  };
  const scrollTo = (y: number) => {
    Object.defineProperty(window, "scrollY", { value: y, configurable: true });
    rememberPlace();
  };
  /** From the list at `y` to a product, and to the address of the list again. */
  const goAndComeBack = (y: number) => {
    page("/prices", LIST);
    scrollTo(y);
    onRouterTransitionStart("/product/3", "push");
    page("/product/3", PRODUCT);
    endLeaving();
    scrollTo(0);
    goTo("/prices");
    onRouterTransitionStart("/prices", "traverse");
  };
  const END = PRODUCT - window.innerHeight;
  afterEach(() => {
    endLeaving();
    scrollTo(0);
    Reflect.deleteProperty(document.documentElement, "scrollHeight");
  });

  it("is given after Back when the page before was too short for the browser", () => {
    goAndComeBack(9000);
    expect(placeMissed()).toBe(0);
    scrollTo(END);
    expect(atAskedAddress()).toMatchObject({ isBack: true, opensAtTop: false });
    expect(placeMissed()).toBe(9000);
    // Nothing happens at first, so the visitor scrolls.
    scrollTo(700);
    expect(placeMissed()).toBe(9000);
    endLeaving();
    expect(placeMissed()).toBe(0);
  });

  it("is left to the browser when that could go there: the address can be in the history twice", () => {
    goAndComeBack(9000);
    scrollTo(100);
    expect(placeMissed()).toBe(0);
  });

  it("is not needed after a link", () => {
    goAndComeBack(9000);
    onRouterTransitionStart("/market", "push");
    scrollTo(END);
    expect(placeMissed()).toBe(0);
  });

  it("is known to the next document, and forgotten where the browser stores nothing", () => {
    const openedAnew = (): number => {
      let missed = -1;
      jest.isolateModules(() => {
        const next = jest.requireActual<typeof import("../leaving")>("../leaving");
        page("/product/3", PRODUCT);
        goTo("/prices");
        next.startLeaving("/prices", true);
        Object.defineProperty(window, "scrollY", { value: END, configurable: true });
        missed = next.placeMissed();
      });
      return missed;
    };
    goAndComeBack(9000);
    keepPlaces();
    expect(openedAnew()).toBe(9000);
    const refused = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    const spies = [jest.spyOn(Storage.prototype, "getItem"), jest.spyOn(Storage.prototype, "setItem")];
    for (const spy of spies) spy.mockImplementation(refused);
    expect(keepPlaces).not.toThrow();
    expect(openedAnew()).toBe(0);
    for (const spy of spies) spy.mockRestore();
    window.sessionStorage.setItem("pokefin.places", "5");
    expect(openedAnew()).toBe(0);
    window.sessionStorage.clear();
  });

  it("is known under new filters too, which change the address and scroll nothing", () => {
    page("/prices", LIST);
    scrollTo(9000);
    goTo("/prices?q=tin");
    onRouterTransitionStart("/product/3", "push");
    page("/product/3", PRODUCT);
    endLeaving();
    goTo("/prices?q=tin");
    onRouterTransitionStart("/prices?q=tin", "traverse");
    scrollTo(END);
    expect(placeMissed()).toBe(9000);
  });
});
