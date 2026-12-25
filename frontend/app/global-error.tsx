"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
}: {
  error: Error & { digest?: string };
}) {
  useEffect(() => {
    // No-op until NEXT_PUBLIC_SENTRY_DSN is set (see instrumentation-client.ts).
    // Loaded on demand: this file ships with every page, so a static import
    // would put the SDK in every page's first scripts.
    if (!process.env.NEXT_PUBLIC_SENTRY_DSN) return;
    void import("@sentry/nextjs")
      .then((Sentry) => Sentry.captureException(error))
      .catch(() => undefined);
  }, [error]);

  // Nothing of the page is left, so "Try again" loads it from the start.
  // Replaces the root layout: globals.css may not be loaded, so inline styles
  // use the token values from globals.css (--pf-ink, --pf-ink-soft, --pf-pokeblue).
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          background: "#f8fafc",
          color: "#0f172a",
          fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
        }}
      >
        <main style={{ padding: "2rem", textAlign: "center", maxWidth: "28rem", margin: "4rem auto" }}>
          <h1 style={{ fontSize: "1.5rem", fontWeight: 600, margin: "0 0 1rem" }}>
            Something went wrong
          </h1>
          <p style={{ fontSize: "0.875rem", color: "#475569", margin: "0 0 1rem" }}>
            We could not load this page. This is usually over in a moment.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              background: "#2563eb",
              color: "#fff",
              border: 0,
              borderRadius: "0.5rem",
              padding: "0.5rem 1rem",
              fontSize: "0.875rem",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
