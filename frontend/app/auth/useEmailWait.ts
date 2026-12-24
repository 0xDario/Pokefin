"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * The auth service sends at most one email a minute to an address. It refuses
 * the rest, and we may not say so: only a real account can hit that limit.
 * So the "send it again" buttons rest for a minute after each request.
 */
export const EMAIL_WAIT_MS = 60_000;

/** True for a minute after `start()`. */
export function useEmailWait(): { waiting: boolean; start: () => void } {
  const [startedAt, setStartedAt] = useState<number | null>(null);
  useEffect(() => {
    if (startedAt === null) return;
    const timer = setTimeout(() => setStartedAt(null), EMAIL_WAIT_MS);
    return () => clearTimeout(timer);
  }, [startedAt]);
  const start = useCallback(() => setStartedAt(Date.now()), []);
  return { waiting: startedAt !== null, start };
}
