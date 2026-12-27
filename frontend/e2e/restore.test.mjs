// restore/README.md: a dump loaded into a new project, then after_restore.sql,
// gives the same database. No browser and no build. Two databases of one
// Postgres stand in for the old and the new project.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startStack } from "./stack.mjs";

const restoreDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../restore");
const pg = (tool, args, input) =>
  execFileSync(process.env.PG_BIN_DIR ? path.join(process.env.PG_BIN_DIR, tool) : tool, args, {
    input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"],
  });
const psql = (url, args, input) => pg("psql", [url, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", ...args], input);
const catalogue = (url) => psql(url, ["-f", path.join(restoreDir, "catalogue.sql")]).trim().split("\n");
/** What a comparison with `diff` prints. */
const difference = (old, rebuilt) => [
  ...old.filter((line) => !rebuilt.includes(line)).map((line) => `< ${line}`),
  ...rebuilt.filter((line) => !old.includes(line)).map((line) => `> ${line}`),
];

let stack, old, dump;
before(async () => {
  stack = await startStack({ siteUrl: "http://localhost:3199" });
  stack.sql(readFileSync(new URL("./seed.sql", import.meta.url), "utf8"));
  stack.sql(`
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values ('${randomUUID()}', 'member@example.com', now(), '{"username": "member"}');
    update products set last_image_update = now();
  `);
  old = catalogue(stack.databaseUrl);
  // The options of "supabase db dump". Schema "auth" stands in for all that belongs to Supabase.
  const options = [stack.databaseUrl, "--quote-all-identifier", "--role", "postgres"];
  dump = {
    schema: pg("pg_dump", [...options, "--schema-only", "--exclude-schema", "auth"]),
    data: pg("pg_dump", [...options, "--data-only", "--exclude-table", "auth.schema_migrations"]),
    // A new project has the tables of the auth server, without what we added to them.
    auth: pg("pg_dump", [...options, "--schema-only", "--schema", "auth"]).replace(/^CREATE TRIGGER [^;]+;$/gm, ""),
  };
}, { timeout: 120_000 });
after(() => stack?.stop());

/** An empty project with the dump loaded, as in step 3. */
function loadedProject(name, defaultRights) {
  stack.sql(`create database ${name}`);
  const url = Object.assign(new URL(stack.databaseUrl), { pathname: `/${name}` }).href;
  psql(url, [], `
    ${dump.auth}
    reset all;
    grant usage on schema public to anon, authenticated, service_role;
    ${defaultRights}
    alter role anon reset statement_timeout;
    alter role authenticated reset statement_timeout;
    alter role service_role reset statement_timeout;
  `);
  psql(url, ["--single-transaction"], `${dump.schema}\nset session_replication_role = replica;\n${dump.data}`);
  return url;
}
const finish = (url) => psql(url, ["-f", path.join(restoreDir, "after_restore.sql")]).trim().split("\n");

const OPEN = ["tables", "sequences", "functions"]
  .map((kind) => `alter default privileges in schema public grant all on ${kind} to anon, authenticated, service_role;`)
  .join("\n");

test("after_restore.sql puts back everything that a dump leaves out", () => {
  const url = loadedProject("rebuilt", OPEN);
  const before = difference(old, catalogue(url));
  assert.equal(before.filter((line) => line.startsWith("< trigger: ") && line.includes(" ON auth.users ")).length, 3);
  assert.ok(before.includes("> right: function handle_new_user(): anon EXECUTE"), before.join("\n"));

  for (const run of ["the first run", "the second run"]) {
    const checks = finish(url);
    assert.ok(checks.length >= 4 && checks.every((line) => line.endsWith("|OK")), checks.join("\n"));
    assert.deepEqual(difference(old, catalogue(url)), [], run);
  }
});

test("nothing is missing either in a project that gives new tables no rights", () => {
  const url = loadedProject("rebuilt_closed", "");
  finish(url);
  assert.deepEqual(difference(old, catalogue(url)), []);
});

test("in the rebuilt database a new member gets a username, and an old one is still there", () => {
  const url = Object.assign(new URL(stack.databaseUrl), { pathname: "/rebuilt" }).href;
  const rows = psql(url, [], `
    insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
    values ('${randomUUID()}', 'new@example.com', now(), '{"username": "newcomer"}');
    select username, (select count(*) from portfolios where user_id = p.id) from profiles p order by username;
  `);
  assert.deepEqual(rows.trim().split("\n"), ["member|1", "newcomer|1"]);
  // The scraper looks for every picture again.
  assert.equal(psql(url, ["-c", "select count(*) from products where last_image_update is not null"]).trim(), "0");
});
