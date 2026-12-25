import "server-only";

import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import { createAuthFetch } from "./authFetch";
import { hardenCookieOptions } from "./cookieOptions";
import { NO_LIBRARY_RETRIES } from "./requests";
import { supabaseAnonKey, supabaseUrl } from "./supabaseEnv";

type PendingCookie = { name: string; value: string; options?: CookieOptions };

/**
 * Supabase client for code that returns a NextResponse it builds itself:
 * proxy.ts (session refresh) and the email-link routes (app/auth/callback,
 * app/auth/confirm). Route handlers use createRouteSupabaseClient from
 * ./routeSupabase instead.
 *
 * Cookies and the no-cache headers Supabase sets during a call are collected,
 * not written, because the response that will carry them is often decided
 * afterwards. Call applyTo(response) on the response you return. Every cookie
 * is written HttpOnly + Secure via hardenCookieOptions (audit session-cookie
 * F-1), and a rotation is never lost on a redirect (F-5).
 */
export function createRequestSupabaseClient(
  request: NextRequest,
  { checkTimeoutMs }: { checkTimeoutMs?: number } = {}
) {
  const pendingCookies: PendingCookie[] = [];
  const pendingHeaders: Record<string, string> = {};
  const { authFetch, keepsSession } = createAuthFetch(checkTimeoutMs);

  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
    db: NO_LIBRARY_RETRIES,
    global: { fetch: authFetch },
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        const allowed = keepsSession(cookiesToSet);
        pendingCookies.push(...allowed);
        // What runs next in this request (the page behind the proxy) must see
        // the renewed session too, or it would renew it a second time.
        for (const { name, value } of allowed) {
          if (value) request.cookies.set(name, value);
          else request.cookies.delete(name);
        }
        // Cache-Control and the like: a response carrying a session token must
        // never be cached.
        Object.assign(pendingHeaders, headers);
      },
    },
  });

  function applyTo<R extends NextResponse>(response: R): R {
    for (const { name, value, options } of pendingCookies) {
      response.cookies.set({ name, value, ...hardenCookieOptions(options) });
    }
    for (const [key, value] of Object.entries(pendingHeaders)) {
      response.headers.set(key, value);
    }
    return response;
  }

  return { supabase, applyTo };
}
