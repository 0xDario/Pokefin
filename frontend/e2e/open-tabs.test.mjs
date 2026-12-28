// Tabs that stay open for hours and days: they take the newest prices and the
// newest rate together, and what the visitor did in them stays.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { BASE_URL, PASSWORD, startApp, visible } from "./app.mjs";
import { installTranslator, lostTexts, translate } from "./translate.mjs";

const SECRET = "e2e-revalidate-secret-e2e-revalidate-secret";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET sku = 'SKU-' || id;
-- Enough products to scroll through.
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant)
  SELECT 1, 2, 100 + n, 'https://example.com/more-' || n, 'Variant ' || n FROM generate_series(1, 100) n;
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, p.usd_price, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
  FROM public.products p, generate_series(0, 40) d WHERE p.id > 4;
CREATE TABLE public.e2e_first_prices AS SELECT id, usd_price FROM public.products;
`;
const HOUR = 3_600_000;
/** Every page whose prices a test looks at. */
const PAGES = ["/", "/prices", "/market", "/analytics", "/compare", "/box-calculator", "/product/1"];

let app;
before(async () => {
  app = await startApp({ seed: SEED, env: { REVALIDATE_SECRET: SECRET } });
}, { timeout: 180_000 });
after(() => app?.stop());

/** What the scraper does: every price becomes `factor` times the first one, with a new rate, and then the hook. */
async function scrape(factor, rate) {
  // A page that is in the making when the hook comes keeps the old prices for ten
  // more seconds (caching.test.mjs). So let those finish. Who asks after this gets
  // the stored page.
  for (const path of PAGES) await (await fetch(`${BASE_URL}${path}`)).text();
  app.stack.sql(`UPDATE public.products p SET usd_price = f.usd_price * ${factor} FROM public.e2e_first_prices f WHERE f.id = p.id;
    UPDATE public.product_price_history h SET usd_price = p.usd_price FROM public.products p
      WHERE p.id = h.product_id AND h.recorded_at::date = (now() AT TIME ZONE 'utc')::date;
    UPDATE public.exchange_rates SET usd_to_cad = ${rate};`);
  const res = await fetch(`${BASE_URL}/api/revalidate`, { method: "POST", headers: { "x-revalidate-secret": SECRET } });
  assert.equal(res.status, 200);
}
beforeEach(() => scrape(1, 1.38));

async function open(path, { translated = false, ahead = 0, ...options } = {}) {
  const page = await app.newPage(options);
  if (translated) await installTranslator(page);
  await page.clock.install({ time: Date.now() + ahead });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  // The figures count as loaded when the page's scripts start. On a slow machine that is later.
  await page.waitForFunction(() => Object.keys(document.querySelector("header a") ?? {}).some((key) => key.startsWith("__reactProps")));
  // Gone when the document was loaded again.
  await page.evaluate(() => (window.sameDocument = true));
  page.asked = [];
  page.on("request", (request) => {
    const headers = request.headers();
    const { pathname } = new URL(request.url());
    const isAhead = headers["next-router-prefetch"] || headers["next-router-segment-prefetch"];
    if (pathname === "/build-id" || (headers.rsc && !isAhead) || pathname.startsWith("/rest/v1/rpc")) page.asked.push(pathname);
  });
  return page;
}
const comeBack = (page) => page.evaluate(() => void window.dispatchEvent(new Event("focus")));
const answerAs = (page, release, when) =>
  page.context().route("**/build-id", async (route) => {
    await when;
    await route.fulfill({ contentType: "text/plain", body: release });
  });
/** The page's data takes longer, so that the visitor is quicker. */
const slowData = (page, ms) =>
  page.route(({ search }) => search.includes("_rsc="), async (route) => {
    const headers = route.request().headers();
    if (!headers["next-router-prefetch"] && !headers["next-router-segment-prefetch"]) await new Promise((resolve) => setTimeout(resolve, ms));
    await route.continue().catch(() => {});
  });
const inHeader = (page, name) => page.getByRole("banner").getByRole("link", { name, exact: true });
const isSameDocument = (page) => page.evaluate(() => window.sameDocument === true);
const chartEnd = async (page) =>
  /to (\S+) on/.exec(await page.locator("p.sr-only", { hasText: /^From / }).first().textContent())?.[1];
const upload = async (page) => {
  await page.locator('input[type="file"]').setInputFiles({
    name: "shop.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Handle,Title,Variant SKU,Variant Price\nbox,My box,SKU-1,800\n"),
  });
  await visible(page.getByRole("row").filter({ hasText: "SKU-1" }).getByText("C$745.20").first());
};

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`the catalogue is up to date when the visitor comes back, and nothing else moves (${viewport.width} px)`, async () => {
    const page = await open("/prices", { viewport });
    if (viewport.width < 768) await page.getByRole("button", { name: "Filters" }).click();
    await page.getByLabel("Search products").fill("variant");
    await page.waitForURL(/q=variant/);
    const card = page.locator("[data-height-key]").filter({ hasText: "Variant 20" });
    await card.scrollIntoViewIfNeeded();
    await card.getByRole("button", { name: "Show full chart" }).click();
    await visible(card.getByText("C$165.60").first());
    await page.waitForFunction(() => [...document.querySelectorAll("p.sr-only")].some((p) => /^From /.test(p.textContent)));
    await page.waitForTimeout(500);
    const place = async () => [Math.round((await card.boundingBox()).y), await page.evaluate(() => Math.round(window.scrollY))];
    const before = await place();
    assert.ok(before[1] > 500, `scrolled ${before[1]}`);
    await page.evaluate(() => {
      window.shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.shift += entry.value;
      }).observe({ type: "layout-shift" });
      window.places = new Set();
      const look = () => {
        window.places.add(Math.round(window.scrollY));
        requestAnimationFrame(look);
      };
      look();
    });

    await scrape(2, 1.5);
    await page.clock.fastForward(HOUR - 60_000);
    await comeBack(page);
    await page.waitForTimeout(500);
    assert.deepEqual(page.asked, [], "within the hour");

    await page.clock.fastForward(60_000);
    await comeBack(page);
    // 120 US dollars at 1.38 were 165.60. Never the old price at the new rate, or the other way round.
    await visible(card.getByText("C$360.00").first());
    await page.waitForFunction(() => [...document.querySelectorAll("p.sr-only")].some((p) => /to C\$360\.00 on/.test(p.textContent)));
    await page.waitForTimeout(500);
    assert.deepEqual(await place(), before);
    assert.deepEqual(await page.evaluate(() => [...window.places]), [before[1]]);
    assert.ok((await page.evaluate(() => window.shift)) < 0.02);
    assert.equal(await page.getByLabel("Search products").inputValue(), "variant");
    assert.match(page.url(), /\?q=variant$/);
    assert.equal(await isSameDocument(page), true);

    for (let i = 0; i < 5; i += 1) {
      await page.clock.fastForward(10 * 60_000);
      await comeBack(page);
    }
    await page.waitForTimeout(300);
    assert.deepEqual(page.asked, ["/build-id", "/prices"], "once an hour, whatever the visitor does");
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`a page opens at its top when its link is pressed during the renewal (${viewport.width} px)`, async () => {
    const presses = [
      ["/prices", (page) => page.locator("[data-height-key]").filter({ hasText: "Variant 20" }).locator('a[href^="/product/"]').first(), /\/product\/\d+$/],
      ["/market", (page) => page.locator('main a[href^="/product/"]').last(), /\/product\/\d+$/],
      // The same page, without the filter.
      ["/prices?q=variant", (page) => page.getByRole("contentinfo").getByRole("link", { name: "Prices", exact: true }), /\/prices$/],
    ];
    for (const [path, find, target] of presses) {
      const page = await open(path, { viewport });
      await slowData(page, 400);
      const link = find(page);
      await link.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      assert.ok((await page.evaluate(() => window.scrollY)) > 300, path);
      await scrape(2, 1.5);
      await page.clock.fastForward(2 * HOUR);
      const asked = page.waitForRequest((request) => request.headers().rsc && new URL(request.url()).pathname === path.split("?")[0]);
      await comeBack(page);
      await asked;
      await link.click();
      await page.waitForURL(target);
      await page.waitForTimeout(1500);
      assert.equal(await page.evaluate(() => window.scrollY), 0, path);
      assert.equal(await isSameDocument(page), true);
      await page.context().close();
    }
  });
}

test("a press during the renewal takes nothing away", async () => {
  // Next asks twice when somebody else's filters were the first to be asked for since the scrape.
  for (const [path, width, firstAskedAs, name, target, place] of [
    ["/prices", 390, "/prices?q=etb", "Flat", "/prices?view=flat", 600],
    ["/market", 1440, "/market?q=variant", "Show all columns", "/market?cols=all", 600],
    ["/box-calculator?recipe=abcdefghijkl", 390, "/box-calculator?q=1", "New", "/box-calculator", 0],
  ]) {
    const { pathname } = new URL(path, BASE_URL);
    await scrape(1, 1.38);
    await (await fetch(`${BASE_URL}${pathname}`)).text();
    const page = await open(path, { viewport: { width, height: 844 } });
    await slowData(page, 400);
    await page.evaluate((y) => window.scrollTo(0, y), place);
    const rate = page.getByRole("main").getByText(/1 USD = 1\.\d+/).first();
    assert.match(await rate.textContent(), /1\.38/, path);
    await scrape(2, 1.5);
    await (await fetch(`${BASE_URL}${firstAskedAs}`)).text();
    const button = await page.getByRole("main").getByRole("button", { name, exact: true }).elementHandle();
    const asked = page.waitForRequest((request) => request.headers().rsc && new URL(request.url()).pathname === pathname);
    await page.clock.fastForward(2 * HOUR);
    await comeBack(page);
    await asked;
    // click() would scroll to it.
    await button.evaluate((element) => element.click());
    await page.waitForURL(`${BASE_URL}${target}`);
    await page.waitForTimeout(1500);
    assert.equal(await isSameDocument(page), true, path);
    assert.match(await rate.textContent(), /1\.50/, path);
    assert.equal(await page.evaluate(() => window.scrollY), place, path);
    assert.equal(page.url(), `${BASE_URL}${target}`);
    await page.context().close();
  }
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`Set Analytics keeps the visitor's place when it loads anew (${viewport.width} px)`, async (t) => {
    app.stack.sql(`INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
        SELECT 1, 'X' || n, 'More ' || n, '2024-01-01', 'Main Series' FROM generate_series(1, 30) n;
      INSERT INTO public.products (set_id, product_type_id, usd_price, url) SELECT id, 1, 90, 'https://example.com/set-' || id FROM public.sets WHERE name LIKE 'More %';`);
    t.after(() => app.stack.sql(`DELETE FROM public.products WHERE url LIKE 'https://example.com/set-%'; DELETE FROM public.sets WHERE name LIKE 'More %';`));
    await scrape(1, 1.38);
    const page = await open("/analytics", { viewport });
    // Far enough for the header of the table to be pinned.
    await page.evaluate(() => window.scrollTo(0, 900));
    await page.waitForFunction(() => document.querySelector("thead[data-stuck]"));
    await page.waitForTimeout(300);
    await answerAs(page, "a-newer-release");
    // The page looks by itself: a return on top of it could meet the reload.
    await page.clock.fastForward(2 * HOUR);
    await page.waitForFunction(() => window.sameDocument !== true && document.readyState === "complete");
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => window.scrollY), 900);
  });
}

for (const release of ["the same", "a newer"]) {
  test(`Back never brings up the old price, with ${release} release live`, async () => {
    const page = await open("/product/1");
    const price = (text) => visible(page.locator("main").getByText(text).first());
    await price("C$745.20");
    await inHeader(page, "Prices").click();
    await page.waitForURL("**/prices");
    await price("C$745.20");
    await scrape(2, 1.5);
    if (release === "a newer") await answerAs(page, "a-newer-release");
    await page.clock.fastForward(2 * HOUR);
    await comeBack(page);
    await price("C$1,620.00");
    assert.equal(await isSameDocument(page), true);
    await page.goBack();
    await page.waitForURL("**/product/1");
    await price("C$1,620.00");
    assert.equal(await page.locator("main").getByText(/C\$(745\.20|810\.00)/).count(), 0);
  });
}

// The list is asked for again then, and the browser puts it where it was while the
// shorter page is still on screen (Next drops every page it had: refresh-reducer.js).
for (const [when, viewport] of [["after", { width: 390, height: 844 }], ["during", { width: 390, height: 844 }], ["during", { width: 1440, height: 900 }]]) {
  test(`Back and Forward ${when} the renewal open the list at the same card (${viewport.width} px)`, async () => {
    for (const [first, way] of [["/prices", "goBack"], ["/privacy", "goForward"]]) {
      const page = await open(first, { viewport });
      if (first !== "/prices") {
        const footer = page.getByRole("contentinfo");
        await footer.getByRole("link", { name: "Dashboard", exact: true }).click();
        await page.waitForURL((url) => url.pathname === "/");
        await footer.getByRole("link", { name: "Prices", exact: true }).click();
        await page.waitForURL("**/prices");
      }
      const card = page.locator("[data-height-key]").filter({ hasText: "Variant 90" });
      // Clear of the header, or the click below would scroll.
      await card.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500);
      const place = async () => [Math.round((await card.boundingBox()).y), await page.evaluate(() => Math.round(window.scrollY))];
      const before = await place();
      if (way === "goBack") {
        await card.locator('a[href^="/product/"]').first().click();
        await page.waitForURL("**/product/*");
      } else {
        await page.goBack();
        await page.waitForURL((url) => url.pathname === "/");
      }
      await page.waitForTimeout(500);
      const bottom = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      assert.ok(before[1] > bottom + 300, `${before[1]} is further down than the other page goes, ${bottom}`);

      await scrape(2, 1.5);
      await slowData(page, 400);
      const asked = page.waitForRequest((request) => request.headers().rsc && !request.headers()["next-router-segment-prefetch"]);
      await page.clock.fastForward(2 * HOUR);
      await comeBack(page);
      await asked;
      if (when === "after") {
        await visible(page.locator("main").getByText(way === "goBack" ? "C$570.00" : "C$1,620.00").first());
        await page.waitForTimeout(300);
      }
      await page[way]();
      await visible(page.getByRole("heading", { name: "Sealed Product Price Catalog" }));
      await visible(card.getByText("C$570.00").first());
      await page.waitForTimeout(500);
      assert.deepEqual(await place(), before, way);
      assert.equal(await isSameDocument(page), true);
      await page.context().close();
    }
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`Back opens the list at the same card when the product loaded itself anew for a release (${viewport.width} px)`, async () => {
    const id = app.stack.sql("select id from public.products where variant = 'Variant 90'").trim();
    // On a phone this product's page is longer than Market View.
    for (const path of viewport.width < 768 ? ["/prices?q=variant"] : ["/prices?q=variant", "/market?q=variant"]) {
      const page = await open(path, { viewport });
      const link = page.locator(`main a[href="/product/${id}"]:visible`).first();
      await link.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(500);
      const before = await page.evaluate(() => window.scrollY);
      await link.click();
      await page.waitForURL("**/product/*");
      await page.waitForTimeout(500);
      const bottom = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      assert.ok(before > bottom + 300, `${path}: ${before} is further down than the product goes, ${bottom}`);
      await scrape(2, 1.5);
      await answerAs(page, "a-newer-release");
      await page.clock.fastForward(2 * HOUR);
      await page.waitForFunction(() => window.sameDocument !== true && document.readyState === "complete");
      await visible(page.locator("main").getByText("C$570.00").first());
      await page.goBack();
      await visible(link);
      await page.waitForTimeout(500);
      // The new document estimates the heights of the cards above.
      const after = await page.evaluate(() => window.scrollY);
      assert.ok(Math.abs(after - before) < 100, `${path}: ${before} -> ${after}`);
      await page.context().close();
    }
  });
}

test("a link that is pressed before the page loads anew for a release still works", async () => {
  for (const [path, find, target] of [
    ["/market?q=variant", (page) => page.locator('main a[href^="/product/"]').nth(2), /\/product\/\d+$/],
    ["/product/1", (page) => inHeader(page, "Prices"), /\/prices$/],
    ["/", (page) => page.locator("main").getByRole("button", { name: "Search" }), /\/prices\?q=/],
  ]) {
    const page = await open(path);
    await slowData(page, 1000);
    // The server is as slow for the page of the form.
    await page.route("**/prices?q=*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue().catch(() => {});
    });
    let answer;
    const pressed = new Promise((resolve) => (answer = resolve));
    await answerAs(page, "a-newer-release", pressed);
    const asked = page.waitForRequest("**/build-id");
    await page.clock.fastForward(2 * HOUR);
    await comeBack(page);
    await asked;
    await find(page).click({ noWaitAfter: true });
    answer();
    await page.waitForURL(target, { timeout: 10_000 });
    await page.context().close();
  }
});

test("the recipe and the uploaded file stay, with today's prices around them", async () => {
  const [box, seller] = [await open("/box-calculator"), await open("/compare")];
  await box.getByLabel("Recipe name").fill("Christmas box");
  await box.getByLabel("Booster pack set").selectOption({ index: 1 });
  await box.getByLabel("Qty:").fill("6");
  await box.getByRole("button", { name: "Add Packs" }).click();
  await box.getByLabel(/^Retail/).fill("80");
  await visible(box.getByText("C$82.80").first());
  await upload(seller);

  await scrape(2, 1.5);
  for (const page of [box, seller]) {
    // Without a return: it is on screen all the time.
    await page.clock.fastForward(HOUR);
  }
  await visible(box.getByText("C$180.00").first());
  assert.equal(await box.getByLabel("Recipe name").inputValue(), "Christmas box");
  assert.equal(await box.getByLabel(/^Retail/).inputValue(), "80");
  await visible(seller.getByRole("row").filter({ hasText: "SKU-1" }).getByText("C$1,620.00").first());
  for (const page of [box, seller]) assert.equal(await isSameDocument(page), true);
});

test("a tab that is older than the release keeps the uploaded file too, and other pages load anew", async () => {
  const [seller, product] = [await open("/compare"), await open("/product/1")];
  await upload(seller);
  const dialogs = [];
  await scrape(2, 1.5);
  for (const page of [seller, product]) {
    page.on("dialog", (dialog) => dialogs.push(dialog.type()));
    await answerAs(page, "a-newer-release");
    // The page looks by itself: a return on top of it could meet the reload.
    await page.clock.fastForward(2 * HOUR);
  }
  await visible(seller.getByRole("row").filter({ hasText: "SKU-1" }).getByText("C$1,620.00").first());
  assert.equal(await isSameDocument(seller), true);
  await visible(product.locator("main").getByText("C$1,620.00").first());
  assert.equal(await isSameDocument(product), false);
  // On another page the file is still in memory, and stays.
  await inHeader(seller, "Market View").click();
  await seller.waitForURL("**/market");
  await seller.clock.fastForward(2 * HOUR);
  await seller.waitForTimeout(1000);
  assert.equal(await isSameDocument(seller), true);
  await seller.goBack();
  await visible(seller.getByRole("row").filter({ hasText: "SKU-1" }).first());
  assert.deepEqual(dialogs, []);
});

for (const path of ["/", "/prices?view=flat", "/market", "/analytics", "/product/1"]) {
  test(`a page that the browser translated shows the newest figures like a new one (${path})`, async (t) => {
    const page = await open(path, { translated: true });
    await translate(page);
    // Everything on it that a scraper run and a new product can change.
    app.stack.sql(`UPDATE public.products SET last_updated = last_updated - interval '1 day';
      INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES (1, 3, 250, 'https://example.com/new', 'Brand new');
      INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
        SELECT p.id, 250 + d, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
        FROM public.products p, generate_series(0, 40) d WHERE p.variant = 'Brand new';`);
    t.after(() => app.stack.sql(`DELETE FROM public.product_price_history h USING public.products p WHERE p.id = h.product_id AND p.variant = 'Brand new';
      DELETE FROM public.products WHERE variant = 'Brand new';
      UPDATE public.products SET last_updated = last_updated + interval '1 day';`));
    await scrape(1.1, 1.5);
    await page.clock.fastForward(HOUR);
    await comeBack(page);

    // Screen readers also hear that the count has changed; a new page has nothing to tell them.
    const isSpoken = (line) => /^\d+ products found$/.test(line);
    const words = async (it) => (await it.locator("main").innerText()).split(/\n+/).map((line) => line.trim()).filter((line) => line && !isSpoken(line));
    // At the same time as the old one: shortly before midnight UTC that is the next day, where its charts end.
    const fresh = await open(path, { ahead: HOUR });
    // Either of them can still be drawing a chart.
    const both = async () => [await words(page), await words(fresh)];
    for (let i = 0; i < 20 && !isDeepStrictEqual(...(await both())); i += 1) await fresh.waitForTimeout(500);
    assert.deepEqual(await lostTexts(page), []);
    assert.deepEqual(...(await both()));
    assert.equal(await isSameDocument(page), true);
  });
}

test("without a connection the page stays as it is, and catches up later", async () => {
  const page = await open("/compare");
  await upload(page);
  await scrape(2, 1.5);
  await page.context().setOffline(true);
  await page.clock.fastForward(3 * HOUR);
  await comeBack(page);
  // The browser thinks that it is online, but nothing arrives.
  await page.evaluate(() => Object.defineProperty(navigator, "onLine", { value: true, configurable: true }));
  await page.clock.fastForward(60_000);
  await comeBack(page);
  await page.waitForTimeout(500);
  assert.equal(await isSameDocument(page), true);
  await visible(page.getByRole("row").filter({ hasText: "SKU-1" }).getByText("C$745.20").first());
  assert.equal(await page.getByRole("alert").filter({ hasText: /\S/ }).count(), 0);

  await page.context().setOffline(false);
  await page.clock.fastForward(60_000);
  await comeBack(page);
  await visible(page.getByRole("row").filter({ hasText: "SKU-1" }).getByText("C$1,620.00").first());
});

test("a portfolio that stays on screen takes the new prices and the new rate within the hour", async () => {
  const user = await app.createUser();
  app.stack.sql(`insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
    select id, 1, 2, 50, (now() at time zone 'utc')::date - 5 from public.portfolios where user_id = '${user.id}'`);
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  const total = page.getByText("Total Value").locator("..");
  await visible(total.getByText("C$1,490.40"));
  await scrape(2, 1.5);
  app.stack.sql("UPDATE public.exchange_rates SET recorded_at = recorded_at + interval '1 day'");
  try {
    await page.clock.fastForward(HOUR);
    await visible(total.getByText("C$3,240.00"));
    await page.getByRole("button", { name: "7D" }).click();
    await page.waitForFunction(() => [...document.querySelectorAll("p.sr-only")].some((p) => /^From /.test(p.textContent)));
    await page.waitForTimeout(500);
    assert.equal(await chartEnd(page), "C$3,240.00");
  } finally {
    app.stack.sql("UPDATE public.exchange_rates SET recorded_at = recorded_at - interval '1 day'");
  }
});

test("in the evening in Canada the portfolio chart ends on the visitor's day, at Total Value", async () => {
  const user = await app.createUser();
  app.stack.sql(`insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
    select id, 1, 2, 50, (now() at time zone 'utc')::date - 20 from public.portfolios where user_id = '${user.id}'`);
  const page = await app.newPage({ viewport: { width: 1440, height: 900 }, timezoneId: "America/Vancouver", locale: "en-CA" });
  // Two in the morning in UTC, where the database already has the next day.
  const utcDay = new Date().toISOString().slice(0, 10);
  await page.clock.install({ time: `${utcDay}T02:00:00Z` });
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "7D" }).click();
  const summary = page.locator("p.sr-only", { hasText: /^From / }).first();
  await summary.waitFor({ state: "attached" });
  const day = (offset) =>
    new Date(Date.parse(utcDay) + offset * 24 * HOUR).toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  assert.match(await summary.textContent(), new RegExp(`to C\\$1,490\\.40 on ${day(-1)},`));
  const svg = await page.locator('svg[aria-label^="Portfolio value"]').boundingBox();
  await page.mouse.move(svg.x + svg.width - 12, svg.y + 100);
  await visible(page.locator(".recharts-tooltip-wrapper").getByText(day(-1), { exact: true }));
  // And no other point has that day.
  await page.mouse.move(svg.x + svg.width - 200, svg.y + 100);
  await visible(page.locator(".recharts-tooltip-wrapper").getByText(new RegExp(`^(${[-2, -3, -4].map(day).join("|")})$`)));
});

test("the late answer to a save of somebody who signed out leaves the next visitor signed in", async () => {
  const [first, second] = [await app.createUser(), await app.createUser()];
  const post = (path, body, cookie) =>
    fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-pokefin-request": "1", origin: BASE_URL, "x-forwarded-for": "10.9.0.1", ...(cookie && { cookie }) },
      body: JSON.stringify(body),
    });
  const signIn = async ({ email }) => {
    const res = await post("/api/auth/sign-in", { email, password: PASSWORD, captchaToken: `t-${email}` });
    assert.equal(res.status, 200);
    return res.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
  };
  const cookie = await signIn(first);
  assert.equal((await post("/api/auth/sign-out", {}, cookie)).status, 200);
  await signIn(second);
  const late = await post("/api/portfolio/holdings", { product_id: 1, quantity: 1 }, cookie);
  assert.equal(late.status, 401);
  // The browser would apply it to the session of the second account: the names are the same.
  assert.deepEqual(late.headers.getSetCookie(), []);
  // Asked for the session itself, the server does take a dead one away.
  const me = await fetch(`${BASE_URL}/api/auth/me`, { headers: { cookie, "x-forwarded-for": "10.9.0.1" } });
  assert.equal((await me.json()).user, null);
  assert.match(me.headers.getSetCookie().join(), /auth-token=;/);
});
