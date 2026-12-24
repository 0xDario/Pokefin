"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import { logCaughtError } from "../../../lib/logger";
import type {
  BoxRecipeRow,
  RecipeWriteBody,
  SharedRecipeRow,
} from "../../../lib/boxRecipes";
import { fetchSharedRecipe } from "../sharedRecipe";
import type { BoxRecipe, PackEntry } from "../types";

// Box recipes live behind cookie-backed route handlers. The browser Supabase
// client cannot see the HttpOnly session, so it runs as anon and RLS rejects
// it on box_recipes (review F001). eslint.config.mjs forbids importing
// app/lib/supabase in this file.
const API = "/api/box-recipes";
const READ_HEADERS = { "x-pokefin-request": "1" } as const;
const WRITE_HEADERS = {
  "Content-Type": "application/json",
  "x-pokefin-request": "1",
} as const;

// Module-level so "no rows" keeps one identity and the useMemo below holds.
const NO_ROWS: BoxRecipeRow[] = [];

function fromDbPacks(
  dbPacks: unknown,
  setNameMap: Map<number, string>
): PackEntry[] {
  // Defense-in-depth: a malformed JSONB row (or a freshly shared
  // recipe whose schema drifted) must not crash the UI. We accept
  // only entries with { set_id: positive int, quantity: 1-100000 }
  // and silently drop anything else.
  if (!Array.isArray(dbPacks)) return [];
  const out: PackEntry[] = [];
  for (const raw of dbPacks) {
    if (!raw || typeof raw !== "object") continue;
    const p = raw as { set_id?: unknown; quantity?: unknown };
    if (
      typeof p.set_id !== "number" ||
      !Number.isInteger(p.set_id) ||
      p.set_id <= 0
    ) continue;
    if (
      typeof p.quantity !== "number" ||
      !Number.isInteger(p.quantity) ||
      p.quantity < 1 ||
      p.quantity > 100_000
    ) continue;
    out.push({
      id: crypto.randomUUID(),
      setId: p.set_id,
      setName: setNameMap.get(p.set_id) || `Set #${p.set_id}`,
      quantity: p.quantity,
    });
    if (out.length >= 50) break;
  }
  return out;
}

export function rowToRecipe(
  row: BoxRecipeRow,
  setNameMap: Map<number, string>
): BoxRecipe {
  return {
    id: row.id,
    name: row.name,
    retailPrice: row.retail_price,
    promoValue: row.promo_value,
    packs: fromDbPacks(row.packs, setNameMap),
    currency: row.currency === "CAD" ? "CAD" : "USD",
    shareCode: row.share_code,
    isPublic: row.is_public,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * A shared recipe becomes an unsaved copy: no id (so "Save" creates the
 * viewer's own row instead of trying to update the owner's) and no share code.
 */
export function sharedRowToRecipe(
  row: SharedRecipeRow,
  setNameMap: Map<number, string>
): BoxRecipe {
  return {
    name: row.name,
    retailPrice: row.retail_price,
    promoValue: row.promo_value,
    packs: fromDbPacks(row.packs, setNameMap),
    currency: row.currency === "CAD" ? "CAD" : "USD",
  };
}

/** The body for POST/PATCH. Never includes isPublic: see setRecipeSharing. */
function toWriteBody(recipe: BoxRecipe): RecipeWriteBody {
  return {
    name: recipe.name,
    retailPrice: recipe.retailPrice,
    promoValue: recipe.promoValue,
    packs: recipe.packs.map((p) => ({ setId: p.setId, quantity: p.quantity })),
    currency: recipe.currency,
  };
}

async function readRecipe(res: Response): Promise<BoxRecipeRow | null> {
  if (!res.ok) {
    console.error("recipe_request_failed", { status: res.status });
    return null;
  }
  const body = (await res.json()) as { recipe?: BoxRecipeRow };
  return body.recipe ?? null;
}

interface RecipeStore {
  /** Whose rows these are; rows for any other user id are never shown. */
  ownerId: string | null;
  rows: BoxRecipeRow[];
  failed: boolean;
}

export function useBoxRecipes(setNameMap: Map<number, string>) {
  const { user, sessionStatus } = useAuth();
  const userId = sessionStatus === "authenticated" && user ? user.id : null;

  const [store, setStore] = useState<RecipeStore>({
    ownerId: null,
    rows: NO_ROWS,
    failed: false,
  });
  const [reloadKey, setReloadKey] = useState(0);
  const loadInFlight = useRef(false);
  // A save that answers after its recipe was deleted must not restore it.
  const deletedIds = useRef(new Set<number>());

  // One GET per signed-in user id (and per explicit retry). It depends on the
  // id, not on the user object or setNameMap, so the set list arriving does
  // not trigger a second fetch (review F149).
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    loadInFlight.current = true;
    (async () => {
      let loaded: BoxRecipeRow[] | null = null;
      try {
        const res = await fetch(API, { headers: READ_HEADERS, cache: "no-store" });
        if (res.ok) {
          const body = (await res.json()) as { recipes?: BoxRecipeRow[] };
          loaded = body.recipes ?? [];
        } else {
          console.error("recipes_load_failed", { status: res.status });
        }
      } catch (error) {
        logCaughtError("recipes_load_failed", error);
      }
      if (cancelled) return;
      loadInFlight.current = false;
      const rows = loaded;
      setStore((prev) =>
        rows
          ? { ownerId: userId, rows, failed: false }
          : {
              ownerId: userId,
              rows: prev.ownerId === userId ? prev.rows : NO_ROWS,
              failed: true,
            }
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, reloadKey]);

  const ownRows =
    userId !== null && store.ownerId === userId ? store.rows : NO_ROWS;

  // Set names are applied at render time, so the list shows real names as
  // soon as the set list arrives, with no refetch and no "Set #123" flash.
  const savedRecipes = useMemo(
    () => ownRows.map((row) => rowToRecipe(row, setNameMap)),
    [ownRows, setNameMap]
  );
  const recipesLoading = userId !== null && store.ownerId !== userId;
  const recipesError =
    userId !== null && store.ownerId === userId && store.failed;

  const reloadRecipes = useCallback(() => setReloadKey((k) => k + 1), []);

  // A list request still running may have read the database before this
  // change, and its answer would undo it on screen. Start it again: the
  // effect cleanup drops the old answer.
  const restartPendingLoad = useCallback(() => {
    if (loadInFlight.current) setReloadKey((k) => k + 1);
  }, []);

  const upsertRow = useCallback(
    (row: BoxRecipeRow) => {
      if (deletedIds.current.has(row.id)) return;
      setStore((prev) =>
        prev.ownerId === userId
          ? { ...prev, rows: [row, ...prev.rows.filter((r) => r.id !== row.id)] }
          : prev
      );
      restartPendingLoad();
    },
    [userId, restartPendingLoad]
  );

  const saveRecipe = useCallback(
    async (recipe: BoxRecipe): Promise<BoxRecipe | null> => {
      if (!userId) return null;
      try {
        const res = await fetch(recipe.id ? `${API}/${recipe.id}` : API, {
          method: recipe.id ? "PATCH" : "POST",
          headers: WRITE_HEADERS,
          body: JSON.stringify(toWriteBody(recipe)),
        });
        const row = await readRecipe(res);
        if (!row) return null;
        upsertRow(row);
        return rowToRecipe(row, setNameMap);
      } catch (error) {
        logCaughtError("recipe_save_failed", error);
        return null;
      }
    },
    [userId, upsertRow, setNameMap]
  );

  /**
   * Share or stop sharing a saved recipe. Sends only { isPublic }; the
   * database trigger mints or clears the share code (review F055, F131).
   */
  const setRecipeSharing = useCallback(
    async (recipeId: number, isPublic: boolean): Promise<BoxRecipe | null> => {
      if (!userId) return null;
      try {
        const res = await fetch(`${API}/${recipeId}`, {
          method: "PATCH",
          headers: WRITE_HEADERS,
          body: JSON.stringify({ isPublic } satisfies RecipeWriteBody),
        });
        const row = await readRecipe(res);
        if (!row) return null;
        upsertRow(row);
        return rowToRecipe(row, setNameMap);
      } catch (error) {
        logCaughtError("recipe_sharing_failed", error);
        return null;
      }
    },
    [userId, upsertRow, setNameMap]
  );

  const deleteRecipe = useCallback(
    async (recipeId: number): Promise<boolean> => {
      if (!userId) return false;
      try {
        const res = await fetch(`${API}/${recipeId}`, {
          method: "DELETE",
          headers: READ_HEADERS,
        });
        // 404 means it is already gone; drop it from the list either way.
        if (!res.ok && res.status !== 404) {
          console.error("recipe_delete_failed", { status: res.status });
          return false;
        }
        deletedIds.current.add(recipeId);
        setStore((prev) =>
          prev.ownerId === userId
            ? { ...prev, rows: prev.rows.filter((r) => r.id !== recipeId) }
            : prev
        );
        restartPendingLoad();
        return true;
      } catch (error) {
        logCaughtError("recipe_delete_failed", error);
        return false;
      }
    },
    [userId, restartPendingLoad]
  );

  const loadSharedRecipe = useCallback(
    async (shareCode: string): Promise<BoxRecipe | null> => {
      const row = await fetchSharedRecipe(shareCode);
      return row ? sharedRowToRecipe(row, setNameMap) : null;
    },
    [setNameMap]
  );

  return {
    savedRecipes,
    recipesLoading,
    recipesError,
    reloadRecipes,
    saveRecipe,
    setRecipeSharing,
    deleteRecipe,
    loadSharedRecipe,
  };
}
