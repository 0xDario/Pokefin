"use client";

import { useCurrency } from "../context/CurrencyContext";
import { formatMoney } from "../lib/format";

interface PriceProps {
  /** The stored USD amount. null or undefined prints "--". */
  usd: number | null | undefined;
  /**
   * Adds the original amount for a visitor who sees CAD: "C$65.43 (US$47.54)".
   * For prices the visitor will meet again in USD, on TCGplayer or in a form.
   */
  showUsd?: boolean;
}

/**
 * A price in the visitor's currency. For server components; client components
 * can also call useCurrency().formatPrice. In its own element, and not for the
 * browser to translate: see TranslationGuard.tsx.
 */
export default function Price({ usd, showUsd = false }: PriceProps) {
  const { currency, formatPrice } = useCurrency();
  const original =
    showUsd && currency !== "USD" && usd !== null && usd !== undefined
      ? ` (${formatMoney(usd, "USD")})`
      : "";
  return <span translate="no">{`${formatPrice(usd)}${original}`}</span>;
}
