import { logCaughtError } from "./logger";
import { ScriptNotLoadedError } from "./scriptNotLoaded";

/**
 * Lazy access to the anonymous browser Supabase client in ./supabase.
 *
 * Why lazy (review F011/F013): ./supabase pulls in supabase-js (about 250 kB
 * raw / 66 kB gzip: PostgREST, GoTrue, Realtime) and constructs the client at
 * module evaluation, which also starts GoTrue's session recovery. A static
 * import from any module a page renders puts that chunk on the page's
 * hydration path. The dynamic import() below makes the bundler emit it as a
 * separate async chunk, fetched the first time a component actually queries.
 *
 * Only public, anon-readable data goes through this client: the catalog,
 * price and sales history, exchange rates, and the get_shared_recipe RPC.
 * User tables are reached through cookie-backed route handlers in app/api/*
 * (review F001); eslint.config.mjs forbids this module in those files.
 *
 * This is the only module allowed to import ./supabase (eslint.config.mjs).
 */
export type BrowserSupabaseClient = (typeof import("./supabase"))["supabase"];

/** On a connection that went dead, import() neither arrives nor fails for minutes. */
const GIVE_UP_AFTER_MS = 20_000;

let clientPromise: Promise<BrowserSupabaseClient> | null = null;
let failedBefore = false;

/**
 * The browser client, loading its chunk on first use. Concurrent and later
 * callers share one load and one client. A failed load (offline, no answer, or
 * a tab that outlived its deployment's chunks) rejects with a ScriptNotLoadedError
 * and is not cached: the next call retries.
 */
export function getSupabase(): Promise<BrowserSupabaseClient> {
  if (!clientPromise) {
    let timer: ReturnType<typeof setTimeout>;
    const silence = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), GIVE_UP_AFTER_MS);
    });
    clientPromise = Promise.race([import("./supabase"), silence])
      .finally(() => clearTimeout(timer))
      .then(
        (mod) => mod.supabase,
        (error: unknown) => {
          clientPromise = null;
          const isSecondFailure = failedBefore;
          failedBefore = true;
          throw new ScriptNotLoadedError(error, isSecondFailure);
        }
      );
  }
  return clientPromise;
}

/**
 * For read paths whose contract is "degrade, never throw": logs a failed
 * load under the caller's label and returns null, so the caller can return
 * the same fallback it returns for a failed query.
 */
export async function getSupabaseOrNull(
  logLabel: string
): Promise<BrowserSupabaseClient | null> {
  try {
    return await getSupabase();
  } catch (error) {
    logCaughtError(logLabel, error);
    return null;
  }
}
