// Box Calculator: saving, sharing and the database rules behind share codes.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

let app;
before(async () => {
  app = await startApp({ seed: readFileSync(new URL("./seed.sql", import.meta.url), "utf8") });
}, { timeout: 180_000 });
after(() => app?.stop());

const button = (page, name) => page.getByRole("button", { name, exact: true });
const nameField = (page) => page.getByPlaceholder("Recipe name…");
const recipesOf = (userId) =>
  app.stack.sql(`select name || '|' || retail_price || '|' || promo_value || '|' || currency || '|' || is_public
                 from public.box_recipes where user_id = '${userId}' order by id`);

/** Sign in, build a one-pack recipe and save it. */
async function saveRecipe(name = "ETB test") {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/box-calculator");
  // The option's label ends with the current pack price.
  const option = page.locator("select option").filter({ hasText: "Destined Rivals" });
  await page.locator("select").selectOption(await option.getAttribute("value"));
  await button(page, "Add Packs").click();
  await nameField(page).fill(name);
  const [promo, retail] = [page.getByPlaceholder("0.00").nth(0), page.getByPlaceholder("0.00").nth(1)];
  await promo.fill("5");
  await retail.fill("75");
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  return { page, user };
}

test("a recipe can be saved, reloaded, changed and deleted", async () => {
  const { page, user } = await saveRecipe();
  assert.equal(recipesOf(user.id), "ETB test|75|5|CAD|false");

  await page.reload();
  await button(page, "Show saved recipes (1)").click();
  // Shown in the currency it was saved in, never converted a second time.
  await visible(page.getByText("C$75.00"));
  await page.getByText("ETB test").click();
  await nameField(page).fill("ETB renamed");
  await page.getByRole("button", { name: /^(Save|Update)$/ }).click();
  await visible(page.getByText("ETB renamed"));
  assert.equal(recipesOf(user.id), "ETB renamed|75|5|CAD|false");

  await page.getByTitle("Delete recipe").click();
  await page.getByText("ETB renamed").waitFor({ state: "detached" });
  assert.equal(recipesOf(user.id), "");
});

test("a shared recipe opens for a logged-out visitor until sharing stops", async () => {
  const { page, user } = await saveRecipe("Shared box");
  await button(page, "Make shareable").click();
  await visible(button(page, "Copy share link"));
  const code = app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`);
  assert.match(code, /^[0-9a-f]{32}$/);
  for (const width of [320, 390, 640, 700]) {
    await page.setViewportSize({ width, height: 800 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  }

  const visitor = await app.newPage();
  await visitor.goto(`/box-calculator?recipe=${code}`);
  await visitor.waitForFunction(() => document.querySelector('[placeholder="Recipe name…"]')?.value === "Shared box");

  // With the keyboard alone. The first try fails and says so in the dialog.
  await page.route("**/api/box-recipes/*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }), { times: 1 });
  await button(page, "Stop sharing").press("Enter");
  const dialog = page.getByRole("dialog", { name: "Stop sharing this recipe?" });
  await dialog.getByRole("button", { name: "Stop sharing" }).press("Enter");
  await visible(dialog.getByText("Could not update sharing. Please try again."));
  await page.waitForFunction(() => document.activeElement?.textContent === "Stop sharing" && document.activeElement.closest("dialog"));
  await page.keyboard.press("Enter");
  await visible(button(page, "Make shareable"));
  // "Stop sharing" is gone; its replacement has the focus.
  await page.waitForFunction(() => document.activeElement?.textContent === "Make shareable");
  await visitor.reload();
  await visible(visitor.getByText("This shared recipe link is invalid or is no longer shared."));
});

test("the database owns share codes and never reveals the owner", async () => {
  const { user } = await saveRecipe("Direct write");
  // Talk to the REST API directly as this user, the way an attacker would.
  const session = await (
    await fetch(`${app.stack.url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: app.stack.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email: user.email, password: PASSWORD, gotrue_meta_security: { captcha_token: "direct-1" } }),
    })
  ).json();
  const rest = (path, init = {}, token = session.access_token) =>
    fetch(`${app.stack.url}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: app.stack.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json", prefer: "return=representation" },
    });
  const [row] = await (
    await rest(`box_recipes?user_id=eq.${user.id}`, { method: "PATCH", body: JSON.stringify({ is_public: true, share_code: "a" }) })
  ).json();
  assert.match(row.share_code, /^[0-9a-f]{32}$/);

  const shared = await rest("rpc/get_shared_recipe", { method: "POST", body: JSON.stringify({ p_share_code: row.share_code }) }, app.stack.anonKey);
  assert.deepEqual(Object.keys((await shared.json())[0]).sort(), ["currency", "name", "packs", "promo_value", "retail_price"]);
  assert.equal((await rest("box_recipes", {}, app.stack.anonKey)).status, 401);
});

test("one user can neither see nor change another user's recipe", async () => {
  const owner = await saveRecipe("Private box");
  const id = app.stack.sql(`select id from public.box_recipes where user_id = '${owner.user.id}'`);
  const other = await saveRecipe("Other box");
  const headers = { "x-pokefin-request": "1", origin: new URL(other.page.url()).origin };
  const list = await (await other.page.request.get("/api/box-recipes", { headers })).json();
  assert.deepEqual(list.recipes.map((r) => r.name), ["Other box"]);
  assert.equal((await other.page.request.patch(`/api/box-recipes/${id}`, { headers, data: { isPublic: true } })).status(), 404);
  assert.equal((await other.page.request.delete(`/api/box-recipes/${id}`, { headers })).status(), 404);
  assert.equal(recipesOf(owner.user.id), "Private box|75|5|CAD|false");
});

// Runs last: covers everything the tests above did.
test("the browser never queried a user table directly", () => {
  assert.deepEqual(app.browserUserTableRequests(), []);
});
