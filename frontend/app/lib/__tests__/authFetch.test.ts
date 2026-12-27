/** @jest-environment node */
import { createServerClient } from "@supabase/ssr";
import { createAuthFetch } from "../authFetch";
import { isAuthoritativeSignedOut, needsRenewal } from "../authSession";

const URL_BASE = "https://stub.supabase.co";
const fetchMock = jest.fn();
const session = (expiresIn: number) => ({
  access_token: "a.b.c",
  refresh_token: "r1",
  token_type: "bearer",
  expires_in: expiresIn,
  expires_at: Math.floor(Date.now() / 1000) + expiresIn,
  user: { id: "u1" },
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "X-Supabase-Api-Version": "2024-01-01" } });
const refreshCalls = () =>
  fetchMock.mock.calls.filter(([url]) => String(url).includes("grant_type=refresh_token")).length;

const encode = (value: unknown) => `base64-${Buffer.from(JSON.stringify(value)).toString("base64url")}`;

/** The real auth-js with our fetch and cookie rule; the session has expired. */
function expiredSessionClient(sent = [{ name: "sb-stub-auth-token", value: encode(session(-10)) }]) {
  const written: Array<{ name: string; value: string }> = [];
  const { authFetch, keepsSession } = createAuthFetch();
  const supabase = createServerClient(URL_BASE, "key", {
    global: { fetch: authFetch },
    cookies: {
      getAll: () => sent,
      setAll: (cookies) => void written.push(...keepsSession(cookies)),
    },
  });
  return { supabase, written };
}

let realFetch: typeof fetch;
beforeEach(() => {
  // auth-js prints the refresh errors these tests are about.
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "warn").mockImplementation(() => {});
  realFetch = global.fetch;
  global.fetch = fetchMock.mockReset() as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = realFetch;
  jest.restoreAllMocks();
});

it.each([
  ["429", () => json(429, { code: "over_request_rate_limit" }), 1],
  ["503", () => json(503, {}), 2],
  // The gateway of a project over its quota, a firewall, and the gateway again.
  ["402", () => json(402, { message: "exceed_egress_quota" }), 1],
  ["403 and a web page", () => new Response("<html></html>", { status: 403 }), 1],
  ["401 without a code", () => json(401, { message: "Invalid API key" }), 1],
  // The auth service, about a second renewal at the same time.
  ["409", () => json(409, { code: "conflict" }), 1],
  ["a dropped connection", () => { throw new TypeError("fetch failed"); }, 2],
])("keeps the session when renewing it is answered with %s", async (_name, answer, calls) => {
  fetchMock.mockImplementation(async () => answer());
  const { supabase, written } = expiredSessionClient();
  const { data, error } = await supabase.auth.getUser();
  expect(data.user).toBeNull();
  expect(isAuthoritativeSignedOut(error)).toBe(false);
  expect(written).toEqual([]);
  expect(refreshCalls()).toBe(calls);
});

it("recovers from one failed renewal", async () => {
  fetchMock
    .mockImplementationOnce(async () => json(503, {}))
    .mockImplementationOnce(async () => json(200, session(3600)))
    .mockImplementationOnce(async () => json(200, { id: "u1" }));
  const { supabase, written } = expiredSessionClient();
  expect((await supabase.auth.getUser()).data.user?.id).toBe("u1");
  expect(written.some(({ value }) => value !== "")).toBe(true);
});

// What auth v2.200.0 answers to a refresh token it does not accept.
it.each([
  "refresh_token_not_found", "refresh_token_already_used", "session_expired", "session_not_found",
  "user_banned", "validation_failed",
])("still ends a session the auth service rejects (%s)", async (code) => {
  fetchMock.mockImplementation(async () => json(400, { code }));
  const { supabase, written } = expiredSessionClient();
  const { error } = await supabase.auth.getUser();
  expect(isAuthoritativeSignedOut(error)).toBe(true);
  // auth-js deletes it twice after session_not_found.
  expect(new Set(written.map(({ name, value }) => `${name}=${value}`))).toEqual(new Set(["sb-stub-auth-token="]));
});

it("does not wait for ever", async () => {
  fetchMock.mockImplementation(
    (_url, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
      })
  );
  const { authFetch } = createAuthFetch(20);
  await expect(authFetch(`${URL_BASE}/auth/v1/user`)).rejects.toThrow();
  const refreshed = await authFetch(`${URL_BASE}/auth/v1/token?grant_type=refresh_token`, { method: "POST" });
  expect(refreshed.status).toBe(429);
  expect(refreshCalls()).toBe(1);
});

it("passes database requests on once, with a time limit", async () => {
  const answer = json(503, { code: "PGRST001" });
  fetchMock.mockResolvedValue(answer);
  const res = await createAuthFetch().authFetch(`${URL_BASE}/rest/v1/profiles`, { method: "GET" });
  expect(res).toBe(answer);
  expect(fetchMock.mock.calls).toEqual([
    [`${URL_BASE}/rest/v1/profiles`, { method: "GET", signal: expect.any(AbortSignal) }],
  ]);
});

// needsRenewal() has to agree with auth-js about every cookie, or whoever
// writes one that it misses gets around the limit in proxy.ts.
describe("needsRenewal", () => {
  const name = "sb-stub-auth-token";
  const long = encode({ ...session(-10), user: { id: "u1", note: "é".repeat(4_000) } });
  it.each([
    ["an expired session", [{ name, value: encode(session(-10)) }], true],
    ["one that ends in a minute", [{ name, value: encode(session(80)) }], true],
    ["one that lasts", [{ name, value: encode(session(100)) }], false],
    ["one in several cookies", (long.match(/.{1,3180}/g) ?? []).map((value, i) => ({ name: `${name}.${i}`, value })), true],
    ["one that is not encoded", [{ name, value: JSON.stringify(session(-10)) }], true],
    ["a time in quotes", [{ name, value: encode({ ...session(-10), expires_at: "1" }) }], true],
    ["no time", [{ name, value: encode({ ...session(-10), expires_at: undefined }) }], false],
    ["nonsense", [{ name, value: "base64-!" }], false],
    ["nothing", [{ name, value: encode(null) }], false],
    ["the cookie of an unopened email link", [{ name: `${name}-code-verifier`, value: encode(session(-10)) }], false],
    ["no cookie", [], false],
  ])("agrees with auth-js about %s", async (_name, cookies, expected) => {
    fetchMock.mockImplementation(async () => json(400, { code: "refresh_token_not_found" }));
    await expiredSessionClient(cookies).supabase.auth.getUser();
    expect(refreshCalls()).toBe(expected ? 1 : 0);
    expect(await needsRenewal(cookies)).toBe(expected);
  });
});

// The answers of auth v2.200.0 to GET /user with a token it does not accept.
it.each([
  [403, "bad_jwt", true], [401, "no_authorization", true], [403, "session_not_found", true],
  [403, "user_not_found", true], [403, "user_banned", true],
  [403, undefined, false], [402, undefined, false], [404, undefined, false], [429, "over_request_rate_limit", false],
])("takes %d %s for signed out: %s", async (status, code, expected) => {
  fetchMock.mockImplementation(async () => json(status, { code, message: "x" }));
  const { supabase } = expiredSessionClient([{ name: "sb-stub-auth-token", value: encode(session(3600)) }]);
  const { error } = await supabase.auth.getUser();
  expect(isAuthoritativeSignedOut(error)).toBe(expected);
});
