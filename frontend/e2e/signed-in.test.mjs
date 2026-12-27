// Signed-in features through a real browser, the real app, the real Supabase
// auth server and the real row level security policies.
//
// Why this exists: on 2026-05-27 session cookies became HttpOnly and every
// signed-in query from the browser started running as `anon`. All 142 unit
// tests stayed green because they mocked the Supabase client, and the
// portfolio, saved recipes and profile were broken in production for months.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE_URL, PASSWORD, startApp, visible } from "./app.mjs";

let app;
before(async () => {
  app = await startApp();
}, { timeout: 180_000 });
after(() => app?.stop());

const portfolioHeading = (page) => page.getByRole("heading", { name: "My Portfolio" });

async function signedInPage() {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  return { page, user };
}

test("the header shows the username after signing in, and after a reload", async () => {
  const { page, user } = await signedInPage();
  const avatar = page.getByRole("button", { name: user.username, exact: false });
  await visible(avatar.getByText(user.username, { exact: true }));
  await page.reload();
  await visible(avatar.getByText(user.username, { exact: true }));
  const me = await page.request.get("/api/auth/me");
  assert.equal((await me.json()).profile?.username, user.username);
});

test("the username can be changed on the account page", async () => {
  const { page, user } = await signedInPage();
  await page.goto("/account");
  const field = page.getByLabel("Username");
  await page.waitForFunction((v) => document.querySelector("#username")?.value === v, user.username);
  await field.fill(`${user.username}_new`);
  const update = page.getByRole("button", { name: "Update Username" });
  await update.press("Enter");
  await visible(page.getByText("Username updated."));
  // The button was switched off meanwhile. The keyboard must not lose its place.
  assert.ok(await update.evaluate((el) => el === document.activeElement));
  assert.equal(app.stack.sql(`select username from public.profiles where id = '${user.id}'`), `${user.username}_new`);
});

test("a taken username is refused with a clear message", async () => {
  const other = await app.createUser();
  const { page, user } = await signedInPage();
  await page.goto("/account");
  await page.waitForFunction((v) => document.querySelector("#username")?.value === v, user.username);
  await page.getByLabel("Username").fill(other.username);
  await page.getByRole("button", { name: "Update Username" }).click();
  await visible(page.getByText("Username is taken"));
});

test("a wrong password can be corrected without reloading the page", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  const tokens = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/auth/sign-in")) tokens.push(r.postDataJSON().captchaToken);
  });
  await page.signIn(user.email, "Wrong-password-12");
  await visible(page.getByText("Incorrect email or password."));
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/");
  assert.equal(tokens.length, 2);
  assert.notEqual(tokens[0], tokens[1], "a captcha token must never be sent twice");
});

// Pages behind sign-in redirect a signed-out visitor to the login form. The
// browser remembers a redirect it was given for a link, so one that was looked
// up while signed out must not decide where the same link leads afterwards.
for (const [from, start, landsOn, menuItem, opened] of [
  ["reading the privacy page", async (page) => {
    await page.goto("/privacy", { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "account page" }).last().scrollIntoViewIfNeeded();
    await page.waitForLoadState("networkidle");
    await page.getByRole("banner").getByRole("link", { name: "Sign In" }).click();
  }, "/privacy", "Account Settings", "/account"],
  ["following a link to the account page", async (page) => {
    await page.goto("/privacy", { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "account page" }).first().click();
  }, "/account", "Account Settings", "/account"],
  ["following the footer's Portfolio link", async (page) => {
    await page.goto("/", { waitUntil: "networkidle" });
    await page.getByRole("contentinfo").getByRole("link", { name: "Portfolio" }).click();
  }, "/portfolio", "My Portfolio", "/portfolio"],
]) {
  test(`${menuItem} opens after ${from} signed out, then signing in`, async () => {
    const user = await app.createUser();
    const page = await app.newPage();
    await start(page);
    await page.waitForURL("**/auth/login**");
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    // Back to the page the visitor asked for, and not through the login form.
    await page.waitForURL((url) => url.pathname === landsOn);
    if (landsOn !== "/") {
      await visible(page.getByRole("heading", { level: 1 }).first());
      await page.getByRole("banner").getByRole("link", { name: "Pokéfin" }).click();
      await page.waitForURL("/");
    }
    await page.getByRole("button", { name: user.username, exact: false }).click();
    await page.getByRole("banner").getByRole("link", { name: menuItem }).click();
    await page.waitForURL(`**${opened}`);
    await visible(page.getByRole("heading", { level: 1 }).first());
  });
}

test("Sign In in the header, the menu and the footer leads back to the page with its filters", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.goto("/prices?view=flat&q=booster+box");
  await visible(page.getByRole("searchbox").or(page.getByRole("textbox")).first());
  const address = () => page.evaluate(() => location.pathname + location.search);
  const from = await address();
  const login = `/auth/login?next=${encodeURIComponent(from)}`;
  const signup = `/auth/signup?next=${encodeURIComponent(from)}`;
  const header = page.getByRole("banner");
  for (const [part, name, href] of [
    [page.getByRole("contentinfo"), "Sign In", login],
    [page.getByRole("contentinfo"), "Sign Up", signup],
    [header, "Sign Up", signup],
  ]) {
    assert.equal(await part.getByRole("link", { name }).getAttribute("href"), href);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await header.getByRole("button", { name: "Open main menu" }).click();
  await header.getByRole("link", { name: "Sign Up" }).click();
  await page.waitForURL(signup);
  // From one sign-in page to another it stays the same page to return to.
  await header.getByRole("button", { name: "Open main menu" }).click();
  await header.getByRole("link", { name: "Sign In" }).click();
  await page.waitForURL(login);
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("main").getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL(from);
});

test("Back after signing in does not lead to the login form", async () => {
  const user = await app.createUser();
  const page = await app.newPage();
  await page.goto("/privacy");
  await page.goto("/portfolio");
  await page.waitForURL("**/auth/login?next=%2Fportfolio");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/portfolio");
  await visible(portfolioHeading(page));
  await page.goBack();
  await page.waitForURL("/privacy");
});

test("a link cannot send anyone to another site, or back to the login form, after signing in", async () => {
  for (const next of [
    "https://example.com/", "//example.com", "/%5Cexample.com", "/auth/login", "/api/account/export",
    // The browser drops the "." or ".." and is left with "//example.com".
    "/.//example.com/", "/portfolio/..//example.com", "/%2e//example.com", "/./\\example.com", "/.//example.com/%2e%2e/",
    // Long enough for the server to refuse the app's own request for the page.
    `/.//example.com/?${"a".repeat(13_000)}`,
  ]) {
    const user = await app.createUser();
    const page = await app.newPage();
    await page.goto(`/auth/login?next=${encodeURIComponent(next)}`);
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign In" }).click();
    await page.waitForURL("/");
    await visible(page.getByRole("button", { name: user.username, exact: false }));
    assert.equal(new URL(page.url()).origin, BASE_URL, next.slice(0, 60));
  }
});

test("a session that ends while the portfolio is open leads back there after signing in again", async () => {
  const { page, user } = await signedInPage();
  await page.clock.install();
  await page.goto("/portfolio");
  await visible(portfolioHeading(page));
  await page.context().clearCookies();
  // The app checks the session again when the visitor returns to the tab after a while.
  await page.clock.fastForward("01:00");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForURL("**/auth/login?next=%2Fportfolio");
  await visible(page.getByText("Your session has ended. Changes you had not saved may be lost. Sign in to continue."));
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/portfolio");
  await visible(portfolioHeading(page));
});

test("signing out ends the session on the server", async () => {
  const { page, user } = await signedInPage();
  await page.getByRole("button", { name: user.username, exact: false }).click();
  await page.getByRole("button", { name: "Sign Out" }).click();
  // The footer has a "Sign In" link too; the header's appears once the server answered.
  await visible(page.locator("header").getByRole("link", { name: "Sign In" }));
  await page.goto("/account");
  assert.equal(new URL(page.url()).pathname, "/auth/login");
});

// The page that needs a session gives up its place in the browser's history.
// Before, Back went to it and was sent on to the login form, every time.
for (const [path, heading, menuItem] of [
  ["/portfolio", "My Portfolio", "My Portfolio"],
  ["/account", "Account Settings", "Account Settings"],
]) {
  test(`signing out on ${path} leads to the home page, and Back from there to the page before it`, async () => {
    const { page, user } = await signedInPage();
    await page.goto("/privacy");
    await page.getByRole("button", { name: user.username, exact: false }).click();
    await page.getByRole("banner").getByRole("link", { name: menuItem }).click();
    await page.waitForURL(path);
    await visible(page.getByRole("heading", { name: heading }).first());
    const visited = [];
    page.on("framenavigated", (frame) => visited.push(new URL(frame.url()).pathname));
    await page.getByRole("button", { name: user.username, exact: false }).click();
    await page.getByRole("button", { name: "Sign Out" }).click();
    await visible(page.locator("header").getByRole("link", { name: "Sign In" }));
    await page.waitForURL("/");
    await page.waitForLoadState("networkidle");
    assert.equal(new URL(page.url()).pathname, "/");
    assert.ok(!visited.includes("/auth/login"), visited.join(" "));

    await page.goBack();
    await page.waitForURL("/privacy");
    await visible(page.getByRole("heading", { level: 1 }).first());
    assert.ok(!visited.includes("/auth/login"), visited.join(" "));
  });

  test(`signing out in another tab turns ${path} into the login form, and Back leads to the page before it`, async () => {
    const { page, user } = await signedInPage();
    await page.goto("/privacy");
    await page.getByRole("button", { name: user.username, exact: false }).click();
    await page.getByRole("banner").getByRole("link", { name: menuItem }).click();
    await page.waitForURL(path);
    await visible(page.getByRole("heading", { name: heading }).first());

    const other = await page.context().newPage();
    await other.goto("/");
    await other.getByRole("button", { name: user.username, exact: false }).click();
    await other.getByRole("button", { name: "Sign Out" }).click();
    await page.waitForURL(`**/auth/login?next=${encodeURIComponent(path)}`);
    await visible(page.getByRole("heading", { name: "Welcome back" }));
    await page.goBack();
    await page.waitForURL("/privacy");
    await page.goForward();
    await page.waitForURL("**/auth/login?next=**");
  });
}

test("deleting the account leads to the home page, which says so, and leaves no email address behind", async () => {
  const { page, user } = await signedInPage();
  await page.goto("/account");
  await visible(page.getByRole("heading", { name: "Account Settings" }));
  await page.getByRole("button", { name: "Delete Account" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });
  assert.ok(await dialog.getByRole("button", { name: "Delete account" }).isDisabled());
  await dialog.getByLabel("Type DELETE to confirm").fill("DELETE");
  await dialog.getByRole("button", { name: "Delete account" }).click();
  await page.waitForURL("/");
  await visible(page.locator("header").getByRole("link", { name: "Sign In" }));
  await page.waitForLoadState("networkidle");
  assert.equal(new URL(page.url()).pathname, "/");
  await visible(page.getByRole("status").getByText("Your account and everything saved in it have been deleted."));
  assert.equal(app.stack.sql(`select count(*) from auth.users where id = '${user.id}'`), "0");
  assert.equal(app.stack.sql(`select count(*) from auth.audit_log_entries where payload::text like '%${user.email}%'`), "0");
});

// Runs last: covers everything the tests above did.
test("the browser never queried a user table directly", () => {
  assert.deepEqual(app.browserUserTableRequests(), []);
});
