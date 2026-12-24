import { NextRequest, NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { hardenCookieOptions } from "../../lib/cookieOptions";
import { stripControlChars } from "../../lib/validation";

const RESET_PASSWORD_PATH = "/auth/reset-password";
// Where a failed or expired email link lands when it was not a recovery
// link. After a failed exchange the email is already confirmed (GoTrue
// verified it before redirecting), so the user just needs to sign in.
// WP13 renders a message for ?error=auth_link on the login page.
const AUTH_LINK_FAILED_PATH = "/auth/login?error=auth_link";

function safeNextPath(raw: string | null): string {
  if (!raw) return "/";
  // Strip ASCII control characters (CR/LF can split log lines or
  // headers if the value is ever propagated).
  const cleaned = stripControlChars(raw);
  // Only allow same-origin relative paths beginning with a single
  // forward slash. Block protocol-relative ("//evil"), URL-encoded
  // slashes, backslashes, and anything that decodes to a network-path
  // reference.
  if (!cleaned.startsWith("/")) return "/";
  if (cleaned.startsWith("//") || cleaned.startsWith("/\\")) return "/";
  try {
    const decoded = decodeURIComponent(cleaned);
    if (decoded.startsWith("//") || decoded.startsWith("/\\")) return "/";
  } catch {
    return "/";
  }
  return cleaned;
}

type PendingCookie = { name: string; value: string; options: CookieOptions };

export async function GET(request: NextRequest) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const next = safeNextPath(requestUrl.searchParams.get("next"));

  if (!code) {
    // GoTrue redirects here with ?error=...&error_code=... and no code when
    // the email link is expired or already used. Treat that like a failed
    // exchange instead of silently landing on `next`.
    if (requestUrl.searchParams.has("error")) {
      const failed = next === RESET_PASSWORD_PATH ? RESET_PASSWORD_PATH : AUTH_LINK_FAILED_PATH;
      return NextResponse.redirect(new URL(failed, request.url));
    }
    return NextResponse.redirect(new URL(next, request.url));
  }

  // Collect cookies and no-cache headers during the exchange, then write
  // them onto whichever redirect we decide on afterwards.
  const pendingCookies: PendingCookie[] = [];
  const pendingHeaders: Record<string, string> = {};

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet, headers) {
          pendingCookies.push(...cookiesToSet);
          Object.assign(pendingHeaders, headers);
        },
      },
    }
  );

  const flowId = requestUrl.searchParams.get("sb_flow_id") ?? undefined;
  const { data, error } = await supabase.auth.exchangeCodeForSession(
    code,
    flowId ? { flowId } : undefined
  );
  // auth-js 2.112 returns redirectType ("recovery" when the verifier was
  // stored by the recovery-email request) but does not declare it in the type.
  const redirectType = (data as unknown as { redirectType?: string | null } | null)
    ?.redirectType;

  let target: string;
  if (error) {
    // The reset page already renders "Link invalid or expired" when there
    // is no session, so a failed recovery exchange goes there.
    target = next === RESET_PASSWORD_PATH ? RESET_PASSWORD_PATH : AUTH_LINK_FAILED_PATH;
  } else if (redirectType === "recovery") {
    target = RESET_PASSWORD_PATH;
  } else {
    target = next;
  }

  const response = NextResponse.redirect(new URL(target, request.url));
  for (const { name, value, options } of pendingCookies) {
    // HttpOnly + Secure enforced, as before.
    response.cookies.set({ name, value, ...hardenCookieOptions(options) });
  }
  for (const [key, value] of Object.entries(pendingHeaders)) {
    response.headers.set(key, value);
  }
  return response;
}
