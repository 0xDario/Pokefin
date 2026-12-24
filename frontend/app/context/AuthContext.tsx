"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { AuthError, User } from "@supabase/supabase-js";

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

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  sessionStatus: SessionStatus;
  /** "anonymous" because signOut() was called in this tab, not because the session ended by itself. */
  signedOutHere: boolean;
  /** True only until the first /api/auth/me attempt settles (answer or failure). */
  loading: boolean;
  /** Re-check the session now (not debounced). Never signs out on a transient failure. */
  refreshSession: () => Promise<void>;
  signUp: (email: string, password: string, username: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  signIn: (email: string, password: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  signOut: () => Promise<void>;
  resetPassword: (email: string, captchaToken?: string) => Promise<{ error: AuthError | null }>;
  updatePassword: (newPassword: string, currentPassword?: string) => Promise<{ error: AuthError | null }>;
  /** PATCH /api/profile. Returns a user-safe message on failure. */
  updateUsername: (username: string) => Promise<{ error: string | null }>;
}

/** A window focus re-checks the session at most this often. */
export const FOCUS_REFRESH_MIN_INTERVAL_MS = 30_000;
/** After a failed check, an "online" event retries at most this often (bounds a flapping connection). */
export const ONLINE_RETRY_MIN_INTERVAL_MS = 2_000;

const USERNAME_UPDATE_FAILED = "Could not update username. Please try again.";
const RATE_LIMITED = "Too many requests. Please wait a minute and try again.";
const NETWORK_ERROR = "Network error. Please try again.";

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const FETCH_HEADERS = {
  "Content-Type": "application/json",
  "x-pokefin-request": "1",
} as const;

type AuthSnapshot = {
  status: SessionStatus;
  signedOutHere: boolean;
  user: User | null;
  profile: UserProfile | null;
};

/** `profile: undefined` means "not known in this update": keep the current one for the same user. */
type IncomingAuth = { user: User | null; profile?: UserProfile | null; signedOutHere?: boolean };

type MeResponse = {
  user?: User | null;
  profile?: UserProfile | null;
  profileError?: boolean;
};

const INITIAL_SNAPSHOT: AuthSnapshot = {
  status: "unknown",
  signedOutHere: false,
  user: null,
  profile: null,
};

/**
 * Coerce an arbitrary thrown value or fetch error into the shape the
 * UI expects (`AuthError | null`). We only need a `.message` string,
 * but keep the AuthError type for backwards-compat with the auth pages.
 */
function asAuthError(message: string): AuthError {
  return { name: "AuthError", message, status: 0 } as AuthError;
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json();
    if (data && typeof data.error === "string") return data.error;
  } catch {
    /* ignore parse errors */
  }
  return fallback;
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
    if (prev.status === "anonymous" && prev.user === null && prev.profile === null) return prev;
    return {
      status: "anonymous",
      signedOutHere: incoming.signedOutHere ?? false,
      user: null,
      profile: null,
    };
  }
  const user = sameJson(prev.user, incoming.user) ? (prev.user as User) : incoming.user;
  let profile: UserProfile | null;
  if (incoming.profile === undefined) {
    profile = prev.profile && prev.profile.id === user.id ? prev.profile : null;
  } else {
    profile = sameJson(prev.profile, incoming.profile) ? prev.profile : incoming.profile;
  }
  if (prev.status === "authenticated" && prev.user === user && prev.profile === profile) {
    return prev;
  }
  return { status: "authenticated", signedOutHere: false, user, profile };
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<AuthSnapshot>(INITIAL_SNAPSHOT);
  const [initialCheckDone, setInitialCheckDone] = useState(false);

  const lastRefreshStartedAt = useRef(0);
  // True when the last /api/auth/me attempt ended without an answer
  // (network error, 429, 5xx, unreadable body). Lets "online" retry at once.
  const lastRefreshFailed = useRef(false);
  const inFlight = useRef<Promise<void> | null>(null);
  // Bumped by sign-in / sign-up / sign-out so an older in-flight
  // /api/auth/me answer cannot overwrite the new state.
  const generation = useRef(0);

  const apply = useCallback((incoming: IncomingAuth) => {
    setSnapshot((prev) => nextSnapshot(prev, incoming));
  }, []);

  const invalidatePending = useCallback(() => {
    generation.current += 1;
    inFlight.current = null;
  }, []);

  // Always issues a new request. Use refreshSession() to share an in-flight one.
  const startRefresh = useCallback((): Promise<void> => {
    const gen = generation.current;
    lastRefreshStartedAt.current = Date.now();
    const request = (async () => {
      let res: Response;
      try {
        res = await fetch("/api/auth/me", {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
      } catch {
        lastRefreshFailed.current = true;
        return; // Network error says nothing about the session: keep state.
      }
      if (gen !== generation.current) return;
      if (res.status === 401 || res.status === 403) {
        lastRefreshFailed.current = false;
        apply({ user: null, profile: null });
        return;
      }
      if (!res.ok) {
        lastRefreshFailed.current = true;
        return; // 429, 5xx, 503 "unavailable": transient, keep state.
      }
      let body: MeResponse;
      try {
        body = (await res.json()) as MeResponse;
      } catch {
        lastRefreshFailed.current = true;
        return;
      }
      if (gen !== generation.current) return;
      lastRefreshFailed.current = false;
      apply({
        user: body.user ?? null,
        profile: body.profileError ? undefined : (body.profile ?? null),
      });
    })();
    inFlight.current = request;
    void request.finally(() => {
      if (inFlight.current === request) inFlight.current = null;
    });
    return request;
  }, [apply]);

  const refreshSession = useCallback(
    (): Promise<void> => inFlight.current ?? startRefresh(),
    [startRefresh]
  );

  useEffect(() => {
    let cancelled = false;
    void refreshSession().finally(() => {
      if (!cancelled) setInitialCheckDone(true);
    });

    // Focus catches "my session expired while the tab was in the background"
    // and "I signed out in another tab". Debounced: /api/* shares a 60/min
    // per-IP bucket (app/lib/rateLimit.ts), and a focus burst must not use it up.
    const isOffline = () => typeof navigator !== "undefined" && navigator.onLine === false;
    const onFocus = () => {
      if (document.visibilityState !== "visible") return;
      // Offline: the request would fail and use up the 30 s window. "online" retries.
      if (isOffline()) return;
      if (Date.now() - lastRefreshStartedAt.current < FOCUS_REFRESH_MIN_INTERVAL_MS) return;
      void refreshSession();
    };
    // Connection back (typical on a phone after the radio reconnects): retry at
    // once if the last check failed, otherwise the normal 30 s limit applies.
    const onOnline = () => {
      if (document.visibilityState !== "visible") return;
      const elapsed = Date.now() - lastRefreshStartedAt.current;
      const minInterval = lastRefreshFailed.current
        ? ONLINE_RETRY_MIN_INTERVAL_MS
        : FOCUS_REFRESH_MIN_INTERVAL_MS;
      if (elapsed < minInterval) return;
      void refreshSession();
    };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);

    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
    };
  }, [refreshSession]);

  const signUp = useCallback(
    async (email: string, password: string, username: string, captchaToken?: string) => {
      try {
        const res = await fetch("/api/auth/sign-up", {
          method: "POST",
          headers: FETCH_HEADERS,
          credentials: "same-origin",
          body: JSON.stringify({ email, password, username, captchaToken }),
        });
        if (!res.ok) {
          const message = await readErrorMessage(res, "Sign-up failed");
          return { error: asAuthError(message) };
        }
        // With email confirmation on, sign-up returns a user but no session,
        // so ask the server instead of trusting the response body.
        invalidatePending();
        void startRefresh();
        return { error: null };
      } catch {
        return { error: asAuthError("Network error") };
      }
    },
    [invalidatePending, startRefresh]
  );

  const signIn = useCallback(
    async (email: string, password: string, captchaToken?: string) => {
      try {
        const res = await fetch("/api/auth/sign-in", {
          method: "POST",
          headers: FETCH_HEADERS,
          credentials: "same-origin",
          body: JSON.stringify({ email, password, captchaToken }),
        });
        if (!res.ok) {
          const message = await readErrorMessage(res, "Sign-in failed");
          return { error: asAuthError(message) };
        }
        const { user: signedInUser } = (await res.json()) as { user: User | null };
        invalidatePending();
        apply({ user: signedInUser ?? null, profile: undefined });
        void startRefresh(); // loads the profile; the caller does not wait for it
        return { error: null };
      } catch {
        return { error: asAuthError("Network error") };
      }
    },
    [apply, invalidatePending, startRefresh]
  );

  const signOut = useCallback(async () => {
    invalidatePending();
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: FETCH_HEADERS,
        credentials: "same-origin",
      });
    } catch {
      /* Clear locally anyway; the next refresh reports the server's view. */
    } finally {
      // Again: a focus refresh that started while the POST was in flight may
      // still report the old session; drop it.
      invalidatePending();
      apply({ user: null, profile: null, signedOutHere: true });
    }
  }, [apply, invalidatePending]);

  // WP02's body (steps 9 and 11), unchanged: the server route forwards the
  // captcha token and a fixed redirectTo, and stores the PKCE verifier in an
  // HttpOnly cookie (F019, F079). Only the useCallback wrapper is new.
  const resetPassword = useCallback(async (email: string, captchaToken?: string) => {
    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: FETCH_HEADERS,
        credentials: "same-origin",
        body: JSON.stringify({ email, captchaToken }),
      });
      if (!res.ok) {
        const message = await readErrorMessage(res, "Could not send the reset email");
        return { error: asAuthError(message) };
      }
      return { error: null };
    } catch {
      return { error: asAuthError("Network error") };
    }
  }, []);

  // WP02's body (step 11), unchanged: the account page sends the current
  // password (F078); the reset-password page (recovery session) does not.
  const updatePassword = useCallback(async (newPassword: string, currentPassword?: string) => {
    try {
      const res = await fetch("/api/auth/update-password", {
        method: "POST",
        headers: FETCH_HEADERS,
        credentials: "same-origin",
        body: JSON.stringify({ password: newPassword, currentPassword }),
      });
      if (!res.ok) {
        const message = await readErrorMessage(res, "Failed to update password");
        return { error: asAuthError(message) };
      }
      return { error: null };
    } catch {
      return { error: asAuthError("Network error") };
    }
  }, []);

  const updateUsername = useCallback(
    async (username: string): Promise<{ error: string | null }> => {
      let res: Response;
      try {
        res = await fetch("/api/profile", {
          method: "PATCH",
          headers: FETCH_HEADERS,
          credentials: "same-origin",
          body: JSON.stringify({ username }),
        });
      } catch {
        return { error: NETWORK_ERROR };
      }
      if (res.status === 401) {
        invalidatePending();
        apply({ user: null, profile: null });
        return { error: "Your session has expired. Please sign in again." };
      }
      if (res.status === 429) return { error: RATE_LIMITED };
      if (!res.ok) return { error: await readErrorMessage(res, USERNAME_UPDATE_FAILED) };
      try {
        const body = (await res.json()) as { profile?: UserProfile | null };
        const saved = body.profile;
        if (saved) {
          // A session check still in flight may have read the old name.
          invalidatePending();
          setSnapshot((prev) =>
            prev.user && prev.user.id === saved.id && !sameJson(prev.profile, saved)
              ? { ...prev, profile: saved }
              : prev
          );
        }
      } catch {
        /* Saved, but the body was unreadable; the next refresh brings the profile. */
      }
      return { error: null };
    },
    [apply, invalidatePending]
  );

  const value = useMemo<AuthContextType>(
    () => ({
      user: snapshot.user,
      profile: snapshot.profile,
      sessionStatus: snapshot.status,
      signedOutHere: snapshot.signedOutHere,
      loading: !initialCheckDone,
      refreshSession,
      signUp,
      signIn,
      signOut,
      resetPassword,
      updatePassword,
      updateUsername,
    }),
    [
      snapshot,
      initialCheckDone,
      refreshSession,
      signUp,
      signIn,
      signOut,
      resetPassword,
      updatePassword,
      updateUsername,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
