import type { MarketProduct } from "../marketProducts";

const SETS: Record<string, [name: string, era: string, generation: string, release: string]> = {
  SVI: ["Scarlet & Violet", "SV1", "Scarlet & Violet", "2023-03-31"],
  MEW: ["151", "SV3.5", "Scarlet & Violet", "2023-09-22"],
  OBF: ["Obsidian Flames", "SV3", "Scarlet & Violet", "2023-08-11"],
  PAR: ["Paradox Rift", "SV4", "Scarlet & Violet", "2023-11-03"],
  PRE: ["Prismatic Evolutions", "SV8.5", "Scarlet & Violet", "2025-01-17"],
  JTG: ["Journey Together", "SV9", "Scarlet & Violet", "2025-03-28"],
  DRI: ["Destined Rivals", "SV10", "Scarlet & Violet", "2025-05-30"],
  WHT: ["White Flare", "SV10.5", "Scarlet & Violet", "2025-07-18"],
  BLK: ["Black Bolt", "SV10.5", "Scarlet & Violet", "2025-07-18"],
  CPA: ["Champion's Path", "SWSH3.5", "Sword & Shield", "2020-09-25"],
  SSH: ["Sword & Shield", "SWSH1", "Sword & Shield", "2020-02-07"],
  EVS: ["Evolving Skies", "SWSH7", "Sword & Shield", "2021-08-27"],
  PGO: ["Pokemon GO", "SWSH10.5", "Sword & Shield", "2022-07-01"],
  SIT: ["Silver Tempest", "SWSH12", "Sword & Shield", "2022-11-11"],
  XY: ["XY", "XY1", "XY", "2014-02-05"],
  EVO: ["Evolutions", "XY12", "XY", "2016-11-02"],
  MEG: ["Mega Evolution", "ME1", "Mega Evolutions", "2025-09-26"],
  PFL: ["Phantasmal Flames", "ME2", "Mega Evolutions", "2025-11-14"],
};
const TYPES: Record<string, string> = {
  booster_box: "Booster Box",
  booster_pack: "Booster Pack",
  etb: "Elite Trainer Box",
  booster_bundle: "Booster Bundle",
  pokemon_center_etb: "Pokemon Center Exclusive Elite Trainer Box",
  premium_collection: "Premium Collection",
  ex_box: "ex Box",
  three_pack_blister: "3-Pack Blister",
  miscellaneous: "Miscellaneous",
  binder_collection: "Binder Collection",
  ultra_premium_collection: "Ultra-Premium Collection",
};

export function marketProduct(
  id: number,
  code: string,
  type: string,
  usd_price: number | null = 100,
  variant: string | null = null
): MarketProduct {
  const [name, era_number, generation, release_date] = SETS[code];
  return {
    id,
    sku: `PF-${id}`,
    usd_price,
    variant,
    sets: { name, code, era_number, release_date, generations: { name: generation } },
    product_types: { name: type, label: TYPES[type] },
  };
}

/** A slice of the real catalogue, with its awkward names. */
export const CATALOGUE: MarketProduct[] = [
  marketProduct(1, "DRI", "etb"),
  marketProduct(2, "DRI", "booster_bundle"),
  marketProduct(3, "DRI", "booster_box"),
  marketProduct(4, "DRI", "booster_pack"),
  marketProduct(5, "DRI", "pokemon_center_etb"),
  marketProduct(6, "DRI", "three_pack_blister", 26, "Kangaskhan"),
  marketProduct(7, "PRE", "etb"),
  marketProduct(8, "PRE", "pokemon_center_etb"),
  marketProduct(9, "PRE", "miscellaneous", 61, "Surprise Box"),
  marketProduct(10, "PRE", "miscellaneous", 242, "Costco 8-Pack"),
  marketProduct(11, "PRE", "binder_collection", 107, "Binder"),
  marketProduct(12, "PAR", "etb", 142, "Roaring Moon"),
  marketProduct(13, "PAR", "etb", 133, "Iron Valiant"),
  marketProduct(14, "MEW", "booster_bundle"),
  marketProduct(15, "MEW", "etb"),
  marketProduct(16, "MEW", "ultra_premium_collection"),
  marketProduct(17, "SVI", "booster_box"),
  marketProduct(18, "EVS", "booster_box"),
  marketProduct(19, "EVS", "booster_pack"),
  marketProduct(20, "CPA", "etb"),
  marketProduct(21, "PGO", "etb"),
  marketProduct(22, "XY", "booster_box"),
  marketProduct(23, "EVO", "booster_box"),
  marketProduct(24, "SSH", "booster_box"),
  marketProduct(25, "MEG", "booster_box", 274, "Enhanced Booster Box"),
  marketProduct(26, "MEG", "etb", 120, "Mega Lucario"),
  marketProduct(27, "MEG", "booster_bundle", 64, "Booster Bundle"),
  marketProduct(28, "PFL", "booster_box"),
  marketProduct(29, "OBF", "premium_collection", 103, "Charizard ex"),
  marketProduct(30, "SIT", "premium_collection", 293, "Eevee Evolutions"),
  marketProduct(31, "JTG", "booster_box", null),
  marketProduct(32, "WHT", "booster_bundle"),
  marketProduct(33, "BLK", "booster_bundle"),
];
