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

async function addPacks(page, quantity = 1) {
  // The option's label ends with the current pack price.
  const option = page.locator("select option").filter({ hasText: "Destined Rivals" });
  await page.locator("select").selectOption(await option.getAttribute("value"));
  await page.getByLabel("Qty:").fill(String(quantity));
  await button(page, "Add Packs").click();
}

async function signedIn(user) {
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/box-calculator");
  return page;
}

/** Sign in, build a one-pack recipe and save it. */
async function saveRecipe(name = "ETB test") {
  const user = await app.createUser();
  const page = await signedIn(user);
  await addPacks(page);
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

  // Deleting asks first. The first try fails, and says so.
  await page.route("**/api/box-recipes/*", (route) => route.fulfill({ status: 500, json: { error: "boom" } }), { times: 1 });
  await page.getByTitle("Delete recipe").click();
  const dialog = page.getByRole("dialog", { name: "Delete this recipe?" });
  await visible(dialog.getByText(/ETB renamed/));
  assert.equal(recipesOf(user.id), "ETB renamed|75|5|CAD|false");
  await dialog.getByRole("button", { name: "Delete recipe" }).click();
  await visible(dialog.getByText("Could not delete this recipe. Please try again."));
  await dialog.getByRole("button", { name: "Delete recipe" }).click();
  await visible(page.getByText("You have no saved recipes yet."));
  assert.equal(recipesOf(user.id), "");
  // The row is gone; the keyboard goes on from the list.
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Saved recipes");
});

test("a recipe built without an account is still there after signing in, and after signing up", async () => {
  const page = await app.newPage();
  await page.goto("/box-calculator");
  await visible(page.getByText(/Saving and sharing need a free account/));
  await addPacks(page, 4);
  await nameField(page).fill("Found in a store");
  await page.getByLabel(/^Retail/).pressSequentially("45,99");
  const user = await app.createUser();
  await page.getByRole("link", { name: "Sign in to save" }).click();
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/box-calculator");
  await visible(page.getByText(/We kept the recipe you were working on/));
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  assert.equal(recipesOf(user.id), "Found in a store|45.99|0|CAD|false");
  // Saved, so a reload starts with an empty form.
  await page.reload();
  await visible(button(page, "Show saved recipes (1)"));
  assert.equal(await nameField(page).inputValue(), "My Collection Box");

  // The link in the confirmation email opens in a new tab.
  const visitor = await app.newPage();
  await visitor.goto("/box-calculator");
  await addPacks(visitor, 2);
  await nameField(visitor).fill("Before my account");
  await visitor.getByRole("link", { name: "Sign up", exact: true }).first().click();
  await visitor.waitForURL("**/auth/signup?next=%2Fbox-calculator");
  await visitor.close();
  const tab = await visitor.context().newPage();
  await tab.goto("/box-calculator");
  await tab.waitForFunction(() => document.querySelector('[placeholder="Recipe name…"]')?.value === "Before my account");
});

test("saving again after a lost answer keeps one recipe, with the last values", async () => {
  const user = await app.createUser();
  // The one that gets lost is the last that fits.
  app.stack.sql(`insert into public.box_recipes (user_id, name, retail_price) select '${user.id}', 'Other', 1 from generate_series(1, 99)`);
  const lost = () => app.stack.sql(
    `select string_agg(name || '|' || retail_price, ',') from public.box_recipes where user_id = '${user.id}' and name <> 'Other'`
  );
  const page = await signedIn(user);
  await addPacks(page);
  await nameField(page).fill("Lost answer");
  await page.route("**/api/box-recipes", async (route) => {
    await route.fetch(); // it reaches the database
    await route.abort("connectionreset");
  }, { times: 1 });
  await button(page, "Save").click();
  await visible(page.getByText("We couldn't reach Pokéfin. Check your connection and try again."));
  assert.equal(lost(), "Lost answer|0");
  await page.getByLabel(/^Retail/).fill("80");
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  assert.equal(lost(), "Lost answer|80");
  await visible(button(page, "Show saved recipes (100)"));
});

const nameIs = (page, name) =>
  page.waitForFunction((expected) => document.querySelector('[placeholder="Recipe name…"]')?.value === expected, name);
const retailIs = (page, value) =>
  page.waitForFunction((v) => document.querySelectorAll('[placeholder="0.00"]')[1]?.value === v, value);
const focusIsOn = (page, text) =>
  page.waitForFunction((expected) => document.activeElement?.textContent === expected, text);
const menuLink = (page, name) => page.getByRole("banner").getByRole("link", { name, exact: true });

test("leaving or reloading before the answer to Save never makes a second recipe", async () => {
  const user = await app.createUser();
  const page = await signedIn(user);

  // The answer comes after the visitor has left, and before and after they are back.
  for (const [name, back] of [["Left", 900], ["Quickly back", 0]]) {
    await addPacks(page);
    await nameField(page).fill(name);
    await page.route("**/api/box-recipes", async (route) => {
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 600));
      await route.fulfill({ response });
    }, { times: 1 });
    await button(page, "Save").click();
    await menuLink(page, "Prices").click();
    await page.waitForURL("**/prices");
    await page.waitForTimeout(back);
    await menuLink(page, "Box Calculator").click();
    await page.waitForURL("**/box-calculator");
    if (back) await visible(button(page, "Show saved recipes (1)"));
    else await visible(button(page, "Make shareable"));
    assert.equal(await page.getByText(/We kept the recipe/).count(), 0);
    await button(page, "New").click();
  }
  assert.equal(recipesOf(user.id), "Left|0|0|CAD|false\nQuickly back|0|0|CAD|false");
  app.stack.sql(`delete from public.box_recipes where user_id = '${user.id}'`);

  // The answer never comes.
  await page.reload();
  await addPacks(page);
  await nameField(page).fill("Lost");
  await page.route("**/api/box-recipes", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  }, { times: 1 });
  await button(page, "Save").click();
  await visible(page.getByText("We couldn't reach Pokéfin. Check your connection and try again."));
  await page.reload();
  await visible(page.getByText(/Your last save was not confirmed/));
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  assert.equal(recipesOf(user.id), "Lost|0|0|CAD|false");
});

test("an unsaved recipe is not lost to typing early, to signing out or to another tab", async () => {
  const user = await app.createUser();
  const page = await signedIn(user);
  await addPacks(page, 3);
  await nameField(page).fill("Big work");
  // The check of the session is slow, and the visitor is not.
  await page.route("**/api/auth/me", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.continue();
  }, { times: 1 });
  await page.reload();
  await page.getByLabel(/^Retail/).fill("9");
  await button(page, "Big work").click();
  await nameIs(page, "Big work");
  await visible(page.getByRole("button", { name: "Remove Destined Rivals" }));

  await page.getByRole("button", { name: new RegExp(user.username) }).first().click();
  await page.getByRole("button", { name: "Sign Out" }).or(page.getByRole("menuitem", { name: "Sign Out" })).first().click();
  await page.waitForURL("/");
  await menuLink(page, "Box Calculator").click();
  await visible(page.getByRole("link", { name: "Sign in to save" }));
  await nameIs(page, "My Collection Box");
  assert.equal(await page.getByText(/Big work/).count(), 0);
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/box-calculator");
  await nameIs(page, "Big work");

  // Two boxes in two tabs. Saving one leaves the other.
  const other = await page.context().newPage();
  await other.goto("/box-calculator");
  await visible(other.getByText(/Big work.*is open in another tab/));
  await nameIs(other, "My Collection Box");
  await addPacks(other);
  await nameField(other).fill("Second tab");
  for (const [tab, name] of [[page, "Big work"], [other, "Second tab"], [page, "Big work"]]) {
    await tab.reload();
    await nameIs(tab, name);
  }
  await button(other, "Save").click();
  await visible(button(other, "Make shareable"));
  await page.reload();
  await nameIs(page, "Big work");
  assert.equal(recipesOf(user.id), "Second tab|0|0|CAD|false");
});

test("signing out in one tab leaves no recipe on the screen of another", async () => {
  const user = await app.createUser();
  const page = await signedIn(user);
  await addPacks(page);
  await nameField(page).fill("Secret stash");
  await page.getByLabel(/^Retail/).fill("50");
  const other = await page.context().newPage();
  await other.goto("/");
  await other.getByRole("button", { name: new RegExp(user.username) }).first().click();
  await other.getByRole("button", { name: "Sign Out" }).or(other.getByRole("menuitem", { name: "Sign Out" })).first().click();
  await visible(page.getByRole("link", { name: "Sign in to save" }));
  await nameIs(page, "My Collection Box");
  await retailIs(page, "");
  assert.equal(await page.getByRole("button", { name: /^Remove / }).count(), 0);
  // It waits for its owner.
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/box-calculator");
  await nameIs(page, "Secret stash");
});

test("a save that fails after New is reported, and the recipe is still there", async () => {
  const user = await app.createUser();
  const page = await signedIn(user);
  // The list has the same address as a save. It must not take the failure.
  await visible(page.getByText("You have no saved recipes yet."));
  await addPacks(page, 2);
  await nameField(page).fill("Box one");
  await page.route("**/api/box-recipes", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.abort("connectionreset");
  }, { times: 1 });
  await button(page, "Save").click();
  await button(page, "New").dblclick();
  await nameField(page).fill("Box two");
  await visible(page.getByText(/It was not saved\. We couldn't reach Pokéfin/));
  await page.getByLabel(/^Retail/).fill("12");
  await button(page, "Box one").click();
  await nameIs(page, "Box one");
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  assert.equal(recipesOf(user.id), "Box one|0|0|CAD|false");
});

test("unsaved work outlives a double click on New, and is offered when its owner signs in in another tab", async () => {
  const user = await app.createUser();
  const page = await signedIn(user);
  await addPacks(page, 5);
  await nameField(page).fill("Ten minutes of work");
  await button(page, "New").dblclick();
  await visible(button(page, "Bring them back"));
  await page.reload();
  await nameIs(page, "Ten minutes of work");

  // The session is gone, and the page is opened again before signing in elsewhere.
  await page.context().clearCookies();
  await page.reload();
  await visible(page.getByRole("link", { name: "Sign in to save" }));
  await nameIs(page, "My Collection Box");
  const other = await page.context().newPage();
  await other.goto("/auth/login");
  await other.getByLabel("Email").fill(user.email);
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign In" }).click();
  await other.waitForURL("/");
  await page.bringToFront();
  await nameIs(page, "Ten minutes of work");
  await visible(page.getByText(/We kept the recipe you were working on/));

  // Discarding asks, and is for good.
  await button(page, "New").click();
  await page.getByLabel(/^Retail/).fill("5");
  await button(page, "Discard Ten minutes of work").press("Enter");
  await button(page, "Discard recipe").press("Enter");
  // The entry is gone; the keyboard goes on from New.
  await focusIsOn(page, "New");
  await page.getByLabel(/^Retail/).fill("");
  await page.reload();
  await visible(button(page, "Save"));
  assert.equal(await page.getByText(/Ten minutes/).count(), 0);
});

test("a friend's recipe is kept on every way to an account, and changes to it stay with its link", async () => {
  const { page: owner, user } = await saveRecipe("Friend box");
  await button(owner, "Make shareable").click();
  await visible(button(owner, "Copy share link"));
  const link = `/box-calculator?recipe=${app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`)}`;

  for (const way of [
    (page) => page.getByRole("link", { name: "Sign in to save" }),
    (page) => page.getByRole("banner").getByRole("link", { name: /^Sign Up$/i }),
  ]) {
    const page = await app.newPage();
    await page.goto(link);
    await nameIs(page, "Friend box");
    await visible(page.getByRole("link", { name: "Sign in to save" }));
    await way(page).click();
    await page.waitForURL("**/auth/**");
    const tab = await page.context().newPage();
    await tab.goto("/box-calculator");
    await nameIs(tab, "Friend box");
    await tab.close();

    // They changed nothing, so the link shows what its owner has now.
    app.stack.sql(`update public.box_recipes set retail_price = retail_price - 10 where user_id = '${user.id}'`);
    const now = app.stack.sql(`select retail_price from public.box_recipes where user_id = '${user.id}'`);
    await page.goBack();
    await page.waitForURL(`**${link}`);
    await retailIs(page, now);
    assert.equal(await page.getByText(/last visit|We kept/).count(), 0);
  }

  const page = await app.newPage();
  await page.goto(link);
  await nameIs(page, "Friend box");
  await page.getByLabel(/^Retail/).fill("70");
  await menuLink(page, "Box Calculator").click();
  await page.waitForURL("**/box-calculator");
  await retailIs(page, "70");
  await page.goBack();
  await page.waitForURL(`**${link}`);
  await retailIs(page, "70");
  await visible(page.getByText(/We kept the recipe you were working on/));
  // The owner's own is one press away, and so are the changes.
  await button(page, "Open the shared recipe").press("Enter");
  await retailIs(page, "55");
  await button(page, "Bring them back").press("Enter");
  await retailIs(page, "70");
  await focusIsOn(page, "New");
});

test("changes kept here do not bring back a share link that was stopped on another device", async () => {
  const { page, user } = await saveRecipe("Shared once");
  await button(page, "Make shareable").press("Enter");
  // The button that replaces it has the focus.
  await focusIsOn(page, "Copy share link");
  await page.getByLabel(/^Retail/).fill("70");
  await visible(page.getByText(/Your share link shows the last saved version/));

  const phone = await app.newPage();
  await phone.signIn(user.email);
  await phone.waitForURL("/");
  await phone.goto("/box-calculator");
  await button(phone, "Show saved recipes (1)").click();
  await phone.getByRole("button", { name: /^Shared once/ }).click();
  await button(phone, "Stop sharing").click();
  await phone.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
  await visible(button(phone, "Make shareable"));

  await page.reload();
  await retailIs(page, "70");
  await visible(button(page, "Make shareable"));
  assert.equal(await button(page, "Copy share link").count(), 0);
});

test("a shared link leaves the visitor's own recipe alone, and changes to it survive signing up", async () => {
  const { page: owner, user } = await saveRecipe("Friend box");
  await button(owner, "Make shareable").click();
  await visible(button(owner, "Copy share link"));
  const link = `/box-calculator?recipe=${app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`)}`;

  const page = await app.newPage();
  await page.goto("/box-calculator");
  await addPacks(page, 2);
  await nameField(page).fill("My own work");
  await page.goto(link);
  await nameIs(page, "Friend box");
  await page.getByLabel(/^Retail/).fill("70");
  await menuLink(page, "Box Calculator").click();
  await nameIs(page, "My own work");
  await visible(button(page, "Friend box"));
  await page.goBack();
  await nameIs(page, "Friend box");
  assert.equal(await page.getByLabel(/^Retail/).inputValue(), "70");
  await button(page, "New").click();
  await page.getByLabel(/^Retail/).fill("5");
  await button(page, "My own work").click();
  await nameIs(page, "My own work");

  // The link in the confirmation email opens in a new tab.
  const visitor = await app.newPage();
  await visitor.goto(link);
  await nameIs(visitor, "Friend box");
  await nameField(visitor).fill("Friend box, at my store");
  await visitor.getByRole("main").getByRole("link", { name: "Sign up", exact: true }).click();
  await visitor.waitForURL((url) => url.pathname === "/auth/signup" && url.searchParams.get("next") === link);
  const account = await app.createUser();
  const tab = await visitor.context().newPage();
  await visitor.signIn(account.email);
  await visitor.waitForURL("/");
  await tab.goto("/box-calculator");
  await nameIs(tab, "Friend box, at my store");
  await button(tab, "Save").click();
  await visible(button(tab, "Make shareable"));
  assert.equal(recipesOf(account.id), "Friend box, at my store|75|5|CAD|false");
});

test("a recipe deleted in another tab can be saved as a new one", async () => {
  const { page, user } = await saveRecipe("Twice");
  app.stack.sql(`delete from public.box_recipes where user_id = '${user.id}'`);
  await page.getByLabel(/^Retail/).fill("70");
  await visible(page.getByText(/Unsaved changes/));
  await button(page, "Update").click();
  await visible(page.getByText(/This recipe was deleted in another tab/));
  await button(page, "Save").click();
  await visible(button(page, "Make shareable"));
  assert.equal(recipesOf(user.id), "Twice|70|5|CAD|false");
});

/** The visitor's other device, with their only recipe open. */
async function otherDevice(user, name) {
  const page = await signedIn(user);
  await button(page, "Show saved recipes (1)").click();
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  await nameIs(page, name);
  return page;
}
const stored = (user) =>
  app.stack.sql(`select name || '|' || retail_price || '|' || promo_value || '|' || packs::text from public.box_recipes where user_id = '${user.id}' order by id`);

test("two devices that change one recipe keep both changes, and are asked when they changed the same", async () => {
  const { page: phone, user } = await saveRecipe("R1");
  const computer = await otherDevice(user, "R1");
  await computer.getByRole("button", { name: "Increase Destined Rivals quantity" }).click();
  await computer.getByLabel(/^Retail/).fill("99.99");
  await button(computer, "Update").click();
  await visible(button(computer, "Saved!"));

  // The phone still shows the first version, and changes something else.
  await nameField(phone).fill("R1 Costco");
  await button(phone, "Update").click();
  await visible(button(phone, "Saved!"));
  assert.equal(stored(user), 'R1 Costco|99.99|5|[{"set_id": 1, "quantity": 2}]');
  await retailIs(phone, "99.99");
  assert.equal(await phone.getByText(/another device|Unsaved changes/).count(), 0);

  // Now both change the price, and the computer still has the old name.
  await phone.getByLabel(/^Retail/).fill("80");
  await button(phone, "Update").click();
  await visible(button(phone, "Saved!"));
  await computer.getByLabel(/^Retail/).fill("70");
  await button(computer, "Update").click();
  const question = computer.getByRole("alert").filter({ hasText: "changed in another tab or on another device" });
  await visible(question.getByText(/The newer version has different prices/));
  assert.equal(stored(user), 'R1 Costco|80|5|[{"set_id": 1, "quantity": 2}]');
  await question.getByRole("button", { name: "Open the newer version" }).press("Enter");
  await retailIs(computer, "80");
  await nameIs(computer, "R1 Costco");
  await focusIsOn(computer, "New");
  // Neither is lost, and the choice can be made again.
  await button(computer, "Bring them back").click();
  await retailIs(computer, "70");
  await question.getByRole("button", { name: "Save mine anyway" }).press("Enter");
  await visible(button(computer, "Saved!"));
  assert.equal(stored(user), 'R1 Costco|70|5|[{"set_id": 1, "quantity": 2}]');
  await nameIs(computer, "R1 Costco");
  assert.equal(await question.count(), 0);
});

test("what another device saved is not lost when the visitor types on during a save", async () => {
  const { page: phone, user } = await saveRecipe("Slow");
  const computer = await otherDevice(user, "Slow");
  await computer.getByRole("button", { name: "Increase Destined Rivals quantity" }).click();
  await button(computer, "Update").click();
  await visible(button(computer, "Saved!"));

  let answer;
  const held = new Promise((resolve) => (answer = resolve));
  await phone.route("**/api/box-recipes/*", async (route) => {
    await held;
    await route.continue();
  });
  await nameField(phone).fill("Slow phone");
  await button(phone, "Update").click();
  await visible(button(phone, "Saving…"));
  // From 1 to 3 packs. The other device made it 2, and this page has not shown that yet.
  const more = phone.getByRole("button", { name: "Increase Destined Rivals quantity" });
  await more.click();
  await more.click();
  answer();
  const question = phone.getByRole("alert").filter({ hasText: "changed in another tab or on another device" });
  await visible(question.getByText(/The newer version has different packs/));
  assert.equal(stored(user), 'Slow phone|75|5|[{"set_id": 1, "quantity": 2}]');
  await question.getByRole("button", { name: "Save mine anyway" }).click();
  await visible(button(phone, "Saved!"));
  assert.equal(stored(user), 'Slow phone|75|5|[{"set_id": 1, "quantity": 3}]');
  assert.equal(await question.count(), 0);
});

test("a change kept in the browser is put on top of what another device saved since", async () => {
  const { page: phone, user } = await saveRecipe("Kept");
  await phone.getByLabel(/^Retail/).fill("55");
  await visible(phone.getByText(/Unsaved changes/));
  await phone.goto("/");
  const computer = await otherDevice(user, "Kept");
  await computer.getByRole("button", { name: "Increase Destined Rivals quantity" }).click();
  await button(computer, "Update").click();
  await visible(button(computer, "Saved!"));

  await phone.goto("/box-calculator");
  await retailIs(phone, "55");
  await visible(phone.getByText(/We kept the recipe you were working on/));
  await visible(phone.getByText("2", { exact: true }).first());
  await phone.goto("/");
  await computer.getByLabel(/^Retail/).fill("60");
  await button(computer, "Update").click();
  await visible(button(computer, "Saved!"));

  // The same thing on both: it is asked before anything is pressed.
  await phone.goto("/box-calculator");
  await retailIs(phone, "55");
  await button(phone, "Save mine anyway").click();
  await visible(button(phone, "Saved!"));
  assert.equal(stored(user), 'Kept|55|5|[{"set_id": 1, "quantity": 2}]');

  // From a page loaded before this release: no version, and it still works.
  const id = app.stack.sql(`select id from public.box_recipes where user_id = '${user.id}'`);
  const patch = (body) =>
    phone.evaluate(async ([url, sent]) => {
      const headers = { "Content-Type": "application/json", "x-pokefin-request": "1" };
      const res = await fetch(url, { method: "PATCH", headers, body: JSON.stringify(sent) });
      return { status: res.status, body: await res.json() };
    }, [`/api/box-recipes/${id}`, body]);
  assert.equal((await patch({ name: "Old page" })).status, 200);
  const refused = await patch({ name: "Too late", updatedAt: "2026-01-01T00:00:00+00:00" });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.code, "recipeChanged");
  assert.equal(refused.body.recipe.name, "Old page");
});

test("your own share link opens your saved recipe, not a copy", async () => {
  const { page, user } = await saveRecipe("My UPC");
  await button(page, "Make shareable").click();
  await visible(button(page, "Copy share link"));
  const link = `/box-calculator?recipe=${app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`)}`;
  await page.goto(link);
  await nameIs(page, "My UPC");
  await visible(button(page, "Copy share link"));
  await page.getByRole("button", { name: "Increase Destined Rivals quantity" }).click();
  // Still so after a reload in the middle of the work.
  await page.reload();
  await visible(page.getByText(/We kept the recipe you were working on/));
  await visible(button(page, "Copy share link"));
  assert.equal(await page.getByText(/The shared recipe/).count(), 0);
  await button(page, "Update").click();
  await visible(button(page, "Saved!"));
  // The address is still a link to it.
  assert.equal(new URL(page.url()).search, new URL(link, page.url()).search);
  assert.equal(stored(user), 'My UPC|75|5|[{"set_id": 1, "quantity": 2}]');
  const friend = await app.newPage();
  await friend.goto(link);
  await nameIs(friend, "My UPC");
  await visible(friend.getByText("2", { exact: true }).first());

  // The link is dead once sharing stops, so the address goes back to the plain page.
  await button(page, "Stop sharing").click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop sharing" }).click();
  await visible(button(page, "Make shareable"));
  await page.waitForURL("**/box-calculator");
  await nameIs(page, "My UPC");
});

test("your own share link makes no copy while your saved recipes are missing", async () => {
  const { page, user } = await saveRecipe("My UPC");
  await button(page, "Make shareable").click();
  await visible(button(page, "Copy share link"));
  const link = `/box-calculator?recipe=${app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`)}`;
  let letListThrough;
  const held = new Promise((resolve) => (letListThrough = resolve));
  let list = "failed";
  await page.route("**/api/box-recipes", async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    if (list === "failed") return route.fulfill({ status: 500, json: { error: "x" } });
    await held;
    return route.continue();
  });
  const more = page.getByRole("button", { name: "Increase Destined Rivals quantity" });
  for (const [text, quantity] of [["Could not load your saved recipes", 2], ["Loading saved recipes", 3]]) {
    await page.goto(link);
    await nameIs(page, "My UPC");
    await visible(page.getByText(text));
    await more.click();
    await button(page, "Save").click();
    await visible(button(page, "Saved!"));
    await visible(button(page, "Copy share link"));
    assert.equal(stored(user), `My UPC|75|5|[{"set_id": 1, "quantity": ${quantity}}]`);
    assert.equal(new URL(page.url()).search, new URL(link, page.url()).search);
    list = "slow";
  }
  letListThrough();
  await visible(button(page, "Show saved recipes (1)"));
});

test("a press on the currency switch before the scripts arrive counts", async () => {
  const page = await app.newPage();
  let letScriptsThrough;
  const held = new Promise((resolve) => (letScriptsThrough = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/box-calculator", { waitUntil: "commit" });
  await page.getByRole("group", { name: "Currency" }).getByRole("button", { name: /USD/ }).click();
  letScriptsThrough();
  await visible(page.getByText("Retail / Sticker Price (USD)"));
});

test("when the session has ended, the recipe waits for the visitor to sign in again", async () => {
  const { page, user } = await saveRecipe("Expired");
  await page.context().clearCookies();
  await page.getByLabel(/^Retail/).fill("70");
  await button(page, "Update").press("Enter");
  await visible(page.getByText(/You are no longer signed in, so this was not done/));
  // The buttons went away with the session.
  await visible(page.getByRole("link", { name: "Sign in to save" }));
  await focusIsOn(page, "New");
  assert.equal(recipesOf(user.id), "Expired|75|5|CAD|false");
  await page.getByRole("link", { name: "Sign in to save" }).click();
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("**/box-calculator");
  await button(page, "Update").click();
  await visible(button(page, "Saved!"));
  assert.equal(recipesOf(user.id), "Expired|70|5|CAD|false");
});

test("every saved recipe can be reached and opened with the keyboard, also past the first 100", async () => {
  const user = await app.createUser();
  // Without triggers: more than an account can save now, as one that is older
  // than the limit can have.
  app.stack.sql(
    `set session_replication_role = replica;
     insert into public.box_recipes (user_id, name, retail_price, promo_value, packs, currency, updated_at)
     select '${user.id}', case when g = 1 then repeat('X', 200) else 'Bulk ' || g end, g, 0,
       '[{"set_id": 1, "quantity": 2}]', 'CAD', now() - (g / 4) * interval '1 minute' from generate_series(1, 110) g`
  );
  const page = await signedIn(user);
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, "Show saved recipes (110)").click();
  // The longest name wraps and leaves the delete button in view.
  const trash = await page.getByRole("button", { name: /^Delete recipe X/ }).boundingBox();
  assert.ok(trash.x + trash.width <= 390, JSON.stringify(trash));
  await button(page, "Load more (10 left)").press("Enter");
  await visible(page.getByText("Bulk 110", { exact: true }));
  // "Load more" is gone; the first recipe that it brought has the focus.
  await page.waitForFunction(() => /^Bulk 10\d/.test(document.activeElement?.textContent ?? ""));
  const rows = page.getByRole("group", { name: "Saved recipes" }).getByRole("listitem");
  assert.equal(new Set(await rows.allInnerTexts()).size, 110);
  await page.getByRole("button", { name: /^Bulk 110/ }).press("Enter");
  await page.waitForFunction(() => document.querySelector('[placeholder="Recipe name…"]')?.value === "Bulk 110");

  // A full account is told so, and the recipe stays in the form.
  await button(page, "New").click();
  await addPacks(page);
  await nameField(page).fill("One too many");
  await button(page, "Save").click();
  await visible(page.getByText("You can save up to 100 recipes. Delete one you no longer need, then save again."));
  assert.equal(await nameField(page).inputValue(), "One too many");
});

test("the page does not move while it loads, and keeps what was typed before that", async () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    const page = await app.newPage({ viewport });
    await page.addInitScript(() => {
      window.moved = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) window.moved += entry.value;
      }).observe({ type: "layout-shift", buffered: true });
    });
    await page.goto("/box-calculator", { waitUntil: "networkidle" });
    await visible(page.getByRole("link", { name: "Sign in to save" }));
    const moved = await page.evaluate(() => window.moved);
    assert.ok(moved < 0.01, `${viewport.width} px: ${moved}`);
  }

  // The fields are in the HTML. Hold the scripts back, and type first.
  const page = await app.newPage();
  let letScriptsThrough;
  const held = new Promise((resolve) => (letScriptsThrough = resolve));
  await page.route("**/_next/static/**/*.js", async (route) => {
    await held;
    await route.continue();
  });
  const friend = await app.createUser();
  app.stack.sql(`insert into public.box_recipes (user_id, name, retail_price, promo_value, packs, currency, is_public)
    values ('${friend.id}', 'Friend box', 75, 0, '[{"set_id": 1, "quantity": 2}]', 'CAD', true)`);
  const code = app.stack.sql(`select share_code from public.box_recipes where user_id = '${friend.id}'`);
  await page.goto(`/box-calculator?recipe=${code}`, { waitUntil: "commit" });
  await nameField(page).fill("Typed early");
  await page.getByLabel(/^Retail/).fill("9.99");
  await page.locator("select").selectOption({ index: 1 });
  await page.getByLabel("Qty:").fill("3");
  // Nothing happens yet, so it is pressed again. That is still one press.
  await button(page, "Add Packs").click();
  await button(page, "Add Packs").click();
  letScriptsThrough();
  await visible(page.getByRole("link", { name: "Sign in to save" }));
  await visible(page.getByText("Good Deal", { exact: true }));
  await visible(page.getByText("3", { exact: true }).first());
  assert.equal(await page.getByRole("button", { name: /^Remove / }).count(), 1);
  assert.equal(new URL(page.url()).search, `?recipe=${code}`);
  await visible(button(page, "Open the shared recipe"));
  assert.equal(await nameField(page).inputValue(), "Typed early");
  assert.equal(await page.getByText("C$9.99").count() > 0, true);

  // The same again, now with that recipe kept in the browser.
  await page.route("**/_next/static/**/*.js", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await route.continue();
  });
  await page.reload({ waitUntil: "commit" });
  await nameField(page).fill("Typed again");
  await button(page, "Typed early").click();
  await nameIs(page, "Typed early");
  await visible(page.getByText("Good Deal", { exact: true }));
});

test("a shared link opens after one broken request, and after more it can be tried again", async () => {
  const { page, user } = await saveRecipe("Try twice");
  await button(page, "Make shareable").click();
  await visible(button(page, "Copy share link"));
  const code = app.stack.sql(`select share_code from public.box_recipes where user_id = '${user.id}'`);
  const visitor = await app.newPage();
  const breakRequests = (times) =>
    visitor.route("**/rest/v1/rpc/get_shared_recipe", (route) => route.abort(), { times });
  const opens = () =>
    visitor.waitForFunction(() => document.querySelector('[placeholder="Recipe name…"]')?.value === "Try twice");
  await breakRequests(1);
  await visitor.goto(`/box-calculator?recipe=${code}`);
  await opens();
  assert.equal(await visitor.getByText("We could not load the shared recipe.").count(), 0);

  await breakRequests(2);
  await visitor.reload();
  await visible(visitor.getByText("We could not load the shared recipe."));
  await button(visitor, "Try again").click();
  await opens();
  // "New" leaves the link, also in the address.
  await button(visitor, "New").click();
  await visitor.waitForURL("**/box-calculator");
  assert.equal(await nameField(visitor).inputValue(), "My Collection Box");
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
