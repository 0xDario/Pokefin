// Portfolio: every read and write goes through /api/portfolio with the real
// session cookie and the real row level security policies.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

let app;
before(async () => {
  app = await startApp({ seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8") });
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

async function fillAddForm(page, { quantity = "2" } = {}) {
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const form = page.locator("form").filter({ hasText: "Purchase Price (USD)" });
  await form.getByPlaceholder("Search for a product…").fill("kanga");
  await form.getByRole("option", { name: /Destined Rivals - Premium Collection \(Kangaskhan\)/ }).click();
  // The form pre-fills the guarded market price.
  await page.waitForFunction(() => document.querySelectorAll('form input[type="number"]')[1]?.value === "60.00");
  await form.locator('input[type="number"]').first().fill(quantity);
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
  await visible(dialog.getByText(/Destined Rivals .*\(Kangaskhan\) will be removed/));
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
  await visible(form.getByText("Network error. Check your connection and try again."));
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

// Runs last: covers everything the tests above did.
test("the browser never queried a user table directly", () => {
  assert.deepEqual(app.browserUserTableRequests(), []);
});
