// What visitors get from the page caches: fast pages that ask the database for
// nothing, new prices as soon as the scraper reports a run, and no gaps when
// the database fails. Only a production build caches pages like this.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SECRET = "e2e-revalidate-secret-e2e-revalidate-secret";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET sku = 'SKU-' || id;
-- Enough products to scroll through.
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant)
  SELECT 1, 2, 100 + n, 'https://example.com/more-' || n, 'Variant ' || n FROM generate_series(1, 40) n;
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, p.usd_price, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
  FROM public.products p, generate_series(0, 40) d WHERE p.id > 4;
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT p.id, (now() AT TIME ZONE 'utc')::date - d, 'day', 3 FROM public.products p, generate_series(1, 60) d;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED, env: { REVALIDATE_SECRET: SECRET } });
}, { timeout: 180_000 });
after(() => app?.stop());

const text = async (path) =>
  (await (await fetch(`${BASE_URL}${path}`)).text()).replace(/<!--[\s\S]*?-->/g, "");
const hook = (headers, method = "POST") => fetch(`${BASE_URL}/api/revalidate`, { method, headers });

/** What the scraper does: a new price for a product, in both tables. */
function scrape(id, price) {
  app.stack.sql(`
    UPDATE public.products SET usd_price = ${price} WHERE id = ${id};
    UPDATE public.product_price_history SET usd_price = ${price}
      WHERE product_id = ${id} AND recorded_at::date = (now() AT TIME ZONE 'utc')::date;`);
}

test("a second visit to a product page asks the database for nothing", async () => {
  await fetch(`${BASE_URL}/product/5`);
  app.stack.requests.length = 0;
  const second = await fetch(`${BASE_URL}/product/5`);
  assert.equal(second.headers.get("x-nextjs-cache"), "HIT");
  assert.match(second.headers.get("cache-control"), /s-maxage=86400\b/);
  assert.deepEqual(app.stack.requests, []);

  assert.equal((await fetch(`${BASE_URL}/product/999999`)).status, 404);
  assert.equal((await fetch(`${BASE_URL}/product/abc`)).status, 404);
});

test("new prices appear everywhere once the scraper reports, and not before", async () => {
  // "/" and the product page print the price, 1234.56 at 1.38; the others get the plain number.
  const pages = [["/", "C$1,703.69"], ["/prices", "1234.56"], ["/market", "1234.56"], ["/product/1", "C$1,703.69"], ["/compare", "1234.56"]];
  for (const [path] of pages) await fetch(`${BASE_URL}${path}`);
  scrape(1, 1234.56);
  scrape(4, 12.34);
  for (const [path, price] of pages) assert.ok(!(await text(path)).includes(price), path);

  assert.equal((await hook({})).status, 401);
  assert.equal((await hook({ "x-revalidate-secret": SECRET.slice(1) })).status, 401);
  assert.equal((await hook({ "x-revalidate-secret": SECRET }, "GET")).status, 405);
  for (const [path, price] of pages) assert.ok(!(await text(path)).includes(price), path);

  const accepted = await hook({ "x-revalidate-secret": SECRET });
  assert.equal(accepted.status, 200);
  assert.deepEqual((await accepted.json()).revalidated, ["market-products", "set-analytics", "exchange-rate"]);
  // The very first request for each page, not the one after it.
  for (const [path, price] of [...pages, ["/box-calculator", "12.34"]]) assert.ok((await text(path)).includes(price), path);
});

test("a run that never reports is found within minutes", async () => {
  const check = async () => (await (await fetch(`${BASE_URL}/api/refresh`)).json()).refreshed;
  // The first call after a release always has everything read again, and once more after 10 s.
  assert.equal(await check(), true);
  await new Promise((resolve) => setTimeout(resolve, 10_500));
  const pages = [["/prices", "888.88"], ["/market", "888.88"], ["/product/15", "C$1,226.65"]];
  for (const [path] of pages) await text(path);
  scrape(15, 888.88);
  app.stack.sql("UPDATE public.products SET last_updated = now() AT TIME ZONE 'utc' WHERE id = 15");
  for (const [path, price] of pages) assert.ok(!(await text(path)).includes(price), path);

  assert.equal(await check(), true);
  for (const [path, price] of pages) assert.ok((await text(path)).includes(price), path);
  // Nothing new since then, so the stored pages stay.
  assert.equal(await check(), false);
  assert.equal((await fetch(`${BASE_URL}/product/15`)).headers.get("x-nextjs-cache"), "HIT");
});

test("a page that was in the making when the scraper reports does not keep the old price", async () => {
  await fetch(`${BASE_URL}/prices`);
  scrape(13, 777.77);
  // The page takes the price from the last report, and its own history arrives only after the new one.
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const started = new Promise((resolve) => {
    app.stack.breakRest(async (_method, url) => {
      if (!/product_price_history.*product_id=eq\.13\b/.test(url)) return;
      resolve();
      await held;
    });
  });
  try {
    const early = text("/product/13");
    await started;
    assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
    release();
    await early;
  } finally {
    app.stack.breakRest();
    release();
  }
  const isNew = async () => (await text("/product/13")).includes("C$1,073.32");
  for (let i = 0; i < 40 && !(await isNew()); i += 1) await new Promise((resolve) => setTimeout(resolve, 500));
  assert.ok(await isNew());
});

test("while the scraper runs, the price, the returns and the end of the chart belong together", async () => {
  const today = "(now() AT TIME ZONE 'utc')::date";
  // Shortly after midnight UTC: 100 a week ago, 110 yesterday, nothing from today yet.
  app.stack.sql(`DELETE FROM public.product_price_history WHERE product_id = 7 AND recorded_at::date = ${today};
    UPDATE public.product_price_history SET usd_price = CASE WHEN recorded_at::date = ${today} - 1 THEN 110 ELSE 100 END WHERE product_id = 7;
    UPDATE public.products SET usd_price = 110 WHERE id = 7;`);
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
  // The route expires everything once more after 10 s. In production the next run is hours away.
  await new Promise((resolve) => setTimeout(resolve, 10_500));
  // Nobody has opened the product or Market View since then.
  await fetch(`${BASE_URL}/prices`);
  app.stack.sql(`INSERT INTO public.product_price_history (product_id, usd_price, recorded_at) VALUES (7, 165, ${today} + interval '6 minutes');
    UPDATE public.products SET usd_price = 165 WHERE id = 7;`);

  const page = await app.newPage();
  const look = async (price, change) => {
    const chart = page.locator("p.sr-only", { hasText: new RegExp(`^From C\\$138\\.00 .* to ${price.replace(/[$.]/g, "\\$&")} on `) });
    await page.goto("/product/7");
    await page.getByRole("radio", { name: "7D" }).click();
    await chart.waitFor({ state: "attached" });
    assert.equal(await heroPrice(page), price);
    await visible(page.getByText(`7D return: ${change}`));

    await page.goto("/prices?chart=7D");
    const card = page.locator("[data-height-key]").filter({ hasText: /Variant 3(?!\d)/ });
    await card.scrollIntoViewIfNeeded();
    await card.getByRole("button", { name: "Show full chart" }).click();
    await chart.waitFor({ state: "attached" });
    await visible(card.getByText(price, { exact: true }));
    await visible(card.getByText(`7D return: ${change}`));

    await page.goto("/market");
    const row = page.locator("tbody tr").filter({ has: page.locator('a[href="/product/7"]') });
    await visible(row.getByText(price).first());
    await row.getByRole("button", { name: /price chart/ }).click();
    await chart.waitFor({ state: "attached" });
  };
  await look("C$151.80", "+10.00%");
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
  await look("C$227.70", "+65.00%");
});

test("the set figures follow the prices while their database function fails", async () => {
  const change = async () => (await text("/analytics")).replace(/<script[\s\S]*?<\/script>/g, "").match(/[+-]\d+\.\d\d%/)?.[0];
  const scrapeAll = async (factor) => {
    app.stack.sql(`CREATE TABLE IF NOT EXISTS public.e2e_first AS SELECT id, usd_price FROM public.products;
      UPDATE public.product_price_history h SET usd_price = f.usd_price * CASE WHEN h.recorded_at::date = (now() AT TIME ZONE 'utc')::date THEN ${factor} ELSE 1 END
        FROM public.e2e_first f WHERE f.id = h.product_id;
      UPDATE public.products p SET usd_price = f.usd_price * ${factor} FROM public.e2e_first f WHERE f.id = p.id;`);
    assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
  };
  await scrapeAll(1.1);
  assert.equal(await change(), "+10.00%");
  app.stack.sql("ALTER FUNCTION public.get_set_analytics() RENAME TO get_set_analytics_away;");
  try {
    for (const [factor, shown] of [[1.2, "+20.00%"], [1.3, "+30.00%"]]) {
      await scrapeAll(factor);
      assert.equal(await change(), shown);
    }
  } finally {
    app.stack.sql("ALTER FUNCTION public.get_set_analytics_away() RENAME TO get_set_analytics;");
    await scrapeAll(1);
  }
});

/** Open a product the way visitors do: search the catalog, point at the card, click it. */
async function clickThrough(page, name, href) {
  await page.goto("/prices");
  await page.getByLabel("Search products").fill(name);
  const link = page.locator(`a[href="${href}"]`).first();
  await link.hover();
  await page.waitForTimeout(600); // the prefetch: the click below then asks for nothing
  await link.click();
  await page.waitForURL(`**${href}`);
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
}
const heroPrice = (page) => page.locator("main span", { hasText: /^C\$[\d,.]+$/ }).first().textContent();

test("after a scrape, a visitor who clicks through sees the new price at once, without anyone loading the page directly", async () => {
  await fetch(`${BASE_URL}/product/8`);
  await fetch(`${BASE_URL}/box-calculator`);
  scrape(8, 444.44);
  scrape(4, 56.78);
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);

  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await clickThrough(page, "Variant 4", "/product/8");
  assert.equal(await heroPrice(page), "C$613.33");

  const other = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await other.goto("/", { waitUntil: "networkidle" });
  await other.getByRole("banner").getByRole("link", { name: "Box Calculator" }).click();
  await other.waitForURL("**/box-calculator");
  // The option shows the price in CAD: 56.78 at 1.38.
  await other.locator("option", { hasText: "78.36" }).first().waitFor({ state: "attached", timeout: 5_000 });
});

test("a tab that already showed a product picks up its new price within minutes", async () => {
  await fetch(`${BASE_URL}/product/9`);
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install();
  await clickThrough(page, "Variant 5", "/product/9");
  assert.equal(await heroPrice(page), "C$144.90");

  scrape(9, 99.99);
  await hook({ "x-revalidate-secret": SECRET });
  await page.goBack();
  await page.clock.fastForward("06:00");
  const link = page.locator('a[href="/product/9"]').first();
  await link.click();
  await page.waitForURL("**/product/9");
  await visible(page.getByText("C$137.99").first());
});

test("no page outlives two refresh periods, so a price cannot stay up for weeks", async () => {
  for (const path of ["/", "/prices", "/market", "/analytics", "/box-calculator", "/compare", "/product/10"]) {
    const cacheControl = (await fetch(`${BASE_URL}${path}`)).headers.get("cache-control");
    const [, fresh, stale] = /s-maxage=(\d+), stale-while-revalidate=(\d+)/.exec(cacheControl) ?? [];
    assert.equal(Number(fresh) + Number(stale), 2 * 86400, `${path}: ${cacheControl}`);
  }
});

test("a failing database leaves the last good page up, and is tried again within minutes", async () => {
  const path = "/product/6";
  const before = await text(path);
  assert.ok(before.includes("C$140.76"));
  assert.ok(before.includes("recorded_at"), "the page carries its price history");

  // As good as down for this page: the price history and sales queries fail.
  app.stack.sql("REVOKE SELECT ON public.product_price_history, public.product_sales_history FROM anon;");
  try {
    await hook({ "x-revalidate-secret": SECRET });
    let page;
    for (let i = 0; i < 40; i++) {
      page = await fetch(`${BASE_URL}${path}`);
      if (/s-maxage=300\b/.test(page.headers.get("cache-control"))) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    assert.match(page.headers.get("cache-control"), /s-maxage=300\b/);
    const html = await page.text();
    assert.ok(html.includes("C$140.76"));
    assert.ok(html.includes("recorded_at"), "still has its price history");
    assert.ok(html.includes("quantity_sold"), "still has its sales");
  } finally {
    app.stack.sql("GRANT SELECT ON public.product_price_history, public.product_sales_history TO anon;");
  }
  await hook({ "x-revalidate-secret": SECRET });
});

test("the tools arrive with their data, without asking the database from the browser", async () => {
  app.stack.requests.length = 0;
  const page = await app.newPage();
  await page.goto("/box-calculator", { waitUntil: "networkidle" });
  await page.locator("option", { hasText: "Destined Rivals · C$" }).waitFor({ state: "attached" });
  await page.goto("/compare", { waitUntil: "networkidle" });
  await visible(page.getByText(/1 USD = 1\.3800 CAD/));
  assert.equal(await page.getByText("Loading market data").count(), 0);
  assert.deepEqual(app.stack.requests.filter((r) => r.fromBrowser && r.path.startsWith("/rest/")), []);
});

test("scrolling the catalog loads no product page; pointing at one loads just that one", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  const fetched = [];
  page.on("request", (r) => {
    const { pathname, searchParams } = new URL(r.url());
    if (searchParams.has("_rsc")) fetched.push(pathname);
  });
  await page.goto("/prices", { waitUntil: "networkidle" });
  fetched.length = 0;
  const height = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < height; y += 600) {
    await page.mouse.wheel(0, 600);
    await page.waitForTimeout(60);
  }
  await visible(page.getByRole("contentinfo").getByRole("link", { name: "Privacy" }).first());
  await page.waitForTimeout(500);
  assert.deepEqual(fetched, [], "nothing on the way down, footer links included");

  await page.evaluate(() => window.scrollTo(0, 0));
  const link = page.locator('a[href^="/product/"]').first();
  const href = await link.getAttribute("href");
  await link.hover();
  await page.waitForTimeout(600);
  assert.ok(fetched.length > 0 && fetched.every((path) => path === href), `${href}: ${fetched}`);

  fetched.length = 0;
  await page.mouse.move(0, 0);
  await link.hover();
  await page.waitForTimeout(400);
  assert.deepEqual(fetched, [], "the same product is not loaded twice");

  // It loaded the page itself, not only the route's outline: nothing is left to ask for.
  await link.click();
  await page.waitForURL(`**${href}`);
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  assert.deepEqual(fetched.filter((path) => path === href), []);
});

test("slow heavy queries leave the product pages complete that nobody opened before", async () => {
  await fetch(`${BASE_URL}/product/1`);
  // Everything that reads all products is too slow, and one answer never comes.
  app.stack.breakRest((method, url) => {
    if (url.includes("rpc/get_market_product_volume_metrics")) return "hang";
    return /\/rpc\/|\/products\?/.test(url) ? "cancel" : null;
  });
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
  assert.equal((await fetch(`${BASE_URL}/market`)).status, 200);
  for (const id of [30, 31, 32]) {
    const from = Date.now();
    const html = await text(`/product/${id}`);
    assert.doesNotMatch(html, /could not be loaded/, `/product/${id}`);
    assert.match(html, /Return Metrics/);
    assert.ok(Date.now() - from < 2_500, `/product/${id} took ${Date.now() - from} ms`);
  }
  app.stack.breakRest();
});

// Last: from here on this server knows that its database does not answer.
test("when the database hangs after a scrape, one visitor waits a little and the others get the last prices at once", async () => {
  const pages = ["/", "/prices", "/market", "/analytics", "/compare", "/box-calculator", ...Array.from({ length: 12 }, (_, i) => `/product/${i + 10}`)];
  await fetch(`${BASE_URL}/product/1`);
  for (const path of pages) await fetch(`${BASE_URL}${path}`);
  let asked = 0;
  app.stack.breakRest(() => ((asked += 1), "hang"));
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);

  let from = Date.now();
  assert.match(await text("/product/1"), /C\$1,703\.69/);
  assert.ok(Date.now() - from < 12_000, `the first waited ${Date.now() - from} ms`);

  const askedByFirst = asked;
  from = Date.now();
  const answers = await Promise.all(pages.map((path) => fetch(`${BASE_URL}${path}`)));
  assert.deepEqual(answers.map(({ status }) => status), pages.map(() => 200));
  assert.ok(Date.now() - from < 8_000, `the others waited ${Date.now() - from} ms`);
  assert.equal(asked, askedByFirst);

  // The database is well again and the scraper reports, while this server still
  // asks nothing. What it renders now must not stay up for long.
  app.stack.breakRest();
  scrape(11, 321.99);
  assert.equal((await hook({ "x-revalidate-secret": SECRET })).status, 200);
  const early = await fetch(`${BASE_URL}/product/11`);
  assert.match(early.headers.get("cache-control"), /s-maxage=60\b/);
  await early.text();
});
