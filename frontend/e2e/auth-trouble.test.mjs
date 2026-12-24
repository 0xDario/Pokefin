// What a visitor sees when the auth service, the connection or the captcha
// fails, and when two tabs are signed in to different accounts.

import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

let app;
before(async () => {
  app = await startApp();
}, { timeout: 180_000 });
after(() => app?.stop());
afterEach(() => app.stack.breakAuth());

const signedOutHeader = (page) => page.locator("header").getByRole("link", { name: "Sign In" });
const unavailable = (page) => page.getByText("We couldn't confirm that you're signed in.");
const sessionCookies = async (page) =>
  (await page.context().cookies()).filter((c) => /-auth-token(\.\d+)?$/.test(c.name));

async function signedInPage(path = "/") {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  if (path !== "/") await page.goto(path);
  return { page, user };
}

/** Make the access token look expired, so that the next request renews it. */
async function expireSession(page) {
  const [cookie] = await sessionCookies(page);
  const session = JSON.parse(Buffer.from(cookie.value.replace("base64-", ""), "base64url"));
  session.expires_at = Math.floor(Date.now() / 1000) - 10;
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  await page.context().addCookies([{ ...cookie, value }]);
}

for (const fault of [503, 429, "drop", "hang"]) {
  test(`a signed-in visitor is not sent to the login form when the auth service answers with ${fault}`, async () => {
    const { page } = await signedInPage();
    app.stack.breakAuth(() => fault);
    for (const path of ["/portfolio", "/account"]) {
      await page.goto(path);
      await visible(unavailable(page));
      assert.equal(new URL(page.url()).pathname, path);
    }
    app.stack.breakAuth();
    await page.getByRole("button", { name: "Try again" }).click();
    await visible(page.getByRole("heading", { name: "Account Settings" }));
  });
}

test("a session survives a renewal that is refused with 429, and is renewed once per page", async () => {
  const { page } = await signedInPage();
  await expireSession(page);
  app.stack.breakAuth((_method, path) => (path.includes("refresh_token") ? 429 : null));
  await page.goto("/portfolio");
  await visible(unavailable(page));
  assert.equal((await sessionCookies(page)).length, 1);

  app.stack.breakAuth();
  const before = app.stack.requests.length;
  await page.goto("/portfolio");
  await visible(page.getByRole("heading", { name: "My Portfolio" }));
  const renewals = app.stack.requests.slice(before).filter((r) => r.path === "/auth/v1/token");
  assert.equal(renewals.length, 1);
});

test("a page opened during an outage finds the visitor again without help", async () => {
  const { page, user } = await signedInPage();
  app.stack.breakAuth(() => 503);
  await page.goto("/privacy");
  await visible(signedOutHeader(page));
  app.stack.breakAuth();
  await visible(page.locator("header").getByRole("button", { name: user.username }));
});

test("signing out works during an outage, and says so when it did not work", async () => {
  const { page, user } = await signedInPage();
  const signOut = async () => {
    await page.getByRole("button", { name: user.username, exact: false }).click();
    await page.getByRole("button", { name: "Sign Out" }).click();
  };
  await page.context().setOffline(true);
  await signOut();
  await visible(page.getByRole("alert").getByText("you are still signed in"));
  await visible(page.locator("header").getByRole("button", { name: user.username }));
  await page.context().setOffline(false);

  app.stack.breakAuth(() => 503);
  await signOut();
  await visible(signedOutHeader(page));
  assert.deepEqual(await sessionCookies(page), []);
  app.stack.breakAuth();
  await page.goto("/portfolio");
  await page.waitForURL("**/auth/login?next=%2Fportfolio");
});

test("too many attempts are named as such", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email, "Wrong-password-12");
  await visible(page.getByText("Incorrect email or password."));
  for (let i = 0; i < 9; i++) {
    await page.request.post("/api/auth/sign-in", { data: {} });
  }
  await page.getByRole("button", { name: "Sign In" }).click();
  await visible(page.getByText("Too many attempts. Please wait a minute and try again."));
});

test("a captcha that cannot load is explained and can be tried again", async () => {
  const user = await app.createUser();
  for (const path of ["/auth/signup", "/auth/forgot-password", "/auth/login"]) {
    const page = await app.newPage();
    const blocked = "https://challenges.cloudflare.com/**";
    const abort = (route) => route.abort();
    await page.route(blocked, abort);
    await page.goto(path);
    await visible(page.getByText("The security check could not load."));
    if (path !== "/auth/login") continue;
    await page.unroute(blocked, abort);
    await page.getByRole("button", { name: "Try again" }).click();
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
  }
});

test("the account page needs the right current password", async () => {
  const { page } = await signedInPage("/account");
  const fill = async (current) => {
    await page.getByLabel("Current Password").fill(current);
    await page.getByLabel("New Password", { exact: true }).fill("Different-horse-battery-2");
    await page.getByLabel("Confirm New Password").fill("Different-horse-battery-2");
    await page.getByRole("button", { name: "Update Password" }).click();
  };
  await fill("Totally-wrong-1");
  await visible(page.getByText("Your current password is incorrect."));
  await fill(PASSWORD);
  await visible(page.getByText("Password updated."));
  await page.reload();
  await visible(page.getByRole("heading", { name: "Account Settings" }));
});

test("an outage on the account page is not called an expired session", async () => {
  const { page, user } = await signedInPage("/account");
  await visible(page.getByRole("heading", { name: "Account Settings" }));
  app.stack.breakAuth(() => 503);
  await page.getByLabel("Current Password").fill(PASSWORD);
  await page.getByLabel("New Password", { exact: true }).fill("Different-horse-battery-2");
  await page.getByLabel("Confirm New Password").fill("Different-horse-battery-2");
  await page.getByRole("button", { name: "Update Password" }).click();
  await visible(page.getByText("Service temporarily unavailable. Please try again."));
  await page.getByRole("button", { name: "Delete Account" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await visible(dialog.getByText("We couldn't delete your account. Please try again."));
  assert.equal(app.stack.sql(`select count(*) from auth.users where id = '${user.id}'`), "1");
});

// The browser may or may not have seen the headers that end the session.
for (const headers of ["with its headers", "without its headers"]) {
  test(`a deletion whose answer got lost (${headers}) is still reported as done`, async () => {
    const { page, user } = await signedInPage("/account");
    const cookies = await page.context().cookies();
    await page.route("**/api/account/delete", async (route) => {
      await route.fetch();
      if (headers.startsWith("without")) {
        await page.context().clearCookies();
        await page.context().addCookies(cookies);
      }
      await route.abort();
    });
    await page.getByRole("button", { name: "Delete Account" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
    await dialog.getByRole("button", { name: "Delete account" }).click();
    await page.waitForURL("/");
    await visible(page.getByText("Your account and everything saved in it have been deleted."));
    assert.equal(app.stack.sql(`select count(*) from auth.users where id = '${user.id}'`), "0");
    assert.deepEqual(await sessionCookies(page), []);
  });
}

test("an account that still exists is never reported as deleted", async () => {
  const { page, user } = await signedInPage("/account");
  // The session ends, and then the deletion does not reach us.
  await page.route("**/api/account/delete", async (route) => {
    await page.context().clearCookies();
    await route.abort();
  });
  await page.getByRole("button", { name: "Delete Account" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  const press = () => dialog.getByRole("button", { name: "Delete account" }).click();
  await press();
  await visible(dialog.getByText("We couldn't reach Pokéfin."));
  await page.unroute("**/api/account/delete");
  await press();
  await visible(dialog.getByText("We couldn't confirm that your account was deleted."));
  assert.equal(app.stack.sql(`select count(*) from auth.users where id = '${user.id}'`), "1");
});

test("a tab never acts on an account that another tab signed in to", async () => {
  const { page: first, user } = await signedInPage("/account");
  await visible(first.getByText(user.email));
  const other = await app.createUser();
  const second = await first.context().newPage();
  await second.goto("/");
  await second.getByRole("button", { name: user.username, exact: false }).click();
  await second.getByRole("button", { name: "Sign Out" }).click();
  // The first tab follows at once, without being looked at.
  await first.waitForURL("**/auth/login?next=%2Faccount");
  await second.goto("/auth/login");
  await second.getByLabel("Email").fill(other.email);
  await second.getByLabel("Password").fill(PASSWORD);
  await second.getByRole("button", { name: "Sign In" }).click();
  await second.waitForURL("/");
  // The login form notices too, and carries on to the page it was asked for.
  await first.waitForURL("**/account");
  await visible(first.getByText(other.email));

  // A page that missed the news is refused by the server, and says why for as
  // long as it takes to read it.
  await first.route("**/api/profile", (route) =>
    route.continue({ headers: { ...route.request().headers(), "x-pokefin-account": user.id } })
  );
  await first.getByLabel("Username").fill("taken_over");
  await first.getByRole("button", { name: "Update Username" }).click();
  const why = first.getByText("You signed in to another account in this browser, so nothing was changed.");
  await visible(why.first());
  await first.waitForTimeout(1500);
  await visible(why.first());
  await first.unroute("**/api/profile");
  for (const [method, path, data] of [["DELETE", "/api/account/delete"], ["PATCH", "/api/profile", { username: "taken_over" }]]) {
    const res = await first.request.fetch(path, {
      method,
      data,
      headers: { "x-pokefin-request": "1", "x-pokefin-account": user.id, origin: new URL(first.url()).origin },
    });
    assert.equal(res.status(), 409, path);
  }
  assert.equal(app.stack.sql(`select count(*) from public.profiles where username in ('${user.username}', '${other.username}')`), "2");
});

test("a visitor who is signed in does not get the login or sign-up form", async () => {
  const { page } = await signedInPage();
  await page.goto("/auth/login?next=%2Faccount");
  await page.waitForURL("**/account");
  await page.goto("/auth/signup");
  await page.waitForURL("/");
});
