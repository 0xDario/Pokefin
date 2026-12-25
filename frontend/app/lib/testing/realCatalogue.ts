import type { CatalogProduct } from "../portfolio";

/**
 * Every product the site tracked on 2026-12-24, for tests that must hold for the
 * whole catalogue. One line per set: code, name, era number, series, the types
 * without a version, then each version as type=version.
 */
const SETS = `
XY|XY|XY1|XY|booster_box booster_pack|etb=Xerneas|etb=Yveltal
FFI|Furious Fists|XY3|XY|etb booster_pack booster_box
ROS|Roaring Skies|XY6|XY|etb booster_box booster_pack
AOR|Ancient Origins|XY7|XY|etb booster_box booster_pack
BKT|BREAKthrough|XY8|XY|booster_pack booster_box|etb=Mewtwo X|etb=Mewtwo Y
BKP|BREAKpoint|XY9|XY|etb booster_pack booster_box
GEN|Generations|XY9.5|XY|etb|super_premium_collection=Mew & Mewtwo
FCO|Fates Collide|XY10|XY|etb booster_pack booster_box
STS|Steam Siege|XY11|XY|etb booster_pack booster_box
EVO|Evolutions|XY12|XY|booster_pack booster_box|etb=Mega Charizard Y|etb=Mega Blastoise|premium_collection=Premium Trainer's XY
SUM|Sun & Moon|SM1|Sun & Moon|booster_box booster_pack|etb=Solgaleo|etb=Lunala
GRI|Guardians Rising|SM2|Sun & Moon|etb booster_box booster_pack
BUS|Burning Shadows|SM3|Sun & Moon|etb booster_box booster_pack
SLG|Shining Legends|SM3.5|Sun & Moon|etb|premium_collection=Premium Powers|super_premium_collection=Ho-Oh GX
CIN|Crimson Invasion|SM4|Sun & Moon|etb booster_box booster_pack
UPR|Ultra Prism|SM5|Sun & Moon|booster_box booster_pack|etb=Dawn Wings Necrozma|etb=Dusk Mane Necrozma
FLI|Forbidden Light|SM6|Sun & Moon|etb booster_box booster_pack
CES|Celestial Storm|SM7|Sun & Moon|etb booster_box booster_pack
DRM|Dragon Majesty|SM7.5|Sun & Moon|etb super_premium_collection
LOT|Lost Thunder|SM8|Sun & Moon|etb booster_box booster_pack
TEU|Team Up|SM9|Sun & Moon|etb booster_box booster_pack|premium_collection=Pikachu & Zekrom GX
UNB|Unbroken Bonds|SM10|Sun & Moon|etb booster_box booster_pack|premium_collection=Reshiram & Charizard GX
UNM|Unified Minds|SM11|Sun & Moon|etb booster_box booster_pack
HIF|Hidden Fates|SM11.5|Sun & Moon|etb ultra_premium_collection
CEC|Cosmic Eclipse|SM12|Sun & Moon|etb booster_box booster_pack|premium_collection=TAG TEAM Generations
SSH|Sword & Shield|SWSH1|Sword & Shield|booster_box booster_pack|etb=Zacian|etb=Zamazenta
RCL|Rebel Clash|SWSH2|Sword & Shield|etb booster_box booster_pack
DAA|Darkness Ablaze|SWSH3|Sword & Shield|etb booster_box booster_pack
CPA|Champion's Path|SWSH3.5|Sword & Shield|etb booster_pack
VIV|Vivid Voltage|SWSH4|Sword & Shield|etb booster_box booster_pack|ultra_premium_collection=Zacian & Zamazenta|etb=ETB Plus Zacian|etb=ETB Plus Zamazenta
SHF|Shining Fates|SWSH4.5|Sword & Shield|etb booster_pack
BST|Battle Styles|SWSH5|Sword & Shield|booster_box booster_pack|etb=Single Strike Urshifu|etb=Rapid Strike Urshifu
CRE|Chilling Reign|SWSH6|Sword & Shield|booster_box booster_pack|etb=Ice Rider Calyrex|pokemon_center_etb=Ice Rider Calyrex|pokemon_center_etb=Shadow Rider Calyrex|etb=Shadow Rider Calyrex
EVS|Evolving Skies|SWSH7|Sword & Shield|booster_box booster_pack|etb=Flareon Jolteon Umbreon Leafeon|pokemon_center_etb=Glaceon Vaporeon Sylveon Espeon|pokemon_center_etb=Jolteon Flareon Umbreon Leafeon|etb=Glaceon Vaporeon Sylveon Espeon
CEL|Celebrations|SWSH7.5|Sword & Shield|etb pokemon_center_etb ultra_premium_collection booster_pack|premium_collection=Pikachu V-UNION Playmat
FST|Fusion Strike|SWSH8|Sword & Shield|etb pokemon_center_etb booster_box build_and_battle_box booster_pack|premium_collection=Eevee Evolution VMAX (Set of 3)
BRS|Brilliant Stars|SWSH9|Sword & Shield|etb pokemon_center_etb booster_box booster_pack|premium_collection=Lucario VSTAR
ASR|Astral Radiance|SWSH10|Sword & Shield|etb pokemon_center_etb booster_box booster_pack|premium_collection=Darkrai VSTAR|premium_collection=Kleavor VSTAR
PGO|Pokemon GO|SWSH10.5|Sword & Shield|etb pokemon_center_etb deck_holder_collection booster_pack
LOR|Lost Origin|SWSH11|Sword & Shield|etb pokemon_center_etb booster_box booster_bundle booster_pack|ultra_premium_collection=Charizard|ultra_premium_collection=Arceus VSTAR|premium_collection=Shaymin VSTAR
SIT|Silver Tempest|SWSH12|Sword & Shield|etb pokemon_center_etb booster_box booster_bundle booster_pack|premium_collection=Eevee Evolutions
CRZ|Crown Zenith|SWSH12.5|Sword & Shield|etb pokemon_center_etb booster_pack booster_bundle
SVI|Scarlet & Violet|SV1|Scarlet & Violet|booster_bundle booster_box booster_pack|etb=Miraidon|etb=Koraidon|pokemon_center_etb=Koraidon|pokemon_center_etb=Miraidon
PAL|Paldea Evolved|SV2|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack|ex_box=Mimikyu ex
OBF|Obsidian Flames|SV3|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack|premium_collection=Charizard ex
MEW|151|SV3.5|Scarlet & Violet|etb booster_bundle pokemon_center_etb booster_pack ultra_premium_collection|ex_box=Zapdos|premium_collection=Venusaur & Blastoise ex|premium_collection=Blooming Waters
PAR|Paradox Rift|SV4|Scarlet & Violet|booster_bundle booster_box booster_pack super_premium_collection|etb=Roaring Moon|pokemon_center_etb=Roaring Moon|pokemon_center_etb=Iron Valiant|etb=Iron Valiant
PAF|Paldean Fates|SV4.5|Scarlet & Violet|etb booster_bundle pokemon_center_etb booster_pack|tech_sticker_collection=Fidough
TEF|Temporal Forces|SV5|Scarlet & Violet|booster_bundle booster_box booster_pack|etb=Iron Leaves|pokemon_center_etb=Iron Leaves|pokemon_center_etb=Walking Wake|etb=Walking Wake|special_collection=Incineroar & Torterra ex
TWM|Twilight Masquerade|SV6|Scarlet & Violet|etb booster_bundle booster_box booster_pack ultra_premium_collection pokemon_center_etb
SFA|Shrouded Fable|SV6.5|Scarlet & Violet|etb booster_bundle pokemon_center_etb booster_pack|special_illustration_collection=Kingdra ex|special_illustration_collection=Greninja ex
SCR|Stellar Crown|SV7|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack ultra_premium_collection
SSP|Surging Sparks|SV8|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack premium_collection|ex_box=Archaludon ex|premium_collection=Mimikyu & Alcremie ex|special_collection=Latias ex|special_collection=Lugia ex|premium_collection=Lugia & Latias ex|ex_box=Melmetal ex
PRE|Prismatic Evolutions|SV8.5|Scarlet & Violet|etb booster_bundle pokemon_center_etb booster_pack premium_figure_collection super_premium_collection|miscellaneous=Costco 8-Pack|binder_collection=Binder|miscellaneous=Surprise Box|special_collection=Snorlax ex & Blissey ex
JTG|Journey Together|SV9|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack special_collection premium_collection
DRI|Destined Rivals|SV10|Scarlet & Violet|etb booster_bundle booster_box pokemon_center_etb booster_pack ex_box ultra_premium_collection|premium_collection=Blaziken ex & Volcanion ex|premium_collection=Lucario ex & Tyranitar ex|three_pack_blister=Kangaskhan|special_collection=Blaziken ex
BLK|Black Bolt|SV10.5|Scarlet & Violet|etb pokemon_center_etb booster_bundle booster_pack poster_collection|ex_box=Black Kyurem ex
WHT|White Flare|SV10.5|Scarlet & Violet|etb pokemon_center_etb booster_bundle booster_pack|premium_collection=Hydreigon & Dragapult ex|ex_box=Reshiram ex|premium_collection=Salamence & Reshiram ex
MEG|Mega Evolution|ME1|Mega Evolutions|booster_pack premium_collection ultra_premium_collection ex_box|etb=Mega Gardevoir|etb=Mega Lucario|pokemon_center_etb=Mega Lucario|pokemon_center_etb=Mega Gardevoir|booster_box=Enhanced Booster Box|booster_bundle=Booster Bundle|premium_figure_collection=Mega Lucario ex
PFL|Phantasmal Flames|ME2|Mega Evolutions|etb pokemon_center_etb booster_bundle booster_box booster_pack
ASC|Ascended Heroes|ME2.5|Mega Evolutions|etb pokemon_center_etb booster_pack booster_bundle
POR|Perfect Order|ME3|Mega Evolutions|booster_pack booster_bundle booster_box pokemon_center_etb etb
CRI|Chaos Rising|ME4|Mega Evolutions|booster_box booster_pack etb booster_bundle pokemon_center_etb
PBL|Pitch Black|ME5|Mega Evolutions|etb booster_pack booster_bundle booster_box pokemon_center_etb
30C|30th Celebration|ME5.5|Mega Evolutions|pokemon_center_etb etb booster_bundle booster_pack|ultra_premium_collection=Day|ultra_premium_collection=Night|premium_collection=Ditto
DLR|Delta Reign|ME6|Mega Evolutions|booster_box booster_pack etb booster_bundle pokemon_center_etb`;

const LABELS: Record<string, string> = {
  etb: "Elite Trainer Box",
  booster_bundle: "Booster Bundle",
  booster_box: "Booster Box",
  pokemon_center_etb: "Pokemon Center Exclusive Elite Trainer Box",
  booster_pack: "Booster Pack",
  ex_box: "ex Box",
  special_collection: "Special Collection",
  premium_collection: "Premium Collection",
  poster_collection: "Poster Collection",
  deck_holder_collection: "Deck Holder Collection",
  super_premium_collection: "Super-Premium Collection",
  ultra_premium_collection: "Ultra-Premium Collection",
  tech_sticker_collection: "Tech Sticker Collection",
  build_and_battle_box: "Build & Battle Box",
  miscellaneous: "Miscellaneous",
  three_pack_blister: "3-Pack Blister",
  special_illustration_collection: "Special Illustration Collection",
  binder_collection: "Binder Collection",
  premium_figure_collection: "Premium Figure Collection",
};

export const REAL_CATALOGUE: CatalogProduct[] = SETS.trim()
  .split("\n")
  .flatMap((line) => {
    const [code, name, era_number, series, plain, ...versions] = line.split("|");
    const sets = { code, name, era_number, release_date: null, generations: { name: series } };
    return [...plain.split(" ").filter(Boolean).map((type) => [type, null]), ...versions.map((version) => version.split("="))].map(
      ([type, variant]) => ({ variant, sets, product_types: { name: type as string, label: LABELS[type as string] } })
    );
  })
  .map((product, i) => ({ ...product, id: i + 1, usd_price: 100, image_url: null, active: true }));
