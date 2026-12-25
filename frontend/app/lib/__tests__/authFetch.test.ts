/** @jest-environment node */
import { createServerClient } from "@supabase/ssr";
import { createAuthFetch } from "../authFetch";
import { isAuthoritativeSignedOut } from "../authSession";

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

/** The real auth-js with our fetch and cookie rule; the session has expired. */
function expiredSessionClient() {
  const written: Array<{ name: string; value: string }> = [];
  const { authFetch, keepsSession } = createAuthFetch();
  const value = `base64-${Buffer.from(JSON.stringify(session(-10))).toString("base64url")}`;
  const supabase = createServerClient(URL_BASE, "key", {
    global: { fetch: authFetch },
    cookies: {
      getAll: () => [{ name: "sb-stub-auth-token", value }],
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

it("still ends a session the auth service rejects", async () => {
  fetchMock.mockImplementation(async () => json(400, { code: "refresh_token_not_found" }));
  const { supabase, written } = expiredSessionClient();
  const { error } = await supabase.auth.getUser();
  expect(isAuthoritativeSignedOut(error)).toBe(true);
  expect(written).toEqual([expect.objectContaining({ name: "sb-stub-auth-token", value: "" })]);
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
