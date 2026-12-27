import { act, renderHook } from "@testing-library/react";
import { clearImportRun, startImportRun, useImportEndings, useImportRun } from "../importRun";
import { PortfolioApiError } from "../portfolioApi";

it("has the browser ask before the site is left, only while an import runs", () => {
  const isAsked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  expect(isAsked()).toBe(false);
  const first = startImportRun("a", 300);
  const second = startImportRun("b", 300);
  first.answered([{ index: 0, status: "imported" }]);
  expect(isAsked()).toBe(true);
  first.ended(null);
  expect(isAsked()).toBe(true);
  second.ended(new PortfolioApiError("offline", 0, "unclear"));
  expect(isAsked()).toBe(false);
  clearImportRun("a");
  clearImportRun("b");
});

it("gives the page back to a visitor who stays, also when the browser does not say so", () => {
  jest.useFakeTimers();
  const returned = jest.fn();
  const onPageShow = ({ persisted }: PageTransitionEvent) => returned(persisted);
  window.addEventListener("pageshow", onPageShow);
  const run = startImportRun("a", 300);
  window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  jest.runAllTimers();
  expect(returned.mock.calls).toEqual([[true]]);
  run.ended(null);
  clearImportRun("a");
  window.removeEventListener("pageshow", onPageShow);
  jest.useRealTimers();
});

it("keeps the imports of two accounts apart, also when the first one is answered late", () => {
  const first = renderHook(() => useImportRun("a")).result;
  const second = renderHook(() => useImportRun("b")).result;
  let runOfA!: ReturnType<typeof startImportRun>;
  act(() => {
    runOfA = startImportRun("a", 300);
    startImportRun("b", 600);
  });
  // Another account signed in while a request of the first was on its way.
  act(() => {
    runOfA.sends(300);
    runOfA.answered([{ index: 0, status: "imported" }]);
    runOfA.ended(null);
  });
  expect(second.current).toMatchObject({ total: 600, saved: 0, end: null });
  expect(first.current).toMatchObject({ total: 300, saved: 1, end: { problem: null } });
  act(() => clearImportRun("a"));
  expect(first.current).toBeNull();
  expect(second.current).toMatchObject({ total: 600, end: null });
  act(() => clearImportRun("b"));
  expect(second.current).toBeNull();
});

it("counts rows that an earlier attempt had saved, and asks for a new load only once rows were sent", () => {
  const run = renderHook(() => useImportRun("a")).result;
  const endings = renderHook(() => useImportEndings()).result;
  const before = endings.current;
  act(() => startImportRun("a", 5).ended(new PortfolioApiError("not checked", 0)));
  expect(endings.current).toBe(before);
  act(() => {
    const second = startImportRun("a", 5);
    second.sends(2);
    second.answered([{ index: 0, status: "imported" }, { index: 1, status: "error" }]);
    second.ended(null);
  });
  expect(run.current).toMatchObject({ total: 5, saved: 4, failed: 1 });
  expect(endings.current).toBe(before + 1);
  act(() => clearImportRun("a"));
});
