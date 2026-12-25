// Seller Tools as a shop owner uses it: their own SKUs, their own spreadsheet.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
-- As generate_skus.py writes them: LOT and KOR are not words of a title.
UPDATE public.products SET sku = CASE id WHEN 1 THEN 'SM-LOT-BB' WHEN 2 THEN 'SV-SVI-ETB-KOR' ELSE 'PF-' || id END;
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant, sku) VALUES (1, 3, 90, 'https://example.com/5', 'Cynthia', 'PF-5');
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at) VALUES (5, 90, now() AT TIME ZONE 'utc');
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

// Saved by a spreadsheet set to French (Canada): semicolons, decimal commas
// and the Windows character set.
const SHOP = Buffer.from(
  [
    "Handle;Title;Option1 Name;Option1 Value;Variant SKU;Variant Price;Image Src;Cost per item",
    "dri;Pokémon Destined Rivals;Format;Booster Box;MY-1;1 299,99;1.jpg;690,00",
    "dri;;;Elite Trainer Box;MY-2;250;;200",
    "dri;;;;;;2.jpg;",
    "col;Destined Rivals Premium Collection;Title;Default Title;MY-3;80;;50",
    "jp;Japanese Destined Rivals Booster Box;Title;Default Title;MY-4;200;;150",
    "sku;Loose item;Title;Default Title;pf-4;14,00;;9",
  ].join("\r\n"),
  "latin1"
);
const upload = (page, name, buffer) =>
  page.locator('input[type="file"]').setInputFiles({ name, mimeType: "text/csv", buffer });

test("a shop with its own SKUs gets its products compared, and every row accounted for", async () => {
  const page = await app.newPage();
  await page.goto("/compare");
  await upload(page, "boutique.csv", SHOP);
  const row = (text) => page.getByRole("row").filter({ hasText: text });

  await visible(page.getByText("We read 5 product rows: 3 compared, 1 need your check, 1 not matched to a product."));
  await visible(row("MY-1").getByText("Pokémon Destined Rivals (Booster Box)"));
  await visible(row("MY-1").getByText("C$1,299.99"));
  assert.match(await row("MY-1").innerText(), /Destined Rivals Booster Box, matched by title/);
  assert.match(await row("pf-4").innerText(), /Destined Rivals Booster Pack, matched by SKU/);

  await page.getByRole("button", { name: "See the 2 rows that are not compared" }).click();
  await visible(row("MY-3").getByText(/several versions/));
  await visible(row("MY-4").getByText(/another language/));

  // Two versions fit, so the seller chooses, with the keyboard alone.
  await page.getByRole("button", { name: "Choose product for Destined Rivals Premium Collection" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type("cynthia");
  await visible(page.getByRole("dialog").getByText("1 product found"));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  await page.getByRole("tab", { name: "Price comparison" }).click();
  assert.match(await row("MY-3").innerText(), /\(Cynthia\), chosen by you/);

  // The file, the choice and the settings survive a look at another page.
  await page.getByRole("textbox", { name: "Threshold %" }).fill("70");
  await page.getByRole("link", { name: "Market View" }).first().click();
  await page.waitForURL("**/market");
  await page.goBack();
  await visible(page.getByText("boutique.csv", { exact: true }));
  await visible(row("MY-3"));
  assert.equal(await page.getByRole("textbox", { name: "Threshold %" }).inputValue(), "70");

  // The browser store would keep the shop's costs on the computer.
  const stored = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  assert.ok(!stored.includes("MY-1"), stored);
});

// Three guesses the seller can agree to, a case and sleeves the page warns about.
const DOUBTFUL = Buffer.from(
  [
    "Title,Variant SKU,Variant Price",
    "Destined Rivals Booster Box dented,D-1,700",
    "Destined Rivals ETB dented,D-2,200",
    "Destined Rivals Premium Collection,D-3,80",
    "Destined Rivals Booster Pack dented,D-4,12",
    "Destined Rivals Booster Box Case (6 boxes),D-5,2400",
    "Destined Rivals Elite Trainer Box Card Sleeves,D-6,12",
  ].join("\n")
);

test("many suggestions are accepted and taken back at once, but never a case", async () => {
  const page = await app.newPage();
  await page.goto("/compare");
  await upload(page, "doubtful.csv", DOUBTFUL);
  await page.getByRole("button", { name: "See the 6 rows that are not compared" }).click();
  await page.getByRole("button", { name: "Say yes to all 3 suggestions" }).click();
  await visible(page.getByText("We read 6 product rows: 3 compared, 3 need your check."));
  await visible(page.getByText(/reads like a case or several units/));
  // The button is gone, so the keyboard goes on from the undo.
  assert.equal(await page.evaluate(() => document.activeElement.textContent), "Undo");
  await page.keyboard.press("Enter");
  await visible(page.getByText("We read 6 product rows: 0 compared, 6 need your check."));
  assert.match(await page.evaluate(() => document.activeElement.textContent), /^Say yes to all 3/);
});

test("after a choice the keyboard goes on with the next row", async () => {
  const page = await app.newPage();
  await page.goto("/compare");
  await upload(page, "doubtful.csv", DOUBTFUL);
  await page.getByRole("tab", { name: "Not compared (6)" }).click();
  await page.getByRole("button", { name: "Row", exact: true }).click();
  const focused = () => page.evaluate(() => document.activeElement.getAttribute("aria-label"));
  await page.getByRole("button", { name: "Choose product for Destined Rivals ETB dented" }).focus();
  await page.keyboard.press("Enter");
  await visible(page.getByRole("dialog"));
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(await focused(), "Choose product for Destined Rivals Premium Collection");
  await page.keyboard.press("Tab");
  assert.match(await focused(), /^Yes, compare it: Destined Rivals Booster Pack dented/);
  await page.keyboard.press("Enter");
  await visible(page.getByRole("tab", { name: "Not compared (4)" }));
  assert.match(await focused(), /^Yes, compare it: Destined Rivals Booster Box Case/);
});

test("the shop's file and costs are gone after signing out", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"));
  await page.getByRole("link", { name: "Seller Tools" }).first().click();
  await page.waitForURL("**/compare");
  await upload(page, "costs.csv", SHOP);
  await visible(page.getByText("costs.csv", { exact: true }));
  await page.getByRole("link", { name: "Market View" }).first().click();
  await page.waitForURL("**/market");
  await page.getByRole("button", { name: new RegExp(user.username) }).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  // Signing out leads to the home page. A click before that would be overruled.
  await page.waitForURL("/");
  await page.getByRole("link", { name: "Seller Tools" }).first().click();
  await visible(page.getByText("Choose products_export.csv"));
  assert.equal(await page.getByText("MY-1").count(), 0);
});

test("a file uploaded before signing in is gone after signing out on another page", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.goto("/compare");
  await upload(page, "costs.csv", SHOP);
  await visible(page.getByText("costs.csv", { exact: true }));
  await page.getByRole("link", { name: "Sign In" }).first().click();
  await page.waitForURL("**/auth/login**");
  // Not page.signIn(): it loads the page again, which empties the tab's memory.
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/auth"));
  await page.getByRole("link", { name: "Seller Tools" }).first().click();
  await visible(page.getByText("costs.csv", { exact: true }));
  await page.getByRole("link", { name: "Market View" }).first().click();
  await page.waitForURL("**/market");
  await page.getByRole("button", { name: new RegExp(user.username) }).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await page.waitForURL("/");
  await page.getByRole("link", { name: "Seller Tools" }).first().click();
  await visible(page.getByText("Choose products_export.csv"));
  assert.equal(await page.getByText("MY-1").count(), 0);
});

// The shop copied our SKU of the box onto every option of the listing.
test("our SKU on a loose pack or two boxes is a question, not a comparison", async () => {
  const page = await app.newPage();
  await page.goto("/compare");
  await upload(page, "options.csv", Buffer.from(
    [
      "Handle,Title,Option1 Value,Variant SKU,Variant Price",
      "dri,Destined Rivals Booster Box,Box,SM-LOT-BB,745",
      "dri,,Single Pack,SM-LOT-BB,9.99",
      "dri,,2 Boxes,SM-LOT-BB,980",
      "dri,,Nine Boxes,SM-LOT-BB,4400",
      "dri,,½ Box,SM-LOT-BB,260",
      "dri,,日本語,SM-LOT-BB,120",
    ].join("\n")
  ));
  await visible(page.getByText("We read 6 product rows: 1 compared, 5 need your check."));
  await page.getByRole("tab", { name: "Not compared (5)" }).click();
  await visible(page.getByText('but the title also says "2 Boxes".'));
  await visible(page.getByText('but the title also says "Nine Boxes".'));
  await visible(page.getByText(/reads like a part of a unit/));
  await visible(page.getByText(/names another language/));
  assert.equal(await page.getByRole("button", { name: /^Say yes to/ }).count(), 0);
});

test("the SKU list opens in a spreadsheet and matches on its own", async () => {
  const page = await app.newPage();
  await page.goto("/compare", { waitUntil: "networkidle" });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download our SKU list (CSV)" }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "pokefin-skus.csv");
  const text = readFileSync(await file.path(), "utf8");
  assert.match(text, /^\uFEFFSKU,Product,Set,/);
  assert.match(text, /PF-3,Destined Rivals Premium Collection \(Kangaskhan\),Destined Rivals,DRI,.*\/product\/3/);

  const skus = text.trim().split("\r\n").slice(1).map((line) => line.split(",")[0]);
  await upload(page, "own.csv", Buffer.from(["Variant SKU,Variant Price", ...skus.map((s) => `${s},10`)].join("\n")));
  await visible(page.getByText("We read 5 product rows: 5 compared."));
});

test("on a phone the prices are a sideways swipe away, and the page says so", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto("/compare");
  await upload(page, "boutique.csv", SHOP);
  await visible(page.getByText("Swipe the table sideways to see every column."));
  const status = page.getByRole("columnheader", { name: "Status" });
  await status.scrollIntoViewIfNeeded();
  const box = await status.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box));
  // The table moves, not the page.
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
});
