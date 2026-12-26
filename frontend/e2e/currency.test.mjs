// One display currency for the whole site: CAD until the visitor picks, then
// remembered. Pages are cached and shared, so a USD visitor gets the CAD page
// and it switches in the browser.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET sku = 'BOX-1' WHERE id = 1;
-- As costly as the most expensive product on the real site.
UPDATE public.products SET usd_price = 11850 WHERE id = 3;
UPDATE public.product_price_history SET usd_price = 11850 WHERE product_id = 3;
-- A pack from an old set, so that 99 of them cost five digits.
UPDATE public.products SET usd_price = 125 WHERE id = 4;
UPDATE public.product_price_history SET usd_price = 125 WHERE product_id = 4;
`;
const PAGES = ["/", "/prices", "/market", "/analytics", "/product/1", "/box-calculator", "/compare"];

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

/** Every amount in the page's visible text, e.g. "C$745.20". */
const amounts = async (page) =>
  (await page.locator("body").innerText()).match(/[A-Z]*\$[\d,.]*\d/g) ?? [];

async function choose(page, name) {
  await page.getByRole("button", { name }).first().click();
}

test("a new visitor sees the same product in CAD on every page, always labelled", async () => {
  const page = await app.newPage();
  for (const path of ["/", "/prices", "/market", "/product/1"]) {
    await page.goto(path);
    // 540 at 1.38.
    await visible(page.getByText("C$745.20").first());
    const shown = await amounts(page);
    assert.ok(shown.length > 0, path);
    assert.deepEqual(shown.filter((a) => !a.startsWith("C$")), [], path);
  }
});

test("the rate is shown with the day the bank published it", async () => {
  const [year, month, day] = app.stack
    .sql("select to_char(max(recorded_at), 'YYYY FMMon FMDD') from public.exchange_rates")
    .trim()
    .split(" ");
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  for (const path of PAGES) {
    await page.goto(path);
    await visible(page.getByText("1 USD = 1.3800 CAD").first());
    await visible(page.getByText(`(${month} ${day}, ${year})`).first());
  }
});

test("the shared page is in CAD, also without JavaScript", async () => {
  for (const path of ["/", "/prices", "/market", "/product/1"]) {
    const html = (await (await fetch(`${BASE_URL}${path}`)).text()).replace(/<!--[\s\S]*?-->/g, "");
    assert.ok(html.includes("C$745.20"), path);
  }
});

test("the choice made on the home page holds on every page and after a reload", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto("/");
  await choose(page, /USD/);
  await visible(page.getByText("US$540.00").first());
  await page.reload();
  await visible(page.getByText("US$540.00").first());

  await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("**/prices");
  await visible(page.getByText("US$540.00").first());
  for (const path of PAGES) {
    await page.goto(path);
    await visible(page.getByRole("button", { name: /USD/, pressed: true }));
    assert.deepEqual((await amounts(page)).filter((a) => !a.startsWith("US$")), [], path);
  }

  // Back to CAD from another page, with the page already open elsewhere.
  const other = await page.context().newPage();
  await other.goto("/product/1");
  await visible(other.getByText("US$540.00").first());
  await choose(page, /CAD/);
  await visible(other.getByText("C$745.20").first());
});

test("the portfolio opens in the same currency", async () => {
  const user = await app.createUser();
  app.stack.sql(
    `insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
     select id, 1, 2, 500, current_date - 30 from public.portfolios where user_id = '${user.id}'`
  );
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  // Two at 540, bought at 500, at 1.38.
  await visible(page.getByText("C$1,490.40").first());
  await visible(page.getByText("+C$110.40").first());
  await choose(page, /USD/);
  await visible(page.getByText("US$1,080.00").first());
  await page.reload();
  await visible(page.getByText("US$1,080.00").first());
  assert.deepEqual((await amounts(page)).filter((a) => !a.startsWith("US$")), []);
});

/** Amounts and percentages that are wider than the box they are in, broken over two lines, or cut off in a field. */
const cutOff = (page) =>
  page.evaluate(() => {
    const found = [];
    // The page behind an open dialog is inert.
    const root = document.querySelector("dialog[open]") ?? document.body;
    for (const field of root.querySelectorAll('input[type="number"], input[inputmode="decimal"]')) {
      const over = field.scrollWidth - field.clientWidth;
      if (over > 0) found.push(`${field.value} by ${over} px in its field`);
    }
    const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let text; (text = texts.nextNode()); ) {
      if (!/\$\d|\d%/.test(text.data) || text.parentElement.closest("svg")) continue;
      // Only read out by screen readers, so it has no place to fit.
      if (text.parentElement.closest(".sr-only")) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const { right, width } = range.getBoundingClientRect();
      if (width === 0) continue;
      // The sign can be a text of its own, right before the amount.
      const before = text.previousSibling;
      const signed = before?.nodeType === Node.TEXT_NODE && /[+-]$/.test(before.data);
      for (const amount of text.data.matchAll(/[+-]?[A-Z]+\$[\d,.]*\d/g)) {
        range.setStart(text, amount.index);
        range.setEnd(text, amount.index + amount[0].length);
        if (signed && amount.index === 0) range.setStart(before, before.data.length - 1);
        const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top)));
        if (lines.size > 1) found.push(`${range} on ${lines.size} lines`);
      }
      let box = text.parentElement;
      while (getComputedStyle(box).display === "inline") box = box.parentElement;
      for (; box !== document.body; box = box.parentElement) {
        const style = getComputedStyle(box);
        if (/auto|scroll/.test(style.overflowX) && box.scrollWidth > box.clientWidth) break;
        const over = right - (box.getBoundingClientRect().right - parseFloat(style.paddingRight));
        if (over > 1) {
          found.push(`${text.data} by ${Math.round(over)} px`);
          break;
        }
      }
    }
    return found;
  });

// Text is not equally wide everywhere: the fallback font, shown until the web
// font has loaded, is about 2% wider, and so is text on some systems. The second
// round spaces the letters, so that it does not depend on this machine's fonts.
const FONTS = ["web font", "2% wider"];

async function newPageIn(font, options) {
  const page = await app.newPage(options);
  if (font === "2% wider") {
    await page.addInitScript(() =>
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "body { letter-spacing: 0.015em } :root { --tracking-tight: -0.01em !important }";
        document.head.append(style);
      })
    );
  }
  return page;
}

/** Fails when an amount does not fit at one of these widths. */
async function fits(page, widths, where) {
  await page.evaluate(() => document.fonts.ready);
  for (const width of widths) {
    await page.setViewportSize({ width, height: 640 });
    assert.deepEqual(await cutOff(page), [], `${where} at ${width} px`);
  }
}

for (const font of FONTS) {
  test(`large amounts fit on narrow phones, in both currencies (${font})`, async () => {
    const user = await app.createUser();
    app.stack.sql(
      `insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
       select id, 3, 3, 12500.5, current_date - 30 from public.portfolios where user_id = '${user.id}'`
    );
    const page = await newPageIn(font, { viewport: { width: 320, height: 640 } });
    await page.signIn(user.email);
    await page.waitForURL("/");
    for (const [currency, single, total] of [
      ["CAD", "C$16,353.00", "C$49,059.00"],
      ["USD", "US$11,850.00", "US$35,550.00"],
    ]) {
      for (const [path, amount] of [["/", single], ["/portfolio", total]]) {
        await page.goto(path);
        await choose(page, new RegExp(currency));
        await visible(page.getByText(amount).first());
        // Both charts are there too, not only their grey boxes.
        if (path === "/portfolio") await visible(page.locator(".recharts-surface").nth(1));
        await fits(page, [320, 360, 390, 1024], `${path} in ${currency}`);
      }
    }

    await page.getByRole("button", { name: /^Edit/ }).first().click();
    const price = page.getByLabel(/^Price Each/);
    assert.equal(await price.inputValue(), "12500.50");
    await fits(page, [320, 340, 360, 390, 640], "the edit dialog");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Add Holding" }).first().click();
    await price.fill("99999.99");
    await fits(page, [320, 340, 360, 390, 640], "the add dialog");
  });
}

for (const font of FONTS) {
  test(`large amounts fit on the product cards at every screen width (${font})`, async () => {
    const page = await newPageIn(font);
    for (const [currency, amount] of [["CAD", "C$16,353.00"], ["USD", "US$11,850.00"]]) {
      for (const view of ["grouped", "type_grouped", "flat"]) {
        await page.setViewportSize({ width: 1024, height: 768 });
        await page.goto(`/prices?view=${view}`);
        await choose(page, new RegExp(currency));
        await visible(page.getByText(amount).first());
        await fits(page, [320, 390, 640, 768, 1024, 1056, 1280], `${view} in ${currency}`);
      }
    }
  });
}

for (const font of FONTS) {
  test(`the box calculator's results fit on narrow phones (${font})`, async () => {
    const page = await newPageIn(font, { viewport: { width: 320, height: 640 } });
    await page.goto("/box-calculator");
    await page.getByLabel("Booster pack set").selectOption({ index: 1 });
    await page.getByLabel("Qty:").fill("99");
    await page.getByRole("button", { name: "Add Packs" }).click();
    // 99 packs at 125: the discount goes from five digits to none, then it is a premium.
    for (const currency of ["USD", "CAD"]) {
      await choose(page, new RegExp(currency));
      for (const retail of ["1.00", "10999.99", "12345.67", "12375.00", "29999.99"]) {
        await page.getByLabel(/^Retail/).fill(retail);
        const where = `retail ${retail} in ${currency}`;
        for (const width of [320, 340, 360, 375, 390]) {
          await fits(page, [width], where);
          // A table that scrolls sideways hides the last digits.
          const hidden = await page
            .getByRole("table")
            .evaluate((table) => table.parentElement.scrollWidth - table.parentElement.clientWidth);
          assert.equal(hidden, 0, `${where} at ${width} px`);
        }
      }
    }
  });
}

test("the box calculator gives back the typed price after a look in USD", async () => {
  const page = await app.newPage();
  await page.goto("/box-calculator");
  const retail = page.getByLabel(/^Retail/);
  await retail.fill("149.99");
  await choose(page, /USD/);
  assert.equal(await retail.inputValue(), "108.69");
  await choose(page, /CAD/);
  assert.equal(await retail.inputValue(), "149.99");
});

for (const [device, viewport] of Object.entries({
  desktop: { width: 1280, height: 900 },
  phone: { width: 390, height: 844 },
})) {
  test(`a USD visitor's page switches without an error or a jump (${device})`, async () => {
    const errors = [];
    /** How much each page moves while it loads. */
    const shifts = async (currency) => {
      const page = await app.newPage({ viewport });
      await page.addInitScript((choice) => {
        localStorage.setItem("pokefin.currency", choice);
        window.shifts = [];
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) window.shifts.push(entry.value);
        }).observe({ type: "layout-shift", buffered: true });
      }, currency);
      page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      const total = {};
      for (const path of PAGES) {
        await page.goto(path, { waitUntil: "networkidle" });
        // On a phone the switch is inside the closed filter panel.
        await page
          .locator('button[aria-pressed="true"]', { hasText: currency })
          .first()
          .waitFor({ state: "attached" });
        total[path] = await page.evaluate(() => window.shifts.reduce((sum, v) => sum + v, 0));
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        assert.equal(overflow, 0, `${path} in ${currency}`);
      }
      return total;
    };
    const cad = await shifts("CAD");
    const usd = await shifts("USD");
    for (const path of PAGES) {
      assert.ok(usd[path] - cad[path] < 0.01, `${path}: ${usd[path]} in USD, ${cad[path]} in CAD`);
    }
    // React reports a server/client difference as error 418, 423 or 425.
    assert.deepEqual(errors.filter((e) => /hydrat|#4\d\d\b/i.test(e)), []);
  });
}

test("an old link with ?currency=USD sets the preference and loses the parameter", async () => {
  const page = await app.newPage();
  await page.goto("/prices?utm_source=news&currency=USD");
  await visible(page.getByText("US$540.00").first());
  await page.waitForURL("**/prices?utm_source=news");
  await page.goto("/market");
  await visible(page.getByText("US$540.00").first());
});

test("a page in CAD says once that its returns are measured in US dollars", async () => {
  const page = await app.newPage();
  const note = page.getByText("Returns are measured on US dollar prices, so they are the same in both currencies.");
  // home.test.mjs looks for it beside Top Movers, which need prices that move.
  for (const path of ["/prices", "/market", "/product/1"]) {
    await page.goto(path);
    await visible(note);
    assert.equal(await note.count(), 1, path);
  }
  await choose(page, /USD/);
  await note.waitFor({ state: "hidden" });
  await page.goto("/prices");
  await visible(page.getByText("US$540.00").first());
  assert.equal(await note.isVisible(), false);
});

test("the price chart on the product page follows the choice", async () => {
  const page = await app.newPage();
  await page.goto("/product/1");
  const tick = page.locator(".recharts-yAxis-tick-labels text").first();
  await visible(tick);
  assert.match(await tick.textContent(), /^C\$/);
  await choose(page, /USD/);
  await visible(page.locator(".recharts-yAxis-tick-labels text", { hasText: /^US\$/ }).first());
});

test("the seller tables follow the choice", async () => {
  const page = await app.newPage();
  await page.goto("/compare");
  await page.locator('input[type="file"]').setInputFiles({
    name: "shop.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Handle,Title,Variant SKU,Variant Price,Cost per item\nbox,Box,BOX-1,759.00,690.00\n"),
  });
  const row = page.getByRole("row").filter({ hasText: "BOX-1" });
  await visible(row.getByText("C$745.20"));
  await choose(page, /USD/);
  await visible(row.getByText("US$540.00"));
  await visible(row.getByText("US$550.00"));
  await visible(row.getByText("+US$10.00"));
});
