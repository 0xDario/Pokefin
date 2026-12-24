import { absoluteUrl, NO_INDEX, OG_LOCALE, PUBLIC_ORIGIN } from "../site";

const ORIGINAL = process.env.NEXT_PUBLIC_SITE_URL;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = ORIGINAL;
});

// NEXT_PUBLIC_SITE_URL is the apex, for auth emails. The apex redirects to
// www, so it must never reach a canonical link or the sitemap.
it.each([undefined, "https://pokefin.ca", "http://localhost:3000", "not a url"])(
  "names the host the site is served from, with NEXT_PUBLIC_SITE_URL %j",
  (value) => {
    if (value === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
    else process.env.NEXT_PUBLIC_SITE_URL = value;
    jest.isolateModules(() => {
      const site = jest.requireActual<typeof import("../site")>("../site");
      expect(site.PUBLIC_ORIGIN).toBe("https://www.pokefin.ca");
      expect(site.absoluteUrl("/product/42")).toBe("https://www.pokefin.ca/product/42");
    });
  }
);

it("writes the home page without a trailing slash, as Next does", () => {
  expect(absoluteUrl("/")).toBe(PUBLIC_ORIGIN);
  expect(PUBLIC_ORIGIN.endsWith("/")).toBe(false);
});

it("keeps private pages out of search results", () => {
  expect(NO_INDEX).toEqual({ index: false, follow: true });
});

it("is a Canadian site", () => {
  expect(OG_LOCALE).toBe("en_CA");
});
