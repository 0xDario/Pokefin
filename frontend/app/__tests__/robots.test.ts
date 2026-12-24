import robots from "../robots";

const ORIGINAL = process.env.VERCEL_ENV;
function setVercelEnv(value: string | undefined) {
  if (value === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = value;
}
afterEach(() => setVercelEnv(ORIGINAL));

it.each([undefined, "production"])("lets the public pages be crawled with VERCEL_ENV %j", (env) => {
  setVercelEnv(env);
  // /auth/* is not on the list: a blocked page is never fetched, so its
  // noindex tag would never be seen.
  expect(robots()).toEqual({
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/account", "/portfolio"] },
    sitemap: "https://www.pokefin.ca/sitemap.xml",
  });
});

it("keeps preview deployments out of search results", () => {
  setVercelEnv("preview");
  expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
});
