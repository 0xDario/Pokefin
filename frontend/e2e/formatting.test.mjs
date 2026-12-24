// Dates, times and money read the same for every visitor: the server renders
// in UTC and the browser hydrates in its own zone and locale. A difference is
// a hydration error, which only a real browser shows.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
-- One four-digit price, and one product last priced long ago.
UPDATE public.products SET usd_price = 1649.99, sku = 'BOX-1' WHERE id = 1;
UPDATE public.product_price_history SET usd_price = 1649.99 WHERE product_id = 1;
DELETE FROM public.product_price_history WHERE product_id = 2;
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at) VALUES (2, 180, '2026-01-02 04:00:00');
UPDATE public.products SET last_updated = '2026-09-25 04:12:00.123456';
`;

const VISITORS = [
  { timezoneId: "America/Vancouver", locale: "en-CA" },
  { timezoneId: "Asia/Tokyo", locale: "ja-JP" },
  { timezoneId: "Europe/London", locale: "en-GB" },
];

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

/** Opens a page and collects what the browser reports as an error. */
async function openAs(visitor, url) {
  const page = await app.newPage(visitor);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url, { waitUntil: "networkidle" });
  // React reports a server/client text mismatch as error #418 (or 423, 425).
  const hydrationErrors = () => errors.filter((e) => /hydrat|#4(18|23|25)\b/i.test(e));
  return { page, hydrationErrors };
}

for (const visitor of VISITORS) {
  test(`the home page reads the same in ${visitor.timezoneId} (${visitor.locale})`, async () => {
    const { page, hydrationErrors } = await openAs(visitor, "/");
    await visible(page.getByText("May 30, 2025", { exact: true }));
    await visible(page.getByText("Release: May 30, 2025").first());
    await visible(page.getByText("Updated: Sep 25, 2026, 12:12 AM EDT").first());
    const refreshed = page.locator("time");
    assert.equal(await refreshed.innerText(), "Sep 25");
    await visible(page.getByText("12:12 AM EDT", { exact: true }));
    assert.equal(await refreshed.getAttribute("datetime"), "2026-09-25T04:12:00.123Z");
    await visible(page.getByText("$1,649.99").first());
    assert.deepEqual(hydrationErrors(), []);
  });
}

test("release dates match on every page that shows them", async () => {
  const page = await app.newPage(VISITORS[0]);
  for (const url of ["/", "/prices", "/analytics", "/product/1"]) {
    await page.goto(url);
    // .first() may be a hidden mobile/desktop duplicate, so filter to visible.
    await visible(page.getByText("May 30, 2025").filter({ visible: true }).first());
  }
  await page.goto("/market");
  await page.getByRole("button", { name: /Show all columns/i }).click();
  await visible(page.getByRole("cell", { name: "May 30, 2025" }).first());
});

test("the catalog groups thousands and explains a withheld price", async () => {
  const page = await app.newPage(VISITORS[0]);
  await page.goto("/prices");
  // 1649.99 x 1.38; the catalog opens in CAD.
  await visible(page.getByText("C$2,276.99").first());
  // 04:00 UTC on January 2 is 11 PM on January 1 in Toronto.
  await visible(page.getByText("No current price, last recorded Jan 1, 2026"));
});

test("catalog cards keep their text inside at every width", async () => {
  const page = await app.newPage();
  for (const width of [320, 390, 640, 768, 1024, 1280, 1440, 1536, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/prices");
    await visible(page.getByText("C$2,276.99").first());
    const { page: overflow, cards } = await page.evaluate(() => {
      const root = document.documentElement;
      const cards = [];
      for (const link of document.querySelectorAll('main a[href^="/product/"]:has(h3)')) {
        const card = link.closest("div.ring-1");
        const right = card.getBoundingClientRect().right;
        for (const el of card.querySelectorAll("p, span, h3")) {
          const past = el.getBoundingClientRect().right - right;
          if (past > 0.5) cards.push(`${el.textContent} by ${Math.round(past)}px`);
        }
      }
      return { page: root.scrollWidth - root.clientWidth, cards };
    });
    assert.deepEqual({ width, overflow, cards }, { width, overflow: 0, cards: [] });
  }
});

test("the portfolio chart shows whole labels for a six-figure CAD value", async () => {
  const user = await app.createUser();
  app.stack.sql(
    `insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
     select id, 1, 88, 500, current_date - 30 from public.portfolios where user_id = '${user.id}'`
  );
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await page.getByRole("button", { name: /CAD/ }).first().click();
  const labels = page.locator("svg text").filter({ hasText: /^C\$\d{3}\.\dk$/ });
  await visible(labels.first());
  const cutOff = await labels.evaluateAll((els) =>
    els
      .filter((el) => el.getBoundingClientRect().left < el.closest("svg").getBoundingClientRect().left)
      .map((el) => el.textContent)
  );
  assert.deepEqual(cutOff, []);
});

test("the comparison table labels CAD and USD amounts", async () => {
  const page = await app.newPage(VISITORS[0]);
  await page.goto("/compare");
  await page.locator('input[type="file"]').setInputFiles({
    name: "shop.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Handle,Title,Variant SKU,Variant Price,Cost per item\nbox,Box,BOX-1,2300.00,1000.00\n"),
  });
  await page.getByRole("button", { name: "Show USD" }).click();
  const row = page.getByRole("row").filter({ hasText: "BOX-1" }).first();
  await visible(row.getByText("C$2,300.00"));
  await visible(row.getByText("C$2,276.99"));
  await visible(row.getByText("$1,649.99", { exact: true }));
  await visible(row.getByText("+C$23.01"));
});
