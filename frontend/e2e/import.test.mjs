// The Collectr import and the data export, from the browser down to the
// database: what a file says is what the portfolio, and then the export, holds.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const HEADER =
  "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes";
const line = ({ portfolio = "Main", name = "Destined Rivals Booster Box", cost = "400", quantity = "1", notes = "; ; ; ;" } = {}) =>
  `${portfolio},Pokemon,Destined Rivals,${name},,,Normal,Ungraded,Near Mint,${cost},${quantity},538.64,0,false,2025-06-08,${notes}`;
const csv = (...rows) => [HEADER, ...rows.map(line)].join("\n");

let app;
before(async () => {
  app = await startApp({ seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8") });
}, { timeout: 180_000 });
after(() => app?.stop());

const holdings = (user, columns) =>
  app.stack.sql(
    `select ${columns} from public.portfolio_holdings h
     join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${user.id}' order by h.id`
  );

const figures = (dialog) =>
  dialog.locator("dl > div").evaluateAll((all) => all.map((el) => `${el.querySelector("dt").textContent} ${el.querySelector("dd").textContent}`));

async function openImport(options) {
  const user = await app.createUser();
  const page = await app.newPage(options);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  const dialog = page.getByRole("dialog", { name: "Import from Collectr" });
  const start = async (text) => {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await dialog.getByLabel("Collectr CSV content").fill(text);
    await dialog.getByRole("button", { name: "Process CSV" }).click();
  };
  return { page, user, dialog, start };
}

test("costs in CAD are saved in CAD, from every portfolio, and the export says what they are", async () => {
  const { page, user, dialog, start } = await openImport();
  await start(csv({}, { portfolio: "My Sealed", name: "Destined Rivals Premium Collection [Kangaskhan]", cost: "59.99", quantity: "2", notes: '"shelf, ""top"""' }));
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  await dialog.getByRole("button", { name: "Done" }).click();
  await visible(page.getByText("Holdings (2)"));
  await visible(page.getByText("C$519.98").first()); // 400 + 2 x 59.99
  assert.equal(
    holdings(user, "concat_ws(' ', product_id, quantity, purchase_currency, purchase_price_native, purchase_date, notes)"),
    '1 1 CAD 400 2025-06-08 Imported from Collectr\n3 2 CAD 59.99 2025-06-08 Imported from Collectr. shelf, "top"'
  );

  app.stack.sql(`insert into public.box_recipes (user_id, name, retail_price, promo_value, packs, currency)
    values ('${user.id}', 'Mine', 89.99, 5, '[{"set_id": 1, "quantity": 4}]', 'CAD')`);
  await page.goto("/account");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export my data" }).click();
  const data = JSON.parse(readFileSync(await (await download).path(), "utf8"));
  const [box, collection] = data.portfolios[0].holdings;
  assert.deepEqual(
    [box.product_name, box.purchase_price, box.purchase_currency, box.quantity],
    ["Destined Rivals Booster Box", 400, "CAD", 1]
  );
  assert.equal(collection.product_name, "Destined Rivals Premium Collection (Kangaskhan)");
  assert.deepEqual([data.box_recipes[0].currency, data.box_recipes[0].packs], ["CAD", [{ set: "Destined Rivals", set_id: 1, quantity: 4 }]]);
  assert.equal(data.account.email, user.email);
  assert.deepEqual(data.account_events.map(({ event }) => event).filter((event) => event !== "email_confirmed"), ["account_created", "data_exported"]);
  assert.ok(data.sign_in_log.some(({ action, email }) => action === "login" && email === user.email), JSON.stringify(data.sign_in_log));
  assert.equal(data.sessions.length, 1);
  assert.ok(Date.parse(data.sessions[0].last_used_at) <= Date.now());
  // Nothing of anybody else, and nothing that opens the account.
  const secrets = app.stack.sql(`select encrypted_password from auth.users where id = '${user.id}'
    union all select token from auth.refresh_tokens where user_id = '${user.id}'`).split("\n");
  const text = JSON.stringify(data);
  for (const secret of secrets) assert.ok(!text.includes(secret));
  assert.deepEqual([...new Set(text.match(/[\w-]+@example\.com/g))], [user.email]);
});

test("the same file a second time adds nothing unless it is asked for", async () => {
  const { page, user, dialog, start } = await openImport();
  const text = csv({}, { name: "Destined Rivals Elite Trainer Box", cost: "60" });
  await start(text);
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  await page.keyboard.press("Escape");
  await visible(page.getByText("Holdings (2)"));

  await start(text);
  await visible(dialog.getByText("2 rows seem to be in your portfolio already, so they are not ticked."));
  assert.equal(await dialog.getByRole("button", { name: "Import 0 rows" }).isDisabled(), true);
  await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).check();
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "product_id"), "1\n2\n1");
});

test("an import that loses the connection half way ends with every row once", async () => {
  const { page, user, dialog, start } = await openImport();
  const rows = Array.from({ length: 260 }, (_, i) => ({ cost: String(i + 1) }));
  let calls = 0;
  // The second part reaches the server and is saved; only the answer is lost.
  await page.route("**/api/portfolio/import", async (route) => {
    calls += 1;
    if (calls !== 2) return route.continue();
    await route.fetch();
    return route.abort("connectionreset");
  });
  await start(csv(...rows));
  await dialog.getByRole("button", { name: "Import 260 rows" }).click();
  // The holdings are loaded again, so the lost rows turn out to be there, and nothing is left to do.
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.deepEqual(await figures(dialog), ["Imported 260", "Skipped 0", "Failed 0"]);
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "260");
  await page.keyboard.press("Escape");
  await visible(page.getByText("Holdings (260)"));
});

test("rows whose answer got lost count as imported once they are found", async () => {
  const { page, user, dialog, start } = await openImport();
  let calls = 0;
  await page.route("**/api/portfolio/import", async (route) => {
    calls += 1;
    if (calls !== 2) return route.continue();
    await route.fetch();
    return route.abort("connectionreset");
  });
  await start(csv(...Array.from({ length: 600 }, (_, i) => ({ cost: String(i + 1) }))));
  await dialog.getByRole("button", { name: "Import 600 rows" }).click();
  await visible(dialog.getByRole("alert").filter({ hasText: "500 of 600 rows are in your portfolio now. We got no answer for the rest" }));
  await dialog.getByRole("button", { name: "Import 100 rows" }).click();
  await visible(dialog.getByText("600 holdings added to your portfolio."));
  assert.deepEqual(await figures(dialog), ["Imported 600", "Skipped 0", "Failed 0"]);
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "600");
});

test("a double-click on Import does not hide a row that failed", async () => {
  for (const [rows, delay, viewport] of [[1, 0], [12, 0], [12, 1500], [12, 0, { width: 390, height: 844 }]]) {
    const { page, dialog, start } = await openImport(viewport && { viewport });
    await page.route("**/api/portfolio/import", async (route) => {
      const body = route.request().postDataJSON();
      body.rows[0].product_id = 99999;
      await new Promise((resolve) => setTimeout(resolve, delay));
      return route.continue({ postData: JSON.stringify(body) });
    });
    await start(csv(...Array.from({ length: rows }, (_, i) => ({ cost: String(i + 1) }))));
    const button = await dialog.getByRole("button", { name: /^Import \d+ rows?$/ }).boundingBox();
    const [x, y] = [button.x + button.width / 2, button.y + button.height / 2];
    await page.mouse.dblclick(x, y, { delay: 75 });
    await visible(dialog.getByRole("heading", { name: rows === 1 ? "Nothing was imported" : "Some rows were not imported" }));
    // And a press beside the dialog, now that it is smaller.
    await page.mouse.click(5, 5);
    await visible(dialog.getByText("Row 2: Destined Rivals Booster Box"));
  }
});

test("an import whose dialog was closed says on the page what is missing", async () => {
  const { page, user, dialog, start } = await openImport();
  let calls = 0;
  let refuse;
  const refused = new Promise((resolve) => (refuse = resolve));
  await page.route("**/api/portfolio/import", async (route) => {
    calls += 1;
    if (calls !== 2) return route.continue();
    await refused;
    return route.fulfill({ status: 429, json: { error: "Too many requests", code: "rateLimited" } });
  });
  await start(csv(...Array.from({ length: 300 }, (_, i) => ({ cost: String(i + 1) }))));
  await dialog.getByRole("button", { name: "Import 300 rows" }).click();
  await visible(dialog.getByText("Importing 250 of 300…"));
  await page.keyboard.press("Escape");
  const notice = page.getByRole("status").filter({ hasText: /import/i });
  await visible(notice.getByText("Importing 250 of 300… Keep this page open until it is done."));
  refuse();
  await visible(notice.getByText("250 of 300 rows are in your portfolio now. The rest was not imported: Too many requests."));
  await visible(page.getByText("Holdings (250)"));
  await page.getByRole("button", { name: "See the rows of the import" }).click();
  await dialog.getByRole("button", { name: "Import 50 rows" }).click();
  await visible(dialog.getByText("300 holdings added to your portfolio."));
  await dialog.getByRole("button", { name: "Done" }).click();
  await visible(page.getByText("Holdings (300)"));
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Import");
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "300");
});

test("a long note with an emoji at the limit is saved", async () => {
  const { user, dialog, start } = await openImport();
  await start(csv({ notes: `${"n".repeat(975)}\u{1F600} and more` }));
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "length(notes)"), "999");
});

test("a file with an open question can be finished on a phone", async () => {
  const { page, user, dialog, start } = await openImport({ viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  await start(csv({ name: "Destined Rivals Booster Box Case", cost: "2400", quantity: "1" }, { name: "Destined Rivals Mini Tin" }));
  assert.equal(await dialog.getByRole("button", { name: "Import 0 rows" }).isDisabled(), true);
  // Not somewhere in the middle, where the button of the last step was.
  const question = await dialog.getByText("The costs in this file are in").boundingBox();
  const heading = await dialog.getByRole("heading", { name: "Import from Collectr" }).boundingBox();
  assert.ok(heading.y > 16 && question.y > heading.y + heading.height, JSON.stringify({ question, heading }));
  await dialog.getByRole("button", { name: /^Use Destined Rivals Booster Box/ }).first().click();
  // Not ticked as one box for the price of six: the row asks how many there are.
  assert.equal(await dialog.getByRole("button", { name: "Import 0 rows" }).isDisabled(), true);
  await visible(dialog.getByText(/reads like a case or several units/));
  await dialog.getByLabel("Quantity").fill("6");
  await dialog.getByLabel("Cost Each (CAD)").fill("400");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "concat_ws(' ', product_id, quantity, purchase_price_native)"), "1 6 400");
});
