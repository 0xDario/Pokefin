// The prices in the portfolio: new as soon as the scraper reports, old only
// when the database does not answer, and never mistaken for "no price".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SECRET = "e2e-revalidate-secret-e2e-revalidate-secret";
const today = new Date().toISOString().slice(0, 10);

let app;
before(async () => {
  app = await startApp({
    seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8"),
    env: { REVALIDATE_SECRET: SECRET },
    coldCache: true,
  });
}, { timeout: 180_000 });
after(() => app?.stop());

/** Current prices cannot be read: neither the function nor the tables it reads answer. */
const pricesFail = () =>
  app.stack.sql(`REVOKE EXECUTE ON FUNCTION public.get_market_product_summaries() FROM PUBLIC, anon, authenticated;
    REVOKE SELECT ON public.product_price_history FROM anon;`);
const pricesWork = () =>
  app.stack.sql(`GRANT EXECUTE ON FUNCTION public.get_market_product_summaries() TO anon, authenticated;
    GRANT SELECT ON public.product_price_history TO anon;`);
/** What the scraper does: a new price in both tables, then the hook. */
async function scrape(id, price) {
  app.stack.sql(`UPDATE public.products SET usd_price = ${price} WHERE id = ${id};
    UPDATE public.product_price_history SET usd_price = ${price} WHERE product_id = ${id} AND recorded_at::date = '${today}';`);
  const res = await fetch(`${BASE_URL}/api/revalidate`, { method: "POST", headers: { "x-revalidate-secret": SECRET } });
  assert.equal(res.status, 200);
}
const give = (user, product, quantity) =>
  app.stack.sql(`insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
    select id, ${product}, ${quantity}, 50, '${today}' from public.portfolios where user_id = '${user.id}'`);

async function openPortfolio(options) {
  const user = await app.createUser();
  give(user, 3, 2);
  const page = await app.newPage(options);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText("Holdings (1)"));
  return { page, user };
}
const totalValue = (page) => page.getByText("Total Value").locator("..");

test("prices that could not be read are not called missing, and can be loaded again", async () => {
  pricesFail();
  try {
    const { page } = await openPortfolio({ viewport: { width: 390, height: 844 } });
    await visible(page.getByText("Current prices could not be loaded, so values and gains are missing."));
    await visible(totalValue(page).getByText("Prices not loaded"));
    await visible(page.getByText("Price not loaded", { exact: true }));
    await visible(page.getByText("Cost Basis").locator("..").getByText("C$138.00"));
    assert.equal(await page.getByText(/0 of 1 priced|C\$0\.00/).count(), 0);

    pricesWork();
    await page.getByRole("button", { name: "Try Again" }).focus();
    await page.keyboard.press("Enter");
    await visible(totalValue(page).getByText("C$165.60"));
    assert.equal(await page.getByRole("alert").filter({ hasText: "could not be loaded" }).count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Import");
  } finally {
    pricesWork();
  }
});

test("the first portfolio after a scrape shows the new prices, and an outage the last ones", async () => {
  const { page } = await openPortfolio();
  await visible(totalValue(page).getByText("C$165.60"));
  await scrape(3, 100);
  await page.reload();
  await visible(totalValue(page).getByText("C$276.00"));

  await fetch(`${BASE_URL}/prices`); // the pages keep a copy of their own
  pricesFail();
  try {
    await scrape(3, 200);
    await page.reload();
    await visible(totalValue(page).getByText("C$276.00"));
  } finally {
    pricesWork();
  }
  await page.reload();
  await visible(totalValue(page).getByText("C$552.00"));
});

test("a portfolio left open is up to date again when the visitor comes back, and an open form is left alone", async () => {
  const { page, user } = await openPortfolio();
  await page.getByRole("button", { name: "Add Holding" }).click();
  const notes = page.getByLabel("Notes (optional)");
  await notes.fill("half typed");
  give(user, 1, 1); // on another device
  await page.clock.install({ time: Date.now() + 23 * 3_600_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.getByText("Holdings (2)").waitFor({ state: "attached" });
  assert.equal(await notes.inputValue(), "half typed");
  assert.equal(await notes.evaluate((el) => el === document.activeElement), true);
});

test("a holding leads to its product page with one tab stop", async () => {
  const { page } = await openPortfolio();
  await page.getByRole("button", { name: "G/L %" }).focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("title")), "Edit");
  await page.getByRole("link", { name: "Destined Rivals Premium Collection (Kangaskhan)" }).click();
  await page.waitForURL("**/product/3");
});

test("Add Holding fills in a price that arrives late", async () => {
  const { page } = await openPortfolio();
  const summaries = "**/rpc/get_market_product_summaries*";
  await page.route(summaries, (route) =>
    route.fulfill({ status: 500, json: { code: "57014", message: "canceling statement due to statement timeout" } })
  );
  await page.getByRole("button", { name: "Add Holding" }).click();
  const dialog = page.getByRole("dialog", { name: "Add Holding" });
  await dialog.getByRole("combobox").fill("kanga");
  await visible(dialog.getByRole("option", { name: /Price not loaded/ }));
  await dialog.getByRole("option").click();
  assert.equal(await dialog.getByLabel(/^Price Each/).inputValue(), "");
  await page.unroute(summaries);
  await visible(dialog.getByText(/^Current:/));
  assert.notEqual(await dialog.getByLabel(/^Price Each/).inputValue(), "");
});

test("the chart has a name, reads out its days and is the only stop among the charts", async () => {
  const { page } = await openPortfolio();
  const chart = page.getByRole("application", { name: "Portfolio value, last month" });
  await visible(chart);
  assert.equal(await page.getByRole("application").count(), 1);
  await page.getByRole("button", { name: "ALL", exact: true }).focus();
  await page.keyboard.press("Tab");
  assert.equal(await chart.evaluate((el) => el === document.activeElement), true);
  const said = (text) => page.getByRole("status").filter({ hasText: text }).waitFor({ state: "attached" });
  await page.keyboard.press("ArrowRight");
  await said(/^\w+ \d+: no price$/);
  for (let i = 0; i < 30; i++) await page.keyboard.press("ArrowRight");
  await said(/^\w+ \d+: C\$[\d,.]+$/);
});
