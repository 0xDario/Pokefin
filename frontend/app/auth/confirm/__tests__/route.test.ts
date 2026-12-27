/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";

const mockVerify = jest.fn();
jest.mock("server-only", () => ({}));
jest.mock("../../../lib/logger", () => ({ logSupabaseError: jest.fn() }));
jest.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: { setAll: (c: object[], h: object) => void } }) => ({
    auth: {
      verifyOtp: async (args: unknown) => {
        const result = await mockVerify(args);
        if (!result.error) opts.cookies.setAll([{ name: "sb-test-auth-token", value: "v" }], {});
        return result;
      },
    },
  }),
}));

import { emailLinkId } from "../../../lib/authLinks";
import { GET, POST } from "../route";

const TOKEN = "pkce_0123456789abcdef0123456789abcdef0123456789abcdef01234567";
const open = (qs: string) => GET(new NextRequest(`https://pokefin.ca/auth/confirm${qs}`));
const ID = emailLinkId(TOKEN);
const COOKIE = `pf-email-link-${ID}`;
const press = (link: string | null, origin = "https://pokefin.ca", id: string | null = ID) =>
  POST(
    new NextRequest("https://pokefin.ca/auth/confirm", {
      method: "POST",
      headers: {
        origin,
        "content-type": "application/x-www-form-urlencoded",
        ...(link ? { cookie: `${COOKIE}=${link}` } : {}),
      },
      body: id === null ? "" : `link=${id}`,
    })
  );
const lands = (res: Response) => res.headers.get("location")!.replace("https://pokefin.ca", "");
const ok = { data: { user: { id: "u1" }, session: {} }, error: null };
const failed = (error: unknown) => ({ data: { user: null, session: null }, error });

beforeEach(() => jest.clearAllMocks());

it.each([
  ["email", "email"],
  ["signup", "email"],
  ["recovery", "recovery"],
])("opening a %s link uses nothing up and keeps the token out of the address", async (type, kind) => {
  const res = await open(`?token_hash=${TOKEN}&type=${type}`);
  expect(lands(res)).toBe(`/auth/open-link?link=${ID}`);
  expect(lands(res)).not.toContain(TOKEN.slice(0, 12));
  expect(res.cookies.get(COOKIE)).toMatchObject({
    value: `${kind}.${TOKEN}`,
    httpOnly: true,
    path: "/auth",
  });
  expect(mockVerify).not.toHaveBeenCalled();
});

it.each([
  ["", "/auth/login?error=auth_link"],
  ["?type=recovery", "/auth/reset-password?error=auth_link"],
  [`?token_hash=${TOKEN}&type=magiclink`, "/auth/login?error=auth_link"],
  ["?token_hash=<script>&type=email", "/auth/login?error=auth_link"],
])("refuses %s", async (qs, path) => {
  expect(lands(await open(qs))).toBe(path);
});

it("confirms an address and signs in", async () => {
  mockVerify.mockResolvedValue(ok);
  const res = await press(`email.${TOKEN}`);
  expect(mockVerify).toHaveBeenCalledWith({ type: "email", token_hash: TOKEN });
  expect(res.status).toBe(303);
  expect(lands(res)).toBe("/");
  expect(res.cookies.get("sb-test-auth-token")).toMatchObject({ value: "v", httpOnly: true });
  expect(res.cookies.get(COOKIE)).toMatchObject({ value: "", maxAge: 0 });
  expect(res.cookies.get("pf-recovery")).toBeUndefined();
  // For the page where the visitor lands: it says that it worked.
  expect(res.cookies.get("pf-confirmed")).toMatchObject({ value: "u1", httpOnly: true, path: "/api/auth/me" });
});

it.each([
  ["a reset link", "recovery", ok],
  ["a link that failed", "email", failed(new AuthApiError("x", 403, "otp_expired"))],
])("does not call an address confirmed after %s", async (_label, kind, result) => {
  mockVerify.mockResolvedValue(result);
  expect((await press(`${kind}.${TOKEN}`)).cookies.get("pf-confirmed")).toBeUndefined();
});

it("opens the new password form for the account of the link", async () => {
  mockVerify.mockResolvedValue(ok);
  const res = await press(`recovery.${TOKEN}`);
  expect(lands(res)).toBe("/auth/reset-password");
  expect(res.cookies.get("pf-recovery")).toMatchObject({ value: "u1", httpOnly: true });
});

it.each([
  ["email", new AuthApiError("x", 403, "otp_expired"), "/auth/login?error=auth_link", ""],
  ["recovery", new AuthApiError("x", 403, "otp_expired"), "/auth/reset-password?error=auth_link", ""],
  ["email", new AuthApiError("x", 403, "user_banned"), "/auth/login?error=suspended", ""],
  ["recovery", new AuthApiError("x", 403, "user_banned"), "/auth/reset-password?error=suspended", ""],
  // Nothing was used up: the button can be pressed again.
  ["recovery", new AuthApiError("exceed_egress_quota", 402, undefined), `/auth/open-link?link=${ID}&error=unavailable`, undefined],
  ["email", new AuthApiError("x", 429, "over_request_rate_limit"), `/auth/open-link?link=${ID}&error=unavailable`, undefined],
  ["recovery", new AuthRetryableFetchError("x", 503), `/auth/open-link?link=${ID}&error=unavailable`, undefined],
])("a %s link that fails", async (kind, error, path, cookie) => {
  mockVerify.mockResolvedValue(failed(error));
  const res = await press(`${kind}.${TOKEN}`);
  expect(lands(res)).toBe(path);
  expect(res.cookies.get(COOKIE)?.value).toBe(cookie);
  expect(res.cookies.get("pf-recovery")).toBeUndefined();
});

it("does nothing for another site, or without an opened link", async () => {
  expect((await press(`email.${TOKEN}`, "https://evil.example")).status).toBe(403);
  expect(lands(await press(null))).toBe("/auth/open-link");
  expect(lands(await press(`email.${TOKEN}`, undefined, null))).toBe("/auth/open-link");
  expect(mockVerify).not.toHaveBeenCalled();
});

// Two links opened in two tabs of one browser: each button uses its own.
it("never uses the link of another tab", async () => {
  mockVerify.mockResolvedValue(ok);
  const other = "pkce_ffffffffffffffffffffffffffffffffffffffffffffffffffffffff";
  const res = await POST(
    new NextRequest("https://pokefin.ca/auth/confirm", {
      method: "POST",
      headers: {
        origin: "https://pokefin.ca",
        "content-type": "application/x-www-form-urlencoded",
        cookie: `${COOKIE}=email.${TOKEN}; pf-email-link-${emailLinkId(other)}=recovery.${other}`,
      },
      body: `link=${ID}`,
    })
  );
  expect(mockVerify).toHaveBeenCalledWith({ type: "email", token_hash: TOKEN });
  expect(res.cookies.get(COOKIE)).toMatchObject({ value: "", maxAge: 0 });
  expect(res.cookies.get(`pf-email-link-${emailLinkId(other)}`)).toBeUndefined();
});

it("forgets older links instead of collecting cookies without end", async () => {
  const cookie = (count: number) =>
    Array.from({ length: count }, (_, i) => `pf-email-link-${String(i).padStart(16, "0")}=email.${TOKEN}`).join("; ");
  const openWith = (count: number) =>
    GET(
      new NextRequest(`https://pokefin.ca/auth/confirm?token_hash=${TOKEN}&type=email`, {
        headers: { cookie: cookie(count) },
      })
    );
  expect((await openWith(4)).cookies.getAll().map(({ name }) => name)).toEqual([COOKIE]);
  const full = (await openWith(5)).cookies.getAll();
  expect(full.filter(({ value }) => value === "")).toHaveLength(5);
  expect(full.find(({ name }) => name === COOKIE)?.value).toBe(`email.${TOKEN}`);
});

describe("the page to return to", () => {
  const confirm = (returnTo?: string, kind = "email") =>
    POST(
      new NextRequest("https://pokefin.ca/auth/confirm", {
        method: "POST",
        headers: {
          origin: "https://pokefin.ca",
          "content-type": "application/x-www-form-urlencoded",
          cookie: `${COOKIE}=${kind}.${TOKEN}${returnTo ? `; pf-return-to=${encodeURIComponent(returnTo)}` : ""}`,
        },
        body: `link=${ID}`,
      })
    );

  it("is where a confirmation link ends, once", async () => {
    mockVerify.mockResolvedValue(ok);
    const res = await confirm("/box-calculator?recipe=abc");
    expect(lands(res)).toBe("/box-calculator?recipe=abc");
    expect(res.cookies.get("pf-return-to")).toMatchObject({ value: "", maxAge: 0, path: "/auth" });
  });

  it.each(["https://evil.example/", "//evil.example", "/auth/login", "/api/account/export"])(
    "is never %s",
    async (target) => {
      mockVerify.mockResolvedValue(ok);
      expect(lands(await confirm(target))).toBe("/");
    }
  );

  it("is kept when the link failed, and has no say in a password reset", async () => {
    mockVerify.mockResolvedValue(failed(new AuthRetryableFetchError("x", 503)));
    expect((await confirm("/prices")).cookies.get("pf-return-to")).toBeUndefined();
    mockVerify.mockResolvedValue(ok);
    expect(lands(await confirm("/prices", "recovery"))).toBe("/auth/reset-password");
  });
});
