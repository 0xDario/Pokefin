"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { SITE_NAME } from "../lib/site";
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
  const checked = useRef<string | null>(pathname);
  const [rescue, setRescue] = useState<"loading" | "stopped" | null>(null);

  useEffect(() => {
    if (checked.current === pathname) return;
    // See CancelledLoadRescue.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) setRescue("stopped");
    };
    const timer = setTimeout(() => {
      const empty = document.querySelector("main") === null;
      checked.current = empty ? null : pathname;
      if (!empty) return;
      setRescue("loading");
      window.addEventListener("pageshow", onPageShow);
      reload();
    }, SETTLE_MS);
    // On the way to another page: this one was not left after all.
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", onPageShow);
      setRescue(null);
    };
  }, [pathname, reload]);

  if (rescue === "stopped") return <StoppedPage onRetry={reload} />;
  return rescue === "loading" && pathname.startsWith("/product/") ? <ProductOutlineScreen /> : null;
}

/**
 * The visitor chose to stay, perhaps because Seller Tools still holds a file.
 * Another try here would lose it, a new tab does not. After "Leave" on a slow
 * connection the page can still be on its way (giveBackUnlessLeft), so the
 * words are true for both.
 */
function StoppedPage({ onRetry }: { onRetry: () => void }) {
  return (
    <main className="min-h-screen flex items-center justify-center p-8">
      <title>{`This page has not loaded · ${SITE_NAME}`}</title>
      <div className="max-w-md text-center space-y-4">
        <h1 className="text-2xl font-semibold text-slate-900">This page has not loaded</h1>
        <p role="alert" className="text-sm text-slate-600">
          If it does not appear in a moment, open it in a new tab to keep what you have entered on this site, or try again here.
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <a
            href={window.location.href}
            target="_blank"
            className="px-4 py-2 rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] text-white text-sm font-semibold transition-colors"
          >
            Open in a new tab
          </a>
          <button
            type="button"
            onClick={onRetry}
            className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors"
          >
            Try again
          </button>
        </div>
      </div>
    </main>
  );
}
