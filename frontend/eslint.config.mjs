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
// WP05 (portfolio) and WP06 (box recipes) append their files here.
const ANON_CLIENT_FORBIDDEN_FILES = [
  "app/context/AuthContext.tsx",
  "app/account/page.tsx",
];

export default [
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
              regex: "(^|/)lib/supabase$",
              message:
                "app/lib/supabase is the anonymous browser client; RLS rejects it on user tables. Call a route handler instead.",
            },
          ],
        },
      ],
    },
  },
];
