import { act, renderHook, waitFor } from "@testing-library/react";
import { useBoxRecipes } from "../hooks/useBoxRecipes";
import { fetchSharedRecipe } from "../sharedRecipe";
import type { BoxRecipe } from "../types";

const mockAuth: {
  user: { id: string } | null;
  sessionStatus: "unknown" | "anonymous" | "authenticated";
  accountHeaders: () => Record<string, string>;
  accountChanged: jest.Mock;
  refreshSession: jest.Mock;
  sessionEnded: jest.Mock;
} = {
  user: { id: "u1" },
  sessionStatus: "authenticated",
  accountHeaders: () => ({ "x-pokefin-account": mockAuth.user?.id ?? "" }),
  accountChanged: jest.fn(),
  refreshSession: jest.fn(async () => {}),
  sessionEnded: jest.fn(),
};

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
const PACKS = [{ id: "p", setId: 7, quantity: 1 }];

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
  mockAuth.user = { id: "u1" };
  mockAuth.sessionStatus = "authenticated";
  mockAuth.accountChanged.mockClear();
  mockAuth.refreshSession.mockClear();
  mockAuth.sessionEnded.mockClear();
  jest.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it("fetches the list once per visitor, for the account the page shows (F149)", async () => {
  fetchMock.mockResolvedValue(jsonResponse({ recipes: [ROW], remaining: 0 }));
  const { result, rerender } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  expect(result.current.savedRecipes[0].packs).toMatchObject([{ setId: 7, quantity: 9 }]);
  expect(result.current.savedRecipes[0].currency).toBe("CAD");
  mockAuth.user = { id: "u1" }; // a new object for the same person
  rerender();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/box-recipes",
    expect.objectContaining({
      headers: { "x-pokefin-request": "1", "x-pokefin-account": "u1" },
    })
  );
});

it("does not fetch for an anonymous or unknown session", () => {
  mockAuth.user = null;
  mockAuth.sessionStatus = "anonymous";
  const { result } = renderHook(() => useBoxRecipes());
  expect(fetchMock).not.toHaveBeenCalled();
  expect(result.current.savedRecipes).toEqual([]);
  expect(result.current.recipesLoading).toBe(false);
});

it("reports a failed load and retries on reloadRecipes", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x" }, 500));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.recipesError).toBe(true));

  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  act(() => result.current.reloadRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  expect(result.current.recipesError).toBe(false);
});

it("saves an existing recipe with PATCH and never sends isPublic (F055)", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [{ ...ROW, is_public: true, share_code: "a".repeat(32) }] }));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));

  fetchMock.mockResolvedValueOnce(
    jsonResponse({ recipe: { ...ROW, name: "Renamed", is_public: true, share_code: "a".repeat(32) } })
  );
  let saved: Awaited<ReturnType<typeof result.current.saveRecipe>> | undefined;
  await act(async () => {
    saved = await result.current.saveRecipe({
      id: 3,
      updatedAt: ROW.updated_at,
      name: "Renamed",
      retailPrice: 150,
      promoValue: 5,
      currency: "CAD",
      packs: [{ id: "p", setId: 7, quantity: 9 }],
    });
  });

  const [url, init] = fetchMock.mock.calls[1];
  expect(url).toBe("/api/box-recipes/3");
  expect(init.method).toBe("PATCH");
  expect(init.headers).toEqual({
    "Content-Type": "application/json",
    "x-pokefin-request": "1",
    "x-pokefin-account": "u1",
  });
  expect(JSON.parse(init.body)).toEqual({
    updatedAt: ROW.updated_at,
    name: "Renamed",
    retailPrice: 150,
    promoValue: 5,
    packs: [{ setId: 7, quantity: 9 }],
    currency: "CAD",
  });
  expect(saved).toMatchObject({
    ok: true,
    recipe: { id: 3, shareCode: "a".repeat(32), isPublic: true },
  });
  expect(result.current.savedRecipes[0].name).toBe("Renamed");
});

const NEW: BoxRecipe = { name: "New", retailPrice: 1, promoValue: 0, currency: "USD", packs: PACKS };

/** The hook with these recipes listed. */
async function listed(recipes: object[], remaining = 0) {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes, remaining }));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.recipesLoading).toBe(false));
  return result;
}

it("creates a new recipe with POST and puts it first", async () => {
  const result = await listed([ROW]);
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: { ...ROW, id: 4, name: "New" } }, 201));
  await act(async () => {
    await result.current.saveRecipe(NEW, "a-key");
  });
  expect(fetchMock.mock.calls[1][0]).toBe("/api/box-recipes");
  expect(fetchMock.mock.calls[1][1].method).toBe("POST");
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ idempotencyKey: "a-key" });
  expect(result.current.savedRecipes.map((r) => r.id)).toEqual([4, 3]);
});

it("sends only what was changed, and the amounts with their currency", async () => {
  const result = await listed([ROW]);
  const bodies = [];
  for (const parts of [["name"], ["packs"], ["amounts"]] as const) {
    fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: ROW }));
    await act(async () => {
      await result.current.saveRecipe({ ...NEW, id: 3, updatedAt: "v1" }, undefined, [...parts]);
    });
    bodies.push(JSON.parse(fetchMock.mock.calls.at(-1)[1].body));
  }
  expect(bodies).toEqual([
    { updatedAt: "v1", name: "New" },
    { updatedAt: "v1", packs: [{ setId: 7, quantity: 1 }] },
    { updatedAt: "v1", retailPrice: 1, promoValue: 0, currency: "USD" },
  ]);
});

it("hands over the newer version when the recipe has changed since, and lists it", async () => {
  const result = await listed([{ ...ROW, id: 4 }, ROW]);
  const recipe = { ...ROW, name: "Theirs", updated_at: "2026-09-01T00:01:00Z" };
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x", code: "recipeChanged", recipe }, 409));
  await act(async () => {
    expect(await result.current.saveRecipe({ ...NEW, id: 3 })).toMatchObject({
      ok: false,
      reason: "changed",
      current: { id: 3, name: "Theirs", updatedAt: recipe.updated_at },
    });
  });
  expect(result.current.savedRecipes.map((r) => r.name)).toEqual(["Theirs", "ETB"]);
  expect(mockAuth.accountChanged).not.toHaveBeenCalled();
});

it("names the share link that a new recipe started from, and counts the visitor's own only once", async () => {
  // One of two is listed. The shared one is the other.
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [{ ...ROW, id: 4 }], remaining: 1 }));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.recipesLoading).toBe(false));
  const recipe = { ...ROW, share_code: "c".repeat(32), is_public: true };
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x", code: "recipeChanged", recipe }, 409));
  await act(async () => {
    expect(await result.current.saveRecipe(NEW, "a-key", [], "c".repeat(32))).toMatchObject({
      reason: "changed",
      current: { id: 3, shareCode: "c".repeat(32) },
    });
  });
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ sharedCode: "c".repeat(32) });
  expect(result.current.savedRecipes.map((r) => r.id)).toEqual([3, 4]);
  expect(result.current.remainingRecipes).toBe(0);
});

describe("a request that never gets an answer (badnetwork-3)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());
  const never = (_url: string, { signal }: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });

  it("ends the loading of the list with an error that can be tried again", async () => {
    fetchMock.mockImplementationOnce(never);
    const { result } = renderHook(() => useBoxRecipes());
    await act(async () => jest.advanceTimersByTimeAsync(29_000));
    expect(result.current.recipesLoading).toBe(true);
    await act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(result.current.recipesError).toBe(true);
    expect(result.current.recipesLoading).toBe(false);
  });

  it("ends a save, a sharing change and a deletion, also when the body stalls", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
    const { result } = renderHook(() => useBoxRecipes());
    await act(async () => {});
    const stalledBody = async (url: string, init: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => never(url, init),
    });
    for (const [answer, change] of [
      [never, () => result.current.saveRecipe(NEW)],
      [stalledBody, () => result.current.saveRecipe(NEW)],
      [never, () => result.current.setRecipeSharing(3, true)],
      [never, () => result.current.deleteRecipe(3)],
    ] as const) {
      fetchMock.mockImplementationOnce(answer);
      let ended: unknown = null;
      await act(async () => {
        void change().then((value) => (ended = value));
        await jest.advanceTimersByTimeAsync(31_000);
      });
      expect(ended).toMatchObject({
        ok: false,
        reason: "failed",
        message: expect.stringContaining("We couldn't reach Pokéfin."),
      });
    }
    // One request each, and nothing is taken off the list.
    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(result.current.savedRecipes).toHaveLength(1);
  });
});

it.each([
  ["the server fails", () => jsonResponse({ error: "x" }, 500), "failed", "We couldn't save this recipe. Please try again."],
  ["the rate limit is reached", () => jsonResponse({ code: "rateLimited" }, 429), "failed", "Too many attempts. Please wait a minute and try again."],
  ["the account is full", () => jsonResponse({ error: "You can save up to 100 recipes.", code: "recipeLimit" }, 400), "failed", "You can save up to 100 recipes."],
  ["the recipe is gone", () => jsonResponse({ error: "x" }, 404), "gone", expect.any(String)],
])("says why a save failed when %s (box-10)", async (_when, answer, reason, message) => {
  const result = await listed([]);
  fetchMock.mockResolvedValueOnce(answer());
  await act(async () => {
    expect(await result.current.saveRecipe(NEW)).toEqual({ ok: false, reason, message });
  });
});

it("says so when the connection breaks, also in the middle of the answer", async () => {
  const result = await listed([]);
  fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  fetchMock.mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: () => Promise.reject(new TypeError("network error")),
  });
  for (let i = 0; i < 2; i += 1) {
    await act(async () => {
      expect(await result.current.saveRecipe(NEW)).toMatchObject({
        reason: "failed",
        message: expect.stringContaining("We couldn't reach Pokéfin."),
      });
    });
  }
  // One request each: a write is never repeated by itself.
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("lets the site know when a request finds the session ended or changed", async () => {
  const result = await listed([ROW]);
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));
  await act(async () => {
    expect(await result.current.saveRecipe(NEW)).toMatchObject({ reason: "signedOut" });
  });
  // The login form then says that nothing was changed.
  expect(mockAuth.sessionEnded).toHaveBeenCalledTimes(1);
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x", code: "accountChanged" }, 409));
  await act(async () => {
    expect(await result.current.deleteRecipe(3)).toMatchObject({ reason: "accountChanged" });
  });
  expect(mockAuth.accountChanged).toHaveBeenCalledTimes(1);
  expect(result.current.savedRecipes).toHaveLength(1);
});

it("drops a recipe from the list when a save finds it deleted elsewhere", async () => {
  const result = await listed([ROW]);
  fetchMock.mockResolvedValueOnce(jsonResponse({ error: "Recipe not found" }, 404));
  await act(async () => {
    await result.current.saveRecipe({ ...NEW, id: 3 });
  });
  expect(result.current.savedRecipes).toEqual([]);
});

describe("more recipes than one answer holds (box-14)", () => {
  const row = (id: number) => ({ ...ROW, id, updated_at: `2026-09-01T00:00:0${id}.5+00:00` });

  it("asks for the ones after the last, and keeps the count right", async () => {
    const result = await listed([row(5), row(4)], 3);
    expect(result.current.remainingRecipes).toBe(3);
    fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [row(3), row(2)], remaining: 1 }));
    await act(async () => result.current.loadMoreRecipes());
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/api/box-recipes?before=2026-09-01T00%3A00%3A04.5%2B00%3A00&beforeId=4"
    );
    expect(result.current.savedRecipes.map((r) => r.id)).toEqual([5, 4, 3, 2]);
    expect(result.current.remainingRecipes).toBe(1);

    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
    await act(async () => {
      await result.current.deleteRecipe(4);
    });
    expect(result.current.savedRecipes.length + result.current.remainingRecipes).toBe(4);
    // An older one that is not listed yet was changed: it moves to the top.
    fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: row(1) }));
    await act(async () => {
      await result.current.saveRecipe({ ...NEW, id: 1 });
    });
    expect(result.current.savedRecipes.map((r) => r.id)).toEqual([1, 5, 3, 2]);
    expect(result.current.remainingRecipes).toBe(0);
  });

  it("says when they could not be loaded, and keeps the list", async () => {
    const result = await listed([row(5)], 1);
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "x" }, 500));
    await act(async () => result.current.loadMoreRecipes());
    expect(result.current.loadMoreFailed).toBe(true);
    expect(result.current.savedRecipes).toHaveLength(1);
    fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [row(4)], remaining: 0 }));
    await act(async () => result.current.loadMoreRecipes());
    expect(result.current.loadMoreFailed).toBe(false);
    expect(result.current.savedRecipes).toHaveLength(2);
  });
});

it("shares with a PATCH carrying only isPublic", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipe: { ...ROW, is_public: true, share_code: "b".repeat(32) } }));
  let shared: Awaited<ReturnType<typeof result.current.setRecipeSharing>> | undefined;
  await act(async () => {
    shared = await result.current.setRecipeSharing(3, true);
  });
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ isPublic: true });
  expect(shared).toMatchObject({ ok: true, recipe: { shareCode: "b".repeat(32) } });
});

it("deletes and drops the row", async () => {
  fetchMock.mockResolvedValueOnce(jsonResponse({ recipes: [ROW] }));
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true }));
  await act(async () => {
    expect(await result.current.deleteRecipe(3)).toEqual({ ok: true });
  });
  expect(fetchMock.mock.calls[1]).toEqual([
    "/api/box-recipes/3",
    expect.objectContaining({
      method: "DELETE",
      headers: { "x-pokefin-request": "1", "x-pokefin-account": "u1" },
    }),
  ]);
  expect(result.current.savedRecipes).toEqual([]);
});

it("turns a shared recipe into an unsaved copy in its own currency", async () => {
  mockAuth.user = null;
  mockAuth.sessionStatus = "anonymous";
  fetchSharedMock.mockResolvedValue({
    status: "found",
    row: { name: "Shared", retail_price: 40, promo_value: 0, packs: [{ set_id: 7, quantity: 2 }], currency: "USD" },
  });
  const { result } = renderHook(() => useBoxRecipes());
  const answer = await result.current.loadSharedRecipe("c".repeat(32));
  if (answer.status !== "found") throw new Error("expected a recipe");
  expect(answer.recipe).toMatchObject({ name: "Shared", currency: "USD", retailPrice: 40 });
  expect(answer.recipe.id).toBeUndefined();
  expect(answer.recipe.shareCode).toBeUndefined();
  expect(answer.recipe.packs).toMatchObject([{ setId: 7, quantity: 2 }]);
});

it.each(["missing", "failed"] as const)("passes on that a shared recipe is %s", async (status) => {
  fetchSharedMock.mockResolvedValue({ status });
  const { result } = renderHook(() => useBoxRecipes());
  expect(await result.current.loadSharedRecipe("c".repeat(32))).toEqual({ status });
});

it("keeps a recipe saved while the list is still loading", async () => {
  let resolveList!: (r: Response) => void;
  const saved = { ...ROW, id: 4, name: "New" };
  fetchMock
    .mockReturnValueOnce(new Promise<Response>((r) => { resolveList = r; }))
    .mockResolvedValueOnce(jsonResponse({ recipe: saved }, 201))
    .mockResolvedValue(jsonResponse({ recipes: [saved, ROW] }));
  const { result } = renderHook(() => useBoxRecipes());
  await act(async () => {
    await result.current.saveRecipe(NEW);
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
  const { result } = renderHook(() => useBoxRecipes());
  await waitFor(() => expect(result.current.savedRecipes).toHaveLength(1));
  await act(async () => {
    void result.current.setRecipeSharing(3, true);
    await result.current.deleteRecipe(3);
  });
  await act(async () => resolveSave(jsonResponse({ recipe: ROW })));
  expect(result.current.savedRecipes).toEqual([]);
});
