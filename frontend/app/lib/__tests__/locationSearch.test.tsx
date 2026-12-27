import { act, render, renderHook, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  createDebouncedSearchWriter,
  holdAddressWrites,
  releaseAddressWrites,
  replaceOwnedSearchParams,
  reportRouterSearch,
  resetLocationSearchForTests,
  useLocationSearch,
  useNavigationCount,
  watchLinkClicks,
} from "../locationSearch";

const OWNED = ["gen", "q"] as const;

function Probe() {
  return <span data-testid="search">{`[${useLocationSearch()}]`}</span>;
}

beforeEach(() => {
  jest.useRealTimers();
  window.history.replaceState(null, "", "/prices");
  resetLocationSearchForTests();
});

describe("useLocationSearch", () => {
  it("renders the server snapshot (empty) in SSR even when the URL has a query", () => {
    window.history.replaceState(null, "", "/prices?q=abc");
    expect(renderToString(<Probe />)).toContain("[]");
  });

  it("returns the real query string on the client", () => {
    window.history.replaceState(null, "", "/prices?q=abc");
    render(<Probe />);
    expect(screen.getByTestId("search")).toHaveTextContent("[?q=abc]");
  });

  it("re-reads the URL on popstate", () => {
    const { result } = renderHook(() => useLocationSearch());
    act(() => {
      window.history.pushState(null, "", "/prices?gen=XY");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(result.current).toBe("?gen=XY");
  });

  it("re-reads the URL when the App Router reports a navigation, and not before", () => {
    const { result } = renderHook(() => useLocationSearch());
    // Next.js's own history writes fire no event.
    window.history.pushState(null, "", "/prices?gen=XY");
    expect(result.current).toBe("");
    act(() => reportRouterSearch("gen=XY"));
    expect(result.current).toBe("?gen=XY");
  });

  it("ignores App Router echoes of our own writes, even out of order", () => {
    const { result } = renderHook(() => useLocationSearch());
    act(() => {
      replaceOwnedSearchParams("q=a", OWNED);
      replaceOwnedSearchParams("q=ab", OWNED);
    });
    expect(result.current).toBe("?q=ab");

    // The restore for the first write commits late and Next.js's
    // HistoryUpdater puts the older URL back in the address bar.
    act(() => {
      window.history.replaceState({ __NA: true }, "", "/prices?q=a");
      reportRouterSearch("q=a");
    });
    expect(result.current).toBe("?q=ab");

    act(() => {
      window.history.replaceState({ __NA: true }, "", "/prices?q=ab");
      reportRouterSearch("q=ab");
    });
    expect(result.current).toBe("?q=ab");
  });
});

describe("replaceOwnedSearchParams", () => {
  it("replaces owned keys, keeps foreign keys and the hash", () => {
    window.history.replaceState(null, "", "/prices?utm_source=news&q=old#top");
    const spy = jest.spyOn(window.history, "replaceState");

    expect(replaceOwnedSearchParams("gen=XY", OWNED)).toBe(true);

    expect(spy).toHaveBeenCalledWith(null, "", "/prices?utm_source=news&gen=XY#top");
    expect(window.location.search).toBe("?utm_source=news&gen=XY");
    spy.mockRestore();
  });

  it("drops the '?' entirely when nothing is left", () => {
    window.history.replaceState(null, "", "/prices?q=old");
    replaceOwnedSearchParams("", OWNED);
    expect(window.location.pathname + window.location.search).toBe("/prices");
  });

  it("is a no-op (no history write) when the URL already matches", () => {
    window.history.replaceState(null, "", "/prices?gen=XY");
    const spy = jest.spyOn(window.history, "replaceState");
    expect(replaceOwnedSearchParams("gen=XY", OWNED)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("createDebouncedSearchWriter", () => {
  beforeEach(() => jest.useFakeTimers());

  it("writes once, after the quiet period, with the last value", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    const spy = jest.spyOn(window.history, "replaceState");
    writer.schedule("q=a");
    writer.schedule("q=al");
    writer.schedule("q=alp");
    jest.advanceTimersByTime(249);
    expect(spy).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?q=alp");
    spy.mockRestore();
  });

  it("cancel() drops the pending write", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    writer.schedule("q=a");
    writer.cancel();
    jest.advanceTimersByTime(1000);
    expect(window.location.search).toBe("");
  });

  it("drops the write when a navigation happened before it fired", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    writer.schedule("q=a");
    window.history.pushState(null, "", "/prices?gen=XY"); // a <Link>
    reportRouterSearch("gen=XY");
    jest.advanceTimersByTime(1000);
    expect(window.location.search).toBe("?gen=XY");
  });

  it("waits while the page renews itself, and then writes the last value once", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    const spy = jest.spyOn(window.history, "replaceState");
    holdAddressWrites();
    writer.schedule("q=a");
    jest.advanceTimersByTime(1000);
    writer.schedule("q=ab");
    jest.advanceTimersByTime(1000);
    expect(spy).not.toHaveBeenCalled();
    releaseAddressWrites();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("?q=ab");
    writer.schedule("q=abc");
    jest.advanceTimersByTime(250);
    expect(window.location.search).toBe("?q=abc");
    spy.mockRestore();
  });

  it("drops a waiting write when the visitor leaves the page", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    holdAddressWrites();
    writer.schedule("q=a");
    jest.advanceTimersByTime(250);
    writer.cancel();
    releaseAddressWrites();
    expect(window.location.search).toBe("");
  });

  it("keeps the write when the router reports the query it already had", () => {
    // On a prerendered page the signal hydrates after the controls, so its
    // first report can come after the visitor's first change.
    window.history.replaceState(null, "", "/prices?utm_source=a%20b");
    resetLocationSearchForTests();
    const { result } = renderHook(() => useNavigationCount());
    const writer = createDebouncedSearchWriter(OWNED, 250);
    writer.schedule("q=a");
    act(() => reportRouterSearch("utm_source=a+b"));
    act(() => {
      jest.advanceTimersByTime(250);
    });
    expect(window.location.search).toBe("?utm_source=a+b&q=a");
    expect(result.current).toBe(0);
  });

  it("flush() writes now, once", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    const spy = jest.spyOn(window.history, "replaceState");
    writer.flush();
    expect(spy).not.toHaveBeenCalled();
    writer.schedule("q=a");
    writer.flush();
    expect(window.location.search).toBe("?q=a");
    jest.advanceTimersByTime(1000);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  it("drops the write on back/forward", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    writer.schedule("q=a");
    window.history.pushState(null, "", "/prices?gen=XY");
    window.dispatchEvent(new PopStateEvent("popstate"));
    jest.advanceTimersByTime(1000);
    expect(window.location.search).toBe("?gen=XY");
  });

  it("drops the write when the page changed before it fired", () => {
    const writer = createDebouncedSearchWriter(OWNED, 250);
    writer.schedule("q=a");
    window.history.pushState(null, "", "/product/42");
    jest.advanceTimersByTime(1000);
    expect(window.location.pathname + window.location.search).toBe("/product/42");
  });
});

describe("watchLinkClicks", () => {
  let unwatch: () => void;
  let writer: ReturnType<typeof createDebouncedSearchWriter>;
  let urlAtClick: string | null;

  beforeEach(() => {
    jest.useFakeTimers();
    urlAtClick = null;
    writer = createDebouncedSearchWriter(OWNED, 250);
    unwatch = watchLinkClicks(writer);
  });
  afterEach(() => {
    unwatch();
    document.body.innerHTML = "";
  });

  function click(html: string, init: MouseEventInit = {}) {
    document.body.innerHTML = html;
    const link = document.querySelector("a") as HTMLAnchorElement;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      urlAtClick = window.location.pathname + window.location.search;
    });
    const target = link.firstElementChild ?? link;
    act(() => {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    });
  }

  it("writes the pending query before the link is followed, and not after", () => {
    writer.schedule("q=a");
    click('<a href="/product/5"><span>Box</span></a>');
    expect(urlAtClick).toBe("/prices?q=a");

    const spy = jest.spyOn(window.history, "replaceState");
    jest.advanceTimersByTime(1000);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it.each([
    ["opens a new tab", '<a href="/product/5" target="_blank">Box</a>', {}],
    ["is clicked with Ctrl", '<a href="/product/5">Box</a>', { ctrlKey: true }],
    ["is clicked with Cmd", '<a href="/product/5">Box</a>', { metaKey: true }],
  ])("leaves the write to its timer when the link %s", (_name, html, init) => {
    writer.schedule("q=a");
    click(html, init);
    expect(urlAtClick).toBe("/prices");
    jest.advanceTimersByTime(250);
    expect(window.location.search).toBe("?q=a");
  });

  it("announces a link to the same page at once, and the router's late reports change nothing", () => {
    const { result } = renderHook(() => ({ search: useLocationSearch(), count: useNavigationCount() }));
    writer.schedule("q=a");
    click('<a href="/prices?gen=X%20Y">XY</a>');
    expect(result.current).toEqual({ search: "?gen=X+Y", count: 1 });

    act(() => reportRouterSearch("q=a"));
    expect(result.current).toEqual({ search: "?gen=X+Y", count: 1 });
    act(() => {
      window.history.pushState({ __NA: true }, "", "/prices?gen=X%20Y");
      reportRouterSearch("gen=X+Y");
    });
    expect(result.current).toEqual({ search: "?gen=X+Y", count: 1 });
  });

  it("does not take a jump within the page for a navigation", () => {
    const { result } = renderHook(() => useNavigationCount());
    writer.schedule("q=a");
    click('<a href="#main">Skip</a>');
    expect(window.location.search).toBe("?q=a");
    expect(result.current).toBe(0);
  });
});

describe("leaving the page", () => {
  it("keeps the old query for the leaving page, and forgets it for the next one", () => {
    window.history.replaceState(null, "", "/prices?q=a");
    const { result, rerender, unmount } = renderHook(() => useLocationSearch());
    act(() => {
      window.history.pushState(null, "", "/market?sort=name"); // Back
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    rerender();
    expect(result.current).toBe("?q=a");
    unmount();
    expect(renderHook(() => useLocationSearch()).result.current).toBe("?sort=name");
  });
});
