import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { EMAIL_LINK_COOKIE } from "../../lib/authCookies";
import { decodeEmailLink } from "../../lib/authLinks";
import { NO_INDEX } from "../../lib/site";
import { FormCard, FormError, ResultCard, actionClass, linkClass } from "../authUi";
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
  searchParams: Promise<{ error?: string | string[] }>;
}) {
  const link = decodeEmailLink((await cookies()).get(EMAIL_LINK_COOKIE)?.value);
  if (!link) {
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
        <Link href="/auth/login" className={actionClass}>
          Sign In
        </Link>
      </ResultCard>
    );
  }
  const { title, intro, button } = WORDS[link.type];
  const unavailable = (await searchParams).error === "unavailable";
  return (
    <FormCard title={title} intro={intro}>
      <FormError
        message={
          unavailable
            ? "Our sign-in service did not answer. Your link still works: please try again in a minute."
            : null
        }
      />
      <OpenLinkForm label={button} />
    </FormCard>
  );
}
