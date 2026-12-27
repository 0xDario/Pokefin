"use client";

import { usePathname, useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useTransition } from "react";
import { flushSync } from "react-dom";
import { holdsUpload } from "../compare/sellerSession";
import { useCurrency } from "../context/CurrencyContext";
import { holdsImportRun } from "../lib/importRun";
import { logCaughtError } from "../lib/logger";
import { showNewestProducts } from "../lib/newestProducts";
import { figuresLoadedAt, figuresRenewed, isOld, retryGapMs, watchPage } from "../lib/pageAge";
import { holdsUnsavedChanges } from "../lib/portfolioMemory";
import { withTimeLimit } from "../lib/requests";
import { isReloadNeeded } from "../lib/scriptNotLoaded";

/** The portfolio renews itself (usePortfolioData.ts), and the others have no figures. */
const WITHOUT_SERVER_FIGURES = /^\/(?:portfolio|account|auth|privacy)(?:\/|$)/;
/**
 * Pages with something on them that a reload would take away, such as the uploaded
 * file. Not Market View: its filters are in the address, and only the server has
 * the newest CAGR and price lines for its table.
 */
const KEEPS_WORK = /^\/(?:prices|box-calculator|compare)$/;
const ANSWER_LIMIT_MS = 10_000;

/** Which release is live, or null without an answer of ours. */
async function liveRelease(): Promise<string | null> {
  try {
    return await withTimeLimit(ANSWER_LIMIT_MS, async (signal) => {
      const res = await fetch("/build-id", { cache: "no-store", signal });
      const id = res.ok ? await res.text() : "";
      // A hotel's sign-in page also answers with 200.
      return /^[\w-]{8,64}$/.test(id) ? id : null;
    });
  } catch {
    return null;
  }
}

/**
 * Whether a reload would take something from the visitor. A shop's file, an
 * import and the changes that were not saved are kept in memory, whichever page
 * of the site is on screen.
 */
const isInUse = () =>
  holdsUpload() ||
  holdsImportRun() ||
  holdsUnsavedChanges() ||
  document.querySelector("dialog[open]") !== null ||
  (document.activeElement?.matches("input, select, textarea") ?? false);
const reloadPage = () => window.location.reload();

/**
 * Keeps the visitor's place while the page is renewed. Next scrolls to the top
 * when the answer was made for another query than the page has, such as the
 * filters of whoever asked for it first after a scrape (server-patch-reducer.js).
 * It does so while React draws the answer. This is drawn with it, and comes
 * after the page in the layout, so nobody sees the jump.
 */
function useKeepPlace(isRenewing: boolean) {
  const place = useRef<number | null>(null);
  useSelectedLayoutSegments(); // Draws this again whenever the router draws the page.
  useLayoutEffect(() => {
    const top = document.querySelector("main")?.offsetTop ?? 0;
    if (place.current !== null && place.current > top && window.scrollY <= top) {
      window.scrollTo({ top: place.current, behavior: "instant" });
    }
  });
  useEffect(() => {
    if (!isRenewing) return;
    const remember = () => {
      place.current = window.scrollY;
    };
    remember();
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      window.removeEventListener("scroll", remember);
      place.current = null;
    };
  }, [isRenewing]);
}

/**
 * Takes the newest prices for a page that stays open, when the visitor returns
 * to it and once an hour while it is on screen. The exchange rate comes in the
 * same answer, because it is part of the layout, so the two always belong
 * together. What the visitor did on the page stays: a refresh replaces only
 * what the server rendered. Belongs behind the page in the layout.
 *
 * router.refresh() loads the whole page anew when it gets no proper answer, or
 * one from a newer release than the tab. That would end on the browser's error
 * page, or take the visitor's file away. So it is asked for only when
 * /build-id shows that neither is the case. A tab that is older than the
 * release reads the prices and the rate itself where there is something to
 * lose, and loads the page anew elsewhere, unless that would lose something too.
 */
export default function FreshFigures({ reload = reloadPage }: { reload?: () => void }) {
  const router = useRouter();
  const pathname = usePathname();
  const { takeExchangeRate } = useCurrency();
  const isRunning = useRef(false);
  const triedAt = useRef(0);
  const [isRenewing, startRenewing] = useTransition();
  useKeepPlace(isRenewing);

  /** The page on screen now: the visitor can have gone on while an answer was on its way. */
  const path = useEffectEvent(() => pathname);

  const renew = useEffectEvent(async (isReturn: boolean) => {
    if (WITHOUT_SERVER_FIGURES.test(path()) || !isOld(figuresLoadedAt())) return;
    if (isRunning.current || Date.now() - triedAt.current < retryGapMs(isReturn)) return;
    isRunning.current = true;
    triedAt.current = Date.now();
    try {
      const live = await liveRelease();
      if (live === null || WITHOUT_SERVER_FIGURES.test(path())) return;
      if (live === process.env.NEXT_PUBLIC_BUILD_ID) {
        figuresRenewed();
        startRenewing(() => router.refresh());
      } else if (KEEPS_WORK.test(path())) {
        const [{ fetchMarketProductsClient }, { fetchLatestExchangeRateClient }] = await Promise.all([
          import("../lib/clientMarketData"),
          import("../lib/exchangeRate"),
        ]);
        const [products, rate] = await Promise.all([fetchMarketProductsClient(), fetchLatestExchangeRateClient()]);
        if (products.length === 0 || rate === null) return;
        figuresRenewed();
        // At once, or the new prices would show at the old rate for a moment.
        flushSync(() => {
          takeExchangeRate(rate);
          showNewestProducts(products);
        });
      } else if (!isInUse()) {
        reload();
      }
    } catch (error) {
      logCaughtError("figures_not_renewed", error);
      // The release took away the script that asks the database. Of what a
      // reload costs, only the uploaded file is worth more than today's prices.
      const isCostly = path() === "/compare" || WITHOUT_SERVER_FIGURES.test(path());
      if (isReloadNeeded(error) && !isCostly && !isInUse()) reload();
    } finally {
      isRunning.current = false;
    }
  });

  useEffect(() => watchPage((isReturn) => void renew(isReturn)), []);
  // Back to a page that the router still has from before.
  useEffect(() => void renew(true), [pathname]);

  return null;
}
