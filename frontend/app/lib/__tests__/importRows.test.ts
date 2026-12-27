jest.mock("../portfolio", () => ({ getAllProducts: jest.fn() }));

import type { HoldingWithProduct } from "../../components/Portfolio/types";
import { matchRows, type ImportItem } from "../import";
import { readCollectrFile } from "../importFile";
import { findInPortfolio, isCorrected, isNoteCut, isReady, portfoliosOf, rowProblems, rowValues, toHolding } from "../importRows";
import { collectrCsv } from "../testing/collectr";
import { REAL_CATALOGUE } from "../testing/realCatalogue";
import { NOTES_MAX_LEN, maxPurchaseDateKey } from "../validation";

type Fields = Parameters<typeof collectrCsv>[0];
function items(...fields: Fields[]): ImportItem[] {
  const read = readCollectrFile(collectrCsv(...fields));
  if (!read.ok) throw new Error(read.error);
  return matchRows(read.file.rows, REAL_CATALOGUE).items;
}
const item = (fields: Fields = {}) => items(fields)[0];
const other = REAL_CATALOGUE[0];

describe("the values of a row", () => {
  it("are those of the file, with today for a missing date", () => {
    expect(rowValues(item())).toMatchObject({ quantity: 10, cost: 352.068, date: "2025-06-08", isToday: false });
    expect(rowValues(item({ date: "" }))).toMatchObject({ date: maxPurchaseDateKey(), isToday: true });
  });

  it("are those the visitor typed, once there are any", () => {
    const edit = { product: other, quantity: "3", cost: "0", date: "2024-02-29" };
    expect(rowValues(item({ quantity: "x", cost: "", date: "?" }), edit)).toMatchObject({
      product: other, quantity: 3, cost: 0, date: "2024-02-29", isToday: false, isCostFilled: false,
    });
    expect(rowValues(item(), { quantity: "2.5", cost: "", date: "", product: null })).toMatchObject({
      product: null, quantity: null, cost: null, date: null,
    });
  });

  it("follow the choices for the whole file", () => {
    const choices = { currency: "CAD" as const, dateOrder: "dmy" as const, missingCost: () => 12.5 };
    expect(rowValues(item({ date: "6/8/2025", cost: "" }), {}, choices)).toMatchObject({
      date: "2025-08-06", cost: 12.5, isCostFilled: true,
    });
    // Collectr writes 0 when nobody typed a cost.
    for (const cost of ["0", "0.0000", "$0.00", "0,00"]) {
      expect(rowValues(item({ cost }), {}, choices)).toMatchObject({ cost: 12.5, isCostFilled: true });
      expect(rowValues(item({ cost })).cost).toBeNull();
      expect(rowValues(item({ cost }), { cost: "0" }).cost).toBe(0);
    }
    // A choice that gives this row nothing says why, unless a cost is typed.
    const none = { ...choices, missingCost: () => "price" as const };
    const row = item({ cost: "0" });
    expect(rowValues(row, {}, none)).toMatchObject({ cost: null, isCostFilled: false, costNotFilled: "price" });
    expect(rowProblems(row, rowValues(row, {}, none))).toEqual([expect.stringMatching(/^We have no current price for this product/)]);
    expect(rowValues(row, { cost: "5" }, none)).toMatchObject({ cost: 5, costNotFilled: null });
    // Not for a cost that is there but cannot be read.
    expect(rowValues(item({ cost: "free" }), {}, choices).cost).toBeNull();
  });
});

it.each<[Fields, object, RegExp[]]>([
  [{}, {}, []],
  [{ quantity: "", cost: "", date: "" }, {}, [/no quantity/, /no cost/]],
  [{ quantity: "0" }, {}, [/you have 0/]],
  [{ cost: "0" }, {}, [/The file says the cost is 0.*or 0 for a gift/]],
  [{ quantity: "2.5", cost: "-5", date: "2099-01-01" }, {}, [/quantity "2.5"/, /cost "-5"/, /date "2099-01-01"/]],
  [{ date: "6/8/2025" }, {}, [/Choose at the top how to read the date 6\/8\/2025/]],
  [{}, { quantity: "", cost: "-1", date: "" }, [/whole number of 1 or more/, /what you paid/, /today at the latest/]],
])("says what is missing (%#)", (fields, edit, expected) => {
  const row = item(fields);
  const problems = rowProblems(row, rowValues(row, edit), edit);
  expect(problems).toHaveLength(expected.length);
  expected.forEach((pattern, i) => expect(problems[i]).toMatch(pattern));
  expect(isReady(rowValues(row, edit))).toBe(expected.length === 0);
});

it("tells a correction from a price that arrived by itself", () => {
  const row = item();
  expect(isCorrected(row)).toBe(false);
  expect(isCorrected(row, { product: { ...row.product!, usd_price: 1 } })).toBe(false);
  for (const edit of [{ product: null }, { product: REAL_CATALOGUE.find(({ id }) => id !== row.product!.id) }, { quantity: "3" }, { cost: "" }, { date: "2025-01-01" }]) {
    expect(isCorrected(row, edit)).toBe(true);
  }
});

describe("rows that are in the portfolio already", () => {
  const RIVALS_BOX = item().product!.id;
  const holding = (change: Partial<HoldingWithProduct> = {}) =>
    ({ product_id: RIVALS_BOX, quantity: 10, purchase_price_usd: 352.068, purchase_date: "2025-06-08", notes: "Imported from Collectr", ...change }) as HoldingWithProduct;
  const search = (rows: ImportItem[], holdings: HoldingWithProduct[], imported: number[] = [], before: number[] = []) =>
    findInPortfolio(rows.map((row) => ({ id: row.id, isOff: false, values: rowValues(row), sent: imported.includes(row.id) ? { before: new Set(before), isAnswered: true } : null })), holdings);
  const find = (...args: Parameters<typeof search>) => [...search(...args).found];

  it("are found by product, quantity, cost and date", () => {
    expect(find([item()], [holding()])).toEqual([[0, "same"]]);
    expect(find([item()], [holding({ notes: "mine" })])).toEqual([[0, "same"]]);
    expect(find([item()], [holding({ product_id: other.id })])).toEqual([]);
    expect(find([item()], [])).toEqual([]);
  });

  it("are found whichever currency they were read in", () => {
    const inCad = holding({ purchase_currency: "CAD", purchase_price_native: 352.068, purchase_price_usd: 251.48 });
    expect(find([item()], [inCad])).toEqual([[0, "same"]]);
  });

  it("are found on another day when the file has no date", () => {
    expect(find([item({ date: "" })], [holding({ purchase_date: "2025-01-01" })])).toEqual([[0, "same"]]);
  });

  it("need one holding each", () => {
    expect(find(items({}, {}), [holding()])).toEqual([[0, "same"]]);
    expect(find(items({}, {}), [holding(), holding()])).toEqual([[0, "same"], [1, "same"]]);
  });

  it("may come from an older export of the same collection", () => {
    expect(find([item({ quantity: "12" })], [holding()])).toEqual([[0, "changed"]]);
    // The old row is still in the file, so the other one is a new purchase.
    expect(find(items({ quantity: "2" }, {}), [holding()])).toEqual([[1, "same"]]);
  });

  it("are recognised by their day, whatever the note says", () => {
    for (const notes of [null, "", "sealed case", "Imported from Collectr", "Imported from Collectr. 151 dealer"]) {
      const mine = holding({ notes });
      expect(find([item({ quantity: "12", cost: "360" })], [mine])).toEqual([[0, "changed"]]);
      // Without a date in the file, any day will do.
      expect(find([item({ quantity: "12", date: "" })], [mine])).toEqual([[0, "changed"]]);
      // The purchase date was corrected, here or in Collectr.
      expect(find([item({ date: "2025-06-10" })], [mine])).toEqual([[0, "otherDate"]]);
    }
  });

  it("are not another purchase on another day, unless one of them was imported", () => {
    const lots = (notes: string | null) => [holding({ notes }), holding({ quantity: 3, purchase_date: "2025-01-01", notes })];
    for (const notes of [null, "", "sealed case"]) {
      const { found, held } = search([item({ quantity: "2", date: "2025-08-01" })], lots(notes));
      // The visitor should know of the others.
      expect([[...found], [...held]]).toEqual([[], [[0, 13]]]);
    }
    // An import put them there, and the file no longer has them as they were.
    expect(find([item({ quantity: "2", cost: "9", date: "2025-08-01" })], lots("Imported from Collectr. 151 dealer"))).toEqual([[0, "otherDate"]]);
  });

  it("are the closest ones when a date was corrected", () => {
    for (const notes of [null, "Imported from Collectr"]) {
      const mine = holding({ quantity: 8, purchase_price_usd: 95, purchase_date: "2025-06-30", notes });
      const old = { quantity: "8", cost: "95" };
      // A second purchase of the same size, cost or day must not take its place.
      expect(inAnyOrder([old, { ...old, date: "2025-12-20" }], [mine])).toEqual(["0 otherDate"]);
      expect(inAnyOrder([old, { quantity: "1", cost: "95", date: "2025-07-01" }], [mine])).toEqual(["0 otherDate"]);
      expect(inAnyOrder([old, { quantity: "1", cost: "95", date: "" }], [mine])).toEqual(["0 otherDate"]);
      expect(inAnyOrder([old, { quantity: "8", cost: "95", date: "2025-06-30" }], [mine])).toEqual(["1 same"]);
    }
  });

  it("leave a holding to the row that can be no other one", () => {
    // Typed in by hand. In the newer file one lot has grown, and another has its right date.
    const lot = (quantity: number, cost: number, purchase_date = "2025-06-08") =>
      holding({ quantity, purchase_price_usd: cost, purchase_date, notes: null });
    const grown = { quantity: "9", cost: "96", date: "2025-06-08" };
    const redated = { quantity: "8", cost: "95", date: "2025-06-30" };
    expect(inAnyOrder([grown, redated], [lot(8, 95), lot(10, 100)])).toEqual(["0 changed", "1 otherDate"]);
    // One more lot in between: two rows have to move over for the third.
    const alsoGrown = { quantity: "10", cost: "101", date: "2025-06-08" };
    expect(inAnyOrder([grown, redated, alsoGrown], [lot(8, 95), lot(10, 100), lot(20, 300)])).toEqual(["0 changed", "1 otherDate", "2 changed"]);
    // Without room, the closest pair stays.
    expect(inAnyOrder([grown, redated], [lot(8, 95)])).toEqual(["0 changed"]);
  });

  it("do not make a new purchase look like one of them once every holding has its row", () => {
    const rows = items({}, { quantity: "2", date: "2025-08-01" }, { quantity: "12", date: "2025-08-02" });
    const { found, held } = search(rows, [holding(), holding({ quantity: 11, purchase_date: "2025-08-02", notes: null })]);
    expect([[...found], [...held]]).toEqual([[[0, "same"], [2, "changed"]], []]);
  });

  it("are not confused with what this import has just saved", () => {
    expect(find(items({}, {}), [holding()], [1])).toEqual([[1, "saved"]]);
  });

  it("are found quickly in a very large file of one product, and what is new stays new", () => {
    const day = (n: number) => new Date(Date.UTC(2023, 0, 1 + n)).toISOString().slice(0, 10);
    const lots = Array.from({ length: 900 }, (_, i) => ({ cost: String(100 + i), quantity: "3", date: day(i) }));
    const holdings = lots.map(({ cost, date }) => holding({ purchase_price_usd: Number(cost), quantity: 1, purchase_date: date }));
    // Another quantity in every lot, one lot without a cost in front, and two purchases after the last one.
    const rows = items({ cost: "0", date: day(0) }, ...lots, { cost: "50", date: day(950) }, { cost: "60", date: day(951) });
    const startedAt = performance.now();
    const found = new Map(find(rows, holdings));
    expect(performance.now() - startedAt).toBeLessThan(1_000);
    expect(found.size).toBe(900);
    expect([rows[0], ...rows.slice(-2)].map(({ id }) => found.get(id))).toEqual([undefined, undefined, undefined]);
  });

  it.each([["2025-06-08", "of one day"], ["", "without dates"]])("are found quickly among very many %s%s", (date) => {
    const sizes = Array.from({ length: 900 }, (_, i) => i + 2);
    const mine = sizes.map((quantity) => holding({ quantity, purchase_price_usd: 1, notes: null }));
    const lots = sizes.map((quantity) => ({ quantity: String(quantity), cost: "2", date }));
    const small = { quantity: "1", cost: "2", date };
    const states = [[small, ...lots], [...lots, small], [...lots.slice(300), small, ...lots.slice(0, 300)]].map((fields) => {
      const rows = items(...fields);
      const startedAt = performance.now();
      const found = new Map(find(rows, mine));
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      return rows.filter(({ id }) => !found.has(id)).map(({ quantity }) => quantity);
    });
    // One row more than there are holdings: the same one is new in every order.
    expect(states).toEqual([[1], [1], [1]]);
  });

  it("are found quickly among very many whose date was corrected", () => {
    const lots = Array.from({ length: 900 }, (_, i) => i + 1);
    const mine = lots.map((n) => holding({ quantity: n, purchase_price_usd: 5, purchase_date: "2025-06-30", notes: null }));
    const fields = [...lots.map((n) => ({ quantity: String(n), cost: "5" })), { quantity: "900", cost: "5", date: "2025-12-01" }];
    for (const rows of [items(...fields), items(...[...fields].reverse())]) {
      const startedAt = performance.now();
      const { found, held } = search(rows, mine);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect([...found.values()].filter((state) => state === "otherDate")).toHaveLength(900);
      // The new one is the same in every order, and every holding has its row.
      expect(rows.filter(({ id }) => !found.has(id)).map(({ date }) => date)).toEqual(["2025-12-01"]);
      expect(held.size).toBe(0);
    }
  });

  it("are not mistaken for a new and larger purchase among very many", () => {
    const mine = Array.from({ length: 101 }, () => holding({ quantity: 8, purchase_price_usd: 95, purchase_date: "2025-06-30" }));
    const corrected = mine.map(() => ({ quantity: "9", cost: "96" }));
    const bought = { quantity: "10", cost: "100", date: "2025-12-01" };
    for (const rows of [items(...corrected, bought), items(bought, ...corrected)]) {
      const found = new Map(find(rows, mine));
      expect(rows.filter(({ id }) => !found.has(id)).map(({ date }) => date)).toEqual(["2025-12-01"]);
    }
    // A row without a date can be any of them, so the new one does not go before it.
    const rows = items(bought, ...corrected.map((lot) => ({ ...lot, date: "" })));
    expect(new Map(find(rows, mine)).has(rows[0].id)).toBe(false);
  });

  /** "quantity x cost date" of each row that was recognised, in every order of the file. */
  const inAnyOrder = (rows: Fields[], holdings: HoldingWithProduct[], imported: number[] = [], before: number[] = []) => {
    const orders = rows.length === 1 ? [[0]] : rows.length === 2 ? [[0, 1], [1, 0]]
      : [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
    const answers = orders.map((order) => {
      const file = items(...order.map((i) => rows[i]));
      const sent = file.filter((_, at) => imported.includes(order[at])).map(({ id }) => id);
      return find(file, holdings, sent, before)
        .map(([id, state]) => `${order[file.findIndex((row) => row.id === id)]} ${state}`)
        .sort();
    });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    return answers[0];
  };

  it("never lose their holding to a row that cannot be imported", () => {
    const vault = holding({ quantity: 2, purchase_price_usd: 300 });
    expect(inAnyOrder([{ cost: "0", quantity: "1" }, { cost: "300", quantity: "3" }], [vault])).toEqual(["1 changed"]);
    // The file has not changed at all. The row without a date must leave the dated holding alone.
    const unchanged = [{ cost: "free", quantity: "1" }, { cost: "10", quantity: "1", date: "" }, { cost: "10", quantity: "1" }];
    const today = holding({ quantity: 1, purchase_price_usd: 10, purchase_date: "2025-12-25" });
    const dated = holding({ quantity: 1, purchase_price_usd: 10 });
    expect(inAnyOrder(unchanged, [dated, today])).toEqual(["1 same", "2 same"]);
    expect(inAnyOrder(unchanged, [today, dated])).toEqual(["1 same", "2 same"]);
  });

  it("are told from a new purchase by what stayed the same", () => {
    const vault = holding({ quantity: 2, purchase_price_usd: 300 });
    const changed = { cost: "300", quantity: "3" };
    expect(inAnyOrder([{ cost: "310", quantity: "1", date: "2025-08-01" }, changed], [vault])).toEqual(["1 changed"]);
    // The date says more than the cost, and the cost more than the quantity.
    expect(inAnyOrder([{ cost: "300", quantity: "2", date: "2025-08-01" }, { cost: "280", quantity: "3" }], [vault])).toEqual(["1 changed"]);
    const otherDays = [{ cost: "310", quantity: "2", date: "2025-08-01" }, { ...changed, date: "2025-08-02" }];
    expect(inAnyOrder(otherDays, [vault])).toEqual(["1 otherDate"]);
    // Without the note of an import, both are purchases of their own.
    expect(inAnyOrder(otherDays, [{ ...vault, notes: null }])).toEqual([]);
    // Equally close: still the same one in every order.
    expect(inAnyOrder([{ cost: "300", quantity: "1" }, { cost: "300", quantity: "3" }], [vault])).toEqual(["1 changed"]);
    // Two rows changed and one is new.
    const second = holding({ quantity: 4, purchase_price_usd: 200, purchase_date: "2024-01-01" });
    const news = { cost: "250", quantity: "5", date: "2025-09-01" };
    expect(inAnyOrder([news, changed, { cost: "200", quantity: "6", date: "2024-01-01" }], [vault, second])).toEqual(["1 changed", "2 changed"]);
  });

  it("without a cost in the file do not pass their holding on to a new purchase", () => {
    // Collectr writes 0 for a cost that was never typed. It was typed at the first import.
    const typed = holding({ quantity: 1, purchase_price_usd: 250 });
    const old = { cost: "0", quantity: "1" };
    const bought = { cost: "310", quantity: "1", date: "2025-08-01" };
    expect(inAnyOrder([old, bought], [typed])).toEqual(["0 changed"]);
    expect(inAnyOrder([old, { ...bought, quantity: "2" }], [typed])).toEqual(["0 changed"]);
    const second = holding({ quantity: 2, purchase_price_usd: 300 });
    expect(inAnyOrder([old, { cost: "300", quantity: "2" }, bought], [typed, second])).toEqual(["0 changed", "1 same"]);
    // Without a date in the file either, the holding has the day of the first import.
    const undated = holding({ quantity: 1, purchase_price_usd: 250, purchase_date: "2025-12-01" });
    expect(inAnyOrder([{ ...old, date: "" }, bought], [undated])).toEqual(["0 changed"]);
    // One more was added to a lot, which changes its average cost. The other row was never imported.
    const vault = holding({ quantity: 1, purchase_price_usd: 300 });
    expect(inAnyOrder([old, { cost: "310", quantity: "2" }], [vault])).toEqual(["1 changed"]);
  });

  it("keep their holding while the one this import saved is not loaded yet", () => {
    const rows = [{ cost: "10", quantity: "1", date: "" }, { cost: "10", quantity: "1" }];
    expect(inAnyOrder(rows, [holding({ id: 1, quantity: 1, purchase_price_usd: 10 })], [0], [1])).toEqual(["0 saved", "1 same"]);
  });
});

describe("a file that is imported in parts", () => {
  const MAIN = { portfolio: "Main" };
  const VAULT = { portfolio: "Vault" };
  const ETB = { name: "Destined Rivals Elite Trainer Box", cost: "110", quantity: "2" };
  const CENTER_ETB = item({ name: "Destined Rivals Pokemon Center Elite Trainer Box" }).product!;
  let nextId = 1;
  /** What the portfolio holds after importing these rows, with what was changed since. */
  const holdingOf = (row: ImportItem, change: Partial<HoldingWithProduct> = {}): HoldingWithProduct => {
    const { product, quantity, cost, date } = rowValues(row);
    const products = REAL_CATALOGUE.find(({ id }) => id === (change.product_id ?? product!.id));
    return {
      id: nextId++, product_id: product!.id, products, quantity, purchase_price_usd: cost, purchase_date: date,
      notes: "Imported from Collectr", ...change,
    } as HoldingWithProduct;
  };
  const held = (fields: Fields, change?: Partial<HoldingWithProduct>) => holdingOf(item(fields), change);
  const search = (rows: ImportItem[], holdings: HoldingWithProduct[], off: string[] = []) =>
    findInPortfolio(rows.map((row) => ({ id: row.id, values: rowValues(row), sent: null, isOff: off.includes(row.portfolio) })), holdings);

  const box = { cost: "185", quantity: "1", date: "2025-06-01" };
  const later = { cost: "240", quantity: "6", date: "2025-08-02" };
  const bundle = { name: "Destined Rivals Booster Bundle", cost: "40", quantity: "3", date: "2025-07-01" };
  const undated = { ...box, date: "" };

  /** `file` are the rows, `off` the portfolios switched off. The answer is what the rows that are on say, in file order. */
  it.each<[string, Fields[], HoldingWithProduct[], string[], Array<string | null>]>([
    // The other portfolio has the same products, bought on other days.
    ["Main imported, both on", [{ ...MAIN, ...box }, { ...VAULT, ...later }], [held(box)], [], ["same", null]],
    ["Main imported, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...later }], [held(box)], ["Main"], [null]],
    ["Main imported, Main off, Vault first in the file", [{ ...VAULT, ...later }, { ...MAIN, ...box }], [held(box)], ["Main"], [null]],
    ["both imported, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...later }], [held(box), held(later)], ["Main"], ["same"]],
    ["Main imported and one more bought since, Main off", [{ ...MAIN, ...box, quantity: "2" }, { ...VAULT, ...later }], [held(box)], ["Main"], [null]],
    // Rows that are equal in both.
    ["equal rows, both on, one imported", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box)], [], ["same", null]],
    ["equal rows, one imported, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box)], ["Main"], ["same"]],
    ["equal rows, one imported, Vault off", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box)], ["Vault"], ["same"]],
    ["equal rows, both imported, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box), held(box)], ["Main"], ["same"]],
    ["equal rows, one imported and edited here, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box, { quantity: 4 })], ["Main"], ["changed"]],
    ["equal rows, one imported and edited here, Vault off", [{ ...MAIN, ...box }, { ...VAULT, ...box }], [held(box, { quantity: 4 })], ["Vault"], ["changed"]],
    ["equal rows without dates, one imported, Main off", [{ ...MAIN, ...undated }, { ...VAULT, ...undated }], [held(undated, { purchase_date: "2025-05-05" })], ["Main"], ["same"]],
    ["a row without a date, and the holding of a dated one, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...undated }], [held(box)], ["Main"], [null]],
    ["the same, imported today", [{ ...MAIN, ...box, date: maxPurchaseDateKey() }, { ...VAULT, ...undated }], [held(undated)], ["Main"], ["same"]],
    // A holding that was edited after the import still belongs to its row.
    ["Main edited here, Main off", [{ ...MAIN, ...box }, { ...VAULT, ...later }], [held(box, { quantity: 2, purchase_price_usd: 180 })], ["Main"], [null]],
    ["Vault edited here, Main off and never imported", [{ ...MAIN, ...box }, { ...VAULT, ...later }], [held(later, { quantity: 7 })], ["Main"], ["changed"]],
    // The product was corrected at the first import, or by hand since.
    ["corrected to another product", [ETB, bundle], [held(ETB, { product_id: CENTER_ETB.id })], [], ["otherProduct", null]],
    ["added by hand under another product", [ETB], [held(ETB, { product_id: CENTER_ETB.id, notes: null })], [], ["otherProduct"]],
    ["corrected, in a file with that product too", [ETB, { ...ETB, name: "Destined Rivals Pokemon Center Elite Trainer Box" }], [held(ETB, { product_id: CENTER_ETB.id })], [], [null, "same"]],
    ["two equal purchases on one day, one of them corrected", [ETB, ETB], [held(ETB, { product_id: CENTER_ETB.id })], [], ["otherProduct", null]],
    ["two equal purchases on one day, both corrected", [ETB, ETB], [held(ETB, { product_id: CENTER_ETB.id }), held(ETB, { product_id: CENTER_ETB.id })], [], ["otherProduct", "otherProduct"]],
    ["two equal purchases on one day, one corrected and one not", [ETB, ETB], [held(ETB, { product_id: CENTER_ETB.id }), held(ETB)], [], ["same", "otherProduct"]],
    ["another product on another day", [ETB], [held(ETB, { product_id: CENTER_ETB.id, purchase_date: "2025-06-09" })], [], [null]],
    ["another product at another cost", [ETB], [held(ETB, { product_id: CENTER_ETB.id, purchase_price_usd: 111 })], [], [null]],
    ["another product in another quantity", [ETB], [held(ETB, { product_id: CENTER_ETB.id, quantity: 3 })], [], [null]],
    ["a product of another set", [ETB], [held(ETB, { product_id: other.id })], [], [null]],
    ["another product, and no date in the file", [{ ...ETB, date: "" }], [held({ ...ETB, date: "" }, { product_id: CENTER_ETB.id })], [], [null]],
    ["the holding of a row in a portfolio that is off", [{ ...MAIN, ...box }, { ...VAULT, ...ETB, ...box }], [held(box)], ["Main"], [null]],
    ["a corrected product in a portfolio that is off", [{ ...MAIN, ...ETB }, { ...VAULT, ...bundle }], [held(ETB, { product_id: CENTER_ETB.id })], ["Main"], [null]],
  ])("%s", (_, fields, holdings, off, expected) => {
    const rows = items(...fields);
    const { found } = search(rows, holdings, off);
    expect(rows.filter(({ portfolio }) => !off.includes(portfolio)).map(({ id }) => found.get(id) ?? null)).toEqual(expected);
  });

  it("names the holding with the other product, and does not count it as one of the row's product", () => {
    const mine = held(ETB, { product_id: CENTER_ETB.id });
    const [row] = items(ETB);
    const { otherProduct, held: others } = search([row], [mine, held(ETB, { purchase_date: "2025-01-01", quantity: 5, notes: null })]);
    expect([...otherProduct]).toEqual([[row.id, mine]]);
    expect(others.size).toBe(0);
  });

  it("recognises all 1,000 holdings, and none of the rows that were left out", () => {
    const day = (n: number) => new Date(Date.UTC(2022, 0, 1 + n)).toISOString().slice(0, 10);
    const products = [{}, { name: ETB.name }, { name: bundle.name }];
    const lot = (n: number): Fields => ({ ...products[n % 3], cost: String(50 + n), quantity: String(1 + (n % 7)), date: day(n % 900) });
    const main = Array.from({ length: 1000 }, (_, n) => ({ ...lot(n), ...MAIN }));
    const vault = Array.from({ length: 1000 }, (_, n) => ({ ...lot(n), cost: String(2000 + n), date: day((n * 7) % 900), ...VAULT }));
    const mine = items(...main).map((row) => holdingOf(row));
    // Before: the rows of Vault took the holdings of Main as soon as Main was off.
    for (const file of [[...main, ...vault], [...vault, ...main]]) {
      const rows = items(...file);
      const startedAt = performance.now();
      const { found } = search(rows, mine, ["Main"]);
      expect(performance.now() - startedAt).toBeLessThan(1_000);
      expect(rows.filter(({ id }) => found.has(id)).map(({ portfolio }) => portfolio)).toEqual(main.map(() => "Main"));
      const again = search(rows, mine, ["Vault"]).found;
      expect(rows.filter(({ id, portfolio }) => portfolio === "Main" && again.get(id) === "same")).toHaveLength(1000);
    }
  });
});

describe("the holding a row becomes", () => {
  const save = (row: ImportItem, currency: "USD" | "CAD") => {
    const values = rowValues(row);
    if (!isReady(values)) throw new Error("not ready");
    return toHolding(row, values, currency);
  };

  it("keeps the cost in the currency of the file", () => {
    const row = item({ cost: "400", quantity: "1" });
    const rest = {
      product_id: row.product!.id, quantity: 1, purchase_date: "2025-06-08", notes: "Imported from Collectr", client_idempotency_key: row.key,
    };
    expect(save(row, "CAD")).toEqual({ ...rest, purchase_currency: "CAD", purchase_price_native: 400 });
    expect(save(row, "USD")).toEqual({ ...rest, purchase_currency: "USD", purchase_price_usd: 400 });
  });

  it("carries the note, and says when it does not fit", () => {
    const row = item({ notes: 'shelf, "top"' });
    expect([save(row, "USD").notes, isNoteCut(row)]).toEqual(['Imported from Collectr. shelf, "top"', false]);
    const long = item({ notes: "n".repeat(NOTES_MAX_LEN) });
    expect([save(long, "USD").notes?.length, isNoteCut(long)]).toEqual([NOTES_MAX_LEN, true]);
    const emoji = item({ notes: `${"n".repeat(975)}\u{1F600} and more` });
    expect(save(emoji, "USD").notes).toBe(`Imported from Collectr. ${"n".repeat(975)}`);
  });
});

it("lists the portfolios of a file in its order", () => {
  expect(portfoliosOf(items({ portfolio: "B" }, { portfolio: "A" }, { portfolio: "B" }))).toEqual([
    { name: "B", rows: 2 }, { name: "A", rows: 1 },
  ]);
});
