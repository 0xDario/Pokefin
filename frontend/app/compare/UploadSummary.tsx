"use client";

import { formatInteger } from "../lib/format";
import type { ComparisonRow, RowStatus } from "./compareMath";
import type { SellerSession } from "./sellerSession";

/** `one`: the label for a single row, when it is another one. */
const LABELS: ReadonlyArray<[status: RowStatus, label: string, one?: string]> = [
  ["compared", "compared"],
  ["check", "need your check", "needs your check"],
  ["noMarketPrice", "without a current market price"],
  ["noStorePrice", "without a price we can read"],
  ["leftOut", "left out by you"],
  ["unmatched", "not matched to a product"],
];

/** Accounts for every row of the uploaded file. */
export default function UploadSummary({
  upload,
  rows,
  onShowNotCompared,
}: {
  upload: NonNullable<SellerSession["upload"]>;
  rows: ComparisonRow[];
  onShowNotCompared: () => void;
}) {
  const count = (status: RowStatus) => rows.filter((row) => row.status === status).length;
  const parts = LABELS.map(([status, label, one = label]) => {
    const value = count(status);
    return { status, label: value === 1 ? one : label, value };
  }).filter(({ value, status }) => value > 0 || status === "compared");
  const notCompared = rows.length - count("compared");
  const badCosts = rows.filter((row) => row.row.unreadableCost !== undefined);
  const plural = (n: number, noun: string) => `${formatInteger(n)} ${noun}${n === 1 ? "" : "s"}`;

  return (
    <div role="status" className="mt-4 space-y-2 border-t border-slate-200 pt-4 text-sm text-slate-700">
      <p>
        We read {plural(rows.length, "product row")}:{" "}
        {parts.map(({ status, label, value }, i) => (
          <span key={status}>
            {i > 0 && ", "}
            <strong className="font-semibold text-slate-900">{formatInteger(value)}</strong> {label}
          </span>
        ))}
        .{" "}
        {notCompared > 0 && (
          <button
            type="button"
            onClick={onShowNotCompared}
            className="font-semibold text-[var(--pf-pokeblue)] underline underline-offset-2 hover:no-underline"
          >
            {notCompared === 1 ? "See the row that is not compared" : `See the ${formatInteger(notCompared)} rows that are not compared`}
          </button>
        )}
      </p>
      {upload.pictureRows > 0 && (
        <p className="text-xs text-slate-600">
          {plural(upload.pictureRows, "more row")} only {upload.pictureRows === 1 ? "holds an" : "hold"} extra
          product {upload.pictureRows === 1 ? "picture" : "pictures"}.
        </p>
      )}
      {badCosts.length > 0 && (
        <p className="text-xs font-medium text-amber-800">
          We could not read the cost in {badCosts.length === 1 ? "row" : "rows"}{" "}
          {badCosts.slice(0, 10).map((row) => row.line).join(", ")}
          {badCosts.length > 10 && ` and ${formatInteger(badCosts.length - 10)} more`}
          {badCosts.length > 1 ? ", for example " : ": "}
          &quot;{badCosts[0].row.unreadableCost}&quot;. Write it like 1299.99, in Canadian dollars.
        </p>
      )}
    </div>
  );
}
