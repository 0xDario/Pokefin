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
  /** The title may mean more or less than one unit, so the seller has to look at this row itself. */
  careful: boolean;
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

// What can stand between two products: "Booster Box + ETB", "ETB / Pokemon Center
// ETB". Not "with": "ETB with 9 booster packs" is one ETB.
const JOINERS = /([+&/|,]|\b(?:and|plus|or)\b)/i;
// Between two names of one type these add a product. The others can separate two
// spellings: "Elite Trainer Box / ETB".
const ADDS = /[+&]|and|plus/i;

// Each can be a product of its own: "Booster Bundle / Box". A type explains such
// a loose word only when its own name ends in it: "Booster Box (sealed box)".
const LOOSE_TYPES = new Set("box pack bundle booster blister".split(" "));

const PLURALS: Record<string, string> = {
  boxes: "box", packs: "pack", boosters: "booster", bundles: "bundle", collections: "collection",
  displays: "display", blisters: "blister", etbs: "etb", upcs: "upc", centre: "center", cards: "card", ct: "pack",
};

/** "36ct" and "36 packs" both become "36 pack". */
const simplify = (words: string[]) =>
  words
    .flatMap((word) => word.replace(/^(\d+)(ct|pk|packs?)$/, "$1 pack").split(" "))
    .map((word) => PLURALS[word] ?? word)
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

type Joint = { at: number; adds: boolean; comma: boolean };

/** The words of a title, and where a sign or word may join two products. */
function readTitle(title: string): { words: string[]; joints: Joint[]; optionStart: number } {
  const words: string[] = [];
  const joints: Joint[] = [];
  const read = (text: string) => {
    text.replace(/\bw\//gi, "with ").split(JOINERS).forEach((piece, i) => {
      // split() puts the joiners at the odd places.
      if (i % 2 === 0) words.push(...simplify(toTokens(piece)));
      else {
        joints.push({ at: words.length, adds: ADDS.test(piece), comma: piece === "," });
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
  return { words, joints, optionStart };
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

/** The number in front of the word at `end`: "36", "36x" or "36 x". */
function countBefore(words: string[], end: number): (Span & { count: string }) | null {
  const at = words[end - 1] === "x" ? end - 2 : end - 1;
  const count = /^(\d+)x?$/.exec(words[at] ?? "")?.[1];
  return count === undefined ? null : { start: at, end, count };
}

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
  const generations = [...new Set([...sets.values()].map((set) => set.generation))];
  const typeLabel = (name: string) =>
    products.find((p) => p.product_types?.name === name)?.product_types?.label ?? name;

  /**
   * The one set the title names or the sets it could be, and where it says so.
   * `era` is set when the title may name only an era: "Sword & Shield".
   */
  function findSets(words: string[], optionStart: number): { found: SetEntry[]; spans: Span[]; era: string | null } {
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
    const named = [...new Set(whole.flatMap(({ set }) => (set ? [set] : [])))];
    // In "Scarlet & Violet 151" the first name is the era, not the set.
    const sub = named.filter((set) => !set.first);
    if (sub.length > 0) {
      // The name of another era contradicts the set: "Destined Rivals Mega Evolution".
      const specific = named.filter((set) => !set.first || !sub.some(({ generation }) => generation === set.generation));
      // "White Flare / Black Bolt Booster Bundle (Black Bolt)": the option decides.
      const chosen = specific.filter((set) => {
        const at = whole.filter((w) => w.set === set).map(({ span }) => span.start);
        return at.some((start) => start < optionStart) && at.some((start) => start >= optionStart);
      });
      return { found: chosen.length === 1 ? chosen : specific, spans, era: null };
    }
    const eras = words.map(normalizeEraNumber).filter((era) => era !== null);
    const byEra = [...sets.values()].filter((set) => eras.includes(set.era));
    if (byEra.length > 0) return { found: byEra, spans, era: null };
    const names = new Set(whole.map(({ generation }) => generation));
    return { found: named, spans, era: names.size === 1 ? [...names][0] : null };
  }

  /** Every place where the words name a product type, in order. */
  function findMentions(words: string[], breaks: number[]): Mention[] {
    // "Booster Bundle / Box" and "Booster Bundle (Box)" are not a "booster bundle box".
    const isSplit = ({ start, end }: Span) =>
      breaks.some((at) => {
        const before = words.slice(start, at).join(" ");
        return at > start && at < end && phrases.some((phrase) => phrase.words.join(" ") === before);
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

  function findType(words: string[], joints: Joint[], optionStart: number): TypeReading {
    const all = findMentions(words, [optionStart, ...joints.map(({ at }) => at)]);
    // "ETB with 9 booster packs": the packs are what is in the box.
    const isContents = (mention: Mention) =>
      mention.typeName === "booster_pack" &&
      countBefore(words, mention.start) !== null &&
      all.some(({ typeName }) => typeName !== "booster_pack");
    const mentions = all.filter((mention) => !isContents(mention));
    const between = (a: Span, b: Span) => joints.filter(({ at }) => at >= a.end && at <= b.start);

    // "Elite Trainer Box (Pokemon Center)": the words stand apart.
    const center = [...findAll(words, ["pokemon", "center"]), ...findAll(words, ["pc"])].find(
      (span) => !all.some((mention) => mention.start <= span.start && mention.end >= span.end)
    );
    const spans: Span[] = [...mentions];
    const etbs = mentions.filter(({ typeName }) => typeName === "etb");
    let several = false;
    if (center && etbs.length > 0) {
      spans.push(center);
      const before = etbs.filter((etb) => etb.end <= center.start).at(-1);
      // "ETB / ETB Pokemon Center" and "ETB / Pokemon Center" are two products.
      const apart =
        etbs.some((etb, i) => i > 0 && between(etbs[i - 1], etb).length > 0) ||
        (before !== undefined && between(before, center).some(({ at, comma }) => at === center.start && !comma));
      if (apart) {
        several = true;
        mentions.push({ ...center, typeName: "pokemon_center_etb" });
      } else {
        for (const etb of etbs) etb.typeName = "pokemon_center_etb";
      }
    }
    for (let i = 1; i < mentions.length; i += 1) {
      const [a, b] = [mentions[i - 1], mentions[i]];
      const joined = between(a, b);
      if (a.typeName === b.typeName) several ||= joined.some(({ adds }) => adds);
      // "Pokemon Center ETB - Destined Rivals Elite Trainer Box" is one product.
      else several ||= !(isEtb(a.typeName) && isEtb(b.typeName)) || joined.length > 0;
    }

    const typesOf = (list: Mention[]) => [...new Set(list.map(({ typeName }) => typeName))];
    const named = typesOf(mentions);
    if (named.length === 0) return { name: null, named, spans };
    if (!several) return { name: named.includes("pokemon_center_etb") ? "pokemon_center_etb" : named[0], named, spans };
    // "Booster Box / Booster Bundle (Booster Box)" is the variant "Booster Box".
    const listed = typesOf(mentions.filter(({ start }) => start < optionStart));
    const chosen = typesOf(mentions.filter(({ start }) => start >= optionStart));
    const decided = listed.length > 1 && chosen.length === 1 && listed.includes(chosen[0]);
    return { name: decided ? chosen[0] : null, named, spans };
  }

  return function matchTitle(title: string): TitleMatch {
    const { words, joints: signs, optionStart } = readTitle(title);
    const used = new Array<boolean>(words.length).fill(false);
    const mark = (span: Span) => used.fill(true, span.start, span.end);

    const { found, spans, era } = findSets(words, optionStart);
    // The "&" of "Scarlet & Violet" joins no products.
    const joints = signs.filter(({ at }) => !spans.some(({ start, end }) => at > start && at < end));
    const { name: typeName, named, spans: typeSpans } = findType(words, joints, optionStart);
    typeSpans.forEach(mark);
    const combined = typeName === null && named.length > 0;

    // "36 packs" in a booster box is one box, "10 pack" of an ETB is ten.
    let packs: string | null = null;
    const counts = PACK_COUNTS[typeName ?? ""];
    words.forEach((word, i) => {
      const at = word !== "pack" || used[i] ? null : countBefore(words, words[i - 1] === "booster" ? i - 1 : i);
      if (!at || used[at.start]) return;
      const spelledOut = words[i - 1] === "booster";
      const contents = spelledOut || CONTENTS_WORDS.has(words[at.start - 1]);
      const expected = counts?.includes(at.count) || (contents && CONTENTS_COUNTS[typeName ?? ""]?.includes(at.count));
      if (expected || (!counts && spelledOut)) {
        mark({ start: CONTENTS_WORDS.has(words[at.start - 1]) ? at.start - 1 : at.start, end: i + 1 });
      } else if (counts && Number(at.count) > 1) packs = `${at.count} pack`;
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
    const several =
      packs !== null ||
      left.some(
        (word) =>
          (SEVERAL.has(word) && !(word === "display" && typeName === "booster_box")) ||
          (/^x\d+$|^\d+x$/.test(word) && !NOISE.has(word))
      );
    const language = left.find((word) => LANGUAGES.has(word));
    const warning = language
      ? "the title names another language and we only track English products"
      : combined
        ? "the title names more than one product and our price is for one"
        : packs
          ? `the title says "${packs}", which can mean several units, and our price is for one`
          : several
            ? "the title reads like a case or several units and our price is for one"
            : null;
    const says = {
      warning,
      typeName,
      // An era's name alone may only be the era: "Sword & Shield Evolving Skys ETB".
      setName: found.length === 1 && !found[0].first ? found[0].name : null,
    };

    const severalReason = packs
      ? `The title says "${packs}", which can mean several units. Our price is for one.`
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
          (!used[i] || (typeName === "miscellaneous" && typeSpans.some(({ start, end }) => i >= start && i < end))) &&
          !NOISE.has(word) && !SEVERAL.has(word) && !isYear(word) && !(several && /\d/.test(word))
      );
    const withSetName = telling();
    spans.forEach(mark);
    const query = telling();

    /** The products the words fit when the title names no set, or null. */
    const withoutSet = (pool: MarketProduct[]): TitleMatch | null => {
      const results = rankBySearch(pool, query.join(" "));
      if (results.length === 0) return null;
      return results.length === 1
        ? answer("The title does not name the set exactly.", results[0], results)
        : answer("The title fits several products.", null, results);
    };
    if (found.length === 0 && era === null) {
      return (query.length > 0 ? withoutSet(ofType) : null) ?? nothing("We could not find a set we track in the title.");
    }

    const candidates = found.flatMap((set) => set.products).filter((p) => p.product_types?.name === typeName);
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
            !variant.includes(word) && normalizeEraNumber(word) !== number &&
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
    const unexplained = [...new Set(closest[0].extra)].slice(0, 4).join(" ");
    return answer(
      `The title also says "${unexplained}".`,
      elsewhere.length === 1 ? elsewhere[0] : closest.length === 1 ? closest[0].product : null,
      others,
      // "ETB (2)" may be two of them, "Booster Bundle / Box" another product.
      closest[0].extra.some((word) => /\d/.test(word) || LOOSE_TYPES.has(word))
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
