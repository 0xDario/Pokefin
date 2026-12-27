"use client";

import { useAuth } from "../context/AuthContext";
import SessionProblem from "../context/SessionProblem";

/** It can take the place of a long page that was scrolled down. Stable, so it acts only once. */
const showFromTop = (main: HTMLElement | null) => main?.scrollIntoView?.();

/**
 * Shown when the session check failed for a transient reason (offline, 429,
 * 5xx) before any authoritative answer arrived. We must not redirect to the
 * login page in that case, because the HttpOnly session may still be valid.
 */
export default function SessionUnavailable({ onRetry }: { onRetry: () => Promise<unknown> }) {
  const { tooManyRequests } = useAuth();
  return (
    <main ref={showFromTop} className="min-h-screen scroll-mt-16 flex items-center justify-center p-4">
      <SessionProblem tooManyRequests={tooManyRequests} onRetry={onRetry} />
    </main>
  );
}
