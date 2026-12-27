/**
 * The one product search: /prices, /market and "Add Holding" all use it.
 *
 * People type a product the way they say it ("evolving skies booster box",
 * "151 etb", "sv 3.5 bundle"), and no single column holds that phrase. So each
 * word has to match somewhere in the product, in any order. Only when nothing
 * matches are near misses accepted ("evolvng skies").
 */
import { ERA_PREFIX, normalizeEraNumber } from "./eraNumber";

export interface SearchableProduct {
  id: number;
  variant?: string | null;
  sets?: {
    name?: string | null;
    code?: string | null;
    era_number?: string | null;
    release_date?: string | null;
    generations?: { name?: string | null } | null;
  } | null;
  product_types?: { name?: string | null; label?: string | null } | null;
}

// What collectors call a product type besides its label, most wanted first.
// The order also breaks ties between equally good matches.
export const TYPE_ALIASES: Record<string, string> = {
  booster_box: "bb display",
  etb: "etb",
  pokemon_center_etb: "etb pc pcetb",
  booster_bundle: "",
  booster_pack: "",
  ultra_premium_collection: "upc",
  super_premium_collection: "spc",
  three_pack_blister: "3pk",
};
const TYPE_ORDER = Object.keys(TYPE_ALIASES);

// Words people add that rarely appear in a product. They count when they
// match and are ignored when they do not. On their own they fit every product.
export const OPTIONAL_WORDS: ReadonlySet<string> = new Set([
  "pokemon", "tcg", "trading", "card", "cards", "game", "sealed", "product", "products", "english",
  "set", "sets", "the", "a", "of", "and", "with",
]);

type Entry = { words: string[]; setName: string[]; eraName: string[]; code: string; era: string };
const entries = new WeakMap<SearchableProduct, Entry>();

/** Lower-case words without accents or punctuation; keeps the dot in "3.5". */
export function toWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f'’]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, " ")
    .replace(/\.(?!\d)|(?<!\d)\./g, " ")
    .split(" ")
    .filter(Boolean);
}

/** "Scarlet & Violet" is also "scarlet and violet", "Pokemon GO" is also "go". */
const nameWords = (name: string | null | undefined) =>
  toWords(name ?? "").filter((word) => !OPTIONAL_WORDS.has(word));

function entryFor(product: SearchableProduct): Entry {
  let entry = entries.get(product);
  if (!entry) {
    const { sets: set, product_types: type, variant } = product;
    const era = (set?.era_number ?? "").toUpperCase();
    entry = {
      words: toWords(
        [
          set?.name, set?.code, era, set?.generations?.name,
          type?.label, type?.name, TYPE_ALIASES[type?.name ?? ""],
          variant,
          // "SV base", "Sword & Shield base set": the first set of an era.
          /^[A-Z]+1$/.test(era) ? "base" : "",
        ].join(" ")
      ),
      setName: nameWords(set?.name),
      eraName: nameWords(set?.generations?.name),
      code: toWords(set?.code ?? "").join(""),
      era,
    };
    entries.set(product, entry);
  }
  return entry;
}

const SPACED_ERA_NUMBER = new RegExp(`\\b${ERA_PREFIX}[\\s-]+(0*\\d{1,2}(?:\\.5)?)(?![\\d.])`, "g");
const ERA_AND_SET_NAME = new RegExp(`\\b${ERA_PREFIX}(\\d{3})\\b`, "g");

/** The words of a query or a product title, with "sv 3.5" joined into one era number. */
export function toTokens(query: string): string[] {
  return toWords(
    query
      .toLowerCase()
      // "sv 3.5" and "SWSH-12.5" are one era number; "sv151" is two words.
      .replace(SPACED_ERA_NUMBER, "$1$2")
      .replace(ERA_AND_SET_NAME, "$1 $2")
  );
}

function strictScore(token: string, entry: Entry): number {
  const era = normalizeEraNumber(token);
  // An era number is exact: "SV1" is Scarlet & Violet, not SV10.
  if (era) return entry.era === era ? 6 : 0;
  if (token === entry.code) return 6;
  // "boxes" also finds "box", just not as well as the word itself.
  const singular = token.length > 3 && token.endsWith("s") ? [token.slice(0, -1)] : [];
  if (token.length > 4 && token.endsWith("es")) singular.push(token.slice(0, -2));
  let best = 0;
  for (const word of entry.words) {
    if (word === token) return 4;
    if (singular.includes(word)) best = Math.max(best, 3);
    else if (word.startsWith(token)) best = Math.max(best, 2);
    // Inside a word only from four letters on: "zard" is Charizard, but "tin"
    // is not Destined Rivals.
    else if (token.length >= 4 && word.includes(token)) best = Math.max(best, 1);
  }
  return best;
}

/** Edits between two words (a swap of neighbours counts once), or max + 1. */
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        row[j] = Math.min(row[j], beforePrevious[j - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = row;
  }
  return previous[b.length];
}

function looseScore(token: string, entry: Entry): number {
  const strict = strictScore(token, entry);
  if (strict > 0 || token.length < 4 || /\d/.test(token)) return strict;
  const allowed = token.length >= 8 ? 2 : 1;
  const near = entry.words.some(
    (word) =>
      word.length >= 4 &&
      // Not a word of the product, see entryFor: a "case" is no first set.
      word !== "base" &&
      (editDistance(token, word, allowed) <= allowed ||
        // Still typing: compare with the start of a longer word.
        editDistance(token, word.slice(0, token.length), allowed) <= allowed)
  );
  return near ? 0.5 : 0;
}

type Match<T> = { product: T; score: number };

function match<T extends SearchableProduct>(products: T[], query: string): Match<T>[] {
  const tokens = toTokens(query);
  if (tokens.length === 0 && query.trim() !== "") return [];
  if (tokens.every((token) => OPTIONAL_WORDS.has(token))) {
    return products.map((product) => ({ product, score: 0 }));
  }
  const run = (scoreOf: typeof strictScore) =>
    products.flatMap((product): Match<T>[] => {
      const entry = entryFor(product);
      let score = 0;
      for (const token of tokens) {
        const points = scoreOf(token, entry);
        if (points === 0 && !OPTIONAL_WORDS.has(token)) return [];
        score += points;
      }
      return [{ product, score }];
    });
  const strict = run(strictScore);
  return strict.length > 0 ? strict : run(looseScore);
}

/** The products that match, in the order they were given. */
export function filterBySearch<T extends SearchableProduct>(products: T[], query: string): T[] {
  return match(products, query).map((m) => m.product);
}

/**
 * How long a name the query contains, for a product of the set or the era with
 * that name. "Evolutions" is a set, but "mega evolutions" is an era, and
 * "Scarlet & Violet" is both: then the set comes first.
 */
function nameLength(product: SearchableProduct, typed: ReadonlySet<string>): number {
  const { setName, eraName } = entryFor(product);
  const lengthOf = (name: string[]) => (name.every((word) => typed.has(word)) ? name.join("").length : 0);
  const [set, era] = [lengthOf(setName), lengthOf(eraName)];
  return set > 0 && set >= era ? set + 0.5 : era;
}

/**
 * The products that match, best first: those of the set whose name was typed,
 * then the better match. Ties go to newer sets and commoner types.
 */
export function rankBySearch<T extends SearchableProduct>(products: T[], query: string): T[] {
  const typed = new Set(toTokens(query));
  const typeRank = (p: T) => {
    const index = TYPE_ORDER.indexOf(p.product_types?.name ?? "");
    return index < 0 ? TYPE_ORDER.length : index;
  };
  return match(products, query)
    .map((m) => ({ ...m, name: nameLength(m.product, typed) }))
    .sort(
      (a, b) =>
        b.name - a.name ||
        b.score - a.score ||
        (b.product.sets?.release_date ?? "").localeCompare(a.product.sets?.release_date ?? "") ||
        typeRank(a.product) - typeRank(b.product) ||
        a.product.id - b.product.id
    )
    .map((m) => m.product);
}
