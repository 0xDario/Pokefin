import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import SortableTable, { type SortState, type SortableColumn } from "../SortableTable";

type Row = { id: string; name: string; value: number | null };
type Key = "name" | "value";

const COLUMNS: SortableColumn<Row, Key>[] = [
  { id: "name", label: "Name", sortKey: "name", rowHeader: true, cellClassName: "name-cell", cell: (row) => row.name },
  {
    id: "value",
    label: "Value",
    sortKey: "value",
    align: "right",
    widthClassName: "w-24",
    cellClassName: "value-cell",
    cell: (row) => (row.value === null ? "none" : String(row.value)),
  },
  { id: "note", label: "Note", cellClassName: "note-cell", cell: () => "n" },
];

const ROWS: Row[] = [
  { id: "1", name: "beta", value: 2 },
  { id: "2", name: "Alpha", value: null },
  { id: "3", name: "alpha", value: 3 },
  { id: "4", name: "Gamma", value: 1 },
];

const sortValue = (row: Row, key: Key) => row[key];
const rowKey = (row: Row) => row.id;
const baseInsensitive = new Intl.Collator("en", { sensitivity: "base" }).compare;

function Harness({ initial, rows = ROWS }: { initial: SortState<Key>; rows?: Row[] }) {
  const [sort, setSort] = useState(initial);
  return (
    <SortableTable
      caption="Test table"
      rows={rows}
      columns={COLUMNS}
      sort={sort}
      onSortChange={setSort}
      sortValue={sortValue}
      rowKey={rowKey}
      compareStrings={baseInsensitive}
      emptyMessage="Nothing here."
    />
  );
}

function columnText(className: string) {
  return Array.from(document.querySelectorAll(`tbody .${className}`)).map((td) => td.textContent);
}

describe("SortableTable", () => {
  it("sorts by the initial state with missing values last", () => {
    render(<Harness initial={{ key: "value", direction: "asc" }} />);
    expect(columnText("value-cell")).toEqual(["1", "2", "3", "none"]);
  });

  it("names each row by its row header", () => {
    render(<Harness initial={{ key: "name", direction: "asc" }} />);
    const headers = screen.getAllByRole("rowheader");
    expect(headers.map((header) => header.textContent)).toEqual(columnText("name-cell"));
    expect(headers[0]).toHaveAttribute("scope", "row");
  });

  it("keeps missing values last when descending", () => {
    render(<Harness initial={{ key: "value", direction: "desc" }} />);
    expect(columnText("value-cell")).toEqual(["3", "2", "1", "none"]);
  });

  it("flips the active column and starts a new column ascending", () => {
    render(<Harness initial={{ key: "value", direction: "asc" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Value/ }));
    expect(columnText("value-cell")).toEqual(["3", "2", "1", "none"]);
    fireEvent.click(screen.getByRole("button", { name: /Name/ }));
    // Case-insensitive, stable: "Alpha" and "alpha" tie and keep input order.
    expect(columnText("name-cell")).toEqual(["Alpha", "alpha", "beta", "Gamma"]);
  });

  it("marks the sorted column with aria-sort and renders unsortable headers as text", () => {
    render(<Harness initial={{ key: "name", direction: "desc" }} />);
    const headers = screen.getAllByRole("columnheader");
    expect(headers[0]).toHaveAttribute("aria-sort", "descending");
    expect(headers[1]).not.toHaveAttribute("aria-sort");
    expect(within(headers[2]).queryByRole("button")).toBeNull();
    expect(headers[2]).toHaveTextContent("Note");
  });

  it("is table-fixed with one <col> per column", () => {
    const { container } = render(<Harness initial={{ key: "name", direction: "asc" }} />);
    expect(container.querySelector("table")).toHaveClass("table-fixed");
    expect(container.querySelectorAll("colgroup col")).toHaveLength(3);
  });

  it("shows the empty message across every column", () => {
    render(<Harness initial={{ key: "name", direction: "asc" }} rows={[]} />);
    const cell = screen.getByText("Nothing here.").closest("td");
    expect(cell).toHaveAttribute("colspan", "3");
  });

  it("does not re-render rows that survive a narrower filter (F074)", () => {
    const cell = jest.fn((row: Row) => row.name);
    const columns: SortableColumn<Row, Key>[] = [
      { id: "name", label: "Name", sortKey: "name", cellClassName: "name-cell", cell },
    ];
    const renderTable = (rows: Row[]) => (
      <SortableTable
        caption="Memo table"
        rows={rows}
        columns={columns}
        sort={{ key: "name", direction: "asc" }}
        onSortChange={() => {}}
        sortValue={sortValue}
        rowKey={rowKey}
        compareStrings={baseInsensitive}
        emptyMessage="Nothing here."
      />
    );
    const { rerender } = render(renderTable(ROWS));
    expect(cell).toHaveBeenCalledTimes(ROWS.length);
    cell.mockClear();

    // Same row objects, fewer of them: what filterComparisonRows produces.
    rerender(renderTable(ROWS.filter((row) => row.id !== "4")));
    expect(cell).not.toHaveBeenCalled();
    expect(columnText("name-cell")).toEqual(["Alpha", "alpha", "beta"]);
  });
});
