/**
 * An in-memory stand-in for the parts of supabase-js that serverMarketData.ts
 * uses, for tests only. It evaluates the query instead of matching the call
 * chain, so a test states what is in the database and checks what comes out.
 *
 * Like the hosted project it returns at most 1000 rows per list, counted per
 * parent for embedded rows, and says nothing when it leaves rows out.
 */
const MAX_ROWS = 1000;

type Row = Record<string, unknown>;
type Filter = { column: string; keep: (value: unknown) => boolean };
type ListOptions = {
  filters: Filter[];
  orders: Array<{ column: string; ascending: boolean }>;
  from: number;
  limit: number;
};
export type FakeQuery = { table: string; rowsRead: number };

const emptyOptions = (): ListOptions => ({ filters: [], orders: [], from: 0, limit: MAX_ROWS });

function applyOptions(rows: Row[], { filters, orders, from, limit }: ListOptions): Row[] {
  const kept = rows.filter((row) => filters.every(({ column, keep }) => keep(row[column])));
  if (orders.length > 0) {
    kept.sort((a, b) => {
      for (const { column, ascending } of orders) {
        const [x, y] = [a[column] as string | number, b[column] as string | number];
        if (x !== y) return x < y === ascending ? -1 : 1;
      }
      return 0;
    });
  }
  return kept.slice(from, from + Math.min(limit, MAX_ROWS));
}

/**
 * `tables` holds plain rows; history rows are linked to products by
 * product_id. `log` records every query with the number of rows it read.
 */
export function createFakePostgrest(tables: Record<string, Row[]>, log: FakeQuery[] = []) {
  const byProduct = new Map<string, Map<unknown, Row[]>>();
  const childRows = (table: string, productId: unknown): Row[] => {
    let index = byProduct.get(table);
    if (!index) {
      index = new Map();
      for (const row of tables[table] ?? []) {
        const rows = index.get(row.product_id);
        if (rows) rows.push(row);
        else index.set(row.product_id, [row]);
      }
      byProduct.set(table, index);
    }
    return index.get(productId) ?? [];
  };

  return (table: string) => {
    let embeds: Array<{ alias: string; table: string }> = [];
    const options = new Map<string, ListOptions>();
    const optionsFor = (alias = "") => {
      if (!options.has(alias)) options.set(alias, emptyOptions());
      return options.get(alias)!;
    };
    const addFilter = (path: string, keep: Filter["keep"]) => {
      const [column, alias] = path.split(".").reverse();
      optionsFor(alias).filters.push({ column, keep });
      return query;
    };
    const run = () => {
      const entry: FakeQuery = { table, rowsRead: 0 };
      log.push(entry);
      const rows = applyOptions(tables[table] ?? [], optionsFor());
      entry.rowsRead = rows.length;
      const data = rows.map((row) => {
        const out: Row = { ...row };
        for (const embed of embeds) {
          const children = applyOptions(childRows(embed.table, row.id), optionsFor(embed.alias));
          entry.rowsRead += children.length;
          out[embed.alias] = children;
        }
        return out;
      });
      return { data, error: null };
    };
    const query = {
      select(columns: string) {
        embeds = [...columns.matchAll(/(?:(\w+):)?(product_price_history)\s*\(/g)].map(
          ([, alias, name]) => ({ alias: alias ?? name, table: name })
        );
        return query;
      },
      eq: (path: string, value: unknown) => addFilter(path, (v) => v === value),
      in: (path: string, values: unknown[]) => addFilter(path, (v) => values.includes(v)),
      not: (path: string, _operator: "is", value: null) => addFilter(path, (v) => v !== value),
      gte: (path: string, value: string) => addFilter(path, (v) => (v as string) >= value),
      lt: (path: string, value: string) => addFilter(path, (v) => (v as string) < value),
      order(column: string, o: { ascending: boolean; referencedTable?: string }) {
        optionsFor(o.referencedTable).orders.push({ column, ascending: o.ascending });
        return query;
      },
      limit(count: number, o: { referencedTable?: string } = {}) {
        optionsFor(o.referencedTable).limit = count;
        return query;
      },
      range(from: number, to: number) {
        Object.assign(optionsFor(), { from, limit: to - from + 1 });
        return query;
      },
      then: (onFulfilled: (result: ReturnType<typeof run>) => unknown, onRejected?: (e: unknown) => unknown) =>
        Promise.resolve().then(run).then(onFulfilled, onRejected),
    };
    return query;
  };
}
