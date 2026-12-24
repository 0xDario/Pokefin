/** @jest-environment node */
/**
 * DELETE /api/account/delete (review F050). Pins the CSRF gate, the body cap,
 * the auth gate, the RPC call and the generic 500.
 */
import { NextRequest } from "next/server";
import { AuthApiError, AuthSessionMissingError } from "@supabase/supabase-js";

const mockGetUser = jest.fn();
const mockRpc = jest.fn();
const mockLogSupabaseError = jest.fn();

const mockSetCookie = jest.fn();
const mockCookies = ["sb-x-auth-token.0", "sb-x-auth-token-code-verifier", "other"].map((name) => ({ name, value: "v" }));
jest.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => mockCookies,
    set: (...a: unknown[]) => mockSetCookie(...a),
  }),
}));
jest.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: (...a: unknown[]) => mockGetUser(...a),
    },
    rpc: (...a: unknown[]) => mockRpc(...a),
  }),
}));
// Keep the real helpers (csrf.ts or routeSupabase.ts may import others after
// WP20) and spy only on the one this route calls.
jest.mock("../../../../lib/logger", () => ({
  ...jest.requireActual("../../../../lib/logger"),
  logSupabaseError: (...a: unknown[]) => mockLogSupabaseError(...a),
}));

import { DELETE } from "../route";

const USER_ID = "22222222-2222-2222-2222-222222222222";

function makeRequest(headers: Record<string, string> = {}) {
  return new NextRequest("http://localhost:3000/api/account/delete", {
    method: "DELETE",
    headers: { "x-pokefin-request": "1", origin: "http://localhost:3000", ...headers },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockGetUser.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  mockRpc.mockResolvedValue({ data: null, error: null });
});

it("rejects a request without the app header", async () => {
  const res = await DELETE(makeRequest({ "x-pokefin-request": "" }));
  expect(res.status).toBe(403);
  expect(mockRpc).not.toHaveBeenCalled();
});

it("rejects a cross-site origin", async () => {
  const res = await DELETE(makeRequest({ origin: "https://evil.example" }));
  expect(res.status).toBe(403);
  expect(mockRpc).not.toHaveBeenCalled();
});

it("rejects an oversized body before asking who the user is", async () => {
  const res = await DELETE(makeRequest({ "content-length": "2048" }));
  expect(res.status).toBe(413);
  expect(mockGetUser).not.toHaveBeenCalled();
});

it.each([
  ["nobody is signed in", 401, { data: { user: null }, error: null }],
  ["the auth service does not answer", 503, { data: { user: null }, error: { message: "x" } }],
])("deletes nothing when %s", async (_name, status, answer) => {
  mockGetUser.mockResolvedValue(answer);
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(status);
  expect(mockRpc).not.toHaveBeenCalled();
});

it("deletes nothing when the page shows another account", async () => {
  const res = await DELETE(makeRequest({ "x-pokefin-account": "33333333-3333-3333-3333-333333333333" }));
  expect(res.status).toBe(409);
  expect(mockRpc).not.toHaveBeenCalled();
});

it("answers a second try with success when the account is already gone", async () => {
  mockGetUser.mockResolvedValue({
    data: { user: null },
    error: new AuthApiError("x", 403, "user_not_found"),
  });
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(200);
  expect(mockRpc).not.toHaveBeenCalled();
  expect(mockSetCookie).toHaveBeenCalledTimes(1);
});

it("answers a generic 500, logs the database error and stays signed in when the deletion fails", async () => {
  mockRpc.mockResolvedValue({ data: null, error: { code: "P0001", message: "x" } });
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Failed to delete account" });
  expect(mockLogSupabaseError).toHaveBeenCalledWith(
    "delete_my_account_failed",
    expect.objectContaining({ code: "P0001" })
  );
  expect(mockSetCookie).not.toHaveBeenCalled();
});

it("deletes the account and ends the session in this browser", async () => {
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true });
  expect(mockRpc).toHaveBeenCalledWith("delete_my_account");
  expect(mockSetCookie.mock.calls).toEqual([
    ["sb-x-auth-token.0", "", expect.objectContaining({ maxAge: 0, path: "/", httpOnly: true })],
    ["pf-deleted", USER_ID, expect.objectContaining({ maxAge: 600, path: "/api/account", httpOnly: true })],
  ]);
});

it("leaves no receipt when nothing was deleted", async () => {
  mockRpc.mockResolvedValue({ data: null, error: { code: "x", message: "x" } });
  expect((await DELETE(makeRequest())).status).toBe(500);
  expect(mockSetCookie).not.toHaveBeenCalled();
});

// The first answer ended the session on its way, but the page never heard it.
it("answers a second try with success only with the receipt of this account", async () => {
  mockGetUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
  const again = async (receipt: string) => {
    mockCookies.push({ name: "pf-deleted", value: receipt });
    const res = await DELETE(makeRequest({ "x-pokefin-account": USER_ID }));
    mockCookies.pop();
    return res.status;
  };
  expect(await again(USER_ID)).toBe(200);
  expect(await again("33333333-3333-3333-3333-333333333333")).toBe(401);
  expect(mockRpc).not.toHaveBeenCalled();
});
