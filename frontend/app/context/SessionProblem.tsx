"use client";

import { useState } from "react";
import { TOO_MANY_REQUESTS_MESSAGE } from "../lib/userMessages";

interface SessionProblemProps {
  tooManyRequests: boolean;
  onRetry: () => Promise<unknown>;
}

/** Nobody could tell who is signed in: says so, and offers to ask again. */
export default function SessionProblem({ tooManyRequests, onRetry }: SessionProblemProps) {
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
  );
}
