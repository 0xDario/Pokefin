import {
  legacyCurrencyParam,
  PRICES_URL_DEFAULTS,
  parsePricesQuery,
  serializePricesState,
} from "../utils/urlState";

describe("parsePricesQuery", () => {
  it("returns the defaults for an empty query", () => {
    expect(parsePricesQuery("")).toEqual(PRICES_URL_DEFAULTS);
    expect(parsePricesQuery("?")).toEqual(PRICES_URL_DEFAULTS);
  });

  it("reads every owned key, with or without the leading '?'", () => {
    const expected = {
      gen: "Scarlet & Violet",
      type: "Booster Box",
      q: "151",
      sort: "price",
      dir: "asc",
      view: "flat",
      chart: "1Y",
    };
    const query =
      "gen=Scarlet+%26+Violet&type=Booster+Box&q=151&sort=price&dir=asc&view=flat&chart=1Y";
    expect(parsePricesQuery(`?${query}`)).toEqual(expected);
    expect(parsePricesQuery(query)).toEqual(expected);
  });

  it("accepts every sort the controls offer", () => {
    for (const sort of ["release_date", "price", "change", "volume"]) {
      expect(parsePricesQuery(`?sort=${sort}`).sort).toBe(sort);
    }
  });

  it("falls back to defaults for unknown enum values and empty strings", () => {
    expect(
      parsePricesQuery("?sort=bogus&dir=up&view=table&chart=5Y&q=&gen=")
    ).toEqual(PRICES_URL_DEFAULTS);
  });

  it("ignores keys it does not own", () => {
    expect(parsePricesQuery("?utm_source=newsletter")).toEqual(PRICES_URL_DEFAULTS);
  });
});

describe("serializePricesState", () => {
  it("omits defaults entirely", () => {
    expect(serializePricesState(PRICES_URL_DEFAULTS)).toBe("");
  });

  it("uses a fixed key order regardless of the input URL's order", () => {
    const a = parsePricesQuery("?q=x&gen=XY&view=flat");
    const b = parsePricesQuery("?view=flat&gen=XY&q=x");
    expect(serializePricesState(a)).toBe("gen=XY&q=x&view=flat");
    expect(serializePricesState(b)).toBe(serializePricesState(a));
  });

  it("round-trips through parse", () => {
    const state = { ...PRICES_URL_DEFAULTS, gen: "Sun & Moon", q: "elite trainer", view: "type_grouped" as const };
    expect(parsePricesQuery(serializePricesState(state))).toEqual(state);
  });
});

describe("legacyCurrencyParam", () => {
  it("reads the currency of an old link, and nothing else", () => {
    expect(legacyCurrencyParam("?q=x&currency=USD")).toBe("USD");
    expect(legacyCurrencyParam("?currency=CAD")).toBe("CAD");
    expect(legacyCurrencyParam("?currency=EUR")).toBeNull();
    expect(legacyCurrencyParam("?q=x")).toBeNull();
  });
});
