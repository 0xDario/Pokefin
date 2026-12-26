"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ProductOutlineScreen } from "./ProductLoadingScreen";

/** The new page is there at the moment the address changes. This is for a slow device. */
const SETTLE_MS = 300;

const reloadPage = () => window.location.reload();

/**
 * Loads the page in full when a click has ended on an empty one.
 *
 * Next fetches a page ahead of the click, and a click that comes before the
 * answer waits for it. When that answer is lost, or comes from a newer release
 * than the open tab, Next 16.5 changes the address and then shows nothing,
 * without an error and for good (createRenderTreeForSegment in its
 * render-tree.js: "will suspend indefinitely"). Every page here has a <main>,
 * so a new address without one is that case. It cannot go round in circles: a
 * page that comes from the server is never checked.
 */
export default function EmptyPageRescue({ reload = reloadPage }: { reload?: () => void }) {
  const pathname = usePathname();
  const checked = useRef(pathname);
  const [rescuing, setRescuing] = useState(false);

  useEffect(() => {
    if (checked.current === pathname) return;
    const timer = setTimeout(() => {
      checked.current = pathname;
      if (document.querySelector("main") !== null) return;
      setRescuing(true);
      reload();
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [pathname, reload]);

  return rescuing && pathname.startsWith("/product/") ? <ProductOutlineScreen /> : null;
}
