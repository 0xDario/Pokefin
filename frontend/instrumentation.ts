/**
 * Next 16 calls register() once per server runtime at startup. It is the only
 * place the server and edge Sentry configs are loaded; without this file they
 * never run (review F108).
 *
 * Nothing from @sentry/nextjs is imported while no DSN is set, so a deployment
 * without Sentry pays no cold-start cost for it.
 */
import type { Instrumentation } from "next";

function sentryDsnConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN);
}

export async function register() {
  if (!sentryDsnConfigured()) return;
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

// Reports errors thrown by server components, route handlers, server actions
// and proxy.ts. register() has already loaded the SDK when a DSN is set, so
// this import resolves from the module cache.
export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context
) => {
  if (!sentryDsnConfigured()) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.captureRequestError(error, request, context);
};
