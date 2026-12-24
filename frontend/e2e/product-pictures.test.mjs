// A product page's main picture is in the first HTML and shows without waiting
// for any JavaScript. The smaller ones below it use the small files.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { startApp, visible } from "./app.mjs";

const IMAGES = "https://images.supabase.co/storage/v1/object/public/products";
const SEED = `${readFileSync(new URL("./seed.sql", import.meta.url), "utf8")}
UPDATE public.products SET image_url = '${IMAGES}/' || id || '.png';`;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

/** Serves the product pictures, except those in `missing`, and records what was asked for. */
async function servePictures(page, missing = []) {
  const asked = [];
  await page.route(`${IMAGES}/**`, (route) => {
    const name = route.request().url().split("/").at(-1);
    asked.push(name);
    return missing.includes(name)
      ? route.fulfill({ status: 404, body: "" })
      : route.fulfill({ contentType: "image/png", body: PNG });
  });
  return asked;
}

test("a product's picture shows before any JavaScript runs", async () => {
  const page = await app.newPage({ javaScriptEnabled: false });
  const asked = await servePictures(page);
  await page.goto("/product/1", { waitUntil: "networkidle" });

  const preload = page.locator('head link[rel="preload"][as="image"]');
  assert.equal(await preload.count(), 1);
  assert.equal(await preload.getAttribute("href"), `${IMAGES}/1.png`);
  assert.equal(await preload.getAttribute("fetchpriority"), "high");

  const picture = page.getByAltText("Destined Rivals Booster Box", { exact: true });
  assert.equal(await picture.evaluate((e) => getComputedStyle(e).opacity), "1");
  assert.equal(await picture.evaluate((e) => e.complete && e.naturalWidth > 0), true);
  assert.equal(await picture.getAttribute("loading"), null);
  assert.equal(asked.filter((name) => name === "1.png").length, 1, "preloaded and shown with one download");
});

test("the other products of the set use small pictures, or the original when there is no small one", async () => {
  const page = await app.newPage();
  const asked = await servePictures(page, ["3_thumb.webp"]);
  await page.goto("/product/1", { waitUntil: "networkidle" });
  const src = (id) => page.locator(`a[href="/product/${id}"] img`).first();
  await src(2).scrollIntoViewIfNeeded();
  await page.waitForLoadState("networkidle");
  assert.equal(await src(2).getAttribute("src"), `${IMAGES}/2_thumb.webp`);
  assert.equal(await src(3).getAttribute("src"), `${IMAGES}/3.png`);
  for (const id of [2, 3]) await page.waitForFunction((e) => getComputedStyle(e).opacity === "1", await src(id).elementHandle());
  assert.ok(!asked.includes("2.png"), asked.join(" "));
});

test("a product whose picture is gone says so instead of showing a broken one", async () => {
  const page = await app.newPage();
  await servePictures(page, ["1.png"]);
  await page.goto("/product/1", { waitUntil: "networkidle" });
  await visible(page.getByText("No Image").first());
  assert.equal(await page.getByAltText("Destined Rivals Booster Box", { exact: true }).count(), 0);
});
