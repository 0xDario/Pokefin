"use client";

import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { TOO_MANY_REQUESTS_MESSAGE } from "../lib/userMessages";

/** It can take the place of a long page that was scrolled down. Stable, so it acts only once. */
const showFromTop = (main: HTMLElement | null) => main?.scrollIntoView?.();

/**
 * Shown when the session check failed for a transient reason (offline, 429,
 * 5xx) before any authoritative answer arrived. We must not redirect to the
 * login page in that case, because the HttpOnly session may still be valid.
 */
export default function SessionUnavailable({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const { tooManyRequests } = useAuth();
  const [retrying, setRetrying] = useState(false);

  const handleRetry = async () => {
    if (retrying) return;
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <main ref={showFromTop} className="min-h-screen scroll-mt-16 flex items-center justify-center p-4">
      <div role="alert" className="max-w-sm text-center">
        <p className="text-slate-700">
          {tooManyRequests
            ? TOO_MANY_REQUESTS_MESSAGE
            : "We couldn't confirm that you're signed in. Check your connection and try again."}
        </p>
        <button
          type="button"
          onClick={handleRetry}
          // Not disabled: that would drop the keyboard focus.
          aria-disabled={retrying}
          className="mt-4 bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium py-2 px-4 rounded-lg transition-colors aria-disabled:opacity-50"
        >
          {retrying ? "Retrying…" : "Try again"}
        </button>
      </div>
    </main>
  );
}
