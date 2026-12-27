/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";

const mockVerify = jest.fn();
const mockUpdateUser = jest.fn();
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
      updateUser: (args: unknown) => mockUpdateUser(args),
    },
  }),
}));

import { emailLinkId } from "../../../lib/authLinks";
import { signUpNote } from "../../../lib/authPassword";
import { passwordProblem } from "../../../lib/validation";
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

beforeEach(() => {
  jest.clearAllMocks();
  mockUpdateUser.mockResolvedValue({ data: {}, error: null });
});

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

// The auth service keeps the password of whoever typed an address first.
describe("an account whose password somebody else may know", () => {
  const T = Date.parse("2026-12-27T12:00:00Z");
  const at = (ms: number) => new Date(T + ms).toISOString();
  const MINUTE = 60_000;
  const DAY = 24 * 60 * MINUTE;
  /** As the auth service (v2.200.0) returns it: sent a few ms after the account was made, confirmed just now. */
  const user = (dates: object = {}) => ({
    id: "u1",
    email: "ash@example.com",
    created_at: at(0),
    confirmation_sent_at: at(10),
    email_confirmed_at: at(9 * DAY),
    last_sign_in_at: at(9 * DAY + 7),
    ...dates,
  });
  const confirm = (account: object, cookies = "", kind = "email") => {
    mockVerify.mockResolvedValue({ data: { user: account, session: {} }, error: null });
    return POST(
      new NextRequest("https://pokefin.ca/auth/confirm", {
        method: "POST",
        headers: {
          origin: "https://pokefin.ca",
          "content-type": "application/x-www-form-urlencoded",
          cookie: `${COOKIE}=${kind}.${TOKEN}; pf-return-to=%2Fprices; ${cookies}`,
        },
        body: `link=${ID}`,
      })
    );
  };
  const twoEmails = user({ confirmation_sent_at: at(9 * DAY - MINUTE) });

  it("gets a password that nobody knows, and leads to the form for a new one", async () => {
    const res = await confirm(twoEmails);
    const passwords = mockUpdateUser.mock.calls.map(([{ password }]) => password);
    expect(passwords).toHaveLength(1);
    expect(passwords[0].length).toBeGreaterThan(40);
    expect(passwordProblem(passwords[0])).toBeNull();
    expect(lands(res)).toBe("/auth/reset-password");
    for (const name of ["pf-recovery", "pf-choose-password"]) {
      expect(res.cookies.get(name)).toMatchObject({ value: "u1", httpOnly: true, path: "/" });
    }
    expect(res.cookies.get("sb-test-auth-token")).toMatchObject({ value: "v" });
    expect(res.cookies.get(COOKIE)).toMatchObject({ value: "", maxAge: 0 });
    // The form says that the address is confirmed, and leads back afterwards.
    expect(res.cookies.get("pf-confirmed")).toBeUndefined();
    expect(res.cookies.get("pf-return-to")).toBeUndefined();

    await confirm(twoEmails);
    expect(mockUpdateUser.mock.calls[1][0].password).not.toBe(passwords[0]);
  });

  it("still leads to the form when the old password could not be replaced", async () => {
    mockUpdateUser.mockResolvedValue({ data: {}, error: new AuthRetryableFetchError("x", 503) });
    const res = await confirm(twoEmails);
    expect(lands(res)).toBe("/auth/reset-password");
    expect(res.cookies.get("pf-choose-password")).toMatchObject({ value: "u1" });
  });

  it("also when the visitor signed up again and no second email was sent", async () => {
    const note = (email: string, ms: number) => `pf-sign-up=${signUpNote(email, T + ms)}`;
    expect(lands(await confirm(user(), note("Ash@Example.com", 40_000)))).toBe("/auth/reset-password");
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
    // The sign-up that made the account, one with another address, and nonsense.
    for (const cookie of [note("ash@example.com", -300), note("misty@example.com", 40_000), "pf-sign-up=x.y"]) {
      expect(lands(await confirm(user(), cookie))).toBe("/prices");
    }
    expect(mockUpdateUser).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["one email", user(), "email", "/prices"],
    ["a sign-in link for an old account that once had two", user({ confirmation_sent_at: at(DAY), last_sign_in_at: at(99 * DAY) }), "email", "/prices"],
    // The auth service itself drops a password from before the confirmation.
    ["a reset link", twoEmails, "recovery", "/auth/reset-password"],
  ])("is not one with %s", async (_label, account, kind, path) => {
    const res = await confirm(account, "", kind);
    expect(lands(res)).toBe(path);
    expect(mockUpdateUser).not.toHaveBeenCalled();
    expect(res.cookies.get("pf-choose-password")).toBeUndefined();
  });
});
