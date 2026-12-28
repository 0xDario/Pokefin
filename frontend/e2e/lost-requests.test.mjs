// A click must never end on an empty page: not when a request is lost on the
// way, and not in a tab that is older than the latest release.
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
const DESKTOP = { viewport: { width: 1440, height: 900 } };

/** The requests by which Next loads a product page into an open tab. */
const PRODUCT_DATA = /\/product\/\d+\?.*_rsc=/;
const lost = (route) => route.abort("connectionreset");
const refused = (route) => route.fulfill({ status: 503, body: "" });

/** The answer of another release: the same page with another build id. */
async function otherRelease(route) {
  const response = await route.fetch();
  const body = await response.text();
  const buildId = readFileSync(new URL("../.next/BUILD_ID", import.meta.url), "utf8").trim();
  assert.ok(body.includes(buildId), "the answer does not name its release");
  await route.fulfill({ response, body: body.replaceAll(buildId, "another-release") });
}

const tap = (link) => link.tap();
const click = (link) => link.click();
const enter = async (link) => {
  await link.focus();
  await link.press("Enter");
};
/** The mouse rests on the link just long enough to start the prefetch. */
const hoverAndClick = async (link) => {
  await link.scrollIntoViewIfNeeded();
  await link.hover();
  await link.page().waitForTimeout(150);
  await link.click();
};

const productLink = (page, id) => page.locator(`main a[href="/product/${id}"]`).first();
const shows = async (page, id) => {
  await page.waitForURL(`**/product/${id}`);
  await visible(page.getByRole("heading", { name: "Return Metrics" }));
  // For a moment the page has no title, between that of the old page and its own.
  await page.waitForFunction(() => /Pokéfin$/.test(document.title));
};

/**
 * A visitor who has opened one product, and gone back. From then on, Next asks
 * only for the part of a product page that changes, and that is the request
 * that can leave the page empty.
 */
async function tabThatKnowsProducts(contextOptions) {
  const page = await app.newPage(contextOptions);
  await page.goto("/product/1");
  await productLink(page, 2).click();
  await shows(page, 2);
  await page.goBack();
  await shows(page, 1);
  await page.waitForLoadState("networkidle");
  return page;
}

for (const [what, contextOptions, answer, times, open] of [
  ["a tap, and one lost request", PHONE, lost, 1, tap],
  ["a tap, and one refused request", PHONE, refused, 1, tap],
  ["a tap in a tab from before a release", PHONE, otherRelease, undefined, tap],
  ["a click, and one lost request", DESKTOP, lost, 1, click],
  ["a click right after pointing at the link, and one lost request", DESKTOP, lost, 1, hoverAndClick],
  ["a click right after pointing at the link, in a tab from before a release", DESKTOP, otherRelease, undefined, hoverAndClick],
  ["the Enter key, and one lost request", DESKTOP, lost, 1, enter],
]) {
  test(`the product opens after ${what}`, async () => {
    const page = await tabThatKnowsProducts(contextOptions);
    // Slow enough for the click to come before the answer.
    await page.route(PRODUCT_DATA, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await answer(route);
    }, { times });
    await open(productLink(page, 3));
    await shows(page, 3);
  });
}

test("a page of the menu opens when the request for its content is lost", async () => {
  const page = await app.newPage(DESKTOP);
  // Only the page itself: Next knows by then where it belongs.
  await page.route(/\/market\?.*_rsc=/, async (route) => {
    if (!/__PAGE__/.test(route.request().headers()["next-router-segment-prefetch"] ?? "")) return route.continue();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await lost(route);
  }, { times: 4 });
  await page.goto("/box-calculator");
  await page.waitForTimeout(800);
  await page.getByRole("banner").getByRole("link", { name: "Market View" }).click();
  await page.waitForURL("**/market");
  await visible(page.getByRole("heading", { level: 1, name: "Market View" }));
});

/** A seller with a choice to lose, who now looks at the prices. */
async function chooseInSellerTools(page, reported = true) {
  // Firefox does not say that the visitor stayed, and Safari has no such event.
  if (!reported) {
    await page.addInitScript(() => window.navigation.addEventListener("navigateerror", (event) => event.stopImmediatePropagation()));
  }
  await page.goto("/compare");
  const csv = "Title,Variant SKU,Variant Price\nDestined Rivals Booster Box dented,D-1,700";
  await page.locator('input[type="file"]').setInputFiles({ name: "shop.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await page.getByRole("tab", { name: "Not compared (1)" }).click();
  await page.getByRole("button", { name: /^Yes, compare it/ }).click();
  await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
  await page.waitForURL("**/prices");
}

for (const [what, answer, reported] of [
  ["a release", otherRelease],
  ["a lost request", lost],
  ["a lost request, in a browser that does not report the answer,", lost, false],
]) {
  test(`a seller who stays, when ${what} would load the page in full, can go on, and leave later`, async () => {
    const page = await app.newPage(DESKTOP);
    await chooseInSellerTools(page, reported);

    let decision = "dismiss";
    page.on("dialog", (dialog) => dialog[decision]());
    await page.route(PRODUCT_DATA, answer);
    const link = productLink(page, 1);
    // The second time it is the same address again.
    for (let i = 0; i < 2; i++) {
      await Promise.all([page.waitForEvent("dialog"), link.click({ noWaitAfter: true })]);
      await page.locator("[data-product-loading]").waitFor({ state: "detached" });
      assert.equal(await page.evaluate(() => document.querySelector("main").inert), false);
      assert.equal(new URL(page.url()).pathname, "/prices");
    }
    decision = "accept";
    await link.click({ noWaitAfter: true });
    await shows(page, 1);
  });
}

for (const [what, answer, times, reported] of [
  ["a release", otherRelease, undefined],
  ["a lost request", lost, 1],
  ["a lost request, in a browser that does not report the answer,", lost, 1, false],
]) {
  test(`a seller who stays on a page that came up empty after ${what} is told so, and can go on`, async () => {
    const page = await app.newPage(DESKTOP);
    await chooseInSellerTools(page, reported);
    await productLink(page, 1).click();
    await shows(page, 1);
    await productLink(page, 2).click();
    await shows(page, 2);
    await page.goBack();
    await shows(page, 1);
    await page.waitForLoadState("networkidle");

    page.on("dialog", (dialog) => dialog.dismiss());
    const slowly = async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await answer(route);
    };
    await page.route(PRODUCT_DATA, slowly, { times });
    await Promise.all([page.waitForEvent("dialog"), hoverAndClick(productLink(page, 3))]);
    const outline = page.locator("[data-product-loading]");
    await outline.waitFor({ state: "detached" });
    const message = page.getByRole("main");
    await visible(message.getByRole("heading", { level: 1, name: "This page has not loaded" }));
    assert.equal(await page.title(), "This page has not loaded · Pokéfin");
    assert.equal(new URL(page.url()).pathname, "/product/3");
    // Try again would lose the choices too, so it asks too.
    await Promise.all([page.waitForEvent("dialog"), message.getByRole("button", { name: "Try again" }).click()]);
    await visible(message);
    // The product itself, with the choices still here.
    const [beside] = await Promise.all([
      page.waitForEvent("popup"),
      message.getByRole("link", { name: "Open in a new tab" }).click(),
    ]);
    await shows(beside, 3);
    await beside.close();

    await page.unroute(PRODUCT_DATA, slowly);
    await page.getByRole("banner").getByRole("link", { name: "Prices" }).click();
    await page.waitForURL("**/prices");
    await message.getByRole("heading", { name: "This page has not loaded" }).waitFor({ state: "detached" });
    await productLink(page, 2).click();
    await shows(page, 2);
    await outline.waitFor({ state: "detached" });
    assert.equal(await page.evaluate(() => document.querySelector("main").inert), false);
    await page.getByRole("banner").getByRole("link", { name: "Seller Tools" }).click();
    await visible(page.getByRole("tab", { name: "Not compared (0)" }));
  });
}
