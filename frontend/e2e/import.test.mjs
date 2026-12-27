// The Collectr import and the data export, from the browser down to the
// database: what a file says is what the portfolio, and then the export, holds.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

const HEADER =
  "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes";
const line = ({ portfolio = "Main", name = "Destined Rivals Booster Box", cost = "400", quantity = "1", date = "2025-06-08", notes = "; ; ; ;" } = {}) =>
  `${portfolio},Pokemon,Destined Rivals,${name},,,Normal,Ungraded,Near Mint,${cost},${quantity},538.64,0,false,${date},${notes}`;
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

test("two portfolios of a file, imported one after the other, are both there in full", async () => {
  const { page, user, dialog, start } = await openImport();
  const text = csv({}, { portfolio: "Vault", cost: "310", quantity: "6", date: "2025-08-02" });
  await start(text);
  await dialog.getByRole("checkbox", { name: "Vault (1)" }).uncheck();
  // The first load after the import takes a while. The one before it did not.
  let isSaved = false;
  await page.route("**/api/portfolio", async (route) => {
    if (isSaved) await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue();
  });
  await page.route("**/api/portfolio/import", (route) => ((isSaved = true), route.continue()));
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  await visible(page.getByText("Loading portfolio…"));
  assert.equal(await page.getByText("No holdings yet").count(), 0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await visible(page.getByText("Holdings (1)"));
  isSaved = false;

  await start(text);
  await visible(dialog.getByText("1 row seems to be in your portfolio already, so it is not ticked."));
  await dialog.getByRole("checkbox", { name: "Main (1)" }).uncheck();
  assert.equal(await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).isChecked(), true);
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "concat_ws(' ', quantity, purchase_price_native)"), "1 400\n6 310");
});

test("a file that is open on two devices is imported once", async () => {
  const { page: laptop, user, dialog, start } = await openImport();
  const text = csv({}, { name: "Destined Rivals Elite Trainer Box", cost: "60" });
  await start(text);
  await visible(dialog.getByRole("button", { name: "Import 2 rows" }));

  const phone = await app.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await phone.signIn(user.email);
  await phone.waitForURL("/");
  await phone.goto("/portfolio");
  await phone.getByRole("button", { name: "Import", exact: true }).click();
  await phone.getByLabel("Collectr CSV content").fill(csv({}));
  await phone.getByRole("button", { name: "Process CSV" }).click();
  await phone.getByRole("button", { name: "Import 1 row" }).click();
  await visible(phone.getByRole("heading", { name: "Import complete" }));

  // Offline first: nobody can say what is there, so nothing is sent.
  await laptop.route("**/api/portfolio", (route) => route.abort("internetdisconnected"), { times: 1 });
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await visible(dialog.getByRole("alert").filter({ hasText: /^We couldn't check your portfolio.*so your rows were not sent\./ }));
  // The keyboard is still on the button, which now tries again.
  await laptop.waitForFunction(() => document.activeElement.textContent === "Try again");
  await laptop.keyboard.press("Enter");
  await visible(dialog.getByRole("alert").filter({ hasText: /^1 row is in your portfolio by now/ }));
  assert.equal(await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).isChecked(), false);
  assert.equal(holdings(user, "product_id"), "1");
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByText("1 holding added to your portfolio."));
  assert.equal(holdings(user, "product_id"), "1\n2");
});

test("corrections in the list are only dropped when the visitor says so", async () => {
  const { page, dialog, start } = await openImport({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await start(csv({ cost: "0" }, { cost: "0", quantity: "2" }));
  await dialog.getByRole("button", { name: /^Change/ }).first().click();
  const cost = dialog.getByLabel("Cost Each (CAD)");
  await cost.fill("350");
  const question = page.getByRole("dialog", { name: "Discard these changes?" });
  const keep = question.getByRole("button", { name: "Back to the list" });

  await cost.press("Escape");
  await visible(question);
  // The first button is the safe one, and the focus goes back to the field.
  await page.keyboard.press("Enter");
  await question.waitFor({ state: "detached" });
  assert.equal(await cost.evaluate((el) => el === document.activeElement), true);
  await dialog.getByRole("button", { name: "Back" }).click();
  await keep.click();
  await page.touchscreen.tap(5, 5);
  await keep.click();
  // Android's second back gesture cannot be refused: the browser closes the dialog itself.
  await page.evaluate(() => document.querySelector("dialog[open]").close());
  await visible(question);
  // No sooner than a person can: Chromium drops a click in the first moments after this.
  await page.waitForTimeout(500);
  await keep.click();
  await visible(dialog.getByRole("button", { name: "Import 1 row" }));
  assert.equal(await cost.inputValue(), "350");

  await dialog.getByRole("button", { name: "Close", exact: true }).first().click();
  await question.getByRole("button", { name: "Discard changes" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement.textContent.trim()), "Import");
});

test("the question about corrections, asked from the notice on the page, leads back to the list", async () => {
  const { page, dialog, start } = await openImport({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const question = page.getByRole("dialog", { name: "Discard these changes?" });
  const focused = () => page.evaluate(() => document.activeElement.textContent.trim());
  const closeWhileChecking = async (button) => {
    let refuse;
    const refused = new Promise((resolve) => (refuse = resolve));
    await page.route("**/api/portfolio", async (route) => {
      await refused;
      return route.fulfill({ status: 503, json: { error: "Unavailable" } });
    }, { times: 1 });
    await dialog.getByRole("button", { name: button }).click();
    await visible(dialog.getByRole("button", { name: "Checking your portfolio…" }));
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    refuse();
    await page.getByRole("button", { name: "Close this message" }).click();
    await visible(question);
  };

  await start(csv({}, { cost: "60" }));
  await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).first().uncheck();
  await closeWhileChecking("Import 1 row");
  await question.getByRole("button", { name: "Back to the list" }).click();
  await visible(dialog.getByRole("button", { name: "Try again" }));
  assert.equal(await question.count(), 0);
  assert.equal(await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).first().isChecked(), false);
  // The notice is gone, so the focus goes to the button that opened the list at first.
  await page.keyboard.press("Escape");
  await question.getByRole("button", { name: "Discard changes" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await focused(), "Import");

  await start(csv({}, { cost: "60" }));
  await dialog.getByRole("checkbox", { name: "Destined Rivals Booster Box" }).first().uncheck();
  await closeWhileChecking("Import 1 row");
  await question.getByRole("button", { name: "Discard changes" }).click();
  await question.waitFor({ state: "detached" });
  assert.equal(await dialog.count(), 0);
  assert.equal(await focused(), "Import");
});

test("a reload asks while an import runs, on every page of the site, and not after it", async () => {
  const { page, user, dialog, start } = await openImport();
  let answer;
  const wait = new Promise((resolve) => (answer = resolve));
  await page.route("**/api/portfolio/import", async (route) => {
    await wait;
    return route.continue();
  });
  await start(csv({}));
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByText("Importing 0 of 1…"));
  await page.keyboard.press("Escape");
  await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("/prices");

  const asked = [];
  page.on("dialog", (question) => {
    asked.push(question.type());
    return question.dismiss();
  });
  await page.reload({ timeout: 3_000 }).catch(() => {});
  assert.deepEqual(asked, ["beforeunload"]);
  const answered = page.waitForResponse("**/api/portfolio/import");
  answer();
  await answered;
  await page.goBack();
  await visible(page.getByText("Import complete. 1 holding added to your portfolio."));
  await page.reload();
  await visible(page.getByText("Holdings (1)"));
  assert.deepEqual(asked, ["beforeunload"]);
  assert.equal(holdings(user, "product_id"), "1");
});

test("an import goes on when the page is left while the portfolio is still checked", async () => {
  const text = csv({}, { name: "Destined Rivals Elite Trainer Box", cost: "60" });
  /** Comes from another page of the site and presses Import. The check then waits for `answer`. */
  const press = async ({ page, dialog, start }) => {
    await page.goto("/prices");
    await page.getByRole("contentinfo").getByRole("link", { name: "My Portfolio" }).click();
    await page.waitForURL("/portfolio");
    let answer;
    const wait = new Promise((resolve) => (answer = resolve));
    await start(text);
    await visible(dialog.getByRole("button", { name: "Import 2 rows" }));
    await page.waitForLoadState("networkidle");
    await page.route("**/api/portfolio", async (route) => {
      await wait;
      return route.continue().catch(() => {});
    });
    await dialog.getByRole("button", { name: "Import 2 rows" }).click();
    await visible(dialog.getByRole("button", { name: "Checking your portfolio…" }));
    return answer;
  };

  const { page, user, ...rest } = await openImport();
  const answer = await press({ page, ...rest });
  await page.goBack();
  await page.waitForURL("/prices");
  const asked = [];
  page.on("dialog", (question) => {
    asked.push(question.type());
    return question.dismiss();
  });
  await page.reload({ timeout: 3_000 }).catch(() => {});
  assert.deepEqual(asked, ["beforeunload"]);
  const saved = page.waitForResponse("**/api/portfolio/import");
  answer();
  await saved;
  await page.goForward();
  await visible(page.getByText("Import complete. 2 holdings added to your portfolio."));
  await visible(page.getByText("Holdings (2)"));
  assert.equal(holdings(user, "product_id"), "1\n2");

  // The same file again, from another device: nothing is sent, and the page says why.
  const other = await openImport();
  const answerOther = await press(other);
  await other.page.keyboard.press("Escape");
  await other.page.goBack();
  await other.page.waitForURL("/prices");
  app.stack.sql(`insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_currency, purchase_price_native, purchase_date)
    select id, 1, 1, 290, 'CAD', 400, '2025-06-08' from public.portfolios where user_id = '${other.user.id}'`);
  answerOther();
  await other.page.goForward();
  await visible(
    other.page.getByText("Your import stopped early: 0 of 2 rows were saved. The reason: 1 row is in your portfolio by now, so nothing was sent. Import the file again")
  );
  await visible(other.page.getByText("Holdings (1)"));
  assert.equal(holdings(other.user, "product_id"), "1");
});

test("an import that finds the session ended before it starts says that it was not done", async () => {
  const { page, user, dialog, start } = await openImport();
  await start(csv({}, { name: "Destined Rivals Elite Trainer Box", cost: "60" }));
  await visible(dialog.getByRole("button", { name: "Import 2 rows" }));
  await page.waitForLoadState("networkidle");
  app.stack.sql(`delete from auth.sessions where user_id = '${user.id}'`);
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await page.waitForURL(/\/auth\/login\?next=%2Fportfolio/);
  await visible(page.getByText("Your session ended before your import was done. Sign in and import the file again to add what is missing."));
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await visible(page.getByText("Your import stopped early: 0 of 2 rows were saved. Your session had ended. Import the file again"));
  assert.equal(holdings(user, "product_id"), "");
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

test("an import that the end of the session stops says that a part is saved", async () => {
  const { page, user, dialog, start } = await openImport();
  let calls = 0;
  await page.route("**/api/portfolio/import", (route) => {
    calls += 1;
    if (calls === 2) app.stack.sql(`delete from auth.sessions where user_id = '${user.id}'`);
    return route.continue();
  });
  const text = csv(...Array.from({ length: 300 }, (_, i) => ({ cost: String(i + 1) })));
  await start(text);
  await dialog.getByRole("button", { name: "Import 300 rows" }).click();
  await page.waitForURL(/\/auth\/login\?next=%2Fportfolio/);
  await visible(page.getByText("Your session ended before your import was done. Sign in and import the file again to add what is missing."));
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "250");

  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await visible(page.getByText("Your import stopped early: 250 of 300 rows were saved. Your session had ended."));
  await visible(page.getByText("Holdings (250)"));
  // What the notices promise.
  await start(text);
  await dialog.getByRole("button", { name: "Import 50 rows" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  await dialog.getByRole("button", { name: "Done" }).click();
  await visible(page.getByText("Holdings (300)"));
  assert.equal(await page.getByText("Your import stopped early").count(), 0);
});

test("an import that another account stops says that a part may be saved", async () => {
  const { page, user, dialog, start } = await openImport();
  const other = await app.createUser();
  let calls = 0;
  await page.route("**/api/portfolio/import", async (route) => {
    calls += 1;
    if (calls !== 2) return route.continue();
    const headers = { "x-pokefin-request": "1", origin: new URL(page.url()).origin };
    const signedIn = await page.request.post("/api/auth/sign-in", {
      headers,
      data: { email: other.email, password: PASSWORD, captchaToken: `other-${user.id}` },
    });
    assert.equal(signedIn.status(), 200, await signedIn.text());
    // With the cookies as they are now, as the browser would send them.
    const answer = await page.request.post("/api/portfolio/import", {
      headers: { ...headers, "x-pokefin-account": user.id },
      data: route.request().postDataJSON(),
    });
    return route.fulfill({ response: answer });
  });
  await start(csv(...Array.from({ length: 300 }, (_, i) => ({ cost: String(i + 1) }))));
  await dialog.getByRole("button", { name: "Import 300 rows" }).click();
  await visible(page.getByRole("alert").filter({ hasText: "so your import stopped. Any rows saved before that are in the account you started with." }));
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "250");
  assert.equal(holdings(other, "h.id"), "");
  await visible(page.getByText("No holdings yet"));
  // Nothing of the first account is shown to the second.
  assert.equal(await page.getByText("Your import stopped early").count(), 0);
});

test("an import goes on when the page is left, and how it ended is said there", async () => {
  const { page, user, dialog, start } = await openImport();
  let calls = 0;
  let answerSecond;
  let refuseThird;
  const second = new Promise((resolve) => (answerSecond = resolve));
  const third = new Promise((resolve) => (refuseThird = resolve));
  await page.route("**/api/portfolio/import", async (route) => {
    calls += 1;
    if (calls === 2) await second;
    if (calls !== 3) return route.continue();
    await third;
    return route.fulfill({ status: 429, json: { error: "Too many requests", code: "rateLimited" } });
  });
  await start(csv(...Array.from({ length: 600 }, (_, i) => ({ cost: String(i + 1) }))));
  await dialog.getByRole("button", { name: "Import 600 rows" }).click();
  await visible(dialog.getByText("Importing 250 of 600…"));
  await page.keyboard.press("Escape");
  const header = page.getByRole("banner");
  await header.getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("/prices");
  answerSecond();
  await page.goBack();
  const notice = page.getByRole("status").filter({ hasText: /import/i });
  await visible(notice.getByText("Importing 500 of 600… Keep Pokéfin open until it is done."));
  assert.equal(await page.getByRole("button", { name: "Import", exact: true }).isDisabled(), true);
  await header.getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("/prices");
  refuseThird();
  await page.goBack();
  await visible(notice.getByText("Your import stopped early: 500 of 600 rows were saved. The reason: Too many requests."));
  await visible(page.getByText("Holdings (500)"));
  assert.equal(holdings(user, "count(*) over ()").split("\n")[0], "500");
  await page.getByRole("button", { name: "Close this message" }).click();
  assert.equal(await notice.count(), 0);
});

test("a cost of 0 in the file is asked about, and not taken for a gift", async () => {
  const { user, dialog, start } = await openImport();
  await start(csv({}, { name: "Destined Rivals Elite Trainer Box", cost: "0.0000" }));
  await visible(dialog.getByText("The file says the cost is 0. Enter what you paid for one, or 0 for a gift."));
  await visible(dialog.getByRole("button", { name: "Import 1 row" }));
  await dialog.getByRole("group", { name: "1 row has no cost, or a cost of 0. Save it with" }).getByLabel("a cost of 0").check();
  await dialog.getByRole("button", { name: "Import 2 rows" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "concat_ws(' ', product_id, purchase_price_native)"), "1 400\n2 0");
});

test("today's market price says when there is none, and works once the prices load", async () => {
  const { page, user, dialog, start } = await openImport({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const summaries = "**/rpc/get_market_product_summaries*";
  await page.route(summaries, (route) =>
    route.fulfill({ status: 500, json: { code: "57014", message: "canceling statement due to statement timeout" } })
  );
  await start(csv({ cost: "0" }));
  await dialog.getByLabel("today's market price").check();
  await visible(dialog.getByText(/^Today's prices could not be loaded\. To try again, press Back/));
  await visible(dialog.getByText("Today's price could not be loaded. Enter what you paid for one, or 0 for a gift."));
  assert.equal(await dialog.getByRole("button", { name: "Import 0 rows" }).isDisabled(), true);

  await page.unroute(summaries);
  await dialog.getByRole("button", { name: "Back" }).click();
  await dialog.getByRole("button", { name: "Process CSV" }).click();
  await dialog.getByLabel("today's market price").check();
  await dialog.getByRole("button", { name: "Import 1 row" }).click();
  await visible(dialog.getByRole("heading", { name: "Import complete" }));
  assert.equal(holdings(user, "concat_ws(' ', product_id, purchase_price_native)"), "1 745.2");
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
