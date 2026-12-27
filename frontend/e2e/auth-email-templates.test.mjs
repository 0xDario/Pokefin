// The email templates in frontend/emails/, which the owner pastes into the
// Supabase dashboard: their links work in any browser on any device.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

const NEW_PASSWORD = "Different-horse-battery-2";

let app;
before(async () => {
  app = await startApp({
    stack: {
      mailTemplates: true,
      // The dashboard's "Require current password", still to be switched on in
      // production. A reset link must work with it.
      authEnv: { GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD: "true" },
    },
  });
}, { timeout: 180_000 });
after(() => app?.stop());

const inHeader = (page, name) => page.locator("header").getByRole("button", { name });

async function requestReset(email) {
  const page = await app.newPage();
  await page.goto("/auth/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.locator('form button[type="submit"]').click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
  return (await app.stack.mailTo(email)).links[0];
}

test("a confirmation link opened on another device signs in there", async () => {
  const desktop = await app.newPage();
  await desktop.goto("/auth/signup");
  await desktop.getByLabel("Username").fill("whitney");
  await desktop.getByLabel("Email").fill("whitney@example.com");
  await desktop.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await desktop.getByLabel("Confirm Password").fill(PASSWORD);
  await desktop.locator('form button[type="submit"]').click();
  await visible(desktop.getByRole("heading", { name: "Check your email" }));
  const mail = await app.stack.mailTo("whitney@example.com");
  assert.match(mail.links[0], /\/auth\/confirm\?token_hash=/);

  // A mail scanner opens the link first. That must not use it up.
  const scanner = await app.newPage();
  await scanner.goto(mail.links[0]);
  await visible(scanner.getByRole("heading", { name: "Confirm your email" }));

  const phone = await app.newPage();
  await phone.goto(mail.links[0]);
  assert.match(new URL(phone.url()).search, /^\?link=[0-9a-f]{16}$/, "the token must not stay in the address bar");
  await phone.getByRole("button", { name: "Confirm email" }).click();
  await phone.waitForURL("/");
  await visible(inHeader(phone, /whitney/));
  // Said on the page where the visitor lands, once.
  const confirmed = phone.getByText("Your email address is confirmed, and you are signed in.");
  await visible(confirmed);
  await phone.reload();
  await visible(inHeader(phone, /whitney/));
  assert.equal(await confirmed.count(), 0);
  const session = (await phone.context().cookies()).filter((c) => c.name.startsWith("sb-"));
  assert.ok(session.length > 0 && session.every((c) => c.httpOnly));

  // The scanner's page is out of date now.
  await scanner.getByRole("button", { name: "Confirm email" }).click();
  await visible(scanner.getByText("That link is invalid, has expired or was already used."));

  // The same email, opened again on the phone that is signed in by now.
  await phone.goto(mail.links[0]);
  await phone.getByRole("button", { name: "Confirm email" }).click();
  await visible(phone.getByRole("heading", { name: "You are signed in" }));
  await visible(phone.getByText("This account is whitney"));
  assert.equal(await phone.getByLabel("Password").count(), 0);
});

test("a browser that does not keep the opened link is told that it may block cookies", async () => {
  const hint = (page) => page.getByText("If you see this page every time, your browser blocks cookies.");
  const user = await app.createUser("erika");
  const link = await requestReset(user.email);
  const page = await app.newPage();
  await page.goto(link);
  await visible(page.getByRole("button", { name: "Choose a new password" }));
  // As with blocked cookies: the address names the link, no cookie holds it.
  await page.context().clearCookies();
  await page.reload();
  await visible(page.getByRole("heading", { name: "Open the link again" }));
  await visible(hint(page));

  // The other browser that the text suggests: the link is not used up.
  const other = await app.newPage();
  await other.goto(link);
  await visible(other.getByRole("button", { name: "Choose a new password" }));
  // Nobody came here from a link.
  await other.goto("/auth/open-link");
  await visible(other.getByRole("heading", { name: "Open the link again" }));
  assert.equal(await hint(other).count(), 0);
});

test("the links the owner can send from the dashboard sign in as well", async () => {
  const member = await app.createUser("karen");
  await app.stack.asOwner("POST", "magiclink", { email: member.email });
  const invited = "koichi@example.com";
  await app.stack.asOwner("POST", "invite", { email: invited });
  for (const [email, name] of [[member.email, /karen/], [invited, /koichi/]]) {
    const mail = await app.stack.mailTo(email);
    const page = await app.newPage();
    await page.goto(mail.links[0]);
    await page.getByRole("button", { name: "Confirm email" }).click();
    await page.waitForURL("/");
    await visible(inHeader(page, name));
  }

  // The invitation says how to get a password.
  const mail = await app.stack.mailTo(invited);
  assert.match(mail.links[1], /\/auth\/forgot-password$/);
  const page = await app.newPage();
  await page.goto(await requestReset(invited));
  await page.getByRole("button", { name: "Choose a new password" }).click();
  await page.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm New Password").fill(NEW_PASSWORD);
  await page.getByRole("button", { name: "Update Password" }).click();
  await visible(page.getByRole("heading", { name: "Password updated" }));
  await page.goto("/account");
  await page.getByLabel("Username").fill("koichi_k");
  await page.getByRole("button", { name: "Update Username" }).click();
  await visible(inHeader(page, /koichi_k/));
  const later = await app.newPage();
  await later.signIn(invited, NEW_PASSWORD);
  await later.waitForURL("/");
});

test("someone who signs up to save something comes back to it", async () => {
  const page = await app.newPage();
  await page.goto("/auth/login?next=%2Fbox-calculator");
  await page.getByRole("link", { name: "Sign up", exact: true }).click();
  await page.waitForURL("**/auth/signup?next=%2Fbox-calculator");
  await page.getByLabel("Username").fill("morty");
  await page.getByLabel("Email").fill("morty@example.com");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm Password").fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
  await page.goto((await app.stack.mailTo("morty@example.com")).links[0]);
  await page.getByRole("button", { name: "Confirm email" }).click();
  await page.waitForURL("/box-calculator");
  await visible(inHeader(page, /morty/));
  await visible(page.getByText("Your email address is confirmed, and you are signed in."));
});

test("a reset link opened on another device changes the password", async () => {
  const user = await app.createUser("jasmine");
  const link = await requestReset(user.email);
  const phone = await app.newPage();
  await phone.goto(link);
  await phone.getByRole("button", { name: "Choose a new password" }).click();
  await visible(phone.getByRole("heading", { name: "Set new password" }));
  await visible(phone.getByText(user.email));
  await phone.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
  await phone.getByLabel("Confirm New Password").fill(NEW_PASSWORD);
  await phone.getByRole("button", { name: "Update Password" }).click();
  await visible(phone.getByRole("heading", { name: "Password updated" }));

  const later = await app.newPage();
  await later.signIn(user.email, NEW_PASSWORD);
  await later.waitForURL("/");

  await phone.goto(link);
  await phone.getByRole("button", { name: "Choose a new password" }).click();
  await visible(phone.getByRole("heading", { name: "Link invalid or expired" }));
});

test("links opened in two tabs each open their own account", async () => {
  const [falkner, bugsy] = [await app.createUser("falkner"), await app.createUser("bugsy")];
  const links = [await requestReset(falkner.email), await requestReset(bugsy.email)];
  const first = await app.newPage();
  await first.goto(links[0]);
  const second = await first.context().newPage();
  await second.goto(links[1]);
  for (const [tab, email] of [[first, falkner.email], [second, bugsy.email]]) {
    await tab.getByRole("button", { name: "Choose a new password" }).click();
    await visible(tab.getByRole("heading", { name: "Set new password" }));
    await visible(tab.getByText(email));
  }
});

// The auth service sends one email a minute, so the second request sends none.
test("asking twice for a reset link does not break the one that was sent", async () => {
  const user = await app.createUser("chuck");
  const before = app.stack.mails.length;
  const page = await app.newPage();
  let link;
  for (let i = 0; i < 2; i++) {
    await page.goto("/auth/forgot-password");
    await page.getByLabel("Email").fill(user.email);
    await page.locator('form button[type="submit"]').click();
    await visible(page.getByRole("heading", { name: "Check your email" }));
    link ??= (await app.stack.mailTo(user.email)).links[0];
  }
  assert.equal(app.stack.mails.length, before + 1);
  await page.goto(link);
  await page.getByRole("button", { name: "Choose a new password" }).click();
  await visible(page.getByRole("heading", { name: "Set new password" }));
});

test("a link pressed during an outage still works afterwards", async () => {
  const user = await app.createUser("clair");
  const page = await app.newPage();
  await page.goto(await requestReset(user.email));
  // 402: Supabase has paused the project, because it is over its quota.
  for (const status of [503, 402]) {
    app.stack.breakAuth(() => status);
    try {
      await page.getByRole("button", { name: "Choose a new password" }).click();
      await page.waitForURL(/error=unavailable/);
      await visible(page.getByText("Your link still works"));
    } finally {
      app.stack.breakAuth();
    }
    await page.goBack();
  }
  await page.getByRole("button", { name: "Choose a new password" }).click();
  await visible(page.getByRole("heading", { name: "Set new password" }));
});

test("the account page names a wrong current password", async () => {
  const user = await app.createUser("pryce");
  const page = await app.newPage();
  await page.signIn(user.email);
  await page.waitForURL("/");
  await page.goto("/account");
  const change = async (current) => {
    await page.getByLabel("Current Password").fill(current);
    await page.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
    await page.getByLabel("Confirm New Password").fill(NEW_PASSWORD);
    await page.getByRole("button", { name: "Update Password" }).click();
  };
  await change("Totally-wrong-1");
  await visible(page.getByText("Your current password is incorrect."));
  await change(PASSWORD);
  await visible(page.getByText("Password updated."));
});

const STRANGERS_PASSWORD = "Strangers-own-pass-3";

async function signUp(page, { username, email, password }, path = "/auth/signup") {
  await page.goto(path);
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm Password").fill(password);
  await page.locator('form button[type="submit"]').click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
}

/** A stranger signed up with this address days ago, and nobody opened the link. */
async function strangerFirst(username) {
  const email = `${username}-owner@example.com`;
  const stranger = await app.newPage();
  await signUp(stranger, { username, email, password: STRANGERS_PASSWORD });
  await app.stack.mailTo(email);
  app.stack.sql(`update auth.users set created_at = created_at - interval '9 days', confirmation_sent_at = confirmation_sent_at - interval '9 days' where email = '${email}'`);
  return { stranger, email };
}

async function openNewestLink(page, email) {
  await page.goto((await app.stack.mailTo(email)).links[0]);
  await page.getByRole("button", { name: "Confirm email" }).click();
}

async function choosePassword(page, password) {
  await page.getByLabel("New Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm New Password").fill(password);
  await page.getByRole("button", { name: "Update Password" }).click();
  await visible(page.getByRole("heading", { name: "Password updated" }));
}

async function isRefused(email, password) {
  const page = await app.newPage();
  await page.signIn(email, password);
  await visible(page.getByText("Incorrect email or password."));
  await page.context().close();
}

const chooses = (page) => visible(page.getByRole("heading", { name: "Choose your password" }));

test("an account belongs to whoever opens the link, not to whoever typed the address first", async () => {
  const { stranger, email } = await strangerFirst("proton");
  const owner = await app.newPage({ viewport: { width: 390, height: 844 } });
  const mails = app.stack.mails.length;
  await signUp(owner, { username: "real_owner", email, password: PASSWORD }, "/auth/signup?next=%2Fbox-calculator");
  while (app.stack.mails.length === mails) await owner.waitForTimeout(50);
  await openNewestLink(owner, email);
  await owner.waitForURL("**/auth/reset-password");
  await chooses(owner);
  await visible(owner.getByText("Your email address is confirmed. Choose the password"));
  await visible(owner.getByText("The username is proton. You can change it in Account Settings afterwards."));

  // Before anything is chosen, the stranger is locked out already.
  await isRefused(email, STRANGERS_PASSWORD);
  // The rest of the site waits, by a link and by the address.
  await owner.getByRole("link", { name: "Pokéfin" }).first().click();
  await owner.waitForURL("**/auth/reset-password");
  await chooses(owner);
  for (const path of ["/prices", "/portfolio"]) {
    await owner.goto(path);
    await owner.waitForURL("**/auth/reset-password");
    await chooses(owner);
  }

  await choosePassword(owner, NEW_PASSWORD);
  await owner.getByRole("link", { name: "Go back to where you were" }).click();
  await owner.waitForURL("**/box-calculator");
  await owner.goto("/account");
  await visible(owner.getByRole("heading", { name: "Account Settings" }));
  await owner.goto("/auth/reset-password");
  await owner.waitForURL("**/account");

  await stranger.signIn(email, STRANGERS_PASSWORD);
  await visible(stranger.getByText("Incorrect email or password."));
  const later = await app.newPage();
  await later.signIn(email, NEW_PASSWORD);
  await later.waitForURL("/");
});

test("when the old password cannot be replaced at once, choosing one does it, and ends the stranger's session", async () => {
  const { stranger, email } = await strangerFirst("petrel");
  const owner = await app.newPage();
  await signUp(owner, { username: "petrel_too", email, password: PASSWORD });
  app.stack.breakAuth((method, path) => (method === "PUT" && path.startsWith("/auth/v1/user") ? 503 : null));
  try {
    await openNewestLink(owner, email);
    await owner.waitForURL("**/auth/reset-password");
    await chooses(owner);
  } finally {
    app.stack.breakAuth();
  }
  // The gap that an outage leaves.
  await stranger.signIn(email, STRANGERS_PASSWORD);
  await stranger.waitForURL("/");
  await choosePassword(owner, NEW_PASSWORD);
  await stranger.goto("/portfolio");
  await stranger.waitForURL("**/auth/login?*");
  await isRefused(email, STRANGERS_PASSWORD);
});

test("a password corrected within a minute is asked for again, and the hour to choose it can be renewed", async () => {
  const email = "archer@example.com";
  const page = await app.newPage();
  await signUp(page, { username: "archer", email, password: STRANGERS_PASSWORD });
  await app.stack.mailTo(email);
  // As if the next sign-up came some seconds later. No second email goes out for it.
  app.stack.sql(`update auth.users set created_at = created_at - interval '20 seconds', confirmation_sent_at = confirmation_sent_at - interval '20 seconds' where email = '${email}'`);
  const mails = app.stack.mails.length;
  await signUp(page, { username: "archer", email, password: PASSWORD });
  assert.equal(app.stack.mails.length, mails);
  await openNewestLink(page, email);
  await chooses(page);

  // The visitor comes back the next day.
  await page.context().clearCookies({ name: "pf-recovery" });
  await page.goto("/prices");
  await page.waitForURL("**/auth/reset-password");
  await visible(page.getByText("Your account still needs a password."));
  await page.getByRole("link", { name: "Request New Link" }).click();
  await page.waitForURL("**/auth/forgot-password");
  await page.goto(await requestReset(email));
  await page.getByRole("button", { name: "Choose a new password" }).click();
  await chooses(page);
  await choosePassword(page, PASSWORD);
  await page.getByRole("link", { name: "Go to your portfolio" }).click();
  await page.waitForURL("**/portfolio");
});

test("whoever lost the username before confirming is told so", async () => {
  const [late, early] = [await app.newPage(), await app.newPage()];
  await signUp(late, { username: "cassidy", email: "cassidy-1@example.com", password: PASSWORD });
  await signUp(early, { username: "cassidy", email: "cassidy-2@example.com", password: PASSWORD });
  await openNewestLink(early, "cassidy-2@example.com");
  await visible(inHeader(early, /cassidy/));
  await openNewestLink(late, "cassidy-1@example.com");
  await visible(late.getByText("You have no username yet: choose one in Account Settings."));
  await late.goto("/account");
  await visible(late.getByText("If you chose one when you signed up, somebody else has it now."));
});
