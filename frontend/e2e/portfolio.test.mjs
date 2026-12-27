// Portfolio: every read and write goes through /api/portfolio with the real
// session cookie and the real row level security policies.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const today = () => daysAgo(0);

const PAST_NOTE = "Based on the holdings you have now. What you sold or deleted is not in the past values.";

let app;
before(async () => {
  const seed = readFileSync(new URL("./seed.sql", import.meta.url), "utf8");
  // Past exchange rates besides today's 1.38. The site caches them, so they are there from the start.
  const rates = `insert into public.exchange_rates (usd_to_cad, recorded_at) values (1.5, '${daysAgo(30)}'), (1.25, '${daysAgo(20)}');`;
  app = await startApp({ seed: `${seed}\n${rates}` });
}, { timeout: 180_000 });
after(() => app?.stop());

const holdingsOf = (userId) =>
  app.stack.sql(
    `select product_id || ':' || quantity from public.portfolio_holdings h
     join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${userId}' order by h.id`
  );

async function openPortfolio() {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText("No holdings yet"));
  return { page, user };
}

/** Kangaskhan at US$60, which the visitor's page shows in CAD at 1.38. */
async function fillAddForm(page, { quantity = "2" } = {}) {
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const form = page.locator("form").filter({ hasText: "Price Each" });
  await form.getByPlaceholder("Search for a product…").fill("kanga");
  await form.getByRole("option", { name: /Destined Rivals - Premium Collection \(Kangaskhan\)/ }).click();
  // The form pre-fills the guarded market price.
  await page.waitForFunction((el) => el.value === "82.80", await form.getByLabel(/^Price Each/).elementHandle());
  await form.getByLabel("Quantity").fill(quantity);
  return { form, save: () => form.getByRole("button", { name: "Add Holding" }).click() };
}

test("a holding can be added, edited and deleted", async () => {
  const { page, user } = await openPortfolio();
  const { save } = await fillAddForm(page);
  await save();
  await visible(page.getByText("Holdings (1)"));
  assert.equal(holdingsOf(user.id), "3:2");

  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  await visible(page.getByText("Qty: 2"));

  await page.getByTitle("Edit").click();
  await page.locator('form input[type="number"]').first().fill("5");
  await page.locator("form").getByRole("button", { name: /Save|Update/ }).click();
  await visible(page.getByText("Qty: 5"));
  assert.equal(holdingsOf(user.id), "3:5");

  await page.getByTitle("Delete").click();
  const dialog = page.getByRole("dialog", { name: "Delete this holding?" });
  await visible(dialog.getByText(/^5 × Destined Rivals .*\(Kangaskhan\), bought .+, will be removed/));
  await dialog.getByRole("button", { name: "Delete holding" }).click();
  await visible(page.getByText("No holdings yet"));
  assert.equal(holdingsOf(user.id), "");
});

test("the sort buttons keep keyboard focus, so a second Enter flips the order", async () => {
  const { page } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText("Holdings (1)"));
  const value = page.getByRole("button", { name: /^Value/ });
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  await value.focus();
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "Value↓");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "Value↑");
});

test("Add Holding finds a product by its set and type, and forgives typos", async () => {
  const { page } = await openPortfolio();
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add Holding" });
  // A plain colour: the variables of a class are empty here in older browsers.
  assert.equal(await dialog.evaluate((e) => getComputedStyle(e, "::backdrop").backgroundColor), "rgba(0, 0, 0, 0.5)");
  const search = dialog.getByRole("combobox");
  for (const query of ["destined rivals booster box", "DRI box", "destind rivals booster box"]) {
    await search.fill(query);
    await visible(dialog.getByRole("option", { name: /^Destined Rivals - Booster Box/ }));
  }
  await search.fill("no such product");
  await visible(dialog.getByText(/No products found\. Try/));
});

test("retrying an add whose response was lost saves it once", async () => {
  const { page, user } = await openPortfolio();
  // The request reaches the server and is saved; only the answer is lost.
  await page.route("**/api/portfolio/holdings", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  }, { times: 1 });
  const { form, save } = await fillAddForm(page);
  await save();
  await visible(form.getByText(/^We got no clear answer, so this may already be saved\./));
  assert.equal(holdingsOf(user.id), "3:2");
  await save();
  await visible(page.getByText("Holdings (1)"));
  assert.equal(holdingsOf(user.id), "3:2");
});

test("a Collectr CSV can be imported", async () => {
  const { page, user } = await openPortfolio();
  await page.getByRole("button", { name: "Import" }).click();
  await page.getByPlaceholder("Paste your Collectr CSV content here…").fill(
    [
      "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes",
      "Sealed Product,Pokemon,Destined Rivals,Destined Rivals Booster Box ,,,Normal,Ungraded,Near Mint,352.0680,10,538.64,0,false,2025-06-08,",
      "Sealed Product,Pokemon,Destined Rivals,Destined Rivals Elite Trainer Box ,,,Normal,Ungraded,Near Mint,137.8199,5,178.44,0,false,2025-06-08,",
    ].join("\n")
  );
  await page.getByRole("button", { name: "Process CSV" }).click();
  await page.getByRole("button", { name: /^Import \d|^Import Selected|^Import .*item/i }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await visible(page.getByText("Holdings (2)"));
  assert.equal(holdingsOf(user.id), "1:10\n2:5");
});

test("one user can neither see nor change another user's holding", async () => {
  const owner = await openPortfolio();
  await (await fillAddForm(owner.page)).save();
  await visible(owner.page.getByText("Holdings (1)"));
  const id = app.stack.sql("select max(id) from public.portfolio_holdings");

  const other = await openPortfolio();
  const call = (method, data) =>
    other.page.request.fetch(`/api/portfolio/holdings/${id}`, {
      method,
      data,
      headers: { "x-pokefin-request": "1", origin: new URL(other.page.url()).origin },
    });
  assert.equal((await call("PATCH", { quantity: 99 })).status(), 404);
  assert.equal((await call("DELETE")).status(), 404);
  assert.equal(holdingsOf(owner.user.id), "3:2");
});

test("changing the chart range does not reload the portfolio", async () => {
  const { page } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText("Holdings (1)"));
  let loads = 0;
  page.on("request", (r) => {
    if (new URL(r.url()).pathname === "/api/portfolio") loads += 1;
  });
  for (const range of ["7D", "1Y", "3M"]) await page.getByRole("button", { name: range, exact: true }).click();
  await page.waitForLoadState("networkidle");
  await visible(page.getByText("Holdings (1)"));
  assert.equal(loads, 0);
});

test("the chart asks for one computed series per range, not the price rows", async () => {
  const { page, user } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText("Holdings (1)"));
  // Bought before the first recorded price (40 days ago), so the oldest days
  // of a long range have a holding but no price.
  app.stack.sql(
    `update public.portfolio_holdings h set purchase_date = (now() at time zone 'utc')::date - 300
       from public.portfolios p where p.id = h.portfolio_id and p.user_id = '${user.id}'`
  );
  const before = app.stack.requests.length;
  await page.reload();
  await visible(page.getByText("Holdings (1)"));

  const [response] = await Promise.all([
    page.waitForResponse((r) => new URL(r.url()).pathname === "/api/portfolio/history" && r.url().endsWith("days=365")),
    page.getByRole("button", { name: "1Y", exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
  const { points } = await response.json();
  assert.equal(points.length, 366);
  assert.equal(points.at(-1).date, new Date().toISOString().slice(0, 10));
  // Two at 60 USD, every day the price is known.
  assert.deepEqual({ ...points.at(-1), date: "" }, { date: "", value: 120, priced_products: 1, held_products: 1 });
  assert.equal(points.at(-41).value, 120);
  // Held but not priced is "unknown", not zero.
  assert.deepEqual({ ...points.at(-42), date: "" }, { date: "", value: null, priced_products: 0, held_products: 1 });

  await page.waitForLoadState("networkidle");
  const priceReads = app.stack.requests
    .slice(before)
    .filter((r) => r.fromBrowser && r.path === "/rest/v1/product_price_history");
  assert.deepEqual(priceReads, []);
});

test("a chart range that fails to load says so and can be retried", async () => {
  const { page } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText("Holdings (1)"));
  const chart = page.locator("svg.recharts-surface").first();
  await visible(chart);

  const history = (url) => url.pathname === "/api/portfolio/history";
  await page.route(history, (route) => route.fulfill({ status: 500, json: { error: "x" } }));
  await page.getByRole("button", { name: "1Y", exact: true }).click();
  await visible(page.getByText("Could not load the chart. Please try again."));
  assert.equal(await page.getByText("No historical data available yet").count(), 0);

  // The range that did load is still one click away.
  await page.getByRole("button", { name: "1M", exact: true }).click();
  await visible(chart);
  await page.getByRole("button", { name: "1Y", exact: true }).click();
  await visible(page.getByText("Could not load the chart. Please try again."));

  await page.unroute(history);
  await page.getByRole("button", { name: "Try Again" }).click();
  await visible(chart);
  assert.equal(await page.getByText("Could not load the chart").count(), 0);
});

test("a chart range asked for after the session ended leads back to sign-in", async () => {
  const { page } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText("Holdings (1)"));
  await page.context().clearCookies();
  await page.getByRole("button", { name: "3M", exact: true }).click();
  const message = page.getByText("Your session has expired. Please sign in again.");
  await visible(message);
  await message.locator("..").getByRole("link", { name: "Sign In" }).click();
  await visible(page.getByRole("heading", { name: "Welcome back" }));
});

test("the chart series belongs to the signed-in user", async () => {
  const owner = await openPortfolio();
  await (await fillAddForm(owner.page)).save();
  await visible(owner.page.getByText("Holdings (1)"));
  const { page } = await openPortfolio();
  const res = await page.request.get("/api/portfolio/history?days=30", { headers: { "x-pokefin-request": "1" } });
  assert.equal(res.status(), 200);
  assert.deepEqual(await res.json(), { points: [] });
});

test("an anonymous visitor is sent to the login page", async () => {
  const page = await app.newPage();
  await page.goto("/portfolio");
  assert.equal(new URL(page.url()).pathname, "/auth/login");
  const res = await page.request.get("/api/portfolio", { headers: { "x-pokefin-request": "1" } });
  assert.equal(res.status(), 401);
  const history = await page.request.get("/api/portfolio/history?days=30", { headers: { "x-pokefin-request": "1" } });
  assert.equal(history.status(), 401);
});

/** Give the user holdings directly in the database: [productId, quantity, unit price in USD, date]. */
const give = (user, ...rows) =>
  app.stack.sql(
    `insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
     select p.id, v.* from public.portfolios p,
       (values ${rows.map(([product, qty, price, date]) => `(${product}, ${qty}, ${price}::float8, date '${date}')`).join(", ")}) v
     where p.user_id = '${user.id}'`
  );
const storedPrice = (user) =>
  app.stack.sql(
    `select purchase_currency || ' ' || coalesce(purchase_price_native::text, '-') || ' ' || purchase_price_usd
     from public.portfolio_holdings h join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${user.id}'`
  );

test("a price paid in CAD is kept exactly, and its cost does not follow today's exchange rate", async () => {
  const { page, user } = await openPortfolio();
  const { form, save } = await fillAddForm(page, { quantity: "2" });
  await form.getByLabel("Price Each (CAD)").fill("62.99");
  await form.getByLabel("Purchase Date").fill(daysAgo(19)); // the rate of the day before
  await save();
  await visible(page.getByText("Holdings (1)"));
  assert.equal(storedPrice(user), "CAD 62.99 50.392");
  // Two worth US$60 each: C$165.60, minus C$125.98.
  const text = () => page.locator("body").innerText();
  assert.match(await text(), /Paid: C\$62\.99 each\s/);
  assert.match(await text(), /C\$125\.98/);
  assert.match(await text(), /\+C\$39\.62/);
  assert.match(await text(), /\+31\.45%/);

  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  await page.getByTitle("Edit").click();
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  assert.equal(await dialog.getByLabel("Price Each (CAD)").inputValue(), "62.99");
  assert.equal(await dialog.getByRole("radio", { name: "CAD" }).isChecked(), true);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /USD/ }).first().click();
  await visible(page.getByText(/^Paid: US\$50\.39 each \(C\$62\.99\)$/));
  await visible(page.getByText("What you paid in CAD is converted at the exchange rate of the purchase date."));
});

test("a holding saved in USD by mistake becomes CAD with one click", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 33.3333, today()]);
  await page.reload();
  await page.getByTitle("Edit").click();
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  await dialog.getByRole("radio", { name: "CAD" }).check();
  assert.equal(await dialog.getByLabel("Price Each (CAD)").inputValue(), "33.3333");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(storedPrice(user), "CAD 33.3333 24.154565");
});

test("editing one field leaves the others as another tab saved them", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 33.3333, today()]);
  await page.reload();
  await visible(page.getByText("Qty: 1"));
  app.stack.sql(
    `update public.portfolio_holdings h set quantity = 9 from public.portfolios p where p.id = h.portfolio_id and p.user_id = '${user.id}'`
  );
  await page.getByTitle("Edit").click();
  await page.getByLabel("Notes (optional)").fill("shelf 3");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await visible(page.getByText("shelf 3"));
  await visible(page.getByText("Qty: 9"));
  assert.equal(holdingsOf(user.id), "3:9");
  assert.equal(storedPrice(user), "USD - 33.3333");
});

test("a holding deleted elsewhere leaves the page when it is deleted or edited here", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, today()], [1, 1, 500, today()]);
  await page.reload();
  await visible(page.getByText("Holdings (2)"));
  app.stack.sql(`delete from public.portfolio_holdings h using public.portfolios p where p.id = h.portfolio_id and p.user_id = '${user.id}'`);
  await page.getByRole("button", { name: /^Delete .*Kangaskhan/ }).click();
  await page.getByRole("button", { name: "Delete holding" }).click();
  await visible(page.getByText("Holdings (1)"));
  await page.getByTitle("Edit").click();
  await page.getByLabel("Quantity").fill("4");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await visible(page.getByText("This holding was already deleted, in another tab or on another device."));
  await page.keyboard.press("Escape");
  await visible(page.getByText("No holdings yet"));
});

test("a delete whose answer was lost clears the row by itself", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, today()]);
  await page.reload();
  await page.route("**/api/portfolio/holdings/*", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  }, { times: 1 });
  await page.getByTitle("Delete").click();
  await page.getByRole("button", { name: "Delete holding" }).click();
  await visible(page.getByText("No holdings yet"));
  assert.equal(await page.getByRole("dialog").count(), 0);
});

test("deleting after the session ended leads to the login form, which says why", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, today()]);
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  app.stack.sql(`delete from auth.sessions where user_id = '${user.id}'`);
  await page.getByTitle("Delete").click();
  await page.getByRole("button", { name: "Delete holding" }).click();
  await visible(page.getByText("Your session has ended, so nothing was saved or changed. Sign in to try again."));
  assert.equal(holdingsOf(user.id), "3:1");
});

test("a tab that still shows another account changes nothing", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, today()]);
  await page.reload();
  await page.getByTitle("Delete").click();
  // Another account signs in in this browser, without this tab hearing of it.
  const other = await app.createUser();
  const quiet = await page.context().newPage();
  await quiet.addInitScript(() => { window.BroadcastChannel = undefined; });
  await quiet.goto("/auth/login");
  await quiet.evaluate(async ({ email, password }) => {
    await fetch("/api/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-pokefin-request": "1" },
      body: JSON.stringify({ email, password, captchaToken: crypto.randomUUID() }),
    });
  }, { email: other.email, password: PASSWORD });
  await page.getByRole("button", { name: "Delete holding" }).click();
  await visible(page.getByText("No holdings yet"));
  await visible(page.getByText(/^You signed in to another account in this browser/));
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(holdingsOf(user.id), "3:1");
});

test("the first holding shows as a dot, with a line that explains it", async () => {
  const { page } = await openPortfolio();
  await (await fillAddForm(page)).save();
  await visible(page.getByText(/^One day has a value so far\./));
  // There is no past to explain yet.
  assert.equal(await page.getByText(PAST_NOTE).count(), 0);
  assert.equal(await page.locator(".recharts-surface circle").count(), 1);
});

test("the value axis never repeats a label, and ALL reaches back to the first price", async () => {
  const { page, user } = await openPortfolio();
  // US$1,080 now, a little less two weeks ago. The first price is 400 days old.
  app.stack.sql(`insert into public.product_price_history (product_id, usd_price, recorded_at)
    select 2, 170 + (d % 10), now() at time zone 'utc' - d * interval '1 day' from generate_series(41, 400) d`);
  give(user, [2, 6, 100, daysAgo(500)]);
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  await visible(page.getByText(PAST_NOTE));
  for (const [range, days, points] of [["1Y", "365", 366], ["ALL", "all", 401]]) {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/api/portfolio/history?days=${days}`)),
      page.getByRole("button", { name: range, exact: true }).click(),
    ]);
    const series = (await response.json()).points;
    assert.equal(series.length, points, range);
    assert.equal(series[0].priced_products, 1, range);
    await visible(page.locator("svg text").filter({ hasText: /^C\$/ }).first());
    const labels = await page.locator("svg text").filter({ hasText: /^C\$/ }).allTextContents();
    assert.equal(new Set(labels).size, labels.length, labels.join());
  }
});

test("a phone 320 px wide shows every chart range and the whole product name", async () => {
  const { page, user } = await openPortfolio();
  await page.setViewportSize({ width: 320, height: 640 });
  give(user, [3, 1, 50, today()]);
  await page.reload();
  for (const range of ["7D", "1M", "3M", "6M", "1Y", "ALL"]) {
    const box = await page.getByRole("button", { name: range, exact: true }).boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 320, `${range}: ${JSON.stringify(box)}`);
  }
  await page.getByRole("button", { name: "Add Holding" }).click();
  await page.getByRole("combobox").fill("kanga");
  const name = page.getByRole("option").getByText(/Premium Collection \(Kangaskhan\)$/);
  await visible(name);
  assert.equal(await name.evaluate((el) => el.scrollWidth > el.clientWidth), false);
});

test("a holding added at its suggested price shows no gain, whatever the quantity", async () => {
  const { page, user } = await openPortfolio();
  await (await fillAddForm(page, { quantity: "7" })).save();
  await visible(page.getByText("Holdings (1)"));
  // US$60.01 at 1.38 is C$82.8138, and the form suggested C$82.81.
  app.stack.sql(`update public.portfolio_holdings h set purchase_price_native = 82.81 from public.portfolios p
    where p.id = h.portfolio_id and p.user_id = '${user.id}'`);
  await page.route("**/api/portfolio", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.holdings[0].products.usd_price = 60.01;
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  assert.match(await page.locator("p", { hasText: /^Gain\/Loss$/ }).locator("..").innerText(), /^Gain\/Loss\s+C\$0\.00 \(0\.00%\)$/);
  const tile = (label) => page.getByText(label, { exact: true }).locator("..").innerText();
  assert.match(await tile("Total Value"), /C\$579\.67/);
  assert.match(await tile("Cost Basis"), /C\$579\.67/);
  assert.match(await tile("Unrealized G/L"), /\sC\$0\.00$/);
  assert.match(await tile("ROI"), /\s0\.00%$/);
});

test("after an edit whose answer was lost, the old value can be put back", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, today()]);
  await page.reload();
  await page.route("**/api/portfolio/holdings/*", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  }, { times: 1 });
  await page.getByTitle("Edit").click();
  await page.getByLabel("Quantity").fill("5");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await visible(page.getByRole("dialog").getByRole("alert"));
  assert.equal(holdingsOf(user.id), "3:5");
  await page.getByLabel("Quantity").fill("1");
  await page.getByRole("button", { name: "Save Changes" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await visible(page.getByText("Qty: 1"));
  assert.equal(holdingsOf(user.id), "3:1");
});

test("the chart tooltip fits on a phone when only part of the portfolio had a price", async () => {
  const { page, user } = await openPortfolio();
  app.stack.sql(`insert into public.products (set_id, product_type_id, url, variant) values (1, 3, 'https://example.com/unpriced', 'Without a price')`);
  const unpriced = app.stack.sql("select max(id) from public.products");
  give(user, [3, 1, 50, daysAgo(35)], [unpriced, 1, 50, daysAgo(35)]);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await page.reload();
    const plot = page.locator(".recharts-wrapper").last();
    await visible(plot.locator("path.recharts-line-curve"));
    await visible(page.getByText("A jump there can come from the missing prices or from something you bought that day, not only from the market."));
    await plot.scrollIntoViewIfNeeded();
    const { x, y, width: plotWidth } = await plot.boundingBox();
    for (const part of [0.35, 0.65, 0.95]) {
      await page.mouse.move(x + plotWidth * part, y + 100, { steps: 3 });
      const text = plot.getByText(/^1 of 2 products priced/);
      await visible(text);
      await page.waitForTimeout(500); // it slides to its place
      const box = await text.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, `${width} px at ${part}: ${JSON.stringify(box)}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width, `${width} px at ${part}`);
    }
    await page.mouse.move(0, 0);
  }
});

/** Answers nothing about the portfolio until the returned function is called. */
async function holdPortfolio(page) {
  let open;
  const opened = new Promise((resolve) => { open = resolve; });
  await page.route(/\/api\/portfolio(\/history)?(\?|$)/, async (route) => {
    await opened;
    await route.continue().catch(() => {});
  });
  return open;
}
/** Taps the name of a holding far down the list, and comes back once `during` is done. */
async function visitProductAndReturn(page, during = async () => {}) {
  const link = page.locator('main a[href^="/product/"]:not([aria-hidden])').nth(9);
  await link.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 300));
  const place = async () => ({ y: (await link.boundingBox()).y, name: await link.innerText() });
  const before = await place();
  await link.click();
  await page.waitForURL("**/product/*");
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  await during();
  await page.goBack();
  await page.waitForURL("**/portfolio");
  await visible(page.getByText(/^Holdings \(/));
  await page.waitForTimeout(300);
  return { before, after: await place() };
}
const manyHoldings = () =>
  Array.from({ length: 12 }, (_, i) => [(i % 3) + 1, 1, 40 + i * 5, daysAgo(35 - i)]);

for (const [device, viewport] of Object.entries({ desktop: { width: 1280, height: 700 }, phone: { width: 390, height: 844 } })) {
  test(`Back from a product finds the portfolio as it was, before it has loaded again (${device})`, async () => {
    const { page, user } = await openPortfolio();
    await page.setViewportSize(viewport);
    give(user, ...manyHoldings());
    await page.reload();
    await visible(page.locator(".recharts-line-curve").first());
    // Without a choice of any kind, and then with one.
    const plain = await visitProductAndReturn(page);
    assert.deepEqual(plain.after, plain.before);

    await page.getByRole("button", { name: "G/L %" }).click();
    await page.getByRole("button", { name: "3M", exact: true }).click();
    await page.waitForLoadState("networkidle");
    let letThrough;
    const { before, after } = await visitProductAndReturn(page, async () => {
      give(user, [3, 7, 1, daysAgo(3)]);
      letThrough = await holdPortfolio(page);
    });
    assert.deepEqual(after, before);
    assert.deepEqual(await page.locator('main [aria-pressed="true"]').allInnerTexts(), ["3M", "G/L %↓"]);
    await visible(page.getByText("Holdings (12)"));
    assert.ok(await page.locator(".recharts-line-curve").first().isVisible());

    letThrough();
    await visible(page.getByText("Holdings (13)"));
    assert.deepEqual(await page.locator('main [aria-pressed="true"]').allInnerTexts(), ["3M", "G/L %↓"]);
  });
}

test("the next account in the same tab never sees the last one's holdings", async () => {
  const { page, user } = await openPortfolio();
  const next = await app.createUser();
  give(user, [3, 5, 50, daysAgo(5)]);
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  const header = page.getByRole("banner");
  // Away from the page, where nothing of it is left to clean up after itself.
  await header.getByRole("link", { name: "Market View" }).click();
  await page.waitForURL("**/market");
  await page.evaluate(() => { window.isSameVisit = true; });
  await header.getByRole("button", { name: user.username, exact: false }).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await header.getByRole("link", { name: "Sign In" }).click();
  await page.waitForURL("**/auth/login**");
  await page.getByLabel("Email").fill(next.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");

  const letThrough = await holdPortfolio(page);
  await header.getByRole("button", { name: next.username, exact: false }).click();
  await header.getByRole("link", { name: "My Portfolio" }).click();
  await visible(page.getByText("Loading portfolio…"));
  assert.equal(await page.getByText(/^Holdings \(/).count(), 0);
  assert.ok(await page.evaluate(() => window.isSameVisit), "the memory of the page was still there");
  letThrough();
  await visible(page.getByText("No holdings yet"));
});

test("the mouse wheel scrolls the form and never changes the quantity or the price", async () => {
  const { page, user } = await openPortfolio();
  await page.setViewportSize({ width: 1180, height: 420 }); // lower than the form
  /** Turn the wheel over a field that has the focus, as it has when Edit was just clicked. */
  const wheelOver = async (dialog, label) => {
    const field = dialog.getByLabel(label);
    const before = await field.inputValue();
    const top = () => field.evaluate((el) => el.getBoundingClientRect().top);
    for (const turn of [-100, 100]) {
      await field.hover();
      await field.focus();
      const start = await top();
      await page.mouse.wheel(0, turn);
      if (turn > 0) await page.waitForFunction(([el, y]) => el.getBoundingClientRect().top < y, [await field.elementHandle(), start]);
      else await page.waitForTimeout(200);
      assert.equal(await field.inputValue(), before, `${label}, wheel ${turn}`);
    }
  };

  const { form, save } = await fillAddForm(page, { quantity: "3" });
  await wheelOver(form, "Quantity");
  await wheelOver(form, "Price Each (CAD)");
  await save();
  await visible(page.getByText("Holdings (1)"));
  assert.equal(holdingsOf(user.id), "3:3");

  await page.getByTitle("Edit").click();
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  await wheelOver(dialog, "Quantity");
  await wheelOver(dialog, "Price Each (CAD)");
  await dialog.getByLabel("Notes (optional)").fill("shelf 3");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await visible(page.getByText("shelf 3"));
  assert.equal(holdingsOf(user.id), "3:3");
  assert.equal(storedPrice(user), "CAD 82.8 60");
});

test("a price typed the French way is saved as typed, not a hundred times higher", async () => {
  const { page, user } = await openPortfolio();
  const { form, save } = await fillAddForm(page, { quantity: "1" });
  const price = form.getByLabel("Price Each (CAD)");
  await price.clear();
  await price.pressSequentially("1 129,99");
  await save();
  await visible(page.getByText("Paid: C$1,129.99 each", { exact: true }));
  assert.match(storedPrice(user), /^CAD 1129\.99 /);
});

test("the last day of the chart is worth the Total Value, to the cent", async () => {
  const { page, user } = await openPortfolio();
  // US$60.01 at 1.38 is C$82.81 a piece and C$579.67 for seven. Converting the total gives C$579.70.
  app.stack.sql(`insert into public.products (set_id, product_type_id, url, variant, usd_price)
    values (1, 3, 'https://example.com/odd-cents', 'Odd cents', 60.01)`);
  const product = app.stack.sql("select max(id) from public.products");
  app.stack.sql(`insert into public.product_price_history (product_id, usd_price, recorded_at)
    select ${product}, 60.01, now() at time zone 'utc' - d * interval '1 day' from generate_series(0, 9) d`);
  give(user, [product, 7, 50, daysAgo(8)]);
  await page.reload();
  await visible(page.getByText("Total Value").locator("..").getByText("C$579.67"));
  const plot = page.locator(".recharts-wrapper").last();
  await visible(plot.locator("path.recharts-line-curve"));
  await plot.scrollIntoViewIfNeeded();
  const { x, y, width } = await plot.boundingBox();
  await page.mouse.move(x + width - 14, y + 100, { steps: 3 });
  await visible(plot.getByText("C$579.67"));
});

test("tapping or clicking a chart draws no focus box, and the keyboard still shows one", async () => {
  const { page, user } = await openPortfolio();
  app.stack.sql(`with s as (insert into public.sets (name, code, release_date, generation_id)
      select 'Second Slice', 'SLICE', release_date, generation_id from public.sets where id = 1 returning id)
    insert into public.products (set_id, product_type_id, url, usd_price) select id, 3, 'https://example.com/second-slice', 40 from s`);
  const other = app.stack.sql("select max(id) from public.products");
  app.stack.sql(`insert into public.product_price_history (product_id, usd_price, recorded_at)
    select ${other}, 40, now() at time zone 'utc' - d * interval '1 day' from generate_series(0, 40) d`);
  give(user, [3, 1, 50, daysAgo(35)], [other, 1, 30, daysAgo(35)]);
  const phone = await app.newPage({
    storageState: await page.context().storageState(), viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true,
  });
  const focused = (tab) => tab.evaluate(() => {
    const el = document.activeElement;
    return { chart: Boolean(el.closest(".recharts-surface")), outline: getComputedStyle(el).outlineStyle };
  });
  /** Press a point that belongs to the shape: the middle of its box can be the hole of the ring. */
  const press = async (tab, shape, how) => {
    await shape.scrollIntoViewIfNeeded();
    const at = await shape.evaluate((el) => {
      const box = el.getBoundingClientRect();
      for (let x = Math.ceil(box.left + box.width / 3); x < box.right; x++)
        for (let y = Math.floor(box.top); y <= box.bottom; y++) if (document.elementFromPoint(x, y) === el) return { x, y };
    });
    await (how === "tap" ? tab.touchscreen.tap(at.x, at.y) : tab.mouse.click(at.x, at.y));
    await tab.waitForFunction(() => document.activeElement.closest(".recharts-surface"));
  };

  for (const [how, tab] of [["click", page], ["tap", phone]]) {
    await tab.goto("/portfolio");
    const slices = tab.locator(".recharts-sector");
    await visible(slices.nth(1));
    const line = tab.locator("path.recharts-line-curve");
    await visible(line);
    await tab.waitForTimeout(2000); // both charts draw themselves
    for (const [name, shape] of [["first slice", slices.first()], ["second slice", slices.nth(1)], ["line", line]]) {
      await press(tab, shape, how);
      assert.deepEqual(await focused(tab), { chart: true, outline: "none" }, `${how} on the ${name}`);
    }
  }

  // With the keyboard, the ring is the only sign of where you are.
  await page.getByRole("button", { name: "ALL", exact: true }).focus();
  await page.keyboard.press("Tab");
  assert.deepEqual(await focused(page), { chart: true, outline: "solid" });
});

/** Holds the next save until the test lets it go. */
async function holdSave(page) {
  let letGo;
  const go = new Promise((resolve) => { letGo = resolve; });
  const sent = [];
  await page.route("**/api/portfolio/holdings**", async (route) => {
    sent.push(route.request().postDataJSON());
    if (sent.length === 1) await (await go)(route);
    else await route.continue();
  });
  return { sent, letGo };
}
const refuse = (route) => route.fulfill({ status: 503, json: { error: "Service temporarily unavailable. Please try again." } });

test("a form closed while it saves: the page says what was not saved, and opens it again as it was", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 2, 50, daysAgo(3)], [1, 1, 500, today()], [1, 1, 500, today()], [1, 1, 500, today()], [1, 1, 500, today()]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const edit = await holdSave(page);
  const row = page.getByRole("button", { name: /^Edit 2 × .*Kangaskhan/ });
  await row.click();
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  await dialog.getByLabel("Quantity").fill("40");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await dialog.getByText("Close", { exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  edit.letGo(refuse);
  const notice = page.getByRole("alert").filter({ hasText: /^Your changes to this holding were not saved: 2 × .*\(Kangaskhan\), bought .+\. Service temporarily unavailable/ });
  await visible(notice);
  // The card is far down the list, and the notice still in sight, below the site's header.
  const [top, header] = await Promise.all([notice, page.locator("[data-site-header]")].map((el) => el.boundingBox()));
  assert.ok(await page.evaluate(() => window.scrollY) > 500);
  assert.ok(top.y >= header.y + header.height && top.y + top.height < 844, JSON.stringify(top));
  assert.equal(holdingsOf(user.id).split("\n")[0], "3:2");

  const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label") ?? document.activeElement.textContent.trim());
  const place = async (button) => Math.round((await button.boundingBox()).y);
  const before = await place(row);
  await page.getByRole("button", { name: "Open the form" }).click();
  assert.equal(await notice.count(), 0);
  assert.equal(await dialog.getByLabel("Quantity").inputValue(), "40");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await visible(page.getByText("Qty: 40"));
  assert.equal(holdingsOf(user.id).split("\n")[0], "3:40");
  // The visitor is still where the holding is.
  const saved = page.getByRole("button", { name: /^Edit 40 × .*Kangaskhan/ });
  assert.equal(await place(saved), before);
  assert.match(await focused(), /^Edit 40 × .*Kangaskhan/);
  await page.unroute("**/api/portfolio/holdings**");

  // An add whose answer is lost, although it was saved.
  const add = await holdSave(page);
  const { form, save } = await fillAddForm(page, { quantity: "7" });
  await save();
  await page.keyboard.press("Escape");
  await saved.scrollIntoViewIfNeeded();
  add.letGo(async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  });
  await visible(page.getByRole("alert").filter({ hasText: /this holding may not have been added: 7 × Destined Rivals .*it will not be added twice/ }));
  await page.getByRole("button", { name: "Open the form" }).click();
  await form.getByRole("button", { name: "Add Holding" }).click();
  await form.waitFor({ state: "detached" });
  assert.ok(await page.evaluate(() => window.scrollY) > 500);
  assert.equal(await focused(), "Add Holding");
  assert.deepEqual(add.sent[1], add.sent[0]);
  assert.equal(holdingsOf(user.id).split("\n").filter((h) => h === "3:7").length, 1);
});

test("a notice about a change that was not saved goes once the visitor has made it again", async () => {
  const { page, user } = await openPortfolio();
  const leave = async () => {
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").waitFor({ state: "detached" });
  };
  const notice = (text) => page.getByRole("alert").filter({ hasText: text });

  const add = await holdSave(page);
  await (await fillAddForm(page, { quantity: "7" })).save();
  await leave();
  add.letGo(refuse);
  await visible(notice(/^This holding was not added: 7 ×/));
  // Not with the notice's own button. Another holding does not settle it.
  await (await fillAddForm(page, { quantity: "4" })).save();
  await visible(page.getByText("Holdings (1)"));
  await visible(notice(/^This holding was not added: 7 ×/));
  await (await fillAddForm(page, { quantity: "7" })).save();
  await visible(page.getByText("Holdings (2)"));
  assert.equal(await notice(/not added/).count(), 0);
  assert.equal(holdingsOf(user.id), "3:4\n3:7");
  await page.unroute("**/api/portfolio/holdings**");

  const edit = await holdSave(page);
  const change = async (field = "Quantity", value = "33") => {
    await page.getByRole("button", { name: "Edit 7 ×" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Holding" });
    await dialog.getByLabel(field).fill(value);
    await dialog.getByRole("button", { name: "Save Changes" }).click();
  };
  await change();
  await leave();
  edit.letGo(refuse);
  await visible(notice(/^Your changes to this holding were not saved: 7 ×/));
  // Another field does not settle it either.
  await change("Notes", "Top shelf");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await visible(page.getByText("Top shelf"));
  await visible(notice(/^Your changes to this holding were not saved: 7 ×/));
  await change();
  await visible(page.getByText("Qty: 33"));
  assert.equal(await notice(/not saved/).count(), 0);
});

test("a holding still being saved when the visitor leaves is there when they come back", async () => {
  const { page, user } = await openPortfolio();
  give(user, [1, 1, 500, today()]);
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  const { letGo, sent } = await holdSave(page);
  await (await fillAddForm(page)).save();
  await page.keyboard.press("Escape");
  await page.locator("header").getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("**/prices");
  const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/portfolio");
  await page.goBack();
  await loaded;
  await visible(page.getByText("Holdings (1)"));
  letGo((route) => route.continue());
  await visible(page.getByText("Holdings (2)"));
  assert.equal(sent.length, 1);
  assert.equal(holdingsOf(user.id), "1:1\n3:2");
  assert.equal(await page.getByRole("main").getByRole("alert").count(), 0);
});

test("two purchases of one product are told apart, also in the question before deleting", async () => {
  const { page, user } = await openPortfolio();
  give(user, [3, 1, 50, "2026-06-01"], [3, 12, 50, "2025-08-15"]);
  await page.reload();
  for (const [quantity, date] of [[1, "Jun 1, 2026"], [12, "Aug 15, 2025"]]) {
    const name = `${quantity} × Destined Rivals Premium Collection (Kangaskhan), bought ${date}`;
    await visible(page.getByRole("button", { name: `Edit ${name}`, exact: true }));
    await page.getByRole("button", { name: `Delete ${name}`, exact: true }).click();
    await visible(page.getByRole("dialog").getByText(`${name}, will be removed from your portfolio.`));
    await page.keyboard.press("Escape");
  }
});

test("on a phone set to large text, no amount runs out of its card", async () => {
  const { page: desktop, user } = await openPortfolio();
  give(user, [3, 1, 50, today()], [1, 60, 4500, today()]);
  // Only a phone's browser has this setting.
  const page = await app.newPage({
    storageState: await desktop.context().storageState(), viewport: { width: 360, height: 844 }, hasTouch: true, isMobile: true,
  });
  await page.goto("/portfolio");
  await visible(page.getByText("Holdings (2)"));
  await page.addStyleTag({ content: "body { -webkit-text-size-adjust: 200%; text-size-adjust: 200%; }" });
  for (const width of [360, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    const labels = page.getByText(/^(Market Value|Gain\/Loss)$/);
    assert.equal(await labels.first().evaluate((label) => getComputedStyle(label.nextElementSibling).fontSize), "32px");
    const cut = await labels.evaluateAll((labels) =>
      labels.flatMap((label) => {
        const amount = label.nextElementSibling;
        const card = amount.closest(".overflow-hidden").getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(amount);
        const { left, right } = text.getBoundingClientRect();
        return right > card.right || left < card.left ? [amount.textContent] : [];
      })
    );
    assert.deepEqual(cut, [], `${width} px`);
  }
});

test("migration 0051 can run twice, and only its trigger converts", () => {
  const count = () => app.stack.sql("select count(*) from public.portfolio_holdings where purchase_currency = 'CAD'");
  const before = count();
  for (const file of ["0051_portfolio_purchase_currency.sql", "0052_portfolio_first_day.sql"]) app.stack.runMigration(file);
  assert.equal(count(), before);
  assert.equal(
    app.stack.sql(`select has_function_privilege('authenticated', 'public.apply_purchase_currency()', 'EXECUTE')
      or has_function_privilege('anon', 'public.get_portfolio_first_day(bigint)', 'EXECUTE')`),
    "f"
  );
});

// Runs last: covers everything the tests above did.
test("the browser never queried a user table directly", () => {
  assert.deepEqual(app.browserUserTableRequests(), []);
});
