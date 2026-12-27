// What Market View, Set Analytics, a product, the portfolio and the home page look like on paper.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";
import { letterPages } from "./pdf.mjs";

const TODAY = "(now() AT TIME ZONE 'utc')::date";
const SETS = 30;
const PRODUCTS = SETS * 4;
const IMAGES = "https://images.supabase.co/storage/v1/object/public/products";
// Enough sets and products for several pages, with long names and wide figures.
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
DELETE FROM public.product_price_history;
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  SELECT 1, 'S' || i, 'Prismatic Evolutions ' || i, date '2024-01-01' + i, 'Special Expansion' FROM generate_series(2, ${SETS}) i;
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant)
  SELECT s, t, 12000 + s + t, 'https://example.com/' || s || '/' || t, CASE t WHEN 3 THEN 'Blaziken & Volcanion' END
  FROM generate_series(2, ${SETS}) s, generate_series(1, 4) t;
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, round((p.usd_price * (1 - d * 0.0021))::numeric, 2), ${TODAY} - d + interval '4 hours'
  FROM public.products p, generate_series(0, 420) d;
INSERT INTO public.product_sales_history (product_id, bucket_date, granularity, quantity_sold)
  SELECT p.id, ${TODAY} - d, 'day', CASE WHEN d < 31 THEN 90 ELSE 7 END FROM public.products p, generate_series(0, 70) d;
UPDATE public.products SET image_url = '${IMAGES}/' || id || '.png' WHERE set_id = ${SETS};
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 240_000 });
after(() => app?.stop());

const ORIENTATIONS = [
  // The width of Letter paper between those margins, in CSS pixels.
  { name: "portrait", landscape: false, width: 739 },
  { name: "landscape", landscape: true, width: 979 },
];

const KEY_COLUMNS = ["#", "Product", "Set", "Price", "7D", "1M", "3M", "Units sold (30d)", "Volume trend"];
const ALL_COLUMNS = [
  "#", "Product", "Set", "Price", "Release", "Days Since", "Price/Day", "CAGR", "Max DD 1Y", "Volatility 30D (ann.)",
  "7D", "1M", "3M", "6M", "1Y", "Units sold (30d)", "Volume trend",
];
const SET_COLUMNS = [
  "Rank", "Set", "Release", "Days Since", "Products", "Avg 30D", "Avg 90D", "Avg 1Y", "Med 30D", "Med 90D", "Med 1Y",
  "Consistency 90D", "Consistency 1Y", "Volatility 90D (daily)", "Max Drawdown 1Y", "Trend 90D (per day)",
  "Trend 1Y (per day)", "Price/Day", "Momentum", "Invest Score",
];

const scrollToMiddle = (page) =>
  page.evaluate(async () => {
    window.scrollTo(0, document.documentElement.scrollHeight / 2);
    // The table's head has followed.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

for (const { what, url, columns, rows, row } of [
  { what: "Market View", url: "/market", columns: KEY_COLUMNS, rows: PRODUCTS, row: /Scarlet&Violet\// },
  { what: "Market View with all columns", url: "/market?cols=all", columns: ALL_COLUMNS, rows: PRODUCTS, row: /Scarlet&Violet\// },
  { what: "Set Analytics", url: "/analytics", columns: SET_COLUMNS, rows: SETS, row: /Scarlet&Violet·/ },
]) {
  test(`${what}: every page has every column with its name, and no row is covered or cut`, async () => {
    const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(url);
    await visible(page.getByText(/Destined Rivals/).first());
    await scrollToMiddle(page);

    for (const { name, landscape } of ORIENTATIONS) {
      const pages = await letterPages(page, { landscape });
      // Without the table of the top ten sets, which has fewer columns.
      const start = Math.max(0, pages.findIndex((text) => text.includes("AllSetMetrics")));
      const printed = pages.slice(start).filter((text) => row.test(text));
      assert.ok(printed.length > 1, `${name}: ${printed.length} pages`);
      const headings = columns.join("").replaceAll(" ", "");
      for (const text of printed) assert.ok(text.includes(headings), `${name}: ${text.slice(0, 400)}`);
      const found = pages.join("").split(row).length - 1;
      assert.equal(found, what === "Set Analytics" ? rows + 10 : rows, name);
      // The logo at the top of the first page only; the footer has one, too.
      assert.deepEqual(pages.slice(1, -2).filter((text) => text.includes("Pokéfin")), [], name);
    }

    // Text beyond the edge of the paper is in the file as well, so measure it.
    for (const currency of ["CAD", "USD"]) {
      await page.emulateMedia({ media: "screen" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: currency }).first().click();
      await page.emulateMedia({ media: "print" });
      for (const { name, width } of ORIENTATIONS) {
        await page.setViewportSize({ width, height: 900 });
        const wide = await page.locator(".pf-sticky-table").evaluateAll((tables) =>
          tables.flatMap((table) => {
            const { left, right } = table.getBoundingClientRect();
            return [...table.querySelectorAll("table, tr :is(td, th)")]
              .filter((cell) => {
                const box = cell.getBoundingClientRect();
                return box.width > 0 && (box.left < left - 1 || box.right > right + 1 || cell.scrollWidth > cell.clientWidth + 1);
              })
              .map((cell) => `${cell.textContent.slice(0, 40)} ${cell.scrollWidth} in ${cell.clientWidth}`);
          })
        );
        assert.deepEqual(wide.slice(0, 5), [], `${name}, ${currency}`);
        assert.ok(await page.locator(".pf-sticky-table").evaluateAll((all, max) => all.every((t) => t.getBoundingClientRect().right <= max), width));
      }
    }
  });
}

/** The charts of a page on paper that is narrower than the window, before they can measure it again. */
const chartsOnPaper = (page) =>
  page.evaluate(() => {
    document.body.style.width = "739px";
    const charts = [...document.querySelectorAll(".recharts-surface")].map((surface) => {
      const chart = surface.getBoundingClientRect();
      const frame = surface.closest(".recharts-responsive-container").parentElement.getBoundingClientRect();
      return {
        width: Math.round(chart.width),
        height: Math.round(chart.height),
        cut: chart.left < frame.left - 1 || chart.right > frame.right + 1 || chart.bottom > frame.bottom + 1,
        paper: chart.right <= 739,
      };
    });
    document.body.style.width = "";
    return charts;
  });

test("the chart of an opened row and of a product fits on the paper, with its last day", async () => {
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("/product/5");
  await visible(page.locator(".recharts-surface"));
  await page.emulateMedia({ media: "print" });
  const [chart] = await chartsOnPaper(page);
  assert.ok(chart.width > 600 && chart.height > 100 && !chart.cut && chart.paper, JSON.stringify(chart));

  await page.emulateMedia({ media: "screen" });
  await page.goto("/market");
  await page.getByRole("button", { name: /^Show price chart/ }).nth(2).click();
  await visible(page.locator(".recharts-surface"));
  await page.emulateMedia({ media: "print" });
  const [opened] = await chartsOnPaper(page);
  assert.ok(opened.width > 500 && opened.height > 50 && !opened.cut && opened.paper, JSON.stringify(opened));
  // It does not make its table wider than the paper either.
  for (const { landscape } of ORIENTATIONS) {
    const text = (await letterPages(page, { landscape })).find((it) => it.includes("Pricehistory"));
    assert.ok(text.includes(KEY_COLUMNS.join("").replaceAll(" ", "")), text);
  }
});

test("a printed portfolio keeps each holding whole, its heading with the first, and its charts on the paper", async () => {
  const user = await app.createUser();
  app.stack.sql(`insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date, notes)
    select p.id, 4 + n, 1 + n % 3, 40 + n, ${TODAY} - n * 9, case n when 1 then 'First of a long note. ' || repeat('Bought at a fair. ', 20) || 'Its last words.' end
    from public.portfolios p, generate_series(1, 25) n where p.user_id = '${user.id}'`);
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/portfolio");
  await visible(page.getByText("Holdings (25)"));
  await page.waitForFunction(() => document.querySelectorAll(".recharts-surface").length === 2);

  for (const { name, landscape } of ORIENTATIONS) {
    const pages = await letterPages(page, { landscape });
    const count = (text, part) => text.split(part).length - 1;
    assert.equal(count(pages.join(""), "Qty:"), 25, name);
    for (const text of pages) assert.equal(count(text, "Qty:"), count(text, "MarketValue"), `${name}: ${text}`);
    assert.match(pages.find((text) => text.includes("Holdings(25)")), /Holdings\(25\).*Qty:/, name);
    assert.match(pages.find((text) => text.includes("PortfolioValue")), /C\$/, name);
    assert.doesNotMatch(pages.join(""), /AddHolding|Showthewholenote|G\/L%/, name);
  }

  await page.emulateMedia({ media: "print" });
  // Folded on the screen. Paper has no button to open it.
  const note = page.getByText("Its last words.");
  assert.ok(await note.evaluate((el) => el.scrollHeight <= el.clientHeight + 1));
  const [ring, value] = await chartsOnPaper(page);
  assert.ok(ring.width >= 110 && !ring.cut && ring.paper, JSON.stringify(ring));
  assert.ok(value.width > 500 && value.height > 100 && !value.cut && value.paper, JSON.stringify(value));
});

test("the home page's rows of products go on in the next line, and a picture still on its way leaves no word", async () => {
  const page = await app.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route(`${IMAGES}/**`, () => {});
  await page.goto("/");
  await visible(page.getByRole("heading", { name: "Recently Released" }));
  await visible(page.getByText("Loading…").first());
  assert.doesNotMatch((await letterPages(page)).join(""), /Loading|Showfullchart/);

  await page.emulateMedia({ media: "print" });
  for (const { name, width } of ORIENTATIONS) {
    await page.setViewportSize({ width, height: 900 });
    const cards = await page.locator('main a[href^="/product/"]').evaluateAll((all) => all.map((card) => card.getBoundingClientRect().right));
    assert.ok(cards.length > 10, `${name}: ${cards.length}`);
    assert.deepEqual(cards.filter((right) => right > width), [], name);
  }
});
