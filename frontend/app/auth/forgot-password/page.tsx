"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useEarlyInput } from "../../components/ui/useEarlyInput";
import { useAuth } from "../../context/AuthContext";
import CaptchaCheck, { type CaptchaHandle } from "../CaptchaCheck";
import { useEmailWait } from "../useEmailWait";
import FormError from "../FormError";
import { problemProps, type FormProblem } from "../formProblem";
import { FormCard, ResultCard, fieldClass, labelClass, linkClass, submitClass } from "../authUi";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<FormProblem | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const { resetPassword } = useAuth();
  const { waiting, start: startWaiting } = useEmailWait();
  const emailRef = useRef<HTMLInputElement>(null);
  useEarlyInput(emailRef, setEmail);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await resetPassword(email, captchaToken);

    if (error) {
      setError(error);
      setLoading(false);
      captcha.current?.reset();
    } else {
      setSuccess(true);
      startWaiting();
      setLoading(false);
      setCaptchaToken(undefined); // spent
    }
  };

  if (success) {
    return (
      <ResultCard icon="mail" title="Check your email">
        <p>
          If an account exists for <strong className="text-slate-900 break-words">{email}</strong>, we
          email it a link to choose a new password. The link works once, on any device.
        </p>
        <p className="text-sm">
          We send at most one email a minute, so use the newest link you have. If you already used
          it, wait a minute and ask again.
        </p>
        <p className="text-sm">
          Nothing after a few minutes? Check your spam folder and the spelling of the address.{" "}
          <button
            type="button"
            onClick={() => setSuccess(false)}
            disabled={waiting}
            className={`${linkClass} disabled:cursor-not-allowed disabled:text-slate-500`}
          >
            {waiting ? "You can ask again in a minute" : "Ask again"}
          </button>
        </p>
        <Link href="/auth/login" className={`inline-block ${linkClass}`}>
          Return to Sign In
        </Link>
      </ResultCard>
    );
  }

  return (
    <FormCard title="Reset password" intro="Enter your email and we'll send you a reset link.">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="email" className={labelClass}>Email</label>
          <input
            ref={emailRef}
            // Only after "Ask again", which went away with the focus on it.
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

        <CaptchaCheck ref={captcha} onToken={setCaptchaToken} />

        <FormError error={error} />

        <button type="submit" disabled={loading || !captchaToken} className={submitClass}>
          {loading ? "Sending…" : "Send Reset Link"}
        </button>
      </form>

      <div className="mt-6 text-center text-sm">
        <Link href="/auth/login" className={linkClass}>
          Back to Sign In
        </Link>
      </div>
    </FormCard>
  );
}
