import { cookies } from "next/headers";
import { CHOOSE_PASSWORD_COOKIE, RECOVERY_COOKIE, RETURN_COOKIE } from "../../lib/authCookies";
import { readLinkFailure } from "../../lib/linkFailure";
import { safeReturnToPath } from "../../lib/redirects";
import ResetPasswordForm from "./ResetPasswordForm";

/**
 * Where a password reset link leads. The routes that open the link
 * (/auth/callback, /auth/confirm) leave the account it is for in a cookie, or
 * the reason it failed in the address. An ordinary signed-in session is not
 * enough: the form would then change the password of whoever is signed in.
 *
 * A confirmation link leads here as well when the owner of the new account has
 * to choose its password (authPassword.ts), and then on to where they signed up.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  const store = await cookies();
  return (
    <ResetPasswordForm
      recoveryUserId={store.get(RECOVERY_COOKIE)?.value ?? null}
      newAccountId={store.get(CHOOSE_PASSWORD_COOKIE)?.value ?? null}
      returnTo={safeReturnToPath(store.get(RETURN_COOKIE)?.value)}
      linkFailure={readLinkFailure(typeof error === "string" ? error : null)}
    />
  );
}
