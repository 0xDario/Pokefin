"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SessionUnavailable from "../../components/SessionUnavailable";
import { useAuth } from "../../context/AuthContext";
import type { LinkFailure } from "../../lib/linkFailure";
import { PASSWORD_HINT, PASSWORD_MIN_LENGTH, passwordProblem } from "../../lib/validation";
import { FormCard, FormError, LoadingCard, ResultCard, actionClass, fieldClass, labelClass, submitClass } from "../authUi";

const LINK_FAILED: Record<LinkFailure, { title: string; text: string }> = {
  invalid: {
    title: "Link invalid or expired",
    text: "This password reset link is invalid or has expired, or was already used. Please request a new one.",
  },
  other_browser: {
    title: "This link needs the browser that asked for it",
    text: "For your security, a reset link only opens in the browser where it was requested, and each link works once. Request a new link here, then open the email on this device in this same browser.",
  },
  unavailable: {
    title: "We couldn't open your link",
    text: "Our sign-in service did not answer. Please wait a minute and request a new link.",
  },
};

function LinkFailed({ failure }: { failure: LinkFailure }) {
  const { title, text } = LINK_FAILED[failure];
  return (
    <ResultCard icon="problem" title={title}>
      <p>{text}</p>
      <Link href="/auth/forgot-password" className={actionClass}>
        Request New Link
      </Link>
    </ResultCard>
  );
}

export default function ResetPasswordForm({
  recoveryUserId,
  linkFailure,
}: {
  recoveryUserId: string | null;
  linkFailure: LinkFailure | null;
}) {
  const { user, loading: authLoading, sessionStatus, refreshSession, updatePassword } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  // Signed in the ordinary way: /account asks for the current password.
  const belongsOnAccount =
    !linkFailure && !success && user !== null && user.id !== recoveryUserId;
  useEffect(() => {
    if (belongsOnAccount) router.replace("/account");
  }, [belongsOnAccount, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    const problem = passwordProblem(password);
    if (problem) {
      setError(problem);
      return;
    }

    setLoading(true);
    const { error } = await updatePassword(password);
    setLoading(false);
    if (error?.code === "currentPasswordRequired") {
      setError("This link was opened too long ago. Please request a new one from the sign-in page.");
    } else if (error) {
      setError(error.message);
    } else {
      setSuccess(true);
    }
  };

  if (linkFailure) return <LinkFailed failure={linkFailure} />;

  if (success) {
    return (
      <ResultCard icon="ok" title="Password updated">
        <p>You are signed in. Use your new password the next time.</p>
        <Link href="/portfolio" className={actionClass}>
          Go to your portfolio
        </Link>
      </ResultCard>
    );
  }

  if (sessionStatus === "unknown") {
    return authLoading ? <LoadingCard /> : <SessionUnavailable onRetry={refreshSession} />;
  }
  if (!user) return <LinkFailed failure="invalid" />;
  if (belongsOnAccount) return <LoadingCard text="Opening your account settings…" />;

  return (
    <FormCard title="Set new password">
      {/* A link can belong to another account than the visitor expects. */}
      <p className="-mt-4 mb-6 text-center text-sm text-slate-500">
        For <strong className="text-slate-900 break-words">{user.email}</strong>
      </p>
      <FormError message={error} />

      <form onSubmit={handleSubmit} className="space-y-4">
        <input
          type="email"
          name="username"
          autoComplete="username"
          value={user.email ?? ""}
          readOnly
          hidden
        />
        <div>
          <label htmlFor="password" className={labelClass}>New Password</label>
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
          <label htmlFor="confirmPassword" className={labelClass}>Confirm New Password</label>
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

        <button type="submit" disabled={loading} className={submitClass}>
          {loading ? "Updating…" : "Update Password"}
        </button>
      </form>
    </FormCard>
  );
}
