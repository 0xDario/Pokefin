"use client";

import { useEffect, useRef, useState } from "react";

/** As in ResultCount: typing a word is read out once, not at every letter. */
const SAY_AFTER_MS = 800;

/**
 * Tells a screen reader `text`, without the focus leaving the field, once
 * `cause` has not changed for a moment. A change of `text` alone is not said:
 * a new file and another tab are announced elsewhere. What was said about
 * other rows than `about` is taken away, so that the same words can be said
 * again about these.
 */
export default function SettledStatus({
  cause,
  about,
  text,
}: {
  /** What the visitor changed. */
  cause: number;
  about: unknown;
  text: string;
}) {
  const [said, setSaid] = useState({ text: "", about });
  // For good: the same rows can come back with their tab.
  if (said.about !== about) setSaid({ text: "", about });
  const settled = useRef(cause);
  const latest = useRef({ text, about });
  useEffect(() => {
    latest.current = { text, about };
  });

  useEffect(() => {
    if (settled.current === cause) return;
    const timer = setTimeout(() => {
      settled.current = cause;
      setSaid(latest.current);
    }, SAY_AFTER_MS);
    return () => clearTimeout(timer);
  }, [cause]);

  return (
    <p aria-live="polite" className="sr-only">
      {said.text}
    </p>
  );
}
