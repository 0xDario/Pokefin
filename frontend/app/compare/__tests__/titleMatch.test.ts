import { createTitleMatcher } from "../titleMatch";
import { CATALOGUE } from "../testing/catalogue";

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
  ["Destined Rivals 3-Pack Blister Kangaskhan plus Booster Pack", null, /names more than one product/],
  ["Japanese Black Bolt Booster Box", null, /another language/],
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
  ["Eevee Evolutions Premium Collection", null, /We do not track a Premium Collection for Evolutions/],
  // Not in the catalogue.
  ["Obsidian Flames Booster Box", null, /We do not track a Booster Box for Obsidian Flames/],
  ["Umbreon VMAX 215/203", null, /does not name a sealed product/],
  ["Booster Box", null, /could not find a set/],
  ["", null, /does not name a sealed product/],
])("does not claim to be sure of %p", (title, suggestion, reason) => {
  const result = match(title);
  // A guess to confirm, unless the title names nothing we track.
  expect(result.kind).toBe(/several|more than one|says|exactly|does not say/.test(result.reason) ? "doubtful" : "none");
  expect(result.product?.id ?? null).toBe(suggestion);
  expect(result.reason).toMatch(reason);
});

it("offers each product a title names together", () => {
  expect(match("Destined Rivals ETB + Pokemon Center ETB").candidates.map((p) => p.id)).toEqual([1, 5]);
});

it("offers the versions to choose from", () => {
  expect(match("Paradox Rift ETB").candidates.map((p) => p.id)).toEqual([12, 13]);
});
