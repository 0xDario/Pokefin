// One display currency for the whole site: CAD until the visitor picks, then
// remembered. Pages are cached and shared, so a USD visitor gets the CAD page
// and it switches in the browser.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET sku = 'BOX-1' WHERE id = 1;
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
