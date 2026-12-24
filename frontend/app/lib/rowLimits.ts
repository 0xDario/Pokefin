import { formatInteger } from "./format";

/**
 * How much one account can store. The database enforces it (migration 0031),
 * also against requests that never pass our routes; this file only words it.
 */
export const HOLDINGS_LIMIT = 1000;
export const RECIPES_LIMIT = 100;

/** SQLSTATE program_limit_exceeded, raised by enforce_owner_row_cap(). */
export const ROW_LIMIT_CODE = "54000";

export const PORTFOLIO_FULL_MESSAGE =
  `Your portfolio is full. It can hold ${formatInteger(HOLDINGS_LIMIT)} holdings, so delete some before you add more.`;

export const RECIPES_FULL_MESSAGE =
  `You can save up to ${RECIPES_LIMIT} recipes. Delete one you no longer need, then save again.`;
