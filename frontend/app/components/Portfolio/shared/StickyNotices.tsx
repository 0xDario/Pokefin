import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * Notices that stay in sight below the site header (4.5rem) while the rest of
 * the page, everything after them, scrolls by. What the keyboard focuses there
 * must not end up behind them: it keeps their height free above itself, on top
 * of the room that the page keeps free for the header (globals.css).
 */
export default function StickyNotices({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const notices = ref.current;
    if (!notices) return;
    const observer = new ResizeObserver(() =>
      // On the parent, because the controls that need it are next to the notices.
      notices.parentElement?.style.setProperty("--notices-height", `${notices.offsetHeight}px`)
    );
    observer.observe(notices);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      className="sticky top-18 z-20 max-h-[40dvh] space-y-2 overflow-y-auto [&~div_:is(a,button,input,[tabindex])]:scroll-mt-[calc(var(--notices-height,0px)+0.5rem)]"
    >
      {children}
    </div>
  );
}
