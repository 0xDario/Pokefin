import type { Currency } from "../ProductPrices/types";

export interface PackEntry {
  id: string; // client-side unique key
  setId: number;
  quantity: number;
}

/** Names are looked up when they are shown: they can arrive after the recipe. */
export type NamedPack = PackEntry & { setName: string };

export interface BoxRecipe {
  id?: number;
  name: string;
  retailPrice: number;
  promoValue: number;
  packs: PackEntry[];
  /** The currency retailPrice and promoValue were typed in (review F059). */
  currency: Currency;
  /** Set by the database when the recipe is public; null otherwise. */
  shareCode?: string | null;
  isPublic?: boolean;
  createdAt?: string;
  /** Names the version: every change gets a new one. */
  updatedAt?: string;
}

export interface BoosterPackPrice {
  setId: number;
  setName: string;
  /**
   * Null when the freshness guard withheld this product's price. The entry is
   * still listed, so getPackPrice can tell "this set has no standard pack"
   * from "the standard pack exists but cannot be priced" — collapsing those
   * two makes it substitute a variant's price for the standard one.
   */
  usdPrice: number | null;
  variant: string | null;
}

export interface NavResult {
  totalPackValue: number;
  promoValue: number;
  nav: number;
  retailPrice: number;
  premiumDiscount: number; // positive = premium, negative = discount
  /** Rounded to one decimal, as shown. */
  premiumDiscountPercent: number;
  signal: "buy" | "hold" | "avoid";
  packBreakdown: {
    setName: string;
    quantity: number;
    perPackPrice: number;
    totalValue: number;
  }[];
}

export interface SetOption {
  id: number;
  name: string;
  code: string;
  releaseDate: string;
}
