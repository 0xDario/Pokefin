/**
 * What the login form says to a visitor whose session ended by itself. Never
 * used after a sign-out in this browser: that visitor knows why.
 * - "session_ended": we do not know whether something was going on, such as an
 *   edit that was never sent. Also the `?notice=` code with which proxy.ts sends
 *   a visitor to the form. Any other notice is more exact, and replaces it.
 * - "nothing_changed": the visitor had just asked for something, and it was refused.
 * - "import_stopped": the same, during an import that may have saved a part.
 * - "password_unclear": the same, after a password change that got no answer.
 */
export const SESSION_NOTICES = {
  session_ended: 
    "Your session has ended. Changes you had not saved may be lost. Sign in to continue.",
  nothing_changed:
    "Your session has ended, so nothing was saved or changed. Sign in to try again.",
  import_stopped:
    "Your session ended before your import was done. Sign in and import the file again to add what is missing. Rows you already have are recognised.",
  password_unclear:
    "Your session has ended. Your earlier password change may have been saved, so if your old password is refused, try the new one.",
} as const;

export type SessionNotice = keyof typeof SESSION_NOTICES;
