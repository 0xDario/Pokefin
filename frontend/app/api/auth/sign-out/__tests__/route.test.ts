/** @jest-environment node */
import { NextRequest } from "next/server";

const mockSignOut = jest.fn();
const mockSet = jest.fn();
jest.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => ["sb-x-auth-token", "sb-x-auth-token-flow-1-code-verifier", "pf-recovery", "pf-choose-password", "theme"].map((name) => ({ name })),
    set: (...a: unknown[]) => mockSet(...a),
  }),
}));
jest.mock("../../../../lib/routeSupabase", () => ({
  createRouteSupabaseClient: async () => ({ auth: { signOut: () => mockSignOut() } }),
}));
jest.mock("../../../../lib/logger", () => ({ logSupabaseError: jest.fn(), logCaughtError: jest.fn() }));

import { POST } from "../route";

const call = (headers = {}) =>
  POST(
    new NextRequest("https://pokefin.ca/api/auth/sign-out", {
      method: "POST",
      headers: { "x-pokefin-request": "1", origin: "https://pokefin.ca", ...headers },
    })
  );

beforeEach(() => jest.clearAllMocks());

it.each([
  ["answers", () => Promise.resolve({ error: null })],
  ["fails", () => Promise.resolve({ error: { status: 503 } })],
  ["throws", () => Promise.reject(new Error("x"))],
])("ends the session in this browser when the auth service %s", async (_name, answer) => {
  mockSignOut.mockImplementation(answer);
  const res = await call();
  expect(res.status).toBe(200);
  // Not the verifiers: an email link that is still unopened needs its own.
  expect(mockSet.mock.calls.map(([name, value, o]) => [name, value, o.maxAge])).toEqual([
    ["sb-x-auth-token", "", 0],
    ["pf-recovery", "", 0],
    ["pf-choose-password", "", 0],
  ]);
});

it("refuses another site", async () => {
  expect((await call({ origin: "https://evil.example" })).status).toBe(403);
  expect(mockSet).not.toHaveBeenCalled();
});
