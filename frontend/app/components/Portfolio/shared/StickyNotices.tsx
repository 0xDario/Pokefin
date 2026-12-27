import { useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * What is below moves when the notices come, go or change their height. Other
 * browsers scroll along by themselves once the visitor is past that place, so
 * that nothing moves under their finger. Safari does not.
 */
function scrollAlong(notices: HTMLElement, by: number) {
  if (CSS.supports("overflow-anchor", "none")) return;
  const before = notices.previousElementSibling?.getBoundingClientRect().bottom ?? 0;
  // Its `top`: what is above that is behind the header.
  if (before < parseFloat(getComputedStyle(notices).top)) window.scrollBy({ top: by, behavior: "instant" });
}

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
    const gap = parseFloat(getComputedStyle(notices).marginBlockEnd) || 0;
    let height = notices.offsetHeight;
    scrollAlong(notices, height + gap);
    const observer = new ResizeObserver(() => {
      scrollAlong(notices, notices.offsetHeight - height);
      height = notices.offsetHeight;
      // On the parent, because the controls that need it are next to the notices.
      notices.parentElement?.style.setProperty("--notices-height", `${height}px`);
    });
    observer.observe(notices);
    return () => {
      observer.disconnect();
      // Still in the page here.
      scrollAlong(notices, -(height + gap));
    };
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
