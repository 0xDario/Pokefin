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

test("a password change whose answer got lost is not called a failure", async () => {
  const { page, user } = await signedInPage("/account");
  const next = "Different-horse-battery-2";
  const change = async (current) => {
    await page.getByLabel("Current Password").fill(current);
    await page.getByLabel("New Password", { exact: true }).fill(next);
    await page.getByLabel("Confirm New Password").fill(next);
    await page.getByRole("button", { name: "Update Password" }).click();
  };
  const url = "**/api/auth/update-password";
  await page.route(url, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await change(PASSWORD);
  await visible(page.getByText("Your password may already be changed"));
  await page.unroute(url);
  await change(PASSWORD);
  await visible(page.getByText("try the new password you chose then"));
  await change(next);
  await visible(page.getByText("This is already your password."));
  const later = await app.newPage();
  await later.signIn(user.email, next);
  await later.waitForURL("/");
});

test("a username that cannot be read is not shown as empty, and comes back by itself", async () => {
  const { page, user } = await signedInPage();
  app.stack.sql("revoke select on public.profiles from authenticated");
  try {
    await page.goto("/account");
    await visible(page.getByText("We couldn't load your username."));
    assert.equal(await page.getByLabel("Username").count(), 0);
  } finally {
    app.stack.sql("grant select on public.profiles to authenticated");
  }
  await visible(page.locator("header").getByRole("button", { name: user.username }));
  assert.equal(await page.getByLabel("Username").inputValue(), user.username);
});

test("the forms, the security check and a long address fit on a small phone", async () => {
  const fits = async (page, what) => {
    const { wide, screen } = await page.evaluate(() => ({
      wide: document.documentElement.scrollWidth,
      screen: document.documentElement.clientWidth,
    }));
    assert.ok(wide <= screen, `${what}: ${wide} px on a screen of ${screen} px`);
  };
  const checkFits = async (page, what) => {
    const box = page.locator("[data-captcha-box]");
    await visible(box);
    const inner = await box.boundingBox();
    const form = await page.locator("form").filter({ has: box }).boundingBox();
    assert.ok(inner.x + inner.width <= form.x + form.width, `${what}: the check is wider than the form`);
    await fits(page, what);
  };
  for (const width of [320, 360, 390]) {
    const page = await app.newPage({ viewport: { width, height: 700 } });
    for (const path of ["/auth/login", "/auth/signup", "/auth/forgot-password"]) {
      await page.goto(path);
      await checkFits(page, `${path} at ${width}`);
    }
    const user = await app.createUser();
    const email = `averyveryverylongfirstname.lastname.${width}@subdomain.example-company.com`;
    app.stack.sql(`update auth.users set email = '${email}' where id = '${user.id}'`);
    await page.signIn(email);
    await page.waitForURL("/");
    await page.goto("/account");
    await visible(page.getByText(email));
    await fits(page, `/account at ${width}`);
    await page.getByLabel("Current Password").focus();
    await checkFits(page, `the password form at ${width}`);
    await page.getByRole("button", { name: "Open main menu" }).click();
    await visible(page.locator("#mobile-nav").getByText(email));
    await fits(page, `the menu at ${width}`);
    await page.context().close();
  }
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

// All tabs share one limit of 60 requests a minute. Every tab that hears of a
// change asks the server once, and its own report must not restart the others.
test("a dozen open tabs follow a sign-in and a sign-out with one check each", async () => {
  const user = await app.createUser();
  const first = await app.newPage();
  const context = first.context();
  const checks = [];
  context.on("response", (r) => {
    if (r.url().endsWith("/api/auth/me")) checks.push(r.status());
  });
  const tabs = [first];
  while (tabs.length < 12) tabs.push(await context.newPage());
  for (const tab of tabs) await tab.goto("/privacy");
  await first.goto("/auth/login");
  for (const tab of tabs) await visible(signedOutHeader(tab));

  /** Runs `change`, waits until every tab shows it, and gives the number of checks. */
  const checksFor = async (change, shows) => {
    await first.waitForLoadState("networkidle");
    checks.length = 0;
    await change();
    for (const tab of tabs) await visible(shows(tab));
    // Long enough for a check too many to show up.
    await first.waitForTimeout(1500);
    assert.deepEqual(checks.filter((status) => status !== 200), []);
    return checks.length;
  };
  const account = (tab) => tab.locator("header").getByRole("button", { name: user.username });
  const signIn = await checksFor(async () => {
    await first.getByLabel("Email").fill(user.email);
    await first.getByLabel("Password").fill(PASSWORD);
    await first.getByRole("button", { name: "Sign In" }).click();
  }, account);
  assert.equal(signIn, 12);
  const signOut = await checksFor(async () => {
    await account(first).click();
    await first.getByRole("button", { name: "Sign Out" }).click();
  }, signedOutHeader);
  // The tab that signed out knows it already.
  assert.equal(signOut, 11);
});
