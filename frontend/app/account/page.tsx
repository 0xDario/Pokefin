"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "../context/AuthContext";
import { useSessionGate } from "../context/useSessionGate";
import SessionUnavailable from "../components/SessionUnavailable";
import ConfirmDialog from "../components/ui/ConfirmDialog";
import { AUTH_MESSAGES } from "../lib/authErrors";
import { logCaughtError } from "../lib/logger";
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

export default function AccountPage() {
  const {
    user,
    profile,
    loading,
    sessionStatus,
    refreshSession,
    updatePassword,
    updateUsername,
    signOut,
  } = useAuth();
  const router = useRouter();

  // Username update
  // null = untouched: show the saved username (updates when the profile loads).
  // A string = the user's edit, which a background session refresh never overwrites.
  const [usernameDraft, setUsernameDraft] = useState<string | null>(null);
  const username = usernameDraft ?? profile?.username ?? "";
  const [usernameLoading, setUsernameLoading] = useState(false);
  const [usernameSuccess, setUsernameSuccess] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);

  // Password update
  const [newPassword, setNewPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [passwordSuccess, setPasswordSuccess] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  // Account deletion
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Data export (GDPR Art. 15 / 20)
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  useSessionGate("/account");

  const handleUsernameUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameError(null);
    setUsernameSuccess(false);

    const candidate = username.trim();
    if (!USERNAME_RE.test(candidate)) {
      setUsernameError(USERNAME_FORMAT_MESSAGE);
      return;
    }
    if (candidate === profile?.username) {
      setUsernameDraft(null);
      return;
    }

    setUsernameLoading(true);
    const { error } = await updateUsername(candidate);
    setUsernameLoading(false);

    if (error) {
      setUsernameError(error);
      return;
    }
    // Keep anything typed while the save was running.
    setUsernameDraft((draft) => (draft?.trim() === candidate ? null : draft));
    setUsernameSuccess(true);
    setTimeout(() => setUsernameSuccess(false), 3000);
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(false);

    if (newPassword !== confirmPassword) {
      setPasswordError("Passwords do not match");
      return;
    }

    const problem = passwordProblem(newPassword);
    if (problem) {
      setPasswordError(problem);
      return;
    }

    if (!currentPassword) {
      setPasswordError(AUTH_MESSAGES.currentPasswordRequired);
      return;
    }

    setPasswordLoading(true);

    const { error } = await updatePassword(newPassword, currentPassword);

    if (error) {
      setPasswordError(error.message);
    } else {
      setPasswordSuccess(true);
      setNewPassword("");
      setCurrentPassword("");
      setConfirmPassword("");
      setTimeout(() => setPasswordSuccess(false), 3000);
    }

    setPasswordLoading(false);
  };

  const handleExportData = async () => {
    setExportError(null);
    setExportLoading(true);
    try {
      const response = await fetch("/api/account/export", {
        method: "POST",
        headers: { "x-pokefin-request": "1" },
      });
      if (!response.ok) {
        // Server bodies are "Forbidden"/"Unauthorized"/...: map by status instead.
        setExportError(apiFailureMessage(response.status, EXPORT_FAILED_MESSAGE));
        return;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pokefin-data-${Date.now()}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      logCaughtError("account_export_failed", err);
      setExportError(NETWORK_ERROR_MESSAGE);
    } finally {
      setExportLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteLoading(true);
    setDeleteError(null);
    let response: Response;
    try {
      response = await fetch("/api/account/delete", {
        method: "DELETE",
        headers: { "x-pokefin-request": "1" },
      });
    } catch (err) {
      logCaughtError("account_delete_failed", err);
      setDeleteError(NETWORK_ERROR_MESSAGE);
      setDeleteLoading(false);
      return;
    }
    if (!response.ok) {
      setDeleteError(apiFailureMessage(response.status, DELETE_FAILED_MESSAGE));
      setDeleteLoading(false);
      return;
    }
    // The account is gone. Only the network call sits inside the try, so a
    // later failure here can never be reported as "couldn't delete".
    await signOut();
    router.push("/");
  };

  if (sessionStatus === "unknown") {
    if (loading) {
      return (
        <div className="min-h-screen flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[var(--pf-pokeball)]"></div>
        </div>
      );
    }
    return <SessionUnavailable onRetry={refreshSession} />;
  }

  if (sessionStatus === "anonymous" || !user) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="flex items-center gap-3 text-slate-600">
          <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-[var(--pf-pokeball)]"></div>
          <span>Redirecting…</span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen p-4 md:p-8">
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
            <p className="text-slate-900">{user.email}</p>
          </div>

          <form onSubmit={handleUsernameUpdate} className="space-y-4">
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
                onChange={(e) => setUsernameDraft(e.target.value)}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
              />
              <p className="text-xs text-slate-500 mt-1">
                {USERNAME_HINT}
              </p>
            </div>

            {usernameError && (
              <div role="alert" className="text-rose-600 text-sm">
                {usernameError}
              </div>
            )}

            {usernameSuccess && (
              <div className="text-emerald-700 text-sm">
                Username updated successfully!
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
        </div>

        {/* Password Section */}
        <div className="bg-white rounded-xl ring-1 ring-slate-200 shadow-sm p-6 mb-6">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500 mb-4">
            Change Password
          </h2>

          <form onSubmit={handlePasswordUpdate} className="space-y-4">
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
                required
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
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
                required
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
              <p className="text-xs text-slate-500 mt-1">{PASSWORD_HINT}</p>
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
                required
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-[var(--pf-pokeblue)] focus:border-transparent bg-white"
                placeholder="••••••••"
              />
            </div>

            {passwordError && (
              <div role="alert" className="text-rose-600 text-sm">
                {passwordError}
              </div>
            )}

            {passwordSuccess && (
              <div className="text-emerald-700 text-sm">
                Password updated successfully!
              </div>
            )}

            <button
              type="submit"
              disabled={passwordLoading}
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
            Download a copy of every record we hold about you - profile,
            portfolios, holdings, lots, and box recipes - as a JSON file.
          </p>
          {exportError && (
            <div role="alert" className="text-rose-600 text-sm mb-4">{exportError}</div>
          )}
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
    </div>
  );
}
