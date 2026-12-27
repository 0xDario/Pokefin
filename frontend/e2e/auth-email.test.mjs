// Sign-up and password reset with the real emails, links and captcha rules.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { PASSWORD, startApp, visible } from "./app.mjs";

const NEW_PASSWORD = "Different-horse-battery-2";

let app;
before(async () => {
  app = await startApp();
}, { timeout: 180_000 });
after(() => app?.stop());

const button = (page, name) => page.getByRole("button", { name, exact: true });
const inHeader = (page, name) => page.locator("header").getByRole("button", { name });

async function signUp(page, username, email, password = PASSWORD) {
  await page.goto("/auth/signup");
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByLabel("Confirm Password").fill(password);
  await page.locator('form button[type="submit"]').click();
}

async function requestReset(page, email) {
  await page.goto("/auth/forgot-password");
  await page.getByLabel("Email").fill(email);
  await page.locator('form button[type="submit"]').click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
  const mail = await app.stack.mailTo(email);
  assert.match(mail.links[0], /type=recovery/);
  return mail.links[0];
}

async function setNewPassword(page) {
  await visible(page.getByRole("heading", { name: "Set new password" }));
  await page.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm New Password").fill(NEW_PASSWORD);
  await button(page, "Update Password").click();
  await visible(page.getByRole("heading", { name: "Password updated" }));
}

test("signing up sends a link that confirms the account and signs in", async () => {
  const page = await app.newPage();
  // Phone keyboards add a space after a word they complete.
  await signUp(page, "brock ", "brock@example.com");
  const outcome = page.getByRole("heading", { name: "Check your email" });
  await visible(outcome);
  // The form went away with the focus on its button. A screen reader goes on here.
  assert.ok(await outcome.evaluate((el) => el === document.activeElement));
  assert.equal(app.stack.sql("select username from public.profiles where email = 'brock@example.com'"), "brock");
  const mail = await app.stack.mailTo("brock@example.com");
  await page.goto(mail.links[0]);
  await visible(inHeader(page, /brock/));
  await visible(page.getByText("Your email address is confirmed, and you are signed in."));
});

test("a confirmation link opened in another browser confirms the account and says so", async () => {
  const page = await app.newPage();
  await signUp(page, "gary", "gary@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  const mail = await app.stack.mailTo("gary@example.com");
  const other = await app.newPage();
  await other.goto(mail.links[0]);
  await visible(other.getByText("Your email address is confirmed. Sign in below."));
  await other.getByLabel("Email").fill("gary@example.com");
  await other.getByLabel("Password").fill(PASSWORD);
  await other.getByRole("button", { name: "Sign In" }).click();
  await visible(inHeader(other, /gary/));
});

test("a mistyped address can be corrected, and the username comes along", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  await signUp(page, "falkner", "flakner@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  await button(page, "Change it").click();
  const email = page.getByLabel("Email");
  await visible(email);
  assert.ok(await email.evaluate((el) => el === document.activeElement));
  assert.equal(await page.getByLabel("Username").inputValue(), "falkner");
  await email.fill("falkner@example.com");
  await button(page, "Create Account").click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
  await page.goto((await app.stack.mailTo("falkner@example.com")).links[0]);
  await visible(page.getByText("Your email address is confirmed, and you are signed in."));
  assert.equal(app.stack.sql("select email from public.profiles where username = 'falkner'"), "falkner@example.com");
});

test("someone whose email was refused can sign up again from the card that says so", async () => {
  const page = await app.newPage({ viewport: { width: 390, height: 844 } });
  const card = page.getByRole("heading", { name: "Check your email" });
  // What the route answers when the site's emails for the hour are used up. No account is made.
  await page.route("**/api/auth/sign-up", (route) => route.fulfill({ json: { ok: true } }), { times: 1 });
  await signUp(page, "chuck", "chuck@example.com");
  await visible(card);
  assert.equal(app.stack.sql("select count(*) from auth.users where email = 'chuck@example.com'"), "0");
  await button(page, "sign up again").click();
  await button(page, "Create Account").click();
  await visible(card);
  await page.goto((await app.stack.mailTo("chuck@example.com")).links[0]);
  await visible(page.getByText("Your email address is confirmed, and you are signed in."));
  assert.equal(app.stack.sql("select username from public.profiles where email = 'chuck@example.com'"), "chuck");
});

test("the way over 'Forgot your password?' leads back to the page to sign in for", async () => {
  const user = await app.createUser("whitney");
  const page = await app.newPage();
  await page.goto("/auth/login?next=%2Fbox-calculator");
  await page.getByRole("link", { name: "Forgot your password?" }).click();
  await page.waitForURL("**/auth/forgot-password?next=%2Fbox-calculator");
  await page.getByLabel("Email").fill("nobody@example.com");
  await button(page, "Send Reset Link").click();
  await page.getByRole("link", { name: "Return to Sign In" }).click();
  await page.waitForURL("**/auth/login?next=%2Fbox-calculator");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign In" }).click();
  await page.waitForURL("/box-calculator");
});

test("a suspended account is told so by the link in its email, and by nothing else", async () => {
  const user = await app.createUser("petrel");
  const page = await app.newPage();
  await app.stack.asOwner("PUT", `admin/users/${user.id}`, { ban_duration: "72h" });
  for (const password of [PASSWORD, "Totally-wrong-1"]) {
    await page.signIn(user.email, password);
    await visible(page.getByText("We can't sign you in to this account."));
  }
  await page.goto(await requestReset(page, user.email));
  await visible(page.getByRole("heading", { name: "This account is suspended" }));
  assert.equal(await page.getByRole("link", { name: "Request New Link" }).count(), 0);
});

test("a refused sign-up can be corrected without reloading the page", async () => {
  const page = await app.newPage();
  await signUp(page, "tracey", "not-new@example.com", "weakpassword1");
  await page.getByRole("alert").or(page.locator("form")).first().waitFor();
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByLabel("Confirm Password").fill(PASSWORD);
  await page.locator('form button[type="submit"]').click();
  await visible(page.getByRole("heading", { name: "Check your email" }));
});

test("a forgotten password can be replaced from the email", async () => {
  const user = await app.createUser("sabrina");
  const page = await app.newPage();
  await page.goto(await requestReset(page, user.email));
  await setNewPassword(page);

  const later = await app.newPage();
  await later.signIn(user.email, PASSWORD);
  await visible(later.getByText(/invalid|incorrect/i).first());
  await later.getByLabel("Password").fill(NEW_PASSWORD);
  await later.getByRole("button", { name: "Sign In" }).click();
  await visible(inHeader(later, /sabrina/));
});

test("a finished reset does not come back, and a form that is too late says why", async () => {
  const user = await app.createUser("bugsy");
  const page = await app.newPage();
  await page.goto(await requestReset(page, user.email));
  const second = await page.context().newPage();
  await second.goto("/auth/reset-password");
  await visible(second.getByRole("heading", { name: "Set new password" }));
  await setNewPassword(page);

  await page.getByRole("link", { name: "Go to your portfolio" }).click();
  await page.waitForURL("**/portfolio");
  await visible(page.getByRole("heading", { name: "My Portfolio" }));
  await page.goBack();
  await page.waitForURL("**/account");
  await visible(page.getByRole("heading", { name: "Account Settings" }));

  await second.getByLabel("New Password", { exact: true }).fill(`${NEW_PASSWORD}0`);
  await second.getByLabel("Confirm New Password").fill(`${NEW_PASSWORD}0`);
  await button(second, "Update Password").click();
  await visible(second.getByRole("heading", { name: "This link no longer works" }));
  await visible(second.getByText("If you just changed your password, the new one is saved."));
  await second.getByRole("link", { name: "Request New Link" }).click();
  await second.waitForURL("**/auth/forgot-password");
});

test("the links also work when the auth server falls back to the bare Site URL", async () => {
  const user = await app.createUser("koga");
  const page = await app.newPage();
  const link = new URL(await requestReset(page, user.email));
  link.searchParams.set("redirect_to", new URL(page.url()).origin);
  await page.goto(link.href);
  await setNewPassword(page);
});

test("a used reset link says so and offers a new one", async () => {
  const user = await app.createUser("giovanni");
  const page = await app.newPage();
  const link = await requestReset(page, user.email);
  await page.goto(link);
  await setNewPassword(page);
  const other = await app.newPage();
  await other.goto(link);
  await visible(other.getByRole("heading", { name: "Link invalid or expired" }));
});

test("a reset link opened in another browser explains itself and leads to one that works there", async () => {
  const user = await app.createUser("lorelei");
  const page = await app.newPage();
  const link = await requestReset(page, user.email);
  const other = await app.newPage();
  await other.goto(link);
  await visible(other.getByRole("heading", { name: "This link needs the browser that asked for it" }));
  await other.getByRole("link", { name: "Request New Link" }).click();
  await other.waitForURL("**/auth/forgot-password");
  app.stack.sql(`update auth.users set recovery_sent_at = now() - interval '2 minutes' where id = '${user.id}'`);
  await other.goto(await requestReset(other, user.email));
  await setNewPassword(other);
});

test("a second request in the same browser does not break the first link", async () => {
  const page = await app.newPage();
  await signUp(page, "erika", "erika@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  await signUp(page, "erika", "erika@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  assert.equal(app.stack.mails.filter(({ to }) => to.includes("erika@example.com")).length, 1);
  await page.goto((await app.stack.mailTo("erika@example.com")).links[0]);
  await visible(inHeader(page, /erika/));

  const user = await app.createUser("lance");
  const reset = await app.newPage();
  const link = await requestReset(reset, user.email);
  await reset.goto("/auth/forgot-password");
  await reset.getByLabel("Email").fill("nobody-at-all@example.com");
  await reset.locator('form button[type="submit"]').click();
  await visible(reset.getByRole("heading", { name: "Check your email" }));
  await reset.goto(link);
  await setNewPassword(reset);
});

test("a reset link never changes the password of whoever is signed in", async () => {
  const [owner, visitor] = [await app.createUser("agatha"), await app.createUser("bruno")];
  const page = await app.newPage();
  const link = await requestReset(page, owner.email);
  const hash = (user) => app.stack.sql(`select md5(encrypted_password) from auth.users where id = '${user.id}'`);
  const before = hash(visitor);
  const other = await app.newPage();
  await other.signIn(visitor.email);
  await other.waitForURL("/");
  // First unused but from another browser, then used up.
  for (const title of ["This link needs the browser that asked for it", "Link invalid or expired"]) {
    await other.goto(link);
    await visible(other.getByRole("heading", { name: title }));
    assert.equal(await other.getByLabel("New Password", { exact: true }).count(), 0);
  }
  await other.goto("/auth/reset-password");
  await other.waitForURL("**/account");
  const answer = await other.request.post("/api/auth/update-password", {
    headers: { "x-pokefin-request": "1", origin: new URL(other.url()).origin },
    data: { password: NEW_PASSWORD },
  });
  assert.equal(answer.status(), 400);
  assert.equal(hash(visitor), before);
});

test("nobody can find out whether an address has an account", async () => {
  const user = await app.createUser("blaine");
  const { username: taken } = await app.createUser("janina");
  const seen = [];
  for (const [n, email] of [user.email, "never-seen@example.com"].entries()) {
    const page = await app.newPage();
    const bodies = [];
    await page.route(/\/api\/auth\/(sign-up|forgot-password|resend-confirmation)$/, async (route) => {
      const response = await route.fetch();
      bodies.push(`${response.status()} ${await response.text()}`);
      await route.fulfill({ response });
    });
    await signUp(page, `newcomer_${n}`, email);
    await visible(page.getByRole("heading", { name: "Check your email" }));
    await page.getByRole("button", { name: "Send the link again" }).click();
    await visible(page.getByText("use the newest link we sent"));
    const words = (await page.locator("main, body").first().innerText()).replaceAll(email, "ADDRESS");
    // Twice: the limit of one email a minute exists only for real accounts.
    for (let i = 0; i < 2; i++) {
      await page.goto("/auth/forgot-password");
      await page.getByLabel("Email").fill(email);
      await page.locator('form button[type="submit"]').click();
      await visible(page.getByRole("heading", { name: "Check your email" }));
    }
    // A taken username, and signing up twice within a minute.
    await signUp(page, taken, email);
    await visible(page.getByText("This username is taken."));
    for (let i = 0; i < 2; i++) {
      await signUp(page, `latecomer_${n}_${i}`, email);
      await visible(page.getByRole("heading", { name: "Check your email" }));
    }
    seen.push({ words, bodies });
  }
  assert.equal(seen[0].bodies.length, 7);
  assert.deepEqual(seen[0], seen[1]);
});

test("a visitor who never confirmed gets a new link from the login form", async () => {
  const page = await app.newPage();
  await signUp(page, "janine", "janine@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  app.stack.sql("update auth.users set created_at = now() - interval '2 minutes', confirmation_sent_at = now() - interval '2 minutes' where email = 'janine@example.com'");
  await page.signIn("janine@example.com");
  await visible(page.getByText("Please confirm your email address first."));
  const before = app.stack.mails.length;
  await page.getByRole("button", { name: "Send me a new confirmation link" }).click();
  await visible(page.getByText("use the newest link we sent"));
  assert.equal(app.stack.mails.length, before + 1);
  await page.goto(app.stack.mails.at(-1).links[0]);
  // More than one email went out for this address, so its owner chooses the password.
  await page.waitForURL("**/auth/reset-password");
  await visible(page.getByRole("heading", { name: "Choose your password" }));
  await visible(inHeader(page, /janine/));
  await page.getByLabel("New Password", { exact: true }).fill(NEW_PASSWORD);
  await page.getByLabel("Confirm New Password").fill(NEW_PASSWORD);
  await button(page, "Update Password").click();
  await visible(page.getByRole("heading", { name: "Password updated" }));
  await page.goto("/account");
  await visible(page.getByRole("heading", { name: "Account Settings" }));
});
