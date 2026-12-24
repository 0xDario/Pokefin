/** @jest-environment node */
import { scrubSentryEvent, scrubSentrySpan, type SentryEventLike, type SentrySpanLike } from "../sentryScrub";

const mockInit = jest.fn();
jest.mock("@sentry/nextjs", () => ({ init: (...a: unknown[]) => mockInit(...a) }));

function dirtyEvent(): SentryEventLike & { message: string } {
  return {
    message: "holding_insert_failed",
    user: { email: "a@b.c", ip_address: "203.0.113.5" },
    request: {
      url: "https://www.pokefin.ca/auth/callback?code=secret#secret",
      query_string: "code=secret",
      data: { password: "secret" },
      cookies: { "sb-ref-auth-token": "secret" },
      headers: {
        cookie: "sb-ref-auth-token=secret",
        Authorization: "Bearer secret",
        "x-forwarded-for": "203.0.113.5",
        "x-revalidate-secret": "secret",
        "x-vercel-oidc-token": "secret",
        referer: "https://www.pokefin.ca/auth/callback?code=secret",
        "user-agent": "jest",
      },
    },
    extra: { code: "23505", details: "schema fragment", hint: "use ON CONFLICT" },
  };
}

describe("scrubSentryEvent", () => {
  it("removes identity, body, query, every unlisted header and Supabase details/hint", () => {
    const event = dirtyEvent();
    scrubSentryEvent(event);
    expect(event).toEqual({
      message: "holding_insert_failed",
      user: {},
      request: { url: "https://www.pokefin.ca/auth/callback", headers: { "user-agent": "jest" } },
      extra: { code: "23505" },
    });
  });

  it("accepts an event without user, request or extra", () => {
    const event: SentryEventLike = {};
    expect(() => scrubSentryEvent(event)).not.toThrow();
    expect(event).toEqual({});
  });
});

describe("scrubSentrySpan", () => {
  it("removes the query string, identity, body and unlisted headers Next.js and the SDK record", () => {
    const span: SentrySpanLike = {
      name: "GET /auth/callback?code=secret",
      attributes: {
        "http.route": "/auth/callback",
        "http.target": "/auth/callback?code=secret",
        "url.full": "https://www.pokefin.ca/auth/callback?code=secret",
        "url.query": "code=secret",
        "next.span_name": "GET /auth/callback?code=secret",
        "http.request.header.cookie": ["sb-ref-auth-token=secret"],
        "http.request.header.authorization": ["Bearer secret"],
        "http.request.header.user-agent": ["jest"],
        "http.request.body.data": "secret",
        "user.email": "a@b.c",
        "user.ip_address": "203.0.113.5",
        "http.response.status_code": 500,
      },
    };
    scrubSentrySpan(span);
    expect(span).toEqual({
      name: "GET /auth/callback",
      attributes: {
        "http.route": "/auth/callback",
        "http.target": "/auth/callback",
        "url.full": "https://www.pokefin.ca/auth/callback",
        "next.span_name": "GET /auth/callback",
        "http.request.header.user-agent": ["jest"],
        "http.response.status_code": 500,
      },
    });
  });

  it("accepts a span without attributes", () => {
    const span: SentrySpanLike = { name: "x" };
    scrubSentrySpan(span);
    expect(span).toEqual({ name: "x" });
  });
});

describe("server and edge configs install the scrubber", () => {
  const saved = { pub: process.env.NEXT_PUBLIC_SENTRY_DSN, srv: process.env.SENTRY_DSN };
  beforeEach(() => {
    mockInit.mockClear();
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    process.env.SENTRY_DSN = "https://k@o1.ingest.us.sentry.io/2";
  });
  afterAll(() => {
    if (saved.pub === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    else process.env.NEXT_PUBLIC_SENTRY_DSN = saved.pub;
    if (saved.srv === undefined) delete process.env.SENTRY_DSN;
    else process.env.SENTRY_DSN = saved.srv;
  });

  type Options = {
    dsn: string;
    dataCollection: Record<string, unknown>;
    beforeSend: (event: SentryEventLike) => SentryEventLike | null;
    beforeSendSpan: (span: SentrySpanLike) => SentrySpanLike;
  };
  async function initOptions(load: () => Promise<unknown>) {
    await jest.isolateModulesAsync(async () => {
      await load();
    });
    expect(mockInit).toHaveBeenCalledTimes(1);
    return mockInit.mock.calls[0][0] as Options;
  }

  it.each([
    ["server", () => import("../../../sentry.server.config")],
    ["edge", () => import("../../../sentry.edge.config")],
  ])("%s config scrubs errors and spans and collects nothing private", async (_name, load) => {
    const options = await initOptions(load);
    const event = options.beforeSend(dirtyEvent());
    expect(event?.request?.headers).toEqual({ "user-agent": "jest" });
    expect(event?.request?.cookies).toBeUndefined();
    expect(event?.extra).toEqual({ code: "23505" });
    expect(options.beforeSendSpan({ name: "GET /x?code=secret" }).name).toBe("GET /x");
    expect(options.dataCollection).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      stackFrameVariables: false,
    });
    // SDK 11 ignores this hook and warns about it on every start.
    expect(options).not.toHaveProperty("beforeSendTransaction");
  });

  it("starts with a server-only DSN when the public one is an empty string", async () => {
    process.env.NEXT_PUBLIC_SENTRY_DSN = "";
    const options = await initOptions(() => import("../../../sentry.server.config"));
    expect(options.dsn).toBe("https://k@o1.ingest.us.sentry.io/2");
  });
});
