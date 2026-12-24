// /prices and its address bar: the catalog is in the first HTML, filters
// follow the URL in both directions, and typing never downloads the page
// again. The App Router's own history writes only exist in a real browser.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
INSERT INTO public.generations (name) VALUES ('Sword & Shield');
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (2, 'EVS', 'Evolving Skies', '2021-08-27', 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url)
  VALUES (2, 1, 2000, 'https://example.com/5'), (2, 2, 900, 'https://example.com/6');
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, p.usd_price, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
  FROM public.products p, generate_series(0, 40) d WHERE p.id > 4;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

/**
 * Opens a page that records errors and every App Router navigation to /prices.
 * Prefetches do not count: the header's own link to /prices refreshes its copy.
 */
async function open(url) {
  const page = await app.newPage();
  const problems = [];
  const pageDownloads = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("request", (r) => {
    const { pathname, searchParams } = new URL(r.url());
    const prefetch = r.headers()["next-router-prefetch"];
    if (pathname === "/prices" && searchParams.has("_rsc") && !prefetch) pageDownloads.push(r.url());
  });
  await page.goto(url, { waitUntil: "networkidle" });
  return {
    page,
    pageDownloads,
    hydrationErrors: () => problems.filter((e) => /hydrat|#4(18|23|25)\b/i.test(e)),
    search: page.getByPlaceholder(/^Search by name/),
    generation: page.getByRole("combobox").first(),
    prices: page.getByRole("banner").getByRole("link", { name: "Prices" }),
    found: (n) => visible(page.getByText(`Found ${n} products`, { exact: true })),
  };
}

/** The address bar settles on `path` and is still there after the 250 ms write delay. */
async function urlStays(page, path) {
  await page.waitForURL(`${BASE_URL}${path}`);
  await page.waitForTimeout(500);
  assert.equal(page.url(), `${BASE_URL}${path}`);
}

test("the catalog is in the HTML, before any JavaScript", async () => {
  const html = await (await fetch(`${BASE_URL}/prices`)).text();
  const markup = html.replace(/<script\b[\s\S]*?<\/script>/g, "");
  const text = markup.replace(/<!--[\s\S]*?-->/g, "");
  assert.ok(text.includes("Found 6 products"), "the product count");
  assert.ok(text.includes('<option value="Sword &amp; Shield"'), "the generation filter");
  for (const id of [1, 2, 3, 4, 5, 6]) assert.ok(markup.includes(`href="/product/${id}"`), `product ${id}`);
  assert.ok(!markup.includes("Loading…"));
});

test("typing filters and updates the URL without downloading the page again", async () => {
  const { page, pageDownloads, search, found } = await open("/prices");
  pageDownloads.length = 0;
  await page.evaluate(() => {
    // Ten minutes later. Until then the App Router could answer a navigation
    // from the copy it prefetched on load, which would hide a download.
    const now = Date.now;
    Date.now = () => now() + 10 * 60_000;
    window.__writes = [];
    const write = window.history.replaceState;
    window.history.replaceState = function (state, title, url) {
      // The App Router writes the same URL again after ours; count changes.
      if (window.__writes.at(-1) !== String(url)) window.__writes.push(String(url));
      return write.call(this, state, title, url);
    };
  });
  // Well under the 250 ms quiet period, so all letters share one URL write.
  await search.pressSequentially("evolving", { delay: 100 });
  await found(2);
  await urlStays(page, "/prices?q=evolving");
  assert.equal(await search.inputValue(), "evolving");
  assert.deepEqual(pageDownloads, []);
  assert.deepEqual(await page.evaluate(() => window.__writes), ["/prices?q=evolving"]);
});

test("the header link clears the filters, and Back and Forward follow the URL", async () => {
  const { page, generation, prices, found } = await open("/prices");
  await generation.selectOption("Sword & Shield");
  await found(2);
  await urlStays(page, "/prices?gen=Sword+%26+Shield");

  await prices.click();
  await found(6);
  await urlStays(page, "/prices");
  assert.equal(await generation.inputValue(), "all");

  await page.goBack();
  await found(2);
  await urlStays(page, "/prices?gen=Sword+%26+Shield");
  assert.equal(await generation.inputValue(), "Sword & Shield");

  await page.goForward();
  await found(6);
  await urlStays(page, "/prices");
});

test("Back from a product returns to the filtered catalog", async () => {
  const { page, search, found } = await open("/prices");
  await search.fill("evolving");
  await urlStays(page, "/prices?q=evolving");
  await page.locator('a[href="/product/5"]').first().click();
  await page.waitForURL("**/product/5");
  await page.goBack();
  await found(2);
  await urlStays(page, "/prices?q=evolving");
  assert.equal(await search.inputValue(), "evolving");

  await page.getByRole("banner").getByRole("link", { name: "Market" }).click();
  await page.waitForURL("**/market");
  await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
  await found(6);
  await urlStays(page, "/prices");
});

test("a shared link applies its filters and keeps its own tracking keys", async () => {
  const shared = "/prices?utm_source=news&sort=volume&dir=asc&gen=Sword+%26+Shield";
  const { page, search, found, hydrationErrors } = await open(shared);
  await found(2);
  await urlStays(page, shared);
  await visible(page.getByRole("button", { name: /^Volume/, pressed: true }));
  await search.fill("box");
  await urlStays(page, "/prices?utm_source=news&gen=Sword+%26+Shield&q=box&sort=volume&dir=asc");
  assert.deepEqual(hydrationErrors(), []);
});

test("the home page search opens the filtered catalog", async () => {
  const { page, found, search, hydrationErrors } = await open("/");
  const hero = page.locator('form[action="/prices"] input[name="q"]');
  await hero.fill("evolving");
  await hero.press("Enter");
  await found(2);
  await urlStays(page, "/prices?q=evolving");
  assert.equal(await search.inputValue(), "evolving");
  assert.deepEqual(hydrationErrors(), []);
});

/** Holds every script file until release() is called, so the page is only its HTML. */
async function holdScripts(page) {
  let release;
  const held = new Promise((r) => (release = r));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test("a product opens when it is clicked right after a sort, and Back keeps the sort", async () => {
  const { page, found } = await open("/prices");
  // Slower than the 250 ms URL write, as on a phone: the click must survive it.
  await page.route("**/product/5?*", async (route) => {
    await new Promise((r) => setTimeout(r, 1000));
    await route.continue();
  });
  await page.evaluate(() => {
    [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith("Price")).click();
    setTimeout(() => document.querySelector('a[href="/product/5"]').click(), 50);
  });
  await page.waitForURL("**/product/5");
  await page.goBack();
  await found(6);
  await urlStays(page, "/prices?sort=price");
  await visible(page.getByRole("button", { name: /^Price/, pressed: true }));
});

test("the header link clears a filter that has not reached the URL yet, and Back restores it", async () => {
  const { page, generation, found } = await open("/prices");
  await generation.selectOption("Sword & Shield");
  await page.evaluate(() => document.querySelector('header a[href="/prices"]').click());
  await found(6);
  await urlStays(page, "/prices");
  assert.equal(await generation.inputValue(), "all");
  await page.goBack();
  await found(2);
  await urlStays(page, "/prices?gen=Sword+%26+Shield");
});

test("a filter picked the moment the page becomes usable reaches the URL", async () => {
  const page = await app.newPage();
  await page.addInitScript(() => {
    const pick = () => {
      const select = document.querySelector("select");
      if (!select || !Object.keys(select).some((k) => k.startsWith("__reactProps"))) return void setTimeout(pick);
      select.value = "Sword & Shield";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    pick();
  });
  await page.goto("/prices");
  await visible(page.getByText("Found 2 products", { exact: true }));
  await urlStays(page, "/prices?gen=Sword+%26+Shield");
});

test("what a visitor enters before the JavaScript has loaded is kept", async () => {
  const page = await app.newPage();
  const release = await holdScripts(page);
  await page.goto("/prices?q=nothing&currency=USD", { waitUntil: "commit" });
  const search = page.getByPlaceholder(/^Search by name/);
  await search.pressSequentially("evolving");
  await page.getByRole("combobox").first().selectOption("Sword & Shield");
  await page.locator("main button", { hasText: "Price" }).click();
  await page.locator("main button", { hasText: "Flat" }).click();
  release();
  await visible(page.getByText("Found 2 products", { exact: true }));
  await urlStays(page, "/prices?gen=Sword+%26+Shield&q=evolving&sort=price&view=flat&currency=USD");
  assert.equal(await search.inputValue(), "evolving");
  await visible(page.getByRole("button", { name: "Flat", pressed: true }));
  await visible(page.getByRole("button", { name: "Price ↓", pressed: true }));
});

test("a filtered link never shows the unfiltered catalog", async () => {
  const page = await app.newPage();
  const history = [];
  page.on("request", (r) => r.url().includes("/rest/v1/product_price_history") && history.push(decodeURIComponent(r.url())));
  const release = await holdScripts(page);
  await page.goto("/prices?q=evolving", { waitUntil: "commit" });
  await visible(page.getByPlaceholder(/^Search by name/));
  await page.locator('a[href="/product/1"]').first().waitFor({ state: "hidden" });
  await page.getByText("Found 6 products").waitFor({ state: "hidden" });
  release();
  await visible(page.getByText("Found 2 products", { exact: true }));
  await page.waitForLoadState("networkidle");
  assert.ok(history.length > 0);
  for (const url of history) assert.match(url, /product_id=(eq\.[56]&|in\.\([56](,[56])?\))/);
});
