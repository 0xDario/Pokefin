// Who gets a username (migration 0057). No browser and no build: only the
// database, the auth server and PostgREST.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { after, before, test } from "node:test";
import { startStack } from "./stack.mjs";

const PASSWORD = "Correct-horse-battery-1";
let stack;
before(async () => {
  stack = await startStack({ siteUrl: "http://localhost:3199" });
}, { timeout: 120_000 });
after(() => stack?.stop());

const post = (path, body, token = stack.anonKey) =>
  fetch(`${stack.url}${path}`, {
    method: "POST",
    headers: { apikey: stack.anonKey, authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });

let people = 0;
/** Signs up straight at the auth service, as someone with the public key could. */
async function signUp(username, { confirmed = false } = {}) {
  const email = `person${++people}@example.com`;
  const res = await post("/auth/v1/signup", {
    email, password: PASSWORD, data: { username }, gotrue_meta_security: { captcha_token: randomUUID() },
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  if (confirmed) stack.sql(`update auth.users set email_confirmed_at = now() where id = '${body.id}'`);
  return { id: body.id, email };
}
const nameOf = ({ id }) => stack.sql(`select coalesce(username, '(none)') from profiles where id = '${id}'`);
const isFree = async (name) => (await post("/rest/v1/rpc/is_username_free", { p_username: name })).json();

test("a name leaves an account that was never confirmed, and stays with a confirmed one", async () => {
  assert.equal(await isFree("ash"), true);
  const mistyped = await signUp("ash");
  assert.equal(await isFree("ash"), true);
  const corrected = await signUp("ash", { confirmed: true });
  assert.deepEqual([nameOf(mistyped), nameOf(corrected)], ["(none)", "ash"]);

  assert.equal(await isFree("ash"), false);
  const late = await signUp("ash");
  assert.deepEqual([nameOf(late), nameOf(corrected)], ["(none)", "ash"]);
  // Everything else about the account is there.
  assert.equal(stack.sql(`select count(*) from portfolios where user_id in ('${mistyped.id}', '${late.id}')`), "2");
});

/** Opens the link in the email. */
async function confirm({ id, email }) {
  const res = await fetch((await stack.mailTo(email)).links[0], { redirect: "manual" });
  assert.equal(res.status, 303);
  assert.equal(stack.sql(`select email_confirmed_at is not null from auth.users where id = '${id}'`), "t");
}

test("whoever confirms gets the name they chose, unless a confirmed account has it", async () => {
  const [first, second] = [await signUp("erika"), await signUp("erika")];
  assert.deepEqual([nameOf(first), nameOf(second)], ["(none)", "erika"]);
  await confirm(first);
  assert.deepEqual([nameOf(first), nameOf(second)], ["erika", "(none)"]);
  await confirm(second);
  assert.deepEqual([nameOf(first), nameOf(second)], ["erika", "(none)"]);

  const nameless = await signUp("a b");
  await confirm(nameless);
  assert.equal(nameOf(nameless), "(none)");
});

test("a sign-up without a usable name still makes an account", async () => {
  for (const name of ["a b", "x", null, undefined]) assert.equal(nameOf(await signUp(name)), "(none)", String(name));
});

/** Runs `second` while the transaction with `first` is still open: the auth service is sending the email. */
async function overlap(first, second) {
  const psql = spawn("psql", ["-X", "-q", "-v", "ON_ERROR_STOP=1", "-c", `begin; ${first} select pg_sleep(2); commit;`, stack.databaseUrl]);
  const done = once(psql, "exit");
  for (;;) {
    if (stack.sql("select count(*) from pg_stat_activity where wait_event = 'PgSleep'") === "1") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  stack.sql(second);
  assert.equal((await done)[0], 0);
}
const insertUser = (id, username) =>
  `insert into auth.users (id, email, raw_user_meta_data) values ('${id}', '${id}@example.com', '{"username": "${username}"}');`;

test("two people who sign up with one name at the same moment both get an account", async () => {
  const [first, second] = [randomUUID(), randomUUID()];
  await overlap(insertUser(first, "gary"), insertUser(second, "gary"));
  assert.deepEqual([nameOf({ id: first }), nameOf({ id: second })], ["(none)", "gary"]);

  const crowd = await Promise.all(Array.from({ length: 6 }, () => signUp("oak")));
  assert.equal(crowd.map(nameOf).filter((name) => name === "oak").length, 1);
});

test("a sign-up at the moment of the confirmation does not take the name", async () => {
  for (const confirmsFirst of [true, false]) {
    const owner = await signUp(`janine_${confirmsFirst}`);
    const other = randomUUID();
    const steps = [
      `update auth.users set email_confirmed_at = now() where id = '${owner.id}';`,
      insertUser(other, `janine_${confirmsFirst}`),
    ];
    await overlap(...(confirmsFirst ? steps : steps.reverse()));
    assert.deepEqual([nameOf(owner), nameOf({ id: other })], [`janine_${confirmsFirst}`, "(none)"]);
  }
});

test("on the account page the same names can be had", async () => {
  await signUp("misty");
  await signUp("brock", { confirmed: true });
  const user = await signUp("tracey", { confirmed: true });
  const res = await post("/auth/v1/token?grant_type=password", {
    email: user.email, password: PASSWORD, gotrue_meta_security: { captcha_token: randomUUID() },
  });
  const { access_token } = await res.json();
  const rename = async (username) => {
    const answer = await fetch(`${stack.url}/rest/v1/profiles?id=eq.${user.id}`, {
      method: "PATCH",
      headers: { apikey: stack.anonKey, authorization: `Bearer ${access_token}`, "content-type": "application/json" },
      body: JSON.stringify({ username }),
    });
    return answer.status;
  };
  assert.equal(await rename("brock"), 409);
  assert.equal(nameOf(user), "tracey");
  assert.equal(await rename("misty"), 204);
  assert.equal(nameOf(user), "misty");
});

test("the functions are closed to everyone but the question, and the migration can run twice", async () => {
  for (const name of ["handle_new_user", "take_unconfirmed_username"]) {
    for (const role of ["anon", "authenticated"]) {
      assert.equal(stack.sql(`select has_function_privilege('${role}', 'public.${name}()', 'EXECUTE')`), "f", `${role} ${name}`);
    }
  }
  const state = `select string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '' order by p.proname) ||
      (select string_agg(pg_get_triggerdef(oid), '' order by tgname) from pg_trigger
        where tgrelid in ('public.profiles'::regclass, 'auth.users'::regclass) and not tgisinternal)
    from pg_proc p where p.proname in ('handle_new_user', 'take_unconfirmed_username', 'is_username_free')`;
  const before = stack.sql(state);
  stack.runMigration("0057_usernames_of_unconfirmed_accounts.sql");
  assert.equal(stack.sql(state), before);
});
