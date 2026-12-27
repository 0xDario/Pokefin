import { filterBySearch, rankBySearch, type SearchableProduct } from "../productSearch";
import { REAL_CATALOGUE } from "../testing/realCatalogue";

const SETS: Record<string, [name: string, era: string, released: string, generation: string]> = {
  SVI: ["Scarlet & Violet", "SV1", "2023-03-31", "Scarlet & Violet"],
  MEW: ["151", "SV3.5", "2023-09-22", "Scarlet & Violet"],
  SCR: ["Stellar Crown", "SV7", "2024-09-13", "Scarlet & Violet"],
  DRI: ["Destined Rivals", "SV10", "2025-05-30", "Scarlet & Violet"],
  EVS: ["Evolving Skies", "SWSH7", "2021-08-27", "Sword & Shield"],
  CPA: ["Champion's Path", "SWSH3.5", "2020-09-25", "Sword & Shield"],
  PGO: ["Pokemon GO", "SWSH10.5", "2022-07-01", "Sword & Shield"],
  EVO: ["Evolutions", "XY12", "2016-11-02", "XY"],
  CEL: ["Celebrations", "SWSH7.5", "2021-10-08", "Sword & Shield"],
  "30C": ["30th Celebration", "ME5.5", "2026-09-16", "Mega Evolutions"],
};
const TYPES: Record<string, string> = {
  booster_box: "Booster Box",
  etb: "Elite Trainer Box",
  pokemon_center_etb: "Pokemon Center Exclusive Elite Trainer Box",
  booster_bundle: "Booster Bundle",
  booster_pack: "Booster Pack",
  ultra_premium_collection: "Ultra-Premium Collection",
  build_and_battle_box: "Build & Battle Box",
};
let id = 0;
const product = (code: string, type: string, variant: string | null = null): SearchableProduct & { key: string } => {
  const [name, era_number, release_date, generation] = SETS[code];
  return {
    id: ++id, key: `${code} ${type}${variant ? ` ${variant}` : ""}`, variant,
    sets: { name, code, era_number, release_date, generations: { name: generation } },
    product_types: { name: type, label: TYPES[type] },
  };
};
const CATALOG = [
  product("SVI", "booster_box"), product("SVI", "etb", "Koraidon"), product("SVI", "etb", "Miraidon"),
  product("MEW", "etb"), product("MEW", "booster_bundle"), product("MEW", "ultra_premium_collection"),
  product("SCR", "etb"), product("DRI", "booster_box"), product("DRI", "booster_pack"),
  product("EVS", "booster_box"), product("EVS", "etb", "Flareon Jolteon Umbreon Leafeon"), product("EVS", "pokemon_center_etb", "Glaceon Vaporeon Sylveon Espeon"),
  product("CPA", "etb"), product("PGO", "etb"), product("EVO", "etb", "Mega Charizard Y"), product("EVO", "build_and_battle_box"),
  product("CEL", "ultra_premium_collection"), product("30C", "ultra_premium_collection", "Day"),
];
const found = (query: string) => filterBySearch(CATALOG, query).map((p) => p.key);
const best = (query: string) => rankBySearch(CATALOG, query)[0]?.key;

it.each([
  ["evolving skies booster box", "EVS booster_box"],
  ["Booster Box - Evolving Skies", "EVS booster_box"],
  ["evolving skies booster boxes", "EVS booster_box"],
  ["151 etb", "MEW etb"],
  ["sv151 upc", "MEW ultra_premium_collection"],
  ["pokemon 151 booster bundle", "MEW booster_bundle"],
  ["sv 3.5 bundle", "MEW booster_bundle"],
  ["DRI box", "DRI booster_box"],
  ["destined rivals pack", "DRI booster_pack"],
  ["champions path", "CPA etb"],
  ["champion’s path etb", "CPA etb"],
  ["umbreon etb", "EVS etb Flareon Jolteon Umbreon Leafeon"],
  ["pokemon center etb evolving skies", "EVS pokemon_center_etb Glaceon Vaporeon Sylveon Espeon"],
  ["scarlet and violet base booster box", "SVI booster_box"],
  ["build and battle", "EVO build_and_battle_box"],
  ["zard y", "EVO etb Mega Charizard Y"],
  ["celebrations upc", "CEL ultra_premium_collection"],
  ["30th celebration", "30C ultra_premium_collection Day"],
])("finds what people type: %s", (query, expected) => {
  expect(best(query)).toBe(expected);
});

it("needs every word to match, so extra words narrow the list", () => {
  expect(found("evolving skies")).toHaveLength(3);
  expect(found("evolving skies etb")).toHaveLength(2);
  expect(found("evolving skies upc")).toEqual([]);
});

it("treats an era number as exact and an era prefix as the whole era", () => {
  expect(found("SV1")).toEqual(["SVI booster_box", "SVI etb Koraidon", "SVI etb Miraidon"]);
  expect(found("swsh")).toHaveLength(6);
});

it.each([
  ["evolvng skies", "EVS booster_box"],
  ["destind rivals box", "DRI booster_box"],
  ["charzard", "EVO etb Mega Charizard Y"],
  ["umberon", "EVS etb Flareon Jolteon Umbreon Leafeon"],
])("forgives a typo when nothing matches exactly: %s", (query, expected) => {
  expect(best(query)).toBe(expected);
});

it("does not turn a typo in one word into a match on another product", () => {
  expect(found("151 xyzzy")).toEqual([]);
  expect(found("zzzzzz")).toEqual([]);
  expect(found("999")).toEqual([]);
  // "tin" is inside "Destined" and there are no tins in the catalogue.
  expect(found("tins")).toEqual([]);
});

it("does not take a case for the base set of an era", () => {
  expect(found("booster box case")).toEqual([]);
  expect(found("case")).toEqual([]);
  expect(found("base booster box")).toEqual(["SVI booster_box"]);
});

it("ignores filler words next to others", () => {
  expect(found("the sealed pokemon tcg evolving skies set")).toHaveLength(3);
  expect(found("evolving skies sealed product")).toHaveLength(3);
  expect(found("sealed xyzzy")).toEqual([]);
});

it.each(["sealed", "cards", "Pokémon cards", "sealed products", "trading card game", "the"])(
  "shows everything, as without a search, for a word that fits every product: %s",
  (query) => {
    expect(filterBySearch(CATALOG, query)).toEqual(CATALOG);
    expect(rankBySearch(CATALOG, query)).toEqual(rankBySearch(CATALOG, ""));
  }
);

describe("the name of a set", () => {
  const setNames = [...new Set(REAL_CATALOGUE.map((p) => p.sets!.name!))];
  const bestSet = (query: string) => rankBySearch(REAL_CATALOGUE, query)[0]?.sets?.name;

  it("puts that set first, also when an era has the same name", () => {
    expect(setNames.length).toBeGreaterThan(60);
    expect(setNames.filter((name) => bestSet(name) !== name)).toEqual([]);
  });

  it("puts its booster box first", () => {
    const withBox = REAL_CATALOGUE.filter((p) => p.product_types?.name === "booster_box");
    expect(withBox.length).toBeGreaterThan(40);
    const wrong = withBox.filter((p) => {
      const first = rankBySearch(REAL_CATALOGUE, `${p.sets!.name} booster box`)[0];
      return first.sets!.name !== p.sets!.name || first.product_types!.name !== "booster_box";
    });
    expect(wrong).toEqual([]);
  });

  it.each([
    // An era whose name contains that of an older set.
    ["mega evolutions", "Mega Evolution"],
    ["scarlet and violet etb", "Scarlet & Violet"],
    ["scarlet violet 151", "151"],
    ["sword shield evolving skies", "Evolving Skies"],
    ["go", "Pokemon GO"],
  ])("goes by the longest name in %s", (query, expected) => {
    expect(bestSet(query)).toBe(expected);
  });
});

it("returns everything for a blank search and nothing for symbols", () => {
  expect(found("   ")).toHaveLength(CATALOG.length);
  expect(found("🔥")).toEqual([]);
  expect(found("???")).toEqual([]);
});

it("keeps the given order when filtering, and puts newer sets first when ranking", () => {
  expect(found("etb")[0]).toBe("SVI etb Koraidon");
  expect(best("etb")).toBe("SCR etb");
});

it("copes with products that have no set or type", () => {
  const bare = { id: 1, variant: "Mystery", sets: null, product_types: null };
  expect(filterBySearch([bare], "mystery")).toEqual([bare]);
});
