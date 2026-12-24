import { cookies } from "next/headers";
import { RECOVERY_COOKIE } from "../../lib/authCookies";
import { readLinkFailure } from "../../lib/linkFailure";
import ResetPasswordForm from "./ResetPasswordForm";

/**
 * Where a password reset link leads. The routes that open the link
 * (/auth/callback, /auth/confirm) leave the account it is for in a cookie, or
 * the reason it failed in the address. An ordinary signed-in session is not
 * enough: the form would then change the password of whoever is signed in.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const { error } = await searchParams;
  return (
    <ResetPasswordForm
      recoveryUserId={(await cookies()).get(RECOVERY_COOKIE)?.value ?? null}
      linkFailure={readLinkFailure(typeof error === "string" ? error : null)}
    />
  );
}
