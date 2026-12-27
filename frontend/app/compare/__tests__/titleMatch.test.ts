import { createTitleMatcher } from "../titleMatch";
import { marketProductName } from "../marketProducts";
import { CATALOGUE, marketProduct } from "../testing/catalogue";

const match = createTitleMatcher(CATALOGUE);

it.each([
  ["Destined Rivals Booster Box", 3],
  ["Pokémon TCG: Scarlet & Violet - Destined Rivals Booster Display Box (36 Packs)", 3],
  ["SV10 Destined Rivals Booster Box - English - Factory Sealed", 3],
  ["Destined Rivals (Booster Bundle)", 2],
  ["Destined Rivals ETB Elite Trainer Box with 9 Booster Packs", 1],
  ["Pokemon Center ETB - Destined Rivals Elite Trainer Box", 5],
  ["DRI Destined Rivals ETB", 1],
  ["Destined Rivals Elite Trainer Box (Pokemon Center Exclusive)", 5],
  ["Prismatic Evolutions PC ETB", 8],
  ["Destined Rivals 3-Pack Blister Kangaskhan", 6],
  ["Prismatic Evolutions Surprise Box", 9],
  ["Pokemon Prismatic Evolutions Binder Collection", 11],
  ["Paradox Rift Elite Trainer Box - Roaring Moon", 12],
  ["Scarlet and Violet 151 Booster Bundle", 14],
  ["Pokemon 151 UPC", 16],
  ["Scarlet & Violet Base Set Booster Box", 17],
  ["Sword & Shield: Evolving Skies Booster Box", 18],
  ["SWSH7 Booster Box", 18],
  ["Champion’s Path Elite Trainer Box", 20],
  ["Pokémon GO Elite Trainer Box 2022", 21],
  ["XY Booster Box", 22],
  ["XY Evolutions Booster Boxes", 23],
  ["Mega Evolution Enhanced Booster Box", 25],
  ["Mega Evolution - Phantasmal Flames Booster Box", 28],
  ["Black Bolt Booster Bundle", 33],
  ["Cosmic Eclipse Premium Collection - TAG TEAM Generations", 40],
  // The packs are what is in the box.
  ["Destined Rivals ETB (9 Booster Packs)", 1],
  ["Pokemon Destined Rivals ETB with 9 Booster Packs", 1],
  ["Destined Rivals ETB with 10 packs", 1],
  ["Destined Rivals Pokemon Center ETB (11 Booster Packs)", 5],
  ["Destined Rivals Booster Box (36 Booster Packs)", 3],
  ["Destined Rivals Booster Box 36ct", 3],
  // One listing, several variants: the option says which.
  ["Destined Rivals ETB / Pokemon Center ETB (ETB)", 1],
  ["Destined Rivals ETB / Pokemon Center ETB (Pokemon Center ETB)", 5],
  ["Destined Rivals Booster Box / Booster Bundle (Booster Box)", 3],
  ["Destined Rivals Booster Box / Booster Bundle (Booster Bundle, English)", 2],
  ["White Flare / Black Bolt Booster Bundle (Black Bolt)", 33],
  ["Destined Rivals Elite Trainer Box / ETB", 1],
  ["Destined Rivals Booster Box (Sealed Box)", 3],
  ["Destined Rivals Booster (Box)", 3],
  ["Destined Rivals Booster Bundle Box", 2],
  // "Pokemon Center" belongs to the ETB it stands beside, not to the one behind the sign.
  ["Destined Rivals ETB / ETB (Pokemon Center) (ETB)", 1],
  ["Destined Rivals Elite Trainer Box (Pokemon Center) / Elite Trainer Box (Elite Trainer Box)", 1],
  ["Destined Rivals ETB / Pokemon Center (ETB)", 1],
  ["Destined Rivals ETB / ETB (Pokemon Center) (Pokemon Center)", 5],
  ["Destined Rivals ETB, Pokemon Center", 5],
  ["Destined Rivals - Pokemon Center (Elite Trainer Box)", 5],
  ["Destined Rivals Elite Trainer Box (Pokemon Center) (Elite Trainer Box)", 5],
  ["Destined Rivals ETB with 9 boosters", 1],
  // The "&" of the set joins no products.
  ["ETB - Scarlet & Violet Paradox Rift Elite Trainer Box Roaring Moon", 12],
  // The era's name in front of a set, or behind it, is not its first set.
  ["Scarlet & Violet - Destined Rivals Booster Box", 3],
  ["Scarlet & Violet: Destined Rivals Booster Box (English)", 3],
  ["Destined Rivals Booster Box - Scarlet & Violet", 3],
  ["Destined Rivals Booster Box | Scarlet & Violet | Pokemon TCG", 3],
  ["Destined Rivals Booster Box, Scarlet & Violet Series", 3],
  ["Prismatic Evolutions Special Collection Snorlax ex & Blissey ex - Scarlet & Violet", 49],
  // A listing of several versions: the option says which.
  ["Paradox Rift ETB - Roaring Moon / Iron Valiant (Iron Valiant)", 13],
  ["Paradox Rift ETB - Roaring Moon / Iron Valiant (Roaring Moon)", 12],
  // The normal ETB, said the other way round.
  ["Destined Rivals ETB (Non Pokemon Center)", 1],
  ["Destined Rivals ETB - Not Pokemon Center", 1],
  ["Destined Rivals Non-PC ETB", 1],
  ["Destined Rivals ETB (Regular)", 1],
  ["Destined Rivals ETB - Pokemon Center or Regular (Regular)", 1],
  ["Destined Rivals ETB - Pokemon Center or Regular (Pokemon Center)", 5],
  ["Destined Rivals ETB / Pokemon Center ETB (Standard)", 1],
  // Signs and pictures say nothing about the product.
  ["Pokémon™ Destined Rivals® Booster Box 🔥🇨🇦", 3],
  ["Destined Rivals Booster Box", 3],
  ["Destined Rivals Booster Box (2025-05-30)", 3],
  // The set's number behind the name of the series.
  ["Pokemon TCG: Scarlet & Violet 10 Destined Rivals Booster Bundle", 2],
  ["Scarlet & Violet 10: Destined Rivals Booster Box", 3],
  ["Scarlet and Violet 8.5 Prismatic Evolutions ETB", 7],
  ["Scarlet & Violet 3.5 151 Booster Bundle", 14],
  ["Mega Evolution 2 Phantasmal Flames Booster Bundle", 44],
  ["Mega Evolutions 02 Phantasmal Flames Booster Bundle", 44],
  ["Sword & Shield #7 Evolving Skies Booster Box", 18],
  ["XY 12 Evolutions Booster Box", 23],
  ["Destined Rivals Booster Box - Scarlet & Violet 10", 3],
  ["Destined Rivals Booster Box | Scarlet & Violet 10", 3],
  ["Destined Rivals Booster Box | Scarlet & Violet 10 | Sealed", 3],
  ["Scarlet & Violet 10 | Destined Rivals Booster Box", 3],
  ["Destined Rivals Booster Box (Scarlet & Violet 10)", 3],
  ["Destined Rivals (Scarlet & Violet 10) Booster Box", 3],
  ["Prismatic Evolutions [Scarlet & Violet 8.5] ETB", 7],
  ["Destined Rivals - Scarlet & Violet 10 - Booster Box", 3],
  ["Destined Rivals \u2013 Scarlet & Violet 10 \u2013 Booster Box", 3],
  ["Destined Rivals\u2014Scarlet & Violet 10\u2014Booster Box", 3],
  ["Destined Rivals: Scarlet & Violet 10: Booster Box", 3],
  ["Destined Rivals \u2022 Scarlet & Violet 10 \u2022 Booster Box", 3],
  ["Phantasmal Flames - Mega Evolution 2 - Booster Bundle", 44],
  ["Scarlet & Violet 10 Destined Rivals Booster Box (Scarlet & Violet 10)", 3],
  // A plural alone is one box, also behind the set's number.
  ["XY12 Booster Boxes", 23],
  ["XY 12 Booster Boxes", 23],
  ["Evolutions XY 12 Booster Boxes", 23],
  ["Evolutions Booster Box - XY 12", 23],
  ["Evolutions Booster Box - XY12 - Sealed", 23],
  ["Lost Thunder SM 8 Elite Trainer Box (8 packs)", 39],
  // LOT is the code of Lost Thunder.
  ["Lost Thunder (LOT) Booster Box", 38],
  ["Lost Thunder LOT Elite Trainer Box", 39],
])("is sure that %p names product %i", (title, id) => {
  expect(match(title)).toMatchObject({ kind: "sure", product: { id }, reason: "" });
});

it.each<[title: string, suggestion: number | null, reason: RegExp]>([
  // Not one sealed English unit of the product.
  ["Destined Rivals Booster Box Case (6 boxes)", 3, /case or several units/],
  ["Destined Rivals Booster Box x2", 3, /case or several units/],
  ["Destined Rivals Booster Bundle Display", 2, /case or several units/],
  ["Destined Rivals ETB + Pokemon Center ETB", null, /names more than one product/],
  ["Destined Rivals Booster Box & Destined Rivals Booster Box", null, /names more than one product/],
  ["Destined Rivals Booster Box + Destined Rivals Booster Box (Destined Rivals)", null, /names more than one product/],
  ["Scarlet & Violet Booster Box & Scarlet & Violet Booster Box (Scarlet & Violet)", null, /names more than one product/],
  ["Destined Rivals 3-Pack Blister Kangaskhan plus Booster Pack", null, /names more than one product/],
  ["Destined Rivals ETB / Pokemon Center ETB", null, /names more than one product/],
  ["Destined Rivals ETB / Pokemon Center", null, /names more than one product/],
  ["Destined Rivals Pokemon Center / ETB", null, /names more than one product/],
  ["Destined Rivals ETB / ETB (Pokemon Center)", null, /names more than one product/],
  // One product with two names, or a list? The option does not say.
  ["Destined Rivals ETB, Pokemon Center (ETB)", null, /names more than one product/],
  ["Destined Rivals ETB - Pokemon Center ETB (ETB)", null, /names more than one product/],
  // 151 is the set, not a number of packs.
  ["151 Booster Pack / Ultra-Premium Collection", null, /names more than one product/],
  ["Destined Rivals Booster Box, Booster Bundle", null, /names more than one product/],
  ["Destined Rivals Booster Box | ETB", null, /names more than one product/],
  ["Destined Rivals Kangaskhan 3-Pack Blister / Booster Pack", null, /names more than one product/],
  ["Destined Rivals ETB with free Booster Pack", null, /names more than one product/],
  // Packs in the box are named with "with" or in brackets. These come on top.
  ["Destined Rivals ETB + 9 Booster Packs", null, /names more than one product/],
  ["Destined Rivals ETB plus 9 packs", null, /names more than one product/],
  ["Destined Rivals ETB & 9 boosters", null, /names more than one product/],
  ["9 Booster Packs + Destined Rivals ETB", null, /names more than one product/],
  ["Destined Rivals Booster Box and 36 Booster Packs", null, /names more than one product/],
  ["Destined Rivals Booster Box (Booster Pack)", null, /names more than one product/],
  ["Destined Rivals Mega Evolution Booster Bundle", null, /several versions|more than one set/],
  ["Destined Rivals / Obsidian Flames Booster Box", null, /more than one set/],
  ["Destined Rivals Booster Box (Scarlet & Violet)", null, /more than one set/],
  ["Scarlet & Violet Booster Box - Destined Rivals Booster Box", null, /more than one set/],
  ["Destined Rivals Booster Box | Scarlet & Violet 9", null, /more than one set/],
  ["Destined Rivals Booster Box (Scarlet & Violet 9)", null, /more than one set/],
  ["Black Bolt & White Flare Booster Bundle", null, /names more than one product/],
  // Letters we cannot read are another language.
  ["Pokemon 151 Booster Pack 日本語版", null, /another language/],
  ["Pokemon 151 Booster Pack (中文)", null, /another language/],
  ["Pokemon 151 Booster Pack (한국어)", null, /another language/],
  ["Pokemon 151 Booster Pack 🇯🇵", null, /another language/],
  // Nor are these one unit.
  ["Destined Rivals Booster Box (½ Box)", 3, /part of a unit/],
  ["Destined Rivals Booster Box 1/2", 3, /part of a unit/],
  ["Destined Rivals Booster Box ×２", 3, /case or several units/],
  ["Destined Rivals Booster Box ②", 3, /also says "2"/],
  ["Destined Rivals Booster Box (Nine Boxes)", 3, /also says "nine"/],
  ["Destined Rivals Booster Box (2pcs)", 3, /also says "2 pcs"/],
  ["Pokemon 151 Booster Pack Set", 50, /case or several units/],
  // Another version than the one we track, or a thing that belongs to it.
  ["Pokemon 151 Alakazam ex Box", 45, /^The title says "alakazam", not "Zapdos"\.$/],
  ["Destined Rivals ETB Pokemon Center or Regular", null, /names more than one product/],
  ["Destined Rivals Pokemon Center ETB (Regular)", null, /names more than one product/],
  ["Destined Rivals Elite Trainer Box (10 Pack)", 1, /says "10 pack", which can mean several units/],
  ["Destined Rivals ETB 10 Pack", 1, /says "10 pack", which can mean several units/],
  ["Destined Rivals Booster Bundle 4-Pack", 2, /says "4 pack", which can mean several units/],
  ["Destined Rivals Booster Bundle / Box", 2, /also says "box"/],
  ["Destined Rivals ETB / Box", 1, /also says "box"/],
  ["Destined Rivals Booster Bundle (Box)", 2, /also says "box"/],
  ["Destined Rivals ETB (2)", 1, /also says "2"/],
  ["Lost Thunder Booster Box Lot", 38, /case or several units/],
  ["Lost Thunder (LOT) Booster Box Lot of 6", 38, /case or several units/],
  ["Japanese Black Bolt Booster Box", null, /another language/],
  ["Destined Rivals ETB with 65 sleeves and 9 Booster Packs", 1, /also says "65 sleeves"/],
  ["Destined Rivals ETB (damaged)", 1, /also says "damaged"/],
  ["Destined Rivals Booster Box and Elite Trainer Box", null, /names more than one product/],
  // The version matters.
  ["Paradox Rift Elite Trainer Box", null, /several versions/],
  ["Mega Evolution Elite Trainer Box", 26, /does not say "Mega Lucario"/],
  ["Mega Evolution Booster Box", 25, /does not say "Enhanced Booster Box"/],
  ["SV10.5 Booster Bundle", null, /several versions/],
  // The set is missing or misspelled.
  ["Charizard ex Premium Collection", 29, /does not name the set exactly/],
  ["Evolvng Skies Booster Box", 18, /does not name the set exactly/],
  ["Eevee Evolutions Premium Collection", 30, /does not name the set exactly/],
  ["Eevee Evolutions Premium Collection Vaporeon Jolteon Flareon", 30, /also says "vaporeon jolteon flareon"/],
  ["Pokemon TCG Eevee Evolutions V Premium Collection", 30, /also says "v"/],
  // A set we do not track, behind the name of its era.
  ["XY Flashfire Booster Box", 22, /also says "flashfire"\. If that is the name of a set, this is another product/],
  // Only the era is there.
  ["Pokémon TCG: Sword & Shield Ultra-Premium Collection - Charizard", 34, /does not name the set exactly/],
  ["Pokémon Scarlet & Violet Greninja ex Special Illustration Collection", 36, /does not name the set exactly/],
  ["Sword & Shield Evolvng Skies Booster Box", 18, /does not name the set exactly/],
  ["Sword & Shield Evolvng Skies Booster Box Case", 18, /case or several units/],
  ["Sword & Shield Ultra-Premium Collection", null, /fits several products/],
  ["Sword & Shield Ultra-Premium Collection - Pikachu", null, /could not tell which Sword & Shield Ultra-Premium/],
  ["Sword & Shield Booster Box damaged", 24, /also says "damaged"/],
  ["Evolvng Skies Booster Box - Sealed Product", 18, /does not name the set exactly/],
  ["Booster Box Products", null, /could not find a set/],
  // Not in the catalogue.
  ["Obsidian Flames Booster Box", null, /We do not track a Booster Box for Obsidian Flames/],
  ["Obsidian Flames ETB", null, /We do not track an Elite Trainer Box for/],
  ["Umbreon VMAX 215/203", null, /does not name a sealed product/],
  ["Booster Box", null, /could not find a set/],
  ["", null, /does not name a sealed product/],
])("does not claim to be sure of %p", (title, suggestion, reason) => {
  const result = match(title);
  // A guess to confirm, unless the title names nothing we track.
  expect(result.kind).toBe(/several|part of|more than one|says|exactly|does not say|could not tell/.test(result.reason) ? "doubtful" : "none");
  expect(result.product?.id ?? null).toBe(suggestion);
  expect(result.reason).toMatch(reason);
});

it.each([
  ["Scarlet & Violet Booster Box - Sealed Product", /also says "product"/],
  ["Scarlet & Violet Booster Box Products", /also says "products"/],
  ["Scarlet & Violet Booster Box x2 sets", /case or several units/],
])("still suggests the era's first set for %p", (title, reason) => {
  // More boxes of the era than the visitor is offered: they could push it out.
  const boxes = ["MEW", "OBF", "PAR", "PRE", "JTG", "WHT", "BLK", "PAF", "SFA"].map((code, i) =>
    marketProduct(900 + i, code, "booster_box")
  );
  const result = createTitleMatcher([...CATALOGUE, ...boxes])(title);
  expect(result.product?.id).toBe(17);
  expect(result.reason).toMatch(reason);
  expect(result.candidates[0].id).toBe(17);
});

// Both orders, every way to write the two products, every sign between them.
const CENTER_ETBS = [
  "Pokemon Center ETB", "Pokemon Center Elite Trainer Box", "PC ETB", "ETB Pokemon Center",
  "ETB (Pokemon Center)", "Elite Trainer Box (Pokemon Center)", "Pokemon Center Exclusive ETB",
];
const PAIRS = [" / ", " & ", " + ", " or ", " and ", " | ", ", "].flatMap((sign) =>
  ["ETB", "Elite Trainer Box"].flatMap((etb) =>
    CENTER_ETBS.flatMap((center) => [
      { etb, center, title: `Destined Rivals ${etb}${sign}${center}` },
      { etb, center, title: `Destined Rivals ${center}${sign}${etb}` },
    ])
  )
);

it("reads a listing with a normal and a Pokemon Center ETB by its option, and asks without one", () => {
  for (const { title, etb, center } of PAIRS) {
    expect([title, match(title).kind, match(title).product]).toEqual([title, "doubtful", null]);
    expect([title, etb, match(`${title} (${etb})`).product?.id]).toEqual([title, etb, 1]);
    expect([title, etb, match(`${title} (${etb})`).kind]).toEqual([title, etb, "sure"]);
    expect([title, center, match(`${title} (${center})`).product?.id]).toEqual([title, center, 5]);
    expect([title, center, match(`${title} (${center})`).kind]).toEqual([title, center, "sure"]);
  }
});

// Each era's first set, which shares the era's name, beside another set of the era.
const FIRST_SETS: [first: string, id: number, other: string, id: number, type: string][] = [
  ["Scarlet & Violet", 17, "Destined Rivals", 3, "Booster Box"],
  ["Scarlet and Violet", 17, "Destined Rivals", 3, "Booster Box"],
  ["Sword & Shield", 24, "Evolving Skies", 18, "Booster Box"],
  ["Sun & Moon", 43, "Lost Thunder", 38, "Booster Box"],
  ["XY", 22, "Evolutions", 23, "Booster Box"],
  ["XY", 22, "Sword & Shield", 24, "Booster Box"],
  ["Mega Evolution", 27, "Phantasmal Flames", 44, "Booster Bundle"],
];

it.each(FIRST_SETS)("tells %p (%i) from %p (%i) in one listing by the option, and asks without one", (first, firstId, other, otherId, type) => {
  for (const sign of [" / ", " + ", " & ", " and ", " or ", " | ", ", "]) {
    for (const title of [
      `${first}${sign}${other} ${type}`,
      `${other}${sign}${first} ${type}`,
      `${first} ${type}${sign}${other} ${type}`,
      `${other} ${type}${sign}${first} ${type}`,
    ]) {
      expect([title, match(title).kind, match(title).product]).toEqual([title, "doubtful", null]);
      for (const [name, id] of [[first, firstId], [other, otherId]] as const) {
        for (const option of [name, `${name} ${type}`]) {
          const { kind, product } = match(`${title} (${option})`);
          expect([title, option, kind, product?.id]).toEqual([title, option, "sure", id]);
        }
      }
    }
  }
});

it.each([
  "Pokemon 151 Alakazam ex Box",
  "Destined Rivals 3-Pack Blister Yanma",
  "Lost Origin Ultra-Premium Collection Pikachu",
  "Obsidian Flames Premium Collection Tyranitar ex",
  "Paldean Fates Tech Sticker Collection Shroodle",
  "Prismatic Evolutions Accessory Pouch Special Collection",
  "Destined Rivals Elite Trainer Box Card Sleeves",
  "Destined Rivals ETB Acrylic Protector",
  "Destined Rivals Booster Box Empty",
  "Destined Rivals ETB Code Card",
  "Destined Rivals Booster Box Nine Boxes",
  "Destined Rivals Booster Box (Seven)",
  "Destined Rivals Booster Box (Double)",
  "Destined Rivals Booster Box (Triple)",
  "Destined Rivals Booster Box (Duo)",
  "Destined Rivals Booster Box ½",
  "XY Flashfire Booster Box",
  "Skies Booster Box",
  "Sword & Shield Booster Box damaged",
  "Destined Rivals Booster Box x 2",
  "Destined Rivals Booster Box (Two Boxes)",
  "Destined Rivals Booster Box (Single Pack)",
  "Destined Rivals Booster Box (Carton)",
  // Another set's number, and numbers that can count boxes.
  "Scarlet & Violet 9 Destined Rivals Booster Box",
  "Scarlet & Violet 5 Prismatic Evolutions ETB",
  "Scarlet & Violet 8 Prismatic Evolutions ETB",
  "Scarlet & Violet 10.5 Destined Rivals Booster Box",
  "Scarlet & Violet Destined Rivals 10 Booster Box",
  "Destined Rivals - Scarlet & Violet 10 Booster Boxes",
  "Destined Rivals - Scarlet & Violet 10-Booster Box",
  "Destined Rivals - Scarlet & Violet 10 Booster Box - Sealed",
  "Destined Rivals - Scarlet & Violet - 10 - Booster Box",
  "Destined Rivals - Scarlet & Violet 9 - Booster Box",
  "Destined Rivals - Scarlet & Violet 10 - 10 Booster Boxes",
  "Destined Rivals - Scarlet & Violet 10 - Scarlet & Violet 10 Booster Boxes",
  "Destined Rivals Booster Box - Scarlet & Violet 10 sealed boxes",
  "Scarlet & Violet - 10 Destined Rivals Booster Boxes",
  "Scarlet & Violet, 10 Destined Rivals Booster Boxes",
  "Destined Rivals Booster Box - Scarlet & Violet (10)",
  "Destined Rivals Booster Box | Scarlet & Violet (10)",
  "Destined Rivals Booster Box | Scarlet & Violet 10 boxes",
  "Destined Rivals Booster Box (Scarlet & Violet 10 boxes)",
  "Destined Rivals Booster Box (Scarlet & Violet 10) - Scarlet & Violet 10 boxes",
  "Destined Rivals [Scarlet & Violet 10] Booster Box | Scarlet & Violet 10 sealed boxes",
  // The short name of a series and a number of boxes.
  "Evolutions Booster Box - XY 12 boxes",
  "Evolutions Booster Box XY 12 sealed boxes",
  "Evolutions Booster Box - XY 12 Booster Boxes",
  "Evolutions Booster Box (XY 12 Displays)",
  "Lost Thunder Elite Trainer Box - SM 8 boxes",
  "Lost Thunder ETB SM 8 ETBs",
  "Destined Rivals Booster Box - SV 10 boxes",
  "Destined Rivals Booster Box - SV - 10 boxes",
  "151 Booster Pack - SV 3 packs",
  "XY 12 boxes - Evolutions Booster Box",
  "Destined Rivals (Scarlet & Violet 9) Booster Box",
  "Destined Rivals (Scarlet & Violet, 10) Booster Box",
  "Mega Evolution - 2 Phantasmal Flames Booster Bundles",
  "Mega Evolution 2 x Phantasmal Flames Booster Bundle",
])("wants a look at %p itself before it is accepted", (title) => {
  expect(match(title)).toMatchObject({ kind: "doubtful", careful: true });
});

it("does not take a condition for a version", () => {
  expect(match("Pokemon 151 ex Box dented")).toMatchObject({ product: { id: 45 }, reason: 'The title also says "dented".' });
  expect(match("Pokemon 151 Alakazam ex Box dented").reason).toBe('The title says "alakazam", not "Zapdos".');
});

it.each(["Destined Rivals ETB dented", "Destined Rivals Booster Box damaged"])("offers %p with the others", (title) => {
  expect(match(title)).toMatchObject({ kind: "doubtful", careful: false });
});

it("does not take pieces for Pokemon Center", () => {
  expect(match("Destined Rivals ETB (1 pc)").product?.id).toBe(1);
  expect(match("Pokemon 151 PC Elite Trainer Box").kind).not.toBe("sure");
});

it("reads any word a title can hold", () => {
  expect(match("Constructor set").kind).toBe("none");
  expect(match("Destined Rivals ETB constructor").product?.id).toBe(1);
});

it("gives the same answer whatever the order of the catalogue", () => {
  const reversed = createTitleMatcher([...CATALOGUE].reverse());
  for (const title of [
    "Destined Rivals Booster Box (36 Booster Packs)",
    "Destined Rivals ETB / Pokemon Center ETB",
    "Paradox Rift ETB",
    "Sword & Shield Ultra-Premium Collection",
  ]) {
    expect(reversed(title)).toEqual(match(title));
  }
});

it("recognises every product by its own name, with the set's code", () => {
  for (const product of CATALOGUE) {
    const title = `Pokémon TCG: ${marketProductName(product)} (${product.sets?.code})`;
    expect([title, match(title).product?.id]).toEqual([title, product.id]);
    expect([title, match(title).kind]).toEqual([title, "sure"]);
  }
});

it("offers each product a title names together", () => {
  expect(match("Destined Rivals ETB + Pokemon Center ETB").candidates.map((p) => p.id)).toEqual([1, 5]);
});

it("offers the versions to choose from", () => {
  expect(match("Paradox Rift ETB").candidates.map((p) => p.id)).toEqual([12, 13]);
});
