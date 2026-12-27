// Keyboard and focus behaviour that only a real browser has: the modal top
// layer, the tab order, scrolling behind a dialog and layout.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

// A result list longer than its box. Product 1 keeps no variant, as the CSV
// import expects.
const LONG_LIST = `
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant)
  SELECT 1, 3, 20 + n, 'https://example.com/stamped-' || n, 'Stamped ' || n FROM generate_series(1, 12) n;`;

const COLLECTR_CSV = [
  "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes",
  "Sealed Product,Pokemon,Destined Rivals,Destined Rivals Booster Box ,,,Normal,Ungraded,Near Mint,352.0680,10,538.64,0,false,2025-06-08,",
].join("\n");

let app;
before(async () => {
  app = await startApp({ seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8") + LONG_LIST });
}, { timeout: 180_000 });
after(() => app?.stop());

/** A signed-in visitor on /portfolio with `holdings` holdings of product 1. */
async function openPortfolio({ holdings = 0, ...contextOptions } = {}) {
  const user = await app.createUser();
  if (holdings > 0) {
    app.stack.sql(
      `insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
       select p.id, 1, n, 100, current_date - n from public.portfolios p, generate_series(1, ${holdings}) n
       where p.user_id = '${user.id}'`
    );
  }
  const page = await app.newPage(contextOptions);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText(holdings ? `Holdings (${holdings})` : "No holdings yet"));
  return { page, user };
}

const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
const waitForFocus = async (page, locator, what) => {
  for (let i = 0; i < 50; i += 1) {
    if (await focused(locator)) return;
    await page.waitForTimeout(20);
  }
  assert.fail(`${what} does not have focus`);
};

test("a holding can be added with the keyboard alone", async () => {
  const { page, user } = await openPortfolio();
  const opener = page.getByRole("button", { name: "Add Holding" });
  await opener.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Add Holding" });
  const product = dialog.getByRole("combobox", { name: "Product" });
  await waitForFocus(page, product, "the product field");

  // Tab never reaches the page behind. It may leave for the browser's own
  // controls, where document.activeElement is <body>.
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press("Tab");
    const outside = await page.evaluate(() => {
      const el = document.activeElement;
      return el === document.body || el.closest("dialog") ? null : el.outerHTML.slice(0, 200);
    });
    assert.equal(outside, null);
  }

  await product.focus();
  await page.keyboard.type("kanga");
  await visible(dialog.getByRole("option", { name: /Kangaskhan/ }));
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await waitForFocus(page, dialog.getByRole("button", { name: /^Clear selected product/ }), "the clear button");
  assert.equal(await dialog.getByLabel("Price Each (CAD)").inputValue(), "82.80");
  await dialog.getByLabel("Quantity").focus();
  await page.keyboard.press("Enter");
  await visible(page.getByText("Holdings (1)"));
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(
    app.stack.sql(`select product_id || ':' || quantity from public.portfolio_holdings h
                   join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${user.id}'`),
    "3:1"
  );
});

test("Escape closes the product list first, then the dialog, and focus returns to the opener", async () => {
  const { page } = await openPortfolio({ holdings: 1 });
  const dialog = page.getByRole("dialog");

  await page.getByRole("button", { name: "Add Holding" }).press("Enter");
  await waitForFocus(page, dialog.getByRole("combobox"), "the product field");
  await page.keyboard.type("stamped");
  await visible(dialog.getByRole("listbox"));
  await page.keyboard.press("Escape");
  await dialog.getByRole("listbox").waitFor({ state: "detached" });
  await visible(dialog);
  await page.keyboard.press("Escape"); // clears the text
  assert.equal(await dialog.getByRole("combobox").inputValue(), "");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitForFocus(page, page.getByRole("button", { name: "Add Holding" }), "Add Holding");

  const edit = page.getByRole("button", { name: /^Edit \d+ × Destined Rivals/ });
  await edit.press("Enter");
  await waitForFocus(page, dialog.getByLabel("Quantity"), "the quantity field");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitForFocus(page, edit, "the card's Edit button");

  const importButton = page.getByRole("button", { name: "Import", exact: true });
  await importButton.press("Enter");
  await waitForFocus(page, dialog.getByRole("button", { name: "Click to upload CSV file" }), "the upload button");
  await dialog.getByLabel("Collectr CSV content").fill("a,b");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitForFocus(page, importButton, "Import");
  await importButton.press("Enter");
  assert.equal(await dialog.getByLabel("Collectr CSV content").inputValue(), "");
});

test("the page behind a dialog cannot scroll, and only a click on the backdrop itself closes it", async () => {
  const { page } = await openPortfolio({ holdings: 8 });
  await page.getByRole("button", { name: "Add Holding" }).click();
  const dialog = page.getByRole("dialog");
  await visible(dialog);
  const box = await dialog.boundingBox();
  const view = page.viewportSize();
  // The page keeps the width of its scroll bar while a dialog is open.
  const width = await page.evaluate(() => document.documentElement.getBoundingClientRect().width);
  assert.ok(Math.abs(box.x + box.width / 2 - width / 2) < 2, "centred horizontally");
  assert.ok(Math.abs(box.y + box.height / 2 - view.height / 2) < 2, "centred vertically");

  await page.mouse.move(20, view.height / 2);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.scrollY), 0);

  // Selecting text and letting go outside the panel keeps the form.
  const notes = dialog.getByLabel("Notes (optional)");
  await notes.fill("from a local store");
  const field = await notes.boundingBox();
  await page.mouse.move(field.x + 60, field.y + 12);
  await page.mouse.down();
  await page.mouse.move(10, field.y + 12, { steps: 4 });
  await page.mouse.up();
  assert.equal(await notes.inputValue(), "from a local store");

  await page.mouse.click(10, 10);
  await dialog.waitFor({ state: "detached" });
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(() => window.scrollY > 0);
});

test("an import closed with Escape instead of Done still shows the new holdings", async () => {
  const { page } = await openPortfolio();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  await page.getByLabel("Collectr CSV content").fill(COLLECTR_CSV);
  await page.getByRole("button", { name: "Process CSV" }).click();
  await visible(page.getByRole("checkbox", { name: "Destined Rivals Booster Box" }));
  await page.getByRole("button", { name: "Import 1 row" }).click();
  await visible(page.getByText("Import complete"));
  await page.keyboard.press("Escape");
  await visible(page.getByText("Holdings (1)"));
});

test("deleting a holding asks in a dialog that names it, and focus stays on the page", async () => {
  const { page, user } = await openPortfolio({ holdings: 2 });
  const count = () => app.stack.sql(
    `select count(*) from public.portfolio_holdings h join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${user.id}'`
  );
  const dialog = page.getByRole("dialog", { name: "Delete this holding?" });
  const cancel = dialog.getByRole("button", { name: "Cancel" });
  const trash = page.getByRole("button", { name: /^Delete \d+ × Destined Rivals/ }).first();

  await trash.press("Enter");
  await waitForFocus(page, cancel, "Cancel");
  await visible(dialog.getByText(/^\d+ × Destined Rivals Booster Box, bought \w+ \d+, \d+, will be removed from your portfolio\./));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });
  await waitForFocus(page, trash, "the card's Delete button");
  assert.equal(count(), "2");

  // The server fails once: the dialog says so and stays usable.
  await page.route("**/api/portfolio/holdings/*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }), { times: 1 });
  await trash.press("Enter");
  const confirm = dialog.getByRole("button", { name: "Delete holding" });
  await confirm.press("Enter");
  await visible(dialog.getByText("We couldn't delete this holding. Please try again."));
  assert.equal(count(), "2");
  // Enter tries again at once: the button did not lose the focus.
  await waitForFocus(page, confirm, "Delete holding");
  await page.keyboard.press("Enter");
  await visible(page.getByText("Holdings (1)"));
  assert.equal(count(), "1");
  // Its Delete button is gone, so the focus moves to the holding next to it, and to a control that is always there after the last one.
  await waitForFocus(page, page.getByRole("button", { name: /^Edit \d+ ×/ }), "the other card's Edit button");
  await trash.press("Enter");
  await confirm.press("Enter");
  await visible(page.getByText("No holdings yet"));
  await waitForFocus(page, page.getByRole("button", { name: "Add Holding" }), "Add Holding");
});

test("deleting a holding far down the list leaves the visitor at that place", async () => {
  const { page } = await openPortfolio({ holdings: 12, viewport: { width: 390, height: 844 } });
  for (const [quantity, next] of [[8, 9], [12, 11]]) {
    await page.getByRole("button", { name: `Delete ${quantity} ×` }).click();
    await page.getByRole("button", { name: "Delete holding" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    const edit = page.getByRole("button", { name: `Edit ${next} ×` });
    await waitForFocus(page, edit, `the Edit button of ${next}`);
    const { y } = await edit.boundingBox();
    assert.ok(y > 64 && y < 844, `${next} at ${y}`);
  }
});

test("an edit that moves the holding in the list takes the visitor along", async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    const { page } = await openPortfolio({ holdings: 20, viewport });
    await page.getByRole("button", { name: "Edit 17 ×" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Holding" });
    // Newest first: from the 17th place to the top.
    await dialog.getByLabel("Purchase Date").fill(new Date().toISOString().slice(0, 10));
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await dialog.waitFor({ state: "detached" });
    const edit = page.locator("[id^='holding-']").first().getByRole("button", { name: "Edit 17 ×" });
    await waitForFocus(page, edit, "the Edit button of the holding that moved");
    const { y } = await edit.boundingBox();
    assert.ok(y > 64 && y < viewport.height, `${viewport.width} px: at ${y}`);
  }
});

test("what the keyboard focuses is never behind a notice that stays in sight", async () => {
  const { page } = await openPortfolio({ holdings: 12, viewport: { width: 390, height: 844 } });
  await page.route("**/api/portfolio/holdings/*", (route) => route.fulfill({ status: 503, json: { error: "Service temporarily unavailable. Please try again." } }));
  for (const quantity of [11, 12]) {
    await page.getByRole("button", { name: `Edit ${quantity} ×` }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Holding" });
    await dialog.getByLabel("Quantity").fill("99");
    // Closed before the answer.
    await dialog.getByRole("button", { name: "Save Changes" }).evaluate((save) => {
      save.click();
      document.querySelector("dialog [aria-label='Close']").click();
    });
    await visible(page.getByRole("alert").filter({ hasText: `not saved: ${quantity} ×` }));
  }
  await page.getByRole("button", { name: "Delete 12 ×" }).focus();
  const covered = [];
  for (let i = 0; i < 36; i += 1) {
    await page.keyboard.press("Shift+Tab");
    covered.push(...await page.evaluate(() => {
      const el = document.activeElement;
      const notices = document.querySelector("main .sticky");
      return el.getBoundingClientRect().top < notices.getBoundingClientRect().bottom ? [el.getAttribute("aria-label") ?? el.textContent] : [];
    }));
  }
  // Still in the list: 3 controls on each card.
  assert.ok(await page.evaluate(() => window.scrollY) > 500);
  assert.deepEqual(covered, []);
});

test("the holdings stay where they are when a notice comes or goes, also in Safari", async () => {
  const { page } = await openPortfolio({ holdings: 12, viewport: { width: 390, height: 844 } });
  // Safari does not make up for what is added above.
  await page.evaluate(() => {
    CSS.supports = () => false;
    document.body.style.overflowAnchor = "none";
  });
  // This browser hides its scroll bars, but keeps their width free while a
  // dialog is open. A phone has none, and elsewhere the page keeps its width.
  await page.addStyleTag({ content: "html:has(dialog[open]) { scrollbar-gutter: auto !important; }" });
  let answer;
  await page.route("**/api/portfolio/holdings/*", async (route) => {
    await new Promise((resolve) => (answer = resolve));
    await route.fulfill({ status: 503, json: { error: "Service temporarily unavailable. Please try again." } });
  });
  const place = async () => Math.round((await page.getByRole("button", { name: "Delete 9 ×" }).boundingBox()).y);
  const notices = page.getByRole("alert").filter({ hasText: "not saved" });
  const failToSave = async (quantity, count) => {
    await page.getByRole("button", { name: `Edit ${quantity} ×` }).click();
    const dialog = page.getByRole("dialog", { name: "Edit Holding" });
    await dialog.getByLabel("Quantity").fill("99");
    answer = null;
    await dialog.getByRole("button", { name: "Save Changes" }).click();
    await dialog.getByText("Close", { exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    const before = await place();
    while (!answer) await page.waitForTimeout(20);
    answer();
    await visible(notices.nth(count - 1));
    assert.equal(await place(), before, `${count} notices`);
  };
  await failToSave(9, 1);
  await failToSave(8, 2);
  const before = await place();
  for (const left of [1, 0]) {
    await page.getByRole("button", { name: "Close this message" }).first().click();
    await page.waitForFunction((count) => document.querySelectorAll("main .sticky [role=alert]").length === count, left);
    // A second click on the same spot counts only after half a second.
    await page.waitForTimeout(600);
    assert.equal(await place(), before, `${left} left`);
  }
  // "Open the form" takes its notice away, and the other one stays (notices-safari).
  await failToSave(9, 1);
  await failToSave(8, 2);
  for (const left of [1, 0]) {
    const before = await place();
    await page.getByRole("button", { name: "Open the form" }).first().click();
    const form = page.getByRole("dialog", { name: "Edit Holding" });
    await visible(form);
    await page.waitForTimeout(600);
    assert.equal(await notices.count(), left);
    assert.equal(await place(), before, `the form is open, ${left} left`);
    await page.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    assert.equal(await place(), before, `the form is closed, ${left} left`);
  }
  // At the top of the page the notice is what the visitor should see first.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Edit 9 ×" }).evaluate((button) => button.click());
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  await dialog.getByLabel("Quantity").fill("99");
  answer = null;
  await dialog.getByRole("button", { name: "Save Changes" }).evaluate((save) => {
    save.click();
    document.querySelector("dialog [aria-label='Close']").click();
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  while (!answer) await page.waitForTimeout(20);
  answer();
  await visible(notices.first());
  assert.equal(await page.evaluate(() => window.scrollY), 0);
});

test("a form that failed to save keeps the focus on its button", async () => {
  const { page } = await openPortfolio({ holdings: 1 });
  await page.route("**/api/portfolio/holdings/*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }), { times: 1 });
  await page.getByRole("button", { name: /^Edit \d+ × Destined Rivals/ }).press("Enter");
  const dialog = page.getByRole("dialog", { name: "Edit Holding" });
  await dialog.getByLabel("Quantity").fill("7");
  const save = dialog.getByRole("button", { name: "Save Changes" });
  await save.press("Enter");
  await visible(dialog.getByRole("alert"));
  await waitForFocus(page, save, "Save Changes");
  await page.keyboard.press("Enter");
  await visible(page.getByText("Qty: 7"));
});

test("a failed product search says so and can be repeated", async () => {
  const { page } = await openPortfolio();
  await page.getByRole("button", { name: "Add Holding" }).click();
  const dialog = page.getByRole("dialog", { name: "Add Holding" });
  const products = (url) => url.pathname === "/rest/v1/products";
  const status = { code: "57014", message: "canceling statement due to statement timeout" };
  await page.route(products, (route) => route.fulfill({ status: 500, json: status }));
  await dialog.getByRole("combobox").fill("destined");
  await visible(dialog.getByText("Search failed. Please try again.", { exact: true }));
  assert.equal(await dialog.getByText("No products found").count(), 0);
  await page.unroute(products);
  await dialog.getByRole("combobox").press("Enter");
  await visible(dialog.getByRole("option", { name: /Destined Rivals - Booster Box/ }).first());
});

test("a deletion that is still running cannot be dismissed", async () => {
  const { page } = await openPortfolio({ holdings: 1 });
  let answer;
  await page.route("**/api/portfolio/holdings/*", async (route) => {
    await new Promise((resolve) => { answer = resolve; });
    await route.continue();
  });
  await page.getByRole("button", { name: /^Delete \d+ × Destined Rivals/ }).click();
  const dialog = page.getByRole("dialog", { name: "Delete this holding?" });
  await dialog.getByRole("button", { name: "Delete holding" }).click();
  await visible(dialog.getByRole("button", { name: "Deleting…" }));
  // Browsers let a second Escape close a dialog that refused the first.
  for (let i = 0; i < 3; i += 1) await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await visible(dialog.getByRole("button", { name: "Deleting…" }));
  answer();
  await visible(page.getByText("No holdings yet"));
  assert.equal(await dialog.count(), 0);
});

test("account deletion needs the word DELETE, and letting go outside the dialog keeps it open", async () => {
  const { page, user } = await openPortfolio();
  await page.goto("/account");
  const opener = page.getByRole("button", { name: "Delete Account" });
  await opener.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });
  const word = dialog.getByLabel("Type DELETE to confirm");
  const confirm = dialog.getByRole("button", { name: "Delete account" });
  await waitForFocus(page, word, "the confirmation field");

  await page.keyboard.type("delet");
  assert.equal(await confirm.isDisabled(), true);
  // In capitals or not.
  for (const text of ["delete", "DELETE"]) {
    await word.fill(text);
    assert.equal(await confirm.isEnabled(), true, text);
  }

  const field = await word.boundingBox();
  await page.mouse.move(field.x + 60, field.y + 12);
  await page.mouse.down();
  await page.mouse.move(5, field.y + 12, { steps: 4 });
  await page.mouse.up();
  assert.equal(await word.inputValue(), "DELETE");

  await page.mouse.click(5, 5);
  await dialog.waitFor({ state: "detached" });
  await waitForFocus(page, opener, "Delete Account");
  await opener.press("Enter");
  assert.equal(await word.inputValue(), "");

  await page.route("**/api/account/delete", (route) => route.fulfill({ status: 500, json: { error: "boom" } }));
  await word.fill("DELETE");
  await confirm.press("Enter");
  await visible(dialog.getByRole("alert"));
  await waitForFocus(page, confirm, "Delete account");
  assert.equal(app.stack.sql(`select count(*) from auth.users where id = '${user.id}'`), "1");
});

test("each page shows one store block at most, below its content", async () => {
  const page = await app.newPage({ viewport: { width: 360, height: 640 } });
  for (const path of ["/", "/prices", "/market", "/analytics", "/box-calculator", "/product/1"]) {
    await page.goto(path, { waitUntil: "networkidle" });
    const promo = page.getByRole("complementary", { name: "Partner store" });
    assert.equal(await promo.count(), 1, path);
    // Nothing of the page's own content comes after it.
    assert.equal(await promo.evaluate((el) => el === el.closest("main").lastElementChild), true, path);
    assert.equal(await page.locator("main").getByRole("link", { name: /CardRink|Visit Store/ }).count(), 1, path);
  }
  await page.goto("/market");
  const top = async (locator) => (await locator.boundingBox()).y;
  assert.ok(
    (await top(page.getByRole("table"))) < (await top(page.getByRole("complementary", { name: "Partner store" })))
  );
});

test("a browser that blocks site data can still open the price pages", async () => {
  const page = await app.newPage();
  await page.addInitScript(() => {
    for (const name of ["sessionStorage", "localStorage"]) {
      Object.defineProperty(window, name, { get() { throw new DOMException("blocked", "SecurityError"); } });
    }
    // Firefox, when all cookies are blocked.
    window.BroadcastChannel = class { constructor() { throw new DOMException("blocked", "SecurityError"); } };
  });
  for (const path of ["/prices", "/market"]) {
    await page.goto(path, { waitUntil: "networkidle" });
    await visible(page.getByText(/^Found \d+ products$/));
    assert.equal(await page.getByText("Something went wrong").count(), 0, path);
  }
  await page.goto("/box-calculator", { waitUntil: "networkidle" });
  await visible(page.getByRole("heading", { level: 1 }));
  await visible(page.locator("header").getByRole("link", { name: "Sign In" }));
});

test("dismissing the file picker keeps the import dialog and the pasted text", async () => {
  const { page } = await openPortfolio();
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import from Collectr" });
  await dialog.getByLabel("Collectr CSV content").fill("my pasted text");
  await page.evaluate(() => {
    document.addEventListener("cancel", (e) => (window.cancelled = e.target.type), true);
  });
  // The browser answers the picker with Cancel, as a visitor would.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.enable");
  await cdp.send("Page.setInterceptFileChooserDialog", { enabled: true, cancel: true });
  await dialog.getByRole("button", { name: "Click to upload CSV file" }).click();
  await page.waitForFunction(() => window.cancelled === "file");
  await page.waitForTimeout(100);
  await visible(dialog);
  assert.equal(await dialog.getByLabel("Collectr CSV content").inputValue(), "my pasted text");
});

test("a corrected file can be chosen again under the same name", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "pokefin-e2e-"));
  try {
    const file = path.join(dir, "export.csv");
    const choose = async (page, control) => {
      const chooser = page.waitForEvent("filechooser");
      await control.click();
      await (await chooser).setFiles(file);
    };

    const { page } = await openPortfolio();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const upload = page.getByRole("button", { name: "Click to upload CSV file" });
    writeFileSync(file, "Name\nnothing useful\n");
    await choose(page, upload);
    await visible(page.getByText(/^We can't read this file\./));
    writeFileSync(file, COLLECTR_CSV);
    await choose(page, upload);
    await visible(page.getByRole("checkbox", { name: "Destined Rivals Booster Box" }));

    await page.goto("/compare", { waitUntil: "networkidle" });
    const shopify = page.getByText("Upload Shopify CSV", { exact: true });
    writeFileSync(file, "Name\nnothing useful\n");
    await choose(page, shopify);
    await visible(page.getByText(/^Missing required columns/));
    writeFileSync(file, "Handle,Title,Variant SKU,Variant Price\nbox,Box,SKU-1,100\n");
    await choose(page, shopify);
    await visible(page.getByText("export.csv", { exact: true }));
    assert.equal(await page.getByText(/^Missing required columns/).count(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("on a phone the dialogs fit and every search result can be reached", async () => {
  const { page } = await openPortfolio({ holdings: 1, viewport: { width: 375, height: 500 }, isMobile: true, hasTouch: true });
  const dialog = page.getByRole("dialog");
  const close = dialog.getByRole("button", { name: "Close" });
  for (const open of [
    page.getByRole("button", { name: "Add Holding" }),
    page.getByRole("button", { name: /^Edit / }),
    page.getByRole("button", { name: "Import", exact: true }),
  ]) {
    await open.click();
    const box = await dialog.boundingBox();
    assert.deepEqual([box.x, box.width], [16, 343]);
    assert.ok(box.y >= 16 && box.y + box.height <= 500 - 16, `dialog fits: ${JSON.stringify(box)}`);
    const x = await close.boundingBox();
    assert.ok(x.width >= 24 && x.height >= 24, "the close button is large enough");
    await close.click();
    await dialog.waitFor({ state: "detached" });
  }

  await page.getByRole("button", { name: "Add Holding" }).click();
  await dialog.getByRole("combobox").fill("stamped");
  await visible(dialog.getByRole("option").first());
  assert.equal(await dialog.getByRole("option").count(), 12);
  const last = dialog.getByRole("option").last();
  await last.scrollIntoViewIfNeeded();
  await last.click(); // Playwright refuses if something covers or clips it
  await visible(dialog.getByRole("button", { name: /^Clear selected product/ }));

  const [edit, del] = await Promise.all(
    [/^Edit /, /^Delete /].map((name) => page.getByRole("button", { name, includeHidden: true }).boundingBox())
  );
  assert.deepEqual([edit.width, edit.height, del.width, del.height], [32, 32, 32, 32]);
  assert.equal(del.y - (edit.y + edit.height), 8);
});

test("on a phone the import's error is visible without scrolling", async () => {
  const { page } = await openPortfolio({ viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
  await page.getByRole("button", { name: "Import", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Import from Collectr" });
  await dialog.getByLabel("Collectr CSV content").fill("a,b\nc,d");
  await dialog.getByRole("button", { name: "Process CSV" }).click();
  const alert = dialog.getByRole("alert");
  await visible(alert);
  const covered = () => alert.evaluate((el) => {
    const { left, top, bottom } = el.getBoundingClientRect();
    return [top + 2, bottom - 2].some((y) => !el.contains(document.elementFromPoint(left + 12, y)));
  });
  for (let i = 0; i < 50 && (await covered()); i += 1) await page.waitForTimeout(20);
  assert.equal(await covered(), false);
});

test("no page scrolls sideways on the narrowest phones", async () => {
  const { page } = await openPortfolio({ holdings: 1, viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true });
  for (const path of ["/", "/prices", "/market", "/analytics", "/compare", "/box-calculator", "/product/1", "/product/99999", "/portfolio", "/account", "/privacy", "/nope"]) {
    await page.goto(path, { waitUntil: "networkidle" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, path);
  }
});

// Safari's "aA" menu, and the text scaling of Chrome for Android.
const enlargeText = (page, percent) =>
  page.addInitScript((size) =>
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = `html { -webkit-text-size-adjust: ${size}% !important }`;
      document.head.append(style);
    }), percent);
async function pageWithLargeText(percent, viewport) {
  const page = await app.newPage({ viewport, isMobile: true, hasTouch: true });
  await enlargeText(page, percent);
  await page.goto("/prices");
  return page;
}

test("with text at twice its size, the menu button stays on the screen of a phone", async () => {
  for (const width of [360, 390]) {
    const page = await pageWithLargeText(200, { width, height: 844 });
    const right = (locator) => locator.evaluate((el) => Math.round(el.getBoundingClientRect().right));
    const menu = page.getByRole("button", { name: "Open main menu" });
    await visible(menu);
    assert.ok((await right(menu)) <= width, `${await right(menu)} of ${width}`);
    // The name of the site gives way. The link keeps it for a screen reader.
    await visible(page.getByRole("banner").getByRole("link", { name: "Pokéfin" }));
  }
});

test("with large text on a tablet, the links in the header do not cover the currency and the account", async () => {
  for (const [width, percent] of [[1024, 125], [1024, 150], [1024, 200], [1180, 175], [1180, 200], [1366, 200]]) {
    const page = await pageWithLargeText(percent, { width, height: 820 });
    const header = page.getByRole("banner");
    const last = await header.getByRole("link", { name: "Box Calculator" }).boundingBox();
    for (const control of [
      header.getByRole("button", { name: "USD" }),
      header.getByRole("button", { name: "CAD" }),
      header.getByRole("link", { name: "Sign In" }),
      header.getByRole("link", { name: "Sign Up" }),
    ]) {
      await visible(control);
      const box = await control.boundingBox();
      assert.ok(box.x >= last.x + last.width, `${width} px, ${percent}%: ${JSON.stringify({ box, last })}`);
    }
    // The name of the site gives way before the page gets wider than the screen.
    if (percent === 125) assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await header.getByRole("button", { name: "USD" }).tap(); // Playwright refuses if something covers it
    await visible(header.getByRole("button", { name: "USD", pressed: true }));
    assert.equal(new URL(page.url()).pathname, "/prices");
  }
});

test("with text at twice its size, a saved recipe does not make the Box Calculator wider than a phone", async () => {
  const user = await app.createUser();
  const page = await app.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.signIn(user.email);
  await page.waitForURL("/");
  await enlargeText(page, 200);
  await page.goto("/box-calculator");
  await page.getByLabel("Recipe name").fill("Mine alone");
  await page.locator("select").first().selectOption({ index: 1 });
  await page.getByRole("button", { name: "Add Packs" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).tap();
  const share = page.getByRole("button", { name: "Make shareable" });
  await visible(share);
  for (const width of [360, 390, 412]) {
    await page.setViewportSize({ width, height: 844 });
    const { x, width: wide } = await share.boundingBox();
    // The card ends 12 px before the edge of the screen, and its content 20 px before that.
    assert.ok(x + wide <= width - 32, `${width} px: ends at ${x + wide}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
});

test("at the normal text size the header shows the name of the site", async () => {
  const page = await app.newPage();
  await page.goto("/prices");
  const link = page.getByRole("banner").getByRole("link", { name: "Pokéfin" });
  for (const width of [320, 390, 1023, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const [outer, name] = [await link.boundingBox(), await link.getByText("Pokéfin").last().boundingBox()];
    const inside = name.y + name.height <= outer.y + outer.height && name.x + name.width <= outer.x + outer.width + 1;
    assert.ok(inside, `${width} px: ${JSON.stringify({ outer, name })}`);
  }
});

test("the currency symbol does not touch the amount in the Box Calculator", async () => {
  const page = await app.newPage();
  await page.goto("/box-calculator");
  for (const currency of ["CAD", "USD"]) {
    await page.getByRole("button", { name: currency }).click();
    for (const name of [`Promo / Extras Value (${currency})`, `Retail / Sticker Price (${currency})`]) {
      const gap = await page.getByLabel(name).evaluate((input) => {
        const symbol = input.previousElementSibling.getBoundingClientRect();
        return input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft) - symbol.right;
      });
      assert.ok(gap >= 2 && gap < 16, `${name}: ${gap} px`);
    }
  }
});

test("on a phone a pack's price is not covered by its quantity buttons", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto("/box-calculator");
  const sets = page.getByRole("combobox", { name: "Booster pack set" });
  const option = sets.locator("option").filter({ hasText: "Destined Rivals" });
  await sets.selectOption(await option.getAttribute("value"));
  await page.getByRole("button", { name: "Add Packs" }).click();
  for (const width of [320, 360, 390, 700]) {
    await page.setViewportSize({ width, height: 844 });
    const price = await page.getByText(/^C\$[\d.]+\/pack$/).boundingBox();
    const minus = await page.getByRole("button", { name: "Decrease Destined Rivals quantity" }).boundingBox();
    const apart = price.x + price.width <= minus.x || price.y + price.height <= minus.y;
    assert.ok(apart, `${width} px: ${JSON.stringify({ price, minus })}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }
});

test("every visible form field on the site has a label", async () => {
  const { page } = await openPortfolio();
  for (const path of ["/", "/prices", "/market", "/box-calculator", "/compare", "/account", "/portfolio", "/nope"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll("input, select, textarea")]
        .filter((el) => el.checkVisibility({ visibilityProperty: true }))
        .filter((el) => !el.labels?.length && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby"))
        .map((el) => el.outerHTML.slice(0, 200))
    );
    assert.deepEqual(unnamed, [], path);
  }
  await page.goto("/prices");
  await page.getByText("Generation", { exact: true }).click();
  await waitForFocus(page, page.getByRole("combobox", { name: "Generation" }), "the generation filter");
});

test("Tab never lands on the hidden scroll-to-top button", async () => {
  const page = await app.newPage();
  await page.goto("/prices");
  const top = page.getByRole("button", { name: "Scroll to top", includeHidden: true });
  await top.evaluate((el) => el.focus());
  assert.equal(await focused(top), false);
});

test("the analytics column definitions open without a mouse", async () => {
  const page = await app.newPage();
  await page.goto("/analytics");
  const summary = page.getByText("What do these columns mean?");
  const definition = page.getByRole("definition").filter({ hasText: "Average 30-day return across products." });
  assert.equal(await definition.isVisible(), false);
  await summary.focus();
  await page.keyboard.press("Enter");
  await visible(definition);
  assert.equal(await page.getByRole("definition").count(), 19);
  assert.equal(await page.locator("thead [tabindex]").count(), 0);

  // Most columns are off screen on a phone; the arrow keys bring them in.
  await page.setViewportSize({ width: 375, height: 700 });
  const table = page.getByRole("region", { name: "All Set Metrics" });
  await table.focus();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction((el) => el.scrollLeft > 0, await table.elementHandle());
});

test("Tab goes to the first set of the full table, and coming back to it moves nothing", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 700 } });
  await page.goto("/analytics", { waitUntil: "networkidle" });
  const table = page.getByRole("region", { name: "All Set Metrics" });
  const top = page.getByRole("region", { name: /^Top 10/ });
  // As many sets as in production: the full table starts below the window.
  for (const [region, rows] of [[top, 9], [table, 70]]) {
    await region.locator("tbody").evaluate((body, count) => {
      for (let i = 0; i < count; i += 1) body.append(body.rows[0].cloneNode(true));
    }, rows);
  }
  const scrollY = () => page.evaluate(() => window.scrollY);
  const settle = () => page.waitForTimeout(100);
  await top.focus();
  await page.keyboard.press("Tab");
  await waitForFocus(page, table, "the full table");
  await settle();
  const header = await page.getByRole("banner").boundingBox();
  const head = await table.locator("thead th").first().boundingBox();
  const firstRow = await table.locator("tbody tr").first().boundingBox();
  assert.ok(head.y >= header.y + header.height, JSON.stringify({ header, head }));
  assert.ok(firstRow.y >= head.y + head.height - 1 && firstRow.y < 300, JSON.stringify({ head, firstRow }));

  // From below, the visitor has seen the start already.
  await page.keyboard.press("Tab");
  await waitForFocus(page, page.locator("summary"), "the definitions");
  await settle();
  const below = await scrollY();
  await page.keyboard.press("Shift+Tab");
  await waitForFocus(page, table, "the full table");
  await settle();
  assert.ok((await scrollY()) > below / 3, `${below} -> ${await scrollY()}`);

  // The browser window gets the focus back: the same event, but no jump.
  for (const y of [0, 100, 1500]) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    await settle();
    await table.evaluate((el) => el.dispatchEvent(new FocusEvent("focus")));
    await settle();
    assert.equal(await scrollY(), y);
  }
});

test("the Shopify upload can be reached with the keyboard", async () => {
  const page = await app.newPage();
  // Asked for before the page loads: the browser is told to report file
  // choosers in the background, and a key press right after can overtake that.
  const chooser = page.waitForEvent("filechooser");
  await page.goto("/compare", { waitUntil: "networkidle" });
  const upload = page.getByLabel(/^Upload Shopify CSV/);
  await upload.focus();
  assert.equal(await focused(upload), true);
  await page.keyboard.press("Enter");
  assert.equal((await chooser).isMultiple(), false);
});

test("on a touch screen every field has text of 16 px, or iPhones enlarge the page", async () => {
  const phone = { viewport: { width: 320, height: 640 }, isMobile: true, hasTouch: true };
  const { page } = await openPortfolio({ holdings: 1, ...phone });
  const check = async (page, where) => {
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("input, select, textarea")]
        .filter((el) => !["radio", "checkbox", "file", "hidden"].includes(el.type))
        .filter((el) => parseFloat(getComputedStyle(el).fontSize) < 16)
        .map((el) => el.outerHTML.slice(0, 200))
    );
    assert.deepEqual(small, [], where);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, where);
  };
  for (const path of ["/", "/prices", "/market", "/box-calculator", "/compare", "/account", "/nope"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await check(page, path);
  }
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Add Holding" }).click();
  await visible(page.getByRole("dialog"));
  await check(page, "Add Holding");
  const visitor = await app.newPage(phone);
  for (const path of ["/auth/login", "/auth/signup", "/auth/forgot-password"]) {
    await visitor.goto(path);
    await check(visitor, path);
  }
  // A larger one stays larger, and a mouse gets the compact fields.
  await page.goto("/box-calculator");
  assert.equal(await page.getByLabel("Recipe name").evaluate((el) => getComputedStyle(el).fontSize), "18px");
  const desktop = await app.newPage();
  await desktop.goto("/prices");
  assert.equal(await desktop.getByLabel("Search products").evaluate((el) => getComputedStyle(el).fontSize), "14px");
});

test("a Windows contrast theme shows the focus and the chosen button", async () => {
  const page = await app.newPage({ forcedColors: "active" });
  await page.goto("/prices", { waitUntil: "networkidle" });
  const look = (locator) =>
    locator.evaluate((el) => {
      const { backgroundColor, outlineStyle, outlineColor } = getComputedStyle(el);
      return { backgroundColor, outline: outlineStyle !== "none" && outlineColor !== "rgba(0, 0, 0, 0)" };
    });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const pairs = [
    [button("CAD"), button("USD")],
    [page.getByRole("radio", { name: "3M" }), page.getByRole("radio", { name: "1Y" })],
    [button("By Set"), button("Flat")],
  ];
  for (const [chosen, other] of pairs) {
    assert.notEqual((await look(chosen)).backgroundColor, (await look(other)).backgroundColor);
    for (const control of [chosen, other]) {
      assert.equal((await look(control)).outline, false);
      await control.focus();
      assert.equal((await look(control)).outline, true, await control.textContent());
    }
  }
  // Nothing looks focused before it is.
  await page.goto("/box-calculator", { waitUntil: "networkidle" });
  const outlined = () =>
    page.evaluate(() =>
      [...document.querySelectorAll("body *")]
        .filter((el) => getComputedStyle(el).outlineStyle !== "none")
        .map((el) => el.getAttribute("aria-label") ?? el.id ?? el.tagName)
    );
  assert.deepEqual(await outlined(), []);
  await page.getByLabel("Recipe name").focus();
  assert.equal((await outlined()).length, 1);
  await page.goto("/compare", { waitUntil: "networkidle" });
  const upload = page.getByLabel(/^Upload Shopify CSV/);
  await page.keyboard.press("Tab");
  await upload.focus();
  assert.equal((await look(page.locator("label").filter({ has: upload }))).outline, true);
});

test("a Windows contrast theme draws an edge around what lies over the page and filled buttons only", async () => {
  const edge = (locator) =>
    locator.evaluate((el) => {
      const { borderTopWidth, borderTopStyle } = getComputedStyle(el);
      return borderTopStyle === "none" ? 0 : parseFloat(borderTopWidth);
    });
  for (const forcedColors of ["active", "none"]) {
    const drawn = forcedColors === "active" ? 1 : 0;
    const { page } = await openPortfolio({ holdings: 1, forcedColors });
    const add = page.getByRole("button", { name: "Add Holding" });
    assert.equal(await edge(add), drawn);
    await page.getByRole("banner").getByRole("button", { expanded: false }).first().click();
    assert.equal(await edge(page.locator("#user-menu")), drawn);
    // Plain text and icons get no frame.
    assert.equal(await edge(page.getByRole("button", { name: "Sign Out" })), 0);
    await page.keyboard.press("Escape");
    await add.click();
    const dialog = page.getByRole("dialog");
    assert.equal(await edge(dialog), drawn);
    assert.equal(await edge(dialog.getByRole("button", { name: "Add Holding" })), drawn);
    assert.equal(await edge(dialog.getByRole("button", { name: "Close" })), 0);
    await page.keyboard.press("Escape");

    // The notice at the bottom and the box over the ring have one in every theme.
    const ring = page.locator(".recharts-pie");
    await ring.scrollIntoViewIfNeeded();
    const share = page.locator(".recharts-tooltip-wrapper").filter({ hasText: "100.0%" }).locator("> div");
    // The ring draws itself first.
    for (let i = 0; i < 50 && !(await share.isVisible()); i += 1) {
      const { x, y, width } = await ring.boundingBox();
      await page.mouse.move(x + width / 2 + (i % 2) * 4, y + 10);
      await page.waitForTimeout(100);
    }
    await visible(share);
    assert.equal(await edge(share), 1);
    await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 503, json: {} }));
    await page.getByRole("banner").getByRole("button", { expanded: false }).first().click();
    await page.getByRole("button", { name: "Sign Out" }).click();
    const notice = page.getByRole("alert").filter({ hasText: /^We couldn't sign you out/ });
    await visible(notice);
    assert.equal(await edge(notice), 1);

    const visitor = await app.newPage({ forcedColors });
    await visitor.goto("/auth/signup");
    assert.equal(await edge(visitor.getByRole("button", { name: "Create Account" })), drawn);
    await visitor.goto("/prices", { waitUntil: "networkidle" });
    // A chosen button is filled in the colour of the theme and keeps its size.
    assert.equal(await edge(visitor.getByRole("button", { name: "CAD", exact: true })), 0);
  }
});

test("the menu closes when the focus leaves it, so nothing is focused behind it", async () => {
  const { page } = await openPortfolio({ viewport: { width: 390, height: 844 } });
  await page.getByRole("button", { name: "Open main menu" }).press("Enter");
  await visible(page.locator("#mobile-nav"));
  await page.getByRole("button", { name: "Sign Out" }).focus();
  assert.equal(await page.locator("#mobile-nav").count(), 1);
  await page.keyboard.press("Tab");
  await waitForFocus(page, page.getByRole("button", { name: "Import", exact: true }), "Import");
  assert.equal(await page.locator("#mobile-nav").count(), 0);
});

test("Scroll to top takes the keyboard along", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 400 } });
  await page.goto("/prices", { waitUntil: "networkidle" });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  const top = page.getByRole("button", { name: "Scroll to top" });
  await visible(top);
  await top.press("Enter");
  await page.waitForFunction(() => window.scrollY === 0);
  await page.keyboard.press("Tab");
  await waitForFocus(page, page.getByRole("combobox", { name: "Generation" }), "the first filter");
  assert.ok(await page.evaluate(() => window.scrollY < 100));
});

test("going backwards, nothing is focused under the header or the frozen columns", async () => {
  const page = await app.newPage({ viewport: { width: 1180, height: 420 } });
  await page.goto("/market?cols=all", { waitUntil: "networkidle" });
  const covered = () =>
    page.evaluate(async () => {
      // The pinned header follows in the next frame, before it is painted.
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      const el = document.activeElement;
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return el === document.body || el.contains(top) || top?.contains(el) ? null : el.textContent;
    });
  await page.locator("tbody button").last().focus();
  // The columns come into view one after the other, and back once for the rows.
  let sideways = 0;
  let scrolled = await page.locator(".pf-sticky-table").evaluate((el) => el.scrollLeft);
  while (!(await focused(page.getByLabel("Search products")))) {
    await page.keyboard.press("Shift+Tab");
    assert.equal(await covered(), null);
    const now = await page.locator(".pf-sticky-table").evaluate((el) => el.scrollLeft);
    if (now !== scrolled) sideways += 1;
    scrolled = now;
  }
  assert.ok(sideways <= 5, `the table moved sideways ${sideways} times`);
});

test("the page stays where it is while the keyboard is in the header", async () => {
  const { page } = await openPortfolio({ viewport: { width: 1280, height: 400 } });
  await page.goto("/prices", { waitUntil: "networkidle" });
  const scrollY = () => page.evaluate(() => window.scrollY);
  // Cards drawn for the first time after a jump can still move the page a little.
  const scrollDown = async () => {
    await page.evaluate(() => window.scrollTo(0, 500));
    let before;
    do {
      before = await scrollY();
      await page.waitForTimeout(300);
    } while ((await scrollY()) !== before);
    assert.ok(before > 300);
    return before;
  };
  const inHeader = () => page.evaluate(() => document.activeElement.closest("header") !== null);
  let place = await scrollDown();
  await page.getByRole("link", { name: "Pokéfin", exact: true }).focus();
  const account = page.locator("header [aria-controls], header [aria-expanded]").locator("visible=true");
  // The logo, five links, two currencies and the account.
  for (const key of [...Array(8).fill("Tab"), ...Array(4).fill("Shift+Tab"), ...Array(4).fill("Tab")]) {
    await page.keyboard.press(key);
    assert.ok(await inHeader());
    assert.equal(await scrollY(), place, await page.evaluate(() => document.activeElement.textContent));
  }
  assert.ok(await focused(account));
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await waitForFocus(page, page.locator("#user-menu a").first(), "My Portfolio");
  await page.keyboard.press("Escape");
  await waitForFocus(page, account, "the account button");
  assert.equal(await scrollY(), place);

  // The phone menu, on a screen so low that the menu itself scrolls.
  await page.setViewportSize({ width: 390, height: 300 });
  place = await scrollDown();
  await page.getByRole("button", { name: "Open main menu" }).press("Enter");
  const menu = page.locator("#mobile-nav");
  await visible(menu);
  const items = await menu.locator("a, button").count();
  for (const key of [...Array(items).fill("Tab"), ...Array(items - 1).fill("Shift+Tab")]) {
    await page.keyboard.press(key);
    assert.equal(await scrollY(), place);
    assert.equal(
      await page.evaluate(() => {
        const box = document.activeElement.getBoundingClientRect();
        const shown = (y) => document.activeElement.contains(document.elementFromPoint(box.left + box.width / 2, y));
        return shown(box.top + 2) && shown(box.bottom - 2);
      }),
      true,
      `${await page.evaluate(() => document.activeElement.textContent)} is cut off`
    );
  }
  await page.keyboard.press("Escape");
  await waitForFocus(page, page.getByRole("button", { name: "Open main menu" }), "the menu button");
  assert.equal(await scrollY(), place);
});

test("a slow product page leaves only the header to the keyboard, and gives the page back", async () => {
  const page = await app.newPage();
  await page.goto("/prices", { waitUntil: "networkidle" });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route("**/product/*", async (route) => {
    await held;
    await route.abort();
  });
  const link = page.locator('main a[href^="/product/"]').last();
  await link.press("Enter");
  await visible(page.locator("[data-product-loading]"));
  await page.waitForFunction(() => document.querySelector("main").inert);
  const place = await page.evaluate(() => window.scrollY);
  assert.ok(place > 0);
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.closest("main, footer")), null);
    assert.equal(await page.evaluate(() => window.scrollY), place);
  }
  release();
});

test("the chart has a name and a summary, and the arrow keys read out its days", async () => {
  const page = await app.newPage();
  await page.goto("/product/1");
  const chart = page.getByRole("application", { name: "Price, last 90 days" });
  await visible(chart);
  const summary = await chart.evaluate((el) => document.getElementById(el.getAttribute("aria-describedby")).textContent);
  assert.match(summary, /^From C\$[\d.,]+ on .+ to C\$[\d.,]+ on .+\. Lowest C\$.+, highest C\$/);
  const announced = page.getByRole("status").filter({ hasText: /\d{4}: (C\$|no price)/ });
  assert.equal(await announced.count(), 0);
  await chart.focus();
  await page.keyboard.press("ArrowRight");
  await announced.waitFor({ state: "attached" });
  const first = await announced.textContent();
  await page.keyboard.press("ArrowRight");
  await page.waitForFunction(
    ([el, before]) => el.textContent !== before && el.textContent !== "",
    [await announced.elementHandle(), first]
  );
});

test("another year on the visitor's clock does not make the browser draw the page again", async () => {
  const page = await app.newPage({ timezoneId: "America/Toronto" });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const year = new Date().getUTCFullYear();
  await page.clock.setFixedTime(new Date(`${year + 1}-06-01T12:00:00Z`));
  await page.goto("/privacy", { waitUntil: "networkidle" });
  await visible(page.getByText(`© ${year} Pokéfin`));
  assert.deepEqual(errors, []);
});
