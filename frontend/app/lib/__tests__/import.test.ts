jest.mock("../portfolio", () => ({ getAllProducts: jest.fn() }));

import { currencyFromPrices, matchRows, processCollectrImport } from "../import";
import { readCollectrFile } from "../importFile";
import { getAllProducts, type CatalogProduct } from "../portfolio";
import { collectrCsv } from "../testing/collectr";
import { REAL_CATALOGUE } from "../testing/realCatalogue";

const catalogue = getAllProducts as jest.Mock;
beforeEach(() => catalogue.mockReset().mockResolvedValue(REAL_CATALOGUE));

type Fields = Parameters<typeof collectrCsv>[0];
function match(...fields: Fields[]) {
  const read = readCollectrFile(collectrCsv(...fields));
  if (!read.ok) throw new Error(read.error);
  return matchRows(read.file.rows, REAL_CATALOGUE);
}
/** "SSP booster_box" or "CRE etb Ice Rider Calyrex". */
const short = (product: CatalogProduct | null) =>
  product && [product.sets?.code, product.product_types?.name, product.variant].filter(Boolean).join(" ");
const row = (set: string, name: string, more: Fields = {}) => match({ set, name, ...more }).items[0];

describe("one row for every product of the catalogue", () => {
  const typeName = ({ product_types: type }: CatalogProduct) =>
    type?.name === "miscellaneous" ? "" : type?.name === "pokemon_center_etb" ? "Pokemon Center Elite Trainer Box" : type?.label ?? "";
  const styles: Array<[string, (p: CatalogProduct, set: string) => [set: string, name: string]]> = [
    ["the version in front", (p, set) => [set, `${set} ${p.variant ?? ""} ${typeName(p)}`]],
    ["the version in brackets", (p, set) => [set, `${set} ${typeName(p)}${p.variant ? ` [${p.variant}]` : ""}`]],
    ["the set only in its own column", (p, set) => [set, `${typeName(p)} ${p.variant ? `(${p.variant})` : ""}`]],
    ["the number of the set", (p, set) => [`${p.sets?.era_number}: ${set}`, `${set} ${typeName(p)} [${p.variant ?? "Sealed"}]`]],
    ["the series", (p, set) => [`${p.sets?.generations?.name} - ${set}`, `${set} ${typeName(p)} ${p.variant ?? ""}`]],
  ];

  it.each(styles)("is never matched to another product, written with %s", (_style, write) => {
    const items = match(
      ...REAL_CATALOGUE.map((product) => {
        const [set, name] = write(product, product.sets!.name);
        return { set, name: name.replace(/\s+/g, " ").trim() };
      })
    ).items;
    expect(items).toHaveLength(REAL_CATALOGUE.length);
    const wrong = items.filter(({ product }, i) => product !== null && product !== REAL_CATALOGUE[i]);
    expect(wrong.map(({ productName, product }) => [productName, short(product)])).toEqual([]);
    // "ETB Plus Zacian Elite Trainer Box" may well read like two products.
    expect(items.filter(({ product }) => product === null).length).toBeLessThanOrEqual(2);
  });
});

describe("a row", () => {
  it.each([
    ["Scarlet & Violet 151", "151 Pokemon Center Elite Trainer Box", "MEW pokemon_center_etb"],
    ["Destined Rivals", "Destined Rivals Ultra-Premium Collection", "DRI ultra_premium_collection"],
    ["Perfect Order", "Perfect Order Elite Trainer Box", "POR etb"],
    ["Mega Evolution - Perfect Order", "Perfect Order Booster Box", "POR booster_box"],
    ["Scarlet & Violet 151", "Scarlet & Violet 151 Booster Pack", "MEW booster_pack"],
    ["Pokémon GO", "Pokémon GO Elite Trainer Box", "PGO etb"],
    ["Champion’s Path", "Champion’s Path Elite Trainer Box", "CPA etb"],
    ["SV: Surging Sparks", "Surging Sparks Booster Box", "SSP booster_box"],
    ["Surging Sparks", "Surging Sparks Archaludon ex Box", "SSP ex_box Archaludon ex"],
    ["Fusion Strike", "Fusion Strike Build and Battle Box", "FST build_and_battle_box"],
    ["Chilling Reign", "Chilling Reign Elite Trainer Box [Shadow Rider Calyrex]", "CRE etb Shadow Rider Calyrex"],
    ["Miscellaneous Cards & Products", "Prismatic Evolutions Surprise Box", "PRE miscellaneous Surprise Box"],
    ["", "Surging Sparks Booster Box", "SSP booster_box"],
  ])("%s / %s is ticked as %s", (set, name, expected) => {
    expect(short(row(set, name).product)).toBe(expected);
  });

  it.each([
    ["a case", "Surging Sparks", "Surging Sparks Booster Box Case", "SSP booster_box", /case or several units.*enter how many and the cost of one/],
    ["a version we cannot tell", "Chilling Reign", "Chilling Reign Elite Trainer Box", "CRE etb Ice Rider Calyrex", /several versions/],
    ["a set inside another set's name", "XY - Flashfire", "Flashfire Booster Box", "XY booster_box", /flashfire/],
    ["two sets", "Surging Sparks", "Destined Rivals Booster Box", "DRI booster_box", /more than one set/],
    ["a word that may matter", "Surging Sparks", "Surging Sparks Sleeved Booster Pack", "SSP booster_pack", /sleeved/],
  ])("with %s is only a question", (_what, set, name, suggestion, reason) => {
    const item = row(set, name);
    expect(item).toMatchObject({ product: null, match: "doubtful" });
    expect(item.suggestions.map(short)).toContain(suggestion);
    expect(item.matchReason).toMatch(reason);
    expect(item.matchReason).not.toMatch(/title/);
  });

  it.each([
    ["Prismatic Evolutions", "Prismatic Evolutions Booster Box", /do not track a Booster Box for Prismatic Evolutions/],
    ["Flashfire", "Flashfire Booster Box", /could not find a set/],
    ["", "Booster Box", /could not find a set/],
    ["Paldean Fates", "Paldean Fates Mini Tin", /does not name a sealed product we track/],
    ["Surging Sparks", "Surging Sparks Booster Box (Japanese)", /another language/],
  ])("%s / %s is something we do not track", (set, name, reason) => {
    expect(row(set, name)).toMatchObject({ product: null, match: "other", matchReason: expect.stringMatching(reason) });
  });

  it("with a version in its own column needs a product of that version", () => {
    expect(row("Surging Sparks", "Surging Sparks Booster Box", { variance: "Dented" }).product).toBeNull();
  });
});

it("counts single cards, other languages and other games instead of listing them", () => {
  const { items, leftOut } = match(
    { name: "Charizard ex", number: "199/165", rarity: "Special Illustration Rare" },
    { name: "Boxed Pikachu", number: "12", rarity: "Promo" },
    { name: "Graded Mew", grade: "PSA 10" },
    { name: "Booster Box", set: "Lorcana", category: "Disney Lorcana" },
    { name: "Terastal Fest ex Booster Box", set: "Terastal Fest ex", category: "Pokemon Japan" },
    { name: "Surging Sparks Booster Box", set: "Surging Sparks", category: "Pokémon (Chinese)" },
    { name: "Umbreon ex", number: "217/187", category: "Pokemon Japan" },
    { name: "Surging Sparks Booster Box", set: "Surging Sparks", category: "Pokémon", portfolio: "Main" },
    { name: "Mini Tin" }
  );
  expect(leftOut).toEqual({ cards: 4, otherLanguages: 2, otherGames: 1 });
  expect(items.map(({ productName, id }) => [productName, id])).toEqual([["Surging Sparks Booster Box", 7], ["Mini Tin", 8]]);
  expect(new Set(items.map(({ key }) => key)).size).toBe(2);
});

describe("processCollectrImport", () => {
  it("imports from every portfolio", async () => {
    const result = await processCollectrImport(collectrCsv({ portfolio: "Main" }, { portfolio: "My Sealed" }), null);
    expect(result.ok && result.data.items.map(({ portfolio, match: how }) => [portfolio, how])).toEqual([["Main", "sure"], ["My Sealed", "sure"]]);
  });

  it("does not take a missing product list for an empty catalogue", async () => {
    catalogue.mockResolvedValue([]);
    await expect(processCollectrImport(collectrCsv({}), null)).rejects.toThrow("the product list is empty");
    catalogue.mockRejectedValue(new Error("57014"));
    await expect(processCollectrImport(collectrCsv({}), null)).rejects.toThrow("57014");
  });

  it("says so when the file has only cards, and does not load the products for a file it cannot read", async () => {
    expect(await processCollectrImport(collectrCsv({ name: "Mew", number: "1" }), null)).toEqual({
      ok: false, error: expect.stringContaining("no sealed Pokémon products."),
    });
    // Not "no sealed Pokémon products": there is one.
    expect(await processCollectrImport(collectrCsv({ category: "Pokemon Japan" }), null)).toEqual({
      ok: false, error: expect.stringMatching(/^This file has no sealed Pokémon products in English\. Pokéfin does not track other languages,/),
    });
    catalogue.mockClear();
    expect(await processCollectrImport("a,b\nc,d", null)).toMatchObject({ ok: false });
    expect(catalogue).not.toHaveBeenCalled();
  });

  it("prefers the currency the file names", async () => {
    const prices = Array(3).fill({ price: "100" });
    const named = await processCollectrImport(collectrCsv({ cost: "C$5" }, ...prices).replace(/ \(As of .*?\)/, ""), 1.4);
    expect(named.ok && named.data.currency).toEqual({ value: "CAD", from: "named" });
    const guessed = await processCollectrImport(collectrCsv(...prices).replace(/ \(As of .*?\)/, ""), 1.4);
    expect(guessed.ok && guessed.data.currency).toEqual({ value: "USD", from: "prices" });
  });
});

describe("currencyFromPrices", () => {
  const items = (...prices: number[]) => prices.map((marketPrice) => ({ marketPrice, product: REAL_CATALOGUE[0] }));
  const now = new Date("2026-12-24T12:00:00Z");
  it.each([
    ["USD", items(98, 104, 300), "2026-12-20", 1.4],
    ["CAD", items(138, 144, 100), "2026-12-20", 1.4],
    [null, items(120, 120, 120), "2026-12-20", 1.4],
    ["USD", items(98, 104, 100), null, 1.4],
    [null, items(98, 104), "2026-12-20", 1.4], // too few
    [null, items(98, 104, 100), "2026-10-01", 1.4], // too old
    [null, items(98, 104, 100), "2026-12-20", null],
  ])("is %s (%#)", (expected, rows, pricesAsOf, rate) => {
    expect(currencyFromPrices({ pricesAsOf }, rows, rate, now)).toBe(expected);
  });
});
