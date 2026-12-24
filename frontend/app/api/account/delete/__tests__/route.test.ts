/** @jest-environment node */
/**
 * DELETE /api/account/delete (review F050). Pins the CSRF gate, the body cap,
 * the auth gate, the RPC call and the generic 500. WP20 moves the inline CSRF
 * block onto lib/csrf.ts; these cases must keep passing through that change
 * (update only the mocks if the route switches to routeSupabase).
 */
import { NextRequest } from "next/server";

const mockGetUser = jest.fn();
const mockRpc = jest.fn();
const mockSignOut = jest.fn();
const mockLogSupabaseError = jest.fn();

jest.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
jest.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: (...a: unknown[]) => mockGetUser(...a),
      signOut: (...a: unknown[]) => mockSignOut(...a),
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
  mockSignOut.mockResolvedValue({ error: null });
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
  ["nobody is signed in", { data: { user: null }, error: null }],
  ["the session cannot be verified", { data: { user: null }, error: { message: "x" } }],
])("answers 401 and deletes nothing when %s", async (_name, answer) => {
  mockGetUser.mockResolvedValue(answer);
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(401);
  expect(mockRpc).not.toHaveBeenCalled();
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
  expect(mockSignOut).not.toHaveBeenCalled();
});

it("deletes the account and signs out", async () => {
  const res = await DELETE(makeRequest());
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ success: true });
  expect(mockRpc).toHaveBeenCalledWith("delete_my_account");
  expect(mockSignOut).toHaveBeenCalledTimes(1);
});
