/**
 * Finds the catalogue product a shop's title names: "Pokémon TCG: Destined
 * Rivals ETB (Pokemon Center)".
 *
 * A match is "sure" only when the title names the set, the product type and,
 * if there is one, the variant, and says nothing we cannot explain. Everything
 * else is at most a suggestion with a reason, because a wrong match puts a
 * wrong price beside a seller's product.
 */
import { ERA_PREFIX, normalizeEraNumber } from "../lib/eraNumber";
import { OPTIONAL_WORDS, TYPE_ALIASES, rankBySearch, toTokens, toWords } from "../lib/productSearch";
import { marketProductName, type MarketProduct } from "./marketProducts";

export type TitleMatch = {
  /** The product the title names, or our best suggestion. */
  product: MarketProduct | null;
  /** "none": the title names nothing we track; `candidates` are only a start for a search. */
  kind: "sure" | "doubtful" | "none";
  /** Why it is not sure, for the visitor. Empty when it is. */
  reason: string;
  /** What else it could be, best first. */
  candidates: MarketProduct[];
  /** The title may mean more or less than one unit, so the seller has to look at this row itself. */
  careful: boolean;
  /** What the title says, used to check a match made by SKU. */
  title: {
    warning: string | null;
    typeName: string | null;
    setName: string | null;
    /** Words such as the "pack" of "Booster Box (Single Pack)". */
    loose: LooseWord[];
    /** Numbers that may count units: "2 boxes", "set of 2". */
    counts: UnitCount[];
    /** "Pokemon Center" or "Regular" without a product type: which of the two ETBs it is. */
    etb: "etb" | "pokemon_center_etb" | null;
    words: string[];
    /** What the option says instead of a version we track: the "Pikachu" of "UPC (Pikachu)". */
    otherVersion: string | null;
  };
};

/** `text` is what to show the visitor. */
type LooseWord = { word: string; text: string; count: string | null; joined: boolean };
type UnitCount = {
  /** Which word of the title it is. */
  at: number;
  count: string;
  text: string;
  /** "6 boxes" or "x 6". False for "(6)", which can also be the packs in the box. */
  ofUnits: boolean;
  /** Behind the era's name it is the set's number: "Scarlet & Violet 8". */
  afterEra: boolean;
};

const MAX_CANDIDATES = 8;

// How shops write a product type, besides its label and name.
const TYPE_PHRASES: Record<string, string[]> = {
  booster_box: ["booster box display", "booster display box", "booster display"],
  etb: ["etb", "elite trainers box"],
  booster_bundle: ["booster bundle box"],
  sleeved_booster_pack: ["sleeved booster"],
  ultra_premium_collection: ["upc", "ultra premium collection box"],
  super_premium_collection: ["spc", "super premium collection box"],
  premium_collection: ["premium collection box"],
  three_pack_blister: ["three pack blister", "3pk blister", "3 pack booster blister", "3 booster pack blister"],
  build_and_battle_box: ["build battle kit", "build battle"],
  pokemon_center_etb: ["pokemon center etb", "pokemon center elite trainer box", "pc etb", "pc elite trainer box", "pcetb"],
};

// The number of packs in one unit: "Booster Box (36 packs)" is still one box.
const PACK_COUNTS: Record<string, string[]> = {
  booster_box: ["36"],
  booster_bundle: ["6"],
  etb: ["8", "9"],
  pokemon_center_etb: ["8", "9", "11"],
  booster_pack: ["1"],
};
// Some ETBs hold ten packs, but "ETB (10 pack)" is how shops sell ten of them.
// Only a title that speaks of the contents says which.
const CONTENTS_COUNTS: Record<string, string[]> = { etb: ["10"], pokemon_center_etb: ["10"] };
const CONTENTS_WORDS = new Set("with w contains containing includes including".split(" "));

const NOISE = new Set(
  (
    "pokemon tcg trading card game sealed factory brand new english eng en the a of with set official authentic " +
    "original genuine expansion series era edition version release preorder order pre in stock single one each 1 1x x1 " +
    "canada canadian free shipping ships default"
  ).split(" ")
);

const LANGUAGES = new Set(
  (
    "japanese japan jp jpn jap korean korea kr kor chinese china cn simplified traditional french francais fr " +
    "german deutsch italian spanish espanol portuguese thai indonesian dutch polish russian"
  ).split(" ")
);

const SEVERAL = new Set("case cases carton cartons lot lots bulk wholesale dozen half pair display".split(" "));
const NUMBER_WORDS = new Map(
  ("two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen " +
    "eighteen nineteen twenty").split(" ").map((word, i) => [word, String(i + 2)])
);
// These count units by themselves: "Booster Box (Double)".
const MULTIPLES = new Map(
  Object.entries({ double: "2", twin: "2", duo: "2", couple: "2", triple: "3", trio: "3", quad: "4", quadruple: "4" })
);
const UNIT_NAMES = "units? pieces? pcs? items? copy copies count tins? displays? sets? etbs? upcs? box(?:es)? bundles? blisters? cases?";
// "2 units". A product type behind the number says the same.
const UNIT_WORDS = new Set(
  "x unit units piece pieces pc pcs item items copy copies count tin tins collection display set sets".split(" ")
);
// "2pcs" and "qty2".
const NUMBER_THEN_UNIT = new RegExp(`^(\\d+)(${UNIT_NAMES.replaceAll(" ", "|")}|boosters?)$`);
const UNIT_THEN_NUMBER = /^(qty|units|boxes|packs|pcs)(\d+)$/;
const MANY_THEN_NUMBER = /\b(?:boxes|etbs|upcs|bundles|collections|displays|blisters)\W{0,3}(\d+)/gi;
const BEFORE_COUNT = new Set("x qty quantity buy units pcs pieces".split(" "));
// "2 factory sealed boxes" are 2 boxes.
const CONDITION = new Set("factory sealed brand new english original genuine authentic official full".split(" "));
// Counted things that are no units: "10 cards per pack", "65 sleeves, 6 dice".
const IN_THE_BOX = new Set("card sleeve sleeves dice die energy energies marker markers divider dividers promo promos coin coins".split(" "));
// What belongs to a product but is not the product, or no longer is.
const ACCESSORIES = new Set(
  (
    "sleeve sleeves protector protectors acrylic dice promo promos code codes binder playmat coin pin divider dividers " +
    "stand magnet magnetic deck empty opened used break breaks mystery deposit"
  ).split(" ")
);

// What can stand between two products: "Booster Box + ETB", "ETB / Pokemon Center
// ETB". Not "with": "ETB with 9 booster packs" is one ETB.
const JOINERS = /([+&/|,]|\b(?:and|plus|or)\b)/i;
// Between two names of one type these add a product. The others can separate two
// spellings: "Elite Trainer Box / ETB".
const ADDS = /[+&]|and|plus/i;

// Each can be a product of its own: "Booster Bundle / Box". A type explains such
// a loose word only when its own name ends in it: "Booster Box (sealed box)".
const LOOSE_TYPES = new Set("box pack bundle booster blister".split(" "));

// How a title says that an ETB is Pokemon Center's when the words stand apart.
const CENTER_PHRASES = [
  ["pokemon", "center", "exclusive"],
  ["pokemon", "center"],
  ["pc", "exclusive"],
  ["pc"],
];
const NOT = new Set(["non", "not", "no", "without"]);
// The ETB that is not Pokemon Center's.
const REGULAR = new Set(["regular", "normal", "standard", "retail"]);
// How a shop describes the state of a box.
const STATE = new Set(
  (
    "dent dents dented ding dings damage damaged slight slightly minor major light heavy imperfect flaw flawed torn tear " +
    "tears crushed creased corner corners shelf wear worn mint near nm lp mp hp excellent good fair poor condition " +
    "open opened used unopened unsealed resealed shrink wrap wrapped wrapping plastic no not without"
  ).split(" ")
);
// How a shop describes an offer.
const OFFER = new Set(
  "online local pickup pick up store shop sale clearance deal special price product gift yes none n na any only per".split(" ")
);
const NO_VERSION = [NOISE, LOOSE_TYPES, REGULAR, STATE, OFFER, UNIT_WORDS, BEFORE_COUNT];
/** Can the word be the name of a version? "1 piece", "Regular" and "Dented" name none. */
const namesVersion = (word: string) => !NO_VERSION.some((words) => words.has(word));

// A Map: in a plain object the word "constructor" would find a function.
const PLURALS = new Map(Object.entries({
  boxes: "box", packs: "pack", boosters: "booster", bundles: "bundle", collections: "collection",
  displays: "display", blisters: "blister", etbs: "etb", upcs: "upc", centre: "center", cards: "card", ct: "pack",
}));

const MONTHS =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
// The day a product comes out counts nothing.
const DATES = new RegExp(
  `\\b20\\d\\d([-/.])\\d{1,2}\\1\\d{1,2}\\b|\\b\\d{1,2}([-/.])\\d{1,2}\\2(?:20)?\\d\\d\\b|` +
    `\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?!\\s*(?:x\\b|box|pack|unit))`,
  "gi"
);
// A flag names the language as a word does. These three say English.
const ENGLISH_FLAGS = new Set(["US", "CA", "GB"]);

// "XY 6" is how people write the set number XY6. In "Booster Box - XY 6 boxes"
// it is the series and a number of boxes, as in "Sword & Shield 6 boxes". A type
// in the plural counts only behind another one: "Evolutions XY 12 Booster Boxes"
// is one box.
const TYPE_WORDS = "booster|elite|trainer|pok[e\u00E9]mon|center|ultra|super|premium";
const SERIES_AND_UNITS = new RegExp(
  `\\b${ERA_PREFIX}[\\s-]*\\s[\\s-]*(?=\\d{1,2}\\s+(?:(?:${[...CONDITION].join("|")})\\s+)*` +
    "(?:(?:boxes|packs|displays|units|pieces|pcs|items|copies|sets|tins)\\b|" +
    `(?<=\\b(?:box|etb|upc|spc|pack|bundle|blister|collection)\\b.*)(?:(?:${TYPE_WORDS})\\s+)*` +
    "(?:boxes|packs|boosters|bundles|displays|etbs|upcs|blisters|collections)\\b))",
  "gi"
);

/** The title in plain characters: "\u2461" is 2, "\u00D7" is x, "\u00BD" and "1/2" are half, a picture is nothing. */
const plainText = (title: string) =>
  title
    .replace(/\p{Regional_Indicator}{2}/gu, (flag) => {
      const country = [...flag].map((sign) => String.fromCharCode(sign.codePointAt(0)! - 0x1f1a5)).join("");
      return ENGLISH_FLAGS.has(country) ? " " : ` ${country} `;
    })
    .replace(/[\u00D7\u2715\u2716\u2A2F]/g, "x")
    .replace(/\p{Extended_Pictographic}|[\u2116\u2120]/gu, " ")
    .replace(/\p{No}/gu, " $&")
    .normalize("NFKC")
    .replaceAll("\u2044", "/")
    .replace(DATES, " ")
    .replace(/(?<![\d/])[1-9]\s?\/\s?[2-9](?![\d/])/g, " half ")
    // toTokens() would join them.
    .replace(SERIES_AND_UNITS, "$1 #");

/** Japanese, Chinese, Korean and so on, which toWords() leaves out. */
const OTHER_SCRIPT = /(?!\p{Script=Latin}|\p{Script=Common})\p{L}/u;

/** "36ct" and "36 packs" both become "36 pack". */
const simplify = (words: string[]) =>
  words
    .flatMap((word) =>
      word
        .replace(/^(\d+)(ct|pk|packs?)$/, "$1 pack")
        .replace(NUMBER_THEN_UNIT, "$1 $2")
        .replace(UNIT_THEN_NUMBER, "$1 $2")
        .split(" ")
    )
    .map((word) => PLURALS.get(word) ?? word)
    .filter((word) => word !== "and");
const phraseOf = (text: string) => simplify(toWords(text));
const article = (noun: string) => (/^[aeiou]/i.test(noun) ? "an" : "a");

type Span = { start: number; end: number };

function findPhrase(words: string[], phrase: string[], from = 0): Span | null {
  if (phrase.length === 0) return null;
  for (let start = from; start + phrase.length <= words.length; start += 1) {
    if (phrase.every((word, i) => words[start + i] === word)) {
      return { start, end: start + phrase.length };
    }
  }
  return null;
}

function findAll(words: string[], phrase: string[]): Span[] {
  const spans: Span[] = [];
  for (let span = findPhrase(words, phrase); span; span = findPhrase(words, phrase, span.end)) spans.push(span);
  return spans;
}

/** `aside`: a comma or "|", behind which a title often goes on with a description. */
type Joint = { at: number; adds: boolean; comma: boolean; aside: boolean };

/** The words of a title, and where a sign or word may join two products. */
function readTitle(title: string): {
  words: string[];
  joints: Joint[];
  optionStart: number;
  option: string;
  /** The numbers behind a plural: "Boxes: 4". */
  many: string[];
} {
  const words: string[] = [];
  const joints: Joint[] = [];
  const read = (text: string) => {
    text.replace(/\bw\//gi, "with ").split(JOINERS).forEach((piece, i) => {
      // split() puts the joiners at the odd places.
      if (i % 2 === 0) words.push(...simplify(toTokens(piece)));
      else {
        joints.push({ at: words.length, adds: ADDS.test(piece), comma: piece === ",", aside: /[,|]/.test(piece) });
        // Also part of a name: "ETB Plus Zacian".
        if (/plus/i.test(piece)) words.push("plus");
      }
    });
  };
  // The last bracket is where a shop's option ends up: "Box / Bundle (Box)".
  const option = /\((?:[^()]|\([^()]*\))*\)\s*$/.exec(title);
  read(title.slice(0, option?.index));
  const optionStart = words.length;
  if (option) read(option[0]);
  const many = [...title.matchAll(MANY_THEN_NUMBER)].map(([, count]) => count);
  return { words, joints, optionStart, option: option?.[0].trim().slice(1, -1).trim() ?? "", many };
}

type SetEntry = {
  name: string;
  words: string[];
  code: string;
  era: string;
  /** The first set of an era shares its name: "Sword & Shield". */
  first: boolean;
  generation: string;
  products: MarketProduct[];
};

type Phrase = { words: string[]; typeName: string };
type Mention = Span & { typeName: string };

/** What a title says about the product type. `name` is null when it names none, or more than one. */
type TypeReading = { name: string | null; named: string[]; spans: Span[] };

const isEtb = (typeName: string) => typeName === "etb" || typeName === "pokemon_center_etb";

const isIn = (spans: Span[], index: number) => spans.some(({ start, end }) => index >= start && index < end);

/** The number in front of the word at `end`: "36", "36x" or "36 x". Not a set's name: "151 Booster Pack". */
function countBefore(words: string[], end: number, sets: Span[]): (Span & { count: string }) | null {
  const at = words[end - 1] === "x" ? end - 2 : end - 1;
  if (isIn(sets, at)) return null;
  const count = /^(\d+)x?$/.exec(words[at] ?? "")?.[1];
  return count === undefined ? null : { start: at, end, count };
}

/** "2", "two" and "double" as a number, or null when the word counts nothing, or one. */
function countOf(word: string): string | null {
  const count = NUMBER_WORDS.get(word) ?? MULTIPLES.get(word) ?? word;
  return /^\d{1,3}$/.test(count) && Number(count) > 1 ? String(Number(count)) : null;
}

/** Is `word` the whole number of a set such as "SV8.5"? "8.5" is, "5" is not. */
const isEraNumber = (word: string, era: string) =>
  era !== "" && normalizeEraNumber(era.replace(/[\d.]+$/, "") + word) === era;

/** The product-specific half of "is this word explained?", built once. */
type Vocabulary = { variant: string[]; known: Set<string>; era: string };

export function createTitleMatcher(
  catalogue: readonly MarketProduct[]
): (title: string) => TitleMatch {
  // The catalogue comes in the order of the last price update. An answer must
  // not change with it.
  const products = [...catalogue].sort((a, b) => a.id - b.id);
  const sets = new Map<string, SetEntry>();
  const typePhrases = new Map<string, Phrase>();
  const vocabularies = new Map<number, Vocabulary>();

  for (const product of products) {
    const { sets: set, product_types: type } = product;
    const typeName = type?.name ?? "";
    const typeTexts = [
      type?.label ?? "",
      typeName.replaceAll("_", " "),
      ...(TYPE_PHRASES[typeName] ?? []),
    ];
    // These have no type of their own: "Surprise Box", "Costco 8-Pack".
    const ownPhrase = typeName === "miscellaneous" ? [product.variant ?? ""] : [];
    for (const text of [...typeTexts, ...ownPhrase]) {
      const words = phraseOf(text);
      if (words.length > 0) typePhrases.set(`${typeName} ${words.join(" ")}`, { words, typeName });
    }
    const era = set?.era_number?.toUpperCase() ?? "";
    const first = /^[A-Z]+1$/.test(era);
    const lastWord = phraseOf(type?.label ?? "").at(-1);
    vocabularies.set(product.id, {
      variant: phraseOf(product.variant ?? "").filter((word) => !NOISE.has(word)),
      known: new Set([
        ...typeTexts.flatMap(phraseOf).filter((word) => !LOOSE_TYPES.has(word) || word === lastWord),
        ...phraseOf(TYPE_ALIASES[typeName] ?? ""),
        ...phraseOf(set?.name ?? ""),
        ...phraseOf(set?.generations?.name ?? ""),
        ...toWords(set?.code ?? ""),
        // "SV: Destined Rivals" and "Sword & Shield Base Set".
        era.replace(/[\d.]+$/, "").toLowerCase(),
        ...(first ? ["base"] : []),
      ]),
      era,
    });
    if (set?.name) {
      const entry: SetEntry = sets.get(set.name) ?? {
        name: set.name,
        words: phraseOf(set.name),
        code: set.code ?? "",
        era,
        first,
        generation: set.generations?.name ?? "",
        products: [],
      };
      entry.products.push(product);
      sets.set(set.name, entry);
    }
  }
  // The longest first: a "premium collection" can be an "ultra premium collection".
  const phrases = [...typePhrases.values()].sort((a, b) => b.words.length - a.words.length);
  const wholePhrases = new Set([...phrases.map((phrase) => phrase.words), ...CENTER_PHRASES].map((words) => words.join(" ")));
  const generations = [...new Set([...sets.values()].map((set) => set.generation))];
  // A series goes by its own name or by that of its first set: "Mega Evolution".
  const seriesNames = [...sets.values()].flatMap(({ generation, first, words }) => [
    { generation, name: phraseOf(generation) },
    ...(first ? [{ generation, name: words }] : []),
  ]);
  const typeLabel = (name: string) =>
    products.find((p) => p.product_types?.name === name)?.product_types?.label ?? name;

  /**
   * The one set the title names or the sets it could be, and where it says so.
   * `era` is set when the title may name only an era: "Sword & Shield". `listed`
   * when it names more than one set, `added` when it sells them together,
   * `chosen` when it lists several and the option is one of them.
   */
  function findSets(
    words: string[],
    joints: Joint[],
    optionStart: number
  ): { found: SetEntry[]; spans: Span[]; era: string | null; listed: boolean; added: boolean; chosen: boolean } {
    const all = [...sets.values()].flatMap((set) =>
      findAll(words, set.words).map((span) => ({ set: set as SetEntry | null, generation: set.generation, span }))
    );
    for (const generation of generations) {
      for (const span of findAll(words, phraseOf(generation))) all.push({ set: null, generation, span });
    }
    // "Prismatic Evolutions" is not also the set "Evolutions".
    const whole = all.filter(
      ({ span: a }) =>
        !all.some(({ span: b }) => b.start <= a.start && b.end >= a.end && b.end - b.start > a.end - a.start)
    );
    const spans = whole.map(({ span }) => span);
    const byNumber = words.flatMap((word, i) => {
      const number = normalizeEraNumber(word);
      return [...sets.values()]
        .filter((set) => number !== null && set.era === number)
        .map((set) => ({ set, generation: set.generation, span: { start: i, end: i + 1 } }));
    });
    const named = whole.flatMap(({ set, ...rest }) => (set && !set.first ? [{ set, ...rest }] : []));
    const others = named.length > 0 ? named : byNumber;
    // The sign stands in front of the second name. That of "Blaziken ex & Volcanion ex
    // - Scarlet & Violet" joins no sets.
    const joinedBy = (from: number, to: number) =>
      joints.filter(({ at }) => at >= from && at <= to && words.slice(at, to).every((word) => NOISE.has(word)));

    /**
     * An era's first set has the era's name. In "Scarlet & Violet 151" that is the
     * era, in "Scarlet & Violet / Paldea Evolved" and as an option it is the set.
     */
    const isSet = ({ generation, span }: (typeof whole)[number]): boolean => {
      // "Destined Rivals Booster Box | Scarlet & Violet 10": with that set's own
      // number behind it, the name is the era.
      if (others.some((other) => other.generation === generation && isEraNumber(words[span.end] ?? "", other.set.era))) {
        return false;
      }
      const ofEra = others.filter((other) => other.generation === generation).map((other) => other.span);
      // The names in the same part of the title count first, the title's or the option's.
      const samePart = ofEra.filter(({ start }) => start >= optionStart === span.start >= optionStart);
      const near = samePart.length > 0 ? samePart : ofEra;
      // The name of another era contradicts the set: "Destined Rivals Mega Evolution".
      if (near.length === 0) return whole.some((other) => other.generation !== generation);
      const next = near.filter(({ start }) => start >= span.end).sort((a, b) => a.start - b.start)[0];
      const last = near.filter(({ end }) => end <= span.start).sort((a, b) => b.end - a.end)[0];
      const apart: boolean[] = [];
      if (next) {
        // "XY Booster Box - Evolutions Booster Box" names the product twice.
        const between = words.slice(span.end, next.start);
        const again = between.length > 0 && between.every((word, i) => words[next.end + i] === word);
        apart.push(again || joinedBy(span.end, next.start).length > 0);
      }
      if (last) {
        const isOption = span.start >= optionStart && last.end <= optionStart;
        const signs = joinedBy(last.end, span.start);
        // "Destined Rivals Booster Box | Scarlet & Violet" ends with the name of the series.
        const isSeries =
          signs.every(({ aside }) => aside) && span.end <= optionStart &&
          words.slice(span.end, optionStart).every((word) => NOISE.has(word)) &&
          words.slice(last.end, span.start).some((word) => !NOISE.has(word));
        apart.push(isOption || (signs.length > 0 && !isSeries));
      }
      return apart.length > 0 && apart.every(Boolean);
    };
    const firstOf = (generation: string) =>
      [...sets.values()].find((set) => set.first && set.generation === generation) ?? null;
    const eraNames = whole.filter((name) => (name.set === null || name.set.first) && isSet(name));
    const firsts = eraNames.flatMap(({ set, ...rest }) => {
      const first = set ?? firstOf(rest.generation);
      return first ? [{ set: first, ...rest }] : [];
    });

    if (named.length > 0 || firsts.length > 0) {
      const places = [...others, ...firsts].sort((a, b) => a.span.start - b.span.start);
      const specific = [...new Set(places.map(({ set }) => set))];
      // "White Flare / Black Bolt Booster Bundle (Black Bolt)": the option decides.
      const chosen = specific.filter((set) => {
        const at = places.filter((place) => place.set === set).map(({ span }) => span.start);
        return at.some((start) => start < optionStart) && at.some((start) => start >= optionStart);
      });
      if (chosen.length === 1) return { found: chosen, spans, era: null, listed: false, added: false, chosen: specific.length > 1 };
      const added = places.some(
        ({ set, span }, i) =>
          i > 0 && set !== places[i - 1].set &&
          joinedBy(places[i - 1].span.end, span.start).some(({ adds }) => adds)
      );
      return { found: specific, spans, era: null, listed: specific.length > 1, added, chosen: false };
    }
    const none = { spans, listed: false, added: false, chosen: false };
    if (byNumber.length > 0) return { ...none, found: [...new Set(byNumber.map(({ set }) => set))], era: null };
    const names = new Set(whole.map(({ generation }) => generation));
    return {
      ...none,
      found: [...new Set(whole.flatMap(({ set }) => (set ? [set] : [])))],
      era: names.size === 1 ? [...names][0] : null,
    };
  }

  /** Every place where the words name a product type, in order. */
  function findMentions(words: string[], breaks: number[]): Mention[] {
    // "Booster Bundle / Box" and "Booster Bundle (Box)" are not a "booster bundle box".
    const isSplit = ({ start, end }: Span) =>
      breaks.some((at) => {
        // "ETB Pokemon Center + ETB": readCenter() finds out whose words they are.
        return at > start && at < end && wholePhrases.has(words.slice(start, at).join(" "));
      });
    const taken = new Array<boolean>(words.length).fill(false);
    const mentions: Mention[] = [];
    for (const { words: phrase, typeName } of phrases) {
      for (const span of findAll(words, phrase)) {
        if (taken.slice(span.start, span.end).includes(true) || isSplit(span)) continue;
        taken.fill(true, span.start, span.end);
        mentions.push({ ...span, typeName });
      }
    }
    return mentions.sort((a, b) => a.start - b.start);
  }

  /**
   * Decides which ETBs the words "Pokemon Center" belong to when they stand apart
   * from them, and changes their type in `mentions`. Words that name a product of
   * their own, as in "ETB / Pokemon Center", are added as a mention. Returns false
   * when the title can be read both ways.
   */
  function readCenter(mentions: Mention[], regular: Span[], centers: Span[], joints: Joint[], optionStart: number): boolean {
    const isOption = ({ start }: Span) => start >= optionStart;
    const between = (a: Span, b: Span) =>
      joints.filter(({ at }) => (a.start < b.start ? at >= a.end && at <= b.start : at >= b.end && at <= a.start));
    const etbs = mentions.filter(({ typeName }) => isEtb(typeName));
    const own = (center: Span) => mentions.push({ ...center, typeName: "pokemon_center_etb" });
    let clear = true;
    for (const center of centers) {
      const besides = etbs.filter((etb) => isOption(etb) === isOption(center));
      const together = besides.filter((etb) => between(etb, center).length === 0);
      // "ETB, Pokemon Center": the comma usually starts a description.
      const described = besides.filter((etb) => between(etb, center).every(({ comma }) => comma));
      if (together.length > 0) {
        for (const etb of together) etb.typeName = "pokemon_center_etb";
      } else if (described.length > 0) {
        (described.filter((etb) => etb.end <= center.start).at(-1) ?? described[0]).typeName = "pokemon_center_etb";
        // With the option "ETB" it can also be a list of two products.
        if (!isOption(center) && etbs.some((etb) => isOption(etb) && etb.typeName === "etb")) clear = false;
      } else if (besides.length > 0) {
        own(center);
      } else if (isOption(center)) {
        if (etbs.some(({ typeName }) => typeName === "pokemon_center_etb") || regular.some((span) => !isOption(span))) own(center);
        // "ETB / ETB (Pokemon Center)" are two products.
        else if (etbs.some((etb, i) => i > 0 && between(etbs[i - 1], etb).length > 0)) clear = false;
        else for (const etb of etbs) etb.typeName = "pokemon_center_etb";
      } else if (mentions.some((mention) => !isOption(mention))) {
        own(center);
      } else {
        // "Pokemon Center (Elite Trainer Box)".
        for (const etb of etbs) etb.typeName = "pokemon_center_etb";
      }
    }
    // "ETB, Pokemon Center or Regular": the word stands for the normal ETB.
    mentions.push(...regular.map((span) => ({ ...span, typeName: "etb" })));
    mentions.sort((a, b) => a.start - b.start);
    // "ETB - Pokemon Center ETB (ETB)": one product with two names, or a list.
    const listed = new Set(etbs.filter((etb) => !isOption(etb)).map(({ typeName }) => typeName));
    const isList = listed.size > 1 && etbs.every((etb, i) => i === 0 || isOption(etb) || between(etbs[i - 1], etb).length === 0);
    return clear && !(isList && etbs.some((etb) => isOption(etb) && etb.typeName === "etb"));
  }

  /** Where the title says "Pokemon Center", and where "Non Pokemon Center" or "Regular". */
  function readEtbWords(words: string[], taken: Span[], sets: Span[]): { centers: Span[]; regular: Span[] } {
    const centers: Span[] = [];
    for (const phrase of CENTER_PHRASES) {
      // In "ETB (2 pc)" it means pieces.
      const isNew = (span: Span) =>
        ![...taken, ...centers].some((other) => other.start < span.end && other.end > span.start) &&
        countBefore(words, span.start, sets) === null;
      centers.push(...findAll(words, phrase).filter(isNew));
    }
    centers.sort((a, b) => a.start - b.start);
    const isNot = ({ start }: Span) => NOT.has(words[start - 1]);
    return {
      centers: centers.filter((span) => !isNot(span)),
      regular: [
        ...centers.filter(isNot).map(({ start, end }) => ({ start: start - 1, end })),
        ...words.flatMap((word, i) => (REGULAR.has(word) && !isIn(taken, i) ? [{ start: i, end: i + 1 }] : [])),
      ],
    };
  }

  function findType(words: string[], joints: Joint[], optionStart: number, sets: Span[], isChosen: boolean): TypeReading {
    const all = findMentions(words, [optionStart, ...joints.map(({ at }) => at)]);
    const holders = all.filter(({ typeName }) => typeName !== "booster_pack");
    // Counted packs beside a product: the "9 booster packs" of an ETB.
    const packs = [
      ...all.filter(({ typeName }) => typeName === "booster_pack"),
      ...words.flatMap((word, i) =>
        ["pack", "booster"].includes(word) && !isIn(all, i) ? [{ start: i, end: i + 1, typeName: "booster_pack" }] : []
      ),
    ].filter(({ start }) => holders.length > 0 && countBefore(words, start, sets) !== null);
    // "ETB with 9 packs" holds them. "ETB + 9 packs" sells them as well.
    const isAdded = (pack: Mention) => {
      const holder = holders.filter(({ end }) => end <= pack.start).at(-1) ?? holders[0];
      const [from, to] = holder.end <= pack.start ? [holder.end, pack.start] : [pack.end, holder.start];
      return (
        joints.some(({ at, adds }) => adds && at >= from && at <= to) &&
        !words.slice(from, to).some((word) => CONTENTS_WORDS.has(word))
      );
    };
    const added = packs.filter(isAdded);
    const mentions = [...all.filter((mention) => !packs.includes(mention)), ...added].sort((a, b) => a.start - b.start);
    const spans: Span[] = [...mentions];

    let clear = true;
    let regular: Span[] = [];
    if (mentions.some(({ typeName }) => isEtb(typeName))) {
      // "Non Pokemon Center ETB".
      for (const mention of mentions) {
        if (mention.typeName !== "pokemon_center_etb" || !NOT.has(words[mention.start - 1])) continue;
        mention.typeName = "etb";
        mention.start -= 1;
        spans.push({ ...mention });
      }
      const read = readEtbWords(words, all, sets);
      regular = read.regular;
      spans.push(...read.centers, ...regular);
      clear = readCenter(mentions, regular, read.centers, joints, optionStart);
    }

    let several = false;
    for (let i = 1; i < mentions.length; i += 1) {
      const [a, b] = [mentions[i - 1], mentions[i]];
      const joined = joints.filter(({ at }) => at >= a.end && at <= b.start);
      if (a.typeName === b.typeName) {
        // "Evolutions Booster Box + XY Booster Box (XY)" lists what the option chooses from.
        const isList = isChosen && b.start < optionStart && sets.some(({ start }) => start >= a.end && start <= b.end);
        several ||= !isList && joined.some(({ adds }) => adds);
      }
      // "Pokemon Center ETB - Destined Rivals Elite Trainer Box" is one product.
      else several ||= !(isEtb(a.typeName) && isEtb(b.typeName)) || joined.length > 0;
    }

    const typesOf = (list: Mention[]) => [...new Set(list.map(({ typeName }) => typeName))];
    const named = typesOf(mentions);
    if (!clear) return { name: null, named: [...new Set([...named, "etb", "pokemon_center_etb"])], spans };
    if (named.length === 0) return { name: null, named, spans };
    // "Pokemon Center ETB (Regular)" contradicts itself.
    if (!several && regular.length > 0 && named.length > 1) return { name: null, named, spans };
    if (!several) return { name: named.includes("pokemon_center_etb") ? "pokemon_center_etb" : named[0], named, spans };
    // "Booster Box / Booster Bundle (Booster Box)" is the variant "Booster Box".
    const listed = typesOf(mentions.filter(({ start }) => start < optionStart));
    const chosen = typesOf(mentions.filter(({ start }) => start >= optionStart));
    const decided = listed.length > 1 && chosen.length === 1 && listed.includes(chosen[0]);
    return { name: decided ? chosen[0] : null, named, spans };
  }

  /** What may say that this is not one unit of the product: "Single Pack", "2 Boxes". */
  function findOddUnits(
    { words, joints, optionStart, option, many }: ReturnType<typeof readTitle>,
    typeSpans: Span[],
    sets: Span[],
    isFree: (index: number) => boolean
  ): { loose: LooseWord[]; counts: UnitCount[] } {
    const loose: LooseWord[] = [];
    const counts: UnitCount[] = [];
    const breaks = [0, optionStart, ...joints.map(({ at }) => at), words.length];
    words.forEach((word, i) => {
      if (!isFree(i)) return;
      // Only words of the same part belong together.
      let first = i;
      let last = i;
      const isCount = countOf(word) !== null;
      do first -= 1; while (isCount && first > 0 && CONDITION.has(words[first]) && !breaks.includes(first + 1));
      do last += 1; while (isCount && CONDITION.has(words[last]) && !breaks.includes(last));
      const before = breaks.includes(first + 1) ? undefined : words[first];
      const after = breaks.includes(last) ? undefined : words[last];
      const textOf = (from: number, to: number) => (i >= optionStart ? option : words.slice(from, to).join(" "));
      if (LOOSE_TYPES.has(word)) {
        // "10 cards per pack" and "3-Pack Blister Pack".
        if (["per", "each", "every"].includes(before ?? "") || (word === "pack" && before === "blister")) return;
        loose.push({
          word,
          text: textOf(before !== undefined && isFree(i - 1) ? i - 1 : i, i + 1),
          // "36 packs" or "Packs: 36".
          count: countBefore(words, i, sets)?.count ?? (/^\d+$/.test(after ?? "") ? after! : null),
          joined: i !== optionStart && joints.some(({ at }) => at === i),
        });
        return;
      }
      const count = countOf(word);
      if (count === null || IN_THE_BOX.has(after ?? "")) return;
      const startsType = after !== undefined && typeSpans.some(({ start }) => start === last);
      const isSetOf = before === "of" && !["pack", "box"].includes(words[first - 1]);
      const ofUnits =
        startsType || MULTIPLES.has(word) ||
        UNIT_WORDS.has(after ?? "") || (LOOSE_TYPES.has(after ?? "") && after !== "pack") ||
        BEFORE_COUNT.has(before ?? "") || isSetOf || (many.includes(count) && after !== "pack") ||
        // "2 Destined Rivals Booster Boxes".
        (i === 0 && isIn(sets, last));
      const alone =
        // An option has nothing else to count.
        i >= optionStart ||
        (before === undefined && after === undefined) || before === "of" || after === "pack" ||
        typeSpans.some(({ end }) => end === first + 1 && before !== undefined);
      if (!ofUnits && !alone) return;
      const from = before === "of" ? Math.max(0, i - 2) : before !== undefined && isFree(i - 1) ? i - 1 : i;
      counts.push({
        at: i,
        count,
        text: textOf(from, after === undefined ? i + 1 : last + 1),
        ofUnits,
        // "Booster Box - Scarlet & Violet 8 boxes" counts them all the same.
        afterEra: !(ofUnits && typeSpans.some(({ end }) => end <= i)) && generations.some((name) => findAll(words, phraseOf(name)).some(({ end }) => end === i)),
      });
    });
    return { loose, counts };
  }

  return function matchTitle(original: string): TitleMatch {
    const title = plainText(original);
    const read = readTitle(title);
    const { words, joints: signs, optionStart } = read;
    const used = new Array<boolean>(words.length).fill(false);
    const mark = (span: Span) => used.fill(true, span.start, span.end);

    const { found, spans, era, listed, added, chosen } = findSets(words, signs, optionStart);
    // The "&" of "Scarlet & Violet" joins no products.
    const joints = signs.filter(({ at }) => !spans.some(({ start, end }) => at > start && at < end));
    const { name: typeName, named, spans: typeSpans } = findType(words, joints, optionStart, spans, chosen);
    typeSpans.forEach(mark);
    const combined = named.length > 0 && (typeName === null || added);

    // "36 packs" in a booster box is one box, "10 pack" of an ETB is ten.
    let packs: string | null = null;
    const counts = PACK_COUNTS[typeName ?? ""];
    words.forEach((word, i) => {
      const at = word !== "pack" || used[i] ? null : countBefore(words, words[i - 1] === "booster" ? i - 1 : i, spans);
      if (!at || used[at.start]) return;
      const spelledOut = words[i - 1] === "booster";
      const contents = spelledOut || CONTENTS_WORDS.has(words[at.start - 1]);
      const expected = counts?.includes(at.count) || (contents && CONTENTS_COUNTS[typeName ?? ""]?.includes(at.count));
      if (expected || (!counts && spelledOut)) {
        mark({ start: CONTENTS_WORDS.has(words[at.start - 1]) ? at.start - 1 : at.start, end: i + 1 });
      } else if (counts && Number(at.count) > 1) packs = `${at.count} pack`;
    });

    // "ETB with 8 boosters" says the same as "8 booster packs".
    words.forEach((word, i) => {
      const at = word === "booster" && !used[i] && words[i + 1] !== "pack" ? countBefore(words, i, spans) : null;
      if (at && counts?.includes(at.count)) {
        mark({ start: CONTENTS_WORDS.has(words[at.start - 1]) ? at.start - 1 : at.start, end: i + 1 });
      }
    });

    // Lost Thunder's code is LOT. In capitals beside the set's name or in
    // brackets, it is the code.
    const bracketed = (word: string) => new RegExp(`[(\\[]\\s*${word}\\s*[)\\]]`, "i").test(title);
    const codeAt = words.findIndex(
      (word, i) =>
        found.some(({ code }) => code.toLowerCase() === word && new RegExp(`\\b${code}\\b`).test(title)) &&
        (bracketed(word) || spans.some(({ start, end }) => i === start - 1 || i === end))
    );
    const left = words.filter((word, i) => !used[i] && i !== codeAt);
    // "Booster Pack Set" is a pack of each picture. "Base Set Booster Pack" is one.
    const isPackSet =
      typeName === "booster_pack" &&
      words.some(
        (word, i) =>
          (word === "set" || word === "sets") && !used[i] && words[i - 1] !== "base" && !isIn(spans, i - 1) &&
          (i === optionStart || typeSpans.some(({ start, end }) => end === i || (words[i + 1] === "of" && start === i + 2)))
      );
    const several =
      packs !== null || isPackSet ||
      left.some(
        (word) =>
          (SEVERAL.has(word) && !(word === "display" && typeName === "booster_box")) ||
          (/^x\d+$|^\d+x$/.test(word) && !NOISE.has(word))
      );
    const isHalf = left.includes("half");
    const language = OTHER_SCRIPT.test(title) || left.some((word) => LANGUAGES.has(word));
    const warning = language
      ? "the title names another language and we only track English products"
      : combined
        ? "the title names more than one product and our price is for one"
        : packs
          ? `the title says "${packs}", which can mean several units, and our price is for one`
          : isHalf
            ? "the title reads like a part of a unit and our price is for a whole one"
          : several
            ? "the title reads like a case or several units and our price is for one"
            : null;
    const etbWords = named.length === 0 ? readEtbWords(words, [], spans) : null;
    const says: TitleMatch["title"] = {
      warning,
      typeName,
      // An era's name alone may only be the era: "Sword & Shield Evolving Skys ETB".
      setName: found.length === 1 && (chosen || !found[0].first) ? found[0].name : null,
      ...findOddUnits(
        { ...read, joints },
        typeSpans,
        spans,
        (i) => !used[i] && i !== codeAt && !isIn(spans, i)
      ),
      etb: etbWords?.regular.length ? "etb" : etbWords?.centers.length ? "pokemon_center_etb" : null,
      words,
      otherVersion: null,
    };

    const severalReason = packs
      ? `The title says "${packs}", which can mean several units. Our price is for one.`
      : isHalf
        ? "The title reads like a part of a unit. Our price is for a whole one."
        : "The title reads like a case or several units. Our price is for one.";
    const answer = (
      reason: string,
      product: MarketProduct | null = null,
      candidates: MarketProduct[] = [],
      careful = false
    ): TitleMatch => ({
      product,
      kind: "doubtful",
      reason: product && several ? severalReason : reason,
      candidates: candidates.slice(0, MAX_CANDIDATES),
      careful: careful || warning !== null,
      title: says,
    });

    const nothing = (reason: string, candidates: MarketProduct[] = []): TitleMatch => ({
      ...answer(reason, null, candidates),
      kind: "none",
    });

    if (language) return nothing("The title names another language. We only track English products.");
    if (combined) {
      const products = found.flatMap((set) => set.products);
      return answer(
        "The title names more than one product. Our price is for one.",
        null,
        products.filter((product) => named.includes(product.product_types?.name ?? ""))
      );
    }
    if (typeName === null) {
      return nothing(
        "The title does not name a sealed product we track, such as Booster Box or ETB.",
        found.length === 1 ? found[0].products : []
      );
    }

    const ofType = products.filter((p) => p.product_types?.name === typeName);
    const isYear = (word: string) => /^20\d\d$/.test(word);
    /** The words that say which product of the type it is. */
    const telling = () =>
      words.filter(
        (word, i) =>
          // "Surprise Box" is the type and the name at once.
          (!used[i] || (typeName === "miscellaneous" && isIn(typeSpans, i))) &&
          !NOISE.has(word) && !SEVERAL.has(word) && !isYear(word) && !(several && /\d/.test(word))
      );
    const withSetName = telling();
    spans.forEach(mark);
    // The search ignores "product" and "sets", so they say nothing about the product.
    // On their own they would find every one.
    const query = telling().filter((word) => !OPTIONAL_WORDS.has(word));

    /** The products the words fit when the title names no set, or null. */
    const withoutSet = (pool: MarketProduct[]): TitleMatch | null => {
      const results = rankBySearch(pool, query.join(" "));
      if (results.length === 0) return null;
      if (results.length > 1) return answer("The title fits several products.", null, results);
      // One word of a longer name can be part of another set's: "Dragon ETB" is not
      // surely Dragon Majesty.
      const names = [phraseOf(results[0].sets?.name ?? ""), vocabularies.get(results[0].id)!.variant]
        .map((name) => name.filter((word) => !NOISE.has(word)).length)
        .filter((length) => length > 0);
      return answer("The title does not name the set exactly.", results[0], results, query.length < Math.min(...names));
    };
    if (found.length === 0 && era === null) {
      return (query.length > 0 ? withoutSet(ofType) : null) ?? nothing("We could not find a set we track in the title.");
    }

    const isUnits = (word: string) => /\d/.test(word) || countOf(word) !== null || LOOSE_TYPES.has(word);
    const quote = (list: string[]) => [...new Set(list)].slice(0, 4).join(" ");
    const candidates = found.flatMap((set) => set.products).filter((p) => p.product_types?.name === typeName);
    // "Eevee Evolutions Premium Collection Vaporeon" is not of the set Evolutions.
    const nameInVariant = ofType.filter((product) => {
      const { variant } = vocabularies.get(product.id)!;
      return (
        !found.some((set) => set.name === product.sets?.name) &&
        found.some((set) => variant.length > set.words.length && findPhrase(variant, set.words)) &&
        variant.every((word) => words.includes(word))
      );
    });
    if (nameInVariant.length === 1) {
      const { variant, known } = vocabularies.get(nameInVariant[0].id)!;
      const extra = withSetName.filter((word) => !known.has(word) && !variant.includes(word));
      return answer(
        extra.length > 0 ? `The title also says "${quote(extra)}".` : "The title does not name the set exactly.",
        nameInVariant[0],
        [...nameInVariant, ...candidates],
        extra.some(isUnits)
      );
    }
    const ofEra = era === null ? [] : ofType.filter((p) => p.sets?.generations?.name === era);
    if (candidates.length === 0) {
      const name = found.map((set) => set.name).join(" or ") || era;
      const label = typeLabel(typeName);
      if (ofEra.length > 0) {
        const score = (product: MarketProduct) =>
          query.filter((word) => rankBySearch([product], word).length > 0).length;
        return (
          withoutSet(ofEra) ??
          answer(
            `We could not tell which ${era} ${label} this is.`,
            null,
            [...ofEra].sort((a, b) => score(b) - score(a))
          )
        );
      }
      // "Eevee Evolutions Premium Collection" is not of the set Evolutions.
      const byVariant = ofType.filter((product) =>
        found.some((set) => findPhrase(vocabularies.get(product.id)!.variant, set.words))
      );
      if (byVariant.length > 0) {
        return answer("The title does not name the set exactly.", byVariant.length === 1 ? byVariant[0] : null, byVariant);
      }
      return nothing(`We do not track ${article(label)} ${label} for ${name}.`, found.flatMap((s) => s.products));
    }

    const isKnown = (product: MarketProduct, word: string) => vocabularies.get(product.id)!.known.has(word);
    const variantOf = (product: MarketProduct) => vocabularies.get(product.id)!.variant;
    // "Paradox Rift ETB - Roaring Moon / Iron Valiant (Iron Valiant)": the option decides.
    const inOption = candidates.filter((product) =>
      words.some(
        (word, i) =>
          i >= optionStart && variantOf(product).includes(word) && !isKnown(product, word) &&
          !candidates.some((other) => other !== product && variantOf(other).includes(word))
      )
    );
    const isRejected = (product: MarketProduct, word: string, i: number) =>
      inOption.length === 1 && inOption[0] === product && i < optionStart &&
      candidates.some((other) => variantOf(other).includes(word));

    // The 10 of "Scarlet & Violet 10 Destined Rivals Booster Box". Not that of
    // "Scarlet & Violet 10 Booster Boxes" or "Scarlet & Violet - 10 Booster Boxes".
    const isOwnNumber = (product: MarketProduct, word: string, i: number) => {
      const isNumber =
        isEraNumber(word, vocabularies.get(product.id)!.era) && i !== optionStart &&
        seriesNames.some(
          ({ generation, name }) =>
            generation === product.sets?.generations?.name && i >= name.length &&
            name.every((part, j) => words[i - name.length + j] === part)
        );
      if (!isNumber) return false;
      // Look at this very number: a title can say "(Scarlet & Violet 10)" and
      // then "Scarlet & Violet 10 boxes".
      const before = words.filter((other, j) => j < i && other === word && words[j - 1] === words[i - 1]).length;
      const places = title.matchAll(
        new RegExp(
          `(?:^|[^\\p{L}\\p{N}])${words[i - 1]}([^\\p{L}\\p{N}]*)${word.replace(".", "\\.")}(?![\\d.]*\\d)(\\s*(?:[)\\]\u2014]|[\\p{Pd}:\u2022\u00B7]\\s))?`,
          "giu"
        )
      );
      const [, between = "", end] = [...places][before] ?? [];
      // A closing bracket or a dash ends the name: "(Scarlet & Violet 10) Booster Box",
      // "Scarlet & Violet 10 - Booster Box". Not that of "Scarlet & Violet 10-Pack".
      return /^\s+#?$/.test(between) && (end !== undefined || !says.counts.some(({ at }) => at === i));
    };

    const checked = candidates.map((product) => {
      const { variant, known, era: number } = vocabularies.get(product.id)!;
      return {
        product,
        /** Variant words the title does not say. */
        missing: variant.filter((word) => !words.includes(word) && !known.has(word)),
        /** Title words this product does not explain. */
        extra: words.filter(
          (word, i) =>
            !used[i] && !NOISE.has(word) && !SEVERAL.has(word) && !isYear(word) &&
            (!known.has(word) || (LOOSE_TYPES.has(word) && joints.some(({ at }) => at === i))) &&
            !variant.includes(word) && normalizeEraNumber(word) !== number && !isOwnNumber(product, word, i) &&
            !isRejected(product, word, i) &&
            // "Case (6 boxes)": the case is the reason to give.
            !(several && /\d/.test(word))
        ),
      };
    });
    const fits = checked.filter((c) => c.missing.length === 0 && c.extra.length === 0).map((c) => c.product);
    // A second set the title names has to be part of the product's own name:
    // "Cosmic Eclipse Premium Collection (TAG TEAM Generations)".
    const explainsSets = (product: MarketProduct) =>
      found.every(
        (set) => set.name === product.sets?.name || findPhrase(vocabularies.get(product.id)!.variant, set.words)
      );
    if (fits.length === 1) {
      if (!explainsSets(fits[0])) return answer("The title fits more than one set.", null, [...new Set([...fits, ...candidates])]);
      return warning
        ? answer("", fits[0], fits)
        : { product: fits[0], kind: "sure", reason: "", candidates: fits, careful: false, title: says };
    }
    const noExtra = (fits.length > 0 ? checked.filter((c) => fits.includes(c.product)) : checked).filter(
      (c) => c.extra.length === 0
    );
    if (listed && noExtra.length !== 1) return answer("The title fits more than one set.", null, candidates);
    if (noExtra.length > 1) {
      return answer("There are several versions and the title does not say which.", null, noExtra.map((c) => c.product));
    }
    if (noExtra.length === 1) {
      return answer(
        `The title does not say "${noExtra[0].product.variant ?? ""}".`,
        noExtra[0].product,
        candidates
      );
    }
    // Words we cannot explain. Behind the name of an era they can name the set.
    const inEra = ofEra.length > 0 && query.length > 0 ? withoutSet(ofEra) : null;
    if (inEra && !inEra.candidates.some((product) => candidates.includes(product))) return inEra;
    // A product of another set may have them all.
    const elsewhere = ofType.filter((product) => {
      const { variant, known } = vocabularies.get(product.id)!;
      return withSetName.every((word) => known.has(word) || variant.includes(word));
    });
    const best = Math.min(...checked.map((c) => c.extra.length + c.missing.length));
    const closest = checked.filter((c) => c.extra.length + c.missing.length === best);
    const others = [...new Set([...elsewhere, ...closest.map((c) => c.product), ...candidates])];
    // "XY Flashfire Booster Box" is not the box of the first XY set.
    const mayBeSet = era !== null;
    const { product: nearest, extra, missing } = closest[0];
    const product = elsewhere.length === 1 ? elsewhere[0] : closest.length === 1 ? nearest : null;
    // "151 Alakazam ex Box" is not the one with Zapdos.
    const names = extra.filter(namesVersion);
    const isOther = product === nearest && missing.length > 0 && names.length > 0;
    const optionNames = names.filter((word) => words.lastIndexOf(word) >= optionStart);
    if (inOption.length === 0 && optionNames.length > 0) says.otherVersion = quote(optionNames);
    return answer(
      isOther && !mayBeSet
        ? `The title says "${quote(names)}", not "${nearest.variant}".`
        : `The title also says "${quote(extra)}".${mayBeSet ? " If that is the name of a set, this is another product." : ""}`,
      product,
      others,
      // "ETB (2)" may be two of them, "Booster Bundle / Box" another product.
      mayBeSet || isOther || extra.some((word) => isUnits(word) || ACCESSORIES.has(word))
    );
  };
}

/** What the title says that one unit of the product does not explain, or null. */
function oddUnits(product: MarketProduct, { typeName, loose, counts }: TitleMatch["title"]): string | null {
  const label = phraseOf(product.product_types?.label ?? "");
  const variant = phraseOf(product.variant ?? "");
  const type = product.product_types?.name ?? "";
  const packs = PACK_COUNTS[type] ?? [];
  const isPart = (word: string) => label.includes(word) || variant.includes(word);
  const oddWord = loose.find(({ word, count, joined }) => {
    if (joined && typeName !== null) return true;
    if (variant.includes(word) || label.at(-1) === word) return false;
    // "Booster Box (36 packs)".
    if (word === "pack" && count !== null && packs.includes(count)) return false;
    // A booster is a booster pack, and nobody sells a box of collections.
    if (word === "booster") return label.at(-1) !== "pack";
    if (word === "box" && !label.some((part) => LOOSE_TYPES.has(part))) return false;
    return typeName !== null || !label.includes(word);
  });
  if (oddWord) return oddWord.text;
  const era = product.sets?.era_number?.toUpperCase() ?? "";
  const oddCount = counts.find(
    ({ count, ofUnits, afterEra }) =>
      // "3 blisters" are not the 3 of a "3-Pack Blister".
      !(ofUnits ? variant.includes(count) : isPart(count)) && !(afterEra && isEraNumber(count, era)) && (ofUnits || !packs.includes(count))
  );
  return oddCount?.text ?? null;
}

/**
 * Why a match by SKU looks wrong, or null. Shops copy one SKU onto every variant
 * of a product, so the SKU of a box can sit on a case or on a loose pack.
 */
export function skuConflict(product: MarketProduct, match: TitleMatch): string | null {
  const name = marketProductName(product);
  const { warning, typeName, setName, etb, otherVersion, words } = match.title;
  if (warning) return `The SKU is ours for ${name}, but ${warning}.`;
  if (match.kind === "sure" && match.product && match.product.id !== product.id) {
    return `The SKU is ours for ${name}, but the title reads like ${marketProductName(match.product)}.`;
  }
  const type = product.product_types?.name ?? "";
  const other = match.product;
  // "Lost Origin UPC (Arceus)" says enough to know that it is not Charizard's.
  const isSibling =
    other !== null && other.id !== product.id &&
    other.sets?.name === product.sets?.name && other.product_types?.name === type;
  if (isSibling) {
    const own = phraseOf(product.variant ?? "");
    if (phraseOf(other.variant ?? "").some((word) => namesVersion(word) && !own.includes(word) && words.includes(word))) {
      return `The SKU is ours for ${name}, but the title reads like ${marketProductName(other)}.`;
    }
  }
  const isNamed = phraseOf(product.variant ?? "").some((word) => namesVersion(word) && words.includes(word));
  if (otherVersion && product.variant && !isNamed) {
    return `The SKU is ours for ${name}, but the title says "${otherVersion}", not "${product.variant}".`;
  }
  if (etb !== null && isEtb(type) && etb !== type) {
    return `The SKU is ours for ${name}, but the title ${etb === "etb" ? "reads like the normal ETB" : 'also says "Pokemon Center"'}.`;
  }
  const typeDiffers =
    typeName !== null && typeName !== "miscellaneous" && typeName !== type;
  const setDiffers =
    setName !== null && setName !== product.sets?.name &&
    // The set "Evolutions" in the title of the "Eevee Evolutions" collection.
    findPhrase(phraseOf(product.variant ?? ""), phraseOf(setName)) === null;
  if (typeDiffers || setDiffers) return `The SKU is ours for ${name}, but the title reads like another product.`;
  const odd = oddUnits(product, match.title);
  return odd === null ? null : `The SKU is ours for ${name}, but the title also says "${odd}".`;
}
