"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import SessionUnavailable from "../../components/SessionUnavailable";
import { useAuth } from "../../context/AuthContext";
import type { LinkFailure } from "../../lib/linkFailure";
import { PASSWORD_HINT, PASSWORD_MIN_LENGTH, passwordProblem } from "../../lib/validation";
import FormError from "../FormError";
import { problemProps, type FormProblem } from "../formProblem";
import { FormCard, LoadingCard, ResultCard, actionClass, fieldClass, labelClass, submitClass } from "../authUi";

const LINK_FAILED: Record<LinkFailure | "spent" | "late", { title: string; text: string }> = {
  invalid: {
    title: "Link invalid or expired",
    text: "This password reset link is invalid or has expired, or was already used. Please request a new one.",
  },
  other_browser: {
    title: "This link needs the browser that asked for it",
    text: "For your security, a reset link only opens in the browser where it was requested, and each link works once. Request a new link here, then open the email on this device in this same browser.",
  },
  suspended: {
    title: "This account is suspended",
    text: "Your link is fine, but nobody can sign in to this account or change its password at the moment. If you think that is a mistake, contact us.",
  },
  spent: {
    title: "This link no longer works",
    text: "It was already used, or it was opened too long ago. If you just changed your password, the new one is saved. Otherwise, request a new link.",
  },
  late: {
    title: "Choose your password",
    text: "Your account still needs a password. For your security, you can only choose one within an hour of opening a link from our emails. Request a new link, and it leads back here.",
  },
  unavailable: {
    title: "We couldn't open your link",
    text: "Our sign-in service did not answer. Please wait a minute and request a new link.",
  },
};

/**
 * Whose reset link was used up in this document. Back restores this page with
 * the props it had before, and the form must not come back with it. Opening
 * another link loads a new document, which starts without this.
 */
let finishedFor: string | null = null;

function LinkFailed({ failure }: { failure: keyof typeof LINK_FAILED }) {
  const { title, text } = LINK_FAILED[failure];
  return (
    <ResultCard icon="problem" title={title}>
      <p>{text}</p>
      {/* Another link would lead to this page again. */}
      {failure === "suspended" ? (
        <Link href="/privacy#contact" className={actionClass}>
          Contact Us
        </Link>
      ) : (
        <Link href="/auth/forgot-password" className={actionClass}>
          Request New Link
        </Link>
      )}
    </ResultCard>
  );
}

export default function ResetPasswordForm({
  recoveryUserId,
  newAccountId = null,
  returnTo = "/",
  linkFailure,
}: {
  recoveryUserId: string | null;
  /** The account whose address was confirmed, and whose owner has yet to choose the password. */
  newAccountId?: string | null;
  /** Where that visitor was before signing up. */
  returnTo?: string;
  linkFailure: LinkFailure | null;
}) {
  const { user, profile, loading: authLoading, sessionStatus, refreshSession, updatePassword } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState<FormProblem | null>(null);
  const [outcome, setOutcome] = useState<"saved" | "spent" | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const isNew = user !== null && user.id === newAccountId;
  // Signed in the ordinary way: /account asks for the current password.
  const belongsOnAccount =
    !linkFailure &&
    !outcome &&
    user !== null &&
    ((user.id !== recoveryUserId && !isNew) || user.id === finishedFor);
  useEffect(() => {
    if (belongsOnAccount) router.replace("/account");
  }, [belongsOnAccount, router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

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
    const { error } = await updatePassword(password);
    setLoading(false);
    if (error && error.code !== "currentPasswordRequired") {
      setError(error);
      return;
    }
    finishedFor = recoveryUserId;
    setOutcome(error ? "spent" : "saved");
  };

  if (linkFailure) return <LinkFailed failure={linkFailure} />;

  if (outcome === "spent") return <LinkFailed failure="spent" />;

  if (outcome === "saved") {
    const isBack = isNew && returnTo !== "/";
    return (
      <ResultCard icon="ok" title="Password updated">
        <p>{`${user ? "You are signed in. " : ""}Use your new password the next time you sign in.`}</p>
        <Link href={isBack ? returnTo : "/portfolio"} className={actionClass}>
          {isBack ? "Go back to where you were" : "Go to your portfolio"}
        </Link>
      </ResultCard>
    );
  }

  if (sessionStatus === "unknown") {
    return authLoading ? <LoadingCard /> : <SessionUnavailable onRetry={refreshSession} />;
  }
  if (!user) return <LinkFailed failure="invalid" />;
  if (belongsOnAccount) return <LoadingCard text="Opening your account settings…" />;

  if (isNew && user.id !== recoveryUserId) return <LinkFailed failure="late" />;

  return (
    <FormCard title={isNew ? "Choose your password" : "Set new password"}>
      {/* A link can belong to another account than the visitor expects. */}
      <p className="-mt-4 mb-6 text-center text-sm text-slate-500">
        For <strong className="text-slate-900 break-words">{user.email}</strong>
      </p>
      {isNew && (
        <div className="mb-6 space-y-3 text-sm text-slate-600">
          <p>
            Your email address is confirmed. Choose the password for this account now. We ask because
            someone signed up with this address, or asked for its link, more than once. That may not
            always have been you, so any earlier password stops working.
          </p>
          {profile && (
            <p className="break-words">
              {profile.username
                ? `The username is ${profile.username}. You can change it in Account Settings afterwards.`
                : "This account has no username yet. You can choose one in Account Settings afterwards."}
            </p>
          )}
        </div>
      )}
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
            {...problemProps(error, "password", { hintId: "password-hint" })}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
          <p id="password-hint" className="text-xs text-slate-500 mt-1">{PASSWORD_HINT}</p>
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
            {...problemProps(error, "confirmPassword")}
            required
            className={fieldClass}
            placeholder="••••••••"
          />
        </div>

        <FormError error={error} />

        <button type="submit" disabled={loading} className={submitClass}>
          {loading ? "Updating…" : "Update Password"}
        </button>
      </form>
    </FormCard>
  );
}
