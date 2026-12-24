"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { reportRouterSearch } from "../lib/locationSearch";

/**
 * Renders nothing. Reports the App Router's committed query string to
 * lib/locationSearch after every change (a <Link> to the same page,
 * router.push/replace, back/forward, and the echo of our own
 * history.replaceState writes), so useLocationSearch() consumers stay current.
 *
 * It is the only place that calls useSearchParams(), and it MUST be rendered
 * inside its own <Suspense fallback={null}>: on a statically prerendered
 * route useSearchParams() bails out to client rendering up to the nearest
 * Suspense boundary. Isolated here, only this empty leaf is missing from the
 * static HTML; the rest of the page is prerendered.
 *
 * The effect runs after Next.js's HistoryUpdater has written the new URL
 * (that happens in an insertion effect of the same commit), so consumers
 * read the new window.location.search.
 */
export default function LocationSearchSignal() {
  const search = useSearchParams().toString();

  useEffect(() => {
    reportRouterSearch(search);
  }, [search]);

  return null;
}
