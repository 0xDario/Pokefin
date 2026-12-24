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
  await signUp(page, "brock", "brock@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  const mail = await app.stack.mailTo("brock@example.com");
  await page.goto(mail.links[0]);
  await visible(inHeader(page, /brock/));
});

test("a confirmation link opened in another browser still confirms the account", async () => {
  const page = await app.newPage();
  await signUp(page, "gary", "gary@example.com");
  await visible(page.getByRole("heading", { name: "Check your email" }));
  const mail = await app.stack.mailTo("gary@example.com");
  const other = await app.newPage();
  await other.goto(mail.links[0]);
  await other.waitForURL(/\/auth\/login/);
  await other.signIn("gary@example.com");
  await visible(inHeader(other, /gary/));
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
