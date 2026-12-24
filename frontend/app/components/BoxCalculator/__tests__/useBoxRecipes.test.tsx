import { act, renderHook, waitFor } from "@testing-library/react";
import { useBoxRecipes } from "../hooks/useBoxRecipes";
import { fetchSharedRecipe } from "../sharedRecipe";

const mockAuth: {
  user: { id: string } | null;
  sessionStatus: "unknown" | "anonymous" | "authenticated";
} = { user: { id: "u1" }, sessionStatus: "authenticated" };

jest.mock("../../../context/AuthContext", () => ({
  useAuth: () => mockAuth,
}));

jest.mock("../sharedRecipe", () => ({
  fetchSharedRecipe: jest.fn(),
}));

const fetchSharedMock = fetchSharedRecipe as jest.MockedFunction<typeof fetchSharedRecipe>;

const ROW = {
  id: 3,
  name: "ETB",
  retail_price: 150,
  promo_value: 5,
  packs: [{ set_id: 7, quantity: 9 }],
  currency: "CAD" as const,
  share_code: null,
  is_public: false,
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
};

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

const fetchMock = jest.fn();
const EMPTY_NAMES = new Map<number, string>();
const NAMES = new Map([[7, "Surging Sparks"]]);

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockAuth.user = { id: "u1" };
  mockAuth.sessionStatus = "authenticated";
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it("fetches the list once, even when the set names arrive later (F149)", async () => {
  fetchMock.mockResolvedValue(jsonResponse({ recipes: [ROW] }));
  const { result, rerender } = renderHook(({ names }) => useBoxRecipes(names), {
    initialProps: { names: EMPTY_NAMES },
  });
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  expect(result.current.savedRecipes[0].packs[0].setName).toBe("Set #7");

  rerender({ names: NAMES });
  expect(result.current.savedRecipes[0].packs[0].setName).toBe("Surging Sparks");
  expect(result.current.savedRecipes[0].currency).toBe("CAD");
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/box-recipes",
    expect.objectContaining({ headers: { "x-pokefin-request": "1" } })
  );
});

it("does not fetch for an anonymous or unknown session", () => {
  mockAuth.user = null;
  mockAuth.sessionStatus = "anonymous";
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.savedRecipes).toEqual([]);
  expect(result.current.recipesLoading).toBe(false);
});

it("reports a failed load and retries on reloadRecipes", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x" }, 500));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.recipesError).toBe(true));

  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  act(() => result.current.reloadRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  expect(result.current.recipesError).toBe(false);
});

it("saves an existing recipe with PATCH and never sends isPublic (F055)", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [{ ...ROW, is_public: true, share_code: "a".repeat(32) }] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));

  fetchMock.mockResolvedValueOnce(
    jsonResponse({ recipe: { ...ROW, name: "Renamed", is_public: true, share_code: "a".repeat(32) } })
  );
  let saved: Awaited<ReturnType<typeof result.current.saveRecipe>> = null;
  await act(async () => {
    saved = await result.current.saveRecipe({
      id: 3,
      name: "Renamed",
      retailPrice: 150,
      promoValue: 5,
      currency: "CAD",
      packs: [{ id: "p", setId: 7, setName: "Surging Sparks", quantity: 9 }],
    });
  });

  const [url, init] = fetchMock.mock.calls[1];
  expect(url).toBe("/api/box-recipes/3");
  expect(init.method).toBe("PATCH");
  expect(init.headers).toEqual({ "Content-Type": "application/json", "x-pokefin-request": "1" });
  expect(JSON.parse(init.body)).toEqual({
    name: "Renamed",
    retailPrice: 150,
    promoValue: 5,
    packs: [{ setId: 7, quantity: 9 }],
    currency: "CAD",
  });
  expect(saved).toMatchObject({ id: 3, shareCode: "a".repeat(32), isPublic: true });
  expect(result.current.savedRecipes[0].name).toBe("Renamed");
});

it("creates a new recipe with POST and puts it first", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));

  fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: { ...ROW, id: 4, name: "New" } }, 201));
  await act(async () => {
    await result.current.saveRecipe({
      name: "New",
      retailPrice: 1,
      promoValue: 0,
      currency: "USD",
      packs: [{ id: "p", setId: 7, setName: "x", quantity: 1 }],
    });
  });
  expect(fetchMock.mock.calls[1][0]).toBe("/api/box-recipes");
  expect(fetchMock.mock.calls[1][1].method).toBe("POST");
  expect(result.current.savedRecipes.map((r) => r.id)).toEqual([4, 3]);
});

it("returns null when a save fails", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.recipesLoading).toBe(false));
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x" }, 500));
  let saved: unknown = "unset";
  await act(async () => {
    saved = await result.current.saveRecipe({
      name: "New", retailPrice: 1, promoValue: 0, currency: "USD",
      packs: [{ id: "p", setId: 7, setName: "x", quantity: 1 }],
    });
  });
  expect(saved).toBeNull();
});

it("shares with a PATCH carrying only isPublic", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: { ...ROW, is_public: true, share_code: "b".repeat(32) } }));
  let shared: Awaited<ReturnType<typeof result.current.setRecipeSharing>> = null;
  await act(async () => {
    shared = await result.current.setRecipeSharing(3, true);
  });
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ isPublic: true });
  expect(shared).toMatchObject({ shareCode: "b".repeat(32) });
});

it("deletes and drops the row", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
  await act(async () => {
    expect(await result.current.deleteRecipe(3)).toBe(true);
  });
  expect(fetchMock.mock.calls[1]).toEqual([
    "/api/box-recipes/3",
    { method: "DELETE", headers: { "x-pokefin-request": "1" } },
  ]);
  expect(result.current.savedRecipes).toEqual([]);
});

it("turns a shared recipe into an unsaved copy in its own currency", async () => {
  mockAuth.user = null;
  mockAuth.sessionStatus = "anonymous";
  fetchSharedMock.mockResolvedValue({
    name: "Shared", retail_price: 40, promo_value: 0, packs: [{ set_id: 7, quantity: 2 }], currency: "USD",
  });
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  const recipe = await result.current.loadSharedRecipe("c".repeat(32));
  expect(recipe).toMatchObject({ name: "Shared", currency: "USD", retailPrice: 40 });
  expect(recipe?.id).toBeUndefined();
  expect(recipe?.shareCode).toBeUndefined();
  expect(recipe?.packs[0].setName).toBe("Surging Sparks");
});

it("keeps a recipe saved while the list is still loading", async () => {
  let resolveList!: (r: Response) => void;
  const saved = { ...ROW, id: 4, name: "New" };
  fetchMock
    .mockReturnValueOnce(new Promise<Response>((r) => { resolveList = r; }))
    .mockResolvedValueOnce(jsonResponse({ recipe: saved }, 201))
    .mockResolvedValue(jsonResponse({ recipes: [saved, ROW] }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await act(async () => {
    await result.current.saveRecipe({
      name: "New",
      retailPrice: 1,
      promoValue: 0,
      currency: "USD",
      packs: [{ id: "p", setId: 7, setName: "x", quantity: 1 }],
    });
  });
  // The first list request read the database before the save.
  await act(async () => resolveList(jsonResponse({ recipes: [ROW] })));
  expect(result.current.savedRecipes.map((r) => r.id)).toEqual([4, 3]);
});

it("does not bring back a deleted recipe when an older save answers late", async () => {
  let resolveSave!: (r: Response) => void;
  fetchMock
    .mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }))
    .mockReturnValueOnce(new Promise<Response>((r) => { resolveSave = r; }))
    .mockResolvedValueOnce(jsonResponse({ ok: true }));
  const { result } = renderHook(() => useBoxRecipes(NAMES));
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  await act(async () => {
    void result.current.setRecipeSharing(3, true);
    await result.current.deleteRecipe(3);
  });
  await act(async () => resolveSave(jsonResponse({ recipe: ROW })));
  expect(result.current.savedRecipes).toEqual([]);
});
