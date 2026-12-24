/**
 * Finds the catalogue product a shop's title names: "Pokémon TCG: Destined
 * Rivals ETB (Pokemon Center)".
 *
 * A match is "sure" only when the title names the set, the product type and,
 * if there is one, the variant, and says nothing we cannot explain. Everything
 * else is at most a suggestion with a reason, because a wrong match puts a
 * wrong price beside a seller's product.
 */
import { normalizeEraNumber } from "../lib/eraNumber";
import { TYPE_ALIASES, rankBySearch, toTokens, toWords } from "../lib/productSearch";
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
  /** What the title says, used to check a match made by SKU. */
  title: { warning: string | null; typeName: string | null; setName: string | null };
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
};

// The number of packs in one unit: "Booster Box (36 packs)" is still one box.
const PACK_COUNTS: Record<string, string[]> = {
  booster_box: ["36"],
  booster_bundle: ["6"],
  etb: ["8", "9", "10"],
  pokemon_center_etb: ["8", "9", "10", "11"],
  booster_pack: ["1"],
};

const NOISE = new Set(
  (
    "pokemon tcg trading card game sealed factory brand new english eng en the a of with set official authentic " +
    "original genuine expansion series era edition version release preorder order pre in stock single one each 1 1x x1 " +
    "canada canadian free shipping"
  ).split(" ")
);

const LANGUAGES = new Set(
  (
    "japanese japan jp jpn jap korean korea kr kor chinese china cn simplified traditional french francais fr " +
    "german deutsch italian spanish espanol portuguese thai indonesian"
  ).split(" ")
);

const SEVERAL = new Set("case cases lot lots bulk wholesale dozen half pair display".split(" "));

// "Booster Box + ETB". Not "with": "ETB with 9 booster packs" is one ETB.
const JOINERS = /[+&]|\band\b|\bplus\b/i;

const PLURALS: Record<string, string> = {
  boxes: "box", packs: "pack", boosters: "booster", bundles: "bundle", collections: "collection",
  displays: "display", blisters: "blister", etbs: "etb", upcs: "upc", centre: "center", cards: "card", ct: "pack",
};

const simplify = (words: string[]) =>
  words.map((word) => PLURALS[word] ?? word).filter((word) => word !== "and");
const phraseOf = (text: string) => simplify(toWords(text));

type Span = { start: number; end: number };

function findPhrase(words: string[], phrase: string[]): Span | null {
  if (phrase.length === 0) return null;
  for (let start = 0; start + phrase.length <= words.length; start += 1) {
    if (phrase.every((word, i) => words[start + i] === word)) {
      return { start, end: start + phrase.length };
    }
  }
  return null;
}

type SetEntry = {
  name: string;
  words: string[];
  era: string;
  /** The first set of an era shares its name: "Sword & Shield". */
  first: boolean;
  generation: string;
  products: MarketProduct[];
};

type Phrase = { words: string[]; typeName: string };

/** The product-specific half of "is this word explained?", built once. */
type Vocabulary = { variant: string[]; known: Set<string>; era: string };

export function createTitleMatcher(
  products: readonly MarketProduct[]
): (title: string) => TitleMatch {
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
    vocabularies.set(product.id, {
      variant: phraseOf(product.variant ?? "").filter((word) => !NOISE.has(word)),
      known: new Set([
        ...typeTexts.flatMap(phraseOf),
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
        era,
        first,
        generation: set.generations?.name ?? "",
        products: [],
      };
      entry.products.push(product);
      sets.set(set.name, entry);
    }
  }
  const phrases = [...typePhrases.values()].sort((a, b) => b.words.length - a.words.length);
  const generations = [...new Set([...sets.values()].map((set) => set.generation))].map(phraseOf);
  const typeLabel = (name: string) =>
    products.find((p) => p.product_types?.name === name)?.product_types?.label ?? name;

  /** The one set the title names, the sets it could be, and where it says so. */
  function findSets(words: string[]): { found: SetEntry[]; spans: Span[] } {
    const all = [...sets.values()].flatMap((set) => {
      const span = findPhrase(words, set.words);
      return span ? [{ set: set as SetEntry | null, span }] : [];
    });
    for (const generation of generations) {
      const span = findPhrase(words, generation);
      if (span) all.push({ set: null, span });
    }
    // "Prismatic Evolutions" is not also the set "Evolutions".
    const whole = all.filter(
      ({ span: a }) =>
        !all.some(({ span: b }) => b.start <= a.start && b.end >= a.end && b.end - b.start > a.end - a.start)
    );
    const spans = whole.map(({ span }) => span);
    const named = whole.flatMap(({ set }) => (set ? [set] : []));
    // In "Scarlet & Violet 151" the first name is the era, not the set.
    const specific = named.filter((set) => !set.first);
    if (specific.length > 0) return { found: specific, spans };
    const eras = words.map(normalizeEraNumber).filter((era) => era !== null);
    const byEra = [...sets.values()].filter((set) => eras.includes(set.era));
    return { found: byEra.length > 0 ? byEra : named, spans };
  }

  /** The product type the words name, and where. */
  function findType(words: string[]): { name: string; spans: Span[] } | null {
    let name: string | null = null;
    const spans: Span[] = [];
    for (const phrase of phrases) {
      const span = findPhrase(words, phrase.words);
      if (!span) continue;
      name = phrase.typeName;
      spans.push(span);
      break;
    }
    const pokemonCenter =
      findPhrase(words, ["pokemon", "center"]) ?? findPhrase(words, ["pc"]) ?? findPhrase(words, ["pcetb"]);
    if (pokemonCenter && (name === "etb" || words.includes("pcetb"))) {
      name = "pokemon_center_etb";
      spans.push(pokemonCenter);
    }
    return name === null ? null : { name, spans };
  }

  return function matchTitle(title: string): TitleMatch {
    const words = simplify(toTokens(title));
    const used = new Array<boolean>(words.length).fill(false);
    const mark = (span: Span) => used.fill(true, span.start, span.end);

    const type = findType(words);
    type?.spans.forEach(mark);
    const typeName = type?.name ?? null;
    // The words alone hide a second product: those of an ETB also explain "ETB + ETB".
    const parts = title.split(JOINERS).flatMap((part) => findType(simplify(toTokens(part)))?.name ?? []);
    const combined = parts.length > 1;
    const count = words.findIndex(
      (word, i) =>
        !used[i] &&
        (PACK_COUNTS[typeName ?? ""] ?? []).includes(word) &&
        (words[i + 1] === "pack" || (words[i + 1] === "booster" && words[i + 2] === "pack"))
    );
    if (count >= 0) mark({ start: count, end: count + (words[count + 1] === "pack" ? 2 : 3) });

    const { found, spans } = findSets(words);
    const left = words.filter((word, i) => !used[i]);
    const several = left.find(
      (word) =>
        (SEVERAL.has(word) && !(word === "display" && typeName === "booster_box")) ||
        (/^x\d+$|^\d+x$/.test(word) && !NOISE.has(word))
    );
    const language = left.find((word) => LANGUAGES.has(word));
    const warning = language
      ? "the title names another language and we only track English products"
      : combined
        ? "the title names more than one product and our price is for one"
        : several
          ? "the title reads like a case or several units and our price is for one"
          : null;
    const says = {
      warning,
      typeName,
      // An era's name alone may only be the era: "Sword & Shield Evolving Skys ETB".
      setName: found.length === 1 && !found[0].first ? found[0].name : null,
    };

    const answer = (
      reason: string,
      product: MarketProduct | null = null,
      candidates: MarketProduct[] = []
    ): TitleMatch => ({
      product,
      kind: "doubtful",
      reason,
      candidates: candidates.slice(0, MAX_CANDIDATES),
      title: says,
    });

    const nothing = (reason: string, candidates: MarketProduct[] = []): TitleMatch => ({
      ...answer(reason, null, candidates),
      kind: "none",
    });

    if (language) return nothing("The title names another language. We only track English products.");
    if (typeName === null) {
      return nothing(
        "The title does not name a sealed product we track, such as Booster Box or ETB.",
        found.length === 1 ? found[0].products : []
      );
    }

    if (combined) {
      const named = found
        .flatMap((set) => set.products)
        .filter((product) => parts.includes(product.product_types?.name ?? ""));
      return answer("The title names more than one product. Our price is for one.", null, named);
    }

    const ofType = products.filter((p) => p.product_types?.name === typeName);
    // What is left once the type, the era and filler are taken out of the title.
    const query = words.filter((word, i) => !used[i] && !NOISE.has(word) && !SEVERAL.has(word));
    if (found.length === 0) {
      const results = query.length > 0 ? rankBySearch(ofType, query.join(" ")) : [];
      if (results.length === 0) return nothing("We could not find a set we track in the title.");
      if (results.length > MAX_CANDIDATES) return answer("The title fits several products.", null, results);
      return results.length === 1
        ? answer("The title does not name the set exactly.", results[0], results)
        : answer("The title fits several products.", null, results);
    }

    const candidates = found.flatMap((set) => set.products).filter((p) => p.product_types?.name === typeName);
    if (candidates.length === 0) {
      const named = found.map((set) => set.name).join(" or ");
      return nothing(`We do not track a ${typeLabel(typeName)} for ${named}.`, found.flatMap((s) => s.products));
    }

    spans.forEach(mark);
    const checked = candidates.map((product) => {
      const { variant, known, era } = vocabularies.get(product.id)!;
      return {
        product,
        /** Variant words the title does not say. */
        missing: variant.filter((word) => !words.includes(word) && !known.has(word)),
        /** Title words this product does not explain. */
        extra: words.filter(
          (word, i) =>
            !used[i] && !NOISE.has(word) && !SEVERAL.has(word) && !/^20\d\d$/.test(word) &&
            !known.has(word) && !variant.includes(word) && normalizeEraNumber(word) !== era &&
            // "Case (6 boxes)": the case is the reason to give.
            !(several && /\d/.test(word))
        ),
      };
    });
    const fits = checked.filter((c) => c.missing.length === 0 && c.extra.length === 0).map((c) => c.product);
    if (fits.length === 1 && !warning) {
      return { product: fits[0], kind: "sure", reason: "", candidates: fits, title: says };
    }
    if (fits.length === 1) {
      return answer("The title reads like a case or several units. Our price is for one.", fits[0], fits);
    }
    const noExtra = (fits.length > 0 ? checked.filter((c) => fits.includes(c.product)) : checked).filter(
      (c) => c.extra.length === 0
    );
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
    // Words we cannot explain. A product of another set may have them all.
    const elsewhere = ofType.filter((product) => {
      const { variant, known } = vocabularies.get(product.id)!;
      return query.every((word) => known.has(word) || variant.includes(word));
    });
    const best = Math.min(...checked.map((c) => c.extra.length + c.missing.length));
    const closest = checked.filter((c) => c.extra.length + c.missing.length === best);
    const others = [...new Set([...elsewhere, ...closest.map((c) => c.product), ...candidates])];
    const unexplained = [...new Set(closest[0].extra)].slice(0, 4).join(" ");
    return answer(
      `The title also says "${unexplained}".`,
      elsewhere.length === 1 ? elsewhere[0] : closest.length === 1 ? closest[0].product : null,
      others
    );
  };
}

/**
 * Why a match by SKU looks wrong, or null. Shops copy one SKU onto every variant
 * of a product, so the SKU of a box can sit on a case or on a loose pack.
 */
export function skuConflict(product: MarketProduct, match: TitleMatch): string | null {
  const name = marketProductName(product);
  const { warning, typeName, setName } = match.title;
  if (warning) return `The SKU is ours for ${name}, but ${warning}.`;
  if (match.kind === "sure" && match.product && match.product.id !== product.id) {
    return `The SKU is ours for ${name}, but the title reads like ${marketProductName(match.product)}.`;
  }
  const typeDiffers =
    typeName !== null && typeName !== "miscellaneous" && typeName !== product.product_types?.name;
  const setDiffers = setName !== null && setName !== product.sets?.name;
  return typeDiffers || setDiffers
    ? `The SKU is ours for ${name}, but the title reads like another product.`
    : null;
}
