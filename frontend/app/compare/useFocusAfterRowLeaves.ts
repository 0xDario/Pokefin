import { useCallback, useEffect, useRef, type RefObject } from "react";

const bodyRows = (container: RefObject<HTMLElement | null>) =>
  [...(container.current?.querySelectorAll<HTMLElement>("tbody tr") ?? [])];

/**
 * A decision about a row often takes it out of the table, and its focused
 * button with it. The next Tab would then start at the end of the page. This
 * moves the focus to the first button of the next row that has one, or to the
 * tab panel when there is none.
 *
 * Call the returned function while the row's button still has the focus.
 * `decisions` is what changes when a row was decided.
 */
export function useFocusAfterRowLeaves(container: RefObject<HTMLElement | null>, decisions: unknown): () => void {
  const position = useRef(-1);

  useEffect(() => {
    const index = position.current;
    position.current = -1;
    // Anything else that has the focus keeps it: the row stayed, or the visitor moved on.
    if (index < 0 || document.activeElement !== document.body) return;
    const rows = bodyRows(container);
    const next = [...rows.slice(index), ...rows.slice(0, index).reverse()]
      .map((row) => row.querySelector<HTMLElement>("button"))
      .find((button) => button !== null);
    (next ?? container.current?.querySelector<HTMLElement>('[role="tabpanel"]'))?.focus();
  }, [container, decisions]);

  return useCallback(() => {
    position.current = bodyRows(container).findIndex((row) => row.contains(document.activeElement));
  }, [container]);
}
