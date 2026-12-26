"use client";

import { useEffect, useRef, useState } from "react";

/** Long enough that typing a word is read out once, not at every letter. */
const ANNOUNCE_AFTER_MS = 800;

const products = (count: number) => `${count} ${count === 1 ? "product" : "products"}`;

/**
 * "Found 6 products" above a filtered list. A screen reader hears a new count
 * once it has settled, without the focus leaving the search box. Not the count
 * the page opened with, and not 0, which NoResults announces.
 */
export default function ResultCount({ count }: { count: number }) {
  const [announced, setAnnounced] = useState("");
  const settledCount = useRef(count);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (settledCount.current === count) return;
      settledCount.current = count;
      setAnnounced(count === 0 ? "" : `${products(count)} found`);
    }, ANNOUNCE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [count]);

  return (
    <>
      <div>{`Found ${products(count)}`}</div>
      <div role="status" className="sr-only">
        {announced}
      </div>
    </>
  );
}
