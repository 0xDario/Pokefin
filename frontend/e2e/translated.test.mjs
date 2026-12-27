// Pages that the browser translates, as Chrome does for a visitor who reads
// French. Every flow runs on two pages at once, one with and one without a
// translation, and both must say the same after every step.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";
import { installTranslator, lostTexts, translate } from "./translate.mjs";

const TODAY = "(now() AT TIME ZONE 'utc')::date";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type) VALUES
  (1, 'NEW', 'Brand New Set', ${TODAY} - 40, 'Main Series'), (1, 'OLD', 'Quiet Set', '2024-01-26', 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES
  (2, 1, 99, 'https://example.com/5', NULL), (2, 4, 6, 'https://example.com/6', NULL),
  (3, 1, NULL, 'https://example.com/7', NULL), (3, 3, 90, 'https://example.com/8', 'Cynthia');
DELETE FROM public.product_price_history;
-- Another change in every range, and a gain in some of them.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, round((p.usd_price * (1 + 0.1 * sin(d / (20.0 + p.id)) + d * 0.0003 * (p.id - 3)))::numeric, 2), ${TODAY} - d + interval '4 hours'
  FROM public.products p, generate_series(0, 420) d WHERE p.usd_price IS NOT NULL AND (p.set_id <> 2 OR d <= 40);
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT p, ${TODAY} - d, 'day', p * 30 + d FROM generate_series(1, 5) p, generate_series(0, 70) d;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

const DEVICES = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  desktop: { viewport: { width: 1440, height: 900 } },
};
const onEveryDevice = (name, flow) => {
  for (const [device, options] of Object.entries(DEVICES)) {
    test(`${name} (${device})`, { timeout: 180_000 }, () => flow(options, device));
  }
};

// What a visitor reads, without spaces: the translation adds elements, and
// those break lines. What is only read out comes and goes with time.
const textOf = (page) =>
  page.evaluate((names) => {
    const spoken = [...document.querySelectorAll('[role="status"].sr-only, [aria-live].sr-only')];
    for (const el of spoken) el.style.display = "none";
    const text = names.reduce((text, name) => text.replaceAll(name, "me"), document.body.innerText);
    for (const el of spoken) el.style.display = "";
    return text.replace(/\s+/g, "");
  }, page.user ? [page.user.email, page.user.username] : []);

function firstDifference(original, translated) {
  let at = 0;
  while (original[at] === translated[at]) at += 1;
  const part = (text) => text.slice(Math.max(0, at - 60), at + 80);
  return `without a translation: …${part(original)}…\nwith one: …${part(translated)}…`;
}

/** Two visitors who do the same, one of them on a translated page. */
async function openPair(options, { signedIn = false, early = false } = {}) {
  const pages = [await app.newPage(options), await app.newPage(options)];
  const both = (action) => Promise.all(pages.map(action));
  const [, translated] = pages;
  const errors = [];
  await installTranslator(translated, { early });
  translated.on("pageerror", (error) => {
    // React finds other elements than it sent, and draws the page again.
    if (!early || !/React error #418/.test(error)) errors.push(String(error));
  });
  for (const page of pages) page.user = await app.createUser();
  if (signedIn) {
    await both(async (page) => {
      await page.signIn(page.user.email);
      await page.waitForURL("/");
    });
  }

  /** Both pages say the same, and React has lost no text. */
  async function same(step) {
    const deadline = Date.now() + 10_000;
    let texts;
    do {
      await translated.waitForTimeout(50);
      texts = await both(textOf);
      if (texts[0] === texts[1]) break;
    } while (Date.now() < deadline);
    // The cause before what it leads to.
    assert.deepEqual([...(await lostTexts(translated)), ...errors], [], step);
    if (texts[0] !== texts[1]) assert.fail(`${step}\n${firstDifference(...texts)}`);
  }

  return {
    pages,
    async open(url) {
      await both((page) => page.goto(url, { waitUntil: "networkidle" }));
      if (!early) await translate(translated);
      assert.ok(await translated.evaluate(() => document.querySelectorAll("main font font").length > 5));
      await same(`opened ${url}`);
    },
    /** `action` gets the page, and may return what to wait for. */
    async step(name, action) {
      await both(async (page) => {
        const result = await action(page);
        if (result?.waitFor) await visible(result);
      });
      await same(name);
    },
    close: () => both((page) => page.context().close()),
  };
}

const press = (name, options) => (page) => page.getByRole("button", { name, exact: true, ...options }).first().click();
const currency = (code) => press(code);

onEveryDevice("prices: search, sort, layouts, ranges, charts and the currency", async (options, device) => {
  const { open, step, close } = await openPair(options);
  await open("/");
  await step("USD at home", currency("USD"));
  await step("CAD at home", currency("CAD"));
  await open("/prices");
  await step("USD", currency("USD"));
  for (const layout of ["By Set", "Flat", "By Type"]) await step(layout, press(layout));
  await step("sort by price", press("Price"));
  await step("the other way round", (page) => page.getByRole("button", { name: /^Price/ }).click());
  await step("sort by volume", press("Volume"));
  await step("open a chart", (page) => page.getByRole("button", { name: /^Show full chart/ }).first().click());
  await step("CAD", currency("CAD"));
  if (device === "phone") await step("filters", (page) => page.locator("[data-filters-toggle]").click());
  for (const range of ["1Y", "7D"]) await step(range, (page) => page.getByRole("radio", { name: range }).click());
  await step("hide the chart", (page) => page.getByRole("button", { name: /^Hide chart/ }).first().click());
  for (const search of ["quiet", "nothing is called this", "new", ""]) {
    await step(`search "${search}"`, (page) => page.getByLabel("Search products").fill(search));
  }
  await step("one era", (page) => page.getByRole("combobox").first().selectOption({ index: 1 }));
  await close();
});

onEveryDevice("Market View: search, sort, columns, charts and the currency", async (options, device) => {
  const { open, step, close } = await openPair(options);
  await open("/market");
  if (device === "phone") {
    for (const sort of ["price_per_day", "return_1y", "price", "days_since_release", "volatility_30d", "vol_30d", "return_1m"]) {
      await step(`sort by ${sort}`, (page) => page.locator("select[data-url-key=sort]").selectOption(sort));
    }
    await step("lowest first", press("Highest first"));
    await step("filters", (page) => page.locator("[data-filters-toggle]").click());
  } else {
    await step("all columns", press("Show all columns"));
    for (const column of ["Product", "Set", "Price", "Release", "Days Since", "CAGR", "1Y"]) {
      const header = (page) => page.locator("thead").getByRole("button", { name: new RegExp(`^${column}( |$)`) });
      await step(`sort by ${column}`, (page) => header(page).click());
      await step(`${column} the other way round`, (page) => header(page).click());
    }
    await step("key columns", press("Show key columns"));
  }
  await step("USD", currency("USD"));
  await step("open a chart", async (page) => {
    await page.getByRole("button", { name: /^Show price chart/ }).first().click();
    return page.locator("tbody").getByText(/^Max DD/).first();
  });
  await step("CAD", currency("CAD"));
  await step("close the chart", (page) => page.getByRole("button", { name: /^Hide price chart/ }).first().click());
  for (const search of ["quiet", "nothing is called this", "new", ""]) {
    await step(`search "${search}"`, (page) => page.getByLabel("Search products").fill(search));
  }
  await open("/analytics");
  await step("USD in Set Analytics", currency("USD"));
  await close();
});

onEveryDevice("a product: chart ranges, the currency and another product", async (options) => {
  const { open, step, close } = await openPair(options);
  // With sales, young, and without a price.
  for (const id of [1, 5, 7]) {
    await open(`/product/${id}`);
    await step("USD", currency("USD"));
    if (id !== 7) {
      for (const range of ["7D", "1M", "6M", "1Y", "3M"]) {
        await step(`${range} of product ${id}`, (page) => page.getByRole("radio", { name: range }).click());
      }
    }
    await step("CAD", currency("CAD"));
  }
  await step("another product", async (page) => {
    await page.getByRole("link", { name: /Premium Collection/ }).click();
    await page.waitForURL("**/product/8");
    return page.getByRole("heading", { level: 1, name: /Premium Collection/ });
  });
  await close();
});

const addHoldings = (user, count) =>
  app.stack.sql(`
    insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_currency, purchase_price_native, purchase_date)
    select p.id, n, 1, 57, 'CAD', 80, ${TODAY} - n from public.portfolios p, generate_series(1, ${count}) n
     where p.user_id = '${user.id}'`);

onEveryDevice("portfolio: the first holding, a change, an import, and deleting down to none", async (options) => {
  const { pages, open, step, close } = await openPair(options, { signedIn: true });
  await open("/portfolio");
  const dialog = (page) => page.getByRole("dialog");
  const closed = (page) => dialog(page).waitFor({ state: "detached" });
  await step("open the form", (page) => page.getByRole("button", { name: /^Add Holding/ }).first().click());
  await step("one letter", (page) => page.getByPlaceholder("Search for a product…").fill("k"));
  await step("no result", async (page) => {
    await page.getByPlaceholder("Search for a product…").fill("nothing is called this");
    return dialog(page).getByText("No products found").last();
  });
  await step("choose a product", async (page) => {
    await page.getByPlaceholder("Search for a product…").fill("kanga");
    await page.getByRole("option", { name: /Kangaskhan/ }).click();
  });
  await step("paid in USD", (page) => dialog(page).getByRole("radio", { name: "USD" }).check());
  await step("paid in CAD", (page) => dialog(page).getByRole("radio", { name: "CAD" }).check());
  await step("a refused quantity", async (page) => {
    await page.getByLabel("Quantity").fill("0");
    await dialog(page).locator("button[type=submit]").click();
  });
  await step("add it", async (page) => {
    await page.getByLabel("Quantity").fill("1");
    await dialog(page).locator("button[type=submit]").click();
    await closed(page);
    return page.getByText("Holdings (1)");
  });

  for (const page of pages) addHoldings(page.user, 2);
  await open("/portfolio");
  for (const code of ["USD", "CAD", "USD", "CAD"]) await step(code, currency(code));
  for (const sort of ["Value", "G/L %", "Name", "Date"]) {
    await step(`sort by ${sort}`, press(sort));
    await step(`${sort} the other way round`, (page) => page.getByRole("button", { name: new RegExp(`^${sort}\\s*[↑↓]`) }).click());
  }
  await step("five of the first", async (page) => {
    await page.getByRole("button", { name: /^Edit/ }).first().click();
    await page.getByLabel("Quantity").fill("5");
    await dialog(page).locator("button[type=submit]").click();
    await closed(page);
  });
  await step("the last week", (page) => page.getByRole("button", { name: "7D", exact: true }).or(page.getByRole("radio", { name: "7D" })).first().click());
  for (const left of [2, 1]) {
    await step(`delete, ${left} left`, async (page) => {
      await page.getByRole("button", { name: /^Delete/ }).first().click();
      await page.waitForTimeout(550);
      await page.getByRole("button", { name: "Delete holding" }).click();
      await closed(page);
      return page.getByText(`Holdings (${left})`);
    });
  }
  await step("delete the last one", async (page) => {
    await page.getByRole("button", { name: /^Delete/ }).first().click();
    await page.waitForTimeout(550);
    await page.getByRole("button", { name: "Delete holding" }).click();
    await closed(page);
    return page.getByText("No holdings yet");
  });

  const HEADER =
    "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes";
  const line = (name, cost, quantity) =>
    `Main,Pokemon,Destined Rivals,${name},,,Normal,Ungraded,Near Mint,${cost},${quantity},538.64,0,false,2025-06-08,; ; ; ;`;
  await step("the import form", press("Import"));
  await step("a file to import", async (page) => {
    await dialog(page).getByLabel("Collectr CSV content").fill(
      [HEADER, line("Destined Rivals Booster Box", 400, 1), line("Destined Rivals Elite Trainer Box", 0, 2), line("Something else", 20, 1)].join("\n")
    );
    await dialog(page).getByRole("button", { name: "Process CSV" }).click();
    return dialog(page).getByRole("button", { name: /^Import \d+ rows?$/ });
  });
  const row = (page) => dialog(page).getByRole("checkbox", { name: "Destined Rivals Booster Box" });
  await step("leave a row out", (page) => row(page).uncheck());
  await step("take it back in", (page) => row(page).check());
  await step("the file is in USD", (page) => dialog(page).getByRole("radio", { name: /USD|US dollar/ }).first().check());
  await step("import", async (page) => {
    await dialog(page).getByRole("button", { name: /^Import \d+ rows?$/ }).click();
    return dialog(page).getByRole("heading", { name: "Import complete" });
  });
  await step("done", async (page) => {
    await dialog(page).getByRole("button", { name: "Done" }).click();
    await closed(page);
  });
  await close();
});

onEveryDevice("box calculator: packs, prices, and a saved recipe", async (options) => {
  const { open, step, close } = await openPair(options, { signedIn: true });
  await open("/box-calculator");
  const add = (index, quantity) => async (page) => {
    await page.locator("main select").first().selectOption({ index });
    await page.getByLabel("Qty:").fill(String(quantity));
    await page.getByRole("button", { name: "Add Packs" }).click();
  };
  const save = async (page) => {
    await page.getByRole("button", { name: /^(Save|Update)$/ }).click();
    await visible(page.getByRole("button", { name: "Saved!" }));
    return page.getByRole("button", { name: "Update" });
  };
  await step("four packs", add(1, 4));
  await step("two of another set", add(2, 2));
  await step("a retail price", (page) => page.getByLabel(/^Retail/).fill("45.99"));
  await step("a promo", (page) => page.getByLabel(/^Promo/).fill("5"));
  await step("a refused price", (page) => page.getByLabel(/^Retail/).fill("abc"));
  await step("a high price", (page) => page.getByLabel(/^Retail/).fill("145.99"));
  await step("USD", currency("🇺🇸 USD"));
  await step("CAD", currency("🇨🇦 CAD"));
  await step("one pack more", (page) => page.getByRole("button", { name: /^Increase/ }).first().click());
  await step("save", save);
  await step("the saved recipes", press("Show saved recipes (1)"));
  await step("remove a set", (page) => page.getByRole("button", { name: /^Remove/ }).first().click());
  await step("save again", save);
  await step("remove the other set", (page) => page.getByRole("button", { name: /^Remove/ }).first().click());
  await step("start another one", press("New"));
  await step("four packs", add(1, 4));
  await step("open the first one again", (page) => page.getByRole("button", { name: /^My Collection Box/ }).click());
  await step("delete it", async (page) => {
    await page.getByRole("button", { name: /^Delete recipe/ }).first().click();
    await page.waitForTimeout(550);
    await page.getByRole("dialog").getByRole("button", { name: "Delete recipe" }).click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    return page.getByText("You have no saved recipes yet.");
  });
  await close();
});

onEveryDevice("Seller Tools: a file, its tabs and the seller's choices", async (options) => {
  const { open, step, close } = await openPair(options);
  await open("/compare");
  const file = [
    "Title,Variant SKU,Variant Price,Cost per item",
    "Destined Rivals Booster Box,S-1,700,500",
    "Destined Rivals Booster Box dented,D-1,700,500",
    "Destined Rivals ETB dented,D-2,200,100",
    "Destined Rivals Premium Collection,D-3,80,",
    "Quiet Set Booster Box,D-4,120,",
    "Something else,D-5,12,",
  ].join("\n");
  await step("upload", async (page) => {
    await page.locator('input[type="file"]').setInputFiles({ name: "shop.csv", mimeType: "text/csv", buffer: Buffer.from(file) });
    return page.getByText(/^We read 6 product rows/);
  });
  await step("USD", currency("USD"));
  await step("CAD", currency("CAD"));
  await step("another threshold", (page) => page.getByRole("textbox", { name: "Threshold %" }).fill("70"));
  await step("what is not compared", (page) => page.getByRole("tab", { name: /^Not compared/ }).click());
  await step("yes to all", (page) => page.getByRole("button", { name: /^Say yes to/ }).click());
  await step("undo", press("Undo"));
  await step("choose a product", async (page) => {
    await page.getByRole("button", { name: /^Choose product for/ }).first().click();
    return page.getByRole("dialog");
  });
  await step("choose it", async (page) => {
    await page.waitForTimeout(550);
    await page.getByRole("dialog").locator("ul button").first().click();
    await page.getByRole("dialog").waitFor({ state: "detached" });
  });
  await step("back to the comparison", (page) => page.getByRole("tab", { name: "Price comparison" }).click());
  await step("search", (page) => page.getByLabel("Search by SKU or title").fill("box"));
  await close();
});

onEveryDevice("signing in and out", async (options, device) => {
  const { open, step, close } = await openPair(options);
  await open("/auth/login?next=/prices");
  await step("a wrong password", async (page) => {
    await page.getByLabel("Email").fill(page.user.email);
    await page.getByLabel("Password").fill("Not-the-password-1");
    await page.getByRole("button", { name: "Sign In" }).click();
    return page.getByText(/incorrect|did not match|wrong/i).first();
  });
  await step("the right one", async (page) => {
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("**/prices");
    return page.getByRole("button", { name: "By Set" });
  });
  await open("/account");
  await step("the question before the account is deleted", async (page) => {
    await page.getByRole("button", { name: "Delete Account" }).click();
    await page.getByLabel("Type DELETE to confirm").fill("delete");
    assert.ok(await page.getByRole("dialog").getByRole("button", { name: "Delete account" }).isEnabled());
  });
  await step("keep it", press("Cancel"));
  await step("the menu", async (page) => {
    const menu = device === "phone" ? page.getByRole("button", { name: "Open main menu" }) : page.locator("header button[aria-expanded]");
    await menu.first().click();
    return page.getByRole("button", { name: "Sign Out" });
  });
  await step("sign out", async (page) => {
    await page.getByRole("button", { name: "Sign Out" }).click();
    await page.waitForURL("/");
  });
  await close();
});

onEveryDevice("a page that is translated before its scripts have started", async (options) => {
  const { pages, open, step, close } = await openPair(options, { early: true });
  for (const url of ["/product/1", "/prices", "/market", "/box-calculator"]) await open(url);
  await open("/prices");
  await step("USD", currency("USD"));
  await step("Flat", press("Flat"));
  // For a text that breaks the rule all the same, see TranslationGuard.tsx.
  assert.equal(await pages[1].evaluate(() => {
    const [parent, elsewhere] = [document.createElement("p"), document.createTextNode("s")];
    parent.removeChild(elsewhere);
    parent.insertBefore(document.createElement("b"), elsewhere);
    return parent.innerHTML;
  }), "<b></b>");
  await close();
});
