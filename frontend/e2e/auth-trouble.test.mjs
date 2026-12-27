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

// 402: the project is over its quota.
for (const fault of [503, 402, 429, "drop", "hang"]) {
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

test("a session survives a renewal that is refused, and is renewed once per page", async () => {
  const { page } = await signedInPage();
  await expireSession(page);
  for (const fault of [429, 402]) {
    app.stack.breakAuth((_method, path) => (path.includes("refresh_token") ? fault : null));
    await page.goto("/portfolio");
    await visible(unavailable(page));
    assert.equal((await sessionCookies(page)).length, 1);
  }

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

/** Fails unless all of `locator` is on the screen, clear of the header that stays at the top. */
async function onScreen(page, locator, what) {
  await visible(locator);
  await page.waitForTimeout(300); // the page may still be moving to it
  const [box, header, height] = [
    await locator.boundingBox(),
    await page.locator("[data-site-header]").boundingBox(),
    await page.evaluate(() => window.innerHeight),
  ];
  const where = `${Math.round(box.y)} to ${Math.round(box.y + box.height)}, below ${header.height} and above ${height}`;
  assert.ok(box.y >= header.y + header.height && box.y + box.height <= height, `${what}: ${where}`);
}

test("a refused form says why where the visitor is looking, on a small phone", async () => {
  const user = await app.createUser();
  for (const viewport of [{ width: 375, height: 548 }, { width: 320, height: 480 }]) {
    const page = await app.newPage({ viewport });
    const where = (what) => `${what} at ${viewport.width}`;
    const alert = (text) => page.getByRole("alert").filter({ hasText: text });
    await page.goto("/auth/signup");
    await page.getByLabel("Username").fill(user.username);
    await page.getByLabel("Email").fill(`new${viewport.width}@example.com`);
    await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm Password").fill("Other-horse-battery-1");
    const create = page.getByRole("button", { name: "Create Account" });
    await create.click();
    await onScreen(page, alert("Passwords do not match"), where("different passwords"));
    // The same mistake again, sent from a field at the other end of the form.
    await page.getByLabel("Username").focus();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByLabel("Username").press("Enter");
    await onScreen(page, alert("Passwords do not match"), where("the same mistake again"));
    await page.getByLabel("Confirm Password").fill(PASSWORD);
    await create.click();
    const taken = alert("This username is taken.");
    await onScreen(page, taken, where("a taken username"));
    // The button was switched off meanwhile. The keyboard must not lose its place.
    assert.ok(await taken.evaluate((el) => el === document.activeElement));

    await page.goto("/auth/login");
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill("Totally-wrong-1");
    await page.getByRole("button", { name: "Sign In" }).click();
    await onScreen(page, alert("Incorrect email or password."), where("a wrong password"));

    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await page.goto("/account");
    await page.getByLabel("New Password", { exact: true }).fill(PASSWORD);
    await page.getByLabel("Confirm New Password").fill("Other-horse-battery-1");
    await page.getByLabel("Current Password").fill(PASSWORD);
    const update = page.getByRole("button", { name: "Update Password" });
    await update.and(page.locator(":enabled")).waitFor();
    await page.getByLabel("Current Password").press("Enter");
    await onScreen(page, alert("Passwords do not match"), where("the password form"));
    await page.context().close();
  }
});

test("a long name does not widen the page, and the account menu stays in reach", async () => {
  // Narrower screens have the menu button, which shows no name.
  for (const name of ["pokemon_collector_canada_2024_xy", "W".repeat(32)]) {
    const page = await app.newPage();
    const user = await app.createUser(name);
    await page.signIn(user.email);
    await page.waitForURL("/");
    const account = page.locator("header").getByRole("button", { name });
    for (const width of [1024, 1100, 1279, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      for (const path of ["/account", "/prices"]) {
        await page.goto(path);
        await visible(account);
        const wide = await page.evaluate(() => document.documentElement.scrollWidth);
        assert.ok(wide <= width, `${path} with ${name}: ${wide} px on a screen of ${width} px`);
        const arrow = await account.locator("svg").boundingBox();
        assert.ok(arrow.x + arrow.width <= width, `${path} with ${name} at ${width}: the arrow is off the screen`);
        assert.ok(arrow.width >= 16, `${path} with ${name} at ${width}: the arrow is squeezed`);
      }
      // The whole name is in the menu.
      await account.click();
      const inMenu = page.locator("#user-menu").getByText(name);
      await visible(inMenu);
      assert.ok(await inMenu.evaluate((el) => el.scrollWidth <= el.clientWidth), `${name} is cut off in the menu`);
    }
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

// As when the visitor chooses Sign Out on a phone, which ends every session.
const endSessions = (user) => app.stack.sql(`delete from auth.sessions where user_id = '${user.id}'`);
const NOTHING_CHANGED = "Your session has ended, so nothing was saved or changed.";
const SESSION_ENDED = "Your session has ended. Changes you had not saved may be lost. Sign in to continue.";

test("a change that fails because the session has ended says so on the login form", async () => {
  const attempts = {
    "a new password": async (page) => {
      await page.getByLabel("Current Password").fill(PASSWORD);
      await page.getByLabel("New Password", { exact: true }).fill("Different-horse-battery-2");
      await page.getByLabel("Confirm New Password").fill("Different-horse-battery-2");
      await page.getByRole("button", { name: "Update Password" }).click();
    },
    "a new username": async (page) => {
      await page.getByLabel("Username").fill("somebody_else");
      await page.getByRole("button", { name: "Update Username" }).click();
    },
    "an export": (page) => page.getByRole("button", { name: "Export my data" }).click(),
    "a deletion": async (page) => {
      await page.getByRole("button", { name: "Delete Account" }).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
      await dialog.getByRole("button", { name: "Delete account" }).click();
    },
  };
  for (const [what, attempt] of Object.entries(attempts)) {
    const { page, user } = await signedInPage("/account");
    await visible(page.getByText(user.email));
    endSessions(user);
    await attempt(page);
    await page.waitForURL("**/auth/login?*");
    await visible(page.getByText(NOTHING_CHANGED));
    await page.waitForTimeout(500);
    assert.ok(await page.getByText(NOTHING_CHANGED).isVisible(), `${what}: the reason did not stay`);
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("**/account");
    await visible(page.getByText(user.email));
    await page.context().close();
  }
});

test("a session that has ended is explained when a page is opened or reloaded", async () => {
  // A click in a tab that has not noticed yet.
  const { page, user } = await signedInPage();
  await page.goto("/privacy");
  const menu = page.locator("header").getByRole("button", { name: user.username });
  await menu.click();
  endSessions(user);
  const visited = [];
  page.on("framenavigated", (frame) => visited.push(new URL(frame.url()).pathname));
  await page.locator("#user-menu").getByRole("link", { name: "Account Settings" }).click();
  await visible(page.getByText(SESSION_ENDED));
  await visible(signedOutHeader(page));
  await page.waitForTimeout(1000);
  assert.equal(new URL(page.url()).pathname, "/auth/login");
  assert.ok(visited.length <= 2, `went back and forth: ${visited.join(" ")}`);

  const { page: second, user: other } = await signedInPage("/account");
  endSessions(other);
  await second.reload();
  await visible(second.getByText(SESSION_ENDED));
});

test("signing out in one tab does not tell the other tabs that the session has ended", async () => {
  const { page: first, user } = await signedInPage("/account");
  await visible(first.getByText(user.email));
  const others = [];
  for (let i = 0; i < 3; i++) {
    const tab = await first.context().newPage();
    await tab.goto("/account");
    await visible(tab.getByText(user.email));
    others.push(tab);
  }
  await first.locator("header").getByRole("button", { name: user.username }).click();
  await first.getByRole("button", { name: "Sign Out" }).click();
  await first.waitForURL("/");
  for (const tab of others) {
    await tab.waitForURL("**/auth/login?next=%2Faccount");
    await visible(tab.getByRole("heading", { name: "Welcome back" }));
    assert.equal(await tab.getByText("Your session has ended").count(), 0);
  }
});

test("a visitor who is signed in does not get the login or sign-up form", async () => {
  const { page } = await signedInPage();
  await page.goto("/auth/login?next=%2Faccount");
  await page.waitForURL("**/account");
  await page.goto("/auth/signup");
  await page.waitForURL("/");
});

// All tabs share one limit of requests a minute. Every tab that hears of a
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

test("a browser that does not keep the session is told so, and the form works again", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  // As with blocked cookies: the answer arrives, the session cookie does not.
  await page.route("**/api/auth/sign-in", (route) =>
    route.fulfill({ json: { user: { id: user.id, email: user.email } } })
  );
  const notice = page.getByRole("alert").filter({ hasText: "your browser blocks cookies" });
  await page.goto("/portfolio");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  const button = page.getByRole("button", { name: "Sign In", exact: true });
  for (let i = 0; i < 2; i++) {
    await button.click();
    await visible(notice);
    await visible(button.and(page.locator(":enabled")));
    assert.equal(new URL(page.url()).pathname, "/auth/login");
    assert.equal(await page.getByText("Your session has ended").count(), 0);
  }
  // The usual way in, without a page to return to, leaves the form.
  await page.signIn(user.email);
  await page.waitForURL("/");
  await visible(notice);
});

test("a session check that is never answered ends, and a new one starts when the connection is back", async () => {
  const { page } = await signedInPage();
  const url = "**/api/auth/me";
  let checks = 0;
  const stall = () => { checks += 1; };
  await page.route(url, stall);
  await page.goto("/portfolio");
  await page.waitForTimeout(2_500);
  assert.equal(checks, 1);
  await page.unroute(url, stall);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await visible(page.getByRole("heading", { name: "My Portfolio" }));

  await page.route(url, stall);
  await page.goto("/account");
  // The check itself may take 10 s.
  await unavailable(page).waitFor({ timeout: 20_000 });
  await page.unroute(url, stall);
  await page.getByRole("button", { name: "Try again" }).click();
  await visible(page.getByRole("heading", { name: "Account Settings" }));
});

// Safari keeps the page that is left in memory. Chromium does not do that here, so the test says so.
test("a page that Back brings from memory waits for the session, and keeps what was typed", async () => {
  const { page, user } = await signedInPage("/portfolio");
  const url = "**/api/auth/me";
  const lose = (route) => route.abort();
  const comeBack = () =>
    page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    });

  await page.getByRole("button", { name: "Add Holding" }).first().click();
  const quantity = page.getByRole("dialog").getByLabel("Quantity");
  await quantity.fill("7");
  await page.route(url, lose);
  await comeBack();
  await visible(unavailable(page));
  assert.equal(await quantity.isVisible(), false);
  // Escape does not lift the cover, and the button works above the open form.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await visible(unavailable(page));
  await page.unroute(url, lose);
  await page.getByRole("button", { name: "Try again" }).click();
  await visible(quantity);
  assert.equal(await quantity.inputValue(), "7");
  assert.equal(await quantity.evaluate((field) => field === document.activeElement), true);

  // Nothing on this page belongs to the account, except the name in the header.
  await page.goto("/prices");
  const name = page.locator("header").getByText(user.username);
  await visible(name);
  await page.route(url, lose);
  await comeBack();
  await name.waitFor({ state: "hidden" });
  await visible(page.getByRole("heading", { level: 1 }));
  assert.equal(await signedOutHeader(page).count(), 0);
  await page.unroute(url, lose);
  // It asks again by itself.
  await visible(name);
});

test("what is entered before the page's scripts have arrived is kept", async () => {
  const user = await app.createUser();
  const early = async (path, values) => {
    const page = await app.newPage();
    let letScriptsThrough;
    const held = new Promise((resolve) => (letScriptsThrough = resolve));
    await page.route("**/_next/static/**/*.js", async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(path, { waitUntil: "commit" });
    for (const [label, value] of Object.entries(values)) {
      await page.getByLabel(label, { exact: true }).fill(value);
    }
    letScriptsThrough();
    // It is there once the page is alive, and the form knows the fields by then.
    await page.locator('form button[type="submit"]:enabled').waitFor();
    for (const [label, value] of Object.entries(values)) {
      assert.equal(await page.getByLabel(label, { exact: true }).inputValue(), value, `${label} on ${path}`);
    }
    return page;
  };
  await early("/auth/signup", {
    Username: "early_bird",
    Email: "early@example.com",
    Password: PASSWORD,
    "Confirm Password": PASSWORD,
  });
  await early("/auth/forgot-password", { Email: "early@example.com" });
  const page = await early("/auth/login", { Email: user.email, Password: PASSWORD });
  await page.getByRole("button", { name: "Sign In", exact: true }).click();
  await page.waitForURL("/");
});
