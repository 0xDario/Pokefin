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
  leakedPassword:
    "This password has appeared in a data leak, so others may know it. Please choose a different one.",
  samePassword: "Your new password must be different from your current password.",
  // Never says that the address has an account: that is private.
  userExists:
    "We could not create an account with these details. If you already have one, sign in or reset your password.",
  invalidEmail: "Please enter a valid email address.",
  invalidUsername: USERNAME_FORMAT_MESSAGE,
  usernameTaken: "This username is taken. Choose another one, or sign in if it is yours.",
  signUpFailed:
    "We could not create your account. Our email service may be down. Please try again later.",
  // Only when we could not ask whether the username is free. The auth service
  // does not say why it failed: the name is taken, or the email could not be sent.
  usernameUnavailable:
    "We could not create your account. The username may be taken, so try another one. If that does not help, our email service may be down. Please try again later.",
  rateLimited: "Too many attempts. Please wait a minute and try again.",
  // The auth service refuses a banned account whatever the password is. So this
  // is no place to say what is known about the account.
  accountRefused:
    "We can't sign you in to this account. If you think that is a mistake, contact us: the Privacy page says how.",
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
/** "sign_up_unchecked": a sign-up without knowing whether the username is free. */
export type AuthErrorContext = "sign_in" | "sign_up" | "sign_up_unchecked" | "update_password" | "forgot_password";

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
  user_banned: { key: "accountRefused", status: 403 },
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

/**
 * No email went out: this address got one less than a minute ago, or the whole
 * site has used up its emails for the hour. The auth service has one code for
 * both. The first happens only to a real account, so no visitor may hear of
 * either: the routes answer as if the email had been sent, and the pages say
 * what to do when none arrives. The message in the log tells the owner which it
 * was ("email rate limit exceeded" is the whole site's).
 */
export const isEmailLimit = (error: { code?: unknown }) => error.code === "over_email_send_rate_limit";
export const EMAIL_LIMIT_EVENT = "email_limit_reached";

/**
 * The email service refused the email (500), or took too long (504). Neither has
 * a code. For a reset or another confirmation email this, too, happens only to
 * a real account, so the routes answer as above. An auth service that does not
 * answer at all fails for every address, and stays an error.
 */
export const isSendingFailure = (error: { code?: unknown; status?: unknown }) =>
  !error.code && (error.status === 500 || error.status === 504);

/** The refusal for a password that breaks our rule, or null when it passes. */
export function passwordRefusal(password: string): MappedAuthError | null {
  const problem = passwordProblem(password);
  if (!problem) return null;
  return authMessage(problem === PASSWORD_TOO_LONG_MESSAGE ? "passwordTooLong" : "weakPassword", 400);
}

export function mapAuthError(
  error: { code?: unknown; status?: unknown; reasons?: unknown } | null | undefined,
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

  // Our own rule has passed by then, so the general text would be no help.
  if (code === "weak_password" && Array.isArray(error?.reasons) && error.reasons.includes("pwned")) {
    return authMessage("leakedPassword", 422);
  }

  // Own-property lookup only: a code such as "constructor" or "toString"
  // must not resolve to an Object.prototype member.
  const known =
    code && Object.prototype.hasOwnProperty.call(BY_CODE, code) ? BY_CODE[code] : undefined;
  if (known) return authMessage(known.key, known.status);

  // GoTrue answers 500 (which auth-js turns into AuthRetryableFetchError with
  // status 500 and no code) when the confirmation email could not be sent.
  // Before migration 0057 a taken username is a 500 too. Exactly 500 only:
  // 502-504 and status 0 are outages.
  if (status === 500 && context === "sign_up") return authMessage("signUpFailed", 503);
  if (status === 500 && context === "sign_up_unchecked") return authMessage("usernameUnavailable", 409);
  if (status === 429) return authMessage("rateLimited", 429);
  if (status !== undefined && status >= 400 && status < 500) {
    return authMessage("generic", status);
  }
  return authMessage("generic", 500);
}
