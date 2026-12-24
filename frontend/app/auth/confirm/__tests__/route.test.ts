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

import { GET, POST } from "../route";

const TOKEN = "pkce_0123456789abcdef0123456789abcdef0123456789abcdef01234567";
const open = (qs: string) => GET(new NextRequest(`https://pokefin.ca/auth/confirm${qs}`));
const press = (link: string | null, origin = "https://pokefin.ca") =>
  POST(
    new NextRequest("https://pokefin.ca/auth/confirm", {
      method: "POST",
      headers: { origin, ...(link ? { cookie: `pf-email-link=${link}` } : {}) },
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
  expect(lands(res)).toBe("/auth/open-link");
  expect(res.cookies.get("pf-email-link")).toMatchObject({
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
  expect(res.cookies.get("pf-email-link")).toMatchObject({ value: "", maxAge: 0 });
  expect(res.cookies.get("pf-recovery")).toBeUndefined();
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
  // Nothing was used up: the button can be pressed again.
  ["recovery", new AuthRetryableFetchError("x", 503), "/auth/open-link?error=unavailable", undefined],
])("a %s link that fails", async (kind, error, path, cookie) => {
  mockVerify.mockResolvedValue(failed(error));
  const res = await press(`${kind}.${TOKEN}`);
  expect(lands(res)).toBe(path);
  expect(res.cookies.get("pf-email-link")?.value).toBe(cookie);
  expect(res.cookies.get("pf-recovery")).toBeUndefined();
});

it("does nothing for another site, or without an opened link", async () => {
  expect((await press(`email.${TOKEN}`, "https://evil.example")).status).toBe(403);
  expect(lands(await press(null))).toBe("/auth/open-link");
  expect(mockVerify).not.toHaveBeenCalled();
});
