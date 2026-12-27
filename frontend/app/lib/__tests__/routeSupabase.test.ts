/** @jest-environment node */
const mockSet = jest.fn();
jest.mock("next/headers", () => ({
  cookies: async () => ({
    getAll: () => [{ name: "sb-stub-auth-token", value: "v0" }],
    set: (...args: unknown[]) => mockSet(...args),
  }),
}));

type CookieMethods = {
  getAll: () => Array<{ name: string; value: string }>;
  setAll: (c: Array<{ name: string; value: string; options?: Record<string, unknown> }>) => void;
};
let mockCookieMethods: CookieMethods | undefined;
jest.mock("@supabase/ssr", () => ({
  createServerClient: (_u: string, _k: string, opts: { cookies: CookieMethods }) => {
    mockCookieMethods = opts.cookies;
    return {};
  },
}));

import { createRouteSupabaseClient } from "../routeSupabase";

beforeEach(() => mockSet.mockClear());

it("reads the request cookies", async () => {
  await createRouteSupabaseClient();
  expect(mockCookieMethods!.getAll()).toEqual([{ name: "sb-stub-auth-token", value: "v0" }]);
});

it("writes every cookie HttpOnly with SameSite and path defaults", async () => {
  await createRouteSupabaseClient();
  mockCookieMethods!.setAll([
    { name: "sb-stub-auth-token", value: "v1", options: { httpOnly: false, maxAge: 400 } },
  ]);
  expect(mockSet).toHaveBeenCalledWith(
    "sb-stub-auth-token",
    "v1",
    expect.objectContaining({ httpOnly: true, sameSite: "lax", path: "/", maxAge: 400 })
  );
});

// Its answer can come late, when another account has signed in by then.
it("does not delete a session that turned out to be over", async () => {
  await createRouteSupabaseClient();
  mockCookieMethods!.setAll([
    { name: "sb-stub-auth-token", value: "", options: { maxAge: 0 } },
    { name: "sb-stub-auth-token.0", value: "", options: { maxAge: 0 } },
    { name: "sb-stub-auth-token-code-verifier", value: "", options: { maxAge: 0 } },
  ]);
  expect(mockSet.mock.calls.map(([name]) => name)).toEqual(["sb-stub-auth-token-code-verifier"]);
});

it("deletes what is left of a longer session when it writes the renewed one", async () => {
  await createRouteSupabaseClient();
  mockCookieMethods!.setAll([
    { name: "sb-stub-auth-token.1", value: "", options: { maxAge: 0 } },
    { name: "sb-stub-auth-token.0", value: "v2" },
  ]);
  expect(mockSet.mock.calls.map(([name, value]) => [name, value])).toEqual([
    ["sb-stub-auth-token.1", ""],
    ["sb-stub-auth-token.0", "v2"],
  ]);
});
