// The figures on the product page, Market View and Set Analytics agree with
// each other, say what they cover, and can be read on a phone.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const TODAY = "(now() AT TIME ZONE 'utc')::date";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
DELETE FROM public.product_price_history;
-- 1: the scraper stored today's price and then could not update the product.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 1, CASE d WHEN 0 THEN 575 ELSE 540 END, ${TODAY} - d + interval '4 hours' FROM generate_series(0, 100) d;
-- 2: more than a year of prices that move every day, up to today's 180.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 2, round((180 - d * 0.1 + 12 * sin(d / 5.0) + CASE d WHEN 47 THEN 25 ELSE 0 END)::numeric, 2), ${TODAY} - d + interval '4 hours'
  FROM generate_series(0, 420) d;
-- 3: priced for 20 days only.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 3, 60, ${TODAY} - d + interval '4 hours' FROM generate_series(0, 20) d;
-- 4: moved yesterday, and has no price from today yet.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 4, CASE d WHEN 1 THEN 10 ELSE 9 END, ${TODAY} - d + interval '20 hours' FROM generate_series(1, 40) d;
-- 5: a set released 40 days ago, selling less every week.
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'NEW', 'Brand New Set', ${TODAY} - 40, 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES (2, 1, 99, 'https://example.com/5', NULL);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 5, 99 + d, ${TODAY} - d + interval '4 hours' FROM generate_series(0, 40) d;
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT 5, ${TODAY} - d, 'day', d FROM generate_series(0, 40) d;
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT p, ${TODAY} - d, 'day', 2 FROM generate_series(2, 3) p, generate_series(0, 70) d;
-- 6: never priced. 7: its newest price is too old to be a current one.
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'OLD', 'Quiet Set', '2024-01-26', 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES
  (3, 1, NULL, 'https://example.com/6', NULL), (3, 2, 70, 'https://example.com/7', NULL);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 7, 70 + d % 9, ${TODAY} - d + interval '4 hours' FROM generate_series(60, 420) d;
-- 8: released the day before yesterday, and sold by the thousand.
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'OUT', 'Just Out', ${TODAY} - 2, 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES (4, 1, 99, 'https://example.com/8', NULL);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 8, 99 + d, ${TODAY} - d + interval '4 hours' FROM generate_series(0, 20) d;
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT 8, ${TODAY} - d, 'day', 1200 FROM generate_series(0, 35) d;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

const tileOf = (page, label) => page.getByText(label, { exact: true }).first().locator("..");

test("the chart repeats the page's returns, and names another period", async () => {
  const page = await app.newPage();
  await page.goto("/product/2");
  await visible(page.locator(".recharts-surface").first());
  const drawdowns = [];
  for (const range of ["7D", "1M", "3M", "6M", "1Y"]) {
    await page.getByRole("radio", { name: range }).click();
    const chip = await page.getByText(new RegExp(`^${range} return: `)).innerText();
    const tile = (await tileOf(page, range).innerText()).split("\n").at(-1);
    assert.equal(chip, `${range} return: ${tile}`);
    drawdowns.push(-parseFloat((await page.getByText(new RegExp(`^Max DD ${range}: `)).innerText()).split(": ")[1]));
  }
  assert.deepEqual(drawdowns, [...drawdowns].sort((a, b) => a - b));
  assert.ok((await tileOf(page, "Max Drawdown 1Y").innerText()).endsWith(`-${drawdowns.at(-1).toFixed(2)}%`));
  // A yearly rate needs a year of prices.
  assert.match(await tileOf(page, "CAGR").innerText(), /[+-]\d/);
  assert.equal(await page.getByText(/CAGR:/).count(), 0);

  await page.goto("/product/5");
  await visible(page.getByText(/^Return since \w{3} \d+, \d{4}: -/));
  await visible(page.getByText(/^Max DD since /));
  await visible(page.getByText("Release Date", { exact: true }).last());
  assert.equal(await page.getByText("CAGR", { exact: true }).count(), 0);
});

test("in the evening in Toronto the price chart ends at the last price, not at tomorrow", async () => {
  const today = new Date().toISOString().slice(0, 10);
  // Its last price is from 04:00 UTC: 11 pm in winter, midnight in summer.
  const recorded = new Date(`${today}T04:00:00Z`);
  const name = recorded.toLocaleDateString("en-US", { timeZone: "America/Toronto", month: "short", day: "numeric" });
  for (const options of [{}, { viewport: { width: 390, height: 800 } }]) {
    const page = await app.newPage({ ...options, timezoneId: "America/Toronto" });
    // Half past one at night in UTC, and still the evening before in Toronto.
    await page.clock.setFixedTime(new Date(Date.parse(today) + 25.5 * 3_600_000));
    await page.goto("/product/3");
    await page.getByRole("radio", { name: "7D" }).click();
    const dots = page.locator(".recharts-line-dots circle");
    await dots.nth(6).waitFor();
    assert.equal(await dots.count(), 7);
    assert.equal(await page.locator(".recharts-xAxis-tick-labels text").last().textContent(), name);

    await page.locator(".recharts-wrapper").scrollIntoViewIfNeeded();
    const last = await dots.last().boundingBox();
    const tooltip = page.locator(".recharts-tooltip-wrapper");
    await page.mouse.move(last.x + 3, last.y + 40, { steps: 3 });
    await visible(tooltip.getByText(new RegExp(`^${name}, \\d{4}, (11:00 PM EST|12:00 AM EDT)$`)));
    await visible(tooltip.getByText("C$82.80"));
  }
});

test("a key names what the price chart draws, and changing the range does not move the plot", async () => {
  for (const viewport of [{ width: 320, height: 800 }, { width: 1280, height: 800 }]) {
    const page = await app.newPage({ viewport });
    await page.goto("/product/2");
    await visible(page.getByText("Units sold", { exact: true }));
    const plot = page.locator(".recharts-wrapper").first();
    const tops = new Set();
    for (const [range, average] of [["7D", "3-day"], ["1M", "5-day"], ["3M", "20-day"], ["6M", "6-week"], ["1Y", "14-week"]]) {
      await page.getByRole("radio", { name: range }).click();
      await visible(page.getByText(`${average} average`, { exact: true }));
      tops.add(await plot.evaluate((el) => Math.round(el.getBoundingClientRect().top + window.scrollY)));
    }
    assert.equal(tops.size, 1, [...tops].join(" "));

    // The week that is running is drawn lighter than the full ones.
    const bars = page.locator(".recharts-bar-rectangle path");
    const opacity = await bars.evaluateAll((all) => all.map((bar) => bar.getAttribute("fill-opacity")));
    assert.deepEqual([new Set(opacity.slice(0, -1)).size, opacity.at(-1) < opacity[0]], [1, true], opacity.join(" "));
  }
});

test("a phone shows the whole name of a release two days ago, and the year of both ends of 1Y", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 800 } });
  await page.goto("/product/8");
  const name = page.locator(".recharts-surface").getByText("Release Date", { exact: true }).last();
  for (const range of ["3M", "7D", "1M", "6M", "1Y"]) {
    await page.getByRole("radio", { name: range }).click();
    await visible(page.getByText(new RegExp(`^Max DD (${range}|since )`)));
    await visible(name);
    const [end, edge] = await name.evaluate((el) => [el, el.closest("svg")].map((box) => box.getBoundingClientRect().right));
    assert.ok(end <= edge, `${range}: the name ends at ${end}, the chart at ${edge}`);
  }
  const labels = await page.locator(".recharts-xAxis-tick-labels text").allTextContents();
  const [first, last] = [labels[0], labels.at(-1)].map((label) => label.match(/^[A-Z][a-z]{2} (\d{4})$/)?.[1]);
  assert.equal(last - first, 1, labels.join(" "));

  // 1,200 a day.
  assert.match(await tileOf(page, "Units sold (30d)").innerText(), /36,000/);
});

test("a price that was recorded today but not confirmed is not called old", async () => {
  const page = await app.newPage();
  await page.goto("/product/1");
  await visible(page.getByText("The latest price is still being checked."));
  assert.equal(await page.getByText(/last recorded/).count(), 0);
  await visible(page.getByText(/^Max DD 3M/));
  assert.equal(await page.getByText(/ return: |^Return since/).count(), 0);
});

test("Market Pulse says which figure is missing", async () => {
  const page = await app.newPage();
  await page.goto("/product/3");
  await visible(page.getByText("There is no price from a month ago to compare with.", { exact: true }));
  await page.goto("/product/5");
  // Twelve complete days before the current thirty are no month to compare with.
  await visible(page.getByText(/A sales trend needs two full 30-day periods/));
});

test("Market Pulse calls a product stable only when neither price nor sales moved", async () => {
  const page = await app.newPage();
  // Up 3.7% in a month, with two units sold every day. It used to say "Stable".
  await page.goto("/product/2");
  await visible(page.getByText("Price up, sales steady", { exact: true }));
  await visible(page.getByText("The price rose 2% or more in a month while sales moved less than 20%.", { exact: true }));
  assert.equal(await page.getByText("Stable", { exact: true }).count(), 0);
});

test("there is no 1D change until today has a price", async () => {
  const page = await app.newPage();
  await page.goto("/prices?chart=7D&view=flat");
  const lines = page.getByText(/^1D:/);
  await visible(lines.first());
  // Products 2, 3, 5 and 8 have a price from today. 4 used to show 0.00%.
  const card = page.locator("[data-height-key]").filter({ has: page.locator('a[href="/product/4"]') });
  await visible(card.getByText(/^7D:/));
  assert.equal(await card.getByText(/^1D:/).count(), 0);
  assert.equal(await lines.count(), 4);
});

for (const width of [320, 390]) {
  test(`Market View can be used on a phone (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
    await page.goto("/market", { waitUntil: "networkidle" });
    const table = page.locator(".pf-sticky-table");
    const row = page.locator("tbody tr").filter({ has: page.locator('a[href="/product/2"]') });
    const inside = async (locator) => {
      const box = await locator.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
    };
    const sideways = () => table.evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.equal(await sideways(), 0);
    await inside(row.getByText("Elite Trainer Box"));
    await inside(row.getByText("C$248.40").last());
    await inside(row.getByText(/^1M/));

    await page.getByLabel("Sort by").selectOption({ label: "Units sold (30d)" });
    await visible(row.getByText(/^Sold 30d\s*60$/));

    // Opening a chart must leave the rest of the table as it is.
    const button = row.getByRole("button", { name: /price chart/ });
    await button.scrollIntoViewIfNeeded();
    const layout = async () => ({
      button: await button.boundingBox(),
      rows: await page.locator('tbody tr:has(a[href^="/product/"])').evaluateAll((rows) =>
        rows.map((tr) => [tr.offsetHeight, ...[...tr.cells].map((cell) => cell.offsetWidth)])
      ),
    });
    const before = await layout();
    await button.tap();
    await visible(page.getByText(/^1Y return: /));
    await visible(page.locator(".recharts-surface").first());
    assert.deepEqual(await layout(), before);
    await inside(page.getByText(/^1Y return: /));
    await inside(page.locator(".recharts-surface").first());
    assert.equal(await sideways(), 0);

    await row.getByRole("link").tap();
    await page.waitForURL("**/product/2");
  });
}

test("a column chosen while the page is still loading is sorted highest first", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  // The moment the page's frame runs in React and the table does not yet.
  await page.addInitScript(() => {
    const isRunning = (el) => Object.keys(el ?? {}).some((key) => key.startsWith("__reactProps"));
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      const select = document.querySelector('select[data-url-key="sort"]');
      if (isRunning(select)) return;
      if (!select || !isRunning(document.querySelector("header"))) return port2.postMessage(0);
      window.chosenEarly = true;
      select.value = "vol_30d";
      select.dispatchEvent(new Event("input", { bubbles: true }));
      select.dispatchEvent(new Event("change", { bubbles: true }));
    };
    port2.postMessage(0);
  });
  // A slow phone leaves enough time between the two; a fast one may not.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  let chosenEarly = false;
  for (let load = 0; load < 5 && !chosenEarly; load += 1) {
    await page.goto("/market", { waitUntil: "networkidle" });
    chosenEarly = await page.evaluate(() => window.chosenEarly === true);
  }
  assert.ok(chosenEarly);
  await page.waitForURL(/sort=/);
  assert.equal(new URL(page.url()).search, "?sort=vol_30d");
  assert.equal(await page.getByLabel("Sort by").inputValue(), "vol_30d");
  await visible(page.getByRole("button", { name: "Highest first" }));
});

/** Nothing a visitor presses gets an answer until the returned function is called. */
async function holdScripts(page) {
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/_next/static/**/*.js*", async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

test("what is tapped on a phone before the JavaScript has loaded is done after it", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const release = await holdScripts(page);
  await page.goto("/market", { waitUntil: "commit" });
  const show = (id) =>
    page.locator("tbody tr").filter({ has: page.locator(`a[href="/product/${id}"]`) }).getByRole("button");
  // Twice: nothing happened, so the second tap repeats the first.
  await show(2).tap();
  await show(2).tap();
  await show(3).tap();
  await page.getByRole("button", { name: "Highest first" }).tap();
  release();
  await visible(page.getByRole("button", { name: "Lowest first" }));
  await visible(page.locator(".recharts-surface").nth(1));
  assert.equal(await show(2).getAttribute("aria-expanded"), "true");
  assert.equal(await show(3).getAttribute("aria-expanded"), "true");
  assert.equal(await page.locator('tbody [aria-expanded="true"]').count(), 2);
  await page.waitForURL("**/market?dir=asc");
});

test("the arrow pressed after an early choice of column turns that column round", async () => {
  for (const [arrowFirst, search] of [[false, "?sort=vol_30d&dir=asc"], [true, "?sort=vol_30d"]]) {
    const page = await app.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    const release = await holdScripts(page);
    await page.goto("/market", { waitUntil: "commit" });
    const arrow = page.getByRole("button", { name: "Highest first" });
    const select = page.getByLabel("Sort by");
    if (arrowFirst) await arrow.tap();
    await select.tap();
    await select.selectOption("vol_30d");
    if (!arrowFirst) await arrow.tap();
    release();
    await page.waitForURL(/sort=/);
    await visible(page.getByRole("button", { name: arrowFirst ? "Highest first" : "Lowest first" }));
    assert.equal(new URL(page.url()).search, search);
  }
});

test("the last column header clicked before the JavaScript has loaded sorts the table", async () => {
  const page = await app.newPage();
  const release = await holdScripts(page);
  await page.goto("/market", { waitUntil: "commit" });
  for (const name of ["Price", "Set", "Price"]) await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Show all columns" }).click();
  release();
  await visible(page.getByRole("button", { name: "Show key columns" }));
  await page.waitForURL("**/market?sort=price&cols=all");
  assert.match(await page.locator('th[aria-sort="descending"]').innerText(), /^price\s*▼/i);
});

test("a chart range picked before the JavaScript has loaded is shown", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
  const release = await holdScripts(page);
  await page.goto("/product/2", { waitUntil: "commit" });
  await page.getByRole("radio", { name: "6M" }).tap();
  await page.getByRole("radio", { name: "1Y" }).tap();
  release();
  await visible(page.getByText(/^1Y return: /));
  assert.equal(await page.getByRole("radio", { name: "1Y" }).getAttribute("aria-checked"), "true");
});

test("Back from another document keeps lowest first", async () => {
  for (const viewport of [{ width: 390, height: 800 }, { width: 1280, height: 800 }]) {
    const page = await app.newPage({ viewport });
    const order = () => page.locator('tbody a[href^="/product/"]').evaluateAll((links) => links.map((a) => a.pathname));
    await page.goto("/market?sort=price&dir=asc", { waitUntil: "networkidle" });
    const before = await order();
    await page.goto("/product/5");
    await page.goBack({ waitUntil: "networkidle" });
    // The browser had put the column back into the list before React ran.
    assert.equal(await page.locator('select[data-url-key="sort"]').inputValue(), "price");
    // Longer than the address bar needs to follow a choice.
    await page.waitForTimeout(500);
    assert.equal(new URL(page.url()).search, "?sort=price&dir=asc");
    assert.deepEqual(await order(), before);
    assert.equal(await page.locator('button[aria-label="Lowest first"]').count(), 1);
  }
});

test("a tap or a click on a price chart draws no box around it, the keyboard still does", async () => {
  const focused = (page) => page.evaluate(() => {
    const el = document.activeElement;
    return { chart: Boolean(el?.closest(".recharts-surface")), outline: getComputedStyle(el).outlineStyle };
  });
  for (const [path, options] of [
    ["/product/2", {}],
    ["/product/2", { viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true }],
    ["/market", {}],
  ]) {
    const page = await app.newPage(options);
    await page.goto(path, { waitUntil: "networkidle" });
    if (path === "/market") await page.getByRole("button", { name: /price chart/ }).first().click();
    const chart = page.locator("svg.recharts-surface").first();
    await visible(chart);
    for (const position of [{ x: 150, y: 60 }, { x: 200, y: 130 }]) {
      await (options.hasTouch ? chart.tap({ position }) : chart.click({ position }));
      await page.waitForFunction(() => document.activeElement?.closest(".recharts-surface"));
      assert.deepEqual(await focused(page), { chart: true, outline: "none" }, path);
    }
    // Leave the chart and come back to it with the keyboard.
    do await page.keyboard.press("Shift+Tab");
    while ((await focused(page)).chart);
    await page.keyboard.press("Tab");
    // Not "auto": Safari draws that one further out, where it is cut off at both sides.
    assert.deepEqual(await focused(page), { chart: true, outline: "solid" }, path);
  }
});

for (const width of [390, 1180]) {
  test(`opening a second chart leaves its row where it was pressed (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 720 } });
    await page.goto("/market", { waitUntil: "networkidle" });
    const buttons = page.getByRole("button", { name: /price chart/ });
    await buttons.nth(1).click();
    await visible(page.locator(".recharts-surface").first());
    const second = buttons.nth(3);
    await second.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const { y } = await second.boundingBox();
    await second.click();
    await visible(page.locator(".recharts-surface").nth(1));
    assert.equal((await second.boundingBox()).y, y);
    assert.equal(await second.getAttribute("aria-expanded"), "true");
  });
}

for (const width of [390, 1180]) {
  test(`Back from a product finds the opened charts, and the row where it was tapped (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 720 } });
    await page.goto("/market", { waitUntil: "networkidle" });
    const buttons = page.getByRole("button", { name: /price chart/ });
    // Not click(): it scrolls each button to the same spot, and there the quick
    // second click of a double click must not press another one (SecondClickGuard).
    for (const i of [0, 1, 2]) await buttons.nth(i).press("Enter");
    await visible(page.locator(".recharts-surface").nth(2));
    await buttons.nth(1).press("Enter");
    const link = page.locator('tbody a[href^="/product/"]').nth(3);
    await link.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 200));
    const place = async () => ({
      y: (await link.boundingBox()).y,
      href: await link.getAttribute("href"),
      open: await buttons.evaluateAll((all) => all.map((button) => button.ariaExpanded)),
    });
    const before = await place();
    assert.deepEqual(before.open.slice(0, 4), ["true", "false", "true", "false"]);
    await link.click();
    await page.waitForURL("**/product/*");
    await visible(page.getByRole("heading", { name: "Return Metrics" }));
    await page.goBack();
    await page.waitForURL("**/market");
    await visible(page.locator(".recharts-surface").nth(1));
    await page.waitForTimeout(300);
    assert.deepEqual(await place(), before);
  });
}

test("Back from a product, and a reload, keep Market View's search and sorting", async () => {
  const page = await app.newPage();
  const problems = [];
  page.on("console", (message) => message.type() === "error" && problems.push(message.text()));
  page.on("pageerror", (error) => problems.push(String(error)));
  await page.goto("/market", { waitUntil: "networkidle" });
  const search = page.getByLabel("Search products");
  const list = async () => ({
    url: new URL(page.url()).search,
    search: await search.inputValue(),
    age: await page.getByLabel("Min Age").inputValue(),
    sort: await page.locator('th[aria-sort="ascending"], th[aria-sort="descending"]').innerText(),
    products: await page.locator('tbody a[href^="/product/"]').evaluateAll((links) => links.map((a) => a.pathname)),
  });

  await search.fill("destined");
  await page.getByRole("button", { name: "Price", exact: true }).click();
  await page.getByLabel("Min Age").selectOption("6m");
  await visible(page.getByText("Found 4 products"));
  // At once, before the address bar has caught up.
  await page.locator('tbody a[href^="/product/"]').first().click();
  await page.waitForURL("**/product/*");
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  await page.goBack();
  await visible(page.getByText("Found 4 products"));
  const chosen = await list();
  assert.equal(chosen.url, "?age=6m&q=destined&sort=price");
  assert.equal(chosen.search, "destined");
  assert.equal(chosen.age, "6m");
  assert.match(chosen.sort, /^price\s*▼/i);
  assert.equal(chosen.products.length, 4);

  await page.reload();
  await visible(page.getByText("Found 4 products"));
  assert.deepEqual(await list(), chosen);
  assert.deepEqual(problems.filter((text) => /hydrat|#4(18|23|25)\b/i.test(text)), []);

  await page.getByRole("banner").getByRole("link", { name: "Market View" }).first().click();
  await visible(page.getByText("Found 8 products"));
  assert.equal(await search.inputValue(), "");
});

test("frozen columns sit edge to edge, and the chart stays in view", async () => {
  const page = await app.newPage({ viewport: { width: 1100, height: 800 } });
  await page.goto("/market", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Show all columns" }).click();
  await page.getByRole("button", { name: /^Show price chart/ }).first().click();
  const wrapper = page.locator(".pf-sticky-table");
  await wrapper.evaluate((el) => el.scrollTo({ left: 400 }));
  const { rank, product } = await page.locator("tbody tr").first().evaluate((tr) => {
    const [a, b] = [...tr.children].map((td) => td.getBoundingClientRect());
    return { rank: a.right, product: b.left };
  });
  assert.equal(rank, product);
  const outer = await wrapper.boundingBox();
  const chart = await page.locator(".recharts-surface").first().boundingBox();
  assert.ok(chart.x >= outer.x && chart.x + chart.width <= outer.x + outer.width, JSON.stringify({ outer, chart }));
});

for (const width of [390, 1280]) {
  for (const [id, what] of [[5, "a young product"], [2, "a year of prices"], [7, "no current price"], [6, "no price ever"]]) {
    test(`the rows below an opened chart move once (${what}, ${width} px)`, async () => {
      const page = await app.newPage({ viewport: { width, height: 900 } });
      // The history first, and then the script that draws it.
      let sendHistory, sendScript;
      const historyHeld = new Promise((resolve) => (sendHistory = resolve));
      const scriptHeld = new Promise((resolve) => (sendScript = resolve));
      await page.goto("/market", { waitUntil: "networkidle" });
      await page.route("**/rest/v1/product_price_history*", (route) => historyHeld.then(() => route.continue()));
      await page.route("**/*.js*", async (route) => {
        const response = await route.fetch();
        if ((await response.text()).includes("recharts-surface")) await scriptHeld;
        await route.fulfill({ response });
      });
      const row = page.getByRole("row").filter({ has: page.locator(`a[href="/product/${id}"]`) });
      await row.getByRole("button", { name: /^Show price chart/ }).click();
      const area = page.locator("[data-height-key]");
      const height = async () => (await area.boundingBox()).height;
      await visible(area.getByText("Loading price history…"));
      const first = await height();
      sendHistory();
      if (id === 6) {
        await visible(area.getByText("There is no price history for this product yet."));
        assert.equal(await height(), first);
        return;
      }
      await visible(area.locator(".animate-pulse"));
      assert.equal(await height(), first);
      sendScript();
      await visible(area.locator(".recharts-surface").first());
      assert.ok(Math.abs((await height()) - first) <= 2, `${first} -> ${await height()}`);
    });
  }
}

for (const width of [280, 390]) {
  test(`every range of a product's chart is on the screen (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true });
    await page.goto("/product/1");
    // Twice the text size of a phone's settings.
    if (width === 390) await page.addStyleTag({ content: "main { -webkit-text-size-adjust: 200% }" });
    for (const range of ["7D", "1Y"]) {
      const { x, width: size } = await page.getByRole("radio", { name: range }).boundingBox();
      assert.ok(x >= 0 && x + size <= width, `${range}: ${x} to ${x + size}`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  });
}

for (const width of [320, 390]) {
  test(`pointing at the newest day never makes the page wider than the screen (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 844 }, isMobile: true, hasTouch: true });
    await page.goto("/product/2", { waitUntil: "networkidle" });
    const chart = page.locator(".recharts-surface[role=application]");
    await chart.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const plot = await chart.boundingBox();
    const box = page.locator(".recharts-tooltip-wrapper");
    const pointAt = (left) => page.mouse.move(plot.x + left, plot.y + 60);
    // The box of the newest day has the time as well. Recharts first draws it
    // where the narrower box of the day before had room.
    await pointAt(plot.width * 0.9);
    await visible(box.getByText("at today's rate"));
    await page.waitForTimeout(500); // It glides there.
    const { width: narrow } = await box.boundingBox();
    await pointAt(plot.width - 12);
    await visible(box.getByText(/\d:\d\d [AP]M/));
    assert.ok((await box.boundingBox()).width > narrow + 40);
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const { x, width: size } = await box.boundingBox();
    assert.ok(x >= plot.x && x + size <= plot.x + plot.width + 1, `${x} to ${x + size}`);
  });
}

for (const width of [390, 1280]) {
  test(`the set stays beside its numbers on Set Analytics (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 800 } });
    await page.goto("/analytics");
    const table = page.getByRole("region", { name: "All Set Metrics" });
    await table.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    const name = await table.getByText("Brand New Set").boundingBox();
    const outer = await table.boundingBox();
    assert.ok(name.x >= outer.x && name.x + name.width <= outer.x + outer.width, JSON.stringify({ name, outer }));
  });
}

test("Set Analytics says how much data is behind a set", async () => {
  const page = await app.newPage();
  await page.goto("/analytics");
  // The set names its row, for a screen reader that moves down a column.
  await visible(page.getByRole("rowheader", { name: /^Brand New Set/ }));
  const row = page.getByRole("row").filter({ hasText: "Brand New Set" });
  await visible(row.getByText("Thin data"));
  await visible(row.getByText("Only 1 product has a current price"));
  await visible(row.getByRole("cell", { name: "1 of 1" }));
  // Destined Rivals: three of four are priced, and 120 units sold.
  await visible(page.getByRole("row").filter({ hasText: "Destined Rivals" }).getByRole("cell", { name: "3 of 4" }).first());
  assert.equal(await page.getByRole("region", { name: /^Top 10/ }).getByText("Brand New Set").count(), 0);
});

// Last: product 4's page stays as it was rendered for a few minutes.
test("a product page says that its history could not be read, and loads it on request", async () => {
  const page = await app.newPage();
  const tables = "public.product_price_history, public.product_sales_history";
  app.stack.sql(`REVOKE SELECT ON ${tables} FROM anon;`);
  try {
    await page.goto("/product/4");
    await visible(page.getByText("The price history could not be loaded."));
    await visible(page.getByText("The sales figures could not be loaded. Try again in a few minutes."));
    await visible(page.getByText(/^Growth, drawdown and volatility could not be loaded/));
    assert.equal(await page.getByText(/Not enough price history|no recent sales figures/).count(), 0);
  } finally {
    app.stack.sql(`GRANT SELECT ON ${tables} TO anon;`);
  }
  await page.getByRole("button", { name: "Try again" }).click();
  await visible(page.locator(".recharts-surface").first());
});
