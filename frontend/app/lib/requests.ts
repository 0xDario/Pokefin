// How long a request may take, and when it is worth sending again. For the
// server and the browser alike.

/**
 * Runs `work` with a signal that aborts after `ms`, or when `outer` does. Read
 * the answer's body inside `work` too: a body can stall like an answer can.
 */
export async function withTimeLimit<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
  outer?: AbortSignal
): Promise<T> {
  // Not AbortSignal.any: Safari has it only since 17.4.
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, ms);
  if (outer?.aborted) stop();
  outer?.addEventListener("abort", stop);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", stop);
  }
}

/**
 * For every Supabase client. The library sends a failed read again up to three
 * times and waits as long as "Retry-After" says, so with the database down a
 * page stayed blank for minutes although its last good version was in the cache.
 */
export const NO_LIBRARY_RETRIES = { retry: false } as const;

// The database API or the proxy in front of it could not be reached for a moment.
const PASSING_FAILURES = new Set([502, 503, 504, 520, 521, 522, 523, 524]);
const REPEAT_AFTER_MS = 400;
// A failure that took longer is an overloaded database. A repeat adds to it.
const QUICK_FAILURE_MS = 2_000;

/**
 * Sends a read, and once more after a failure that came quickly. Only for
 * requests that change nothing.
 */
export async function sendRead(send: () => Promise<Response>): Promise<Response> {
  const startedAt = Date.now();
  const mayRepeat = () => Date.now() - startedAt < QUICK_FAILURE_MS;
  try {
    const res = await send();
    if (!PASSING_FAILURES.has(res.status) || !mayRepeat()) return res;
    await res.body?.cancel();
  } catch (error) {
    if (!mayRepeat() || isAbort(error)) throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, REPEAT_AFTER_MS));
  return send();
}

/** A time limit ran out, or the caller gave up. */
export function isAbort(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}
