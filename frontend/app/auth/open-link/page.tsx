import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { emailLinkCookie } from "../../lib/authCookies";
import { decodeEmailLink, isEmailLinkId } from "../../lib/authLinks";
import { NO_INDEX } from "../../lib/site";
import FormError from "../FormError";
import { FormCard, ResultCard, actionClass, linkClass } from "../authUi";
import OpenLinkForm from "./OpenLinkForm";

export const metadata: Metadata = {
  title: "Open your link",
  description: "Confirm your email address or reset your Pokéfin password.",
  robots: NO_INDEX,
};

const WORDS = {
  email: {
    title: "Confirm your email",
    intro: "One more step: press the button to confirm your address and sign in.",
    button: "Confirm email",
  },
  recovery: {
    title: "Reset your password",
    intro: "Press the button to choose a new password.",
    button: "Choose a new password",
  },
};

/** Between opening a link from our emails and using it: see /auth/confirm. */
export default async function OpenLinkPage({
  searchParams,
}: {
  searchParams: Promise<{ link?: string | string[]; error?: string | string[] }>;
}) {
  const { link: id, error } = await searchParams;
  const link = isEmailLinkId(id)
    ? decodeEmailLink((await cookies()).get(emailLinkCookie(id))?.value)
    : null;
  if (!isEmailLinkId(id) || !link) {
    return (
      <ResultCard icon="problem" title="Open the link again">
        <p>
          This page only works right after you open a link from one of our emails. Open the link in
          the email again. If it no longer works,{" "}
          <Link href="/auth/forgot-password" className={linkClass}>
            request a new reset link
          </Link>{" "}
          or sign in.
        </p>
        {/* The address names a link that no cookie holds: opening it again cannot help if cookies are blocked. */}
        {isEmailLinkId(id) && (
          <p>
            If you see this page every time, your browser blocks cookies. Allow cookies for this site,
            or open the link in another browser.
          </p>
        )}
        <Link href="/auth/login" className={actionClass}>
          Sign In
        </Link>
      </ResultCard>
    );
  }
  const { title, intro, button } = WORDS[link.type];
  const unavailable = error === "unavailable";
  return (
    <FormCard title={title} intro={intro}>
      <FormError
        error={
          unavailable
            ? {
                message:
                  "Our sign-in service did not answer. Your link still works: please try again in a minute.",
              }
            : null
        }
      />
      <OpenLinkForm linkId={id} label={button} />
    </FormCard>
  );
}
