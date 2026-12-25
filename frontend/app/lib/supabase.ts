import { createBrowserClient } from "@supabase/ssr";
import { logWarning } from "./logger";
import { NO_LIBRARY_RETRIES, sendRead } from "./requests";

// Use placeholder values when env vars are missing so the client can
// be constructed without throwing at module load (Next.js page-data
// collection imports this on every page during builds). Runtime calls
// will fail loudly with DNS/auth errors, surfacing the real
// misconfiguration where it matters - in actual requests.
const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.invalid";
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_KEY || "placeholder-key";

if (
  !process.env.NEXT_PUBLIC_SUPABASE_URL ||
  !process.env.NEXT_PUBLIC_SUPABASE_KEY
) {
  logWarning(
    "supabase_env_missing",
    "NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_KEY is unset; using placeholders, runtime calls will fail."
  );
}

/**
 * Longer than the database lets a read take (10 s waiting for a connection
 * plus the anon role's 3 s statement limit). Without a limit, one request that
 * stalls on a weak connection keeps every later one waiting that shares it.
 */
const READ_TIMEOUT_MS = 15_000;

const fetchWithLimit: typeof fetch = (input, init) => {
  // Optional call: Safari has it since version 16.
  const signal = init?.signal ?? AbortSignal.timeout?.(READ_TIMEOUT_MS);
  return sendRead(() => fetch(input, { ...init, signal }));
};

export const supabase = createBrowserClient(supabaseUrl, supabaseAnonKey, {
  db: NO_LIBRARY_RETRIES,
  global: { fetch: fetchWithLimit },
  auth: { flowType: "pkce", detectSessionInUrl: false },
});
