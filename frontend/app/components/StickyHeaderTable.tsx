"use client";

import { useEffect, useRef, type ReactNode } from "react";

const FOCUS_RING =
  "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--pf-pokeblue)]";

/**
 * Horizontal-scroll wrapper for wide data tables that keeps the <thead>
 * pinned just below the sticky site header while the page scrolls.
 *
 * CSS `position: sticky` can't do this here: the wrapper must be
 * `overflow-x: auto` for wide tables, which makes it the sticky containing
 * scroller and traps the header inside it. Instead we translate the header
 * cells down by however far the table top has scrolled past the site header,
 * clamped so the header never leaves the table.
 *
 * Give a `label` to a table with nothing focusable in it: the wrapper then
 * becomes a named Tab stop, without which Safari's keyboard users cannot
 * scroll sideways to the hidden columns.
 */
export default function StickyHeaderTable({
  children,
  className = "",
  label,
}: {
  children: ReactNode;
  className?: string;
  label?: string;
}) {
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    let frame = 0;
    let lastShift = -1;

    const update = () => {
      frame = 0;
      const table = wrapper.querySelector("table");
      const thead = table?.tHead;
      if (!table || !thead) return;

      const siteHeader = document.querySelector<HTMLElement>("[data-site-header]");
      const offset = siteHeader ? siteHeader.getBoundingClientRect().bottom : 0;
      const rect = table.getBoundingClientRect();
      const maxShift = Math.max(0, rect.height - thead.offsetHeight);
      const shift = Math.round(Math.min(Math.max(offset - rect.top, 0), maxShift));
      if (shift === lastShift) return;
      lastShift = shift;

      const transform = shift > 0 ? `translate3d(0, ${shift}px, 0)` : "";
      thead.querySelectorAll<HTMLTableCellElement>("th").forEach((th) => {
        th.style.transform = transform;
      });
      thead.toggleAttribute("data-stuck", shift > 0);
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    // Header cells can be re-created (column toggles, sorting); force a re-apply.
    const reapply = () => {
      lastShift = -1;
      schedule();
    };

    // Chrome centres what gets the focus. Of a table taller than the window that
    // is the middle, and the keyboard would miss the rows above it. The focus
    // event comes after that jump, but data-stuck is still from before it.
    // Without a jump, as on the way back to the browser window, nothing moves.
    const showStart = () => {
      const thead = wrapper.querySelector("thead");
      const siteHeader = document.querySelector("[data-site-header]");
      const top = siteHeader ? siteHeader.getBoundingClientRect().bottom : 0;
      if (
        wrapper.matches(":focus-visible") &&
        !thead?.hasAttribute("data-stuck") &&
        wrapper.getBoundingClientRect().top < top
      ) {
        wrapper.scrollIntoView({ block: "start" });
      }
    };

    wrapper.addEventListener("focus", showStart);
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", reapply);
    const resizeObserver = new ResizeObserver(reapply);
    resizeObserver.observe(wrapper);
    const mutationObserver = new MutationObserver(reapply);
    mutationObserver.observe(wrapper, { childList: true, subtree: true });
    schedule();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      wrapper.removeEventListener("focus", showStart);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", reapply);
      resizeObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, []);

  return (
    <div
      ref={wrapperRef}
      className={`pf-sticky-table overflow-x-auto ${label ? FOCUS_RING : ""} ${className}`}
      {...(label ? { role: "region", "aria-label": label, tabIndex: 0 } : {})}
    >
      {children}
    </div>
  );
}
