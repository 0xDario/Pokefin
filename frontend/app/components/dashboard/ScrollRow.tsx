"use client";

import { type ReactNode, useLayoutEffect, useRef } from "react";

/** Kept until the page is loaded again, like the open charts (ProductPrices/utils/openCharts.ts). */
const positions = new Map<string, number>();

/**
 * A row of cards that scrolls sideways. Back from a product finds it where it
 * was, so the card that was tapped is on screen. Paper does not scroll: there
 * the cards go on in the next line.
 */
export default function ScrollRow({
  name,
  className,
  children,
}: {
  /** Tells the rows of a page apart. */
  name: string;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current!;
    const position = positions.get(name);
    // On the first visit it can have been scrolled before React came. Keep that.
    if (position !== undefined) row.scrollLeft = position;
    return () => void positions.set(name, row.scrollLeft);
  }, [name]);
  return (
    <div ref={ref} className={`${className} print:flex-wrap print:overflow-visible`}>
      {children}
    </div>
  );
}
