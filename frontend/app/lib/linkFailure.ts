/**
 * Why a link from one of our emails did not open what it promised, and the
 * `?error=` code that carries it to the page that explains it.
 * - "invalid": expired, already used, or not a link of ours.
 * - "other_browser": the link was fine, but this browser did not ask for it. It
 *   is used up now. A confirmation link has done its work all the same.
 * - "suspended": the link was fine, but the owner has banned its account.
 * - "unavailable": the auth service did not answer.
 *
 * Apart from ./authLinks so that pages can read it without loading supabase-js.
 */
export type LinkFailure = "invalid" | "other_browser" | "suspended" | "unavailable";

export const LINK_FAILURE_CODE: Record<LinkFailure, string> = {
  invalid: "auth_link",
  other_browser: "other_browser",
  suspended: "suspended",
  unavailable: "unavailable",
};

export function readLinkFailure(code: string | null | undefined): LinkFailure | null {
  const found = Object.entries(LINK_FAILURE_CODE).find(([, value]) => value === code);
  return found ? (found[0] as LinkFailure) : null;
}
