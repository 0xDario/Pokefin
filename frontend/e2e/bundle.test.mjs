// The database library is large, and no page needs it to show its first
// content. It stays out of every page's first scripts and is downloaded when a
// component first asks for data. Only a production build splits scripts like this.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { BASE_URL, startApp, visible } from "./app.mjs";

const SEED = readFileSync(new URL("./seed.sql", import.meta.url), "utf8");

let app;
before(async () => {
  app = await startApp({ seed: SEED });
}, { timeout: 180_000 });
after(() => app?.stop());

const isDatabaseLibrary = (source) => source.includes("GoTrueClient");

test("no page lists the database library among its first scripts", async () => {
  const sources = new Map();
  for (const path of ["/", "/prices", "/market", "/compare", "/box-calculator", "/portfolio", "/product/1", "/account", "/privacy"]) {
    const html = await (await fetch(`${BASE_URL}${path}`)).text();
    const scripts = [...new Set(html.match(/\/_next\/static\/chunks\/[^"\\?]+\.js/g))];
    assert.ok(scripts.length > 3, `${path} lists its scripts`);
    for (const script of scripts) {
      if (!sources.has(script)) sources.set(script, await (await fetch(`${BASE_URL}${script}`)).text());
      assert.ok(!isDatabaseLibrary(sources.get(script)), `${path} loads the database library up front, in ${script}`);
    }
  }
});

test("the catalog loads the library once, after it is usable, and draws its price lines", async () => {
  const page = await app.newPage();
  const libraries = [];
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch();
    if (isDatabaseLibrary(await response.text())) {
      // The page already works: React has taken over the search box.
      libraries.push(await page.getByPlaceholder(/^Search by name/).evaluate((e) => Object.keys(e).some((k) => k.startsWith("__react"))));
    }
    await route.fulfill({ response });
  });
  await page.goto("/prices", { waitUntil: "networkidle" });
  await page.locator("polyline").first().waitFor({ state: "attached" });
  assert.deepEqual(libraries, [true]);
});

test("if the library cannot be downloaded the page keeps working, and the next request tries again", async () => {
  const page = await app.newPage();
  const crashes = [];
  page.on("pageerror", (e) => crashes.push(String(e)));
  let offline = true;
  let refused = 0;
  await page.route("**/_next/static/chunks/*.js", async (route) => {
    const response = await route.fetch();
    if (offline && isDatabaseLibrary(await response.text())) {
      refused += 1;
      return route.abort();
    }
    return route.fulfill({ response });
  });
  await page.goto("/prices", { waitUntil: "networkidle" });
  assert.ok(refused > 0);
  await visible(page.getByText("Found 4 products", { exact: true }));
  await page.getByRole("button", { name: "Loading chart..." }).first().waitFor({ state: "detached" });
  assert.equal(await page.locator("polyline").count(), 0);

  offline = false;
  await page.getByRole("radio", { name: "1Y" }).first().click();
  await page.locator("polyline").first().waitFor({ state: "attached" });
  assert.deepEqual(crashes, []);
});
