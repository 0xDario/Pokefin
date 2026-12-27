"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { UNKNOWN_RETRY_DELAYS_MS, useAuth } from "../../context/AuthContext";
import { readLinkFailure, type LinkFailure } from "../../lib/linkFailure";
import { safeReturnToPath } from "../../lib/redirects";
import { SESSION_NOTICES } from "../../lib/sessionNotice";
import { useEarlyInput } from "../../components/ui/useEarlyInput";
import AuthLink from "../AuthLink";
import CaptchaCheck, { type CaptchaHandle } from "../CaptchaCheck";
import ResendConfirmation from "../ResendConfirmation";
import FormError from "../FormError";
import { problemProps, type FormProblem } from "../formProblem";
import {
  FormCard,
  ResultCard,
  actionClass,
  fieldClass,
  labelClass,
  submitClass,
} from "../authUi";

// Each reader sits under its own <Suspense fallback={null}>: useSearchParams
// in a statically prerendered page renders only on the client, and wrapping
// just these keeps the rest of the form in the static HTML.

/** The validated post-login target, carried in the form. */
function NextPathField() {
  const searchParams = useSearchParams();
  return (
    <input
      type="hidden"
      name="next"
      value={safeReturnToPath(searchParams.get("next"))}
    />
  );
}

const LINK_FAILED: Record<LinkFailure, string> = {
  invalid:
    "That link is invalid, has expired or was already used. Sign in below. If your email address still needs confirming, you will be offered a new link.",
  // Only for a link that arrived without our own parameters.
  other_browser:
    "That link was opened in a different browser from the one that asked for it. If it was to confirm your email address, that worked: sign in below. If it was to reset your password, choose \"Forgot your password?\" below to get a new link here.",
  suspended:
    "The account of that link is suspended, so nobody can sign in to it. If you think that is a mistake, contact us: the Privacy page says how.",
  unavailable:
    "We couldn't sign you in from that link just now. Sign in with your email and password below.",
};

/** The same for a visitor who is signed in, and needs no form. */
const LINK_FAILED_SIGNED_IN: Record<LinkFailure, string> = {
  invalid: "That link has expired or was already used. You don't need it: you are signed in.",
  other_browser: "That link was already used. You don't need it: you are signed in.",
  suspended: "The account of that link is suspended. You are signed in to another one.",
  unavailable: "We couldn't open that link just now. You are still signed in.",
};

/** Why the visitor is here: an email link (see app/lib/authLinks.ts), or a session that ended. */
function ArrivalNotice() {
  const { sessionNotice } = useAuth();
  const searchParams = useSearchParams();
  const notice = searchParams.get("notice");
  const confirmed = notice === "confirmed";
  const ended = sessionNotice ?? (notice === "session_ended" ? notice : null);
  const failure = readLinkFailure(searchParams.get("error"));
  const text = failure
    ? LINK_FAILED[failure]
    : confirmed
      ? // The password can be somebody else's, and here is no session to replace it (lib/authPassword.ts).
        "Your email address is confirmed. Sign in below. If your password is refused, choose \"Forgot your password?\" to set a new one."
      : ended && SESSION_NOTICES[ended];
  if (!text) return null;
  return (
    <div
      role="status"
      className={`border px-4 py-3 rounded-lg mb-4 text-sm ${
        confirmed
          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
          : "bg-amber-50 border-amber-200 text-amber-800"
      }`}
    >
      {text}
    </div>
  );
}

type LinkOutcome = { text: string; target: string };

/** Nobody who is signed in needs this form. If an email link led here, say what became of it first. */
function SkipWhenSignedIn({
  busy,
  onLinkOutcome,
}: {
  busy: boolean;
  onLinkOutcome: (outcome: LinkOutcome) => void;
}) {
  const { sessionStatus, refreshSession } = useAuth();
  const searchParams = useSearchParams();
  const router = useRouter();
  // A page that needs a session may have sent the visitor here because the
  // session has ended, which this tab has yet to notice: ask before going back,
  // and keep asking until there is an answer.
  const [isUnsure, setIsUnsure] = useState(sessionStatus === "authenticated");
  useEffect(() => {
    if (!isUnsure) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let isGone = false;
    const ask = async (attempt: number) => {
      const answered = await refreshSession();
      if (isGone) return;
      if (answered) setIsUnsure(false);
      else timer = setTimeout(ask, UNKNOWN_RETRY_DELAYS_MS.at(attempt) ?? UNKNOWN_RETRY_DELAYS_MS.at(-1), attempt + 1);
    };
    void ask(0);
    return () => {
      isGone = true;
      clearTimeout(timer);
    };
  }, [isUnsure, refreshSession]);
  const target = safeReturnToPath(searchParams.get("next"));
  const failure = readLinkFailure(searchParams.get("error"));
  const confirmed = searchParams.get("notice") === "confirmed";
  const text = failure
    ? LINK_FAILED_SIGNED_IN[failure]
    : confirmed
      ? "Your email address is confirmed, and you are signed in."
      : null;
  const skip = sessionStatus === "authenticated" && !busy && !isUnsure;
  useEffect(() => {
    if (!skip) return;
    if (text) onLinkOutcome({ text, target });
    else router.replace(target);
  }, [skip, text, target, router, onLinkOutcome]);
  return null;
}

export default function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<FormProblem | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const [linkOutcome, setLinkOutcome] = useState<LinkOutcome | null>(null);
  const { signIn, sessionStatus, user, profile } = useAuth();
  const router = useRouter();
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  // After a sign-in that worked, this form is left. It is still there, or there
  // again, when the browser did not keep the session: AuthContext says why.
  const isRefused = accepted && sessionStatus === "anonymous";
  const loading = submitting || (accepted && !isRefused);
  useEffect(() => {
    if (isRefused) captcha.current?.reset();
  }, [isRefused]);
  useEarlyInput(emailRef, setEmail);
  useEarlyInput(passwordRef, setPassword);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Read before the await: React clears currentTarget afterwards.
    const rawNext = new FormData(e.currentTarget).get("next");
    // Validated again here (the hidden input can be edited in devtools).
    const target = safeReturnToPath(typeof rawNext === "string" ? rawNext : null);
    setError(null);
    setUnconfirmedEmail(null);
    setSubmitting(true);
    setAccepted(false);

    const { error } = await signIn(email, password, captchaToken);
    setSubmitting(false);
    if (error) {
      setError(error);
      if (error.code === "emailNotConfirmed") setUnconfirmedEmail(email);
      captcha.current?.reset();
    } else {
      setAccepted(true);
      // replace, not push: Back after signing in must not return to the form.
      router.replace(target);
    }
  };

  if (linkOutcome && sessionStatus === "authenticated" && !loading) {
    return (
      <ResultCard icon="ok" title="You are signed in">
        <p>
          {linkOutcome.text} This account is{" "}
          <strong className="text-slate-900 break-words">{profile?.username ?? user?.email}</strong>.
        </p>
        <Link href={linkOutcome.target} className={actionClass}>
          Continue
        </Link>
      </ResultCard>
    );
  }

  return (
    <FormCard title="Welcome back" intro="Sign in to your Pokéfin account.">
      <Suspense fallback={null}>
        <ArrivalNotice />
        <SkipWhenSignedIn busy={loading} onLinkOutcome={setLinkOutcome} />
      </Suspense>

      <form onSubmit={handleSubmit} className="space-y-4">
        <Suspense fallback={null}>
          <NextPathField />
        </Suspense>
        <div>
          <label htmlFor="email" className={labelClass}>Email</label>
          <input
            ref={emailRef}
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            {...problemProps(error, "email")}
            required
            className={fieldClass}
            placeholder="you@example.com"
          />
        </div>

        <div>
          <label htmlFor="password" className={labelClass}>Password</label>
          <input
            ref={passwordRef}
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
        </div>

        <CaptchaCheck ref={captcha} onToken={setCaptchaToken} />

        <FormError error={error} />
        {unconfirmedEmail && (
          <div className="text-slate-600">
            <ResendConfirmation
              key={unconfirmedEmail}
              email={unconfirmedEmail}
              label="Send me a new confirmation link"
            />
          </div>
        )}

        <button type="submit" disabled={loading || !captchaToken} className={submitClass}>
          {loading ? "Signing in…" : "Sign In"}
        </button>
      </form>

      <div className="mt-6 text-center text-sm space-y-2">
        <AuthLink href="/auth/forgot-password">Forgot your password?</AuthLink>
        <p className="text-slate-500">
          Don&apos;t have an account? <AuthLink href="/auth/signup">Sign up</AuthLink>
        </p>
      </div>
    </FormCard>
  );
}
