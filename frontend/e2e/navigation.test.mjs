// What search engines, share cards and browser tabs are told about each page,
// and what a visitor sees on the way: wrong addresses, searches without
// results, and products that take a moment.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

// The address the live site is served from, whatever NEXT_PUBLIC_SITE_URL is.
const PUBLIC_ORIGIN = "https://www.pokefin.ca";
const IMAGE = "https://images.supabase.co/storage/v1/object/public/products/1.png";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET image_url = '${IMAGE}', url = 'https://www.tcgplayer.com/product/1' WHERE id = 1;
INSERT INTO public.product_listings_history (product_id, snapshot_date, active_listings, total_quantity_available, lowest_listing_price)
  VALUES (1, (now() AT TIME ZONE 'utc')::date, 1200, 3000, 1512.5),
         (2, (now() AT TIME ZONE 'utc')::date - 10, 5, 9, 150);`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

/** The page's <head>, as a crawler without JavaScript reads it. */
async function headOf(path) {
  const res = await fetch(`${BASE_URL}${path}`);
  const html = await res.text();
  const all = (pattern) => [...html.matchAll(pattern)].map((m) => m[1]);
  return {
    status: res.status,
    html,
    title: all(/<title>([^<]*)<\/title>/g),
    canonical: all(/<link rel="canonical" href="([^"]*)"/g),
    url: all(/<meta property="og:url" content="([^"]*)"/g),
    image: all(/<meta property="og:image" content="([^"]*)"/g),
    description: all(/<meta name="description" content="([^"]*)"/g),
    noindex: /<meta name="robots" content="noindex/.test(html),
  };
}

test("every page has its own title, address and preview, on the host the site is served from", async () => {
  const pages = {
    "/": "Pokéfin: Pokémon Sealed Product Price Tracker",
    "/prices": "Sealed Product Prices · Pokéfin",
    "/market": "Market View · Pokéfin",
    "/analytics": "Set Analytics · Pokéfin",
    "/compare": "Seller Tools · Pokéfin",
    "/box-calculator": "Box Calculator · Pokéfin",
    "/privacy": "Privacy Policy · Pokéfin",
    "/product/1": "Destined Rivals Booster Box · Pokéfin",
    "/product/3": "Destined Rivals Premium Collection (Kangaskhan) · Pokéfin",
    "/auth/login": "Sign in · Pokéfin",
    "/auth/signup": "Create an account · Pokéfin",
    "/auth/forgot-password": "Forgot password · Pokéfin",
    "/auth/reset-password": "Reset password · Pokéfin",
  };
  const descriptions = new Set();
  for (const [path, title] of Object.entries(pages)) {
    const head = await headOf(path);
    const address = path === "/" ? PUBLIC_ORIGIN : `${PUBLIC_ORIGIN}${path}`;
    assert.deepEqual(head.title, [title], path);
    // A shared recipe is named by the query (?recipe=), which the static page
    // does not know. So it names no address, and the one that was opened counts.
    const named = path === "/box-calculator" ? [] : [address];
    assert.deepEqual(head.canonical, named, path);
    assert.deepEqual(head.url, named, path);
    if (path === "/product/1") assert.deepEqual(head.image, [IMAGE]);
    else if (path === "/product/3") assert.deepEqual(head.image, [], "it has no picture");
    else assert.ok(head.image.length === 1 && head.image[0].startsWith(`${PUBLIC_ORIGIN}/opengraph-image`), path);
    assert.equal(head.noindex, path.startsWith("/auth/"), path);
    assert.equal(head.description.length, 1, path);
    descriptions.add(head.description[0]);
  }
  assert.equal(descriptions.size, Object.keys(pages).length, "no two pages share a description");
  // Filters are not pages of their own.
  assert.deepEqual((await headOf("/prices?q=booster&view=flat")).canonical, [`${PUBLIC_ORIGIN}/prices`]);
});

test("the sitemap lists the public pages and every product, and each one opens", async () => {
  const sitemap = await (await fetch(`${BASE_URL}/sitemap.xml`)).text();
  const urls = [...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(urls.map((url) => new URL(url).pathname), [
    "/", "/prices", "/market", "/analytics", "/box-calculator", "/compare", "/privacy",
    ...[1, 2, 3, 4].map((id) => `/product/${id}`),
  ]);
  for (const url of urls) {
    assert.equal(new URL(url).origin, PUBLIC_ORIGIN);
    const res = await fetch(`${BASE_URL}${new URL(url).pathname}`, { redirect: "manual" });
    assert.equal(res.status, 200, url);
  }
  const robots = await (await fetch(`${BASE_URL}/robots.txt`)).text();
  assert.match(robots, new RegExp(`Sitemap: ${PUBLIC_ORIGIN}/sitemap.xml`));
  for (const path of ["/api/", "/account", "/portfolio"]) assert.ok(robots.includes(`Disallow: ${path}`), path);
  assert.ok(!robots.includes("/auth"));

  const moved = await fetch(`${BASE_URL}/stats`, { redirect: "manual" });
  assert.equal(moved.status, 308);
  assert.equal(moved.headers.get("location"), "/analytics");
  const share = await fetch(`${BASE_URL}/opengraph-image`);
  assert.equal(share.headers.get("content-type"), "image/png");
});

test("a product tells search engines what TCGplayer sellers ask, and shows visitors the same", async () => {
  const page = await app.newPage();
  await page.goto("/product/1");
  const data = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  assert.equal(data["@type"], "Product");
  assert.equal(data.url, `${PUBLIC_ORIGIN}/product/1`);
  assert.deepEqual(data.offers, {
    "@type": "AggregateOffer",
    lowPrice: "1512.50",
    priceCurrency: "USD",
    offerCount: 1200,
    url: "https://www.tcgplayer.com/product/1",
  });
  await visible(page.getByText("Cheapest TCGplayer listing once shipping is counted: C$2,087.25 (US$1,512.50) plus any shipping, across 1,200 listings."));

  // The listings of product 2 are 10 days old: neither may show them.
  await page.goto("/product/2");
  assert.equal(JSON.parse(await page.locator('script[type="application/ld+json"]').textContent()).offers, undefined);
  assert.equal(await page.getByText("Cheapest TCGplayer listing").count(), 0);
});

test("a wrong address gets a page that says so and offers a search", async () => {
  const page = await app.newPage({ colorScheme: "dark" });
  // The last three are product 1 under a second address.
  for (const path of ["/product/999999", "/product/abc", "/product/01", "/product/0x1", "/product/1.0"]) {
    const head = await headOf(path);
    assert.equal(head.status, 404, path);
    assert.deepEqual(head.title, ["Product not found · Pokéfin"], path);
    assert.deepEqual(head.canonical, [], path);
    assert.ok(head.noindex, path);
    await page.goto(path);
    await visible(page.getByRole("heading", { name: "We don't track that product" }));
    await visible(page.getByRole("banner").getByRole("link", { name: "Prices" }));
  }
  const res = await page.goto("/no-such-page");
  assert.equal(res.status(), 404);
  assert.equal(await page.title(), "Page not found · Pokéfin");
  assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
  await visible(page.getByRole("heading", { name: "We couldn't find that page" }));
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(248, 250, 252)");
  await page.getByRole("searchbox").fill("kangaskhan");
  await page.getByRole("button", { name: "Search" }).click();
  await page.waitForURL("**/prices?q=kangaskhan");
  await visible(page.getByText("Found 1 product", { exact: true }));
});

test("a search without results offers a way back to every product", async () => {
  const page = await app.newPage();
  await page.goto("/prices?gen=Scarlet+%26+Violet&q=zzzz&chart=1Y");
  await visible(page.getByText("No products match “zzzz”"));
  await page.getByRole("button", { name: "Clear filters" }).click();
  await visible(page.getByText("Found 4 products", { exact: true }));
  assert.equal(await page.getByPlaceholder(/^Search by name/).inputValue(), "");
  await page.waitForURL("**/prices?chart=1Y");

  await page.goto("/market");
  await page.getByPlaceholder(/^Search by name/).fill("zzzz");
  await visible(page.getByText("No products match “zzzz”"));
  assert.equal(await page.getByRole("table").count(), 0);
  await page.getByRole("button", { name: "Clear filters" }).click();
  await visible(page.getByRole("table"));
});

/** Makes product pages take `ms` to arrive. */
const slowProducts = (page, ms) =>
  page.route(/\/product\/\d+\?.*_rsc=/, async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    await route.continue().catch(() => {});
  });

test("a product that takes a moment shows its outline from the click until it is there", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  await slowProducts(page, 1500);
  await page.goto("/prices", { waitUntil: "networkidle" });
  const outline = page.locator("[data-product-loading]");
  await page.locator('a[href="/product/2"]').first().click();
  await outline.waitFor({ state: "visible", timeout: 1000 });
  assert.equal(new URL(page.url()).pathname, "/prices");
  // Tapping the outline must not start over, and the site header stays usable.
  await outline.click({ position: { x: 600, y: 500 } });
  await visible(page.getByRole("banner").getByRole("link", { name: "Market View" }));

  await page.waitForURL("**/product/2");
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  assert.equal(await outline.count(), 0);
  assert.equal(await page.title(), "Destined Rivals Elite Trainer Box · Pokéfin");
});

for (const [device, viewport] of Object.entries({ desktop: { width: 1280, height: 700 }, phone: { width: 390, height: 844 } })) {
  test(`the list keeps its place behind a product that is loading (${device})`, async () => {
    const page = await app.newPage({ viewport });
    await slowProducts(page, 1500);
    await page.goto("/prices", { waitUntil: "networkidle" });
    const link = page.locator('a[href="/product/3"]').first();
    await link.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 150));
    const toTop = page.getByRole("button", { name: "Scroll to top" });
    await visible(toTop);
    await page.waitForTimeout(400); // it slides in
    const button = await toTop.boundingBox();
    const scrollY = () => page.evaluate(() => window.scrollY);
    const before = await scrollY();
    assert.ok(before > 300, `scrolled to ${before}`);

    await link.click();
    await visible(page.locator("[data-product-loading]"));
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
    await page.mouse.wheel(0, -250);
    await page.waitForTimeout(500);
    assert.ok(await page.locator("[data-product-loading]").isVisible(), "still loading");
    assert.equal(await scrollY(), before);

    await page.waitForURL("**/product/3");
    await visible(page.getByRole("heading", { name: "Return Metrics" }));
    assert.equal(await scrollY(), 0, "the product opens at its top");
    await page.mouse.wheel(0, 200);
    await page.waitForFunction(() => window.scrollY > 0);
    await page.goBack();
    await page.waitForURL("**/prices");
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 2, before);
  });
}

test("a visitor who changes their mind while a product loads is not kept waiting for it", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  await slowProducts(page, 1500);
  await page.goto("/privacy");
  await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("**/prices");
  await page.locator('a[href="/product/2"]').first().click();
  await visible(page.locator("[data-product-loading]"));
  await page.getByRole("banner").getByRole("link", { name: "Market View" }).click();
  await page.waitForURL("**/market");
  await visible(page.getByRole("table"));
  await page.waitForTimeout(1800);
  assert.equal(new URL(page.url()).pathname, "/market");
  assert.equal(await page.locator("[data-product-loading]").count(), 0);

  // The same with Back.
  await page.goBack();
  await page.waitForURL("**/prices");
  await page.locator('a[href="/product/3"]').first().click();
  await visible(page.locator("[data-product-loading]"));
  await page.goBack();
  await page.waitForURL("**/privacy");
  await visible(page.getByRole("heading", { name: "Privacy Policy" }));
  assert.equal(await page.locator("[data-product-loading]").count(), 0);
});

test("the product itself is in the page's HTML, not an outline waiting for JavaScript", async () => {
  const page = await app.newPage({ javaScriptEnabled: false });
  await page.goto("/product/1");
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  assert.equal(await page.getByText("Loading product").count(), 0);
});

test("the login page says when an email link did not work", async () => {
  const page = await app.newPage();
  await page.goto("/auth/callback?error=access_denied&error_code=otp_expired");
  await page.waitForURL("**/auth/login?error=auth_link");
  await visible(page.getByText("That link is invalid, has expired or was already used."));
});
