// What a signed-in user can do when they call the database directly with their
// own session, past the site's routes (migration 0031). No browser and no
// build: only the database, the auth server and PostgREST.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { startStack } from "./stack.mjs";

const PASSWORD = "Correct-horse-battery-1";
let stack;
before(async () => {
  stack = await startStack({ siteUrl: "http://localhost:3199" });
  stack.sql(readFileSync(new URL("./seed.sql", import.meta.url), "utf8"));
}, { timeout: 120_000 });
after(() => stack?.stop());

const authRequest = async (path, body) => {
  const res = await fetch(`${stack.url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: stack.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ ...body, password: PASSWORD, gotrue_meta_security: { captcha_token: randomUUID() } }),
  });
  assert.ok(res.ok, `${path}: ${res.status}`);
  return res.json();
};

let users = 0;
/** A signed-in user, with a function that sends requests to PostgREST as them. */
async function signedIn() {
  const username = `limits_${++users}`;
  const email = `${username}@example.com`;
  const { id } = await authRequest("signup", { email, data: { username } });
  stack.sql(`update auth.users set email_confirmed_at = now() where id = '${id}'`);
  const { access_token } = await authRequest("token?grant_type=password", { email });
  const api = async (method, path, body) => {
    const res = await fetch(`${stack.url}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: stack.anonKey,
        authorization: `Bearer ${access_token}`,
        "content-type": "application/json",
        prefer: "return=representation",
      },
      body: body && JSON.stringify(body),
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    return { ok: res.ok, data, code: res.ok ? null : data.code };
  };
  const [{ id: portfolio }] = (await api("GET", "portfolios")).data; // made with the account
  return { id, email, username, api, portfolio };
}

const productId = () => Number(stack.sql("select min(id) from products"));
const holdings = (portfolioId, count) => {
  const product_id = productId();
  return Array.from({ length: count }, () => ({
    portfolio_id: portfolioId, product_id, quantity: 1, purchase_price_usd: 1, purchase_date: "2026-01-01",
  }));
};
const count = (table, column, value) => Number(stack.sql(`select count(*) from ${table} where ${column} = '${value}'`));

test("a profile can only change its username", async () => {
  const user = await signedIn();
  const mine = `profiles?id=eq.${user.id}`;
  const renamed = await user.api("PATCH", `${mine}&select=id,username,email`, { username: "new_name" });
  assert.deepEqual(renamed.data, [{ id: user.id, username: "new_name", email: user.email }]);
  for (const change of [{ email: "someone@else.example" }, { created_at: "2020-01-01" }, { username: "x_name", updated_at: "2020-01-01" }]) {
    assert.equal((await user.api("PATCH", mine, change)).code, "42501", JSON.stringify(change));
  }
  assert.equal((await user.api("DELETE", mine)).code, "42501");
  assert.equal((await user.api("POST", "profiles", { id: randomUUID(), username: "ghost" })).code, "42501");
  assert.equal(stack.sql(`select username || ' ' || email from profiles where id = '${user.id}'`), `new_name ${user.email}`);
});

test("a portfolio holds 1,000 entries, however they arrive", async () => {
  const user = await signedIn();
  const full = user.portfolio;
  assert.equal((await user.api("POST", "portfolio_holdings", holdings(full, 1001))).code, "54000", "in one request");
  assert.equal(count("portfolio_holdings", "portfolio_id", full), 0);
  const started = Date.now();
  assert.ok((await user.api("POST", "portfolio_holdings", holdings(full, 1000))).ok);
  assert.ok(Date.now() - started < 3000, `1,000 rows took ${Date.now() - started} ms`);
  assert.equal((await user.api("POST", "portfolio_holdings", holdings(full, 1))).code, "54000");

  // Everything else about a full portfolio still works.
  const [row] = (await user.api("GET", `portfolio_holdings?portfolio_id=eq.${full}&limit=1`)).data;
  assert.ok((await user.api("PATCH", `portfolio_holdings?id=eq.${row.id}`, { quantity: 5 })).ok);
  assert.ok((await user.api("DELETE", `portfolio_holdings?id=eq.${row.id}`)).ok);
  // The last free place, saved twice because the first answer got lost: that is
  // "already saved" (23505), not "full".
  const last = holdings(full, 1).map((h) => ({ ...h, client_idempotency_key: randomUUID() }));
  assert.ok((await user.api("POST", "portfolio_holdings", last)).ok);
  assert.equal((await user.api("POST", "portfolio_holdings", last)).code, "23505");
  assert.equal(count("portfolio_holdings", "portfolio_id", full), 1000);
});

test("many requests at once cannot get past a limit", async () => {
  const { api, portfolio } = await signedIn();
  const answers = await Promise.all(Array.from({ length: 12 }, () => api("POST", "portfolio_holdings", holdings(portfolio, 150))));
  assert.equal(answers.filter((a) => a.ok).length, 6);
  assert.ok(answers.every((a) => a.ok || a.code === "54000"));
  assert.equal(count("portfolio_holdings", "portfolio_id", portfolio), 900);
});

test("one user's limit is not another's", async () => {
  const [a, b] = [await signedIn(), await signedIn()];
  assert.ok((await a.api("POST", "portfolio_holdings", holdings(a.portfolio, 1000))).ok);
  assert.equal((await a.api("POST", "portfolio_holdings", holdings(b.portfolio, 1))).code, "42501", "RLS");
  assert.ok((await b.api("POST", "portfolio_holdings", holdings(b.portfolio, 1))).ok);
  // One portfolio per user (0003): a second one would double the limit.
  assert.equal((await a.api("POST", "portfolios", { user_id: a.id, name: "Second" })).code, "23505");
});

test("recipes are limited in number and size", async () => {
  const user = await signedIn();
  const recipe = { user_id: user.id, name: "Box", retail_price: 50, packs: [{ set_id: 1, quantity: 3 }] };
  assert.ok((await user.api("POST", "box_recipes", Array(100).fill(recipe))).ok);
  assert.equal((await user.api("POST", "box_recipes", recipe)).code, "54000");
  const [{ id }] = (await user.api("GET", `box_recipes?user_id=eq.${user.id}&limit=1`)).data;
  const huge = { packs: [{ set_id: 1, quantity: 3, junk: "x".repeat(2_000_000) }] };
  assert.equal((await user.api("PATCH", `box_recipes?id=eq.${id}`, huge)).code, "23514");
  assert.equal((await user.api("PATCH", `box_recipes?id=eq.${id}`, { name: "Renamed" })).ok, true);
});

test("the unused lots table takes no rows, and a portfolio name has a length", async () => {
  const user = await signedIn();
  const { portfolio } = user;
  const [{ id }] = (await user.api("POST", "portfolio_holdings", holdings(portfolio, 1))).data;
  const lot = { holding_id: id, quantity: 1, purchase_price_usd: 1, purchase_date: "2026-01-01" };
  assert.equal((await user.api("POST", "portfolio_lots", lot)).code, "42501");
  assert.deepEqual((await user.api("GET", "portfolio_lots")).data, []);
  assert.equal((await user.api("PATCH", `portfolios?id=eq.${portfolio}`, { name: "x".repeat(201) })).code, "23514");
});

test("an account can still be exported and deleted", async () => {
  const user = await signedIn();
  const { portfolio } = user;
  assert.ok((await user.api("POST", "portfolio_holdings", holdings(portfolio, 2))).ok);
  const { data } = await user.api("POST", "rpc/export_my_data", {});
  assert.equal(data.portfolios[0].holdings.length, 2);
  assert.ok((await user.api("POST", "rpc/delete_my_account", {})).ok);
  assert.equal(count("profiles", "id", user.id), 0);
  assert.equal(count("portfolio_holdings", "portfolio_id", portfolio), 0);
});

test("the migration can run twice", () => {
  const check = `select string_agg(conname, ',' order by conname) from pg_constraint where conname in ('box_recipes_packs_size', 'portfolios_name_len')`;
  const before = stack.sql(check);
  stack.runMigration("0031_user_table_write_limits.sql");
  assert.equal(stack.sql(check), before);
  assert.equal(before, "box_recipes_packs_size,portfolios_name_len");
});
