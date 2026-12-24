import { act, render, renderHook, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  createDebouncedSearchWriter,
  replaceOwnedSearchParams,
  reportRouterSearch,
  resetLocationSearchForTests,
  useLocationSearch,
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
