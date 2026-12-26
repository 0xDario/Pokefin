"use client";

import { memo, useMemo, type ReactNode } from "react";
import {
  compareSortValues,
  type SortDirection,
  type SortValue,
  type StringComparator,
} from "../../lib/sorting";

export type SortState<K extends string> = { key: K; direction: SortDirection };

export interface SortableColumn<Row, K extends string> {
  /** Unique within the table. Used as the React key. */
  id: string;
  label: string;
  /** Omit for a column that cannot be sorted; its header is a plain label. */
  sortKey?: K;
  /** Default "left". */
  align?: "left" | "right";
  /** The column that names the row, so a screen reader says it with every other cell. */
  rowHeader?: boolean;
  /**
   * Width class for the <col> (the table is table-fixed). Omit on exactly
   * one column, usually the title, so it takes the remaining width.
   */
  widthClassName?: string;
  /** Full className of each body cell. */
  cellClassName: string;
  cell: (row: Row) => ReactNode;
  /** Optional title attribute of each body cell (hover text). */
  cellTitle?: (row: Row) => string | undefined;
}

export interface SortableTableProps<Row, K extends string> {
  /** Screen-reader caption. */
  caption: string;
  rows: readonly Row[];
  columns: readonly SortableColumn<Row, K>[];
  sort: SortState<K>;
  onSortChange: (next: SortState<K>) => void;
  /** The value a column sorts by. null (and NaN) sort last in both directions. */
  sortValue: (row: Row, key: K) => SortValue;
  rowKey: (row: Row) => string;
  emptyMessage: string;
  /** How string cells order. Default: plain localeCompare. */
  compareStrings?: StringComparator;
  /** Minimum table width class so narrow screens scroll instead of crushing columns. */
  minWidthClassName?: string;
}

type SortButtonProps<K extends string> = {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onSortChange: (next: SortState<K>) => void;
  align?: "left" | "right";
};

/**
 * Column header button. A new column starts ascending; clicking the active
 * column flips its direction.
 */
export function SortButton<K extends string>({
  label,
  sortKey,
  sort,
  onSortChange,
  align = "left",
}: SortButtonProps<K>) {
  const isActive = sort.key === sortKey;
  const indicator = isActive ? (sort.direction === "asc" ? "▲" : "▼") : "↕";

  const handleClick = () => {
    onSortChange(
      isActive
        ? { key: sortKey, direction: sort.direction === "asc" ? "desc" : "asc" }
        : { key: sortKey, direction: "asc" }
    );
  };

  const alignment = align === "right" ? "justify-end text-right" : "justify-start";

  // Chromium repeats a table's head on each printed page, but not the buttons in it.
  return (
    <button
      type="button"
      onClick={handleClick}
      className={`flex w-full items-center gap-1 text-xs font-semibold uppercase tracking-wide text-slate-600 hover:text-slate-900 print:contents ${alignment}`}
    >
      <span>{label}</span>
      <span aria-hidden="true" className={`text-[10px] ${isActive ? "print:ml-1" : "print:hidden"}`}>
        {indicator}
      </span>
    </button>
  );
}

type SortableTableRowProps<Row, K extends string> = {
  row: Row;
  columns: readonly SortableColumn<Row, K>[];
};

function SortableTableRowImpl<Row, K extends string>({
  row,
  columns,
}: SortableTableRowProps<Row, K>) {
  return (
    <tr className="rounded-xl bg-slate-50/80 shadow-sm ring-1 ring-slate-200/60 transition hover:bg-white print:break-inside-avoid">
      {columns.map((column) =>
        column.rowHeader ? (
          <th
            key={column.id}
            scope="row"
            className={`text-left font-normal ${column.cellClassName}`}
            title={column.cellTitle?.(row)}
          >
            {column.cell(row)}
          </th>
        ) : (
          <td key={column.id} className={column.cellClassName} title={column.cellTitle?.(row)}>
            {column.cell(row)}
          </td>
        )
      )}
    </tr>
  );
}

/**
 * One body row, memoised (F074). When the search narrows or widens, rows that
 * stay keep the same object (filterComparisonRows uses Array.filter) and the
 * same memoised `columns`, so React skips them and only adds or removes the
 * rows that changed. Re-sorting moves rows without re-rendering them.
 */
const SortableTableRow = memo(SortableTableRowImpl) as typeof SortableTableRowImpl;

function SortableTableImpl<Row, K extends string>({
  caption,
  rows,
  columns,
  sort,
  onSortChange,
  sortValue,
  rowKey,
  emptyMessage,
  compareStrings,
  minWidthClassName = "",
}: SortableTableProps<Row, K>) {
  const sortedRows = useMemo(() => {
    const copy = [...rows];
    copy.sort((a, b) =>
      compareSortValues(
        sortValue(a, sort.key),
        sortValue(b, sort.key),
        sort.direction,
        compareStrings
      )
    );
    return copy;
  }, [rows, sort, sortValue, compareStrings]);

  return (
    <div className="@container overflow-x-auto print:overflow-visible">
      <table
        className={`w-full table-fixed border-separate border-spacing-y-2 text-sm ${minWidthClassName} ${PRINT_TABLE}`}
      >
        <caption className="sr-only">{caption}</caption>
        <colgroup>
          {columns.map((column) => (
            <col key={column.id} className={column.widthClassName} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {columns.map((column) => {
              const align = column.align ?? "left";
              const isActive = column.sortKey !== undefined && column.sortKey === sort.key;
              return (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={
                    isActive
                      ? sort.direction === "asc"
                        ? "ascending"
                        : "descending"
                      : undefined
                  }
                  className={`px-3 pb-2 ${align === "right" ? "text-right" : "text-left"}`}
                >
                  {column.sortKey !== undefined ? (
                    <SortButton
                      label={column.label}
                      sortKey={column.sortKey}
                      sort={sort}
                      onSortChange={onSortChange}
                      align={align}
                    />
                  ) : (
                    <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                      {column.label}
                    </span>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row) => (
            <SortableTableRow key={rowKey(row)} row={row} columns={columns} />
          ))}
          {sortedRows.length === 0 && (
            <tr>
              <td colSpan={columns.length}>
                {/* As wide as the visible part and pinned to it: centred in
                    the table, a phone would only show it after scrolling. */}
                <div className="sticky left-0 w-[100cqi] px-3 py-6 text-center text-sm text-slate-500">
                  {emptyMessage}
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// Paper cannot scroll: every column has to fit, so each is as wide as its content.
const PRINT_TABLE =
  "print:min-w-0 print:table-auto print:text-xs print:[&_:is(td,th)]:px-1.5 print:[&_col]:w-auto print:[&_td.text-right]:whitespace-nowrap";

/**
 * A sortable, table-fixed data table driven by column definitions.
 * Memoised: with stable props (module-level or memoised columns, sortValue,
 * rowKey) a parent re-render that does not change them skips the table.
 */
const SortableTable = memo(SortableTableImpl) as typeof SortableTableImpl;

export default SortableTable;
