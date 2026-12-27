/** A script that the page loads later did not arrive. Nothing was asked of the database. */
export class ScriptNotLoadedError extends Error {
  /**
   * It failed before as well. After a release the old script is gone for good,
   * and only the new version of the page knows the new one. Once is no proof:
   * the connection may have dropped for a moment.
   */
  readonly reloadNeeded: boolean;
  constructor(cause: unknown, reloadNeeded: boolean) {
    super(cause instanceof Error ? cause.message : "script not loaded", { cause });
    this.name = "ScriptNotLoadedError";
    this.reloadNeeded = reloadNeeded;
  }
}

/** Offer to reload the page instead of another try, which cannot work. */
export const isReloadNeeded = (error: unknown): boolean =>
  error instanceof ScriptNotLoadedError && error.reloadNeeded;
