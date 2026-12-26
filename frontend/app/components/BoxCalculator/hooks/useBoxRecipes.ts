"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../../../context/AuthContext";
import { ACCOUNT_CHANGED_CODE } from "../../../lib/accountHeader";
import { AUTH_MESSAGES } from "../../../lib/authErrors";
import { logCaughtError, logHttpFailure } from "../../../lib/logger";
import { NETWORK_ERROR_MESSAGE, apiFailureMessage } from "../../../lib/userMessages";
import { withTimeLimit } from "../../../lib/requests";
import {
  RECIPE_CHANGED_CODE,
  recipeCursorQuery,
  type BoxRecipeRow,
  type RecipePage,
  type RecipeWriteBody,
  type SharedRecipeRow,
} from "../../../lib/boxRecipes";
import { fetchSharedRecipe } from "../sharedRecipe";
import type { RecipePart } from "../recipeForm";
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

/** Longer than our routes may take, so it only ends a request that got stuck. */
const REQUEST_TIMEOUT_MS = 30_000;

// Module-level so "no rows" keeps one identity and the useMemo below holds.
const NO_ROWS: BoxRecipeRow[] = [];

/**
 * Why a request did not do what was asked, with the text to show.
 * - "gone": the recipe was deleted, in another tab or on another device.
 * - "signedOut": the session ended. The page now shows the visitor signed out.
 * - "accountChanged": another account is signed in; AuthContext tells them.
 * - "failed": anything else. Trying again can help.
 */
export type RecipeFailure = {
  ok: false;
  reason: "gone" | "signedOut" | "accountChanged" | "failed";
  message: string;
};
/** Nothing was saved: `current` is newer than the version that was changed. */
export type RecipeChanged = { ok: false; reason: "changed"; message: string; current: BoxRecipe };
export type RecipeResult = { ok: true; recipe: BoxRecipe } | RecipeFailure | RecipeChanged;

export type SharedRecipeResult =
  | { status: "found"; recipe: BoxRecipe }
  | { status: "missing" }
  | { status: "failed" };

function fromDbPacks(dbPacks: unknown): PackEntry[] {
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
      quantity: p.quantity,
    });
    if (out.length >= 50) break;
  }
  return out;
}

export function rowToRecipe(row: BoxRecipeRow): BoxRecipe {
  return {
    id: row.id,
    name: row.name,
    retailPrice: row.retail_price,
    promoValue: row.promo_value,
    packs: fromDbPacks(row.packs),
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
export function sharedRowToRecipe(row: SharedRecipeRow): BoxRecipe {
  return {
    name: row.name,
    retailPrice: row.retail_price,
    promoValue: row.promo_value,
    packs: fromDbPacks(row.packs),
    currency: row.currency === "CAD" ? "CAD" : "USD",
  };
}

const ALL_PARTS: readonly RecipePart[] = ["name", "packs", "amounts"];

/** The body for POST/PATCH. Never includes isPublic: see setRecipeSharing. */
function toWriteBody(recipe: BoxRecipe, parts = ALL_PARTS): RecipeWriteBody {
  return {
    updatedAt: recipe.updatedAt ?? null,
    ...(parts.includes("name") && { name: recipe.name }),
    ...(parts.includes("packs") && {
      packs: recipe.packs.map((p) => ({ setId: p.setId, quantity: p.quantity })),
    }),
    ...(parts.includes("amounts") && {
      retailPrice: recipe.retailPrice,
      promoValue: recipe.promoValue,
      currency: recipe.currency,
    }),
  };
}

/** One page of the list, or null when it could not be read. `refusal`: because of the session. */
type ListAnswer = { page: RecipePage | null; refusal?: "signedOut" | "accountChanged" };

type Refusal = { error?: unknown; code?: unknown; recipe?: BoxRecipeRow };

/** The body of a refusal. Empty when it is not one of our answers. */
async function readRefusal(res: Response): Promise<Refusal> {
  const body = (await res.json().catch(() => null)) as Refusal | null;
  return body ?? {};
}

/** The account holds as many recipes as it can (migration 0031). The server words it. */
const RECIPE_LIMIT_CODE = "recipeLimit";

interface RecipeStore {
  /** Whose rows these are; rows for any other user id are never shown. */
  ownerId: string | null;
  rows: BoxRecipeRow[];
  /** How many older recipes the server has after these. */
  remaining: number;
  failed: boolean;
}

const EMPTY_STORE: RecipeStore = { ownerId: null, rows: NO_ROWS, remaining: 0, failed: false };

export function useBoxRecipes() {
  const { user, sessionStatus, accountHeaders, accountChanged, refreshSession, sessionEnded } =
    useAuth();
  const userId = sessionStatus === "authenticated" && user ? user.id : null;

  const [store, setStore] = useState<RecipeStore>(EMPTY_STORE);
  const [reloadKey, setReloadKey] = useState(0);
  const loadInFlight = useRef(false);
  const [more, setMore] = useState<"idle" | "loading" | "failed">("idle");
  // A save that answers after its recipe was deleted must not restore it.
  const deletedIds = useRef(new Set<number>());

  /** Let the rest of the site show what the server just said about the session. */
  const reportRefusal = useCallback(
    (refusal: "signedOut" | "accountChanged") => {
      if (refusal === "accountChanged") accountChanged();
      else void refreshSession();
    },
    [accountChanged, refreshSession]
  );

  const fetchPage = useCallback(
    async (after?: BoxRecipeRow): Promise<ListAnswer> => {
      const url = after ? `${API}?${recipeCursorQuery(after)}` : API;
      try {
        return await withTimeLimit(REQUEST_TIMEOUT_MS, async (signal): Promise<ListAnswer> => {
          const res = await fetch(url, {
            headers: { ...READ_HEADERS, ...accountHeaders() },
            cache: "no-store",
            signal,
          });
          if (res.ok) {
            const body = (await res.json()) as Partial<RecipePage>;
            return { page: { recipes: body.recipes ?? [], remaining: body.remaining ?? 0 } };
          }
          logHttpFailure("recipes_load_failed", res.status);
          if (res.status === 401) return { page: null, refusal: "signedOut" };
          const { code } = await readRefusal(res);
          return { page: null, refusal: code === ACCOUNT_CHANGED_CODE ? code : undefined };
        });
      } catch (error) {
        logCaughtError("recipes_load_failed", error);
        return { page: null };
      }
    },
    [accountHeaders]
  );

  // One GET per signed-in user id (and per explicit retry). It depends on the
  // id, not on the user object, so a new object for the same person does not
  // trigger a second fetch (review F149).
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    loadInFlight.current = true;
    (async () => {
      const { page, refusal } = await fetchPage();
      if (cancelled) return;
      loadInFlight.current = false;
      if (refusal) reportRefusal(refusal);
      setMore("idle");
      setStore((prev) =>
        page
          ? { ownerId: userId, rows: page.recipes, remaining: page.remaining, failed: false }
          : prev.ownerId === userId
            ? { ...prev, failed: true }
            : { ...EMPTY_STORE, ownerId: userId, failed: true }
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [userId, reloadKey, fetchPage, reportRefusal]);

  const isOwn = userId !== null && store.ownerId === userId;
  const ownRows = isOwn ? store.rows : NO_ROWS;
  const savedRecipes = useMemo(() => ownRows.map(rowToRecipe), [ownRows]);

  const reloadRecipes = useCallback(() => setReloadKey((k) => k + 1), []);

  // A list request still running may have read the database before this
  // change, and its answer would undo it on screen. Start it again: the
  // effect cleanup drops the old answer.
  const restartPendingLoad = useCallback(() => {
    if (loadInFlight.current) setReloadKey((k) => k + 1);
  }, []);

  const loadMoreRecipes = useCallback(async () => {
    if (!isOwn || more === "loading") return;
    setMore("loading");
    const { page, refusal } = await fetchPage(ownRows.at(-1));
    if (refusal) reportRefusal(refusal);
    setMore(page ? "idle" : "failed");
    if (!page) return;
    setStore((prev) => {
      if (prev.ownerId !== userId) return prev;
      const known = new Set(prev.rows.map((row) => row.id));
      const added = page.recipes.filter(
        (row) => !known.has(row.id) && !deletedIds.current.has(row.id)
      );
      return { ...prev, rows: [...prev.rows, ...added], remaining: page.remaining };
    });
  }, [isOwn, more, ownRows, userId, fetchPage, reportRefusal]);

  const upsertRow = useCallback(
    (row: BoxRecipeRow, created: boolean) => {
      if (deletedIds.current.has(row.id)) return;
      setStore((prev) => {
        if (prev.ownerId !== userId) return prev;
        const others = prev.rows.filter((r) => r.id !== row.id);
        // Changed, but not listed yet: it was one of the older ones.
        const wasRemaining = !created && others.length === prev.rows.length;
        return {
          ...prev,
          rows: [row, ...others],
          remaining: Math.max(0, prev.remaining - (wasRemaining ? 1 : 0)),
        };
      });
      restartPendingLoad();
    },
    [userId, restartPendingLoad]
  );

  const dropRow = useCallback(
    (recipeId: number) => {
      deletedIds.current.add(recipeId);
      setStore((prev) =>
        prev.ownerId === userId
          ? { ...prev, rows: prev.rows.filter((r) => r.id !== recipeId) }
          : prev
      );
      restartPendingLoad();
    },
    [userId, restartPendingLoad]
  );

  /** Send one change. Never repeated by itself: the visitor decides that. */
  const send = useCallback(
    async <T>(
      path: string,
      init: { method: string; headers: Record<string, string>; body?: string },
      label: string,
      fallback: string
    ): Promise<{ ok: true; body: T } | RecipeFailure | RecipeChanged> => {
      const signedOut = {
        ok: false,
        reason: "signedOut",
        message: AUTH_MESSAGES.sessionExpired,
      } as const;
      if (!userId) return signedOut;
      let status: number;
      let refusal: Refusal;
      try {
        const answer = await withTimeLimit(REQUEST_TIMEOUT_MS, async (signal) => {
          const headers = { ...init.headers, ...accountHeaders() };
          const res = await fetch(path, { ...init, headers, signal });
          return res.ok
            ? { ok: true as const, body: (await res.json()) as T }
            : { ok: false as const, status: res.status, refusal: await readRefusal(res) };
        });
        if (answer.ok) return answer;
        ({ status, refusal } = answer);
      } catch (error) {
        // No answer in time, or the connection broke off, perhaps in the middle of it.
        logCaughtError(label, error);
        return { ok: false, reason: "failed", message: NETWORK_ERROR_MESSAGE };
      }
      if (refusal.code === RECIPE_CHANGED_CODE && refusal.recipe) {
        // What a POST finds is new to the list, or the visitor's own shared recipe.
        upsertRow(refusal.recipe, init.method === "POST" && refusal.recipe.share_code === null);
        return {
          ok: false,
          reason: "changed",
          message: "It was changed in another tab or on another device.",
          current: rowToRecipe(refusal.recipe),
        };
      }
      logHttpFailure(label, status);
      if (status === 401) {
        // The login form then says that nothing was changed.
        sessionEnded();
        return signedOut;
      }
      if (refusal.code === ACCOUNT_CHANGED_CODE) {
        accountChanged();
        return { ok: false, reason: "accountChanged", message: AUTH_MESSAGES.accountChanged };
      }
      return {
        ok: false,
        reason: status === 404 ? "gone" : "failed",
        message:
          refusal.code === RECIPE_LIMIT_CODE && typeof refusal.error === "string"
            ? refusal.error
            : apiFailureMessage(status, fallback),
      };
    },
    [userId, accountHeaders, accountChanged, sessionEnded, upsertRow]
  );

  /** POST or PATCH a recipe and put the answer in the list. */
  const write = useCallback(
    async (
      recipeId: number | undefined,
      body: RecipeWriteBody,
      label: string,
      fallback: string
    ): Promise<RecipeResult> => {
      const isNew = recipeId === undefined;
      const answer = await send<{ recipe: BoxRecipeRow }>(
        isNew ? API : `${API}/${recipeId}`,
        {
          method: isNew ? "POST" : "PATCH",
          headers: WRITE_HEADERS,
          body: JSON.stringify(body),
        },
        label,
        fallback
      );
      if (answer.ok) {
        upsertRow(answer.body.recipe, isNew);
        return { ok: true, recipe: rowToRecipe(answer.body.recipe) };
      }
      if (answer.reason === "gone" && !isNew) dropRow(recipeId);
      return answer;
    },
    [send, upsertRow, dropRow]
  );

  /**
   * `saveKey` names a new recipe, so that saving it again after a lost answer
   * makes no copy. Of a saved one only `parts` are written, on top of the
   * version that `recipe.updatedAt` names. All of them when none is given:
   * "Update" without a change still finds out what became of the recipe.
   * `sharedCode`: the link that a new recipe started from. The answer is
   * "changed" when the recipe behind it is the visitor's own.
   */
  const saveRecipe = useCallback(
    (
      recipe: BoxRecipe,
      saveKey?: string,
      parts: RecipePart[] = [],
      sharedCode: string | null = null
    ): Promise<RecipeResult> =>
      write(
        recipe.id,
        recipe.id === undefined
          ? {
              ...toWriteBody(recipe),
              idempotencyKey: saveKey,
              ...(sharedCode !== null && { sharedCode }),
            }
          : toWriteBody(recipe, parts.length > 0 ? parts : ALL_PARTS),
        "recipe_save_failed",
        "We couldn't save this recipe. Please try again."
      ),
    [write]
  );

  /**
   * Share or stop sharing a saved recipe. Sends only { isPublic }; the
   * database trigger mints or clears the share code (review F055, F131).
   */
  const setRecipeSharing = useCallback(
    (recipeId: number, isPublic: boolean): Promise<RecipeResult> =>
      write(
        recipeId,
        { isPublic },
        "recipe_sharing_failed",
        "Could not update sharing. Please try again."
      ),
    [write]
  );

  const deleteRecipe = useCallback(
    async (recipeId: number): Promise<{ ok: true } | RecipeFailure | RecipeChanged> => {
      const answer = await send(
        `${API}/${recipeId}`,
        { method: "DELETE", headers: READ_HEADERS },
        "recipe_delete_failed",
        "Could not delete this recipe. Please try again."
      );
      // "gone" means somebody was first; drop it from the list either way.
      if (!answer.ok && answer.reason !== "gone") return answer;
      dropRow(recipeId);
      return { ok: true };
    },
    [send, dropRow]
  );

  const loadSharedRecipe = useCallback(
    async (shareCode: string): Promise<SharedRecipeResult> => {
      const answer = await fetchSharedRecipe(shareCode);
      return answer.status === "found"
        ? { status: "found", recipe: sharedRowToRecipe(answer.row) }
        : answer;
    },
    []
  );

  return {
    savedRecipes,
    /** How many older recipes are not in savedRecipes yet. */
    remainingRecipes: isOwn ? store.remaining : 0,
    recipesLoading: userId !== null && !isOwn,
    recipesError: isOwn && store.failed,
    reloadRecipes,
    loadMoreRecipes,
    loadingMore: more === "loading",
    loadMoreFailed: more === "failed",
    saveRecipe,
    setRecipeSharing,
    deleteRecipe,
    loadSharedRecipe,
  };
}
