/**
 * Map Supabase Auth (GoTrue) errors to a fixed allowlist of user-facing
 * messages. Every /api/auth/* route returns one of these strings instead
 * of `error.message`, so the UI never shows raw backend wording and a
 * future SDK or server change cannot put new text in front of users.
 * Log the original with logSupabaseError before calling mapAuthError.
 *
 * Mapping is by `error.code` (stable GoTrue codes, see
 * @supabase/auth-js lib/error-codes.d.ts), never by message text.
 *
 * Pure module: it must not import next/server, so it can be unit-tested
 * in the default jsdom Jest environment.
 */
import {
  PASSWORD_TOO_LONG_MESSAGE,
  PASSWORD_WEAK_MESSAGE,
  USERNAME_FORMAT_MESSAGE,
  passwordProblem,
} from "./validation";

export const AUTH_MESSAGES = {
  generic: "Something went wrong. Please try again.",
  invalidInput: "Please check the details you entered and try again.",
  captchaRequired: "Please complete the captcha check and try again.",
  captchaFailed: "The captcha check failed or expired. Please complete it again.",
  invalidCredentials: "Incorrect email or password.",
  emailNotConfirmed:
    "Please confirm your email address first. Open the link in the email we sent you when you signed up.",
  weakPassword: PASSWORD_WEAK_MESSAGE,
  passwordTooLong: PASSWORD_TOO_LONG_MESSAGE,
  samePassword: "Your new password must be different from your current password.",
  // Never says that the address has an account: that is private.
  userExists:
    "We could not create an account with these details. If you already have one, sign in or reset your password.",
  invalidEmail: "Please enter a valid email address.",
  invalidUsername: USERNAME_FORMAT_MESSAGE,
  // One text for two causes the auth service does not tell apart: the username
  // is taken, or the confirmation email could not be sent.
  usernameUnavailable:
    "We could not create your account. The username may be taken, so try another one. If that does not help, our email service may be down. Please try again later.",
  rateLimited: "Too many attempts. Please wait a minute and try again.",
  emailRateLimited:
    "Too many emails requested. Check your inbox first, or wait a few minutes and try again.",
  signupDisabled: "New sign-ups are temporarily disabled.",
  sessionExpired: "Your session has expired. Please sign in again.",
  currentPasswordRequired: "Please enter your current password.",
  currentPasswordIncorrect: "Your current password is incorrect.",
  accountChanged:
    "You signed in to another account in this browser, so nothing was changed. This page now shows that account.",
  reauthenticationNeeded:
    "For your security, please sign out, sign in again, and then change your password.",
} as const;

export type AuthMessageKey = keyof typeof AUTH_MESSAGES;
export type AuthErrorContext = "sign_in" | "sign_up" | "update_password" | "forgot_password";

export interface MappedAuthError {
  status: number;
  body: { error: string; code: AuthMessageKey };
}

const BY_CODE: Record<string, { key: AuthMessageKey; status: number }> = {
  invalid_credentials: { key: "invalidCredentials", status: 401 },
  email_not_confirmed: { key: "emailNotConfirmed", status: 400 },
  captcha_failed: { key: "captchaFailed", status: 400 },
  weak_password: { key: "weakPassword", status: 422 },
  same_password: { key: "samePassword", status: 422 },
  user_already_exists: { key: "userExists", status: 422 },
  email_exists: { key: "userExists", status: 422 },
  email_address_invalid: { key: "invalidEmail", status: 400 },
  validation_failed: { key: "invalidInput", status: 400 },
  over_request_rate_limit: { key: "rateLimited", status: 429 },
  over_email_send_rate_limit: { key: "emailRateLimited", status: 429 },
  signup_disabled: { key: "signupDisabled", status: 403 },
  session_not_found: { key: "sessionExpired", status: 401 },
  session_expired: { key: "sessionExpired", status: 401 },
  refresh_token_not_found: { key: "sessionExpired", status: 401 },
  bad_jwt: { key: "sessionExpired", status: 401 },
  no_authorization: { key: "sessionExpired", status: 401 },
  // Returned once the owner enables "require current password" (F078,
  // owner action 6). Not in auth-js's ErrorCode union, so they are
  // plain strings here; GoTrue answers 400 for both. v2.200.0 sends
  // current_password_invalid for a wrong one.
  current_password_required: { key: "currentPasswordRequired", status: 400 },
  current_password_invalid: { key: "currentPasswordIncorrect", status: 400 },
  current_password_mismatch: { key: "currentPasswordIncorrect", status: 400 },
  // Returned if the owner uses the fallback "Secure password change" toggle
  // and the session is older than 24 hours (F078 owner action 6). 400, not
  // 401: the session is valid, and WP04's AuthContext treats 401 as signed out.
  reauthentication_needed: { key: "reauthenticationNeeded", status: 400 },
  reauthentication_not_valid: { key: "reauthenticationNeeded", status: 400 },
};

/** Build a response payload for one of the fixed messages. */
export function authMessage(key: AuthMessageKey, status: number): MappedAuthError {
  return { status, body: { error: AUTH_MESSAGES[key], code: key } };
}

/** The refusal for a password that breaks our rule, or null when it passes. */
export function passwordRefusal(password: string): MappedAuthError | null {
  const problem = passwordProblem(password);
  if (!problem) return null;
  return authMessage(problem === PASSWORD_TOO_LONG_MESSAGE ? "passwordTooLong" : "weakPassword", 400);
}

export function mapAuthError(
  error: { code?: unknown; status?: unknown } | null | undefined,
  context: AuthErrorContext
): MappedAuthError {
  const code = typeof error?.code === "string" ? error.code : undefined;
  const status = typeof error?.status === "number" ? error.status : undefined;

  // A wrong current password on /account must never read as "signed out"
  // (401). If GoTrue ever reports it as invalid_credentials instead of
  // current_password_mismatch, keep it a 400 with the right message.
  if (context === "update_password" && code === "invalid_credentials") {
    return authMessage("currentPasswordIncorrect", 400);
  }

  // Own-property lookup only: a code such as "constructor" or "toString"
  // must not resolve to an Object.prototype member.
  const known =
    code && Object.prototype.hasOwnProperty.call(BY_CODE, code) ? BY_CODE[code] : undefined;
  if (known) return authMessage(known.key, known.status);

  // GoTrue answers "Database error saving new user" (HTTP 500, which
  // auth-js turns into AuthRetryableFetchError with status 500 and no
  // code) when the on_auth_user_created trigger (migrations/0004) fails:
  // after the route's own checks that means the profiles.username UNIQUE
  // constraint. A confirmation email that could not be sent is a 500 too, so
  // the text names both. Exactly 500 only: 502-504 and status 0 are outages.
  if (context === "sign_up" && status === 500) {
    return authMessage("usernameUnavailable", 409);
  }
  if (status === 429) return authMessage("rateLimited", 429);
  if (status !== undefined && status >= 400 && status < 500) {
    return authMessage("generic", status);
  }
  return authMessage("generic", 500);
}
