import "server-only";

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { cookies } from "next/headers";
import { isSessionCookie } from "./authCookies";
import { createAuthFetch } from "./authFetch";
import { hardenCookieOptions } from "./cookieOptions";
import { NO_LIBRARY_RETRIES } from "./requests";
import { supabaseAnonKey, supabaseUrl } from "./supabaseEnv";

/**
 * Build a Supabase server client for a Next.js Route Handler. All
 * `setAll` writes are hardened with HttpOnly + Secure (see
 * cookieOptions.ts), so any session cookie that originates here is
 * never JS-readable.
 *
 * It renews a session and never ends one, although auth-js wants to when the
 * session turns out to be over. The answer can arrive after another account has
 * signed in in the same browser, and would delete that session: the cookies
 * have the same names. Whoever asks for the session itself does it instead
 * (api/auth/me), and so do signing out and the page loads (proxy.ts).
 *
 * For code that builds its own NextResponse and must put the session cookies
 * on it (proxy.ts, app/auth/callback, app/auth/confirm), use
 * createRequestSupabaseClient from ./requestSupabase instead.
 */
export async function createRouteSupabaseClient() {
  const cookieStore = await cookies();
  const { authFetch, keepsSession } = createAuthFetch();
  return createServerClient(supabaseUrl(), supabaseAnonKey(), {
    db: NO_LIBRARY_RETRIES,
    global: { fetch: authFetch },
    auth: {
      // Puts sb_flow_id in every email link, so that /auth/callback finds the
      // verifier of that very request. Without it a second sign-up or reset
      // request in the same browser breaks the link of the first.
      experimental: { appendPkceFlowIdToRedirects: true },
    },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(
        cookiesToSet: Array<{
          name: string;
          value: string;
          options?: CookieOptions;
        }>
      ) {
        // With a renewed one, a shorter session also deletes a leftover part.
        const renews = cookiesToSet.some(({ name, value }) => isSessionCookie(name) && value !== "");
        for (const { name, value, options } of keepsSession(cookiesToSet)) {
          if (value === "" && isSessionCookie(name) && !renews) continue;
          cookieStore.set(name, value, hardenCookieOptions(options));
        }
      },
    },
  });
}
