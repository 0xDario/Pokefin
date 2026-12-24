// The site when no exchange rate can be read. It must never invent one.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
DELETE FROM public.exchange_rates;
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
