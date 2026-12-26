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
-- A pack that moves by a few cents a day, below and back to today's price.
UPDATE public.product_price_history SET usd_price = 10 - 0.05 * (((now() AT TIME ZONE 'utc')::date - recorded_at::date) % 4)
  WHERE product_id = 4;
-- Its first price is more than a year old, so it has a yearly rate.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  VALUES (4, 8, (now() AT TIME ZONE 'utc')::date - 400 + interval '4 hours');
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
    await visible(page.getByText("C$2,276.99").first());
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
  const labels = page.locator("svg text").filter({ hasText: /^C\$\d{3}(\.\d)?k$/ });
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
  await visible(row.getByText("US$1,649.99", { exact: true }));
  await visible(row.getByText("+C$23.01"));
});

test("on a phone every column of the seller tables can be scrolled to and none is squashed", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto("/compare");
  // The hint is centred in what the visitor sees, not in the wider table.
  const hint = page.getByText("Upload a Shopify CSV to see matched products.");
  await visible(hint);
  const { x, width } = await hint.boundingBox();
  assert.ok(x >= 0 && x + width <= 390, `the hint spans ${x} to ${x + width}`);

  await page.locator('input[type="file"]').setInputFiles({
    name: "shop.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("Handle,Title,Variant SKU,Variant Price,Cost per item\nbox,Booster Box,BOX-1,99999.99,12345.67\n"),
  });
  await page.getByRole("button", { name: "Show USD" }).click();
  for (const [tab, lastHeader] of [["Price comparison", "Status"], ["Shopify margin", "Margin"], ["Market margin", "Margin"]]) {
    await page.getByRole("tab", { name: tab }).click();
    const table = page.getByRole("table");
    await visible(table.getByRole("cell", { name: "BOX-1", exact: true }));
    const last = table.getByRole("columnheader", { name: lastHeader });
    await last.evaluate((el) => el.closest("div").scrollTo({ left: 9999 }));
    const box = await last.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= 390, `${tab}: ${lastHeader} ends at ${box.x + box.width}`);
    const squashed = await table.evaluate((t) =>
      [...t.querySelectorAll("tbody td")].filter((td) => td.scrollWidth > td.clientWidth).map((td) => td.innerText)
    );
    assert.deepEqual(squashed, [], tab);
    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.equal(pageOverflow, 0);
  }
});

test("every volatility figure says whether it is annualised or daily", async () => {
  const page = await app.newPage(VISITORS[0]);
  await page.goto("/product/1");
  await visible(page.getByText("Volatility 30D (annualised)"));
  await page.goto("/analytics");
  await visible(page.getByRole("columnheader", { name: "Volatility 90D (daily)" }).first());
  await page.goto("/market");
  await page.getByRole("button", { name: /Show all columns/i }).click();
  await visible(page.getByRole("button", { name: /^Volatility 30D \(ann\.\)/ }));
});

test("the market table shows and sorts CAGR, drawdown and volatility before any chart is opened", async () => {
  const page = await app.newPage(VISITORS[0]);
  await page.goto("/product/4");
  const metrics = page.getByRole("heading", { name: "Return Metrics" }).locator("..");
  const tile = async (label) => {
    const text = await metrics.getByText(label).locator("..").innerText();
    return text.match(/[+-]?[\d,.]+%/)[0];
  };
  const onProductPage = [await tile(/^CAGR$/), await tile(/^Max Drawdown since/), await tile(/^Volatility 30D/)];
  assert.ok(parseFloat(onProductPage[2]) > 0, onProductPage[2]);

  await page.goto("/market", { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "Show all columns" }).click();
  await visible(page.getByRole("columnheader", { name: "CAGR" }));
  const headers = await page.getByRole("columnheader").allInnerTexts();
  const columns = [/^cagr/i, /^max dd/i, /^volatility 30d/i].map((name) => headers.findIndex((h) => name.test(h.trim())));
  const rows = page.locator("tbody tr");
  const figures = async (row) => {
    const cells = await row.locator("th, td").allInnerTexts();
    return columns.map((column) => cells[column].trim());
  };
  const pack = rows.filter({ hasText: "Booster Pack" });
  assert.deepEqual(await figures(pack), onProductPage);

  const sort = page.getByRole("button", { name: /^Volatility 30D \(ann\.\)/ });
  await sort.click();
  await sort.click();
  // Largest first: the only product whose price moved.
  assert.deepEqual(await figures(rows.first()), onProductPage);

  await rows.first().getByRole("button", { name: /show/i }).click();
  const ticks = page.locator(".recharts-yAxis-tick-labels text");
  await visible(ticks.first());
  const labels = await ticks.allTextContents(); // SVG has no innerText
  assert.ok(labels.length >= 4 && labels.length <= 8, labels.join(" "));
  // The lines are as far apart as their labels say.
  const cents = labels.map((label) => Math.round(Number(label.replace(/[^\d.]/g, "")) * 100));
  const steps = new Set(cents.slice(1).map((amount, i) => amount - cents[i]));
  assert.ok(steps.size === 1 && !steps.has(0), labels.join(" "));
  assert.deepEqual(await figures(rows.first()), onProductPage);
});
