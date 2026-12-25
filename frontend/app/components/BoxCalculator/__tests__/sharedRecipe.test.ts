import { fetchSharedRecipe } from "../sharedRecipe";

const mockRpc = jest.fn();
let mockClient: { rpc: jest.Mock } | null = { rpc: mockRpc };
jest.mock("../../../lib/supabaseLoader", () => ({ getSupabaseOrNull: async () => mockClient }));

const CODE = "a".repeat(32);
beforeEach(() => {
  mockClient = { rpc: mockRpc };
  mockRpc.mockReset();
  jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("tells a recipe that is not there from one that could not be read (box-8, resilience-21)", async () => {
  const row = { name: "Box" };
  mockRpc.mockResolvedValueOnce({ data: [row], error: null });
  expect(await fetchSharedRecipe(CODE)).toEqual({ status: "found", row });
  mockRpc.mockResolvedValueOnce({ data: [], error: null });
  expect(await fetchSharedRecipe(CODE)).toEqual({ status: "missing" });
  mockRpc.mockResolvedValueOnce({ data: null, error: { code: "57014", message: "timeout" } });
  expect(await fetchSharedRecipe(CODE)).toEqual({ status: "failed" });
  mockClient = null;
  expect(await fetchSharedRecipe(CODE)).toEqual({ status: "failed" });
});

it("does not ask for a code that cannot exist", async () => {
  expect(await fetchSharedRecipe("garbage")).toEqual({ status: "missing" });
  expect(mockRpc).not.toHaveBeenCalled();
});
