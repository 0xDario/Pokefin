/**
 * What may leave for Sentry, shared by the browser, Node.js and edge configs
 * (review F108).
 *
 * Out of the box the SDK (v11) collects request bodies, headers, cookies, query
 * strings, local variables and database values. Here those hold passwords,
 * session tokens, single-use login codes, Vercel's own request credentials and
 * the revalidation secret, and the SDK's name filter only catches fields whose
 * names look secret. So collection is switched off below, and what remains goes
 * through the two scrub functions, which keep a short list instead of removing
 * a long one.
 *
 * Nothing here may import @sentry/nextjs at run time: instrumentation-client.ts
 * loads this file on every page.
 */
type InitOptions = NonNullable<Parameters<typeof import("@sentry/nextjs").init>[0]>;
type DataCollection = NonNullable<InitOptions["dataCollection"]>;

/** Request headers an event may carry. None identifies a visitor or a session. */
const SAFE_HEADERS = ["user-agent", "content-type", "x-vercel-id"];

// `satisfies Required<...>` on purpose: when an SDK update adds a category it
// is collected by default, so type checking fails until someone decides here.
const dataCollection = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: { allow: SAFE_HEADERS }, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 5,
} satisfies Required<DataCollection>;

// Typed structurally so they accept Sentry's own event and span types (the
// merged @sentry/nextjs type entry re-exports client and server copies).
export interface SentryEventLike {
  user?: { email?: unknown; ip_address?: unknown };
  request?: {
    url?: string;
    cookies?: unknown;
    data?: unknown;
    query_string?: unknown;
    headers?: Record<string, unknown>;
  };
  extra?: Record<string, unknown>;
}

export interface SentrySpanLike {
  name: string;
  attributes?: Record<string, unknown>;
}

const withoutQuery = (url: string) => url.split(/[?#]/, 1)[0];

/** Mutates the event in place. */
export function scrubSentryEvent(event: SentryEventLike): void {
  if (event.user) {
    delete event.user.email;
    delete event.user.ip_address;
  }
  const request = event.request;
  if (request) {
    delete request.cookies;
    delete request.data;
    delete request.query_string;
    if (request.url) request.url = withoutQuery(request.url);
    const headers = request.headers;
    if (headers) {
      for (const name of Object.keys(headers)) {
        if (!SAFE_HEADERS.includes(name.toLowerCase())) delete headers[name];
      }
    }
  }
  if (event.extra) {
    // Supabase puts schema fragments in these two (see logSupabaseError).
    delete event.extra.details;
    delete event.extra.hint;
  }
}

const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\.(.+)$/;
const PRIVATE_ATTRIBUTE =
  /^(?:user\.(?:email|ip_address|name)|client\.address|http\.client_ip|net(?:work)?\.(?:sock\.)?peer\.(?:address|addr|ip)|url\.(?:query|fragment)|http\.(?:query|fragment)|http\.(?:request|response)\.body\.data)$/;
const URL_ATTRIBUTE = /^(?:http\.(?:url|target)|url\.(?:full|original)|url|next\.span_name)$/;

/**
 * Mutates the span in place. Next.js writes its own attributes, such as
 * `http.target` with the query string, that no collection setting covers.
 */
export function scrubSentrySpan(span: SentrySpanLike): void {
  span.name = withoutQuery(span.name);
  const attributes = span.attributes;
  if (!attributes) return;
  for (const [key, value] of Object.entries(attributes)) {
    const header = HEADER_ATTRIBUTE.exec(key)?.[1];
    if (PRIVATE_ATTRIBUTE.test(key) || (header && !SAFE_HEADERS.includes(header))) {
      delete attributes[key];
    } else if (URL_ATTRIBUTE.test(key) && typeof value === "string") {
      attributes[key] = withoutQuery(value);
    }
  }
}

/** Spread into every Sentry.init. */
export const sentryPrivacyOptions = {
  dataCollection,
  beforeSend<T extends SentryEventLike>(event: T): T {
    scrubSentryEvent(event);
    return event;
  },
  beforeSendSpan<T extends SentrySpanLike>(span: T): T {
    scrubSentrySpan(span);
    return span;
  },
};
