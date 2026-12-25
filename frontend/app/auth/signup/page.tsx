"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth } from "../../context/AuthContext";
import { safeReturnToPath } from "../../lib/redirects";
import {
  PASSWORD_HINT,
  PASSWORD_MIN_LENGTH,
  USERNAME_FORMAT_MESSAGE,
  USERNAME_HINT,
  USERNAME_MAX_LENGTH,
  USERNAME_RE,
  passwordProblem,
} from "../../lib/validation";
import AuthLink from "../AuthLink";
import CaptchaCheck, { type CaptchaHandle } from "../CaptchaCheck";
import ResendConfirmation from "../ResendConfirmation";
import FormError from "../FormError";
import { FormCard, ResultCard, fieldClass, labelClass, linkClass, submitClass } from "../authUi";

/** The page that led here. Read when it is needed, so the form stays in the static HTML. */
const returnTo = () => safeReturnToPath(new URLSearchParams(window.location.search).get("next"));

export default function SignUpPage() {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<{ message: string } | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const { signUp, sessionStatus } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (sessionStatus === "authenticated") router.replace(returnTo());
  }, [sessionStatus, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Phone keyboards add a space after a word they complete.
    const name = username.trim();
    if (!USERNAME_RE.test(name)) {
      setError({ message: USERNAME_FORMAT_MESSAGE });
      return;
    }

    if (password !== confirmPassword) {
      setError({ message: "Passwords do not match" });
      return;
    }

    const problem = passwordProblem(password);
    if (problem) {
      setError({ message: problem });
      return;
    }

    setLoading(true);

    const { error } = await signUp(email, password, name, captchaToken, returnTo());

    if (error) {
      setError(error);
      setLoading(false);
      captcha.current?.reset();
    } else {
      setSuccess(true);
      setLoading(false);
    }
  };

  // Every sentence here is true whether or not the address already has an
  // account. We cannot say which it is: that would tell anyone who asks.
  if (success) {
    return (
      <ResultCard icon="mail" title="Check your email">
        <p>
          If <strong className="text-slate-900 break-words">{email}</strong> is new to Pokéfin, a
          confirmation link is on its way. Open it on any device to activate your account.
        </p>
        <p className="text-sm">
          Already have an account?{" "}
          <AuthLink href="/auth/login">Sign in</AuthLink> or{" "}
          <Link href="/auth/forgot-password" className={linkClass}>
            reset your password
          </Link>
          . If you signed up before and never confirmed, the password you chose first still counts.
        </p>
        <div>
          <p className="text-sm">No email after a few minutes? Check your spam folder first.</p>
          <ResendConfirmation email={email} label="Send the link again" />
        </div>
      </ResultCard>
    );
  }

  return (
    <FormCard title="Create your account" intro="Start tracking your Pokémon sealed collection.">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="username" className={labelClass}>Username</label>
          <input
            id="username"
            name="nickname"
            type="text"
            autoComplete="nickname"
            maxLength={USERNAME_MAX_LENGTH}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
            className={fieldClass}
            placeholder="pokefan123"
          />
          <p className="text-xs text-slate-500 mt-1">{USERNAME_HINT}</p>
        </div>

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
            name="new-password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
          <p className="text-xs text-slate-500 mt-1">{PASSWORD_HINT}</p>
        </div>

        <div>
          <label htmlFor="confirmPassword" className={labelClass}>Confirm Password</label>
          <input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
        </div>

        <CaptchaCheck ref={captcha} onToken={setCaptchaToken} />

        <FormError error={error} />

        <button type="submit" disabled={loading || !captchaToken} className={submitClass}>
          {loading ? "Creating account…" : "Create Account"}
        </button>
      </form>

      <p className="mt-6 text-center text-sm text-slate-500">
        Already have an account? <AuthLink href="/auth/login">Sign in</AuthLink>
      </p>
    </FormCard>
  );
}
