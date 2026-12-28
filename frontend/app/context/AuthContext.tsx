"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import type { AuthError, User } from "@supabase/supabase-js";
import { ACCOUNT_CHANGED_CODE, ACCOUNT_HEADER } from "../lib/accountHeader";
import { AUTH_MESSAGES } from "../lib/authErrors";
import { ACCOUNT_REQUEST_LIMIT_MS, SESSION_CHECK_LIMIT_MS } from "../lib/authLimits";
import { withTimeLimit } from "../lib/requests";
import type { SessionNotice } from "../lib/sessionNotice";
import { NETWORK_ERROR_MESSAGE } from "../lib/userMessages";
import AuthNotice, { type AuthNoticeContent } from "./AuthNotice";
import SessionCover, { holdBack, showsAccountData, toolsInUse } from "./SessionCover";
import SessionProblem from "./SessionProblem";

/**
 * "unknown": no authoritative answer yet (boot, or every check so far failed
 * with a network error / 429 / 5xx). "anonymous": the server said there is no
 * valid session. "authenticated": the server returned a user.
 */
export type SessionStatus = "unknown" | "anonymous" | "authenticated";

export interface UserProfile {
  id: string;
  username: string | null;
  email: string | null;
}

export interface UsernameResult {
  /** Ready to show. */
  error: string | null;
  /** The error is about the username itself: taken, or not allowed. */
  refused?: boolean;
}

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  /** Signed in, but the profile could not be read yet. The check repeats by itself. */
  profileUnavailable: boolean;
  sessionStatus: SessionStatus;
  /** "anonymous" because the visitor signed out or deleted the account, not because the session ended by itself. */
  signedOutHere: boolean;
  /** "anonymous" because the session ended by itself: what the login form should say. */
  sessionNotice: SessionNotice | null;
  /** True only until the first /api/auth/me attempt settles (answer or failure). */
  loading: boolean;
  /** The last check got no answer because too many requests came from this address: waiting helps. */
  tooManyRequests: boolean;
  /** Re-check the session now (not debounced). Never signs out on a transient failure. Resolves to whether the server answered. */
  refreshSession: () => Promise<boolean>;
  /** `returnTo`: the page that the link in the confirmation email leads to. */
  signUp: (email: string, password: string, username: string, captchaToken?: string, returnTo?: string) => Promise<{ error: AuthError | null }>;
  signIn: (email: string, password: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  /** On failure the visitor stays signed in and is told so. */
  signOut: () => Promise<{ error: string | null }>;
  /** The account was just deleted: show that, everywhere. */
  accountDeleted: () => void;
  /** Headers for a request that acts on the account this page is showing. */
  accountHeaders: () => Record<string, string>;
  /** The server refused with 409: say that another account is signed in now, and show it. `text`: when "nothing was changed" may not be true. */
  accountChanged: (text?: string) => void;
  /** The server refused with 401: find out, and say on the login form that nothing was changed, or what `notice` says. */
  sessionEnded: (notice?: SessionNotice) => void;
  /** Send the confirmation email of a sign-up again. */
  resendConfirmation: (email: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  resetPassword: (email: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  updatePassword: (newPassword: string, currentPassword?: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  /** PATCH /api/profile. */
  updateUsername: (username: string) => Promise<UsernameResult>;
}

/** A window focus re-checks the session at most this often. */
export const FOCUS_REFRESH_MIN_INTERVAL_MS = 30_000;
/**
 * After a failed check, or while one is still waiting for its answer, focus and
 * "online" events start a new one at most this often (bounds a flapping connection).
 */
export const FAILED_RETRY_MIN_INTERVAL_MS = 2_000;
/**
 * While no check has succeeded yet, or none could read the profile, try again
 * after these delays (the last one repeats). Until then a signed-in visitor
 * looks signed out in the header, or has no username.
 */
export const UNKNOWN_RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 60_000];

const USERNAME_UPDATE_FAILED = "Could not update username. Please try again.";
const SIGN_OUT_FAILED =
  "We couldn't sign you out, so you are still signed in. Check your connection and try again.";
/** Shown when a password change got no answer: it may have been saved. */
export const PASSWORD_ANSWER_LOST =
  "We lost the connection before we got an answer. Your password may already be changed: when you are asked for it, try the new one first.";
/** Said on the next try, instead of a text that hides that the change was saved. */
const AFTER_LOST_PASSWORD_ANSWER: Record<string, string> = {
  currentPasswordIncorrect:
    "Your current password is incorrect. Your earlier change may have been saved before the connection was lost: try the new password you chose then.",
  samePassword:
    "This is already your password. Your earlier change was probably saved before the connection was lost, so you can sign in with it.",
};
const COOKIES_BLOCKED =
  "You are not signed in, because your browser blocks cookies. Allow cookies for this site, then sign in again.";
const EMAIL_CONFIRMED = "Your email address is confirmed, and you are signed in.";
/** The account page says why: somebody else confirmed an account with the name first. */
const EMAIL_CONFIRMED_WITHOUT_NAME = `${EMAIL_CONFIRMED} You have no username yet: choose one in Account Settings.`;
/** True only for the account that was on screen when they were said. */
const SAYS_SIGNED_IN = [EMAIL_CONFIRMED, EMAIL_CONFIRMED_WITHOUT_NAME, SIGN_OUT_FAILED];
/** Where the owner of a new account chooses its password (lib/authPassword.ts). */
const CHOOSE_PASSWORD_PATH = "/auth/reset-password";
const SIGNING_OUT = "Signing you out…";
/** Signing out usually takes less, and then needs no words. */
export const SIGNING_OUT_NOTICE_AFTER_MS = 1_000;
const ACCOUNT_DELETED = "Your account and everything saved in it have been deleted.";

/**
 * Tells the other tabs which account this tab found itself signed in to: its
 * id, or null for none. SIGNED_OUT: none, because the visitor signed out.
 */
const CHANNEL_NAME = "pokefin-session";
const SIGNED_OUT = "signed-out";

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const FETCH_HEADERS = {
  "Content-Type": "application/json",
  "x-pokefin-request": "1",
} as const;

type AuthSnapshot = {
  status: SessionStatus;
  signedOutHere: boolean;
  sessionNotice: SessionNotice | null;
  user: User | null;
  /** `undefined`: not read yet. `null`: read, and there is none. */
  profile: UserProfile | null | undefined;
  /** A check ended while the profile was still not read. */
  profileUnavailable: boolean;
};

/** `profile: undefined` means "not known in this update": keep the current one for the same user. */
type IncomingAuth = {
  user: User | null;
  profile?: UserProfile | null;
  profileUnavailable?: boolean;
  signedOutHere?: boolean;
  sessionNotice?: SessionNotice | null;
};

type MeResponse = {
  user?: User | null;
  profile?: UserProfile | null;
  profileError?: boolean;
  accountGone?: boolean;
  /** With `user: null`: the browser still had a session cookie. */
  hadSession?: boolean;
  emailConfirmed?: boolean;
  mustChoosePassword?: boolean;
};

const INITIAL_SNAPSHOT: AuthSnapshot = {
  status: "unknown",
  signedOutHere: false,
  sessionNotice: null,
  user: null,
  profile: null,
  profileUnavailable: false,
};

/**
 * Coerce a message into the shape the UI expects (`AuthError | null`).
 * `code` is a key of AUTH_MESSAGES when the server sent one. `status` is 0
 * when there was no answer.
 */
function asAuthError(message: string, status = 0, code?: string): AuthError {
  return { name: "AuthError", message, status, code } as AuthError;
}

type Failure = { message: string; code?: string };

async function readFailure(res: Response, fallback: string): Promise<Failure> {
  let data: { error?: unknown; code?: unknown } | null = null;
  try {
    data = await res.json();
  } catch {
    /* Not one of our answers. */
  }
  if (typeof data?.error === "string") {
    return { message: data.error, code: typeof data.code === "string" ? data.code : undefined };
  }
  return { message: res.status === 429 ? AUTH_MESSAGES.rateLimited : fallback };
}

/** null when the browser has none, or denies it: Firefox throws when all cookies are blocked. */
function openChannel(): BroadcastChannel | null {
  try {
    return new BroadcastChannel(CHANNEL_NAME);
  } catch {
    return null;
  }
}

/** Structural equality for the small JSON payloads /api/auth/me returns. */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/** Returns `prev` itself when nothing changed, so React skips the re-render. */
function nextSnapshot(prev: AuthSnapshot, incoming: IncomingAuth): AuthSnapshot {
  if (!incoming.user) {
    if (prev.status === "anonymous" && prev.user === null && prev.profile === null) {
      // Two checks can find the same end: one on focus, and one after a change
      // was refused, which knows more.
      const isKnown = !incoming.sessionNotice || incoming.sessionNotice === prev.sessionNotice;
      if (prev.sessionNotice !== "session_ended" || isKnown) return prev;
      return { ...prev, sessionNotice: incoming.sessionNotice ?? null };
    }
    return {
      status: "anonymous",
      signedOutHere: incoming.signedOutHere ?? false,
      // Whoever was not signed in here has nothing to be told.
      sessionNotice: prev.user ? (incoming.sessionNotice ?? null) : null,
      user: null,
      profile: null,
      profileUnavailable: false,
    };
  }
  const user = sameJson(prev.user, incoming.user) ? (prev.user as User) : incoming.user;
  let profile: UserProfile | null | undefined;
  if (incoming.profile === undefined) {
    profile = prev.user?.id === user.id ? prev.profile : undefined;
  } else {
    profile = sameJson(prev.profile, incoming.profile) ? prev.profile : incoming.profile;
  }
  const profileUnavailable = profile === undefined && incoming.profileUnavailable === true;
  if (
    prev.status === "authenticated" &&
    prev.user === user &&
    prev.profile === profile &&
    prev.profileUnavailable === profileUnavailable
  ) {
    return prev;
  }
  return {
    status: "authenticated",
    signedOutHere: false,
    sessionNotice: null,
    user,
    profile,
    profileUnavailable,
  };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<AuthSnapshot>(INITIAL_SNAPSHOT);
  const [initialCheckDone, setInitialCheckDone] = useState(false);
  const [tooManyRequests, setTooManyRequests] = useState(false);
  // The account whose owner has yet to choose its password.
  const [passwordOpenFor, setPasswordOpenFor] = useState<string | null>(null);

  const lastRefreshStartedAt = useRef(0);
  // True when the last /api/auth/me attempt ended without an answer
  // (network error, 429, 5xx, unreadable body). Lets focus and "online" retry at once.
  const lastRefreshFailed = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  // Gives up on the check in flight, and starts another in its place.
  const replaceCheck = useRef<() => void>(() => {});
  // What another tab reported since the last check here that got an answer
  // (`id: null` means none; `signedOut` that the visitor signed out there).
  const heard = useRef<{ id: string | null; signedOut: boolean } | undefined>(undefined);
  // The visitor just signed in, and no check has got an answer since.
  const justSignedIn = useRef(false);
  // The page was left with an account on it ("left"), and shows none of it from
  // when it comes back ("returned") until a check has an answer. Otherwise null.
  const absence = useRef<"left" | "returned" | null>(null);
  // The same for the screen. A new object each time, so that every return ends
  // with a render. `tools`: see toolsInUse.
  const [page, setPage] = useState<{
    isUnconfirmed: boolean;
    checkFailed?: boolean;
    tools?: readonly string[];
  }>({ isUnconfirmed: false });
  const pathname = usePathname() ?? "";
  const isCovered = page.isUnconfirmed && showsAccountData(pathname, page.tools ?? []);
  useLayoutEffect(() => {
    holdBack(isCovered ? "page" : page.isUnconfirmed ? "header" : null);
  }, [page, isCovered]);
  // Bumped by sign-in / sign-up / sign-out so an older in-flight
  // /api/auth/me answer cannot overwrite the new state.
  const generation = useRef(0);

  // What this tab shows, for code that runs outside a render.
  const shown = useRef(INITIAL_SNAPSHOT);
  const channel = useRef<BroadcastChannel | null>(null);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const failedChecks = useRef(0);
  // The account whose last password change may have been saved without our
  // hearing of it.
  const passwordChangeUnclear = useRef<string | null>(null);
  const [notice, setNotice] = useState<AuthNoticeContent | null>(null);

  /** The server said who is signed in, so the page can show it. */
  const uncover = useCallback(() => {
    // An answer from before the page was left says nothing about now.
    if (absence.current !== "returned") return;
    absence.current = null;
    setPage({ isUnconfirmed: false });
  }, []);

  const apply = useCallback((incoming: IncomingAuth) => {
    const prev = shown.current;
    const next = nextSnapshot(prev, incoming);
    shown.current = next;
    setSnapshot(next);
    if (next.user === null) uncover();
    if (next.status !== prev.status || next.user?.id !== prev.user?.id) {
      const signedOut = prev.user !== null && next.user === null && next.sessionNotice === null;
      channel.current?.postMessage(signedOut ? SIGNED_OUT : (next.user?.id ?? null));
      const outdated = next.user ? [...SAYS_SIGNED_IN, ACCOUNT_DELETED] : SAYS_SIGNED_IN;
      setNotice((said) => (said && outdated.includes(said.text) ? null : said));
    }
  }, [uncover]);

  const showAccountDeleted = useCallback(() => {
    apply({ user: null, profile: null, signedOutHere: true });
    setNotice({ tone: "status", text: ACCOUNT_DELETED });
  }, [apply]);

  const invalidatePending = useCallback(() => {
    generation.current += 1;
    inFlight.current = null;
    justSignedIn.current = false;
  }, []);

  // Always issues a new request. Use refreshSession() to share an in-flight one.
  // `notice`: what to say if the session turns out to have ended.
  const startRefresh = useCallback(function start(notice: SessionNotice = "session_ended"): Promise<void> {
    const gen = generation.current;
    lastRefreshStartedAt.current = Date.now();
    clearTimeout(retryTimer.current);
    // A report that arrives from now on is newer than the answer to this check.
    const known = heard.current;
    const isOutdated = (id: string | null) =>
      heard.current !== undefined && heard.current !== known && heard.current.id !== id;
    const answered = () => {
      lastRefreshFailed.current = false;
      failedChecks.current = 0;
      heard.current = undefined;
      justSignedIn.current = false;
      setTooManyRequests(false);
      uncover();
    };
    const showSignedOut = (hadSession: boolean) => {
      const reported = heard.current?.id === null ? heard.current : undefined;
      const cookieRefused = justSignedIn.current && !hadSession && !reported;
      // Signing out takes the cookie away, and a page in memory is not told of it.
      const signedOut = reported ? reported.signedOut : absence.current !== null && !hadSession;
      answered();
      apply({ user: null, profile: null, sessionNotice: signedOut || cookieRefused ? null : notice });
      if (cookieRefused) setNotice({ tone: "alert", text: COOKIES_BLOCKED });
    };
    const failed = () => {
      lastRefreshFailed.current = true;
      // This tab may still show an account that another tab signed out of.
      const isContradicted =
        heard.current !== undefined && heard.current.id !== (shown.current.user?.id ?? null);
      const { status, user, profile } = shown.current;
      const isIncomplete = user !== null && profile === undefined;
      if (isIncomplete) apply({ user, profileUnavailable: true });
      const isUnconfirmed = absence.current !== null;
      if (status !== "unknown" && !isContradicted && !isIncomplete && !isUnconfirmed) return;
      const delays = UNKNOWN_RETRY_DELAYS_MS;
      const delay = delays[Math.min(failedChecks.current, delays.length - 1)];
      failedChecks.current += 1;
      retryTimer.current = setTimeout(() => {
        // A hidden tab checks again when it gets the focus.
        if (document.visibilityState === "visible") void (inFlight.current ?? start(notice));
      }, delay);
    };
    // `status`: of an answer that says nothing about the session.
    const unanswered = (status?: number) => {
      setTooManyRequests(status === 429);
      setPage((page) => (page.isUnconfirmed ? { ...page, checkFailed: true } : page));
      failed();
    };
    const replaced = new AbortController();
    replaceCheck.current = () => replaced.abort();
    const request = (async () => {
      let res: Response;
      let body: MeResponse | null;
      try {
        [res, body] = await withTimeLimit(
          SESSION_CHECK_LIMIT_MS,
          async (signal) => {
            const res = await fetch("/api/auth/me", {
              method: "GET",
              credentials: "same-origin",
              cache: "no-store",
              signal,
            });
            return [res, res.ok ? ((await res.json()) as MeResponse) : null] as const;
          },
          replaced.signal
        );
      } catch {
        // Says nothing about the session: keep state.
        if (gen !== generation.current) return;
        // Whoever waits for this check gets the answer to the new one.
        if (replaced.signal.aborted) return start(notice);
        unanswered();
        return;
      }
      if (gen !== generation.current) return;
      // Our route says "not signed in" with 200 and `user: null` only. A 401 or
      // 403 comes from something in between, such as a firewall.
      if (body?.user === undefined) {
        unanswered(res.status);
        return;
      }
      if (isOutdated(body.user?.id ?? null)) return start(notice);
      setPasswordOpenFor(body.user && body.mustChoosePassword ? body.user.id : null);
      // After apply, which takes away what was said about another account.
      const sayIfConfirmed = () => {
        if (!body.emailConfirmed) return;
        const hasNoName = body.profile && !body.profile.username;
        setNotice({ tone: "status", text: hasNoName ? EMAIL_CONFIRMED_WITHOUT_NAME : EMAIL_CONFIRMED });
      };
      if (body.user && body.profileError) {
        apply({ user: body.user, profileUnavailable: true });
        sayIfConfirmed();
        heard.current = undefined;
        justSignedIn.current = false;
        setTooManyRequests(false);
        uncover();
        if (shown.current.profile === undefined) failed();
        else answered();
        return;
      }
      if (!body.user && !body.accountGone) {
        showSignedOut(body.hadSession !== false);
        return;
      }
      answered();
      if (body.accountGone) showAccountDeleted();
      else apply({ user: body.user, profile: body.profile ?? null });
      sayIfConfirmed();
    })();
    inFlight.current = request;
    void request.finally(() => {
      if (inFlight.current === request) inFlight.current = null;
    });
    return request;
  }, [apply, uncover, showAccountDeleted]);

  const refreshSession = useCallback(
    (): Promise<boolean> =>
      (inFlight.current ?? startRefresh()).then(() => !lastRefreshFailed.current),
    [startRefresh]
  );

  useEffect(() => {
    let cancelled = false;
    void refreshSession().finally(() => {
      if (!cancelled) setInitialCheckDone(true);
    });

    // Focus catches "my session expired while the tab was in the background"
    // and "I signed out in another tab". Debounced: /api/* shares one limit per
    // address (app/lib/rateLimit.ts), and a focus burst must not use it up.
    const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      // Offline: the request would fail and use up the 30 s window. "online" retries.
      if (isOffline()) return;
      recheck();
    };
    // Connection back (typical on a phone after the radio reconnects).
    const onOnline = () => {
      if (document.visibilityState === "visible") recheck();
    };
    // Retry at once if the last check failed, otherwise the normal 30 s limit
    // applies. A check still without an answer was probably sent over a
    // connection that is gone by now.
    const recheck = () => {
      const minInterval =
        lastRefreshFailed.current || inFlight.current
          ? FAILED_RETRY_MIN_INTERVAL_MS
          : FOCUS_REFRESH_MIN_INTERVAL_MS;
      if (Date.now() - lastRefreshStartedAt.current < minInterval) return;
      if (inFlight.current) replaceCheck.current();
      else void refreshSession();
    };
    // A browser can keep a page that is left in memory, and show it on Back as it
    // was (Safari does by default). It hears of nothing meanwhile: somebody can
    // have signed out, and another person be sitting there. Hidden when it is
    // left, or it would show for a moment first.
    const onPageHide = ({ persisted }: PageTransitionEvent) => {
      const { user } = shown.current;
      if (!persisted || user === null) return;
      absence.current = "left";
      const tools = toolsInUse(user.id);
      holdBack(showsAccountData(window.location.pathname, tools) ? "page" : "header");
      setPage({ isUnconfirmed: true, tools });
    };
    const onPageShow = ({ persisted }: PageTransitionEvent) => {
      if (!persisted) return;
      if (absence.current) {
        absence.current = "returned";
        const { user } = shown.current;
        // Another tab can have kept a recipe meanwhile.
        const tools = user ? toolsInUse(user.id) : [];
        // Leaving can break off a check. That is no failure to tell of.
        setPage({ isUnconfirmed: true, tools });
      }
      // A check from before the page was left may never get its answer.
      if (inFlight.current) replaceCheck.current();
      else void startRefresh();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("focus", onFocus);
    // A phone that comes back from another app does not always report a focus.
    document.addEventListener("visibilitychange", onFocus);
    window.addEventListener("online", onOnline);
    // Another tab signed in, signed out or switched accounts: show the same
    // here at once, instead of acting for an account that is no longer signed in.
    channel.current = openChannel();
    if (channel.current) {
      channel.current.onmessage = ({ data }: MessageEvent<string | null>) => {
        // Never restart a check that is on its way: with a dozen tabs, each
        // one's answer would restart all the others, and use up the rate limit.
        const id = data === SIGNED_OUT ? null : data;
        if (!inFlight.current && id === (shown.current.user?.id ?? null)) return;
        // The tabs that follow a sign-out report it too, and some later than others.
        const signedOut = data === SIGNED_OUT || (id === null && (heard.current?.signedOut ?? false));
        heard.current = { id, signedOut };
        if (!inFlight.current) void startRefresh();
      };
    }

    return () => {
      cancelled = true;
      clearTimeout(retryTimer.current);
      channel.current?.close();
      channel.current = null;
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      window.removeEventListener("online", onOnline);
    };
  }, [refreshSession, startRefresh]);

  // Nothing else on the site until the password is chosen, except asking for a
  // new link. A new page load: this tab may be out of date, and the server knows.
  const userId = snapshot.user?.id;
  useEffect(() => {
    if (userId && userId === passwordOpenFor && !pathname.startsWith("/auth/")) {
      window.location.replace(CHOOSE_PASSWORD_PATH);
    }
  }, [userId, passwordOpenFor, pathname]);

  const accountHeaders = useCallback((): Record<string, string> => {
    const id = shown.current.user?.id;
    return id ? { [ACCOUNT_HEADER]: id } : {};
  }, []);

  const sessionEnded = useCallback(
    (notice: SessionNotice = "nothing_changed") => void startRefresh(notice),
    [startRefresh]
  );

  // Said here, not on the page: the page starts afresh for the other account.
  const accountChanged = useCallback((text: string = AUTH_MESSAGES.accountChanged) => {
    setNotice({ tone: "alert", text });
    void startRefresh();
  }, [startRefresh]);

  /**
   * POST to one of our auth routes. `error` is ready to show. `body` is null
   * when the request worked and its answer could not be read.
   */
  const post = useCallback(
    async (path: string, payload: object, fallback: string, headers = {}) => {
      try {
        return await withTimeLimit(ACCOUNT_REQUEST_LIMIT_MS, async (signal) => {
          const res = await fetch(path, {
            method: "POST",
            headers: { ...FETCH_HEADERS, ...headers },
            credentials: "same-origin",
            body: JSON.stringify(payload),
            signal,
          });
          if (res.ok) {
            const body: { user?: User | null } | null = await res.json().catch(() => null);
            return { body, error: null };
          }
          const { message, code } = await readFailure(res, fallback);
          return { body: null, error: asAuthError(message, res.status, code) };
        });
      } catch {
        return { body: null, error: asAuthError(NETWORK_ERROR_MESSAGE) };
      }
    },
    []
  );

  const signUp = useCallback(
    async (email: string, password: string, username: string, captchaToken?: string, returnTo?: string) => {
      const { error } = await post(
        "/api/auth/sign-up",
        { email, password, username, captchaToken, next: returnTo },
        "We couldn't create your account. Please try again."
      );
      if (error) return { error };
      setNotice(null);
      // With email confirmation on, sign-up leaves no session, so ask the
      // server instead of assuming one.
      invalidatePending();
      void startRefresh();
      return { error: null };
    },
    [post, invalidatePending, startRefresh]
  );

  const signIn = useCallback(
    async (email: string, password: string, captchaToken?: string) => {
      const { body, error } = await post(
        "/api/auth/sign-in",
        { email, password, captchaToken },
        "We couldn't sign you in. Please try again."
      );
      if (error) return { error };
      // Without one, the answer got lost on the way; the check below finds the session.
      const signedInUser = body?.user ?? null;
      invalidatePending();
      // The late answer to a check of the account before would delete the new session's cookie.
      replaceCheck.current();
      justSignedIn.current = true;
      setNotice(null);
      if (signedInUser) apply({ user: signedInUser, profile: undefined });
      const check = startRefresh(); // loads the profile; the caller does not wait for it
      if (!signedInUser) await check;
      return { error: null };
    },
    [post, apply, invalidatePending, startRefresh]
  );

  const signOut = useCallback(async () => {
    invalidatePending();
    let signedOut = false;
    const slow = setTimeout(
      () => setNotice({ tone: "status", text: SIGNING_OUT }),
      SIGNING_OUT_NOTICE_AFTER_MS
    );
    try {
      const res = await withTimeLimit(ACCOUNT_REQUEST_LIMIT_MS, (signal) =>
        fetch("/api/auth/sign-out", {
          method: "POST",
          headers: FETCH_HEADERS,
          credentials: "same-origin",
          signal,
        })
      );
      signedOut = res.ok;
    } catch {
      /* The session cookie is still there, so the visitor is still signed in. */
    }
    clearTimeout(slow);
    // Without an answer it may have worked all the same, and a check have found that out.
    if (!signedOut && shown.current.status !== "anonymous") {
      setNotice({ tone: "alert", text: SIGN_OUT_FAILED });
      return { error: SIGN_OUT_FAILED };
    }
    // Again: a focus refresh that started while the POST was in flight may
    // still report the old session; drop it.
    invalidatePending();
    setNotice(null);
    apply({ user: null, profile: null, signedOutHere: true });
    return { error: null };
  }, [apply, invalidatePending]);

  const accountDeleted = useCallback(() => {
    invalidatePending();
    showAccountDeleted();
  }, [invalidatePending, showAccountDeleted]);

  // The server route forwards the captcha token and a fixed redirectTo, and
  // stores the PKCE verifier in an HttpOnly cookie (F019, F079).
  const resetPassword = useCallback(
    async (email: string, captchaToken?: string) => {
      const { error } = await post(
        "/api/auth/forgot-password",
        { email, captchaToken },
        "We couldn't send the reset email. Please try again."
      );
      return { error };
    },
    [post]
  );

  const resendConfirmation = useCallback(
    async (email: string, captchaToken?: string) => {
      const { error } = await post(
        "/api/auth/resend-confirmation",
        { email, captchaToken },
        "We couldn't send the email. Please try again."
      );
      return { error };
    },
    [post]
  );

  // The account page sends the current password with a captcha token (F078);
  // the reset-password page, opened by an email link, sends neither.
  const updatePassword = useCallback(
    async (newPassword: string, currentPassword?: string, captchaToken?: string) => {
      const account = shown.current.user?.id ?? null;
      const { error } = await post(
        "/api/auth/update-password",
        { password: newPassword, currentPassword, captchaToken },
        "We couldn't change your password. Please try again.",
        accountHeaders()
      );
      if (!error) {
        passwordChangeUnclear.current = null;
        setPasswordOpenFor(null);
        return { error: null };
      }
      if (error.code === ACCOUNT_CHANGED_CODE) accountChanged();
      else if (error.code === "sessionExpired") {
        void startRefresh(
          passwordChangeUnclear.current === account ? "password_unclear" : "nothing_changed"
        );
      }
      if (error.status === 0 || error.status! >= 500) {
        passwordChangeUnclear.current = account;
        return { error: error.status === 0 ? asAuthError(PASSWORD_ANSWER_LOST) : error };
      }
      const explained =
        passwordChangeUnclear.current === account && AFTER_LOST_PASSWORD_ANSWER[error.code ?? ""];
      return { error: explained ? asAuthError(explained, error.status, error.code) : error };
    },
    [post, accountHeaders, accountChanged, startRefresh]
  );

  const updateUsername = useCallback(
    async (username: string): Promise<UsernameResult> => {
      let res: Response;
      let failure: Failure | null;
      let saved: UserProfile | null | undefined;
      try {
        [res, failure, saved] = await withTimeLimit(ACCOUNT_REQUEST_LIMIT_MS, async (signal) => {
          const res = await fetch("/api/profile", {
            method: "PATCH",
            headers: { ...FETCH_HEADERS, ...accountHeaders() },
            credentials: "same-origin",
            body: JSON.stringify({ username }),
            signal,
          });
          if (!res.ok) return [res, await readFailure(res, USERNAME_UPDATE_FAILED), null] as const;
          // Saved, even if the body is unreadable; the next refresh brings the profile.
          const body: { profile?: UserProfile | null } | null = await res.json().catch(() => null);
          return [res, null, body?.profile] as const;
        });
      } catch {
        return { error: NETWORK_ERROR_MESSAGE };
      }
      if (res.status === 401) {
        sessionEnded();
        return { error: AUTH_MESSAGES.sessionExpired };
      }
      if (failure) {
        const isOtherAccount = failure.code === ACCOUNT_CHANGED_CODE;
        if (isOtherAccount) accountChanged();
        const refused = !isOtherAccount && (res.status === 400 || res.status === 409);
        return { error: failure.message, refused };
      }
      if (saved) {
        // A session check still in flight may have read the old name.
        invalidatePending();
        const { user } = shown.current;
        if (user?.id === saved.id) apply({ user, profile: saved });
        // The dropped check was also the one to look into this report, or this return.
        if (heard.current || absence.current) void startRefresh();
      }
      return { error: null };
    },
    [apply, accountHeaders, accountChanged, sessionEnded, invalidatePending, startRefresh]
  );

  const value = useMemo<AuthContextType>(
    () => ({
      user: snapshot.user,
      profile: snapshot.profile ?? null,
      profileUnavailable: snapshot.profileUnavailable,
      sessionStatus: snapshot.status,
      signedOutHere: snapshot.signedOutHere,
      sessionNotice: snapshot.sessionNotice,
      loading: !initialCheckDone,
      tooManyRequests,
      refreshSession,
      signUp,
      signIn,
      signOut,
      accountDeleted,
      accountHeaders,
      accountChanged,
      sessionEnded,
      resendConfirmation,
      resetPassword,
      updatePassword,
      updateUsername,
    }),
    [
      snapshot,
      initialCheckDone,
      tooManyRequests,
      refreshSession,
      signUp,
      signIn,
      signOut,
      accountDeleted,
      accountHeaders,
      accountChanged,
      sessionEnded,
      resendConfirmation,
      resetPassword,
      updatePassword,
      updateUsername,
    ]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
      {isCovered && (
        <SessionCover>
          {page.checkFailed && (
            <SessionProblem tooManyRequests={tooManyRequests} onRetry={refreshSession} />
          )}
        </SessionCover>
      )}
      {/* Keyed: a new text is announced only as a new element. */}
      {notice && <AuthNotice key={notice.text} {...notice} onDismiss={() => setNotice(null)} />}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
