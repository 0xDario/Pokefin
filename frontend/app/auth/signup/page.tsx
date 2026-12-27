"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useEarlyInput } from "../../components/ui/useEarlyInput";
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
import { problemProps, type FormProblem } from "../formProblem";
import { FormCard, ResultCard, fieldClass, labelClass, linkClass, submitClass } from "../authUi";

/** The page that led here. Read when it is needed, so the form stays in the static HTML. */
const returnTo = () => safeReturnToPath(new URLSearchParams(window.location.search).get("next"));

export default function SignUpPage() {
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<FormProblem | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const { signUp, sessionStatus } = useAuth();
  const router = useRouter();
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const confirmPasswordRef = useRef<HTMLInputElement>(null);
  useEarlyInput(usernameRef, setUsername);
  useEarlyInput(emailRef, setEmail);
  useEarlyInput(passwordRef, setPassword);
  useEarlyInput(confirmPasswordRef, setConfirmPassword);

  useEffect(() => {
    if (sessionStatus === "authenticated") router.replace(returnTo());
  }, [sessionStatus, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    // Phone keyboards add a space after a word they complete.
    const name = username.trim();
    if (!USERNAME_RE.test(name)) {
      setError({ message: USERNAME_FORMAT_MESSAGE, field: "username" });
      return;
    }

    if (password !== confirmPassword) {
      setError({ message: "Passwords do not match", field: "confirmPassword" });
      return;
    }

    const problem = passwordProblem(password);
    if (problem) {
      setError({ message: problem, field: "password" });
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
      setCaptchaToken(undefined); // spent
    }
  };

  // Every sentence here is true whether or not the address already has an
  // account. We cannot say which it is: that would tell anyone who asks.
  if (success) {
    // Also for "sign up again": the links to this page do nothing on this page.
    const backToForm = () => setSuccess(false);
    return (
      <ResultCard icon="mail" title="Check your email">
        <p>
          If <strong className="text-slate-900 break-words">{email}</strong> is new to Pokéfin, a
          confirmation link is on its way. Open it on any device to activate your account.
        </p>
        <p className="text-sm">
          Wrong address?{" "}
          <button type="button" onClick={backToForm} className={linkClass}>
            Change it
          </button>
        </p>
        <p className="text-sm">
          Already have an account?{" "}
          <AuthLink href="/auth/login">Sign in</AuthLink> or{" "}
          <AuthLink href="/auth/forgot-password">reset your password</AuthLink>
          . If you signed up with this address before and never confirmed it, the account keeps its
          first username, and you choose its password after you open the link.
        </p>
        <div>
          <p className="text-sm">No email after a few minutes? Check your spam folder first.</p>
          <ResendConfirmation email={email} label="Send the link again" />
        </div>
        <p className="text-sm">
          When many people sign up at once, or our email service has trouble, an email can be
          refused. If nothing arrives within an hour,{" "}
          <button type="button" onClick={backToForm} className={linkClass}>
            sign up again
          </button>
          .
        </p>
      </ResultCard>
    );
  }

  return (
    <FormCard title="Create your account" intro="Start tracking your Pokémon sealed collection.">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="username" className={labelClass}>Username</label>
          <input
            ref={usernameRef}
            id="username"
            name="nickname"
            type="text"
            autoComplete="nickname"
            maxLength={USERNAME_MAX_LENGTH}
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            {...problemProps(error, "username", { hintId: "username-hint" })}
            required
            className={fieldClass}
            placeholder="pokefan123"
          />
          <p id="username-hint" className="text-xs text-slate-500 mt-1">{USERNAME_HINT}</p>
        </div>

        <div>
          <label htmlFor="email" className={labelClass}>Email</label>
          <input
            ref={emailRef}
            // Only after a button on the card, which went away with the focus on it.
            autoFocus={email !== ""}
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
            name="new-password"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            {...problemProps(error, "password", { hintId: "password-hint" })}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
          <p id="password-hint" className="text-xs text-slate-500 mt-1">{PASSWORD_HINT}</p>
        </div>

        <div>
          <label htmlFor="confirmPassword" className={labelClass}>Confirm Password</label>
          <input
            ref={confirmPasswordRef}
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            {...problemProps(error, "confirmPassword")}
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
