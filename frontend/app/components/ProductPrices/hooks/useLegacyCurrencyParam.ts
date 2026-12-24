"use client";

import { useEffect } from "react";
import { useCurrency } from "../../../context/CurrencyContext";
import { replaceOwnedSearchParams } from "../../../lib/locationSearch";
import { LEGACY_CURRENCY_KEY, legacyCurrencyParam } from "../utils/urlState";

/**
 * Old /prices links carry ?currency=USD. Such a link sets the site-wide
 * preference once and the key is then removed from the address bar, so a
 * later click on the switch is not undone by a reload.
 */
export function useLegacyCurrencyParam(locationSearch: string): void {
  const { setCurrency } = useCurrency();
  useEffect(() => {
    const legacy = legacyCurrencyParam(locationSearch);
    if (legacy === null) return;
    setCurrency(legacy);
    replaceOwnedSearchParams("", [LEGACY_CURRENCY_KEY]);
  }, [locationSearch, setCurrency]);
}
