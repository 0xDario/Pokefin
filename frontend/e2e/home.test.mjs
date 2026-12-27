// The home page's movers, the header on every kind of screen, and what a
// visitor can do when something did not load.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'BST', 'Battle Styles', '2021-03-19', 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES
  (2, 2, 106, 'https://example.com/5', 'Rapid Strike Urshifu'),
  (2, 2, 104, 'https://example.com/6', 'Single Strike Urshifu'),
  (2, 1, 190, 'https://example.com/7', NULL),
  (2, 4, 9, 'https://example.com/8', NULL);
-- A week ago they cost 100, 100, 200 and 6.
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT p.id, CASE WHEN d < 5 THEN p.usd_price ELSE (ARRAY[100, 100, 200, 6])[p.id - 4] END,
         (now() AT TIME ZONE 'utc')::date - d + interval '4 hours'
  FROM public.products p, generate_series(0, 40) d WHERE p.id > 4;
-- The booster box has no prices from 7 to 12 days ago, and was cheaper after that.
DELETE FROM public.product_price_history WHERE product_id = 7
  AND recorded_at::date BETWEEN (now() AT TIME ZONE 'utc')::date - 12 AND (now() AT TIME ZONE 'utc')::date - 7;
UPDATE public.product_price_history SET usd_price = 180 WHERE product_id = 7
  AND recorded_at::date BETWEEN (now() AT TIME ZONE 'utc')::date - 6 AND (now() AT TIME ZONE 'utc')::date - 5;
-- A set that is in the catalogue before it is out.
INSERT INTO public.sets (generation_id, code, name, release_date, expansion_type)
  VALUES (1, 'NXT', 'Next Year Set', (now() AT TIME ZONE 'utc')::date + 20, 'Main Series');
INSERT INTO public.products (set_id, product_type_id, usd_price, url, variant) VALUES
  (3, 1, 200, 'https://example.com/9', NULL);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at)
  SELECT 9, 200, (now() AT TIME ZONE 'utc')::date - d + interval '4 hours' FROM generate_series(0, 40) d;
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED, coldCache: true });
}, { timeout: 180_000 });
after(() => app?.stop());

const openMenu = (page) => page.getByRole("button", { name: "Open main menu" }).click();
const sidewaysScroll = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

// First: once a page was read, it no longer needs the database.
test("Try again on the error page gets the page from the server again", async () => {
  const page = await app.newPage();
  const recover = `
    ALTER FUNCTION public.summaries_off() RENAME TO get_market_product_summaries;
    GRANT SELECT ON public.products TO anon, authenticated;`;
  app.stack.sql(`
    ALTER FUNCTION public.get_market_product_summaries() RENAME TO summaries_off;
    REVOKE SELECT ON public.products FROM anon, authenticated;`);
  let down = true;
  try {
    await page.goto("/product/3");
    await visible(page.getByRole("heading", { name: "Something went wrong" }));
    const again = page.getByRole("button", { name: "Try again" });
    await again.click();
    await visible(page.getByText(/^We still could not load this page/));

    // Another visitor, for whom the first try works.
    const other = await app.newPage();
    await other.goto("/product/6");
    await visible(other.getByRole("heading", { name: "Something went wrong" }));

    app.stack.sql(recover);
    down = false;
    await again.click();
    await visible(page.getByText("Kangaskhan").first());
    await other.getByRole("button", { name: "Try again" }).click();
    await visible(other.getByText("Single Strike Urshifu").first());
  } finally {
    if (down) app.stack.sql(recover);
  }
});

test("Top Movers names the exact product, once, and View all sorts by the same change", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto("/");
  const cards = page
    .getByRole("heading", { name: /^Top Movers/ })
    .locator("xpath=ancestor::section")
    .locator('a[href^="/product/"]');
  const shown = (await cards.allInnerTexts()).map((text) => text.split("\n").filter((line) => line && line !== "🃏" && line !== "No Image").join(" | "));
  // Not the pack, up 50%, nor what did not move.
  assert.deepEqual(shown, [
    "Elite Trainer Box | Rapid Strike Urshifu | Battle Styles | C$146.28 | +6.0%",
    "Elite Trainer Box | Single Strike Urshifu | Battle Styles | C$143.52 | +4.0%",
    "Booster Box | Battle Styles | C$262.20 | -5.0%",
  ]);
  await visible(page.getByText("Returns are measured on US dollar prices, so they are the same in both currencies."));

  await page.getByRole("link", { name: /^View all/ }).click();
  await page.waitForURL("**/prices?sort=change&view=flat&chart=7D");
  await visible(page.getByRole("button", { name: "7D Change ↓", pressed: true }));
  const changes = async () =>
    (await page.locator(".pf-card-flat").allInnerTexts()).map((text) => /7D: (\S+)%/.exec(text)?.[1]);
  assert.deepEqual(await changes(), ["+50.00", "+6.00", "+4.00", "0.00", "0.00", "0.00", "0.00", "0.00", "-5.00"]);
  await page.getByRole("button", { name: "7D Change ↓" }).click();
  await visible(page.getByRole("button", { name: "7D Change ↑", pressed: true }));
  assert.equal((await changes())[0], "-5.00");
});

test("a set that is not out yet is not called released", async () => {
  const page = await app.newPage();
  await page.goto("/");
  const recent = page.getByRole("heading", { name: "Recently Released" }).locator("..");
  await visible(recent.getByText("Released May 30, 2025"));
  await visible(recent.getByText("Released Mar 19, 2021"));
  assert.equal(await recent.getByText("Next Year Set").count(), 0);

  await page.goto("/prices");
  const header = page.getByRole("heading", { name: "Next Year Set" }).locator("../../..");
  assert.match(await header.innerText(), /Releases \w{3} \d+, \d{4}/);
  await page.goto("/product/9");
  const days = page.getByText("Days Since Release", { exact: true }).locator("..");
  assert.match(await days.innerText(), /--$/);
});

test("the header fits on one line at every width, signed in or not", async () => {
  const user = await app.createUser("W".repeat(32));
  for (const signedIn of [false, true]) {
    const page = await app.newPage();
    if (signedIn) {
      await page.signIn(user.email);
      await page.waitForURL("/");
    }
    await page.goto("/market");
    for (const width of [320, 360, 390, 640, 768, 820, 1000, 1023, 1024, 1100, 1279, 1280, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      const where = `at ${width} px, ${signedIn ? "signed in" : "signed out"}`;
      await visible(page.getByRole("banner").getByRole("button", { name: "CAD", pressed: true }));
      assert.equal(await sidewaysScroll(page), 0, `sideways scroll ${where}`);
      const { height, tall, right } = await page.evaluate(() => {
        const header = document.querySelector("[data-site-header]");
        const items = [...header.querySelectorAll("a, button")].map((el) => el.getBoundingClientRect());
        return {
          height: header.offsetHeight,
          tall: items.filter((box) => box.height > 48).length,
          right: Math.max(...items.map((box) => box.right)),
        };
      });
      assert.ok(height <= 65 && tall === 0, `the header wraps ${where}`);
      assert.ok(right <= width, `the header is cut off ${where}`);
    }
    await page.context().close();
  }
});

test("on a phone the currency changes without opening the filters", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  for (const path of ["/prices", "/market"]) {
    await page.goto(path);
    await page.getByRole("button", { name: "USD" }).click();
    // Market View has two cells with the price, one of them for phones.
    await visible(page.getByText("US$540.00").filter({ visible: true }).first());
    await page.getByRole("button", { name: "CAD" }).click();
    await visible(page.getByText("C$745.20").filter({ visible: true }).first());
  }
});

test("a press in the header before the page's scripts have arrived is kept", async () => {
  for (const width of [390, 1280]) {
    for (const path of ["/prices", "/market", "/", "/product/1"]) {
      const page = await app.newPage({ viewport: { width, height: 844 } });
      let release;
      const held = new Promise((r) => (release = r));
      await page.route("**/_next/static/**/*.js*", async (route) => {
        await held;
        await route.continue();
      });
      await page.goto(path, { waitUntil: "commit" });
      const header = page.getByRole("banner");
      // Twice: nothing happened the first time.
      await header.getByRole("button", { name: "USD" }).click();
      await header.getByRole("button", { name: "USD" }).click();
      if (width === 390) {
        await openMenu(page);
        await openMenu(page);
      }
      release();
      await visible(header.getByRole("button", { name: "USD", pressed: true }));
      await visible(page.getByText("US$540.00").filter({ visible: true }).first());
      if (width === 390) await visible(page.locator("#mobile-nav").getByRole("link", { name: "Prices" }));
      await page.context().close();
    }
  }
});

test("a chart range the visitor has left does not change what the cards say", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  const fail = (route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  const card = page.locator(".pf-card-grouped").first();
  const again = page.getByRole("button", { name: "Load chart again" });

  // Holds the requests for the 3M that /prices opens with; the ones after them
  // are for 1Y.
  async function openAndPick1Y(answer1Y) {
    const held = [];
    let holding = true;
    await page.unrouteAll();
    await page.route("**/rest/v1/product_price_history*", (route) =>
      holding ? void held.push(route) : answer1Y(route)
    );
    await page.goto("/prices");
    await page.waitForFunction(() => document.querySelector(".pf-card-grouped button")?.textContent === "Loading chart…");
    while (held.length === 0) await page.waitForTimeout(50);
    await page.waitForTimeout(500);
    holding = false;
    await page.getByRole("radio", { name: "1Y" }).click();
    return held;
  }

  const slow3M = await openAndPick1Y((route) => route.fallback());
  await card.getByRole("button", { name: "Show full chart" }).click();
  const chart = card.getByRole("button", { name: "Hide chart" });
  await visible(chart);
  await Promise.all(slow3M.map(fail));
  await page.waitForTimeout(500);
  await visible(chart);
  assert.equal(await again.count(), 0);

  const late3M = await openAndPick1Y(fail);
  await visible(again.first());
  await Promise.all(
    late3M.map(async (route) => {
      const answered = page.waitForEvent("requestfinished", (request) => request === route.request());
      await route.continue();
      await answered;
    })
  );
  await page.waitForTimeout(500);
  await visible(card.getByRole("button", { name: "Load chart again" }));
  await visible(card.getByText("Chart did not load"));
  assert.equal(await card.locator("polyline").count(), 0, "the 3M line under a picked 1Y");
  // The 3M that came is kept, and shown once it is picked.
  await page.getByRole("radio", { name: "3M" }).click();
  await card.locator("polyline").waitFor({ state: "attached" });
  assert.equal(await card.getByRole("button", { name: "Load chart again" }).count(), 0);
});

test("a card never shows one chart range as another", async () => {
  for (const width of [390, 1280]) {
    const page = await app.newPage({ viewport: { width, height: 900 } });
    const held = [];
    let holding = false;
    await page.route("**/rest/v1/product_price_history*", (route) =>
      holding ? void held.push(route) : route.fallback()
    );
    const answer = async (how) => {
      while (held.length === 0) await page.waitForTimeout(50);
      await page.waitForTimeout(300);
      holding = false;
      await Promise.all(held.splice(0).map(how));
    };
    const pick = (range) => page.getByRole("radio", { name: range }).click();

    // 40 days of prices, 6 dollars up five days ago.
    await page.goto("/prices?view=flat&chart=3M&q=rapid");
    const card = page.locator(".pf-card-flat");
    await card.getByRole("button", { name: "Show full chart" }).click();
    const figures = card.getByText(/ return: |^Return since /);
    await visible(figures);
    if (width === 390) await page.getByRole("button", { name: /^Filters/ }).click();
    const { height } = await card.boundingBox();

    const expectLoading = async () => {
      await visible(card.getByRole("button", { name: "Loading chart…" }));
      assert.equal(await figures.isVisible(), false, "figures of another range");
      assert.equal(await card.locator("polyline").count(), 0, "line of another range");
    };
    // 1Y shows three returns, 3M two: one line more.
    const keepsHeight = async () => Math.abs((await card.boundingBox()).height - height) < 30;
    holding = true;
    await pick("1Y");
    await expectLoading();
    assert.ok(await keepsHeight(), "the card jumps while loading");
    await answer((route) => route.fulfill({ status: 500, contentType: "application/json", body: "{}" }));
    await visible(card.getByText("Chart did not load"));

    holding = true;
    await card.getByRole("button", { name: "Load chart again" }).click();
    await expectLoading();
    // The failure closed the chart, so this one opens again, in a few frames.
    for (let i = 0; !(await keepsHeight()); i++) {
      assert.ok(i < 40, "no room for the chart on a retry");
      await page.waitForTimeout(50);
    }
    await answer((route) => route.continue());
    await visible(card.getByRole("button", { name: "Hide chart" }));
    await visible(figures);

    // The year is still loaded, but the line is the week's.
    const points = async () => (await card.locator("polyline").getAttribute("points")).split(" ").length;
    assert.equal(await points(), 41);
    await pick("7D");
    await visible(card.getByText(/^7D: /));
    assert.equal(await points(), 8);
    await page.context().close();
  }
});

test("a line agrees with the return beside it when prices are missing at the start of the range", async () => {
  for (const width of [390, 1280]) {
    const page = await app.newPage({ viewport: { width, height: 900 } });
    await page.goto("/prices?view=flat&chart=7D&q=battle");
    const card = page.locator(".pf-card-flat").filter({ has: page.locator('a[href="/product/7"]') });
    const line = async () => {
      const polyline = card.locator("polyline");
      await polyline.waitFor({ state: "attached" });
      return [await polyline.getAttribute("stroke"), await polyline.getAttribute("points")];
    };
    await visible(card.getByText("-5.00%"));
    const direct = await line();
    // From the 200 of 13 days ago, down, not from the 180 of 6 days ago, up.
    assert.equal(direct[0], "#e11d48");
    assert.equal(direct[1].split(" ").length, 8);

    if (width === 390) await page.getByRole("button", { name: /^Filters/ }).click();
    await page.getByRole("radio", { name: "1Y" }).click();
    await visible(card.getByText("Loading chart…"));
    await visible(card.getByRole("button", { name: "Show full chart" }));
    await page.getByRole("radio", { name: "7D" }).click();
    await visible(card.getByText("7D:"));
    assert.deepEqual(await line(), direct);
    await page.context().close();
  }
});

test("every item of the phone menu can be reached on a low screen", async () => {
  const user = await app.createUser();
  const page = await app.newPage({ viewport: { width: 667, height: 320 } });
  await page.signIn(user.email);
  await page.waitForURL("/");
  await openMenu(page);
  const signOut = page.locator("#mobile-nav").getByRole("button", { name: "Sign Out" });
  await page.locator("#mobile-nav").hover();
  await page.mouse.wheel(0, 1000);
  await page.waitForTimeout(300);
  const box = await signOut.boundingBox();
  assert.ok(box.y + box.height <= 320, `Sign Out ends at ${box.y + box.height}`);
  assert.equal(await page.evaluate(() => window.scrollY), 0, "the page behind the menu moved");
  await signOut.click();
  await page.locator("footer").getByRole("link", { name: "Sign In" }).waitFor();
});

test("Back closes the menu that was open", async () => {
  const user = await app.createUser();
  for (const width of [390, 1280]) {
    const page = await app.newPage({ viewport: { width, height: 844 } });
    await page.signIn(user.email);
    await page.waitForURL("/");
    if (width === 390) await openMenu(page);
    await page.getByRole("banner").getByRole("link", { name: "Market View" }).click();
    await page.waitForURL("**/market");
    if (width === 390) await openMenu(page);
    else await page.getByRole("banner").getByRole("button", { name: user.username }).click();
    const menu = page.locator("#mobile-nav, #user-menu");
    await visible(menu);
    await page.goBack();
    await page.waitForURL("/");
    await menu.waitFor({ state: "detached" });

    // The footer knows who is signed in too.
    assert.equal(await page.locator("footer").getByRole("link", { name: /^Sign/ }).count(), 0);
    await visible(page.locator("footer").getByRole("link", { name: "Account Settings" }));
    await page.context().close();
  }
});

test("a failed sign-out leaves the visitor where they are, and says so", async () => {
  const user = await app.createUser();
  const page = await app.newPage({ viewport: { width: 1280, height: 800 } });
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/account");
  await page.route("**/api/auth/sign-out", (route) => route.abort());
  await page.getByRole("banner").getByRole("button", { name: user.username }).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  await visible(page.getByText(/^We couldn't sign you out/));
  assert.equal(new URL(page.url()).pathname, "/account");
});

test("charts that did not load say so, and one press loads them all", async () => {
  const page = await app.newPage({ viewport: { width: 1280, height: 900 } });
  let down = true;
  await page.route("**/rest/v1/product_price_history*", (route) =>
    down ? route.fulfill({ status: 500, contentType: "application/json", body: "{}" }) : route.fallback()
  );
  for (const path of ["/prices", "/"]) {
    down = true;
    await page.goto(path);
    if (path === "/") await page.getByRole("heading", { name: "Recently Released" }).scrollIntoViewIfNeeded();
    const again = page.getByRole("button", { name: "Load chart again" });
    await visible(again.nth(1));
    assert.equal(await page.locator(".pf-card-flat, .pf-card-grouped").first().locator(".animate-pulse").count(), 0);
    down = false;
    await again.first().click();
    await visible(page.getByRole("button", { name: "Show full chart" }).nth(1));
    await again.first().waitFor({ state: "detached" });
  }
});

test("Back to the home page finds the opened charts, and the card where it was tapped", async () => {
  for (const width of [390, 1280]) {
    const page = await app.newPage({ viewport: { width, height: 844 } });
    await page.goto("/", { waitUntil: "networkidle" });
    const cards = page.locator(".pf-card-flat");
    await cards.first().getByRole("button", { name: "Show full chart" }).click();
    await visible(cards.first().locator(".recharts-surface").first());
    const opened = await cards.first().getByRole("link").first().getAttribute("href");
    const movers = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Top Movers/ }) }).locator(".overflow-x-auto");
    if (width === 390) await movers.evaluate((row) => { row.scrollLeft = 100; });
    // The last card is in another row, or far to the right in the same one.
    const link = cards.last().getByRole("link").nth(1);
    await link.scrollIntoViewIfNeeded();
    await page.waitForTimeout(500);
    const place = async () => {
      const { x, y } = await link.boundingBox();
      return { x: Math.round(x), y: Math.round(y), open: await page.getByRole("button", { name: "Hide chart" }).count(),
        movers: await movers.evaluate((row) => row.scrollLeft) };
    };
    const before = await place();
    assert.deepEqual([before.open, before.movers], [1, width === 390 ? 100 : 0]);
    await link.click();
    await page.waitForURL("**/product/*");
    await page.goBack();
    await cards.first().locator(".recharts-surface").first().waitFor({ state: "attached" });
    await page.waitForTimeout(500);
    assert.deepEqual(await place(), before);

    // /prices has open charts of its own.
    const sameProduct = page.locator(".pf-card-grid > *").filter({ has: page.locator(`a[href="${opened}"]`) });
    await page.locator('main a[href^="/prices?sort=change"]').first().click();
    await page.waitForURL("**/prices?*");
    await sameProduct.scrollIntoViewIfNeeded();
    await visible(sameProduct.getByRole("button", { name: /^(Show full|Hide) chart/ }));
    assert.equal(await page.getByRole("button", { name: "Hide chart" }).count(), 0);
    await page.context().close();
  }
});
