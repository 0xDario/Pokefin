import { hardenCookieOptions } from "./cookieOptions";

/** Holds the user id for whom an email link opened the "set new password" form. */
export const RECOVERY_COOKIE = "pf-recovery";
export const RECOVERY_MAX_AGE_SECONDS = 60 * 60;

/**
 * Holds the id of the account whose owner still has to choose the password (see
 * authPassword.ts). As long as the session can last: until then every page
 * leads to the form.
 */
export const CHOOSE_PASSWORD_COOKIE = "pf-choose-password";
export const CHOOSE_PASSWORD_MAX_AGE_SECONDS = 400 * 24 * 60 * 60;

/**
 * For which address somebody last signed up in this browser, and when
 * (authPassword.ts). Set by every sign-up that is not refused, so it does not
 * tell whether the address has an account.
 */
export const SIGN_UP_COOKIE = "pf-sign-up";
export const SIGN_UP_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * Holds the unused token of an email link between opening it and pressing the
 * button. One cookie for each link (see emailLinkId), so that links opened in
 * two tabs never stand in for each other.
 */
const EMAIL_LINK_PREFIX = "pf-email-link-";
export const emailLinkCookie = (linkId: string) => `${EMAIL_LINK_PREFIX}${linkId}`;
export const isEmailLinkCookie = (name: string) => name.startsWith(EMAIL_LINK_PREFIX);
/** More opened links than this are forgotten, so that they cannot pile up. */
export const EMAIL_LINK_LIMIT = 5;
export const EMAIL_LINK_MAX_AGE_SECONDS = 60 * 60;

/**
 * Where someone was when they decided to sign up, for the link in the
 * confirmation email. The link itself cannot carry it: it comes from a template
 * in the Supabase dashboard. Opened in another browser, it leads to the home
 * page as before.
 */
export const RETURN_COOKIE = "pf-return-to";
export const RETURN_MAX_AGE_SECONDS = 24 * 60 * 60;

/**
 * The id of the account whose address was just confirmed here. The next session
 * check takes it, and the page where the visitor landed says that it worked.
 */
export const CONFIRMED_COOKIE = "pf-confirmed";
export const CONFIRMED_COOKIE_PATH = "/api/auth/me";
export const CONFIRMED_MAX_AGE_SECONDS = 5 * 60;

/**
 * A receipt: the id of the account this browser just deleted. The page may
 * never hear the answer, and without a session nothing else can prove it.
 */
export const DELETED_COOKIE = "pf-deleted";
export const DELETED_MAX_AGE_SECONDS = 10 * 60;

// The session itself, in one cookie or in numbered chunks. Not the
// "-code-verifier" cookies: email links that are still unopened need those.
const SESSION_COOKIE_RE = /^sb-.+-auth-token(?:\.\d+)?$/;

export const isSessionCookie = (name: string) => SESSION_COOKIE_RE.test(name);

type CookieStore = {
  getAll: () => Array<{ name: string }>;
  set: (name: string, value: string, options: ReturnType<typeof hardenCookieOptions>) => unknown;
};

/**
 * End the session in this browser, whatever the auth service answers. On a
 * shared computer "signed out" has to be true even during an outage. `before`
 * names the cookies the request arrived with.
 */
export function expireSessionCookies(store: CookieStore, before: Array<{ name: string }> = []) {
  const names = new Set([...before, ...store.getAll()].map(({ name }) => name));
  for (const name of names) {
    if (isSessionCookie(name) || name === RECOVERY_COOKIE || name === CHOOSE_PASSWORD_COOKIE) {
      store.set(name, "", { ...hardenCookieOptions(), maxAge: 0 });
    }
  }
}
