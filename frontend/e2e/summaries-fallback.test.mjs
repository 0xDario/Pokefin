// The site when get_market_product_summaries fails, as it does in production
// when it passes the 3 second limit: pages read the tables instead.

import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
ALTER FUNCTION public.get_market_product_summaries() RENAME TO get_market_product_summaries_off;
-- Product 2 was last priced before the year of history the pages read; product 3 never.
DELETE FROM public.product_price_history WHERE product_id IN (2, 3);
INSERT INTO public.product_price_history (product_id, usd_price, recorded_at) VALUES
  (2, 170, '2025-06-01 04:00:00'), (2, 180, '2025-06-10 00:30:00');
`;

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

test("cards still show prices, and the true day a stale product was last priced", async () => {
  const page = await app.newPage();
  await page.goto("/");
  await visible(page.getByText("$540.00").first());
  await visible(page.getByText("No current price, last recorded Jun 9, 2025"));
  await visible(page.getByText("No current price yet"));
});

test("the product page gives the same day", async () => {
  const page = await app.newPage();
  await page.goto("/product/2");
  await visible(page.getByText("No current price — last recorded Jun 9, 2025"));
  await page.goto("/product/3");
  await visible(page.getByText("No current price — this product has never been priced"));
});
