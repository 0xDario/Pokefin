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

test("while a product's picture downloads, a grey shape holds its place", async () => {
  const page = await app.newPage();
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route(`${IMAGES}/**`, async (route) => {
    await held;
    await route.fulfill({ contentType: "image/png", body: PNG });
  });
  await page.goto("/product/1", { waitUntil: "domcontentloaded" });
  const picture = page.getByAltText("Destined Rivals Booster Box", { exact: true });
  const look = () => picture.evaluate((e) => {
    const { opacity, backgroundImage } = getComputedStyle(e);
    const { width, height } = e.getBoundingClientRect();
    return { opacity, grey: backgroundImage !== "none", big: width > 150 && height > 150, loaded: e.naturalWidth > 0 };
  });
  assert.deepEqual(await look(), { opacity: "1", grey: true, big: true, loaded: false });

  release();
  await page.waitForFunction((e) => e.naturalWidth > 0 && getComputedStyle(e).backgroundImage === "none", await picture.elementHandle());
  assert.equal((await look()).opacity, "1");
});

test("the grey shape doesn't show around a tall picture that arrives before the JavaScript", async () => {
  const page = await app.newPage({ javaScriptEnabled: false });
  await page.route(`${IMAGES}/**`, (route) => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="743" height="1000"><rect width="100%" height="100%" fill="white"/></svg>',
  }));
  await page.goto("/product/1", { waitUntil: "networkidle" });
  const picture = page.getByAltText("Destined Rivals Booster Box", { exact: true });
  assert.equal(await picture.evaluate((e) => e.naturalWidth), 743);
  const shown = await picture.screenshot();
  await picture.evaluate((e) => { e.style.background = "none"; });
  assert.ok(shown.equals(await picture.screenshot()), "grey shows beside the picture");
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

for (const width of [390, 1180]) {
  test(`a small picture that is missing or loading keeps inside its box (${width} px)`, async () => {
    const page = await app.newPage({ viewport: { width, height: 800 } });
    await page.route(`${IMAGES}/**`, (route) => {
      // The pictures of product 1 are gone. The others never arrive.
      if (/\/1(_thumb)?\.\w+$/.test(route.request().url())) return route.fulfill({ status: 404, body: "" });
    });
    await page.goto("/market");
    const picture = (id) => page.locator(`tbody a[href="/product/${id}"] > span`).first();
    await visible(picture(1).locator("svg"));
    for (const id of [1, 2]) {
      const { spills, says } = await picture(id).evaluate((span) => {
        const box = span.getBoundingClientRect();
        const inside = (r) => r.top >= box.top && r.bottom <= box.bottom && r.left >= box.left && r.right <= box.right;
        const parts = [...span.querySelectorAll("*")].map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
        return { spills: parts.filter((r) => !inside(r)).length, says: span.innerText.trim() };
      });
      assert.deepEqual({ id, spills, says }, { id, spills: 0, says: "" });
    }
  });
}
