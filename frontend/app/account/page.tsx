"use client";

import { useRef, useState } from "react";
import type { User } from "@supabase/supabase-js";
import Link from "next/link";
import CaptchaCheck, { type CaptchaHandle } from "../auth/CaptchaCheck";
import FormError from "../auth/FormError";
import { problemProps, type FormProblem } from "../auth/formProblem";
import { useAuth } from "../context/AuthContext";
import { useSessionGate } from "../context/useSessionGate";
import SessionUnavailable from "../components/SessionUnavailable";
import ConfirmDialog from "../components/ui/ConfirmDialog";
import { useFocusAfterBusy } from "../components/ui/useFocusAfterBusy";
import { AUTH_MESSAGES } from "../lib/authErrors";
import { ACCOUNT_REQUEST_LIMIT_MS, SESSION_CHECK_LIMIT_MS } from "../lib/authLimits";
import { logCaughtError } from "../lib/logger";
import { withTimeLimit } from "../lib/requests";
import { apiFailureMessage, NETWORK_ERROR_MESSAGE } from "../lib/userMessages";
import {
  PASSWORD_HINT,
  PASSWORD_MIN_LENGTH,
  USERNAME_FORMAT_MESSAGE,
  USERNAME_HINT,
  USERNAME_MAX_LENGTH,
  USERNAME_RE,
  passwordProblem,
} from "../lib/validation";

const EXPORT_FAILED_MESSAGE = "We couldn't prepare your data export. Please try again.";
const DELETE_FAILED_MESSAGE = "We couldn't delete your account. Please try again.";
const DELETE_UNCONFIRMED_MESSAGE =
  "We couldn't confirm that your account was deleted. Try to sign in: if your account still exists, delete it again.";

/** After a deletion without a clear answer. Only asks, and only believes proof. */
async function isDeleted(headers: Record<string, string>): Promise<boolean> {
  try {
    return await withTimeLimit(SESSION_CHECK_LIMIT_MS, async (signal) => {
      const res = await fetch("/api/account/deletion", { headers, cache: "no-store", signal });
      return res.ok && (await res.json()).deleted === true;
    });
  } catch {
    return false;
  }
}

/** For a message that replaces what had the focus. Stable, so it acts only when the message appears. */
const takeFocus = (message: HTMLElement | null) => message?.focus();

const PASSWORD_ERROR_ID = "password-error";

export default function AccountPage() {
  const { user, loading, sessionStatus, refreshSession } = useAuth();
  useSessionGate("/account");

  if (sessionStatus === "unknown") {
    if (loading) {
      return (
        <main className="min-h-screen flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--pf-pokeball)]"></div>
        </main>
      );
    }
    return <SessionUnavailable onRetry={refreshSession} />;
  }

  if (sessionStatus === "anonymous" || !user) {
    return (
      <main className="min-h-screen flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-600">
          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--pf-pokeball)]"></div>
          <span>Redirecting…</span>
        </div>
      </main>
    );
  }

  // Keyed by account: nothing typed for one may be saved to another that
  // signed in elsewhere in the browser.
  return <AccountSettings key={user.id} user={user} />;
}

function AccountSettings({ user }: { user: User }) {
  const {
    profile,
    profileUnavailable,
    refreshSession,
    accountChanged,
    sessionEnded,
    updatePassword,
    updateUsername,
    accountHeaders,
    accountDeleted,
  } = useAuth();

  // Username update
  // null = untouched: show the saved username (updates when the profile loads).
  // A string = the user's edit, which a background session refresh never overwrites.
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const username = usernameDraft ?? profile?.username ?? "";
  const [profileRetrying, setProfileRetrying] = useState(false);
  const [usernameLoading, setUsernameLoading] = useState(false);
  const [usernameNews, setUsernameNews] = useState<string | null>(null);
  const [usernameError, setUsernameError] = useState<FormProblem | null>(null);

  // Password update
  const [newPassword, setNewPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [passwordError, setPasswordError] = useState<FormProblem | null>(null);
  // The check in front of the password form loads when someone starts to use it.
  const [passwordFormUsed, setPasswordFormUsed] = useState(false);
  const [captchaToken, setCaptchaToken] = useState<string>();
  const captcha = useRef<CaptchaHandle>(null);

  // Account deletion
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // An answer to a deletion got lost, so the account may or may not be gone.
  const deleteAnswerLost = useRef(false);

  // Data export (GDPR Art. 15 / 20)
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<FormProblem | null>(null);

  // Not the password button: it stays off until the next security check has passed.
  useFocusAfterBusy(profileRetrying);
  useFocusAfterBusy(usernameLoading);
  useFocusAfterBusy(exportLoading);

  const handleProfileRetry = async () => {
    setProfileRetrying(true);
    await refreshSession();
    setProfileRetrying(false);
  };

  const handleUsernameUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameError(null);
    setUsernameNews(null);

    const candidate = username.trim();
    if (!USERNAME_RE.test(candidate)) {
      setUsernameError({ message: USERNAME_FORMAT_MESSAGE, field: "username" });
      return;
    }
    if (candidate === profile?.username) {
      setUsernameDraft(null);
      setUsernameNews("This is already your username.");
      return;
    }

    setUsernameLoading(true);
    const { error, refused } = await updateUsername(candidate);
    setUsernameLoading(false);

    if (error) {
      setUsernameError({ message: error, field: refused ? "username" : undefined });
      return;
    }
    // Keep anything typed while the save was running.
    setUsernameDraft((draft) => (draft?.trim() === candidate ? null : draft));
    setUsernameNews("Username updated.");
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(false);

    if (newPassword !== confirmPassword) {
      setPasswordError({ message: "Passwords do not match", field: "confirmPassword" });
      return;
    }

    const problem = passwordProblem(newPassword);
    if (problem) {
      setPasswordError({ message: problem, field: "password" });
      return;
    }

    if (!currentPassword) {
      setPasswordError({
        message: AUTH_MESSAGES.currentPasswordRequired,
        field: "currentPassword",
      });
      return;
    }

    setPasswordLoading(true);

    const { error } = await updatePassword(newPassword, currentPassword, captchaToken);
    captcha.current?.reset();

    if (error) {
      setPasswordError(error);
    } else {
      setPasswordSuccess(true);
      setNewPassword("");
      setCurrentPassword("");
      setConfirmPassword("");
    }

    setPasswordLoading(false);
  };

  // Server bodies are "Forbidden", "Unauthorized" and so on: map by status.
  const refusalMessage = (status: number, fallback: string) => {
    if (status === 409) {
      accountChanged();
      return AUTH_MESSAGES.accountChanged;
    }
    if (status === 401) sessionEnded();
    return apiFailureMessage(status, fallback);
  };

  const handleExportData = async () => {
    setExportError(null);
    setExportLoading(true);
    try {
      const [response, blob] = await withTimeLimit(ACCOUNT_REQUEST_LIMIT_MS, async (signal) => {
        const response = await fetch("/api/account/export", {
          method: "POST",
          headers: { "x-pokefin-request": "1", ...accountHeaders() },
          signal,
        });
        return [response, response.ok ? await response.blob() : null] as const;
      });
      if (!blob) {
        setExportError({ message: refusalMessage(response.status, EXPORT_FAILED_MESSAGE) });
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pokefin-data-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Safari reads the address after the click has returned.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      logCaughtError("account_export_failed", err);
      setExportError({ message: NETWORK_ERROR_MESSAGE });
    } finally {
      setExportLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteLoading(true);
    setDeleteError(null);
    // The account this dialog was opened for, whatever another tab does now.
    const headers = { "x-pokefin-request": "1", ...accountHeaders() };
    let response: Response;
    try {
      response = await withTimeLimit(ACCOUNT_REQUEST_LIMIT_MS, (signal) =>
        fetch("/api/account/delete", { method: "DELETE", headers, signal })
      );
    } catch (err) {
      logCaughtError("account_delete_failed", err);
      if (await isDeleted(headers)) {
        accountDeleted();
        return;
      }
      deleteAnswerLost.current = true;
      setDeleteError(NETWORK_ERROR_MESSAGE);
      setDeleteLoading(false);
      return;
    }
    if (!response.ok) {
      // Between our server and the database an answer can get lost as well.
      if (response.status >= 500) {
        if (await isDeleted(headers)) {
          accountDeleted();
          return;
        }
        deleteAnswerLost.current = true;
      }
      // No session proves nothing: it may have ended before the deletion ran.
      const unconfirmed = response.status === 401 && deleteAnswerLost.current;
      setDeleteError(
        unconfirmed ? DELETE_UNCONFIRMED_MESSAGE : refusalMessage(response.status, DELETE_FAILED_MESSAGE)
      );
      setDeleteLoading(false);
      return;
    }
    accountDeleted(); // says so, and useSessionGate leads to the home page
  };

  return (
    <main className="min-h-screen p-4 md:p-8">
      <div className="max-w-2xl mx-auto">
        <div className="mb-6 md:mb-8">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
            Pokéfin
          </p>
          <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
            Account Settings
          </h1>
        </div>

        {/* Profile Section */}
        <div className="bg-white rounded-xl ring-1 ring-slate-200 shadow-sm p-6 mb-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 mb-4">
            Profile
          </h2>

          <div className="mb-4">
            <p className="text-sm text-slate-500">Email</p>
            <p className="break-words text-slate-900">{user.email}</p>
          </div>

          {profileUnavailable ? (
            // An empty field would say that there is no username.
            <div role="alert" className="text-sm text-slate-700">
              <p>We couldn&apos;t load your username. The rest of this page works.</p>
              <button
                type="button"
                onClick={handleProfileRetry}
                disabled={profileRetrying}
                className="mt-2 font-semibold underline disabled:opacity-50"
              >
                {profileRetrying ? "Loading…" : "Try again"}
              </button>
            </div>
          ) : (
            <form onSubmit={handleUsernameUpdate} className="space-y-4">
              {profile && !profile.username && (
                <p className="text-sm text-slate-700">
                  You have no username yet. If you chose one when you signed up, somebody else has it
                  now.
                </p>
              )}
              <div>
                <label
                  htmlFor="username"
                  className="block text-sm font-medium mb-1"
                >
                  Username
                </label>
                <input
                  id="username"
                  name="nickname"
                  type="text"
                  autoComplete="nickname"
                  maxLength={USERNAME_MAX_LENGTH}
                  value={username}
                  onChange={(e) => {
                    setUsernameDraft(e.target.value);
                    setUsernameNews(null);
                  }}
                  {...problemProps(usernameError, "username", { errorId: "username-error", hintId: "username-hint" })}
                  className="w-full px-4 py-2 border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                />
                <p id="username-hint" className="text-xs text-slate-500 mt-1">
                  {USERNAME_HINT}
                </p>
              </div>

              <FormError id="username-error" error={usernameError} />

              {usernameNews && (
                <div role="status" className="text-emerald-700 text-sm">
                  {usernameNews}
                </div>
              )}

              <button
                type="submit"
                disabled={usernameLoading}
                className="bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
              >
                {usernameLoading ? "Saving…" : "Update Username"}
              </button>
            </form>
          )}
        </div>

        {/* Password Section */}
        <div className="bg-white rounded-xl ring-1 ring-slate-200 shadow-sm p-6 mb-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 mb-4">
            Change Password
          </h2>

          <form
            onSubmit={handlePasswordUpdate}
            onFocus={() => setPasswordFormUsed(true)}
            className="space-y-4"
          >
            <input
              type="email"
              name="username"
              autoComplete="username"
              value={user.email ?? ""}
              readOnly
              hidden
            />

            <div>
              <label
                htmlFor="currentPassword"
                className="block text-sm font-medium mb-1"
              >
                Current Password
              </label>
              <input
                id="currentPassword"
                name="current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                {...problemProps(passwordError, "currentPassword", { errorId: PASSWORD_ERROR_ID })}
                required
                className="w-full px-4 py-2 border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
              <p className="text-xs text-slate-500 mt-1">
                Forgot it?{" "}
                <Link
                  href="/auth/forgot-password"
                  className="font-semibold text-[var(--pf-pokeblue)] hover:text-[var(--pf-pokeblue-strong)]"
                >
                  Get a reset link by email
                </Link>
              </p>
            </div>

            <div>
              <label
                htmlFor="newPassword"
                className="block text-sm font-medium mb-1"
              >
                New Password
              </label>
              <input
                id="newPassword"
                type="password"
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                {...problemProps(passwordError, "password", { errorId: PASSWORD_ERROR_ID, hintId: "password-hint" })}
                required
                className="w-full px-4 py-2 border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
              <p id="password-hint" className="text-xs text-slate-500 mt-1">{PASSWORD_HINT}</p>
            </div>

            <div>
              <label
                htmlFor="confirmPassword"
                className="block text-sm font-medium mb-1"
              >
                Confirm New Password
              </label>
              <input
                id="confirmPassword"
                type="password"
                autoComplete="new-password"
                minLength={PASSWORD_MIN_LENGTH}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                {...problemProps(passwordError, "confirmPassword", { errorId: PASSWORD_ERROR_ID })}
                required
                className="w-full px-4 py-2 border border-slate-300 aria-invalid:border-rose-500 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
            </div>

            {passwordFormUsed && <CaptchaCheck ref={captcha} onToken={setCaptchaToken} />}

            <FormError id={PASSWORD_ERROR_ID} error={passwordError} />

            {passwordSuccess && (
              <div
                ref={takeFocus}
                role="status"
                tabIndex={-1}
                className="scroll-my-20 text-emerald-700 text-sm focus:outline-hidden"
              >
                Password updated. Your other devices have been signed out.
              </div>
            )}

            <button
              type="submit"
              disabled={passwordLoading || !captchaToken}
              className="bg-[var(--pf-pokeball)] hover:bg-[var(--pf-pokeball-strong)] text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
            >
              {passwordLoading ? "Updating…" : "Update Password"}
            </button>
          </form>
        </div>

        {/* Your data (GDPR Art. 15 / 20) */}
        <div className="bg-white rounded-xl shadow-sm ring-1 ring-slate-200 p-6 mb-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 mb-4">
            Your data
          </h2>
          <p className="text-sm text-slate-600 mb-4">
            Download everything we hold about you as a JSON file: your profile, portfolio, box
            recipes, account events, sign-in log and open sessions.
          </p>
          <FormError id="export-error" error={exportError} />
          <button
            onClick={handleExportData}
            disabled={exportLoading}
            className="bg-slate-700 hover:bg-slate-800 text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
          >
            {exportLoading ? "Preparing…" : "Export my data"}
          </button>
        </div>

        {/* Danger Zone */}
        <div className="bg-white rounded-xl shadow-sm ring-1 ring-rose-200 p-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-rose-600 mb-4">
            Danger Zone
          </h2>
          <p className="text-sm text-slate-600 mb-4">
            Permanently delete your account and all associated data. This action
            cannot be undone.
          </p>
          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setDeleteDialogOpen(true);
            }}
            className="bg-rose-600 hover:bg-rose-700 text-white font-medium py-2 px-4 rounded-lg transition-colors disabled:opacity-50"
          >
            Delete Account
          </button>
        </div>

        {deleteDialogOpen && (
          <ConfirmDialog
            title="Delete your account?"
            confirmLabel="Delete account"
            busyLabel="Deleting…"
            tone="danger"
            confirmText="DELETE"
            busy={deleteLoading}
            error={deleteError}
            onConfirm={handleDeleteAccount}
            onDismiss={() => {
              setDeleteDialogOpen(false);
              setDeleteError(null);
            }}
          >
            <p>
              This permanently deletes your profile, portfolio, holdings and saved
              box recipes. It cannot be undone.
            </p>
            <p>If you want a copy of your data, use &quot;Export my data&quot; first.</p>
          </ConfirmDialog>
        )}
      </div>
    </main>
  );
}
