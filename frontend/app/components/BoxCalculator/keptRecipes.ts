// Apart from recipeDraft.ts, because every page loads this for SessionCover.

/** In localStorage, for each recipe with unsaved changes: see recipeDraft.ts. */
export const DRAFT_PREFIX = "pokefin.boxDraft.";

/** Whether the calculator would show a kept recipe because this account is signed in. */
export function keepsRecipeOf(userId: string): boolean {
  const owner = `"ownerId":${JSON.stringify(userId)}`;
  try {
    return Object.entries(window.localStorage).some(
      ([key, draft]) => key.startsWith(DRAFT_PREFIX) && draft.includes(owner)
    );
  } catch {
    // Storage is blocked, and nothing was kept.
    return false;
  }
}
