"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useAuth } from "../../context/AuthContext";
import { readLinkFailure, type LinkFailure } from "../../lib/linkFailure";
import { safeReturnToPath } from "../../lib/redirects";
import CaptchaCheck, { type CaptchaHandle } from "../CaptchaCheck";
import ResendConfirmation from "../ResendConfirmation";
import { FormCard, FormError, fieldClass, labelClass, linkClass, submitClass } from "../authUi";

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
    "That link is invalid or has expired. Sign in below. If your email address still needs confirming, you will be offered a new link.",
  // Only for a link that arrived without our own parameters.
  other_browser:
    "That link was opened in a different browser from the one that asked for it. If it was to confirm your email address, that worked: sign in below. If it was to reset your password, choose \"Forgot your password?\" below to get a new link here.",
  unavailable:
    "We couldn't sign you in from that link just now. Sign in with your email and password below.",
};

/** What became of the email link that led here (see app/lib/authLinks.ts). */
function EmailLinkNotice() {
  const searchParams = useSearchParams();
  const confirmed = searchParams.get("notice") === "confirmed";
  const failure = readLinkFailure(searchParams.get("error"));
  if (!confirmed && !failure) return null;
  return (
    <div
      role="status"
      className={`border px-4 py-3 rounded-lg mb-4 text-sm ${
        confirmed
          ? "bg-emerald-50 border-emerald-200 text-emerald-800"
          : "bg-amber-50 border-amber-200 text-amber-800"
      }`}
    >
      {failure ? LINK_FAILED[failure] : "Your email address is confirmed. Sign in below."}
    </div>
  );
}

/** Nobody who is signed in needs this form, unless an email link led here. */
function SkipWhenSignedIn({ busy }: { busy: boolean }) {
  const { sessionStatus } = useAuth();
  const searchParams = useSearchParams();
  const router = useRouter();
  const target = safeReturnToPath(searchParams.get("next"));
  const cameFromLink = searchParams.has("notice") || searchParams.has("error");
  const skip = sessionStatus === "authenticated" && !busy && !cameFromLink;
  useEffect(() => {
    if (skip) router.replace(target);
  }, [skip, target, router]);
  return null;
}

export default function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [unconfirmedEmail, setUnconfirmedEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const { signIn } = useAuth();
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    // Read before the await: React clears currentTarget afterwards.
    const rawNext = new FormData(e.currentTarget).get("next");
    // Validated again here (the hidden input can be edited in devtools).
    const target = safeReturnToPath(typeof rawNext === "string" ? rawNext : null);
    setError(null);
    setUnconfirmedEmail(null);
    setLoading(true);

    const { error } = await signIn(email, password, captchaToken);

    if (error) {
      setError(error.message);
      if (error.code === "emailNotConfirmed") setUnconfirmedEmail(email);
      setLoading(false);
      captcha.current?.reset();
    } else {
      // replace, not push: Back after signing in must not return to the form.
      router.replace(target);
    }
  };

  return (
    <FormCard title="Welcome back" intro="Sign in to your Pokéfin account.">
      <Suspense fallback={null}>
        <EmailLinkNotice />
        <SkipWhenSignedIn busy={loading} />
      </Suspense>

      <FormError message={error} />
      {unconfirmedEmail && (
        <div className="mb-4 text-slate-600">
          <ResendConfirmation
            key={unconfirmedEmail}
            email={unconfirmedEmail}
            label="Send me a new confirmation link"
          />
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Suspense fallback={null}>
          <NextPathField />
        </Suspense>
        <div>
          <label htmlFor="email" className={labelClass}>Email</label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className={fieldClass}
            placeholder="you@example.com"
          />
        </div>

        <div>
          <label htmlFor="password" className={labelClass}>Password</label>
          <input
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

        <button type="submit" disabled={loading || !captchaToken} className={submitClass}>
          {loading ? "Signing in…" : "Sign In"}
        </button>
      </form>

      <div className="mt-6 text-center text-sm space-y-2">
        <Link href="/auth/forgot-password" className={linkClass}>
          Forgot your password?
        </Link>
        <p className="text-slate-500">
          Don&apos;t have an account?{" "}
          <Link href="/auth/signup" className={linkClass}>
            Sign up
          </Link>
        </p>
      </div>
    </FormCard>
  );
}
