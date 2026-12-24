"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useAuth } from "../../context/AuthContext";
import CaptchaCheck, { type CaptchaHandle } from "../CaptchaCheck";
import { FormCard, FormError, ResultCard, fieldClass, labelClass, linkClass, submitClass } from "../authUi";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);
  const { resetPassword } = useAuth();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await resetPassword(email, captchaToken);

    if (error) {
      setError(error.message);
      setLoading(false);
      captcha.current?.reset();
    } else {
      setSuccess(true);
      setLoading(false);
      setCaptchaToken(undefined); // spent
    }
  };

  if (success) {
    return (
      <ResultCard icon="mail" title="Check your email">
        <p>
          If an account exists for <strong className="text-slate-900 break-words">{email}</strong>, a
          password reset link is on its way. Open it in this browser if you can. It works once.
        </p>
        <p className="text-sm">
          No email after a few minutes? Check your spam folder and the spelling of the address, then{" "}
          <button type="button" onClick={() => setSuccess(false)} className={linkClass}>
            ask again
          </button>
          .
        </p>
        <Link href="/auth/login" className={`inline-block ${linkClass}`}>
          Return to Sign In
        </Link>
      </ResultCard>
    );
  }

  return (
    <FormCard title="Reset password" intro="Enter your email and we'll send you a reset link.">
      <FormError message={error} />

      <form onSubmit={handleSubmit} className="space-y-4">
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

        <CaptchaCheck ref={captcha} onToken={setCaptchaToken} />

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
