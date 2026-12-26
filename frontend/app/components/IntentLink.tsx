"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, type ComponentProps } from "react";
import ProductLoadingScreen from "./ProductLoadingScreen";

/**
 * Hover dwell before a prefetch, so a pointer sweeping across the catalog
 * prefetches nothing (research/performance-excellence.md §8).
 */
export const INTENT_DWELL_MS = 80;

// Each href is prefetched at most once per page load. router.prefetch also
// dedupes in its own cache; this skips the call and the timer.
const prefetchedHrefs = new Set<string>();

/** Test hook: forget which hrefs were prefetched. */
export function resetIntentPrefetchForTests(): void {
  prefetchedHrefs.clear();
}

type IntentLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  href: string;
};

/**
 * A product link for grids and lists. Next 16 prefetches a static route in
 * full when its Link enters the viewport, and product pages are ISR (WP11),
 * so a catalog scroll would fetch up to 306 product pages. This link never
 * prefetches on viewport entry, only once a mouse has rested on it for 80 ms.
 * Not on pointerdown or focus either: the click would then always come before
 * the answer, and if that one answer is lost, Next shows an empty page (see
 * EmptyPageRescue). Without a prefetch, the click makes a request of its own
 * and loads the page in full when it fails. A click that has to wait for the
 * page shows a skeleton of it meanwhile.
 */
export default function IntentLink({
  href,
  onPointerEnter,
  onPointerLeave,
  onClick,
  children,
  ...rest
}: IntentLinkProps) {
  const router = useRouter();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    []
  );

  const cancel = () => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const prefetchNow = () => {
    cancel();
    prefetchedHrefs.add(href);
    router.prefetch(href);
  };

  return (
    <Link
      {...rest}
      href={href}
      prefetch={false}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (event.pointerType === "mouse" && !prefetchedHrefs.has(href) && timerRef.current === null) {
          timerRef.current = setTimeout(prefetchNow, INTENT_DWELL_MS);
        }
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        cancel();
      }}
      onClick={(event) => {
        onClick?.(event);
        cancel();
      }}
    >
      {children}
      <ProductLoadingScreen />
    </Link>
  );
}
