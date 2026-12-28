/**
 * The Collectr import: reads the file (importFile.ts) and finds the catalogue
 * product of every row. What the preview shows, ticks and saves is in
 * importRows.ts.
 *
 * The wrong product is worse than no product. A row gets a product only when
 * its name says exactly one, by the rules of Seller Tools (compare/titleMatch.ts);
 * everything else comes with suggestions for the visitor to choose from.
 */
import { createTitleMatcher, type TitleMatch } from "../compare/titleMatch";
import type { Currency } from "./currency";
import { readCollectrFile, type CollectrFile, type CollectrRow } from "./importFile";
import { getAllProducts, type CatalogProduct } from "./portfolio";

export type ImportItem = CollectrRow & {
  /** The row's place in the file: unique, and the order on screen. */
  id: number;
  /** The product the row names without a doubt, or null. */
  product: CatalogProduct | null;
  /** "other": the row names no product we track, so the suggestions are only a start. */
  match: "sure" | "doubtful" | "other";
  /** Why it is not sure, for the visitor. */
  matchReason: string;
  /**
   * Set when the name may mean more or less than one unit: "Booster Box Case".
   * That stays open after the product is chosen, because our price, and the
   * cost to enter, are for one.
   */
  unitDoubt: string | null;
  suggestions: CatalogProduct[];
  /**
   * Minted once per parsed row and sent with every attempt to save it, so a row
   * whose answer was lost is not added twice (F033).
   */
  key: string;
};

export type ProcessedImport = {
  items: ImportItem[];
  /** Rows the preview does not list, because Pokéfin does not track such things. */
  leftOut: { cards: number; otherLanguages: number; otherGames: number };
  /** False when no product has a price: then the prices could not be loaded. */
  hasPrices: boolean;
  /** The currency of the costs as far as the file shows it, and how we know. */
  currency: { value: Currency; from: "named" | "prices" } | null;
};

export type ImportResult = { ok: true; data: ProcessedImport } | { ok: false; error: string };

const SUGGESTIONS_MAX = 3;

const plain = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

const isPokemon = ({ category }: CollectrRow) => /^(?:pokemon\b.*)?$/.test(plain(category));
/** "Pokemon Japan" is not sent to the matcher: a set can have the same name in both languages. */
const isEnglish = ({ category }: CollectrRow) => /^(?:pokemon(?: tcg| english)?)?$/.test(plain(category));

/** TCGplayer's drawer for everything without a set. It names no set, so it says nothing. */
const isNoSet = (set: string) => /^(?:miscellaneous cards products|other|none|n a)$/.test(plain(set));

/** Single cards are not worth a match: ten thousand of them would keep a phone busy for seconds. */
const NAMES_SEALED = /box|pack|bundle|collection|blister|\btin|\betb|\bupc|\bspc|case|display|kit\b/i;

function titleOf({ set, productName, variance }: CollectrRow): string {
  const version = /^(?:normal|sealed|unopened|none|n\/?a|-)?$/i.test(variance) ? "" : `(${variance})`;
  return [[isNoSet(set) ? "" : set, productName].filter(Boolean).join(" - "), version].filter(Boolean).join(" ");
}

/** The matcher speaks of a shop's "title". Here it is a name in a file. */
const inFile = (text: string) => text.replace(/\btitle\b/g, "name");

function unitDoubtOf({ careful, title: { warning, loose, counts } }: TitleMatch): string | null {
  if (!careful) return null;
  if (warning !== null) {
    // The other warning is about the language.
    if (!warning.includes("our price is for")) return null;
    const advice = warning.includes("more than one product")
      ? "Enter the cost of the one you choose."
      : warning.includes("part of a unit")
        ? "Enter the cost of a whole one."
        : "If you have several, enter how many and the cost of one.";
    return `T${inFile(warning).slice(1)}. ${advice}`;
  }
  // Behind the name of an era, a number is the set's.
  const odd = counts.find(({ afterEra }) => !afterEra) ?? loose[0];
  return odd
    ? `The name also says "${odd.text}", and our price is for one unit. If you have several, enter how many and the cost of one.`
    : null;
}

export function matchRows(
  rows: readonly CollectrRow[],
  products: readonly CatalogProduct[]
): Pick<ProcessedImport, "items" | "leftOut"> {
  const byId = new Map(products.map((product) => [product.id, product]));
  const matchTitle = createTitleMatcher(products.map((product) => ({ ...product, sku: null })));
  const known = new Map<string, TitleMatch>();
  const items: ImportItem[] = [];
  const leftOut = { cards: 0, otherLanguages: 0, otherGames: 0 };

  rows.forEach((row, id) => {
    if (!isPokemon(row)) {
      leftOut.otherGames += 1;
      return;
    }
    if (row.looksLikeCard && !NAMES_SEALED.test(row.productName)) {
      leftOut.cards += 1;
      return;
    }
    if (!isEnglish(row)) {
      leftOut.otherLanguages += 1;
      return;
    }
    const title = titleOf(row);
    const match = known.get(title) ?? matchTitle(title);
    known.set(title, match);
    if (row.looksLikeCard && match.kind === "none" && match.title.typeName === null) {
      leftOut.cards += 1;
      return;
    }
    const sure = match.kind === "sure" && !match.careful;
    const unitDoubt = unitDoubtOf(match);
    const suggestions = [match.product, ...match.candidates].flatMap((product) => {
      const found = product && byId.get(product.id);
      return found ? [found] : [];
    });
    items.push({
      ...row,
      id,
      product: sure ? suggestions[0] : null,
      match: sure ? "sure" : match.kind === "none" ? "other" : "doubtful",
      matchReason: sure ? "" : ((match.product && unitDoubt) ?? inFile(match.reason)),
      unitDoubt,
      suggestions: [...new Set(suggestions)].slice(0, SUGGESTIONS_MAX),
      key: crypto.randomUUID(),
    });
  });
  return { items, leftOut };
}

const PRICED_ROWS_MIN = 3;
const PRICE_AGE_MAX_DAYS = 45;
const PRICE_TOLERANCE = 0.12;

/**
 * Collectr does not say which currency it exports, but it writes its market
 * prices in the same one. Close to our US dollar prices they are US dollars,
 * close to our Canadian ones Canadian. Null when neither fits, or when the file
 * is too old or too short to tell.
 */
export function currencyFromPrices(
  file: Pick<CollectrFile, "pricesAsOf">,
  items: readonly Pick<ImportItem, "product" | "marketPrice">[],
  usdToCad: number | null,
  now: Date = new Date()
): Currency | null {
  const age = file.pricesAsOf === null ? 0 : (now.getTime() - Date.parse(file.pricesAsOf)) / 86_400_000;
  if (usdToCad === null || !(age <= PRICE_AGE_MAX_DAYS)) return null;
  const ratios = items
    .flatMap(({ product, marketPrice }) => (product?.usd_price && marketPrice ? [marketPrice / product.usd_price] : []))
    .sort((a, b) => a - b);
  if (ratios.length < PRICED_ROWS_MIN) return null;
  const median = ratios[Math.floor(ratios.length / 2)];
  const isNear = (rate: number) => Math.abs(median / rate - 1) <= PRICE_TOLERANCE;
  if (isNear(1) === isNear(usdToCad)) return null;
  return isNear(1) ? "USD" : "CAD";
}

/** Rejects when the product list cannot be loaded: then nothing is known about the rows. */
export async function processCollectrImport(text: string, usdToCad: number | null): Promise<ImportResult> {
  const read = readCollectrFile(text);
  if (!read.ok) return read;
  const products = await getAllProducts();
  if (products.length === 0) throw new Error("the product list is empty");
  const { items, leftOut } = matchRows(read.file.rows, products);
  if (items.length === 0) {
    return {
      ok: false,
      error:
        leftOut.otherLanguages > 0
          ? "This file has no sealed Pokémon products in English. Pokéfin does not track other languages, single cards or other games, so there is nothing to import."
          : "This file has no sealed Pokémon products. Pokéfin does not track single cards or other games, so there is nothing to import.",
    };
  }
  const { currency: named } = read.file;
  const guessed = named === null ? currencyFromPrices(read.file, items, usdToCad) : null;
  return {
    ok: true,
    data: {
      items,
      leftOut,
      hasPrices: products.some(({ usd_price }) => usd_price !== null),
      currency: named ? { value: named, from: "named" } : guessed && { value: guessed, from: "prices" },
    },
  };
}
