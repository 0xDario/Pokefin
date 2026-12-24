// Flat config for ESLint 9 + Next 16.
// `eslint-config-next` v16 ships flat-config arrays directly; no
// FlatCompat needed (FlatCompat hits a circular-JSON crash on this
// combo).
import nextConfig from "eslint-config-next";
import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";

// Files that must never import the anonymous browser Supabase client
// (app/lib/supabase.ts). Session cookies are HttpOnly, so that client always
// runs as `anon` and RLS rejects every user-table query (review F001).
const ANON_CLIENT_FORBIDDEN_FILES = [
  "app/context/AuthContext.tsx",
  "app/account/page.tsx",
  // WP05: portfolio user-table code. Reference reads (lib/portfolio.ts,
  // lib/clientMarketData.ts) may still use the anonymous client.
  "app/lib/import.ts",
  "app/lib/portfolioApi.ts",
  "app/lib/portfolioInput.ts",
  "app/lib/priceFreshness.ts",
  "app/lib/server/**/*.ts",
  "app/api/portfolio/**/*.ts",
  "app/components/Portfolio/**/*.{ts,tsx}",
  "app/portfolio/**/*.{ts,tsx}",
  // WP06: box recipes (review F001, part 3). sharedRecipe.ts is deliberately
  // absent: get_shared_recipe is granted to anon and stays on that client.
  "app/components/BoxCalculator/BoxCalculator.tsx",
  "app/components/BoxCalculator/hooks/useBoxRecipes.ts",
  "app/lib/boxRecipes.ts",
  "app/api/box-recipes/**/*.ts",
];

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "out/**",
      "public/**",
      "next-env.d.ts",
      // Config files written as CommonJS for the tooling that loads
      // them (jest, postcss, etc.). Not part of the app source.
      "jest.config.js",
      "jest.setup.ts",
      "postcss.config.mjs",
      "next.config.ts",
      "sentry.*.config.ts",
    ],
  },
  ...nextConfig,
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  // WP12 (review F011/F013): supabase-js is about 66 kB gzip and must stay off
  // every page's initial script list. Only app/lib/supabaseLoader.ts may load
  // app/lib/supabase, through a dynamic import(). Everything else calls
  // `await getSupabase()` from app/lib/supabaseLoader.
  {
    files: ["app/**/*.{ts,tsx}"],
    ignores: ["app/lib/supabaseLoader.ts", "**/__tests__/**"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "(^|/)lib/supabase$",
              message:
                "A static import of app/lib/supabase puts supabase-js (~66 kB gzip) on the page's initial load. Use `await getSupabase()` from app/lib/supabaseLoader.",
            },
            {
              regex: "^\\.{1,2}/supabase$",
              message:
                "A static import of app/lib/supabase puts supabase-js (~66 kB gzip) on the page's initial load. Use `await getSupabase()` from app/lib/supabaseLoader.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ANON_CLIENT_FORBIDDEN_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@supabase/ssr",
              message:
                "Do not build a Supabase client here. User data goes through cookie-backed route handlers (app/api/*).",
            },
          ],
          patterns: [
            {
              regex: "(^|/)lib/supabase(Loader)?$",
              message:
                "app/lib/supabase is the anonymous browser client; RLS rejects it on user tables. Call a route handler instead.",
            },
            {
              regex: "^\\.{1,2}/supabase(Loader)?$",
              message:
                "app/lib/supabase is the anonymous browser client; RLS rejects it on user tables. Use a route handler (app/api/*) instead.",
            },
          ],
        },
      ],
    },
  },
  // WP05, WP06: user tables (portfolio, profile, box recipes) may be queried only
  // from route handlers (app/api/**) and server modules (app/lib/server/**).
  // Browser code runs as anon and RLS + migration 0013 reject it there.
  {
    files: ["app/**/*.{ts,tsx}", "proxy.ts"],
    ignores: ["app/api/**", "app/lib/server/**", "**/__tests__/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.property.name='from'][arguments.0.value=/^(portfolios|portfolio_holdings|portfolio_lots|profiles|box_recipes)$/]",
          message:
            "User tables are only reachable through cookie-backed route handlers (app/api/*). The browser Supabase client is anonymous and RLS rejects it here.",
        },
      ],
    },
  },
  {
    // WP07: user-visible dates, times and numbers go through app/lib/format.ts.
    // Bare toLocale* uses the runtime's locale and zone, which differ between
    // the server (en-US, UTC) and each browser: release dates printed a day
    // early and "/" failed hydration (F007, F089).
    files: ["app/**/*.{ts,tsx}"],
    ignores: ["app/**/__tests__/**", "app/**/*.test.{ts,tsx}"],
    rules: {
      "no-restricted-properties": [
        "error",
        { property: "toLocaleDateString", message: "Use formatDateOnly or formatMonthDay from app/lib/format.ts." },
        { property: "toLocaleTimeString", message: "Use formatTimestamp from app/lib/format.ts." },
        { property: "toLocaleString", message: "Use formatMoney, formatInteger or formatTimestamp from app/lib/format.ts." },
      ],
    },
  },
  // WP17 (review F108): application code logs only through app/lib/logger.ts,
  // which sanitizes Supabase errors and reports to Sentry when a DSN is set.
  {
    files: [
      "app/**/*.{ts,tsx}",
      "proxy.ts",
      "instrumentation.ts",
      "instrumentation-client.ts",
    ],
    ignores: ["app/lib/logger.ts", "**/__tests__/**"],
    rules: {
      "no-console": "error",
    },
  },
  // Build and maintenance scripts talk to a terminal; console is their UI.
  {
    files: ["scripts/**/*.{js,mjs,cjs,ts}"],
    rules: {
      "no-console": "warn",
    },
  },
];

export default eslintConfig;
