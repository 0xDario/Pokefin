/**
 * Structured logging helpers. Application code logs only through this module;
 * eslint `no-console` enforces that everywhere except here (review F108).
 *
 * The audit found that ~15 sites passed raw Supabase error objects to
 * console.error, leaking the `details` and `hint` fields that can include
 * schema fragments. logSupabaseError formats only the safe shape.
 *
 * Sentry: when NEXT_PUBLIC_SENTRY_DSN (browser and server) or SENTRY_DSN
 * (server only) is set, every error helper also reports to Sentry. The SDK is
 * imported lazily, so nothing is downloaded while no DSN is configured and a
 * page that never logs an error never loads it. The SDK is initialised by
 * instrumentation.ts (server, edge) and instrumentation-client.ts (browser);
 * before that runs, the capture calls are no-ops. app/lib/sentryScrub.ts
 * decides what any event may contain, in all three runtimes.
 */

type SentryModule = typeof import("@sentry/nextjs");
type LogFields = Record<string, string | number | boolean | null>;

let sentryModule: Promise<SentryModule | null> | null = null;

function sentryConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_SENTRY_DSN || process.env.SENTRY_DSN);
}

/** Runs `send` with the Sentry SDK when a DSN is configured. Never throws. */
function withSentry(send: (sentry: SentryModule) => void): void {
  if (!sentryConfigured()) return;
  sentryModule ??= import("@sentry/nextjs").catch(() => null);
  void sentryModule
    .then((sentry) => {
      if (sentry) send(sentry);
    })
    .catch(() => undefined);
}

/**
 * Sentry groups by stack trace before it looks at the message. A message sent
 * from here carries only this file's frames, the same for every caller, so
 * without a fingerprint unrelated failures would become one issue.
 */
function reportMessage(label: string, extra: LogFields): void {
  const kind = extra.code ?? extra.status;
  const fingerprint = kind ? [label, String(kind)] : [label];
  withSentry((sentry) => {
    sentry.captureMessage(label, { level: "error", extra, fingerprint });
  });
}

// Auth answers to something the visitor typed. The form already explains them,
// and anyone can cause them at will: reported, a password-guessing bot would
// use up the error quota. "email_address_invalid" also quotes the address.
const VISITOR_MISTAKES = new Set([
  "invalid_credentials",
  "email_not_confirmed",
  "email_address_invalid",
  "weak_password",
  "same_password",
  "user_already_exists",
  "email_exists",
  "current_password_required",
  "current_password_invalid",
  "current_password_mismatch",
]);

interface SupabaseLikeError {
  message?: unknown;
  code?: unknown;
  name?: unknown;
}

export function logSupabaseError(label: string, err: SupabaseLikeError | null | undefined) {
  if (!err) {
    const fields = { code: "unknown", message: "no error object" };
    console.error(label, fields);
    reportMessage(label, fields);
    return;
  }
  // Only the safe fields. message + code are normally short; cap
  // message length defensively in case a future SDK version expands it.
  const message =
    typeof err.message === "string" ? err.message.slice(0, 300) : null;
  const code = typeof err.code === "string" ? err.code : null;
  const name = typeof err.name === "string" ? err.name : null;
  console.error(label, { code, name, message });
  if (code !== null && VISITOR_MISTAKES.has(code)) return;
  reportMessage(label, { code, name, message });
}

/**
 * For caught Error instances (e.g. fetch/network failures).
 * Keeps message + name in the console; drops stack to avoid leaking source
 * paths via client-side console exfiltration. Sentry gets the Error itself
 * (with its stack), which only the project owner can read.
 */
export function logCaughtError(label: string, err: unknown) {
  if (err instanceof Error) {
    console.error(label, { name: err.name, message: err.message.slice(0, 300) });
    // An aborted fetch is a cancelled request (unmount, superseded search),
    // not a failure anyone should be alerted about.
    if (err.name !== "AbortError") {
      withSentry((sentry) => {
        // Sentry's own grouping, split by label: a failed or timed-out fetch
        // can have a stack without any frame of the caller.
        sentry.captureException(err, {
          tags: { label },
          fingerprint: ["{{ default }}", label],
        });
      });
    }
  } else if (typeof err === "string") {
    const fields = { message: err.slice(0, 300) };
    console.error(label, fields);
    reportMessage(label, fields);
  } else if (typeof (err as SupabaseLikeError | null)?.message === "string") {
    // `throw error` after a Supabase call throws a plain object, not an Error.
    logSupabaseError(label, err as SupabaseLikeError);
  } else {
    const fields = { message: "non-error thrown" };
    console.error(label, fields);
    reportMessage(label, fields);
  }
}

/**
 * For a fetch that came back with a non-2xx status (there is no Error object).
 * Only 5xx is reported to Sentry: a 4xx here is an expired session or a
 * rejected input, which the UI already handles.
 */
export function logHttpFailure(label: string, status: number) {
  console.error(label, { status });
  if (status >= 500) reportMessage(label, { status });
}

/** Configuration warnings, e.g. a missing env var at module load. Console only. */
export function logWarning(label: string, message: string) {
  console.warn(label, { message: message.slice(0, 300) });
}
