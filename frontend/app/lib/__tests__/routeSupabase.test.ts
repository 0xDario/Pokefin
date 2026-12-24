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
