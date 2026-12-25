// The site when no exchange rate can be read (it must never invent one), and the
// Box Calculator when the server had no pack prices either.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
DELETE FROM public.exchange_rates;
UPDATE public.products SET active = false WHERE id = 4; -- the only booster pack
`;
const NOTICE = "We could not get the exchange rate, so prices are in US dollars for now.";

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

test("prices are in US dollars, the page says why, and CAD comes back with the rate", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  for (const path of ["/", "/prices", "/market", "/analytics", "/product/1", "/box-calculator"]) {
    await page.goto(path);
    await visible(page.getByText(NOTICE).filter({ visible: true }).first());
    const text = await page.locator("body").innerText();
    assert.ok(!text.includes("C$"), path);
    assert.ok(!text.includes("1 USD ="), path);
  }
  await page.goto("/compare");
  await visible(page.getByText(/^We could not get the exchange rate, so market prices are in US dollars/));

  await page.goto("/product/1");
  await visible(page.getByText("US$540.00").first());
  await visible(page.getByText(NOTICE));
  app.stack.sql("INSERT INTO public.exchange_rates (usd_to_cad) VALUES (1.38);");
  await page.getByRole("button", { name: /CAD/ }).click();
  await visible(page.getByText("C$745.20").first());
  await visible(page.getByText("1 USD = 1.3800 CAD"));
  assert.equal(await page.getByText(NOTICE).count(), 0);
});

test("the box calculator says that prices did not load, and still opens a shared recipe", async () => {
  const owner = await app.createUser();
  const code = app.stack.sql(
    `insert into public.box_recipes (user_id, name, retail_price, promo_value, packs, currency, is_public)
     values ('${owner.id}', 'Shared box', 45, 0, '[{"set_id": 1, "quantity": 4}]', 'USD', true) returning share_code`
  );
  const page = await app.newPage();
  let failing = true;
  await page.route("**/rest/v1/rpc/get_market_product_summaries", (route) =>
    failing ? route.fulfill({ status: 500, json: { code: "57014", message: "timeout" } }) : route.continue()
  );
  await page.goto(`/box-calculator?recipe=${code}`);
  await visible(page.getByText("We could not load the booster pack prices."));
  await page.waitForFunction(() => document.querySelector('[aria-label="Recipe name"]').value === "Shared box");
  await visible(page.getByText("Price not loaded"));

  failing = false;
  app.stack.sql("UPDATE public.products SET active = true WHERE id = 4;");
  await page.getByRole("button", { name: "Try again" }).click();
  await visible(page.getByText("Fair Price", { exact: true }).or(page.getByText("Overpriced", { exact: true })));
  await visible(page.getByRole("button", { name: "Remove Destined Rivals" }));
  assert.equal(await page.getByText("We could not load the booster pack prices.").count(), 0);
});
