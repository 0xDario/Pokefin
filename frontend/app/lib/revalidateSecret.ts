/**
 * The shared secret behind POST /api/revalidate, or null when the hook is off.
 *
 * Unset or shorter than 32 characters counts as "not configured": the route
 * then refuses every call, and serverMarketData.ts goes back to refreshing on
 * a clock. Server only; never expose it as NEXT_PUBLIC_*.
 */
const MIN_SECRET_LENGTH = 32;

export function getRevalidateSecret(): string | null {
  const secret = process.env.REVALIDATE_SECRET ?? "";
  return secret.length >= MIN_SECRET_LENGTH ? secret : null;
}
