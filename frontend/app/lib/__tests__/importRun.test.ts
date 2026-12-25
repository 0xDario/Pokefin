import { act, renderHook } from "@testing-library/react";
import { clearImportRun, startImportRun, useImportRun } from "../importRun";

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
