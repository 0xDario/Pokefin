import * as Sentry from "@sentry/nextjs";
import { sentryPrivacyOptions } from "./app/lib/sentryScrub";

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN;
if (dsn) {
  Sentry.init({
    dsn,
    tracesSampleRate: 0.05,
    environment: process.env.NODE_ENV,
    ...sentryPrivacyOptions,
  });
}
