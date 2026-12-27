import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import type { NextRequest, NextResponse } from "next/server";
import {
  CHOOSE_PASSWORD_COOKIE,
  CHOOSE_PASSWORD_MAX_AGE_SECONDS,
  RECOVERY_COOKIE,
  RECOVERY_MAX_AGE_SECONDS,
  SIGN_UP_COOKIE,
} from "./authCookies";
import { hardenCookieOptions } from "./cookieOptions";
import { logSupabaseError } from "./logger";

/**
 * Whose password does a new account have? The auth service keeps the one that
 * was typed first for an address, also when somebody else signs up with it
 * later: it cannot know whose address it is. Whoever opens the link in the
 * mailbox is the owner. So when the address was used more than once before the
 * account was confirmed, the owner chooses the password then.
 */

// The address itself does not belong in a cookie on a shared computer.
const addressId = (email: string) =>
  createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 16);

/** The value of SIGN_UP_COOKIE. */
export const signUpNote = (email: string, at: number) => `${addressId(email)}.${at}`;

/** When this browser last signed up, if that was with this address. */
function readSignUpNote(note: string | undefined, email: string | undefined): number | null {
  const [id, at] = (note ?? "").split(".");
  return email && id === addressId(email) && Number(at) > 0 ? Number(at) : null;
}

/** The auth service sends one email a minute, and a first one takes no such time. */
const SAME_SIGN_UP_MS = 10_000;
/** With Supabase's default emails, the session follows the confirmation after a redirect. */
const JUST_CONFIRMED_MS = 10 * 60_000;

const later = (a: string | number | undefined, b: string | undefined) =>
  new Date(a ?? NaN).getTime() - new Date(b ?? NaN).getTime();

/**
 * Whether somebody else may know the password of an account that an email link
 * has just confirmed. `user` as the auth service returned it with the session.
 */
export function isPasswordInDoubt(user: User, request: NextRequest): boolean {
  // A later sign-in link says nothing about how the account began.
  if (!(later(user.last_sign_in_at, user.email_confirmed_at) < JUST_CONFIRMED_MS)) return false;
  // More than one confirmation email. A change of the password clears this date.
  if (later(user.confirmation_sent_at, user.created_at) > SAME_SIGN_UP_MS) return true;
  // Or no second email, because the first was less than a minute old or the
  // site had no emails left, and the visitor signed up all the same.
  const signUp = readSignUpNote(request.cookies.get(SIGN_UP_COOKIE)?.value, user.email);
  return signUp !== null && later(signUp, user.created_at) > SAME_SIGN_UP_MS;
}

/**
 * Makes the old password worth nothing at once, also if the visitor leaves now.
 * If that fails, it stays until the visitor has chosen one.
 */
export async function replacePassword(supabase: SupabaseClient): Promise<void> {
  // 32 random bytes, and one of each kind that the password rule asks for.
  const password = `${randomBytes(32).toString("base64url")}aA1!`;
  const { error } = await supabase.auth.updateUser({ password });
  if (error) logSupabaseError("replace_password_failed", error);
}

/** Opens the "set new password" form for this account, and nothing else until it is done. */
export function askForPassword(response: NextResponse, user: User) {
  response.cookies.set(RECOVERY_COOKIE, user.id, {
    ...hardenCookieOptions(),
    maxAge: RECOVERY_MAX_AGE_SECONDS,
  });
  response.cookies.set(CHOOSE_PASSWORD_COOKIE, user.id, {
    ...hardenCookieOptions(),
    maxAge: CHOOSE_PASSWORD_MAX_AGE_SECONDS,
  });
}
