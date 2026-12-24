/**
 * WP12 (review F011): the browser Supabase client is loaded on first use,
 * once, and a failed load is retried rather than cached.
 */
// Makes this file a module; without it tsc treats it as a global script and
// its `mockEvaluations` collides with supabaseLazyLoad.test.ts (TS2451).
export {};

let mockEvaluations = 0;
let mockFailuresLeft = 0;

jest.mock("../supabase", () => {
  mockEvaluations += 1;
  if (mockFailuresLeft > 0) {
    mockFailuresLeft -= 1;
    throw new Error("ChunkLoadError: Loading chunk failed");
  }
  return { supabase: { marker: "browser-client" } };
});

jest.mock("../logger", () => ({
  logCaughtError: jest.fn(),
  logSupabaseError: jest.fn(),
}));

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  mockEvaluations = 0;
  mockFailuresLeft = 0;
});

it("does not evaluate ./supabase when imported", async () => {
  await import("../supabaseLoader");
  expect(mockEvaluations).toBe(0);
});

it("shares one client across concurrent and later calls", async () => {
  const { getSupabase } = await import("../supabaseLoader");
  const [a, b] = await Promise.all([getSupabase(), getSupabase()]);
  const c = await getSupabase();
  expect(a).toBe(b);
  expect(b).toBe(c);
  expect(a).toEqual({ marker: "browser-client" });
  expect(mockEvaluations).toBe(1);
});

it("retries after a failed load instead of caching the rejection", async () => {
  mockFailuresLeft = 1;
  const { getSupabase } = await import("../supabaseLoader");
  await expect(getSupabase()).rejects.toThrow("ChunkLoadError");
  await expect(getSupabase()).resolves.toEqual({ marker: "browser-client" });
  expect(mockEvaluations).toBe(2);
});

it("getSupabaseOrNull logs under the caller's label and returns null", async () => {
  mockFailuresLeft = 1;
  const { getSupabaseOrNull } = await import("../supabaseLoader");
  const { logCaughtError } = await import("../logger");
  await expect(getSupabaseOrNull("probe_label")).resolves.toBeNull();
  expect(logCaughtError).toHaveBeenCalledWith("probe_label", expect.any(Error));
});
