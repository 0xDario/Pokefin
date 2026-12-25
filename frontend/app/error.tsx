"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";

// When and where "Try again" was pressed last. A failed retry loads the page
// from the start, or at least replaces this component, so it is kept outside.
const TRIED_KEY = "pokefin.triedAgain";
const JUST_NOW_MS = 60_000;

function rememberTry() {
  try {
    sessionStorage.setItem(TRIED_KEY, JSON.stringify([window.location.pathname, Date.now()]));
  } catch {
    // Storage is blocked: the next error page says what the first one said.
  }
}

function wasJustTried(): boolean {
  try {
    const [path, at] = JSON.parse(sessionStorage.getItem(TRIED_KEY) ?? "[]");
    return path === window.location.pathname && Date.now() - at < JUST_NOW_MS;
  } catch {
    return false;
  }
}

export default function Error({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  /** From Next: gets the page from the server again. Its reset() only renders the failed answer again. */
  retry: () => void;
}) {
  const [failedAgain] = useState(wasJustTried);
  const [retrying, startRetry] = useTransition();

  const tryAgain = () => {
    rememberTry();
    if (failedAgain) {
      // Also gets the scripts again, in case one of those is the problem.
      window.location.reload();
      return;
    }
    startRetry(retry);
  };

  useEffect(() => {
    // No-op until NEXT_PUBLIC_SENTRY_DSN is set (see instrumentation-client.ts).
    // Loaded on demand: this file ships with every page, so a static import
    // would put the SDK in every page's first scripts.
    if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
    void import("@sentry/nextjs")
      .then((Sentry) => Sentry.captureException(error))
      .catch(() => undefined);
  }, [error]);

  return (
    <main className="min-h-screen flex items-center justify-center p-8">
      <div className="max-w-md text-center space-y-4">
        <h1 className="text-2xl font-semibold text-slate-900">Something went wrong</h1>
        <p role="status" className="text-sm text-slate-600">
          {failedAgain
            ? "We still could not load this page. Please wait a minute before you try again."
            : "We could not load this page. This is usually over in a moment."}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={tryAgain}
            disabled={retrying}
            className="px-4 py-2 rounded-lg bg-[var(--pf-pokeblue)] hover:bg-[var(--pf-pokeblue-strong)] text-white text-sm font-semibold transition-colors disabled:cursor-default disabled:opacity-70"
          >
            {retrying ? "Loading…" : "Try again"}
          </button>
          <Link
            href="/"
            className="px-4 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-sm font-semibold transition-colors"
          >
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
