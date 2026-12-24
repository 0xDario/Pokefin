/**
 * Browser Sentry init. Next 16 runs this file on every page before hydration.
 * It replaces sentry.client.config.ts, which @sentry/nextjs ignores under
 * Turbopack (review F108).
 *
 * The SDK is imported only when NEXT_PUBLIC_SENTRY_DSN was set at build time.
 * Errors thrown before that chunk arrives are not reported.
 */
import { sentryPrivacyOptions } from "./app/lib/sentryScrub";

type RouterTransitionHook = (href: string, navigationType: string) => void;

let routerTransitionHook: RouterTransitionHook | null = null;

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
if (dsn) {
  void import("@sentry/nextjs")
    .then((Sentry) => {
      Sentry.init({
        dsn,
        tracesSampleRate: 0.1,
        enabled: true,
        environment: process.env.NODE_ENV,
        ...sentryPrivacyOptions,
      });
      routerTransitionHook = Sentry.captureRouterTransitionStart;
    })
    .catch(() => undefined);
}

// Next calls this on every client-side navigation. It forwards to Sentry once
// the SDK has loaded, and is a no-op before that or without a DSN. The name
// must appear in this file: withSentryConfig greps for it and prints an
// "ACTION REQUIRED" warning at build time when it is missing.
export function onRouterTransitionStart(href: string, navigationType: string) {
  routerTransitionHook?.(href, navigationType);
}
