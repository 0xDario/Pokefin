import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { PAGE_EXPIRE_SECONDS } from "./app/lib/cachePeriod";

const csp = [
  "default-src 'self'",
  // Two dev-only allowances, both absent from the shipped CSP:
  //  - React/Next dev mode needs eval() for debugging features.
  //  - @vercel/analytics and @vercel/speed-insights load script.debug.js from
  //    va.vercel-scripts.com ONLY when isDevelopment(); in production their
  //    getScriptSrc() falls through to same-origin /_vercel/insights/script.js
  //    and /_vercel/speed-insights/script.js, which 'self' already covers.
  //    Allowing the third-party origin in production would widen the CSP for
  //    no benefit. (It would be needed if a `dsn` or `scriptSrc` prop were
  //    ever passed to SpeedInsights — layout.tsx passes neither.)
  `script-src 'self' 'unsafe-inline'${
    process.env.NODE_ENV === "development"
      ? " 'unsafe-eval' https://va.vercel-scripts.com"
      : ""
  } https://challenges.cloudflare.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://*.tcgplayer.com https://tcgplayer.com https://*.supabase.co",
  "font-src 'self' data:",
  // Analytics and Speed Insights beacon to same-origin /_vercel/* paths, so
  // 'self' already covers the POSTs.
  "connect-src 'self' https://*.supabase.co https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
  "upgrade-insecure-requests",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The oldest copy of a cached page anyone can get. Next's default is a year.
  expireTime: PAGE_EXPIRE_SECONDS,
  // The Next image optimizer is disabled on purpose (commit bd29639 marked
  // the only next/image use unoptimized). With unoptimized: true Vercel
  // provisions no /_next/image endpoint, so nobody can make us fetch and
  // transform arbitrary images on our quota (review finding F075).
  images: { unoptimized: true },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
  async redirects() {
    // /analytics is the linked URL (Header, Footer); /stats served the same
    // page under a second URL with no canonical (review F028).
    return [{ source: "/stats", destination: "/analytics", permanent: true }];
  },
};

// withSentryConfig is a no-op when SENTRY_AUTH_TOKEN / NEXT_PUBLIC_SENTRY_DSN
// aren't set; safe to ship before you provision the Sentry project.
export default withSentryConfig(nextConfig, {
  silent: !process.env.SENTRY_AUTH_TOKEN,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  // `disableLogger` was deprecated in @sentry/nextjs 10.x in favour of
  // the nested `webpack.treeshake.removeDebugLogging` option. Same
  // semantics — strips Sentry's internal debug logger calls from the
  // production bundle to shave bundle size. (Currently a no-op under
  // Turbopack; Sentry surfaces a separate notice for that.)
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },
  sourcemaps: {
    // Delete sourcemap files after they've been uploaded so they
    // don't ship in the public bundle.
    deleteSourcemapsAfterUpload: true,
  },
});
