// The second click of a double click must not hit what appeared under it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

let app;
before(async () => {
  app = await startApp({ seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8") });
}, { timeout: 180_000 });
after(() => app?.stop());

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };

async function signedIn(contextOptions) {
  const user = await app.createUser();
  const page = await app.newPage(contextOptions);
  await page.signIn(user.email);
  await page.waitForURL("/");
  return { page, user };
}

const centreOf = async (locator) => {
  const { x, y, width, height } = await locator.boundingBox();
  return [x + width / 2, y + height / 2];
};

test("a double tap on Delete asks, and deletes nothing", async () => {
  const { page, user } = await signedIn(PHONE);
  app.stack.sql(`
    insert into public.portfolio_holdings (portfolio_id, product_id, quantity, purchase_price_usd, purchase_date)
    select p.id, 1, n, 100, current_date - n from public.portfolios p, generate_series(1, 5) n
     where p.user_id = '${user.id}'`);
  const count = () =>
    app.stack.sql(`select count(*) from public.portfolio_holdings h join public.portfolios p on p.id = h.portfolio_id where p.user_id = '${user.id}'`);
  await page.goto("/portfolio");
  const trash = page.getByRole("button", { name: /^Delete/ }).nth(2);
  await visible(trash);
  assert.equal(count(), "5");
  // The question opens in the middle of the screen, with its red button there.
  for (const at of [430, 450, 470]) {
    const [, y] = await centreOf(trash);
    await page.evaluate((by) => window.scrollBy(0, by), y - at);
    await page.waitForTimeout(100);
    const place = await centreOf(trash);
    await page.touchscreen.tap(...place);
    await page.waitForTimeout(120);
    await page.touchscreen.tap(...place);
    await visible(page.getByRole("dialog"));
    await page.waitForTimeout(500);
    assert.equal(count(), "5");
    await page.getByRole("button", { name: "Cancel" }).tap();
    await page.getByRole("dialog").waitFor({ state: "detached" });
    await page.waitForTimeout(500);
  }
  // Read and meant, it still deletes.
  await trash.tap();
  await page.waitForTimeout(600);
  await page.getByRole("button", { name: "Delete holding" }).tap();
  await page.getByRole("dialog").waitFor({ state: "detached" });
  assert.equal(count(), "4");
});

test("a double click opens a dialog and leaves it open", async () => {
  const { page } = await signedIn({ viewport: { width: 1440, height: 900 } });
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Add Holding" }).first().dblclick({ delay: 40 });
  await page.waitForTimeout(300);
  await visible(page.getByRole("dialog"));
});

test("a second click on Save does not share the recipe, at once or a second later", async () => {
  for (const [wait, contextOptions] of [
    [0, { viewport: { width: 1440, height: 900 } }],
    [900, { viewport: { width: 1440, height: 900 } }],
    [900, { viewport: { width: 700, height: 900 } }],
    [900, PHONE],
  ]) {
    await savesTwice(wait, contextOptions);
  }
});

async function savesTwice(wait, contextOptions) {
  const { page, user } = await signedIn(contextOptions);
  await page.goto("/box-calculator");
  await page.getByLabel("Recipe name").fill("Mine alone");
  await page.locator("select").first().selectOption({ index: 1 });
  await page.getByRole("button", { name: "Add Packs" }).click();
  const place = await centreOf(page.getByRole("button", { name: "Save", exact: true }));
  await page.mouse.click(...place);
  await visible(page.getByRole("button", { name: "Make shareable" }));
  await page.waitForTimeout(wait);
  await page.mouse.click(...place);
  await page.waitForTimeout(500);
  const where = `${contextOptions.viewport.width} px, ${wait} ms later`;
  assert.equal(app.stack.sql(`select string_agg(is_public::text, ',') from public.box_recipes where user_id = '${user.id}'`), "false", where);
}

test("New keeps its place when the buttons for sharing appear", async () => {
  for (const viewport of [PHONE.viewport, { width: 320, height: 640 }, { width: 1440, height: 900 }]) {
    const { page, user } = await signedIn({ ...PHONE, viewport });
    await page.goto("/box-calculator");
    await page.getByLabel("Recipe name").fill("Mine alone");
    await page.locator("select").first().selectOption({ index: 1 });
    await page.getByRole("button", { name: "Add Packs" }).click();
    const place = await centreOf(page.getByRole("button", { name: "New", exact: true }));
    await page.getByRole("button", { name: "Save", exact: true }).tap();
    await visible(page.getByRole("button", { name: "Make shareable" }));
    await page.touchscreen.tap(...place);
    // The next recipe has begun, and the one before is still private.
    await page.waitForFunction(() => document.querySelector('[aria-label="Recipe name"]').value === "My Collection Box");
    assert.equal(app.stack.sql(`select string_agg(is_public::text, ',') from public.box_recipes where user_id = '${user.id}'`), "false", `${viewport.width} px`);
  }
});

test("the buttons for sharing do not appear on Show saved recipes either", async () => {
  // 300 px is a phone of 375 px with the page enlarged to 125%.
  for (const width of [300, 320, 344, 360, 390]) {
    const { page, user } = await signedIn({ ...PHONE, viewport: { width, height: 740 } });
    app.stack.sql(`
      insert into public.box_recipes (user_id, name, retail_price, promo_value, packs, currency)
      values ('${user.id}', 'Older box', 100, 0, '[{"set_id":1,"quantity":4}]', 'CAD')`);
    await page.goto("/box-calculator");
    await page.getByLabel("Recipe name").fill("Mine alone");
    await page.locator("select").first().selectOption({ index: 1 });
    await page.getByRole("button", { name: "Add Packs" }).click();
    const place = await centreOf(page.getByRole("button", { name: "Show saved recipes (1)" }));
    await page.getByRole("button", { name: "Save", exact: true }).tap();
    await visible(page.getByRole("button", { name: "Make shareable" }));
    await page.touchscreen.tap(...place);
    // Below 320 px the link has moved down a little, and the tap hits nothing.
    if (width >= 320) await visible(page.getByRole("button", { name: "Hide saved recipes" }));
    // Time enough for a request that must not be sent.
    await page.waitForTimeout(500);
    assert.equal(app.stack.sql(`select string_agg(is_public::text, ',') from public.box_recipes where user_id = '${user.id}'`), "false,false", `${width} px`);
  }
});

test("a double tap on Search does not press what is there on the page of results", async () => {
  // The second time the taps come before the scripts of the first page.
  for (const [from, scripts] of [["/", true], ["/", false], ["/product/99999", true]]) {
    const page = await app.newPage(PHONE);
    // However slow this machine is, the second tap comes in time.
    await page.addInitScript(() => {
      const click = JSON.parse(sessionStorage.getItem("lastClick"));
      if (click) sessionStorage.setItem("lastClick", JSON.stringify({ ...click, at: performance.timeOrigin + performance.now() + 5000 }));
    });
    const volume = page.getByRole("button", { name: "Volume", exact: true });
    await page.goto("/prices?q=booster", { waitUntil: "networkidle" });
    const [x, y] = await centreOf(volume);

    let blocked = !scripts;
    await page.route("**/_next/static/chunks/*.js", (route) => (blocked ? route.abort() : route.continue()));
    await page.goto(from, { waitUntil: "networkidle" });
    await page.getByLabel("Search sealed products").fill("booster");
    // At some widths Search is where a sort button is on the next page. Here always.
    const search = page.getByRole("button", { name: "Search", exact: true });
    await search.evaluate((button, [left, top]) => {
      button.style.cssText = `position: fixed; left: ${left - 30}px; top: ${top - 15}px; width: 60px; height: 30px; z-index: 99; padding: 0`;
    }, [x, y]);
    blocked = false;
    await page.touchscreen.tap(x, y);
    await page.waitForURL("/prices?q=booster", { waitUntil: "commit" });
    await visible(volume);
    assert.equal(await page.evaluate(([left, top]) => document.elementFromPoint(left, top).closest("button")?.textContent, [x, y]), "Volume");
    await page.touchscreen.tap(x, y);
    await page.waitForLoadState("networkidle");
    // A press that was remembered for later would show by now.
    await page.waitForTimeout(300);
    assert.equal(new URL(page.url()).search, "?q=booster", `from ${from}, scripts ${scripts}`);
  }
});

test("quick taps on neighbours all count", async () => {
  const page = await app.newPage(PHONE);
  await page.goto("/product/1");
  await page.getByRole("radio", { name: "7D" }).scrollIntoViewIfNeeded();
  for (const range of ["7D", "1M", "6M", "1Y", "6M"]) {
    await page.touchscreen.tap(...(await centreOf(page.getByRole("radio", { name: range }))));
    await visible(page.getByRole("radio", { name: range, checked: true }));
  }
});

test("a quick correction to the choice right below counts", async () => {
  const { page } = await signedIn({ ...PHONE, viewport: { width: 320, height: 640 } });
  await page.goto("/portfolio");
  await page.getByRole("button", { name: "Import", exact: true }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Collectr CSV content").fill(
    "Product Name,Set,Quantity,Average Cost Paid\nDestined Rivals Booster Box,Destined Rivals,1,300"
  );
  await dialog.getByRole("button", { name: "Process CSV" }).click();
  const [usd, cad] = [dialog.getByText("US dollars (USD)"), dialog.getByText("Canadian dollars (CAD)")];
  await visible(usd);
  await page.waitForTimeout(600);
  const [above, below] = [await centreOf(usd), await centreOf(cad)];
  assert.ok(below[1] > above[1], "the choices are not below each other");
  // The same column, as a thumb would do it.
  await page.touchscreen.tap(...above);
  await page.waitForTimeout(80);
  await page.touchscreen.tap(above[0], below[1]);
  await visible(dialog.getByRole("radio", { name: /Canadian dollars/, checked: true }));
  await page.waitForTimeout(80);
  await page.touchscreen.tap(...above);
  await visible(dialog.getByRole("radio", { name: /US dollars/, checked: true }));
});
