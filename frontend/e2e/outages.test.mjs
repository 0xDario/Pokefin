// A part of the page that does not load says so in its own place, the rest of
// the page stays, and Try again gets it once the connection is back.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const VOLUME = "public.get_market_product_volume_metrics()";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT 1, (now() AT TIME ZONE 'utc')::date - d, 'day', 2 FROM generate_series(0, 70) d;
-- Back in the first test.
ALTER FUNCTION ${VOLUME} RENAME TO volume_off;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

const PHONE = { viewport: { width: 390, height: 844 } };
const again = (page) => page.getByRole("button", { name: "Try again", exact: true });
const chart = (page) => page.locator(".recharts-surface");

/** The site's script with `text` in it does not load while `script.answer` is set. By default the one of the charts. */
async function breakScript(page, answer, text = "recharts-surface") {
  const script = { answer, requests: 0 };
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    // Not route.fetch(): its answer is thrown away when the page is reloaded meanwhile.
    const isBroken = (await (await fetch(route.request().url())).text()).includes(text);
    if (isBroken) script.requests += 1;
    if (!isBroken || !script.answer) return route.fallback();
    return script.answer === 404 ? route.fulfill({ status: 404, body: "" }) : route.abort(script.answer);
  });
  return script;
}

// First: it ends the outage that the seed starts.
test("missing sales figures are named once, and asked for again", async () => {
  const page = await app.newPage();
  const missing = page.getByText("The sales figures could not be loaded.");
  await page.goto("/market");
  await visible(missing);
  assert.equal(await missing.count(), 1);
  await again(page).click();
  await visible(again(page));

  // The next page of the same tab asks again by itself.
  await page.getByRole("link", { name: "Prices", exact: true }).first().click();
  await visible(page.getByRole("heading", { name: /Destined Rivals/ }).first());
  await visible(missing);
  app.stack.sql(`ALTER FUNCTION public.volume_off() RENAME TO get_market_product_volume_metrics;`);
  await page.getByRole("link", { name: "Market View", exact: true }).first().click();
  await visible(page.getByRole("cell", { name: "60", exact: true }));
  assert.equal(await missing.count(), 0);
});

for (const [path, open, stays] of [
  ["/product/1", null, (page) => page.getByRole("heading", { name: "Return Metrics" })],
  ["/market", /^Show price chart/, (page) => page.getByText("Found 4 products", { exact: true })],
  ["/prices", "Show full chart", (page) => page.getByText("Found 4 products", { exact: true })],
]) {
  test(`${path} keeps everything but the chart when the chart script does not load`, async () => {
    const page = await app.newPage(PHONE);
    const script = await breakScript(page, "connectionreset");
    await page.goto(path);
    if (open) await page.getByRole("button", { name: open }).first().click();
    await visible(page.getByText("The chart could not be loaded."));
    await visible(stays(page));

    // The next try asks for the script again, and the keyboard focus stays near.
    const requests = script.requests;
    script.answer = null;
    await again(page).press("Enter");
    await visible(chart(page).first());
    assert.equal(script.requests, requests + 1);
    assert.equal(await page.evaluate(() => document.activeElement === document.body), false);
  });
}

test("a first holding is there when the chart script is not, and a reload brings the charts", async () => {
  const user = await app.createUser();
  const page = await app.newPage(PHONE);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText("Add a holding").first());
  // As in a tab from before a release: the server no longer has the script.
  const script = await breakScript(page, 404);
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Add Holding" });
  await dialog.getByRole("combobox").fill("destined rivals booster box");
  await page.getByRole("option").first().click();
  await dialog.getByRole("button", { name: "Add Holding" }).click();

  await visible(page.getByText("The chart could not be loaded.").nth(1));
  await visible(page.getByRole("heading", { name: "Allocation by Set" }));
  await visible(page.getByRole("link", { name: /Destined Rivals/ }).first());

  await again(page).first().click();
  await visible(page.getByText("The chart still could not be loaded."));
  script.answer = null;
  await page.getByRole("button", { name: "Reload the page" }).click();
  await visible(chart(page).nth(1));
  assert.equal(await again(page).count(), 0);
});

test("a page whose script is gone after a release opens at the first Try again", async () => {
  const page = await app.newPage();
  await page.goto("/market");
  // Pointing at a link loads the product ahead, its scripts only once it opens.
  const link = page.getByRole("link", { name: /Kangaskhan/ });
  await link.hover();
  await page.waitForResponse((response) => response.url().includes("/product/3"));
  let gone = true;
  await page.route("**/_next/static/chunks/*.js", (route) => (gone ? route.fulfill({ status: 404, body: "" }) : route.fallback()));
  await link.click();
  await visible(page.getByRole("heading", { name: "Something went wrong" }));
  gone = false;
  await again(page).click();
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
});

// The script that asks the database, in a tab from before a release.
const DATABASE_SCRIPT = "GoTrueClient";
const COLLECTR_FILE = `Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes
Main,Pokemon,Destined Rivals,Destined Rivals Booster Box,,,Normal,Ungraded,Near Mint,400,1,538.64,0,false,2025-06-08,`;
const reload = (page) => page.getByRole("button", { name: "Reload the page" });

test("a chart in Market View offers a reload when its script is gone, after one more try", async () => {
  const page = await app.newPage(PHONE);
  await page.goto("/market");
  const script = await breakScript(page, 404, DATABASE_SCRIPT);
  await page.getByRole("button", { name: /^Show price chart/ }).first().click();
  await visible(page.getByText("Could not load the price history."));
  await again(page.getByRole("table")).click();
  await visible(page.getByText("The price history still could not be loaded."));
  script.answer = null;
  await reload(page).click();
  await page.getByRole("button", { name: /^Show price chart/ }).first().click();
  await visible(chart(page).first());
});

test("Add Holding and the import offer a reload when their script is gone, after one more try", async () => {
  const user = await app.createUser();
  const page = await app.newPage(PHONE);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText("Add a holding").first());
  const script = await breakScript(page, 404, DATABASE_SCRIPT);
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const search = page.getByRole("dialog", { name: "Add Holding" }).getByRole("combobox");
  await search.fill("destined");
  await visible(page.getByText("Search failed. Please try again.", { exact: true }));
  await again(page).click();
  await visible(page.getByText("The search still could not be loaded.").first());
  script.answer = null;
  await search.press("Enter");
  await visible(page.getByText("Add a holding").first());
  await page.getByRole("button", { name: "Add Holding" }).first().click();
  await search.fill("destined");
  await visible(page.getByRole("option").first());

  script.answer = 404;
  await page.reload();
  await page.getByRole("button", { name: /^Import/ }).first().click();
  const dialog = page.getByRole("dialog", { name: "Import from Collectr" });
  await dialog.getByRole("textbox").fill(COLLECTR_FILE);
  await dialog.getByRole("button", { name: "Process CSV" }).click();
  await visible(dialog.getByText(/Please try again\.$/));
  await dialog.getByRole("button", { name: "Process CSV" }).click();
  await reload(dialog).click();
  await dialog.waitFor({ state: "hidden" });
});
