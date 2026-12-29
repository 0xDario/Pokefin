import type { Metadata } from "next";
import Link from "next/link";
import { formatDateOnly } from "../lib/format";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "How Pokéfin collects, uses, and protects your data.",
};

const LAST_UPDATED = "2026-12-28";

// Where privacy requests go. The owner should replace this with a mailto:
// link (see the WP15 owner actions); a public issue is the fallback channel.
const PRIVACY_CONTACT_URL = "https://github.com/0xDario/Pokefin/issues/new";

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-12 text-sm leading-6 text-slate-800">
      <h1 className="mb-2 text-3xl font-bold text-slate-900">Privacy Policy</h1>
      <p className="mb-6 text-xs text-slate-500">Last updated: {formatDateOnly(LAST_UPDATED)}</p>

      <p className="mb-4">
        This policy describes how Pokéfin handles personal data. Pokéfin is
        operated as a personal project; the operator is the data controller
        for the purposes of GDPR / UK GDPR. The legal basis for processing
        is your consent and the performance of the service you signed up for.
      </p>

      <h2 className="mt-8 mb-2 text-xl font-semibold">Data we collect</h2>
      <ul className="ml-6 list-disc space-y-1">
        <li>
          <strong>Account data</strong>: your email address, your username,
          and a scrambled (hashed) form of your password, managed by Supabase
          Auth.
        </li>
        <li>
          <strong>Portfolio data</strong>: products you add to your
          portfolio, quantities, purchase prices and dates, and any free-form
          notes you choose to write.
        </li>
        <li>
          <strong>Box-calculator data</strong>: recipes you save, including
          their names and pack compositions.
        </li>
        <li>
          <strong>Account events</strong>: the time you signed up, confirmed
          your email, changed your password, exported your data or deleted
          your account, with your user id.
        </li>
        <li>
          <strong>Sign-in log</strong>: Supabase Auth records each sign-in,
          sign-out, password reset and password change with your email address
          and, in some cases, your IP address. It also keeps when each of
          your open sessions started and was last used.
        </li>
      </ul>

      <h2 className="mt-8 mb-2 text-xl font-semibold">What stays in your browser</h2>
      <ul className="ml-6 list-disc space-y-1">
        <li>Whether you want prices in Canadian or US dollars.</li>
        <li>
          A box recipe you have not saved, for up to 30 days, so that it is
          still there when you come back.
        </li>
        <li>
          A Shopify file you open in Seller Tools. It is read on your device,
          is never sent to us, and is gone when you close the tab or sign out.
        </li>
      </ul>

      <h2 className="mt-8 mb-2 text-xl font-semibold">What we do not collect</h2>
      <ul className="ml-6 list-disc space-y-1">
        <li>No advertising or third-party analytics cookies.</li>
        <li>No payment information; the service is free.</li>
        <li>No tracking across other websites.</li>
      </ul>

      <h2 className="mt-8 mb-2 text-xl font-semibold">How we use it</h2>
      <p>
        Personal data is used solely to operate the service: authenticate
        you, render your portfolio, calculate values, and provide the box
        calculator. Aggregated, non-identifiable usage data may be used to
        improve the application.
      </p>

      <h2 className="mt-8 mb-2 text-xl font-semibold">Sub-processors</h2>
      <ul className="ml-6 list-disc space-y-1">
        <li>
          <strong>Supabase</strong> (database, authentication, file storage).
        </li>
        <li>
          <strong>Vercel</strong> (hosting, edge functions, application logs,
          and anonymous visitor and speed statistics of our pages, with Web
          Analytics and Speed Insights, which use no cookies).
        </li>
        <li>
          <strong>Cloudflare Turnstile</strong> (bot protection when you
          sign up, sign in, ask for an email or change your password).
        </li>
        <li>
          <strong>Resend</strong> (sends our emails, such as the link that
          confirms your address or sets a new password, and so sees your email
          address).
        </li>
        <li>
          <strong>Sentry</strong> (error reporting, when configured;
          PII is scrubbed before events leave the server).
        </li>
      </ul>
      <p className="mt-3">
        These companies can store and process data outside Canada, including in
        the United States, where the law of that country applies to it.
      </p>

      <h2 className="mt-8 mb-2 text-xl font-semibold">Retention</h2>
      <p>
        Personal data is retained for as long as your account exists. When
        you delete your account, all per-user rows (profile, portfolios,
        holdings, lots, box recipes) and your entries in the sign-in log are
        removed from the database in one step. The list of account events is kept for security
        purposes, including one that records the deletion. It holds your user
        id, the type of event and the time, not your email address or
        anything you saved.
      </p>
      {/* backup_database.py deletes them after 10 weeks (KEEP). */}
      <p className="mt-3">
        Once a week we make an encrypted backup of the database, in case it is
        ever lost. What you delete on the site is still in the backups made
        before that day. Each backup is deleted within 90 days. Only if no newer
        one could be made does the last one stay longer. The operator keeps the
        backups, not another company, and only uses them to restore the
        database.
      </p>

      <h2 className="mt-8 mb-2 text-xl font-semibold">Your rights</h2>
      <p className="mb-2">
        Under GDPR / UK GDPR you can:
      </p>
      <ul className="ml-6 list-disc space-y-1">
        <li>
          <strong>Access &amp; portability</strong>: export everything listed
          under &quot;Data we collect&quot;, except your scrambled password,
          as a single JSON file from your{" "}
          <Link href="/account" prefetch={false} className="text-[var(--pf-pokeblue)] underline hover:text-[var(--pf-pokeblue-strong)]">
            account page
          </Link>
          .
        </li>
        <li>
          <strong>Rectification</strong>: edit your username and portfolio
          fields directly in the app.
        </li>
        <li>
          <strong>Erasure</strong>: delete your account from your{" "}
          <Link href="/account" prefetch={false} className="text-[var(--pf-pokeblue)] underline hover:text-[var(--pf-pokeblue-strong)]">
            account page
          </Link>
          ; this triggers a cascading delete across all per-user tables.
        </li>
        <li>
          <strong>Restriction &amp; objection</strong>:{" "}
          <a href="#contact" className="text-[var(--pf-pokeblue)] underline hover:text-[var(--pf-pokeblue-strong)]">
            contact the operator
          </a>{" "}
          to discuss.
        </li>
        <li>
          <strong>Complaint</strong>: you may lodge a complaint with your
          local supervisory authority.
        </li>
      </ul>

      <h2 className="mt-8 mb-2 text-xl font-semibold">Security</h2>
      <p>
        Data is transmitted over TLS, stored encrypted at rest by Supabase,
        and isolated per-user by Postgres row-level security. Sessions are
        held in HttpOnly, SameSite=Lax cookies and renewed about once an hour.
        Destructive endpoints require an origin allowlist and a custom
        request header to defeat CSRF.
      </p>

      <h2 id="contact" className="mt-8 mb-2 text-xl font-semibold">Contact</h2>
      <p>
        For questions about your account or your privacy,{" "}
        <a
          href={PRIVACY_CONTACT_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--pf-pokeblue)] underline hover:text-[var(--pf-pokeblue-strong)]"
        >
          open an issue on the Pokéfin GitHub repository
        </a>
        . Issues are public, so do not include personal data. The operator
        will reply there and arrange a private channel.
      </p>
    </main>
  );
}
