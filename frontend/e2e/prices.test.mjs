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
UPDATE public.products SET image_url = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>' WHERE id = 1;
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
    search: page.getByLabel("Search products"),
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
  // The page itself is not waiting for anything. Pictures below the fold may.
  const outsidePictures = markup.replace(/(animate-pulse[^>]*>)<div[^>]*>Loading…<\/div>/g, "$1");
  assert.doesNotMatch(outsidePictures, /Loading( products)?…/);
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

/** Records price-history requests and whether the chart library was downloaded. */
function watchCharts(page) {
  const seen = { history: [], library: 0 };
  page.on("request", (r) => r.url().includes("/rest/v1/product_price_history") && seen.history.push(r.url()));
  page.on("response", async (r) => {
    if (!new URL(r.url()).pathname.endsWith(".js")) return;
    if ((await r.text().catch(() => "")).includes("recharts-surface")) seen.library += 1;
  });
  return seen;
}

/** The card's price line is drawn. Attached, not visible: these prices never move, and a flat line has no height. */
const lineDrawn = (scope) => scope.locator("polyline").waitFor({ state: "attached" });

const card = (page, id) => page.locator(".pf-card-grid > *").filter({ has: page.locator(`a[href="/product/${id}"]`) });

test("price lines load in one request, and only an opened chart loads the chart library", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 1600 } });
  const seen = watchCharts(page);
  await page.goto("/prices", { waitUntil: "networkidle" });
  // All six cards are near the viewport, and one 3M request holds nine.
  for (const id of [1, 2, 3, 4, 5, 6]) await lineDrawn(card(page, id));
  assert.equal(seen.history.length, 1, seen.history.join("\n"));
  assert.equal(seen.library, 0);

  await card(page, 1).getByRole("button", { name: "Show full chart" }).click();
  await visible(card(page, 1).locator(".recharts-surface").first());
  assert.equal(seen.library, 1);
});

for (const width of [320, 390, 1440]) {
  test(`a chart with partial data shows its warning and every figure (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 900 } });
    await page.goto("/prices", { waitUntil: "networkidle" });
    // 40 days of prices in the 3M range.
    await card(page, 5).scrollIntoViewIfNeeded();
    await card(page, 5).getByRole("button", { name: "Show full chart" }).click();
    const labels = [/^Only \d+d of data$/, /^Return since /, /^Max DD since /];
    const boxes = [];
    for (const label of labels) {
      const text = card(page, 5).getByText(label);
      await visible(text);
      boxes.push({ label: String(label), ...(await text.boundingBox()) });
    }
    const covered = boxes.flatMap((a, i) =>
      boxes
        .slice(i + 1)
        .filter((b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height)
        .map((b) => `${a.label} over ${b.label}`)
    );
    assert.deepEqual(covered, []);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  });
}

for (const [view, width] of [["grouped", 640], ["grouped", 1024], ["type_grouped", 1024], ["flat", 640], ["flat", 1024]]) {
  test(`an opened chart is as wide as its card, and so is what it says (${view}, ${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 1000 } });
    await page.goto(`/prices?view=${view}`, { waitUntil: "networkidle" });
    const opened = card(page, 1);
    const button = opened.getByRole("button", { name: /^(Show full|Hide) chart/ });
    await button.scrollIntoViewIfNeeded();
    const place = await button.boundingBox();
    const isInPlace = async () => {
      const { x, y } = await button.boundingBox();
      assert.deepEqual({ x, y }, { x: place.x, y: place.y });
    };
    await button.click();
    const chart = opened.locator(".recharts-surface").first();
    await visible(chart);
    await isInPlace();
    const tooltip = opened.locator(".recharts-tooltip-wrapper");
    const scrolled = await page.evaluate(() => window.scrollY);
    await chart.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const outer = await opened.boundingBox();
    const plot = await chart.boundingBox();
    // Its padding, and the mark of a chart with partial data.
    assert.ok(plot.width >= outer.width - 60, JSON.stringify({ outer, plot }));
    // Prices start in the middle of this range.
    for (const share of [0.7, 0.85, 0.95]) {
      await page.mouse.move(plot.x + plot.width * share, plot.y + 60);
      await visible(tooltip.getByText("at today's rate"));
      await page.waitForTimeout(500); // It glides there.
      const box = await tooltip.boundingBox();
      assert.ok(box.x >= outer.x && box.x + box.width <= outer.x + outer.width, JSON.stringify({ share, outer, box }));
    }
    await page.evaluate((top) => window.scrollTo(0, top), scrolled);
    await button.click();
    await chart.waitFor({ state: "detached" });
    await isInPlace();
  });
}

for (const view of ["grouped", "flat"]) {
  test(`${view} cards keep their height when their history arrives`, async () => {
    const page = await app.newPage();
    let release;
    const held = new Promise((r) => (release = r));
    await page.route("**/rest/v1/product_price_history*", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(`/prices?view=${view}`);
    const heights = () => page.locator(".pf-card-grid > *").evaluateAll((all) => all.map((e) => e.offsetHeight));
    await visible(card(page, 1).getByRole("button", { name: "Loading chart…" }));
    const before = await heights();
    release();
    await lineDrawn(card(page, 1));
    await visible(card(page, 1).getByRole("button", { name: "Show full chart" }));
    assert.deepEqual(await heights(), before);
  });
}

for (const view of ["grouped", "type_grouped", "flat"]) {
  test(`Back from a product shows the card that was clicked where it was (${view})`, async () => {
    // Low enough that the last card is far down and the others are off screen.
    const page = await app.newPage({ viewport: { width: 390, height: 300 } });
    await page.goto(`/prices?view=${view}`, { waitUntil: "networkidle" });
    const all = page.locator(".pf-card-grid > *");
    // Like a visitor: every card is seen, and so has its real height, on the way down.
    for (let i = 0; i < 6; i += 1) {
      await all.nth(i).scrollIntoViewIfNeeded();
      await lineDrawn(all.nth(i));
    }
    const link = all.last().locator("h2, h3").first();
    await link.scrollIntoViewIfNeeded();
    const top = () => link.evaluate((e) => Math.round(e.getBoundingClientRect().top));
    const before = await top();
    await link.click();
    await page.waitForURL("**/product/*");
    await page.goBack();
    await lineDrawn(all.last());
    await page.waitForTimeout(500);
    const after = await top();
    assert.ok(Math.abs(after - before) <= 2, `was at ${before}, now at ${after}`);

    // The heights were for that width only.
    assert.notEqual(await all.last().evaluate((e) => e.style.getPropertyValue("--pf-card-height")), "");
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.waitForFunction(() => !document.querySelector(".pf-card-grid > [style*='--pf-card-height']"));
  });

  test(`Back from a product finds the opened charts, and the card where it was tapped (${view})`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`/prices?view=${view}`, { waitUntil: "networkidle" });
    const all = page.locator(".pf-card-grid > *");
    // Not click(): see "Back from a product finds the opened charts" in market-data.test.mjs.
    for (const i of [0, 1, 2]) {
      await lineDrawn(all.nth(i));
      await all.nth(i).getByRole("button", { name: "Show full chart" }).press("Enter");
      await visible(all.nth(i).locator(".recharts-surface").first());
    }
    await all.nth(1).getByRole("button", { name: "Hide chart" }).press("Enter");
    const link = all.nth(3).locator("a").first();
    // Below the third card, whose chart is still on screen.
    await link.evaluate((e) => window.scrollTo(0, e.getBoundingClientRect().top + window.scrollY - 400));
    await page.waitForTimeout(300);
    const place = async () => ({
      top: Math.round((await link.boundingBox()).y),
      charts: await all.evaluateAll((cards) => cards.map((c) => [...c.querySelectorAll("button")].map((b) => b.textContent).join())),
    });
    const before = await place();
    assert.deepEqual(before.charts.slice(0, 4), ["Hide chart", "Show full chart", "Hide chart", "Show full chart"]);
    await link.click();
    await page.waitForURL("**/product/*");
    await visible(page.getByRole("heading", { name: "Return Metrics" }));
    // The footer fills the screen of a phone when the list is drawn above it.
    assert.equal(await page.locator("footer").evaluate((e) => getComputedStyle(e).overflowAnchor), "none");
    await page.goBack();
    await visible(all.nth(2).locator(".recharts-surface").first());
    await page.waitForTimeout(500);
    const after = await place();
    assert.deepEqual(after.charts, before.charts);
    assert.ok(Math.abs(after.top - before.top) <= 2, `was at ${before.top}, now at ${after.top}`);
  });

  test(`after Back, an open chart leaves no empty space in another range (${view})`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`/prices?view=${view}&chart=1Y`, { waitUntil: "networkidle" });
    const first = page.locator(".pf-card-grid > *").first();
    const height = async () => {
      await visible(first.locator(".recharts-surface").first());
      return first.evaluate((e) => Math.round(e.getBoundingClientRect().height));
    };
    await first.getByRole("button", { name: "Show full chart" }).click();
    await page.getByRole("button", { name: /^Filters/ }).click();
    const in1Y = await height();
    const pick7D = async () => {
      await page.getByRole("radio", { name: "7D" }).click();
      await visible(first.getByText("Last 7 days").or(first.getByText(/^7D/)).first());
      return height();
    };
    const in7D = await pick7D();
    assert.ok(in7D < in1Y, JSON.stringify({ in1Y, in7D }));

    await page.getByRole("radio", { name: "1Y" }).click();
    await page.waitForFunction(() => location.search.includes("chart=1Y"));
    assert.equal(await height(), in1Y);
    await first.locator("h2, h3").first().click();
    await page.waitForURL("**/product/*");
    await page.goBack();
    assert.equal(await height(), in1Y);
    await page.getByRole("button", { name: /^Filters/ }).click();
    assert.equal(await pick7D(), in7D);
  });

  test(`the keyboard focus ring of a card's picture is drawn on all sides (${view})`, async () => {
    const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(`/prices?view=${view}`, { waitUntil: "networkidle" });
    // The one card with a picture; "No Image" is drawn differently.
    const picture = card(page, 1).locator("a").first();
    await visible(picture.locator("img"));
    // The browser shows the ring after keyboard use only.
    await page.keyboard.press("Tab");
    await picture.focus();
    const png = (await page.screenshot({ clip: await picture.boundingBox() })).toString("base64");
    const drawn = await page.evaluate(async (data) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const { width, height } = image;
      const context = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
      context.drawImage(image, 0, 0);
      const isBlue = (x, y) => {
        const [red, , blue] = context.getImageData(x, y, 1, 1).data;
        return red < 90 && blue > 180;
      };
      // Per side: the share of its length, without the rounded corners, that
      // has the ring somewhere in the outer four pixels.
      const share = (length, at) => {
        const spots = Array.from({ length: length - 40 }, (_, i) => i + 20);
        return spots.filter((i) => [0, 1, 2, 3].some((depth) => isBlue(...at(i, depth)))).length / spots.length;
      };
      return {
        top: share(width, (i, depth) => [i, depth]),
        bottom: share(width, (i, depth) => [i, height - 1 - depth]),
        left: share(height, (i, depth) => [depth, i]),
        right: share(height, (i, depth) => [width - 1 - depth, i]),
      };
    }, png);
    assert.deepEqual(drawn, { top: 1, bottom: 1, left: 1, right: 1 });
  });
}

test("the price line on a home page card keeps its distance from the price", async () => {
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("/");
  const cards = page.locator(".pf-card-flat");
  assert.equal(await cards.count(), 6);
  for (let i = 0; i < 6; i += 1) {
    await cards.nth(i).scrollIntoViewIfNeeded();
    await lineDrawn(cards.nth(i));
    const gap = await cards.nth(i).evaluate((card) => {
      const line = card.querySelector("polyline");
      const price = document.createRange();
      price.selectNodeContents(line.closest("div").parentElement.querySelector("p"));
      return line.getBoundingClientRect().left - price.getBoundingClientRect().right;
    });
    assert.ok(gap >= 5, `card ${i + 1}: ${gap.toFixed(1)} px`);
  }
});

test("a card off screen loads its history when it is scrolled to, at the timeframe picked before", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 500 } });
  const seen = watchCharts(page);
  await page.goto("/prices?view=flat", { waitUntil: "networkidle" });
  const last = page.locator(".pf-card-grid > *").last();
  assert.equal(await last.evaluate((e) => getComputedStyle(e).contentVisibility), "auto");
  assert.equal(await last.locator("polyline").count(), 0);

  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("radio", { name: "1Y" }).click();
  await page.waitForLoadState("networkidle");
  const lastId = (await last.locator("a").first().getAttribute("href")).split("/").at(-1);
  const asksFor = (id) => seen.history.filter((url) => /product_id=in\.\(([^)]*)\)/.exec(decodeURIComponent(url))[1].split(",").includes(id));
  assert.deepEqual(asksFor(lastId), []);

  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await last.scrollIntoViewIfNeeded();
  await lineDrawn(last);
  const asked = asksFor(lastId);
  assert.equal(asked.length, 1);
  const since = new Date(/recorded_at=gte\.([\d-]+)/.exec(asked[0])[1]);
  assert.ok(Date.now() - since > 360 * 86_400_000, `asked for one year, not ${asked[0]}`);
});

test("on a phone, the closed filters cannot be reached with the keyboard", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/prices", { waitUntil: "networkidle" });
  const trigger = page.getByRole("button", { name: "Filters" });
  const search = page.getByLabel("Search products");
  const inFilters = () => page.evaluate(() => {
    const id = document.querySelector("button[aria-controls]").getAttribute("aria-controls");
    return document.getElementById(id).contains(document.activeElement);
  });

  await trigger.focus();
  await page.keyboard.press("Tab");
  assert.equal(await inFilters(), false);

  await trigger.click();
  await visible(search);
  await trigger.focus();
  await page.keyboard.press("Tab");
  assert.equal(await inFilters(), true);

  await page.getByRole("button", { name: "Done" }).click();
  await search.waitFor({ state: "hidden" });
  assert.equal(await trigger.evaluate((e) => e === document.activeElement), true);

  // From md up there is no trigger and the filters are always there.
  await page.setViewportSize({ width: 1024, height: 800 });
  await visible(search);
  await trigger.waitFor({ state: "hidden" });
});

test("the filters do not move under the finger while the panel opens", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/prices", { waitUntil: "networkidle" });
  // A press on Done gives it the focus, and the browser scrolls to what has it.
  // If the button moves between press and release, there is no click.
  const tops = await page.evaluate(async () => {
    const button = (name) => [...document.querySelectorAll("button")].find((b) => b.textContent.startsWith(name));
    const frame = () => new Promise(requestAnimationFrame);
    button("Filters").click();
    while (getComputedStyle(button("Done")).visibility !== "visible") await frame();
    const seen = [];
    const start = performance.now();
    while (performance.now() - start < 500) {
      button("Filters").focus();
      button("Done").focus();
      seen.push(Math.round(button("Done").getBoundingClientRect().top));
      await frame();
    }
    return [...new Set(seen)];
  });
  assert.equal(tops.length, 1, `Done was at ${tops}`);
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("Search products").waitFor({ state: "hidden" });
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
  await page.goto("/prices?q=nothing&chart=1Y", { waitUntil: "commit" });
  const search = page.getByLabel("Search products");
  await search.pressSequentially("evolving");
  await page.getByRole("combobox").first().selectOption("Sword & Shield");
  await page.locator("main button", { hasText: "Price" }).click();
  await page.locator("main button", { hasText: "Flat" }).click();
  release();
  await visible(page.getByText("Found 2 products", { exact: true }));
  await urlStays(page, "/prices?gen=Sword+%26+Shield&q=evolving&sort=price&view=flat&chart=1Y");
  assert.equal(await search.inputValue(), "evolving");
  await visible(page.getByRole("button", { name: "Flat", pressed: true }));
  await visible(page.getByRole("button", { name: "Price ↓", pressed: true }));
});

test("a tap that comes while the page is still loading its own script is kept", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  // React runs already, but the script of the catalog is not here yet. React
  // then swallows a tap on the catalog, before the page's own elements hear of it.
  let release;
  const held = new Promise((r) => (release = r));
  let found;
  const holding = new Promise((r) => (found = r));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes("data-url-pending")) {
      found();
      await held;
    }
    await route.fulfill({ response });
  });
  await page.goto("/prices", { waitUntil: "commit" });
  await holding;
  const filters = page.getByRole("button", { name: "Filters" });
  await page.waitForFunction(() =>
    Object.keys(document.querySelector("[data-site-header]") ?? {}).some((key) => key.startsWith("__reactFiber"))
  );
  await filters.click();
  assert.equal(await filters.getAttribute("aria-expanded"), "false");
  release();
  await visible(page.getByLabel("Search products"));
  await page.getByRole("button", { name: "Done" }).click();
  await page.getByLabel("Search products").waitFor({ state: "hidden" });
});

test("a filtered link never shows the unfiltered catalog", async () => {
  const page = await app.newPage();
  const history = [];
  page.on("request", (r) => r.url().includes("/rest/v1/product_price_history") && history.push(decodeURIComponent(r.url())));
  const release = await holdScripts(page);
  await page.goto("/prices?q=evolving", { waitUntil: "commit" });
  await visible(page.getByLabel("Search products"));
  await page.locator('a[href="/product/1"]').first().waitFor({ state: "hidden" });
  await page.getByText("Found 6 products").waitFor({ state: "hidden" });
  const lines = page.waitForRequest(/product_price_history/);
  release();
  await visible(page.getByText("Found 2 products", { exact: true }));
  await lines;
  await page.waitForLoadState("networkidle");
  assert.ok(history.length > 0);
  for (const url of history) assert.match(url, /product_id=(eq\.[56]&|in\.\([56](,[56])?\))/);
});

// On a small screen, so that the six products reach far below the page without them.
for (const [path, link] of [["/prices?view=flat&sort=price", '.pf-card-flat a[href^="/product/"]'], ["/market?sort=price", 'tbody a[href^="/product/"]']]) {
  test(`a reload of ${path} keeps the visitor's place`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 320 } });
    await page.goto(path, { waitUntil: "networkidle" });
    const product = page.locator(link).last();
    await product.evaluate((e) => e.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(1000); // until the cards have their real height, and Chromium has noted the position
    const place = () => page.evaluate(() => Math.round(window.scrollY));
    const before = await place();
    const top = (await product.boundingBox()).y;
    const release = await holdScripts(page);
    await page.reload({ waitUntil: "commit" });
    // There already while the scripts are on their way, and nothing of the wrong list is.
    await page.waitForFunction((y) => Math.abs(window.scrollY - y) < 2, before);
    assert.equal(await page.locator("[data-url-pending] a:visible").count(), 0);
    const line = await page.evaluate(() => {
      const pending = document.querySelector("[data-url-pending]");
      const { position, top, content } = getComputedStyle(pending, "::before");
      return { position, top, content, starts: pending.getBoundingClientRect().top < parseFloat(top) };
    });
    assert.deepEqual(line, { position: "sticky", top: "80px", content: '"Loading results…"', starts: true });
    release();
    await visible(product);
    await page.waitForLoadState("networkidle");
    assert.ok(Math.abs((await place()) - before) <= 2, `${before} -> ${await place()}`);
    // The cards above are not laid out yet and have the average height, so not to the pixel.
    const moved = (await product.boundingBox()).y - top;
    assert.ok(Math.abs(moved) < 275, `half a card: ${moved}`);
  });
}

// A script gets lost on the way, once: the page has its results, but the part
// that applies the filters never starts.
for (const path of ["/prices?q=evolving", "/market?q=evolving"]) {
  test(`${path} offers a reload when one of its scripts is lost`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 844 } });
    let lost = "";
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      if (lost || !(await (await fetch(route.request().url())).text()).includes("data-url-pending")) return route.fallback();
      lost = route.request().url();
      return route.abort("connectionreset");
    });
    await page.goto(path);
    assert.ok(lost);
    const notice = page.getByText("The results could not be loaded.");
    await page.locator("[data-url-pending]").waitFor();
    await notice.waitFor({ state: "hidden" }); // not at once: some scripts come after all
    await visible(notice);
    await page.locator('a[href="/product/1"]').first().waitFor({ state: "hidden" });
    // Asked for by the link: Safari would not ask for a script named in the page's <head> again.
    const askedAgain = page.waitForRequest((request) => request.url() === lost && request.resourceType() === "fetch");
    assert.equal(await page.getByRole("link", { name: "Show all products" }).evaluate((a) => a.href), `${BASE_URL}${path.split("?")[0]}?`);
    await page.getByRole("link", { name: "Reload the page" }).click();
    await askedAgain;
    await visible(page.getByText("Found 2 products", { exact: true }));
    await urlStays(page, path);
    assert.equal(await notice.count(), 0);
  });

  test(`${path} offers a reload when one of its scripts gets no answer at all`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 844 } });
    let stalled = false;
    await page.route("**/_next/static/chunks/*.js", async (route) => {
      if (stalled || !(await (await fetch(route.request().url())).text()).includes("data-url-pending")) return route.fallback();
      stalled = true; // and nothing more: the page's "load" never comes
    });
    await page.clock.install();
    await page.goto(path, { waitUntil: "commit" });
    await page.locator("[data-url-pending]").waitFor();
    const notice = page.getByText("The results could not be loaded.");
    await page.clock.fastForward(10_000);
    assert.equal(await notice.isVisible(), false); // a slow connection still brings it
    await page.clock.fastForward(10_000);
    await visible(notice);
    assert.ok(stalled);
    assert.equal(await page.evaluate(() => document.readyState), "interactive");
    await page.getByRole("link", { name: "Reload the page" }).click();
    await visible(page.getByText("Found 2 products", { exact: true }));
    await urlStays(page, path);
  });

  test(`${path} leads to every product on a phone that cannot run the scripts`, async () => {
    const page = await app.newPage({ viewport: { width: 390, height: 844 } });
    await page.route("**/_next/static/**/*.js*", (route) => route.fulfill({ contentType: "text/javascript", body: "}{" }));
    await page.goto(path);
    await page.evaluate(() => scrollTo(0, 20_000)); // reading on, down where nothing is
    const all = page.getByRole("link", { name: "Show all products" });
    await visible(all);
    await page.waitForFunction(() => {
      const { top, bottom } = document.querySelector("[data-url-late]").getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight;
    });
    await all.click();
    await visible(page.getByText("Found 6 products", { exact: true }));
    await visible(page.locator('a[href="/product/1"]').first());
  });

  test(`${path} shows its results when the scripts come after that offer`, async () => {
    const page = await app.newPage();
    const release = await holdScripts(page);
    await page.goto(path, { waitUntil: "commit" });
    await page.locator("[data-url-pending]").waitFor();
    await page.evaluate(() => document.querySelector("[data-url-pending]").setAttribute("data-url-pending", "late"));
    const notice = page.getByText("The results could not be loaded.");
    await visible(notice);
    release();
    await visible(page.getByText("Found 2 products", { exact: true }));
    assert.equal(await notice.count(), 0);
  });
}
