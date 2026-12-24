/** @jest-environment node */
import { NextRequest } from "next/server";
import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";

const mockGetUser = jest.fn();
jest.mock("server-only", () => ({}));
const mockSetCookie = jest.fn();
jest.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "sb-x-auth-token", value: "v" }],
    set: (...a: unknown[]) => mockSetCookie(...a),
  }),
}));
jest.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: (...a: unknown[]) => mockGetUser(...a) } }),
}));

import { GET } from "../route";

const A = "22222222-2222-2222-2222-222222222222";
const B = "33333333-3333-3333-3333-333333333333";
const nobody = (error: unknown) => ({ data: { user: null }, error });
const ask = async (headers: Record<string, string> = {}) => {
  const res = await GET(
    new NextRequest("https://www.pokefin.ca/api/account/deletion", {
      headers: { "x-pokefin-request": "1", "x-pokefin-account": A, ...headers },
    })
  );
  return res.status === 200 ? (await res.json()).deleted : res.status;
};

beforeEach(() => jest.clearAllMocks());

it("is true with the receipt of exactly this account", async () => {
  mockGetUser.mockResolvedValue(nobody(new AuthSessionMissingError()));
  expect(await ask({ cookie: `pf-deleted=${A}` })).toBe(true);
  expect(await ask({ cookie: `pf-deleted=${B}` })).toBeNull();
});

it("is true when the auth service says that the user no longer exists", async () => {
  mockGetUser.mockResolvedValue(nobody(new AuthApiError("x", 403, "user_not_found")));
  expect(await ask()).toBe(true);
  expect(mockSetCookie).toHaveBeenCalledWith("sb-x-auth-token", "", expect.objectContaining({ maxAge: 0 }));
});

it("is false while the account exists", async () => {
  mockGetUser.mockResolvedValue({ data: { user: { id: A } }, error: null });
  expect(await ask()).toBe(false);
  expect(mockSetCookie).not.toHaveBeenCalled();
});

it.each([
  ["the session ended", nobody(new AuthSessionMissingError())],
  ["the auth service is down", nobody({ message: "x" })],
  ["another account signed in", { data: { user: { id: B } }, error: null }],
])("does not claim anything when %s", async (_name, answer) => {
  mockGetUser.mockResolvedValue(answer);
  expect(await ask()).toBeNull();
});

it("answers only the app itself", async () => {
  expect(await ask({ "x-pokefin-request": "" })).toBe(403);
});
