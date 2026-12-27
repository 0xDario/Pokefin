import { CSV_MAX_ROWS, readCollectrFile } from "../importFile";
import { COLLECTR_HEADER, collectrCsv, collectrLine } from "../testing/collectr";

function file(text: string) {
  const result = readCollectrFile(text);
  if (!result.ok) throw new Error(result.error);
  return result.file;
}
function error(text: string) {
  const result = readCollectrFile(text);
  return result.ok ? null : result.error;
}
const first = (fields: Parameters<typeof collectrCsv>[0]) => file(collectrCsv(fields)).rows[0];

it("reads a Collectr export", () => {
  const { rows, currency, pricesAsOf } = file(collectrCsv({}, { portfolio: "Main", name: "Destined Rivals Elite Trainer Box" }));
  expect(rows[0]).toEqual({
    line: 2, portfolio: "Sealed Product", category: "Pokemon", set: "Destined Rivals",
    productName: "Destined Rivals Booster Box", variance: "Normal", looksLikeCard: false,
    quantityText: "10", costText: "352.0680", dateText: "2025-06-08",
    quantity: 10, cost: 352.068, isCostMissing: false, date: "2025-06-08", dateReadings: null, marketPrice: 538.64, notes: "",
  });
  expect(rows[1]).toMatchObject({ line: 3, portfolio: "Main" });
  expect([currency, pricesAsOf]).toEqual([null, "2025-12-29"]);
});

describe("the columns", () => {
  it("are found by name, in any order and with any of the usual separators", () => {
    const text = "Quantity;Average Cost Paid;Product Name;Set\n3;250,5;Surging Sparks Booster Box;Surging Sparks";
    for (const csv of [text, text.replaceAll(";", "\t"), text.replace("250,5", "250.5").replaceAll(";", ",")]) {
      expect(file(csv).rows).toMatchObject([
        { quantity: 3, cost: 250.5, productName: "Surging Sparks Booster Box", set: "Surging Sparks", portfolio: "" },
      ]);
    }
  });

  it.each([
    ["a file without its first line", collectrLine(), /first line must name the columns, and "Product Name", "Set", "Quantity" and "Average Cost Paid" are missing/],
    ["one missing column", "Product Name,Set,Quantity\nBox,Set,1", /and "Average Cost Paid" is missing/],
    ["something else", "a,b\nc,d", /We can't read this file/],
    ["nothing", " \n", "The file is empty. Export it from Collectr again."],
    ["only the first line", COLLECTR_HEADER, /no rows below its first line/],
  ])("refuses %s and says why", (_name, text, expected) => {
    expect(error(text)).toMatch(expected);
  });
});

describe("rows (F003)", () => {
  it("keeps quotes, commas and line breaks of a note, and the row after it", () => {
    const { rows } = file(collectrCsv({ notes: 'shelf, "top"\nsecond line' }, { quantity: "2" }));
    expect(rows).toMatchObject([{ notes: 'shelf, "top"\nsecond line', line: 2 }, { quantity: 2, line: 3 }]);
  });

  it("reads Windows line ends and a byte order mark, and skips blank lines", () => {
    const text = `\uFEFF${[COLLECTR_HEADER, "", collectrLine(), "  ", ""].join("\r\n")}`;
    expect(file(text).rows).toMatchObject([{ line: 3, productName: "Destined Rivals Booster Box" }]);
  });

  it("does not lose a row that is too short", () => {
    expect(file(`${COLLECTR_HEADER}\nMain,Pokemon,151,151 Booster Bundle`).rows).toMatchObject([
      { productName: "151 Booster Bundle", quantity: null, cost: null, date: null },
    ]);
  });

  it("counts rows and not lines for the limit", () => {
    const note = Array(CSV_MAX_ROWS + 5).fill("a").join("\n");
    expect(file(collectrCsv({ notes: note })).rows).toHaveLength(1);
    const many = (n: number) => `${COLLECTR_HEADER}\n${Array(n).fill(collectrLine()).join("\n")}`;
    expect(file(many(CSV_MAX_ROWS)).rows).toHaveLength(CSV_MAX_ROWS);
    expect(error(many(CSV_MAX_ROWS + 1))).toBe("Too many rows (10,001). Maximum is 10,000 rows.");
  });

  it.each([["; ; ; ;", ""], [";", ""], ["-", ""], [" graded; ", "graded;"], ["🙂", "🙂"]])("reads the note %j as %j", (notes, expected) => {
    expect(first({ notes }).notes).toBe(expected);
  });

  it.each([
    [{}, false], [{ number: "199/165" }, true], [{ rarity: "Ultra Rare" }, true], [{ grade: "PSA 10" }, true],
    [{ rarity: "None", grade: "" }, false],
  ])("a row with %j looks like a single card: %s", (fields, expected) => {
    expect(first(fields).looksLikeCard).toBe(expected);
  });
});

describe("costs", () => {
  it.each([
    ["1,234.56", 1234.56], ["1,234", 1234], ["$352.07", 352.07], ["US$ 1,000.50", 1000.5], ["C$99", 99], ["352.07 CAD", 352.07],
    ["0,125", 0.125], ["0.125", 0.125], ["012,345", null], ["352,07", 352.07], ["1.234,56", 1234.56], ["1 234,56 $", 1234.56], [".5", 0.5],
    ["", null], ["free", null], ["-5", null], ["2000000", null], ["€50", null], ["1,2,3", null], ["1.2.3", null], ["Infinity", null],
  ])("reads %j as %s", (cost, expected) => {
    expect(first({ cost, price: "" }).cost).toBe(expected);
  });

  it.each([["", true], ["0", true], ["0.0000", true], ["$0.00", true], ["0,00", true], ["free", false], ["0.5", false]])(
    "knows that %j is no cost: %s",
    (cost, isCostMissing) => {
      expect(first({ cost, price: "" })).toMatchObject({ isCostMissing, cost: cost === "0.5" ? 0.5 : null });
    }
  );

  it("reads a comma by what the rest of the file does with it", () => {
    const csv = "Product Name;Set;Quantity;Average Cost Paid\nBox;Set;1;1,234\nBox;Set;1,500;352,07";
    expect(file(csv).rows).toMatchObject([{ cost: 1.234 }, { cost: 352.07, quantity: null }]);
    expect(file(collectrCsv({ cost: "1,234" }, { cost: "9.99" })).rows[0].cost).toBe(1234);
  });

  it.each([
    [collectrCsv({ cost: "C$400" }), "CAD"],
    [collectrCsv({ cost: "US$400" }, { cost: "20" }), "USD"],
    [collectrCsv({ cost: "$400" }), null],
    [collectrCsv({ cost: "US$400" }, { cost: "CA$20" }), null],
    [collectrCsv({}).replace("Average Cost Paid", "Average Cost Paid (CAD)"), "CAD"],
  ])("knows the currency when the file names it (%#)", (csv, expected) => {
    expect(file(csv).currency).toBe(expected);
  });
});

it.each([
  ["1,000", 1000], ["12", 12], ["2.0", 2], ["2.5", null], ["", null], ["0", null], ["-1", null], ["2000000", null], ["two", null],
])("reads the quantity %j as %s", (quantity, expected) => {
  expect(first({ quantity }).quantity).toBe(expected);
});

describe("dates", () => {
  it.each([
    ["2025-06-08", "2025-06-08"], ["2025/06/08", "2025-06-08"], ["2025-06-08T14:00:00Z", "2025-06-08"], ["2025-06-08 14:00", "2025-06-08"],
    ["Jun 8, 2025", "2025-06-08"], ["8 June 2025", "2025-06-08"], ["June 8th, 2025", "2025-06-08"], ["8-Jun-25", "2025-06-08"],
    ["6/25/2025", "2025-06-25"], ["25.06.2025", "2025-06-25"], ["6/6/25", "2025-06-06"],
    ["", null], ["2025-02-31", null], ["2099-01-01", null], ["1990-01-01", null], ["yesterday", null], ["31/31/2025", null], ["Foo 8, 2025", null],
  ])("reads %j as %s", (date, expected) => {
    expect(first({ date })).toMatchObject({ date: expected, dateReadings: null });
  });

  it("learns the order from the other rows", () => {
    const dates = (...list: string[]) => file(collectrCsv(...list.map((date) => ({ date })))).rows.map(({ date }) => date);
    expect(dates("6/8/2025", "6/25/2025")).toEqual(["2025-06-08", "2025-06-25"]);
    expect(dates("6/8/2025", "25/6/2025")).toEqual(["2025-08-06", "2025-06-25"]);
  });

  it("asks when a date can be read in two ways", () => {
    expect(first({ date: "6/8/2025" })).toMatchObject({ date: null, dateReadings: { mdy: "2025-06-08", dmy: "2025-08-06" } });
    // Both orders in one file: only the clear ones are known.
    expect(file(collectrCsv({ date: "6/8/2025" }, { date: "6/25/2025" }, { date: "25/6/2025" })).rows).toMatchObject([
      { date: null, dateReadings: { mdy: "2025-06-08" } },
      { date: "2025-06-25", dateReadings: null },
      { date: "2025-06-25", dateReadings: null },
    ]);
  });
});

it("refuses a file with a quotation mark that is never closed, whatever its separator, and names the row", () => {
  const text = collectrCsv({}, { notes: "opened" }, {}, {}).replace("opened", '"opened');
  const error = expect.stringMatching(/^Row 3 has a quotation mark \("\) that is never closed/);
  expect(readCollectrFile(text)).toEqual({ ok: false, error });
  expect(readCollectrFile(text.replaceAll("; ; ; ;", "").replaceAll(",", ";"))).toEqual({ ok: false, error });
});
